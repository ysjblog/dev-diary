---
openspec_level: o3
template_version: owner-workflow/v1
change: unify-project-progress-tab
reasons: credentials_secrets
---
# Technical Design: unify-project-progress-tab

## 中文摘要

程式先從對話紀錄抽出「一次要求＋最後回覆」，遮蔽後才存進資料庫；AI 只分組和寫白話，狀態由程式依存檔與測試判斷。讀取對話是獨立步驟，中斷了下次會接著讀。資料表只新增不刪除，升級前先備份。AI 失敗時日記照常產生，卡片保持原樣。

## Context

- Claude transcripts record request origin, per-reply model, effort, branch, tool calls and results. Codex transcripts record messages, `turn_context` and command output with `exit_code`.
- A probe on 2026-12-13 covered 184 non-merge commits from 30 days in 9 projects. By full commit subject in recorded commit commands, 170 matched at least one session and 14 matched none. Printed hashes were not recorded reliably, so the subject is the key.
- 63 commits matched several files. In every case inspected, the file was a fork that copied records with the original `sessionId` and `uuid`. Attribution must use those fields, not the file name.
- In a sample of 72 test commands, 37 outputs had a recognised pass summary. One run reported an error. The others are inconclusive and must not count as passed.
- The existing `redactSensitiveText()` misses hyphenated keys, JWTs, bearer headers, private-key blocks and emails.

## Goals / Non-Goals

- Goals: correct status, traceable cards, plain wording, and no unmasked conversation text outside the transcript files.
- Non-goals: controlling agents, completion percentages, mobile layout, Antigravity text and progress data in exports.

## Runtime Path and Data Flow

1. Reading step (`progressReader`, isolated child process): after the existing scan transaction commits, files changed in the last 90 days (Claude `projects`; Codex `sessions` and `archived_sessions`, plain or `.jsonl.zst`) → streaming worker → `maskConversationText()` → one short transaction per file that writes `progress_turns`, `sessions.title`, provisional items and `progress_sources`. It looks up sessions by `source_log_ref` and does not depend on `upsertSession()`. Its budget is 60 seconds per run; unread files wait for the next run. Claude and Codex both use streaming workers, so the 16 MB Codex read limit does not apply here.
2. Evidence, read before any write transaction: bounded `git log --all` query, recorded commit and test commands, OpenSpec `tasks.md` counts → `progress_commits` and turn facts → `calculateProgressStatus()`.
3. Grouping, with consent only: turns in untouched provisional items and existing unmerged item titles → selected diary provider → strict JSON validation → masked titles and assignments in one transaction → status recalculation.
   The prompt contains at most 400 characters of each request and the first 300 and last 500 characters of each reply. The prompt limit is 48,000 characters. For Ollama, the estimate is one token per two UTF-8 bytes, and the prompt must fit in `num_ctx - num_predict - 256` from the agent's settings. Core removes turns until the complete prompt fits; if not even one turn fits, the tab says that the model's context setting is too small. The runner does not truncate; it fails. `done_reason = length` or a reported token total that reaches `num_ctx` rejects the reply.
   Summary and diary prompts contain at most 6,000 characters of conversation text and the highlight prompt 4,000, newest turns first with the omitted count, and the complete prompt must stay below the runner's existing 16,000-character cut and the Ollama limit.
4. Read: `GET /api/projects/:id` returns `progress`; `GET /api/projects` returns `progress_pending_confirmation`.
5. User action: progress routes → revision check → event row and item update in one transaction → fresh project snapshot.

## Decisions

