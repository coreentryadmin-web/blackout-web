// Contract plan for a 0DTE find — the "at what premium do I enter, when do I exit"
// layer. Everything here is derived from REAL observed numbers (what the flow
// actually paid, the contract's live quote, chart structure already computed) plus
// FIXED risk rules — never a predicted price. Pure functions only (unit-testable,
// dependency-free leaf); the scan does the fetching.
//
// The plan is also what the ledger GRADES: after the session, the option's own
// minute bars decide whether the printed plan doubled, stopped, or timed out —
// so the board's "plays" carry a measured track record, same standard as the
// engines. Honesty rule: a plan prints only when a real quote or real fill
// exists; missing data → no plan, never a guess.

const PLAN_RULES_DEFAULT = {
  /** Cut the position when premium loses half its entry value. */
  stop_pct: -50,
  /** Take (at least a trim) when premium doubles. */
  target_pct: 100,
  /** Hard time stop — flat by 15:50 ET (10 min before cash close). */
  time_stop_et_minutes: 15 * 60 + 50,
} as const;

/** Configurable stops/scaling (2026-10-20, member audit directive: "make stops and scaling
 *  configurable"). `ZERODTE_STOP_PCT`/`ZERODTE_TARGET_PCT` override the member-facing hard
 *  stop/target, SAME convention as `ZERODTE_CHASE_PCT`/`ZERODTE_DIRECTIONAL_LATE_CUTOFF_MINUTES`
 *  below — a validated env var overrides the default, an absent/invalid one falls back to the
 *  exact pre-existing constant, so "keep existing hard stops and member-facing behavior
 *  unchanged" (the standing instruction) holds for every deployment that doesn't explicitly set
 *  one of these. Bounded to the only values that make sense for a long-premium stop/target:
 *  stop_pct must be negative (a "stop" that isn't a loss limit is not a stop), target_pct must
 *  be positive. `time_stop_et_minutes` is NOT made configurable here — it's a session-structure
 *  boundary (cash-close proximity), not a risk-sizing knob, and already has its own override
 *  path (ZERODTE_DIRECTIONAL_LATE_CUTOFF_MINUTES governs the adjacent NEW-COMMIT cutoff; the
 *  EXIT time-stop staying fixed to the real close is deliberate). */
export function envOverridePct(envVar: string, fallback: number, mustBeNegative: boolean): number {
  const raw = process.env[envVar]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 0) return fallback;
  if (mustBeNegative ? n > 0 : n < 0) return fallback; // wrong sign — never silently flip intent
  return n;
}
export const PLAN_RULES = {
  stop_pct: envOverridePct("ZERODTE_STOP_PCT", PLAN_RULES_DEFAULT.stop_pct, true),
  target_pct: envOverridePct("ZERODTE_TARGET_PCT", PLAN_RULES_DEFAULT.target_pct, false),
  time_stop_et_minutes: PLAN_RULES_DEFAULT.time_stop_et_minutes,
} as const;

/** `PLAN_RULES.time_stop_et_minutes` as "H:MM" ET, for prose that quotes the hard-exit
 *  time — derive from here, never hardcode the string. A hardcoded "15:30" copy of this
 *  (stale since the time stop moved to 15:50) shipped on the public methodology page, the
 *  0DTE Command FAQ, and five Learn-article passages, all contradicting the actual engine
 *  and each other — see FINDINGS 2026-09-02. */
export const PLAN_RULES_TIME_STOP_ET_LABEL = `${Math.floor(PLAN_RULES.time_stop_et_minutes / 60)}:${String(
  PLAN_RULES.time_stop_et_minutes % 60
).padStart(2, "0")}`;

/** No NEW 0DTE plays of ANY kind (including condor) after 15:30 ET — persist-layer backstop,
 *  discovery-layer condor-fresh-eligibility boundary (scan.ts), and directional commit cutoff
 *  (G-14 / confluence ENTRY_CUTOFF). Operator may tighten via
 *  ZERODTE_DIRECTIONAL_LATE_CUTOFF_MINUTES (ET minutes since midnight). */
export const NEW_PLAY_CUTOFF_ET_MINUTES = 15 * 60 + 30;

/** No NEW DIRECTIONAL 0DTE commits after 15:30 ET — gate G-14 (gates.ts) + confluence
 *  ENTRY_CUTOFF_ET_MINUTES. Aligned with NEW_PLAY_CUTOFF_ET_MINUTES and the board copy
 *  ("new plays 10:00–3:30 ET"). The 14:00 hard stop (2026-09-01) was reverted 2026-09-04:
 *  operator intent is to trade the full RTH commit window and tune quality via gates/score
 *  rather than forfeit the 14:00–15:30 power hour — late-bucket outcomes stay in calibration. */
export const DIRECTIONAL_LATE_CUTOFF_ET_MINUTES = ((): number => {
  const raw = process.env.ZERODTE_DIRECTIONAL_LATE_CUTOFF_MINUTES?.trim();
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return NEW_PLAY_CUTOFF_ET_MINUTES;
})();

