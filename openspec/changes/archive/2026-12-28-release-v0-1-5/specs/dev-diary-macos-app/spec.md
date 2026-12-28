# Delta Spec: dev-diary-macos-app

## 中文摘要
補上搬移安裝包後的 Core 定位、背景服務失敗回復與舊資料庫升級驗收，並維持不可覆寫的公開發布契約。

## Baseline
Capability: `dev-diary-macos-app`
`openspec/specs/dev-diary-macos-app/spec.md`

## MODIFIED Requirements
### Requirement: Packaging and desktop startup boundary

The system SHALL start Core through the Tauri desktop shell, resolve bundled resources through the registered resource directory or the executable's containing `.app/Contents/Resources` directory, validate required Core markers before launch, clean up the child process on quit, and package the macOS release with the documented manual-approval/ad-hoc-seal flow, bundled Node runtime, Applications drag-install metadata, and background-runner installation behavior. Each public DMG release MUST use one new semantic version consistently across root npm metadata, npm lockfile root metadata, Tauri metadata, Cargo metadata, artifact filename, immutable Git tag, GitHub Release, and SHA-256 checksum. Before publication, the exact candidate commit MUST pass current-source privacy checks, all outgoing-commit blob scans, automated source gates, mounted DMG verification, isolated bundled-Core health, independent black-box QA, and a fresh security closer; the resulting App and DMG identity and digest MUST remain bound to that revision. The single authorized publisher MUST preflight the remote target and MUST NOT force-push, overwrite, delete, retarget, or replace an existing tag, release, or asset. A partial upload MUST be resumed only after readback verifies the tag/release target and every existing asset digest.

The installer MUST stage and validate both the background launcher and source plist before changing either live source. The LaunchAgent plist MUST set `HOME` to the same home used by the App process so a job launched in an isolated test cannot inherit the logged-in user's real home. Before any file or launchd write, the installer MUST verify that this `HOME` matches the current OS account's home; a temporary HOME under the same account MUST be rejected before it can touch that account's fixed service label. A true separate macOS account/GUI domain is required to test LaunchAgent installation. It MUST confirm the current launchd service state before replacement, replace the per-user registration atomically, and restore prior source bytes, registration, and previously loaded service state when installation fails. It MUST NOT replace an unrelated registration. Unit tests MUST use pure paths or temporary directories and MUST NOT invoke real `launchctl`, modify the user's HOME, or install/uninstall an agent.

#### Scenario: User launches the packaged app after it has moved

- **WHEN** the user opens the packaged app from an installation path and the Tauri resource resolver does not return the registered Core path
- **THEN** the shell locates the bundled Core relative to the executable, validates its package/entrypoint/runtime markers, starts the loopback Core, resolves its runtime origin, and serves the UI without requiring a separate Node installation command or environment override.

#### Scenario: Background source validation fails

- **WHEN** either the generated launcher syntax or plist validation fails
- **THEN** no live launcher, source plist, per-user registration, or loaded service changes; the candidate files are removed and the installation failure is reported.

#### Scenario: Temporary HOME belongs to another account

- **WHEN** the installer is asked to use a temporary HOME that does not match the current OS account's home
- **THEN** it rejects the request before writing launchd files or calling launchctl, leaving the logged-in account's background service and files untouched.

#### Scenario: Background service replacement fails

- **WHEN** validation passes but launchd cannot bootstrap, enable, or kickstart the new background service
- **THEN** the installer restores the previous launcher/plist bytes and registration, and restores the previous loaded service state when it was loaded; unrelated registrations remain untouched.

#### Scenario: Maintainer upgrades a v0.1.4 database

- **WHEN** Core opens a database created by public v0.1.4 at schema version 8
- **THEN** it advances to schema version 10 in one transaction that includes additive schema changes, deterministic outcome backfills, legacy-settings handling, and the version marker, while preserving existing project, summary, log, diary, and session rows; reopening does not repeat or alter the migration result.

#### Scenario: Interrupted schema upgrade rolls back and retries

- **WHEN** schema version 8 has outcome columns from an earlier partial attempt, or a migration error occurs before the version marker advances
- **THEN** Core reruns required backfills for any database below version 10, and a failed transaction leaves schema, row content, and version marker unchanged so a later open can retry safely.

#### Scenario: Maintainer publishes a new DMG version

- **WHEN** the user has explicitly authorized publication and every revision-bound source, package, security, independent QA, and isolated installation gate passes
- **THEN** publication-time local `main`, remote `main`, version declarations, artifact filename, immutable Git tag, GitHub Release asset, and downloaded SHA-256 identify the same release commit, while earlier release assets remain unchanged.

#### Scenario: Isolated launchd acceptance is unavailable

- **WHEN** installation testing can reach only the user's active `gui/<uid>` domain, which already runs the fixed DevDiary background label
- **THEN** the test leaves that domain untouched, records LaunchAgent installation acceptance as `BLOCKED`, and does not publish or upload the DMG.

#### Scenario: Isolated background acceptance checks the disposable database first

- **WHEN** an isolated GUI-domain acceptance is about to allow a background tick
- **THEN** the disposable database is confirmed to contain no registered Codex resume targets and no active lease before the tick; if either condition cannot be confirmed, the tick is not allowed and the installation gate remains blocked.

#### Scenario: Candidate or upload drifts

- **WHEN** the source revision, artifact digest, remote target, or an existing asset differs from the reviewed candidate
- **THEN** publication stops without force-pushing, overwriting, deleting, or retargeting remote state and reports the exact recoverable state before any later retry.

## Impacted Readers and Writers
Tauri Core resolver and LaunchAgent installer; Core `openDb` migration; package/build/verification scripts; release notes and GitHub downloaders. No public runtime API contract changes.

## Compatibility and Migration
This release upgrades schema version 8 to 10. It adds nullable `project_summaries.summary_date`, adds/backfills `daily_logs.summary_outcome`, and adds/backfills `project_daily_diaries.outcome`. Existing summary, log, diary, and session content remains readable. A consistent SQLite backup is required before a real upgrade; this isolated acceptance never opens the user's live database.

## Verification Mapping
Tasks 1.1-4.3; strict validation and review receipts, populated schema-v8 fixture, Core-path fallback, staged-file rollback, current-source/outgoing-blob privacy scan, exact DMG build/mount/smoke, independent QA/security, isolated LaunchAgent acceptance, and remote readback.

## Open Questions
None. The separate launchd GUI domain is a required environment gate.
