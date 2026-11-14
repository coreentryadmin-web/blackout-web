import test from "node:test";
import assert from "node:assert/strict";
import type { TerminalPlay } from "@/features/nighthawk/command-deck/types";
import type { HorizonPlay } from "@/lib/horizon-plays";
import type { SwingPlayBriefContext } from "./play-brief-types";
import { computeLaneRank } from "./play-brief-lane-rank";
import {
  catalystCoaching,
  closedCoaching,
  collectCoachingBullets,
  confluenceCoaching,
  crossDeskCoaching,
  dataHonestyCoaching,
  execSlippageCoaching,
  expectedMoveCoaching,
  flowPrintsCoaching,
  ivLeverageDivergenceCoaching,
  ivRankCoaching,
  laneRankCoaching,
  macroTapeCoaching,
  magnetCoaching,
  manageLifecycleCoaching,
  rangeBiasEntryCollisionCoaching,
  shortInterestCoaching,
  thesisBreakCoaching,
  tickerHistoryCoaching,
  thesisPillarCoaching,
  troughResilienceCoaching,
  vectorPlayCoaching,
  vexCoaching,
  wallDynamicsCoaching,
  wallIntegrityCoaching,
  watchGateCoaching,
  technicalsCoaching,
} from "./play-brief-narrative-coaching";

function play(overrides: Partial<TerminalPlay> = {}): TerminalPlay {
  return {
    id: "SWING:NRG",
    ticker: "NRG",
    direction: "LONG",
    contract: "110C · 13DTE",
    score: 45,
    status: "HOLD",
    horizon: "SWING",
    exitModel: "SCALE_OUT",
    recommendation: "HOLD",
    factors: [],
    gates: [],
    ...overrides,
  };
}

function ctx(overrides: Partial<SwingPlayBriefContext> = {}): SwingPlayBriefContext {
  return {
    play: play(),
    asOf: "2026-09-05T20:00:00.000Z",
    sessionDate: "2026-09-05",
    scanAsOf: null,
    scanSessionDay: null,
    ecosystem: null,
    vector: null,
    laneRows: [],
    meridian: null,
    ...overrides,
  };
}

test("thesisBreakCoaching: break level is urgent", () => {
  const line = thesisBreakCoaching(
    play({ thesisBreak: { level: "break", note: "persistence lost" } }),
  );
  assert.match(line!, /Thesis BREAK/i);
  assert.match(line!, /persistence lost/i);
});

// A calibrated thesisHealth landing in the "warn" band (45-69), same shape as the live-check
// repro below -- real pillar labels, none matching the uncalibrated-sentinel list, so
// thesisHealthUncalibrated() correctly lets this row through.
function calibratedWarnThesisHealth() {
  return {
    health: 55,
    entryIndex: 80,
    currentIndex: 55,
    delta: -25,
    rung: "WEAKENING",
    rungLabel: "Weakening",
    advisory: "Thesis fading — tighten risk or trim into strength.",
    moves: ["Persistence drifted triggered -> scale-out"],
    committedAtEt: "2026-10-29T13:00:00Z",
    computedAtEt: "2026-11-02T20:00:00Z",
    thesisBreakLevel: "warn" as const,
    thesisBreakNote: "pillars fading",
    pillars: [
      {
        id: "structure" as const,
        label: "Persistence",
        weight: 0.3,
        commitScore: 0.9,
        currentScore: 0.5,
        commitLabel: "triggered",
        currentLabel: "scale-out",
        status: "faded" as const,
        contributionPts: 15,
        deltaPts: -12,
      },
    ],
  };
}

// BUG FIX (Ask Largo standing mandate, 2026-11-02, live-check of #7380): SWING_SCALE_OUT_POLICY
// (exit-policy.ts) has exactly ONE trim rung, so once `status === "TRIM"` that rung has already
// fired and only the trailing runner stop remains -- the same fact #7380 established for the
// sibling `crossDeskResolution`. This function's "warn" branch named "your next trim rail"
// unconditionally, so a TRIM-status play with a calibrated, warn-band thesisHealth would render
// the identical contradiction #7380 fixed elsewhere, just from a different call site.
test("thesisBreakCoaching: TRIM status names the trailing stop, not a nonexistent next trim rail (sibling of #7380)", () => {
  const line = thesisBreakCoaching(play({ status: "TRIM", thesisHealth: calibratedWarnThesisHealth() }));
  assert.match(line!, /Thesis WARN/i);
  assert.doesNotMatch(line!, /next trim rail/i, "status TRIM has no next trim rail left — only the trailing stop");
  assert.match(line!, /trailing stop/i);
});

test("thesisBreakCoaching: OPEN/HOLD status keeps the forward-looking 'next trim rail' wording (rail is still ahead)", () => {
  const openLine = thesisBreakCoaching(play({ status: "OPEN", thesisHealth: calibratedWarnThesisHealth() }));
  assert.match(openLine!, /next trim rail/i);

  const holdLine = thesisBreakCoaching(play({ status: "HOLD", thesisHealth: calibratedWarnThesisHealth() }));
  assert.match(holdLine!, /next trim rail/i);
});

test("thesisPillarCoaching: names fading pillar", () => {
  const line = thesisPillarCoaching(
    play({
      thesisHealth: {
        health: 42,
        entryIndex: 70,
        currentIndex: 42,
        delta: -28,
        rung: "DEGRADED",
        rungLabel: "Degraded",
        advisory: "Tighten risk.",
        moves: [],
        committedAtEt: null,
        computedAtEt: "20:00",
        thesisBreakLevel: "warn",
        thesisBreakNote: "fade",
        pillars: [
          {
            id: "structure",
            label: "Persistence",
            weight: 0.3,
            commitScore: 0.9,
            currentScore: 0.3,
            commitLabel: "mature",
            currentLabel: "fading",
            status: "faded",
            contributionPts: 9,
            deltaPts: -18,
          },
        ],
      },
    }),
  );
  assert.match(line!, /Pillar fade/i);
  assert.match(line!, /Persistence/i);
});

function uncalibratedThesisHealth() {
  return {
    health: 46,
    entryIndex: 60,
    currentIndex: 46,
    delta: -14,
    rung: "DEGRADED",
    rungLabel: "Degraded",
    pillars: [
      {
        id: "structure",
        label: "Persistence",
        weight: 0.28,
        commitScore: 0.4,
        currentScore: 0.35,
        commitLabel: "unknown",
        currentLabel: "unknown",
        status: "intact",
        contributionPts: 10,
        deltaPts: -1,
      },
      {
        id: "momentum",
        label: "Entry geometry",
        weight: 0.22,
        commitScore: 0.5,
        currentScore: 0.45,
        commitLabel: "n/a",
        currentLabel: "n/a",
        status: "intact",
        contributionPts: 10,
        deltaPts: -1,
      },
      {
        id: "flow",
        label: "Signal stack",
        weight: 0.2,
        commitScore: 0.35,
        currentScore: 0.35,
        commitLabel: "no signals",
        currentLabel: "no signals",
        status: "intact",
        contributionPts: 7,
        deltaPts: 0,
      },
    ],
    moves: ["Persistence: unknown → unknown"],
    committedAtEt: null,
    computedAtEt: "10:00 ET",
    advisory: "Thesis fading — tighten risk or trim into strength.",
    thesisBreakLevel: "warn",
    thesisBreakNote: "pillars fading",
  };
}

test("thesisBreakCoaching: silent when thesis health is uncalibrated (extends #4318)", () => {
  assert.equal(thesisBreakCoaching(play({ thesisHealth: uncalibratedThesisHealth() })), null);
});

test("thesisPillarCoaching: silent when thesis health is uncalibrated (extends #4318)", () => {
  assert.equal(thesisPillarCoaching(play({ thesisHealth: uncalibratedThesisHealth() })), null);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-22, sibling of the 2026-10-07 play-brief.ts fix at
// this exact gap): low-health fallback reached this branch with NO pillar lost/faded and moves at
// its "unchanged" sentinel — a position that has sat in a low health band since commit, never
// having declined — but still rendered the decay-presupposing `advisory` sentence ("Thesis fading
// — tighten risk..."). Live-shape repro: a position committed at health 50 with imperfect entry
// geometry, never having moved.
test("thesisPillarCoaching: low-health fallback reads 'unchanged since commit', not the decay advisory, when nothing actually moved", () => {
  const line = thesisPillarCoaching(
    play({
      thesisHealth: {
        health: 50,
        entryIndex: 50,
        currentIndex: 50,
        delta: 0,
        rung: "DEGRADED",
        rungLabel: "Degraded",
        advisory: "Thesis fading — tighten risk or trim into strength.",
        moves: ["All swing pillars unchanged since commit."],
        committedAtEt: null,
        computedAtEt: "20:00",
        thesisBreakLevel: "warn",
        thesisBreakNote: "pillars fading",
        pillars: [
          {
            id: "structure",
            label: "Persistence",
            weight: 0.3,
            commitScore: 0.5,
            currentScore: 0.5,
            commitLabel: "mature",
            currentLabel: "mature",
            status: "intact",
            contributionPts: 15,
            deltaPts: 0,
          },
        ],
      } as any,
    }),
  );
  assert.match(line!, /Thesis Degraded.*\(50%\).*unchanged since commit/i);
  assert.doesNotMatch(line!, /fading|tighten risk/i, "must not assert decay advice for a position that hasn't moved since commit");
});

test("thesisPillarCoaching: low-health fallback keeps the real advisory when a material giveback DID happen, even though moves itself reports 'unchanged'", () => {
  const line = thesisPillarCoaching(
    play({
      thesisHealth: {
        health: 50,
        entryIndex: 50,
        currentIndex: 50,
        delta: 0,
        rung: "DEGRADED",
        rungLabel: "Degraded",
        advisory: "Thesis fading — tighten risk or trim into strength.",
        moves: ["All swing pillars unchanged since commit."],
        materialGivebackSinceCommit: true,
        committedAtEt: null,
        computedAtEt: "20:00",
        thesisBreakLevel: "warn",
        thesisBreakNote: "pillars fading",
        pillars: [
          {
            id: "structure",
            label: "Persistence",
            weight: 0.3,
            commitScore: 0.5,
            currentScore: 0.5,
            commitLabel: "mature",
            currentLabel: "mature",
            status: "intact",
            contributionPts: 15,
            deltaPts: 0,
          },
        ],
      } as any,
    }),
  );
  assert.match(line!, /Thesis Degraded.*\(50%\).*fading.*tighten risk/i);
});

// ENHANCEMENT (2026-09-15, Ask Largo standing mandate, forensic batch 33): play.trough was
// rendered once in the Position section but never interpreted anywhere in the narrative. Live
// repro shape: CRWD swung from -57.2% at its worst to +161.3% at its best while OPEN.
test("troughResilienceCoaching: names a real trough-to-peak swing on an OPEN position (live CRWD shape)", () => {
  const line = troughResilienceCoaching(play({ trough: -57.2, peak: 161.3 }), "open");
  assert.match(line!, /Volatility note/i);
  assert.match(line!, /-57\.2%/);
  assert.match(line!, /\+161\.3%/);
});

test("troughResilienceCoaching: silent on a shallow swing (< 40 pts)", () => {
  assert.equal(troughResilienceCoaching(play({ trough: -10, peak: 20 }), "open"), null);
});

test("troughResilienceCoaching: silent when the trough never went negative (large swing but never a real drawdown)", () => {
  assert.equal(troughResilienceCoaching(play({ trough: 5, peak: 60 }), "open"), null);
});

test("troughResilienceCoaching: silent when trough/peak are missing", () => {
  assert.equal(troughResilienceCoaching(play({ trough: null, peak: 161.3 }), "open"), null);
  assert.equal(troughResilienceCoaching(play({ trough: -57.2, peak: null }), "open"), null);
});

test("troughResilienceCoaching: WATCH/CLOSED-only — never fires outside the open bucket", () => {
  assert.equal(troughResilienceCoaching(play({ trough: -57.2, peak: 161.3 }), "watch"), null);
  assert.equal(troughResilienceCoaching(play({ trough: -57.2, peak: 161.3 }), "closed"), null);
});

test("manageLifecycleCoaching: trim ladder + time stop", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "TAKE_PARTIAL",
      exitPolicy: {
        trim_levels: [
          { trigger_pct: 50, fired: true },
          { trigger_pct: 100, fired: false },
        ],
        stop_premium: 1.5,
        target_premium: 5,
        time_stop_et: "15:50",
        runner_fraction: 0.25,
      },
    }),
    "open",
  );
  assert.match(line!, /1\/2 trims banked/i);
  assert.match(line!, /15:50 ET/i);
  assert.match(line!, /25% runner/i);
});

// Live repro (CRWD:19 brief, 2026-09-09): collapseRedundantIntelSections drops the whole
// "Hold plan" section whenever this narrative renders, claiming its content is folded in here —
// but the DTE-runway fact only appeared in this function's own line for dte<=7, so a 9DTE
// position lost the fact entirely (not just deduped, actually deleted with nothing folded in).
// Live repro (NRG:34, 2026-09-14): manage engine EXIT (time_stop, a full flatten) rendered right
// next to "next trim at +100% ... 50% runner after trims" -- two contradictory plans in one
// bullet, since a full exit closes the whole position and supersedes any pending trim/runner.
test("manageLifecycleCoaching: full-flatten EXIT drops the moot trim-ladder/runner framing", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "EXIT",
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /manage engine \*\*EXIT\*\*/);
  assert.doesNotMatch(line!, /next trim/i);
  assert.doesNotMatch(line!, /runner\*\* after trims/i);
  assert.match(line!, /16:00 ET/i);
});

test("manageLifecycleCoaching: STOP_OUT (hard capital-preservation stop) also drops the moot framing", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "STOP_OUT",
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /manage engine \*\*STOP OUT\*\*/);
  assert.doesNotMatch(line!, /next trim/i);
  assert.doesNotMatch(line!, /runner\*\* after trims/i);
});

// EXIT_RUNNER is NOT a full flatten in the misleading sense -- it means the trims already fired
// and only the runner remains, so "all trims banked -- runner only" is exactly the state that
// led to this recommendation, not a contradiction of it. Must not be suppressed.
test("manageLifecycleCoaching: EXIT_RUNNER keeps the 'all trims banked' framing (it's consistent, not contradictory)", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "EXIT_RUNNER",
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: true }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /all trims banked/i);
});

// Live repro (CG SWING:CG:25, 2026-09-14): pnlPct +169.2%, unfired trim_levels[0].trigger_pct
// 100 -- "next trim at +100%" reads as forward-looking when the rail is 69 points BEHIND
// current price, already cleared and simply not yet banked. Same root cause as actionNarrative's
// sibling bullet in play-brief-narrative.ts, fixed there the same way.
test("manageLifecycleCoaching: 'next trim' becomes 'already cleared, not yet banked' once price has passed the unfired trigger", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "TAKE_PARTIAL",
      pnlPct: 169.2,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /\*\*\+100%\*\* rail already cleared, not yet banked/);
  assert.doesNotMatch(line!, /next trim at/);
});

// Sibling: a plain HOLD genuinely still building toward its first rail (pnlPct below the
// trigger) must keep the honest, forward-looking "next trim at" framing -- the fix must not
// assume every unfired trigger has already been crossed, only check the live data.
test("manageLifecycleCoaching: keeps 'next trim at' when price genuinely has NOT reached the trigger yet", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 42,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  assert.doesNotMatch(line!, /already cleared/);
});

// BUG FIX (Ask Largo x Night Hawk Swings standing mandate, 2026-10-31, live repro MRNA
// SWING:MRNA:68): the two siblings above only cover CURRENT pnlPct crossing the trigger. The
// scale-out engine that actually decided manageAction==="TAKE_PARTIAL" (deriveScaleOutAction,
// scale-out.ts: `peakPremium >= entryPremium * scale_at_mult`) fires off the RATCHETED PEAK, not
// the current mark -- a position whose peak cleared the trigger and has since retraced below it
// is ALSO "already cleared, not yet banked", not "next trim at +100% ... needs +X% from here",
// which directly contradicts the "manage engine TAKE PARTIAL" clause rendered earlier in the
// SAME bullet. Live numbers: peak +117.6% (clears +100%), pnlPct +99.2% (just under +100%).
test("manageLifecycleCoaching: 'next trim' becomes 'already cleared, not yet banked' when PEAK (not current price) cleared the unfired trigger", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "TAKE_PARTIAL",
      pnlPct: 99.2,
      peak: 117.6,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
        time_stop_et: "16:00",
        runner_fraction: 0.5,
      },
    }),
    "open",
  );
  assert.match(line!, /\*\*\+100%\*\* rail already cleared, not yet banked/);
  assert.doesNotMatch(line!, /next trim at/);
  // The distance disclosure ("needs $X, +Y% from here") only belongs on the genuinely-ahead
  // branch -- rendering it here would restate the same "+6% from here" contradiction this fix
  // removes, since the rail was already touched at peak.
  assert.doesNotMatch(line!, /from here/);
});

// Live repro (forensic batch 10, 2026-09-14: AMLX/NEO/HACK/MSTX/PZZA, all single-rung ladders):
// "next trim at **+100%** (+100%)" -- the parenthetical ladder recap is byte-identical to the
// trigger_pct already stated in the clause, pure filler for the common single-rung case.
test("manageLifecycleCoaching: single-rung ladder omits the redundant parenthetical recap", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 42,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  assert.doesNotMatch(line!, /\(\+100%\)/, "a single-rung ladder must not restate the same number in parens");
});

// Sibling: the "already cleared" branch must ALSO drop the redundant parenthetical for a
// single-rung ladder, not just the "next trim at" branch above.
test("manageLifecycleCoaching: single-rung ladder omits the redundant parenthetical recap on the 'already cleared' branch too", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "TAKE_PARTIAL",
      pnlPct: 169.2,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fired: false }],
        stop_premium: 1.96,
        target_premium: 9.8,
      },
    }),
    "open",
  );
  assert.match(line!, /rail already cleared, not yet banked/);
  assert.doesNotMatch(line!, /\(\+100%\)/, "a single-rung ladder must not restate the same number in parens");
});

// A REAL multi-rung ladder still earns the parenthetical recap -- it carries new information
// (the second, unfired rail) the "next trim at" clause alone doesn't state.
test("manageLifecycleCoaching: multi-rung ladder keeps the parenthetical recap (it shows a REAL second rail)", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 20,
      exitPolicy: {
        trim_levels: [
          { trigger_pct: 50, fired: false },
          { trigger_pct: 100, fired: false },
        ],
        stop_premium: 1.96,
        target_premium: 9.8,
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+50%\*\* \(\+50% · \+100%\)/);
});

// GAP FOUND (2026-09-18, Ask Largo standing mandate): `next.premium` (the ABSOLUTE dollar level
// `buildTerminalExitLadder` prices the unfired rung at) and `play.mark` (the live option mark)
// were both already available here, but only the percent-from-ENTRY `trigger_pct` was rendered --
// a member had no way to tell how close the position's LIVE mark actually is to the next rung.
test("manageLifecycleCoaching: 'next trim' discloses the live dollar level and % still needed from the current mark", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 42,
      mark: 1.7,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 2.0, fired: false }],
        stop_premium: 0.8,
        target_premium: 3.0,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  // premium 2.0 vs mark 1.7 -> (2.0-1.7)/1.7*100 = 17.6% -> rounds to 18%.
  assert.match(line!, /mark \*\*\$1\.70\*\*, needs \*\*\$2\.00\*\* \(\+18% from here\)/);
});

// FAKE-MARK-AS-BASIS regression (2026-09-20, Ask Largo standing mandate, live repro WOLF
// SWING:WOLF:1218 OPEN brief). `horizonPlayFromBangerPosition` sets `play.mark = last_mark ??
// entry_premium` (see play-brief.ts's own `pnlSection` comment) — when no live sync has ever
// happened, `play.mark` IS the entry premium replayed, not a real quote, and the brief's own
// Position section already knows this: `optionMarkGenuinelyUnknown(play)` (markIsSync &&
// pnlPct == null) is exactly the signature that makes it print "Mark: **unknown** _(sync quote,
// no live price yet — do not read as flat)_". `manageLifecycleCoaching`'s "next trim" distance
// disclosure never checked that signature — it fell through to `play.mark` (execMark absent)
// and printed "mark **$0.77**, needs **$1.54** (+100% from here)" a few lines below "Mark:
// unknown" in the SAME envelope, presenting the exact number the document says is not known as
// if it were a live basis for a room% calculation. Same self-contradiction class as the EBS
// "Premium stop rail" bug (play-brief-absence.ts's own `optionMarkGenuinelyUnknown` doc comment)
// and the SWING:ALAB "Mark" line bug (play-brief.ts) — a fourth, previously-unchecked call site.
// Fix: gate the whole distance disclosure on `!optionMarkGenuinelyUnknown(play)`, the same shared
// helper every sibling call site already uses, rather than re-deriving a fourth ad-hoc check.
test("manageLifecycleCoaching: 'next trim' distance disclosure is suppressed when mark is the true entry-fallback echo (not a real quote)", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      status: "HOLD",
      pnlPct: null, // the true entry-fallback signature — no real quote has ever synced
      mark: 0.77, // == entry, exactly the fallback play-brief.ts's pnlSection comment describes
      markIsSync: true,
      execMark: null,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 1.54, fired: false }],
        stop_premium: 0.31,
        target_premium: 1.54,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  // The fabricated-basis distance clause must not appear at all — no "mark $0.77" and no
  // "bid $0.77", since 0.77 is not a real quote in this scenario.
  assert.doesNotMatch(line!, /mark \*\*\$0\.77\*\*/);
  assert.doesNotMatch(line!, /bid \*\*\$0\.77\*\*/);
  assert.doesNotMatch(line!, /from here/);
});

