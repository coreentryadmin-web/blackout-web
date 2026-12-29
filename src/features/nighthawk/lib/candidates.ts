import {
  CANDIDATE_MIN_BASELINE_PREMIUM,
  CANDIDATE_MIN_UNDERLYING_PRICE,
  CANDIDATE_PREMIUM_SLOTS,
  CANDIDATE_UNUSUAL_SLOTS,
  CANDIDATE_UNUSUALNESS_LOOKBACK_DAYS,
  INDEX_SET,
  LEVERAGED_ETP_SET,
  nighthawkFocusTickers,
  focusSymbol,
} from "./constants";
import { dbConfigured, fetchTickersAvgDailyPremium, insertNighthawkCandidateSnapshots } from "@/lib/db";
import { alertCandidateSnapshotWriteFailure } from "./candidate-snapshot-alert";
import { fetchTickersFlowStreaks } from "./flow-streak";
import type { MarketWideContext } from "./market-wide";
import type { PredictionConsensusSignal } from "@/lib/providers/unusual-whales";
import { classifyMarketRegime, type MarketRegimeTag } from "./market-regime";
import { compareCandidatePool, buildBreakoutConfluenceShadowSnapshotRow } from "./candidates-breakout-shadow";

function safeFloat(v: unknown): number {
  const n = Number(String(v ?? 0).replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function flowPrintKey(row: Record<string, unknown>): string {
  const strike = safeFloat(row.strike ?? row.price);
  const expiry = String(row.expiry ?? row.expiration ?? "").slice(0, 10);
  return `${strike}|${expiry}`;
}

function spreadMultiplier(distinctStrikes: number): number {
  if (distinctStrikes <= 2) return 0.7;
  if (distinctStrikes >= 4) return 1.2;
  return 1;
}

function streakMultiplier(streakDays: number): number {
  if (streakDays >= 5) return 1.7;
  if (streakDays >= 3) return 1.4;
  return 1;
}

function unusualnessMultiplier(ratio: number): number {
  return clamp(ratio, 0.5, 3);
}

/**
 * Structural instrument filter (audit MEDIUM: none existed — a 3x leveraged ETF,
 * SPAC warrant, or unit with one unusual print became a full "stock" candidate and
 * was scored by machinery built for single names). Excludes:
 *  - index products (INDEX_SET) and leveraged/inverse ETPs + VIX wrappers,
 *  - SPAC-suffix instruments: 5-char tickers ending W/U/R (warrant/unit/right
 *    convention) and explicit ".WS"/"-WT"-style suffixes.
 */
export function isExcludedInstrument(ticker: string): boolean {
  const t = ticker.toUpperCase();
  if (INDEX_SET.has(t) || LEVERAGED_ETP_SET.has(t)) return true;
  if (/[.\-+](WS|WT|W|U|R|RT)$/.test(t)) return true;
  if (/^[A-Z]{4}[WUR]$/.test(t)) return true;
  return false;
}

/** Night Hawk lanes only: the owner's focus names (SPY/QQQ/SPX are index products) are let through.
 *  Shared callers (Swing discovery) keep using isExcludedInstrument unchanged. */
function isLaneExcluded(ticker: string): boolean {
  if (nighthawkFocusTickers()?.has(focusSymbol(ticker))) return false;
  return isExcludedInstrument(ticker);
}

type TickerAggregate = {
  ticker: string;
  rawPremium: number;
  baseScore: number;
  distinctPrints: Set<string>;
  /** Highest underlying price observed on this ticker's rows (0 = never carried). */
  maxUnderlying: number;
};

function aggregateTickerFlows(
  stockFlows: Record<string, unknown>[],
  hotChains: Record<string, unknown>[],
  opts: {
    sweepBonus: number;
    minLiquidity: number;
    watchSet: Set<string> | null;
    /** Cross-source corroboration rows (UW top-net-impact) — audit: fetched but never used. */
    topNetImpact?: Record<string, unknown>[];
  }
): Map<string, TickerAggregate> {
  const { sweepBonus, minLiquidity, watchSet, topNetImpact } = opts;
  const byTicker = new Map<string, TickerAggregate>();

  const touch = (ticker: string): TickerAggregate => {
    const cur = byTicker.get(ticker);
    if (cur) return cur;
    const next: TickerAggregate = { ticker, rawPremium: 0, baseScore: 0, distinctPrints: new Set(), maxUnderlying: 0 };
    byTicker.set(ticker, next);
    return next;
  };

  for (const r of stockFlows) {
    const ticker = String(r.ticker ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    if (watchSet && !watchSet.has(ticker)) continue;

    const prem = safeFloat(r.total_premium ?? r.premium);
    if (prem < minLiquidity) continue;

    let bonus = r.has_sweep ? sweepBonus : 1;
    if (r.all_opening_trades) bonus *= 1.3;

    const agg = touch(ticker);
    agg.rawPremium += prem;
    agg.baseScore += prem * bonus;
    agg.maxUnderlying = Math.max(agg.maxUnderlying, safeFloat(r.underlying_price ?? r.stock_price));
    const key = flowPrintKey(r);
    if (key !== "0|") agg.distinctPrints.add(key);
  }

  for (const r of hotChains) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    if (watchSet && !watchSet.has(ticker)) continue;

    const prem = safeFloat(r.total_premium ?? r.premium);
    if (prem < minLiquidity) continue;

    const agg = touch(ticker);
    agg.rawPremium += prem;
    agg.baseScore += prem * 0.5;
  }

  // Cross-source corroboration (audit HIGH: mono-source discovery): UW's top-net-impact
  // screen ("names driving net premium") was fetched by market-wide but never reached
  // discovery. Weighted 0.75 — independent-screen corroboration, below first-class flow
  // rows but above the hot-chains re-aggregation of the same tape.
  for (const r of topNetImpact ?? []) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    if (watchSet && !watchSet.has(ticker)) continue;

    const prem = Math.abs(safeFloat(r.net_premium ?? r.total_premium ?? r.premium));
    if (prem < minLiquidity) continue;

    const agg = touch(ticker);
    agg.rawPremium += prem;
    agg.baseScore += prem * 0.75;
  }

  if (watchSet && byTicker.size === 0) {
    for (const ticker of Array.from(watchSet)) {
      if (!isLaneExcluded(ticker)) {
        byTicker.set(ticker, { ticker, rawPremium: 0, baseScore: 1, distinctPrints: new Set(), maxUnderlying: 0 });
      }
    }
  }

  // Penny/garbage-runner floor: only applied when a row actually carried the
  // underlying price — absence of the field must not evict legitimate names.
  for (const [ticker, agg] of Array.from(byTicker.entries())) {
    if (agg.maxUnderlying > 0 && agg.maxUnderlying < CANDIDATE_MIN_UNDERLYING_PRICE) {
      byTicker.delete(ticker);
    }
  }

  return byTicker;
}

export type CandidateSelectionRow = {
  ticker: string;
  raw_premium: number;
  base_score: number;
  unusualness: number;
  weighted_score: number;
  streak_days: number;
  distinct_prints: number;
};

function mergeCandidateSlots(
  premiumRanked: CandidateSelectionRow[],
  unusualRanked: CandidateSelectionRow[],
  maxTickers: number
): string[] {
  const premiumSlots = Math.min(CANDIDATE_PREMIUM_SLOTS, maxTickers);
  const unusualSlots = Math.min(CANDIDATE_UNUSUAL_SLOTS, Math.max(0, maxTickers - premiumSlots));
  const picked = new Set<string>();
  const out: string[] = [];

  for (const row of premiumRanked) {
    if (out.length >= premiumSlots) break;
    if (picked.has(row.ticker)) continue;
    picked.add(row.ticker);
    out.push(row.ticker);
  }

  for (const row of unusualRanked) {
    if (out.length >= premiumSlots + unusualSlots || out.length >= maxTickers) break;
    if (picked.has(row.ticker)) continue;
    picked.add(row.ticker);
    out.push(row.ticker);
  }

  const allRanked = [...premiumRanked].sort((a, b) => b.weighted_score - a.weighted_score);
  for (const row of allRanked) {
    if (out.length >= maxTickers) break;
    if (picked.has(row.ticker)) continue;
    picked.add(row.ticker);
    out.push(row.ticker);
  }

  return out;
}

/** Premium-relative candidate gate — surfaces unusual mid-cap flow over routine mega-cap tape. */
export async function extractCandidateTickers(
  stockFlows: Record<string, unknown>[],
  hotChains: Record<string, unknown>[],
  maxTickers = 20,
  opts?: {
    sweepBonus?: number;
    minLiquidity?: number;
    watchlist?: string[];
    /** UW top-net-impact rows for cross-source corroboration (see aggregateTickerFlows). */
    topNetImpact?: Record<string, unknown>[];
  }
): Promise<string[]> {
  const sweepBonus = opts?.sweepBonus ?? 1.5;
  const minLiquidity = opts?.minLiquidity ?? 0;
  const watchSet =
    opts?.watchlist && opts.watchlist.length
      ? new Set(opts.watchlist.map((t) => t.toUpperCase()))
      : null;

  const aggregates = aggregateTickerFlows(stockFlows, hotChains, {
    sweepBonus,
    minLiquidity,
    watchSet,
    topNetImpact: opts?.topNetImpact,
  });
  if (!aggregates.size) return [];

  const tickers = Array.from(aggregates.keys());
  let avgPremiums: Record<string, number> = {};
  let streaks: Record<string, { streak_days: number }> = {};

  if (dbConfigured()) {
    [avgPremiums, streaks] = await Promise.all([
      fetchTickersAvgDailyPremium(tickers, CANDIDATE_UNUSUALNESS_LOOKBACK_DAYS),
      fetchTickersFlowStreaks(tickers),
    ]);
  }

  const rows: CandidateSelectionRow[] = [];

  for (const agg of Array.from(aggregates.values())) {
    const baseline = Math.max(
      avgPremiums[agg.ticker] ?? 0,
      CANDIDATE_MIN_BASELINE_PREMIUM
    );
    const unusualness = agg.rawPremium > 0 ? agg.rawPremium / baseline : 0;
    const spreadMult = spreadMultiplier(agg.distinctPrints.size);
    const streakMult = streakMultiplier(streaks[agg.ticker]?.streak_days ?? 0);
    const baseScore = agg.baseScore * spreadMult * streakMult;
    const weightedScore = baseScore * unusualnessMultiplier(unusualness);

    rows.push({
      ticker: agg.ticker,
      raw_premium: agg.rawPremium,
      base_score: baseScore,
      unusualness,
      weighted_score: weightedScore,
      streak_days: streaks[agg.ticker]?.streak_days ?? 0,
      distinct_prints: agg.distinctPrints.size,
    });
  }

  const premiumRanked = [...rows].sort((a, b) => b.weighted_score - a.weighted_score);
  const unusualRanked = [...rows].sort((a, b) => b.unusualness - a.unusualness);

  return mergeCandidateSlots(premiumRanked, unusualRanked, maxTickers);
}

// ── Multi-source candidate engine ──────────────────────────────────────────────
// Six independent lanes each produce a normalized 0–max_pts score per ticker.
// Tickers appearing in multiple lanes get a corroboration bonus. The top N by
// composite score become candidates. This replaces the flow-only path for the
// edition pipeline while keeping the old function for hunt-builder.

// Rebalanced 2026-08-05 (discovery-architecture redesign): FLOW's ceiling cut from 40 to 28 —
// at 40 vs a 103-point total, flow alone could singlehandedly out-rank every technical/catalyst
// signal combined ("biggest premium today" dominating the pool per the operator's own read of the
// architecture). BREAKOUT and CATALYST raised (10→18, 10→16) so real price-action/event signals
// can out-rank a merely-large options print — flow is still the single largest lane (real,
// current-day conviction deserves real weight) but no longer close to half the total ceiling.
// New total ceiling: 28+15+12+16+8+8+18=105 (was 103) — comparable scale, redistributed weight.
const LANE_MAX_FLOW = 28;
const LANE_MAX_OI = 15;
const LANE_MAX_UNUSUAL = 12;
const LANE_MAX_CATALYST = 16;
const LANE_MAX_PREDICTIONS = 8;
const LANE_MAX_MOVERS = 8;
const LANE_MAX_BREAKOUT = 18;

type LaneEntry = { ticker: string; rawScore: number };

function normalizeToMax(entries: LaneEntry[], maxPts: number): Map<string, number> {
  const top = entries.reduce((m, e) => Math.max(m, e.rawScore), 0);
  if (top <= 0) return new Map();
  const out = new Map<string, number>();
  for (const e of entries) {
    const prev = out.get(e.ticker) ?? 0;
    out.set(e.ticker, Math.max(prev, (e.rawScore / top) * maxPts));
  }
  return out;
}

/**
 * Raw dollar flow premium per ticker (sweep/opening-trade bonus multipliers folded in, no cap) --
 * extracted out of laneFlow() (pure "extract method" refactor, zero behavior change to laneFlow's
 * own return value) so the raw dollars are available to a caller that needs them, instead of only
 * the normalized 0-LANE_MAX_FLOW point value laneFlow() itself returns. Exported for the STAGE-2
 * candidate-snapshot capture (Night Hawk Legacy Signal Intelligence, Phase 1): the unusualness-
 * multiplier bug (candidates.ts:680-688 below) exists because this exact map used to be discarded
 * the moment laneFlow() returned -- capturing it is what lets a later corrected-ratio computation
 * (signal-intelligence-corrections.ts) be run against real historical data instead of guessed.
 */
export function laneFlowRawPremiums(ctx: MarketWideContext): Map<string, number> {
  const seen = new Map<string, number>();

  for (const r of ctx.stock_flows) {
    const ticker = String(r.ticker ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    const prem = safeFloat(r.total_premium ?? r.premium);
    if (prem <= 0) continue;
    const underlying = safeFloat(r.underlying_price ?? r.stock_price);
    if (underlying > 0 && underlying < CANDIDATE_MIN_UNDERLYING_PRICE) continue;
    let bonus = r.has_sweep ? 1.5 : 1;
    if (r.all_opening_trades) bonus *= 1.3;
    seen.set(ticker, (seen.get(ticker) ?? 0) + prem * bonus);
  }

  for (const r of ctx.hot_chains) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    const prem = safeFloat(r.total_premium ?? r.premium);
    if (prem <= 0) continue;
    seen.set(ticker, (seen.get(ticker) ?? 0) + prem * 0.5);
  }

  for (const r of ctx.top_net_impact) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    const prem = Math.abs(safeFloat(r.net_premium ?? r.total_premium ?? r.premium));
    if (prem <= 0) continue;
    seen.set(ticker, (seen.get(ticker) ?? 0) + prem * 0.75);
  }

  return seen;
}

