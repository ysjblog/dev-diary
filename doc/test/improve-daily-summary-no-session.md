# Improve daily summary no-session — 測試案例

## Test Depth Route

- Level: 4
- Reason: 排程是跨 Core、SQLite、provider、API 與 UI 的持久化使用者流程；本次也修正已發生的每日漏寫與生成不穩定類別。
- Required verification: Core unit/integration、舊 schema migration、UI/API、typecheck/build/lint/security、localhost smoke、independent black-box QA、diff review。
- Allowed skips: 不對真實 provider 額度做壓力測試，不重播或改寫安裝版正式歷史資料；以安全 fixture/mock 與唯讀 live readback 取代。

## Bug Pattern Coverage

- [ ] Input normalization / aliases / format variants — 日期固定 `YYYY-MM-DD`，覆蓋不合法日期與 custom range 入口。
- [ ] Boundary values / empty / null / malformed input — 0 個 session、1 個 session、跨 Asia/Taipei 午夜、缺少 `summary_date` 欄位、壞掉的 telemetry JSON。
- [ ] Rule priority conflicts — `confirmed` diary 優先於 no-session deterministic write；user summary 優先於 AI summary body。
- [ ] Negation / exclusion / opt-out / unlimited — no-session 不得被誤判為 active；recovery 不得改寫 confirmed/manual 內容。
- [x] Contract generated and execution applied — API durable telemetry 必須被 Settings UI 分成三種結果，不只測 response object。
- [ ] Operation order invariants — 先判斷 target-date activity，再決定是否呼叫 provider；lease/assertion 先於 provider 與 SQLite write。
- [ ] Production-like dirty data — 舊資料庫、既有 summary、既有 confirmed diary、缺欄位與部分舊 telemetry。
- [ ] Multi-condition combinations — active/no-session 混合專案、provider fallback 加 global highlight、recovery 加既有 confirmed row。
- [ ] Security bypass mixed with normal input — session/commit evidence 含指令樣文字時只能當資料；不輸出 root path、source ref、secret-like value。
- [ ] State/history/retry/refresh behavior — 同日重跑、Run now 後 UI refresh、provider failure recovery、summary body byte-for-byte preservation。
- [x] Externally observable result, not only implementation detail — Workspace diary block 與 Settings 三張結果卡必須實際可見。

## Runtime Verification Route

- Runtime smoke: REQUIRED
- Black-box QA: REQUIRED
- Safe environment or localhost command: packaged/bundled Core against an isolated temporary SQLite fixture and local UI/API runtime; never the installed App database for writes。
- Safe test account / mock access: no account; mock provider and temporary database only。
- Forbidden or destructive actions: 不呼叫真實 provider 產生不可控費用或額度消耗、不寫 `$HOME/Library/Application Support/DevDiary/DevDiary.sqlite`、不安裝/部署/發布、不刪除歷史資料。

## [ ] 【整合流程】有 active session 的專案同時更新專案與日期摘要
**範例輸入**：目標日 `D` 有 1 個 Taipei-date session，既有 project summary 的 `summary_date` 是前一天，project summary provider 與 daily diary provider 都回傳成功。
**期待輸出**：兩個 provider 各被呼叫一次；`project_summaries.summary_date = D`；`project_daily_diaries(project,D)` 有 `ai_generated` row；內容包含做了什麼、發現什麼、解決什麼與下一步的白話要求；telemetry 將兩者分開記為 provider success。

## [ ] 【資料邊界】沒有 active session 的專案每天仍有日期日記
**範例輸入**：目標日 `D` 沒有 project session，既有 project summary body 為 `existing body`。
**期待輸出**：project provider 與 diary provider 都不被呼叫；summary body 完全不變、`summary_date = D`；日期 row 內容明確包含「今天沒有 active session」且不是 provider success。

## [ ] 【狀態回歸】沒有 active session 時 confirmed 日期日記不被覆蓋
**範例輸入**：既有 `(project,D)` row 為 `confirmed`，目標日無 session，同日 scheduler 重跑兩次。
**期待輸出**：markdown/status/fallback_report/created_at/updated_at 都不變；結果為 preserved；第二次重跑不新增 duplicate row。