// BASIS MISMATCH regression (2026-09-18, Ask Largo standing mandate, live repro AAPL
// SWING:AAPL:38 OPEN brief): once `execMark` (the live tradable bid) is known, this bullet must
// price its distance off it -- the SAME basis the sibling "Premium target rail" room% line
// (play-brief-intel.ts) already prefers -- rather than always using the mid `mark`. Before this
// fix, this bullet quoted "$5.83, needs $11.30 (+94% from here)" from mark while the brief's own
// "What to watch" section quoted "102% move still needed" from the bid for the IDENTICAL $11.30
// target -- two different room% for one dollar level, live in the same brief.
test("manageLifecycleCoaching: 'next trim' distance prefers execMark (the live bid) over mark when both are known", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 3,
      mark: 5.825,
      execMark: 5.6,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 11.3, fired: false }],
        stop_premium: 2.26,
        target_premium: 11.3,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  // premium 11.3 vs execMark 5.6 -> (11.3-5.6)/5.6*100 = 101.79% -> rounds to 102%, matching the
  // "Premium target rail" line's own room% for the same dollar target — not the mark-basis 94%.
  assert.match(line!, /bid \*\*\$5\.60\*\*, needs \*\*\$11\.30\*\* \(\+102% from here\)/);
  assert.doesNotMatch(line!, /mark \*\*\$5\.83\*\*/);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-25, live repro BLSH — sibling gap to the
// pnlSection "P&L:" line fix the same day, and the identical shape execSlippageCoaching was fixed
// for earlier that same day): the "next trim ... bid $X, needs $Y" distance clause is priced off
// the exact same `contract.bid`/`markAsOf` snapshot the Position section's Mark/Greeks/Spread/P&L
// lines already disclose staleness for, but this bullet had no `readMs` parameter at all and never
// referenced it — a stale quote rendered an unqualified dollar figure right next to a sibling
// "Executable P&L" bullet that DOES carry the caveat for the identical snapshot.
test("manageLifecycleCoaching: 'next trim' distance clause carries the same stale-quote caveat as the Position section", () => {
  const readMs = Date.parse("2026-10-25T21:00:00.000Z"); // 1 hour after markAsOf below
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: -49.1,
      mark: 0.56,
      execMark: 0.32,
      markAsOf: "2026-10-25T20:00:00.000Z", // well past the stale bar
      markIsSync: false,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 2.2, fired: false }],
        stop_premium: 0.44,
        target_premium: 2.2,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
    readMs,
  );
  assert.match(
    line!,
    /bid \*\*\$0\.32\*\*, needs \*\*\$2\.20\*\* \(\+588% from here\)\s*_\(stale — same quote Mark flagged above\)_/,
    `distance clause must carry the same staleness caveat Position's Exec P&L line carries, got: ${line}`,
  );
});

// ROUNDING-CONSISTENCY regression (Ask Largo standing mandate, 2026-10-26, live repro WEN
// SWING:WEN:2098 HOLD brief): the real contract mid was $0.025 — the Position section displays
// it rounded as "Mark: $0.03" (fmtOptionUsd), but this bullet's distance % used the RAW 0.025,
// giving "mark $0.03, needs $0.12 (+380% from here)" when the two dollar figures as PRINTED
// imply +300% ((0.12-0.03)/0.03). Pre-fix this asserted /\+380% from here/; post-fix the basis is
// rounded to $0.03 BEFORE the percentage math, so it must agree with the displayed dollar figures.
test("manageLifecycleCoaching: 'next trim' distance percentage is computed from the rounded (displayed) mark, not the raw sub-cent float", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: -58.3,
      mark: 0.025,
      execMark: null,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 0.12, fired: false }],
        stop_premium: 0.02,
        target_premium: 0.12,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(
    line!,
    /mark \*\*\$0\.03\*\*, needs \*\*\$0\.12\*\* \(\+300% from here\)/,
    `must agree with the two printed dollar figures (0.12-0.03)/0.03=300%, not the raw-float 380%, got: ${line}`,
  );
  assert.doesNotMatch(line!, /\+380% from here/);
});

// readMs not passed (undefined) falls back to Date.now() inside the function — a fresh markAsOf
// relative to "now" must not spuriously trigger the stale caveat when the caller omits readMs.
test("manageLifecycleCoaching: 'next trim' distance clause omits the stale caveat when the quote is fresh", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 3,
      mark: 5.825,
      execMark: 5.6,
      markAsOf: new Date().toISOString(),
      markIsSync: false,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 11.3, fired: false }],
        stop_premium: 2.26,
        target_premium: 11.3,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /needs \*\*\$11\.30\*\* \(\+102% from here\)/);
  assert.doesNotMatch(line!, /stale/);
});

// Sibling: once the trigger is already crossed (mark math aside), the "already cleared" framing
// stays -- the live distance-to-rung disclosure is moot there and must not appear.
test("manageLifecycleCoaching: 'already cleared' branch does not render the (now-moot) distance disclosure", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "TAKE_PARTIAL",
      pnlPct: 169.2,
      mark: 5.4,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 2.0, fired: false }],
        stop_premium: 0.8,
        target_premium: 3.0,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /rail already cleared, not yet banked/);
  assert.doesNotMatch(line!, /needs \*\*\$/);
});

// A missing/unusable `mark` (genuinely unsynced quote) must never fabricate a distance figure --
// same null-honesty discipline as every other absence in this lane.
test("manageLifecycleCoaching: omits the distance disclosure when mark is unusable, never fabricates one", () => {
  const line = manageLifecycleCoaching(
    play({
      manageAction: "HOLD",
      pnlPct: 42,
      mark: null,
      exitPolicy: {
        trim_levels: [{ trigger_pct: 100, fraction: 0.5, premium: 2.0, fired: false }],
        stop_premium: 0.8,
        target_premium: 3.0,
        runner_fraction: 0.5,
        policy: "trim_scale",
        hard_stop_pct: -60,
        target_pct: 100,
        time_stop_et: "16:00",
      },
    }),
    "open",
  );
  assert.match(line!, /next trim at \*\*\+100%\*\*/);
  assert.doesNotMatch(line!, /needs \*\*\$/);
});

test("manageLifecycleCoaching: DTE > 7 still carries runway context, not just the <=7 urgency line", () => {
  const line = manageLifecycleCoaching(play({ contract: "110C · 9DTE" }), "open");
  assert.match(line!, /9 DTE.*remaining/i);
  assert.doesNotMatch(line!, /theta accelerating/i, "9 DTE is not yet the urgency threshold");
});

