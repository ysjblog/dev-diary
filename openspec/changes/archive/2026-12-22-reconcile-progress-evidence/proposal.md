---
openspec_level: o2
template_version: owner-workflow/v1
change: reconcile-progress-evidence
reasons: material_decision, durable_shared_contract
---
# Change Proposal: reconcile-progress-evidence

## 中文摘要
把回報完成與驗證完成分開，修正跨對話重複與紀錄被隱藏的問題。
## Why
In the preview all ten grouped cards with a certain commit had later possible edits. A continuation can also strand earlier sessions on a hidden item.
## Outcome and Journeys
Review delivery reports, identify outstanding checks and continue the same change across sessions.
## What Changes
Recognise bounded read-only Git inspections and classify completion reports separately. Reuse occupied change cards and preserve merge evidence.
## Scope
Local progress only.
## Non-Goals
Local evidence and presentation only. No automatic historical repair, remote calls, schema change or relaxation of failed tests.
## Capabilities
### New Capabilities
- `reconcile-progress-evidence`: Local delivery and session continuity.
## Impact
Depends on the active unify-project-progress-tab change. Archive after its parent.
## Risks
Misleading reports and mistaken links. Preserve explicit confirmation and fail on conflict.
## Decisions and Completion
Verify with synthetic interactions and a read-only preview comparison. No target completion quota.

## Open Questions

None.
