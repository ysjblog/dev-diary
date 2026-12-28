# Antigravity 認證失效鎖定：獨立黑箱 QA

- 結果：**PASS（合成 fixture 範圍）**
- QA 身分：`/root/daily_summary_qa`
- 修訂：`cb24c42ecf9127e993d47a5e403eabb724f9bfd6`
- 執行時間：`2026-10-17 23:51:08 CST`
- 目標：Owner 啟動的合成 runtime `http://127.0.0.1:60151`；只使用臨時 SQLite 與 fixture fake CLI。

## 觀察

- `POST /fixture/setup` HTTP 200，回傳 `ok=true`；使用核准設定 `mode=auth-after-health`、`includeKanban=true`、`now=2026-06-30T15:40:00Z`。
- `POST /fixture/tick` HTTP 200；之後 `GET /fixture/state` HTTP 200，排程記錄狀態為 `failed`，telemetry 有 auth 類 fallback 分類。未輸出錯誤原文。
- 假 CLI 呼叫紀錄共 4 筆，順序為 `models → health → models → generation`。fixture helper 對此模式的 `health` 回傳成功標記；唯一一次 `generation` 在 health 之後執行並回報認證失效。generation 之後沒有其他 CLI 呼叫，包含 Kanban 啟用情況。
- `fixture_secret_value` 不存在於 `/fixture/state` 回應或其中的 telemetry。只輸出有／無檢查結果，未保存或顯示原始錯誤內容。
- 瀏覽器未使用，也沒有呼叫真實 provider。所有 QA HTTP 請求只到 `127.0.0.1:60151`：`POST /fixture/setup`、`POST /fixture/tick`、`GET /fixture/state`（2 次）。沒有其他主機或外部服務請求。

## 計數差異與限制

telemetry 的 `kanban.ai_invocations` 計數為 `attempted=2`、`failed=2`、`skipped=0`、`skipped_no_activity=1`，但 fake CLI 的實際呼叫紀錄在唯一一次 auth-failing `generation` 後沒有後續項目。此 QA 對「未再啟動 CLI」以 fake CLI 呼叫紀錄為直接證據；這些 telemetry 計數的確切語意未由本次黑箱檢查判定，請 Owner 視為待解讀的計數差異。

本結果只證明指定修訂與本機合成 fixture 的行為，不代表真實 Antigravity、使用者資料或自然排程的結果。沒有觸發掃描、重掃、排程控制、設定寫入或 provider 呼叫。

## Fresh independent black-box verification — 2026-10-18 (Asia/Taipei)

- Result: **PASS（本機合成 fixture 範圍）**
- QA 身分：`/root/antigravity_auth_blackbox_recheck`
- Revision：`cb24c42ecf9127e993d47a5e403eabb724f9bfd6`；被檢 source/helper 四檔的目前未提交 diff SHA-256：`58f7f99e085bb3fe60e1e98b446bc321f295c41e8baa4c3138d517fccd004551`（以 `git diff --no-ext-diff -- <四個檔案> | shasum -a 256` 計算）。四檔皆有未提交變更，故此 digest 描述本次觀察時的 diff，不代表只含認證鎖定修改。
- 隔離 runtime：`http://127.0.0.1:51492`；唯一資料目錄 `/tmp/devdiary-recovery-runtime-0UJ79W`。使用 helper 自建暫存 SQLite、localhost server 與 fake CLI；未連接外部服務、未啟動真實 `agy` 或登入。

### 直接觀察

- `POST /fixture/setup`：HTTP **200**，`{"ok":true}`；輸入 `mode=auth-after-health`、`includeKanban=true`、`now=2026-06-30T15:40:00Z`。
- `POST /fixture/tick`：HTTP **200**，排程結果 `failed`，錯誤為安全摘要 `AI_PROVIDER_UNAVAILABLE`；telemetry fallback 類別含 `auth`。
- `GET /fixture/state`：HTTP **200**；run 狀態 `failed`。fake CLI 實際呼叫序列精確為 **models → health → models → generation**；health 探測成功，唯一 generation 後無任何呼叫。generation 認證失敗後沒有額外 Kanban CLI 呼叫。
- `/fixture/state` 中兩種 fixture 假秘密字串均未出現（程式檢查結果 `contains_fake_secret=false`）；儲存的排程錯誤與 telemetry 只呈現認證分類及安全備援文字，未含 fake CLI 原始 stderr。
- 本次發出的 HTTP 請求共 **3** 筆，均為 `127.0.0.1:51492`：`POST /fixture/setup`、`POST /fixture/tick`、`GET /fixture/state`。未使用瀏覽器。
- telemetry 的 Kanban AI invocation 顯示 `attempted=2, failed=2, skipped=0, skipped_no_activity=1`；fake CLI 呼叫紀錄顯示 auth-failing generation 之後為零次呼叫。此 QA 僅以 fake CLI 記錄判定實際程序啟動次數，不推論 telemetry 欄位的精確語意。
- runtime 已停止；僅刪除本次唯一目錄 `/tmp/devdiary-recovery-runtime-0UJ79W`。本檢查不涵蓋真實 provider、使用者資料、安裝版 app 或自然排程。

## Fresh independent black-box QA — quota preflight and same-gate retry

