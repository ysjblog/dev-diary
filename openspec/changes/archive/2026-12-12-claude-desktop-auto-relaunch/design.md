---
openspec_level: o2
template_version: owner-workflow/v1
change: claude-desktop-auto-relaunch
reasons: material_external_dependency, breadth_full_stack
---
# Technical Design: Relaunch Claude Desktop after a resume round finishes

## 中文摘要
續跑送出時記下背景程序的身分，跑完才算數。runner 每 30 秒檢查一次，依「等續跑跑完 → 等 Desktop 安全 → 關閉中 → 重開中」四步前進；每一步先寫進資料庫才動作，所以中途重啟也不會重複關閉。

## Context
- `createClaudeCliDispatcher` (`core/src/services/claudeSessionResume.ts`) spawns a detached child and returns only `{accepted, code}`; the PID is lost.
- `backgroundRunner.ts` runs `claudeResume.tick()` every 30 seconds (`CODEX_DESKTOP_RESUME_TICK_MS`) in its own single-flight, under the worker lock.
- Claude Desktop writes `~/.claude/sessions/<pid>.json` for each live CLI process. Observed on 2026-12-13 (app 19.9903.1, CLI 2.1.345): `pid`, `procStart`, `entrypoint: "claude-desktop"`, `status: "idle" | "busy"`, `statusUpdatedAt` (epoch ms). The value while waiting for an answer was not observed.
- Claude Desktop intercepts a normal quit and shows a dialog while sessions work or background commands run. Reading its code showed that running terminal-tab commands are only checked when a person quits, so this design checks them itself.
- A rehearsal on Calculator confirmed that `NSRunningApplication.terminate` through `osascript -l JavaScript` quits an app without a permission prompt from this environment.

## Goals / Non-Goals
Goals: refresh Desktop after a round without interrupting work; survive runner restarts; never loop. Non-goals: those listed in the Proposal.

## Runtime Path and Data Flow
1. The resume engine inserts a run row with no PID in the same transaction that marks the target `dispatching`, before `dispatcher(...)`. If that transaction fails, nothing is sent and the next tick tries again, as today. A refused send deletes the row; an accepted send stores `pid` and `proc_start`.
2. Every runner tick does the following in the existing single-flight: NEW `relaunch.advance()` continues a recorded `quitting` or `opening` phase; if that phase is still unfinished, the resume check is skipped for this tick; otherwise `claudeResume.tick()` runs; only if it completed without an error, NEW `relaunch.evaluate()` judges the round. Therefore a slow resume check never delays a reopen, no resume is sent while Desktop is being restarted (a delay of at most about 7 minutes), and no quit is decided while a send is in progress. An error in `advance()` is logged; the resume check still runs unless a quit is recorded (`quitting` or `opening`), in which case the tick ends so no resume is sent during a relaunch.
3. `advance()` and `evaluate()` read the run rows and the recorded phase, and records results that `snapshot()` exposes to the panel.

## Decisions
- **Process end, not transcript content, defines finished.** A run is alive when `kill(pid,0)` succeeds and its start time matches. If the PID exists but its start time cannot be read, it counts as alive. Alternative: look for a final transcript line; rejected because long tool runs and pauses look identical.
- **Start times are read with `TZ=UTC0`, `LC_ALL=C`** so that travel or daylight-saving changes do not look like a different process.
- **Graceful quit by `NSRunningApplication.terminate`.** `osascript 'tell application … quit'` can require Automation permission, and signals bypass the quit guard.
- **Separate process check.** A descendant of Claude Desktop blocks the quit when its command contains `/shell-snapshots/` (a command run by a session), or when it has a controlling terminal and so does its parent (a command running inside a terminal tab).
- **Notifications are best effort** through `osascript -e 'display notification …'` with fixed text. The panel is the reliable record.
- **No retry of a quit.** Repeating it would stack dialogs on the user's screen.

## Contract Inventory
NEW table `claude_desktop_relaunch_runs`: `id INTEGER PRIMARY KEY`, `session_id TEXT NOT NULL`, `pid INTEGER NULL`, `proc_start TEXT NULL`, `started_at_ms INTEGER NOT NULL`, `finished_at_ms INTEGER NULL`.

NEW single-row table `claude_desktop_relaunch_state`: `id=1`, `enabled INTEGER NOT NULL DEFAULT 1`, `phase TEXT NOT NULL DEFAULT 'idle'`, `phase_since_ms INTEGER`, `waiting_reason TEXT`, `quit_pid INTEGER`, `quit_proc_start TEXT`, `reopen_attempts INTEGER NOT NULL DEFAULT 0`, `last_result TEXT`, `last_result_at_ms INTEGER`.

