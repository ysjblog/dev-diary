# QA Black-Box Report

- Environment: 隔離 SQLite、假 CLI 子程序、實際本機 Core；無真實使用者資料或外部生成。
- Revision / HEAD SHA: `7108f17457762c6effa46beefaf67abe791116bf`，Owner 未提交候選工作區；未讀取實作或 diff。
- Timestamp: 2026-10-10，健康回應 captured_at `2026-10-10T07:51:06.432Z`。
- Target URL / public entry: `http://127.0.0.1:59103`；Core PID 3041，started_at `2026-10-10T07:50:02.705Z`。
- Test depth: Level 4 所要求的有界獨立黑箱驗證。
- Owner / QA Worker identity: `/root` / `/root/recovery_qa`。
- Independence method: 不繼承對話的不同 agent，只讀驗證包、驗收文件與公開介面；只寫本報告。
- Bounded lens used: 配額失敗、重啟冷卻、隔日補跑、日誌保留、動態模型參數、成功不重播。
- Result: PASS（本驗證包範圍）。

## Scenarios

- [PASS] 健康介面宣告 `scheduler.daily.provider-recovery-v1`；`ok:true`，契約版本 8。
- [PASS] 台北 2026-06-30 23:40 模擬配額耗盡：回傳 `failed`、日期 `2026-06-30`，固定安全訊息「AI_PROVIDER_UNAVAILABLE: Antigravity CLI 額度已用完，請等待額度恢復後重試。」；回應與 run row 均未包含 `secret_fixture_value`，未誤報登入失敗，所有更新數為 0。
- [PASS] 1 分鐘後建立新 scheduler 再 tick：`skipped`；失敗 run row 保留，child calls 維持 2 筆（models 1、generation 1），沒有新增呼叫。
- [PASS] 2026-07-01 10:00 台北補跑前一天：`success`，回傳與儲存日期均為 `2026-06-30`；更新 1 篇日誌、保留 1 篇 confirmed 日誌，`manual fixture keep` 逐字保留；rolling project summaries 更新與 attempted 均為 0。
- [PASS] 成功路徑實際假子程序 generation calls 全部使用動態 ID `gemini-9.9-fixture`，設定仍為 `Auto (Gemini)`；成功路徑共 6 筆 calls，含 3 次 models 與 3 次 generation。
- [PASS] 成功後 1 分鐘重新建立 scheduler 再 tick：`skipped`，日期 `2026-07-01`，訊息 `Daily scheduler run time has not arrived.`；舊成功列與日誌未變、calls 維持 6 筆，未重播成功紀錄。

## Evidence

依下列順序執行；每個 tick 後皆以 state 介面確認持久狀態與實際 child calls。所有 curl 結束碼均為 0。

```sh
git rev-parse HEAD
curl -fsS http://127.0.0.1:59103/api/health
curl -fsS -X POST http://127.0.0.1:59103/fixture/setup -H 'Content-Type: application/json' -d '{"mode":"quota","backlog":false,"now":"2026-06-30T15:40:00Z"}'
curl -fsS -X POST http://127.0.0.1:59103/fixture/tick -H 'Content-Type: application/json' -d '{"now":"2026-06-30T15:40:00Z","restart":true}'
curl -fsS http://127.0.0.1:59103/fixture/state
curl -fsS -X POST http://127.0.0.1:59103/fixture/tick -H 'Content-Type: application/json' -d '{"now":"2026-06-30T15:41:00Z","restart":true}'
curl -fsS http://127.0.0.1:59103/fixture/state
curl -fsS -X POST http://127.0.0.1:59103/fixture/setup -H 'Content-Type: application/json' -d '{"mode":"success","backlog":true,"now":"2026-07-01T02:00:00Z"}'
curl -fsS -X POST http://127.0.0.1:59103/fixture/tick -H 'Content-Type: application/json' -d '{"now":"2026-07-01T02:00:00Z","restart":true}'
curl -fsS http://127.0.0.1:59103/fixture/state
curl -fsS -X POST http://127.0.0.1:59103/fixture/tick -H 'Content-Type: application/json' -d '{"now":"2026-07-01T02:01:00Z","restart":true}'
curl -fsS http://127.0.0.1:59103/fixture/state
```

- 成功回應關鍵輸出：`status:success,date:2026-06-30,project_count:3,daily_diaries_updated:1,daily_diaries_preserved:1,project_summaries_updated:0,daily_diaries_fallback:0,daily_highlight_updated:1,error_message:null`。
- 成功遙測：daily_diaries `attempted:1,provider_success:1,preserved_confirmed:1,skipped_no_activity:1`；daily_highlight `attempted:1,provider_success:1`；project_summaries 全部為 0。
- Screenshots: 未執行 UI；依 Work Packet 由 Owner 獨立捕捉，避免干擾同時作業。
- Console errors: 不適用（API 黑箱路徑）。
- Network/API errors: 無 transport/HTTP 錯誤；配額案例的業務失敗為預期。

## Findings

本驗證包沒有失敗項目。冷卻時的提示為一般性 already-ran/running，並未明說冷卻；不影響本包驗收行為。

## Residual Risk

此結果只證明本機候選 Core 與隔離假 CLI 路徑；不證明已安裝版本、真實提供者配額恢復或正式排程。未獨立驗證 UI、舊 Core 設定阻擋、精確 3 小時/7 天邊界、多 runner 並行 lease、畸形 timestamp 或今日優先；上述更廣需求由 Owner 統整其餘 fresh evidence。HEAD 是基底 revision，報告不宣稱候選修改已提交。
