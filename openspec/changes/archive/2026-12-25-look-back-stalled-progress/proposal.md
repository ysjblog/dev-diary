---
openspec_level: o3
template_version: owner-workflow/v1
change: look-back-stalled-progress
reasons: credentials_secrets
---
# Change Proposal: look-back-stalled-progress

## 中文摘要

卡片停住，多半是因為後來的結果寫在別的對話裡，沒有人回頭更新。本變更讓 DevDiary 每天在日記寫完後，拿停住的卡片去對照之後的對話。必須做的事都有原文為證，才顯示為完成；剩下的全是可做可不做或附註時，再檢查一次確認後也算完成；其他維持原狀。使用者不需要做任何操作。

## Why

- A card's leftover text is written once, from its own turns. A later conversation that records the result never updates it.
- In a trial on 60 stopped cards (30 used for tuning, 30 drawn at random and unseen), the design below closed 21. Each closure was compared by hand with the stored conversations and no false closure was found. The first version closed 7 of the 30 tuning cards; this design closes 13.
- Limits of that evidence: the second check was tuned with one wrong closure from the unseen group as its example, and one person judged the results. The hard-fact rule can keep a few of the 21 out of the finished lane; the replay will give the number. Six of the 21 had no required leftover; checked twice on their own text only, 3 to 5 of the 6 passed, so about 18 to 20 closures are expected. That check rejected the known wrong closure both times.

## Outcome, Authority, and Data Boundary

- Outcome: the board states real progress without any user action.
- Actor: the daily background run. A run started from the app's button does not start it.
- Protected data: masked conversation text. It goes only to the provider the user already consented to, under the existing consent and containment rules.

## What Changes

- A daily step compares stopped cards with later conversations, after the daily run has ended.
- A finished conclusion needs a verbatim quote for every required leftover, or no required leftover at all. In both cases it passes a second check.
- The board shows the conclusion with its date and quote.

## Scope

Evidence search, judgement, second check, stored result, board display and daily limits.

## Non-Goals

- Asking the user to confirm cards.
- Writing `user_status` or `auto_status`.
- Reading files outside stored turns, such as generated reports.
- Checking finished cards again.

## Human Gates

- Actions requiring explicit human authority: approval of this spec, merge, installation, push.

## Capabilities

### New Capabilities

- `look-back-stalled-progress`: daily comparison of stopped cards with later conversations.

## Impact

- Core: one new service, two new tables, the daily scheduler, the progress snapshot. UI: `src/api/projectBrief.js` and the card.
- Usage: at most 12 provider calls and 20 cards a day. The trial used about 580,000 tokens for judging 60 cards.

## Risks

- A wrong closure hides unfinished work. Mitigation: verbatim quotes, code-decided conclusions, a second check, hard facts that still block, and the quote shown on the card.
- Provider quota is shared with the user's own work. Mitigation: the run comes after the diaries, has a daily limit, and stops at the first failed call.

## Completion Evidence

Fresh Core and UI tests, a security review, a replay of the 60 trial cards through the product code on a database copy, and a black-box check of the board.

## Open Questions

None.
