// Independent wall/king extrema from per-strike net totals — extracted from
// scripts/heatmap-matrix-audit.mjs so it can be oracle-parity-tested against the real
// production function it claims to mirror (src/lib/correctness/heatmap-verifier.ts's own
// `deriveWalls`, which itself mirrors `wallsFromStrikeTotals`/`kingFromStrikeTotals` in
// src/lib/providers/gex-cross-validation-core.ts).
//
// BUG FOUND 2026-11-14 (oracle-parity audit): this copy never sorted `Object.entries(strikeTotals)`
// by strike before scanning, so on an EXACT gamma tie between two strikes the result depended on
// which strike happened to be inserted first in the payload object — not on the data. That is the
// identical root cause `heatmap-verifier.ts`'s OWN `deriveWalls` was fixed for on 2026-11-01 (its
// own header: "This verifier's OWN two neighboring oracles already sort... `deriveWalls` — sitting
// directly above those two already-fixed siblings in this same file — never got the same fix").
// That 2026-11-01 fix never propagated to this standalone audit script, which carries its own
// separate, unsorted copy of the same logic — exactly the "mirror claim, never re-verified"
// pattern this audit toolkit now specifically hunts for.
//
// CONCRETE DIVERGENCE (SPX-style decimal strike keys, a real shape — "7700.5" is not a JS
// integer-index key, so Object.entries() enumerates it in INSERTION order, not numeric order):
//   strikeTotals = { "7700.5": 5e9 (inserted first), "7650.5": 5e9 (exact tie, LOWER strike),
//                     "7800.5": 1e9 }
//   Production (sorted-scan): callWall = 7650.5 (lower strike wins the tie, deterministically).
//   This script's old unsorted scan: callWall = 7700.5 (whichever strike happened to come first).
// On a real tied SPX book this made the audit script flag the server's correct, deterministic
// wall as a false "independent max(+net_gex) mismatch" — the exact flicker-false-positive failure
// mode `heatmap-verifier.ts`'s 2026-11-01 fix comment describes for its own sibling.
//
// Sorting entries ascending by strike BEFORE the strict `>`/`<` scan — exactly matching
// `heatmap-verifier.ts`'s `deriveWalls` and `gex-cross-validation-core.ts`'s
// `wallsFromStrikeTotals`/`kingFromStrikeTotals` — makes a tie keep the LOWER strike regardless of
// insertion order, deterministically, same as production.
export function deriveWalls(strikeTotals, spot) {
  const constrained = typeof spot === "number" && Number.isFinite(spot) && spot > 0;
  let callWall = null, putWall = null, king = null;
  let maxPos = 0, maxNeg = 0, maxAbs = -1;
  const sortedEntries = Object.entries(strikeTotals ?? {}).sort(([sa], [sb]) => Number(sa) - Number(sb));
  for (const [s, gRaw] of sortedEntries) {
    const strike = Number(s), g = Number(gRaw);
    if (!Number.isFinite(strike) || !Number.isFinite(g)) continue;
    if (g > maxPos && (!constrained || strike > spot)) { maxPos = g; callWall = strike; }
    if (g < maxNeg && (!constrained || strike < spot)) { maxNeg = g; putWall = strike; }
    if (Math.abs(g) > maxAbs) { maxAbs = Math.abs(g); king = strike; }
  }
  return { callWall, putWall, king };
}
