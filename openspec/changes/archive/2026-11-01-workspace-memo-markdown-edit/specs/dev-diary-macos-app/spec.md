---
openspec_level: o1
template_version: owner-workflow/v1
change: workspace-memo-markdown-edit
reasons: [durable_shared_contract]
---
# Delta Spec: workspace-memo-markdown-edit

## 中文摘要

備忘錄留言在撰寫與編輯時提供 Markdown 預覽，顯示時安全呈現 CommonMark/GFM；複製時同時提供排版後 HTML 與原始 Markdown；既有留言可編輯、儲存或取消。

## Baseline

- Capability: `dev-diary-macos-app`。
- Current Feature Spec: `openspec/specs/dev-diary-macos-app/spec.md`。
- Current runtime: React Workspace in `src/App.jsx`; Core PATCH route in `core/src/server.ts`; write logic in `core/src/services/projectWrites.ts`; SQLite `comments` table in `core/src/db/schema.ts`.

## ADDED Requirements

### Requirement: Workspace memo comments support Markdown

The system SHALL let the user compose and edit Workspace memo comments as Markdown, show a live rendered preview while composing or editing, and render saved comments using CommonMark and GitHub Flavored Markdown. The system SHALL preserve the submitted Markdown source, including meaningful leading indentation and line breaks, in `comments.content`. Raw HTML in Markdown SHALL NOT execute or render as active HTML, and dangerous link protocols SHALL remain blocked by the Markdown renderer. Standard Markdown image syntax SHALL render normally; displaying a memo with a remote image MAY request that URL and disclose the reader's IP address and access time to the image host. Users SHOULD use only trusted image sources.

#### Scenario: Compose and read formatted memo content

- **WHEN** the user enters a heading, emphasis, a list, a fenced code block, a table, or a link while composing or editing a memo
- **THEN** the preview and saved card render the corresponding Markdown structure and the source text persists without trimming its meaningful formatting whitespace.

#### Scenario: Malicious embedded HTML and URL

- **WHEN** a memo contains raw HTML with an event handler or a `javascript:` link
- **THEN** no event handler or active HTML is rendered, and the dangerous link cannot execute.

#### Scenario: Render a remote Markdown image

- **WHEN** a memo preview or saved card contains a standard Markdown image with a remote URL
- **THEN** the renderer shows the image and the WebView may request the URL; this external request is part of the Markdown behavior and can disclose connection metadata to the image host.

### Requirement: Workspace memo comments can be copied with their format

The system SHALL expose a one-action copy control for each saved memo. When supported, the clipboard SHALL contain the exact Markdown source as `text/plain` and the safely rendered memo as `text/html`. If rich clipboard writing is unavailable, the system SHALL try to copy the exact Markdown source as plain text; if that also fails, the UI SHALL tell the user copying failed.

#### Scenario: Copy a formatted memo

- **WHEN** the user activates a memo's copy control
- **THEN** the clipboard's plain-text representation is the exact stored Markdown source and its HTML representation preserves the rendered heading, emphasis, list, code, table, and link formatting.

#### Scenario: Rich copy is unavailable

- **WHEN** the clipboard cannot accept an HTML/Markdown item but supports plain text
- **THEN** the system copies the exact Markdown source as plain text and confirms the copy.

#### Scenario: Clipboard access is denied

- **WHEN** both rich and plain clipboard writes fail
- **THEN** the system leaves the memo unchanged and displays a truthful copy-failure message.

### Requirement: Workspace memo comments can be edited

The system SHALL allow the user to enter edit mode for a saved memo, save changed content through the existing project-scoped PATCH route, or cancel without writing. An edit SHALL preserve the comment's tags, pinned state, and `created_at`, persist the Markdown source, and refresh `updated_at`. Empty, non-string, or over-5000-character edits SHALL be rejected without changing the stored row. The route SHALL continue to support existing pin-only PATCH requests.

#### Scenario: Save an edited memo

- **WHEN** the user edits a memo and saves valid Markdown content
- **THEN** the selected project's comment is updated and returned in the refreshed Workspace snapshot with its tags, pinned state, and creation time unchanged and its update time refreshed.

#### Scenario: Cancel an edit

- **WHEN** the user changes a memo and cancels editing
- **THEN** the editor closes and the stored comment remains unchanged.

#### Scenario: Reject invalid edit content

- **WHEN** an edit supplies empty, non-string, or over-limit content
- **THEN** Core returns a validation error and the original comment remains unchanged.

#### Scenario: Preserve pin-only updates

- **WHEN** the existing UI sends a PATCH request containing only `pinned`
- **THEN** Core changes the pin state as before without changing comment content.

## Impacted Readers and Writers

- Reader: `buildComments` in `core/src/services/projects.ts` and the Projects Workspace in `src/App.jsx`.
- Writers: create form and comment edit form in `src/App.jsx`; `PATCH /api/projects/:id/comments/:commentId` in `core/src/server.ts`; `updateProjectComment` in `core/src/services/projectWrites.ts`.
- Clipboard: browser/Tauri Clipboard API only; no remote service or project-file write.

## Compatibility and Migration

- No schema migration. `comments.updated_at` already exists. Add it to the project comment read model.
- Existing plain-text comments remain valid Markdown source; their stored values are not rewritten.
- Existing pin-only PATCH calls remain supported.

## Verification Mapping

- Markdown parse, safe rendering, and formatted clipboard: UI runtime cases in `doc/test/workspace-memo-markdown-edit.md`.
- Validation, update preservation, timestamps, project scoping, and pin-only compatibility: `core/test/projectWrites.test.ts`.
- Clipboard MIME and fallback behavior: `src/api/markdownClipboard.test.js`.
- Create/edit/preview/copy/reload/cancel workflows and hostile Markdown: desktop localhost smoke and independent black-box QA recorded in `doc/test/workspace-memo-markdown-edit.md`.

## Open Questions

- None. Clipboard representations and Markdown feature set are explicit above.
