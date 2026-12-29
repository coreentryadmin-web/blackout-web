import { fetchSectorPerformance, fetchIndexDailyBars, fetchIndex5MinBars, fetchIndexSnapshots, fetchVixIvRankPercentile, computeVixTermStructure, fetchDailyMarketSummary, fetchPriorDayCloses, computeMarketBreadthFromSummary, fetchBenzingaAfterHoursMovers, type BenzingaCatalyst, type MarketBreadthMetrics } from "@/lib/providers/polygon";
import { getStockLiveCandle } from "@/lib/ws/stock-candle-store";
import { fetchPolygonMarketNews } from "@/lib/providers/polygon-largo";
import { macroEventsOnDateLive } from "@/lib/providers/macro-events";
import { polygonConfigured, uwConfigured } from "@/lib/providers/config";
import {
  fetchMarketFlowAlertRows,
  fetchUwEarningsAfterhours,
  fetchUwEarningsPremarket,
  fetchUwEtfTide,
  fetchUwGroupGreekFlow,
  fetchUwMacroIndicators,
  fetchUwMarketOiChange,
  fetchUwMarketTide,
  fetchUwMarketTopNetImpact,
  fetchUwMarketTotalOptionsVolume,
  fetchUwPredictionsConsensus,
  fetchUwSectorTide,
  fetchUwTickerFlowAlertsResult,
  fetchUwUnusualTrades,
  type PredictionConsensusSignal,
} from "@/lib/providers/unusual-whales";
import { fetchMarketMovers } from "@/lib/providers/polygon";
import { screenBreakoutMovers } from "./candidates";
import { summarizeGroupGreekFlow, type GroupGreekFlowSummary } from "@/lib/group-greek-flow-summary";
import type { UwMacroIndicatorSnapshot } from "@/lib/providers/unusual-whales";
import {
  INDEX_SET,
  INDEX_TICKERS,
  MIN_HOT_CHAIN_PREMIUM,
  MIN_STOCK_FLOW_PREMIUM,
  MARKET_FLOW_ALERT_LIMIT,
  SECTOR_WATCH,
  nighthawkFocusTickers,
  focusSymbol,
} from "./constants";
import { computeSpxGapContext, type SpxGapContext } from "./spx-gap";
import { nextTradingDayEt, todayEt } from "./session";
import { priorEtYmd } from "@/lib/providers/spx-session";
import { runUwPool, runUwSequential } from "@/lib/providers/uw-rate-limiter";
import { fetchPlatformIntelSnapshot, type PlatformIntelSnapshot } from "./platform-intel-snapshot";

