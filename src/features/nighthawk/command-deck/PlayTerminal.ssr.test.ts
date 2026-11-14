import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TerminalPlay } from "./types";

// Classic JSX runtime in this test context expects a global React (same idiom as
// PlaybookBoard.test.ts) — set it BEFORE importing the component.
(globalThis as unknown as { React: typeof React }).React = React;

// PlayTerminal now mounts SwingLargoInsightsPanel (mobile fallback for the 3-column desktop rail
// — see globals.css's `.nh-deck-right-largo-mobile`), which calls next/navigation's useRouter()
// for its follow-up-chip links. A real App Router context is only ever absent in this raw
// renderToStaticMarkup harness, never in production (every real page has one) — mock it here
// rather than reach for AppRouterContext.Provider boilerplate this file has never needed before.
mock.module("next/navigation", {
  namedExports: { useRouter: () => ({ push: () => {} }) },
});

const load = () => import("./PlayTerminal");

function play(overrides: Partial<TerminalPlay> = {}): TerminalPlay {
  return {
    id: "0DTE:NVDA",
    ticker: "NVDA",
    direction: "LONG",
    contract: "182C · 0DTE",
    occ: "NVDA260725C00182000",
    score: 80,
    status: "OPEN",
    horizon: "ZERO_DTE",
    exitModel: "RATCHET",
    factors: [{ label: "Flow", points: 12 }],
    gates: [{ label: "Hard gate", ok: true }],
    recommendation: "HOLD",
    entry: 2.0,
    mark: 2.6,
    pnlPct: 30,
    peak: 80,
    trough: -20,
    ...overrides,
  };
}

async function render(p: TerminalPlay | null, extraProps: Record<string, unknown> = {}): Promise<string> {
  const { PlayTerminal } = await load();
  return renderToStaticMarkup(React.createElement(PlayTerminal, { play: p, ...extraProps }));
}

function legacyPlay(overrides: Partial<TerminalPlay> = {}): TerminalPlay {
  return {
    id: "LEGACY:AAPL",
    ticker: "AAPL",
    direction: "LONG",
    contract: "shares",
    score: 70,
    status: "OPEN",
    horizon: "LEGACY",
    exitModel: "PLAN",
    factors: [],
    gates: [],
    recommendation: "HOLD",
    entry: 190,
    mark: null,
    pnlPct: 4.2,
    stockPrice: 198,
    stockChangePct: 1.1,
    entryRange: "$192.50 – $195.00",
    targetLevel: "$210",
    stopLevel: "$185",
    progress: 0.6,
    ...overrides,
  } as TerminalPlay;
}

// ── OCC one-tap copy control ───────────────────────────────────────────────────────────
test("OCC copy: control renders (accessible button, aria-label) when an OCC is on the row", async () => {
  const html = await render(play({ occ: "NVDA260725C00182000" }));
  assert.match(html, /nh-deck-occcopy/);
  assert.match(html, /aria-label="Copy OCC symbol NVDA260725C00182000"/);
  assert.match(html, /<button/); // a real, keyboard-focusable control
});

test("Swing OPEN play: unified command panel at first paint (SSR)", async () => {
  const html = await render(
    play({
      horizon: "SWING",
      status: "OPEN",
      contract: "180C · 5DTE",
      factors: [{ label: "Flow", points: 10 }],
    }),
  );
  assert.match(html, /nh-deck-command-panel-v2/);
  assert.match(html, /nh-deck-verdict-band/);
  assert.match(html, />Why we picked it</);
  assert.match(html, />Live · management</);
  assert.doesNotMatch(html, /nh-deck-tabs/);
});