- `phase`: `idle | waiting_runs | waiting_desktop | quitting | opening`.
- `waiting_reason`: `resume_running | resume_due_soon | desktop_busy | command_running | user_active | status_unknown | null`.
- `last_result`: `relaunched | quit_blocked | quit_refused | not_running | already_restarted | unverified | reopen_failed | null`.
- `ClaudeDispatcher` result adds optional `pid: number | null`, present on accepted sends only; the existing exact-match assertion in `core/test/claudeSessionResume.test.ts` is updated for it.
- `snapshot()` adds `desktop_relaunch: { enabled, phase, waiting_reason, pending_runs, last_result, last_result_at_ms }`.
- `PATCH /api/claude/session-resume` accepts exactly `{enabled: boolean}` or `{relaunch_desktop: boolean}`.

## Execution Order and Failure Recovery
`advance()`:
1. `quitting`: if the recorded process is gone, wait 3 seconds, set `opening`, continue with step 2. If it is alive and 5 minutes have passed since `phase_since_ms`, end as `quit_blocked`. Otherwise report unfinished.
2. `opening`: if Desktop is running, end as `relaunched`. Otherwise, if `reopen_attempts` is 3, end as `reopen_failed`; if not, run `open -b com.anthropic.claudefordesktop`, then increment the stored count, and poll up to 20 seconds for it to run; end as `relaunched` if it does, otherwise report unfinished. Counting after the command means a crash in between repeats a harmless open instead of using up an attempt.

`evaluate()`:

3. If either switch is off, delete all run rows, set `idle`, stop.
4. No run rows: `idle`, stop.
5. Mark ended runs with `finished_at_ms`. Any run still alive: `waiting_runs` / `resume_running`.
6. Any run without a PID or without a recorded start time: end as `unverified`, notify.
7. An enabled `waiting` target whose `reset_at_ms + 90 s` is later than now but within 10 minutes: `waiting_runs` / `resume_due_soon`. Overdue targets do not hold the round; the engine has just had its chance to send them.
8. Desktop not running: end as `not_running`. Desktop launched after the latest `finished_at_ms`: end as `already_restarted`.
9. Safety checks. Any failure sets `waiting_desktop` and its reason. Waiting has no time limit and sends no notification; the panel shows the reason.
10. Verify the worker lock, both switches and that the round's run rows are still the ones judged. In one transaction set `quitting`, store the Desktop PID and start time, and delete the round's run rows. Only then request the quit. An explicit `false` reply ends as `quit_refused` and notifies; a lost or unreadable reply may have been delivered, so the phase stays `quitting` and step 1 decides. Poll up to 20 seconds and then call `advance()`, so that a normal quit and reopen usually finish in the same tick.

- The round's run rows are deleted exactly once: in the step 10 transaction, or when steps 6 and 8 end the round. No resume is sent during `quitting` or `opening`, so no round identifier is needed. Every ending clears the waiting and quit fields and stores the result.
- More than one running Claude Desktop instance counts as `status_unknown`.
- A crash between recording `quitting` and requesting the quit ends as `quit_blocked`: nothing is closed and the user is told.
- Turning either switch off through the API deletes the run rows and resets a `waiting_*` phase in the same transaction, so switching off and on again between two ticks still discards the round. It does not touch `quitting` or `opening`.
- Storing a PID retries `SQLITE_BUSY` as `settle()` does. If it still fails, the row has no PID and the round ends as `unverified`.

## Security and Privacy
All commands use absolute paths, argument arrays and fixed strings; no session name, path or transcript text reaches a shell, a notification or a log. Status files are read only for `pid`, `procStart`, `entrypoint`, `status` and `statusUpdatedAt`. No network access and no new permission is requested.

## Migration and Rollback
`CREATE TABLE IF NOT EXISTS` plus `INSERT OR IGNORE` of the single row. `SCHEMA_VERSION` stays `11`, like the earlier additive Claude resume columns, because `openDb` refuses a database newer than itself and a bump would block going back to the previous app. `openBackgroundDb` adds both tables to its required-table list, so a new runner waits until the new Core has created them. Turning the switch off disables the behavior; reinstalling the previous app works on the same database and ignores both tables.

## Risks / Trade-offs
- If Desktop changes its status format, the feature stops relaunching instead of relaunching unsafely.
- A new session may start in the instant between the last check and the quit; Claude Desktop's own guard then shows its dialog and the round ends as `quit_blocked`.
- A quit dialog stays on screen until the user answers it. If the user then quits after the 5 minutes, DevDiary does not reopen the app.
- Work that Desktop tracks outside Claude Code sessions, such as Cowork, is protected only by Desktop's own dialog.
- Notification display from a background process depends on macOS settings.

## Open Questions
None.
