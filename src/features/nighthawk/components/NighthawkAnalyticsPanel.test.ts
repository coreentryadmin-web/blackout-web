import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";

import {
  NighthawkAnalyticsPanel,
  humanizeOutcomeLabel,
  fmtSignedPct,
  pnlTone,
  nighthawkAnalyticsPanelState,
} from "./NighthawkAnalyticsPanel";
import type { ZeroDteRecord } from "@/lib/zerodte/record";

(globalThis as unknown as { React: typeof React }).React = React;

/**
 * Member report 2026-08-28 (screenshot): on a phone-width viewport the panel's stat tiles + two
 * bar columns + P&L curve ran tall enough to push the entire play ledger (CommandDeck) below the
 * fold — "literally blocking the play panels fully". The fix collapses the panel by default to a
 * single tappable summary row; these tests pin that the FULL breakdown (tier bars, outcome bars,
 * the P&L curve section) never reaches the very first render, and that a compact summary does.
 *
 * SWRConfig's `fallback` seeds the cache synchronously so the component's first render already
 * has data — matching how the real member would eventually see it — without waiting on a network
 * fetch that node:test's renderToStaticMarkup (synchronous) has no way to await.
 */
const RECORD: ZeroDteRecord = {
  methodology: "v1",
  window: { since: "2026-07-01", through: "2026-08-28", days: 30, sessions: 20 },
  plays: [],
  total_flagged: 40,
  available: true,
  graded: 32,
  ungraded: 0,
  wins: 14,
  losses: 12,
  breakeven: 6,
  win_rate_pct: 53.8,
  avg_pnl_pct: 4.2,
  by_outcome: [],
  by_time_of_day: [],
  by_direction: [],
  by_score_band: [],
  mechanical: {
    graded: 32,
    wins: 14,
    losses: 12,
    breakeven: 6,
    win_rate_pct: 53.8,
    avg_pnl_pct: 4.2,
    by_outcome: [],
  },
} as unknown as ZeroDteRecord;

function renderPanel(): string {
  return renderToStaticMarkup(
    React.createElement(
      SWRConfig,
      { value: { fallback: { "/api/market/zerodte/record?days=30": RECORD } } },
      React.createElement(NighthawkAnalyticsPanel)
    )
  );
}

test("REGRESSION: the analytics panel is collapsed on first render, not blocking the ledger below it", () => {
  const html = renderPanel();

  assert.doesNotMatch(html, /By merit tier/, "the full tier breakdown reached the first render");
  assert.doesNotMatch(html, /By exit outcome/, "the full outcome breakdown reached the first render");
  assert.doesNotMatch(html, /session P&L · /i, "the P&L curve section reached the first render");
});

test("the collapsed row still surfaces a compact win-rate summary and an expand affordance", () => {
  const html = renderPanel();

  assert.match(html, /Session analytics/);
  assert.match(html, /53\.8%/, "win rate should be visible in the collapsed summary");
  assert.match(html, /tap for history/i);
});

test("REGRESSION 2026-08-29: the collapsed row hints that History (with its date-range picker) is nested inside — otherwise it has zero visible affordance until expanded", () => {
  const html = renderPanel();

  assert.match(html, /nh-analytics-panel-history-hint/, "the history hint icon should render while collapsed");
});

test("the collapsed toggle is a real button with aria-expanded, not a bare div", () => {
  const html = renderPanel();

  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /<button[^>]*aria-controls="nh-analytics-body"/);
});

// REGRESSION (live P3, 2026-11-09): record.ts's managedOutcomeLabel() stamps the bare coarse code
// "flat_scratch" for every "flat" by_outcome bucket (no `flat_theta_bleed` prefix, and unlike
// `thesis_break` it never carries a variable suffix either), but OUTCOME_BUCKET_LABEL had no entry
// and no fallback for the exact string "flat_scratch" — so it fell through to `return raw` and
// rendered the literal snake_case string instead of "flat scratch" wherever a `by_outcome` bucket
// label is humanized (BucketRows, in the expanded view). Confirmed live:
// GET /api/market/zerodte/record?days=14 returned `by_outcome: [...,{"label":"flat_scratch",...}]`.
// RED (pre-fix): humanizeOutcomeLabel("flat_scratch") === "flat_scratch".
// GREEN (post-fix): "flat scratch".
test("REGRESSION: humanizeOutcomeLabel renders the bare 'flat_scratch' bucket humanized, not raw snake_case", () => {
  assert.equal(humanizeOutcomeLabel("flat_scratch"), "flat scratch");
  assert.notEqual(humanizeOutcomeLabel("flat_scratch"), "flat_scratch");
});

// The bare code "ratchet" (no ratchet_*_floor suffix) is also stamped directly by
// managedOutcomeLabel() for a defensive-floor exit. It already reads as a plain English word via
// the `return raw` fallthrough, so this was not a visible bug the way "flat_scratch" was — but it
// is now an explicit, documented identity entry (matching the doubled/stopped pattern already in
// this map) instead of an accidental fallthrough, so it can't silently regress if the raw code
// ever grows a suffix of its own.
test("humanizeOutcomeLabel renders the bare 'ratchet' bucket correctly (already-legible fallthrough, now explicit)", () => {
  assert.equal(humanizeOutcomeLabel("ratchet"), "ratchet");
});

