/** Pure builders for the Night Hawk Mag 7 radar payload. */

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
};

export type RadarTicker = {
  ticker: string;
  price: number | null;
  change_pct: number | null;
  /** Intraday closes for the last session, ~60 points. */
  spark: number[];
  /** Share of flow premium on the bullish side, 0–100. Null when no prints. */
  bull_pct: number | null;
  premium: number;
  prints: number;
  bias: "bull" | "bear" | "neutral";
  /** Dollars of flow an hour, over its latest prints of the day. */
  pace: number;
  /** 0–1: how fast money is hitting this name next to the fastest one on the radar. */
  heat: number;
  last_print_at: string | null;
};

export type RadarSignal = {
  ticker: string;
  kind: "SWEEP" | "BLOCK" | "REPEAT HITS" | "FLOW";
  side: "C" | "P";
  strike: number;
  expiry: string;
  zero_dte: boolean;
  premium: number;
  bias: "bull" | "bear";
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

const isBull = (r: RadarFlowRow) => {
  const d = r.direction.toLowerCase();
  if (d.startsWith("bull")) return true;
  if (d.startsWith("bear")) return false;
  return r.option_type.toLowerCase().startsWith("c");
};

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
  const bull = rows.filter(isBull).reduce((s, r) => s + (r.premium || 0), 0);
  const bull_pct = premium > 0 ? Math.round((bull / premium) * 100) : null;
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
    const key = [r.radar, r.strike, r.expiry, r.option_type, isBull(r)].join();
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
      bias: isBull(r) ? "bull" : "bear",
      prints: 1,
      at: printAt(r),
    });
  }
  return [...by.values()].slice(0, limit);
}

/** Evenly sample up to `n` closes from minute bars. */
export function sampleCloses(bars: { c: number }[], n: number): number[] {
  const closes = bars.map((b) => b.c).filter((c) => Number.isFinite(c) && c > 0);
  if (closes.length <= n) return closes;
  const step = (closes.length - 1) / (n - 1);
  return Array.from({ length: n }, (_, i) => closes[Math.round(i * step)]);
}

/** The most recent weekday on or before `now` in New York, as YYYY-MM-DD (holidays fall back to empty bars). */
export function lastSessionDate(now: Date): string {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  // Before the open, the last full session is the previous trading day.
  if (ny.getHours() < 9 || (ny.getHours() === 9 && ny.getMinutes() < 30)) ny.setDate(ny.getDate() - 1);
  while (ny.getDay() === 0 || ny.getDay() === 6) ny.setDate(ny.getDate() - 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${ny.getFullYear()}-${p(ny.getMonth() + 1)}-${p(ny.getDate())}`;
}
