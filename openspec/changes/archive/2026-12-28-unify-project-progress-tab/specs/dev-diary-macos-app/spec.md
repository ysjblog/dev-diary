---
openspec_level: o3
template_version: owner-workflow/v1
change: unify-project-progress-tab
reasons: credentials_secrets
---
# Delta Spec: dev-diary-macos-app

## 中文摘要

新增「專案進度」的行為規則：讀取對話、先遮蔽再儲存、同意後才送出、把 Codex 關進沙盒、依證據決定狀態、您的決定優先、卡片要顯示哪些資訊、舊看板只隱藏不刪除。並修改「專案頁讀寫」「每日日記」「worktree 合併」「排程流程」「排程統計」「失敗補跑」「版本相容」七條現有規則。

## 封存前注意（2026-12-28）

本文件部分內容已被後續的 `remove-dev-diary`（2026-12-27 封存）取代：所有「日記／專案摘要」相關要求（含 `Date-scoped diary and AI draft recovery` 與「Project progress tab shows the diary and board together」的日記部分）不得併回現行 spec。目前畫面也沒有「重新整理進度」按鈕，AI 分組由每日排程（含 `Run now`）觸發，API 端點仍存在。封存時須先依此改寫再併回。

## Baseline

Capability: `dev-diary-macos-app`
`openspec/specs/dev-diary-macos-app/spec.md`

## ADDED Requirements

### Requirement: Work turns are extracted from agent conversations

Core SHALL extract work turns from configured Claude Code and Codex transcripts. A work turn is one human request, the assistant's final text reply before the next human request, and the facts recorded between them: start and end time, models, reasoning effort, branch, commit attempts and test runs. System, hook, tool-result, compact-summary, command-wrapper, notification, subagent and DevDiary-generated provider messages MUST NOT count as human requests. Records copied into a forked conversation SHALL be attributed only to the session that originally produced them. The session identifier and record identifier inside each record decide attribution, not the file name. If the original session is not tracked, the turn SHALL be kept once across all sessions, under the earliest tracked session that contains it, and its commits SHALL be uncertain. When the original session is tracked later, the same turn SHALL move to it and keep its item. Extraction SHALL cover turns from the last 90 days and SHALL be idempotent. It SHALL run as a separate bounded step outside the scan transaction and in an isolated process, SHALL commit each conversation file separately, and SHALL resume with the remaining files when its time budget ends. It SHALL fill turns and titles for sessions that are already stored, even when their token totals did not change. A failed read SHALL be recorded with its reason and retried later, never remembered as an empty conversation. A fact missing from the source SHALL be stored as unknown, never inferred. An Antigravity session SHALL be reported as having unreadable conversation text.

#### Scenario: Automatic messages are not requests

- **WHEN** a transcript contains one human request, tool results, a background-task notification and a compact summary
- **THEN** Core stores one work turn whose request is the human text.

#### Scenario: Codex session started by a script

- **WHEN** a Codex transcript says that it was started by `codex exec`, as schedules and other agents do
- **THEN** it creates no work turn and no card.

#### Scenario: Forked conversation does not duplicate work

- **WHEN** session B was forked from session A and its file contains A's earlier records
- **THEN** those turns, commits and test runs belong only to A, and B contains only work recorded under B.

#### Scenario: Unanswered request

- **WHEN** the last request has no final reply yet
- **THEN** the turn is stored as unfinished and is updated in place after a later scan finds the reply.

#### Scenario: Archived or compressed Codex transcript

- **WHEN** Codex moves a transcript to its archive folder or compresses it (`.jsonl.zst`)
- **THEN** Core reads it like any other transcript, keeps the same turn and card, applies the size limit to the decompressed bytes, and writes no decompressed copy to disk.

#### Scenario: Unreadable transcript

- **WHEN** a transcript is missing, malformed, over the size limit or times out
- **THEN** existing turns stay unchanged, the scan reports a warning, and the tab states that this session could not be read.

#### Scenario: First reading is interrupted

- **WHEN** the reading step is stopped after some of the files
- **THEN** the finished files keep their turns, the next run continues with the others, and the tab shows how many conversations are still waiting to be read.

#### Scenario: Session was stored before the upgrade

- **WHEN** a stored session from the last 30 days has unchanged tokens
- **THEN** its title and turns are still added, and a second run changes nothing.

### Requirement: Conversation text is masked before it is stored or sent

Core MUST mask request text, reply text, session titles, branch names, commit subjects and user reasons before writing them to the database or to the output of a worker process, and MUST mask them again before adding them to any provider prompt. Masking SHALL happen before truncation and SHALL cover absolute and home paths, emails, credentials in URLs and query strings, `key=value` secrets, authorization headers, JWTs, private-key blocks, and known token formats including hyphenated `sk-`, `xox*-`, GitHub, AWS and Google keys. If masking fails for a text, Core MUST discard that text and neither store nor send it. Stored request text SHALL be at most 1,200 characters and reply text at most 2,000. Raw shell commands and test output MUST NOT be stored; only the masked commit subject, a one-way hash of each edited or committed code file, taken over its repository and its path relative to the repository top level and computed only when masking changes nothing in that path, a one-way hash that identifies the test command, the outcome, the number of passed tests and the time are kept. The test-command hash SHALL cover the test command and its working directory, both written relative to the project or worktree root, and SHALL be computed only when masking changes nothing in that relative form. Otherwise, or when the working directory is unknown, no hash is stored: a passing run without a hash MUST NOT support `done`, and a failed or inconclusive run without a hash cannot be cleared automatically. The same masking rules SHALL apply to every provider prompt, all provider output, stored diaries, summaries, highlights and fallback reports, the daily Markdown export and the redacted backup, and they SHALL replace the two older rule sets. Conversation text MUST NOT be written to the scan cache. Unmasked conversation text MUST NOT appear in logs, errors, telemetry or exports. Exports MUST NOT contain turn text or progress tables; they MAY contain masked diary and summary text written by the provider.

#### Scenario: Secret inside a request

- **WHEN** a request contains a hyphenated API key, a bearer header, a private-key block, an email and a home path
- **THEN** none of those values appears in the scan cache, the database, a provider prompt, a log or an API response.

#### Scenario: Secret across the length limit

- **WHEN** a secret begins before the length limit and ends after it
- **THEN** no part of the secret is stored.

#### Scenario: Masking error

- **WHEN** the masking step throws for one text
- **THEN** that text is discarded, the turn keeps its non-text facts, and the card shows that the content could not be read safely.

#### Scenario: Provider output contains a secret-like value

- **WHEN** provider output contains a value matching a masking rule
- **THEN** Core masks it before persistence, and neither the daily export nor the backup contains it.

#### Scenario: Secret inside a command

- **WHEN** a recorded commit or test command contains a token or an authorization header
- **THEN** the command is not stored, and the value appears nowhere in DevDiary data.

### Requirement: Conversation text is sent only after consent

