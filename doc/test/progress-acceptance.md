# 驗收證據與重測判斷
Level 4。命令解析與跨對話比對，唯讀來源，僅在隔離副本重讀。測試兩種目錄格式、外部路徑、遮蔽、相同分支及指令、跨目錄、未知輸出和失敗、快取更新、狀態與實際畫面。

2026-12-18 追加：與 commit 同一行的指令不算改程式；有確定 commit 且 git 顯示追蹤檔乾淨時，shell 猜測的改動不算（file tool 的改動不放行）。測試：turnExtraction「commit lines and certain edits」、progressStatus「a clean working tree…」、progressEvidence「clean working tree evidence」。

2026-12-19 追加（使用者選 C）：AI 分組回答被退回時，`counts.reason` 仍是 `invalid_batch` 或 `batch_conflict`，另加 `counts.reason_detail`，只放固定代碼，不含任何回答內容。`invalid_batch` 的代碼：`not_json`、`bad_shape`、`unknown_item`、`unknown_change`、`bad_turn`、`bad_claim`、`bad_text`、`duplicate_item`、`duplicate_change`。`batch_conflict` 的代碼：`item_changed`、`change_target_conflict`、`protected_change`、`occupied_change`、`change_conflict`、`consent_changed`、`invalid_claims`、`other`。同一張卡或同一個變更重複出現，改在檢查回答時就退回。退回規則本身不變。測試：progressGroupingPrompt「grouping rejection detail」、progressGrouping「reports which rule rejected a grouping batch」。
