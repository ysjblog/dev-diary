# Daily summary continuity
## ROOT CAUSE DEBUGGING
Symptom: stored daily highlight invisible; stale model overwrite risk; late-day scheduling gap.
Evidence: Oct 11 run 23 summaries/1 diary/1 highlight provider-success; dashboard returned zero for section headings. General settings and agent controls resend stale fields. Manual completion only reloads scheduler status. Automatic recovery only considers existing marked failure rows.
Fix boundary: parser, narrow settings patches, manual read refresh, missing-yesterday atomic recovery.
Residual risk: no audit trail identifies who changed model; explicit selection remains allowed. Legacy success rows are not replayed.
## Test Depth Route
Level 4 (repeated stateful workflow and generated Markdown). Full Core/UI, type/build/security/diff, desktop runtime and independent black-box required. Lint skipped if no script. No auth/provider mechanism changes.
## Bug Pattern Coverage
| Pattern | Coverage |
|---|---|
| Normalization | headings, bold, lists, whitespace, inline labels |
| Boundary/malformed | empty/unknown section/fenced code, yesterday/no activity |
| Priority | today before backlog, global cooldown/live lease |
| State/history | concurrent missing claims; manual content; stale model patch |
| Execution | dashboard API visible data, runtime PATCH readback, UI refresh |
| Security | text rendering, parameterized DB, no real secrets in fixtures |
## Runtime Verification Route
REQUIRED Owner smoke and independent black-box QA; isolated fixture Core/UI only. No real AI/data writes. Desktop 1440x1000. Installed read-only comparison permitted.
## [x] 【function 邏輯】Markdown variants expose stored content
**範例輸入**：inline/bold/sectioned summaries, unknown headings, code fences, empty.
**期待輸出**：up to three distinct types with joined text; unknown/code excluded, no DB change.
## [x] 【狀態回歸】Unrelated writes preserve model
**範例輸入**：Auto Gemini saved then stale general form, another field/agent patch.
**期待輸出**：model remains Auto; explicit model default change works; supplied invalid fields rejected.
## [x] 【狀態回歸】Missing yesterday recovery
**範例輸入**：hourly tick after midnight, yesterday activity/no row; race/cooldown/lease/no activity/success rows.
**期待輸出**：one original-date run, no current summary/Kanban changes; protected cases skipped.
## [x] 【整合流程】Manual completion refresh
**範例輸入**：manual scheduler settles success or partial failure.
**期待輸出**：dashboard/sidebar/selected project reload; refresh errors do not mislabel generation failure.

## Security Review Route
Protected assets: manual diary text and model preferences. Inputs: AI Markdown and local settings PATCH. Sinks: text-only React nodes and parameterized SQLite. Validate supplied optional fields; preserve omissions. Missing-date claims must check global guards inside transaction. No changes to authentication, secrets, provider execution or external endpoints. Initial regressions: 6 failed / 2 passed, demonstrating heading parsing, optional preferences and missing-day failures.

## Owner Evidence (2026-10-11)
- Initial regressions: Core 6 failed / 2 passed; UI stale-form case failed. After implementation: Core 44 files / 478 tests passed; UI/API 88 passed; typecheck and Vite production build passed.
- Existing same-day scheduler tests now explicitly seed a completed yesterday; otherwise their seeded historical activity is correctly eligible for the new recovery behavior. Dedicated tests cover genuinely missing yesterday, race, no activity, leases, cooldown and manual content.
- Actual isolated API verified 3 stored headings, partial reasoning patch preserves Auto (Gemini), missing-date recovery yields zero rolling-summary changes.
- Owner desktop 1440x1000: general Save preserves Auto; Run now changed summary marker 1 -> 2 without reload. Screenshot and hashes in daily-summary-continuity-evidence.json. Browser console had no errors.
- Real installed DB was opened read-only; its 520-character Oct 11 highlight was parsed in an in-memory candidate DB into 3 sections. Zero production writes and zero provider calls.
- DMG built and ad-hoc manual-approval signature verification passed; packaged Core files match candidate hashes. Not installed or notarized.
- Security/diff reviewed: React text nodes, bounded recognized labels, code-fence exclusion, parameterized queries, atomic absence/cooldown/lease checks, validation of provided preferences. No auth or credential changes.
- Lint skipped: no configured lint script. Independent API/UI QA passed; see daily-summary-continuity-qa-report.md.

## VERIFICATION REPORT
Revision: candidate sha256:c18660008a973ac130a0ce5dd645b85c4ba7b62f27371317133e3a25e5a70b1f
Target: candidate Core/UI, isolated fixture and verified DMG
TestDepth: PASS (Level 4)
Build: PASS
Types: PASS
Lint: SKIPPED (no configured lint script)
Security: PASS
Smoke: PASS
BlackBoxQA: PASS (independent API/UI plus synthetic partial-failure refresh)
Diff: REVIEWED
Overall: READY for installation approval; installed App unchanged
