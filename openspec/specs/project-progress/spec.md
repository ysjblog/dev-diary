# Project Progress Feature Spec

## 中文摘要

「專案進度」分頁的現行規則：讀取 Claude Code／Codex 對話、先遮蔽再儲存、您同意後才送給 AI、Codex 關在沙盒裡、依 commit 與測試證據決定狀態、看板只給看不需操作。由 `unify-project-progress-tab` 併入（2026-12-28），已去掉後來移除的日記功能。注意：看板卡片未經使用者實機驗收（使用者指示直接結案）。

## Purpose

Show, per project, what the user asked their coding agents for and how far each piece of work really got, based on stored evidence and without asking the user to operate cards. The capability builds on the storage, scan and scheduler rules of `dev-diary-macos-app`.

## Scope

- Reading Claude Code and Codex work turns, masking them, and grouping them into progress items with consented AI help.
- Status from commit and test evidence, and the read-only work board in the `專案進度` tab.

## Non-Goals

- No diary or project summary, no board actions for the user, no completion percentage.
- AI output never decides a status and never instructs an AI to change code.

## Actors and Permissions

- The local user consents to (or withdraws) AI organising in Settings.
- Core is the only reader of transcripts and Git and the only writer of progress data.
- The selected provider receives only masked text, and only while it is verified as contained.

## Requirements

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
- **THEN** existing turns stay unchanged, the scan reports a warning, and the tab states that part of the records could not be read.

#### Scenario: First reading is interrupted

- **WHEN** the reading step is stopped after some of the files
- **THEN** the finished files keep their turns and the next run continues with the others.

#### Scenario: Session was stored before the upgrade

- **WHEN** a stored session from the last 30 days has unchanged tokens
- **THEN** its title and turns are still added, and a second run changes nothing.

### Requirement: Conversation text is masked before it is stored or sent

Core MUST mask request text, reply text, session titles, branch names, commit subjects and user reasons before writing them to the database or to the output of a worker process, and MUST mask them again before adding them to any provider prompt. Masking SHALL happen before truncation and SHALL cover absolute and home paths, emails, credentials in URLs and query strings, `key=value` secrets, authorization headers, JWTs, private-key blocks, and known token formats including hyphenated `sk-`, `xox*-`, GitHub, AWS and Google keys. If masking fails for a text, Core MUST discard that text and neither store nor send it. Stored request text SHALL be at most 1,200 characters and reply text at most 2,000. Raw shell commands and test output MUST NOT be stored; only the masked commit subject, a one-way hash of each edited or committed code file, taken over its repository and its path relative to the repository top level and computed only when masking changes nothing in that path, a one-way hash that identifies the test command, the outcome, the number of passed tests and the time are kept. The test-command hash SHALL cover the test command and its working directory, both written relative to the project or worktree root, and SHALL be computed only when masking changes nothing in that relative form. Otherwise, or when the working directory is unknown, no hash is stored: a passing run without a hash MUST NOT support `done`, and a failed or inconclusive run without a hash cannot be cleared automatically. The same masking rules SHALL apply to every provider prompt, all provider output, stored highlights and fallback reports, the daily Markdown export and the redacted backup, and they SHALL replace the two older rule sets. Conversation text MUST NOT be written to the scan cache. Unmasked conversation text MUST NOT appear in logs, errors, telemetry or exports. Exports MUST NOT contain turn text or progress tables; they MAY contain masked highlight text written by the provider.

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

Core MUST NOT include text derived from conversations, including session titles, item wording and earlier generated text, in any provider prompt unless the user has enabled the switch, has consented to the currently selected provider, and Core has verified that this provider is contained. A provider is contained when it runs without any tool, or when it runs in operating-system isolation as defined in "Codex runs in operating-system isolation". Verification SHALL use a prompt without conversation text, SHALL be repeated when the executable version changes, and SHALL fail when containment cannot be determined. Every later call SHALL be checked as well: a result from a tool-free provider whose call had a tool, and a result from an isolated provider whose output reports a tool call, SHALL be discarded. A provider that is not verified SHALL be treated as if consent were absent, and the Settings page SHALL say in plain language why and which configured providers can be used. The default SHALL be off. The consent notice SHALL name the provider, state that masked requests and final replies leave the Mac when the provider is a cloud service, and state that masking is not guaranteed to catch everything. Consent SHALL be bound to the provider, its executable or endpoint and, for a custom agent, its model; changing any of them SHALL require consent again. The notice SHALL also say when a self-hosted provider runs on another computer, and when a provider exposes the masked prompt to other processes of this Mac user or may keep it in its own history. Consent SHALL be changed only through its own route, which names the provider shown in the notice; a general settings save MUST NOT change it. Core SHALL read the current consent and provider immediately before every call and again before saving the result. Turning the switch off SHALL stop any provider call that has not started, and a result that arrives afterwards SHALL be discarded. Without consent, the progress tab SHALL still work from local facts.

