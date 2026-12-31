import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { OptionSnapshot } from "./options-snapshot";

const at = (p: string) => new URL(p, import.meta.url).href;
const now = Date.now();
const iso = (ageSec: number) => new Date(now - ageSec * 1000).toISOString();

// What Massive sends on a delayed plan: no bid or ask, and stamped as if it were new.
const delayed = (ticker: string): OptionSnapshot =>
  ({ ticker, mark: 6.6, bid: null, ask: null, last: 6.6, dayClose: 6.6, underlyingPrice: 725, openInterest: 10, sharesPerContract: 100, strike: 730, optionType: "put", expiry: "2026-12-31", observedAtMs: now }) as OptionSnapshot;

const asked: string[] = [];
let quotes: Record<string, unknown>[] = [];
let state: Record<string, unknown> | null = null;
let wait = 0;
mock.module(at("./options-snapshot.ts"), {
  namedExports: { fetchOptionsUnifiedSnapshot: async (occs: string[]) => new Map(occs.map((o) => [o, delayed(o)])) },
});
let open = true;
mock.module(at("../et-market-hours.ts"), { namedExports: { isEtCashRth: () => open } });
mock.module(at("../server-cache.ts"), { namedExports: { withServerCache: (_k: string, _t: number, f: () => unknown) => f() } });
mock.module(at("./unusual-whales.ts"), {
  namedExports: {
    sym: (t: string) => t.replace(/^I:/, ""),
    fetchUwOhlc: async () => [],
    fetchUwOptionQuotes: async (t: string, s: string[]) => {
      asked.push(`${t}:${s.join("|")}`);
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return quotes;
    },
    fetchUwStockState: async () => ({ data: state }),
  },
});
const load = import("./live-prices");

const PUT = "O:SPY261231P00730000";
const quote = (o: Record<string, unknown> = {}) => ({ option_symbol: "SPY261231P00730000", nbbo_bid: "7.00", nbbo_ask: "7.10", last_price: "7.05", open_interest: 9646, volume: 500, delta: -0.9, quote_time: iso(2), ...o });

test("a live quote replaces the delayed one, dated by the older of its two clocks", async () => {
  const { fetchLiveOptionsSnapshot } = await load;
  quotes = [quote()];
  state = { close: "722.91", tape_time: iso(5) };
  const s = (await fetchLiveOptionsSnapshot([PUT])).get(PUT)!;
  assert.deepEqual([s.bid, s.ask, s.mark, s.underlyingPrice, s.openInterest], [7, 7.1, 7.05, 722.91, 9646]);
  assert.equal(s.observedAtMs, now - 5000);
  assert.deepEqual(asked, ["SPY:SPY261231P00730000"]);
});

test("a stock price that isn't live is left out, never passed off as current", async () => {
  const { fetchLiveOptionsSnapshot } = await load;
  quotes = [quote()];
  state = { close: "725", tape_time: iso(900) };
  const s = (await fetchLiveOptionsSnapshot([PUT])).get(PUT)!;
  assert.equal(s.underlyingPrice, null);
  assert.equal(s.bid, 7);
});

test("an old, one-sided, crossed or missing quote changes nothing", async () => {
  const { fetchLiveOptionsSnapshot } = await load;
  state = { close: "722.91", tape_time: iso(5) };
  for (const q of [[quote({ quote_time: iso(600) })], [quote({ nbbo_bid: null })], [quote({ nbbo_bid: "8" })], []]) {
    quotes = q;
    assert.equal((await fetchLiveOptionsSnapshot([PUT])).get(PUT)!.bid, null);
  }
});

test("while the market is open, a follower gets a live quote or nothing", async () => {
  const { fetchLiveOptionsSnapshot } = await load;
  quotes = [];
  assert.equal((await fetchLiveOptionsSnapshot([PUT], { liveOnly: true })).size, 0);
  open = false;
  assert.equal((await fetchLiveOptionsSnapshot([PUT], { liveOnly: true })).size, 1);
  open = true;
});

test("slow live prices never cost the caller its snapshot", async () => {
  const { fetchLiveOptionsSnapshot } = await load;
  quotes = [quote()];
  wait = 5_000;
  const t = Date.now();
  assert.equal((await fetchLiveOptionsSnapshot([PUT])).get(PUT)!.mark, 6.6);
  assert.ok(Date.now() - t < 3_000);
  wait = 0;
});

test("minute bars are today's only, oldest first, and gone once they stop being live", async () => {
  const { barsFrom } = await load;
  const noon = Date.parse("2026-12-30T17:00:00Z");
  const bar = (ageSec: number, close: string) => ({ start_time: new Date(noon - ageSec * 1000).toISOString(), high: "2", low: "1", close, volume: 5 });
  assert.deepEqual(barsFrom([bar(30, "1.9"), bar(90, "1.5"), bar(86_400, "9")], noon).map((b) => b.c), [1.5, 1.9]);
  assert.deepEqual(barsFrom([bar(900, "1.9")], noon), []);
});

test("Night Hawk 0DTE reads its contracts through here, never the delayed snapshot directly", () => {
  for (const f of ["scan.ts", "live-marks.ts", "thesis/contract-attach.ts"]) {
    const src = readFileSync(new URL(`../zerodte/${f}`, import.meta.url), "utf8");
    assert.match(src, /fetchLiveOptionsSnapshot\(/, f);
    assert.doesNotMatch(src, /fetchOptionsUnifiedSnapshot\(/, f);
  }
  assert.match(readFileSync(new URL("../zerodte/scan.ts", import.meta.url), "utf8"), /await fetchLiveMinuteBars\(ticker\)/);
});
