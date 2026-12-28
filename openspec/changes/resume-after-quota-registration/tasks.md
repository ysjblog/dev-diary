# Implementation Tasks: Resume after quota exhaustion is registered

## 中文摘要
先確認不會重送，再寫測試、實作及驗證安裝版。

## Requirement Traceability
- Only post-registration quota exhaustion may trigger continuation: tasks 1.1–2.3.
- Consumed quota evidence survives target removal: tasks 1.1–2.3.
- Activation excludes old worker dispatch: tasks 1.1–2.3.
- Cross-application uncertainty is disclosed: tasks 1.1–2.3.
- Display pre-registration recovery readiness: tasks 1.1–2.3.

## Verification
Level 4: test matrix, failing tests first, targeted and full suites, build/type/security/diff checks, isolated runtime smoke and independent black-box QA.

## Open Questions
Resolve historical replay and activity-supersession rules with required reviewers before implementation.

## 1. Contract and test preparation
- [ ] 1.1 Resolve semantics, validate and independently review the O3 contract.
- [ ] 1.2 Write the Level 4 matrix and failing regression tests.

## 2. Implementation and verification
- [ ] 2.1 Implement eligible pre-registration recognition and durable consumed-evidence handling.
- [ ] 2.2 Verify reset timing, inventory limits and append during inventory, intervening activity, duplicate registration, crash, legacy migration and existing registrations; verify both warnings and the older-Core, inventory-unavailable and ready states in Settings > Automation beside registration.
- [ ] 2.3 Run independent runtime QA, build and required checks before authorized installation.
