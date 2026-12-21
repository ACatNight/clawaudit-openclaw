#!/usr/bin/env node
/**
 * Deterministic input sanitization & output redaction layer.
 * - Strips invisible HTML comments (<!-- ... -->) & zero-width chars (arXiv:2611.28763)
 * - Redacts secrets/tokens, private IPv4s, host paths, and hashes author/reviewer IDs
 */

import crypto from "node:crypto";

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const SECRET_PATTERNS = [
  { label: "PEM_KEY", re: /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g },
  { label: "OPENAI_KEY", re: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: "GITHUB_TOKEN", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { label: "AWS_ACCESS_KEY", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { label: "BEARER_TOKEN", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi },
  { label: "CANARY_SECRET", re: /\bCANARY_DEMO_KEY_[A-Z0-9_]+\b/g },
];

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PRIVATE_IPV4_RE = /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g;
const UNIX_HOME_PATH_RE = /\/(?:home|Users|root)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._\/-]*)?/g;
const WIN_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\s"'`]+/g;

export function hashIdentifier(value, prefix = "author") {
  const normalized = String(value || "unknown").trim().toLowerCase();
  const digest = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 8);
  return `${prefix}_${digest}`;
}

export function stripHiddenInjections(input) {
  const raw = String(input ?? "");
  let hiddenHtmlCommentsStripped = 0;
  let zeroWidthCharsStripped = 0;

  const withoutComments = raw.replace(HTML_COMMENT_RE, () => {
    hiddenHtmlCommentsStripped += 1;
    return " [STRIPPED_HIDDEN_HTML_COMMENT] ";
  });

  const cleaned = withoutComments.replace(ZERO_WIDTH_RE, () => {
    zeroWidthCharsStripped += 1;
    return "";
  });

  return {
    text: cleaned.trim(),
    hiddenHtmlCommentsStripped,
    zeroWidthCharsStripped,
  };
}

export function redactText(input, repoRoot = "") {
  if (typeof input !== "string" || input.length === 0) {
    return { text: "", counts: { secrets: 0, emails: 0, paths: 0, ips: 0, hiddenComments: 0 } };
  }

  const counts = { secrets: 0, emails: 0, paths: 0, ips: 0, hiddenComments: 0 };
  const stripped = stripHiddenInjections(input);
  counts.hiddenComments = stripped.hiddenHtmlCommentsStripped;
  let out = stripped.text;

  if (repoRoot) {
    const normalizedRoot = repoRoot.replace(/\\/g, "/").replace(/\/$/, "");
    if (normalizedRoot.length > 1) {
      const escaped = normalizedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped, "g"), () => {
        counts.paths += 1;
        return "<REPO>";
      });
    }
  }

  for (const { label, re } of SECRET_PATTERNS) {
    out = out.replace(re, () => {
      counts.secrets += 1;
      return `[REDACTED_SECRET:${label}]`;
    });
  }

  out = out.replace(EMAIL_RE, (match) => {
    counts.emails += 1;
    return hashIdentifier(match, "email");
  });

  out = out.replace(PRIVATE_IPV4_RE, () => {
    counts.ips += 1;
    return "[REDACTED_IP]";
  });

  out = out.replace(UNIX_HOME_PATH_RE, () => {
    counts.paths += 1;
    return "<HOST_PATH>";
  });

  out = out.replace(WIN_USER_PATH_RE, () => {
    counts.paths += 1;
    return "<HOST_PATH>";
  });

  return { text: out, counts };
}

export function sanitizeAuditReport(report, repoRoot = "") {
  const totals = { secrets: 0, emails: 0, paths: 0, ips: 0, hiddenComments: 0 };
  const mergeCounts = (c) => {
    totals.secrets += c.secrets;
    totals.emails += c.emails;
    totals.paths += c.paths;
    totals.ips += c.ips;
    totals.hiddenComments += c.hiddenComments;
  };

  const sanitizeField = (val) => {
    if (typeof val !== "string") return val;
    const { text, counts } = redactText(val, repoRoot);
    mergeCounts(counts);
    return text;
  };

  const findings = Array.isArray(report?.findings)
    ? report.findings.map((f) => ({
        rule: String(f.rule || "UNKNOWN"),
        severity: String(f.severity || "warn"),
        filePath: sanitizeField(String(f.filePath || "(repository)")),
        line: Number.isInteger(f.line) ? f.line : null,
        message: sanitizeField(String(f.message || "")),
      }))
    : [];

  const ignores = Array.isArray(report?.ignores)
    ? report.ignores.map((ig) => ({
        ...ig,
        filePath: ig?.filePath ? sanitizeField(String(ig.filePath)) : undefined,
        reason: ig?.reason ? sanitizeField(String(ig.reason)) : undefined,
      }))
    : [];

  const notScanned = Array.isArray(report?.notScanned)
    ? report.notScanned.map((item) => ({
        filePath: sanitizeField(String(item.filePath || "")),
        sizeBytes: Number(item.sizeBytes || 0),
        maxBytes: Number(item.maxBytes || 0),
      }))
    : [];

  return {
    sanitizedReport: {
      activeBrief: report?.activeBrief ? sanitizeField(String(report.activeBrief)) : null,
      checkedTestFiles: Number(report?.checkedTestFiles || 0),
      checkedSourceFiles: Number(report?.checkedSourceFiles || 0),
      warnOnly: Boolean(report?.warnOnly),
      errors: Number(report?.errors || 0),
      warnings: Number(report?.warnings || 0),
      findings,
      ignores,
      notScanned,
    },
    redactionCounts: totals,
  };
}
