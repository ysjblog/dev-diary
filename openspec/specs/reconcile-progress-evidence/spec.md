# reconcile-progress-evidence Specification

## Purpose
Keep the project progress view honest: separate verified completion from unverified completion reports, and keep one card per piece of work across sessions.
## Requirements
### Requirement: Completion evidence
The system SHALL keep verified done and manual decisions separate from unverified reports. A finished claim must reference the latest turn and quote its reply. A grouped automatic pending card with that report, no recorded blocker, outstanding task, remaining or not-started claim, or unresolved failed test SHALL be labelled 回報完成，待核實 in overview, retain pending count and show missing checks. Other cards retain their actual status. Older edit records remain conservative. A standalone literal git -C directory status inspection with optional --short or --porcelain SHALL NOT count as an edit. No other new command forms qualify.

#### Scenario: Inspection after verified work
- **WHEN** grouped work satisfies all completion conditions and only this inspection follows
- **THEN** verified completion survives, while a later unknown command prevents it.

#### Scenario: Report without proof
- **WHEN** a grouped pending report qualifies but has no passing test
- **THEN** the user can confirm it or leave it pending and it never counts automatically as done.

### Requirement: Session continuity
The system SHALL reuse an existing visible untouched provider item for a new provider group naming the same active change, including when a prior empty change placeholder now points to it. Conflicting targets, multiple assignments to one target, stale revisions or protected destinations MUST fail atomically. Automatic coverage MUST NOT hide a card with work turns. Reading an unchanged turn again MUST keep a not-work decision. A work turn left in a merged provisional item SHALL return to a visible provisional item of its session at the next reading. Card text shown to the user SHALL NOT contain the identifiers of supplied turns. Session overlap alone may suggest manual comparison but MUST NOT trigger automatic merge. Explicit merge SHALL keep both sets of turns and claims and use the newer summary, preserving the target title and user decision. Stale positive claims MUST NOT override later outstanding work.

#### Scenario: Continuation from a different session
- **WHEN** a later grouped turn names the same change and no target
- **THEN** one card shows both sessions and the newer summary.

#### Scenario: Conversation is read again
- **WHEN** a turn was classified as not work, its emptied item was merged, and the same text is read again
- **THEN** it stays not work and no card appears.

#### Scenario: Interrupted turn is completed later
- **WHEN** a not-work turn in a merged item later receives a real reply
- **THEN** it is work again and waits for grouping in a visible provisional item.

#### Scenario: Repeated quote after split
- **WHEN** two replies share text but only the older turn supplied a claim
- **THEN** the claim stays with its original turn and cannot qualify the newer reply.

#### Scenario: Conflict or manual split
- **WHEN** the occupied target has user events or conflicts with another supplied id
- **THEN** no assignment is written and the batch reports a conflict.

