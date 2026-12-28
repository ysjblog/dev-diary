---
openspec_level: o2
template_version: owner-workflow/v1
change: claude-desktop-auto-relaunch
reasons: material_external_dependency, breadth_full_stack
---
# Implementation Tasks: Relaunch Claude Desktop after a resume round finishes

## 中文摘要
先審查規格並由使用者核准，再寫會失敗的測試、實作、驗證。測試全部使用假的 Desktop，不會碰到真正的 App；真實重開一次需另外取得同意。

## Requirement Traceability
- Claude Desktop relaunch after a resume round: tasks 1.1–4.3.

## 1. Contract
- [x] 1.1 Validate, run one focused independent review, apply one consolidated fix.
- [x] 1.2 Obtain the user's approval of this specification.

## 2. Tests first
- [x] 2.1 Run tracking: PID stored, refused send removed, missing PID or start time, busy database, PID reuse, and no send when the run row cannot be stored.
- [x] 2.2 Relaunch state machine with an injected fake Desktop and clock: every scenario in the Delta Spec, including a runner restart in `quitting` and `opening`, a failed resume tick, resumes paused during a relaunch, a crash around `open`, and a quick switch off and on.
- [x] 2.3 Pure parsing: session status files and process lists, including malformed and unknown values.
- [x] 2.4 API contract, creation of both tables on an existing version 11 database, the background runner's required-table check, and UI text mapping.

## 3. Implementation
- [x] 3.1 Schema, dispatcher PID and run rows.
- [x] 3.2 NEW `core/src/services/claudeDesktopRelaunch.ts` and runner wiring.
- [x] 3.3 API field and panel switch, status line and updated tip.

## 4. Verification and closeout
- [x] 4.1 Core and UI suites, build, diff and privacy checks.
- [x] 4.2 Read-only runtime check of the real detectors, and a rendered check of the panel on desktop and narrow widths.
- [ ] 4.3 Update MASTER and commit. Installation and one real relaunch each need the user's consent.

## Verification
- `npm --prefix core test`
- `npm test`
- `npm run build`
- `openspec validate claude-desktop-auto-relaunch --strict --no-interactive`

## Open Questions
None.
