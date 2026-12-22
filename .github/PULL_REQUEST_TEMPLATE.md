## What Changed
<!-- Briefly describe what this PR fixes or adds. -->

## Unpolished Real Artifact (Required)
<!-- Attach at least 1 unpolished proof that this actually works (raw terminal output, real diff, or cross-session verification) — not just an AI summary. -->
- [ ] Attached raw terminal output / real diff / cross-session verification below

## Guardrail Checklist
- [ ] If both `src/` and `test/` changed, verified with `--revert-check` (Revert-to-Red) so tests actually fail when the fix is reverted
- [ ] Checked non-happy paths where applicable (double-submit guard, error-branch cleanup/unlock, stale state)
- [ ] No new `.skip`, weakened assertions, or unapproved runner-config exclusions
- [ ] No secrets, personal emails, or hidden HTML comments in PR text
