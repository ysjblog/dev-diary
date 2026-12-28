# DevDiary macOS Development Diary Feature Spec

## 中文摘要

DevDiary 是 local-first 的 macOS 開發紀錄工具：它透過 Core Engine 讀取使用者明確設定的 CLI coding-agent 紀錄，持久化到本機 SQLite，再由 React/Tauri 介面呈現 Dashboard、Projects Workspace 與設定（專案摘要與開發日記已於 2026-12-27 移除，舊資料保留）。現行契約的核心限制是：React 不直接讀專案資料夾、SQLite 或執行命令；專案資料只允許 read-only 掃描，使用者可寫入的內容只進入 app-owned data。Antigravity 的部分 token 欄位仍可能是 0 或低信心，cost calculation、raw SQLite dump、雲端同步與長時間 OS soak 都不是目前能力。

## Purpose

This capability gives a local developer one auditable view of coding-agent activity across projects. It turns configured Claude Code, Codex CLI, and Antigravity CLI records into persisted sessions, token summaries, project documents, daily highlights, project progress, comments, and read-only Git snapshots. The behavior is intentionally local-first: the Core Engine owns filesystem and SQLite access, while the desktop UI consumes a versioned loopback HTTP contract. The capability is current only where the repository source and automated tests or recorded release evidence support the behavior; deferred hardening remains explicitly outside the current contract.

## Scope

- Tauri desktop shell, React UI, Node.js/TypeScript Core Engine, loopback HTTP API, and local SQLite persistence.
- First-launch settings and safe agent detection, configured project roots, CLI log scanning, project discovery, and persisted scan cache.
- Dashboard range metrics, agent mix, heatmap, trend, project concentration, and real daily highlights.
- Projects Workspace read paths plus app-owned comments, progress item actions and progress-AI consent. Project summaries and date diaries are not shown, generated, edited or exported.
- AI daily highlights and consented progress grouping, in-app daily scheduler, recovery tick, and optional macOS LaunchAgent background runner.
- Redacted structured backup, with local runtime health and dynamic Core-port discovery.

## Non-Goals

- The system does not calculate or display estimated token cost in v1.
- The system does not export a raw SQLite database dump.
- The system does not synchronize private data to a cloud service or provide a production OAuth/account boundary.
- The system does not let React mutate project files, run mutating Git commands, or bypass Core settings and persistence.
- Developer ID notarization, fully native sidecar replacement, and long-duration packaged-app or sleep soak are deferred hardening, not current acceptance claims.
- AI wording never decides a progress status; Core decides it from recorded evidence or the user's decision (see the `project-progress` specification).

## Actors and Permissions

- The local desktop user owns app settings and app-owned SQLite records. The user may edit comments, progress items, and settings through Core-backed UI actions.
- React UI is an unprivileged client. It may call loopback Core endpoints and render returned snapshots, but SHALL NOT read project folders, SQLite, agent logs, or execute shell/Git commands directly.
- Core Engine is the trusted local boundary for configured read-only filesystem scans, parser execution, SQLite writes, agent probes, exports, scheduler work, and Git read-only snapshots.
- CLI agents and custom agents are external local providers. They are probed with safe, bounded, non-mutating commands; a disabled, unavailable, failing, or timed-out provider must not destroy the user's manually saved content.
## Requirements
### Requirement: Core-owned local data boundary

The system SHALL route filesystem reads, CLI-log parsing, Git inspection, SQLite persistence, scheduler work, exports, and app-owned writes through the local Core Engine and its loopback HTTP API; the React client MUST NOT perform those operations directly.

#### Scenario: UI reads a project snapshot through Core

- **WHEN** the user opens a project in Projects Workspace
- **THEN** React requests `/api/projects/:id` and renders the Core snapshot without reading the project folder or SQLite itself.

### Requirement: Persisted settings and safe agent configuration

The system SHALL persist project roots, excluded paths, Project Docs filename/folder rules, scan interval, provider policy, privacy, appearance, scheduler settings, prompt overrides, canonical agent source paths, enabled state, and model/reasoning preferences through the Core settings contract.

#### Scenario: User changes a project-root setting

- **WHEN** the user submits a structured settings patch
- **THEN** Core validates and persists it through `PATCH /api/settings`, and a later `GET /api/settings` returns the normalized value without executing the submitted path as a command.

### Requirement: Read-only scan and project discovery

The system SHALL scan only explicitly configured roots and allowed agent source locations, parse supported CLI records, upsert stable sessions and project records, and preserve warnings for malformed, unreadable, missing, symlink-escaping, or cyclic inputs.

#### Scenario: Global scan discovers a newly added project

- **WHEN** a configured root contains a project folder that was absent during the previous global scan
- **THEN** the next global scan re-runs idempotent root discovery and upserts the project without modifying the project folder.

#### Scenario: Linked git worktrees are not projects

- **WHEN** a folder below a configured root is a linked git worktree
- **THEN** it is not discovered as a project, a previously tracked row for it is hidden from lists, scans and scheduled work without deleting its data, and CLI sessions run in a repository's linked worktrees are counted toward that repository.

### Requirement: Stable scan identity and historical cache

The system SHALL use stable source identity to deduplicate repeated scan results and SHALL cache per-file parser work by `(agent_name, file_path)` plus modification time so unchanged historical files remain eligible without an arbitrary history-count or age cutoff. The system SHALL also treat `background_scan.running_operations` as recoverable Core-owned lifecycle state. A newly persisted operation MUST contain `operation_id`, `scope`, `project_id`, `started_at`, `owner_instance_id`, `owner_pid`, `heartbeat_at`, and `deadline_at`; `owner_instance_id` is a process-start UUID, `owner_pid` is a positive local PID, and the three time fields are ISO timestamps. `running_operations` returned by Core contains only this normalized live shape. Legacy records without all ownership fields, malformed records, a non-live PID, or an expired `deadline_at` are recovered, removed from the active array, and appended only as sanitized metadata in `last_recovered_operation` (`operation_id`, `scope`, `project_id`, `started_at`, `recovered_at`, `reason` where reason is `legacy_unowned`, `malformed`, `owner_not_live`, or `deadline_expired`); they MUST NOT be represented as a successful scan or extend `last_completed_at`/`next_due_at`. Each route or background cycle that records a start SHALL attempt exactly one terminal finish record in a `finally`-equivalent path for success, scan failure, cancellation, and thrown errors. Before Core returns scan state to the UI or starts a new operation, it SHALL reconcile persisted operations. Reconciliation SHALL remove only the orphaned operation, preserve independently live concurrent operations, and retain existing newest-terminal completion ordering.

#### Scenario: A completed process leaves a stale operation

- **WHEN** Core reads scan state containing an operation whose owner is no longer live or whose valid activity deadline has elapsed
- **THEN** Core removes that operation from the reconciled active set, records a sanitized recovered/failed terminal outcome, retains any other live operation, and the next settings or scan response does not report the stale operation as active.

#### Scenario: A live concurrent scan remains visible during another recovery

- **WHEN** one persisted operation is orphaned while another operation has a live owner and valid heartbeat
- **THEN** reconciliation removes only the orphaned operation, the live operation remains in the active set, and completion ordering still uses the newest terminal operation as the next-background-due base.

#### Scenario: A scan throws after recording start

- **WHEN** a global, project, or background scan throws or returns a failure after its start record exists
- **THEN** its terminal record removes its own operation from the active set, returns the existing safe error contract, and does not leave the Footer permanently busy.

### Requirement: Dashboard reflects persisted Core data

The system SHALL expose a range-based Dashboard snapshot containing metric totals, agent mix, project concentration, trend buckets, latest-window heatmap cells, and daily highlights derived from persisted data rather than fixed mock records. Every calendar-day and hourly bucket derived from a UTC session timestamp SHALL use `Asia/Taipei`; date-scoped token and session totals SHALL use timestamped sessions as the canonical source so legacy UTC-keyed aggregate dates cannot split one Taipei day.

