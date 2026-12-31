import { computeBeadRailGexWalls, type GexWalls } from "@/lib/providers/gex-wall-levels";
import { buildWallHistorySample } from "./vector-wall-sample";
import type { WallHistorySample } from "./vector-wall-history";
import { VECTOR_WALL_NODES_PER_SIDE } from "./vector-bar-timeframes";

/**
 * Historical intraday GEX reconstruction — the honest way to get DENSE wall rails
 * for a PAST session without a live recorder, and without fabricating anything.
 *
 * Insight: dealer gamma-exposure per strike over a session is a function of the
 * options chain (strike, expiry, OI, IV — ~constant intraday, EOD snapshot) and
 * the INTRADAY SPOT PATH. Gamma is closed-form (Black-Scholes); as real observed
 * spot moves minute-to-minute, each strike's gamma — and thus the GEX walls —
 * shift. So a real dense rail reconstructs from {chain snapshot} × {real spot
 * bars}, both of which Polygon serves for any past date. No per-minute per-strike
 * greek history is needed (UW/Polygon don't expose that); we recompute gamma
 * along the true price path.
 *
 * Pure + dependency-light (no network, no Date.now — `sessionYmd` is passed in),
 * so the whole reconstruction is deterministic and unit-testable. The network
 * fetch (chain + underlying bars) lives in the server wrapper that calls this.
 *
 * Honesty: OI and IV are the EOD snapshot (they barely move intraday relative to
 * the spot-driven gamma shift); the rail is labeled a reconstruction, and gamma
 * is standard BSM, not invented numbers.
 */

const INV_SQRT_2PI = 0.3989422804014327;
function normPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

export type ReconstructContract = {
  strike: number;
  /** YYYY-MM-DD */
  expiry: string;
  openInterest: number;
  /** Contracts traded TODAY (Polygon snapshot day.volume) — the live positioning delta. OI is
   *  published once pre-market and never moves intraday, so OI-only strength means a wall can
   *  mathematically NEVER be born mid-session (member-caught: "every bead origin is traced to the
   *  day's opening"). Today's volume is the standard intraday proxy for positioning being built
   *  RIGHT NOW — a strike printing heavy volume at 1pm becomes a wall at 1pm. Optional: absent →
   *  0 (reconstruction fixtures, older callers). */
  dayVolume?: number;
  iv: number;
  type: "call" | "put";
};

export type SpotSample = { time: number; spot: number };

/**
 * UTC offset (whole hours, negative) America/New_York observes on `dateYmd` — -4 under EDT,
 * -5 under EST. Read at noon UTC on that calendar date, safely past the 2 AM local DST
 * transition, so the one date-dependent read never straddles the flip itself.
 *
 * Duplicated from `vector-expected-move-atm.ts`/`discord-eod-recap.ts` ON PURPOSE: this module's
 * own header says it is "Pure + dependency-light (no network, no Date.now)" specifically so the
 * reconstruction stays deterministic and unit-testable without a provider import — importing a
 * sibling here for a five-line pure function would be exactly the needless coupling that header
 * exists to avoid (same reasoning `gex-depth.ts` gives for duplicating `normCdf` rather than
 * importing it from `polygon-options-gex.ts`).
 */
const offsets = new Map<string, number>();
function etUtcOffsetHours(dateYmd: string): number {
  // Building an Intl formatter costs tens of microseconds, and the heatmap asks once per contract
  // per time column. Uncached, one busy chain held the worker's only thread for 20 s and more.
  const known = offsets.get(dateYmd);
  if (known != null) return known;
  const hours = readEtUtcOffsetHours(dateYmd);
  if (offsets.size > 2_000) offsets.clear();
  offsets.set(dateYmd, hours);
  return hours;
}
function readEtUtcOffsetHours(dateYmd: string): number {
  const noonUtc = new Date(`${dateYmd}T12:00:00.000Z`);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    timeZoneName: "shortOffset",
  }).formatToParts(noonUtc);
  const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
  const match = raw.match(/GMT([+-]\d+)/);
  return match ? Number(match[1]) : -5;
}

