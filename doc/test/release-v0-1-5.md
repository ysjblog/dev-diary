# DevDiary 0.1.5 發布驗證

## Test Depth Route

- Level 4：release 驗證涵蓋資料升級、安裝檔、隱私、runtime、背景服務與遠端回讀。使用者已授權在隔離環境驗收，只有全部必需驗收通過後才依正式流程推送並發布上傳；不得碰目前使用中的 App、資料庫或背景服務。
- Required verification：Core/UI/Rust 全套、type/build、v0.1.4 schema 8 到候選 schema 10 的真實舊版資料庫升級、source/outbound privacy、DMG verifier、隔離 Core/UI health、獨立 package QA 與安全 closer、安裝背景服務回復驗收、source/DMG identity、remote asset checksum。
- Allowed skips：專案沒有已設定的 lint 指令；不執行真實 Codex queue 或 AI provider 登入。此次變更包含資料欄位與 provider 授權失敗處理，仍需 migration、假 CLI、隱私與安全驗證。
- Runtime smoke: REQUIRED，臨時 HOME、空白 SQLite、獨立 manifest/port；不讀取或啟動真實 Codex 註冊資料。
- Black-box QA: REQUIRED，另一唯讀 agent 驗證 exact candidate DMG。

## 目前驗收界線 — 2026-10-22

- 使用者已授權：隔離環境安裝驗收；只有驗收全部通過後，才依正式流程推送程式碼、建立 0.1.5 標籤與 GitHub Release，並上傳 DMG 與 checksum。若任何必需項目無法完成，交付更新後的本機候選包與明確阻擋原因，不建立公開 Release 或上傳。
- 不包含 force push、清空或改寫 GitHub 舊歷史、覆蓋既有標籤／Release／資產，也不安裝或取代目前正在使用的 `/Applications/DevDiary.app`。
- 隔離測試不得註冊到目前使用者的 `gui/<uid>` LaunchAgent 名稱空間，因現有背景服務已使用固定名稱。程式會在任何檔案或 launchd 寫入前確認 `HOME` 是目前 OS 帳號的家目錄，因此同一帳號下的臨時 HOME 會被拒絕；必須使用真正獨立的 macOS 帳號／GUI session 才能驗收背景服務。若沒有該環境，背景服務安裝驗收須標 `BLOCKED`，整體不得發布。
- 正式 GitHub Release 與資產上傳僅在完整 required gates 綠燈後進行。任何必要 gate `BLOCKED` 或 `FAIL` 都不會發布安裝包。

## 歷史證據（不可代替本輪）

- 2026-10-18 的 package QA 與舊 DMG digest 只適用於當時候選包，不可拿來通過本輪新打包、Core 路徑、LaunchAgent 或安裝驗收。
- 2026-10-06 的來源測試、UI smoke 與舊 O3 審查只代表當時 commit；本輪任何程式或包的變更都必須重新驗證。

## Bug Pattern Coverage

| 類別 | 驗收 |
|---|---|
| 版本一致 | npm/Tauri/Cargo/README/test/DMG/tag/Release 皆為 0.1.5 |
| 舊檔混淆 | output/release 新檔 checksum 等於本輪 DMG；保留但不用 0.1.1 |
| 來源與依賴 | locked npm ci，無未追蹤 bundle source，App source 對應 commit |
| 候選包依賴清理 | 不沿用 Tauri 複製的 node_modules；刪除後由 lockfile 全新安裝 production 依賴，檢查無測試／建置套件或 extraneous package，且保留 tsx 與 SQLite runtime |
| native build 工具 | node-gyp 11.5.0 與 Node headers 同取自 SHA-256 驗證過的 Node 22 歸檔；不執行未鎖版 npm exec，也不另外下載 headers |
| 隱私 | `git fetch` 後確認遠端 main，再用 `git rev-list --objects origin/main..HEAD` 列出所有待發布 commit blob，掃描 blob bytes、候選 source 變更、App 全部 bytes 和 notes；收據記錄 base/target/candidate commit、blob ids/count、scanner 版本及命中處置，並綁定 source tree digest 與 DMG hash |
| 安裝兼容 | App 不存在走 fresh-install；已有 DB 保留；LaunchAgent snapshot 可回復 |
| 舊版資料升級 | v0.1.4 schema 8 實際 fixture 升至 10；專案、摘要、日誌、日記、session 筆數和原文保留；中斷後可重試且欄位補值完整 |
| 安裝失敗回復 | launcher/plist 都先暫存與驗證；任何驗證或啟動失敗都保留舊檔、舊註冊與原載入狀態 |
| Core 資源定位 | 搬到隔離安裝位置後，Tauri resource lookup 或 app bundle 相對路徑都能找到包內 Core |
| 順序與重試 | 無覆寫 tag/asset、無 force、remote readback 後才 closeout |
| 真實輸出 | packaged/installed Core health、CLI probe、desktop 畫面；零真實續跑訊息 |

## [x] 【版本契約】先將固定版本測試改成 0.1.5，觀察 metadata 尚為 0.1.4 時失敗
**範例輸入**：releaseDistribution.test.js。
**期待輸出**：更新所有 metadata 後，跨檔一致性通過。