// thesis_break keeps its startsWith() fallback for the variable ":<source>" suffix it always
// carries — pinning this alongside the two regressions above so the three bare/near-bare codes
// record.ts's collapsed outcome vocabulary can stamp (ratchet, thesis_break, flat_scratch) are
// all covered by one test file rather than only the two that were ever actually broken.
test("humanizeOutcomeLabel still strips the thesis_break:<source> suffix", () => {
  assert.equal(humanizeOutcomeLabel("thesis_break:gex-walls"), "thesis break");
  assert.equal(humanizeOutcomeLabel("thesis_break"), "thesis break");
});

// REGRESSION (round 547, 2026-11-14): `fmtSignedPct`'s prefix check used to be
// `v >= 0 ? "+" : ""`. `-0 >= 0` is `true` in JS, so a real `-0` avg_pnl_pct/sessionNet (both
// server-derived via `round2()`, which `round-floats.ts`'s own header documents can produce `-0`
// for a small negative average) rendered a fabricated "+0%" gain sign on an actually
// net-negative window — the same bug class as HawkRecordStrip.tsx/VectorBoardScorecard.tsx.
test("REGRESSION: fmtSignedPct renders a -0 average as plain '0%', never a fabricated '+0%'", () => {
  assert.equal(fmtSignedPct(-0), "0%");
  assert.equal(fmtSignedPct(0), "0%");
  assert.equal(fmtSignedPct(-3.2), "-3.2%");
  assert.equal(fmtSignedPct(3.2), "+3.2%");
  assert.equal(fmtSignedPct(null), "—");
  assert.equal(fmtSignedPct(undefined), "—");
});

// REGRESSION (round 547, 2026-11-14): the two StatTile call sites that render avg_pnl_pct/
// sessionNet used to decide color inline as `v >= 0 ? "up" : "down"` — a strict two-way split
// with no "flat" option, so the SAME real `-0` that broke the text above also painted a
// net-negative session's tile GREEN ("up"), compounding the bug: a member would have seen a
// green "+0%" tile for a session that actually lost money. `pnlTone` is the extracted, shared
// three-way fix.
test("REGRESSION: pnlTone reads a -0 as flat, never 'up' (the color half of the same bug)", () => {
  assert.equal(pnlTone(-0), "flat");
  assert.equal(pnlTone(0), "flat");
  assert.equal(pnlTone(-3.2), "down");
  assert.equal(pnlTone(3.2), "up");
  assert.equal(pnlTone(null), "flat");
  assert.equal(pnlTone(undefined), "flat");
});

test("REGRESSION: the collapsed summary's avg-return figure renders '0%', never '+0%', for a real -0 avg_pnl_pct", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      SWRConfig,
      {
        value: {
          fallback: {
            "/api/market/zerodte/record?days=30": { ...RECORD, avg_pnl_pct: -0 },
          },
        },
      },
      React.createElement(NighthawkAnalyticsPanel)
    )
  );
  assert.doesNotMatch(html, /\+0% avg/, "a -0 avg_pnl_pct rendered a fabricated '+0%' gain sign");
  assert.match(html, /(?<![+-])0% avg/, "a -0 avg_pnl_pct must still render as a plain 0% avg");
});

// BUG FIX (round 586, fail-soft-vs-genuinely-empty sweep): a real fetch failure used to be
// indistinguishable from a genuinely-thin sample — both collapsed to the identical "Building
// track record" copy. `nighthawkAnalyticsPanelState` is the pure decision function behind the
// panel's four top-level branches, exported for the same reason `pnlTone`/`fmtSignedPct` are:
// there is no renderHook harness in this repo, so a real SWR `error` is tested directly rather
// than via a full render (SWRConfig's `fallback` only seeds `data`, not `error`). Mirrors
// SwingAnalyticsPanel.tsx's `swingAnalyticsPanelState`.
test("nighthawkAnalyticsPanelState: a real fetch error reads 'unavailable', never the same as a thin sample", () => {
  const fetchError = new Error("zerodte record fetch failed: 503");
  assert.equal(nighthawkAnalyticsPanelState(undefined, fetchError, false), "unavailable");
  // Even if a stale record happens to still be cached from a prior successful fetch, a live
  // error on the latest revalidation must still read as "unavailable", not silently fall through
  // to showing stale data as if everything were fine.
  assert.equal(nighthawkAnalyticsPanelState(RECORD, fetchError, false), "unavailable");
});

test("nighthawkAnalyticsPanelState: loading takes priority over error/building on the very first render", () => {
  assert.equal(nighthawkAnalyticsPanelState(undefined, undefined, true), "loading");
});

test("nighthawkAnalyticsPanelState: a genuinely-thin/absent record (no error) still reads 'building'", () => {
  assert.equal(nighthawkAnalyticsPanelState(undefined, undefined, false), "building");
  assert.equal(
    nighthawkAnalyticsPanelState({ ...RECORD, graded: 1 }, undefined, false),
    "building"
  );
  assert.equal(
    nighthawkAnalyticsPanelState({ ...RECORD, available: false }, undefined, false),
    "building"
  );
});

test("nighthawkAnalyticsPanelState: a real, sufficient record with no error reads 'ready'", () => {
  assert.equal(nighthawkAnalyticsPanelState(RECORD, undefined, false), "ready");
});
