import { test } from "node:test";
import assert from "node:assert/strict";
import {
  terminalPlayFromZeroDte,
  terminalPlayFromHorizon,
  terminalPlayFromClosedSwing,
  terminalPlayFromEdition,
  managementFor,
  refreshSwingManagement,
  parseLevelNum,
  firstSeenIso,
} from "./adapters.ts";
import type { SwingClosedDeckSource } from "@/lib/swing/closed-plays";
import { overlayLegacyQuotes } from "./use-legacy-quotes.ts";
import { swingActionDisplay } from "./play-card-lifecycle.ts";
import { watchForSection } from "@/lib/swing/play-brief-intel";

test("managementFor: RATCHET progress maps -50→0, +100→1; recommendations by P&L", () => {
  assert.equal(managementFor("RATCHET", "OPEN", -50).progress, 0);
  assert.equal(managementFor("RATCHET", "OPEN", 100).progress, 1);
  assert.ok(Math.abs(managementFor("RATCHET", "OPEN", 25).progress! - 0.5) < 1e-9);
  assert.equal(managementFor("RATCHET", "OPEN", 100).recommendation, "TRIM"); // doubled → take partial
  assert.equal(managementFor("RATCHET", "OPEN", -48).recommendation, "SELL"); // near stop
  assert.equal(managementFor("RATCHET", "TRIM", 30).recommendation, "TRIM"); // status wins
  assert.equal(managementFor("SCALE_OUT", "OPEN", 20).progress, null); // tranches, not a track
});

test("managementFor: WATCH/SKIP are candidate-only — no ratchet progress or position management", () => {
  const watch = managementFor("RATCHET", "WATCH", 50);
  assert.equal(watch.recommendation, "HOLD");
  assert.equal(watch.progress, null);
  assert.match(watch.recNote, /Candidate only/);

  const skip = managementFor("RATCHET", "SKIP", -40);
  assert.equal(skip.recommendation, "HOLD");
  assert.equal(skip.progress, null);
  assert.match(skip.recNote, /Gate blocked/);
});

// Regression (2026-11-01, Ask Largo standing mandate — found live via PANW:67's swing play-brief
// briefContentKey still carrying `recommendation:"HOLD"` for a CLOSED play, traced to this shared
// function having no CLOSED branch): before this fix, CLOSED fell into the live P&L logic below
// and produced live-position instructions for a position that no longer exists — "SELL"/"cut and
// preserve capital" on a deep-loss CLOSED row, "TRIM"/"Bank a tranche" on a big-winner RATCHET
// CLOSED row, a bare "HOLD"/"hold while the thesis is intact" on everything in between. Reachable
// in the Command Deck's own Manage tab (renders for every status) and in both board-row badge call
// sites (0DTE + Swing adapters), not just the Ask Largo brief this gap was found from.
test("managementFor: CLOSED has no position left to manage, at every P&L extreme", () => {
  // `progress` is deliberately NOT nulled for CLOSED — it still feeds a historical RATCHET-track
  // marker position from the blended as-managed P&L (ZeroDteCommandPanel.tsx); only the
  // recommendation/recNote text (the actual bug — live-sounding instructions for a dead trade)
  // is pinned to HOLD/"closed" below.
  const deepLoss = managementFor("RATCHET", "CLOSED", -60); // would have been SELL pre-fix
  assert.equal(deepLoss.recommendation, "HOLD");
  assert.equal(deepLoss.progress, 0); // clamped floor of the −50→0/+100→1 track
  assert.match(deepLoss.recNote, /closed/i);
  assert.doesNotMatch(deepLoss.recNote, /preserve capital/);

  const bigWinner = managementFor("RATCHET", "CLOSED", 95); // would have been TRIM pre-fix
  assert.equal(bigWinner.recommendation, "HOLD");
  assert.ok(bigWinner.progress != null && bigWinner.progress > 0.9);
  assert.doesNotMatch(bigWinner.recNote, /Bank a tranche|Take partial/);

  const midRange = managementFor("SCALE_OUT", "CLOSED", 10); // would have read live "HOLD" pre-fix
  assert.equal(midRange.progress, null); // SCALE_OUT never has a RATCHET track to position
  assert.match(midRange.recNote, /closed/i);
  assert.doesNotMatch(midRange.recNote, /thesis holds|thesis is intact/);
});

test("0DTE adapter: rich factors from flow-quality, RATCHET model, allocation + pnl", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "nvda",
    strike: 192,
    status: "OPEN",
    score: 88,
    live_pnl_pct: 64,
    entry_premium: 4.2,
    last_mark: 6.9,
    peak_premium: 7.4,
    trough_premium: 3.9,
    setup: {
      direction: "long",
      dte: 0,
      gamma_regime: "positive",
      flow_quality: { components: { premiumDepth: 20, aggression: 18, sweepIntensity: 16, momentum: 12 } },
      gate: { verdict: "COMMIT", blocks: [] },
      plan: { occ: "O:NVDA260724C00192000" },
      market_aligned: true,
    },
    allocation: { role: "PRIMARY", sizing: "FULL", reasons: ["rank #1 · primary semis"] },
  });
  assert.equal(play.ticker, "NVDA");
  assert.equal(play.direction, "LONG");
  assert.equal(play.contract, "192C · 0DTE");
  assert.equal(play.exitModel, "RATCHET");
  assert.equal(play.factors[0]!.label, "Premium Depth"); // biggest lever leads
  assert.equal(play.gates.find((g) => g.label === "Hard gate")!.ok, true);
  assert.equal(play.allocation!.role, "PRIMARY");
  assert.equal(play.occ, "O:NVDA260724C00192000");
  assert.equal(play.peak, 76); // (7.4/4.2 - 1) * 100
  assert.ok(Math.abs(play.progress! - (64 + 50) / 150) < 1e-9);
});

test("0DTE adapter: lost tape alignment surfaces a thesis-break warning", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "SPY", strike: 584, status: "TRIM", score: 74, live_pnl_pct: 31,
    setup: { direction: "short", dte: 0, market_aligned: false, gate: { verdict: "COMMIT" } },
  });
  assert.equal(play.direction, "SHORT");
  assert.equal(play.contract, "584P · 0DTE");
  assert.equal(play.thesisBreak!.level, "warn");
  assert.match(play.thesisBreak!.note!, /alignment lost/);
});

test("horizon adapter: SCALE_OUT model, reason as note, mid as mark", () => {
  const play = terminalPlayFromHorizon({
    ticker: "pltr", direction: "LONG", horizon: "SWING", score: 77, status: "WATCH", reason: "momentum 90%, accumulation 88%",
    contract: { strike: 52, right: "C", expiry: "2026-08-07", dte: 14, mid: 2.32 },
  });
  assert.equal(play.horizon, "SWING");
  assert.equal(play.exitModel, "SCALE_OUT");
  assert.equal(play.contract, "52C · 14DTE");
  assert.equal(play.mark, 2.32);
  assert.match(play.recNote!, /momentum 90%/);
  assert.equal(play.progress, null); // scale-out → tranches, no ratchet track
});

test("horizon adapter (PR-12 de-hardcode): real factors/regime/thesisBreak flow from the serving meta", () => {
  const play = terminalPlayFromHorizon({
    ticker: "pltr", direction: "LONG", horizon: "SWING", score: 77, status: "WATCH",
    contract: { strike: 52, right: "C", expiry: "2026-08-07", dte: 14, mid: 2.32 },
    factors: [{ label: "Structure", points: 24 }, { label: "Flow", points: 15 }],
    regime: "Breakout continuation · regime 0.60",
    thesisBreak: { level: "warn", note: "thin read — 3/7 pillars grounded" },
  });
  assert.equal(play.factors[0]!.label, "Structure"); // real pillar contributions, no longer []
  assert.equal(play.regime, "Breakout continuation · regime 0.60"); // no longer null
  assert.equal(play.thesisBreak!.level, "warn"); // no longer a hardcoded 'intact'
});

// Live repro (SWING:AAPL:40, #4076): a row whose feature_vector.evidence_score was transiently
// missing while pil_* factors survived showed score:0 next to real non-zero factors with no
// disclosure anywhere outside HorizonPlay/play-brief-lane-rank.ts's own scoreWithheld handling —
// adapters.ts never received the flag at all. Threaded through so any TerminalPlay consumer
// (Command Deck score badge, "Why this play" fallback) can tell a withheld 0 from a real one.
test("horizon adapter: scoreWithheld threads through from HorizonDeckSource to TerminalPlay", () => {
  const withheld = terminalPlayFromHorizon({
    ticker: "aapl", direction: "LONG", horizon: "SWING", score: 0, scoreWithheld: true, status: "HOLD",
    contract: { strike: 335, right: "C", expiry: "2026-09-25", dte: 5 },
  });
  assert.equal(withheld.score, 0);
  assert.equal(withheld.scoreWithheld, true);

  const real = terminalPlayFromHorizon({
    ticker: "msft", direction: "LONG", horizon: "SWING", score: 0, status: "WATCH",
    contract: { strike: 500, right: "C", expiry: "2026-09-25", dte: 5 },
  });
  assert.equal(real.score, 0);
  assert.equal(real.scoreWithheld, undefined, "a genuinely-scored 0 must not be flagged withheld");
});

// Ask Largo standing mandate, 2026-10-26 (#4076 comment 6410025245): entry_context.budget_verdict
// (swing commit.ts's budgetVerdictStamp) threads through terminalPlayFromHorizon the same way
// entry_context.cortex already does — parsed structurally via parseBudgetVerdictStamp, never
// trusted raw, honestly null/undefined when absent.
test("horizon adapter: budgetVerdict threads through from HorizonDeckSource to TerminalPlay, parsed structurally", () => {
  const raw = {
    blocked: false,
    blockedDimensions: [],
    enforce: true,
    candidateRiskUsd: 500,
    perPositionConstrained: true,
    perPositionLimitUsd: 2000,
    portfolioConstrained: true,
    portfolioLimitUsd: 6000,
    portfolioObservedUsd: 1500,
  };
  const play = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 70, status: "OPEN",
    contract: { strike: 140, right: "C", expiry: "2026-11-06", dte: 14, mid: 5.5 },
    budgetVerdict: raw,
  });
  assert.deepEqual(play.budgetVerdict, raw);

  const noVerdict = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 70, status: "WATCH",
    contract: { strike: 140, right: "C", expiry: "2026-11-06", dte: 14, mid: 5.5 },
  });
  assert.equal(noVerdict.budgetVerdict, null, "a WATCH candidate has no commit-time budget read — honest absence");

  const malformed = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 70, status: "OPEN",
    contract: { strike: 140, right: "C", expiry: "2026-11-06", dte: 14, mid: 5.5 },
    budgetVerdict: { garbage: true },
  });
  assert.equal(malformed.budgetVerdict, null, "a malformed/foreign blob must never be trusted raw");
});

// Live repro (GET /api/market/swing/record, 2026-10-16): AMZN positionId 48 (rootPositionId 44)
// and AAPL positionId 40 (rootPositionId 37) — both ROLLED chains — served a fabricated literal
// `"score": 0` on the CLOSED tab because closed-plays.ts's closedDeckSourceFromRow never flagged
// its own 0-fallback. terminalPlayFromClosedSwing is the ONE place that bridges
// SwingClosedDeckSource into terminalPlayFromHorizon; before this fix it built that bridging
// object literal with no `scoreWithheld` key at all, so the sibling test just above
// (`terminalPlayFromHorizon` forwards the flag correctly) never actually fired for a closed swing
// play — the flag was always undefined going in, regardless of the source row.
test("closed-swing adapter: scoreWithheld threads through from SwingClosedDeckSource to TerminalPlay (rolled-chain repro)", () => {
  const closedSrc: SwingClosedDeckSource = {
    positionId: 48,
    ticker: "AMZN",
    direction: "LONG",
    horizon: "SWING",
    score: 0,
    scoreWithheld: true,
    status: "CLOSED",
    reason: "closed — BREAKOUT thesis",
    contract: { strike: 245, right: "C", expiry: "2026-10-09", dte: 0 },
  };
  const play = terminalPlayFromClosedSwing(closedSrc);
  assert.equal(play.score, 0);
  assert.equal(play.scoreWithheld, true, "a rolled-chain's fabricated 0 must reach TerminalPlay flagged, not bare");

  const realClosedSrc: SwingClosedDeckSource = { ...closedSrc, positionId: 14, score: 77, scoreWithheld: undefined };
  const realPlay = terminalPlayFromClosedSwing(realClosedSrc);
  assert.equal(realPlay.score, 77);
  assert.equal(realPlay.scoreWithheld, undefined, "a genuinely-scored closed play must not be flagged withheld");
});

test("horizon adapter (PR-12): thesisBreak DERIVES from setupState; INVALIDATED → break", () => {
  const invalid = terminalPlayFromHorizon({
    ticker: "x", direction: "LONG", horizon: "SWING", score: 61, setupState: "INVALIDATED",
    contract: { strike: 10, right: "C", expiry: "2026-08-07", dte: 14 },
  });
  assert.equal(invalid.thesisBreak!.level, "break");
  const live = terminalPlayFromHorizon({
    ticker: "y", direction: "LONG", horizon: "SWING", score: 61, setupState: "TRIGGERED",
    contract: { strike: 10, right: "C", expiry: "2026-08-07", dte: 14 },
  });
  assert.equal(live.thesisBreak!.level, "intact");
});

// Live repro 2026-10-08 (Ask Largo standing mandate, sibling of #5693's play-brief fix):
// horizonPlayFromBangerPosition (banger-lane-merge.ts) stamps thesisLevel:"intact" on EVERY
// Banger-origin ledger row regardless of price action — a Command Deck consumer that forwarded
// that straight through would render "✓ thesis intact" for a position down -59.1% P&L. This
// adapter must suppress it to "unknown" (the same honest default the PR-12 DERIVES test above
// uses for "no real dossier") whenever `regime` carries the stamped-constant Banger fingerprint,
// exactly as thesisHealthUncalibrated() already does for the aggregate score.
test("horizon adapter: Banger-origin thesisLevel:'intact' is suppressed to 'unknown', never rendered as a real thesis read", () => {
  const banger = terminalPlayFromHorizon({
    ticker: "cri", direction: "LONG", horizon: "SWING", score: 62, status: "COMMIT",
    contract: { strike: 35, right: "C", expiry: "2026-10-16", dte: 8, mid: 0.225 },
    liveStatus: "OPEN",
    livePnlPct: -59.1,
    regime: "BREAKOUT · BANGER",
    thesisBreak: { level: "intact", note: "below the 2× partial and above the hard stop" },
  });
  assert.equal(banger.thesisBreak!.level, "unknown", "a fabricated 'intact' must never survive for a Banger-origin row");
  assert.equal(banger.thesisBreak!.note, "below the 2× partial and above the hard stop", "the real mechanical note is still useful and must be kept");
  assert.equal(banger.bangerOrigin, true, "the stable origin marker downstream Largo guards read must be set");

  // A NATIVE swing position's real thesisBreak read (not Banger-origin) must be untouched.
  const native = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 70, status: "COMMIT",
    contract: { strike: 500, right: "C", expiry: "2026-10-16", dte: 8, mid: 5 },
    liveStatus: "OPEN",
    livePnlPct: -59.1,
    regime: "Breakout continuation · regime 0.60",
    thesisBreak: { level: "intact", note: "thesis intact — structure holding" },
  });
  assert.equal(native.thesisBreak!.level, "intact", "a real, non-Banger thesis read must not be suppressed");
  assert.notEqual(native.bangerOrigin, true, "a native swing row must never be flagged as Banger-origin");
});

