---
openspec_level: o3
template_version: owner-workflow/v1
change: improve-daily-summary-no-session
reasons: production_contract
---
# Implementation Tasks: improve-daily-summary-no-session

## 中文摘要

先建立測試與規格證據，再修改 Core、SQLite read model、API telemetry 與
Settings UI；所有核取方塊只在對應證據通過後勾選。

## Requirement Traceability

- `Date-scoped diary and AI draft recovery`: every project/date gets a row;
  no-session text is deterministic; confirmed content remains protected;
  active-session prompt output is plain language.
- `Scheduler and runtime lifecycle are fail-safe`: the target-date snapshot,
  lease, recovery, final transaction, and separate three-output telemetry stay
  intact.

## Execution Tasks

- [ ] 1.1 Create/update `doc/test/improve-daily-summary-no-session.md` with the
  Level 4 route, bug-pattern matrix, safe runtime setup, and acceptance cases
  before executable edits.
- [ ] 1.2 Add failing Core tests for empty target-date projects, confirmed
  diary protection, active-session prompt wording, retry/idempotency, and an
  past-date recovery Kanban preservation, and an old SQLite database without
  `summary_date`.
- [ ] 1.3 Add the additive `project_summaries.summary_date` schema patch and
  expose it through the project detail snapshot without changing summary body
  precedence.
- [ ] 1.4 Change scheduler ordering so activity is decided before provider
  invocation; date-only project summaries and deterministic no-active-session
  diaries are persisted for every present project.
- [ ] 1.5 Update default prompt safety/style constraints and deterministic
  fallbacks to use plain Traditional Chinese and the four requested facts.
- [ ] 1.6 Extend durable scheduler status telemetry and Settings UI to show
  project-summary, date-diary, and global-highlight outcomes independently,
  including no-session and fallback counts.
- [ ] 1.7 Update exports/types/API tests so the new summary date and telemetry
  fields are backward-compatible and downstream consumers actually render/use
  them.
- [ ] 1.8 Run the full Core and UI suites; fix only proven causes and stop after
  two failed fixes in one failure family.
- [ ] 1.9 Run Owner local smoke against a safe runtime/database fixture,
  including manual Run now and a no-session project; capture exact visible
  result and database readback without touching the installed production DB.
- [ ] 1.10 Delegate one fresh read-only no-fork black-box QA pass after Owner
  smoke succeeds; consume findings, apply one consolidated fix, and rerun smoke
  plus the affected tests.
- [ ] 1.11 Run the O3 final closer, verification loop, diff review, and record
  remaining rollout or installed-App limitations.

## Verification

- `openspec validate improve-daily-summary-no-session --strict --no-interactive`
- `python3 ~/.codex/skills/openspec/scripts/spec_author_preflight.py --project-root . --change improve-daily-summary-no-session --write-receipt`
- App-bundled Node Vitest command for the full Core suite.
- `npm test` for the UI/API suite.
- Repository typecheck/build/lint/security commands recorded in `doc/test/`.
- Safe localhost scheduler API smoke and read-only SQLite fixture checks.

The checkboxes above are updated only after the corresponding command or
review receipt passes; a fixture or test-only result does not prove the
installed App or live LaunchAgent behavior.

## Open Questions

None. The no-session interpretation is resolved: preserve the prior project
summary body, advance its visible summary date, and write a plain date diary
message unless a confirmed diary is already present.
