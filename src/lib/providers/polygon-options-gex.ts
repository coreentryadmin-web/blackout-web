import { isEndpointDenied, noteEndpointStatus } from "./polygon-entitlement-gate";
import {
  polygonConfigured,
  gexHeatmapMaxBlockMs,
  gexHeatmapForceMaxBlockMs,
  gexHeatmapOverlayMaxMs,
} from "./config";
import { fetchStockSnapshot, fetchIndexSnapshot } from "./polygon";
import { rebaseChangePct } from "./change-pct";
import { todayEtYmd } from "./spx-session";
import { liveExpiries } from "./expiry-liveness";
import { logToken } from "@/lib/log-token";
import { buildGexDepthLadder, type DepthContract, type GexDepthLadder } from "@/lib/gex-depth";
import { polygonTrackedFetch } from "./polygon-rate-limiter";
import { isHeatmapPreset } from "../heatmap-allowlist";
import { isLiveOdteSession } from "./unusual-whales";
import { fmtPremium } from "@/lib/fmt-money";
import { persistGexRegimeEvents } from "./gex-regime-events";
import {
  zeroGammaFlip as computeZeroGammaFlip,
  cumulativeGammaFlipDetail,
  wallsFromStrikeTotals,
  wallsByHorizon,
  type GammaFlipReason,
  type HorizonWalls,
} from "@/lib/providers/gex-cross-validation-core";
import { applySpxOdteGexUwOverlay } from "@/lib/providers/spx-odte-gex-uw-overlay";
import { buildGexRegime } from "@/lib/providers/gex-cross-validation-core";
export { zeroGammaFlip as computeZeroGammaFlip, cumulativeGammaFlip } from "@/lib/providers/gex-cross-validation-core";

const BASE = (process.env.POLYGON_API_BASE ?? "https://api.massive.com").replace(/\/$/, "");
const KEY = process.env.POLYGON_API_KEY ?? "";

/** Hostname only (never the apiKey query string) for safe diagnostic logging. */
function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return "?"; }
}

/** Options Advanced plan: chain snapshots, greeks, and quotes are real-time. */
export const POLYGON_OPTIONS_DATA_DELAY = "real-time (Massive Options Advanced plan)";

export function polygonOptionsMeta() {
  return { data_delay: POLYGON_OPTIONS_DATA_DELAY, source: "polygon", plan: "options_advanced" };
}

export type ChainContract = {
  details?: {
    strike_price?: number;
    contract_type?: string;
    expiration_date?: string;
    /**
     * Deliverable shares per contract (Massive `details.shares_per_contract`). Standard
     * listed options are 100; a corporate action (split/merger/special dividend) can mint
     * ADJUSTED contracts with a NON-100 multiplier. Carried so notional math uses the REAL
     * multiplier instead of a hardcoded 100. Optional/absent → callers default to 100.
     */
    shares_per_contract?: number;
  };
  greeks?: { delta?: number; gamma?: number; theta?: number; vega?: number };
  implied_volatility?: number;
  open_interest?: number;
  last_quote?: { bid?: number; ask?: number };
  last_trade?: { price?: number };
  day?: { close?: number; volume?: number };
  underlying_asset?: { price?: number };
};

type ChainResponse = {
  results?: ChainContract[];
  next_url?: string;
  status?: string;
};

let cachedOdteBundle: {
  at: number;
  spot: number;
  rows: Record<string, unknown>[];
  maxPain: number | null;
} | null = null;

// Single-flight guard: concurrent callers share one in-progress build instead of
// each independently hitting the Polygon API. Mirrors heatmapInflight above.
let odteBundleInflight: Promise<{ rows: Record<string, unknown>[]; maxPain: number | null }> | null = null;

const POLYGON_ODTE_CACHE_KEY = "polygon:odte_gex_bundle";

/**
 * Ring buffer of recent SPX spot prices used to detect fast moves.
 * Each entry is { price, at } where `at` is epoch-ms.
 */
const spxPriceHistory: Array<{ price: number; at: number }> = [];
const SPX_HISTORY_WINDOW_MS = 5 * 60_000; // 5 minutes

/** Record a new SPX spot price observation for volatility detection. */
export function recordSpxPriceObservation(price: number): void {
  const now = Date.now();
  spxPriceHistory.push({ price, at: now });
  // Purge entries older than the window to keep the buffer small.
  const cutoff = now - SPX_HISTORY_WINDOW_MS;
  while (spxPriceHistory.length > 0 && spxPriceHistory[0].at < cutoff) {
    spxPriceHistory.shift();
  }
}

/**
 * Returns true if SPX has moved more than 0.5% in the last 5 minutes,
 * indicating a fast-move / volatile market condition.
 */
function isSpxFastMove(currentSpot: number): boolean {
  if (spxPriceHistory.length === 0) return false;
  const oldest = spxPriceHistory[0].price;
  if (oldest <= 0) return false;
  return Math.abs(currentSpot - oldest) / oldest > 0.005;
}

// ── Per-ticker fast-move ring (heatmap presets) ────────────────────────────────
// The SPX ring above is single-global (it backs the SPX desk bundle only). The heatmap
// fast-move bypass needs PER-TICKER history so a >0.5% move in NVDA shortens NVDA's TTL
// without touching SPY. Bounded to the warm presets at the call site so an arbitrary spread
// of tickers can't grow this map. Mirrors the SPX ring's shape/window exactly.
const heatmapPriceHistory = new Map<string, Array<{ price: number; at: number }>>();
/** Fractional move that classifies a heatmap ticker as fast-moving (mirrors SPX's 0.5%). */
const HEATMAP_FAST_MOVE_PCT = 0.005;

/** Record a spot observation for a heatmap ticker's fast-move ring (preset tickers only). */
function recordHeatmapPriceObservation(ticker: string, price: number): void {
  if (!(price > 0)) return;
  const now = Date.now();
  const ring = heatmapPriceHistory.get(ticker) ?? [];
  ring.push({ price, at: now });
  const cutoff = now - SPX_HISTORY_WINDOW_MS;
  while (ring.length > 0 && ring[0].at < cutoff) ring.shift();
  heatmapPriceHistory.set(ticker, ring);
}

/**
 * True when `ticker` has moved more than 0.5% across its in-window ring (oldest→newest).
 * The newest ring entry is recorded on each fresh matrix compute, so this reflects the move
 * SINCE the cache entry being served was built — exactly the signal needed to decide whether
 * that cache entry is too stale to keep serving during a fast move. Returns false when the
 * ring is too thin to judge (never fabricates a move).
 */
function isHeatmapFastMove(ticker: string): boolean {
  const ring = heatmapPriceHistory.get(ticker);
  if (!ring || ring.length < 2) return false;
  const oldest = ring[0].price;
  const newest = ring[ring.length - 1].price;
  if (!(oldest > 0) || !(newest > 0)) return false;
  return Math.abs(newest - oldest) / oldest > HEATMAP_FAST_MOVE_PCT;
}

function polygonGexCacheMs(): number {
  const sec = Number(process.env.SPX_POLYGON_GEX_CACHE_SEC ?? 15);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 15_000;
}

async function loadOdteContracts(spot: number, expiry: string): Promise<ChainContract[]> {
  // SPX index options (both the SPX monthly and SPXW weekly roots) are listed under
  // the index underlying I:SPX on Polygon/Massive. A bare "SPX"/"SPXW" underlying
  // returns HTTP 200 with ZERO results — which is why GEX walls were always empty.
  return fetchChainBand("I:SPX", spot, expiry);
}

/** 0DTE GEX rows + max pain from one Polygon chain snapshot (SPX + SPXW). */
export async function fetchPolygonOdteDeskBundle(
  spot: number,
  expiry = todayEtYmd(),
  { forceRefresh = false }: { forceRefresh?: boolean } = {}
): Promise<{ rows: Record<string, unknown>[]; maxPain: number | null }> {
  if (!polygonConfigured() || spot <= 0) return { rows: [], maxPain: null };

  // Feed the fast-move ring buffer on every desk GEX fetch so isSpxFastMove can actually
  // fire — without this call spxPriceHistory stays empty and the fast-move cache bypass
  // below is dead code (GEX walls served stale during the exact move they matter for).
  recordSpxPriceObservation(spot);

  const now = Date.now();
  // During fast moves (SPX >0.5% in the last 5 min) bypass cache entirely so
  // GEX reflects the new price level. Also bypass when callers set forceRefresh.
  const fastMove = isSpxFastMove(spot);
  const skipCache = forceRefresh || fastMove;

  if (
    !skipCache &&
    cachedOdteBundle &&
    gexHeatmapCacheEntryWithinTtl(cachedOdteBundle.at, now, polygonGexCacheMs()) &&
    Math.abs(cachedOdteBundle.spot - spot) < Math.max(spot * 0.003, 5)
  ) {
    return { rows: cachedOdteBundle.rows, maxPain: cachedOdteBundle.maxPain };
  }

  try {
    const { sharedCacheGet } = await import("../shared-cache");
    const redisHit = await sharedCacheGet<{
      at: number;
      spot: number;
      rows: Record<string, unknown>[];
      maxPain: number | null;
    }>(POLYGON_ODTE_CACHE_KEY);
    if (
      !skipCache &&
      redisHit &&
      gexHeatmapCacheEntryWithinTtl(redisHit.at, now, polygonGexCacheMs()) &&
      Math.abs(redisHit.spot - spot) < Math.max(spot * 0.003, 5)
    ) {
      cachedOdteBundle = redisHit;
      return { rows: redisHit.rows, maxPain: redisHit.maxPain };
    }
  } catch {
    /* redis optional */
  }

  if (odteBundleInflight) return odteBundleInflight;

  const build = (async () => {
    const contracts = await loadOdteContracts(spot, expiry);
    if (!contracts.length) {
      if (isLiveOdteSession()) {
        console.warn(`[polygon-gex] 0 I:SPX contracts for ${expiry} @ ${spot} via ${hostOf(BASE)} — GEX walls will be empty. Verify POLYGON_API_KEY is a valid ${hostOf(BASE)} key with options-chain access (set POLYGON_API_BASE if your key is from a different provider, e.g. https://api.polygon.io).`);
      } else {
        console.info(`[polygon-gex] 0 I:SPX contracts for ${expiry} @ ${spot} — off-hours/holiday, expected (no listed 0DTE expiry today).`);
      }
    }
    const rows = aggregateGexRows(contracts, spot);
    const maxPain = computeMaxPainFromChain(contracts);
    if (rows.length) {
      cachedOdteBundle = { at: now, spot, rows, maxPain };
      void import("../shared-cache").then(({ sharedCacheSet }) =>
        sharedCacheSet(POLYGON_ODTE_CACHE_KEY, cachedOdteBundle, Math.ceil(polygonGexCacheMs() / 1000))
      );
    }
    return { rows, maxPain };
  })().finally(() => { odteBundleInflight = null; });

  odteBundleInflight = build;
  return build;
}

// ---------------------------------------------------------------------------
// GEX Heatmap — dealer gamma matrix (strike rows × expiry columns)
// ---------------------------------------------------------------------------

/**
 * GEX metric block — net dealer dollar-GAMMA matrix + gamma-specific levels.
 * Lives under `heatmap.gex`. Strike/expiry axes + spot are SHARED at the top level.
 */
export type GexMetricBlock = {
  /** Net dealer dollar-gamma per (strike, expiry). Sparse — absent = no data. */
  cells: Record<string, Record<string, number>>;
  /** Net dealer dollar-gamma summed across all expiries, per strike. */
  strike_totals: Record<string, number>;
  /**
   * Strike with the LARGEST POSITIVE net dealer gamma ABOVE SPOT (resistance/pin), or null.
   *
   * SUMMED OVER `near_term_expiries` — on SPX currently FIFTEEN expiries running three weeks out.
   * That is a real quantity and it is NOT the near-dated wall: measured 2026-08-20 at spot 7641.16
   * the aggregate read 7800 (+158.8) while the front expiry alone read 7700 (+58.8). Use
   * `walls_by_horizon` when the question is about a specific DTE.
   */
  call_wall: number | null;
  /** Strike with the LARGEST NEGATIVE net dealer gamma BELOW SPOT (support), or null. Same
   *  multi-expiry scope caveat as `call_wall`. */
  put_wall: number | null;
  /**
   * The same walls, cut by DTE horizon (0DTE / 3DTE / 7DTE), cumulative.
   *
   * Exists because one number called "the call wall" is not one thing, and the aggregate above
   * cannot answer "where is the wall for the trade I am putting on today". OPTIONAL + additive:
   * older cached payloads omit it. An empty bucket carries `expiries: []` and null walls, which
   * means NO EXPIRY IN RANGE — the live post-close state of 0DTE — never "no wall".
   */
  walls_by_horizon?: HorizonWalls[];
  /** Total net dealer dollar-gamma across the whole matrix. */
  total: number;
  /** Linear-interpolated zero-gamma flip strike, or null when undetermined. */
  flip: number | null;
  /**
   * WHY `flip` is null — see GammaFlipReason. A null flip has three distinct causes and they are
   * not interchangeable: `net_short_everywhere` is an honest structural read (no long-gamma region
   * exists), while `insufficient_strikes` is a data outage. Without this, every one presents to an
   * operator as the same blank field, and `regime` reports "unknown" for all of them.
   * Optional/additive — snapshots written before this field simply omit it.
   */
  flip_reason?: GammaFlipReason;
  /** Regime read derived from spot vs the gamma flip. */
  regime: GexRegime;
  /**
   * Did the SPX 0DTE UW overlay run for THIS payload? Absent on non-SPX and on snapshots written
   * before this field existed. `applied: false, reason: "ladder_unavailable"` means the served
   * matrix is the raw Polygon book while a neighbouring request may carry the UW-overlaid one —
   * the two disagree on strike count, net total and both walls.
   */
  odte_overlay?: SpxOdteOverlayState;
};

/** Whether the SPX 0DTE UW overlay applied, and why not when it did not. */
export type SpxOdteOverlayState = {
  applied: boolean;
  reason: "applied" | "not_applicable" | "no_odte_expiry" | "ladder_unavailable" | "overlay_timeout";
};

/**
 * VEX metric block — net dealer dollar-VANNA matrix + vanna-specific levels.
 * Lives under `heatmap.vex`. Vanna is the sensitivity of delta to IV (∂Δ/∂σ);
 * dealer dollar-vanna says how dealer hedging flows respond as IV shifts.
 */
export type VexMetricBlock = {
  /** Net dealer dollar-vanna per (strike, expiry). Sparse — absent = no data. */
  cells: Record<string, Record<string, number>>;
  /** Net dealer dollar-vanna summed across all expiries, per strike. */
  strike_totals: Record<string, number>;
  /** Strike with the LARGEST POSITIVE net dealer vanna, or null. */
  pos_wall: number | null;
  /** Strike with the LARGEST NEGATIVE net dealer vanna, or null. */
  neg_wall: number | null;
  /** Total net dealer dollar-vanna across the whole matrix. */
  total: number;
  /** Zero-vanna flip strike (cumulative vanna sign change), or null. */
  flip: number | null;
  /** Regime read derived from the net vanna sign. */
  regime: VexRegime;
};

/**
 * Cross-tool overlays layered onto the gamma profile by the gex-heatmap ROUTE
 * (not by the cached matrix compute). Each overlay is independently best-effort
 * and read from its OWN shared cache upstream — null means "unavailable", never
 * fabricated. The cached GEX/VEX matrix is unaffected by overlay availability.
 */
export type GexFlowByStrike = {
  /** HELIX intraday call premium hitting this strike today (USD). */
  call_prem: number;
  /** HELIX intraday put premium hitting this strike today (USD). */
  put_prem: number;
  /** Net premium (call − put): positive = bullish flow, negative = bearish. */
  net_prem: number;
};

export type GexDarkPoolLevel = {
  /** Dark-pool print price level (rounded), drawn as a horizontal line on the profile. */
  price: number;
  /** Notional / size of the print(s) at this level (USD), drives the label + emphasis. */
  notional: number;
};

export type GexHeatmapOverlays = {
  /**
   * HELIX flow-per-strike keyed by strike string — ONLY strikes that exist on the
   * heatmap's shared `strikes` axis are present. Null when the flow feed is empty
   * or unavailable for this ticker.
   */
  flow_by_strike: Record<string, GexFlowByStrike> | null;
  /** Top dark-pool price levels (largest prints), descending by notional. Null when unavailable. */
  dark_pool_levels: GexDarkPoolLevel[] | null;
};

/**
 * One sampled GEX snapshot in the intraday positioning-history ring. Captured ONLY on a
 * fresh matrix compute (cache miss), throttled to ~1 per 5 min, and persisted to Redis
 * under `gex-history:{ticker}`. The SHIFT view diffs the newest vs the earliest snapshot
 * still in the window. GEX-only for now (VEX migration is future work).
 */
export type GexHistorySnapshot = {
  /** epoch-ms the snapshot was taken. */
  ts: number;
  /** spot at capture time. */
  spot: number;
  /** zero-gamma flip strike at capture, or null. */
  flip: number | null;
  /** per-strike NET dealer dollar-gamma totals at capture (sparse, keyed by strike string). */
  strike_totals: Record<string, number>;
  /**
   * Per-strike NET dealer dollar-VANNA totals at capture (sparse), for the VEX shift view.
   * OPTIONAL + additive: older snapshots written before this field simply omit it, so the
   * VEX shift is unavailable ('collecting') until ≥2 snapshots that DO carry vex totals exist.
   */
  vex_strike_totals?: Record<string, number>;
  /** zero-vanna flip strike at capture, or null. Paired with `vex_strike_totals`. */
  vex_flip?: number | null;
  /** Per-strike NET dealer dollar-DELTA totals at capture (sparse). Additive — cheap to carry. */
  dex_strike_totals?: Record<string, number>;
  /** Per-strike NET dealer dollar-CHARM totals at capture (sparse). Additive — cheap to carry. */
  charm_strike_totals?: Record<string, number>;
  /** Per-expiry cells at capture — powers DTE-scoped DR% (additive; legacy snaps omit). */
  gex_cells?: Record<string, Record<string, number>>;
  vex_cells?: Record<string, Record<string, number>>;
  dex_cells?: Record<string, Record<string, number>>;
  charm_cells?: Record<string, Record<string, number>>;
};

/** Gamma flip migration over the shift window — earlier flip → current flip. */
export type GexFlipMigration = {
  /** Earliest-snapshot flip strike, or null when undetermined then. */
  from: number | null;
  /** Current flip strike, or null when undetermined now. */
  to: number | null;
  /** Signed flip move in points (to − from); null when either end is null. */
  delta_pts: number | null;
};

/** How a single wall (call or put) moved over the shift window. */
export type GexWallChange = {
  /** Earliest-snapshot wall strike, or null. */
  from: number | null;
  /** Current wall strike, or null. */
  to: number | null;
  /** Signed strike move (to − from) in points; null when either end is null. */
  moved_pts: number | null;
  /**
   * Fractional change in the wall's |net gamma| at the CURRENT wall strike vs the same
   * strike earlier (grew/melted). null when not computable (e.g. strike absent earlier).
   */
  grew_pct: number | null;
};

/**
 * Intraday gamma MIGRATION — where dealer gamma is building vs melting and how the flip
 * is moving — diffed from the positioning-history ring. Computed once per fresh matrix
 * compute and cached with the matrix, so every user reads one shared shift (never per-user).
 * When fewer than 2 usable snapshots exist, `available` is false and only `status` is set —
 * never fabricated.
 */
export type GexShift = {
  /** True only when ≥2 usable snapshots span the window and a diff was computed. */
  available: boolean;
  /** 'collecting' while history is still filling in (available === false). */
  status?: "collecting";
  /** Per-strike Δ-gamma = current − earliest (union of strike keys; missing side = 0). */
  delta_by_strike?: Record<string, number>;
  /** Gamma-flip migration earlier → current. */
  flip_migration?: GexFlipMigration;
  /** Call/put wall movement earlier → current. */
  wall_changes?: { call_wall: GexWallChange; put_wall: GexWallChange };
  /** Computed one-liner with REAL numbers describing the migration. */
  summary?: string;
  /** Actual elapsed ms vs the earliest snapshot in the window. */
  since_ms?: number;
  /** epoch-ms of the earliest (baseline) snapshot. */
  baseline_ts?: number;
  /** Baseline per-expiry cells for the active metric — DTE-scoped DR% on the client. */
  baseline_cells?: Record<string, Record<string, number>>;
};

export type GexHeatmap = {
  underlying: string;
  spot: number;
  spot_source?: "ws" | "redis_cluster" | "rest" | "prev_bar" | "synthetic";
  change_pct: number | null;
  chain_truncated?: boolean;
  asof: string;
  /**
   * Cross-product compute identity (added 2026-09-03). `fetchGexHeatmap` is already the ONE
   * shared cache-reader every product (public snapshot, SPX Slayer, Vector, Thermal) sits on top
   * of — they were never independent computations — but nothing on the payload let a consumer
   * PROVE two reads came from the same build without diffing every field by hand. These five are
   * additive and OPTIONAL (omitted on payloads built before this field existed, e.g. anything
   * still sitting in a live cache entry at deploy time):
   *  - `calculation_id`: opaque `${root}:${calculatedAtEpochMs}` — two reads with the same id are
   *    byte-identical (the same cache entry); different ids mean a rebuild happened between reads.
   *  - `calculated_at`: same instant as `asof` (kept for back-compat), exposed under the name the
   *    cross-product contract asked for.
   *  - `spot_timestamp` / `chain_timestamp`: when the spot price and the options chain were each
   *    actually read — genuinely distinct instants (`resolveSpotSnapshot` completes before
   *    `fetchHeatmapBand` does), so a caller doing basis/regime math off spot vs a chain-derived
   *    wall can see the true skew between them instead of assuming both came from `asof`. Omitted
   *    (not fabricated) on the empty/degraded builds that don't resolve a fresh spot or chain.
   *  - `expires_at`: `calculated_at` + the TTL this build was cached under — when a consumer
   *    should stop trusting this read as "current" without a re-fetch.
   */
  calculation_id?: string;
  calculated_at?: string;
  spot_timestamp?: string;
  chain_timestamp?: string;
  expires_at?: string;
  /**
   * Ascending expiry axis (SHARED by all metrics): the ~8 NEAREST expirations (dailies/weeklies)
   * FOLLOWED BY a bounded set of far-dated standard monthly / quarterly OpEx columns (3rd-Friday,
   * out ~6 months) — the strikes where the dominant dealer-gamma walls park. The near-term block is
   * unchanged; the far-dated columns are additive.
   */
  expiries: string[];
  /**
   * The exact near-term expiry subset that feeds strike_totals/total/walls/flip (the first
   * NEAR_TERM_EXPIRY_COUNT expiries captured BEFORE far-dated columns are merged). Auditors
   * and the client "All" scope must re-sum cells over THIS set — NOT `expiries.slice(0,8)`,
   * which silently back-fills with far-dated monthlies when the chain has <8 near dates.
   */
  near_term_expiries?: string[];
  /** Descending, strike-banded around spot (SHARED by both metrics). */
  strikes: number[];
  /** Max-pain strike (option-holder value minimizer), or null — GEX-only, shared at top.
   *  Scoped to the FRONT expiry (see the builder's comment on why max pain cannot be summed). */
  max_pain: number | null;
  /**
   * Max pain per expiry — `expiry -> strike | null`, the same single-expiry question answered for
   * every column on the axis.
   *
   * Unlike the walls/flip/net-GEX tiles, which the client can re-scope itself from `gex.cells`,
   * max pain needs OPEN INTEREST rather than gamma, and the cells carry only gamma. Precomputed
   * server-side so the Key Levels panel can scope EVERY tile to one expiry instead of showing an
   * aggregate flip beside a single-expiry max pain.
   */
  max_pain_by_expiry?: Record<string, number | null>;
  /** Net dealer dollar-GAMMA block. */
  gex: GexMetricBlock;
  /** Net dealer dollar-VANNA block. */
  vex: VexMetricBlock;
  /**
   * Net dealer dollar-DELTA block (DEX lens). OPTIONAL + additive — older cached payloads and
   * the empty heatmap omit it. Computed in the SAME contract pass as gex/vex (no extra fetch).
   */
  dex?: DexMetricBlock;
  /**
   * Net dealer dollar-CHARM block (delta-decay / pinning lens). OPTIONAL + additive — computed
   * in the SAME contract pass as gex/vex (no extra fetch).
   */
  charm?: CharmMetricBlock;
  /**
   * Intraday GEX migration (build/melt + flip drift) vs positioning history. GEX-only.
   * Always present; `available:false` (status 'collecting') until ≥2 snapshots accumulate.
   */
  shift: GexShift;
  /**
   * Intraday VEX (vanna) migration vs positioning history — same GexShift shape as `shift`.
   * OPTIONAL + additive: `available:false` (status 'collecting') until ≥2 snapshots carrying
   * `vex_strike_totals` exist. Never fabricated on cold/legacy history.
   */
  vex_shift?: GexShift;
  /**
   * Intraday DEX migration — same GexShift shape; `available:false` until ≥2 snapshots with
   * `dex_strike_totals` exist.
   */
  dex_shift?: GexShift;
  /**
   * Intraday CHARM migration — same GexShift shape; `available:false` until ≥2 snapshots with
   * `charm_strike_totals` exist.
   */
  charm_shift?: GexShift;
  /**
   * Server-computed alert events for THIS sample vs the prior history snapshot. OPTIONAL +
   * additive. Empty array when nothing crossed (≥2 snapshots exist); omitted on cold history
   * (<2 snapshots) so the client can tell "nothing crossed" from "no prior to diff".
   */
  events?: GexEvent[];
  /**
   * Day-over-day HISTORICAL context — current levels diffed vs the most recent PRIOR-day EOD
   * snapshot ("vs prior close"). OPTIONAL + additive: present ONLY when ≥1 prior-day snapshot
   * exists in the `gex-eod:{ticker}` series; omitted otherwise (never fabricated). Read from a
   * cheap Redis list inside the already-cached matrix build (one read per ticker per TTL).
   */
  history_context?: GexHistoryContext;
  /**
   * SYNTHETIC ORDER BOOK — forced dealer hedging flow per price level around spot.
   *
   * OPTIONAL + additive: absent on a legacy cached payload, and the view degrades to a "not
   * available" state rather than drawing an empty ladder.
   *
   * SERVER-SIDE BY NECESSITY, not by preference. Building it means repricing every contract at
   * ~33 hypothetical spots, which needs per-contract IV and time-to-expiry. The client payload
   * carries `cells` — already-aggregated strike × expiry DOLLARS — so the browser structurally
   * cannot do this. Computed once on a fresh matrix build and cached with it, exactly like the
   * SHIFT ring, so every reader shares one computation.
   *
   * Scoped to the SAME near-term expiries the walls and flip use, and anchored to this payload's
   * own `gex.total`, so the ladder describes the same book as the levels drawn beside it.
   */
  depth?: GexDepthBlock;
  /**
   * Per-expiry / per-preset forced-flow ladders — keyed by YYYY-MM-DD (single) or sorted
   * `exp1|exp2|…` (multi). Lets the matrix Net flow rail match the selected DTE scope without
   * per-request repricing. Near-term aggregate stays on `depth`.
   */
  depth_by_scope?: Record<string, GexDepthBlock>;
  source: "polygon";
  data_delay: string;
};

/** Serialized depth ladder — the wire form of `buildGexDepthLadder`'s result. */
export type GexDepthBlock = {
  /** Bands ascending by price. Empty when the ladder could not be built. */
  levels: Array<{
    price: number;
    /** Signed dollars: positive = dealers must BUY, negative = must SELL. */
    notional: number;
    /** Signed dollars from spot out to this level. */
    cumulative: number;
    direction: "buy" | "sell" | "flat";
    /** Net dealer $-gamma per 1% move with spot AT this band — the regime there, not here. */
    gamma: number;
  }>;
  /** Largest |notional| on the ladder — bar scaling, so the client never rescans. */
  max_abs_notional: number;
  /** Repriced gamma-flip: where the damping bowl becomes an accelerating slide. */
  crossing: number | null;
  peak_buy: number | null;
  peak_sell: number | null;
  /** Band half-width and step, as fractions of spot — lets the view label the axis honestly. */
  range_pct: number;
  step_pct: number;
  /** Scale applied to match `gex.total`; 1 = uncalibrated (see gex-depth.ts). */
  calibration_factor: number;
  contracts_used: number;
};

/**
 * One end-of-day GEX close snapshot, persisted to the `gex-eod:{ticker}` rolling series (one
 * entry per trading day). Compact by design — just the levels pros anchor to "vs prior close".
 * Captured by the `gex-eod-snapshot` cron (~4:10pm ET) from the SHARED cached matrix.
 */
export type GexEodSnapshot = {
  /** ET trading day this close belongs to (YYYY-MM-DD). One snapshot per date (idempotent). */
  date: string;
  /** Underlying spot at capture. */
  spot: number;
  /** Zero-gamma flip strike at close, or null. */
  flip: number | null;
  /** Largest-positive net-gamma wall (call wall) at close, or null. */
  call_wall: number | null;
  /** Largest-negative net-gamma wall (put wall) at close, or null. */
  put_wall: number | null;
  /** Total net dealer dollar-gamma across the matrix at close. */
  net_gex: number;
  /** Max-pain strike at close, or null. */
  max_pain: number | null;
  /** Total net dealer dollar-DELTA (DEX) at close, or null when unavailable. */
  net_dex: number | null;
  /** Dealer delta posture at close: 'long' (stabilizing) | 'short' (destabilizing) | null. */
  dex_posture: "long" | "short" | null;
  /** Total net dealer dollar-CHARM at close, or null when unavailable. */
  net_charm: number | null;
  /** Dealer charm posture at close: 'positive' | 'negative' | null. */
  charm_posture: "positive" | "negative" | null;
};

/**
 * Day-over-day historical context surfaced on `GexHeatmap.history_context`. Diffs CURRENT values
 * against the most recent PRIOR-day EOD snapshot (a snapshot whose `date` ≠ today), plus min/max
 * over the rolling series. Deltas are null when either end is null — NEVER fabricated.
 */
export type GexHistoryContext = {
  /** The prior-day close levels the deltas are measured against, or null when no prior day exists. */
  prior_close: {
    date: string;
    flip: number | null;
    call_wall: number | null;
    put_wall: number | null;
    net_gex: number;
    max_pain: number | null;
  } | null;
  /** Current flip − prior-day flip (points); null when either end is null. */
  flip_delta_pts: number | null;
  /** Current call wall − prior-day call wall (points); null when either end is null. */
  call_wall_delta_pts: number | null;
  /** Current put wall − prior-day put wall (points); null when either end is null. */
  put_wall_delta_pts: number | null;
  /** Current net GEX − prior-day net GEX (dollars); null when prior is unavailable. */
  net_gex_delta: number | null;
  /** Min/max flip strike over the rolling EOD series (incl. today's snapshot if present), or null. */
  recent_flip_range: { min: number; max: number } | null;
  /** Min/max spot over the rolling EOD series, or null. */
  recent_spot_range: { min: number; max: number } | null;
  /** Number of EOD sessions in the rolling series. */
  sessions: number;
};

export type GexRegime = {
  /** The gamma flip the posture is measured against (mirrors gex.flip), or null. */
  flip: number | null;
  /** 'long' when spot is at/above the flip, 'short' when below, null when undetermined. */
  posture: "long" | "short" | null;
  /** Computed one-liner describing the regime — neutral string when data is missing. */
  read: string;
};

export type VexRegime = {
  /** Net dealer dollar-vanna sign: 'positive' | 'negative' | null when undetermined. */
  posture: "positive" | "negative" | null;
  /** Computed one-liner describing the vanna regime — neutral string when data is missing. */
  read: string;
};

