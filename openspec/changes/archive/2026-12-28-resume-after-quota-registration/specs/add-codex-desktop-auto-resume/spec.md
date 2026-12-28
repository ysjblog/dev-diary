# Delta Spec: Codex Desktop Multi-Target Quota Auto-Resume

## 中文摘要
擴充辨識註冊前仍未處理的額度錯誤；來源或歷史不明時不自動送出。

## Baseline
Capability: `add-codex-desktop-auto-resume` (`openspec/specs/add-codex-desktop-auto-resume/spec.md`).

## MODIFIED Requirements

### Requirement: Only post-registration quota exhaustion may trigger continuation
The runner SHALL accept only complete strict structured quota evidence with valid reset and timezone. It MAY accept a pre-registration event only when the exact session identity and prefix are stable, the event remains the latest unresolved interruption, no later activity supersedes it, and the durable ledger proves this application has not consumed it. An event included in the activation inventory checkpoint, or whose relationship to that checkpoint is unproven, SHALL NOT trigger automatic dispatch. The runner MUST re-prove identity, unresolved status, history and prefix integrity immediately before claiming. Existing post-registration and stable-read safeguards remain unchanged.

#### Scenario: Registration follows an unresolved quota failure
- **WHEN** the target has a strict, stable, unresolved quota failure with provably unconsumed history
- **THEN** the runner waits for reset and may enqueue the fixed continuation once.

#### Scenario: Later task activity supersedes the failure
- **WHEN** later session activity proves that the task continued
- **THEN** the earlier quota failure does not trigger a continuation.

#### Scenario: Delivery history cannot be established
- **WHEN** the event predates the durable-history boundary or its prior outcome is ambiguous
- **THEN** no continuation is sent automatically and the status explains that confirmation is needed.

#### Scenario: Codex appends while the session is being read
- **WHEN** the registered segment changes during each of three read attempts in one tick
- **THEN** the tick skips that target without writing state, claiming evidence or quarantining it, and the next tick reads again.

#### Scenario: Incomplete or unknown activity follows the error
- **WHEN** the stable session has an incomplete trailing record, later user input, another completion, or an unrecognized potentially substantive record
- **THEN** the earlier quota error is ineligible and nothing is sent.

#### Scenario: Source changes after claim
- **WHEN** the final pre-dispatch stable read differs from the claimed evidence or contains later activity
- **THEN** no dispatch occurs and the consumed claim requires attention.

## ADDED Requirements

### Requirement: Consumed quota evidence survives target removal
The system SHALL durably record consumed evidence independently of the target row before any queue attempt. Unregistering or re-registering MUST NOT remove that record or permit the same event to be sent again. The claim and consumption MUST be atomic with the global lease; uncertain outcomes MUST remain consumed.

#### Scenario: Unregister and register the same task
- **WHEN** a consumed quota event remains in the session and the task is unregistered and registered again
- **THEN** the event is not sent again.

#### Scenario: Worker exits during dispatch
- **WHEN** delivery outcome is unknown after a claim
- **THEN** the event remains consumed and quarantined without automatic replay.

### Requirement: Activation excludes old worker dispatch
Before enabling pre-registration evidence the system SHALL fence dispatch, prove old workers stopped and durably inventory canonical session file identities, EOF checkpoints and SHA-256 digests of every captured prefix. Before eligibility a stable read MUST verify the same identity and prefix digest; rewrite, truncation or mismatch makes the source unknown. The inventory SHALL also retain digests of session UUIDs, segment start times and activation time. A new canonical source absent from the inventory MAY be evaluated only if its validated session start is after activation and not in the future; if its UUID appears in the inventory, every prior segment MUST have a valid earlier start, belong to the same root and active/archive store, and have its saved file identity and prefix reverified at registration and immediately before dispatch. Ambiguous roots, metadata, identity, segment order or clock remain unknown. A copied external session with a forged later timestamp and undetected clock jumps remain deferred risks. Each file checkpoint is its own boundary; an append after that file checkpoint but before the final marker may be considered only while the dispatch fence remains continuously held and old workers are proven stopped. A new or moved file while inventory is incomplete remains unknown until a complete inventory is committed; once complete, only the explicit new-session rule may authorize an unlisted source. If inventory or worker drain is incomplete the new feature SHALL remain unavailable and existing evidence MUST NOT be replayed.

