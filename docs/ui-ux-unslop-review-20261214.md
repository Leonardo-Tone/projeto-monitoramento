# Vigia — UI/UX–UnSlop V2.1 candidate review

Baseline: `47206a0a58051454269bf1b43f71eef0bf066234` (desktop 0.17.2). Scope: Windows desktop renderer only. No purchase, monitoring, auth or API domain changes; no version bump or deployment.

## Implemented candidate
- P1: product platform selectors previously matched admin browser-test tabs; isolate product tab scope and keep existing admin handler.
- P1: footer previously inferred sync success from authentication and online status; distinguish explicit synced, syncing, error, offline, local and disconnected state.
- P1: order attention previously disappeared for UNCERTAIN/BLOCKED when no job or PIX pending; expose review count, prioritize human verification and retain order actions.
- P2: preserve product search/platform/availability when returning via navigation, clear at account identity change; avoid scroll jump when selecting the same view.
- P2: consistent add guards and visible reason; status dot reflects computed availability status.
- Visual craft: preserve warm neutral palette, terracotta brand and radar signature. Reduce headline/radar/KPI dominance, give availability semantic green, clarify counters and align semantic/document order of history action.

## Remaining validation
Static source inspection and structural assertions only. Source-contract tests added; execute Node tests locally. No rendered baseline, Electron runtime, keyboard/zoom/contrast validation, or end-to-end purchase/monitoring testing completed. Visual changes are hypotheses, not approved visual evidence.

Run `cd interface && npm test` (see package scripts); manually compare light/dark at 960x640, 1366x768, 1920x1080. Exercise product filters then admin test filters then return, stale/eligible offers, add locks, wait-human and review order statuses, sync errors and reconnect. Use synthetic data/no real purchases.

## Follow-up
Consider compact list mode, actionable reason for every disabled control, per-view scroll restoration, persistent order triage, settings save semantics, polling/focus behavior, and Android separately. Do not remove existing features or weaken purchase guards. 