- **Turn as the unit of evidence.** One session can contain several requests, so linking a whole session to a commit would overstate progress. Rejected: one card per session.
- **Core decides status.** The provider may only quote a claim, and the quote must exist in the supplied text. It can move an item to `needs_confirmation` or keep it out of `done`, never into `done`.
- **Strict test evidence.** Only a parsed summary counts. The known cost is that more cards wait for confirmation; the benefit is fewer false `done` cards.
- **Provisional items cannot become `done` automatically.** Without a provider, one session may mix several requests.
- **Confirmation works without a commit.** Research and settings work has no commit, and the user is the authority. The card still says that no commit was found.
- **New tables instead of changing `kanban_cards`.** The old CHECK constraint allows only three statuses, and a table rebuild would risk existing data.
- **Consent is off by default and bound to the provider.** This app is published, so an upgrade must not start sending conversation text silently.
- **Only a contained provider receives conversation text.** Injected text could otherwise make the provider read other files and send them unmasked. Probes on 2026-12-13: Claude Code with `--tools "" --strict-mcp-config --safe-mode` reported 0 tools and could not read a planted file; without these options it reported 43 tools and printed the file. The Ollama HTTP API receives no tool definition. Both are tool-free. Antigravity is neither tool-free nor isolated and works from local facts.
- **Codex stays the preferred provider and is isolated from outside.** The user asked for Codex first. `codex-cli` 0.176.0 still offers `exec` and agent tools after its tool features are disabled, and its own read-only sandbox blocked a write but printed a planted file. Core therefore starts the native `codex` binary with `/usr/bin/sandbox-exec`. Probes on 2026-12-13 with that outer sandbox: Codex answered normally; with its tools disabled and again with them left on, it could not read the planted file or create a file; a scripted check confirmed that project files, Codex conversations, configuration, `.ssh`, `.claude` and Documents were blocked while the control file worked; no other program could start. Rejected: the Codex read-only sandbox alone, because it allows reading; a copied login in a separate Codex home, because login renewal replaces the refresh token and could sign the user out.
- **No provider call during scans.** Earlier background calls consumed quota. Only the daily run and the refresh button call it.
- **Reading is separate from the token scan.** The token scan holds one write transaction for all projects and is killed after 180 seconds, which would roll back a long first read. Its cache keys stay unchanged. Rejected: adding turn text to `log_file_scan_cache`.
- **One activity definition.** `projectActivityOnDate()` replaces the separate session-start queries in `dailyScheduler.ts` and the prompt snapshot. Dashboard and token analytics keep using session start.
- **Undo restores the stored previous decision**, so an item that was confirmed from another status does not receive an invented one.
- **Remove the old Kanban routes.** UI and Core ship together, and leaving two writable boards would create conflicting states.

## Contract Inventory

All names below are `NEW` unless marked existing.

