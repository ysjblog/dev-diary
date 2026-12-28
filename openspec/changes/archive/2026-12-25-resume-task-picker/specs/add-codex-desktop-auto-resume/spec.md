---
openspec_level: o2
template_version: owner-workflow/v1
change: resume-task-picker
reasons: material_external_dependency
---
# Delta Spec: resume-task-picker (add-codex-desktop-auto-resume)

## 中文摘要

新增 Codex 任務下拉清單：只列使用者自己在 Codex Desktop 開、未 archive、尚未註冊、且紀錄檔尚未被壓縮的任務；讀不到清單時仍可貼連結。

## Baseline

Capability `add-codex-desktop-auto-resume`: `openspec/specs/add-codex-desktop-auto-resume/spec.md`

## ADDED Requirements

### Requirement: Registrable Codex tasks can be picked from a list

The system SHALL offer a read-only list of Codex Desktop tasks read from `state_5.sqlite` in each configured Codex root. A task SHALL be listed only when it is not archived, `originator` is `Codex Desktop`, `source` is `vscode`, `thread_source` is `user`, its id is a lowercase UUID, its `rollout_path` is an existing plain `.jsonl` file under that root's `sessions` or `archived_sessions`, and it is not already registered. Each item SHALL carry the id, a title and a project name. The title SHALL be the latest `thread_name` in `session_index.jsonl`, read from the last 4 MiB of that file, else the first non-empty line of the stored title, with control characters replaced by spaces, masked and at most 80 characters; an empty result shows the short id. A Claude worktree folder SHALL group under its main project, and folders under `~/Documents/Codex` SHALL form one group. The list MUST NOT write to Codex files, and selecting an item SHALL register through the existing deep-link registration with all its checks.

#### Scenario: Picking a task

- **WHEN** the user selects a listed task and registers it
- **THEN** the same registration as `codex://threads/<id>` with that title runs.

#### Scenario: Archived or agent-started task

- **WHEN** a thread is archived, or was started by Claude Code, a sub-agent, an automation or the CLI
- **THEN** it is not listed.

#### Scenario: Compressed session

- **WHEN** a thread's session file exists only as `.jsonl.zst`
- **THEN** it is not listed.

#### Scenario: One root cannot be read

- **WHEN** at least one configured root is readable and another is not
- **THEN** the tasks of the readable roots are listed.

#### Scenario: List cannot be read

- **WHEN** no configured root holds a readable `state_5.sqlite` with the required columns
- **THEN** the response says the list is unavailable, the panel says so, and deep-link registration still works.

## Impacted Readers and Writers

Readers: new Core list module, `CodexResumeColumn`. Writers: none new.

## Compatibility and Migration

Not applicable: no stored data changes. An older Core without the route leaves the deep-link entry usable.

## Verification Mapping

`core/test/codexDesktopThreadList.test.ts`, `src/api/codexResumeCandidates.test.js`, black-box QA of the panel.

## Open Questions

None.
