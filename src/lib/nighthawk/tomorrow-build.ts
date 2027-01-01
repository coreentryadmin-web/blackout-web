/** The math behind Night Hawk's look at the next session. No network, no database. */

/** Night Hawk's nightly scan: the Magnificent 7, the S&P 500 and the Nasdaq 100. */
export const TOMORROW_TICKERS = ["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "SPY", "QQQ"] as const;

export type TomorrowName = {
  ticker: string;
  /** The close the day starts from. */
  base: number | null;
  /** One standard deviation for the day, close to close, in percent. Null when nothing real backs it. */
  move_pct: number | null;
  move_from: "options" | "recent days" | null;
  /** The session before, as closes in order. */
  before: number[];
  /** The day itself as it trades: [minutes since 9:30, price]. Empty until it opens. */
  day: [number, number][];
  /** Share of the money in big option trades that is bullish. Null when no side is clear. */
  bull_pct: number | null;
};

export type TomorrowPayload = {
  /** The session being looked at, and the one before it. */
  day: string;
  prev: string;
  today: string;
  /** Trading minutes in the day: 390, or 210 when it closes early. */
  minutes: number;
  names: TomorrowName[];
};

/** How much of a day's variance has usually happened by the opening bell. Prices jump overnight too. */
const OVERNIGHT = 0.25;
/** How much of the picture's width the night takes. */
export const NIGHT = 0.22;

/** Standard deviations reached at point `u` (0 = last close, NIGHT = the open, 1 = the close). */
export function spread(u: number): number {
  return Math.max(0, Math.min(1, u)) ** (Math.log(Math.sqrt(OVERNIGHT)) / Math.log(NIGHT));
}

/**
 * About how often the price touches `level` at some point before the day ends, in percent, if it moves
 * the way options expect and leans neither way: twice the chance of ending beyond it.
 */
export function reachChance(from: number, level: number, movePct: number): number | null {
  if (!(from > 0) || !(level > 0) || !(movePct > 0)) return null;
  const z = Math.abs(Math.log(level / from)) / (movePct / 100);
  return Math.min(100, 200 * (1 - cdf(z)));
}

type Option = { strike: number; iv: number };

/** One trading day's move from the options nearest the price, in percent. */
export function moveFromOptions(options: Option[], price: number): number | null {
  const near = options
    .filter((o) => o.iv > 0.03 && o.iv < 4 && o.strike > 0)
    .sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price))
    .slice(0, 6)
    .filter((o) => Math.abs(o.strike / price - 1) < 0.05)
    .map((o) => o.iv)
    .sort((a, b) => a - b);
  if (near.length < 2) return null;
  const mid = (near[Math.floor((near.length - 1) / 2)] + near[Math.ceil((near.length - 1) / 2)]) / 2;
  return Number(((mid / Math.sqrt(252)) * 100).toFixed(2));
}

/** The same thing measured from recent daily closes. */
export function moveFromCloses(closes: number[]): number | null {
  const steps = closes.slice(1).map((c, i) => Math.log(c / closes[i])).filter(Number.isFinite).slice(-20);
  if (steps.length < 10) return null;
  return Number((Math.sqrt(steps.reduce((s, r) => s + r * r, 0) / steps.length) * 100).toFixed(2));
}

function cdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804 * Math.exp((-z * z) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - d : d;
}

function worth(side: "call" | "put", price: number, strike: number, days: number, iv: number): number {
  const s = iv * Math.sqrt(Math.max(days, 1e-4) / 252);
  const d = (Math.log(price / strike) + (s * s) / 2) / s;
  const call = price * cdf(d) - strike * cdf(d - s);
  return side === "call" ? call : call - price + strike;
}

export type OptionPlay = { side: "call" | "put"; strike: number; paid: number; /** Trading days to expiry, counting the day itself. */ days: number };

/**
 * About how much the option gains or loses, in percent, if the stock is at `at` by the day's close.
 * Uses the volatility that explains what the option cost at `from`, and one day less of time.
 * Null when no volatility explains that cost.
 */
export function optionChange(o: OptionPlay, from: number, at: number): number | null {
  if (!(o.paid > 0) || !(from > 0) || !(at > 0) || !(o.strike > 0) || o.days < 1) return null;
  let lo = 0.02;
  let hi = 5;
  if (worth(o.side, from, o.strike, o.days, lo) > o.paid || worth(o.side, from, o.strike, o.days, hi) < o.paid) return null;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (worth(o.side, from, o.strike, o.days, mid) > o.paid) hi = mid;
    else lo = mid;
  }
  return Math.round((worth(o.side, at, o.strike, o.days - 1, lo) / o.paid - 1) * 100);
}

/** The edition's shorthand as one plain sentence. Falls back to its own first sentence. */
export function plainWhy(thesis: string): string {
  const up = /(\d+)-day (bullish|bearish) flow streak/i.exec(thesis);
  const stack = /\b(bullish|bearish) MA stack/i.exec(thesis);
  const dealers = /dealer positioning (bullish|bearish)/i.exec(thesis);
  const parts = [
    up && Number(up[1]) > 1 ? `big buyers have been ${up[2].toLowerCase()} ${up[1]} days in a row` : null,
    stack ? `the price is ${stack[1].toLowerCase() === "bullish" ? "above" : "below"} its key averages` : null,
    dealers ? `market makers are positioned ${dealers[1].toLowerCase()}` : null,
  ].filter((x): x is string => x != null);
  if (!parts.length) return /^.*?[.!?](?=\s|$)/.exec(thesis.trim())?.[0] ?? thesis.trim();
  const line = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0];
  return `${line[0].toUpperCase()}${line.slice(1)}.`;
}
