---
openspec_level: o3
template_version: owner-workflow/v1
change: unify-project-progress-tab
reasons: credentials_secrets
---
# Change Proposal: unify-project-progress-tab

## 中文摘要

把每個專案的「自動日記摘要」和「Kanban 看板」合成一個「專案進度」分頁：上面是白話日記，下面是四欄看板。一張卡代表您要求的一件事，寫明證據、日期、用哪個 AI 和模型、跟哪些 session 有關。要有存檔，而且測試通過或您親自確認，才算「已完成」。對話文字會先遮掉密碼和路徑，並在您同意後才送給您設定的 AI。

## Why

- All 2,953 persisted sessions carry the placeholder summary `Parsed <agent> session <id>.`, so neither the diary nor the board knows what was worked on.
- The live board holds 146 `done`, 24 `in_progress` and 0 `todo` cards. In-progress titles read `整理：claude-code`, done titles are raw commit subjects, and no card names a session.
- `done` can be inferred from any recent commit in the project, so the board cannot separate "the AI said it is done" from "there is evidence that it is done".
- The user confirmed the Decision Summary and asked for more card metadata (dates, models and other important facts).

## What Changes

- Read each supported conversation as work turns: one user request plus the AI's final reply, with time, model, effort, branch, commits and test results.
- Mask secrets, paths and emails before any conversation text is cached, stored or sent.
- Group turns into progress items. The AI groups and writes plain wording; Core alone decides the status from evidence.
- Replace the diary and Kanban tabs with one first tab, `專案進度`, with four columns, confirm / not yet / undo, and move / merge / split.
- Show card metadata: last activity, tools and models, evidence and what is missing, and session count; expanded details add each session's title, dates, duration, effort, tokens, branch, commits, test result and who decided the status.
- Use one masking rule set for prompts, stored AI text and both exports, and require a loopback Host on local API requests.
- Feed the same turns to the project summary, date diary and daily highlight.
- Stop writing and showing legacy Kanban cards. Their rows are kept.

## Scope

- Claude Code and Codex conversations from the last 90 days (widened from 30 on 2026-12-18 at the user's request), then new ones as they arrive.
- Core: transcript extraction, masking, schema 12, evidence rules, AI grouping, routes, scheduler order and telemetry.
- UI: the new tab, the project-list count `N 待確認`, the consent notice, and the Settings switch and telemetry card.

## Non-Goals

- Directing an AI from the board, completion percentages, mobile layout, and reading Reddit or Threads.
- Reading Antigravity conversation text. Its sessions are listed as not readable.
- Editing item titles, adding items by hand, or adding progress data to the redacted backup.
- Deleting legacy Kanban rows.

## Outcome, Authority, and Data Boundary

- Outcome: the user opens a project and can tell within 30 seconds what is done, what is not, and which sessions were involved.
- Actor: the local desktop user is the only authority that can confirm, reject, move, merge or split. The AI has no authority over status.
- Protected data: conversation text, which may contain passwords, tokens, paths and personal data.
- Boundary: only masked request and final-reply text may leave the Mac, only to the provider the user consented to.

## Scope, Non-goals, and Human Gates

- Included and excluded scope are listed above.
- Explicit human authority is needed for: approving this spec, sending conversation text (in-app consent), judging the 30 sample cards, backing up and upgrading the live database, installing the app, merging and pushing.

## Completion Evidence

- Masking corpus tests with no unmasked secret in the cache, database, prompt, logs or export.
- Evidence-rule tests, including a failing test hidden by a successful pipe and a forked session.
- A run on a copy of the live database that leaves legacy rows unchanged.
- UI evidence at desktop widths, and the user's judgement of 30 sampled cards with no false `已完成`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-diary-macos-app`: replaces the diary and Kanban tabs with evidence-based project progress, and adds masked conversation evidence to diaries and summaries.

## Impact

- Core: `cliLogParser`, `claudeTranscriptSummaryWorker`, `scans`, `dailyScheduler`, `diaryAgent`, `projects`, `settings`, `worktreeConsolidation`, `db`, `server`, `runtimeHealth`, `exports`, `browserOriginPolicy`, `manualScanIsolation`, `backgroundRunner`, `projectWrites` and the three Kanban services. Design lists every file.
- Desktop shell: `src-tauri/src/lib.rs` contract check.
- UI: `src/App.jsx`, `src/api/projects.js`, `src/api/settings.js`, `src/index.css`.
- Contract: schema 11 to 12, API contract version 8 to 9, removal of the two Kanban routes and the `kanban.ai-sync` capability.

## Risks

- Pattern-based masking cannot guarantee that every secret is found. Consent, a switch, length limits and refusal on error reduce the exposure; the UI states the limit.
- The AI may group turns wrongly. Grouping never decides completion, and the user can move, merge and split.
- Only a contained provider may receive conversation text. Codex, the user's preferred provider, is locked in a macOS sandbox from outside; Claude Code and Ollama run without tools. Antigravity is not eligible.
- The macOS sandbox command is deprecated by Apple. If an update breaks it, Codex gets no conversation text until isolation is verified again.
- Codex sessions in the sample rarely record a matching commit. Such cards stay in `說做完，待確認`.
- `repair-daily-summary-output-stability` modifies the same diary Requirement. The change archived second must rebase its block.
- An older app refuses a schema 12 database, so rollback needs the backup taken before the upgrade.

## Open Questions

None.
