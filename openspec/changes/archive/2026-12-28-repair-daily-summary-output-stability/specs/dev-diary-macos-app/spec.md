---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-summary-output-stability
reasons: material_external_dependency
---
# Delta Spec: dev-diary-macos-app

## 中文摘要

修正每日專案摘要、日期日記、全域開發重點與 Kanban AI 的結果語意和 provider 穩定性；無活動日仍每天生成白話結果，但不假裝有 AI 開發內容。

## Baseline

Capability: `dev-diary-macos-app`
`openspec/specs/dev-diary-macos-app/spec.md`

## MODIFIED Requirements

### Requirement: Date-scoped diary and AI draft recovery

The system SHALL keep daily diary reads, saves, and regenerations pinned to the selected `Asia/Taipei` calendar date and SHALL persist exactly one row per `(project_id, date)` in `project_daily_diaries`. For every present tracked project included in an ordinary or recovery scheduler run, Core SHALL ensure a target-date diary row exists unless an existing row has `status = 'confirmed'`. When the project has no persisted session whose Taipei calendar date equals the target date at one run-level activity snapshot, Core MUST NOT invoke a diary provider and MUST persist a deterministic plain-language entry stating that the date has no active session; the entry MUST NOT claim work, findings, fixes, or next steps that are absent from evidence. When the project has at least one target-date session, Core SHALL use the configured date-scoped provider path and bounded redacted evidence to summarize what was done, what problem was found, what was solved, and what remains. Provider failure, timeout, or disabled state SHALL retain deterministic plain-language fallback and a sanitized fallback report. An empty provider markdown result SHALL be classified as `empty_output` and handled as provider failure. A confirmed row MUST remain unchanged. The Workspace diary read model SHALL expose both the persisted edit-protection `status` and a separate `outcome` whose values distinguish `ai_generated`, `deterministic_fallback`, `no_active_session`, and `confirmed`; downstream UI/export code MUST NOT infer provider success from markdown alone. Project summary and Daily diary remain separate outputs.

#### Scenario: Every project receives a no-session date row

- **WHEN** an ordinary or eligible recovery run targets date `D` and present project `P` has no persisted session whose Taipei date is `D`
- **THEN** Core does not invoke the project diary provider for `P`, creates or refreshes one `project_daily_diaries(P,D)` row with plain-language no-active-session text, `outcome = 'no_active_session'`, and a non-success fallback report, and the UI shows `D` instead of an empty diary list.

#### Scenario: Active-session diary uses an explicit outcome

- **WHEN** project `P` has at least one persisted session on Taipei date `D`
- **THEN** a provider success stores `outcome = 'ai_generated'`; a provider failure, timeout or disabled path stores `outcome = 'deterministic_fallback'`; a confirmed row stores `outcome = 'confirmed'` and remains unchanged.

#### Scenario: Plain-language diary facts remain required

- **WHEN** a provider is used for project `P` on date `D`
- **THEN** its bounded redacted evidence and prompt require simple Traditional Chinese explaining what was done, what problem was found, what was solved, and what remains, without unsupported claims or private raw data.

### Requirement: Scheduler and runtime lifecycle are fail-safe

The scheduler SHALL preserve its immutable Taipei target date, live lease clock, ownership fence, recovery rules, final transaction, and current once-per-date semantics. Before any project provider invocation, it SHALL take one run-level activity snapshot from persisted sessions and reuse it for project summary, date diary, Kanban AI and global-output eligibility. For an ordinary current-date run, active-session projects SHALL generate the project summary and date diary; no-session projects SHALL update only the project summary date marker and the deterministic date diary row, preserving existing summary content except for the date in a recognized leading `專案摘要（YYYY-MM-DD）` or `專案名稱 開發摘要（YYYY-MM-DD）` heading. The project summary table SHALL expose a nullable `summary_date` marker that records the latest ordinary target date processed for that project; no-session processing MUST NOT replace arbitrary user text, unrecognized markdown, or confirmed diary content. The durable scheduler status and Run now result SHALL expose a version-compatible telemetry shape with project-summary, date-diary, global-highlight, and Kanban AI outcomes separately. Missing or malformed telemetry from an older Core SHALL be represented as unavailable, not as success. Project summary provider outcome is represented by project-summary telemetry counts; `metric_strip.summary_outcome` represents the latest global daily-log outcome and MUST remain separate from legacy `summary_status`. Project detail SHALL expose `summary_date` and explicit diary/global outcome values; redacted backup and Markdown daily export SHALL preserve or display those additive fields.

