> **kind:** FINDING

## Thermal GEX heatmap's vs-prior-close deltas for Flip/Call Wall/Put Wall were computed every render but never reached the UI — FIXED

**Where:** `src/features/thermal/components/GexHeatmap.tsx`'s `gexTileDeltas` (built ~line 3514)
and `src/features/thermal/lib/thermal-regime-strip.ts`'s `buildThermalRegimeStrip`.

**Root cause:** `gexTileDeltas` is a `useMemo` that computes a vs-prior-session `TileDelta`
(`{ text, tone, note }`) for all four GEX history-context fields the server already returns
(`historyContext.flip_delta_pts`, `.call_wall_delta_pts`, `.put_wall_delta_pts`,
`.net_gex_delta`). Only `gexTileDeltas.netGex` was ever read — it's threaded into
`buildThermalRegimeStrip`'s `netDelta`/`netDeltaTone` inputs and rendered as the Net GEX
segment's delta chip. `gexTileDeltas.flip`, `.callWall` and `.putWall` were computed on every
render and then never consumed anywhere — a repo-wide grep for both the object's own field names
and the one place that could have used them (`buildThermalRegimeStrip`'s `flipDelta`/
`callWallDelta`/`putWallDelta` — which didn't exist as inputs at all before this fix) confirmed
zero other reads.

This was a genuine "forgot to render it" gap, not a design choice: `RegimeStripSegment` (the
shared segment type every strip chip is built from) already carries `delta`/`deltaTone` fields,
and `ThermalRegimeStrip.tsx`'s renderer already displays them generically for ANY segment
(`seg.delta ? <span className={... (seg.deltaTone ?? seg.tone) === "bear" ? ... : ...}>
{deltaArrowText(seg.delta)}</span> : null`, lines 58-67) — the exact same mechanism the Net GEX
segment already used. The Flip/Call Wall/Put Wall segments in `buildThermalRegimeStrip`'s GEX
branch simply never had `delta`/`deltaTone` passed into their `segment(...)` calls, even though
the server-computed values existed one `useMemo` away in the caller and the sibling Net GEX
segment proved the whole chain (server field → `gexTileDeltas` → strip input → segment →
renderer) already worked end-to-end for one of the four fields.

**Evidence (RED → GREEN):** added a test to `thermal-regime-strip.test.ts` asserting the Flip/
Call Wall/Put Wall segments carry their own `delta`/`deltaTone` when given non-neutral deltas,
and that a neutral ("held") delta is suppressed exactly like Net GEX's existing rule. Pre-fix:
`npx tsx --experimental-test-module-mocks --test thermal-regime-strip.test.ts` → 9 pass / **1
fail** (`flipSeg?.delta` was `undefined`, expected `"+5.0"`). Post-fix: 10/10 passing.
`npx tsc --noEmit` clean on the whole project (Node 20, `/opt/node20/bin`).

**Fix:** extended `BuildThermalRegimeStripInput` with `flipDelta`/`flipDeltaTone`/
`callWallDelta`/`callWallDeltaTone`/`putWallDelta`/`putWallDeltaTone` (GEX-lens-only, mirroring
`netDelta`/`netDeltaTone`'s existing shape). Factored the `netDeltaChip` normalization logic
(suppress a neutral/"held" delta, otherwise pass the signed text through) into a shared
`signedDeltaChip()` helper reused for all four fields, rather than duplicating the same
suppression logic three more times. Wired `gexTileDeltas?.flip/.callWall/.putWall` through in
`GexHeatmap.tsx`'s `buildThermalRegimeStrip(...)` call (GEX-lens-gated, same as the existing
`netDelta` wiring) and added the three new sub-fields to that `useMemo`'s dependency array
(previously only `gexTileDeltas?.netGex` was listed, so the memo wasn't even re-evaluating on a
flip/wall delta change before this fix — moot while unconsumed, but would have been a second,
latent bug the moment the fields were wired in without this).

**Fix rationale:** wiring the existing computed values in (rather than deleting them as dead
code) was the correct call here specifically because the destination was mechanical, not a
design decision — the segment type, the renderer, and the exact chip pattern (suppress-on-
neutral, sign-colored arrow) already existed and already worked for the sibling Net GEX field.
Deleting would have thrown away real, already-server-computed, already-partially-wired member
value (flip/wall deltas are exactly the kind of "is dealer positioning building or melting"
context a GEX desk member wants) to avoid a few lines of mechanical plumbing that an existing
pattern already specified unambiguously.

**Blast radius:** `buildThermalRegimeStrip` is pure and lens-gated — the new fields are read only
inside the `lens === "gex"` branch, so VEX/DEX/CHARM lenses (which never populate
`gexTileDeltas`, by its own `lens !== "gex"` early-return) are unaffected; confirmed the existing
"missing posture omits vol segment" test (which omits all new fields) still passes unchanged.
`GexHeatmap.tsx`'s only other `buildThermalRegimeStrip` caller is the single memo already
inspected. No other `RegimeStripSegment` consumer was touched.

| **Status** | FIXED |
