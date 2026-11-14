/**
 * Pure evaluation helpers for the HELIX conviction-score probe (HELIX-MAP.md §9.7).
 *
 * §9.7's open question: `score` is `min(60, premium/$1M × 60) + sweep(25) + 0dte(15)`, so every
 * print at or above $1M contributes the same 60 premium points — a $50M block and a $1.1M print are
 * separated only by the two flags. Whether that compression is intended or accidental is UNKNOWN,
 * and the map says explicitly: **do not retune it on intuition.**
 *
 * The map names the signal ledger as the only instrument that could answer it. That instrument is
 * currently un-runnable — `helix-signal-outcomes` is registered but absent from the deployed cron
 * manifest (verified 2026-08-23 against blackout-infra), so the ledger has no writer. This module
 * takes the other route available to an offline audit: grade the prints' own underlyings forward on
 * REAL Polygon minute bars and ask whether score separates outcomes at all.
 *
 * WHAT THIS CAN AND CANNOT SAY. It measures whether score correlates with a forward move in the
 * UNDERLYING, direction taken from the print (option type × aggressor side, the same rule
 * `helix-flow-aggression.ts` states). It does NOT measure option P&L — no strike, no premium decay,
 * no exit rule — so a flat result is evidence that score does not rank direction, not proof that
 * score is worthless for sizing. Stated here so a reader cannot quietly upgrade the claim.
 */

/** Buckets chosen to isolate the saturation point: everything at/above 60 is premium-saturated. */
export const SCORE_BUCKETS = [
  { label: "0-19", min: 0, max: 19.999 },
  { label: "20-39", min: 20, max: 39.999 },
  { label: "40-59", min: 40, max: 59.999 },
  { label: "60 (saturated)", min: 60, max: 60.0001 },
  { label: "61-84", min: 60.0002, max: 84.999 },
  { label: "85-100", min: 85, max: 100 },
];

export function bucketForScore(score) {
  // `Number(null)` is 0 and `Number("")` is 0, so a Number()-then-isFinite guard alone buckets an
  // ABSENT score into "0-19" — a print nobody scored counted as a print scored zero. That is the
  // absence-as-measurement failure this lane has spent the day removing, and it appeared here in
  // the instrument built to measure it. Reject non-numbers explicitly, before coercion.
  if (typeof score !== "number" || !Number.isFinite(score)) return null;
  // BUG FIX: SCORE_BUCKETS' own sentinel `max` values (19.999/39.999/59.999/60.0001/84.999) leave a
  // genuine gap — e.g. (59.999, 60) — between one bucket's max and the next bucket's min. `score`
  // is a continuous real number (UW's own conviction score: premium/$1M × 60, capped at 60, plus a
  // sweep/0dte bonus), not a hand-picked round value, so a real print whose premium lands in the
  // corresponding ~$16.67 band (e.g. $999,990 of premium with no sweep/0dte bonus, score≈59.9994)
  // used to fall through EVERY bucket's `score >= min && score <= max` test and come back null —
  // silently dropped from the histogram exactly like the absence-as-measurement failure the comment
  // above already guards against, just one line later. Match half-open against the NEXT bucket's
  // own `min` (not this bucket's own `max`) so the buckets are gapless by construction regardless
  // of the specific sentinel values chosen; only the final bucket (85-100) stays closed/inclusive.
  for (let i = 0; i < SCORE_BUCKETS.length; i++) {
    const b = SCORE_BUCKETS[i];
    const next = SCORE_BUCKETS[i + 1];
    if (score < b.min) continue;
    if (next ? score < next.min : score <= b.max) return b.label;
  }
  return null;
}

/**
 * Favourable-move outcome for one print.
 *
 * `direction` is bullish/bearish; anything else returns null rather than being graded as a
 * coin-flip — an ungradeable print must not dilute a hit rate toward 50%.
 */
export function gradeForward(direction, entryPrice, exitPrice) {
  if (direction !== "bullish" && direction !== "bearish") return null;
  const a = Number(entryPrice), b = Number(exitPrice);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return null;
  const changePct = ((b - a) / a) * 100;
  return {
    changePct,
    // Signed by the print's own direction: a bearish print that fell is a WIN.
    favorablePct: direction === "bullish" ? changePct : -changePct,
    win: (direction === "bullish" ? changePct : -changePct) > 0,
  };
}

