---
openspec_level: o3
template_version: owner-workflow/v1
change: improve-daily-summary-no-session
reasons: production_contract
---
# Change Proposal: improve-daily-summary-no-session

## 中文摘要

每天的目標日期都要有可讀的專案摘要與日期日記。當某個專案當天沒有
active session 時，只更新「摘要日期」並保留原本的專案進度；日期日記
寫成白話的「今天沒有 active session」。當有 active session 時，專案摘要
與日期日記都要用白話整理今天做了什麼、發現什麼、解決什麼與下一步。

## Why

The current Feature Spec tells the scheduler to skip the date-diary row when a
project has no target-date session. The installed runtime consequently leaves
empty date blocks and also calls the rolling project-summary provider for
projects whose target date has no activity. This makes a day look missing and
makes the generated wording sound more certain than the evidence supports.

## What Changes

The scheduler will ensure one date-scoped diary row for every present tracked
project on each processed target date. No-session projects receive deterministic
plain-language text and no provider call. Their existing project-summary body
is preserved while an explicit `summary_date` marker advances. Active-session
projects continue through the provider paths, but their prompts and fallbacks
will use plain Traditional Chinese focused on work, findings, fixes, and next
steps. Durable telemetry and the Settings UI will show project summary, date
diary, and global highlight outcomes separately.

## Scope

### Outcome, Authority, and Data Boundary

The local Core scheduler is the sole writer for scheduled project summaries,
date-scoped project diaries, and the run telemetry shown by the UI. The React
client remains a read-only consumer of Core snapshots. The protected data is
local SQLite content derived from the user's configured project roots and CLI
session metadata; no new cloud, account, or external write authority is added.
The current user authorizes this local behavior change, but this Change does
not authorize publishing, deploying, or rewriting historical diary content.

### Included

- Change the daily scheduler's no-session path so every present project gets
  one `(project_id, target_date)` diary row, unless a confirmed row is
  protected.
- Add a persisted project-summary date marker so no-session runs can advance
  the date without replacing the existing user or AI summary body.
- Make active-session project and date prompts ask for plain-language
  development facts: what was done, what problem was found, what was solved,
  and what remains.
- Expose the project-summary, date-diary, and global-highlight outcomes as
  separate scheduler telemetry in the Settings UI.
- Preserve Taipei-date selection, confirmation protection, provider fallback,
  recovery, redaction, and idempotent scheduler leases.

## Non-Goals

- Do not rescan or reconstruct missing historical sessions.
- Do not silently rewrite existing confirmed diaries, manual summaries, or
  historical AI diary text.
- Do not change the configured AI provider, model, credentials, project-root
  allowlist, Kanban contract, export privacy boundary, or launch schedule.
- Do not publish, deploy, push, merge, install, or delete data.

### Human Gates

Any production deployment, public release, remote Git write, or destructive
historical-data migration remains outside this Change and requires a later
explicit request.

## Capabilities

### Modified Capabilities

- `dev-diary-macos-app`: daily no-session continuity, plain-language diary
  content, and separate scheduler outcome visibility.

## Impact

This changes the Core scheduler, the app-owned SQLite schema patch, project
detail/API response fields, scheduler status telemetry, default AI prompt style,
and the Settings scheduler result panel. Existing summaries, confirmed diaries,
session records, provider configuration, and external boundaries remain intact.

## Risks

The main risks are incorrectly classifying a Taipei-date session, overwriting a
confirmed or user-edited body, treating deterministic no-session text as AI
success, and allowing an older Core/UI pair to misread new telemetry. Tests will
cover date boundaries, legacy schema patching, idempotency, confirmation guards,
provider fallback, and absent telemetry. Rollout remains local and reversible by
code rollback; no down-migration is permitted.

## Completion Evidence

- Strict OpenSpec validation and fresh Author Preflight for this Change.
- O3 compatibility and rollout review receipts bound to the exact revision.
- Level 4 test plan covering empty-day boundaries, confirmed-content protection,
  retry/idempotency, provider fallback, prompt safety, schema compatibility,
  and downstream UI execution.
- Fresh Core unit/integration tests, UI/API tests, typecheck, build, lint,
  security scan, local scheduler smoke, and independent black-box QA.
- Read-only runtime evidence that the installed App's current database remains
  integrity-valid and that no external write or historical rewrite occurred.

## Open Questions

None. The user-facing interpretation of “只更新日期” is resolved in the Delta
Spec: preserve the previous project summary body, update its explicit date
marker, and create a minimal no-active-session summary only when no prior body
exists.
