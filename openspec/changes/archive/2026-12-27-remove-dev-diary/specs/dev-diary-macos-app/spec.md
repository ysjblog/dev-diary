---
openspec_level: o1
template_version: owner-workflow/v1
change: remove-dev-diary
reasons: breadth_full_stack, durable_shared_contract
---
# Delta Spec: dev-diary-macos-app

## 中文摘要

移除各專案的開發日記（專案摘要與日期日記），保留首頁的每日撮要與專案進度。舊資料保留在資料庫與完整備份裡。

## Baseline

Capability: `dev-diary-macos-app`
`openspec/specs/dev-diary-macos-app/spec.md`, plus the pending text in `unify-project-progress-tab`.

## ADDED Requirements

### Requirement: Development diary surfaces are removed

The system SHALL NOT show, generate, edit or export per-project summaries or date diaries, and SHALL NOT call an AI provider to produce them. The project page SHALL NOT have a diary tab or an AI summary status card. Settings SHALL NOT offer the project-diary or date-diary prompt, their scheduler results or the daily Markdown export, and SHALL label the retained agent choice "AI Agent". Stored `project_summaries` and `project_daily_diaries` rows SHALL be kept unchanged, except that worktree consolidation MAY still move them, and SHALL remain in the redacted backup. The home-page AI summary, project progress, the daily schedule and the look-back SHALL keep working.

#### Scenario: Project page

- **WHEN** the user opens a project that has stored diaries
- **THEN** there is no diary tab and no AI summary status card, and the stored rows are unchanged.

#### Scenario: Daily run with active projects

- **WHEN** a daily run targets a date with active projects and AI enabled
- **THEN** progress is refreshed, one home-page summary is produced, the look-back follows its own rules, and no project-summary or date-diary provider call or row write happens.

#### Scenario: Removed endpoints

- **WHEN** a client calls a former diary, project-summary or daily-export endpoint
- **THEN** Core answers not found and writes nothing.

#### Scenario: Full backup keeps old diaries

- **WHEN** the user requests the redacted backup
- **THEN** previously stored summaries and diaries are included with the same redaction as before.

## MODIFIED Requirements

### Requirement: Workspace read and app-owned write paths

The system SHALL provide project detail snapshots for metrics, project progress, tokens, sessions, comments, Project Docs, and read-only Git status, and SHALL persist user writes only to app-owned data. Progress items SHALL use exactly `not_started`, `in_progress`, `needs_confirmation`, and `done`, while project `tracking_status` remains a separate contract.

#### Scenario: User moves a progress item

- **WHEN** the user changes an item status in Projects Workspace
- **THEN** Core persists the status as a user decision, later scans preserve it, and no project file or Git worktree is changed.

### Requirement: Scheduler and runtime lifecycle are fail-safe

The scheduler SHALL preserve its immutable Taipei target date, live lease clock, ownership fence, recovery rules, final transaction, and once-per-date semantics. It SHALL finish the bounded reading step, then decide target-date activity once from persisted sessions and work turns, and SHALL recalculate completeness after the reading step before choosing and finalising work. A project is active on a date when a persisted session starts on that Taipei calendar date or one of its work turns starts or ends on it. The durable status and Run now result SHALL report the home-page highlight and progress outcomes separately. Telemetry recorded before this change SHALL stay readable, and missing or malformed telemetry SHALL be shown as unavailable, not as success.

#### Scenario: Results after the change

- **WHEN** a run completes
- **THEN** `/api/scheduler/daily` and Settings show highlight and progress outcomes, and no project-summary or date-diary result.

#### Scenario: Older run is displayed

- **WHEN** the last run was recorded before this change
- **THEN** its highlight and progress results remain visible.

### Requirement: Scheduler target date and lease time are independent and observable

The system SHALL capture one immutable `Asia/Taipei` target-date instant for each run while lease claim, renewal, expiry checks and completion timestamps use a live clock. A long-running owner that renews MUST retain ownership. Owner id plus lease generation SHALL fence every provider and mutating stage. Renewal failure MUST abort in-flight provider work, and no later provider call or persistent effect may begin under that stale owner. The abort signal and lease assertion MUST cross the highlight and progress generators and their write transactions, and Fetch and owned CLI child processes MUST receive the signal. The result SHALL report real elapsed time, configured provider id, actual agent ids, sanitized fallback categories, one run-level highlight and project-level progress invocations. For progress, `attempted` SHALL equal `provider_success` plus `failed`. An attempted operation MUST end in exactly one of provider success, committed deterministic fallback, or failed.

