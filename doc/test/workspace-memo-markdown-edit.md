# Workspace 備忘錄 Markdown、複製與編輯驗收

## Test Depth Route

- Level: 3
- Reason: UI workflow changes persist user input through an existing Core/SQLite contract; Markdown rendering and clipboard copy cross UI, API, and stored data boundaries.
- Required verification: focused Core/UI automated tests, Core typecheck, production build, desktop localhost smoke, and independent black-box QA.
- Allowed skips: mobile viewport checks are not applicable because the current product spec supports desktop only (768 CSS px and wider); schema migration tests are not applicable because `comments.updated_at` already exists.

## Bug Pattern Coverage

- [x] Input normalization / aliases / format variants — verify Markdown indentation and line breaks survive create/edit.
- [x] Boundary values / empty / null / malformed input — verify empty/non-string/over-limit edit rejection.
- [ ] Rule priority conflicts — Not applicable: no competing comment classification rules are changed.
- [ ] Negation / exclusion / opt-out / unlimited — Not applicable: this feature adds no opt-out or rule language.
- [x] Contract generated and execution applied — exercise PATCH and confirm the refreshed Workspace snapshot shows the saved Markdown.
- [x] Operation order invariants — validation and same-project ownership checks occur before mutation.
- [x] Existing row preservation — edit a comment and preserve tags, pin state, and creation time in Core/API tests.
- [x] Multi-condition content boundary — copy a saved Markdown comment and verify clipboard data is exactly the body source, without card controls or metadata.
- [x] Security bypass mixed with normal input — combine normal Markdown with raw HTML and a `javascript:` link; verify neither executes.
- [x] External side effect — render a remote Markdown image in the isolated browser; confirm the request is attempted but intercepted before it can leave localhost.
- [x] State/history/retry/refresh behavior — cancel an edit, save an edit, refresh/reload, and verify persisted content.
- [x] Externally observable result, not only implementation detail — intercept the page-local clipboard write and inspect both MIME representations; actual macOS clipboard paste was not exercised so the user's clipboard was not changed.

## Runtime Verification Route

- Runtime smoke: REQUIRED.
- Black-box QA: REQUIRED after Owner smoke passes.
- Safe environment or localhost command: local Core test database and desktop localhost app at 768 CSS px or wider; do not use production/user records.
- Safe test account / mock access: seeded local project comments and a disposable local Core database.
- Forbidden or destructive actions: do not edit or delete production comments; do not modify project files or Git state.

## Acceptance Cases

## [x] 【撰寫與顯示】新增與舊留言可預覽並顯示 CommonMark/GFM
**範例輸入**：標題、粗體、清單、圍欄程式碼、GFM 表格、連結，以及既有純文字留言。
**期待輸出**：輸入時可看到預覽；儲存後卡片顯示正確格式；SQLite 仍保存原 Markdown source、換行與有意義的開頭縮排。

## [x] 【安全呈現】一般 Markdown 混入 HTML 與危險連結不執行
**範例輸入**：`<img src=x onerror=alert(1)>`、`<script>alert(1)</script>` 和 `[點我](javascript:alert(1))`。
**期待輸出**：不產生可執行 HTML、不觸發事件，危險 URL 不可執行；一般標題與粗體仍正常呈現。

## [x] 【遠端圖片】Markdown 圖片維持標準呈現並揭露外連行為
**範例輸入**：在備忘錄預覽輸入 `![external beacon](https://tracker.invalid/pixel)`。
**期待輸出**：標準 Markdown renderer 產生圖片元素，瀏覽器會嘗試載入圖片 URL；本次使用隔離 route 截斷該請求，未連到外部主機。這會把讀取時間與連線來源資訊交給圖片主機，是已確認的低嚴重度隱私風險；不要把不信任的追蹤圖片放進備忘錄。

## [x] 【複製格式】一鍵複製提供原文與排版格式
**範例輸入**：包含標題、粗體、清單、程式碼和表格的備忘錄，按一次「複製」。
**期待輸出**：clipboard write 收到的 `text/plain` 完整保留原始 Markdown；同一次 rich write 的 `text/html` 含格式化結構；內容不包含標籤、日期、置頂或卡片操作。以隔離頁面內 mock 驗證 MIME 資料，不改寫使用者的 macOS 剪貼簿；實際跨 app 貼上未驗證。

