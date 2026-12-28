# DevDiary — 專案規格總覽

> Last updated: 2026-12-27
> Source of truth: `openspec/specs/`；`openspec/changes/` 只放尚未封存的工作。
> Legacy 文件位於 `docs/specs/legacy/`，僅供 provenance 查閱，不是 active contract。

## 專案摘要

DevDiary 是 local-first 的 macOS desktop app，將使用者明確設定的 Claude Code、Codex CLI、Antigravity CLI 開發紀錄整理成 sessions、token analytics、首頁每日撮要、project docs、comments、專案進度（取代舊 Kanban）與 read-only Git snapshot。React/Tauri 是顯示與互動層，Node.js/TypeScript Core Engine 是檔案、CLI、SQLite、scheduler、export 與安全邊界的唯一入口。

## 規格索引

| Capability | Feature Spec | 狀態 | 中文摘要 |
|---|---|---|---|
| DevDiary macOS development diary | [`openspec/specs/dev-diary-macos-app/spec.md`](../../openspec/specs/dev-diary-macos-app/spec.md) | current / migrated | 已實作的 desktop-only app、Core API、掃描、Dashboard、Workspace、每日撮要、scheduler、export 與隱私邊界的完整 current truth；窄於 768 CSS px 的 viewport 不在支援範圍。Workspace 備忘錄支援 Markdown、格式化複製與編輯；遠端 Markdown 圖片會自動載入並可能洩漏連線資訊。 |
| Codex Desktop multi-target quota auto-resume | [`openspec/specs/add-codex-desktop-auto-resume/spec.md`](../../openspec/specs/add-codex-desktop-auto-resume/spec.md) | current（2026-12-25 archive；同日合併 main 並安裝） | 從依專案分組的下拉清單（或貼 deep link）註冊多個 Codex Desktop 任務；只在註冊後的結構化額度事件且恢復時間已到時，背景以 `codex queue` 送固定「繼續」並開啟該任務；不確定一律停下待人工檢查；送出不保證 Codex 何時開始。 |
| Claude Code Desktop quota auto-resume | [`openspec/specs/dev-diary-macos-app/spec.md`](../../openspec/specs/dev-diary-macos-app/spec.md)（Requirement: Claude Code session auto-resume） | current（2026-11-09 archive） | 註冊 Claude Code Desktop 任務；額度用完停住且恢復時間（加 90 秒）已到，先以一次性小請求試探額度，確認恢復才用背景 `claude -p --resume` 送一次「繼續」；送出前會重查開關、任務與對話尾端；不確定一律停下待人工檢查，不自動重試。額度用盡時 CLI 輸出格式尚未實測，退回舊行為。 |
| Claude Desktop relaunch after resume | [`openspec/specs/dev-diary-macos-app/spec.md`](../../openspec/specs/dev-diary-macos-app/spec.md)（Requirement: Claude Desktop relaunch after a resume round） | current（2026-12-13 archive；尚未安裝、未做真實重開） | 一輪續跑全部跑完、Desktop 沒有工作且電腦閒置 2 分鐘後，正常關閉並重開 Claude Desktop 一次，讓畫面顯示新內容；不強制關閉、不重複要求、看不清楚就不動，可在面板關閉。Remote Control 需使用者自己重新連接。 |
| Project progress evidence | [`openspec/specs/reconcile-progress-evidence/spec.md`](../../openspec/specs/reconcile-progress-evidence/spec.md) | current（2026-12-22 archive；2026-12-23 合併 main 並安裝） | 進度卡片把「已驗證完成」和「只是回報完成、還沒核實」分開；回報完成但缺證據的卡片標成「回報完成，待核實」並列出缺什麼。同一件工作跨 session 延續時合併成同一張卡，衝突時整批不寫入。 |
| Look back on stalled progress | [`openspec/specs/look-back-stalled-progress/spec.md`](../../openspec/specs/look-back-stalled-progress/spec.md) | current（2026-12-25 archive；同日合併 main 並安裝，首次每日檢查尚未執行） | 每天首頁撮要成功寫完後，拿停住 7 天以上的卡片對照之後的對話；有原文為證才顯示完成，不需使用者操作。 |

## 進行中變更

