---
openspec_level: o1
template_version: owner-workflow/v1
change: consolidate-git-worktrees
reasons: durable_shared_contract
---
# Implementation Tasks: consolidate-git-worktrees

## 中文摘要

先寫失敗測試，再做歸屬、併回、Git 分頁，最後用資料庫副本比對總量。

## Requirement Traceability

| Requirement | Tasks |
|---|---|
| Worktree activity belongs to the main project | 1.1, 2.1, 3.1 |
| Existing worktree records are consolidated | 1.1, 2.2, 3.2 |
| Git snapshot covers linked worktrees | 1.1, 2.3, 3.3 |

## Tasks

- [x] 1.1 Add failing tests for all three requirements.
- [x] 2.1 Worktree activity belongs to the main project.
- [x] 2.2 Existing worktree records are consolidated.
- [x] 2.3 Git snapshot covers linked worktrees, including the Git tab.
- [x] 3.1 `npx tsc --noEmit -p core`, core `vitest run` (node@22), `npm test`.
- [x] 3.2 Run on a database copy: total sessions and tokens are unchanged, and a second run changes nothing.
- [x] 3.3 UI preview of the Git tab at desktop and narrow width.

## Verification

Tasks 3.1 to 3.3 must pass before archive.

## Open Questions

None.
