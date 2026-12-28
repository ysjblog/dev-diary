---
openspec_level: o1
template_version: owner-workflow/v1
change: remove-dev-diary
reasons: breadth_full_stack, durable_shared_contract
---
# Implementation Tasks: remove-dev-diary

## 中文摘要

先寫驗收測試，再拿掉後端的日記工作與畫面，最後驗證並更新文件。安裝到電腦上的 App 需另外經您同意。

## Tasks

- [x] 1.1 Add failing acceptance coverage (no diary provider call, highlight retry and late activity, pre-change day left alone, removed routes, UI tabs and Settings).
- [x] 2.1 Remove the Core diary work and update highlight completeness.
- [x] 3.1 Remove the UI surfaces and rename the agent picker.
- [x] 4.1 Run core tests with Node 22, `npm test`, `npm run build`, and a browser check.
- [x] 4.2 Update README and `docs/specs/MASTER.md`.

## Requirement Traceability

- `Development diary surfaces are removed`: tasks 1.1, 2.1, 3.1, verified by 4.1
- `Workspace read and app-owned write paths`: tasks 2.1, verified by 4.1
- `Scheduler and runtime lifecycle are fail-safe`: tasks 2.1, 3.1, verified by 4.1
- `Scheduler target date and lease time are independent and observable`: tasks 2.1, verified by 4.1
- `Failed AI generation has bounded durable recovery`: tasks 1.1, 2.1, verified by 4.1
- `Redacted exports and privacy boundary`: tasks 2.1, 3.1, verified by 4.1
- `Session-derived calendar projections use Asia/Taipei safely`: tasks 2.1, verified by 4.1
- `Date-scoped diary and AI draft recovery`: tasks 2.1, 3.1, verified by 4.1

## Verification

Core test suite on Node 22, `npm test`, `npm run build`, browser check of home, project page and Settings on a temporary database.

## Open Questions

None.
