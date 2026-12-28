# Daily summary output stability test plan

## Route

- Level: 4
- Reason: repeated AI/provider instability plus persistent state, date-bound scheduler, additive schema migration, UI-visible outcome semantics, and external provider timeout/empty-output boundaries.
- Required evidence: Core contract tests, provider retry tests, schema/read-model tests, localhost/API readback, desktop-only black-box QA, security scan and diff review.

## Cases

- [x] Existing no-session summary heading changes from an old date to the target date while all other markdown bytes stay unchanged.
- [x] User summary heading is updated only when the heading is recognized; arbitrary/manual markdown stays byte-for-byte unchanged.
- [x] A first no-session project receives a minimal dated summary and a date diary marked `no_active_session`.
- [x] Active diary success is `ai_generated`; provider failure is `deterministic_fallback`; confirmed content remains `confirmed` and unchanged.
- [x] Legacy rows without outcome columns remain readable and receive deterministic derived labels.
- [x] Global empty output retries exactly once and a second empty output becomes deterministic fallback.
- [x] Global timeout retries exactly once; auth/quota/unavailable/tool-flow failures do not retry.
- [x] Kanban AI is called for active projects and skipped for no-session projects; telemetry distinguishes skipped-no-activity from disabled.
- [x] Settings shows a separate Kanban AI card, while the project metric strip keeps legacy status and global outcome as separate fields.
- [x] Markdown daily export includes the global outcome and structured backup includes both new outcome columns.
- [x] Malformed provider output cannot write raw tool-flow text or sensitive evidence into summaries.
- [x] Core API readback exposes separate project summary, date diary, global highlight and Kanban outcome counts.
- [x] Additive migration and backup/export retain existing data and new outcome fields.
- [x] Stored v3 default prompts migrate to the newer plain-language prompts without replacing non-default custom prompts.
- [x] Independent desktop-only black-box QA: Workspace displays the synthetic fixture's `AI 已生成` outcome without clipping/overlap; observed API traffic is read-only. (2026-10-18; see `daily-summary-output-stability-qa-report.md`.)