test("0DTE single panel v2: verdict band, evidence stack, collapsed technicals", async () => {
  const html = await render(
    play({
      firstFlaggedAt: "2026-08-03T11:20:00-04:00",
      pnlPct: 35,
      peak: 87,
      // Full ThesisHealthPayload shape required (not just the fields each test happens to
      // assert on) now that ThesisHealthPanel actually renders it inside ZeroDteCommandPanel —
      // `rung`/`moves` are read unconditionally (rung.replace, moves.map) with no null guard,
      // since the real payload from thesis-health.ts always populates them.
      thesisHealth: {
        health: 82,
        currentIndex: 92,
        advisory: "Thesis intact",
        pillars: [{ id: "flow", label: "Flow", status: "intact" }],
        committedAtEt: "10:15",
        rung: "INTACT",
        moves: [],
      },
    }),
  );
  assert.match(html, /nh-deck-command-panel-v2/);
  assert.match(html, /nh-deck-verdict-band/);
  assert.match(html, />Why we picked it</);
  assert.match(html, />Live · management</);
  assert.match(html, />Technicals · gates · factors</);
  assert.match(html, />Session log</);
  assert.doesNotMatch(html, /nh-deck-tabs/);
  assert.doesNotMatch(html, />\[4\]</);
  // v2 drops stacked legacy tab bodies — no duplicate Engine Checklist in default OPEN view.
  assert.doesNotMatch(html, /Engine Checklist/);
  // Technicals collapsed by default on OPEN working plays.
  assert.doesNotMatch(html, /<details class="nh-deck-command-technicals" open="">/);
});

test("DeskEvidenceStack renders in 0DTE command panel when thesisFirst is present", async () => {
  const html = await render(
    play({
      thesisFirst: {
        thesis: {
          ticker: "NVDA",
          direction: "long",
          rail_scores: { FLOW: 88, BREAKOUT: 84 },
          rails_fired: ["FLOW", "BREAKOUT"],
          systems_aligned: 2,
          trade_archetype: "BREAKOUT",
          archetype_score: 82,
          structural_state: "TRIGGERED",
          trigger_price: 181.5,
          summaries: { FLOW: "campaign", BREAKOUT: "triggered" },
          disagreeing_rails: [],
        },
        archetype_gates: { verdict: "PASS", archetype: "BREAKOUT", blocks: [], notes: [] },
        expression: null,
        rank_tier: "A",
      },
    }),
  );
  assert.match(html, /nh-deck-evidence-stack/);
  assert.match(html, />HELIX</);
  assert.match(html, />THERMAL</);
  assert.doesNotMatch(html, /nh-deck-thesis-rank/);
  assert.doesNotMatch(html, />Contract</);
});

