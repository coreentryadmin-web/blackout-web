> **kind:** FINDING

## Legacy stop/target distance readout printed a self-contradictory signed zero — FIXED

**Where:** `LegacyManageGeometry` in `src/features/nighthawk/command-deck/legacy-play-geometry.tsx`
— the "Stop"/"Target" distance readout (`"(±$dollars / ±pct%)"`) rendered next to the stop and
target levels on every Legacy play's "What to watch" section.

**Root cause:** the dollar and percent distances (`distStop.dollars`/`.pct`,
`distTarget.dollars`/`.pct` — both `stop|target - spot` based) built their `+`/`""` prefix off the
RAW signed value and handed that same raw value to a separate `toFixed()` call:

```tsx
({distStop.dollars >= 0 ? "+" : ""}
{distStop.dollars.toFixed(2)} / {distStop.pct >= 0 ? "+" : ""}
{distStop.pct.toFixed(1)}%)
```

Native `toFixed` preserves the ORIGINAL sign even when the rounded magnitude is exactly zero
(`(-0.0003).toFixed(2) === "-0.00"`, confirmed in this sandbox), and this is a routinely-reachable
case here: stop/target levels are round published numbers, and `spot` is a live, continuously-
moving stock price, so it regularly drifts to within a fraction of a cent of a round level (e.g.
stop $190.00, spot $190.0003). That rendered the self-contradictory **"(-0.00 / -0.0%)"** instead
of "(0.00 / 0.0%)" — a sign asserting a direction the displayed "0.00"/"0.0" magnitude itself
contradicts.

Same bug class, same fix already shipped repeatedly this session (`fmtPct`/`fmtSurprisePct`,
Vector's `pctDist`, this feature's own `adapters.ts`/`cockpit.ts` in PRs #7932/#7933) — a further,
previously-unaudited instance, here on a dollar-AND-percent pair with no existing shared
formatter covering that exact shape.

**Evidence (RED → GREEN, isolated via a scratch patch-diff rather than `git stash`):**
- Live repro values: stop $190.00, spot $190.0003 -> `dollars = -0.0003`, `pct ≈ -0.000158%` ->
  old code rendered `"(-0.00 / -0.0%)"` — confirmed directly in Node before writing the fix.
- RED (pre-fix source, new tests added to `legacy-play-geometry.test.ts` for two new exported
  pure helpers): tests failed with `TypeError: signedDistanceDollars is not a function` (the
  helpers didn't exist yet pre-fix) — 5 new test failures, 7 pre-existing tests unaffected.
- GREEN (post-fix): `signedDistanceDollars(-0.0003) === "0.00"`,
  `signedDistancePct(-0.000158) === "0.0%"`; genuine nonzero signed values unaffected
  (`signedDistanceDollars(-1.236) === "-1.24"`, `signedDistancePct(-2.34) === "-2.3%"`). Full
  file: **12/12 passing**.
- `npx tsc --noEmit` clean on Node 20.

**Fix:** extracted two small, local, pure, exported-for-testing helpers —
`signedDistanceDollars(n)` (2dp) and `signedDistancePct(n)` (1dp) — that round the MAGNITUDE
first (`Math.round(Math.abs(n) * factor)`), then reapply `Math.sign(n)` before formatting and
deciding the `+`/`""` prefix off the ROUNDED value, not the raw one. A value whose magnitude
rounds to 0 now always renders a bare `"0.00"`/`"0.0%"`.

**Fix rationale — why local helpers, not the shared `fmtPct`:** `fmtPct`
(`src/lib/fmt-money.ts`) only covers a bare signed percent; this call site renders a
dollar-AND-percent PAIR from the same `{dollars, pct}` object in one sentence
(`"(+1.23 / +0.6%)"`), so a dollar-distance helper was needed regardless — adding a matching
percent helper alongside it (rather than mixing a local dollar helper with the unrelated shared
percent one) keeps both halves of the sentence built the same way, with the same documented
reasoning, in one place.

**Blast radius:** both the Stop and Target distance readouts share the exact same bug shape and
are fixed by the same two helpers (both call sites updated together).

| **Status** | FIXED |