/**
 * ACT/365 years from a session date (09:30 ET open) to an expiry (16:00 ET close), both
 * YYYY-MM-DD, floored at a tiny epsilon.
 *
 * BUG FIX (round 469): this used hardcoded "T20:00:00Z" (16:00 ET close) / "T13:30:00Z" (09:30 ET
 * open) — correct ONLY under EDT (UTC-4). Under EST (UTC-5) each is off by a real hour: 16:00 ET
 * is 21:00 UTC, not 20:00Z, and 09:30 ET is 14:30 UTC, not 13:30Z. Same bug SHAPE already fixed in
 * this exact codebase for the identical close/open anchors — `marketCloseMs`
 * (vector-expected-move-atm.ts, "was a hardcoded T20:00:00Z... under EST, 4:00 PM ET is 21:00
 * UTC") and `sessionOpenMs` (discord-eod-recap.ts, "was a hardcoded T13:30:00.000Z... under EST,
 * 9:30 AM ET is 14:30 UTC") — this module reimplemented the same two anchors independently and
 * never inherited either fix.
 *
 * WHEN IT BITES: `expiry` and `sessionYmd` are usually on the SAME side of a DST transition, and
 * then the 1-hour bias at each anchor cancels exactly in the (exp − now) difference — which is
 * why this stayed invisible on every ordinary same-regime reconstruction. It does NOT cancel when
 * the two dates straddle a DST flip (Nov 1 / Mar 8, 2026): a session reconstructed in late October
 * (EDT) against a November weekly/monthly expiry (EST) silently loses a real hour of time-to-
 * expiry. Measured: `sessionYmd="2026-10-26"`, `expiry="2026-11-06"` — the hardcoded anchors give
 * 11.2708d instead of the real 11.3125d (a 0.37% relative T error at this 11-day horizon; the
 * error is a FIXED 1 hour regardless of DTE, so it grows proportionally larger — and the gamma
 * this feeds correspondingly more sensitive via the 1/√T term — the shorter the remaining time,
 * i.e. exactly the near-dated weekly reconstructions this feature is most often used for).
 */
export function yearsToExpiry(expiry: string, sessionYmd: string): number {
  const expUtcHour = String(16 - etUtcOffsetHours(expiry)).padStart(2, "0");
  const exp = Date.parse(`${expiry}T${expUtcHour}:00:00.000Z`); // 16:00 ET close, DST-correct
  const sessUtcHour = String(9 - etUtcOffsetHours(sessionYmd)).padStart(2, "0");
  const now = Date.parse(`${sessionYmd}T${sessUtcHour}:30:00.000Z`); // 09:30 ET open, DST-correct
  if (!Number.isFinite(exp) || !Number.isFinite(now)) return 0;
  return Math.max((exp - now) / (365 * 86_400_000), 1 / (365 * 24 * 60)); // ≥ ~1 minute
}

/** Black-Scholes gamma per share (r=q=0): φ(d1) / (S·σ·√T). */
export function gammaPerShare(spot: number, strike: number, t: number, sigma: number): number {
  if (!(spot > 0) || !(strike > 0) || !(t > 0) || !(sigma > 0)) return 0;
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + 0.5 * sigma * sigma * t) / (sigma * sqrtT);
  return normPdf(d1) / (spot * sigma * sqrtT);
}

/**
 * Net dealer GEX by strike at a given spot: Σ sign · γ · OI · 100 · S² · 0.01,
 * calls +, puts − (same convention as the live Polygon GEX engine). Returns a
 * Map<strike, netGex> ready for computeGexWalls.
 */
