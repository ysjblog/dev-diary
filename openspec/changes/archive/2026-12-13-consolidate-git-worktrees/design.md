---
openspec_level: o1
template_version: owner-workflow/v1
change: consolidate-git-worktrees
reasons: durable_shared_contract
---
# Technical Design: consolidate-git-worktrees

## 中文摘要

用一張對照表記住「worktree 路徑 → 主專案」，掃描時讀它；歷史搬移放在專案探索的 transaction 裡。

## Context

`core/src/services/gitWorktree.ts` already detects linked worktrees; commit 8649b64 hides their project rows and reads registered paths from `.git/worktrees`.

## Goals / Non-Goals

Goal: the main project covers its worktrees' history and future activity. Non-goal: worktree documents and diary regeneration.

## Runtime Path and Data Flow

Global scan → `discoverProjectsFromRoots` → consolidation → `runManualScan` → `cliLogParser` → existing session and token writers.

## Contract Inventory

NEW table `project_worktrees`, NEW field `ScannableProject.worktree_paths`, NEW field `GitLinkedWorktree.working_tree_status`.

## Execution Order and Failure Recovery

Record paths, then move records, inside the existing discovery transaction; any error rolls both back and the next scan retries.

## Decisions

- NEW table `project_worktrees(path TEXT PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, first_seen_at TEXT NOT NULL)`.
- NEW `core/src/services/worktreeConsolidation.ts`: records paths from `linkedWorktreePaths()` and from tracked worktree rows (`.git` pointer → main root), then moves records. Called by `discoverProjectsFromRoots`.
- `scans.ts` passes recorded paths on `ScannableProject.worktree_paths`; `cliLogParser.ts` unions them with registered paths and the `<root>/.claude/worktrees/` prefix.
- `gitStatus.ts`: `GitLinkedWorktree` gains NEW `working_tree_status`; `git log` receives the worktree HEAD ids. The Git tab shows the status per worktree.

Alternative rejected: deriving everything from `.git/worktrees` on each scan loses removed worktrees.

## Migration and Rollback

Copy the SQLite database before first launch of the new build; rollback restores that copy with the previous app.

## Risks / Trade-offs

- Risk: token totals double counted on repeat runs.
- Mitigation: moved rows are removed from the source in the same transaction; covered by a repeat-run test.

## Security and Privacy

Read-only git commands; no new external access.

## Open Questions

None.
