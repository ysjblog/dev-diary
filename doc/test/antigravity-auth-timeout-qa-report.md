# 黑箱 QA 報告：健康預檢後逾時並發生 Antigravity 認證失效

- 整體結果：**PASS**，限於本報告的隔離 API 情境。
- 執行者：`/root/antigravity_timeout_blackbox_qa`（獨立 QA 工作者）。
- 獨立性：只透過 localhost API 與 fixture 狀態驗證行為；沒有檢查產品原始碼、差異或單元測試。
- 環境：`http://127.0.0.1:56951`；工作包指定使用暫存 SQLite 與假 CLI。健康檢查回報 `project_roots_count=0` 與 SQLite 儲存。
- 時間：2026-10-18 15:59 CST（Asia/Taipei）。
- 行為呼叫前及寫入本報告前的版本綁定：分支 `codex/fix-daily-ai-retry`、HEAD `ddc1c1148d6899eaea97e3ade7277534868eb6c3`、候選摘要 `c27e9953cc1cfc5ec3bd583b819dcc6fa0207db7077de1f784117ce0b788ecf2`。兩次核對均符合工作包指定值且未變動。

## 情境結果

1. **PASS — 健康預檢。** `GET /api/health` 回傳 HTTP 200、`ok=true`、`project_roots_count=0`，並使用 SQLite 儲存。
2. **PASS — fixture 設定。** `POST /fixture/setup` 使用 `{"mode":"timeout-auth-after-health","includeKanban":true}`，回傳 HTTP 200 與 `{"ok":true}`。
3. **PASS — 排程行為。** 一次 `POST /api/scheduler/daily/run` 回傳預期的 HTTP 500（fixture 模擬 provider 失敗）。公開結果為 `failed`，並使用固定安全 fallback 訊息；telemetry 回報 `fallback_categories=["auth"]`，且摘要、每日日記、Kanban、每日重點都記錄 auth provider failure。
4. **PASS — fixture 呼叫順序與資料安全。** `GET /fixture/state` 顯示假 CLI 呼叫種類依序為 `models`、`health`、`models`、`generation`，generation 後沒有後續呼叫。狀態 telemetry 含 `fallback_categories=["auth"]` 及下游表面的 auth provider failure。排程回應與檢查過的 fixture 狀態字串均未包含原始登入診斷或 fixture 假秘密標記。

## 證據與問題

- 呼叫範圍限於工作包要求的 localhost 路由：`/api/health`、`/fixture/setup`、一次 `POST /api/scheduler/daily/run`，以及唯讀檢查 `/fixture/state`。
- 版本證據使用 `git branch --show-current`、`git rev-parse HEAD` 與 `scripts/verification-candidate-digest.sh`；寫入報告前再次核對。
- API／網路錯誤：無。排程 HTTP 500 是 fixture 預期結果，沒有妨礙 auth latch 驗證。
- 發現：在本次限定的 timeout/auth 情境中，未發現行為不符。
- 剩餘限制：本報告只證明隔離假 CLI 的 API 行為，不證明已安裝 App、真實 provider 或自然排程行為；這些不在工作包範圍內。