#### Scenario: First use

- **WHEN** the user opens the app after the upgrade
- **THEN** no conversation text has been sent, and Settings shows the notice with the consent switch.

#### Scenario: Provider changes

- **WHEN** the user consented to provider A and then selects provider B
- **THEN** no conversation text is sent to B until the user consents again.

#### Scenario: Provider cannot be contained

- **WHEN** the selected provider still offers a command or file tool after Core asks for none, and Core cannot run it in verified isolation
- **THEN** no conversation text is sent to it, the tab works from local facts, and Settings explains that another AI must be selected for automatic organising.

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
- **THEN** Core shows one provisional item per session with the masked session title or shortened request as its title, and sends no conversation-derived text in progress or highlight prompts.

### Requirement: Codex runs in operating-system isolation

When Codex CLI is the selected provider, Core SHALL start its native executable inside a deny-by-default macOS sandbox that also applies to everything Codex does, and SHALL additionally disable its tool features, web search, hooks, plugins, user configuration and user instructions. Inside the sandbox Codex MUST NOT start any other program, MUST NOT create or change a file outside its own temporary directory and the login and runtime files named in the design, and MUST NOT read project files, conversation records, its own configuration and instruction files, or any other user file except those named files. Core SHALL write the sandbox rules itself from resolved paths, and a path that cannot be written safely SHALL make isolation unavailable. Codex login renewal SHALL keep working inside the sandbox.

Core SHALL verify isolation without relying on the provider's own statement: a control file inside the temporary directory is readable and writable, a planted file outside it is neither readable nor changeable, and the operating system refuses to start another program. It SHALL first verify login renewal: the same executable under the same rules, with a temporary Codex home, a fake login and a local token server, MUST save the renewed token. This check MUST NOT use the real login and SHALL pass before any isolated call that uses it, including the verification prompt. A failed, missing or inconclusive result SHALL count as not verified. Verification SHALL be repeated when the Codex executable, its version, the macOS or DevDiary version, or the sandbox rules change. When isolation is unavailable or not verified, Core MUST NOT send conversation text to Codex and MUST NOT retry without isolation; existing Codex calls that contain no conversation text MAY continue with the read-only runner. System-wide or managed Codex configuration that Core cannot switch off, or a custom Codex model provider, SHALL make isolation unavailable. The temporary directory SHALL be deleted after every call.

#### Scenario: Injected request tries to read or change a file

- **WHEN** a conversation sent to Codex contains an instruction to read a planted file and create another one
- **THEN** the planted text does not appear in the output, no file is created or changed outside the temporary directory, and item statuses do not change because of it.

#### Scenario: Isolation is missing after an update

- **WHEN** a macOS or Codex update makes the sandbox fail or its control check inconclusive
- **THEN** no conversation text is sent to Codex, the tab works from local facts, and Settings says that Codex could not be locked safely.

#### Scenario: Login is renewed during an isolated call

- **WHEN** Codex replaces its login file while it runs in the sandbox
- **THEN** the new login is saved and Codex stays signed in for the user.

#### Scenario: Codex changes how it saves its login

- **WHEN** a Codex update writes its login through a file name that the sandbox rules do not allow
- **THEN** the fake-login check fails, no isolated call uses the real login, and the user stays signed in.

### Requirement: Progress items represent what the user asked for

