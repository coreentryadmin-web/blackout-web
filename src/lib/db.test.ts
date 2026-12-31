import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import type { PoolClient } from "pg";
import {
  mapAlertAuditTrailRow,
  computeSafePgPoolMaxDefault,
  guardCheckedOutClient,
  parseZeroDteRejectionCounterfactual,
  deleteFromOptionalTable,
} from "./db";

test("mapAlertAuditTrailRow: converts NUMERIC confidence_score (a string from node-pg) to a real number", () => {
  const row = mapAlertAuditTrailRow({
    id: "42",
    alert_type: "zerodte",
    ticker: "nvda",
    direction: "long",
    fired_at: "2026-07-01T14:30:00.000Z",
    confidence_score: "82.5",
    confidence_label: "high",
    trigger_reason: "aggression spike",
    outcome: "target",
  });
  assert.equal(row.id, 42);
  assert.equal(typeof row.confidence_score, "number");
  assert.equal(row.confidence_score, 82.5);
});

test("mapAlertAuditTrailRow: null direction/confidence/trigger_reason/outcome stay null, not 'null' strings", () => {
  const row = mapAlertAuditTrailRow({
    id: 1,
    alert_type: "nighthawk_rejected",
    ticker: "TSLA",
    direction: null,
    fired_at: "2026-07-01T00:00:00.000Z",
    confidence_score: null,
    confidence_label: null,
    trigger_reason: null,
    outcome: null,
  });
  assert.equal(row.direction, null);
  assert.equal(row.confidence_score, null);
  assert.equal(row.confidence_label, null);
  assert.equal(row.trigger_reason, null);
  assert.equal(row.outcome, null);
});

test("mapAlertAuditTrailRow: fired_at normalizes to an ISO string regardless of the driver's returned format", () => {
  const row = mapAlertAuditTrailRow({
    id: 1,
    alert_type: "zerodte",
    ticker: "SPY",
    direction: "short",
    fired_at: "2026-07-01T14:30:00.000Z",
    confidence_score: 50,
    confidence_label: "medium",
    trigger_reason: null,
    outcome: "pending",
  });
  assert.equal(row.fired_at, "2026-07-01T14:30:00.000Z");
});

// Regression: PG_POOL_MAX's fallback default used to be a flat 5, uncoupled from PgBouncer's
// actual backend budget or REPLICA_COUNT. Production explicitly overrode it to 15, and with 5
// live replicas that's 75 total connections against a documented 20-backend PgBouncer budget —
// a real 3.75x oversubscription a prior "Query read timeout" investigation missed by modeling
// the ceiling off the code default instead of the real production override.
test("computeSafePgPoolMaxDefault: divides the documented PgBouncer budget across live replicas", () => {
  assert.equal(computeSafePgPoolMaxDefault(20, 5), 4);
  assert.equal(computeSafePgPoolMaxDefault(20, 1), 20);
  assert.equal(computeSafePgPoolMaxDefault(20, 4), 5);
});

test("computeSafePgPoolMaxDefault: clamps to a floor of 1 for absurd replica counts", () => {
  assert.equal(computeSafePgPoolMaxDefault(20, 1000), 1);
  assert.equal(computeSafePgPoolMaxDefault(20, 0), 20, "replicaCount<=1 must not divide by zero");
});

// Regression for the 2026-09-04 audit finding: two independently-deployed ECS services
// (blackout-production-web: 8 replicas x PG_POOL_MAX=2, blackout-production-market-worker: 1 x 4)
// each self-checked ONLY their own env vars and each passed in isolation, yet together they
// already consumed the FULL shared PgBouncer/RDS-Proxy budget (16+4=20) with zero headroom —
// confirmed live via CloudWatch (2740 "Connection terminated due to connection timeout" events in
// one 10-minute window on 2026-09-01, correlating exactly with the web service's RunningTaskCount
// spiking to 9-10 against a MaxCapacity of 12 that its own pool math never saw, since it only read
// the 8-replica floor). `reservedForOtherServices` lets one service's own budget math account for
// a sibling's known consumption; omitting it (the default) reproduces the exact prior behavior.
test("computeSafePgPoolMaxDefault: reservedForOtherServices carves out a sibling service's known consumption", () => {
  // market-worker consumes 4 of the shared 20-slot budget — web's own math (5 replicas) should
  // divide the REMAINING 16 across its replicas (=3), not the full 20 (which would floor to 4).
  assert.equal(computeSafePgPoolMaxDefault(20, 5, 4), 3);
  assert.equal(computeSafePgPoolMaxDefault(20, 5, 0), 4, "explicit 0 matches the omitted-arg default (pre-fix result)");
});

test("computeSafePgPoolMaxDefault: reservedForOtherServices is omittable and preserves the exact prior (pre-fix) result", () => {
  assert.equal(computeSafePgPoolMaxDefault(20, 5), computeSafePgPoolMaxDefault(20, 5, 0));
  assert.equal(computeSafePgPoolMaxDefault(20, 4), computeSafePgPoolMaxDefault(20, 4, 0));
});

test("computeSafePgPoolMaxDefault: reservedForOtherServices never divides by less than 1 available slot, even if it exceeds the whole budget", () => {
  assert.equal(computeSafePgPoolMaxDefault(20, 5, 999), 1, "an absurd reservation must not go negative or throw");
});

test("computeSafePgPoolMaxDefault: a negative reservedForOtherServices is treated as 0, never adds slots back", () => {
  assert.equal(computeSafePgPoolMaxDefault(20, 5, -10), computeSafePgPoolMaxDefault(20, 5, 0));
});

test("SAFE_PG_POOL_MAX_DEFAULT wiring actually uses REPLICA_COUNT_MAX_FOR_POOL and PGBOUNCER_RESERVED_FOR_OTHER_SERVICES, not just the floor", () => {
  // Module-load-time env-derived constants can't be re-imported with different env in this
  // process, so this pins the WIRING (source text) rather than re-deriving the values — the pure
  // function itself is exhaustively covered above. Guards against the module-level call site
  // silently reverting to the pre-fix two-argument call while the function signature stays intact.
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  assert.match(
    src,
    /const SAFE_PG_POOL_MAX_DEFAULT = computeSafePgPoolMaxDefault\(\s*PGBOUNCER_BACKEND_BUDGET,\s*REPLICA_COUNT_MAX_FOR_POOL,\s*PGBOUNCER_RESERVED_FOR_OTHER_SERVICES\s*\);/,
    "SAFE_PG_POOL_MAX_DEFAULT must be derived from the autoscaling ceiling and the reserved-for-siblings budget, not just the floor"
  );
});

test("upsertZeroDteSetupLog: direction/top_strike/expiry are pinned (COALESCE-guarded) in the ON CONFLICT UPDATE", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  // WS-01 extracted the one-and-only upsert SQL into the module-level const
  // ZERODTE_SETUP_LOG_UPSERT_SQL (shared byte-identical by BOTH the plain pooled path
  // upsertZeroDteSetupLog AND the atomic transactional path commitFreshZeroDteRowsAtomic),
  // so pin the COALESCE guard against that single source — it's where the SQL now lives and
  // guarantees neither path can drift the pinning.
  const upsertBody = src.slice(
    src.indexOf("const ZERODTE_SETUP_LOG_UPSERT_SQL"),
    src.indexOf("RETURNING (xmax = 0) AS inserted")
  );
  assert.match(
    upsertBody,
    /direction\s*=\s*COALESCE\(zerodte_setup_log\.direction,\s*EXCLUDED\.direction\)/
  );
  assert.match(
    upsertBody,
    /top_strike\s*=\s*COALESCE\(zerodte_setup_log\.top_strike,\s*EXCLUDED\.top_strike\)/
  );
  assert.match(
    upsertBody,
    /expiry\s*=\s*COALESCE\(zerodte_setup_log\.expiry,\s*EXCLUDED\.expiry\)/
  );
  assert.match(upsertBody, /entry_premium\s*=\s*COALESCE\(zerodte_setup_log\.entry_premium,\s*EXCLUDED\.entry_premium\)/);
  assert.match(upsertBody, /flow_avg_fill\s*=\s*COALESCE\(zerodte_setup_log\.flow_avg_fill,\s*EXCLUDED\.flow_avg_fill\)/);
  assert.match(upsertBody, /plan_json\s*=\s*COALESCE\(zerodte_setup_log\.plan_json,\s*EXCLUDED\.plan_json\)/);
});

