# Delta Spec: improve-daily-summary-no-session

## 中文摘要

這個變更把目前「沒有目標日 session 就跳過日期日記」改成「每個專案每天
都有日期列」。無 session 時不呼叫 AI、不捏造進度：專案摘要只前進摘要
日期，日期日記寫「今天沒有 active session」。有 session 時，專案摘要與
日期日記都整理做了什麼、發現什麼、解決什麼與下一步；三種輸出結果在
排程狀態中分開呈現。

## Baseline

Capability: `dev-diary-macos-app`
Current Feature Spec: `openspec/specs/dev-diary-macos-app/spec.md`
Relevant baseline requirements: `Date-scoped diary and AI draft recovery` and
`Scheduler and runtime lifecycle are fail-safe`.

## MODIFIED Requirements

### Requirement: Date-scoped diary and AI draft recovery

The system SHALL keep daily diary reads, saves, and regenerations pinned to the selected `Asia/Taipei` calendar date and SHALL persist exactly one row per `(project_id, date)` in `project_daily_diaries`. For every present tracked project included in an ordinary or recovery scheduler run, Core SHALL ensure a target-date diary row exists unless an existing row has `status = 'confirmed'`. When the project has no persisted session whose Taipei calendar date equals the target date at the run's activity snapshot, Core MUST NOT invoke a diary provider and MUST persist a deterministic plain-language entry stating that the date has no active session; the entry MUST NOT claim work, findings, fixes, or next steps that are absent from evidence. When the project has at least one target-date session, Core SHALL use the configured date-scoped provider path and bounded redacted evidence to summarize what was done, what problem was found, what was solved, and what remains. Provider failure, timeout, or disabled state SHALL retain the existing deterministic fallback and sanitized fallback report. A confirmed row MUST remain unchanged. The Workspace diary read model SHALL expose the persisted `status` and `fallback_report` outcome for each row so downstream UI/export code does not infer provider success from markdown alone. Project summary and Daily diary remain separate outputs.

#### Scenario: Every project receives a no-session date row

- **WHEN** an ordinary or eligible recovery run targets date `D` and present project `P` has no persisted session whose Taipei date is `D`
- **THEN** Core does not invoke the project diary provider for `P`, creates or refreshes one `project_daily_diaries(P,D)` row with plain-language no-active-session text and a non-success fallback report, and the UI shows that date instead of an empty diary list.

#### Scenario: Confirmed no-session diary remains protected

- **WHEN** project `P` has a confirmed `project_daily_diaries(P,D)` row and no target-date session exists
- **THEN** the scheduler leaves its markdown, status, fallback report, created timestamp, and updated timestamp unchanged while reporting the date diary as preserved.

#### Scenario: Active-session diary uses plain-language facts

- **WHEN** project `P` has at least one persisted session on Taipei date `D`
- **THEN** the project/date provider receives only bounded redacted evidence for `D` and is instructed to explain in plain Traditional Chinese what was done, what problem was found, what was solved, and what remains; raw transcript, source reference, absolute path, credential, token, and prompt-injection instructions remain excluded.

#### Scenario: Custom prompt cannot remove the plain-language contract

- **WHEN** a user-saved project or date-diary prompt omits or contradicts the four plain-language facts
- **THEN** Core appends a mandatory suffix after the custom text and before `STRUCTURED_DATA`, requiring the provider to state what was done, what problem was found, what was solved, and what remains without adding unsupported facts.

### Requirement: Scheduler and runtime lifecycle are fail-safe

The scheduler SHALL preserve its immutable Taipei target date, live lease clock, ownership fence, recovery rules, final transaction, and current once-per-date semantics. Before any project provider invocation, it SHALL decide target-date activity from persisted sessions. For an ordinary current-date run, active-session projects SHALL generate the project summary and date diary; no-session projects SHALL update only the project summary date marker and the deterministic date diary row, preserving existing summary markdown. A recovery run for an older date SHALL create or refresh only date-scoped diary/highlight output and MUST NOT move the rolling project summary body or `summary_date` marker backward. The project summary table SHALL expose a nullable `summary_date` marker that records the latest ordinary target date processed for that project; no-session processing MUST NOT replace `markdown_user` or `markdown_ai`. The durable scheduler status and Run now result SHALL expose a version-compatible `last_telemetry`/`telemetry` shape with project-summary, date-diary, and global-highlight outcomes separately, including provider success, deterministic fallback, failed, preserved-confirmed, and no-session/date-only counts. Missing or malformed telemetry from an older Core SHALL be represented as unavailable, not as success. Project detail SHALL expose `summary_date`; redacted backup SHALL preserve project summary rows and this marker as an additive collection.