/**
 * DEX regime read — derived from the net dealer dollar-DELTA sign.
 *
 * Directional convention: net dealer delta POSITIVE means dealers are net LONG delta, so to
 * stay hedged they SELL into rallies / BUY dips → mean-reverting → STABILIZING. NEGATIVE means
 * dealers are net SHORT delta, so they BUY rallies / SELL dips → trend-amplifying → DESTABILIZING.
 */
export type DexRegime = {
  /** Net dealer dollar-delta sign: 'long' (net long → stabilizing) | 'short' (net short → destabilizing) | null. */
  posture: "long" | "short" | null;
  /** Computed one-liner describing the delta regime — neutral string when data is missing. */
  read: string;
};

/**
 * DEX metric block — net dealer dollar-DELTA matrix + delta-specific levels.
 * Lives under `heatmap.dex`. Mirrors the gex block shape but with a `zero_level`
 * (per-strike net-delta sign-crossing nearest spot) in place of call/put walls.
 *
 * Net dealer dollar-delta per (strike, expiry) = −(delta · OI · 100 · spot), summed over
 * contracts. `delta` is ALREADY signed by option type (calls +, puts −), so Σ(delta · OI) is the
 * CUSTOMER/aggregate net option delta; dealers are the counterparty, so the dealer book is its
 * NEGATION (no extra gamma-style call/put sign — that would double-sign delta and pin DEX
 * permanently positive). Positive ⇒ dealers net LONG delta (stabilizing); negative ⇒ SHORT.
 */
export type DexMetricBlock = {
  /** Net dealer dollar-delta per (strike, expiry). Sparse — absent = no data. */
  cells: Record<string, Record<string, number>>;
  /** Net dealer dollar-delta summed across all expiries, per strike. */
  strike_totals: Record<string, number>;
  /** Total net dealer dollar-delta across the whole matrix. */
  total: number;
  /** Per-strike delta sign-crossing nearest spot (zero-delta level), or null. */
  zero_level: number | null;
  /** Regime read derived from the net dealer delta sign. */
  regime: DexRegime;
};

/**
 * CHARM regime read — derived from the net dealer dollar-CHARM sign. Charm (delta decay,
 * ∂Δ/∂time-to-expiry) drives the passive hedging flow that builds as time passes — the
 * mechanism behind pre-OPEX and end-of-day pinning toward heavy-OI strikes.
 */
export type CharmRegime = {
  /** Net dealer dollar-charm sign: 'positive' | 'negative' | null when undetermined. */
  posture: "positive" | "negative" | null;
  /** Computed one-liner describing the charm regime / pinning read — neutral string when data is missing. */
  read: string;
};

/**
 * CHARM metric block — net dealer dollar-CHARM matrix + charm-specific levels.
 * Lives under `heatmap.charm`. Mirrors the dex block shape.
 *
 * dollar-charm per (strike, expiry) = dealerSign · charmPerShare · OI · 100 · spot, where
 * charmPerShare is the closed-form per-share delta decay (∂Δ/∂time-to-expiry, per YEAR of
 * time-to-expiry, r=q=0). Scaling mirrors dollar-vanna (the `× spot` notional convention) so
 * CHARM magnitudes are broadly comparable to GEX/VEX; the per-unit-time is years (ACT/365).
 * Charm is type-independent (put charm = call charm at r=q=0, like gamma); the dealer call(+)/
 * put(−) sign is applied at accumulation, identical to the gamma/vanna pattern.
 */
export type CharmMetricBlock = {
  /** Net dealer dollar-charm per (strike, expiry). Sparse — absent = no data. */
  cells: Record<string, Record<string, number>>;
  /** Net dealer dollar-charm summed across all expiries, per strike. */
  strike_totals: Record<string, number>;
  /** Total net dealer dollar-charm across the whole matrix. */
  total: number;
  /** Per-strike charm sign-crossing nearest spot (zero-charm level), or null. */
  zero_level: number | null;
  /** Regime read derived from the net dealer charm sign + pinning context. */
  regime: CharmRegime;
};

/**
 * A server-computed alert event — emitted by `fetchGexHeatmap` when it diffs the PRIOR history
 * snapshot against the CURRENT freshly-computed values. PURE diff of values already computed /
 * stored — no extra upstream calls. Only emitted when ≥2 snapshots exist (a real prior to diff);
 * NEVER fabricated on the first sample. Cached WITH the matrix (it describes this sample vs the
 * last one), so all users read the same shared event list.
 */
export type GexEvent = {
  /** What crossed. */
  type:
    | "flip_crossed"
    | "wall_broken"
    | "regime_flipped"
    | "net_gex_sign_flipped";
  /** Display severity — 'warn' for destabilizing crosses, 'info' otherwise. */
  severity: "info" | "warn";
  /** Plain, ready-to-display one-liner with real numbers. */
  message: string;
  /** The level that was crossed (flip strike / wall strike), when applicable. */
  level?: number;
  /** Direction of the cross, e.g. 'into long gamma' / 'above call wall' / 'short → long'. */
  direction?: string;
  /**
   * Natural before/after numeric pair for this crossing (task #136, additive —
   * ADDED alongside the pre-existing fields above, never altering any of the
   * conditions that decide WHETHER an event fires). What the pair means depends
   * on `type`, since each event is a different kind of crossing:
   *   - flip_crossed / wall_broken: SPOT before/after — these events fire on
   *     spot moving across a level that itself is held FIXED as the shared
   *     reference (the prior sample's flip/wall), so spot is the value that
   *     actually changed, not the level.
   *   - regime_flipped: the gamma-flip level at the prior sample vs. the
   *     current sample — posture here is computed per-end against THAT end's
   *     own flip, so unlike flip_crossed the flip itself can differ between
   *     from_value/to_value.
   *   - net_gex_sign_flipped: total net dealer GEX dollars before/after.
   * Both null when not computable at the point of detection — never fabricated.
   */
  from_value?: number | null;
  to_value?: number | null;
  /** ISO timestamp of THIS sample (when the cross was detected). */
  at: string;
};

// ── Standard-normal pdf (for closed-form vanna) ────────────────────────────────
const INV_SQRT_2PI = 0.3989422804014327; // 1 / sqrt(2π)
/** Standard normal probability density function. */
function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/**
 * Standard normal CDF (Zelen & Severo 26.2.17 approximation, |error| < 7.5e-8). Duplicated from
 * gex-depth.ts on purpose (same reason that file gives for its own copy): importing across
 * modules here would be needless coupling for a five-line pure function. Needed for the
 * dividend-yield-correct CHARM formula below (charm's q·N(d1) term).
 */
function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const poly =
    t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const p = normPdf(x) * poly;
  return x >= 0 ? 1 - p : p;
}

/** Year fraction (ACT/365) from today (ET) to an expiry YYYY-MM-DD. <=0 → not tradeable. */
function yearsToExpiry(expiry: string, todayYmd: string): number {
  const expMs = new Date(`${expiry}T16:00:00-04:00`).getTime(); // ~US market close ET
  const nowMs = new Date(`${todayYmd}T00:00:00-04:00`).getTime();
  if (!Number.isFinite(expMs) || !Number.isFinite(nowMs)) return 0;
  return (expMs - nowMs) / (365 * 86_400_000);
}

// ---------------------------------------------------------------------------
// FAR-DATED expiry selection — standard monthly (3rd-Friday) + quarterly OpEx.
//
// THE POINT: the dominant dealer-gamma walls park at the standard monthly / quarterly
// OpEx open interest (e.g. a huge wall on the Sept monthly OpEx), which the near-term
// 8-nearest view never sees. We add a BOUNDED set of standard monthly/quarterly TARGET
// dates out ~6 months as extra expiry columns. These are computed from the calendar (NOT
// every far-dated daily) and then MATCHED against the live chain, so the fetched + computed
// set stays small (~6-10 extra columns) and the warm cost stays inside the rate budget.
// ---------------------------------------------------------------------------

/** How many months of standard monthly OpEx (3rd Friday) to target ahead, inclusive of this month. */
const FAR_DATED_MONTHS_AHEAD = 6;
/** Hard cap on the far-dated target dates returned — bounds the extra fetch + column count. */
const FAR_DATED_MAX_TARGETS = 8;
/**
 * How many contracts `buildGexHeatmapUncached`'s main accumulation loop processes between
 * event-loop yields (see the comment at that loop). ~500 keeps the yield count for an 11K+-
 * contract chain (SPX) in the same ballpark (~22) as the per-expiry max-pain loop's ~20-23
 * yields, while keeping each contiguous synchronous block short.
 */
const ACCUMULATE_CONTRACT_YIELD_BATCH = 500;

/**
 * The standard US options monthly expiration for a given (year, month0): the THIRD FRIDAY.
 * Returns a YYYY-MM-DD string. (We intentionally use the 3rd-Friday calendar date — when a
 * holiday shifts settlement the listed contract is still keyed to this date on the chain, so
 * matching against the live chain's expiry strings below tolerates the rare shift.)
 */
function thirdFridayYmd(year: number, month0: number): string {
  // Day-of-week of the 1st (0=Sun..6=Sat), in UTC to avoid TZ drift on the date math.
  const first = new Date(Date.UTC(year, month0, 1));
  const dow = first.getUTCDay();
  // First Friday date-of-month, then + 14 days → third Friday.
  const firstFriday = 1 + ((5 - dow + 7) % 7);
  const thirdFriday = firstFriday + 14;
  const mm = String(month0 + 1).padStart(2, "0");
  const dd = String(thirdFriday).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

/**
 * Bounded set of FAR-DATED standard monthly (3rd-Friday) target expiries, ascending, that fall
 * STRICTLY AFTER `afterYmd` (the last near-term expiry we already keep) and within ~6 months of
 * `todayYmd`. Quarterly OpEx (Mar/Jun/Sep/Dec) are a subset of the monthlies, so they're included
 * automatically — they simply carry the heaviest OI. Capped at FAR_DATED_MAX_TARGETS so the extra
 * fetch + column count can never balloon. Pure calendar math (no upstream call).
 */
function farDatedTargetExpiries(todayYmd: string, afterYmd: string): string[] {
  const [ty, tm] = todayYmd.split("-").map(Number);
  if (!Number.isFinite(ty) || !Number.isFinite(tm)) return [];
  const out: string[] = [];
  for (let i = 0; i < FAR_DATED_MONTHS_AHEAD + 1; i++) {
    const month0 = tm - 1 + i; // tm is 1-based; Date handles month overflow into next year
    const d = new Date(Date.UTC(ty, month0, 1));
    const ymd = thirdFridayYmd(d.getUTCFullYear(), d.getUTCMonth());
    // Keep only standard monthlies AFTER the near-term window (and not in the past).
    if (ymd > afterYmd && ymd >= todayYmd) out.push(ymd);
  }
  // Ascending + de-duped + bounded.
  return Array.from(new Set(out)).sort().slice(0, FAR_DATED_MAX_TARGETS);
}

/**
 * Far-dated monthlies always get a dedicated per-expiry band fetch. The near-term paginated
 * snapshot may have *partially* populated an expiry (a handful of strikes that fell inside the
 * main band), which must NOT suppress the guaranteed fetch — otherwise QQQ/SPY far columns
 * stick at ~12 strikes instead of the full ±2% band.
 */
export function farDatedExpiriesToFetch(farTargets: readonly string[]): string[] {
  return [...farTargets];
}

/**
 * Splits the matrix's kept expiries into near-term (feeds strike_totals/total — the authoritative
 * walls/flip/net every downstream consumer reads) vs far-dated (matrix cells only). `nearTermAxis`
 * MUST be the near-term expiries captured BEFORE any far-dated contract was merged into the shared
 * expiry set — passing the post-merge set here instead reproduces a real, previously-shipped bug:
 * when a thin-chain ticker has fewer real near-term expiries than NEAR_TERM_EXPIRY_COUNT, an
 * under-filled slice of the post-merge set silently back-fills with far-dated monthly/quarterly
 * expiries (they sort after the real near dates but before nothing), so OI belonging to a wall
 * months out gets summed into "today's" near-term walls/flip/net exposure — the same class of bug
 * already fixed for max_pain (docs/audit/FINDINGS.md), recurring here for GEX/VEX/DEX/CHARM.
 */
export function resolveExpiryAxis(
  nearTermAxis: readonly string[],
  farTargets: readonly string[],
  expirySetAfterFarFetch: ReadonlySet<string>
): { nearKeep: string[]; farKeep: string[]; expiries: string[] } {
  const nearKeep = [...nearTermAxis];
  const farKeep = farTargets.filter((e) => expirySetAfterFarFetch.has(e));
  const expiries = Array.from(new Set([...nearKeep, ...farKeep])).sort();
  return { nearKeep, farKeep, expiries };
}

/** Stable dedupe key for heatmap contract accumulation (one row per listed contract). */
export function gexContractDedupeKey(c: ChainContract, minExpiryYmd: string): string | null {
  const strike = Number(c.details?.strike_price);
  const expiry = String(c.details?.expiration_date ?? "").slice(0, 10);
  const type = String(c.details?.contract_type ?? "").toLowerCase();
  if (!Number.isFinite(strike) || strike <= 0 || !expiry || expiry < minExpiryYmd) return null;
  if (type !== "call" && type !== "put") return null;
  return `${expiry}|${strike}|${type}`;
}

/**
 * Closed-form Black-Scholes VANNA per share: ∂²V/∂S∂σ = −φ(d1)·d2/σ.
 * Returns 0 (skip) when inputs are non-finite, T<=0, or σ<=0 — never fabricated.
 * Sign is the SAME for calls and puts (vanna is type-independent); the call/put
 * dealer-sign convention is applied by the caller, mirroring gamma.
 */
function vannaPerShare(spot: number, strike: number, t: number, sigma: number, q = 0): number {
  if (!(spot > 0) || !(strike > 0) || !(t > 0) || !(sigma > 0)) return 0;
  const sqrtT = Math.sqrt(t);
  const r = 0;
  const d1 = (Math.log(spot / strike) + (r - q + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const v = (-normPdf(d1) * d2) / sigma;
  return Number.isFinite(v) ? v : 0;
}

/**
 * Closed-form Black-Scholes CHARM per share (delta decay), full dividend-yield term included.
 *
 * charm = −dDelta/dT (delta decay per unit of calendar time passing, i.e. per year of T =
 * time-to-expiry elapsing). For a CALL, Delta(T) = e^(−qT)·N(d1(T)); differentiating w.r.t. T
 * (chain rule through both the e^(−qT) discount factor and d1(T)) and negating gives:
 *   charm_call = e^(−qT) · ( q·N(d1) − φ(d1)·d1' ),  d1' = (σ²/2 − q)/(σ√T) − d1/(2T)   [r=0]
 * For a PUT, Delta_put(T) = e^(−qT)·(N(d1)−1) = Delta_call(T) − e^(−qT), so:
 *   charm_put = charm_call − q·e^(−qT)
 * At q=0 both collapse to the SAME value (the formula this replaced, φ(d1)·d2/(2T) at r=q=0,
 * kept as a regression test below) — but for q>0 (any real ETF/index dividend yield — SPY/QQQ/IWM
 * are exactly the tickers this codebase already flags as dividend-yield-material for GEX, see
 * gex-depth-validate.mjs's 9.5–21.7% raw BS-vs-provider gaps) call and put charm genuinely
 * DIVERGE. The formula this replaced used the call-shaped expression for BOTH types (comment:
 * "type-independent... like gamma"), which is only true at q=0 — it silently understated call
 * charm (measured ~11% low at q=1.5%, T=0.18y) and used the outright wrong value for puts.
 *
 * Found via CLQ-017 (BLACKOUT Claude<->Cursor cross-exam, 2026-09-05): GEX has a dedicated live
 * provider-vs-closed-form validator; CHARM had neither that (Polygon's greeks don't carry charm —
 * no provider ground truth exists to check against over the wire) nor even a cheap,
 * dependency-free numerical check. Adding the independent finite-difference check
 * (polygon-options-gex.test.ts) is what surfaced this.
 *
 * NUMERICALLY VERIFIED: both charm_call and charm_put match an INDEPENDENT central
 * finite-difference of their own Delta(T) to ~1e-6 relative, across S/K/T/σ/q test points
 * (including q=0, where the new formula must also reproduce the old one's output exactly).
 * Units: per-share charm per UNIT of time in YEARS (ACT/365), matching the year-fraction `t`
 * from yearsToExpiry → reads as delta decay per year. Returns 0 (skip) on non-finite inputs,
 * T<=0, or σ<=0 — SAME guard as vannaPerShare — never fabricated.
 */
function charmPerShare(
  spot: number,
  strike: number,
  t: number,
  sigma: number,
  q = 0,
  type: "call" | "put" = "call"
): number {
  if (!(spot > 0) || !(strike > 0) || !(t > 0) || !(sigma > 0)) return 0;
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (0 - q + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d1prime = (0.5 * sigma * sigma - q) / (sigma * sqrtT) - d1 / (2 * t);
  const discount = Math.exp(-q * t);
  const callCharm = discount * (q * normCdf(d1) - normPdf(d1) * d1prime);
  const c = type === "put" ? callCharm - q * discount : callCharm;
  return Number.isFinite(c) ? c : 0;
}

/**
 * Derive the dealer-gamma regime levels (call wall, put wall, posture, read) from the
 * already-computed per-strike NET gamma totals + spot + flip. Never fabricates: when a
 * level can't be determined it is null and the `read` falls back to a neutral string.
 */
function computeGexRegime(
  strikeTotals: Record<string, number>,
  spot: number,
  flip: number | null,
  maxPain: number | null,
  flipReason?: GammaFlipReason
): { callWall: number | null; putWall: number | null; regime: GexRegime } {
  // SIDE-CONSTRAINED against spot — a call wall must sit at/above spot (resistance) and a put wall
  // at/below it (support). #2417 established this ("a call wall below spot is not a call wall, it is
  // inverted") and wired the OVERLAY producers (WS override, cross-val, horizons) through the
  // constrained `wallsFromStrikeTotals`, but the BASE matrix scan here was left on the unconstrained
  // `gexWallsFromStrikeTotals`. So off-hours (WS idle) and for every non-WS single name (all the
  // time), `gex.call_wall`/`gex.put_wall` could still serve an inverted level. Measured live
  // 2026-08-21: MSFT spot 481.97 served call_wall 480 (resistance $2 BELOW price) while the real
  // overhead wall was 500; AMZN spot 261.64 served 260 vs the real 270. All three callers pass a
  // real spot, so the constraint always applies. `null` is the honest answer when no positive-gamma
  // strike sits above spot — never a wall on the wrong side. This is the fifth producer #2417 missed.
  const { callWall, putWall } = wallsFromStrikeTotals(strikeTotals, spot);

  // Posture + read DELEGATE to the pure builder in gex-cross-validation-core. That module has zero
  // imports, which is what lets `spx-odte-gex-uw-overlay.ts` reuse the identical logic — it cannot
  // import from HERE, because this file imports IT (line 18). Before the split, the overlay
  // recomputed `gex.flip` after replacing the 0DTE column and had no reachable way to rebuild the
  // regime, so it left one describing the pre-overlay book.
  const regime = buildGexRegime({ spot, flip, callWall, putWall, flipReason });

  // Note: maxPain is surfaced as its own field; intentionally not folded into `read`.
  void maxPain;

  return { callWall, putWall, regime };
}

/**
 * Derive the dealer-vanna regime (positive/negative walls, posture, read) from the
 * per-strike NET vanna totals + the matrix total. Never fabricates: missing levels are
 * null and the read falls back to a neutral string.
 *
 * Sign read: net dealer vanna POSITIVE → as IV rises dealers must buy into the move
 * (hedging adds to / reinforces the move); NEGATIVE → dealers fade the move as IV rises.
 * Vanna matters most into OPEX and around vol spikes.
 */
export function computeVexRegime(
  strikeTotals: Record<string, number>,
  total: number
): { posWall: number | null; negWall: number | null; regime: VexRegime } {
  let posWall: number | null = null;
  let negWall: number | null = null;
  let maxPos = 0;
  let maxNeg = 0;
  // Sort ascending by strike before the argmax/argmin scan — same fix, same reasoning, as
  // wallsFromStrikeTotals/kingFromStrikeTotals (gex-cross-validation-core.ts) and
  // topGexPinStrikes (strike-gex-lookup.ts): Object.entries() on a Record<string, number>
  // enumerates integer-index-like keys ("480") in ascending numeric order per spec, but
  // decimal keys ("480.5" — the normal case for SPX/SPY's half-dollar-wide chain) in
  // INSERTION order instead, which depends on how the caller happened to build the object
  // (buildGexHeatmapUncached's buildMetric inserts strikes descending;
  // buildGexHeatmapFromUwStrikeExposures inserts in whatever order its upstream UW rows
  // arrive — a different order for the identical strike set). So on an exact vanna tie
  // between two strikes, the un-sorted `v > maxPos` / `v < maxNeg` strict-comparison scan
  // resolved to whichever strike happened to be enumerated first — not a function of the
  // actual vanna data — and this function's posWall/negWall are published directly as
  // vex.pos_wall/vex.neg_wall (served to the UI's VEX panel and every API consumer), so a
  // tie could flicker between two strikes across rebuilds purely from incidental key order.
  // Sorting first makes a tie deterministically keep the LOWER strike, always.
  const sortedEntries = Object.entries(strikeTotals).sort(
    ([sa], [sb]) => Number(sa) - Number(sb)
  );
  for (const [s, v] of sortedEntries) {
    const strike = Number(s);
    if (!Number.isFinite(strike) || !Number.isFinite(v)) continue;
    if (v > maxPos) {
      maxPos = v;
      posWall = strike;
    }
    if (v < maxNeg) {
      maxNeg = v;
      negWall = strike;
    }
  }

  const posture: "positive" | "negative" | null =
    Number.isFinite(total) && total !== 0 ? (total > 0 ? "positive" : "negative") : null;

  let read: string;
  if (posture == null) {
    read = "Net vanna ~flat — dealer hedging is broadly insensitive to IV shifts here; little vol-driven flow to expect.";
  } else if (posture === "positive") {
    read = "Net vanna positive — dealer hedging ADDS to moves as IV rises (and fades them as IV falls); matters into OPEX / vol spikes.";
  } else {
    read = "Net vanna negative — dealers FADE moves as IV rises (cushioning) and lean into them as IV falls; watch into OPEX / vol spikes.";
  }

  return { posWall, negWall, regime: { posture, read } };
}

/**
 * Derive the dealer-DELTA regime (posture + plain read) from the net dealer dollar-delta total.
 * Never fabricates: a ~flat / undeterminable total → posture null + neutral read.
 *
 * Directional convention (get this right): net dealer delta POSITIVE → dealers net LONG delta →
 * to stay hedged they SELL rallies / BUY dips → mean-reverting → STABILIZING. NEGATIVE → dealers
 * net SHORT delta → BUY rallies / SELL dips → trend-amplifying → DESTABILIZING.
 */
function computeDexRegime(total: number): DexRegime {
  const posture: "long" | "short" | null =
    Number.isFinite(total) && total !== 0 ? (total > 0 ? "long" : "short") : null;

  let read: string;
  if (posture == null) {
    read = "Net dealer delta ~flat — little directional hedging pressure; neither stabilizing nor amplifying.";
  } else if (posture === "long") {
    read = "Net dealer delta positive (dealers net LONG delta) — they SELL rallies and BUY dips to stay hedged → mean-reverting, STABILIZING.";
  } else {
    read = "Net dealer delta negative (dealers net SHORT delta) — they BUY rallies and SELL dips to stay hedged → trend-amplifying, DESTABILIZING.";
  }
  return { posture, read };
}

/**
 * Derive the dealer-CHARM regime (posture + plain pinning read) from the net dealer dollar-charm
 * total. Charm is the passive delta-decay flow that GROWS as expiry nears — the engine of
 * pre-OPEX and end-of-day pinning toward heavy-OI strikes. Never fabricates: ~flat → null + neutral.
 *
 * Direction (get this right — same dealer sign convention as computeDexRegime, calls +1/puts -1):
 * charm = ∂Δ/∂t, so a POSITIVE total means the dealer book's assumed delta INCREASES as time
 * passes → dealers must SELL stock to stay hedged → DOWNWARD pressure. NEGATIVE → delta
 * decreases → dealers must BUY → UPWARD pressure. (Independently corroborated against
 * published dealer-charm-exposure methodology, e.g. "positive CHEX → dealers sell shares daily,
 * a headwind.") The read text below was previously backwards (positive said "pins upward").
 */
export function computeCharmRegime(total: number): CharmRegime {
  const posture: "positive" | "negative" | null =
    Number.isFinite(total) && total !== 0 ? (total > 0 ? "positive" : "negative") : null;

  let read: string;
  if (posture == null) {
    read = "Net charm ~flat — minimal delta-decay flow; little time-driven pinning pressure expected.";
  } else if (posture === "positive") {
    read = "Net charm positive — as expiry nears, delta decay pushes dealer hedging that DRAGS price downward toward heavy strikes; strongest pre-OPEX and into the close.";
  } else {
    read = "Net charm negative — delta decay pushes dealer hedging that PINS price upward toward heavy strikes as expiry nears; strongest pre-OPEX and into the close.";
  }
  return { posture, read };
}

/**
 * Resolve a user-supplied ticker to its Polygon/Massive options-chain & quote root.
 * Index tickers live under an `I:` index underlying; equities/ETFs are used directly.
 * Input is uppercased/normalized. Unknown symbols pass through untouched (best-effort).
 */
const INDEX_ROOTS: Record<string, string> = {
  SPX: "I:SPX",
  NDX: "I:NDX",
  RUT: "I:RUT",
  VIX: "I:VIX",
};

const OPTIONS_ROOT_CHARSET_RE = /^[A-Z0-9.]{1,20}$/;

/**
 * `ticker` is untrusted, user-supplied input on every /api/market/gex-* route (query param, at
 * most uppercased before reaching here) and `optionsRoot` becomes a URL PATH segment in every
 * downstream Polygon chain fetch (fetchHeatmapBand, fetchPolygonOiByExpiry,
 * fetchPolygonIvTermStructure — all splice it into `/v3/.../${optionsRoot}?...` via template
 * literal, not URL-encoded).
 *
 * Validates against an allowlist charset and REJECTS (returns "") anything that doesn't already
 * conform, rather than stripping bad characters and passing the mangled remainder through. A
 * strip-then-pass-through version of this function was flagged by CodeQL as a request-forgery
 * sink and — critically — REMAINED flagged as a live critical alert after shipping, because
 * CodeQL's taint tracking doesn't treat `String.replace()` as clearing taint (it's a value
 * transform, not a validating guard). A `RegExp.test()` guard with a hardcoded fallback on the
 * failing branch is the pattern its sanitizer-guard recognition is built for, and it's strictly
 * safer besides: a malformed ticker now fails closed (empty path segment → clean 404/miss
 * upstream) instead of reaching Polygon with attacker-influenced-but-mangled content.
 */
export function resolveOptionsRoot(ticker: string): { root: string; optionsRoot: string } {
  const upper = String(ticker ?? "").trim().toUpperCase();
  const root = OPTIONS_ROOT_CHARSET_RE.test(upper) ? upper : "";
  const optionsRoot = INDEX_ROOTS[root] ?? root;
  return { root, optionsRoot };
}

/**
 * How long a live Polygon WS index tick (I:SPX, I:VIX) stays preferred over the DELAYED REST
 * indices snapshot when resolving the GEX/positioning spot. Mirrors spx-desk's INDEX_STORE_STALE_MS
 * intent: the index aggregate ticks are naturally sparse on quiet tape, and the REST `/v3/snapshot/
 * indices` is a delayed snapshot — so a 30-120s-old REAL WS print is far fresher than the REST one.
 * Env-tunable (shares the desk's knob so they stay aligned); defaults to 120s.
 */
const GEX_INDEX_WS_STALE_MS = (() => {
  const raw = process.env.SPX_INDEX_WS_STALE_SEC?.trim();
  const sec = raw ? Number(raw) : 120;
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 120_000;
})();

/** Ordinary clock skew — a future WS `updatedAt` must not read as infinitely fresh. */
const GEX_WS_FUTURE_TOLERANCE_MS = 5_000;

function gexWsTickFresh(updatedAt: number, now = Date.now()): boolean {
  const ageMs = now - updatedAt;
  return ageMs >= -GEX_WS_FUTURE_TOLERANCE_MS && Math.max(0, ageMs) < GEX_INDEX_WS_STALE_MS;
}

/**
 * Best-effort live WS spot for an index options root (only I:SPX / I:VIX are on the indices socket).
 *
 * FRESHNESS FIX: the GEX matrix + positioning spot otherwise came from the DELAYED REST indices
 * snapshot, so the SPX "spot" the Heat Maps / gex-positioning surface lagged the live underlying
 * (and the desk header, which already prefers the WS price via mergeWsIndexSnapshots) by a couple
 * of points even right after a warm. Reading the same in-process `indexStore` the desk reads aligns
 * the GEX spot with the live desk price from ONE shared source — no extra upstream call.
 *
 * Returns null (→ caller falls back to REST) unless the WS tick is present, fresh (within
 * GEX_INDEX_WS_STALE_MS), and > 0. The change% is taken from the WS entry ONLY when its session
 * anchor is REST-seeded/authoritative (open_source === "rest"); on a mid-session cold start where
 * the anchor is still a raw boot-time bar open ("ws-bar") the WS change% is wrong, so we report
 * null there and let the caller keep the authoritative REST change% — identical to the desk's
 * mergeWsIndexSnapshots guard. Entirely best-effort: any import/read error → null (REST path).
 */
async function liveWsIndexSpot(
  root: string,
  now = Date.now()
): Promise<{ price: number; change_pct: number | null } | null> {
  try {
    const { indexStore } = await import("../ws/polygon-socket");
    const ws = indexStore[root];
    if (!ws || !(ws.price > 0) || !ws.updatedAt) return null;
    if (!gexWsTickFresh(ws.updatedAt, now)) return null;
    const changeAuthoritative = ws.open_source === "rest";
    return {
      price: ws.price,
      change_pct: changeAuthoritative && Number.isFinite(ws.change_pct) ? ws.change_pct : null,
    };
  } catch {
    return null;
  }
}

/**
 * Live WS stock spot — reads from the stock-candle-store fed by the stocks WS A.* subscription.
 * Returns null when no fresh tick exists.
 */
async function liveWsStockSpot(
  ticker: string,
  now = Date.now()
): Promise<{ price: number } | null> {
  try {
    const { getStockLiveCandle } = await import("../ws/stock-candle-store");
    const snap = getStockLiveCandle(ticker);
    if (!snap.current || !(snap.current.close > 0)) return null;
    if (!snap.updatedAt || !gexWsTickFresh(snap.updatedAt, now)) return null;
    return { price: snap.current.close };
  } catch {
    return null;
  }
}

/**
 * Resolve the underlying SPOT for an options root, choosing the correct snapshot endpoint.
 *
 * CRITICAL: index roots (`I:SPX`, `I:NDX`, …) are NOT on the stocks-snapshot endpoint —
 * `fetchStockSnapshot("I:SPX")` returns no row → spot 0 → an empty matrix for SPX/NDX/RUT/VIX
 * (the flagship "live header price, dead matrix" break). Index roots must go through the
 * indices snapshot (`fetchIndexSnapshot`), exactly as the quote route does. Equities/ETFs
 * use the stocks snapshot. Both snapshots share the `{ price, change_pct }` shape, so this
 * normalizes to that single shape every caller in this file expects. Null when unavailable —
 * never fabricated.
 *
 * FRESHNESS: for index roots on the live indices WS (I:SPX / I:VIX) we PREFER the in-process
 * `indexStore` tick when it's fresh — the SAME live price the SPX desk header shows — so the GEX
 * spot no longer lags the underlying by the REST-snapshot delay. The REST snapshot is still fetched
 * (it provides the authoritative day change% and is the fallback when the WS tick is stale/absent);
 * we only overlay the fresher WS PRICE on top of it.
 */
async function fetchSpotFromPrevBar(
  symbol: string
): Promise<{ price: number; change_pct: null } | null> {
  try {
    const { fetchPreviousDayBar } = await import("./polygon-largo");
    // Last-resort previous-session close — not a live quote. Allow ISR on routes (homepage
    // `revalidate = 3600`) that hit this path when WS + snapshot are down; `no-store` here
    // was forcing fully dynamic renders (FINDINGS 2026-08-30 homepage ISR).
    const bar = await fetchPreviousDayBar(symbol, { next: { revalidate: 3600 } });
    if (!bar || !(bar.c > 0)) return null;
    // Prior close is not today's session change — never fabricate 0%.
    return { price: bar.c, change_pct: null };
  } catch {
    return null;
  }
}

/**
 * Last-resort spot when live WS + snapshot endpoints are unavailable (plan-gated 403 on
 * snapshot routes while aggs prev-bar remains on-plan). A prior-session close enables the
 * GEX matrix to build instead of emptyHeatmap(spot:0).
 */
async function resolveSpotSnapshotLastResort(
  optionsRoot: string,
  isIndex: boolean
): Promise<{ price: number; change_pct: number | null; source: "prev_bar" | "synthetic" } | null> {
  if (isIndex) {
    // I:SPX prev is often plan-gated; SPY prev × 10 tracks within ~0.4% (data-integrity C4).
    if (optionsRoot === "I:SPX") {
      const spy = await fetchSpotFromPrevBar("SPY");
      if (spy) return { price: spy.price * 10, change_pct: spy.change_pct, source: "prev_bar" };
    }
    const prevBar = await fetchSpotFromPrevBar(optionsRoot);
    if (prevBar) return { ...prevBar, source: "prev_bar" };
  } else {
    const prevBar = await fetchSpotFromPrevBar(optionsRoot);
    if (prevBar) return { ...prevBar, source: "prev_bar" };
  }
  return null;
}

/**
 * Index REST snapshots roll `previous_close` forward to equal `close` after the cash session,
 * so `session.change_percent` reads 0% while SPY/QQQ still carry the last session's move.
 * Rebase from an explicit prev_close when possible; for I:SPX fall back to SPY's session %.
 */
async function resolveIndexRestChangePct(
  optionsRoot: string,
  price: number,
  snap: { price?: number; prev_close?: number | null; change_pct?: number | null } | null,
  reported: number | null,
): Promise<number | null> {
  if (reported != null && Number.isFinite(reported) && reported !== 0) return reported;

  const rebased = rebaseChangePct(price, snap);
  if (rebased != null && rebased !== 0) return rebased;

  const root = optionsRoot.toUpperCase();
  if (root === "I:SPX" || root === "SPX") {
    const spy = await fetchStockSnapshot("SPY").catch(() => null);
    if (spy?.change_pct != null && Number.isFinite(spy.change_pct) && spy.change_pct !== 0) {
      return spy.change_pct;
    }
  }

  const prevBar = await fetchSpotFromPrevBar(root.startsWith("I:") ? root : optionsRoot);
  if (prevBar?.change_pct != null && Number.isFinite(prevBar.change_pct) && prevBar.change_pct !== 0) {
    return prevBar.change_pct;
  }

  // Index REST often reports 0% after the close when prev_close rolled forward — treat as unknown.
  return reported === 0 ? null : reported;
}

async function resolveSpotSnapshot(
  optionsRoot: string
): Promise<{ price: number; change_pct: number | null; source: "ws" | "redis_cluster" | "rest" | "prev_bar" | "synthetic" } | null> {
  const root = optionsRoot.toUpperCase();
  const isIndex = root.startsWith("I:") || Object.values(INDEX_ROOTS).includes(root);

  // --- WS-first: try the live candle store BEFORE any REST call ---
  // Stocks WS A.* and indices WS both feed into candle stores with sub-second updates.
  // Use the WS price as primary; fall through to REST only when WS has no fresh tick.
  if (isIndex) {
    const ws = await liveWsIndexSpot(root);
    if (ws) {
      // REST still needed for change_pct when the WS doesn't carry it authoritatively.
      //
      // When it doesn't, REBASE rather than pass the snapshot's percentage through: the WS price
      // and the REST percentage are sampled at different instants, so pairing them serves a spot
      // whose two halves disagree. rebaseChangePct re-measures against the snapshot's own
      // prior-session close; it returns null only when that reference can't be recovered, in which
      // case the snapshot's own (stale but real) percentage is still better than a manufactured 0.
      const restSnap = await fetchIndexSnapshot(root).catch(() => null);
      return {
        price: ws.price,
        change_pct: ws.change_pct ?? rebaseChangePct(ws.price, restSnap) ?? restSnap?.change_pct ?? null,
        source: "ws",
      };
    }
    // Cross-replica fallback: ingest leader writes indexStore → Redis every ~1s. Web-tier
    // cache readers (heatmap-warm, getGexPositioning) must not return spot 0 when the
    // leader is live but this replica has no local WS tick.
    const { readClusterIndexSpot } = await import("../ws/socket-cluster-health");
    const cluster = await readClusterIndexSpot(root, GEX_INDEX_WS_STALE_MS);
    if (cluster) {
      return { ...cluster, source: "redis_cluster" };
    }
  } else {
    const ws = await liveWsStockSpot(root);
    // Guard: never accept a non-positive WS print as "resolved" — that used to short-circuit
    // REST and feed emptyHeatmap(spot:0) → Thermal SPY column "0.00 / No matrix yet".
    if (ws && ws.price > 0) {
      // Same rebase as the index branch above: the stock snapshot carries prev_close, so the
      // percentage is re-measured against the WS price rather than paired with it from a
      // different instant.
      const restSnap = await fetchStockSnapshot(root).catch(() => null);
      return {
        price: ws.price,
        change_pct: rebaseChangePct(ws.price, restSnap) ?? restSnap?.change_pct ?? null,
        source: "ws",
      };
    }
  }

  // Fallback: REST snapshot (Polygon unlimited, no rate-limit concern).
  const snap = isIndex
    ? await fetchIndexSnapshot(root).catch(() => null)
    : await fetchStockSnapshot(root).catch(() => null);
  const restPrice = snap && snap.price > 0 ? snap.price : 0;
  if (restPrice > 0) {
    let changePct = snap?.change_pct ?? null;
    if (isIndex) {
      changePct = await resolveIndexRestChangePct(root, restPrice, snap, changePct);
    }
    return { price: restPrice, change_pct: changePct, source: "rest" };
  }
  const prevBar = await resolveSpotSnapshotLastResort(root, isIndex);
  if (prevBar && prevBar.price > 0) return prevBar;

  // Last resort: UW stock-state (Polygon 403 / circuit-open must not blank the GEX matrix).
  const { resolveSpotFromUwStockState } = await import("./spot-fallback");
  const uw = await resolveSpotFromUwStockState(optionsRoot, Date.now());
  if (uw && uw.price > 0) return { ...uw, source: "synthetic" };

  return null;
}

const GEX_HEATMAP_CACHE_PREFIX = "gex-heatmap";
/**
 * How many NEAR-TERM expiries (the nearest dailies/weeklies, ascending) the matrix keeps. Raised
 * from 8 → 15 so Thermal shows a dense, premium-grade term-structure grid. The far-dated monthly/
 * quarterly columns are ADDED to this block (never replace it).
 */
const NEAR_TERM_EXPIRY_COUNT = 15;
/** In-memory mirror of the Redis matrix so co-located requests skip Redis too. */
const cachedHeatmaps = new Map<string, { at: number; data: GexHeatmap }>();

/**
 * Single-flight guard for the matrix BUILD (cache-miss compute), keyed by cacheKey. Without it a
 * cold preset under organic burst (or the warm cron racing a user GET) fires N concurrent
 * resolveSpotSnapshot + fetchHeatmapBand chains for the SAME ticker — N× the upstream cost for
 * one shared result. Concurrent callers that miss the cache AWAIT the in-flight build and read its
 * result. Mirrors the coalescedInflight pattern in uw-rate-limiter. The entry is always cleared in
 * a finally so a thrown build can't wedge the key. A forceRefresh build is NOT coalesced onto a
 * normal in-flight build (it intentionally bypasses cache), but concurrent forceRefresh callers on
 * the same key DO share one build.
 */
const heatmapInflight = new Map<string, Promise<GexHeatmap | null>>();
/** Cross-replica build lock TTL — bounds herd when N ECS tasks miss cache together (CQ-112). */
const HEATMAP_CLUSTER_BUILD_LOCK_SEC = 180;

/** When another replica holds the cluster build lock, poll shared cache for its result. */
async function pollPeerHeatmapCache(
  cacheKey: string,
  now: number,
  ttlMs: number,
  budgetMs: number
): Promise<GexHeatmap | null> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    const mem = cachedHeatmaps.get(cacheKey);
    if (mem && gexHeatmapCacheEntryWithinTtl(mem.at, now, ttlMs)) {
      return mem.data;
    }
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      const redisHit = await sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey);
      if (redisHit && gexHeatmapCacheEntryWithinTtl(redisHit.at, now, ttlMs)) {
        setCachedHeatmap(cacheKey, redisHit);
        return redisHit.data;
      }
    } catch {
      /* redis optional */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/** Per-replica last usable matrix — handoff when Redis + inflight are both cold. */
const lastGoodHeatmapLocal = new Map<string, GexHeatmap>();

/** True when the matrix still carries an expiry column strictly before today's ET date. */
export function heatmapHasPastExpiries(hm: GexHeatmap, todayYmd: string): boolean {
  return (hm.expiries ?? []).some((e) => e < todayYmd);
}

/**
 * Drop expired expiry columns from a served heatmap and re-derive near-term structural levels.
 * Fresh builds already filter `expiry < today` at ingest; this guards the SWR stale path across
 * the ET date rollover (a matrix built at 23:59 can still be cached up to GEX_HEATMAP_MAX_STALE_SEC).
 * Returns null when no live expiries remain (caller should rebuild).
 */
export function prunePastExpiriesFromHeatmap(hm: GexHeatmap, todayYmd: string): GexHeatmap | null {
  if (!heatmapHasPastExpiries(hm, todayYmd)) return hm;

  const expiries = (hm.expiries ?? []).filter((e) => e >= todayYmd);
  if (expiries.length === 0) return null;

  const nearKeep = (hm.near_term_expiries ?? expiries).filter((e) => e >= todayYmd);
  const nearTermKeep = new Set(nearKeep.length > 0 ? nearKeep : expiries);

  function pruneMetricCells(cells: Record<string, Record<string, number>> | undefined): {
    cells: Record<string, Record<string, number>>;
    strikeTotals: Record<string, number>;
    total: number;
  } {
    const outCells: Record<string, Record<string, number>> = {};
    const strikeTotals: Record<string, number> = {};
    let total = 0;
    for (const [strike, row] of Object.entries(cells ?? {})) {
      const prunedRow: Record<string, number> = {};
      let nearSum = 0;
      for (const [expiry, val] of Object.entries(row)) {
        if (expiry < todayYmd) continue;
        prunedRow[expiry] = val;
        if (nearTermKeep.has(expiry)) nearSum += val;
      }
      if (Object.keys(prunedRow).length === 0) continue;
      outCells[strike] = prunedRow;
      if (nearSum !== 0) {
        strikeTotals[strike] = nearSum;
        total += nearSum;
      }
    }
    return { cells: outCells, strikeTotals, total };
  }

  const gexPruned = pruneMetricCells(hm.gex.cells);
  const vexPruned = pruneMetricCells(hm.vex.cells);
  const dexPruned = hm.dex ? pruneMetricCells(hm.dex.cells) : null;
  const charmPruned = hm.charm ? pruneMetricCells(hm.charm.cells) : null;

  const gexFlipDetail = cumulativeGammaFlipDetail(gexPruned.strikeTotals, hm.spot);
  const gexFlip = gexFlipDetail.flip;
  const { callWall, putWall, regime: gexRegime } = computeGexRegime(
    gexPruned.strikeTotals,
    hm.spot,
    gexFlip,
    hm.max_pain,
    gexFlipDetail.reason
  );

  const vexFlip = computeZeroGammaFlip(vexPruned.strikeTotals, hm.spot);
  const { posWall, negWall, regime: vexRegime } = computeVexRegime(
    vexPruned.strikeTotals,
    vexPruned.total
  );

  const finalStrikes = Array.from(
    new Set([
      ...Object.keys(gexPruned.cells),
      ...Object.keys(vexPruned.cells),
      ...(dexPruned ? Object.keys(dexPruned.cells) : []),
      ...(charmPruned ? Object.keys(charmPruned.cells) : []),
    ])
  )
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => b - a);

  // The depth ladder CANNOT be pruned in place and must not be carried through. It was built by
  // repricing the chain against the pre-rollover near-term expiry set, so after that set changes it
  // describes a book that no longer exists — and unlike the cells, it holds no per-expiry breakdown
  // to prune, only the collapsed result. Rebuilding needs the raw contracts (with IV), which a
  // served payload does not carry. So drop it: the view reports the ladder as unavailable until the
  // next fresh build, which is honest, where a silently stale ladder would not be.
  const { depth: _staleDepth, ...hmWithoutDepth } = hm;

  // Max pain per expiry CAN be pruned in place, unlike the depth ladder above: each entry answers a
  // question about ONE settlement date from that expiry's own OI, so a surviving expiry's value is
  // unaffected by which other expiries dropped off. Carrying the map through untouched would leave
  // already-settled expiries in it, and the panel's expiry picker reads its keys.
  const prunedMaxPainByExpiry = hm.max_pain_by_expiry
    ? Object.fromEntries(
        Object.entries(hm.max_pain_by_expiry).filter(([e]) => expiries.includes(e))
      )
    : undefined;

  return {
    ...hmWithoutDepth,
    ...(prunedMaxPainByExpiry ? { max_pain_by_expiry: prunedMaxPainByExpiry } : {}),
    expiries,
    near_term_expiries:
      nearKeep.length > 0 ? nearKeep : expiries.slice(0, NEAR_TERM_EXPIRY_COUNT),
    strikes: finalStrikes,
    gex: {
      ...hm.gex,
      cells: gexPruned.cells,
      strike_totals: gexPruned.strikeTotals,
      total: gexPruned.total,
      flip: gexFlip,
      flip_reason: gexFlipDetail.reason,
      call_wall: callWall,
      put_wall: putWall,
      // Built from the PRUNED cells the payload actually ships, so the horizons can never describe
      // a book the member is not being served. `todayEtYmd()` is the session the DTE is counted
      // from — a horizon is meaningless without the day it is relative to.
      walls_by_horizon: wallsByHorizon(gexPruned.cells, todayEtYmd(), hm.spot),
      regime: gexRegime,
    },
    vex: {
      ...hm.vex,
      cells: vexPruned.cells,
      strike_totals: vexPruned.strikeTotals,
      total: vexPruned.total,
      flip: vexFlip,
      pos_wall: posWall,
      neg_wall: negWall,
      regime: vexRegime,
    },
    ...(dexPruned && hm.dex
      ? {
          dex: {
            ...hm.dex,
            cells: dexPruned.cells,
            strike_totals: dexPruned.strikeTotals,
            total: dexPruned.total,
            zero_level: computeZeroGammaFlip(dexPruned.strikeTotals, hm.spot),
            regime: computeDexRegime(dexPruned.total),
          },
        }
      : {}),
    ...(charmPruned && hm.charm
      ? {
          charm: {
            ...hm.charm,
            cells: charmPruned.cells,
            strike_totals: charmPruned.strikeTotals,
            total: charmPruned.total,
            zero_level: computeZeroGammaFlip(charmPruned.strikeTotals, hm.spot),
            regime: computeCharmRegime(charmPruned.total),
          },
        }
      : {}),
  };
}

function rememberGoodHeatmap(cacheKey: string, data: GexHeatmap | null): GexHeatmap | null {
  if (!data) return null;
  const pruned = prunePastExpiriesFromHeatmap(data, todayEtYmd());
  if (!pruned) return null;
  if (pruned.spot > 0 && pruned.strikes.length > 0) {
    lastGoodHeatmapLocal.set(cacheKey, pruned);
  }
  return pruned;
}

/** Redis read cap for stale handoff — an uncapped get here blocked members for ~120s (ALB 504). */
const HEATMAP_REDIS_HANDOFF_CAP_MS = 500;

async function readHeatmapRedisEntry(
  cacheKey: string
): Promise<{ at: number; data: GexHeatmap } | null> {
  try {
    const { sharedCacheGet } = await import("../shared-cache");
    return await Promise.race([
      sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), HEATMAP_REDIS_HANDOFF_CAP_MS)),
    ]);
  } catch {
    return null;
  }
}