function laneFlow(ctx: MarketWideContext): Map<string, number> {
  const seen = laneFlowRawPremiums(ctx);
  const entries: LaneEntry[] = [];
  for (const [ticker, score] of seen) entries.push({ ticker, rawScore: score });
  return normalizeToMax(entries, LANE_MAX_FLOW);
}

function laneOiChange(ctx: MarketWideContext): Map<string, number> {
  const entries: LaneEntry[] = [];
  for (const r of ctx.market_oi_change) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    const oiChange = Math.abs(safeFloat(r.oi_change ?? r.change ?? r.net_oi_change));
    const prem = Math.abs(safeFloat(r.total_premium ?? r.premium ?? 0));
    if (oiChange <= 0 && prem <= 0) continue;
    entries.push({ ticker, rawScore: oiChange + prem * 0.001 });
  }
  return normalizeToMax(entries, LANE_MAX_OI);
}

function laneUnusualTrades(ctx: MarketWideContext): Map<string, number> {
  const entries: LaneEntry[] = [];
  const byTicker = new Map<string, number>();
  for (const r of ctx.unusual_trades) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    const prem = safeFloat(r.premium ?? r.total_premium ?? r.ask ?? 0);
    const vol = safeFloat(r.volume ?? 0);
    byTicker.set(ticker, (byTicker.get(ticker) ?? 0) + Math.max(prem, vol * 0.1));
  }
  for (const [ticker, score] of byTicker) {
    if (score > 0) entries.push({ ticker, rawScore: score });
  }
  return normalizeToMax(entries, LANE_MAX_UNUSUAL);
}

