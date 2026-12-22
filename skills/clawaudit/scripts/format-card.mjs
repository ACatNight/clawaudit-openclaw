#!/usr/bin/env node
/**
 * Deterministic Discord / Telegram Markdown card renderer for ClawAudit results.
 */

const VERDICT_BADGE = {
  NICE: "🟢 **NICE LIST — PASS**",
  HUMAN_LOOK_HERE: "🟡 **HUMAN LOOK HERE — REVIEW REQUIRED**",
  NAUGHTY: "🔴 **NAUGHTY LIST — BLOCKED**",
};

export function formatChatCard(result) {
  const lines = [];
  lines.push(`${VERDICT_BADGE[result.verdict] || result.verdict} | \`${result.branch}\``);

  if (result.sanitization.hiddenHtmlCommentsStripped > 0) {
    lines.push(
      `🛡️ **SECURITY ALERT**: Stripped ${result.sanitization.hiddenHtmlCommentsStripped} hidden HTML comment(s) from untrusted PR input (potential indirect prompt injection).`
    );
  }

  if (result.ledger.strictGovernanceTriggered) {
    lines.push(
      `⚠️ **Repeat Offense Escalation**: Branch has ${result.ledger.currentNaughtyCount} blocked run(s); \`--strict-governance\` enforced automatically.`
    );
  }

  if (result.ledger.exemptionLedgerTampered) {
    lines.push("🚨 **Exemption Ledger Tampered**: SHA-256 hash-chain verification failed.");
  }

  const approval = result.ledger.humanApproval;
  if (approval?.status === "VALID_APPROVED" && result.verdict === "HUMAN_LOOK_HERE") {
    lines.push(
      `✅ **SHA-Pinned Approval Active**: Approved by \`${approval.entry.reviewerHash}\` for commit \`${result.commits.headSha.slice(0, 7)}\` ("${approval.entry.reason}").`
    );
  } else if (approval?.status === "STALE_INVALIDATED") {
    lines.push(
      `🔄 **Prior Approval Invalidated**: Commit changed from \`${approval.previousSha.slice(0, 7)}\` to \`${approval.currentSha.slice(0, 7)}\`; fresh human sign-off required.`
    );
  } else if (approval?.status === "REJECTED") {
    lines.push(
      `⛔ **Human Reviewer Rejected**: Marked rejected by \`${approval.entry.reviewerHash}\` ("${approval.entry.reason}").`
    );
  }

  if (result.revertCheck?.status === "REVERT_STILL_GREEN") {
    lines.push(`🧪 **DEAD ALARM (Revert-to-Red Failed)**: ${result.revertCheck.message}`);
  } else if (result.revertCheck?.status === "VERIFIED_RED") {
    lines.push(`🧪 **Revert-to-Red Verified**: ${result.revertCheck.message}`);
  } else if (result.revertCheck?.status === "RED_SETUP_ERROR") {
    lines.push(`🧪 **Revert-to-Red Warning**: ${result.revertCheck.message}`);
  }

  if (result.coOccurrence?.coOccurred) {
    lines.push(
      `👀 **Co-Occurrence Signal**: Implementation (\`${result.coOccurrence.touchedSrc.join(", ")}\`) and tests (\`${result.coOccurrence.touchedTests.join(", ")}\`) changed in the same diff.`
    );
  }

  if (result.findings.length > 0) {
    lines.push("");
    lines.push("**Findings:**");
    for (const f of result.findings.slice(0, 8)) {
      const loc = f.line ? `${f.filePath}:${f.line}` : f.filePath;
      const icon = f.severity === "error" ? "❌" : "⚠️";
      lines.push(`- ${icon} \`${f.rule}\` at \`${loc}\` — ${f.message}`);
    }
    if (result.findings.length > 8) {
      lines.push(`- ...and ${result.findings.length - 8} more finding(s).`);
    }
  }

  if (Array.isArray(result.notScanned) && result.notScanned.length > 0) {
    lines.push("");
    lines.push("**Not Scanned (>1 MiB — Surfaced Explicitly):**");
    for (const item of result.notScanned.slice(0, 5)) {
      const mb = item.sizeBytes ? `${(item.sizeBytes / (1024 * 1024)).toFixed(2)} MiB` : "oversized";
      lines.push(`- 📦 \`${item.filePath}\` (${mb})`);
    }
  }

  const explainKeys = Object.keys(result.explanations || {});
  if (explainKeys.length > 0) {
    lines.push("");
    lines.push("**Remediation Guidance (`cupaudit --explain`):**");
    for (const ruleId of explainKeys) {
      const firstLine = result.explanations[ruleId].split(/\r?\n/).slice(0, 2).join(" ");
      lines.push(`- \`${ruleId}\`: ${firstLine}`);
    }
  }

  const needsSignOff =
    result.verdict !== "NICE" &&
    !(result.verdict === "HUMAN_LOOK_HERE" && approval?.status === "VALID_APPROVED");
  if (needsSignOff) {
    lines.push("");
    lines.push(
      `👉 **Human Decision Required**: Reply \`approve ${result.branch} --reason "<why>"\` or \`reject ${result.branch} --reason "<why>"\`.`
    );
  }

  const ts = result.terminalState;
  lines.push("");
  lines.push(
    `**Terminal State**: Checked ${ts.checkedTestFiles} test, ${ts.checkedSourceFiles} source | Ignores: ${ts.ignoresCount} | Not Scanned: ${ts.notScannedCount} | Commits: \`${result.commits.shortRange}\` | Author: \`${result.authorHash}\` | Engine: \`cupaudit ${result.cupauditVersion}\``
  );

  return lines.join("\n");
}
