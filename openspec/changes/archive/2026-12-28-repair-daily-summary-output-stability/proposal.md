---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-summary-output-stability
reasons: material_external_dependency
---
# Change Proposal: repair-daily-summary-output-stability

## 中文摘要

修正 DevDiary 每日摘要的三個可見問題：沒有 session 的專案仍要顯示正確日期；AI 成功、固定規則備援、沒有 active session 要明確分開；全域摘要與 Kanban AI 不再因不必要的呼叫而不穩定。

## Why

2026-10-16 的實際資料顯示，18 個沒有 session 的專案雖然 `summary_date` 已更新，摘要正文標題仍停在 2026-10-14；日期日記把沒有 active session 寫成 `status = ai_generated`，容易讓介面誤以為真的呼叫過 AI。當天 Kanban AI 對 23 個專案都嘗試呼叫，只有 5 個專案有當日活動，造成 13 次失敗；全域摘要另有一次空輸出而落到備援。

## What Changes

- 無 session 的普通當日處理仍不呼叫摘要 AI，但只更新可辨識的日期標題，不覆寫摘要其他內容；日期日記明確標示沒有 active session。
- 以新增的 outcome 欄位區分 `ai_generated`、`deterministic_fallback`、`no_active_session` 與 `confirmed`，保留現有 `status` 編輯保護語意與舊資料相容性。
- Kanban AI 只對當日有 session 的專案呼叫；沒有活動的專案記錄為跳過，不再製造無意義的 provider 逾時或空輸出。
- 全域摘要只在空輸出或逾時時做一次受控重試；認證、額度或 provider 不可用不重試，失敗仍保留白話固定規則摘要與原因。
- Settings／Projects API 將上述 outcome 轉成白話標籤，避免把備援顯示成 AI 成功。

## Scope

Core SQLite additive migration, scheduler/provider flow, project summary/date diary read models, redacted backup/export fields, UI API labels, focused tests and runtime readback.

## Non-Goals

不回放或改寫 2026-10-16 的歷史結果、不直接修改使用者資料庫、不改變確認內容保護、不導入新的 AI provider、不做遠端發布。

## Capabilities

### Modified Capabilities

- `dev-diary-macos-app`: date-scoped diary, scheduler lifecycle, provider recovery and read-model outcome labels。

## Impact

Core schema/version、scheduler/provider flow、project read/write services、export/backup、Projects API 與 Settings scheduler cards；既有 confirmed 編輯保護與 React 不直接碰資料的邊界不變。

## Risks

新增欄位需要所有 Core/background runner 都完成 migration；heading 日期只修正可辨識格式，未知格式不會自動美化。全域重試會增加最多一次 provider 呼叫，但只限空輸出／逾時，且不改變認證、額度或 provider 不可用的失敗邏輯。

## Open Questions

None. No-session 的摘要與日期日記文字、outcome 分類、Kanban skip 與全域一次重試均依使用者本次明確要求落地。

## Decisions and Completion

- Material decisions: 採用 Jev 顧問選出的 additive outcome 欄位與有限重試；固定規則、資料庫 migration、provider 是否重試及完成閘門仍由本機程式決定。
- Acceptance evidence: strict OpenSpec validation、Author Preflight、O2 focused review、Level 4 contract/runtime tests、TypeScript/UI checks、實際 Core API 讀回與 diff review。
