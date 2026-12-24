// Runner Hunt — pure rules (no I/O). Flags $1–$3 0DTE contracts that heavy options flow is
// hitting, using only the filters that held up out-of-sample in the Sep–Dec vs Jun–Sep 2026
// study (see the PR description):
//   · SPX: no strike/timing rule survived, so flow decides; thin contracts are skipped.
//   · Mag 7: TSLA + META only, strikes 1–2% out of the money, nothing entered 1–2 PM ET.
// Every alert is logged and graded by its real peak so the hit rate can be measured against
// the 18% baseline (share of all $1–$3 SPX 0DTE contracts that reached $10 the same day).

export const RUNNER_UNDERLYINGS = ["SPX", "TSLA", "META"] as const;
export type RunnerUnderlying = (typeof RUNNER_UNDERLYINGS)[number];

/** Share of ALL $1–$3 0DTE contracts that reached $10 the same day (both study windows). */
export const RUNNER_BASELINE_HIT10 = { SPX: 0.18, MAG7: 0.11 } as const;

export const RUNNER_RULES = {
  minEntry: 1,
  maxEntry: 3,
  /** Aggregate flow premium on one contract inside the lookback before it counts as "heavy". */
  minPremium: { SPX: 75_000, STOCK: 40_000 } as Record<"SPX" | "STOCK", number>,
  /** Separate prints (or aggregated UW trades) — a lone print is not a pattern. */
  minPrints: 2,
  /** Share of the premium bought at/near the ask (0–100), when UW reports it. */
  minAskPct: 55,
  /** Mag 7 strike distance window, % out of the money. */
  stockOtm: { min: 1, max: 2 },
  lookbackMin: 20,
  /** ET minutes-of-day: entries allowed from 9:35 until 15:30. */
  openMin: 9 * 60 + 35,
  closeMin: 15 * 60 + 30,
  /** Mag 7 dead zone: no $10 runner entered 1–2 PM ET in either study window. */
  stockDeadZone: { from: 13 * 60, to: 14 * 60 },
} as const;

export type RunnerFlowRow = {
  ticker: string;
  premium: number;
  option_type: string;
  expiry: string;
  strike: number;
  alerted_at: string;
  fill_price?: number;
  trade_count?: number;
  ask_pct?: number;
  underlying_price?: number;
};

export type RunnerCandidate = {
  underlying: RunnerUnderlying;
  occ: string;
  side: "C" | "P";
  strike: number;
  expiry: string;
  entry_price: number;
  flow_premium: number;
  prints: number;
  otm_pct: number | null;
  first_print_at: string;
  last_print_at: string;
};

const pad = (n: number, w: number) => String(n).padStart(w, "0");

/** OCC symbol, e.g. O:SPXW261221C07300000 / O:TSLA261224P00380000. */
export function runnerOcc(underlying: RunnerUnderlying, expiry: string, side: "C" | "P", strike: number): string {
  const root = underlying === "SPX" ? "SPXW" : underlying;
  const [y, m, d] = expiry.split("-");
  return `O:${root}${y.slice(2)}${m}${d}${side}${pad(Math.round(strike * 1000), 8)}`;
}

export function underlyingOf(flowTicker: string): RunnerUnderlying | null {
  const t = flowTicker.toUpperCase();
  if (t === "SPX" || t === "SPXW") return "SPX";
  if (t === "TSLA" || t === "META") return t;
  return null;
}

function sideOf(optionType: string): "C" | "P" | null {
  const t = optionType.trim().toUpperCase();
  if (t.startsWith("C")) return "C";
  if (t.startsWith("P")) return "P";
  return null;
}

/** % out of the money (positive = OTM, negative = ITM). */
export function otmPct(side: "C" | "P", strike: number, spot: number): number {
  return ((strike - spot) / spot) * 100 * (side === "C" ? 1 : -1);
}

