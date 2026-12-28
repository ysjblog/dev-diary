# Claude Desktop 續跑後自動重開：測試案例

## Test Depth Route

- Level: 4（會關閉並重開使用者的 App，屬破壞性操作）
- Reason: 狀態機、持久化、外部程序控制、API 與 UI 契約同時改動
- Required verification: core / UI 全套測試、build、openspec strict、真實偵測器唯讀檢查、面板渲染
- Runtime smoke: REQUIRED（僅唯讀偵測器與隔離資料庫的面板）
- Black-box QA: OPTIONAL（真實重開只能在使用者同意、安裝後做一次）
- Safe environment: 測試用 `:memory:` 或暫存 DB，Desktop / 時鐘 / 程序查詢全部用假物件
- Safe test account / mock access: 不需要帳號
- Forbidden or destructive actions: 不得真的關閉或重開 Claude Desktop；不得寫入正式 DB；不重啟正式 runner
- Allowed skips: 真實重開一次（需另外同意）
- Residual risk: Desktop 狀態檔格式未公開；真實關閉 / 重開與背景排程環境的權限尚未在真機驗證

## Bug Pattern Coverage

- [x] 邊界值：2 分鐘閒置、5 分鐘關閉逾時、10 分鐘即將送出、90 秒緩衝、3 次重開
- [x] 畸形輸入：狀態檔壞 JSON、缺 entrypoint、未知 status、程序清單 / 閒置時間讀不到
- [x] 操作順序：寫 run row 先於送出；寫 quitting 先於關閉；先 advance 再 tick 再 evaluate
- [x] 狀態與歷史：runner 重啟於 quitting / opening、open 前後當掉、快速關再開開關
- [x] 契約產生且實際執行：API 欄位 → snapshot → 面板文字
- [x] 髒資料：舊版 v11 資料庫升級、舊 Core 沒有 `desktop_relaunch` 時面板隱藏

## 案例（對應 Delta Spec scenario）

- [x] waits for every resume to finish
- [x] resume check failed
- [x] resumes pause during a relaunch
- [x] relaunches once when safe
- [x] unknown means busy
- [x] quit is held back by Claude Desktop
- [x] long wait stays silent
- [x] relaunch is unnecessary
- [x] completion cannot be proved
- [x] runner restarts during a relaunch
- [x] reopen fails
- [x] switched off
- [x] status is visible
- [x] invalid setting
- [x] run tracking：PID 寫入、refused 刪除、缺 PID、busy DB、PID 重用、run row 寫不進去就不送

## 驗證紀錄（2026-12-13）

- `npm --prefix core test`（Node 22）：67 檔 689 項通過；`npm --prefix core run typecheck` 通過。
- `npm test`：123 項通過；`npm run build` 成功；`openspec validate --strict` 通過。
- 真實偵測器（唯讀）：Desktop 程序與啟動時間、任務狀態檔、程序清單、閒置時間皆可讀；閒置的終端機分頁不阻擋、分頁內執行指令會阻擋；排除檢查指令本身後沒有誤判的阻擋項；通知中文在背景環境不亂碼。
- 面板（隔離的暫存 DB 與假家目錄）：寬、窄畫面皆正常，開關寫入並清除等待狀態，無 console error。
- 未驗證：真實關閉 / 重開、LaunchAgent 環境的關閉與通知權限、安裝版。

### 獨立審查後的修正（2026-12-13）

O2 審查找出 3 個邊界缺陷，均先寫失敗測試（6 個）再修正：

- 安全檢查期間把開關關掉再打開，仍會要求關閉 → 寫入關閉決定前，確認該輪紀錄仍在。
- 重開步驟出錯時仍可能送出續跑 → 已記錄關閉時，該次 tick 直接結束。
- 關閉指令回覆遺失被當成拒絕，Desktop 可能關了卻沒重開 → 只有明確回覆 `false` 才算拒絕。

修正後：core 695 tests、typecheck、UI 123 tests、build 通過。

複審確認上述三項，另提出 2 項：

- 結束一輪時「刪紀錄」與「寫結果」分兩次寫入 → 已改為同一個 transaction（先有失敗測試）。最終 core 696 tests、typecheck 通過。
- 已知限制（不改）：重開階段若**一直讀不到** Desktop 是否在執行，3 次後記為 `reopen_failed` 並請使用者手動開啟，即使它可能已開著。重複 `open` 無害，訊息偏保守。
