---
openspec_level: o1
template_version: owner-workflow/v1
change: remove-dev-diary
reasons: breadth_full_stack, durable_shared_contract
---
# Technical Design: remove-dev-diary

## 中文摘要

只拿掉畫面、寫入路徑與 AI 呼叫；資料表與備份保留，因此日後可以復原。

## Context

The daily run reads progress, writes a summary and a diary for every project, then writes one home-page highlight. Only the per-project summaries and diaries are removed.

## Goals / Non-Goals

Goals: no diary surface, write path or diary AI call; home highlight and progress behave as before. Non-goals: data deletion, schema changes, renaming internal provider code.

## Runtime Path and Data Flow

Daily run: progress reading, progress refresh, provider preflight, highlight from session, Git and consented masked conversation evidence, then look-back. The highlight inputs do not read diary rows.

## Decisions

1. UI: delete the diary tab and its state, the status card, the two result cards, the two prompts, the daily export section; rename the agent picker.
2. Core: delete the project summary and date diary loop in `dailyScheduler`, the diary generators, their routes, write functions and daily export; drop `diary` and summary fields from the project detail snapshot.
3. Keep `diaryAgent.ts` provider runners and `default_diary_agent` under their current internal names. Renaming them is churn with no user-visible effect.
4. Keep the tables `project_daily_diaries` and `project_summaries`, worktree consolidation and backup collections. No schema version change.
5. Highlight completeness no longer reads diary rows. The run records which projects a highlight counted, so late activity still refreshes a non-manual highlight. A highlight stored without that record is kept when successful, so old days are not replayed.
6. Stored prompt settings and old telemetry stay readable; unknown diary fields are ignored.

## Contract Inventory

- Removed routes: `PUT /api/projects/:id/summary`, `POST /api/projects/:id/summary/regenerate`, `POST /api/projects/:id/summary/accept-draft`, `PUT /api/projects/:id/diary/:date`, `POST /api/projects/:id/diary/:date/regenerate`, `GET /api/exports/daily`. The background runner option `projectSummaryAgent` goes with the loop.
- Removed response fields: project detail `diary` and summary fields, the `includeDiary` query, metric-strip summary status, `project_summaries` and `daily_diaries` run telemetry.
- Removed settings: prompts `project_diary`, `daily_diary_entry`.
- Kept: `default_diary_agent`, backup collections, capability names and contract version (UI and Core ship in one bundle).

## Execution Order and Failure Recovery

`unify-project-progress-tab` and `repair-daily-summary-output-stability` modify several of the same requirements and are not archived. This Change is written on top of their text and SHALL be archived after them. The diary rules they add are superseded here. `look-back-stalled-progress` says a failure must not change "the diary result"; after this Change that means the daily run result.

Implement Core first with tests, then UI. A failed highlight keeps the existing backoff and attempt limit.

## Security and Privacy

No new data flow. Less conversation-derived text is sent to the provider. Consent, masking and backup redaction are unchanged.

## Migration and Rollback

No migration. Rollback is reverting the commit and reinstalling; stored rows are untouched.

## Risks / Trade-offs

- Risk: removing shared code that progress or the highlight needs.
  Mitigation: keep the runner module; full test suite and a browser check of home, progress and Settings.
- Risk: the diary loop was also what made a day "incomplete"; recovery could stop retrying or replay many days.
  Mitigation: tests for highlight failure retry, late activity, and a pre-change successful day.

## Open Questions

None.