| Contract | Definition |
|---|---|
| `progress_turns` | `id`, `session_id` FK to `sessions` with CASCADE, `turn_key`, `started_at`, `ended_at`, `request_text`, `reply_text`, `text_state` (`ok`, `masking_failed`, `unavailable`), `finished`, `models_json`, `efforts_json`, `branch`, `commit_attempts_json` (masked subject and time only), `edit_state` (`known`, `possible`, `unknown`), `test_runs_json` (list of nullable `command_hash` of the root-relative command and working directory, null when masking would change them or the directory is unknown, `outcome` as `passed`, `failed` or `inconclusive`, `passed_count`, `ended_at`), `code_edited_at` (latest recorded or possible change), `code_edited_known_at` (latest change made by a file tool, never cleared), `origin_key`, `change_ids_json`, `is_work`; unique `(session_id, turn_key)` and unique `origin_key` (hash of the original session identifier and `turn_key`) |
| `progress_items` | `id`, `project_id` FK with CASCADE, `title`, `done_text`, `blocked_text`, `next_text`, `claims_json`, `openspec_change_id`, `grouping` (`provisional`, `provider`, `user`), `auto_status`, `user_status`, `user_status_at`, `reject_reason`, `rejected_at`, `changed_after_decision`, `waiting_since`, `merged_into_id`, `revision`, `created_at`, `updated_at` |
| Index | partial unique `(project_id, openspec_change_id)` where `merged_into_id IS NULL` |
| `progress_sources` | `source_key` hash of the file path, `mtime`, `session_id` nullable, `state` (`read`, `partial`, `unreadable`), `reason` code, `read_at`; an unreadable file is retried after it changes or after 24 hours |
| `progress_leases` | `project_id` primary key, `owner`, `generation`, `expires_at`; used by the refresh route and the scheduler in both processes |
| `progress_item_turns` | `turn_id` primary key, `item_id`, `assigned_by` (`provisional`, `provider`, `user`) |
| `progress_item_events` | `id`, `item_id`, `action`, `previous_state_json`, `reason`, `created_at` |
| `progress_commits` | `project_id`, `commit_hash`, `subject`, `committed_at`, `turn_id` nullable, `certainty` (`certain`, `uncertain`); unique `(project_id, commit_hash)` |
| `sessions.title` | nullable masked text column |
| `ProgressStatus` | `not_started`, `in_progress`, `needs_confirmation`, `done` |
| `displayedProgressStatus()` | one function for board, card, list count and prompts: `user_status` when set, otherwise `auto_status`; after a rejection and a newer finished turn, `auto_status` limited to `needs_confirmation` until a new confirmation |
| `progress_ai` setting | `enabled` (default `false`), `consent_fingerprint` (nullable hash of agent id, executable, endpoint origin and custom-agent model), `consented_at`, `tool_check` (nullable: method `tool_free` or `isolated`, executable path and hash, its version, macOS and DevDiary versions, hash of the sandbox rules, result, time) |
| `PUT /api/settings/progress-ai` | `enabled`, `agent_id` and `consent_fingerprint` shown in the notice; 409 `progress_consent_changed` when they no longer match. `PATCH /api/settings` returns 400 `dedicated_route_required` for `progress_ai` |
| `POST /api/projects/:id/progress/refresh` | 200 with snapshot and counts; 409 `progress_refresh_running` |
| `PATCH /api/projects/:id/progress/items/:itemId` | `action` (`confirm`, `reject`, `undo`, `move`), `revision`, optional `reason` (500 characters) and `status` |
| `POST /api/projects/:id/progress/items/:itemId/merge` | `into_item_id` and both revisions |
| `POST /api/projects/:id/progress/items/:itemId/split` | `turn_ids`, a non-empty proper subset, and `revision` |
| Route errors | 400 invalid input or `progress_merge_invalid` (self, merged or cross-project target), 404 item not in project, 409 `progress_item_conflict`, 503 `database_busy` (nothing changed, retry) |
| Capability | `projects.progress-v1`; existing `kanban.ai-sync` removed; contract version 9 |
| Telemetry | `progress` with `attempted` = `provider_success` + `failed`, and separate `skipped_no_consent`, `skipped_no_turns`, `turns_remaining`; new runs omit `kanban`. The UI validator accepts old runs with `kanban` and new runs with `progress` |
| `ManualScanResult` (existing) | both Kanban counters removed together from `scans.ts`, `manualScanIsolation.ts` validation, the `backgroundRunner.ts` log and the two UI messages |
| `ProviderOutcomeSurface` (existing) | `kanban` replaced by `progress` |

Writers and readers that must change together:

| Data | Writers | Readers |
|---|---|---|
| Turns and evidence | scan, daily scan | status rules, provider prompt, diary, summary, highlight, detail snapshot |
| Items | grouping, user routes, worktree consolidation | detail snapshot, list count, highlight |
| `progress_ai` | dedicated consent route | grouping, diary, summary, highlight |
| `kanban_cards` | none after this change | none |

Other Kanban references that must change in the same release: `projectWrites.ts`, `server.ts`, `domain/types.ts`, `manualScanIsolation.ts`, `backgroundRunner.ts`, `runtimeHealth.ts`, `antigravitySession.ts`, `kanbanArchive.ts`, `kanbanAiSuggestions.ts`, `kanbanSynthesis.ts`, `buildProjectDiaryPrompt()`, `src/api/settings.js` (required capability, telemetry card), `src-tauri/src/lib.rs` (`verify_own_core` accepts only contract version 8 today and must accept only 9), `src/App.jsx` scan messages, `scripts/smoke-local-runtime.mjs`, `core/src/db/seed.ts`, the test support runtimes and the Kanban tests.

## Execution Order and Failure Recovery