| Change | 目的 | 狀態 |
|---|---|---|
| antigravity-auth-failure-latch | 既有 provider 認證失敗處理；保留為尚未封存工作，本次不代為結案。 | [Change](../../openspec/changes/antigravity-auth-failure-latch/proposal.md) |
| repair-daily-summary-output-stability | 既有摘要輸出穩定性工作；本次不代為結案。 | [Change](../../openspec/changes/repair-daily-summary-output-stability/proposal.md) |
| release-v0-1-5 | 發布新版、去識別化、安裝驗證與已合併分支清理。 | [Change](../../openspec/changes/release-v0-1-5/proposal.md) |
| focused-codex-monitor-reliability | 逐任務監看狀態要說實話（背景服務沒在跑或還沒處理就不顯示「監看中」），並讓一般服務故障能自動恢復；額度到期後的註冊另案處理。tasks 3/7 完成。 | [Change](../../openspec/changes/focused-codex-monitor-reliability/proposal.md) |
| resume-after-quota-registration | 額度用完後才註冊的任務也能接續：註冊時辨識仍未處理的額度錯誤，處理紀錄跨註銷保存以免重送。tasks 0/5，尚未實作。 | [Change](../../openspec/changes/resume-after-quota-registration/proposal.md) |
| unify-project-progress-tab | 唯讀進度摘要及自動更新工作看板，日記獨立分頁；含分組失敗處理、待確認原因、以 commit 為主的完成判斷。2026-12-23 已合併 main 並安裝。tasks 38/41；測試結果不明與修改紀錄不全改為提醒、不再擋完成（2026-12-24 已合併 main 並安裝）；看板改為一句結論加「正在做／停住了／只剩收尾」分欄、每張寫明還差什麼、超過 30 天沒動的收合，進度改為每天讀取一次（2026-12-24 已合併 main，未安裝）；剩文件更新與封存。 | [Change](../../openspec/changes/unify-project-progress-tab/proposal.md) |

舊 Delta 的「後續」段落已由後續 commit 覆蓋，或是明確 deferred/non-goal；它們不會被假裝成 active work。

## 目前架構

- Desktop shell：Tauri；UI：React；Core：Node.js / TypeScript。
- Core ↔ UI：loopback-only Local HTTP API，`/api/health` 提供 contract version、capabilities、runtime identity 與 stale/unreachable 狀態；Codex resume mutation另綁定該次verified runtime snapshot，target drift在body parsing前zero mutation。
- System of record：本機 app-owned SQLite 與 app data folder；React 不直接讀 SQLite、project folder 或 agent logs。
- Project access：只掃描明確設定的 roots、agent source paths 與 docs allowlist；project folder 與 Git 操作對 app 而言是 read-only。
- Packaging：macOS Tauri app、bundled Node 22、manual-approval/ad-hoc-seal DMG、Applications drag-install metadata，以及 packaged startup 管理的 LaunchAgent runner；公開發布前會檢查現行 source／release notes 不含維護者機器專屬路徑。

## 現行功能

