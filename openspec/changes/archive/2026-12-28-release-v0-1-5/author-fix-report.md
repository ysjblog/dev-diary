# Author Fix Report — release-v0-1-5

## addressed

- **F1 — exact publication authority**
  - specSection: `proposal.md` / Why, Non-Goals, Scope
  - whatChanged: Replaced the stale broad 2026-10-05 authorization claim with the user's exact 2026-10-22 authorization for isolated acceptance and conditional normal publication; force push, history clearing, replacement and unrelated deletion remain excluded.
  - concernTags: `design-contract`
  - verifyString: `使用者在 2026-10-22 授權`
- **F2 — installer failure recovery**
  - specSection: `design.md` / Decisions and Migration and Rollback; delta requirement
  - whatChanged: Stage launcher and plist separately, validate both before promotion, replace the registration atomically, and restore prior source bytes, registration and loaded state on failure. Source tests cover syntax validation, atomic promotion and rollback.
  - concernTags: `execution-order`, `design-contract`
  - verifyString: `Validate Bash syntax and plist syntax before promoting either live file.`
- **F3 — public database upgrade compatibility**
  - specSection: `design.md` / Decisions and Migration and Rollback; delta Compatibility and Migration
  - whatChanged: Corrected the public v0.1.4 source schema to version 8, documented upgrade to version 10, and added a populated public-schema fixture with row preservation, deterministic backfills and reopen idempotency coverage.
  - concernTags: `data-facts`, `field-type`
  - verifyString: `v0.1.4 public schema is version 8`
- **F4 — isolated background service boundary**
  - specSection: delta LaunchAgent requirement and temporary-HOME scenario; design acceptance boundary; test plan
  - whatChanged: The plist pins `HOME` to the App's HOME; before any writes, code verifies that HOME matches the current OS account. A temporary HOME under the active account is rejected, and only a separate macOS account/GUI domain may exercise installation. Missing that domain blocks release.
  - concernTags: `execution-order`, `design-contract`
  - verifyString: `matches the current OS account's home`
- **F5 — outgoing Git history privacy evidence**
  - specSection: `design.md` / Decisions; `tasks.md` / 2.3 and 4.2; test plan privacy row
  - whatChanged: Required fetching and confirming the publication base, enumerating outgoing objects with `git rev-list --objects origin/main..HEAD`, scanning every outgoing blob's bytes, recording object ids/count and scanner dispositions, and binding the receipt to source and DMG digests.
  - concernTags: `readers-writers`, `design-contract`
  - verifyString: `git rev-list --objects origin/main..HEAD`

## skipped

- None.

## summary

All five findings from the plan-3 initial review have one consolidated response. Code, fixture, and test changes are in the candidate worktree; the fresh plan-6 closer must verify them against the live sources. The current account still has no separate GUI launchd domain, so full LaunchAgent installation acceptance may remain blocked even if Core startup and package checks pass.
