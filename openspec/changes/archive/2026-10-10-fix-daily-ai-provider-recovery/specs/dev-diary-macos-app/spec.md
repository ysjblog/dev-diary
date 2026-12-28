# Delta Spec: Daily AI provider recovery
## 中文摘要
日誌零 AI 成功時可安全重試，自動選擇 Gemini 不綁定版本。
## Baseline
`dev-diary-macos-app` at `openspec/specs/dev-diary-macos-app/spec.md`.
## Impacted Readers and Writers
Core diaryAgent, antigravitySession, dailyScheduler, backgroundRunner; settings model options; scheduler API/UI readers.
## Compatibility and Migration
Keep existing enums and explicit/default model semantics. No automatic replay of existing success rows. Auto model must be changed to CLI default before downgrade; disable scheduler before downgrade with pending failures.
## Verification Mapping
`doc/test/daily-ai-provider-recovery.md`; runner, session, scheduler, background tests; isolated runtime and desktop screenshot; independent QA.
## Open Questions
None.
## MODIFIED Requirements
### Requirement: Scheduler and runtime lifecycle are fail-safe

The system SHALL run ordinary in-app scheduler ticks at most once per configured target day and current scheduler semantics version, expose preflight and Run now status, recover from sleep-like Core gaps with a recovery tick, and use a redacted runtime manifest plus loopback validation for dynamic Core-port discovery. At or after the configured `Asia/Taipei` wall-clock run time, scheduler target date `D` is the current `Asia/Taipei` calendar date at execution; forced Run now uses the same target-date rule, while explicit project diary request dates remain exact user input. A 01:00 run therefore includes only target-date sessions persisted before that point and SHALL NOT automatically rerun when later same-day activity arrives. Scheduler writes and status use that same `D`. A SQLite-backed `daily_scheduler_runs` record keyed by `D` SHALL atomically claim one non-forced run with `owner_instance_id`, `lease_expires_at`, and `status`; an active valid lease returns `running`, a terminal success under the current semantics returns ordinary `skipped`, and an expired lease is recovered as failed before a later claim. Core SHALL persist the `NEW` internal settings marker `daily_scheduler.semantics_version` only with successful finalization. If an existing success for `D` was produced under missing or older semantics, the first eligible tick under current semantics SHALL safely reclaim `D` once without bypassing a valid lease or confirmed-content protection. `force: true` is an operator-initiated rerun for resolved target date `D` and may claim a new attempt only when no valid lease exists. For `D`, existing scheduled Project summary and Kanban stages retain their current scope, while Daily diary generation invokes only eligible target-date projects and remains idempotent under current semantics. The stable result reports non-negative updated/preserved/fallback counts for eligible Daily diary projects. The scheduler SHALL execute per-project work before one SQLite transaction for the global Daily highlight, semantics marker and durable scheduler success state. A per-project generated fallback is not a run failure when another summary, diary or highlight operation succeeds with AI. A failed provider preflight or a run with no provider-generated summary, diary or highlight SHALL finalize as failed, preserve sanitized telemetry, and remain eligible for the bounded provider recovery requirement. Successful ordinary snapshots remain once per date. If that final transaction fails, it SHALL roll back its highlight/marker/success-state effects and preserve retry safety.

#### Scenario: Scheduler runs the current Taipei date as a point-in-time snapshot

- **WHEN** the enabled scheduler becomes eligible at 01:00 on Taipei date `D`
- **THEN** it claims and persists outputs for `D` using sessions already persisted between `D 00:00` and execution time; later ordinary ticks under the same semantics skip even if later same-day activity appears.

#### Scenario: Older scheduler meaning does not suppress the first current-semantics run

- **WHEN** `daily_scheduler_runs` already contains success for `D` but settings do not record the current scheduler semantics marker
- **THEN** the first eligible current-semantics tick may safely rerun `D`, then records the marker only with durable success; subsequent ordinary ticks skip.

#### Scenario: Run now uses the current Taipei date

- **WHEN** an operator invokes Run now at any Taipei wall-clock time on date `D`
- **THEN** Core targets `D`, processes only projects with target-date sessions present at invocation, and preserves confirmed diary rows.

### Requirement: Scheduler target date and lease time are independent and observable