// BUG FIX (2026-10-24, Ask Largo standing mandate, live repro BMNR — Command Deck's "Regime"
// stat, PlayTerminal.tsx's play-detail panel AND SwingCockpitStrip.tsx's lane-level headline):
// the sibling test above already constructs a Banger-origin row with `regime: "BREAKOUT ·
// BANGER"` and correctly asserts the derived `thesisBreak` is suppressed — but never checks
// `TerminalPlay.regime` itself, which is the SAME sentinel passed straight through unguarded
// (`regime: src.regime ?? null` previously, with no BANGER_LEDGER_REGIME_LABEL check). Every
// other consumer of this exact sentinel (thesisHealthUncalibrated in thesis-health.ts,
// watchForSection in play-brief-intel.ts, attachThesisExplanation in serving-lane.ts, and this
// same file's own thesisBreak guard immediately above) treats it as an internal "no real
// per-position dossier" fingerprint, never a value fit for display. `TerminalPlay.regime` alone
// skipped that treatment, so PlayTerminal.tsx's play-detail panel rendered a literal
// "Regime: BREAKOUT · BANGER" line, and SwingCockpitStrip.tsx's lane-level cockpit header (which
// picks the first play in the whole Swing book with any truthy `regime`) rendered the same
// sentinel as if it characterized the CURRENT MARKET REGIME for the entire Swing lane — live
// repro BMNR. With CLAUDE.md's own count that 78/81 of the live committed Swing book is
// Banger-origin, this was the dominant rendered state of both surfaces, not an edge case. Fix:
// suppress the sentinel to null at the same point every other consumer already does, leaving the
// real internal `src.regime` value (still carrying the sentinel) untouched for
// computeSwingThesisHealth's own correct detection a few lines above in the adapter.
test("horizon adapter: Banger-origin regime sentinel ('BREAKOUT · BANGER') is suppressed to null, never rendered as a real regime read", () => {
  const banger = terminalPlayFromHorizon({
    ticker: "bmnr", direction: "LONG", horizon: "SWING", score: 62, status: "COMMIT",
    contract: { strike: 35, right: "C", expiry: "2026-10-16", dte: 8, mid: 0.225 },
    liveStatus: "OPEN",
    livePnlPct: -10,
    regime: "BREAKOUT · BANGER",
  });
  assert.equal(banger.regime, null, "the internal Banger-ledger sentinel must never surface as a displayed regime read");
  assert.equal(banger.bangerOrigin, true, "the stable origin marker must survive even though regime itself is nulled for display");

  // A NATIVE swing position's real regime read (not Banger-origin) must be untouched.
  const native = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 70, status: "COMMIT",
    contract: { strike: 500, right: "C", expiry: "2026-10-16", dte: 8, mid: 5 },
    liveStatus: "OPEN",
    livePnlPct: -10,
    regime: "Breakout continuation · regime 0.60",
  });
  assert.equal(native.regime, "Breakout continuation · regime 0.60", "a real, non-Banger regime read must not be suppressed");
  assert.notEqual(native.bangerOrigin, true, "a native swing row must never be flagged as Banger-origin");
});

// BUG FIX (2026-10-25, Ask Largo standing mandate, live repro HAL/CLF/NET): the two tests above
// each prove ONE adapter-level guard in isolation, but neither ever fed the adapter's OUTPUT into
// a real downstream Largo consumer — which is exactly how this regression shipped in the first
// place. `play-brief-intel.ts`'s `bangerOriginNoRealThesis` used to re-check
// `play.regime === BANGER_LEDGER_REGIME_LABEL` on the TerminalPlay the test above just proved has
// `regime: null`, so that check could never fire; its own regression tests caught this only because
// they constructed a `TerminalPlay` fixture directly with `regime: BANGER_LEDGER_REGIME_LABEL`,
// bypassing this real adapter entirely. This test goes end-to-end through the actual pipeline
// (`terminalPlayFromHorizon` -> `watchForSection`) a real swing play-brief uses, so a future change
// to either function that reopens the same gap fails here, not just in production.
test("end-to-end: a Banger-origin row's thesis line is suppressed through the REAL terminalPlayFromHorizon -> watchForSection pipeline, not just a hand-built fixture", () => {
  const bangerPlay = terminalPlayFromHorizon({
    ticker: "hal", direction: "LONG", horizon: "SWING", score: 55, status: "COMMIT",
    contract: { strike: 30, right: "C", expiry: "2026-11-20", dte: 26, mid: 1.1 },
    liveStatus: "OPEN",
    livePnlPct: -4.2,
    regime: "BREAKOUT · BANGER",
    thesisBreak: { level: "intact", note: "Engine B scale-out — whole-market breakout" },
  });
  assert.equal(bangerPlay.regime, null);
  assert.equal(bangerPlay.bangerOrigin, true);

  const section = watchForSection(
    {
      play: bangerPlay,
      asOf: "2026-10-25 09:30 ET",
      sessionDate: "2026-10-25",
      scanAsOf: null,
      scanSessionDay: null,
      laneRows: [],
      meridian: null,
      ecosystem: null,
      vector: null,
    },
    "open",
  );
  assert.doesNotMatch(
    section.body,
    /Thesis \*\*/,
    `a Banger-origin row must never render a self-contradictory Thesis line through the real adapter pipeline, got: ${section.body}`,
  );
  assert.doesNotMatch(section.body, /Engine B scale-out/);
});

test("horizon adapter (PR-12): LEAPS / un-enriched caller is UNCHANGED — legacy literals preserved", () => {
  // No swing reads supplied (the live LEAPS path): factors []/regime null/thesisBreak intact — exactly as before.
  const play = terminalPlayFromHorizon({
    ticker: "aapl", direction: "LONG", horizon: "LEAPS", score: 70,
    contract: { strike: 200, right: "C", expiry: "2026-10-16", dte: 84, mid: 12.5 },
  });
  assert.deepEqual(play.factors, []);
  assert.equal(play.regime, null);
  assert.equal(play.thesisBreak!.level, "intact");
});

test("horizon adapter: tierLabel is honestly null, never the documented-backwards convictionFromScore mapping — SWING and LEAPS, any score", () => {
  // SWING/LEAPS (HorizonDeckSource) carries no pinned tier/conviction field, unlike 0DTE/Legacy.
  // This used to fall back to convictionFromScore — the exact score->letter mapping
  // nighthawk-tiers.ts's own header documents as empirically INVERTED for the product it was
  // calibrated on (A+ >=70 scored worst, B 40-54 scored best) — never validated for swing's own,
  // differently-shaped score distribution. Regression: no score, however high or low, should ever
  // produce a computed tierLabel here; it must stay null.
  const highScoreSwing = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 92, status: "WATCH",
    contract: { strike: 200, right: "C", expiry: "2026-10-16", dte: 14, mid: 5 },
  });
  assert.equal(highScoreSwing.tierLabel, null);

  const lowScoreSwing = terminalPlayFromHorizon({
    ticker: "xyz", direction: "SHORT", horizon: "SWING", score: 3, status: "COMMIT",
    contract: { strike: 10, right: "P", expiry: "2026-10-16", dte: 14, mid: 1 },
  });
  assert.equal(lowScoreSwing.tierLabel, null);

  const leapsPlay = terminalPlayFromHorizon({
    ticker: "aapl", direction: "LONG", horizon: "LEAPS", score: 70,
    contract: { strike: 200, right: "C", expiry: "2026-10-16", dte: 84, mid: 12.5 },
  });
  assert.equal(leapsPlay.tierLabel, null);
});

test("edition adapter: dossier factors, PLAN model, WATCH status (no morning confirm)", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 82,
    factor_breakdown: { flow: 30, tech: 22, positioning: 16, smart_money: 10, news: 0 },
  });
  assert.equal(play.horizon, "LEGACY");
  assert.equal(play.exitModel, "PLAN");
  assert.equal(play.status, "WATCH");
  assert.equal(play.factors[0]!.label, "Flow");
  assert.ok(!play.factors.some((f) => f.label === "News")); // 0 dropped
  assert.equal(play.contract, "Rank 1 · next session"); // no options_play → rank fallback
});

// ════════════════════════════════════════════════════════════════════════════════════
// Enriched Legacy (edition) adapter — entry parsing, morning confirm, gates, pulled
// ════════════════════════════════════════════════════════════════════════════════════

test("edition adapter: parseEntryMid from entry_range (two-price range → midpoint)", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 75,
    entry_range: "$192.50 – $195.00",
  });
  assert.equal(play.entry, 193.75);
});

test("edition adapter: stock entry mid drives entry; option premium on entryCostPerContract", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 2, score: 80,
    entry_range: "$190.00 – $195.00",
    entry_premium: 3.5,
  });
  assert.equal(play.entry, 192.5);
  assert.equal(play.entryCostPerContract, 3.5);
});

test("edition adapter: options_play replaces rank-based contract label", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "long", rank: 3, score: 70,
    options_play: "Aug 15 $260 Call",
  });
  assert.equal(play.contract, "Aug 15 $260 Call");
});

test("edition adapter: morning CONFIRMED → status OPEN, regime 'pre-market CONFIRMED', thesis intact", () => {
  const play = terminalPlayFromEdition({
    ticker: "META", direction: "long", rank: 1, score: 85,
    morning_status: "CONFIRMED",
  });
  assert.equal(play.status, "OPEN");
  assert.equal(play.regime, "pre-market CONFIRMED");
  assert.equal(play.thesisBreak!.level, "intact");
  assert.match(play.recNote!, /confirmed/i);
  assert.equal(play.recommendation, "BUY", "CONFIRMED morning status → BUY recommendation");
});

test("edition adapter: morning INVALIDATED → status SKIP, thesis break, recommendation SELL", () => {
  const play = terminalPlayFromEdition({
    ticker: "AMD", direction: "long", rank: 2, score: 60,
    morning_status: "INVALIDATED",
    morning_reason: "gap down through stop level",
  });
  assert.equal(play.status, "SKIP");
  assert.equal(play.thesisBreak!.level, "break");
  assert.match(play.thesisBreak!.note!, /gap down/);
  assert.equal(play.recommendation, "SELL");
  assert.equal(play.regime, "INVALIDATED — pulled");
});

test("edition adapter: morning DEGRADED → status WATCH, thesis warn", () => {
  const play = terminalPlayFromEdition({
    ticker: "COIN", direction: "long", rank: 3, score: 55,
    morning_status: "DEGRADED",
    morning_reason: "crypto sentiment shifted overnight",
  });
  assert.equal(play.status, "WATCH");
  assert.equal(play.thesisBreak!.level, "warn");
  assert.match(play.recNote!, /DEGRADED/);
});

test("edition adapter: pulled play → status SKIP (PULLED pill), thesis break, recommendation SELL", () => {
  const play = terminalPlayFromEdition({
    ticker: "BABA", direction: "long", rank: 4, score: 50,
    pulled: true,
    pulled_reason: "earnings pre-announcement risk",
  });
  assert.equal(play.status, "SKIP");
  assert.equal(play.pulled, true);
  assert.equal(play.thesisBreak!.level, "break");
  assert.match(play.thesisBreak!.note!, /earnings/);
  assert.equal(play.recommendation, "SELL");
  assert.match(play.recNote!, /PULLED/);
});

test("edition adapter: INVALIDATED that also carries pulled=true (the real morning-verdict-persist latch) still shows the exact invalidated copy, not the generic pulled fallback", () => {
  // morning-verdict-persist.ts's INVALIDATED verdict always engages the one-way `pulled` latch, so
  // both fields are true together in production — checking `pulled` before `ms === "INVALIDATED"`
  // would silently shadow this exact, member-requested copy with the generic pulled_reason text.
  const play = terminalPlayFromEdition({
    ticker: "AMD", direction: "long", rank: 2, score: 60,
    pulled: true,
    pulled_reason: "gate: INVALIDATED (morning confirm)",
    morning_status: "INVALIDATED",
    morning_reason: "gap down through stop level",
  });
  assert.equal(play.thesisBreak!.level, "break");
  assert.match(play.thesisBreak!.note!, /^The play has been invalidated at pre-market screening/);
  assert.match(play.thesisBreak!.note!, /gap down through stop level/);
  assert.match(play.recNote!, /^The play has been invalidated at pre-market screening/);
  assert.equal(play.recommendation, "SELL");
});

test("edition adapter: CONFIRMED + swing_promoted → swingPromoted true and recNote says 'moved to Swings Open'", () => {
  const play = terminalPlayFromEdition({
    ticker: "CRWV", direction: "long", rank: 1, score: 80,
    morning_status: "CONFIRMED",
    swing_promoted: true,
  });
  assert.equal(play.swingPromoted, true);
  assert.match(play.recNote!, /the play is still active and moved to Swings Open/);
});

test("edition adapter: CONFIRMED but NOT promoted (e.g. 'no chain rows') → swingPromoted false, generic confirmed recNote", () => {
  const play = terminalPlayFromEdition({
    ticker: "SKHY", direction: "long", rank: 1, score: 80,
    morning_status: "CONFIRMED",
    swing_promoted: false,
  });
  assert.equal(play.swingPromoted, false);
  assert.match(play.recNote!, /thesis intact, entry levels hold/);
  assert.doesNotMatch(play.recNote!, /Swings Open/);
});

test("edition adapter: gate_promoted with gate_warnings → gates array with ok:false entries", () => {
  const play = terminalPlayFromEdition({
    ticker: "SHOP", direction: "long", rank: 1, score: 72,
    gate_promoted: true,
    gate_warnings: ["band_detached", "stale_quote_basis"],
  });
  assert.equal(play.gates.length, 2);
  assert.equal(play.gates[0]!.label, "band_detached");
  assert.equal(play.gates[0]!.ok, false);
  assert.equal(play.gates[1]!.label, "stale_quote_basis");
});

test("edition adapter: gate_promoted false with warnings → no gates surfaced", () => {
  const play = terminalPlayFromEdition({
    ticker: "PLTR", direction: "long", rank: 2, score: 65,
    gate_promoted: false,
    gate_warnings: ["band_detached"],
  });
  assert.equal(play.gates.length, 0);
});

test("edition adapter: exit_style 'scale_out' → exitModel SCALE_OUT", () => {
  const play = terminalPlayFromEdition({
    ticker: "MSTR", direction: "long", rank: 1, score: 78,
    exit_style: "scale_out",
  });
  assert.equal(play.exitModel, "SCALE_OUT");
});

test("edition adapter: thesis text used as recNote when no morning status", () => {
  const play = terminalPlayFromEdition({
    ticker: "SOFI", direction: "long", rank: 1, score: 70,
    thesis: "Fintech breakout on strong Q2 guidance above consensus",
  });
  assert.match(play.recNote!, /Fintech breakout/);
});

test("edition adapter: tier factors threaded from publish-context tier blob", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 48, conviction: "A",
    tier: {
      tier: "A",
      factors: [
        { label: "Prime score band", direction: "up" as const, detail: "Score 48 sits in 40-54." },
        { label: "Strong signal breadth", direction: "up" as const, detail: "4 of 9 dimensions confirming." },
      ],
    },
  });
  assert.equal(play.tierLabel, "A");
  assert.equal(play.tierFactors?.length, 2);
  assert.equal(play.tierFactors![0].label, "Prime score band");
  assert.equal(play.tierFactors![0].direction, "up");
  assert.equal(play.tierFactors![1].label, "Strong signal breadth");
});

test("edition adapter: tierLabel falls back to conviction when tier blob is absent", () => {
  const play = terminalPlayFromEdition({
    ticker: "AMD", direction: "long", rank: 1, score: 50, conviction: "B",
  });
  assert.equal(play.tierLabel, "B");
  assert.equal(play.tierFactors, null);
});

