# Settings runtime write gate — local closeout (2026-10-02)

## Scope and test route

Level 3: Settings, Agent, provider, and onboarding controls share a UI-to-Core write contract. Runtime smoke and independent black-box QA are required. This gate prevents the UI from sending settings writes to an unverified Core; it is not a server-side authorization boundary.

Cases to cover:
- Connected Core with a verified target permits the existing controls.
- Old contract, missing capability, missing manifest target, or unreachable Core blocks every Settings/Agent write helper before `fetch`.
- An offline browser displays the unavailable state and disables Save on the desktop viewport; restoration does not require a settings mutation.
- Core API tests bind to `127.0.0.1` so a wildcard listener cannot be displaced by another loopback socket.

## Fresh evidence

- Source revision before commit: `cbad311` plus the reviewed working-tree diff.
- Node 22: `npm --prefix core test` — 41 files, 440 tests passed.
- `npm test` — 86 passed; `npm run build` and `npm --prefix core run typecheck` passed.
- `openspec validate --all --strict` — 2 passed; `git diff --check` passed.
- Owner browser smoke: Vite at `127.0.0.1:5173`, desktop `1280x720`. Connected Settings showed enabled Save. Browser offline plus Settings Reload showed Core unavailable and Save disabled. The resulting screenshot was inspected locally at `/tmp/codex-ui-shot-df89aa9b86f2.png`; it is intentionally outside the source commit.
- Independent black-box QA used a separate Playwright session at the same desktop viewport. Simulated unreachable health and old contract health both disabled Settings Save; unreachable health also disabled Agent mutation controls. No Settings/Agent PATCH, PUT, POST, or DELETE appeared during those QA actions. Local screenshots: `/tmp/qa-settings-gate-agent-banner.png` and `/tmp/qa-settings-gate-stale-heading.png`.

## Security review and limits

Protected operation: local settings mutation. Input: browser actions and runtime health state. Sink: `coreFetch` for Settings/Agent writes. The UI checks the classified Core contract and verified runtime target; each affected API helper also rejects a closed gate before `fetch`. Existing Core origin and endpoint checks remain the server boundary. Unit tests confirm a closed gate sends zero requests. Browser checks exercised the unavailable state without submitting a Settings/Agent mutation. On initial page load, the app's existing auto-scan separately sent one `/api/scan` POST; this check makes no zero-write claim for the entire app. The host UI capture receipt remains a separate completion gate.