- **設定與 Agent**：Settings API/UI 持久化 roots、排除路徑、docs 規則、scan policy、scheduler、privacy、prompt 與 appearance；CLI Agents 支援 canonical source path、safe detection、custom-agent probe、enable/disable、model/reasoning 與預設 AI Agent；local Ollama 另支援由使用者設定 private host、model、thinking、timeout、context/output 與完整有界 sampling/runtime 選項。
- **掃描與資料**：global/project scan 經有總時限的隔離 worker 執行，單一 root traversal 與單檔讀取也各自有界；Claude/Codex JSONL 與 Antigravity glog/transcript metadata parser、stable source identity、SQLite mtime cache、project root discovery 與 sanitized scan warnings 已接入。packaged UI 不重複觸發 startup scan，Scan Now 只做本機匯入，不暗中串接逐專案 AI；每七日的 soft reconciliation 以兩次完整 root observation 標記 missing，保留所有歷史資料並在同路徑重現時自動恢復。
- **Dashboard**：range metrics、agent mix、project concentration、24 小時 hourly trend（超過 31 天的區間每 7 天合成一點，最右標籤為該週結束日）、latest-26-week heatmap、daily highlights 由 Core snapshot 提供。
- **Projects Workspace**：project detail、active/idle tracking、「專案進度」分頁（待驗收、尚未安裝；取代自動日記摘要與 Kanban：唯讀摘要與工作看板（前景每分鐘及視窗回到前景時讀取本機進度，按變更識別碼合併，卡片列工作、日期及模型）、依既有證據判斷完成、對話遮蔽並經同意後才送 AI）、comments；備忘錄可寫/讀 Markdown、同時複製原始 Markdown 與排版 HTML、編輯/取消/儲存並顯示更新時間。含遠端圖片的留言在顯示時會連線到圖片主機，可能揭露讀取者 IP 與時間；只使用可信圖片來源。另有 Project Docs 與 read-only Git Status。git worktree 不列為獨立專案：其 session、token、進度項目歸屬主專案（含已刪除但掃描過的 worktree），Git Status 顯示各 worktree 的未提交狀態與 commit。
- **每日撮要與排程**：Claude/Codex/Antigravity/local Ollama providers、deterministic fallback；目標日固定、租約時鐘持續前進，長任務失去 owner/generation 時會 abort 並在交易內阻止後續 Progress/Highlight 寫入；每種輸出另有 provider success、fallback、failed、skipped 的可稽核 telemetry。另有 scheduler preflight/Run now、sleep-like recovery tick 與關閉 app 後的 LaunchAgent background gate。專案摘要與日期日記功能已移除（待安裝）：不再顯示、產生、編輯或匯出，舊資料列保留並仍在 redacted backup 內。
- **Export 與 runtime**：redacted structured backup、dynamic Core-port manifest、Core在open DB前拒絕live/unknown舊owner且不得覆寫live manifest、只信任具有存活 owner PID 的 canonical runtime identity、startup retry；Codex resume old-schema migration須先證明舊Core與LaunchAgent/runner停止，Tauri取得exact migration-ready acknowledgement後才bootstrap新版runner。packaged LaunchAgent 可執行支援檔固定在 `.app` 同層的 `/Applications/.DevDiaryLaunchAgents`，development 仍使用 Application Support，SQLite 與 logs 一律留在 app-data boundary。

## 資料與 API 契約

完整欄位、Requirement 與 Scenario 請讀 [`dev-diary-macos-app Feature Spec`](../../openspec/specs/dev-diary-macos-app/spec.md)。主要入口如下：

| 類別 | 目前契約 |
|---|---|
| Read snapshots | `GET /api/health`, `/api/dashboard`, `/api/projects`, `/api/projects/:id`, `/api/settings`, `/api/scheduler/daily` |
| Scan / writes | `POST /api/scan`, `POST /api/projects/:id/scan`, comments、progress refresh／item actions／consent |
| Agents / scheduler | detection、custom-agent probe/write、`/api/scheduler/daily/preflight`、`POST /api/scheduler/daily/run` |
| Export | `/api/exports/backup`；backup kind 是 `devdiary-redacted-backup` |
| Durable records | `projects`, `sessions`, `token_usage`, `daily_logs`, `comments`, `kanban_cards`（僅保留舊資料）, progress 相關資料表（含往後對照用的 `progress_look_back_runs`、`progress_look_backs`，schema 14）, `session_token_legacy`（schema 13 重算前的舊 token 值）, `project_docs`, `app_settings`, `daily_scheduler_runs`, `project_reconciliation_runs`, `log_file_scan_cache`；Codex 續跑另有 `codex_desktop_resume_state` 與 `codex_desktop_resume_targets` 專用表 |

## 測試與驗證

- Core automated tests 位於 `core/test/*.test.ts`，涵蓋 scan/parser/cache/discovery、dashboard/projects/writes/Git、diary、scheduler、runtime、settings、exports、custom agents、台北日界線與瀏覽器 Origin 授權。
- UI/API tests 位於 `src/api/*.test.js`，涵蓋 Core target、manifest owner PID、health retry、dashboard、projects、settings、shell/RWD contract 與 startup scan policy；Rust tests 另涵蓋 manifest 與 LaunchAgent 路徑／ownership。
- 本輪 fresh checks 包含 OpenSpec strict/preflight、Core 282 項、UI 80 項、Rust 21 項、Node 22 typecheck、production build、安裝版真實 `qwen3:8b` loopback provider、desktop-only 1280x820 UI、21 秒 29-project packaged scan、掃描中毫秒級 Core health、唯讀 SQLite integrity/counts、實際 LaunchAgent/Ollama 服務、App/DMG 簽章與獨立黑箱 QA。
- v0.1.3 已完成 local／remote `main`、immutable tag、GitHub Release 與 fresh-downloaded asset checksum readback；發布後只有純文件 closeout 可前進 `main`，不得移動已測試的 tag。
- 2026-09-25 Codex 續跑收尾：OpenSpec strict、Core 440 項、UI 83 項、Rust 24 項、typecheck、production build，隔離 Core 4417／Vite 5184 冷啟動獨立黑箱 QA 11/11 PASS（`doc/test/codex-desktop-auto-resume-closeout-qa-20260925.md`），以及安裝版 v0.1.4 三次真實額度恢復觸發（`doc/test/codex-desktop-unattended-start-closeout-20260925.md`）。目前公開 Release 只保留 v0.1.4。
- 這次已在授權的本機環境驗證 runtime DB、真實 Ollama provider、實際 launchctl/install 與可回復備份；仍不宣稱 Finder、OAuth、重開機恢復、Developer ID/notarization 或長時間 packaged soak。

