---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-summary-continuity
reasons: production_contract
---
# Change Proposal: Daily summary continuity
## 中文摘要
修正既有摘要不可見、跨午夜未執行日期漏跑與設定畫面覆蓋模型的問題。
## Why
The Oct 11 installed run stored a 520-character highlight but dashboard returned zero highlights: headings were unsupported. Settings forms resend stale agent models. Background hourly ticks may miss the late-day execution window.
## What Changes
Accept sectioned and inline summaries, refresh dashboard after manual completion, scope agent preference writes, and recover yesterday only when no run exists and yesterday has activity.
## Scope
Dashboard parser, React refresh, settings patch construction/normalization, scheduler missed-day selection.
## Non-Goals
No automatic replay of legacy success rows, no private content migration, no provider/auth changes, no global CLI settings changes. Installation requires explicit approval of the completed candidate.
## Capabilities
### Modified Capabilities
- `dev-diary-macos-app`: daily visibility, settings preservation and missed-day continuity.
## Impact
Existing API shapes remain stable; optional fields in agent patches preserve current values. Old UI remains accepted. New capability gates new UI against older Core.
## Risks
Unexpected Markdown; stale client writes; historical replay must preserve confirmed content and avoid rolling summaries/Kanban.
## Open Questions
None.
