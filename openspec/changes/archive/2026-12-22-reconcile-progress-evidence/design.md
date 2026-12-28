---
openspec_level: o2
template_version: owner-workflow/v1
change: reconcile-progress-evidence
reasons: material_decision, durable_shared_contract
---
# Technical Design: reconcile-progress-evidence

## 中文摘要
使用現有本機證據與交易，保留待確認數量及手動決定。
## Context
Preview examples include split continuations and ambiguous edits. Existing progressGrouping.ts can hide an occupied change on null target.
## Goals / Non-Goals
Preserve evidence. No automatic matching by title, external writes or direct database upgrades.
## Runtime Path and Data Flow
A new session continues an active change. Inside refreshProjectProgress recheck the same-project owner and revisions before assigning provisional turns. Resolve merged placeholder chains with a visited set. Only use provider targets included in the batch context. Empty untouched placeholder behaviour stays compatible. Keep existing task links and latest-by-start rule.
## Decisions
Add a local boolean (NEW completion_reported) to progressSnapshot.ts for overviewGroups in src/api/progress.js. Use only a current, finished, quoted turn with no contradictions. Missing flag defaults false. No client changes to stored status. Manual merge in progressActions.ts unions claims, copies summary only for strictly newer source and recalculates status. Use exact turn ids when checking claims. Protect against unverified not-started or remaining work. Literal inspections in turnExtraction.mjs use a full-command allowlist with no shell expansion, redirects, compound commands or extra switches.
## Contract Inventory
F1: Before split or merge validate claims against original work turn membership, exact reply substring and kind, deduplicate by (turn_id, kind, quote), discard orphans and partition by new ownership. A split removing the newest turn clears stale summary text on the original. F2: StatusTurn.id and StatusFacts.claims[].turn_id are numeric in persisted data. progressSnapshot, recalculateStoredProgress and refreshProgressEvidence pass t.id via spread. Sort by started_at then id, require exact latest id with nonempty quote. Reject malformed claims for reporting. An unbound remaining claim never silently promotes done.
progress_items.id, project_id, revision, merged_into_id, claims_json and progress_item_turns stay local. progressStatus.ts feeds refresh, actions and snapshots. The board, project counts and diary retain status semantics.
## Execution Order and Failure Recovery
Validate before writes in the existing immediate transaction. Abort stale or conflicting batches with batch_conflict. Empty input is a no-op. Existing consent, timeout, rollback and retry gates remain. No hidden work is repaired without explicit review.
## Security and Privacy
Treat quoted text as data only. Bound SQL parameters and project scope. No new text sent or retained.
## Migration and Rollback
No schema migration. Revert code to remove presentation and stop new routing. Accepted merges persist, split manually if needed.
## Risks / Trade-offs
False negatives remain preferable to false completion. Unknown historical edits stay unknown.
## Alternatives
A single session or similar title may span tasks. Offer manual comparison only.

## Open Questions

None.