## 營運與安全

- Core 僅使用 loopback；所有帶 Origin 的瀏覽器請求在 body parser 與 route 前比對精確可信 Origin，不受信、opaque 或偽裝 Origin 會以穩定 403 且零副作用拒絕。缺 Origin 僅保留給未被 Fetch Metadata 標示為 cross-site 的 native/CLI caller。
- Runtime manifest 只在 service、loopback host、合法 port、存活正整數 PID 與 optional URL 全部一致時才可信；其他情況使用有界 fallback，不由 consumer 改寫 manifest。
- Path-like settings 走 allowlist/normalization；symlink escape/cycle、malformed/unreadable inputs 與 provider failures 會 fail-safe。
- Custom-agent probe 使用 safe argv、bounded execution；Git snapshot 不得執行 mutating command。
- Export 只輸出 redacted structured data；不輸出 raw SQLite、secret-like value 或不必要的 private path。
- 現行公開 source、active specs 與 release notes 不得包含維護者 checkout、私人 volume／home 識別或 production demo root；immutable legacy provenance、匿名 fixture 與必要的 macOS platform candidate 保留。
- 本專案目前不具 production authentication、cloud sync、remote deletion 或 multi-user authorization 契約。

## 已知限制

- Token 計算：每個模型回覆只算一次，input／cached／output／reasoning 四欄互不重疊；分支對話只算自己新增的用量。schema 13 升級時重算歷史：原始檔還在的由下次掃描改成實測值，原始檔已消失的 Claude 對話以校準係數估算（`sessions.token_basis='estimated'`，單月誤差可達約 ±22%）。
- Antigravity metadata 可能缺 token usage，sessions 會保留低信心語意；這不是 token accuracy 的 production claim。
- 專案進度：遮蔽無法保證移除所有敏感內容；非 git 專案沒有 commit 佐證且狀態不會自動重算；Antigravity 不支援；缺少證據時顯示尚未驗證。畫面最多呈現三項近期工作，不會要求使用者裁決。
- cost calculation / estimated cost、raw SQLite export、Developer ID/notarization、native sidecar、完整關閉期間 OS catch-up 的長時間 soak 都不是 current acceptance。
- no-Origin 的本機 native/CLI 相容路徑仍屬同一使用者的信任邊界，不是 production authentication；LaunchAgent 已完成一次安裝／升級與即時驗證，但長時間關閉 App、重開機與 sleep soak 仍未宣稱。
- 歷史 review-state 有部分只做靜態或局部 runtime evidence；請勿將 legacy review 記錄當成這一輪 fresh runtime proof。
- Codex 續跑只保證「排入 Codex 佇列」，不保證開始時間：安裝版三次真實觸發中兩次 10 秒內開始、一次因 Codex Desktop 自身延後約 8 小時。Mac 需保持醒著且登入可用桌面。UI 在 Core runtime 未通過驗證（版本過舊、缺 capability 或 manifest 過期）時，Agent／設定／provider 儲存一律鎖住且不送出任何寫入請求（2026-09-26 補上）。
- Workspace 備忘錄保留標準 Markdown 圖片行為：預覽或讀取遠端圖片會向該主機發出請求，可能暴露讀取者 IP 與時間（P3 低嚴重度隱私風險）；本功能沒有點擊載入或停用外連的控制。實際外部連線與安裝版行為未在本輪測試。

## 開放問題與延後事項

