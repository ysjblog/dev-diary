# QA Black-Box Report

## Current closeout classification — 2026-10-18

- **Package QA: PASS for the exact local DMG only.** Current candidate SHA-256: `803815f14be56a9bf13b989ea8bdc55f979915217a035ca7304cd717f7b83754`.
- **Overall release: NOT READY.** The release review matrix pins baseline spec SHA-256 `0fbddbb44ba96b4170258fc4d2a27865770e83bc2c58fc7b7e3d225a707da556`, while the current baseline is `443c53564216a63752249fe12f16b3edb1908f7a5c3eaf05317ee7b0377eba47`. The route reports `contract_matrix_required`; the existing final receipt is valid only for its recorded matrix.
- **UI completion: BLOCKED.** Playwright UI checks passed and the screenshot is preserved at `.codex/screenshots/daily-summary-ui-qa-clean-20261018.png`, but no host-issued UI capture receipt is available for the current revision.
- This report does not establish installation, real provider login, LaunchAgent behavior, publication, push, or remote asset readback. User authorization currently covers local commit/merge only; those external or installation actions were not performed.
- Do not treat the package-level `PASS` below as approval to install or publish the release.

## Historical package QA run

- Environment: macOS local host; exact candidate DMG mounted read-only.
- Historical candidate DMG SHA-256: `8b3e955b52186c6049b596642424f47c3919232c0dc3dcc4af0c8a6a9cc8c437`.
- Timestamp: 2026-10-18 (Asia/Taipei).
- Target URL / public entry: Isolated loopback Core only; `GET http://127.0.0.1:60336/api/health`.
- Test depth: Required independent package black-box QA.
- Owner / QA Worker identity: `/root` / `/root/release_pkg_qa`.
- Independence method: Fresh isolated runtime and read-only inspection of exact mounted candidate; no Owner smoke output or product diff used.
- Bounded lens used: Candidate digest, DMG integrity, app version/signature, packaged Core dependencies and isolated health contract.
- Result: PASS

## Scenarios
- [PASS] `shasum -a 256` matched expected candidate digest; `hdiutil verify` reported checksum VALID and verified image CRCs.
- [PASS] `Info.plist` reports `CFBundleShortVersionString=0.1.5` and `CFBundleVersion=0.1.5`.
- [PASS] `codesign --verify --deep --strict --verbose=2` accepted the app; signature metadata reports `Signature=adhoc` and sealed resources. All 8 enumerated Mach-O files passed individual `codesign --verify --strict` checks.
- [PASS] Packaged Core has bundled Node, `tsx`, and `better-sqlite3`; top-level installed package count is 107. `vitest`, `vite`, and `typescript` are absent. Offline `npm ls --omit=dev --all --json` returned no problems and its three root dependencies matched `package.json`.
- [PASS] Started packaged `tsx` entrypoint with fresh temporary HOME, SQLite file, manifest path, empty project roots, and selected loopback port. `GET /api/health` returned `ok=true`, `api_contract_version=8`, `runtime.host=127.0.0.1`, `verified_core_target.source=verified_manifest`, matching origin/port and manifest digest `6b0953e90a2dfcbd6e438abc97f47ebdf366dbafc00a22488740ca64cd5bf6bc`. Response reported `project_roots_count=0` and SQLite storage.
- [PASS] The exact launched process exited after termination; runtime manifest was removed by its normal shutdown handler. The image was detached after inspection.

## Evidence
- Commands / artifacts: `shasum -a 256 <candidate.dmg>`; `hdiutil verify <candidate.dmg>`; `hdiutil attach -readonly -nobrowse`; `PlistBuddy`; `codesign --verify`; `find` + `file` for Mach-O inventory; `npm ls --omit=dev --all --json --offline`; bundled Node `tsx/dist/cli.mjs src/index.ts`; Python loopback GET of `/api/health`; `hdiutil detach`.
- Temporary state: `/tmp/devdiary-qa-0.1.5.A9CKvn` (isolated QA HOME, DB and runtime manifest; manifest removed by Core shutdown).
- Console errors: None observed during successful startup and health request.
- Network/API errors: None; only loopback health request was made.

## Findings
- Severity: None observed within this bounded scope.

## Residual Risk
- This verifies the mounted candidate package and isolated Core health only. It does not establish installation, desktop UI behavior, LaunchAgent behavior, publication, or remote asset readback.

## Fresh verification of current release candidate — 2026-10-18

- Result: **PASS** for the current local candidate; independent read-only QA by `/root/release_current_candidate_qa`.
- Exact artifact: `output/release/DevDiary_0.1.5_aarch64.dmg`; SHA-256 `803815f14be56a9bf13b989ea8bdc55f979915217a035ca7304cd717f7b83754`. This is a different file digest from the earlier candidate recorded above, so the older result is retained as history and this fresh result is the current one.
- DMG integrity and read-only mount: PASS (`hdiutil verify`, `hdiutil attach -readonly`). App version `0.1.5`; signature type `adhoc`, without a TeamIdentifier.
- Packaged dependencies: PASS; 143 top-level `node_modules` entries.
- Isolated Core health: PASS; packaged runtime bound to `127.0.0.1:49381`; `/api/health` returned `ok=true`, contract version `8`, in-memory storage, zero project roots, and a valid verified runtime manifest.
- Cleanup: PASS; the QA Core process stopped, runtime manifest removed, disk image detached, and worker-owned temporary directory removed.
- Limits: exact candidate packaging and isolated Core startup only. No install, UI, LaunchAgent, provider, user database, publication, or remote asset readback was tested.
