---
openspec_level: o3
template_version: owner-workflow/v1
change: antigravity-auth-failure-latch
reasons: auth_authorization, credentials_secrets
---
# Technical Design: antigravity-auth-failure-latch

## 中文摘要

在既有 provider context 中傳遞兩個窄用途回呼：某次呼叫確認 auth failure 時通知 scheduler；之後每次呼叫前查詢是否要略過 Antigravity。scheduler 將同輪 latch 與既有 session cooldown 綁定。

## Context

目前 `DailySchedulerRuntime` 在輪次開始呼叫 `AntigravitySessionGate.ensureHealthy`。後續 Antigravity provider 錯誤會被 `generateProjectDiaryDraft` 或 `generateDailySummaryDraft` 轉成 fallback，但 session gate 不知道實際呼叫已認證失敗。Kanban 也使用同一 CLI runner，必須收到相同 provider context。

## Goals / Non-Goals

- Goals: 確認 auth 後停止同輪全部 Antigravity CLI 子程序；保留既有 deterministic fallback；跨 scheduler run 遵守現有 cooldown；錯誤分類與秘密保持安全。
- Non-Goals: token refresh、跨目錄登入、provider 換型策略、使用者 DB 或安裝版操作。

## Runtime Path and Data Flow

Scheduler creates a run-local `ProviderRunContext` → Antigravity prompt runner checks the suppression callback → CLI response/error is classified locally → auth-only callback updates the run latch and gate cooldown → later provider surfaces skip CLI and return the existing safe fallback. The configured CLI stdout/stderr is discarded after bounded classification.

## Decisions

- Add `shouldSkipAntigravity` and `onAntigravityAuthFailure` callbacks to `ProviderRunContext`; do not pass token or raw diagnostics through them.
- Add explicit auth-record/query methods to `AntigravitySessionGate`; keep state on the existing gate instance.
- Check suppression before model discovery and before the generation process, protecting both `agy models` and `agy --print`.
- Record auth only when the existing classifier returns `auth`; quota, timeout, empty output and unrelated failures keep their current handling.
- Use one shared Antigravity auth-marker predicate for both `classifyDiaryAgentFailure` and `antigravityFailure`; it must recognize the existing `not logged in` wording as well as the explicit Antigravity auth markers. Check quota markers first so quota remains quota.
- Pass the provider context through the Kanban generator path as well as summary/diary paths.

## Contract Inventory

| Contract | Existing / planned owner | Consumers |
|---|---|---|
| `ProviderRunContext` | Existing type in `core/src/services/diaryAgent.ts`; planned optional callbacks | Project summary, daily diary, global highlight and Kanban generators |
| `AntigravitySessionGate` | Existing class in `core/src/services/antigravitySession.ts`; planned auth state methods | `DailySchedulerRuntime` and background runner |
| Auth failure category | Existing `DiaryFailureCategory` classifier | Runner callback and scheduler fallback/telemetry |

## Execution Order and Failure Recovery

1. Confirm run ownership/lease as today.
2. Use existing session preflight and cooldown.
3. Before every Antigravity process, check the shared suppression callback.
4. On a classified auth failure, set the run-local latch and gate cooldown before returning to fallback handling.
5. Continue remaining records using existing deterministic fallback; do not write confirmed content or expose raw CLI output.
6. A later run may probe again only after the existing cooldown expires.

## Security and Privacy

Threat source is untrusted provider stdout/stderr and thrown subprocess diagnostics. The sink is only an in-memory category and fixed gate state; there is no path to credential files or raw diagnostic persistence. The shared auth-marker predicate receives text only for classification; callbacks carry only a category/boolean, and user-facing errors remain fixed safe messages. Existing `execFile` calls remain shell-free. A separate gate instance is not mutated. Tests use a fake CLI that includes a sentinel secret in its error to prove it does not escape.

## Migration and Rollback

No persistent migration. Rollback is source-only: remove optional context callbacks and gate methods while retaining prior scheduler preflight. No user data needs to be reverted.

## Risks / Trade-offs

An incomplete set of markers could miss a new CLI login message; an overbroad marker could suppress a healthy session. Keep the marker list explicit, test case/placement variants, and keep quota precedence. A cooldown may temporarily continue fallback after a user signs in; the next scheduled run can probe after cooldown.

## Open Questions

None.
