// Single source of truth for the "compact signed dollar magnitude" formatter
// (e.g. "$38.2M" / "-$4.1K"). Dependency-free so it's safe to import from both
// server code and client components.
//
// MONEY-PATH INVARIANT: this MUST stay byte-identical in behavior to the ~15
// copies it replaces across polygon-options-gex.ts, gex-positioning.ts,
// spx-commentary.ts, gex-heatmap-display.ts, nighthawk/format.ts,
// nighthawk/grounding.ts, largo/flow-strike-stacks.ts, and zerodte/intel.ts —
// several of which rendered a DIFFERENT string for the same dollar figure
// (a real production data-correctness bug). Do not change the branch
// thresholds or decimal precision without auditing every call site.

/**
 * Absolute per-contract option-premium PRICE at 2dp, e.g. "$6.18" — never signed (a stop/entry/
 * mark/target price is a price, not a delta; callers that need a signed value format it
 * separately). This MUST round with the exact same algorithm `roundFloats` uses at every API
 * route boundary (`src/lib/round-floats.ts`: `Math.round(n * 100) / 100`, THEN stringify) rather
 * than calling `n.toFixed(2)` directly on the raw float — `toFixed` and `Math.round(n*100)/100`
 * can disagree by a full cent on an IEEE-754 double that lands near an exact half-cent boundary
 * (`(6.175).toFixed(2)` is `"6.17"` because 6.175 is actually stored as
 * 6.1749999999999998..., while `Math.round(6.175 * 100) / 100` is `6.18`, because the
 * floating-point *multiplication* rounds the other way first).
 *
 * Live repro (Ask Largo standing mandate, 2026-09-12): AAPL swing position #37's
 * `GET /api/market/swing/play-brief` response carried the SAME raw `mark` value twice — once as
 * a plain JSON number inside the response's own `briefContentKey` diagnostic field (which the
 * route wraps in `roundFloats()`, giving `6.18`), and once baked into the markdown "Position" and
 * "Trade manager read" sections via this module's OWN local `n.toFixed(2)` formatter, which
 * printed `"$6.17"` for the identical underlying number. `roundFloats()` cannot fix the markdown
 * copy because by the time it runs the number is already a string inside `body`/`markdown` — the
 * exact "systemic: several endpoints serve unrounded floats" class CLAUDE.md already names, one
 * layer deeper (a *consistently* wrong rounding, not a raw unrounded float). The same bug had
 * already been independently pasted into FOUR files (`play-brief.ts`'s `fmtUsd`,
 * `play-brief-narrative.ts`'s `fmtOptionUsd`, `play-brief-narrative-coaching.ts`'s `fmtUsd`,
 * `play-brief-intel.ts`'s `fmtUsd`) as an exact byte-for-byte copy — each one previously carried
 * (and was fixed for) the same *sign* defect on 2026-09-09/11, confirming they are the same
 * function maintained in four places rather than four independent designs. Centralizing here
 * fixes the rounding bug and removes the duplication in one pass, same as `fmtPremium` above.
 */
export function fmtOptionUsd(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `$${(Math.round(n * 100) / 100).toFixed(2)}`;
}

/**
 * Numeric sibling of fmtOptionUsd: same `Math.round(n * 100) / 100` rounding, returned as a
 * number rather than a formatted string. Use this to round a mark/execMark BASIS before feeding
 * it into percentage/distance math that is rendered next to that same basis's `fmtOptionUsd`
 * string — otherwise the percentage is computed from a raw sub-cent float the member never sees
 * (e.g. a true mid of $0.025 displays as "$0.03" but a room% computed from 0.025 against a $0.12
 * target reads +380%, while the two displayed dollar figures imply +300%). Live repro (Ask Largo
 * standing mandate, 2026-10-26, WEN SWING:WEN:2098 HOLD brief): "mark **$0.03**, needs **$0.12**
 * (+380% from here)" — a member doing the mental-math subtraction on the two numbers actually
 * printed gets a materially different, lower answer than the one stated.
 */