test("0DTE adapter: committed OPEN with aged-out gate context still passes the Hard gate (9-6b)", () => {
  // A refresh-lane committed play whose setup.gate aged to null must NOT render '✗ Hard gate'.
  const play = terminalPlayFromZeroDte({
    ticker: "nvda", strike: 190, status: "OPEN", score: 80, live_pnl_pct: 12, entry_premium: 4, last_mark: 4.5,
    setup: { direction: "long", gate: null, market_aligned: null },
  });
  const hard = play.gates.find((g) => g.label === "Hard gate")!;
  assert.equal(hard.ok, true); // working status passes even with null gate
});

test("0DTE adapter: null tape-alignment is UNKNOWN — not a green tape-align gate nor 'intact' (9-6c)", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "amd", strike: 170, status: "WATCH", score: 66,
    setup: { direction: "long", gate: { verdict: "WATCH" }, market_aligned: null },
  });
  const tape = play.gates.find((g) => g.label === "Tape align")!;
  assert.equal(tape.ok, false); // null is not a confirmed pass
  assert.equal(play.thesisBreak?.level, "unknown"); // neither intact nor degrading
});

test("0DTE adapter: market_aligned false → warn 'tape alignment lost'; true → intact + tape-align ok", () => {
  const lost = terminalPlayFromZeroDte({ ticker: "x", status: "WATCH", setup: { direction: "long", market_aligned: false } });
  assert.equal(lost.thesisBreak?.level, "warn");
  const aligned = terminalPlayFromZeroDte({ ticker: "y", status: "WATCH", setup: { direction: "long", market_aligned: true } });
  assert.equal(aligned.thesisBreak?.level, "intact");
  assert.equal(aligned.gates.find((g) => g.label === "Tape align")!.ok, true);
});

// ════════════════════════════════════════════════════════════════════════════════════
// EDGE/BOUNDARY expansion — every render-state path through terminalPlayFromZeroDte and
// the managementFor truth table. Each case asserts a real branch, not filler.
// ════════════════════════════════════════════════════════════════════════════════════

const hardGate = (p: ReturnType<typeof terminalPlayFromZeroDte>) => p.gates.find((g) => g.label === "Hard gate")!;
const tapeGate = (p: ReturnType<typeof terminalPlayFromZeroDte>) => p.gates.find((g) => g.label === "Tape align")!;

// ── Hard gate across EVERY status × gate-verdict combination (9-6b) ────────────────────
// isCommitted = OPEN|HOLD|TRIM|CLOSED. Hard gate ok = (verdict==="COMMIT") OR isCommitted.
// CLOSED must never re-litigate today's refresh-lane BLOCKED gate (prod SPY 2026-07-28).
test("0DTE adapter: Hard gate ok for EVERY working status even with a null gate (refresh-lane)", () => {
  for (const status of ["OPEN", "HOLD", "TRIM"] as const) {
    const p = terminalPlayFromZeroDte({ ticker: "nvda", status, setup: { direction: "long", gate: null } });
    assert.equal(hardGate(p).ok, true, `${status} + null gate must pass the Hard gate`);
    assert.equal(p.status, status);
  }
});

test("0DTE adapter: WATCH/SKIP fails the Hard gate unless gate verdict is COMMIT", () => {
  for (const status of ["WATCH", "SKIP"] as const) {
    const blocked = terminalPlayFromZeroDte({ ticker: "amd", status, setup: { direction: "long", gate: { verdict: "WATCH" } } });
    assert.equal(hardGate(blocked).ok, false, `${status} + non-COMMIT gate must fail the Hard gate`);
    const committed = terminalPlayFromZeroDte({ ticker: "amd", status, setup: { direction: "long", gate: { verdict: "COMMIT" } } });
    assert.equal(hardGate(committed).ok, true, `${status} + COMMIT gate passes the Hard gate`);
  }
});

test("0DTE adapter: CLOSED always passes Hard gate (committed — never re-litigate refresh BLOCKED)", () => {
  const blocked = terminalPlayFromZeroDte({
    ticker: "spy", status: "CLOSED",
    setup: { direction: "long", gate: { verdict: "BLOCKED" } },
  });
  assert.equal(hardGate(blocked).ok, true);
  const nullGate = terminalPlayFromZeroDte({ ticker: "meta", status: "CLOSED", setup: { direction: "long", gate: null } });
  assert.equal(hardGate(nullGate).ok, true);
});

// ── direction / contract label (long=C, short=P) + strike & dte fallbacks ──────────────
test("0DTE adapter: SHORT put uses P and the setup top_strike when src.strike is absent", () => {
  const p = terminalPlayFromZeroDte({ ticker: "spx", status: "OPEN", setup: { direction: "short", dte: 0, top_strike: 6300 } });
  assert.equal(p.direction, "SHORT");
  assert.equal(p.contract, "6300P · 0DTE"); // strike from setup.top_strike, right P
});

test("0DTE adapter: actual_dte_at_commit overrides setup.dte in contract label", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda",
    status: "WATCH",
    setup: { direction: "long", dte: 0, actual_dte_at_commit: 2, top_strike: 180 },
  });
  assert.equal(p.contract, "180C · 2DTE");
});

test("0DTE adapter: missing strike → '?', non-zero dte → 'NDTE', null dte → '?DTE'", () => {
  const noStrike = terminalPlayFromZeroDte({ ticker: "x", status: "OPEN", setup: { direction: "long", dte: 2 } });
  assert.equal(noStrike.contract, "?C · 2DTE"); // strike unknown, 2-day contract
  const nullDte = terminalPlayFromZeroDte({ ticker: "y", strike: 100, status: "OPEN", setup: { direction: "long" } });
  assert.equal(nullDte.contract, "100C · ?DTE"); // dte absent
});

test("0DTE adapter: src.strike takes precedence over setup.top_strike", () => {
  const p = terminalPlayFromZeroDte({ ticker: "z", strike: 500, status: "OPEN", setup: { direction: "long", dte: 0, top_strike: 999 } });
  assert.equal(p.contract, "500C · 0DTE");
});

test("0DTE adapter: thesis_first on setup surfaces as thesisFirst on TerminalPlay", () => {
  const thesisFirst = {
    thesis: {
      ticker: "NVDA",
      direction: "long" as const,
      rail_scores: { FLOW: 88, BREAKOUT: 84 },
      rails_fired: ["FLOW", "BREAKOUT"] as const,
      systems_aligned: 2,
      trade_archetype: "BREAKOUT" as const,
      archetype_score: 82,
      structural_state: "TRIGGERED" as const,
      trigger_price: 181.5,
      summaries: {},
    },
    archetype_gates: { verdict: "PASS" as const, archetype: "BREAKOUT" as const, blocks: [], notes: [] },
    expression: null,
    rank_tier: "A" as const,
  };
  const p = terminalPlayFromZeroDte({
    ticker: "nvda",
    status: "WATCH",
    setup: { direction: "long", dte: 0, thesis_first: thesisFirst },
  });
  assert.equal(p.thesisFirst?.rank_tier, "A");
  assert.equal(p.thesisFirst?.thesis.systems_aligned, 2);
});

test("0DTE adapter: rehydrates thesisFirst from compact entry_context blob on ledger rows", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "crml",
    status: "CLOSED",
    setup: { direction: "long", dte: 3 },
    thesis_first_blob: {
      rail_scores: { FLOW: 72 },
      rails_fired: ["FLOW"],
      summaries: { FLOW: "campaign" },
      systems_aligned: 1,
      trade_archetype: "FLOW_FOLLOWING",
      archetype_score: 72,
      structural_state: "TRIGGERED",
      trigger_price: 12.5,
      rank_tier: "B",
      archetype_gate: "PASS",
      archetype_blocks: [],
      disagreeing_rails: [],
    },
  });
  assert.equal(p.thesisFirst?.rank_tier, "B");
  assert.equal(p.thesisFirst?.thesis.ticker, "CRML");
  assert.equal(p.thesisFirst?.thesis.rail_scores.FLOW, 72);
});

test("0DTE adapter: committed row strips a thesisFirst.expression that names a DIFFERENT contract than the real trade", () => {
  // Live repro 2026-10-21 (NVDA): the real committed contract was 217.5C expiring today
  // (0DTE), but the thesis/contract-engine's generic cross-DTE "optimal expression" layer
  // (contract-engine.ts's pickBestExpression, which deliberately considers 2-5 DTE when
  // 0DTE IV is rich) had frozen a DIFFERENT contract — 222.5C expiring 2 days out — into
  // entry_context.thesis_first at commit time. The Command Deck's "Why we picked it" panel
  // rendered that frozen, never-traded 222.5C/2DTE line directly under the real 217.5C/0DTE
  // position, telling the member the wrong contract was the rationale for their actual trade.
  const p = terminalPlayFromZeroDte({
    ticker: "nvda",
    status: "OPEN",
    strike: 217.5,
    setup: { direction: "long", dte: 0, actual_dte_at_commit: 0, top_strike: 217.5 },
    thesis_first_blob: {
      rail_scores: { FLOW: 59 },
      rails_fired: ["FLOW"],
      summaries: {},
      systems_aligned: 1,
      trade_archetype: "MOMENTUM_CONTINUATION",
      archetype_score: 62,
      structural_state: null,
      trigger_price: null,
      rank_tier: "WATCH",
      archetype_gate: "PASS",
      archetype_blocks: [],
      disagreeing_rails: [],
      expression_horizon: "ZERO_DTE",
      expression_dte: 2,
      expression_strike: 222.5,
      expression_expiry: "2026-10-23",
      expression_score: 100,
      expression_rationale: "2026-10-23 222.5C · score 100",
    },
  });
  // The real trade is unaffected (strike label still reads the actual 217.5C/0DTE contract)...
  assert.equal(p.contract, "217.5C · 0DTE");
  // ...and the mismatched expression is stripped so "Why we picked it" can't show a contract
  // the member was never actually in. The rest of the thesis (archetype/tier/evidence) survives.
  assert.equal(p.thesisFirst?.expression, null);
  assert.equal(p.thesisFirst?.rank_tier, "WATCH");
});

test("0DTE adapter: a pre-commit WATCH row keeps its forward-looking expression even if it names a different DTE", () => {
  // No trade has happened yet for a WATCH row, so the contract-engine's cross-DTE
  // recommendation is a legitimate forward-looking idea, not a mismatch to hide.
  const p = terminalPlayFromZeroDte({
    ticker: "nvda",
    status: "WATCH",
    strike: 217.5,
    setup: { direction: "long", dte: 0, top_strike: 217.5 },
    thesis_first_blob: {
      rail_scores: { FLOW: 59 },
      rails_fired: ["FLOW"],
      summaries: {},
      systems_aligned: 1,
      trade_archetype: "MOMENTUM_CONTINUATION",
      archetype_score: 62,
      structural_state: null,
      trigger_price: null,
      rank_tier: "WATCH",
      archetype_gate: "PASS",
      archetype_blocks: [],
      disagreeing_rails: [],
      expression_horizon: "ZERO_DTE",
      expression_dte: 2,
      expression_strike: 222.5,
      expression_expiry: "2026-10-23",
      expression_score: 100,
      expression_rationale: "2026-10-23 222.5C · score 100",
    },
  });
  assert.equal(p.thesisFirst?.expression?.contract?.strike, 222.5);
});

test("0DTE adapter: committed row with a MATCHING expression contract is left untouched", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "qqq",
    status: "OPEN",
    strike: 725,
    setup: { direction: "long", dte: 0, actual_dte_at_commit: 0, top_strike: 725 },
    thesis_first_blob: {
      rail_scores: { FLOW: 63 },
      rails_fired: ["FLOW"],
      summaries: {},
      systems_aligned: 1,
      trade_archetype: "CATALYST_CONTINUATION",
      archetype_score: 60,
      structural_state: null,
      trigger_price: null,
      rank_tier: "WATCH",
      archetype_gate: "PASS",
      archetype_blocks: [],
      disagreeing_rails: [],
      expression_horizon: "ZERO_DTE",
      expression_dte: 0,
      expression_strike: 725,
      expression_expiry: "2026-10-21",
      expression_score: 100,
      expression_rationale: "2026-10-21 725C · score 100",
    },
  });
  assert.equal(p.thesisFirst?.expression?.contract?.strike, 725);
});

// ── missing setup entirely ─────────────────────────────────────────────────────────────
test("0DTE adapter: NO setup at all — defaults to LONG, empty factors, unknown thesis, gate driven by status", () => {
  const working = terminalPlayFromZeroDte({ ticker: "nvda", status: "HOLD", live_pnl_pct: 10, entry_premium: 4, last_mark: 4.4 });
  assert.equal(working.direction, "LONG"); // asDir(undefined) → LONG
  assert.deepEqual(working.factors, []); // no flow_quality, no factor_breakdown
  assert.equal(working.regime, null); // no gamma_regime
  assert.equal(working.occ, null); // no plan.occ
  assert.equal(working.thesisBreak?.level, "unknown"); // market_aligned absent → unknown, never a fabricated intact
  assert.equal(hardGate(working).ok, true); // HOLD is working
  assert.equal(tapeGate(working).ok, false); // no true alignment read

  const idle = terminalPlayFromZeroDte({ ticker: "amd", status: "WATCH" });
  assert.equal(hardGate(idle).ok, false); // WATCH + no gate → not a pass
});

// ── factors: flow_quality wins; null flow_quality → factor_breakdown fallback ──────────
test("0DTE adapter: null flow_quality falls back to factor_breakdown (0/non-number dropped, labels mapped)", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN",
    setup: {
      direction: "long",
      flow_quality: null, // no components → fall back
      factor_breakdown: { flow: 30, tech: 22, positioning: 0, news: 8, smart_money: 5 },
    },
  });
  const labels = p.factors.map((f) => f.label);
  assert.ok(labels.includes("Flow") && labels.includes("Technicals") && labels.includes("Positioning") === false);
  assert.ok(!p.factors.some((f) => f.points === 0)); // 0-point positioning dropped
  assert.equal(p.factors.find((f) => f.label === "Smart Money")!.points, 5); // FB_LABELS mapping applied
});

test("0DTE adapter: empty flow_quality components object yields NO factors (still wins over factor_breakdown)", () => {
  // flow_quality.components present-but-empty is truthy → factorsFromFlowQuality([]) path, NOT the fallback.
  const p = terminalPlayFromZeroDte({
    ticker: "x", status: "OPEN",
    setup: { direction: "long", flow_quality: { components: {} }, factor_breakdown: { flow: 30 } },
  });
  assert.deepEqual(p.factors, []); // the fallback factor_breakdown is NOT consulted when components exists
});

test("0DTE adapter: unknown factor_breakdown key passes through as its own label", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "OPEN", setup: { direction: "long", factor_breakdown: { unmapped_key: 9 } } });
  assert.equal(p.factors[0]!.label, "unmapped_key"); // FB_LABELS[k] ?? k
});

// ── thesis / tape-align truth table across market_aligned true/false/null ──────────────
test("0DTE adapter: market_aligned truth table → intact/warn/unknown + tape gate ok only on true", () => {
  const t = terminalPlayFromZeroDte({ ticker: "a", status: "OPEN", setup: { direction: "long", market_aligned: true } });
  assert.equal(t.thesisBreak?.level, "intact");
  assert.equal(tapeGate(t).ok, true);

  const f = terminalPlayFromZeroDte({ ticker: "b", status: "OPEN", setup: { direction: "long", market_aligned: false } });
  assert.equal(f.thesisBreak?.level, "warn");
  assert.equal(tapeGate(f).ok, false);

  const n = terminalPlayFromZeroDte({ ticker: "c", status: "OPEN", setup: { direction: "long", market_aligned: null } });
  assert.equal(n.thesisBreak?.level, "unknown");
  assert.equal(tapeGate(n).ok, false);
});

