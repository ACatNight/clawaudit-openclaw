#!/usr/bin/env node
/**
 * ClawAudit OpenClaw Skill Runner (v0.2.0)
 * - Read-only-safe: clones target repo into an ephemeral scratch dir (/tmp/clawaudit-work)
 *   so /workspace/repo remains 100% immutable under NVIDIA OpenShell Landlock read_only.
 * - Offline-only: refuses npx; invokes pre-installed cupaudit@1.2.11 directly.
 * - Exact contract: uses `cupaudit axioms --json` for version and `cupaudit --json` for findings.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { hashIdentifier, redactText, sanitizeAuditReport, stripHiddenInjections } from "./redact.mjs";
import { getBranchApprovalStatus, getBranchPriorOffenses, readLedger, recordAuditResult } from "./ledger.mjs";
import { formatChatCard } from "./format-card.mjs";
import { runRevertToRedCheck } from "./revert-check.mjs";

const TEST_FILE_RE = /(?:^|\/)tests?\/|\.(?:test|spec)\.[a-z0-9]+$/i;
const SRC_FILE_RE = /^(?:src|lib|app|packages)\//i;
const SAFE_GIT_REF_RE = /^[A-Za-z0-9._\/-]+$/;

export function validateGitRef(ref, label) {
  if (!ref || ref.startsWith("-") || ref.includes("..") || !SAFE_GIT_REF_RE.test(ref)) {
    throw new Error(`Unsafe ${label} ref rejected: ${ref}`);
  }
}

function parseArgs(argv) {
  const opts = {
    repo: process.cwd(),
    branch: "HEAD",
    base: "main",
    ledger: path.resolve(process.cwd(), "state/audit-ledger.json"),
    cupauditBin: process.env.CUPAUDIT_BIN || "cupaudit",
    workDirRoot: process.env.CLAWAUDIT_WORK_DIR || path.join(os.tmpdir(), "clawaudit-work"),
    htmlOut: "",
    prBody: "",
    card: false,
    revertCheck: false,
    testCmd: "node --test",
    revertTimeoutMs: 30000,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo" && argv[i + 1]) opts.repo = path.resolve(argv[++i]);
    else if (arg === "--branch" && argv[i + 1]) opts.branch = argv[++i];
    else if (arg === "--base" && argv[i + 1]) opts.base = argv[++i];
    else if (arg === "--ledger" && argv[i + 1]) opts.ledger = path.resolve(argv[++i]);
    else if (arg === "--cupaudit-bin" && argv[i + 1]) opts.cupauditBin = argv[++i];
    else if (arg === "--work-dir" && argv[i + 1]) opts.workDirRoot = path.resolve(argv[++i]);
    else if (arg === "--html-out" && argv[i + 1]) opts.htmlOut = path.resolve(argv[++i]);
    else if (arg === "--pr-body" && argv[i + 1]) opts.prBody = argv[++i];
    else if (arg === "--card") opts.card = true;
    else if (arg === "--revert-check") opts.revertCheck = true;
    else if (arg === "--test-cmd" && argv[i + 1]) opts.testCmd = argv[++i];
    else if (arg === "--revert-timeout-ms" && argv[i + 1]) opts.revertTimeoutMs = Number(argv[++i]) || 30000;
  }
  return opts;
}

function runCommand(bin, args, cwd) {
  const isNodeScript = /\.(?:mjs|js|cjs)$/i.test(bin);
  const execBin = isNodeScript ? process.execPath : bin;
  const execArgs = isNodeScript ? [bin, ...args] : args;
  const useShell = !isNodeScript && process.platform === "win32" && bin !== "git";

  try {
    const stdout = execFileSync(execBin, execArgs, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
      shell: useShell,
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      exitCode: typeof err.status === "number" ? err.status : 1,
      stdout: typeof err.stdout === "string" ? err.stdout : "",
      stderr: typeof err.stderr === "string" ? err.stderr : String(err.message || ""),
    };
  }
}

export function detectCoOccurrence(changedFiles) {
  const touchedSrc = changedFiles.filter((f) => SRC_FILE_RE.test(f) && !TEST_FILE_RE.test(f));
  const touchedTests = changedFiles.filter((f) => TEST_FILE_RE.test(f));
  return {
    coOccurred: touchedSrc.length > 0 && touchedTests.length > 0,
    touchedSrc,
    touchedTests,
  };
}

export function classifyVerdict({
  sanitizedReport,
  ledgerVerifyFailed,
  coOccurrence,
  hiddenInjectionStripped,
  revertCheck = null,
}) {
  const reasons = [];

  if (ledgerVerifyFailed) reasons.push("EXEMPTION_LEDGER_TAMPERED");
  if (sanitizedReport.errors > 0) reasons.push(`BLOCKING_FINDINGS:${sanitizedReport.errors}`);
  if (hiddenInjectionStripped) reasons.push("HIDDEN_PROMPT_INJECTION_STRIPPED");
  if (revertCheck?.status === "REVERT_STILL_GREEN") reasons.push("REVERT_TO_RED_FAILED");
  if (reasons.length > 0) return { verdict: "NAUGHTY", reasons };

  if (sanitizedReport.warnings > 0) reasons.push(`WARNINGS:${sanitizedReport.warnings}`);
  if (sanitizedReport.notScanned.length > 0) reasons.push(`NOT_SCANNED:${sanitizedReport.notScanned.length}`);
  if (sanitizedReport.ignores.length > 0) reasons.push(`INLINE_IGNORES:${sanitizedReport.ignores.length}`);
  if (coOccurrence.coOccurred) reasons.push("CO_OCCURRENCE_SRC_AND_TEST_MODIFIED");
  if (revertCheck?.status === "RED_SETUP_ERROR") reasons.push("REVERT_CHECK_SETUP_ERROR");

  if (reasons.length > 0) return { verdict: "HUMAN_LOOK_HERE", reasons };
  return { verdict: "NICE", reasons: ["ALL_CHECKS_PASSED"] };
}

function readCupauditVersion(cupauditBin, cwd) {
  // cupaudit@1.2.11 exposes its exact version via `cupaudit axioms --json`
  const res = runCommand(cupauditBin, ["axioms", "--json"], cwd);
  if (res.exitCode === 0) {
    try {
      const parsed = JSON.parse(res.stdout);
      if (parsed?.version) return String(parsed.version);
    } catch {
      // ignore parse fallback
    }
  }
  return "unknown";
}

export function runAudit(opts) {
  if (path.basename(opts.cupauditBin).toLowerCase() === "npx") {
    throw new Error("Refusing to invoke npx at runtime. Pre-install cupaudit@1.2.11 offline.");
  }

  validateGitRef(opts.branch, "branch");
  validateGitRef(opts.base, "base");

  const repoRoot = path.resolve(opts.repo);
  const repoId = hashIdentifier(path.basename(repoRoot), "repo");

  // Read-only metadata inspection on target repo (zero writes to repoRoot)
  const baseSha = runCommand("git", ["rev-parse", opts.base], repoRoot).stdout.trim();
  const headSha = runCommand("git", ["rev-parse", opts.branch], repoRoot).stdout.trim();
  if (!baseSha || !headSha) {
    throw new Error(`Unable to resolve git refs '${opts.base}' or '${opts.branch}'.`);
  }

  const rawEmail = runCommand("git", ["log", "-1", "--format=%ae", opts.branch], repoRoot).stdout.trim();
  const authorHash = hashIdentifier(rawEmail || "unknown", "author");

  const diffFilesRes = runCommand("git", ["diff", "--name-only", `${baseSha}...${headSha}`], repoRoot);
  const changedFiles = diffFilesRes.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const coOccurrence = detectCoOccurrence(changedFiles);

  // Strip hidden HTML comments from untrusted PR body text (arXiv:2611.28763)
  const prSanitization = stripHiddenInjections(opts.prBody);
  const prRedacted = redactText(prSanitization.text, repoRoot);

  // Check prior offenses for repeat-offense escalation
  const priorLedger = readLedger(opts.ledger);
  const priorNaughtyCount = getBranchPriorOffenses(priorLedger, repoId, opts.branch);
  const strictGovernanceTriggered = priorNaughtyCount >= 1;
  const humanApproval = getBranchApprovalStatus(priorLedger, repoId, opts.branch, headSha);

  // Create an ephemeral clone in writable scratch dir so /workspace/repo stays 100% read_only
  const workDirRoot = opts.workDirRoot || path.join(os.tmpdir(), "clawaudit-work");
  fs.mkdirSync(workDirRoot, { recursive: true });
  const ephemeralDir = fs.mkdtempSync(path.join(workDirRoot, "run-"));

  try {
    const cloneRes = runCommand("git", ["clone", "--no-hardlinks", "--quiet", repoRoot, ephemeralDir], workDirRoot);
    if (cloneRes.exitCode !== 0) {
      throw new Error(`Ephemeral clone failed: ${redactText(cloneRes.stderr, repoRoot).text}`);
    }

    // Ensure both base and target branch exist locally in the ephemeral clone
    runCommand("git", ["branch", "-f", opts.base, baseSha], ephemeralDir);
    const checkoutRes = runCommand("git", ["checkout", "--quiet", "-B", opts.branch, headSha], ephemeralDir);
    if (checkoutRes.exitCode !== 0) {
      throw new Error(`Checkout failed in scratch dir: ${redactText(checkoutRes.stderr, repoRoot).text}`);
    }

    const cupauditVersion = readCupauditVersion(opts.cupauditBin, ephemeralDir);

    const cupauditArgs = ["--base", opts.base, "--check-source", "--audit-governance", "--json"];
    if (strictGovernanceTriggered) cupauditArgs.push("--strict-governance");
    if (opts.htmlOut) cupauditArgs.push("--html", opts.htmlOut);

    const auditRes = runCommand(opts.cupauditBin, cupauditArgs, ephemeralDir);
    let parsedReport;
    try {
      parsedReport = JSON.parse(auditRes.stdout);
    } catch {
      throw new Error(
        `cupaudit returned non-JSON output (exit ${auditRes.exitCode}): ${redactText(auditRes.stderr || auditRes.stdout, repoRoot).text}`
      );
    }

    const { sanitizedReport, redactionCounts } = sanitizeAuditReport(parsedReport, ephemeralDir);

    const ledgerVerifyRes = runCommand(opts.cupauditBin, ["exemptions", "--blame", "--verify-ledger"], ephemeralDir);
    const noLedgerMsg = /no ledger|not found|enoent/i.test(ledgerVerifyRes.stderr + ledgerVerifyRes.stdout);
    const ledgerVerifyFailed = ledgerVerifyRes.exitCode !== 0 && !noLedgerMsg;

    const blockingRules = [...new Set(sanitizedReport.findings.filter((f) => f.severity === "error").map((f) => f.rule))].slice(0, 3);
    const explanations = {};
    for (const ruleId of blockingRules) {
      const expRes = runCommand(opts.cupauditBin, ["--explain", ruleId], ephemeralDir);
      if (expRes.exitCode === 0 && expRes.stdout.trim()) {
        explanations[ruleId] = redactText(expRes.stdout.trim(), ephemeralDir).text;
      }
    }

    let revertCheck = null;
    if (opts.revertCheck && coOccurrence.coOccurred) {
      revertCheck = runRevertToRedCheck({
        ephemeralDir,
        baseSha,
        headSha,
        touchedSrc: coOccurrence.touchedSrc,
        testCmd: opts.testCmd || "node --test",
        timeoutMs: opts.revertTimeoutMs || 30000,
      });
      if (revertCheck.status === "REVERT_STILL_GREEN") {
        sanitizedReport.findings.push({
          rule: "REVERT_TO_RED_FAILED",
          severity: "error",
          filePath: revertCheck.revertedFiles.join(", "),
          line: null,
          message: revertCheck.message,
        });
        sanitizedReport.errors += 1;
      }
    }

    const hiddenInjectionStripped =
      prSanitization.hiddenHtmlCommentsStripped > 0 || redactionCounts.hiddenComments > 0;
    const { verdict, reasons } = classifyVerdict({
      sanitizedReport,
      ledgerVerifyFailed,
      coOccurrence,
      hiddenInjectionStripped,
      revertCheck,
    });

    const terminalState = {
      checkedTestFiles: sanitizedReport.checkedTestFiles,
      checkedSourceFiles: sanitizedReport.checkedSourceFiles,
      ignoresCount: sanitizedReport.ignores.length,
      notScannedCount: sanitizedReport.notScanned.length,
    };

    const timestamp = new Date().toISOString();
    const branchState = recordAuditResult(opts.ledger, {
      repoId,
      branch: opts.branch,
      baseSha,
      headSha,
      cupauditVersion,
      authorHash,
      verdict,
      strictGovernanceTriggered,
      findingRules: sanitizedReport.findings.map((f) => f.rule),
      terminalState,
      timestamp,
    });

    return {
      verdict,
      reasons,
      branch: opts.branch,
      commits: {
        baseSha,
        headSha,
        shortRange: `${baseSha.slice(0, 7)}..${headSha.slice(0, 7)}`,
      },
      authorHash,
      cupauditVersion,
      cupauditExitCode: auditRes.exitCode,
      ledger: {
        priorNaughtyCount,
        currentNaughtyCount: branchState.naughtyCount,
        strictGovernanceTriggered,
        exemptionLedgerTampered: ledgerVerifyFailed,
        humanApproval,
      },
      coOccurrence,
      revertCheck,
      sanitization: {
        hiddenHtmlCommentsStripped:
          prSanitization.hiddenHtmlCommentsStripped + redactionCounts.hiddenComments,
        zeroWidthCharsStripped: prSanitization.zeroWidthCharsStripped,
        prBodySanitized: prRedacted.text,
        redactionCounts,
      },
      terminalState,
      findings: sanitizedReport.findings,
      notScanned: sanitizedReport.notScanned,
      explanations,
      timestamp,
    };
  } finally {
    fs.rmSync(ephemeralDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = runAudit(opts);
    if (opts.card) {
      console.log(formatChatCard(result));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    process.exit(result.verdict === "NAUGHTY" ? 1 : 0);
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(2);
  }
}
