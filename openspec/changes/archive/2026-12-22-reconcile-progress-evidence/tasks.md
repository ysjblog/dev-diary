---
openspec_level: o2
template_version: owner-workflow/v1
change: reconcile-progress-evidence
reasons: material_decision, durable_shared_contract
---
# Implementation Tasks: reconcile-progress-evidence

## 中文摘要
先測再改，核對資料副本與畫面。
## Requirement Traceability
- Completion evidence → 1.1, 2.1, 3.1
- Session continuity → 1.2, 2.2, 3.1
## Test preparation
- [x] 1.1 Test inspection boundaries, failed tests, stale quotes and reported vs verified.
- [x] 1.2 Test two sessions, occupied changes, conflicts, manual decisions and evidence preservation.
## Implementation
- [x] 2.1 Implement completion evidence and overview.
- [x] 2.2 Implement continuity, compare and manual merge.
## Verification
- [x] 3.1 Run npm test, npm run build, Node 22 Core typecheck and tests, preview and independent QA.

## Open Questions

None.
