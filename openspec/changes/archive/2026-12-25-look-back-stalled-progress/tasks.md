---
openspec_level: o3
template_version: owner-workflow/v1
change: look-back-stalled-progress
reasons: credentials_secrets
---
# Implementation Tasks: look-back-stalled-progress

## 中文摘要

先寫測試再寫程式。完成後用同一批 60 張卡片重跑一次，逐張核對，才算完成。合併與安裝另外等使用者同意。

## 1. Gates

- [x] 1.1 Independent spec review passes and the user approves the spec.

## 2. Storage and selection

- [x] 2.1 Tests, then schema 14 (13 went to the token correction on `main`) with `progress_look_backs` and `progress_look_back_runs`, upgrade, rollback on a copy, and the existing tests that assert version 13. (Look-back is fail-safe)
- [x] 2.2 Tests, then card selection, order, daily limits and "nothing new" rule, changed text, ignored projects, merged items and turns that do not fit. (Stopped cards are looked back on daily)

## 3. Judgement

- [x] 3.1 Tests, then the find prompt, excerpts, masking and size limits, with a planted secret and a planted instruction. (Look-back follows the consent and masking rules)
- [x] 3.2 Tests, then sentence numbering, answer validation, quote and date checks, accepted parts carried over days, `nothing_required`, and the conclusion. (Every leftover is answered with evidence)
- [x] 3.3 Tests, then the second check, including timeout and missing answer. (A second check can only block a conclusion)
- [x] 3.4 Tests, then storing: revision drift, consent withdrawn and given again, date already claimed, failed second check stays eligible, busy database, stop at the first failed call, including a Claude Code quota failure. (Look-back is fail-safe)

## 4. Integration

- [x] 4.1 Tests, then the daily scheduler step after a successful run has ended, not in recovery or manual runs; a look-back error leaves the daily result unchanged.
- [x] 4.2 Tests, then the snapshot field and board placement, hard facts with known and unknown times, cards that stand for several items, and card wording. (Board shows the look-back conclusion)

## Verification

- [x] 5.1 Replay the 60 trial cards through the product code on a database copy, `sonnet` in every step. Compare every closure by hand with the conversations: no false closure is allowed, and at least 12 cards are shown as finished (16 until the user accepted 12 on 2026-12-24). Delete the copy afterwards.
  - Result 2026-12-24: accepted by the user. 15 of 60 cards closed, 0 false closures, 12 are shown as finished (the original threshold was 16). Three closed cards stay unfinished because of a failed test or unticked OpenSpec tasks. Three of the 60 already carry a user decision and are never selected. No prompt, rule or threshold was changed to reach the number; the copy is deleted.
- [x] 5.2 `npm test` in the root and in `core`, `tsc`, build, strict OpenSpec validation.
- [x] 5.3 Security review and black-box check of the board.
- [x] 5.4 Update `docs/specs/MASTER.md`; commit on the feature branch. Merge and installation wait for the user.

## Requirement Traceability

| Requirement | Tasks |
|---|---|
| Stopped cards are looked back on daily | 2.2, 4.1 |
| Look-back follows the consent and masking rules | 3.1, 3.4 |
| Every leftover is answered with evidence | 3.2, 5.1 |
| A second check can only block a conclusion | 3.3, 5.1 |
| Board shows the look-back conclusion | 4.2, 5.3 |
| Look-back is fail-safe | 2.1, 3.4 |

## Open Questions

None.