/** Walk calendar days back from an ET YYYY-MM-DD (for historical bar windows). */
function priorFromEt(asOfEt: string, daysBack: number): string {
  const d = new Date(`${asOfEt}T16:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) return priorEtYmd(daysBack);
  d.setUTCDate(d.getUTCDate() - daysBack);
  return d.toISOString().slice(0, 10);
}

export type MarketWideContext = {
  today: string;
  tomorrow: string;
  tide: Record<string, unknown> | null;
  stock_flows: Record<string, unknown>[];
  // `flow_fetch_failed` and its five siblings below (`oi_change_fetch_failed`,
  // `unusual_trades_fetch_failed`, `catalyst_fetch_failed`, `predictions_fetch_failed`,
  // `movers_fetch_failed`, `breakout_fetch_failed`) each mark whether that ONE discovery lane's
  // own upstream fetch threw (vs legitimately returning zero/few rows) -- these are the seven
  // lanes `extractMultiSourceCandidates` (candidates.ts) reads from this context to build the
  // Night Hawk Legacy candidate pool. Audit finding (2026-11-09): previously only
  // `flow_fetch_failed` existed, so a genuine provider outage on any of the other six lanes
  // (fetch throws -> swallowed by `.catch(() => [] | null)`) was indistinguishable from that same
  // lane legitimately returning zero rows on a quiet night -- both produced the same empty
  // array/null, and `alertRecapOnlyIfAnomalous` (edition-builder.ts) never paged ops for either.
  /** True when the flow-alerts fetch itself failed (vs legitimately returning few rows). */
  flow_fetch_failed?: boolean;
  hot_chains: Record<string, unknown>[];
  index_flows: Record<string, unknown>;
  /** True when at least one of the 10 `INDEX_TICKERS`' own per-ticker UW flow-alerts pull
   *  genuinely failed (vs legitimately returning zero alerts) — see `fetchIndexFlowsPooled`'s own
   *  doc for the absence-vs-failure conflation this closes and its live-measured downstream cost
   *  (a silently emptied `index_dossiers` on the published edition). Audit finding (2026-11-09). */
  index_flows_fetch_failed?: boolean;
  spx_bars: Array<{ o: number; h: number; l: number; c: number; t?: number }>;
  spx_intraday_5m: Array<{ o: number; h: number; l: number; c: number; t?: number }>;
  spx_gap: SpxGapContext | null;
  vix_bars: Array<{ o: number; h: number; l: number; c: number; t?: number }>;
  market_news: Record<string, unknown>[];
  macro_events: Record<string, unknown>[];
  tomorrow_earnings: Record<string, unknown>[];
  sector_tides: Array<{ sector: string; tide: Record<string, unknown> | null }>;
  etf_tides: Record<string, Record<string, unknown> | null>;
  sector_performance: Array<{ name: string; change_pct: number | null }>;
  top_net_impact: Record<string, unknown>[];
  vix_term: Record<string, unknown>[];
  vix_iv_rank: number | null;
  market_breadth: MarketBreadthMetrics | null;
  predictions_consensus: PredictionConsensusSignal[];
  /** True when the UW predictions-consensus fetch itself failed (vs legitimately returning null). */
  predictions_fetch_failed?: boolean;
  mag7_greek_flow: GroupGreekFlowSummary | null;
  macro_indicators: UwMacroIndicatorSnapshot[];
  /** Market-wide after-hours / movers headlines (free Benzinga channels) — the night's AH context. */
  after_hours_catalysts: BenzingaCatalyst[];
  /** True when the Benzinga/Polygon after-hours-catalysts fetch itself failed (vs legitimately
   *  returning zero rows). Feeds the discovery `catalyst` lane. */
  catalyst_fetch_failed?: boolean;
  /** UW market-wide total options volume (all strikes/expiries across the tape). */
  total_options_volume: unknown | null;
  /** UW market-wide open-interest change — stocks with the biggest OI shifts today. */
  market_oi_change: Record<string, unknown>[];
  /** True when the UW OI-change fetch itself failed (vs legitimately returning zero rows). */
  oi_change_fetch_failed?: boolean;
  /** Cross-service platform intel (market_regime, anomalies, brief) — same source as /api/platform/intel. */
  platform_intel: PlatformIntelSnapshot | null;
  /** UW market-wide unusual trades — flagged by UW's internal algo as abnormal activity. */
  unusual_trades: Record<string, unknown>[];
  /** True when the UW unusual-trades fetch itself failed (vs legitimately returning zero rows). */
  unusual_trades_fetch_failed?: boolean;
  /** Polygon gainers/losers — today's biggest % movers (momentum candidates). */
  market_movers: Array<{ ticker: string; change_pct: number | null; price: number; volume?: number }>;
  /** True when the Polygon gainers/losers (movers) fetch itself failed (vs legitimately returning
   *  zero rows). */
  movers_fetch_failed?: boolean;
  /** Whole-market breakout screen (P2b) — closed-strong, high-volume movers from the grouped-daily
   *  summary already fetched for breadth (no extra API call). Feeds the discovery `breakout` lane. */
  breakout_movers: import("./candidates").BreakoutMover[];
  /** True when the Polygon daily-market-summary fetch — the breakout lane's sole upstream, also
   *  used for market_breadth — itself failed (vs legitimately returning zero/empty results). */
  breakout_fetch_failed?: boolean;
};

function flowRowToDict(row: { raw: Record<string, unknown>; flow: { ticker: string; premium: number } }) {
  return {
    ...row.raw,
    ticker: row.flow.ticker,
    total_premium: row.flow.premium,
  };
}

function aggregateHotChains(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byTicker = new Map<string, { ticker: string; total_premium: number; volume: number }>();
  for (const r of rows) {
    const ticker = String(r.ticker ?? "").toUpperCase();
    if (!ticker || (INDEX_SET.has(ticker) && !nighthawkFocusTickers()?.has(focusSymbol(ticker)))) continue;
    const prem = Number(r.total_premium ?? r.premium ?? 0);
    const vol = Number(r.volume ?? r.total_volume ?? 0);
    const cur = byTicker.get(ticker) ?? { ticker, total_premium: 0, volume: 0 };
    cur.total_premium += prem;
    cur.volume += vol;
    byTicker.set(ticker, cur);
  }
  return Array.from(byTicker.values()).sort((a, b) => b.total_premium - a.total_premium);
}

function mapBars(
  results: Array<{ o?: number; h?: number; l?: number; c?: number; t?: number }> | undefined
) {
  return (results ?? []).map((b) => ({
    o: Number(b.o ?? 0),
    h: Number(b.h ?? 0),
    l: Number(b.l ?? 0),
    c: Number(b.c ?? 0),
    t: b.t,
  }));
}

/** VIX term from Polygon index snapshots — UW fallback only if Polygon unavailable. */
async function fetchVixTermPreferPolygon(): Promise<Record<string, unknown>[]> {
  if (polygonConfigured()) {
    const snaps = await fetchIndexSnapshots(["I:VIX", "I:VIX9D", "I:VIX3M"]).catch(() => ({} as Awaited<ReturnType<typeof fetchIndexSnapshots>>));
    const _vix = getStockLiveCandle("VIX");
    const spot = (_vix.current?.close ?? 0) > 0 ? _vix.current!.close : snaps["I:VIX"]?.price ?? null;
    const _vix9d = getStockLiveCandle("VIX9D");
    const near = (_vix9d.current?.close ?? 0) > 0 ? _vix9d.current!.close : snaps["I:VIX9D"]?.price ?? null;
    const _vix3m = getStockLiveCandle("VIX3M");
    const far = (_vix3m.current?.close ?? 0) > 0 ? _vix3m.current!.close : snaps["I:VIX3M"]?.price ?? null;
    const term = computeVixTermStructure(spot, near, far);
    if (term.structure !== "unknown") {
      return [
        {
          source: "polygon",
          structure: term.structure,
          detail: term.detail,
          vix9d: term.vix9d,
          vix3m: term.vix3m,
        },
      ];
    }
  }
  return [];
}

async function fetchMarketNewsPreferPolygon(): Promise<Record<string, unknown>[]> {
  // Benzinga (via Polygon) is paid — no UW fallback needed; UW quota reserved for flow/tide/dark pool.
  const poly = await fetchPolygonMarketNews(16).catch(() => []);
  return poly.map((n) => ({
    title: n.title,
    source: "polygon",
    published_at: n.published,
  }));
}

async function fetchEarningsOnDate(dateYmd: string): Promise<Record<string, unknown>[]> {
  if (!uwConfigured()) return [];
  const [pre, aft] = await runUwSequential([
    () => fetchUwEarningsPremarket(50).catch(() => []),
    () => fetchUwEarningsAfterhours(50).catch(() => []),
  ]);
  return [...pre, ...aft].filter((row) => {
    const d = String(row.report_date ?? row.date ?? row.earnings_date ?? row.announce_date ?? "").slice(0, 10);
    return d === dateYmd;
  });
}

async function fetchSectorTidesSequential(): Promise<Array<{ sector: string; tide: Record<string, unknown> | null }>> {
  if (!uwConfigured()) {
    return SECTOR_WATCH.map((s) => ({ sector: s.label, tide: null }));
  }
  return runUwSequential(
    SECTOR_WATCH.map((s) => async () => ({
      sector: s.label,
      tide: (await fetchUwSectorTide(s.key).catch(() => null)) as Record<string, unknown> | null,
    }))
  );
}

async function fetchEtfTidesSequential(): Promise<Record<string, Record<string, unknown> | null>> {
  const tickers = ["SPY", "QQQ", "IWM", "XLF", "XLE"] as const;
  if (!uwConfigured()) {
    return Object.fromEntries(tickers.map((t) => [t, null]));
  }
  const rows = await runUwSequential(
    tickers.map((t) => () => fetchUwEtfTide(t).catch(() => null))
  );
  return {
    SPY: rows[0] as Record<string, unknown> | null,
    QQQ: rows[1] as Record<string, unknown> | null,
    IWM: rows[2] as Record<string, unknown> | null,
    XLF: rows[3] as Record<string, unknown> | null,
    XLE: rows[4] as Record<string, unknown> | null,
  };
}

/**
 * Audit finding (2026-11-09): the per-ticker UW flow-alerts pull for all 10 `INDEX_TICKERS` used
 * to end in `fetchUwTickerFlowAlerts(t, 30).catch(() => [])` — but `fetchUwTickerFlowAlerts` never
 * throws (it inherits `uwGetSafe`'s "never throw" contract, see that function's own doc), so that
 * `.catch()` could structurally never fire. A genuine UW outage on this lane and a genuinely flat
 * tape across every tracked index ETF therefore collapsed to the identical shape
 * (`{alerts:0, call_premium:0, put_premium:0, total_premium:0}` for all 10), exactly the kind of
 * absence-vs-failure conflation `docs/audit/LARGO-PRODUCT-CONTRACT.md`'s absence principle exists
 * to prevent — and the concrete downstream cost is real: `fetchIndexDossiers` (index-dossier.ts)
 * drops any ETF whose `total_premium` reads under its `minPremium` floor, so a shared-upstream
 * outage here silently empties `index_dossiers` in the published Night Hawk Legacy edition, exactly
 * as if the tape were genuinely quiet. Live-confirmed 2026-11-09: a real edition pull returned all
 * 10 tracked ETFs simultaneously at `alerts:0, total_premium:0` and `index_dossiers: []` (a healthy
 * edition normally carries ~6).
 *
 * Fixed by switching to `fetchUwTickerFlowAlertsResult`, which surfaces `uwGetSafe`'s real
 * success/failure distinction (`data == null`) instead of discarding it at `extractRows`. `failed`
 * here is true when ANY of the 10 per-ticker pulls genuinely failed — consistent with the other 7
 * discovery-lane fetch-failure flags on `MarketWideContext` (each one flag per lane, not per
 * sub-call), and matching the live symptom above, where an upstream outage hit every tracked ETF
 * at once (they all share one upstream, UW's per-ticker flow-alerts endpoint).
 */
export async function fetchIndexFlowsPooled(): Promise<{ flows: Record<string, unknown>; failed: boolean }> {
  if (!uwConfigured()) return { flows: {}, failed: false };
  let anyFailed = false;
  const indexResults = await runUwPool(
    INDEX_TICKERS.map((t) => async () => {
      const { alerts, failed } = await fetchUwTickerFlowAlertsResult(t, 30);
      if (failed) anyFailed = true;
      const callPrem = alerts
        .filter((a) => a.option_type === "CALL")
        .reduce((s, a) => s + a.premium, 0);
      const putPrem = alerts
        .filter((a) => a.option_type === "PUT")
        .reduce((s, a) => s + a.premium, 0);
      return {
        ticker: t,
        call_premium: callPrem,
        put_premium: putPrem,
        total_premium: callPrem + putPrem,
        alerts: alerts.length,
      };
    }),
    3
  );
  const indexFlows: Record<string, unknown> = {};
  for (const row of indexResults) indexFlows[row.ticker] = row;
  return { flows: indexFlows, failed: anyFailed };
}

export async function fetchMarketWideContext(opts?: {
  /** Session date in America/New_York (YYYY-MM-DD). Defaults to todayEt(). */
  asOfEt?: string;
}): Promise<MarketWideContext> {
  // Each flag below is set ONLY when that lane's own upstream fetch threw (never on a
  // legitimate empty/thin result) — lets the edition builder distinguish "quiet tape, zero
  // candidates across every lane" (benign) from "a provider outage on one or more of the 7
  // discovery lanes, zero candidates" (anomalous, must alert). Audit finding (2026-11-09):
  // originally only `flowFetchFailed` existed (flow was treated as "the SOLE candidate source"),
  // so an outage on any of the other six lanes was indistinguishable from that lane legitimately
  // returning nothing and never alerted ops.
  let flowFetchFailed = false;
  let oiChangeFetchFailed = false;
  let unusualTradesFetchFailed = false;
  let catalystFetchFailed = false;
  let predictionsFetchFailed = false;
  let moversFetchFailed = false;
  let dailyMarketFetchFailed = false; // breakout lane's sole upstream (also feeds market_breadth)
  const today = opts?.asOfEt ?? todayEt();
  const tomorrow = nextTradingDayEt(today);
  const from = priorFromEt(today, 45);
  const historical = Boolean(opts?.asOfEt && opts.asOfEt !== todayEt());
  // Historical replay: pin flow to the session day so we don't silently reuse today's Redis cache.
  const flowWindow = historical
    ? {
        newer_than: `${today}T13:00:00.000Z`,
        older_than: `${today}T22:30:00.000Z`,
      }
    : {};

  const [
    tide,
    flowRows,
    spxRaw,
    spxIntradayRaw,
    vixRaw,
    sectorPerf,
    sectorTides,
    etfTides,
    marketNews,
    vixTerm,
    vixIvRank,
    topNetImpact,
    dailyMarket,
    predictionsRaw,
    mag7Rows,
    macroIndicators,
    afterHoursCatalysts,
    totalOptionsVolume,
    marketOiChange,
    platformIntel,
    unusualTrades,
    marketMovers,
  ] = await Promise.all([
    uwConfigured() ? fetchUwMarketTide().catch(() => null) : Promise.resolve(null),
    uwConfigured()
      ? fetchMarketFlowAlertRows({
          limit: MARKET_FLOW_ALERT_LIMIT,
          min_premium: MIN_STOCK_FLOW_PREMIUM,
          ...flowWindow,
        }).catch(() => {
          flowFetchFailed = true;
          return [] as Awaited<ReturnType<typeof fetchMarketFlowAlertRows>>;
        })
      : Promise.resolve([]),
    // Cap OMITTED so it derives from `from`→`today`. It was "30" against a 45-day window that
    // holds 33 sessions, so `spxBars` ended 2026-08-18 while the tape was at 2026-08-21 — the
    // three most recent sessions, including the last completed one, silently dropped.
    fetchIndexDailyBars("I:SPX", from, today).catch(() => []),
    polygonConfigured() ? fetchIndex5MinBars("I:SPX", today, today).catch(() => []) : Promise.resolve([]),
    fetchIndexDailyBars("I:VIX", from, today).catch(() => []),
    fetchSectorPerformance().catch(() => []),
    fetchSectorTidesSequential(),
    fetchEtfTidesSequential(),
    fetchMarketNewsPreferPolygon(),
    fetchVixTermPreferPolygon(),
    fetchVixIvRankPercentile().catch(() => null),
    uwConfigured() ? fetchUwMarketTopNetImpact(12).catch(() => []) : Promise.resolve([]),
    fetchDailyMarketSummary(today).catch(() => {
      dailyMarketFetchFailed = true;
      return null;
    }),
    uwConfigured()
      ? fetchUwPredictionsConsensus(15).catch(() => {
          predictionsFetchFailed = true;
          return null;
        })
      : Promise.resolve(null),
    uwConfigured() ? fetchUwGroupGreekFlow("mag7").catch(() => []) : Promise.resolve([]),
    uwConfigured() ? fetchUwMacroIndicators().catch(() => []) : Promise.resolve([]),
    // Free Benzinga after-hours / movers context for the evening recap (the edition is after-hours
    // recon). Cached on a shared key inside the provider, so every concurrent build shares one pull.
    polygonConfigured()
      ? fetchBenzingaAfterHoursMovers(15).catch(() => {
          catalystFetchFailed = true;
          return [];
        })
      : Promise.resolve([]),
    // UW market-wide total options volume (Redis-cached, negligible UW budget cost).
    uwConfigured() ? fetchUwMarketTotalOptionsVolume().catch(() => null) : Promise.resolve(null),
    // UW market-wide OI change — top movers by open-interest shift (Redis-cached).
    uwConfigured()
      ? fetchUwMarketOiChange(20).catch(() => {
          oiChangeFetchFailed = true;
          return [];
        })
      : Promise.resolve([]),
    fetchPlatformIntelSnapshot().catch(() => null),
    // UW unusual trades — market-wide, Redis-cached with short TTL.
    uwConfigured()
      ? fetchUwUnusualTrades(undefined, 100).catch(() => {
          unusualTradesFetchFailed = true;
          return [];
        })
      : Promise.resolve([]),
    // Polygon gainers + losers — momentum movers for candidate discovery.
    polygonConfigured()
      ? fetchMarketMovers(20).catch(() => {
          moversFetchFailed = true;
          return [];
        })
      : Promise.resolve([]),
  ]);

  const stockFlows = flowRows
    .map(flowRowToDict)
    .filter((r) => {
      const ticker = String(r.ticker ?? "").toUpperCase();
      return ticker && (!INDEX_SET.has(ticker) || Boolean(nighthawkFocusTickers()?.has(focusSymbol(ticker))));
    });

  const hotChainRows = flowRows
    .filter((r) => r.flow.premium >= MIN_HOT_CHAIN_PREMIUM)
    .map(flowRowToDict);
  const hotChains = aggregateHotChains(hotChainRows);

  // RECAP-MUST-NOT-THROW (#77 hardening C): every throw-prone tail call here must degrade to an
  // empty default, never throw. If any of these throws BEFORE the function returns, the builder's
  // outer catch fires and we get a failed/no-row edition (the #77 dark-fail relocated one stage
  // earlier). With these guards fetchMarketWideContext can only return a (possibly thin) ctx.
  const indexFlowsResult = await fetchIndexFlowsPooled().catch(
    () => ({ flows: {} as Record<string, unknown>, failed: true })
  );
  const indexFlows = indexFlowsResult.flows;

  const macroEvents = (await macroEventsOnDateLive(tomorrow).catch(() => []))
    .filter((e) => e.impact === "high")
    .map((e) => ({ ...e }) as Record<string, unknown>);

  const tomorrowEarnings = await fetchEarningsOnDate(tomorrow).catch(() => []);

  const priorCloses = dailyMarket?.results?.length
    ? await fetchPriorDayCloses(today).catch(() => ({}))
    : {};
  // computeMarketBreadthFromSummary is synchronous — a .catch() can't guard it, so wrap in try/catch.
  let marketBreadth: MarketBreadthMetrics | null = null;
  if (dailyMarket?.results?.length) {
    try {
      marketBreadth = computeMarketBreadthFromSummary(dailyMarket.results, priorCloses);
    } catch {
      marketBreadth = null;
    }
  }

  const spxBars = mapBars(spxRaw as Array<{ o?: number; h?: number; l?: number; c?: number; t?: number }>);
  const spxIntraday5m = mapBars(
    spxIntradayRaw as Array<{ o?: number; h?: number; l?: number; c?: number; t?: number }>
  );
  // computeSpxGapContext is synchronous — guard it the same way so a gap-calc throw can't kill the recap.
  let spxGap: SpxGapContext | null = null;
  try {
    spxGap = computeSpxGapContext(spxBars, spxIntraday5m);
  } catch {
    spxGap = null;
  }

  return {
    today,
    tomorrow,
    tide: tide as Record<string, unknown> | null,
    stock_flows: stockFlows,
    flow_fetch_failed: flowFetchFailed,
    hot_chains: hotChains,
    index_flows: indexFlows,
    index_flows_fetch_failed: indexFlowsResult.failed,
    spx_bars: spxBars,
    spx_intraday_5m: spxIntraday5m,
    spx_gap: spxGap,
    vix_bars: mapBars(vixRaw as Array<{ o?: number; h?: number; l?: number; c?: number; t?: number }>),
    market_news: marketNews,
    macro_events: macroEvents,
    tomorrow_earnings: tomorrowEarnings,
    sector_tides: sectorTides,
    etf_tides: etfTides,
    sector_performance: sectorPerf,
    top_net_impact: topNetImpact,
    vix_term: vixTerm,
    vix_iv_rank: vixIvRank,
    market_breadth: marketBreadth,
    predictions_consensus: predictionsRaw?.top_signals ?? [],
    predictions_fetch_failed: predictionsFetchFailed,
    mag7_greek_flow: summarizeGroupGreekFlow("mag7", mag7Rows as Record<string, unknown>[]),
    macro_indicators: macroIndicators,
    after_hours_catalysts: afterHoursCatalysts,
    catalyst_fetch_failed: catalystFetchFailed,
    total_options_volume: totalOptionsVolume ?? null,
    market_oi_change: (marketOiChange as Record<string, unknown>[]) ?? [],
    oi_change_fetch_failed: oiChangeFetchFailed,
    platform_intel: platformIntel,
    unusual_trades: (unusualTrades as Record<string, unknown>[]) ?? [],
    unusual_trades_fetch_failed: unusualTradesFetchFailed,
    market_movers: marketMovers ?? [],
    movers_fetch_failed: moversFetchFailed,
    // Whole-market breakout screen off the grouped-daily summary already fetched for breadth — no
    // extra API call. Best-effort: no daily data → empty lane, never a throw (RECAP-MUST-NOT-THROW).
    breakout_movers: dailyMarket?.results?.length ? screenBreakoutMovers(dailyMarket.results, 40) : [],
    breakout_fetch_failed: dailyMarketFetchFailed,
  };
}
