> **kind:** FINDING

## Vector contract-pick evidence/live-status helpers rendered self-contradictory signed zeros ("-0.00%"/"-0%") — FIXED

**Where:** three independent percent formatters in Vector's contract-pick display layer, all
feeding member-visible text:
- `pctDist()` in `src/features/vector/lib/vector-pick-evidence.ts` — backs 7 evidence-line call
  sites rendered by `buildVectorPickEvidence()` (consumed by the pick evidence drawer): "Spot …
  vs flip", "Spot … vs VWAP", "Strike … vs wall/magnet/king", "… from anchor".
- `formatPickPremiumDriftPct()` in `src/features/vector/lib/vector-pick-live-status.ts` — the
  compact "+12%"/"-8%" drift badge rendered by `VectorContractPicksCard.tsx` (line 160) for every
  ranked pick's live premium drift vs its pick-time entry mid.
- The inline `"Still buy — live … (±N% vs pick)"` reason string inside
  `evaluateVectorPickLiveStatus()`, same file, same `premiumDriftPct` input.

**Root cause:** all three built their `+`/`-` prefix off the RAW, unrounded signed value and then
handed that same raw value to `toFixed(...)` separately:

```ts
// pctDist (2dp)
const p = ((a - b) / b) * 100;
const sign = p >= 0 ? "+" : "";
return `${sign}${p.toFixed(2)}%`;

// formatPickPremiumDriftPct / inline still_buy reason (0dp)
const sign = pct >= 0 ? "+" : "";
return `${sign}${pct.toFixed(0)}%`;
```

Native `toFixed` preserves the ORIGINAL sign of a value even when its rounded magnitude is exactly
zero (`(-0.0005).toFixed(2) === "-0.00"`, `(-0.06).toFixed(0) === "-0"` — both confirmed in this
sandbox). Every one of these call sites is a genuine near-zero case in real data, not a contrived
edge: the evidence lines exist specifically to describe a pick's strike/spot sitting ON or very
near a wall/flip/VWAP/magnet level, and the live-status drift is a mid-vs-pick comparison that is
most informative exactly when the quote has barely moved. So a spot 0.0005% below VWAP rendered
"Spot -0.00% vs VWAP", and a live mid 0.06% below its pick-time entry rendered "Still buy — live
… (-0% vs pick)" / a pick-row badge of "-0%" — a sign asserting a direction the displayed "0.00"/
"0" magnitude itself contradicts.

Same bug class, same fix, already shipped three times elsewhere in this repo and documented as
such each time: `fmtPct` (`src/lib/fmt-money.ts`, 2026-10-26), `fmtSurprisePct`
(`src/lib/meridian/meridian-earnings-analytics-core.ts`, this session, PR #7924), and this
feature's own sibling `vector-technicals.ts round2`/MACD-histogram sign handling (already fixed,
untouched here). These three were the remaining un-migrated instances in Vector's own pick display
layer.

**Evidence (RED → GREEN, isolated via `git stash` of the two source files with the new test
assertions left in place):**
- RED (unmodified source + new assertions): `buildVectorPickEvidence` with spot 3999.98 vs a
  gammaFlip/VWAP of 4000.00 produced `"Spot -0.00% vs flip"` / `"Spot -0.00% vs VWAP"`;
  `formatPickPremiumDriftPct(-0.06)` → `"-0%"`; `evaluateVectorPickLiveStatus`'s still-buy reason
  with entryMid 3.25 / live mid 3.248 → `"Still buy — live $3.20–$3.30 (-0% vs pick)"`. Confirmed
  by running `npx tsx --experimental-test-module-mocks --test
  vector-pick-live-status.test.ts vector-pick-evidence.test.ts` against the stashed (pre-fix)
  source with the new tests in place: 33 pass / **3 fail**.
- GREEN (post-fix, same test files): 36/36 passing.
- `npx tsc --noEmit` clean on the whole project (Node 20, `/opt/node20/bin`).
- Sibling suite `vector-pick-evidence-rails.test.ts` still 1/1 passing (confirms no disturbance to
  the adjacent rails module).

**Fix:** mirrors `fmtPct`/`fmtSurprisePct`'s own fix exactly in all three spots — round the
MAGNITUDE first (`Math.round(Math.abs(n) * factor)`), then reapply the ORIGINAL sign via
`Math.sign(n)`. A value whose magnitude rounds to 0 now produces `+0`/`-0`, and `(±0).toFixed(d)`
renders a bare `"0.00"`/`"0"` with no stray sign (verified: `(-0).toFixed(2) === "0.00"`,
`(-0).toFixed(0) === "0"`); the `rounded > 0 ? "+" : ""` check is also `false` for both `+0` and
`-0`, so no prefix is added either. `formatPickPremiumDriftPct` and the inline still-buy reason now
share one small local helper, `signedWholePct()`, instead of duplicating the same fix twice in one
file. Real nonzero values are unaffected (existing tests `formatPickPremiumDriftPct(12.4) ===
"+12%"`, `(-8.2) === "-8%"` still pass; `pctDist`'s non-near-zero call sites are unchanged by
construction — the fix only changes which value is near a tie, never genuine magnitudes).

**Fix rationale — why local helpers, not a shared repo-wide formatter:** `fmt-money.ts`'s `fmtPct`
takes an already-percent-scaled value at a configurable `digits`, which would work for
`formatPickPremiumDriftPct` (0dp) but not cleanly for `pctDist` without restructuring its "Spot …
vs X" sentence construction around a different return shape. Keeping the fix local and minimal —
same pattern as `fmtSurprisePct`'s own standalone fix, explicitly noted there as "a third,
independent formatter... was missed by both earlier passes" rather than refactored into one — was
the smaller, safer change; a follow-up consolidation into a single shared `signedPct` helper across
`fmt-money.ts`/Vector/Meridian would be a reasonable but separate cleanup, deliberately left out of
this fix.

**Blast radius:** `pctDist` backs 7 live evidence-line call sites in one file (all fixed together
by fixing the one shared helper); `formatPickPremiumDriftPct` backs the drift badge in
`VectorContractPicksCard.tsx`; the inline still-buy string is read only by
`evaluateVectorPickLiveStatus`'s own caller chain. No other near-zero-signed-percent formatter was
found in a repo-wide grep of `src/features/vector/lib` and `src/features/helix/lib` for the same
`>= 0 ? "+" : ""` + separate `toFixed` shape — the other matches in that search
(`vector-technicals.ts`, `vector-wall-proximity.ts`, `vector-gamma-magnet.ts`'s "at"-band-guarded
callout) were already fixed or are protected from this specific failure mode by an existing
dead-band/absolute-value guard, and were left untouched.

| **Status** | FIXED |