目前沒有未解決而阻塞 current Feature Spec 的問題。延後事項為明確的產品／硬化範圍：estimated cost、raw DB export、production auth/cloud boundary、Developer ID/notarization、native sidecar、長時間 packaged/sleep soak，以及更細緻的進度文案與 provider telemetry。若未來要把其中任一項變成承諾行為，必須在 `openspec/changes/<change>/` 建立 Proposal、Delta Spec、Design、Tasks 並完成 review/preflight。

## 變更紀錄

- 2026-12-27：封存 `remove-dev-diary`；移除專案摘要與開發日記的畫面、排程工作、設定與 Markdown 匯出，保留首頁 AI 撮要與專案進度，舊資料列保留並仍在 redacted backup。「專案進度」分頁點開時上方統計列保持顯示。Core 1303 項（6 略過）、UI 177 項、型別與建置通過，暫時資料庫的獨立黑箱 7/7 通過（`doc/test/remove-dev-diary-qa-report.md`）。已合併 main（`9371568`）並於同日安裝；安裝版檔案與安裝檔一致、簽章通過、舊匯出路徑回 404。
- 2026-12-26：進度卡片兩項修正。重讀對話時保留「不是工作」的判定；已被合併卡片藏住的工作對話，下次讀取自動回到看得見的卡片。整理卡片時要求寫出尚缺項目、不寫已解決的阻礙，並移除文字中的內部回合編號。正式資料庫副本核對：藏住的 8 段全部恢復。已合併 main（`f27cf64`）並於同日安裝；安裝後掃描，正式資料藏住的 8 段全部恢復。新提示尚未用真實 AI 驗證。
- 2026-12-26：專案「最近活動」改用對話最晚的使用時間（原本用開始時間，跨日續用的專案會停在舊日期），並忽略 Codex 事後補寫的設定紀錄；既有日期於下次掃描自動更正，不需升級資料庫。Core 1333 項、UI 178 項、型別檢查通過，並在正式資料庫的副本上以真實紀錄核對。已合併 main（`9e23968`）並於同日安裝到 `/Applications/DevDiary.app`；安裝後掃描，有對話紀錄的專案日期全部等於最後使用時間。升級後第一次掃描會重讀 Codex 紀錄（實測約 2 分 30 秒）。
- 2026-12-25：封存 `resume-task-picker`；Codex 續跑可從下拉清單挑任務（不列封存、Claude 派發與已壓縮的紀錄）。Core 1328 項、UI 178 項、型別、建置與隔離黑箱 QA 通過。同日合併 main 並安裝，安裝版清單 API 讀到真實資料 4 筆；App 視窗內的畫面尚未目視確認。詳見 [`resume-task-picker-qa-report.md`](../../doc/test/resume-task-picker-qa-report.md)。
- 2026-12-25：封存 `look-back-stalled-progress`（補記），新增 Feature Spec `look-back-stalled-progress`：停住的卡片對照之後的對話，有原文為證才顯示完成；已合併 main 並安裝，首次每日檢查尚未執行。
- 2026-12-24：封存 `correct-token-accounting`。Claude Code 與 Codex 的 token 改為每次模型回覆只算一次，升級到 schema 13 時把歷史數字一次重算（舊值留在 `session_token_legacy`）；趨勢圖最右標籤改為結束日。累積總量由約 398 億修正為約 224 億。已合併 main、打包安裝並讀回正式資料庫；未 push。Core 1268 項通過（6 skipped）、型別檢查、打包與獨立審查通過。限制：540 段 Claude 與 4 段 Codex 舊對話原始檔已不在，只能保留估算值；已被清掉母檔的 Claude 分支約 23M 可能重複計入；Codex 母檔暫時讀不到時的偏高暫定值不會自動下修（目前無實例）。詳見 [`correct-token-accounting.md`](../../doc/test/correct-token-accounting.md)。
- 2026-12-24：掃描改為先讀檔、再短暫鎖定寫入，避免 `SQLITE_BUSY` 擋住續跑檢查（見 `doc/test/scan-write-lock.md`）；已合併 main，並隨同日的 token 修正版一起安裝。
- 2026-12-22：封存 `reconcile-progress-evidence`，新增 Feature Spec `reconcile-progress-evidence`（完成證據與跨 session 延續）。隨 `unify-project-progress-tab` 在 feature branch 驗證：Core 1220 項通過（6 skipped）、UI 151 項、型別檢查與 OpenSpec strict 驗證通過。2026-12-23 依使用者指示（不另備份）快轉合併 main、打包安裝 0.1.5，正式資料庫自動升級，首次背景掃描成功並建出進度卡片；AI 分組預設關閉，需使用者在設定開啟並同意後卡片才會分組。另評估「辨識 shell 指令改了哪些檔案」：真實資料模擬只影響 1／202 張卡片，使用者決定不做。
- 2026-12-13：封存 `consolidate-git-worktrees`（補記）；git worktree 不再是獨立專案，舊紀錄併回主專案，主專案 Git 分頁顯示各 worktree 狀態。已在 main。

