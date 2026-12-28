---
openspec_level: o2
template_version: owner-workflow/v1
change: claude-desktop-auto-relaunch
reasons: material_external_dependency, breadth_full_stack
---
# Delta Spec: dev-diary-macos-app — Claude Desktop relaunch after a resume round

## 中文摘要
新增一條需求：一輪續跑全部跑完，且 Desktop 沒有工作、電腦閒置 2 分鐘後，正常關閉並重開 Claude Desktop 一次；不強制、不重複、可關閉，結果顯示在面板上。

## Baseline
Capability `dev-diary-macos-app` (`openspec/specs/dev-diary-macos-app/spec.md`), Requirement "Claude Code session auto-resume". That requirement is unchanged: `resumed` still means delivered, not finished.

## ADDED Requirements

### Requirement: Claude Desktop relaunch after a resume round

When the global Claude resume switch and the relaunch switch are both on, the system SHALL quit Claude Desktop gracefully and reopen it at most once per resume round, only after every resume process in that round has ended and the safety checks pass. A round is the set of resumes started since the previous round ended. The system MUST NOT force-quit Claude Desktop, answer its dialogs, or send any message because of a relaunch.

#### Scenario: waits for every resume to finish
- **WHEN** at least one resume process of the round is still alive, or an enabled `waiting` target is planned to be sent within the next 10 minutes
- **THEN** Claude Desktop is not asked to quit

#### Scenario: resume check failed
- **WHEN** the resume check of the same tick failed
- **THEN** no new quit is considered in that tick, while a relaunch already in progress still finishes

#### Scenario: resumes pause during a relaunch
- **WHEN** a quit request was recorded and Claude Desktop has not been reopened or given up on yet
- **THEN** no resume is sent until the relaunch ends, and due resumes are sent on the next tick

#### Scenario: relaunches once when safe
- **WHEN** every resume process of the round has ended, every live Claude Desktop session reports `idle` with no status change in the last 2 minutes, no command is running in a Claude Desktop session or terminal tab, and the Mac has had no keyboard or pointer input for at least 2 minutes
- **THEN** Claude Desktop receives one normal quit request, is reopened after its process has exited, and the result becomes `relaunched`

#### Scenario: unknown means busy
- **WHEN** a session status file of a live process is unreadable, lacks an entrypoint, or a live Claude Desktop session has a status other than `idle`, or the idle time or process list cannot be read
- **THEN** Claude Desktop is not asked to quit and the check is repeated on a later tick

#### Scenario: quit is held back by Claude Desktop
- **WHEN** the original Claude Desktop process is still alive 5 minutes after the quit request
- **THEN** the round ends as `quit_blocked`, the user is notified, and no second quit request, forced termination or reopen is made for that round

#### Scenario: long wait stays silent
- **WHEN** all resumes have finished but the safety checks keep failing, for any length of time
- **THEN** waiting continues without any notification, and the panel shows the reason

#### Scenario: relaunch is unnecessary
- **WHEN** all resumes have finished and Claude Desktop is not running, or its current process started after the last resume was seen finished
- **THEN** the round ends as `not_running` or `already_restarted` without starting or quitting Claude Desktop

#### Scenario: completion cannot be proved
- **WHEN** the process number or start time of an accepted resume was not recorded
- **THEN** the round ends as `unverified` without a relaunch once its other resumes have finished, and the user is notified

#### Scenario: runner restarts during a relaunch
- **WHEN** the background runner stops after the quit request was recorded and starts again
- **THEN** it continues from the recorded step, never sends a second quit request, and reopens Claude Desktop if the original process has exited and no new one is running

#### Scenario: reopen fails
- **WHEN** Claude Desktop is not running after 3 reopen attempts made on separate ticks
- **THEN** the round ends as `reopen_failed` and the user is notified to open it manually

#### Scenario: switched off
- **WHEN** either switch is turned off before the quit request
- **THEN** the pending round is discarded immediately, even if the switch is turned on again before the next check, and Claude Desktop is left alone; a relaunch whose quit request was already recorded still finishes reopening

#### Scenario: status is visible
- **WHEN** the Claude resume panel is loaded
- **THEN** it shows the relaunch switch, the current step and waiting reason, the last result with its time, and a note that Remote Control must be reconnected by the user after a relaunch

#### Scenario: invalid setting
- **WHEN** `PATCH /api/claude/session-resume` receives anything other than exactly one boolean field named `enabled` or `relaunch_desktop`
- **THEN** it returns 400 `invalid_claude_global_patch` and changes nothing

## Impacted Readers and Writers
- Writers: `core/src/services/claudeSessionResume.ts` (dispatcher result, round records, switch), NEW `core/src/services/claudeDesktopRelaunch.ts` (relaunch state), `core/src/server.ts` (PATCH).
- Readers: `core/src/backgroundRunner.ts`, `src/api/claudeResume.js`, `src/components/ClaudeResumePanel.jsx`.

## Compatibility and Migration
Two additive tables are created by the idempotent schema on open; existing rows are untouched. The relaunch switch defaults to on but has no effect while auto-resume is off, and resumes sent before the upgrade never trigger a relaunch. The database version number does not change, so the previous app version can still open the database. A UI talking to an older Core that lacks `desktop_relaunch` hides the relaunch controls.

## Verification Mapping
| Requirement | Automated test | Runtime evidence |
|---|---|---|
| Claude Desktop relaunch after a resume round | NEW `core/test/claudeDesktopRelaunch.test.ts`, `core/test/claudeSessionResume.test.ts`, `core/test/claudeSessionResumeApi.test.ts`, `src/api/claudeResume.test.js` | Read-only checks against the live app; one real relaunch only with the user's consent after installation |

## Open Questions
None.
