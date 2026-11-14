"use client";

import { clsx } from "clsx";
import type { DeckStatus, TerminalPlay } from "./types";

/**
 * Pure zone-label logic for the progress gauge, extracted so the WATCH/SKIP framing can be unit
 * tested without rendering the component (see legacy-play-geometry.test.ts).
 *
 * `progress` is computed unconditionally by `overlayLegacyQuotes` for every status — WATCH/SKIP
 * included — because the stock-vs-[stop,target] gauge is legitimately useful context even before
 * a position exists. But the two EXTREME-zone labels ("cut the position" / "take profit") are
 * live-position command language: they instruct closing or trimming a trade. That instruction is
 * only correct once a position actually exists to act on (OPEN/HOLD/TRIM/CLOSED). For a WATCH or
 * SKIP play there is no open position — the stock merely sits beyond where a hypothetical entry's
 * stop/target band would put it — so those two branches are reworded to describe the setup's own
 * standing instead of issuing a trade instruction. The three middle-zone labels describe the gauge
 * itself, not an action, so they apply unchanged regardless of status.
 */
/**
 * Signed 2dp dollar distance, e.g. "+1.23" / "-0.45" / "0.00" — never a self-contradictory
 * "-0.00".
 *
 * BUG FIX (2026-11-14): this call site used to build its "+"/"" prefix off the RAW signed
 * `dollars`/`pct` value (`dollars >= 0 ? "+" : ""`) and hand that same raw value to a separate
 * `toFixed()` call. Native `toFixed` preserves the original sign even when the rounded
 * magnitude is exactly zero (`(-0.0003).toFixed(2) === "-0.00"`), and this is a genuine,
 * frequently-reachable case here: `distStop.dollars`/`distTarget.dollars` are `stop - spot` /
 * `target - spot` against a live, continuously-moving stock price, so spot regularly drifts to
 * within a fraction of a cent of a round stop/target level (e.g. stop $190.00, spot $190.0003)
 * — rendering the stop/target distance as the self-contradictory "(-0.00 / -0.0%)" instead of
 * "(0.00 / 0.0%)". Same bug class already fixed elsewhere this session (fmtPct/fmtSurprisePct/
 * Vector's pctDist, PRs #7924/#7930): round the MAGNITUDE first, then reapply `Math.sign`, so a
 * value whose magnitude rounds to 0 produces `+0`/`-0`, and the `rounded > 0 ? "+" : ""` prefix
 * check is false for both (confirmed: `(-0).toFixed(2) === "0.00"`).
 */
export function signedDistanceDollars(n: number): string {
  const rounded = Math.sign(n) * (Math.round(Math.abs(n) * 100) / 100);
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(2)}`;
}

/**
 * Rounds a signed value to 1dp and reapplies the true sign — a magnitude that rounds to zero
 * collapses onto a signless 0 rather than preserving `toFixed`'s original-sign quirk. Unit-less
 * on purpose (percent, R-multiple, dollars — any 1dp-displayed signed metric) and exported (not
 * just inlined into `signedDistancePct` below) so a caller that needs to derive a bull/bear TONE
 * from the exact same value its text is built from can do so without re-deriving sign from the
 * raw, pre-rounded number — the round-569/570 Meridian/admin/command-deck audit's recurring
 * finding: a tone ternary reading the raw sign while the adjacent text truncates via `.toFixed()`
 * produces a self-contradictory colored "-0.0%"/"+0.0%" (or "-0.0R") for any value whose rounded
 * magnitude is exactly zero. See `PlayTerminal.tsx`'s `ManagePanel`/`PnlPanel` and
 * `CommandDeck.tsx`'s session P&L cockpit, which both import this to keep text and tone in
 * lockstep.
 */
export function roundedSigned1dp(n: number): number {
  return Math.sign(n) * (Math.round(Math.abs(n) * 10) / 10);
}

/** Signed 1dp percent distance, e.g. "+1.2%" / "-0.5%" / "0.0%" — never a self-contradictory "-0.0%". */
export function signedDistancePct(n: number): string {
  const rounded = roundedSigned1dp(n);
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}%`;
}