test("manageLifecycleCoaching: DTE <= 7 keeps the urgency framing, not the plain 'remaining' line", () => {
  const line = manageLifecycleCoaching(play({ contract: "110C · 5DTE" }), "open");
  assert.match(line!, /5 DTE.*theta accelerating/i);
  assert.doesNotMatch(line!, /5 DTE\*\* remaining/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-11-14, live repro PLTR/74 COMMIT brief): an expired
// contract's `${dte}DTE` stamp is already negative (e.g. "160P · -1DTE" from adapters.ts), and
// the old `/(\d+)DTE/` regex matched the "1DTE" substring inside "-1DTE" without the sign,
// rendering the false "**1 DTE** — theta accelerating; don't over-hold" — the opposite of the
// truth for a contract that expired YESTERDAY.
test("manageLifecycleCoaching: a negative (expired) DTE renders as expired, never flips to a false positive DTE", () => {
  const line = manageLifecycleCoaching(play({ contract: "160P · -1DTE" }), "open");
  assert.match(line!, /\*\*expired\*\* \(-1 DTE\)/);
  assert.doesNotMatch(line!, /\*\*1 DTE\*\*/, "the sign must never be dropped");
  assert.doesNotMatch(line!, /theta accelerating; don't over-hold/, "an expired contract is not 'still live, accelerating'");
});

test("manageLifecycleCoaching: DTE == 0 (expires today, not yet past expiry) keeps the urgency framing, not 'expired'", () => {
  const line = manageLifecycleCoaching(play({ contract: "160P · 0DTE" }), "open");
  assert.match(line!, /\*\*0 DTE\*\* — theta accelerating/);
  assert.doesNotMatch(line!, /expired/);
});

test("watchGateCoaching: includes reasons", () => {
  const line = watchGateCoaching(
    play({
      status: "WATCH",
      gateBlocks: [{ code: "G1", reason: "wait for trigger" }],
    }),
  );
  assert.match(line!, /wait for trigger/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-07): this used to `.slice(0, 3)` the gate list
// before rendering, silently dropping every gate past the third with no "+N more" marker — while
// the sibling "Entry stance" bullet (actionNarrative) states the TRUE, uncapped gate count and the
// "Entry" section (watchEntrySection, play-brief.ts) renders the full list uncapped. Live repro:
// WDC WATCH brief, 2026-10-07 — "Entry stance — WAIT. 4 gates blocking entry — see below." then
// "Gates blocking entry — g_s12_halt_feed_stale ... g_s4_regime ... g_s6_confluence." — the 4th
// gate (g_s14_cortex, the Cortex veto) was silently omitted even though the bullet promised 4.
test("watchGateCoaching: renders every gate, not just the first 3 (live WDC repro)", () => {
  const line = watchGateCoaching(
    play({
      status: "WATCH",
      gateBlocks: [
        { code: "g_s12_halt_feed_stale", reason: "Trading-halt feed unavailable." },
        { code: "g_s4_regime", reason: "Broad-market regime degraded." },
        { code: "g_s6_confluence", reason: "Independent signal confluence below commit threshold." },
        { code: "g_s14_cortex", reason: "Cortex preflight vetoed this setup." },
      ],
    }),
  );
  assert.ok(line);
  assert.match(line!, /g_s12_halt_feed_stale/);
  assert.match(line!, /g_s4_regime/);
  assert.match(line!, /g_s6_confluence/);
  assert.match(line!, /g_s14_cortex/, "the 4th gate must not be silently dropped");
});

// BUG FIX (2026-09-12): every real gate `reason` string (entry-verdict.ts's gate-block map)
// already ends with its own period, but `watchGateCoaching` unconditionally appended a second
// "." after joining them — producing a doubled ".." whenever the LAST rendered gate has no
// `unlock_et` (the common case). Live repro: ORCL WATCH brief 2026-09-12 — "...desk will not
// open..". This fixture uses a reason ending in "." (unlike the fixture above, which doesn't) to
// actually exercise the doubling.
test("watchGateCoaching: does not double the period when the reason already ends in one (live ORCL repro)", () => {
  const line = watchGateCoaching(
    play({
      status: "WATCH",
      gateBlocks: [
        { code: "g_s4_regime", reason: "Broad-market regime degraded — desk will not open new swings (WATCH only)." },
        { code: "g_s14_cortex", reason: "Cortex preflight vetoed this setup — desk will not open." },
      ],
    }),
  );
  assert.ok(line);
  assert.doesNotMatch(line!, /\.\./, "must never render a doubled period");
  assert.match(line!, /desk will not open\.$/, "must still end with exactly one closing period");
});

// BUG FIX (Ask Largo standing mandate, 2026-09-14): "Gates blocking entry" implies clearing the
// gate opens entry — false once the play is already past its entry deadline or invalidated, since
// entry-enterability.ts's own if-chain checks those BEFORE gate-blocked and independently blocks
// entry either way (entry-verdict.ts keeps the gate evidence attached anyway, per its own comment,
// rather than dropping real evidence). Live repro: ORCL WATCH brief, "Entry stance: EXPIRED" and
// "Gates blocking entry: g_s4_regime..." sat in the same section with nothing marking the gate as
// moot.
test("watchGateCoaching: reframes as moot when the entry-validity window already expired", () => {
  const line = watchGateCoaching(
    play({
      status: "WATCH",
      watchEntryExpired: true,
      gateBlocks: [{ code: "g_s4_regime", reason: "Broad-market regime degraded." }],
    }),
  );
  assert.ok(line);
  assert.match(line!, /\*\*Also gate-blocked\*\* \(moot — entry-validity window expired\)/);
  assert.doesNotMatch(line!, /^\*\*Gates blocking entry\*\*/, "must not read as an active/clearable blocker");
});

test("watchGateCoaching: reframes as moot when the thesis is already invalidated", () => {
  const line = watchGateCoaching(
    play({
      status: "WATCH",
      setupState: "INVALIDATED",
      gateBlocks: [{ code: "g_s6_confluence", reason: "Confluence below commit threshold." }],
    }),
  );
  assert.ok(line);
  assert.match(line!, /\*\*Also gate-blocked\*\* \(moot — thesis already invalidated\)/);
});

// GAP FOUND (Ask Largo standing mandate, 2026-10-18, second instance): live repro, UNH —
// TRIGGERED/AT_TRIGGER/above-floor, Legacy-promoted, gateBlocks exactly [{code:"legacy_exempt"}].
// Deliberately does not change the real-money WAIT/HOLD verdict (see entry-enterability.ts's
// gateFramingMootReason doc comment, FINDINGS.md 2026-10-09 #5577) — only the framing a member
// reads about why the one listed "gate" isn't actually a live blocker.
test("watchGateCoaching: reframes as moot when the only gate is legacy_exempt — live repro UNH", () => {
  const line = watchGateCoaching(
    play({
      status: "COMMIT",
      setupState: "TRIGGERED",
      entryStatus: "AT_TRIGGER",
      aboveFloor: true,
      gateBlocks: [{ code: "legacy_exempt", reason: "Legacy morning-confirm promotion — Swing V2 confluence/Cortex gates were not evaluated on this path." }],
    }),
  );
  assert.ok(line);
  assert.match(
    line!,
    /\*\*Also gate-blocked\*\* \(moot — Legacy-promoted — commit gates were never evaluated on this path, not a live gate to clear\)/,
  );
  assert.doesNotMatch(line!, /^\*\*Gates blocking entry\*\*/, "must not read as an active/clearable blocker");
});

test("watchGateCoaching: a real gate alongside legacy_exempt still reads as an active blocker", () => {
  const line = watchGateCoaching(
    play({
      status: "COMMIT",
      setupState: "TRIGGERED",
      entryStatus: "AT_TRIGGER",
      aboveFloor: true,
      gateBlocks: [
        { code: "legacy_exempt", reason: "Legacy morning-confirm promotion — Swing V2 confluence/Cortex gates were not evaluated on this path." },
        { code: "g_s4_regime", reason: "Broad-market regime degraded." },
      ],
    }),
  );
  assert.ok(line);
  assert.match(line!, /^\*\*Gates blocking entry\*\*/);
  assert.doesNotMatch(line!, /Also gate-blocked/);
});

test("crossDeskCoaching: friction when NH conflicts", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-05",
          direction: "short",
          conviction: "high",
          outcome: "bearish",
          score: 80,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play(),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /Night Hawk bearish/i);
});

test("crossDeskCoaching: Vector bearish bias conflicts with LONG swing", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG" }),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /Vector bearish/i);
  assert.match(line!, /Fade the rip/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-08, live repro NET WATCH brief 2026-10-07):
// crossDeskCoaching is called for the WATCH bucket too (collectCoachingBullets only
// short-circuits "closed"), but the "structure" conflict's resolution text unconditionally read
// "watch for it to flip back before your next trim rail — until then, size down" — language that
// presupposes an existing position (something to trim, something to size down). A WATCH candidate
// has no position: this must not tell a member to "size down" a trade they haven't entered, or
// reference a trim rail that can't exist without an entry.
test("crossDeskCoaching: WATCH-bucket structure conflict never tells the member to size down or wait for a trim rail (no position exists yet)", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", status: "WATCH" }),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /Vector bearish/i);
  assert.doesNotMatch(line!, /trim rail/i, "a WATCH candidate has no position, so no trim rail exists yet");
  assert.doesNotMatch(line!, /size down/i, "a WATCH candidate has no size on to size down");
  assert.match(line!, /isn't a green light to enter/i);
});

// Companion: the OPEN/HOLD bucket's existing "size down"/"trim rail" phrasing is still correct
// there (a real position with a real scale-out ladder exists) — this is a regression guard that
// the WATCH-bucket fix above didn't accidentally change the open-bucket text too.
test("crossDeskCoaching: OPEN-bucket structure conflict still reads size down / trim rail (unchanged)", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", status: "HOLD" }),
  );
  assert.match(line!, /trim rail/i);
  assert.match(line!, /size down/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-11-02, five-engine-largo-cycle-73, live repro
// SWING:TXRH positionId 2252): the OPEN-bucket "your next trim rail" text above was still wrong
// for status==="TRIM" — SWING_SCALE_OUT_POLICY (exit-policy.ts) has exactly ONE trim rung, so once
// a position reaches TRIM that rung has already fired and there is no "next" one, only the
// trailing runner stop. The live brief's Management section said "all trims banked — runner
// only" while this Cross-desk friction section told the member to wait for "your next trim rail"
// — a direct contradiction inside one document. TRIM must get its own runner-appropriate wording.
test("crossDeskCoaching: TRIM-bucket (runner phase) structure conflict names the trailing stop, not a nonexistent 'next trim rail'", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", status: "TRIM" }),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /Vector bearish/i);
  assert.doesNotMatch(
    line!,
    /next trim rail/i,
    "a TRIM-status position's one trim rung has already fired — there is no next trim rail",
  );
  assert.match(line!, /trailing stop/i);
  assert.match(line!, /sizing down/i);
});

test("crossDeskCoaching: stale Vector play.bias must not invent cross-desk friction", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        freshness: "stale",
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "stale Vector must not coach cross-desk Vector friction");
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — #5351/#5353/#5355 follow-up): crossDeskCoaching
// judged Vector liveness off a bare `Date.now()` instead of `ctx.readMs`, so this bullet could
// disagree with every other section of the same brief judging the identical Vector snapshot.
// Same test shape as #5355's counterThesisLine regression: vector.asOf carries no dataAgeMs, so
// staleness falls through to the readMs-vs-asOf branch — ctx.readMs is set to the SAME instant as
// vector.asOf (genuinely fresh), while the real wall clock at test-run time is weeks later.
test("crossDeskCoaching: uses ctx.readMs, not the real wall clock, to judge Vector freshness", () => {
  const readMs = Date.parse("2026-09-05T20:00:00.000Z");
  const line = crossDeskCoaching(
    ctx({
      readMs,
      vector: {
        asOf: "2026-09-05T20:00:00.000Z",
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG" }),
  );
  assert.match(line!, /Cross-desk friction/i, "ctx.readMs-fresh Vector bias must count as live, not stale");
  assert.match(line!, /Vector bearish/i);
});

// BUG FIX (2026-11-14): this test's as_of was a hardcoded absolute date with no ctx.readMs, so it
// judged freshness against the REAL wall clock -- exactly the #5351/#5353/#5355-class bug the
// sibling readMs test below (and the production function's own comment) already guards against.
// As real time passed 60 days beyond "2026-09-15" (FUNDAMENTALS_ANCIENT_CEILING_MS), this "fresh
// read" test started failing on its own, with no code change, because the fixture silently aged
// into "ancient". Pin readMs one day after as_of so the test's intent survives regardless of when
// the suite actually runs.
test("shortInterestCoaching: renders for a fresh DTC read", () => {
  const line = shortInterestCoaching(
    ctx({
      readMs: Date.parse("2026-09-16T00:00:00.000Z"),
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          fundamentals: { days_to_cover: 6.1, short_volume_ratio: 0.4, price_target: null, as_of: "2026-09-15" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.match(line!, /Short interest/i);
});

test("shortInterestCoaching: ancient DTC read is withheld, not presented as current (Largo C3)", () => {
  // Same guard as catalystsSection (play-brief-intel.ts) and play-brief.ts's evidenceFromContext
  // short-interest evidence entry (Largo C7 fix, PR #5042) — this call site read the identical
  // arsenal.fundamentals field with no freshness check at all before this fix.
  const line = shortInterestCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          fundamentals: { days_to_cover: 6.1, short_volume_ratio: 0.4, price_target: null, as_of: "2025-12-31" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null);
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — #5351/#5353/#5355 follow-up): shortInterestCoaching
// judged the DTC read's age off a bare `Date.now()` instead of `ctx.readMs`. This test proves the
// threading without mocking global time: fund.as_of is a fixed past date, ctx.readMs is set
// one day later (well under the 60-day FUNDAMENTALS_ANCIENT_CEILING_MS — genuinely fresh), while the
// real wall clock at test-run time is independent (this test uses rolling relative dates to avoid staleness).
test("shortInterestCoaching: uses ctx.readMs, not the real wall clock, to judge DTC-read freshness", () => {
  // Rolling relative dates so this test doesn't become stale: asOf is 5 days in the past,
  // readMs is 1 day after that (4 days in the past). The 1-day delta is well under
  // FUNDAMENTALS_ANCIENT_CEILING_MS, so the code should render (prove it uses readMs, not wall clock).
  const baseDateMs = Date.now() - 5 * 24 * 60 * 60 * 1000;
  const asOfDate = new Date(baseDateMs).toISOString().slice(0, 10);
  const readMs = baseDateMs + 24 * 60 * 60 * 1000;

  const line = shortInterestCoaching(
    ctx({
      readMs,
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          fundamentals: { days_to_cover: 6.1, short_volume_ratio: 0.4, price_target: null, as_of: asOfDate },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.match(line!, /Short interest/i, "ctx.readMs-fresh DTC read must render, not be withheld as ancient");
});

// BUG FIX (Ask Largo standing mandate, 2026-10-20): macroTapeCoaching's hint used to key ONLY off
// breadth tone, so a genuinely inverted yield curve (its own distinct risk-off signal, same
// "spread < 0" convention as verdict-core.ts/ecosystem-narrative.ts) was silently dropped whenever
// breadth read risk-on. These four tests pin: the new disagreement framing fires when the two
// signals conflict, the curve bullet itself now marks "(inverted)" (previously a bare number), and
// the pre-existing single-signal branches are untouched when the two signals don't conflict.
test("macroTapeCoaching: inverted curve + risk-on breadth surfaces the disagreement, not a clean risk-on read", () => {
  const line = macroTapeCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          macro: { yield_10_year: 4.1, curve_10y_1y_spread: -0.25, cpi: null, as_of: "2026-10-19" },
          breadth: { tone: "risk-on", summary: null, as_of: "2026-10-19" },
        },
      } as SwingPlayBriefContext["ecosystem"],
      play: play({ direction: "SHORT" }),
    }),
  );
  assert.match(line!, /curve \*\*-0\.25 \(inverted\)\*\*/);
  assert.match(line!, /disagree/i);
  assert.doesNotMatch(line!, /shorts face headwind/i, "the conflict framing must replace the single-signal SHORT hint, not append to it");
});

test("macroTapeCoaching: non-inverted curve + risk-on breadth keeps the existing SHORT headwind framing", () => {
  const line = macroTapeCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          macro: { yield_10_year: 4.1, curve_10y_1y_spread: 0.3, cpi: null, as_of: "2026-10-19" },
          breadth: { tone: "risk-on", summary: null, as_of: "2026-10-19" },
        },
      } as SwingPlayBriefContext["ecosystem"],
      play: play({ direction: "SHORT" }),
    }),
  );
  assert.match(line!, /curve \*\*0\.30\*\*/);
  assert.doesNotMatch(line!, /\(inverted\)/);
  assert.match(line!, /shorts face headwind/i);
});

test("macroTapeCoaching: inverted curve + risk-off breadth (agreeing signals) keeps the existing LONG tighter-stops framing", () => {
  const line = macroTapeCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          macro: { yield_10_year: 4.1, curve_10y_1y_spread: -0.1, cpi: null, as_of: "2026-10-19" },
          breadth: { tone: "risk-off", summary: null, as_of: "2026-10-19" },
        },
      } as SwingPlayBriefContext["ecosystem"],
      play: play({ direction: "LONG" }),
    }),
  );
  assert.match(line!, /curve \*\*-0\.10 \(inverted\)\*\*/);
  assert.match(line!, /tighter stops/i);
  assert.doesNotMatch(line!, /disagree/i);
});

test("macroTapeCoaching: no macro/breadth data at all returns null", () => {
  const line = macroTapeCoaching(
    ctx({
      ecosystem: { ticker: "NRG", arsenal: { macro: null, breadth: null } } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.equal(line, null);
});

test("crossDeskCoaching: stale HELIX flow must not invent call-led / put-led friction", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "INTC",
        flow_feed_fresh: false,
        recent_flow: {
          window_hours: 24,
          print_count: 12,
          call_premium: 1_200_000,
          put_premium: 400_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "SHORT" }),
  );
  assert.equal(line, null, "stale HELIX must not coach cross-desk flow friction");
});

test("crossDeskCoaching: prior-session 0DTE must not invent cross-desk friction (Largo C2)", () => {
  const line = crossDeskCoaching(
    ctx({
      sessionDate: "2026-09-06",
      ecosystem: {
        ticker: "NRG",
        zerodte_today: {
          session_date: "2026-09-05",
          direction: "short",
          score: 78,
          conviction: "high",
          status: "flagged",
          first_flagged_at: "2026-09-05T14:00:00Z",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "yesterday's 0DTE short must not read as live cross-desk friction");
});

test("crossDeskCoaching: prior-session Night Hawk must not invent cross-desk friction (Largo C2)", () => {
  const line = crossDeskCoaching(
    ctx({
      sessionDate: "2026-09-06",
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-05",
          direction: "short",
          conviction: "high",
          outcome: "open",
          score: 78,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "yesterday's Night Hawk short must not read as live cross-desk friction");
});

test("crossDeskCoaching: prior-session Vector must not invent cross-desk friction (Largo C2)", () => {
  const line = crossDeskCoaching(
    ctx({
      sessionDate: "2026-09-06",
      ecosystem: {
        ticker: "NRG",
        vector_full_state: {
          spot: 118,
          observed_session_date: "2026-09-05",
          dataAgeMs: 30_000,
          freshness: "recent",
          play: { bias: "short", headline: "Bearish desk read" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "yesterday's Vector short must not read as live cross-desk friction");
});

test("crossDeskCoaching: desk alignment omits undefined NH conviction and junk 0DTE score", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-05",
          direction: "long",
          conviction: undefined as unknown as string,
          outcome: "bullish",
          score: 80,
        },
        zerodte_today: {
          direction: "long",
          score: undefined as unknown as number,
          ticker: "NRG",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "thin aligned desks must not emit Desk alignment with undefined tokens");
});

// BUG FOUND 2026-09-19 (Ask Largo standing mandate): the conflict branch checks all four desks
// (Night Hawk, 0DTE, Vector, HELIX) but the alignment branch only ever checked NH/0DTE -- HELIX
// flow agreeing with the swing direction was silently dropped everywhere in the brief, while HELIX
// flow disagreeing rendered a "Cross-desk friction" bullet. These two tests prove the fix: a fresh,
// call-heavy HELIX read now counts toward "Desk alignment" alongside NH, and a HELIX read alone
// (below the >=2 threshold, same as any single desk) still stays silent -- no new false positive.
test("crossDeskCoaching: HELIX call-heavy flow now counts toward Desk alignment on a LONG swing", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-05",
          direction: "long",
          conviction: "high",
          outcome: "bullish",
          score: 80,
        },
        recent_flow: {
          window_hours: 6,
          print_count: 9,
          call_premium: 1_200_000,
          put_premium: 300_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.match(line!, /Desk alignment/i);
  assert.match(line!, /HELIX call-led/i);
});

test("crossDeskCoaching: HELIX put-heavy flow now counts toward Desk alignment on a SHORT swing", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        zerodte_today: {
          session_date: "2026-09-05",
          direction: "short",
          score: 71,
          ticker: "NRG",
        },
        recent_flow: {
          window_hours: 6,
          print_count: 9,
          call_premium: 300_000,
          put_premium: 1_200_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "SHORT" }),
  );
  assert.match(line!, /Desk alignment/i);
  assert.match(line!, /HELIX put-led/i);
});

test("crossDeskCoaching: HELIX alignment alone (single desk) still stays below the two-desk threshold", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        recent_flow: {
          window_hours: 6,
          print_count: 9,
          call_premium: 1_200_000,
          put_premium: 300_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "a single aligned desk (HELIX alone) must not emit Desk alignment");
});

// crossDeskCoaching used to render every conflict as a flat `conflicts.join(" · ")` behind one
// fixed generic closing line ("Size down until desks agree.") — it never said WHY the desks
// disagree (different timeframe/evidence base?), which disagreement is more load-bearing for THIS
// setup, or what would actually resolve it. The tests below prove the rewritten narrative reasons
// about the SOURCE of the disagreement (evidence kind + archetype fit), not just its existence —
// and that two different conflict sources produce two genuinely different readings, not the same
// template with names swapped in. (docs/audit/LARGO-PRODUCT-CONTRACT.md / CLAUDE.md's standing Ask
// Largo mandate names this exact gap as a scoped-but-not-yet-built item.)

test("crossDeskCoaching: Vector conflict on a structure-led archetype names the archetype and gives a structure-specific resolution, with the old generic instruction gone", () => {
  const line = crossDeskCoaching(
    ctx({
      vector: {
        play: { bias: "short", headline: "Fade the rip", grade: "B" },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", archetype: "BREAKOUT" }),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /Vector bearish \(Fade the rip\)/);
  assert.match(line!, /live price structure/i);
  assert.match(line!, /\*\*Breakout continuation\*\* setup leans on/i, "must name the archetype, not just the desk");
  assert.match(line!, /trim rail/i, "structure conflicts resolve on the next trim rail, not a flow/digest timeline");
  assert.doesNotMatch(
    line!,
    /Size down until desks agree\./,
    "the old flat generic closer must be gone — replaced by a reasoned, kind-specific resolution",
  );
});

test("crossDeskCoaching: HELIX flow conflict on a flow-led archetype (FLOW_ACCUMULATION) reasons about order flow persistence, not price structure", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "XYZ",
        recent_flow: {
          window_hours: 24,
          print_count: 40,
          call_premium: 400_000,
          put_premium: 1_600_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG", archetype: "FLOW_ACCUMULATION" }),
  );
  assert.match(line!, /Cross-desk friction/i);
  assert.match(line!, /HELIX put-led/);
  assert.match(line!, /same-session options order flow, not price structure/i);
  assert.match(line!, /\*\*Multi-day flow accumulation\*\* setup leans on/i);
  assert.match(line!, /give it another session/i, "flow conflicts resolve on persistence across sessions, not a trim rail");
  assert.doesNotMatch(line!, /trim rail/i, "must not reuse Vector's structure-specific resolution for a flow conflict");
});

test("crossDeskCoaching: two different conflict sources produce two differently reasoned readings, not the same template with names swapped in", () => {
  const structureLine = crossDeskCoaching(
    ctx({
      vector: { play: { bias: "short", headline: "Fade the rip", grade: "B" } } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", archetype: "BREAKOUT" }),
  )!;
  const flowLine = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "XYZ",
        recent_flow: { window_hours: 24, print_count: 40, call_premium: 400_000, put_premium: 1_600_000, unknown_premium: 0 },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG", archetype: "FLOW_ACCUMULATION" }),
  )!;
  assert.notEqual(structureLine, flowLine);
  assert.match(structureLine, /trim rail/i);
  assert.doesNotMatch(structureLine, /give it another session/i);
  assert.match(flowLine, /give it another session/i);
  assert.doesNotMatch(flowLine, /trim rail/i);
});

test("crossDeskCoaching: 0DTE-only conflict reasons about its mismatched hours-long clock, never claims to be 'the most direct read'", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        zerodte_today: {
          session_date: "2026-09-05",
          direction: "short",
          score: 78,
          conviction: "high",
          status: "flagged",
          first_flagged_at: "2026-09-05T14:00:00Z",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    // Archetype set to a structure-led one on purpose — 0DTE's evidenceKind never matches
    // ARCHETYPE_LEAD_EVIDENCE, so this proves the fallback reasoning (not an archetype bonus).
    play({ direction: "LONG", archetype: "BREAKOUT" }),
  );
  assert.match(line!, /0DTE short \(score 78\)/);
  assert.match(line!, /hours-long 0DTE clock, not this swing's multi-day one/i);
  assert.match(line!, /tape noise/i);
  assert.doesNotMatch(line!, /most direct read of the four/i, "an hours-long 0DTE clock is the LEAST direct read here, never the most");
});

// FINDINGS 2026-09-11 (Ask Largo standing mandate): #4788 fixed the identical condor-direction
// mislabel in flowIntelSection's "0DTE desk: aligned/conflict" line (play-brief-intel.ts) but
// crossDeskCoaching reads the SAME zerodte_today.direction field through the SAME
// zerodteLiveForSession() helper and was never touched by that fix — a committed iron CONDOR's
// `direction` column is nominal provenance only (the fade side of the pin it came from; the
// structure itself is delta-neutral, per board.ts's own comment), so comparing it against swing
// direction here fabricates a directional 0DTE call the desk never actually took, exactly the bug
// #4788's own write-up already diagnosed for the sibling call site.
test("crossDeskCoaching: a committed CONDOR's nominal direction must not be read as a directional 0DTE conflict", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        zerodte_today: {
          session_date: "2026-09-05",
          direction: "short", // nominal fade side of the pin, not a directional call
          score: 78,
          conviction: "high",
          status: "flagged",
          first_flagged_at: "2026-09-05T14:00:00Z",
          is_condor: true,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ direction: "LONG" }),
  );
  assert.equal(line, null, "a structure-neutral condor must never fabricate a directional 0DTE conflict");
});

test("crossDeskCoaching: Night-Hawk-only conflict (digest) reasons about the overnight cadence, not a live override", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-05",
          direction: "short",
          conviction: "high",
          outcome: "bearish",
          score: 80,
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play(),
  );
  assert.match(line!, /Night Hawk bearish/i);
  assert.match(line!, /overnight next-day digest, not a live read/i);
  assert.match(line!, /secondary sanity check, not a live override/i);
});

// Live repro (MSFT WATCH brief, 2026-09-09/10): the desk read carried BOTH a Night Hawk (digest)
// and a Vector (structure) conflict for the same SHORT swing, and the OLD code rendered them as a
// flat "Night Hawk bullish · Vector bullish (...)" list in PUSH order (Night Hawk first, since it's
// checked first in the function body) with one generic closer. The new code must rank by
// load-bearing WEIGHT, not push order — Vector (live structure) outranks Night Hawk (an overnight
// digest) regardless of which was detected first.
test("crossDeskCoaching: multiple conflicting desks — ranks by load-bearing weight, not detection order, and demotes the rest to a lighter-weight mention", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "MSFT",
        nighthawk_recent: {
          edition_for: "2026-09-09",
          direction: "long",
          conviction: "B",
          outcome: "open",
          score: null,
        },
      } as SwingPlayBriefContext["ecosystem"],
      sessionDate: "2026-09-09",
      vector: {
        spot: 492.6,
        play: {
          bias: "long",
          headline: "POSITION · momentum long on continuation → target call wall 500",
          invalidation: "5m close < 448.49",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "SHORT", archetype: "EVENT_DRIVEN" }),
  );
  assert.ok(line);
  // Vector — the higher-weight, live structural read — must lead the sentence even though Night
  // Hawk is checked first in the function body (push order != rank order).
  assert.match(line!, /^\*\*Cross-desk friction\*\* — Vector bullish \(POSITION/);
  assert.match(line!, /so weight it heaviest/i, "a real multi-conflict comparison, not a solo reading");
  assert.match(line!, /Night Hawk also reads bullish \(B\)/);
  assert.match(line!, /lighter weight here/i);
});

// Ask Largo standing mandate — fresh edge case, 2026-09-19: the four checked desks (Night Hawk,
// 0DTE, Vector, HELIX) can ALL disagree with the play at once — the max real conflict count this
// function can ever produce. `renderCrossDeskConflict` only ever names the lead + `rest.slice(0,2)`
// (2 more), so a 4-conflict case silently drops the 4th desk's disagreement from the rendered text
// with no count/disclosure that a 4th conflicting read even exists — an absence-as-fact violation
// of the Largo product contract's "disagreement is represented, never silently reconciled" rule
// (a dropped desk is not "reconciled", it is just gone). 2- and 3-conflict cases were already
// covered (2 above; 3 fits inside lead+rest.slice(0,2) exactly) but nothing exercised the real
// maximum until now.
test("crossDeskCoaching: FOUR conflicting desks at once must not silently drop the 4th disagreement", () => {
  const line = crossDeskCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        nighthawk_recent: {
          edition_for: "2026-09-19",
          direction: "short",
          conviction: "B",
          outcome: "open",
          score: null,
        },
        zerodte_today: {
          session_date: "2026-09-19",
          direction: "short",
          score: 78,
          conviction: "high",
          status: "flagged",
          first_flagged_at: "2026-09-19T14:00:00Z",
        },
        flow_feed_fresh: true,
        recent_flow: {
          window_hours: 6,
          print_count: 20,
          call_premium: 200_000,
          put_premium: 900_000,
          unknown_premium: 0,
        },
      } as SwingPlayBriefContext["ecosystem"],
      sessionDate: "2026-09-19",
      vector: {
        spot: 100,
        play: {
          bias: "short",
          headline: "Fade the rip",
          grade: "B",
        },
      } as SwingPlayBriefContext["vector"],
    }),
    play({ direction: "LONG", archetype: "BREAKOUT" }),
  );
  assert.ok(line);
  // All four conflicting desks named this run: Vector (structure, weight 3), HELIX (flow, weight
  // 2), 0DTE (intraday_scalp, weight 1) and Night Hawk (digest, weight 1) — the lead plus BOTH
  // "rest" slots exactly account for 3 of the 4 conflicts by name; the 4th must still be disclosed
  // by count rather than vanishing with no trace.
  const namedDesks = ["Vector", "HELIX", "0DTE", "Night Hawk"].filter((d) => line!.includes(d));
  assert.ok(
    namedDesks.length === 4 || /\+1 more desk/i.test(line!),
    `expected all 4 desks named or an explicit "+1 more" disclosure, got: ${line}`,
  );
});

test("catalystCoaching: earnings within 14d", () => {
  const line = catalystCoaching(
    ctx({
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /Earnings in 5d/i);
});

// BUG FOUND (Ask Largo standing mandate, 2026-09-21): meridianCatalystSection (play-brief-intel.ts)
// discloses staleness on the exact same ctx.meridian read via a "Last snapshot ... may lag" prefix,
// but this narrative bullet rendered the identical Meridian catalyst with a confident, actionable
// instruction ("Vol can expand — tighten or reduce size") with zero staleness disclosure — the same
// split the #5166 news-catalyst fix already named as a bug pattern for a sibling freshness signal.
function meridianItem(overrides: Partial<{ days_until: number; title: string; kind: string; impact: string; expected_move_pct: number | null }> = {}) {
  return {
    id: "fda:NRG:2026-09-08",
    kind: "fda",
    title: "FDA decision",
    subtitle: null,
    date: "2026-09-08",
    time: null,
    impact: "high",
    days_until: 1,
    ticker: "NRG",
    date_status: null,
    importance: 4,
    is_printed: null,
    expected_move_pct: null,
    ...overrides,
  };
}

test("catalystCoaching: FRESH Meridian catalyst renders the instruction with no stale-lead", () => {
  const readMs = Date.parse("2026-09-07T12:00:00.000Z");
  const line = catalystCoaching(
    ctx({
      readMs,
      meridian: {
        as_of: new Date(readMs - 5_000).toISOString(), // 5s old — well under the stale bound
        items: [meridianItem()],
        total_matched: 1,
      } as SwingPlayBriefContext["meridian"],
    }),
  );
  assert.match(line!, /Catalyst \*\*tomorrow\*\*/i);
  assert.match(line!, /FDA decision/i);
  assert.doesNotMatch(line!, /Last snapshot/i);
});

test("catalystCoaching: STALE Meridian catalyst (as_of past the 120s bound) discloses the lag instead of asserting a fresh read", () => {
  const readMs = Date.parse("2026-09-07T12:00:00.000Z");
  const line = catalystCoaching(
    ctx({
      readMs,
      meridian: {
        as_of: new Date(readMs - 5 * 60_000).toISOString(), // 5 minutes old — over MERIDIAN_CATALYST_STALE_MS
        items: [meridianItem()],
        total_matched: 1,
      } as SwingPlayBriefContext["meridian"],
    }),
  );
  assert.match(line!, /Last snapshot/i);
  assert.match(line!, /may lag/i);
  // The instruction still renders (the underlying event may well still be genuinely upcoming) —
  // this is a disclosure fix, not a suppression fix.
  assert.match(line!, /Catalyst \*\*tomorrow\*\*/i);
  assert.match(line!, /FDA decision/i);
});

// Adversarial follow-up to #4764's sibling-position disclosure (Ask Largo standing mandate,
// 2026-09-11): this brief's own contract can expire BEFORE the earnings print even when the
// ticker-level "earnings within 14d" fact fires, and a concurrent same-ticker sibling can carry a
// later expiry that IS exposed. Before this fix both briefs got the identical "size down or exit
// before report" instruction regardless of which contract each was actually about.
function laneRow(overrides: Partial<HorizonPlay> = {}): HorizonPlay {
  // liveStatus defaults off the effective status (matching real production shape and the sibling
  // fixture in play-brief-lane-rank.test.ts): a genuinely open position (status "COMMIT") defaults
  // to liveStatus "OPEN"; a pre-entry WATCH row defaults to no liveStatus. rowInBucket keys off
  // liveStatus, not status (status "COMMIT" is the floor-gate flag, not a lifecycle field — see its
  // own doc comment) — a hardcoded "OPEN" default regardless of status used to make every WATCH-
  // status fixture row here silently mismatch the WATCH bucket once that fix landed.
  const status = overrides.status ?? "COMMIT";
  return {
    ticker: "NRG",
    direction: "LONG",
    horizon: "SWING",
    score: 64,
    status,
    contract: {
      ticker: "O:NRG260910C00050000",
      strike: 50,
      expiry: "2026-09-08",
      right: "C",
      dte: 3,
      mid: 2.1,
      bid: null,
      ask: null,
      delta: null,
      gamma: null,
      theta: null,
      vega: null,
      iv: null,
      openInterest: 0,
    },
    scoreFloor: 60,
    reason: "flow",
    entryPremium: 2.1,
    liveStatus: status === "COMMIT" ? "OPEN" : undefined,
    ...overrides,
  };
}

test("catalystCoaching: contract expires BEFORE the print — no gap-exposure instruction, not the generic warning", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      laneRows: [laneRow({ contract: { ...laneRow().contract, expiry: "2026-09-08" } })],
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /expires 2026-09-08/);
  assert.match(line!, /no earnings-gap exposure/i);
  assert.doesNotMatch(line!, /size down or exit before report/i);
});

