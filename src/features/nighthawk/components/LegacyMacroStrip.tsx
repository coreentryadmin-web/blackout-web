"use client";

import type { LegacyMacroContext } from "@/features/nighthawk/lib/legacy-macro-types";

/**
 * Round the MAGNITUDE to 2dp then reapply the sign (BUG FIX) — plain `Math.round(n*100)/100`
 * ties toward +Infinity on a signed value, and a raw `n >= 0 ? "+" : ""` prefix check on the
 * UNROUNDED value lets the rounded number's own sign (via `toFixed`, which preserves it even
 * on a value that rounds to exactly 0) assert a direction the displayed digits contradict —
 * same bug class as `fmtSurprisePct` in meridian-earnings-analytics-core.ts. A real, plausible
 * overnight SPX gap of -0.003 pts (immaterial noise, not a real gap) rendered "SPX gap -0.00
 * (-0.00%)" — negative sign on a value a trader reads as flat. `Math.sign(n) * Math.round(...)`
 * on a magnitude that rounds to 0 yields a `-0`/`+0` that `(±0).toFixed(2)` renders as a bare
 * "0.00" with no stray minus (verified: `(-0).toFixed(2) === "0.00"`), and `rounded > 0` is
 * false for both `+0` and `-0` so the manual "+" prefix is correctly withheld too.
 */
function roundedSigned(n: number, digits: number): number {
  const factor = 10 ** digits;
  return (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
}

export function LegacyMacroStrip({ macro }: { macro: LegacyMacroContext | null }) {
  if (!macro) return null;

  const items: string[] = [];
  if (macro.overnightGapPts != null && macro.priorClose != null) {
    const gap = roundedSigned(macro.overnightGapPts, 2);
    const pct = roundedSigned((macro.overnightGapPts / macro.priorClose) * 100, 2);
    items.push(`SPX gap ${gap > 0 ? "+" : ""}${gap.toFixed(2)} (${pct.toFixed(2)}%)`);
  } else if (macro.spxPremarket != null) {
    items.push(`SPX pre ${macro.spxPremarket.toFixed(2)}`);
  }
  if (macro.regime) items.push(`Regime ${macro.regime}`);
  if (macro.playbook) items.push(macro.playbook);
  if (macro.gexBias) items.push(`GEX ${macro.gexBias}`);
  if (macro.callWall != null) items.push(`Call wall ${macro.callWall.toFixed(0)}`);
  if (macro.putWall != null) items.push(`Put wall ${macro.putWall.toFixed(0)}`);
  if (macro.summary) {
    items.push(
      `Confirm ${macro.summary.confirmed}C · ${macro.summary.degraded}D · ${macro.summary.invalidated}X`
    );
  }

  if (items.length === 0) return null;

  return (
    <div className="legacy-board-macro" role="status" aria-label="Edition macro context">
      <span className="legacy-board-macro-label">Macro</span>
      <ul className="legacy-board-macro-bullets">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
