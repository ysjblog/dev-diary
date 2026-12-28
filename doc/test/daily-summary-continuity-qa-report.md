# QA Black-Box Report

- Environment: 隔離 synthetic Core / temporary SQLite；未接觸正式 4317、真實 provider 或使用者資料。
- Revision / HEAD SHA: 9d9d2eeea01975deb48d0a02027cace3eedf6ce7（工作目錄版本；未讀取產品 diff）
- Timestamp: 2026-10-11 15:00 初測；19:55 Asia/Taipei 重啟後完成剩餘 UI。
- Target URL / public entry: 初測 http://127.0.0.1:50373；Owner 重啟後 http://127.0.0.1:57251 / UI http://127.0.0.1:5177
- Test depth: Level 4 的 bounded independent black-box。
- Owner / QA Worker identity: /root / /root/continuity_qa
- Independence method: 獨立 agent，只讀驗收規格與真實 API/UI，未讀產品實作；Playwright session continuity-qa。
- Bounded lens used: 摘要可見性、設定省略欄位保存、跨午夜補回、手動更新。
- Result: PASS（原 packet 與補充失敗回應刷新情境；公開 API 無法獨立驗證自動防重跑，見限制）

## Scenarios
- [PASS] GET /api/dashboard?range=24h 回傳三筆：achieve「完成隔離驗證 2」、blocker「無」、next「確認摘要可見」，日期 2026-10-11。真實瀏覽器也顯示三筆。
- [PASS] PATCH /api/settings agents antigravity-cli 只送 reasoning=default，model 仍為 Auto (Gemini)。明確送 model=Gemini 2.5 Pro 生效，再送 Auto (Gemini)/high 恢復成功。
- [PASS] POST /fixture/midnight {} 回傳 success/date=2026-10-11、project_summaries_updated=0、project_drafts_updated=0、daily_diaries_updated=2、daily_highlight_updated=1、kanban_cards_updated=0；補回原日，沒有現在摘要或看板寫入。
- [SKIPPED] 自動成功列防重跑沒有合適公開 API；Owner 澄清 /api/scheduler/daily/run 是 manual force，fixture/midnight 會 reset，故不能用來獨立判定防重跑。
- [PASS] 重啟後於 General Settings 點儲存設定，GET fixture/state model 仍為 Auto (Gemini)。
- [PASS] Automation Run now 後切回 Dashboard（沒有 reload），marker 1→2；請求紀錄 POST /api/scheduler/daily/run=200，接著 dashboard all/24h 與 selected project GET 均 200，證明會重新讀取資料。
- [PASS] 第二次正常手動執行成功（已成功日仍允許手動重跑）；第三次用 Playwright route.fetch 完成 synthetic 寫入，再 fulfill HTTP 500 / fixture partial failure；UI 錯誤提示存在，Dashboard 仍不 reload 顯示完成隔離驗證 4。

## Evidence
- Screenshots: packet 指定可由 Owner 捕捉；本 Worker 使用瀏覽器 accessibility snapshots。
- Commands / artifacts: Python urllib GET/PATCH/POST；Playwright CLI session continuity-qa，1440x1000。
- UI snapshot: .playwright-cli/page-2026-10-11T07-00-17-258Z.yml 顯示三類摘要；page-2026-10-11T07-00-55-351Z.yml 顯示偏好設定且 Core port 50373。
- Console errors: 正常情境 0 errors / 0 warnings；注入 HTTP 500 後 1 個預期 resource error，0 warnings。
- Network/API errors: 正常流程 API 均成功；唯一 500 為刻意注入。初次續測服務已停止，Owner 重啟隔離 fixture 後解除。
- Tool limitations: CUA createBrowserTab 被 Worker external_write hook 拒絕；Owner 指定使用允許的本機 Playwright CLI，成功。CLI network 子命令不支援，改以 requests 成功檢視正常 API 清單。

## Findings
- Severity: 無已確認產品缺陷。
- 初次續測環境停止由 Owner 重啟解除，剩餘驗證皆完成。
- 新 UI snapshot：.playwright-cli/page-2026-10-11T11-55-11-557Z.yml（marker2）；page-2026-10-11T11-55-36-734Z.yml（失敗提示）；page-2026-10-11T11-55-38-278Z.yml（marker4）。

## Residual Risk
未驗證正式安裝版本、真實 provider、排程自然跨日或成功列自動防重跑；後者無合適公開測試入口，Owner 已明確澄清由自動測試涵蓋。新舊 fixture 皆同一未修改產品版本；本報告只證明隔離 runtime 的指定行為。UI 使用已讀 accessibility snapshot 操作，Owner 負責正式 screenshot receipt。原生 CUA 被 hook 阻擋，允許的本機 Playwright CLI 完成全部所需操作。
