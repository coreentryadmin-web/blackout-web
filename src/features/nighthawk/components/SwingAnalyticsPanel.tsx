"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";
import { clsx } from "clsx";
import type { SwingRecordSummary } from "@/lib/swing/record";
import { LOW_N_THRESHOLD } from "@/lib/zerodte/record";
import { TRACK_RECORD_MIN_SAMPLE } from "@/components/track-record/format";

// BUG FIX (round 586, fail-soft-vs-genuinely-empty sweep): this used to resolve a non-ok HTTP
// response to a bare `null` — byte-identical to SWR's own `data` shape once a real fetch
// genuinely succeeds with a thin/absent summary. A member could never tell "the record endpoint
// is down" from "not enough graded chains yet", because both rendered the same "Building swing
// track record" copy below. Throwing on non-ok (same idiom as `VectorPickLogBoard.tsx`'s
// `fetchVectorBoard` and the `isBoardDegraded`/`data.board == null` convention used across the
// 0DTE/Horizon decks) lets SWR populate `error` instead, so the render below can tell the two
// states apart.
const json = (u: string) =>
  fetch(u, { cache: "no-store", credentials: "same-origin" }).then((r) => {
    if (!r.ok) throw new Error(`swing record fetch failed: ${r.status}`);
    return r.json();
  });

type SwingRecordResponse = {
  available?: boolean;
  summary?: SwingRecordSummary;
};

const COLLAPSE_STORAGE_KEY = "nh-swing-analytics-collapsed";

function fmtPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v}%`;
}

function fmtSignedPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  // BUG FIX (round 544): `v >= 0` is TRUE for `-0` (`-0 >= 0` is `true` in JS, even though
  // `Object.is(-0, 0)` is `false`). `summary.avg_compounded_return_pct` — the only real
  // caller — is `buildSwingRecordSummary`'s `roundSignSafe(avg, 1)` (src/lib/swing/record.ts),
  // which returns the numeric value `-0` whenever a genuinely NEGATIVE cross-chain average's
  // magnitude rounds to exactly 0 at 1dp (e.g. avg = -0.02 -> Math.sign(-0.02) * Math.round(0.2)
  // = -1 * 0 = -0). The old check rendered "+0%" for that real, losing-lane average. `${v}%`
  // alone is already safe (-0 stringifies as "0"), so the fix is the prefix check: `v > 0`
  // (strict) is false for both +0 and -0, matching the established pattern (LegacyMacroStrip.tsx,
  // #7931 et al.) of never asserting a direction the displayed digits don't support.
  return `${v > 0 ? "+" : ""}${v}%`;
}

/** Tone class for the "Avg chain" tile. Exported (pure, no JSX) so the -0 case can be unit
 *  tested directly without standing up a full client-rendered component — SwingAnalyticsPanel
 *  only reaches its EXPANDED body (where this class is used) after a client-side useEffect
 *  reads localStorage, which node:test's synchronous renderToStaticMarkup never runs. */
export function avgChainTone(v: number | null | undefined): "text-emerald-300" | "text-rose-300" | "text-sky-100" {
  if (v != null && v > 0) return "text-emerald-300";
  if (v != null && v < 0) return "text-rose-300";
  return "text-sky-100";
}

export type SwingAnalyticsPanelState = "loading" | "unavailable" | "building" | "ready";

/** Which of the panel's four top-level states applies, given useSWR's own return triple plus
 *  the locally-derived sample gate. Exported (pure) for the same reason as `avgChainTone` above
 *  — there is no renderHook harness in this repo, so a real `error` (a real SWR-populated
 *  `Error`, from the `json` fetcher throwing on non-ok above) is unit-tested directly here rather
 *  than via a full render. "unavailable" (a real fetch failure) is checked BEFORE "building" (a
 *  genuinely-thin/absent sample) — see the fix note on `json` above for why collapsing the two
 *  was the bug. */
export function swingAnalyticsPanelState(
  data: SwingRecordResponse | undefined,
  error: unknown,
  isLoading: boolean,
  sampleOk: boolean
): SwingAnalyticsPanelState {
  if (isLoading && !data) return "loading";
  if (error) return "unavailable";
  if (!data?.available || !sampleOk) return "building";
  return "ready";
}

/** Swing Command track record — mirrors NighthawkAnalyticsPanel for multi-day chains. */
export function SwingAnalyticsPanel() {
  const [collapsed, setCollapsed] = useState(true);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === "0") setCollapsed(false);
    } catch {
      /* stay collapsed */
    }
  }, []);

  const { data, error, isLoading } = useSWR<SwingRecordResponse>("/api/market/swing/record?days=30", json, {
    refreshInterval: 30_000,
    revalidateOnFocus: true,
  });

  const summary = data?.summary;
  const decided = (summary?.wins ?? 0) + (summary?.losses ?? 0);
  const sampleOk = summary != null && decided >= TRACK_RECORD_MIN_SAMPLE && summary.low_n !== true;

  const toggle = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* best effort */
      }
      return next;
    });
  };

  const panelState = swingAnalyticsPanelState(data, error, isLoading, sampleOk);

  if (panelState === "loading") {
    return (
      <div className="nh-analytics-panel nh-analytics-panel-loading" role="status">
        <span className="nh-analytics-panel-title">Swing analytics</span>
        <span className="nh-analytics-empty">Loading swing track record…</span>
      </div>
    );
  }

  // A real fetch failure ("unavailable") must never be presented with the same copy as a
  // genuinely-thin sample ("building") — the first is "something is broken, we're retrying", the
  // second is "working as designed, come back after more chains close". See the `json` fetcher's
  // header comment.
  if (panelState === "unavailable") {
    return (
      <div className="nh-analytics-panel nh-analytics-panel-building" role="status">
        <span className="nh-analytics-panel-title">Swing analytics</span>
        <span className="nh-analytics-empty">Swing track record unavailable — retrying automatically…</span>
      </div>
    );
  }

  if (panelState === "building") {
    return (
      <div className="nh-analytics-panel nh-analytics-panel-building" role="status">
        <span className="nh-analytics-panel-title">Swing analytics</span>
        <span className="nh-analytics-empty">
          Building swing track record — chains grade after exit
          {summary ? ` · ${decided}/${TRACK_RECORD_MIN_SAMPLE} resolved` : ""}
        </span>
      </div>
    );
  }

  return (
    <section
      className={clsx("nh-analytics-panel nh-analytics-panel--swing", collapsed && "nh-analytics-panel-collapsed")}
      aria-label="Swing track record"
    >
      <button
        type="button"
        className="nh-analytics-header nh-analytics-toggle"
        onClick={toggle}
        aria-expanded={!collapsed}
      >
        <span className="nh-analytics-panel-title">
          <span className={clsx("nh-analytics-chevron", !collapsed && "nh-analytics-chevron-open")} aria-hidden>
            ▸
          </span>
          Swing analytics
        </span>
        <span className="nh-analytics-panel-sub">
          {collapsed
            ? `Win ${fmtPct(summary?.win_rate_pct)} · ${fmtSignedPct(summary?.avg_compounded_return_pct)} avg chain`
            : `${summary?.window.days ?? 30}d · ${summary?.resolved_chains ?? 0} chains graded`}
        </span>
      </button>
      {!collapsed && summary && (
        <div className="nh-analytics-body" id="nh-swing-analytics-body">
          <div className="nh-analytics-tiles">
            <div className="nh-analytics-tile">
              <span className="nh-analytics-tile-label">Win rate</span>
              <span className="nh-analytics-tile-value text-sky-100">{fmtPct(summary.win_rate_pct)}</span>
            </div>
            <div className="nh-analytics-tile">
              <span className="nh-analytics-tile-label">Avg chain</span>
              <span className={clsx("nh-analytics-tile-value", avgChainTone(summary.avg_compounded_return_pct))}>
                {fmtSignedPct(summary.avg_compounded_return_pct)}
              </span>
            </div>
            <div className="nh-analytics-tile">
              <span className="nh-analytics-tile-label">Resolved</span>
              <span className="nh-analytics-tile-value text-sky-100">{summary.resolved_chains}</span>
            </div>
            <div className="nh-analytics-tile">
              <span className="nh-analytics-tile-label">Open</span>
              <span className="nh-analytics-tile-value text-sky-100">{summary.opens}</span>
            </div>
          </div>
          <p className="nh-analytics-footnote">
            Roll-chain composite preserves every leg loss — a later winner never nets away an earlier stop.
          </p>
        </div>
      )}
    </section>
  );
}

export default SwingAnalyticsPanel;
