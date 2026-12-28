---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-log-completeness
reasons: durable_shared_contract, material_decision
---
# Implementation Tasks: repair-daily-log-completeness

## 中文摘要
先驗證規格與測試，再實作、隔離驗證、獨立檢查及本地提交。

## Requirement Traceability
- Failed AI generation has bounded durable recovery -> 2.1, 3.2, 4.1.
- Three-section daily highlight generation -> 2.1, 3.1, 4.1.

## 1. Review
- [x] 1.1 Strict validation, Author Preflight and O2 focused independent logic/execution review.
## 2. Tests first
- [x] 2.1 Write Level 4 test matrix and failing tests for prompts, missing/late dates, partial retry, confirmation, cooldown, malformed metadata and date horizon.
## 3. Implementation
- [x] 3.1 Align default/safety/retry/fallback highlight format.
- [x] 3.2 Implement bounded concrete-hole reconciliation, per-output preservation and partial-failure reporting.
## 4. Verification
- [x] 4.1 Full relevant Core/UI tests, Type/build, security/diff review, isolated runtime Smoke and independent black-box QA.
- [x] 4.2 Sync/archive this change and reconcile MASTER; retain unrelated WIP.

Local exact-path commit is the delivery step after verification, not installed/live acceptance.

## Verification
Use bundled Node 22 for core vitest and tsc, UI node tests and Vite build; isolated local runtime with stub AI, never production DB.

## Open Questions
None.