- 2026-11-01：封存 `workspace-memo-markdown-edit`。Workspace 備忘錄新增 Markdown 預覽/呈現、保留原始 Markdown 與 HTML 格式的一鍵複製，以及編輯/取消/儲存和更新時間。UI/API 96 項、Core 522 項、Core 型別檢查、production build、依賴稽核與 desktop localhost 獨立 QA 通過。已確認並揭露 P3 隱私風險：遠端 Markdown 圖片顯示時會自動請求來源，可能讓來源主機得知讀取者 IP 與時間；實際外部圖片請求被隔離 route 攔截。剪貼簿使用頁面內 mock，實體跨 app 貼上與安裝版未驗證。詳見 [`workspace-memo-markdown-edit.md`](../../doc/test/workspace-memo-markdown-edit.md) 與 [QA report](../../doc/test/workspace-memo-markdown-edit-qa-report.md)。

- 2026-10-24 安裝收尾：日誌修復整合至 main，保留 main 的安裝遷移保護；新本地 0.1.5 建置已安裝、Core/API 與來源一致性驗證通過。本地僅 main、舊 worktree/未提交紀錄已備份。詳見 `doc/test/daily-completeness-installation-20261024.md`；自然排程仍待觀察。

- 2026-10-24：封存 `repair-daily-log-completeness`。每日總覽統一三段，最近 30 天按實際缺漏補跑；部分 AI 失敗不得整日報成功，保留成功/人工內容，補歷史不倒退目前摘要或看板。Core 517、UI 90、型別/建置與獨立合成 HTTP 三情境通過。尚未安裝或補寫真實歷史；10/5 原始漏跑原因無足夠歷史證據。使用者核准的 `df5a64f` 已本地快轉合併至 `codex/remove-personal-path-identifiers`，尚未上傳。詳見 `doc/test/repair-daily-log-completeness-qa-report.md`。

- 2026-10-15：封存 `improve-daily-summary-no-session`；無當日 session 的專案只更新摘要日期並保留既有正文，日期日記明確寫「今天沒有 active session」；有活動時用白話整理做了什麼、問題、解決與下一步，Settings 分開顯示三種排程結果，完成 Core/UI 測試、隔離 runtime smoke 與獨立黑箱 QA。

- 2026-12-13：封存 `claude-desktop-auto-relaunch`；續跑完成後自動重開 Claude Desktop。Core 689 項、UI 123 項、型別、建置、真實偵測器唯讀檢查與隔離面板渲染通過。限制：尚未安裝，真實關閉／重開與背景排程環境的權限未驗證；Desktop 任務狀態檔格式未公開，格式改變時會停止重開而非誤關。詳見 [`claude-desktop-auto-relaunch.md`](../../doc/test/claude-desktop-auto-relaunch.md)。
- 2026-11-09：封存 `add-claude-session-auto-resume`；Claude Code 續跑 Requirement 併入 `dev-diary-macos-app` Feature Spec。完成 O3 規格審查三輪（REJECT、REJECT、APPROVE_WITH_CONDITIONS，條件已處理）、Core 619 項、UI 106 項、真實 CLI 端對端送出一次。已知限制：額度真用完時 CLI 輸出格式未觀察、haiku 試探可能漏判單一模型額度。
- 2026-10-11：封存 `fix-daily-summary-continuity`；修正分段每日摘要顯示、手動執行後刷新、模型設定局部保存與昨天未執行日期有限補跑。Core 478／UI 88 項與獨立操作驗證通過；DMG 完成，待另行批准安裝。

