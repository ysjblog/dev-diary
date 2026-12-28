---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-summary-output-stability
reasons: material_external_dependency
---
# Technical Design: repair-daily-summary-output-stability

## 中文摘要

保留既有 local-first 邊界，將「內容」、「編輯保護」與「這次結果怎麼來的」分開保存。這樣日期、AI 成功、固定規則備援和沒有活動都能在 Core、API 與介面中一致呈現。

## Goals / Non-Goals

Goals: 修正 no-session 日期標題、建立可讀的 outcome 契約、降低不必要的 Kanban provider 負載、為全域空輸出提供一次有界重試，並保留 confirmed 內容與舊資料可讀性。

Non-goals: 不讓 AI 決定日期、是否應跳過 provider、是否可覆寫 confirmed，亦不把重試擴展成無限重跑或背景補跑。

## Context

2026-10-16 的自然 scheduler run 已成功完成，但資料顯示 18 個無 session 專案的 `summary_date` 已是目標日、可見 heading 仍是舊日；日期日記則用 AI 狀態欄位承載 no-session；Kanban AI 對無活動專案仍被呼叫。這個設計修正的是結果契約與呼叫順序，不是回放或直接修補昨日資料。

## Contracts and Data Flow

1. `daily_logs.summary_outcome` 保存每日全域結果；`summary_status` 仍表示使用者是否已確認。
2. `project_daily_diaries.outcome` 保存日期日記結果；`status` 仍只表示 `ai_generated` 或 `confirmed` 的編輯保護。
3. `projects.ts` 與 export/backup read model 讀取 outcome；舊 row 由 fallback marker、status 和既有欄位做 deterministic 退化判斷。`metric_strip.summary_outcome` 是最新 global daily log 的 outcome；單一 project summary 的結果只由 project-summary telemetry 表示，不與 global 欄位混用。
4. 普通 run 先依 Taipei 日期查 session。無活動專案：不叫 provider，更新 `summary_date`，只替換 `markdown_ai`／`markdown_user` 中可辨識的 `專案摘要（YYYY-MM-DD）` 標題日期，其他文字原樣保留；新 row 建立簡短無活動摘要。日期日記寫 `no_active_session`。
5. 有活動專案：摘要和日期日記走既有 provider。成功寫 `ai_generated`；provider 失敗寫 `deterministic_fallback`；confirmed row 仍原樣保護。
6. Kanban deterministic cards 仍可對所有普通專案整理；Kanban AI 只對 active project 執行，no-session 記入 `skipped_no_activity`，停用時仍記入既有 `skipped`。
7. 全域摘要成功時寫 `ai_generated`；provider 回傳空 markdown 先分類為 `empty_output`，空輸出／逾時只重試一次，第二次仍失敗則寫 `deterministic_fallback`；沒有任何活動寫 `no_active_session`。

## Runtime Path and Data Flow

`DailySchedulerRuntime.runDate` 取得 Taipei target date -> 讀取 persisted sessions -> active project 寫入 project summary/date diary -> no-session project 做 date-only heading refresh 與 no-session diary -> deterministic Kanban synthesis -> active project 才呼叫 Kanban AI -> global highlight 依 active day 產生、必要時有限重試 -> 單一 transaction 寫入 daily log、outcome 與 telemetry。Projects read model、Settings cards 和 backup 只讀 Core 已寫入結果。

## Decisions

- 使用 additive columns，不改寫既有 `status`／`summary_status` 的編輯保護語意。
- 日期 heading 只處理明確的 `專案摘要（YYYY-MM-DD）` 標題；無法辨識的人工內容不自動重寫。
- 以本機 deterministic 規則決定 active/no-session、retry eligibility、outcome 與 schema readiness；Jev 只協助窄的設計取捨。
- Kanban AI 只處理 active project；全域摘要對 empty/timeout 最多一次 retry。

## Contract Inventory

Writers: `core/src/db/schema.ts`, `core/src/db/index.ts`, `core/src/services/projectWrites.ts`, `core/src/services/dailyScheduler.ts`, `core/src/services/exports.ts`。

Readers: `core/src/services/projects.ts`, `core/src/domain/types.ts`, `src/api/projects.js`, `src/App.jsx`, `src/api/settings.js`, Markdown/backup consumers and tests。主要欄位是 `daily_logs.summary_outcome`、`project_daily_diaries.outcome`、既有 `summary_date`、`fallback_report` 與 telemetry provider failure records；Settings 額外讀取 `kanban.ai_invocations.skipped_no_activity`。

## Execution Order and Failure Recovery

先寫 Level 4 測試與 schema/read-model contract，再做 migration、writer、scheduler/provider、UI label；每個 Owner fix 後重跑 focused tests。scheduler 失敗仍由既有 lease/finally path 結束；provider retry 失敗不阻止 deterministic fallback/telemetry 寫入；migration 不完成時 background runner fail closed。

## Failure Recovery and Observability

- 重試只允許 `empty_output` 與 `timeout`，每次 run 最多一個 global retry，且重試使用同一 Taipei target date、同一 bounded redacted input 與同一 lease。
- `auth`、`quota`、`provider_unavailable`、`tool_flow` 等不做重試，直接保留固定規則摘要；provider failure record 保留最後可操作原因。
- outcome 與既有 telemetry 分開：telemetry 說明本次執行統計，outcome 說明每筆持久化結果。UI 不從 markdown 猜測 AI 是否成功。
- Additive schema patch 由 Core 完成；背景 runner 只接受新的 schema version，不自行 migration。失敗時不覆寫 confirmed，也不刪除既有資料。

## Security and Privacy

維持現有 provider 的 sandbox、bounded redacted evidence、Core-only filesystem/SQLite access、無工具指示與敏感資訊過濾。新增欄位只保存狀態標記和已存在的 fallback category，不保存 raw transcript、credential 或絕對路徑。

## Alternatives

- 只靠 `fallback_report` 推斷狀態：拒絕，會把舊資料的文字和 UI 語意綁死，也無法穩定區分真正 AI 成功與 no-session。
- 為每種結果建立新表：拒絕，會擴大 migration、export 與 read model 風險，沒有必要。
- 所有 Kanban 專案都呼叫 AI：拒絕，已由 2026-10-16 實際資料證明會增加 provider 逾時與空輸出。
- 逾時與空輸出無限重試：拒絕，會放大 provider 負載並延長 scheduler lease；採一次重試即可改善 transient empty output，又保留 bounded runtime。

## Rollback

程式 rollback 以新 commit 還原；資料欄位為 additive，舊程式可忽略新增欄位。不要回復或直接改寫歷史摘要內容；日期標題修正只針對可辨識標題，未知格式保留原文。

## Migration and Rollback

Schema version bump is additive and idempotent. Core initialization adds missing columns and derives legacy outcomes on read; the background runner refuses stale schema. Rollback is a new source change, not a destructive database rollback; existing rows, confirmed text and unknown markdown remain recoverable.

## Risks / Trade-offs

The one retry can add bounded latency to a global run, but calling fewer Kanban providers should reduce total runtime. Older external readers that ignore additive fields continue to use legacy status; newer UI must use outcome to avoid mislabeling fallback as AI success. Recognized heading replacement improves visible date correctness while deliberately leaving unknown manual formats untouched.

## Open Questions

None.
