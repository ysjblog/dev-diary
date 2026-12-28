# Test cases: remove-dev-diary

Automated: core/test/diaryRemoval.test.ts, the rewritten scheduler/diary suites, src/api/appShell.test.js.

## Black-box scenarios (temp DB, localhost only)

1. Home: the "AI Global Summary List" card is shown; no project summary or date diary UI; no error banner.
2. Workspace > a project: tabs are exactly 專案進度, 備忘錄留言, git狀態, 專案 Docs, Sessions, Token 明細. No diary tab, no "AI 摘要狀態" card.
3. Switching every tab keeps the top metric row (5 cards) visible and the tab bar at the same height, including 專案進度.
4. Settings > Prompts offers only the daily highlight prompt; Automation shows only 全域開發重點 and 專案進度 results; Preferences export offers only Backup JSON.
5. CLI Agents: the default picker is labelled "AI Agent", not "Diary Agent".
6. PUT /api/projects/:id/summary, POST /api/projects/:id/summary/regenerate, PUT /api/projects/:id/diary/YYYY-MM-DD, GET /api/exports/daily answer 404; GET /api/exports/backup answers 200.
7. Adding a memo comment on a project and saving a setting still work.