/** Aggregate graded rows into per-bucket stats. Pure. */
export function summarizeByBucket(rows) {
  const out = new Map();
  for (const r of rows) {
    const b = bucketForScore(r.score);
    if (!b || !r.graded) continue;
    const cur = out.get(b) ?? { bucket: b, n: 0, wins: 0, sumFavorable: 0, sumPremium: 0 };
    cur.n++;
    if (r.graded.win) cur.wins++;
    cur.sumFavorable += r.graded.favorablePct;
    cur.sumPremium += Number(r.premium) || 0;
    out.set(b, cur);
  }
  return SCORE_BUCKETS.map((b) => out.get(b.label)).filter(Boolean).map((c) => ({
    ...c,
    winRate: c.n > 0 ? (c.wins / c.n) * 100 : null,
    avgFavorablePct: c.n > 0 ? c.sumFavorable / c.n : null,
    avgPremium: c.n > 0 ? c.sumPremium / c.n : null,
  }));
}

/**
 * Does score RANK outcomes — not merely differ between buckets?
 *
 * A spread alone is not evidence of a ranking, and treating it as one is a real trap: a 400-row run
 * of this probe produced a **10.9pp spread whose best bucket was 20–39 and worst was 40–59** — a
 * mid bucket worst, a low bucket best. That is scrambled ordering, which is what noise looks like,
 * and an earlier version of this function labelled it "SEPARATES". A score that ranks produces win
 * rates that TREND with the bucket, so both facts are required and both are reported.
 *
 * Monotonic trend is a Spearman rank correlation between bucket ordinal and win rate. Over at most
 * six ordinal buckets that is crude, which is exactly why it gates a verdict rather than being
 * published as a statistic — and why the spread is reported beside it rather than replaced by it.
 *
 * Buckets below `minN` are excluded and NAMED: a spread computed off a 3-row bucket is noise
 * wearing a number.
 */
export function scoreSeparation(summary, minN = 30) {
  const usable = summary.filter((s) => s.n >= minN && s.winRate != null);
  const excluded = summary.filter((s) => s.n < minN).map((s) => `${s.bucket}(n=${s.n})`);
  if (usable.length < 2) {
    return { verdict: "INSUFFICIENT DATA", usableBuckets: usable.length, excluded };
  }

  const rates = usable.map((s) => s.winRate);
  const spread = Math.max(...rates) - Math.min(...rates);

  // Spearman: rank the buckets by their own score order (already sorted by SCORE_BUCKETS) against
  // their win-rate ranks. Ties in win rate share an averaged rank so a flat pair cannot masquerade
  // as agreement.
  const n = usable.length;
  const scoreRanks = usable.map((_, i) => i + 1);
  const sorted = [...rates].slice().sort((a, b) => a - b);
  const rateRanks = rates.map((r) => {
    const first = sorted.indexOf(r);
    const last = sorted.lastIndexOf(r);
    return (first + last) / 2 + 1;
  });
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const ms = mean(scoreRanks), mr = mean(rateRanks);
  let num = 0, ds = 0, dr = 0;
  for (let i = 0; i < n; i++) {
    num += (scoreRanks[i] - ms) * (rateRanks[i] - mr);
    ds += (scoreRanks[i] - ms) ** 2;
    dr += (rateRanks[i] - mr) ** 2;
  }
  const rho = ds > 0 && dr > 0 ? num / Math.sqrt(ds * dr) : 0;

  // RANKS demands BOTH a real spread and a positive trend. A large spread with scrambled or
  // inverted ordering is reported as exactly that, never as evidence the score works.
  const verdict =
    spread < 5 ? "FLAT"
      : rho >= 0.6 ? "RANKS"
        : rho <= -0.6 ? "INVERTED"
          : "SPREAD WITHOUT ORDER";

  return {
    verdict,
    spreadPp: spread,
    rho,
    best: usable.reduce((a, b) => (b.winRate > a.winRate ? b : a)),
    worst: usable.reduce((a, b) => (b.winRate < a.winRate ? b : a)),
    usableBuckets: n,
    excluded,
  };
}

/**
 * Option roots the EQUITY aggregates endpoint cannot answer.
 *
 * MEASURED, not assumed (2026-08-23, `fetchAggBars(t, 1, "minute", "2026-08-21", ...)` — the exact
 * call the probe makes): SPY **893 bars**, QQQ **923**; SPX, SPXW, RUT, NDX, VIX and XSP each
 * **0 bars**. Cash indices do not live in the equity namespace, and the tape carries the OPTION
 * root, so they arrive as bare symbols that endpoint will not serve.
 *
 * WHY THIS EXISTS AS A LIST AND NOT A COMMENT. `helix-score-signal.mjs` used to carry the claim in
 * prose — *"in practice they are also Group B (no `event_at`), so they are already excluded from
 * the gradeable set before this matters"* — and that safety argument was **wrong in both halves**.
 * SPXW, SPX and RUT prints arrive through the `flow_alerts` channel, so they are **Group A** and
 * always carried an `event_at`; and #2723 retired the `event_at` half of the reasoning outright.
 * Measured on the live tape: **160 index-root prints reached the candidate set — SPXW 61, SPY 79,
 * SPX 18, RUT 2** — of which **81 can never be graded**. They were counted in the reported
 * `gradeable` denominator and spent slots out of the 800-row sample budget on fetches that return
 * nothing.
 *
 * SPY IS DELIBERATELY ABSENT. It is an ETF, it is in the equity namespace, and it grades normally.
 * The old comment's grouping of "SPX/SPXW/NDX/RUT/VIX" never included it either — but a reader
 * skimming "index roots" would reasonably have swept SPY in, dropping 79 gradeable rows.
 *
 * The list is a floor, not a guarantee of completeness, which is why `ungradedTickers` below exists:
 * an unlisted root must SURFACE as a named zero-graded ticker rather than silently shrink the
 * sample.
 */