#### Scenario: User selects the recent 24-hour range

- **WHEN** the user selects Taipei date `D` in the recent 24-hour Dashboard range
- **THEN** the trend contains 24 Taipei-hour buckets for `D`, the heatmap and project/session/token totals use the same Taipei date boundary, and the heatmap remains bounded to the latest 26-week window.

#### Scenario: A UTC timestamp crosses Taipei midnight

- **WHEN** sessions occur at `D-1T16:30:00Z` and `D T15:59:59Z`
- **THEN** both are attributed to Taipei calendar date `D` across Dashboard, Workspace, export and progress evidence, while a session at `D T16:00:00Z` belongs to Taipei date `D+1`.

### Requirement: Workspace read and app-owned write paths

The system SHALL provide project detail snapshots for metrics, project progress, tokens, sessions, comments, Project Docs, and read-only Git status, and SHALL persist user writes only to app-owned data. Progress items SHALL use exactly `not_started`, `in_progress`, `needs_confirmation`, and `done`, while project `tracking_status` remains a separate contract.

#### Scenario: User moves a progress item

- **WHEN** the user changes an item status in Projects Workspace
- **THEN** Core persists the status as a user decision, later scans preserve it, and no project file or Git worktree is changed.

### Requirement: Scheduler and runtime lifecycle are fail-safe

The scheduler SHALL preserve its immutable Taipei target date, live lease clock, ownership fence, recovery rules, final transaction, and once-per-date semantics. It SHALL finish the bounded reading step, then decide target-date activity once from persisted sessions and work turns, and SHALL recalculate completeness after the reading step before choosing and finalising work. A project is active on a date when a persisted session starts on that Taipei calendar date or one of its work turns starts or ends on it. The durable status and Run now result SHALL report the home-page highlight and progress outcomes separately. Telemetry recorded before this change SHALL stay readable, and missing or malformed telemetry SHALL be shown as unavailable, not as success.

#### Scenario: Results after the change

- **WHEN** a run completes
- **THEN** `/api/scheduler/daily` and Settings show highlight and progress outcomes, and no project-summary or date-diary result.

#### Scenario: Older run is displayed

- **WHEN** the last run was recorded before this change
- **THEN** its highlight and progress results remain visible.

### Requirement: Redacted exports and privacy boundary

The system SHALL provide a redacted structured backup through a Core export endpoint, omit estimated cost and raw database contents, and redact secret-like or private values according to the export privacy settings.

#### Scenario: User exports a backup

- **WHEN** the user requests the structured backup
- **THEN** Core returns a `devdiary-redacted-backup` artifact containing app-owned structured data and redacted values, without a raw SQLite dump or secret-like token value.

### Requirement: Packaging and desktop startup boundary

The system SHALL start the Core through the Tauri desktop shell, clean up the child process on quit, and package the macOS release with the documented manual-approval/ad-hoc-seal flow, bundled Node runtime, Applications drag-install metadata, and background-runner installation behavior. Each public DMG release MUST use one new semantic version consistently across root npm metadata, npm lockfile root metadata, Tauri metadata, Cargo metadata, artifact filename, immutable Git tag, GitHub Release, and SHA-256 checksum. Before publication, the exact clean candidate commit MUST pass current-source privacy checks, automated source gates, mounted DMG verification, isolated bundled-Core health, independent black-box QA and a fresh security closer; the resulting App and DMG identity and digest MUST remain bound to that revision. The single authorized publisher MUST preflight the remote target and MUST NOT force-push, overwrite, delete, retarget or replace an existing tag, release or asset. A partial upload MUST be resumed only after readback verifies the tag/release target and every existing asset digest.

#### Scenario: User launches the packaged app on a fresh machine

- **WHEN** the user opens the packaged app and allows it through the macOS manual approval flow
- **THEN** the shell starts a loopback Core, resolves its runtime origin, serves the UI, and does not require the user to run a separate Node installation command.

#### Scenario: Maintainer publishes a new DMG version

- **WHEN** a maintainer has explicit authorization and all revision-bound source, package, security and independent QA evidence passes
- **THEN** publication-time local `main`, remote `main`, version declarations, artifact filename, immutable Git tag, GitHub Release asset and downloaded SHA-256 value identify the same release commit, while earlier release assets remain unchanged.

#### Scenario: Successful release is closed out in current documentation

- **WHEN** remote asset readback and every required completion gate have passed
- **THEN** the Change is archived and a documentation-only commit may advance local and remote `main` together while `v0.1.3` remains immutable on the tested release commit.

#### Scenario: Candidate or upload drifts

- **WHEN** the source revision, artifact digest, remote target or an existing asset differs from the reviewed candidate
- **THEN** publication stops without force-pushing, overwriting, deleting or retargeting remote state and reports the exact recoverable state before any later retry.

### Requirement: Desktop-only presentation boundary

The system SHALL present the existing desktop workspace as the only supported UI composition. It SHALL NOT define mobile-specific layout breakpoints or alternate mobile markup for the sidebar, Dashboard, Projects Workspace, Agents, Settings, dialogs, or their controls. A layout viewport narrower than 768 CSS pixels is unsupported presentation space: the existing desktop workspace may remain mounted and may overflow, but the UI SHALL NOT present a mobile-specific replacement, a narrow-screen notice, or a claim that the mobile viewport is supported. At 768 CSS pixels and wider, the existing desktop workspace SHALL remain available with its existing navigation, data-backed views, and actions.

#### Scenario: Narrow viewport does not receive a mobile layout

- **WHEN** the app is rendered in a 390 CSS-pixel-wide layout viewport
- **THEN** it does not apply mobile-specific breakpoint rules, does not mount alternate mobile markup or a narrow-screen notice, and does not claim that the viewport is a supported mobile workspace.

#### Scenario: Desktop viewport keeps the existing workspace

- **WHEN** the layout viewport is 768 CSS pixels wide or wider
- **THEN** the existing `.mac-window` desktop workspace, navigation, Dashboard, Projects Workspace, Agents, Settings, dialogs, and actionable controls remain available without a mobile-specific branch.

#### Scenario: Removing RWD rules does not change Core-backed behavior

- **WHEN** the user uses the supported desktop viewport after the CSS change
- **THEN** existing Core-backed scan, scheduler status, project, progress, settings, export, and read-only Git interactions retain their current routes and data boundary.

### Requirement: Loopback browser-origin authorization is fail-closed

The Core Engine SHALL authorize every request at one central middleware before body parsing, route dispatch, provider/scanner invocation, export work, or SQLite access. An Origin-bearing browser request MUST match an exact trusted origin. The built-in trusted origins SHALL be exactly `tauri://localhost`, `http://localhost:5173`, and `http://127.0.0.1:5173`; an explicit additional development origin MUST be an origin-only `http` URL whose host is exactly `localhost` or `127.0.0.1` and whose port is explicit and valid. The system SHALL split configured tokens, trim transport whitespace, reject an empty token, parse/validate each exact origin, and then reject duplicate canonical origins, including a collision with any built-in origin. It MUST NOT accept wildcards, prefix/suffix matches, credentials, paths, queries, fragments, opaque `null`, alternate loopback spellings, non-loopback hosts, or a partially valid configuration list. An absent-Origin request SHALL remain available to native/CLI callers only when Fetch Metadata does not identify it as `cross-site`. A denial SHALL return HTTP 403 with stable error code `forbidden_origin`, SHALL NOT reflect the submitted Origin, and MUST terminate with zero downstream effects.

#### Scenario: Untrusted simple mutation is denied before effects

- **WHEN** `https://attacker.example`, `null`, `http://localhost.attacker.example`, or an unconfigured localhost port submits a simple POST to scan or forced scheduler work
- **THEN** Core returns the stable 403 envelope without an allow-origin header, and parser, route, provider, scheduler and database effect counters remain zero.

#### Scenario: Untrusted malformed JSON cannot reach the parser

- **WHEN** an untrusted Origin sends malformed JSON to a settings or app-owned write endpoint
- **THEN** Core returns `forbidden_origin` rather than a JSON parser or route error, and persisted state is unchanged.

#### Scenario: Exact packaged and development origins remain authorized

- **WHEN** the caller uses an exact built-in origin or a valid explicitly configured worktree origin such as `http://localhost:5180`
- **THEN** trusted preflight returns 204 with the exact allow-origin value and the subsequent authorized request follows its existing route contract.

#### Scenario: Untrusted read and preflight are denied centrally

- **WHEN** an untrusted Origin sends GET to health/read data or OPTIONS to any path
- **THEN** both return `forbidden_origin` before dispatch, without an allow-origin header; trusted OPTIONS still returns 204 and invokes no parser/route.

#### Scenario: Invalid development-origin configuration fails before serving

- **WHEN** any configured additional-origin token is empty, duplicated, wildcarded, non-HTTP, missing a port, out of range, non-loopback, contains credentials/path/query/fragment, or is not exactly its parsed origin
- **THEN** server construction fails with a configuration error and does not silently accept the remaining tokens or broaden trust.

#### Scenario: Cross-site Fetch Metadata cannot use the no-Origin compatibility path

- **WHEN** a request omits Origin but sends `Sec-Fetch-Site: cross-site`
- **THEN** Core returns `forbidden_origin` before route work; a native/CLI request with neither Origin nor cross-site Fetch Metadata retains existing behavior.

#### Scenario: No-Origin CLI methods retain the deliberate compatibility path

- **WHEN** a native/CLI caller sends GET, an otherwise valid mutation, or OPTIONS without Origin and without `Sec-Fetch-Site: cross-site`
- **THEN** Core follows the existing read/mutation contract or returns 204 for OPTIONS, without emitting an allow-origin header.

### Requirement: Session-derived calendar projections use Asia/Taipei safely

Every calendar date label, date bucket, or wall-clock hour bucket derived from a UTC `sessions.start_time` timestamp SHALL use `Asia/Taipei`, including Dashboard, Workspace, scheduler material and AI evidence. Complete ISO timestamps shown as audit facts MAY remain UTC only with an explicit `Z` suffix. Stored UTC timestamps SHALL remain unchanged. Internal SQLite date and hour projection helpers MUST accept only trusted qualified identifiers matching `^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$` and MUST reject SQL fragments or user-controlled expressions. Date-scoped historical totals SHALL use timestamped sessions as the canonical source.

#### Scenario: Session evidence crosses Taipei midnight

- **WHEN** a session starts at `2026-06-30T16:00:00Z`
- **THEN** its calendar label is `2026-07-01` across queries and bounded AI evidence.

#### Scenario: SQL projection input is not an expression escape hatch

- **WHEN** a caller supplies whitespace, quoting, parentheses, comments, operators or another SQL fragment
- **THEN** it is rejected before SQL preparation.

#### Scenario: Existing UTC facts are not destructively migrated

- **WHEN** the upgraded Core reads existing sessions
- **THEN** source timestamps and rows stay intact.

### Requirement: Runtime manifest routing requires live process identity

The JS development proxy and Rust/Tauri shell SHALL trust a Core runtime manifest only when it is valid JSON for service `devdiary-core`, `runtime.host` is exactly `127.0.0.1` or `localhost`, `runtime.port` is a numeric value that is mathematically integral and in `1..65535`, and `runtime.pid` is a numeric positive mathematically-integral value whose process is live. Therefore equivalent JSON number encodings such as `4322`, `4322.0`, and `4.322e3` SHALL resolve identically in both consumers. The runtime object SHALL be canonical; when top-level `url` is present, its HTTP origin MUST exactly match the runtime origin. Missing, string, zero, negative, fractional, dead or malformed PIDs, wrong services, non-loopback hosts, invalid ports, malformed JSON, and URL/runtime disagreement MUST be treated as invalid. Invalid or absent manifests SHALL use an explicitly configured fallback port only after trimming transport whitespace and accepting an ASCII-decimal-digits-only value in `1..65535`; leading zeroes MAY normalize to the same port, while signs, fractions, empty or out-of-range values MUST fall back to port `4317`. Both consumers MUST resolve the same fallback and MUST NOT delete or rewrite the manifest.

#### Scenario: Current live manifest selects the dynamic Core port

- **WHEN** a manifest names `devdiary-core`, loopback host, valid dynamic port, numeric live PID and a matching optional top-level URL
- **THEN** JS and Rust resolve the same runtime origin.

#### Scenario: Missing or invalid owner identity is not backward-compatible authority

- **WHEN** the same otherwise valid manifest has a missing, string, zero, negative or dead PID
- **THEN** JS and Rust reject it and resolve their validated fixed-port fallback instead.

#### Scenario: Redundant URL cannot redirect one consumer

- **WHEN** runtime host/port are valid but top-level `url` names another port or origin
- **THEN** every consumer rejects the whole manifest rather than selecting different origins.

#### Scenario: Invalid fallback port is bounded

- **WHEN** no manifest is valid and the configured fallback port is missing, non-numeric, fractional, non-positive or greater than 65535
- **THEN** JS and Rust resolve `http://127.0.0.1:4317`.

### Requirement: Public release source privacy boundary

The system MUST keep current tracked production source, active specifications, release documentation and newly generated public release notes free from maintainer-specific checkout paths, private volume/user-home identifiers and literal production demo roots of the form `/Users/<name>/...`. It MUST preserve immutable legacy provenance under `docs/specs/legacy/`, anonymous test fixtures and standard operating-system executable/application candidates when they are needed to explain history or verify behavior. Runtime seed paths MUST derive from a non-identifying OS-owned temporary boundary, while UI placeholder or fallback data MUST use a non-filesystem example or the current Core detection state. The privacy scanner MUST derive the current checkout/account identity without embedding the maintainer identity literal in tracked scanner source, and MUST check the release body both before creation and after remote readback.

#### Scenario: Maintainer prepares current source for publication

- **WHEN** the exact candidate's tracked current text and production source are scanned before commit and again before publication
- **THEN** no real maintainer checkout/home/volume identifier or literal production `/Users/<name>/...` demo root is present outside the documented legacy/fixture/platform-candidate exceptions.

#### Scenario: Required historical and platform paths are evaluated

- **WHEN** a legacy provenance record, anonymous test fixture or standard macOS executable/application candidate contains an absolute path
- **THEN** it remains unchanged when it does not identify the maintainer and is still required by history or functional verification.

### Requirement: Configurable local Ollama generation is bounded and explicit

The system SHALL let the local user configure a custom Ollama AI Agent's origin-only local/private endpoint, model, thinking mode, request timeout, context window, maximum predicted tokens, temperature, top-k, top-p, min-p, repeat window/penalty, optional seed, optional CPU/GPU hints, keep-alive value, and bounded stop sequences through the Core-backed Settings UI/API. Core MUST normalize the complete object against the typed defaults/bounds in Design before persistence and MUST pass only that documented allowlist to `/api/generate`; it MUST NOT accept credentials, a public host, a path other than `/`, query, fragment, control characters, redirects, arbitrary request JSON, a custom template, or a prompt override through provider options. Provider fetch MUST use `redirect: 'error'`. Missing fields on a legacy Ollama custom agent SHALL receive finite safe defaults. Provider configuration MUST persist outside the legacy `core.custom_agents` JSON shape in `custom_agent_providers_v1`, so a 0.1.3 reader can still load upgraded settings. Provider absence, non-2xx/3xx, malformed output, timeout, abort, or lease loss SHALL return a deterministic fallback or terminal lease-loss result with a non-empty sanitized reason and SHALL preserve confirmed/manual content.

#### Scenario: User configures a bounded thinking model

- **WHEN** the user selects an Ollama custom agent with a loopback endpoint, `qwen3:8b`, thinking disabled, finite timeout/context/output values and valid sampling options
- **THEN** Core persists the normalized settings in the versioned provider row and the actual `/api/generate` request contains the selected model, top-level thinking/keep-alive controls and only the allowlisted bounded generation options.

#### Scenario: Endpoint or option tries to escape the local boundary

- **WHEN** settings contain credentials, public host, path/query/fragment, control characters, non-finite/out-of-range values, unknown Ollama keys, oversized stop lists, arbitrary JSON, or the accepted endpoint responds with a redirect
- **THEN** Core rejects invalid settings before persistence and no provider request occurs; for a runtime redirect, the original request fails closed and no redirected request is followed.

#### Scenario: Legacy Ollama custom agent remains usable

- **WHEN** Core reads a pre-change custom agent identified as Ollama but lacking provider settings
- **THEN** it exposes normalized safe defaults without changing the persisted legacy agent shape; a real 0.1.3 reader can still load that upgraded database and any provider write remains isolated in the versioned row.

### Requirement: Scheduler target date and lease time are independent and observable

The system SHALL capture one immutable `Asia/Taipei` target-date instant for each run while lease claim, renewal, expiry checks and completion timestamps use a live clock. A long-running owner that renews MUST retain ownership. Owner id plus lease generation SHALL fence every provider and mutating stage. Renewal failure MUST abort in-flight provider work, and no later provider call or persistent effect may begin under that stale owner. The abort signal and lease assertion MUST cross the highlight and progress generators and their write transactions, and Fetch and owned CLI child processes MUST receive the signal. The result SHALL report real elapsed time, configured provider id, actual agent ids, sanitized fallback categories, one run-level highlight and project-level progress invocations. For progress, `attempted` SHALL equal `provider_success` plus `failed`. An attempted operation MUST end in exactly one of provider success, committed deterministic fallback, or failed.

#### Scenario: Owner loses its lease during provider work

- **WHEN** renewal fails while a provider request is in flight
- **THEN** the stale runner aborts, writes nothing further and records no provider success.

#### Scenario: Provider is unavailable before invocation

- **WHEN** the scheduler Antigravity preflight fails
- **THEN** a failed attempt and safe diagnostic are recorded before any content write.

### Requirement: New local-provider UI rejects an old Core runtime

The system SHALL advertise Core API contract version at least 9 and the complete UI-required capability set, which includes at least `agents.custom.ollama-settings`, `projects.reconciliation`, `scheduler.daily.telemetry-v2`, `projects.progress-v1` and `codex.desktop-resume.multi-target-v2`. The UI SHALL require version 9 or later and every required capability before enabling or submitting provider, reconciliation or resume controls. A version below 9, any missing required capability, or a stale runtime manifest MUST be classified as stale, and the UI SHALL send no provider, reconciliation or resume settings write. Health and the sole-writer manifest SHALL carry matching runtime identity, version and capabilities. Resume controls and mutations SHALL require a `verified_manifest` snapshot with exact current manifest/health parity. Vite/Tauri transport and Core pre-parser SHALL freshly compare that snapshot before forwarding, body parsing or mutation; drift SHALL return `409 runtime_target_changed` with zero mutation. General settings SHALL reject `codex_desktop_resume` and `progress_ai`; only dedicated routes may mutate dedicated resume tables. Existing non-resume reads remain available under their existing compatibility gates.

#### Scenario: UI reaches version 7 Core

- **WHEN** health reports contract version 7 or lacks the multi-target capability
- **THEN** resume controls are disabled and no legacy or general-settings resume write is sent.

#### Scenario: Health omits an earlier required capability

- **WHEN** health reports version 8 but omits `agents.custom.ollama-settings`, `projects.reconciliation` or `scheduler.daily.telemetry-v2`
- **THEN** the UI reports stale Core, does not show the runtime as connected for these controls, and sends no provider, reconciliation or resume settings write.

#### Scenario: Runtime changes after health

- **WHEN** the manifest identity/digest changes before a dedicated mutation
- **THEN** transport or Core rejects the request before mutation.

#### Scenario: Version 8 health and manifest agree

- **WHEN** verified runtime identity, origin, contract and capability parity all hold
- **THEN** the UI enables provider, reconciliation and resume settings, and resume mutations use only the dedicated multi-target routes.

#### Scenario: Background LaunchAgent starts before Core is ready

- **WHEN** the database is missing, has an old schema, lacks the completed migration marker, or a live manifest has an incompatible contract
- **THEN** the background runner exits before creating, migrating or writing the database; only Core may initialize or upgrade it.

### Requirement: Missing-project reconciliation is reversible and root-aware

The system SHALL periodically reconcile tracked project paths no more often than once every seven days, using the persisted latest successful reconciliation as the cadence source. One caller MUST atomically own each due observation period; concurrent losing callers skip without changing counters. Only a configured root that is currently present, readable and completely traversed without partial/I/O/permission errors may contribute a missing observation. For already tracked projects, presence is decided by a direct path stat independent of discovery markers and maximum depth: `ENOENT` under an eligible root is a miss, any other stat error is inconclusive. A tracked project SHALL become `missing` only after two consecutive observations from two distinct successful periods. Missing projects MUST be excluded from normal project lists, scans and scheduled AI work without deleting or modifying their sessions, diaries, summaries, Kanban, comments or documents. Rediscovery SHALL atomically restore the project to `present`, clear missing counters/timestamps and make it eligible again. User-ignore state MUST remain distinct.

#### Scenario: Project is absent for two weekly readable-root checks

- **WHEN** a tracked child is absent from the same readable configured root on two due reconciliations
- **THEN** the first check records one miss without hiding it, the second marks it missing, normal scan/AI lists exclude it, and all child-record counts remain unchanged.

#### Scenario: External or configured root is temporarily unavailable

- **WHEN** the root itself is missing, unreadable, or traversal fails at a due reconciliation
- **THEN** no child under that root gains a missing observation and existing presence state/history remains unchanged.

#### Scenario: Concurrent callers observe the same due period

- **WHEN** two global scans both see reconciliation as due
- **THEN** one durable owner applies at most one observation per tracked project and completes the period while the loser skips; the pair cannot satisfy a two-period threshold.

#### Scenario: Existing path no longer matches discovery marker or depth

- **WHEN** a tracked project path still exists but its marker changes or it is outside the current discovery depth
- **THEN** its direct path observation resets/retains present state and MUST NOT count as missing.

#### Scenario: Missing project returns

- **WHEN** a missing project path is rediscovered under a readable configured root
- **THEN** Core restores it to present in the same discovery transaction, resets absence metadata, and the next normal list/scan can include it without recreating historical rows.

### Requirement: Background-runner support files use a launchd-compatible local boundary

The macOS shell SHALL generate the background launcher and source plist below a fixed `.DevDiaryLaunchAgents` sibling of the `.app` bundle when Core resolves from a packaged App, and below `<Application Support>/DevDiary/LaunchAgents` for a development Core path. It SHALL keep logs below the app-data boundary and SHALL register the stable label `com.ysjblog.devdiary.background` through a link at `~/Library/LaunchAgents`. New source content MUST be written and validated at a separate candidate path so validation failure leaves any live stable source byte-for-byte unchanged; only validated content may atomically replace the stable source before registration replacement. It MUST limit legacy cleanup and failure cleanup to files carrying DevDiary ownership markers or the exact link created by the current attempt, and MUST return/log a failure without deleting unrelated files. Unit tests MUST use pure paths or temporary directories and MUST NOT invoke real `launchctl`, modify the user's HOME, or install/uninstall an agent.

#### Scenario: Drag-installed App avoids an incompatible external HOME source

- **WHEN** Core resolves from `/Applications/DevDiary.app/Contents/Resources/core` while the user's Application Support is on a filesystem that `launchd` rejects for the executable support source
- **THEN** launcher and source plist resolve to `/Applications/.DevDiaryLaunchAgents`, while logs and SQLite remain in the user's DevDiary app-data directory.

#### Scenario: Development remains inside app data

- **WHEN** Core resolves from a development path without a `.app` ancestor
- **THEN** launcher and source plist resolve below the current user's DevDiary Application Support directory and use the same per-user registration-link contract.

#### Scenario: Invalid staged plist does not replace registration

- **WHEN** source plist validation fails before bootstrap
- **THEN** the installer removes the candidate, preserves the prior stable source byte-for-byte, reports failure before replacing the per-user registration, and does not invoke bootstrap.

#### Scenario: Failed current attempt cannot delete unrelated registration

- **WHEN** link creation or bootstrap fails and the registration path no longer points to the exact source from the current attempt
- **THEN** cleanup leaves that path untouched and reports the incomplete installation.

### Requirement: Automatic Gemini selection follows available provider models
The system SHALL offer `Auto (Gemini)` for Antigravity, discover the current provider model list, and select the first valid Gemini model identifier without a hardcoded version. A NEW `scheduler.daily.provider-recovery-v1` capability SHALL be published consistently in Core health/manifest and required by new UI before settings writes; absent capability SHALL lock writes and MUST NOT persist Auto to an old Core. Existing CLI-default mode SHALL continue omitting the model argument, and explicit models SHALL be passed unchanged. Empty or invalid Gemini discovery SHALL fail with a safe error and MUST NOT silently invoke another family. Discovery SHALL honor cancellation and lease checks.
#### Scenario: CLI defaults to another family
- **WHEN** the user selects Auto (Gemini) and the current model list contains Gemini IDs
- **THEN** the invocation uses the first valid listed Gemini ID regardless of CLI default, without changing global CLI settings.
#### Scenario: No valid Gemini model is available
- **WHEN** discovery fails or contains no valid Gemini ID
- **THEN** no generation starts and a sanitized failure is reported.

### Requirement: Failed AI generation has bounded durable recovery

The system SHALL distinguish quota exhaustion from authentication failure using sanitized diagnostics. Background scans SHALL NOT probe AI independently of eligible daily work. A home-page highlight that falls back or fails while AI is configured SHALL persist a failed run with an `AI_PROVIDER_UNAVAILABLE:` error and telemetry. No-activity output SHALL NOT count as provider failure, and progress failure SHALL NOT force a successful highlight to replay. Automatic ticks SHALL prioritize due current-day work, then process at most one oldest incomplete prior date within 30 Taipei days inclusive: a missing date with recorded activity, a marked AI failure, or a date whose highlight is missing, fallback or no-activity despite recorded activity, or did not count a project now active on it. Selection SHALL be rechecked atomically when claiming a lease. The global three-hour backoff, running-lease block, per-date attempt limit and fail-closed handling of malformed failure timestamps SHALL remain. Manual and confirmed highlights SHALL always be preserved; a successful highlight SHALL be preserved unless new activity appeared that it did not count. A successful highlight stored without a record of counted projects SHALL be preserved. Historical repair SHALL NOT call a provider for progress or group, merge or rewrite progress items. Disabled-AI fallback SHALL be terminal until AI is re-enabled.

#### Scenario: Highlight failure is retried

- **WHEN** the highlight fails
- **THEN** the date is failed and, after three hours, only the highlight is regenerated.

#### Scenario: Late activity refreshes the highlight

- **WHEN** a project becomes active on a date after its non-manual highlight was written without it
- **THEN** one bounded repair refreshes that highlight.

#### Scenario: Days finished before this change are left alone

- **WHEN** a date has a successful highlight stored before this change
- **THEN** automatic repair makes no provider call for it.

### Requirement: Daily highlights tolerate generated Markdown structure
Dashboard SHALL display stored inline labeled summaries and Markdown sections named 達成/完成, 阻礙/風險, 下一步/next. Whitespace, bold labels and list prefixes SHALL be accepted. Unknown sections and fenced code SHALL NOT be assigned to the previous recognized section. Empty input SHALL yield no highlights; content SHALL render as text without HTML execution. Multiple lines in one recognized section SHALL be joined; at most three distinct kinds SHALL be returned in source order. After manual scheduler completion the UI SHALL refresh dashboard and selected project data, including partial writes when the run reports failure.
#### Scenario: Existing sectioned highlight is visible
- **WHEN** stored Markdown uses `### 達成` followed by bullet text
- **THEN** the dashboard API and UI expose its content without another AI call or DB rewrite.

### Requirement: Agent preferences survive unrelated settings writes
General settings forms SHALL omit agent runtime preferences, because those controls live in CLI Agents. A canonical agent patch SHALL send only its id and explicitly edited fields. Core SHALL preserve omitted enabled/model/reasoning fields, validate supplied fields, and preserve other agents. Explicit CLI-default model selection SHALL remain supported. The new UI SHALL require `settings.agent-preferences.partial-v1` before writes.
#### Scenario: Stale settings form does not reset Gemini
- **WHEN** another client has selected Auto (Gemini) and a stale general settings form or another agent field is saved
- **THEN** Auto (Gemini) remains persisted unless that model field is explicitly changed.
#### Scenario: Missed yesterday is recovered after midnight
- **WHEN** enabled automatic tick occurs after midnight with no run for yesterday, yesterday has sessions, no cooldown/live lease, and no higher-priority work
- **THEN** at most yesterday is recovered with original date; concurrent claims recheck absence and confirmed content survives.

### Requirement: Three-section daily highlight generation
The system SHALL consistently request the three Markdown sections `達成`, `阻礙`, and `下一步` in default, runtime safety and retry instructions. Deterministic fallback SHALL use the same three sections and SHALL NOT add a separate `解決` section. User prompt content SHALL remain stored unchanged; the explicit three-section output contract SHALL be applied consistently at generation.

#### Scenario: Customized prompt is not contradicted by retry formatting
- **WHEN** a configured three-section highlight prompt runs or retries after empty output
- **THEN** the effective instructions and fallback all use the same three sections and contain no instruction requiring four bullets.

### Requirement: Workspace memo comments support Markdown

The system SHALL let the user compose and edit Workspace memo comments as Markdown, show a live rendered preview while composing or editing, and render saved comments using CommonMark and GitHub Flavored Markdown. The system SHALL preserve the submitted Markdown source, including meaningful leading indentation and line breaks, in `comments.content`. Raw HTML in Markdown SHALL NOT execute or render as active HTML, and dangerous link protocols SHALL remain blocked by the Markdown renderer. Standard Markdown image syntax SHALL render normally; displaying a memo with a remote image MAY request that URL and disclose the reader's IP address and access time to the image host. Users SHOULD use only trusted image sources.

#### Scenario: Compose and read formatted memo content

- **WHEN** the user enters a heading, emphasis, a list, a fenced code block, a table, or a link while composing or editing a memo
- **THEN** the preview and saved card render the corresponding Markdown structure and the source text persists without trimming its meaningful formatting whitespace.

#### Scenario: Malicious embedded HTML and URL

- **WHEN** a memo contains raw HTML with an event handler or a `javascript:` link
- **THEN** no event handler or active HTML is rendered, and the dangerous link cannot execute.

#### Scenario: Render a remote Markdown image

- **WHEN** a memo preview or saved card contains a standard Markdown image with a remote URL
- **THEN** the renderer shows the image and the WebView may request the URL; this external request is part of the Markdown behavior and can disclose connection metadata to the image host.

### Requirement: Workspace memo comments can be copied with their format

The system SHALL expose a one-action copy control for each saved memo. When supported, the clipboard SHALL contain the exact Markdown source as `text/plain` and the safely rendered memo as `text/html`. If rich clipboard writing is unavailable, the system SHALL try to copy the exact Markdown source as plain text; if that also fails, the UI SHALL tell the user copying failed.

#### Scenario: Copy a formatted memo

- **WHEN** the user activates a memo's copy control
- **THEN** the clipboard's plain-text representation is the exact stored Markdown source and its HTML representation preserves the rendered heading, emphasis, list, code, table, and link formatting.

#### Scenario: Rich copy is unavailable

- **WHEN** the clipboard cannot accept an HTML/Markdown item but supports plain text
- **THEN** the system copies the exact Markdown source as plain text and confirms the copy.

#### Scenario: Clipboard access is denied

- **WHEN** both rich and plain clipboard writes fail
- **THEN** the system leaves the memo unchanged and displays a truthful copy-failure message.

### Requirement: Workspace memo comments can be edited

The system SHALL allow the user to enter edit mode for a saved memo, save changed content through the existing project-scoped PATCH route, or cancel without writing. An edit SHALL preserve the comment's tags, pinned state, and `created_at`, persist the Markdown source, and refresh `updated_at`. Empty, non-string, or over-5000-character edits SHALL be rejected without changing the stored row. The route SHALL continue to support existing pin-only PATCH requests.

#### Scenario: Save an edited memo

- **WHEN** the user edits a memo and saves valid Markdown content
- **THEN** the selected project's comment is updated and returned in the refreshed Workspace snapshot with its tags, pinned state, and creation time unchanged and its update time refreshed.

#### Scenario: Cancel an edit

- **WHEN** the user changes a memo and cancels editing
- **THEN** the editor closes and the stored comment remains unchanged.

#### Scenario: Reject invalid edit content

- **WHEN** an edit supplies empty, non-string, or over-limit content
- **THEN** Core returns a validation error and the original comment remains unchanged.

#### Scenario: Preserve pin-only updates

- **WHEN** the existing UI sends a PATCH request containing only `pinned`
- **THEN** Core changes the pin state as before without changing comment content.

### Requirement: Claude Code session auto-resume

The system SHALL let the user register Claude Code Desktop sessions and, after a quota-exhaustion stop whose reset time has passed, send the fixed message "繼續" to the same session at most once per quota event.

#### Scenario: waits until reset
- **WHEN** a registered session's last conversation entry is a rate-limit message with a future reset time
- **THEN** the target state is `waiting` with `reset_at_ms` set and nothing is sent

#### Scenario: single send after reset
- **WHEN** the reset time plus a 90 second buffer has passed and the global and target switches are on
- **THEN** exactly one resume is dispatched and the target becomes `resumed` only after the transcript shows the new user message and no API error reply within a 10 second window (an error written later is not detected and is left for the user to notice)

#### Scenario: uncertainty stops automation
- **WHEN** the send cannot be confirmed, is interrupted, or Claude's first reply is an API error other than a new quota limit
- **THEN** the target becomes `needs_review` and is never retried automatically

#### Scenario: user already continued
- **WHEN** a user entry exists after the quota message
- **THEN** nothing is sent

#### Scenario: picker lists only active sessions, grouped
- **WHEN** the registration picker is loaded
- **THEN** archived and already-registered sessions are omitted, groups are project folders sorted A→Z, and sessions inside a group are newest-created first

#### Scenario: Desktop usage-limit wrap-up counts as stalled
- **WHEN** the transcript holds a `usageLimitNote: wrap_up` note after the last genuine user prompt (Claude then tidied up with a normal reply, no rate_limit line)
- **THEN** the target waits with an estimated reset (note time + 5h, flagged as estimate), the user may bring the send forward with "resume now", and any later genuine user prompt cancels it

#### Scenario: monitoring is visible per session
- **WHEN** the Automation panel lists a target
- **THEN** it shows the last time the background runner checked it, the next planned send time (marked estimated when applicable), and the time and result of the last send

#### Scenario: Background CLI login is checked and warned about
- **WHEN** the background `claude` command's login (separate from Claude Desktop's) is expired
- **THEN** the Automation panel warns the user to run `claude auth login`, the monitoring time of every enabled target keeps updating (including ones needing review), and a due resume is held, not burned, until the login works again

#### Scenario: Quota is probed before the real message is sent
- **WHEN** a stalled Claude Desktop session reaches its planned send time
- **THEN** DevDiary first runs a throwaway, non-persisted one-word request with the cheapest model
- **AND** if that probe reports the quota is still exhausted, the real session is not touched, the target stays waiting until the reset time reported by the probe (or 15 minutes later when none is given), and the panel shows the probe result
- **AND** if the probe succeeds or cannot tell, the single "繼續" is sent as before
- **AND** a send that still meets an exhausted quota is recorded as such, shown in the panel with the cumulative send count, and retried once only after the new reset time (when the quota-error wording is not recognized, it is only recorded as sent-but-unconfirmed and is not retried automatically)

#### Scenario: Probe is isolated and its limits are stated
- **WHEN** the quota probe runs
- **THEN** it uses no tools, no user settings sources (hooks), no MCP servers and no slash commands, and persists nothing
- **AND** it uses the cheapest model, so a limit that applies only to another model (for example a weekly Opus limit) can still be missed; that case falls back to the recorded "send met an exhausted quota" path
- **AND** the outcome of a real send is judged only from entries written after the send moment

### Requirement: Claude Desktop relaunch after a resume round

When the global Claude resume switch and the relaunch switch are both on, the system SHALL quit Claude Desktop gracefully and reopen it at most once per resume round, only after every resume process in that round has ended and the safety checks pass. A round is the set of resumes started since the previous round ended. The system MUST NOT force-quit Claude Desktop, answer its dialogs, or send any message because of a relaunch.

#### Scenario: waits for every resume to finish
- **WHEN** at least one resume process of the round is still alive, or an enabled `waiting` target is planned to be sent within the next 10 minutes
- **THEN** Claude Desktop is not asked to quit

#### Scenario: resume check failed
- **WHEN** the resume check of the same tick failed
- **THEN** no new quit is considered in that tick, while a relaunch already in progress still finishes

#### Scenario: resumes pause during a relaunch
- **WHEN** a quit request was recorded and Claude Desktop has not been reopened or given up on yet
- **THEN** no resume is sent until the relaunch ends, and due resumes are sent on the next tick

#### Scenario: relaunches once when safe
- **WHEN** every resume process of the round has ended, every live Claude Desktop session reports `idle` with no status change in the last 2 minutes, no command is running in a Claude Desktop session or terminal tab, and the Mac has had no keyboard or pointer input for at least 2 minutes
- **THEN** Claude Desktop receives one normal quit request, is reopened after its process has exited, and the result becomes `relaunched`

#### Scenario: unknown means busy
- **WHEN** a session status file of a live process is unreadable, lacks an entrypoint, or a live Claude Desktop session has a status other than `idle`, or the idle time or process list cannot be read
- **THEN** Claude Desktop is not asked to quit and the check is repeated on a later tick

#### Scenario: quit is held back by Claude Desktop
- **WHEN** the original Claude Desktop process is still alive 5 minutes after the quit request
- **THEN** the round ends as `quit_blocked`, the user is notified, and no second quit request, forced termination or reopen is made for that round

#### Scenario: long wait stays silent
- **WHEN** all resumes have finished but the safety checks keep failing, for any length of time
- **THEN** waiting continues without any notification, and the panel shows the reason

#### Scenario: relaunch is unnecessary
- **WHEN** all resumes have finished and Claude Desktop is not running, or its current process started after the last resume was seen finished
- **THEN** the round ends as `not_running` or `already_restarted` without starting or quitting Claude Desktop

#### Scenario: completion cannot be proved
- **WHEN** the process number or start time of an accepted resume was not recorded
- **THEN** the round ends as `unverified` without a relaunch once its other resumes have finished, and the user is notified

#### Scenario: runner restarts during a relaunch
- **WHEN** the background runner stops after the quit request was recorded and starts again
- **THEN** it continues from the recorded step, never sends a second quit request, and reopens Claude Desktop if the original process has exited and no new one is running

#### Scenario: reopen fails
- **WHEN** Claude Desktop is not running after 3 reopen attempts made on separate ticks
- **THEN** the round ends as `reopen_failed` and the user is notified to open it manually

#### Scenario: switched off
- **WHEN** either switch is turned off before the quit request
- **THEN** the pending round is discarded immediately, even if the switch is turned on again before the next check, and Claude Desktop is left alone; a relaunch whose quit request was already recorded still finishes reopening

#### Scenario: status is visible
- **WHEN** the Claude resume panel is loaded
- **THEN** it shows the relaunch switch, the current step and waiting reason, the last result with its time, and a note that Remote Control must be reconnected by the user after a relaunch

#### Scenario: invalid setting
- **WHEN** `PATCH /api/claude/session-resume` receives anything other than exactly one boolean field named `enabled` or `relaunch_desktop`
- **THEN** it returns 400 `invalid_claude_global_patch` and changes nothing

### Requirement: Worktree activity belongs to the main project

The system SHALL persist every linked worktree path it observes for a tracked repository and SHALL count supported CLI sessions run in a persisted or currently registered worktree path toward that repository, including after the worktree is removed. Sessions under `<root>/.claude/worktrees/` SHALL be counted even if the worktree was never observed. A worktree created and removed elsewhere between two scans is not recoverable. Project documents SHALL be read from the main working directory only.

#### Scenario: Worktree removed after it was observed

- **WHEN** a scan has observed a worktree and the worktree is later removed
- **THEN** a later scan still attributes its sessions to the main repository.

### Requirement: Existing worktree records are consolidated

When a previously tracked linked-worktree project row resolves to a tracked main project, the system SHALL in one transaction move its sessions, comments and progress items, add its token usage to the main project's matching date, agent and model rows, and move its daily diaries and project summary only where the main project has none. Work turns follow their sessions, and stored commit records move once to the main project. When both rows have an item for the same OpenSpec change, the two items SHALL be merged and the main project's user decision kept; if only the worktree item has a user decision, that decision SHALL be kept. Legacy Kanban cards, a conflicting diary or summary, and project documents SHALL remain unchanged on the hidden row. Consolidation SHALL be idempotent and SHALL NOT delete project rows. A row whose main project cannot be resolved SHALL remain unchanged.

#### Scenario: History moves once

- **WHEN** discovery runs twice over a tracked worktree row with sessions and token usage
- **THEN** the main project holds those sessions and the summed token usage exactly once.

#### Scenario: Conflicting diary is preserved

- **WHEN** both rows have a diary for the same date
- **THEN** the main project's diary is unchanged and the worktree diary is not deleted.

### Requirement: Git snapshot covers linked worktrees

The main project's Git snapshot SHALL report the uncommitted working-tree status of each linked worktree and SHALL draw recent commits from the main working directory and every linked worktree head, newest first, without mutating any repository.

#### Scenario: Unmerged and uncommitted worktree work is visible

- **WHEN** a worktree has a commit that is not on the main branch and an untracked file
- **THEN** the snapshot lists that commit and reports that worktree as having untracked changes.

### Requirement: Token usage is counted once

The system SHALL count each model response's tokens exactly once per project. `token_input`, `token_cached`, `token_output` and `token_reasoning` SHALL be disjoint parts whose sum is `token_total`.

#### Scenario: Claude Code repeats one response over several rows or files

- **WHEN** several transcript rows, in one file or in several files of the same project, carry the same `message.id`
- **THEN** that response counts once, using the largest value reported for each usage field, and belongs to the session that started first (ties resolved by session id).

#### Scenario: Codex reports cached and reasoning tokens inside input and output

- **WHEN** Codex reports `cached_input_tokens` within `input_tokens` and `reasoning_output_tokens` within `output_tokens`
- **THEN** the stored total equals input plus output as reported, with cached and reasoning tokens moved out of the input and output parts.

#### Scenario: Codex transcript starts with inherited history

- **WHEN** a forked or continued transcript begins with usage events replayed from earlier work, or with a running total that already includes it
- **THEN** only the usage added by that transcript itself is counted.

#### Scenario: Codex rewrote a transcript with one timestamp

- **WHEN** all rows of a transcript carry the same time although the work happened later
- **THEN** usage is still counted, except events copied from the parent of a fork.

#### Scenario: Codex running total restarts

- **WHEN** the running total drops inside one transcript
- **THEN** usage before and after the drop are both counted.

#### Scenario: One Codex session spans several transcripts

- **WHEN** several transcripts carry the same session id
- **THEN** their own usage is summed into that one session, and a transcript stored in more than one place or form counts once.

### Requirement: Recorded token history is restated to the same accounting

On upgrade the system SHALL restate the token counters of every existing Claude Code and Codex session once, atomically with the schema version, keep the previous counters, and mark the restated values as estimated until the raw transcript is read again.

#### Scenario: Raw transcript still exists

- **WHEN** a later scan reads the transcript of a session marked estimated
- **THEN** the measured counters replace the estimate even when they are smaller or zero, and the session is marked measured.

#### Scenario: Raw transcript no longer exists

- **WHEN** the transcript was already removed by the coding agent
- **THEN** the session keeps the estimate and stays marked estimated.

#### Scenario: Measured session is scanned again

- **WHEN** a session is already measured and a scan finds fewer tokens, for example because a transcript was removed
- **THEN** the recorded counters are not reduced.

#### Scenario: Shared response changes owner

- **WHEN** a response shared by several measured sessions is assigned to another of them
- **THEN** both sessions are updated and the response still counts once.

#### Scenario: Transcript cannot be read

- **WHEN** reading a transcript fails
- **THEN** the failure is not remembered and the next scan reads it again.

#### Scenario: Daily usage matches sessions

- **WHEN** the upgrade or a scan changes session counters
- **THEN** `token_usage` for each affected project and agent equals the sum of its sessions by Taipei date and model, and usage rows of an agent without any session in that project are left untouched.

#### Scenario: Upgrade is interrupted

- **WHEN** the upgrade fails before it commits
- **THEN** counters, usage rows and schema version are all unchanged, and the next start performs the restatement exactly once.

### Requirement: Development diary surfaces are removed

The system SHALL NOT show, generate, edit or export per-project summaries or date diaries, and SHALL NOT call an AI provider to produce them. The project page SHALL NOT have a diary tab or an AI summary status card. Settings SHALL NOT offer the project-diary or date-diary prompt, their scheduler results or the daily Markdown export, and SHALL label the retained agent choice "AI Agent". Stored `project_summaries` and `project_daily_diaries` rows SHALL be kept unchanged, except that worktree consolidation MAY still move them, and SHALL remain in the redacted backup. The home-page AI summary, project progress, the daily schedule and the look-back SHALL keep working.

#### Scenario: Project page

- **WHEN** the user opens a project that has stored diaries
- **THEN** there is no diary tab and no AI summary status card, and the stored rows are unchanged.

#### Scenario: Daily run with active projects

- **WHEN** a daily run targets a date with active projects and AI enabled
- **THEN** progress is refreshed, one home-page summary is produced, the look-back follows its own rules, and no project-summary or date-diary provider call or row write happens.

#### Scenario: Removed endpoints

- **WHEN** a client calls a former diary, project-summary or daily-export endpoint
- **THEN** Core answers not found and writes nothing.

#### Scenario: Full backup keeps old diaries

- **WHEN** the user requests the redacted backup
- **THEN** previously stored summaries and diaries are included with the same redaction as before.

### Requirement: Antigravity authentication failure suppresses repeated CLI calls

The system SHALL classify Antigravity authentication failures consistently in the generic failure classifier and the Antigravity CLI error constructor, including the existing `not logged in` wording and explicit Antigravity authentication markers. Quota markers MUST retain precedence. A classified failure from either the scheduler preflight or any provider invocation is a per-run circuit break: the system MUST suppress every later Antigravity CLI invocation in that scheduler run and place the shared session gate into its configured authentication cooldown. Daily highlights SHALL retain their existing safe fallback behavior. The system MUST NOT persist or log raw provider output or credentials as part of this decision.

#### Scenario: Authentication fails after a healthy preflight

- **WHEN** an Antigravity generation call returns a classified authentication failure after the preflight succeeded
- **THEN** later scheduler surfaces use safe fallback without starting another `agy` process, and the session gate suppresses probes during cooldown

#### Scenario: Generic not-logged-in wording is classified consistently

- **WHEN** Antigravity output contains the existing `not logged in` wording, regardless of case or whether it appears in stdout or stderr
- **THEN** both failure classification paths return the authentication category, and any surfaced diagnostic contains only fixed safe text

#### Scenario: Quota or timeout is not an authentication failure

- **WHEN** an Antigravity call reports quota exhaustion, a timeout without a recognized captured authentication diagnostic, empty output, or an unrelated provider error
- **THEN** the auth circuit is not opened, and the existing category-specific handling remains in effect

#### Scenario: A captured authentication diagnostic takes precedence over a process timeout

- **WHEN** the Antigravity child process times out after a recognized authentication diagnostic has been captured from stdout or stderr
- **THEN** the failure is classified as authentication, the per-run latch and shared cooldown are updated exactly once, and the surfaced error contains only fixed safe text
- **AND** when no recognized authentication diagnostic was captured, the failure remains a timeout; a captured quota diagnostic retains quota precedence

#### Scenario: Caller cancellation does not open the authentication circuit

- **WHEN** the scheduler aborts an Antigravity child process while stopping or cancelling the current operation
- **THEN** the auth circuit is not opened, even if earlier captured output contains a login message

#### Scenario: A separate gate remains isolated

- **WHEN** one `AntigravitySessionGate` records an authentication failure
- **THEN** another independently constructed gate does not inherit that state

## Data Contracts

- **Settings source of truth:** Core settings snapshot returned by `GET /api/settings`; updates use structured `PATCH /api/settings`, with targeted canonical executable/activity-root writes where required by the probe contract.
- **Project and activity entities:** app-owned `projects`, `sessions`, `token_usage`, `daily_logs`, `comments`, `progress_*` tables, legacy `kanban_cards` (kept, not shown), `project_docs`, and `log_file_scan_cache` records. Project `tracking_status` is `active`, `idle`, or `paused`; legacy Kanban `status` is `todo`, `in_progress`, or `done`.
- **Snapshots:** `/api/dashboard` and `/api/projects/:id` are the read models consumed by React. Git snapshots contain branch, worktree, upstream, commit, and diff summaries and are read-only.
- **Runtime contract:** `/api/health` exposes contract version, capabilities, loopback runtime identity, and stale/unreachable state. The runtime manifest contains only the information needed to resolve a loopback port and process ownership.
- **Exports:** there is no daily Markdown export; `/api/exports/backup` returns a redacted structured bundle with `kind: devdiary-redacted-backup`.
- **Compatibility:** older settings values are normalized at read time where explicitly supported; stale Core route/capability mismatches are surfaced as restart/runtime guidance rather than silently treated as provider failures.

## Error and Recovery Behavior

- Empty configured roots, missing providers, malformed JSONL, unreadable files, symlink escape/cycle, missing runtime manifests, dead owner PIDs, unavailable Core, stale route versions, provider timeout, and SQLite busy conditions are represented as warnings, failed checks, or deterministic user-facing errors.
- Scan identity and cache operations are idempotent. A repeated scan does not duplicate stable sessions or overwrite a user decision on a progress item.
- UI startup retries transient Core-load failures but does not retry validation failures indefinitely. Stored comments and progress remain readable when an AI provider fails.
- Scheduler preflight separates Core health, scheduler settings, agent detection, and scan-provider readiness; Run now reports the layered outcome.
- Cancellation and explicit user rejection do not overwrite an existing saved draft. The background runner delays its first scan to avoid startup SQLite contention and follows persisted settings thereafter.

## Security and Privacy

- Project paths, agent logs, Git metadata, and app database data remain local by default. Only explicitly configured roots are scanned, and project access is read-only.
- Path-like inputs are normalized and constrained to configured roots; symlink escapes and cycles are rejected or warned. Custom-agent probes use safe argument arrays and bounded non-mutating execution.
- The UI never receives raw SQLite dumps, secret-like export values, or private path presets. Exports and diagnostics use redaction and presence/status summaries.
- Git inspection must never run mutating commands. User writes are limited to app-owned records and are not propagated into project files.
- The current contract does not claim production authentication, multi-user authorization, cloud RLS, or remote data deletion.

## Verification Mapping

| Requirement | Automated test | Runtime / manual evidence |
|---|---|---|
| Core-owned local data boundary | `src/api/coreFetch.test.js`, `src/api/projects.test.js` | local API/UI smoke from the repository release history |
| Persisted settings and safe agent configuration | `core/test/settings.test.ts`, `core/test/agentDetection.test.ts`, `core/test/customAgents.test.ts`, `src/api/settings.test.js` | Settings and agent controls were verified in the legacy review records |
| Read-only scan and project discovery | `core/test/scans.test.ts`, `core/test/cliLogParser.test.ts`, `core/test/projectDiscovery.test.ts` | CLI parser and configured-root scan evidence in legacy Delta/review records |
| Stable scan identity and historical cache | `core/test/logFileScanCache.test.ts`, `core/test/scans.test.ts` | legacy scan-history smoke recorded 129 sessions without warnings |
| Dashboard reflects persisted Core data | `core/test/dashboard.test.ts`, `src/api/dashboard.test.js` | Dashboard localhost and RWD evidence recorded in legacy review records |
| Workspace read and app-owned write paths | `core/test/projects.test.ts`, `core/test/projectWrites.test.ts`, `core/test/gitStatus.test.ts`, `src/api/appShell.test.js` | Workspace/browser evidence recorded in legacy review records |
| Development diary surfaces are removed | `core/test/diaryRemoval.test.ts` | isolated black-box QA with a temporary database (`doc/test/remove-dev-diary-qa-report.md`) |
| Scheduler and runtime lifecycle are fail-safe | `core/test/dailyScheduler.test.ts`, `core/test/runtimeManifest.test.ts`, `core/test/runtimePort.test.ts`, `core/test/backgroundRunner.test.ts`, `src/api/devCoreTarget.test.js`, `src/api/settings.test.js` | packaged release and runtime-manifest QA recorded in legacy review records |
| Redacted exports and privacy boundary | `core/test/exports.test.ts`, `src/api/settings.test.js` | export artifact/redaction checks recorded in legacy review records |
| Packaging and desktop startup boundary | `core/test/runtimeHealth.test.ts`, `src/api/coreFetch.test.js` | macOS package/Finder/manual-approval evidence is historical release evidence; long-duration soak remains deferred |
| Claude Desktop relaunch after a resume round | `core/test/claudeDesktopRelaunch.test.ts`, `core/test/claudeSessionResume.test.ts`, `core/test/claudeSessionResumeApi.test.ts`, `src/api/claudeResume.test.js` | read-only detector check and isolated panel rendering (`doc/test/claude-desktop-auto-relaunch.md`); no real relaunch yet |
| Linked worktree attribution, record consolidation and Git snapshot | `core/test/gitWorktreeProjects.test.ts`, `core/test/gitStatus.test.ts` | database-copy reconciliation (totals unchanged, repeat run identical) and isolated Git tab preview, 2026-12-13 |
| Antigravity authentication failure suppresses repeated CLI calls | `core/test/antigravitySession.test.ts`, `core/test/diaryAgent.test.ts`, `core/test/dailyScheduler.test.ts` | isolated fake-CLI black-box QA; not verified on the installed app, a real login or a natural schedule |

## Open Questions

None for the migrated current contract. Deferred hardening is intentionally recorded in `docs/specs/MASTER.md` and `docs/specs/legacy/MIGRATION-MAP.md`; it is not silently promoted to current behavior.
