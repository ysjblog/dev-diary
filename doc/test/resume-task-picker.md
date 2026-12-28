# 測試計畫：Codex 續跑任務下拉選單

路由：Level 3（讀取外部工具的資料檔、畫面輸入會寫入註冊）。Smoke / QA：REQUIRED，只用暫存 Codex home 與暫存 DB，不碰 `~/.codex` 與正式資料。

## 要涵蓋的行為
- [x] 只列使用者在 Codex Desktop 開、未 archive、未註冊的任務（Claude 派發、sub-agent、automation、CLI 不列）
- [x] 紀錄檔只有 `.jsonl.zst`、缺檔、或在 sessions 目錄外的不列
- [x] 名稱：session_index 最新值 → 原標題首行；控制字元清掉、遮蔽機密、最多 80 字；空白顯示短 id
- [x] 分組：Claude worktree 併回主專案、Documents/Codex 併一組
- [x] 一個 root 讀不到仍列其他；全部讀不到回 available:false
- [x] 選清單註冊走原本的註冊路徑；貼連結備援仍可用
- [x] 桌面與窄版畫面

結果（2026-12-25）：core 全套 1328 passed / 6 skipped；`src/api` 178 passed；型別檢查與 build 通過；獨立黑箱 QA PASS，見 `resume-task-picker-qa-report.md`。
