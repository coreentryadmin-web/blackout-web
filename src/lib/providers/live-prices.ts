/**
 * Live prices for engines that act on them.
 *
 * Our Massive plan sends stocks and options 15 minutes late, without a bid or ask, and the snapshot
 * reader stamps them with the moment they were fetched. Unusual Whales sends the same things live.
 * Everything here keeps the source's own clock, so a gate that checks age is checking the real age,
 * and anything UW can't answer is left exactly as it was.
 */
import { isEtCashRth } from "@/lib/et-market-hours";
import { withServerCache } from "@/lib/server-cache";
import { fetchOptionsUnifiedSnapshot, type OptionSnapshot } from "./options-snapshot";
import { fetchUwOhlc, fetchUwOptionQuotes, fetchUwStockState, sym } from "./unusual-whales";

type Row = Record<string, unknown>;
type Live = { quotes: Row[]; state: Row | null };
type Bar = { t: number; o?: number; h: number; l: number; c: number; v?: number };

/** Older than this and it isn't a live price. */
export const LIVE_MAX_AGE_MS = 2 * 60_000;
/** One request per ticker per window, for every replica together. UW allows us two a second in all. */
const QUOTE_TTL_MS = 15_000;

export type LiveOptions = {
  /** How long one answer may be reused. */
  ttlMs?: number;
  /** Also read the live stock price. Off for callers that only follow a contract. */
  stock?: boolean;
  /** While the market is open, leave out a contract with no two-sided quote rather than answer with a late one. */
  liveOnly?: boolean;
};
/** The callers give a snapshot 2.5 to 6 s. Late live prices must not cost them the whole read. */
const WAIT_MS = 2_000;
/** UW has no price for Cboe's own indices. */
const INDEX_ROOTS = new Set(["SPX", "SPXW", "NDX", "NDXP", "RUT", "RUTW", "VIX", "VIXW", "XSP"]);

const num = (v: unknown): number | null => {
  const n = v == null || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
const time = (v: unknown): number | null => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};
const isLive = (t: number | null, now: number): t is number => t != null && now - t <= LIVE_MAX_AGE_MS;

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
const etDay = (ms: number) => dayFmt.format(ms);

const bare = (occ: string) => occ.trim().replace(/^O:/, "");
const rootOf = (occ: string) => bare(occ).match(/^([A-Z]+)\d{6}[CP]\d{8}$/)?.[1] ?? null;