// ─── SEV-2 (FINDINGS 2026-10-15, Ask Largo/Night Hawk standing mandate): zerodte_setup_log's
// premium watermarks must be BRACKETED BY ENTRY — the EXACT SAME shape FINDINGS 2026-08-06 already
// fixed on swing_positions, never ported to this table (a THIRD table found with this bug the same
// session as the banger_positions companion fix). Live proof 2026-10-15 (GET
// /api/market/zerodte/board, 30-row ledger): CRWV (trough 1.80 > entry 1.77), FLEX (peak 2.38 <
// entry 2.40), APLD (peak 0.56 < entry 0.59) — arithmetically impossible, since the entry fill
// itself IS an observed mark of the contract. ──────────────────────────────────────────────────

test("ZERODTE_SETUP_LOG_UPSERT_SQL: SEEDS peak_premium/trough_premium from entry_premium ($13) at insert, and does NOT pin them on the ON CONFLICT re-touch", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("const ZERODTE_SETUP_LOG_UPSERT_SQL");
  const stmt = src.slice(start, src.indexOf("RETURNING (xmax = 0) AS inserted", start));
  assert.match(
    stmt,
    /entry_context, feature_vector, peak_premium, trough_premium,\s*\n\s*first_flagged_at, last_seen_at/
  );
  // Both seeded from $13 — the entry_premium placeholder — not a fresh param or a literal.
  assert.match(stmt, /VALUES \(\$1,\$2,\$3,\$4,\$5,\$6,\$6,\$7,\$8,\$9,\$10,\$11,\$11,\$12,\$13,\$14,\$15,\$16,\$17,\$18,\$13,\$13,NOW\(\),NOW\(\)\)/);
  // peak_premium/trough_premium must NOT appear in the ON CONFLICT DO UPDATE SET clause — a
  // re-running scan must never rewind an already-ratcheted extreme (the live ratchet owns these
  // after insert, same discipline as swing_positions/banger_positions).
  const updateSet = stmt.slice(stmt.indexOf("DO UPDATE SET"));
  assert.ok(!/\bpeak_premium\s*=/.test(updateSet), "peak_premium must not be written in the ON CONFLICT UPDATE");
  assert.ok(!/\btrough_premium\s*=/.test(updateSet), "trough_premium must not be written in the ON CONFLICT UPDATE");
});

test("upsertZeroDteSetupLog's batched multi-row INSERT carries the SAME peak/trough seed as the shared single-row SQL", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function upsertZeroDteSetupLog");
  const fn = src.slice(start, src.indexOf("\nexport ", start + 1));
  assert.match(
    fn,
    /entry_context, feature_vector, peak_premium, trough_premium,\s*\n\s*first_flagged_at, last_seen_at/
  );
  // The tuple template reuses the entry_premium offset ($\{b+13\}) twice more, same convention as
  // the existing $\{b+6\}/$\{b+11\} reuses for score_max/underlying_latest.
  assert.match(
    fn,
    /\$\$\{b \+ 17\},\$\$\{b \+ 18\},\$\$\{b \+ 13\},\$\$\{b \+ 13\},NOW\(\),NOW\(\)\)/
  );
});

test("ensureSchema: the zerodte_setup_log watermark backfill only ever WIDENS the bracket, and converges to a no-op", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("UPDATE zerodte_setup_log\n       SET peak_premium");
  const stmt = src.slice(start, src.indexOf("Context-at-entry (decision doc C-2)", start));
  assert.ok(stmt.length > 0, "the converge backfill must exist in ensureSchema");
  // GREATEST on the peak / LEAST on the trough: a genuinely-ratcheted extreme can never be narrowed.
  assert.match(stmt, /peak_premium = GREATEST\(COALESCE\(peak_premium, entry_premium\), entry_premium\)/);
  assert.match(stmt, /trough_premium = LEAST\(COALESCE\(trough_premium, entry_premium\), entry_premium\)/);
  // Guarded so a converged table matches zero rows — safe to re-run on every boot.
  assert.match(stmt, /WHERE entry_premium IS NOT NULL/);
  assert.match(stmt, /peak_premium < entry_premium/);
  assert.match(stmt, /trough_premium > entry_premium/);
  // NEVER fabricates: a row with no entry premium (e.g. an iron condor) has no observed mark to
  // bracket around, so it is left entirely alone rather than seeded from a mark it never traded at.
  assert.doesNotMatch(stmt, /entry_premium IS NULL/);
});

// P0 one-way commit door (fix/zerodte-status-latch): status transitions in
// updateZeroDteLiveState only move FORWARD along the real ladder derivePlayStatus
// (zerodte/plan.ts) encodes — OPEN ↔ HOLD are the same live rung (the mark drifting
// in/out of the entry band, legitimate both ways), TRIM is sticky, CLOSED terminal.
// Two independent writers share this UPDATE (the ~2-min cron sync in zerodte/scan.ts
// and the ~1s live-marks lane, each with its OWN latch memo / possibly stale row
// snapshot), so the regression guard has to live IN the SQL — a JS-side check reads
// a status that may already be stale by the time the write lands. Same
// source-inspection idiom as the upsert COALESCE-pin test above (no PG in CI).
test("updateZeroDteLiveState: SQL status CASE is monotonic — CLOSED terminal, TRIM never regresses to OPEN/HOLD", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function updateZeroDteLiveState");
  assert.ok(start > 0, "updateZeroDteLiveState exists");
  const body = src.slice(start, src.indexOf("stampZeroDteExitContext"));
  // CLOSED is terminal (#321) — any write against a CLOSED row keeps CLOSED.
  assert.match(body, /WHEN status = 'CLOSED' THEN status/);
  // TRIM never demotes back to the live rung: a stale writer (pre-target-tag latch)
  // deriving OPEN/HOLD must not un-trim a play members were already told to trim.
  assert.match(body, /WHEN status = 'TRIM' AND \$3 IN \('OPEN','HOLD'\) THEN status/);
  // Legitimate forward/live transitions still pass through.
  assert.match(body, /ELSE \$3/);
  // The mark + peak/trough latches still land even when the status write is dropped
  // (real quote data must never be discarded by the status guard).
  assert.match(body, /GREATEST\(COALESCE\(peak_premium, \$4\), \$4\)/);
  assert.match(body, /LEAST\(COALESCE\(trough_premium, \$4\), \$4\)/);
});

// FIX (2026-09-01, ZERODTE_TRIM_BANK_LIVE): trims_taken must be a monotonic latch
// (GREATEST), never a plain overwrite — two independent writers (the ~1s live-marks
// lane and the ~2-min scan.ts cron sync) share this UPDATE, same as peak/trough
// above, and a stale writer's lower count must never un-bank a tranche a fresher
// writer already persisted. It must also freeze once CLOSED (same pattern as the
// other mark-anchored columns) and be skipped entirely (not zeroed) on a tick that
// doesn't report a trim, or every ordinary heartbeat write would silently regress it.
test("updateZeroDteLiveState: trims_taken is a monotonic GREATEST latch, frozen at CLOSED, untouched when omitted", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function updateZeroDteLiveState");
  assert.ok(start > 0, "updateZeroDteLiveState exists");
  const body = src.slice(start, src.indexOf("stampZeroDteExitContext"));

  const trimsIdx = body.indexOf("trims_taken = CASE");
  assert.ok(trimsIdx > 0, "trims_taken SET clause present");
  const clause = body.slice(trimsIdx, body.indexOf("END", trimsIdx) + 3);

  assert.match(clause, /WHEN status = 'CLOSED' THEN trims_taken/, "frozen once closed, same as peak/trough");
  assert.match(
    clause,
    /WHEN \$5::int IS NOT NULL THEN GREATEST\(trims_taken, \$5::int\)/,
    "a reported count can only raise the latch, never overwrite/regress it"
  );
  assert.match(clause, /ELSE trims_taken/, "omitted ($5 IS NULL) leaves the column untouched, not zeroed");

  // The new 5th bind param must actually be threaded through to the query call.
  const paramsMatch = body.match(/\[sessionDate, ticker\.toUpperCase\(\), s\.status, s\.mark, s\.trimsTaken \?\? null\]/);
  assert.ok(paramsMatch, "s.trimsTaken must be bound as the 5th query param, defaulting to null when omitted");
});

