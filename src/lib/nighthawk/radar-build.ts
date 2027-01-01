/** Pure builders for the Night Hawk Mag 7 radar payload. */
import { flowDirection } from "@/features/helix/lib/helix-flow-aggression";
import { isTradingDayEt, previousTradingDayEt } from "@/features/nighthawk/lib/session";

export type RadarFlowRow = {
  ticker: string;
  premium: number;
  option_type: string;
  strike: number;
  expiry: string;
  direction: string;
  alerted_at: string;
  event_at?: string | null;
  dte?: number;
  alert_rule?: string;
  /** Share of the trade that hit the ask, 0-100: who wanted in, the buyer or the seller. */
  ask_pct?: number | null;
};

/** Which way a trade bets. Flat when it filled in the middle and nobody was clearly the aggressor. */
export type Lean = "bull" | "bear" | "flat";

export type RadarTicker = {
  ticker: string;
  price: number | null;
  change_pct: number | null;
  /** Intraday closes for the last session, ~60 points. */
  spark: number[];
  /** Bullish share of the flow premium whose side is known, 0–100. Null when none is. */
  bull_pct: number | null;
  premium: number;
  prints: number;
  bias: "bull" | "bear" | "neutral";
  /** Dollars of flow an hour, over its latest prints of the day. */
  pace: number;
  /** 0–1: how fast money is hitting this name next to the fastest one on the radar. */
  heat: number;
  last_print_at: string | null;
  /** The session in 3-minute candles: [unix seconds, open, high, low, close, volume, VWAP or 0]. */
  candles: number[][];
  /** The session's biggest option trades, to pin on those candles. */
  marks: RadarMark[];
  /** Money in the session's big option trades, by candle: [unix seconds, bullish $, bearish $]. */
  flow: number[][];
};

export type RadarMark = { t: number; usd: number; contract: string; expiry: string; bias: Lean };

export type RadarSignal = {
  ticker: string;
  kind: "SWEEP" | "BLOCK" | "REPEAT HITS" | "FLOW";
  side: "C" | "P";
  strike: number;
  expiry: string;
  zero_dte: boolean;
  premium: number;
  bias: Lean;
  /** How many prints of this contract the row adds up. */
  prints: number;
  at: string;
};

export type RadarPayload = {
  as_of: string;
  session_date: string;
  tickers: RadarTicker[];
  signals: RadarSignal[];
};

/** Calls bought and puts sold are bullish; calls sold and puts bought are bearish. Same rule as HELIX.
 *  The tape's own `direction` only says call or put, so a sold put would read as bearish. */
export function leanOf(r: RadarFlowRow): Lean {
  const c = r.option_type.toLowerCase();
  const d = flowDirection({ option_type: c.startsWith("c") ? "CALL" : c.startsWith("p") ? "PUT" : c, ask_pct: r.ask_pct });
  return d === "bullish" ? "bull" : d === "bearish" ? "bear" : "flat";
}

const printAt = (r: RadarFlowRow) => r.event_at || r.alerted_at || "";

export function signalKind(rule: string | undefined): RadarSignal["kind"] {
  const s = (rule ?? "").toLowerCase();
  if (s.includes("repeat")) return "REPEAT HITS";
  if (s.includes("sweep")) return "SWEEP";
  if (s.includes("block") || s.includes("floor")) return "BLOCK";
  return "FLOW";
}

/**
 * We read the same number of prints for every name, so adding them up says nothing: a name that
 * took all day to print them looks as busy as one that did it in five minutes. Their pace does.
 */
function paceOf(rows: RadarFlowRow[]): number {
  const at = rows.map((r) => ({ ms: Date.parse(printAt(r)), usd: r.premium || 0 })).filter((r) => Number.isFinite(r.ms));
  if (!at.length) return 0;
  const end = Math.max(...at.map((r) => r.ms));
  const today = at.filter((r) => end - r.ms < 7 * 3_600_000);
  const hours = Math.max(1 / 12, (end - Math.min(...today.map((r) => r.ms))) / 3_600_000);
  return today.reduce((s, r) => s + r.usd, 0) / hours;
}

