---
openspec_level: o2
template_version: owner-workflow/v1
change: resume-task-picker
reasons: material_external_dependency
---
# Implementation Tasks: resume-task-picker

## 中文摘要

先寫會失敗的測試，再做後端清單、畫面，最後黑箱驗收與文件。

- [x] 1.1 Failing tests: list filtering (including `.zst`-only omitted), title, grouping, partial and total unavailability (Codex picker requirement).
- [x] 2.1 Implement the list module and route; `npm test` passes in `core`.
- [x] 3.1 Implement the Codex picker with deep-link fallback, list loading and UI text; UI tests and build pass.
- [x] 4.1 Black-box QA on a temporary Codex home, desktop and narrow widths.
- [x] 4.2 Sync Feature Specs, README and MASTER, archive, commit.

## Requirement Traceability

| Requirement | Tasks |
|---|---|
| Registrable Codex tasks can be picked from a list | 1.1, 2.1, 3.1, 4.1 |

## Verification

`npm test` and `npm run build` at the root and in `core`, plus black-box QA.

## Open Questions

None.
