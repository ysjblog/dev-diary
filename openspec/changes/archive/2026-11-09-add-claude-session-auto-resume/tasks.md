- [x] 1. Quota evidence parser + tail-state reader (`core/src/services/claudeQuotaEvidence.ts`)
- [x] 2. Repository, CLI dispatcher, engine (`core/src/services/claudeSessionResume.ts`)
- [x] 3. Schema tables, API routes, background runner tick
- [x] 4. Settings panel (`src/components/ClaudeResumePanel.jsx`, `src/api/claudeResume.js`)
- [x] 5. Tests: `core/test/claudeSessionResume.test.ts`, `claudeSessionResumeApi.test.ts`
- [x] 6. Independent spec review (O3) — round 1 REJECTED (outcome-check anchored to stall time; probe not isolated; spec/impl drift on login auto re-watch); all three fixed, round 2 pending
- [x] 6b. Independent spec review (O3) round 2 REJECTED (blocker: state could change during the ≤75s login/probe wait; fixed with a pre-send re-check + regression tests). Round 3 APPROVE_WITH_CONDITIONS: refused dispatch no longer burns the stall event, spec states unrecognized quota wording is not auto-retried, log is 0600 and capped at 1MB, login-wait race test added.
- [x] 7. Real-world dispatch with the logged-in CLI (2026-11-09): created a disposable real session (`claude -p`), appended a wrap-up stall 6h in the past, ran the real engine with the real dispatcher + login probe + quota probe. Result: probe `available`, one send, state `resumed/sent`; the same `<id>.jsonl` gained a `繼續` user line and the model's reply, no second session file; dispatch log had the reply. Still unobserved: the exhausted-quota output format (falls back to old behaviour if it differs).

## 8. 最終放行審計與流程豁免記錄（2026-11-09）
- 最終審計（advisor，O3）對 `b540188` 判 REJECT：Claude tick 會阻塞背景迴圈（拖慢 Codex tick 與心跳）。已修（`createBackgroundSingleFlight`，Claude 檢查改獨立執行並有測試），對 `c0a34b7` 複審判 APPROVE_WITH_CONDITIONS。
- 豁免事項（如實記錄，未補造任何 receipt）：本 change 沒有 `review-state.json` / receipt 檔；替代證據是本 session 三輪 advisor O3 審查（見第 6b 項）加上 `c0a34b7` 最終審計。另外實作 commit 早於 spec commit，屬歷史事實無法回溯。此豁免需使用者明確確認。
- 後續待辦：關機時 `finally` 不會等 Claude 檢查跑完（只會安全失敗成 needs_review）；merge 後需用安裝版驗證心跳照常前進。