- Result: **PASS（本機合成 fixture 範圍）**
- QA 身分：`/root/antigravity_quota_qa_clean`；不同於 Owner，read-only、no-fork。
- 修訂：`cb24c42ecf9127e993d47a5e403eabb724f9bfd6`；Owner 提供的目前 scoped worktree diff SHA-256：`e88807b2e541d928490be35c5291f31dffb4a48c7302d4349c3529aea2cc41c1`。QA 未讀取 source/diff，故這個 digest 是 Owner 提供的目標識別資料，不是 Worker 獨立驗證結果。
- 執行時間：`2026-10-18 01:00:53 CST`（Worker 時間 `2026-10-17T17:00:53.351194+00:00`）。
- 目標：`http://127.0.0.1:6105`；Owner 啟動的臨時 SQLite 與 fake CLI runtime。完成後已停止 runtime。
- Test depth: Level 4；API-only black-box QA，無瀏覽器流程。

### Scenarios

- [PASS] 嚴格六請求序列：`POST /fixture/setup` 200 → `GET /fixture/state` 200 → `POST /api/scheduler/daily/run` 500 → `GET /fixture/state` 200 → `POST /fixture/retry` 200 → `GET /fixture/state` 200。沒有額外請求。
- [PASS] 基線 fake CLI 呼叫為空；預先存在的手動日記在 quota failure 後仍存在，內容雜湊不變。
- [PASS] quota failure 的安全訊息含固定文字「Antigravity CLI 額度已用完」；fixture sentinel 未出現在回應或診斷欄位。
- [PASS] 保存的 telemetry 含 `fallback_categories: [quota]` 與 `provider_failures: [{surface: preflight, category: quota}]`。
- [PASS] quota failure 後、retry 前的 fake CLI 呼叫恰為 `models, health`。
- [PASS] 同 runtime retry 新增呼叫序列 `models, health, models, generation, models, generation, models, generation`；前兩筆是 fresh health preflight，後續流程進入 generation。重試 HTTP 200，訊息為 `Daily scheduler completed.`。
- [PASS] 最終 fake CLI 呼叫完整序列：`models, health, models, health, models, generation, models, generation, models, generation`。

### 證據判讀與限制

Worker 第一版將預期中的失敗前呼叫 `models, health` 誤讀為額外呼叫，也因沒有 `success` 布林欄位而暫報 findings。Owner 請 Worker 只依原本已捕獲資料重新核對，沒有再發 API 請求；Worker 更正後提供了完整呼叫序列與 `Daily scheduler completed.`，上述每項準則均通過。

Jev 對七項封閉準則的結果為六項 pass、一項 `bounded_request_sequence=fail`。因本次沒有 host-attested runner receipt 與有效 calibration receipt，該語意輸出僅作 shadow 意見，不能滿足 required QA gate。Owner 依獨立 Worker 的六筆 HTTP 方法／路徑／狀態及完整呼叫序列進行 reasoning fallback；六筆正好符合封包列出的完整序列，因此拒絕該單項 Jev fail，並接受其餘觀察。沒有未解 escalation。

本 QA 只證明指定修訂的本機合成 fixture；不代表真實 Antigravity、使用者資料、安裝版 app 或自然排程。`/api/scheduler/daily/run` 的 HTTP 500 是被測 quota failure 的預期結果，retry 的 HTTP 200 與成功生成呼叫則證明同 gate 重試恢復。

## Fresh Owner verification — 2026-10-18

- Core 全套：**PASS**，44 個測試檔、501 個測試通過。
- Auth focused tests：**PASS**，`antigravitySession.test.ts` 與 `providerRecovery.test.ts` 共 33 個測試通過。
- Core typecheck：**PASS**；UI build：**PASS**；API tests：**PASS**，90/90。
- 首次重跑使用 Node v24.11.0，SQLite 原生模組要求 Node ABI 127，而目前 Node 要求 ABI 137，造成資料庫測試載入失敗。改用已安裝的 Node v22 執行原命令後，全套 501 個測試通過；未重建或安裝依賴。
- 安全檢視：**未發現可報告問題**。受保護資料為本機日記與排程診斷；信任邊界是應用程式到 Antigravity CLI。失敗輸出只進入分類器，持久錯誤訊息使用固定安全文字；CLI 以 `execFile`、`shell: false` 執行。測試用假 token 確認錯誤回應及 telemetry 不保存原始 stderr。未執行真實 CLI 或登入，因此不宣稱真實登入流程已驗證。
- Lint：**SKIPPED**。根目錄與 Core 都沒有 lint script，專案也沒有 ESLint／Biome 設定或本機執行檔。
- 安裝版 App 與自然排程仍未驗證；不影響本次本機合成 API QA 的 PASS 範圍。

## Owner source interpretation of Kanban telemetry — 2026-10-18

The black-box report left the exact meaning of the Kanban counts open. Current source inspection resolves the observed difference: `dailyScheduler.ts` increments `attempted` once per eligible active project after `syncKanbanAiCards` returns; when the per-run auth latch blocks the generator before `execFile`, that project is counted as a failed generation attempt. `skipped_no_activity` counts projects without same-day sessions, and `skipped` counts disabled Kanban AI. These are scheduler-workflow counts, not child-process start counts. Therefore `attempted=2, failed=2, skipped_no_activity=1` is consistent with the fake-CLI record showing no process call after the auth-failing generation. No additional CLI invocation occurred and no code correction was needed.

## Fresh Owner regression verification — 2026-10-18 15:24 CST

- Core full suite: **PASS**, 44 test files and 502 tests.
- The first parallel full-suite run exposed one flaky fixture case: its 2-second process timeout could fire before the fake CLI started under test load. Three isolated reruns passed; a Node 22 probe confirmed the child emits and flushes the diagnostic before timeout when it starts.
- The fixture now waits for a readiness file written only after stderr flush, then verifies the timeout classification, one auth callback, and absence of the fake secret from the public error. The targeted case and full Core suite both pass.
- No product source changed in this correction. The remaining unchecked dirty-data matrix item is intentionally unverified because this route forbids reading user databases; fixture QA remains synthetic-only.
