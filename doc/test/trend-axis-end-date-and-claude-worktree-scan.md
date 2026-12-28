# 趨勢圖結束日標籤與 Claude worktree 掃描

## Test Depth Route

- Level: 2
- Reason: 使用者可見的日期標籤，以及多條掃描路徑共用的資料夾命名 helper。
- Required verification: 前端與 Core 測試、build、DB 副本重掃比對、畫面檢查
- Runtime smoke: REQUIRED（DB 副本 + 隔離 port，不碰正式 DB）
- Black-box QA: OPTIONAL（單一標籤；由 smoke 直接讀畫面）

## 測試案例

- [x] 每週合併的區間：最右標籤為最後一週的結束日；最左與中間維持起始日，標籤位置不變
- [x] 每日區間：結束日等於起始日，標籤不變
- [x] 24 小時區間：仍為 HH:00
- [x] 缺少 bucket_end 時退回 bucket_start
- [x] Claude 實際資料夾命名（`/.claude/` → `--claude-`）的 worktree 對話歸入主專案
- [x] 舊命名（保留 `.`、保留 `_`）仍讀得到，且同一資料夾不重複計算
- [x] 專案路徑本身含 `.` 時讀得到

## 結果（2026-12-24）

- `npm test` 154 pass；Core `vitest run` 1227 pass / 6 skip；`tsc --noEmit` 與 `npm run build` 通過。
- DB 副本重掃：claude-code 806 → 813 sessions；第一輪 codex-cli 2220 不變，但當時的稽核沒看 `.zst` 壓縮檔，結論不完整，見下方追加。
- 隔離預覽：累積總計 03-20 / 07-31 / 12-24；近 1 個月 11-25 / 12-09 / 12-24；近 7 天 12-18 / 12-21 / 12-24；近 24 小時 00:00 / 11:00 / 23:00。
- 已知未處理：Claude 同一則回覆拆成多列時 token 重複加總；Codex 的 cached／reasoning 已含在 input／output 內卻再加一次。

## 追加：Codex 壓縮檔與超過 16MB 的對話

- [x] `.jsonl.zst`（sessions 與 archived_sessions）讀得到，結果與未壓縮版逐欄相同
- [x] 同一份對話的一般檔與壓縮檔並存時只算一次
- [x] 損壞的壓縮檔只產生警告，不影響其他檔案
- [x] 讀過的檔案有快取，不重複解壓
- [x] 一般檔超過 16MB 後數字仍持續更新
- [x] 補匯入舊對話時，專案最近活動時間不倒退

結果（2026-12-24）：Core 1233 pass / 6 skip、`tsc --noEmit` 通過。DB 副本重掃 3,569 個檔案全部讀完、0 警告：codex-cli 2220 → 2370 sessions（142 段漏掉的＋8 段新的），21 段停在 16MB 的對話補到最新，並用獨立腳本逐一對上原始檔；沒有紀錄被刪或變小；`token_usage` 與 `sessions` 加總一致。首次掃描約 33 秒，之後約 0.2 秒（沒有新檔時）。
