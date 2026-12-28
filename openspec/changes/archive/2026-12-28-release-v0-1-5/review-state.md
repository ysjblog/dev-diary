# Review State: release-v0-1-5

O3: `external_write` + `production_contract`. Required lenses: `integration_authority`, `failure_recovery`, `compatibility`, `rollout`. Provider: Codex Sol.

The plan-3 initial review receipt and plan-6 final closer receipt are preserved and immutable. The plan-6 closer rejected the candidate with four findings: the installation instructions conflicted with the isolated boundary and omitted a no-active-lease check; migration DDL/backfill/version updates were not atomic; the fixture omitted session/count preservation; and the reviewer reported baseline drift. Owner fixed the installation instructions and migration, expanded the fixture, and rebuilt plan-7. The bounded root-cause recheck resolved all four findings against the original plan-6 receipt and plan-7 matrix; no third full review is allowed.

The baseline-drift claim was resolved: the plan-6 matrix baseline SHA-256 `443c53564216a63752249fe12f16b3edb1908f7a5c3eaf05317ee7b0377eba47` matches the current baseline file; the closer's differing hash was stale. Both records remain preserved. The root-cause receipt is bound to the final plan-6 receipt and plan-7 matrix.

Independent LaunchAgent installation still requires a separate macOS GUI account/domain. If unavailable, installation acceptance is `BLOCKED` and publication remains prohibited, even if local source, Core/UI, and package checks pass.

Current route: `complete`. Current matrix: `release-v0-1-5-plan-7`. Full closer count: 1. Consolidated author fix passes: 1. Root-cause receipt: `root-cause-receipt-plan-7.json`. O3 review convergence: true. Release readiness remains `NOT READY` while required package, security, isolated UI/LaunchAgent installation, and remote readback gates are incomplete; no publication action is authorized until all gates pass.