- 2026-10-10：封存 `fix-daily-ai-provider-recovery`；新增 Auto (Gemini)、安全額度診斷與跨日有限補跑。Core 467／UI 87 項、型別、建置、隔離黑箱及桌面驗證通過；DMG 已完成並經授權安裝；Auto (Gemini) 設定與安裝版連線已驗證，完整夜間排程待實際執行。

- 2026-09-25：封存 `add-codex-desktop-auto-resume`；新增 current Feature Spec `openspec/specs/add-codex-desktop-auto-resume/spec.md`（10 項 Requirement），並修改 dev-diary-macos-app 的 runtime 閘門為 contract v8 加完整 capability 集合。完成 O3 收門審查（先 REJECT 後修正 APPROVE）、獨立黑箱 QA 與實機限制誠實記錄。
- 2026-08-28：封存 `support-launchagent-on-external-home`；packaged LaunchAgent source 改用 launchd 可接受的 `/Applications/.DevDiaryLaunchAgents`，development 保持 Application Support。另完成掃描 root／單檔／整輪時限隔離、packaged startup 去重與 Scan Now/AI 邊界，並以安裝版 29-project scan、qwen3:8b、SQLite、LaunchAgent、簽章及獨立 QA 驗證。
- 2026-08-26：封存 `harden-daily-ai-local-providers-and-project-reconciliation`；Ollama 進階設定改由使用者完整控制且只接受 local/private origin，排程加入真實租約時鐘、generation fence、abort 與 typed telemetry，專案加入每七日、兩次確認、可恢復且不刪歷史資料的 missing reconciliation；Core/UI contract 更新為 v6。
- 2026-08-12：發布 v0.1.3 並封存 `release-v0-1-3-publication-hygiene`；版本 metadata、fresh App／DMG、immutable tag、GitHub Release 與下載 checksum 已對帳，現行公開 source 加入機器專屬路徑衛生邊界，舊版 release 維持不變。
- 2026-08-10：封存 `harden-local-runtime-boundaries`；Core 加入 pre-parser 精確 Origin 授權與跨站 Fetch Metadata 防護，所有 session 衍生日期標籤使用台北日界線，JS/Rust runtime manifest consumer 統一要求存活 PID，LaunchAgent 支援檔移至使用者 Application Support，並加入 revision-bound smoke／黑箱／安全驗證流程。
- 2026-08-05：封存 `use-same-taipei-day-diary-scheduler`；所有 session 日期／小時統一使用台北日界線，排程改為整理執行當日截至當下的活動，只替目標日確實有 session 的專案產生 Daily diary，並加入語意版本避免舊 success 阻止首次補跑。
- 2026-08-04：封存 `fix-automatic-daily-diary-input`；曾將 01:00 自動排程改為整理前一個台北日曆日，並補齊手動／自動共用的安全 session/commit prompt evidence；此日期策略已由 2026-08-05 Change 取代。
- 2026-07-26：封存 `remove-mobile-rwd-layout`；current Feature Spec 現明確定義 desktop-only presentation boundary，窄於 768 CSS px 的 viewport 不提供 mobile 重排、替代 markup 或提示。
- 2026-07-28：封存 `fix-scan-status-and-daily-diary-scheduler` 與 `release-v0-1-2-distribution`；current Feature Spec 已同步掃描／每日排程與 macOS Release provenance 契約。
- 2026-07-23：完成一次性 OpenSpec migration；current truth 轉入 `openspec/specs/`，legacy Feature/Delta/review/MASTER 保存於 `docs/specs/legacy/`。
- OpenSpec-native archive 從 `openspec/changes/archive/2026-08-10-harden-local-runtime-boundaries/` 起保存；更早的完整 legacy provenance 與舊 review state 由 [`MIGRATION-MAP.md`](legacy/MIGRATION-MAP.md) 對照。

- 2026-09-23：額度續跑新增 queue 後自動開啟精確任務，已安裝並通過受控啟動測試；真實背景執行仍觀察到 Desktop resume 延遲，因此不保證無人操作及時啟動。證據見 `doc/test/codex-desktop-wake-verification-report.md`。

- 2026-09-23：新增獨立本機續跑觀察與有限故障統計，General 診斷增量，不更改既有續跑觸發／派送／重播契約；驗證與安裝狀態見 `doc/test/codex-resume-observation.md`。整體無人操作可靠性仍待實際額度恢復驗證。