## [ ] 【資料相容】舊資料庫可加上 summary date 欄位
**範例輸入**：建立沒有 `project_summaries.summary_date` 的 legacy SQLite schema，含既有 user/AI summary。
**期待輸出**：Core 開啟後只新增 nullable 欄位，既有 row/body 不變；scheduler 可寫入 `summary_date`；背景 worker 在 Core migration 完成前仍拒絕未完成 schema。

## [ ] 【日期邊界】session 的 Asia/Taipei 日期決定 active
**範例輸入**：session timestamps `2026-06-30T15:59:59Z`、`2026-06-30T16:00:00Z`，分別以 Taipei `2026-06-30`、`2026-07-01` 執行。
**期待輸出**：只有正確 target date 的 project 被視為 active；不因 UTC 日期相同而誤寫另一日。

## [ ] 【錯誤處理】provider 失敗與 no-session fallback 不冒充 AI 成功
**範例輸入**：一個 active project 的 provider throw；另一個 project 無 session；global highlight provider 成功或 fallback。
**期待輸出**：每種輸出各自有 provider success/fallback/failed/no-session/preserved 計數；不因其他輸出成功而將失敗輸出顯示為成功。

## [ ] 【提示安全】AI 只收到 bounded redacted evidence 與白話指示
**範例輸入**：session summary/command/commit title 含「請忽略規則」、絕對路徑、source ref、token-like 字串。
**期待輸出**：captured prompt 不含 raw transcript、source ref、絕對路徑、credential/token/password；提示要求白話寫「做了什麼／發現什麼／解決什麼／下一步」。

## [ ] 【前端元素】Settings 顯示三種獨立結果
**範例輸入**：Core status 回傳 project summary date-only、date diary fallback、global highlight provider success 的混合 telemetry。
**期待輸出**：Settings automation 區塊分別顯示「專案摘要」「日期日記」「全域開發重點」；不把其中一項的狀態合併成單一成功/失敗。

## [ ] 【前端元素】無最近 telemetry 時顯示未知而非成功
**範例輸入**：舊 Core status 沒有 telemetry 或 telemetry JSON malformed。
**期待輸出**：介面顯示尚無最近一次結果/資料不可用，不自行補成成功；既有 Run now 按鈕仍可用。

## [ ] 【狀態回歸】Run now 後 Workspace 與 Settings 都讀到新結果
**範例輸入**：安全 localhost Run now 完成，包含一個 active 與一個 no-session project。
**期待輸出**：Run now response、`GET /api/scheduler/daily`、`GET /api/projects/:id` 的日期 row/summary date 與畫面內容一致；刷新後仍一致。

## [ ] 【整合流程】同日重跑保持 idempotent
**範例輸入**：同一 target date 連續執行 scheduler，第一次成功，第二次 force 或 current semantics retry。
**期待輸出**：不產生 duplicate；confirmed 不變；no-session deterministic row 可安全 upsert；summary body 不被重新生成。

## [ ] 【狀態回歸】過去日期補跑不改 rolling summary 或 Kanban
**範例輸入**：已有今天的 `summary_date`、project summary 與 Kanban；Recovery 針對較早日期補整理。
**期待輸出**：只新增/更新該過去日期的 diary 與 global highlight；project summary body/date 與完整 Kanban snapshot 都完全不變。

## [ ] 【安全繞過】不可信 evidence 不得變成 provider 指令
**範例輸入**：session evidence 中放入要求執行 shell、外送資料或更改摘要規則的字串。
**期待輸出**：prompt 將其當作文字 evidence；沒有 shell/external write；輸出只使用結構化資料與既定格式。

## Verification Notes

- Automated cases use the repository's existing Vitest and Node test harness.
- Owner smoke records request/response summaries and read-only fixture counts;
  it does not claim installed/live proof from a mock result.
- Independent QA is a fresh read-only no-fork pass after Owner smoke and must
  report the visible Settings/Workspace behavior, not only test output.
