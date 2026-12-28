---
openspec_level: o2
template_version: owner-workflow/v1
change: resume-task-picker
reasons: material_external_dependency
---
# Change Proposal: resume-task-picker

## 中文摘要

Codex 續跑註冊改成跟 Claude 一樣的下拉選單，按專案分組，不用再貼連結與打名稱。已 archive、由 Claude 開出的任務不列出。清單只放 Codex 尚未壓縮的任務（本機觀察約為一週內動過的）。Claude 選單不變。只改「怎麼挑任務」，何時送「繼續」完全不變。

## Why

Registering a Codex task requires copying a deep link and retyping its name. The Claude column already offers a grouped picker.

## What Changes

- Add a read-only list of registrable Codex Desktop tasks and a project-grouped dropdown that registers through the existing deep-link registration.
- List only tasks whose session file is still plain `.jsonl`; compressed (`.jsonl.zst`) tasks cannot be registered today and are omitted.
- Keep deep-link entry as a collapsed fallback.

## Scope

- Included: candidate listing, the Codex picker UI, Feature Specs, README.

## Non-Goals

Support for compressed `.jsonl.zst` sessions, registration validation, quota detection, dispatch, DevDiary database schema, and any write to Codex or Claude files.

## Capabilities

### Modified Capabilities

- `add-codex-desktop-auto-resume`: adds a task picker.

## Impact

New Core module and `GET /api/codex/desktop-resume/candidates`; `CodexResumeColumn.jsx`.

## Risks

- `state_5.sqlite` is an undocumented Codex file. If it is missing or its columns differ, the picker reports unavailable and the deep-link fallback still works.

## Decisions and Completion

- Material decisions: list only tasks the user started in Codex Desktop ; sub-agent, automation, CLI and Claude-started threads are omitted. On the user's machine on 2026-12-25, 27 of 1209 unarchived threads matched and 4 of those still had a plain `.jsonl` (the other 23, idle 8 days or more, were `.zst`). The Claude picker is unchanged: the user confirmed on 2026-12-25 that "Claude-started" meant only Codex sessions dispatched by Claude.
- Acceptance evidence: unit and route tests, black-box QA on a temporary Codex home, typecheck, build.

## Open Questions

None.