/** Per-name radar read. `heat` is filled in relative to the other names by `withHeat`. */
export function buildRadarTicker(
  ticker: string,
  quote: { price: number; change_pct: number | null } | null,
  rows: RadarFlowRow[],
  spark: number[]
): RadarTicker {
  const premium = rows.reduce((s, r) => s + (r.premium || 0), 0);
  const sum = (lean: Lean) => rows.reduce((s, r) => s + (leanOf(r) === lean ? r.premium || 0 : 0), 0);
  const bull = sum("bull");
  const sided = bull + sum("bear");
  const bull_pct = sided > 0 ? Math.round((bull / sided) * 100) : null;
  const bias = bull_pct == null ? "neutral" : bull_pct >= 55 ? "bull" : bull_pct <= 45 ? "bear" : "neutral";
  const last = rows.map(printAt).filter(Boolean).sort().at(-1) ?? null;
  return {
    ticker,
    price: quote && quote.price > 0 ? quote.price : null,
    change_pct: quote?.change_pct ?? null,
    spark,
    bull_pct,
    premium,
    prints: rows.length,
    bias,
    pace: paceOf(rows),
    heat: 0,
    last_print_at: last,
    candles: [],
    marks: [],
    flow: [],
  };
}

/** Scale each name's pace against the fastest one (square root, so one name can't flatten the rest). */
export function withHeat(tickers: RadarTicker[]): RadarTicker[] {
  const max = Math.max(1, ...tickers.map((t) => t.pace));
  return tickers.map((t) => ({ ...t, heat: t.pace > 0 ? Math.max(0.05, Math.sqrt(t.pace / max)) : 0 }));
}

/** The latest contracts across all names, one row each however many times it was hit. */
export function buildSignals(rows: (RadarFlowRow & { radar: string })[], limit: number): RadarSignal[] {
  const by = new Map<string, RadarSignal>();
  for (const r of rows.filter((x) => printAt(x) && x.premium > 0).sort((a, b) => printAt(b).localeCompare(printAt(a)))) {
    const key = [r.radar, r.strike, r.expiry, r.option_type, leanOf(r)].join();
    const seen = by.get(key);
    // Newest first, so a contract keeps the time of its latest hit and adds up the last half hour.
    if (seen) {
      if (Date.parse(seen.at) - Date.parse(printAt(r)) > 30 * 60_000) continue;
      seen.premium += r.premium;
      seen.prints += 1;
      continue;
    }
    by.set(key, {
      ticker: r.radar,
      kind: signalKind(r.alert_rule),
      side: r.option_type.toLowerCase().startsWith("c") ? "C" : "P",
      strike: r.strike,
      expiry: r.expiry,
      zero_dte: r.dte === 0,
      premium: r.premium,
      bias: leanOf(r),
      prints: 1,
      at: printAt(r),
    });
  }
  return [...by.values()].slice(0, limit);
}

const CANDLE_S = 180;
const NY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const etMinute = (ms: number) => {
  const [h, m] = NY.format(ms).split(":").map(Number);
  return h * 60 + m;
};

type MinuteBar = { t?: number; o: number; h: number; l: number; c: number; v?: number };

/** The late feed up to where the live one starts, then the live one. Live bars reach back only a few hours. */
export function joinBars(late: MinuteBar[], live: { t: number; o?: number; h: number; l: number; c: number; v?: number }[]): MinuteBar[] {
  if (!live.length) return late;
  const from = live[0].t;
  let prev = late.filter((b) => b.t != null && b.t < from).at(-1)?.c;
  const fresh = live.map((b) => {
    const o = b.o ?? prev ?? b.c;
    prev = b.c;
    return { t: b.t, o, h: Math.max(b.h, o), l: Math.min(b.l, o), c: b.c, v: b.v };
  });
  return [...late.filter((b) => b.t != null && b.t < from), ...fresh];
}