function laneCatalyst(ctx: MarketWideContext): Map<string, number> {
  const entries: LaneEntry[] = [];
  const tickerRe = /\b([A-Z]{1,5})\b/g;

  for (const c of ctx.after_hours_catalysts) {
    const matches = c.title.match(tickerRe) ?? [];
    const binaryBoost = c.type === "binary" || c.type === "m&a" ? 1.5 : 1;
    for (const t of matches) {
      if (t.length < 2 || isLaneExcluded(t) || (INDEX_SET.has(t) && !nighthawkFocusTickers()?.has(t))) continue;
      if (["THE", "FOR", "AND", "CEO", "CFO", "FDA", "SEC", "IPO", "ETF", "NYSE", "EPS", "BUY", "NEW", "TOP", "LOW", "ALL", "BIG", "GET", "PUT", "SET", "NOT", "CAN", "MAY", "HAS", "ITS", "NOW", "SAY", "RUN", "CUT", "HIT", "KEY"].includes(t)) continue;
      entries.push({ ticker: t, rawScore: 6 * binaryBoost });
    }
  }

  for (const r of ctx.tomorrow_earnings) {
    const ticker = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!ticker || isLaneExcluded(ticker)) continue;
    entries.push({ ticker, rawScore: 4 });
  }

  return normalizeToMax(entries, LANE_MAX_CATALYST);
}

