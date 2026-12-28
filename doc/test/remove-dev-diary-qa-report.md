# QA Black-Box Report: remove-dev-diary

- Environment: temporary SQLite DB, Core 4399, vite 5174, Chrome via Playwright 1280x820
- Revision: working tree on feature/remove-dev-diary (base 8e918ea), committed after this run
- Test depth: Level 3
- Subagent attempt: Codex QA failed (quota); Claude Sonnet general-purpose agent used
- Result: PASS

## Scenarios (see remove-dev-diary.md)

1-7: PASS. Removed routes 404, backup 200, memo and settings save persist after reload.

## Errors

No console or network errors in the UI runs (the four 404 probes in scenario 6 are intentional).

## Notes

- Home card title still reads 智能日記撮要: kept, the user asked to keep that card.
- Backup still has project_summaries / project_daily_diaries: specified (stored rows kept).
- Page load triggers the existing automatic scan in the dev (non-packaged) UI.
- Not covered: 375px viewport (below 768px is unsupported), packaged app.
