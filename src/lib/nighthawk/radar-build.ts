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
  /** 0–1 activity score relative to the busiest name on the radar. */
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
    heat: 0,
    last_print_at: last,
  };
}

/** Scale each name's activity against the busiest one (log scale, so one whale doesn't flatten the rest). */
export function withHeat(tickers: RadarTicker[]): RadarTicker[] {
  const max = Math.max(1, ...tickers.map((t) => t.premium));
  return tickers.map((t) => ({ ...t, heat: t.premium > 0 ? Math.max(0.05, Math.log10(1 + t.premium) / Math.log10(1 + max)) : 0 }));
}

/** Newest prints across all names, labelled for the signal feed. */
export function buildSignals(rows: (RadarFlowRow & { radar: string })[], limit: number): RadarSignal[] {
  return rows
    .filter((r) => printAt(r) && r.premium > 0)
    .sort((a, b) => printAt(b).localeCompare(printAt(a)))
    .slice(0, limit)
    .map((r) => ({
      ticker: r.radar,
      kind: signalKind(r.alert_rule),
      side: r.option_type.toLowerCase().startsWith("c") ? "C" : "P",
      strike: r.strike,
      expiry: r.expiry,
      zero_dte: r.dte === 0,
      premium: r.premium,
      bias: isBull(r) ? "bull" : "bear",
      at: printAt(r),
    }));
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