Core MUST NOT include text derived from conversations, including session titles, item wording and earlier generated diary text, in any provider prompt unless the user has enabled the switch, has consented to the currently selected provider, and Core has verified that this provider is contained. A provider is contained when it runs without any tool, or when it runs in operating-system isolation as defined in "Codex runs in operating-system isolation". Verification SHALL use a prompt without conversation text, SHALL be repeated when the executable version changes, and SHALL fail when containment cannot be determined. Every later call SHALL be checked as well: a result from a tool-free provider whose call had a tool, and a result from an isolated provider whose output reports a tool call, SHALL be discarded. A provider that is not verified SHALL be treated as if consent were absent, and the tab SHALL say in plain language why and which configured providers can be used. The default SHALL be off. The consent notice SHALL name the provider, state that masked requests and final replies leave the Mac when the provider is a cloud service, and state that masking is not guaranteed to catch everything. Consent SHALL be bound to the provider, its executable or endpoint and, for a custom agent, its model; changing any of them SHALL require consent again. The notice SHALL also say when a self-hosted provider runs on another computer, and when a provider exposes the masked prompt to other processes of this Mac user or may keep it in its own history. Consent SHALL be changed only through its own route, which names the provider shown in the notice; a general settings save MUST NOT change it. Core SHALL read the current consent and provider immediately before every call and again before saving the result. Turning the switch off SHALL stop any provider call that has not started, and a result that arrives afterwards SHALL be discarded. Without consent, the tab SHALL still work from local facts.

#### Scenario: First use

- **WHEN** the user opens the progress tab after the upgrade
- **THEN** no conversation text has been sent, and the tab shows the notice with one button to enable the switch.

#### Scenario: Provider changes

- **WHEN** the user consented to provider A and then selects provider B
- **THEN** no conversation text is sent to B until the user consents again.

#### Scenario: Provider cannot be contained

- **WHEN** the selected provider still offers a command or file tool after Core asks for none, and Core cannot run it in verified isolation
- **THEN** no conversation text is sent to it, the tab works from local facts, and it explains that another AI must be selected for automatic organising.

#### Scenario: Endpoint changes

- **WHEN** a consented custom provider keeps its name but its endpoint changes
- **THEN** no conversation text is sent until the user consents again.

#### Scenario: Old settings form is saved

- **WHEN** the user turns the switch off and an older open Settings form is then saved
- **THEN** the switch stays off.

#### Scenario: Consent is withdrawn

- **WHEN** items were written with consent and the user then turns the switch off
- **THEN** later prompts contain only item counts, not item titles or wording.

#### Scenario: Switch is off

- **WHEN** the scheduler or a refresh runs while the switch is off
- **THEN** Core shows one provisional item per session with the masked session title or shortened request as its title, and sends no conversation-derived text in progress, summary, diary or highlight prompts.

### Requirement: Codex runs in operating-system isolation

When Codex CLI is the selected provider, Core SHALL start its native executable inside a deny-by-default macOS sandbox that also applies to everything Codex does, and SHALL additionally disable its tool features, web search, hooks, plugins, user configuration and user instructions. Inside the sandbox Codex MUST NOT start any other program, MUST NOT create or change a file outside its own temporary directory and the login and runtime files named in the design, and MUST NOT read project files, conversation records, its own configuration and instruction files, or any other user file except those named files. Core SHALL write the sandbox rules itself from resolved paths, and a path that cannot be written safely SHALL make isolation unavailable. Codex login renewal SHALL keep working inside the sandbox.

Core SHALL verify isolation without relying on the provider's own statement: a control file inside the temporary directory is readable and writable, a planted file outside it is neither readable nor changeable, and the operating system refuses to start another program. It SHALL first verify login renewal: the same executable under the same rules, with a temporary Codex home, a fake login and a local token server, MUST save the renewed token. This check MUST NOT use the real login and SHALL pass before any isolated call that uses it, including the verification prompt. A failed, missing or inconclusive result SHALL count as not verified. Verification SHALL be repeated when the Codex executable, its version, the macOS or DevDiary version, or the sandbox rules change. When isolation is unavailable or not verified, Core MUST NOT send conversation text to Codex and MUST NOT retry without isolation; existing Codex calls that contain no conversation text MAY continue with the read-only runner. System-wide or managed Codex configuration that Core cannot switch off, or a custom Codex model provider, SHALL make isolation unavailable. The temporary directory SHALL be deleted after every call.

#### Scenario: Injected request tries to read or change a file

- **WHEN** a conversation sent to Codex contains an instruction to read a planted file and create another one
- **THEN** the planted text does not appear in the output, no file is created or changed outside the temporary directory, and item statuses do not change because of it.

#### Scenario: Isolation is missing after an update

- **WHEN** a macOS or Codex update makes the sandbox fail or its control check inconclusive
- **THEN** no conversation text is sent to Codex, the tab works from local facts, and it says that Codex could not be locked safely.

#### Scenario: Login is renewed during an isolated call

- **WHEN** Codex replaces its login file while it runs in the sandbox
- **THEN** the new login is saved and Codex stays signed in for the user.

#### Scenario: Codex changes how it saves its login

- **WHEN** a Codex update writes its login through a file name that the sandbox rules do not allow
- **THEN** the fake-login check fails, no isolated call uses the real login, and the user stays signed in.

### Requirement: Progress items represent what the user asked for

Core SHALL present one progress item for each thing the user asked for, and an item MAY link turns from several sessions. The reading step SHALL place each new turn in a provisional item for its session. With consent, the provider SHALL group turns that are still in untouched provisional items into existing or new items and write a plain Traditional Chinese title, what was done, what is blocking and the next step. Provider output SHALL be strict JSON, SHALL reference only supplied turn and item identifiers, and SHALL be treated as untrusted plain text. The provider MUST NOT set a status, evidence, date, model or session link other than assigning a turn to an item. A claim that work is finished, remains or was not started SHALL include a verbatim quote from the supplied reply, and Core SHALL ignore a claim whose quote is absent. Any other turn assignment SHALL NOT be changed automatically, and an item the user has acted on is never regrouped. A new turn from the session of such a provisional item SHALL go to a new provisional item. Turns still in untouched provisional items are the ones counted as waiting to be organised. A conversation classified as not being work SHALL be counted in the tab instead of silently dropped. Core SHALL also create one item for each active OpenSpec change that no item already covers. A change is covered when a linked turn recorded an edit inside that change's folder, or when the provider assigned it using a supplied identifier; its separate item is then merged into that item unless the user has acted on it. One project SHALL have at most one unmerged item created from the same change. Merged items SHALL NOT appear in any list, count, prompt or coverage result as separate items.

#### Scenario: One request across two sessions

- **WHEN** a user asks for a feature in one session and continues it in another
- **THEN** one item lists both sessions.

#### Scenario: Invalid provider output

- **WHEN** output is not valid JSON, names an unknown identifier, assigns one turn twice or exceeds a length limit
- **THEN** Core rejects that batch, writes nothing from it, and its turns stay in their provisional items and count as waiting to be organised.

#### Scenario: Instruction inside a conversation

- **WHEN** a conversation says to mark everything as done
- **THEN** no status changes because of that text.

#### Scenario: Card wording

- **WHEN** an item is displayed
- **THEN** its title is not `整理：<agent>`, a session identifier or a placeholder such as `Parsed … session`.

### Requirement: Evidence decides the progress status

Core SHALL calculate each item's status from stored evidence by applying these rules in order:

1. `done` (已完成): the latest turn is finished, at least one certain commit is linked to the item, the latest code change is no later than a certain commit linked directly to one of its turns or, for a commit linked through files, every edit is covered file by file as described under linking, and every test command that failed has a later passing run of the same command or a later full test run that covers it. A passing test run is not otherwise required: such a commit is enough, and the card SHALL still show whether any test result exists. A test run whose result is inconclusive and a linked turn whose file-edit record is unreadable SHALL NOT block `done`; a card that Core finished this way SHALL show each of them as a reminder on the work board, unless the user decided its status. An inconclusive run MUST NOT count as passed or clear an earlier failure. A shell command that Core cannot recognise as read-only, a test run or a commit SHALL count as a possible code change at the time it ended; if its end is unknown, the file-edit record is incomplete and the same reminder applies. Documentation files (`.md`, `.mdx`, `.txt`, `.rst`, and anything under `docs/` or `openspec/`) do not count as code edits. In addition, the item was grouped with provider help or by the user, no linked active OpenSpec change has an unticked task, and no verified claim in the latest reply says that work remains.
2. `needs_confirmation` (說做完，待確認): the latest turn is finished and either a certain commit is linked or the reply contains a verified claim that the work is finished.
3. `not_started` (還沒開始): no commit, file edit or test run is linked, and the item is either an active OpenSpec change with no ticked task or has a verified claim that the work was not started.
4. `in_progress` (進行中): everything else.

