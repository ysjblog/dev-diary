# Antigravity 認證失效停止重複呼叫

## Test Depth Route

- Level: 4
- Reason: 核心 CLI 認證流程、跨多個 scheduler surface 的狀態傳遞，以及已重複出現的登入提示。
- Required verification: Level 4 bug-pattern matrix、Core 全套測試、typecheck/build/lint/security/diff、隔離假 CLI API smoke、獨立黑箱 QA。
- Allowed skips: 不執行安裝版、不讀使用者 SQLite、不使用真實 `agy` 或互動登入；自然夜間排程另待觀察。

## Bug Pattern Coverage（2026-10-18；只勾選有新鮮證據的案例）

- [x] Input normalization / aliases / format variants：auth marker 大小寫及 stdout/stderr 位置變化。
- [x] Boundary values / empty / null / malformed input：空輸出、命令失敗與缺少分類資訊不應誤判為 auth。
- [x] Rule priority conflicts：quota 同時包含認證字樣時仍由 quota 分類優先；逾時錯誤只在已捕獲認證診斷時分類為 auth。
- [x] Negation / exclusion / opt-out / unlimited：quota、timeout、一般 provider error 明確不打開 auth circuit。
- [x] Contract generated and execution applied：runner 回報 auth 後，同一排程其後各表面實際不再呼叫 CLI。
- [x] Operation order invariants：每次 model discovery/generation 前先檢查 suppression。
- [ ] Production-like dirty data：尚無混合多專案、多表面與已確認日記的專門案例證據；本輪沒有讀取使用者資料庫，也不以其他情境替代這項證據。
- [x] Multi-condition combinations：預檢成功後才在實際生成遇到 auth，並驗證 fallback/telemetry。
- [x] Security bypass mixed with normal input：一般輸出含無關文字時仍不把它當 auth；原始 stderr 不落地。
- [x] State/history/retry/refresh behavior：第一次 auth 後同輪抑制、冷卻期抑制、冷卻後可重試、另一 gate 不受影響。
- [x] Externally observable result, not only implementation detail：隔離 API smoke 確認一個 auth 失敗後實際 fake CLI 呼叫數不再增加。

## Runtime Verification Route

- Runtime smoke: REQUIRED
- Black-box QA: REQUIRED
- Safe environment or localhost command: `core/test/support/providerRecoveryRuntime.ts`，只用 temporary SQLite 與 fake `agy`。
- Safe test account / mock access: 不需要帳號；假 CLI 模擬預檢成功與其後 auth failure。
- Forbidden or destructive actions: 不跑使用者排程、不讀使用者 DB、不登入、不安裝、不發布。

## [x] 【認證失效鎖定】預檢通過後生成遇到認證失效
**範例輸入**：假 CLI 的 health probe 回傳成功，第一個實際生成回報「not logged in」。
**期待輸出**：同輪後續摘要、日期日記、每日重點及 Kanban 不再產生 `agy` 子程序；各輸出沿用安全 fallback。

## [x] 【分類隔離】quota/timeout 不觸發登入冷卻
**範例輸入**：分別回報 quota、timeout、empty output、一般 CLI 錯誤。
**期待輸出**：不觸發認證 latch，保留各分類既有處理。

## [x] 【逾時與取消錯誤格式及已捕獲診斷分流】
**範例輸入**：驗證 Node 回報 `ETIMEDOUT`、`AbortError`、逾時終止訊號時的安全分類；分別提供已捕獲認證字樣、quota 與空診斷。另用假 CLI 和隔離 API 驗證健康預檢後、生成逾時前輸出認證字樣；單元測試驗證呼叫端取消子程序的路徑。
**期待輸出**：程序逾時且已捕獲認證字樣時只呼叫一次鎖定 callback，並回傳固定安全認證訊息；quota 仍優先分類為 quota；沒有已捕獲認證／quota 診斷時維持 timeout。呼叫端取消不開啟 auth latch；同一輪後續 API 輸出使用安全 fallback 且沒有額外 fake CLI 程序。所有訊息均不含原始輸出或假秘密字串。

## [x] 【預檢隔離】非認證 health preflight 不啟動長冷卻
**範例輸入**：隔離排程的 fake `agy` 在 health preflight 回報 quota；讀取一次基線後只呼叫一次 `POST /api/scheduler/daily/run`，確認安全失敗，再將 fake CLI 切換為成功，透過同一 gate 的一次 fixture retry 重新 probe。
**期待輸出**：排程保留原內容；公開結果的 `message` 或 `error_message` 含固定安全文字「Antigravity CLI 額度已用完」。回傳與保存的 telemetry 明確記錄 `fallback_categories` 含 `quota`、`provider_failures` 含 `{surface: preflight, category: quota}`，且不含原始 CLI 輸出。第二次 probe 會真的執行且成功，不受認證冷卻攔截。timeout 分類另由 gate 單元案例確認不會被快取成認證失敗。

## [x] 【認證標記一致】通用未登入文字
**範例輸入**：大小寫不同的 `not logged in` 分別出現在 stdout 與 stderr；另以同時含 quota 和 auth 字樣的輸出確認優先序。
**期待輸出**：兩個 auth 分類入口都回報 auth，錯誤只含固定安全診斷；quota 輸出仍分類為 quota。

## [x] 【狀態隔離】另一 gate 與冷卻過期
**範例輸入**：gate A 收到 auth failure；gate B 使用同一時間；A 冷卻期到期後再探測。
**期待輸出**：B 仍可 probe；A 冷卻內不 probe，冷卻期後可重新確認登入。

## [x] 【診斷安全】不保存原始認證錯誤
**範例輸入**：stderr 同時含認證字樣與假 token 字串。
**期待輸出**：fallback、telemetry 與持久結果只含固定分類/說明，不含假 token 或原始 stderr。

## Fresh Verification Evidence（2026-10-18）

- `cd core && npm test`：44 個檔案、505 個測試通過；`cd core && npm run typecheck` 通過；根目錄 `npm test` 90 個測試通過；根目錄 `npm run build` 通過。
- 隔離假 CLI API smoke：登入失效前共 4 次呼叫（`models`、`health`、`models`、`generation`），後續表面未再啟動 CLI，sentinel 未外漏。
- 獨立黑箱 QA 對「健康預檢成功、生成逾時時輸出認證失效」情境為 PASS；排程 API 回傳 fixture 預期的 HTTP 500，fallback 分類為 auth，後續摘要、每日日記、Kanban 與每日重點都沒有再觸發 CLI，原始診斷與假秘密未外漏。詳見 [獨立 QA 報告](antigravity-auth-timeout-qa-report.md)。
- `git diff --check` 通過。Owner 的來源到持久化輸出檢視確認登入錯誤只傳固定安全訊息；未設定獨立 lint 指令。
- 未執行安裝版或自然排程；目前執行中的安裝版尚未包含這次原始碼修改。
