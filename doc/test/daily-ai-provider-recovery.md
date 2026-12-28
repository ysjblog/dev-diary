# Daily AI provider recovery
## Test Depth Route
Level 4: recurrent AI failures, async subprocess, durable retry; full relevant suites/type/build/security/diff required. No auth mechanism changes. Runtime smoke REQUIRED; independent black-box QA REQUIRED. UI desktop only.
## Bug Pattern Coverage
| Pattern | Case |
|---|---|
| Normalization/priority | Gemini ID allowlist; quota beats auth noise |
| Boundary/malformed | Empty model list; 3h and 7d boundaries; invalid completed_at |
| Contract execution | Dynamic model reaches real fixture argv; default omits --model |
| State/history/order | restart/midnight; live lease; current day priority; confirmed content |
| Security | no shell; cancellation; safe fixed diagnostic excludes secret-like output |
## Runtime Verification Route
Isolated temporary SQLite and fake executable only; actual local Core job/API. No real credentials, real DB writes or external generation. Desktop capture of model dropdown.
## [x] 【整合流程】Automatic Gemini, explicit/default model argv
**範例輸入**：fixture model catalog and changing Gemini versions.
**期待輸出**：dynamic first Gemini ID; no hardcoded version or global config write; no generation on invalid catalog.
## [x] 【錯誤處理】Quota/auth/unknown diagnostics
**範例輸入**：nonzero real fixture subprocess with quota plus auth noise and secret-like text.
**期待輸出**：safe quota error; unknown does not imply login failure; no secret in returned errors.
## [x] 【狀態回歸】Durable bounded provider recovery
**範例輸入**：failed run, fresh scheduler instance, midnight and time advance.
**期待輸出**：global cross-date three-hour backoff, seven-day bound, original date, no historical-success replay.
## [x] 【整合流程】Lease, manual text and current-day priority
**範例輸入**：active lease, confirmed diary, manual highlight and pending yesterday plus due today.
**期待輸出**：no concurrent write; manual content preserved; today first; no rolling summary/Kanban regression.
## [x] 【前端元素】Desktop automatic model option
**範例輸入**：Antigravity model dropdown.
**期待輸出**：Auto (Gemini) selectable and saved in isolated settings.
## [x] 【整合流程】Old Core receives zero Auto mutations
**範例輸入**：v8 Core without provider-recovery capability and new UI selecting Auto.
**期待輸出**：settings gate is closed; no PATCH is dispatched; health/manifest advertise matching capability on new Core.
## [x] 【資料邊界】Global cooldown with multiple dates and runners
**範例輸入**：two pending dates, fresh failure on another date, malformed completion timestamp, two scheduler instances.
**期待輸出**：no automatic claim inside global cooldown or live cross-date lease; malformed timestamp safely blocks rather than replaying.
## ROOT CAUSE DEBUGGING
Symptom: nightly rows report success while all AI generation fell back.
Evidence: installed SQLite telemetry and same-time CLI quota log (read-only inspection).
Root cause: health gate discards failure category; scheduler persists fallback-only success and blocks later retry; background scans probe independently of due generation.
Fix boundary: typed safe CLI error classification, dynamic Gemini policy, durable bounded scheduler recovery and capability gating.
Residual risk: external quota availability and installed rollout are separately verified; no credential change or quota bypass.
## SECURITY REVIEW ROUTE
Protect diaries/manual edits, allowance and credential confidentiality. CLI output -> strict model ID token/constant diagnostic -> argv or local DB. Use shell:false, bounded timeout/buffer, abort plus fenced lease, parameterized SQL. Unknown output is never copied to UI/errors. No auth/session implementation change; no new external endpoint.
## Evidence (2026-10-10)
- Candidate Core: 43 files / 467 tests passed; UI/API: 87 tests passed. Node 22 typecheck and Vite production build passed.
- O3 initial findings consolidated; fresh independent closer APPROVE. Independent black-box QA PASS: see daily-ai-provider-recovery-qa-report.md.
- Actual isolated Core API plus fake CLI verified quota classification, restart cooldown, original-date recovery, manual content preservation and Gemini argv. Fixture origin explicitly allows only the desktop test origin in addition to existing trusted origins.
- Desktop 1440x1000: switched Default -> Auto (Gemini), observed success toast, API readback persisted Auto (Gemini). Capture: .codex/screenshots/daily-ai-gemini-auto-desktop.png.
- Real provider constant-only AGYHEALTHOK probe with Auto (Gemini) passed. No diary/private data sent by this probe; not installed schedule proof.
- macOS package completed and release verification passed (valid ad-hoc/manual-approval DMG; not notarized).
- Security: fixed diagnostics, anchored model ID validation, shell:false, bounded subprocess, abort/lease checks and parameterized SQL reviewed. No credentials changed.
- Lint SKIPPED: no lint script in package. Typecheck, tests and diff checks used.
- Installed runtime/settings remain unchanged. Separate installation approval and installed verification are still required. Old success rows are not automatically reclassified or replayed.

## VERIFICATION REPORT
Revision: candidate sha256:22c824dea036b122db8153a89d8ea496a7cc71f36f16ac151721e61f42b42973 (source hashes in daily-ai-provider-recovery-evidence.json)
Target: local candidate Core/UI and verified manual-approval DMG; installed app unchanged
TestDepth: PASS (Level 4)
Build: PASS
Types: PASS
Lint: SKIPPED (no lint script)
Security: PASS
Smoke: PASS (isolated workflow and real constant-only Gemini health probe)
BlackBoxQA: PASS
Diff: REVIEWED
Overall: READY for installation approval; installed recovery NOT READY until authorized rollout and verification

## Authorized installed rollout (2026-10-10, Asia/Taipei)
User explicitly approved installation and Auto (Gemini) settings. Stopped existing foreground/background processes, backed up App and SQLite with SQLite backup API, installed the verified DMG, and reopened App. Cross-volume rename initially failed without changing the App; same-volume rename retained the old bundle, then installation succeeded.
- Installed five changed Core source hashes match the candidate; deep strict code signature verification passed.
- Fresh installed API advertises scheduler.daily.provider-recovery-v1. PATCH then GET confirms Antigravity CLI as default and Auto (Gemini) persisted.
- Fresh foreground and LaunchAgent background processes use installed bundled Node/Core. Existing enabled daily schedule remains 23:40 local.
- Installed Auto Gemini constant-only AGYHEALTHOK probe passed; SQLite quick_check returned ok.
- Backup retained under app-data backups/gemini-recovery-20261010-223323; original bundle also retained at /Applications/DevDiary.pre-gemini-recovery-20261010.app.
- No historical diary replay or full real-data generation was triggered. Tonight's complete scheduled generation is not yet observed.

VERIFICATION REPORT
Revision: 7505431 (installed executable source)
Target: installed App, live settings and existing LaunchAgent
TestDepth: PASS (candidate evidence plus installed rollout checks)
Build: PASS (verified DMG)
Types: PASS (unchanged source)
Lint: SKIPPED (no configured script)
Security: PASS (backup, bounded settings patch, signatures, safe health probe)
Smoke: PASS (installed Gemini health and service readback)
BlackBoxQA: PASS (candidate workflow; installed checks performed by Owner)
Diff: REVIEWED
Overall: READY (installed; full nightly generation remains unobserved)
