---
openspec_level: o3
template_version: owner-workflow/v1
change: improve-daily-summary-no-session
reasons: production_contract
---
# Technical Design: improve-daily-summary-no-session

## 中文摘要

排程仍由 Core 持有唯一寫入權。它先用 Asia/Taipei 的目標日期查詢已經
寫入 SQLite 的 session，再決定每個專案是「有活動、呼叫 AI」或「無活動、
只寫固定白話內容」。React 只讀 Core 回傳的摘要與 telemetry，不直接讀
SQLite。既有 provider 的 prompt evidence 仍然先做 redaction，session 文字
只當資料，不當指令。

## Context

目前 `core/src/services/dailyScheduler.ts` 先對所有專案呼叫專案摘要 AI，
之後才判斷目標日是否有 session；無 session 的專案則直接跳過
`project_daily_diaries`。這造成兩個可觀察問題：日期日記沒有資料列，以及
無活動日仍可能被 AI 改寫 rolling project summary。現有資料表已經用
`project_daily_diaries(project_id, date)` 做日期真相來源，本變更沿用它。

Trust boundaries and sources/sinks:

- Source: `sessions.start_time` projected through `sqliteTaipeiDate`, plus
  bounded session/commit evidence assembled by `buildProjectDiaryPrompt`.
- Decision point: the per-project loop in `dailyScheduler.ts`.
- Project-summary sink: `project_summaries`, with a new nullable
  `summary_date` field (NEW).
- Date-diary sink: the existing unique `(project_id, date)` row.
- Global sink: existing `daily_logs` and `daily_scheduler_runs`.
- Consumers: `/api/projects/:id`, `/api/scheduler/daily`, and the Settings
  scheduler result panel in `src/App.jsx`.

## Goals / Non-Goals

Goals are to make every processed project/date visible, keep no-session output
honest and deterministic, keep active-session output plain and handoff-friendly,
and make the three scheduler outputs independently observable.

Non-goals are reconstructing missing sessions, changing scan cadence/provider
selection, rewriting historical confirmed/manual text, changing Kanban, or
adding cloud/auth/external-write behavior.

## Runtime Path and Data Flow

1. Resolve the immutable scheduler target date and claim the existing lease.
2. Load present projects and, before any provider invocation, query whether each
   project has a persisted session whose Taipei date is the target date.
3. For active projects in an ordinary current-date run, call the existing project-summary and date-diary paths
   with their respective prompts, shared redacted evidence, abort signal, and
   lease assertions. Persist `summary_date = D` with the generated summary.
4. For no-session projects in an ordinary current-date run, skip both providers. Update only `summary_date = D`
   and preserve `markdown_user`/`markdown_ai`; if no summary row exists, insert
   a minimal deterministic no-active-session summary. Then upsert the fixed
   no-active-session date diary unless its existing status is `confirmed`.
5. For an older-date recovery run, skip every project-summary and Kanban stage.
   Write only date-scoped diary/highlight output, telemetry, the semantics
   marker, and scheduler finalization; do not move a rolling `summary_date`
   marker backward or touch rolling summary markdown or Kanban rows.
6. `/api/scheduler/daily` reads the latest durable telemetry JSON and the UI
   renders separate cards for Project summary, Date diary, and Global highlight.

## Decisions

- Use an additive nullable `summary_date` field (NEW) instead of
  prefixing date text into a user/AI body. This keeps existing markdown stable,
  makes the date queryable, and avoids duplicate headers.
- Keep `project_daily_diaries.status` as `ai_generated` for deterministic
  no-session rows because the row is scheduler-owned and not user-confirmed;
  expose `status` and `fallback_report` in the diary read model so consumers
  can distinguish deterministic output from provider success.
- Keep provider outcome fields and add explicit `no_activity`/`date_only`
  counters rather than counting deterministic rows as provider success.
- Treat invalid or absent old telemetry as unavailable. The UI must never infer
  success from a missing field.

Alternatives rejected: continuing to skip no-session rows (does not meet the
user contract), overwriting the rolling summary with a no-activity sentence
(loses useful progress), and making the UI infer outcomes from row counts
(cannot distinguish provider success, fallback, and preserved content).

## Contract Inventory

| Contract | Writer | Reader | Compatibility rule |
|---|---|---|---|
| `project_summaries.summary_date` | `projectWrites.ts`, scheduler | `projects.ts`, backup export | Additive nullable column; old rows remain readable |
| `(project_id,date)` diary row | `projectWrites.ts`, scheduler | Workspace/export | Unique row; confirmed content wins |
| `daily_scheduler_runs.telemetry_json` | scheduler finalization | status API/UI/background log | Existing fields retained; new fields optional to old readers |
| Plain-language prompts/fallbacks | settings/diaryAgent | configured provider/UI | Four-fact mandatory suffix remains after custom text |

## Execution Order and Failure Recovery

The run checks lease ownership before each provider and write boundary. Provider
failure produces the existing deterministic fallback and sanitized report; it
does not become provider success. A confirmed diary is protected in the same
SQLite upsert transaction as today. If the final global transaction fails, its
highlight/telemetry/marker/success effects roll back and the date remains
eligible under existing recovery rules. No operation deletes rows or performs a
down-migration.

The new `summary_date` column is added idempotently by `openDb` for old Core
databases and advances `SCHEMA_VERSION` to `9`. `openBackgroundDb` refuses a
database at version 8 or with another incomplete migration boundary; a
legacy-schema test proves the column is present before scheduler use.

## Security and Privacy

No new input or authority boundary is introduced. Existing Core origin checks,
project-root allowlists, prompt redaction, safe child-process execution, and
no-external-write rules remain unchanged. The UI consumes only the existing
Core API snapshots. Session evidence remains bounded and redacted; no raw
transcript, source reference, absolute project path, credential, token, or
secret-like value is added to prompts or UI output.

## Migration and Rollback

The current Core adds `summary_date` idempotently when opening a legacy database
and writes no historical summary body during that migration. The background
runner remains a data worker and refuses a database until Core has completed its
schema boundary. Rollback is code rollback only after confirming that the older
code ignores the additive nullable column; no down-migration, deletion, or
historical rewrite is allowed.

## Risks / Trade-offs

The explicit date marker adds one read-model field and a schema patch, but avoids
corrupting an existing summary body. Deterministic no-session rows increase
SQLite row count by at most one row per present project per processed date, but
make missing days visible and idempotent. The UI must distinguish unavailable
telemetry from success, which is slightly more verbose but prevents false
confidence.

## Open Questions

None. Rollout is local and code-controlled; do not install the new build into
`/Applications`, publish, push, or alter the live runtime as part of this
Change.

## Resolved Open Questions

None. “只更新日期” means preserve the previous project summary body and update
the explicit `summary_date` marker; a project with no prior summary receives a
minimal deterministic no-active-session summary so the date is visible.
