---
openspec_level: o3
template_version: owner-workflow/v1
change: unify-project-progress-tab
reasons: credentials_secrets
---
# Implementation Tasks: unify-project-progress-tab

## 中文摘要

您核准規格後才動工。先寫會失敗的測試，再依序完成遮蔽、讀對話、證據判斷、AI 分組、您的操作、新分頁與日記，最後用資料庫副本驗證，並請您抽查 30 張卡。

## Requirement Traceability

| Requirement | Tasks |
|---|---|
| Work turns are extracted from agent conversations | 2.1, 3.2, 5.1 |
| Conversation text is masked before it is stored or sent | 2.2, 3.1, 5.2 |
| Conversation text is sent only after consent | 2.3, 3.5, 5.2 |
| Codex runs in operating-system isolation | 2.3, 3.5, 5.2 |
| Progress items represent what the user asked for | 2.4, 3.5, 5.5 |
| Evidence decides the progress status | 2.5, 3.4, 5.5 |
| Evidence is linked to the right session | 2.5, 3.4, 5.3 |
| User decisions outrank automatic updates | 2.6, 3.6, 5.4 |
| Project progress tab shows the diary and board together | 2.7, 4.1, 5.4 |
| Progress cards show traceable metadata | 2.7, 4.2, 5.4 |
| Progress refresh is bounded and fail-safe | 2.4, 3.5, 3.7, 5.1 |
| Legacy Kanban data is kept but hidden | 2.8, 3.3, 3.8, 5.3 |
| Workspace read and app-owned write paths | 2.6, 3.6, 5.4 |
| Date-scoped diary and AI draft recovery | 2.9, 3.7, 5.5 |
| Local API requests require a loopback host | 2.10, 3.9, 5.2 |
| Existing worktree records are consolidated | 2.8, 3.8, 5.3 |
| Failed AI generation has bounded durable recovery | 2.9, 3.7, 5.1 |
| Scheduler and runtime lifecycle are fail-safe | 2.9, 3.7, 5.1 |
| Scheduler target date and lease time are independent and observable | 2.4, 2.11, 3.7, 5.1 |
| New local-provider UI rejects an old Core runtime | 2.11, 3.8, 4.3, 5.1 |

## 1. Gates

- [x] 1.1 Confirm the Decision Summary with the user, including the added card metadata.
- [x] 1.2 Probe commit linking, fork duplication, request markers and test output on real records.
- [x] 1.3 Pass OpenSpec validation, author preflight and the Level 3 review.
- [x] 1.4 Get the user's approval of this spec. No program code before this. Approved by the user on 2026-12-13 at revision r8, including Codex isolation.

## 2. Failing tests

- [x] 2.1 Turn extraction: Claude and Codex fixtures, automatic messages, forks, two forks before and after the original is tracked, unfinished turns, unreadable files, backfill of stored sessions with unchanged tokens, and a reading step killed halfway.
- [x] 2.2 Masking corpus: every listed format, truncation boundary, failure, provider output, cache and log checks, secrets inside commands, both exports, and the same results in the worker and Core.
- [x] 2.3 Consent: default off, provider change, endpoint change, switch off between two calls, stale Settings form, withdrawn consent with existing items, a provider with tools, a failed or outdated containment check, and a planted file that an injected request tries to read. Codex isolation: control and planted files, writes, starting a program, unsafe paths, unresolved launcher, version or rule change, missing control result, no fallback without isolation, reported tool call, model selection, temporary files removed, login renewal with a fake login and a local server, a changed temporary login name (no call with the real login), managed configuration, a custom model provider, a replaced binary with the same version, inconclusive refusals, blocked loopback and Unix sockets, and termination during renewal.
- [x] 2.4 Grouping: several sessions, invalid JSON, unknown identifiers, missing quotes, injection, call limits, complete prompts in all four prompt types, Ollama context limits, cut-off replies, quota, and two processes refreshing one project.
- [x] 2.5 Evidence: each status rule, hidden failing test, failed full run followed by a narrow pass, failed narrow run followed by a full pass (same and other conversation; not cleared by a filtered, unknown or other-tool run), commands that differ only in an absolute path, masked value or working directory, an unknown working directory, the same command failing in a worktree and passing in the main checkout (not cleared), later edit, unrecognised shell command, edit after commit, unknown edits, commit older than 30 days, remaining work, masked subjects, git failure, uncertain, rewritten and duplicate commits.
- [x] 2.6 User actions: confirm, reject, undo, move, merge, split, undo from each status, self and repeated merge, busy database, equal status in list and card, stale revision, cross-project item and cross-origin request.
- [x] 2.7 UI helpers: columns, waiting time, unknown values, count badge, reasons and session opening.
- [x] 2.8 Schema 12: upgrade, interrupted upgrade, legacy rows, background refusal, worktree consolidation with duplicate changes and the same commit on both sides, repeated runs.
- [x] 2.9 Diary, summary and highlight: turn evidence, midnight, no consent, earlier-date recovery, one activity definition in every reader, completeness after reading, and progress failure.
- [x] 2.10 Requests with a foreign Host and no Origin, for reads and writes.
- [x] 2.11 Scan result without Kanban counters, old and new telemetry, required capabilities and contract version 9, including a Rust test that accepts 9 and rejects 8.