// PR-N1 (P0, docs/audit/NIGHTHAWK-OVERNIGHT-DECISION.md §0.1): ensureSchema used to
// re-issue nighthawk_play_outcomes_outcome_check TWICE — the correct DROP+ADD (with
// 'unfilled') right after the table DDL, then a stale pre-'unfilled' copy ~270 lines
// later that, running last, clobbered the constraint back on every boot. Every
// `outcome = 'unfilled'` grade write then threw, leaving 12 rows permanently
// "pending" while the cron logged ok. Pin: the CHECK is ADDed exactly once, its
// DROP is paired exactly once, and the allowed set is the full 6-outcome union
// resolveOutcome (play-outcomes.ts) can emit. Same source-inspection idiom as the
// tests above (no PG in CI).
// fix/zerodte-aggression-askpct-plumbing (P1): UW does NOT send `ask_side_pct` on the
// flow_alerts feed (live-verified 2026-07-24: 0/2780 rows), so fetchRecentFlows' old
// `(raw_payload->>'ask_side_pct')::numeric AS ask_pct` returned NULL on every row — which
// pinned board.ts aggressionWeight to the neutral 0.5 for every ticker (dead
// SETUP_MIN_AGGR_SHARE gate + direction not aggressor-confirmed). The read path must instead
// DERIVE ask_pct from total_ask_side_prem/total_bid_side_prem (100% coverage) as a 0-100 pct,
// mirroring askPctFromTwoSidedPremium() in flow-raw-fields.ts so REST rows match SSE rows. Raw
// PG is blocked in CI, so pin the SQL by source inspection (same idiom as the tests above).
test("fetchRecentFlows: ask_pct = COALESCE(ask_side_pct, ask/(ask+bid)*100) with a NULLIF divide-by-zero guard", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const fnStart = src.indexOf("export async function fetchRecentFlows");
  assert.ok(fnStart > 0, "fetchRecentFlows exists");
  const body = src.slice(fnStart, src.indexOf("FROM flow_alerts", fnStart));

  // The broken single-field read (the bug) must be gone — it produced NULL on 100% of prod rows.
  assert.doesNotMatch(
    body,
    /\(raw_payload->>'ask_side_pct'\)::numeric AS ask_pct/,
    "the bare ask_side_pct read is the bug — it must be replaced by the COALESCE derivation"
  );

  // Isolate the ask_pct SELECT expression: the COALESCE(...) that ends in "AS ask_pct".
  const askPctIdx = body.indexOf("AS ask_pct");
  assert.ok(askPctIdx > 0, "ask_pct column still selected");
  const expr = body.slice(body.lastIndexOf("COALESCE(", askPctIdx), askPctIdx);
  assert.match(expr, /ask_side_pct/, "primary branch still prefers a real ask_side_pct");
  assert.match(expr, /total_ask_side_prem/, "derived numerator = ask-side premium");
  assert.match(expr, /total_bid_side_prem/, "derived denominator adds bid-side premium");
  assert.match(expr, /\*\s*100 END/, "scaled to the 0-100 ask_pct scale (aggressionWeight 60/45), not 0-1");
  assert.match(
    expr,
    /NULLIF\(\s*\(raw_payload->>'total_ask_side_prem'\)::numeric[\s\S]*?total_bid_side_prem[\s\S]*?,\s*0\)/,
    "NULLIF guards a zero two-sided total -> NULL, never 0 (0 would read as 100% sold)"
  );
});

// Multi-day contract history drilldown (HELIX operator mandate 2026-09-02) needed
// fetchRecentFlows to scope to ONE contract (ticker+strike+expiry+option_type) over a wide
// date range, rather than the whole tape — added strike/expiry/option_type as optional filter
// params, following the exact same clause-push pattern as the existing ticker/min_premium/
// max_dte/before filters right above them. Raw PG is blocked in CI, so pin by source
// inspection (same idiom as the ask_pct test above).
test("fetchRecentFlows: strike/expiry/option_type are optional, parameterized, additive filters", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const fnStart = src.indexOf("export async function fetchRecentFlows");
  assert.ok(fnStart > 0, "fetchRecentFlows exists");
  const body = src.slice(fnStart, src.indexOf("FROM flow_alerts", fnStart));

  // Each new filter is a parameterized clause ($N), never raw string interpolation of the
  // caller's value into the SQL text — the same discipline every existing clause here uses.
  assert.match(body, /clauses\.push\(`strike = \$\$\{i\+\+\}`\)/, "strike is parameterized");
  assert.match(body, /clauses\.push\(`expiry = \$\$\{i\+\+\}::date`\)/, "expiry is parameterized and cast to date");
  assert.match(
    body,
    /clauses\.push\(`UPPER\(option_type\) = \$\$\{i\+\+\}`\)/,
    "option_type is parameterized and case-normalized to match stored values"
  );

  // Each is gated so an existing caller that never passes these params gets byte-identical
  // behavior — additive, not a rewrite of the existing filter set.
  assert.match(body, /if \(params\.strike != null && Number\.isFinite\(params\.strike\)\)/);
  assert.match(body, /if \(params\.expiry\)/);
  assert.match(body, /if \(params\.option_type\)/);
});

test("ensureSchema: nighthawk play-outcome CHECK issued exactly once, allowed set includes 'unfilled'", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const adds = src.match(/ADD CONSTRAINT nighthawk_play_outcomes_outcome_check/g) ?? [];
  assert.equal(
    adds.length,
    1,
    "the outcome CHECK must be ADDed exactly once — a later duplicate silently wins on every boot"
  );
  const drops = src.match(/DROP CONSTRAINT IF EXISTS nighthawk_play_outcomes_outcome_check/g) ?? [];
  assert.equal(drops.length, 1, "exactly one DROP, paired with the single ADD");

  // The single surviving ADD must allow everything resolveOutcome can write.
  const addIdx = src.indexOf("ADD CONSTRAINT nighthawk_play_outcomes_outcome_check");
  const stmt = src.slice(addIdx, src.indexOf(")", src.indexOf("CHECK", addIdx) + 1) + 1);
  for (const outcome of ["target", "stop", "open", "ambiguous", "pending", "unfilled"]) {
    assert.ok(stmt.includes(`'${outcome}'`), `outcome CHECK must allow '${outcome}' — got: ${stmt}`);
  }
  // And the fix ordering that makes the DROP+ADD meaningful: it must run AFTER the
  // CREATE TABLE whose inline column CHECK (auto-named the same) lacks 'unfilled'.
  assert.ok(
    addIdx > src.indexOf("CREATE TABLE IF NOT EXISTS nighthawk_play_outcomes"),
    "the re-issue must follow the table DDL it upgrades"
  );
});

test("ensureSchema: the api_telemetry seq bootstrap is forward-only, never an unconditional rewind", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");

  // REGRESSION GUARD (live: 24 dropped telemetry rows, 2026-07-29..08-06). The bootstrap must
  // never rewind api_telemetry_events_seq_id_seq: an unconditional setval to MAX(seq_id)+1 races
  // every OTHER running task's uncommitted nextval and re-issues a seq_id that is already taken,
  // which violates api_telemetry_events_pkey. The INSERT's ON CONFLICT covers only the event_id
  // UNIQUE index, so the losing row is lost, not deduped.
  const bootstrap = src.slice(
    src.indexOf("CREATE SEQUENCE IF NOT EXISTS api_telemetry_events_seq_id_seq"),
    src.indexOf("CREATE TABLE IF NOT EXISTS admin_audit_log")
  );
  assert.ok(bootstrap.length > 0, "api_telemetry seq bootstrap block not found");

  assert.equal(
    (bootstrap.match(/PERFORM setval\(/g) ?? []).length,
    1,
    "exactly one setval on the telemetry sequence"
  );
  assert.ok(
    !/SELECT\s+setval\(/.test(bootstrap),
    "a bare top-level `SELECT setval(...)` is the unguarded form this test exists to keep out"
  );
  assert.match(
    bootstrap,
    /IF\s+next_val\s*<=\s*max_id\s+THEN/,
    "the setval must be guarded by 'sequence is behind the table' — an unguarded setval is the bug"
  );
  // The guard is only sound if next_val accounts for is_called: a freshly-consumed sequence has
  // last_value == the value already handed out, so the NEXT value is last_value + 1.
  assert.match(
    bootstrap,
    /CASE\s+WHEN\s+is_called\s+THEN\s+last_value\s*\+\s*1\s+ELSE\s+last_value\s+END/,
    "next_val must be derived from last_value/is_called, not last_value alone"
  );
});

test("persistApiTelemetryEvent: never supplies seq_id — the PRIMARY KEY is the sequence's to assign", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./api-telemetry-persist.ts", import.meta.url)),
    "utf8"
  );
  const insert = src.slice(src.indexOf("INSERT INTO api_telemetry_events"), src.indexOf("ON CONFLICT"));
  assert.ok(insert.length > 0, "telemetry INSERT not found");
  assert.ok(
    !/\bseq_id\b/.test(insert),
    "an app-assigned seq_id would reintroduce the legacy collision this migration exists to retire"
  );
});

