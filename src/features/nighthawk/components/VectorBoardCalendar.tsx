"use client";

import { clsx } from "clsx";
import type { VectorBoardCalendarBucket } from "@/features/nighthawk/lib/vector-board-table-utils";

// BUG FIX (2026-11-14, round 547 — same bug class as VectorBoardScorecard.tsx's sibling fmtSigned,
// #7945): the prefix check was `v >= 0 ? "+" : ""`. `-0 >= 0` is `true` in JS, so a real `-0`
// input produced a spurious "+" prefix. `net_premium_pct` (this component's only caller) is built
// in `vector-board-table-utils.ts` as `Math.sign(avg) * Math.round(Math.abs(avg))` — the exact
// formula VectorBoardScorecard's own finding traced the `-0` to: when a session's average
// premium is a small, genuinely NEGATIVE number whose magnitude rounds to 0 (e.g. a losing day
// averaging -0.3%), `Math.sign(avg)` is -1, `Math.round(|avg|)` is 0, and `-1 * 0 === -0` in JS —
// a real, reachable losing session rendering "avg +0%" in the calendar cell/tooltip. Changed to
// strict `v > 0`, matching #7945's fix: `-0 > 0` and `0 > 0` are both `false`. `${v}%` alone was
// already safe (`${-0}` === "0"`), so the prefix check is the only thing that needed to change.
// The cell's color/intensity `tone` is computed separately, upstream, off the UNROUNDED `avg`
// (`avg > 0 ? "up" : avg < 0 ? "down" : "flat"`) — already correct, not touched here.
export function fmtSigned(v: number): string {
  return `${v > 0 ? "+" : ""}${v}%`;
}

function intensityClass(magnitude: number): string {
  if (magnitude >= 75) return "is-intense";
  if (magnitude >= 40) return "is-strong";
  return "is-mild";
}

export function VectorBoardCalendar({
  buckets,
  selectedDate,
  onSelectDate,
}: {
  buckets: VectorBoardCalendarBucket[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
}) {
  if (buckets.length === 0) return null;

  return (
    <div className="vector-board-cal" role="group" aria-label="Session calendar">
      {buckets.map((b) => {
        const active = b.session_date === selectedDate;
        const day = b.session_date.slice(-2);
        const month = new Date(`${b.session_date}T12:00:00Z`).toLocaleString("en-US", {
          month: "short",
          timeZone: "UTC",
        });
        const mag = Math.abs(b.net_premium_pct);
        return (
          <button
            key={b.session_date}
            type="button"
            className={clsx(
              "vector-board-cal-cell",
              `is-${b.tone}`,
              intensityClass(mag),
              active && "is-selected"
            )}
            onClick={() => onSelectDate(active ? null : b.session_date)}
            aria-pressed={active}
            title={`${b.session_date} · ${b.n} picks · ${b.winners} winners · ${b.closed} closed · avg ${fmtSigned(b.net_premium_pct)}`}
          >
            <span className="vector-board-cal-month">{month}</span>
            <span className="vector-board-cal-day">{day}</span>
            <span className="vector-board-cal-net tabular-nums">
              {b.n > 0 ? fmtSigned(b.net_premium_pct) : "—"}
            </span>
            {b.winners > 0 ? (
              <span className="vector-board-cal-dot" aria-label={`${b.winners} winners`} />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
