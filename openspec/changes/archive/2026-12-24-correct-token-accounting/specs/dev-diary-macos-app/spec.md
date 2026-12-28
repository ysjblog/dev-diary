---
openspec_level: o3
template_version: owner-workflow/v1
change: correct-token-accounting
reasons: destructive_migration
---
# Delta Spec: dev-diary-macos-app

## ADDED Requirements

### Requirement: Token usage is counted once

The system SHALL count each model response's tokens exactly once per project. `token_input`, `token_cached`, `token_output` and `token_reasoning` SHALL be disjoint parts whose sum is `token_total`.

#### Scenario: Claude Code repeats one response over several rows or files

- **WHEN** several transcript rows, in one file or in several files of the same project, carry the same `message.id`
- **THEN** that response counts once, using the largest value reported for each usage field, and belongs to the session that started first (ties resolved by session id).

#### Scenario: Codex reports cached and reasoning tokens inside input and output

- **WHEN** Codex reports `cached_input_tokens` within `input_tokens` and `reasoning_output_tokens` within `output_tokens`
- **THEN** the stored total equals input plus output as reported, with cached and reasoning tokens moved out of the input and output parts.

#### Scenario: Codex transcript starts with inherited history

- **WHEN** a forked or continued transcript begins with usage events replayed from earlier work, or with a running total that already includes it
- **THEN** only the usage added by that transcript itself is counted.

#### Scenario: Codex rewrote a transcript with one timestamp

- **WHEN** all rows of a transcript carry the same time although the work happened later
- **THEN** usage is still counted, except events copied from the parent of a fork.

#### Scenario: Codex running total restarts

- **WHEN** the running total drops inside one transcript
- **THEN** usage before and after the drop are both counted.

#### Scenario: One Codex session spans several transcripts

- **WHEN** several transcripts carry the same session id
- **THEN** their own usage is summed into that one session, and a transcript stored in more than one place or form counts once.

### Requirement: Recorded token history is restated to the same accounting

On upgrade the system SHALL restate the token counters of every existing Claude Code and Codex session once, atomically with the schema version, keep the previous counters, and mark the restated values as estimated until the raw transcript is read again.

#### Scenario: Raw transcript still exists

- **WHEN** a later scan reads the transcript of a session marked estimated
- **THEN** the measured counters replace the estimate even when they are smaller or zero, and the session is marked measured.

#### Scenario: Raw transcript no longer exists

- **WHEN** the transcript was already removed by the coding agent
- **THEN** the session keeps the estimate and stays marked estimated.

#### Scenario: Measured session is scanned again

- **WHEN** a session is already measured and a scan finds fewer tokens, for example because a transcript was removed
- **THEN** the recorded counters are not reduced.

#### Scenario: Shared response changes owner

- **WHEN** a response shared by several measured sessions is assigned to another of them
- **THEN** both sessions are updated and the response still counts once.

#### Scenario: Transcript cannot be read

- **WHEN** reading a transcript fails
- **THEN** the failure is not remembered and the next scan reads it again.

#### Scenario: Daily usage matches sessions

- **WHEN** the upgrade or a scan changes session counters
- **THEN** `token_usage` for each affected project and agent equals the sum of its sessions by Taipei date and model, and usage rows of an agent without any session in that project are left untouched.

#### Scenario: Upgrade is interrupted

- **WHEN** the upgrade fails before it commits
- **THEN** counters, usage rows and schema version are all unchanged, and the next start performs the restatement exactly once.

## MODIFIED Requirements

### Requirement: Session-derived calendar projections use Asia/Taipei safely

Every calendar date label, date bucket, or wall-clock hour bucket derived from a UTC `sessions.start_time` timestamp SHALL use `Asia/Taipei`, including Dashboard, Workspace, scheduler material, date-scoped exports, Daily-diary prompt evidence and Kanban synthesis/AI evidence. Complete ISO session timestamps shown as audit facts MAY remain UTC only when they retain their explicit `Z` suffix and are not used as calendar labels or selection/grouping keys. Stored UTC session timestamps SHALL remain unchanged. Internal SQLite date/hour projection helpers MUST accept only trusted qualified identifiers matching `^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$` and MUST reject SQL fragments or user-controlled expressions. Date-scoped historical totals SHALL continue to use timestamped sessions as the canonical source rather than claiming that legacy aggregate keys were migrated.

#### Scenario: Session evidence crosses Taipei midnight

- **WHEN** a session starts at `2026-06-30T15:59:59Z`, `2026-06-30T16:00:00Z`, or `2026-06-30T17:30:00Z`
- **THEN** its calendar label is respectively `2026-06-30`, `2026-07-01`, and `2026-07-01` across queries, exports and bounded diary/Kanban evidence.

#### Scenario: SQL projection input is not an expression escape hatch

- **WHEN** an internal caller requests a Taipei SQL projection for `s.start_time` or supplies whitespace, quoting, parentheses, comments, operators, or another SQL fragment
- **THEN** the qualified identifier is rendered for the first case and the fragment, a leading digit, consecutive dots, or a trailing dot is rejected before SQL preparation for every other case.

#### Scenario: Full export timestamp remains an explicit UTC audit fact

- **WHEN** a Daily Markdown export selects sessions by Taipei date and renders a session's complete ISO start timestamp
- **THEN** selection/grouping uses Taipei while the complete audit timestamp remains unchanged with `Z` and is never compared as the exported calendar date label.

#### Scenario: Existing UTC facts are not destructively migrated

- **WHEN** the upgraded Core reads existing sessions or compatibility `token_usage` rows
- **THEN** it keeps source timestamps and session rows intact and derives date-scoped truth from timestamped sessions under the current Feature Spec; only token counters may be restated, and only as the token accounting requirement allows.
