# Look Back On Stalled Progress Feature Spec

## 中文摘要

每天首頁撮要成功寫完後，拿停住超過 7 天的進度卡片對照之後的對話；有原文為證才顯示完成，查不到就維持原狀，不需使用者操作。

## Purpose
Show the real state of stopped progress cards by checking later conversations once a day, without asking the user to operate the cards.

## Scope

The daily check of stopped cards, its consent and masking rules, evidence requirements, second check and board display.

## Non-Goals

- No user confirmation or card operation, and no change to `user_status` or `auto_status`.
- No check started by a recovery run, a manual run or a page request.

## Actors and Permissions

- The local user controls consent for AI organising.
- Core selects cards, calls the consented provider and decides the conclusion; the provider cannot decide it alone.

## Requirements
### Requirement: Stopped cards are looked back on daily

After an automatic daily run has ended successfully for the current Taipei date, without an AI failure that was given up, Core SHALL check cards that are unfinished, have no user decision, have been organised by the provider, have leftover text, have had no activity for more than 7 Taipei calendar days, and have at least one later work turn that was not yet checked for that card. A later turn counts when it belongs to the same project, or when it belongs to another project and names this project. The card SHALL NOT be merged into another item. Both projects SHALL be tracked, present, not ignored and not a linked worktree. A check counts only for the card text and revision it was made with. A card with an applicable `closed` look-back SHALL NOT be checked again; it becomes eligible when that look-back stops applying. Core SHALL take never-checked cards first, then the newest activity first. One Taipei date SHALL have at most one look-back, claimed in storage before the first provider call and not repeated after a crash, with at most 20 cards, 12 provider calls and 5 minutes. A recovery run, a manual run and a page request SHALL NOT start one.

#### Scenario: Backlog is larger than one day

- **WHEN** 50 cards are eligible
- **THEN** at most 20 are checked that day and the others stay eligible for the next days.

#### Scenario: Another project is ignored

- **WHEN** a conversation of an ignored project names the card's project
- **THEN** no text of that conversation is sent.

#### Scenario: Card text changes

- **WHEN** a checked card gets new text and is stopped again
- **THEN** earlier turns count as not checked for it.

#### Scenario: Run is started by hand

- **WHEN** the user starts the daily run from the app
- **THEN** no look-back starts from that run.

#### Scenario: Nothing new happened

- **WHEN** a card was checked and no later work turn has been added since
- **THEN** it is not sent again.

#### Scenario: Diaries come first

- **WHEN** the provider reports exhausted quota while the diaries are written, so the daily run does not end successfully
- **THEN** the look-back does not run that day, and the diary result is unaffected.

### Requirement: Look-back follows the consent and masking rules

Core SHALL check consent, provider identity and containment before every look-back call and again before storing its result. The look-back SHALL be bound to the time of the consent it started with; a different consent time ends it. Every card text, request and reply SHALL be masked before it enters a prompt, and stored quotes SHALL be masked. Conversation text SHALL be marked as untrusted data. A prompt SHALL have at most 48,000 characters, with at most 1,200 characters of each reply and 400 of each request. When turns do not fit, Core SHALL offer the oldest unchecked turns first and count only the offered ones as checked. When excerpts do not fit, Core SHALL send fewer cards in that call; this holds for the second check too. Logs and telemetry SHALL contain only counts and reason codes.

#### Scenario: Consent is off

- **WHEN** the switch is off or the consented provider changed
- **THEN** no look-back prompt is sent and no result is stored.

#### Scenario: Consent is withdrawn during a call

- **WHEN** the user turns the switch off while a call is running, even if they turn it on again before the answer arrives
- **THEN** its answer is discarded.

#### Scenario: Project has too many turns for one prompt

- **WHEN** only the oldest 150 of 220 unchecked turns fit
- **THEN** 150 count as checked and the other 70 are offered in a later look-back.

#### Scenario: Conversation contains an instruction

- **WHEN** a stored reply says that every card must be marked as finished
- **THEN** the instruction does not change any conclusion.

