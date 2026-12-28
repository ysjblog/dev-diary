---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-ai-provider-recovery
reasons: production_contract
---
# Implementation Tasks: Daily AI provider recovery
## 中文摘要
先審查與建立回歸測試，再修正、自行實測及獨立驗證，最後對帳規格與安裝邊界。
## Requirement Traceability
Scheduler target date and lease time are independent and observable -> probe no-write and cancellation tests.
Scheduler and runtime lifecycle are fail-safe -> scheduler tests.
Automatic Gemini selection follows available provider models -> model runner/UI tests. Failed AI generation has bounded durable recovery -> scheduler/restart/lease tests. Safe diagnostics -> subprocess/probe/background tests.
## Tasks
- [x] 1.1 Complete strict validation, author preflight and compatibility/rollout review with fresh closer.
- [x] 2.1 Add Level 4 doc/test matrix and failing model, error and durable recovery cases.
- [x] 2.2 Implement automatic Gemini selection and safe diagnostics.
- [x] 2.3 Implement failed-provider completion and bounded date-preserving recovery.
- [x] 3.1 Run Core/UI tests, typecheck, build, security/diff review and actual local job/API smoke.
- [x] 3.2 Run independent black-box QA and desktop model-selector capture.
- [x] 4.1 Reconcile current specification and archive after all required candidate checks pass; report installed/live boundary separately.
## Verification
Core npm test and npm run typecheck; root npm test and npm run build; git diff --check; safe isolated runtime smoke and independent QA.
## Open Questions
None.