#### Scenario: No-session project summary refreshes a visible date only

- **WHEN** project `P` has an existing user or AI project summary and no target-date session exists for ordinary date `D`
- **THEN** Core does not call the summary provider, updates `project_summaries.summary_date` to `D`, replaces only a recognized summary-heading date in `markdown_ai` and `markdown_user`, preserves the remaining bytes, and reports date-only/no-session work.

#### Scenario: Unknown summary markdown remains safe

- **WHEN** a no-session project summary has no recognized date heading
- **THEN** Core preserves that summary body exactly, advances the structured `summary_date`, and does not invent a new AI result over the unknown/manual text.

#### Scenario: No-session project does not invoke Kanban AI

- **WHEN** ordinary date `D` has no target-date session for project `P`
- **THEN** deterministic Kanban synthesis may run, but the Kanban AI provider is skipped for `P` and telemetry records `skipped_no_activity` rather than an attempted provider call.

#### Scenario: Global summary retries only transient empty/timeout output

- **WHEN** the global provider returns empty output or times out for an active day
- **THEN** Core retries once with the same bounded target-date evidence; if the retry succeeds it stores `outcome = 'ai_generated'`, otherwise it stores `outcome = 'deterministic_fallback'` and a plain-language fallback report.

#### Scenario: Global summary does not retry non-transient failures

- **WHEN** the global provider reports authentication, quota, unavailable-provider, or tool-flow failure
- **THEN** Core makes no second provider call, stores deterministic fallback content with its sanitized failure category, and keeps the scheduler bounded.

#### Scenario: Three scheduler outputs remain independently observable

- **WHEN** a scheduler run completes with a mix of active projects, no-session projects, provider fallbacks, and a global highlight
- **THEN** `/api/scheduler/daily` and Settings separately show Project summary, Date diary, Global development highlights, and Kanban AI outcome counts; the Settings UI shows a fourth Kanban AI card with disabled and no-active-session skips; `ai_generated`, `deterministic_fallback`, `no_active_session`, and `confirmed` are not merged into one success label.

#### Scenario: Additive schema patch keeps existing data readable

- **WHEN** the current Core opens a database created before the outcome columns existed
- **THEN** Core adds `daily_logs.summary_outcome` and `project_daily_diaries.outcome` idempotently, derives safe outcomes for legacy rows, preserves existing content and confirmations, and the background runner waits for the new schema version before writing.

## Impacted Readers and Writers

Writers: Core schema patches, daily scheduler, project write services and export builder. Readers: project detail read model, dashboard/settings scheduler cards, Projects API labels, backup consumers and tests. Provider input remains bounded/redacted; no new filesystem writer or external service writer is introduced.

## Compatibility and Migration

Additive schema version bump only. Existing `status` and `summary_status` remain for edit-protection and legacy consumers. New Core derives outcome when old rows have no value. `summary_outcome = 'pending'` is allowed only as an initialization/legacy no-result marker; completed outputs use the four explicit values. Confirmed content is never rewritten. Background runner rejects a database that has not completed Core initialization.

## Verification Mapping

Tasks 2.1-2.5 cover contract and migration cases; tasks 3.1-3.6 cover implementation; tasks 4.1-4.4 cover fresh runtime, UI and diff evidence.

## Open Questions

None. The required behavior is the user's explicit choice: every day has project and date output; no-session output is plain-language and does not claim AI work.