## [x] 【複製降級】rich clipboard 不支援時保留原始 Markdown
**範例輸入**：模擬 `ClipboardItem` 或 rich write 不可用，點擊「複製」。
**期待輸出**：`writeText` 成功時貼上原始 Markdown 並顯示成功；所有寫入都失敗時顯示複製失敗且留言不變。

## [x] 【編輯持久化】儲存後保留其他欄位並在重新讀取後顯示
**範例輸入**：編輯一則已置頂且有標籤的既有留言，儲存新的 Markdown，再重新載入 Workspace。
**期待輸出**：新內容持久化並正確呈現；標籤、置頂狀態、建立時間不變；更新時間變更。

## [x] 【編輯取消】取消時丟棄未儲存內容
**範例輸入**：開啟編輯、修改內容，按「取消」。
**期待輸出**：卡片恢復原始內容；再次載入後仍是原文，Core 不收到修改請求。

## [x] 【資料驗證】無效編輯不改變原始留言
**範例輸入**：空白字串、非字串與 5001 字元 PATCH。
**期待輸出**：回傳 validation error；內容、標籤、pin、建立時間、更新時間都維持原狀。

## [x] 【相容性】既有 pin-only PATCH 和置頂/刪除操作繼續有效
**範例輸入**：對留言只送 `{ pinned: true }`，再測試取消置頂與刪除。
**期待輸出**：置頂行為與先前相同；內容不變；刪除仍只影響所選專案的留言。

## [x] 【畫面操作】桌面 Workspace 核心互動可用
**範例輸入**：在至少 768 CSS px 的 desktop localhost 開啟備忘錄，新增、預覽、複製、編輯、取消、儲存及重新讀取；保留既有置頂與刪除控制。
**期待輸出**：新增、預覽、複製、編輯、取消、儲存與重新讀取均依畫面操作完成；操作鈕可辨識，toast 反映實際操作結果。置頂／刪除相容性另由 Core/API 測試驗證，這輪 UI 沒有點擊刪除任何留言；本項不驗證未支援的 mobile layout。

## Security Review Result

- Surface: Markdown input/rendering, Core write API, local clipboard.
- Protected asset: local comment integrity and user trust in the rendered Workspace.
- Boundary: React/Tauri UI to same-user loopback Core API; content is stored in app-owned SQLite.
- Input: user-controlled comment source and PATCH body.
- Sink: SQLite `comments` and React Markdown rendering; clipboard writes only after explicit user click.
- Controls: project-scoped comment ownership check; bounded content validation; bound SQL parameters; exact browser-origin policy before route dispatch; `react-markdown` with `skipHtml`; default safe URL transform; no raw HTML plugin; clipboard failure does not mutate comment.
- Validation performed: React Markdown rendering uses `skipHtml` and its default URL transform; Core validates content and project/comment ownership before parameterized SQL mutation. Core tests cover invalid edit inputs, project scoping, content/timestamp/field preservation, pin-only compatibility, delete compatibility, clipboard fallback/failure, hostile Markdown, and browser-origin policy. Local Core probes returned 200 for the configured UI origin and 403 for an untrusted Origin, a cross-site request without Origin, and an untrusted comment POST. A hostile Markdown image produced an `<img>` element and triggered a browser request; the isolated Playwright route intercepted and aborted it before network access. Owner smoke and independent QA exercised the desktop localhost UI at 1440×900 using the app's seeded in-memory fixture and synthetic comments. The QA clipboard check intercepted page-local writes and inspected `text/plain`/`text/html`; physical macOS clipboard paste was not tested.
- Verdict: reportable low-severity privacy risk (P3) retained to preserve standard Markdown image rendering. Viewing a memo with a remote Markdown image contacts that image host and may reveal the reader's IP and access time. This feature does not add a warning or click-to-load control.
- Residual risk / proof gap: external image loads are confirmed by an intercepted local browser request, but no external request was allowed; the actual remote host response and installed/production behavior were not tested. Cross-app physical clipboard paste was not tested. The local API still trusts same-user native/CLI callers without browser Origin headers; this feature does not add a multi-user authentication boundary. A prior excluded QA attempt lost its localhost-only route and observed Google Fonts and automatic agent-detection requests return 200; the final independent run used a fresh session, blocked non-local requests, and mocked the agent-detection response. The v5 final report records this deviation and scope.

## Verification Run Results