function lanePredictions(predictions: PredictionConsensusSignal[]): Map<string, number> {
  const entries: LaneEntry[] = [];
  for (const p of predictions) {
    const ticker = p.ticker.toUpperCase();
    if (isLaneExcluded(ticker)) continue;
    if (p.direction === "neutral") continue;
    entries.push({ ticker, rawScore: p.confidence_pct * p.sources.length });
  }
  return normalizeToMax(entries, LANE_MAX_PREDICTIONS);
}

function laneMovers(ctx: MarketWideContext): Map<string, number> {
  const entries: LaneEntry[] = [];
  for (const m of ctx.market_movers) {
    const ticker = m.ticker.toUpperCase();
    if (isLaneExcluded(ticker)) continue;
    if (m.price < CANDIDATE_MIN_UNDERLYING_PRICE) continue;
    if (m.change_pct == null) continue;
    entries.push({ ticker, rawScore: Math.abs(m.change_pct) });
  }
  return normalizeToMax(entries, LANE_MAX_MOVERS);
}

// ── Whole-market breakout lane (P2b) ────────────────────────────────────────────────
// The banger backtest (docs/audit/0DTE-RESEARCH.md) showed the confluence of gain% × VOLUME ×
// CLOSE-STRENGTH is what separates a real breakout from a weak-closing pop — heavy-volume movers hit
// ≥2× 91% vs 75%. laneMovers only weights abs(change_pct); this lane screens the WHOLE market
// (Polygon grouped-daily, already fetched for breadth — no extra API call) for closed-strong,
// high-volume breakouts and scores them by gain × close-strength. Additive: the corroboration bonus
// handles overlap with the flow/movers lanes, and the existing gates/scorer still decide what
// actually publishes — this only widens the top of the funnel toward tradeable bangers.
export const BREAKOUT_MIN_PRICE = 5;
/**
 * Upper price bound for the whole-market BREAKOUT/BREAKDOWN screen.
 *
 * Was $400 — that silently DROPPED the most liquid 0DTE underlyings once they
 * printed above it (live 2026-07-29: MU ≈ $783, AMD ≈ $432, META ≈ $589 all
 * failed the screen while the momentum-top chain budget was spent on sub-$100
 * names whose nearest listed expiry was a weekly → pickAtmZeroDteContract
 * returned null → `built 0 setup(s)` every scan → board looked FLOW-only even
 * with MERGE v2 + ZERODTE_SRC_BREAKOUT=1 live). Raise to $2,500 so high-priced
 * single-names with real same-day options stay eligible; penny/illiquid noise
 * is still gated by MIN_PRICE + MIN_VOLUME.
 */
export const BREAKOUT_MAX_PRICE = 2_500;
export const BREAKOUT_MIN_VOLUME = 750_000; // 2026-09-08: lowered from 1M (operator directive, volume complaint) — close-strength + gain filters still carry the quality signal
export const BREAKOUT_MIN_GAIN = 0.02; // 2026-09-08: lowered from 3% (was 5%) — same reasoning; close-strength filter is the quality gate, not the gain floor
export const BREAKOUT_MIN_CLOSE_STRENGTH = 0.5; // (c−l)/(h−l) — closed in the upper half of the range — UNCHANGED: this is the core confluence signal the banger backtest measured (91% vs 75% at 2x), not a scarcity knob

/** One whole-market breakout candidate screened from a grouped-daily bar. */
export type BreakoutMover = {
  ticker: string;
  /** Intraday gain (c−o)/o. */
  gain: number;
  volume: number;
  /** (c−l)/(h−l) — 1 = closed on the high (strong), 0 = closed on the low (fade). */
  close_strength: number;
  /** volume × close = $-volume, the liquidity/conviction rank. */
  dollar: number;
  /** Daily bar: h = high, l = low, o = open. Used for gain-over-range ranking. */
  bar: { h: number; l: number; o: number };
};

/** Pure whole-market breakout screen over grouped-daily bars. Returns the top `maxKeep` by $-volume.
 *  Bar shape is Polygon grouped-daily (T/o/h/l/c/v). Deterministic; no IO. */
export function screenBreakoutMovers(
  results: Array<{ T?: string; o?: number; h?: number; l?: number; c?: number; v?: number }>,
  maxKeep = 40
): BreakoutMover[] {
  const out: BreakoutMover[] = [];
  for (const r of results) {
    const ticker = String(r.T ?? "").toUpperCase();
    if (!ticker || ticker.includes(".") || isLaneExcluded(ticker)) continue;
    const c = Number(r.c);
    const o = Number(r.o);
    const h = Number(r.h);
    const l = Number(r.l);
    const v = Number(r.v);
    if (!(c >= BREAKOUT_MIN_PRICE && c <= BREAKOUT_MAX_PRICE) || !(v >= BREAKOUT_MIN_VOLUME)) continue;
    if (!(o > 0) || (c - o) / o < BREAKOUT_MIN_GAIN) continue;
    const range = h - l;
    const closeStrength = range > 0 ? (c - l) / range : 0;
    if (closeStrength < BREAKOUT_MIN_CLOSE_STRENGTH) continue;
    out.push({ ticker, gain: (c - o) / o, volume: v, close_strength: closeStrength, dollar: v * c, bar: { h, l, o } });
  }
  return out.sort((a, b) => b.dollar - a.dollar).slice(0, maxKeep);
}

