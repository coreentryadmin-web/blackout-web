import { recomputeScopedGexLevels } from "@/lib/correctness/gex-odte-scope";
import { strikeTotalsForScope } from "@/features/vector/lib/vector-matrix-horizon";
import { shouldShowMatrixDriftPct } from "@/lib/gex-heatmap-display";
import { matrixShiftDeltaForStrikeScoped } from "@/lib/gex-shift-scope";
import type { GexShiftLike } from "@/lib/gex-shift-leaders";
import {
  fmtShiftPercentForStrike,
  shiftPercentForStrike,
  shiftToneFromPct,
} from "@/features/thermal/lib/gex-heatmap/shift-math";
import type { GexHeatmapLens } from "@/lib/gex-heatmap-display";
import { rowsInBand } from "@/features/vector/lib/vector-ladder-align";

export type OdteMatrixRow = {
  strike: number;
  /** Signed net dealer gamma ($) for the 0DTE column. */
  value: number;
  shiftDelta: number | null;
  driftLabel: string | null;
  /**
   * "pos" / "neg" / "flat" tone for `driftLabel`, rounded EXACTLY like
   * `fmtShiftPercentForStrike` (shift-math.ts). BUG FIX (round 575, 2026-11-14): the consumer
   * (`VectorOdteMatrixRail.tsx`) used to color/arrow this badge off the RAW, un-rounded
   * `shiftDelta` with a bare `>= 0` ternary, no neutral branch — the same sibling bug already
   * fixed today in GexHeatmap.tsx/ThermalCompactMatrix.tsx/SpxGexMatrixHeatmap.tsx — so a strike
   * whose shift rounds to a displayed "0%" still rendered the bullish arrow/color because
   * `0 >= 0` is true. Computing tone here, from the SAME rounded percent `driftLabel` uses,
   * closes it for this call site too.
   */
  shiftTone: "pos" | "neg" | "flat";
  isKing: boolean;
  isCallWall: boolean;
  isPutWall: boolean;
};

export type OdteMatrixBuildInput = {
  strikes: readonly number[];
  cells: Record<string, Record<string, number>>;
  /** Expiry columns included — one for 0DTE, many for weekly/monthly/all horizons. */
  scopeExpiries: readonly string[];
  spot: number | null;
  lens: GexHeatmapLens;
  shift: GexShiftLike | null | undefined;
  priceBand?: { min: number; max: number } | null;
};

export type OdteMatrixBuildResult = {
  rows: OdteMatrixRow[];
  spotIdx: number;
  peak: number;
  levels: ReturnType<typeof recomputeScopedGexLevels>;
};

function nearestStrikeIndex(strikes: readonly number[], spot: number | null): number {
  if (!strikes.length || spot == null || !Number.isFinite(spot)) return -1;
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < strikes.length; i++) {
    const d = Math.abs(strikes[i]! - spot);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** Build strike rows for the Vector matrix rail (gamma $ + intraday DR%). */
export function buildOdteMatrixRows(input: OdteMatrixBuildInput): OdteMatrixBuildResult {
  const { strikes, cells, scopeExpiries, spot, lens, shift, priceBand } = input;
  const activeShift = shift;
  const scoped = scopeExpiries.length > 0;

  const banded = rowsInBand(
    strikes.map((strike) => ({ strike })),
    priceBand,
    0.15,
    { anchor: spot }
  ).map((r) => r.strike);

  const levels =
    lens === "gex" && scoped
      ? recomputeScopedGexLevels(
          strikeTotalsForScope(cells, banded, scopeExpiries),
          spot ?? 0
        )
      : { king: null, callWall: null, putWall: null, flip: null, netTotal: 0 };

  let peak = 0;
  const raw: OdteMatrixRow[] = banded.map((strike, si) => {
    const n = scoped ? strikeTotalsForScope(cells, [strike], scopeExpiries)[String(strike)] ?? 0 : 0;
    peak = Math.max(peak, Math.abs(n));
    const shiftDeltaRaw = scoped
      ? matrixShiftDeltaForStrikeScoped({
          shift: activeShift,
          cells,
          selectedExpiries: [...scopeExpiries],
          strike,
        })
      : null;
    const shiftDelta = shiftDeltaRaw ?? null;
    const spotIdx = nearestStrikeIndex(banded, spot);
    const isSpotRow = si === spotIdx;
    const driftLabel =
      !isSpotRow && shouldShowMatrixDriftPct(si, spotIdx)
        ? fmtShiftPercentForStrike(n, shiftDelta)
        : null;

    return {
      strike,
      value: n,
      shiftDelta,
      driftLabel,
      shiftTone: shiftToneFromPct(shiftPercentForStrike(n, shiftDelta)),
      isKing: lens === "gex" && levels.king != null && strike === levels.king,
      isCallWall: levels.callWall != null && strike === levels.callWall,
      isPutWall: levels.putWall != null && strike === levels.putWall,
    };
  });

  const spotIdx = nearestStrikeIndex(
    raw.map((r) => r.strike),
    spot
  );

  return { rows: raw, spotIdx, peak, levels };
}
