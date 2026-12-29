// Focus universe: every focus name is considered even when no discovery lane surfaces it.
process.env.DATABASE_URL = "";
process.env.DATABASE_PUBLIC_URL = "";
delete process.env.NIGHTHAWK_FOCUS_TICKERS;

import assert from "node:assert/strict";
import test from "node:test";
import { extractMultiSourceCandidates } from "./candidates";
import type { MarketWideContext } from "./market-wide";

function emptyCtx(): MarketWideContext {
  return {
    today: "2026-12-29", tomorrow: "2026-12-30", tide: null, stock_flows: [], hot_chains: [], index_flows: {},
    spx_bars: [], spx_intraday_5m: [], spx_gap: null, vix_bars: [], market_news: [], macro_events: [],
    tomorrow_earnings: [], sector_tides: [], etf_tides: {}, sector_performance: [], top_net_impact: [], vix_term: [],
    vix_iv_rank: null, market_breadth: null, predictions_consensus: [], mag7_greek_flow: null, macro_indicators: [],
    after_hours_catalysts: [], total_options_volume: null, market_oi_change: [], platform_intel: null,
    unusual_trades: [], market_movers: [],
  } as unknown as MarketWideContext;
}

test("focus: empty lanes still yield all 10 focus names (GOOG folded into GOOGL)", async () => {
  const out = await extractMultiSourceCandidates(emptyCtx(), 30, "2026-12-29");
  for (const t of ["AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "SPY", "QQQ", "SPX"]) assert.ok(out.includes(t), t);
  assert.ok(!out.includes("GOOG"));
  assert.equal(out.length, 10);
});

test("focus: off-list lane hits are dropped, on-list hits rank first", async () => {
  const ctx = emptyCtx();
  (ctx as { stock_flows: unknown[] }).stock_flows = [
    { ticker: "AMD", total_premium: 9_000_000, underlying_price: 120 },
    { ticker: "NVDA", total_premium: 5_000_000, underlying_price: 150, has_sweep: true },
  ];
  const out = await extractMultiSourceCandidates(ctx, 30, "2026-12-29");
  assert.ok(!out.includes("AMD"));
  assert.equal(out[0], "NVDA");
});
