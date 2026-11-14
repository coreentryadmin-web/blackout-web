/**
 * COMMAND DECK adapters — map each board's own data → the horizon-agnostic TerminalPlay (types.ts).
 *
 * The terminal renders TerminalPlay and nothing else; these pure functions are the only place that knows a
 * board's native shape. 0DTE is the richest (real flow-quality components + gates); Swings/LEAPS carry the
 * lane reason until the horizon API serves component breakdowns; Legacy maps the evening edition's factors.
 * PURE — unit-tested with fixtures.
 */

import { factorsFromFlowQuality } from "@/lib/explain/trade-explanation";
import type { SwingSetupState, SwingEntryState } from "@/lib/swing/taxonomy";
import type { SwingServingSection } from "@/lib/swing/serving";
import { executableFill, type TerminalExitLadder } from "@/lib/zerodte/terminal-ladder";
import { occFromChainContract } from "@/lib/swing/occ-from-row";
import { condorGeometryFrom, type CondorGeometry } from "@/lib/zerodte/condor-render";
import { thesisManagementOverlay, formatComputedEt } from "@/lib/zerodte/thesis-health";
import { buildTerminalExitLadder } from "@/lib/zerodte/terminal-ladder";
import { SWING_SCALE_OUT_POLICY } from "@/lib/swing/exit-policy";
import { swingEntryVerdict } from "@/lib/swing/entry-verdict";
import {
  evaluateSwingEntryEnterability,
  type SwingEntryAction,
} from "@/lib/swing/entry-enterability";
import type { SwingSubLane } from "@/lib/swing/taxonomy";
import { computeSwingThesisHealth, thesisHealthUncalibrated } from "@/lib/swing/thesis-health";
import { deriveSetupState } from "@/lib/swing/setup-state";
import { deriveEntryState } from "@/lib/swing/entry-model";
import type { SwingManageAction, SwingManageRung } from "@/lib/swing/manage";
import type { SwingClosedDeckSource } from "@/lib/swing/closed-plays";
import type { WhyNow, WhyNowReason } from "@/lib/zerodte/why-now";
import type { NighthawkTierFactor } from "@/features/nighthawk/lib/nighthawk-tiers";
import { resolveLegacyPlayOcc, publishedAtRef } from "@/features/nighthawk/lib/legacy-play-contract";
import type {
  DeckCondor,
  DeckDirection,
  DeckFactor,
  DeckGreeks,
  DeckLiquidity,
  DeckStatus,
  ExitModel,
  Recommendation,
  TerminalPlay,
  ThesisLevel,
} from "./types";
import { readCortexView } from "@/lib/zerodte/pane";
import { parseBudgetVerdictStamp } from "@/lib/swing/swing-portfolio-budget";
import { parseLaneRankAtCommit } from "@/lib/swing/lane-rank-at-commit";
import { watchReferencePremium, watchTrackPct, watchUnderlyingTrackPct } from "@/lib/zerodte/watch-track";
import { thesisFirstFromEntryContext } from "@/lib/zerodte/thesis/thesis-first-rehydrate";
import type { ThesisPipelineResult } from "@/lib/zerodte/thesis/types";
import { projectRunnerProfileForCandidate } from "@/lib/zerodte/runner-profile";
import type { ZeroDteVectorPulse } from "@/lib/zerodte/vector-crosslink";
import { vectorSideToDirection } from "@/lib/zerodte/vector-commit-boost";
import { BANGER_LEDGER_REGIME_LABEL } from "@/lib/swing/banger-lane-merge";

const asDir = (d: unknown): DeckDirection =>
  String(d ?? "").toLowerCase().startsWith("s") || String(d ?? "") === "SHORT" ? "SHORT" : "LONG";
const asStatus = (s: unknown): DeckStatus => {
  const u = String(s ?? "WATCH").toUpperCase();
  return (["OPEN", "HOLD", "TRIM", "CLOSED", "WATCH", "SKIP"].includes(u) ? u : "WATCH") as DeckStatus;
};
const fin = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) ? n : null);

