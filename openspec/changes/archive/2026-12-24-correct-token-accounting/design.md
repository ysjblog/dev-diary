---
openspec_level: o3
template_version: owner-workflow/v1
change: correct-token-accounting
reasons: destructive_migration
---
# High-risk Design: correct-token-accounting

## Threat and Authority Model

沒有新的外部輸入或權限。原始 transcript 是不可信的唯讀輸入，仍由有大小與時間上限的子程序讀取，只輸出數字、id、時間、cwd。主要風險是資料完整性，審查重點為 data integrity 與 rollback。

## 計算規則

- **Claude**（`claudeTranscriptSummaryWorker.mjs`）：每個檔案輸出每個 `message.id` 的 `[id, input, cached, output]`，同 id 逐欄取最大（實測同 id 的值只增不減，105,779 列中 0 列遞減）。沒有 id 的列各算一次。`parseClaude` 再跨同專案的檔案去重。output 已含 thinking，`token_reasoning` 維持 0。
- **Codex**（`codexTranscriptSummaryWorker.mjs`）：把累計值換成本檔新增量。相鄰事件取差；累計下降時取該事件的 `last_token_usage`；第一筆非繼承事件取 `last_token_usage`（沒有則取累計值）。
- **Codex 繼承事件**：只有分支檔（`forked_from_id`）會有。開頭與母對話（累計值＋last）逐筆相同的連續事件只當基準、不計量。母檔不存在或一筆都對不上時，才用時間：建立後每筆間隔不超過 2 秒的連續事件視為重播，遇到第一個在分支之後才開始的 turn 就停止。
- 列時間戳不能單獨作為重播證據：Codex 會把整份檔案以同一時間戳重寫，連自己的用量也一樣。實測 36 個非分支檔屬於這種情況（約 150M 真實用量），另有數個分支檔混有自己的用量。
- 同一 session id 的多個 transcript 加總；同名檔案（一般／壓縮／封存）只取一份。
- cache key 升為 `claude-code-v4`、`codex-cli-v3`，舊 key 的列在升級時刪除。

## Integrity, Isolation, and Recovery

- schema 13：`sessions.token_basis`（`measured` 預設／`estimated`）與 `session_token_legacy`（保留每段的舊五欄，隨 session 刪除）。
- 升級與 schema version 在 `openDb` 既有的同一個 immediate transaction，版本 < 13 才執行，中斷即全部回復，不會執行兩次。
- 升級當下先換算，避免新舊口徑混在同一張圖：Codex 可直接換算（input−cached、output−reasoning；分支繼承要等重讀）；Claude 乘上校準係數 input 0.329、cached 0.507、output 0.461。係數來自 2026-05 至 10 月、原始檔仍在的 142 段；總量係數 0.507，bootstrap 95% 為 0.486–0.529，逐月留出誤差 −12% 至 +22%。
- `upsertSession`：既有列為 `estimated` 時一律以實測值取代；實測為 0 也一樣。為 `measured` 時，以「跨 session 去重前」的總量判斷：不少於既有值就以去重後的值覆寫（共用回覆改歸別段時可變小）；少於既有值代表原始檔變少，保留既有值。
- 讀取失敗的檔案不寫入快取，下一輪重試；否則已結束的對話不會再變動，失敗會變成永久。
- 掃描後以 `sessions` 重建受影響專案＋agent 的 `token_usage`，取代逐筆加差額；同時修掉模型變更造成的日期／模型歸屬偏差（副本上 215 組）。
- 已知限制：校準值單月誤差可達約 ±22%；已產生的日記文字中的舊數字不更新；重寫過的 Codex 檔案，第一筆之前的累計值若本機找不到來源則不計入。
- 已知限制：Claude 分支對話的兩份檔案沒有標記；母檔被清掉後，重複部分會改算給分支。目前全部約 23M（0.4%）。

## Deployment and Compatibility

- 舊版 Core 會拒絕開啟較新的 schema，因此回復＝還原安裝前的資料庫備份＋舊 App。安裝前先停 App 與背景服務，做一份經 integrity_check 的完整備份。
- 背景 runner 只接受完全相同的 schema；安裝後由 App 先升級，再 kickstart runner。
- 首次重讀約 1.5–3 分鐘，在寫入 transaction 之外；讀不完或碰到 180 秒掃描上限時，已讀的檔案留在快取，下一輪接續。安裝後主動重掃到成功為止。
- 同一檔內兩條累計值交錯時，若「累計 − last」等於先前出現過的累計值，該筆以 last 計。
- 對話倒回先前狀態時，Codex 會把該點的紀錄（累計與 last 都相同）重寫一次；重寫的那筆不計。
- 母檔存在但讀取失敗時，分支檔的結果不寫入快取。
