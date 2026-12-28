# 每日摘要結果標籤黑箱 QA

- 結果：**PASS**（合成資料的 API 結果與 Workspace 顯示一致。）
- QA 身分：`/root/daily_summary_qa`，獨立唯讀檢查
- 修訂：`cb24c42ecf9127e993d47a5e403eabb724f9bfd6`
- 執行環境：本機 Vite `http://127.0.0.1:5173`，連至 Owner 啟動的合成記憶體 Core `http://127.0.0.1:4318`；未連正式 Core 或正式資料庫。
- Playwright CLI session：`daily-summary-output-stability-qa-isolated`；CLI 從核准的輸出目錄啟動。
- 報告更新時間：`2026-10-17 23:44:22 CST`

## 驗證結果

- **API：PASS。** `GET /api/projects` 回應 HTTP 200，包含三個合成專案：`Example Workspace`、`Example Agent Lab`、`Example Core`。`GET /api/projects/1?range=all` 回應 HTTP 200；專案為 `Example Workspace`，`metric_strip.summary_outcome` 為 `ai_generated`。
- **Workspace 顯示：PASS。** 工作區管理頁的 `Example Workspace` 指標列顯示「AI 摘要狀態」及「● AI 已生成」，與 API 結果相符。
- **Console：PASS。** Playwright CLI 回報 3 則訊息、0 errors、0 warnings；保存的 console 證據位於核准輸出目錄內。
- **網路：PASS。** 觀察到 80 個請求，全部為 GET：`127.0.0.1:5173` 有 78 個，`fonts.googleapis.com` 有 2 個。回應為 78 個 HTTP 200 與 2 個 HTTP 204。兩個 Google Fonts 請求在本機 route handler 攔截並以 204 回應，沒有對該網域實際送出請求；`fonts.gstatic.com` 沒有請求。沒有非 GET、其他主機或外部網路請求。
- **自動探測請求：** App 載入時自動送出 4 次 `GET /api/agents/detect` 至本機 Vite。Core 提供的 detector 是 no-op stub；QA 沒有按下探測、掃描或執行 provider 的控制項，也沒有呼叫 provider。
- **本機 onboarding 狀態：** 為略過首次設定畫面，依 Owner 明確指示只在此合成瀏覽器 origin 將 `devdiary:onboarding-complete` 設為 `true` 後重新載入。沒有執行設定、agent 偵測或掃描流程。

## 證據

- 截圖：[daily-summary-output-stability-qa.png](../../.codex/screenshots/daily-summary-output-stability-qa.png)
- 截圖 SHA-256：`a564419cee66c8da6283eeca39d2b2fc23fd18cadfdf2532805888331d108ac9`
- 截圖尺寸：`1280 × 720`；檔案時間：`2026-10-17 23:41:43 CST`
- Playwright CLI console 與頁面觀察輸出保存在 `output/playwright/daily-summary-output-stability-qa/.playwright-cli/`；此報告只記錄上述安全摘要，不收錄臨時 fixture 路徑或原始專案內容。

## 限制

本結果只適用於指定修訂、本機 Vite 與合成記憶體 fixture。它不證明正式 Core、正式資料、排程或任何 provider 的行為。此次沒有觸發掃描、排程、設定寫入或 provider 呼叫。


## Fresh Owner browser verification — 2026-10-18

- 結果：**PASS（本機合成 fixture 範圍）**；執行時間：`2026-10-18 00:21 CST`。
- 測試畫面：桌面 `1280 × 720`，本機 Vite + 合成記憶體 Core，Workspace 顯示「AI 已生成」，與 fixture API readback 一致；未連正式 Core 或資料庫。
- 版面：文件 scroll width `1280`，沒有水平溢出；卡片邊界無重疊，後續卡片可垂直捲動查看。
- 執行訊息：console errors `0`、page errors `0`。共觀察到 `39` 個 GET；`38` 個送往本機 Vite，另 `1` 個 Google Fonts 請求由 Playwright route 攔截並回覆 HTTP `204`，沒有實際送出外部網路請求。
- 截圖：[daily-summary-output-stability-qa-fresh-20261018.png](../../.codex/screenshots/daily-summary-output-stability-qa-fresh-20261018.png)，SHA-256：`667cdc34d7f618df2d06a134971e610f87b3106218f7fa0e7317caa60cdedc2d`，尺寸 `1280 × 720`。
- 限制：只證明此合成 fixture 的本機 API 與桌面畫面，沒有觸發掃描、排程、設定寫入或 provider 呼叫；不代表自然排程或正式資料行為。

## Independent fresh desktop black-box verification — 2026-10-18

- 結果：**PASS（本機合成 fixture 範圍）**；QA 由獨立唯讀工作者 `/root/daily_summary_ui_qa_clean` 執行，Owner 已檢視截圖。
- 執行環境：全新 Playwright CLI session 開啟 `http://127.0.0.1:5175/`，桌面 viewport `1440 × 900`；查看 `工作區管理` 中既有的 `Example Workspace`。只在此瀏覽器 origin 設定 onboarding 完成狀態，未呼叫 fixture Core 的獨立控制端點，也未操作掃描、儲存或其他寫入控制。
- 畫面：指標列同時顯示「AI 摘要狀態」與「AI 已生成」；文字未裁切或重疊。Owner 已人工確認畫面配置。
- Console：0 errors、0 warnings；另有 2 則 React DevTools 資訊訊息。
- API 請求：報告列出的 8 個 endpoint 共 25 次請求，全部為 localhost proxy 的 GET／HTTP 200；未發現非 GET API 請求。另有 50 筆靜態請求未逐筆列出，因此請求結論限於列出的 API 與頁面操作。
- 截圖：[daily-summary-ui-qa-clean-20261018.png](../../.codex/screenshots/daily-summary-ui-qa-clean-20261018.png)，SHA-256：`f5bfc1f3ba3bdc68e811c05cd7442dc5e179194041fa9e96f16c1731c0029245`，尺寸 `1440 × 900`。
- 證據限制：Worker 未讀 source/diff；本結果是指定頁面的執行觀察，不包含 source review。測試限定於隔離合成 fixture，不代表正式 Core、正式資料、provider、排程或已安裝 App 行為。