The system SHALL capture one immutable `Asia/Taipei` target-date instant for each run while lease claim, renewal, expiry checks and completion timestamps use a live clock that advances for the duration of the work. A long-running owner that successfully renews MUST retain ownership; a different owner MUST NOT reclaim it merely because provider work exceeds the original lease duration. Owner id plus monotonically incremented lease generation SHALL fence every provider/mutating stage. Renewal failure MUST abort in-flight provider work and no later provider call or persistent effect may begin under that stale owner. The abort signal and lease assertion MUST cross every prompt runner, project/daily/Kanban generator, configured wrapper, `projectWrites`, global-summary and Kanban intermediary boundary; each boundary checks before invocation, immediately after await, and inside the write transaction. Fetch and owned CLI child processes MUST receive the shared abort signal. The persisted/background result SHALL report real elapsed time, configured provider id, actual agent ids, sanitized fallback categories, and the exact typed units/equations from Design for Project summary projects, Daily diary projects, one run-level highlight, deterministic Kanban card writes and project-level Kanban AI invocations. An attempted provider operation MUST end in exactly one of provider success, committed deterministic fallback, or failed; terminal lease loss aborts the run and is not misreported as a completed invariant.

#### Scenario: Provider work exceeds the initial lease duration

- **WHEN** a run targets Taipei date `D`, provider work continues beyond the initial lease, and the live owner renews at the configured interval
- **THEN** target date remains `D`, lease expiry and completion advance with real time, no second owner can claim `D`, and final elapsed time is non-zero.

#### Scenario: Owner loses its lease during provider work

- **WHEN** renewal fails or another generation becomes authoritative while a provider request is in flight
- **THEN** the stale runner aborts, starts no later provider call, passes no later write fence, records no provider success for that result, and a valid new owner can proceed without interleaved stale writes.

#### Scenario: Provider is unavailable before invocation

- **WHEN** the selected provider is disabled, unresolved, unreachable, or rejected before generation
- **THEN** a scheduler Antigravity preflight failure records a failed attempt and safe diagnostic before any content write; manual regeneration and failures encountered during generation retain deterministic fallback with a safe reason, and telemetry never claims provider-generated success for fallback.

#### Scenario: Provider returns immediately before lease loss is observed

- **WHEN** an intermediary awaits provider output and the scheduler loses its lease before the subsequent SQLite write
- **THEN** the post-await or in-transaction assertion throws terminal lease loss, no returned draft/card is persisted, and no provider-success counter increments.

#### Scenario: Kanban provider fails after invocation

- **WHEN** a Kanban provider invocation times out, returns malformed output or otherwise fails without a committed deterministic fallback
- **THEN** the invocation increments `attempted` and `failed` exactly once with a sanitized category, increments neither provider success nor fallback, writes no AI card, and preserves the telemetry equation from Design.

## ADDED Requirements
### Requirement: Automatic Gemini selection follows available provider models
The system SHALL offer `Auto (Gemini)` for Antigravity, discover the current provider model list, and select the first valid Gemini model identifier without a hardcoded version. A NEW `scheduler.daily.provider-recovery-v1` capability SHALL be published consistently in Core health/manifest and required by new UI before settings writes; absent capability SHALL lock writes and MUST NOT persist Auto to an old Core. Existing CLI-default mode SHALL continue omitting the model argument, and explicit models SHALL be passed unchanged. Empty or invalid Gemini discovery SHALL fail with a safe error and MUST NOT silently invoke another family. Discovery SHALL honor cancellation and lease checks.
#### Scenario: CLI defaults to another family
- **WHEN** the user selects Auto (Gemini) and the current model list contains Gemini IDs
- **THEN** the invocation uses the first valid listed Gemini ID regardless of CLI default, without changing global CLI settings.
#### Scenario: No valid Gemini model is available
- **WHEN** discovery fails or contains no valid Gemini ID
- **THEN** no generation starts and a sanitized failure is reported.
### Requirement: Failed AI generation has bounded durable recovery
The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics, prioritizing explicit quota failure over incidental authentication messages. Background scans SHALL NOT probe AI independently of due diary work. Newly failed AI runs SHALL persist `AI_PROVIDER_UNAVAILABLE:` errors and telemetry, with global three-hour backoff after the latest marked failure across dates and process restarts. On an enabled tick, current-day due work SHALL take priority; otherwise at most one oldest failed prior date within seven days SHALL be retried using its original Taipei date. Past-date retry SHALL only update date-scoped diaries/highlight, preserving manual/confirmed content and leaving rolling summaries/Kanban untouched. Any valid running lease on any date SHALL prevent automatic concurrent claims. Invalid marked failure timestamps SHALL block automatic retries until manual repair. The same global backoff SHALL apply to due current-day automatic work. Existing success rows and failures without the marker SHALL NOT be replayed by this recovery mechanism.
#### Scenario: Quota failure survives restart and midnight
- **WHEN** a marked AI failure is less than three hours old, or a valid lease owns its date
- **THEN** no automatic AI retry starts; after three hours an eligible tick may retry the original date within seven days even after restart/midnight.
#### Scenario: Recovery preserves history and current work
- **WHEN** an eligible failed prior date is retried
- **THEN** confirmed diaries and manual highlight survive, no rolling summary/Kanban changes occur, success closes that date, and today's due work is not suppressed.
