# 每日日誌完整性修復驗證

## Test Depth Route
- Level: 4；每日排程曾多次修正，這次涉及持久狀態、重試與日期邊界。
- Required verification: Core full suite、UI API suite、typecheck、build、SQL/confirmation/lease security review、isolated runtime Smoke、independent black-box QA。
- Allowed skips: 無 UI 修改，不要求畫面重拍；不呼叫真實 AI、不改 live DB、不安裝。

## Root Cause
- Core minute tick 與 hourly scan 獨立，可能先把尚未匯入 session 的專案寫成無活動。
- 原補跑只處理七天內 marked failure 或昨天完全無 row，success 永久擋住遲到資料。
- 原整天成功條件是任一 AI 成功，掩蓋其他輸出 fallback。
- Prompt override 後的 safety/retry 又要求四個 bullet，與使用者三段格式衝突。
- 10/5 當時缺少啟動原因仍不可證；修復可確認的缺漏恢復機制，不聲稱還原歷史根因。

## Bug Pattern Coverage
- [x] 日期邊界：30 日含邊界、31 日排除、當日優先、每 tick 一日。
- [x] 規則衝突：default/safety/retry/fallback 同為三段。
- [x] 狀態歷史：partial success、restart、成功保留、no-session 後匯入。
- [x] 髒資料：legacy/null/malformed telemetry、空成功正文、不相關 failure。
- [x] 操作順序：claim 內重查、global cooldown/live lease、寫入時確認保護。
- [x] 可觀察結果：資料庫正文與 provider 次數、API 狀態。
- Input aliases、negation、HTML/security bypass：本次無新輸入介面；沿用現有 suite。

## Runtime Verification Route
- Runtime smoke: REQUIRED；隔離 DB + 本機 stub AI，呼叫真實 scheduler/API。
- Black-box QA: REQUIRED；不同 no-fork reviewer 跑獨立 fixture。
- Forbidden actions: 生產資料修改、真實 provider 呼叫、安裝、push、merge。

## [x] 【狀態回歸】成功專案日記加失敗總覽，退避後只重跑總覽
**範例輸入**：project provider 成功，global provider 失敗，再建立新的 scheduler。
**期待輸出**：第一次 failed；三小時內零呼叫；之後不改成功日記或成功摘要。

## [x] 【整合流程】成功的無活動日，在遲到 session 匯入後補齊
**範例輸入**：先建立 no_active_session diary，再加入同日 session，翌日 tick。
**期待輸出**：只補該專案日期日記與需更新的總覽；其他成功日記、current rolling summary 與 Kanban 不變。

## [x] 【資料邊界】較早缺跑日期與完整日期
**範例輸入**：30/31 天前活動及缺 run、現有完整輸出、confirmed/manual output。
**期待輸出**：30 天含邊界可補，31 天不可補，完整/人工內容不生成不覆寫。

## [x] 【function 邏輯】提示詞、一次空回覆重試與備援皆三段
**範例輸入**：自訂三段 prompt、空回覆、停用 provider。
**期待輸出**：default/safety/retry 沒有四 bullet 指令；fallback 恰為達成/阻礙/下一步。

## Evidence
Automated: Core 517 tests, UI 90 tests, typecheck and Vite build passed. Fresh command receipt is recorded by the Owner in the ignored `.codex/qa-run.json`; independent runtime report follows in `repair-daily-log-completeness-qa-report.md`. No installed/live acceptance is claimed.
