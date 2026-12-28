## ADDED Requirements

### Requirement: Claude Code session auto-resume

The system SHALL let the user register Claude Code Desktop sessions and, after a quota-exhaustion stop whose reset time has passed, send the fixed message "繼續" to the same session at most once per quota event.

#### Scenario: waits until reset
- **WHEN** a registered session's last conversation entry is a rate-limit message with a future reset time
- **THEN** the target state is `waiting` with `reset_at_ms` set and nothing is sent

#### Scenario: single send after reset
- **WHEN** the reset time plus a 90 second buffer has passed and the global and target switches are on
- **THEN** exactly one resume is dispatched and the target becomes `resumed` only after the transcript shows the new user message and no API error reply within a 10 second window (an error written later is not detected and is left for the user to notice)

#### Scenario: uncertainty stops automation
- **WHEN** the send cannot be confirmed, is interrupted, or Claude's first reply is an API error other than a new quota limit
- **THEN** the target becomes `needs_review` and is never retried automatically

#### Scenario: user already continued
- **WHEN** a user entry exists after the quota message
- **THEN** nothing is sent

#### Scenario: picker lists only active sessions, grouped
- **WHEN** the registration picker is loaded
- **THEN** archived and already-registered sessions are omitted, groups are project folders sorted A→Z, and sessions inside a group are newest-created first

#### Scenario: Desktop usage-limit wrap-up counts as stalled
- **WHEN** the transcript holds a `usageLimitNote: wrap_up` note after the last genuine user prompt (Claude then tidied up with a normal reply, no rate_limit line)
- **THEN** the target waits with an estimated reset (note time + 5h, flagged as estimate), the user may bring the send forward with "resume now", and any later genuine user prompt cancels it

#### Scenario: monitoring is visible per session
- **WHEN** the Automation panel lists a target
- **THEN** it shows the last time the background runner checked it, the next planned send time (marked estimated when applicable), and the time and result of the last send

#### Scenario: Background CLI login is checked and warned about
- **WHEN** the background `claude` command's login (separate from Claude Desktop's) is expired
- **THEN** the Automation panel warns the user to run `claude auth login`, the monitoring time of every enabled target keeps updating (including ones needing review), and a due resume is held, not burned, until the login works again


#### Scenario: Quota is probed before the real message is sent
- **WHEN** a stalled Claude Desktop session reaches its planned send time
- **THEN** DevDiary first runs a throwaway, non-persisted one-word request with the cheapest model
- **AND** if that probe reports the quota is still exhausted, the real session is not touched, the target stays waiting until the reset time reported by the probe (or 15 minutes later when none is given), and the panel shows the probe result
- **AND** if the probe succeeds or cannot tell, the single "繼續" is sent as before
- **AND** a send that still meets an exhausted quota is recorded as such, shown in the panel with the cumulative send count, and retried once only after the new reset time (when the quota-error wording is not recognized, it is only recorded as sent-but-unconfirmed and is not retried automatically)

#### Scenario: Probe is isolated and its limits are stated
- **WHEN** the quota probe runs
- **THEN** it uses no tools, no user settings sources (hooks), no MCP servers and no slash commands, and persists nothing
- **AND** it uses the cheapest model, so a limit that applies only to another model (for example a weekly Opus limit) can still be missed; that case falls back to the recorded "send met an exhausted quota" path
- **AND** the outcome of a real send is judged only from entries written after the send moment