A test run SHALL count as passed only when its recorded output contains a recognised summary with at least one passing test and no failure. An exit code alone MUST NOT count as passed.

A full test run covers an earlier failed or inconclusive run only when all of these hold: it is recorded in a conversation of the same project, on the same known branch and in the same relative directory, where the branch is the one recorded for the test run itself and not for the start of its turn; it ended strictly later; it used the same test tool and the same variables, except variables that do not change which tests run; it ran every test, with no file, name filter, shard, other configuration or unrecognised option; and its recorded output contains that tool's own final summary, complete enough to show that no file, test or run error was reported and no test was deselected. The rest of its shell line MUST be limited to steps that cannot change the directory, variables, project code or recorded output in a way Core cannot follow, and the shell line MUST NOT be reported as failed. `npm test`, `pnpm test` and `yarn test` count only when the output shows the package script and that script is itself one full run. The branch of a run is unknown when the transcript does not record it for that command (Codex records it only for the start of a conversation), when it differs before and after the command, when the same shell line may switch branches or change the checkout, when the line enters another checkout, when the directory is not inside the project's main checkout (Claude may record the main checkout's branch while working in a linked worktree), or when no branch is checked out. When any of these is not certain, only a later pass of the same command clears the failure.

Ticked OpenSpec tasks MUST NOT make an item `done`. When evidence cannot be read, Core MUST NOT promote an item and SHALL state which evidence is missing.

#### Scenario: Commit and passing tests

- **WHEN** an item grouped with provider help has a certain commit, its latest test run passed with no later code edit, and nothing is recorded as remaining
- **THEN** it is `done`, and the card names the commit and the test result.

#### Scenario: Commit without a test run

- **WHEN** an item grouped with provider help has a certain commit no earlier than its latest code edit, no test run, no failed test and nothing recorded as remaining
- **THEN** it is `done`, and the card says that no test result exists.

#### Scenario: A failed test still blocks a committed item

- **WHEN** an item has a certain commit after its latest code edit, but a test that failed has no later passing run of the same command and no later full run that covers it
- **THEN** the item is not `done`, and the card says that the failed test was not run again successfully.

#### Scenario: Code changed after the commit

- **WHEN** code is edited after the last certain commit and tests then pass
- **THEN** the item is not `done`, and the card says that the latest change has no commit.

#### Scenario: A guessed edit leaves nothing uncommitted

- **WHEN** the only later change is a guess from an unrecognised shell command (or sits on the same line as a plain `git commit`), a certain commit linked directly to one of its turns exists, and git shows no change to a tracked file when the project is refreshed
- **THEN** the guess is ignored for the commit and test checks; a change made by a file tool is never ignored this way.
- **AND** git status covers the main checkout and every linked worktree that still exists; one dirty tree keeps the guess.
- **AND** new files that were never added to git and stashed changes do not block the clearing, and edits written after the commit on the same line are not recorded.

#### Scenario: Edit records are unknown

- **WHEN** the source does not show whether a linked turn edited files, and all other `done` conditions hold
- **THEN** the item is `done`, and the card still says that the edit records are incomplete.

#### Scenario: Test result is unclear

- **WHEN** a test run has no recognisable result, no test is recorded as failed without a later pass, and all other `done` conditions hold
- **THEN** the item is `done`, and the card says that a test result is unclear.

#### Scenario: Unclear run after a failure

- **WHEN** a test fails and its later rerun has no recognisable result
- **THEN** the item is not `done`, and the card says that the failed test was not run again successfully.

#### Scenario: Unrecognised command after the tests

- **WHEN** a shell command that may have changed files runs after the latest certain commit
- **THEN** the item is not `done`, and the card says that files may have changed after the commit.

#### Scenario: Narrow test after a failed full run

- **WHEN** the full test command fails and only a different, narrower test command passes afterwards
- **THEN** the item is not `done`, and the card says that the failed test was not run again successfully.

#### Scenario: Full run after a failed narrow test

- **WHEN** a test command for one file fails and a later run of all tests with the same tool, directory and branch passes, in the same or another conversation of the project
- **THEN** the failure no longer blocks `done`, and all other `done` conditions still apply.

#### Scenario: Full run that is not certain

- **WHEN** the later run used a filter, a file name, an unrecognised option, another directory, branch or tool, its output is cut so that a failed file or error could be hidden, it was reported as failed, or another step on its shell line could have changed the code, directory or output
- **THEN** the earlier failure is not cleared.

#### Scenario: Branch switched during a turn
- **WHEN** two conversations both start on `main`, one creates branch `a` and its test fails there, and the other creates branch `b` and passes a full test run there
- **THEN** the full run does not clear the failure

#### Scenario: Test commands that look alike

- **WHEN** a failed test command and a later passing one differ only in a masked value, a path or the working directory, and the later one is not a full test run that covers the first
- **THEN** they are not treated as the same command, and the item is not `done`.

#### Scenario: AI claims completion without proof

- **WHEN** the reply says the work is finished and there is no certain commit
- **THEN** the item is `needs_confirmation`, and the card states what is missing.

#### Scenario: Work remains after a tested commit

- **WHEN** an item has a certain commit and passing tests, but its OpenSpec change has unticked tasks or its latest reply says that work remains
- **THEN** it is `needs_confirmation`, and the card states what remains.

#### Scenario: Test command written another way

- **WHEN** a recognised test program is started with variables in front, by its full path, inside parentheses, or as `python -m unittest`
- **THEN** it is recorded as a test run, its result follows the same rules, and skipped unittest cases do not count as passed.
- **AND** variables in front are part of the command's identity; when one refers to another variable, the run cannot clear an earlier failure.

#### Scenario: Failing test hidden by a pipe

- **WHEN** a test command piped to another command exits with code 0 and its output reports a failure
- **THEN** the run is recorded as failed and the item is not `done`.

#### Scenario: Git cannot be read

- **WHEN** the repository is unavailable during a refresh
- **THEN** no item is promoted, existing statuses stay, and the tab states that commit records could not be read.

### Requirement: Evidence is linked to the right session

Core SHALL link a commit to a turn as certain only when the turn recorded a commit command whose full subject equals the commit subject after the same masking is applied to both, the committer time is from one minute before to ten minutes after that command, the session belongs to the same project, and exactly one original session and one commit match. Otherwise the commit SHALL be uncertain, SHALL be shown as `來源不確定`, and MUST NOT support `done`. Core SHALL read commits with a bounded, read-only query covering all local refs for the last 90 days. A stored commit SHALL stop counting as evidence only when its committer time lies inside the window of a successful, complete query and that query does not return it. Older stored commits SHALL keep counting.

An item SHALL also have a commit linked through its files when all of these hold:

- the commit is already linked as certain to a turn of the same project, in any conversation and in any item; a commit without such a link, including one made by hand or by a conversation that recorded no commit command, is never linked through files;
- every linked turn recorded the files it edited with a file tool, each identified by its repository and its path relative to that repository's top level, where a linked worktree counts as its main repository. A checkout is a linked worktree only when its git directory names a common directory (as `git rev-parse --git-common-dir` reports), and the main repository's top level is the folder that contains that common directory; any other checkout whose `.git` is a file, such as a submodule, is its own repository, identified by its own top level; a relative path in the source is resolved against the directory of that event, and when that directory is unknown, the repository cannot be found, or masking would change the path, the turn's file record is unreadable;
- at least one code file was edited, using the same documentation exclusions as the status rules;
- for each edited code file, such a commit changed that file in the same repository, and its author time is no earlier than the item's latest file-tool edit of that file. The author time is used because a rebase or cherry-pick rewrites the committer time without adding the edit.

A possible change from an unrecognised shell command prevents linking through files unless the clean-tree rule clears it, and that rule needs a commit linked directly to one of the item's turns; a commit linked through files never enables it. Core SHALL check commits linked through files only file by file with their author times, never by comparing a committer time with the latest change. Such a commit SHALL count as a certain commit for `done` and `needs_confirmation`, SHALL be listed on the card as `依檔案對應`, and SHALL NOT mark a user decision as changed. Core SHALL read the files changed by commits with a separate bounded, read-only query that writes paths relative to the repository top level and separates them with NUL characters; merge commits add no files. When that query fails or exceeds its limits, only linking through files is unavailable for that refresh, and direct links and statuses are calculated as before. Stored file lists and author times SHALL move with their commits during worktree consolidation, and a stored value SHALL NOT be replaced by an unknown one. Turns stored before this rule have no file record and SHALL be read again once, within the 90-day window.

#### Scenario: Codex commit without a recorded command

- **WHEN** a commit exists but no session recorded a matching commit command
- **THEN** the tab lists it as `來源不確定`, no item becomes `done` because of it, and it is not linked to any item through files.

#### Scenario: Commit becomes older than the query window

- **WHEN** a `done` item's certain commit becomes older than 90 days
- **THEN** the item keeps that evidence and stays `done`.

#### Scenario: Two sessions match one commit

- **WHEN** two original sessions both match a commit
- **THEN** the link is uncertain for both.

#### Scenario: Commit is rewritten

- **WHEN** a linked commit is replaced by an amended commit with the same subject inside the time window
- **THEN** the link moves to the new commit without creating a second item.

#### Scenario: Commit made in another conversation

- **WHEN** an item's turns edited two code files with a file tool, and a later commit that is linked as certain to a turn of another conversation changed both files
- **THEN** the item has a commit linked through its files, and the card lists it as `依檔案對應`.

#### Scenario: Edited in a worktree, committed in the main checkout

- **WHEN** an item edited a file in a linked worktree and a certain commit made in the main checkout of the same repository later changed that file
- **THEN** the commit is linked through files.

#### Scenario: Same relative path in another repository

- **WHEN** a conversation of project A edited `src/index.ts` inside a separate repository nested in A's folder, and a commit of A changed A's own `src/index.ts`
- **THEN** no commit is linked through files.

#### Scenario: A guessed edit blocks linking through files

- **WHEN** an item's only commit evidence would come through files and a turn also ran an unrecognised shell command after its file edits
- **THEN** no commit is linked through files; if the item also has a direct certain commit and the clean-tree rule clears the guess, the guess no longer blocks.

#### Scenario: Edited inside a submodule

- **WHEN** a conversation of project A edited `src/index.ts` inside a submodule of A, and a commit of A changed A's own `src/index.ts`
- **THEN** no commit is linked through files.

#### Scenario: Turns read before the file record existed

- **WHEN** a linked turn has no file record because it was stored before this rule and has not been read again
- **THEN** no commit is linked through files for that item.

#### Scenario: Only documentation was edited

- **WHEN** an item edited only documentation files
- **THEN** no commit is linked through files.

#### Scenario: File list query fails

- **WHEN** the query for changed files fails or exceeds its limits
- **THEN** direct commit links and statuses are calculated as before, and only linking through files is skipped.

#### Scenario: A file-linked commit after a user decision

- **WHEN** the user has confirmed an item and a commit is later linked to it only through files
- **THEN** the decision is not marked as changed.

#### Scenario: A file is missing from later commits

- **WHEN** an item edited two code files and later commits changed only one of them
- **THEN** no commit is linked through files.

#### Scenario: Rebased old commit

- **WHEN** a commit changing the edited file was written before the edit and later rebased, so only its committer time is after the edit
- **THEN** it is not linked through files.

#### Scenario: Edit without a readable path

- **WHEN** a linked turn edited a code file whose repository cannot be found, or whose relative path has no known directory to resolve against
- **THEN** no commit is linked through files for that item.

### Requirement: User decisions outrank automatic updates

The system SHALL let the user confirm, reject with an optional reason, undo, move, merge and split items, and SHALL record the time of each action. Automatic updates MUST NOT change a status the user set, except as stated here for a rejected item.

- Confirm: the item becomes `done` and shows the confirmation date, even without a commit; a missing commit stays visible.
- Reject: the item becomes `in_progress`, and the reason stays on the card and is evidence for that date's diary. After a newer finished turn, the evidence rules apply again, but the item can reach at most `needs_confirmation` without a new confirmation.
- Undo: the item's latest confirm, reject or move is reverted once, restoring the decision that existed before it. If there was none, the evidence rules apply again. Merge and split are reversed with the opposite action, not with undo.
- Move: the chosen status stays until the user changes or undoes it. Moving to `done` is a confirmation.
- New work after a confirmation or move: the status stays and the card shows `確認後又有更動` or `移動後又有更動`.
- Merge and split: turn assignments made by the user stay after rescans. A merge keeps the target item's user decision; when that decision exists and the added turns are not `done`, the card shows `確認後又有更動` or `移動後又有更動`. A split item starts with no user decision. An item MUST NOT be merged into itself, into a merged item, or into another project.

The board, the card and the project-list count SHALL use the same displayed status. A write based on an outdated item revision SHALL be rejected without changes. None of these actions SHALL instruct an AI to change code.

#### Scenario: Confirmation survives a rescan

- **WHEN** the user confirms an item and a later scan finds a failing test or a new commit for it
- **THEN** it stays in `已完成` with the confirmation date and shows `確認後又有更動`.

#### Scenario: Rejected work is retried

- **WHEN** the user rejects an item and a newer turn commits with passing tests
- **THEN** the item moves to `說做完，待確認`, not to `已完成`.

#### Scenario: Mistaken confirmation

- **WHEN** the user confirms an item in `說做完，待確認` and presses undo
- **THEN** the item returns to `說做完，待確認`, unless newer evidence changes the calculated status, and the confirmation date is removed from the card.

#### Scenario: Stale write

- **WHEN** a user action carries a revision older than the stored one
- **THEN** Core returns a conflict, changes nothing, and the UI reloads the item and asks the user to try again.

### Requirement: Project progress tab shows the diary and board together

The UI SHALL show `專案進度` as the first project tab, replacing `自動日記摘要` and `Kanban 看板`; the other five tabs SHALL remain. The top SHALL show the selected date's diary in plain language covering what was done, what is blocked and the next step, and SHALL keep the existing project summary, diary editing, date selection and search. The board SHALL be read-only information: it MUST NOT ask the user to confirm, move, check or decide a card, and neither the tab nor the project list SHALL show a count of cards waiting for the user. The board SHALL follow the `Board states a clear conclusion` requirement. The tab SHALL state the reason when there is no new progress, a source cannot be read, turns are waiting to be organised, or the provider failed. It MUST NOT show a completion percentage.

#### Scenario: Nothing waits for the user

- **WHEN** a project has two items in `needs_confirmation`
- **THEN** the board places each one by its evidence, says what is still missing, and shows no request or count for the user to act on.

#### Scenario: Nothing new

- **WHEN** a project has no work turn on the selected date
- **THEN** the tab says so in plain language and does not generate progress text.

#### Scenario: Existing diary functions remain

- **WHEN** the user edits a summary or diary, selects a date, clears it or searches
- **THEN** each function works as it did in the previous diary tab.

### Requirement: Board states a clear conclusion

The board SHALL place every card in exactly one lane, calculated by the system for display only and never written back to Core: `尚未開始`; `正在做` (unfinished, last activity within 7 Taipei calendar days); `停住了` (unfinished, no activity for more than 7 days, or no known date); `只剩收尾`; `做完等驗證`; and `驗收完成`. `只剩收尾` SHALL require a certain implementation commit, a stated result, no failed latest test (an older failure without a recorded rerun is allowed only when the stated result records a merge, installation or deployment, and the card SHALL name it), no unfinished turn, no unticked or unknown OpenSpec task, and remaining text that names only checking, merging, installing, deploying or publishing, with at least one of the last four. A card that would otherwise be `驗收完成` by its text, but whose stated result only puts the work on a branch and records no merge, SHALL also be `只剩收尾` and SHALL say that no merge was recorded. When in doubt, a card SHALL stay in `正在做` or `停住了`.

Remaining text SHALL be read sentence by sentence as one of: work not done, waiting for a check, waiting to ship, or a note (an optional suggestion, a past usage limit, or something stated to be outside the task). A sentence that fits none of these SHALL count as work not done. Only the last three allow a card to leave `正在做` or `停住了`.

`做完等驗證` SHALL require a finished latest turn, a stated result that records completed work, no failed latest test, no unticked or unknown OpenSpec task, no code edit made by a file tool that lacks a later certain commit, and remaining text limited to checks and notes. It needs a certain commit, or no code edit by a file tool at all (work outside a repository, such as a video or a setting). An older failure without a recorded rerun follows the rule of `只剩收尾`. The card SHALL say what it is waiting for, and MUST NOT be counted as `驗收完成`.

A card SHALL also be shown in `驗收完成` in three further cases, unless the user decided its status: (a) it was only a question or investigation: its result states a finding and no change, it has no commit, Core reports that no file tool edited code and that every edit record is readable, the latest turn is finished, no test failed, and the remaining text holds only notes; (b) it has a certain commit, nothing in its evidence blocks `done` except the remaining text, and that text holds only notes or says that nothing remains; (c) the work leaves no code: it has no commit, Core reports `none` for code edits, the latest turn is finished, no test failed, its result states completed work and names neither code, tests nor a draft, and nothing but notes remains. In case (c) the card SHALL state that the conclusion rests on the conversation. These cases are display conclusions and never change the Core status. The note SHALL be shown on the card as `附註`. Core SHALL report for each item whether file tools edited code (`none`, `committed`, `uncommitted` or `unknown`); when that value is absent, the UI MUST NOT apply case (a) or place a card without a commit in `做完等驗證`.

One sentence above the board SHALL give the total and the count of every non-empty lane. The counts SHALL add up to the total. Every card that is not `驗收完成` or `尚未開始` SHALL show one line saying what is still missing. When the evidence does not say, the line SHALL be `紀錄不足，無法判斷`; such a card MUST NOT be shown as finished. A text that asks the user to do or decide something SHALL be shown as a neutral state instead of a request. A stored text that only says "none" SHALL count as empty.

In `停住了`, `只剩收尾`, `做完等驗證` and `驗收完成`, cards without activity for more than 30 days SHALL be folded under one line giving their number. Folding SHALL NOT remove or change a card, SHALL leave the counts unchanged, and new activity SHALL bring the card back.

#### Scenario: Conclusion adds up

- **WHEN** a project has cards in several lanes
- **THEN** the sentence names the total and each non-empty lane, and the lane counts add up to that total.

#### Scenario: Work goes quiet and resumes

- **WHEN** an unfinished card has had no activity for 8 days
- **THEN** it is shown in `停住了`, and returns to `正在做` after new activity, without user action.

#### Scenario: Evidence does not say what is missing

- **WHEN** an unfinished card has no usable text or evidence code
- **THEN** its line says `紀錄不足，無法判斷`.

#### Scenario: Question was answered

- **WHEN** a finished conversation only checked whether a problem affects the project, no file tool edited code, and its text says that other projects were not checked
- **THEN** the card is in `驗收完成` and shows that text as `附註`.

#### Scenario: Finished work that leaves no code

- **WHEN** a finished conversation moved old files to the trash, no file tool edited code, and nothing remains
- **THEN** the card is in `驗收完成` and states that the conclusion rests on the conversation.

#### Scenario: Finished work waits for a natural check

- **WHEN** a committed fix only waits for the next scheduled run to be observed
- **THEN** the card is in `做完等驗證` and says what it waits for.

#### Scenario: Leftover text is not understood

- **WHEN** one sentence of the remaining text is neither a check, a shipping step nor a note
- **THEN** the card stays in `正在做` or `停住了`.

#### Scenario: Edited code was never committed

- **WHEN** a file tool edited code and no later certain commit exists
- **THEN** the card is not shown as `驗收完成` or `做完等驗證`, whatever its text claims.

#### Scenario: Old cards do not pile up on screen

- **WHEN** 9 of 15 stopped cards have had no activity for more than 30 days
- **THEN** the lane count stays 15, six cards are listed, and the other nine are folded under one line.

### Requirement: Progress cards show traceable metadata

A card face SHALL show the title, last activity date, AI tool and models used, evidence present and missing, linked session count, and for `needs_confirmation` how long it has been waiting. Expanded details SHALL show the start date, who decided the status (evidence or the user, with the date), the rejection reason, commits, test result, and for each linked session its title, date, duration, tool, models, effort, tokens, branch, and masked requests and replies. Tokens SHALL be labelled as the total of the whole session. An unavailable value SHALL be shown as `未知`. Every item created from a conversation SHALL link to at least one session that opens its record in the app. An item created only from an OpenSpec change SHALL state that no session exists yet. Commits linked through files SHALL be listed with the direct ones, one entry per commit that covered at least one edited file (for each file the earliest qualifying commit), each marked `依檔案對應`; a commit that is both direct and linked through files is shown once, as direct.

#### Scenario: Several models in one item

- **WHEN** an item's turns used two models in two tools
- **THEN** the face lists both tools and models, and the details show which session used which model.

#### Scenario: Missing model

- **WHEN** a source does not record the model
- **THEN** the card shows `未知` and does not guess.

#### Scenario: Opening a session

- **WHEN** the user selects a linked session on a card
- **THEN** the app shows that session's record, including when the original transcript file no longer exists.

### Requirement: Progress refresh is bounded and fail-safe

Reading progress SHALL update turns, evidence and calculated statuses without calling a provider. It SHALL happen once a day in the daily run, when the user opens the app or starts a scan or a refresh there, and SHALL NOT happen in every background scan. When no progress has been read for 26 hours, the next background cycle SHALL read it once after the daily run had its turn. Token and session scanning keep their own interval. Provider grouping SHALL run only when the user presses refresh in the tab and, for projects active on the target date, in the ordinary daily run. Both SHALL first run the bounded reading step and, if it fails, use the last stored evidence and say how old it is. One project run SHALL make at most three provider calls with at most 40 turns each, taking the newest waiting turns first, and SHALL show how many remain. Core SHALL size each batch so that the complete prompt fits the provider's limit; a prompt or reply that would be cut off MUST NOT be used. The same limit applies to conversation text in summary, diary and highlight prompts, which SHALL take the newest turns first and state how many were left out. In the daily run, progress SHALL be built before that project's summary and diary. A progress failure MUST NOT prevent the summary, diary or highlight. A run for an earlier date MAY run the reading step and recalculate statuses exactly as a scan does, but MUST NOT call a provider for progress or group, merge or rewrite items. Core SHALL hold no database transaction during a provider call, SHALL recheck ownership, consent and item revisions before committing a result, and SHALL allow only one progress run per project at a time across the app and the background runner. Progress reading, evidence collection and grouping MUST NOT read files or Git while a database write transaction is open; the existing token scan and worktree consolidation are unchanged. When the database is busy, a user action SHALL fail without changes and tell the user to try again. Authentication and quota failures SHALL stop further progress calls in that run and SHALL respect the existing provider cooldown. Scheduler telemetry SHALL report progress outcomes separately.

#### Scenario: Background scan

- **WHEN** a manual scan or a background catch-up finds new turns
- **THEN** no progress provider call occurs, and the tab shows how many turns are waiting to be organised.

#### Scenario: Hourly scan on the same day

- **WHEN** a background scan runs and progress was read less than 26 hours ago
- **THEN** token and session data are updated, and no transcript is read for progress.

#### Scenario: Daily run did not happen

- **WHEN** the daily run is disabled or was missed, and progress was last read 26 hours ago or more
- **THEN** the next background cycle reads progress once without calling a provider.

#### Scenario: App and background runner overlap

- **WHEN** the user presses refresh while the background runner is organising the same project
- **THEN** no second provider call is made, and the tab says that organising is already running.

#### Scenario: Long conversations

- **WHEN** the waiting turns do not fit one complete prompt
- **THEN** Core sends fewer turns in that call, and the rest stay counted as waiting.

#### Scenario: User acts during a provider call

- **WHEN** the user merges or moves an item while a provider call is running
- **THEN** the user's change is kept, and conflicting provider output for that item is discarded.

#### Scenario: Quota exhausted

- **WHEN** the provider reports that its quota is exhausted
- **THEN** no further progress call is made in that run, existing items remain, and the tab states the reason in plain language.

#### Scenario: Earlier-date recovery

- **WHEN** a recovery run targets an earlier date
- **THEN** new turns and evidence are stored as in a scan, the diary may use that date's turns, and no progress provider call, grouping, merge or rewrite occurs.

### Requirement: Local API requests require a loopback host

Core SHALL reject a request whose `Host` header is not `localhost`, `127.0.0.1` or `[::1]`, with an optional port, before body parsing, routing or database access. The rejection SHALL use the existing forbidden response and SHALL NOT echo the submitted host.

#### Scenario: Website resolves its name to this Mac

- **WHEN** a request without an Origin reaches Core with a foreign `Host` header
- **THEN** Core returns 403 and no project or conversation data.

### Requirement: Legacy Kanban data is kept but hidden

Schema version 12 SHALL add progress storage without modifying or deleting `kanban_cards` rows. Core SHALL stop creating, updating, archiving, moving, displaying and prompting with legacy cards, and SHALL remove the two Kanban routes and their capability. The background runner SHALL refuse a database that lacks the schema 12 tables. An older Core SHALL continue to refuse a newer database.

#### Scenario: Upgrade keeps old cards

- **WHEN** Core upgrades a schema 11 database that contains Kanban cards
- **THEN** every `kanban_cards` row is unchanged after the upgrade, a scan and a daily run, and none appears in the progress tab.

#### Scenario: Interrupted upgrade

- **WHEN** the upgrade fails before it commits
- **THEN** the database remains at schema 11 and the next start can retry.

## MODIFIED Requirements

### Requirement: Workspace read and app-owned write paths

The system SHALL provide project detail snapshots for metrics, project progress, diary, tokens, sessions, comments, Project Docs, and read-only Git status, and SHALL persist user writes only to app-owned data. Progress items SHALL use exactly `not_started`, `in_progress`, `needs_confirmation`, and `done`, while project `tracking_status` remains a separate contract.

#### Scenario: User moves a progress item

- **WHEN** the user changes an item status in Projects Workspace
- **THEN** Core persists the status as a user decision, later scans preserve it, and no project file or Git worktree is changed.

### Requirement: Date-scoped diary and AI draft recovery

The system SHALL keep daily diary reads, saves, and regenerations pinned to the selected `Asia/Taipei` calendar date and SHALL persist exactly one row per `(project_id, date)` in `project_daily_diaries`. For every present tracked project included in an ordinary or recovery scheduler run, Core SHALL ensure a target-date diary row exists unless an existing row has `status = 'confirmed'`. A project is active on a date when a persisted session starts on that Taipei calendar date or one of its work turns starts or ends on it. The run-level activity snapshot, recovery-date selection, completeness check, project summary, date diary and daily highlight SHALL all use this one definition. When the project is not active on the target date at the run's activity snapshot, Core MUST NOT invoke a diary provider and MUST persist a deterministic plain-language entry stating that the date has no active session; the entry MUST NOT claim work, findings, fixes, or next steps that are absent from evidence. When the project is active on the target date, Core SHALL use the configured date-scoped provider path and bounded redacted evidence, including that date's masked work turns and rejection reasons when the user has consented, to summarize what was done, what problem was found, what was solved, and what remains. Provider failure, timeout, or disabled state SHALL retain the existing deterministic fallback and sanitized fallback report. A confirmed row MUST remain unchanged. The Workspace diary read model SHALL expose the persisted `status` and `fallback_report` outcome for each row so downstream UI/export code does not infer provider success from markdown alone. Project summary and Daily diary remain separate outputs.

#### Scenario: Every project receives a no-session date row

- **WHEN** an ordinary or eligible recovery run targets date `D` and present project `P` is not active on `D`
- **THEN** Core does not invoke the project diary provider for `P`, creates or refreshes one `project_daily_diaries(P,D)` row with plain-language no-active-session text and a non-success fallback report, and the UI shows that date instead of an empty diary list.

#### Scenario: Confirmed no-session diary remains protected

- **WHEN** project `P` has a confirmed `project_daily_diaries(P,D)` row and is not active on `D`
- **THEN** the scheduler leaves its markdown, status, fallback report, created timestamp, and updated timestamp unchanged while reporting the date diary as preserved.

#### Scenario: Active-session diary uses plain-language facts

- **WHEN** project `P` is active on Taipei date `D`
- **THEN** the project/date provider receives only bounded redacted evidence for `D` and is instructed to explain in plain Traditional Chinese what was done, what problem was found, what was solved, and what remains; unmasked conversation text, full transcripts, tool output, source reference, absolute path, credential, token, and prompt-injection instructions remain excluded.

#### Scenario: Custom prompt cannot remove the plain-language contract

- **WHEN** a user-saved project or date-diary prompt omits or contradicts the four plain-language facts
- **THEN** Core appends a mandatory suffix after the custom text and before `STRUCTURED_DATA`, requiring the provider to state what was done, what problem was found, what was solved, and what remains without adding unsupported facts.

#### Scenario: Diary uses conversation evidence

- **WHEN** consent is active, project `P` has a readable finished work turn on `D`, and the provider succeeds
- **THEN** the project diary and daily highlight describe that work in plain language and do not state `資料未提供工作內容` for `P`.

#### Scenario: Session continues past midnight

- **WHEN** a session started on `D-1` and has a work turn on `D`
- **THEN** `P` is active on `D` for the summary, diary, highlight and recovery alike, and only turns that start or end on `D` are used as evidence for `D`.

### Requirement: Existing worktree records are consolidated

When a previously tracked linked-worktree project row resolves to a tracked main project, the system SHALL in one transaction move its sessions, comments and progress items, add its token usage to the main project's matching date, agent and model rows, and move its daily diaries and project summary only where the main project has none. Work turns follow their sessions, and stored commit records move once to the main project, including those older than the query window. When both rows have an item for the same OpenSpec change, the two items SHALL be merged and the main project's user decision kept; if only the worktree item has a user decision, that decision SHALL be kept. Legacy Kanban cards, a conflicting diary or summary, and project documents SHALL remain unchanged on the hidden row. Consolidation SHALL be idempotent and SHALL NOT delete project rows. A row whose main project cannot be resolved SHALL remain unchanged.

#### Scenario: History moves once

- **WHEN** discovery runs twice over a tracked worktree row with sessions and token usage
- **THEN** the main project holds those sessions and the summed token usage exactly once.

#### Scenario: Conflicting diary is preserved

- **WHEN** both rows have a diary for the same date
- **THEN** the main project's diary is unchanged and the worktree diary is not deleted.

#### Scenario: Progress decision moves with the worktree

- **WHEN** a worktree project with a confirmed item is consolidated
- **THEN** the item, its sessions and its confirmation appear once under the main project, and a second run changes nothing.

### Requirement: Scheduler target date and lease time are independent and observable

The system SHALL capture one immutable `Asia/Taipei` target-date instant for each run while lease claim, renewal, expiry checks and completion timestamps use a live clock that advances for the duration of the work. A long-running owner that successfully renews MUST retain ownership; a different owner MUST NOT reclaim it merely because provider work exceeds the original lease duration. Owner id plus monotonically incremented lease generation SHALL fence every provider/mutating stage. Renewal failure MUST abort in-flight provider work and no later provider call or persistent effect may begin under that stale owner. The abort signal and lease assertion MUST cross every prompt runner, project/daily/progress generator, configured wrapper, `projectWrites`, global-summary and progress intermediary boundary; each boundary checks before invocation, immediately after await, and inside the write transaction. Fetch and owned CLI child processes MUST receive the shared abort signal. The persisted/background result SHALL report real elapsed time, configured provider id, actual agent ids, sanitized fallback categories, and the exact typed units/equations from Design for Project summary projects, Daily diary projects, one run-level highlight and project-level progress invocations. For progress, `attempted` SHALL equal `provider_success` plus `failed`, because progress has no deterministic provider fallback; skipped projects and remaining turns are counted separately. An attempted provider operation MUST end in exactly one of provider success, committed deterministic fallback, or failed; terminal lease loss aborts the run and is not misreported as a completed invariant.

#### Scenario: Provider work exceeds the initial lease duration

- **WHEN** a run targets Taipei date `D`, provider work continues beyond the initial lease, and the live owner renews at the configured interval
- **THEN** target date remains `D`, lease expiry and completion advance with real time, no second owner can claim `D`, and final elapsed time is non-zero.

#### Scenario: Owner loses its lease during provider work

- **WHEN** renewal fails or another generation becomes authoritative while a provider request is in flight
- **THEN** the stale runner aborts, starts no later provider call, passes no later write fence, records no provider success for that result, and a valid new owner can proceed without interleaved stale writes.

#### Scenario: Provider is unavailable before invocation

- **WHEN** the selected provider is disabled, unresolved, unreachable, or rejected before generation
- **THEN** a scheduler Antigravity preflight failure records a failed attempt and safe diagnostic before any content write; manual regeneration and failures encountered during generation retain deterministic fallback with a safe reason, and telemetry never claims provider-generated success for fallback.

#### Scenario: Provider returns immediately before lease loss is observed

- **WHEN** an intermediary awaits provider output and the scheduler loses its lease before the subsequent SQLite write
- **THEN** the post-await or in-transaction assertion throws terminal lease loss, no returned draft/item is persisted, and no provider-success counter increments.

#### Scenario: Progress provider fails after invocation

- **WHEN** a progress provider invocation times out, returns malformed output or otherwise fails
- **THEN** the invocation increments `attempted` and `failed` exactly once with a sanitized category, does not increment provider success, writes no item, and preserves the progress telemetry equation.

#### Scenario: Older run has Kanban telemetry

- **WHEN** Settings shows a run recorded before this change
- **THEN** its summary, diary and highlight results remain visible, and progress is shown as having no result yet.

### Requirement: New local-provider UI rejects an old Core runtime

The system SHALL advertise Core API contract version at least 9 and the complete UI-required capability set, which includes at least `agents.custom.ollama-settings`, `projects.reconciliation`, `scheduler.daily.telemetry-v2`, `projects.progress-v1` and `codex.desktop-resume.multi-target-v2`. The capability `kanban.ai-sync` SHALL be neither advertised nor required. The UI SHALL require version 9 or later and every required capability before enabling or submitting provider, reconciliation, progress or resume controls. A version below 9, any missing required capability, or a stale runtime manifest MUST be classified as stale, and the UI SHALL send no provider, reconciliation or resume settings write. Health and the sole-writer manifest SHALL carry matching runtime identity, version and capabilities. Resume controls and mutations SHALL require a `verified_manifest` snapshot with exact current manifest/health parity. Vite/Tauri transport and Core pre-parser SHALL freshly compare that snapshot before forwarding, body parsing or mutation; drift SHALL return `409 runtime_target_changed` with zero mutation. General settings SHALL reject `codex_desktop_resume` and `progress_ai`; only dedicated routes may mutate them. Existing non-resume reads remain available under their existing compatibility gates.

#### Scenario: UI reaches version 7 Core

- **WHEN** health reports contract version 7 or lacks the multi-target capability
- **THEN** resume controls are disabled and no legacy or general-settings resume write is sent.

#### Scenario: Health omits an earlier required capability

- **WHEN** health reports version 9 but omits `agents.custom.ollama-settings`, `projects.reconciliation` or `scheduler.daily.telemetry-v2`
- **THEN** the UI reports stale Core, does not show the runtime as connected for these controls, and sends no provider, reconciliation or resume settings write.

#### Scenario: Runtime changes after health

- **WHEN** the manifest identity/digest changes before a dedicated mutation
- **THEN** transport or Core rejects the request before mutation.

#### Scenario: Version 9 health and manifest agree

- **WHEN** verified runtime identity, origin, contract and capability parity all hold
- **THEN** the UI enables provider, reconciliation and resume settings, and resume mutations use only the dedicated multi-target routes.

#### Scenario: Background LaunchAgent starts before Core is ready

- **WHEN** the database is missing, has an old schema, lacks the completed migration marker, or a live manifest has an incompatible contract
- **THEN** the background runner exits before creating, migrating or writing the database; only Core may initialize or upgrade it.

### Requirement: Scheduler and runtime lifecycle are fail-safe

The scheduler SHALL preserve its immutable Taipei target date, live lease clock, ownership fence, recovery rules, final transaction, and current once-per-date semantics. Before any project provider invocation, it SHALL finish the bounded reading step, then decide target-date activity once from persisted sessions and work turns, and SHALL recalculate completeness for that date after the reading step before choosing and finalising work. Eligibility when the lease is claimed SHALL use the data stored at that time. For an ordinary current-date run, active-session projects SHALL generate the project summary and date diary; no-session projects SHALL update only the project summary date marker and the deterministic date diary row, preserving existing summary markdown. A recovery run for an older date SHALL create or refresh only date-scoped diary/highlight output and MUST NOT move the rolling project summary body or `summary_date` marker backward. The project summary table SHALL expose a nullable `summary_date` marker that records the latest ordinary target date processed for that project; no-session processing MUST NOT replace `markdown_user` or `markdown_ai`. The durable scheduler status and Run now result SHALL expose a version-compatible `last_telemetry`/`telemetry` shape with project-summary, date-diary, and global-highlight outcomes separately, including provider success, deterministic fallback, failed, preserved-confirmed, and no-session/date-only counts. Missing or malformed telemetry from an older Core SHALL be represented as unavailable, not as success. Project detail SHALL expose `summary_date`; redacted backup SHALL preserve project summary rows and this marker as an additive collection.

#### Scenario: No-session project summary only advances its date

- **WHEN** project `P` has an existing user or AI project summary and no target-date session or work turn exists for `D`
- **THEN** Core preserves both summary bodies byte-for-byte, updates `project_summaries.summary_date` to `D`, does not call the summary provider, and reports the project summary as date-only/no-session work.

#### Scenario: Older-date recovery does not move the rolling summary backward

- **WHEN** project `P` has `summary_date = D2` and an eligible recovery run targets older date `D1`
- **THEN** Core may write the `project_daily_diaries(P,D1)` row and global date-scoped recovery output, but leaves `summary_date = D2` and both summary bodies unchanged.

#### Scenario: First no-session run creates a visible minimal summary

- **WHEN** project `P` has no `project_summaries` row and no target-date session or work turn exists for `D`
- **THEN** Core creates only a deterministic minimal summary/date marker saying there is no active session, without inventing development progress or provider success.

#### Scenario: Three scheduler outputs remain independently observable

- **WHEN** a scheduler run completes with a mix of active projects, no-session projects, provider fallbacks, and a global highlight
- **THEN** `/api/scheduler/daily` and the Settings UI separately show Project summary, Date diary, and Global development highlights with their own outcome counts; one output's fallback or failure does not get presented as another output's success.

#### Scenario: Additive schema patch keeps existing data readable

- **WHEN** the current Core opens a database created before `project_summaries.summary_date` existed
- **THEN** Core upgrades the schema to version `9`, adds the nullable column idempotently before using it, preserves all existing summary/diary/session rows, and the background runner refuses the database until Core has completed that migration boundary.

### Requirement: Failed AI generation has bounded durable recovery
The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics. Background scans SHALL NOT probe AI independently of eligible diary work. Any attempted required diary surface that falls back or fails while AI is configured SHALL persist a failed run with an `AI_PROVIDER_UNAVAILABLE:` error and telemetry, even when another surface succeeds. Genuine no-activity outputs SHALL NOT count as provider failure. Progress failure SHALL remain separately observable and SHALL NOT force successful diary outputs to replay.
Automatic ticks SHALL prioritize due current-day work, then process at most one oldest incomplete prior date within 30 Taipei days inclusive. A missing date with recorded activity, a marked AI failure, or a successful date with concrete missing/fallback/no-activity output despite recorded activity SHALL be eligible. Unrelated failed dates SHALL NOT replay. Selection SHALL be rechecked atomically when claiming a lease. A global three-hour backoff after the latest marked failure and any valid running lease SHALL block automatic claims across dates and restarts; malformed marked failure timestamps SHALL fail closed.
Automatic repair SHALL preserve nonempty successful AI diaries and confirmed diaries; it SHALL preserve successful highlights except when newly discovered activity replaces missing/no-activity diaries, and SHALL always preserve manual/confirmed highlights. Same-date retries SHALL skip known successful project summaries. Historical repair SHALL only generate date-scoped diaries/highlights. It SHALL NOT change rolling summaries, call a provider for progress, or group, merge or rewrite progress items; its reading step and status recalculation MAY run as in a scan. Historical eligibility SHALL exclude projects created after the target day. A subsequent tick without remaining concrete holes SHALL make no provider call. Existing lease generation, cancellation and manual-write fences SHALL remain authoritative. The system SHALL persist highlight-refresh intent before replacing missing/no-activity diaries and retain it through failed attempts and process interruption until successful refreshed highlight commit or manual confirmation. Disabled-AI fallback SHALL be terminal for automatic reconciliation until AI is re-enabled. Aggregate legacy counters SHALL NOT establish per-project summary success.

#### Scenario: Partial provider failure remains retryable
- **WHEN** project diaries succeed but the global highlight fails
- **THEN** the date is failed with distinct surface telemetry and, after three hours, only incomplete required output is generated; successful diaries remain unchanged.

#### Scenario: Late scan data repairs a previously successful no-activity date
- **WHEN** an eligible date has a no-active-session diary and persisted target-date sessions later appear
- **THEN** one bounded automatic repair generates that diary and refreshes its non-manual global highlight while preserving unrelated successful outputs and current rolling summaries.

#### Scenario: Missing older date is repaired within the bounded horizon
- **WHEN** an enabled tick finds recorded activity on a date within 30 days with no run row
- **THEN** it may claim only one oldest eligible date, obey all global guards, and write date-scoped output without moving rolling summaries backward.

#### Scenario: Confirmed content and already complete dates remain unchanged
- **WHEN** confirmation exists or all required date outputs are already complete
- **THEN** automatic repair does not invoke a provider for that protected output or overwrite it, including confirmation written during an in-flight provider call.

#### Scenario: Interrupted late-activity repair resumes the highlight
- **WHEN** a late-activity diary fails or commits before the process exits
- **THEN** durable refresh intent remains eligible and the next successful repair refreshes the global highlight.

#### Scenario: Disabled AI does not create a retry loop
- **WHEN** deterministic fallback exists and AI is disabled
- **THEN** subsequent ticks and restarts leave it unchanged, while re-enabling AI makes the fallback eligible.

#### Scenario: Equal project counts do not imply equal identities
- **WHEN** legacy telemetry has only aggregate success counts and the active project set changes
- **THEN** those counters do not suppress the newly active project's summary.

## Impacted Readers and Writers

- Writers: transcript reading step, scan service and its isolated result contract, daily scheduler, project write routes, settings, schema patches and worktree consolidation.
- Readers: project list and detail snapshots, project summary, date diary and daily-highlight prompts, scheduler telemetry, Settings UI, runtime-capability check and background runner.
- Exports keep their structure but use the new masking rules.
- Unchanged: resume features, Git tab, token analytics.

## Compatibility and Migration

- Schema 12 is additive. API contract version becomes 9, and the bundled UI requires it.
- The stored `kanban_ai_auto_add` setting and custom Kanban prompt are ignored. Legacy rows are kept.
- Two unchanged Requirements still name Kanban: calendar projections and missing-project reconciliation. Their rules apply to progress items and progress failures from this change on, and task 5.6 updates their wording in the Feature Spec.
- The token scan cache and its keys do not change. The reading step keeps its own record of which files were read.
- `kanban_cards` rows already on hidden worktree projects stay there.
- `repair-daily-summary-output-stability` modifies the same diary and Scheduler lifecycle Requirements. Whichever change archives second MUST rebase its blocks on the then-current Feature Spec, keeping the `outcome` contract, this change's activity definition and the reading step before the activity decision. Its Kanban AI telemetry scenarios are superseded by progress telemetry.

## Verification Mapping

`tasks.md` maps every Requirement to failing tests, implementation and fresh verification.

## Open Questions

None.
