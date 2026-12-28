---
openspec_level: o3
template_version: owner-workflow/v1
change: antigravity-auth-failure-latch
reasons: auth_authorization, credentials_secrets
---
# Delta Spec: antigravity-auth-failure-latch

## 中文摘要

DevDiary 的每日排程在任何一次 Antigravity 認證失敗後，必須停止同一輪及冷卻時間內的後續 `agy` 呼叫；quota、timeout 等其他失敗不能被誤當成認證失效。fallback 保留，token 仍由使用者的 CLI 管理。

## Baseline

Capability `dev-diary-macos-app`, current requirement `Scheduler and runtime lifecycle are fail-safe` in `openspec/specs/dev-diary-macos-app/spec.md`.

## Impacted Readers and Writers

| Contract | Writer | Reader / consumer |
|---|---|---|
| Antigravity failure category and scheduler run context | `core/src/services/diaryAgent.ts`, `core/src/services/antigravitySession.ts` | `core/src/services/dailyScheduler.ts`, `core/src/services/kanbanAiSuggestions.ts` |
| Suppression and cooldown state | `core/src/services/antigravitySession.ts`, `core/src/services/dailyScheduler.ts` | Antigravity prompt runner and all scheduler provider surfaces |

## Compatibility and Migration

No database migration or settings change. Existing scheduler fallback content and telemetry shape remain compatible; raw CLI output remains excluded. Non-Antigravity providers and separate gate instances are unaffected.

## Verification Mapping

| Requirement | Automated test | Runtime / manual evidence |
|---|---|---|
| Antigravity authentication failure suppresses repeated CLI calls | `core/test/antigravitySession.test.ts`, `core/test/diaryAgent.test.ts`, `core/test/dailyScheduler.test.ts` | Isolated fake-CLI API smoke and independent black-box QA |

## Open Questions

None.

## ADDED Requirements

### Requirement: Antigravity authentication failure suppresses repeated CLI calls

The system SHALL classify Antigravity authentication failures consistently in the generic failure classifier and the Antigravity CLI error constructor, including the existing `not logged in` wording and explicit Antigravity authentication markers. Quota markers MUST retain precedence. A classified failure from either the scheduler preflight or any provider invocation is a per-run circuit break: the system MUST suppress every later Antigravity CLI invocation in that scheduler run and place the shared session gate into its configured authentication cooldown. Project summaries, daily diary entries, daily highlights, and Kanban AI suggestions SHALL retain their existing safe fallback behavior. The system MUST NOT persist or log raw provider output or credentials as part of this decision.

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
