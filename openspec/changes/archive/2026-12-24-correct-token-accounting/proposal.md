---
openspec_level: o3
template_version: owner-workflow/v1
change: correct-token-accounting
reasons: destructive_migration
---
# High-risk Proposal: correct-token-accounting

## Outcome, Authority, and Data Boundary

Token 總數目前高估 2 倍以上。改成每次模型回覆只算一次，並把歷史數字一起改正。使用者於 2026-12-24 明確同意改寫歷史資料（「可以改歷史資料 反正是最正確的就好」），並同意合併、打包、安裝。只動本機資料庫的 token 欄位；原始紀錄檔永遠唯讀。

實測（2026-12-24，資料庫副本＋原始檔）：

| 來源 | 重複原因 | 規模 |
|---|---|---|
| Claude | 同一則回覆拆成多行，每行帶同一份 usage | 12,561M → 5,355M |
| Codex | cached 已含在 input、reasoning 已含在 output，卻再加一次 | 約 2 倍 |
| Codex | 分支／接續檔的累計值帶著前段歷史 | 約 2.2B |
| Codex | 分支檔把母對話的用量事件整份重播 | 約 1.6B |

## Scope, Non-goals, and Human Gates

- Included: Claude／Codex 用量計算、既有 session 的一次性重算、`token_usage` 與 session 對齊。
- Non-goals: 費用估算、未登錄資料夾、UI 改版、Antigravity（沒有 token 資料）。
- Actions requiring explicit human authority: 改寫歷史、merge、安裝（皆已取得）；push 未授權。

## Completion Evidence

先失敗後通過的測試；副本重算後以獨立腳本逐段對原始檔；`sessions` 與 `token_usage` 加總一致；升級中斷與重跑；安裝後讀回。