/** Human ET label for the hard exit (derived from PLAN_RULES). */
export function zerodteTimeStopEtLabel(): string {
  const m = PLAN_RULES.time_stop_et_minutes;
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${h}:${String(min).padStart(2, "0")}`;
}

// 55 not 35: 0DTE ATM options have extreme gamma — a 0.2% underlying move can
// swing the option premium 30-50%, so 35% sat inside normal intraday noise and
// blocked high-quality setups (2026-07-27: SPXW score-77 triple-confirmed blocked
// at 54%). The achievability floor (resolveLedgerEntryPremium) already handles
// grading honesty by flooring at the flag-time mark, so this guard only needs to
// catch genuinely "already happened" moves, not routine 0DTE gamma swings.
const CHASE_PCT_DEFAULT = 55;
/** G-9 plan_illiquid spread cap (% of mark). Amplify sessions may widen via regime-commit-relief. */
export const PLAN_ILLIQUID_SPREAD_PCT = 15;
export const CHASE_PCT = (() => {
  const raw = process.env.ZERODTE_CHASE_PCT?.trim();
  if (!raw) return CHASE_PCT_DEFAULT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : CHASE_PCT_DEFAULT;
})();

// ── WS-04 · Malformed-quote validation (fail-closed) ──────────────────────────────
// The legacy liquidity test was PERCENT-SPREAD ONLY: spread_pct=(ask−bid)/mark*100,
// illiquid=spread_pct>15. That check fails OPEN on every malformed book because the
// percentage lands in a "convenient" direction:
//   • zero/null bid  → spread_pct is null → `illiquid = spread_pct != null && …` is false → PASSES
//   • crossed (bid>ask) → NEGATIVE spread_pct → −x > 15 is false → PASSES
//   • locked (bid==ask) → spread_pct === 0 → 0 > 15 is false → PASSES
// A malformed quote must never be treated as tradeable, so these predicates are
// EXPLICIT and fail CLOSED (a missing/degenerate input BLOCKS, it never waves through).
// This is strictly ADDITIVE to the existing 15% illiquid check (kept as-is below).

/** Why a contract's live quote is not committable. `null` = quote is valid.
 *  Distinct, additive to the plan_illiquid/plan_no_quote taxonomy. Back-compat:
 *  the field is optional on ContractPlan so historical/hand-built plans that omit
 *  it read as "no explicit invalidity" (the legacy illiquid/no_quote checks still
 *  govern them).
 *
 * SCOPE (G-9/G-21 split, 2026-09-09 — operator-approved CTO gate-architecture review):
 * this type owns ONLY quote-INTEGRITY defects — is the book itself a real, sane,
 * fresh two-sided market. `thin_size` (a resting-size/depth concern, not an integrity
 * one) moved OUT to {@link ContractLiquidityInvalidReason} / {@link evaluateContractLiquidity}
 * (G-21) — a book can be perfectly well-formed (real bid, real ask, in-band mark) and
 * still be too THIN to fill without moving the market, which is a distinct failure
 * mode from a crossed/locked/malformed book. Conflating the two under one reason type
 * made it impossible for gates.ts to surface genuinely distinct gate codes for "this
 * quote is broken" vs "this quote is real but too shallow". */
export type QuoteInvalidReason =
  | "zero_bid" // bid ≤ 0 / null, or a missing/zero ask (a one-sided, non-committable book)
  | "crossed" // bid > ask — an impossible/erroneous book
  | "locked" // bid == ask — a zero-width book (no real two-sided market)
  | "mark_out_of_band" // mark sits outside [bid, ask] — malformed/stale print
  | "wide_dollars" // absolute ask−bid spread over the dollar cap (backstop to the % check)
  | "stale" // quote age beyond the freshness bound (only when a timestamp is available)
  | null;

/** Ticker-class bucket for the per-class liquidity floor (G-21 recalibration, 2026-09-09).
 *  Deliberately just two buckets, computed by the CALLER (scan.ts already has gates.ts's
 *  `INDEX_ETF_TICKERS` in scope) rather than re-imported here: plan.ts is the pure/dependency-
 *  free leaf module (see file header) and gates.ts already imports FROM plan.ts, so plan.ts
 *  importing gates.ts back would be circular. `"index_etf"` = SPX/SPXW + INDEX_ETF_TICKERS
 *  (SPY/QQQ/IWM/DIA) — the deepest, most continuously-quoted options markets that exist;
 *  `"single"` = everything else. Omitted → the legacy uniform floor (back-compat). */
export type LiquidityTickerClass = "index_etf" | "single";

/** Fail-closed quote-INTEGRITY bounds (G-9). Numeric bounds are NEW (the % check had none).
 *  Tunable — a TRADES change, so conservative defaults that reject only the clearly
 *  malformed / untradeable, never a legitimate 0DTE book. See {@link CONTRACT_LIQUIDITY}
 *  for the separate depth/liquidity bounds (G-21). */
export const QUOTE_VALIDITY = {
  /** Absolute bid/ask spread cap ($). Backstop to spread_pct>15: a proportionally
   *  OK but absolutely huge spread (e.g. $14 on a $100 premium = 14% < 15% → passes
   *  the % test) is still an untradeable exit tax on a 0DTE scalp. */
  max_spread_dollars: 5.0,
  /** Max quote age (ms) before a book is stale. ONLY enforced when a real quote
   *  age is supplied on the plan input. The 0DTE scan plumbs observation age
   *  (OptionSnapshot.observedAtMs from the live fetch / cache write — preferred over
   *  last_quote.last_updated, which often stamps prior close on an otherwise live NBBO).
   *  Absence of age leaves the bound dormant (absence is not staleness). */
  max_quote_age_ms: 60_000,
} as const;

/**
 * WS-04 quote-INTEGRITY verdict (G-9) — a pure predicate over a contract's live quote.
 * Returns the FIRST failing reason (checked most-degenerate-first) or null when the
 * quote is valid. Fail-closed: a null/zero/degenerate input yields a reason (BLOCK),
 * never null (pass). `quoteAgeMs` is conditional — only enforced when actually supplied
 * by the provider (see the field doc on QUOTE_VALIDITY). Depth/size checks (thin_size,
 * no_volume_or_oi) live in {@link evaluateContractLiquidity} (G-21) — this function no
 * longer takes bidSize/askSize; a caller that still passes them is a compile error, not
 * a silent no-op, so the split can't regress unnoticed.
 */
export function evaluateQuoteValidity(input: {
  bid: number | null;
  ask: number | null;
  mark: number | null;
  quoteAgeMs?: number | null;
}): QuoteInvalidReason {
  const { bid, ask, mark, quoteAgeMs } = input;
  // A committable book needs a real two-sided quote. A null/≤0 side is where the
  // percent-spread check silently computed null and read null as "liquid" — the
  // core loophole. Here it BLOCKS.
  if (bid == null || !(bid > 0)) return "zero_bid";
  if (ask == null || !(ask > 0)) return "zero_bid";
  // Crossed (negative %) and locked (0 %) both slipped under `> 15`. Explicit now.
  if (ask < bid) return "crossed";
  if (ask === bid) return "locked";
  // The mark must sit inside the book it was derived from; a mark outside [bid,ask]
  // is a malformed or stale midpoint that would grade/enter off a phantom price.
  if (mark == null || mark < bid || mark > ask) return "mark_out_of_band";
  // Absolute-dollar backstop (the % check alone can pass an absolutely huge spread).
  if (ask - bid > QUOTE_VALIDITY.max_spread_dollars) return "wide_dollars";
  // Conditional: quote age, only when a timestamp/age is available.
  if (quoteAgeMs != null && quoteAgeMs > QUOTE_VALIDITY.max_quote_age_ms) return "stale";
  return null;
}

/** G-21 — why a contract's DEPTH is not committable, distinct from quote integrity (G-9,
 *  above). `null` = liquidity is adequate (or the inputs needed to judge it were never
 *  supplied — this predicate is conditional-on-availability throughout, same discipline
 *  as G-9's quoteAgeMs: absence is not proof of illiquidity). */
export type ContractLiquidityInvalidReason =
  | "thin_size" // resting bid/ask size below the floor (only when the provider reports size)
  | "no_volume_or_oi" // BOTH day volume and open interest read zero/absent (only when both were actually supplied)
  | null;

/** Fail-closed contract-LIQUIDITY/depth bounds (G-21). Distinct constant from
 *  QUOTE_VALIDITY (G-9) — these gate DEPTH, not book integrity. */
export const CONTRACT_LIQUIDITY = {
  /** Minimum resting quote size (contracts) on BOTH sides. ONLY enforced when the
   *  provider actually reports size (bidSize/askSize non-null) — absent size is not
   *  proof of illiquidity, so it does not fail closed here (the one conditional-on-
   *  availability predicate, same rule as quote age). LEGACY/back-compat default (used
   *  only when the caller omits `tickerClass`) — see `min_quote_size_by_class` below for
   *  the recalibrated, class-differentiated floors this gate now actually enforces. */
  min_quote_size: 1,
  /**
   * Per-class recalibration (2026-09-09) — MEASURED, not guessed. `min_quote_size: 1` above
   * accepted a SINGLE resting contract on each side as "liquid enough" for every ticker
   * alike — SPX and an obscure single name held to the identical bar. Measured real
   * near-the-money (±5% of spot) 0DTE/nearest-expiry option-chain snapshots via
   * `scripts/audit/zerodte-contract-liquidity-measure.mjs` on 2026-09-09 (session closed,
   * ~10pm ET — see caveat below), SPX/SPY/QQQ + NVDA/TSLA/AAPL:
   *   ask_size  INDEX(SPX)  p10=1  p25=6   median=15.5   (n=294)
   *   ask_size  ETF(SPY/QQQ) p10=2 p25=3-3.75 median=85-98.5 (n=154,144)
   *   ask_size  SINGLE(NVDA/TSLA/AAPL) p10=2.7-6.3 min=1(NVDA) median=9.5-39 (n=18,28,24)
   *   bid_size  SINGLE min=1 (zero NEVER observed) vs INDEX/ETF ~49% zero-bid-size even ATM
   * The bid_size split above is why INDEX/ETF get a floor CLOSE to (not far past) 1 rather
   * than a floor tuned off their own bid_size percentiles: that ~49% zero-bid-size figure was
   * measured ~2 hours after the 4pm ET close (last-quote-of-session artifact — market makers
   * routinely pull resting bid size after the bell while ask often still shows a stale
   * quote), NOT during RTH, so it is very likely a post-close artifact rather than a true
   * RTH liquidity signal — tuning a floor off it risks blocking real RTH commits, a
   * correctness regression strictly worse than the toothless floor this replaces. The chosen
   * floors below are therefore a MODEST, evidence-anchored tightening (median depth for
   * INDEX/ETF is 15.5-98.5, so asking for 3 is trivial relative to normal depth) rather than
   * an aggressive one tuned to this snapshot's contaminated tail — re-run the same script
   * during RTH to sharpen further (see the staged finding for the exact command).
   *   index_etf: SPX/SPXW + SPY/QQQ/IWM/DIA — the deepest, most liquid options markets that
   *     exist; a resting size of 1-2 there is anomalous, not merely thin.
   *   single: every other ticker — measured naturally thinner (ask p10 as low as 1.4), so
   *     held to a smaller floor to avoid over-rejecting genuinely thin-but-real single-name
   *     books the way a shared index-grade floor would.
   */
  min_quote_size_by_class: {
    index_etf: 3,
    single: 2,
  } as const,
  /** Minimum of (day volume, open interest) — a contract with real depth has SOME
   *  trading history or standing interest; a strike with BOTH at zero on the same
   *  snapshot is a listed-but-dead contract (no real market to fill against), even
   *  if its quote happens to look well-formed. ONLY enforced when BOTH fields were
   *  actually supplied (non-null) — a provider that doesn't report one of them is not
   *  proof of illiquidity either. The 2026-09-09 measurement (see min_quote_size_by_class's
   *  comment) found ZERO real near-the-money contracts hitting both-zero across 447 measured
   *  rows, so a floor of 1 (i.e. "both literally zero") is a rare, unambiguous dead-contract
   *  catch, not a lever that trims a meaningful slice of real plays. */
  min_volume_or_oi: 1,
} as const;

/** Resolve the enforced min-quote-size floor for `evaluateContractLiquidity` (G-21).
 *  `tickerClass` omitted (back-compat) → the legacy uniform `CONTRACT_LIQUIDITY.min_quote_size`. */
export function minQuoteSizeForClass(tickerClass?: LiquidityTickerClass): number {
  if (tickerClass == null) return CONTRACT_LIQUIDITY.min_quote_size;
  return CONTRACT_LIQUIDITY.min_quote_size_by_class[tickerClass];
}

/**
 * G-21 contract-liquidity verdict — a pure predicate, SIBLING to evaluateQuoteValidity
 * (G-9), not a branch of it. Checks resting size and day-volume/open-interest depth —
 * concerns a well-formed, in-band quote can still fail. Conditional-on-availability
 * throughout: a field the provider didn't report is never treated as proof of thinness.
 */
export function evaluateContractLiquidity(input: {
  bidSize?: number | null;
  askSize?: number | null;
  openInterest?: number | null;
  dayVolume?: number | null;
  /** Bucket for the per-class min-quote-size floor. Omitted → legacy uniform floor. */
  tickerClass?: LiquidityTickerClass;
}): ContractLiquidityInvalidReason {
  const { bidSize, askSize, openInterest, dayVolume } = input;
  const minQuoteSize = minQuoteSizeForClass(input.tickerClass);
  if (
    bidSize != null &&
    askSize != null &&
    (bidSize < minQuoteSize || askSize < minQuoteSize)
  ) {
    return "thin_size";
  }
  if (
    openInterest != null &&
    dayVolume != null &&
    openInterest < CONTRACT_LIQUIDITY.min_volume_or_oi &&
    dayVolume < CONTRACT_LIQUIDITY.min_volume_or_oi
  ) {
    return "no_volume_or_oi";
  }
  return null;
}

export type EntryStatus =
  | "IN_RANGE" // mark at/below the flow's fill (or within tolerance) — enterable
  | "MOVED" // premium already ran ≥CHASE_PCT past the flow's fill — skip, don't chase
  | "CHEAPER" // quoted BELOW what the flow paid — better entry than the smart money got
  | "NO_QUOTE"; // no live quote — evidence only, no plan

/** A contract's real greeks at plan time (OptionSnapshot.delta/gamma/theta/vega — already
 *  fetched for the live quote, previously discarded before reaching plan/selection). null
 *  fields when the provider omitted them — NEVER fabricated. */
export type ContractGreeks = {
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
};

/** SHADOW-ONLY diagnostic verdict on whether a contract's own greeks look like a real
 *  directional instrument or a "cheap because it's nearly dead" one — see
 *  evaluateContractGreeksQuality's doc. Never a gate; additive/diagnostic only until a real
 *  outcome sample justifies promoting it. */
export type ContractGreeksQuality = {
  /** true when |delta| sits below GREEKS_LOW_DELTA_FLOOR — a real directional 0DTE play
   *  should have meaningful delta; a near-zero-delta contract moves on theta/vega noise more
   *  than on the underlying thesis actually playing out. */
  low_delta: boolean;
  /** true when the contract's theta decay, expressed as a % of its own mark per day, exceeds
   *  GREEKS_HIGH_THETA_DECAY_PCT — "don't pick cheap contracts just because they could show a
   *  huge percentage gain" (operator instruction): a contract bleeding a large % of its own
   *  price per day in time decay needs the underlying to move fast just to break even. */
  high_theta_decay: boolean;
  /** theta as a % of mark (positive = bleeding), null when either input is missing/non-positive. */
  theta_decay_pct: number | null;
  /** Human-readable summary of whichever concerns above are true; null when neither is. */
  note: string | null;
};

/** STARTING, UNCALIBRATED thresholds (2026-10-20) — same discipline as RVOL's own classification
 *  constants (relative-volume.ts): named so a future calibration pass can retune them against
 *  real paired-outcome data without touching the formula, not derived from this codebase's own
 *  historical data yet. A 0.15 delta floor and a 15%/day theta-decay ceiling are common retail-
 *  options conventions, not measured here. */
export const GREEKS_LOW_DELTA_FLOOR = 0.15;
export const GREEKS_HIGH_THETA_DECAY_PCT = 15;

/**
 * Pure, SHADOW-ONLY diagnostic — never gates a commit. Flags a contract whose greeks suggest it
 * is a poor instrument for the directional thesis it's being used to express: too little delta
 * (barely moves with the underlying) or too much theta decay relative to its own price (bleeds
 * out fast regardless of direction). `theta` is read as a per-day dollar decay (the sign
 * convention OptionSnapshot/Massive report it in — typically negative for a long option; the
 * absolute value is what's compared against mark). Any missing/non-finite/non-positive input
 * degrades to "unmeasured" (both flags false, note null) — absence is never treated as a defect.
 */
export function evaluateContractGreeksQuality(input: {
  delta: number | null;
  theta: number | null;
  mark: number | null;
}): ContractGreeksQuality {
  const { delta, theta, mark } = input;
  const lowDelta =
    delta != null && Number.isFinite(delta) ? Math.abs(delta) < GREEKS_LOW_DELTA_FLOOR : false;
  const thetaDecayPct =
    theta != null && Number.isFinite(theta) && mark != null && Number.isFinite(mark) && mark > 0
      ? round2((Math.abs(theta) / mark) * 100)
      : null;
  const highThetaDecay = thetaDecayPct != null && thetaDecayPct > GREEKS_HIGH_THETA_DECAY_PCT;
  const notes: string[] = [];
  if (lowDelta) notes.push(`|delta| ${delta != null ? Math.abs(delta).toFixed(3) : "?"} < ${GREEKS_LOW_DELTA_FLOOR} floor — weak directional exposure`);
  if (highThetaDecay) notes.push(`theta decay ${thetaDecayPct}%/day of mark exceeds ${GREEKS_HIGH_THETA_DECAY_PCT}% ceiling`);
  return {
    low_delta: lowDelta,
    high_theta_decay: highThetaDecay,
    theta_decay_pct: thetaDecayPct,
    note: notes.length ? notes.join("; ") : null,
  };
}

export type ContractPlan = {
  /** OCC contract this plan is for (top strike on the dominant side). */
  occ: string;
  /** Premium-weighted average per-contract fill the tape actually paid. */
  flow_avg_fill: number | null;
  /** Live quote at plan time. */
  bid: number | null;
  ask: number | null;
  mark: number | null;
  /** Enter at or below this premium (flow's fill; falls back to mark when no fill). */
  entry_max: number | null;
  /** mark vs flow fill, % — positive = paying up vs the smart money. */
  vs_flow_pct: number | null;
  entry_status: EntryStatus;
  /** Bid/ask spread as % of mark — exit tax. >cap flags the market as too thin (G-9). */
  spread_pct: number | null;
  illiquid: boolean;
  /** Spread cap (%) used when `illiquid` was judged — for G-9 block copy. */
  illiquid_spread_cap?: number;
  /** WS-04: fail-closed malformed-quote verdict (G-9, quote INTEGRITY only — see the
   *  type doc for the 2026-09-09 split). null = quote valid; a non-null reason is
   *  translated to a distinct plan_quote_invalid / plan_quote_stale block in
   *  planQualityGateBlocks (gates.ts). OPTIONAL for back-compat — a historical/hand-built
   *  plan that omits it is read as "no explicit invalidity" (the legacy illiquid /
   *  no_quote checks still govern it). */
  quote_invalid_reason?: QuoteInvalidReason;
  /** G-21: fail-closed contract-LIQUIDITY/depth verdict (2026-09-09 split OUT of
   *  quote_invalid_reason — see ContractLiquidityInvalidReason's doc). null = liquidity
   *  adequate or unmeasured. A non-null reason is translated to a distinct
   *  plan_thin_size / plan_no_volume_or_oi block in contractLiquidityGateBlocks
   *  (gates.ts), a SIBLING check to G-9's plan-quality blocks, not a branch of it.
   *  OPTIONAL for back-compat, same discipline as quote_invalid_reason. */
  liquidity_invalid_reason?: ContractLiquidityInvalidReason;
  /** Premium exits from PLAN_RULES applied to entry_max. */
  stop_premium: number | null;
  target_premium: number | null;
  time_stop_et: string;
  /** Underlying anchors from real chart structure (nearest levels), null when unknown. */
  underlying_target: number | null;
  underlying_invalid: number | null;
  /** G-20: age (ms) of the live quote AT PLAN-BUILD TIME (same input this function used to
   *  evaluate `quote_invalid_reason`'s "stale" branch above) — carried through on the returned
   *  plan (previously computed-then-discarded) so a caller can reconstruct the quote's absolute
   *  observation instant as `nowMs − quoteAgeMs` (nowMs is the SAME wall-clock passed into both
   *  buildContractPlan and evaluateZeroDteGates in the live scan — see scan.ts's shared `nowMs`).
   *  Optional/back-compat, same "absence is not staleness" convention as every other conditional
   *  field here: undefined when the provider supplied no quote timestamp. */
  quoteAgeMs?: number | null;
  /** The contract's real greeks at plan time (OptionSnapshot — already fetched for the live
   *  quote, previously discarded before reaching here). Optional/back-compat: undefined when
   *  the caller doesn't supply them (legacy/hand-built plans). Additive, diagnostic-adjacent —
   *  see `greeks_quality` below for the derived shadow verdict this enables. */
  greeks?: ContractGreeks;
  /** SHADOW-ONLY verdict from evaluateContractGreeksQuality, always computed when `greeks` was
   *  supplied (even when neither flag fires — the caller still gets theta_decay_pct etc. for
   *  persistence). Never gates a commit — see ContractGreeksQuality's own doc. null only when
   *  `greeks` wasn't supplied at all (legacy/hand-built plan, nothing to evaluate). */
  greeks_quality: ContractGreeksQuality | null;
};

// Sign-safe: a plain `Math.round(n * 100) / 100` rounds every .x5 tie toward +Infinity
// regardless of sign, so a LOSING pnl_pct ties toward looking smaller (e.g. -96.87 instead
// of the symmetric -96.88 at entry=1.28/exit=0.04) — the member's worst-case loser gets
// quietly flattered by a cent on every exact tie. Round the magnitude and reapply the sign
// instead, matching the fix already shipped for this same bug class elsewhere (e.g.
// record.ts's own round2).
const round2 = (n: number) => Math.sign(n) * (Math.round(Math.abs(n) * 100) / 100);

/**
 * Build the plan for a find's top-strike contract. `flowAvgFill` is the premium-
 * weighted per-contract price the tape paid; quote is the live snapshot. Chart
 * levels come from the dossier tech card (already computed).
 */
export function buildContractPlan(input: {
  occ: string;
  direction: "long" | "short";
  price: number | null;
  flowAvgFill: number | null;
  bid: number | null;
  ask: number | null;
  mark: number | null;
  /** Top-of-book resting sizes (contracts), when the provider reports them — feeds G-21's
   *  min-size predicate (evaluateContractLiquidity, conditional-on-availability). Absent
   *  → not enforced. */
  bidSize?: number | null;
  askSize?: number | null;
  /** G-21 depth inputs — open interest and today's traded volume on this contract, when
   *  the provider reports them (OptionSnapshot.openInterest/dayVolume). Conditional-on-
   *  availability like bidSize/askSize: absence of either is never treated as proof of
   *  illiquidity, only BOTH present and both below the floor blocks. */
  openInterest?: number | null;
  dayVolume?: number | null;
  /** Age (ms) of the quote at plan time, when a quote timestamp is available. WS-04
   *  quote_age is only enforced when this is supplied. As of D3 the 0DTE scan threads it
   *  through (OptionSnapshot.quoteUpdatedMs → scan.ts computeQuoteAgeMs → here), so the
   *  stale predicate is LIVE; undefined (no timestamp on the snapshot) leaves it dormant. */
  quoteAgeMs?: number | null;
  /** G-21 (2026-09-09): index/ETF vs single-name bucket for the per-class min-quote-size
   *  floor — the caller (scan.ts) already has gates.ts's INDEX_ETF_TICKERS in scope, so it
   *  is computed there and passed in rather than re-imported here (plan.ts stays the
   *  dependency-free leaf; gates.ts already imports FROM plan.ts). Omitted → legacy floor. */
  tickerClass?: LiquidityTickerClass;
  keySupports: number[];
  keyResistances: number[];
  vwap: number | null;
  /** Override chase band (default CHASE_PCT) — amplify sessions may use effectiveChasePct(). */
  chasePct?: number;
  /** Override G-9 illiquid spread cap (default PLAN_ILLIQUID_SPREAD_PCT). */
  illiquidSpreadPct?: number;
  /** The contract's real greeks at plan time (OptionSnapshot.delta/gamma/theta/vega), when the
   *  caller has them. Optional/back-compat — omitted → `greeks`/`greeks_quality` are undefined/
   *  null on the returned plan, same discipline as every other conditional field here. */
  greeks?: ContractGreeks;
}): ContractPlan {
  const { occ, direction, price, flowAvgFill, bid, ask, mark } = input;

  // Entry reference: what the flow paid; without a fill record, the live mark.
  const entryMax = flowAvgFill ?? mark ?? null;
  const vsFlow =
    flowAvgFill != null && flowAvgFill > 0 && mark != null
      ? round2(((mark - flowAvgFill) / flowAvgFill) * 100)
      : null;

  const spreadPct =
    bid != null && ask != null && ask > 0 && mark != null && mark > 0
      ? round2(((ask - bid) / mark) * 100)
      : null;
  // Wide markets tax every exit twice — a strong tape on an untradeable contract
  // is still a pass for a 0DTE scalp. Amplify sessions may widen the cap (regime-commit-relief).
  const illiquidSpreadCap =
    input.illiquidSpreadPct != null &&
    Number.isFinite(input.illiquidSpreadPct) &&
    input.illiquidSpreadPct > 0
      ? input.illiquidSpreadPct
      : PLAN_ILLIQUID_SPREAD_PCT;
  const illiquid = spreadPct != null && spreadPct > illiquidSpreadCap;

  // WS-04: explicit fail-closed malformed-quote verdict (G-9, INTEGRITY only), computed
  // BESIDE the legacy percent-spread check (which is kept untouched). This catches the
  // books the % test waved through — zero/null bid (null %), crossed (negative %),
  // locked (0 %), mark out of band, and an absolutely-huge dollar spread — plus the
  // conditional age bound when the provider supplies it.
  const quoteInvalidReason = evaluateQuoteValidity({
    bid,
    ask,
    mark,
    quoteAgeMs: input.quoteAgeMs ?? null,
  });
  // G-21 (2026-09-09 split): DEPTH/liquidity verdict, a SIBLING check to the above, not a
  // branch of it — a well-formed, in-band quote can still be too thin to fill.
  const liquidityInvalidReason = evaluateContractLiquidity({
    bidSize: input.bidSize ?? null,
    askSize: input.askSize ?? null,
    openInterest: input.openInterest ?? null,
    dayVolume: input.dayVolume ?? null,
    tickerClass: input.tickerClass,
  });

  const chasePct =
    input.chasePct != null && Number.isFinite(input.chasePct) && input.chasePct > 0
      ? input.chasePct
      : CHASE_PCT;

  let status: EntryStatus;
  if (mark == null) status = "NO_QUOTE";
  else if (vsFlow != null && vsFlow >= chasePct) status = "MOVED";
  else if (vsFlow != null && vsFlow <= -10) status = "CHEAPER";
  else status = "IN_RANGE";

  // Underlying anchors: a long targets the nearest resistance above price and is
  // wrong below the nearest support (VWAP fallback); a short mirrors.
  let target: number | null = null;
  let invalid: number | null = null;
  if (price != null && price > 0) {
    if (direction === "long") {
      target = input.keyResistances.find((l) => l > price) ?? null;
      invalid = input.keySupports.find((l) => l < price) ?? input.vwap ?? null;
    } else {
      // keySupports/keyResistances arrive nearest-first (see enrichSetup) — a short
      // targets the nearest support below and is wrong above the nearest resistance.
      target = input.keySupports.find((l) => l < price) ?? null;
      invalid = input.keyResistances.find((l) => l > price) ?? input.vwap ?? null;
    }
  }

  return {
    occ,
    flow_avg_fill: flowAvgFill != null ? round2(flowAvgFill) : null,
    bid,
    ask,
    mark,
    entry_max: entryMax != null ? round2(entryMax) : null,
    vs_flow_pct: vsFlow,
    entry_status: status,
    spread_pct: spreadPct,
    illiquid,
    illiquid_spread_cap: illiquidSpreadCap,
    quote_invalid_reason: quoteInvalidReason,
    liquidity_invalid_reason: liquidityInvalidReason,
    stop_premium: entryMax != null ? round2(entryMax * (1 + PLAN_RULES.stop_pct / 100)) : null,
    target_premium: entryMax != null ? round2(entryMax * (1 + PLAN_RULES.target_pct / 100)) : null,
    time_stop_et: zerodteTimeStopEtLabel(),
    greeks: input.greeks,
    greeks_quality: input.greeks
      ? evaluateContractGreeksQuality({ delta: input.greeks.delta, theta: input.greeks.theta, mark })
      : null,
    underlying_target: target,
    underlying_invalid: invalid,
    quoteAgeMs: input.quoteAgeMs ?? null,
  };
}

/**
 * The premium reference persisted to the ledger row — consumed by BOTH
 * gradePlanFromBars (the final win/loss grade) and derivePlayStatus (live
 * OPEN/HOLD/TRIM/CLOSED math via peak/trough). This resolves from buildContractPlan's
 * own `entry_max` (flow's fill, falling back to mark) — entry_max is the literal
 * "enter at or below this premium" instruction shown to the member and what the plan's
 * own stop_premium/target_premium are computed from.
 *
 * ACHIEVABILITY FLOOR (`markAtFlag`) — grade the trade a member could actually take:
 * entry_max is the FLOW's own fill, i.e. the price the SMART MONEY got, which can sit
 * well BELOW the live mark (the tape front-ran the print). CHASE_PCT lets the mark run
 * up to +(CHASE_PCT−1)% over that fill and still print IN_RANGE, so the graded entry/stop/target
 * could be pinned to a premium a member filling at the live mark at flag time simply
 * cannot get — a cheaper-than-achievable basis flatters the win rate (an easier double,
 * a stop that never realistically triggers). So the LEDGER basis is floored at the
 * flag-time mark: a member arriving at flag time pays ~the mark, never a price already
 * gone. The member-facing entry_max/stop_premium/target_premium (the printed "enter at
 * or below" instruction and the don't-chase MOVED band) are deliberately left UNTOUCHED
 * — only the ledger's grading/tracking reference moves, and only UP toward the mark
 * (never below entry_max), so the clean IN_RANGE/CHEAPER path where the mark sits at or
 * below the fill is unchanged. `markAtFlag` omitted → legacy behavior (no floor).
 *
 * ACHIEVABILITY CEILING (2026-08-27, live finding) — the symmetric completion the floor
 * above never had: achievability cuts BOTH ways, but this function only ever bounded the
 * basis UP toward the mark, never down. Live session 2026-08-27 produced two rows whose
 * `plan_stop` exit fired inside ~1.2s of commit (QQQ 720C 0DTE: flow fill $3.27, real
 * market never above $1.31 all session; NVDA 225C 1DTE: flow fill $5.86 vs a live market
 * around $2.6-3.1 at the same instant) — a "stopped -77%"/"-53%" a member arriving at
 * flag time and paying the live mark could never have experienced, because the flow
 * print itself (stale, or matched to the wrong strike/expiry upstream) was never a
 * tradeable price. A member can't be graded against a fill they couldn't get in EITHER
 * direction, so when the mark sits far enough below the fill, the ledger basis is capped
 * DOWN to the mark instead of trusting the outlier fill.
 * Ordinary CHEAPER prints (mark a few/some percent below the fill — real front-running)
 * are far inside this band and are completely unaffected.
 *
 * THE CEILING TRIGGER WAS `STOP_TRIGGER_PCT` (= |PLAN_RULES.stop_pct| = 50), NOT `CHASE_PCT`
 * (2026-09-11, live finding; LOWERED to `ACHIEVABILITY_CEILING_PCT` below on 2026-10-19 —
 * see that constant's own comment for why 50 itself was still a dead zone). The ceiling
 * originally reused CHASE_PCT (55%) — the wrong threshold borrowed from the UP/MOVED case,
 * where 55% was tuned for a DIFFERENT question ("is this much gamma-driven premium runup
 * normal, or already-happened") and has nothing to do with achievability. That left a dead
 * zone: a stale/dislocated fill 50-54.99% above the live mark stayed UNCORRECTED
 * (pctBelow < 55), yet the live mark was ALREADY at or past the play's own -50% hard stop
 * the instant a real quote was checked — a "stopped" grade fired before a member could have
 * owned the position for even one tick, off a fill nobody could ever get, exactly the
 * failure this ceiling exists to prevent. Confirmed live: a 90-day backtest found 7
 * near-instant (<5s) catastrophic "stopped" exits, several landing in this exact 50-54.99%
 * band (QQQ 2026-09-09 -51.42%, SPXW 2026-08-12 -52.96%, NVDA 2026-08-27 -52.90%, MSFT
 * 2026-08-28 -52.07%); reproduced mechanically with the shipped function (see plan.test.ts).
 * Triggering at the stop threshold instead of CHASE_PCT closed THAT dead zone precisely —
 * but tying the ceiling to the stop percentage at all baked in a false premise: that a
 * dislocation only matters once it's already large enough to independently blow through the
 * hard stop. It doesn't. See `ACHIEVABILITY_CEILING_PCT` below for the lower, independently-
 * measured dead zone this premise missed.
 *
 * ACHIEVABILITY_CEILING_PCT — LOWERED from the stop-coupled 50% (2026-10-19, live finding).
 * A member-reported "Swift recap" benchmarking exercise traced a real TSLA 0DTE commit
 * (2026-10-19, O:TSLA261019C00365000): ledger entry_premium 3.50, but the REAL Polygon NBBO
 * at the exact commit instant (14:21:16.277Z) was bid 2.28 / ask 2.30 — a tight, liquid
 * 2-cent-spread market, not stale or illiquid — a 34.6% dislocation. The contract's own
 * minute bars confirm it never traded anywhere near 3.50 from the 9:30 ET open through the
 * commit instant (max high 2.48); it only reached that level ~43 minutes LATER. Because
 * 34.6% < the old 50% STOP_TRIGGER_PCT, the ceiling never fired, and the trade graded a real
 * member-facing "thesis_break:gex-walls" exit at mark 2.71 as -22.57% — when the SAME real
 * exit mark against the SAME real entry mark would have been +18.3%, a WIN, not a loss. This
 * is not a one-off: a 32-row probe of every same-day-expiry (true 0DTE) commit over the
 * trailing 14 sessions (`scripts/audit/zerodte-entry-dislocation-probe.mjs`) found 3 commits
 * with dislocation >=30% — TSLA 2026-10-19 (34.6%), TSLA 2026-10-09 (33.5%), SPXW 2026-10-13
 * (37.1%) — and ALL THREE graded "stopped" at the hard -50%/-49.79%/-50.45% floor computed
 * off the inflated basis; the other 29 rows all measured <15% dislocation (real bid/ask
 * noise), with the single worst "clean" case at 14.3% (HIMS). The real 20-points-wide gap
 * between the worst clean case (14.3%) and the best-separated bad case (33.5%) is why 20 is
 * chosen here rather than guessed: it sits inside that gap, so it corrects every measured bad
 * case while leaving every measured clean case untouched. n=32 over 14 sessions is a real but
 * limited sample — re-run the probe as more sessions accumulate, same discipline as every
 * other threshold in this codebase that started from a live finding rather than a guess.
 */
const ACHIEVABILITY_CEILING_PCT = 20;

export function resolveLedgerEntryPremium(
  planEntryMax: number | null | undefined,
  flowAvgFill: number | null,
  markAtFlag?: number | null
): number | null {
  const base = planEntryMax ?? flowAvgFill ?? null;
  if (base == null) return null;
  if (markAtFlag != null && markAtFlag > 0) {
    if (markAtFlag > base) return round2(markAtFlag);
    const pctBelow = ((base - markAtFlag) / base) * 100;
    if (pctBelow >= ACHIEVABILITY_CEILING_PCT) return round2(markAtFlag);
  }
  return base;
}

// ── Plan grading (the accountability half) ────────────────────────────────────────

export type PlanBar = { t: number; h: number; l: number; c: number };

export type PlanOutcome = {
  outcome: "doubled" | "stopped" | "time_stop" | "ungradeable";
  /** P/L % of premium at exit vs entry. */
  pnl_pct: number | null;
  /** WS-11 — per-leg fills when this grade is a RECONSTRUCTED TRIM-SCALE path
   *  (reconstructTrimScaleExecutableFromBars). The blended `pnl_pct` above is the
   *  fraction-weighted sum of these legs. Omitted for the single-exit grades
   *  (gradePlanFromBars / gradePlanExecutableFromBars) and the ratchet lane — those stay a
   *  single stop/target/time-stop walk, so a consumer reads "no tranches" as "single exit". */
  tranches?: PlanTrancheFill[];
};

/** WS-11 — one reconstructed profit-taking leg of a TRIM-SCALE as-managed path. `fraction`
 *  is the share of the ORIGINAL position banked in this leg; `exit_pnl_pct` is that leg's
 *  EXECUTABLE (bought-the-ask, sold-the-bid) return; `at_et` is the ET "H:MM" of the bar it
 *  filled in. The array is the audit trail behind the one blended official number, so the
 *  member record and calibration grade the SAME strategy the engine actually runs. */
export type PlanTrancheFill = {
  /** 1-based leg index in fill order (first trim = 1, second = 2, runner = last). */
  tranche: number;
  /** Share of the ORIGINAL position exited in this leg (the ⅓/⅓/⅓ ladder ⇒ ~0.333 each). */
  fraction: number;
  /** Executable (bid-to-close vs ask-to-open) P&L % for this leg. */
  exit_pnl_pct: number;
  /** Which rule closed this leg. */
  exit_reason: "trim_scale_first" | "trim_scale_second" | "doubled" | "stopped" | "time_stop";
  /** ET "H:MM" of the bar this leg filled in (DST-safe via etMinutesOf). */
  at_et: string;
};

/** WS-11 — the resolved TRIM-SCALE ladder the reconstruction replays: the ORDERED profit-
 *  taking tranches (peak-P&L trigger + fraction of the ORIGINAL position) and the runner
 *  fraction that rides the plan rails after them. Plain numbers (structurally mirrors
 *  ResolvedExitPolicy.trim_levels / runner_fraction from strategy-version.ts) so this leaf
 *  never imports strategy-version — which imports THIS module, so the reverse would cycle. */
export type TrimScaleSpec = {
  trim_levels: { trigger_pct: number; fraction: number }[];
  runner_fraction: number;
};

/** ET minutes-since-midnight for an epoch-ms timestamp (DST-safe via Intl). */
export function etMinutesOf(epochMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  }).formatToParts(new Date(epochMs));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

/**
 * Grade the printed plan against the CONTRACT's own minute bars, walked in time
 * order from the bar AFTER the flag onward: stop fires when the bar's low touches
 * stop_premium, target when the bar's high touches target_premium — when BOTH touch
 * inside the same bar, count the STOP (conservative; intrabar order is unknowable).
 * The flag bar ITSELF is excluded (`bar.t <= flaggedAtMs` is skipped): its own high/low
 * happened around the flag print in unknowable order, so testing them against target/stop
 * would be intrabar clairvoyance — the same discipline the skip grader applies via
 * `entryBar.t + 1`. Past the time stop, exit at the last usable close ≤15:50 ET. No bars
 * strictly after the flag → ungradeable.
 *
 * TIE-BREAK DIVERGENCE vs derivePlayStatus (deliberate, documented): on a same-bar
 * stop+target tie this grade is PESSIMISTIC (books the stop) while the live card
 * (derivePlayStatus) is OPTIMISTIC (its latched-peak check makes a target touch a
 * STICKY win — guarded by the "already-doubled stays TRIM" P0 test). The two can
 * therefore disagree only in that ambiguous both-touched window: the card can show a
 * TRIM the moment the target is tagged, while THIS mechanical grade later books −50%
 * if the stop shared the bar. That is NOT the member-facing record: record.ts reports
 * the AS-MANAGED grade (the exit-engine's realized exit — a target/ratchet trim books a
 * WIN, matching the card), and keeps this mechanical grade only as a labeled comparison.
 * So the number the member is shown and the number booked to their record agree; this
 * conservative grade is the honest hold-to-stop/target benchmark beside it.
 */
/** WS-02: the grader-facing numeric exit params. When a committed row carries a frozen
 *  exit-policy snapshot (entry_context.exit_policy_snapshot), the caller resolves it to this
 *  shape (exitPolicyGraderParams) and passes it so the grade uses the numbers the row
 *  COMMITTED under — not whatever PLAN_RULES currently holds. Omitted/nullish fields fall back
 *  to PLAN_RULES, so a legacy row (no snapshot) grades exactly as before. Kept as a plain
 *  numeric shape (not the ResolvedExitPolicy type) so this leaf never imports strategy-version
 *  (which imports THIS module — that would cycle). */
export type PlanGradeParams = {
  hard_stop_pct?: number | null;
  target_pct?: number | null;
  time_stop_et_minutes?: number | null;
};

export function gradePlanFromBars(
  bars: PlanBar[],
  entryPremium: number,
  flaggedAtMs: number,
  params?: PlanGradeParams | null
): PlanOutcome {
  if (!(entryPremium > 0)) return { outcome: "ungradeable", pnl_pct: null };
  const stopPct = params?.hard_stop_pct ?? PLAN_RULES.stop_pct;
  const targetPct = params?.target_pct ?? PLAN_RULES.target_pct;
  const timeStopMinutes = params?.time_stop_et_minutes ?? PLAN_RULES.time_stop_et_minutes;
  const stop = entryPremium * (1 + stopPct / 100);
  const target = entryPremium * (1 + targetPct / 100);
  const pnl = (exit: number) => round2(((exit - entryPremium) / entryPremium) * 100);

  let lastCloseInWindow: number | null = null;
  for (const bar of [...bars].sort((a, b) => a.t - b.t)) {
    // Exclude the flag bar itself (<=, not <) — grading its own high/low would be intrabar
    // look-ahead on the flag bar (asymmetric with the skip grader, which excludes the entry bar).
    if (bar.t <= flaggedAtMs) continue;
    const pastTimeStop = etMinutesOf(bar.t) > timeStopMinutes;
    if (pastTimeStop) break;
    // Conservative ordering: stop checked before target within the same bar.
    if (bar.l <= stop) return { outcome: "stopped", pnl_pct: pnl(stop) };
    if (bar.h >= target) return { outcome: "doubled", pnl_pct: pnl(target) };
    lastCloseInWindow = bar.c;
  }
  if (lastCloseInWindow == null) return { outcome: "ungradeable", pnl_pct: null };
  return { outcome: "time_stop", pnl_pct: pnl(lastCloseInWindow) };
}

/**
 * WS-10 — the CONSERVATIVE EXECUTABLE grade (bid/ask, not mid). gradePlanFromBars above
 * grades on the mid: it fires the stop when the trade LOW touches the stop level and books
 * the exit at that level against a mid entry basis. But a long-premium 0DTE option is BOUGHT
 * at the ASK and SOLD at the BID, so that mid grade prices a fill no member could take. This
 * grade re-prices the SAME plan on the executable frame, a marketable-limit model over the
 * option's own trade bars:
 *   - entry basis = ASK  = entryPremium × (1 + f)   (you pay up to open)
 *   - the exit side is the BID, modeled bar-by-bar as tradePrice × (1 − f)
 *   - the stop LATCHES ON THE BID: it fires when the modeled bid LOW touches the stop level
 *     (bar.l×(1−f) ≤ stop), i.e. STRICTLY EARLIER than the mid grade (which needs bar.l ≤ stop) —
 *     the negative-skew tail a mid grade never sees. Same for the target on the bid HIGH.
 *   - a time-stop sells into the closing bid (bar.c × (1 − f)).
 * `f` is the half-spread as a fraction of mid, pinned from the row's OWN entry quote
 * (plan_json.bid/ask via zeroDteHalfSpreadFrac) — the real spread the play committed under,
 * not a global constant; the caller falls back to ZERODTE_DEFAULT_HALF_SPREAD_FRAC only when
 * the committed book was one-sided/absent. The stop/target PREMIUM LEVELS are the plan's own
 * (entry × (1 ± pct)) — unchanged from the mid grade; only the trigger side and the entry/exit
 * bases move to the executable frame. Result: every executable return is ≤ its mid twin (higher
 * entry basis + a lower, earlier-triggered exit), which is the whole point — the ledger stops
 * graduating strategies that only "win" at mid.
 *
 * SCOPE: directional plan lane ONLY. A condor row is routed to gradeCondorFromBars (a 4-leg
 * credit structure with its own geometry) and never reaches here; its executable/breach
 * pricing is a separate concern (not touched by WS-10). f<0 is impossible (zeroDteHalfSpreadFrac
 * guards it); f is clamped into [0, 0.95] so a pathologically wide pinned quote can't zero out
 * the whole exit side.
 */
export function gradePlanExecutableFromBars(
  bars: PlanBar[],
  entryPremium: number,
  flaggedAtMs: number,
  halfSpreadFrac: number,
  params?: PlanGradeParams | null
): PlanOutcome {
  if (!(entryPremium > 0)) return { outcome: "ungradeable", pnl_pct: null };
  const f = Math.min(0.95, Math.max(0, halfSpreadFrac));
  const stopPct = params?.hard_stop_pct ?? PLAN_RULES.stop_pct;
  const targetPct = params?.target_pct ?? PLAN_RULES.target_pct;
  const timeStopMinutes = params?.time_stop_et_minutes ?? PLAN_RULES.time_stop_et_minutes;
  const stop = entryPremium * (1 + stopPct / 100); // mid-premium plan levels (unchanged)
  const target = entryPremium * (1 + targetPct / 100);
  const entryAsk = entryPremium * (1 + f); // pay the ask to open
  // Realized return: sell the exit BID against the ask entry basis. Exit at the stop/target
  // LEVEL is the bid you transact at when the bid touches it; a time-stop sells the closing bid.
  const pnl = (exitBid: number) => round2(((exitBid - entryAsk) / entryAsk) * 100);

  let lastBidCloseInWindow: number | null = null;
  for (const bar of [...bars].sort((a, b) => a.t - b.t)) {
    if (bar.t <= flaggedAtMs) continue; // exclude the flag bar (same discipline as the mid grade)
    if (etMinutesOf(bar.t) > timeStopMinutes) break;
    const bidLow = bar.l * (1 - f);
    const bidHigh = bar.h * (1 - f);
    // Conservative ordering: stop before target within the same bar — identical to the mid grade.
    if (bidLow <= stop) return { outcome: "stopped", pnl_pct: pnl(stop) };
    if (bidHigh >= target) return { outcome: "doubled", pnl_pct: pnl(target) };
    lastBidCloseInWindow = bar.c * (1 - f);
  }
  if (lastBidCloseInWindow == null) return { outcome: "ungradeable", pnl_pct: null };
  return { outcome: "time_stop", pnl_pct: pnl(lastBidCloseInWindow) };
}

/**
 * WS-11 — RECONSTRUCT the TRIM-SCALE as-managed path (the strategy the engine actually
 * runs) as ONE canonical, executable-priced official outcome.
 *
 * WHY THIS EXISTS. gradePlanFromBars / gradePlanExecutableFromBars above are a SINGLE
 * stop/target/time-stop walk — they exit the WHOLE position at one price. But the shipped
 * profit-management family (exit-engine.ts trim_scale, FINDINGS 2026-07-23) is a PARTIAL
 * scale-out: bank ⅓ of the original at the +25% trim, another ⅓ at +50%, and run the last ⅓
 * to the plan target/stop/time-stop. Grading a trim_scale row with a single walk therefore
 * grades a DIFFERENT strategy than the one the member is guided to trade — so the calibration
 * grade and the member-facing "as-managed" record can disagree, and the ledger can graduate a
 * strategy nobody actually trades. This function replays the FROZEN trim ladder (WS-02's
 * resolved exit-policy snapshot) leg-by-leg so the OFFICIAL number IS the as-managed path.
 *
 * EXECUTABLE PER LEG (WS-10 frame, reused verbatim): entry basis = the ASK you pay to open
 * (entryPremium × (1 + f)); every exit is the BID you sell into (tradePrice × (1 − f)). A trim
 * tranche k fires the first bar the BID HIGH reaches the trim LEVEL (entryPremium × (1 +
 * trigger_pctₖ/100)) — the same bid-side trigger discipline gradePlanExecutableFromBars applies
 * to the target — and banks `fractionₖ` of the original at that level. The runner (whatever is
 * left after the trims) then rides to the plan target (bid high ≥ target), the plan stop (bid
 * low ≤ stop, checked FIRST within a bar per the frozen collision rule — stop-before-target),
 * or the 15:50 time-stop (sell the remainder into the closing bid). `f` is the row's OWN pinned
 * half-spread (clamped [0, 0.95] like the single-walk grade), so the reconstruction pays the
 * real committed spread on every leg.
 *
 * ONE OFFICIAL NUMBER. `pnl_pct` is the fraction-weighted blend of the legs (Σ fractionₖ ×
 * exit_pnl_pctₖ); `tranches` is the per-leg audit trail; `outcome` labels how the RUNNER (the
 * last, largest-consequence leg) closed (doubled / stopped / time_stop), so by_outcome bucketing
 * stays meaningful while the tranches carry the partial-banking detail. record.ts reconciles its
 * as-managed headline to this same number (grade_vs_asmanaged_delta ≈ 0).
 *
 * SCOPE / BACK-COMPAT: called ONLY for a row whose FROZEN policy is trim_scale (scan.ts);
 * ratchet and legacy/no-snapshot rows keep the single-walk gradePlanExecutableFromBars. An empty
 * ladder, a non-positive entry, or no post-flag bars → ungradeable (never a fabricated fill).
 */
export function reconstructTrimScaleExecutableFromBars(
  bars: PlanBar[],
  entryPremium: number,
  flaggedAtMs: number,
  halfSpreadFrac: number,
  spec: TrimScaleSpec,
  params?: PlanGradeParams | null
): PlanOutcome {
  if (!(entryPremium > 0)) return { outcome: "ungradeable", pnl_pct: null };
  const levels = spec.trim_levels ?? [];
  if (levels.length === 0) {
    // No trim ladder to replay → the runner IS the whole position: defer to the single walk
    // so a degenerate/empty snapshot can never silently drop to "ungradeable".
    return gradePlanExecutableFromBars(bars, entryPremium, flaggedAtMs, halfSpreadFrac, params);
  }
  const f = Math.min(0.95, Math.max(0, halfSpreadFrac));
  const stopPct = params?.hard_stop_pct ?? PLAN_RULES.stop_pct;
  const targetPct = params?.target_pct ?? PLAN_RULES.target_pct;
  const timeStopMinutes = params?.time_stop_et_minutes ?? PLAN_RULES.time_stop_et_minutes;
  const stop = entryPremium * (1 + stopPct / 100); // mid-premium plan levels (unchanged)
  const target = entryPremium * (1 + targetPct / 100);
  // Each trim's premium LEVEL = entry × (1 + trigger%/100), the same construction as the plan
  // target — so the bid-high crossing it is the executable analog of "the peak armed the trim".
  const trimLevels = levels.map((l) => entryPremium * (1 + l.trigger_pct / 100));
  const entryAsk = entryPremium * (1 + f);
  const pnl = (exitBid: number) => round2(((exitBid - entryAsk) / entryAsk) * 100);
  const etHHMM = (t: number) => {
    const m = etMinutesOf(t);
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
  };

  const tranches: PlanTrancheFill[] = [];
  let remaining = 1; // fraction of the ORIGINAL position still open
  let nextTrim = 0; // index of the next un-banked trim tranche
  let lastBidClose: number | null = null;
  let lastEt = "";
  let runnerOutcome: "doubled" | "stopped" | "time_stop" | null = null;

  for (const bar of [...bars].sort((a, b) => a.t - b.t)) {
    if (bar.t <= flaggedAtMs) continue; // exclude the flag bar (same discipline as the walks)
    if (etMinutesOf(bar.t) > timeStopMinutes) break;
    const bidLow = bar.l * (1 - f);
    const bidHigh = bar.h * (1 - f);
    const et = etHHMM(bar.t);
    // Collision rule (frozen: stop-before-target): a bar that touches the stop closes the WHOLE
    // remaining position at the stop before any trim/target on that same bar can bank — the
    // conservative intrabar order, identical to both single walks. A ⅓ already banked on an
    // EARLIER bar is safe; only same-bar ambiguity resolves pessimistically.
    if (bidLow <= stop) {
      tranches.push({
        tranche: tranches.length + 1,
        fraction: remaining,
        exit_pnl_pct: pnl(stop),
        exit_reason: "stopped",
        at_et: et,
      });
      remaining = 0;
      runnerOutcome = "stopped";
      break;
    }
    // Bank every trim tranche whose level the bid high reached this bar (peak armed it).
    while (nextTrim < levels.length && remaining > 0 && bidHigh >= trimLevels[nextTrim]!) {
      const frac = Math.min(levels[nextTrim]!.fraction, remaining);
      tranches.push({
        tranche: tranches.length + 1,
        fraction: frac,
        exit_pnl_pct: pnl(trimLevels[nextTrim]!),
        exit_reason: nextTrim === 0 ? "trim_scale_first" : "trim_scale_second",
        at_et: et,
      });
      remaining -= frac;
      nextTrim += 1;
    }
    // Runner target: once every trim is banked, the last fraction runs to the +100% plan target.
    if (nextTrim >= levels.length && remaining > 0 && bidHigh >= target) {
      tranches.push({
        tranche: tranches.length + 1,
        fraction: remaining,
        exit_pnl_pct: pnl(target),
        exit_reason: "doubled",
        at_et: et,
      });
      remaining = 0;
      runnerOutcome = "doubled";
      break;
    }
    lastBidClose = bar.c * (1 - f);
    lastEt = et;
  }

  // Runner never hit stop or target inside the window → time-stop the remainder at the last
  // closing bid. No usable post-flag bar at all (no trims banked either) → ungradeable.
  if (remaining > 0) {
    if (lastBidClose == null) return { outcome: "ungradeable", pnl_pct: null };
    tranches.push({
      tranche: tranches.length + 1,
      fraction: remaining,
      exit_pnl_pct: pnl(lastBidClose),
      exit_reason: "time_stop",
      at_et: lastEt,
    });
    // (No `remaining = 0` here — the position is fully closed by this final tranche and
    // `remaining` is never read again before the return; CodeQL flagged the assignment as a
    // dead store. The stop/target break paths above DO zero it, but only because they `break`
    // out mid-loop and the invariant matters there; this tail runs after the loop.)
    runnerOutcome = runnerOutcome ?? "time_stop";
  }

  if (tranches.length === 0) return { outcome: "ungradeable", pnl_pct: null };
  // ONE official number: the fraction-weighted blend of the legs (fractions sum to 1).
  const blended = round2(tranches.reduce((acc, t) => acc + t.fraction * t.exit_pnl_pct, 0));
  return { outcome: runnerOutcome ?? "time_stop", pnl_pct: blended, tranches };
}

// ── Live play lifecycle (pure) ────────────────────────────────────────────────────
// A play's status is DERIVED, never hand-set: entry premium + fixed rules + the
// contract's live mark (with latched peak/trough so a stop stays a stop even if
// the premium bounces). 0DTE discipline: no new plays after the entry cutoff,
// everything closes by the time stop — nothing is ever carried overnight.

export type PlayStatus = "OPEN" | "HOLD" | "TRIM" | "CLOSED";

export type LivePlayState = {
  status: PlayStatus;
  /** Premium P/L % vs entry at the current mark (null without a mark). */
  live_pnl_pct: number | null;
  /** Why a CLOSED play closed. */
  closed_reason: "stopped" | "time_stop" | null;
};

/**
 * Derive the play's lifecycle state. `peak`/`trough` are the latched extremes of
 * the mark SINCE the flag (persisted by the scanner each tick), so transitions
 * are sticky: trough ≤ stop → CLOSED forever; peak ≥ target → TRIM until close
 * (or, for a trim_scale row, peak ≥ its OWN first-tranche trigger — see
 * `trimScaleFirstTranchePct`). OPEN means "still enterable": mark within 10% of
 * entry and before the cutoff.
 */
export function derivePlayStatus(input: {
  entryPremium: number | null;
  mark: number | null;
  peak: number | null;
  trough: number | null;
  nowEtMinutes: number;
  /** Frozen plan target % (runner profile). Defaults to PLAN_RULES.target_pct (+100%). */
  targetPct?: number | null;
  /** Frozen plan stop %. Defaults to PLAN_RULES.stop_pct (−50%). */
  stopPct?: number | null;
  /** trim_scale rows bank their FIRST real tranche far below the ratchet's +100%
   *  `targetPct` literal (TRIM_SCALE_RULES.tranches_by_regime — e.g. +20% neutral,
   *  +15% range, +40% trend). When the caller identifies this row as trim_scale
   *  (exit-sync.ts's playRailsFromRow, resolved the SAME way the live exit engine
   *  resolves its own threshold table) and supplies that regime-conditioned trigger
   *  here, TRIM fires at THIS peak level instead of `targetPct` — fixing the
   *  2026-09-09 finding where a trim_scale row that had already genuinely banked a
   *  real tranche via the exit engine still showed OPEN/HOLD on the member-facing
   *  badge, because this function only ever knew the ratchet's own +100% literal.
   *  Omitted (ratchet rows, and any legacy/untiered caller with no identifiable
   *  exit-policy pin) → falls back to `targetPct`, byte-identical to the prior
   *  behavior. Does NOT change the floor-forcing exit-engine logic (ratchetFloorPct's
   *  `trimmed` arg) — that is now derived independently, from trims_taken/regime, so
   *  it can never mis-fire off this earlier badge flip; see exit-engine.ts's
   *  trimScaleAllTranchesBanked. */
  trimScaleFirstTranchePct?: number | null;
  /** When true, skip the latched plan-stop close so the exit engine can honor a
   *  protective floor first (scan.ts / live-marks.ts run the engine on this pass). */
  deferPlanStop?: boolean;
  /** Iron condor: entry_premium is net credit, mark is debit-to-close — directional
   *  peak/trough TRIM/stop logic is inverted and must not fire. Hold to time-stop;
   *  settlement is owned by gradeCondorFromBars. */
  isCondor?: boolean;
}): LivePlayState {
  const { entryPremium, mark, peak, trough, nowEtMinutes, deferPlanStop, isCondor } = input;
  const stopPct = input.stopPct ?? PLAN_RULES.stop_pct;
  const targetPct = input.targetPct ?? PLAN_RULES.target_pct;
  const pnl =
    entryPremium != null && entryPremium > 0 && mark != null && mark > 0
      ? isCondor
        ? Math.round(((entryPremium - mark) / entryPremium) * 10000) / 100
        : Math.round(((mark - entryPremium) / entryPremium) * 10000) / 100
      : null;

  // The hard exit closes EVERYTHING — including rows with no entry premium or no
  // quote. 0DTE has no tomorrow; data quality never exempts a play from the clock.
  if (nowEtMinutes > PLAN_RULES.time_stop_et_minutes) {
    return { status: "CLOSED", live_pnl_pct: pnl, closed_reason: "time_stop" };
  }
  if (!(entryPremium != null && entryPremium > 0)) {
    return { status: "HOLD", live_pnl_pct: null, closed_reason: null };
  }
  const stop = entryPremium * (1 + stopPct / 100);
  const target = entryPremium * (1 + targetPct / 100);
  // The peak level that flips the badge to TRIM: the ratchet's own `target` UNLESS the
  // caller identifies this row as trim_scale, in which case its OWN, much lower,
  // regime-conditioned first-tranche trigger applies instead — see
  // `trimScaleFirstTranchePct`'s doc above.
  const trimTrigger =
    input.trimScaleFirstTranchePct != null
      ? entryPremium * (1 + input.trimScaleFirstTranchePct / 100)
      : target;

  // Trim trigger checked BEFORE stop. peak/trough are latched extremes with no
  // timestamp, so a naive stop-first check can't tell "hit stop, never recovered"
  // apart from "hit target first, THEN craters" — both eventually show trough <= stop.
  // But peak only ever grows once set, so checking peak first makes a trim-trigger hit
  // STICKY: once any tick pushes peak >= trimTrigger, every future tick (this function
  // is re-evaluated every scan cycle against the still-open row) keeps returning TRIM
  // regardless of what trough does afterward — matching gradePlanFromBars' chronological
  // "first touch wins" grading and this file's own "peak >= target -> TRIM until close"
  // doc comment (trimTrigger === target for every ratchet row, unchanged). A genuine
  // stop-first case is unaffected: peak can't have reached trimTrigger yet when the row
  // closes, so it still falls through to the stop check below.
  //
  // INTENTIONAL, GUARDED divergence from gradePlanFromBars' same-bar tie-break (see
  // that function's doc + the "already-doubled stays TRIM" P0 test): the live card is
  // OPTIMISTIC-sticky here (a real target touch is a real trim the member could take),
  // while the post-hoc mechanical grade is PESSIMISTIC on the both-touched-same-bar
  // ambiguity. They can disagree ONLY in that window. Reconciliation lives in record.ts:
  // the member-facing REPORTED record is the AS-MANAGED grade (the exit engine's realized
  // exit — the trim/ratchet that this TRIM card actually guides), so what the member is
  // shown and what is booked to their record agree; the mechanical grade is kept beside
  // it only as a labeled hold-to-stop/target comparison.
  if (!isCondor && peak != null && peak >= trimTrigger) {
    return { status: "TRIM", live_pnl_pct: pnl, closed_reason: null };
  }
  if (!isCondor && !deferPlanStop && trough != null && trough <= stop) {
    return { status: "CLOSED", live_pnl_pct: stopPct, closed_reason: "stopped" };
  }
  // Symmetric band per this function's own doc comment ("within 10% of entry") — a lower
  // bound is required, not just an upper one, or a play sliding toward the stop (but not
  // there yet) stays labeled OPEN/"still enterable" the whole way down.
  if (
    mark != null &&
    mark <= entryPremium * 1.1 &&
    mark >= entryPremium * 0.9 &&
    nowEtMinutes < NEW_PLAY_CUTOFF_ET_MINUTES
  ) {
    return { status: "OPEN", live_pnl_pct: pnl, closed_reason: null };
  }
  return { status: "HOLD", live_pnl_pct: pnl, closed_reason: null };
}
