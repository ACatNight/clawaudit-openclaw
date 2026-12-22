#!/usr/bin/env node
/**
 * Reproducible, SHA-pinned, redacted audit & human-approval state ledger.
 * Never persists raw code snippets, raw emails, or secrets.
 */

import fs from "node:fs";
import path from "node:path";

const EMPTY_LEDGER = {
  schemaVersion: 2,
  branches: {},
  approvals: [],
  history: [],
};

export function readLedger(ledgerPath) {
  if (!ledgerPath || !fs.existsSync(ledgerPath)) {
    return structuredClone(EMPTY_LEDGER);
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
    return {
      schemaVersion: 2,
      branches: parsed?.branches && typeof parsed.branches === "object" ? parsed.branches : {},
      approvals: Array.isArray(parsed?.approvals) ? parsed.approvals : [],
      history: Array.isArray(parsed?.history) ? parsed.history : [],
    };
  } catch {
    return structuredClone(EMPTY_LEDGER);
  }
}

function writeLedger(ledgerPath, ledger) {
  fs.mkdirSync(path.dirname(path.resolve(ledgerPath)), { recursive: true });
  fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2) + "\n", "utf8");
}

export function getBranchPriorOffenses(ledger, repoId, branch) {
  const key = `${repoId}::${branch}`;
  const entry = ledger.branches[key];
  return entry ? Number(entry.naughtyCount || 0) : 0;
}

export function getBranchApprovalStatus(ledger, repoId, branch, currentHeadSha) {
  const matching = (ledger.approvals || []).filter(
    (a) => a.repoId === repoId && a.branch === branch
  );
  if (matching.length === 0) {
    return { status: "NONE", entry: null };
  }
  const latest = matching[matching.length - 1];
  if (latest.headSha === currentHeadSha) {
    return {
      status: latest.decision === "APPROVE" ? "VALID_APPROVED" : "REJECTED",
      entry: latest,
    };
  }
  return {
    status: "STALE_INVALIDATED",
    previousSha: latest.headSha,
    currentSha: currentHeadSha,
    entry: latest,
  };
}

export function recordAuditResult(ledgerPath, record) {
  const ledger = readLedger(ledgerPath);
  const key = `${record.repoId}::${record.branch}`;
  const prev = ledger.branches[key] || {
    naughtyCount: 0,
    humanReviewCount: 0,
    niceCount: 0,
    lastHeadSha: null,
  };

  const next = {
    naughtyCount: prev.naughtyCount + (record.verdict === "NAUGHTY" ? 1 : 0),
    humanReviewCount: prev.humanReviewCount + (record.verdict === "HUMAN_LOOK_HERE" ? 1 : 0),
    niceCount: prev.niceCount + (record.verdict === "NICE" ? 1 : 0),
    lastHeadSha: record.headSha,
    lastVerdict: record.verdict,
    updatedAt: record.timestamp,
  };

  ledger.branches[key] = next;
  ledger.history.push({
    repoId: record.repoId,
    branch: record.branch,
    baseSha: record.baseSha,
    headSha: record.headSha,
    cupauditVersion: record.cupauditVersion,
    authorHash: record.authorHash,
    verdict: record.verdict,
    strictGovernanceTriggered: Boolean(record.strictGovernanceTriggered),
    findingRules: record.findingRules,
    terminalState: record.terminalState,
    timestamp: record.timestamp,
  });

  if (ledger.history.length > 200) {
    ledger.history = ledger.history.slice(-200);
  }

  writeLedger(ledgerPath, ledger);
  return next;
}

export function recordHumanDecision(ledgerPath, decisionRecord) {
  const ledger = readLedger(ledgerPath);
  const entry = {
    repoId: decisionRecord.repoId,
    branch: decisionRecord.branch,
    headSha: decisionRecord.headSha,
    decision: decisionRecord.decision,
    reviewerHash: decisionRecord.reviewerHash,
    reason: decisionRecord.reason,
    timestamp: decisionRecord.timestamp,
  };
  ledger.approvals.push(entry);
  if (ledger.approvals.length > 200) {
    ledger.approvals = ledger.approvals.slice(-200);
  }
  writeLedger(ledgerPath, ledger);
  return entry;
}
