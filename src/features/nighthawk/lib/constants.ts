export const INDEX_TICKERS = ["SPY", "QQQ", "IWM", "XLF", "XLE", "XLK", "SMH", "XBI", "GLD", "TLT"] as const;

export const INDEX_SET = new Set<string>([
  ...INDEX_TICKERS,
  "SPX",
  "SPXW",
  "NDX",
  "RUT",
  "VIX",
  "UVXY",
]);

export const INDEX_ETF_PLAYS = ["SPY", "QQQ", "IWM", "XLF", "XLE", "XLK"] as const;

/**
 * Leveraged / inverse ETFs and VIX ETPs — excluded from single-name candidate
 * discovery (audit MEDIUM: no security-type filter existed, so a 3× semi ETF with
 * unusual option premium became a full "stock" candidate and was scored by machinery
 * built for single names — fundamentals/insider/congress all N/A). Index products
 * proper live in INDEX_SET; this set covers the geared/derivative wrappers.
 */
export const LEVERAGED_ETP_SET = new Set<string>([
  "TQQQ", "SQQQ", "SOXL", "SOXS", "SPXL", "SPXS", "SPXU", "UPRO", "SDS", "SSO",
  "QLD", "QID", "TNA", "TZA", "FAS", "FAZ", "LABU", "LABD", "TECL", "TECS",
  "NUGT", "DUST", "JNUG", "JDST", "YINN", "YANG", "ERX", "ERY", "DRN", "DRV",
  "TMF", "TMV", "BOIL", "KOLD", "UCO", "SCO", "DPST", "WEBL", "WEBS", "BULZ", "BERZ",
  "UVXY", "SVXY", "VXX", "UVIX", "SVIX", "VIXY", "VIXM",
  "TSLL", "TSLQ", "TSLS", "NVDL", "NVDD", "NVDS", "MSTU", "MSTZ", "MSTX", "CONL", "AMDL", "AMZU", "GGLL", "METU", "FBL",
]);

/** Minimum underlying price for a single-name candidate (penny/garbage-runner floor).
 *  Raised from $2 to $5 — $2-$4 names have unreliable options chains and whipsaw. */
export const CANDIDATE_MIN_UNDERLYING_PRICE = 5;

export const SECTOR_WATCH = [
  { key: "technology", label: "Technology" },
  { key: "financial", label: "Financials" },
  { key: "energy", label: "Energy" },
  { key: "healthcare", label: "Healthcare" },
  { key: "consumer", label: "Consumer" },
] as const;

// Raised 60→90 (2026-08-05, discovery-architecture redesign): paired with the new confluence
// admission requirement in extractMultiSourceCandidates (single-lane names beyond a protected
// top slice now need source_count>=2 to enter the pool) — a wider net BEFORE the stricter filter,
// so raising the cap alone never dilutes the pool; it only gives the stricter filter more real
// candidates to choose from. Live evidence motivating this (docs/audit/FINDINGS.md 2026-08-05):
// a night with a similar-sized raw candidate count (54 vs 60) collapsed from 5 published plays to
// 1 — the funnel was selectivity-starved, not candidate-starved, so the fix pairs MORE raw
// candidates with SMARTER admission, not a bigger pool alone. Dossier-stage UW fan-out is still
// paced by the rate limiter (uw-rate-limiter.ts), so the cap belongs there, not here.
export const MAX_CANDIDATES = 90;
/** Candidate pool: weighted-premium leaders + unusual-flow movers. */
export const CANDIDATE_PREMIUM_SLOTS = 28;
export const CANDIDATE_UNUSUAL_SLOTS = 12;
export const CANDIDATE_UNUSUALNESS_LOOKBACK_DAYS = 30;
/** Floor for 30d avg premium — avoids divide-by-zero on thin history. */
export const CANDIDATE_MIN_BASELINE_PREMIUM = 75_000;
export const MAX_DOSSIER_STOCKS = 40;
/** Legacy volume-first synthesis cap. Global-strongest mode uses MAX_DOSSIER_STOCKS instead. */
export const EDITION_SYNTHESIS_POOL = 18;
/** Final play count shown in the UI (PlaybookBoard renders 5 slots). */
export const EDITION_TARGET_PLAYS = 5;
/** Minimum plays before ops pages on a thin edition — backfill from ranked pool when below. */
export const EDITION_MIN_PUBLISH_PLAYS = 3;
/** PR-N28 revised 2026-08-24: minimum composite score to publish a play. Original evidence
 *  (below-40 underperforms, prime band 40-55) still holds; raised 35→42 to filter noise. But
 *  36/40 live candidates score below 42 under current scoring (additive FLOW + multiplicative
 *  BREAKOUT/PIN with multiplicative formulas, time-of-day penalties). Floor lowered 42→38 to
 *  unstarve the board while staying above the measured negative 35-40 band — a realistic middle
 *  ground on current scoring distribution. DIVERSITY_HEDGE_FLOOR/FORCED_CONTRARIAN_FLOOR stay at 35.
 *  This restores play output without accepting provably-negative scores. */
