---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-summary-continuity
reasons: production_contract
---
# Technical Design: Daily summary continuity
## 中文摘要
以既有服務與資料欄位完成最小修正，不重寫歷史內容。
## Context
`core/src/services/dashboard.ts::parseDailyHighlights` only parses inline labels. `src/api/settings.js::formToSettingsPatch` resends agents. `src/App.jsx::updateAgentRuntimePreference` resends every model. `dailyScheduler.ts::tick` only selects marked failures after midnight. `handleRunDailyScheduler` refreshes status but not dashboard.
## Goals / Non-Goals
Restore stored highlight visibility and narrow writes; bounded missed-yesterday catch-up. Historical marked-failure and missing-yesterday recovery must not replay success records or modify provider selection semantics.
## Runtime Path and Data Flow
Stored Markdown -> section-aware text parser -> existing dashboard API. Agent controls -> NEW partial payload helper -> existing PATCH -> normalizeAgents preserves omitted fields. Tick -> today due -> oldest marked failure -> missing yesterday with sessions -> atomic claim -> existing recovery mode. Manual run settles -> NEW refresh callback -> dashboard/sidebar/current project reads.
## Decisions
Use explicit finite recognized labels, not an HTML renderer. No model auto-migration: intentional Default selection remains valid. Missing-yesterday catch-up reuses historical recovery instead of increasing all scan frequency. Older missing dates require separate user-controlled recovery.
## Contract Inventory
Existing daily_scheduler_runs.date/status/error, sessions.start_time and settings.agents remain source of truth. NEW capability settings.agent-preferences.partial-v1 used by Core health/manifest and UI gate. No new DB columns.
## Execution Order and Failure Recovery
Enabled gate and today priority first, then existing failure recovery, then yesterday absence/activity. Global cooldown and any running lease apply at atomic claim. Concurrent normal success row blocks recovery. Historical mode never writes rolling summary/Kanban. Model discovery and all existing cancellation guards unchanged. UI refresh failures report error without claiming generation failed.
## Security and Privacy
Parameterized queries, local temporary fixtures, no secrets or raw diary text in reports, no HTML rendering. No auth/credential change. Sensitive diary content stays within existing provider contract.
## Migration and Rollback
No DB migration. Back up app and SQLite, stop old runners, install candidate only after explicit approval; reset model only on user's requested Auto preference. Previous App remains recoverable. Legacy success rows unchanged; user-approved historical replay is separate.
## Risks / Trade-offs
Only yesterday with activity qualifies; older missing history is intentionally not fabricated. Cannot prove who changed the model without an audit log; narrow patches prevent demonstrated stale overwrite paths but explicit changes still win.
## Open Questions
None.