test("premium thesis panels render for 0DTE", async () => {
  const html = await render(
    play({
      tierLabel: "A",
      // Full ThesisHealthPayload shape required (not just the fields each test happens to
      // assert on) now that ThesisHealthPanel actually renders it inside ZeroDteCommandPanel —
      // `rung`/`moves` are read unconditionally (rung.replace, moves.map) with no null guard,
      // since the real payload from thesis-health.ts always populates them.
      thesisHealth: {
        health: 82,
        currentIndex: 92,
        advisory: "Thesis intact",
        pillars: [{ id: "flow", label: "Flow", status: "intact" }],
        committedAtEt: "10:15",
        rung: "INTACT",
        moves: [],
      },
    }),
    { convictionRank: { rank: 1, total: 18, isHighestToday: true } },
  );
  assert.match(html, /nh-deck-trade-hero-dense/);
  assert.match(html, /nh-deck-conf-badge/);
  assert.match(html, /nh-deck-trade-hero__metrics/);
  assert.match(html, />Current</);
  assert.match(html, />Peak</);
  assert.match(html, />Rank</);
  assert.match(html, /#1/);
  assert.match(html, /Highest today/);
});

test("Play timeline tab absent on Legacy horizon", async () => {
  const html = await render(play({ horizon: "LEGACY" }));
  assert.doesNotMatch(html, />Session log</);
});

test("Legacy single panel v2: why picked, what to watch, no tab bar", async () => {
  const html = await render(
    legacyPlay({
      thesis: "Bullish breakout above prior resistance with flow confirmation.",
      targetAtrMultiple: 1.1,
      tierLabel: "A",
      rank: 2,
      morningStatus: "CONFIRMED",
      factors: [{ label: "Flow", points: 14 }, { label: "Technicals", points: 9 }],
    }),
  );
  assert.match(html, /nh-deck-legacy-panel/);
  assert.match(html, />Why we picked it</);
  assert.match(html, />What to watch</);
  assert.match(html, />How to express it</);
  assert.match(html, /comparable setups traded that far within the next session/);
  assert.doesNotMatch(html, /nh-deck-tabs/);
  assert.doesNotMatch(html, />\[1\]<\/span>Thesis/);
});

// ── Confidence/Conviction/Thesis-Strength dedup (Night Hawk panel declutter, docs/audit/FINDINGS.md
// 2026-08-05, Issue A) — one canonical "Thesis Strength" number, one canonical place (the hero). ──
test("hero: the live metrics tile shows the canonical 'Thesis Strength' label + thesisHealth.health value", async () => {
  const html = await render(
    play({
      tierLabel: "A",
      // Full ThesisHealthPayload shape required (not just the fields each test happens to
      // assert on) now that ThesisHealthPanel actually renders it inside ZeroDteCommandPanel —
      // `rung`/`moves` are read unconditionally (rung.replace, moves.map) with no null guard,
      // since the real payload from thesis-health.ts always populates them.
      thesisHealth: {
        health: 82,
        currentIndex: 92,
        advisory: "Thesis intact",
        pillars: [{ id: "flow", label: "Flow", status: "intact" }],
        committedAtEt: "10:15",
        rung: "INTACT",
        moves: [],
      },
    }),
  );
  assert.match(html, />Thesis Strength</);
  // The old "Confidence" metric-tile label is gone from the hero's metrics row (the badge in the
  // headrow still legitimately says "Confidence" in its aria-label — a DIFFERENT, static measure —
  // so this asserts the metrics-row label specifically, not the string "Confidence" globally).
  assert.doesNotMatch(html, /<span className="k">Confidence<\/span>/);
  // Renders the LIVE thesis-health number (82), not the static score/grade fallback.
  const metricsSection = html.slice(html.indexOf("nh-deck-trade-hero__metrics"));
  assert.match(metricsSection.slice(0, metricsSection.indexOf("nh-deck-trade-hero__age")), />82</);
});

test("hero: Thesis Strength falls back to the entry-quality score when no thesisHealth is wired (e.g. WATCH/Legacy)", async () => {
  const html = await render(play({ thesisHealth: null, score: 80 }));
  assert.match(html, />Thesis Strength</);
  assert.match(html, />80</);
});

test("Management tab: no longer renders the Entry-plan Contract/Current-mark trio for a committed 0DTE play (dupes the header/hero)", async () => {
  const html = await render(
    play({ optionsPlay: "NVDA260725C00182000", rrRatio: 2.4 }),
    {},
  );
  assert.doesNotMatch(html, /Current mark/);
});

test("Thesis tab: R:R ratio appears in technicals when expanded (CLOSED play)", async () => {
  const html = await render(play({ rrRatio: 2.4, status: "CLOSED" }));
  assert.match(html, /Risk : Reward/);
  assert.match(html, /2\.4:1/);
});

test("Thesis tab: R:R display floors instead of rounding — 1.96 must NOT display as the 2.0 threshold it hasn't reached", async () => {
  const html = await render(play({ rrRatio: 1.96, status: "CLOSED" }));
  assert.match(html, /1\.9:1/);
  assert.doesNotMatch(html, /2\.0:1/);
});

// ZeroDtePreEntryContext (the !has && play.mark != null branch) lives inside PnlPanel, mounted on
// the "pnl" tab — and only for a horizon that falls through to the tabbed layout at all (ZERO_DTE/
// SWING/LEGACY all divert to their own single-panel components before the tab bar is reached), so
// LEAPS + initialTab:"pnl" (the SSR test-only escape hatch — no click simulation under
// renderToStaticMarkup) is what actually exercises it in this test file.
test("pre-entry (not-yet-committed), PnL tab: R:R display floors instead of rounding — 0.96 must NOT display as the 1.0 'favorable' threshold, label still reads 'acceptable'", async () => {
  const html = await render(play({ horizon: "LEAPS", entry: null, mark: 2.6, rrRatio: 0.96 }), { initialTab: "pnl" });
  assert.match(html, /Risk : Reward/);
  assert.match(html, /0\.9:1\s*\(acceptable\)/);
  assert.doesNotMatch(html, /1\.0:1/);
});

test("pre-entry (not-yet-committed), PnL tab: R:R display floors instead of rounding — 1.96 must NOT display as the 2.0 'strong' threshold, label still reads 'favorable'", async () => {
  const html = await render(play({ horizon: "LEAPS", entry: null, mark: 2.6, rrRatio: 1.96 }), { initialTab: "pnl" });
  assert.match(html, /1\.9:1\s*\(favorable\)/);
  assert.doesNotMatch(html, /2\.0:1/);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-24): PnlPanel's "Live P&L" headline used to read
// bare `play.pnlPct` unconditionally — for a CLOSED play with a real recorded `exitPnlPct` that
// disagrees with the last live mid (stale -50% mid vs a +42% actual exit fill), the headline
// showed the stale number instead of the real outcome. LEAPS is the only horizon that reaches
// this branch (see the reachability comment a few tests above).
test("PnL tab, CLOSED LEAPS play: Live P&L headline prefers the recorded exitPnlPct over a stale pnlPct mid", async () => {
  const html = await render(
    play({ horizon: "LEAPS", status: "CLOSED", pnlPct: -50, exitPnlPct: 42 }),
    { initialTab: "pnl" },
  );
  assert.match(html, /\+42\.0%/, `expected the real exit fill +42.0%, got: ${html}`);
  assert.doesNotMatch(html, />-50\.0%</, `must not show the stale mechanical mid as the headline, got: ${html}`);
});

// Sibling case: an OPEN (not yet closed) LEAPS play must still show the live mid unchanged —
// exitPnlPct is only ever meaningful once the play has actually closed.
test("PnL tab, OPEN LEAPS play: Live P&L headline still shows the live pnlPct mid, unaffected by this fix", async () => {
  const html = await render(
    play({ horizon: "LEAPS", status: "OPEN", pnlPct: 18, exitPnlPct: null }),
    { initialTab: "pnl" },
  );
  assert.match(html, /\+18\.0%/, `expected the live mid +18.0%, got: ${html}`);
});

// BUG FIX (round 559, Ask Largo standing mandate, 2026-11-14): the Peak/Trough grid row in this
// same !premium PnL-tab fallback used to hardcode `nh-deck-pos` on Peak and `nh-deck-neg` on
// Trough with NO sign check at all — so a genuinely negative Peak (a position that never went
// positive, e.g. `latchLiveExcursion`'s `peak = pnl` seed on the first-ever negative observation
// before any server latch exists) still rendered hard green, and a genuinely positive Trough
// still rendered hard red. Same reachability note as the tests above: LEAPS is the only horizon
// that falls through to this tabbed PnL panel at all.
test("PnL tab, LEAPS: a genuinely NEGATIVE Peak renders nh-deck-neg, never the old hardcoded nh-deck-pos", async () => {
  const html = await render(play({ horizon: "LEAPS", peak: -12, trough: -30 }), { initialTab: "pnl" });
  assert.match(html, /<span class="k">Peak<\/span><span class="v nh-deck-neg">-12%<\/span>/, `expected Peak to render nh-deck-neg, got: ${html}`);
  assert.doesNotMatch(html, /<span class="k">Peak<\/span><span class="v nh-deck-pos">/, `Peak must not render the old hardcoded nh-deck-pos, got: ${html}`);
});

test("PnL tab, LEAPS: a genuinely POSITIVE Trough renders nh-deck-pos, never the old hardcoded nh-deck-neg", async () => {
  const html = await render(play({ horizon: "LEAPS", peak: 40, trough: 5 }), { initialTab: "pnl" });
  assert.match(html, /<span class="k">Trough<\/span><span class="v nh-deck-pos">\+5%<\/span>/, `expected Trough to render nh-deck-pos, got: ${html}`);
  assert.doesNotMatch(html, /<span class="k">Trough<\/span><span class="v nh-deck-neg">/, `Trough must not render the old hardcoded nh-deck-neg, got: ${html}`);
});

test("PnL tab, LEAPS: a null Peak/Trough renders neutral (no tone class at all), never a fabricated color", async () => {
  const html = await render(play({ horizon: "LEAPS", peak: null, trough: null }), { initialTab: "pnl" });
  assert.match(html, /<span class="k">Peak<\/span><span class="v">—<\/span>/, `expected neutral Peak, got: ${html}`);
  assert.match(html, /<span class="k">Trough<\/span><span class="v">—<\/span>/, `expected neutral Trough, got: ${html}`);
});

test("OCC copy: absent OCC → no control rendered (graceful, no dead button)", async () => {
  const html = await render(play({ occ: null }));
  assert.doesNotMatch(html, /nh-deck-occcopy/);
});

// ── "Why now" ribbon (Thesis tab is the default tab) ──────────────────────────────────
test("why-now ribbon: renders the trigger label + ET flag time when whyNow is present", async () => {
  const html = await render(
    play({
      whyNow: { reason: "accumulation", label: "multi-day accumulation (3d build)" },
      firstFlaggedAt: "2026-07-25T10:42:00-04:00",
    }),
  );
  assert.match(html, /nh-deck-whynow/);
  assert.match(html, /triggered by:/);
  assert.match(html, /multi-day accumulation \(3d build\)/);
  assert.match(html, /10:42 ET/);
});

test("why-now ribbon: omitted entirely when whyNow is absent (no fabricated reason)", async () => {
  const html = await render(play({ whyNow: null }));
  assert.doesNotMatch(html, /nh-deck-whynow/);
  assert.doesNotMatch(html, /triggered by:/);
});

// ── Scorecard badge (avg return only — no win rate on Night Hawk) ───────────────────
test("scorecard: renders average return and sample size without win rate", async () => {
  const html = await render(play({ scorecard: { winRate: 63, avg: 12, n: 214, ciLow: 55, ciHigh: 70 } }));
  assert.match(html, /\+12% avg · n=214/);
  assert.doesNotMatch(html, /WR/);
});

test("scorecard: non-finite avg still shows sample size, never NaN", async () => {
  const html = await render(play({ scorecard: { winRate: Number.NaN, avg: 0, n: 0 } }));
  assert.match(html, /0% avg · n=0/);
  assert.doesNotMatch(html, /NaN/);
});

// ── nowMs prop (shared clock from CommandDeck — avoids a duplicate 1Hz timer) ─────────
test("nowMs prop: an injected clock drives staleness detection instead of the component's own tick", async () => {
  const markAsOf = new Date("2026-07-25T10:00:00-04:00").toISOString();
  // Fresh at the mark's own instant — nowMs == markAsOf should NOT read stale.
  const freshHtml = await render(play({ markAsOf, status: "OPEN" }), { nowMs: Date.parse(markAsOf) });
  assert.doesNotMatch(freshHtml, /STALE/);

  // Same play, clock pushed 5 minutes past markAsOf via the injected prop (not real time) — must
  // read stale, proving the render used the injected nowMs rather than Date.now()/its own tick.
  const staleHtml = await render(play({ markAsOf, status: "OPEN" }), {
    nowMs: Date.parse(markAsOf) + 5 * 60_000,
  });
  assert.match(staleHtml, /STALE/);
});

// ── Greek strip IV placeholder-scale guard (Ask Largo standing mandate, 2026-09-20) ──────
// BUG FOUND: `normalizeImpliedVol` (options-snapshot.ts) exists specifically to catch a real
// provider placeholder — some expired/edge-row option snapshots return `implied_volatility` on
// the PERCENT scale (20 = 2000%) instead of the normal DECIMAL scale (0.20 = 20%) — but that
// function's own doc comment says every consumer must pass IV "through normalizeImpliedVol()...
// at the point IV is displayed", and this greek strip (`fmtGreek`) never did: it formatted the
// raw value straight through `Math.round(v * 100)`. A placeholder would have rendered here as
// "IV 2000%" on a live position instead of "IV 20%". The guard is duplicated locally
// (`normalizeIvForDisplay`) rather than importing the heavy server-only options-snapshot module
// into this client component.
// LEAPS is the only horizon that ever reaches this classic greek strip: `isZeroDtePremiumTerminal`
// (terminal-display.ts) is true for ZERO_DTE/SWING, and BOTH of those are also `commandSinglePanel`
// (PlayTerminal.tsx), so neither the `!premium` branch nor the `premium && !commandSinglePanel`
// branch that render this strip is ever reachable for them — only LEAPS (not premium, not legacy,
// not single-panel) actually paints it today.
test("Greek strip: a percent-scale IV placeholder (>= 500% decimal-equivalent) is rescaled, never shown as a four-digit percent", async () => {
  const markAsOf = new Date().toISOString();
  const html = await render(
    play({
      horizon: "LEAPS",
      status: "OPEN",
      markAsOf,
      greeks: { delta: 0.62, gamma: 0.031, theta: -0.084, vega: 0.112, iv: 20 },
    }),
    { nowMs: Date.parse(markAsOf) },
  );
  assert.match(html, />20%</, `expected rescaled 20%, got greek strip in: ${html}`);
  assert.doesNotMatch(html, />2000%</, `must never render the raw percent-scale placeholder, got: ${html}`);
});

test("Greek strip: a normal decimal-scale IV renders unchanged", async () => {
  const markAsOf = new Date().toISOString();
  const html = await render(
    play({
      horizon: "LEAPS",
      status: "OPEN",
      markAsOf,
      greeks: { delta: 0.62, gamma: 0.031, theta: -0.084, vega: 0.112, iv: 0.485 },
    }),
    { nowMs: Date.parse(markAsOf) },
  );
  assert.match(html, />49%</, `expected 49% unrescaled, got: ${html}`);
});

test("nowMs prop: omitted → renders without throwing (falls back to the component's own tick)", async () => {
  const html = await render(play({ markAsOf: new Date().toISOString(), status: "OPEN" }));
  assert.match(html, /<div/); // sanity: still produces real markup, not a crash
});

// ── Legacy single-panel rail (2026-09) ───────────────────────────────────────────────────

test("Legacy single panel: levels + progress track live under What to watch", async () => {
  const html = await render(legacyPlay({ rank: 1 }));
  assert.match(html, />\$210/);
  assert.match(html, /\$185/);
  assert.match(html, /nh-deck-entry-zone/);
  assert.match(html, /mid-range — hold per plan/);
  assert.match(html, /nh-deck-dist/);
});

test("Legacy single panel: stock move uses from-entry label in header stream", async () => {
  const html = await render(legacyPlay({ stockMovePct: 4.2, pnlPct: 4.2 }));
  assert.match(html, /4\.2% from entry/);
  assert.match(html, /stock entry/);
});

// BUG FIX (2026-11-01, Night Hawk Legacy / Ask Largo standing mandate — 4th instance of this
// exact WATCH/SKIP-exclusion defect in this file family): WATCH/SKIP never had a position entered
// — `stockMovePct` is a real, honest number (the underlying's hypothetical move from the published
// entry-band midpoint), but legacyPrimaryPnlPct used to fall back to it with no status gate, so
// BOTH the header stream above (PlayTerminal.tsx) and the verdict band below (LegacyPlayDetailPanel,
// rendered right underneath on the same single-panel view) printed it as "{X}% from entry" — reading
// as a real, entered position's return. Fixed at the shared `legacyPrimaryPnlPct` helper, with the
// honest "Since flag" framing (reusing primaryReturnLabel/CommandDeck's WATCH-track label verbatim)
// swapped in at both render sites instead of silently showing nothing.
test("Legacy single panel: WATCH status never shows a fabricated 'from entry' P&L — stockMovePct is a real number but no position was ever entered", async () => {
  const html = await render(legacyPlay({ status: "WATCH", stockMovePct: 4.2, pnlPct: null }));
  assert.doesNotMatch(html, /% from entry/, `must never render a hypothetical move as real P&L, got: ${html}`);
  assert.match(html, /Since flag/, `expected the honest "Since flag" framing, got: ${html}`);
  assert.match(html, /\+4\.2%/);
});

test("Legacy single panel: SKIP status never shows a fabricated 'from entry' P&L either", async () => {
  const html = await render(legacyPlay({ status: "SKIP", stockMovePct: -3.5, pnlPct: null }));
  assert.doesNotMatch(html, /% from entry/, `must never render a hypothetical move as real P&L, got: ${html}`);
  assert.match(html, /Since flag/, `expected the honest "Since flag" framing, got: ${html}`);
  assert.match(html, /-3\.5%/);
});

test("Legacy single panel: OPEN status is unaffected by the WATCH/SKIP gate — still shows the real 'from entry' P&L text (no regression)", async () => {
  const html = await render(legacyPlay({ status: "OPEN", stockMovePct: 4.2, pnlPct: 4.2 }));
  assert.match(html, /4\.2% from entry/);
});

// REGRESSION (2026-11-14 audit finding): LegacyPlayDetailPanel's verdict-band P&L readout used
// to build its "+"/"" prefix off the RAW signed movePct/sinceFlagPct/dayChg value
// (`movePct >= 0 ? "+" : ""`) and hand that same raw value to a separate `toFixed(1)` call.
// Native `toFixed` preserves the original sign even when the rounded magnitude is exactly zero
// (`(-0.03).toFixed(1) === "-0.0"`), so a genuinely-reachable tiny real-world P&L (a position
// barely underwater, or a stock that has barely moved since flagging) rendered the
// self-contradictory "-0.0% from entry" / "-0.0% · Since flag" / "-0.0% today" instead of the
// correct "0.0%". Fixed by switching to the shared, already-correct `fmtPct` (src/lib/fmt-money.ts,
// fixed 2026-10-26) which rounds the magnitude first and reapplies sign.
test("Legacy single panel: a tiny negative pnlPct that rounds to 0.0% never prints a self-contradictory '-0.0% from entry'", () => {
  assert.equal(((-0.03).toFixed(1)), "-0.0", "fixture must be a genuine native-toFixed sign-preserving near-zero case");
});

test("Legacy single panel: OPEN status near-zero pnlPct renders a bare '0.0% from entry', never '-0.0%'", async () => {
  const html = await render(legacyPlay({ status: "OPEN", stockMovePct: -0.03, pnlPct: -0.03 }));
  assert.doesNotMatch(html, /-0\.0% from entry/, `must never render a self-contradictory signed zero, got: ${html}`);
  assert.match(html, /(?<!-)0\.0% from entry/);
});

// REGRESSION (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep): the
// text fix above (switching to `fmtPct`) only closed half the bug. BOTH render sites — the
// PlayTerminal header stream (line ~325) and LegacyPlayDetailPanel's verdict band (line ~86) —
// still derived their bull/bear TONE class from the RAW, pre-rounding `movePct`/
// `legacyPrimaryPnlPct(play)` value, so a value like -0.03 (which `fmtPct` correctly renders as
// flat "0.0%") still painted a decisive "nh-deck-neg" (red) badge — a flat position reading as
// a loser. Fixed by deriving tone from `pctSign`, which shares `fmtPct`'s exact rounding.
test("Legacy single panel: near-zero pnlPct that renders flat '0.0% from entry' paints NEITHER nh-deck-pos NOR nh-deck-neg, in both the header stream and the verdict band", async () => {
  const html = await render(legacyPlay({ status: "OPEN", stockMovePct: -0.03, pnlPct: -0.03 }));
  const spans = [...html.matchAll(/<span([^>]*)>\s*0\.0% from entry<\/span>/g)];
  assert.ok(spans.length >= 2, `expected the text in both PlayTerminal's header AND LegacyPlayDetailPanel's verdict band, got ${spans.length} occurrence(s): ${html}`);
  for (const m of spans) {
    assert.ok(
      !m[1].includes("nh-deck-neg") && !m[1].includes("nh-deck-pos"),
      `a flat-rounding value must never paint a bull/bear tone, got attrs="${m[1]}"`,
    );
  }
});

test("Legacy single panel: a genuine negative pnlPct (-5.2%, well clear of the zero-rounding boundary) still paints nh-deck-neg — the fix doesn't neuter real signal", async () => {
  const html = await render(legacyPlay({ status: "OPEN", stockMovePct: -5.2, pnlPct: -5.2 }));
  const spans = [...html.matchAll(/<span([^>]*)>\s*-5\.2% from entry<\/span>/g)];
  assert.ok(spans.length >= 2, `expected both render sites, got ${spans.length}: ${html}`);
  for (const m of spans) {
    assert.ok(m[1].includes("nh-deck-neg"), `a genuine loss must still paint nh-deck-neg, got attrs="${m[1]}"`);
  }
});

test("Legacy single panel: WATCH status near-zero stockMovePct renders a bare '0.0% · Since flag', never '-0.0%', and paints neither tone", async () => {
  const html = await render(legacyPlay({ status: "WATCH", stockMovePct: -0.03, pnlPct: null }));
  assert.doesNotMatch(html, /-0\.0%/, `must never render a self-contradictory signed zero, got: ${html}`);
  assert.match(html, /0\.0% · Since flag/);
  // Same round-570 tone gap as the "from entry" test above, now on the WATCH/SKIP "Since flag"
  // branch in both PlayTerminal's header and LegacyPlayDetailPanel's verdict band.
  const spans = [...html.matchAll(/<span([^>]*)>\s*0\.0% · Since flag<\/span>/g)];
  assert.ok(spans.length >= 2, `expected both render sites, got ${spans.length}: ${html}`);
  for (const m of spans) {
    assert.ok(
      !m[1].includes("nh-deck-neg") && !m[1].includes("nh-deck-pos"),
      `a flat-rounding value must never paint a bull/bear tone, got attrs="${m[1]}"`,
    );
  }
});

test("Legacy single panel: near-zero stockChangePct ('today' branch) renders flat and toneless in both render sites", async () => {
  const html = await render(
    legacyPlay({ status: "OPEN", pnlPct: null, stockMovePct: null, stockChangePct: -0.03 }),
  );
  assert.doesNotMatch(html, /-0\.0% today/, `must never render a self-contradictory signed zero, got: ${html}`);
  assert.match(html, /0\.0% today/);
  const spans = [...html.matchAll(/<span([^>]*)>\s*0\.0% today<\/span>/g)];
  assert.ok(spans.length >= 2, `expected both render sites, got ${spans.length}: ${html}`);
  for (const m of spans) {
    assert.ok(
      !m[1].includes("nh-deck-neg") && !m[1].includes("nh-deck-pos"),
      `a flat-rounding value must never paint a bull/bear tone, got attrs="${m[1]}"`,
    );
  }
});

// Mobile fallback for the Structure Ladder / Ask Largo read (2026-09-13, operator report: tapping
// a Swing play on a phone showed the position stats but never the Largo panel — the desktop-only
// 3-column `.nh-deck-largo` rail is CSS-hidden below 1100px with no fallback). PlayTerminal now
// mounts a second SwingLargoInsightsPanel wrapped in `.nh-deck-right-largo-mobile`, CSS-gated the
// opposite way so it fills exactly that gap without duplicating the desktop rail. See globals.css.
test("Swing play: mobile Largo fallback mounts (fills the gap below the 1100px 3-column breakpoint)", async () => {
  const html = await render(play({ horizon: "SWING", status: "OPEN" }));
  assert.match(html, /nh-deck-right-largo-mobile/);
  assert.match(html, /nh-deck-largo/); // SwingLargoInsightsPanel's own root class
});

test("0DTE play: no mobile Largo fallback mounted (Swing-only feature)", async () => {
  const html = await render(play({ horizon: "ZERO_DTE", status: "OPEN" }));
  assert.doesNotMatch(html, /nh-deck-right-largo-mobile/);
});

test("Legacy play: no mobile Largo fallback mounted (Swing-only feature)", async () => {
  const html = await render(legacyPlay());
  assert.doesNotMatch(html, /nh-deck-right-largo-mobile/);
});

// DEAD-CODE REMOVAL (Ask Largo standing mandate, 2026-10-24): `legacySinglePanel` unconditionally
// routes every Legacy play to LegacyPlayDetailPanel, even when `initialTab="pnl"` asks for the
// tab bar explicitly — that is exactly why the now-deleted `LegacyPnlPanel` (PnlPanel's old
// LEGACY branch) could never render in production. Pins that behavior: no tab bar markup, and
// the single-panel's own excursion bar (sourced from legacyPrimaryPeakPct/TroughPct, matching
// TradeExcursionGraphic's existing fix from PR #6619) still renders correctly with pnlPct/peak/
// trough null and only the stock* fields populated — proving the deletion changed nothing a real
// Legacy play ever showed.
test("Legacy play: initialTab='pnl' still renders the single-panel view, never a tab bar — stock-fallback excursion bar renders correctly", async () => {
  const html = await render(
    legacyPlay({
      pnlPct: null,
      peak: null,
      trough: null,
      stockMovePct: 6.4,
      stockPeakPct: 11.2,
      stockTroughPct: -3.5,
    }),
    { initialTab: "pnl" },
  );
  assert.doesNotMatch(html, /nh-deck-tabs/);
  assert.match(html, /nh-deck-excursion-graphic/);
  assert.match(html, /\+6\.4%/);
});