// FINDINGS 2026-08-11 (P1, manufactured outcome): `last_mark = COALESCE($4, last_mark)` is
// correct on its own — a stale tick must never discard a good mark — but it makes "no quote was
// EVER seen" indistinguishable from "quoted, and it equals entry". A row is seeded with its entry
// premium, so a contract whose quote never arrives keeps showing entry forever, reports P&L of
// exactly 0.00%, and CLOSES as a breakeven. That happened live: RIOT held 0.93 for 77 minutes and
// graded breakeven while the contract traded 0.24 -> 1.48 (76 of 84 minute bars >$0.05 away).
// A manufactured breakeven is not neutral — it enters the record as a non-loss, flattering win
// rate AND withholding a real outcome from calibration.
// The stamp must be CONDITIONAL: writing it unconditionally would say "observed just now" on
// precisely the ticks where nothing was observed, i.e. re-create the bug in a new column.
test("both live-state writers stamp last_mark_at ONLY when a real mark arrives", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");

  // The column has to exist before either writer can stamp it.
  assert.match(src, /ADD COLUMN IF NOT EXISTS last_mark_at TIMESTAMPTZ/);

  // Writer 1: the 0DTE live-marks / cron-sync lane ($4 is the mark).
  const zStart = src.indexOf("export async function updateZeroDteLiveState");
  assert.ok(zStart > 0, "updateZeroDteLiveState exists");
  const zBody = src.slice(zStart, src.indexOf("stampZeroDteExitContext"));
  assert.match(
    zBody,
    /last_mark_at = CASE\s*\n\s*WHEN status = 'CLOSED' THEN last_mark_at\s*\n\s*WHEN \$4 IS NOT NULL THEN now\(\)\s*\n\s*ELSE last_mark_at\s*\n\s*END/
  );
  // The COALESCE it disambiguates must still be there — the stamp ADDS a fact, it does not
  // change which marks are kept (for an OPEN/HOLD/TRIM row; see the CLOSED-freeze test below).
  assert.match(zBody, /last_mark = CASE WHEN status = 'CLOSED' THEN last_mark ELSE COALESCE\(\$4, last_mark\) END/);

  // Writer 2: the swing/other ledger lane ($3 is the mark). Both writers or neither — a row
  // updated only by the unstamped one would be indistinguishable from a never-quoted row.
  assert.match(src, /last_mark_at = CASE WHEN \$3 IS NOT NULL THEN now\(\) ELSE last_mark_at END/);
});

// BUG FIX (2026-08-27, live evidence: MSTR closed "thesis" at a real exit_pnl_pct of +1.61%
// but the board displayed live_pnl_pct -3.23%): the status CASE above was already terminal at
// CLOSED, but last_mark/peak_premium/trough_premium were NOT — the ~1s live-marks poller's
// 10s-stale active-set cache (ACTIVE_SET_TTL_MS, live-marks.ts) can still believe a just-closed
// row is OPEN/HOLD for up to that window and heartbeat-persists a fresh quote into it anyway.
// reconcileLedgerLivePnlPct (marks-math.ts) reads last_mark directly for every closed_reason
// other than "stopped"/condor, so the member-visible "realized" P&L kept drifting — and could
// flip sign — for several seconds after the trade was actually decided. All four mark-anchored
// columns must freeze the instant the row's OWN pre-update status is already CLOSED.
test("updateZeroDteLiveState: last_mark/last_mark_at/peak_premium/trough_premium all freeze once status is already CLOSED", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function updateZeroDteLiveState");
  assert.ok(start > 0, "updateZeroDteLiveState exists");
  const body = src.slice(start, src.indexOf("stampZeroDteExitContext"));
  assert.match(body, /last_mark = CASE WHEN status = 'CLOSED' THEN last_mark ELSE COALESCE\(\$4, last_mark\) END/);
  assert.match(body, /WHEN status = 'CLOSED' THEN last_mark_at/);
  assert.match(body, /WHEN status = 'CLOSED' THEN peak_premium/);
  assert.match(body, /WHEN status = 'CLOSED' THEN trough_premium/);
});

// Pool-teardown race: dbQuery must only reset the pool instance IT queried on, so a concurrent
// caller's retry cannot end a pool another subsystem is still mid-flight on (2026-09-01 ops #3257).
test("dbQuery: resetPoolForRetry is identity-guarded against concurrent pool replacement", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const dbQueryStart = src.indexOf("export async function dbQuery");
  assert.ok(dbQueryStart > 0, "dbQuery exists");
  const dbQueryBody = src.slice(dbQueryStart, dbQueryStart + 1200);
  assert.match(dbQueryBody, /const activePool = await getPool\(\)/);
  assert.match(dbQueryBody, /await resetPoolForRetry\(activePool\)/);
  const resetStart = src.indexOf("async function resetPoolForRetry");
  assert.ok(resetStart > 0, "resetPoolForRetry exists");
  const resetBody = src.slice(resetStart, resetStart + 500);
  assert.match(resetBody, /if \(failedPool && pool !== failedPool\) return/);
});

