# Delta Spec: Daily log completeness

## 中文摘要
三段總覽與有限分項補跑，保護人工確認及已成功的輸出。

## Baseline

Capability: `dev-diary-macos-app`
`openspec/specs/dev-diary-macos-app/spec.md`

## MODIFIED Requirements

### Requirement: Failed AI generation has bounded durable recovery
The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics. Background scans SHALL NOT probe AI independently of eligible diary work. Any attempted required diary surface that falls back or fails while AI is configured SHALL persist a failed run with an `AI_PROVIDER_UNAVAILABLE:` error and telemetry, even when another surface succeeds. Genuine no-activity outputs SHALL NOT count as provider failure. Kanban failure SHALL remain separately observable and SHALL NOT force successful diary outputs to replay.
Automatic ticks SHALL prioritize due current-day work, then process at most one oldest incomplete prior date within 30 Taipei days inclusive. A missing date with recorded activity, a marked AI failure, or a successful date with concrete missing/fallback/no-activity output despite recorded activity SHALL be eligible. Unrelated failed dates SHALL NOT replay. Selection SHALL be rechecked atomically when claiming a lease. A global three-hour backoff after the latest marked failure and any valid running lease SHALL block automatic claims across dates and restarts; malformed marked failure timestamps SHALL fail closed.
Automatic repair SHALL preserve nonempty successful AI diaries and confirmed diaries; it SHALL preserve successful highlights except when newly discovered activity replaces missing/no-activity diaries, and SHALL always preserve manual/confirmed highlights. Same-date retries SHALL skip known successful project summaries. Historical repair SHALL only update date-scoped diaries/highlights and SHALL NOT change rolling summaries or Kanban. Historical eligibility SHALL exclude projects created after the target day. A subsequent tick without remaining concrete holes SHALL make no provider call. Existing lease generation, cancellation and manual-write fences SHALL remain authoritative. The system SHALL persist highlight-refresh intent before replacing missing/no-activity diaries and retain it through failed attempts and process interruption until successful refreshed highlight commit or manual confirmation. Disabled-AI fallback SHALL be terminal for automatic reconciliation until AI is re-enabled. Aggregate legacy counters SHALL NOT establish per-project summary success.

#### Scenario: Partial provider failure remains retryable
- **WHEN** project diaries succeed but the global highlight fails
- **THEN** the date is failed with distinct surface telemetry and, after three hours, only incomplete required output is generated; successful diaries remain unchanged.

#### Scenario: Late scan data repairs a previously successful no-activity date
- **WHEN** an eligible date has a no-active-session diary and persisted target-date sessions later appear
- **THEN** one bounded automatic repair generates that diary and refreshes its non-manual global highlight while preserving unrelated successful outputs and current rolling summaries.

#### Scenario: Missing older date is repaired within the bounded horizon
- **WHEN** an enabled tick finds recorded activity on a date within 30 days with no run row
- **THEN** it may claim only one oldest eligible date, obey all global guards, and write date-scoped output without moving rolling summaries backward.

#### Scenario: Confirmed content and already complete dates remain unchanged
- **WHEN** confirmation exists or all required date outputs are already complete
- **THEN** automatic repair does not invoke a provider for that protected output or overwrite it, including confirmation written during an in-flight provider call.

#### Scenario: Interrupted late-activity repair resumes the highlight
- **WHEN** a late-activity diary fails or commits before the process exits
- **THEN** durable refresh intent remains eligible and the next successful repair refreshes the global highlight.

#### Scenario: Disabled AI does not create a retry loop
- **WHEN** deterministic fallback exists and AI is disabled
- **THEN** subsequent ticks and restarts leave it unchanged, while re-enabling AI makes the fallback eligible.

#### Scenario: Equal project counts do not imply equal identities
- **WHEN** legacy telemetry has only aggregate success counts and the active project set changes
- **THEN** those counters do not suppress the newly active project's summary.

## ADDED Requirements

### Requirement: Three-section daily highlight generation
The system SHALL consistently request the three Markdown sections `達成`, `阻礙`, and `下一步` in default, runtime safety and retry instructions. Deterministic fallback SHALL use the same three sections and SHALL NOT add a separate `解決` section. User prompt content SHALL remain stored unchanged; the explicit three-section output contract SHALL be applied consistently at generation.

#### Scenario: Customized prompt is not contradicted by retry formatting
- **WHEN** a configured three-section highlight prompt runs or retries after empty output
- **THEN** the effective instructions and fallback all use the same three sections and contain no instruction requiring four bullets.

## Impacted Readers and Writers
Scheduler, settings defaults, existing diary/highlight read models and telemetry UI.

## Compatibility and Migration
Additive telemetry only; no database migration. Existing manual content and unrelated active changes remain protected.

## Verification Mapping
Core scheduler regression suite, providerRecovery suite, isolated runtime and independent QA described in doc/test/repair-daily-log-completeness.md.

## Open Questions
None.