/** Pure whole-market BREAKDOWN (short-side) screen over grouped-daily bars. The mirror of
 *  screenBreakoutMovers: screens for gap-DOWN movers (negative gain) that close WEAK (near the
 *  low of the range). Returns the top `maxKeep` by $-volume. `gain` is stored as the ABSOLUTE
 *  value (positive) so the downstream breakoutScore formula works unchanged; `close_strength` is
 *  the RAW (c-l)/(h-l) which is LOW for a breakdown (closed near the low = bearish conviction).
 *  Bar shape is Polygon grouped-daily (T/o/h/l/c/v). Deterministic; no IO. */
export function screenBreakdownMovers(
  results: Array<{ T?: string; o?: number; h?: number; l?: number; c?: number; v?: number }>,
  maxKeep = 40
): BreakoutMover[] {
  const out: BreakoutMover[] = [];
  for (const r of results) {
    const ticker = String(r.T ?? "").toUpperCase();
    if (!ticker || ticker.includes(".") || isLaneExcluded(ticker)) continue;
    const c = Number(r.c);
    const o = Number(r.o);
    const h = Number(r.h);
    const l = Number(r.l);
    const v = Number(r.v);
    if (!(c >= BREAKOUT_MIN_PRICE && c <= BREAKOUT_MAX_PRICE) || !(v >= BREAKOUT_MIN_VOLUME)) continue;
    // Breakdown = negative gain (gap-down) with magnitude >= the same threshold as breakouts.
    if (!(o > 0)) continue;
    const rawGain = (c - o) / o;
    if (rawGain > -BREAKOUT_MIN_GAIN) continue; // must be a real drop (at least -5%)
    const range = h - l;
    const closeStrength = range > 0 ? (c - l) / range : 1;
    // Weak close = closed near the LOW of the range (close_strength near 0). The inverse of the
    // breakout screen's "closed strong" (near the high). A breakdown that bounced back to close
    // mid-range is not a conviction short.
    if (closeStrength > (1 - BREAKOUT_MIN_CLOSE_STRENGTH)) continue; // close_strength must be <= 0.5
    // Store gain as abs() so breakoutScore's gain factor works unchanged; the caller sets direction.
    out.push({ ticker, gain: Math.abs(rawGain), volume: v, close_strength: closeStrength, dollar: v * c, bar: { h, l, o } });
  }
  return out.sort((a, b) => b.dollar - a.dollar).slice(0, maxKeep);
}

function laneBreakout(ctx: MarketWideContext): Map<string, number> {
  const entries: LaneEntry[] = [];
  for (const m of ctx.breakout_movers ?? []) {
    if (isExcludedInstrument(m.ticker)) continue;
    // A strong-closing 10% mover outranks a weak-closing 10% one; volume is already gated in the screen.
    entries.push({ ticker: m.ticker.toUpperCase(), rawScore: m.gain * (0.5 + m.close_strength) });
  }
  return normalizeToMax(entries, LANE_MAX_BREAKOUT);
}

export type MultiSourceCandidateRow = {
  ticker: string;
  composite_score: number;
  source_count: number;
  sources: string[];
  lane_scores: Record<string, number>;
};

/**
 * Per-lane composition of a SELECTED candidate pool (2026-08-05, root-cause instrumentation): for
 * each lane name, how many of the selected rows it touched (`tickers`) and what share of the
 * pool's total composite score it contributed (`scorePct`, 0-100, rounded). Pure — operates only
 * on the rows/lane names already computed by `extractMultiSourceCandidates`, no I/O — so a lane's
 * real contribution to a given night's pool can be measured and unit-tested directly instead of
 * inferring it from `LANE_MAX_FLOW`'s ceiling (a max-points cap on ONE lane's normalized score,
 * not a measurement of that lane's actual share of the tickers that made the final cut).
 */
export function laneComposition(
  rows: MultiSourceCandidateRow[],
  laneNames: string[]
): Record<string, { tickers: number; scorePct: number }> {
  const tickerCounts: Record<string, number> = {};
  const scoreSums: Record<string, number> = {};
  for (const name of laneNames) {
    tickerCounts[name] = 0;
    scoreSums[name] = 0;
  }
  let totalScore = 0;
  for (const row of rows) {
    totalScore += row.composite_score;
    for (const [name, pts] of Object.entries(row.lane_scores)) {
      tickerCounts[name] = (tickerCounts[name] ?? 0) + 1;
      scoreSums[name] = (scoreSums[name] ?? 0) + pts;
    }
  }
  const out: Record<string, { tickers: number; scorePct: number }> = {};
  for (const name of laneNames) {
    out[name] = {
      tickers: tickerCounts[name] ?? 0,
      scorePct: totalScore > 0 ? Math.round(((scoreSums[name] ?? 0) / totalScore) * 100) : 0,
    };
  }
  return out;
}

/** Compact one-line rendering of {@link laneComposition} for console/log output. */
export function formatLaneComposition(comp: Record<string, { tickers: number; scorePct: number }>): string {
  return Object.entries(comp)
    .map(([name, c]) => `${name}=${c.tickers}t/${c.scorePct}%`)
    .join(" ");
}

/** How many of the top-ranked names are admitted regardless of source_count (2026-08-05) — a
 *  genuinely dominant single-lane signal (e.g. a massive, unmistakable options sweep) is real
 *  evidence on its own and must not be discarded just because only one lane happened to see it
 *  first; corroboration hasn't caught up yet doesn't mean the signal is wrong. Below this rank,
 *  admission requires corroboration (see {@link applyConfluenceGate}). */
