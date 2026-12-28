---
openspec_level: o2
template_version: owner-workflow/v1
change: repair-daily-log-completeness
reasons: durable_shared_contract, material_decision
---
# Change Proposal: repair-daily-log-completeness

## 中文摘要
統一每日總覽三段格式，讓遲到匯入、漏跑及部分失敗可有限補齊；不覆寫已確認日記、不倒退專案摘要。

## Why
The live read-only audit found a missing day with persisted sessions, a no-active-session diary with later-visible sessions, and successful scheduler rows containing fallback highlights. Core ticks independently of the hourly scanner, and recovery currently ignores successful dates and missing dates older than yesterday. Historical startup causes cannot be reconstructed from the retained records.

## What Changes
- Three-section highlights in default, safety and retry prompts plus deterministic fallback.
- NEW bounded completeness reconciliation over the previous 30 Taipei dates and due current date; one date per tick.
- Preserve successful outputs on automatic retry; classify any required diary surface fallback as failed, retaining three-hour backoff.
- Keep Kanban outcomes separate; never replay historical Kanban or rolling summaries.

## Scope
Core scheduler, prompt defaults, regression and isolated runtime tests, current spec reconciliation.

## Non-Goals
No source-session timestamp/message parser redesign, no UI change, no credential/provider changes, no installation, no live historical writes in this change. Original 10/5 launch cause remains unknown. Per-message cross-day attribution and refreshing already-successful diaries for additional same-project messages remain outside this bounded repair.

## Capabilities
### Modified Capabilities
- `dev-diary-macos-app`: bounded completeness recovery and three-section highlights.

## Impact
Existing status enums remain success/failed; failure details identify incomplete diary surfaces. Additive telemetry reports preserved AI outputs. No database schema migration or API removal.

## Risks
Recovery can spend AI quota after installation: at most one date per tick, 30-day horizon, three-hour global failure backoff. No generation is performed against live data during validation.

## Open Questions
None. User approved the recommendations. Local code repair and isolated verification are authorized; installation/live backfill remain separate.
