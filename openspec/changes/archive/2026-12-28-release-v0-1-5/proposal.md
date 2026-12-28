---
openspec_level: o3
template_version: owner-workflow/v1
change: release-v0-1-5
reasons: external_write, production_contract
---
# Change Proposal: release-v0-1-5

## 中文摘要
修正 0.1.5 安裝時的 Core 定位與背景服務回復行為，驗證 0.1.4 資料庫升級，重新建置安裝包；只有所有隔離驗收通過後才推送並發布上傳。

## Why
使用者在 2026-10-22 授權先於隔離環境完成 0.1.5 安裝驗收，通過後依正式流程發布並上傳安裝包。前一輪隔離啟動只有在明確指定包內 Core 位置後才健康；背景服務註冊被隔離政策拒絕。O3 審查另外發現安裝檔更新順序可能覆蓋可用檔案，以及 0.1.4 schema v8 升至候選 schema v10 的資料欄位補值沒有驗收證據。

## What Changes
- Discover bundled Core from the app executable when Tauri resource lookup does not resolve it, with a safe failure log when all known paths fail.
- Stage and validate both LaunchAgent launcher and plist before changing live files; atomically replace registration and restore prior files/registration/service state if the new service cannot be loaded.
- Add a populated v0.1.4 schema-v8 SQLite fixture and migration regression covering schema v10, derived outcome columns, existing summaries, and reopen idempotency.
- Correct release scope, authorization, privacy scan procedure, isolation boundary, and exact-candidate test evidence.
- Rebuild and verify the 0.1.5 Apple Silicon DMG. Publish the branch/tag/release/assets only after every required gate passes.

## Scope
Repository `ysjblog/dev-diary`; current candidate branch `codex/github-sanitized-history`; normal fast-forward publication to `origin/main`; new immutable tag/release `v0.1.5`; assets `DevDiary_0.1.5_aarch64.dmg` and `SHA256SUMS.txt`. Install acceptance uses a temporary app copy, HOME, SQLite database, and manifest. The user's current `/Applications/DevDiary.app`, real SQLite database, and loaded background service are outside this change's installation test.

## Non-Goals
No force push, remote history clearing/rewriting, replacement of existing tags/releases/assets, deletion of unrelated GitHub data, installation over the current app, or real Codex continuation messages. Preserve unrelated screenshot and review-file WIP.

## Capabilities
### Modified Capabilities
- `dev-diary-macos-app`: bundled Core lookup, LaunchAgent update/recovery, database compatibility evidence, and release gate.

## Impact
Internal desktop startup and LaunchAgent file handling; database migration test coverage; release documentation, artifact, and publication workflow. Existing persisted schema migration remains additive; no runtime API contract changes.

## Risks
An isolated test cannot safely register the fixed production LaunchAgent label in the user's active GUI launchd domain. If no separate GUI user session or equivalent safe launchd environment is available, installation acceptance is blocked and no public release or installer upload occurs. The DMG remains ad-hoc signed and may require macOS manual approval.

## Open Questions
None for source or package work. The installation gate remains conditional on an actually isolated launchd GUI domain being available.
