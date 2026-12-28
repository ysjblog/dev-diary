---
openspec_level: o1
template_version: owner-workflow/v1
change: consolidate-git-worktrees
reasons: durable_shared_contract
---
# Change Proposal: consolidate-git-worktrees

## 中文摘要

git worktree 不再是獨立專案。過去記在 worktree 專案上的紀錄併回主專案；未來 worktree 內的工作（含之後被刪掉的 worktree）也算在主專案；主專案的 Git 分頁顯示各 worktree 的狀態。

## Why

worktree 專案列已在清單中隱藏，但其 sessions、token、看板卡片跟著看不到；worktree 一刪除，尚未掃描過的位置就無法再歸屬；主專案 Git 分頁看不到 worktree 上未提交與未合併的工作。

## What Changes

- Persist linked worktree paths, consolidate existing worktree records, and extend the Git snapshot.

## Outcome

主專案的 session、token 明細、看板與 Git 狀態完整涵蓋它的 worktree。

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-diary-macos-app`: worktree activity, record consolidation and Git snapshot.

## Scope

- Included: 記住 worktree 路徑；併回歷史紀錄；Git 分頁各 worktree 未提交狀態與近期 commit。
- Not included: 讀取 worktree 內的專案 docs（docs 以主工作目錄為準，合併回主分支後自然出現）；重寫已存在的主專案 AI 日記與摘要；刪除任何 worktree 專案資料列。

## Non-Goals

- No reading of worktree documents, no rewriting of existing diaries, no row deletion.

## Impact

SQLite 新增一張表；一次性搬移既有資料列。部署前備份資料庫。

## Risks

- 搬移後無法只靠程式還原；以部署前備份還原。

## Open Questions

None.

## Completion

- [x] Acceptance scenarios pass.