test("catalystCoaching: contract expires AFTER the print — original warning still fires unchanged", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      laneRows: [laneRow({ contract: { ...laneRow().contract, expiry: "2026-09-19" } })],
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i);
  assert.doesNotMatch(line!, /no earnings-gap exposure/i);
});

test("catalystCoaching: SAME-DAY expiry + PREMARKET print is NOT safe — the gap already hit before the bell", () => {
  // A premarket print gaps the stock before the open; a contract expiring that same day was
  // alive through the open and experienced the gap despite expiring "on or before" the print.
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      laneRows: [laneRow({ contract: { ...laneRow().contract, expiry: "2026-09-10" } })],
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10", report_time: "premarket" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i, "premarket same-day expiry must NOT be called safe");
  assert.doesNotMatch(line!, /no earnings-gap exposure/i);
});

test("catalystCoaching: SAME-DAY expiry + confirmed AFTERHOURS print IS safe — option settles before the print lands", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      laneRows: [laneRow({ contract: { ...laneRow().contract, expiry: "2026-09-10" } })],
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10", report_time: "afterhours" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /no earnings-gap exposure/i);
  assert.doesNotMatch(line!, /size down or exit before report/i);
});

test("catalystCoaching: SAME-DAY expiry + UNKNOWN/unconfirmed timing defaults to NOT safe", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      laneRows: [laneRow({ contract: { ...laneRow().contract, expiry: "2026-09-10" } })],
      ecosystem: {
        ticker: "NRG",
        arsenal: {
          earnings: { days_until: 5, earnings_date: "2026-09-10", report_time: "unknown" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i, "unconfirmed timing must not be assumed safe");
});

// BUG FIX (2026-09-14, Ask Largo standing mandate, live repro PLAY): a same-day AFTERHOURS print
// already having landed (past 16:00 ET) must stop reading as a still-ahead risk event.
//
// BUG FIX #2 (2026-09-15, live re-verification of the fix above): `ctx.asOf` here MUST use the
// real production shape -- `"YYYY-MM-DD HH:mm ET"` (what `etStamp()` actually emits,
// play-brief-context.ts:181), never an ISO-8601 literal. The first version of these 5 tests used
// ISO asOf values (`"2026-09-14T23:07:00.000Z"`), which `Date.parse` parses fine -- so they stayed
// green while the real code (`Date.parse(ctx.asOf)` on the real ET-stamp format) silently returned
// NaN and made `alreadyPrinted` permanently false in production. Live repro confirmed the bug
// shipped: PLAY's real brief, read ~4h05m after its print landed, still showed the OLD "size down
// or exit before report" text. Fixed by parsing with `parseEtStamp` (falls back to `Date.parse`
// for the rare ISO-fallback case) -- these fixtures now use the real ET-stamp shape specifically
// so a future regression in the parse call, not just the branching logic, fails a test again.
test("catalystCoaching: same-day AFTERHOURS print already landed (past 16:00 ET) reads as already-printed, not still-ahead", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      asOf: "2026-09-14 19:07 ET", // real production asOf shape (etStamp), well past the 16:00 close
      ecosystem: {
        ticker: "PLAY",
        arsenal: {
          earnings: { days_until: 0, earnings_date: "2026-09-14", report_time: "afterhours" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /already printed/i);
  assert.doesNotMatch(line!, /size down or exit before report/i, "must not still frame an already-landed print as forward-looking");
});

// Sibling: the SAME afterhours print, read BEFORE the 16:00 close, must keep the forward-looking
// warning -- the fix must not assume "today" always means "already happened".
test("catalystCoaching: same-day AFTERHOURS print NOT yet landed (before 16:00 ET) keeps the forward-looking warning", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      asOf: "2026-09-14 14:00 ET", // real production asOf shape, still mid-session, print hasn't landed
      ecosystem: {
        ticker: "PLAY",
        arsenal: {
          earnings: { days_until: 0, earnings_date: "2026-09-14", report_time: "afterhours" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i);
  assert.doesNotMatch(line!, /already printed/i);
});

test("catalystCoaching: same-day PREMARKET print already landed (past 09:30 ET) reads as already-printed", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      asOf: "2026-09-14 11:00 ET", // real production asOf shape, well past the 09:30 open
      ecosystem: {
        ticker: "PLAY",
        arsenal: {
          earnings: { days_until: 0, earnings_date: "2026-09-14", report_time: "premarket" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /already printed/i);
  assert.doesNotMatch(line!, /size down or exit before report/i);
});

test("catalystCoaching: same-day PREMARKET print NOT yet landed (before 09:30 ET) keeps the forward-looking warning", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      asOf: "2026-09-14 08:00 ET", // real production asOf shape, still before the open
      ecosystem: {
        ticker: "PLAY",
        arsenal: {
          earnings: { days_until: 0, earnings_date: "2026-09-14", report_time: "premarket" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i);
  assert.doesNotMatch(line!, /already printed/i);
});

// UNKNOWN timing never claims already-printed, regardless of how late the read is -- same
// honest-absence discipline as the sibling noGapExposure branch above (never guess it landed).
test("catalystCoaching: same-day UNKNOWN timing never claims already-printed", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ entry: 2.1 }),
      asOf: "2026-09-14 19:07 ET", // real production asOf shape, late enough that a known bucket WOULD say already-printed
      ecosystem: {
        ticker: "PLAY",
        arsenal: {
          earnings: { days_until: 0, earnings_date: "2026-09-14", report_time: "unknown" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i);
  assert.doesNotMatch(line!, /already printed/i);
});

// BUG FOUND (Ask Largo standing mandate, 2026-10-15, live repro CLS WATCH): `ownContractExpiry`
// resolved THIS brief's own contract expiry by matching `ctx.laneRows` on ticker + `play.entry`
// (the position's entry PREMIUM) — but a pre-entry WATCH candidate has no entry premium at all
// (TerminalPlay.entry is pnl-anchor-only, populated starting at commit), so this match structurally
// could never succeed for any WATCH row. That made the `noGapExposure` safety check above
// unreachable for every WATCH candidate, even when the row's own prospective contract (known and
// already rendered elsewhere in the SAME brief, e.g. the Verdict header's "350C 9DTE") would show
// zero exposure. Live repro: CLS WATCH (2026-10-14/15) — prospective contract 350C expiring
// 2026-10-23, earnings 2026-10-26 (afterhours), i.e. 3 days AFTER this contract already expires —
// genuinely zero gap exposure, yet the live brief said "size down or exit before report" because
// `ownContractExpiry` returned null and the safety check never evaluated. Fixed by resolving the
// expiry from `play.occ` (parsed via the shared `parseOccSymbol`) FIRST — every TerminalPlay row,
// WATCH or committed, carries an occ built straight off its own `contract.expiry/right/strike`
// (adapters.ts) — falling back to the old laneRows/entryPremium match only when occ is absent.
test("catalystCoaching: WATCH candidate (no entry premium yet) resolves expiry via occ — no gap-exposure instruction, not the generic warning", () => {
  const line = catalystCoaching(
    ctx({
      // No `entry` at all — exactly the real WATCH shape (TerminalPlay.entry is unset pre-commit).
      play: play({ ticker: "CLS", status: "WATCH", occ: "O:CLS261023C00350000" }),
      laneRows: [], // no committed row to match against either — the real WATCH-only situation.
      ecosystem: {
        ticker: "CLS",
        arsenal: {
          earnings: { days_until: 12, earnings_date: "2026-10-26", report_time: "afterhours" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /expires 2026-10-23/);
  assert.match(line!, /no earnings-gap exposure/i);
  assert.doesNotMatch(line!, /size down or exit before report/i);
});

test("catalystCoaching: WATCH candidate with occ expiry still AFTER the print — original warning fires correctly", () => {
  const line = catalystCoaching(
    ctx({
      play: play({ ticker: "CLS", status: "WATCH", occ: "O:CLS261030C00350000" }), // expiry 2026-10-30, after the print
      laneRows: [],
      ecosystem: {
        ticker: "CLS",
        arsenal: {
          earnings: { days_until: 12, earnings_date: "2026-10-26", report_time: "afterhours" },
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
  );
  assert.match(line!, /size down or exit before report/i);
  assert.doesNotMatch(line!, /no earnings-gap exposure/i);
});

test("closedCoaching: MFE capture lesson", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 80,
      exitPnlPct: 20,
      mfeCapturePct: 25,
      closedReason: "thesis",
    }),
  );
  assert.match(line!, /Gave back the move/i);
  assert.match(line!, /thesis break/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-11-07, live repro MRNA:68): a high MFE capture (>=75%)
// used to unconditionally claim "Strong discipline ... replicate trim timing" regardless of
// whether the scale-out ladder's own +100% trigger ever actually armed -- the same gap
// lessonsSection's `mechanismConfirmed` gate (play-brief-intel.ts, 2026-11-01 PANW:67 fix) already
// closed for the sibling "Lessons" section. Live repro MRNA:68 (capture ~100%, closedReason
// "target", trimEnforcedBeforeClose:false) showed this section crediting trim discipline for the
// SAME exit the Lessons section correctly refused to credit -- a direct self-contradiction in one
// brief. These two tests pin both sides of the gate.
test("closedCoaching: high MFE capture with a CONFIRMED ladder exit still gets the trim-discipline credit", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 105,
      exitPnlPct: 100,
      mfeCapturePct: 95,
      closedReason: "target",
      trimEnforcedBeforeClose: true,
    }),
  );
  assert.match(line!, /\*\*Strong discipline\*\*/i);
  assert.match(line!, /replicate trim timing/i);
});

test("closedCoaching: high MFE capture with an UNCONFIRMED ladder exit (trimEnforcedBeforeClose: false) does not claim trim discipline (live repro MRNA:68)", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 100,
      exitPnlPct: 99.5,
      mfeCapturePct: null,
      closedReason: "target",
      trimEnforcedBeforeClose: false,
    }),
  );
  assert.ok(line);
  assert.doesNotMatch(line!, /Strong discipline/i);
  assert.doesNotMatch(line!, /replicate trim timing/i);
  assert.match(line!, /isn't confirmed to have fired/i);
});

test("closedCoaching: a round-trip past breakeven never renders a nonsensical negative MFE capture", () => {
  // Reproduces a live production case: INTC:35 peak +25.7%, exited -40.8% used to render
  // "only -158.9% MFE capture" (exitPnlPct / peak * 100), a percentage with no honest reading.
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 25.7,
      exitPnlPct: -40.8,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(line);
  assert.doesNotMatch(line!, /-158\.9%|MFE capture \*\*-/i);
  assert.match(line!, /round-tripped past breakeven/i);
});

test("closedCoaching: a round-trip with a real peak (>20%) gets trim-discipline advice", () => {
  // A meaningful favorable excursion existed (well past any plausible trim rail) before the
  // round-trip — the miss really was a trim-timing/discipline problem, so that advice fits.
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 129.7,
      exitPnlPct: -10,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(line);
  assert.match(line!, /\*\*Round-tripped past breakeven\*\* — was up \*\*\+129\.7%\*\* at peak, closed at \*\*-10\.0%\*\*; tighten at first trim rail next time\./);
});

test("closedCoaching: a round-trip with a near-zero peak (<=20%) gets entry/thesis advice instead of trim-rail advice", () => {
  // Live repro AAPL:36 (2026-09-13, Ask Largo standing mandate): peak only +1.3% -- nowhere near
  // any real trim rail (SWING_SCALE_OUT_POLICY fires at +100%) -- yet the generic "tighten at
  // first trim rail next time" advice fired anyway, implying a trim decision was missed when
  // there was never enough room to make one. The sibling MFE-capture branch two lines below
  // already gates similar advice on `play.peak > 20` (`else if (capture < 35 && play.peak > 20)`)
  // -- this reuses that exact same threshold for round_trip instead of inventing a new one, and
  // swaps the trailing clause only; the leading "**Round-tripped past breakeven**" phrase and the
  // peak/exit figures are unchanged, so this stays compatible with the existing prefix-matching
  // tests above.
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 1.3,
      exitPnlPct: -56.2,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(line);
  assert.match(
    line!,
    /\*\*Round-tripped past breakeven\*\* — was up \*\*\+1\.3%\*\* at peak, closed at \*\*-56\.2%\*\*; barely cleared breakeven before reversing — a trim rail wouldn't have helped here; review entry timing or thesis strength instead\./,
  );
  assert.doesNotMatch(line!, /tighten at first trim rail next time/);
});

// Regression for the run-on "Trade manager read" bullet (live repro AAPL:36, 2026-09-10, found
// during the standing Ask Largo deep-dive): closedCoaching joined its 2-3 distinct post-mortem
// points (outcome, MFE-capture/round-trip verdict, exit-reason lesson) with a bare space, and
// collectCoachingBullets wraps whatever closedCoaching returns as ONE "• " bullet — so a closed
// play with both an MFE-capture note and a closedReason rendered as one illegible run-on sentence
// instead of separate bullets, unlike every OPEN/WATCH coaching point (each gets its own push()).
test("closedCoaching: outcome + exit-reason are separate bullet points, not one run-on sentence", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 1.3,
      exitPnlPct: -56.2,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(line);
  const points = line!.split("\n• ");
  assert.equal(points.length, 3, `expected 3 separate bullet points, got: ${JSON.stringify(line)}`);
  assert.match(points[0], /^Exited \*\*-56\.2%\*\* vs peak \*\*\+1\.3%\*\*$/);
  assert.match(points[1], /^\*\*Round-tripped past breakeven\*\*/);
  assert.match(points[2], /^\*\*Stop fired\*\* \(stopped\)/);
});

// GAP FOUND (2026-09-28, Ask Largo standing mandate): the "Stop fired — check if entry was
// extended past invalidation" line only ever posed the question; entryTriggerUnderlyingPx and
// invalidationUnderlyingPx (both pinned at commit, static, valid post-close) are now threaded
// through closed-plays.ts/adapters.ts onto TerminalPlay, so closedCoaching can answer it.
test("closedCoaching: stopped LONG with entry/invalidation levels reports the real cushion", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "LONG",
      peak: 0,
      exitPnlPct: -55.1,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 90,
    }),
  );
  assert.ok(line);
  assert.match(
    line!,
    /\*\*Stop fired\*\* \(stopped\) — entry \*\*100\.00\*\* vs invalidation \*\*90\.00\*\*, a \*\*\+10\.0%\*\* cushion at commit/,
  );
});

test("closedCoaching: stopped SHORT with entry/invalidation levels reports the real cushion", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "SHORT",
      peak: 0,
      exitPnlPct: -40,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 110,
    }),
  );
  assert.ok(line);
  assert.match(
    line!,
    /\*\*Stop fired\*\* \(stopped\) — entry \*\*100\.00\*\* vs invalidation \*\*110\.00\*\*, a \*\*\+10\.0%\*\* cushion at commit/,
  );
});

// BUG FIX (Ask Largo standing mandate, 2026-10-20, live repro CRWV:61/MSFT:49): the cushion
// line used to unconditionally conclude "not that the stop was wrong" — a verdict watchForSection's
// own "Since it closed" section (play-brief-intel.ts) directly contradicts whenever spot has since
// reclaimed the exact same invalidation level ("the exit may have been early"). Both sections render
// in the same envelope for every closed+stopped play, so a member reading a reclaimed position saw
// the stop both cleared and implicated for the identical event. closedCoaching now defers to
// "Since it closed" instead of asserting a verdict that section can contradict.
test("closedCoaching: stopped LONG whose spot has since reclaimed invalidation defers to 'Since it closed' instead of asserting the stop wasn't wrong", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "LONG",
      peak: 0,
      exitPnlPct: -55.1,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 90,
    }),
    95, // spot back above the 90 invalidation level — reclaimed
  );
  assert.ok(line);
  assert.doesNotMatch(line!, /not that the stop was wrong/i);
  assert.match(line!, /see "Since it closed" below/i);
});

test("closedCoaching: stopped SHORT whose spot has since reclaimed invalidation (dropped back below it) defers to 'Since it closed'", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "SHORT",
      peak: 0,
      exitPnlPct: -40,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 110,
    }),
    105, // spot back below the 110 invalidation level — reclaimed for a SHORT
  );
  assert.ok(line);
  assert.doesNotMatch(line!, /not that the stop was wrong/i);
  assert.match(line!, /see "Since it closed" below/i);
});

test("closedCoaching: stopped LONG whose spot remains through invalidation keeps the original 'not that the stop was wrong' framing (no regression)", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "LONG",
      peak: 0,
      exitPnlPct: -55.1,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 90,
    }),
    85, // spot still below the 90 invalidation level — not reclaimed
  );
  assert.ok(line);
  assert.match(line!, /not that the stop was wrong/i);
  assert.doesNotMatch(line!, /Since it closed/i);
});

test("closedCoaching: stopped play with no spot argument (caller omitted it) keeps the original framing (safe default)", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      direction: "LONG",
      peak: 0,
      exitPnlPct: -55.1,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: 90,
    }),
  );
  assert.ok(line);
  assert.match(line!, /not that the stop was wrong/i);
});

test("closedCoaching: stopped play missing either level falls back to the generic prompt", () => {
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 0,
      exitPnlPct: -30,
      closedReason: "stopped",
      entryTriggerUnderlyingPx: 100,
      invalidationUnderlyingPx: null,
    }),
  );
  assert.ok(line);
  const points = line!.split("\n• ");
  assert.match(points[points.length - 1], /^\*\*Stop fired\*\* \(stopped\) — check if entry was extended past invalidation\.$/);
});

test("closedCoaching: discloses a real drawdown before outcome (gap fix 2026-09-18)", () => {
  // Live repro shape: CRWD-style position that dipped hard before eventually closing — the raw
  // trough was computed (adapters.ts) but never reached any CLOSED-bucket narrative section.
  const line = closedCoaching(
    play({
      status: "CLOSED",
      peak: 161.3,
      trough: -57.2,
      exitPnlPct: 40.0,
      mfeCapturePct: 25,
      closedReason: null,
    }),
  );
  assert.ok(line);
  assert.match(line!, /Drawdown before outcome/i);
  assert.match(line!, /-57\.2%/);
  assert.match(line!, /\+40\.0%/);
});

