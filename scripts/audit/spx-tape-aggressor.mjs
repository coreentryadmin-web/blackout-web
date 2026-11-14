#!/usr/bin/env node
/**
 * SPX tape aggressor measurement — does the SPX confluence engine's directional read
 * survive accounting for WHO was the aggressor?
 *
 * WHY THIS EXISTS (HISTORICAL — SEE "STATUS UPDATE" BELOW)
 * ───────────────
 * `tapeSkew` -> the "Live tape" factor (±12) used to score the last 8 flow prints by option
 * TYPE alone — `side === "call"` counted bull, `side === "put"` counted bear. Neither factor
 * asked whether the calls were BOUGHT or SOLD. A block of aggressively SOLD calls is bearish
 * on the rule this product already ships elsewhere (`printBias`, `flowDirection`), and was
 * scored as bullish conviction on the SPX desk.
 *
 * The HELIX lane measured the same defect shape market-wide on 2026-08-23 and found 44.6% of
 * tickers sign-flip once aggression is accounted for — **`SPXW` among them**. This probe asked
 * the narrower question the SPX lane actually needed answered: on the SPX/SPXW tape
 * specifically, (a) how much premium even CARRIES an aggressor reading, and (b) how often the
 * two rules disagree about the direction of the same window. That measurement (167/993 windows,
 * 16.8%, sign-flip) is what justified and shipped PR #2756 the same day.
 *
 * STATUS UPDATE (2026-11-14, oracle-parity audit): **PR #2756 already fixed this in production.**
 * `spx-signals.ts`'s "Live tape" factor no longer scores by option type alone — it imports and
 * calls the real `spxTapeSkew`/`spxTapeVerdict` (src/features/spx/lib/spx-tape-direction.ts),
 * which itself imports the shared `flowDirection` from helix-flow-aggression.ts. So
 * `typeOnlyDirection` below is NOT "the rule shipping today" any more — it is the RETIRED
 * pre-#2756 rule. Running this probe today measures sensitivity to REVERTING that fix, not a
 * live defect; a nonzero `windows_disagreeing` count here is no longer evidence of a bug. Kept
 * as a regression/sensitivity probe (and because the coverage measurement in section 1 below is
 * still live and useful), with the framing corrected so a future run is not misread as "the SPX
 * desk still has this bug." `aggressorSide`/the four-way direction table are now IMPORTED from
 * the real, shared `helix-flow-aggression.ts` instead of being a local, unverified copy of its
 * two named constants — so this probe can no longer silently drift from the rule it measures
 * against, the oracle-parity gap this same audit pass is hunting for across the repo.
 *
 * WHAT IT MEASURES (read-only, live prod)
 * ───────────────
 *  1. COVERAGE — share of SPX/SPXW prints and premium carrying a finite `ask_pct`. Without
 *     this the rest is meaningless: a rule that can only be applied to 3% of the tape is not
 *     an improvement, it is a silence.
 *  2. WHOLE-TAPE SPLIT — bullish/bearish/undetermined premium under the retired type-only rule
 *     vs. the real aggression-aware `flowDirection`.
 *  3. WINDOW DISAGREEMENT — replays the ACTUAL `tapeSkew`/`spxTapeVerdict` window (8 most recent
 *     flow prints, newest-first) over every 8-print window in the sample and counts how many
 *     windows the retired rule and the real shipped rule would have labeled differently.
 *
 * It deliberately does NOT propose a threshold or grade anything against forward returns —
 * that is a separate question. This answers only "do the two rules disagree, and on how much".
 *
 * READ-ONLY. One temp Clerk user, released before exit.
 *
 * Usage:
 *   node --import tsx scripts/audit/spx-tape-aggressor.mjs [--since-hours=168] [--limit=500]
 *                                             [--min-premium=50000] [--json]
 */
import { fetchAuditJson, releaseAuditClerkSession } from "./lib/audit-auth-fetch.mjs";
import { flowDirection as realFlowDirection } from "@/features/helix/lib/helix-flow-aggression";
import { spxFlowSkew, spxTapeVerdict } from "@/features/spx/lib/spx-tape-direction";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : dflt;
};
const JSON_OUT = args.includes("--json");
const BASE = flag("base", process.env.VALIDATE_BASE || "https://blackouttrades.com");
const SINCE_HOURS = Math.max(1, Number(flag("since-hours", 168)) || 168);
const LIMIT = Math.max(1, Number(flag("limit", 500)) || 500);
/** Matches the desk tape's own floor (`spxTapeMinPremium()`, SPX_TAPE_MIN_PREMIUM, default 50K),
 *  so the sample is the population `tapeSkew` actually scores rather than the whole raw tape. */