export function gexLadderAtSpot(
  contracts: readonly ReconstructContract[],
  spot: number,
  sessionYmd: string,
  opts?: {
    /** Blend TODAY's traded volume into positioning (OI + dayVolume). LIVE paths only — the
     *  reconstruction back-projects one end-of-fetch chain across the whole session, and giving
     *  morning buckets the afternoon's cumulative volume would fabricate walls that did not exist
     *  yet. Live per-expiry walls read the chain at THIS moment, so the blend is point-in-time
     *  honest there — and it is what lets a wall be BORN mid-session (see dayVolume). */
    volumeAdjusted?: boolean;
  }
): Map<number, number> {
  const ladder = new Map<number, number>();
  if (!(spot > 0)) return ladder;
  const volAdj = opts?.volumeAdjusted === true;
  // A chain has thousands of contracts but only a few expiries.
  const years = new Map<string, number>();
  for (const c of contracts) {
    const positioning = c.openInterest + (volAdj ? Math.max(0, c.dayVolume ?? 0) : 0);
    if (!(positioning > 0) || !(c.iv > 0)) continue;
    let t = years.get(c.expiry);
    if (t == null) {
      t = yearsToExpiry(c.expiry, sessionYmd);
      years.set(c.expiry, t);
    }
    const g = gammaPerShare(spot, c.strike, t, c.iv);
    if (g <= 0) continue;
    const gex = (c.type === "call" ? 1 : -1) * g * positioning * 100 * spot * spot * 0.01;
    ladder.set(c.strike, (ladder.get(c.strike) ?? 0) + gex);
  }
  return ladder;
}

/**
 * Reconstruct a dense wall-history rail for a session: for each spot sample,
 * recompute the GEX ladder along the real price path and derive the walls.
 * Returns byte-compatible WallHistorySample[] the chart already renders.
 */
export function reconstructGexRail(
  contracts: readonly ReconstructContract[],
  spotSamples: readonly SpotSample[],
  sessionYmd: string
): WallHistorySample[] {
  const out: WallHistorySample[] = [];
  for (const { time, spot } of spotSamples) {
    const ladder = gexLadderAtSpot(contracts, spot, sessionYmd);
    if (ladder.size === 0) continue;
    const walls: GexWalls = computeBeadRailGexWalls(ladder, { maxPerSide: VECTOR_WALL_NODES_PER_SIDE });
    const sample = buildWallHistorySample({
      time,
      gexWalls: walls,
      gammaFlip: gammaFlipFromLadder(ladder, spot),
      vexWalls: null,
      vexFlip: null,
    });
    if (sample) out.push(sample);
  }
  return out;
}

/**
 * Strike×time GEX surface (task #14 — the positioning heatmap behind the candles).
 *
 * Same physics as `reconstructGexRail`, but instead of collapsing each spot's ladder
 * to its top walls, it KEEPS the full per-strike net GEX and stacks the ladders into a
 * dense matrix — one column per time sample, one row per strike. That grid is the raw
 * material a heatmap renders: colour = signed intensity (call-dominated + vs put-dominated
 * −), so a member sees the whole gamma wall structure migrate through the session, not
 * just the single strongest bead. `reconstructGexRail` answers "where is the wall now";
 * this answers "where is ALL the dealer gamma, and how is it moving".
 *
 * The strike axis is capped to the `maxStrikes` heaviest strikes (by peak |GEX| across the
 * session) so the grid stays bounded on a wide chain, then sorted ascending for the y axis.
 * Cells are signed net GEX; `maxAbs` is the normaliser the renderer scales colour against.
 */
export type GexHeatmapGrid = {
  /** Time buckets (unix seconds), ascending — the x axis, aligned to spot samples. */
  times: number[];
  /** Strike rows, ascending — the y axis (union of significant strikes, capped). */
  strikes: number[];
  /** cells[timeIndex][strikeIndex] = signed net dealer GEX (+ call, − put); 0 where absent. */
  cells: number[][];
  /** Max |cell| across the grid — colour-intensity normaliser (0 when the grid is empty). */
  maxAbs: number;
  /** Spot sample cadence in seconds (60 = 1m, 300 = 5m). */
  bucketSec?: number;
  /** When true, the last time column used volume-adjusted positioning (live column only). */
  volumeAdjustedLastColumn?: boolean;
  /** Live spot at grid build — y-axis band centers on this strike. */
  spot?: number;
};

export type ReconstructHeatmapOptions = {
  maxStrikes?: number;
  /** Live right-edge column only — matches volume-aware wall births without back-projecting volume. */
  volumeAdjustLastColumn?: boolean;
  bucketSec?: number;
  /** Pin strike rows within this % band of spot before filling with peak-|GEX| strikes. */
  spotBandPct?: number;
};

