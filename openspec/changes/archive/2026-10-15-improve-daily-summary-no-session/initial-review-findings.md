# Initial review findings

Reviewer `spec-review-sol-initial`; verdict `REJECT`; both mandatory O3 lenses
returned structured findings. The review was read-only at HEAD
`e2bea613cc7bfb44269a08a288c959961864376f` against the first matrix digest.

- R1 high `execution-order`: recovery must not move the rolling project summary
  date backward; baseline and current scheduler preserve rolling summaries during
  past-date recovery.
- R2 high `readers-writers`, `design-contract`: durable telemetry needs an
  explicit status response shape and unavailable behavior for older/malformed
  telemetry; current status/UI only expose a single toast.
- R3 medium `readers-writers`: `summary_date` needs explicit project-detail and
  backup/export reader contracts.
- R4 medium `design-contract`: custom prompts can omit the four requested
  plain-language facts unless Core appends a mandatory suffix.
- R5 high `data-facts`, `rollout`: schema version/migration fence must make the
  background worker refuse a version-8 database before the new column exists.

Owner decision: apply one consolidated spec fix. Recovery remains date-scoped
only; current-date ordinary work may advance `summary_date`. The new schema
version is 9, and telemetry/read-model/export/custom-prompt contracts are made
explicit before implementation.
