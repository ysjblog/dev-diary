---
openspec_level: o2
template_version: owner-workflow/v1
change: claude-desktop-auto-relaunch
reasons: material_external_dependency, breadth_full_stack
---
# Change Proposal: Relaunch Claude Desktop after a resume round finishes

## 中文摘要
DevDiary 在背景替 session 送出「繼續」後，Claude Desktop 畫面不會自己更新，目前只能手動關掉重開。這次讓 DevDiary 等該輪續跑「全部真的跑完」、Desktop 沒有任何工作、電腦也閒置 2 分鐘後，正常關閉並重開 Desktop 一次。絕不強制關閉；有疑慮就等待或放棄並通知。Remote Control（手機連線）不在範圍內，重開後需自行接回。

## Why
A resume runs in a detached `claude -p --resume` process that appends to the session transcript. Claude Desktop does not reload a transcript changed by another process, so the user sees stale content until the app is restarted by hand, and cannot tell when a restart is safe.

## What Changes
- Track the operating-system process of every resume so DevDiary knows when it has finished, not only when the message was delivered.
- After every resume in the round has finished, gracefully quit and reopen Claude Desktop once, behind safety checks.
- Add a switch and a status line to the Claude resume panel.

## Scope
Core background runner, local SQLite schema, the Claude resume API contract and the Claude resume panel.

## Non-Goals
- Reconnecting Remote Control after the relaunch.
- Forcing Claude Desktop to quit, answering its dialogs, or sending any additional message.
- Codex or Antigravity sessions, and restarts caused by Claude Desktop's own updater.
- Replacing the resume mechanism with Claude Code's built-in auto-continue.
- Restarting preview/dev servers that Claude Desktop itself started.

## Capabilities
### Modified Capabilities
- `dev-diary-macos-app`: add the relaunch-after-round behavior next to Claude Code session auto-resume.

## Impact
Two new tables, one added field in the dispatcher result, one added accepted body for `PATCH /api/claude/session-resume`, one added snapshot object, and one new Core service. No existing field changes meaning.

## Risks
- Claude Desktop's session status files and quit guard are undocumented and may change; unknown values are treated as busy.
- A relaunch disconnects Remote Control and stops preview servers owned by Desktop.
- An unsent draft in the message box may not survive a relaunch; the two-minute idle rule reduces but does not remove this risk.

## Open Questions
None. The user confirmed the flow, the safety rules, and the removal of Remote Control from scope on 2026-12-13.