## 3. Core

- [x] 3.1 Add the shared `maskConversationText()` module; replace `redactSensitiveText()` and the export rules at every boundary listed in Design.
- [x] 3.2 Add the isolated reading step with streaming Claude and Codex workers, per-file commits and `progress_sources`.
- [x] 3.3 Add schema 12 and the background-runner checks.
- [x] 3.4 Add bounded commit reading, linking and `calculateProgressStatus()`.
- [x] 3.5 Add the consent route and fingerprint, the containment check, `codexIsolation.ts`, project leases, standard-input prompts, grouping, validation, limits and provisional items.
- [x] 3.6 Add progress routes, snapshots, revisions and events.
- [x] 3.7 Connect progress to the scheduler, summary, diary, highlight and telemetry.
- [x] 3.8 Remove active Kanban writers, routes and capability; update every file in the Design list, the contract version and worktree consolidation.
- [x] 3.9 Add the loopback Host check.

- [x] 3.10 Status: a direct certain commit after the latest change is enough; drop `no_passing_test` and `code_changed_after_tests`; failed tests still block (scenarios: commit without a test run; failed test still blocks; AI claims without commit; unrecognised command after the commit).
- [x] 3.11 Extraction: `edited_files_json` with repository identity and relative paths, worktrees resolved to the main repository, `extractorRevision` 8 (scenarios: worktree vs main; nested repository; submodule; unreadable path; documentation only; a turn without code edits stores `[]`).
- [x] 3.12 Git and linking: separate file query, `files_json`, `authored_at`, migration, consolidation keeps known values, per-file author-time link from certain commits only (scenarios: another conversation; file missing; rebased commit; unrecorded commit; guessed edit; old turns; failed file query; no changed decision).
- [x] 3.13 Card: list file-linked commits as `依檔案對應`, show `無測試紀錄`, update the brief hint.
- [x] 3.14 Status: an inconclusive test run and unreadable edit records are reminders, not blocks (scenarios: edit records unknown; test result unclear; unclear run after a failure).

## 4. UI

- [x] 4.1 Build the `專案進度` tab with the existing diary functions, four columns, reasons and the consent notice.
- [x] 4.2 Build card faces, expanded details, confirm / not yet / undo, move, merge and split.
- [x] 4.3 Add the project-list count, Settings switch and progress telemetry card.
- [x] 4.4 Board conclusion: one summary sentence, lanes `正在做` / `停住了` / `只剩收尾`, one missing line per unfinished card, cards idle over 30 days folded, no request to the user (scenarios of `Board states a clear conclusion`).
- [x] 4.5 Read progress once a day in the daily run instead of in every background scan, with a 26-hour catch-up (scenarios `Hourly scan on the same day`, `Daily run did not happen`).
- [x] 4.6 Read remaining text sentence by sentence, add the lane `做完等驗證`, and finish answered questions (scenarios `Question was answered`, `Finished work that leaves no code`, `Finished work waits for a natural check`, `Leftover text is not understood`, `Edited code was never committed`).

## 5. Verification

- [x] 5.1 Run Core type check and tests with node@22, `npm test`, `cargo test` in `src-tauri` and the production build.
- [x] 5.2 Run the security checklist and search a copied database, cache and captured prompts for planted secrets. Run one real isolated Codex call that is told to read and create planted files, and confirm that the user's login still works afterwards.
- [x] 5.3 Upgrade a copy of the live database: legacy rows unchanged, second scan stable, commit links compared with the probe.
- [x] 5.4 Run black-box UI checks at 768, 1,024 and 1,440 pixels, in light and dark appearance.
- [ ] 5.5 Ask the user to judge 30 sampled cards and one diary. Any false `已完成` blocks completion.
- [ ] 5.6 Update README, the Feature Spec, its Kanban non-goal and `docs/specs/MASTER.md`; archive after acceptance.
- [ ] 5.7 Ask separately before backing up and upgrading the live database, installing, merging or pushing.

## Verification

All Requirements need fresh passing evidence. Tasks 5.5 and 5.7 need the user.

## Open Questions

None.
