import type { SpxDeskPayload } from "@/features/spx/lib/spx-desk";

/** Format a market-internal reading with an honest 'est.' suffix when proxy-derived. */
export function formatInternalReading(
  value: number | null | undefined,
  estimated: boolean | undefined,
  decimals = 0
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const base = value.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return estimated ? `${base} est.` : base;
}

/**
 * 3-way tone for a market-internal reading (NYSE TICK, ADD) that is a signed net count — never
 * a two-way `>= 0 ? bull : bear` split. `tick`/`add` are net advancing-minus-declining counts
 * that genuinely read exactly 0 in production (confirmed: `spx-desk.ts`'s own fallback/no-data
 * state sets both to literal `0`, and a live, non-degenerate breadth tape crosses zero routinely
 * intraday — not just as a sentinel). `SpxSniperHeader`'s TICK and ADD `StatPill`s previously
 * computed `tone={(desk?.tick ?? 0) >= 0 ? "bull" : "bear"}` directly inline: a flat/zero reading
 * displayed its honest plain "0" text (via `formatInternalReading`, no sign) but still painted a
 * hard bullish green pill (border + text), and — because the `?? 0` coalesce makes `null` take
 * the same branch as `0` — a MISSING reading (text "—", no data at all) painted the exact same
 * hard green, which is worse: a pill with nothing to show should never read as directionally
 * bullish. Same bug class as the GexHeatmap/ThermalCompactMatrix/VIX-regime-chip/vector-scanner
 * tone fixes this sweep already shipped (PRs #7964/#7962/#7961/#7958/#7960) — a UI chip's text
 * correctly shows a flat/absent value while its color still reads the raw, un-neutraled sign.
 */
export function internalReadingTone(value: number | null | undefined): "bull" | "bear" | "neutral" {
  if (value == null || !Number.isFinite(value)) return "neutral";
  if (value > 0) return "bull";
  if (value < 0) return "bear";
  return "neutral";
}

export function internalEstimatedTip(field: "tick" | "trin" | "add"): string {
  const names = { tick: "NYSE TICK", trin: "TRIN", add: "advance/decline" };
  return `${names[field]} is breadth-derived (estimated) — Polygon returned no live ${field === "add" ? "I:ADD" : `I:${field.toUpperCase()}`} print.`;
}

export function deskInternalsEstimated(desk?: SpxDeskPayload): {
  tick: boolean;
  trin: boolean;
  add: boolean;
} {
  return {
    tick: Boolean(desk?.internals_estimated?.tick),
    trin: Boolean(desk?.internals_estimated?.trin),
    add: Boolean(desk?.internals_estimated?.add),
  };
}

export function anyInternalsEstimated(desk?: SpxDeskPayload): boolean {
  const e = desk?.internals_estimated;
  return Boolean(e?.tick || e?.trin || e?.add);
}
