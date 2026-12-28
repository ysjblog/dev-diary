---
openspec_level: o3
template_version: owner-workflow/v1
change: look-back-stalled-progress
reasons: credentials_secrets
---
# Technical Design: look-back-stalled-progress

## 中文摘要

一天一次，分三步：先用目錄找出可能有結果的對話，再逐句判斷，最後另開一次 AI 挑毛病。AI 只提供引文，結論由程式決定。結果存在新的資料表，不改動卡片原本的狀態。

## Context

- `refreshProjectProgress()` in `core/src/services/progressGrouping.ts` already shows the pattern: lease, consent, provider call outside a transaction, validation, `.immediate()` store.
- `runProgressPrompt()` in `core/src/services/progressProviders.ts` enforces consent, masking and containment. It takes its model from the selected agent.
- The database schema is version 13. The board lanes are calculated in `src/api/projectBrief.js`.

## Goals / Non-Goals

- Goals: close stopped cards whose result is already recorded elsewhere; keep provider use bounded; never close a card with required work without a quote.
- Non-goals: new user controls, status changes in Core, reading files outside stored turns.

## Runtime Path and Data Flow

1. `core/src/services/dailyScheduler.ts`: the highlight and the end of the run are stored in one transaction, which also ends the run's lease. After that transaction, a run with `automatic` true, `recovery` false, status `success` and no `ai_gave_up` for the current date calls NEW `runProgressLookBack()` in NEW `core/src/services/progressLookBack.ts`. It claims the date in NEW table `progress_look_back_runs` and does not use the scheduler lease or its abort signal, which stop with the run. It has its own 5-minute abort signal, also ended by shutdown. Its errors are caught and never change the returned daily result.
2. Find: per project, one line per later turn (date, shortened request, first and first result-like line) with the cards' leftovers → up to 8 turn ids per card. Core adds up to 6 turns by word overlap, weighted by rarity.
3. Judge: up to 5 cards of one project share one de-duplicated set of turns. For a reply over 1,100 characters, Core sends its first lines and the lines closest to the leftovers.
4. Check: `closed` and `verify` conclusions, up to 8 per call, with the text around each quote. `nothing_required` cards go in separate calls with their own text only. A check runs when 8 cards of its type wait or the run ends; `open` and `insufficient` are stored at once.
5. Store in NEW table `progress_look_backs`: `item_id` primary key with cascade delete, `item_revision`, `text_hash`, `checked_through`, `outcome`, `parts_json`, `checked_at`.
6. `buildProgressSnapshot()` adds NEW field `look_back` (`outcome`, `basis`, `evidence_at`, `quote`, `remaining`, `overrides_gaps`; `remaining` is the masked text of the parts not accepted), or null when it no longer applies. `projectBrief()` places the card.

## Contract Inventory

| Contract | Writer | Readers |
|---|---|---|
| NEW table `progress_look_back_runs` (`date` primary key, `owner`, `started_at`, `ended_at`, `reason`, `counts_json`) | `runProgressLookBack()` | the date claim |
| NEW table `progress_look_backs` | `runProgressLookBack()` | `buildProgressSnapshot()`, card selection |
| NEW snapshot field `look_back` | `buildProgressSnapshot()` | `src/api/projectBrief.js`, the card |
| NEW optional model argument of `runProgressPrompt()` | look-back | provider call |
| NEW `counts_json` | look-back | diagnosis only; the daily run's telemetry is already stored by then |

Core sets `overrides_gaps` by comparing the evidence turn's start with the last known file-tool edit and the latest failed test; `buildProgressSnapshot()` already loads both times. An unknown time gives false. `projectBrief()` combines items of one change or title into one card, so it applies the rule for several items there.

`outcome` is `closed`, `verify`, `open` or `insufficient`.

## Decisions

- **Provider quotes, code concludes.** Rejected: one verdict per card from the provider; it missed 9 of 16 finished cards in the first trial because optional and observation text counted as unfinished.
- **Separate second call.** Core can prove that a quote exists, not that it is relevant or that it reaches a stated amount; both provider calls must agree on that. The check blocked the one unsupported closure in both of two runs.
- **Cards with nothing required may close without a quote.** Rejected: a quote for every closure. Optional items seldom get a later record, and 6 of the 21 trial closures were of this kind. Such a card must pass the second check on its own text and have no hard gap.
- **Look-back is stored apart from the status.** It can be dropped without repair, and `auto_status` keeps one meaning.
- **After the diaries.** The look-back can wait a day; a diary cannot.
- **Smaller model for Claude Code.** The trial judged with the `sonnet` alias; `runProgressPrompt()` gets a NEW optional model argument, used only for the built-in Claude Code agent. Other providers keep their configured model. The find step was tried only with a larger model, so the replay must use `sonnet` for all steps.

## Security and Privacy

- Source: stored replies may contain instructions or secrets. Sinks: provider prompt, database, board.
- Controls: masking before the prompt and before storage, no tools for the provider, strict JSON shape, ids limited to those supplied, verbatim quotes, conclusions limited to one display field.
- Residual risk: a reply that falsely states success can close a card. The card shows the quote and date, so the basis stays visible.
- Mandatory lenses: secrets and privacy, prompt injection, data integrity.

## Execution Order and Failure Recovery

- Order: claim the date → select → consent → call → validate → `.immediate()` transaction that rechecks ownership, consent and revision → store. `checked_through` moves only when a result is stored, and only to the last turn listed in the find step. It is ignored when `item_revision` or `text_hash` no longer match.
- `claudeRun()` reports an exhausted quota as a general failure or as `tool_call`, so Core cannot tell it apart. The look-back therefore stops at the first failed or skipped call of any kind except an invalid answer.
- `runProgressPrompt()` compares only the provider fingerprint, so switching off and on during a call would pass. The look-back also compares `consented_at`, which every new consent replaces.
- `SQLITE_BUSY` on storing: 3 retries, answer kept in memory.
- Cross-project turns are offered only when they name the project; they stay on the same machine and go to the same consented provider.

## Migration and Rollback

- Schema 14 adds two tables. Schema 13 on `main` corrects token counters; 14 leaves them alone. The app takes no automatic backup before an upgrade, so rollback must not need one: stop the app and its background service, drop the two tables, set `schema_version` to 13, start the earlier app. A test runs this on a copy.
- About 7 or more daily runs are needed to work through the present backlog.

## Risks / Trade-offs

- Results that exist only in generated files are not found; such cards stay as they are.
- Word overlap and the find step can miss a turn. A miss leaves a card open and never closes one.

- If the user already completed the daily run by hand, the automatic run is skipped and that date has no look-back.
- A card whose call always times out can end each day's look-back early. `reason` records it.

## Open Questions

None.
