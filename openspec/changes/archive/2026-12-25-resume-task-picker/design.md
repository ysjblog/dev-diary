---
openspec_level: o2
template_version: owner-workflow/v1
change: resume-task-picker
reasons: material_external_dependency
---
# Technical Design: resume-task-picker

## 中文摘要

Core 以唯讀方式打開 Codex 自己的任務清單檔，過濾後給畫面做下拉選單；註冊沿用原本路徑。

## Context

`ClaudeResumePanel.jsx` groups `claudeResume.candidates()` by folder. `CodexResumeColumn.jsx` takes a deep link and name. `POST /api/codex/desktop-resume/targets` validates the thread against session files. On 2026-12-25 `~/.codex/state_5.sqlite` table `threads` had `id, cwd, title, archived, source, thread_source, originator, updated_at`; Codex-plugin threads carried `originator='Claude Code'`.

## Goals / Non-Goals

Goal: pick a task instead of pasting it. Non-goal: any change to registration checks or dispatch.

## Runtime Path and Data Flow

- NEW `core/src/services/codexDesktopThreadList.ts`: `listCodexDesktopThreads(roots, registeredIds)` returns `{ available, candidates: [{ thread_id, title, project }] }`, roots from `resolveCanonicalActivityDataRoots('codex-cli', ...)`.
- Opens with `better-sqlite3` `{ readonly: true, fileMustExist: true }`, short busy timeout, one query, close. `session_index.jsonl` is read at most 4 MiB from the end.
- A thread is a candidate only when its `rollout_path` is an existing plain `.jsonl` file under `sessions` or `archived_sessions` of that root, matching what registration can read.
- A root that cannot be read is skipped; the rest are merged by thread id. `available` is false only when no root can be read.
- Title: control characters and whitespace runs collapse to one space, then truncation by code point. `session_index.jsonl` names outside the last 4 MiB are ignored in favour of the stored title.
- Project: the last folder name of `cwd`; a Claude worktree uses its main project, and everything under `~/Documents/Codex` forms one group.
- Candidates are sorted by project A→Z, newest first inside, capped at 300. Text is masked with `maskOrDrop`; an empty result shows the short id.
- NEW `GET /api/codex/desktop-resume/candidates`, behind the existing loopback host and browser origin middleware.

## Decisions

- The column loads the list on mount, every 15 seconds, and after register or delete. The fetch function lives beside the Claude one in `src/api/`, with its test.
- The select form uses the two-column layout; the fallback keeps the existing three-column form inside `<details>`, which opens when the list is unavailable. Tip and empty-state text no longer say pasting is required.
- UI: grouped `<select>`; submit sends `codex://threads/<id>` and the title to the unchanged register call. Deep-link fields move into a collapsed `<details>`.

## Contract Inventory

| Contract | Producer | Consumer |
|---|---|---|
| `{ ok: true, available, candidates[] }` (NEW) | candidates route | `CodexResumeColumn.jsx` |
| `{ deep_link, display_name }` | picker and fallback form | existing targets route |

## Execution Order and Failure Recovery

An open or query error drops that root only; no retry, the next 15-second load reads again.

## Migration and Rollback

No migration. Rollback is reverting the commit.

## Risks / Trade-offs

- Undocumented Codex file: covered by the unavailable state and the fallback.
- Read-only opening of a WAL database may create the `-shm` side file when Codex is closed; it changes no data.

## Security and Privacy

Read only, loopback only, titles masked, nothing stored or sent anywhere.

## Alternatives

- Parsing every rollout file: slow (thousands of files) and has no archive flag for Desktop.
- `codex` app-server listing: starts another process and couples the UI to its protocol.

## Open Questions

None.