/** The same quote moved to a newer price. The day's change is measured from the same previous close. */
export function atPrice(quote: { price: number; change_pct: number | null } | null, price: number): { price: number; change_pct: number | null } | null {
  if (!quote || quote.change_pct == null || quote.change_pct <= -100) return quote && { price, change_pct: null };
  const close = quote.price / (1 + quote.change_pct / 100);
  return { price, change_pct: Number(((price / close - 1) * 100).toFixed(2)) };
}

/** Regular-hours minute bars rolled into 3-minute candles, with VWAP when the name has volume. */
export function sessionCandles(bars: MinuteBar[]): number[][] {
  const out: number[][] = [];
  let usd = 0;
  let vol = 0;
  for (const b of bars) {
    if (!b.t || ![b.o, b.h, b.l, b.c].every((n) => Number.isFinite(n) && n > 0)) continue;
    const min = etMinute(b.t);
    if (min < 570 || min >= 960) continue;
    const v = b.v && Number.isFinite(b.v) ? b.v : 0;
    usd += ((b.h + b.l + b.c) / 3) * v;
    vol += v;
    const vwap = vol > 0 ? Number((usd / vol).toFixed(2)) : 0;
    const t = Math.floor(b.t / 1000 / CANDLE_S) * CANDLE_S;
    const last = out.at(-1);
    if (last && last[0] === t) {
      last[2] = Math.max(last[2], b.h);
      last[3] = Math.min(last[3], b.l);
      last[4] = b.c;
      last[5] += v;
      last[6] = vwap;
    } else out.push([t, b.o, b.h, b.l, b.c, v, vwap]);
  }
  return out;
}

/** The candle each trade belongs to. Trades from outside these candles are left out. */
function onCandles(rows: RadarFlowRow[], candles: number[][]): { t: number; r: RadarFlowRow }[] {
  if (!candles.length) return [];
  const from = candles[0][0];
  const to = candles[candles.length - 1][0];
  return rows.flatMap((r) => {
    const ms = Date.parse(printAt(r));
    if (!Number.isFinite(ms) || !(r.premium > 0)) return [];
    const s = Math.floor(ms / 1000 / CANDLE_S) * CANDLE_S;
    // Prices can run behind the option tape, so the newest trades sit on the newest candle.
    return s < from || s > to + 2 * 3600 ? [] : [{ t: Math.min(s, to), r }];
  });
}

/** The biggest contracts traded during these candles, one mark per contract and candle. */
export function biggestMarks(rows: RadarFlowRow[], candles: number[][], limit: number): RadarMark[] {
  const by = new Map<string, RadarMark>();
  for (const { t, r } of onCandles(rows, candles)) {
    const bias = leanOf(r);
    const contract = `${r.strike}${r.option_type.toLowerCase().startsWith("c") ? "C" : "P"}`;
    const key = [t, contract, r.expiry, bias].join();
    const had = by.get(key);
    if (had) had.usd += r.premium;
    else by.set(key, { t, usd: r.premium, contract, expiry: r.expiry, bias });
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd).slice(0, limit).sort((a, b) => a.t - b.t);
}

/** Bullish and bearish option money on each candle that had any. */
export function moneyByCandle(rows: RadarFlowRow[], candles: number[][]): number[][] {
  const by = new Map<number, number[]>();
  for (const { t, r } of onCandles(rows, candles)) {
    const at = by.get(t) ?? [t, 0, 0];
    const lean = leanOf(r);
    if (lean === "flat") continue;
    at[lean === "bull" ? 1 : 2] += Math.round(r.premium);
    by.set(t, at);
  }
  return [...by.values()].sort((a, b) => a[0] - b[0]);
}

/** Evenly sample up to `n` closes from minute bars. */
export function sampleCloses(bars: { c: number }[], n: number): number[] {
  const closes = bars.map((b) => b.c).filter((c) => Number.isFinite(c) && c > 0);
  if (closes.length <= n) return closes;
  const step = (closes.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => closes[Math.round(i * step)]);
}

/** The most recent session that has opened, as YYYY-MM-DD in New York. Skips weekends and market holidays. */
export function lastSessionDate(now: Date): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  // Before the open, the last session is the previous trading day.
  return isTradingDayEt(today) && etMinute(now.getTime()) >= 570 ? today : previousTradingDayEt(today);
}
