# Delta Spec: Focused Codex monitor reliability

## 中文摘要

逐筆顯示背景確認，並安全恢復日常服務。

## Baseline

Capability `add-codex-desktop-auto-resume` in `openspec/specs/add-codex-desktop-auto-resume/spec.md`.

## Impacted Readers and Writers

Background runner writes observations; Core API validates and reads them; Automation UI presents the result. The managed LaunchAgent and its installation code remain responsible for worker lifecycle.

## Compatibility and Migration

Keep the current registration database and existing dispatch safety contract. Old clients can ignore new status fields; missing proof is unknown. No automatic removal of other jobs.

## Verification Mapping

The test plan in `doc/test/focused-codex-monitor-reliability.md` covers exact target identity, stale or absent worker, recovery, and in-flight dispatch.

## Open Questions

Exact watchdog mechanics and observation schema require design and independent review.

## ADDED Requirements

### Requirement: Per-target background monitoring is honestly reported

The foreground SHALL report a target as recently monitored only after the background worker successfully checks the exact current enabled registration, with a recent observation from the live worker using the active database. Registration success, an unrelated target observation, a stale or missing heartbeat, and an outdated registration revision MUST NOT be displayed as successful monitoring. Pending, paused, failed and unknown states SHALL be distinguishable. Observations SHALL NOT authorize a queue dispatch.

#### Scenario: Target registered while service is offline
- **WHEN** a target is registered while the background worker is absent
- **THEN** it is shown as unconfirmed and not as monitoring.

#### Scenario: Background confirms the exact registration
- **WHEN** a live worker checks the current registration successfully
- **THEN** the target may show a recent monitoring confirmation while that proof remains current.

#### Scenario: Observation becomes stale or registration changes
- **WHEN** the worker stops, the observation expires, or the registration changes
- **THEN** the previous observation cannot show the target as currently monitored.

### Requirement: Ordinary background availability is restored safely

The application SHALL use its existing managed background service and attempt safe ordinary recovery when needed. It SHALL preserve registered targets and dispatch history, SHALL NOT remove other background services automatically, and MUST NOT start a replacement while the previous worker or an in-flight dispatch is not safely drained. Failure or unverified recovery SHALL be visible instead of reported as success. Existing evidence consumption, lease and unknown-outcome protections remain in force.

#### Scenario: Managed worker exits normally or crashes
- **WHEN** the managed service is loaded and its worker exits
- **THEN** the existing service manager may restart it and the foreground reports pending until a fresh target check occurs.

#### Scenario: Service replacement cannot establish drain
- **WHEN** a prior worker or dispatch cannot be confirmed stopped
- **THEN** replacement stops visibly without an additional dispatch or deletion of other services.
