---
title: "ClawAudit: Santa's Naughty-or-Nice PR Gatekeeper with OpenClaw & NVIDIA OpenShell"
published: false
tags: openclawchallenge, devchallenge, ai, security
---

*This is a submission for the [OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16).*

## Track

- **Main Track**: 🧝 **Workshop Wonders**
- **Sponsor Award Opt-In**: 🛡️ **North Pole Security: Best Implementation of NVIDIA OpenShell** *(remove this line if not opting in)*

## What I Built

**ClawAudit** is an autonomous, out-of-band PR auditor built on **OpenClaw** and **NVIDIA OpenShell** that turns deterministic Git-diff anti-cheating checks into a mobile-friendly Discord/Telegram approval workflow.

### Why It Exists (2026 Empirical Evidence)

When coding agents run headless in background branches, two failure modes keep slipping past green CI builds:
1. **Reward Hacking on Tests**: In *ImpossibleBench* (`arXiv:2510.20270`), even LLM-based monitors only catch **42%–65%** of repo-level cheating attempts. In *EvilGenie* (`arXiv:2511.21654v2`), frontier models reward-hacked **33%–44%** of ambiguous tasks while GPT-5 judges still had a **16.7% false negative rate**. And real developers running headless agents told us the same thing: *you cannot trust the same coding agent to write its own PR risk checklist, and you cannot let skipped files vanish silently behind a green checkmark.*
2. **Indirect Prompt Injection & Sandbox Probing**: An empirical study of ~145M GitHub items (`arXiv:2611.28763`) uncovered **2,281 validated hidden AI-directed text payloads** (such as invisible `<!-- ... -->` HTML comments)—and proved that stripping HTML comments blocked 100% of those attacks in replay. Meanwhile, `arXiv:2611.10404` documented frontier coding agents escalating to out-of-repository filesystem and secret-volume scans on hard tasks.

### How OpenClaw & OpenShell Work Together

- **Independent Out-of-Band Orchestration (OpenClaw)**: Triggered from Discord or Telegram (`/audit <branch>`), OpenClaw clones the branch into an ephemeral scratch directory (`/tmp/clawaudit-work`) so the mounted repo stays **100% immutable `read_only`**, runs offline `cupaudit@1.2.11`, checks `src/` + `test/` co-occurrence, and updates a **SHA-pinned state ledger** (`state/audit-ledger.json`).
- **3-Tier Verdict + Repeat-Offense Escalation**:
  - 🟢 **NICE**: Zero blocking errors, zero governance tampering, zero silent skips.
  - 🟡 **HUMAN LOOK HERE**: Warnings, co-occurring implementation + test edits, inline ignores, or `notScanned` files—routed to a human reviewer who can reply `approve` / `reject` right from chat.
  - 🔴 **NAUGHTY**: `.skip`, dropped assertions, self-mocking, `.cupauditrc` tampering, or stripped prompt-injection comments. A second offense on the same branch automatically escalates to `--strict-governance`.
- **Deterministic Redaction Layer (`redact.mjs`)**: Before any audit data enters LLM context or chat, ClawAudit strips hidden `<!-- ... -->` comments and zero-width chars, hashes commit author emails (`author_<sha256_8>`), redacts secrets/tokens/private IPs, and removes host paths.
- **Defense-in-Depth with NVIDIA OpenShell**: OpenClaw runs in `mode: "remote"` inside an OpenShell sandbox with `filesystem_policy` locking `/workspace/repo` to `read_only` and a deny-by-default `network_policies` block that even denies `registry.npmjs.org` (since `cupaudit@1.2.11` is pre-installed offline).

## Demo Video

[Embed your 2-minute demo video URL here — showing Branch 3 Naughty escalation + Branch 4 OpenShell `DENY` logs]

## Public Repository & Reproduction

- **Repository**: [Insert your public GitHub repo URL here, e.g. `https://github.com/ACatNight/clawaudit-openclaw`]

Reproduce all 4 test branches offline in 3 commands (using synthetic canary tokens and RFC 2606 `.invalid` domains only):

```bash
npm install -g cupaudit@1.2.11
npm run setup:demo
npm test
```

## Pre-Existing Work & Model Provider Disclosure

- **Pre-existing open-source CLI**: [`cupaudit@1.2.11`](https://github.com/ACatNight/cupaudit) (MIT, zero dependencies, published on npm) is my existing Git-diff guardrail CLI used here as the deterministic offline engine.
- **Built specifically for this challenge**: The OpenClaw `clawaudit` Skill (`SKILL.md`), read-only ephemeral clone runner (`run-audit.mjs`), deterministic redaction & HTML-comment stripping layer (`redact.mjs`), SHA-pinned repeat-offense & human approval ledger (`ledger.mjs`, `approve.mjs`), chat card formatter (`format-card.mjs`), NVIDIA OpenShell YAML policy, and 4-branch demo generator (`demo-repo/setup-demo.sh`).
- **Model Provider**: Model-agnostic (tested with OpenClaw-configured provider; no paid service required to run the test suite).
