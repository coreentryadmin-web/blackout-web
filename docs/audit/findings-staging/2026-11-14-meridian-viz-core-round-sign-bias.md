## 2026-11-14 — [FINDING, meridian] shared `meridian-viz-core.ts round()` had the same sign-bias rounding-tie bug as ~27 other instances fixed this session, feeding a sign-prefixed peer-reaction display

> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | `meridian-viz-core.ts`'s exported `round()` ties toward +Infinity on signed inputs — a negative value exactly on a display-precision tie rounds to a SMALLER magnitude than the identical positive magnitude would |
| **Status** | FIXED |

## What broke

`src/lib/meridian/meridian-viz-core.ts` exports a shared `round(v, dp)` helper used across the
Meridian earnings-intelligence module:

```ts
export function round(v: number, dp = 4): number {
  const f = 10 ** dp;
  const r = Math.round(v * f) / f;
  return r + 0; // only collapses -0 to 0
}
```

`Math.round` ties toward `+Infinity` (`Math.round(-134.5) === -134`, but `Math.round(134.5) ===
135`), the same direction-biased asymmetry already fixed ~27 times elsewhere this session (and, by
name, in `fmt-money.ts`'s `fmtPct` and `vector-technicals.ts`'s `round2`, both of whose doc
comments this file's own neighbors already cite). The `+ 0` only fixes the unrelated `-0`
stringification artifact — it does nothing for the tie-direction bias.

This `round()` backs several **signed** fields across the module, at least one of which is
rendered with an explicit sign prefix taken off the already-rounded value's own sign:

- `src/lib/meridian/meridian-sector-core.ts`'s `summarizePeerReaction()` — `avgReactionPct =
  round(mean of settled reaction_pct values, 2)`. `MeridianPeerCohortPanel.tsx` (line ~152) prints
  this as `` `${avgReactionPct >= 0 ? "+" : ""}${avgReactionPct}%` `` — a peer whose true mean
  reaction is exactly `-1.345%` displayed `-1.34%` (magnitude 1.34) while the mirror-image
  `+1.345%` displayed `+1.35%` (magnitude 1.35): a bearish peer's reaction history read as
  measurably smaller than an equally-strong bullish one.
- `meridian-drift-core.ts`'s `scoreDelta = round(b - a, 2)` and its clamped `[-100, 100]` drift
  score (`round(clamp(v, -100, 100), 2)`).
- `meridian-summary-core.ts`'s net bull/bear exposure (`net = round((bull - bear) / total, 4)`)
  and `evidenceNet = round(evNet, 4)`.
- `meridian-event-expiry-core.ts`'s `survivingNetCallPremium = round(callPrem - putPrem, 2)`.

Every other call site of this `round()` (rates/weights already clamped to `[0, 1]`,
`Math.abs(...)` inputs, non-negative premium legs) is unsigned, so those were never affected and
are unchanged by the fix below.

## Fix

Rewrote `round()` to round the magnitude and reapply the sign, the same shape already established
at `fmt-money.ts`'s `fmtPct` and `vector-technicals.ts`'s `round2`:

```ts
const r = (Math.sign(v) * Math.round(Math.abs(v) * f)) / f;
```

`Math.sign` of a non-negative `v` is `0` or `1`, so this is byte-identical to the old shape for
every already-unsigned caller, and only diverges from it when `v` is negative *and* sits exactly
on a rounding tie — precisely the case the old shape got wrong. The `-0` collapse (`r + 0`) is
unchanged.

## Blast radius

One shared, exported function (`src/lib/meridian/meridian-viz-core.ts`'s `round`) consumed by
`meridian-sector-core.ts`, `meridian-drift-core.ts`, `meridian-summary-core.ts`, and
`meridian-event-expiry-core.ts` — fixing it at the shared layer corrects every signed call site at
once rather than patching each caller's own rounding separately.

## Verify

```
npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-viz-core.test.ts
npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-sector-core.test.ts
npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-drift-core.test.ts
npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-summary-core.test.ts
npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-event-expiry-core.test.ts
npx tsc --noEmit
```

New tests added to `meridian-viz-core.test.ts`: `round: a negative exact tie must round AWAY from
zero by the same magnitude as its positive mirror` (RED under the old `Math.round(v*f)/f` shape —
asserted `-1.34` instead of `-1.35`; GREEN after the fix), plus a `-0` collapse regression test and
an ordinary-non-tie-values-unchanged test. All four dependent modules' own suites (sector/drift/
summary/event-expiry-core, 100 tests combined) stayed green — confirming no unsigned call site
regressed.

Full-suite `npm test` was not run this round — ~26 other `node`/`tsx --test` processes were
already active in this sandbox at the time (CPU-contention note from round 530), so scoped
test-file runs plus a clean `tsc --noEmit` are the evidence here instead.
