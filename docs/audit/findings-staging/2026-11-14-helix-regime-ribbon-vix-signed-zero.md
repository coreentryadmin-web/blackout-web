> **kind:** FINDING

# HelixRegimeRibbon VIX chip could show "-0.0%" text AND paint a hard color on a flat session

| **Status** | FIXED |
|---|---|

## Root cause

`src/features/helix/components/HelixRegimeRibbon.tsx` (the VIX/regime chip on the HELIX tape)
decided BOTH the VIX session-change text prefix AND its color off the same raw, unrounded
`vix.change_pct`:

```tsx
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}
...
vix.change_pct != null && vix.change_pct >= 0 ? "text-[#ff5c78]" : "text-emerald-400"
```

Native `toFixed` preserves the sign of a value whose rounded magnitude is exactly zero
(`(-0.03).toFixed(1) === "-0.0"`), so a genuinely near-flat VIX session — ordinary, not a
contrived edge case — rendered the self-contradictory `"-0.0%"` (or the mirror `"+0.0%"`) text.
Worse, the color span had only a two-way red/green split with **no neutral option at all**, so
that same near-flat move also painted a hard red or green color despite the text itself reading
flat.

## Fix

Extracted exported helpers `roundedPct` (rounds to 1 decimal), `fmtPct` (reapplies the sign only
if the rounded value is still nonzero), and `vixChangeTone` (`"rising" | "falling" | "flat"`,
derived from the SAME rounded value `fmtPct` uses). The color span now has a genuine third,
neutral state (`text-mute`, the repo's existing muted-label token) for both a `null` change and a
real near-flat one.

## Evidence

- RED (pre-fix source, file-copy isolated): the new `HelixRegimeRibbon.test.ts` failed to even
  load the pre-fix module (the exported helpers didn't exist yet) — 0/5 pass.
- GREEN (post-fix): 5/5 pass (Node 20.20.0, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

This VIX chip is the only consumer of `fmtPct`/the color decision in this file; no other call
site needed changing.

## Fix rationale

Named the tone type explicitly (`VixChangeTone`, "rising"/"falling" rather than "up"/"down") to
preserve this component's own deliberate inverted-semantics comment (rising VIX = fear = warning
color, not a bullish "up") rather than reusing a generic up/down vocabulary that would obscure
that intent.