1. Daily run, from any starter (background runner, manual run or recovery tick): reading step → evidence → one activity snapshot → for each active project, progress grouping → project summary → date diary → daily highlight. Each step keeps the existing lease and generation checks.
2. Before each call Core rereads `progress_ai` and the selected agent and builds the runner again. The call runs outside a transaction. Before commit, Core rechecks the project lease, consent fingerprint and item revisions.
3. A rejected batch writes nothing; its turns stay provisional for the next run. Already committed batches stay.
4. A `progress_leases` row serialises work per project across processes. After a crash it expires, and the next run continues from the remaining provisional turns.
5. A transcript or git read failure keeps the last known data and records a plain-language reason.
6. Earlier-date recovery runs the reading step and status calculation like a scan. It never calls a provider for progress and never groups, merges or rewrites items. Claiming the lease uses stored data; completeness is recalculated after the reading step.

## Threat and Authority Model

| Threat | Control |
|---|---|
| Secret in a conversation reaches disk or provider | Mask before caching and again before sending; discard on error; length limits; corpus tests |
| Masking misses a value | Consent notice, switch, and no tool output or full transcript |
| Prompt injection in conversation text | Delimited data, verified contained provider, strict JSON, known identifiers only, no status field |
| Script or markup in generated text | Render as plain text |
| Another website calls a route or rebinds its name to this Mac | Existing origin authorization, plus the new loopback `Host` check on every request |
| Stale settings form restores consent | Dedicated consent route; general settings reject the key |
| Provider keeps or exposes the prompt on this Mac | Claude receives the prompt through standard input with `--no-session-persistence`. Codex receives it through standard input with `--ephemeral` and a `CODEX_SQLITE_HOME` inside the temporary directory, which is deleted after the call. Antigravity receives no conversation text in this version. If Antigravity becomes eligible later, the notice must state its argument and history exposure |
| Provider reads other files | `tool_check` before the first send and after a version change; each Claude call uses `stream-json`, and Core discards the result when the start record lists a tool or MCP server or a tool call appears. Codex calls run in the outer sandbox with `--json`; Core discards the result when an item other than a message, reasoning or error appears |
| Sandbox removed or changed by macOS | `sandbox-exec` is deprecated by Apple. Isolation is checked again after each update and Codex gets no conversation text when the check fails |
| Isolation breaks the Codex login | Login renewal writes `.auth-*` and renames it to `auth.json`; the rules allow exactly these files, and the fake-login check runs before the real login is used after every update |
| Edit made through a shell command is not recorded | Commands outside a fixed list of read-only, test and commit forms count as a possible change. Redirection, command substitution or an unknown part of a compound command makes the whole command unrecognised. Exception (decided by the user 2026-12-18): a `git commit` whose message is a literal quoted-delimiter heredoc (`-m "$(cat <<'EOF' … EOF)"` or `-F - <<'EOF'`), alone or preceded only by `cd <literal>` and `git add <paths>` joined by `&&`, is not a code change; any other part of the command is judged as before. Superseded by two further decisions (user, 2026-12-18): (1) any command that sits on the same line as a plain `git commit` (for example `git add … && git commit … && git push`) is not a code change, unless the commit part itself contains `$`, a backtick, a backslash or an unclosed heredoc; (2) a possible change from an unrecognised shell command is cleared when the project has a certain commit and `git status --porcelain --untracked-files=no` shows no change to a tracked file at refresh time. Clearing never applies to edits made by a file tool (`code_edited_known_at`), and no new allowlist is added. The clean-tree time is stored per project in `projects.progress_tree_clean_at` (NULL when dirty or unreadable); it is a live observation, not history, and does not check that the commit is on the current branch. Known limits (advisor review 2026-12-18, accepted): the same-line rule does not depend on a clean tree, so a real edit written after the commit on the same line (`git commit … && sed -i …`) is not recorded, and a command that merely mentions another repository (`git -C <other> commit`) is treated as a commit line; `commit-tree` and `--dry-run` are not commit lines. The clean check covers the main checkout and every recorded linked worktree that still exists, and counts tracked files only, so a new file that was never `git add`-ed, or changes hidden by `git stash`, do not stop the clearing. A failed `git log` sets the stored clean time to NULL. Rows from before the upgrade get `code_edited_known_at` from `code_edited_at` when `edit_state='known'`, so file-tool edits stay certain |
| Item from another project | Every route checks that item and turns belong to the project |
| Provider, executable or endpoint changed after consent | Consent fingerprint compared immediately before each call and before saving |