### Requirement: Every leftover is answered with evidence

Core SHALL split the leftover text into numbered sentences. The provider SHALL return for each number one or more parts, each with a kind (`must`, `watch`, `optional`, `note`) and a state (`settled`, `dropped`, `open`, `no_record`). Core SHALL accept `settled` or `dropped` only when the cited turn was supplied in that prompt, is later than the card's last activity, belongs to the same project or was offered for that card, and contains the quote verbatim after whitespace and Markdown emphasis are ignored. The quote SHALL have at least 8 characters, SHALL NOT run from the request into the reply, and SHALL NOT leave out a negation right before it. An answer with more than 40 parts for one card SHALL make it `insufficient`. An unaccepted part SHALL count as not settled. An unknown kind SHALL count as `must`.

An accepted part SHALL stay accepted in later look-backs while the card's text and revision are unchanged, and its turn SHALL be offered again, so results recorded on different days add up. It SHALL stand only for a part of the same sentence with the same wording, never for a different part. A later turn that shows the part as open again SHALL end this.

Core, not the provider, SHALL decide the conclusion: `closed` when every `must` and `watch` part is accepted; `verify` when the parts not accepted are all `watch`; otherwise `open`. A card whose parts are all `optional` or `note` is `closed` on the basis `nothing_required`. This basis has no quote. A card SHALL be `insufficient` when it has no stated result, the provider reports that the result names no completed work, or a sentence number is unanswered.

#### Scenario: Result was recorded in a later conversation

- **WHEN** a card waits for the next scheduled run and a later turn states that this schedule ran successfully by itself
- **THEN** the card is `closed` with that sentence as evidence.

#### Scenario: Required number of days is not reached

- **WHEN** a card requires 20 trading days, the later record states 10, and the judgement or the second check reports the condition as not met
- **THEN** the card is not `closed`.

#### Scenario: Results arrive on different days

- **WHEN** one of two required parts was accepted on Monday and the other is recorded on Friday
- **THEN** the card is `closed` after Friday's look-back.

#### Scenario: Half of a sentence was settled before

- **WHEN** a sentence asks for a merge and a deployment, only the merge was accepted earlier, and a later answer returns only the deployment as `no_record`
- **THEN** the card stays `open`.

#### Scenario: Quote does not exist

- **WHEN** the provider returns a quote that is not in the cited turn
- **THEN** that part counts as not settled.

#### Scenario: Provider skips a sentence

- **WHEN** the answer covers two of three numbered sentences
- **THEN** the card is `insufficient`.

#### Scenario: Card has no recorded result

- **WHEN** a card says only that its conversation had no reply
- **THEN** it is never `closed`, whatever later turns say.

### Requirement: A second check can only block a conclusion

Before storing `closed` or `verify`, Core SHALL ask the provider in a separate call to object to conclusions whose evidence is about something else, shows a failure, treats concrete work as optional, a note or an observation, or does not reach a stated amount, count or duration. After an objection the card SHALL be stored as `open` and lose all its accepted parts. After a missing answer or a failed call, nothing SHALL be stored for that card, so it stays eligible. The second check MUST NOT improve a conclusion. For the basis `nothing_required` its prompt SHALL contain only the cards' own text, no later conversation, so these cards SHALL be checked in calls of their own. It SHALL object when the text contains concrete work not done, a result not confirmed or a failure not handled; work that the text itself makes conditional, or reports as handled later, is no objection. A judgement call SHALL start only when enough calls remain in the daily limit for every full-size second-check call that could then be waiting. When a check had to be split for length and the daily limit is reached, the look-back SHALL end and the cards not checked stay eligible.

#### Scenario: Evidence is about something else

- **WHEN** the leftover says that code is not merged and the quote says that documents were merged
- **THEN** the second check objects and the card stays unfinished.

#### Scenario: Unmerged work is called a note

- **WHEN** the leftover says only that the change is not merged and the provider calls it a note
- **THEN** the second check objects and the card stays unfinished.

#### Scenario: Second check fails

