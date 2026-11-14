"use client";

import { clsx } from "clsx";
import { VectorBoardMeter } from "@/features/nighthawk/components/VectorBoardMeter";
import type { VectorBoardScorecard as ScorecardData } from "@/features/nighthawk/lib/vector-board-row-utils";

function fmtSigned(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  // BUG FIX (round 544): `v >= 0` is TRUE for `-0` (`Object.is(-0, 0)` is false, but
  // `-0 >= 0` is true in JS), so a value that is -0 — the real, reachable output of
  // vectorBoardScorecard()'s own `Math.sign(avg) * Math.round(Math.abs(avg))` when a
  // genuinely negative average's magnitude rounds to exactly 0 (e.g. avg = -0.3) —
  // got a spurious "+" prefix here: "+0%" for a session whose net premium was actually
  // negative. `${v}%` alone is already safe (`-0` stringifies as "0", no stray minus),
  // so the fix is just the prefix check: `v > 0` (strict) is false for both +0 and -0,
  // matching the established pattern (LegacyMacroStrip.tsx, #7931 et al.) of never
  // asserting a direction the displayed digits don't support.
  return `${v > 0 ? "+" : ""}${v}%`;
}

function meterFromPct(pct: number | null, label: string) {
  if (pct == null) return null;
  const tone = pct >= 50 ? "up" : pct >= 25 ? "flat" : "down";
  return {
    valueLabel: label,
    fillPct: Math.max(0, Math.min(100, pct)),
    caption: `${pct}%`,
    tone: tone as "up" | "down" | "flat",
  };
}

export function VectorBoardScorecard({ data, sessionLabel }: { data: ScorecardData; sessionLabel: string }) {
  const meters = [
    { key: "floor", label: "Winners floor", meter: meterFromPct(data.winnersFloorPct, "Open winners") },
    { key: "pipeline", label: "Runner pipeline", meter: meterFromPct(data.runnerPipelinePct, "Open runners") },
    {
      key: "giveback",
      label: "Avg giveback",
      meter:
        data.avgGivebackPct != null
          ? {
              valueLabel: `${data.avgGivebackPct}%`,
              fillPct: Math.max(0, Math.min(100, data.avgGivebackPct)),
              caption: "from peak",
              tone: data.avgGivebackPct > 25 ? ("down" as const) : ("flat" as const),
            }
          : null,
    },
  ];

  return (
    <section className="vector-board-scorecard" aria-label="Session scorecard">
      <div className="vector-board-scorecard-head">
        <span className="vector-board-scorecard-title">{sessionLabel}</span>
        <span className="vector-board-scorecard-meta tabular-nums">
          {data.total} picks · {data.winners} winners · {data.runners} runners · {data.closed} closed
        </span>
        {data.hitRate != null ? (
          <span className="vector-board-scorecard-meta tabular-nums">Hit rate {data.hitRate}%</span>
        ) : null}
        {data.netPremiumPct != null ? (
          <span
            className={clsx(
              "vector-board-scorecard-net tabular-nums",
              data.netPremiumPct > 0 && "is-up",
              data.netPremiumPct < 0 && "is-down"
            )}
          >
            Net premium {fmtSigned(data.netPremiumPct)}
          </span>
        ) : null}
        {data.bestPick ? (
          <span className="vector-board-scorecard-best">
            Best: <strong>{data.bestPick.ticker}</strong> {fmtSigned(data.bestPick.premiumPct)}
          </span>
        ) : null}
      </div>
      <div className="vector-board-scorecard-meters">
        {meters.map(({ key, label, meter }) => (
          <div key={key} className="vector-board-scorecard-meter">
            <span className="vector-board-scorecard-meter-label">{label}</span>
            <VectorBoardMeter meter={meter} compact />
          </div>
        ))}
      </div>
    </section>
  );
}
