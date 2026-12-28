---
openspec_level: o1
template_version: owner-workflow/v1
change: workspace-memo-markdown-edit
reasons: durable_shared_contract
---
# Change Proposal: workspace-memo-markdown-edit

## Outcome

Add Markdown authoring/rendering, one-click formatted copy, and edit/save/cancel for Projects Workspace memo comments.

## 中文摘要

Projects Workspace 的備忘錄留言可用 Markdown 撰寫、預覽與閱讀；每則留言提供一鍵複製，複製資料同時保留 Markdown 原文與呈現後的格式；使用者可編輯既有留言並儲存或取消。

## Why

備忘錄目前只能新增、置頂或刪除，內容以純文字顯示。使用者無法整理 Markdown 格式、複製留言，或修正文案。

## What Changes

- 為建立與編輯中的備忘錄加入 Markdown 即時預覽，並以 CommonMark 與 GitHub Flavored Markdown（GFM）呈現已儲存的留言。
- 為每則留言加入一鍵複製；剪貼簿的純文字格式保留原始 Markdown，HTML 格式提供排版後內容。
- 擴充既有留言 PATCH 寫入路徑以更新內容，保留標籤、置頂與建立時間，並更新 `updated_at`。

## Scope

- Included: Workspace 備忘錄留言的撰寫、預覽、閱讀、複製、編輯與 Core/SQLite 持久化。

## Non-Goals

- 行動版版面、檔案附件、共用/雲端留言、留言權限模型、Project Docs 或日記 Markdown 編輯器改造。

## Capabilities

### Modified Capabilities

- `dev-diary-macos-app`: 增加 Workspace 備忘錄的 Markdown 顯示、一鍵複製與編輯能力。

## Impact

- React Workspace、既有 Core PATCH endpoint 與 `comments` read model。
- `comments.updated_at` 已存在，無資料庫 schema migration；舊留言仍以原始文字儲存，讀取時直接當 Markdown source 呈現。
- UI 增加 `react-markdown` 與 `remark-gfm` 作為安全呈現依賴。

## Risks

- Markdown 可能包含惡意 HTML 或 URL。呈現時忽略原始 HTML，保留 renderer 預設危險 URL 過濾，不注入原始 HTML。
- 標準 Markdown 圖片維持正常呈現；顯示含遠端圖片的留言時，WebView 會請求圖片 URL，圖片主機可能得知讀取者 IP 與讀取時間。只使用可信圖片來源；本變更不加入點擊載入控制。
- rich clipboard API 可能在部分執行環境不可用；退回複製原始 Markdown 純文字，並在剪貼簿操作完全失敗時顯示錯誤。

## Open Questions

- None. Copy contract is resolved as rendered HTML plus exact Markdown source in plain text; when rich clipboard is unavailable, plain Markdown remains the fallback.

## Completion

- [x] Delta acceptance scenarios pass and required verification evidence is recorded.