export const NON_EQUITY_ROOTS = Object.freeze(["SPX", "SPXW", "NDX", "RUT", "VIX", "XSP"]);

/** Can this ticker be graded on equity minute bars at all? */
export function isEquityGradeable(ticker) {
  return !NON_EQUITY_ROOTS.includes(String(ticker ?? "").toUpperCase());
}

/**
 * Split candidates into what can be graded and what structurally cannot.
 *
 * Returns the excluded rows' tickers WITH counts rather than a bare number: "81 excluded" invites
 * the reader to assume noise, while "SPXW 61, SPX 18, RUT 2" is checkable and shows immediately if
 * something unexpected is being dropped. Same rule this probe already applies to buckets it refuses
 * to score (n<30) — name what you dropped.
 */
export function partitionGradeable(rows) {
  const gradeable = [];
  const excluded = new Map();
  for (const r of rows ?? []) {
    if (isEquityGradeable(r?.ticker)) gradeable.push(r);
    else excluded.set(r.ticker, (excluded.get(r.ticker) ?? 0) + 1);
  }
  return {
    gradeable,
    excludedCount: (rows ?? []).length - gradeable.length,
    excludedByTicker: Array.from(excluded).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  };
}

/**
 * Tickers that reached grading and produced ZERO graded rows.
 *
 * The backstop for `NON_EQUITY_ROOTS` being incomplete. A root nobody listed still gets fetched,
 * still returns nothing, and would otherwise just quietly shrink the graded count — which reads as
 * thin data rather than as a symbol the probe cannot price. Named here so it is visible on every
 * run. `minRows` avoids reporting a ticker that simply had one print outside bar tolerance.
 */
/**
 * Map a graded helix_signal_outcomes row to the probe's `{ win, favorablePct, changePct }` shape.
 * Uses the job's official outcome (continued/reversed/flat), not a Polygon replay.
 * Flat and pending return null — they must not dilute bucket win rates.
 */
export function ledgerOutcomeToGraded(direction, outcome) {
  if (direction !== "bullish" && direction !== "bearish") return null;
  if (outcome === "pending" || outcome === "flat") return null;
  if (outcome === "continued") {
    return { changePct: 1, favorablePct: 1, win: true };
  }
  if (outcome === "reversed") {
    return { changePct: -1, favorablePct: -1, win: false };
  }
  return null;
}

/**
 * Best HELIX conviction score on the flow tape for a ledger firing — same ticker, event_at within
 * `windowMs` of `firedAtMs`. Returns null when no scored print matches (never fabricates zero).
 */
export function matchFlowScoreForLedgerRow(
  ledgerRow,
  flows,
  windowMs = 30 * 60_000
) {
  const firedAtMs = Date.parse(ledgerRow?.fired_at ?? "");
  const ticker = String(ledgerRow?.ticker ?? "").toUpperCase();
  if (!Number.isFinite(firedAtMs) || !ticker) return null;

  let best = null;
  for (const f of flows ?? []) {
    if (String(f?.ticker ?? "").toUpperCase() !== ticker) continue;
    if (typeof f.score !== "number" || !Number.isFinite(f.score)) continue;
    const t = Date.parse(f.event_at ?? f.alerted_at ?? "");
    if (!Number.isFinite(t)) continue;
    if (Math.abs(t - firedAtMs) > windowMs) continue;
    if (best == null || f.score > best.score) best = f;
  }
  return best?.score ?? null;
}

export function ungradedTickers(graded, minRows = 3) {
  const tally = new Map();
  for (const g of graded ?? []) {
    const cur = tally.get(g.ticker) ?? { total: 0, graded: 0 };
    cur.total++;
    if (g.graded) cur.graded++;
    tally.set(g.ticker, cur);
  }
  return Array.from(tally)
    .filter(([, v]) => v.graded === 0 && v.total >= minRows)
    .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
    .map(([ticker, v]) => ({ ticker, prints: v.total }));
}
