/**
 * Faithful ports of `src/lib/providers/gex-cross-validation-core.ts`'s
 * `zeroGammaFlip` / `cumulativeGammaFlip` / `wallsFromStrikeTotals`, extracted out of
 * `thermal-matrix-validator.mjs` into their own testable module.
 *
 * These MUST mirror the server exactly — `thermal-matrix-validator.mjs`'s whole point is
 * comparing the server's reported flip/zero_level/walls against an independent recompute, so
 * any drift here silently defeats the check rather than catching a real bug (it was defeating
 * it: see `thermal-matrix-mirror.test.mjs`'s ORACLE PARITY tests and the companion staged
 * finding — the pre-fix inline copies of these two functions had genuinely drifted from the
 * real source, each in a way that made the validator either fabricate a wrong level the real
 * code correctly suppresses, or pick the wrong strike on an exact gamma tie).
 *
 * Known, accepted gap: `cumulativeGammaFlip`'s real counterpart
 * (`cumulativeGammaFlipDetail`) supports an optional `previousFlip` hysteresis argument so a
 * plausible crossing within `FLIP_HYSTERESIS_PCT` of the last reported flip wins over the
 * textbook "lowest plausible crossing" rule, to keep the level pinned across noisy adjacent
 * scans. This validator has no access to the server's previous snapshot, so it cannot replicate
 * hysteresis and always computes the hysteresis-free "lowest plausible" answer — a disclosed
 * limitation (can cause an occasional false FAIL right at a hysteresis boundary), not a silent
 * one like the two bugs this file fixes.
 */

const FLIP_MAX_DIST_PCT = 0.12;

/** Per-strike sign-crossing nearest spot (used for vex.flip, dex/charm.zero_level). */
export function zeroGammaFlip(strikeTotals, spot = 0) {
  const rows = Object.entries(strikeTotals)
    .map(([s, g]) => ({ strike: Number(s), gamma: g }))
    .filter((r) => Number.isFinite(r.strike) && Number.isFinite(r.gamma))
    .sort((a, b) => a.strike - b.strike);
  if (rows.length < 2) return null;

  const crossings = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    if ((a.gamma < 0 && b.gamma > 0) || (a.gamma > 0 && b.gamma < 0)) {
      const frac = (0 - a.gamma) / (b.gamma - a.gamma);
      crossings.push(Number((a.strike + (b.strike - a.strike) * frac).toFixed(2)));
    }
  }
  if (crossings.length) {
    if (spot > 0) {
      // A per-strike sign crossing can exist far from spot on a sparse/banded chain (few
      // contracts near ATM, real crossings only out at the edges) and "nearest of the crossings
      // we found" would then pick it even when it is the ONLY one, presenting an implausible
      // level as if it were real. Reject anything beyond the band and fall through to the
      // cumulative fallback below instead of returning a far-strike artifact — matches the real
      // `zeroGammaFlip`'s comment and behavior exactly (gex-cross-validation-core.ts:162-177).
      const plausible = crossings.filter((c) => Math.abs(c - spot) <= spot * FLIP_MAX_DIST_PCT);
      if (plausible.length) {
        return plausible.reduce((best, c) => (Math.abs(c - spot) < Math.abs(best - spot) ? c : best));
      }
      // No plausible per-strike crossing — fall through to the cumulative fallback below.
    } else {
      return crossings[crossings.length - 1];
    }
  }

  // Fallback: cumulative-sum crossing for profiles with no clean per-strike sign flip.
  const cum = [];
  let running = 0;
  for (const r of rows) { running += r.gamma; cum.push(running); }
  for (let i = 1; i < cum.length; i++) {
    const prevCum = cum[i - 1], nextCum = cum[i];
    if (prevCum !== 0 && nextCum !== 0 && Math.sign(nextCum) !== Math.sign(prevCum)) {
      const span = rows[i].strike - rows[i - 1].strike;
      const frac = prevCum / (prevCum - nextCum);
      const level = Number((rows[i - 1].strike + span * frac).toFixed(2));
      if (spot > 0 && Math.abs(level - spot) > spot * FLIP_MAX_DIST_PCT) continue;
      return level;
    }
  }
  return null;
}

/** Cumulative net-short→net-long crossing — lowest plausible within 12% of spot (gex.flip). */
export function cumulativeGammaFlip(strikeTotals, spot = 0) {
  const rows = Object.entries(strikeTotals)
    .map(([s, g]) => ({ strike: Number(s), gamma: g }))
    .filter((r) => Number.isFinite(r.strike) && Number.isFinite(r.gamma))
    .sort((a, b) => a.strike - b.strike);
  if (rows.length < 2) return null;

  const crossings = [];
  let cum = 0, prevStrike = rows[0].strike, prevCum = 0;
  for (const r of rows) {
    cum += r.gamma;
    if (prevCum <= 0 && cum > 0) {
      const frac = -prevCum / (cum - prevCum);
      crossings.push(Number((prevStrike + frac * (r.strike - prevStrike)).toFixed(2)));
    }
    prevStrike = r.strike;
    prevCum = cum;
  }
  if (crossings.length === 0) return null;
  if (!(spot > 0)) return crossings[crossings.length - 1];

  const plausible = crossings.filter((c) => Math.abs(c - spot) <= spot * FLIP_MAX_DIST_PCT);
  if (plausible.length === 0) return null;
  // Lowest plausible crossing — mirrors cumulativeGammaFlipDetail on server (#2417+). No
  // hysteresis here — see this module's header comment for why that gap is disclosed/accepted.
  return plausible.reduce((lowest, c) => (c < lowest ? c : lowest));
}

/**
 * Side-constrained max +/- strike above/below spot (wallsFromStrikeTotals rule).
 *
 * Entries are sorted ascending by strike before the scan, exactly like the real
 * `wallsFromStrikeTotals` — without it, an exact gamma tie between two strikes resolves to
 * whichever entry happens to come first in `Object.entries()` iteration order, which for
 * decimal string keys (e.g. SPX's "7700.5") is INSERTION order, not numeric order, and depends
 * on how the caller happened to build the object rather than on the actual gamma data. Sorting
 * first makes a tie deterministically keep the LOWER strike on every call, matching production.
 */
export function wallsFromStrikeTotals(strikeTotals, spot) {
  const constrained = typeof spot === "number" && Number.isFinite(spot) && spot > 0;
  let callWall = null, putWall = null, maxPos = 0, maxNeg = 0;
  const sortedEntries = Object.entries(strikeTotals).sort(([sa], [sb]) => Number(sa) - Number(sb));
  for (const [s, gRaw] of sortedEntries) {
    const strike = Number(s);
    const g = Number(gRaw);
    if (!Number.isFinite(strike) || !Number.isFinite(g)) continue;
    if (g > maxPos && (!constrained || strike > spot)) { maxPos = g; callWall = strike; }
    if (g < maxNeg && (!constrained || strike < spot)) { maxNeg = g; putWall = strike; }
  }
  return { pos: callWall, neg: putWall };
}
