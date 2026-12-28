---
openspec_level: o3
template_version: owner-workflow/v1
change: release-v0-1-5
reasons: external_write, production_contract
---
# Implementation Tasks: release-v0-1-5

## 中文摘要
先修正 Core 啟動、LaunchAgent 回復與舊資料升級驗收，再重建安裝包；只有所有 required evidence 通過才發布。

## Requirement Traceability
`Packaging and desktop startup boundary` -> startup/resource resolution, safe background-service update, v8-to-v10 compatibility, and immutable publication -> Design execution steps 1-7 -> tasks 1.1-4.3.

## 1. Review and acceptance plan
- [ ] 1.1 Strict-validate the O3 Change, write a fresh Author Preflight receipt, consume the matrix-bound initial review, and obtain one fresh closer for integration authority, failure recovery, compatibility, and rollout.
- [x] 1.2 Route as Level 4; document migration, installation, privacy, runtime smoke, independent QA, and blocking isolation conditions in `doc/test/release-v0-1-5.md`.

## 2. Repair and verify source
- [x] 2.1 Add a populated v0.1.4 schema-v8 fixture and a v8-to-v10 migration regression that checks project/summary/log/diary/session preservation, interrupted transaction rollback, retry backfills, and reopen idempotency.
- [x] 2.2 Add executable-relative bundled-Core fallback and launcher/plist staging, atomic registration, and rollback-state tests.
- [ ] 2.3 Run all Core/UI/Rust tests, type/build, a byte scan of every blob enumerated from `git rev-list --objects origin/main..HEAD` plus candidate source changes, security review, package checks, and diff review; record the base/target/candidate ids, object ids/count, scanner version, findings/dispositions, and bind results to the exact candidate content.
- [ ] 2.4 Create a reviewed exact allowlist and a fresh candidate commit only after required local/source gates pass; rerun HEAD-affected checks after commit.

## 3. Build and install acceptance
- [ ] 3.1 Build a fresh v0.1.5 Apple Silicon DMG from the exact candidate revision; verify version, bundle/resources, signing/seal, mounted contents, privacy, source equality, checksum manifest, and absence of personal paths/secrets.
- [ ] 3.2 Owner smoke the disposable copy of the DMG app under temporary HOME/SQLite/manifest/port without Core-path overrides; verify Core health and UI without reading or changing the current user's App, database, registration, or observer.
- [ ] 3.3 Verify LaunchAgent install, loaded state, failure rollback, and zero real dispatch in a separate GUI launchd domain. If the only available domain is the user's active domain, mark BLOCKED and do not publish.
- [ ] 3.4 Run fresh independent black-box QA and security closer against the exact DMG digest and source content digest.

## 4. Publish and close out
- [ ] 4.1 After every required gate passes, preflight remote `main` and v0.1.5 tag/release/assets; fast-forward and push normally, create the immutable tag/release, and upload only the verified DMG/checksum.
- [ ] 4.2 Download assets from GitHub and verify digest, tag target, release notes, and unchanged older releases; repeat the outgoing-blob scan after the release commit is created and bind it to the final candidate tree and DMG digest.
- [ ] 4.3 Reconcile/archive OpenSpec current truth and report exact source, installed isolated app, DMG, and remote release identity.

## Verification
Core/UI/Rust suites; migration fixture; typecheck/build; release-version assertions; source and all outgoing Git-object privacy scan; package verifier; isolated Core/UI smoke; LaunchAgent rollback and independent-domain acceptance; fresh black-box QA; security closer; remote downloaded SHA-256.

## Open Questions
No design question remains. A separate GUI launchd domain must be available before installation acceptance can pass.