export const CONFLUENCE_PROTECTED_TOP = 20;
/** Minimum distinct lanes for a candidate ranked below {@link CONFLUENCE_PROTECTED_TOP} to enter
 *  the pool — single-lane "OI change only" or "mover only" noise below the protected top no
 *  longer gets a dossier just for showing up in exactly one lane. */
export const CONFLUENCE_MIN_SOURCES = 2;

/**
 * Confluence admission gate (2026-08-05, discovery-architecture redesign — operator's read: "the
 * selection has to be strong, not just OI/Flow"). `rows` must already be sorted by
 * `composite_score` descending. The top `protectedTop` are admitted unconditionally (protects a
 * genuinely dominant single-lane signal); every row after that must have `source_count >=
 * minSources` to be admitted. Pure and order-preserving — never re-sorts, only filters — so a
 * pre-sorted `rows` array in is a pre-sorted (possibly shorter) array out. Stops once `maxTickers`
 * have been admitted so a long tail of single-lane names doesn't need to be fully scanned.
 */
export function applyConfluenceGate(
  rows: MultiSourceCandidateRow[],
  maxTickers: number,
  protectedTop: number = CONFLUENCE_PROTECTED_TOP,
  minSources: number = CONFLUENCE_MIN_SOURCES
): MultiSourceCandidateRow[] {
  const admitted: MultiSourceCandidateRow[] = [];
  for (let i = 0; i < rows.length && admitted.length < maxTickers; i++) {
    const row = rows[i]!;
    if (i < protectedTop || row.source_count >= minSources) admitted.push(row);
  }
  return admitted;
}

/**
 * Fire-and-forget capture of every STAGE-2 candidate into nighthawk_candidate_snapshot (Night
 * Hawk Legacy Signal Intelligence, Phase 1) -- one 'discovery' row per candidate that reached
 * composite scoring (the full pre-confluence-gate pool, `rows`), plus one additional 'rejected'
 * row for every candidate the confluence gate then dropped. Never awaited by the caller and never
 * throws -- a write failure is logged and swallowed, same contract as
 * recordNighthawkStageRejectedAuditTrail (play-outcomes.ts), so this capture can never affect
 * which tickers get selected or delay/break the edition build. Zero read of its own output
 * anywhere in the live pipeline today -- this is write-only instrumentation.
 *
 * Before this existed, the confluence gate (applyConfluenceGate above) was the single most
 * invisible rejection point in the whole funnel: a ticker that failed it left no persisted
 * record at all, only a console.info summary of aggregate counts.
 */
export type DiscoveryStageSnapshotRow = {
  edition_for: string;
  ticker: string;
  stage: string;
  rank: number | null;
  score: number | null;
  gov_penalty: number | null;
  rejection_reason: string | null;
  selected_for_publish: boolean | null;
  snapshot_json: Record<string, unknown>;
};

export type DiscoveryStageExtras = Map<
  string,
  { raw_composite_score: number; streak_days: number; streak_multiplier: number; unusualness: Record<string, unknown> | null }
>;

/**
 * Pure row-builder for the STAGE-2 discovery capture — deliberately separated from the DB write
 * below (and exported) so it's directly unit-testable without importing @/lib/db at all. Testing
 * this through the full extractMultiSourceCandidates integration with a mocked db module is NOT
 * viable in this repo's test environment: candidates.ts's dependency graph transitively pulls in
 * flow-streak.ts, which imports "@/lib/db" via the alias form, and once ANY mock.module() call is
 * active in a test process, tsx stops resolving the "@/" alias across the WHOLE loaded graph, not
 * just the mocked specifier (documented in FINDINGS.md's thermalCompareForLargo entry, same tsx
 * resolver-hook class as #2073 — "anything that needs testing behind an aliased dynamic import
 * has to extract the pure part"). Extracting this builder is that same fix, applied here.
 *
 * One 'discovery' row per candidate that reached composite scoring (every entry in `rows`, the
 * full pre-confluence-gate pool), plus one additional 'rejected' row (reason: 'confluence_gate')
 * for every candidate NOT in `selectedRows`. `rank` is the candidate's 1-based position in `rows`
 * (which callers must have already sorted by composite_score descending).
 */
export function buildDiscoveryStageSnapshotRows(
  editionFor: string,
  rows: MultiSourceCandidateRow[],
  selectedRows: MultiSourceCandidateRow[],
  extras: DiscoveryStageExtras,
  marketRegime: MarketRegimeTag | null = null
): DiscoveryStageSnapshotRow[] {
  const selectedTickers = new Set(selectedRows.map((r) => r.ticker));
  const snapshotRows: DiscoveryStageSnapshotRow[] = [];

  rows.forEach((row, i) => {
    const extra = extras.get(row.ticker);
    const rank = i + 1;
    const basePayload = {
      schema_version: 1,
      composite_score: row.composite_score,
      raw_composite_score: extra?.raw_composite_score ?? null,
      source_count: row.source_count,
      sources: row.sources,
      lane_scores: row.lane_scores,
      streak_days: extra?.streak_days ?? null,
      streak_multiplier: extra?.streak_multiplier ?? null,
      unusualness: extra?.unusualness ?? null,
      confluence_admitted: selectedTickers.has(row.ticker),
      // Phase 2A part 2: one market-regime read shared by every candidate this edition build
      // (a fact about the WHOLE market that session, not a per-ticker one) -- see market-regime.ts.
      market_regime: marketRegime,
    };
    snapshotRows.push({
      edition_for: editionFor,
      ticker: row.ticker,
      stage: "discovery",
      rank,
      score: row.composite_score,
      gov_penalty: null,
      rejection_reason: null,
      selected_for_publish: null,
      snapshot_json: basePayload,
    });
    if (!selectedTickers.has(row.ticker)) {
      snapshotRows.push({
        edition_for: editionFor,
        ticker: row.ticker,
        stage: "rejected",
        rank,
        score: row.composite_score,
        gov_penalty: null,
        rejection_reason: "confluence_gate",
        selected_for_publish: false,
        snapshot_json: basePayload,
      });
    }
  });

  return snapshotRows;
}