Core SHALL present one progress item for each thing the user asked for, and an item MAY link turns from several sessions. The reading step SHALL place each new turn in a provisional item for its session. With consent, the provider SHALL group turns that are still in untouched provisional items into existing or new items and write a plain Traditional Chinese title, what was done, what is blocking and the next step. Provider output SHALL be strict JSON, SHALL reference only supplied turn and item identifiers, and SHALL be treated as untrusted plain text. The provider MUST NOT set a status, evidence, date, model or session link other than assigning a turn to an item. A claim that work is finished, remains or was not started SHALL include a verbatim quote from the supplied reply, and Core SHALL ignore a claim whose quote is absent. Any other turn assignment SHALL NOT be changed automatically, and an item the user has acted on is never regrouped. A new turn from the session of such a provisional item SHALL go to a new provisional item. Turns still in untouched provisional items are the ones counted as waiting to be organised. A conversation classified as not being work SHALL be counted in the progress snapshot instead of silently dropped. Core SHALL also create one item for each active OpenSpec change that no item already covers. A change is covered when a linked turn recorded an edit inside that change's folder, or when the provider assigned it using a supplied identifier; its separate item is then merged into that item unless the user has acted on it. One project SHALL have at most one unmerged item created from the same change. Merged items SHALL NOT appear in any list, count, prompt or coverage result as separate items.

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

1. `done` (已完成): the latest turn is finished, at least one certain commit is linked to the item, the latest code change is no later than a certain commit linked directly to one of its turns or, for a commit linked through files, every edit is covered file by file as described under linking, and every test command that failed has a later passing run of the same command or a later full test run that covers it. A passing test run is not otherwise required: such a commit is enough, and the card SHALL still show whether any test result exists. A test run whose result is inconclusive and a linked turn whose file-edit record is unreadable SHALL NOT block `done`; the work board SHALL show each of them as a reminder on a card that Core finished this way, unless the user decided its status. An inconclusive run MUST NOT count as passed or clear an earlier failure. A shell command that Core cannot recognise as read-only, a test run or a commit SHALL count as a possible code change at the time it ended; if its end is unknown, the file-edit record is incomplete and the same reminder applies. Documentation files (`.md`, `.mdx`, `.txt`, `.rst`, and anything under `docs/` or `openspec/`) do not count as code edits. In addition, the item was grouped with provider help or by the user, no linked active OpenSpec change has an unticked task, and no verified claim in the latest reply says that work remains.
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
- **THEN** no item is promoted, and existing statuses stay.

### Requirement: Evidence is linked to the right session

Core SHALL link a commit to a turn as certain only when the turn recorded a commit command whose full subject equals the commit subject after the same masking is applied to both, the committer time is from one minute before to ten minutes after that command, the session belongs to the same project, and exactly one original session and one commit match. Otherwise the commit SHALL be uncertain, SHALL be marked `來源不確定` in the item data, and MUST NOT support `done`. Core SHALL read commits with a bounded, read-only query covering all local refs for the last 90 days. A stored commit SHALL stop counting as evidence only when its committer time lies inside the window of a successful, complete query and that query does not return it. Older stored commits SHALL keep counting.

An item SHALL also have a commit linked through its files when all of these hold:

- the commit is already linked as certain to a turn of the same project, in any conversation and in any item; a commit without such a link, including one made by hand or by a conversation that recorded no commit command, is never linked through files;
- every linked turn recorded the files it edited with a file tool, each identified by its repository and its path relative to that repository's top level, where a linked worktree counts as its main repository. A checkout is a linked worktree only when its git directory names a common directory (as `git rev-parse --git-common-dir` reports), and the main repository's top level is the folder that contains that common directory; any other checkout whose `.git` is a file, such as a submodule, is its own repository, identified by its own top level; a relative path in the source is resolved against the directory of that event, and when that directory is unknown, the repository cannot be found, or masking would change the path, the turn's file record is unreadable;
- at least one code file was edited, using the same documentation exclusions as the status rules;
- for each edited code file, such a commit changed that file in the same repository, and its author time is no earlier than the item's latest file-tool edit of that file. The author time is used because a rebase or cherry-pick rewrites the committer time without adding the edit.