// ── peak / trough excursion math + entry-null / entry-zero guards ──────────────────────
test("0DTE adapter: peak/trough = round((premium/entry − 1) × 100); null when entry or premium missing", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda", status: "TRIM", entry_premium: 4.2, last_mark: 6.9, peak_premium: 7.4, trough_premium: 3.9,
    setup: { direction: "long" },
  });
  assert.equal(p.peak, 76); // round((7.4/4.2 − 1)×100) = round(76.19)
  assert.equal(p.trough, -7); // round((3.9/4.2 − 1)×100) = round(−7.14)
  assert.equal(p.entry, 4.2);
  assert.equal(p.mark, 6.9);
});

test("0DTE adapter: entry null → entry/peak/trough all null (no divide by a missing basis)", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "WATCH", peak_premium: 5, trough_premium: 1, setup: { direction: "long" } });
  assert.equal(p.entry, null);
  assert.equal(p.peak, null);
  assert.equal(p.trough, null);
});

test("0DTE adapter: entry 0 is falsy → peak/trough null (no divide-by-zero)", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "OPEN", entry_premium: 0, peak_premium: 5, trough_premium: 2, setup: { direction: "long" } });
  assert.equal(p.entry, 0); // fin(0) === 0 → surfaced as 0
  assert.equal(p.peak, null); // entry falsy guard
  assert.equal(p.trough, null);
});

test("0DTE adapter: peak present but trough missing → only trough is null", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "HOLD", entry_premium: 2, peak_premium: 3, setup: { direction: "long" } });
  assert.equal(p.peak, 50); // round((3/2 − 1)×100)
  assert.equal(p.trough, null);
});

// Round 536 — ROUNDS BY MAGNITUDE, THEN REAPPLIES SIGN. Plain `Math.round(n)` ties toward
// +Infinity (`Math.round(-87.5) === -87`, `Math.round(87.5) === 88`), so a NEGATIVE excursion
// sitting exactly on a whole-percent tie understated the drawdown by one point. entry=$0.08,
// trough=$0.01 is a GENUINE bit-exact tie, not a fabricated fixture: (0.01/0.08 − 1) × 100 is
// exactly −87.5 in IEEE-754 double (verified: `(0.01/0.08 - 1) * 100 === -87.5`), so the old
// `Math.round(-87.5)` printed "-87" (a smaller-looking loss) while the mirror-image +87.5% winner
// already rounded correctly to "+88" — the exact sign-biased asymmetry this bug class fixes
// elsewhere in this session. Cheap, near-worthless 0DTE contracts routinely trade at these
// sub-25-cent prices, so this is not an edge case confined to synthetic inputs.
test("0DTE adapter: trough excursion ties toward -Infinity (magnitude), not +Infinity — sign-bias regression", () => {
  assert.equal((0.01 / 0.08 - 1) * 100, -87.5); // confirms the bit-exact tie before trusting the adapter's output
  const p = terminalPlayFromZeroDte({
    ticker: "x", status: "OPEN", entry_premium: 0.08, trough_premium: 0.01, setup: { direction: "long" },
  });
  assert.equal(p.trough, -88); // was -87 pre-fix (Math.round(-87.5) ties toward +Infinity)
});

test("0DTE adapter (condor): seller-pct excursion ties toward -Infinity (magnitude) at 1dp — sign-bias regression", () => {
  // entry=$0.64 credit, mark=$0.76 (seller underwater): ((0.64-0.76)/0.64)×100 is exactly -18.75 in
  // IEEE-754 double (verified below), a genuine 1dp tie for the condor seller-P&L excursion formula.
  assert.equal(((0.64 - 0.76) / 0.64) * 100, -18.75);
  const p = terminalPlayFromZeroDte({
    ticker: "spx", status: "HOLD", is_condor: true, entry_premium: 0.64,
    peak_premium: 0.76, trough_premium: 0.64,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
  });
  // peak (best for seller) = sellerPct(trough_premium=0.64) = 0% exactly, unaffected.
  assert.equal(p.peak, 0);
  // trough (worst for seller) = sellerPct(peak_premium=0.76) = -18.75 → was -18.7 pre-fix.
  assert.equal(p.trough, -18.8);
});

// ── mark / pnl / score / regime / occ passthrough + non-finite guards ──────────────────
test("0DTE adapter: non-finite mark/pnl/score become null/0; NaN never leaks", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "x", status: "OPEN", score: Number.NaN, live_pnl_pct: Number.POSITIVE_INFINITY, last_mark: Number.NaN,
    setup: { direction: "long" },
  });
  assert.equal(p.score, 0); // fin(NaN) ?? 0
  assert.equal(p.pnlPct, null); // fin(Infinity) → null
  assert.equal(p.mark, null); // fin(NaN) → null
});

test("0DTE adapter: gamma_regime → 'gamma <x>' label; occ from plan; id and ticker upcased", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN", score: 87.6,
    setup: { direction: "long", gamma_regime: "negative", plan: { occ: "O:NVDA260724C00190000" } },
  });
  assert.equal(p.regime, "gamma negative");
  assert.equal(p.occ, "O:NVDA260724C00190000");
  assert.equal(p.id, "0DTE:nvda"); // id keeps the raw ticker
  assert.equal(p.ticker, "NVDA"); // display upcased
  assert.equal(p.score, 88); // rounded
});

// ── stockPrice / rrRatio / optionsPlay enrichment ────────────────────────────────────
test("0DTE adapter: directional play surfaces stockPrice from underlying_price", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "AAPL", status: "WATCH", score: 70,
    setup: { direction: "long" },
    underlying_price: 215.50,
  });
  assert.equal(p.stockPrice, 215.50);
});

test("0DTE adapter: condor play does NOT surface stockPrice (uses tent spot)", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "SPX", status: "OPEN", score: 80,
    setup: { direction: "short", play_type: "CONDOR" },
    underlying_price: 5500,
  });
  assert.equal(p.stockPrice, null);
});

test("0DTE adapter: R:R computed from plan stop/target premiums", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "TSLA", status: "WATCH", score: 65,
    setup: { direction: "long", plan: { stop_premium: 2.0, target_premium: 6.0 } },
  });
  assert.equal(p.rrRatio, 2.0); // (6−2)/2 = 2.0
});

test("0DTE adapter: R:R null when plan missing or stop/target absent", () => {
  const noplan = terminalPlayFromZeroDte({ ticker: "X", status: "WATCH", setup: { direction: "long" } });
  assert.equal(noplan.rrRatio, null);
  const partial = terminalPlayFromZeroDte({ ticker: "X", status: "WATCH", setup: { direction: "long", plan: { stop_premium: 2.0 } } });
  assert.equal(partial.rrRatio, null);
});

test("0DTE adapter: optionsPlay from plan OCC", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "NVDA", status: "WATCH", score: 75,
    setup: { direction: "long", plan: { occ: "O:NVDA260728C00130000" } },
  });
  assert.equal(p.optionsPlay, "O:NVDA260728C00130000");
});

test("0DTE adapter: src.occ keys the marks overlay when setup.plan is absent (ledger-only)", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "SPY", status: "OPEN", score: 74, last_mark: 2.26, entry_premium: 2.12,
    occ: "O:SPY260729C00742000",
    setup: { direction: "long", dte: 0, top_strike: 742 },
  });
  assert.equal(p.occ, "O:SPY260729C00742000");
  assert.equal(p.optionsPlay, "O:SPY260729C00742000");
  assert.equal(p.mark, 2.26);
});

// ── allocation mapping (first reason only) + absence ───────────────────────────────────
test("0DTE adapter: allocation maps role/sizing + the FIRST reason; absent allocation → null", () => {
  const withAlloc = terminalPlayFromZeroDte({
    ticker: "x", status: "OPEN", setup: { direction: "long" },
    allocation: { role: "PRIMARY", sizing: "FULL", reasons: ["rank #1", "secondary reason"] },
  });
  assert.deepEqual(withAlloc.allocation, { role: "PRIMARY", sizing: "FULL", reason: "rank #1" });
  const noAlloc = terminalPlayFromZeroDte({ ticker: "y", status: "OPEN", setup: { direction: "long" } });
  assert.equal(noAlloc.allocation, null);
});

test("0DTE adapter: allocation with empty reasons array → reason undefined (no crash on [0])", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "OPEN", setup: { direction: "long" }, allocation: { role: "R", sizing: "S", reasons: [] } });
  assert.equal(p.allocation!.reason, undefined);
});

// ── status normalization: garbage → WATCH; case-insensitive ────────────────────────────
test("0DTE adapter: unrecognized status string normalizes to WATCH; lowercase status upcases", () => {
  const garbage = terminalPlayFromZeroDte({ ticker: "x", status: "banana", setup: { direction: "long" } });
  assert.equal(garbage.status, "WATCH");
  const lower = terminalPlayFromZeroDte({ ticker: "y", status: "open", setup: { direction: "long" } });
  assert.equal(lower.status, "OPEN");
});

test("0DTE adapter: always exitModel RATCHET and horizon ZERO_DTE; RATCHET progress present", () => {
  const p = terminalPlayFromZeroDte({ ticker: "x", status: "OPEN", live_pnl_pct: 25, entry_premium: 1, last_mark: 1.25, setup: { direction: "long" } });
  assert.equal(p.exitModel, "RATCHET");
  assert.equal(p.horizon, "ZERO_DTE");
  assert.ok(Math.abs(p.progress! - (25 + 50) / 150) < 1e-9); // RATCHET track filled from pnl
});

// ════════════════════════════════════════════════════════════════════════════════════
// managementFor — the full truth table (exit model × status × pnl band).
// ════════════════════════════════════════════════════════════════════════════════════

test("managementFor: TRIM status wins over EVERY pnl band and model", () => {
  for (const model of ["RATCHET", "SCALE_OUT", "PLAN"] as const) {
    for (const pnl of [-50, -45, 0, 89, 90, 200]) {
      assert.equal(managementFor(model, "TRIM", pnl).recommendation, "TRIM", `${model} TRIM @${pnl}`);
    }
  }
});

test("managementFor: RATCHET at ≥90 (non-TRIM status) → TRIM at the boundary, HOLD just below", () => {
  assert.equal(managementFor("RATCHET", "OPEN", 90).recommendation, "TRIM"); // boundary inclusive
  assert.equal(managementFor("RATCHET", "HOLD", 89).recommendation, "HOLD"); // just below
  // A non-RATCHET model does NOT auto-TRIM on a big winner (scale-out banks via tranches, not here).
  assert.equal(managementFor("SCALE_OUT", "OPEN", 95).recommendation, "HOLD");
  assert.equal(managementFor("PLAN", "OPEN", 300).recommendation, "HOLD");
});

test("managementFor: SELL at ≤−45 boundary; HOLD at −44; TRIM state still beats SELL", () => {
  assert.equal(managementFor("RATCHET", "OPEN", -45).recommendation, "SELL"); // boundary inclusive
  assert.equal(managementFor("RATCHET", "OPEN", -44).recommendation, "HOLD");
  assert.equal(managementFor("RATCHET", "TRIM", -50).recommendation, "TRIM"); // TRIM status precedence
});

test("managementFor: null pnl → treated as 0 → HOLD, RATCHET progress = 1/3", () => {
  const m = managementFor("RATCHET", "OPEN", null);
  assert.equal(m.recommendation, "HOLD");
  assert.ok(Math.abs(m.progress! - (0 + 50) / 150) < 1e-9);
});

test("managementFor: RATCHET progress clamps to [0,1] beyond −50%/+100%", () => {
  assert.equal(managementFor("RATCHET", "OPEN", -50).progress, 0);
  assert.equal(managementFor("RATCHET", "OPEN", -80).progress, 0); // clamped low
  assert.equal(managementFor("RATCHET", "OPEN", 100).progress, 1);
  assert.equal(managementFor("RATCHET", "OPEN", 250).progress, 1); // clamped high
  assert.equal(managementFor("SCALE_OUT", "OPEN", 50).progress, null); // no ratchet track
  assert.equal(managementFor("PLAN", "OPEN", 50).progress, null);
});

test("managementFor: recNote reflects the recommendation + model", () => {
  assert.match(managementFor("RATCHET", "OPEN", -50).recNote, /preserve capital/); // SELL
  assert.match(managementFor("SCALE_OUT", "TRIM", 10).recNote, /Bank a tranche/); // SCALE_OUT trim
  assert.match(managementFor("RATCHET", "TRIM", 10).recNote, /Take partial/); // ratchet trim
  assert.match(managementFor("RATCHET", "HOLD", 20).recNote, /In profit/); // HOLD in the green
  assert.match(managementFor("RATCHET", "HOLD", -10).recNote, /Managing to the plan/); // HOLD underwater
});

// ── Terminal v2 — trim-scale ladder routing, live greeks/executable, header badges ──

const TRIM_SCALE_LADDER = {
  policy: "trim_scale" as const,
  hard_stop_pct: -50,
  target_pct: 100,
  trim_levels: [
    { trigger_pct: 25, fraction: 1 / 3, premium: 2.5, fired: true },
    { trigger_pct: 50, fraction: 1 / 3, premium: 3.0, fired: false },
  ],
  runner_fraction: 1 / 3,
  stop_premium: 1.0,
  target_premium: 4.0,
  time_stop_et: "15:30",
};

test("0DTE adapter: a trim_scale frozen policy routes to SCALE_OUT + carries the real ladder", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "nvda", strike: 182, status: "OPEN", score: 88, live_pnl_pct: 30,
    entry_premium: 2.0, last_mark: 2.6, peak_premium: 2.6,
    setup: { direction: "long", dte: 0 },
    exit_policy: TRIM_SCALE_LADDER,
  });
  assert.equal(play.exitModel, "SCALE_OUT"); // NOT the old hard-coded RATCHET
  assert.equal(play.exitPolicy!.policy, "trim_scale");
  assert.equal(play.exitPolicy!.trim_levels[0]!.fired, true);
  assert.equal(play.exitPolicy!.trim_levels[1]!.fired, false);
  assert.equal(play.exitPolicy!.target_premium, 4.0);
});

test("0DTE adapter: a ratchet frozen policy (or none) keeps RATCHET single-track", () => {
  const ratchet = terminalPlayFromZeroDte({
    ticker: "amd", strike: 165, status: "OPEN", score: 70, live_pnl_pct: 10,
    entry_premium: 1.2, last_mark: 1.3,
    setup: { direction: "short", dte: 0 },
    exit_policy: { ...TRIM_SCALE_LADDER, policy: "ratchet" },
  });
  assert.equal(ratchet.exitModel, "RATCHET");
  assert.equal(ratchet.progress != null, true); // ratchet track position present

  const none = terminalPlayFromZeroDte({
    ticker: "amd", strike: 165, status: "OPEN", score: 70, live_pnl_pct: 10,
    entry_premium: 1.2, last_mark: 1.3, setup: { direction: "short", dte: 0 },
  });
  assert.equal(none.exitModel, "RATCHET"); // legacy row, no policy → unchanged
  assert.equal(none.exitPolicy, null);
});