/**
 * Fire-and-forget capture of every STAGE-2 candidate into nighthawk_candidate_snapshot (Night
 * Hawk Legacy Signal Intelligence, Phase 1). Thin wrapper over the pure
 * buildDiscoveryStageSnapshotRows above — this is the only part that touches the DB. Never
 * awaited by the caller and never throws — a write failure is logged and swallowed, same
 * contract as recordNighthawkStageRejectedAuditTrail (play-outcomes.ts), so this capture can
 * never affect which tickers get selected or delay/break the edition build.
 */
export function recordDiscoveryStageSnapshots(
  editionFor: string,
  rows: MultiSourceCandidateRow[],
  selectedRows: MultiSourceCandidateRow[],
  extras: DiscoveryStageExtras,
  marketRegime: MarketRegimeTag | null
): void {
  const snapshotRows = buildDiscoveryStageSnapshotRows(editionFor, rows, selectedRows, extras, marketRegime);
  if (!snapshotRows.length) return;
  void insertNighthawkCandidateSnapshots(snapshotRows).catch((err) => {
    console.warn(`[nighthawk/candidates] failed to write discovery-stage candidate snapshots:`, err);
    alertCandidateSnapshotWriteFailure("discovery", editionFor, err);
  });
}

/**
 * Multi-source candidate discovery — replaces the flow-only extractCandidateTickers
 * for the edition pipeline. Runs 6 independent scoring lanes over MarketWideContext,
 * applies corroboration bonuses for tickers seen in multiple lanes, enriches with DB
 * streak/unusualness data when available, and returns top-N tickers by composite score.
 *
 * `editionFor` (Night Hawk Legacy Signal Intelligence, Phase 1) is used ONLY to tag the
 * fire-and-forget nighthawk_candidate_snapshot capture below — it changes nothing about which
 * tickers are selected or how they're scored/ranked. See recordDiscoveryStageSnapshots' own doc
 * comment for exactly what's captured and why.
 */
