---
openspec_level: o1
template_version: owner-workflow/v1
change: consolidate-git-worktrees
reasons: durable_shared_contract
---
# Delta Spec: dev-diary-macos-app

## 中文摘要

worktree 的紀錄一律歸屬主專案：記住路徑、併回歷史、Git 分頁呈現 worktree 狀態。

## Baseline

Capability `dev-diary-macos-app`: `openspec/specs/dev-diary-macos-app/spec.md`

## ADDED Requirements

### Requirement: Worktree activity belongs to the main project

The system SHALL persist every linked worktree path it observes for a tracked repository and SHALL count supported CLI sessions run in a persisted or currently registered worktree path toward that repository, including after the worktree is removed. Sessions under `<root>/.claude/worktrees/` SHALL be counted even if the worktree was never observed. A worktree created and removed elsewhere between two scans is not recoverable. Project documents SHALL be read from the main working directory only.

#### Scenario: Worktree removed after it was observed

- **WHEN** a scan has observed a worktree and the worktree is later removed
- **THEN** a later scan still attributes its sessions to the main repository.

### Requirement: Existing worktree records are consolidated

When a previously tracked linked-worktree project row resolves to a tracked main project, the system SHALL in one transaction move its sessions, comments and Kanban cards, add its token usage to the main project's matching date, agent and model rows, and move its daily diaries and project summary only where the main project has none. A Kanban card whose title already exists on the main project, a conflicting diary or summary, and project documents SHALL remain unchanged on the hidden row. Consolidation SHALL be idempotent and SHALL NOT delete project rows. A row whose main project cannot be resolved SHALL remain unchanged.

#### Scenario: History moves once

- **WHEN** discovery runs twice over a tracked worktree row with sessions and token usage
- **THEN** the main project holds those sessions and the summed token usage exactly once.

#### Scenario: Conflicting diary is preserved

- **WHEN** both rows have a diary for the same date
- **THEN** the main project's diary is unchanged and the worktree diary is not deleted.

### Requirement: Git snapshot covers linked worktrees

The main project's Git snapshot SHALL report the uncommitted working-tree status of each linked worktree and SHALL draw recent commits from the main working directory and every linked worktree head, newest first, without mutating any repository.

#### Scenario: Unmerged and uncommitted worktree work is visible

- **WHEN** a worktree has a commit that is not on the main branch and an untracked file
- **THEN** the snapshot lists that commit and reports that worktree as having untracked changes.

## Impacted Readers and Writers

Writers: project discovery, scans. Readers: CLI log parser, Git snapshot, Git tab, daily scheduler.

## Compatibility and Migration

Additive table `project_worktrees`. The background worker requires Core to have created it.

## Verification Mapping

`core/test/gitWorktreeProjects.test.ts`, `core/test/gitStatus.test.ts`, `src/api/projects.test.js`.

## Open Questions

None.
