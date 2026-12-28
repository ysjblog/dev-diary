# QA Black-Box Report

- Environment: 本機隔離記憶體資料庫；桌面瀏覽器 viewport 1440×900 CSS px。核心服務健康路徑 `/api/health` 直接回應 200，UI 的同源 API 請求透過本機代理存取 Core。
- Revision / HEAD SHA: `0bcf2221437d4d8ed1b26ef435037e3887aa67ab`
- Candidate digest / scoped manifest, checked before and after: 測試前後均為 `07bbd5ec32a6315f0866c93fccf74ead0baf9174e34f34bf78b3916172d7bf38`；15 個指定檔案的逐檔 SHA-256 全部符合清單。
- Timestamp: 2026-10-31 19:40–19:44 Asia/Taipei
- Target URL / public entry: `http://127.0.0.1:5189/`；Core 健康檢查 `http://127.0.0.1:4319/api/health`
- Access and environment scope (mock / authenticated test / installed / live): 安裝好的本機 Playwright CLI、localhost-only route、本機合成資料；無登入、無真實使用者資料、無實體剪貼簿。瀏覽器的 GET `/api/agents/detect` 以固定合成 `{"agents":[]}` 回覆。
- Test depth: Level 3；桌面 localhost smoke 與獨立黑箱驗收。
- Owner / QA Worker identity: Owner `/root`；QA Worker `/root/workspace_memo_qa`。
- Independence method: 由與實作者不同的 bounded subagent 在新瀏覽器 session `workspace-memo-qa-v5` 執行；未讀取實作 diff 或產品原始碼。
- Bounded lens used: 備忘錄新增、Markdown 預覽與呈現、雙格式複製、編輯取消與儲存、安全呈現、重新載入持久性及相關前端/API 健康。
- Result: PASS（僅限本報告所列的 v5 本機隔離 UI 範圍）
- If BLOCKED: 不適用。

## Scenarios

- [PASS] `create_and_preview` — 在「工作區管理 → Example Workspace → 備忘錄留言」輸入合成 Markdown。即時預覽及儲存卡片均顯示標題、粗體、兩項清單、圍欄程式碼及 GFM 表格；換行保留。
- [PASS] `safe_markdown` — 預覽與儲存卡片沒有由原始 `<img onerror>` 或 `<script>` 形成的元素，HTML 與 script sentinel 均未觸發；`javascript:` 連結在預覽中的 href 為空，且沒有執行旗標。未點擊該連結。
- [PASS] `rich_copy` — 點擊合成備忘錄的複製按鈕前，先以頁面內 `navigator.clipboard` mock 接管寫入。mock 收到的 `text/plain` 與完整 Markdown 原文（含空行及圍欄）逐字相同；`text/html` 含 `<h1>`、`<strong>`、`<ul>`、`<pre><code>` 與 GFM `<table>`，不含原始 HTML/script，危險連結的 href 為空。未讀寫系統剪貼簿。
- [PASS] `edit_cancel_save` — 將合成留言改成未儲存草稿後按「取消」，卡片仍顯示原內容；Network 沒有因取消產生 PATCH。再次編輯並儲存後，卡片顯示新標題、粗體與清單；建立請求回 201，更新請求回 200。
- [PASS] `persistence` — 重新載入頁面，再由畫面重入工作區管理、Example Workspace 與備忘錄留言頁籤；更新後的標題、粗體與清單仍存在，卡片顯示 Core 已儲存。
- [PASS] `runtime_health` — UI 載入、Workspace 與留言讀取、健康檢查均回 200；合成留言 POST 回 201、PATCH 回 200。沒有未處理 JavaScript 錯誤或相關 API 失敗。唯一 console error 是 localhost-only 政策攔截 Google Fonts 所產生的資源載入錯誤，見下方 Network 記錄。

## Evidence

- Screenshots: [最終畫面（1440×900）](/tmp/devdiary-memo-markdown-qa.png)。截圖顯示重載後的 Workspace 備忘錄頁與已保存的合成留言。
- Commands / artifacts: 使用 Playwright CLI 的 `open about:blank` → 安裝 route → `goto http://127.0.0.1:5189/` 順序；之後以 `snapshot`、畫面點擊/填寫、`reload`、`requests`、`console` 與頁面內 `run-code` 驗證。route 僅放行 `127.0.0.1:5189`、`127.0.0.1:4319`；GET `/api/agents/detect` 固定回傳空 agents。引導遮罩只透過本隔離瀏覽器的 `localStorage` 設定 `devdiary:onboarding-complete=true`，並重新載入一次；未執行引導設定或修改其他 key。
- Console errors: CLI 回報 4 則訊息、1 error、0 warnings。唯一 error 是 `Failed to load resource: net::ERR_FAILED`，來源為 `https://fonts.googleapis.com/...`；它是 route 阻擋的預期外部字型資源失敗，不是未處理 JavaScript 錯誤。
- Network/API errors: v5 共列出 144 筆瀏覽器請求：141 筆本機請求（140 筆 200、1 筆 201），另有 3 筆 Google Fonts 請求都因 route 回 `net::ERR_FAILED`；沒有任何非本機 2xx，也沒有失敗的本機請求。v5 導覽後、互動前已先檢查 Network，後續重載仍由相同 route 阻擋外部字型。合成留言 POST 回 201、編輯 PATCH 回 200；GET `/api/agents/detect` 是 route 提供的合成空 agents 回應，沒有呼叫主機 Agent 執行檔。

## Findings

- Severity: v5 沒有產品缺陷；有一項已修正的前次測試環境偏離。
- Reproduction steps: 先前 v3 曾在 about:blank 設定 page route，之後錯用 `open` 導覽產品；該命令重開瀏覽器並丟失 route。
- Expected: 所有非 localhost 請求都應由 route 中止，Agent 偵測只取得合成空清單。
- Actual: v3 的 Google Fonts 請求曾回 200，且首頁自動 GET `/api/agents/detect` 回 200；該輪不作為驗收證據。依 Owner 新封包建立獨立 v5 session，改用同頁 `goto`、先檢查 Network，字型請求均被中止，Agent 偵測改由固定空 agents mock 回應；本報告 PASS 僅依 v5 的新鮮證據。

## Residual Risk

- 這次只驗證隔離記憶體資料與桌面 localhost UI；已安裝版本、真實 Core 部署與正式使用者資料不在本報告範圍。
- 為驗收建立的合成留言留在隔離記憶體資料庫中，未刪除或修改任何 seeded comment。先前 v3 與本輪 v5 的測試留言均保留。
- Google Fonts 依安全限制未載入，因此截圖使用瀏覽器可用的字型替代；功能互動與 Markdown 呈現均已檢查。
- v3 的外部字型 200 與自動 Agent 偵測已如上揭露；不影響 v5 新 session 的安全路由與本次有限範圍結論。
