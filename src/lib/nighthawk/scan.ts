import { fetchNormalDayPremium } from "@/lib/db";
import { isEtCashRth } from "@/lib/et-market-hours";
import { etStamp } from "@/lib/largo/temporal/bar-session-date";
import { getFlowTape } from "@/lib/platform/flow-service";
import { fetchSharedLiveBars } from "@/lib/providers/live-prices";
import { fetchDailyMarketSummary, fetchIndexDailyBars, fetchIndexMinuteBars, fetchIndexSnapshots, fetchPriorDayCloses, fetchStockMinuteBars, fetchStockSnapshots } from "@/lib/providers/polygon";
import { biggestMarks, buildRadarTicker, buildSignals, joinBars, lastSessionDate, moneyByCandle, sampleCloses, sessionCandles, type RadarFlowRow, type RadarTicker } from "./radar-build";
import { buildScan, INDEXES, rootOf, type Quote, type ScanPayload } from "./scan-build";

type Row = RadarFlowRow & { alert_id?: string; underlying_price?: number };

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

/** One answer kept for `ttl`, one request at a time. A failure keeps the last good answer for the same key. */
function keep<T>(ttl: number, load: (key: string) => Promise<T | null>) {
  let have: { key: string; at: number; value: T } | null = null;
  let run: { key: string; p: Promise<T | null> } | null = null;
  let tried = 0;
  return async (key: string): Promise<T | null> => {
    const same = have?.key === key ? have : null;
    if (same && Date.now() - Math.max(same.at, tried) < ttl) return same.value;
    if (run?.key !== key) {
      const p = load(key)
        .catch(() => null)
        .then((value) => {
          tried = Date.now();
          if (value != null) have = { key, at: Date.now(), value };
          return value;
        })
        .finally(() => {
          run = null;
        });
      run = { key, p };
    }
    return (await run!.p) ?? same?.value ?? null;
  };
}

/** 9:30 in New York on that day, whichever side of the clock change it falls. */
function openOf(day: string): number {
  const winter = Date.parse(`${day}T09:30:00-05:00`);
  const hour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(winter);
  return hour === "09" ? winter : Date.parse(`${day}T09:30:00-04:00`);
}

let tape: { day: string; upTo: number; rows: Map<string, Row> } | null = null;
let reading: Promise<void> | null = null;

/** Every big option trade of the session. The first read takes the whole day; after that only what is new. */
async function sessionTape(day: string): Promise<Row[]> {
  const open = openOf(day);
  if (!tape || tape.day !== day) tape = { day, upTo: 0, rows: new Map() };
  const t = tape;
  if (Date.now() - t.upTo > 10_000) {
    reading ??= (async () => {
      const now = Date.now();
      // Go back three minutes each time: trades can be stored a little after they print.
      const from = t.upTo ? Math.max(open, t.upTo - 180_000) : open;
      const got = (await getFlowTape({ since_hours: Number(((now - from) / 3_600_000).toFixed(3)), limit: 25_000, order: "recent" })) as Row[];
      for (const r of got) {
        const ms = Date.parse(r.event_at || r.alerted_at);
        if (ms >= open && ms < open + 12 * 3_600_000) t.rows.set(r.alert_id ?? `${r.ticker}${r.strike}${r.expiry}${r.option_type}${ms}${r.premium}`, r);
      }
      t.upTo = now;
    })().finally(() => {
      reading = null;
    });
    await within(reading, 20_000);
  }
  return [...t.rows.values()];
}

const normals = keep<Record<string, number>>(12 * 3_600_000, async (day) => {
  const raw = await fetchNormalDayPremium(day, 30);
  const out: Record<string, number> = {};
  for (const [t, usd] of Object.entries(raw)) out[rootOf(t)] = (out[rootOf(t)] ?? 0) + usd;
  return Object.keys(out).length ? out : null;
});
const before = keep<Record<string, number>>(12 * 3_600_000, async (day) => {
  const got = await fetchPriorDayCloses(day, 7);
  return Object.keys(got).length ? got : null;
});
const closes = keep<Record<string, number>>(10 * 60_000, async (day) => {
  const got = (await fetchDailyMarketSummary(day)).results ?? [];
  return got.length ? Object.fromEntries(got.map((b) => [b.T, b.c])) : null;
});
const indexes = keep<Record<string, Quote>>(30_000, async (key) => {
  const [day, mode] = key.split(" ");
  const want = ["SPX", "NDX", "RUT", "VIX"];
  if (mode === "live") {
    const got = await fetchIndexSnapshots(want.map((t) => `I:${t}`));
    return Object.fromEntries(want.flatMap((t) => (got[`I:${t}`] ?? got[t] ? [[t, { price: (got[`I:${t}`] ?? got[t])!.price, change_pct: (got[`I:${t}`] ?? got[t])!.change_pct }]] : [])));
  }
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - 12 * 86_400_000).toISOString().slice(0, 10);
  const all = await Promise.all(
    want.map(async (t) => {
      const [prev, last] = ((await within(fetchIndexDailyBars(`I:${t}`, from, day), 6_000)) ?? []).filter((b) => b.c > 0).slice(-2);
      return prev && last ? [[t, { price: last.c, change_pct: Number(((last.c / prev.c - 1) * 100).toFixed(2)) }]] : [];
    })
  );
  return Object.fromEntries(all.flat());
});
let snaps: { at: number; data: Record<string, number> } = { at: 0, data: {} };

