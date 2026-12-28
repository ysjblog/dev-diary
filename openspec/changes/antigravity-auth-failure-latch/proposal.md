---
openspec_level: o3
template_version: owner-workflow/v1
change: antigravity-auth-failure-latch
reasons: auth_authorization, credentials_secrets
---
# Change Proposal: antigravity-auth-failure-latch

## 中文摘要

DevDiary 背景排程在實際 Antigravity 呼叫回報登入失效後，會停止該輪後續 `agy` 呼叫並使用既有安全備援，避免逐專案重複觸發登入提示。

## Why

2026-10-16 夜間排程的 CLI 記錄在多個 provider 呼叫中反覆出現「未登入」訊息。現有 gate 只在每輪開始預檢；如果預檢成功但之後某次生成才失效，錯誤雖會轉成備援摘要，卻沒有通知 gate，後續摘要、日期日記、每日重點和 Kanban 呼叫仍會啟動 `agy`。

## What Changes

- 將實際 Antigravity 呼叫的 auth 分類結果回報給 scheduler run 與共用 session gate。
- 同一輪首次 auth 失敗後，所有後續 Antigravity surface 直接使用既有 fallback，不再建立 `agy` 子程序。
- gate 的既有 cooldown 延伸到實際呼叫中的 auth 失敗；quota、timeout 和其他錯誤不觸發 auth latch。
- 原始 CLI 輸出與 token 不進入 telemetry、資料庫或其他檔案。

## Scope

Capability：`dev-diary-macos-app` 的 Antigravity runner、每日 scheduler、session gate 與對應測試。

## Non-Goals

不刷新或搬移 token、不自動操作登入視窗、不變更 quota/timeout 重試政策、不安裝或發布 DevDiary，也不重跑使用者真實資料庫。

## Capabilities

### Modified Capabilities

- `dev-diary-macos-app`: 增加實際生成階段認證失敗後的排程級停止呼叫契約。

## Impact

變更限於 `core/src/services/diaryAgent.ts`、`core/src/services/antigravitySession.ts`、`core/src/services/dailyScheduler.ts`、Kanban generator 呼叫邊界及 Core tests；不新增資料庫欄位或 UI 欄位。

## Risks

若 auth marker 分類太寬，可能把非認證錯誤誤判成登入失效；若只在某一 provider surface 傳遞回呼，其他 surface 仍會重複呼叫。測試需分開覆蓋 auth、quota、timeout，並用 fake CLI 驗證跨 surface 呼叫數。此變更無法延長或刷新過期 token。

## Open Questions

None.