- UI/API automated tests: `npm test` passed, 96/96. Core tests: `npm test` passed, 46 files and 522/522 tests. Core typecheck passed. Production build passed and transformed 296 modules. `npm audit --omit=dev` reported 0 vulnerabilities.
- Root-cause record: the first final UI/API run failed one release-source hygiene test because this QA report contained the local absolute path to the Playwright wrapper. I removed that machine-specific path; the focused test then passed 5/5 and the full UI/API suite passed 96/96.
- Earlier parallel Core run: two unrelated subprocess-probe tests exceeded their 3-second test timeout while Core tests, UI tests and build ran concurrently. The output does not prove the cause; concurrent resource load is a plausible factor. Both focused tests and a later isolated full Core run passed, including all 46 files and 522 tests.
- Runtime-verification root cause record:
  - Symptom: the first Owner browser launch displayed a Core-origin rejection and did not provide a valid isolated screenshot.
  - Reproduction: start Vite without `DEVDIARY_CORE_MANIFEST`, then open the local page.
  - Observed evidence: Vite uses `resolveCoreApiTarget()` for `/api` proxy requests. Without that environment variable, the helper selects its normal default Core manifest. The browser made read-only requests for dashboard, workspace, settings, health, scheduler, and project detail data. Its automatic scan request returned HTTP 403; no successful write or scan was observed.
  - Suspected cause and root cause: Vite and Core are separate processes; setting the isolated manifest only for Core does not change Vite's target. This was confirmed by the UI proxy reading the default local manifest.
  - Fix boundary: stop the first Vite process and browser; pass the same isolated manifest path to Vite; keep the seeded Core database in memory. No product code change was needed.
  - Verification and residual risk: the corrected proxy's `/api/health` response reported Core port `4319`; that process used `DEVDIARY_DB=:memory:` and deterministic `Example Workspace` seed data. The browser blocked every HTTPS request, mocked Agent detection, and returned 204 for automatic scan requests. No screenshot from the first session was saved; the fresh capture below is from the isolated run.
- Commit-hook root cause record: the first local commit attempt was rejected because the UI verifier searches a fixed list of known ports and does not include `5189`. The Vite server was listening from this exact worktree, but its port was outside that list. Port `5188` was free and recognized by the verifier; after moving the isolated Vite server there, the verifier identified this repository path and the proxy still reported the isolated Core on `4319`. No global hook or product code was changed.
- Owner UI capture: at desktop viewport 1440×900, I opened the seeded `Example Workspace`, entered and saved a synthetic Markdown memo, and visually confirmed the formatted heading, bold text, list, code block, plus copy/edit/pin/delete controls. The source-bound screenshot is `/tmp/codex-ui-shot-df89aa9b86f2.png`; the evidence manifest binds it to UI source digest `3e5c1c9da2035c44b0b895dc353ef9affb0bafd6f077067011a515e227246914`. The memo remained only in the isolated in-memory database.
- Lint: skipped because neither the root nor Core package defines a lint script.
- Candidate binding: product source/test digest remains `07bbd5ec32a6315f0866c93fccf74ead0baf9174e34f34bf78b3916172d7bf38` across Owner smoke, independent QA, and the security behavior check. Documentation and spec updates do not alter this product candidate.

## O1 Owner Self-Check

- Proposal outcome and scope match the three requested user-visible changes: Markdown authoring/display, copy with plain and rich formats, and edit/save/cancel.
- Each Delta Requirement maps to the implementation and an observable acceptance case. Core tests cover persistence/validation/project scoping/compatibility; UI tests cover clipboard formats and fallbacks; Owner smoke and independent QA cover the real desktop localhost workflow.
- Design matches the current UI, project-scoped Core PATCH, SQLite `comments` fields and clipboard flow. No schema migration or project-folder write is introduced.
- Security behavior is explicit: raw HTML is inert, dangerous link protocols remain blocked, external Markdown images keep CommonMark behavior with a confirmed P3 privacy risk, and the local Core's browser-origin boundary was probed. Production and non-browser local-process security are not claimed.
- All implementation and verification tasks are complete. The Change is archived, all three requirements landed in the current Feature Spec, `MASTER.md` is reconciled, strict current-spec validation passed 2/2, and all-current Author Preflight passed.
- Result: PASS for O1 author self-check. The active Change passed strict validation and Author Preflight immediately before this review. It is archived at `openspec/changes/archive/2026-11-01-workspace-memo-markdown-edit/`; the three requirements landed in the current Feature Spec, `MASTER.md` now reflects the feature and P3 risk, strict current-spec validation passed 2/2, and all-current Author Preflight passed.
