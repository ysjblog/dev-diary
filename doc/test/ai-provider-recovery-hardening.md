# AI provider recovery hardening

## Test Depth Route

- Level: 4
- Reason: 涉及 Antigravity shell 權限、外部 AI CLI、敏感 log、非同步排程、逾時與重複失敗。
- Required verification: Core 回歸測試、設定與掃描邊界測試、型別檢查、建置、實際 `agy` sandbox smoke、安裝版背景服務與 SQLite 唯讀驗證。
- Allowed skips: 不讀取或重播真實 Notion token；不對 Notion、Antigravity 或其他外部服務執行寫入；不重跑歷史每日排程。

## Bug Pattern Coverage

- [ ] Input normalization / aliases / format variants — CLI 旗標與設定值需保持固定 argv。
- [ ] Boundary values / empty / null / malformed input — 空輸出、逾時、15000/45000/120000/180000 邊界。
- [ ] Rule priority conflicts — 額度、登入與工具錯誤同時出現時，保留較具體分類。
- [ ] Negation / exclusion / opt-out / unlimited — 不適用；本次沒有新增停用語意。
- [ ] Contract generated and execution applied — AI 失敗分類需從 provider 傳到 scheduler telemetry 與 Settings 卡片。
- [ ] Operation order invariants — 先分類與記錄，再寫入安全 fallback；不得把 raw provider output 寫進 telemetry。
- [ ] Production-like dirty data — 舊 telemetry 沒有新欄位時仍可讀；舊 runtime 設定需安全升級。
- [ ] Multi-condition combinations — 掃描逾時、provider 逾時、AI fallback 與排程終態分開處理。
- [ ] Security bypass mixed with normal input — Notion/permission 文字只能留在外部 CLI 自己的 log，不能進 prompt、session 或 telemetry。
- [ ] State/history/retry/refresh behavior — 既有 15000ms 設定升級、scheduler retry 與冷啟動重試。
- [x] Externally observable result, not only implementation detail — 排程 API 仍分開回報專案摘要、日期日記、全域開發重點，並保存每次 provider failure 的安全分類。

## Runtime Verification Route

- Runtime smoke: REQUIRED
- Black-box QA: REQUIRED
- Safe environment or localhost command: Core fixture DB、localhost API、現有 `agy` 的唯讀健康探測；安裝版只讀健康、LaunchAgent 狀態與 telemetry。
- Safe test account / mock access: Core tests 使用 fake CLI、暫存 HOME 與 fixture DB；真實 `agy` 只輸出固定健康 token。
- Forbidden or destructive actions: 不修改 Notion、撤銷或重建 token、不刪除 log、不重播歷史排程、不推送、不部署。

## [ ] 【整合流程】Antigravity 摘要以 sandbox 與停用 slash command 執行
**範例輸入**：`Auto (Gemini)` provider runner 與固定健康 prompt。
**期待輸出**：argv 含 `--sandbox`、`--disable-slash-commands`；固定健康輸出仍可通過；不把工具確認或全域權限內容帶回 DevDiary。

## [ ] 【錯誤處理】AI provider 失敗分類
**範例輸入**：登入失敗、額度不足、逾時、空輸出、工具流程錯誤與未知錯誤。
**期待輸出**：每次 fallback 保存固定分類；不保存 raw stderr、prompt、token 或完整錯誤內容。

## [ ] 【資料邊界】Kanban AI timeout
**範例輸入**：既有預設 15000ms、更新後預設值與自訂 45000ms。
**期待輸出**：新安裝預設至少 45000ms；現有預設 15000ms 的 runtime 設定可安全升級；使用者明確設定的其他值不被覆寫。

## [ ] 【資料邊界】背景掃描總時限
**範例輸入**：120 秒附近的正常 worker、超過新上限的卡住 worker。
**期待輸出**：正常冷啟動不被過早停止；超過新上限仍會終止並回傳固定 `scan_timeout`，不把 child stderr 寫入 log。

## [ ] 【安全繞過】Notion 設定與敏感 log 隔離
**範例輸入**：Antigravity 全域 permission config 含 Notion path、舊命令與 secret-like 內容。
**期待輸出**：DevDiary 只傳固定 prompt 與安全環境；scheduler telemetry、fallback report、session、project summary 均不包含 Notion path、token 或 raw provider output。

## [x] 【結果保存】排程 telemetry 保存 AI 失敗分類
**範例輸入**：最新排程同時有 project timeout、daily highlight empty output 與 Kanban tool-flow failure。
**期待輸出**：專案摘要、日期日記、全域開發重點仍分開保存，`provider_failures` 只包含安全分類、surface 與必要的 project id，不包含 raw provider output。