test("closedCoaching: no trough line when trough is near-identical to the exit (stop fired at the low, no separate swing to note — live repro NN:32, gap fix 2026-09-18)", () => {
  // A stopped exit routinely fires AT (or within noise of) the worst mark recorded — trough and
  // exitPnlPct end up fmtPct'd to the same displayed number. The old unconditional gate rendered
  // "dipped to -60.3% at its worst before closing at -60.3%", falsely implying a distinct
  // intra-trade low worth learning from when the trough *was* the outcome.
  const stoppedAtTrough = closedCoaching(
    play({
      status: "CLOSED",
      peak: 24.4,
      trough: -60.26,
      exitPnlPct: -60.26,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(stoppedAtTrough);
  assert.doesNotMatch(stoppedAtTrough!, /Drawdown before outcome/i);

  // A genuine gap between trough and exit (position recovered off its low before finally closing)
  // still fires — the fix narrows the gate, it does not remove the feature.
  const recoveredOffTrough = closedCoaching(
    play({
      status: "CLOSED",
      peak: 24.4,
      trough: -60.26,
      exitPnlPct: -30.0,
      mfeCapturePct: null,
      closedReason: "stopped",
    }),
  );
  assert.ok(recoveredOffTrough);
  assert.match(recoveredOffTrough!, /Drawdown before outcome/i);
  assert.match(recoveredOffTrough!, /-60\.3%/);
  assert.match(recoveredOffTrough!, /-30\.0%/);
});

test("closedCoaching: no trough line when the swing is shallow (<40pt) or trough never went negative", () => {
  const shallow = closedCoaching(
    play({ status: "CLOSED", peak: 30, trough: -5, exitPnlPct: 20, closedReason: null }),
  );
  assert.doesNotMatch(shallow ?? "", /Drawdown before outcome/i);

  const neverNegative = closedCoaching(
    play({ status: "CLOSED", peak: 80, trough: 10, exitPnlPct: 20, closedReason: null }),
  );
  assert.doesNotMatch(neverNegative ?? "", /Drawdown before outcome/i);
});

test("closedCoaching: no trough line when trough is missing (honest absence, never fabricated)", () => {
  const line = closedCoaching(
    play({ status: "CLOSED", peak: 80, trough: null, exitPnlPct: 20, closedReason: null }),
  );
  assert.doesNotMatch(line ?? "", /Drawdown before outcome/i);
});

// ─── vectorPlayCoaching ─────────────────────────────────────────────────────

test("vectorPlayCoaching: stale Vector returns null (Largo C2)", () => {
  const vec = {
    freshness: "stale",
    play: {
      bias: "long",
      headline: "Ride momentum",
      invalidation: "below 50",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  assert.equal(vectorPlayCoaching(vec, play({ direction: "LONG" })), null);
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — completes the #5351/#5353/#5355/#5356 sweep
// across this file): vectorPlayCoaching sampled a fresh Date.now() instead of consulting the
// request-wide ctx.readMs anchor, so this bullet's freshness verdict could disagree with sibling
// coaching bullets (magnetCoaching, confluenceCoaching, crossDeskCoaching, shortInterestCoaching)
// judging the identical vec snapshot in the same compose pass. Same anchor-vs-real-clock proof
// shape as magnetCoaching's own readMs test: vec.asOf carries no dataAgeMs, so staleness falls
// through to the readMs-vs-asOf branch.
test("vectorPlayCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    play: { bias: "long", headline: "Ride momentum", invalidation: "below 50" },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = vectorPlayCoaching(vec, play({ direction: "LONG" }), null, false, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  assert.match(fresh!, /Ride momentum/);

  const noAnchor = vectorPlayCoaching(vec, play({ direction: "LONG" }), null, false);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("vexCoaching: stale Vector returns null (Largo C2)", () => {
  const vec = {
    freshness: "stale",
    vexFlip: 100,
    vexWalls: { callWalls: [{ strike: 105, pct: 5 }], putWalls: [] },
  } as unknown as Parameters<typeof vexCoaching>[0];
  assert.equal(vexCoaching(vec, 102), null);
});

test("vexCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    vexFlip: 100,
    vexWalls: { callWalls: [{ strike: 105, pct: 5 }], putWalls: [] },
  } as unknown as Parameters<typeof vexCoaching>[0];
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = vexCoaching(vec, 102, null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  const noAnchor = vexCoaching(vec, 102, null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("magnetCoaching: stale Vector returns null (Largo C2)", () => {
  const vec = {
    freshness: "stale",
    magnet: { strike: 100, distancePct: 0.5, pull: "at" },
    regime: { posture: "long", label: "LONG" },
  } as unknown as Parameters<typeof magnetCoaching>[1];
  assert.equal(magnetCoaching(ctx(), vec, 100), null);
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — #5351/#5353/#5355 follow-up): magnetCoaching
// sampled `Date.now()` twice (its own vectorSnapshotStale check, plus an implicit second read
// inside resolveGammaPosture(ctx, vec)) instead of consulting `ctx.readMs`, the single canonical
// "now" composeSwingPlayBrief stamps once before any section builds. Same test shape as #5355's
// counterThesisLine regression: vec.asOf carries no dataAgeMs, so staleness falls through to the
// readMs-vs-asOf branch — ctx.readMs is set to the SAME instant as vec.asOf (genuinely fresh),
// while the real wall clock at actual test-run time is weeks later, past the 120s Vector window.
test("magnetCoaching: uses ctx.readMs, not the real wall clock, to judge Vector freshness", () => {
  const readMs = Date.parse("2026-09-05T20:00:00.000Z");
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    // strike/distancePct kept self-consistent with spot=100 below (distance is recomputed from
    // spot/strike, not trusted off this field verbatim — see the dedicated recompute tests above).
    magnet: { strike: 103, distancePct: 3, pull: "up" },
    regime: { posture: "long", label: "LONG GAMMA" },
  } as unknown as Parameters<typeof magnetCoaching>[1];
  const line = magnetCoaching(ctx({ readMs }), vec, 100);
  assert.ok(line, "ctx.readMs-fresh Vector magnet must render, not be dropped as stale");
  assert.match(line!, /Gamma magnet/i);
  assert.match(line!, /Dealer hedging center of mass/i);
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — sweep of the play-brief-narrative.ts
// toFixed-vs-roundFloats rounding-mismatch fix into this sibling file's price-level coaching
// bullets). Same live-repro shape as fmt-money.test.ts's fmtPriceLevel suite: 152.035's raw
// IEEE-754 storage rounds DOWN with plain toFixed(2) ("152.03") but UP with roundFloats' own
// Math.round(n*100)/100 algorithm ("152.04") — and the SAME raw magnet strike is also exposed as
// a plain number in envelope.levels (the response's roundFloats()'d "gamma magnet" level), so a
// bullet built with plain toFixed(2) could silently disagree with the rest of the response.
test("magnetCoaching: strike matches roundFloats' rounding, not plain toFixed(2), at a half-cent boundary", () => {
  const readMs = Date.parse("2026-09-05T20:00:00.000Z");
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    magnet: { strike: 152.035, distancePct: 3, pull: "up" },
    regime: { posture: "long", label: "LONG GAMMA" },
  } as unknown as Parameters<typeof magnetCoaching>[1];
  const line = magnetCoaching(ctx({ readMs }), vec, 100);
  assert.ok(line);
  assert.match(line!, /\*\*Gamma magnet 152\.04\*\*/, "must round like roundFloats (152.04), not plain toFixed(2) (152.03)");
  assert.doesNotMatch(line!, /152\.03/);
});

// BUG FIX (Ask Largo standing mandate, live repro MSTR 2026-10-25): `m.distancePct` is the raw
// upstream Vector-computed distance, baked in against Vector's OWN spot snapshot at write time —
// which can differ fractionally from this brief's canonical `spot` param. collectFocalLevels
// (play-brief-narrative.ts) recomputes the identical magnet's distance fresh from `spot`, and that
// recomputed value is what feeds both the "Why this setup" narration and the structureLadder widget
// (play-brief-ladder.ts's own header comment: that widget "can never disagree with 'Trade manager
// read' about where ... the gamma flip sits"). Live repro: MSTR, magnet strike 161.56, spot 146.54
// — spot-derived distance is 10.2498...% (rounds to 10.2%), but the live response's Trade manager
// read bullet showed 10.3%, meaning `vec.magnet.distancePct` disagreed with spot/strike by itself.
test("magnetCoaching: distance is recomputed from spot/strike, not trusted verbatim off the upstream snapshot (Ask Largo, live MSTR repro)", () => {
  const readMs = Date.parse("2026-09-05T20:00:00.000Z");
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    // Deliberately WRONG relative to strike=161.56/spot=146.54 (true distance ~10.25%, i.e. "10.2%"
    // once rounded) — simulates the upstream Vector snapshot having baked in a slightly different
    // spot at write time than this brief's own canonical spot.
    magnet: { strike: 161.56, distancePct: 10.8, pull: "up" },
    regime: { posture: "long", label: "LONG GAMMA" },
  } as unknown as Parameters<typeof magnetCoaching>[1];
  const line = magnetCoaching(ctx({ readMs }), vec, 146.54);
  assert.ok(line);
  assert.match(line!, /\+10\.2% from spot/, "must show the spot/strike-derived 10.2%, matching the ladder/focal-level reading elsewhere in the same brief");
  assert.doesNotMatch(line!, /10\.8%/, "must not surface the upstream snapshot's own stale-relative-to-spot distance verbatim");
});

// Same root fix, the OTHER failure direction: a stale upstream distancePct that reads "far" while
// the true spot/strike distance is actually inside the 1.2% "sitting on the magnet" band must still
// get the near-magnet framing, not the generic pivot-node framing.
test("magnetCoaching: near-magnet threshold also uses the recomputed distance, not the upstream snapshot's", () => {
  const readMs = Date.parse("2026-09-05T20:00:00.000Z");
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    // Upstream says "5% away" (would NOT trip the near-magnet framing), but strike=101/spot=100 is
    // genuinely only 1% away — inside the <1.2% "near" band.
    magnet: { strike: 101, distancePct: 5, pull: "at" },
    regime: { posture: "long", label: "LONG GAMMA" },
  } as unknown as Parameters<typeof magnetCoaching>[1];
  const line = magnetCoaching(ctx({ readMs }), vec, 100);
  assert.ok(line);
  assert.match(line!, /You're sitting on the magnet/, "near framing must follow the real spot/strike distance (1%), not the stale upstream 5%");
});

test("flowPrintsCoaching: stale Vector returns null (Largo C2)", () => {
  const vec = {
    freshness: "stale",
    flowMarkers: {
      available: true,
      prints: [{ side: "call", strike: 100, premium: 2_000_000 }],
      meta: { largeFound: 1 },
    },
  } as unknown as Parameters<typeof flowPrintsCoaching>[0];
  assert.equal(flowPrintsCoaching(vec, play({ direction: "LONG" })), null);
});

test("flowPrintsCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    flowMarkers: {
      available: true,
      prints: [{ side: "call", strike: 100, premium: 2_000_000 }],
      meta: { largeFound: 1 },
    },
  } as unknown as Parameters<typeof flowPrintsCoaching>[0];
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = flowPrintsCoaching(vec, play({ direction: "LONG" }), null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  const noAnchor = flowPrintsCoaching(vec, play({ direction: "LONG" }), null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("wallDynamicsCoaching: stale Vector returns null (Largo C2)", () => {
  const vec = {
    freshness: "stale",
    wallEvents: [
      { kind: "call_wall_build", message: "wall building", strike: 100 },
      { kind: "put_wall_fade", message: "put fading", strike: 95 },
    ],
  } as unknown as Parameters<typeof wallDynamicsCoaching>[0];
  assert.equal(wallDynamicsCoaching(vec), null);
});

test("wallDynamicsCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    wallEvents: [
      { kind: "call_wall_build", message: "wall building", strike: 100 },
      { kind: "put_wall_fade", message: "put fading", strike: 95 },
    ],
  } as unknown as Parameters<typeof wallDynamicsCoaching>[0];
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = wallDynamicsCoaching(vec, null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  const noAnchor = wallDynamicsCoaching(vec, null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("collectCoachingBullets: stale Vector suppresses VEX/magnet/flow coaching lines", () => {
  const bullets = collectCoachingBullets(
    ctx({
      vector: {
        freshness: "stale",
        dataAgeMs: 200_000,
        spot: 100,
        vexFlip: 98,
        magnet: { strike: 100, distancePct: 0.2, pull: "at" },
        flowMarkers: {
          available: true,
          prints: [{ side: "call", strike: 100, premium: 1_500_000 }],
          meta: { largeFound: 1 },
        },
        play: { bias: "long", headline: "Breakout", invalidation: "95" },
      } as SwingPlayBriefContext["vector"],
    }),
    "open",
    100,
  );
  const joined = bullets.join("\n");
  assert.doesNotMatch(joined, /VEX lens|Gamma magnet|Large print|Vector desk:/i);
});

test("collectCoachingBullets: a losing ticker track record reaches the aggregate bullet list", () => {
  const bullets = collectCoachingBullets(
    ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 2, wins: 0, losses: 2 } }),
    "open",
    null,
  );
  assert.ok(bullets.some((b) => /Ticker history.*AAPL is 0W \/ 2L/.test(b)));
});

// FINDINGS 2026-09-09, CORRECTED 2026-09-13 (live AAPL repro): crossDeskCoaching's "Cross-desk
// friction" bullet and vectorPlayCoaching's own bullet both fired for the same Vector-vs-swing
// misalignment, each citing the identical headline as a separate fact — a bullet-dump duplicate,
// not two independent reads. The 2026-09-09 fix only dropped the "cross-check" framing clause and
// left the headline itself duplicated; this test used to assert the headline was KEPT in the
// Vector desk bullet, which was the bug, live-reproduced again on a real brief 2026-09-13.
test("collectCoachingBullets: crossDeskCoaching's Vector-conflict bullet suppresses vectorPlayCoaching's redundant headline AND cross-check clause", () => {
  const bullets = collectCoachingBullets(
    ctx({
      vector: {
        spot: 100,
        play: { bias: "short", headline: "Fade the rip", invalidation: "102.00", thesis: "mean reversion" },
      } as SwingPlayBriefContext["vector"],
    }),
    "open",
    100,
  );
  const joined = bullets.join("\n");
  const friction = bullets.filter((b) => /Cross-desk friction/i.test(b));
  const vectorDesk = bullets.filter((b) => /^• Vector desk:/i.test(b));
  assert.equal(friction.length, 1, `expected exactly one Cross-desk friction bullet, got: ${joined}`);
  assert.match(friction[0]!, /Fade the rip/);
  assert.equal(vectorDesk.length, 1, `expected exactly one Vector desk bullet, got: ${joined}`);
  // The Vector desk bullet keeps its own non-duplicative content (invalidation) but must NOT
  // repeat the headline already quoted by the Cross-desk friction bullet above, nor the
  // "cross-check" framing already delivered by that same bullet.
  assert.doesNotMatch(vectorDesk[0]!, /Fade the rip/);
  assert.doesNotMatch(vectorDesk[0]!, /cross-check/i);
  assert.match(vectorDesk[0]!, /102\.00/);
});

// BUG FOUND (2026-09-22, Ask Largo standing mandate, fresh crossDeskCoaching audit pass): both
// dedup guards above — this file's own `vectorConflictAlreadyNoted` (composeCoachingBullets) AND
// play-brief-narrative.ts's `counterThesisLine` sibling — detect "crossDeskCoaching already named
// the Vector conflict" by regex-matching the RENDERED TEXT for the literal substring
// "Vector bearish"/"Vector bullish" (renderCrossDeskConflict's `${lead.desk} ${lead.claim}` format
// when Vector is the LEAD conflict). But renderCrossDeskConflict formats a NON-lead ("rest")
// conflict differently: `${c.desk} also reads ${c.claim}` — "Vector also reads bearish (...)" —
// which the same regex does NOT match, because "Vector" is followed by "also", not directly by
// "bearish"/"bullish". Vector's own weight (structure, base 3) is high enough to be the lead for
// every archetype EXCEPT FLOW_ACCUMULATION, whose archetype bonus goes to HELIX's "flow" evidence
// kind instead (2+2=4 > Vector's un-bonused 3) — so a FLOW_ACCUMULATION swing with BOTH HELIX and
// Vector conflicting demotes Vector to "rest", the dedup regex silently fails, and the exact
// "triple restated" duplication the 2026-09-09 fix (documented above) was built to prevent comes
// back: vectorPlayCoaching renders the SAME headline crossDeskCoaching already quoted, as a
// separate "Vector desk:" bullet, because it's told (falsely) that the conflict was never noted.
test("collectCoachingBullets: Vector-conflict headline still duplicates when a FLOW_ACCUMULATION archetype demotes Vector below HELIX in the friction ranking", () => {
  const bullets = collectCoachingBullets(
    ctx({
      play: play({ direction: "LONG", archetype: "FLOW_ACCUMULATION" }),
      vector: {
        spot: 100,
        // `invalidation` present (same as the LEAD-conflict dedup test above) so vectorPlayCoaching
        // still has non-duplicative content to render once the headline itself is correctly
        // suppressed — proving suppression, not just incidentally emitting no bullet at all.
        play: { bias: "short", headline: "Fade the rip", invalidation: "102.00", grade: "B" },
      } as SwingPlayBriefContext["vector"],
      ecosystem: {
        ticker: "XYZ",
        recent_flow: { window_hours: 24, print_count: 40, call_premium: 400_000, put_premium: 1_600_000, unknown_premium: 0 },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    "open",
    100,
  );
  const joined = bullets.join("\n");
  const friction = bullets.filter((b) => /Cross-desk friction/i.test(b));
  const vectorDesk = bullets.filter((b) => /^• Vector desk:/i.test(b));
  assert.equal(friction.length, 1, `expected exactly one Cross-desk friction bullet, got: ${joined}`);
  // Vector is real content in the friction bullet, just not the LEAD clause — confirms the demotion
  // this test targets actually happened rather than Vector being absent entirely.
  assert.match(friction[0]!, /Vector also reads bearish \(Fade the rip\)/);
  assert.equal(vectorDesk.length, 1, `expected exactly one Vector desk bullet, got: ${joined}`);
  // The bug: without this fix, vectorDesk[0] repeats "Fade the rip" verbatim — the same headline
  // the friction bullet already quoted two lines above it in the same document.
  assert.doesNotMatch(
    vectorDesk[0]!,
    /Fade the rip/,
    `Vector desk bullet must not repeat the headline crossDeskCoaching already quoted: ${joined}`,
  );
  assert.match(vectorDesk[0]!, /102\.00/);
});

// FINDINGS 2026-09-11 (live GOOG WATCH-bucket repro): "Flag anchor 329.87" and "Entry geometry
// AT TRIGGER" appeared near-verbatim in BOTH "Trade manager read" (this module's watch-bucket
// bullets) and "Watch levels" (watchForSection, play-brief-intel.ts) — the same play.flagUnderlyingPx
// / play.entryStatus facts, rendered as near-identical sentences in two sections that both render
// together for every WATCH play. Same duplication class as recNote/rails (#4261) and the
// earnings-warning fix (#4757): a section added later (#4104) re-derived facts the original section
// (#4056) already carried.
test("collectCoachingBullets: does not repeat Flag anchor / Entry geometry — watchForSection already carries them", () => {
  const bullets = collectCoachingBullets(
    ctx({
      play: play({
        flagUnderlyingPx: 329.87,
        entryStatus: "at_trigger",
      }),
    }),
    "watch",
    100,
  );
  const joined = bullets.join("\n");
  assert.doesNotMatch(joined, /Flag anchor/i);
  assert.doesNotMatch(joined, /Entry geometry/i);
});

test("vectorPlayCoaching: null when Vector has no play headline or invalidation", () => {
  assert.equal(vectorPlayCoaching(null, play()), null);
  assert.equal(
    vectorPlayCoaching({ play: {} } as unknown as Parameters<typeof vectorPlayCoaching>[0], play()),
    null,
  );
});

test("vectorPlayCoaching: uses play.bias not thesis substring (long-gamma thesis vs short bias)", () => {
  const vec = {
    play: {
      bias: "short",
      headline: "Fade into wall",
      thesis: "Long gamma (spot pinned)",
      invalidation: "102.00",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }));
  assert.ok(line);
  assert.match(line!, /cross-check/i);
  assert.doesNotMatch(line!, /aligned with swing lane/i);
});

// FINDINGS 2026-09-09, CORRECTED 2026-09-13 (live AAPL repro): crossDeskCoaching and
// vectorPlayCoaching independently derive the SAME misalignment (vp.bias vs play.direction) from
// the SAME vec.play input — when crossDeskCoaching already fires, its "Cross-desk friction"
// bullet quotes `vp.headline` verbatim. The 2026-09-09 fix only dropped the redundant
// "cross-check" framing clause and left the headline itself duplicated — live-reproduced on a
// real AAPL brief 2026-09-13 with "Cross-desk friction — Vector bearish (POSITION · momentum
// short...)" immediately followed by "Vector desk: **POSITION · momentum short...**", the
// identical text twice. This test used to assert the headline was KEPT (codifying the bug); it
// now asserts the headline is dropped while invalidation (non-duplicative content) still renders.
test("vectorPlayCoaching: omits BOTH the cross-check clause AND the already-quoted headline when the conflict was noted elsewhere, but keeps invalidation", () => {
  const vec = {
    play: {
      bias: "short",
      headline: "Fade into wall",
      thesis: "Long gamma (spot pinned)",
      invalidation: "102.00",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }), undefined, true);
  assert.ok(line);
  assert.doesNotMatch(line!, /cross-check/i);
  assert.doesNotMatch(line!, /Fade into wall/);
  assert.match(line!, /102\.00/);
});

// BUG FIX (2026-09-15, Ask Largo standing mandate, live repro TDOC/ASAN): `vp.bias` is a
// four-value enum ("long"/"short"/"range"/"neutral"), not just the two directional values the old
// `aligned` check recognized — a non-directional bias (Vector explicitly declining to take a
// position, e.g. "stand aside — no clean edge") used to fall into the same `!aligned` branch as a
// genuine directional conflict, appending "cross-check Vector thesis vs swing direction" right
// after a headline that already said Vector has no opinion.
test("vectorPlayCoaching: a non-directional Vector bias ('range'/'neutral') gets neither 'aligned' nor 'cross-check' framing (live TDOC/ASAN repro)", () => {
  const vec = {
    play: {
      bias: "neutral",
      headline: "POSITION · stand aside — no clean edge",
      thesis: "No clean directional setup on this read",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }));
  assert.ok(line);
  assert.match(line!, /stand aside/);
  assert.doesNotMatch(line!, /cross-check/i, "a 'no opinion' bias must not read as a directional conflict");
  assert.doesNotMatch(line!, /aligned with swing lane/i, "a 'no opinion' bias must not claim alignment either");
});

test("vectorPlayCoaching: a 'range' bias behaves the same as 'neutral' — neither framing fires", () => {
  const vec = {
    play: {
      bias: "range",
      headline: "POSITION · range-bound, no directional edge",
      thesis: "Chop between walls",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "SHORT" }));
  assert.ok(line);
  assert.doesNotMatch(line!, /cross-check/i);
  assert.doesNotMatch(line!, /aligned with swing lane/i);
});

// rangeBiasEntryCollisionCoaching (Ask Largo enhancement idea #2, PR #4076 comment 6131711926):
// a WATCH setup's own entry trigger colliding with the specific rail Vector's range-fade play
// would trade the opposite way at. Live repro shape: WATCH:SNOW, 2026-10-12 (LONG entry trigger
// 369.49 sitting right at Vector's own range call wall 370 — "sell the rip" zone).
test("rangeBiasEntryCollisionCoaching: fires on a LONG entry trigger sitting at Vector's range call wall (live SNOW shape)", () => {
  const vec = {
    play: { bias: "range" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  const line = rangeBiasEntryCollisionCoaching(
    ctx(),
    play({ direction: "LONG", entryTriggerUnderlyingPx: 369.49 }),
    "watch",
    vec,
  );
  assert.match(line!, /Range collision/i);
  assert.match(line!, /369\.49/);
  assert.match(line!, /370/);
  assert.match(line!, /sell-the-rip/i);
  assert.doesNotMatch(line!, /cross-check/i, "must not reuse the directional-conflict framing");
  assert.doesNotMatch(line!, /aligned with swing lane/i);
});

test("rangeBiasEntryCollisionCoaching: symmetric on SHORT vs the put wall (buy-the-dip zone)", () => {
  const vec = {
    play: { bias: "range" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  const line = rangeBiasEntryCollisionCoaching(
    ctx(),
    play({ direction: "SHORT", entryTriggerUnderlyingPx: 331 }),
    "watch",
    vec,
  );
  assert.match(line!, /Range collision/i);
  assert.match(line!, /buy-the-dip/i);
  assert.match(line!, /put wall/i);
});

test("rangeBiasEntryCollisionCoaching: silent when the entry trigger has real room from the wall (outside the band)", () => {
  const vec = {
    play: { bias: "range" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  const line = rangeBiasEntryCollisionCoaching(
    ctx(),
    play({ direction: "LONG", entryTriggerUnderlyingPx: 350 }),
    "watch",
    vec,
  );
  assert.equal(line, null);
});

test("rangeBiasEntryCollisionCoaching: silent on a directional Vector bias ('long'/'short') — this is NOT crossDeskCoaching's job", () => {
  const vec = {
    play: { bias: "long" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  const line = rangeBiasEntryCollisionCoaching(
    ctx(),
    play({ direction: "LONG", entryTriggerUnderlyingPx: 369.49 }),
    "watch",
    vec,
  );
  assert.equal(line, null);
});

test("rangeBiasEntryCollisionCoaching: OPEN/CLOSED-only buckets never fire — entry trigger is a pre-entry concept", () => {
  const vec = {
    play: { bias: "range" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  const args = play({ direction: "LONG", entryTriggerUnderlyingPx: 369.49 });
  assert.equal(rangeBiasEntryCollisionCoaching(ctx(), args, "open", vec), null);
  assert.equal(rangeBiasEntryCollisionCoaching(ctx(), args, "closed", vec), null);
});

test("rangeBiasEntryCollisionCoaching: honest-null on any missing input, never a fabricated comparison", () => {
  const vec = {
    play: { bias: "range" },
    gexWalls: { callWalls: [{ strike: 370 }], putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  // No entry trigger yet.
  assert.equal(
    rangeBiasEntryCollisionCoaching(ctx(), play({ direction: "LONG", entryTriggerUnderlyingPx: null }), "watch", vec),
    null,
  );
  // No Vector snapshot at all.
  assert.equal(
    rangeBiasEntryCollisionCoaching(ctx(), play({ direction: "LONG", entryTriggerUnderlyingPx: 369.49 }), "watch", null),
    null,
  );
  // No call wall for a LONG setup to collide with.
  const noCallWall = {
    play: { bias: "range" },
    gexWalls: { putWalls: [{ strike: 330 }] },
  } as unknown as Parameters<typeof rangeBiasEntryCollisionCoaching>[3];
  assert.equal(
    rangeBiasEntryCollisionCoaching(
      ctx(),
      play({ direction: "LONG", entryTriggerUnderlyingPx: 369.49 }),
      "watch",
      noCallWall,
    ),
    null,
  );
});

test("vectorPlayCoaching: returns null when the ONLY content is the headline and it was already noted elsewhere", () => {
  const vec = {
    play: {
      bias: "short",
      headline: "Fade into wall",
      thesis: "Long gamma (spot pinned)",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  assert.equal(vectorPlayCoaching(vec, play({ direction: "LONG" }), undefined, true), null);
});

test("vectorPlayCoaching: keeps the headline when the conflict was NOT already noted elsewhere", () => {
  const vec = {
    play: {
      bias: "short",
      headline: "Fade into wall",
      thesis: "Long gamma (spot pinned)",
      invalidation: "102.00",
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }), undefined, false);
  assert.ok(line);
  assert.match(line!, /Fade into wall/);
  assert.match(line!, /cross-check/i);
});

test("vectorPlayCoaching: returned line has an EVEN count of ** bold markers (no unpaired marker corrupting markdown)", () => {
  const vec = {
    play: {
      headline: "Bull flag breakout",
      invalidation: "95.00",
      thesis: "long continuation",
      starred: ["102.50"],
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }));
  assert.ok(line);
  const boldMarkerCount = (line!.match(/\*\*/g) ?? []).length;
  assert.equal(boldMarkerCount % 2, 0, `expected an even (paired) count of **, got ${boldMarkerCount} in: ${line}`);
  assert.match(line!, /\*\*Bull flag breakout\*\*/);
  assert.match(line!, /\*\*95\.00\*\*/);
  assert.doesNotMatch(line!, /^\*\*Vector desk: \*\*/);
});

// FINDINGS 2026-09-09 (live NRG repro): VectorPlayEmit.starred is documented (vector-play-engine.ts)
// to ALWAYS have the headline as its first element. This coaching bullet rendered the headline once
// via `vp.headline`, then rendered `vp.starred[0]` a second time under a separate "starred level"
// label — duplicating the exact same text verbatim in one bullet.
test("vectorPlayCoaching: does not duplicate the headline as a 'starred level' (starred[0] IS the headline)", () => {
  const vec = {
    play: {
      headline: "POSITION · pivot at the 119.71 gamma flip — long above / short below",
      invalidation: "5m close back through 119.71",
      starred: [
        "POSITION · pivot at the 119.71 gamma flip — long above / short below",
        "Flip cross imminent — watch 119.71",
      ],
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }));
  assert.ok(line);
  const headlineOccurrences = (
    line!.match(/POSITION · pivot at the 119\.71 gamma flip — long above \/ short below/g) ?? []
  ).length;
  assert.equal(headlineOccurrences, 1, `headline must appear once, not duplicated as "starred level": ${line}`);
  assert.match(line!, /starred level \*\*Flip cross imminent — watch 119\.71\*\*/);
});

test("vectorPlayCoaching: omits the 'starred level' clause when there is no starred item beyond the headline", () => {
  const vec = {
    play: {
      headline: "Ride momentum",
      invalidation: "below 100",
      starred: ["Ride momentum"],
    },
  } as unknown as Parameters<typeof vectorPlayCoaching>[0];
  const line = vectorPlayCoaching(vec, play({ direction: "LONG" }));
  assert.ok(line);
  assert.doesNotMatch(line!, /starred level/);
});

test("vexCoaching: narrates vanna flip", () => {
  const line = vexCoaching(
    {
      vexFlip: 100,
      gammaFlip: 98,
      vexWalls: { callWalls: [{ strike: 105 }], putWalls: [] },
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    101,
  );
  assert.match(line!, /VEX lens/i);
  assert.match(line!, /diverge/i);
});

// FINDING 2026-09-21 (Ask Largo standing mandate, live repro AMD/HOOD/IBIT/... — 22 real committed/
// watch swing positions, 0/22 with both flips present did NOT trigger "diverge"): the divergence
// check used a FIXED $0.50 absolute gap, which is scale-blind across a book running $5-$700+.
// A high-priced ticker with a TRULY negligible gap (well under 1% of spot) used to still trip
// "diverge" just because $0.50 is a tiny fraction of a $600+ stock's price — this is the false-
// positive half of the bug the percent-of-spot fix closes.
test("vexCoaching: a sub-1%-of-spot gap on a high-priced ticker is NOT divergence (scale-blind $0.50 bug)", () => {
  const line = vexCoaching(
    {
      vexFlip: 610.9,
      gammaFlip: 610.3, // $0.60 gap — would have tripped the old fixed $0.50 bar, but is only 0.1% of spot
      vexWalls: { callWalls: [{ strike: 650 }], putWalls: [{ strike: 550 }] },
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    610,
  );
  assert.match(line!, /VEX lens/i);
  assert.doesNotMatch(line!, /diverge/i, "a 0.1%-of-spot gap must not be surfaced as a meaningful divergence");
});

// Same fix, the other direction: a genuinely wide gap (several percent of spot) on the SAME
// high-priced ticker must still be flagged — proves the percent-of-spot form isn't just silencing
// the bullet everywhere, only the scale-blind false positives.
test("vexCoaching: a multi-percent-of-spot gap on a high-priced ticker still flags divergence", () => {
  const line = vexCoaching(
    {
      vexFlip: 640,
      gammaFlip: 610, // $30 gap on a $600 spot = 5% — genuinely wide
      vexWalls: { callWalls: [{ strike: 650 }], putWalls: [{ strike: 550 }] },
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    600,
  );
  assert.match(line!, /VEX lens/i);
  assert.match(line!, /diverge/i);
});

// Without a spot, the divergence claim cannot be honestly scaled — omit rather than fall back to
// the scale-blind absolute check (LARGO-PRODUCT-CONTRACT.md's absence principle: omission over
// fabrication).
test("vexCoaching: omits the divergence claim entirely when spot is unavailable", () => {
  const line = vexCoaching(
    {
      vexFlip: 100,
      gammaFlip: 90, // a $10 gap that would clearly diverge if spot were known
      vexWalls: { callWalls: [{ strike: 105 }], putWalls: [] },
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    null,
  );
  assert.match(line!, /VEX lens/i);
  assert.doesNotMatch(line!, /diverge/i);
});

// FINDING 2026-09-08 (Ask Largo monitor cycle): confluence-zone scores are half-point weighted
// sums (call-wall 3, gamma-flip 2.5, ...), so a real score can land on e.g. 7.5. This line used to
// interpolate `top.score` raw (no rounding) while chartLevelsSection's "Levels on chart" section
// rounded the SAME zone's SAME score to a whole number — a member reading both saw two different
// numbers for one figure. Both sites now render `.toFixed(1)` so they agree.
test("confluenceCoaching: score renders at one-decimal precision, matching Levels-on-chart", () => {
  const line = confluenceCoaching(
    {
      confluenceZones: [{ center: 101, kinds: ["gamma-flip", "call-wall"], score: 7.5 }],
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    play({ direction: "LONG" }),
    100,
  );
  assert.match(line!, /score 7\.5/, "must show the real half-point score");
  assert.doesNotMatch(line!, /score 8\b/, "must not display a different rounding than Levels-on-chart");
});

// BUG FIX (2026-09-14, Ask Largo standing mandate, live repro IONX): this line used to join
// `top.kinds` bare, sharing the exact "call-wall" name with the single top-ranked wall the same
// brief's "Levels on chart" section shows elsewhere, even when the confluence engine picked a
// LOWER-ranked wall at a materially different price -- live repro showed "Confluence 22.00
// (call-wall + max-pain, score 5.0)" here while "Call wall (GEX): 24.00" sat elsewhere in the SAME
// brief. Same root cause/fix as chartLevelsSection's "Confluence nodes" bullet.
test("confluenceCoaching: discloses the zone's own wall price when it differs from the primary wall (live IONX repro)", () => {
  const line = confluenceCoaching(
    {
      spot: 22,
      gexWalls: { callWalls: [{ strike: 24 }], putWalls: [] },
      confluenceZones: [
        {
          center: 22,
          low: 21.5,
          high: 22.5,
          score: 5.0,
          kinds: ["call-wall", "max-pain"],
          levels: [
            { price: 22, kind: "call-wall" },
            { price: 22, kind: "max-pain" },
          ],
        },
      ],
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    play({ direction: "LONG" }),
    22,
  );
  assert.match(
    line!,
    /\*\*Confluence 22\.00\*\* \(call-wall@22 \+ max-pain, score 5\.0\)/,
    "must disclose the zone's own wall price (22), not silently share the primary wall's name (24)",
  );
});

// Sibling: a zone whose wall genuinely agrees with the primary wall keeps the plain kind name.
test("confluenceCoaching: keeps the plain kind name when the zone's wall matches the primary wall", () => {
  const line = confluenceCoaching(
    {
      spot: 22,
      gexWalls: { callWalls: [{ strike: 24 }], putWalls: [] },
      confluenceZones: [
        {
          center: 24,
          low: 23.5,
          high: 24.5,
          score: 5.0,
          kinds: ["call-wall", "max-pain"],
          levels: [
            { price: 24, kind: "call-wall" },
            { price: 24, kind: "max-pain" },
          ],
        },
      ],
    } as import("@/lib/bie/vector-full-state").VectorFullState,
    play({ direction: "LONG" }),
    22,
  );
  assert.match(line!, /\*\*Confluence 24\.00\*\* \(call-wall \+ max-pain, score 5\.0\)/);
  assert.doesNotMatch(line!, /call-wall@/);
});

// BUG FIX (Ask Largo standing mandate, 2026-09-21, live repro SNXX): before the optional `readMs`
// param existed, this function always sampled `Date.now()` itself instead of the request-wide
// anchor `composeSwingPlayBrief` stamps onto `ctx.readMs` — so a Vector snapshot near the 120s
// staleness boundary could read as FRESH here while a sibling section (`watchForSection`,
// play-brief-intel.ts) that samples its own `Date.now()` moments later in the SAME compose read
// the identical snapshot as STALE, producing two different numbers for "the put wall" in one
// brief. This test proves the anchor actually controls the verdict (not just accepted and
// ignored): the SAME vec/asOf combination reads FRESH under an anchor near it and STALE with no
// anchor at all (falling back to the real wall clock, which is ~25 years past this fixture's
// `asOf`) — i.e. the param is load-bearing, which is what lets composeSwingPlayBrief's single
// `ctx.readMs` keep this function and watchForSection in agreement.
test("confluenceCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-01-01T00:00:00.000Z",
    spot: 100,
    confluenceZones: [{ center: 100, kinds: ["max-pain"], score: 5.0 }],
  } as import("@/lib/bie/vector-full-state").VectorFullState;

  // Anchored 60s after asOf — well inside the 120s staleness window — must render.
  const anchoredReadMs = Date.parse("2026-01-01T00:01:00.000Z");
  const fresh = confluenceCoaching(vec, play({ direction: "LONG" }), 100, null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  assert.match(fresh!, /Confluence 100\.00/);

  // No anchor supplied -> falls back to the REAL Date.now(), decades past this fixture's `asOf` ->
  // must NOT render. Proves the anchor is what made the call above succeed, not a lenient default.
  const noAnchor = confluenceCoaching(vec, play({ direction: "LONG" }), 100, null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

// BUG FIX (Ask Largo standing mandate, 2026-09-21 market-open cycle — #5351/#5353/#5355/#5356
// follow-up): expectedMoveCoaching and wallIntegrityCoaching were named in #5356's own commit
// message as the next two call sites still needing this exact threading fix (they never took a
// readMs param at all, unlike their confluenceCoaching neighbor in the same push() block). Same
// test shape as confluenceCoaching's own anchor test above.
test("expectedMoveCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-01-01T00:00:00.000Z",
    spot: 100,
    expectedMove: { bands: [{ sigma: 1, low: 98, high: 102, movePts: 2 }] },
  } as unknown as Parameters<typeof expectedMoveCoaching>[0];

  const anchoredReadMs = Date.parse("2026-01-01T00:01:00.000Z");
  const fresh = expectedMoveCoaching(vec, 100, null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  assert.match(fresh!, /Expected move 1σ/);

  const noAnchor = expectedMoveCoaching(vec, 100, null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("wallIntegrityCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-01-01T00:00:00.000Z",
    wallIntegrity: { call: { tier: "firm" }, put: { tier: "firm" } },
  } as unknown as Parameters<typeof wallIntegrityCoaching>[0];

  const anchoredReadMs = Date.parse("2026-01-01T00:01:00.000Z");
  const fresh = wallIntegrityCoaching(vec, play({ direction: "LONG" }), null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  assert.match(fresh!, /wall firm/);

  const noAnchor = wallIntegrityCoaching(vec, play({ direction: "LONG" }), null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("dataHonestyCoaching: aged markAsOf warns not-live-synced (Largo C2/C3)", () => {
  const line = dataHonestyCoaching(
    ctx(),
    play({ markIsSync: false, markAsOf: "2026-09-04T21:45:18.731Z", status: "OPEN" }),
  );
  assert.match(line!, /option mark from \*\*2026-09-04/i);
  assert.match(line!, /not live-synced/i);
});

test("dataHonestyCoaching: markIsSync true (no timestamp) warns; fresh markAsOf does not", () => {
  const stale = dataHonestyCoaching(ctx(), play({ markIsSync: true, status: "OPEN" }));
  assert.match(stale!, /mark not synced to live tape/i);

  const fresh = dataHonestyCoaching(
    ctx(),
    play({ markIsSync: false, markAsOf: new Date().toISOString(), status: "OPEN" }),
  );
  assert.equal(fresh, null);
});

// Live repro 2026-09-11 (Ask Largo standing mandate, TWST): the Position section (play-brief.ts)
// already distinguishes two cases behind the SAME `markIsSync` flag — a real, live mark that just
// lacks a stored freshness timestamp (pnlPct is a real number: prints "Mark: $X _(live quote, no
// freshness timestamp)_") versus a genuinely unknown mark (pnlPct is null: prints "Mark: unknown").
// This coaching bullet never made that distinction — it fires the identical "mark not synced to
// live tape" wording for BOTH. For the live-quote-just-untimestamped case, that directly
// contradicts the Position section printed two blocks above it in the SAME brief: one line says
// "live quote", the very next section says "not synced to live tape" about the exact same mark.
// A member reading top-to-bottom sees the brief disagree with itself over one fact. The genuinely-
// unknown case (pnlPct null) is unaffected — "not synced to live tape" is the correct, honest
// wording there, and the test above still covers it.
test("dataHonestyCoaching: markIsSync true WITH a real pnlPct (live quote, no timestamp) does not contradict Position's own wording", () => {
  const line = dataHonestyCoaching(ctx(), play({ markIsSync: true, pnlPct: 7.0, status: "OPEN" }));
  assert.doesNotMatch(
    line!,
    /mark not synced to live tape/i,
    "must not claim the mark isn't synced when a real pnlPct proves a real live mark exists",
  );
  assert.match(line!, /freshness timestamp/i, "must still honestly flag the missing timestamp");
});

test("dataHonestyCoaching: closed play with markIsSync does not warn mark staleness", () => {
  const line = dataHonestyCoaching(ctx(), play({ markIsSync: true, status: "CLOSED" }));
  assert.equal(line, null);
});

test("dataHonestyCoaching: future-skewed Vector dataAgeMs (Infinity) warns 'clock-skewed', never the literal 'Infinitys' (Largo C2, 2026-09-16)", () => {
  const line = dataHonestyCoaching(
    ctx({
      vector: { dataAgeMs: Number.POSITIVE_INFINITY } as SwingPlayBriefContext["vector"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /Vector \*\*clock-skewed\*\* stale/i);
  assert.doesNotMatch(line!, /Infinitys/i);
});

test("dataHonestyCoaching: null Vector dataAgeMs with freshness stale still warns (Largo C2, 2026-09-16)", () => {
  const line = dataHonestyCoaching(
    ctx({
      vector: { dataAgeMs: undefined, freshness: "stale" } as SwingPlayBriefContext["vector"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /Vector \*\*clock-skewed\*\* stale/i);
});

test("dataHonestyCoaching: WATCH play with markIsSync does not warn mark staleness", () => {
  const line = dataHonestyCoaching(ctx(), play({ markIsSync: true, status: "WATCH" }));
  assert.equal(line, null);
});

test("dataHonestyCoaching: prior-session discovery scan warns", () => {
  const line = dataHonestyCoaching(
    ctx({ sessionDate: "2026-09-06", scanSessionDay: "2026-09-05" }),
    play(),
  );
  assert.match(line!, /swing discovery from \*\*2026-09-05\*\*/);
  assert.match(line!, /today's scan not yet run/);
});

test("dataHonestyCoaching: stale HELIX pipeline warns stale, not quiet", () => {
  const line = dataHonestyCoaching(
    ctx({ ecosystem: { flow_feed_fresh: false } as SwingPlayBriefContext["ecosystem"] }),
    play(),
  );
  assert.match(line!, /HELIX pipeline stale/);
  assert.match(line!, /not evidence of quiet tape/);
  assert.doesNotMatch(line!, /feed quiet/i);
});

test("dataHonestyCoaching: stale GEX matrix warns dealer posture may lag (Largo C2)", () => {
  const line = dataHonestyCoaching(
    ctx({
      ecosystem: {
        gex_positioning: {
          spot: 100,
          matrix_age_sec: 180,
          freshness: "cached",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play(),
  );
  assert.match(line!, /GEX matrix \*\*180s\*\* stale/);
  assert.match(line!, /dealer posture may lag spot/);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-20, static-code sweep): this GEX-staleness check
// (and its sibling age-label call) used to omit ctx.readMs entirely, defaulting
// gexMatrixStale/gexMatrixAgeMs to a FRESH Date.now() sample instead of the request-wide anchor
// every other staleness check in this same function already uses (vectorAgeStale above it,
// gexMatrixStale again below it for closedMarketNote) — the same #5351/#5353/#5355/#5356-class
// gap play-brief-types.ts's own `readMs` field doc comment names as a documented, not-yet-done
// follow-up sweep. `asof` is set FRESH relative to `readMs` (age 0, well under
// GEX_MATRIX_STALE_MS) but `readMs` itself is a fixed historical instant far from the real
// wall-clock "now" this test actually runs at — proving the verdict follows `ctx.readMs`, not the
// real clock (same proof shape as the file's existing "an explicit readMs anchor" tests for
// confluenceCoaching/magnetCoaching/vexCoaching etc.).
test("dataHonestyCoaching: GEX-staleness check uses ctx.readMs, not the real wall clock (2026-10-20 fix)", () => {
  const readMs = Date.parse("2026-09-20T14:00:00.000Z");
  const line = dataHonestyCoaching(
    ctx({
      readMs,
      ecosystem: {
        gex_positioning: {
          spot: 100,
          asof: new Date(readMs).toISOString(),
          gamma_posture: "long",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ status: "OPEN" }),
  );
  assert.doesNotMatch(
    line!,
    /GEX matrix \*\*\d/,
    `a gex read fresh relative to ctx.readMs must not warn stale just because the real wall clock has moved on, got: ${line}`,
  );
});

// GAP FOUND 2026-10-08 (Ask Largo standing mandate): neither staleness check above fires for the
// orthogonal "compute is fresh but the MARKET is CLOSED" case `market_session_note` exists to
// catch (vector-state-freshness.ts, PR #5306) — live repro INTC SWING:INTC:50 HOLD brief,
// 2026-10-08 20:05 ET (market CLOSED): the "Trade manager read" section's prominent "Right now"
// dealer-posture bullet (play-brief-narrative.ts's dealerPostureLine) carried zero caveat while
// the SAME envelope's buried evidence array separately said "Computed 3s ago, but the market is
// CLOSED as of this read — this reflects the last session's tape, not a live tick, however fresh
// the compute looks" for the identical Vector compute. These tests prove the fix: the same note
// now reaches this "Data caveat" bullet too.
test("dataHonestyCoaching: fresh Vector compute during a CLOSED market surfaces market_session_note", () => {
  const line = dataHonestyCoaching(
    ctx({
      vector: {
        dataAgeMs: 0,
        freshness: "live",
        market_session_note:
          "Computed 0s ago, but the market is CLOSED as of this read — this reflects the last session's tape, not a live tick, however fresh the compute looks.",
      } as SwingPlayBriefContext["vector"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /market is CLOSED as of this read/i);
  // Must not ALSO claim Vector is stale — the compute genuinely is fresh, only the market is shut.
  assert.doesNotMatch(line!, /Vector \*\*\d/i);
  // BUG FOUND 2026-10-08 (same cycle, live repro `GET /api/market/swing/play-brief` MU): the
  // closed-market note (market-session-disclosure.ts's `marketSessionDisclosure` /
  // play-brief-absence.ts's `gexMarketSessionNote`) already ends in its own period ("...however
  // fresh the compute looks."). This function's closing sentence unconditionally appends
  // ". Treat levels as indicative until refresh." after `warnings.join(" · ")`, so whenever the
  // closed-market note is the LAST warning pushed (it always is — pushed after every other check)
  // the two periods collide into a literal "..", live-confirmed verbatim in the MU COMMIT-NOW
  // brief's "Trade manager read" bullet: "...however fresh the compute looks.. Treat levels...".
  assert.doesNotMatch(line!, /\.\./, "must not double up the closed-market note's own trailing period");
});

test("dataHonestyCoaching: GEX-only market_session_note surfaces when Vector gives none", () => {
  const readMs = Date.parse("2026-09-20T14:00:00.000Z"); // Sun 10:00 ET -- CLOSED (same fixture instant play-brief-absence.test.ts's own gexMarketSessionNote tests use)
  const line = dataHonestyCoaching(
    ctx({
      readMs,
      ecosystem: {
        gex_positioning: {
          spot: 100,
          asof: new Date(readMs).toISOString(),
          gamma_posture: "long",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /market is CLOSED/i);
});

test("dataHonestyCoaching: Vector's own closed-market note suppresses a redundant GEX one (dedup, same shape as vectorConflictAlreadyNoted)", () => {
  const readMs = Date.parse("2026-09-20T14:00:00.000Z"); // Sun 10:00 ET -- CLOSED
  const line = dataHonestyCoaching(
    ctx({
      readMs,
      vector: {
        dataAgeMs: 0,
        freshness: "live",
        market_session_note: "VECTOR_CLOSED_MARKET_NOTE_MARKER",
      } as SwingPlayBriefContext["vector"],
      ecosystem: {
        gex_positioning: {
          spot: 100,
          asof: new Date(readMs).toISOString(),
          gamma_posture: "long",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /VECTOR_CLOSED_MARKET_NOTE_MARKER/);
  // The GEX-sourced note would independently say "the market is CLOSED" -- must not ALSO appear,
  // or the same real-world fact is restated twice in one bullet from two sources.
  const closedMentions = (line!.match(/market is CLOSED/gi) ?? []).length;
  assert.equal(closedMentions, 0, "Vector's note already covers it; the GEX one must not also fire");
});

test("dataHonestyCoaching: a genuinely stale Vector snapshot (by this file's own 120s bar) never leaks a closed-market note even if the field is set", () => {
  // Simulates a server/local-threshold disagreement (server's freshness bucket is live/recent up
  // to 600s; this file's own vectorAgeStale fires past 120s) -- the existing Vector-staleness
  // warning must win and the closed-market note must not also render.
  const line = dataHonestyCoaching(
    ctx({
      vector: {
        dataAgeMs: 150_000,
        freshness: "recent",
        market_session_note: "SHOULD_NOT_APPEAR",
      } as SwingPlayBriefContext["vector"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /Vector \*\*150s\*\* stale/);
  assert.doesNotMatch(line!, /SHOULD_NOT_APPEAR/);
});

test("dataHonestyCoaching: GEX-fallback closed-market note is attributed to the GEX matrix when Vector itself is stale (2026-10-17 fix, live repro NVDA:62/CRWV:61/TSM)", () => {
  // Before the fix, this read "Vector **9853s** stale ... Computed 0s ago, but the market is
  // CLOSED..." with no indication the two age claims describe DIFFERENT sources -- a member
  // cannot tell whether the brief is contradicting itself about its own freshness. The GEX-sourced
  // fallback note must be attributed explicitly in exactly this combination (Vector stale AND the
  // fallback fired), since that is the only case where a separate "Vector ... stale" warning sits
  // right next to it in the same joined sentence.
  const readMs = Date.parse("2026-09-20T14:00:00.000Z"); // Sun 10:00 ET -- CLOSED
  const line = dataHonestyCoaching(
    ctx({
      readMs,
      vector: { dataAgeMs: 9_853_000, freshness: "stale" } as SwingPlayBriefContext["vector"],
      ecosystem: {
        gex_positioning: {
          spot: 100,
          asof: new Date(readMs).toISOString(),
          gamma_posture: "long",
        },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ status: "OPEN" }),
  );
  assert.match(line!, /Vector \*\*9853s\*\* stale/);
  assert.match(line!, /market is CLOSED/i);
  assert.match(line!, /\(via the GEX matrix\)/, "the GEX-fallback note must be explicitly attributed when a separate Vector-stale warning sits beside it");
});

// BUG FOUND 2026-09-20 (Ask Largo standing mandate): dataHonestyCoaching's "Data caveat" bullet
// (Vector/GEX/HELIX/discovery-scan staleness) fired identically for a dead WATCH play as for a
// live one -- the same wall-of-stale-warnings-for-a-setup-nobody-can-act-on shape
// collectBriefUnavailableSources (play-brief-absence.ts, PR #5264) was just fixed for. These tests
// prove the fix: a dead WATCH play (expired entry window, or invalidated thesis) now suppresses
// the four staleness warnings; a live WATCH play and an OPEN play with leftover pre-entry fields
// both still warn (no regression).
test("dataHonestyCoaching: dead WATCH play (entry-validity window expired) suppresses Vector staleness warning", () => {
  const line = dataHonestyCoaching(
    ctx({ vector: { dataAgeMs: Number.POSITIVE_INFINITY } as SwingPlayBriefContext["vector"] }),
    play({ status: "WATCH", watchEntryExpired: true }),
  );
  assert.equal(line, null, "a dead WATCH play must not warn about live-data staleness it can't act on");
});

test("dataHonestyCoaching: dead WATCH play (thesis invalidated) suppresses GEX/HELIX/discovery-scan staleness warnings", () => {
  const line = dataHonestyCoaching(
    ctx({
      sessionDate: "2026-09-06",
      scanSessionDay: "2026-09-05",
      ecosystem: {
        flow_feed_fresh: false,
        gex_positioning: { spot: 100, matrix_age_sec: 180, freshness: "cached" },
      } as SwingPlayBriefContext["ecosystem"],
    }),
    play({ status: "WATCH", setupState: "INVALIDATED" }),
  );
  assert.equal(line, null, "an invalidated-thesis WATCH play must not warn about live-data staleness");
});

test("dataHonestyCoaching: a live (not dead) WATCH play still warns about Vector staleness (no regression)", () => {
  const line = dataHonestyCoaching(
    ctx({ vector: { dataAgeMs: Number.POSITIVE_INFINITY } as SwingPlayBriefContext["vector"] }),
    play({ status: "WATCH" }),
  );
  assert.match(line!, /Vector \*\*clock-skewed\*\* stale/i);
});

test("dataHonestyCoaching: an OPEN play with a leftover pre-entry setupState still warns (dead-play suppression is WATCH-only)", () => {
  const line = dataHonestyCoaching(
    ctx({ vector: { dataAgeMs: Number.POSITIVE_INFINITY } as SwingPlayBriefContext["vector"] }),
    play({ status: "OPEN", setupState: "INVALIDATED" }),
  );
  assert.match(
    line!,
    /Vector \*\*clock-skewed\*\* stale/i,
    "OPEN/HOLD/TRIM must not reinterpret leftover pre-entry setupState as dead",
  );
});

// BUG FIX (2026-09-21, Ask Largo standing mandate — completes the #5351/#5353/#5355/#5356 sweep):
// dataHonestyCoaching read Date.now() directly for BOTH the option-mark-staleness check and the
// Vector-age check, instead of ctx.readMs — the same request-wide anchor every sibling coaching
// bullet now uses. Proves the anchor is load-bearing for the Vector-age branch specifically: a
// vec with only an `asOf` (no dataAgeMs/freshness) reads FRESH under an anchor near it and STALE
// with no anchor at all (falling back to the real wall clock, decades later).
test("dataHonestyCoaching: uses ctx.readMs, not the real wall clock, to judge Vector freshness", () => {
  const vec = { asOf: "2026-09-05T20:00:00.000Z" } as SwingPlayBriefContext["vector"];
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = dataHonestyCoaching(ctx({ vector: vec, readMs: anchoredReadMs }), play({ status: "WATCH" }));
  assert.equal(fresh, null, "ctx.readMs-fresh Vector snapshot must not trigger a staleness warning");

  const noAnchor = dataHonestyCoaching(ctx({ vector: vec }), play({ status: "WATCH" }));
  assert.match(
    noAnchor!,
    /Vector \*\*.*\*\* stale/i,
    "with no anchor the real wall clock must read this snapshot as stale",
  );
});

test("execSlippageCoaching: flags wide mid vs fill gap", () => {
  const line = execSlippageCoaching(play({ pnlPct: 50, execPnlPct: 30, mark: 10, execMark: 9 }));
  assert.match(line!, /slippage/i);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-25, live repro MRNA): execPnlPct is priced off the
// identical bid/ask snapshot pnlSection's Greeks/Spread lines (play-brief.ts) already flag stale —
// this bullet must carry the same caveat rather than reading as a freshly-measured fill.
test("execSlippageCoaching: appends the stale-quote caveat when the mark/quote snapshot is aged", () => {
  const readMs = Date.parse("2026-09-05T21:00:00.000Z");
  const stale = execSlippageCoaching(
    play({
      status: "OPEN",
      pnlPct: 50,
      execPnlPct: 30,
      mark: 10,
      execMark: 9,
      markAsOf: "2026-09-05T20:00:00.000Z",
      markIsSync: false,
    }),
    readMs,
  );
  assert.match(stale!, /stale — same quote Mark flagged above/, `got: ${stale}`);

  const fresh = execSlippageCoaching(
    play({
      status: "OPEN",
      pnlPct: 50,
      execPnlPct: 30,
      mark: 10,
      execMark: 9,
      markAsOf: "2026-09-05T20:58:00.000Z",
      markIsSync: false,
    }),
    readMs,
  );
  assert.doesNotMatch(fresh!, /stale/, `a fresh quote must not carry a staleness caveat, got: ${fresh}`);
});

// BUG FIX (Ask Largo standing mandate, 2026-11-07, live repro APP SWING:APP:2397 OPEN/TRIM): the
// formula used to divide the mark/execMark dollar gap by ENTRY premium (via the already-entry-
// denominated pnlPct/execPnlPct), not by the current MARK — so it overstated real bid/ask friction
// by a factor of roughly mark/entry, worst on exactly the best runners. Live numbers: entry $17.34,
// mark $98.00, execMark (bid) $93.60 — real slippage (98.00-93.60)/98.00 = 4.49%, well under the
// 5-point firing threshold and therefore correctly SILENT; the old formula instead computed
// (98.00-93.60)/17.34 = 25.4 percentage points and fired a confident, wrong "-25% slippage".
test("execSlippageCoaching: a wide ENTRY-denominated gap on a big winner does not fire when the real mark-relative spread is tight (live APP repro)", () => {
  const line = execSlippageCoaching(play({ pnlPct: 465.2, execPnlPct: 439.8, mark: 98.0, execMark: 93.6 }));
  assert.equal(line, null, "a ~4.5% real spread must not read as a ~25% slippage warning");
});

test("execSlippageCoaching: slippage magnitude is computed against mark, not entry, and keeps the correct direction", () => {
  // entry $17.34, mark $98.00 (mid% = +465.2%), execMark $90.00 (exec% = +419.0%) — a genuinely
  // wide real spread this time: (98.00-90.00)/98.00 = 8.16% -> rounds to 8%, not the ~46pp the old
  // entry-denominated formula would have reported for the identical quotes.
  const line = execSlippageCoaching(play({ pnlPct: 465.2, execPnlPct: 419.0, mark: 98.0, execMark: 90.0 }));
  assert.match(line!, /\*\*-8%\*\* slippage/, `got: ${line}`);
  assert.doesNotMatch(line!, /-46%/);
});

test("execSlippageCoaching: honest absence — no mark/execMark means no fabricated slippage number", () => {
  const line = execSlippageCoaching(play({ pnlPct: 50, execPnlPct: 30 }));
  assert.equal(line, null, "without real mark/execMark quotes there is no basis to compute real slippage");
});

test("ivRankCoaching: fires when play carries ivRank", () => {
  const elevated = ivRankCoaching(play({ ivRank: 75 }));
  assert.match(elevated!, /IV rank 75/i);
  assert.match(elevated!, /vol elevated/i);

  const cheap = ivRankCoaching(play({ ivRank: 20 }));
  assert.match(cheap!, /IV rank 20/i);
  assert.match(cheap!, /vol cheap/i);

  assert.equal(ivRankCoaching(play({ ivRank: null })), null);
});

// ivLeverageDivergenceCoaching (Ask Largo enhancement, PR #4076 comment 6130751739): connects a
// steep option P&L to a much milder underlying move so a member doesn't have to infer the
// leverage/IV mechanics themselves. Live repro shape: SWING:ASTS:53, 2026-10-12 (underlying
// adverse excursion -2.6%, option P&L -23%, IV 75%, θ -0.13/day).
test("ivLeverageDivergenceCoaching: fires on a steep loss far beyond the underlying's own adverse move (live ASTS shape)", () => {
  const line = ivLeverageDivergenceCoaching(
    play({
      pnlPct: -23,
      underlyingExcursion: { mfePct: 0, maePct: -2.6 },
      greeks: { delta: 0.5, gamma: 0.02, theta: -0.13, vega: 0.1, iv: 0.75 },
    }),
    "open",
  );
  assert.match(line!, /Option down more than the stock's own move would suggest/i);
  assert.match(line!, /-23/);
  assert.match(line!, /-2\.6/);
  assert.match(line!, /IV \*\*75%\*\*/);
  assert.match(line!, /θ -0\.13\/day/);
  assert.match(line!, /not a thesis break/i);
});

test("ivLeverageDivergenceCoaching: symmetric on the gain side — a win far beyond the underlying's own favorable move", () => {
  const line = ivLeverageDivergenceCoaching(
    play({
      pnlPct: 60,
      underlyingExcursion: { mfePct: 5, maePct: 0 },
      greeks: { delta: 0.6, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.6 },
    }),
    "open",
  );
  assert.match(line!, /Option up more than the stock's own move would suggest/i);
  assert.match(line!, /not extra thesis confirmation/i);
});

// BUG FIX (2026-11-01, Ask Largo x Night Hawk Swings standing mandate): `play.underlyingExcursion`
// used to be read raw here, exposing it to the SAME cron-cached-spot staleness bug
// `freshUnderlyingExcursion`'s own doc comment (play-brief-absence.ts) documents for play-brief.ts's
// Management section. The optional 3rd `spot` param (collectCoachingBullets' own fresh, per-request
// Vector/GEX spot) lets this bullet reconcile with the rest of "Trade manager read" instead of
// citing a stale underlying move for the identical comparison.
test("ivLeverageDivergenceCoaching: reconciles the underlying move against THIS brief's own fresh spot, not the stale cron-cached excursion", () => {
  const line = ivLeverageDivergenceCoaching(
    play({
      pnlPct: -40,
      entryTriggerUnderlyingPx: 100,
      // Stale cron-cached read: maePct -2.6 (lo=97.4).
      underlyingExcursion: { mfePct: 0, maePct: -2.6 },
      greeks: { delta: 0.5, gamma: 0.02, theta: -0.13, vega: 0.1, iv: 0.75 },
    }),
    "open",
    // Fresh per-request spot (90) is BELOW the stale-derived low (97.4) — a genuine new adverse
    // extreme the cron cache never saw.
    90,
  );
  assert.match(line!, /-10\.0/, `got: ${line}`);
  assert.doesNotMatch(line!, /-2\.6/, `got: ${line}`);
});

test("ivLeverageDivergenceCoaching: falls back to the raw underlyingExcursion when no fresh spot is supplied (existing 2-arg call sites unaffected)", () => {
  const line = ivLeverageDivergenceCoaching(
    play({
      pnlPct: -40,
      entryTriggerUnderlyingPx: 100,
      underlyingExcursion: { mfePct: 0, maePct: -2.6 },
      greeks: { delta: 0.5, gamma: 0.02, theta: -0.13, vega: 0.1, iv: 0.75 },
    }),
    "open",
  );
  assert.match(line!, /-2\.6/, `got: ${line}`);
});

test("ivLeverageDivergenceCoaching: silent when the option moved roughly in proportion with the underlying (ratio floor)", () => {
  // -20% option vs -10% underlying is only a 2x ratio, under the 3x floor.
  assert.equal(
    ivLeverageDivergenceCoaching(
      play({
        pnlPct: -20,
        underlyingExcursion: { mfePct: 0, maePct: -10 },
        greeks: { delta: 0.5, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.5 },
      }),
      "open",
    ),
    null,
  );
});

test("ivLeverageDivergenceCoaching: silent on a routine small move even with a high ratio (materiality floor)", () => {
  // -10% option vs -1% underlying is a 10x ratio, but |pnlPct| never clears the 15-point floor.
  assert.equal(
    ivLeverageDivergenceCoaching(
      play({
        pnlPct: -10,
        underlyingExcursion: { mfePct: 0, maePct: -1 },
        greeks: { delta: 0.5, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.5 },
      }),
      "open",
    ),
    null,
  );
});

test("ivLeverageDivergenceCoaching: a near-flat underlying still fires once the materiality floor clears (denominator floored at 1pt)", () => {
  const line = ivLeverageDivergenceCoaching(
    play({
      pnlPct: -20,
      underlyingExcursion: { mfePct: 0, maePct: -0.1 },
      greeks: { delta: 0.5, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.5 },
    }),
    "open",
  );
  assert.match(line!, /Option down more than the stock's own move would suggest/i);
});

test("ivLeverageDivergenceCoaching: honest-null on any missing input, never a fabricated comparison", () => {
  const base = {
    pnlPct: -30,
    underlyingExcursion: { mfePct: 0, maePct: -5 },
    greeks: { delta: 0.5, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.5 },
  };
  assert.equal(ivLeverageDivergenceCoaching(play({ ...base, pnlPct: null }), "open"), null);
  assert.equal(ivLeverageDivergenceCoaching(play({ ...base, pnlPct: 0 }), "open"), null);
  assert.equal(ivLeverageDivergenceCoaching(play({ ...base, underlyingExcursion: null }), "open"), null);
  assert.equal(ivLeverageDivergenceCoaching(play({ ...base, greeks: null }), "open"), null);
  assert.equal(
    ivLeverageDivergenceCoaching(play({ ...base, greeks: { ...base.greeks, iv: null } }), "open"),
    null,
  );
});

test("ivLeverageDivergenceCoaching: OPEN-only — never fires for WATCH or CLOSED", () => {
  const args = {
    pnlPct: -30,
    underlyingExcursion: { mfePct: 0, maePct: -5 },
    greeks: { delta: 0.5, gamma: 0.02, theta: -0.1, vega: 0.1, iv: 0.5 },
  };
  assert.equal(ivLeverageDivergenceCoaching(play(args), "watch"), null);
  assert.equal(ivLeverageDivergenceCoaching(play(args), "closed"), null);
});

// tickerHistoryCoaching (2026-09-22, Ask Largo standing mandate): a losing ticker-specific track
// record was already computed (play-brief-ticker-history.ts) and shown as a bare evidence fact +
// standalone section, but never reached "Trade manager read" — the one place a member actually
// decides whether to act on a live "Consider adding"/BUY recommendation. Live repro: AAPL 0W/2L.
test("tickerHistoryCoaching: fires when the desk has a losing record on this exact ticker", () => {
  const line = tickerHistoryCoaching(
    ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 2, wins: 0, losses: 2 } }),
  );
  assert.match(line!, /Ticker history/i);
  assert.match(line!, /AAPL is 0W \/ 2L across 2 prior closed trades/);
});

test("tickerHistoryCoaching: a single prior loss is worded as one trade, not a plural", () => {
  const line = tickerHistoryCoaching(
    ctx({ tickerTrackRecord: { ticker: "NRG", priorClosedTrades: 1, wins: 0, losses: 1 } }),
  );
  assert.match(line!, /across 1 prior closed trade\b/);
  assert.doesNotMatch(line!, /trades\b/);
});

test("tickerHistoryCoaching: a winning or even record needs no special callout (the bare section already cites it)", () => {
  assert.equal(
    tickerHistoryCoaching(
      ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 2, wins: 2, losses: 0 } }),
    ),
    null,
  );
  assert.equal(
    tickerHistoryCoaching(
      ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 2, wins: 1, losses: 1 } }),
    ),
    null,
  );
});

test("tickerHistoryCoaching: no prior trades / no record at all → null, never fabricated", () => {
  assert.equal(
    tickerHistoryCoaching(
      ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 0, wins: 0, losses: 0 } }),
    ),
    null,
  );
  assert.equal(tickerHistoryCoaching(ctx({ tickerTrackRecord: null })), null);
});

// DIRECTION MISMATCH (2026-10-14, Ask Largo standing mandate, PR #4076 comment 6151970308): live
// repro was SWING:INTC:56 (today's play LONG) citing a 0W/4L record where 2 of the 4 losses were
// SHORT and the only archetype match was also the opposite direction — zero of the 4 shared both
// direction and archetype with the reviewed play, yet the prose read as a verdict on "this exact
// setup." These tests pin the wording BEFORE softening it so the fix is provably RED→GREEN.
test("tickerHistoryCoaching: cited losses all opposite direction from today's play → softened wording, not an edge verdict", () => {
  const line = tickerHistoryCoaching(
    ctx({
      play: play({ direction: "LONG" }),
      tickerTrackRecord: {
        ticker: "INTC",
        priorClosedTrades: 4,
        wins: 0,
        losses: 4,
        directions: ["short", "short", "short", "short"],
      },
    }),
  );
  assert.match(line!, /INTC is 0W \/ 4L across 4 prior closed trades/);
  assert.match(line!, /\(all short\)/);
  assert.match(line!, /not all directly comparable to today's LONG setup/);
  assert.doesNotMatch(line!, /hasn't found an edge on this exact name/);
});

test("tickerHistoryCoaching: cited losses are a mix of long and short → 'mixed long\\/short', not an edge verdict", () => {
  const line = tickerHistoryCoaching(
    ctx({
      play: play({ direction: "LONG" }),
      tickerTrackRecord: {
        ticker: "INTC",
        priorClosedTrades: 4,
        wins: 0,
        losses: 4,
        directions: ["long", "short", "long", "short"],
      },
    }),
  );
  assert.match(line!, /\(mixed long\/short\)/);
  assert.match(line!, /not all directly comparable to today's LONG setup/);
});

test("tickerHistoryCoaching: cited losses all SAME direction as today's play → original 'no edge' wording stands", () => {
  const line = tickerHistoryCoaching(
    ctx({
      play: play({ direction: "LONG" }),
      tickerTrackRecord: {
        ticker: "AAPL",
        priorClosedTrades: 2,
        wins: 0,
        losses: 2,
        directions: ["long", "long"],
      },
    }),
  );
  assert.match(line!, /hasn't found an edge on this exact name yet/);
  assert.doesNotMatch(line!, /not all directly comparable/);
});

test("tickerHistoryCoaching: directions omitted (older call site/fixture) → falls back to original wording, never crashes", () => {
  const line = tickerHistoryCoaching(
    ctx({ tickerTrackRecord: { ticker: "AAPL", priorClosedTrades: 2, wins: 0, losses: 2 } }),
  );
  assert.match(line!, /hasn't found an edge on this exact name yet/);
});

test("technicalsCoaching: bias reads bullish from tape on SHORT play (Largo C5 — chart evidence, not position direction)", () => {
  const vec = {
    spot: 95,
    technicals: {
      vwap: 94.7,
      emaStack: "up",
      rsi: 67,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "CHOCH", direction: "up", level: 94 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line = technicalsCoaching(vec, play({ direction: "SHORT", ticker: "INTC" }));
  assert.match(line!, /chart reads bullish/i);
  assert.match(line!, /conflicts with swing direction/i);
  assert.doesNotMatch(line!, /supports short swing/i);
});

test("technicalsCoaching: bias reads bearish from tape on LONG play (Largo C5)", () => {
  const vec = {
    spot: 15,
    technicals: {
      vwap: 15.29,
      emaStack: "down",
      rsi: 40,
      macd: "bear",
      goldenPocket: null,
      structure: { type: "BOS", direction: "down", level: 15.5 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line = technicalsCoaching(vec, play({ direction: "LONG", ticker: "NN" }));
  assert.match(line!, /chart reads bearish/i);
  assert.match(line!, /conflicts with swing direction/i);
  assert.doesNotMatch(line!, /supports long swing/i);
});

test("technicalsCoaching: dissenting MACD must be visible even when it loses the bull/bear vote (2026-09-06 live NRG repro)", () => {
  // technicalsBias() counts emaStack/macd/vwap/structure as 4 independent votes; here 3 bull vs
  // 1 bear (macd) yields "bullish" — the narrative must still show the bear MACD vote, not just
  // the winning votes, or a reader sees "chart reads bullish" with no visibility into the dissent.
  const vec = {
    spot: 118.95,
    technicals: {
      vwap: 117.08,
      emaStack: "up",
      rsi: 58,
      macd: "bear",
      goldenPocket: null,
      structure: { type: "BOS", direction: "up", level: 118.22 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line = technicalsCoaching(vec, play({ direction: "LONG", ticker: "NRG" }));
  assert.match(line!, /chart reads bullish/i);
  assert.match(line!, /macd\s*\*\*bearish\*\*/i);
});

test("technicalsCoaching: aligned LONG + bullish tape notes alignment without echoing direction as bias", () => {
  const vec = {
    spot: 100,
    technicals: {
      vwap: 98,
      emaStack: "up",
      rsi: 55,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "BOS", direction: "up", level: 99 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line = technicalsCoaching(vec, play({ direction: "LONG" }));
  assert.match(line!, /chart reads bullish/i);
  assert.match(line!, /aligns with swing direction/i);
});

test("technicalsCoaching: VWAP-vs-spot wording is not inverted (2026-09-09 live POET repro)", () => {
  // Root cause: `const above = vec.spot >= t.vwap` computes whether SPOT is at/above VWAP, but the
  // label it fed — `VWAP (${above ? "above" : "below"} spot)` — describes where VWAP sits relative
  // to spot, which is the OPPOSITE fact. "spot at/above vwap" means VWAP is BELOW spot, not above.
  // Live repro (POET, 2026-09-09 00:26 ET): spot 8.38 < vwap 8.44, so VWAP is genuinely ABOVE spot —
  // the shipped narrative printed "VWAP 8.44 (below spot)", stating the reverse of the real
  // relationship, directly contradicting the correct "Chart technicals" section's own "price below
  // session VWAP" line two blocks away in the same brief.
  const spotBelowVwap = {
    spot: 8.38,
    technicals: {
      vwap: 8.44,
      emaStack: "down",
      rsi: 52,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "CHOCH", direction: "down", level: 8.35 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line1 = technicalsCoaching(spotBelowVwap, play({ direction: "LONG", ticker: "POET" }));
  // spot (8.38) is below vwap (8.44) => VWAP sits ABOVE spot.
  assert.match(line1!, /VWAP \*\*8\.44\*\* \(above spot\)/i);

  const spotAboveVwap = {
    spot: 95,
    technicals: {
      vwap: 90,
      emaStack: "up",
      rsi: 60,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "BOS", direction: "up", level: 92 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const line2 = technicalsCoaching(spotAboveVwap, play({ direction: "LONG", ticker: "NVDA" }));
  // spot (95) is above vwap (90) => VWAP sits BELOW spot.
  assert.match(line2!, /VWAP \*\*90\.00\*\* \(below spot\)/i);
});

test("technicalsCoaching: stale Vector snapshot returns null (Largo C2)", () => {
  const vec = {
    spot: 95,
    dataAgeMs: 200_000,
    technicals: {
      vwap: 94.7,
      emaStack: "up",
      rsi: 67,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "CHOCH", direction: "up", level: 94 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  assert.equal(technicalsCoaching(vec, play({ direction: "LONG", ticker: "INTC" })), null);
});

test("technicalsCoaching: an explicit readMs anchor (not the real wall clock) decides staleness", () => {
  const vec = {
    asOf: "2026-09-05T20:00:00.000Z",
    spot: 95,
    technicals: {
      vwap: 94.7,
      emaStack: "up",
      rsi: 67,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "CHOCH", direction: "up", level: 94 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  const anchoredReadMs = Date.parse("2026-09-05T20:01:00.000Z");
  const fresh = technicalsCoaching(vec, play({ direction: "LONG", ticker: "INTC" }), null, anchoredReadMs);
  assert.ok(fresh, "must render when the supplied anchor puts the snapshot well inside the staleness window");
  const noAnchor = technicalsCoaching(vec, play({ direction: "LONG", ticker: "INTC" }), null);
  assert.equal(noAnchor, null, "with no anchor the real wall clock must read this snapshot as stale");
});

test("technicalsCoaching: prior-session Vector returns null even when age is fresh (Largo C2)", () => {
  const vec = {
    spot: 95,
    observed_session_date: "2026-09-05",
    dataAgeMs: 30_000,
    freshness: "recent",
    technicals: {
      vwap: 94.7,
      emaStack: "up",
      rsi: 67,
      macd: "bull",
      goldenPocket: null,
      structure: { type: "CHOCH", direction: "up", level: 94 },
    },
  } as import("@/lib/bie/vector-full-state").VectorFullState;
  assert.equal(
    technicalsCoaching(vec, play({ direction: "LONG", ticker: "INTC" }), "2026-09-06"),
    null,
  );
});

// Live repro 2026-09-12: SKHY's own Entry section already read "Serving section: RESEARCH" /
// "Setup: INVALIDATED" (thesis broke pre-entry, gates blocking entry), yet this exact function
// still rendered "Lane leader — #1 of 8 on WATCH ... Desk attention follows the top row" three
// sections later in the same folded "Trade manager read" narrative — directly contradicting the
// brief's own disclosure two sections above it.
test("laneRankCoaching: suppresses the rank-1 leader line when the play's own thesis is invalidated", () => {
  const lanes = [
    laneRow({ ticker: "SKHY", score: 59, status: "WATCH", setupState: "INVALIDATED" }),
    laneRow({ ticker: "COIN", score: 55.4, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(
    play({ ticker: "SKHY", score: 59, status: "WATCH", setupState: "INVALIDATED" }),
    lanes,
  );
  assert.equal(line, null, "a broken thesis must never get 'leader'/'top-tier' praise text");
});

// Live repro 2026-09-12 (found in the same cycle #4849 was opened): CRWD sat #1 of 90 on OPEN by
// raw score (87) while its own manage engine was EXIT_RUNNER (round-tripped +130% peak -> -10%,
// all trims banked, runner only) — the same brief's first bullet said "Desk says TRIM ... consider
// protecting what's left," yet this function still said "Lane leader ... Desk attention follows
// the top row" three lines later. #4842's selfInvalidated guard (setupState-based) didn't cover a
// rank-1 play whose own manageAction says reduce — selfReducing (added for the below-median branch
// earlier this same PR) closes that gap here too.
test("laneRankCoaching: suppresses the rank-1 leader line when the play's own manage engine calls for reducing", () => {
  const lanes = [
    laneRow({ ticker: "CRWD", score: 87, status: "COMMIT", manageAction: "EXIT_RUNNER" }),
    laneRow({ ticker: "AAPL", score: 60, status: "COMMIT" }),
  ];
  const line = laneRankCoaching(
    play({ ticker: "CRWD", score: 87, status: "HOLD", manageAction: "EXIT_RUNNER" }),
    lanes,
  );
  assert.equal(line, null, "an exiting rank-1 position must never get 'leader'/'top-tier' praise text");
});

test("laneRankCoaching: still names the real leader for a healthy rank-1 WATCH setup", () => {
  const lanes = [
    laneRow({ ticker: "COIN", score: 59, status: "WATCH", setupState: "TRIGGERED" }),
    laneRow({ ticker: "GOOGL", score: 51, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(
    play({ ticker: "COIN", score: 59, status: "WATCH", setupState: "TRIGGERED" }),
    lanes,
  );
  assert.match(line!, /Lane leader/);
  assert.match(line!, /#1 of 2/);
});

// BUG FIX (Ask Largo standing mandate, 2026-10-25, live repro SOXX): laneRankCoaching's "Lane
// leader" bullet used to print `snap.playScore` verbatim — laneRows' own raw one-decimal
// precision — which disagreed with the SAME play's score as shown rounded by "Why this setup"'s
// lede a few sections earlier in the brief. Proves the rank-1 leader line now rounds to match.
test("laneRankCoaching: rounds the rank-1 leader's score to match whyThisSetupSection's display", () => {
  const lanes = [
    laneRow({ ticker: "SOXX", score: 73.7, status: "WATCH", setupState: "TRIGGERED" }),
    laneRow({ ticker: "GOOGL", score: 51, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(
    play({ ticker: "SOXX", score: 74, status: "WATCH", setupState: "TRIGGERED" }),
    lanes,
  );
  assert.match(line!, /score \*\*74\*\*/, "must round the raw 73.7 to 74 to match the rounded score shown elsewhere in the brief");
  assert.doesNotMatch(line!, /\*\*73\.7\*\*/, "must never show the raw, unrounded score in the member-facing line");
});

// Same fix, the "below lane median" branch (a distinct call site in the same function).
test("laneRankCoaching: rounds the below-median score to match whyThisSetupSection's display too", () => {
  const lanes = [
    laneRow({ ticker: "XOM", score: 90, status: "WATCH", setupState: "TRIGGERED" }),
    laneRow({ ticker: "NN", score: 25.5, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(play({ ticker: "NN", score: 26, status: "WATCH" }), lanes);
  assert.match(line!, /score \*\*26\*\*/, "must round the raw 25.5 to 26 to match the rounded score shown elsewhere in the brief");
  assert.doesNotMatch(line!, /\*\*25\.5\*\*/, "must never show the raw, unrounded score in the member-facing line");
});

// Live repro 2026-09-12: CG sat #90/90 by raw entry-time score (3) — a real +169.2%/+134.6% exec
// winner already on TRIM (manageAction TAKE_PARTIAL) — and this exact function still said "confirm
// before adding size" three lines after the brief's own "Desk says TRIM ... Bank partial into
// strength" — backwards advice about a position the desk is telling the member to bank profit on,
// not size into.
test("laneRankCoaching: below-median wording drops 'adding size' when the play's own plan is to reduce", () => {
  const lanes = [
    laneRow({ ticker: "AAPL", score: 84.4, status: "COMMIT" }),
    laneRow({ ticker: "NN", score: 23, status: "COMMIT" }),
    laneRow({ ticker: "CG", score: 3, status: "COMMIT" }),
  ];
  const line = laneRankCoaching(
    play({ ticker: "CG", score: 3, status: "HOLD", manageAction: "TAKE_PARTIAL" }),
    lanes,
  );
  assert.ok(line);
  assert.doesNotMatch(line, /confirm before adding size/, "backwards advice on a position already being trimmed");
  assert.match(line, /reducing, not adding/);
});

test("laneRankCoaching: below-median wording keeps 'confirm before adding size' for a play that's just HOLDing", () => {
  const lanes = [
    laneRow({ ticker: "AAPL", score: 84.4, status: "COMMIT" }),
    laneRow({ ticker: "CG", score: 23, status: "COMMIT" }),
    laneRow({ ticker: "NN", score: 3, status: "COMMIT" }),
  ];
  const line = laneRankCoaching(play({ ticker: "NN", score: 3, status: "HOLD", manageAction: "HOLD" }), lanes);
  assert.ok(line);
  assert.match(line, /confirm before adding size/, "a plain HOLD is still a legitimate add-size caution");
});

// Live repro 2026-10-08 (Ask Largo standing mandate, raised on #4076 comment 6067024911): GOOGL's
// own brief (score 36, WATCH) named "Leader: VST @ 76 — confirm before adding size" while VST sat
// on the SAME WATCH board unable to ever commit (commitGateBlockedBy: ["legacy:exempt"], the #5577
// Legacy graduation-bridge wiring gap, not a real gate rejection) — reads as "go confirm this, it's
// close to triggering" about a ticker that structurally cannot fire a commit right now for a
// plumbing reason unrelated to its own setup quality.
test("laneRankCoaching: below-median leader line caveats a named leader whose ONLY block is the #5577 legacy:exempt wiring gap", () => {
  const lanes = [
    laneRow({ ticker: "VST", score: 76, status: "WATCH", setupState: "TRIGGERED", commitGateBlockedBy: ["legacy:exempt"] }),
    laneRow({ ticker: "GOOGL", score: 36, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(play({ ticker: "GOOGL", score: 36, status: "WATCH" }), lanes);
  assert.ok(line);
  assert.match(line, /Leader: \*\*VST\*\* @ \*\*76\*\*/);
  assert.match(line, /structurally blocked from committing.*a platform wiring gap/);
  assert.doesNotMatch(line, /confirm before adding size/, "the caveat replaces the misleading 'go confirm it' framing");
});

test("laneRankCoaching: below-median leader line keeps 'confirm before adding size' when the named leader is ALSO blocked by a real gate", () => {
  // A peer blocked by legacy:exempt ALONGSIDE a real gate is not "only" a plumbing block — the real
  // gate rejection would have stopped it anyway, so the caveat must not fire (narrow gating: exactly
  // one block reason, that exact one).
  const lanes = [
    laneRow({
      ticker: "VST",
      score: 76,
      status: "WATCH",
      setupState: "TRIGGERED",
      commitGateBlockedBy: ["legacy:exempt", "gate:G-S4:regime_degraded"],
    }),
    laneRow({ ticker: "GOOGL", score: 36, status: "WATCH", setupState: "TRIGGERED" }),
  ];
  const line = laneRankCoaching(play({ ticker: "GOOGL", score: 36, status: "WATCH" }), lanes);
  assert.ok(line);
  assert.match(line, /confirm before adding size/);
  assert.doesNotMatch(line, /structurally blocked/);
});

// BUG FIX (Ask Largo standing mandate, 2026-11-08, live repro SWING:MRVL:70, OPEN/SHORT): a
// position that is comfortably good (well above the lane median) but NOT top-3 by rank falls
// through every branch of laneRankCoaching and returns null — none of rank===1, deltaFromMedian
// < -15, or (rank<=3 && deltaFromMedian>=10) matches rank 5 with a POSITIVE delta. That null is
// the root cause `collapseRedundantIntelSections` (play-brief-intel-collapse.ts) failed to
// respect: it used to drop the real "Lane rank" section (rank/score/median/leader) for every play
// whenever ANY narrative bullet existed, regardless of whether THIS function actually said
// anything about lane rank for this specific play — so the brief's "folded into Trade manager
// read" disclosure was false for exactly this band. This test proves the root cause in isolation
// (laneRankCoaching genuinely returns null here, by design — its thresholds are untouched by the
// fix); the collapse-side regression tests in play-brief-intel-collapse.test.ts prove the actual
// fix (the collapse decision now matches this predicate instead of a static title list).
test("laneRankCoaching: stays silent for a comfortably-good-but-not-top-3 position (rank 5, +15.1 vs median) — root cause of the false 'folded into Trade manager read' claim", () => {
  const lanes = [
    laneRow({ ticker: "A", score: 95, status: "WATCH" }),
    laneRow({ ticker: "B", score: 90, status: "WATCH" }),
    laneRow({ ticker: "C", score: 85, status: "WATCH" }),
    laneRow({ ticker: "D", score: 80, status: "WATCH" }),
    laneRow({ ticker: "MRVL", score: 75, status: "WATCH" }),
    laneRow({ ticker: "E", score: 44.8, status: "WATCH" }),
    laneRow({ ticker: "F", score: 40, status: "WATCH" }),
    laneRow({ ticker: "G", score: 30, status: "WATCH" }),
    laneRow({ ticker: "H", score: 20, status: "WATCH" }),
    laneRow({ ticker: "I", score: 10, status: "WATCH" }),
  ];
  const subject = play({ ticker: "MRVL", score: 75, status: "WATCH" });
  // Pin down the exact (rank, deltaFromMedian) this fixture produces, so a future change to the
  // lane-rank math can't silently drift this test away from the band it's meant to cover.
  const snap = computeLaneRank(subject, lanes);
  assert.equal(snap?.rank, 5, "fixture must place the subject at rank 5 (not top-3)");
  assert.equal(snap?.deltaFromMedian, 15.1, "fixture must be well above median (>= 10)");
  const line = laneRankCoaching(subject, lanes);
  assert.equal(
    line,
    null,
    "a comfortably-good, rank-5 position must stay silent here — this IS the deliberate editorial choice, not a bug to fix in this function",
  );
});