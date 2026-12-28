---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-summary-continuity
reasons: production_contract
---
# Implementation Tasks: Daily summary continuity
## 中文摘要
先審查與重現，再修正、驗證、打包並對帳。
## Requirement Traceability
Daily highlights tolerate generated Markdown structure -> parser/API/UI tests.
Agent preferences survive unrelated settings writes -> partial patch/persistence tests.
Failed AI generation has bounded durable recovery -> missing-yesterday and guard tests.
## Tasks
- [x] 1.1 Strict validation, author preflight and independent compatibility/rollout review with fresh closer.
- [x] 2.1 Define Level 4 cases and failing regressions.
- [x] 2.2 Implement parser, scoped settings, refresh and bounded catch-up.
- [x] 3.1 Run full Core/UI tests, type/build/security/diff and isolated smoke.
- [x] 3.2 Independent black-box QA and supported desktop capture.
- [x] 4.1 Package and reconcile/archive current specification; report installation boundary.
## Verification
Core npm test and npm run typecheck; root npm test and npm run build; actual safe API/UI runtime; package verification.
## Open Questions
None.