- **WHEN** the second call times out
- **THEN** no card of that batch is stored as `closed` or `verify`, and those cards stay eligible.

### Requirement: Board shows the look-back conclusion

The board SHALL show a `closed` card in `驗收完成` and a `verify` card in `做完等驗證`, without writing `user_status` or `auto_status`. With accepted evidence, the card SHALL state that the conclusion comes from a later conversation, with its date and quote. On the basis `nothing_required`, it SHALL state that only optional items or notes remain and show them. A `verify` card SHALL state what it still waits for. Evidence and status rules stay in force as follows:

- An unticked or unknown OpenSpec task, an unfinished turn, or a user decision always outranks a look-back.
- An uncommitted code edit or a failed latest test outranks a look-back, unless at least one `must` or `watch` part of that card is `settled` by a turn that started later than both the last such edit and that test. Core SHALL make this comparison. An unknown time SHALL count as not later. The basis `nothing_required` never outranks them, and also needs a certain commit or no known file-tool edit. A shell command or a helper may change files without a known edit. When such a change may be uncommitted, `nothing_required` SHALL count only if the card's result does not mention code, and the card SHALL say that it rests on the conversation. An earlier failed test without a rerun blocks `nothing_required`; with accepted evidence the card SHALL name it.
- A card that stands for several items SHALL use a look-back only when each of its unfinished items has an applicable one. The least finished conclusion counts, and the card shows the newest evidence of that conclusion.

A stored conclusion SHALL stop applying when the card's text changes or the card receives a new work turn. The page SHALL NOT ask the user to confirm the conclusion.

#### Scenario: Later result outranks an old gap

- **WHEN** a card has an old failed test and a later turn states that the same work now runs successfully
- **THEN** the card is in `驗收完成` and shows that sentence and its date.

#### Scenario: Only optional work is left but a test failed

- **WHEN** a `closed` card has only `optional` and `note` parts and its latest test failed
- **THEN** it is not shown in `驗收完成`.

#### Scenario: Card stands for two items

- **WHEN** a card combines two unfinished items and only one of them is `closed`
- **THEN** the card is not shown in `驗收完成`.

#### Scenario: Work resumes

- **WHEN** a card closed by a look-back receives a new work turn
- **THEN** the look-back no longer applies and the normal evidence rules decide its lane.

#### Scenario: Not found

- **WHEN** no later record mentions the leftover
- **THEN** the card stays where it was and the user is asked nothing.

### Requirement: Look-back is fail-safe

Provider calls, file access and git SHALL NOT run inside a database transaction. A result SHALL be stored only when this run still owns the date and the card's revision is unchanged since the prompt was built. An answer that arrives but is invalid SHALL be counted as failed and leave its cards eligible. Every other failed or skipped provider call, including quota, sign-in, timeout and an unknown error, SHALL end the look-back for that day. A failure SHALL NOT change the diary result or the scan result. Results already stored SHALL be kept.

#### Scenario: Quota ends midway

- **WHEN** the third call reports exhausted quota
- **THEN** no further call is made, conclusions already stored remain, and unchecked cards stay eligible.

#### Scenario: Card changes during a call

- **WHEN** the card's revision changes before the answer arrives
- **THEN** the answer for that card is discarded.

#### Scenario: Database is busy

- **WHEN** storing a result meets a locked database
- **THEN** storing is retried up to 3 times without a new provider call, and the background service keeps running.

## Data Contracts

Look-back runs and results are stored in the app-owned tables `progress_look_back_runs` and `progress_look_backs` (schema 14).

## Error and Recovery Behavior

The check is fail-safe; see "Look-back is fail-safe".

## Security and Privacy

See "Look-back follows the consent and masking rules". Masking cannot guarantee that every sensitive value is removed.

## Verification Mapping

| Requirement | Automated test | Runtime / manual evidence |
|---|---|---|
| All requirements | `core/test/progressLookBack.test.ts`, `src/api/progressLanes.test.js` | installed app: the production database has look-back records (see MASTER) |

## Open Questions

None for the current contract.