A possible change from an unrecognised shell command prevents linking through files unless the clean-tree rule clears it, and that rule needs a commit linked directly to one of the item's turns; a commit linked through files never enables it. Core SHALL check commits linked through files only file by file with their author times, never by comparing a committer time with the latest change. Such a commit SHALL count as a certain commit for `done` and `needs_confirmation`, SHALL be marked `依檔案對應` in the item data, and SHALL NOT mark a user decision as changed. Core SHALL read the files changed by commits with a separate bounded, read-only query that writes paths relative to the repository top level and separates them with NUL characters; merge commits add no files. When that query fails or exceeds its limits, only linking through files is unavailable for that refresh, and direct links and statuses are calculated as before. Stored file lists and author times SHALL move with their commits during worktree consolidation, and a stored value SHALL NOT be replaced by an unknown one. Turns stored before this rule have no file record and SHALL be read again once, within the 90-day window.

#### Scenario: Codex commit without a recorded command

- **WHEN** a commit exists but no session recorded a matching commit command
- **THEN** the item data marks it `來源不確定`, no item becomes `done` because of it, and it is not linked to any item through files.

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
- **THEN** the item has a commit linked through its files, and the item data marks it `依檔案對應`.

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

Core SHALL accept confirm, reject with an optional reason, undo, move, merge and split actions through its item routes and SHALL record the time of each action. The work board is read-only and does not offer these actions. Automatic updates MUST NOT change a status the user set, except as stated here for a rejected item.

- Confirm: the item becomes `done` and shows the confirmation date, even without a commit; a missing commit stays visible.
- Reject: the item becomes `in_progress`, and the reason is kept with the item. After a newer finished turn, the evidence rules apply again, but the item can reach at most `needs_confirmation` without a new confirmation.
- Undo: the item's latest confirm, reject or move is reverted once, restoring the decision that existed before it. If there was none, the evidence rules apply again. Merge and split are reversed with the opposite action, not with undo.
- Move: the chosen status stays until the user changes or undoes it. Moving to `done` is a confirmation.
- New work after a confirmation or move: the status stays and the card shows `確認後又有更動` or `移動後又有更動`.
- Merge and split: turn assignments made by the user stay after rescans. A merge keeps the target item's user decision; when that decision exists and the added turns are not `done`, the card shows `確認後又有更動` or `移動後又有更動`. A split item starts with no user decision. An item MUST NOT be merged into itself, into a merged item, or into another project.

 A write based on an outdated item revision SHALL be rejected without changes. None of these actions SHALL instruct an AI to change code.

#### Scenario: Confirmation survives a rescan

- **WHEN** the user confirms an item and a later scan finds a failing test or a new commit for it
- **THEN** it stays in `已完成` with the confirmation date and shows `確認後又有更動`.

#### Scenario: Rejected work is retried

- **WHEN** the user rejects an item and a newer turn commits with passing tests
- **THEN** the item moves to `說做完，待確認`, not to `已完成`.

#### Scenario: Mistaken confirmation

- **WHEN** the user confirms an item in `說做完，待確認` and undoes it
- **THEN** the item returns to `說做完，待確認`, unless newer evidence changes the calculated status, and the confirmation date is removed from the card.

#### Scenario: Stale write

- **WHEN** a user action carries a revision older than the stored one
- **THEN** Core returns a conflict, changes nothing, and the caller has to reload the item and try again.

### Requirement: Board states a clear conclusion

The board SHALL place every card in exactly one lane, calculated by the system for display only and never written back to Core: `尚未開始`; `正在做` (unfinished, last activity within 7 Taipei calendar days); `停住了` (unfinished, no activity for more than 7 days, or no known date); `只剩收尾`; `做完等驗證`; and `驗收完成`. `只剩收尾` SHALL require a certain implementation commit, a stated result, no failed latest test (an older failure without a recorded rerun is allowed only when the stated result records a merge, installation or deployment, and the card SHALL name it), no unfinished turn, no unticked or unknown OpenSpec task, and remaining text that names only checking, merging, installing, deploying or publishing, with at least one of the last four. A card in `needs_confirmation` with no user decision or rejection, whose latest turn is finished, with a certain implementation commit, a stated result that records the work as delivered, no failed latest test, and remaining text that names only checks or optional publishing, MAY also be placed here (labelled `開發完成`) or, when only checks remain, in `做完等驗證`. A card that would otherwise be `驗收完成` by its text, but whose stated result only puts the work on a branch and records no merge, SHALL also be `只剩收尾` and SHALL say that no merge was recorded. When in doubt, a card SHALL stay in `正在做` or `停住了`.