Mandatory review lenses are `security` and `secret_handling`.

## Integrity, Isolation, and Recovery

- Turn extraction is idempotent through `(session_id, turn_key)`, where `turn_key` is the source record identifier, or a stable hash of session, position and time. `origin_key` stores a copied record once across sessions. When the original session is tracked later, the row's `session_id` changes and its item assignment stays.
- One turn belongs to at most one item, enforced by the primary key.
- User actions store the previous state, so undo does not depend on recalculation.
- Merge keeps the source row with `merged_into_id`; nothing is deleted. Absorbing an OpenSpec item is the same merge. A merged item keeps its change identifier, so the change stays covered and is not created again, and the target uses the unticked tasks of both.
- Worktree consolidation moves items, and turns follow their sessions. Items for the same change are merged first, and the main project's decision wins. Commit rows move by commit identifier and none is dropped for its age. When both projects hold the same commit, a certain link wins over an uncertain one; certain links to two different turns become uncertain. It no longer moves `kanban_cards`.

## Security and Privacy

- `maskConversationText()` lives in one plain JavaScript module that the workers and Core both import. It returns a masked value or a failure, never the original. It replaces `redactSensitiveText()` in `kanbanSynthesis.ts` and the separate rules in `exports.ts`; all prompt builders, provider output, fallback reports, stored diary, summary and highlight text and both exports call it.
- The Claude worker masks before writing to its output, so the parent process never receives raw text. Worker output is limited to 8 MB; a larger file is stored as `partial`, newest turns first. Error messages contain codes only.
- Masked text stays in the local database while its session exists. Turning the switch off stops sending; it does not delete local data.
- Exports exclude all progress tables and turn text. They may contain masked diary and summary text written with consent.
- `codexIsolation.ts` builds the sandbox rules and is the only way to send conversation text to Codex:
  - Default deny. Allowed: the native `codex` binary as the only executable, its `@openai/codex` package or app bundle (a standalone binary gets no directory), system libraries, `/private/etc`, `/private/var/db`, file metadata, system services, and read and write in the temporary directory. Outgoing network is allowed except loopback and Unix sockets other than the DNS responder. Preferences and Keychain files are not readable.
  - Allowed in the Codex home: read and write of `auth.json`, `auth.json.lock`, `auth.lock`, `.auth-*` and `installation_id`; read of `models_cache.json`; names only for the home, `agents`, `sessions` and `archived_sessions` directories. Never the contents of conversations, agent roles, `config.toml`, `AGENTS.md`, skills, rules or memories.
  - Options: `--sandbox read-only --ephemeral --ignore-user-config --ignore-rules --json`, `web_search=disabled`, `approval_policy=never`, `project_doc_max_bytes=0`, and `--disable` for shell, code mode, apps, plugins, hooks, memories, browser, computer use, images, goals and agents. An unknown feature name is a failed check, not a reason to drop the option.
  - User configuration is ignored, so Core passes the model explicitly: the DevDiary setting, else only the `model` value from `config.toml`, else the Codex default.
  - Paths are escaped for rule strings and separately for regular expressions; a path with a quote, backslash or control character makes isolation unavailable. The npm launcher script is resolved to the native binary; if that fails, isolation is unavailable.
  - Order of checks: fake-login renewal, scripted file check, verification prompt. The renewal check uses `CODEX_HOME` and `CODEX_REFRESH_TOKEN_URL_OVERRIDE` and opens loopback only for that check. On 2026-12-13 it saved the token with the rules above and reported failure when the allowed temporary name was changed.
  - The scripted file check uses the same rules plus permission to start one system shell and `cat`; the unchanged rules are then checked to refuse both. A rule syntax error or a missing `sandbox-exec` is inconclusive, not a refusal.
  - `/etc/codex` or managed configuration, or a `model_provider` in `config.toml`, makes isolation unavailable.
  - On timeout or cancellation Core sends SIGTERM and waits 5 seconds before SIGKILL, so a login renewal can finish.