test("0DTE adapter: maps live greeks, executable fill, mark honesty, and header badges", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "nvda", strike: 182, status: "OPEN", score: 88, live_pnl_pct: 30,
    entry_premium: 2.0, last_mark: 2.6, bid: 2.55, ask: 2.65, live_pnl_pct_exec: 27.5,
    greeks: { delta: 0.52, gamma: 0.06, theta: -0.18, vega: 0.11, iv: 0.44 },
    mark_as_of: "2026-07-25T14:00:00.000Z", mark_is_sync: false,
    discovery_origin: ["FLOW", "BREAKOUT"], tier: { tier: "A" }, confluence: 2,
    setup: { direction: "long", dte: 0 },
  });
  assert.equal(play.greeks!.theta, -0.18);
  assert.equal(play.execMark, 2.55); // sells into the bid, not the 2.60 mid
  assert.equal(play.execPnlPct, 27.5);
  assert.equal(play.markAsOf, "2026-07-25T14:00:00.000Z");
  assert.equal(play.markIsSync, false);
  assert.deepEqual(play.discoveryOrigin, ["FLOW", "BREAKOUT"]);
  assert.equal(play.tierLabel, "A");
  assert.equal(play.confluence, 2);
});

test("0DTE adapter: greeks/executable/badges are null-safe when absent (never fabricated)", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "spy", strike: 584, status: "WATCH", score: 60,
    setup: { direction: "long", dte: 0 },
  });
  assert.equal(play.greeks, null);
  assert.equal(play.execMark, null);
  assert.equal(play.execPnlPct, null);
  assert.equal(play.discoveryOrigin, null);
  assert.equal(play.tierLabel, null);
  assert.equal(play.confluence, null);
  assert.equal(play.scorecard, null);
});

test("0DTE adapter: one-sided book → executable fill null (mid-only, no fake fill)", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "nvda", strike: 182, status: "OPEN", score: 80, live_pnl_pct: 10,
    entry_premium: 2.0, last_mark: 2.2, ask: 2.3, bid: null, // one-sided
    setup: { direction: "long", dte: 0 },
  });
  assert.equal(play.execMark, null);
});

test("0DTE adapter: a CONDOR row is flagged isCondor and NEVER routes to the directional trim ladder", () => {
  // Even if the frozen policy says trim_scale, a credit condor must not draw the long-premium ladder.
  const condor = terminalPlayFromZeroDte({
    ticker: "spx", strike: 6300, status: "HOLD", score: 82, live_pnl_pct: 40,
    entry_premium: 4.2, last_mark: 2.4, is_condor: true,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    exit_policy: TRIM_SCALE_LADDER,
  });
  assert.equal(condor.isCondor, true);
  assert.equal(condor.exitModel, "RATCHET"); // NOT SCALE_OUT — the directional ladder is suppressed

  // Condor detected from the setup's play_type when the row lacks an explicit is_condor flag.
  const fromSetup = terminalPlayFromZeroDte({
    ticker: "spxw", status: "OPEN", score: 70,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    exit_policy: TRIM_SCALE_LADDER,
  });
  assert.equal(fromSetup.isCondor, true);
  assert.equal(fromSetup.exitModel, "RATCHET");

  // A directional trim_scale row is unaffected — still routes to SCALE_OUT + the real ladder.
  const directional = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN", score: 80, entry_premium: 2.0, last_mark: 2.6,
    setup: { direction: "long", dte: 0 }, exit_policy: TRIM_SCALE_LADDER,
  });
  assert.equal(directional.isCondor, null);
  assert.equal(directional.exitModel, "SCALE_OUT");
});

// ── Wave 2: condor render geometry + seller-framed P&L ───────────────────────────────

const CONDOR_GEOM = {
  spot: 6300, short_put: 6250, long_put: 6200, short_call: 6350, long_call: 6400, wing_pts: 50,
  net_credit: 420, max_loss: 4580, breach_lower: 6250, breach_upper: 6350,
  est_win_rate: 92, est_intraday_breach_pct: 18.7,
};

test("0DTE adapter (condor): DISPLAYS the server's seller-framed P&L verbatim — no double-invert (FINDINGS 2026-07-26)", () => {
  // The SERVER now computes live_pnl_pct seller-framed (reconcileLedgerLivePnlPct): sold at 4.2
  // credit, marking 1.0 → (4.2−1.0)/4.2 = +76.2%, POSITIVE, arriving on the payload. The render must
  // DISPLAY it, never re-invert it — the Wave 2 seller recompute (which would flip +76.2 back to a
  // wrong sign) is removed. This test feeds the CORRECT server value and asserts it survives intact.
  const winner = terminalPlayFromZeroDte({
    ticker: "spx", status: "HOLD", score: 82, is_condor: true,
    entry_premium: 4.2, last_mark: 1.0, live_pnl_pct: 76.2,
    peak_premium: 4.5, trough_premium: 0.9,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM, underlying_price: 6301,
  });
  assert.equal(winner.pnlPct, 76.2); // server value displayed as-is (positive) — NOT re-inverted to −76.2
  // peak = BEST excursion = lowest mark (0.9): (4.2−0.9)/4.2 = +78.6%; trough = worst (highest 4.5): −7.1%.
  // These derive from the RAW latched premiums on the payload (not from live_pnl_pct), so they are a
  // display transform, not a second invert of the corrected headline.
  assert.equal(winner.peak, 78.6);
  assert.equal(winner.trough, -7.1);
});

test("0DTE adapter (condor): NO double-invert — a correct positive server P&L is never flipped negative", () => {
  // Regression lock for the removed Wave 2 recompute: if the render still derived (entry−mark)/entry
  // AND the server also did, a positive winner would round-trip to negative. Feed a correct positive
  // server value with a low mark and assert the sign is preserved exactly.
  const positive = terminalPlayFromZeroDte({
    ticker: "spx", status: "HOLD", is_condor: true,
    entry_premium: 4.2, last_mark: 0.5, live_pnl_pct: 88.1,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM,
  });
  assert.equal(positive.pnlPct, 88.1); // preserved, positive — not re-flipped
  // A breached (losing) condor arrives NEGATIVE from the server and must also stay negative.
  const loser = terminalPlayFromZeroDte({
    ticker: "spx", status: "HOLD", is_condor: true,
    entry_premium: 4.2, last_mark: 9.0, live_pnl_pct: -114.3,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM,
  });
  assert.equal(loser.pnlPct, -114.3); // preserved, negative
});

test("0DTE adapter (condor): executable-fill P&L is suppressed (directional long framing is inverted)", () => {
  const condor = terminalPlayFromZeroDte({
    ticker: "spx", status: "HOLD", score: 82, is_condor: true,
    entry_premium: 4.2, last_mark: 1.0, bid: 0.98, ask: 1.02, live_pnl_pct_exec: -76.6,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM,
  });
  assert.equal(condor.execMark, null);
  assert.equal(condor.execPnlPct, null);
});

test("0DTE adapter (condor): maps the tent geometry; spot resolves to the LIVE underlying + flags it", () => {
  const condor = terminalPlayFromZeroDte({
    ticker: "spx", status: "OPEN", score: 80, is_condor: true, entry_premium: 4.2, last_mark: 3.0,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM, underlying_price: 6288,
  });
  assert.ok(condor.condor);
  assert.equal(condor.condor!.shortPut, 6250);
  assert.equal(condor.condor!.shortCall, 6350);
  assert.equal(condor.condor!.breachLower, 6250);
  assert.equal(condor.condor!.breachUpper, 6350);
  assert.equal(condor.condor!.netCredit, 420);
  assert.equal(condor.condor!.winRate, 92);
  assert.equal(condor.condor!.breachRatePct, 18.7);
  assert.equal(condor.condor!.spot, 6288); // live underlying wins
  assert.equal(condor.condor!.spotIsLive, true);
});

test("0DTE adapter (condor): no live underlying → falls back to commit spot, spotIsLive=false", () => {
  const condor = terminalPlayFromZeroDte({
    ticker: "spx", status: "OPEN", score: 80, is_condor: true, entry_premium: 4.2, last_mark: 3.0,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    condor: CONDOR_GEOM, // no underlying_price
  });
  assert.equal(condor.condor!.spot, 6300); // commit spot fallback
  assert.equal(condor.condor!.spotIsLive, false);
});

test("0DTE adapter (condor): a condor with no pinned geometry → condor null (honest, no fabricated tent)", () => {
  const condor = terminalPlayFromZeroDte({
    ticker: "spx", status: "OPEN", score: 80, is_condor: true, entry_premium: 4.2, last_mark: 3.0,
    setup: { direction: "short", dte: 0, play_type: "CONDOR" },
    // no condor blob
  });
  assert.equal(condor.isCondor, true);
  assert.equal(condor.condor, null);
});

test("0DTE adapter: a DIRECTIONAL row never gets condor geometry (condor null)", () => {
  const dir = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN", score: 80, entry_premium: 2.0, last_mark: 2.6, live_pnl_pct: 30,
    setup: { direction: "long", dte: 0 }, condor: CONDOR_GEOM, // even if a blob leaks in
  });
  assert.equal(dir.condor, null); // not a condor → never built
  assert.equal(dir.pnlPct, 30); // directional P&L unchanged (from the live_pnl_pct path)
});

// ── Wave 3 edge layer: why-now, first-flag time, scorecard CI passthrough ──────────────
test("0DTE adapter (Wave 3): why_now + first_flagged_at map through to whyNow/firstFlaggedAt", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN", score: 80, entry_premium: 2.0, last_mark: 2.6, live_pnl_pct: 30,
    setup: { direction: "long", dte: 0 },
    why_now: { reason: "accumulation", label: "multi-day accumulation (3d build)" },
    first_flagged_at: "2026-07-25T10:42:00-04:00",
  });
  assert.equal(p.whyNow?.reason, "accumulation");
  assert.match(p.whyNow!.label, /3d build/);
  assert.equal(p.firstFlaggedAt, "2026-07-25T10:42:00-04:00");
});

test("0DTE adapter: setup.first_seen maps to detectedAt for WATCH published clock", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "amd",
    status: "WATCH",
    score: 72,
    setup: { direction: "long", dte: 0, first_seen: "2026-08-03T10:47:00-04:00" },
  });
  assert.equal(p.detectedAt, "2026-08-03T10:47:00-04:00");
});

test("0DTE adapter: WATCH stamps trackPct from flow fill anchor, not pnlPct", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda",
    status: "WATCH",
    score: 70,
    last_mark: 5.0,
    setup: {
      direction: "long",
      dte: 0,
      plan: { flow_avg_fill: 4.0, entry_max: 4.5, mark: 5.0 },
    },
  });
  assert.equal(p.pnlPct, null);
  assert.equal(p.trackReferencePremium, 4.0);
  assert.equal(p.trackPct, 25);
});

test("0DTE adapter: SKIP (gate-blocked WATCH tab) stamps trackPct same as WATCH", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "spxw",
    status: "SKIP",
    score: 55,
    last_mark: 19.15,
    setup: {
      direction: "long",
      dte: 0,
      plan: { flow_avg_fill: 18.0, entry_max: 19.0, mark: 19.15 },
    },
  });
  assert.equal(p.pnlPct, null);
  assert.equal(p.trackReferencePremium, 18.0);
  assert.equal(p.trackPct, 6.39); // (19.15-18)/18*100 rounded 2dp
});

test("horizon adapter: pre-entry COMMIT maps to WATCH; live OPEN maps to OPEN", () => {
  const watch = terminalPlayFromHorizon({
    ticker: "aapl",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    contract: { strike: 200, right: "C", expiry: "2026-09-19", dte: 14, mid: 3.2 },
    flagUnderlyingPx: 195,
    liveSpot: 200,
  });
  assert.equal(watch.status, "WATCH");
  assert.equal(watch.trackPct, 2.56); // (200-195)/195*100 rounded

  const open = terminalPlayFromHorizon({
    ticker: "aapl",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 200, right: "C", expiry: "2026-09-19", dte: 14, mid: 3.5 },
  });
  assert.equal(open.status, "OPEN");
  assert.equal(open.trackPct, null);
});

test("horizon adapter: COMMIT_NOW pre-entry → WATCH + BUY recommendation + BUY action path", () => {
  const buy = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 88,
    status: "COMMIT",
    servingSection: "COMMIT_NOW",
    setupState: "TRIGGERED",
    entryStatus: "AT_TRIGGER",
    contract: { strike: 180, right: "C", expiry: "2026-09-19", dte: 14, mid: 5.2 },
  });
  assert.equal(buy.status, "WATCH");
  assert.equal(buy.recommendation, "BUY");
  assert.equal(buy.gateBlocks, null);
});

test("horizon adapter: COMMIT_NOW + commit gate block → WATCH/WAIT with gate blocks, not BUY", () => {
  const gated = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 88,
    status: "COMMIT",
    servingSection: "COMMIT_NOW",
    setupState: "TRIGGERED",
    entryStatus: "AT_TRIGGER",
    commitGateBlockedBy: ["gate:G-S6:confluence"],
    contract: { strike: 180, right: "C", expiry: "2026-09-19", dte: 14, mid: 5.2 },
  });
  assert.equal(gated.status, "WATCH");
  assert.equal(gated.recommendation, "HOLD");
  assert.equal(gated.gateBlocks?.[0]?.code, "g_s6_confluence");
});

test("horizon adapter: live OPEN + enterable geometry → STILL BUY action + swingEntryAction", () => {
  // committedAt must stay inside the 3-day DEFAULT_ENTRY_VALIDITY_DAYS window
  // (entry-enterability.ts) relative to whenever this test actually runs — a
  // hardcoded absolute timestamp is a date-bomb that silently ages past the
  // window and starts failing (`swingEntryAction` degrades from 'still_buy' to
  // null once past the deadline).
  const committedAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const live = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 88,
    status: "COMMIT",
    liveStatus: "OPEN",
    committedAt,
    servingSection: "MANAGING",
    setupState: "TRIGGERED",
    entryStatus: "AT_TRIGGER",
    contract: { strike: 180, right: "C", expiry: "2026-09-19", dte: 14, mid: 5.2 },
    entryPremium: 5.2,
    livePnlPct: 4.5,
  });
  assert.equal(live.status, "OPEN");
  assert.equal(live.swingEntryAction, "still_buy");
  assert.equal(swingActionDisplay(live)?.label, "STILL BUY");
});

test("horizon adapter: rolled child at AT_TRIGGER → still_buy (fresh child commit, deskCommitted)", () => {
  // Same date-bomb risk as the test above: committedAt must stay inside the
  // 3-day entry-validity window relative to actual run time, not a fixed date.
  const rolledChild = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 88,
    status: "COMMIT",
    liveStatus: "OPEN",
    committedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    firstSeenAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString(),
    positionId: 99,
    servingSection: "MANAGING",
    setupState: "TRIGGERED",
    entryStatus: "AT_TRIGGER",
    contract: { strike: 185, right: "C", expiry: "2026-09-26", dte: 21, mid: 4.8 },
    entryPremium: 4.8,
    livePnlPct: 0.5,
  });
  assert.equal(rolledChild.status, "OPEN");
  assert.equal(rolledChild.swingEntryAction, "still_buy");
});

test("horizon adapter: WAITING_FOR_ENTRY → WATCH + HOLD (WAIT action)", () => {
  const wait = terminalPlayFromHorizon({
    ticker: "amd",
    direction: "LONG",
    horizon: "SWING",
    score: 75,
    status: "COMMIT",
    servingSection: "WAITING_FOR_ENTRY",
    setupState: "TRIGGERED",
    entryStatus: "PRE_TRIGGER",
    contract: { strike: 160, right: "C", expiry: "2026-09-19", dte: 14, mid: 4.1 },
  });
  assert.equal(wait.status, "WATCH");
  assert.equal(wait.recommendation, "HOLD");
  assert.match(wait.recNote, /trigger/i);
});

