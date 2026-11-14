/**
 * Signed 2-decimal percent + tone for the daily-chart hover readout's bar-body change
 * (close vs open) — `VectorDailyChart.tsx`.
 *
 * BUG FIX (2026-11-14, round 551 sign-ternary audit): the hover readout used to decide BOTH the
 * "+/-" prefix text and the up/down color class off the RAW, unrounded `changePct` via
 * `changePct >= 0`, then fed that same raw value to `.toFixed(2)` separately. Native `toFixed`
 * preserves the sign of a value whose rounded magnitude is exactly zero
 * (`(-0.001).toFixed(2) === "-0.00"`), so a bar that closed a hair below its open — ordinary,
 * frequent intraday noise, not a contrived edge case — rendered the self-contradictory "-0.00%"
 * AND painted the figure "is-down" red, a direction the "0.00" magnitude itself contradicts.
 * `roundedChangePct` rounds the magnitude first; `fmtChangePct`/`changePctTone` both derive from
 * that SAME rounded value, so the displayed text and color can never disagree again.
 */
export type ChangePctTone = "up" | "down" | "flat";

export function roundedChangePct(changePct: number | null | undefined): number | null {
  if (changePct == null || !Number.isFinite(changePct)) return null;
  return Math.round(changePct * 100) / 100;
}

export function changePctTone(changePct: number | null | undefined): ChangePctTone {
  const rounded = roundedChangePct(changePct);
  if (rounded == null) return "flat";
  if (rounded > 0) return "up";
  if (rounded < 0) return "down";
  return "flat";
}

export function fmtChangePct(changePct: number | null | undefined): string {
  const rounded = roundedChangePct(changePct);
  if (rounded == null) return "—";
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(2)}%`;
}
