# QA Black-Box Report

- Environment: macOS arm64；驗收對象為本輪精確 DMG，只讀掛載；未啟動 GUI，也未碰既有 App、資料庫或 LaunchAgent。
- Revision / HEAD SHA: `5d11384b7cd876bcb58475f2405e7e6dea50b737`。
- Candidate digest / scoped manifest, checked before and after: DMG SHA-256 `0c02e54df7600b32bda4bc70a5abc7ff6c7f9b116dbf470ba7e95559e8d03055`；相鄰 `.sha256` sidecar 內容為相同摘要與 basename。摘要在掛載前、Core 執行前及驗收後均一致。新增本報告前，候選 checkout 有 23 筆 dirty status；QA 未修改其他來源檔。本報告綁定精確 DMG，不宣稱這些未提交來源檔與 DMG 的對應關係。
- Timestamp: 2026-10-22 02:49 UTC。
- Target URL / public entry: 僅 `http://127.0.0.1:<ephemeral-port>`；無公開入口。
- Access and environment scope (mock / authenticated test / installed / live): 隔離 packaged runtime；臨時 HOME、全新 SQLite、隔離 runtime manifest、空 project roots、loopback only；無憑證、真實 Codex targets 或 AI provider。
- Test depth: Level 4 發布驗證中的獨立套件黑箱範圍。
- Owner / QA Worker identity: `/root` / `/root/devdiary_0_1_5_package_qa_recheck_2`。
- Independence method: 使用核准 Work Packet 的獨立唯讀 worker；未修改產品來源或測試。
- Bounded lens used: exact candidate DMG 的完整性、版本、版面、簽章、內含 Core 資源與隔離 Core API。
- Result: PASS（套件驗收範圍）；BLOCKED（完整安裝驗收）。
- If BLOCKED: 完整安裝驗收尚缺真正獨立的 macOS GUI 使用者／登入工作階段。未完成冷啟動、桌面 UI、LaunchAgent 安裝與回復。恢復條件是可在獨立 GUI session 中對同一 DMG SHA-256 執行驗收；不得用目前使用者工作階段模擬。

## Scenarios

- [PASS] DMG 完整性：`hdiutil verify` 回報 checksum VALID；檔案摘要及 basename-only sidecar 符合核准值。
- [PASS] 版本與版面：DMG 含 `DevDiary.app`、背景資源及 Finder 背景引用；Applications 捷徑指向 `/Applications`。Bundle version/build 均為 0.1.5，identifier 為 `com.ysjblog.devdiary`。
- [PASS] 簽章與資源：整個 app bundle 的 deep/strict 簽章驗證通過；簽章為 ad-hoc、sealed resources v2。6 個內含 Mach-O 檔案的簽章驗證均通過。找到包內 Node、tsx 與 Core entrypoint。
- [PASS] 隔離 Core smoke：只從唯讀掛載的 DMG 啟動包內 Node/tsx/Core；health API 回報 `ok=true`、contract v8、project roots 數 0。隔離 manifest 的 service、contract、loopback host、port 與 health runtime 身分一致。
- [PASS] 續跑隔離：resume API 回報 0 targets、`action_in_progress=false`；資料庫在 API 查詢前、查詢後與 Core 關閉後皆為 0 targets，所有 active lease 欄位皆為 NULL。
- [PASS] 清理：Core 以 SIGTERM 正常停止；manifest 移除、loopback listener 關閉、臨時 HOME/DB/manifest 清除、唯讀映像卸載。

## Evidence

- Screenshots: 不適用；未啟動 GUI。
- Commands / artifacts: `hdiutil verify`、唯讀 DMG mount、PlistBuddy bundle metadata、`codesign --verify --deep --strict`、逐一驗證內含 Mach-O 簽章、包內 Core 的 loopback GET `/api/health` 與 `/api/codex/desktop-resume`、隔離 SQLite 前後查詢。
- Console errors: 不適用；未啟動 GUI。
- Network/API errors: 未觀察到錯誤；只送出 loopback GET，未連外。

## Findings

- Severity: 套件範圍無產品缺陷；完整安裝 gate 為高風險未完成項。
- Reproduction steps: 對核准 DMG 執行唯讀驗證與簽章檢查；再以空白隔離資料啟動包內 Core，查詢上述兩個 loopback API，最後停止 Core。
- Expected: checksum、版本、簽章及 Core contract 符合候選契約，且沒有 resume target 或 active lease。
- Actual: 套件範圍符合預期。簽章為 ad-hoc、TeamIdentifier 未設定；Developer ID、notarization、Gatekeeper、安裝及 GUI 行為均未驗證。
- Harness note: 初次 smoke 的檢查器錯把 tsx launcher PID 當成 Core PID；整合重跑改以 runtime manifest 與 health 回報的 PID 相符且程序仍存活為準，最終通過。未將該檢查器錯誤列為產品缺陷。

## Residual Risk

- 此 PASS 僅代表精確 DMG 的套件及隔離 Core 範圍。它不代表已安裝、冷啟動、桌面 UI、LaunchAgent 安裝／回復或正式發布通過。
- ad-hoc 簽章不等於 Developer ID 簽章；此輪未測 Gatekeeper 或使用者安裝提示。
- 完整發布仍受獨立 GUI session 驗收阻擋；目前不得宣稱整體 release PASS。