test("horizon adapter: WATCH row past its own entry-validity deadline → watchEntryExpired true + EXPIRED action pill (live repro 2026-09-12: MU/AMD sat WATCH 46-49 days past a 2-5 day window)", () => {
  const staleFirstSeenAt = new Date(Date.now() - 46 * 24 * 60 * 60 * 1000).toISOString();
  const stale = terminalPlayFromHorizon({
    ticker: "mu",
    direction: "LONG",
    horizon: "SWING",
    score: 72,
    status: "COMMIT",
    servingSection: "WAITING_FOR_ENTRY",
    setupState: "TRIGGERED",
    entryStatus: "PRE_TRIGGER",
    subLane: "TACTICAL",
    firstSeenAt: staleFirstSeenAt,
    contract: { strike: 100, right: "C", expiry: "2026-09-19", dte: 14, mid: 3.2 },
  });
  assert.equal(stale.status, "WATCH");
  assert.equal(stale.watchEntryExpired, true);
  assert.equal(swingActionDisplay(stale)?.label, "EXPIRED");
});

test("horizon adapter: fresh WATCH row inside its entry-validity window → watchEntryExpired not true", () => {
  const fresh = terminalPlayFromHorizon({
    ticker: "amd",
    direction: "LONG",
    horizon: "SWING",
    score: 75,
    status: "COMMIT",
    servingSection: "WAITING_FOR_ENTRY",
    setupState: "TRIGGERED",
    entryStatus: "PRE_TRIGGER",
    subLane: "TACTICAL",
    firstSeenAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    contract: { strike: 160, right: "C", expiry: "2026-09-19", dte: 14, mid: 4.1 },
  });
  assert.equal(fresh.status, "WATCH");
  assert.notEqual(fresh.watchEntryExpired, true);
  assert.equal(swingActionDisplay(fresh)?.label, "WAIT");
});

test("horizon adapter: RESEARCH + INVALIDATED → SKIP with gate blocks", () => {
  const skip = terminalPlayFromHorizon({
    ticker: "tsla",
    direction: "SHORT",
    horizon: "SWING",
    score: 70,
    status: "COMMIT",
    servingSection: "RESEARCH",
    setupState: "INVALIDATED",
    contract: { strike: 250, right: "P", expiry: "2026-09-19", dte: 14, mid: 6.0 },
  });
  assert.equal(skip.status, "SKIP");
  assert.equal(skip.gateBlocks?.[0]?.code, "thesis_invalidated");
});

test("horizon adapter: graded CLOSED swing row wires exit fields + position-scoped id", () => {
  const closed = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 80,
    status: "CLOSED",
    positionId: 42,
    exitAt: "2026-08-10T16:00:00Z",
    exitPnlPct: 28.5,
    closedReason: "target",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 0, mid: 6.4 },
    entryPremium: 5.0,
    peakPremium: 7.0,
  });
  assert.equal(closed.id, "SWING:NVDA:42");
  assert.equal(closed.status, "CLOSED");
  assert.equal(closed.pnlPct, 28.5);
  assert.equal(closed.exitPnlPct, 28.5);
  assert.equal(closed.closedReason, "target");
});

test("horizon adapter: live OPEN row wires entry/mark/pnl from live book fields", () => {
  const open = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 5.5 },
    entryPremium: 5.0,
    livePnlPct: 10,
    peakPremium: 5.5,
    troughPremium: 4.8,
  });
  assert.equal(open.status, "OPEN");
  assert.equal(open.entry, 5.0);
  assert.equal(open.mark, 5.5);
  assert.equal(open.pnlPct, 10);
  assert.equal(open.peak, 10);
  assert.equal(open.exitModel, "SCALE_OUT");
  assert.equal(open.exitPolicy?.policy, "trim_scale");
  assert.ok(open.thesisHealth);
  assert.equal(open.thesisHealth!.health > 0, true);
});

// Round 536 — same sign-bias regression as the 0DTE adapter above, at the SWING 1dp precision.
// entryPremium=$0.16, troughPremium=$0.01 is a GENUINE bit-exact tie: (0.01/0.16 − 1) × 100 is
// exactly −93.75 in IEEE-754 double (confirmed below), so the old `Math.round(-937.5) / 10`
// printed "-93.7" instead of the correct "-93.8". Cheap early-stage swing contracts (far OTM,
// newly-flagged) routinely price this low, so this is a reachable real-world input, not a
// contrived one.
test("horizon adapter (SWING): trough excursion ties toward -Infinity (magnitude) at 1dp — sign-bias regression", () => {
  assert.equal((0.01 / 0.16 - 1) * 100, -93.75); // confirms the bit-exact tie before trusting the adapter's output
  const open = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 0.16 },
    entryPremium: 0.16,
    troughPremium: 0.01,
  });
  assert.equal(open.trough, -93.8); // was -93.7 pre-fix (Math.round(-937.5) ties toward +Infinity)
});

test("refreshSwingManagement maps EXIT manage action to SELL", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 8.0 },
    entryPremium: 5.0,
    livePnlPct: 60,
    peakPremium: 8.0,
    setupState: "INVALIDATED",
    manageAction: "EXIT",
  });
  const refreshed = refreshSwingManagement(play);
  assert.equal(refreshed.recommendation, "SELL");
});

test("refreshSwingManagement: manage engine wins over thesis overlay (1 Hz parity with board adapter)", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 8.0 },
    entryPremium: 5.0,
    livePnlPct: 60,
    peakPremium: 8.0,
    manageAction: "TAKE_PARTIAL",
  });
  const boardRec = play.recommendation;
  const refreshed = refreshSwingManagement(play);
  assert.equal(refreshed.recommendation, boardRec);
  assert.equal(refreshed.recommendation, "TRIM");
});

test("refreshSwingManagement: uncalibrated thesis health (committed-position inputs unwired) never leaks its % into recNote", () => {
  // Same fixture shape as the "live OPEN row" test above — no setupState/entryStatus/signalKinds
  // wired, so thesisHealth.health is computed from generic pillar defaults (a real, non-zero
  // number) rather than a calibrated read. Production case (2026-09-06, NN SWING:NN): status
  // HOLD, pnlPct 0 — thesisHealthSection()/holdPlanSection() correctly withhold this same health%
  // on the Ask Largo brief, but this shared overlay (also used by the live command-deck panels)
  // embedded the raw health% into recNote regardless, leaking the withheld number right back out
  // through Management/Verdict.
  const play = terminalPlayFromHorizon({
    ticker: "nn",
    direction: "LONG",
    horizon: "SWING",
    score: 23,
    status: "COMMIT",
    liveStatus: "HOLD",
    contract: { strike: 15, right: "C", expiry: "2026-09-25", dte: 19, mid: 1.95 },
    entryPremium: 1.95,
    livePnlPct: 0,
    peakPremium: 2.42,
    troughPremium: 1.75,
  });
  assert.ok(play.thesisHealth, "fixture must produce an uncalibrated-but-non-null thesisHealth");
  const refreshed = refreshSwingManagement(play);
  assert.ok(
    !refreshed.recNote.includes("Thesis health") && !/\d+%/.test(refreshed.recNote),
    `recNote must not surface an uncalibrated health%, got: ${refreshed.recNote}`,
  );
});

test("horizon adapter: committed row with liveSpot/entryTriggerUnderlyingPx/invalidationUnderlyingPx derives a real (non-'unknown') persistence pillar (Ask Largo #4076)", () => {
  // Same fixture shape as the "uncalibrated" test above, but with the three fields live-plays.ts
  // now threads through for a real committed swing position — price above the trigger and well
  // clear of invalidation should derive TRIGGERED, not fall back to the "unknown" sentinel that
  // previously fired unconditionally for every committed row (setupState was structurally null).
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 5.5 },
    entryPremium: 5.0,
    livePnlPct: 10,
    peakPremium: 5.5,
    troughPremium: 4.8,
    entryTriggerUnderlyingPx: 170,
    invalidationUnderlyingPx: 160,
    liveSpot: 182,
  });
  assert.ok(play.thesisHealth);
  const persistence = play.thesisHealth!.pillars.find((p) => p.label === "Persistence");
  assert.ok(persistence, "persistence pillar must be present");
  assert.equal(persistence!.currentLabel, "triggered");
});

test("horizon adapter: committed row missing liveSpot/entryTriggerUnderlyingPx falls back to the existing uncalibrated persistence read (no regression)", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 5.5 },
    entryPremium: 5.0,
    livePnlPct: 10,
    peakPremium: 5.5,
    troughPremium: 4.8,
  });
  const persistence = play.thesisHealth!.pillars.find((p) => p.label === "Persistence");
  assert.equal(persistence!.currentLabel, "unknown");
});

// Ask Largo standing mandate (#4076), 2026-09-21: the SIBLING gap to the persistence-pillar fix two
// tests above. `src.entryStatus` (the "Entry geometry" pillar's input) was NEVER threaded through for
// committed SWING positions — unlike setupState/signalKinds, no live-derivation existed for it at all
// — so `entryGeometryScore` always fell through to its "n/a" default, which by itself kept tripping
// `thesisHealthUncalibrated()` (an OR across pillars) even once persistence/flow_corroboration were
// fixed. Live-verified 2026-09-21: HOOD/SNOW/SMCI play-briefs all still showed "Inputs not wired for
// committed positions" despite carrying real setupState/signalKinds data. Reuses the exact same two
// legs (direction, live price, trigger price) the persistence fix already threads through.
test("horizon adapter: committed row with liveSpot/entryTriggerUnderlyingPx derives a real (non-'n/a') entry-geometry pillar (Ask Largo #4076)", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 5.5 },
    entryPremium: 5.0,
    livePnlPct: 10,
    peakPremium: 5.5,
    troughPremium: 4.8,
    entryTriggerUnderlyingPx: 170,
    invalidationUnderlyingPx: 160,
    liveSpot: 170, // exactly at the trigger, no ATR supplied → AT_TRIGGER (chaseDist collapses to 0)
  });
  assert.ok(play.thesisHealth);
  const entryGeometry = play.thesisHealth!.pillars.find((p) => p.label === "Entry geometry");
  assert.ok(entryGeometry, "entry geometry pillar must be present");
  assert.equal(entryGeometry!.currentLabel, "at trigger");
  assert.notEqual(entryGeometry!.currentLabel, "n/a");
});

test("horizon adapter: committed row missing liveSpot/entryTriggerUnderlyingPx falls back to the existing uncalibrated entry-geometry read (no regression)", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda",
    direction: "LONG",
    horizon: "SWING",
    score: 82,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 14, mid: 5.5 },
    entryPremium: 5.0,
    livePnlPct: 10,
    peakPremium: 5.5,
    troughPremium: 4.8,
  });
  const entryGeometry = play.thesisHealth!.pillars.find((p) => p.label === "Entry geometry");
  assert.equal(entryGeometry!.currentLabel, "n/a");
});

// BUG FIX (2026-11-09, Ask Largo x Night Hawk Swings standing mandate, task #100, live repro
// SWING:MRVL positionId 70): liveEntryStatus (wired by #5336, directly above) feeds the SAME
// live price-vs-trigger geometry into entryGeometryScore (thesis-health.ts) that #5336 was built to
// unlock -- but, until this fix, entryGeometryScore still scored/labeled that geometry with the
// pre-entry WATCH-stage valence, producing a direct contradiction for an already-winning committed
// position. Real shape: SHORT, entryTriggerUnderlyingPx 179.99, liveSpot 137.70 (price fell ~23.5%,
// hugely FAVORABLE for a short), livePnlPct +221.3% -- the best-performing leg in the book.
test("horizon adapter: committed SHORT far past its entry trigger in its OWN favorable direction (live MRVL repro, +221.3% P&L) must not render 'chase risk' / the worst entry-geometry score", () => {
  const play = terminalPlayFromHorizon({
    ticker: "mrvl",
    direction: "SHORT",
    horizon: "SWING",
    score: 78,
    status: "COMMIT",
    liveStatus: "OPEN",
    contract: { strike: 140, right: "P", expiry: "2026-12-19", dte: 35, mid: 9.0 },
    entryPremium: 2.8,
    livePnlPct: 221.3,
    entryTriggerUnderlyingPx: 179.99,
    liveSpot: 137.7,
  });
  assert.ok(play.thesisHealth);
  const entryGeometry = play.thesisHealth!.pillars.find((p) => p.label === "Entry geometry");
  assert.ok(entryGeometry, "entry geometry pillar must be present");
  assert.notEqual(
    entryGeometry!.currentLabel,
    "chase risk",
    "a position up +221.3% must not be framed as a pre-entry chase risk",
  );
  // Must not be the worst-scoring bucket for a position that has worked out best in the book.
  assert.ok(entryGeometry!.currentScore >= 0.5, `expected a favorable score, got ${entryGeometry!.currentScore}`);
});

// Sibling live repro, SWING:PLTR positionId 74: SHORT, entryTriggerUnderlyingPx 155.49, liveSpot
// 159.76 (price rose moderately ADVERSE for a short, approaching invalidationUnderlyingPx 163.02),
// already TAKE_PARTIAL (partially trimmed). Pre-fix this rendered "pre-trigger" -- as if the
// position had not even entered yet -- at a mediocre-but-not-worst score, while the same brief's
// "What to watch" section says "Thesis intact."
test("horizon adapter: committed SHORT reversed back through its own entry trigger toward invalidation (live PLTR repro, already trimmed) must not render 'pre-trigger' / a mediocre entry-geometry score", () => {
  const play = terminalPlayFromHorizon({
    ticker: "pltr",
    direction: "SHORT",
    horizon: "SWING",
    score: 78,
    status: "COMMIT",
    liveStatus: "TRIM",
    manageAction: "TAKE_PARTIAL",
    contract: { strike: 150, right: "P", expiry: "2026-12-19", dte: 35, mid: 6.0 },
    entryPremium: 7.0,
    livePnlPct: -8.4,
    entryTriggerUnderlyingPx: 155.49,
    invalidationUnderlyingPx: 163.02,
    liveSpot: 159.76,
  });
  assert.ok(play.thesisHealth);
  const entryGeometry = play.thesisHealth!.pillars.find((p) => p.label === "Entry geometry");
  assert.ok(entryGeometry, "entry geometry pillar must be present");
  assert.notEqual(
    entryGeometry!.currentLabel,
    "pre-trigger",
    "an already-committed, already-trimmed position must not be framed as 'hasn't triggered yet'",
  );
  // Must be the WORST-scoring bucket (adverse, reversed back through entry) now, not a mid-decent one.
  assert.ok(entryGeometry!.currentScore <= 0.5, `expected an adverse score, got ${entryGeometry!.currentScore}`);
});

test("legacy adapter: UNVERIFIED morning status → WATCH + unknown thesis", () => {
  const p = terminalPlayFromEdition({
    ticker: "NVDA",
    direction: "long",
    rank: 1,
    score: 85,
    morning_status: "UNVERIFIED",
    morning_reason: "confirm cron has not run",
  });
  assert.equal(p.status, "WATCH");
  assert.equal(p.thesisBreak?.level, "unknown");
  assert.match(p.regime ?? "", /unverified/i);
});

// Regression (Night Hawk Legacy aggressive-improvement mandate, 2026-09-13): the Legacy edition
// calendar strip (legacy-board-calendar.ts) lets a member reopen an OLD edition, and
// terminalPlayFromEdition re-parses that edition's options_play text fresh on every view. Anchoring
// OCC year-inference on real wall-clock "now" (whenever the test/request runs) instead of the
// edition's own `published_at` rolled an already-expired play's bare "Mon DD" label a full year
// forward — resolving a completely different, never-traded contract. published_at must anchor it.
test("legacy adapter: occ year-inference anchors on the edition's published_at, not real now", () => {
  const p = terminalPlayFromEdition({
    ticker: "NVDA",
    direction: "long",
    rank: 1,
    score: 85,
    options_play: "NVDA $180 CALL @ $4.00 — Aug 28",
    published_at: "2026-08-24T20:00:00Z",
  });
  assert.ok(p.occ);
  assert.match(p.occ!, /^NVDA260828C/, "must resolve 2026-08-28 from published_at, not roll to 2027");
});