// BUG FIX (round 536, Night Hawk Legacy display-layer sweep): the peak/trough premium-excursion
// percent (and the condor seller-P&L percent that shares its formula) used a plain
// `Math.round(n * factor) / factor`, which ties toward +Infinity (ECMA-262 `Math.round`): a
// positive tie rounds correctly away from zero (`Math.round(0.5) === 1`) but the mirror-image
// NEGATIVE tie of identical magnitude rounds toward zero instead (`Math.round(-0.5) === -0`),
// understating the loss by one display unit. Verified bit-exact and realistic for real option
// premiums (cheap 0DTE/early-swing contracts routinely trade at sub-$0.25 prices, where this ratio
// lands on an exact tie far more often than it would at a normal multi-dollar entry): entry $0.08 /
// trough $0.01 → raw -87.5% exactly, old code printed "-87%" (understated), correct is "-88%"; at
// 1dp precision, entry $0.16 / mark $0.01 → raw -93.75% exactly, old "-93.7%", correct "-93.8%".
// This is a pure DISPLAY transform of the raw latched premiums (see the comment at its call sites)
// — never fed into any gating/commit/management decision — so it is fixed at the one shared root
// rather than at each of its 6 call sites individually. `decimals` defaults to 0 for the 0DTE
// whole-percent display; swing/condor call sites that display at 1dp pass `1`.
const roundSignSafePct = (n: number, decimals = 0): number => {
  const factor = 10 ** decimals;
  return (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
};

function cortexPreviewMetrics(cortex: unknown): {
  cortexScore: number | null;
  cortexVetoCount: number | null;
  cortexSupportCount: number | null;
  cortexAbsentCount: number | null;
} {
  if (!cortex || typeof cortex !== "object") {
    return { cortexScore: null, cortexVetoCount: null, cortexSupportCount: null, cortexAbsentCount: null };
  }
  const c = cortex as Record<string, unknown>;
  if (c.abstained === true) {
    return { cortexScore: null, cortexVetoCount: null, cortexSupportCount: null, cortexAbsentCount: null };
  }
  const verdict =
    c.verdict && typeof c.verdict === "object" ? (c.verdict as Record<string, unknown>) : c;
  return {
    cortexScore: fin(verdict.score),
    cortexVetoCount: Array.isArray(verdict.vetoes) ? verdict.vetoes.length : null,
    cortexSupportCount: Array.isArray(verdict.supports) ? verdict.supports.length : null,
    cortexAbsentCount: Array.isArray(verdict.absent) ? verdict.absent.length : null,
  };
}

function vectorPulseForPreview(
  pulse: ZeroDteDeckSource["vector_pulse"],
  setupDirection: "long" | "short"
): ZeroDteVectorPulse | null {
  if (!pulse) return null;
  const direction = pulse.direction ?? vectorSideToDirection(pulse.side) ?? setupDirection;
  return {
    premium_pct: pulse.premium_pct,
    peak_premium_pct: pulse.peak_premium_pct,
    action_status: pulse.action_status,
    is_winner: pulse.is_winner,
    is_runner: pulse.is_runner,
    side: pulse.side ?? (setupDirection === "long" ? "call" : "put"),
    direction,
    strike: null,
    occ: null,
    rank: null,
    role: null,
  };
}

/** R:R from the plan's target/stop premiums (reward ÷ risk, relative to a hypothetical entry at the mid). */
function rrFromPlan(plan: { stop_premium?: number | null; target_premium?: number | null } | null | undefined): number | null {
  const stop = fin(plan?.stop_premium);
  const target = fin(plan?.target_premium);
  if (stop == null || target == null || stop <= 0 || target <= stop) return null;
  // R:R = (target − stop) / stop, approximating entry ≈ stop (risk = entry − 0 for a long)
  return Math.round(((target - stop) / stop) * 10) / 10;
}

/** Map a parsed condor geometry (snake, from the payload) + a live underlying into the terminal's
 *  camelCase DeckCondor. `spot` prefers the LIVE underlying and flags it (spotIsLive); a null geometry
 *  (a condor with no pinned plan) yields null so the render degrades to "geometry unavailable". */
function deckCondorFrom(geom: CondorGeometry | null, liveSpot: number | null): DeckCondor | null {
  if (!geom) return null;
  const spotIsLive = liveSpot != null;
  return {
    spot: spotIsLive ? liveSpot : geom.spot,
    spotIsLive,
    shortPut: geom.short_put,
    longPut: geom.long_put,
    shortCall: geom.short_call,
    longCall: geom.long_call,
    wingPts: geom.wing_pts,
    netCredit: geom.net_credit,
    maxLoss: geom.max_loss,
    breachLower: geom.breach_lower,
    breachUpper: geom.breach_upper,
    winRate: geom.est_win_rate,
    breachRatePct: geom.est_intraday_breach_pct,
  };
}

/**
 * Management read from the exit model + live P&L. ADVISORY (we recommend, you execute). For RATCHET the
 * `progress` is the 0–1 position on the stop→target track; for SCALE_OUT the tranches derive from status.
 */
export function managementFor(
  exitModel: ExitModel,
  status: DeckStatus,
  pnlPct: number | null,
): { recommendation: Recommendation; recNote: string; progress: number | null } {
  if (status === "WATCH" || status === "SKIP") {
    return {
      recommendation: "HOLD",
      recNote:
        status === "SKIP"
          ? "Gate blocked — not a candidate. No position to manage."
          : "Candidate only — not committed. Track the setup; no position management until entry.",
      progress: null,
    };
  }
  const p = pnlPct ?? 0;
  // RATCHET track position: map −50%→0, +100%→1 (the stop and target of the fast 0DTE ratchet).
  // Computed unconditionally (including for CLOSED) because callers pass the blended as-managed
  // P&L for closed rows specifically so a historical RATCHET-track marker lands at the real
  // outcome, not the raw mechanical stop (ZeroDteCommandPanel.tsx's closedRealizedPct feed —
  // see its own test "verdict band + ratchet marker use the trim-scale as-managed blend").
  const progress = exitModel === "RATCHET" ? Math.max(0, Math.min(1, (p + 50) / 150)) : null;

  // CLOSED has no live position left to manage — without this branch, CLOSED fell into the
  // general P&L logic below (`Recommendation` has no "closed" value, so there was never a
  // deliberate choice to route it elsewhere). That meant a profitable CLOSED row silently kept
  // "HOLD"/"Managing to the plan — hold while the thesis is intact" forever, a deep-loss CLOSED
  // row (pnlPct <= -45) showed "SELL"/"Near the stop — the ratchet says cut and preserve
  // capital", and a RATCHET CLOSED row with pnlPct >= 90 showed "TRIM"/"Bank a tranche..." — all
  // live-position instructions for a position that no longer exists. Reachable in the Command
  // Deck's own Manage tab (PlayTerminal.tsx's `ManagePanel`, which renders for every status) and
  // in both board-row badges that call this directly on a CLOSED row (0DTE adapters.ts ~line 515,
  // Swing adapters.ts ~line 968), not just the Ask Largo swing brief this gap was found from.
  // `progress` is still returned (not nulled) — it only feeds the historical track-marker
  // position, which is correct and intentional for a closed row; the bug was the live-sounding
  // recommendation/recNote text, not the marker.
  if (status === "CLOSED") {
    return { recommendation: "HOLD", recNote: "Position closed — nothing left to manage.", progress };
  }

  let recommendation: Recommendation = "HOLD";
  if (status === "TRIM") recommendation = "TRIM";
  else if (exitModel === "RATCHET" && p >= 90) recommendation = "TRIM"; // doubled → take partial, trail
  else if (p <= -45) recommendation = "SELL";

  const recNote =
    recommendation === "SELL"
      ? "Near the stop — the ratchet says cut and preserve capital."
      : recommendation === "TRIM"
        ? exitModel === "SCALE_OUT"
          ? "Bank a tranche and trail the runner — the positive-skew exit that converts a winner to EV."
          : "Take partial into strength and trail the rest (ratchet)."
        : p > 0
          ? "In profit — let it work while the thesis holds; exit engine is trailing the stop."
          : "Managing to the plan — hold while the thesis is intact.";

  return { recommendation, recNote, progress };
}

function recommendationFromManageAction(action: SwingManageAction | null | undefined): Recommendation | null {
  if (!action) return null;
  switch (action) {
    case "EXIT":
    case "STOP_OUT":
      return "SELL";
    case "TAKE_PARTIAL":
    case "EXIT_RUNNER":
      return "TRIM";
    case "ADD":
      return "BUY";
    default:
      return "HOLD";
  }
}

/** Shared swing verdict: thesis overlay first, then manage-engine action wins (matches board adapter). */
function swingManagementVerdict(
  play: Pick<TerminalPlay, "exitModel" | "status" | "pnlPct" | "recNote" | "thesisHealth" | "manageAction">,
  reasonFallback?: string | null,
): { recommendation: Recommendation; recNote: string; progress: number | null } {
  const mgmtBase = managementFor(play.exitModel, play.status, play.pnlPct ?? null);
  const working = play.status === "OPEN" || play.status === "HOLD" || play.status === "TRIM";
  const note = play.recNote ?? reasonFallback ?? mgmtBase.recNote;
  // An uncalibrated swing health (setup/entry/signal inputs not wired for committed
  // positions — same gap the Ask Largo brief withholds on) still carries a numeric
  // `health` computed from generic pillar defaults. Folding that into the recNote here
  // leaked the withheld % right back into Management/Verdict — skip the overlay entirely
  // when uncalibrated so recNote/recommendation stay grounded in price/manage-action only.
  const withThesis =
    play.thesisHealth != null && !thesisHealthUncalibrated(play.thesisHealth)
      ? thesisManagementOverlay(mgmtBase.recommendation, note, play.thesisHealth, play.pnlPct ?? null)
      : { recommendation: mgmtBase.recommendation, recNote: note };
  const fromAction = working ? recommendationFromManageAction(play.manageAction) : null;
  if (fromAction) withThesis.recommendation = fromAction;
  return { ...withThesis, progress: mgmtBase.progress };
}

/** Recompute swing management advisory @ 1 Hz — scale-out ladder + thesis health overlay. */
export function refreshSwingManagement(play: TerminalPlay): TerminalPlay {
  if (play.horizon !== "SWING") return play;
  const mgmt = swingManagementVerdict(play);
  return {
    ...play,
    recommendation: mgmt.recommendation,
    recNote: mgmt.recNote,
    progress: mgmt.progress,
  };
}

/** Recompute management advisory from live P&L + thesis health (called every ~1s on SSE mark tick). */
export function refreshZeroDteManagement(play: TerminalPlay): TerminalPlay {
  if (play.horizon !== "ZERO_DTE") return play;
  const mgmtBase = managementFor(play.exitModel, play.status, play.pnlPct ?? null);
  const mgmt =
    play.thesisHealth != null
      ? thesisManagementOverlay(mgmtBase.recommendation, mgmtBase.recNote, play.thesisHealth, play.pnlPct ?? null)
      : mgmtBase;
  return {
    ...play,
    recommendation: mgmt.recommendation,
    recNote: mgmt.recNote,
    progress: mgmtBase.progress,
  };
}

// ── 0DTE (richest) ──────────────────────────────────────────────────────────────────

export interface ZeroDteDeckSource {
  ticker: string;
  strike?: number | null;
  expiry?: string | null;
  status?: string | null;
  score?: number | null;
  live_pnl_pct?: number | null;
  entry_premium?: number | null;
  last_mark?: number | null;
  peak_premium?: number | null;
  trough_premium?: number | null;
  /** OCC for the live-marks overlay — ledger `occ` / setup.plan.occ / plan_json.occ. */
  occ?: string | null;
  setup?: {
    direction?: "long" | "short";
    dte?: number | null;
    actual_dte_at_commit?: number | null;
    contract_horizon?: string | null;
    top_strike?: number | null;
    gamma_regime?: string | null;
    flow_quality?: { components?: Record<string, number> } | null;
    factor_breakdown?: Record<string, number> | null;
    gate?: { verdict?: string; blocks?: unknown[] } | null;
    plan?: {
      occ?: string | null;
      mark?: number | null;
      bid?: number | null;
      ask?: number | null;
      stop_premium?: number | null;
      target_premium?: number | null;
      flow_avg_fill?: number | null;
      entry_max?: number | null;
    } | null;
    market_aligned?: boolean | null;
    /** Play STRUCTURE (Phase 4): "CONDOR" for a delta-neutral credit iron condor, else DIRECTIONAL. */
    play_type?: string | null;
    /** First time the scanner surfaced this setup (board aggregation). */
    first_seen?: string | null;
    /** Thesis-first pipeline snapshot when ZERODTE_THESIS_FIRST is armed. */
    thesis_first?: import("@/lib/zerodte/thesis/types").ThesisPipelineResult | null;
    discovery_origin?: string[] | null;
    cortex?: unknown;
  } | null;
  /** Bare board setups carry thesis_first at the top level (same shape as nested setup). */
  thesis_first?: import("@/lib/zerodte/thesis/types").ThesisPipelineResult | null;
  /** Compact thesis_first blob from entry_context on closed ledger rows. */
  thesis_first_blob?: Record<string, unknown> | null;
  /**
   * First time the scanner surfaced this row, at the TOP level.
   *
   * The board serves two shapes through this one adapter: a LEDGER row, which nests the live setup
   * under `setup`, and a BARE board setup, which IS the setup with its fields at the top level. Only
   * the nested shape was read, so every bare row lost its detection time and the deck's TIME column
   * rendered "—". Measured live 2026-08-07: 10/10 board setups carried `first_seen` at the top level
   * and 0/10 had a nested `setup` object.
   */
  first_seen?: string | null;
  allocation?: { role: string; sizing: string; reasons?: string[] } | null;
  /** True when this row is a CREDIT iron condor (from the ledger row / entry_context.play_type or the
   *  sim frame). A condor must NEVER draw the directional long-premium trim ladder (it's inverted —
   *  profit comes from decay, not premium rising). */
  is_condor?: boolean | null;

  // ── Terminal v2 additive fields (server ledger row / sim frame). All OPTIONAL + null-safe —
  //    a legacy source that omits them renders exactly as before this change. ──
  /** The engine's REAL resolved exit ladder (trim-scale ⅓/⅓ or single ratchet), from the frozen
   *  policy — priced + fired server-side. Drives the trim-scale render; absent → legacy ratchet. */
  exit_policy?: TerminalExitLadder | null;
  /** Live two-sided book behind last_mark, for the executable fill line. */
  bid?: number | null;
  ask?: number | null;
  /** Executable (sell-into-the-bid) P&L % vs entry, computed server-side. */
  live_pnl_pct_exec?: number | null;
  /** Live option greeks (Δ Γ Θ V IV). */
  greeks?: { delta?: number | null; gamma?: number | null; theta?: number | null; vega?: number | null; iv?: number | null } | null;
  /** Mark-honesty inputs: ISO instant behind the mark + whether it is a legacy unknown-age sync mark. */
  mark_as_of?: string | null;
  mark_is_sync?: boolean | null;
  /** Discovery rails that found this play (FLOW/BREAKOUT/PIN) — the origin badge. */
  discovery_origin?: string[] | null;
  /** Pinned merit-tier blob (entry_context.tier) — the terminal reads the letter grade. */
  tier?: { tier?: string | null } | null;
  /** VWAP-side + market-aligned confirmation count (setup.confluence.confirmations) — the confluence badge. */
  confluence?: number | null;
  /** Per-strategy calibration scorecard — rendered ONLY when present (never fabricated). Wave 3:
   *  the optional Wilson 95% CI bounds (percent) so the WR is never shown bare. */
  scorecard?: { winRate: number; avg: number; n: number; ciLow?: number | null; ciHigh?: number | null } | null;
  /** Wave 3 — the pinned "why now" trigger reason (entry_context.why_now / sim frame). */
  why_now?: WhyNow | null;
  /** Wave 3 — ISO first-flag instant, for the why-now ribbon's ET clock time. */
  first_flagged_at?: string | null;
  /** Wave 2 — the frozen condor geometry (server: entry_context.condor; sim: the condor frame). A
   *  strict subset of CondorPlan; parsed structurally by condorGeometryFrom (never trusts a bad blob). */
  condor?: unknown;
  /** Wave 2 — the LIVE underlying (the setup's underlying_price), for the condor tent marker. When
   *  absent the tent falls back to the geometry's commit-time spot. */
  underlying_price?: number | null;
  /** Thesis Health payload from the board ledger row (server-computed each board build). */
  thesis_health?: import("@/lib/zerodte/thesis-health").ThesisHealthPayload | null;
  /** Hard-gate block sentences for SKIP/WATCH rows (setup.gate.blocks). */
  gate_blocks?: Array<{ code: string; reason: string; unlock_et?: string | null; threshold?: number | null }> | null;
  /** Vector desk pulse for this ticker today — cross-desk link only. */
  vector_pulse?: {
    premium_pct: number | null;
    peak_premium_pct: number | null;
    action_status: string | null;
    is_winner: boolean;
    is_runner: boolean;
    side?: "call" | "put" | null;
    direction?: "long" | "short" | null;
  } | null;
  peak_pnl_pct?: number | null;
  mfe_capture_pct?: number | null;
  runner_profile?: { target_pct: number; tag: string; regime: string } | null;
  target_pct?: number | null;
  closed_reason?: string | null;
  exit_reason?: string | null;
  exit_detail?: string | null;
  exit_at?: string | null;
  exit_pnl_pct?: number | null;
  timeline_tranches?: import("@/lib/zerodte/play-timeline").PlayTimelineTranche[] | null;
}

const FB_LABELS: Record<string, string> = {
  flow: "Flow", tech: "Technicals", positioning: "Positioning", news: "News", smart_money: "Smart Money",
  fundamental: "Fundamental", catalyst: "Catalyst", short_interest: "Short Interest",
  wall_proximity: "GEX Wall", vex: "VEX", skew: "Skew",
  // BREAKOUT lane components (breakoutScoreBreakdown). Named for what a member would recognise,
  // not for the variable: "breakout_core" is the gain x close-strength product.
  breakout_core: "Move + Close Strength", dollar_volume: "$-Volume", screen_base: "Cleared Screen",
};

/**
 * Detection instant for a deck row, tolerant of BOTH source shapes (nested ledger setup and bare
 * board setup). Null only when neither carries one — an honest "no time", never a fabricated one,
 * since the deck both sorts and ages rows off this value.
 */
export function firstSeenIso(
  src: { first_seen?: string | null } | null | undefined,
  setup: { first_seen?: string | null } | null | undefined
): string | null {
  const nested = setup?.first_seen;
  if (typeof nested === "string" && nested.length > 0) return nested;
  const top = src?.first_seen;
  if (typeof top === "string" && top.length > 0) return top;
  return null;
}

/**
 * The thesis/contract-engine's `expression` is a generic cross-DTE "best way to express this
 * idea" recommendation (contract-engine.ts's `pickBestExpression`) — it can legitimately name a
 * 2-5 DTE contract instead of the front (0DTE) expiry when 0DTE IV is rich. That's a fair
 * forward-looking idea on a pre-commit WATCH/SKIP row, but once a row has actually traded, 0DTE's
 * own entry logic always commits the same-day contract regardless of what `expression`
 * recommended — so a committed row can carry a frozen `expression` naming a DIFFERENT, never-
 * traded contract. Rendering that under "Why we picked it" (ZeroDteCommandPanel.tsx) told a
 * member the wrong strike/DTE was the rationale for their actual position (live repro
 * 2026-10-21: NVDA committed 217.5C/0DTE, frozen expression said 222.5C/2DTE). Strip it rather
 * than show a contract the member was never actually in; the rest of the thesis (archetype,
 * tier, desk evidence) is still accurate and stays.
 */
function stripMismatchedExpression(
  thesisFirst: ThesisPipelineResult | null,
  isCommitted: boolean,
  realStrike: number | null,
  realDte: number | null
): ThesisPipelineResult | null {
  const contract = thesisFirst?.expression?.contract;
  if (!thesisFirst || !contract || !isCommitted) return thesisFirst;
  const strikeMismatch = realStrike != null && contract.strike !== realStrike;
  const dteMismatch = realDte != null && contract.dte !== realDte;
  if (!strikeMismatch && !dteMismatch) return thesisFirst;
  return { ...thesisFirst, expression: null };
}

export function terminalPlayFromZeroDte(src: ZeroDteDeckSource): TerminalPlay {
  const setup = src.setup ?? null;
  const direction = asDir(setup?.direction);
  const status = asStatus(src.status);
  const strike = fin(src.strike) ?? fin(setup?.top_strike);
  const right = direction === "LONG" ? "C" : "P";
  const dte = fin(setup?.actual_dte_at_commit) ?? fin(setup?.dte);

  const factors: DeckFactor[] = setup?.flow_quality?.components
    ? factorsFromFlowQuality(setup.flow_quality.components)
    : Object.entries(setup?.factor_breakdown ?? {})
        .filter(([, v]) => typeof v === "number" && v !== 0)
        .map(([k, v]) => ({ label: FB_LABELS[k] ?? k, points: v as number }));

  const gate = setup?.gate ?? null;
  const gateBlocksFromGate =
    gate?.verdict === "BLOCKED" && Array.isArray(gate.blocks) ? gate.blocks : [];
  const gateBlocksRaw =
    Array.isArray(src.gate_blocks) && src.gate_blocks.length > 0 ? src.gate_blocks : gateBlocksFromGate;
  const gateBlocks = gateBlocksRaw
    .map((b) => {
      const row = b as { code?: string; reason?: string; unlock_et?: string | null; threshold?: number | null };
      const code = String(row.code ?? "").trim();
      if (!code) return null;
      return {
        code,
        reason: String(row.reason ?? "").trim() || code,
        unlock_et: row.unlock_et ?? null,
        threshold: row.threshold ?? null,
      };
    })
    .filter((b): b is NonNullable<typeof b> => b != null);
  const isWorking = status === "OPEN" || status === "HOLD" || status === "TRIM";
  // CLOSED = already committed and finished. The live setup's current gate (often BLOCKED after
  // the session heat flips) must NOT paint a red "✗ Hard gate" on a play that cleared entry —
  // that was the prod 2026-07-28 SPY CLOSED bug (gate re-litigated from today's refresh find).
  const isCommitted = isWorking || status === "CLOSED";
  const gates: Array<{ label: string; ok: boolean }> = [
    // A committed/working/closed play passed its hard gate at entry; a refresh-lane row whose gate
    // context aged out (gate === null) must not render a red "✗ Hard gate" (9-6b).
    { label: "Hard gate", ok: gate?.verdict === "COMMIT" || isCommitted },
    // Only a TRUE alignment read passes — null (data-absent) is unknown, not a confirmed green (9-6c).
    { label: "Tape align", ok: setup?.market_aligned === true },
  ];

  const pnl = fin(src.live_pnl_pct);
  const entry = fin(src.entry_premium);

  // ── Terminal v2: render the exit model the row ACTUALLY froze, not a hard-coded constant.
  //    The engine's frozen exit policy (resolved + priced server-side) decides the model.
  //    PROD RUNS RATCHET by default (ZERODTE_EXIT_MODE unset, DEFAULT_EXIT_MODE="ratchet"), so
  //    almost every real row resolves to RATCHET and keeps the single stop→target track. Only a
  //    row that froze `trim_scale` (that mode enabled) draws the partial-scale ladder (SCALE_OUT);
  //    a legacy row with no frozen policy also stays RATCHET. Previously this hard-coded "RATCHET"
  //    unconditionally — harmless while ratchet IS the default, but it would have mis-drawn a
  //    trim_scale row as a ratchet track the moment that mode was turned on.
  // Condor = a CREDIT structure (explicit is_condor flag OR the setup's frozen play_type). It must
  // never route to the directional trim ladder, so it is resolved BEFORE the exit-model decision.
  const isCondor = src.is_condor ?? (src.setup?.play_type === "CONDOR" ? true : null);
  const exitPolicy = src.exit_policy ?? null;
  const exitModel: ExitModel = exitPolicy?.policy === "trim_scale" && isCondor !== true ? "SCALE_OUT" : "RATCHET";

  // ── Condor P&L is SELLER-framed AT THE SOURCE now (FINDINGS 2026-07-26) ────────────────
  // The board payload's `live_pnl_pct` is computed seller-framed (entry − mark)/entry for a credit
  // condor by the server (reconcileLedgerLivePnlPct) — a DECAYING (WINNING) condor already arrives
  // POSITIVE. So the render must DISPLAY it, never re-invert it: `pnlDisplay` reads `pnl` directly
  // for BOTH structures. (Wave 2 originally RE-derived a seller P&L here from `last_mark`; once the
  // source was corrected that recompute became a DOUBLE-invert, flipping a +76% winner back to
  // −76%. Removed.)
  const markNum = fin(src.last_mark);
  const pnlDisplay = pnl;
  // Peak/trough excursion is a DISPLAY transform of the RAW latched premiums the payload carries
  // (peak_premium/trough_premium are stored raw for the exit ladder, NOT as signed P&L). For a
  // credit condor the seller's BEST excursion is the LOWEST mark (deepest decay) and the WORST is
  // the highest mark, so best = seller-P&L(trough_premium), worst = seller-P&L(peak_premium). This
  // reads the raw premiums (never the already-signed live_pnl_pct), so it is NOT a second invert of
  // the corrected headline number. Directional rows are byte-identical (isCondor !== true).
  const sellerPct = (m: number | null): number | null =>
    isCondor === true && entry != null && entry > 0 && m != null
      ? roundSignSafePct(((entry - m) / entry) * 100, 1)
      : null;
  const peakDisplay =
    isCondor === true
      ? sellerPct(fin(src.trough_premium)) // lowest mark = best for the seller
      : entry && fin(src.peak_premium)
        ? roundSignSafePct((src.peak_premium! / entry - 1) * 100)
        : null;
  const troughDisplay =
    isCondor === true
      ? sellerPct(fin(src.peak_premium)) // highest mark = worst for the seller
      : entry && fin(src.trough_premium)
        ? roundSignSafePct((src.trough_premium! / entry - 1) * 100)
        : null;

  const mgmtBase = managementFor(exitModel, status, pnlDisplay);
  const frozenRunner = src.runner_profile;
  const setupDir = setup?.direction === "short" ? ("short" as const) : ("long" as const);
  const projectedRunner =
    !frozenRunner && (status === "WATCH" || status === "SKIP")
      ? projectRunnerProfileForCandidate({
          score: fin(src.score),
          direction: setupDir,
          confluenceCount: fin(src.confluence) ?? 0,
          vectorPulse: vectorPulseForPreview(src.vector_pulse, setupDir),
          tier: (src.tier?.tier === "A" || src.tier?.tier === "B" || src.tier?.tier === "C"
            ? src.tier.tier
            : null) as "A" | "B" | "C" | null,
          discoveryOrigin: src.discovery_origin ?? setup?.discovery_origin ?? null,
          ...cortexPreviewMetrics(setup?.cortex),
        })
      : null;
  const runnerProfileResolved = frozenRunner ?? projectedRunner;
  const runnerProjected = !frozenRunner && projectedRunner != null;
  const runnerTag = runnerProfileResolved?.tag;
  const runnerTarget = fin(runnerProfileResolved?.target_pct ?? src.target_pct);
  const mgmtWithRunner =
    runnerTarget != null && runnerTarget > 100
      ? {
          ...mgmtBase,
          recNote: `${mgmtBase.recNote ? `${mgmtBase.recNote} · ` : ""}Runner ${runnerTarget}% target${runnerTag ? ` (${runnerTag})` : ""}${runnerProjected ? " if committed" : ""}`,
        }
      : mgmtBase;
  const thesisHealth = src.thesis_health ?? null;
  const mgmt =
    thesisHealth != null
      ? thesisManagementOverlay(mgmtWithRunner.recommendation, mgmtWithRunner.recNote, thesisHealth, pnlDisplay)
      : mgmtWithRunner;
  const thesisBreak = thesisHealth
    ? { level: thesisHealth.thesisBreakLevel as ThesisLevel, note: thesisHealth.thesisBreakNote }
    : setup?.market_aligned === false
      ? { level: "warn" as ThesisLevel, note: "tape alignment lost" }
      : setup?.market_aligned == null
        ? { level: "unknown" as ThesisLevel, note: "tape read not attached to this play" }
        : { level: "intact" as ThesisLevel };
  const alloc = src.allocation
    ? { role: src.allocation.role, sizing: src.allocation.sizing, reason: src.allocation.reasons?.[0] }
    : null;

  // Greeks: map the live snapshot's Δ Γ Θ V IV (board payload OR sim frame), each field
  // independently null-safe — a missing greek renders "—", never a fabricated value.
  const greeks: DeckGreeks | null = src.greeks
    ? {
        delta: fin(src.greeks.delta),
        gamma: fin(src.greeks.gamma),
        theta: fin(src.greeks.theta),
        vega: fin(src.greeks.vega),
        iv: fin(src.greeks.iv),
      }
    : null;

  // Executable fill (a long exits into the BID, not the mid). The server already priced the
  // executable P&L; the fill price comes from the same two-sided book. No book → mid only.
  const exec = executableFill(fin(src.bid), fin(src.ask), entry);
  const tierLabel = typeof src.tier?.tier === "string" ? src.tier.tier : null;

  // Condor render geometry (Wave 2): only build it for a condor row that carries a real, parseable
  // CondorPlan blob. `spot` resolves to the LIVE underlying (the setup's underlying_price) when the
  // board carries one, else the commit-time spot pinned in the plan — the tent marks the current
  // price honestly and flags which it used. A directional row (or a condor with no geometry) → null.
  const condor: DeckCondor | null =
    isCondor === true ? deckCondorFrom(condorGeometryFrom(src.condor), fin(src.underlying_price)) : null;

  // OCC: prefer the explicit source field (ledger payload) so a ledger-only working row still
  // keys the ~1s marks overlay even when setup.plan was never attached.
  const occ = (typeof src.occ === "string" && src.occ.length > 0 ? src.occ : null) ?? setup?.plan?.occ ?? null;

  const watchTrack = status === "WATCH" || status === "SKIP";
  const trackReference = watchTrack ? watchReferencePremium(setup?.plan ?? null) : null;
  const trackPct = watchTrack ? watchTrackPct(trackReference, markNum) : null;

  const thesisFirstResolved = stripMismatchedExpression(
    setup?.thesis_first ??
      src.thesis_first ??
      thesisFirstFromEntryContext(src.thesis_first_blob, src.ticker, setupDir),
    status === "OPEN" || status === "HOLD" || status === "TRIM" || status === "CLOSED",
    strike,
    dte
  );

  return {
    id: `0DTE:${src.ticker}`,
    ticker: src.ticker.toUpperCase(),
    direction,
    contract: `${strike ?? "?"}${right} · ${dte === 0 ? "0DTE" : `${dte ?? "?"}DTE`}`,
    occ,
    score: Math.round(fin(src.score) ?? 0),
    status,
    horizon: "ZERO_DTE",
    exitModel,
    exitPolicy,
    isCondor,
    condor,
    factors,
    gates,
    regime: setup?.gamma_regime ? `gamma ${setup.gamma_regime}` : null,
    allocation: alloc,
    // Directional plays surface the underlying stock price; condors use the tent's spot instead.
    stockPrice: isCondor !== true ? fin(src.underlying_price) : null,
    optionsPlay: occ,
    rrRatio: rrFromPlan(setup?.plan),
    thesisBreak,
    thesisHealth,
    thesisFirst: thesisFirstResolved,
    ...mgmt,
    progress: mgmtBase.progress,
    entry,
    mark: markNum,
    pnlPct: status === "WATCH" || status === "SKIP" ? null : pnlDisplay,
    trackPct,
    trackReferencePremium: trackReference,
    peak: peakDisplay,
    trough: troughDisplay,
    mfeCapturePct: fin(src.mfe_capture_pct),
    runnerProfile: runnerProfileResolved
      ? {
          targetPct: runnerProfileResolved.target_pct,
          tag: runnerProfileResolved.tag,
          regime: runnerProfileResolved.regime,
        }
      : null,
    runnerProjected,
    // Executable fill (sell-into-the-BID) is a directional LONG framing — inverted for a credit
    // condor, so it is suppressed (null) on condor rows; the condor's honest number is its decay P&L.
    execMark: isCondor === true ? null : exec.fill,
    execPnlPct: isCondor === true ? null : (fin(src.live_pnl_pct_exec) ?? exec.pnl_pct),
    markAsOf: src.mark_as_of ?? null,
    markIsSync: src.mark_is_sync ?? null,
    discoveryOrigin: Array.isArray(src.discovery_origin) && src.discovery_origin.length > 0 ? src.discovery_origin : null,
    tierLabel,
    confluence: fin(src.confluence),
    scorecard: src.scorecard ?? null,
    greeks,
    // Edge layer (Wave 3): the pinned trigger reason + first-flag time. Both null-safe — a legacy
    // row with neither renders no ribbon (honest absence), never a fabricated reason.
    whyNow: src.why_now ?? null,
    firstFlaggedAt: src.first_flagged_at ?? null,
    // Nested (ledger row) first, then the TOP-LEVEL field a bare board setup carries. Reading only
    // the nested one blanked TIME for every WATCH row — the timestamp was in the payload all along,
    // one level up from where this looked.
    detectedAt: firstSeenIso(src, setup),
    closedReason: src.closed_reason ?? null,
    exitReason: src.exit_reason ?? null,
    exitDetail: src.exit_detail ?? null,
    exitAt: src.exit_at ?? null,
    exitPnlPct: fin(src.exit_pnl_pct),
    timelineTranches: src.timeline_tranches ?? null,
    gateBlocks: gateBlocks.length > 0 ? gateBlocks : null,
    vectorPulse: src.vector_pulse
      ? {
          premiumPct: src.vector_pulse.premium_pct,
          peakPremiumPct: src.vector_pulse.peak_premium_pct,
          actionStatus: src.vector_pulse.action_status,
          isWinner: src.vector_pulse.is_winner,
          isRunner: src.vector_pulse.is_runner,
        }
      : null,
  };
}

// ── Horizon lanes (Swing / LEAPS) ─────────────────────────────────────────────────────

export interface HorizonDeckSource {
  ticker: string;
  direction: DeckDirection;
  horizon: "SWING" | "LEAPS";
  score: number;
  /** Mirrors `HorizonPlay.scoreWithheld` (live-plays.ts) — `score` above is a `0` FALLBACK, not a
   *  real measured value, when true. See `TerminalPlay.scoreWithheld`'s own doc comment (types.ts)
   *  for the full history/live repro this closes. */
  scoreWithheld?: boolean;
  status?: string;
  reason?: string;
  /** The play's contract. The greek fields are OPTIONAL and ADDITIVE (FINDINGS 2026-08-06): the SWING
   *  payload's ChainContract has always carried `delta`, and now carries gamma/theta/vega/iv for live
   *  positions, but this source type had no slot for any of them — so the deck could not have rendered
   *  a greek even when one was present. Each is independently null-safe downstream. */
  contract: {
    strike: number;
    right: "C" | "P";
    expiry: string;
    dte: number;
    mid?: number | null;
    bid?: number | null;
    ask?: number | null;
    delta?: number | null;
    gamma?: number | null;
    theta?: number | null;
    vega?: number | null;
    iv?: number | null;
  };

  // ── PR-12 de-hardcode: REAL reads from the swing serving meta (serving-ingest.ts), all OPTIONAL and
  //    ADDITIVE. The adapter USED to hardcode factors:[] / regime:null / thesisBreak:{intact}; it now
  //    renders these when supplied. LEAPS (and any caller that passes none) is UNCHANGED — the fallbacks
  //    reproduce the old literals exactly (see the honest-fallback comments in the adapter body). ──
  /** The dossier's actual pillar contributions (label + points), biggest lever first. */
  factors?: DeckFactor[];
  /** Present-pillar count at commit, ONLY when the entry read was degraded — see TerminalPlay's
   *  own field / live-plays.ts's `entryPresentPillarsFromFeatureVector` for the full history. */
  entryPresentPillars?: number | null;
  /** ONLY when the entry-time archetype classification was a near-tie — see TerminalPlay's own
   *  field / live-plays.ts's `archetypeNearTieFromFeatureVector` for the full gap this closes. */
  archetypeNearTie?: { secondaryLabel: string; marginPct: number } | null;
  /** Entry-time contract-pick provenance against the flow magnet strike — see TerminalPlay's own
   *  field / live-plays.ts's `topFlowProvenanceFromRow` for the full gap this closes. */
  topFlowProvenance?: { topFlowStrike: number; matchedPick: boolean } | null;
  /** The underlying's own signed favorable/adverse excursion since entry — see TerminalPlay's own
   *  field / manage-sync.ts's `signedExcursionPct` for the full gap this closes. */
  underlyingExcursion?: { mfePct: number; maePct: number } | null;
  /** Regime read (archetype label ± normalized regime pillar), or null when absent. */
  regime?: string | null;
  /** Thesis-health read from the swing thesis; when omitted it is DERIVED from `setupState` below. */
  thesisBreak?: { level: ThesisLevel; note?: string } | null;
  /** Pre-entry setup maturity — used to DERIVE `thesisBreak` when one isn't explicitly supplied. */
  setupState?: SwingSetupState | null;
  entryStatus?: SwingEntryState | null;
  archetype?: string | null;
  subLane?: string | null;
  servingSection?: SwingServingSection | null;
  /** True when seen but below cross-session persistence — routes to RESEARCH / SKIP. */
  persistenceObserved?: boolean | null;
  persistenceGapReason?: string | null;
  /** ISO instant the thesis was first observed. */
  firstSeenAt?: string | null;
  /** ISO instant capital was committed. */
  committedAt?: string | null;
  /** Discovery provenance kinds. */
  signalKinds?: string[] | null;
  /** V2 commit gate blocks stamped at discovery — gates BUY when G-S6/G-S14 would refuse open. */
  commitGateBlockedBy?: string[] | null;
  /** Live-position status when this play is an OPEN swing (OPEN/HOLD/TRIM). */
  liveStatus?: "OPEN" | "HOLD" | "TRIM" | null;
  /** Underlying price when the thesis was first flagged — WATCH track anchor. */
  flagUnderlyingPx?: number | null;
  /** The live entry-trigger level — distinct from flagUnderlyingPx above, see horizon-plays.ts. */
  entryTriggerUnderlyingPx?: number | null;
  /** Structural invalidation level — the other leg deriveSetupState needs, see horizon-plays.ts. */
  invalidationUnderlyingPx?: number | null;
  /** Optional live underlying for WATCH track (stock quote overlay) — also the third deriveSetupState leg. */
  liveSpot?: number | null;
  /** Live swing book — option entry/mark/P&L when this row is an OPEN ledger position. */
  entryPremium?: number | null;
  livePnlPct?: number | null;
  peakPremium?: number | null;
  troughPremium?: number | null;
  /** OCC for live marks overlay — when absent the adapter derives from contract legs. */
  occ?: string | null;
  /** ISO instant of the last manage-snapshot quote (live positions). */
  markAsOf?: string | null;
  /** Management engine action for live rows (manage.ts). */
  manageAction?: SwingManageAction | null;
  /** The rung that decided manageAction (manage.ts) — see TerminalPlay's field for why this matters. */
  manageReason?: SwingManageRung | null;
  /** The full, specific prose reason behind `manageReason` (manage.ts's `verdict.reason`) — see
   *  TerminalPlay.manageReasonDetail for the full history of why this exists. */
  manageReasonDetail?: string | null;
  /** Whether that rung is currently enforced (gate) vs advisory-only (un-graduated edge rung) — see
   *  TerminalPlay's own field for the full history of why this exists. */
  manageEnforced?: boolean | null;
  /** Roll-candidate advisory (manage.ts's dte_migration/roll_intent) — see TerminalPlay's own field
   *  for the full history of why this exists. */
  rollCandidate?: { reason: string } | null;
  /** Ledger position id — disambiguates multiple closed rows on the same ticker. */
  positionId?: number | null;
  exitAt?: string | null;
  exitPnlPct?: number | null;
  closedReason?: string | null;
  /** Raw entry_context.cortex JSONB (swing commit.ts:583 `cortexEntryContextFor`) — parsed
   *  structurally via `readCortexView` below, never trusted raw. Undefined/null on a
   *  pre-commit WATCH/lane candidate (Cortex only runs on committed rows), a pre-wire-in row,
   *  or a non-SWING caller — honest absence, never fabricated (Largo contract §3 absence). */
  cortex?: unknown;
  /** Raw entry_context.budget_verdict JSONB (swing commit.ts's `budgetVerdictStamp`) — parsed
   *  structurally via `parseBudgetVerdictStamp`/`bookRiskLine` below, never trusted raw. Undefined/
   *  null on a pre-commit WATCH/lane candidate (the budget gate only runs on committed rows), a
   *  pre-wire-in row, or a non-SWING caller — honest absence, never fabricated (Ask Largo standing
   *  mandate, 2026-10-26, #4076 comment 6410025245). */
  budgetVerdict?: unknown;
  /** CLOSED SWING only: raw entry_context.lane_rank_at_commit JSONB (swing commit.ts's
   *  `LaneRankAtCommit`) — parsed structurally via `parseLaneRankAtCommit` below, never trusted
   *  raw. Present only on a CLOSED row committed after this field shipped; absent/null on any
   *  older row, a shadow position, or a pre-commit WATCH/lane candidate (this field is stamped
   *  ONLY at commit) — honest absence, never backfilled/fabricated (Ask Largo standing mandate,
   *  Largo product-contract C10 — historical context). */
  laneRankAtCommit?: unknown;
  /** CLOSED SWING only: whether a real scale-out trim was ENFORCED on this leg at any point before
   *  it closed — see `SwingClosedDeckSource`'s own field (closed-plays.ts) for the full history of
   *  why `status`/`liveStatus` alone can never answer this for a closed row. Null/absent = not
   *  recorded (rows graded before this field existed), never treated as "no trim happened". */
  trimEnforcedBeforeClose?: boolean | null;
  /** SWING only: the raw industry-group RS facts behind the SECTOR_ROTATION signal, echoed off the
   *  dossier (`HorizonPlay.sectorLeadershipFacts`) — see `whyThisSetupSection`. Null/absent when no
   *  benchmark resolved or not enough history. */
  sectorLeadershipFacts?: {
    benchmarkEtf: string;
    benchmarkLabel: string;
    kind: "industry" | "sector";
    nameReturnPct: number;
    groupReturnPct: number;
    deltaPct: number;
  } | null;
}

/**
 * Derive the deck's thesis-break from pre-entry setup maturity. INVALIDATED = the structure broke → "break".
 * A live-but-forming/triggered/extended thesis is "intact". A DATA-ABSENT read (no setupState) on SWING is
 * "unknown", NEVER a fabricated "intact" — the same 9-6c honesty the 0DTE adapter applies to a null tape
 * read. LEAPS (and callers with no swing maturity) keep the legacy "intact" default when setupState is
 * omitted entirely AND horizon isn't SWING.
 */
function thesisBreakFromSetupState(
  setupState: SwingSetupState | null | undefined,
  horizon?: "SWING" | "LEAPS",
): { level: ThesisLevel; note?: string } {
  if (setupState == null) {
    return horizon === "SWING"
      ? { level: "unknown", note: "no setup read attached to this name yet" }
      : { level: "intact" };
  }
  if (setupState === "INVALIDATED") return { level: "break", note: "structure invalidated — thesis broke" };
  return { level: "intact" }; // FORMING / TRIGGERED / EXTENDED — a live, un-broken thesis
}

/** Map horizon play status to deck lifecycle — live capital wears OPEN/HOLD/TRIM. */
/**
 * Drop a leading ticker from a contract label, so a deck row that already renders the symbol in
 * its own element doesn't print it twice.
 *
 * Only strips a whole-word match at the very start, and only when something is left afterwards —
 * a label that is nothing but the ticker (the "no options data available" shape) keeps its symbol
 * rather than collapsing to an empty string.
 */
export function stripLeadingTicker(label: string, ticker: string | null | undefined): string {
  const sym = ticker?.trim();
  if (!sym) return label;
  const stripped = label.replace(new RegExp(`^${sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b[\\s]*`, "i"), "").trim();
  return stripped.length > 0 ? stripped : label;
}

function horizonDeckStatus(src: HorizonDeckSource): DeckStatus {
  if (src.liveStatus) return asStatus(src.liveStatus);
  const raw = String(src.status ?? "").toUpperCase();
  if (raw === "COMMIT") return "WATCH"; // pre-entry actionable, not committed capital
  return asStatus(src.status ?? (src.score >= 60 ? "OPEN" : "WATCH"));
}

/**
 * Build the deck greek strip from a horizon play's contract. Returns null — a genuinely absent strip —
 * when the contract carries NO greek at all, so "we have nothing" and "we have a delta but no gamma"
 * stay distinguishable at the renderer. Never fabricates: a non-finite field becomes null.
 */
export function greeksFromContract(contract: HorizonDeckSource["contract"]): DeckGreeks | null {
  const greeks: DeckGreeks = {
    delta: fin(contract.delta),
    gamma: fin(contract.gamma),
    theta: fin(contract.theta),
    vega: fin(contract.vega),
    iv: fin(contract.iv),
  };
  return Object.values(greeks).some((v) => v != null) ? greeks : null;
}

/**
 * Build the deck's current-quote execution-quality read from a horizon play's contract (bid/ask +
 * the spread they imply — same `(ask - bid) / mid` convention as contract-ranker.ts's own
 * `spreadPctOf`, the entry-time tradability score). Returns null when there's no bid or ask at all
 * (nothing to show), so "we have no live quote" and "we have a quote but can't price a spread"
 * (one-sided book, or mid missing/non-positive) stay distinguishable — the latter still returns
 * bid/ask with `spreadPct: null` rather than dropping the whole object.
 */
export function liquidityFromContract(contract: HorizonDeckSource["contract"]): DeckLiquidity | null {
  const bid = fin(contract.bid);
  const ask = fin(contract.ask);
  if (bid == null && ask == null) return null;
  const mid = fin(contract.mid);
  const spreadPct = bid != null && ask != null && mid != null && mid > 0 ? (ask - bid) / mid : null;
  return { bid, ask, spreadPct };
}

export function terminalPlayFromHorizon(src: HorizonDeckSource): TerminalPlay {
  const baseStatus = horizonDeckStatus(src);
  const deskCommitted = Boolean(src.liveStatus || src.committedAt);
  // Computed once, reused below for both enterability calls AND carried onto TerminalPlay itself
  // (see the `aboveFloor` field doc comment on TerminalPlay for why `deadPlayReason` needs it too).
  const aboveFloor =
    src.horizon === "SWING" ? String(src.status ?? "").toUpperCase() === "COMMIT" : null;
  const swingEnterability =
    src.horizon === "SWING"
      ? evaluateSwingEntryEnterability({
          setupState: src.setupState,
          entryStatus: src.entryStatus,
          aboveFloor,
          persistenceObserved: src.persistenceObserved,
          commitGateBlockedBy: src.commitGateBlockedBy,
          signalKinds: src.signalKinds,
          archetype: src.archetype,
          subLane: (src.subLane as SwingSubLane) ?? null,
          anchoredAt: src.committedAt ?? src.firstSeenAt ?? null,
          deskCommitted,
        })
      : null;
  const swingEntryAction: SwingEntryAction | null =
    swingEnterability?.enterable &&
    (swingEnterability.action === "buy" || swingEnterability.action === "still_buy")
      ? swingEnterability.action
      : null;
  // Same `swingEnterability` computation above already resolves whether the entry-validity
  // deadline has passed (evaluateSwingEntryEnterability's `expired` flag) — it was previously
  // discarded along with every other `dont_buy` reason when narrowing to `swingEntryAction`
  // above. Carried through separately so swingActionDisplay can render EXPIRED instead of a
  // generic WAIT pill (live repro 2026-09-12: MU/AMD sat WATCH 46-49 days past their own 2-5 day
  // entry window with no member-facing distinction from a freshly-forming setup).
  const watchEntryExpired = swingEnterability?.expired === true;
  const swingPreEntry =
    src.horizon === "SWING" &&
    !src.liveStatus &&
    (baseStatus === "WATCH" || baseStatus === "SKIP" || String(src.status ?? "").toUpperCase() === "COMMIT");
  const entryVerdict = swingPreEntry
    ? swingEntryVerdict({
        servingSection: src.servingSection,
        setupState: src.setupState,
        entryStatus: src.entryStatus,
        aboveFloor,
        persistenceObserved: src.persistenceObserved,
        persistenceGapReason: src.persistenceGapReason,
        commitGateBlockedBy: src.commitGateBlockedBy,
        signalKinds: src.signalKinds,
        archetype: src.archetype,
        subLane: src.subLane,
        anchoredAt: src.committedAt ?? src.firstSeenAt ?? null,
        deskCommitted,
        // Same `watchEntryExpired` computed above for the pill display — RESEARCH-bucket rows need
        // it too, so `researchGateBlocks` can tell a lapsed-but-real setup from a genuinely thin one
        // instead of falling through to the generic "thesis needs more work" reason.
        entryWindowExpired: watchEntryExpired,
      })
    : null;
  const status = entryVerdict?.deckStatus ?? baseStatus;
  const entry = fin(src.entryPremium);
  const bid = fin(src.contract.bid);
  const ask = fin(src.contract.ask);
  const markMid = fin(src.contract.mid);
  const livePnl = fin(src.livePnlPct);
  const exec = executableFill(bid, ask, entry);
  const occ =
    src.occ?.trim() ||
    occFromChainContract({
      ticker: src.ticker,
      expiry: src.contract.expiry,
      right: src.contract.right,
      strike: src.contract.strike,
    });
  const occPrefixed = occ ? (occ.startsWith("O:") ? occ : `O:${occ}`) : null;
  const working = status === "OPEN" || status === "HOLD" || status === "TRIM";
  const mgmt = managementFor("SCALE_OUT", status, status === "WATCH" || status === "SKIP" ? null : livePnl);
  const rawExitPolicy = buildTerminalExitLadder(
    SWING_SCALE_OUT_POLICY,
    entry,
    fin(src.peakPremium) ?? (entry != null && markMid != null ? Math.max(entry, markMid) : null),
  );
  // `fired` on buildTerminalExitLadder's ladder is a MECHANICAL peak-vs-level check, and for
  // 0DTE that's fine because derivePlayStatus (marks-math.ts) makes the mechanical rule the
  // status itself. Swing is different: manage-sync.ts gates a real scale-out behind an
  // `enforced` flag (the PR-16 calibration ladder) specifically so a bare peak crossing can't
  // "fabricate a scale-out that never happened" — a row can sit at HOLD long after its peak
  // cleared the trim trigger. Reusing the raw mechanical ladder here made the Command Deck
  // panel AND Ask Largo's play-brief both claim "Trim ladder ✓" / "all trims banked" for rows
  // still fully exposed at HOLD (live repro 2026-09-10: NRG, peak +132.7%, still HOLD). Once
  // `status` actually reaches TRIM the mechanical read is real again, so only gate the
  // not-yet-enforced case.
  //
  // CLOSED carve-out (2026-10-07, Ask Largo standing mandate): a CLOSED row's `status` can never be
  // "TRIM" again — gradeSwingPosition (db.ts) always overwrites it to CLOSED/ROLLED — so this gate
  // forced trimsFired to 0 on EVERY closed position regardless of real history, permanently losing
  // whether a trim actually fired along the way. `trimEnforcedBeforeClose` is the frozen-at-grade-
  // time fact that answers it honestly (null for rows graded before it existed, so NOT an automatic
  // unlock — only an explicit `true` opens the gate).
  const exitPolicy =
    status === "TRIM" || src.trimEnforcedBeforeClose === true
      ? rawExitPolicy
      : { ...rawExitPolicy, trim_levels: rawExitPolicy.trim_levels.map((t) => ({ ...t, fired: false })) };
  // BUG (found live 2026-10-08, Ask Largo standing mandate — sibling of #5693): #5693 fixed the
  // fabricated "Thesis intact" sentence in Ask Largo's play-brief narrative (watchForSection,
  // play-brief-intel.ts) by suppressing it when `play.regime === BANGER_LEDGER_REGIME_LABEL` —
  // but that was ONE consumer. `horizonPlayFromBangerPosition` (banger-lane-merge.ts) stamps
  // `thesisLevel: "intact"` on EVERY Banger-origin ledger row unconditionally (there is no
  // per-position thesis dossier for this lane, just a mechanical price trigger — see its own
  // header comment), and this adapter forwarded that straight through via `src.thesisBreak ?? ...`
  // with no equivalent guard. That value feeds `TerminalPlay.thesisBreak`, which PlayTerminal.tsx's
  // ThesisPanel renders VERBATIM as "✓ thesis intact" for the Command Deck's Swing lane — live
  // repro 2026-10-08: SWING:CRI:1510 at -59.1% P&L, SWING:GLW:1479 at -56.1%, SWING:NEBX at
  // -55.9%, SWING:AI at -52.5%, all rendering the same green "✓ thesis intact" badge regardless
  // of real price action. 78/81 of the live committed Swing book is Banger-origin (CLAUDE.md),
  // so this is the dominant rendered state of the lane's own thesis-health line, not an edge case.
  // Fix: same sentinel check #5693 already established — when `regime` IS the stamped-constant
  // Banger fingerprint, treat the level as "unknown" (an existing, already-rendered honest state:
  // "• thesis not monitored") instead of trusting the fabricated "intact" — mirrors
  // `thesisHealthUncalibrated()`'s (thesis-health.ts) identical guard for the aggregate score.
  // The mechanical `note` (e.g. "below the 2× partial and above the hard stop") is real, useful
  // information and is kept; only the misleading green "intact" level is suppressed.
  // BUG FIX (2026-10-25, Ask Largo standing mandate, live repro HAL/CLF/NET): the two guards below
  // (`thesisBreakResolved`, `regimeForDisplay`) both key off `src.regime === BANGER_LEDGER_REGIME_LABEL`
  // — computed ONCE, here, so downstream consumers that need to detect Banger origin have a single
  // source of truth that survives the display-nulling the rest of this function does to `regime`.
  // Without this, `play-brief-intel.ts`'s `bangerOriginNoRealThesis`/`reviewedIsBangerOrigin` guards
  // (which re-check `play.regime === BANGER_LEDGER_REGIME_LABEL` on the OUTPUT TerminalPlay, not the
  // raw `src`) became dead code the moment `regimeForDisplay` started nulling that same field for
  // display — `null === BANGER_LEDGER_REGIME_LABEL` is always false, so the suppression they gate
  // never fires. Live-reproduced: HAL/CLF/NET's swing play-briefs each rendered the self-contradictory
  // "Thesis **unknown** — Engine B scale-out — whole-market breakout" line (level forced to "unknown"
  // by `thesisBreakResolved` below, but the generic Banger sentinel note rendered right alongside it
  // because the line-level suppression itself never triggered). See `bangerOrigin` on `TerminalPlay`
  // (types.ts) for the field this exposes to those downstream guards.
  const isBangerOrigin = src.regime === BANGER_LEDGER_REGIME_LABEL;
  const thesisBreakResolved = isBangerOrigin
    ? { level: "unknown" as ThesisLevel, note: src.thesisBreak?.note }
    : (src.thesisBreak ?? thesisBreakFromSetupState(src.setupState, src.horizon));
  // BUG FIX (2026-10-24, Ask Largo standing mandate, live repro BMNR): the sibling
  // `thesisBreakResolved` guard immediately above already treats `BANGER_LEDGER_REGIME_LABEL` as
  // an internal "no real per-position dossier" sentinel, never a value fit for display — but
  // `TerminalPlay.regime` itself (returned below) used to forward `src.regime` straight through
  // with no equivalent guard. PlayTerminal.tsx's play-detail panel rendered a literal
  // "Regime: BREAKOUT · BANGER" line, and SwingCockpitStrip.tsx's lane-level cockpit header
  // (which picks the first play in the whole Swing book with ANY truthy `regime`) rendered the
  // same sentinel as if it characterized the current market regime for the entire Swing lane —
  // with 78/81 of the live committed Swing book Banger-origin (CLAUDE.md), this was the dominant
  // rendered state of both surfaces, not an edge case. `src.regime` itself (the raw sentinel) is
  // still passed into `computeSwingThesisHealth` below unchanged — that function's own
  // `thesisHealthUncalibrated()` guard needs to SEE the sentinel to correctly withhold the
  // aggregate score; only the value handed to the UI is suppressed here.
  const regimeForDisplay = isBangerOrigin ? null : (src.regime ?? null);
  // Ask Largo standing mandate (#4076): a committed row's WATCH-lane dossier state (setupState)
  // never survives the WATCH→COMMIT transition — src.setupState is structurally null for every
  // live SWING position, permanently withholding computeSwingThesisHealth's persistence pillar.
  // Once committed, entryTriggerUnderlyingPx/invalidationUnderlyingPx/liveSpot (live-plays.ts) give
  // the same three legs deriveSetupState needs, so derive it fresh here instead of trusting a value
  // that can never be populated for this row shape. WATCH rows are untouched (src.setupState already
  // carries a real dossier read there; liveSpot/entryTriggerUnderlyingPx are only wired for committed
  // rows today, so this branch is a no-op fallback to the existing behavior for them).
  const liveSetupState =
    working && src.liveSpot != null && src.entryTriggerUnderlyingPx != null
      ? deriveSetupState(
          { direction: src.direction },
          {
            price: src.liveSpot,
            triggerPx: src.entryTriggerUnderlyingPx,
            invalidationPx: src.invalidationUnderlyingPx ?? null,
          },
        )
      : src.setupState;
  // Same structural gap as setupState above, for the SIBLING pillar: `src.entryStatus` (the
  // WATCH-lane dossier's entry-execution stance) also never survives the WATCH→COMMIT transition —
  // HorizonPlay literals built from committed rows (live-plays.ts's `livePlaysFromOpenPositions`)
  // never set `entryStatus` at all, so it is always `undefined` for a live SWING position. Left
  // unfixed, `entryGeometryScore` (thesis-health.ts) always falls through to its "n/a" default label,
  // which BY ITSELF trips `thesisHealthUncalibrated()` — the check is an OR across pillars — so the
  // "Inputs not wired for committed positions" degrade kept firing on every committed play-brief even
  // after the persistence (setupState) and flow_corroboration (signalKinds) pillars were wired.
  // `deriveEntryState` needs only the same two legs `liveSetupState` above already has (direction,
  // live price, trigger price), so reuse them here rather than threading a third live-derived field
  // through live-plays.ts.
  const liveEntryStatus =
    working && src.liveSpot != null && src.entryTriggerUnderlyingPx != null
      ? deriveEntryState(src.direction, {
          price: src.liveSpot,
          triggerPx: src.entryTriggerUnderlyingPx,
        })
      : src.entryStatus;
  // Same peak-%-gain formula `peakDisplay` below uses (computed early here, not reused from there,
  // because `peakDisplay` isn't defined until after this call) — feeds ONLY the round-trip check
  // inside computeSwingThesisHealth (see `roundTripSinceCommit`'s doc comment, zerodte/thesis-
  // health.ts), never the pillar scoring itself.
  const peakPctForThesis =
    entry != null && fin(src.peakPremium) ? roundSignSafePct((src.peakPremium! / entry - 1) * 100, 1) : null;
  const thesisHealth = working
    ? computeSwingThesisHealth({
        direction: src.direction,
        status,
        setupState: liveSetupState,
        entryStatus: liveEntryStatus,
        factors: src.factors,
        regime: src.regime,
        signalKinds: src.signalKinds,
        thesisBreak: thesisBreakResolved,
        servingSection: src.servingSection,
        manageAction: src.manageAction,
        pnlPct: livePnl,
        peak: peakPctForThesis,
        dte: src.contract.dte,
        subLane: src.subLane,
        committedAtEt: src.committedAt ?? null,
        computedAtEt: formatComputedEt(Date.now()),
      })
    : null;
  const mgmtWithThesis = swingManagementVerdict(
    {
      exitModel: "SCALE_OUT",
      status,
      pnlPct: livePnl,
      recNote: undefined,
      thesisHealth,
      manageAction: src.manageAction ?? null,
    },
    src.reason || mgmt.recNote,
  );
  const preEntrySwingMgmt =
    entryVerdict != null
      ? {
          recommendation: entryVerdict.recommendation,
          recNote: entryVerdict.recNote,
        }
      : null;
  const flagPx = fin(src.flagUnderlyingPx);
  const watchTrack = status === "WATCH" || status === "SKIP";
  const trackPct = watchTrack
    ? watchUnderlyingTrackPct(src.direction, flagPx, src.liveSpot ?? null)
    : null;
  const peakDisplay =
    entry != null && fin(src.peakPremium)
      ? roundSignSafePct((src.peakPremium! / entry - 1) * 100, 1)
      : null;
  const troughDisplay =
    entry != null && fin(src.troughPremium)
      ? roundSignSafePct((src.troughPremium! / entry - 1) * 100, 1)
      : null;
  return {
    id: `${src.horizon}:${src.ticker.toUpperCase()}${src.positionId != null ? `:${src.positionId}` : ""}`,
    ticker: src.ticker.toUpperCase(),
    direction: src.direction,
    contract: `${src.contract.strike}${src.contract.right} · ${src.contract.dte}DTE`,
    score: Math.round(src.score),
    scoreWithheld: src.scoreWithheld,
    status,
    horizon: src.horizon,
    exitModel: "SCALE_OUT",
    exitPolicy,
    thesisHealth,
    manageAction: src.manageAction ?? null,
    manageReason: src.manageReason ?? null,
    manageReasonDetail: src.manageReasonDetail ?? null,
    manageEnforced: src.manageEnforced ?? null,
    rollCandidate: src.rollCandidate ?? null,
    underlyingExcursion: src.underlyingExcursion ?? null,
    // De-hardcoded (PR-12): the swing serving meta feeds the REAL factors/regime/thesis. Each falls back to
    // the exact pre-PR-12 literal ([] / null / {intact}) when the caller supplies nothing, so LEAPS and any
    // un-enriched caller render identically — the change is additive, never a regression to those lanes.
    factors: src.factors ?? [],
    entryPresentPillars: src.entryPresentPillars ?? null,
    archetypeNearTie: src.archetypeNearTie ?? null,
    topFlowProvenance: src.topFlowProvenance ?? null,
    gates: [],
    regime: regimeForDisplay,
    bangerOrigin: isBangerOrigin,
    thesisBreak: thesisBreakResolved,
    ...mgmtWithThesis,
    ...(preEntrySwingMgmt ?? {}),
    gateBlocks: entryVerdict?.gateBlocks ?? null,
    progress: mgmt.progress,
    entry,
    mark: markMid,
    pnlPct:
      status === "WATCH" || status === "SKIP"
        ? null
        : status === "CLOSED"
          ? fin(src.exitPnlPct)
          : livePnl ?? exec.pnl_pct,
    execMark: status === "WATCH" || status === "SKIP" || status === "CLOSED" ? null : exec.fill,
    execPnlPct: status === "WATCH" || status === "SKIP" || status === "CLOSED" ? null : exec.pnl_pct,
    // BUG FIX (Ask Largo standing mandate, 2026-10-25, live repro EXPE): `exec.fill`/`exec.pnl_pct`
    // above are null both for "no quote at all" and for a REAL two-sided book whose bid is a
    // confirmed $0.00 — `exec.bidConfirmedZero` (terminal-ladder.ts) is the only place that tells
    // the two apart, so it has to reach the play-brief narrative/rail layers the same gated way
    // execMark/execPnlPct do, or the distinction is computed here and then thrown away.
    execBidZero: status === "WATCH" || status === "SKIP" || status === "CLOSED" ? null : exec.bidConfirmedZero,
    occ: occPrefixed,
    markAsOf: src.markAsOf ?? null,
    markIsSync: src.markAsOf == null,
    trackPct,
    flagUnderlyingPx: flagPx,
    entryTriggerUnderlyingPx: fin(src.entryTriggerUnderlyingPx),
    invalidationUnderlyingPx: fin(src.invalidationUnderlyingPx),
    // BUG FIX (Ask Largo standing mandate, 2026-11-01, live repro PANW:67): this was read above
    // (`src.trimEnforcedBeforeClose === true`, the `exitPolicy` computation a few lines up) but
    // never actually forwarded onto the returned TerminalPlay — so every downstream consumer that
    // needs the raw fact itself (not just its one `exitPolicy.trim_levels[].fired` side-effect)
    // read `undefined` regardless of what the DB actually recorded. See TerminalPlay's own field
    // doc comment (types.ts) for the full live repro this silently broke.
    trimEnforcedBeforeClose: src.trimEnforcedBeforeClose ?? null,
    peak: peakDisplay,
    trough: troughDisplay,
    // FINDINGS 2026-08-06 (SEV-3, greeks never reached the desk): this was a hardcoded `null`, so the
    // SWING/LEAPS greek strip could never render anything — not even the `delta` the payload has always
    // carried. Built from the contract now, each field independently null-safe, and null ONLY when the
    // contract itself carries no greek at all so the strip stays honestly absent rather than all-"—".
    // NOTE: PlayTerminal additionally blanks the strip when the row has no live mark (`greeksOff`), so a
    // pre-entry candidate still shows nothing — this only lights up rows with a real live quote.
    greeks: greeksFromContract(src.contract),
    liquidity: liquidityFromContract(src.contract),
    archetype: src.archetype ?? null,
    subLane: src.subLane ?? null,
    setupState: src.setupState ?? null,
    entryStatus: src.entryStatus ?? null,
    servingSection: src.servingSection ?? null,
    aboveFloor,
    swingEntryAction,
    watchEntryExpired,
    entryDeadline: swingEnterability?.deadlineIso ?? null,
    detectedAt: src.firstSeenAt ?? null,
    firstFlaggedAt: src.committedAt ?? null,
    committedAt: src.committedAt ?? null,
    discoveryOrigin:
      Array.isArray(src.signalKinds) && src.signalKinds.length > 0 ? src.signalKinds : null,
    closedReason: src.closedReason ?? null,
    exitAt: src.exitAt ?? null,
    exitPnlPct: fin(src.exitPnlPct),
    // Honestly omitted, not computed: `HorizonDeckSource` (SWING/LEAPS) carries no pinned
    // tier/conviction field, unlike the 0DTE (line ~542, `src.tier?.tier`) and Legacy (line
    // ~1228, `src.tier?.tier ?? src.conviction`) adapters in this same file, which both source
    // `tierLabel` from a real pinned tier. This call site used to fall back to
    // `convictionFromScore` — the exact score->letter mapping `nighthawk-tiers.ts`'s own header
    // comment documents as an empirically INVERTED ranking for the overnight product it was
    // built for (A+ >=70 scored 0 wins/1 loss; B 40-54 scored +2.99% avg, the best performer).
    // Borrowing Legacy's calibration onto swing's own, differently-shaped score distribution
    // was never validated — and swing's own `swing-score-calibration.mjs` (PR #4716, first live
    // run, 31-chain population) independently found swing's score is ALSO "SPREAD WITHOUT
    // ORDER" against real outcomes (middle band 49-57 outperformed every high band 60-86).
    // Displaying a confident A+/A/B/C letter grade computed from a score this lane's own tooling
    // has already shown doesn't reliably rank outcomes is fabricated certainty, not signal —
    // the same Largo product contract principle (`docs/audit/LARGO-PRODUCT-CONTRACT.md`, C6:
    // "confidence must be omitted when a product cannot calibrate it") already governs the Ask
    // Largo brief. `tierLabel: null` is an existing, already-tested state (see the Legacy
    // adapter's own "missing conviction -> tierLabel null" test) — no UI change needed, this
    // just stops asserting a real quality signal the SWING/LEAPS lane has no calibrated tier
    // engine to back.
    tierLabel: null,
    sectorLeadershipFacts: src.sectorLeadershipFacts ?? null,
    // Pinned Cortex evidence from entry_context.cortex — parsed structurally, honestly null
    // when absent (pre-commit candidate, pre-wire-in row, or a malformed/foreign blob).
    cortex: readCortexView(src.cortex ?? null),
    // Pinned book-risk budget verdict from entry_context.budget_verdict — parsed structurally,
    // honestly null when absent (pre-commit candidate, pre-this-fix historical row, or a
    // malformed/foreign blob). Ask Largo standing mandate, 2026-10-26, #4076 comment 6410025245.
    budgetVerdict: parseBudgetVerdictStamp(src.budgetVerdict ?? null),
    // Pinned commit-batch lane rank from entry_context.lane_rank_at_commit — parsed structurally,
    // honestly null when absent (pre-commit candidate, pre-this-fix historical row, a shadow
    // position, or a malformed/foreign blob). Largo product-contract C10 — historical context.
    laneRankAtCommit: parseLaneRankAtCommit(src.laneRankAtCommit ?? null),
  };
}

// ── Legacy (evening edition) ──────────────────────────────────────────────────────────

export interface EditionDeckSource {
  ticker: string;
  direction?: string;
  rank?: number;
  score?: number;
  factor_breakdown?: Record<string, number> | null;
  // Enriched fields — the edition carries all of these; previously discarded.
  conviction?: string | null;
  thesis?: string | null;
  key_signal?: string | null;
  entry_range?: string | null;
  target?: string | null;
  stop?: string | null;
  options_play?: string | null;
  entry_premium?: number | null;
  risk_note?: string | null;
  exit_style?: string | null;
  iv_rank?: number | null;
  rr_ratio?: number | null;
  target_atr_multiple?: number | null;
  flow_streak_days?: number | null;
  gate_promoted?: boolean | null;
  gate_warnings?: string[] | null;
  pulled?: boolean | null;
  pulled_reason?: string | null;
  confirming_signals?: number | null;
  earnings_risk?: boolean | null;
  entry_cost_per_contract?: number | null;
  premium_cap_ok?: boolean | null;
  sector?: string | null;
  /** Pinned tier assignment from publish-context (tier engine output). The `factors` array
   *  explains WHY the tier was assigned — present on editions built after PR-N7. */
  tier?: { tier: string; factors: NighthawkTierFactor[] } | null;
  // Morning confirmation overlay (merged by the container).
  morning_status?: "CONFIRMED" | "DEGRADED" | "INVALIDATED" | "UNVERIFIED" | null;
  morning_reason?: string | null;
  /** True once this CONFIRMED ticker was actually promoted into the Swing serving snapshot
   *  (per-ticker outcome of promoteLegacyConfirmedToSwing — promotion can fail per-name even
   *  when the morning-confirm status is CONFIRMED, e.g. "no chain rows"). */
  swing_promoted?: boolean | null;
  /** Edition publish instant — WATCH "Published" clock. */
  published_at?: string | null;
  /** Morning confirm snapshot instant — OPEN "Confirmed" clock when verified. */
  confirmed_at?: string | null;
  play_type?: "stock" | "index" | "etf" | null;
}

/** Parse a dollar-level string ("$205", "$205.50") to a numeric value. Used for target/stop
 *  levels in Legacy plays so the terminal can show stock-price progress toward them. */
export function parseLevelNum(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.match(/[\d.]+/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Parse the edition's "entry_range" string ("$192.50 – $195.00") into a representative
 *  midpoint entry price. Handles "$X", "$X – $Y", "$X-$Y" formats. */
function parseEntryMid(range: string | null | undefined): number | null {
  if (!range) return null;
  const nums = (range.match(/[\d.]+/g) ?? []).map(Number).filter(Number.isFinite);
  if (nums.length === 0) return null;
  if (nums.length === 1) return nums[0];
  return (nums[0] + nums[nums.length - 1]) / 2;
}

export function terminalPlayFromEdition(src: EditionDeckSource): TerminalPlay {
  const factors: DeckFactor[] = Object.entries(src.factor_breakdown ?? {})
    .filter(([, v]) => typeof v === "number" && v !== 0)
    .map(([k, v]) => ({ label: FB_LABELS[k] ?? k, points: v as number }));

  // IV rank, R:R, flow streak, and confirming count are edition metadata — NOT scored factor
  // points. They render in the P&L/thesis panels (rrRatio, ivRank, confluence) instead of the
  // "Why this play was picked" bar chart, which would mislabel them as additive score pillars.

  const direction = asDir(src.direction);
  const entryMid = parseEntryMid(src.entry_range);
  const pulled = src.pulled === true;

  // Morning confirmation drives the status + regime display.
  const ms = src.morning_status;
  const status: DeckStatus =
    ms === "INVALIDATED" || pulled ? "SKIP"
    : ms === "CONFIRMED" ? "OPEN"
    : "WATCH";
  const regime = ms
    ? ms === "CONFIRMED"
      ? "pre-market CONFIRMED"
      : ms === "DEGRADED"
        ? "pre-market DEGRADED"
        : ms === "INVALIDATED"
          ? "INVALIDATED — pulled"
          : ms === "UNVERIFIED"
            ? "pre-market unverified"
            : "pre-market pending"
    : "morning confirm pending";

  // Build contract label from real options_play data when available.
  //
  // options_play is built by formatOptionsPlay() (deterministic-edition.ts) and deliberately LEADS
  // WITH THE TICKER — "MSFT $500 CALL @ $3.33 — Aug 10" — because it is also used standalone in the
  // briefing panel, the AI format contract and gex-heatmap, where the symbol has to be present.
  // Every deck surface, though, renders `ticker` in its own element right beside this label
  // (CommandDeck's .nh-deck-tk + .nh-deck-sub, PlayTerminal's header), so passing it through
  // verbatim printed the symbol twice: "MSFT MSFT $500 CALL @ $3.33 — Aug 10".
  //
  // Stripped here rather than in formatOptionsPlay() because the duplication is a property of the
  // deck's two-element layout, not of the string — the other consumers still need the prefix.
  const contractLabel = src.options_play
    ? stripLeadingTicker(`${src.options_play}`.replace(/\s+/g, " ").trim(), src.ticker)
    : `Rank ${src.rank ?? "?"} · next session`;

  // Gate warnings surface as gates (red/amber chips) in the terminal.
  const gates: Array<{ label: string; ok: boolean }> = [];
  if (src.gate_promoted && src.gate_warnings?.length) {
    for (const w of src.gate_warnings) {
      gates.push({ label: w, ok: false });
    }
  }
  if (src.earnings_risk) {
    gates.push({ label: "EARNINGS RISK", ok: false });
  }
  if (src.premium_cap_ok === false) {
    gates.push({ label: "PREMIUM HIGH", ok: false });
  }

  // Thesis break from morning confirmation — risk_note enriches the warn/intact note.
  // CONFIRMED overrides risk_note — a morning confirmation means the thesis held.
  // NOTE: ms === "INVALIDATED" is checked BEFORE the generic `pulled` branch — INVALIDATED always
  // engages the one-way `pulled` latch (morning-verdict-persist.ts), so checking `pulled` first
  // would shadow the INVALIDATED-specific copy with the generic pulled_reason fallback on every
  // INVALIDATED play. A severe-DEGRADED pull (pulled=true, ms !== "INVALIDATED") is a different
  // root cause and correctly keeps its own pulled_reason text via the branch below.
  const thesisBreak: { level: ThesisLevel; note?: string } =
    ms === "INVALIDATED"
      ? {
          level: "break",
          note: `The play has been invalidated at pre-market screening${src.morning_reason ? ` — ${src.morning_reason}` : ""}`,
        }
    : pulled ? { level: "break", note: src.pulled_reason ?? "play invalidated and pulled" }
    : ms === "DEGRADED" ? { level: "warn", note: src.morning_reason ?? (src.risk_note ?? "pre-market conditions degraded") }
    : ms === "UNVERIFIED" ? { level: "unknown", note: src.morning_reason ?? "morning confirm has not run yet" }
    : ms === "CONFIRMED" ? { level: "intact" }
    : src.risk_note ? { level: "warn", note: src.risk_note }
    : ms == null ? { level: "unknown", note: "morning confirm pending" }
    : { level: "intact" };

  // Build the recNote — key_signal enriches the thesis narrative.
  const keySignalLine = src.key_signal ? ` Key signal: ${src.key_signal}` : "";
  const recNote = ms === "INVALIDATED"
    ? `The play has been invalidated at pre-market screening${src.morning_reason ? ` — ${src.morning_reason}` : ""}.`
    : pulled
      ? `PULLED — ${src.pulled_reason ?? "thesis invalidated pre-market"}`
      : ms === "DEGRADED"
        ? `DEGRADED — ${src.morning_reason ?? "conditions shifted; validate before entry"}`
        : ms === "CONFIRMED"
          ? src.swing_promoted
            ? `Pre-market confirmed — the play is still active and moved to Swings Open.${keySignalLine}`
            : `Pre-market confirmed — thesis intact, entry levels hold.${keySignalLine}`
          : src.thesis
            ? `${src.thesis}${keySignalLine}`
            : `Evening edition — pre-market confirm posts before the open.${keySignalLine}`;

  // Score: a missing score renders as 0 in the terminal (the score display always shows a number),
  // but an absent score is different from a real 0.
  const rawScore = fin(src.score);

  // Confluence: the edition's confirming_signals count maps directly to the terminal's confluence
  // badge — same semantic (independent confirmations backing the setup).
  const confluence = src.confirming_signals != null && src.confirming_signals > 0
    ? src.confirming_signals : null;

  // Discovery origin: only data-grounded badges — flow_streak_days is real pipeline
  // data. Regex-inferred BREAKOUT/CATALYST/SWEEP from free-text key_signal was removed
  // because it fabricated provenance from prose never designed to encode taxonomy.
  const discoveryOrigin: string[] = [];
  if (src.flow_streak_days != null && src.flow_streak_days > 0) discoveryOrigin.push("FLOW");

  // "Why now" trigger: grounded in flow data only. The key_signal text is shown as-is
  // in the thesis panel — no need to re-derive taxonomy from it.
  let whyNow: WhyNow | null = null;
  if (src.flow_streak_days != null && src.flow_streak_days > 0 && src.key_signal) {
    whyNow = { reason: "accumulation" as WhyNowReason, label: src.key_signal };
  }

  return {
    id: `LEGACY:${src.ticker}`,
    ticker: src.ticker.toUpperCase(),
    direction,
    contract: contractLabel,
    // Anchor OCC year-inference on the edition's own publish instant, not real wall-clock now —
    // the Legacy calendar strip lets a member reopen an edition up to 14 trading days old, and
    // re-resolving an already-expired play's bare "Mon DD" label against real "now" rolls it a
    // full year forward (see resolveLegacyPlayOcc's own doc comment + option-contract-parse.ts).
    occ: resolveLegacyPlayOcc(src.ticker, src.options_play ?? null, publishedAtRef(src.published_at)),
    rank: src.rank ?? null,
    score: rawScore != null ? Math.round(rawScore) : 0,
    status,
    horizon: "LEGACY",
    exitModel: src.exit_style === "scale_out" ? "SCALE_OUT" : "PLAN",
    factors,
    gates,
    regime,
    thesisBreak,
    swingPromoted: src.swing_promoted === true,
    tierLabel: src.tier?.tier ?? src.conviction ?? null,
    tierFactors: src.tier?.factors ?? null,
    recommendation: pulled || ms === "INVALIDATED" ? "SELL" : ms === "CONFIRMED" ? "BUY" : "HOLD",
    recNote,
    progress: null,
    // Stock entry mid drives P&L overlay (overlayLegacyQuotes) — option premium stays separate.
    entry: entryMid ?? fin(src.entry_premium),
    mark: null,
    pnlPct: null,
    greeks: null,
    entryRange: src.entry_range ?? null,
    targetLevel: src.target ?? null,
    stopLevel: src.stop ?? null,
    thesis: src.thesis ?? null,
    keySignal: src.key_signal ?? null,
    optionsPlay: src.options_play ?? null,
    rrRatio: fin(src.rr_ratio),
    targetAtrMultiple: fin(src.target_atr_multiple),
    ivRank: fin(src.iv_rank),
    entryCostPerContract: fin(src.entry_premium) ?? fin(src.entry_cost_per_contract),
    premiumCapOk: src.premium_cap_ok ?? null,
    sector: src.sector?.toLowerCase() ?? null,
    morningStatus: ms ?? null,
    pulled: pulled || ms === "INVALIDATED",
    confluence,
    discoveryOrigin: discoveryOrigin.length > 0 ? discoveryOrigin : undefined,
    whyNow: whyNow ?? undefined,
    detectedAt:
      typeof src.published_at === "string" && src.published_at.length > 0 ? src.published_at : null,
    firstFlaggedAt:
      ms === "CONFIRMED" && typeof src.confirmed_at === "string" && src.confirmed_at.length > 0
        ? src.confirmed_at
        : null,
    playType: src.play_type ?? null,
    flowStreakDays: src.flow_streak_days ?? null,
    gatePromoted: src.gate_promoted === true,
    riskNote: src.risk_note ?? null,
    pulledReason: src.pulled_reason ?? null,
    morningReason: src.morning_reason ?? null,
  };
}

/** Map a graded CLOSED swing ledger row onto TerminalPlay (CLOSED tab parity). */
export function terminalPlayFromClosedSwing(src: SwingClosedDeckSource): TerminalPlay {
  return terminalPlayFromHorizon({
    ticker: src.ticker,
    direction: src.direction,
    horizon: src.horizon,
    score: src.score,
    // See SwingClosedDeckSource.scoreWithheld's doc comment (closed-plays.ts) — without this,
    // terminalPlayFromHorizon's own scoreWithheld forward (below) always received `undefined` for
    // a CLOSED swing play, so a rolled chain's fabricated `score:0` reached TerminalPlay/the UI
    // with no honest-absence flag at all (live repro: AMZN root-44/terminal-48, AAPL
    // root-37/terminal-40, 2026-10-16).
    scoreWithheld: src.scoreWithheld,
    status: src.status,
    reason: src.reason,
    contract: src.contract,
    archetype: src.archetype ?? null,
    subLane: src.subLane ?? null,
    entryPresentPillars: src.entryPresentPillars ?? null,
    archetypeNearTie: src.archetypeNearTie ?? null,
    topFlowProvenance: src.topFlowProvenance ?? null,
    // underlyingExcursion (manage-sync.ts's signedExcursionPct) is a LIVE per-tick management read
    // (swing_position_snapshots.running_mfe/mae) — a CLOSED chain has no ongoing management tick,
    // so SwingClosedDeckSource deliberately carries no such field; TerminalPlay's own field stays
    // honestly null here rather than pretending a closed position still has one.
    firstSeenAt: src.firstSeenAt ?? null,
    committedAt: src.committedAt ?? null,
    entryPremium: src.entryPremium ?? null,
    peakPremium: src.peakPremium ?? null,
    troughPremium: src.troughPremium ?? null,
    occ: src.occ ?? null,
    positionId: src.positionId,
    exitAt: src.exitAt ?? null,
    exitPnlPct: src.exitPnlPct ?? null,
    closedReason: src.closedReason ?? null,
    cortex: src.cortex ?? null,
    budgetVerdict: src.budgetVerdict ?? null,
    laneRankAtCommit: src.laneRankAtCommit ?? null,
    entryTriggerUnderlyingPx: src.entryTriggerUnderlyingPx ?? null,
    invalidationUnderlyingPx: src.invalidationUnderlyingPx ?? null,
    trimEnforcedBeforeClose: src.trimEnforcedBeforeClose ?? null,
  });
}
