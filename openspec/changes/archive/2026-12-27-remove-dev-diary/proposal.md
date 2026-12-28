---
openspec_level: o1
template_version: owner-workflow/v1
change: remove-dev-diary
reasons: breadth_full_stack, durable_shared_contract
---
# Change Proposal: remove-dev-diary

## 中文摘要

「專案進度」已經能說明每個專案做到哪裡，開發日記與它重疊，所以拿掉開發日記。首頁的「AI Global Summary List（智能日記撮要）」保留。舊日記資料留在資料庫，只是不再顯示、不再新增。

## Why

Project progress already answers where each project stands. The user finds the development diary overlapping and asked to remove it, keeping the home-page AI summary.

## What Changes

The app no longer shows or writes per-project development diaries. The home-page AI summary and project progress keep working, and the daily run spends no AI quota on diaries.

- Included (removed): the 開發日記 tab (project summary, date diaries, editing, AI draft, search, date filter); the "AI 摘要狀態" card on the project page; scheduler generation of project summaries and date diaries, and their AI calls; the `project_diary` and `daily_diary_entry` prompts in Settings; the project-summary and date-diary result cards; the daily Markdown export; the Core routes that only served these.
- Included (renamed): the "Diary Agent" setting is kept, because the home-page summary and project progress use it, and its label becomes "AI Agent".

## Scope

- Included and excluded scope are listed in What Changes and Non-Goals. Your approval is needed for this spec, and separately for merging, pushing and installing the app.

## Non-Goals

- Not included: the home-page AI summary and its prompt; the daily schedule, progress reading and look-back; project progress; memos, tokens, sessions, docs, Git; the redacted full backup; deleting or migrating stored diary data.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-diary-macos-app`: removes the development diary.

## Impact

UI, Core routes and daily scheduler, the Feature Spec, README and `docs/specs/MASTER.md`. Fewer AI calls per daily run.

## Risks

See the design. The main ones are removing code the retained features share and changing when a day counts as incomplete.

## Open Questions

None.

## Completion

- [ ] Acceptance scenarios pass.
