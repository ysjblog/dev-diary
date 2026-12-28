---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-summary-output-stability
reasons: material_external_dependency
---
# Implementation Tasks: repair-daily-summary-output-stability

## 中文摘要

依序完成規格核准、測試先行、資料相容、Core 執行流程、API 顯示與新鮮驗證；不回放歷史 scheduler run。

## Requirement Traceability

- `Date-scoped diary and AI draft recovery` -> tasks 2.1-2.3 and 3.1-3.3.
- `Scheduler and runtime lifecycle are fail-safe` -> tasks 2.3-2.5 and 3.4-3.6.
- `No-session date visibility and outcome contract` -> `dev-diary-macos-app` date-scoped diary and scheduler lifecycle -> tasks 2.1-3.3.
- `Provider stability and Kanban load reduction` -> scheduler/provider recovery -> tasks 3.4-3.6.
- `Backup/read compatibility` -> redacted exports and local data boundary -> tasks 2.4-2.5.

## 1. Author and review gates

- [ ] 1.1 Run strict validation and fresh Author Preflight; bind current artifacts to review state.
- [ ] 1.2 Run the one O2 focused independent review; consume findings in one Owner fix pass.
- [ ] 1.3 Record Level 4 test cases and acceptance evidence before implementation.

## 2. Contract and migration tests first

- [ ] 2.1 Add tests for date-only heading refresh, unknown/manual markdown preservation, new no-session summary, and confirmed protection.
- [ ] 2.2 Add tests for outcome persistence/read-model labels and legacy-row inference.
- [ ] 2.3 Add tests for one global empty/timeout retry, no retry for auth/quota/unavailable, and deterministic fallback outcome.
- [ ] 2.4 Add tests proving Kanban AI is skipped for no-session projects and attempted for active projects.
- [ ] 2.5 Add schema/export/backup compatibility tests for additive fields.

## 3. Implement in dependency order

- [ ] 3.1 Add schema version and idempotent patches for `daily_logs.summary_outcome` and `project_daily_diaries.outcome`.
- [ ] 3.2 Thread outcome through domain types, project writes, scheduler writes, read models and exports.
- [ ] 3.3 Refresh only recognized summary-heading dates during ordinary no-session processing.
- [ ] 3.4 Skip inactive-project Kanban AI calls and expose skipped-no-activity telemetry.
- [ ] 3.5 Add bounded global retry and final fallback classification.
- [ ] 3.6 Update UI API labels and scheduler cards in plain Traditional Chinese.

## 4. Verification and closeout

- [ ] 4.1 Run focused Core tests, complete Core/UI type/build/lint checks, and the required security scan.
- [ ] 4.2 Run fresh localhost/API readback against the local Core and verify yesterday's DB rows remain untouched.
- [ ] 4.3 Run the required desktop-only black-box QA and screenshot evidence if UI source changes require it.
- [ ] 4.4 Review diff, preserve unrelated screenshot WIP, and report any missing evidence as NOT READY.

## Verification

Strict OpenSpec validation, Author Preflight, O2 review receipt, Level 4 contract/runtime tests, TypeScript/build/lint, security scan, localhost/API readback, desktop black-box QA and diff review.

## Open Questions

None.