export function legacyZoneLabel(progress: number | null | undefined, status: DeckStatus): string | null {
  if (progress == null) return null;
  const hasLivePosition = status !== "WATCH" && status !== "SKIP";
  if (progress <= 0) {
    return hasLivePosition ? "below stop — cut the position" : "already below stop — would be invalidated";
  }
  if (progress >= 1) {
    return hasLivePosition ? "at/above target — take profit" : "already at/above target before entry";
  }
  if (progress < 0.3) return "near stop — elevated risk";
  if (progress > 0.7) return "nearing target — watch for exit";
  return "mid-range — hold per plan";
}

/** Legacy entry geometry — structured levels + live stock-price progress track. */
export function LegacyManageGeometry({ play }: { play: TerminalPlay }) {
  const target = play.targetLevel ? parseFloat(play.targetLevel.replace(/[^0-9.]/g, "")) : null;
  const stop = play.stopLevel ? parseFloat(play.stopLevel.replace(/[^0-9.]/g, "")) : null;
  const spot = play.stockPrice;

  const distTarget =
    spot != null && target != null && Number.isFinite(target) && spot > 0
      ? { pct: ((target - spot) / spot) * 100, dollars: target - spot }
      : null;
  const distStop =
    spot != null && stop != null && Number.isFinite(stop) && spot > 0
      ? { pct: ((stop - spot) / spot) * 100, dollars: stop - spot }
      : null;

  const entryNums = play.entryRange?.match(/[\d.]+/g)?.map(Number).filter(Number.isFinite) ?? [];
  const entryMid =
    entryNums.length >= 2
      ? (entryNums[0]! + entryNums[entryNums.length - 1]!) / 2
      : entryNums.length === 1
        ? entryNums[0]!
        : null;
  const isLong = play.direction === "LONG";
  const entryFrac =
    stop != null && target != null && target !== stop && entryMid != null
      ? isLong
        ? Math.max(0, Math.min(1, (entryMid - stop) / (target - stop)))
        : Math.max(0, Math.min(1, (stop - entryMid) / (stop - target)))
      : null;

  const zoneLabel = spot != null ? legacyZoneLabel(play.progress, play.status) : null;

  return (
    <>
      {(play.entryRange || play.targetLevel || play.stopLevel) && (
        <div className="nh-deck-grid" style={{ marginBottom: 8 }}>
          {play.stopLevel && (
            <div>
              <span className="k">Stop</span>
              <span className="v nh-deck-neg">
                {play.stopLevel}
                {distStop && (
                  <span className="nh-deck-dist">
                    {" "}
                    ({signedDistanceDollars(distStop.dollars)} / {signedDistancePct(distStop.pct)})
                  </span>
                )}
              </span>
            </div>
          )}
          {play.entryRange && (
            <div>
              <span className="k">Entry zone</span>
              <span className="v">{play.entryRange}</span>
            </div>
          )}
          {play.targetLevel && (
            <div>
              <span className="k">Target</span>
              <span className="v nh-deck-pos">
                {play.targetLevel}
                {distTarget && (
                  <span className="nh-deck-dist">
                    {" "}
                    ({signedDistanceDollars(distTarget.dollars)} / {signedDistancePct(distTarget.pct)})
                  </span>
                )}
              </span>
            </div>
          )}
        </div>
      )}
      {play.progress != null && (
        <>
          <div className="nh-deck-track">
            <span className="lo">STOP</span>
            <span className="hi">TARGET</span>
            {entryFrac != null && (
              <span
                className="nh-deck-entry-zone"
                style={{ left: `${Math.round(entryFrac * 100)}%` }}
                title="Entry zone midpoint"
              />
            )}
            <span className="mk" style={{ left: `${Math.round(play.progress * 100)}%` }} />
          </div>
          <div className="nh-deck-recnote">
            {spot != null ? `${play.ticker} $${spot.toFixed(2)} — ` : ""}
            {zoneLabel ?? "stock position vs your stop and target levels."}
          </div>
        </>
      )}
    </>
  );
}
