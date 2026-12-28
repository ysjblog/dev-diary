# Change Proposal: Focused Codex monitor reliability

## 中文摘要

修復逐任務監看狀態與日常背景恢復；額度到期後註冊另案處理。

## Why

Registered targets can appear monitored even when the background service is missing or has not processed the target. The user wants the existing background service and database retained, truthful foreground status, and recovery from ordinary service failure. Post-exhaustion registration is a separate follow-up and is not authorized by this change to replay historical events.

## What Changes

- Bind each displayed target observation to a successful background check of its current registration and a recent live worker heartbeat.
- Ensure ordinary service startup and recovery use the existing LaunchAgent and do not remove unrelated or legacy services automatically.
- Stop safely when a previous worker or an in-flight dispatch cannot be verified as drained; preserve existing no-replay and lease behavior.
- Record stronger disk-ownership and sudden-power-loss assurance as deferred limits, without changing the existing storage volume.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `add-codex-desktop-auto-resume`: truthful per-target monitoring and ordinary background service recovery.

## Impact

Background runner, service installation, local settings API and Automation UI; local LaunchAgent operations and existing Codex queue dispatch. No automatic deletion of old services, database migration, or historic quota replay.

## Scope

Existing managed LaunchAgent, worker monitoring and status UI.

## Non-Goals

Disk migration, automatic cleanup of unrelated services and historical event replay.

## Risks

Service handover can overlap dispatch if prior workers are not drained; existing lease and no-replay protections remain mandatory.

## Open Questions

Determine the minimal independent watchdog design and its safe exact-service identity checks before implementation.
