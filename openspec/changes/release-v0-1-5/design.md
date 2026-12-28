---
openspec_level: o3
template_version: owner-workflow/v1
change: release-v0-1-5
reasons: external_write, production_contract
---
# Technical Design: release-v0-1-5

## 中文摘要
先修正安裝回復與舊資料升級證據，再對同一候選來源建置、安裝驗收；任何必需關卡未通過都停止公開發布。

## Context
Candidate starts at `5d11384b7cd876bcb58475f2405e7e6dea50b737` on `codex/github-sanitized-history`; the user's original working checkout remains separate and untouched. The current local DMG is a prior candidate and its digest does not identify the revised source. GitHub's newest published release is v0.1.4. An unrelated untracked `.codex/public-release-review.json` and screenshot WIP are preserved.

## Goals / Non-Goals
Deliver one source/App/DMG identity for v0.1.5, prove startup from a relocated app bundle, prove v0.1.4 database upgrade preservation, and safely stage/rollback LaunchAgent files. No changes to Codex queue eligibility or dispatch behavior. The real installed app, database, and launchd job are never used as the test environment.

## Runtime Path and Data Flow
Reviewed source -> Level 4 source gates -> exact candidate digest -> fresh Apple Silicon DMG -> mounted layout/signature/privacy checks -> copied app under a temporary Applications directory and temporary HOME/SQLite/manifest -> Core and UI smoke -> LaunchAgent install/start/rollback in a separate GUI launchd domain -> independent black-box package QA and security closer -> exact source/package identity check -> normal fast-forward `main`, immutable `v0.1.5` tag, GitHub Release, DMG/checksum upload -> fresh remote download and digest readback.

The existing user session already has the fixed `com.ysjblog.devdiary.background` service. A sandboxed test must not bootstrap, boot out, or enable that service. If no separate GUI launchd domain is available, the required installation gate is `BLOCKED`; do not publish. The package-only Core/UI result cannot substitute for background-service acceptance.

## Decisions
- Resolve Core from Tauri's registered resource path first, then from the packaged executable's `.app/Contents/Resources/core` path. Require the package markers (`package.json`, `src/index.ts`, `tsx` CLI) before starting; keep failure diagnostics generic and free of machine paths.
- Build the background launcher and plist as separate candidates. Validate Bash syntax and plist syntax before promoting either live file. The plist explicitly sets `HOME` to the same home used by the App process, so an isolated launchd job cannot inherit the login user's real HOME. Before any file or launchd changes, require that `HOME` matches the current OS account's home; this rejects a temporary HOME under the same `gui/<uid>` domain before it can touch the existing fixed service. A true isolated GUI user/account is required to test LaunchAgent installation. Snapshot existing source files and the registration entry, check the current launchd state before changes, atomically replace the registration entry, and restore the previous files/link/service state if bootstrap, enable, or kickstart fails. Never remove unrelated registrations. Unit tests use temporary directories and pure output parsers; they never call real `launchctl`.
- The v0.1.4 public schema is version 8; the candidate schema is version 10. Run table creation, additive columns, outcome backfills, legacy-settings handling, and the version marker in one immediate SQLite transaction; set connection pragmas before opening the transaction. If a previous version-8 attempt added outcome columns but did not finish, rerun the backfills because the version marker is still below 10. A failed upgrade must roll back its DDL, data changes, and version marker together, then allow a safe retry. Test from the actual public v0.1.4 schema with representative existing records and verify project, summary, daily-log, diary, and session counts/content, derived values, interruption rollback, retry, and reopen idempotency. Preserve a consistent SQLite backup for any real install; no rollback of user data is attempted in this isolated test.
- Keep ad-hoc signing/manual macOS approval; do not introduce Developer ID/notarization in this release.
- Before publication, fetch and verify the exact remote `main` target, enumerate each unique Git object from `git rev-list --objects origin/main..HEAD`, and scan every outgoing commit blob's bytes along with candidate source changes, release notes, and all DMG bytes. Record the base/target commit ids, candidate commit id, blob object ids/count, scanner version, findings and dispositions in a receipt; bind it to the exact candidate tree digest and package digest. Repeat the scan after the release commit is created. Stage only reviewed allowlisted files and preserve unrelated WIP.
- Publish only after fresh source gates, DMG verification, isolated installation including background service, independent QA, security closer, remote preflight, and artifact identity checks all pass. Never force-push or overwrite a remote object.