const MIN_PREMIUM = Math.max(0, Number(flag("min-premium", 50_000)) || 0);

/**
 * REAL production rule, imported, not re-derived — see the STATUS UPDATE above. `flowDirection`
 * already encodes the aggressorSide thresholds (ASK_SIDE_BOUGHT_PCT/ASK_SIDE_SOLD_PCT, 60/40) and
 * the four-way {CALL bought, CALL sold, PUT bought, PUT sold} table; adapting the row shape here
 * (ask_pct/option_type) is all this wrapper does.
 */
function aggressionAwareDirection(row) {
  return realFlowDirection({ option_type: row.option_type, ask_pct: row.ask_pct });
}

/** The RETIRED pre-#2756 rule: option type alone. No longer what production ships. */
function typeOnlyDirection(row) {
  const type = String(row.option_type ?? "").toUpperCase();
  if (type === "CALL") return "bullish";
  if (type === "PUT") return "bearish";
  return "undetermined";
}

/**
 * The RETIRED tapeSkew verdict for one window: bull/bear premium, 1.25x margin, and a $250K
 * floor — reproduced for the RETIRED type-only rule only (there is no production function left
 * that implements it; PR #2756 replaced it). The REAL, currently-shipped verdict is computed by
 * calling the real `spxFlowSkew`/`spxTapeVerdict` directly (see the window loop below) — not
 * reimplemented here, so this probe cannot drift from what production actually ships.
 */
function tapeVerdict(rows, directionOf) {
  let bull = 0;
  let bear = 0;
  for (const r of rows) {
    const d = directionOf(r);
    const prem = Number(r.premium) || 0;
    if (d === "bullish") bull += prem;
    else if (d === "bearish") bear += prem;
  }
  if (bull + bear <= 250_000) return "none";
  if (bull > bear * 1.25) return "bullish";
  if (bear > bull * 1.25) return "bearish";
  return "none";
}

function money(n) {
  return `$${(n / 1e6).toFixed(1)}M`;
}