export const MIN_PUBLISH_SCORE = 38;
/** PR-N31 / 2026-07-29 precision: lower floor for the diversity/hedge slot.
 *  Was 20 — live 2026-07-30 edition shipped AI@26 + SNDQ@20 with empty "mixed ·"
 *  theses as hedge filler. Raised 20→35: still below the organic 42 floor so a real
 *  minority-view hedge can clear, but noise-level scores no longer occupy a slot.
 *  Prefer a clean 3-play all-LONG/SHORT book over a 5-play book with garbage hedges. */
export const DIVERSITY_HEDGE_FLOOR = 35;
/** PR-N33 / 2026-07-29 precision: forced contrarian path floor. Raised 25→35 to match
 *  the diversity hedge floor — forced re-scores with discounted flow must still show
 *  genuine tech/positioning support. Below 35 the play is rounding noise, not a hedge.
 *  Carries a gate_warning when published. */
export const FORCED_CONTRARIAN_FLOOR = 35;
/** Overshoot sent through synthesis + critic — critic cuts weak plays with no backfill. */
export const EDITION_SYNTHESIS_OVERSHOOT = 9;
/** Stock tickers to prefetch option chains for (buffer above 5 final plays).
 *  Raised from 28 to 40 — matches MAX_DOSSIER_STOCKS so every dossier'd candidate
 *  gets a chain lookup. The narrower 28 meant candidates ranked 29-60 could never get
 *  a real contract, even when higher-ranked names failed premium/OI gates. */
export const EDITION_CHAIN_PREFETCH = 40;
export const MIN_STOCK_FLOW_PREMIUM = 100_000;
export const MIN_HOT_CHAIN_PREMIUM = 500_000;
/** Market-wide flow tape — higher limit captures late-session event volume. */
export const MARKET_FLOW_ALERT_LIMIT = 450;
export const DOSSIER_BATCH_SIZE = Math.max(
  1,
  Math.floor(Number(process.env.NH_DOSSIER_BATCH_SIZE ?? 2))
);
export const DOSSIER_FETCH_TIMEOUT_MS = 8000;
export const DOSSIER_INTER_BATCH_MS = 800;
/** Hard cap per ticker so one hung UW/Polygon call cannot stall the whole 60-name stage. */
export const DOSSIER_TICKER_WALL_MS = Math.max(
  15_000,
  Math.floor(Number(process.env.NH_DOSSIER_TICKER_WALL_MS ?? 45_000))
);

/** Max option entry premium per share — 1 standard contract (100 shares) ≤ $3,500.
 *  Raised from $20 to $35 (PR-N15): the $20 cap blocked every ATM option on stocks above
 *  ~$250, silently eliminating the strongest institutional-flow names from the playbook. */
export const MAX_OPTION_PREMIUM_PER_SHARE = 35;
export const MAX_OPTION_COST_PER_CONTRACT = MAX_OPTION_PREMIUM_PER_SHARE * 100;

export const PLAYBOOK_PREMIUM_CAP_LINE = `Entry option premium MUST be ≤ $${MAX_OPTION_PREMIUM_PER_SHARE}/share (≤ $${MAX_OPTION_COST_PER_CONTRACT.toLocaleString()} per 1-lot contract). If no suitable contract exists under this cap, skip the ticker and substitute the next-ranked candidate.`;

/** Soft, PREFERRED contract-cost target — distinct from MAX_OPTION_PREMIUM_PER_SHARE above, which is
 *  a hard ceiling that exists so a candidate is never dropped outright (PR-N15's own history: a
 *  lower ceiling silently eliminated every strong name above ~$250/share). This is a *preference*
 *  `pickChainContract` reaches for FIRST when a real, liquid, still-directional strike exists under
 *  it — never a filter, and it never excludes a ticker. Without it, ATM/nearest-to-spot selection
 *  defaults to full at-the-money regardless of the underlying's own price, so a $1,000+ stock's ATM
 *  weekly can cost 10-50x a $20 stock's ATM weekly for the same "closest to spot" reason — confirmed
 *  live 2026-09-21 (MU $1020C ATM = $2,488/contract vs BMNR/ETHA/MARA's $52-$111 ATM contracts in the
 *  same book) after a member asked why Legacy's contracts were so much more expensive on some nights. */
