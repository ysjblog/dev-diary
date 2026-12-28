# Codex 執行程式恢復後重新監看

## 根因

2026-10-07 唯讀檢查證明指定任務仍註冊且啟用，但停在 10/04 的
`codex_cli_not_found`。執行程式路徑已修復，明確停用再啟用的恢復清單卻漏了此錯誤。
10/06 23:19（台北）中止事件包含 usage_limit_exceeded 與 10/07 04:00 重置時間；
10/07 07:38 已手動完成下一輪，因此修復 runtime 時不可補送歷史事件。
Codex 聊天未呈現錯誤屬上游 UI，這個 repo 無法改寫該聊天畫面。

## Test Depth Route

- Level: 4；額度續跑狀態與重播防護。
- 路由：General，已知本機 Bug；不變更派送、權限、外部寫入或 production contract。
- Required verification: repository/API 回歸、Core 全套、Type、Build、Owner smoke、獨立黑箱 QA、安全與 diff 檢查。
- Allowed skips: UI 截圖（無 UI 修改）、Lint（無專用指令）、真實傳送（目前已有完成回合，不應重播）。

## Bug Pattern Coverage

- [x] 舊錯誤恢復清單：找不到執行程式也可經明確 false → true 恢復。
- [x] enabled=true 本身、改名與其他任務不觸發恢復。
- [x] 未知派送結果與 quarantine 不可恢復。
- [x] 缺少 consumed evidence／有進行中動作不可恢復。
- [x] 保留 consumed evidence 與 cursor，不重播舊錯誤。
- [x] API 實際停用／啟用後讀取狀態，不只測 helper。
- 不適用：輸入正規化、排序與自然語言日期解析，均未修改。

## Runtime Verification Route

- Runtime smoke: REQUIRED，隔離記憶體 SQLite + localhost API。
- Black-box QA: REQUIRED，另一位唯讀 QA，僅安全測試資料。
- 禁止：真實 queue、傳送聊天、安裝／重啟 App、修改其他任務。
- 本機修復：SQLite backup、精確 thread/舊狀態/無 lease fencing；以已完成回合後的檔案末端為新的監看起點；保留其他註冊及歷史紀錄。

## [x] 【狀態回歸】執行程式修復後可恢復監看且保留證據
**範例輸入**：needs_attention/codex_cli_not_found，enabled=true，再停用、啟用。
**期待輸出**：只有 false → true 變 watching；consumed evidence 保持原值。

## [x] 【整合流程】API 停用／啟用與不確定結果的防護
**範例輸入**：隔離 API 的已知錯誤與未知派送結果。
**期待輸出**：前者恢復監看，後者仍需人工處理。

## Owner 驗證結果

- 新增回歸先紅：22 項中只有 codex_cli_not_found 恢復案例失敗；修正後 28 項 repository/API 通過。
- Core 42 檔／450 項通過；前端 API 86 項通過；Node 22.23.1 型別檢查與 Vite build 通過。
- Owner localhost smoke 通過；真正 Codex CLI 0.160.0 與 queue --help 可執行，未傳送真實訊息。
- Security：只擴充已知 pre-dispatch failure allowlist；SQL 仍參數化、需明確 false → true、clean global、consumed evidence、無 action／quarantine；不變更授權邊界。
- 本次只修復指定 runtime 註冊，先備份再以 transaction 及精確舊值 fencing 更新；以已手動完成回合的檔案末端為監看基準，未改其他任務、未清除防重播證據。
- 安裝版尚未納入這次 repository allowlist 修正；已安裝的 CLI discovery 是可用的。此區分代表目前指定任務已恢復，其他卡住任務仍不會被自動解除。
- 上游 Codex 聊天的錯誤顯示不屬本 repo，無法直接修改；read_thread 與原始 task_complete 都證明額度錯誤已保存。

## 獨立黑箱結果

- QA /root/recovery_qa，2026-10-07 07:42:38（台北），安全記憶體 API http://127.0.0.1:44319。
- 8/8 情境 PASS：三任務讀取、重複啟用不恢復、改名不恢復、明確停用再啟用恢復、其他任務隔離、不確定結果不恢復、quarantine 不恢復、缺少 runtime header 拒絕且無變更。
- Worker 未讀 implementation/diff；只操作隔離 API。Owner 綁定執行個體到 candidate source digest `a663b820b97b86ed194761232fa6c721b0570d8b650f930ec13dbafbeb57217f`；fixture PID 93608，started_at 2026-10-06T23:40:56.361Z。
- 真實安裝版 API 2026-10-07 07:42:45（台北）讀回指定任務 watching，last_error_code=null；其他兩個任務仍保留原狀態。

