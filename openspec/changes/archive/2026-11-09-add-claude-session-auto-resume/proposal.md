---
openspec_level: o3
template_version: owner-workflow/v1
change: add-claude-session-auto-resume
reasons: external_write
---
# Change Proposal: add-claude-session-auto-resume

## 中文摘要

使用者可在 DevDiary 註冊 Claude Code Desktop 任務。任務因額度用完停住、恢復時間到後，DevDiary 以官方 `claude -p --resume <id> -- 繼續` 對同一個 session 自動送出一次「繼續」。

## Why

Claude Code Desktop 沒有可證實的內建額度恢復後自動續跑；實測 transcript 中的續跑皆為使用者手動輸入。Codex 版本已有等價功能，Claude 版沿用同樣的安全哲學。

## What Changes

- 新增 `claudeQuotaEvidence`（解析額度訊息與恢復時間、判斷 transcript 尾端是否仍停在額度訊息）與 `claudeSessionResume`（repository、CLI dispatcher、engine）。
- 新增 `claude_resume_state` / `claude_resume_targets` 資料表與 `/api/claude/session-resume*` 路由。
- Background runner 每 30 秒 tick 一次；設定頁新增 `ClaudeResumePanel`。

## Safety invariants

1. 額度訊息必須是對話最後一筆 user/assistant 紀錄才視為停住；使用者已手動接續則不送。
2. 送出前先寫入 consumed evidence uuid（write-ahead）；任何不確定（未在 transcript 確認、程序中斷、送出後 Claude 回 API 錯誤如登入過期）一律 `needs_review`，**不自動重試**。唯一例外（使用者明確要求）：登入過期導致的 `needs_review` 在背景 claude 指令重新登入後會自動回到監看；該次事件已標記消耗、**絕不重送**，只有出現新的停住事件才會再送，面板仍保留「上次送出未成功」紀錄。送出結果的確認一律從「本次送出的時間」起算，不得拿停住事件的時間（wrap-up 事件後面本來就有模型自己的收尾回覆）。
3. 全域與每個任務各有獨立開關；預設全域關閉。
4. 只送固定文字「繼續」；沿用任務原本的 permission mode，不放寬。

## Non-Goals

不操作 Desktop UI、不處理 OAuth 登入、不保證 Desktop 畫面即時刷新、不自動合併或推送任何東西。

## Known risks

`claude -p --resume` 與仍開啟的 Desktop session 是兩個獨立程序寫同一份 transcript；Desktop 畫面可能需重新開啟才看到結果。已做 O3 獨立審查三輪（第一、二輪退回並修正；第三輪附條件放行，條件已處理）。