// BUG FIX (2026-09-03, live evidence: `[cron-run/spx-evaluate] log failed: Error: Cannot use a
// pool after calling end on the pool` fired twice in production ECS logs during one RTH session).
// recordCronJobRun used a raw `(await getPool()).query(...)` for both its insert and its retention
// prune, bypassing dbQuery's transient-error retry entirely — so the exact pool-teardown race
// isTransientPgError's own comment documents (a caller mid-flight on a pool another concurrent
// caller just reset) surfaced as a bare, unretried failure instead of the silent one-retry success
// every other write in this file already gets. logCronRun's own catch swallows this into a
// console.warn, so the underlying cron run itself was never actually broken — only its own
// log-write was needlessly fragile.
test("recordCronJobRun: both writes go through dbQuery, not a raw pool.query", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function recordCronJobRun");
  assert.ok(start > 0, "recordCronJobRun exists");
  const nextExport = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, nextExport > 0 ? nextExport : undefined);
  assert.match(body, /await dbQuery\(\s*`\s*INSERT INTO cron_job_runs/, "insert must use dbQuery");
  assert.match(
    body,
    /await dbQuery\(`DELETE FROM cron_job_runs WHERE started_at < NOW\(\) - INTERVAL '30 days'`\)/,
    "retention prune must use dbQuery"
  );
  assert.doesNotMatch(
    body,
    /\(await getPool\(\)\)\.query/,
    "must not bypass dbQuery's transient-error retry with a raw pool.query"
  );
});

// BUG FIX (2026-09-03, live evidence: the SPX Slayer 0DTE play flickered to the fully-degraded
// "closed" placeholder DURING live RTH, correlating exactly with
// `[play-engine-heartbeat] init hydration failed/persist failed: Cannot use a pool after calling
// end on the pool`). recordCronJobRun (above) was only ONE instance of a much wider pattern: 135
// other call sites in this file used a raw `(await getPool()).query(...)` instead of dbQuery,
// including getMeta/setMeta — the shared key-value store play-engine-heartbeat.ts's
// recordPlayEngineTick/loadPlayEngineHeartbeat (and 50+ other callers across the app) go through
// for every persisted read/write. Every one of those bypassed dbQuery's transient-error retry, so
// ANY of them could surface the exact pool-teardown race isTransientPgError documents as a bare,
// unretried failure — not just the cron-run logging path already fixed. Swept and fixed the whole
// file in one pass rather than chasing each call site as its own live incident (PR write-up policy
// "blast radius" — this file already had one instance fixed and 135 more of the identical bug).
//
// Two call shapes needed different treatment, both asserted below:
//  - A PLAIN raw pool query (no way to run inside a caller's transaction) always converts straight
//    to dbQuery.
//  - A `db?: Db`-optional helper (setMeta, closeOpenSpxPlayRow, closePlayOutcomeRow,
//    insertSwingPosition, gradeSwingPosition) must keep two paths: when a transaction client IS
//    supplied, the write MUST stay on that exact connection (dbQuery always grabs the shared pool,
//    which would silently escape the transaction) — only the no-`db` common case should route
//    through dbQuery.
//  - The lone deliberate exception is pingDatabaseConnectivity, a raw connectivity PROBE — dbQuery's
//    retry+backoff would mask a real outage behind a false-healthy read for several seconds, which
//    defeats the point of a health check.
test("db.ts: no stray raw pool.query left outside the one deliberate exception (pingDatabaseConnectivity)", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const rawCalls = [...src.matchAll(/\(await getPool\(\)\)\.query/g)];
  // Every remaining raw call must be the ping's — locate it once and require every match to fall
  // inside that function's body, not just count them (a count-based assertion would silently pass
  // if a NEW raw call appeared elsewhere while the ping's own call happened to disappear).
  const pingStart = src.indexOf("export async function pingDatabaseConnectivity");
  assert.ok(pingStart > 0, "pingDatabaseConnectivity exists");
  const pingEnd = src.indexOf("\nexport async function", pingStart + 1);
  const pingBody = src.slice(pingStart, pingEnd > 0 ? pingEnd : undefined);
  assert.match(
    pingBody,
    /\(await getPool\(\)\)\.query\("SELECT 1"\)/,
    "pingDatabaseConnectivity must keep its raw, unretried connectivity probe"
  );
  for (const m of rawCalls) {
    const idx = m.index ?? -1;
    assert.ok(
      idx >= pingStart && idx < (pingEnd > 0 ? pingEnd : src.length),
      `unexpected raw pool.query outside pingDatabaseConnectivity at offset ${idx}`
    );
  }
});

// BUG FIX (2026-09-03): the sweep above only matches the CHAINED call shape
// `(await getPool()).query(...)`. PR #3407's own regex-based fix and this same test both used
// that pattern, so a SECOND call shape — hoist the pool into a local first, `const pool = await
// getPool(); ... pool.query(...)` — was invisible to both and 18 functions (~30 call sites) kept
// bypassing dbQuery's transient-error retry: insertHelixSignalOutcomes, syncPlaybookArmedPollCounts,
// upsertPlaybookInstances, insertPlaybookInstanceEvents, fetchPlayLifecycleCounts,
// fetchSpxAdminRollups, upsertZeroDteSetupLog, resetNullGradedZeroDteRows, insertSwingShadowPosition,
// insertBieKnowledge, updateBieKnowledgeEmbeddings, upsertNighthawkPlayOutcomes,
// fetchNighthawkOutcomeAnalytics, fetchNighthawkFunnelStats, and all 4 Meridian snapshot/revision
// read+write functions. This test generalizes the sweep to the hoisted-variable shape too, so
// EITHER shape reintroducing a raw bypass — in an existing function or a brand-new one — fails here
// instead of shipping silently. The allowlist below is every function that legitimately keeps a
// hoisted pool/client handle: a bootstrap migration run before dbQuery/schema exist, a real
// multi-statement transaction that must stay pinned to one connection, a session-level advisory
// lock (same one-connection requirement), a deliberately raw connectivity probe, and a pool-stats
// reader that never calls .query at all.
test("db.ts: no stray hoisted-pool.query() left outside the documented transaction/bootstrap/probe exceptions", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const ALLOWLISTED_FUNCTIONS = new Set([
    "runMigrations", // bootstrap: runs before ensureSchema/dbQuery's schema exists — would be circular
    "deleteUserDataForClerkId", // real BEGIN/COMMIT transaction, must stay on one connection
    "dbClient", // returns a raw client for the CALLER to manage a transaction with
    "pingDatabaseConnectivity", // deliberate raw probe — dbQuery's retry would mask a real outage
    "getDatabasePoolStats", // reads pool.totalCount/idleCount/waitingCount — never calls .query
    "acquireHeldLock", // session advisory lock: MUST stay on one connection for its whole hold
    "releaseHeldLock", // releases the same pinned connection acquireHeldLock opened
    "insertOpenSpxPlay", // real BEGIN/COMMIT transaction (force-close + supersede + insert)
  ]);

  const functionStarts = [...src.matchAll(/\n(?:export )?async function (\w+)/g)].map((m) => ({
    name: m[1]!,
    idx: m.index! + 1,
  }));

  const hoistPattern = /(?:const|let)\s+(pool|p)\s*=\s*await getPool\(\);/g;
  for (const hoist of src.matchAll(hoistPattern)) {
    const varName = hoist[1]!;
    const hoistIdx = hoist.index!;
    // Immediately hoisting into a transaction client (`pool.connect()`/`p.connect()` right after)
    // is the legitimate shape even outside the named allowlist — skip it.
    const nextChunk = src.slice(hoistIdx, hoistIdx + 200);
    if (new RegExp(`${varName}\\.connect\\(\\)`).test(nextChunk)) continue;

    const enclosing = [...functionStarts].reverse().find((f) => f.idx <= hoistIdx);
    const fnName = enclosing?.name ?? "<unknown top-level>";
    if (ALLOWLISTED_FUNCTIONS.has(fnName)) continue;

    const nextFnIdx = functionStarts.find((f) => f.idx > hoistIdx)?.idx ?? src.length;
    const body = src.slice(hoistIdx, nextFnIdx);
    assert.doesNotMatch(
      body,
      new RegExp(`${varName}\\.query\\(`),
      `${fnName} hoists ${varName} = await getPool() and still calls ${varName}.query(...) directly — ` +
        `route it through dbQuery instead, or add it to ALLOWLISTED_FUNCTIONS with a stated reason`
    );
  }
});

test("getMeta/setMeta: both route the no-transaction common case through dbQuery", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const getStart = src.indexOf("export async function getMeta");
  const getEnd = src.indexOf("\nexport async function", getStart + 1);
  const getBody = src.slice(getStart, getEnd);
  assert.match(getBody, /await dbQuery</, "getMeta must use dbQuery");

  const setStart = src.indexOf("export async function setMeta");
  const setEnd = src.indexOf("\nexport async function", setStart + 1);
  const setBody = src.slice(setStart, setEnd);
  assert.match(setBody, /await dbQuery\(/, "setMeta's no-db path must use dbQuery");
  assert.match(setBody, /if \(db\)/, "setMeta must still special-case a supplied transaction client");
  assert.match(setBody, /await db\.query\(/, "setMeta's db-supplied path must stay on that exact client");
});

// Regression for the 2026-10-17 audit finding: gradeSwingPosition freezes realized_pnl_pct/peak/
// trough from a fresh mark at grade time but previously never touched last_mark — the field
// closed-plays.ts serves as a closed position's contract.mid — so a closed row's displayed mid
// could disagree with its own realized exit (observed live: >2x on a real closed INTC position).
test("gradeSwingPosition: latches the fresh grading mark onto last_mark/last_mark_at (exit_mark param)", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function gradeSwingPosition");
  assert.ok(start > 0, "gradeSwingPosition exists");
  const end = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, end > 0 ? end : undefined);
  assert.match(body, /exit_mark\?:\s*number\s*\|\s*null/, "gradeSwingPosition's g param must accept exit_mark");
  assert.match(body, /last_mark\s*=\s*COALESCE\(\$7,\s*last_mark\)/, "must latch exit_mark onto last_mark in the same UPDATE");
  assert.match(
    body,
    /last_mark_at\s*=\s*CASE WHEN \$7 IS NOT NULL THEN NOW\(\) ELSE last_mark_at END/,
    "must stamp last_mark_at only when a fresh mark was actually supplied"
  );
  assert.match(body, /g\.exit_mark\s*\?\?\s*null/, "must pass g.exit_mark through to the query params");
});

test("db-optional swing/SPX writers: transaction client path preserved, no-db path uses dbQuery", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  for (const fn of [
    "closeOpenSpxPlayRow",
    "closePlayOutcomeRow",
    "insertSwingPosition",
    "gradeSwingPosition",
  ]) {
    const start = src.indexOf(`export async function ${fn}`);
    assert.ok(start > 0, `${fn} exists`);
    const end = src.indexOf("\nexport async function", start + 1);
    const body = src.slice(start, end > 0 ? end : undefined);
    assert.match(body, /db\s*\?\s*await db\.query/, `${fn} must keep a supplied transaction client on its own connection`);
    assert.match(body, /await dbQuery/, `${fn}'s no-db path must use dbQuery`);
    assert.doesNotMatch(
      body,
      /\(await getPool\(\)\)\.query|const executor = db \?\? /,
      `${fn} must not still bypass dbQuery via a shared executor/raw pool call`
    );
  }
});

