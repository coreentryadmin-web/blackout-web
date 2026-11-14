"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { gammaShareByExpiry } from "@/features/thermal/lib/gex-heatmap/per-expiry-levels";
import { recomputeLevels } from "@/features/thermal/lib/gex-heatmap/recompute-levels";
import { fmtMoney, fmtMoneySigned } from "@/features/thermal/lib/gex-heatmap-money-format";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { clsx } from "clsx";
import {
  Panel,
  Badge,
  EmptyState,
  Skeleton,
  Tabs,
  TabList,
  Tab,
  TabPanels,
  TabPanel,
} from "@/components/ui";
import { Button } from "@/components/ui/Button";
import { AnchorGlyph, PanelLabel } from "@/features/thermal/lib/gex-heatmap/primitives";
import { ThermalSkeleton } from "@/features/thermal/components/ThermalSkeleton";
import ThermalTripleDesk, {
  type ThermalTripleDeskHandle,
} from "@/features/thermal/components/ThermalTripleDesk";
import { ThermalGridSectorPicker } from "@/features/thermal/components/ThermalGridSectorPicker";
import { GreeksDistributionPanel } from "@/features/thermal/components/GreeksDistributionPanel";
import { ThetaDistributionPanel } from "@/features/thermal/components/ThetaDistributionPanel";
import {
  buildThermalUrlSearch,
  keyLevelsKicker,
  keyLevelsFootnoteCompact,
  netFlowHeaderTooltip,
  parseThermalTicker,
  parseThermalUrlState,
  shouldForceMatrixRefresh,
  thermalQuoteBadge,
  spotSourceBadge,
  shiftPanelEmptyDescription,
  shiftBasisFootnote,
  horizonWallsSummary,
  type ThermalComparePresetId,
  type ThermalLens,
  type ThermalSpotSource,
} from "@/features/thermal/lib/thermal-desk-state";
// Canonical cash-RTH gate — holiday- and early-close-aware, and documented safe on the client.
import { isEtCashRth } from "@/lib/et-market-hours";
import {
  orderComparePresetTickers,
  resolveComparePresetIdForTicker,
  thermalComparePreset,
} from "@/features/thermal/lib/thermal-compare-presets";
import { prefetchGexHeatmapTickers } from "@/lib/gex-heatmap-prefetch";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import {
  downloadElementPng,
  thermalCaptureFilename,
  type ThermalCaptureView,
} from "@/features/thermal/lib/capture-desk-png";
// Client-safe by construction — heatmap-allowlist.ts is a pure data + predicate module and
// deliberately does NOT `import "server-only"` (see the note at the top of that file).
import { isHeatmapOverlayAllowed } from "@/lib/heatmap-allowlist";
import { GEX_KING_COMPACT_LABEL, GEX_KING_DUAL_LABEL, GEX_KING_NODE_HELP } from "@/lib/gex-king-node-labels";
import {
  shiftPercentForStrike,
  fmtShiftPercentForStrike,
  shiftToneFromPct,
} from "@/features/thermal/lib/gex-heatmap/shift-math";
import { createPulseEventSource, type PulseStreamSnapshot } from "@/lib/api";
import { usePollIntervalMs, useEtMarketOpen } from "@/hooks/use-et-market-open";
import { resetIosViewport } from "@/hooks/useIosKeyboardInset";
import { useLiveQuoteStream } from "@/hooks/useLiveQuoteStream";
import { todayEt } from "@/lib/et-date";
import { isTradingDayEt } from "@/features/nighthawk/lib/session";
import { rebaseChangePct, referenceCloseFromSnapshot } from "@/lib/providers/change-pct";
import {
  pulseChangePctFromPriorClose,
  restAnchoredIndexChangePct,
} from "@/features/spx/lib/spx-change-anchor";
import { forcedFlowBetween, wallMarkerRowIndex } from "@/lib/gex-depth";
import {
  fmtHeatmapExpiry,
  fmtHeatmapMoneySigned,
  fmtHeatmapStrike,
  heatmapCellStyle,
  heatmapCellTextStyle,
  heatmapMatrixExtremeCellStyle,
  heatmapLegendItems,
  isHeatmapTopHighlightRank,
  resolveHeatmapTopHighlightCellStyle,
  shouldShowMatrixDriftPct,
  type GexHeatmapLens,
} from "@/lib/gex-heatmap-display";
import { compactPerExpiryTopHighlights } from "@/features/thermal/lib/thermal-compact-matrix";
import { depthBandForPrice } from "@/lib/gex-depth";
import {
  readGexHeatmapSessionCache,
  writeGexHeatmapSessionCache,
} from "@/lib/gex-heatmap-session-cache";
import { matrixShiftDeltaForStrikeScoped } from "@/lib/gex-shift-scope";
import {
  depthScopeUsesNearTermFallback,
  resolveDepthForScope,
} from "@/lib/gex-depth-scope";
import {
  gexMatrixShiftCellKey,
  matrixShiftForLens,
  matrixShiftSinceMs,
  pickGexShiftLeaderCells,
  pickGexShiftLeaders,
} from "@/lib/gex-shift-leaders";
import { GexMatrixShiftBadge } from "@/components/gex/GexMatrixShiftBadge";
import { GexShiftLeadersStrip } from "@/components/gex/GexShiftLeadersStrip";
import { ThermalRegimeStrip } from "@/features/thermal/components/ThermalRegimeStrip";
import { ThermalSessionTimeline } from "@/features/thermal/components/ThermalSessionTimeline";
import { ThermalSavedDesksMenu } from "@/features/thermal/components/ThermalSavedDesksMenu";
import { buildThermalRegimeStrip } from "@/features/thermal/lib/thermal-regime-strip";
import type { ThermalFlipReason } from "@/features/thermal/lib/thermal-flip-reason";
import type { ThermalSavedDesk } from "@/features/thermal/lib/thermal-saved-desks";
import { ThermalIntensityRail } from "@/features/thermal/components/ThermalIntensityRail";
import {
  THERMAL_INTENSITY_MARKER_GLYPH,
  thermalIntensityMarkerForRow,
} from "@/features/thermal/lib/thermal-intensity";

/** GEX regime read derived server-side from spot vs the gamma flip. */
type GexRegime = {
  flip: number | null;
  posture: "long" | "short" | null;
  read: string;
};

/** VEX regime read derived server-side from the net dealer vanna sign. */
type VexRegime = {
  posture: "positive" | "negative" | null;
  read: string;
};

/**
 * DEX regime read — derived server-side from the net dealer dollar-DELTA sign.
 * 'long' → dealers sell rallies / buy dips (stabilizing); 'short' → amplifies trend.
 */
type DexRegime = {
  posture: "long" | "short" | null;
  read: string;
};

/** CHARM regime read — derived server-side from the net dealer dollar-CHARM sign. */
type CharmRegime = {
  posture: "positive" | "negative" | null;
  read: string;
};

/** Net dealer dollar-gamma block. */
type GexBlock = {
  cells: Record<string, Record<string, number>>;
  strike_totals: Record<string, number>;
  call_wall: number | null;
  put_wall: number | null;
  total: number;
  flip: number | null;
  flip_reason?: ThermalFlipReason;
  regime: GexRegime;
  walls_by_horizon?: Array<{
    label: string;
    callWall: number | null;
    putWall: number | null;
  }>;
};

/** Net dealer dollar-vanna block. */
type VexBlock = {
  cells: Record<string, Record<string, number>>;
  strike_totals: Record<string, number>;
  pos_wall: number | null;
  neg_wall: number | null;
  total: number;
  flip: number | null;
  regime: VexRegime;
};

/**
 * Net dealer dollar-DELTA block (DEX lens). SAME MetricBlock shape as gex/vex except it has a
 * `zero_level` (per-strike net-delta sign-crossing nearest spot) in place of walls/flip/max-pain.
 */
type DexBlock = {
  cells: Record<string, Record<string, number>>;
  strike_totals: Record<string, number>;
  total: number;
  zero_level: number | null;
  regime: DexRegime;
};

/** Net dealer dollar-CHARM block (delta-decay / pinning lens). Same shape as DexBlock. */
type CharmBlock = {
  cells: Record<string, Record<string, number>>;
  strike_totals: Record<string, number>;
  total: number;
  zero_level: number | null;
  regime: CharmRegime;
};

/**
 * Server-computed alert event — a pure diff of the prior history snapshot vs the current sample.
 * Never fabricated client-side; comes free on the already-polled 20s matrix payload.
 */
type GexEvent = {
  type: "flip_crossed" | "wall_broken" | "regime_flipped" | "net_gex_sign_flipped";
  severity: "info" | "warn";
  message: string;
  level?: number;
  direction?: string;
  at: string;
};

/** Gamma flip migration over the shift window — earlier → current. */
type FlipMigration = { from: number | null; to: number | null; delta_pts: number | null };

/** How a single wall moved over the shift window. */
type WallChange = {
  from: number | null;
  to: number | null;
  moved_pts: number | null;
  grew_pct: number | null;
};

/**
 * Intraday GEX migration (build/melt + flip drift) computed server-side and cached with the
 * matrix. `available:false` (status 'collecting') until ≥2 positioning snapshots accumulate —
 * the client never fabricates a shift. GEX-only for now; VEX migration is future work.
 */
type GexShift = {
  available: boolean;
  status?: "collecting";
  delta_by_strike?: Record<string, number>;
  flip_migration?: FlipMigration;
  wall_changes?: { call_wall: WallChange; put_wall: WallChange };
  summary?: string;
  since_ms?: number;
  baseline_ts?: number;
};

/**
 * Cross-tool overlays from the route (browser-safe shapes — NO server import).
 * Flow-per-strike is keyed by strike string; dark-pool levels are price lines.
 * Either may be null when its upstream feed is unavailable.
 */
type FlowByStrike = { call_prem: number; put_prem: number; net_prem: number };
type DarkPoolLevel = { price: number; notional: number };
type Overlays = {
  flow_by_strike: Record<string, FlowByStrike> | null;
  dark_pool_levels: DarkPoolLevel[] | null;
};

/** Restructured payload from /api/market/gex-heatmap: shared axes + gex/vex blocks. */
/** Wire form of the depth ladder — mirrors GexDepthBlock in polygon-options-gex.ts. */
type GexDepthPayload = {
  levels: Array<{
    price: number;
    /** Signed dollars: positive = dealers must BUY, negative = must SELL. */
    notional: number;
    cumulative: number;
    direction: "buy" | "sell" | "flat";
    gamma: number;
  }>;
  max_abs_notional: number;
  crossing: number | null;
  peak_buy: number | null;
  peak_sell: number | null;
  range_pct: number;
  step_pct: number;
  calibration_factor: number;
  contracts_used: number;
};

type GexHeatmapResponse = {
  available: boolean;
  underlying?: string;
  spot?: number;
  change_pct?: number;
  spot_source?: ThermalSpotSource;
  asof?: string;
  expiries?: string[];
  strikes?: number[];
  max_pain?: number | null;
  /** Per-expiry max pain — `expiry -> strike | null`. Optional: absent on older cached payloads,
   *  in which case the Key Levels row falls back to the front-expiry `max_pain` above. */
  max_pain_by_expiry?: Record<string, number | null>;
  gex?: GexBlock;
  vex?: VexBlock;
  /**
   * Net dealer dollar-DELTA + dollar-CHARM blocks (additive — absent on older caches).
   * Same MetricBlock shape as gex/vex but with `zero_level` instead of walls/flip/max-pain.
   */
  dex?: DexBlock;
  charm?: CharmBlock;
  /** Intraday gamma migration (GEX-only). Present whenever a matrix is returned. */
  shift?: GexShift;
  /** Intraday VANNA migration — same GexShift shape as `shift`. Additive (absent on older caches). */
  vex_shift?: GexShift;
  /** Intraday DEX migration — same GexShift shape. Additive (absent on older caches). */
  dex_shift?: GexShift;
  /** Intraday CHARM migration — same GexShift shape. Additive (absent on older caches). */
  charm_shift?: GexShift;
  /**
   * Server-computed alert events for this sample vs the prior snapshot. Additive — absent on
   * cold history (<2 snapshots), empty array when nothing crossed. Never fabricated client-side.
   */
  events?: GexEvent[];
  /**
   * Day-over-day EOD HISTORY context (GEX-anchored — flip/walls/net-GEX are gamma concepts).
   * Present only when ≥1 prior trading-day snapshot exists; absent on cold history (the norm
   * until the EOD cron has run a few sessions). Browser-safe shape — NO engine runtime import.
   * Each delta is null when its prior value is missing, so a partial prior never fabricates a
   * change. Deltas: levels in points (current − prior trading day), net_gex in dollars.
   */
  history_context?: {
    prior_close: {
      date: string;
      flip: number | null;
      call_wall: number | null;
      put_wall: number | null;
      net_gex: number | null;
      max_pain: number | null;
    } | null;
    flip_delta_pts: number | null;
    call_wall_delta_pts: number | null;
    put_wall_delta_pts: number | null;
    net_gex_delta: number | null;
    recent_flip_range: { min: number; max: number } | null;
    recent_spot_range: { min: number; max: number } | null;
    sessions: number;
  };
  overlays?: Overlays;
  /** SYNTHETIC ORDER BOOK — forced dealer hedging flow per price band. Server-computed (repricing
   *  the chain needs per-contract IV the client never receives) and OPTIONAL: absent on a legacy
   *  cached payload, and deliberately DROPPED rather than pruned across the ET rollover. */
  depth?: GexDepthPayload;
  /** Per-expiry / preset forced-flow ladders keyed by date or sorted `exp|exp` join. */
  depth_by_scope?: Record<string, GexDepthPayload>;
  /** Near-term expiry set that feeds walls/flip — authoritative for wall-scope chip. */
  near_term_expiries?: string[];
  /** Overlay sample time (#9) — the dark-pool / flow-by-strike overlays ride a separate ~30s
   *  cache (dark-pool source under it up to ~2min), so they can be staler than the matrix.
   *  Surfaced so the overlay legend can show its own "as of …" instead of implying matrix
   *  freshness. null when no overlays were served. */
  overlays_at?: string | null;
  /** Night Hawk active-play context — present when a NH edition from the last 24h has a play
   *  for this ticker. null when no current play exists. Never fabricated. */
  nighthawk_context?: {
    play_direction: string;
    target_strike: string | number | null;
    grade: string;
    summary: string;
  } | null;
  /** UW oracle cross-check (preset tickers) — same block SPX Slayer matrix surfaces. */
  cross_validation?: {
    callWallMatch: boolean;
    putWallMatch: boolean;
    flipMatch: boolean;
    divergence: number | null;
    uw_asof: string | null;
  } | null;
  /** True when the option chain hit the pagination guard — walls/OI may understate. */
  chain_truncated?: boolean;
  error?: string;
};

/** A non-null history_context narrowed for convenience in the GEX-lens render paths. */
type HistoryContext = NonNullable<GexHeatmapResponse["history_context"]>;

type TickerSearchResult = { ticker: string; name: string; type?: string };

/**
 * Live spot tape from /api/market/quote — polled fast (~1.5s) so the header price
 * updates live while the gamma matrix stays on its own 20s cache. Browser-safe shape
 * (no server import): index spot is true WS (`source:'ws'`), stocks/ETFs are
 * ~1.5s shared-cached REST (`source:'rest'`). `available:false` until the first read.
 */
type QuoteResponse = {
  available: boolean;
  ticker?: string;
  price?: number;
  change_pct?: number;
  source?: "ws" | "rest";
  asof?: string;
};

async function fetchQuote(url: string): Promise<QuoteResponse> {
  const res = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
  });
  if (!res.ok) throw new Error(`quote → ${res.status}`);
  return res.json();
}

async function fetchGexHeatmap(url: string): Promise<GexHeatmapResponse> {
  const res = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Cache-Control": "no-cache", Pragma: "no-cache" },
  });
  if (!res.ok) throw new Error(`GEX heatmap → ${res.status}`);
  return res.json();
}

/**
 * Signed point delta for level moves vs prior close, e.g. "+5.0" / "-12.5" / "held".
 * An exact zero (no change) reads "held" so the chip carries a plain-language meaning.
 * Fractional points round to 1dp; whole points print clean (no trailing ".0" noise on big
 * index strikes is acceptable — we keep 1dp for consistency with the spec's "+5.0").
 */
function fmtPtsDelta(n: number): string {
  if (n === 0) return "held";
  const sign = n > 0 ? "+" : "";
  // Whole numbers print without a decimal; fractional keep 1dp.
  const body = Number.isInteger(n) ? String(n) : n.toFixed(1);
  return `${sign}${body}`;
}