/** Stamp overlay failure on a matrix copy — never return an unmarked un-overlaid SPX book. */
function markSpxOdteOverlayFailed(hm: GexHeatmap, reason: SpxOdteOverlayState["reason"]): GexHeatmap {
  return {
    ...hm,
    gex: {
      ...hm.gex,
      odte_overlay: { applied: false, reason },
    },
  };
}

/** Prune + SPX 0DTE UW overlay so served King/net sign matches the cross-provider oracle. */
async function finalizeHeatmapForServe(
  cacheKey: string,
  data: GexHeatmap | null
): Promise<GexHeatmap | null> {
  const pruned = rememberGoodHeatmap(cacheKey, data);
  if (!pruned || pruned.underlying !== "SPX") return pruned;
  const overlayMs = gexHeatmapOverlayMaxMs();
  try {
    return await Promise.race([
      applySpxOdteGexUwOverlay(pruned),
      new Promise<GexHeatmap>((resolve) => {
        setTimeout(() => resolve(markSpxOdteOverlayFailed(pruned, "overlay_timeout")), overlayMs);
      }),
    ]);
  } catch {
    return markSpxOdteOverlayFailed(pruned, "ladder_unavailable");
  }
}

/** Resolve stale handoff for block-cap timeout — must stay fast (no uncapped Redis / overlay). */
async function resolveHeatmapStaleHandoff(
  cacheKey: string,
  mem: { at: number; data: GexHeatmap } | undefined,
  redisHit: { at: number; data: GexHeatmap } | null,
  now: number
): Promise<GexHeatmap | null> {
  let handoff = pickStaleHeatmapForHandoff(mem, redisHit, now);
  if (!handoff) {
    const mem2 = cachedHeatmaps.get(cacheKey);
    let redis2 = redisHit;
    if (!mem2 && !redis2) {
      redis2 = await readHeatmapRedisEntry(cacheKey);
    }
    handoff = pickStaleHeatmapForHandoff(mem2, redis2, Date.now());
  }
  const served = handoff ?? lastGoodHeatmapLocal.get(cacheKey) ?? null;
  return finalizeHeatmapForServe(cacheKey, served);
}

// Bound the ticker dimension so an unusual spread of (garbage) tickers can't leak
// memory. Insertion-order LRU + delete-oldest eviction, same pattern as
// server-cache.ts:setStoreEntry / shared-cache.ts:setMemoryEntry. TTL/semantics
// are unchanged — this only caps how many distinct keys can live at once.
const MAX_HEATMAP_CACHE = 500;
function setCachedHeatmap(key: string, entry: { at: number; data: GexHeatmap }): void {
  cachedHeatmaps.delete(key); // re-insert → most-recently-used position
  while (cachedHeatmaps.size >= MAX_HEATMAP_CACHE) {
    const oldest = cachedHeatmaps.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    cachedHeatmaps.delete(oldest);
  }
  cachedHeatmaps.set(key, entry);
}

/**
 * Boot-time / warm-path ONLY: hydrate the in-memory mirror from Redis without triggering
 * a Polygon chain build. Cold ECS replicas must not fire 11 concurrent matrix builds on
 * `/api/ready` — that OOMs the web tier and wedges the first member poll behind 30s+ builds.
 */