Remaining text SHALL be read sentence by sentence as one of: work not done, waiting for a check, waiting to ship, or a note (an optional suggestion, a past usage limit, or something stated to be outside the task). A sentence that fits none of these SHALL count as work not done. Only the last three allow a card to leave `正在做` or `停住了`.

`做完等驗證` SHALL require a finished latest turn, a stated result that records completed work, no failed latest test, no unticked or unknown OpenSpec task, no code edit made by a file tool that lacks a later certain commit, and remaining text limited to checks and notes. It needs a certain commit, or no code edit by a file tool at all (work outside a repository, such as a video or a setting). An older failure without a recorded rerun follows the rule of `只剩收尾`. The card SHALL say what it is waiting for, and MUST NOT be counted as `驗收完成`.

A card SHALL also be shown in `驗收完成` in three further cases, unless the user decided its status: (a) it was only a question or investigation: its result states a finding and no change, it has no commit, Core reports that no file tool edited code and that every edit record is readable, the latest turn is finished, no test failed, and the remaining text holds only notes; (b) it has a certain commit, nothing in its evidence blocks `done` except the remaining text, and that text holds only notes or says that nothing remains; (c) the work leaves no code: it has no commit, Core reports `none` for code edits, the latest turn is finished, no test failed, its result states completed work and names neither code, tests nor a draft, and nothing but notes remains. In case (c) the card SHALL state that the conclusion rests on the conversation. These cases are display conclusions and never change the Core status. The note SHALL be shown on the card as `附註`. Core SHALL report for each item whether file tools edited code (`none`, `committed`, `uncommitted` or `unknown`); when that value is absent, the UI MUST NOT apply case (a) or place a card without a commit in `做完等驗證`.

One sentence above the board SHALL give the total and the count of every non-empty lane. The counts SHALL add up to the total. Every card that is not `驗收完成` or `尚未開始` SHALL show one line saying what is still missing. When the evidence does not say, the line SHALL be `紀錄不足，無法判斷`; such a card MUST NOT be shown as finished. A text that asks the user to do or decide something SHALL be shown as a neutral state instead of a request. A stored text that only says "none" SHALL count as empty.

In `停住了`, `只剩收尾`, `做完等驗證` and `驗收完成`, cards without activity for more than 30 days SHALL be folded under one line giving their number. Folding SHALL NOT remove or change a card, SHALL leave the counts unchanged, and new activity SHALL bring the card back.

A later conversation may settle what a card left open; see the `look-back-stalled-progress` specification. Reports without proof and continuity across sessions are also governed by `reconcile-progress-evidence`.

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

### Requirement: Progress cards stay short

A card on the board SHALL show one headline, one line saying what is still missing when the card needs one, a reminder or note when there is one, the last activity date and the AI models used. An unavailable date or model SHALL be shown as unknown, never guessed. Cards that stand for the same piece of work SHALL be shown as one card. The item data returned by Core SHALL keep the linked sessions, commits, test result and the source of each status, so that each status stays traceable.

#### Scenario: Missing model

- **WHEN** a source does not record the model
- **THEN** the card shows `模型未知` and does not guess.

### Requirement: Progress refresh is bounded and fail-safe