async function main() {
  /** @type {Record<string, {rows: unknown[], truncated: boolean}>} */
  const byTicker = {};
  const rows = [];
  for (const ticker of ["SPX", "SPXW"]) {
    const res = await fetchAuditJson(
      BASE,
      `/api/market/flows?ticker=${ticker}&limit=${LIMIT}&since_hours=${SINCE_HOURS}` +
        `&min_premium=${MIN_PREMIUM}`
    );
    if (!res.ok) {
      console.error(`HARNESS: /api/market/flows?ticker=${ticker} -> HTTP ${res.status}`);
      return 2;
    }
    const flows = res.json?.flows;
    if (!Array.isArray(flows)) {
      console.error(`HARNESS: flows payload for ${ticker} is not an array`);
      return 2;
    }
    byTicker[ticker] = { rows: flows, truncated: Boolean(res.json?.has_more) };
    for (const f of flows) rows.push(f);
  }

  if (!rows.length) {
    console.error(`HARNESS: no SPX/SPXW prints in the last ${SINCE_HOURS}h — nothing to measure`);
    return 2;
  }

  // Newest-first, exactly as the desk tape orders before `tapeSkew` slices its 8.
  rows.sort((a, b) => new Date(b.alerted_at).getTime() - new Date(a.alerted_at).getTime());

  const hasAsk = (r) => r.ask_pct != null && Number.isFinite(Number(r.ask_pct));
  const sumPrem = (rs) => rs.reduce((s, r) => s + (Number(r.premium) || 0), 0);

  const coverage = {};
  for (const [ticker, { rows: rs, truncated }] of Object.entries(byTicker)) {
    const wa = rs.filter(hasAsk);
    coverage[ticker] = {
      prints: rs.length,
      prints_with_ask_pct: wa.length,
      print_coverage: rs.length ? wa.length / rs.length : 0,
      premium: sumPrem(rs),
      premium_with_ask_pct: sumPrem(wa),
      premium_coverage: sumPrem(rs) > 0 ? sumPrem(wa) / sumPrem(rs) : 0,
      truncated_by_limit: truncated,
    };
  }

  const split = (directionOf) => {
    const out = { bullish: 0, bearish: 0, undetermined: 0 };
    for (const r of rows) out[directionOf(r)] += Number(r.premium) || 0;
    return out;
  };
  const typeOnly = split(typeOnlyDirection);
  const aware = split(aggressionAwareDirection);

  // Every 8-print window, the exact slice size tapeSkew uses.
  const WINDOW = 8;
  let windows = 0;
  let disagree = 0;
  let flipped = 0; // both rules fire and point OPPOSITE ways — the worst case
  let silenced = 0; // shipped rule fires, aggression-aware cannot
  let woken = 0; // aggression-aware fires where the shipped rule was silent
  let minorityReadable = 0; // windows where unreadable premium exceeds readable premium
  for (let i = 0; i + WINDOW <= rows.length; i++) {
    const w = rows.slice(i, i + WINDOW);
    const a = tapeVerdict(w, typeOnlyDirection); // retired pre-#2756 rule
    // Real, currently-shipped rule — called directly, not re-derived, so this can't drift.
    const b = spxTapeVerdict(spxFlowSkew(w)).verdict;
    windows++;
    const readable = sumPrem(w.filter((r) => aggressionAwareDirection(r) !== "undetermined"));
    if (readable < sumPrem(w) - readable) minorityReadable++;
    if (a === b) continue;
    disagree++;
    if (a !== "none" && b !== "none") flipped++;
    else if (a !== "none" && b === "none") silenced++;
    else woken++;
  }

  const result = {
    base: BASE,
    since_hours: SINCE_HOURS,
    min_premium: MIN_PREMIUM,
    prints: rows.length,
    coverage_by_ticker: coverage,
    split_type_only: typeOnly,
    split_aggression_aware: aware,
    windows,
    windows_disagreeing: disagree,
    windows_sign_flipped: flipped,
    windows_silenced: silenced,
    windows_woken: woken,
    windows_unreadable_premium_majority: minorityReadable,
  };

  if (JSON_OUT) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }

  console.log(
    `SPX TAPE AGGRESSOR — ${BASE}, last ${SINCE_HOURS}h, min_premium $${(MIN_PREMIUM / 1e3).toFixed(0)}K`
  );
  console.log("");
  console.log("  ask_pct COVERAGE BY TICKER");
  for (const [ticker, c] of Object.entries(coverage)) {
    console.log(
      `    ${ticker.padEnd(5)} ${String(c.prints).padStart(4)} prints  ` +
        `${(c.print_coverage * 100).toFixed(1).padStart(5)}% of prints  ` +
        `${(c.premium_coverage * 100).toFixed(1).padStart(5)}% of premium  ` +
        `${money(c.premium)}` +
        (c.truncated_by_limit ? `  [TRUNCATED at limit=${LIMIT} — more rows exist]` : "")
    );
  }
  console.log("");
  console.log("  WHOLE-TAPE SPLIT (both tickers)");
  console.log(
    `    option_type alone (RETIRED)  bull ${money(typeOnly.bullish)}  bear ${money(typeOnly.bearish)}  undetermined ${money(typeOnly.undetermined)}`
  );
  console.log(
    `    aggression-aware (SHIPPED)   bull ${money(aware.bullish)}  bear ${money(aware.bearish)}  undetermined ${money(aware.undetermined)}`
  );
  console.log("");
  console.log(`  TAPE-FACTOR WINDOWS (${WINDOW}-print, the slice tapeSkew/spxTapeVerdict scores)`);
  console.log(`    windows                  ${windows}`);
  console.log(
    `    disagreeing              ${disagree} (${windows ? ((disagree / windows) * 100).toFixed(1) : "0.0"}%)`
  );
  console.log(`      SIGN-FLIPPED           ${flipped}  <- retired rule would have scored ±12 the wrong way`);
  console.log(`      SILENCED               ${silenced}  <- retired rule fires, real rule can't say`);
  console.log(`      WOKEN                  ${woken}  <- real rule speaks where the retired rule was mute`);
  console.log(
    `    unreadable premium >50%  ${minorityReadable} (${windows ? ((minorityReadable / windows) * 100).toFixed(1) : "0.0"}%)`
  );

  return 0;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`HARNESS: ${err?.message ?? err}`);
  code = 2;
}
await releaseAuditClerkSession().catch(() => {});
process.exit(code);
