# Technical Design: Resume after quota exhaustion is registered

## 中文摘要
只對可證明仍有效的額度事件安排續跑；歷史或交付結果不明時停止，避免重送。

## Context
`codexDesktopSessionLookup.ts` records EOF; `codexDesktopResumeEngine.ts` scans after it. `codexDesktopResumeRepository.ts` deletes the target and its consumed checkpoint when unregistered. Local session event types show that previous quota failures can be followed by `task_started`.

## Goals / Non-Goals
Support registration after exhaustion while retaining strict identity, reset timing, serialization and no replay. Never manufacture proof for unknown history.

## Runtime Path and Data Flow
Registration proposes only the latest strict quota failure from a stable unique session. Subsequent `event_msg/task_started`, user message, any other completion, malformed JSON, incomplete trailing line, or unrecognized potentially substantive activity makes it ineligible; known bookkeeping events may be ignored only when explicitly tested. Bind it to the exact file, prefix, event and UUID. Revalidate pending status immediately before claim. Existing post-registration evidence remains supported.

## Decisions
A target-independent consumed ledger is necessary because deleting a target currently deletes its checkpoint. The migration must first fence dispatch, prove every old worker exited, and establish a stable inventory of session file identity, byte checkpoints and SHA-256 digests of every prefix through the captured checkpoint before setting a durable activation marker. The boundary is per file, not a global simultaneous time: complete lines at or before its captured EOF are historical; lines appended after that EOF may be eligible only if old workers remain fenced until activation and all other checks pass. A file whose relationship to the completed inventory cannot be proved is unknown and never automatically eligible; a source first appearing during inventory may qualify under the explicit new-session rules while the fence is continuously held. Before eligibility the exact identity and captured-prefix digest MUST be revalidated against a stable read; a same-inode rewrite, truncation, replacement or digest mismatch is unknown and cannot dispatch. An event between a captured EOF and the final marker is not claimed to occur after the marker; it is eligible only because no old DevDiary worker can dispatch while the fence is held. A NEW inventory walker, distinct from the existing UUID lookup, scans the configured canonical roots with no symlinks, a maximum of 100,000 files, 12 directory levels, 1 GiB per file, and a 30-second budget; incomplete, unstable, inaccessible or oversized inventory leaves the new feature unavailable and does not modify existing monitoring. A NEW session or sequential segment may be evaluated only when its unique canonical metadata timestamp is later than the durable activation time, not in the future, and later than every inventoried segment of the same UUID; all inventoried segments must have valid timestamps and the same root and active/archive store, and each predecessor identity and saved prefix MUST be reverified at registration and immediately before dispatch. Record inventory UUID digests, segment start times, and the inventory-start time as activation time; malformed metadata, overlapping segment times, a backwards clock or ambiguous origin remain unknown. A copied or edited external session with a forged later timestamp and undetected clock jumps remain deferred cross-application risks. No wall-clock timestamp alone proves that an event was appended after activation. Upgrade may leave the feature unavailable if the inventory cannot be completed safely.

Every new worker claim, including ordinary post-registration claims, writes a ledger keyed by target UUID and source/event identity in the same transaction as the existing lease; the ledger has no cascading target foreign key and survives unregister. Existing target checkpoints are preserved. Legacy data cannot establish prior dispatch for an event preceding the activation inventory; never automatically replay it.

This proves only at-most-once processing by this application. The present Codex CLI does not expose externally queued messages, and session file append cannot be locked with the SQLite transaction. A manual queued message can therefore remain invisible, and an activity append after the final check can race with dispatch. The Settings > Automation quota-resume section must display beside registration: "僅避免 DevDiary 自己重送；在 Codex 手動排入的訊息可能無法偵測。" It must also display "最後檢查後若任務又有活動，仍可能重複送出。" The UI must not claim all external queue activity was ruled out. A final stable read after claiming and immediately before dispatch reduces the race; changed, truncated, incomplete or ambiguous activity consumes the claim and requires attention without sending. These two residual cross-application races are deferred for later integration work.

## Contract Inventory
Existing: UUID, file identity and prefix, quota parser, reset buffer, global lease and target checkpoint. NEW: durable inventory checkpoints, activation marker and consumed-event identity, transactionally bound to the claim.

## Execution Order and Failure Recovery
Fence dispatch and drain old workers before establishing the activation inventory. Prove source and unresolved status; compare the per-file checkpoint; atomically compare ledger and claim lease and consume before Codex invocation; reread the exact source after claim, require unchanged valid evidence, then use the existing fixed queue/receipt flow. A changed or ambiguous source after claim requires attention without sending. Crashes and unclear outcomes remain consumed and quarantined.

## Security and Privacy
Do not persist raw transcripts. Validate session content as untrusted input; never derive argv from it. Bound reads and fail closed on incomplete, duplicate, rotated or rewritten evidence.

## Migration and Rollback
Retain existing registrations, leases and checkpoints. Schema changes must be additive and transactional. A downgrade is not safe to assume after a new event is claimed; preserve backup and prove compatibility first.

## Risks / Trade-offs
Conservative detection may require manual attention even for a real interruption. Existing post-registration monitoring remains independent.

## Open Questions
Bookkeeping allowlist is limited to explicitly parsed complete thread_settings_applied and item_completed events that carry no user or turn-start semantics; every other unfamiliar post-error record fails closed. The exact item_completed variants need fixture evidence before acceptance.
