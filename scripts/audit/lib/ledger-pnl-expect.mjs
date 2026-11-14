/**
 * Mirror reconcileLedgerLivePnlPct / trimScaleBlendedPnlAtStop / PLAN_RULES.stop_pct
 * (src/lib/zerodte/marks-math.ts) for audit scripts.
 *
 * BUG FIX (found 2026-11-14): this mirror used to apply the trim-scale tranche blend to EVERY
 * `closed_reason === "stopped"` row whose peak cleared a flat [25, 50] threshold pair, regardless
 * of the row's own frozen exit policy or regime. Production's real `directionalClosedDisplayPnlPct`
 * does neither of those things:
 *   1. It gates on `exitMode` FIRST — "Only a row COMMITTED under trim_scale may be credited with
 *      banked tranches" (marks-math.ts's own comment). A row frozen under `ratchet` (C-tier/
 *      untiered plays commit under ratchet by default — see CLAUDE.md's exit-mode note) or with an
 *      unknown/legacy policy pins FLAT to PLAN_RULES.stop_pct on a stop, banking nothing on the way
 *      up. The old mirror never read `exit_policy_at_commit` at all, so it invented a blended
 *      "partial exits were taken" number for every ratchet row that happened to have peaked past its
 *      hardcoded floor — a false mismatch against the real (correct) -50% the board actually serves.
 *   2. The tranche thresholds are REGIME-CONDITIONED (`TRIM_SCALE_TRANCHES`: trend [40,80], neutral
 *      [20,50], range [15,40]) — the old mirror hardcoded [25, 50], which doesn't match ANY of the
 *      three real tables (closest, "neutral", is [20,50] — a 5-point drift on the first tranche) and
 *      never varied by `trim_regime` at all.
 * Both are read directly off the live ledger row (`exit_policy_at_commit`, `trim_regime`) — the
 * exact field names `src/lib/platform/zerodte-service.ts` stamps onto every served ledger row.
 */
const STOP_PCT = -50;
const TRIM_SCALE_TRANCHES = {
  trend: [40, 80],
  neutral: [20, 50],
  range: [15, 40],
};
const TRIM_TRANCHE_FRAC = 1 / 3;

function trimScaleTranchesArmed(peakPnlPct, regime) {
  if (peakPnlPct == null || !Number.isFinite(peakPnlPct)) return 0;
  const thresholds = TRIM_SCALE_TRANCHES[regime] ?? TRIM_SCALE_TRANCHES.neutral;
  let armed = 0;
  for (const t of thresholds) if (peakPnlPct >= t) armed += 1;
  return armed;
}

function trimScaleBlendedAtStop(peakPnlPct, regime) {
  const armed = trimScaleTranchesArmed(peakPnlPct, regime);
  if (armed === 0) return null;
  const thresholds = TRIM_SCALE_TRANCHES[regime] ?? TRIM_SCALE_TRANCHES.neutral;
  let blended = 0;
  let remaining = 1;
  for (let i = 0; i < armed; i++) {
    blended += TRIM_TRANCHE_FRAC * thresholds[i];
    remaining -= TRIM_TRANCHE_FRAC;
  }
  blended += remaining * STOP_PCT;
  return Math.round(blended * 100) / 100;
}

function peakPnlPct(entry, peak) {
  if (entry == null || entry <= 0 || peak == null) return null;
  return Math.round(((peak - entry) / entry) * 10000) / 100;
}

export function expectedLedgerPnlPct(row) {
  if (row.is_condor) {
    if (row.entry_premium != null && row.last_mark != null) {
      return Math.round(((row.entry_premium - row.last_mark) / row.entry_premium) * 10000) / 100;
    }
    return null;
  }
  if (row.closed_reason === "stopped") {
    // Only a row COMMITTED under trim_scale may be credited with banked tranches (ratchet/unknown
    // pins flat to the mechanical stop) — matches directionalClosedDisplayPnlPct exactly.
    if (row.exit_policy_at_commit !== "trim_scale") return STOP_PCT;
    const regime = row.trim_regime ?? "neutral";
    const managed = trimScaleBlendedAtStop(peakPnlPct(row.entry_premium, row.peak_premium), regime);
    return managed ?? STOP_PCT;
  }
  if (row.entry_premium != null && row.last_mark != null) {
    return Math.round(((row.last_mark - row.entry_premium) / row.entry_premium) * 10000) / 100;
  }
  return null;
}

export function ledgerPnlMatches(row, tolerance = 0.05) {
  const expected = expectedLedgerPnlPct(row);
  if (expected == null || row.live_pnl_pct == null) return true;
  return Math.abs(expected - row.live_pnl_pct) <= tolerance;
}