#### Scenario: A new session starts after activation
- **WHEN** a unique canonical session UUID was absent from the complete inventory, its validated start is after activation and it later has unresolved quota evidence
- **THEN** registration may use that event after all other integrity and no-replay checks.

#### Scenario: A newer segment belongs to an existing thread
- **WHEN** all inventoried segments of the same UUID have valid earlier starts in the same canonical store and the new start is after activation
- **THEN** the new segment may be evaluated after all other checks.

#### Scenario: The prior segment changes after registration
- **WHEN** an inventoried predecessor is missing, replaced, truncated or rewritten before dispatch
- **THEN** the new segment requires attention and no continuation is sent.

#### Scenario: Old session is copied to a new path
- **WHEN** the new source retains an old or overlapping start time, or the segment store is ambiguous
- **THEN** pre-registration history remains unknown and is not dispatched.

#### Scenario: Append during inventory
- **WHEN** Codex appends an event after an inventoried file checkpoint but before the marker while the dispatch fence remains held
- **THEN** that event is classified relative to its own file checkpoint, not falsely described as occurring after the marker; files outside the completed inventory remain unknown.

#### Scenario: A captured prefix is rewritten
- **WHEN** the same file identity has its checkpoint prefix changed or truncated after inventory
- **THEN** the source is unknown and no pre-registration event is dispatched.

#### Scenario: Inventory exceeds its limit
- **WHEN** the separate inventory walker exceeds 30 seconds, 100,000 files, depth 12, 1 GiB per file or encounters an unreadable or unstable source
- **THEN** activation remains unavailable and previously supported post-registration monitoring continues.

#### Scenario: An old runner remains active
- **WHEN** any old runner cannot be proved stopped during activation
- **THEN** the activation marker is not established and historical evidence is ineligible.

### Requirement: Cross-application uncertainty is disclosed
The Settings > Automation quota-resume section SHALL display beside registration that only DevDiary attempts are deduplicated, manually queued Codex messages may be invisible, and activity after the last file check may still cause a duplicate. It MUST NOT present those unknowns as proven absent.

#### Scenario: Manual queue state is not available
- **WHEN** a user has queued a message outside this application but the external queue is not observable
- **THEN** the interface discloses that limitation and the system does not claim it verified an empty external queue.

### Requirement: Display pre-registration recovery readiness
The local Core SHALL advertise `codex.desktop-resume.pre-registration-v1` and report whether a compatible inventory exists for the current canonical roots. Settings > Automation SHALL distinguish an older Core, inventory unavailable, and inventory ready; ready MUST NOT claim that every individual source is eligible.

#### Scenario: The screen connects to an older Core
- **WHEN** runtime capabilities do not include `codex.desktop-resume.pre-registration-v1`
- **THEN** the screen says the current Core cannot support pre-registration recovery.

#### Scenario: Inventory is unavailable
- **WHEN** the capability is present but no valid inventory matches the current roots
- **THEN** the screen says pre-registration recovery is not ready while existing post-registration monitoring remains available.

#### Scenario: Inventory is ready
- **WHEN** the capability is present and a valid inventory matches the current roots
- **THEN** the screen says pre-registration recognition is ready while explaining that individual sources still require confirmation.

## Impacted Readers and Writers
Registration and runner read session evidence; the claim transaction writes the local ledger. UI reads status only.

## Compatibility and Migration
Existing registrations and checkpoints remain intact. Historical evidence without proof of delivery state is ineligible for automatic replay.

## Verification Mapping
Tests cover strict parsing, stable reads, intervening activity, timing, duplicate registration, restart, crashes, migration and existing post-registration behavior.

## Open Questions
Independent review must verify the activation boundary and conservative supersession definitions against actual session formats.