## Contract Inventory
Writers: `src-tauri/src/lib.rs`, Core migration tests/fixture, release test plan and OpenSpec change, version/package metadata and README if their cross-version assertions require changes. Readers: Tauri resource resolver, macOS LaunchAgent, Core `openDb`, package verifier, release hygiene scanner, GitHub consumers. Operational writers: Owner-controlled Git remote and GitHub Release asset upload only after the gates pass. Artifact identity: candidate commit, `DevDiary_0.1.5_aarch64.dmg`, DMG SHA-256, and basename-only `SHA256SUMS.txt`.

## Execution Order and Failure Recovery
1. Preserve the separate original checkout. Validate the O3 change strictly, write fresh Author Preflight receipt, consume the initial review findings, make one consolidated fix, then request one fresh matrix-bound closer across the four required lenses.
2. Add Level 4 tests before behavior edits where practical: v8->v10 migration fixture, Core bundle-path fallback, launcher syntax/staging, plist failure preservation, atomic registration replacement, and rollback-state parsing. Run all relevant Core/UI/Rust tests, type/build, security/privacy checks, and diff review. Record no configured lint command only if verified.
3. Rebuild the candidate DMG from the exact source content. Verify package metadata, nested signatures/manual-approval assessment, mounted contents, bundled Node/Core, privacy of all bundle bytes, checksum manifest, and source-to-bundle equality.
4. Install only into a disposable app location with a temporary HOME, empty SQLite database, isolated runtime manifest, and dedicated loopback port. Confirm Core health and supported UI behavior without a Core-path override; confirm the isolated DB has no registered Codex targets and no active lease before allowing any background tick. Exercise LaunchAgent file creation and rollback only in an independent GUI launchd domain. If either database check is unavailable, do not allow the tick; if only the current user's `gui/<uid>` domain is available, leave it untouched and stop with `BLOCKED`.
5. After Owner smoke, run fresh read-only independent black-box QA against the exact DMG SHA/source digest and a fresh security closer. Any source or artifact change invalidates affected evidence and requires rebuild/retest.
6. Only if every required gate passes, recheck GitHub remote main and absence of v0.1.5 tag/release/assets. Fast-forward/push `main` normally, push one new annotated immutable tag, create the release, and upload only the verified DMG/checksum. On ambiguity read back first; do not retry blindly.
7. Download both remote assets freshly, verify hashes and tag target, then complete documentation closeout. Partial or mismatched remote state stops without replacement/deletion/retargeting.

## Security and Privacy
Protected data includes local account/checkout paths, screenshots, real DB, sessions, and credentials. Do not inspect or export user secrets. Scan current text plus all outgoing commit blobs; a scanner that only walks the current checkout is insufficient. Keep local receipts free of secrets and machine-specific paths. Temporary installation data stays under one disposable root and is removed only after confirming the isolated app/agent has stopped.

## Migration and Rollback
v0.1.4 schema 8 upgrades to v0.1.5 schema 10 with additive columns and deterministic outcome backfills. The migration must preserve project summaries, daily log text, diary text, and row counts. A consistent SQLite backup is required before any real upgrade; rollback restores the previous app and LaunchAgent files/registration, while database rollback is not attempted by the candidate. This task does not upgrade the user's active app or DB.

## Risks / Trade-offs
Ad-hoc downloaded builds may need manual macOS approval. A separate GUI user/VM is required to exercise the fixed-label LaunchAgent without disturbing the active service. Failure to obtain that isolated domain leaves release readiness `NOT READY`, even if Core and UI smoke pass.

## Open Questions
None for the code/package changes. Independent GUI launchd availability is a hard acceptance condition, not an assumption.
