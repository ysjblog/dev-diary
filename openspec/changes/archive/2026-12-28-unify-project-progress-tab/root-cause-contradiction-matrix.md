# Root-Cause Contradiction Matrix

The final closer rejected revision r2 (receipt 774108bb3687619999a6e617053fc7dcb9fc94711f887820c829fb84080d5b0b).

Common root cause: the design accepted known limits that the normative rules forbid (F2, F4, F6), and some rules were written without checking every existing reader or runner (F1, F7 to F10).

| Final finding | Contradiction | Resolution in r3 |
|---|---|---|
| F1 | Contract version 9, but the desktop shell accepts only 8 | `lib.rs` in the Design list, proposal and Rust test |
| F2 | Unknown edits block `done`, but shell edits were an accepted miss | Unrecognised commands count as possible changes at their end time |
| F3 | Latest pass hid an earlier full failure | Each failed command needs a later pass of the same command |
| F4 | "No tools" was claimed, not enforced | Tool-free check per provider; Codex and Antigravity not eligible; probe results in Design |
| F5 | Recovery both read turns and changed nothing | Recovery acts like a scan and never groups, merges or rewrites |
| F6 | A 30-day query removed older evidence | Only commits inside the successful query window can expire; rows move on consolidation |
| F7 | Fixed Ollama limit exceeded its context | Limit derived from the agent's context settings; cut-off replies rejected |
| F8 | Only grouping prompts were bounded | Conversation limits for summary, diary and highlight prompts |
| F9 | Transaction rule contradicted the unchanged token scan | Rule limited to progress reading, evidence and grouping |
| F10 | Lifecycle Requirement used sessions only | Requirement modified; completeness calculated after reading |
| F11 | New turns after a user action had no destination | New provisional item; merged unfinished work is flagged |
| F12 | Two forks could store one record twice | Unique `origin_key`; the turn moves when the original is tracked |
| F13 | Antigravity notice existed only in Design | Notice rule added to the spec |
| F14 | Contract matrix was stale | Rebuilt as r3 after the final text |

## Bounded recheck of r3

13 of 14 findings were resolved. Resolutions in r4:

| Finding | Resolution |
|---|---|
| F5-residual | The unchanged recovery Requirement also forbade Kanban changes; it is now modified to match F5 |
| N1 | The masking Requirement now allows the test-command hash and the passed-test count |
| R4-1 | r5: masking could make different test commands look equal; the hash now uses the root-relative command and directory, and is absent when masking would change them |
| N2 | Lease eligibility uses stored data; completeness is recalculated after reading |
| N3 | A certain commit link wins over an uncertain duplicate during consolidation |

## Review outcome

- r5 was approved by a fresh bounded recheck (R4-1 only). Every earlier finding was resolved in the r3 or r4 recheck.
- `review-state.json` points to the approved r5 matrix, kept as `approved-contract-matrix-r5.json`. After approval only `tasks.md` changed: task 1.3 was ticked and two stricter tests were added to 2.5. `contract-matrix.json` is r6 for that reason.
- The review router does not return `complete`. It returns `initial_review_receipt_required`, because it accepts only receipts made for the current matrix, while the first review covered r1 and the closer covered r2. The receipts were not rewritten to pass it.

## User change after the review: Codex first

On 2026-12-13 the user asked to keep Codex as the preferred provider and to stop it from changing files. r7 adds the Requirement "Codex runs in operating-system isolation" and replaces "tool-free" with "contained" in the consent Requirement. `approved-contract-matrix-r5.json` does not cover this change; it needs its own review.

Review of r7: REJECT with one blocking finding. B1: the runtime check did not cover login renewal, so a Codex update could sign the user out. r8 makes a fake-login renewal check mandatory before the real login is used, and adopts the reviewer's advice on narrower rules. The same reviewer approved r8 for B1 and for consistency on 2026-12-13, with no new findings. The probed rules are kept in `codex-isolation-prototype.sb`.
