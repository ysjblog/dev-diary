---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-summary-continuity
reasons: production_contract
---
# Delta Spec: Daily summary continuity
## 中文摘要
保留既有資料，修正摘要格式、刷新與設定覆寫，增加昨天漏跑的有限補跑。
## Baseline
Capability: `dev-diary-macos-app`.
`openspec/specs/dev-diary-macos-app/spec.md`
## MODIFIED Requirements
### Requirement: Failed AI generation has bounded durable recovery
The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics, prioritizing explicit quota failure over incidental authentication messages. Background scans SHALL NOT probe AI independently of due diary work. Newly failed AI runs SHALL persist `AI_PROVIDER_UNAVAILABLE:` errors and telemetry, with global three-hour backoff after the latest marked failure across dates and process restarts. On an enabled tick, current-day due work SHALL take priority; otherwise at most one oldest failed prior date within seven days SHALL be retried using its original Taipei date. Past-date retry SHALL only update date-scoped diaries/highlight, preserving manual/confirmed content and leaving rolling summaries/Kanban untouched. Any valid running lease on any date SHALL prevent automatic concurrent claims. Invalid marked failure timestamps SHALL block automatic retries until manual repair. The same global backoff SHALL apply to due current-day automatic work. Existing success rows and failures without the marker SHALL NOT be replayed by this recovery mechanism. If no marked retry is eligible, yesterday with recorded activity and no scheduler row MAY be claimed for date-scoped recovery; the claim SHALL recheck row absence atomically and obey all global cooldown and lease guards.
#### Scenario: Quota failure survives restart and midnight
- **WHEN** a marked AI failure is less than three hours old, or a valid lease owns its date
- **THEN** no automatic AI retry starts; after three hours an eligible tick may retry the original date within seven days even after restart/midnight.
#### Scenario: Recovery preserves history and current work
- **WHEN** an eligible failed prior date is retried
- **THEN** confirmed diaries and manual highlight survive, no rolling summary/Kanban changes occur, success closes that date, and today's due work is not suppressed.

## ADDED Requirements
### Requirement: Daily highlights tolerate generated Markdown structure
Dashboard SHALL display stored inline labeled summaries and Markdown sections named 達成/完成, 阻礙/風險, 下一步/next. Whitespace, bold labels and list prefixes SHALL be accepted. Unknown sections and fenced code SHALL NOT be assigned to the previous recognized section. Empty input SHALL yield no highlights; content SHALL render as text without HTML execution. Multiple lines in one recognized section SHALL be joined; at most three distinct kinds SHALL be returned in source order. After manual scheduler completion the UI SHALL refresh dashboard and selected project data, including partial writes when the run reports failure.
#### Scenario: Existing sectioned highlight is visible
- **WHEN** stored Markdown uses `### 達成` followed by bullet text
- **THEN** the dashboard API and UI expose its content without another AI call or DB rewrite.
### Requirement: Agent preferences survive unrelated settings writes
General settings forms SHALL omit agent runtime preferences, because those controls live in CLI Agents. A canonical agent patch SHALL send only its id and explicitly edited fields. Core SHALL preserve omitted enabled/model/reasoning fields, validate supplied fields, and preserve other agents. Explicit CLI-default model selection SHALL remain supported. The new UI SHALL require `settings.agent-preferences.partial-v1` before writes.
#### Scenario: Stale settings form does not reset Gemini
- **WHEN** another client has selected Auto (Gemini) and a stale general settings form or another agent field is saved
- **THEN** Auto (Gemini) remains persisted unless that model field is explicitly changed.
#### Scenario: Missed yesterday is recovered after midnight
- **WHEN** enabled automatic tick occurs after midnight with no run for yesterday, yesterday has sessions, no cooldown/live lease, and no higher-priority work
- **THEN** at most yesterday is recovered with original date; concurrent claims recheck absence and confirmed content survives.
## Impacted Readers and Writers
Core scheduler writes run records; dashboard reads stored Markdown; settings API normalizes partial agents; React writes narrow patches and refreshes snapshots.
## Compatibility and Migration
No schema migration. Existing complete agent patches remain valid. Historical marked-failure and missing-yesterday recovery never replay existing success rows. Current-day semantics migration retains baseline behavior; this Change does not increase DAILY_SCHEDULER_SEMANTICS_VERSION. Rollout stops both runners before replacing App; backup App/SQLite, verify capability and restore Auto only with user approval.
## Verification Mapping
Parser/API tests, partial setting tests, midnight/lease tests, UI refresh tests, isolated runtime smoke and independent QA.
## Open Questions
None.