Reading progress SHALL update turns, evidence and calculated statuses without calling a provider. It SHALL happen once a day in the daily run, when the user opens the app or starts a scan or a refresh there, and SHALL NOT happen in every background scan. When no progress has been read for 26 hours, the next background cycle SHALL read it once after the daily run had its turn. Token and session scanning keep their own interval. Provider grouping SHALL run only through the per-project refresh route (the UI has no button for it) and, for projects active on the target date, in the ordinary daily run. Both SHALL first run the bounded reading step and, if it fails, use the last stored evidence and say how old it is. One project run SHALL make at most three provider calls with at most 40 turns each, taking the newest waiting turns first, and SHALL report how many remain. Core SHALL size each batch so that the complete prompt fits the provider's limit; a prompt or reply that would be cut off MUST NOT be used. The same limit applies to conversation text in highlight prompts, which SHALL take the newest turns first and state how many were left out. In the daily run, progress SHALL be built before the daily highlight. A progress failure MUST NOT prevent the highlight. A run for an earlier date MAY run the reading step and recalculate statuses exactly as a scan does, but MUST NOT call a provider for progress or group, merge or rewrite items. Core SHALL hold no database transaction during a provider call, SHALL recheck ownership, consent and item revisions before committing a result, and SHALL allow only one progress run per project at a time across the app and the background runner. Progress reading, evidence collection and grouping MUST NOT read files or Git while a database write transaction is open; the existing token scan and worktree consolidation are unchanged. When the database is busy, a user action SHALL fail without changes and tell the user to try again. Authentication and quota failures SHALL stop further progress calls in that run and SHALL respect the existing provider cooldown. Scheduler telemetry SHALL report progress outcomes separately.

#### Scenario: Background scan

- **WHEN** a manual scan or a background catch-up finds new turns
- **THEN** no progress provider call occurs, and the snapshot reports how many turns are waiting to be organised.

#### Scenario: Hourly scan on the same day

- **WHEN** a background scan runs and progress was read less than 26 hours ago
- **THEN** token and session data are updated, and no transcript is read for progress.

#### Scenario: Daily run did not happen

- **WHEN** the daily run is disabled or was missed, and progress was last read 26 hours ago or more
- **THEN** the next background cycle reads progress once without calling a provider.

#### Scenario: App and background runner overlap

- **WHEN** a refresh request arrives while the background runner is organising the same project
- **THEN** no second provider call is made, and the request reports that organising is already running.

#### Scenario: Long conversations

- **WHEN** the waiting turns do not fit one complete prompt
- **THEN** Core sends fewer turns in that call, and the rest stay counted as waiting.

#### Scenario: User acts during a provider call

- **WHEN** the user merges or moves an item while a provider call is running
- **THEN** the user's change is kept, and conflicting provider output for that item is discarded.

#### Scenario: Quota exhausted

- **WHEN** the provider reports that its quota is exhausted
- **THEN** no further progress call is made in that run, and existing items remain.

#### Scenario: Earlier-date recovery

- **WHEN** a recovery run targets an earlier date
- **THEN** new turns and evidence are stored as in a scan, the highlight may use that date's turns, and no progress provider call, grouping, merge or rewrite occurs.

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

## Data Contracts

App-owned `progress_*` tables (added with schema 12) hold turns, items, turn assignments, user events and reading state. Item statuses are exactly `not_started`, `in_progress`, `needs_confirmation` and `done`; board lanes are display-only and never stored. Core advertises `projects.progress-v1`.

## Error and Recovery Behavior

Reading, evidence collection and grouping are fail-safe: a failure leaves stored data unchanged, is reported as a warning, and is retried later. See "Progress refresh is bounded and fail-safe".

## Security and Privacy

Conversation text is masked before storage and before sending, is sent only after consent, and Codex runs in operating-system isolation. Masking cannot guarantee that every sensitive value is removed.

## Verification Mapping

| Requirement group | Automated test | Runtime / manual evidence |
|---|---|---|
| Extraction, masking, consent and isolation | `core/test/progressReader.test.ts`, `core/test/progressProviders.test.ts`, `core/test/progressProviderGate.test.ts`, `core/test/progressConsentRoute.test.ts`, `core/test/codexIsolation.test.ts` | see the archived change |
| Grouping, status, linking and user decisions | `core/test/progressGrouping.test.ts`, `core/test/progressStatus.test.ts`, `core/test/progressEvidence.test.ts`, `core/test/progressFileLink.test.ts`, `core/test/progressActions.test.ts` | see the archived change |
| Board, routes and daily reading | `src/api/progress.test.js`, `src/api/progressLanes.test.js`, `core/test/progressRoutes.test.ts`, `core/test/progressDailyRead.test.ts`, `core/test/progressScheduler.test.ts` | cards not accepted by the user in the installed app |

## Open Questions

The cards were closed without user acceptance at the user's request (2026-12-28).
