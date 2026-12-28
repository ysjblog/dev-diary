# QA Report：Codex 任務下拉選單（resume-task-picker）

- **Revision**：`15cd03a797587ee32e87731cb95240295c1e89a8`，branch `feature/resume-task-picker`。**有未 commit 變更**（本次測的是工作區版本，不只是 HEAD）。
- **Target**：隔離測試實例 UI `http://localhost:5175/`、Core `http://127.0.0.1:4399`、假的 Codex home（scratchpad `qahome/.codex`）。
- **方式**：黑箱（只操作 UI 與 HTTP API，未讀原始碼 / spec，未改程式）。
- **Result**：**PASS**（驗收條件 1–8 全數通過；另有 2 項次要版面觀察）

## 逐情境結果

| # | Expected | Actual | 結果 |
|---|---|---|---|
| 1 | 只列未封存、使用者在 Codex Desktop 開的、純 `.jsonl`、尚未註冊的任務 | 初始只列出「worktree 裡的任務…」與「整理報表」。三個「不應出現」（封存 / Claude Code 派發 / `.zst`）與已註冊的「修好登入頁面」都沒出現。另加測 `thread_source=subagent` 的任務，也沒出現 | PASS |
| 2 | 專案 A–Z 分組、組內新到舊、Claude worktree 併入主專案 | 群組順序 aardvark → alpha → beta → Charlie（不分大小寫）；beta 內較新的排前面；`/work/alpha/.claude/worktrees/w1` 歸在 alpha | PASS |
| 3 | 註冊後出現卡片並從選單移除；註銷後約 15 秒內回來 | 註冊「整理報表」後出現同名卡片、選單移除；註銷後立即回到選單（腳本量測約 0.1 秒） | PASS |
| 4 | 新任務約 15 秒內自動出現，不需重新整理 | 寫入假 home 後約 14.8 秒出現 | PASS |
| 5 | deep link 備援預設收合；展開後可註冊；壞連結顯示錯誤且不註冊 | 重新載入後為收合。`https://example.com/not-a-link` 與 `codex://threads/1234` 都顯示「註冊失敗…資料格式無效」，任務數不變。正確連結＋名稱註冊成功，該任務也從選單移除 | PASS |
| 6 | 清單讀不到時選單說明、備援自動展開且仍可註冊 | 暫時改名 `state_5.sqlite`：約 18 秒內（首次檢查點）選單顯示「讀不到任務清單，請改貼 deep link」、備援自動展開、用 deep link 註冊成功。API 回 200 `{"available":false,"candidates":[]}`。改回檔名後清單自動恢復 | PASS |
| 7 | 桌面 / 768px / mobile 無溢出、無重疊，長標題不破版 | 1024、768、375 三種寬度頁面皆無水平溢出（scrollWidth = 視窗寬），未見元素重疊；長標題卡片自動換行。已重設回 desktop | PASS（見觀察 F1、F2） |
| 8 | 除刻意錯誤外無 console error / API 失敗 | console 只有 2 筆 400，對應情境 5 的兩次壞連結；其餘 `/api/` 請求皆 200；未捕捉到頁面 JS 錯誤（監聽自重新載入後開始） | PASS |

## Evidence

- 無障礙樹讀到的下拉選單內容（新增 fixtures 後）：`aardvark: 排最前任務 / alpha: worktree 裡的任務… / beta: 新加入的任務、整理報表 / Charlie: 大寫專案任務`。
- 網路紀錄：`POST /api/codex/desktop-resume/targets` 正常為 200、兩次壞連結為 400；`DELETE …/targets/{id}` 為 200。
- 新任務出現時間：寫入後時間戳 1798174757619，畫面看到 1798174772435。
- 截圖於測試當下在瀏覽器工具中逐一檢視（未另存檔）。

## Findings

- **F1（次要，375px）**：下拉選單寬度只剩約 109px，預設文字只看得到「選擇要監看」，選到的任務名稱也只能看到開頭。沒有溢出、仍可操作。建議窄版讓「選單」與「註冊任務」按鈕上下排列。
- **F2（外觀，768px）**：超長標題的卡片中，「暫停 / 重新命名 / 註銷」三顆按鈕被擠成直排。不重疊、可操作。
- **觀察（非本功能判定項）**：整個測試期間 Codex 欄都顯示「註冊前額度辨識尚未準備，請重新啟動 DevDiary；原有監看仍可使用。」與「背景服務待確認」。註冊功能仍正常；推測與隔離測試環境有關，但黑箱無法證實，建議 Owner 確認。

## Residual Risk

- 只用假資料；未用真實的 `~/.codex`（任務量大、資料格式差異、效能未驗證）。
- 未在打包後的桌面 App 或 Safari / WebKit 上測試；原生下拉選單「展開中」的畫面沒有截圖，內容以無障礙樹確認。
- 「讀不到清單」狀態只在桌面寬度看過，窄版未另外截圖。
- 依規定未開啟任何自動續跑，續跑行為不在本次範圍。
- 未測 `codex://` 格式正確但不存在的任務 ID。

## 測試後還原

`state_5.sqlite` 已改回原名並還原成原本 6 筆；新增的假 session 檔已刪除；測試中註冊的卡片已註銷，只剩原有的「修好登入頁面」；視窗尺寸已重設；兩個自動續跑開關維持關閉。