export const PREFERRED_OPTION_PREMIUM_PER_SHARE = 8;
export const PREFERRED_OPTION_COST_PER_CONTRACT = PREFERRED_OPTION_PREMIUM_PER_SHARE * 100;

/** Floor on |delta| for a contract to qualify for the cost preference above. Moving OTM to cut cost
 *  on an expensive underlying is only a legitimate trade-off down to a point — below this, delta is
 *  low enough that the contract stops tracking the thesis and becomes a low-probability lottery
 *  ticket rather than a directional swing pick. Grounded in a live MU chain pull (2026-09-21, spot
 *  $1017.75, Sep-25 expiry): 0.15Δ ≈ $550-650/contract (a real, still-directional trade-off), while
 *  the $100-150/contract range other cheap tickers sit at natively only appears below ~0.06Δ on MU —
 *  genuinely lottery-territory, not a comparable contract. Only enforced when the chain row actually
 *  carries delta (some UW-sourced rows don't); missing delta never excludes a candidate from the
 *  ORDINARY pick, it just means that candidate can't be preferred over it. */
export const MIN_PREFERRED_CONTRACT_DELTA = 0.15;

/** Secondary, LOWER open-interest floor the cost-preference tier may fall back to when nothing
 *  clears the full `tieredMinOi` bar (grounding.ts) at an affordable premium — distinct from that
 *  floor, which stays completely unchanged for the ORDINARY (non-preferred) pick. Without this,
 *  the preference tier only ever searches the same deep-liquidity pool the ordinary pick already
 *  searches, so on any underlying where "affordable" and "deeply liquid" don't overlap, the
 *  preference silently does nothing and the member sees no benefit from it at all — confirmed
 *  live 2026-09-22 on the very next book after the preference above shipped: ALAB ($303 spot,
 *  tieredMinOi=500) had a real $430C at $7.03/share, 0.183Δ, but only 75 OI, so it never entered
 *  the pool `preferAffordable` searches, and the ordinary pick landed on the $340 ATM strike at
 *  $30.23/share instead; TWLO ($244 spot, tieredMinOi=500) had a real $290C at $6.10/share, 0.289Δ,
 *  248 OI, same story, landing on the $270 ATM strike at $12.75/share. Both rejected candidates
 *  are real, quoted, non-zero-OI contracts a member could actually trade — just not "deep" by the
 *  500-OI bar built for index-class names. 50 is set well above the OI=0 phantom-quote strikes seen
 *  on the same two chains (multiple real strikes with an ask but zero OI) and comfortably below both
 *  evidenced real candidates (75, 248), so it excludes untradeable noise without re-excluding either
 *  one. Only ever consulted AFTER a real `tieredMinOi`-clearing affordable candidate is confirmed not
 *  to exist — the ordinary (non-preferred) ladder's own liquidity floor is untouched by this. */
export const PREFERRED_OPTION_RELAXED_MIN_OI = 50;


/**
 * Night Hawk FOCUS UNIVERSE (owner's call, 2026-12-28): the nightly edition only hunts these names —
 * the Magnificent 7, SPY, QQQ and SPX. Override with NIGHTHAWK_FOCUS_TICKERS (comma list), or set it to
 * "all" to go back to the full-market scan. Focus tickers are exempt from the index-product exclusion
 * (SPY/QQQ/SPX are index products), and SPXW flow folds into SPX.
 */
export const NIGHTHAWK_FOCUS_DEFAULT = ["AAPL", "MSFT", "GOOGL", "GOOG", "AMZN", "NVDA", "META", "TSLA", "SPY", "QQQ", "SPX"] as const;

export function nighthawkFocusTickers(env: Record<string, string | undefined> = process.env): Set<string> | null {
  const raw = env.NIGHTHAWK_FOCUS_TICKERS?.trim();
  if (raw && /^(all|off|none|full)$/i.test(raw)) return null;
  const list = raw ? raw.split(/[\s,]+/) : [...NIGHTHAWK_FOCUS_DEFAULT];
  const out = new Set<string>();
  for (const t of list) {
    const u = t.trim().toUpperCase();
    if (!u) continue;
    out.add(u === "SPXW" ? "SPX" : u);
  }
  return out.size ? out : null;
}

/** Fold a flow/print ticker onto its focus symbol (SPXW → SPX). */
export function focusSymbol(ticker: string): string {
  const u = ticker.toUpperCase();
  return u === "SPXW" ? "SPX" : u;
}