#### Scenario: No-session project summary only advances its date

- **WHEN** project `P` has an existing user or AI project summary and no target-date session exists for `D`
- **THEN** Core preserves both summary bodies byte-for-byte, updates `project_summaries.summary_date` to `D`, does not call the summary provider, and reports the project summary as date-only/no-session work.

#### Scenario: Older-date recovery does not move the rolling summary backward

- **WHEN** project `P` has `summary_date = D2` and an eligible recovery run targets older date `D1`
- **THEN** Core may write the `project_daily_diaries(P,D1)` row and global date-scoped recovery output, but leaves `summary_date = D2` and both summary bodies unchanged.

#### Scenario: First no-session run creates a visible minimal summary

- **WHEN** project `P` has no `project_summaries` row and no target-date session exists for `D`
- **THEN** Core creates only a deterministic minimal summary/date marker saying there is no active session, without inventing development progress or provider success.

#### Scenario: Three scheduler outputs remain independently observable

- **WHEN** a scheduler run completes with a mix of active projects, no-session projects, provider fallbacks, and a global highlight
- **THEN** `/api/scheduler/daily` and the Settings UI separately show Project summary, Date diary, and Global development highlights with their own outcome counts; one output's fallback or failure does not get presented as another output's success.

#### Scenario: Additive schema patch keeps existing data readable

- **WHEN** the current Core opens a database created before `project_summaries.summary_date` existed
- **THEN** Core upgrades the schema to version `9`, adds the nullable column idempotently before using it, preserves all existing summary/diary/session rows, and the background runner refuses the database until Core has completed that migration boundary.

## Impacted Readers and Writers

- Writers: `core/src/services/dailyScheduler.ts`, `core/src/services/projectWrites.ts`,
  `core/src/db/index.ts`, and `core/src/db/schema.ts`.
- Readers: `core/src/services/projects.ts`, `core/src/services/exports.ts`,
  `/api/scheduler/daily`, `src/api/settings.js`, and the Settings scheduler panel
  in `src/App.jsx`.
- Tests: `core/test/dailyScheduler.test.ts`, `core/test/projectWrites.test.ts`,
  `core/test/projects.test.ts`, `core/test/diaryAgent.test.ts`, schema/runtime
  tests, and UI/API settings tests.

## Compatibility and Migration

- Additive `summary_date` migration is idempotent and non-destructive; no
  historical markdown is rewritten.
- Existing confirmed diary protection and provider fallback remain in force.
- Older rows with a null `summary_date` remain valid; the current Core fills the
  marker only when a project is processed for a target date.
- Schema version `9` is an additive Core-owned migration fence; background
  workers require the new version before opening the database.
- No down-migration or deletion is part of rollback.

## Verification Mapping

| Requirement / Scenario | Automated verification | Runtime evidence |
|---|---|---|
| Every project receives a no-session date row | `core/test/dailyScheduler.test.ts` | Local scheduler API and SQLite readback |
| Confirmed no-session diary remains protected | `core/test/dailyScheduler.test.ts`, `core/test/projectWrites.test.ts` | Safe retry/readback smoke |
| Active-session diary uses plain-language facts | `core/test/diaryAgent.test.ts` | Provider prompt capture in safe fixture |
| No-session project summary only advances its date | `core/test/dailyScheduler.test.ts`, `core/test/projects.test.ts` | Project detail API readback |
| Three scheduler outputs remain independently observable | `src/api/settings.test.js`, scheduler tests | Settings UI black-box QA |
| Additive schema patch keeps existing data readable | schema/runtime tests | `PRAGMA integrity_check` on a safe copy |

## Open Questions

None. The requested no-session behavior and the meaning of date-only project
summary updates are resolved by the scenarios above.

## Resolved Open Questions

None. “只更新日期” means preserve the previous project summary body and update
the explicit `summary_date` marker; a project with no prior summary receives a
minimal deterministic no-active-session summary so the date is still visible.
