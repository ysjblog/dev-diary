# Consolidated Author Fix

R1: recovery runs are explicitly date-scoped and cannot move rolling
`summary_date` or summary markdown backward. concernTags:
`execution-order`, `design-contract`.

R2: current status/run telemetry shares the durable `telemetry` shape, exposes
`last_telemetry` with unavailable handling, and the UI contract is explicit.
concernTags: `readers-writers`, `design-contract`.

R3: `summary_date` is exposed by project detail and preserved in the additive
redacted backup project-summaries collection. concernTags: `readers-writers`.

R4: a mandatory four-fact plain-language suffix is appended after custom prompt
text and before `STRUCTURED_DATA`. concernTags: `design-contract`.

R5: schema version 9 is the Core migration fence and background opening requires
it before accepting the new column. concernTags: `data-facts`, `rollout`.

Landing strings verified across the Delta and Design: `summary_date`,
`last_telemetry`, `SCHEMA_VERSION` to `9`, and `mandatory suffix`.

The final closer found R6 after this receipt: Design still contained an
ambiguous Kanban allowance for older-date recovery. R6 is handled by the
consolidated contradiction matrix and the explicit “skip every ... Kanban
stage” design rule. The bounded fresh R6 closure check passed compatibility and
rollout; this closes the O3 review without starting a third full review.
