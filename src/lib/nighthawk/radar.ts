import {
  fetchIndexDailyBars,
  fetchIndexMinuteBars,
  fetchIndexSnapshots,
  fetchStockDailyBars,
  fetchStockMinuteBars,
  fetchStockSnapshots,
} from "@/lib/providers/polygon";
import { fetchSharedLiveBars } from "@/lib/providers/live-prices";
import type { AggBar } from "@/lib/providers/polygon";
import { isEtCashRth } from "@/lib/et-market-hours";
import { getFlowTape } from "@/lib/platform/flow-service";
import { etStamp } from "@/lib/largo/temporal/bar-session-date";
import { atPrice, biggestMarks, buildRadarTicker, buildSignals, joinBars, lastSessionDate, moneyByCandle, sampleCloses, sessionCandles, withHeat, type RadarFlowRow, type RadarPayload } from "./radar-build";

/** The names on the Night Hawk radar: the Magnificent 7 plus SPX. */
export const RADAR_TICKERS = ["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "SPX"] as const;
const INDEX = new Set(["SPX"]);

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

let barCache: { day: string; at: number; data: Record<string, AggBar[]> } | null = null;

/** The day's minute bars from the market data plan, which runs about 15 minutes late. */
async function minuteBars(day: string): Promise<Record<string, AggBar[]>> {
  if (barCache && barCache.day === day && Date.now() - barCache.at < 60_000) return barCache.data;
  const had = barCache?.day === day ? barCache.data : {};
  const out: Record<string, AggBar[]> = {};
  await Promise.all(
    RADAR_TICKERS.map(async (t) => {
      const bars = await within(INDEX.has(t) ? fetchIndexMinuteBars(`I:${t}`, day, day) : fetchStockMinuteBars(t, day, day), 6_000);
      out[t] = bars?.length ? bars : (had[t] ?? []);
    })
  );
  barCache = { day, at: Date.now(), data: out };
  return out;
}

type Day = { spark: number[]; candles: number[][]; last: number | null };

/** Each name's session, brought up to this minute with live bars while the market is open. Indices have no live source. */
async function sessionBars(day: string, live: boolean): Promise<Record<string, Day>> {
  const [late, ...now] = await Promise.all([minuteBars(day), ...RADAR_TICKERS.map((t) => (live && !INDEX.has(t) ? fetchSharedLiveBars(t) : []))]);
  return Object.fromEntries(
    RADAR_TICKERS.map((t, i) => {
      const candles = sessionCandles(joinBars(late[t] ?? [], now[i]));
      return [t, { candles, spark: sampleCloses(candles.map((c) => ({ c: c[4] })), 60), last: now[i].at(-1)?.c ?? null }];
    })
  );
}

type SessionClose = { price: number; change_pct: number | null };
let dailyCache: { day: string; at: number; data: Record<string, SessionClose | null> } | null = null;

/** Last completed session's close and % change vs the session before it, from daily bars.
 *  Used outside cash hours, when the live snapshot only reports the (≈0) after-hours move. */
async function sessionCloses(day: string): Promise<Record<string, SessionClose | null>> {
  if (dailyCache && dailyCache.day === day && Date.now() - dailyCache.at < 10 * 60_000) return dailyCache.data;
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - 12 * 86_400_000).toISOString().slice(0, 10);
  const out: Record<string, SessionClose | null> = {};
  await Promise.all(
    RADAR_TICKERS.map(async (t) => {
      const bars = (await within(INDEX.has(t) ? fetchIndexDailyBars(`I:${t}`, from, day) : fetchStockDailyBars(t, from, day), 6_000)) ?? [];
      const ok = bars.filter((b) => Number.isFinite(b.c) && b.c > 0);
      const last = ok.at(-1);
      const prev = ok.at(-2);
      out[t] = last ? { price: last.c, change_pct: prev ? Number((((last.c - prev.c) / prev.c) * 100).toFixed(2)) : null } : null;
    })
  );
  dailyCache = { day, at: Date.now(), data: out };
  return out;
}

let bigCache: { day: string; at: number; data: Map<string, RadarFlowRow[]> } | null = null;

/** Each name's largest trades of the session. The newest-first tape can't answer that: SPX alone fills it in minutes. */
async function bigTrades(day: string): Promise<Map<string, RadarFlowRow[]>> {
  if (bigCache && bigCache.day === day && Date.now() - bigCache.at < 60_000) return bigCache.data;
  const hours = Math.ceil((Date.now() - Date.parse(`${day}T13:30:00Z`)) / 3_600_000) + 1;
  const got = await Promise.all(
    RADAR_TICKERS.map(async (t) => [t, await within(getFlowTape({ ticker: t === "SPX" ? "SPXW" : t, since_hours: hours, limit: 250, order: "premium" }), 6_000)] as const)
  );
  // A name that failed keeps what it had.
  const had = bigCache?.day === day ? bigCache.data : null;
  const data = new Map(got.map(([t, rows]) => [t as string, (rows as RadarFlowRow[] | null) ?? had?.get(t) ?? []]));
  bigCache = { day, at: Date.now(), data };
  return data;
}

async function build(): Promise<RadarPayload> {
  const day = lastSessionDate(new Date());
  const live = isEtCashRth(new Date());
  const stocks = RADAR_TICKERS.filter((t) => !INDEX.has(t));
  const [sq, iq, spark, big, flows] = await Promise.all([
    within(fetchStockSnapshots([...stocks]), 6_000),
    within(fetchIndexSnapshots(["I:SPX"]), 6_000),
    sessionBars(day, live),
    bigTrades(day),
    Promise.all(
      RADAR_TICKERS.map(async (t) => {
        // SPX options print as SPXW on the tape.
        const rows = await within(getFlowTape({ ticker: t === "SPX" ? "SPXW" : t, since_hours: 72, limit: 80, order: "recent" }), 6_000);
        return [t, (rows ?? []) as RadarFlowRow[]] as const;
      })
    ),
  ]);
  const flowBy = new Map(flows);
  const closes = live ? {} : await sessionCloses(day);
  const tickers = RADAR_TICKERS.map((t) => {
    const snap = INDEX.has(t) ? iq?.[`I:${t}`] ?? iq?.[t] : sq?.[t];
    const close = closes[t] ?? null;
    const quote = live
      ? snap ? { price: snap.price, change_pct: snap.change_pct ?? null } : null
      : close
        ? { price: snap?.price ?? close.price, change_pct: close.change_pct }
        : snap ? { price: snap.price, change_pct: snap.change_pct ?? null } : null;
    const rows = flowBy.get(t) ?? [];
    const candles = spark[t]?.candles ?? [];
    const last = spark[t]?.last;
    return { ...buildRadarTicker(t, last != null ? atPrice(quote, last) : quote, rows, spark[t]?.spark ?? []), candles, marks: biggestMarks(big.get(t) ?? [], candles, 12), flow: moneyByCandle(big.get(t) ?? [], candles) };
  });
  return { as_of: etStamp(Date.now()) ?? "", session_date: day, tickers: withHeat(tickers), signals: buildSignals(flows.flatMap(([t, rows]) => rows.map((r) => ({ ...r, radar: t }))), 24) };
}

let cache: { at: number; value: RadarPayload } | null = null;
let inflight: Promise<RadarPayload> | null = null;

/** Mag 7 + SPX radar: live quotes, intraday sparkline and recent options flow. Cached 8s. */
export async function getNightHawkRadar(): Promise<RadarPayload> {
  if (cache && Date.now() - cache.at < 8_000) return cache.value;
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