/**
 * Select strike axis: always include near-spot band (heaviest |GEX| first), then fill any
 * remaining room with the next-heaviest |GEX| rows outside the band — never exceeding `maxStrikes`.
 *
 * BUG FIX (round 479): the near-spot band loop used to add every strike inside `spotBandPct` of
 * spot with NO cap check, so on a tight-increment chain (SPX weeklies run $5, sometimes finer,
 * near the money) a 4% band around spot can itself contain more than `maxStrikes` strikes —
 * confirmed live-shaped: spot 7500, $2 strike spacing, 4% band (±300) yields 301 candidate
 * strikes, all of which this loop added regardless of the 80-strike cap the caller
 * (`vector-gex-heatmap-server.ts`) passes specifically to keep `reconstructGexHeatmapGrid`'s own
 * documented promise ("the grid stays bounded on a wide chain"). The second loop below can only
 * ever SHRINK toward the cap by breaking early — it can never remove strikes the first loop
 * already over-added — so the cap was silently inert on exactly the dense chains it exists to
 * bound. Blast radius: `reconstructGexHeatmapGrid`'s `strikes`/`cells` axes (the Vector GEX
 * heatmap payload cached + served to the client) could carry 3-4x the intended row count on a
 * tight-strike underlying, bloating the cached payload and the client-side render without any
 * correctness benefit (the extra rows are still band-membership, just unnecessarily many of them).
 *
 * Fix: cap the band loop the same way the fallback loop already does. `ranked` is sorted by |GEX|
 * descending, so capping this loop still keeps "near-spot band, heaviest-first" — it only stops
 * adding once the strike axis is full, the same discipline the second loop uses for off-band fill.
 */
export function selectHeatmapStrikes(
  peakAbsByStrike: ReadonlyMap<number, number>,
  maxStrikes: number,
  spot?: number,
  spotBandPct = 0.04
): number[] {
  if (peakAbsByStrike.size === 0) return [];
  const ranked = [...peakAbsByStrike.entries()].sort((a, b) => b[1] - a[1]);
  const selected = new Set<number>();

  if (spot != null && spot > 0 && spotBandPct > 0) {
    for (const [strike] of ranked) {
      if (selected.size >= maxStrikes) break;
      if (Math.abs(strike - spot) / spot <= spotBandPct) selected.add(strike);
    }
  }

  for (const [strike] of ranked) {
    if (selected.size >= maxStrikes) break;
    selected.add(strike);
  }

  return [...selected].sort((a, b) => a - b);
}

export function reconstructGexHeatmapGrid(
  contracts: readonly ReconstructContract[],
  spotSamples: readonly SpotSample[],
  sessionYmd: string,
  maxStrikesOrOpts: number | ReconstructHeatmapOptions = 80
): GexHeatmapGrid {
  const opts: ReconstructHeatmapOptions =
    typeof maxStrikesOrOpts === "number" ? { maxStrikes: maxStrikesOrOpts } : maxStrikesOrOpts;
  const maxStrikes = opts.maxStrikes ?? 80;
  const volumeAdjustLast = opts.volumeAdjustLastColumn === true;
  const spotBandPct = opts.spotBandPct ?? 0.04;

  const ladders: Array<{ time: number; ladder: Map<number, number> }> = [];
  const peakAbsByStrike = new Map<number, number>();
  const sampleCount = spotSamples.length;
  let latestSpot = spotSamples[sampleCount - 1]?.spot;
  for (let i = 0; i < sampleCount; i++) {
    const { time, spot } = spotSamples[i]!;
    const isLast = i === sampleCount - 1;
    const ladder = gexLadderAtSpot(contracts, spot, sessionYmd, {
      volumeAdjusted: volumeAdjustLast && isLast,
    });
    if (ladder.size === 0) continue;
    ladders.push({ time, ladder });
    for (const [k, v] of ladder) {
      const a = Math.abs(v);
      if (a > (peakAbsByStrike.get(k) ?? 0)) peakAbsByStrike.set(k, a);
    }
  }

  const strikes = selectHeatmapStrikes(peakAbsByStrike, maxStrikes, latestSpot, spotBandPct);
  const strikeIndex = new Map(strikes.map((k, i) => [k, i]));

  // Pass 2: stack each ladder into a dense signed column, keyed to the capped strike axis.
  const times: number[] = [];
  const cells: number[][] = [];
  let maxAbs = 0;
  for (const { time, ladder } of ladders) {
    const row = new Array<number>(strikes.length).fill(0);
    for (const [k, v] of ladder) {
      const si = strikeIndex.get(k);
      if (si === undefined) continue; // strike dropped by the axis cap
      row[si] = v;
      const a = Math.abs(v);
      if (a > maxAbs) maxAbs = a;
    }
    times.push(time);
    cells.push(row);
  }

  return {
    times,
    strikes,
    cells,
    maxAbs,
    bucketSec: opts.bucketSec,
    volumeAdjustedLastColumn: volumeAdjustLast && cells.length > 0,
    spot: latestSpot,
  };
}

