---
openspec_level: o3
template_version: owner-workflow/v1
change: fix-daily-ai-provider-recovery
reasons: production_contract
---
# Change Proposal: Daily AI provider recovery
## 中文摘要
新增自動 Gemini 選擇，區分額度與登入錯誤；完全未產生 AI 的工作保留待重試，不再假成功。
## Why
Installed telemetry shows zero provider successes while scheduler success prevents retry. CLI default is not necessarily Gemini.
## What Changes
Add opt-in `Auto (Gemini)` model selection; sanitized provider failure classification; durable bounded retry for newly failed AI runs.
## Scope
Local Core, model dropdown option, scheduler diagnostics and tests.
## Non-Goals
No credential/login changes, quota bypass, global CLI configuration changes, historical-success replay, or cloud publication.
## Capabilities
### Modified Capabilities
- `dev-diary-macos-app`: AI model policy and scheduler recovery.
### New Capabilities
None.
## Impact
Existing settings and DB enum values remain valid. Failed AI runs become visible failures with a three-hour retry interval and seven-day recovery window.
## Risks
Recovery may consume model allowance after reset. Confirmed content and valid leases remain protected. Installation is a separate explicit user-authority action after candidate verification.
## Open Questions
None. Prefer the first currently listed Gemini ID in automatic mode; do not switch families on failure.