export async function seedGexHeatmapFromRedis(underlying: string): Promise<void> {
  const { root } = resolveOptionsRoot(underlying);
  if (!root) return;
  const cacheKey = `${GEX_HEATMAP_CACHE_PREFIX}:${root}`;
  if (cachedHeatmaps.has(cacheKey)) return;
  try {
    const { sharedCacheGet } = await import("../shared-cache");
    const hit = await Promise.race([
      sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    if (hit) setCachedHeatmap(cacheKey, hit);
  } catch {
    /* redis optional */
  }
}

function gexHeatmapCacheMs(): number {
  const sec = Number(process.env.GEX_HEATMAP_CACHE_SEC ?? 5);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 5_000;
}

/** SPX Slayer / desk hot path — same 5s TTL as the global default now. */
function gexHeatmapCacheMsFor(root: string): number {
  if (root === "SPX") {
    const sec = Number(process.env.SPX_GEX_HEATMAP_CACHE_SEC ?? 5);
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 5_000;
  }
  return gexHeatmapCacheMs();
}

/**
 * Max age of a matrix entry we'll still SERVE while refreshing in the background.
 * Covers the heatmap-warm cron gap so a cold replica or TTL-boundary miss returns the
 * last good matrix instantly instead of blocking 20–35s on a chain rebuild. Always
 * enabled — including preset fast-move — so a cache miss never forces every member GET
 * to block on a full chain rebuild
 * (live-caught 2026-07-06: SPX /gex-heatmap 502 + dashboard matrix stuck loading).
 */
function gexHeatmapMaxStaleMs(): number {
  const sec = Number(process.env.GEX_HEATMAP_MAX_STALE_SEC ?? 90);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 90_000;
}

/** Redis key TTL must cover the SWR window — a 5s Redis TTL evicted cross-replica stale copies. */
function gexHeatmapRedisTtlSec(): number {
  return Math.max(1, Math.ceil(gexHeatmapMaxStaleMs() / 1000));
}

/**
 * Global cap on CONCURRENT detached background rebuilds this stale-while-revalidate branch may
 * start at once, across EVERY ticker and EVERY caller — not per-ticker (heatmapInflight already
 * dedupes that) and not per-caller (heatmap-warm's own `runPolygonPool(8)` loop only bounds how
 * many of its AWAITED `fetchGexHeatmap()` calls are in flight; a call that resolves via THIS
 * branch returns almost instantly with the stale payload, freeing that pool slot immediately
 * while the real rebuild below keeps running detached and un-pooled).
 *
 * ROOT CAUSE (measured live 2026-10-15): heatmap-warm's real full-sweep cadence (46-209s
 * measured, p50=46.5s/p90=81.1s/p99=181.1s/max=209.2s — see RTH_WRITER_HEAL_AFTER_MIN's doc
 * comment in rth-warm-leader-logic.ts) vastly exceeds this file's own 5s per-ticker TTL
 * (gexHeatmapCacheMs) but mostly stays under the 90s max-stale ceiling (gexHeatmapMaxStaleMs) —
 * so on nearly every single pass, most of the shared ~100-ticker universe lands in the "stale but
 * within maxStaleMs" bucket below, and EACH ONE independently fired an uncapped, unlocked detached
 * rebuild: no `runPolygonPool` bound and no `sharedCacheSetNx` cross-replica lock apply here — both
 * guard only the fully-cold branch further down in `fetchGexHeatmap`, added for THAT branch by the
 * 2026-10-08 concurrency fix (see heatmap-warm/route.ts's own "CONCURRENCY (fixed 2026-10-08)"
 * comment), which never covered this one. A single rth-warm-leader backup dispatch of
 * `heatmap-warm` at 11:00:23 UTC that day logged 100+ "[polygon-gex] full-chain escalation
 * ADOPTED" lines across dozens of unrelated tickers within ~4 minutes, time-correlated with a
 * 79.5s ALB TargetResponseTime Max / 6.43s AVERAGE spike at 11:01 UTC — the same "full-chain
 * escalation stalls an unrelated request on the same replica" mechanism already documented for
 * the Vector `/universe` and boot-warm paths, firing through this THIRD, previously-uncapped
 * entry point.
 *
 * Capping here is safe precisely because the stale-while-revalidate contract is "never block the
 * caller, serve what we have" either way: skipping a refresh this cycle only means the SAME
 * (still-under-90s) stale data keeps being served a little longer — the very next caller (this
 * cron's own next tick, at most ~60-81s away, or any other reader of the same ticker) retries once
 * a slot frees up. `heatmapInflight.size` is already a live, accurate, process-wide count of every
 * build currently in flight (both this branch and the cold-build branch insert into the same map),
 * so no new tracking structure is needed — just a check before adding to it.
 */
function heatmapMaxConcurrentBuilds(): number {
  const n = Number(process.env.GEX_HEATMAP_MAX_CONCURRENT_BUILDS ?? 8);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : 8;
}

/** Pure so the cap decision is unit-testable without a network or a fake clock. */
export function shouldStartHeatmapBackgroundRebuild(
  inflightCount: number,
  cap: number = heatmapMaxConcurrentBuilds()
): boolean {
  return inflightCount < cap;
}

/** Serve an expired matrix immediately and kick off a background rebuild (single-flight, capped). */
function tryStaleWhileRevalidateHeatmap(
  cacheKey: string,
  root: string,
  optionsRoot: string,
  now: number,
  ttlMs: number,
  baseTtlMs: number,
  mem: { at: number; data: GexHeatmap } | undefined,
  redisHit: { at: number; data: GexHeatmap } | null
): GexHeatmap | null {
  const maxStaleMs = gexHeatmapMaxStaleMs();
  let best: { at: number; data: GexHeatmap } | null = null;
  for (const entry of [mem, redisHit]) {
    if (!entry) continue;
    const age = now - entry.at;
    if (age >= ttlMs && age < maxStaleMs && (!best || entry.at > best.at)) {
      best = entry;
    }
  }
  if (!best) return null;

  if (
    !heatmapInflight.has(cacheKey) &&
    shouldStartHeatmapBackgroundRebuild(heatmapInflight.size)
  ) {
    const build = buildGexHeatmapUncached(root, optionsRoot, cacheKey, now, baseTtlMs).finally(() => {
      heatmapInflight.delete(cacheKey);
    });
    heatmapInflight.set(cacheKey, build);
    void build.catch(() => {
      /* stale already returned — background refresh failure is non-fatal */
    });
  }
  // else: at the concurrency cap — serve the stale data without refreshing this cycle; the next
  // caller retries once a slot frees up (see heatmapMaxConcurrentBuilds's doc comment above).

  if (redisHit && (!mem || redisHit.at >= mem.at)) {
    setCachedHeatmap(cacheKey, redisHit);
  }
  return best.data;
}

/** Best cached matrix for never-block handoff — prefers entries within maxStaleMs, else any cached copy. */
function pickStaleHeatmapForHandoff(
  mem: { at: number; data: GexHeatmap } | undefined,
  redisHit: { at: number; data: GexHeatmap } | null,
  now: number
): GexHeatmap | null {
  const maxStaleMs = gexHeatmapMaxStaleMs();
  let withinStale: { at: number; data: GexHeatmap } | null = null;
  let any: { at: number; data: GexHeatmap } | null = null;
  for (const entry of [mem, redisHit]) {
    if (!entry) continue;
    if (gexHeatmapCacheEntryWithinTtl(entry.at, now, maxStaleMs) && (!withinStale || entry.at > withinStale.at)) {
      withinStale = entry;
    }
    if (entry.at <= now + GEX_WS_FUTURE_TOLERANCE_MS && (!any || entry.at > any.at)) any = entry;
  }
  return (withinStale ?? any)?.data ?? null;
}

/** Cap how long callers await an inflight/cold matrix build — serve stale instead of 20–57s hangs.
 *  Force waits longer (gexHeatmapForceMaxBlockMs) but still hands off stale on timeout — better
 *  than holding the HTTP request until the ALB 504s with no matrix at all. */
async function awaitHeatmapBuildWithBlockCap(
  build: Promise<GexHeatmap | null>,
  cacheKey: string,
  mem: { at: number; data: GexHeatmap } | undefined,
  redisHit: { at: number; data: GexHeatmap } | null,
  now: number,
  { forceRefresh = false }: { forceRefresh?: boolean } = {}
): Promise<GexHeatmap | null> {
  const blockMs = forceRefresh ? gexHeatmapForceMaxBlockMs() : gexHeatmapMaxBlockMs();
  return Promise.race([
    build.then((data) => finalizeHeatmapForServe(cacheKey, data)),
    new Promise<GexHeatmap | null>((resolve) => {
      setTimeout(() => {
        void resolveHeatmapStaleHandoff(cacheKey, mem, redisHit, now).then(resolve);
      }, blockMs);
    }),
  ]);
}

/**
 * Negative-cache window for a NO-SPOT result (dead/unknown/transiently-quoteless ticker). Short
 * by design: long enough to absorb a client's poll storm (so we don't re-fetch the spot snapshot
 * every poll for a name with no quote), short enough that a name which momentarily had no spot
 * isn't frozen empty for the full matrix TTL once it starts quoting again.
 */
const EMPTY_SPOT_NEGATIVE_TTL_MS = 10_000;

/**
 * Negative-cache window for a NO-CHAIN ticker (Polygon returns 0 contracts AND the UW
 * strike-exposure fallback also comes up empty — i.e. this root structurally has no live
 * options market, not a transient outage). UNLIKE the no-spot negative cache above, this one is
 * intentionally LONG: a name with no options chain right now is overwhelmingly likely to still
 * have no options chain in 10 minutes, so there is no "recovers momentarily" case to protect —
 * only wasted upstream calls to avoid.
 *
 * Root cause this fixes (2026-09-18 UW/Polygon rate-limiter queue-timeout-surge incident):
 * without this, EVERY time the normal Redis matrix cache entry expires (`gexHeatmapRedisTtlSec()`,
 * default 90s — fixed, NOT parameterized by the in-memory `ttlMs` this function otherwise varies),
 * `buildGexHeatmapUncached` re-attempts the FULL Polygon chain fetch + UW strike-exposure fallback
 * for a ticker that has already failed both on every prior attempt, forever, for as long as that
 * ticker stays in the shared warm universe (`listSharedUniverseTickers`, up to 100 tickers,
 * swept by `heatmap-warm` roughly every 30-45s). Confirmed live: two dead names (ACEEU, RWTN)
 * logged "[gex-heatmap] 0 contracts ... trying UW strike-exposure fallback" on a steady ~75-90s
 * cadence for 90+ minutes straight in CloudWatch, each cycle spending a full Polygon-chain round
 * trip plus a UW spot-exposures/strike admission slot for a result already known to be empty —
 * pure waste against the UW rate limiter's tight GLOBAL_MAX_RPS=2 shared ceiling. This is one
 * measured, fixable contributor to that incident's aggregate UW/Polygon demand; it does not by
 * itself explain the full surge (dominant volume was legitimate cross-cron SPX/mag7/equity-universe
 * warm traffic sharing the same ceiling — a known, previously-flagged capacity question, see
 * FINDINGS.md, not something this fix attempts to resolve).
 */
const NO_CHAIN_NEGATIVE_TTL_SEC = 600;
const NO_CHAIN_CACHE_PREFIX = "gex-heatmap:no-chain";

function noChainCacheKey(root: string): string {
  return `${NO_CHAIN_CACHE_PREFIX}:${root}`;
}

/** True when `root` was confirmed chain-less (Polygon 0 contracts + UW fallback empty) within
 *  the last `NO_CHAIN_NEGATIVE_TTL_SEC`. Fails open (false) on any Redis error — a missed
 *  negative-cache hit just re-runs the normal, already-safe fetch path, never a correctness risk. */
async function isKnownNoChainTicker(root: string): Promise<boolean> {
  try {
    const { sharedCacheGet } = await import("../shared-cache");
    const hit = await sharedCacheGet<{ at: number }>(noChainCacheKey(root));
    return hit != null;
  } catch {
    return false;
  }
}

/** Mark `root` as confirmed chain-less for `NO_CHAIN_NEGATIVE_TTL_SEC`. Best-effort — a failed
 *  write just means the next cycle re-probes upstream, same as before this fix existed. */
function markNoChainTicker(root: string, now: number): void {
  void import("../shared-cache")
    .then(({ sharedCacheSet }) => sharedCacheSet(noChainCacheKey(root), { at: now }, NO_CHAIN_NEGATIVE_TTL_SEC))
    .catch(() => undefined);
}

/**
 * Shortened accept-age for a SERVED heatmap entry during a preset fast move (>0.5% in-window).
 * Mirrors the desk's fast-move intent: re-sync the matrix to the new price level quickly without
 * abandoning caching entirely. Overridable via env; defaults to 5s.
 */
function gexHeatmapFastMoveTtlMs(): number {
  const sec = Number(process.env.GEX_HEATMAP_FAST_MOVE_SEC ?? 5);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 5_000;
}
const GEX_HEATMAP_FAST_MOVE_TTL_MS = gexHeatmapFastMoveTtlMs();

/**
 * Signal silent chain truncation. A banded options-chain pagination loop exited because
 * it hit its page-guard cap while `next_url` was STILL set — so the chain was cut short
 * and the derived walls / OI / IV-term are UNDERSTATED with (previously) no signal at all.
 * Observability only: emits one warning so the truncation is no longer invisible. Raising
 * the cap / fully following next_url is a value-changing follow-up (API_INTEGRATION_MAP →
 * "Pagination guards can silently truncate the chain").
 */
// Exported for tests only — this is the same shape as every other test-only export in this
// file: a call-site-adjacent unit prevents the log-injection regression without needing a full
// network mock (see `polygon-options-gex.test.ts` for the newline-neutralization case).
export function warnChainTruncated(label: string, underlying: string, pages: number): void {
  console.warn(
    `[polygon-gex] ${logToken(label)}(${logToken(underlying)}) truncated: hit ${pages}-page guard with next_url still set — chain incomplete, walls/OI/IV understated. Raise the page guard or paginate fully if this recurs.`
  );
}

/**
 * Strike-banded options chain snapshot across ALL expiries in one paginated pass
 * (NO expiration_date filter — the snapshot returns every expiry inside the strike
 * window). Reuses polygonFetchUrl + the next_url pagination exactly like fetchChainBand.
 */
/**
 * Safety BACKSTOP for the banded heatmap chain pull, not a tuned-to-fit page count. This was
 * previously raised 16 → 40 to fit SPX's chain "for now," and 40 truncated again within the same
 * day as more strikes/expiries populated (measured live: SPX's ±6% band needs 46 pages / 11,254
 * contracts to fully paginate — see FINDINGS.md). Chasing the live chain size with another static
 * number is the same bug recurring on a slower clock, so this is set with generous headroom
 * (~4x today's measured need) and the loop below follows next_url until Polygon says the chain is
 * done, rather than stopping at an arbitrary count. The build is a cached warm path (heatmap-warm
 * cron) paced by the cluster rate-limiter (polygonTrackedFetch), so extra pages cost latency on
 * that warm path, not per-user request budget. Floored at 40 (the OLD cap) so a misconfigured/blank
 * env value can never sink below the level that was already proven insufficient.
 */
export function resolveHeatmapPageGuard(envValue: string | undefined): number {
  return Math.max(40, Number(envValue) || 200);
}
const HEATMAP_PAGE_GUARD = resolveHeatmapPageGuard(process.env.OPTIONS_HEATMAP_PAGE_GUARD);

/**
 * Page backstop for the per-expiry banded chain pull (`fetchChainBand`). A single expiry within a
 * ~±1.5% band is normally 1–2 pages, but `strikeHints` can widen the band to cover deep ITM/OTM
 * held legs, pushing past the old bare `guard < 8` cap — which truncated the chain and only WARNED,
 * silently understating OI/walls for that (underlying, expiry). Like the heatmap guard this is a
 * runaway-loop backstop, not the stop condition (that's `!next_url`); floored at the OLD cap of 8
 * so a blank/misconfigured env can never sink below what already shipped, default 40 (~5× headroom).
 */
export function resolveChainBandPageGuard(envValue: string | undefined): number {
  return Math.max(8, Number(envValue) || 40);
}
const CHAIN_BAND_PAGE_GUARD = resolveChainBandPageGuard(process.env.OPTIONS_CHAIN_BAND_PAGE_GUARD);

/**
 * SPX default strike band: ±6%. SPX's chain is DENSE (5-pt strikes → ~180 strikes/expiry inside
 * ±6% at a 7500 spot), so a tight band already yields a rich ladder AND keeps the hot, cron-warmed
 * SPX payload small. Widening SPX would balloon its contract count with no wall-count benefit.
 */
const SPX_HEATMAP_BAND_PCT = 0.06;

/**
 * Default strike band for every OTHER ticker: ±20%. ±6% was too narrow for sparse chains (ASTS @
 * $73: only 10 strikes, 2 call walls — real walls at 90/100/125 never fetched). ±12% improved it
 * (22 strikes) but still missed round-number gamma walls that sit 20-70% above spot on low-priced
 * names. ±20% aligns with the Vector chart's BEAD_VIEW_MAX_PCT (0.20) and stays well under the
 * DTE-scoped path's -30%/+35% band, so the shared heatmap no longer fetches a narrower window than
 * either the chart or the per-expiry walls are willing to draw. Env-overridable up to 25%.
 */
const DEFAULT_HEATMAP_BAND_PCT = 0.20;

/** Strike band around spot for the shared heatmap chain pull. SPX stays tight (dense); everything
 *  else uses ±20% so sparse/low-priced names surface round-number walls (ASTS 90/100/125 @ $73). */
function heatmapBandPct(root: string): number {
  const clamp = (n: number) => (Number.isFinite(n) && n > 0 && n <= 0.25 ? n : null);
  if (root === "SPX") {
    return clamp(Number(process.env.SPX_GEX_HEATMAP_BAND_PCT)) ?? SPX_HEATMAP_BAND_PCT;
  }
  return clamp(Number(process.env.GEX_HEATMAP_BAND_PCT)) ?? DEFAULT_HEATMAP_BAND_PCT;
}

export const __test_heatmapBandPct = heatmapBandPct;
export const __test_vannaPerShare = vannaPerShare;
export const __test_charmPerShare = charmPerShare;

/** ETF proxy for index roots when resolving continuous dividend yield q for VEX/CHARM. */
const HEATMAP_DIVIDEND_YIELD_PROXY: Record<string, string> = {
  SPX: "SPY",
  "I:SPX": "SPY",
  NDX: "QQQ",
  "I:NDX": "QQQ",
  RUT: "IWM",
  "I:RUT": "IWM",
};

/**
 * Trailing-12-month cash-dividend yield from raw distribution history — decimal (0.0098 = 0.98%),
 * or `null` when there is nothing to compute from (no spot, or no dividends in the window; the
 * latter is a real answer for a genuine non-payer, callers should treat it as 0, not as failure).
 */
export function trailingTwelveMonthDividendYield(
  dividends: readonly { cash_amount: number; ex_dividend_date: string }[],
  spot: number,
  nowMs: number
): number | null {
  if (!(spot > 0)) return null;
  const cutoffMs = nowMs - 365 * 24 * 60 * 60 * 1000;
  const sum = dividends.reduce((acc, d) => {
    const t = Date.parse(d.ex_dividend_date);
    return Number.isFinite(t) && t >= cutoffMs ? acc + d.cash_amount : acc;
  }, 0);
  return sum > 0 ? sum / spot : 0;
}

/**
 * Inner resolve. THROWS rather than returning 0 when the yield is UNAVAILABLE — that is what keeps
 * a transient upstream blip out of the 1h cache below: `refreshCache` writes the store only on a
 * fulfilled loader, so a rejection leaves the key unset and the next call retries. A genuine
 * non-payer (`raw <= 0`) is a real answer and does get cached. The caller turns the throw into 0.
 */
async function resolveHeatmapDividendYieldUncached(lookup: string, spot: number): Promise<number> {
  const { fetchPolygonFinancialRatios } = await import("./polygon");
  const ratios = await fetchPolygonFinancialRatios(lookup);
  const raw = ratios?.dividend_yield;
  if (raw != null && Number.isFinite(raw)) {
    if (raw <= 0) return 0;
    // Guard percent-vs-decimal: yields above 100% are nonsense; above 1 likely percent notation.
    return raw > 1 ? raw / 100 : raw;
  }
  // /stocks/financials/v1/ratios covers companies, not funds — it structurally has no row for an
  // ETF (SPY/QQQ/IWM/VOO/DIA all correctly return null here, live-verified 2026-08-28), which is
  // why every SPX/NDX/RUT heatmap (proxied to SPY/QQQ/IWM below) always fell back to q=0 through
  // this path alone. /v3/reference/dividends DOES carry real ETF distribution history — fall back
  // to a trailing-12mo cash sum from that instead of giving up.
  const { fetchPolygonDividends } = await import("./polygon");
  const dividends = await fetchPolygonDividends(lookup, 8);
  const fromDividends = trailingTwelveMonthDividendYield(dividends, spot, Date.now());
  if (fromDividends == null) throw new Error(`no dividend_yield for ${lookup}`);
  return fromDividends;
}

/**
 * Continuous dividend yield q (decimal, e.g. 0.012 = 1.2%) for closed-form vanna/charm. Best-effort.
 *
 * CACHED at TTL.REFERENCE (1h) because of WHERE it is called from. The caller is the heatmap matrix
 * rebuild, which itself sits behind a 5s cache — so an uncached resolve here inherits that 5s
 * cadence and fires one `/stocks/financials/v1/ratios` request per ticker per 5 seconds
 * (`fetchPolygonFinancialRatios` -> `polygonGet` uses `cache: "no-store"`, so nothing downstream
 * absorbs it). Over a 6.5h RTH session that is ~4,700 upstream calls for ONE ticker, for a number
 * that changes once a QUARTER — rate-limiter budget taken straight from the chain pulls that
 * actually move with the market.
 *
 * 1h is still three orders of magnitude tighter than the quantity's real update frequency, so the
 * cache costs no accuracy. Failures are deliberately excluded from it (see the inner fn): pinning a
 * blip's q=0 for an hour would silently reinstate the exact 10–22% VEX/CHARM under-read this change
 * exists to fix, and would do it invisibly.
 */
async function resolveHeatmapDividendYield(root: string, spot: number): Promise<number> {
  const upper = root.toUpperCase();
  const lookup = HEATMAP_DIVIDEND_YIELD_PROXY[upper] ?? upper.replace(/^I:/, "");
  try {
    const { serverCache, TTL } = await import("../server-cache");
    const q = await serverCache(`heatmap-div-yield:${lookup}`, TTL.REFERENCE, () =>
      resolveHeatmapDividendYieldUncached(lookup, spot)
    );
    return Number.isFinite(q) && q > 0 ? q : 0;
  } catch {
    return 0;
  }
}

export const __test_resolveHeatmapDividendYieldUncached = resolveHeatmapDividendYieldUncached;

/**
 * Minimum $ half-width each side of spot so low-priced chains (NIO ~$5, F ~$11) fetch enough
 * strike rows. A flat ±20% on a $5 name is only ~$1 → ~7 strikes on a $0.50 grid; the full
 * listed chain is often ≤30 strikes and cheap to pull.
 */
export function heatmapMinHalfWidthUsd(spot: number): number {
  if (!(spot > 0)) return 0;
  if (spot <= 10) return 7.5;
  if (spot <= 25) return 12.5;
  if (spot <= 50) return 20;
  return 0;
}

/** Strike window for the banded heatmap chain pull — %-based with a $ floor on low-priced names. */
export function resolveHeatmapStrikeBounds(
  spot: number,
  root: string
): { lo: number; hi: number; bandPct: number; halfWidthUsd: number } {
  const bandPct = heatmapBandPct(root);
  const pctHalf = Math.max(spot * bandPct, 1);
  const minHalf = heatmapMinHalfWidthUsd(spot);
  const halfWidthUsd = Math.max(pctHalf, minHalf);
  const lo = Math.max(0, Math.floor(spot - halfWidthUsd));
  const hi = Math.ceil(spot + halfWidthUsd);
  return { lo, hi, bandPct, halfWidthUsd };
}

/** Count distinct listed strikes in a chain snapshot (ignores expiry/type). */
export function countUniqueChainStrikes(contracts: readonly ChainContract[]): number {
  const s = new Set<number>();
  for (const c of contracts) {
    const strike = Number(c.details?.strike_price);
    if (Number.isFinite(strike) && strike > 0) s.add(strike);
  }
  return s.size;
}

/** Spot below this + thin band → fall back to the full unfiltered chain (bounded pages). */
const LOW_PRICE_FULL_CHAIN_SPOT_MAX = 15;
const LOW_PRICE_MIN_STRIKES_BEFORE_FULL = 12;

/**
 * A banded pull thinner than this escalates to the full listed chain, AT ANY PRICE.
 *
 * WHY THE PRICE GATE WAS THE WRONG TRIGGER. The escalation above only fired for spot <= $15, so it
 * caught NIO-class names and nothing else. ASTS at $71.66 never qualified — and ASTS is precisely
 * the case the band comment itself flags ("real walls at 90/100/125 never fetched"). Measured
 * 2026-08-12 against the live chain:
 *
 *     ASTS: 119 distinct strikes listed, 30 inside the +/-20% band
 *     IN  band: OI   381,862
 *     OUT band: OI   812,514   <- 68% of open interest never fetched
 *     largest OI strike in the entire chain = 100 (95,367), OUTSIDE the band
 *
 * Everything downstream is computed on what was fetched, so Net GEX under-counts and the call wall
 * can only ever be found among the strikes that made it in. That is the operator's report — "the
 * top panel is always incorrect" — for this class of name.
 *
 * THE SYMPTOM IS A THIN LADDER, NOT A LOW PRICE. A wide-but-sparse chain and a cheap stock produce
 * the same defect, so the trigger is the strike count the band actually returned.
 *
 * 45 is chosen from measured ladders: ASTS 30 escalates, SOFI 41 escalates, NVDA 78 and SPY 266 do
 * not. SPX is dense by construction and never comes near it. The unfiltered fetch is page-bounded
 * (shares HEATMAP_PAGE_GUARD — see below), and the result is only adopted when it is strictly
 * richer, so the worst case is a bounded extra fetch that changes nothing.
 */
const THIN_LADDER_STRIKES_BEFORE_FULL = 45;

/**
 * Should a banded pull escalate to the full listed chain?
 *
 * Pure so the thresholds are testable without a network. Keeps the original low-price rule as a
 * distinct case: a $5 name can legitimately have fewer than 45 listed strikes in total, and should
 * still escalate when its ladder is tiny.
 */
export function shouldEscalateToFullChain(strikesInBand: number, spot: number): boolean {
  if (!(spot > 0)) return false;
  if (spot <= LOW_PRICE_FULL_CHAIN_SPOT_MAX && strikesInBand < LOW_PRICE_MIN_STRIKES_BEFORE_FULL) return true;
  return strikesInBand < THIN_LADDER_STRIKES_BEFORE_FULL;
}

/**
 * Live-caught (2026-09-05): NFLX and GOOGL both hit this guard mid-session ("hit 12-page guard
 * with next_url still set — chain incomplete, walls/OI/IV understated"). This is the SAME
 * "chasing the live chain size with a static number" bug class already fixed twice elsewhere in
 * this file for fetchPolygonOiByExpiry (see its own doc comment above) and for the OI-by-expiry
 * term-structure loop — except this instance was never migrated. It was written as a flat 12
 * assuming escalation only ever fires for "tiny low-priced chains (NIO-class)" (see this
 * function's own doc comment above), but shouldEscalateToFullChain fires for ANY thin ladder
 * regardless of price (the ASTS fix), so it now also escalates megacap names with hundreds of
 * strikes across many expiries — exactly what NFLX/GOOGL are. Shares HEATMAP_PAGE_GUARD directly
 * (env-overridable, floored at 40) rather than inventing a fourth bound, same precedent as the
 * OI-by-expiry term-structure loop above.
 */
const HEATMAP_UNFILTERED_PAGE_GUARD = HEATMAP_PAGE_GUARD;
export const __test_heatmapUnfilteredPageGuard = HEATMAP_UNFILTERED_PAGE_GUARD;

/**
 * Depth-ladder geometry: +/-8% of spot in 0.5% steps -> 32 bands plus spot.
 *
 * 8% because that is roughly the widest move worth planning around inside the near-term expiry
 * set the ladder is scoped to; wider bands are dominated by contracts that are nearly inert.
 * 0.5% because it keeps the row count readable on a phone (the ladder is the one gamma view that
 * fits a narrow screen) while still resolving a wall to within half a percent.
 *
 * Cost is ~33 x chain-size closed-form evaluations, measured at 55-370ms across SPY/QQQ/NVDA/
 * TSLA/ASTS/AAPL/IWM, paid ONCE per fresh matrix build and cached with it.
 */
const DEPTH_RANGE_PCT = 0.08;
const DEPTH_STEP_PCT = 0.005;

function serializeGexDepthLadder(ladder: GexDepthLadder): GexDepthBlock | undefined {
  if (ladder.levels.length === 0) return undefined;
  return {
    levels: ladder.levels.map((l) => ({
      price: Number(l.price.toFixed(2)),
      notional: Number(l.notional.toFixed(2)),
      cumulative: Number(l.cumulative.toFixed(2)),
      direction: l.direction,
      gamma: Number(l.gamma.toFixed(2)),
    })),
    max_abs_notional: Number(ladder.maxAbsNotional.toFixed(2)),
    crossing: ladder.crossing,
    peak_buy: ladder.peakBuy == null ? null : Number(ladder.peakBuy.toFixed(2)),
    peak_sell: ladder.peakSell == null ? null : Number(ladder.peakSell.toFixed(2)),
    range_pct: DEPTH_RANGE_PCT,
    step_pct: DEPTH_STEP_PCT,
    calibration_factor: Number(ladder.calibrationFactor.toFixed(4)),
    contracts_used: ladder.contractsUsed,
  };
}

function netGexTotalForExpiries(
  cells: Record<string, Record<string, number>>,
  expirySet: ReadonlySet<string>,
): number {
  let total = 0;
  for (const row of Object.values(cells)) {
    for (const e of expirySet) {
      const v = row[e];
      if (typeof v === "number" && Number.isFinite(v)) total += v;
    }
  }
  return total;
}

function buildDepthBlockForExpiries(
  depthContracts: DepthContract[],
  spot: number,
  todayYmd: string,
  expirySet: ReadonlySet<string>,
  anchorNetGamma: number,
): GexDepthBlock | undefined {
  const ladder = buildGexDepthLadder(depthContracts, spot, {
    todayYmd,
    expiries: expirySet,
    rangePct: DEPTH_RANGE_PCT,
    stepPct: DEPTH_STEP_PCT,
    anchorNetGamma,
  });
  return serializeGexDepthLadder(ladder);
}

async function fetchHeatmapBandLoHi(
  underlying: string,
  lo: number,
  hi: number
): Promise<{ contracts: ChainContract[]; truncated: boolean; fetchFailed: boolean }> {
  const params = new URLSearchParams({
    "strike_price.gte": String(lo),
    "strike_price.lte": String(hi),
    limit: "250",
    apiKey: KEY,
  });

  const out: ChainContract[] = [];
  let page = await polygonFetchUrl(`/v3/snapshot/options/${underlying}?${params}`);
  // `polygonFetchUrl` collapses "not configured", any non-2xx (403/429/5xx) and a thrown network
  // error into the IDENTICAL `null` as... nothing — it never represents "confirmed zero results"
  // that way (a real 200 with an empty chain still returns a parsed body with `results: []`).
  // So a null on this FIRST request means we never got an answer at all — a transient/unknown
  // outcome, not evidence the chain is empty. A null on a LATER page (after `next_url`) just
  // stops pagination early; the contracts already collected on earlier pages are still real.
  const fetchFailed = page == null;
  let guard = 0;
  // Same null-collapse bug class as fetchPolygonIvTermStructure's mid-pagination cache-poisoning
  // fix in this file: polygonFetchUrl returns null on BOTH a failed re-fetch (non-2xx/thrown
  // network error) AND would otherwise be read as "no more pages" — but a re-fetch only ever
  // happens below when a next_url is already known to exist (the natural end breaks BEFORE
  // re-fetching), so a null result here can ONLY mean that known-good next page failed to load,
  // never a legitimate end of chain. The bare `!!page?.next_url` check this used to rely on alone
  // collapses that failure into the exact same falsy signal a clean, complete fetch produces —
  // `page` itself is null, so `page?.next_url` is undefined either way — which let a transient
  // Polygon hiccup mid-chain silently return a PARTIAL ladder with `chain_truncated` never set on
  // the GexHeatmap this feeds (buildGexHeatmapUncached caches that object for its full matrix TTL).
  let midPaginationFetchFailed = false;
  while (page && guard < HEATMAP_PAGE_GUARD) {
    out.push(...(page.results ?? []));
    if (!page.next_url) break;
    const next = await polygonFetchUrl(page.next_url);
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  const truncated = midPaginationFetchFailed || !!page?.next_url;
  if (truncated) warnChainTruncated("fetchHeatmapBand", underlying, guard);
  return { contracts: out, truncated, fetchFailed };
}

/**
 * Full chain snapshot (no strike filter) — used on ANY thin-ladder escalation
 * (shouldEscalateToFullChain fires regardless of spot price, the ASTS fix), not just
 * tiny low-priced chains. Megacap names (NFLX, GOOGL) escalate here too when their
 * banded pull returns a sparse ladder — see HEATMAP_UNFILTERED_PAGE_GUARD below.
 */
async function fetchHeatmapBandUnfiltered(underlying: string): Promise<{ contracts: ChainContract[]; truncated: boolean; fetchFailed: boolean }> {
  const params = new URLSearchParams({ limit: "250", apiKey: KEY });
  const out: ChainContract[] = [];
  let page = await polygonFetchUrl(`/v3/snapshot/options/${underlying}?${params}`);
  // Same "did the FIRST request ever get an answer" signal as fetchHeatmapBandLoHi above — this
  // is the DECISIVE full-chain check for `buildGexHeatmapUncached`'s chain-less negative cache
  // (see NO_CHAIN_NEGATIVE_TTL_SEC's doc comment), since shouldEscalateToFullChain always fires
  // when the banded pull comes back with 0 strikes, so a null here is the one signal available
  // that distinguishes "Polygon confirmed this root has no listed contracts at all" from "Polygon
  // never actually answered this request".
  const fetchFailed = page == null;
  let guard = 0;
  // Same null-collapse fix as fetchHeatmapBandLoHi immediately above — see its comment. A failed
  // re-fetch of a KNOWN next page must not be allowed to masquerade as "chain complete".
  let midPaginationFetchFailed = false;
  while (page && guard < HEATMAP_UNFILTERED_PAGE_GUARD) {
    out.push(...(page.results ?? []));
    if (!page.next_url) break;
    const next = await polygonFetchUrl(page.next_url);
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  const truncated = midPaginationFetchFailed || !!page?.next_url;
  if (truncated) warnChainTruncated("fetchHeatmapBandUnfiltered", underlying, guard);
  return { contracts: out, truncated, fetchFailed };
}

async function fetchHeatmapBand(
  underlying: string,
  spot: number,
  root: string
): Promise<{ contracts: ChainContract[]; truncated: boolean; fetchFailed: boolean }> {
  const { lo, hi } = resolveHeatmapStrikeBounds(spot, root);
  let result = await fetchHeatmapBandLoHi(underlying, lo, hi);
  let contracts = result.contracts;
  let truncated = result.truncated;
  let fetchFailed = result.fetchFailed;

  // A thin ladder means the band missed most of the chain — escalate at ANY price, not just
  // NIO-class. See shouldEscalateToFullChain: ASTS ($71.66) returned 30 of its 119 listed strikes,
  // leaving 68% of open interest — including the chain's single largest OI strike — unfetched.
  //
  // WHY BOTH BRANCHES LOG. The guard below adopts the unfiltered pull only when it is STRICTLY
  // richer, and `fetchHeatmapBandUnfiltered` returns [] rather than throwing when the snapshot
  // 403s/429s/pages out. So a failed escalation is byte-identical, from outside the process, to an
  // escalation that never fired — and both look exactly like the fix not being deployed. That cost
  // real time on 2026-08-12: #2084 was correct and live, but the matrix served a pre-deploy CACHED
  // ladder for ASTS, and with no signal from this branch there was no way to tell "fix broken" from
  // "cache stale" without shipping instrumentation first. One request now answers it.
  const inBand = countUniqueChainStrikes(contracts);
  if (shouldEscalateToFullChain(inBand, spot)) {
    const fullResult = await fetchHeatmapBandUnfiltered(underlying);
    const full = fullResult.contracts;
    const fullStrikes = countUniqueChainStrikes(full);
    if (fullStrikes > inBand) {
      contracts = full;
      truncated = fullResult.truncated;
      fetchFailed = fullResult.fetchFailed;
      console.info(
        `[polygon-gex] full-chain escalation ADOPTED for ${underlying}: ${inBand} -> ${fullStrikes} strikes ` +
          `(spot ${spot.toFixed(2)}, band ${lo}-${hi}).`
      );
    } else {
      // The interesting case: we asked for the whole chain and got nothing better. Either the
      // unfiltered snapshot failed/was throttled (it returns [] rather than throwing) or the band
      // genuinely already held the chain. Without this line the two look identical from the API.
      // If escalation was attempted, use the unfiltered truncation status; otherwise keep the banded status.
      truncated = fullResult.truncated;
      // DECISIVE for the chain-less negative cache: shouldEscalateToFullChain always fires when
      // the band comes back with 0 strikes (both its thresholds are positive), so whenever
      // `contracts` ends up empty, this branch ran and `fullResult.fetchFailed` is the ONLY signal
      // that tells "Polygon confirmed the full chain is empty too" apart from "the full-chain
      // request itself never got an answer". Override rather than keep the banded fetch's own
      // fetchFailed — a confirmed-empty full-chain response settles the question even if the band
      // fetch failed, and a FAILED full-chain response must not be read as confirmation even if
      // the band fetch itself happened to succeed empty.
      fetchFailed = fullResult.fetchFailed;
      console.warn(
        `[polygon-gex] full-chain escalation NO-OP for ${underlying}: band gave ${inBand} strikes, ` +
          `unfiltered pull gave ${fullStrikes} — keeping the banded ladder. If ${underlying} is known ` +
          `to list more strikes than that, the unfiltered snapshot is failing silently.`
      );
    }
  }

  return { contracts, truncated, fetchFailed };
}


// ---------------------------------------------------------------------------
// SHIFT — intraday gamma migration (positioning-history ring + diff)
// ---------------------------------------------------------------------------

const GEX_HISTORY_PREFIX = "gex-history";
/** Min spacing between sampled snapshots (~5 min) so the ring spans real time, not poll noise. */
const GEX_HISTORY_SAMPLE_MS = 5 * 60_000;
/** Max snapshots kept (~24 × 5 min ≈ 2h of intraday positioning history). */
const GEX_HISTORY_MAX = 24;
/** Redis TTL for the history ring (~3h) — outlives the window so a quiet patch doesn't drop it. */
const GEX_HISTORY_TTL_SEC = 3 * 60 * 60;

/**
 * Best-effort: append a sampled GEX snapshot to the `gex-history:{ticker}` ring and return
 * the resulting (trimmed) ring. THROTTLED — a new entry is only appended when the last one is
 * ≥5 min old (or the ring is empty); otherwise the ring is returned unchanged. Read-modify-write
 * races are benign (worst case a duplicate/near-dupe sample). Any Redis miss/error returns the
 * snapshots read so far (or just the fresh one) and NEVER throws — the matrix must not break.
 *
 * Called ONLY on a fresh matrix compute (cache miss) → one history read/write per ticker per
 * compute, never per user.
 */
async function appendGexHistory(
  cacheKey: string,
  snapshot: GexHistorySnapshot
): Promise<GexHistorySnapshot[]> {
  const key = `${GEX_HISTORY_PREFIX}:${cacheKey}`;
  try {
    const { sharedCacheGet, sharedCacheSet } = await import("../shared-cache");
    const prior = (await sharedCacheGet<GexHistorySnapshot[]>(key)) ?? [];
    const ring = Array.isArray(prior) ? prior.filter((s) => s && typeof s.ts === "number") : [];
    const last = ring[ring.length - 1];
    // Throttle: keep existing ring if the most recent sample is younger than the sample window.
    if (last && snapshot.ts - last.ts < GEX_HISTORY_SAMPLE_MS) {
      return ring;
    }
    ring.push(snapshot);
    // Trim to the most-recent GEX_HISTORY_MAX (~2h).
    const trimmed = ring.slice(-GEX_HISTORY_MAX);
    await sharedCacheSet(key, trimmed, GEX_HISTORY_TTL_SEC);
    return trimmed;
  } catch {
    // Redis unavailable → at least let the diff see the current snapshot (still <2 → collecting).
    return [snapshot];
  }
}

// ---------------------------------------------------------------------------
// EOD SNAPSHOT — day-over-day historical context ("vs prior close")
// ---------------------------------------------------------------------------

const GEX_EOD_PREFIX = "gex-eod";
/** Rolling EOD snapshots kept (~10 trading days ≈ two weeks of "vs prior close" anchors). */
const GEX_EOD_MAX = 10;
/** Redis TTL for the EOD series (~20 days) — outlives the rolling window so a long weekend/holiday gap doesn't drop it. */
const GEX_EOD_TTL_SEC = 20 * 24 * 60 * 60;

/**
 * Best-effort: capture the close GEX snapshot for `ticker` into the `gex-eod:{ticker}` rolling
 * series (one entry per trading day). CACHE-READER — reads the SHARED cached matrix via
 * fetchGexHeatmap(ticker) (NO new upstream beyond what the matrix already does) and persists the
 * compact close levels.
 *
 * IDEMPOTENT per day: if a snapshot for today's ET date already exists in the series it is
 * REPLACED (not duplicated), so cron re-runs / manual "Run now" are safe. Trims to the most-recent
 * GEX_EOD_MAX dates. NEVER throws — a Redis miss / unconfigured matrix / empty heatmap is a no-op
 * that returns null so the cron can record it as "skipped" without aborting the rest of the batch.
 */
export async function appendGexEodSnapshot(ticker: string): Promise<GexEodSnapshot | null> {
  try {
    const { root } = resolveOptionsRoot(ticker);
    if (!root) return null;
    // Cache-reader: the matrix is mostly warm from the trading day; a cold one is ONE shared compute.
    const heatmap = await fetchGexHeatmap(root);
    // No spot / empty chain → nothing meaningful to anchor; skip (never fabricate a close).
    if (!heatmap || !(heatmap.spot > 0) || heatmap.strikes.length === 0) return null;

    const snapshot: GexEodSnapshot = {
      date: todayEtYmd(),
      spot: heatmap.spot,
      flip: heatmap.gex.flip,
      call_wall: heatmap.gex.call_wall,
      put_wall: heatmap.gex.put_wall,
      net_gex: heatmap.gex.total,
      max_pain: heatmap.max_pain,
      // DEX + CHARM — optional blocks; older cached payloads may omit them (null safe).
      net_dex: heatmap.dex?.total ?? null,
      dex_posture: heatmap.dex?.regime?.posture ?? null,
      net_charm: heatmap.charm?.total ?? null,
      charm_posture: heatmap.charm?.regime?.posture ?? null,
    };

    const key = `${GEX_EOD_PREFIX}:${root}`;
    const { sharedCacheGet, sharedCacheSet } = await import("../shared-cache");
    const prior = (await sharedCacheGet<GexEodSnapshot[]>(key)) ?? [];
    const series = Array.isArray(prior)
      ? prior.filter((s) => s && typeof s.date === "string")
      : [];
    // Idempotent per-day: drop any existing entry for today's date, then append the fresh one.
    const deduped = series.filter((s) => s.date !== snapshot.date);
    deduped.push(snapshot);
    // Keep the most-recent GEX_EOD_MAX dates (series is chronological by construction).
    const trimmed = deduped.slice(-GEX_EOD_MAX);
    await sharedCacheSet(key, trimmed, GEX_EOD_TTL_SEC);
    return snapshot;
  } catch {
    // Redis unavailable / unexpected error → best-effort no-op; the matrix path is unaffected.
    return null;
  }
}

/**
 * Read the rolling `gex-eod:{ticker}` series, MOST-RECENT-FIRST. Parses defensively (skips
 * malformed entries) and returns [] on any miss/error — never throws.
 */
export async function getGexEodHistory(ticker: string): Promise<GexEodSnapshot[]> {
  try {
    const { root } = resolveOptionsRoot(ticker);
    if (!root) return [];
    const { sharedCacheGet } = await import("../shared-cache");
    const raw = (await sharedCacheGet<GexEodSnapshot[]>(`${GEX_EOD_PREFIX}:${root}`)) ?? [];
    const series = Array.isArray(raw) ? raw.filter((s) => s && typeof s.date === "string") : [];
    // Stored chronological → reverse for most-recent-first.
    return series.slice().reverse();
  } catch {
    return [];
  }
}

/**
 * Build the day-over-day `history_context` for the CURRENT matrix values by diffing against the
 * most recent PRIOR-DAY EOD snapshot (a snapshot whose date ≠ today), plus min/max over the
 * rolling series. Returns undefined when the series is empty (NO prior snapshot at all) so the
 * caller can OMIT the field — never fabricated. Deltas are null when either end is null.
 *
 * `series` is the rolling EOD series MOST-RECENT-FIRST (as returned by getGexEodHistory).
 */
function buildGexHistoryContext(
  series: GexEodSnapshot[],
  current: {
    flip: number | null;
    call_wall: number | null;
    put_wall: number | null;
    net_gex: number;
    spot: number;
  }
): GexHistoryContext | undefined {
  const usable = series.filter((s) => s && typeof s.date === "string");
  if (usable.length === 0) return undefined; // no prior close → omit, never fabricate

  const today = todayEtYmd();
  // Most-recent snapshot whose date is a PRIOR trading day (≠ today). `usable` is most-recent-first.
  const priorSnap = usable.find((s) => s.date !== today) ?? null;

  const diff = (a: number | null, b: number | null): number | null =>
    a != null && b != null && Number.isFinite(a) && Number.isFinite(b)
      ? Number((a - b).toFixed(2))
      : null;

  const prior_close = priorSnap
    ? {
        date: priorSnap.date,
        flip: priorSnap.flip,
        call_wall: priorSnap.call_wall,
        put_wall: priorSnap.put_wall,
        net_gex: priorSnap.net_gex,
        max_pain: priorSnap.max_pain,
      }
    : null;

  // Min/max over the WHOLE rolling series (includes today's snapshot if already persisted).
  const flips = usable.map((s) => s.flip).filter((f): f is number => f != null && Number.isFinite(f));
  const spots = usable.map((s) => s.spot).filter((p): p is number => Number.isFinite(p) && p > 0);
  const recent_flip_range = flips.length ? { min: Math.min(...flips), max: Math.max(...flips) } : null;
  const recent_spot_range = spots.length ? { min: Math.min(...spots), max: Math.max(...spots) } : null;

  return {
    prior_close,
    flip_delta_pts: diff(current.flip, priorSnap?.flip ?? null),
    call_wall_delta_pts: diff(current.call_wall, priorSnap?.call_wall ?? null),
    put_wall_delta_pts: diff(current.put_wall, priorSnap?.put_wall ?? null),
    net_gex_delta:
      priorSnap && Number.isFinite(current.net_gex) && Number.isFinite(priorSnap.net_gex)
        ? current.net_gex - priorSnap.net_gex
        : null,
    recent_flip_range,
    recent_spot_range,
    sessions: usable.length,
  };
}

/** Human elapsed label from ms, e.g. "1h47m" / "12m". */
function fmtElapsed(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h${m}m` : `${h}h`;
}

/**
 * Largest-positive (call) and largest-negative (put) wall strikes from per-strike totals.
 *
 * Delegates to `wallsFromStrikeTotals` (gex-cross-validation-core.ts) rather than reimplementing
 * the scan — this was a fourth independent copy of the same unconstrained "argmax anywhere" bug
 * already found and fixed in `gex-intraday-adjust-core.ts` and in that shared helper itself
 * (measured live: a "call wall" landing below spot, a "put wall" above it). Pass `spot` so the
 * wall used for `wall_changes` narration AND the `wall_broken` alert (WALL_BROKEN_TICKERS =
 * SPY/SPX) is side-constrained — without it, a bigger-magnitude strike on the wrong side of spot
 * silently defeats the alert or mislabels the shift text.
 */
function wallsOf(
  strikeTotals: Record<string, number>,
  spot?: number
): {
  callWall: number | null;
  putWall: number | null;
} {
  return wallsFromStrikeTotals(strikeTotals, spot);
}

/**
 * Build a single wall-change record (earlier vs current). `grew_pct` compares the CURRENT
 * wall strike's |net gamma| now vs at that same strike earlier — null when not computable.
 */
function wallChange(
  toWall: number | null,
  fromWall: number | null,
  current: Record<string, number>,
  earlier: Record<string, number>
): GexWallChange {
  const moved_pts =
    toWall != null && fromWall != null ? Number((toWall - fromWall).toFixed(2)) : null;
  let grew_pct: number | null = null;
  if (toWall != null) {
    const nowMag = Math.abs(current[String(toWall)] ?? 0);
    const thenMag = Math.abs(earlier[String(toWall)] ?? 0);
    if (thenMag > 0) grew_pct = Number((((nowMag - thenMag) / thenMag) * 100).toFixed(1));
  }
  return { from: fromWall, to: toWall, moved_pts, grew_pct };
}

/**
 * Per-metric phrasing for the (generic) shift summary — keeps GEX wording byte-identical while
 * letting VEX/DEX/CHARM describe their own walls + net-flow read.
 */
type ShiftMetricSpec = {
  /** Noun for the level whose drift is reported, e.g. "gamma flip" / "vanna flip". */
  flipLabel: string;
  /** Noun for the largest-positive wall, e.g. "call wall" / "pos wall". */
  wallLabel: string;
  /** Net-flow read for positive / negative / ~flat net Δ over the window. */
  netRead: (netDelta: number) => string;
  /** Phrase used in the no-walls/no-flip fallback, e.g. "net dealer gamma". */
  netNoun: string;
};

const GEX_SHIFT_SPEC: ShiftMetricSpec = {
  flipLabel: "gamma flip",
  wallLabel: "call wall",
  netRead: (n) =>
    n > 0
      ? "dealers getting longer → vol compressing"
      : n < 0
      ? "dealers getting shorter → vol expansion risk"
      : "net dealer gamma roughly flat",
  netNoun: "net dealer gamma",
};

const VEX_SHIFT_SPEC: ShiftMetricSpec = {
  flipLabel: "vanna flip",
  wallLabel: "pos-vanna wall",
  netRead: (n) =>
    n > 0
      ? "net dealer vanna rising → hedging more additive into IV moves"
      : n < 0
      ? "net dealer vanna falling → hedging more cushioning into IV moves"
      : "net dealer vanna roughly flat",
  netNoun: "net dealer vanna",
};

const DEX_SHIFT_SPEC: ShiftMetricSpec = {
  flipLabel: "delta-zero",
  wallLabel: "pos-delta wall",
  netRead: (n) =>
    n > 0
      ? "net dealer delta rising → directional hedge pressure building"
      : n < 0
      ? "net dealer delta falling → directional hedge pressure easing"
      : "net dealer delta roughly flat",
  netNoun: "net dealer delta",
};

const CHARM_SHIFT_SPEC: ShiftMetricSpec = {
  flipLabel: "charm-zero",
  wallLabel: "pos-charm wall",
  netRead: (n) =>
    n > 0
      ? "net dealer charm rising → time-decay pin strengthening"
      : n < 0
      ? "net dealer charm falling → time-decay pin weakening"
      : "net dealer charm roughly flat",
  netNoun: "net dealer charm",
};

/**
 * GENERIC shift diff over ANY metric's per-strike totals + flip — produces the GexShift shape.
 * `pick` extracts (strike_totals, flip) from a snapshot for THIS metric; a snapshot is only a
 * usable baseline when `pick` returns non-null totals (so VEX/legacy snapshots without vex totals
 * are skipped → 'collecting', never fabricated). `spec` controls only the summary wording.
 *
 * `computeGexShift` delegates here with the GEX spec, so GEX output is unchanged.
 */
function computeMetricShift(
  ring: GexHistorySnapshot[],
  // `spot` only carried by the GEX-metric caller (computeGexShift) — VEX/DEX/CHARM shifts have no
  // spot-relative "resistance/support" concept, so their wall picks stay unconstrained (spot
  // undefined) exactly as before.
  current: { ts: number; spot?: number; flip: number | null; strike_totals: Record<string, number> },
  pick: (s: GexHistorySnapshot) => {
    strike_totals: Record<string, number>;
    flip: number | null;
    cells?: Record<string, Record<string, number>>;
  } | null,
  spec: ShiftMetricSpec
): GexShift {
  const usable = ring
    .filter((s) => s && typeof s.ts === "number" && pick(s) != null)
    .sort((a, b) => a.ts - b.ts);
  // Earliest snapshot strictly before "now" carrying THIS metric's totals — need ≥2 to diff.
  const baselineSnap = usable.find((s) => s.ts < current.ts) ?? null;
  if (!baselineSnap || usable.length < 2) {
    return { available: false, status: "collecting" };
  }
  const baseline = pick(baselineSnap)!;
  // DTE-scoped DR% needs baseline *cells*. Legacy ring entries pre-deploy omit them — pick the
  // earliest pre-current snapshot that actually carries cells instead of failing closed forever.
  const baselineCellsSnap =
    usable.find((s) => {
      if (s.ts >= current.ts) return false;
      const cells = pick(s)?.cells;
      return cells != null && Object.keys(cells).length > 0;
    }) ?? null;
  const baselineCells = baselineCellsSnap ? pick(baselineCellsSnap)!.cells : baseline.cells;

  const earlier = baseline.strike_totals;
  const now = current.strike_totals;

  // Per-strike Δ = current − earlier, UNION of keys (missing side = 0 → built-from-0 / melted-to-0).
  const delta_by_strike: Record<string, number> = {};
  const keys = new Set<string>(Object.keys(now).concat(Object.keys(earlier)));
  for (const k of Array.from(keys)) {
    const d = (Number(now[k]) || 0) - (Number(earlier[k]) || 0);
    if (Number.isFinite(d) && d !== 0) delta_by_strike[k] = d;
  }

  // Flip migration.
  const flip_migration: GexFlipMigration = {
    from: baseline.flip,
    to: current.flip,
    delta_pts:
      current.flip != null && baseline.flip != null
        ? Number((current.flip - baseline.flip).toFixed(2))
        : null,
  };

  // Wall changes (current walls recomputed from totals; earlier from the snapshot's totals).
  // Each side is constrained against ITS OWN spot at that moment — the current wall against
  // current.spot, the earlier wall against the baseline snapshot's own spot — not a shared spot,
  // since spot has moved between the two snapshots being diffed.
  //
  // BUT: `baselineSnap.spot` (GexHistorySnapshot.spot) is a REQUIRED field, always a real number,
  // regardless of which metric this is — unlike `current.spot`, which VEX/DEX/CHARM callers never
  // supply (see this function's own `current` param comment: "VEX/DEX/CHARM shifts have no
  // spot-relative resistance/support concept... stay unconstrained... exactly as before"). Passing
  // `baselineSnap.spot` unconditionally here constrained the EARLIER wall to one side of spot for
  // EVERY metric while the CURRENT wall stayed unconstrained for VEX/DEX/CHARM (current.spot
  // undefined) — comparing an unconstrained global-max pick (now) against a side-restricted pick
  // (earlier) for the exact same metric, which can surface a phantom wall "migration" (or mask a
  // real one) whenever that period's true strongest strike sat on the "wrong" side of spot at one
  // of the two timestamps but not the other. Gate the earlier side on the SAME spot-applicability
  // this function already uses for the current side, so VEX/DEX/CHARM stay unconstrained on BOTH
  // sides (true "exactly as before" symmetry) while GEX keeps its full #3214 side-constraint on
  // both sides unchanged.
  const spotConstrained = typeof current.spot === "number";
  const curWalls = wallsOf(now, current.spot);
  const earWalls = wallsOf(earlier, spotConstrained ? baselineSnap.spot : undefined);
  const wall_changes = {
    call_wall: wallChange(curWalls.callWall, earWalls.callWall, now, earlier),
    put_wall: wallChange(curWalls.putWall, earWalls.putWall, now, earlier),
  };

  const since_ms = current.ts - baselineSnap.ts;
  const elapsed = fmtElapsed(since_ms);

  // ── Summary: real numbers + a directional net-flow read. ──
  let netDelta = 0;
  for (const d of Object.values(delta_by_strike)) netDelta += d;
  const fmtK = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

  const parts: string[] = [];
  const cw = wall_changes.call_wall;
  if (cw.to != null && cw.grew_pct != null) {
    const verb = cw.grew_pct >= 0 ? "built" : "melted";
    parts.push(`the ${fmtK(cw.to)} ${spec.wallLabel} ${verb} ${cw.grew_pct >= 0 ? "+" : ""}${cw.grew_pct}%`);
  } else if (cw.to != null && cw.moved_pts != null && cw.moved_pts !== 0) {
    parts.push(`the ${spec.wallLabel} slid ${cw.moved_pts > 0 ? "up" : "down"} to ${fmtK(cw.to)}`);
  }
  if (flip_migration.delta_pts != null && flip_migration.delta_pts !== 0) {
    const dir = flip_migration.delta_pts > 0 ? "up" : "down";
    parts.push(`${spec.flipLabel} migrated ${dir} ${Math.abs(flip_migration.delta_pts)} pts`);
  } else if (flip_migration.to != null && flip_migration.from == null) {
    parts.push(`a ${spec.flipLabel} formed at ${fmtK(flip_migration.to)}`);
  }

  const lengthRead = spec.netRead(netDelta);
  const body =
    parts.length > 0
      ? `${parts.join(", ")} (${lengthRead}).`
      : `${spec.netNoun} moved ${fmtPremium(netDelta)} (${lengthRead}).`;
  const summary = `Over the last ${elapsed}: ${body}`;

  return {
    available: true,
    delta_by_strike,
    flip_migration,
    wall_changes,
    summary,
    since_ms,
    baseline_ts: baselineSnap.ts,
    ...(baselineCells ? { baseline_cells: baselineCells } : {}),
  };
}

/**
 * Diff the current GEX state against the EARLIEST snapshot still in the window to produce the
 * shift payload. `ring` is the full positioning-history ring (ascending by ts) INCLUDING the
 * just-appended current snapshot. With <2 usable snapshots → { available:false, status:'collecting' }
 * (never fabricated). Thin delegate over computeMetricShift with the GEX spec.
 */
function computeGexShift(
  ring: GexHistorySnapshot[],
  current: { ts: number; spot: number; flip: number | null; strike_totals: Record<string, number> }
): GexShift {
  return computeMetricShift(
    ring,
    current,
    (s) => (s.strike_totals ? { strike_totals: s.strike_totals, flip: s.flip, cells: s.gex_cells } : null),
    GEX_SHIFT_SPEC
  );
}

/**
 * VEX shift — same diff over each snapshot's `vex_strike_totals` / `vex_flip`. A snapshot is only
 * a usable baseline when it carries vex totals (legacy snapshots without them are skipped), so the
 * VEX shift stays 'collecting' until ≥2 snapshots written WITH vex totals exist. Never fabricated.
 *
 * Exported (same precedent as `computeGexEvents` above) so polygon-options-gex.test.ts can
 * exercise the shared `computeMetricShift` wall-pick logic directly with ring/current fixtures,
 * without having to drive the whole chain-building pipeline just to reach it.
 */
export function computeVexShift(
  ring: GexHistorySnapshot[],
  current: { ts: number; flip: number | null; strike_totals: Record<string, number> }
): GexShift {
  return computeMetricShift(
    ring,
    current,
    (s) =>
      s.vex_strike_totals
        ? {
            strike_totals: s.vex_strike_totals,
            flip: s.vex_flip ?? null,
            cells: s.vex_cells,
          }
        : null,
    VEX_SHIFT_SPEC
  );
}

/** DEX shift — diff over each snapshot's `dex_strike_totals`. */
function computeDexShift(
  ring: GexHistorySnapshot[],
  current: { ts: number; zero_level: number | null; strike_totals: Record<string, number> }
): GexShift {
  return computeMetricShift(
    ring,
    { ts: current.ts, flip: current.zero_level, strike_totals: current.strike_totals },
    (s) =>
      s.dex_strike_totals
        ? { strike_totals: s.dex_strike_totals, flip: null, cells: s.dex_cells }
        : null,
    DEX_SHIFT_SPEC
  );
}

/** CHARM shift — diff over each snapshot's `charm_strike_totals`. */
function computeCharmShift(
  ring: GexHistorySnapshot[],
  current: { ts: number; zero_level: number | null; strike_totals: Record<string, number> }
): GexShift {
  return computeMetricShift(
    ring,
    { ts: current.ts, flip: current.zero_level, strike_totals: current.strike_totals },
    (s) =>
      s.charm_strike_totals
        ? { strike_totals: s.charm_strike_totals, flip: null, cells: s.charm_cells }
        : null,
    CHARM_SHIFT_SPEC
  );
}

/**
 * Server-computed alert events — a PURE diff of the PRIOR history snapshot (the most recent one
 * BEFORE this sample) vs the CURRENT freshly-computed values. No new upstream calls/passes: every
 * input is already computed (current) or already stored (prior).
 *
 * Emits ONLY when ≥2 usable snapshots exist (so `ring` contains a real prior to diff) — NEVER
 * fabricated on the first sample. Returns:
 *   • undefined → cold history (<2 snapshots): client can't tell direction yet → omit the field.
 *   • []        → a prior exists but nothing crossed this sample.
 *
 * `ring` is the full positioning-history ring INCLUDING the just-appended current snapshot; the
 * prior is the latest snapshot strictly before `current.ts`.
 *
 * Exported (task #136) so polygon-options-gex.test.ts can exercise this pure diff directly with
 * ring/current fixtures — same "export a pure internal helper purely for direct unit testing"
 * precedent this file already sets with resolveHeatmapPageGuard/gexContractDedupeKey above. This
 * is the ONE place regime-transition events are derived; gex-regime-events.ts's
 * persistGexRegimeEvents and /api/cron/gex-alerts both consume this function's output rather than
 * re-deriving it, per the task's "one derivation, not two" requirement.
 */
export function computeGexEvents(
  ring: GexHistorySnapshot[],
  current: {
    ts: number;
    spot: number;
    flip: number | null;
    call_wall: number | null;
    put_wall: number | null;
    total: number;
  }
): GexEvent[] | undefined {
  const usable = ring
    .filter((s) => s && typeof s.ts === "number" && s.strike_totals)
    .sort((a, b) => a.ts - b.ts);
  // Prior = the most recent snapshot strictly before this sample. Need ≥2 to have a real prior.
  const prior = [...usable].reverse().find((s) => s.ts < current.ts) ?? null;
  if (!prior || usable.length < 2) return undefined; // cold → omit, never fabricate

  const events: GexEvent[] = [];
  const at = new Date(current.ts).toISOString();
  const fmt = (n: number) =>
    n.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 0 });

  // Recompute the prior's walls + net total from its stored per-strike totals (no extra calls).
  const priorWalls = wallsOf(prior.strike_totals, prior.spot);
  let priorTotal = 0;
  for (const v of Object.values(prior.strike_totals)) {
    const n = Number(v);
    if (Number.isFinite(n)) priorTotal += n;
  }
  const priorSpot = prior.spot;
  const curSpot = current.spot;

  // ── flip_crossed — spot moved across the gamma flip since the prior snapshot. ──
  // Use the prior flip as the shared reference level both ends are measured against, so a side
  // change is an unambiguous crossing of one stable level (not an artifact of the flip drifting).
  if (prior.flip != null && priorSpot > 0 && curSpot > 0) {
    const wasAbove = priorSpot >= prior.flip;
    const isAbove = curSpot >= prior.flip;
    if (wasAbove !== isAbove) {
      const intoLong = isAbove; // above flip = long-gamma regime
      events.push({
        type: "flip_crossed",
        severity: intoLong ? "info" : "warn",
        message: `Spot crossed the gamma flip (${fmt(prior.flip)}) ${intoLong ? "into LONG gamma — range-bound, fade extremes" : "into SHORT gamma — momentum / vol expansion, moves accelerate"}.`,
        level: prior.flip,
        direction: intoLong ? "into long gamma" : "into short gamma",
        from_value: priorSpot,
        to_value: curSpot,
        at,
      });
    }
  }

  // ── wall_broken — spot crossed ABOVE the call wall or BELOW the put wall. ──
  // Reference the PRIOR snapshot's walls (the level that was in place when the move started).
  if (priorWalls.callWall != null && priorSpot > 0 && curSpot > 0) {
    if (priorSpot <= priorWalls.callWall && curSpot > priorWalls.callWall) {
      events.push({
        type: "wall_broken",
        severity: "warn",
        message: `Spot broke ABOVE the call wall (${fmt(priorWalls.callWall)}) — gamma resistance gave way; room higher opens up.`,
        level: priorWalls.callWall,
        direction: "above call wall",
        from_value: priorSpot,
        to_value: curSpot,
        at,
      });
    }
  }
  if (priorWalls.putWall != null && priorSpot > 0 && curSpot > 0) {
    if (priorSpot >= priorWalls.putWall && curSpot < priorWalls.putWall) {
      events.push({
        type: "wall_broken",
        severity: "warn",
        message: `Spot broke BELOW the put wall (${fmt(priorWalls.putWall)}) — gamma support gave way; downside opens up.`,
        level: priorWalls.putWall,
        direction: "below put wall",
        from_value: priorSpot,
        to_value: curSpot,
        at,
      });
    }
  }

  // ── regime_flipped — gex posture (long↔short) changed since the prior snapshot. ──
  // Posture is spot-vs-flip measured at EACH end with that end's own flip (the live regime read).
  const priorPosture =
    prior.flip != null && priorSpot > 0 ? (priorSpot >= prior.flip ? "long" : "short") : null;
  const curPosture =
    current.flip != null && curSpot > 0 ? (curSpot >= current.flip ? "long" : "short") : null;
  if (priorPosture != null && curPosture != null && priorPosture !== curPosture) {
    const intoLong = curPosture === "long";
    events.push({
      type: "regime_flipped",
      severity: intoLong ? "info" : "warn",
      message: `Gamma regime flipped ${priorPosture} → ${curPosture}${current.flip != null ? ` (flip ${fmt(current.flip)})` : ""} — ${intoLong ? "dealers now long gamma, expect mean-reversion" : "dealers now short gamma, expect trend / vol expansion"}.`,
      direction: `${priorPosture} → ${curPosture}`,
      from_value: prior.flip,
      to_value: current.flip,
      at,
    });
  }

  // ── net_gex_sign_flipped — total net GEX changed sign (market-wide regime shift). ──
  if (
    Number.isFinite(priorTotal) &&
    Number.isFinite(current.total) &&
    priorTotal !== 0 &&
    current.total !== 0 &&
    Math.sign(priorTotal) !== Math.sign(current.total)
  ) {
    const toPos = current.total > 0;
    events.push({
      type: "net_gex_sign_flipped",
      severity: toPos ? "info" : "warn",
      message: `Net dealer GEX flipped ${toPos ? "NEGATIVE → POSITIVE — book now net long gamma (stabilizing)" : "POSITIVE → NEGATIVE — book now net short gamma (destabilizing)"}.`,
      direction: toPos ? "negative → positive" : "positive → negative",
      from_value: priorTotal,
      to_value: current.total,
      at,
    });
  }

  return events; // [] when a prior exists but nothing crossed
}

/**
 * Dealer GEX heatmap for `underlying` (default SPY): a (strike × expiry) matrix of
 * NET dealer dollar-gamma, computed ONCE and cached server-side (in-memory + Redis)
 * so 500 concurrent users read one matrix and never trigger a per-user chain fetch.
 *
 * Sign convention MIRRORS aggregateGexRows exactly: per contract dollar gamma is
 * `gamma × open_interest × 100 × spot`; calls add it, puts subtract it. Summed per
 * (strike, expiry) cell → net dealer gamma. On any Polygon failure / empty chain this
 * returns null (never fabricates gamma).
 *
 * NOTE: SPY (equity ETF options) is used by default — listed directly under "SPY".
 * SPX index options live under I:SPX; this fn supports it but the desk GEX walls use
 * SPX, so SPY here gives a liquid, broadly-comparable dealer gamma surface.
 */
export async function fetchGexHeatmap(
  underlying = "SPX",
  { forceRefresh = false }: { forceRefresh?: boolean } = {}
): Promise<GexHeatmap | null> {
  if (!polygonConfigured()) return null;
  // Multi-ticker: index tickers → I:* index roots; equities/ETFs used directly.
  const { root, optionsRoot } = resolveOptionsRoot(underlying);
  if (!root) return null;
  // ONE cache key per ticker → GEX + VEX share a single cached chain fetch.
  const cacheKey = `${GEX_HEATMAP_CACHE_PREFIX}:${root}`;
  const now = Date.now();
  const baseTtlMs = gexHeatmapCacheMsFor(root);

  // ── Fast-move freshness bypass (WARM PRESETS ONLY) ───────────────────────────
  // For the ~11 warm presets, SHORTEN the acceptable cache age when that ticker has moved >0.5%
  // across its in-window ring (recorded on each fresh compute below) so the matrix re-syncs to the
  // new level sooner.
  //
  // NOTE ON THE NUMBERS: this comment used to say the base TTL was "a flat ~20s" and that
  // off-preset names "keep the full 20s TTL". That has not been true since the base dropped to 5s
  // (`GEX_HEATMAP_CACHE_SEC ?? 5`, gexHeatmapCacheMs above) — every ticker is served on a 5s TTL,
  // preset or not. The stale text actively misled a reader into believing off-preset names served
  // 4x staler GEX than they do, and it was cited as fact in a cost estimate before anyone checked
  // the constant. Kept as a warning: at DEFAULT config this bypass is a no-op, because
  // min(5s, GEX_HEATMAP_FAST_MOVE_SEC ?? 5) == 5s. It only bites when the two env vars are set to
  // different values in a deployed environment.
  const fastMove = isHeatmapPreset(root) && isHeatmapFastMove(root);
  const ttlMs = fastMove ? Math.min(baseTtlMs, GEX_HEATMAP_FAST_MOVE_TTL_MS) : baseTtlMs;

  if (!forceRefresh) {
    const mem = cachedHeatmaps.get(cacheKey);
    // Serve within TTL even when the matrix was built before the ET date rollover — finalize
    // prunes past expiry columns instead of forcing a cold rebuild (which can hand off unpruned
    // stale data via awaitHeatmapBuildWithBlockCap and trip data-correctness at midnight).
    if (mem && gexHeatmapCacheEntryWithinTtl(mem.at, now, ttlMs)) {
      return finalizeHeatmapForServe(cacheKey, mem.data);
    }

    let redisHit: { at: number; data: GexHeatmap } | null = null;
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      redisHit = await sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey);
      if (redisHit && gexHeatmapCacheEntryWithinTtl(redisHit.at, now, ttlMs)) {
        setCachedHeatmap(cacheKey, redisHit);
        return finalizeHeatmapForServe(cacheKey, redisHit.data);
      }
    } catch {
      /* redis optional */
    }

    // Stale-while-revalidate: cron warms once/min but fresh TTL is ~20s (5s during fast-move).
    // Without this, every TTL-boundary miss blocks callers on a full chain rebuild (cold desk
    // 20–120s → Cloudflare 502). Fast-move shortens accept-age, not whether we may block.
    const stale = tryStaleWhileRevalidateHeatmap(
      cacheKey,
      root,
      optionsRoot,
      now,
      ttlMs,
      baseTtlMs,
      mem,
      redisHit
    );
    if (stale) return finalizeHeatmapForServe(cacheKey, stale);
  }

  // ── Single-flight (#9): coalesce concurrent cache-miss builds for this ticker ──
  // A cold preset under organic burst (or the warm cron racing a user GET) would otherwise fire
  // N concurrent chain fetches for the SAME ticker. Share ONE in-flight build. forceRefresh shares
  // with other forceRefresh callers but not with normal builds (it intentionally bypasses cache).
  const inflightKey = forceRefresh ? `${cacheKey}:force` : cacheKey;
  const memAtMiss = cachedHeatmaps.get(cacheKey);
  let redisAtMiss: { at: number; data: GexHeatmap } | null = null;
  if (!memAtMiss) {
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      redisAtMiss = await sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey);
    } catch {
      /* redis optional */
    }
  }

  const existing = heatmapInflight.get(inflightKey);
  if (existing) {
    return awaitHeatmapBuildWithBlockCap(existing, cacheKey, memAtMiss, redisAtMiss, now, {
      forceRefresh,
    });
  }

  let clusterBuildLockKey: string | null = null;
  let clusterBuildLockAcquired = true;
  try {
    const { sharedCacheSetNx } = await import("../shared-cache");
    clusterBuildLockKey = `gex:heatmap:build-lock:${inflightKey}`;
    clusterBuildLockAcquired = await sharedCacheSetNx(
      clusterBuildLockKey,
      { at: now },
      HEATMAP_CLUSTER_BUILD_LOCK_SEC
    );
  } catch {
    clusterBuildLockAcquired = true;
  }

  if (!clusterBuildLockAcquired) {
    const peer = await pollPeerHeatmapCache(cacheKey, now, ttlMs, gexHeatmapMaxBlockMs());
    if (peer) return finalizeHeatmapForServe(cacheKey, peer);
  }

  const build = buildGexHeatmapUncached(root, optionsRoot, cacheKey, now, baseTtlMs).finally(
    () => {
      heatmapInflight.delete(inflightKey);
      if (clusterBuildLockKey) {
        void import("../shared-cache").then(({ sharedCacheDel }) =>
          sharedCacheDel(clusterBuildLockKey!).catch(() => undefined)
        );
      }
    }
  );
  heatmapInflight.set(inflightKey, build);
  return awaitHeatmapBuildWithBlockCap(build, cacheKey, memAtMiss, redisAtMiss, now, {
    forceRefresh,
  });
}

/**
 * Degraded matrix from UW `/spot-exposures/strike` when Polygon chain snapshots return 403/empty.
 * All-expiry dealer gamma ladder — clearly labeled in the regime read so members know it's not the
 * canonical Polygon OI chain. Still real UW data (not fabricated).
 */
async function buildGexHeatmapFromUwStrikeExposures(
  root: string,
  spot: number,
  changePct: number | null,
  now: number,
  cacheKey: string,
  ttlMs: number
): Promise<{ heatmap: GexHeatmap | null; fetchFailed: boolean }> {
  try {
    const { fetchUwSpotExposuresByStrikeResult } = await import("./unusual-whales");
    // `fetchUwSpotExposuresByStrikeResult`'s `failed` flag is the one signal that distinguishes
    // "UW confirmed there are no exposures for this root" from "the UW call itself never got an
    // answer" (403 / circuit-breaker-open / exhausted retries) — see that function's own doc
    // comment. The plain `fetchUwSpotExposuresByStrike` this replaces could not tell those apart,
    // which is exactly the ambiguity `buildGexHeatmapUncached`'s chain-less negative cache must
    // not inherit (see NO_CHAIN_NEGATIVE_TTL_SEC's doc comment).
    const { rows, failed } = await fetchUwSpotExposuresByStrikeResult(root, 500);
    if (!rows?.length) return { heatmap: null, fetchFailed: failed };

    const today = todayEtYmd();
    const { lo, hi } = resolveHeatmapStrikeBounds(spot, root);

    const gexStrikeTotals: Record<string, number> = {};
    const vexStrikeTotals: Record<string, number> = {};
    const dexStrikeTotals: Record<string, number> = {};
    const charmStrikeTotals: Record<string, number> = {};
    const gexCells: Record<string, Record<string, number>> = {};
    const vexCells: Record<string, Record<string, number>> = {};
    const dexCells: Record<string, Record<string, number>> = {};
    const charmCells: Record<string, Record<string, number>> = {};
    const strikes: number[] = [];

    let totalGamma = 0;
    let totalVanna = 0;
    let totalDelta = 0;
    let totalCharm = 0;

    for (const r of rows) {
      const strike = Number(r.strike ?? r.strike_price);
      if (!Number.isFinite(strike) || strike <= 0 || strike < lo || strike > hi) continue;

      const callG = Number(r.call_gamma_oi ?? r.call_gex ?? 0);
      const putG = Number(r.put_gamma_oi ?? r.put_gex ?? 0);
      const netG = (Number.isFinite(callG) ? callG : 0) + (Number.isFinite(putG) ? putG : 0);
      if (netG === 0) continue;

      const callV = Number(r.call_vanna_oi ?? 0);
      const putV = Number(r.put_vanna_oi ?? 0);
      const netV = (Number.isFinite(callV) ? callV : 0) + (Number.isFinite(putV) ? putV : 0);

      const callD = Number(r.call_delta_oi ?? 0);
      const putD = Number(r.put_delta_oi ?? 0);
      const netD = (Number.isFinite(callD) ? callD : 0) + (Number.isFinite(putD) ? putD : 0);

      const callC = Number(r.call_charm_oi ?? 0);
      const putC = Number(r.put_charm_oi ?? 0);
      const netC = (Number.isFinite(callC) ? callC : 0) + (Number.isFinite(putC) ? putC : 0);

      const sk = String(strike);
      gexStrikeTotals[sk] = netG;
      vexStrikeTotals[sk] = netV;
      dexStrikeTotals[sk] = netD;
      charmStrikeTotals[sk] = netC;
      gexCells[sk] = { [today]: netG };
      vexCells[sk] = { [today]: netV };
      dexCells[sk] = { [today]: netD };
      charmCells[sk] = { [today]: netC };
      strikes.push(strike);
      totalGamma += netG;
      totalVanna += netV;
      totalDelta += netD;
      totalCharm += netC;
    }

    // UW genuinely answered here (rows.length > 0, above) — this is a real filter outcome (every
    // row fell outside the strike band or netted to zero gamma), not a fetch failure.
    if (!strikes.length) return { heatmap: null, fetchFailed: false };
    strikes.sort((a, b) => b - a);

    const gexFlip = computeZeroGammaFlip(gexStrikeTotals, spot);
    const gexLevels = computeGexRegime(gexStrikeTotals, spot, gexFlip, null);
    const vexLevels = computeVexRegime(vexStrikeTotals, totalVanna);
    const dexZero = computeZeroGammaFlip(dexStrikeTotals, spot);
    const dexRegime = computeDexRegime(totalDelta);
    const charmZero = computeZeroGammaFlip(charmStrikeTotals, spot);
    const charmRegime = computeCharmRegime(totalCharm);

    const calculatedAt = new Date(now).toISOString();
    const heatmap: GexHeatmap = {
      underlying: root,
      spot,
      change_pct: changePct,
      asof: calculatedAt,
      calculation_id: `${root}:${now}`,
      calculated_at: calculatedAt,
      // spot was resolved by the caller just before this fallback ran — `now` is the closest
      // instant this function has to it. chain_timestamp is this fallback's OWN read (the UW
      // strike-exposures fetch above), a genuinely later instant.
      spot_timestamp: calculatedAt,
      chain_timestamp: new Date().toISOString(),
      expires_at: new Date(now + ttlMs).toISOString(),
      expiries: [today],
      near_term_expiries: [today],
      strikes,
      max_pain: null,
      gex: {
        cells: gexCells,
        strike_totals: gexStrikeTotals,
        call_wall: gexLevels.callWall,
        put_wall: gexLevels.putWall,
        total: totalGamma,
        flip: gexFlip,
        // `walls_by_horizon` is DELIBERATELY OMITTED on this degraded path — do not "complete" it.
        //
        // This fallback has no expiry axis. UW `/spot-exposures/strike` returns an ALL-EXPIRY
        // dealer-gamma ladder with no per-row expiry, and the loop above files every strike under a
        // single synthetic `{ [today]: net }` column. Running wallsByHorizon over those cells would
        // therefore return the SAME all-expiry wall in the 0DTE, 3DTE and 7DTE buckets and label
        // the first one "0DTE" — a whole-chain number presented as today's, which is worse than the
        // absent field it replaces. Omission is the honest answer: an optional field left off says
        // "not computable here", where three identical buckets assert a DTE breakdown that does not
        // exist in the source.
        regime: {
          flip: gexFlip,
          posture: gexLevels.regime.posture,
          read:
            `${gexLevels.regime.read} (UW all-expiry dealer gamma — Polygon chain unavailable; levels are live UW OI, not the canonical near-term Polygon matrix.)`,
        },
      },
      vex: {
        cells: vexCells,
        strike_totals: vexStrikeTotals,
        pos_wall: vexLevels.posWall,
        neg_wall: vexLevels.negWall,
        total: totalVanna,
        flip: computeZeroGammaFlip(vexStrikeTotals, spot),
        regime: vexLevels.regime,
      },
      dex: {
        cells: dexCells,
        strike_totals: dexStrikeTotals,
        total: totalDelta,
        zero_level: dexZero,
        regime: dexRegime,
      },
      charm: {
        cells: charmCells,
        strike_totals: charmStrikeTotals,
        total: totalCharm,
        zero_level: charmZero,
        regime: charmRegime,
      },
      shift: { available: false, status: "collecting" },
      vex_shift: { available: false, status: "collecting" },
      dex_shift: { available: false, status: "collecting" },
      charm_shift: { available: false, status: "collecting" },
      source: "polygon",
      data_delay: "UW spot-exposures fallback (Polygon chain cold)",
    };

    const entry = { at: now, data: heatmap };
    setCachedHeatmap(cacheKey, entry);
    void import("../shared-cache").then(({ sharedCacheSet }) =>
      sharedCacheSet(cacheKey, entry, gexHeatmapRedisTtlSec())
    );
    console.warn(
      `[gex-heatmap] built UW strike-exposure fallback matrix for ${root} @ ${spot} (${strikes.length} strikes) — Polygon chain unavailable`
    );
    return { heatmap, fetchFailed: false };
  } catch (err) {
    console.warn(
      `[gex-heatmap] UW strike-exposure fallback failed for ${root}:`,
      err instanceof Error ? err.message : String(err)
    );
    // An exception reaching here is something going wrong mid-build (not the exposure fetch
    // itself, which already resolves its own failures to `failed:true` without throwing) — treat
    // it the same as a fetch failure for the negative-cache decision below rather than risk
    // marking a root chain-less off a local bug.
    return { heatmap: null, fetchFailed: true };
  }
}

/**
 * The uncached matrix BUILD: resolve spot, fetch the banded chain, compute the full GEX/VEX/DEX/
 * CHARM matrix + levels + shift + history context, then cache it (in-memory + Redis). Always
 * caches via the FULL base TTL (`baseTtlMs`) — the fast-move bypass only shortens how long a
 * SERVED entry is accepted, never how long it's stored. Wrapped by fetchGexHeatmap's single-flight
 * so only one of these runs per ticker at a time.
 */
async function buildGexHeatmapUncached(
  root: string,
  optionsRoot: string,
  cacheKey: string,
  now: number,
  ttlMs: number
): Promise<GexHeatmap | null> {
  // Short-circuit BEFORE any upstream call for a root already confirmed chain-less (Polygon 0
  // contracts + UW fallback also empty) within the last NO_CHAIN_NEGATIVE_TTL_SEC — see that
  // constant's doc comment for the incident this closes. Skips the spot fetch too (not just the
  // chain/UW fallback) since a chain-less name's matrix is all-empty regardless of spot.
  if (await isKnownNoChainTicker(root)) {
    return emptyHeatmap(root, { spot: 0, changePct: null, now, cacheKey, ttlMs, spotSource: undefined });
  }
  // Resolve spot + day change% from the same root. INDEX roots (I:SPX/NDX/RUT/VIX) must use
  // the indices snapshot — the stocks snapshot returns no row for I:* and yields spot 0.
  const snap = await resolveSpotSnapshot(optionsRoot);
  const spot = snap?.price ?? 0;
  const spotSource = snap?.source;
  // Captured the instant the spot read actually completed — genuinely earlier than the chain
  // read below, and both earlier than `asof`/`calculated_at` (stamped once the whole build
  // finishes). See the calculation-envelope comment on GexHeatmap for why these are separate.
  const spotTimestamp = new Date().toISOString();
  // Graceful empty: no spot (thin / unknown / dead name) → valid empty payload, NOT a throw.
  // CRITICAL: cache this empty result with the SAME ctx the sibling empty paths pass (below),
  // otherwise a dead/unknown ticker re-runs resolveSpotSnapshot — a fresh Polygon spot fetch —
  // on EVERY poll (a per-poll upstream spot leak). A short negative-cache TTL is enough to absorb
  // the poll storm without pinning a transient outage too long: a name that just had no spot this
  // instant shouldn't be frozen empty for the full 20s matrix TTL once it recovers.
  if (!(spot > 0)) {
    return emptyHeatmap(root, {
      spot: 0,
      changePct: null,
      now,
      cacheKey,
      ttlMs: Math.min(ttlMs, EMPTY_SPOT_NEGATIVE_TTL_MS),
      spotSource: undefined,
    });
  }
  const changePct = snap?.change_pct ?? null;

  // Feed the per-ticker fast-move ring on every fresh PRESET compute so isHeatmapFastMove can
  // actually fire on the next cache-read; without this the ring stays empty and the bypass above
  // is dead code (the SAME bug the SPX desk bundle's recordSpxPriceObservation call guards against).
  // Preset-only — keeps the ring map bounded to ~11 keys.
  if (isHeatmapPreset(root)) recordHeatmapPriceObservation(root, spot);

  // Band sizing stays RELATIVE (% of spot) so it works for $5 and $900 names.
  const [chainResult, dividendYieldQ] = await Promise.all([
    fetchHeatmapBand(optionsRoot, spot, root),
    resolveHeatmapDividendYield(root, spot),
  ]);
  const contracts = chainResult.contracts;
  const chainTruncated = chainResult.truncated;
  const chainTimestamp = new Date().toISOString();
  if (!contracts.length) {
    console.warn(
      `[gex-heatmap] 0 contracts for ${optionsRoot} @ ${spot} via ${hostOf(BASE)} — trying UW strike-exposure fallback.`
    );
    const uwResult = await buildGexHeatmapFromUwStrikeExposures(
      root,
      spot,
      changePct,
      now,
      cacheKey,
      ttlMs
    );
    if (uwResult.heatmap) return uwResult.heatmap;
    // Both Polygon AND UW came up empty for this root — but ONLY mark the negative cache when
    // BOTH upstreams are CONFIRMED empty (chainResult.fetchFailed / uwResult.fetchFailed both
    // false). A 0-contracts result can also mean the Polygon full-chain request or the UW
    // exposures request simply never got an answer (403/429/5xx/timeout/circuit-breaker-open —
    // see fetchHeatmapBandUnfiltered's and fetchUwSpotExposuresByStrikeResult's own doc comments
    // for why `null`/`failed` is indistinguishable from "confirmed empty" one level down without
    // this flag) — pinning THAT for 10 minutes would reintroduce exactly the kind of silent,
    // long-lived false negative this negative cache exists to avoid, just shifted from "never
    // negative-cache a transient blip" to "confidently negative-cache one". A transient failure
    // instead falls through to the normal (short) empty-heatmap path below and is retried on the
    // next ordinary rebuild cycle, same as before this negative cache existed.
    if (!chainResult.fetchFailed && !uwResult.fetchFailed) {
      markNoChainTicker(root, now);
    }
    return emptyHeatmap(root, { spot, changePct, now, cacheKey, ttlMs, spotSource });
  }

  const today = todayEtYmd();
  // Net dealer GAMMA + VANNA + DELTA + CHARM per (strike, expiry) in ONE chain pass. ALL four use
  // the SAME call(+)/put(−) dealer-sign convention as aggregateGexRows — NO extra fetch/pass.
  const gammaCellMap = new Map<number, Map<string, number>>();
  const vannaCellMap = new Map<number, Map<string, number>>();
  const deltaCellMap = new Map<number, Map<string, number>>();
  const charmCellMap = new Map<number, Map<string, number>>();
  const expirySet = new Set<string>();
  const seenContracts = new Set<string>();
  let totalGamma = 0;
  let totalVanna = 0;
  let totalDelta = 0;
  let totalCharm = 0;

  /**
   * Accumulate ONE contract into all four metric cell-maps using the SAME math/sign convention
   * the matrix has always used (UNCHANGED — including the #92 spot²·0.01 GEX scale). Factored into
   * a closure so the IDENTICAL accumulation runs over BOTH the main banded snapshot AND the bounded
   * far-dated targeted fetches below, without duplicating the per-greek math (a copy would risk the
   * two paths drifting). Returns nothing; mutates the cell-maps + running totals captured above.
   */
  function accumulateContract(c: ChainContract): void {
    const dedupeKey = gexContractDedupeKey(c, today);
    if (!dedupeKey) return;
    if (seenContracts.has(dedupeKey)) return;
    seenContracts.add(dedupeKey);

    const strike = Number(c.details?.strike_price);
    const expiry = String(c.details?.expiration_date ?? "").slice(0, 10);
    const gamma = Number(c.greeks?.gamma ?? 0);
    const delta = Number(c.greeks?.delta ?? 0);
    const oi = Number(c.open_interest ?? 0);
    const iv = Number(c.implied_volatility ?? 0);
    const type = String(c.details?.contract_type ?? "").toLowerCase();
    if (!Number.isFinite(strike) || strike <= 0 || !expiry || expiry < today) return;
    if (!oi) return; // no open interest → skip, never fabricate
    const sign = type === "call" ? 1 : type === "put" ? -1 : 0;
    if (sign === 0) return;

    // Deliverable shares per contract — 100 for standard listed options, but a corporate
    // action (split/merger/special dividend) can mint ADJUSTED contracts with a non-100
    // multiplier. Use the REAL value from the snapshot `details` so GEX/VEX/DEX/CHARM notional
    // is correct for those; default to 100 when the field is absent/invalid (the overwhelming
    // common case → byte-identical to the previous hardcoded ×100).
    const sharesPerContract =
      Number.isFinite(c.details?.shares_per_contract) && (c.details?.shares_per_contract ?? 0) > 0
        ? Number(c.details?.shares_per_contract)
        : 100;

    // ── GEX: gamma × oi × 100 × spot² × 0.01 (SpotGamma per-1%-move $-gamma), call +/put − ──
    // The extra `× spot × 0.01` converts raw dollar-gamma (per $1 underlying move) into the
    // industry-standard dealer $-gamma per 1% move (SpotGamma/Barchart convention), so our GEX
    // magnitudes match competitor scale. NOTE: VEX (~below) and CHARM use the distinct notional
    // `× 100 × spot` convention (per-1-unit-σ / per-year) — they are NOT on this per-1%-move scale.
    if (gamma) {
      const signedGamma = sign * gamma * oi * sharesPerContract * spot * spot * 0.01;
      if (signedGamma !== 0) {
        expirySet.add(expiry);
        const byExpiry = gammaCellMap.get(strike) ?? new Map<string, number>();
        byExpiry.set(expiry, (byExpiry.get(expiry) ?? 0) + signedGamma);
        gammaCellMap.set(strike, byExpiry);
        totalGamma += signedGamma;
      }
    }

    // ── DEX: net DEALER dollar-delta = −(net option delta of OI) × 100 × spot ─────────────────
    // UNLIKE gamma (always ≥0, so the call(+)/put(−) dealer sign is what creates the bipolar
    // signal), `delta` is ALREADY signed by option type (calls 0..1, puts −1..0). So the net
    // option delta of the open interest is simply Σ(delta · OI) — applying the gamma-style
    // `sign` here too would DOUBLE-SIGN it (puts: (−1)·negative = positive), forcing net DEX
    // permanently positive (posture stuck "long", no zero-level, one-color cells).
    //
    // Convention (SpotGamma/FlashAlpha dealer-DEX): Σ(delta · OI) is the CUSTOMER/aggregate net
    // option delta; dealers are the COUNTERPARTY to that open interest, so the dealer's delta
    // book is the NEGATION: dealerDelta = −Σ(delta · OI). We negate explicitly here so the
    // posture read is oriented correctly — positive dealer delta ⇒ dealers net LONG delta ⇒ they
    // SELL rallies / BUY dips ⇒ mean-reverting ⇒ STABILIZING (and negative ⇒ DESTABILIZING).
    if (Number.isFinite(delta) && delta !== 0) {
      const signedDelta = -(delta * oi * sharesPerContract * spot);
      if (signedDelta !== 0 && Number.isFinite(signedDelta)) {
        expirySet.add(expiry);
        const byExpiry = deltaCellMap.get(strike) ?? new Map<string, number>();
        byExpiry.set(expiry, (byExpiry.get(expiry) ?? 0) + signedDelta);
        deltaCellMap.set(strike, byExpiry);
        totalDelta += signedDelta;
      }
    }

    // ── VEX + CHARM: closed-form greeks needing T + σ. Compute the year-fraction ONCE. ──
    const t = yearsToExpiry(expiry, today);

    // VEX: closed-form vanna × oi × 100 × spot, call +/put −.
    // Skip contracts with missing IV, T<=0, or σ<=0 (vannaPerShare returns 0 → skipped).
    // dollar_vanna is per 1.00 change in sigma (= 100 vol-points; IV is decimal here).
    // CONVENTION: VEX keeps the notional `× 100 × spot` scaling (its own per-1-unit-σ standard) —
    // DISTINCT from GEX's per-1%-move scale (× spot² × 0.01) above. Do not align the two.
    const vps = vannaPerShare(spot, strike, t, iv, dividendYieldQ);
    if (vps !== 0) {
      const signedVanna = sign * vps * oi * sharesPerContract * spot;
      if (signedVanna !== 0 && Number.isFinite(signedVanna)) {
        expirySet.add(expiry);
        const byExpiry = vannaCellMap.get(strike) ?? new Map<string, number>();
        byExpiry.set(expiry, (byExpiry.get(expiry) ?? 0) + signedVanna);
        vannaCellMap.set(strike, byExpiry);
        totalVanna += signedVanna;
      }
    }

    // CHARM: closed-form charm × oi × 100 × spot, call +/put −. SAME guard as vanna (skip when
    // T<=0 or σ<=0 → charmPerShare returns 0). dollar-charm scaling MIRRORS dollar-vanna (the
    // notional `× 100 × spot` convention, per-year — DISTINCT from GEX's per-1%-move × spot² × 0.01
    // scale above); the per-unit-time is YEARS of time-to-expiry (ACT/365), so it reads as net
    // dealer delta decay per year. Charm is type-independent ONLY at q=0 — with a real dividend
    // yield (SPY/QQQ/IWM etc.) call and put charm diverge, so the contract's own `type` is passed
    // through to get the correct per-type value (see charmPerShare's docstring); the dealer
    // call(+)/put(−) sign is still applied here at accumulation.
    const cps = charmPerShare(spot, strike, t, iv, dividendYieldQ, type === "put" ? "put" : "call");
    if (cps !== 0) {
      const signedCharm = sign * cps * oi * sharesPerContract * spot;
      if (signedCharm !== 0 && Number.isFinite(signedCharm)) {
        expirySet.add(expiry);
        const byExpiry = charmCellMap.get(strike) ?? new Map<string, number>();
        byExpiry.set(expiry, (byExpiry.get(expiry) ?? 0) + signedCharm);
        charmCellMap.set(strike, byExpiry);
        totalCharm += signedCharm;
      }
    }
  }

  // Main banded snapshot — every expiry inside the heatmap strike band (near-term dailies /
  // weeklies dominate this single paginated pass).
  //
  // BATCHED event-loop yield — this loop was the one unyielded hot loop #4822/#4836 missed.
  // `accumulateContract` runs real closed-form BS math per contract (vannaPerShare/charmPerShare —
  // exp()/erf-approximation, not cheap arithmetic) over the FULL banded chain (SPX confirmed
  // 11K+ contracts), and it runs FIRST, before the maxPainByExpiry/depth-block loops #4822/#4836
  // already yield inside. Measured live 2026-10-07 (after both of those fixes had been in
  // production for weeks): ALB `TargetResponseTime` p99/Max was STILL spiking into the 60-106s
  // range during pre-open warm-up, timed almost exactly against `cron/meridian-warm` elapsed=
  // 40-85s — the same magnitude the original 2026-09-11 incident measured (58-70s), i.e. the
  // prior fix did not hold. #4822's own "RTH check" note named this exact failure mode in
  // advance ("anything still spiking into double-digit seconds means the yield granularity
  // needs tightening further") but the fix that landed only touched the two DOWNSTREAM loops,
  // never this upstream one, which is the largest (every contract in the chain, not one expiry
  // or one near-term subset at a time).
  //
  // Per-contract yields would be wrong here, unlike the per-expiry (~20-23 iterations) loop
  // below: an 11K+-contract chain would mean 11K+ setImmediate hops, and macrotask scheduling
  // overhead at that volume would itself add meaningful wall-clock. Batching every
  // ACCUMULATE_CONTRACT_YIELD_BATCH keeps the max contiguous block small (one batch's worth of
  // per-contract math) while keeping the yield COUNT in the same ballpark as the other loops in
  // this function (~22 yields for an 11K-contract chain at the chosen batch size).
  let contractsSinceYield = 0;
  for (const c of contracts) {
    accumulateContract(c);
    contractsSinceYield += 1;
    if (contractsSinceYield >= ACCUMULATE_CONTRACT_YIELD_BATCH) {
      contractsSinceYield = 0;
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  // ── FAR-DATED expiries (monthly / quarterly OpEx) ─────────────────────────────
  // The near-term pass above is dominated by dailies/weeklies; the dominant dealer-gamma walls
  // park at the standard monthly / quarterly OpEx OI (e.g. a huge wall on the Sept monthly), which
  // a near-only view never shows. We add a BOUNDED set of standard 3rd-Friday monthlies (quarterly
  // OpEx is a subset) out ~6 months as extra columns. The paginated main-band fetch may have
  // *partially* touched one of these expiries (a few strikes inside the band) — that must NOT
  // skip the dedicated per-expiry fetch or far columns stay sparse (QQQ: ~12/67 strikes). Contract-
  // level dedupe in accumulateContract prevents double-counting overlap between the two passes.
  // Bounded to FAR_DATED_MAX_TARGETS; each is a cheap ±2% single-expiry band. Best-effort.
  // SETTLED EXPIRIES ARE DROPPED HERE, once, so EVERY derivation below inherits it: the near-term
  // axis, the far-dated union, the shared column list, the structural levels, and — the one that
  // actually misled members — max pain's front-expiry scope.
  //
  // Gamma collapses at settlement but OPEN INTEREST does not vanish until the provider drops the
  // contracts, and that asymmetry is what made this survive. Measured on prod 2026-08-12 at 23:46
  // ET: `2026-08-11` had already settled, contributed ZERO gamma (a dead leftmost "$0.0K" column),
  // yet still produced the headline "MAX PAIN 771" off its stale OI. On SPY/SPX dailies that is
  // every trading evening — exactly when an overnight desk is read.
  //
  // `liveExpiries` keeps today's expiry until the 4pm ET close (it is the 0DTE board — dropping it
  // during RTH would be a worse bug) and returns the list UNCHANGED if everything is settled, so
  // this can never blank the matrix.
  const liveSorted = liveExpiries(Array.from(expirySet).sort(), new Date(now));
  const liveExpirySet = new Set(liveSorted);
  const nearestSorted = liveSorted;
  const nearTermAxis = nearestSorted.slice(0, NEAR_TERM_EXPIRY_COUNT);
  const lastNearTerm = nearTermAxis[nearTermAxis.length - 1] ?? today;
  const farTargets = farDatedTargetExpiries(today, lastNearTerm);
  const farToFetch = farDatedExpiriesToFetch(farTargets);
  if (farToFetch.length > 0) {
    // Bounded fan-out (≤ FAR_DATED_MAX_TARGETS per ticker) through the SHARED rate-limited funnel
    // (every fetchChainBand call goes via polygonTrackedFetch), so even with the warm cron firing
    // all presets at once these can't trip the 429 breaker on the live desk / GEX path. Each is a
    // tight ±2% single-expiry band → ~1 page. Settled independently so one empty/failed far date
    // can't abort the rest — best-effort, the near-term matrix is never blocked.
    const farResults = await Promise.allSettled(
      farToFetch.map((expiry) => fetchChainBand(optionsRoot, spot, expiry, 0.02))
    );
    for (const r of farResults) {
      if (r.status !== "fulfilled") continue;
      for (const c of r.value) accumulateContract(c);
    }
  }

  if (expirySet.size === 0) {
    return emptyHeatmap(root, { spot, changePct, now, cacheKey, ttlMs, spotSource });
  }

  // SHARED expiry axis (ascending) = the nearest NEAR_TERM_EXPIRY_COUNT expiries (UNCHANGED
  // near-term behavior) UNION the far-dated monthly/quarterly targets that actually printed.
  // De-duped + sorted ascending so the matrix columns read left→right in calendar order, with the
  // far-dated columns appended after the near-term block. Bounded by construction (near cap + the
  // far-target cap), so the column count can never balloon.
  // Both read the LIVE set — see the liveExpiries note above. `sortedAll[0]` is max pain's front
  // expiry, which is the specific thing that was scoping to an already-settled contract set.
  const sortedAll = liveSorted;
  const { nearKeep, expiries } = resolveExpiryAxis(nearTermAxis, farTargets, liveExpirySet);
  const expirySetKeep = new Set(expiries);
  // The authoritative STRUCTURAL levels (walls / flip / net / posture) and ALL downstream
  // consumers (gex-positioning → desk / Largo / Night's Watch, the shift ring, EOD history) are
  // computed on the NEAR-TERM expiries ONLY. The far-dated monthly/quarterly OI is enormous and
  // would otherwise swamp the actionable near-term walls (e.g. a −$66.7B Sept wall would always
  // win call/put wall + dominate net GEX), REGRESSING every level consumer. So far-dated lives in
  // the MATRIX CELLS for the new columns, while strike_totals stay near-term — exactly preserving
  // today's levels. The client re-sums `cells` per chosen expiry (ExpiryScopeBar + recomputeLevels)
  // to surface the far-dated walls on demand without changing the server-authoritative defaults.
  const nearTermKeep = new Set(nearKeep);
  // SHARED strike axis = union of strikes touched by ANY metric, descending.
  const allStrikes = new Set<number>([
    ...Array.from(gammaCellMap.keys()),
    ...Array.from(vannaCellMap.keys()),
    ...Array.from(deltaCellMap.keys()),
    ...Array.from(charmCellMap.keys()),
  ]);
  const strikes = Array.from(allStrikes).sort((a, b) => b - a);

  // Prune a per-metric cell map → cells (FULL near+far axis) + strike_totals/total (NEAR-TERM only).
  // `cells` carry every kept expiry so the matrix renders the far-dated columns; `strike_totals`
  // sum the NEAR-TERM subset so the structural levels + every downstream consumer are UNCHANGED.
  function buildMetric(cellMap: Map<number, Map<string, number>>): {
    cells: Record<string, Record<string, number>>;
    strikeTotals: Record<string, number>;
    total: number;
  } {
    const cells: Record<string, Record<string, number>> = {};
    const strikeTotals: Record<string, number> = {};
    let total = 0;
    for (const strike of strikes) {
      const byExpiry = cellMap.get(strike);
      if (!byExpiry) continue;
      const row: Record<string, number> = {};
      let nearStrikeSum = 0;
      for (const [expiry, val] of Array.from(byExpiry.entries())) {
        if (!expirySetKeep.has(expiry)) continue;
        row[expiry] = val; // matrix cell: full near+far axis
        if (nearTermKeep.has(expiry)) nearStrikeSum += val; // levels: near-term only
      }
      if (Object.keys(row).length === 0) continue;
      cells[String(strike)] = row;
      // A far-only strike (no near-term cell) contributes 0 to strike_totals so it never appears
      // as a near-term wall — it's still present in `cells` for the far-dated matrix columns.
      if (nearStrikeSum !== 0) {
        strikeTotals[String(strike)] = nearStrikeSum;
        total += nearStrikeSum;
      }
    }
    return { cells, strikeTotals, total };
  }

  const gexBuilt = buildMetric(gammaCellMap);
  const vexBuilt = buildMetric(vannaCellMap);
  const dexBuilt = buildMetric(deltaCellMap);
  const charmBuilt = buildMetric(charmCellMap);

  // Final shared strike axis = strikes present in ANY metric's pruned cells.
  const finalStrikes = strikes.filter(
    (s) =>
      gexBuilt.cells[String(s)] != null ||
      vexBuilt.cells[String(s)] != null ||
      dexBuilt.cells[String(s)] != null ||
      charmBuilt.cells[String(s)] != null
  );

  // Max pain must be scoped to ONE expiry — unlike GEX/VEX/DEX/CHARM (which legitimately SUM
  // dealer exposure across several coexisting near-term expiries), max pain asks "at what price
  // does THIS expiry's holders collectively lose the most," a question tied to one settlement
  // date. `contracts` here spans every expiry inside the strike band (fetchHeatmapBand has no
  // expiration_date filter), so passing it straight to computeMaxPainFromChain blended OI across
  // unrelated settlement dates into a number that looked like max pain but wasn't scoped to
  // anything a trader could act on (docs/audit/FINDINGS.md). Scope to the front/nearest expiry,
  // matching how fetchPolygonOdteDeskBundle and fetchPolygonPositioningBundle already correctly
  // compute max pain from a single-expiry chain.
  const frontExpiry = sortedAll[0];
  const frontExpiryContracts = contracts.filter(
    (c) => String(c.details?.expiration_date ?? "").slice(0, 10) === frontExpiry
  );
  const maxPain = computeMaxPainFromChain(frontExpiryContracts);

  // …and the SAME question answered for every other expiry on the axis.
  //
  // The Key Levels panel was scoped inconsistently: flip/walls/netGEX/King summed the near-term
  // expiries while Max Pain was this one front expiry, and a footnote explained the mismatch
  // instead of removing it. The four gamma-derived tiles can be re-scoped client-side from
  // `gex.cells` (strike -> expiry -> gamma, already on the payload), but max pain cannot — it needs
  // OPEN INTEREST, which the cells do not carry. So it is precomputed here, per expiry.
  //
  // Cost is N numbers, not an N x M OI grid: shipping raw OI cells would be far heavier and would
  // put a second, independently-derivable copy of max pain in the client, which is how two
  // surfaces start disagreeing about one product.
  // Yielded per expiry (not batched): `computeMaxPainFromChain` is O(strikes²) and `sortedAll`
  // spans ~20+ expiries over an 11K+-contract chain (SPX) — measured live at 40-86s wall-clock
  // with ZERO yields anywhere in this function, blocking the shared web ECS event loop and
  // stalling concurrent member requests on whichever task ran the warm cron (ALB p99 hit 58-70s
  // during RTH, same root-cause shape as the vector-pick-sweep/full-state-snapshot fix). A real
  // macrotask yield (not a microtask-only Promise.resolve()) between EVERY iteration, not just
  // every N, keeps each contiguous block down to one expiry's own O(n) filter + O(s²) max-pain
  // pass instead of the whole per-expiry sweep.
  const maxPainByExpiry: Record<string, number | null> = {};
  for (const e of sortedAll) {
    const forExpiry = contracts.filter(
      (c) => String(c.details?.expiration_date ?? "").slice(0, 10) === e
    );
    maxPainByExpiry[e] = forExpiry.length > 0 ? computeMaxPainFromChain(forExpiry) : null;
    await new Promise((resolve) => setImmediate(resolve));
  }

  // GEX levels + regime. Gamma flip = CUMULATIVE zero-gamma boundary (SpotGamma-standard), the
  // aggregate net-short→net-long crossing — NOT the per-strike sign flip (VEX/DEX/CHARM below still
  // use that generic per-strike helper). See cumulativeGammaFlip / docs/audit/FINDINGS.md 2026-07-21.
  const gexFlipDetail = cumulativeGammaFlipDetail(gexBuilt.strikeTotals, spot);
  const gexFlip = gexFlipDetail.flip;
  const { callWall, putWall, regime: gexRegime } = computeGexRegime(
    gexBuilt.strikeTotals,
    spot,
    gexFlip,
    maxPain,
    gexFlipDetail.reason
  );

  // ── SYNTHETIC ORDER BOOK — forced hedging flow per price level ───────────────────────────
  // Built from the SAME `contracts` snapshot the cells came from, scoped to the SAME near-term
  // expiries the walls/flip above use, and anchored to the SAME net GEX — so the ladder and the
  // levels beside it can never describe different books. Best-effort: any failure leaves `depth`
  // undefined and the view says so, rather than blocking a matrix that is otherwise fine.
  let depth: GexDepthBlock | undefined;
  let depth_by_scope: Record<string, GexDepthBlock> | undefined;
  try {
    const depthContracts: DepthContract[] = [];
    for (const c of contracts) {
      const strike = Number(c.details?.strike_price);
      const expiry = String(c.details?.expiration_date ?? "").slice(0, 10);
      const type = String(c.details?.contract_type ?? "").toLowerCase();
      if (!(strike > 0) || !expiry || (type !== "call" && type !== "put")) continue;
      depthContracts.push({
        strike,
        expiry,
        type,
        openInterest: Number(c.open_interest ?? 0),
        iv: Number(c.implied_volatility ?? 0),
        sharesPerContract: Number(c.details?.shares_per_contract ?? 100),
      });
    }
    depth = buildDepthBlockForExpiries(
      depthContracts,
      spot,
      today,
      nearTermKeep,
      gexBuilt.total ?? totalGamma,
    );
    // Same event-loop yield as every other buildDepthBlockForExpiries call in this function
    // (PR #4822, 2026-09-12 completion) — this is the SAME O(depthContracts) cost as the
    // per-expiry calls in the loop below, just for the whole nearTermKeep scope; it was the
    // first of 3 sibling calls #4822 left un-yielded (the other 2 are below).
    await new Promise((resolve) => setImmediate(resolve));
    const scopeBlocks: Record<string, GexDepthBlock> = {};
    for (const e of nearKeep) {
      const block = buildDepthBlockForExpiries(
        depthContracts,
        spot,
        today,
        new Set([e]),
        netGexTotalForExpiries(gexBuilt.cells, new Set([e])),
      );
      if (block) scopeBlocks[e] = block;
      // Same event-loop yield as the max-pain loop above — each pass re-scans the full
      // (~11K-contract) depthContracts array per near-term expiry.
      await new Promise((resolve) => setImmediate(resolve));
    }
    const nearKey = [...nearKeep].sort().join("|");
    const nearPresetBlock = buildDepthBlockForExpiries(
      depthContracts,
      spot,
      today,
      nearTermKeep,
      gexBuilt.total ?? totalGamma,
    );
    if (nearPresetBlock) scopeBlocks[nearKey] = nearPresetBlock;
    // Same event-loop yield as every other buildDepthBlockForExpiries call in this function
    // (PR #4822, 2026-09-12 completion) — second of the 3 sibling calls #4822 left un-yielded.
    await new Promise((resolve) => setImmediate(resolve));
    const farOnly = expiries.filter((e) => !nearKeep.includes(e));
    if (farOnly.length > 0) {
      const farSet = new Set(farOnly);
      const farBlock = buildDepthBlockForExpiries(
        depthContracts,
        spot,
        today,
        farSet,
        netGexTotalForExpiries(gexBuilt.cells, farSet),
      );
      if (farBlock) scopeBlocks[[...farOnly].sort().join("|")] = farBlock;
      // Same event-loop yield as every other buildDepthBlockForExpiries call in this function
      // (PR #4822, 2026-09-12 completion) — third/last of the 3 sibling calls #4822 left un-yielded.
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (Object.keys(scopeBlocks).length > 0) depth_by_scope = scopeBlocks;
  } catch (err) {
    console.warn(`[gex-heatmap] depth ladder failed for ${root}:`, err);
  }

  // VEX levels + regime (zero-vanna flip reuses the generic cumulative-cross helper).
  // NOTE: this intentionally reuses the gamma-style neg→pos crossing on cumulative vanna; it
  // marks where net dealer vanna flips sign, NOT a hard vanna support/resistance level.
  const vexFlip = computeZeroGammaFlip(vexBuilt.strikeTotals, spot);
  const { posWall, negWall, regime: vexRegime } = computeVexRegime(
    vexBuilt.strikeTotals,
    vexBuilt.total ?? totalVanna
  );

  // DEX zero_level = per-strike net-delta sign-crossing nearest spot (reuse the gamma cross
  // helper on the delta totals) + posture/read from the net dollar-delta sign.
  const dexZeroLevel = computeZeroGammaFlip(dexBuilt.strikeTotals, spot);
  const dexRegime = computeDexRegime(dexBuilt.total ?? totalDelta);
  const dexBlock: DexMetricBlock = {
    cells: dexBuilt.cells,
    strike_totals: dexBuilt.strikeTotals,
    total: dexBuilt.total ?? totalDelta,
    zero_level: dexZeroLevel,
    regime: dexRegime,
  };

  // CHARM zero_level = per-strike charm sign-crossing nearest spot + posture/read (pinning).
  const charmZeroLevel = computeZeroGammaFlip(charmBuilt.strikeTotals, spot);
  const charmRegime = computeCharmRegime(charmBuilt.total ?? totalCharm);
  const charmBlock: CharmMetricBlock = {
    cells: charmBuilt.cells,
    strike_totals: charmBuilt.strikeTotals,
    total: charmBuilt.total ?? totalCharm,
    zero_level: charmZeroLevel,
    regime: charmRegime,
  };

  // ── SHIFT (intraday migration) — fresh compute ONLY ──────────────────────────
  // Append a throttled snapshot (now carrying gex + vex [+ dex/charm] totals) to the
  // positioning-history ring, then diff current vs the earliest snapshot in the window for BOTH
  // gex and vex. Entirely best-effort: any failure → 'collecting' so the matrix is never blocked.
  // Computed once here and cached with the matrix (all users read the cached shift — never per user).
  let shift: GexShift = { available: false, status: "collecting" };
  let vexShift: GexShift = { available: false, status: "collecting" };
  let dexShift: GexShift = { available: false, status: "collecting" };
  let charmShift: GexShift = { available: false, status: "collecting" };
  let events: GexEvent[] | undefined;
  try {
    const snapshot: GexHistorySnapshot = {
      ts: now,
      spot,
      flip: gexFlip,
      strike_totals: gexBuilt.strikeTotals,
      vex_strike_totals: vexBuilt.strikeTotals,
      vex_flip: vexFlip,
      dex_strike_totals: dexBuilt.strikeTotals,
      charm_strike_totals: charmBuilt.strikeTotals,
      gex_cells: gexBuilt.cells,
      vex_cells: vexBuilt.cells,
      dex_cells: dexBuilt.cells,
      charm_cells: charmBuilt.cells,
    };
    // Events diff the PRIOR snapshot (before append) vs current — compute on the ring INCLUDING
    // the fresh snapshot (the prior is then the latest entry strictly before `now`).
    const ring = await appendGexHistory(cacheKey, snapshot);
    shift = computeGexShift(ring, {
      ts: now,
      spot,
      flip: gexFlip,
      strike_totals: gexBuilt.strikeTotals,
    });
    vexShift = computeVexShift(ring, {
      ts: now,
      flip: vexFlip,
      strike_totals: vexBuilt.strikeTotals,
    });
    dexShift = computeDexShift(ring, {
      ts: now,
      zero_level: dexZeroLevel,
      strike_totals: dexBuilt.strikeTotals,
    });
    charmShift = computeCharmShift(ring, {
      ts: now,
      zero_level: charmZeroLevel,
      strike_totals: charmBuilt.strikeTotals,
    });
    events = computeGexEvents(ring, {
      ts: now,
      spot,
      flip: gexFlip,
      call_wall: callWall,
      put_wall: putWall,
      total: gexBuilt.total ?? totalGamma,
    });
  } catch {
    shift = { available: false, status: "collecting" };
    vexShift = { available: false, status: "collecting" };
    dexShift = { available: false, status: "collecting" };
    charmShift = { available: false, status: "collecting" };
    events = undefined;
  }

  // ── DURABLE REGIME-TRANSITION LOG (task #136) ────────────────────────────────
  // Fire-and-forget persistence of the SAME `events` array just computed above —
  // no re-derivation, no new detection logic, no new threshold (see
  // gex-regime-events.ts's module doc for the full "one derivation, not two"
  // rationale). Deliberately OUTSIDE the try/catch above and never awaited: a
  // slow/unavailable Postgres must not add latency to this hot matrix-build path,
  // and a persistence failure must never affect the events/shift this function
  // returns to its caller (identical contract to appendGexHistory/
  // appendGexEodSnapshot's own best-effort, never-throws guarantees).
  if (events && events.length > 0) {
    void persistGexRegimeEvents(root, events).catch((err) => {
      console.error(
        "[gex-regime-events] persist failed:",
        err instanceof Error ? err.message : err
      );
    });
  }

  // ── DAY-OVER-DAY HISTORY CONTEXT ("vs prior close") ──────────────────────────
  // Cheap Redis read of the rolling EOD series (written once/day by the gex-eod-snapshot cron),
  // diffed against the most recent PRIOR-day close. Best-effort + additive: any failure or an
  // empty series leaves history_context undefined → the field is OMITTED (never fabricated).
  let historyContext: GexHistoryContext | undefined;
  try {
    const eodSeries = await getGexEodHistory(root);
    historyContext = buildGexHistoryContext(eodSeries, {
      flip: gexFlip,
      call_wall: callWall,
      put_wall: putWall,
      net_gex: gexBuilt.total ?? totalGamma,
      spot,
    });
  } catch {
    historyContext = undefined;
  }

  const calculatedAtDate = new Date();
  const calculatedAt = calculatedAtDate.toISOString();
  const heatmap: GexHeatmap = {
    underlying: root,
    spot,
    change_pct: changePct,
    asof: calculatedAt,
    calculation_id: `${root}:${calculatedAtDate.getTime()}`,
    calculated_at: calculatedAt,
    spot_timestamp: spotTimestamp,
    chain_timestamp: chainTimestamp,
    expires_at: new Date(calculatedAtDate.getTime() + ttlMs).toISOString(),
    expiries,
    near_term_expiries: nearKeep,
    strikes: finalStrikes,
    max_pain: maxPain,
    max_pain_by_expiry: maxPainByExpiry,
    gex: {
      cells: gexBuilt.cells,
      strike_totals: gexBuilt.strikeTotals,
      call_wall: callWall,
      put_wall: putWall,
      total: gexBuilt.total ?? totalGamma,
      flip: gexFlip,
      flip_reason: gexFlipDetail.reason,
      // THE HORIZONS BELONG ON EVERY BUILD, NOT ONLY ON A ROLLOVER-PRUNED ONE.
      //
      // `walls_by_horizon` was assigned in exactly one place — prunePastExpiriesFromHeatmap — and
      // that function early-returns the heatmap UNCHANGED when it finds no past expiry columns.
      // Fresh builds already drop `expiry < today` at ingest (accumulateContract), so the prune is
      // always a no-op on a fresh build and this literal, which omitted the field, was the one that
      // actually shipped. Net effect: the horizons appeared only on a cached matrix that happened
      // to survive an ET date rollover.
      //
      // MEASURED ON PROD 2026-08-22, six tickers (SPY, SPX, QQQ, NVDA, MSFT, AAPL) through an
      // authenticated read: `walls_by_horizon` ABSENT on all six — including two matrices already
      // 1.7 hours old. So `get_gex_heatmap.walls_by_horizon` was null in practice.
      //
      // That is the precise ambiguity the field was added to remove. The served `call_wall` is a
      // FIFTEEN-expiry aggregate running ~three weeks out; on SPX 2026-08-20 at spot 7641.16 it
      // read 7800 (+2.1%) while the front expiry alone read 7700 (+0.8%). A wall 2.1% OTM is not
      // actionable on a 0DTE trade, and with the horizons absent neither a member nor Largo had any
      // way to name which scope they were quoting.
      //
      // Pure + cheap: wallsByHorizon is a re-sum of cells already in hand, no fetch, and it filters
      // to DTE <= 7 itself, so passing the full near+far axis is correct (the far-dated monthly
      // columns fall outside every bucket by construction). `today` is the ET session the DTE is
      // counted from — a horizon is meaningless without the day it is relative to.
      walls_by_horizon: wallsByHorizon(gexBuilt.cells, today, spot),
      regime: gexRegime,
    },
    vex: {
      cells: vexBuilt.cells,
      strike_totals: vexBuilt.strikeTotals,
      pos_wall: posWall,
      neg_wall: negWall,
      total: vexBuilt.total ?? totalVanna,
      flip: vexFlip,
      regime: vexRegime,
    },
    dex: dexBlock,
    charm: charmBlock,
    shift,
    vex_shift: vexShift,
    dex_shift: dexShift,
    charm_shift: charmShift,
    // Omit `events` on cold history (undefined) so the client distinguishes "nothing crossed" ([])
    // from "no prior to diff yet".
    ...(events !== undefined ? { events } : {}),
    // Omit `history_context` when no EOD snapshot exists yet (never fabricated).
    ...(historyContext !== undefined ? { history_context: historyContext } : {}),
    // Omit `depth` when the ladder could not be built, so the view can say "unavailable" instead
    // of rendering an empty book that reads as "no dealer flow anywhere".
    ...(depth !== undefined ? { depth } : {}),
    ...(depth_by_scope !== undefined ? { depth_by_scope } : {}),
    source: "polygon",
    data_delay: POLYGON_OPTIONS_DATA_DELAY,
    ...(spotSource !== undefined ? { spot_source: spotSource } : {}),
    ...(chainTruncated ? { chain_truncated: true } : {}),
  };

  // Cache once for everyone: in-memory + Redis. 500 users → one matrix, zero per-user fetch.
  // SPX: apply the UW 0DTE overlay at WRITE time (no read-path timeout race) so cached copies
  // already carry the oracle-aligned 0DTE column (ops-auto-fix #2503).
  let toCache = heatmap;
  if (root === "SPX") {
    try {
      toCache = await applySpxOdteGexUwOverlay(heatmap);
    } catch {
      toCache = markSpxOdteOverlayFailed(heatmap, "ladder_unavailable");
    }
  }
  const entry = { at: now, data: toCache };
  setCachedHeatmap(cacheKey, entry);
  void import("../shared-cache").then(({ sharedCacheSet }) =>
    sharedCacheSet(cacheKey, entry, gexHeatmapRedisTtlSec())
  );

  return toCache;
}

/**
 * A valid, empty GEX/VEX heatmap payload — used for thin/unknown tickers so the route
 * returns 200 with empty cells instead of throwing. Never fabricates any value.
 * When spot/cache context is supplied the empty result is cached too (so we don't
 * re-hit a thin chain every request inside the TTL window).
 */
function emptyHeatmap(
  underlying: string,
  ctx?: { spot?: number; changePct?: number | null; now?: number; cacheKey?: string; ttlMs?: number; spotSource?: "ws" | "redis_cluster" | "rest" | "prev_bar" | "synthetic" }
): GexHeatmap {
  const calculatedAtMs = ctx?.now ?? Date.now();
  const calculatedAt = new Date(calculatedAtMs).toISOString();
  const heatmap: GexHeatmap = {
    underlying,
    spot: ctx?.spot ?? 0,
    change_pct: ctx?.changePct ?? null,
    asof: calculatedAt,
    calculation_id: `${underlying}:${calculatedAtMs}`,
    calculated_at: calculatedAt,
    // No real spot/chain read backs this empty payload — omitted rather than fabricated.
    expires_at: ctx?.ttlMs != null ? new Date(calculatedAtMs + ctx.ttlMs).toISOString() : undefined,
    expiries: [],
    near_term_expiries: [],
    strikes: [],
    max_pain: null,
    gex: {
      cells: {},
      strike_totals: {},
      call_wall: null,
      put_wall: null,
      total: 0,
      flip: null,
      regime: {
        flip: null,
        posture: null,
        read: "No options-chain data for this ticker — dealer gamma profile unavailable.",
      },
    },
    vex: {
      cells: {},
      strike_totals: {},
      pos_wall: null,
      neg_wall: null,
      total: 0,
      flip: null,
      regime: {
        posture: null,
        read: "No options-chain data for this ticker — dealer vanna profile unavailable.",
      },
    },
    dex: {
      cells: {},
      strike_totals: {},
      total: 0,
      zero_level: null,
      regime: {
        posture: null,
        read: "No options-chain data for this ticker — dealer delta profile unavailable.",
      },
    },
    charm: {
      cells: {},
      strike_totals: {},
      total: 0,
      zero_level: null,
      regime: {
        posture: null,
        read: "No options-chain data for this ticker — dealer charm profile unavailable.",
      },
    },
    // No matrix → no positioning to migrate; the shift views stay in their collecting state.
    shift: { available: false, status: "collecting" },
    vex_shift: { available: false, status: "collecting" },
    dex_shift: { available: false, status: "collecting" },
    charm_shift: { available: false, status: "collecting" },
    // No prior history to diff → no events (omitted, never fabricated).
    source: "polygon",
    data_delay: POLYGON_OPTIONS_DATA_DELAY,
    ...(ctx?.spotSource !== undefined ? { spot_source: ctx.spotSource } : {}),
  };
  if (ctx?.cacheKey && ctx.now != null && ctx.ttlMs != null) {
    const entry = { at: ctx.now, data: heatmap };
    setCachedHeatmap(ctx.cacheKey, entry);
    void import("../shared-cache").then(({ sharedCacheSet }) =>
      sharedCacheSet(ctx.cacheKey!, entry, gexHeatmapRedisTtlSec())
    );
  }
  return heatmap;
}

/**
 * Read-only matrix snapshot for member routes — in-memory, then Redis (500ms cap), then SWR
 * stale handoff. Never blocks on a cold Polygon chain build (use fetchGexHeatmap for that).
 */
export async function readGexHeatmapSnapshot(underlying = "SPX"): Promise<GexHeatmap | null> {
  if (!polygonConfigured()) return null;
  const { root, optionsRoot } = resolveOptionsRoot(underlying);
  if (!root) return null;
  const cacheKey = `${GEX_HEATMAP_CACHE_PREFIX}:${root}`;
  const now = Date.now();
  const baseTtlMs = gexHeatmapCacheMsFor(root);
  const fastMove = isHeatmapPreset(root) && isHeatmapFastMove(root);
  const ttlMs = fastMove ? Math.min(baseTtlMs, GEX_HEATMAP_FAST_MOVE_TTL_MS) : baseTtlMs;

  const mem = cachedHeatmaps.get(cacheKey);
  if (mem && gexHeatmapCacheEntryWithinTtl(mem.at, now, ttlMs)) return finalizeHeatmapForServe(cacheKey, mem.data);

  let redisHit: { at: number; data: GexHeatmap } | null = null;
  try {
    const { sharedCacheGet } = await import("../shared-cache");
    redisHit = await Promise.race([
      sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
    ]);
    if (redisHit && gexHeatmapCacheEntryWithinTtl(redisHit.at, now, ttlMs)) {
      setCachedHeatmap(cacheKey, redisHit);
      return finalizeHeatmapForServe(cacheKey, redisHit.data);
    }
  } catch {
    /* redis optional */
  }

  const stale = tryStaleWhileRevalidateHeatmap(
    cacheKey,
    root,
    optionsRoot,
    now,
    ttlMs,
    baseTtlMs,
    mem,
    redisHit
  );
  if (stale) return finalizeHeatmapForServe(cacheKey, stale);

  const handoff = pickStaleHeatmapForHandoff(mem, redisHit, now);
  return finalizeHeatmapForServe(cacheKey, handoff);
}

/**
 * Strict cache-reader for scan-path consumers (thesis evidence bundle): in-memory, then
 * Redis (500ms cap). NEVER registers single-flight or kicks a Polygon chain build — cold
 * or past the SWR ceiling → null. Unlike readGexHeatmapSnapshot, this does not call
 * tryStaleWhileRevalidateHeatmap, so a cache miss cannot fan out background builds across
 * the whole 0DTE board roster.
 */
export async function readGexHeatmapCacheOnly(underlying: string): Promise<GexHeatmap | null> {
  if (!polygonConfigured()) return null;
  const { root } = resolveOptionsRoot(underlying);
  if (!root) return null;
  const cacheKey = `${GEX_HEATMAP_CACHE_PREFIX}:${root}`;
  const now = Date.now();

  let entry = cachedHeatmaps.get(cacheKey) ?? null;
  if (!entry) {
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      entry = await Promise.race([
        sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
      ]);
      if (entry) setCachedHeatmap(cacheKey, entry);
    } catch {
      /* redis optional */
    }
  }

  if (!entry || gexHeatmapCacheEntryStale(entry.at, now)) return null;
  return finalizeHeatmapForServe(cacheKey, entry.data);
}

/** One ticker's shared-cache freshness, as reported by peekGexHeatmapCache. */
export type GexHeatmapCachePeek = {
  ticker: string;
  /** True when a cached matrix entry exists at all (in-memory or Redis) — false is a COLD ticker,
   *  not necessarily a failure (e.g. never warmed, or evicted past the Redis TTL). */
  cached: boolean;
  /** ISO timestamp of the cached entry's build, or null when cold. */
  last_compute_at: string | null;
  /** Age of the cached entry in seconds, or null when cold. */
  age_sec: number | null;
  /** The base TTL this ticker's matrix is cached under (gexHeatmapCacheMsFor), in seconds. */
  ttl_sec: number;
  /** True when cold, OR when the cached entry is older than the stale-while-revalidate ceiling
   *  (gexHeatmapMaxStaleMs) — i.e. even a background-refresh-tolerant caller would refuse to serve
   *  it. A cached entry that is merely past its base TTL (but under the SWR ceiling) is NOT stale
   *  here — fetchGexHeatmap would still serve it while kicking off a background rebuild. */
  stale: boolean;
  /** Spot at the cached entry's build time, or null when cold / unavailable. */
  spot: number | null;
  /** Event count on the cached entry's last computed sample — 0 means "diffed, nothing crossed",
   *  null means either cold (no entry) or cold history (fetchGexHeatmap hadn't yet accumulated
   *  ≥2 positioning-history snapshots when that entry was built) — never conflated. */
  events_count: number | null;
};

/**
 * Clamps a shared-cache entry's age to a minimum of 0 seconds. `entry.at` is a `Date.now()`
 * stamp written by WHICHEVER ECS replica built the cache entry (in-memory write, or the shared
 * Redis fallback another replica populated) — so a moment of ordinary cross-replica clock skew
 * can make THIS replica's `Date.now()` read fractionally behind the writer's, producing a
 * negative age for an entry that is in fact brand new. `Math.round` does not fix this (it
 * rounds a small negative toward 0, not away from it), so an unclamped caller can still surface
 * e.g. `age_sec: -1` on the admin GEX health panel (`AdminBieDashboard.tsx`'s `t.age_sec`) for a
 * cache entry built moments ago. Same "future stamp is clock skew, not a negative age" fix shape
 * already applied to `et-session-facts.ts`'s `ageSecondsFromIso` and
 * `helix-thermal-compare.ts`'s local `ageSecondsFromIso` — this is the one age-computation call
 * site in this file that had not yet been clamped.
 */
export function clampedCacheAgeSec(entryAtMs: number, nowMs: number): number {
  return Math.max(0, Math.round((nowMs - entryAtMs) / 1000));
}

/** True when a shared heatmap cache entry is too old or untrustably future-dated to treat as fresh. */
export function gexHeatmapCacheEntryStale(entryAtMs: number, nowMs: number): boolean {
  const ageMs = nowMs - entryAtMs;
  if (ageMs < -GEX_WS_FUTURE_TOLERANCE_MS) return true;
  return Math.max(0, ageMs) > gexHeatmapMaxStaleMs();
}

/** True when a cache entry.at is within `ttlMs` of `nowMs` and not clock-skewed into the future
 *  beyond `GEX_WS_FUTURE_TOLERANCE_MS`. Despite the name (kept for #3834's git blame), this is a
 *  generic TTL-freshness check shared by every in-memory/Redis cache-hit gate in this module
 *  (heatmap fetch, 0DTE bundle, positioning bundle, IV term structure, realized vol) — they all
 *  had the identical `now - entry.at < ttlMs` shape, which reads a future-skewed `at` as age 0
 *  and serves stale-but-"fresh" data indefinitely. See findings-staging 2026-09-05 for both PRs. */
export function gexHeatmapCacheEntryWithinTtl(entryAtMs: number, nowMs: number, ttlMs: number): boolean {
  const ageMs = nowMs - entryAtMs;
  if (ageMs < -GEX_WS_FUTURE_TOLERANCE_MS) return false;
  return Math.max(0, ageMs) < ttlMs;
}

/**
 * Admin-health PEEK at the shared `gex-heatmap:{ticker}` cache entry — READ-ONLY, and
 * DELIBERATELY does not call fetchGexHeatmap: a cache miss here reports `cached:false`
 * rather than building a fresh matrix, which would cost a live Polygon chain fetch on
 * every admin-panel poll just from being viewed. Checks the in-memory mirror first (same
 * `cachedHeatmaps` map fetchGexHeatmap itself checks first), then falls back to a single
 * Redis read — no upstream call, no write, no single-flight registration. Used by
 * src/lib/admin-gex-health.ts (task #138, BlackOut Thermal admin health panel) to report
 * per-ticker cache freshness without adding any cost of its own — the same CACHE-READER
 * discipline appendGexEodSnapshot/getGexEodHistory already follow in this file, just
 * skipping even fetchGexHeatmap's own cache-then-build fallback.
 */
export async function peekGexHeatmapCache(ticker: string): Promise<GexHeatmapCachePeek> {
  const { root } = resolveOptionsRoot(ticker);
  const cacheKey = `${GEX_HEATMAP_CACHE_PREFIX}:${root}`;
  const ttlMs = gexHeatmapCacheMsFor(root);

  let entry = cachedHeatmaps.get(cacheKey) ?? null;
  if (!entry) {
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      entry = await sharedCacheGet<{ at: number; data: GexHeatmap }>(cacheKey);
    } catch {
      entry = null; // Redis optional — a miss/error here is just "cold", never thrown.
    }
  }

  if (!entry) {
    return {
      ticker: root,
      cached: false,
      last_compute_at: null,
      age_sec: null,
      ttl_sec: Math.round(ttlMs / 1000),
      stale: true,
      spot: null,
      events_count: null,
    };
  }

  const now = Date.now();
  return {
    ticker: root,
    cached: true,
    last_compute_at: new Date(entry.at).toISOString(),
    age_sec: clampedCacheAgeSec(entry.at, now),
    ttl_sec: Math.round(ttlMs / 1000),
    stale: gexHeatmapCacheEntryStale(entry.at, now),
    spot: entry.data.spot > 0 ? entry.data.spot : null,
    events_count: entry.data.events ? entry.data.events.length : null,
  };
}

async function polygonFetchUrl(url: string): Promise<ChainResponse | null> {
  if (!polygonConfigured()) return null;
  const sep = url.includes("?") ? "&" : "?";
  const full = url.startsWith("http")
    ? `${url}${sep}apiKey=${KEY}`
    : `${BASE}${url}${sep}apiKey=${KEY}`;
  const endpointKey = url.startsWith("http")
    ? "/v3/snapshot/options/{underlying}"
    : url.split("?")[0] || "/v3/snapshot/options/{underlying}";
  try {
    const res = await polygonTrackedFetch(endpointKey, full, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) {
      // Surface silent provider failures (invalid/non-Massive key, plan without
      // options-chain access, bad symbol). Host + status only — never the apiKey.
      console.warn(`[polygon-gex] chain fetch ${res.status} ${res.statusText || ""} from ${hostOf(full)} ${logToken(endpointKey)}`.trim());
      return null;
    }
    return (await res.json()) as ChainResponse;
  } catch (err) {
    console.warn(`[polygon-gex] chain fetch threw from ${hostOf(full)} ${logToken(endpointKey)}: ${logToken(err instanceof Error ? err.message : String(err))}`);
    return null;
  }
}

/**
 * Reusable raw Polygon/Massive REST JSON fetch — SAME BASE/KEY/rate-limited funnel
 * (polygonTrackedFetch) + host-only logging as polygonFetchUrl, but returns the raw
 * decoded JSON for callers that map a DIFFERENT response shape (e.g. the unified
 * /v3/snapshot endpoint). `path` is an app-relative path beginning with `/` (the
 * apiKey + BASE are appended here) OR a full http(s) next_url. `endpointKey` groups
 * the call for tracked-fetch metrics. Returns null on any non-2xx / throw — never
 * throws, so best-effort callers degrade cleanly to their fallback.
 */
export async function polygonRawJson<T = unknown>(
  path: string,
  endpointKey: string
): Promise<T | null> {
  if (!polygonConfigured()) return null;
  // Plan not entitled (recent 403): skip without taking a funnel slot. See polygon-entitlement-gate.
  if (isEndpointDenied(endpointKey)) return null;
  const sep = path.includes("?") ? "&" : "?";
  const full = path.startsWith("http")
    ? `${path}${sep}apiKey=${KEY}`
    : `${BASE}${path}${sep}apiKey=${KEY}`;
  try {
    const res = await polygonTrackedFetch(endpointKey, full, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    noteEndpointStatus(endpointKey, res.status);
    if (!res.ok) {
      console.warn(`[polygon-snapshot] fetch ${res.status} ${res.statusText || ""} from ${hostOf(full)} ${endpointKey}`.trim());
      return null;
    }
    return (await res.json()) as T;
  } catch (err) {
    console.warn(`[polygon-snapshot] fetch threw from ${hostOf(full)} ${endpointKey}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function fetchChainBand(
  underlying: string,
  spot: number,
  expiry: string,
  bandPct = 0.015,
  strikeHints: number[] = []
): Promise<ChainContract[]> {
  const band = Math.max(spot * bandPct, bandPct >= 0.04 ? spot * 0.02 : 80);
  let lo = Math.floor(spot - band);
  let hi = Math.ceil(spot + band);
  const finiteHints = strikeHints.filter((s) => Number.isFinite(s) && s > 0);
  if (finiteHints.length) {
    lo = Math.min(lo, Math.floor(Math.min(...finiteHints)));
    hi = Math.max(hi, Math.ceil(Math.max(...finiteHints)));
  }

  const params = new URLSearchParams({
    expiration_date: expiry,
    "strike_price.gte": String(lo),
    "strike_price.lte": String(hi),
    limit: "250",
    apiKey: KEY,
  });

  const out: ChainContract[] = [];
  let page = await polygonFetchUrl(`/v3/snapshot/options/${underlying}?${params}`);
  let guard = 0;

  // Follow next_url to completion; the guard is a runaway-loop backstop, NOT the expected stop
  // condition (that's !next_url). The old bare `guard < 8` silently truncated a strikeHints-widened
  // band — deep ITM/OTM legs pushed past ~2k contracts — and only WARNED, understating OI/walls.
  // Same null-collapse bug class fixed elsewhere in this file (fetchHeatmapBandLoHi/Unfiltered,
  // fetchPolygonOiByExpiry, fetchPolygonIvTermStructure): polygonFetchUrl returns null on BOTH a
  // failed re-fetch (non-2xx/thrown network error) AND would otherwise be "no more pages" — but a
  // re-fetch only happens below once a prior page's own next_url has already proven more data
  // exists (the real end breaks BEFORE re-fetching), so a null result here can only mean that
  // known-good next page failed to load, never a legitimate end of chain. The bare `page?.next_url`
  // check this used to rely on alone collapsed that failure into the exact same falsy signal a
  // clean, complete fetch produces (page itself goes null either way), so a transient Polygon
  // hiccup mid-band silently returned a PARTIAL chain with the truncation warning never firing —
  // understating OI/walls for every fetchChainBand caller (the Largo options-chain tools,
  // fetchFrontExpiryGammaCoeffs's intraday-adjusted GEX coefficients) with no signal at all.
  let midPaginationFetchFailed = false;
  while (page && guard < CHAIN_BAND_PAGE_GUARD) {
    out.push(...(page.results ?? []));
    if (!page.next_url) break;
    const next = await polygonFetchUrl(page.next_url);
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  if (midPaginationFetchFailed || page?.next_url) warnChainTruncated("fetchChainBand", underlying, guard);

  return out;
}

export function summarizeGexFromChain(contracts: ChainContract[], spot: number) {
  return aggregateGexRows(contracts, spot);
}

/**
 * Per-strike GAMMA coefficient for ONE specified expiry (intended: the FRONT / 0DTE / nearest) —
 * the dollar gamma ONE long contract contributes on the SAME per-1%-move scale the GEX matrix uses
 * (`γ · shares_per_contract · spot² · 0.01`). This is the conversion factor the intraday-adjusted
 * GEX model needs to turn today's SIGNED net customer contracts (from the Massive Trades tape) into
 * a dollar-gamma nudge that is dimensionally identical to `gex.strike_totals`.
 *
 * BOUNDED + RATE-LIMITED + CACHED: exactly ONE `fetchChainBand` (the SINGLE given expiry, ~±4%
 * strike band, ~1 page, through the shared Polygon funnel), wrapped in serverCache (OPTIONS_CHAIN
 * TTL) so concurrent callers collapse to one fetch per window. It does NOT touch the canonical
 * matrix build or its cache — an isolated, additive read used only by the intraday-adjust lens.
 * Returns null when not configured / no spot / no contracts at that expiry (never fabricates).
 */
export type FrontExpiryGammaCoeffs = {
  ticker: string;
  optionsRoot: string;
  /** The expiry these coefficients are for (YYYY-MM-DD) — caller passes the front/0DTE expiry. */
  frontExpiry: string;
  spot: number;
  /**
   * Per-strike GAMMA-per-long-contract dollar coefficient on the GEX per-1%-move scale
   * (`γ · spc · spot² · 0.01`), keyed by strike string. Gamma is type-independent (call γ ≈ put γ
   * at the same strike), so ONE coefficient per strike suffices; we keep the larger-OI side's value
   * when both exist. Always ≥ 0. Absent strike = no usable gamma there.
   */
  gammaCoeffByStrike: Record<string, number>;
};

export async function fetchFrontExpiryGammaCoeffs(
  underlying: string,
  frontExpiry: string
): Promise<FrontExpiryGammaCoeffs | null> {
  if (!polygonConfigured()) return null;
  const { root, optionsRoot } = resolveOptionsRoot(underlying);
  if (!root) return null;
  const expiry = String(frontExpiry ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return null;

  const { serverCache, TTL } = await import("../server-cache");
  return serverCache(`front-gamma-coeffs:${optionsRoot}:${expiry}`, TTL.OPTIONS_CHAIN, async () => {
    const snap = await resolveSpotSnapshot(optionsRoot);
    const spot = snap?.price ?? 0;
    if (!(spot > 0)) return null;

    // ONE tight single-expiry ±4% band (rate-limited, ~1 page). Never fabricates.
    const contracts = await fetchChainBand(optionsRoot, spot, expiry, 0.04).catch(
      () => [] as ChainContract[]
    );
    if (!contracts.length) return null;

    const gammaCoeffByStrike: Record<string, number> = {};
    const oiByStrike: Record<string, number> = {};
    for (const c of contracts) {
      const e = String(c.details?.expiration_date ?? "").slice(0, 10);
      if (e !== expiry) continue;
      const strike = Number(c.details?.strike_price);
      const gamma = Number(c.greeks?.gamma ?? 0);
      const oi = Number(c.open_interest ?? 0);
      if (!Number.isFinite(strike) || strike <= 0 || !Number.isFinite(gamma) || gamma <= 0) continue;
      const spc =
        Number.isFinite(c.details?.shares_per_contract) && (c.details?.shares_per_contract ?? 0) > 0
          ? Number(c.details?.shares_per_contract)
          : 100;
      // Dollar gamma per ONE long contract, same per-1%-move scale as the matrix GEX cells.
      const coeff = gamma * spc * spot * spot * 0.01;
      const key = String(strike);
      // Gamma is ~type-independent; keep the deeper-OI leg's coeff (more reliable γ at that strike).
      if (gammaCoeffByStrike[key] == null || oi > (oiByStrike[key] ?? -1)) {
        gammaCoeffByStrike[key] = coeff;
        oiByStrike[key] = oi;
      }
    }
    if (Object.keys(gammaCoeffByStrike).length === 0) return null;

    return { ticker: root, optionsRoot, frontExpiry: expiry, spot, gammaCoeffByStrike };
  });
}

function aggregateGexRows(contracts: ChainContract[], spot: number): Record<string, unknown>[] {
  const byStrike = new Map<number, { call: number; put: number }>();

  for (const c of contracts) {
    const strike = Number(c.details?.strike_price);
    const gamma = Number(c.greeks?.gamma ?? 0);
    const oi = Number(c.open_interest ?? 0);
    const type = String(c.details?.contract_type ?? "").toLowerCase();
    const sharesPerContract =
      Number.isFinite(c.details?.shares_per_contract) && (c.details?.shares_per_contract ?? 0) > 0
        ? Number(c.details?.shares_per_contract)
        : 100;
    if (!Number.isFinite(strike) || strike <= 0 || !oi || !gamma) continue;

    // gamma × oi × shares_per_contract × spot² × 0.01 — SpotGamma per-1%-move dealer $-gamma.
    const contrib = gamma * oi * sharesPerContract * spot * spot * 0.01;
    const row = byStrike.get(strike) ?? { call: 0, put: 0 };
    if (type === "call") row.call += contrib;
    else if (type === "put") row.put -= contrib;
    byStrike.set(strike, row);
  }

  return Array.from(byStrike.entries()).map(([strike, g]) => ({
    strike,
    call_gamma_oi: g.call,
    put_gamma_oi: g.put,
  }));
}

/** 0DTE GEX strike rows from Polygon chain snapshot (SPX + SPXW). UW fallback if empty. */
export async function fetchPolygonOdteGexRows(
  spot: number,
  expiry = todayEtYmd(),
  { forceRefresh = false }: { forceRefresh?: boolean } = {}
): Promise<Record<string, unknown>[]> {
  const { rows } = await fetchPolygonOdteDeskBundle(spot, expiry, { forceRefresh });
  return rows;
}

/** Options chain near the money for Largo terminal tools. */
export async function fetchPolygonOptionsChain(
  underlying: string,
  spot: number,
  expiry: string
): Promise<ChainContract[]> {
  if (!polygonConfigured() || spot <= 0) return [];
  const root = underlying.toUpperCase();
  if (root === "SPX") {
    // SPX + SPXW options both live under the I:SPX index underlying on Polygon/Massive.
    return fetchChainBand("I:SPX", spot, expiry, 0.015);
  }
  return fetchChainBand(root, spot, expiry, 0.015);
}

/** ATM ± bandPct chain snapshot for Night Hawk playbook validation. */
export async function fetchPolygonAtmOptionsChain(
  underlying: string,
  spot: number,
  expiry: string,
  bandPct = 0.05
): Promise<ChainContract[]> {
  if (!polygonConfigured() || spot <= 0) return [];
  const root = underlying.toUpperCase();
  if (root === "SPX") {
    // SPX + SPXW options both live under the I:SPX index underlying on Polygon/Massive.
    return fetchChainBand("I:SPX", spot, expiry, bandPct);
  }
  return fetchChainBand(root, spot, expiry, bandPct);
}

/**
 * ATM ± bandPct chain snapshot across ALL non-expired expiries (no expiry filter).
 * Single API call that returns contracts for every available expiry in the strike band,
 * so the caller discovers expiries AND gets chain data in one round-trip. Used by
 * Night Hawk's resolveTickerChainRows to bypass the broken reference-API-based
 * expiry discovery (that endpoint doesn't include open_interest).
 */
export async function fetchPolygonAtmChainAllExpiries(
  underlying: string,
  spot: number,
  bandPct = 0.05
): Promise<ChainContract[]> {
  if (!polygonConfigured() || spot <= 0) return [];
  const root = underlying.toUpperCase();
  const optionsRoot = root === "SPX" ? "I:SPX" : root;

  const band = Math.max(spot * bandPct, 80);
  const lo = Math.floor(spot - band);
  const hi = Math.ceil(spot + band);

  const params = new URLSearchParams({
    "strike_price.gte": String(lo),
    "strike_price.lte": String(hi),
    limit: "250",
    apiKey: KEY,
  });

  const out: ChainContract[] = [];
  let page = await polygonFetchUrl(`/v3/snapshot/options/${optionsRoot}?${params}`);
  let guard = 0;
  // Same null-collapse bug class fixed elsewhere in this file (fetchChainBand immediately above,
  // fetchHeatmapBandLoHi/Unfiltered, fetchPolygonOiByExpiry) — a failed re-fetch of a KNOWN next
  // page must not be allowed to masquerade as a clean end of chain. Unlike those, this function
  // previously carried NO truncation signal at all (not even a broken one), so Night Hawk's
  // resolveTickerChainRows (the sole caller) had no way to ever learn a partial, all-expiries
  // chain had been silently returned — every downstream expiry-discovery/chain-data read from it
  // just looked complete. This only restores observability (a console.warn via the same shared
  // helper every sibling pagination loop in this file already uses); it does not change this
  // function's return type or its callers' contract.
  let midPaginationFetchFailed = false;
  while (page && guard < CHAIN_BAND_PAGE_GUARD) {
    out.push(...(page.results ?? []));
    if (!page.next_url) break;
    const next = await polygonFetchUrl(page.next_url);
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  if (midPaginationFetchFailed || page?.next_url) {
    warnChainTruncated("fetchPolygonAtmChainAllExpiries", optionsRoot, guard);
  }
  return out;
}

export function summarizeOiByStrike(contracts: ChainContract[], limit = 20) {
  const byStrike = new Map<number, { call_oi: number; put_oi: number }>();
  for (const c of contracts) {
    const strike = Number(c.details?.strike_price);
    const oi = Number(c.open_interest ?? 0);
    const type = String(c.details?.contract_type ?? "").toLowerCase();
    if (!Number.isFinite(strike) || strike <= 0 || !oi) continue;
    const row = byStrike.get(strike) ?? { call_oi: 0, put_oi: 0 };
    if (type === "call") row.call_oi += oi;
    else if (type === "put") row.put_oi += oi;
    byStrike.set(strike, row);
  }
  return Array.from(byStrike.entries())
    .map(([strike, oi]) => ({ strike, ...oi, total_oi: oi.call_oi + oi.put_oi }))
    .sort((a, b) => b.total_oi - a.total_oi)
    .slice(0, limit);
}

export function computeMaxPainFromChain(contracts: ChainContract[]): number | null {
  const byStrike = summarizeOiByStrike(contracts, 500);
  if (!byStrike.length) return null;
  // Scan in STRIKE-ascending order, not summarizeOiByStrike's own return order. That helper sorts
  // its rows by DESCENDING total_oi for its own OI-ranked-display callers — unrelated to strike
  // price — so scanning its output directly let an exact pain tie between two strikes resolve to
  // whichever one happened to carry MORE total open interest, not a function of the actual
  // max-pain data at all. Same bug class, same fix (sort ascending by strike before the strict-`<`
  // argmin scan keeps the tie on the LOWER strike, deterministically, regardless of OI) as
  // wallsFromStrikeTotals's documented fix in gex-cross-validation-core.ts.
  const sortedByStrike = [...byStrike].sort((a, b) => a.strike - b.strike);
  let bestStrike: number | null = null;
  let bestPain = Infinity;
  for (const candidate of sortedByStrike) {
    let pain = 0;
    for (const row of sortedByStrike) {
      if (row.strike < candidate.strike) pain += (candidate.strike - row.strike) * row.call_oi;
      if (row.strike > candidate.strike) pain += (row.strike - candidate.strike) * row.put_oi;
    }
    if (pain < bestPain) {
      bestPain = pain;
      bestStrike = candidate.strike;
    }
  }
  return bestStrike;
}

export function formatChainContracts(
  contracts: ChainContract[],
  spot: number,
  optionType?: "call" | "put",
  limit = 24
) {
  const want = optionType?.toLowerCase();
  return contracts
    .filter((c) => {
      const type = String(c.details?.contract_type ?? "").toLowerCase();
      if (want && type !== want) return false;
      return Number(c.details?.strike_price) > 0;
    })
    .sort(
      (a, b) =>
        Math.abs(Number(a.details?.strike_price) - spot) -
        Math.abs(Number(b.details?.strike_price) - spot)
    )
    .slice(0, limit)
    .map((c) => ({
      strike: Number(c.details?.strike_price),
      type: c.details?.contract_type,
      expiry: c.details?.expiration_date,
      oi: Number(c.open_interest ?? 0),
      iv: Number((c as { implied_volatility?: number }).implied_volatility ?? 0),
      delta: Number((c as { greeks?: { delta?: number } }).greeks?.delta ?? 0),
      gamma: Number(c.greeks?.gamma ?? 0),
      bid: Number((c as { last_quote?: { bid?: number } }).last_quote?.bid ?? 0),
      ask: Number((c as { last_quote?: { ask?: number } }).last_quote?.ask ?? 0),
    }));
}

type RefContract = {
  expiration_date?: string;
  contract_type?: string;
  open_interest?: number;
};

type RefContractsResponse = {
  results?: RefContract[];
  next_url?: string;
};

const positioningCache = new Map<string, { at: number; bundle: PolygonPositioningBundle }>();
const positioningInflight = new Map<string, Promise<PolygonPositioningBundle>>();

function positioningCacheMs(): number {
  const sec = Number(process.env.POLYGON_POSITIONING_CACHE_SEC ?? 30);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 30_000;
}

export type PolygonPositioningBundle = {
  rows: Record<string, unknown>[];
  maxPain: number | null;
  spot: number;
  source: "polygon";
  expiry: string;
};

async function buildPolygonPositioningBundle(
  sym: string,
  expiry: string,
  opts?: { spot?: number }
): Promise<PolygonPositioningBundle> {
  if (!polygonConfigured()) {
    return { rows: [], maxPain: null, spot: 0, source: "polygon", expiry };
  }

  let spot = opts?.spot ?? 0;
  if (spot <= 0) {
    // Resolve via the OPTIONS root so index names (SPX→I:SPX, etc.) hit the indices snapshot;
    // fetchStockSnapshot(sym) returns no row for an index and would leave spot 0.
    const { optionsRoot } = resolveOptionsRoot(sym);
    const snap = await resolveSpotSnapshot(optionsRoot);
    spot = snap?.price ?? 0;
  }
  if (spot <= 0) {
    return { rows: [], maxPain: null, spot: 0, source: "polygon", expiry };
  }

  const contracts = await fetchPolygonOptionsChain(sym, spot, expiry);
  const rows = aggregateGexRows(contracts, spot);
  const maxPain = computeMaxPainFromChain(contracts);
  return { rows, maxPain, spot, source: "polygon", expiry };
}

/** GEX rows + max pain from Polygon options chain — any underlying (SPX uses SPX+SPXW). */
export async function fetchPolygonPositioningBundle(
  underlying: string,
  opts?: { spot?: number; expiry?: string }
): Promise<PolygonPositioningBundle> {
  const sym = underlying.toUpperCase();
  const expiry = opts?.expiry ?? todayEtYmd();
  const cacheKey = `${sym}:${expiry}`;
  const now = Date.now();
  const cached = positioningCache.get(cacheKey);
  if (cached && gexHeatmapCacheEntryWithinTtl(cached.at, now, positioningCacheMs())) {
    return cached.bundle;
  }

  const inflight = positioningInflight.get(cacheKey);
  if (inflight) return inflight;

  const build = (async () => {
    const bundle = await buildPolygonPositioningBundle(sym, expiry, opts);
    if (bundle.rows.length) {
      // Bound: keyed by user-supplied ticker → cap so garbage symbols can't leak memory.
      if (positioningCache.size > 200) positioningCache.clear();
      positioningCache.set(cacheKey, { at: Date.now(), bundle });
    }
    return bundle;
  })();

  positioningInflight.set(cacheKey, build);
  try {
    return await build;
  } finally {
    positioningInflight.delete(cacheKey);
  }
}

/** OI aggregated by expiry from Polygon reference contracts (unlimited plan).
 *
 * Live-caught (2026-07-03, docs/audit/FINDINGS.md): a flat 12-page guard truncated
 * AAPL's chain every poll ("chain incomplete, walls/OI/IV understated") — the same
 * "chasing the live chain size with a static number" bug fetchHeatmapBand already
 * hit once for SPX (see comment on HEATMAP_PAGE_GUARD above). But this function is
 * called from a LIVE per-request path (Largo tool), unlike the cron-warmed heatmap,
 * so the fix isn't "raise to an unbounded backstop" — it's "stop on the actual
 * completion condition": contracts arrive sorted by expiration_date ascending, so
 * once we've seen `limit + 1` DISTINCT expiries, every one of the target `limit`
 * nearest expiries is provably closed out (a later expiry has started, so no more
 * contracts for an earlier one can arrive). A generous page backstop still bounds
 * worst-case latency on this live path.
 */
export async function fetchPolygonOiByExpiry(
  underlying: string,
  limit = 12
): Promise<Array<{ expiry: string; call_oi: number; put_oi: number; total_oi: number }>> {
  if (!polygonConfigured()) return [];
  const root = underlying.toUpperCase();
  const today = todayEtYmd();
  const params = new URLSearchParams({
    underlying_ticker: root,
    expired: "false",
    limit: "250",
    sort: "expiration_date",
    order: "asc",
    "expiration_date.gte": today,
    apiKey: KEY,
  });

  const PAGE_GUARD = 40; // bounded backstop — this is a live per-request path, not a cron warm path
  const byExpiry = new Map<string, { call_oi: number; put_oi: number }>();
  let page: RefContractsResponse | null = await polygonRefFetch(`/v3/reference/options/contracts?${params}`);
  let guard = 0;
  // Same null-collapse bug class fixed elsewhere in this file (fetchPolygonIvTermStructure,
  // fetchHeatmapBandLoHi/Unfiltered): polygonRefFetch returns null on BOTH a failed re-fetch AND
  // would otherwise be the "no more data" signal — but it's only re-invoked below once a
  // next_url is already known to exist, so a null result there can only mean that known-good
  // page failed to fetch, never a legitimate end. Without tracking it separately, the
  // `page?.next_url` check below (the only thing standing between a transient Polygon failure
  // and this function's own "N distinct expiries seen ⇒ provably complete" proof in the doc
  // comment above) goes `undefined` on a null page exactly like a clean completion would, so a
  // mid-pagination hiccup silently returns a PARTIAL byExpiry map with no truncation warning at
  // all — understating OI for the nearest expiries this is specifically meant to guarantee.
  let midPaginationFetchFailed = false;

  while (page && guard < PAGE_GUARD && byExpiry.size <= limit) {
    for (const c of page.results ?? []) {
      const expiry = String(c.expiration_date ?? "").slice(0, 10);
      if (!expiry) continue;
      const oi = Number(c.open_interest ?? 0);
      const type = String(c.contract_type ?? "").toLowerCase();
      const row = byExpiry.get(expiry) ?? { call_oi: 0, put_oi: 0 };
      // Count every contract — the reference endpoint sometimes omits open_interest
      // entirely (returns null/undefined), which the old `if (!oi) continue` filter
      // discarded, causing the entire function to return [] and breaking
      // downstream expiry discovery.
      if (type === "call") row.call_oi += oi;
      else if (type === "put") row.put_oi += oi;
      byExpiry.set(expiry, row);
    }
    if (!page.next_url) break;
    if (byExpiry.size > limit) break;
    const next = await polygonRefFetch(page.next_url);
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  if ((midPaginationFetchFailed || page?.next_url) && byExpiry.size <= limit) {
    warnChainTruncated("fetchPolygonOiByExpiry", underlying, guard);
  }

  return Array.from(byExpiry.entries())
    .map(([expiry, oi]) => ({
      expiry,
      call_oi: oi.call_oi,
      put_oi: oi.put_oi,
      total_oi: oi.call_oi + oi.put_oi,
    }))
    .sort((a, b) => a.expiry.localeCompare(b.expiry))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// IV Term Structure
// ---------------------------------------------------------------------------

export type PolygonIvTermPoint = {
  expiry: string;
  avg_iv: number;
  call_iv: number;
  put_iv: number;
  dte: number;
};

type SnapshotContract = {
  details?: {
    expiration_date?: string;
    contract_type?: string;
  };
  implied_volatility?: number;
};

type SnapshotResponse = {
  results?: SnapshotContract[];
  next_url?: string;
};

const ivTermCache = new Map<string, { at: number; data: PolygonIvTermPoint[] }>();
const IV_TERM_CACHE_MS = 5 * 60_000; // 5 minutes

/**
 * Fetch IV term structure for a ticker from Polygon options chain snapshot.
 * Groups all contracts by expiry date and averages call + put IV per expiry.
 * Results are sorted ascending by expiry date and cached for 5 minutes.
 *
 * Live-caught (docs/audit/FINDINGS.md): this loop had its OWN hardcoded 20-page
 * guard — the exact "chasing the live chain size with a static number" bug class
 * fetchHeatmapBand and fetchPolygonOiByExpiry already hit for SPX/AAPL (see the
 * comments on HEATMAP_PAGE_GUARD and fetchPolygonOiByExpiry above) — except this
 * instance was never migrated to the shared, already-fixed guard when those were
 * raised, so it kept truncating SPX's full chain on every 5-min cache miss ("chain
 * incomplete, walls/OI/IV understated" firing live in production). Unlike
 * fetchPolygonOiByExpiry, there's no "N distinct expiries seen" early-exit here —
 * this function needs the WHOLE term structure, not just the nearest few expiries —
 * so it shares HEATMAP_PAGE_GUARD directly rather than inventing a third bound.
 */
export async function fetchPolygonIvTermStructure(
  ticker: string
): Promise<PolygonIvTermPoint[]> {
  if (!polygonConfigured()) return [];
  const root = ticker.toUpperCase();
  const now = Date.now();
  const cached = ivTermCache.get(root);
  if (cached && gexHeatmapCacheEntryWithinTtl(cached.at, now, IV_TERM_CACHE_MS)) return cached.data;

  const today = todayEtYmd();
  const todayMs = new Date(today).getTime();

  const params = new URLSearchParams({
    limit: "250",
    apiKey: KEY,
  });

  const byExpiry = new Map<
    string,
    { callIvSum: number; callCount: number; putIvSum: number; putCount: number }
  >();

  let page: SnapshotResponse | null = await polygonFetchUrl(
    `/v3/snapshot/options/${root}?${params}`
  ) as SnapshotResponse | null;
  let guard = 0;
  // `polygonFetchUrl` collapses any non-2xx/thrown-network-error into the SAME `null` as "there is
  // nothing more to fetch" — the only way to tell them apart is to notice it happened on a page we
  // asked for BECAUSE a previous page's `next_url` said more existed. The existing
  // `page?.next_url` truncation check below can't see this: once a mid-pagination fetch fails,
  // `page` itself IS null, so `page?.next_url` is `undefined` and warnChainTruncated never fires —
  // a transient blip reads as "that was the whole chain", and the PARTIAL byExpiry map built from
  // whatever pages DID succeed then gets written into `ivTermCache` for a full 5 minutes as if it
  // were the complete term structure (far expiries missing, with no signal anywhere that it's
  // incomplete). Same bug class as the GEX-heatmap chain-less negative cache fixed just above in
  // this file — cache nothing, or warn, rather than let a failure masquerade as a confirmed result.
  let midPaginationFetchFailed = false;

  while (page && guard < HEATMAP_PAGE_GUARD) {
    for (const c of page.results ?? []) {
      const expiry = String(c.details?.expiration_date ?? "").slice(0, 10);
      if (!expiry || expiry < today) continue;
      const iv = Number(c.implied_volatility ?? 0);
      if (!iv || !Number.isFinite(iv)) continue;
      const type = String(c.details?.contract_type ?? "").toLowerCase();
      const row = byExpiry.get(expiry) ?? {
        callIvSum: 0,
        callCount: 0,
        putIvSum: 0,
        putCount: 0,
      };
      if (type === "call") {
        row.callIvSum += iv;
        row.callCount += 1;
      } else if (type === "put") {
        row.putIvSum += iv;
        row.putCount += 1;
      }
      byExpiry.set(expiry, row);
    }
    if (!page.next_url) break;
    const next = await polygonFetchUrl(page.next_url) as SnapshotResponse | null;
    if (next == null) midPaginationFetchFailed = true;
    page = next;
    guard += 1;
  }
  if (page?.next_url) warnChainTruncated("fetchPolygonIvTermStructure", root, guard);
  if (midPaginationFetchFailed) {
    console.warn(
      `[polygon-gex] fetchPolygonIvTermStructure(${logToken(root)}) pagination fetch failed mid-chain — ` +
        `term structure is incomplete, not caching.`
    );
  }

  const data: PolygonIvTermPoint[] = Array.from(byExpiry.entries())
    .map(([expiry, row]) => {
      const callIv = row.callCount > 0 ? row.callIvSum / row.callCount : 0;
      const putIv = row.putCount > 0 ? row.putIvSum / row.putCount : 0;
      const count = (row.callCount > 0 ? 1 : 0) + (row.putCount > 0 ? 1 : 0);
      const avg_iv = count > 0 ? (callIv + putIv) / count : 0;
      const expiryMs = new Date(expiry).getTime();
      const dte = Math.max(0, Math.round((expiryMs - todayMs) / 86_400_000));
      return {
        expiry,
        avg_iv: Number(avg_iv.toFixed(4)),
        call_iv: Number(callIv.toFixed(4)),
        put_iv: Number(putIv.toFixed(4)),
        dte,
      };
    })
    .filter((p) => p.avg_iv > 0)
    .sort((a, b) => a.expiry.localeCompare(b.expiry));

  if (data.length && !midPaginationFetchFailed) {
    // Bound: keyed by user-supplied ticker → cap so garbage symbols can't leak memory.
    if (ivTermCache.size > 200) ivTermCache.clear();
    ivTermCache.set(root, { at: now, data });
  }
  return data;
}

// ---------------------------------------------------------------------------
// Realized Volatility
// ---------------------------------------------------------------------------

export type PolygonRealizedVol = {
  realized_vol_30d: number;
  realized_vol_10d: number;
};

const realizedVolCache = new Map<string, { at: number; data: PolygonRealizedVol }>();
const REALIZED_VOL_CACHE_MS = 5 * 60_000; // 5 minutes

function annualizedVol(closes: number[], window: number): number {
  const slice = closes.slice(-window);
  if (slice.length < 2) return 0;
  const logReturns: number[] = [];
  for (let i = 1; i < slice.length; i++) {
    if (slice[i - 1] > 0 && slice[i] > 0) {
      logReturns.push(Math.log(slice[i] / slice[i - 1]));
    }
  }
  if (logReturns.length < 2) return 0;
  const mean = logReturns.reduce((s, v) => s + v, 0) / logReturns.length;
  const variance =
    logReturns.reduce((s, v) => s + (v - mean) ** 2, 0) / (logReturns.length - 1);
  return Number((Math.sqrt(variance) * Math.sqrt(252)).toFixed(6));
}

/**
 * Compute annualized realized volatility for a ticker using Polygon daily bars.
 * Returns 30-day and 10-day realized vol. Cached for 5 minutes.
 */
export async function fetchPolygonRealizedVol(
  ticker: string,
  days = 30
): Promise<PolygonRealizedVol> {
  if (!polygonConfigured()) return { realized_vol_30d: 0, realized_vol_10d: 0 };
  const root = ticker.toUpperCase();
  const now = Date.now();
  const cached = realizedVolCache.get(root);
  if (cached && gexHeatmapCacheEntryWithinTtl(cached.at, now, REALIZED_VOL_CACHE_MS)) return cached.data;

  // Import fetchAggBars from polygon-largo to avoid duplicating the bar-fetch logic.
  const { fetchAggBars } = await import("./polygon-largo");
  const today = todayEtYmd();
  // Fetch enough bars: max(days, 30) + buffer for weekends/holidays.
  const lookback = Math.max(days, 30);
  const fromDays = Math.ceil(lookback * 1.5) + 10;
  const fromDate = new Date(Date.now() - fromDays * 86_400_000)
    .toISOString()
    .slice(0, 10);

  // For SPX use the Polygon index ticker prefix.
  const polyTicker = root === "SPX" ? "I:SPX" : root;
  const bars = await fetchAggBars(polyTicker, 1, "day", fromDate, today, String(lookback + 20)).catch(
    () => []
  );

  const closes = bars.map((b) => b.c).filter((c) => c > 0);
  const data: PolygonRealizedVol = {
    realized_vol_30d: annualizedVol(closes, 31), // 31 closes = 30 log-returns
    realized_vol_10d: annualizedVol(closes, 11), // 11 closes = 10 log-returns
  };

  if (data.realized_vol_30d > 0 || data.realized_vol_10d > 0) {
    // Bound: keyed by user-supplied ticker → cap so garbage symbols can't leak memory.
    if (realizedVolCache.size > 200) realizedVolCache.clear();
    realizedVolCache.set(root, { at: now, data });
  }
  return data;
}

// ---------------------------------------------------------------------------

async function polygonRefFetch(url: string): Promise<RefContractsResponse | null> {
  if (!polygonConfigured()) return null;
  const sep = url.includes("?") ? "&" : "?";
  const full = url.startsWith("http")
    ? `${url}${sep}apiKey=${KEY}`
    : `${BASE}${url}${sep}apiKey=${KEY}`;
  const endpointKey = url.startsWith("http")
    ? "/v3/reference/options/contracts"
    : url.split("?")[0] || "/v3/reference/options/contracts";
  try {
    const res = await polygonTrackedFetch(endpointKey, full, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as RefContractsResponse;
  } catch {
    return null;
  }
}
