# Consolidated Contradiction Matrix

## Root-cause rollover R6

| Claim | Baseline/runtime evidence | Contradiction | Resolution | Verification |
|---|---|---|---|---|
| Older-date recovery is date-scoped only | `openspec/specs/dev-diary-macos-app/spec.md` requires past-date recovery to preserve rolling summaries/Kanban; `core/src/services/dailyScheduler.ts` skips Kanban when `recovery` is true; `core/test/providerRecovery.test.ts` asserts cards are unchanged | Design said “Run the existing Kanban/global stages where allowed”, leaving an implementer-visible path to write Kanban | Design now says recovery MUST skip every project-summary and Kanban stage; only date diary, global highlight, telemetry, semantics marker and scheduler finalization are allowed | Add recovery test asserting the complete Kanban snapshot is unchanged and verify the exact design string |

This is a rollout/spec contradiction only. No product code was changed by the
final closer or by this rollover; implementation remains blocked until the
bounded fresh check passes.