// Regression for the 2026-09-04 audit finding: a live CloudWatch
// "uncaughtException: [Error: Connection terminated unexpectedly]" surfaced despite prior PRs
// already sweeping db.ts so essentially every query goes through dbQuery's try/catch+retry. Root
// cause is NOT a missing try/catch (every checked-out-client code path already has one) — it's
// that pg-pool's `_acquireClient` REMOVES a client's 'error' listener for the entire time it is
// checked out via `pool.connect()` (only re-added on `.release()`), so `livePool.on("error", ...)`
// above — which covers only IDLE pooled clients — does nothing for a checked-out one. On an
// unexpected connection drop, node-postgres's Client UNCONDITIONALLY does two independent things:
// rejects whatever query is in flight (what a surrounding try/catch actually catches), AND
// separately emits a raw 'error' event on the client object itself. The second half fires even
// when nothing was in flight (e.g. between two statements in a held transaction, or during a
// long-held session-advisory-lock window) and is not a promise at all, so no try/catch can reach
// it — with zero listeners, Node's EventEmitter throws it as an uncaught exception.
test("guardCheckedOutClient: swallows a checked-out client's own 'error' event instead of letting it become an uncaught exception", () => {
  // Sanity check first: reproduce the exact failure mode with a bare EventEmitter (Node
  // specialcases 'error' — emitting it with zero listeners re-throws synchronously), so this test
  // is proven to exercise a real mechanism and not just call an API that happens to exist.
  const bareEmitter = new EventEmitter();
  assert.throws(
    () => bareEmitter.emit("error", new Error("Connection terminated unexpectedly")),
    /Connection terminated unexpectedly/,
    "an EventEmitter with no 'error' listener must genuinely throw — otherwise this test would prove nothing"
  );

  const client = new EventEmitter() as unknown as PoolClient;
  const returned = guardCheckedOutClient(client);
  assert.equal(
    returned,
    client,
    "must return the SAME client instance so call sites can inline it around pool.connect()"
  );
  assert.doesNotThrow(
    () => (client as unknown as EventEmitter).emit("error", new Error("Connection terminated unexpectedly")),
    "once guarded, the identical drop must not escape as an uncaught exception"
  );
});

// BUG FIX (2026-09-20, live CloudWatch: `MaxListenersExceededWarning: Possible EventEmitter
// memory leak detected. 11 error listeners added to [Client]`). pg-pool recycles idle Client
// OBJECTS across checkouts, so the SAME physical client can be the one `pool.connect()` hands
// back many times over the life of the process. guardCheckedOutClient used to add a fresh
// 'error' listener on every call with no de-dupe, so each recheckout of that same client left
// another permanent listener behind — unbounded growth, not a one-time cost.
test("guardCheckedOutClient: guarding the SAME physical client object twice adds only ONE 'error' listener", () => {
  const client = new EventEmitter() as unknown as PoolClient;
  guardCheckedOutClient(client);
  const afterFirst = (client as unknown as EventEmitter).listenerCount("error");
  assert.equal(afterFirst, 1, "first checkout installs exactly one guard listener");

  // Simulate the client being released back to the pool and checked out again later —
  // guardCheckedOutClient is called again at the new pool.connect() call site.
  guardCheckedOutClient(client);
  guardCheckedOutClient(client);
  const afterRepeat = (client as unknown as EventEmitter).listenerCount("error");
  assert.equal(
    afterRepeat,
    1,
    "re-guarding the same recycled client must be a no-op, not stack another listener — " +
      "this is exactly the accumulation that produced the live MaxListenersExceededWarning"
  );
});

// BUG FIX (2026-09-08, live evidence: `GET /api/admin/cron-health` served `desk-warm`'s
// `runs_24h: {ok:0,failed:0,skipped:2}` for a job firing every ~5 min all morning — misread at
// first glance as "barely ran today"). `admin-cron-health.ts`'s `buildCronHealthSnapshot` built its
// `runs_24h` aggregate from `fetchCronJobRecentRuns(48)` — `ORDER BY started_at DESC LIMIT 48`
// with NO per-job or time filter at the query level. With ~48 registered crons, several on 1-5 min
// schedules, those 48 rows fleet-wide are consumed by whichever jobs fired most recently — a
// moderately-frequent job can be starved down to 1-2 rows, nowhere near a real 24h picture, even
// though the caller's own `since24h` variable and the field's own name promise one. Fixed by
// replacing it with `fetchCronJobRunsLast24h()`, bounded by `WHERE started_at > NOW() - INTERVAL
// '24 hours'` instead of a row count — every job gets its own real 24h window regardless of how
// often its neighbors fire. The old row-capped function had exactly one caller and is deleted
// entirely rather than left as dead code.
test("fetchCronJobRunsLast24h bounds by TIME, not by a row count that starves low-frequency jobs", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function fetchCronJobRunsLast24h");
  assert.ok(start > 0, "fetchCronJobRunsLast24h exists");
  const nextExport = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, nextExport > 0 ? nextExport : undefined);
  assert.match(
    body,
    /WHERE started_at > NOW\(\) - INTERVAL '24 hours'/,
    "must bound by a real 24h time window"
  );
  assert.doesNotMatch(body, /LIMIT \$?\d/, "must not also cap by an arbitrary row count");
});

test("the old row-capped fetchCronJobRecentRuns is gone, not left as dead code beside its replacement", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  assert.doesNotMatch(
    src,
    /export async function fetchCronJobRecentRuns/,
    "fetchCronJobRecentRuns had exactly one caller (admin-cron-health.ts), now migrated to " +
      "fetchCronJobRunsLast24h — the row-capped version must not remain unused"
  );
});

// BUG FIX (2026-11-08, same root cause/shape as error-sink.ts's countAuthFailures fix): the
// Thermal admin health panel's "Regime events (24h)" headline (admin-gex-health.ts's
// `summarizeRegimeEvents`) used to derive its total from `rows.length` of
// fetchGexRegimeEventRows' own `ORDER BY observed_at DESC LIMIT 200`-bounded sample — a count
// that can never exceed 200 no matter how many real transitions actually fired in the window
// across the ~11 heatmap-preset tickers. `countGexRegimeEventsSince` is the real, unbounded
// COUNT(*) sibling admin-gex-health.ts now reads that headline from instead.
test("countGexRegimeEventsSince runs a real, unbounded COUNT(*) — never a LIMIT-capped sample", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function countGexRegimeEventsSince");
  assert.ok(start > 0, "countGexRegimeEventsSince exists");
  const nextExport = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, nextExport > 0 ? nextExport : undefined);
  assert.match(body, /COUNT\(\*\)/, "must run a real COUNT(*) aggregate");
  assert.doesNotMatch(body, /LIMIT \$?\d/, "must not cap the count by an arbitrary row limit");
});

test("every raw pool.connect() checked-out client in db.ts is wrapped in guardCheckedOutClient", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const uncoveredConnects: string[] = [];
  for (const rawLine of src.split("\n")) {
    const line = rawLine.trim();
    // Skip comment lines — the guard's own doc comment above references "pool.connect()" in prose.
    if (line.startsWith("//") || line.startsWith("*") || line.startsWith("/**")) continue;
    if (/\.connect\(\)/.test(line) && !/guardCheckedOutClient\(/.test(line)) {
      uncoveredConnects.push(line);
    }
  }
  assert.deepEqual(
    uncoveredConnects,
    [],
    `every pool.connect() call site in db.ts must be wrapped in guardCheckedOutClient(...) so its ` +
      `checked-out client can't emit an unguarded 'error' event — found unwrapped: ` +
      JSON.stringify(uncoveredConnects)
  );
});

// BUG FIX (2026-09-12): fetchNighthawkOutcomeAnalytics and fetchNighthawkFunnelStats window their
// `edition_for` cutoff off bare Postgres `CURRENT_DATE`, which resolves in the DB SESSION's
// timezone (UTC on this stack — no `SET TIME ZONE` anywhere in db.ts), while `edition_for` is an
// ET trading-day date. The rest of this file already knows raw CURRENT_DATE is wrong for ET-day
// math — see the flow-alerts DTE query a few thousand lines up ("DTE against the ET calendar date
// (not UTC CURRENT_DATE) ... don't go off-by-one/negative in the 8pm-midnight ET window"), fixed
// there with `(NOW() AT TIME ZONE 'America/New_York')::date`. These two Night Hawk functions never
// got the same fix. Live-observed 2026-09-12 00:07 UTC (~8pm ET, squarely in that stated window):
// GET /api/market/nighthawk/record?days=14 resolved count dropped 30->26 within the same ~15-minute
// audit cycle, at the exact moment UTC crossed midnight — CURRENT_DATE ticked to the next UTC
// calendar day while it was still the prior ET trading day, prematurely rolling the oldest day out
// of the window. This corrupts the member-visible win_rate_pct/resolved/segments on `/record` and
// the admin funnel dashboard (`fetchNighthawkFunnelStats`, windowed "the same way" per its own doc
// comment) for several hours every single evening — not a rare edge case.
test("fetchNighthawkOutcomeAnalytics windows edition_for against the ET calendar date, not raw UTC CURRENT_DATE", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const fnStart = src.indexOf("export async function fetchNighthawkOutcomeAnalytics");
  assert.ok(fnStart >= 0, "fetchNighthawkOutcomeAnalytics must exist in db.ts");
  const fnEnd = src.indexOf("\nexport async function", fnStart + 1);
  const body = src.slice(fnStart, fnEnd > 0 ? fnEnd : undefined);
  assert.doesNotMatch(
    body,
    /\bCURRENT_DATE\b/,
    "fetchNighthawkOutcomeAnalytics must not window edition_for off bare CURRENT_DATE (UTC-anchored) " +
      "-- use (NOW() AT TIME ZONE 'America/New_York')::date, matching the rest of db.ts's ET-day math"
  );
  assert.match(
    body,
    /\(NOW\(\) AT TIME ZONE 'America\/New_York'\)::date/,
    "fetchNighthawkOutcomeAnalytics must anchor its edition_for window to the ET calendar date"
  );
});

