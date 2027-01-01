import { getEarlyCloseMinutes } from "@/features/spx/lib/spx-play-session-guards";
import { isTradingDayEt, nextTradingDayEt, previousTradingDayEt, todayEt } from "@/features/nighthawk/lib/session";
import { isEtCashRth } from "@/lib/et-market-hours";
import { fetchSharedLiveBars } from "@/lib/providers/live-prices";
import { fetchIndexDailyBars, fetchIndexMinuteBars, fetchStockDailyBars, fetchStockMinuteBars } from "@/lib/providers/polygon";
import { fetchPolygonAtmOptionsChain } from "@/lib/providers/polygon-options-gex";
import { joinBars, sampleCloses, sessionCandles } from "./radar-build";
import { getMarketScan } from "./scan";
import { bullShare, INDEXES } from "./scan-build";
import { moveFromCloses, moveFromOptions, TOMORROW_TICKERS, type TomorrowName, type TomorrowPayload } from "./tomorrow-build";

const MIN = 60_000;

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

/** Answers kept by key. One request at a time per key; an empty answer is asked again after a minute. */
const kept = new Map<string, { until: number; p: Promise<unknown> }>();
function keep<T>(key: string, ttl: number, load: () => Promise<T | null>): Promise<T | null> {
  const have = kept.get(key);
  if (have && Date.now() < have.until) return have.p as Promise<T | null>;
  if (kept.size > 400) for (const [k, v] of kept) if (Date.now() >= v.until) kept.delete(k);
  const slot = { until: Date.now() + ttl, p: Promise.resolve<unknown>(null) };
  const p = load().catch(() => null).then((v) => {
    if (v == null) slot.until = Math.min(slot.until, Date.now() + MIN);
    return v;
  });
  slot.p = p;
  kept.set(key, slot);
  return p;
}

/** Minutes since midnight in New York. */
function etClock(at: Date): number {
  const [h, m] = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at).split(":").map(Number);
  return h * 60 + m;
}

const bars = (t: string, day: string) => (INDEXES.has(t) ? fetchIndexMinuteBars(`I:${t}`, day, day) : fetchStockMinuteBars(t, day, day));

/** The Friday that ends the day's week, or the Thursday when that Friday is a holiday. Weekly options expire then. */
function weeklyExpiry(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((5 - d.getUTCDay() + 7) % 7));
  const friday = d.toISOString().slice(0, 10);
  const end = isTradingDayEt(friday) ? friday : previousTradingDayEt(friday);
  return end > day ? end : weeklyExpiry(nextTradingDayEt(day));
}

async function moveOf(t: string, day: string, prev: string, price: number): Promise<Pick<TomorrowName, "move_pct" | "move_from"> | null> {
  const chain = (await within(fetchPolygonAtmOptionsChain(t, price, weeklyExpiry(day), 0.03), 8_000)) ?? [];
  const options = moveFromOptions(chain.map((c) => ({ strike: c.details?.strike_price ?? 0, iv: c.implied_volatility ?? 0 })), price);
  if (options != null) return { move_pct: options, move_from: "options" };
  const from = new Date(Date.parse(`${prev}T00:00:00Z`) - 45 * 86_400_000).toISOString().slice(0, 10);
  const daily = (await within(INDEXES.has(t) ? fetchIndexDailyBars(`I:${t}`, from, prev) : fetchStockDailyBars(t, from, prev), 6_000)) ?? [];
  const recent = moveFromCloses(daily.map((b) => b.c).filter((c) => c > 0));
  return recent == null ? null : { move_pct: recent, move_from: "recent days" };
}

async function nameOf(t: string, day: string, prev: string, today: string): Promise<Omit<TomorrowName, "bull_pct">> {
  const live = day === today && isEtCashRth(new Date());
  const [before, official, now] = await Promise.all([
    keep(`before ${t} ${prev}`, 30 * MIN, async () => {
      const candles = sessionCandles((await within(bars(t, prev), 8_000)) ?? []);
      return candles.length ? candles.map((c) => c[4]) : null;
    }),
    // The closing auction can settle a few cents from the last minute bar. The rest of the page shows the official close.
    keep(`close ${t} ${prev}`, 30 * MIN, async () => {
      const got = await within(INDEXES.has(t) ? fetchIndexDailyBars(`I:${t}`, prev, prev) : fetchStockDailyBars(t, prev, prev), 6_000);
      const c = got?.at(-1)?.c;
      return c && c > 0 ? c : null;
    }),
    day > today
      ? null
      : keep(`day ${t} ${day}`, live ? 20_000 : 5 * MIN, async () => {
          const [late, fresh] = await Promise.all([within(bars(t, day), 8_000), live && !INDEXES.has(t) ? within(fetchSharedLiveBars(t), 5_000) : null]);
          const candles = sessionCandles(joinBars(late ?? [], fresh ?? []));
          return candles.length ? candles : null;
        }),
  ]);
  const base = official ?? before?.at(-1) ?? null;
  const move = base ? await keep(`move ${t} ${day}`, 30 * MIN, () => moveOf(t, day, prev, base)) : null;
  const open = now?.[0]?.[0] ?? 0;
  // The first candle's own clock says how far into the day it starts.
  const offset = open ? etClock(new Date(open * 1000)) - 570 : 0;
  return {
    ticker: t,
    base,
    move_pct: move?.move_pct ?? null,
    move_from: move?.move_from ?? null,
    before: [...sampleCloses((before ?? []).map((c) => ({ c })), 130), ...(before && base ? [base] : [])],
    day: (now ?? []).map((c) => [offset + Math.round((c[0] - open) / 60) + 3, c[4]] as [number, number]),
  };
}

/**
 * Night Hawk's look at a session. `asked` is the day its plays are for; anything that isn't today or the
 * next session falls back to the session now open or coming. `also` adds the names of plays outside the nine.
 */
export async function getTomorrow(asked: string | null, also: string[]): Promise<TomorrowPayload> {
  const now = new Date();
  const today = todayEt(now);
  const next = nextTradingDayEt(today);
  const closed = !isTradingDayEt(today) || etClock(now) >= (getEarlyCloseMinutes(now) ?? 960);
  const day = asked === next || (asked === today && isTradingDayEt(today)) ? asked : closed ? next : today;
  const prev = previousTradingDayEt(day);
  const tickers = [...new Set([...TOMORROW_TICKERS, ...also])];
  const [names, scan] = await Promise.all([Promise.all(tickers.map((t) => nameOf(t, day, prev, today))), within(getMarketScan(), 12_000)]);
  const lean = new Map((scan?.names ?? []).map((n) => [n.ticker, bullShare(n)]));
  return {
    day,
    prev,
    today,
    minutes: (getEarlyCloseMinutes(new Date(`${day}T17:00:00Z`)) ?? 960) - 570,
    names: names.map((n) => ({ ...n, bull_pct: lean.get(n.ticker) ?? null })),
  };
}