## [ ] 【整合流程】完整來源 gate 與全新 DMG
**範例輸入**：exact clean candidate commit、lockfile npm ci。
**期待輸出**：所有必要測試、build/type/privacy、package/verifier 通過。

## [ ] 【runtime smoke】DMG 內 Core 啟動
**範例輸入**：DMG 安裝副本、自帶 Node/tsx，臨時 HOME/DB/manifest/port，空 project roots；不提供任何 Core 路徑覆寫。
**期待輸出**：health ok=true、contract v8、matching runtime identity，無私人 DB 寫入；LaunchAgent 的 `HOME` 明確等於 App 的 HOME。若臨時 HOME 不屬於目前 OS 帳號，程式在任何 launchd 寫入前拒絕；只有真正獨立的使用者環境才能驗收安裝。

## [ ] 【資料升級】v0.1.4 資料庫升至 v0.1.5
**範例輸入**：從公開 v0.1.4 schema v8 建立、含既有 project summary、daily log、diary 與 session 內容的臨時 SQLite；另模擬欄位已加上但尚未 backfill 的中斷狀態。
**期待輸出**：schema version 10；projects、summaries、daily logs、diaries、sessions 的筆數與原文保留；新增 summary/outcome 欄位正確補值；中斷時 DDL、backfill 與版本更新全部回復，重試後成功且重開不重複改寫。

## [ ] 【失敗回復】LaunchAgent 安裝中斷
**範例輸入**：已有舊 launcher、plist、註冊連結與 loaded 狀態；新 launcher 語法或 plist 驗證失敗，或新服務無法啟動。
**期待輸出**：舊檔逐位元組保留，舊註冊與已載入服務恢復；不移除無關檔案；單元測試不得呼叫真實 launchctl。

## [ ] 【隔離安裝】DMG 冷啟動與背景服務
**範例輸入**：真實獨立 macOS 使用者／launchd GUI session、獨立 HOME 與空 DB、exact candidate DMG。
**期待輸出**：Core health、桌面 UI 與背景服務都可用；零 Codex 目標、零真實續跑訊息；卸載僅清除此次建立的隔離資源。
**限制**：目前使用者的 GUI launchd domain 有正式服務；同一帳號使用臨時 HOME 時，程式會在 launchctl 操作前拒絕，保護該正式服務。若沒有另一個獨立 GUI session，這一項記為 BLOCKED。

## [ ] 【獨立驗證】套件與安全 closer
**範例輸入**：exact candidate SHA、DMG SHA-256、獨立隔離 runtime。
**期待輸出**：版本、來源、簽章、Core、CLI 與安全邊界通過。

## [ ] 【安裝驗證】隔離副本與本機 DMG
**範例輸入**：從本輪 exact DMG 複製到 disposable Applications 位置；使用真正獨立的 macOS 帳號/GUI session、獨立 HOME 與空 SQLite。啟動前確認隔離資料庫沒有 Codex resume targets，且沒有 active lease；若無法確認，禁止啟動背景服務。
**期待輸出**：App 0.1.5 與內含 Core 可啟動；Core/UI/background service 可用；隔離資料庫仍無 eligible target/active lease 且零真實續跑訊息；本機交付 DMG SHA-256 與驗收來源一致。不得備份、開啟或比對目前使用者的 App、資料庫、註冊或 observer。

## [ ] 【發布回讀】Git 與 Release
**範例輸入**：origin/main、immutable v0.1.5、GitHub Release DMG/checksum。
**期待輸出**：候選 SHA 一致，下載 checksum 一致，舊版資產不變；closeout docs 可另行前進 main。

## [x] 【native addon 工具來源與本機 headers】
**範例輸入**：SHA-256 固定的 Node 22.23.1 Apple Silicon 歸檔，隔離副本中的 better-sqlite3。
**期待輸出**：從同一歸檔載入 node-gyp 11.5.0 與 Node headers，完成 arm64 native build 並由 Node 22 建立記憶體 SQLite；不得另抓 npm 工具或 Node headers。
**結果（2026-10-18）**：歸檔 SHA-256 符合 `ef28d8fab2c0e4314522d4bb1b7173270aa3937e93b92cb7de79c112ac1fa953`；隔離編譯產生 arm64 `better_sqlite3.node` 與 `test_extension.node`，Node 22.23.1 載入後 SQLite 3.49.2 的記憶體資料表讀寫通過。編譯有 4 個上游 C/C++ warning，沒有錯誤。完整 `.app`／DMG 打包、安裝與發布項目仍依上方未完成清單處理。

## Candidate source evidence — 2026-10-06

- Version regression: red with metadata 0.1.4 / expected 0.1.5, then UI 86/86 after synchronized metadata.
- Locked root/Core npm ci with Node22 completed. Core 447/447, Rust 24/24, UI86/86, typecheck/build/privacy/diff passed.
- Desktop UI Owner smoke at 1280x820 with isolated SQLite/manifest: connected Settings allowed Save; after terminating only isolated Core, Reload showed Core unavailable and Save disabled. Screenshots remain local under output/playwright; no settings submitted.
- Privacy audit: four outbound commits / 35 changed blobs had no machine identity or real secret. The exports test PEM-header string is a synthetic redaction fixture with no private-key material.
- Spec final closer approved four mandatory lenses against plan-2 matrix. Package QA, installation and publication remain pending.