/** Prices for every scanned name. While the market is open, the newest option trade carries the newest stock price. */
async function quotesFor(day: string, rows: Row[], live: boolean): Promise<Record<string, Quote | null>> {
  const names = [...new Set(rows.map((r) => rootOf(r.ticker)))];
  const stocks = names.filter((t) => !INDEXES.has(t));
  const [prev, done, idx] = await Promise.all([within(before(day), 12_000), live ? null : within(closes(day), 12_000), within(indexes(`${day} ${live ? "live" : "done"}`), 8_000)]);
  if (live && Date.now() - snaps.at > 60_000) {
    const got = await within(fetchStockSnapshots(stocks), 6_000);
    snaps = { at: Date.now(), data: { ...snaps.data, ...Object.fromEntries(Object.entries(got ?? {}).flatMap(([t, q]) => (q && q.price > 0 ? [[t, q.price]] : []))) } };
  }
  const printed = new Map<string, { at: number; price: number }>();
  for (const r of rows) {
    const at = Date.parse(r.event_at || r.alerted_at);
    if (r.underlying_price && r.underlying_price > 0 && at > (printed.get(r.ticker)?.at ?? 0)) printed.set(r.ticker, { at, price: r.underlying_price });
  }
  const out: Record<string, Quote | null> = { ...(idx ?? {}) };
  for (const t of stocks) {
    const p = printed.get(t);
    const fresh = p && Date.now() - p.at < 15 * 60_000 ? p.price : null;
    const price = live ? (fresh ?? snaps.data[t] ?? p?.price) : (done?.[t] ?? p?.price);
    const was = prev?.[t];
    out[t] = price ? { price, change_pct: was ? Number(((price / was - 1) * 100).toFixed(2)) : null } : null;
  }
  return out;
}

let cache: { at: number; value: ScanPayload } | null = null;
let inflight: Promise<ScanPayload> | null = null;

async function build(): Promise<ScanPayload> {
  const now = new Date();
  const day = lastSessionDate(now);
  const rows = await sessionTape(day);
  const [usual, quotes] = await Promise.all([within(normals(day), 15_000), quotesFor(day, rows, isEtCashRth(now))]);
  const recent = rows.filter((r) => r.premium >= 100_000).sort((a, b) => (b.event_at || b.alerted_at).localeCompare(a.event_at || a.alerted_at)).slice(0, 400);
  return { latest: buildSignals(recent.map((r) => ({ ...r, radar: rootOf(r.ticker) })), 24), session_date: day, as_of: etStamp(Date.now()) ?? "", ...buildScan(rows, openOf(day), usual ?? {}, quotes) };
}

/** Every name with big option trades this session. Cached 10 s. */
export async function getMarketScan(): Promise<ScanPayload> {
  if (cache && Date.now() - cache.at < 10_000) return cache.value;
  inflight ??= build()
    .then((value) => {
      cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

const charts = new Map<string, { at: number; p: Promise<RadarTicker | null> }>();

/** One scanned name's chart: candles, its biggest trades and money by candle. Null for anything not in the scan. */
export async function getScanChart(raw: string): Promise<RadarTicker | null> {
  const ticker = rootOf(raw.trim());
  const scan = await getMarketScan();
  const found = scan.names.find((n) => n.ticker === ticker);
  if (!found) return null;
  const had = charts.get(ticker);
  if (had && Date.now() - had.at < 15_000) return had.p;
  const day = scan.session_date;
  const p = (async () => {
    const live = isEtCashRth(new Date());
    const index = INDEXES.has(ticker);
    const [late, now] = await Promise.all([
      within(index ? fetchIndexMinuteBars(`I:${ticker}`, day, day) : fetchStockMinuteBars(ticker, day, day), 7_000),
      live && !index ? fetchSharedLiveBars(ticker) : [],
    ]);
    const rows = [...(tape?.day === day ? tape.rows.values() : [])].filter((r) => rootOf(r.ticker) === ticker);
    const candles = sessionCandles(joinBars(late ?? [], now));
    const quote = found.price ? { price: found.price, change_pct: found.change_pct } : null;
    return { ...buildRadarTicker(ticker, quote, rows, sampleCloses(candles.map((c) => ({ c: c[4] })), 60)), candles, marks: biggestMarks(rows, candles, 12), flow: moneyByCandle(rows, candles) };
  })();
  charts.set(ticker, { at: Date.now(), p });
  p.catch(() => charts.delete(ticker));
  return p;
}
