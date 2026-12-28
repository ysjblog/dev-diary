# improve-daily-summary-no-session：獨立黑箱 QA 報告

## 結論

QA VERDICT: PASS

獨立 QA agent 在不修改產品程式、不重啟服務、不 commit、push 或 deploy 的前提下，驗證了 active session、無 active session，以及 Settings 三種結果分開顯示的路徑。

## 測試環境

- Core 有 session：`http://127.0.0.1:44517`
- Core 刻意移除 project 1 當日 session：`http://127.0.0.1:44518`
- UI：`http://127.0.0.1:5173`，desktop viewport
- 目標日期：`2026-10-15`

## 黑箱證據

1. `GET /api/scheduler/daily`（44518）回傳：
   - `project_summaries.date_only = 1`
   - `daily_diaries.no_activity = 1`
   - `daily_diaries.skipped_no_activity = 1`
   - `project_summaries.attempted = 2`，無活動專案未被算入 AI 專案摘要呼叫。
2. `GET /api/projects/1?start_date=2026-10-15&end_date=2026-10-15`（44518）回傳：
   - `summary_date = 2026-10-15`
   - 日期日記標題為「今天沒有 active session」
   - Markdown 為 `## 2026-10-15 開發日記` 加上 `今天沒有 active session。`
   - `fallback_report = no_active_session`
3. Active-session path（44517）可讀到當日各專案的 `summary_date` 與日期日記；provider 不可用時顯示 deterministic fallback，未誤判為核心契約失敗。
4. Settings → Automation 可看到三個獨立區塊：
   - 專案摘要
   - 日期日記
   - 全域開發重點

## 剩餘風險

- 本次獨立 QA 使用既有隔離 scheduler 結果，沒有再次按 `Run now`，避免重複改動隔離資料。
- 單次 readback 未做歷史摘要正文的 byte-for-byte 比對；程式測試已涵蓋無 session 保留既有正文的寫入路徑。
- 尚未證明真實 macOS 自然排程在指定時間必然啟動；本次僅證明 Core 結果可讀、可持久化且 UI 可分開呈現。