export function etMinutesOfDay(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/** Contracts that qualify right now. `spots` = live underlying price; `today` = ET session date. */
export function detectRunners(
  rows: RunnerFlowRow[],
  ctx: { today: string; nowMs: number; spots: Partial<Record<RunnerUnderlying, number>> }
): RunnerCandidate[] {
  const nowMin = etMinutesOfDay(ctx.nowMs);
  if (nowMin < RUNNER_RULES.openMin || nowMin > RUNNER_RULES.closeMin) return [];
  const cutoff = ctx.nowMs - RUNNER_RULES.lookbackMin * 60_000;

  type Agg = { u: RunnerUnderlying; side: "C" | "P"; strike: number; premium: number; prints: number; askW: number; askP: number; last: number; lastPx: number; first: number; spot?: number };
  const byOcc = new Map<string, Agg>();
  for (const r of rows) {
    const u = underlyingOf(r.ticker);
    const side = sideOf(r.option_type ?? "");
    if (!u || !side || r.expiry !== ctx.today) continue;
    const t = Date.parse(r.alerted_at);
    if (!Number.isFinite(t) || t < cutoff || t > ctx.nowMs + 60_000) continue;
    const px = Number(r.fill_price);
    if (!Number.isFinite(px) || px <= 0) continue;
    const strike = Number(r.strike);
    if (!Number.isFinite(strike) || strike <= 0) continue;
    const occ = runnerOcc(u, r.expiry, side, strike);
    const a = byOcc.get(occ) ?? { u, side, strike, premium: 0, prints: 0, askW: 0, askP: 0, last: 0, lastPx: px, first: t };
    const prem = Math.max(0, Number(r.premium) || 0);
    a.premium += prem;
    a.prints += Math.max(1, Number(r.trade_count) || 1);
    if (r.ask_pct != null && Number.isFinite(r.ask_pct)) {
      a.askW += prem;
      a.askP += prem * Number(r.ask_pct);
    }
    if (t >= a.last) {
      a.last = t;
      a.lastPx = px;
      if (r.underlying_price && r.underlying_price > 0) a.spot = r.underlying_price;
    }
    a.first = Math.min(a.first, t);
    byOcc.set(occ, a);
  }

  const out: RunnerCandidate[] = [];
  for (const [occ, a] of byOcc) {
    const entry = a.lastPx;
    if (entry < RUNNER_RULES.minEntry || entry > RUNNER_RULES.maxEntry) continue;
    if (a.prints < RUNNER_RULES.minPrints) continue;
    const isSpx = a.u === "SPX";
    if (a.premium < RUNNER_RULES.minPremium[isSpx ? "SPX" : "STOCK"]) continue;
    if (a.askW > 0 && a.askP / a.askW < RUNNER_RULES.minAskPct) continue;
    const spot = ctx.spots[a.u] ?? a.spot;
    const otm = spot && spot > 0 ? otmPct(a.side, a.strike, spot) : null;
    if (!isSpx) {
      if (otm == null || otm < RUNNER_RULES.stockOtm.min || otm > RUNNER_RULES.stockOtm.max) continue;
      if (nowMin >= RUNNER_RULES.stockDeadZone.from && nowMin < RUNNER_RULES.stockDeadZone.to) continue;
    }
    out.push({
      underlying: a.u,
      occ,
      side: a.side,
      strike: a.strike,
      expiry: ctx.today,
      entry_price: Number(entry.toFixed(2)),
      flow_premium: Math.round(a.premium),
      prints: a.prints,
      otm_pct: otm == null ? null : Number(otm.toFixed(2)),
      first_print_at: new Date(a.first).toISOString(),
      last_print_at: new Date(a.last).toISOString(),
    });
  }
  return out.sort((x, y) => y.flow_premium - x.flow_premium);
}

export type RunnerStatus = "RUNNING" | "TRIPLED" | "HIT_10" | "DEAD" | "CLOSED";

export function runnerStatus(a: { entry_price: number; peak_price: number | null; last_price: number | null; graded: boolean }): RunnerStatus {
  const peak = a.peak_price ?? a.entry_price;
  if (peak >= 10) return "HIT_10";
  if (peak >= a.entry_price * 3) return "TRIPLED";
  if (a.graded) return (a.last_price ?? 0) < 0.1 ? "DEAD" : "CLOSED";
  return "RUNNING";
}

export type RunnerStatsInput = { underlying: string; entry_price: number; peak_price: number | null; graded: boolean };

export function runnerStats(rows: RunnerStatsInput[]) {
  const graded = rows.filter((r) => r.graded);
  const hit10 = graded.filter((r) => (r.peak_price ?? 0) >= 10).length;
  const x3 = graded.filter((r) => (r.peak_price ?? 0) >= r.entry_price * 3).length;
  const spx = graded.filter((r) => r.underlying === "SPX");
  return {
    graded: graded.length,
    hit10,
    tripled: x3,
    hit10_rate: graded.length ? hit10 / graded.length : null,
    tripled_rate: graded.length ? x3 / graded.length : null,
    spx_graded: spx.length,
    spx_hit10_rate: spx.length ? spx.filter((r) => (r.peak_price ?? 0) >= 10).length / spx.length : null,
  };
}

/** pg returns DATE columns as JS Date objects (UTC midnight), not "YYYY-MM-DD" strings. */
export function sessionYmd(d: unknown): string {
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  return String(d).slice(0, 10);
}
