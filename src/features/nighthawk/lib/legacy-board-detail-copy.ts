import type { TerminalPlay } from "@/features/nighthawk/command-deck/types";
import { ageSecFromIso } from "@/lib/ws/timestamp-freshness";

export function legacyWhyPickedSummary(play: TerminalPlay): string {
  if (play.thesis?.trim()) return play.thesis.trim();
  if (play.keySignal?.trim()) return play.keySignal.trim();
  if (play.recNote?.trim()) return play.recNote.trim();
  return "Evening scan ranked this setup from flow, technicals, and positioning.";
}

export function legacyMorningHeadline(play: TerminalPlay): string | null {
  if (play.morningReason?.trim()) return play.morningReason.trim();
  const ms = play.morningStatus;
  if (!ms) return null;
  if (ms === "CONFIRMED") return "Pre-market confirmed — entry levels held";
  if (ms === "DEGRADED") return "Pre-market degraded — validate before entry";
  if (ms === "INVALIDATED") return "Invalidated at pre-market screening";
  if (ms === "UNVERIFIED") return "Morning confirm not run yet";
  return null;
}

export function legacyTopFactors(play: TerminalPlay, limit = 12) {
  return [...play.factors]
    .filter((f) => f.points !== 0)
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
    .slice(0, limit);
}

export function legacyScorecardLine(play: TerminalPlay): string | null {
  const sc = play.scorecard;
  if (!sc) return null;
  const wr = Math.round(sc.winRate);
  const ci =
    sc.ciLow != null && sc.ciHigh != null
      ? ` (95% CI ${Math.round(sc.ciLow)}–${Math.round(sc.ciHigh)}%)`
      : "";
  const scope = sc.scope === "conviction_bucket" ? " · tier bucket" : "";
  // BUG FIX (round 543 audit): `sc.avg` is a genuinely-signed historical average return (can be a
  // small negative, e.g. a losing tier bucket averaging -0.3%). The old code built its "+"/""
  // prefix off the RAW sign (`sc.avg >= 0`) and handed that same raw value straight to a separate
  // `toFixed(0)` — native `toFixed` preserves the ORIGINAL sign even once the rounded magnitude is
  // exactly 0 (`(-0.3).toFixed(0) === "-0"`), so an average that rounds to zero at this precision
  // rendered the self-contradictory "avg -0%" (a negative sign on a value that reads as no
  // average return at all). Same bug class already fixed at `fmtPct` (src/lib/fmt-money.ts) and
  // this feature's own `formatReturnPct`/`round1` (cockpit.ts) — round the MAGNITUDE first and
  // reapply sign from the rounded value: `Math.sign(-0.3) * Math.round(0.3)` is the literal IEEE
  // `-0`, and `(-0).toFixed(0)` is `"0"` (no stray minus), while the sign check on `avgRounded`
  // (not the raw `sc.avg`) can never itself double up a "+" on that same `-0`.
  const avgRounded = Math.sign(sc.avg) * Math.round(Math.abs(sc.avg));
  const avgSign = avgRounded > 0 ? "+" : "";
  return `${wr}% WR${ci} · avg ${avgSign}${avgRounded.toFixed(0)}% · n=${sc.n}${scope}`;
}

/**
 * Compact one-line variant of legacyScorecardLine for the board TABLE row itself (not the
 * click-through detail rail) — a table row has no room for the full CI/avg-return line, so this
 * keeps only what a member needs at a glance to gauge this pick's historical track record without
 * opening it: the win rate and the sample size it's built on (n is included specifically so a
 * high rate on a tiny n doesn't read as more settled than it is — same "never a confident rate
 * without its n" discipline legacyScorecardLine already follows).
 */
export function legacyScorecardBadge(play: TerminalPlay): string | null {
  const sc = play.scorecard;
  if (!sc) return null;
  return `${Math.round(sc.winRate)}% WR · n=${sc.n}`;
}

export function legacyMarkAgeLabel(iso: string | null | undefined): string | null {
  const sec = ageSecFromIso(iso);
  if (sec == null) return null;
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.round(min / 60)}h ago`;
}