#### Scenario: Owner loses its lease during provider work

- **WHEN** renewal fails while a provider request is in flight
- **THEN** the stale runner aborts, writes nothing further and records no provider success.

#### Scenario: Provider is unavailable before invocation

- **WHEN** the scheduler Antigravity preflight fails
- **THEN** a failed attempt and safe diagnostic are recorded before any content write.

### Requirement: Failed AI generation has bounded durable recovery

The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics. Background scans SHALL NOT probe AI independently of eligible daily work. A home-page highlight that falls back or fails while AI is configured SHALL persist a failed run with an `AI_PROVIDER_UNAVAILABLE:` error and telemetry. No-activity output SHALL NOT count as provider failure, and progress failure SHALL NOT force a successful highlight to replay. Automatic ticks SHALL prioritize due current-day work, then process at most one oldest incomplete prior date within 30 Taipei days inclusive: a missing date with recorded activity, a marked AI failure, or a date whose highlight is missing, fallback or no-activity despite recorded activity, or did not count a project now active on it. Selection SHALL be rechecked atomically when claiming a lease. The global three-hour backoff, running-lease block, per-date attempt limit and fail-closed handling of malformed failure timestamps SHALL remain. Manual and confirmed highlights SHALL always be preserved; a successful highlight SHALL be preserved unless new activity appeared that it did not count. A successful highlight stored without a record of counted projects SHALL be preserved. Historical repair SHALL NOT call a provider for progress or group, merge or rewrite progress items. Disabled-AI fallback SHALL be terminal until AI is re-enabled.

#### Scenario: Highlight failure is retried

- **WHEN** the highlight fails
- **THEN** the date is failed and, after three hours, only the highlight is regenerated.

#### Scenario: Late activity refreshes the highlight

- **WHEN** a project becomes active on a date after its non-manual highlight was written without it
- **THEN** one bounded repair refreshes that highlight.

#### Scenario: Days finished before this change are left alone

- **WHEN** a date has a successful highlight stored before this change
- **THEN** automatic repair makes no provider call for it.

### Requirement: Redacted exports and privacy boundary

The system SHALL provide a redacted structured backup through a Core export endpoint, omit estimated cost and raw database contents, and redact secret-like or private values according to the export privacy settings.

#### Scenario: User exports a backup

- **WHEN** the user requests the structured backup
- **THEN** Core returns a `devdiary-redacted-backup` artifact containing app-owned structured data and redacted values, without a raw SQLite dump or secret-like token value.

### Requirement: Session-derived calendar projections use Asia/Taipei safely

Every calendar date label, date bucket, or wall-clock hour bucket derived from a UTC `sessions.start_time` timestamp SHALL use `Asia/Taipei`, including Dashboard, Workspace, scheduler material and AI evidence. Complete ISO timestamps shown as audit facts MAY remain UTC only with an explicit `Z` suffix. Stored UTC timestamps SHALL remain unchanged. Internal SQLite date and hour projection helpers MUST accept only trusted qualified identifiers matching `^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$` and MUST reject SQL fragments or user-controlled expressions. Date-scoped historical totals SHALL use timestamped sessions as the canonical source.

#### Scenario: Session evidence crosses Taipei midnight

- **WHEN** a session starts at `2026-06-30T16:00:00Z`
- **THEN** its calendar label is `2026-07-01` across queries and bounded AI evidence.

#### Scenario: SQL projection input is not an expression escape hatch

- **WHEN** a caller supplies whitespace, quoting, parentheses, comments, operators or another SQL fragment
- **THEN** it is rejected before SQL preparation.

#### Scenario: Existing UTC facts are not destructively migrated

- **WHEN** the upgraded Core reads existing sessions
- **THEN** source timestamps and rows stay intact.

## REMOVED Requirements

### Requirement: Date-scoped diary and AI draft recovery

**Reason**: Project progress covers the same need and the user asked to remove the development diary.

**Migration**: None. Stored rows remain in the database and the redacted backup.

## Impacted Readers and Writers

Writers: daily scheduler, project write services, export builder. Readers: project detail read model, Dashboard highlight, Settings, Projects UI, backup consumers, worktree consolidation.

## Compatibility and Migration

No schema change. Old rows, old telemetry and stored prompt settings stay readable. UI and Core ship together.

## Verification Mapping

Task 1.1 covers the scenarios above; task 4.1 gives fresh test, build and browser evidence.

## Open Questions

None.
