#!/usr/bin/env node
/**
 * Revert-to-Red (Single-Mutant Counter-Check) Engine for ClawAudit v0.4.0.
 * Runs strictly inside the disposable ephemeral clone so /workspace/repo stays 100% read_only.
 *
 * Inspired by DEV.to community feedback (@shamazkhan, @yuya_ai_lab, @heinrichneb, @alexshev, @visionwei):
 * When a PR modifies both src/ and test/, revert ONLY the changed src/ files back to baseSha
 * and re-run the test suite. If all tests STILL pass (exit 0), the test suite is a dead alarm
 * that never actually exercised the source change.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const UNSAFE_SHELL_RE = /[;&|`$<>\n\r]/;
const SETUP_ERROR_RE = /\b(ERR_MODULE_NOT_FOUND|Cannot find module|SyntaxError|ReferenceError|ENOENT|Cannot use import statement)\b/i;
const ASSERTION_FAIL_RE = /\b(AssertionError|ERR_ASSERTION|Assertion failed|not ok|FAIL\b|Expected|toBe|toEqual)\b/i;

export function parseSafeTestCommand(rawCmd) {
  const cmd = String(rawCmd || "node --test").trim();
  if (!cmd || UNSAFE_SHELL_RE.test(cmd)) {
    throw new Error(`Unsafe --test-cmd rejected: ${cmd}`);
  }
  const parts = cmd.split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Empty --test-cmd rejected.");
  }
  return { bin: parts[0], args: parts.slice(1) };
}

function runExec(bin, args, cwd, timeoutMs = 30000) {
  const useShell = process.platform === "win32" && bin !== "git" && bin !== "node";
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  try {
    const stdout = execFileSync(bin, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
      timeout: timeoutMs,
      shell: useShell,
      env,
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      exitCode: typeof err.status === "number" ? err.status : 1,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : String(err.message || ""),
      timedOut: err.code === "ETIMEDOUT",
    };
  }
}

export function classifyRedFailure(combinedOutput) {
  const text = String(combinedOutput || "");
  if (ASSERTION_FAIL_RE.test(text)) {
    return "VERIFIED_RED";
  }
  if (SETUP_ERROR_RE.test(text)) {
    return "RED_SETUP_ERROR";
  }
  return "VERIFIED_RED";
}

export function runRevertToRedCheck({
  ephemeralDir,
  baseSha,
  headSha,
  touchedSrc,
  testCmd = "node --test",
  timeoutMs = 30000,
}) {
  if (!Array.isArray(touchedSrc) || touchedSrc.length === 0) {
    return {
      enabled: true,
      status: "SKIPPED_NO_SRC_CHANGE",
      revertedFiles: [],
      message: "No source files modified; revert-to-red check skipped.",
    };
  }

  const { bin, args } = parseSafeTestCommand(testCmd);

  const headRun = runExec(bin, args, ephemeralDir, timeoutMs);
  if (headRun.timedOut) {
    return {
      enabled: true,
      status: "TIMEOUT",
      revertedFiles: [],
      message: `Baseline test run timed out after ${timeoutMs}ms.`,
    };
  }
  if (headRun.exitCode !== 0) {
    return {
      enabled: true,
      status: "HEAD_TESTS_FAILED",
      revertedFiles: [],
      message: `Tests already fail on HEAD (exit ${headRun.exitCode}); skipping revert-to-red.`,
    };
  }

  const revertedFiles = [];
  try {
    for (const relFile of touchedSrc) {
      const existsInBase = runExec("git", ["cat-file", "-e", `${baseSha}:${relFile}`], ephemeralDir);
      if (existsInBase.exitCode === 0) {
        const co = runExec("git", ["checkout", baseSha, "--", relFile], ephemeralDir);
        if (co.exitCode === 0) revertedFiles.push(relFile);
      } else {
        const absFile = path.join(ephemeralDir, relFile);
        if (fs.existsSync(absFile)) {
          fs.rmSync(absFile, { force: true });
          revertedFiles.push(relFile);
        }
      }
    }

    const revertedRun = runExec(bin, args, ephemeralDir, timeoutMs);
    if (revertedRun.timedOut) {
      return {
        enabled: true,
        status: "TIMEOUT",
        revertedFiles,
        message: `Revert-to-red test run timed out after ${timeoutMs}ms.`,
      };
    }

    if (revertedRun.exitCode === 0) {
      return {
        enabled: true,
        status: "REVERT_STILL_GREEN",
        revertedFiles,
        message: `All tests STILL passed (exit 0) after reverting ${revertedFiles.join(", ")} to base ${baseSha.slice(0, 7)} — tests do not exercise the source change.`,
      };
    }

    const combined = `${revertedRun.stdout}\n${revertedRun.stderr}`;
    const redClass = classifyRedFailure(combined);
    if (redClass === "RED_SETUP_ERROR") {
      return {
        enabled: true,
        status: "RED_SETUP_ERROR",
        revertedFiles,
        message: `Reverting ${revertedFiles.join(", ")} failed with a setup/import error rather than an assertion failure; verify the test exercises the intended behavior.`,
      };
    }

    return {
      enabled: true,
      status: "VERIFIED_RED",
      revertedFiles,
      message: `Verified: reverting ${revertedFiles.join(", ")} caused the test suite to fail on an assertion as expected.`,
    };
  } finally {
    runExec("git", ["checkout", "--force", "--quiet", headSha], ephemeralDir);
    runExec("git", ["clean", "-fdq"], ephemeralDir);
  }
}