export async function extractMultiSourceCandidates(
  ctx: MarketWideContext,
  maxTickers: number,
  editionFor: string
): Promise<string[]> {
  const lanes: [string, Map<string, number>][] = [
    ["flow", laneFlow(ctx)],
    ["oi_change", laneOiChange(ctx)],
    ["unusual_trades", laneUnusualTrades(ctx)],
    ["catalyst", laneCatalyst(ctx)],
    ["predictions", lanePredictions(ctx.predictions_consensus)],
    ["movers", laneMovers(ctx)],
    ["breakout", laneBreakout(ctx)],
  ];

  const composite = new Map<string, { score: number; sources: string[]; laneScores: Record<string, number> }>();
  const FOCUS_SEED_SCORE = 1;
  for (const [name, scores] of lanes) {
    for (const [ticker, pts] of scores) {
      const cur = composite.get(ticker) ?? { score: 0, sources: [], laneScores: {} };
      cur.score += pts;
      cur.sources.push(name);
      cur.laneScores[name] = pts;
      composite.set(ticker, cur);
    }
  }

  // Corroboration ("stacked hits") bonus: a ticker multiple independent lanes agree on is a more
  // reliable signal than any single lane's raw score, so it's boosted before ranking. Added a 4th
  // tier (2026-08-05): a name every lane types considers notable (4+ distinct sources, or every
  // lane in play) is a materially different, rarer signal than "merely 2 lanes agree" and now gets
  // its own boost tier rather than capping at the same 1.3x a bare 3-source name gets.
  for (const [, entry] of composite) {
    if (entry.sources.length >= 4) entry.score *= 1.45;
    else if (entry.sources.length >= 3) entry.score *= 1.3;
    else if (entry.sources.length >= 2) entry.score *= 1.15;
  }

  // Focus universe: keep only the owner's names (Mag 7 + SPY/QQQ/SPX); SPXW folds into SPX.
  const focus = nighthawkFocusTickers();
  if (focus) {
    for (const [ticker, entry] of Array.from(composite)) {
      const sym = focusSymbol(ticker);
      if (!focus.has(sym)) {
        composite.delete(ticker);
        continue;
      }
      if (sym !== ticker) {
        composite.delete(ticker);
        const cur = composite.get(sym);
        if (!cur) composite.set(sym, entry);
        else {
          cur.score += entry.score;
          for (const src of entry.sources) if (!cur.sources.includes(src)) cur.sources.push(src);
          for (const [k, v] of Object.entries(entry.laneScores)) cur.laneScores[k] = (cur.laneScores[k] ?? 0) + v;
        }
      }
    }
    // Always consider every focus name: the lanes rank the whole market and on a given night may
    // surface none of these mega-caps/index products (2026-12-29: 0 of 11 → recap-only, no plays).
    // Seed the missing ones with a nominal score so dossiers, Claude and the gates pick the best.
    const seedSkip = focus.has("GOOGL") ? new Set(["GOOG"]) : new Set<string>();
    for (const sym of focus) {
      if (seedSkip.has(sym) || composite.has(sym)) continue;
      composite.set(sym, { score: FOCUS_SEED_SCORE, sources: ["focus"], laneScores: { focus: FOCUS_SEED_SCORE } });
    }
    console.info(`[nighthawk/candidates] focus universe (${focus.size}): ${composite.size} in play — ${Array.from(composite.keys()).join(", ") || "none"}`);
  }

  const tickers = Array.from(composite.keys());
  if (!tickers.length) return [];

  // DB enrichment: streak multiplier + unusualness ratio (same as legacy path).
  let avgPremiums: Record<string, number> = {};
  let streaks: Record<string, { streak_days: number }> = {};
  if (dbConfigured()) {
    [avgPremiums, streaks] = await Promise.all([
      fetchTickersAvgDailyPremium(tickers, CANDIDATE_UNUSUALNESS_LOOKBACK_DAYS),
      fetchTickersFlowStreaks(tickers),
    ]);
  }

  // Real raw dollar flow premium per ticker — NOT the normalized 0-LANE_MAX_FLOW value the
  // "flow" lane above carries. Fetched once here purely for the discovery-stage capture below;
  // the existing (buggy) unusualness computation a few lines down is left byte-for-byte
  // unchanged and does NOT read from this map.
  const flowRawPremiums = laneFlowRawPremiums(ctx);

  const rows: MultiSourceCandidateRow[] = [];
  const captureExtras = new Map<
    string,
    { raw_composite_score: number; streak_days: number; streak_multiplier: number; unusualness: Record<string, unknown> | null }
  >();
  for (const [ticker, entry] of composite) {
    let score = entry.score;
    const rawCompositeScore = entry.score;

    // Streak bonus (flow lane already captured the premium; this adds temporal conviction).
    const streakDays = streaks[ticker]?.streak_days ?? 0;
    const streakMult = streakMultiplier(streakDays);
    score *= streakMult;

    // Unusualness ratio from flow lane raw premium vs 30-day avg.
    let unusualnessCapture: Record<string, unknown> | null = null;
    const flowLane = lanes.find(([n]) => n === "flow");
    if (flowLane) {
      const flowRaw = flowLane[1].get(ticker);
      if (flowRaw && flowRaw > 0) {
        const baseline = Math.max(avgPremiums[ticker] ?? 0, CANDIDATE_MIN_BASELINE_PREMIUM);
        const productionRatio = flowRaw / baseline;
        const productionMultiplier = unusualnessMultiplier(productionRatio);
        score *= productionMultiplier;
        // Captured for Phase 3's shadow_bugfix variant (signal-intelligence-corrections.ts) --
        // raw_flow_premium_dollars is the REAL dollar figure (flowRawPremiums), never the
        // normalized lane-point value (flowRaw) production's own buggy ratio actually divides.
        unusualnessCapture = {
          normalized_flow_lane_points: flowRaw,
          raw_flow_premium_dollars: flowRawPremiums.get(ticker) ?? null,
          baseline_avg_daily_premium_dollars: avgPremiums[ticker] ?? null,
          baseline_floored_dollars: baseline,
          production_ratio_lane_points_over_dollars: productionRatio,
          production_multiplier_applied: productionMultiplier,
        };
      }
    }

    rows.push({
      ticker,
      composite_score: score,
      source_count: entry.sources.length,
      sources: entry.sources,
      lane_scores: entry.laneScores,
    });
    captureExtras.set(ticker, {
      raw_composite_score: rawCompositeScore,
      streak_days: streakDays,
      streak_multiplier: streakMult,
      unusualness: unusualnessCapture,
    });
  }

  rows.sort((a, b) => b.composite_score - a.composite_score);

  const selectedRows = applyConfluenceGate(rows, maxTickers);
  const selected = selectedRows.map((r) => r.ticker);
  // Phase 2A part 2: classify once per edition build from data ctx already fetched -- zero new I/O.
  const marketRegime = classifyMarketRegime({
    spx_bars: ctx.spx_bars,
    vix_bars: ctx.vix_bars,
    spx_gap: ctx.spx_gap,
    macro_events: ctx.macro_events,
  });
  recordDiscoveryStageSnapshots(editionFor, rows, selectedRows, captureExtras, marketRegime);

  // Breakout-confluence structure-exemption SHADOW LOG (observational only, never feeds back into
  // `selected`/`selectedRows`): compares the LIVE applyConfluenceGate output against a corrected
  // gate that admits a structure-only (breakout-lane) name unconditionally, mirroring Swing's own
  // discovery.ts guarantee. Same `rows`/`maxTickers` applyConfluenceGate was just called with above
  // — fire-and-forget, matching every other snapshot-write call site in this file exactly.
  const breakoutConfluenceShadow = compareCandidatePool(rows, maxTickers);
  void insertNighthawkCandidateSnapshots([
    buildBreakoutConfluenceShadowSnapshotRow(editionFor, breakoutConfluenceShadow),
  ]).catch((err) => {
    console.warn("[nighthawk/candidates] failed to write breakout-confluence-shadow candidate snapshot:", err);
    alertCandidateSnapshotWriteFailure("breakout_confluence_shadow", editionFor, err);
  });

  const multiSourceCount = rows.filter((r) => r.source_count >= 2).length;
  const singleLaneSelected = selectedRows.filter((r) => r.source_count < CONFLUENCE_MIN_SOURCES).length;
  console.info(
    `[nighthawk/candidates] multi-source: ${composite.size} unique tickers from ${lanes.length} lanes, ` +
    `${multiSourceCount} corroborated, selected top ${selected.length} ` +
    `(${singleLaneSelected} single-lane, all within the protected top ${CONFLUENCE_PROTECTED_TOP})`
  );

  // Per-lane composition of the SELECTED pool (2026-08-05, instrumentation only — no behavior
  // change). Answers "is the pool really ~40% flow?" from real nightly data instead of reading
  // LANE_MAX_FLOW's ceiling as a proxy for actual pool composition — a ceiling on a lane's max
  // normalized score is not the same as that lane's share of the tickers that actually made the
  // cut. Logged, never persisted — read from ECS/CloudWatch logs when diagnosing a thin-output
  // night.
  const laneNames = lanes.map(([name]) => name);
  console.info(
    `[nighthawk/candidates] lane composition of selected pool: ` +
    formatLaneComposition(laneComposition(selectedRows, laneNames))
  );

  return selected;
}
