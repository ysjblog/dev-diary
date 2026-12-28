# Change Proposal: Resume after quota exhaustion is registered

## 中文摘要
允許註冊時辨識仍未處理的額度錯誤，並保存跨註銷的處理紀錄，避免重送。

## Why
Registration currently records end-of-file and ignores every earlier event, so registering after interruption cannot resume it.

## What Changes
Recognize a strictly verified unresolved quota event before registration and preserve consumed evidence independently of the target row; retain the existing post-registration path and fixed queue command.

## Scope
Local registration, session event evaluation, durable replay prevention and truthful status.

## Non-Goals
No inference from ordinary text, no replay of uncertain dispatches, no session-file modification and no automatic release of ambiguous leases.

## Capabilities
### Modified Capabilities
- `add-codex-desktop-auto-resume`: recognize eligible unresolved quota events.

## Impact
Local SQLite schema, registration and engine change. Only a user-registered target may receive the existing fixed queue message.

## Risks
A resolved event or previously accepted queue could be mistaken for an unresolved interruption. Fail closed when history cannot be proved.

## Open Questions
Independent review must verify the activation boundary and conservative supersession rules against actual session formats.
