# Codex 續跑執行檔位置修復

## Root cause / scope

安裝版在額度恢復後觸發，但尋找的 Desktop 舊路徑已不存在，auto 設定沒有自訂路徑，兩個既有系統 fallback 也不存在，因此送出前回報 codex_cli_not_found。現在的 Desktop CLI 位於 App 的 Resources/codex-cli/bin/codex。這證明目前目錄不相容，不能推論每次更新必定搬動。

General known-bug repair：僅補齊既有 regular executable discovery，不改 queue argv、來源驗證、授權、重播或持久狀態契約。修復不補送真實聊天訊息、不重設消耗過的證據。

## Test Depth Route

- Level: 4；續跑是多次修復過的背景流程，執行檔選擇涉及子程序安全。
- Required verification: resolver regression、queue integration、完整 Core suite、Type、Build、安全與 diff review、Owner smoke、獨立 black-box QA。
- Allowed skips: 無 UI/Rust 改動，不重做畫面檢查；專案未配置 lint。
- Runtime smoke: REQUIRED；實際 resolver 找到本機 Desktop CLI 並僅執行 --version / queue --help。
- Black-box QA: REQUIRED；另一唯讀 agent 使用隔離可執行 fixture 驗證 resolver 到 dispatcher，及真實 CLI 唯讀 probe。
- Forbidden: 真實 queue/send、修改 Codex 檔案、重放已消耗事件、讀取憑證。

## Bug Pattern Coverage

| 類別 | 案例 |
|---|---|
| 新舊格式與優先順序 | 新版 bundled、舊版 bundled、自訂、fallback；bundled 優先 |
| 無效候選 | 不存在、非 executable、目錄、斷掉 symlink；最後回傳 undefined |
| 執行契約 | 選出的 fixture CLI 收到精確 queue argv、正確 CODEX_HOME，回條必須匹配 |
| 安全邊界 | 含空白路徑透過 execFile 執行，無 shell 插值；不新增任意 PATH 搜尋 |
| 狀態歷史 | 不更改 engine 重播政策；沿用完整 queue/engine regression |

## [x] 【function 邏輯】新版與舊版 Desktop 位置及 fallback
**範例輸入**：多個候選、一個可執行檔，或全部無效。
**期待輸出**：第一個有效 regular executable；bundled 優先於自訂；完全無效回傳 undefined。

## [x] 【整合流程】解析結果被真正執行
**範例輸入**：隔離含空白 fixture 路徑、固定測試 UUID、臨時 Codex home。
**期待輸出**：fixture 接收固定 argv 與正確 home、dispatcher 接受精確回條。

## [x] 【執行驗證】目前 Desktop 安裝位置
**範例輸入**：未設定自訂路徑的真實 resolver。
**期待輸出**：找到 Desktop CLI；--version 與 queue --help 正常；零真實訊息。

## Security review

保護資產是本機執行權與聊天訊息。新增固定 Desktop 候選，保留既有自訂路徑信任邊界與 executable/regular-file 驗證；下游 execFile 使用固定 argv、shell:false。允許已存在的可執行 symlink，拒絕目錄與斷鏈；檔案檢查與執行之間的本機替換風險仍由既有使用者檔案權限控制。無 auth、secret、external write 或產品授權規則變更。

## 驗證紀錄

- Red：新增 6 項測試中 3 項在修復前失敗，證明 bundled 多候選與真實執行流程缺口。
- 測試 fixture 初次整合使用 macOS /var alias，既有 canonical-store guard 正確拒絕；fixture 改用 realpath，不放寬產品防護。
- Green：新增 6/6；完整 Core 42 files / 447 tests 通過（Node 22，maxWorkers=2）。TypeScript、Vite build 與 git diff --check 通過。
- Owner runtime smoke：來源及簽章候選 App 的預設 resolver 均找到 Desktop codex-cli/bin/codex；--version 回報 0.160.0、queue --help 支援必要參數，零真實訊息。
- 安全檢查：差異只有固定候選清單與 string/array 正規化，regular executable 驗證未變；沒有新增 shell、PATH search、DB write 或派送重播。
- 獨立 QA：20/20 API assertions、5/5 候選 App 檢查通過；見 `codex-cli-layout-qa-report.md`。

## 安裝結果與限制

2026-10-04 23:38（Asia/Taipei）完成本機 App 修復：安裝前逐檔比對 core/src，只有 backgroundRunner.ts 與已驗證來源不同；複製現有 App 為候選、替換該資源、重新 ad-hoc 簽章，deep/strict 驗證通過。保留 `/Applications/DevDiary.before-cli-layout-20261004.app` 及 Application Support/DevDiary/backups/before-cli-layout-20261004.sqlite。未發布或重建公開 DMG。

安裝後使用 App 自帶 Node/tsx 重新載入 resolver，找到 Desktop CLI 0.160.0 且 queue --help 正常；Core 新 PID 的健康端點 ok=true、contract v8、verified_core_target 存在；LaunchAgent 為 running。兩筆註冊的 enabled/state/error/registration/update/evidence 欄位與安裝前完全相同，沒有補送真實訊息。既有 needs_attention 需要明確恢復處理，不會因安裝而自動重送。

原本的「找不到 CLI」已修復並在安裝版驗證；真實聊天接受要求、開始工作及下一次無人操作額度恢復仍未在本次測試，不作保證。未來內部目錄若出現未支援格式，仍可能需要更新候選位置；不能宣稱所有未來更新必定相容。

## VERIFICATION REPORT

Revision: source SHA-256 a04c12eeae56eba8b68fe7f40e28789368aafb9595dcb6dc346e2175048db859
Target: macOS installed DevDiary; local CLI discovery repair only
TestDepth: PASS — Level 4, Core 447/447
Build: PASS — Vite build, locally repaired signed App
Types: PASS — TypeScript noEmit
Lint: SKIPPED — repository has no lint script; diff whitespace reviewed
Security: PASS — fixed candidate paths, executable regular-file check, unchanged shell:false dispatcher
Smoke: PASS — source/candidate/installed resolver, CLI read-only probes, restarted Core and LaunchAgent
BlackBoxQA: PASS — independent 20 API assertions + 5 candidate checks
Diff: REVIEWED — exact resolver/test/documentation allowlist; unrelated screenshot WIP preserved
Overall: READY — path repair only; no real continuation messages sent
