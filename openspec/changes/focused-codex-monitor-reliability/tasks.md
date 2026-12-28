# Implementation Tasks: Focused Codex monitor reliability

## 中文摘要

先確認設計，再實作、獨立測試及驗證安裝版。

## Requirement Traceability

- Per-target background monitoring is honestly reported: tasks 1.2 and 2.1–2.3.
- Ordinary background availability is restored safely: tasks 1.2 and 2.1–2.3.

## Verification

Run the level 4 test plan, isolated runtime and independent UI QA against the exact candidate, followed by installed readback.

## Open Questions

Resolve watchdog and safe handover design before independent contract review.

## 1. Contract and verification
- [x] 1.1 Validate the focused contract and obtain required independent review before implementing it.
- [x] 1.2 Define Level 4 test cases for target binding, service recovery, safe drain, and no replay.

## 2. Implement and verify
- [x] 2.1 Implement truthful target observations and service recovery without modifying unrelated services.
- [ ] 2.2 Run automated tests, owner runtime smoke, independent UI and safety verification against the candidate.
- [ ] 2.3 Build and install only after required gates pass; verify the installed service and current registrations.

## 3. Follow-up
- [ ] 3.1 Separately implement and verify registration after quota exhaustion without replaying stale evidence.

- [ ] 3.2 Later: design and test reconciliation-only recovery when a worker dies during an ambiguous dispatch; retain the no-replay quarantine until independently verified.