export function roundOptionUsd(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Bare (no `$`) price-LEVEL at 2dp, e.g. "152.04" — for underlying spot/wall/flip/pin levels,
 * never a dollar amount (those are `fmtOptionUsd` above). Same rounding-consistency requirement,
 * same fix: `Math.round(n * 100) / 100` THEN `.toFixed(2)`, matching `roundFloats` exactly,
 * rather than `n.toFixed(2)` directly, which can disagree by a full cent at an IEEE-754 half-cent
 * boundary (see `fmtOptionUsd`'s own header for the mechanism).
 *
 * THIRD OCCURRENCE of this exact bug class (Ask Largo standing mandate, 2026-09-21). `fmtOptionUsd`
 * above already documents two prior fixes for option-mark/stop/target dollar amounts (a sign defect
 * 2026-09-09, this same rounding mismatch 2026-09-12) — but those never covered the BARE price
 * levels (`spot`/`level.price`/wall/flip/pin) narrated across `play-brief-narrative.ts`,
 * `play-brief-narrative-coaching.ts`, `play-brief-intel.ts`, `play-brief.ts`, `play-brief-ladder.ts`
 * and `play-brief-diff.ts`, all of which independently call `n.toFixed(2)` on a raw float that is
 * ALSO exposed as a plain JSON number elsewhere in the same swing play-brief response (`envelope.
 * levels[].price`, `envelope.structureLadder`), which the route rounds via `roundFloats` at the
 * response boundary. Live repro (SPCX, 2026-09-21): the same request's narrative text read
 * "Spot **152.03**" (`n.toFixed(2)` on the raw float) while `envelope.levels` and
 * `envelope.structureLadder.spot` both carried the number `152.04` (`roundFloats`'s
 * `Math.round(n*100)/100` on the identical raw float) — two different values for the same fact in
 * one response, the exact Largo-contract precision violation (C9) `fmtOptionUsd`'s own history
 * already names.
 */
export function fmtPriceLevel(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return (Math.round(n * 100) / 100).toFixed(2);
}

/**
 * Signed percentage at N decimals (default 1), e.g. "+2.3%" / "-4.9%" — for a distance/change
 * percentage narrated in markdown alongside the SAME fact's own JSON number (an API route rounds
 * that number via `roundFloats()` at the response boundary). MUST round with the exact same
 * algorithm `roundFloats` uses (`Math.round(n * 10**digits) / 10**digits`, THEN stringify) rather
 * than calling `n.toFixed(digits)` directly on the raw float — see `fmtOptionUsd`'s header for why
 * `toFixed` and round-first-then-stringify can disagree at a half-unit boundary.
 *
 * FOURTH OCCURRENCE of this bug class (Ask Largo standing mandate, 2026-10-08), now at
 * PERCENTAGE/distance fields rather than dollar or bare-price-level ones. `fmtPct` had been
 * independently pasted, byte-identical modulo nullability, into FOUR files (`play-brief.ts`,
 * `play-brief-narrative.ts`, `play-brief-narrative-coaching.ts`, `play-brief-intel.ts`) — the
 * exact same four files `fmtOptionUsd`'s own history names for the money version of this bug —
 * and none of the four pre-rounded before `toFixed`. Combined with the swing play-brief API route
 * rounding `structureLadder` via `roundFloats()` (2dp, no `distancePct` override) and
 * `BieStructureLadder.tsx`'s own `fmtDist()` then re-rounding that ALREADY-2dp wire value to 1dp
 * again, the SAME underlying distance-to-level fact could display as two different percentages in
 * one response: live repro, raw `distancePct` -4.94999 read "-4.9%" in the narrative bullet text
 * (plain `toFixed(1)` on the raw float) and "-5.0%" in the structure-ladder visual (2dp-then-1dp
 * double round) for the identical rung — the exact Largo-contract precision violation (C9)
 * `fmtPriceLevel`'s own header already names, here at percentages instead of prices.
 *
 * Sign is read off the ROUNDED value, not the raw one (mirrors `rail-levels.ts`'s own
 * `formatDistance`): a raw value that rounds to exactly 0 at the requested precision (e.g. 0.04 at
 * 1dp) must read "0.0%", never the misleading "+0.0%" a raw-value sign check would produce.
 *
 * ROUNDS BY MAGNITUDE, THEN REAPPLIES SIGN (fixed 2026-10-26) — plain `Math.round(n*factor)/factor`
 * ties toward +Infinity (`Math.round(-13.5) === -13`, `Math.round(13.5) === 14`), which is a
 * direction-biased asymmetry: a NEGATIVE value sitting exactly on a display-precision tie rounds to
 * a SMALLER magnitude than the IDENTICAL positive magnitude would. Live repro: an Exec P&L line
 * computed as entry $14.80 / bid $14.60 → raw -1.35% → old `fmtPct(-1.35, 1)` rendered "-1.3%"
 * while `fmtPct(+1.35, 1)` rendered "+1.4%" for the same magnitude — a losing position's percentage
 * silently read as smaller (looked less bad) than the mirror-image winning one. Rounding
 * `Math.abs(n)` then reapplying `Math.sign(n)` makes both signs tie the same direction (away from
 * zero), matching how humans round signed percentages and how `roundFloats()` now rounds (this
 * module's own `.toFixed(2)` round-trip docs above describe the companion half-cent-boundary bug —
 * this is the companion SIGN bug at the same tie boundaries).
 */
export function fmtPct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const factor = 10 ** digits;
  // Math.sign(0) is 0, so n===0 harmlessly produces 0 below — verified, not assumed (see the
  // symmetric-pair tests). A negative n whose MAGNITUDE rounds to exactly 0 at this precision
  // (e.g. -0.03 at 1dp, not a tie — only a real tie like -0.05 reaches the ±0.5-away-from-zero
  // branch this fix changes) can leave `rounded` as a `-0` (Math.sign(-0.03) is -1, times a
  // Math.round() of 0, is -0 by IEEE-754 sign-of-product) — checked for a display artifact and
  // there isn't one: `(-0).toFixed(1)` is `"0.0"`, no stray minus, and `rounded > 0` is `false`
  // for both `-0` and `0`, so the `sign` branch below can't double up either. Nothing to guard.
  const rounded = (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(digits)}%`;
}

/**
 * Sign bucket of a percent AT THE SAME ROUNDING `fmtPct` uses, so a bull/bear (or up/down) TONE
 * decision can never disagree with the text `fmtPct` renders for the identical value.
 *
 * BUG FIX (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep). `fmtPct`
 * itself was already fixed (2026-10-26) to round the magnitude first and reapply sign, so its
 * OWN text can never show a self-contradictory "-0.0%". But every call site this audit checked —
 * `PlayTerminal.tsx` (the Legacy stream header's "from entry"/"Since flag"/"today" badges) and
 * `LegacyPlayDetailPanel.tsx` (the same three badges in the detail panel) — paired `fmtPct` for
 * the TEXT with a hand-rolled `rawValue > 0 ? "nh-deck-pos" : rawValue < 0 ? "nh-deck-neg" : ""`
 * for the TONE, reading the RAW, pre-rounding value instead of the same rounded one `fmtPct`
 * computed. That reintroduces the identical bug class one level up: a value like `-0.03` (at 1dp)
 * renders CORRECT flat text ("0.0%", via `fmtPct`'s own fix) but still paints a decisive
 * `nh-deck-neg` (red) tone, because `-0.03 < 0` is true even though it rounds to zero — a flat
 * position coloring red (or green, for the mirror `+0.03` case) despite its own text reading
 * zero. `pctSign` closes that gap: it is exported so a caller derives tone from this SAME
 * function (same `factor`/round/reapply-sign math as `fmtPct`), never from the raw input again.
 */
export function pctSign(n: number | null | undefined, digits = 1): "pos" | "neg" | "neutral" {
  if (n == null || !Number.isFinite(n)) return "neutral";
  const factor = 10 ** digits;
  const rounded = (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
  if (rounded > 0) return "pos";
  if (rounded < 0) return "neg";
  return "neutral";
}

/** Compact signed dollar magnitude, e.g. "$38.2M" / "-$4.1K". */
export function fmtPremium(n: number | null): string {
  // NaN/Infinity guard (not just null): these formatters are used pervasively by desk
  // components, and one NaN input (a failed Number() upstream) rendered a literal
  // "$NaN" on the member UI. An unrepresentable number displays as the same honest
  // em-dash a missing one does.
  if (n == null || !Number.isFinite(n)) return "—";
  // Sign OUTSIDE the currency glyph so negatives read "-$1.2M", never "$-1.2M".
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  // Billions branch BEFORE the millions branch — otherwise Net GEX (≈ -$5B) printed
  // "$5000.0M" instead of "$5.0B" (GexDealerPanel.tsx:39). Mirrors the sibling
  // fmtMoney formatters (GexHeatmap.tsx:254, gex-positioning.ts:80).
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) {
    const m = abs / 1_000_000;
    // A value that ROUNDS to 1000 of this unit belongs in the next unit up, not an
    // overflowed four-digit label (e.g. 999_950_000 must read "$1.0B", never "$1000.0M").
    if (Math.round(m * 10) / 10 >= 1000) return `${sign}$${(abs / 1_000_000_000).toFixed(1)}B`;
    return `${sign}$${m.toFixed(1)}M`;
  }
  // Below $10K, keep 1 decimal so $1.4K and $1.5K don't collapse to the same
  // string (premium size is the signal); $10K+ stays whole-K for compactness.
  if (abs >= 1_000) {
    const k = abs / 1_000;
    if (k < 10) return `${sign}$${k.toFixed(1)}K`;
    // Same overflow-into-next-unit guard as the millions branch above (e.g. 999_700
    // must read "$1.0M", never "$1000K").
    if (Math.round(k) >= 1000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
    return `${sign}$${k.toFixed(0)}K`;
  }
  return `${sign}$${abs.toFixed(0)}`;
}