- Provider processes reuse the existing safe environment, temporary directory, read-only sandbox and login cooldown.

## Migration and Rollback

- Schema 12 creates tables and one nullable column inside the existing immediate transaction. The background runner checks the new tables.
- The token scan cache is unchanged. The first reading may need several runs, and finished files are kept between them. Turns older than 90 days are not read.
- Before installation, the user approves a database backup. Rollback means quitting the app and runner, restoring that backup and reinstalling the previous app. Progress decisions made after the upgrade are then lost.

## Deployment and Compatibility

- UI and Core are released together. A version mismatch uses the existing incompatible-Core message.
- The background LaunchAgent must be restarted after the app is replaced.
- The stored Kanban AI setting is ignored and disappears at the next settings save.
- Installation is a separate human gate.

## Risks / Trade-offs

- Strict evidence creates more `needs_confirmation` cards, especially for Codex.
- The first organisation may need several refreshes because of the call limit. The tab shows the remaining count.
- A later full test run clears earlier failures it covers (decided by the user 2026-12-21; before, only the same command could). Each recorded run stores hashes of what it covers and of the full runs that would include it (`covers`, `covered_by` in `test_runs_json`); no command text is stored. Known limit: a failing test that the project's default run leaves out, for example through an exclude rule in its configuration, is also treated as cleared. The same holds for a test that the full run reports as skipped, because many projects always skip some tests. Each run also stores the branch of that moment (`run_branch`), because a turn often starts on `main` and then creates a branch; Codex transcripts have no such record, so runs in Codex conversations neither clear nor are cleared this way. Claude records the main checkout's branch even while working in a linked worktree (seen in real transcripts 2026-12-22), so runs whose directory is not in a main checkout (its `.git` is a file, not a folder) do not take part either, nor do runs of a conversation that began outside that main checkout. A branch switched through a personal git alias (`git co`) is not recognised. Runs are compared by end time only. A full run between a separate `git stash` and `git stash pop` command tests older code and can still clear a failure.
- Commit first (decided by the user 2026-12-22, conservative variant). A certain commit no earlier than the latest code change is enough for `done`; a passing test is no longer required, but a failed test that was never rerun or covered still blocks. On a copy of the live data this would raise `done` from 4 to 8 with today's links, and to at most 26 once commits are linked through files. Known limit: an item whose code was committed but never tested can become `done`; the card shows that no test result exists.
- Reminders instead of blocks (decided by the user 2026-12-23, after a 30-card check found 11 finished cards that were not recognised). An inconclusive test run (`test_result_unclear`) and unreadable edit records (`edit_records_unknown`) stay on the card but no longer block `done`; `failed_test_not_rerun` now means a recorded failure only. Known limit: a test that failed without a recognisable summary, or an edit after the commit that the source did not record, no longer stops `done`. Measured read-only on the live data 2026-12-23: calculated `done` goes from 10 to 20 cards, 9 of them visible changes (one was already set by the user). `blocked_text` and `next_text` never block, so some of these cards still mention a manual check.
- Commits linked through files (same decision; scope tightened after spec review 2026-12-22). Only a commit that is already linked as certain to some turn of the project can be lent to another item; manual and unrecorded commits never are. On the copy, the 41 cards whose commit came from another conversation all had such certain commits later in the project, and the 14 grouped elsewhere had them in their own session. Each turn stores `edited_files_json`: for every code file edited by a file tool, `sha256(repository identity + NUL + path relative to the repository top level)` with the latest edit time, an empty list when the turn edited no code file, or NULL when any code edit could not be resolved (unknown directory for a relative path, no repository found, or masking would change the path). The repository identity is the real path of the main checkout's top level; a linked worktree resolves to it through the `commondir` file in its git directory (a submodule has none and keeps its own identity), so edits in a worktree match commits made in the main checkout, and a separate repository nested inside the project gets a different identity. `progress_commits` gains `files_json` (same hashes, from a separate `git log --all --no-merges --name-only --no-renames -z` with its own limits; NULL when unreadable) and `authored_at`. A failed file query leaves `files_json` unchanged and disables only this linking. Consolidation keeps a known value over NULL. `extractorRevision` goes to 8 so every transcript in the 90-day window is read again once. In the status calculation the file link is a separate fact, not a row in the commit list: it covers file-tool edits per file by author time, a guessed edit still blocks unless a direct commit plus a clean tree clears it, and it is never used for `changed_after_decision`. `no_passing_test` and `code_changed_after_tests` are no longer missing-evidence codes; the card shows `無測試紀錄` when no test result exists. Known limits: the commit may sit on a branch that was never merged; a commit that changed the same file for another reason, after this item's edit was discarded or only partly staged (`git add -p`), still counts; a worktree deleted before its transcript is read again cannot be resolved, which only prevents links; author times set by hand (`GIT_AUTHOR_DATE`, `--date`) or clock differences between machines can mislead the comparison. Path hashes are unsalted, like the test-command hash: anyone holding the database can test guessed paths, but that database already holds the masked conversation text, and exports contain no progress tables. Measured 2026-12-22: of 121 cards without a certain commit, 12 belong to folders that are not Git repositories (for example a settings folder whose commits live in another repository) and are not handled. Measured after implementation on a fresh copy (2026-12-22): `done` went from 4 to 8 cards. File linking listed a commit on only 2 cards and finished none: 1,133 turns changed code only through shell commands, which give a guessed edit time but no file list, so they cannot be linked and still block. Recognising files changed by common shell commands would be a separate change.
- Read-only conclusions (decided by the user 2026-12-24: cards are information, not work for the user). Lanes, missing lines and folding are calculated in the UI from the snapshot; Core statuses are unchanged. Known limit: a card finished in a conversation that was never linked to it stays in `停住了` and folds after 30 days, so `停住了` means no recorded activity, not proof that the work was abandoned.
- Remaining text on the board (decided by the user 2026-12-24). Fixed word rules read it sentence by sentence, and anything unrecognised counts as work not done. Core only adds `known_edit`, which counts edits by file tools, because an unrecognised shell command is recorded as a possible edit even in a conversation that only asked a question. Asking AI for the kind of each leftover was not chosen: it changes the grouping output and cost and would not reach stored cards. Known limits: code changed only through shell commands reports `none`; a result that names no code can then be shown as finished, so the card states that it rests on the conversation. Measured on saved live data 2026-12-24 (198 cards): `停住了` went from 140 to 129, `驗收完成` from 28 to 33, and `做完等驗證` holds 9; most other cards mix a wait with real work, which word rules cannot separate safely.
- Daily progress reading (decided by the user 2026-12-24: once a day is enough). The daily run reads progress with a five-minute budget; background scans no longer do. A 26-hour catch-up covers a missed or disabled daily run without competing with the nightly one. Opening the app and pressing refresh still read progress.
- Unrecognised shell commands and failed tests that were never repeated or covered keep more cards in `needs_confirmation`. This is the price of avoiding a false `done`.
- Users of Antigravity, or of Codex when isolation cannot be verified, get one card per session until they select an eligible provider.
- The Codex process itself must read its login file. Its tools cannot start, but a Codex defect that reads or writes files inside its own process could reach that one file; only Codex's own read-only mode, which is never weakened, guards it.
- The outer sandbox does not limit tools that run on OpenAI's servers. They are disabled by option and receive only the masked prompt.
- Masked text increases database size. Limits of 1,200 and 2,000 characters per turn bound it.
- Test and commit detection depends on transcript formats owned by other tools. Unknown formats reduce evidence instead of creating it.

## Open Questions

None.