function soon<T>(p: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), WAIT_MS);
  });
  return Promise.race([p.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** One contract with UW's live quote laid over the delayed snapshot. Null when that quote isn't live. */
export function withLiveQuote(occ: string, base: OptionSnapshot | undefined, quote: Row, state: Row | null, now: number): OptionSnapshot | null {
  const bid = num(quote.nbbo_bid);
  const ask = num(quote.nbbo_ask);
  const at = time(quote.quote_time);
  if (!isLive(at, now) || bid == null || ask == null || !(ask > 0) || bid < 0 || bid > ask) return null;
  const stockAt = time(state?.tape_time);
  const stock = isLive(stockAt, now) ? num(state?.close) : null;
  const m = bare(occ).match(/^[A-Z]+(\d\d)(\d\d)(\d\d)([CP])(\d{8})$/);
  const greek = (k: string, had: number | null | undefined) => num(quote[k]) ?? had ?? null;
  return {
    ticker: base?.ticker ?? occ,
    mark: Math.round(((bid + ask) / 2) * 10_000) / 10_000,
    bid,
    ask,
    last: num(quote.last_price) ?? base?.last ?? null,
    dayClose: base?.dayClose ?? null,
    delta: greek("delta", base?.delta),
    gamma: greek("gamma", base?.gamma),
    theta: greek("theta", base?.theta),
    vega: greek("vega", base?.vega),
    iv: greek("implied_volatility", base?.iv),
    openInterest: num(quote.open_interest) ?? base?.openInterest ?? null,
    bidSize: null,
    askSize: null,
    dayVolume: num(quote.volume) ?? base?.dayVolume ?? null,
    // Never the delayed one: without a live stock price, the caller's own dated price is better.
    underlyingPrice: stock != null && stock > 0 ? stock : null,
    strike: base?.strike ?? (m ? Number(m[5]) / 1000 : null),
    optionType: base?.optionType ?? (m ? (m[4] === "C" ? "call" : "put") : null),
    expiry: base?.expiry ?? (m ? `20${m[1]}-${m[2]}-${m[3]}` : null),
    sharesPerContract: base?.sharesPerContract ?? null,
    quoteUpdatedMs: at,
    // One clock covers both prices, so it is the older of the two.
    observedAtMs: stock != null && stockAt != null ? Math.min(at, stockAt) : at,
  };
}

async function liveFor(root: string, symbols: string[], ttlMs: number, stock: boolean): Promise<Live> {
  const wanted = [...symbols].sort();
  const load = async () => {
    const [quotes, state] = await Promise.all([
      fetchUwOptionQuotes(root, wanted),
      !stock || INDEX_ROOTS.has(root) ? null : (fetchUwStockState(root) as Promise<{ data?: Row } | null>),
    ]);
    return { quotes, state: state?.data ?? null };
  };
  return withServerCache<Live>(`live-prices:v1:${stock ? "s" : "q"}:${root}:${wanted.join(",")}`, ttlMs, load, {
    staleWhileRevalidate: false,
    shouldCache: (got) => (got as Live).quotes.length > 0,
  });
}

/** `fetchOptionsUnifiedSnapshot`, with live quotes wherever UW has them. */
export async function fetchLiveOptionsSnapshot(
  occs: string[],
  { ttlMs = QUOTE_TTL_MS, stock = true, liveOnly = false }: LiveOptions = {}
): Promise<Map<string, OptionSnapshot>> {
  if (!isEtCashRth()) return fetchOptionsUnifiedSnapshot(occs);
  const roots = new Map<string, string[]>();
  for (const occ of new Set(occs.filter(Boolean))) {
    const root = rootOf(occ);
    if (root) roots.set(root, [...(roots.get(root) ?? []), occ]);
  }
  const [out, ...live] = await Promise.all([
    fetchOptionsUnifiedSnapshot(occs),
    ...[...roots].map(async ([root, list]) => ({ list, got: await soon(liveFor(root, list.map(bare), ttlMs, stock)) })),
  ]);
  const now = Date.now();
  for (const { list, got } of live) {
    if (!got) continue;
    const by = new Map(got.quotes.map((q) => [String(q.option_symbol), q]));
    for (const occ of list) {
      const quote = by.get(bare(occ));
      const snap = quote && withLiveQuote(occ, out.get(occ), quote, got.state, now);
      if (snap) out.set(occ, snap);
    }
  }
  if (liveOnly) for (const [occ, s] of out) if (s.bid == null || s.ask == null) out.delete(occ);
  return out;
}

/** Today's 1-minute bars up to this minute, oldest first. Empty when UW has none that are live. */
export function barsFrom(rows: Row[], now: number): Bar[] {
  // UW answers with the last 500 bars, which early in the day reach back into yesterday.
  const today = etDay(now);
  const bars = rows
    .flatMap((r): Bar[] => {
      const [t, h, l, close] = [time(r.start_time), num(r.high), num(r.low), num(r.close)];
      if (t == null || h == null || l == null || close == null) return [];
      if (etDay(t) !== today) return [];
      return [{ t, o: num(r.open) ?? undefined, h, l, c: close, v: num(r.volume) ?? undefined }];
    })
    .sort((a, b) => a.t - b.t);
  const last = bars.at(-1);
  // A bar is stamped with its start, so the newest one can be a minute older than its last trade.
  return last && now - last.t <= LIVE_MAX_AGE_MS + 60_000 ? bars : [];
}

export async function fetchLiveMinuteBars(ticker: string): Promise<Bar[]> {
  const t = sym(ticker);
  if (INDEX_ROOTS.has(t) || !isEtCashRth()) return [];
  const rows = await soon(fetchUwOhlc(t, "1m", 500));
  return rows ? barsFrom(rows as Row[], Date.now()) : [];
}

/** How long one set of live candles is shared. Seven names at this pace cost 14 of UW's 120 requests a minute, and only while someone is looking. */
const CANDLES_TTL_MS = 30_000;
const noCandles = new Map<string, number>();

/** `fetchLiveMinuteBars` for pages: one answer for every viewer and replica. A name UW couldn't answer rests for a minute. */
export async function fetchSharedLiveBars(ticker: string): Promise<Bar[]> {
  const t = sym(ticker);
  if (INDEX_ROOTS.has(t) || !isEtCashRth() || Date.now() - (noCandles.get(t) ?? 0) < 60_000) return [];
  const bars = await withServerCache<Bar[]>(`live-prices:bars:v1:${t}`, CANDLES_TTL_MS, () => fetchLiveMinuteBars(t), {
    staleWhileRevalidate: false,
    shouldCache: (got) => (got as Bar[]).length > 0,
  }).catch(() => [] as Bar[]);
  if (!bars.length) noCandles.set(t, Date.now());
  return bars;
}
