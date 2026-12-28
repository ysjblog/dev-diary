---
openspec_level: o1
template_version: owner-workflow/v1
change: workspace-memo-markdown-edit
reasons: durable_shared_contract
---
# Technical Design: workspace-memo-markdown-edit

## 中文摘要

在 React/Tauri Workspace 以安全 Markdown renderer 支援留言預覽與顯示，利用剪貼簿的純文字與 HTML MIME 保存原始語法與排版；既有 project-scoped PATCH 負責留言編輯與更新時間，不新增資料表。

## Context

- Current evidence:
- The current Feature Spec says the local user may edit comments through Core-backed UI at `openspec/specs/dev-diary-macos-app/spec.md:31`, but the actual comment route currently accepts only pin toggles. This Change makes the existing broad promise explicit and executable for memo content.
- `src/App.jsx` owns the Projects Workspace comment composer and cards. It currently renders `c.content` as React text and exposes pin/delete actions.
- `src/api/projects.js` already calls `PATCH /api/projects/:id/comments/:commentId` for pin toggles.
- `core/src/server.ts` routes that PATCH to `updateProjectComment`; the service currently accepts only `pinned` and checks that the comment belongs to the selected project.
- `comments` in `core/src/db/schema.ts` already stores `content`, `tags`, `pinned`, `created_at`, and `updated_at`; `buildComments` currently omits `updated_at`.
- Existing comments are capped at 5000 characters. The generic content helper trims input, which would remove Markdown indentation at the beginning; comment-specific validation must preserve the source while rejecting all-whitespace input.
- The UI package uses React 18 and has no Markdown renderer. Official `react-markdown` documentation describes safe React element rendering by default and supports CommonMark; `remark-gfm` supplies tables, strikethrough, autolinks, footnotes, and task lists. Do not enable raw-HTML rehype plugins or replace default URL filtering.

## Goals / Non-Goals

- Goals: faithful Markdown storage/rendering, one-action rich/plain clipboard output, persisted edit/cancel workflow, and preservation of existing pin/delete behavior.
- Non-goals: Markdown editing in other tabs, mobile presentation, attachments, image upload, cloud sync, and schema migration.

## Runtime Path and Data Flow

1. React captures comment source and renders a preview with `react-markdown` + `remark-gfm`.
2. Create sends source through the existing `POST /api/projects/:id/comments`; comment-specific validation persists exact source.
3. Save sends `{content}` to the existing scoped PATCH; Core validates before updating SQLite, then returns a fresh project snapshot including `updated_at`.
4. Copy reads the safe rendered fragment from the comment renderer and writes it with exact Markdown `text/plain`; fallback writes the exact source only.

## Decisions

- Use `react-markdown` and `remark-gfm` rather than a custom parser: the user requested correct Markdown display, and the React renderer follows a mature CommonMark pipeline without `dangerouslySetInnerHTML`.
- Preserve `text/plain` as Markdown source and add `text/html` as rendered output: Markdown-aware editors can retain source, while rich-text destinations can retain visible formatting. A plain-text-only fallback remains useful when rich clipboard support is denied.
- Reuse the PATCH endpoint rather than add a route; the comment ID is already checked together with its project ID, and no data migration is needed.
- Ignore raw HTML with `skipHtml`; do not enable `rehype-raw`, custom permissive URL transforms, or direct `innerHTML` rendering of input.

## Contract Inventory

- UI API: `PATCH /api/projects/:id/comments/:commentId`, body `{ content?: string, pinned?: boolean }`, requiring at least one supported field.
- Durable data: `comments.content` remains Markdown source; `updated_at` is already present and becomes visible on read.
- Read model: `ProjectComment` adds `updated_at: string`.
- Clipboard: rich item has `text/plain` exact Markdown and `text/html` from safe React-rendered nodes; plain fallback is exact Markdown.

## Execution Order and Failure Recovery

- Validate patch shape/content before opening the SQLite transaction; within the transaction verify project and comment ownership, then update fields and timestamp.
- Update and return a snapshot only after the write succeeds. Validation or not-found errors leave data unchanged.
- Rich clipboard write is attempted during the user's click; fallback uses `writeText`. Only report success after one write completes; otherwise report failure without touching the memo.

## Security and Privacy

- Trust boundary: local React/Tauri UI to the loopback Core API; Markdown content is user-controlled and persisted in local app-owned SQLite.
- SQL receives validated values through bound parameters and comment ownership is scoped to both project and comment IDs.
- React Markdown renderer creates React nodes, ignores embedded HTML, and keeps its default safe URL transform. No raw HTML injection or external Markdown service is added.
- Standard Markdown image syntax remains enabled. A remote image is requested by the WebView when its preview or saved memo is rendered; that request can reveal the reader's IP and access time to the image host. Use only trusted image URLs. This change does not add click-to-load consent.
- Clipboard intentionally exports the selected comment to the user's local clipboard after an explicit click. It does not send the content over the network.

## Migration and Rollback

- Not applicable: schema already has `updated_at`; no stored rows are rewritten. Reverting code restores the old UI and pin-only behavior while preserving existing data.

## Risks / Trade-offs

- `text/html` clipboard availability varies by WebView and target app; plain Markdown fallback is defined and tested.
- Markdown renderers and plugins can introduce unsafe behavior if configured carelessly; keep plugin set limited to `remark-gfm`, enable `skipHtml`, and retain default URL filtering.
- Remote Markdown images preserve standard rendering but create an automatic external request when viewed; this P3 privacy trade-off is confirmed in the isolated browser and disclosed in the acceptance record.
- Existing comments containing literal HTML will now display it as inert text/omitted HTML per renderer policy; content remains unchanged in SQLite.

## Open Questions

- None.

## Risks

- Risk:
- Mitigation:
