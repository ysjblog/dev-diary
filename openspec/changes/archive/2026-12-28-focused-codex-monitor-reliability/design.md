# Technical Design: Focused Codex monitor reliability

## 中文摘要

沿用現有資料及背景服務，顯示逐任務的最近確認，並於安全情況下恢復服務。

## Context

The existing runner periodically writes a database-bound heartbeat after its engine tick, but the UI currently treats that global heartbeat as evidence for every target, including registrations made after the tick. The bundled LaunchAgent has KeepAlive; installation also replaces the existing job and currently attempts legacy cleanup. In-flight queue requests have existing lease and unknown-outcome quarantine rules that must be retained.

## Goals / Non-Goals

Goals: show fresh per-target checks, distinguish pending and failed monitoring, restore a missing ordinary service where safely possible, and avoid starting concurrent workers or replaying uncertain dispatches. Non-goals: cross-account adversarial isolation on ownership-disabled volumes, hard guarantees against sudden power loss, automatic deletion of legacy jobs, historical quota replay, or replacing the main database.

## Decisions

- Reuse the existing LaunchAgent and keep its KeepAlive behavior. Check the exact managed service; do not remove other services. When startup fails, show an actionable failure rather than claim success. An operation that would overlap a still-running or unidentified old worker stops visibly.
- A worker records a successful target observation only after the engine has checked that exact enabled registration. Bind it to the current registration identity and revision, worker PID/start identity, database identity and completion time; readers require a live matching worker and a recent timestamp. A newly registered, changed, paused, missing, failed, stale or unconfirmed target is not shown as monitoring. Persisted observations never authorize dispatch.
- A bounded ordinary recovery attempt must not interrupt a claimed or in-flight continuation; unknown completion retains the existing quarantine, not a retry. A process death is handled by launchd KeepAlive where available. Foreground and service errors remain visible.
- Use the existing SQLite and filesystem behavior. `noowners` cross-account tampering and interrupted-storage durability remain explicit limitations, not grounds for claiming complete protection. Do not silently weaken existing lease, input validation, or no-duplicate safeguards.

## Risks / Trade-offs

A successful check and live worker describe recent evidence, not a guarantee of future availability or eventual Codex execution. Without a separate always-running supervisor, a completely unloaded job may need the app to reopen or the user to retry. Safe handover from installed older code needs an actual process-drain check; a `launchctl` unload alone does not prove child termination. Live validation must use isolated targets unless specifically authorized, and must never replay production evidence.

## Runtime Path and Data Flow

Registration persists in the existing SQLite repository. The background engine checks enabled targets, then records a per-target observation. The Core API validates observations against the active registration and worker before returning safe status to the UI.

## Contract Inventory

Existing settings response carries `codex_desktop_resume`, `revision`, `targets`, and `monitor_last_tick_ms`. The exact new observation shape and storage remain to be designed and reviewed.

## Execution Order and Failure Recovery

Preserve the active dispatch lease, establish the old worker is stopped before replacing it, and start a replacement only when safe. On uncertainty retain attention; never replay a possibly accepted dispatch.

## Security and Privacy

Use only the exact app-owned service definition. Never pass user input to shell or expose task identifiers and paths in diagnostic UI. Existing queue authorization and lease protections remain unchanged. Cross-account access on ownership-disabled mounts is deferred and explicitly unproven.

## Migration and Rollback

No database migration or automatic legacy-service cleanup. Preserve existing registrations and history. Retain a rollback copy before installing any candidate.

## Open Questions

The ordinary recovery boundary and watchdog contract are specified below; implementation and independent runtime testing remain required.

## Focused watchdog design candidate

Provision a second DevDiary-owned LaunchAgent with `StartInterval` and `RunAtLoad` to inspect only the exact managed background job. It never stops or removes a job, signals a process, or sends a continuation. A loaded job is not proof of a live worker. An absent job may be bootstrapped only under the concrete ordinary recovery and reconciliation rules below. Invalid definitions, disabled state, uncertain identity or an unknown old worker require attention. Its own absence is shown as unknown rather than a recovery guarantee.

The watchdog's own registration is installed or repaired from the GUI only after validating the candidate and preserving rollback material. Both jobs are validated by their exact label, source location and app bundle path; a conflicting loaded job is not replaced. Do not treat an empty `launchctl print` failure as absence unless its explicit result is recognized. Legacy jobs are neither cleaned nor booted out. The real installed wrapper uses a bash parent and Node child, so merely confirming `bootout` of the label is insufficient to establish worker drain. Inventory the exact runner and child process identities and existing lock; unknown or active means no replacement. Do not kill a process solely because its path resembles the app.

The concrete rules below replace this initial sketch. A stale PID alone does not establish that a detached dispatch child is absent; an unknown process remains attention. The lease-reconciliation exception below does not release a lease or permit a new dispatch.

## Target observation contract candidate

Use a single versioned, bounded JSON snapshot in the existing app-data directory, atomically renamed after writing a same-directory unique temporary file. The background worker writes it; the Core only reads it. Each entry contains a target digest, a fingerprint of the current immutable registration fields and global revision, `checked_at_ms`, and `success` or `failed`. The envelope contains the active database path digest, worker PID, worker process start identity and write time. No session content, target display name, raw errors or credentials appear in the file. At each target check capture the current fingerprint; after the actual engine validation, query it again and publish `success` only if unchanged, still enabled and global monitoring enabled. Otherwise delete or mark the entry unconfirmed. After a failed check publish `failed`; unresolved or interrupted checks do not publish success. Retain only a bounded latest entry per currently registered target, retain old entries for at most the UI freshness window, and clear the in-memory map on worker restart. Observation write failure must not prevent the existing engine dispatch safeguards and produces unknown rather than fresh status.

On a settings read, Core reads the bounded snapshot, checks the active DB digest, live PID and process start identity, sane non-future times within 180 seconds, snapshot version and target's current registration fingerprint and global revision. Only an exact success is `recently monitored`; target absence, mismatches, future or stale timestamps, invalid file, a missing process, reader error or a worker replacement produce unknown. A targeted `failed` result produces a clear failure, not monitoring. Persisted target dispatch state remains separately visible. The response exposes only a small enum and check time. A settings change between snapshot and lookup must be handled by a consistent SQLite read or recheck before returning; a response must not turn an old entry into a current success. Frontend polling and asynchronous responses must discard obsolete earlier requests; on disconnect clear current evidence while retaining any explicitly historical outcome.

An observation can establish only that the target was checked recently, not that an eventual dispatch or provider response will succeed. Test identity changes, changed revision during a check, file corruption, PID reuse, timestamp rollback, multiple targets, a target skipped due to a prior dispatch, failed checks, pause/re-enable and refresh races. The worker's existing heartbeat is insufficient on its own and cannot fill missing per-target observations.

## Current host probe

A read-only probe on 2026-11-02 found the managed background job loaded with a launcher parent and a distinct Node worker child. `launchctl print` of an invented absent service returned a failure and `Could not find service`; `print-disabled` listed both the current and an older DevDiary label as enabled. Enabled does not establish loaded or running. This observation requires the new design to distinguish loaded state and active processes, and not delete or disable the older label implicitly. Exact error parsing must tolerate unsupported or localized output by returning unknown.

## Early review findings to resolve

The early independent review identified two ordinary failure cases that the candidate must address before it can be accepted:

1. A loaded launchd job is not proof that the actual Node worker is alive: the launcher and worker are separate processes. KeepAlive can only recover what launchd observes. The watchdog must separately check a recent database-bound worker heartbeat and the corresponding worker identity, including PID/start identity and parent/service relationship. A loaded job with stale or invalid worker proof is `attention` or `recovering`, never healthy. Automatic restart may be attempted only with proven process and dispatch drain; otherwise show an actionable failure. Tests must include a live parent with a dead or wedged child and a stalled engine tick.
2. The watchdog itself needs an independently readable bounded status: version, timestamp, checker state, and sanitized reason, written only after it checks the managed service. Core must check that this result is fresh and that the watchdog's exact job is loaded/enabled; missing or stale status displays recovery unavailable/unknown separately from the worker's last successful target check. Neither a fresh worker heartbeat nor an old watchdog file alone proves future auto-recovery. These checks must not require user data in logs or send any continuation.

The concrete rules below supersede the earlier sketch; required contract review and runtime testing remain prerequisites to installation. The old separate DevDiary label is enabled in launchd's disabled-state map but a fresh `launchctl print` says it is not currently loaded; enabled is not proof of an active service.

## Ordinary recovery boundary

The watchdog serializes with the current GUI installer through a shared advisory service lock. It must never call `bootout` or `kickstart -k` on a loaded service merely because a heartbeat is stale: the child may still be working. A loaded but unhealthy worker produces `attention` with no disruptive restart until a separate reviewed drain method exists. If launchd says the job is absent, the watchdog checks the exact known runner and child process inventory and existing lock: any live or ambiguous old runner or live or unverified dispatch process means attention and no bootstrap. If all checks are clear, it bootstraps the previously validated exact owned plist once; concurrent watchdog/GUI recovery is serialized, and after any result it reads back the exact loaded service. A failed bootstrap produces a sanitized error and bounded retries no faster than the watchdog interval, with at most three attempts per ten minutes, after which it remains in attention until a new verified foreground retry. This is an ordinary availability goal, not an unconditional guarantee; a loaded hung worker or unknown state remains visibly unresolved. Keep existing persisted dispatch leases and never release them merely to recover the service.

The GUI installer and new watchdog acquire the same advisory lock before checking, replacing or bootstrapping the managed job. Installation from an older version requires a separate verified drain before replacing its currently running worker; the older installer does not participate in this new lock, so an open older GUI is an explicit conflict rather than proof of exclusion. The first rollout must check this condition and cannot rely on the new protocol being honored by the old binary. No automatic uninstall or cleanup of another label is part of rollout.

The watcher status is a bounded atomically replaced document under the current app-data path, with version, checker time, `checking|ready|recovering|attention`, and a small allowlisted reason. It is advisory only and never grants dispatch authority. The GUI reads it only with a current exact watcher LaunchAgent loaded/enabled check. `ready` requires that exact watcher job remain loaded and a fresh successful checker result no older than two scheduled intervals; absent, malformed, future, stale, disabled or unverifiable data is unknown. The worker's per-target recent-check indicator and this separate automatic-recovery indicator are both displayed; neither can stand in for the other. A vanished watcher leaves recent target checks accurately historical until they expire, and the recovery indicator becomes unknown immediately on foreground refresh.

## Concrete watchdog and status rules for review

The watchdog runs the signed application executable in a fixed watchdog mode every 60 seconds under launchd; its plist has a distinct fixed DevDiary label and fixed argument vector, no shell interpolation, and uses the same bundled executable as the GUI. The GUI creates and validates this plist at installation. The watchdog uses an exclusive nonblocking advisory lock on a fixed app-owned control file also held by the GUI's installer; contention is `checking`, not authorization to mutate. It verifies the main service's exact fixed label and installed source path, checks `launchctl print-disabled` under the current GUI domain with a fixed C locale, and separately checks `launchctl print`. Only the known explicit not-found result means absent; unknown output or failed identity checks mean attention. `disabled` is not silently overridden. Matching a label alone never authorizes replacement of a different source.