## VERIFICATION REPORT

- Revision: candidate SHA-256 a663b820b97b86ed194761232fa6c721b0570d8b650f930ec13dbafbeb57217f
- Target: source + safe localhost API；真實指定任務僅修復本機監看資料
- TestDepth: PASS（Level 4）
- Build: PASS
- Types: PASS
- Lint: SKIPPED（未定義 linter；diff whitespace 通過）
- Security: PASS（參數化、明確恢復、未知派送不恢復）
- Smoke: PASS
- BlackBoxQA: PASS（8/8）
- Diff: REVIEWED（精確三個程式／測試檔 + 本文件；原有截圖未動）
- Overall: READY（本機註冊修復及 source 修正）；安裝版納入新 source、真實下一次額度恢復自動啟動、上游聊天錯誤呈現仍未驗證。

## 2026-10-08 本機安裝更新

使用者同意更新後，將 d979f53 納入本機 0.1.5 修復安裝檔；本次不公開發布、不變更其他任務。

- Fresh 檢查：Core 450、前端 API 86、Rust 24、Type、Vite build、source hygiene 與 diff 通過。
- DMG SHA-256：6b799a52286e7f7806196e4e3224a6ce75d880a4908cc28427f66b96b9b0049c。保存在 output/local-updates/20261008-d979f53；既有 output/release 未覆寫。
- Owner packaged smoke：48 個 Core source 與候選相同、健康檢查及簽章通過、CLI 只執行 --version 與 queue --help。
- 獨立封包 QA：50 個來源／套件檔相同，2106 檔隱私掃描無命中；隔離 HTTP API 恢復與未知派送防護通過。App/root 版本 0.1.5，內部 Core 維持獨立 0.1.0。
- 安裝前以資料庫複本跑 eligibility probe：0 個可派送動作，無 lease；備份 App、SQLite、LaunchAgent 及註冊 metadata。
- 安裝時初次跨磁碟 rename 被系統拒絕，舊 App 尚未替換；改用 /Applications 同磁碟暫存，以可回復方式完成替換。資料庫與額外 App 備份均保留。
- 新 App 啟動後 Core pid=97714，started_at=2026-10-08T10:40:47.199Z；48 個 installed Core source 與 d979f53 逐 byte 相同，App deep/strict codesign 通過。
- 真實 SQLite 的全部 resume target 欄位與全域狀態在更新前後完全相同；指定任務 watching、enabled=true、last_error_code=null；其他任務保持原狀。未新增派送要求。
- 實際 GUI 重新載入後顯示 Core runtime 已連線；Automation 顯示「盤點 Git 未完成工作」監看中。初次 capture 尚在載入，後續實際畫面完成載入並確認狀態。
- 更新後 LaunchAgent state=running、pid=97948，使用 installed App Core；兩分鐘後註冊／防重播證據仍與更新前相同。
- 限制：本次沒有製造額度耗盡或對真實聊天送出續跑；下一次自然 quota reset 的實際開始仍未驗證。Codex 上游聊天錯誤顯示未修改。

### Fresh installed independent verification

2026-10-08 18:42:43（台北），/root/recovery_package_qa 只讀 installed 檔案／GET API／process 與 launchctl：48 source byte match、App 簽章、Core identity/存活 PID、指定 watching 與其他 target 保留、LaunchAgent installed Node/backgroundRunner/workdir 均 PASS。報告與 JSON 保存於同一 local-updates 目錄。

### 安裝驗證總結

VERIFICATION REPORT
Revision: d979f53cb0b3b3f17d29b37d4906a16b802bf4b2（可執行來源）
Target: 本機 0.1.5 修復 DMG、installed App/API/LaunchAgent
TestDepth: PASS（Level 4）
Build: PASS
Types: PASS
Lint: SKIPPED（repo 未定義 linter；diff check 通過）
Security: PASS（封包來源／內容／簽章；授權本機可回復替換；無真實傳送）
Smoke: PASS（隔離 package + 實際 installed API/GUI）
BlackBoxQA: PASS（fresh package 與 installed read-only）
Diff: REVIEWED（僅新增這份既有驗證文件的安裝證據）
Overall: READY（本機更新完成；自然額度恢復的下一次自動開始尚未實測）
