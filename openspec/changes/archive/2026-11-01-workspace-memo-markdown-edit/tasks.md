---
openspec_level: o1
template_version: owner-workflow/v1
change: workspace-memo-markdown-edit
reasons: durable_shared_contract
---
# Implementation Tasks: workspace-memo-markdown-edit

## 中文摘要

先新增 Core/API/clipboard 驗收，再實作 Markdown 預覽、複製與編輯，最後依序執行自動化檢查、桌面 localhost smoke、獨立黑箱驗證與 O1 Owner self-check。

## Requirement Traceability

- Workspace memo comments support Markdown: tasks 1.1, 1.2, 2.1, 3.2.
- Workspace memo comments can be copied with their format: tasks 1.3, 2.2, 3.2.
- Workspace memo comments can be edited: tasks 1.2, 2.3, 2.4, 3.2.

## Verification

- `npm test` from the repository root for React UI/API tests.
- `npm test` and `npm run typecheck` from `core/` for comment write/API behavior and Core types.
- `npm run build` from the repository root for the production UI bundle.
- Run the documented desktop localhost smoke before independent QA; record the exact candidate revision, supported desktop viewport, screenshots, and observable results in `doc/test/workspace-memo-markdown-edit.md`.
- Run `openspec validate workspace-memo-markdown-edit --strict --no-interactive` and `spec_author_preflight.py --require-receipt` against the exact artifacts before the O1 Owner self-check.

## Open Questions

- None. The supported UI is desktop-only, rich clipboard has a Markdown plain-text fallback, and no database migration is needed.

## Ordered Tasks

- [x] 1.1 Add Level 3 acceptance cases and verification routes in `doc/test/workspace-memo-markdown-edit.md`.
- [x] 1.2 Add Core tests for exact Markdown source persistence, content edit validation, project scoping, updated timestamp, and pin-only compatibility.
- [x] 1.3 Add UI clipboard helper tests for rich formats, plain fallback, and failure; add a source-contract assertion for markdown controls if useful.
- [x] 2.1 Add the safe CommonMark/GFM renderer and live previews for create/edit forms; render saved cards as Markdown.
- [x] 2.2 Add one-action comment copy with HTML + Markdown clipboard representations and honest fallback/error toasts.
- [x] 2.3 Extend comment PATCH and read model for content editing while retaining pin behavior.
- [x] 2.4 Add inline edit/save/cancel controls and show changed timestamp without disturbing existing filters, tags, pin, or delete actions.
- [x] 3.1 Run Core/UI tests, Core typecheck, and production build; resolve any failures before runtime testing.
- [x] 3.2 Run Owner smoke on the desktop localhost flow, then independent black-box QA on the exact candidate revision and record screenshots/results.
- [x] 3.3 Run OpenSpec strict validation and Author Preflight; update this task list only for completed evidence and perform the O1 Owner self-check.
- [x] 3.4 Archive the Change after verification; reconcile the current Feature Spec and `docs/specs/MASTER.md`, then run strict current-spec validation and all-current Author Preflight.