test("fetchNighthawkFunnelStats windows edition_for against the ET calendar date, not raw UTC CURRENT_DATE", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const fnStart = src.indexOf("export async function fetchNighthawkFunnelStats");
  assert.ok(fnStart >= 0, "fetchNighthawkFunnelStats must exist in db.ts");
  const fnEnd = src.indexOf("\nexport async function", fnStart + 1);
  const body = src.slice(fnStart, fnEnd > 0 ? fnEnd : undefined);
  assert.doesNotMatch(
    body,
    /\bCURRENT_DATE\b/,
    "fetchNighthawkFunnelStats must not window edition_for off bare CURRENT_DATE (UTC-anchored) -- " +
      "its own doc comment says it windows 'the same way' fetchNighthawkOutcomeAnalytics does, so " +
      "both sides of the funnel must share the same ET-anchored cutoff"
  );
  const matches = body.match(/\(NOW\(\) AT TIME ZONE 'America\/New_York'\)::date/g) ?? [];
  assert.equal(
    matches.length,
    2,
    "fetchNighthawkFunnelStats has TWO edition_for window clauses (published-side and rejected-side) " +
      "-- both must anchor to the ET calendar date so the funnel's two sides stay comparable"
  );
});

test("parseZeroDteRejectionCounterfactual: null/non-object/malformed input returns null, never fabricates a verdict", () => {
  assert.equal(parseZeroDteRejectionCounterfactual(null), null);
  assert.equal(parseZeroDteRejectionCounterfactual(undefined), null);
  assert.equal(parseZeroDteRejectionCounterfactual("not an object"), null);
  assert.equal(parseZeroDteRejectionCounterfactual({}), null);
  assert.equal(parseZeroDteRejectionCounterfactual({ verdict: "not_a_real_verdict" }), null);
});

test("parseZeroDteRejectionCounterfactual: a real premium-basis SkipCounterfactual round-trips cleanly", () => {
  const parsed = parseZeroDteRejectionCounterfactual({
    version: 1,
    basis: "premium",
    verdict: "would_have_won",
    outcome: "doubled",
    pnl_pct: 87.5,
    entry: 2.4,
    exit: 4.5,
    move_pct: null,
    reason: null,
    graded_at: "2026-09-16T15:00:00.000Z",
  });
  assert.deepEqual(parsed, { verdict: "would_have_won", outcome: "doubled", pnl_pct: 87.5, basis: "premium" });
});

test("parseZeroDteRejectionCounterfactual: an ungradeable row keeps outcome/pnl_pct/basis null rather than guessing", () => {
  const parsed = parseZeroDteRejectionCounterfactual({
    version: 1,
    basis: null,
    verdict: "ungradeable",
    outcome: null,
    pnl_pct: null,
    entry: null,
    exit: null,
    move_pct: null,
    reason: "no long/short direction on the rejection row",
    graded_at: "2026-09-16T15:00:00.000Z",
  });
  assert.deepEqual(parsed, { verdict: "ungradeable", outcome: null, pnl_pct: null, basis: null });
});

test("parseZeroDteRejectionCounterfactual: an invalid pnl_pct (NaN/non-number) is dropped, not passed through", () => {
  const parsed = parseZeroDteRejectionCounterfactual({
    verdict: "would_have_lost",
    outcome: "stopped",
    pnl_pct: "not-a-number",
    basis: "premium",
  });
  assert.deepEqual(parsed, { verdict: "would_have_lost", outcome: "stopped", pnl_pct: null, basis: "premium" });
});

// ─── SEV-2 (FINDINGS 2026-10-15, Ask Largo/Night Hawk Swings standing mandate): banger_positions'
// premium watermarks must be BRACKETED BY ENTRY — the EXACT SAME shape FINDINGS 2026-08-06 already
// fixed on swing_positions (src/lib/db-swing-ledger.test.ts's own "watermark backfill" test below
// is the direct template for this one), never ported to this sibling table until now. Live proof
// 2026-10-15 (GET /api/market/nighthawk/horizons?view=swings): 7 real committed rows
// (SLS/METU/SNXX/MUU/ALAB/CBRS/WDC) showed peak_premium < entry_premium and 2 (ORKA/SOXS) showed
// trough_premium > entry_premium — arithmetically impossible, since the entry fill itself IS an
// observed mark of the contract. insertBangerPosition now seeds both from entry_premium at commit
// (positions-db.test.ts covers that half); this backfill repairs rows written before that fix. ───

test("ensureSchema: the banger_positions watermark backfill only ever WIDENS the bracket, and converges to a no-op", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const stmt = src.slice(
    src.indexOf("UPDATE banger_positions\n       SET peak_premium"),
    src.indexOf("Prospective NBBO quote-tick log"),
  );
  assert.ok(stmt.length > 0, "the converge backfill must exist in ensureSchema");
  // GREATEST on the peak / LEAST on the trough: a genuinely-ratcheted extreme can never be narrowed.
  assert.match(stmt, /peak_premium = GREATEST\(COALESCE\(peak_premium, entry_premium\), entry_premium\)/);
  assert.match(stmt, /trough_premium = LEAST\(COALESCE\(trough_premium, entry_premium\), entry_premium\)/);
  // Guarded so a converged table matches zero rows — safe to re-run on every boot.
  assert.match(stmt, /WHERE entry_premium IS NOT NULL/);
  assert.match(stmt, /peak_premium < entry_premium/);
  assert.match(stmt, /trough_premium > entry_premium/);
  // NEVER fabricates: a row with no entry premium has no observed mark to bracket around, so it is
  // left entirely alone rather than seeded from a mark it never traded at.
  assert.doesNotMatch(stmt, /entry_premium IS NULL/);
});

// ─── 2026-10-26 (DISCOVERY-lane audit): deleteUserDataForClerkId (Clerk `user.deleted` GDPR
// cleanup) was missing several tables that store real per-user content keyed by clerk_user_id —
// bie_interactions (Largo chat question text), welcome_sequence_state (email/first_name),
// helix_alert_rules and vector_alert_rules (per-ticker alert configs) — plus the PRE-EXISTING
// push_subscriptions delete used a bare try/catch that cannot actually contain a missing-table
// error inside a Postgres transaction (see deleteFromOptionalTable's own doc comment). Minimal
// fake PoolClient below enforces the REAL Postgres invariant this bug depends on: once any
// statement in a transaction errors, every later statement on that client — except ROLLBACK or
// ROLLBACK TO SAVEPOINT — throws "current transaction is aborted" regardless of whether the
// JS-level error was caught. ───

/** A fake PoolClient enforcing the one Postgres invariant this bug/fix depends on. */
function makeAbortAwarePgClient(opts: { missingTables: Set<string> }) {
  let aborted = false;
  const calls: string[] = [];
  const client: Pick<PoolClient, "query"> = {
    async query(text: unknown, values?: unknown[]) {
      const sql = String(text).trim();
      calls.push(sql);
      if (/^BEGIN\b/i.test(sql)) {
        aborted = false;
        return { rowCount: 0, rows: [] } as never;
      }
      if (/^ROLLBACK TO SAVEPOINT\b/i.test(sql)) {
        aborted = false;
        return { rowCount: 0, rows: [] } as never;
      }
      if (/^ROLLBACK\b/i.test(sql)) {
        aborted = false;
        return { rowCount: 0, rows: [] } as never;
      }
      // Any OTHER statement — including SAVEPOINT/RELEASE SAVEPOINT/COMMIT — fails outright
      // while the transaction is aborted. This is the exact real-world behavior: Postgres
      // rejects every statement but ROLLBACK (to a savepoint or the whole transaction).
      if (aborted) {
        throw new Error("current transaction is aborted, commands ignored until end of transaction block");
      }
      const tableMatch = /DELETE FROM (\w+)/i.exec(sql);
      const table = tableMatch?.[1];
      if (table && opts.missingTables.has(table)) {
        aborted = true;
        throw new Error(`relation "${table}" does not exist`);
      }
      return { rowCount: 1, rows: [] } as never;
    },
  };
  return { client: client as PoolClient, calls: () => calls.slice() };
}

