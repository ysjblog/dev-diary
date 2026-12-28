# 每日日誌修復安裝與本地整理

2026-10-24，使用者明確授權安裝新版、提交收尾並只保留本地 main。

## 版本與整合
- 來源：`d9479f9539088ebfe2169e9eb5f6e14d9492a15c`；App 版本沿用 0.1.5，本次是新的本地建置。
- main 與工作分支因歷史重寫而分岔；保留 main 完整樹，再套入 `d571443..bbf3f6d` 核准修復差異，已存在的文件去識別化不重複套入。合併提交保留兩邊歷史。
- main 的資料庫遷移、schema、Rust 安裝保護沒有被工作分支舊版覆蓋。
- 完整 Core 520、UI API 90、Rust 32 項測試、型別、建置、strict specs 和 current preflight 通過。

## 套件與安裝證據
- DMG SHA-256：`7bb4fc32f3072d6073af2381b56e326d9d60b3aabc6378cd0c4924f8691e316c`。
- App binary SHA-256：`d428e0ba4b27baa4e5bf384ddf859814f00a8648e47a39f9488e76de5375449a`。
- Owner 建置/驗證腳本成功；獨立 /root/package_qa 驗證 deep/strict 簽章、48 個包內來源檔逐檔相符、Node 22.23.1 隔離 Core GET /api/health 200、contract 8、零 project roots；前後 binary hash 不變。
- 安裝前停止已安裝 App 與背景服務；再備份靜止資料庫，integrity_check=ok，替換 App 後 deep/strict 簽章通過。
- 新 Core 於 2026-10-24T07:38:56.486Z 啟動，PID 88993（與舊 PID 不同）；GET /api/health ok、GET /api/scheduler/daily 200，安裝版全部 48 個 core/src 檔案與候選相符，live DB quick_check=ok。
- 背景 LaunchAgent 已恢復 running，PID 89330/89334 由已安裝 App 的 bundled Node 執行 backgroundRunner。
- 備份保留於 `/Applications/.DevDiaryUpdateBackups/daily-completeness-20261024`：舊 App、安裝時 App、兩份 SQLite 備份、背景 plist、完整舊 worktree tar 及未提交的檢查紀錄。

## 本地整理
已刪除三個確認合併的本地分支：codex/github-sanitized-history、codex/remove-personal-path-identifiers、codex/repair-daily-log-completeness。舊 worktree 完整備份後，將唯一未提交檢查紀錄移入備份；確認 clean 後正常移除 worktree，未 force delete。僅保留 main；未 push 或刪除遠端分支。

## 限制與回復
本次證明套件啟動與安裝後 Core/API 正常，不代表自然日誌、真實 AI 產文、完整 GUI 或公開 release 驗收。沿用 ad-hoc 簽章，未經 Apple notarization，Gatekeeper 公證驗證不通過是既有分發限制。未手動強制補跑日誌；既有啟用排程恢復後按新版規則自行處理。舊 App 與安裝時資料庫可供受控回復；不自動回復 SQLite，以免覆蓋安裝後新增資料。