/**
 * Gamma flip — the strike nearest spot where cumulative net GEX (summed low→high)
 * crosses zero. Approximate but honest: it's the boundary between the net-short
 * and net-long gamma regions of the reconstructed ladder.
 */
export function gammaFlipFromLadder(ladder: Map<number, number>, spot: number): number | null {
  const strikes = [...ladder.keys()].sort((a, b) => a - b);
  if (strikes.length < 2) return null;
  // Collect EVERY interpolated zero-crossing where the cumulative net GEX (summed low→high) turns
  // from ≤0 to >0 — the boundary from the net-short to the net-long gamma region — then return the
  // crossing NEAREST spot.
  //
  // WHY nearest-spot and not the first crossing: a wide horizon ladder can carry a spurious
  // deep-OTM zero-crossing far below spot (thin, noisy far-strike OI can tip the running sum
  // positive for a strike or two before the real structure near spot). Returning the FIRST crossing
  // from the bottom pinned the flip down there — observed live on SPX with spot 7,575: weekly flip
  // 5,991 and 0DTE flip 5,400, ~20-30% below spot, even though the call/put walls were correctly at
  // 7,575 / 7,465. The gamma flip is the zero-gamma regime boundary around the CURRENT price, so the
  // crossing nearest spot is both the desk convention and this function's long-documented intent.
  const crossings: number[] = [];
  let cum = 0;
  let prevStrike = strikes[0]!;
  let prevCum = 0;
  for (const k of strikes) {
    cum += ladder.get(k) ?? 0;
    if (prevCum <= 0 && cum > 0) {
      // linear interp of the zero-crossing between prevStrike and k
      const frac = prevCum === cum ? 0 : -prevCum / (cum - prevCum);
      crossings.push(prevStrike + frac * (k - prevStrike));
    }
    prevStrike = k;
    prevCum = cum;
  }
  // No sign change anywhere → no honest flip on this ladder; return null rather than guess.
  if (crossings.length === 0) return null;
  // PLAUSIBILITY BAND: a "flip" 20% away from spot is not an actionable regime boundary — it is a
  // thin-far-strike artifact of the banded chain snapshot. Caught live (DTE grind, 2026-07-13):
  // SPX weekly banner showed flip 5,996 with spot 7,522 (−20%) while the API — same code, one chain
  // cache refresh later — showed 7,995: the band edge flapped which crossings even existed, and when
  // the near-spot crossing vanished, nearest-spot happily returned the deep-OTM artifact. A crossing
  // beyond ±FLIP_MAX_DIST_PCT of spot is rejected; if none survive, return null so callers fall back
  // to the blended flip instead of narrating a fantasy level to members.
  const FLIP_MAX_DIST_PCT = 0.12;
  const plausible = crossings.filter((c) => Math.abs(c - spot) <= spot * FLIP_MAX_DIST_PCT);
  if (plausible.length === 0) return null;
  return plausible.reduce((best, c) => (Math.abs(c - spot) < Math.abs(best - spot) ? c : best));
}