For an absent job, examine the existing `background-runner.lock` PID and inventory the known packaged runner command, preserving every active or ambiguous process as a blocker; compare the active database's existing resume lease and quarantine state. If the old runner is live or its identity is ambiguous, or dispatch process identity cannot be established, do nothing and publish attention. An active lease is not treated as an ordinary clean startup; it remains attention in this delivery, with the possible future reconciliation-only exception described below. If clear, under the lock atomically record an attempt timestamp to a bounded 3-entry local retry file before calling `launchctl bootstrap` on the verified existing registration. Entries older than ten minutes are pruned; malformed state, backward clock, write failure or lock contention must not be treated as empty. Bootstrap is limited to three recorded attempts per ten minutes. If three are exhausted, publish attention until the user requests a verified foreground retry; foreground retry may clear the budget only while holding the same service lock and after repeating the same safe checks. After a bootstrap, check the exact source and loaded state; a fresh live worker observation is separately required before showing any target as monitored. Under abrupt power loss the file-system durability of the retry record is best effort; this limitation is deferred as agreed, while duplicate-dispatch lease and unknown-outcome rules remain intact.

A watchdog process writes its `version=1` status to a same-directory temporary regular file then atomically renames it. Allowed checker states are `checking`, `ready`, `recovering`, `attention` and allowlisted reasons are `service_missing`, `service_disabled`, `service_identity_unknown`, `worker_unconfirmed`, `old_worker_unconfirmed`, `dispatch_in_progress`, `recovery_exhausted`, and `recovery_failed`. Unknown or malformed reasons map to a generic error. `ready` means the watcher completed its check and the exact service is loaded, not that targets have been checked. GUI calls a fixed native status reader that checks watcher label, exact source, enabled state and status freshness (120 seconds maximum) and returns only the enum, time and sanitized reason. A missing watcher cannot be reported as ready, even if the persisted file is recent. The UI shows the watcher state independently of each target's worker-check status. Fixed native commands have bounded time/output and use no untrusted shell text.

## Existing legacy cleanup call

The baseline installer invokes `cleanup_legacy_background_launch_agents` after installation, and that function can boot out and delete legacy registrations. Implementation MUST remove that invocation from all normal installation and recovery paths. An old label may be inspected for conflict but never stopped, disabled, deleted or rewritten as a side effect. The rollout test must assert the cleanup callback is not called and that an unrelated/legacy registration remains unchanged. If an old worker is actually running or cannot be identified, report attention instead of assuming the old label is safe to remove.

## Deferred: expired dispatch lease reconciliation after a worker crash

This first delivery does not implement automatic reconciliation-only startup. If the old worker dies with an active lease and its exact dispatch outcome cannot be established, the watchdog stays in attention, does not bootstrap another worker or send another message, and the UI tells the user to inspect the task. Automatic reconciliation is a follow-up, as requested for less common failure conditions.

The initial draft blocked all worker startup while any lease existed, which would prevent the existing engine from converting an expired claim into quarantine. A future implementation may, when the managed job is absent, bootstrap a replacement in **reconciliation-only** mode if the old runner and its recorded queue/open process group are independently confirmed absent and the lease identity remains readable and unchanged. Before bootstrapping, persist a reconciliation-only fence in the existing database under an immediate transaction and the service lock. The replacement runner must check this fence before starting timers or normal monitoring; it clears nothing and stays in reconciliation-only mode while the fence exists. A mismatch or missing/invalid fence after a reconciler launch stops visibly. This mode permits only the existing atomic expired-lease transition to `previous_dispatch_outcome_unknown`; it must not claim new evidence, clear a lease, release quarantine or dispatch any message. An unexpired lease remains unchanged and is checked later. Existing evidence and high-watermark are preserved. The watchdog and UI display attention while a lease or quarantine remains. If process identity, absence, lease identity or state cannot be proved, no bootstrap occurs and attention is shown; no signal or forced unlock is used. Once quarantine exists, only an independently verified authorized resolution of the existing contract can clear it. As the existing code may not persist enough process-group identity to prove absence after a crash, that case remains attention without bootstrap; the implementation must not invent missing identity or automatically clear the lease. Tests cover expired and unexpired leases, old child still alive, unknown process identity, repeated watchdog invocations and restart between reconciliation steps.