test("0DTE adapter (Wave 3): absent why_now → whyNow null (ribbon omitted, no fabrication)", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "coin", status: "HOLD", score: 60, entry_premium: 5.0, last_mark: 5.0, live_pnl_pct: 0,
    setup: { direction: "long", dte: 0 },
  });
  assert.equal(p.whyNow, null);
  assert.equal(p.firstFlaggedAt, null);
});

test("0DTE adapter (Wave 3): scorecard with Wilson CI passes through unchanged", () => {
  const p = terminalPlayFromZeroDte({
    ticker: "nvda", status: "OPEN", score: 80, entry_premium: 2.0, last_mark: 2.6, live_pnl_pct: 30,
    setup: { direction: "long", dte: 0 },
    scorecard: { winRate: 63, avg: 12, n: 214, ciLow: 55, ciHigh: 70 },
  });
  assert.equal(p.scorecard?.ciLow, 55);
  assert.equal(p.scorecard?.ciHigh, 70);
  assert.equal(p.scorecard?.n, 214);
});

// ── parseLevelNum ──────────────────────────────────────────────────────────────

test("parseLevelNum: parses dollar-level strings", () => {
  assert.equal(parseLevelNum("$205"), 205);
  assert.equal(parseLevelNum("$205.50"), 205.5);
  assert.equal(parseLevelNum("205"), 205);
  assert.equal(parseLevelNum(null), null);
  assert.equal(parseLevelNum(undefined), null);
  assert.equal(parseLevelNum(""), null);
  assert.equal(parseLevelNum("no numbers"), null);
  assert.equal(parseLevelNum("$0"), null);
});

// ── overlayLegacyQuotes ────────────────────────────────────────────────────────

test("overlayLegacyQuotes: computes LONG progress toward target", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180 – $185", target: "$200", stop: "$170",
  });
  const quotes = new Map([["NVDA", { price: 190, changePct: 1.2, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180 – $185" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  // progress = (190 - 170) / (200 - 170) = 20/30 ≈ 0.667
  assert.ok(result.progress != null);
  assert.ok(Math.abs(result.progress! - 0.667) < 0.01);
  assert.equal(result.stockPrice, 190);
  assert.equal(result.markAsOf, "2026-07-28T14:00:00Z");
});

test("overlayLegacyQuotes: computes SHORT progress toward target", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "short", rank: 1, score: 80,
    entry_range: "$250 – $255", target: "$230", stop: "$265",
  });
  const quotes = new Map([["TSLA", { price: 245, changePct: -1.5, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "TSLA", target: "$230", stop: "$265", entry_range: "$250 – $255" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  // progress = (265 - 245) / (265 - 230) = 20/35 ≈ 0.571
  assert.ok(result.progress != null);
  assert.ok(Math.abs(result.progress! - 0.571) < 0.01);
});

test("overlayLegacyQuotes: no-op when quotes are empty", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 75,
    entry_range: "$190", target: "$210", stop: "$180",
  });
  const result = overlayLegacyQuotes([play], new Map(), [{ ticker: "AAPL", target: "$210", stop: "$180", entry_range: "$190" }]);
  assert.equal(result[0].progress, null);
});

test("overlayLegacyQuotes: clamps progress to [0, 1]", () => {
  const play = terminalPlayFromEdition({
    ticker: "AMD", direction: "long", rank: 1, score: 90,
    entry_range: "$150", target: "$170", stop: "$140",
  });
  // Price above target → progress clamped to 1
  const quotes = new Map([["AMD", { price: 180, changePct: 5.0, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "AMD", target: "$170", stop: "$140", entry_range: "$150" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.progress, 1);
});

test("Legacy adapter: surfaces conviction as tierLabel", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    conviction: "A+",
  });
  assert.equal(play.tierLabel, "A+");
});

test("Legacy adapter: surfaces iv_rank and rr_ratio as metadata, not scored factors", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "long", rank: 1, score: 75,
    iv_rank: 72, rr_ratio: 3.2,
  });
  assert.equal(play.ivRank, 72);
  assert.equal(play.rrRatio, 3.2);
  assert.ok(!play.factors.some((f) => f.label === "IV Rank"));
  assert.ok(!play.factors.some((f) => f.label === "R:R Ratio"));
});

test("Legacy adapter: surfaces the PINNED target-ATR multiple, and never fabricates one", () => {
  // Legacy grades on ONE session, so this multiple is the target's reachability. It must
  // reach the terminal payload unchanged (it is the gate's own measured value) and stay
  // null when the pin is absent or unusable — a fabricated multiple would read as a
  // measured probability on the play card.
  const pinned = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 75, target_atr_multiple: 1.1,
  });
  assert.equal(pinned.targetAtrMultiple, 1.1);

  const absent = terminalPlayFromEdition({ ticker: "NVDA", direction: "long", rank: 1, score: 75 });
  assert.equal(absent.targetAtrMultiple, null);

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, null]) {
    const junk = terminalPlayFromEdition({
      ticker: "NVDA", direction: "long", rank: 1, score: 75, target_atr_multiple: bad,
    });
    assert.equal(junk.targetAtrMultiple, null, `target_atr_multiple=${String(bad)}`);
  }
});

test("Legacy adapter: key_signal enriches recNote", () => {
  const play = terminalPlayFromEdition({
    ticker: "META", direction: "long", rank: 1, score: 80,
    thesis: "Bullish breakout above resistance",
    key_signal: "3-day flow accumulation",
  });
  assert.ok(play.recNote?.includes("Key signal: 3-day flow accumulation"));
  assert.ok(play.recNote?.includes("Bullish breakout above resistance"));
});

test("Legacy adapter: risk_note surfaces as thesisBreak warn", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 70,
    risk_note: "Earnings in 2 days — elevated IV",
  });
  assert.equal(play.thesisBreak?.level, "warn");
  assert.equal(play.thesisBreak?.note, "Earnings in 2 days — elevated IV");
});

test("Legacy adapter: morning CONFIRMED overrides risk_note thesisBreak", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 70,
    risk_note: "Earnings in 2 days",
    morning_status: "CONFIRMED",
  });
  assert.equal(play.thesisBreak?.level, "intact");
});

test("Legacy adapter: missing conviction → tierLabel null", () => {
  const play = terminalPlayFromEdition({
    ticker: "SPY", direction: "long", rank: 1, score: 60,
  });
  assert.equal(play.tierLabel, null);
});

test("Legacy adapter: flow_streak_days surfaces as FLOW origin, not a factor", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 55,
    flow_streak_days: 4,
  });
  assert.ok(play.discoveryOrigin?.includes("FLOW"));
  assert.ok(!play.factors.some((f) => f.label === "Flow Streak"));
});

test("Legacy adapter: flow_streak_days zero or null → no factor", () => {
  const p1 = terminalPlayFromEdition({ ticker: "A", direction: "long", rank: 1, score: 50, flow_streak_days: 0 });
  assert.ok(!p1.factors.some((f) => f.label === "Flow Streak"));
  const p2 = terminalPlayFromEdition({ ticker: "A", direction: "long", rank: 1, score: 50, flow_streak_days: null });
  assert.ok(!p2.factors.some((f) => f.label === "Flow Streak"));
});

test("Legacy adapter: entry geometry fields surface on TerminalPlay", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 48,
    entry_range: "$192.50 – $195.00", target: "$210", stop: "$185",
    thesis: "Earnings breakout thesis", key_signal: "Call sweep at $195 strike",
  });
  assert.equal(play.entryRange, "$192.50 – $195.00");
  assert.equal(play.targetLevel, "$210");
  assert.equal(play.stopLevel, "$185");
  assert.equal(play.thesis, "Earnings breakout thesis");
  assert.equal(play.keySignal, "Call sweep at $195 strike");
});

test("Legacy adapter: missing geometry fields → null", () => {
  const play = terminalPlayFromEdition({
    ticker: "SPY", direction: "long", rank: 1, score: 50,
  });
  assert.equal(play.entryRange, null);
  assert.equal(play.targetLevel, null);
  assert.equal(play.stopLevel, null);
  assert.equal(play.thesis, null);
  assert.equal(play.keySignal, null);
});

test("overlayLegacyQuotes: populates stockPrice and stockChangePct", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180 – $185", target: "$200", stop: "$170",
  });
  const quotes = new Map([["NVDA", { price: 192.50, changePct: 2.3, asof: "2026-07-28T15:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180 – $185" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.stockPrice, 192.50);
  assert.equal(result.stockChangePct, 2.3);
});

// REWRITTEN 2026-08-07. These asserted that the STOCK's move lands in `pnlPct` — the field the deck
// renders under a "PNL" header for an OPTION position. The old names said "stock-level pnlPct" out
// loud, so the mismatch was known and encoded anyway. Live: MU $880C showed -2% (the stock's move
// off the band midpoint) on a position Polygon priced at -52.3%. The stock move is still computed
// and still asserted — it now lands on `stockMovePct`, where it means what it says.
test("overlayLegacyQuotes: stock move lands on stockMovePct, NOT pnlPct (LONG)", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180 – $185", target: "$200", stop: "$170",
  });
  const quotes = new Map([["NVDA", { price: 192.50, changePct: 2.3, asof: "2026-07-28T15:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180 – $185" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  // entry mid = (180+185)/2 = 182.5, stock = 192.50, stock move = (192.50-182.5)/182.5 = +5.48%
  assert.ok(result.stockMovePct != null, "the stock move should still be computed");
  assert.ok(
    result.stockMovePct! > 5.0 && result.stockMovePct! < 6.0,
    `expected ~5.48%, got ${result.stockMovePct}`,
  );
  // The position P&L fields must stay EMPTY without a live option mark — "—" beats a wrong number.
  assert.equal(result.pnlPct, null, "an underlying move must never be published as the option's P&L");
  assert.equal(result.peak, null);
  assert.equal(result.trough, null);
});

test("overlayLegacyQuotes: stock move lands on stockMovePct, NOT pnlPct (SHORT)", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "short", rank: 1, score: 80,
    entry_range: "$250 – $255", target: "$230", stop: "$265",
  });
  const quotes = new Map([["TSLA", { price: 240, changePct: -3, asof: "2026-07-28T15:00:00Z" }]]);
  const originals = [{ ticker: "TSLA", target: "$230", stop: "$265", entry_range: "$250 – $255" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  // entry mid = (250+255)/2 = 252.5, stock = 240, short stock move = (252.5-240)/252.5 = +4.95%
  assert.ok(result.stockMovePct != null, "the stock move should still be computed");
  assert.ok(
    result.stockMovePct! > 4.5 && result.stockMovePct! < 5.5,
    `expected ~4.95%, got ${result.stockMovePct}`,
  );
  assert.equal(result.pnlPct, null, "an underlying move must never be published as the option's P&L");
});

test("Legacy adapter: resolves OCC from options_play for live mark subscription", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA",
    direction: "long",
    rank: 1,
    score: 70,
    options_play: "NVDA $500 CALL @ $3.33 — Aug 10",
    entry_premium: 3.33,
  });
  assert.ok(play.occ, "parseable options_play should yield an OCC");
  assert.match(play.occ!, /^NVDA/);
});

test("overlayLegacyOptionMarks: populates option pnlPct from live mark once morning-confirmed OPEN", () => {
  const { overlayLegacyOptionMarks } = require("./use-legacy-option-marks.ts") as typeof import("./use-legacy-option-marks");
  const play = terminalPlayFromEdition({
    ticker: "NVDA",
    direction: "long",
    rank: 1,
    score: 70,
    options_play: "NVDA $500 CALL @ $3.33 — Aug 10",
    entry_premium: 2.0,
    // morning_status: "CONFIRMED" -> status "OPEN" — a real, entered position, so a live
    // premium % against the published entry is honest. See the sibling WATCH test below for
    // the overnight/pre-morning-confirm case this same play would carry before confirm runs.
    morning_status: "CONFIRMED",
  });
  assert.equal(play.status, "OPEN");
  const marks = new Map([
    [play.occ!, { occ: play.occ!, mark: 3.0, bid: 2.9, ask: 3.1, asof: "2026-09-01T15:00:00.000Z", stale: false }],
  ]);
  const [result] = overlayLegacyOptionMarks([play], marks);
  assert.equal(result.mark, 3.0);
  assert.equal(result.pnlPct, 50, "entry $2 → mark $3 = +50%");
  assert.equal(result.execPnlPct, 45, "entry $2 → bid $2.9 = +45%");
});

// BUG FIX regression (2026-10-31): before the 9:15am ET morning-confirm cron runs the next day
// (no `morning_status` yet), terminalPlayFromEdition leaves this exact play at status "WATCH" —
// not yet entered. overlayLegacyOptionMarks used to compute a real pnlPct against the published
// entry premium here with no status check at all, i.e. the SAME play/marks as the test above but
// one night earlier would have shown a live, colored "Premium vs entry" % for a setup the system
// had explicitly not confirmed/entered yet. See use-legacy-option-marks.ts for the full fix.
test("overlayLegacyOptionMarks: WATCH (morning confirm not yet run) withholds pnlPct/execPnlPct for the same play/marks", () => {
  const { overlayLegacyOptionMarks } = require("./use-legacy-option-marks.ts") as typeof import("./use-legacy-option-marks");
  const play = terminalPlayFromEdition({
    ticker: "NVDA",
    direction: "long",
    rank: 1,
    score: 70,
    options_play: "NVDA $500 CALL @ $3.33 — Aug 10",
    entry_premium: 2.0,
    // no morning_status -> status "WATCH" (adapters.ts: `ms == null` falls to "WATCH")
  });
  assert.equal(play.status, "WATCH");
  const marks = new Map([
    [play.occ!, { occ: play.occ!, mark: 3.0, bid: 2.9, ask: 3.1, asof: "2026-09-01T15:00:00.000Z", stale: false }],
  ]);
  const [result] = overlayLegacyOptionMarks([play], marks);
  // The live quote is still informational (mark stays populated) — only the computed return is withheld.
  assert.equal(result.mark, 3.0);
  assert.equal(result.pnlPct, null, "not-yet-entered WATCH play must not show a live premium %");
  assert.equal(result.execPnlPct, null);
});

test("Legacy adapter: confirming_signals → confluence badge, not a factor", () => {
  const play = terminalPlayFromEdition({ ticker: "AAA", direction: "long", rank: 1, score: 68, confirming_signals: 5 });
  assert.equal(play.confluence, 5);
  assert.ok(!play.factors.some((f) => f.label === "Confirming"));
});

test("Legacy adapter: stock entry mid preferred over option premium for entry field", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 80,
    entry_range: "$98.00-$100.00",
    entry_premium: 6.2,
  });
  assert.equal(play.entry, 99);
  assert.equal(play.entryCostPerContract, 6.2);
});

test("Legacy adapter: earnings_risk → EARNINGS RISK gate", () => {
  const play = terminalPlayFromEdition({ ticker: "AAA", direction: "long", rank: 1, score: 68, earnings_risk: true });
  const g = play.gates.find((g) => g.label === "EARNINGS RISK");
  assert.ok(g, "expected an EARNINGS RISK gate");
  assert.equal(g!.ok, false);
});

