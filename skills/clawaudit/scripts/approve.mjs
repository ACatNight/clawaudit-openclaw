#!/usr/bin/env node
/**
 * Records a human-in-the-loop approval or rejection decision in the SHA-pinned ledger.
 */

import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { hashIdentifier, redactText } from "./redact.mjs";
import { recordHumanDecision } from "./ledger.mjs";

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._\/-]+$/;

function validateGitRef(ref, label) {
  if (!ref || ref.startsWith("-") || ref.includes("..") || !SAFE_GIT_REF_RE.test(ref)) {
    throw new Error(`Invalid ${label} ref: ${ref}`);
  }
}

function parseArgs(argv) {
  const opts = {
    repo: process.cwd(),
    branch: "",
    decision: "",
    reviewer: "reviewer",
    reason: "",
    ledger: path.resolve(process.cwd(), "state/audit-ledger.json"),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--repo" && argv[i + 1]) opts.repo = path.resolve(argv[++i]);
    else if (arg === "--branch" && argv[i + 1]) opts.branch = argv[++i];
    else if (arg === "--decision" && argv[i + 1]) opts.decision = argv[++i].toLowerCase();
    else if (arg === "--reviewer" && argv[i + 1]) opts.reviewer = argv[++i];
    else if (arg === "--reason" && argv[i + 1]) opts.reason = argv[++i];
    else if (arg === "--ledger" && argv[i + 1]) opts.ledger = path.resolve(argv[++i]);
  }
  return opts;
}

export function submitHumanDecision(opts) {
  validateGitRef(opts.branch, "branch");
  if (!["approve", "reject"].includes(opts.decision)) {
    throw new Error("Decision must be 'approve' or 'reject'.");
  }
  if (!opts.reason || opts.reason.trim().length < 4) {
    throw new Error("A concise reason (>= 4 chars) is required for auditability.");
  }

  const repoRoot = path.resolve(opts.repo);
  const headSha = execFileSync("git", ["rev-parse", opts.branch], { cwd: repoRoot, encoding: "utf8" }).trim();
  const repoId = hashIdentifier(path.basename(repoRoot), "repo");
  const reviewerHash = hashIdentifier(opts.reviewer, "reviewer");
  const sanitizedReason = redactText(opts.reason, repoRoot).text;

  return recordHumanDecision(opts.ledger, {
    repoId,
    branch: opts.branch,
    headSha,
    decision: opts.decision.toUpperCase(),
    reviewerHash,
    reason: sanitizedReason,
    timestamp: new Date().toISOString(),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const entry = submitHumanDecision(opts);
    console.log(JSON.stringify(entry, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ error: err.message }));
    process.exit(1);
  }
}