function fmtPct(n: number): string {
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

/** Spot/price with fixed 2-dp precision and thousands grouping, e.g. "5,925.42". */
function fmtSpot(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Compact strike label, e.g. "740" or "5,925". */
function fmtStrike(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

/** Format an expiry (YYYY-MM-DD) as a compact column header, e.g. "Jun 27". */
function fmtExpiry(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[m - 1]} ${d}`;
}

/** The raw third Friday of a calendar month, as YYYY-MM-DD (no holiday adjustment). */
function thirdFridayYmdClient(year: number, month1: number): string {
  const first = new Date(Date.UTC(year, month1 - 1, 1));
  const dow = first.getUTCDay(); // 0=Sun..6=Sat
  const firstFriday = 1 + ((5 - dow + 7) % 7);
  const day = firstFriday + 14;
  return `${year}-${String(month1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The REAL standard-monthly options expiration for a month — the third Friday, ROLLED BACK to
 * the preceding trading day when that Friday is a market holiday.
 *
 * BUG THIS FIXES. `isMonthlyExpiry` used to test `d === firstFriday + 14` with no holiday
 * adjustment, so it mislabeled the two real holiday-landing months swept 2024-2028 — 2026-06-19
 * and 2027-06-18 (both Juneteenth) — where the LISTED contract settles the preceding trading day
 * instead (equity/index options can never expire on a day the market is closed). On those two
 * expiries this function returned false for the column that actually IS that month's monthly
 * OpEx, so it lost the gold far-dated tint, dropped out of `monthlyExpiries` (undercounting the
 * "Monthly" horizon preset and the per-expiry chip badge), and was wrongly folded into
 * `nearExpiries` — diluting the walls/flip/net-GEX levels a member sees under the "Near"
 * horizon filter with the dominant OpEx column that filter exists to exclude.
 *
 * Mirrors the server-side `monthlyExpiryYmd` (meridian-timeline.ts) holiday-roll exactly, same
 * `isTradingDayEt` source of truth — reimplemented here (not imported) because that module
 * transitively imports `server-only` and this component is "use client".
 */
function monthlyExpiryYmdClient(year: number, month1: number): string {
  const friday = thirdFridayYmdClient(year, month1);
  if (isTradingDayEt(friday)) return friday;
  const [y, m, d] = friday.split("-").map(Number) as [number, number, number];
  for (let back = 1; back <= 7; back += 1) {
    const dt = new Date(Date.UTC(y, m - 1, d - back));
    const ymd = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
    if (isTradingDayEt(ymd)) return ymd;
  }
  return friday;
}

/**
 * True when a YYYY-MM-DD is a standard US monthly options expiration (the THIRD FRIDAY, holiday-
 * rolled when needed — see `monthlyExpiryYmdClient`) — the far-dated columns the server now
 * appends (monthly + quarterly OpEx carry the dominant dealer walls). Used to classify expiries
 * into the "monthly" horizon and to badge the far-dated matrix columns. Tolerant: a malformed
 * date → false.
 */
function isMonthlyExpiry(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return false;
  return monthlyExpiryYmdClient(y, m) === ymd;
}

type Lens = "gex" | "vex" | "dex" | "charm";

/**
 * Per-lens color identity (brand tokens only, never grey) — each lens keeps a distinct
 * POSITIVE identity, while the NEGATIVE side is the shared bear-red #ff2d55 across all
 * four lenses (negative exposure is the bearish / short side — semantically red, never
 * the off-brand violet, which is HELIX's identity not Heatmaps'):
 *  - GEX:   positive = bull green #a3e635, negative = bear red #ff2d55
 *  - VEX:   positive = sky    #7dd3fc,     negative = bear red #ff2d55
 *  - DEX:   positive = cyan   #22d3ee,     negative = bear red #ff2d55 (net dealer delta)
 *  - CHARM: positive = gold   #ffd23f,     negative = bear red #ff2d55 (delta-decay / pinning)
 */
const LENS_COLORS: Record<Lens, { posRgb: string; negRgb: string; posHex: string; negHex: string }> = {
  gex: { posRgb: "0,230,118", negRgb: "255,45,85", posHex: "#a3e635", negHex: "#ff2d55" },
  vex: { posRgb: "125,211,252", negRgb: "255,45,85", posHex: "#7dd3fc", negHex: "#ff2d55" },
  dex: { posRgb: "34,211,238", negRgb: "255,45,85", posHex: "#22d3ee", negHex: "#ff2d55" },
  charm: { posRgb: "255,210,63", negRgb: "255,45,85", posHex: "#ffd23f", negHex: "#ff2d55" },
};

/** Convenience: lenses that carry walls/flip/max-pain (GEX/VEX) vs zero_level lenses (DEX/CHARM). */
function isWallLens(l: Lens): l is "gex" | "vex" {
  return l === "gex" || l === "vex";
}

/**
 * Per-lens display vocabulary — parameterizes the profile / curve / matrix copy so all four
 * lenses share one block-shape-agnostic render path. `pivot`/`pivotShort` name the central
 * divider (γ/vanna flip for GEX/VEX, delta-/charm-zero for DEX/CHARM); `pos`/`neg` name the
 * two halves; `unit` is the noun used in totals. Brand-token colors come from LENS_COLORS.
 */
type LensVocab = {
  /** Short tab + profile title noun, e.g. "Gamma" / "Vanna" / "Delta" / "Charm". */
  noun: string;
  /** The central pivot label, e.g. "γ flip" / "vanna flip" / "δ-zero" / "charm-zero". */
  pivot: string;
  /** Positive-side label, e.g. "long γ" / "pos vanna" / "long δ" / "+charm". */
  pos: string;
  /** Negative-side label, e.g. "short γ" / "neg vanna" / "short δ" / "−charm". */
  neg: string;
  /** Total noun, e.g. "$-gamma" / "$-vanna" / "$-delta" / "$-charm". */
  unit: string;
};

/**
 * Depth-ladder colours. Deliberately NOT the GEX cell palette: the matrix encodes the SIGN of an
 * exposure, whereas the ladder encodes a DIRECTION OF TRADE. Reusing green/red there would imply
 * "buying is bullish", which is exactly backwards in a short-gamma regime where forced buying is
 * what accelerates a squeeze. Emerald/rose read as buy/sell on a ladder, the way a DOM does.
 */
const DEPTH_BUY_HEX = "#34d399";
const DEPTH_SELL_HEX = "#fb7185";

const LENS_VOCAB: Record<Lens, LensVocab> = {
  gex: { noun: "Gamma", pivot: "γ flip", pos: "long γ", neg: "short γ", unit: "$-gamma" },
  vex: { noun: "Vanna", pivot: "vanna flip", pos: "pos vanna", neg: "neg vanna", unit: "$-vanna" },
  dex: { noun: "Delta", pivot: "δ-zero", pos: "long δ", neg: "short δ", unit: "$-delta" },
  charm: { noun: "Charm", pivot: "charm-zero", pos: "+charm", neg: "−charm", unit: "$-charm" },
};

// ---------------------------------------------------------------------------
// Client-side per-expiry re-aggregation + wall/flip recompute (Rank 5)
// ---------------------------------------------------------------------------

/**
 * Re-sum a lens's `cells[strike][expiry]` over a chosen set of expiries entirely
 * client-side, producing filtered per-strike totals keyed by strike string. When
 * `selected` is null we fall back to the server `strike_totals` so "All" exactly
 * reproduces today's behavior (no re-sum drift); when a subset is chosen we sum the
 * matching expiry columns. Zero refetch — both `cells` and `strike_totals` ship in
 * the same payload.
 */
function filterStrikeTotals(
  cells: Record<string, Record<string, number>>,
  strikeTotals: Record<string, number>,
  selected: string[] | null
): Record<string, number> {
  if (selected == null) return strikeTotals;
  const out: Record<string, number> = {};
  for (const [strike, byExpiry] of Object.entries(cells)) {
    let sum = 0;
    for (const exp of selected) {
      const v = byExpiry[exp];
      if (typeof v === "number") sum += v;
    }
    if (sum !== 0) out[strike] = sum;
  }
  return out;
}

/**
 * The ANCHOR strike = argmax over strikes of |aggregate net exposure| — the single
 * dominant dealer-gamma concentration in the current view (the strongest pin/anchor).
 * Computed from the SAME per-strike totals the caller is rendering (server `strike_totals`
 * for the all-expiry matrix, the client-filtered totals for a scoped profile) so the marker
 * always lands on the bar/row it's looking at.
 *
 * Null-safe + tie-stable: empty input → null; on an exact |value| tie the FIRST strike
 * (lowest, ascending) wins deterministically so the anchor never flickers between equals.
 * Zero-only input (every total 0) → null (no anchor to mark). No Math.random/Date — pure
 * over the passed totals, so it's safe in render (#418).
 */
function anchorStrike(totals: Record<string, number>): number | null {
  let anchor: number | null = null;
  let best = 0;
  // Ascending strike order makes the tie-break deterministic (first/lowest strike wins).
  const entries = Object.entries(totals)
    .map(([s, v]) => ({ strike: Number(s), value: v }))
    .filter((e) => Number.isFinite(e.strike))
    .sort((a, b) => a.strike - b.strike);
  for (const e of entries) {
    const mag = Math.abs(e.value);
    // Strict `>` keeps the first strike on a tie; `mag > 0` skips zero-only totals.
    if (mag > best) {
      best = mag;
      anchor = e.strike;
    }
  }
  return anchor;
}

/** Plain-language per-metric explainers — the SpotGamma "legibility" layer (Rank 8). */
const METRIC_HELP = {
  gammaFlip:
    "Near-term aggregate: the pivot strike where net dealer gamma flips sign. Above it dealers are long gamma (they dampen moves → range-bound); below it they're short gamma (they amplify moves → vol expansion). Differs from 0DTE-only flip lines on other tools.",
  callWall:
    "Near-term aggregate: the strike with the most positive dealer gamma across the next ~2 weeks of expiries — an upside anchor that often acts as resistance. Excludes far monthly OpEx (those peaks show as gold matrix cells, not this bar).",
  /** Mirror of putWallAboveSpot — resistance BELOW price is equally incoherent as a level. */
  callWallBelowSpot:
    "Near-term aggregate: the strike with the most positive dealer gamma across the next ~2 weeks of expiries. It currently sits BELOW spot, so it is a concentration of dealer call gamma rather than a resistance level. Excludes far monthly OpEx.",
  putWall:
    "Near-term aggregate: the strike with the most negative dealer gamma across near-term expiries — typically downside support. Excludes far monthly OpEx (purple matrix cell peaks can land on a different strike).",
  /**
   * Shown INSTEAD of the copy above when the most-negative strike sits ABOVE spot.
   *
   * The wall is defined by the SIGN of net dealer gamma, not by its position relative to price, so
   * it can legitimately land above spot — live on 2026-08-12, SPX spot 7752 with 8000 at -1.605B
   * beating 7400 at -1.485B, most likely an 8/21 OpEx line. The number is not wrong.
   *
   * What IS wrong is calling it support. A member reading "Put Wall 8000" on a chart trading at
   * 7752 understands "support 250 points above me", which is incoherent as a level and is the one
   * reading the tile must never invite. Naming it a dealer-gamma concentration keeps the number
   * honest under either interpretation.
   */
  putWallAboveSpot:
    "Near-term aggregate: the strike with the most negative dealer gamma across near-term expiries. It currently sits ABOVE spot, so it is a concentration of dealer put gamma rather than a support level — the nearest support is the strongest negative strike BELOW price. Excludes far monthly OpEx.",
  maxPain:
    "Front/nearest expiry only: the strike where the most option open interest expires worthless for that settlement date — OI-gravity for one expiry, not summed across the chain.",
  netGex:
    "Near-term aggregate: total net dealer dollar-gamma across the next ~2 weeks of expiries. Positive = net long gamma (dealers fade moves); negative = net short gamma (dealers chase moves).",
  vannaFlip:
    "The strike where net dealer vanna flips sign — the pivot for how dealer hedging reacts to changes in implied volatility.",
  posVannaWall: "The strike with the most positive dealer vanna — where vol-driven hedging adds to directional moves.",
  negVannaWall: "The strike with the most negative dealer vanna — where vol-driven hedging fades directional moves.",
  netVex: "Total net dealer dollar-vanna — the aggregate sensitivity of dealer hedging to shifts in implied volatility.",
  spot: "The current underlying price — where the tape sits relative to the structural levels below.",
  deltaZero:
    "The strike where net dealer dollar-delta flips sign — the pivot between stabilizing (long-delta) and trend-amplifying (short-delta) hedging.",
  netDex:
    "Total net dealer dollar-delta. Long → dealers sell rallies / buy dips (mean-reverting, stabilizing); short → they buy rallies / sell dips (trend-amplifying, destabilizing).",
  dexPosture:
    "Net dealer delta sign. Long = stabilizing (dealers fade the move); short = destabilizing (dealers chase the move).",
  charmZero:
    "The strike where net dealer dollar-charm flips sign — the axis of delta-decay pinning pressure that strengthens into OPEX / the close.",
  netCharm:
    "Total net dealer dollar-charm (delta decay). As expiry nears, this passive hedging flow pins price toward heavy strikes — strongest pre-OPEX and end-of-day.",
  charmPosture:
    "Net dealer charm sign. Positive → decay pins price UP toward heavy strikes; negative → it drags price DOWN. Both intensify as expiration approaches.",
} as const;

const PRESET_TICKERS = [
  "SPY", "SPX", "QQQ", "IWM", "NVDA", "TSLA", "AAPL", "AMD", "META", "AMZN", "GOOGL",
];

// ---------------------------------------------------------------------------
// Exposure profile (the hero) — vertical strike ladder of net exposure bars
// ---------------------------------------------------------------------------

type ProfileRow = {
  strike: number;
  value: number;
  isSpot: boolean;
  isPosWall: boolean;
  isNegWall: boolean;
  /** HELIX net premium flow hitting this strike today, or null when no overlay data. */
  flow: FlowByStrike | null;
};

/** Dark-pool overlay colors — two on-brand NEUTRAL tones (sky / cyan) so alternating
 *  levels stay distinguishable without the off-brand violet. Brand tokens, never grey. */
const DARK_POOL_HEX = "#7dd3fc";
const DARK_POOL_ALT_HEX = "#22d3ee";

function ExposureProfile({
  rows,
  peak,
  spot,
  flip,
  anchorStrike: anchor,
  lens,
  ticker,
  showFlow,
  flowPeak,
  darkPoolLevels,
  showDarkPool,
  shift,
  metricCells,
  selectedExpiries,
}: {
  rows: ProfileRow[];
  peak: number;
  spot: number;
  flip: number | null;
  /**
   * The ANCHOR strike — the dominant dealer-gamma concentration (max |net| in this
   * scope). The row on this strike gets a white ◆ marker + "ANCHOR" label + bright-white
   * ring, marking the strongest pin/anchor on top of its emerald/bear magnitude bar. Null
   * when there's nothing to mark (empty / all-zero scope).
   */
  anchorStrike: number | null;
  lens: Lens;
  ticker: string;
  showFlow: boolean;
  flowPeak: number;
  darkPoolLevels: DarkPoolLevel[] | null;
  showDarkPool: boolean;
  /**
   * Intraday migration for THIS lens (GEX reads data.shift, VEX reads data.vex_shift; DEX/CHARM
   * have none). Drives the inline %-built/melted badge next to each strike's value — same
   * `delta_by_strike` the Shift tab renders, just surfaced inline so the momentum a trader would
   * otherwise open a second tab for is visible at a glance. Null/unavailable → no badge (never
   * fabricate a shift).
   */
  shift?: GexShift | null;
  /** Active lens cells — for DTE-scoped shift Δ when expiry filter is narrowed. */
  metricCells: Record<string, Record<string, number>>;
  selectedExpiries: string[] | null;
}) {
  const c = LENS_COLORS[lens];

  // ── Auto-center on the SPOT row (the anchoring) ──────────────────────────────
  // The ladder lists strikes high→low, so it opens at the top (highest strikes) and the
  // spot/flip zone — the actionable part — sits below the fold. The rows live inside a
  // BOUNDED internal scroller (scrollBoxRef) so we center the spot row WITHIN that box —
  // we never touch the page scroll, so the header + key-level cards stay put on load.
  // Keyed on the spot STRIKE (not every 20s refresh) so a quiet refresh never re-yanks it.
  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const spotRowRef = useRef<HTMLDivElement | null>(null);
  const spotRowStrike = useMemo(() => {
    const r = rows.find((row) => row.isSpot);
    return r ? r.strike : null;
  }, [rows]);
  useEffect(() => {
    // Client-only, after layout. Guard both refs so it never throws when the spot row isn't
    // rendered (spot off the strike band, or too few strikes) or the box hasn't mounted.
    if (spotRowStrike == null) return;
    // Double rAF: wait for the rows to be laid out at their FINAL positions before we
    // measure offsetTop — a single frame can fire before the bars have their final heights,
    // landing us short of spot. Two frames is the safe "layout settled" point.
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const box = scrollBoxRef.current;
        const row = spotRowRef.current;
        if (box == null || row == null) return;
        // Center the spot row inside the bounded box ONLY — never scrollIntoView (which
        // would walk up to the page). Clamp is implicit: the browser caps scrollTop.
        box.scrollTop = row.offsetTop - box.clientHeight / 2 + row.clientHeight / 2;
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [spotRowStrike, ticker]);

  // Index of the divider: drawn ABOVE the first row (strikes desc) whose strike < flip.
  const flipBoundary = useMemo(() => {
    if (flip == null) return -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].strike < flip) return i;
    }
    return -1;
  }, [rows, flip]);

  // SPOT reference line — drawn ABOVE the first row (strikes desc) whose strike < spot,
  // i.e. between the strikes that bracket the live price. Mirrors the flip divider so a
  // trader instantly places price in the structure (the Curve view draws the same line).
  const spotBoundary = useMemo(() => {
    if (!(spot > 0)) return -1;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].strike < spot) return i;
    }
    return -1;
  }, [rows, spot]);

  // The row index that sits ON the gamma-flip strike — faint bg tint so the flip row pops
  // (the spot row already carries its cyan outline tint via r.isSpot).
  const flipRowIdx = useMemo(() => {
    if (flip == null || rows.length === 0) return -1;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const d = Math.abs(rows[i].strike - flip);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }, [rows, flip]);

  // Resolve each dark-pool price level to the nearest profile-row index so the line is
  // drawn across that strike band. Only levels inside the rendered strike range appear.
  //
  // `darkPoolLevels` is built server-side from the ticker's raw dark-pool TAPE (top-5 prints by
  // notional over the lookback window, buildDarkPoolLevels() in gex-heatmap/route.ts) — it is NOT
  // constrained to `strikes`/`rows` the way the flow overlay is (buildFlowByStrike IS passed
  // `strikes`). A print from a materially different price than today's (a pre-earnings-gap print,
  // a thinly-traded name whose strike band is narrow) can sit far outside the rendered band, so
  // without the distance guard below every level — however far away — snapped to whichever row
  // happened to be nearest (often the top or bottom edge row), drawing it as if that dark-pool
  // print occurred AT that strike. The step is derived from the rows themselves (same technique
  // `depthBandForPrice`/gex-depth.ts uses for its own band step) since different tickers/strike
  // bands have different spacing.
  const darkPoolByRow = useMemo(() => {
    const map = new Map<number, DarkPoolLevel>();
    if (!showDarkPool || !darkPoolLevels?.length || rows.length === 0) return map;
    let step = Infinity;
    for (let i = 1; i < rows.length; i++) {
      const gap = Math.abs(rows[i - 1].strike - rows[i].strike);
      if (gap > 0 && gap < step) step = gap;
    }
    const maxDist = Number.isFinite(step) ? step / 2 : Infinity;
    for (const level of darkPoolLevels) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let i = 0; i < rows.length; i++) {
        const d = Math.abs(rows[i].strike - level.price);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      // Skip levels far outside the band (> half the strike step from any row) — this was a
      // comment describing intent with no enforcing code (FINDING 2026-10-31); see the block
      // comment above for why that silently mislabeled far-away prints.
      if (bestIdx >= 0 && bestDist <= maxDist && !map.has(bestIdx)) map.set(bestIdx, level);
    }
    return map;
  }, [darkPoolLevels, rows, showDarkPool]);

  const v = LENS_VOCAB[lens];
  const flipLabel = v.pivot;
  const profileLabel = `Thermal intensity profile — bar width scales to the largest ${v.noun.toLowerCase()} node in this scope; color shows sign`;

  return (
    <div role="img" aria-label={profileLabel}>
      {/* Bounded internal scroller — the strike rows scroll INSIDE this box (centered on
          spot via scrollBoxRef) so the page never moves on load. Height shows ~the spot±walls
          band (≈18-26 strikes) comfortably; overscroll-contain stops the scroll chaining back
          to the page at the band edges. Only the rows scroll — the legends below stay fixed.
          Retuned to ~clamp(360px,56vh,600px) — in the paired "Profile + Matrix" view it shares
          the viewport with the matrix, so it's sized to match (Step 3). */}
      <div
        ref={scrollBoxRef}
        className="max-h-[clamp(360px,56vh,600px)] space-y-px overflow-y-auto overscroll-contain pr-1"
      >
      {rows.map((r, i) => {
        const positive = r.value > 0;
        const wall = r.isPosWall || r.isNegWall;
        const isAnchor = anchor != null && r.strike === anchor;
        const isFlipStrike = flipRowIdx === i;
        const marker = thermalIntensityMarkerForRow({
          isSpot: r.isSpot,
          isFlipStrike,
          isPosWall: r.isPosWall,
          isNegWall: r.isNegWall,
          isAnchor,
        });

        const flow = showFlow ? r.flow : null;
        const netFlow = flow?.net_prem ?? 0;
        const flowMag = flow && flowPeak > 0 ? Math.min(1, Math.abs(netFlow) / flowPeak) : 0;
        const flowBull = netFlow >= 0;
        const flowHex = flowBull ? "#a3e635" : "#ff2d55";
        const flowTitle =
          flow != null
            ? `Flow @ ${fmtStrike(r.strike)} · ${flowBull ? "bullish" : "bearish"} net ${fmtMoney(netFlow)} (calls ${fmtMoney(flow.call_prem)} / puts ${fmtMoney(flow.put_prem)})`
            : undefined;

        const dpLevel = darkPoolByRow.get(i) ?? null;
        const dpHex = dpLevel && i % 2 === 0 ? DARK_POOL_HEX : DARK_POOL_ALT_HEX;

        const shiftDelta = matrixShiftDeltaForStrikeScoped({
          shift,
          cells: metricCells,
          selectedExpiries,
          strike: r.strike,
        });
        const shiftPct = shiftPercentForStrike(r.value, shiftDelta);
        // BUG FIX (round 553, 2026-11-14): tone used to be decided off the RAW, un-rounded
        // shiftDelta (`shiftDelta > 0` → built/green, else melted/red, no neutral branch) while
        // the text a few lines below already rounds first via `fmtShiftPercentForStrike` — so a
        // strike whose shift rounds to a displayed "0%" (including the common case of an exactly
        // -unchanged $0 delta on a quiet strike) still painted red ("melted $0") because `0 > 0`
        // is false. Deciding tone from the SAME rounded percent the text uses (`shiftToneFromPct`,
        // shift-math.ts) adds the missing neutral/"held" state so color and text can't disagree.
        const shiftTone = shiftToneFromPct(shiftPct);
        const shiftHex =
          shiftTone === "pos" ? SHIFT_BUILD_HEX : shiftTone === "neg" ? SHIFT_MELT_HEX : SHIFT_FLAT_HEX;

        return (
          <div key={r.strike} ref={r.isSpot ? spotRowRef : undefined}>
            {/* SPOT reference line between the bracketing strikes — cyan, mirrors the
                Curve view's spot marker so price is instantly placeable in the ladder. */}
            {spot > 0 && i === spotBoundary && (
              <div className="flex items-center gap-2 py-1" aria-hidden>
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_10px_#22d3ee]" />
                <span className="whitespace-nowrap font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-cyan-400">
                  spot {fmtSpot(spot)}
                </span>
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_10px_#22d3ee]" />
              </div>
            )}

            {/* flip divider between the bracketing strikes */}
            {flip != null && i === flipBoundary && (
              <div className="flex items-center gap-2 py-1" aria-hidden>
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-gold to-transparent shadow-[0_0_10px_#ffd23f]" />
                <span className="whitespace-nowrap font-mono text-[9px] uppercase tracking-[0.2em] text-gold">
                  {/* flipLabel is the lens's full pivot noun ("γ flip" / "vanna flip" / "δ-zero" /
                      "charm-zero") — no hardcoded γ prefix: it doubled on GEX ("γ γ flip") and was
                      flat wrong on every other lens ("γ vanna flip"). */}
                  {flipLabel} {fmtStrike(flip)}
                </span>
                <span className="h-px flex-1 bg-gradient-to-r from-transparent via-gold to-transparent shadow-[0_0_10px_#ffd23f]" />
              </div>
            )}

            <div
              className={clsx(
                "group relative flex items-center gap-1.5 rounded-sm py-0.5 pr-1 thermal-intensity-row",
                isAnchor
                  ? "outline outline-2 outline-white/85 bg-white/[0.10]"
                  : r.isSpot
                    ? "outline outline-1 outline-cyan-400/70 bg-cyan-400/[0.06]"
                    : isFlipStrike && "bg-gold/[0.06]"
              )}
              style={isAnchor ? { boxShadow: "inset 0 0 18px rgba(255,255,255,0.12)" } : undefined}
              title={
                isAnchor
                  ? `${GEX_KING_DUAL_LABEL} · ${fmtStrike(r.strike)} · ${fmtMoney(r.value)} — ${GEX_KING_NODE_HELP}`
                  : `${fmtStrike(r.strike)} · ${fmtMoney(r.value)}`
              }
            >
              <span
                className={clsx(
                  "w-11 shrink-0 text-right font-mono text-[11px] tabular-nums",
                  isAnchor || r.isSpot
                    ? "font-bold text-white"
                    : wall
                      ? "font-semibold text-gold"
                      : "text-sky-300"
                )}
              >
                {fmtStrike(r.strike)}
              </span>

              <span
                className="flex w-5 shrink-0 items-center justify-center text-[12px] leading-none"
                aria-hidden={marker == null}
              >
                {marker ? (
                  <span title={marker === "anchor" ? GEX_KING_NODE_HELP : undefined}>
                    {marker === "anchor" ? (
                      <AnchorGlyph size={11} className="text-white" />
                    ) : (
                      THERMAL_INTENSITY_MARKER_GLYPH[marker]
                    )}
                  </span>
                ) : null}
              </span>

              <span
                className="w-[4.25rem] shrink-0 text-right font-mono text-[11px] font-bold tabular-nums"
                style={{ color: r.value === 0 ? undefined : positive ? c.posHex : c.negHex }}
              >
                {fmtMoneySigned(r.value)}
              </span>

              <span className="relative min-w-0 flex-1 h-[18px]">
                {dpLevel != null && (
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 top-1/2 z-20 h-px -translate-y-1/2"
                    style={{
                      backgroundColor: dpHex,
                      opacity: 0.55,
                      boxShadow: `0 0 6px ${dpHex}99`,
                    }}
                  />
                )}
                <ThermalIntensityRail
                  value={r.value}
                  peak={peak}
                  positiveHex={c.posHex}
                  negativeHex={c.negHex}
                  className="h-[18px]"
                  title={`${Math.round((Math.abs(r.value) / Math.max(peak, 1)) * 100)}% of peak node`}
                />
                {flow != null && flowMag > 0 && (
                  <span
                    className="pointer-events-none absolute bottom-0 left-0 z-10 h-[4px] rounded-r-full motion-safe:transition-all motion-safe:duration-300"
                    style={{
                      width: `${(flowMag * 55).toFixed(1)}%`,
                      backgroundColor: flowHex,
                      opacity: 0.65 + flowMag * 0.3,
                      boxShadow: `0 0 6px ${flowHex}`,
                    }}
                    title={flowTitle}
                  />
                )}
              </span>

              {shiftPct != null && (
                <span
                  className="shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold tabular-nums"
                  style={{ color: shiftHex, backgroundColor: `${shiftHex}22` }}
                  title={`${fmtStrike(r.strike)} · ${shiftTone === "pos" ? "built" : shiftTone === "neg" ? "melted" : "held"} ${fmtMoney(shiftDelta ?? 0)} vs ${fmtElapsed(shift?.since_ms ?? 0)} ago`}
                >
                  {/* BUG FIX (2026-11-14, round 547): this call site used to decide the sign off
                      the raw, un-rounded shiftPct value directly and hand that same raw value to
                      a separate whole-percent rounding call — the exact bug class
                      `fmtShiftPercentForStrike` (shift-math.ts) was already written to fix, and
                      which this same file already imports and correctly uses at line ~3972 for a
                      sibling strip. Rounding a raw signed value first, THEN reading its sign off
                      the rounded result (never the raw one), is required — otherwise a strike
                      whose shift rounds to 0% but was genuinely negative (melting by a hair)
                      renders a self-contradictory signed zero. This call site had simply never
                      been switched over to the already-correct shared helper; no new import was
                      needed — it was sitting unused for this call site the whole time. */}
                  {fmtShiftPercentForStrike(r.value, shiftDelta)}
                </span>
              )}
              <span className="ml-auto hidden w-14 shrink-0 text-left sm:inline">
                {!isAnchor && flow != null && netFlow !== 0 && !wall && (
                  <span
                    className="font-mono text-[8px] uppercase tracking-wider"
                    style={{ color: flowHex }}
                    title={flowTitle}
                  >
                    {fmtMoney(netFlow)}
                  </span>
                )}
              </span>
            </div>
          </div>
        );
      })}
      </div>

      {/* intensity legend */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[9px] uppercase tracking-[0.18em] text-sky-300/75">
        <span style={{ color: c.posHex }}>+ {v.pos} intensity →</span>
        <span
          className="text-sky-300"
          title={spot > 0 ? "Bar width = |GEX| ÷ largest node in scope. Profile reflects the matrix snapshot." : undefined}
        >
          {peak > 0 ? `peak node ${fmtMoney(peak)}` : `net dealer ${v.noun.toLowerCase()}`}
        </span>
        <span style={{ color: c.negHex }}>← − {v.neg} intensity</span>
      </div>

      {/* ANCHOR legend — explains the white ◆ marker (the dominant node). Only when one
          is marked in the rendered scope. */}
      {anchor != null && (
        <div className="mt-2 flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-[0.18em] text-white">
          <AnchorGlyph size={10} />
          {GEX_KING_DUAL_LABEL} · {fmtStrike(anchor)} — {GEX_KING_NODE_HELP}
        </div>
      )}

      {/* overlay legend — only the active overlays appear */}
      {((showFlow && flowPeak > 0) || (showDarkPool && darkPoolByRow.size > 0)) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[9px] uppercase tracking-[0.18em] text-sky-300/70">
          {showFlow && flowPeak > 0 && (
            <>
              <span className="flex items-center gap-1.5" style={{ color: "#a3e635" }}>
                <span aria-hidden className="inline-block h-1 w-3 rounded-full" style={{ backgroundColor: "#a3e635" }} />
                bullish flow
              </span>
              <span className="flex items-center gap-1.5" style={{ color: "#ff2d55" }}>
                <span aria-hidden className="inline-block h-1 w-3 rounded-full" style={{ backgroundColor: "#ff2d55" }} />
                bearish flow
              </span>
            </>
          )}
          {showDarkPool && darkPoolByRow.size > 0 && (
            <span className="flex items-center gap-1.5" style={{ color: DARK_POOL_HEX }}>
              <span aria-hidden className="inline-block h-px w-3" style={{ backgroundColor: DARK_POOL_HEX, boxShadow: `0 0 6px ${DARK_POOL_HEX}` }} />
              dark-pool level
            </span>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Cumulative exposure curve (Rank 12) — the canonical pro visual: the running
// sum of per-strike net exposure across strikes ascending, drawn as an area/line.
// The zero-crossing is the gamma (or vanna) flip; below it = short-gamma (bear),
// above it = long-gamma (bull). Spot is marked. Respects the rank-5 expiry filter
// (it's fed the FILTERED rows). Hand-rolled inline SVG to match the bar aesthetic
// and stay fully client-side / SSR-safe — no recharts ResponsiveContainer sizing.
// ---------------------------------------------------------------------------

function CumulativeCurve({
  rows,
  spot,
  flip,
  lens,
}: {
  /** Profile rows (strikes DESCENDING, as the profile renders). */
  rows: ProfileRow[];
  spot: number;
  flip: number | null;
  lens: Lens;
}) {
  const c = LENS_COLORS[lens];
  // Re-order ascending for the cumulative running sum, then build the curve points.
  const curve = useMemo(() => {
    const asc = rows.map((r) => ({ strike: r.strike, value: r.value })).sort((a, b) => a.strike - b.strike);
    let run = 0;
    const pts = asc.map((p) => {
      run += p.value;
      return { strike: p.strike, cum: run };
    });
    return pts;
  }, [rows]);

  const W = 560;
  const H = 200;
  const padL = 8;
  const padR = 8;
  const padT = 10;
  const padB = 18;

  const geom = useMemo(() => {
    if (curve.length < 2) return null;
    const strikeMin = curve[0].strike;
    const strikeMax = curve[curve.length - 1].strike;
    const span = strikeMax - strikeMin || 1;
    let cumMax = 0;
    for (const p of curve) {
      const a = Math.abs(p.cum);
      if (a > cumMax) cumMax = a;
    }
    if (cumMax <= 0) cumMax = 1;

    const x = (strike: number) => padL + ((strike - strikeMin) / span) * (W - padL - padR);
    // y: +cum at top, −cum at bottom, zero line through the vertical middle.
    const zeroY = padT + (H - padT - padB) / 2;
    const y = (cum: number) => zeroY - (cum / cumMax) * ((H - padT - padB) / 2);

    const pathPts = curve.map((p) => `${x(p.strike).toFixed(1)},${y(p.cum).toFixed(1)}`);
    const linePath = `M${pathPts.join("L")}`;
    // Area down to the zero line — split bull (cum≥0) vs bear (cum<0) by clipping.
    const areaPath = `${linePath}L${x(strikeMax).toFixed(1)},${zeroY.toFixed(1)}L${x(strikeMin).toFixed(1)},${zeroY.toFixed(1)}Z`;

    // Zero-crossing of the CUMULATIVE curve = the flip. Interpolate the nearest crossing.
    let crossStrike: number | null = null;
    for (let i = 1; i < curve.length; i++) {
      const a = curve[i - 1];
      const b = curve[i];
      if ((a.cum < 0 && b.cum >= 0) || (a.cum > 0 && b.cum <= 0)) {
        const t = Math.abs(a.cum) / (Math.abs(a.cum) + Math.abs(b.cum) || 1);
        crossStrike = a.strike + t * (b.strike - a.strike);
        break;
      }
    }
    const flipX = flip != null && flip >= strikeMin && flip <= strikeMax ? x(flip) : crossStrike != null ? x(crossStrike) : null;
    const spotX = spot > 0 && spot >= strikeMin && spot <= strikeMax ? x(spot) : null;

    return { x, y, zeroY, linePath, areaPath, flipX, spotX, strikeMin, strikeMax, cumMax };
  }, [curve, flip, spot]);

  if (!geom) {
    return (
      <p className="py-6 text-center font-mono text-[11px] uppercase tracking-widest text-sky-300/60">
        Not enough strikes to plot the cumulative curve.
      </p>
    );
  }

  const v = LENS_VOCAB[lens];
  const label = `Cumulative net dealer ${v.noun.toLowerCase()} across strikes — zero-crossing is the ${v.pivot}; ${v.neg} below, ${v.pos} above`;
  const gradId = `cum-grad-${lens}`;
  const clipBullId = `cum-clip-bull-${lens}`;
  const clipBearId = `cum-clip-bear-${lens}`;

  return (
    <div className="space-y-2">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={label}
        preserveAspectRatio="none"
      >
        <defs>
          {/* Clip the area into the long-gamma (above zero) and short-gamma (below) halves. */}
          <clipPath id={clipBullId}>
            <rect x="0" y={padT} width={W} height={geom.zeroY - padT} />
          </clipPath>
          <clipPath id={clipBearId}>
            <rect x="0" y={geom.zeroY} width={W} height={H - padB - geom.zeroY} />
          </clipPath>
        </defs>

        {/* zero line (the flip axis) */}
        <line
          x1={padL}
          y1={geom.zeroY}
          x2={W - padR}
          y2={geom.zeroY}
          stroke="rgba(255,255,255,0.18)"
          strokeWidth={1}
        />

        {/* long-gamma fill (above zero) — the lens's positive identity */}
        <path d={geom.areaPath} fill={c.posHex} fillOpacity={0.16} clipPath={`url(#${clipBullId})`} />
        {/* short-gamma fill (below zero) — bear-red identity */}
        <path d={geom.areaPath} fill={c.negHex} fillOpacity={0.16} clipPath={`url(#${clipBearId})`} />

        {/* the cumulative line itself — NEUTRAL sky so it reads as the running-sum
            trace, not the call-wall gold. The colored area fill (emerald above the
            flip, bear-red below) already carries the directional meaning; the line
            stays a calm anchor that doesn't clash with the gold flip marker. */}
        <path
          d={geom.linePath}
          fill="none"
          stroke="#7dd3fc"
          strokeWidth={1.6}
          strokeLinejoin="round"
          strokeLinecap="round"
          style={{ filter: "drop-shadow(0 0 3px rgba(125,211,252,0.5))" }}
        />

        {/* flip marker — vertical gold line at the zero-crossing */}
        {geom.flipX != null && (
          <line
            x1={geom.flipX}
            y1={padT}
            x2={geom.flipX}
            y2={H - padB}
            stroke="#ffd23f"
            strokeWidth={1}
            strokeDasharray="3 3"
            opacity={0.8}
          />
        )}

        {/* spot marker — vertical cyan line */}
        {geom.spotX != null && (
          <line
            x1={geom.spotX}
            y1={padT}
            x2={geom.spotX}
            y2={H - padB}
            stroke="#22d3ee"
            strokeWidth={1}
            opacity={0.85}
          />
        )}
      </svg>

      {/* x-axis strike endpoints + legend */}
      <div className="flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.18em] text-sky-300/70">
        <span className="tabular-nums">{fmtStrike(geom.strikeMin)}</span>
        <span className="flex items-center gap-3">
          {geom.flipX != null && (
            <span className="flex items-center gap-1 text-gold">
              <span aria-hidden className="inline-block h-2.5 w-px" style={{ backgroundColor: "#ffd23f" }} />
              {v.pivot}
            </span>
          )}
          {geom.spotX != null && (
            <span className="flex items-center gap-1 text-cyan-400">
              <span aria-hidden className="inline-block h-2.5 w-px" style={{ backgroundColor: "#22d3ee" }} />
              spot
            </span>
          )}
        </span>
        <span className="tabular-nums">{fmtStrike(geom.strikeMax)}</span>
      </div>

      {/* identity legend — negative vs positive halves */}
      <div className="flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.2em] text-sky-300/70">
        <span style={{ color: c.negHex }}>
          {v.neg} (below {v.pivot})
        </span>
        <span style={{ color: c.posHex }}>
          {v.pos} (above {v.pivot})
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shift view — intraday gamma migration (Δ-gamma ladder: built green / melted red)
// ---------------------------------------------------------------------------

/** Human elapsed label from ms, e.g. "1h47m" / "12m". */
function fmtElapsed(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h${m}m` : `${h}h`;
}

// Build (more positive gamma) = bull green to the RIGHT; melt (more negative) = bear red to the LEFT.
const SHIFT_BUILD_HEX = "#a3e635";
const SHIFT_MELT_HEX = "#ff2d55";
// Neutral third state for a shift chip whose rounded % is exactly 0 (held) — same sky-blue the
// flip-migration indicator a few hundred lines below already uses for its own flat case.
const SHIFT_FLAT_HEX = "#7dd3fc";

type ShiftRow = { strike: number; delta: number; isSpot: boolean };

function ShiftView({
  shift,
  strikes,
  spotStrike,
  lens,
}: {
  shift: GexShift;
  strikes: number[];
  spotStrike: number | null;
  /** Lens whose migration this is — drives the "γ flip" vs "vanna flip" / Δ-noun labels. */
  lens: Lens;
}) {
  const v = LENS_VOCAB[lens];
  // Δ rows on the SHARED strike axis (descending), each strike's build/melt vs the baseline.
  const rows = useMemo<ShiftRow[]>(() => {
    const deltas = shift.delta_by_strike ?? {};
    // Union the matrix axis with any strike that changed (a strike built from 0 may sit
    // just off the current band) so migration into/out of the band is still visible.
    const axis = new Set<number>(strikes);
    for (const k of Object.keys(deltas)) {
      const n = Number(k);
      if (Number.isFinite(n)) axis.add(n);
    }
    return Array.from(axis)
      .sort((a, b) => b - a)
      .map((strike) => ({
        strike,
        delta: deltas[String(strike)] ?? 0,
        isSpot: strike === spotStrike,
      }));
  }, [shift.delta_by_strike, strikes, spotStrike]);

  const peak = useMemo(() => {
    let p = 0;
    for (const r of rows) {
      const a = Math.abs(r.delta);
      if (a > p) p = a;
    }
    return p;
  }, [rows]);

  const fm = shift.flip_migration;
  const elapsed = shift.since_ms != null ? fmtElapsed(shift.since_ms) : "—";
  const flipUp = fm?.delta_pts != null && fm.delta_pts > 0;
  const flipDown = fm?.delta_pts != null && fm.delta_pts < 0;
  const flipArrow = flipUp ? "▲" : flipDown ? "▼" : "→";
  const flipHex = flipUp ? SHIFT_BUILD_HEX : flipDown ? SHIFT_MELT_HEX : "#7dd3fc";

  return (
    <div className="space-y-3">
      {/* Summary one-liner — prominent */}
      {shift.summary && (
        <div className="rounded-xl border border-white/12 bg-[rgba(8,9,14,0.5)] px-4 py-3">
          <p className="text-[13px] leading-snug text-sky-100">{shift.summary}</p>
        </div>
      )}

      {/* Flip migration + "vs {elapsed} ago" */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 font-mono text-[11px]">
        <span className="flex items-center gap-2">
          <span className="text-[9px] uppercase tracking-[0.2em] text-sky-300/60">{v.pivot}</span>
          <span className="tabular-nums text-sky-300">
            {fm?.from != null ? fmtStrike(fm.from) : "—"}
          </span>
          <span aria-hidden style={{ color: flipHex }}>
            {flipArrow}
          </span>
          <span className="tabular-nums font-bold text-white">
            {fm?.to != null ? fmtStrike(fm.to) : "—"}
          </span>
          {fm?.delta_pts != null && fm.delta_pts !== 0 && (
            <span className="tabular-nums" style={{ color: flipHex }}>
              {fm.delta_pts > 0 ? "+" : ""}
              {fm.delta_pts} pts
            </span>
          )}
        </span>
        <span className="text-[9px] uppercase tracking-[0.2em] text-cyan-400">
          vs {elapsed} ago
        </span>
      </div>

      {/* Δ ladder — built (right, green) vs melted (left, red) */}
      <div role="img" aria-label={`Intraday Δ dealer-${v.noun.toLowerCase()} by strike — built right (green), melted left (red)`} className="space-y-px">
        {rows.map((r) => {
          const mag = peak > 0 ? Math.min(1, Math.abs(r.delta) / peak) : 0;
          // Match the profile: fill the full per-side track with a gentle gamma curve.
          const widthPct = (r.delta !== 0 ? Math.max(3, Math.pow(mag, 0.82) * 50) : 0).toFixed(2);
          const built = r.delta > 0;
          const barHex = built ? SHIFT_BUILD_HEX : SHIFT_MELT_HEX;
          const title = `${fmtStrike(r.strike)} · ${built ? "built" : "melted"} ${fmtMoney(r.delta)}`;
          return (
            <div
              key={r.strike}
              className={clsx(
                "group relative flex items-center gap-2 rounded-sm py-0.5 pr-1",
                r.isSpot && "outline outline-1 outline-cyan-400/70 bg-cyan-400/[0.06]"
              )}
              title={title}
            >
              <span
                className={clsx(
                  "w-14 shrink-0 text-right font-mono text-[11px] tabular-nums",
                  r.isSpot ? "font-bold text-white" : "text-sky-300"
                )}
              >
                <span className="inline-flex items-center justify-end gap-1">
                  {r.isSpot && <span className="text-cyan-400">●</span>}
                  {fmtStrike(r.strike)}
                </span>
              </span>

              <span className="relative h-5 flex-1">
                <span
                  aria-hidden
                  className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/15"
                />
                {r.delta !== 0 && (
                  <span
                    aria-hidden
                    className="absolute top-1/2 h-4 -translate-y-1/2 rounded-[3px] motion-safe:transition-all motion-safe:duration-300"
                    style={{
                      width: `${widthPct}%`,
                      left: built ? "50%" : undefined,
                      right: built ? undefined : "50%",
                      backgroundColor: barHex,
                      boxShadow: mag > 0.55 ? `0 0 8px ${barHex}88` : undefined,
                      opacity: 0.35 + mag * 0.6,
                    }}
                  />
                )}
              </span>

              <span
                className="w-24 shrink-0 text-right font-mono text-[11px] font-semibold tabular-nums"
                style={{ color: r.delta === 0 ? undefined : barHex }}
              >
                {r.delta !== 0 ? fmtMoneySigned(r.delta) : "·"}
              </span>
            </div>
          );
        })}
      </div>

      {/* axis legend */}
      <div className="mt-1 flex items-center justify-between font-mono text-[9px] uppercase tracking-[0.2em] text-sky-300/70">
        <span style={{ color: SHIFT_MELT_HEX }}>◀ melted (−)</span>
        <span className="text-sky-300">{`Δ dealer ${v.noun.toLowerCase()}`}</span>
        <span style={{ color: SHIFT_BUILD_HEX }}>built (+) ▶</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ticker switcher — ONE compact searchable combobox (UI refactor). Replaces the
// old full-width preset-chip + search row: a single pill shows the active ticker
// (+ a small live spot beside it) and opens a type-to-search dropdown. The dropdown
// keeps the EXACT preset set (filtered as you type) AND the search-any-ticker
// capability wired to /api/market/ticker-search. Brand colors only, never grey;
// keyboard-operable (↑/↓/Enter/Escape), closes on outside click.
// ---------------------------------------------------------------------------

function TickerSwitcher({
  ticker,
  onPick,
  spot,
  changePct,
  spotSourceBadge: spotBadge,
  showSpot,
  nativeShell = false,
}: {
  ticker: string;
  onPick: (t: string) => void;
  /** Live spot beside the selector — the ONE kept clean header spot reference. */
  spot?: number;
  changePct?: number | null;
  spotSourceBadge?: { label: string; title: string } | null;
  showSpot?: boolean;
  /** iOS native shell — bottom sheet picker instead of fixed dropdown (avoids focus zoom + layout break). */
  nativeShell?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(
    null
  );

  const updateMenuPos = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setMenuPos({
      top: rect.bottom + 6,
      left: rect.left,
      width: Math.max(rect.width, 256),
    });
  }, []);

  // Debounce the query feeding the SWR key (~250ms) so typing "GOOGL" mints ONE
  // fetch instead of five. The input stays fully responsive (`query`); only the
  // network key (`debouncedQuery`) trails behind.
  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(id);
  }, [query]);

  // Debounced ticker search — also requires length >= 2 to fire (single-char
  // queries are too broad to be useful and would fan out one fetch per keystroke).
  const { data: searchData } = useSWR<{ results?: TickerSearchResult[] }>(
    debouncedQuery.length >= 2
      ? `/api/market/ticker-search?q=${encodeURIComponent(debouncedQuery)}&limit=8`
      : null,
    (url: string) => fetch(url, { credentials: "same-origin" }).then((r) => (r.ok ? r.json() : { results: [] })),
    { revalidateOnFocus: false, dedupingInterval: 30_000 }
  );
  const searchResults = searchData?.results ?? [];

  // Preset set filtered by the typed query — keeps the exact PRESET_TICKERS list
  // as the always-available default options, narrowing as you type.
  const q = query.trim().toUpperCase();
  const presetMatches = useMemo(
    () => (q ? PRESET_TICKERS.filter((t) => t.startsWith(q)) : PRESET_TICKERS),
    [q]
  );
  // Combined option list: presets first (filtered by query), then remote results
  // sorted by RELEVANCE (exact > prefix > substring > fuzzy), so the best match
  // always lands at the top — typing "ASTS" puts ASTS first, not buried under
  // alphabetically-earlier Polygon hits like ASTL/ASTR.
  const options = useMemo(() => {
    const seen = new Set(presetMatches);
    const opts: { ticker: string; name?: string; preset: boolean; loadDirect?: boolean }[] =
      presetMatches.map((t) => ({
        ticker: t,
        preset: true,
      }));
    const typedTicker = parseThermalTicker(q);
    if (typedTicker && !seen.has(typedTicker)) {
      seen.add(typedTicker);
      opts.unshift({ ticker: typedTicker, name: "Load symbol", preset: false, loadDirect: true });
    }
    const remote: typeof opts = [];
    for (const r of searchResults) {
      const sym = r.ticker.toUpperCase();
      if (!seen.has(sym)) {
        seen.add(sym);
        remote.push({ ticker: sym, name: r.name, preset: false });
      }
    }
    if (q && remote.length > 1) {
      remote.sort((a, b) => {
        const at = a.ticker, bt = b.ticker;
        const aExact = at === q ? 0 : at.startsWith(q) ? 1 : at.includes(q) ? 2 : 3;
        const bExact = bt === q ? 0 : bt.startsWith(q) ? 1 : bt.includes(q) ? 2 : 3;
        return aExact - bExact || at.localeCompare(bt);
      });
    }
    opts.push(...remote);
    return opts;
  }, [presetMatches, searchResults, q]);

  // Close the dropdown on outside click (trigger + portaled menu). Native sheet uses backdrop.
  useEffect(() => {
    if (!open || nativeShell) return;
    function onDoc(e: MouseEvent) {
      const t = e.target as Node;
      if (boxRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open, nativeShell]);

  useEffect(() => {
    if (!nativeShell || !open) return;
    document.documentElement.classList.add("nav-locked", "gex-ticker-sheet-open");
    return () => {
      document.documentElement.classList.remove("nav-locked", "gex-ticker-sheet-open");
      window.setTimeout(() => resetIosViewport(), 160);
    };
  }, [nativeShell, open]);

  const closeNativeSheet = useCallback(() => {
    setOpen(false);
    setQuery("");
    setDebouncedQuery("");
    window.setTimeout(() => resetIosViewport(), 160);
  }, []);

  // BUG FIX (2026-11-14 a11y sweep): the iOS native-shell ticker picker renders
  // `role="dialog" aria-modal="true"` (below, in `nativeSheet`) — telling assistive tech that
  // focus is contained — but until now nothing enforced that: no Tab trap, so a keyboard user
  // (or an external keyboard paired to the device) could Tab straight out of the open sheet into
  // the heatmap grid behind it, and the Escape handling only lived inside the search input's own
  // onKeyDown, so Escape did nothing once focus moved to an option row. Every other dialog-labeled
  // surface in this codebase (Modal/Drawer, HelixCommandBar's mobile sheet, VectorBoardFiltersDrawer,
  // VectorAlertsBell) wires the shared `useFocusTrap` for this; this sheet was the one that skipped
  // it. `lockScroll: false` because the sheet already manages its own scroll-lock above via the
  // "nav-locked" document-level class (a second, independent `body.style.overflow` lock here would
  // just fight that one on close). Armed only for the native sheet — the non-native dropdown below
  // has no `role="dialog"`/`aria-modal` claim to make good on, so it needs no trap.
  useFocusTrap(menuRef, {
    active: nativeShell && open,
    onEscape: closeNativeSheet,
    lockScroll: false,
  });

  useLayoutEffect(() => {
    if (!open || nativeShell) {
      setMenuPos(null);
      return;
    }
    updateMenuPos();
  }, [open, nativeShell, updateMenuPos]);

  useEffect(() => {
    if (!open || nativeShell) return;
    const onReflow = () => updateMenuPos();
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open, nativeShell, updateMenuPos]);

  // Reset the keyboard cursor to the top whenever the option set changes.
  useEffect(() => {
    setActive(0);
  }, [query, open]);

  function pick(t: string) {
    const sym = t.trim().toUpperCase();
    if (!sym) return;
    onPick(sym);
    if (nativeShell) closeNativeSheet();
    else {
      setQuery("");
      setDebouncedQuery("");
      setOpen(false);
    }
  }

  function openMenu() {
    setOpen(true);
    // Focus the search field on the next frame so typing starts immediately.
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  const changeBull = changePct != null && changePct >= 0;

  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      const typed = parseThermalTicker(query);
      const exact = typed ? options.find((o) => o.ticker === typed) : undefined;
      const opt = exact ?? options[active] ?? options[0];
      if (opt) pick(opt.ticker);
      else if (typed) pick(typed);
      else if (query.trim()) pick(query);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, Math.max(0, options.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Escape") {
      if (nativeShell) closeNativeSheet();
      else setOpen(false);
    }
  }

  const optionList = (
    <ul
      id="ticker-listbox"
      role="listbox"
      aria-label="Tickers"
      className={clsx(
        nativeShell
          ? "gex-ticker-native-sheet-list"
          : "mt-1 max-h-60 overflow-y-auto overscroll-contain"
      )}
    >
      {options.length === 0 ? (
        <li className="p-2 text-center font-mono text-[10px] uppercase tracking-widest text-sky-300/60">
          No matches
        </li>
      ) : (
        options.map((o, i) => {
          const isActive = i === active;
          const isCurrent = o.ticker === ticker;
          return (
            <li key={o.ticker} id={`ticker-opt-${i}`} role="option" aria-selected={isCurrent}>
              <button
                type="button"
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(o.ticker)}
                // `focus-visible:ring` added so keyboard users tabbing through
                // the ticker sheet see WHERE focus is — the outline-none reset
                // above was killing the browser default without providing a
                // replacement, so a screen-reader user could hear the option
                // but a sighted keyboard user had no idea which row was live.
                className={clsx(
                  "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left outline-none transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-sky-400/70 focus-visible:ring-offset-0",
                  nativeShell ? "gex-ticker-native-sheet-option min-h-[var(--ios-touch,2.75rem)]" : "",
                  isActive ? "bg-cyan-400/12" : "hover:bg-cyan-400/10"
                )}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={clsx(
                      "font-mono font-semibold",
                      nativeShell ? "text-sm" : "text-[12px]",
                      isCurrent ? "text-cyan-400" : "text-white"
                    )}
                  >
                    {o.ticker}
                  </span>
                  {o.preset && (
                    <span className="font-mono text-[8px] uppercase tracking-wider text-sky-300/50">
                      preset
                    </span>
                  )}
                  {o.loadDirect && (
                    <span className="font-mono text-[8px] uppercase tracking-wider text-cyan-400/70">
                      load
                    </span>
                  )}
                </span>
                {o.name && (
                  <span className={clsx("truncate text-sky-300/70", nativeShell ? "text-xs" : "text-[10px]")}>
                    {o.name}
                  </span>
                )}
              </button>
            </li>
          );
        })
      )}
    </ul>
  );

  const searchInput = (
    <input
      ref={inputRef}
      type="text"
      value={query}
      onChange={(e) => {
        setQuery(e.target.value);
        setOpen(true);
      }}
      onKeyDown={onSearchKeyDown}
      onBlur={() => {
        if (!nativeShell) return;
        window.setTimeout(() => {
          if (!document.documentElement.classList.contains("ios-keyboard-open")) {
            resetIosViewport();
          }
        }, 160);
      }}
      placeholder="Search any ticker…"
      aria-label="Search any ticker"
      role="combobox"
      aria-expanded={open}
      aria-controls="ticker-listbox"
      aria-activedescendant={open && options.length ? `ticker-opt-${active}` : undefined}
      spellCheck={false}
      autoComplete="off"
      className={clsx(
        nativeShell
          ? "gex-ticker-native-sheet-search"
          : "thermal-desk-ticker-search w-full px-2.5 py-1.5 font-mono text-[12px]"
      )}
    />
  );

  const nativeSheet =
    nativeShell && open ? (
      <div
        ref={menuRef}
        className="gex-ticker-native-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Select ticker"
        tabIndex={-1}
      >
        {/* Click-to-dismiss scrim, not a keyboard-reachable control — same convention as
            Modal.tsx's own scrim (an aria-hidden div, never a focusable <button>). Keeping this
            out of the Tab order is what lets useFocusTrap's "focus the first focusable node on
            open" land on the search input below instead of this invisible full-screen overlay;
            Escape (now trap-handled) and the option rows themselves remain fully keyboard-reachable. */}
        <div
          aria-hidden="true"
          className="gex-ticker-native-sheet-backdrop"
          onClick={closeNativeSheet}
        />
        <div className="gex-ticker-native-sheet-panel">
          <div className="gex-ticker-native-sheet-grabber" aria-hidden />
          <p className="gex-ticker-native-sheet-title">Select ticker</p>
          {searchInput}
          {optionList}
        </div>
      </div>
    ) : null;

  const dropdown =
    !nativeShell && open && menuPos ? (
      <div
        ref={menuRef}
        className="thermal-desk-ticker-menu fixed z-[200] p-1.5"
        style={{ top: menuPos.top, left: menuPos.left, width: menuPos.width }}
      >
        {searchInput}
        {optionList}
      </div>
    ) : null;

  return (
    <>
      <div ref={boxRef} className="flex max-w-full items-center gap-2 overflow-hidden pointer-events-none">
      {/* Compact trigger — active ticker + caret. Opens the search dropdown. */}
      <button
        type="button"
        onClick={() => (open ? setOpen(false) : openMenu())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Ticker: ${ticker}. Change ticker`}
        className={clsx(
          "thermal-desk-ticker-trigger pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1.5 outline-none",
          nativeShell && "gex-ticker-native-trigger min-h-[var(--ios-touch,2.75rem)]"
        )}
      >
        <span aria-hidden className="text-sky-300/70">🔍</span>
        <span className="font-mono text-[12px] font-bold tracking-wide text-white">{ticker}</span>
        <span aria-hidden className="text-[9px] leading-none text-sky-300/60">▾</span>
      </button>

      {/* The ONE kept clean spot reference — small, beside the selector. */}
      {showSpot && spot != null && spot > 0 && (
        <span
          className="flex items-baseline gap-1.5 font-mono"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          <span className="sr-only">
            {ticker} {fmtSpot(spot)}
            {changePct != null
              ? `, ${changeBull ? "up" : "down"} ${fmtPct(changePct)}`
              : ""}
          </span>
          <span aria-hidden className="text-[13px] font-bold tabular-nums text-white">
            {fmtSpot(spot)}
          </span>
          {changePct != null && (
            <span
              aria-hidden
              className={clsx(
                "text-[10px] font-bold tabular-nums",
                changeBull ? "text-bull" : "text-bear"
              )}
            >
              {fmtPct(changePct)}
            </span>
          )}
          {spotBadge ? (
            <span
              data-spot-provenance
              className="rounded border border-white/10 px-1 py-px font-mono text-[8px] font-bold uppercase tracking-wider text-sky-300/75"
              title={spotBadge.title}
            >
              {spotBadge.label}
            </span>
          ) : null}
        </span>
      )}

      </div>
      {typeof document !== "undefined" && (nativeSheet || dropdown)
        ? createPortal(nativeSheet ?? dropdown, document.body)
        : null}
    </>
  );
}

/** Seconds-precision ET time for the matrix freshness chip (traders read the grid directly,
 *  so the matrix's own sample time must be visible in the header). */
function fmtAsofSeconds(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "America/New_York",
  });
}

/** Matrix poll + server TTL are 5s; tint amber once the sample is older than ~3× that window
 *  so a sitting-stale grid (e.g. an off-warm-preset ticker) is visibly flagged. Was 40s/“20s”
 *  copy after the TTL dropped to 5s (FINDINGS 2026-07-28 Thermal audit). */
const MATRIX_STALE_MS = 15_000;

/** A browser/ECS clock skew of a few seconds is ordinary; beyond that, an `asof` in the future
 *  is a bad/misparsed server timestamp, not a genuinely brand-new sample — treat it as untrustworthy
 *  (stale), never as freshest-possible (BUG FIX 2026-09-03: an unguarded `Date.now() - t` went
 *  negative for a future `asof`, which trivially failed `> MATRIX_STALE_MS` and rendered green/fresh). */
const FUTURE_ASOF_TOLERANCE_MS = 5_000;

/** Always-visible "as of HH:MM:SS ET" freshness anchor for the matrix header. Renders null when
 *  there is no usable timestamp so it never fabricates freshness. */
function MatrixFreshness({ asof }: { asof: string | undefined }) {
  const label = fmtAsofSeconds(asof);
  if (!label) return null;
  const t = asof ? new Date(asof).getTime() : NaN;
  const ageMs = Number.isFinite(t) ? Date.now() - t : NaN;
  const stale = Number.isFinite(ageMs) && (ageMs > MATRIX_STALE_MS || ageMs < -FUTURE_ASOF_TOLERANCE_MS);
  return (
    <span
      className={clsx(
        "flex items-center gap-1.5 tabular-nums normal-case",
        stale ? "text-gold/90" : "text-sky-300/75"
      )}
      title={stale ? "Matrix sample is older than its 5s refresh window" : "Matrix sample time"}
    >
      <span aria-hidden>{stale ? "◷" : "●"}</span>
      <span>as of {label} ET</span>
    </span>
  );
}

/** Optional vs-prior-close delta for the regime strip net-GEX chip — never fabricated. */
type TileDelta = { text: string; tone: "bull" | "bear" | "neutral"; note?: string };

// ---------------------------------------------------------------------------
// Flow summary — net premium tilt for the ticker today (bull calls / bear puts),
// derived from the per-strike HELIX overlay. Compact rail card.
// ---------------------------------------------------------------------------

function useFlowTotals(flowByStrike: Record<string, FlowByStrike> | null) {
  return useMemo(() => {
    let call = 0;
    let put = 0;
    if (flowByStrike) {
      for (const f of Object.values(flowByStrike)) {
        call += f.call_prem;
        put += f.put_prem;
      }
    }
    return { call, put, net: call - put };
  }, [flowByStrike]);
}

/** Compact Flow Today strip for the key-levels row (matrix header). */
function FlowSummaryStrip({
  flowByStrike,
  overlaysLoaded,
}: {
  flowByStrike: Record<string, FlowByStrike> | null;
  overlaysLoaded?: boolean;
}) {
  const totals = useFlowTotals(flowByStrike);

  if (!flowByStrike || Object.keys(flowByStrike).length === 0) {
    if (!overlaysLoaded) return null;
    return (
      <div
        className="flex min-h-[3.25rem] flex-col justify-center rounded-lg border border-white/8 bg-[rgba(8,9,14,0.4)] px-2.5 py-1.5"
        data-flow-summary="unavailable"
      >
        <span className="flex items-center gap-1.5">
          <Badge tone="neutral" size="sm">
            HELIX
          </Badge>
          <span className="font-mono text-[8px] uppercase tracking-[0.14em] text-sky-300/55">
            Flow unavailable
          </span>
        </span>
      </div>
    );
  }

  const bullish = totals.net >= 0;
  const gross = Math.abs(totals.call) + Math.abs(totals.put);
  const callPct = gross > 0 ? (Math.abs(totals.call) / gross) * 100 : 50;

  return (
    <div
      className="flex min-h-[3.25rem] min-w-0 flex-col justify-center gap-1 rounded-lg border border-white/12 bg-[rgba(8,9,14,0.55)] px-2.5 py-1.5"
      data-flow-summary="live"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-[8px] uppercase tracking-[0.14em] text-sky-300/75">
            Flow today
          </span>
          <Badge tone="bull" size="sm">
            HELIX
          </Badge>
        </span>
        <span
          className={clsx(
            "shrink-0 font-mono text-[13px] font-bold tabular-nums leading-none",
            bullish ? "text-bull" : "text-bear"
          )}
        >
          {fmtMoneySigned(totals.net)}
        </span>
      </div>

      <div className="flex h-[6px] overflow-hidden rounded-full bg-[rgba(8,9,14,0.85)]">
        <span
          className="h-full"
          style={{
            width: `${callPct.toFixed(1)}%`,
            backgroundColor: "#a3e635",
            boxShadow: "0 0 6px #a3e63588",
          }}
        />
        <span
          className="h-full flex-1"
          style={{ backgroundColor: "#ff2d55", boxShadow: "0 0 6px #ff2d5588" }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 font-mono text-[9px] tabular-nums leading-none">
        <span className="text-bull/90">
          <span className="uppercase tracking-[0.12em]">C </span>
          <span className="font-bold">{fmtMoney(totals.call)}</span>
        </span>
        <span className="text-bear">
          <span className="uppercase tracking-[0.12em]">P </span>
          <span className="font-bold">{fmtMoney(totals.put)}</span>
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Expiry scope chips (Rank 5) — All · 0DTE · one per expiry. Drives the profile
// AND the cumulative curve client-side (re-sum over the chosen expiries). Shared
// between both panels so the scope is consistent and obvious.
// ---------------------------------------------------------------------------

function ExpiryScopeBar({
  expiries,
  zeroDteExpiry,
  monthlyExpiries,
  scope,
  onScope,
}: {
  expiries: string[];
  zeroDteExpiry: string | null;
  /** The far-dated standard-monthly (3rd-Friday) expiries present in the axis (may be empty). */
  monthlyExpiries: string[];
  scope: string;
  onScope: (s: string) => void;
}) {
  if (expiries.length === 0) return null;
  // 0DTE is redundant when there's a single expiry (it IS the only one) — hide it then.
  const showZeroDte = zeroDteExpiry != null && expiries.length > 1;
  // Horizon presets only make sense once the axis actually spans near AND far columns.
  const hasMonthly = monthlyExpiries.length > 0;
  const nearCount = expiries.length - monthlyExpiries.length;
  const showHorizon = hasMonthly && nearCount > 0;

  const chip = (value: string, label: string, title: string, far = false) => {
    const active = scope === value;
    return (
      <button
        key={value}
        type="button"
        onClick={() => onScope(value)}
        aria-pressed={active}
        title={title}
        className={clsx(
          // min-h-[24px] + inline-flex, NOT a bigger font or more padding: the expiry row is the
          // primary matrix filter and every one of its 23 chips rendered 19px tall (px-2 py-0.5 on
          // a 10px font), measured live on a 430px phone. WCAG 2.2 AA Target Size (Minimum) is
          // 24x24 CSS px, and this repo's own interaction harness flags anything under 24. Widths
          // were already fine (36-62px), so only the height was short — raising the MINIMUM height
          // meets the bar while leaving the chip's type scale and density untouched.
          "inline-flex min-h-[24px] items-center rounded-md px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider outline-none transition-colors",
          "focus-visible:ring-2 focus-visible:ring-sky-400",
          active
            ? "bg-cyan-400/15 text-white outline outline-1 outline-cyan-400/60"
            // Far-dated (monthly) per-expiry chips carry a faint gold tint so the OpEx columns
            // read as a distinct horizon from the near-term dailies/weeklies. Brand gold, no grey.
            : far
              ? "text-gold/80 hover:bg-gold/[0.08] hover:text-gold"
              : "text-sky-300/70 hover:bg-white/[0.06] hover:text-white"
        )}
      >
        {label}
      </button>
    );
  };

  // Whether a narrowed scope is active — drives the clarifying caption below. The scope now
  // carries the KEY LEVELS row as well as the profile + cumulative curve (flip, walls, net, and
  // max pain all re-derive against the selection). The one thing it does not move is the King
  // node, which marks the dominant node across the whole near-term book by design — so the
  // caption names that exception instead of the old blanket "levels stay near-term", which
  // stopped being true the moment the tiles were rescoped.
  const scoped = scope !== "all";

  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 font-mono text-[9px] uppercase tracking-[0.2em] text-sky-300/60">
        Expiry
      </span>
      {chip("all", "All", "All expiries — near-term + far-dated monthly/quarterly OpEx")}
      {showZeroDte &&
        chip(
          "0dte",
          "0DTE",
          `Nearest expiry${zeroDteExpiry ? ` (${fmtExpiry(zeroDteExpiry)})` : ""} — today's positioning`
        )}
      {/* Horizon presets — only when the axis spans both near AND far columns. */}
      {showHorizon &&
        chip("near", "Near", "Near-term dailies / weeklies only (the ~next 2 weeks)")}
      {showHorizon &&
        chip(
          "monthly",
          "Monthly",
          "Standard monthly + quarterly OpEx only — where the dominant dealer walls park",
          true
        )}
      {expiries.map((e) =>
        chip(e, fmtExpiry(e), `${fmtExpiry(e)} positioning only`, isMonthlyExpiry(e))
      )}
      {scoped && (
        <span
          className="ml-1 font-mono text-[9px] normal-case tracking-normal text-sky-300/50"
          title="Scope narrows the matrix, profile, curve, and key-levels row — including King node — to the selected expiry set."
        >
          filters matrix, profile, curve &amp; key levels
        </span>
      )}
    </div>
  );
}


/**
 * SYNTHETIC ORDER BOOK — the depth ladder.
 *
 * A volume profile shows where trading HAS happened; this shows where it MUST happen. Each rung is
 * one price band, and the bar is the stock notional dealers are mechanically obliged to trade to
 * stay delta-neutral if price gets there. Buying grows left of the spine, selling right, so the
 * regime is legible as a SHAPE rather than a label: a damping bowl (long gamma — sell rallies, buy
 * dips) versus an accelerating slide (short gamma — chase both ways).
 *
 * Presentational only. Every number is computed server-side by gex-depth.ts, because repricing the
 * chain needs per-contract IV and expiry that the client payload does not carry.
 */
function GexDepthLadderView({
  depth,
  spot,
  underlying,
  callWall,
  putWall,
  targetStrike,
  targetDirection,
}: {
  depth: GexDepthPayload;
  spot: number;
  underlying: string;
  callWall: number | null;
  putWall: number | null;
  /** Night Hawk's live play strike for this ticker, when one exists. */
  targetStrike?: number | null;
  targetDirection?: string | null;
}) {
  const scale = depth.max_abs_notional > 0 ? depth.max_abs_notional : 1;
  // Descending so the ladder reads like every price ladder a trader has ever used: high at the top.
  const rungs = [...depth.levels].sort((a, b) => b.price - a.price);
  const spotIdx = rungs.findIndex((l) => l.price < spot);
  const bandUsd = spot * depth.step_pct;
  // Wall markers are drawn as their OWN row at their true price (same technique as the crossing
  // marker below), never by tagging the closest existing rung — see wallMarkerRowIndex for why.
  const callWallIdx = wallMarkerRowIndex(rungs, callWall, spot, depth.range_pct);
  const putWallIdx = wallMarkerRowIndex(rungs, putWall, spot, depth.range_pct);
  // Where net dealer gamma changes sign as price moves — the ladder's own repriced flip, which is
  // NOT the same as the current gamma flip in Key Levels (that one is measured at today's spot;
  // this one is where the flip would move to). Rungs are descending, so the marker slots above the
  // first rung below it, exactly like the spot row.
  //
  // It is drawn rather than left as a legend chip because without it the ladder can read as broken.
  // Live SPY 2026-08-12: every rung on BOTH sides of spot said SELL, which looks like a stuck sign
  // until you see the crossing sitting at 768.19 — above it dealers sell into strength because they
  // are LONG gamma, below it they sell into weakness because they are SHORT gamma. Same colour,
  // opposite mechanism, and the line between them is the whole story.
  const crossingIdx =
    depth.crossing != null ? rungs.findIndex((l) => l.price < depth.crossing!) : -1;

  // What stands between spot and the desk's own target. A price alone says nothing about how hard
  // it is to reach; the forced flow in the way is the difference between a target with the tape
  // behind it and one that has to be pushed through dealers the whole distance.
  const targetFlow =
    targetStrike != null && Number.isFinite(targetStrike) && targetStrike !== spot
      ? forcedFlowBetween(depth.levels, spot, targetStrike)
      : null;

  const Row = ({ l }: { l: (typeof rungs)[number] }) => {
    const w = Math.min(100, (Math.abs(l.notional) / scale) * 100);
    const buy = l.direction === "buy";
    return (
      <div className="flex items-center gap-1.5" key={l.price}>
        <span className="w-[3.75rem] shrink-0 text-right font-mono text-[10px] tabular-nums text-sky-300/70">
          {fmtStrike(l.price)}
        </span>
        <div className="relative h-[13px] min-w-0 flex-1">
          {/* the spine — zero */}
          <span aria-hidden className="absolute inset-y-[-1px] left-1/2 w-px bg-white/15" />
          <span
            aria-hidden
            className="absolute inset-y-[2px] rounded-[1px]"
            style={{
              width: `${w / 2}%`,
              ...(buy
                ? { right: "50%", backgroundColor: DEPTH_BUY_HEX, opacity: 0.85 }
                : { left: "50%", backgroundColor: DEPTH_SELL_HEX, opacity: 0.85 }),
            }}
          />
        </div>
        <span
          className={clsx(
            "w-[4.5rem] shrink-0 font-mono text-[10px] tabular-nums",
            buy ? "text-emerald-300" : l.direction === "sell" ? "text-rose-300" : "text-sky-300/55"
          )}
        >
          {l.direction === "flat" ? "·" : fmtMoney(Math.abs(l.notional))}
        </span>
        <span className="hidden w-[4.75rem] shrink-0 sm:inline" />
      </div>
    );
  };

  return (
    // Capped and centred rather than edge-to-edge: with the Cumulative Curve no longer sharing the
    // row, an uncapped ladder stretches every rung across a 1440px desk, and a 32-rung book of
    // hairline-tall bars that wide is harder to read than the half-width one it replaced.
    <div className="mx-auto w-full min-w-0 max-w-3xl">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-sky-300">
          Forced dealer flow
        </h3>
        <span className="font-mono text-[9px] uppercase tracking-wider text-sky-300/70">
          {underlying} · per {(depth.step_pct * 100).toFixed(1)}% band
        </span>
      </div>
      <p className="mb-3 text-[11px] leading-snug text-sky-300/80">
        Stock dealers must trade to stay hedged <em>if price gets there</em> — not resting orders.
        Buying left, selling right.
        {depth.calibration_factor != null && Number.isFinite(depth.calibration_factor) ? (
          <span
            className="ml-1 text-sky-300/65"
            title="Closed-form Black-Scholes gamma is scaled to match the matrix's own near-term total. The gap vs provider gamma largely reflects dividend yield — a known model limitation, not a data error."
          >
            · γ calibration {depth.calibration_factor.toFixed(2)}×
          </span>
        ) : null}
      </p>

      {targetFlow && targetFlow.bands > 0 && (
        <p
          className="mb-3 rounded-lg border border-cyan-400/25 bg-cyan-400/[0.06] px-3 py-2 text-[11px] leading-snug text-sky-100"
          title="Forced dealer hedging flow standing between the live price and Night Hawk's target for this ticker."
        >
          <span className="font-mono text-[10px] uppercase tracking-widest text-cyan-400">
            NH target {fmtStrike(targetStrike!)}
            {targetDirection ? ` · ${String(targetDirection).toUpperCase()}` : ""}
          </span>{" "}
          — {fmtMoney(Math.abs(targetFlow.notional))} of dealer{" "}
          <strong className={targetFlow.direction === "buy" ? "text-emerald-300" : "text-rose-300"}>
            {targetFlow.direction === "buy" ? "BUYING" : "SELLING"}
          </strong>{" "}
          stands between here and there
          {/* Never let a figure that stopped at the ladder's edge read as the whole story. */}
          {!targetFlow.complete && (
            <span className="text-sky-300/70">
              {" "}
              — measured only to {fmtStrike(targetFlow.coveredTo)}, the edge of this ladder; the
              rest of the path is beyond it.
            </span>
          )}
        </p>
      )}

      <div
        className="space-y-[3px]"
        role="img"
        // NOT "buying below spot, selling above" — that is only true of a book that is long gamma
        // throughout, and it is false whenever the modelled flip sits inside the ladder. Live SPY
        // 2026-08-12 was selling on BOTH sides. Describing the panel by an assumption it does not
        // hold would read a wrong market structure to a screen-reader user with no way to check it.
        aria-label={`Forced dealer hedging flow for ${underlying} by price level, drawn from net dealer gamma. Direction is per price band and can be the same on both sides of spot.`}
      >
        {rungs.map((l, i) => (
          <div key={l.price}>
            {i === spotIdx && (
              <div className="flex items-center gap-1.5 py-[3px]">
                <span className="w-[3.75rem] shrink-0 text-right font-mono text-[10px] font-bold tabular-nums text-white">
                  {fmtStrike(spot)}
                </span>
                <span aria-hidden className="h-px min-w-0 flex-1 bg-white/30" />
                <span className="w-[4.5rem] shrink-0 font-mono text-[9px] uppercase tracking-wider text-sky-300/80">
                  spot
                </span>
                <span className="hidden w-[4.75rem] shrink-0 sm:inline" />
              </div>
            )}
            {i === crossingIdx && i !== spotIdx && depth.crossing != null && (
              <div className="flex items-center gap-1.5 py-[3px]">
                <span className="w-[3.75rem] shrink-0 text-right font-mono text-[10px] font-bold tabular-nums text-amber-300">
                  {fmtStrike(depth.crossing)}
                </span>
                {/* Dashed, and amber rather than the spot row's solid white: this is a MODELLED
                    boundary the ladder derived, not an observed price. The two must not read as
                    equally hard facts. */}
                <span
                  aria-hidden
                  className="h-px min-w-0 flex-1"
                  style={{
                    backgroundImage:
                      "repeating-linear-gradient(to right, rgba(252,211,77,0.75) 0 5px, transparent 5px 9px)",
                  }}
                />
                <span
                  className="w-[4.5rem] shrink-0 font-mono text-[9px] uppercase tracking-wider text-amber-300/80"
                  title="Net dealer gamma changes sign here. Above it dealers DAMP moves (long gamma); below it they AMPLIFY them (short gamma) — which is why both sides can show the same trade direction for opposite reasons."
                >
                  γ flip
                </span>
                <span className="hidden w-[4.75rem] shrink-0 sm:inline" />
              </div>
            )}
            {i === callWallIdx && i !== spotIdx && i !== crossingIdx && callWall != null && (
              <div className="flex items-center gap-1.5 py-[3px]">
                <span className="w-[3.75rem] shrink-0 text-right font-mono text-[10px] font-bold tabular-nums text-rose-300">
                  {fmtStrike(callWall)}
                </span>
                <span
                  aria-hidden
                  className="h-px min-w-0 flex-1"
                  style={{
                    backgroundImage:
                      "repeating-linear-gradient(to right, rgba(253,164,175,0.75) 0 5px, transparent 5px 9px)",
                  }}
                />
                <span className="w-[4.5rem] shrink-0 font-mono text-[9px] uppercase tracking-wider text-rose-300/80">
                  call wall
                </span>
                <span className="hidden w-[4.75rem] shrink-0 sm:inline" />
              </div>
            )}
            {i === putWallIdx &&
              i !== spotIdx &&
              i !== crossingIdx &&
              i !== callWallIdx &&
              putWall != null && (
                <div className="flex items-center gap-1.5 py-[3px]">
                  <span className="w-[3.75rem] shrink-0 text-right font-mono text-[10px] font-bold tabular-nums text-emerald-300">
                    {fmtStrike(putWall)}
                  </span>
                  <span
                    aria-hidden
                    className="h-px min-w-0 flex-1"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(to right, rgba(110,231,183,0.75) 0 5px, transparent 5px 9px)",
                    }}
                  />
                  <span className="w-[4.5rem] shrink-0 font-mono text-[9px] uppercase tracking-wider text-emerald-300/80">
                    put wall
                  </span>
                  <span className="hidden w-[4.75rem] shrink-0 sm:inline" />
                </div>
              )}
            <Row l={l} />
          </div>
        ))}
      </div>

      {/* The sentence the ladder cannot draw. Which side of the modelled flip spot currently sits
          on decides whether dealer hedging steadies this tape or accelerates it, and that is the
          single most actionable thing on this panel. */}
      {depth.crossing != null && (
        <p className="mt-2 font-mono text-[10px] leading-snug text-sky-300/75">
          {spot < depth.crossing ? (
            <>
              Spot is <span className="text-bear-text">below</span> the modelled flip — dealers are
              short gamma here and hedging <span className="text-bear-text">amplifies</span> moves.
            </>
          ) : (
            <>
              Spot is <span className="text-emerald-300">above</span> the modelled flip — dealers are
              long gamma here and hedging <span className="text-emerald-300">damps</span> moves.
            </>
          )}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[9px] uppercase tracking-[0.16em] text-sky-300/70">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 rounded-[1px]" style={{ backgroundColor: DEPTH_BUY_HEX }} />
          dealers buy
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2 rounded-[1px]" style={{ backgroundColor: DEPTH_SELL_HEX }} />
          dealers sell
        </span>
        {depth.crossing != null && (
          <span title="Where the damping bowl becomes an accelerating slide — net dealer gamma changes sign here.">
            regime flips {fmtStrike(depth.crossing)}
          </span>
        )}
        <span title={`Each band spans about ${fmtMoney(bandUsd)} of price.`}>
          {depth.contracts_used} contracts
        </span>
      </div>

      {/* The honest limits. These are not a disclaimer — a reader who thinks this is resting
          liquidity will size a trade wrong, so they belong on the surface, not in a doc. */}
      <p className="mt-2 text-[10px] leading-snug text-sky-300/65">
        Conditional flow, not resting liquidity. Assumes dealers hedge fully and continuously, that
        calls are dealer-long and puts dealer-short, and holds volatility fixed across the ladder.
      </p>
    </div>
  );
}

/** Matrix colour key — swatches + hover help, driven by the same constants the cells are painted
 *  from (see heatmapLegendItems). Presentational only. */
function MatrixLegend({ lens, vocab }: { lens: GexHeatmapLens; vocab: LensVocab }) {
  const items = heatmapLegendItems(lens, vocab);
  return (
    <div
      className="gex-matrix-legend mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-sky-300/70"
      aria-label={`${vocab.noun} matrix colour key`}
    >
      {items.map((item) => {
        if (item.kind === "scale") {
          return (
            <span key="scale" className="flex items-center gap-1.5" title={item.help}>
              <span>{item.negLabel}</span>
              <span
                aria-hidden
                className="inline-block h-1.5 w-12 rounded-full"
                style={{
                  backgroundImage: `linear-gradient(to right, ${item.fromHex}, rgba(255,255,255,0.06), ${item.toHex})`,
                }}
              />
              <span>{item.posLabel}</span>
            </span>
          );
        }
        if (item.kind === "swatch") {
          return (
            <span key={item.label} className="flex items-center gap-1.5" title={item.help}>
              <span
                aria-hidden
                className="inline-block size-2 rounded-[2px]"
                style={{ backgroundColor: item.hex, boxShadow: `0 0 6px ${item.hex}66` }}
              />
              {item.label}
            </span>
          );
        }
        return (
          <span key={item.label} className="flex items-center gap-1.5" title={item.help}>
            <span aria-hidden className="text-sky-300/25">
              {item.glyph}
            </span>
            {item.label}
          </span>
        );
      })}
    </div>
  );
}

export function GexHeatmap({
  ticker: initialTicker = "SPY",
  nativeShell = false,
}: {
  ticker?: string;
  nativeShell?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlBoot = useMemo(() => parseThermalUrlState(new URLSearchParams(searchParams.toString())), []);
  const [ticker, setTicker] = useState(
    () => urlBoot.ticker ?? initialTicker.toUpperCase()
  );
  const [lens, setLens] = useState<Lens>(() => (urlBoot.lens as Lens) ?? "gex");
  // SPY/SPX/QQQ triple desk — default OFF so a ticker search always lands on that
  // ticker's own matrix (previously this inline default (true unless `compare=0`)
  // contradicted parseThermalUrlState's own tested contract (false unless
  // `compare=1`/`true`) — the triple desk is hardcoded to SPY/SPX/QQQ
  // (THERMAL_COMPARE_TICKERS), so searching e.g. NVDA while it defaulted ON left the
  // search silently inert until a member manually toggled the triple desk off.
  // Reading urlBoot.compare (the shared, tested parser) instead of re-deriving the
  // default here fixes the inconsistency at its source. See docs/audit/FINDINGS.md.
  const [compare, setCompare] = useState(() => urlBoot.compare);
  const compareDeskRef = useRef<ThermalTripleDeskHandle>(null);
  const captureRef = useRef<HTMLDivElement>(null);
  const [captureBusy, setCaptureBusy] = useState(false);
  const [compareDeskRefreshing, setCompareDeskRefreshing] = useState(false);
  const [compareSet, setCompareSet] = useState<ThermalComparePresetId>(() =>
    urlBoot.compareSet ?? resolveComparePresetIdForTicker(urlBoot.ticker ?? initialTicker),
  );
  const comparePreset = useMemo(() => thermalComparePreset(compareSet), [compareSet]);
  const compareGridTickers = useMemo(
    () => orderComparePresetTickers(comparePreset, ticker),
    [comparePreset, ticker],
  );

  useEffect(() => {
    if (!compare) return;
    prefetchGexHeatmapTickers(compareGridTickers);
  }, [compare, compareGridTickers]);

  // Warm the likely compare preset on landing so toggling Grid paints instantly.
  useEffect(() => {
    const presetId = compareSet ?? resolveComparePresetIdForTicker(ticker);
    prefetchGexHeatmapTickers(orderComparePresetTickers(thermalComparePreset(presetId), ticker));
  }, [compareSet, ticker]);
  const urlSyncedRef = useRef(false);
  // View selection ("pair-a" = Matrix (full width); "pair-b" = Profile + Curve + Shift).
  // Lifted to a controlled state (UI refactor) so the view TabList can live on the
  // top control row while its TabPanels render in the body — both share this value.
  // Tab A is now the Matrix ALONE (full content width so the far-dated monthly columns
  // breathe); the Gamma Profile moved into Tab B alongside the Curve + Shift (all three
  // are strike-axis profile views, so they group naturally).
  const [pairView, setPairView] = useState<"pair-a" | "pair-b" | "pair-c" | "pair-d">("pair-a");
  // Cross-tool overlay toggles (default on; auto-hidden when the overlay is null).
  const [showFlow, setShowFlow] = useState(true);
  const [showDarkPool, setShowDarkPool] = useState(true);
  // Expiry scope for the profile + curve (Rank 5). "all" = today's behavior (server
  // strike_totals); "0dte" = the nearest/earliest expiry; otherwise a specific expiry
  // string. The subset re-sums cells[strike] over the chosen expiry/expiries entirely
  // client-side (no refetch) and re-derives walls/flip from those filtered totals.
  // Default is the NEAREST expiry, not "all" — and deliberately not labelled "0DTE".
  //
  // The Key Levels row now follows this scope (see filteredLevels below), and an aggregate default
  // is what produced the original defect: a call wall blended across three settlement dates sitting
  // beside a single-expiry max pain. Nearest-expiry is the scope a member is almost always asking
  // about, and it is the only one where every tile describes the same book.
  //
  // NOT "0dte": most single names have no daily chain at all (AXTI/LITE/COHR on the live board all
  // carry a 2DTE nearest), so a 0DTE chip would be an outright lie on the majority of tickers. The
  // picker shows the real date and its real DTE instead. `expiryScope` is resolved against the live
  // axis in an effect below, since `expiries` is not known at mount.
  const [expiryScope, setExpiryScope] = useState<string>("all");
  // Guards the ONE-TIME "all" -> nearest-expiry default resolution below (Rank 5's own effect
  // re-arms it per ticker — see the reset effect further down). Declared here, not beside its
  // resolution effect, so the ticker-switch reset effect (which runs earlier in render order)
  // can clear it without a forward reference.
  const scopeResolvedRef = useRef(false);
  const [highlightStrike, setHighlightStrike] = useState<number | null>(() => urlBoot.strike);
  const pendingStrikeScrollRef = useRef<number | null>(urlBoot.strike);
  const matrixPollMs = usePollIntervalMs(2_000, 5_000);
  const quotePollMs = usePollIntervalMs(2_000, 5_000);
  const sessionLive = useEtMarketOpen();

  // Deep-link: keep ?ticker=&lens=&compare= in sync so desks can share the exact view.
  useEffect(() => {
    if (!urlSyncedRef.current) {
      urlSyncedRef.current = true;
      // First paint may already match URL from boot state — still write once for normalize.
    }
    const qs = buildThermalUrlSearch(new URLSearchParams(searchParams.toString()), {
      ticker,
      lens: lens as ThermalLens,
      compare,
      compareSet: compare ? compareSet : null,
      strike: highlightStrike,
    });
    const next = qs ? `${pathname}?${qs}` : pathname;
    const cur = searchParams.toString() ? `${pathname}?${searchParams.toString()}` : pathname;
    if (next !== cur) router.replace(next, { scroll: false });
  }, [ticker, lens, compare, compareSet, highlightStrike, pathname, router, searchParams]);

  // Fast-move bypass: when the live quote diverges from the cached matrix snapshot spot
  // by >0.5%, we append `&force=1` to the matrix key for ONE refetch (then clear it) so
  // the gamma/vanna profile recomputes immediately instead of waiting out the 5s cache.
  // `forceNonce` is monotonic (never reused) + `forceActive` flips force on/off — clearing
  // nonce back to 0 then bumping to 1 reused the same SWR key and could paint a stale force
  // payload. `fastFlash` drives a header pulse.
  const [forceNonce, setForceNonce] = useState(0);
  const [forceActive, setForceActive] = useState(false);
  const [fastFlash, setFastFlash] = useState(false);
  // Last time a force was actually fired — throttles to ≤1 per 5s so a fast move can't
  // spam force-recomputes / blow the shared chain budget. Ref so it never re-renders.
  const lastForceAtRef = useRef(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Fallback timer that guarantees forceActive returns to false even if SWR resolves the
  // forced revalidation instantly (cache/dedupe/batch) and the settle effect is missed.
  const forceResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const matrixKey =
    forceActive && forceNonce > 0
      ? `/api/market/gex-heatmap?ticker=${encodeURIComponent(ticker)}&force=1&n=${forceNonce}`
      : `/api/market/gex-heatmap?ticker=${encodeURIComponent(ticker)}`;

  // When the force key resolves (success OR error), clear forceActive so the next
  // refresh reads cache again — force must NEVER become the steady state (Rank 19).
  // These callbacks fire EXACTLY when the forced request settles (never prematurely,
  // always eventually), so they're the primary, race-free reset path. The armed
  // fallback timeout in the fast-move effect is the backstop for any missed callback.
  const clearForceNonce = () => {
    setForceActive(false);
  };
  const armForce = () => {
    setForceNonce((n) => n + 1);
    setForceActive(true);
  };
  // `mutate` powers the retry buttons on the empty/error states below. Was
  // previously unused; adding it turns passive dead-ends into recoverable states
  // without any second fetch layer.
  const { data, isLoading, error, mutate } = useSWR<GexHeatmapResponse>(
    matrixKey,
    fetchGexHeatmap,
    {
      refreshInterval: matrixPollMs,
      refreshWhenHidden: false,
      // Global shell disables focus revalidation (#2224). Matrix stays live via refreshInterval
      // while the tab is visible; server cache keeps focus returns cheap when re-enabled per-hook.
      revalidateOnFocus: false,
      keepPreviousData: true,
      fallbackData: readGexHeatmapSessionCache<GexHeatmapResponse>(ticker),
      onSuccess: (payload) => {
        if (payload?.available && payload.gex?.strike_totals) {
          writeGexHeatmapSessionCache(ticker, payload);
        }
        clearForceNonce();
      },
      onError: clearForceNonce,
    }
  );

  // Live spot tape — a SEPARATE, fast (~1.5s) SWR just for the header price. Index
  // spot is true real-time WS; stocks/ETFs are shared-cached REST. The gamma
  // matrix keeps its own 5s cache above; the header quote polls at 5s.
  // Kept as the REST safety net (and the sole source for tickers the push stream
  // hasn't reported yet) — the push stream below overlays on top when live.
  const { data: quote } = useSWR<QuoteResponse>(
    `/api/market/quote?ticker=${encodeURIComponent(ticker)}`,
    fetchQuote,
    { refreshInterval: quotePollMs, refreshWhenHidden: false, revalidateOnFocus: false, keepPreviousData: true }
  );

  // Sub-second stock/ETF push (PR 3/3 of the sub-second-spot project) — reads the
  // same stock-candle-store WS feed the quote route's "ws" source already used,
  // just pushed instead of polled. Sits between the index pulse overlay (below,
  // sub-second, SPX/VIX-only) and the ~1.5s quote SWR in the header's freshness
  // chain: index pulse > this stock push > quote SWR > matrix snapshot spot.
  const { quotes: stockPushQuotes } = useLiveQuoteStream([ticker]);

  // ── Sub-second INDEX spot via the pulse SSE (zero new REST cost) ───────────────
  // The same proven pulse stream that feeds the SPX desk header / SpxLiveStrip
  // (createPulseEventSource → /api/market/spx/pulse/stream, fed by the already-open
  // Massive indices WS) also carries the index roots below. For an INDEX ticker we
  // OVERLAY the pushed spot/change% on the header — ticking sub-second instead of the
  // ~1.5s quote SWR — while the quote SWR stays mounted as the REST backstop and as
  // the sole source for every stock/ETF (non-index) ticker. Reads a shared snapshot;
  // no rate-limiter funnel, no per-ticker REST.
  const [pulseSnap, setPulseSnap] = useState<PulseStreamSnapshot | null>(null);
  useEffect(() => {
    const conn = createPulseEventSource((snap) => setPulseSnap(snap));
    return () => conn?.close();
  }, []);

  // ── Stale cross-ticker gate (Rank 10) ───────────────────────────────────────
  // Both SWRs use keepPreviousData, so on a ticker switch the PREVIOUS ticker's
  // payload renders under the NEW title for ~one round-trip. `stale` is true while
  // the in-hand matrix belongs to a different underlying than the selected ticker;
  // we show the skeleton in that window and gate the fast-move effect on it so the
  // new quote isn't compared against the old ticker's spot (a spurious divergence).
  const stale =
    data != null && (data.underlying ?? "").toUpperCase() !== ticker.toUpperCase();
  // Header tape is guarded the same way: only trust the quote when it's for the
  // selected ticker (it also uses keepPreviousData across switches).
  const quoteMatches =
    quote != null && (quote.ticker ?? "").toUpperCase() === ticker.toUpperCase();

  // Matrix content presence — drives the "Live" vs "Quote only" badge (Rank 14).
  const hasStrikes = (data?.strikes?.length ?? 0) > 0;
  // Green "Live" only when a fresh, current-ticker chain actually has strikes.
  const live = !error && Boolean(data?.available) && hasStrikes && !stale;
  // A spot resolved but the chain is empty (e.g. emptyHeatmap sets available:true
  // with a spot and no strikes) → a quieter "Quote only" state, not a pulsing Live.
  const quoteOnly = !error && Boolean(data?.available) && !hasStrikes && !stale;
  const fetchFailed = Boolean(error) && !isLoading;

  // The status pill may only claim "live" when the CASH SESSION is open. `live` above is a
  // content check ("we hold a chain for this ticker"), not a freshness one — see
  // thermalQuoteBadge() for the 2026-08-21 capture where it labelled SPY's 16:00 close as a live
  // quote at 20:41 ET. `marketOpenNow` stays null until the effect below resolves the clock on
  // the CLIENT: deriving it during render would make the server's ET and the browser's ET part
  // of the same HTML and risk a hydration mismatch, and "not yet known" must not render as live.
  const [marketOpenNow, setMarketOpenNow] = useState<boolean | null>(null);
  useEffect(() => {
    const tick = () => setMarketOpenNow(isEtCashRth(new Date()));
    tick();
    // 30s is well inside the resolution a member cares about for an open/close flip, and far
    // cheaper than the 1s tick the freshness bar needs for its age readouts.
    const id = setInterval(tick, 30_000);
    return () => clearInterval(id);
  }, []);
  const quoteBadge = thermalQuoteBadge({ hasChain: live, quoteOnly, marketOpen: marketOpenNow });

  const spot = data?.spot ?? 0;

  // ── Fast-move bypass: detect a >0.5% divergence between the LIVE quote price and the
  // cached matrix snapshot spot, and force ONE immediate matrix recompute (throttled to
  // ≤1 per 8s). This keeps the gamma/vanna profile ~20s when calm but refreshes it
  // instantly during volatile moves. The steady-state 20s refresh is untouched — force
  // is purely an ADDITIONAL trigger. Compares quote.price vs data.spot per the spec.
  const quotePrice = quote?.price ?? 0;
  useEffect(() => {
    if (!sessionLive) return;
    // Guard: only compare when BOTH feeds are for the currently-selected ticker.
    // On a ticker switch keepPreviousData leaves the old matrix/quote in hand for a
    // round-trip; comparing the new quote vs the old spot would manufacture a huge
    // false divergence and spuriously fire force=1. (Rank 10)
    if (stale || !quoteMatches) return;
    if (!(spot > 0) || !(quotePrice > 0)) return;
    const divergence = Math.abs(quotePrice - spot) / spot;
    if (divergence <= 0.005) return;
    const nowMs = Date.now();
    if (nowMs - lastForceAtRef.current < 5_000) return; // throttle: ≤1 force / 5s
    lastForceAtRef.current = nowMs;
    armForce(); // appends &force=1 to the matrix key for one refetch
    // Subtle, reduced-motion-safe header flash so the forced refresh is visible.
    setFastFlash(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setFastFlash(false), 2_000);
    // Arm a fallback that CLEARS forceActive a few seconds out, no matter what SWR
    // does — guarantees force can never become steady state even if the SWR
    // onSuccess/onError reset is somehow missed. The forced request still fires
    // first (4s ≫ a round-trip), so the bypass is never short-circuited. (Rank 19)
    if (forceResetTimerRef.current) clearTimeout(forceResetTimerRef.current);
    forceResetTimerRef.current = setTimeout(() => setForceActive(false), 4_000);
  }, [quotePrice, spot, stale, quoteMatches, sessionLive]);

  // Age-based force (SPX Slayer parity): RTH only — off-hours uses cron warm + cached poll.
  useEffect(() => {
    if (stale || !sessionLive) return;
    const tick = () => {
      if (forceActive) return;
      const asofRaw = data?.asof;
      const asofMs = asofRaw ? new Date(asofRaw).getTime() : NaN;
      const nowMs = Date.now();
      if (
        !shouldForceMatrixRefresh({
          asofMs: Number.isFinite(asofMs) ? asofMs : null,
          nowMs,
          lastForceAtMs: lastForceAtRef.current,
          sessionLive,
        })
      ) {
        return;
      }
      lastForceAtRef.current = nowMs;
      armForce();
      setFastFlash(true);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => setFastFlash(false), 2_000);
      if (forceResetTimerRef.current) clearTimeout(forceResetTimerRef.current);
      forceResetTimerRef.current = setTimeout(() => setForceActive(false), 4_000);
    };
    tick();
    const id = setInterval(tick, 1_000);
    return () => clearInterval(id);
  }, [data?.asof, stale, ticker, forceActive, sessionLive]);

  // Reset throttle + force state when the ticker changes so a switch starts clean.
  // Also reset the expiry scope back to "All" — the expiry axis differs per chain, so a
  // per-expiry chip from the previous ticker would be stale against the new one (Rank 5).
  //
  // BUG FIX (2026-11-01): `scopeResolvedRef` previously was NEVER reset here, so the "all" ->
  // nearest-expiry default resolution below (#2103, "Default scope is the NEAREST expiry, not
  // 'all'") only ever fired for the FIRST ticker the component mounted with. Every ticker
  // switch reset `expiryScope` to "all" via this effect, but with `scopeResolvedRef.current`
  // stuck `true` from the first resolution, the resolution effect's one-time guard
  // (`!scopeResolvedRef.current && expiryScope === "all"`) never re-armed — so Key Levels/
  // profile/curve silently stayed on the unscoped near-term aggregate for every ticker after
  // the first, instead of resolving to that ticker's own nearest expiry like the first one did.
  useEffect(() => {
    lastForceAtRef.current = 0;
    setForceNonce(0);
    setFastFlash(false);
    setExpiryScope("all");
    scopeResolvedRef.current = false;
  }, [ticker]);

  // Clear any pending timers on unmount.
  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      if (forceResetTimerRef.current) clearTimeout(forceResetTimerRef.current);
    };
  }, []);
  const expiries = useMemo(() => data?.expiries ?? [], [data?.expiries]);
  const strikes = useMemo(() => data?.strikes ?? [], [data?.strikes]);
  // Front-expiry max pain as served. The per-expiry override lands below, once `expiryScope` is
  // resolved — this stays the fallback for VEX/DEX/CHARM and for legacy payloads with no map.
  const aggregateMaxPain = data?.max_pain ?? null;

  // ── Cross-tool overlays (server-enriched, may be null per-feed) ──────────────
  const flowByStrike = useMemo(
    () => data?.overlays?.flow_by_strike ?? null,
    [data?.overlays?.flow_by_strike]
  );
  const darkPoolLevels = useMemo(
    () => data?.overlays?.dark_pool_levels ?? null,
    [data?.overlays?.dark_pool_levels]
  );
  const hasFlowOverlay = flowByStrike != null && Object.keys(flowByStrike).length > 0;
  const hasDarkPoolOverlay = darkPoolLevels != null && darkPoolLevels.length > 0;

  // Two DIFFERENT reasons an overlay is missing, and the member has to be able to tell them apart.
  //
  // The UW overlays (flow-per-strike + dark pool) are gated server-side to a ~21-name allowlist
  // because UW is capped at 2 RPS CLUSTER-WIDE, shared with the desk / Largo / Night Hawk / HELIX
  // (see lib/heatmap-allowlist.ts). Off-allowlist tickers still get the full dealer-gamma matrix —
  // they just serve the overlay-free contract, permanently and by design.
  //
  // The sector grid makes this the COMMON case rather than the exception: whole presets (Space,
  // Energy, Financials, Biotech) are entirely off-allowlist, so without this distinction five
  // columns would sit there reading "unavailable" forever and every one of them would look like a
  // broken feed. "Not offered for this symbol" is a different sentence from "nothing in the window
  // right now", and only one of them is a reason to come back later.
  const overlaysOfferedForTicker = isHeatmapOverlayAllowed(ticker);

  // ── Intraday migration per lens (GEX/VEX/DEX/CHARM) — server-computed, cached with matrix. ──
  const shift = (matrixShiftForLens(lens, data) ?? null) as GexShift | null;
  // Which lenses carry shift blocks in THIS payload — older caches may omit dex/charm shifts.
  const hasShiftForLens =
    (lens === "gex" && data?.shift != null) ||
    (lens === "vex" && data?.vex_shift != null) ||
    (lens === "dex" && data?.dex_shift != null) ||
    (lens === "charm" && data?.charm_shift != null);
  const hasDex = data?.dex != null;
  const hasCharm = data?.charm != null;

  // Server-computed alert events (Rank 4c)
  // extra fetch. Only trust the CURRENT ticker's events (keepPreviousData can leave a prior
  // ticker's list in hand across a switch). Empty/absent → strip renders nothing.
  const events = useMemo<GexEvent[]>(() => (stale ? [] : data?.events ?? []), [stale, data?.events]);

  // Day-over-day EOD HISTORY context — GEX-anchored (flip/walls/net-GEX). Present only once
  // ≥1 prior trading-day snapshot exists (absent on cold history, the norm until the EOD cron
  // has run a few sessions). Guarded against the stale-ticker window like events. When null,
  // every history affordance below renders nothing — the UI is exactly as today.
  const historyContext = useMemo<HistoryContext | null>(
    () => (stale ? null : data?.history_context ?? null),
    [stale, data?.history_context]
  );

  // Guard: if the active lens's block vanishes (ticker switch to an older cache, or DEX/CHARM
  // simply absent), fall back to GEX so we never sit on a lens with no data. GEX/VEX always
  // ship when a matrix exists; only DEX/CHARM can disappear, so we only need to watch those.
  useEffect(() => {
    if (data == null) return;
    if (lens === "dex" && !hasDex) setLens("gex");
    else if (lens === "charm" && !hasCharm) setLens("gex");
  }, [data, lens, hasDex, hasCharm]);

  // The mirror of the guard above, for the DEPTH view. Its tab only renders under GEX — the ladder
  // is built from dealer gamma and means nothing under vanna/delta/charm — so switching lens while
  // it is open would leave the panel selected with no tab highlighted anywhere: the ladder still on
  // screen, silently describing gamma, under a lens the reader believes they just changed to.
  // Fall back to the matrix instead.
  useEffect(() => {
    if (lens !== "gex" && pairView === "pair-c") setPairView("pair-a");
  }, [lens, pairView]);

  // Peak |net premium| across mapped strikes — drives the flow-marker width scale.
  const flowPeak = useMemo(() => {
    if (!flowByStrike) return 0;
    let p = 0;
    for (const f of Object.values(flowByStrike)) {
      const a = Math.abs(f.net_prem);
      if (a > p) p = a;
    }
    return p;
  }, [flowByStrike]);

  // Active metric block (client-side switch — no refetch; every block is in the payload).
  // All four lenses share the SAME cells/strike_totals shape, so the profile/curve/matrix/
  // filter machinery below is block-shape-agnostic — only the levels differ (GEX/VEX carry
  // walls + flip; DEX/CHARM carry a single `zero_level` pivot in place of walls/flip).
  const block =
    lens === "gex" ? data?.gex : lens === "vex" ? data?.vex : lens === "dex" ? data?.dex : data?.charm;
  const cells = useMemo(() => block?.cells ?? {}, [block?.cells]);
  const strikeTotals = useMemo(() => block?.strike_totals ?? {}, [block?.strike_totals]);
  // Central pivot: gamma/vanna FLIP for GEX/VEX, delta-/charm-ZERO level for DEX/CHARM.
  // Both are a single strike the profile divider + curve zero-crossing render against, so
  // we unify them into one `flip` for the shared visuals.
  const flip =
    lens === "gex"
      ? data?.gex?.flip ?? null
      : lens === "vex"
        ? data?.vex?.flip ?? null
        : lens === "dex"
          ? data?.dex?.zero_level ?? null
          : data?.charm?.zero_level ?? null;
  const total = block?.total ?? 0;

  // Per-lens walls — GEX/VEX only; DEX/CHARM have NO walls (null → wall tiles/tags hide).
  const posWall = lens === "gex" ? (data?.gex?.call_wall ?? null) : lens === "vex" ? (data?.vex?.pos_wall ?? null) : null;
  const negWall = lens === "gex" ? (data?.gex?.put_wall ?? null) : lens === "vex" ? (data?.vex?.neg_wall ?? null) : null;

  // ── PER-EXPIRY KEY LEVELS ────────────────────────────────────────────────────────────────
  // The panel used to mix scopes and admit it in a footnote: flip/walls/netGEX/King summed the
  // near-term expiries while Max Pain was a single expiry. Six tiles, two different books.
  //
  // The machinery to fix it already existed — `expiryScope` -> `selectedExpiries` ->
  // `filterStrikeTotals` -> `recomputeLevels` — it was just wired ONLY to the profile and curve.
  // The tiles now read those same values (see the filteredLevels block below), so one control
  // scopes the whole view and the profile can never disagree with the row above it.
  //
  // The pin contest: how much of the NEAR-SPOT gamma each expiry actually owns. This is what the
  // "will today pin, or have dealers moved to the next expiry" question turns on — not where each
  // expiry's max pain sits.
  const gammaShares = useMemo(
    () => (lens === "gex" && data?.gex?.cells ? gammaShareByExpiry(data.gex.cells, spot) : []),
    [lens, data?.gex?.cells, spot]
  );

  const maxPain = aggregateMaxPain;
  // Per-lens regime posture — DEX/CHARM only; these still drive their posture cells in the
  // KEY LEVELS box. (The GEX/VEX posture pills, the regime-read blurb, and the how-to-read
  // explainer were removed in the declutter pass — those are gone, so their derived strings
  // are too.) Defensive `?.regime?.` — the engine always writes `regime` today, but an older
  // CACHED payload could lack it; non-optional `.regime` access would white-screen the component.
  const dexPosture = data?.dex?.regime?.posture ?? null;
  const charmPosture = data?.charm?.regime?.posture ?? null;

  // ── Per-expiry / 0DTE scope (Rank 5) ─────────────────────────────────────────
  // "0dte" resolves to today's date if it's on the axis, else the earliest expiry.
  const zeroDteExpiry = useMemo<string | null>(() => {
    if (expiries.length === 0) return null;
    // ET, not UTC: `toISOString().slice(0,10)` rolls to "tomorrow" after ~20:00 ET, mislabeling
    // the 0DTE chip. en-CA formats as YYYY-MM-DD, matching the expiry-axis date strings.
    const today = todayEt();
    return expiries.includes(today) ? today : expiries[0];
  }, [expiries]);

  // Far-dated standard-monthly (3rd-Friday) expiries present in the axis — the OpEx columns the
  // server now appends. Drives the "Monthly"/"Near" horizon presets + the gold far-dated chips.
  const monthlyExpiries = useMemo<string[]>(
    () => expiries.filter((e) => isMonthlyExpiry(e)),
    [expiries]
  );
  // Near-term = everything that isn't a far-dated monthly OpEx column.
  const nearExpiries = useMemo<string[]>(
    () => expiries.filter((e) => !isMonthlyExpiry(e)),
    [expiries]
  );

  // Resolve the default to the real nearest expiry once the axis is known, and re-resolve whenever
  // the current pick falls off it — the ET rollover prunes settled expiries, and a scope pointing at
  // a settled date would render every tile as a dash with no explanation. `scopeResolvedRef` itself
  // is declared earlier (beside `expiryScope`) so the ticker-switch reset effect above can clear it.
  useEffect(() => {
    if (expiries.length === 0) return;
    const isPreset = expiryScope === "near" || expiryScope === "monthly" || expiryScope === "0dte";
    if (!scopeResolvedRef.current && expiryScope === "all") {
      scopeResolvedRef.current = true;
      setExpiryScope(expiries[0]);
      return;
    }
    if (!isPreset && expiryScope !== "all" && !expiries.includes(expiryScope)) {
      setExpiryScope(expiries[0]);
    }
  }, [expiries, expiryScope]);

  // The expiries the profile + curve sum over. null ⇒ "All" (use server near-term totals).
  // "near"/"monthly" are HORIZON presets summing the near-term vs far-dated OpEx columns; a bare
  // date is a single-expiry scope. A horizon preset that resolves empty falls back to null ("All").
  const selectedExpiries = useMemo<string[] | null>(() => {
    if (expiryScope === "all") return null;
    if (expiryScope === "0dte") return zeroDteExpiry ? [zeroDteExpiry] : null;
    if (expiryScope === "near") return nearExpiries.length ? nearExpiries : null;
    if (expiryScope === "monthly") return monthlyExpiries.length ? monthlyExpiries : null;
    return [expiryScope];
  }, [expiryScope, zeroDteExpiry, nearExpiries, monthlyExpiries]);

  /** Matrix columns follow the same expiry scope as profile/key-levels when narrowed. */
  const matrixExpiries = useMemo(() => {
    if (selectedExpiries == null) return expiries;
    const set = new Set(selectedExpiries);
    const filtered = expiries.filter((e) => set.has(e));
    return filtered.length ? filtered : expiries;
  }, [expiries, selectedExpiries]);

  /** Top 4 + / top 4 − per expiry column — same ladder rule as compare grids. */
  const matrixTopHighlights = useMemo(
    () => compactPerExpiryTopHighlights(cells, strikes, matrixExpiries),
    [cells, strikes, matrixExpiries],
  );

  // Warm the ACTIVE preset's session cache so its columns paint together.
  //
  // This effect arrived with the fixed SPY|SPX|QQQ triple and warmed a constant. The grid is now a
  // sector dropdown, so the warm set has to follow `compareSet` — otherwise switching sector paints
  // five cold columns and the prefetch is doing nothing but burning one stale batch on open.
  // Re-running per preset is safe precisely because prefetchGexHeatmapTickers aborts the batch it
  // supersedes; a member scrolling the dropdown leaves at most one batch in flight.
  useEffect(() => {
    if (!compare) return;
    const presetId = compareSet ?? resolveComparePresetIdForTicker(ticker);
    prefetchGexHeatmapTickers(orderComparePresetTickers(thermalComparePreset(presetId), ticker));
  }, [compare, compareSet, ticker]);

  // Filtered per-strike totals (re-summed from cells when a subset is active; the server
  // strike_totals verbatim for "All" so it exactly matches today's behavior). These drive
  // the profile bars AND the cumulative curve. Zero refetch — both are in the payload.
  const filteredTotals = useMemo(
    () => filterStrikeTotals(cells, strikeTotals, selectedExpiries),
    [cells, strikeTotals, selectedExpiries]
  );

  // Walls + flip/zero recomputed from the FILTERED totals so the profile levels track the
  // selected scope. For "All" we keep the server-computed levels (authoritative); for a
  // subset we mirror the server's primary method client-side. DEX/CHARM have NO walls — we
  // null them so a filtered scope never synthesizes phantom call/put tags, but the central
  // pivot (zero_level) still re-derives via the same sign-crossing path.
  const filteredLevels = useMemo(() => {
    if (selectedExpiries == null) return { posWall, negWall, flip };
    const r = recomputeLevels(filteredTotals, spot);
    return isWallLens(lens) ? r : { posWall: null, negWall: null, flip: r.flip };
  }, [selectedExpiries, filteredTotals, spot, posWall, negWall, flip, lens]);
  const profilePosWall = filteredLevels.posWall;
  const profileNegWall = filteredLevels.negWall;
  const profileFlip = filteredLevels.flip;

  // ── The Key Levels row reads the SAME scoped values as the profile ───────────────────────
  // This is the fix. These four tiles used the unscoped server aggregate while Max Pain used a
  // single expiry, so the row described two books at once and said so in a footnote. Reusing
  // `filteredLevels` (rather than deriving a parallel copy) means the tiles and the profile below
  // them can never disagree about where the wall is.
  const keyPosWall = filteredLevels.posWall;
  const keyNegWall = filteredLevels.negWall;
  const keyFlip = filteredLevels.flip;
  const keyTotal =
    selectedExpiries == null
      ? total
      : Object.values(filteredTotals).reduce((a, b) => (Number.isFinite(b) ? a + b : a), 0);
  // Max pain is the one tile that cannot come from the gamma cells — it needs OPEN INTEREST — so
  // it reads the server's per-expiry map. Only meaningful for a SINGLE-expiry scope: a horizon
  // preset spans several settlement dates, and max pain across settlement dates is the exact blend
  // this panel is removing. Presets keep the served front-expiry value and the label says so.
  //
  // Deliberately NOT gated on `lens`: max pain comes from OPEN INTEREST, which is the same book
  // no matter which greek surface is on screen. DEX and CHARM render a max-pain tile too, and
  // gating this on GEX left those tiles serving the unscoped front-expiry value under a footnote
  // that said the row was scoped.
  const scopedMaxPain =
    selectedExpiries?.length === 1 && data?.max_pain_by_expiry
      ? data.max_pain_by_expiry[selectedExpiries[0]]
      : undefined;
  const keyMaxPain = scopedMaxPain !== undefined ? scopedMaxPain : maxPain;

  // Which expiry the row is actually describing, and how much of the near-spot gamma it owns.
  const scopedExpiryLabel = selectedExpiries?.length === 1 ? selectedExpiries[0] : null;
  const scopedShare =
    scopedExpiryLabel != null
      ? (gammaShares.find((g) => g.expiry === scopedExpiryLabel)?.share ?? null)
      : null;

  // ANCHOR for the PROFILE — argmax |net| over the FILTERED totals so the white marker
  // tracks the active expiry scope (it lands on the bar the profile is rendering). Null
  // when the scope is empty / all-zero. The matrix + card recompute their own anchor from
  // the data they render (all-expiry strikeTotals) so each marker matches its own view.
  const profileAnchorStrike = useMemo(
    () => anchorStrike(filteredTotals),
    [filteredTotals]
  );

  // Restored after #2146 removed it. The redundant half (which the kicker already states) is gone;
  // the King-node exemption is kept, because nothing else on the panel discloses it.
  const keyLevelsScopeFootnote = useMemo(
    () =>
      keyLevelsFootnoteCompact(
        zeroDteExpiry ? fmtExpiry(zeroDteExpiry) : null,
        scopedExpiryLabel ? fmtExpiry(scopedExpiryLabel) : null
      ),
    [zeroDteExpiry, scopedExpiryLabel]
  );

  // The active block is empty when it has no strike totals (e.g. VEX skipped all IVs).
  const blockEmpty = Object.keys(strikeTotals).length === 0;
  const empty = !isLoading && data != null && (!data.available || strikes.length === 0);

  // Whether the body renders the paired views (Profile+Matrix / Curve+Shift). Mirrors
  // the success-branch gate below so the view TabList on the control row only shows when
  // there's a real block to switch between (not during load / stale / empty states).
  const showViewTabs = !((isLoading && !data) || stale) && !empty && !blockEmpty;
  const showMatrixTabs = showViewTabs;

  // BUG FIX (2026-11-01): pair-d (Greeks Distribution tab) had no branch here and fell through
  // to the final `: "matrix"` default — downloading a PNG while on that tab produced a filename
  // claiming `...-matrix-...png` even though `thermal-desk-capture-root` (what actually gets
  // rasterized) is NOT gated on pairView, so the captured image was really the distribution
  // panel. See thermalCaptureFilename() in capture-desk-png.ts.
  const captureView: ThermalCaptureView = compare
    ? "grid"
    : pairView === "pair-b"
      ? "profile"
      : pairView === "pair-c"
        ? "depth"
        : pairView === "pair-d"
          ? "distribution"
          : "matrix";
  const canCaptureDesk = showViewTabs || (compare && !((isLoading && !data) || stale) && !empty);

  const onDownloadCapture = useCallback(async () => {
    const root = captureRef.current;
    if (!root || captureBusy) return;
    setCaptureBusy(true);
    try {
      await downloadElementPng(
        root,
        thermalCaptureFilename({ ticker, lens, view: captureView }),
      );
    } catch (err) {
      console.error("[GexHeatmap] PNG capture failed:", err);
      window.alert("Could not save PNG — try again after the matrix finishes loading.");
    } finally {
      setCaptureBusy(false);
    }
  }, [captureBusy, captureView, lens, ticker]);

  // Peak magnitude across the active block's cells drives the matrix color scale.
  const peak = useMemo(() => {
    let p = 0;
    for (const row of Object.values(cells)) {
      for (const v of Object.values(row)) {
        const a = Math.abs(v);
        if (a > p) p = a;
      }
    }
    return p;
  }, [cells]);

  // The rail rides the SAME payload block the Depth tab uses, scoped to selected DTE when built.
  const depthRailBlock = useMemo(
    () => resolveDepthForScope(data?.depth, data?.depth_by_scope, selectedExpiries),
    [data?.depth, data?.depth_by_scope, selectedExpiries],
  );
  const depthRailUsesNearTermFallback = useMemo(
    () => depthScopeUsesNearTermFallback(data?.depth_by_scope, selectedExpiries),
    [data?.depth_by_scope, selectedExpiries],
  );
  const depthRail =
    lens === "gex" && !stale && depthRailBlock && depthRailBlock.levels.length > 0 && (data?.spot ?? 0) > 0
      ? depthRailBlock
      : null;

  const totalPeak = useMemo(() => {
    let p = 0;
    for (const v of Object.values(strikeTotals)) {
      const a = Math.abs(v);
      if (a > p) p = a;
    }
    return p;
  }, [strikeTotals]);

  const shiftLeaderCells = useMemo(
    () =>
      pickGexShiftLeaderCells(
        selectedExpiries != null ? filteredTotals : strikeTotals,
        cells,
        matrixExpiries,
        shift,
        { cells, selectedExpiries },
      ),
    [selectedExpiries, filteredTotals, strikeTotals, cells, matrixExpiries, shift],
  );
  const shiftLeaders = useMemo(
    () =>
      pickGexShiftLeaders(
        selectedExpiries != null ? filteredTotals : strikeTotals,
        shift,
        { cells, selectedExpiries },
      ),
    [selectedExpiries, filteredTotals, strikeTotals, cells, shift],
  );

  const matrixLens = lens as GexHeatmapLens;
  const uwCross = data?.cross_validation;
  const uwDiverged =
    lens === "gex" &&
    uwCross?.divergence != null &&
    uwCross.divergence > 5 &&
    !(uwCross.callWallMatch && uwCross.putWallMatch && uwCross.flipMatch);

  // Peak of the FILTERED totals — scales the profile bars under the active expiry scope
  // so a 0DTE-only view doesn't render as a few faint bars against the all-expiry peak.
  const filteredPeak = useMemo(() => {
    let p = 0;
    for (const v of Object.values(filteredTotals)) {
      const a = Math.abs(v);
      if (a > p) p = a;
    }
    return p;
  }, [filteredTotals]);

  // Net total under the active scope — the filtered sum drives the profile/curve footer.
  const filteredTotal = useMemo(() => {
    if (selectedExpiries == null) return total;
    let s = 0;
    for (const v of Object.values(filteredTotals)) s += v;
    return s;
  }, [selectedExpiries, filteredTotals, total]);

  // Human label for the active scope, used in the profile/curve footers.
  const scopeLabel = useMemo(() => {
    if (expiryScope === "all") return "near-term";
    if (expiryScope === "0dte") return zeroDteExpiry ? `${fmtExpiry(zeroDteExpiry)} (0DTE)` : "0DTE";
    if (expiryScope === "near") return "near-term";
    if (expiryScope === "monthly") return "monthly OpEx";
    return fmtExpiry(expiryScope);
  }, [expiryScope, zeroDteExpiry]);

  // The strike row nearest spot — highlighted as the "spot" band.
  const spotStrike = useMemo(() => {
    if (!(spot > 0) || strikes.length === 0) return null;
    return strikes.reduce((best, s) =>
      Math.abs(s - spot) < Math.abs(best - spot) ? s : best
    );
  }, [strikes, spot]);

  const spotStrikeIdx = useMemo(() => {
    if (spotStrike == null) return -1;
    return strikes.indexOf(spotStrike);
  }, [strikes, spotStrike]);

  const matrixRowTotals = selectedExpiries != null ? filteredTotals : strikeTotals;

  // The strike row nearest the active flip — gets the flip marker (matrix view).
  const flipStrike = useMemo(() => {
    if (flip == null || strikes.length === 0) return null;
    return strikes.reduce((best, s) =>
      Math.abs(s - flip) < Math.abs(best - flip) ? s : best
    );
  }, [strikes, flip]);

  // ── ANCHOR for the MATRIX + key-levels King tile ─────────────────────────────
  // When the member scopes to one expiry (or a filtered horizon), King node tracks that
  // same book — matching the profile anchor and the visible matrix columns. Unscoped
  // "All" keeps the server near-term strike_totals aggregate.
  const matrixTotalsForAnchor = selectedExpiries != null ? filteredTotals : strikeTotals;
  const matrixAnchorStrike = useMemo(
    () => anchorStrike(matrixTotalsForAnchor),
    [matrixTotalsForAnchor]
  );
  const matrixAnchorExpiry = useMemo<string | null>(() => {
    if (matrixAnchorStrike == null) return null;
    const row = cells[String(matrixAnchorStrike)];
    if (row == null) return null;
    let bestExp: string | null = null;
    let bestMag = 0;
    // expiries order is the canonical axis — iterate it so a tie picks the earliest expiry.
    for (const e of expiries) {
      const v = row[e];
      if (typeof v !== "number") continue;
      const mag = Math.abs(v);
      if (mag > bestMag) {
        bestMag = mag;
        bestExp = e;
      }
    }
    return bestExp;
  }, [matrixAnchorStrike, cells, expiries]);

  // ── +GEX / −GEX PEAK CELLS across the WHOLE matrix (recolor: gold / bear walls) ──
  // The two DOMINANT WALLS: the single highest POSITIVE cell (the dominant call wall →
  // gold highlight) and the single lowest NEGATIVE cell (the dominant put wall → bright
  // bear #ff5c78 highlight) across every {strike, expiry} cell. These are distinct from
  // the ANCHOR (max |net| node, now white): the anchor is the largest by MAGNITUDE on the
  // row-total, while these are the largest signed CELLS. Each is { strike, expiry }; pure
  // over `cells`/`strikes`/`expiries` (no Math.random/Date) → render-safe (#418). Strikes
  // scanned ASCENDING + expiry axis iterated in order so an exact tie is deterministic
  // (lowest strike, earliest expiry). Null when no positive / no negative cell exists.
  const { posPeakCell, negPeakCell } = useMemo<{
    posPeakCell: { strike: number; expiry: string } | null;
    negPeakCell: { strike: number; expiry: string } | null;
  }>(() => {
    let pos: { strike: number; expiry: string } | null = null;
    let neg: { strike: number; expiry: string } | null = null;
    let posMax = 0; // strictly-positive running max
    let negMin = 0; // strictly-negative running min
    const strikesAsc = [...strikes].sort((a, b) => a - b);
    for (const sNum of strikesAsc) {
      const row = cells[String(sNum)];
      if (row == null) continue;
      for (const e of expiries) {
        const v = row[e];
        if (typeof v !== "number" || v === 0) continue;
        // Strict `>` / `<` keep the FIRST (lowest strike, earliest expiry) on a tie.
        if (v > posMax) {
          posMax = v;
          pos = { strike: sNum, expiry: e };
        } else if (v < negMin) {
          negMin = v;
          neg = { strike: sNum, expiry: e };
        }
      }
    }
    return { posPeakCell: pos, negPeakCell: neg };
  }, [cells, strikes, expiries]);

  // ── PER-DAY anchors across the Matrix columns (Step 4) ───────────────────────
  // For EACH expiry column, the per-day anchor = the strike with argmax|cell net GEX| in
  // that column — a SUBTLE white marker on that cell. This complements the ONE prominent
  // OVERALL anchor (max across all columns, matrixAnchorStrike/Expiry). Map keyed by expiry
  // → owning strike; null-safe (a column with no finite/non-zero cells contributes nothing).
  // Pure over `cells`/`expiries`/`strikes` (no Math.random/Date) → render-safe (#418).
  // Tie-stable: strikes are scanned ASCENDING so an exact |value| tie keeps the lowest strike,
  // matching the anchorStrike() tie-break convention. The Gamma Profile stays ONE anchor (it
  // renders a single aggregated series, not per-expiry columns) — this only affects the matrix.
  const perDayAnchorByExpiry = useMemo<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    // Ascending strike order for deterministic tie-breaks (lowest strike wins a tie).
    const strikesAsc = [...strikes].sort((a, b) => a - b);
    for (const e of expiries) {
      let bestStrike: number | null = null;
      let bestMag = 0;
      for (const sNum of strikesAsc) {
        const v = cells[String(sNum)]?.[e];
        if (typeof v !== "number" || v === 0) continue;
        const mag = Math.abs(v);
        // Strict `>` keeps the first (lowest) strike on a tie.
        if (mag > bestMag) {
          bestMag = mag;
          bestStrike = sNum;
        }
      }
      if (bestStrike != null) out[e] = bestStrike;
    }
    return out;
  }, [cells, expiries, strikes]);

  // ── PER-DAY call-wall / put-wall across the Matrix columns ───────────────────
  // For EACH expiry column, its own highest POSITIVE cell (call wall) and highest
  // NEGATIVE cell (put wall) — distinct from perDayAnchorByExpiry above (that's
  // argmax|net|, i.e. whichever SIDE dominates the column; this tracks BOTH sides
  // independently). When the column's dominant value is positive, its anchor and
  // call-wall are the same strike (trivially — the largest-magnitude value can't
  // be beaten in absolute terms by a same-sign value, so it's also that side's
  // max); the OTHER side's wall, if the column has one, still gets its own
  // separate marker. This mirrors SPX Slayer's per-column columnExtremeWalls
  // (src/components/desk/SpxGexMatrixHeatmap.tsx) exactly, including the
  // ascending-strike / strict `>`/`<` tie-break convention (lowest strike wins).
  // Pure over `cells`/`expiries`/`strikes` (no Math.random/Date) → render-safe (#418).
  const perDayExtremesByExpiry = useMemo<
    Record<string, { callWall: number | null; putWall: number | null }>
  >(() => {
    const out: Record<string, { callWall: number | null; putWall: number | null }> = {};
    const strikesAsc = [...strikes].sort((a, b) => a - b);
    for (const e of expiries) {
      let callWall: number | null = null;
      let putWall: number | null = null;
      let posMax = 0;
      let negMin = 0;
      for (const sNum of strikesAsc) {
        const v = cells[String(sNum)]?.[e];
        if (typeof v !== "number" || v === 0) continue;
        if (v > posMax) {
          posMax = v;
          callWall = sNum;
        } else if (v < negMin) {
          negMin = v;
          putWall = sNum;
        }
      }
      out[e] = { callWall, putWall };
    }
    return out;
  }, [cells, expiries, strikes]);

  // ── Matrix auto-center on the SPOT row (the anchoring) ───────────────────────
  // The matrix lists strikes high→low and mounts fresh each time its tab is opened (the
  // TabPanel unmounts when inactive). Its rows live in a BOUNDED scroll box (matrixScrollRef)
  // that scrolls BOTH ways — sideways for expiry columns, vertically for strikes. A CALLBACK
  // ref on the spot <tr> fires the moment that row attaches (i.e. when the Matrix tab opens),
  // so it naturally re-centers on every tab remount without watching a key. It centers the
  // spot row WITHIN the box only — the page never moves. Double rAF waits for layout to settle
  // (sticky header + colored cells reach final heights) before measuring offsetTop. Guards
  // null/SSR so it never throws when there's no spot row (spot off-band or too few strikes).
  const matrixScrollRef = useRef<HTMLDivElement | null>(null);
  const matrixSpotRowRef = useCallback((node: HTMLTableRowElement | null) => {
    if (node == null) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const box = matrixScrollRef.current;
        if (box == null) return;
        // VERTICAL only — leave scrollLeft alone so the user's column position is kept.
        box.scrollTop = node.offsetTop - box.clientHeight / 2 + node.clientHeight / 2;
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticker]);

  // Profile rows: strikes desc, each carrying its FILTERED net value + role flags + flow
  // overlay. Values + wall flags follow the rank-5 expiry scope so the profile and the
  // cumulative curve (which is fed these same rows) track the selected expiry/expiries.
  const profileRows = useMemo<ProfileRow[]>(() => {
    return strikes.map((strike) => ({
      strike,
      value: filteredTotals[String(strike)] ?? 0,
      isSpot: strike === spotStrike,
      isPosWall: profilePosWall != null && strike === profilePosWall,
      isNegWall: profileNegWall != null && strike === profileNegWall,
      flow: flowByStrike?.[String(strike)] ?? null,
    }));
  }, [strikes, filteredTotals, spotStrike, profilePosWall, profileNegWall, flowByStrike]);

  const matrixChangePct =
    data?.change_pct != null && Number.isFinite(data.change_pct) ? data.change_pct : null;
  const isGex = lens === "gex";
  const vocab = LENS_VOCAB[lens];
  const lensUpper = lens.toUpperCase();
  // Tailwind class for the active lens's positive identity (matches LENS_COLORS.posHex).
  const posColorClass =
    lens === "gex" ? "text-bull" : lens === "vex" ? "text-sky-300" : lens === "dex" ? "text-cyan-400" : "text-gold";
  // Panel accent per lens — constrained to the Panel's supported PanelAccent tokens
  // (no gold strip exists). GEX→bull, VEX→sky, DEX→accent (cyan), CHARM→sky. The lens's
  // true identity is carried by the tiles/bars/legends below; this is only the top strip.
  const panelAccent: "bull" | "sky" | "accent" =
    lens === "gex" ? "bull" : lens === "dex" ? "accent" : "sky";

  // ── Live header tape ─────────────────────────────────────────────────────────
  // Use the fast quote feed for the HEADER price/change; fall back to the matrix
  // snapshot (`data.spot` / `data.change_pct`) until the quote is available. The
  // gamma profile + matrix spot marker stay on the MATRIX `spot` (the gamma was
  // computed at that 20s snapshot) — only this header line goes live.
  const quoteLive = quote?.available && (quote.price ?? 0) > 0;

  // INDEX overlay: for the index roots the pulse SSE carries (SPX, VIX), prefer the
  // SUB-SECOND pushed spot over the ~1.5s quote SWR. Resolved against the SELECTED
  // ticker so a SPY/QQQ/NVDA header never picks up the SPX pulse; non-index tickers
  // fall through to the quote feed untouched. The pulse snapshot only fires when
  // `spx.price > 0` (createPulseEventSource gate), so this is push-fresh by nature.
  const pulseField: "spx" | "vix" | null = (() => {
    const t = ticker.toUpperCase().replace(/^I:/, "");
    if (t === "SPX") return "spx";
    if (t === "VIX") return "vix";
    return null;
  })();
  const pushedSpot =
    pulseField && quoteMatches ? (pulseSnap?.[pulseField]?.price ?? null) : null;
  const pushedLive = pushedSpot != null && pushedSpot > 0;

  const pulseAnchoredChangePct: number | null = (() => {
    if (!pushedLive || !pulseField || !pulseSnap) return null;
    const entry = pulseSnap[pulseField];
    if (pulseField === "spx") {
      const refClose =
        referenceCloseFromSnapshot({ price: quote?.price, change_pct: quote?.change_pct })
        ?? referenceCloseFromSnapshot({ price: spot, change_pct: matrixChangePct });
      return pulseChangePctFromPriorClose(pushedSpot as number, refClose, null);
    }
    return restAnchoredIndexChangePct(entry, quote?.change_pct ?? matrixChangePct ?? null);
  })();

  // STOCK/ETF sub-second overlay: the same ticker-scoped guard as the index pulse
  // above (only trust it for the currently-selected ticker), sitting one tier below
  // the index pulse and one tier above the REST quote SWR.
  const stockPush = quoteMatches ? stockPushQuotes[ticker.toUpperCase()] : undefined;
  const stockPushLive = stockPush != null && stockPush.price > 0;

  const headerSpot = pushedLive
    ? (pushedSpot as number)
    : stockPushLive
      ? stockPush!.price
      : quoteLive
        ? (quote!.price as number)
        : spot;
  const headerChangePct: number | null = pushedLive
    ? (rebaseChangePct(pushedSpot as number, { price: spot, change_pct: matrixChangePct })
      ?? rebaseChangePct(pushedSpot as number, { price: quote?.price, change_pct: quote?.change_pct })
      ?? pulseAnchoredChangePct
      ?? (quoteLive && quote!.change_pct != null && Number.isFinite(quote!.change_pct)
        ? quote!.change_pct
        : matrixChangePct))
    : stockPushLive
      ? (stockPush!.changePct != null && Number.isFinite(stockPush!.changePct)
        ? stockPush!.changePct
        : null)
      : quoteLive
        ? (quote!.change_pct != null && Number.isFinite(quote!.change_pct) ? quote!.change_pct : null)
        : matrixChangePct;
  // NOTE: the old `headerChangeBull` + `quoteFresh` derivations powered the big central
  // spot tape (removed in the UI refactor — spot was shown 4+ times). The compact spot
  // beside the ticker selector derives its own up/down sign, and the panel's Live /
  // Quote-only badge carries the freshness signal, so neither is needed here anymore.

  // ── GEX "vs prior close" tile deltas (HISTORY context) ───────────────────────
  // Built ONLY under the GEX lens (flip/walls/net-GEX are gamma concepts — we never
  // surface stale gamma deltas under a vanna/charm header). Each chip is present only
  // when its prior value + delta both exist (never fabricated). A level rising reads
  // bull, falling reads bear, unchanged reads neutral "held"; net-GEX uses its dollar
  // sign. The shared note carries the prior-close date so the comparison is legible.
  const gexTileDeltas = useMemo(() => {
    if (lens !== "gex" || historyContext == null) return null;
    const h = historyContext;
    const priorDate = h.prior_close?.date ?? null;
    const note = priorDate ? `vs ${priorDate}` : "vs prior close";
    // Level delta → bull when higher, bear when lower, neutral when held.
    const levelDelta = (d: number | null): TileDelta | null =>
      d == null
        ? null
        : { text: fmtPtsDelta(d), tone: d > 0 ? "bull" : d < 0 ? "bear" : "neutral", note };
    const netDelta = (d: number | null): TileDelta | null =>
      d == null
        ? null
        : { text: d === 0 ? "held" : fmtMoneySigned(d), tone: d > 0 ? "bull" : d < 0 ? "bear" : "neutral", note };
    return {
      flip: levelDelta(h.flip_delta_pts),
      callWall: levelDelta(h.call_wall_delta_pts),
      putWall: levelDelta(h.put_wall_delta_pts),
      netGex: netDelta(h.net_gex_delta),
    };
  }, [lens, historyContext]);

  // Net GEX shift scalar — sum of all strike deltas in the intraday GEX shift snapshot.
  // Used as a "shift since last refresh" proxy for DEX/CHARM lenses (they have no own
  // shift data). Absent/unavailable → null → cell omitted (honesty rule, never fabricated).
  const gexShiftNet = useMemo<number | null>(() => {
    const s = data?.shift;
    if (!s?.available || !s.delta_by_strike) return null;
    const vals = Object.values(s.delta_by_strike);
    if (vals.length === 0) return null;
    return vals.reduce((acc, v) => acc + (typeof v === "number" ? v : 0), 0);
  }, [data?.shift]);

  // ── Consolidated key-level cells (Step 2) ────────────────────────────────────
  // The tooltip has to name the expiry the tile ACTUALLY used, which is the scoped one when the
  // member has picked a single expiry — naming `zeroDteExpiry` there would describe a value the
  // tile is not showing.
  const keyLevelsScopeKicker = useMemo(
    () => {
      const base = keyLevelsKicker(
        lensUpper,
        stale ? null : data?.near_term_expiries,
        scopedExpiryLabel
          ? { expiryLabel: fmtExpiry(scopedExpiryLabel), nearSpotGammaShare: scopedShare }
          : null
      );
      // Compare grid shows per-column 0DTE matrices; the key-levels row stays scoped to the
      // toolbar ticker so members know which name the flip/walls/net row describes.
      return compare ? `${ticker} · ${base}` : base;
    },
    [compare, ticker, lensUpper, stale, data?.near_term_expiries, scopedExpiryLabel, scopedShare]
  );
  // Intelligence strip — one readable regime line + grounded interpretation (replaces tile grid).
  const regimeStripModel = useMemo(
    () =>
      buildThermalRegimeStrip({
        lens,
        kicker: keyLevelsScopeKicker,
        footnote: keyLevelsScopeFootnote,
        spot,
        flip: keyFlip,
        flipReason:
          lens === "gex" && keyFlip == null ? (data?.gex?.flip_reason ?? null) : null,
        callWall: keyPosWall,
        putWall: keyNegWall,
        maxPain: keyMaxPain,
        netTotal: keyTotal,
        magnetStrike: matrixAnchorStrike,
        gammaPosture:
          lens === "gex" && spot > 0 && keyFlip != null
            ? spot >= keyFlip
              ? "long"
              : "short"
            : data?.gex?.regime?.posture ?? null,
        vannaPosture: data?.vex?.regime?.posture ?? null,
        dexPosture,
        charmPosture,
        netDelta: lens === "gex" ? (gexTileDeltas?.netGex?.text ?? null) : null,
        netDeltaTone: lens === "gex" ? (gexTileDeltas?.netGex?.tone ?? null) : null,
        // vs-prior-close deltas for the flip/wall levels (see `gexTileDeltas` above) — computed
        // alongside netGex's but previously never threaded through to the strip, so the chips
        // for Flip/Call Wall/Put Wall never rendered even though the server had the data.
        flipDelta: lens === "gex" ? (gexTileDeltas?.flip?.text ?? null) : null,
        flipDeltaTone: lens === "gex" ? (gexTileDeltas?.flip?.tone ?? null) : null,
        callWallDelta: lens === "gex" ? (gexTileDeltas?.callWall?.text ?? null) : null,
        callWallDeltaTone: lens === "gex" ? (gexTileDeltas?.callWall?.tone ?? null) : null,
        putWallDelta: lens === "gex" ? (gexTileDeltas?.putWall?.text ?? null) : null,
        putWallDeltaTone: lens === "gex" ? (gexTileDeltas?.putWall?.tone ?? null) : null,
        serverRead:
          lens === "gex"
            ? (data?.gex?.regime?.read ?? null)
            : lens === "vex"
              ? (data?.vex?.regime?.read ?? null)
              : lens === "dex"
                ? (data?.dex?.regime?.read ?? null)
                : (data?.charm?.regime?.read ?? null),
        gexShiftNet: lens === "dex" || lens === "charm" ? gexShiftNet : null,
        horizonLine:
          lens === "gex" && !scopedExpiryLabel
            ? horizonWallsSummary(data?.gex?.walls_by_horizon)
            : null,
      }),
    [
      lens,
      keyLevelsScopeKicker,
      keyLevelsScopeFootnote,
      spot,
      keyFlip,
      keyPosWall,
      keyNegWall,
      keyMaxPain,
      keyTotal,
      matrixAnchorStrike,
      data?.gex?.regime,
      data?.gex?.flip_reason,
      data?.vex?.regime,
      data?.dex?.regime,
      data?.charm?.regime,
      dexPosture,
      charmPosture,
      gexTileDeltas?.netGex,
      gexTileDeltas?.flip,
      gexTileDeltas?.callWall,
      gexTileDeltas?.putWall,
      gexShiftNet,
    ]
  );

  const headerSpotBadge = useMemo(
    () =>
      spotSourceBadge({
        spotSource: data?.spot_source,
        marketOpen: marketOpenNow,
      }),
    [data?.spot_source, marketOpenNow],
  );

  const scrollMatrixToStrike = useCallback((strike: number) => {
    if (!Number.isFinite(strike)) return;
    setHighlightStrike(strike);
    setPairView("pair-a");
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const box = matrixScrollRef.current;
        const row = box?.querySelector(`tr[data-thermal-strike="${strike}"]`);
        if (row instanceof HTMLElement) {
          row.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      });
    });
  }, []);

  const scrollMatrixToLevel = useCallback(
    (key: string) => {
      const seg = regimeStripModel.segments.find((s) => s.key === key);
      const strike = seg?.strike;
      if (strike == null || !Number.isFinite(strike)) return;
      scrollMatrixToStrike(strike);
    },
    [regimeStripModel.segments, scrollMatrixToStrike],
  );

  useEffect(() => {
    const pending = pendingStrikeScrollRef.current;
    if (pending == null || stale || !hasStrikes) return;
    scrollMatrixToStrike(pending);
    pendingStrikeScrollRef.current = null;
  }, [stale, hasStrikes, scrollMatrixToStrike]);

  const recallSavedDesk = useCallback((desk: ThermalSavedDesk) => {
    setTicker(desk.ticker);
    setLens(desk.lens as Lens);
    setCompare(desk.compare);
    if (desk.compareSet) setCompareSet(desk.compareSet);
    setExpiryScope(desk.expiryScope);
    setPairView(desk.pairView);
    // Saved desks don't store strike — clear any deep-link scroll from the prior view.
    setHighlightStrike(null);
    pendingStrikeScrollRef.current = null;
  }, []);

  // ── View panels (Step 3) ─────────────────────────────────────────────────────
  // Tab A "Matrix" (default): the Strike × Expiry Matrix at full content width.
  // Tab B "Profile + Curve + Shift": 3 equal-width columns, all centered on spot,
  // with a shared ExpiryScopeBar + overlay toggles above. Flow rail only shows on the
  // Matrix tab — the 3-panel view is self-contained.

  // Shared controls rendered once ABOVE all 3 profile panels (expiry scope + overlay toggles).
  const sharedProfileControls = (
    <div className="mb-4 space-y-2">
      <ExpiryScopeBar
        expiries={expiries}
        zeroDteExpiry={zeroDteExpiry}
        monthlyExpiries={monthlyExpiries}
        scope={expiryScope}
        onScope={setExpiryScope}
      />
      <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[9px] uppercase tracking-[0.2em] text-sky-300/60">
            Overlays
          </span>
          {hasFlowOverlay ? (
            <button
              type="button"
              onClick={() => setShowFlow((v) => !v)}
              aria-pressed={showFlow}
              className={clsx(
                "rounded-md px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider outline-none transition-colors",
                "focus-visible:ring-2 focus-visible:ring-sky-400",
                showFlow
                  ? "bg-bull/15 text-bull outline outline-1 outline-bull/50"
                  : "text-sky-300/70 hover:text-white"
              )}
            >
              HELIX Flow
            </button>
          ) : (
            <span
              className="rounded-md border border-white/10 px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-sky-300/60"
              title={
                overlaysOfferedForTicker
                  ? "No HELIX flow prints in the current window for this ticker"
                  : `Flow overlays are not offered for ${ticker} — the dealer-gamma matrix below is complete and unaffected`
              }
            >
              {overlaysOfferedForTicker ? "HELIX Flow · unavailable" : "HELIX Flow · not offered"}
            </span>
          )}
          {hasDarkPoolOverlay ? (
            <button
              type="button"
              data-overlay-darkpool="toggle"
              onClick={() => setShowDarkPool((v) => !v)}
              aria-pressed={showDarkPool}
              className={clsx(
                "rounded-md px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider outline-none transition-colors",
                "focus-visible:ring-2 focus-visible:ring-sky-400",
                showDarkPool
                  ? "bg-sky-400/15 text-sky-300 outline outline-1 outline-sky-400/50"
                  : "text-sky-300/70 hover:text-white"
              )}
            >
              Dark Pool
            </button>
          ) : (
            <span
              data-overlay-darkpool="unavailable"
              className="rounded-md border border-white/10 px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-sky-300/60"
              title={
                overlaysOfferedForTicker
                  ? "No dark-pool levels in the current overlay window for this ticker"
                  : `Dark-pool overlays are not offered for ${ticker} — the dealer-gamma matrix below is complete and unaffected`
              }
            >
              {overlaysOfferedForTicker ? "Dark pool · unavailable" : "Dark pool · not offered"}
            </span>
          )}
          {fmtAsofSeconds(data?.overlays_at ?? undefined) && (
            <span className="font-mono text-[9px] tabular-nums normal-case text-sky-300/60">
              as of {fmtAsofSeconds(data?.overlays_at ?? undefined)} ET
            </span>
          )}
        </div>
    </div>
  );

  const profilePanel = (
    <div className="min-w-0">
      <PanelLabel>{`${vocab.noun} Intensity`}</PanelLabel>
      <ExposureProfile
        rows={profileRows}
        peak={filteredPeak}
        spot={spot}
        flip={profileFlip}
        anchorStrike={profileAnchorStrike}
        lens={lens}
        ticker={ticker}
        showFlow={showFlow && hasFlowOverlay}
        flowPeak={flowPeak}
        darkPoolLevels={darkPoolLevels}
        showDarkPool={showDarkPool && hasDarkPoolOverlay}
        shift={shift}
        metricCells={cells}
        selectedExpiries={selectedExpiries}
      />
      <p className="mt-2 text-[9px] font-mono uppercase tracking-widest text-sky-300/85">
        {`${vocab.pos} / ${vocab.neg} · `}
        {scopeLabel}{" "}
        <span className={clsx(filteredTotal >= 0 ? posColorClass : "text-bear-text")}>
          {fmtMoney(filteredTotal)}
        </span>
      </p>
    </div>
  );

  const curvePanel = (
    <div className="min-w-0">
      <PanelLabel>Cumulative Curve</PanelLabel>
      <CumulativeCurve rows={profileRows} spot={spot} flip={profileFlip} lens={lens} />
      <p className="mt-2 text-[9px] font-mono uppercase tracking-widest text-sky-300/85">
        {`Zero-crossing = ${vocab.pivot} · `}
        {scopeLabel}{" "}
        <span className={clsx(filteredTotal >= 0 ? posColorClass : "text-bear-text")}>
          {fmtMoney(filteredTotal)}
        </span>
      </p>
    </div>
  );

  // Shift: intraday migration. GEX reads data.shift, VEX reads data.vex_shift (same
  // GexShift shape). The engine ships NO shift for DEX/CHARM → the panel degrades to a
  // "building history" empty state for those lenses (hasShiftForLens false) — never
  // fabricated. Curve+Shift stays a real pair under every lens; Shift self-explains.
  const shiftBasisNote = shiftBasisFootnote({ ticker, lens });
  const shiftPanel = (
    <div className="min-w-0">
      <PanelLabel>Intraday Shift</PanelLabel>
      {hasShiftForLens && shift && shift.available ? (
        <>
          <ShiftView shift={shift} strikes={strikes} spotStrike={spotStrike} lens={lens} />
          <p className="mt-2 text-[9px] font-mono uppercase tracking-widest text-sky-300/85">
            {`Δ ${vocab.unit} · built / melted`}
          </p>
          {shiftBasisNote ? (
            <p
              className="mt-1.5 font-mono text-[9px] leading-snug text-sky-300/75"
              data-shift-basis-footnote
            >
              {shiftBasisNote}
            </p>
          ) : null}
        </>
      ) : (
        <EmptyState
          icon="◷"
          title="Building positioning history"
          description={shiftPanelEmptyDescription({
            hasShiftForLens,
            marketOpen: marketOpenNow,
            noun: vocab.noun,
          })}
        />
      )}
    </div>
  );

  const thermalMatrixStrikeColW = "3.25rem";
  const thermalMatrixFlowColW = "14rem";
  const thermalMatrixExpiryColW =
    matrixExpiries.length > 0
      ? `calc((100% - ${thermalMatrixStrikeColW} - ${depthRail ? thermalMatrixFlowColW : "0rem"}) / ${matrixExpiries.length})`
      : undefined;

  const matrixPanel = (
    <div className="min-w-0 w-full">
      {uwDiverged && (
        <p className="mb-2 font-mono text-[9px] leading-snug text-amber-300/90">
          Our two data sources disagree by {uwCross?.divergence?.toFixed(0)}pt on where the walls
          sit — treat these levels as provisional until they agree.
        </p>
      )}
      {data?.chain_truncated && (
        <p className="mb-2 font-mono text-[9px] leading-snug text-amber-300/90">
          Option chain capped before full pagination — walls and open interest may understate true
          positioning.
        </p>
      )}
      <ExpiryScopeBar
        expiries={expiries}
        zeroDteExpiry={zeroDteExpiry}
        monthlyExpiries={monthlyExpiries}
        scope={expiryScope}
        onScope={setExpiryScope}
      />
      <GexShiftLeadersStrip
        leaders={shiftLeaders}
        scopeLabel={`${data?.underlying ?? ticker} · ${lens.toUpperCase()}`}
        compact
        className="mb-2 w-full"
      />
      <div className="relative">
        {/* Bounded scroll box: scrolls horizontally for expiry columns AND
            vertically for strikes (the spot row is centered inside this box via
            matrixScrollRef — the page never moves). overscroll-contain stops the
            scroll chaining back to the page at the band edges; the sticky header
            row + sticky Strike column stay visible while the rows scroll. Taller now that
            Recent Ranges was removed — matrix is the primary surface on this tab. */}
        <div
          ref={matrixScrollRef}
          data-thermal-capture-expand
          className="spx-gex-matrix-scroll thermal-matrix-scroll gex-matrix-scroll w-full max-h-[clamp(480px,74vh,880px)] min-h-[clamp(360px,58vh,640px)] overflow-auto overscroll-contain"
          role="region"
          tabIndex={0}
          aria-label={`${data?.underlying ?? ticker} dealer ${vocab.noun.toLowerCase()} exposure matrix, strikes by expiration`}
        >
          <table
            className="spx-gex-matrix-table thermal-matrix-table border-collapse font-mono text-[13px] tabular-nums"
            style={
              {
                ["--thermal-expiry-cols" as string]: String(matrixExpiries.length),
                ["--thermal-matrix-flow-w" as string]: depthRail ? "14rem" : "0rem",
              } as CSSProperties
            }
            role="grid"
            aria-label={`${data?.underlying ?? ticker} dealer ${vocab.noun.toLowerCase()} matrix by strike and expiry`}
          >
            <colgroup>
              <col className="thermal-matrix-col-strike" style={{ width: thermalMatrixStrikeColW }} />
              {matrixExpiries.map((e) => (
                <col
                  key={e}
                  className="thermal-matrix-col-expiry"
                  style={{ width: thermalMatrixExpiryColW }}
                />
              ))}
              {depthRail ? (
                <col className="thermal-matrix-col-flow" style={{ width: thermalMatrixFlowColW }} />
              ) : null}
            </colgroup>
            <thead className="sticky top-0 z-20 bg-[#08080e]">
              <tr className="thermal-matrix-head-row border-b border-white/10">
                <th className="thermal-matrix-head thermal-matrix-head-strike sticky left-0 z-30 bg-[#08080e]">
                  <span className="block">Strike</span>
                  <span
                    className="thermal-matrix-head-sub"
                    title={
                      selectedExpiries != null
                        ? "Intraday gamma build/melt % for the selected expiry scope — same formula as SPX Slayer DR%"
                        : "Intraday gamma build/melt % — same calculation as SPX Slayer DR%"
                    }
                  >
                    DR%
                  </span>
                </th>
                {matrixExpiries.map((e) => {
                  const isMonthly = isMonthlyExpiry(e);
                  return (
                    <th
                      key={e}
                      title={isMonthly ? `${fmtHeatmapExpiry(e)} — monthly OpEx` : fmtHeatmapExpiry(e)}
                      className={clsx(
                        "thermal-matrix-head thermal-matrix-head-expiry spx-gex-matrix-expiry-col",
                        isMonthly && "text-gold"
                      )}
                    >
                      {fmtHeatmapExpiry(e)}
                      {isMonthly && <span aria-hidden className="ml-0.5 text-[9px] font-bold text-gold/80">M</span>}
                    </th>
                  );
                })}
                {depthRail && (
                  <th
                    className="thermal-matrix-head thermal-matrix-head-flow"
                    title={netFlowHeaderTooltip({
                      scopeLabel: selectedExpiries != null ? scopeLabel : null,
                      usesNearTermFallback: depthRailUsesNearTermFallback,
                    })}
                  >
                    Net flow
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {strikes.map((strike, strikeIdx) => {
                const row = cells[String(strike)] ?? {};
                const isSpot = strike === spotStrike;
                const isAnchor = matrixAnchorStrike != null && strike === matrixAnchorStrike;
                const rowTotal =
                  selectedExpiries != null
                    ? (filteredTotals[String(strike)] ?? 0)
                    : (strikeTotals[String(strike)] ?? 0);
                const shiftDelta = matrixShiftDeltaForStrikeScoped({
                  shift,
                  cells,
                  selectedExpiries,
                  strike,
                });
                const shiftPctLabel =
                  !isSpot && shouldShowMatrixDriftPct(strikeIdx, spotStrikeIdx)
                    ? fmtShiftPercentForStrike(rowTotal, shiftDelta)
                    : null;
                // BUG FIX (round 572, 2026-11-14): this call site's tone used to be decided off
                // the RAW, un-rounded `shiftDelta` (`shiftDelta >= 0` → text-bull, else
                // text-bear, no neutral branch) while `shiftPctLabel` just above already rounds
                // first via `fmtShiftPercentForStrike` — so a strike whose shift rounds to a
                // displayed "0%" (including an exactly-unchanged $0 delta on a quiet strike)
                // still painted bull/bear because `0 >= 0` is true. This is the identical bug
                // class this same file's ExposureProfile strip (`shiftTone` above, round 553)
                // was fixed for earlier today — this sibling matrix-cell badge was missed.
                // Deciding tone from the SAME rounded percent the label uses (`shiftToneFromPct`)
                // closes it here too, and the flat state simply omits the bull/bear class,
                // leaving the badge's existing neutral `.thermal-matrix-strike-pct` color.
                const shiftTone = shiftToneFromPct(shiftPercentForStrike(rowTotal, shiftDelta));
                const driftTitle = shift?.available
                  ? selectedExpiries != null
                    ? "Intraday gamma build/melt for selected expiries vs prior snapshot"
                    : "Intraday gamma build/melt vs prior snapshot"
                  : shiftDelta != null
                    ? "Session build/melt at close (market closed)"
                    : undefined;
                const isCallWallRow = lens === "gex" && posWall != null && strike === posWall;
                const isPutWallRow = lens === "gex" && negWall != null && strike === negWall;

                return (
                  <tr
                    key={strike}
                    ref={isSpot ? matrixSpotRowRef : undefined}
                    data-thermal-strike={strike}
                    className={clsx(
                      "border-b border-white/[0.04]",
                      isSpot && "spx-gex-matrix-spot-row",
                      isAnchor && lens === "gex" && "spx-odte-matrix-row--anchor",
                      isCallWallRow && "spx-odte-matrix-row--max-pos",
                      isPutWallRow && "spx-odte-matrix-row--max-neg"
                    )}
                  >
                    <td
                      className={clsx(
                        "thermal-matrix-strike-cell sticky left-0 z-10 bg-[#08080e] py-1.5 text-left font-bold",
                        isSpot && "text-cyan-300"
                      )}
                    >
                      <span className="thermal-matrix-strike-stack">
                        <span>{fmtHeatmapStrike(strike)}</span>
                        {shiftPctLabel && shiftPctLabel !== "—" ? (
                          <span
                            title={driftTitle}
                            className={clsx(
                              "thermal-matrix-strike-pct",
                              !shift?.available && shiftDelta != null && "opacity-75",
                              shiftTone === "pos" ? "text-bull" : shiftTone === "neg" ? "text-bear" : undefined
                            )}
                          >
                            {shiftPctLabel}
                          </span>
                        ) : null}
                      </span>
                      {isSpot && spot > 0 && Math.abs(strike - spot) >= 0.5 && (
                        <span className="block text-[8px] font-normal text-cyan-400/80">
                          ← {fmtHeatmapStrike(spot)}
                        </span>
                      )}
                    </td>
                    {matrixExpiries.map((e) => {
                      const v = row[e];
                      const has = typeof v === "number" && Number.isFinite(v);
                      const val = has ? v : 0;
                      const isPosPeakCell =
                        posPeakCell != null && posPeakCell.strike === strike && posPeakCell.expiry === e;
                      const isNegPeakCell =
                        negPeakCell != null && negPeakCell.strike === strike && negPeakCell.expiry === e;
                      const isDayKing =
                        perDayAnchorByExpiry[e] === strike && has && v !== 0;
                      const dayExtremes = perDayExtremesByExpiry[e];
                      const hl = matrixTopHighlights[e];
                      const posRank = hl?.topPositive[strike];
                      const negRank = hl?.topNegative[strike];
                      const isHighlighted = isHeatmapTopHighlightRank(posRank, negRank);
                      const isDayCallWallCell = posRank === 1;
                      const isDayPutWallCell = negRank === 1;
                      const shiftLeader = shiftLeaderCells.get(gexMatrixShiftCellKey(strike, e));
                      const extremeTitle = isDayCallWallCell
                        ? `Highest positive ${vocab.noun.toLowerCase()} for ${fmtHeatmapExpiry(e)}`
                        : isDayPutWallCell
                          ? `Highest negative ${vocab.noun.toLowerCase()} for ${fmtHeatmapExpiry(e)}`
                          : undefined;
                      const rank1Pos =
                        dayExtremes?.callWall != null
                          ? (cells[String(dayExtremes.callWall)]?.[e] ?? 0)
                          : 0;
                      const rank1Neg =
                        dayExtremes?.putWall != null
                          ? (cells[String(dayExtremes.putWall)]?.[e] ?? 0)
                          : 0;

                      return (
                        <td
                          key={e}
                          className={clsx(
                            "thermal-matrix-expiry-cell whitespace-nowrap py-1.5 text-center font-bold",
                            shiftLeader && "gex-matrix-cell-with-badge",
                            has &&
                              val > 0 &&
                              isHighlighted &&
                              !isDayCallWallCell &&
                              (lens === "gex" ? "text-emerald-300" : posColorClass),
                            has &&
                              val < 0 &&
                              isHighlighted &&
                              !isDayPutWallCell &&
                              (lens === "gex" ? "text-rose-300" : "text-bear-text"),
                            has && !isHighlighted && "text-sky-300/80",
                            !has && "text-sky-300/25"
                          )}
                          style={{
                            ...(has && val !== 0
                              ? resolveHeatmapTopHighlightCellStyle(
                                  val,
                                  posRank,
                                  negRank,
                                  matrixLens,
                                  rank1Pos,
                                  rank1Neg,
                                  peak,
                                )
                              : {}),
                          }}
                          title={isDayKing ? `King node for ${fmtHeatmapExpiry(e)}` : extremeTitle}
                        >
                          {shiftLeader ? (
                            <GexMatrixShiftBadge leader={shiftLeader} sinceMs={shift?.since_ms} />
                          ) : null}
                          <span
                            className={clsx(
                              (isDayCallWallCell || isDayPutWallCell) && "spx-gex-matrix-extreme-pop"
                            )}
                          >
                            {/* `showZero: has` — NOT `true`. A cell with no listed contract was coerced to 0 above and
                                then printed "$0.0K", asserting a MEASURED zero where there is simply no contract.
                                On a market-structure matrix those are different facts: "dealers hold no gamma
                                here" vs "this strike/expiry does not trade". The dim class below already says
                                absent; the text was contradicting it. A real 0 still prints "$0.0K". */}
                            {fmtHeatmapMoneySigned(val, { showZero: has })}
                          </span>
                          {isDayKing && (
                            <span
                              aria-hidden
                              className="ml-0.5 text-[13px] leading-none text-amber-400 [text-shadow:0_0_6px_rgba(251,191,36,0.9)]"
                            >
                              ★
                            </span>
                          )}
                        </td>
                      );
                    })}
                    {depthRail && (
                      <td className="thermal-matrix-flow-cell whitespace-nowrap py-1.5">
                        {(() => {
                          const band = depthBandForPrice(depthRail.levels, data?.spot ?? 0, strike);
                          if (!band || band.direction === "flat") {
                            return (
                              <span className="thermal-matrix-flow-rail-wrap">
                                <span className="thermal-matrix-flow-rail is-empty" aria-hidden />
                                <span className="thermal-matrix-flow-amt is-flat" aria-hidden>
                                  ·
                                </span>
                              </span>
                            );
                          }
                          const pct = Math.max(
                            4,
                            Math.round((Math.abs(band.notional) / depthRail.max_abs_notional) * 100)
                          );
                          const buy = band.direction === "buy";
                          return (
                            <span
                              className="thermal-matrix-flow-rail-wrap"
                              title={`If ${data?.underlying ?? ticker} reaches ${fmtStrike(strike)}, dealers must ${buy ? "BUY" : "SELL"} about ${fmtMoney(Math.abs(band.notional))} of stock to stay hedged.`}
                            >
                              <span className="thermal-matrix-flow-rail">
                                <span aria-hidden className="thermal-matrix-flow-rail-axis" />
                                <span
                                  aria-hidden
                                  className={clsx(
                                    "thermal-matrix-flow-rail-bar",
                                    buy ? "is-buy" : "is-sell"
                                  )}
                                  style={{ width: `${pct / 2}%` }}
                                />
                              </span>
                              <span
                                className={clsx(
                                  "thermal-matrix-flow-amt",
                                  buy ? "is-buy" : "is-sell"
                                )}
                              >
                                {fmtMoney(Math.abs(band.notional))}
                              </span>
                            </span>
                          );
                        })()}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* right-edge scroll fade — hints there's more matrix to the right */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[#040407] to-transparent"
        />
      </div>

      {/* Colour key. The Profile, Curve and Shift views each carry their own legend; the matrix —
          the hero of this panel — shipped without one, so its five colour encodings were left to
          be inferred. Lens-aware, because the positive-side colour changes with the metric. */}
      <MatrixLegend lens={matrixLens} vocab={vocab} />
    </div>
  );

  return (
    <Panel accent={panelAccent} className={clsx("overflow-visible gex-heatmap-panel", nativeShell && "gex-heatmap-panel-native")}>
      {/* ── ONE compact control row (UI refactor) ──────────────────────────────
          [🔍 ticker + spot]  [ Profile+Matrix | Curve+Shift ]  …spacer…  [compare · GEX VEX DEX CHARM]
          Wraps gracefully on narrow widths (flex-wrap). */}
      <div className="thermal-desk-control-row relative z-[40] mb-3 flex flex-wrap items-center overflow-visible gex-heatmap-control-row">
        {/* Compact searchable ticker + the ONE kept clean spot reference. */}
        <TickerSwitcher
          ticker={ticker}
          onPick={(t) => {
            // Searching a ticker means "show me THIS name" — exit triple-desk mode
            // (hardcoded to SPY/SPX/QQQ) so the search always lands on that ticker's
            // own matrix instead of being silently ignored underneath the compare grid.
            setTicker(t);
            setCompare(false);
            // Drop ?strike= — it belongs to the prior symbol, not the new search target.
            setHighlightStrike(null);
            pendingStrikeScrollRef.current = null;
          }}
          spot={headerSpot}
          changePct={headerChangePct}
          spotSourceBadge={headerSpotBadge}
          showSpot={(live || quoteOnly) && headerSpot > 0}
          nativeShell={nativeShell}
        />

        {/* View tabs — Matrix | Profile + Curve + Shift. Controlled mirror of the body
            TabPanels (both driven by `pairView`). Only meaningful with a real block. */}
        {showMatrixTabs && (
          <Tabs value={pairView} onValueChange={(v) => setPairView(v as "pair-a" | "pair-b" | "pair-c" | "pair-d")}>
            <TabList
              aria-label={`${lensUpper} views`}
              className="thermal-desk-view-tabs max-w-full overflow-x-auto"
            >
              <Tab value="pair-a">Matrix</Tab>
              <Tab value="pair-b">
                <span className="sm:hidden">Profile</span>
                <span className="hidden sm:inline">{`${vocab.noun} Profile + Curve + Shift`}</span>
              </Tab>
              {/* Depth is GEX-only: the ladder is built from dealer GAMMA, so it has no meaning
                  under the vanna/delta/charm lenses and is hidden rather than shown empty. */}
              {lens === "gex" && (
                <Tab value="pair-c">
                  <span className="sm:hidden">Depth</span>
                  <span className="hidden sm:inline">Forced Flow (Depth)</span>
                </Tab>
              )}
              {/* Greeks Distribution is available for all lenses */}
              <Tab value="pair-d">
                <span className="sm:hidden">Distribution</span>
                <span className="hidden sm:inline">Greeks Distribution</span>
              </Tab>
            </TabList>
          </Tabs>
        )}

        {/* Spacer pushes the freshness dot + lens toggles to the far right of the row. */}
        <span className="ml-auto" aria-hidden />

        <span className="flex flex-wrap items-center gap-2">
          {!compare && showViewTabs && data?.asof ? (
            <span className="thermal-desk-freshness hidden sm:inline-flex">
              <MatrixFreshness asof={data.asof} />
            </span>
          ) : null}
          {/* Reserved slot for the fast-move badge — before this, the badge
              appearing/disappearing shifted the freshness chip + lens rail
              left/right by ~140px on every fast-move refresh, causing a visible
              layout jog. `min-w-[9rem]` holds the space; `visibility: hidden`
              when off keeps the a11y tree clean without taking layout back. */}
          <span className="inline-flex items-center min-w-[9rem]" aria-hidden={!fastFlash}>
            <span
              role="status"
              className={clsx(
                "inline-flex items-center gap-1 rounded-md bg-cyan-400/15 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-cyan-400 outline outline-1 outline-cyan-400/40 motion-safe:animate-pulse",
                !fastFlash && "invisible",
              )}
              title="Fast move detected — gamma profile refreshed immediately"
            >
              <span aria-hidden>⚡</span> fast-move refresh
            </span>
          </span>
          <div
            className={clsx(
              "thermal-grid-toolbar",
              compare && "thermal-grid-toolbar--on",
              nativeShell && "thermal-grid-toolbar--native",
            )}
          >
            <ThermalSavedDesksMenu
              snapshot={{
                ticker,
                lens: lens as ThermalLens,
                compare,
                compareSet: compare ? compareSet : null,
                expiryScope,
                pairView,
              }}
              onRecall={recallSavedDesk}
            />
            <button
              type="button"
              aria-pressed={compare}
              onClick={() => {
                setCompare((v) => {
                  const next = !v;
                  if (next) {
                    const presetId = compareSet ?? resolveComparePresetIdForTicker(ticker);
                    setCompareSet(presetId);
                    prefetchGexHeatmapTickers(
                      orderComparePresetTickers(thermalComparePreset(presetId), ticker),
                    );
                    setPairView("pair-a");
                  }
                  return next;
                });
              }}
              className={clsx(
                "thermal-grid-toolbar-toggle",
                compare && "is-on",
              )}
              title="Toggle sector compare grid (nearest expiry per name)"
            >
              Grid
            </button>
            {compare ? (
              <ThermalGridSectorPicker
                value={compareSet}
                onChange={(id) => {
                  setCompareSet(id);
                  prefetchGexHeatmapTickers(
                    orderComparePresetTickers(thermalComparePreset(id), ticker),
                  );
                }}
                onPresetHover={(id) => {
                  prefetchGexHeatmapTickers(
                    orderComparePresetTickers(thermalComparePreset(id), ticker),
                  );
                }}
                compact
                nativeShell={nativeShell}
              />
            ) : null}
            {compare ? (
              <button
                type="button"
                className={clsx(
                  "thermal-grid-refresh-btn spx-matrix-refresh-btn",
                  compareDeskRefreshing && "spx-matrix-refresh-btn--spinning",
                )}
                onClick={() => {
                  setCompareDeskRefreshing(true);
                  void compareDeskRef.current?.refreshAndRecenter().finally(() => {
                    setCompareDeskRefreshing(false);
                  });
                }}
                title="Refresh all compare grids and recenter on spot"
                aria-label="Refresh compare grids"
              >
                ↻
              </button>
            ) : null}
            {canCaptureDesk ? (
              <button
                type="button"
                className={clsx(
                  "thermal-grid-refresh-btn thermal-capture-png-btn",
                  captureBusy && "spx-matrix-refresh-btn--spinning",
                )}
                onClick={() => void onDownloadCapture()}
                disabled={captureBusy}
                title="Download a PNG snapshot of the current view to your device"
                aria-label="Download PNG snapshot"
              >
                PNG
              </button>
            ) : null}
          </div>
          <Badge tone={quoteBadge.tone} dot={quoteBadge.dot} title={quoteBadge.title}>
            {quoteBadge.label}
          </Badge>
        </span>

        {/* Lens switcher — FOUR lenses on the shared Tabs primitive (controlled by `lens`)
            for consistent ARIA wiring + keyboard nav (Arrow/Home/End, roving tabindex).
            `unstyled` keeps each lens's distinct on-brand color identity. DEX/CHARM tabs
            appear only when their block ships in THIS payload (older caches omit them →
            hide the tab rather than render an empty lens). Moved here (far right of the
            control row) from the old header top-right. */}
        <Tabs value={lens} onValueChange={(v) => setLens(v as Lens)}>
          <TabList aria-label="Exposure lens" unstyled className="thermal-desk-lens-rail">
            {(["gex", "vex", ...(hasDex ? (["dex"] as const) : []), ...(hasCharm ? (["charm"] as const) : [])] as Lens[]).map((l) => {
              const active = l === lens;
              return (
                <Tab
                  key={l}
                  value={l}
                  unstyled
                  data-lens={l}
                  className={clsx("thermal-desk-lens-tab", active && "is-active")}
                >
                  {l}
                </Tab>
              );
            })}
          </TabList>
        </Tabs>
      </div>

      <div ref={captureRef} className="thermal-desk-capture-root">
      {/* Key levels sit tight under the control row — matrix is the hero below. */}
      {showViewTabs && (
        <ThermalRegimeStrip
          model={regimeStripModel}
          className="mb-2 gex-key-levels thermal-regime-strip"
          onLevelClick={scrollMatrixToLevel}
          trailing={
            !nativeShell ? (
              <FlowSummaryStrip flowByStrike={flowByStrike} overlaysLoaded={data != null} />
            ) : undefined
          }
        />
      )}

      {showViewTabs ? (
        <ThermalSessionTimeline
          className="mb-3"
          events={events}
          onLevelClick={scrollMatrixToStrike}
        />
      ) : null}

      {/* Night Hawk active-play badge — renders only when a NH edition from the last 24h
          has a play for this ticker. Compact inline badge with a tooltip showing the play
          summary and grade. Never fabricated: driven by the server's nighthawk_context field. */}
      {data?.nighthawk_context && !stale && (
        <div
          className="mb-4 flex items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-400/[0.07] px-4 py-2.5"
          title={[
            data.nighthawk_context.summary,
            data.nighthawk_context.grade ? `Grade: ${data.nighthawk_context.grade}` : null,
          ].filter(Boolean).join(" · ")}
          style={{ boxShadow: "inset 0 0 14px rgba(34,211,238,0.06)" }}
        >
          <span className="text-cyan-400 text-sm" aria-hidden>🦅</span>
          <span className="font-mono text-[11px] font-bold text-cyan-400 uppercase tracking-widest">
            NH Play Active
          </span>
          <span className="mx-1.5 text-sky-300/35 text-xs">·</span>
          <span className="font-mono text-[11px] text-sky-300 uppercase tracking-wide">
            {String(data.nighthawk_context.play_direction || "").toUpperCase()}
          </span>
          {data.nighthawk_context.grade && (
            <>
              <span className="mx-1.5 text-sky-300/35 text-xs">·</span>
              <span className="font-mono text-[11px] text-cyan-400 font-bold">
                Grade {data.nighthawk_context.grade}
              </span>
            </>
          )}
          {data.nighthawk_context.summary && (
            <span className="ml-2 hidden sm:block truncate max-w-[40ch] text-[11px] text-sky-300/80 leading-none">
              {data.nighthawk_context.summary}
            </span>
          )}
        </div>
      )}

      {fetchFailed && (
        // Top-level fetch-failure banner. Before this fix the copy said
        // "retrying" but there was NO manual retry action — a user on a stalled
        // SWR loop had to reload the whole page. `mutate` is already in scope
        // (line 2639) and the two empty-state banners below (~4363/4392) already
        // use it the same way; wiring one here just closes the last panel that
        // stranded users on a stuck feed.
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-bear/40 bg-bear/[0.08] px-4 py-3"
          style={{ boxShadow: "inset 0 0 16px rgba(255,45,85,0.06)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-bear text-sm leading-none">⚠</span>
            <span className="font-mono text-[12px] font-bold text-bear tracking-wide truncate">
              {lensUpper} feed unavailable — retrying
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="shrink-0 !py-1 !px-2 !text-[11px] font-mono"
            onClick={() => { void mutate(); }}
            aria-label={`Retry ${lensUpper} feed`}
          >
            ↻ Retry
          </Button>
        </div>
      )}

      {/* Compare ON + Matrix tab → sector preset grid (each column self-fetches). */}
      {compare && pairView === "pair-a" ? (
        <div className="mt-1">
          <ThermalTripleDesk
            ref={compareDeskRef}
            lens={lens}
            activeTicker={ticker}
            tickers={compareGridTickers}
            onFocusTicker={setTicker}
            onLensChange={(l) => setLens(l as Lens)}
          />
          <p className="mt-4 border-t border-white/8 pt-3 text-[10px] leading-snug text-sky-300/75 gex-heatmap-methodology">
            <span aria-hidden className="mr-1 text-sky-300/70">ⓘ</span>
            Grid compares {compareGridTickers.join(" · ")} on one nearest-expiry column each
            (0DTE when listed, else the front date on the chain). Pick a sector from the dropdown.
            Keys 1–{compareGridTickers.length} focus; G/V/D/C lens. Pin strikes on the ladder.
          </p>
        </div>
      ) : (isLoading && !data) || stale ? (
        /* Same-shape skeleton across the outer route paint AND this inner branch —
           the previous inline copy was silent to screen readers (aria-hidden) and
           diverged from Heatmap.tsx's simpler hero block; unified via
           ThermalSkeleton with role="status" + SR label. */
        <ThermalSkeleton variant="matrix" />
      ) : empty ? (
        <EmptyState
          title="Dealer gamma quiet"
          // The old copy told the user to "pick a more liquid name" — WRONG for
          // SPY/QQQ/SPX (the most liquid options in the world). Off-hours the
          // chain returns zero contracts because dealers aren't quoting; that's
          // a session-timing signal, not a liquidity judgement. Keep it neutral,
          // session-aware, and offer a retry instead of a passive dead-end.
          description={`No live options chain for ${data?.underlying ?? ticker} right now. Dealer gamma prints during regular trading hours — try again at market open, switch tickers, or refresh.`}
          action={
            <Button
              variant="ghost"
              size="xs"
              onClick={() => { void mutate(); }}
              aria-label={`Refresh ${data?.underlying ?? ticker} options chain`}
            >
              ↻ Refresh now
            </Button>
          }
        />
      ) : blockEmpty ? (
        <EmptyState
          title={`${vocab.noun} profile idle`}
          description={
            isGex
              ? "The options chain returned no contracts right now — the snapshot is quiet outside regular trading hours. Dealer gamma prints live during the session; try another ticker if it stays idle at the open."
              : lens === "vex"
                ? "Vanna needs implied vol + time-to-expiry on the chain. No qualifying contracts right now — try GEX or another ticker."
                : lens === "dex"
                  ? "Net dealer delta needs live contracts on the chain. No qualifying open interest right now — try GEX or another ticker."
                  : "Charm needs implied vol + time-to-expiry on the chain. No qualifying contracts right now — try GEX or another ticker."
          }
          // Every non-GEX description above literally says "try GEX or another ticker" —
          // give the user a real one-click affordance instead of asking them to hunt for
          // the lens tab. Refresh handles the transient-empty case; the GEX shortcut
          // handles the "lens not applicable to this snapshot" case. Both reuse
          // in-scope handlers (mutate/setLens); no new state.
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                variant="ghost"
                size="xs"
                onClick={() => { void mutate(); }}
                aria-label={`Refresh ${data?.underlying ?? ticker} options chain`}
              >
                ↻ Refresh now
              </Button>
              {!isGex && (
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setLens("gex")}
                  aria-label="Switch to the GEX lens"
                >
                  Switch to GEX
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <>
          <Tabs value={pairView} onValueChange={(v) => setPairView(v as "pair-a" | "pair-b" | "pair-c" | "pair-d")} className="mt-3">
            <TabPanels>
              <TabPanel value="pair-a">{matrixPanel}</TabPanel>
              <TabPanel value="pair-b">
                {sharedProfileControls}
                <div className={clsx("grid grid-cols-1 gap-4", !nativeShell && "lg:grid-cols-3")}>
                  <div className="min-w-0">{profilePanel}</div>
                  <div className="min-w-0">{curvePanel}</div>
                  <div className="min-w-0">{shiftPanel}</div>
                </div>
              </TabPanel>
              <TabPanel value="pair-c">
                {depthRailBlock && depthRailBlock.levels.length > 0 && !stale && data ? (
                  <GexDepthLadderView
                    depth={depthRailBlock}
                    spot={data.spot ?? 0}
                    underlying={data.underlying ?? ticker}
                    callWall={profilePosWall}
                    putWall={profileNegWall}
                    targetStrike={
                      data.nighthawk_context?.target_strike != null
                        ? Number(data.nighthawk_context.target_strike)
                        : null
                    }
                    targetDirection={data.nighthawk_context?.play_direction ?? null}
                  />
                ) : (
                  /* Honest empty state. The ladder is dropped (not pruned) across the ET rollover
                     and omitted entirely on a legacy cached payload, so "unavailable" is a real
                     state a member can hit — say so rather than draw a flat book, which would read
                     as "no dealer flow anywhere". */
                  <p className="rounded-xl border border-white/10 bg-[rgba(8,9,14,0.4)] px-4 py-6 text-center font-mono text-[11px] text-sky-300/75">
                    Forced-flow ladder unavailable for this snapshot — it rebuilds on the next
                    matrix refresh.
                  </p>
                )}
              </TabPanel>
              <TabPanel value="pair-d">
                {lens === "charm" ? (
                  <ThetaDistributionPanel cells={cells} spot={data?.spot ?? null} />
                ) : (
                  <GreeksDistributionPanel
                    cells={cells}
                    spot={data?.spot ?? null}
                    lens={lens}
                  />
                )}
              </TabPanel>
            </TabPanels>
          </Tabs>

          {!nativeShell && pairView === "pair-a" && (
          <p className="mt-5 border-t border-white/8 pt-3 text-[10px] leading-snug text-sky-300/75 gex-heatmap-methodology">
            <span aria-hidden className="mr-1 text-sky-300/70">ⓘ</span>
            Net dealer gamma uses the standard convention (dealers long calls / short
            puts); vanna is computed closed-form from implied volatility. Levels are model
            estimates from option open interest — market-structure analysis, not advice.
          </p>
          )}
        </>
      )}
      </div>
    </Panel>
  );
}