test("Legacy adapter: optionsPlay and rrRatio surface on TerminalPlay", () => {
  const play = terminalPlayFromEdition({
    ticker: "MSFT", direction: "long", rank: 1, score: 72,
    options_play: "Buy MSFT 450C 8/8 @ $6.20", rr_ratio: 2.4,
  });
  assert.equal(play.optionsPlay, "Buy MSFT 450C 8/8 @ $6.20");
  assert.equal(play.rrRatio, 2.4);
});

test("Legacy adapter: premium_cap_ok false → PREMIUM HIGH gate", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "long", rank: 1, score: 60,
    premium_cap_ok: false, entry_premium: 22.50,
  });
  const g = play.gates.find((g) => g.label === "PREMIUM HIGH");
  assert.ok(g, "expected a PREMIUM HIGH gate");
  assert.equal(g!.ok, false);
  assert.equal(play.premiumCapOk, false);
});

test("Legacy adapter: premium_cap_ok true → no PREMIUM HIGH gate", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 60,
    premium_cap_ok: true, entry_premium: 4.50,
  });
  assert.ok(!play.gates.some((g) => g.label === "PREMIUM HIGH"));
  assert.equal(play.premiumCapOk, true);
});

test("Legacy adapter: entry_premium maps to entryCostPerContract when no entry_cost_per_contract", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 80,
    entry_premium: 4.5,
  });
  assert.equal(play.entryCostPerContract, 4.5);
});

test("Legacy adapter: missing optionsPlay/rrRatio → null", () => {
  const play = terminalPlayFromEdition({ ticker: "SPY", direction: "long", rank: 1, score: 50 });
  assert.equal(play.optionsPlay, null);
  assert.equal(play.rrRatio, null);
});

test("overlayLegacyQuotes: stockPrice stays undefined when no quote", () => {
  const play = terminalPlayFromEdition({
    ticker: "AAPL", direction: "long", rank: 1, score: 75,
    entry_range: "$190", target: "$210", stop: "$180",
  });
  const result = overlayLegacyQuotes([play], new Map(), [{ ticker: "AAPL", target: "$210", stop: "$180", entry_range: "$190" }]);
  assert.equal(result[0].stockPrice, undefined);
  assert.equal(result[0].stockChangePct, undefined);
});

test("overlayLegacyQuotes: LONG at stop → recommendation SELL", () => {
  // morning_status: "CONFIRMED" -> status OPEN. The stop/target override models managing an
  // ALREADY-ENTERED position; a WATCH play (no morning_status, the pre-confirm evening-edition
  // default) must never get this override -- see the "WATCH ... never gets its recommendation
  // overridden" tests in use-legacy-quotes.test.ts (2026-11-01 fix).
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180", target: "$200", stop: "$170", morning_status: "CONFIRMED",
  });
  const quotes = new Map([["NVDA", { price: 169, changePct: -5, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.recommendation, "SELL");
  assert.ok(result.recNote!.includes("stop level"));
});

test("overlayLegacyQuotes: LONG at target → recommendation TRIM", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180", target: "$200", stop: "$170", morning_status: "CONFIRMED",
  });
  const quotes = new Map([["NVDA", { price: 202, changePct: 3, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.recommendation, "TRIM");
  assert.ok(result.recNote!.includes("target"));
});

test("overlayLegacyQuotes: SHORT at stop → recommendation SELL", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "short", rank: 1, score: 80,
    entry_range: "$250", target: "$230", stop: "$265", morning_status: "CONFIRMED",
  });
  const quotes = new Map([["TSLA", { price: 266, changePct: 2, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "TSLA", target: "$230", stop: "$265", entry_range: "$250" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.recommendation, "SELL");
});

test("overlayLegacyQuotes: SHORT at target → recommendation TRIM", () => {
  const play = terminalPlayFromEdition({
    ticker: "TSLA", direction: "short", rank: 1, score: 80,
    entry_range: "$250", target: "$230", stop: "$265", morning_status: "CONFIRMED",
  });
  const quotes = new Map([["TSLA", { price: 228, changePct: -4, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "TSLA", target: "$230", stop: "$265", entry_range: "$250" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.recommendation, "TRIM");
});

test("overlayLegacyQuotes: WATCH (no morning_status yet) at stop/target never overrides recommendation " +
  "-- the evening-edition default before morning confirm, same fixtures as the CONFIRMED tests above", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180", target: "$200", stop: "$170",
  });
  assert.equal(play.status, "WATCH");
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180" }];
  const atStop = overlayLegacyQuotes([play], new Map([["NVDA", { price: 169, changePct: -5, asof: "2026-07-28T14:00:00Z" }]]), originals);
  assert.equal(atStop[0].recommendation, play.recommendation);
  const atTarget = overlayLegacyQuotes([play], new Map([["NVDA", { price: 202, changePct: 3, asof: "2026-07-28T14:00:00Z" }]]), originals);
  assert.equal(atTarget[0].recommendation, play.recommendation);
});

test("overlayLegacyQuotes: between stop and target → keeps original recommendation", () => {
  const play = terminalPlayFromEdition({
    ticker: "NVDA", direction: "long", rank: 1, score: 85,
    entry_range: "$180", target: "$200", stop: "$170",
  });
  const quotes = new Map([["NVDA", { price: 185, changePct: 1, asof: "2026-07-28T14:00:00Z" }]]);
  const originals = [{ ticker: "NVDA", target: "$200", stop: "$170", entry_range: "$180" }];
  const [result] = overlayLegacyQuotes([play], quotes, originals);
  assert.equal(result.recommendation, "HOLD");
});


// ─── SEV-3 (FINDINGS 2026-08-06): the SWING/LEAPS greek strip was hardcoded to null ─────────────

test("horizon adapter: greeks are built from the contract, not hardcoded null", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 77,
    contract: {
      strike: 180, right: "C", expiry: "2026-08-14", dte: 8, mid: 5.5,
      delta: 0.58, gamma: 0.021, theta: -0.13, vega: 0.19, iv: 0.42,
    },
  });
  assert.deepEqual(play.greeks, { delta: 0.58, gamma: 0.021, theta: -0.13, vega: 0.19, iv: 0.42 });
});

test("horizon adapter: a partial greek set keeps the present values and nulls the rest", () => {
  // The pre-entry lane can only supply delta + iv (explodeChainRows' source rows have no
  // gamma/theta/vega columns). Those two must still render rather than being suppressed.
  const play = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 77,
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 8, mid: 5.5, delta: 0.58, iv: 0.42 },
  });
  assert.deepEqual(play.greeks, { delta: 0.58, gamma: null, theta: null, vega: null, iv: 0.42 });
});

test("horizon adapter: NO greek on the contract → a null strip (absent, not five em-dashes)", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 77,
    contract: { strike: 180, right: "C", expiry: "2026-08-14", dte: 8, mid: 5.5 },
  });
  assert.equal(play.greeks, null);
});

test("horizon adapter: a non-finite greek is dropped to null, never passed through", () => {
  const play = terminalPlayFromHorizon({
    ticker: "nvda", direction: "LONG", horizon: "SWING", score: 77,
    contract: {
      strike: 180, right: "C", expiry: "2026-08-14", dte: 8, mid: 5.5,
      delta: 0.58, gamma: Number.NaN, theta: Number.POSITIVE_INFINITY,
    },
  });
  assert.equal(play.greeks!.delta, 0.58);
  assert.equal(play.greeks!.gamma, null);
  assert.equal(play.greeks!.theta, null);
});


// ── TIME COLUMN: read first_seen from BOTH source shapes (2026-08-07) ────────────────────────
// The board serves a LEDGER row (live setup nested under `setup`) and a BARE board setup (fields at
// the top level) through one adapter. Only the nested shape was read, so bare rows lost their
// detection time and the deck's TIME column rendered "—". Measured live: 10/10 board setups carried
// a top-level `first_seen` and 0/10 had a nested `setup`; the deck showed a clock on 1 row of 56.

test("firstSeenIso: reads the NESTED setup timestamp (ledger row shape)", () => {
  assert.equal(firstSeenIso({}, { first_seen: "2026-08-07T13:37:00Z" }), "2026-08-07T13:37:00Z");
});

test("firstSeenIso: falls back to the TOP-LEVEL timestamp (bare board setup) — the live regression", () => {
  assert.equal(firstSeenIso({ first_seen: "2026-08-07T13:37:00Z" }, null), "2026-08-07T13:37:00Z");
});

test("firstSeenIso: prefers nested over top-level when a row carries both", () => {
  assert.equal(
    firstSeenIso({ first_seen: "2026-08-07T10:00:00Z" }, { first_seen: "2026-08-07T13:37:00Z" }),
    "2026-08-07T13:37:00Z"
  );
});

test("firstSeenIso: returns null — never a fabricated time — when neither shape has one", () => {
  // The deck SORTS and AGES rows off this value, so inventing one would silently reorder the board.
  assert.equal(firstSeenIso(null, null), null);
  assert.equal(firstSeenIso({}, {}), null);
  assert.equal(firstSeenIso({ first_seen: "" }, { first_seen: "" }), null);
});

test("0DTE adapter: WATCH row projects runner target from Vector + confluence", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "AMD",
    status: "WATCH",
    score: 76,
    confluence: 2,
    discovery_origin: ["FLOW"],
    vector_pulse: {
      premium_pct: 35,
      peak_premium_pct: 42,
      action_status: "still_buy",
      is_winner: false,
      is_runner: true,
      side: "call",
      direction: "long",
    },
    setup: {
      direction: "long",
      dte: 0,
      discovery_origin: ["FLOW"],
      confluence: { confirmations: 2 },
      cortex: {
        abstained: false,
        verdict: { score: 1.2, vetoes: [], supports: [{ source: "x", detail: "y", weight: 1 }], opposes: [], absent: [] },
      },
      plan: { mark: 1.2, entry_max: 1.25 },
    },
  });
  assert.equal(play.runnerProjected, true);
  assert.ok(play.runnerProfile);
  assert.ok((play.runnerProfile?.targetPct ?? 0) > 100);
  assert.match(play.recNote ?? "", /if committed/);
});

test("horizon adapter: swing trim ladder is NOT fired while liveStatus is still HOLD (peak crossed +100% but manage-sync never enforced it)", () => {
  // Live production reproduction, 2026-09-10: NRG entry 4.90, peak 11.40 (+132.7%, past the
  // +100% trim trigger) but liveStatus still HOLD — manage-sync.ts's own comment explains why:
  // "to TRIM here would be fabricating a scale-out that never happened" until the PR-16
  // calibration ladder graduates that rung. buildTerminalExitLadder's `fired` flag is purely
  // mechanical (peak >= level) and previously ignored that gate entirely, so both the Command
  // Deck panel and Ask Largo's play-brief showed "Trim ladder: +100% ✓" / "all trims banked —
  // runner only" for a position that was still fully exposed.
  const stillHeld = terminalPlayFromHorizon({
    ticker: "nrg", direction: "LONG", horizon: "SWING", score: 27.2, liveStatus: "HOLD",
    contract: { strike: 110, right: "C", expiry: "2026-09-18", dte: 8, mid: 6.85 },
    entryPremium: 4.9, peakPremium: 11.4, committedAt: "2026-09-02T20:31:43.000Z",
  });
  assert.equal(stillHeld.status, "HOLD");
  assert.equal(stillHeld.exitPolicy!.trim_levels[0]!.fired, false);

  // Once manage-sync actually enforces the trim (status flips to TRIM), the same mechanical
  // crossing is real and should render as fired.
  const actuallyTrimmed = terminalPlayFromHorizon({
    ticker: "nrg", direction: "LONG", horizon: "SWING", score: 27.2, liveStatus: "TRIM",
    contract: { strike: 110, right: "C", expiry: "2026-09-18", dte: 8, mid: 6.85 },
    entryPremium: 4.9, peakPremium: 11.4, committedAt: "2026-09-02T20:31:43.000Z",
  });
  assert.equal(actuallyTrimmed.exitPolicy!.trim_levels[0]!.fired, true);
});

test("horizon adapter: CLOSED swing row's trim ladder honors trimEnforcedBeforeClose (Ask Largo mandate, 2026-10-07)", () => {
  // gradeSwingPosition (db.ts) always overwrites a closed row's `status` to CLOSED — it can never
  // again read "TRIM" — so a CLOSED row that really DID trim before it closed must have some other
  // way to say so, or trimsFired is permanently stuck at 0 for every closed position regardless of
  // real history (the exact gap this field closes).
  const closedNeverTrimmed = terminalPlayFromHorizon({
    ticker: "nrg", direction: "LONG", horizon: "SWING", score: 27.2, status: "CLOSED",
    contract: { strike: 110, right: "C", expiry: "2026-09-18", dte: 8, mid: 6.85 },
    entryPremium: 4.9, peakPremium: 11.4, committedAt: "2026-09-02T20:31:43.000Z",
    trimEnforcedBeforeClose: false,
  });
  assert.equal(closedNeverTrimmed.exitPolicy!.trim_levels[0]!.fired, false);

  const closedPredatesField = terminalPlayFromHorizon({
    ticker: "nrg", direction: "LONG", horizon: "SWING", score: 27.2, status: "CLOSED",
    contract: { strike: 110, right: "C", expiry: "2026-09-18", dte: 8, mid: 6.85 },
    entryPremium: 4.9, peakPremium: 11.4, committedAt: "2026-09-02T20:31:43.000Z",
    trimEnforcedBeforeClose: null,
  });
  assert.equal(closedPredatesField.exitPolicy!.trim_levels[0]!.fired, false);

  const closedActuallyTrimmed = terminalPlayFromHorizon({
    ticker: "nrg", direction: "LONG", horizon: "SWING", score: 27.2, status: "CLOSED",
    contract: { strike: 110, right: "C", expiry: "2026-09-18", dte: 8, mid: 6.85 },
    entryPremium: 4.9, peakPremium: 11.4, committedAt: "2026-09-02T20:31:43.000Z",
    trimEnforcedBeforeClose: true,
  });
  assert.equal(closedActuallyTrimmed.exitPolicy!.trim_levels[0]!.fired, true);

  // BUG FIX (Ask Largo standing mandate, 2026-11-01, live repro PANW:67): the raw fact itself was
  // read above (to compute exitPolicy) but never forwarded onto the returned TerminalPlay, so
  // every downstream consumer that needs the FACT — not just this one exitPolicy side-effect —
  // read `undefined` regardless of what was actually recorded (swingActionDisplay's CLOSED/target
  // pill and lessonsSection's "Mechanical exit fired as designed" narrative both silently could
  // never gate on it). Assert the field itself round-trips honestly in all three states.
  assert.equal(closedNeverTrimmed.trimEnforcedBeforeClose, false);
  assert.equal(closedPredatesField.trimEnforcedBeforeClose, null);
  assert.equal(closedActuallyTrimmed.trimEnforcedBeforeClose, true);
});

test("0DTE adapter: closed row surfaces mfeCapturePct and frozen runner profile", () => {
  const play = terminalPlayFromZeroDte({
    ticker: "CRCL",
    status: "CLOSED",
    score: 70,
    live_pnl_pct: 80,
    exit_pnl_pct: 80,
    mfe_capture_pct: 53,
    peak_pnl_pct: 150,
    entry_premium: 1.1,
    last_mark: 1.98,
    peak_premium: 2.75,
    runner_profile: { target_pct: 300, tag: "runner_a", regime: "trend" },
    setup: { direction: "long", dte: 0 },
  });
  assert.equal(play.mfeCapturePct, 53);
  assert.equal(play.runnerProfile?.targetPct, 300);
  assert.equal(play.runnerProjected, false);
});
