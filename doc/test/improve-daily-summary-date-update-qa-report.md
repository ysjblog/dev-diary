# QA Black-Box Report

- Environment: 已安裝的 `/Applications/DevDiary.app`，`CFBundleShortVersionString=0.1.5`；Core `http://127.0.0.1:4317`；SQLite 以 `sqlite3 -readonly` 查詢
- Revision / HEAD SHA: `b3d9c15b4a00c113e59be6d59f64d3d2fa141dc7`（目前工作樹 HEAD；安裝版 plist 沒有直接提供 Git SHA）
- Timestamp: `2026-10-16T00:12:46+08:00`
- Target URL / public entry: `http://127.0.0.1:4317`
- Test depth: Runtime smoke + bounded black-box QA；只讀、無分支，未執行任何寫入、provider 呼叫、Run now 或排程重播
- Owner / QA Worker identity: Owner：主對話 Agent；QA Worker：Sol（本對話）
- Independence method: 未讀取 Owner 實作結論或 diff；只依目前安裝版、localhost GET、目前 SQLite、程序、plist 與 LaunchAgent 狀態判斷
- Bounded lens used: Core 健康、每日排程設定與三類 telemetry、`2026-10-15` SQLite 結果、專案 3 正確日期篩選、目前 App/Core/LaunchAgent 與自然排程 provenance
- Result: BLOCKED

## Scenarios

- [PASS] 情境 1：以 `GET /api/health` 讀取 Core。HTTP 200；`ok=true`、`service=devdiary-core`、API contract version `8`、active storage 為 SQLite。`verified_core_target` 為 `http://127.0.0.1:4317`，runtime PID `85429`、`started_at=2026-10-15T16:07:51.957Z`，與現場程序一致。
- [PASS] 情境 2：以 `GET /api/scheduler/daily` 讀取每日排程。`enabled=true`、`timezone=Asia/Taipei`、`run_time_local=23:40`、`last_status=success`、`running=false`、`last_project_count=23`。三類 telemetry 分開且可對應：`project_summaries` 為 attempted 4 / provider_success 4 / date_only 19；`daily_diaries` 為 attempted 4 / provider_success 4 / no_activity 19；`daily_highlight` 為 attempted 1 / provider_success 0 / fallback 1。另保留 `fallback_categories=[provider_error]`，未把 highlight fallback 誇大成 provider 成功。
- [PASS] 情境 3：以 SQLite 唯讀查詢 `2026-10-15`。`daily_scheduler_runs` 有 1 筆，`status=success` 且 `completed_at` 非空；時間為 `2026-10-15T15:53:49.366Z` 至 `2026-10-15T16:03:52.988Z`。`daily_logs` 有 1 筆，`summary_status=ai_generated` 且摘要欄位非空；`project_daily_diaries` 有 23 筆且 23 筆 markdown 非空；其中 19 筆的 `fallback_report` 含 `no_active_session`。`PRAGMA integrity_check` 回報 `ok`。
- [PASS] 情境 4：使用修正後的正確請求 `GET /api/projects/3?range=custom&start=2026-10-15&end=2026-10-15`。HTTP 200；回應 `range_key=custom`、`start_date=2026-10-15`、`end_date=2026-10-15`、project id `3`；diary 僅 1 筆且日期為 `2026-10-15`，`status=ai_generated`、`fallback_report` 不存在、markdown 長度 `1522`。本次未使用前一輪錯誤的 `start_date/end_date` query 參數。
- [BLOCKED] 情境 5：目前 App/Core/LaunchAgent 均健康可觀察，但沒有足夠證據把 `2026-10-15` run 綁定到目前安裝版的自然 `23:40 Asia/Taipei` 排程。現行 `/Applications/DevDiary.app` executable mtime 為 `2026-10-16T00:07:28+0800`；Core PID `85429` 於 `00:07:51` 啟動；LaunchAgent runner PID `85649` 於 `00:08:06` 啟動。該 SQLite run 已於台北時間 `00:03:52.988` 完成，早於目前安裝版與 Core 啟動。`daily_scheduler_runs` schema 與 API 也未提供可核對的 `trigger_source`；目前 LaunchAgent `state=running`、`runs=2` 只能證明現在服務健康，不能回溯證明該歷史 run 由目前安裝版自然觸發。

## Evidence

- Screenshots: 不適用；本次是 API／SQLite／程序／LaunchAgent 黑箱驗證，沒有 UI 情境
- Commands / artifacts:
  - `plutil -p /Applications/DevDiary.app/Contents/Info.plist`：版本 `0.1.5`、bundle id `com.ysjblog.devdiary`
  - `stat`、`ps`：安裝版 executable mtime、Core PID `85429`、LaunchAgent runner PID `85649` 與啟動時間
  - `curl --http1.1 GET` `/api/health`、`/api/scheduler/daily`、`/api/projects/3?range=custom&start=2026-10-15&end=2026-10-15`
  - `sqlite3 -readonly`：schema、`daily_scheduler_runs`、`daily_logs`、`project_daily_diaries`、`sessions` 計數、telemetry 與 `PRAGMA integrity_check`
  - `launchctl print gui/$(id -u)/com.ysjblog.devdiary.background` 與 LaunchAgent plist 唯讀檢查
- Console errors: 未執行 UI console；本次範圍沒有 UI console gate
- Network/API errors: 三個指定 GET 均 HTTP 200；未送出 POST、PATCH、PUT、DELETE，未執行 Run now、provider、排程變更或任何 App/SQLite 寫入

## Findings

- Severity: High（自然排程驗收證據不足，阻擋完成宣告）
  - Reproduction steps: 讀取目前安裝版 executable mtime、Core health/runtime startup、LaunchAgent state，再以 SQLite 唯讀讀取 `2026-10-15` 的 `started_at/completed_at`；檢查 API 與 schema 是否有 trigger provenance。
  - Expected: 能把該日成功結果明確綁定到目前安裝版與自然 `23:40 Asia/Taipei` 排程，並排除舊 App、手動 Run now 或其他觸發來源。
  - Actual: 該 run 在目前 executable mtime 與 Core 啟動前已完成；現場可觀察資料沒有 trigger source。不能以目前 `last_status=success`、LaunchAgent 現在 running，或負面 log 缺席來補足歷史來源證據。

## Residual Risk

- 安裝版 plist 只提供版本 `0.1.5`，沒有直接提供 Git SHA；`b3d9c15` 是目前工作樹 HEAD，未能由安裝版本身建立一對一 revision 綁定。
- 排程總狀態為 `success`，但 `daily_highlight` 仍是 provider_success `0`、fallback `1`；三類 telemetry 已分開記錄，不能把整體 success 解讀成所有 provider 都成功。
- 本輪只做外部可觀察的 GET、程序／plist／LaunchAgent 唯讀與 SQLite 唯讀；沒有為了補 provenance 而重播排程或污染資料。未取得目前安裝版自然排程的 revision-bound trigger receipt 前，不可宣稱整體驗收 PASS。
