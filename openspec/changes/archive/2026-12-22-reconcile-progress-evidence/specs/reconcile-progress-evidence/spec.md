---
openspec_level: o2
template_version: owner-workflow/v1
change: reconcile-progress-evidence
reasons: material_decision, durable_shared_contract
---
# Delta Spec: reconcile-progress-evidence

## 中文摘要
驗證與回報分列，同規格延續原卡，已手動處理的卡受保護。
## Baseline
new capability `reconcile-progress-evidence`. Extends the in-flight unify-project-progress-tab without replacing its strict completion rules.
## Impacted Readers and Writers
Local extractor, status, grouping, manual merge, snapshot and overview.
## Compatibility and Migration
No migration. Existing logs follow normal incremental rereads. No external payload changes.
## Verification Mapping
Completion evidence maps to 1.1 and 2.1. Session continuity maps to 1.2 and 2.2.

## ADDED Requirements

### Requirement: Completion evidence
The system SHALL keep verified done and manual decisions separate from unverified reports. A finished claim must reference the latest turn and quote its reply. A grouped automatic pending card with that report, no recorded blocker, outstanding task, remaining or not-started claim, or unresolved failed test SHALL be labelled 回報完成，待核實 in overview, retain pending count and show missing checks. Other cards retain their actual status. Older edit records remain conservative. A standalone literal git -C directory status inspection with optional --short or --porcelain SHALL NOT count as an edit. No other new command forms qualify.

#### Scenario: Inspection after verified work
- **WHEN** grouped work satisfies all completion conditions and only this inspection follows
- **THEN** verified completion survives, while a later unknown command prevents it.

#### Scenario: Report without proof
- **WHEN** a grouped pending report qualifies but has no passing test
- **THEN** the user can confirm it or leave it pending and it never counts automatically as done.

### Requirement: Session continuity
The system SHALL reuse an existing visible untouched provider item for a new provider group naming the same active change, including when a prior empty change placeholder now points to it. Conflicting targets, multiple assignments to one target, stale revisions or protected destinations MUST fail atomically. Automatic coverage MUST NOT hide a card with work turns. Session overlap alone may suggest manual comparison but MUST NOT trigger automatic merge. Explicit merge SHALL keep both sets of turns and claims and use the newer summary, preserving the target title and user decision. Stale positive claims MUST NOT override later outstanding work.

#### Scenario: Continuation from a different session
- **WHEN** a later grouped turn names the same change and no target
- **THEN** one card shows both sessions and the newer summary.

#### Scenario: Repeated quote after split
- **WHEN** two replies share text but only the older turn supplied a claim
- **THEN** the claim stays with its original turn and cannot qualify the newer reply.

#### Scenario: Conflict or manual split
- **WHEN** the occupied target has user events or conflicts with another supplied id
- **THEN** no assignment is written and the batch reports a conflict.

## Open Questions

None.