test("RED (pre-fix pattern): a bare try/catch around a missing optional table does NOT contain the failure — the transaction stays aborted and every later statement throws", async () => {
  const { client } = makeAbortAwarePgClient({ missingTables: new Set(["push_subscriptions"]) });
  await client.query("BEGIN");
  await client.query(`DELETE FROM largo_sessions WHERE user_id = $1`, ["u1"]);
  // The OLD code's shape: catch the error and keep going on the same client.
  try {
    await client.query(`DELETE FROM push_subscriptions WHERE user_id = $1`, ["u1"]);
  } catch {
    // swallowed, exactly like the old code — but this does NOT un-abort the transaction.
  }
  // Proves the bug: the next statement on the SAME client throws even though its own table
  // (`users`) exists and its own JS-level try/catch around push_subscriptions "succeeded".
  await assert.rejects(
    () => client.query(`DELETE FROM users WHERE clerk_user_id = $1`, ["u1"]),
    /current transaction is aborted/
  );
});

test("deleteFromOptionalTable: a missing table is contained via SAVEPOINT — the surrounding transaction stays usable and later statements succeed", async () => {
  const { client, calls } = makeAbortAwarePgClient({ missingTables: new Set(["push_subscriptions"]) });
  await client.query("BEGIN");
  await client.query(`DELETE FROM largo_sessions WHERE user_id = $1`, ["u1"]);
  const deleted = await deleteFromOptionalTable(client, "push_subscriptions", "user_id", "u1");
  assert.equal(deleted, 0, "missing table reports 0 rows deleted, never throws");
  // The statement that was aborted-and-doomed in the RED test above now succeeds.
  const users = await client.query(`DELETE FROM users WHERE clerk_user_id = $1`, ["u1"]);
  assert.equal((users as { rowCount: number }).rowCount, 1);
  await client.query("COMMIT");
  assert.ok(calls().includes("SAVEPOINT optional_table_delete"));
  assert.ok(calls().includes("ROLLBACK TO SAVEPOINT optional_table_delete"));
});

test("deleteFromOptionalTable: an EXISTING table's rows are deleted and the savepoint is released (no rollback)", async () => {
  const { client, calls } = makeAbortAwarePgClient({ missingTables: new Set() });
  await client.query("BEGIN");
  const deleted = await deleteFromOptionalTable(client, "push_subscriptions", "user_id", "u1");
  assert.equal(deleted, 1);
  assert.ok(calls().includes("RELEASE SAVEPOINT optional_table_delete"));
  assert.ok(!calls().includes("ROLLBACK TO SAVEPOINT optional_table_delete"));
});

// Regression for the 2026-10-26 audit finding: deleteUserDataForClerkId must actually delete
// every table that stores real per-user content keyed by the Clerk user id, not just the four it
// originally shipped with — and the lazily-created ones must go through deleteFromOptionalTable
// (SAVEPOINT-safe), never a bare try/catch, so adding a new optional table here can't silently
// re-introduce the abandoned-transaction bug proven above.
test("deleteUserDataForClerkId: deletes every table keyed by clerk_user_id, and routes lazily-created tables through deleteFromOptionalTable", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function deleteUserDataForClerkId");
  const end = src.indexOf("\nexport async function", start + 1);
  assert.ok(start > 0 && end > start, "deleteUserDataForClerkId must exist");
  const body = src.slice(start, end);

  // Unconditionally-migrated tables (always exist) — plain DELETE is safe.
  assert.match(body, /DELETE FROM largo_sessions WHERE user_id = \$1/);
  assert.match(body, /DELETE FROM user_journal WHERE user_id = \$1/);
  assert.match(body, /DELETE FROM welcome_sequence_state WHERE user_id = \$1/);
  assert.match(body, /DELETE FROM bie_interactions WHERE user_id = \$1/);
  assert.match(body, /DELETE FROM users WHERE clerk_user_id = \$1/);

  // Lazily-created tables must go through the SAVEPOINT-safe helper, not a bare try/catch.
  for (const table of ["push_subscriptions", "helix_alert_rules", "vector_alert_rules", "command_center_taps", "command_center_devices"]) {
    assert.match(
      body,
      new RegExp(`deleteFromOptionalTable\\(\\s*client,\\s*"${table}"`),
      `${table} must be deleted via deleteFromOptionalTable`
    );
  }
  assert.doesNotMatch(
    body,
    /catch\s*\{\s*\/\/ push_subscriptions/,
    "must not regress to the old bare try/catch pattern that cannot contain an aborted transaction"
  );
});

// Regression: AdminBieDashboard's "Duplicate check" line used to derive its headline count
// straight from fetchDuplicateAlertGroups' `ORDER BY n DESC LIMIT 20` sample
// (duplicateAlerts.length), which can never exceed 20 no matter how many real duplicate
// groups the dedup invariant has actually broken into — the same "total silently plateaus at
// the sample LIMIT" bug class as error-sink.ts's countAuthFailures and this file's own
// countGexRegimeEventsSince (both fixed for the identical reason; see its own test above).
// countDuplicateAlertGroups is the exact-count sibling the admin UI's headline must use instead.
test("countDuplicateAlertGroups runs a real, unbounded COUNT(*) — never a LIMIT-capped sample", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function countDuplicateAlertGroups");
  assert.ok(start > 0, "countDuplicateAlertGroups exists");
  const nextExport = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, nextExport > 0 ? nextExport : undefined);
  assert.match(body, /COUNT\(\*\)/, "must run a real COUNT(*) aggregate");
  assert.doesNotMatch(body, /LIMIT \$?\d/, "must not cap the count by an arbitrary row limit");
  // Must count the SAME (alert_type, source_key) grouping/HAVING shape as
  // fetchDuplicateAlertGroups, or the two numbers could disagree for a reason other than
  // sample truncation.
  assert.match(body, /GROUP BY alert_type, source_key/);
  assert.match(body, /HAVING COUNT\(\*\) > 1/);
});

// Regression (round-576 follow-up to the correctness/track-record-verifier audit): a bare
// `ORDER BY closed_at DESC NULLS LAST LIMIT $1` with no tiebreaker is non-deterministic among
// rows tied on closed_at — and ties here are real, not hypothetical: closePlayEntryAtomic's
// force-close loop (above in this file) stamps every row it force-closes in ONE transaction
// with `closed_at = NOW()`, and Postgres's NOW() returns the transaction's start time, so two+
// rows force-closed together get the IDENTICAL closed_at. Without a tiebreaker, two back-to-back
// LIMIT 500 reads of this table (track-record-verifier.ts's own direct call plus its indirect
// call via fetchPlayOutcomeStats()) could resolve a tie at the row-500 boundary differently and
// return slightly different 500-row sets, which the verifier's L1 shadow-recompute would then
// (wrongly) report as the ledger disagreeing with itself. `id` (the table's PK) is unique and
// monotonic, so adding it as a secondary sort key makes both the order AND the LIMIT cutoff
// fully deterministic for a fixed snapshot of the table.
test("fetchClosedPlayOutcomes: ORDER BY carries a deterministic tiebreaker, not closed_at alone", () => {
  const src = readFileSync(fileURLToPath(new URL("./db.ts", import.meta.url)), "utf8");
  const start = src.indexOf("export async function fetchClosedPlayOutcomes");
  assert.ok(start > 0, "fetchClosedPlayOutcomes exists");
  const nextExport = src.indexOf("\nexport async function", start + 1);
  const body = src.slice(start, nextExport > 0 ? nextExport : undefined);
  assert.match(
    body,
    /ORDER BY closed_at DESC NULLS LAST,\s*id DESC/,
    "closed_at alone cannot break ties among rows force-closed in the same transaction " +
      "(NOW() is transaction-start-time in Postgres) — id DESC must be a secondary sort key " +
      "so the LIMIT-bounded read is deterministic across repeated calls"
  );
});
