---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-ai-provider-recovery
reasons: production_contract
---
# Technical Design: Daily AI provider recovery
## 中文摘要
使用現有失敗狀態與執行時間保存重試節流，避免資料庫遷移；自動模式只接受即時模型清單的 Gemini 識別碼。
## Context
`dailyScheduler.ts` finalizes fallback-only runs as success. `antigravitySession.ts` treats every failed probe as possible session failure. `diaryAgent.ts` drops most subprocess error detail. `backgroundRunner.ts` probes even when no daily work is due. Existing `Default (CLI config)` correctly omits --model and must retain that meaning.
## Goals / Non-Goals
Restore truthful AI failure and bounded recovery; preserve explicit/default model behavior. No authentication or credential implementation changes; no schema migration, old success replay, provider hopping or cloud writes.
## Runtime Path and Data Flow
NEW `Auto (Gemini)` in existing string model field and UI options -> `createAntigravityPromptRunner` -> bounded `agy models` -> first ID matching anchored ASCII Gemini identifier -> existing argv invocation. Cache resolution only for that runner; failed discovery clears cache. Model discovery and generation both carry lease assertions and abort signal, no shell.
NEW sanitized quota classification precedes auth classification when both appear. Only fixed safe messages escape the runner. Health probe returns these safe messages; background scans no longer independently probe AI.
`DailySchedulerRuntime.runNow` keeps today's public behavior; NEW private execution method takes an internal date for retry only. Probe failure throws before project writes. If an attempted run has zero provider successes across summaries, diaries and highlight, finalize as failed with `AI_PROVIDER_UNAVAILABLE:` marker and telemetry; partial successes retain existing semantics. Kanban-only success cannot hide absent diary AI.
`tick` first attempts due ordinary current-day work. If not due, already successful or throttled, select at most one oldest failed marker row in prior seven Taipei dates, completed at least three hours ago. The three-hour backoff is global across all dates: any marked AI failure completed within three hours suppresses every automatic claim (including today); an invalid marked completion timestamp suppresses automatic claims until manual repair. A live run on any date prevents every automatic claim. Claim rechecks status, global cooldown and valid leases atomically; automatic retry never uses force. Current-day provider failure also observes the persisted three-hour cooldown. Failed backward recovery updates last-run status with the recovered date and never changes the current date used by later ordinary ticks.
Cross-date retry regenerates date-scoped diaries/highlight only; skip rolling project summaries and Kanban to avoid moving current summaries/cards backward. Preserve confirmed diaries and manual highlight. Existing legacy success rows remain untouched. Only newly marked failures are eligible.
## Decisions
First listed Gemini follows provider ordering without hardcoded versions. A separate opt-in avoids changing CLI-default semantics. Fixed three-hour backoff avoids untrusted reset-time parsing; max seven dates bounds backlog. No broad historical replay or new persistent queue.
## Contract Inventory
`agents[].model`: existing arbitrary string consumed by settings UI/Core. NEW automatic sentinel, existing explicit/default meanings preserved.
`daily_scheduler_runs`: existing status running/success/failed, completed_at/error/telemetry_json; NEW safe error prefix is retry authority. Writers: dailyScheduler.runNow/claimLease; readers: tick/getStatus/background runner, existing API/UI.
NEW `scheduler.daily.provider-recovery-v1` capability is published by Core health and manifest and required by frontend runtime compatibility before all settings writes (including Auto). Old Core cannot receive Auto from new UI. Tests assert zero mutations against old capability set.
`DailySchedulerRunResult`: unchanged shape; failed may still report committed fallback counts. No enum expansion.
## Execution Order and Failure Recovery
Claim -> probe -> date-scoped work -> fenced transaction -> terminal result. Probe errors persist failed telemetry without content writes; manual regeneration and errors during generation retain deterministic fallback. Pass ProviderRunContext to probe/discovery and check lease immediately after probe even when unhealthy. Active lease is never bypassed. Retry selector excludes malformed dates/timestamps, null completed_at and old successes. No eager replacement of already successful legacy days.
## Security and Privacy
Protect real diaries, manual text, account allowance and credentials. External CLI output is untrusted: allowlist model ID tokens, shell:false, bounded buffers/time, sanitized fixed errors only. Bound SQL parameters; preserve lease assertions before/after subprocess and inside writes. No reading or writing credentials. Test noisy auth+quota output and secret-like output redaction.
## Migration and Rollback
No DB migration. Existing explicit/default models stay unchanged. Upgrade must stop both old Core and background runner, replace binaries, start new Core, read back new health/manifest capability, then enable Auto via settings. Do not mix old/new runners. Rollback requires returning Auto (Gemini) setting to Default (CLI config) before running older binaries. Older binaries understand failed enums but lack cooldown: disable automatic scheduling before downgrade if pending failures exist. Do not install or mutate real settings until candidate passes and user authorizes that exact action.
## Risks / Trade-offs
No guarantee model quota is available. Partial-provider-success retry is deferred to avoid overwriting valid content. Historical fallback success repair remains explicit manual work. Seven-day expiry leaves older failed records visible for manual repair.
## Open Questions
None.
