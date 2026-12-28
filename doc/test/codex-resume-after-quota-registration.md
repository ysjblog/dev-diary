# 額度用完後註冊：驗證規劃

## Test Depth Route

- Level: 4；額度解析、持久狀態與實際續跑是關鍵使用流程。
- Required verification: 測試先紅、核心完整測試、型別與建置、安全檢查、隔離實際執行及獨立黑箱驗證。
- Allowed skips: 無；正式帳號自然到期不能以合成測試取代，未發生時如實記錄。

## Bug Pattern Coverage

- [ ] Input normalization / aliases / format variants
- [ ] Boundary values / empty / null / malformed input
- [ ] Rule priority conflicts
- [ ] Negation / exclusion / opt-out / unlimited
- [ ] Contract generated and execution applied
- [ ] Operation order invariants
- [ ] Production-like dirty data
- [ ] Multi-condition combinations
- [ ] Security bypass mixed with normal input
- [ ] State/history/retry/refresh behavior
- [ ] Externally observable result, not only implementation detail

## Runtime Verification Route

- Runtime smoke: REQUIRED，隔離資料庫與合成 session，檢查真實 runner 與替身派送紀錄。
- Black-box QA: REQUIRED，由另一位獨立審查者在隔離環境執行。
- Safe environment or localhost command: 專用暫存目錄與臨時資料庫，命令待實作後記錄。
- Safe test account / mock access: 使用合成 UUID 與假 dispatcher；不使用真實帳號送出。
- Forbidden or destructive actions: 不修改使用者 Codex 歷史、正式資料庫或正式 LaunchAgent。

## [ ] 【整合流程】額度用完後才註冊
**範例輸入**：可證明啟用後才產生、尚未處理的結構化額度錯誤，恢復時間尚未到。
**期待輸出**：顯示等待時間；到期後只對正確任務送一次固定要求。

## [ ] 【狀態回歸】註銷後再註冊
**範例輸入**：同一額度事件已被 claim，隨後註銷並重註冊。
**期待輸出**：跨註銷紀錄仍存在，絕不重送該事件。

## [ ] 【資料邊界】舊事件、時鐘跳動與來源變更
**範例輸入**：啟用檢查點之前的事件、時鐘調整、檔案重寫、重複來源或無法完成盤點。
**期待輸出**：不靠事件時間單獨推斷新舊；來源或歷史不明時不派送。

## [ ] 【錯誤處理】後續活動與不完整事件
**範例輸入**：錯誤後出現新工作、使用者輸入、其他完成事件、未知事件或不完整尾行。
**期待輸出**：不得把前一個錯誤判為仍待續跑。

## [ ] 【狀態回歸】切換與中斷競態
**範例輸入**：舊工作程序仍在運作、盤點失敗、claim 後崩潰、檔案在 claim 前後追加。
**期待輸出**：舊程序未排空不可啟用；不確定的已 claim 事件不重送；最後一次檢查發現變化不得送出。

## [ ] 【前端元素】跨應用限制
**範例輸入**：外部 Codex 訊息佇列不可讀。
**期待輸出**：畫面說明此限制，不宣稱已確認外部佇列為空。

## [ ] 【整合流程】啟用後新增任務
**範例輸入**：完整盤點後新建唯一 session，開始時間晚於啟用，接著額度用完才註冊。
**期待輸出**：符合來源與防重送檢查時可續跑；舊 session 複製或時間不明時停止。
