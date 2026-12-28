---
openspec_level: o3
template_version: owner-workflow/v1
change: antigravity-auth-failure-latch
reasons: auth_authorization, credentials_secrets
---
# Implementation Tasks: antigravity-auth-failure-latch

## 中文摘要

先完成規格審查與 Level 4 案例，再以假 CLI 驗證認證失效的排程狀態、fallback 與不重複呼叫；最後完成安全審查、隔離 QA 與程式差異檢查。

## Requirement Traceability

- `Antigravity authentication failure suppresses repeated CLI calls` -> tasks 2.1-2.4 and 3.1-3.3.

## 1. O3 Review and Test Plan

- [x] 1.1 Strict-validate and bind current artifacts with fresh Author Preflight.
- [x] 1.2 Complete one independent initial review for authorization, secret handling, and security; apply one consolidated Owner spec fix if required.
- [ ] 1.3 Complete one fresh Sol mandatory-lens closer after the current Owner fix.
- [x] 1.4 Add the Level 4 bug-pattern matrix and adversarial cases before executable changes.

## 2. Tests First

- [x] 2.1 Test an auth failure after healthy preflight suppresses all later Antigravity calls in the same run.
- [x] 2.2 Test quota, timeout, empty output, and unrelated failures do not open the auth circuit.
- [x] 2.3 Test gate cooldown and independent gate isolation.
- [x] 2.4 Test safe fallback/telemetry and ensure raw CLI output is absent from persisted results.

## 3. Implementation

- [x] 3.1 Add run-context suppression and auth-failure callbacks to the Antigravity runner.
- [x] 3.2 Connect callbacks to the scheduler-local latch and shared session gate.
- [x] 3.3 Preserve all existing fallback and confirmed-content behavior.

## 4. Security and Verification

- [x] 4.1 Complete fresh Security Review and source-to-sink review of CLI output and session state.
- [x] 4.2 Run focused/full Core tests, typecheck/build, source-to-sink security review, and diff review. No dedicated lint script is configured.
- [x] 4.3 Run fresh fake-CLI localhost smoke on an isolated temporary database.
- [x] 4.4 Run fresh independent black-box QA against the isolated fixture runtime.
- [x] 4.5 Report installed-app and natural-schedule evidence as outstanding unless separately observed.

## 5. Operational Activation

- [ ] 5.1 After separate explicit user authorization, update and restart the installed DevDiary service, then verify its active revision; do not trigger a real provider login.

## Verification

Strict OpenSpec validation, exact-revision Author Preflight, O3 review receipts, Level 4 test matrix, focused/full Core tests, typecheck/build/lint/security, fake-CLI API smoke, independent black-box QA, and diff review.

## Open Questions

None.
