> **kind:** FINDING

# MeridianEarningsTabs: 4 surprise/YoY chips could flip-flop between flat text and a hard color

| **Status** | FIXED |
|---|---|

## Root cause

`src/features/meridian/components/MeridianDesk.tsx`'s shared, exported `fmtPct` helper read its
"+" prefix off the RAW `n >= 0`, then fed that same raw value to `.toFixed(1)` separately:

```ts
function fmtPct(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}
```

Native `toFixed` preserves the sign of a value whose rounded magnitude is exactly zero
(`(-0.02).toFixed(1) === "-0.0"`), so a genuinely near-flat EPS/revenue surprise or YoY estimate
delta — ordinary, not contrived — rendered the self-contradictory `"-0.0%"`.

`src/features/meridian/components/MeridianEarningsTabs.tsx` compounded this at **four** call
sites (EPS surprise, Revenue surprise, EPS YoY estimate, Revenue YoY estimate), each deriving its
own `MeridianKV` `tone="bull"/"bear"` off the SAME raw value with no neutral option:

```tsx
tone={cal.eps_surprise_pct >= 0 ? "bull" : "bear"}
```

so the identical near-flat value that renders the honest "0.0%" text could still paint a hard
bull/bear color. Two of the four call sites also went through a **private, unexported duplicate**
of `fmtPct` local to this file (`fmtSurprisePct` — functionally byte-identical, same bug),
instead of the file's own already-imported `fmtPct`.

## Fix

Fixed `fmtPct` at its source (round the magnitude to 1 decimal first, reapply the sign only if
still nonzero) and added `pctBullBearTone(n)` (`"bull" | "bear" | "neutral"`, derived from the
SAME rounded value). Removed the local `fmtSurprisePct` duplicate entirely and switched its two
call sites to the shared, now-fixed `fmtPct`; routed all four `tone=` props through
`pctBullBearTone`. `MeridianKV`'s `tone` prop already supports `"neutral"` (used elsewhere in
this file), so no new CSS was needed.

## Evidence

- RED (pre-fix source, file-copy isolated): the new
  `MeridianDesk-pct-tone-signed-zero.test.ts` failed 3/4 against the pre-fix pair of files.
- GREEN (post-fix): 5/5 pass — the 4 new tests plus the pre-existing sibling
  `meridian-desk-nav.test.ts`, unmodified and still passing (Node 20.20.0,
  `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

`fmtPct` is exported and used by other call sites in `MeridianEarningsTabs.tsx`
(`MeridianOpexCrossMarketPanel.tsx` has its own separate, already-dead-zoned `pctClass`/`fmtPct`
pair not touched here — different file, different color logic, out of scope for this fix) that
do not derive color from it; those get the text fix automatically with no behavior change.

## Fix rationale

De-duplicated `fmtSurprisePct` into the shared `fmtPct` rather than independently patching two
byte-identical copies of the same bug — one fewer formatter to keep in sync, consistent with this
round's other de-duplication fixes (VectorScanner/VectorTickerComparisonStrip's shared
`fmtSignedDistPct`).
