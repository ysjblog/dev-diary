---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-log-completeness
reasons: durable_shared_contract, material_decision
---
# Technical Design: repair-daily-log-completeness

## 中文摘要
以持久化輸出是否完整判斷補跑，不再只看整天 success；保留成功及 confirmed 內容，避免整日重做。

## Context
Existing core/src/index.ts runs a minute tick independently of hourly background scans. dailyScheduler.ts tick only recovers marked failed dates within seven days or an entirely missing yesterday. runDate treats any AI success as day success. Prompt safety and retry paths conflict with the configured three-section prompt.

## Goals / Non-Goals
Goals: close missing/no-activity/fallback holes with bounded retries and no rewriting of successful outputs. Non-goals: message-level cross-day attribution, refreshed successful diaries for later additional messages, live install or data repair, redesign of Kanban generation.

## Runtime Path and Data Flow
NEW completeness helper reads present non-ignored projects with target-date sessions, project_daily_diaries status/outcome/fallback_report and daily_logs summary_status/summary_outcome/global_summary_user. It flags missing, no_active_session or deterministic_fallback output. confirmed/manual and nonempty successful AI outputs are terminal. Only currently tracked projects created by the end of the target date are eligible for historical work.
When AI is disabled, existing deterministic fallback is terminal for automatic reconciliation; missing/no-activity holes may be repaired once without providers. Re-enabling AI makes fallback eligible again. Automatic current-day due work takes priority, then oldest eligible prior date within 30 days inclusive. One tick executes at most one date. Missing dates require recorded activity. Successful legacy rows may reopen only when a concrete incomplete output exists. Unrelated failed rows remain excluded; expired running leases become reclaimable for eligible work. Selection is rechecked inside claim transaction. Existing global live-lease/backoff guards remain authoritative.
Automatic retry reads previous telemetry before claim. NEW project_summary_success_ids stores successful project ids, used to skip same-date rolling summaries. Legacy aggregate counters MUST NOT establish per-project success. Only persisted ids from the same date establish success; absent/malformed metadata is unknown. Historical work never changes rolling summaries or Kanban.
Diary output is skipped when confirmed or successful AI; missing/fallback/no-activity with real sessions is generated. No-activity rows for genuinely inactive projects remain deterministic. A successful highlight is preserved during fallback-only repair; if newly discovered activity replaces missing/no-activity diaries, the highlight refreshes once after diary success. Manual highlights never invoke AI or change content. NEW highlight_refresh_pending in telemetry_json is persisted under the lease before replacing any missing/no-activity diary and remains true through diary fallback, exceptions and expired-lease restart. Selection consumes it even when all diaries are now successful. Clear only in the terminal transaction that commits a successful refreshed highlight (and no newly uncovered activity), or observes manual confirmation. Summary success ids checkpoint after each provider result, not only at terminal completion. A new activity snapshot discovered during generation retains pending=true for the next eligible tick.
Any attempted required diary surface fallback/failed (excluding genuine no activity) with configured AI makes the run failed using AI_PROVIDER_UNAVAILABLE and the existing three-hour backoff. Kanban failures remain explicitly reported in their own telemetry, do not cause all diary surfaces to replay, and historical recovery skips Kanban entirely. Same-day automatic retries skip Kanban too.

## Contract Inventory
Writer: DailySchedulerRuntime and settings.ts defaults. Readers: scheduler tick/claim, getStatus, Settings telemetry display, daily_logs and project_daily_diaries read models. Existing statuses and counters remain valid; NEW optional preserved_ai counts and project_summary_success_ids are additive. Existing UI ignores unknown fields. No parser or authentication boundary changes.

## Execution Order and Failure Recovery
Claim with live clock and generation fence -> validate AI gate -> active snapshot -> only needed project outputs -> optional ordinary Kanban -> only needed highlight -> terminal transaction. Assert lease before/after providers and within writes. Cancellation and manual confirmation continue to win. A retry may partially write, but completed diary rows remain checkpoint evidence across restarts. Summary success ids accumulated in telemetry are saved on failure too. Three-hour cooldown applies globally after a marked failure, including partial failure. Completed legacy success with concrete holes may repair without an artificial failure cooldown.

## Decisions
30 days replaces seven/yesterday-only coverage, addressing the audited older missing date without unbounded replay. Keeping one daily lease row avoids migration; per-attempt audit history remains a limitation. Pre-scan on every minute tick was rejected because it duplicates scans and cannot prevent all late arrival; reconciliation repairs the concrete output hole after ingestion. New cross-day message attribution is deferred because session end_time does not prove activity on every intervening day.

## Security and Privacy
Only parameterized queries and existing redacted provider inputs; no raw sessions in reports. Synthetic fixtures and localhost stub providers only for tests. Existing confirmed/manual protections and lease fences must pass adversarial checks.

## Migration and Rollback
No schema migration. Existing telemetry lacking additive fields remains readable. Rollback returns old recovery policy and does not delete outputs. No live database changes during this task.

## Risks / Trade-offs
30-day reconciliation adds bounded query work and potential provider calls after installation; cannot reconstruct absent session inputs. Historical rolling summary failures cannot be replayed without moving the current summary backward, so historical recovery covers date diary/highlight only. Conflicting older active output-stability change concerns defaults/outcome fields but does not own recovery policy; preserve it as unclosed prior work and do not claim its acceptance.

## Verification
Level 4 full relevant suites, dirty/legacy state matrix, current/old-date/confirmation/cooldown boundaries, isolated local runtime Smoke and independent black-box QA.

## Open Questions
None.

## Consolidated Review Fixes
F1: durable highlight_refresh_pending before diary writes, retained across failure/crash; F2: disabled fallback terminal until re-enabled; F3: no aggregate identity inference. Test diary failure then success, interrupted checkpoint, repeated disabled ticks/restart, and equal-count project identity replacement.
