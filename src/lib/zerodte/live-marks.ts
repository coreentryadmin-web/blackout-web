// 0DTE Command LIVE MARKS LANE (B-9) — the bounded ~1s quote path for OPEN plays.
//
// WHY THIS EXISTS (see docs/audit/ZERODTE-DATA-PATH-AUDIT.md): the board's open-trade
// numbers used to reach members through a 3-layer poll — REST unified snapshot →
// zerodte:board:v1 5s cache (stale-while-revalidate: a poll gets the PREVIOUS build) →
// 10s client SWR — so a mark was typically 10–25s old, and silently up to ~2 min old
// (the last cron write) whenever the snapshot fetch tripped its 2.5s soft deadline.
// 0DTE premium moves 10–30%/minute near gamma, so "stale" reads as "wrong".
//
// This lane covers ONLY the ACTIVE contracts (open ledger plays, hard-capped at
// ZERODTE_LIVE_CONTRACT_CAP) and pushes {bid, ask, mid, last, mark, source, asOf}
// per contract at ~1s over SSE, with a REST poll fallback. The full-chain/board
// snapshot cadence is deliberately untouched — it's the open-trade numbers that
// must be ~1s, not the whole chain.
//
// MARK SOURCE (two-tier, honest about which one served):
//  1. The app-wide options WebSocket store (src/lib/ws/options-socket.ts) when
//     OPTIONS_WS_ENABLED is on — this lane subscribes the active OCCs into the
//     existing leader-elected pool (idempotent, capacity-capped; the pool's own
//     user_positions reconciler never unsubscribes symbols it didn't add itself —
//     its set-diff runs against its own lastDesired only), and getLiveOptionMark
//     serves ticks cross-replica via the nw:optmark: Redis write-through.
//  2. A tight REST poller as the guarantee lane: ONE batched unified-snapshot call
//     per second for the ≤CAP contracts that have no fresh WS tick (≤16 OCCs is a
//     single /v3/snapshot call through the rate-limited Polygon funnel). When the
//     WS lane is streaming, the REST lane goes quiet on its own.
//
// CORRECTNESS RULES: all of the number math (mid-is-the-mark, flagged last-trade
// fallback, pinned-entry P&L, staleness, stop-pin, the peak/trough latch) lives in
// the pure leaf src/lib/zerodte/marks-math.ts — imported here AND by
// zerodte-service, so display, push, and grading inputs share one derivation.
// The ledger's own status/peak/trough refresh sources from THIS store (the
// poller's persist pass below), so intraday state and the displayed numbers can
// never come from two different quote lanes.

import { dbConfigured, fetchZeroDteSetupLog, updateZeroDteLiveState, type ZeroDteSetupLogRow } from "@/lib/db";
import { evaluateLedgerRowExit, playRailsFromRow } from "./exit-sync";
import { condorLegRoles, condorNetDebitToCloseExec, condorNetMarkPerShare, type CondorLegRoleOcc } from "./condor";
import { etNowParts, todayEt } from "@/features/nighthawk/lib/session";
import { isEtCashRth } from "@/lib/et-market-hours";
import { fetchLiveOptionsSnapshot } from "@/lib/providers/live-prices";
import type { OptionSnapshot } from "@/lib/providers/options-snapshot";
import { roundFloats, type RoundFloatsKeyDp } from "@/lib/round-floats";
import { getLiveOptionMark, subscribeContracts, unsubscribeContracts } from "@/lib/ws/options-socket";
import { isWsUpdatedAtFresh } from "@/lib/ws/timestamp-freshness";
import { ZERODTE_MAX_DTE } from "@/lib/horizons";
import {
  advancePlayLatch,
  condorSellerPnlPct,
  isZeroDteMarkStale,
  livePnlPctFor,
  pinnedLivePnlPct,
  resolveZeroDteMark,
  zeroDteMidOf,
  ZERODTE_LIVE_CONTRACT_CAP,
  ZERODTE_MARK_STALE_MS,
  type PlayLatch,
  type ZeroDteMarkSource,
} from "./marks-math";
import type { PlayStatus } from "./plan";
import { fetchActiveSwingPlaysForMarks, mergeSwingActivePlays } from "@/lib/swing/live-marks-active";
import { liveMarkBriefSig } from "@/lib/swing/play-brief-live-sig";

export {
  ZERODTE_LIVE_CONTRACT_CAP,
  ZERODTE_MARK_STALE_MS,
  isZeroDteMarkStale,
  pinnedLivePnlPct,
  resolveZeroDteMark,
  type ZeroDteMarkSource,
} from "./marks-math";

// ---------------------------------------------------------------------------
// Cadence constants
// ---------------------------------------------------------------------------

/** Poller tick — one batched REST call per tick for WS-miss contracts. */
const POLL_TICK_MS = 1_000;

/** How long a WS-lane tick counts as "fresh enough" to skip the REST fill-in (ms).
 *  2.5s = 2–3 ticks of slack so a briefly-quiet-but-streaming contract doesn't
 *  double-fetch, while anything older gets re-quoted within one tick. */
const WS_FRESH_MS = 2_500;

/** Active-set (ledger) refresh cadence — entry premiums are PINNED at flag so 10s
 *  is purely about discovering newly-flagged / newly-closed plays. */
const ACTIVE_SET_TTL_MS = 10_000;

/** Per-row DB persist heartbeat: status changes persist immediately; otherwise the
 *  latched peak/trough/last_mark land at most this often (≤16 rows → trivial). */
const PERSIST_HEARTBEAT_MS = 10_000;

/** A store mark older than this is not usable even for the status latch (ms). */
const LATCH_MAX_MARK_AGE_MS = 30_000;

/** Shared payload memo so N SSE subscribers share ONE build per ~tick. */
const PAYLOAD_MEMO_MS = 900;

/** How long one UW answer is reused for an open play's contract, and for one we only watch. */
const OPEN_QUOTE_TTL_MS = 8_000;
const WATCH_QUOTE_TTL_MS = 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Live option greeks for the streaming strip. From the REST options snapshot; carried forward across the
 *  faster WS mark ticks (which don't carry greeks) so the terminal always has the last-known set. */
export type ZeroDteGreeks = {
  delta: number | null;
  gamma: number | null;
  theta: number | null;
  vega: number | null;
  iv: number | null;
};

export type ZeroDteLiveMark = {
  occ: string;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  last: number | null;
  /** The display mark: mid when a two-sided quote exists, else last (flagged). */
  mark: number | null;
  source: ZeroDteMarkSource;
  /** Epoch ms this quote was observed (WS tick time or REST fetch time). */
  asOf: number;
  /** Which lane produced it — surfaced for honesty/debugging, never for math. */
  lane: "ws" | "rest";
  /** Greeks from the last REST snapshot (null on the WS-only fast path until the next snapshot). */
  greeks?: ZeroDteGreeks | null;
};

/** One open play in the live lane — the pinned identity + the pinned entry. */
export type ActiveZeroDtePlay = {
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  strike: number | null;
  occ: string;
  /** PINNED at first flag (ledger row) — the ONLY entry reference P&L may use.
   *  Null for a quote-only board setup (never entered) → pinnedLivePnlPct returns null. */
  entry_premium: number | null;
  status: string | null;
  peak_premium: number | null;
  trough_premium: number | null;
  /**
   * True for a QUOTE-ONLY board setup (a watch card — below the score floor / SKIP /
   * BLOCKED, never committed to the ledger). Such a contract gets a live bid/ask/mid/
   * mark + greeks so its terminal shows Δ Γ Θ V IV instead of "—", but it is NEVER
   * given a ledger row, status derivation, persist, exit evaluation, or peak/trough
   * latch — it carries entry_premium:null so P&L stays "not entered". Absent/false =
   * an entered ledger play (the priority path that keeps status/persist/exit).
   */
  quote_only?: boolean;
  /** True for a CREDIT iron condor — quotes all four leg OCCs and prices a net debit mark. */
  is_condor?: boolean;
  /** Role + OCC per leg when `is_condor`; `occ` is the nominal anchor (first leg) for identity. */
  condor_legs?: CondorLegRoleOcc[];
};

/**
 * A board setup's contract to quote in the live lane WITHOUT entering it — the
 * dominant-strike OCC of a WATCH-only setup (not in today's ledger). Registered by
 * the board build (zerodte-service.buildZeroDteBoardPayload) each ~5s and read by the
 * poller + payload builder here, so a setup's terminal gets the same ~1s greeks+mark
 * lane an entered play gets. Deliberately the minimal identity — no entry/status/latch
 * fields, because a setup quote never touches any of that (see quote_only above).
 */
export type ZeroDteSetupQuote = {
  ticker: string;
  direction: "long" | "short";
  strike: number | null;
  occ: string;
};

export type ZeroDteLiveMarkRow = {
  ticker: string;
  occ: string;
  direction: "long" | "short";
  strike: number | null;
  status: string | null;
  /** Pinned entry premium from the ledger row (see ActiveZeroDtePlay). */
  entry_premium: number | null;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  last: number | null;
  mark: number | null;
  source: ZeroDteMarkSource;
  /** ISO instant of the quote itself — NOT the payload build time. */
  mark_as_of: string | null;
  /** Quote age at build time (ms) — convenience for clients without clock skew. */
  mark_age_ms: number | null;
  stale: boolean;
  /** (mark − entry)/entry via pinnedLivePnlPct — the ONE P&L derivation. The MID lane: the
   *  monitoring/display number (KEPT as the default the board shows). */
  live_pnl_pct: number | null;
  /** WS-10 — the CONSERVATIVE EXECUTABLE monitoring lane: the position marked at the current
   *  BID (what a member could actually exit at right now: sell a long into the bid), vs the
   *  mid `live_pnl_pct` above. Additive/visibility only — the OFFICIAL graded number is the
   *  calibration/record executable lane; this is its live-board sibling so the desk can see the
   *  exit-side tax as it moves. Null when no bid is quoted. */
  live_pnl_pct_exec: number | null;
  /** Live greeks (Δ Γ Θ V + IV) for the terminal's streaming strip; null until a snapshot has priced them. */
  greeks: ZeroDteGreeks | null;
  /** Swing Ask Largo brief refresh sig — mark/P&L/status the ~1s lane can push without a full brief compose. */
  brief_sig?: string | null;
};

export type ZeroDteLiveMarksPayload = {
  available: boolean;
  as_of: string;
  session_date: string;
  /** True when the live lane has nothing to track (no open plays). */
  idle: boolean;
  cap: number;
  marks: ZeroDteLiveMarkRow[];
};

// ---------------------------------------------------------------------------
// Active-set derivation (pure parts exported for tests)
// ---------------------------------------------------------------------------

/** OCCs the lane must quote for one active play (1 for directional, 4 for condor). */
export function activePlayQuoteOccs(p: ActiveZeroDtePlay): string[] {
  if (p.condor_legs?.length === 4) return p.condor_legs.map((l) => l.occ);
  return p.occ ? [p.occ] : [];
}

export type ResolvedActivePlayMark = {
  mark: number | null;
  bid: number | null;
  ask: number | null;
  mid: number | null;
  asOf: number;
  source: ZeroDteMarkSource;
  greeks: ZeroDteGreeks | null;
};

/** Resolve the display mark for one active play from the in-memory store (single-leg or 4-leg condor). */
export function resolveActivePlayStoreMark(
  p: ActiveZeroDtePlay,
  readMark: (occ: string) => ZeroDteLiveMark | undefined
): ResolvedActivePlayMark {
  if (p.condor_legs?.length === 4) {
    const legMarks = p.condor_legs.map((l) => readMark(l.occ));
    const netMark = condorNetMarkPerShare(p.condor_legs, (occ) => readMark(occ)?.mark ?? null);
    const asOf = legMarks.reduce((min, m) => {
      const t = m?.asOf ?? 0;
      return t > 0 && (min === 0 || t < min) ? t : min;
    }, 0);
    return {
      mark: netMark,
      bid: null,
      ask: null,
      mid: netMark,
      asOf,
      source: netMark != null ? "mid" : "none",
      greeks: null,
    };
  }
  const m = readMark(p.occ);
  return {
    mark: m?.mark ?? null,
    bid: m?.bid ?? null,
    ask: m?.ask ?? null,
    mid: m?.mid ?? null,
    asOf: m?.asOf ?? 0,
    source: m?.source ?? "none",
    greeks: m?.greeks ?? null,
  };
}

/** Board overlay: fresh live mark for a ledger row (directional OCC or 4-leg condor). */
export function resolveLedgerRowLiveMark(
  r: ZeroDteSetupLogRow,
  readMark: (occ: string) => ZeroDteLiveMark | undefined,
  nowMs: number,
  staleAfterMs = ZERODTE_MARK_STALE_MS
): ResolvedActivePlayMark | null {
  if (r.status === "CLOSED") return null;
  const play = toActivePlay(r);
  if (!play) return null;
  const resolved = resolveActivePlayStoreMark(play, readMark);
  if (resolved.mark == null || isZeroDteMarkStale(resolved.asOf, nowMs, staleAfterMs)) return null;
  return resolved;
}

/** OCC option-symbol expiry, as YYYY-MM-DD, or null if `occ` doesn't parse.
 *  Format: [O:]TICKER YYMMDD [C|P] STRIKE(8) — same shape parsed elsewhere (e.g.
 *  providers/unusual-whales.ts's parseOccSymbol). EXPORTED (2026-09-11 finding, a
 *  correction to #4790's own "kept local" note above): swing/live-marks-active.ts
 *  already imports `ActiveZeroDtePlay` from this module, and its own zombie-OCC
 *  guard reuses this exact parse rather than re-deriving it a second way. */
export function occExpiryYmd(occ: string): string | null {
  const m = /^O:[A-Z.]{1,6}(\d{6})[CP]\d{8}$/.exec(occ.toUpperCase());
  if (!m) return null;
  const ymd = m[1]!;
  return `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`;
}

/** Extract the live-lane view of a ledger row; null when it can't be tracked
 *  (CLOSED = frozen by design; no plan OCC / condor legs = nothing to quote;
 *  OCC expiry != the row's own session_date = a stale/zombie row whose contract
 *  can never quote — see the 2026-09-11 finding below). */
export function toActivePlay(r: ZeroDteSetupLogRow): ActiveZeroDtePlay | null {
  if (r.status === "CLOSED") return null;
  const ec = r.entry_context as Record<string, unknown> | null;
  const condorLegs = condorLegRoles(ec?.condor);
  const isCondor = condorLegs.length === 4 && (ec?.play_type === "CONDOR" || ec?.condor);
  const occ = isCondor ? condorLegs[0]!.occ : typeof r.plan_json?.occ === "string" ? (r.plan_json.occ as string) : null;
  if (!occ) return null;
  // BUG FIX (2026-10-20, live member audit — "verify quote freshness, executable exit
  // prices... don't dismiss this"): this guard used to require occExpiry === session_date
  // EXACTLY, on the premise "0DTE's whole premise is same-day expiry." That premise is only
  // true for underlyings with DAILY option listings (SPY/QQQ/IWM/SPX/NDX); every single-name
  // 0DTE play (RIOT, NBIS, HUT, ...) is committed against the NEAREST available expiry, up to
  // ZERODTE_MAX_DTE (4) calendar days out (board.ts's own SETUP_MAX_DTE, widened 1->4 on
  // 2026-08-06 specifically to cover this population) — so the strict equality silently
  // excluded EVERY single-name 0DTE row from this lane, permanently: `getActivePlays` never
  // returns them, so the ~1s poller never quotes them, and attachLiveMarkMeta
  // (zerodte-service.ts) always falls back to bid:null/ask:null/mark_source:null/
  // live_pnl_pct_exec:null for the ENTIRE single-name population, every session, with no
  // error anywhere (same shape as every other "silently correct, structurally always
  // excluded" bug this toolkit has caught). Live evidence: a board poll during RTH showed
  // 0/12 open single-name rows ever carrying a bid/ask across repeated polls spanning several
  // minutes, while the SAME lane's dedicated /marks route showed real, <1s-fresh bid/ask/
  // greeks for genuinely-tracked (swing) contracts the whole time — the lane itself works;
  // this guard just never let single-name 0DTE rows register with it. Fixed to accept any
  // occExpiry within [session_date, session_date + ZERODTE_MAX_DTE] — still excludes a
  // genuinely-expired row (occExpiry < session_date, the real "stale zombie row" case the
  // original comment was protecting against) or an implausibly-far OCC (occExpiry too far
  // past the window, the real "OCC is wrong" case) — same two failure modes as before, just
  // no longer conflating "not today" with "wrong." Skip the check when occExpiryYmd can't
  // parse the symbol at all — a format problem, not an expiry one; the existing null-mark
  // path already surfaces it honestly.
  const occExpiry = occExpiryYmd(occ);
  if (occExpiry != null) {
    const expiryMs = Date.parse(`${occExpiry}T00:00:00Z`);
    const sessionMs = Date.parse(`${r.session_date}T00:00:00Z`);
    if (Number.isFinite(expiryMs) && Number.isFinite(sessionMs)) {
      const dte = Math.round((expiryMs - sessionMs) / 86_400_000);
      if (dte < 0 || dte > ZERODTE_MAX_DTE) return null;
    }
  }
  if (isCondor) {
    return {
      session_date: r.session_date,
      ticker: r.ticker,
      direction: r.direction,
      strike: r.top_strike,
      occ,
      is_condor: true,
      condor_legs: condorLegs,
      entry_premium: r.entry_premium,
      status: r.status,
      peak_premium: r.peak_premium,
      trough_premium: r.trough_premium,
    };
  }
  return {
    session_date: r.session_date,
    ticker: r.ticker,
    direction: r.direction,
    strike: r.top_strike,
    occ,
    entry_premium: r.entry_premium,
    status: r.status,
    peak_premium: r.peak_premium,
    trough_premium: r.trough_premium,
  };
}

/** Bound the tracked set: ledger order (score_max DESC from the fetch) capped hard. */
export function boundActivePlays(
  rows: ZeroDteSetupLogRow[],
  cap = ZERODTE_LIVE_CONTRACT_CAP
): ActiveZeroDtePlay[] {
  const out: ActiveZeroDtePlay[] = [];
  for (const r of rows) {
    const p = toActivePlay(r);
    if (!p) continue;
    out.push(p);
    if (out.length >= cap) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Board setup quotes (watch-only contracts) — registered by the board build
// ---------------------------------------------------------------------------

/** The current board's WATCH-only setup contracts, pushed by the board build. Read
 *  by the poller (to quote) and the payload builder (to surface). A plain module var
 *  (not a DB read) so the lane never has to re-derive or fetch the board — the build
 *  that already assembled it hands the OCCs over. Newest board build wins (replace). */
let boardSetupQuotes: ZeroDteSetupQuote[] = [];

/**
 * Register the current board's watch-only setup contracts for the quote-only lane.
 * Called by zerodte-service.buildZeroDteBoardPayload each build (~5s while the deck /
 * Largo / BIE reads the board). Replaces the prior set wholesale so a setup that fell
 * off the board stops being quoted (its OCC then prunes out of the store next tick).
 */
export function setZeroDteSetupQuotes(quotes: ZeroDteSetupQuote[]): void {
  boardSetupQuotes = Array.isArray(quotes) ? quotes : [];
}

/** The currently-registered watch-only setup contracts (see setZeroDteSetupQuotes). */
export function getZeroDteSetupQuotes(): ZeroDteSetupQuote[] {
  return boardSetupQuotes;
}

/**
 * Merge the entered ledger plays (PRIORITY) with the watch-only board setups into the
 * lane's tracked set, deduped by OCC and hard-capped at ZERODTE_LIVE_CONTRACT_CAP.
 *
 * Guarantees (the lane's guardrails, made STRUCTURAL):
 *  - Entered plays fill the cap FIRST and are never evicted — setups take only the
 *    remaining slots, so a full book of entered plays leaves zero room for setups.
 *  - A setup whose OCC is already an entered play (a committed ticker still surfacing
 *    in the scan on the same contract) is dropped — the entered row owns that OCC
 *    (entry + persist); the setup would only duplicate it.
 *  - A setup with no OCC is skipped (nothing to quote).
 *  - Setup plays are marked quote_only + entry_premium:null so the poller's persist/
 *    exit pass (which iterates the entered list only) can never touch them and their
 *    P&L stays "not entered".
 */
export function mergeTrackedContracts(
  enteredPlays: ActiveZeroDtePlay[],
  quotes: ZeroDteSetupQuote[],
  sessionDate: string,
  cap = ZERODTE_LIVE_CONTRACT_CAP
): { enteredPlays: ActiveZeroDtePlay[]; setupPlays: ActiveZeroDtePlay[] } {
  const entered = enteredPlays.slice(0, cap);
  const seen = new Set<string>();
  for (const p of entered) {
    for (const occ of activePlayQuoteOccs(p)) seen.add(occ);
  }
  const room = cap - entered.length;
  const setupPlays: ActiveZeroDtePlay[] = [];
  for (const q of quotes) {
    if (setupPlays.length >= room) break;
    if (!q?.occ || seen.has(q.occ)) continue;
    seen.add(q.occ);
    setupPlays.push({
      session_date: sessionDate,
      ticker: q.ticker,
      direction: q.direction,
      strike: q.strike,
      occ: q.occ,
      entry_premium: null,
      status: "WATCH",
      peak_premium: null,
      trough_premium: null,
      quote_only: true,
    });
  }
  return { enteredPlays: entered, setupPlays };
}

// ---------------------------------------------------------------------------
// The in-memory mark store (per replica; WS lane is cross-replica via Redis)
// ---------------------------------------------------------------------------

const markStore = new Map<string, ZeroDteLiveMark>();

/** Read one contract's live mark (undefined = never quoted this process). */
export function getZeroDteLiveMark(occ: string): ZeroDteLiveMark | undefined {
  return markStore.get(occ);
}

/**
 * Prune marks for OCCs no longer in the active set. The store is otherwise
 * append-only (a mark is only ever WRITTEN, never removed except by the test
 * reset), so a closed/rolled play's contract would linger for the whole process
 * lifetime — a slow per-replica memory leak over a trading day of turnover.
 * Only ever evicts OCCs ABSENT from `activeOccs`; an OCC that is still active is
 * never touched, so a live play can never lose its mark to the prune.
 */
export function pruneMarkStore(activeOccs: Iterable<string>): void {
  const keep = activeOccs instanceof Set ? activeOccs : new Set(activeOccs);
  for (const occ of markStore.keys()) {
    if (!keep.has(occ)) markStore.delete(occ);
  }
}

/** Write a mark into the store — newest asOf wins (never regress a fresher tick). */
export function putZeroDteLiveMark(m: ZeroDteLiveMark): void {
  const prev = markStore.get(m.occ);
  if (prev && prev.asOf > m.asOf) return;
  // Carry greeks forward: the WS fast lane ticks the mark ~1s but doesn't carry greeks; keep the last
  // REST-snapshot greeks so the terminal always has them (greeks are smooth, so a few-second age is fine).
  if ((m.greeks == null) && prev?.greeks != null) m = { ...m, greeks: prev.greeks };
  markStore.set(m.occ, m);
}

export function markFromSnapshot(occ: string, snap: OptionSnapshot, asOf: number): ZeroDteLiveMark {
  const { mark, source } = resolveZeroDteMark(snap.bid, snap.ask, snap.last);
  // Only surface greeks when the snapshot actually priced at least one — an all-null object is NOT `== null`,
  // so it would defeat the carry-forward guard in putZeroDteLiveMark and BLANK the last-known greeks every
  // time an illiquid/expiring 0DTE snapshot omits them. Collapsing all-null → null lets the last good set ride.
  const anyGreek =
    snap.delta != null || snap.gamma != null || snap.theta != null || snap.vega != null || snap.iv != null;
  return {
    occ,
    bid: snap.bid,
    ask: snap.ask,
    mid: zeroDteMidOf(snap.bid, snap.ask),
    last: snap.last,
    mark,
    source,
    asOf,
    lane: "rest",
    greeks: anyGreek
      ? { delta: snap.delta, gamma: snap.gamma, theta: snap.theta, vega: snap.vega, iv: snap.iv }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Active-set cache (10s) — which contracts the lane tracks
// ---------------------------------------------------------------------------

let activeCache: { plays: ActiveZeroDtePlay[]; fetchedAt: number } | null = null;
/** Ledger rows for open plays — keyed session_date:ticker for the 1s exit engine. */
let activeRowsByKey = new Map<string, ZeroDteSetupLogRow>();
let activeInflight: Promise<ActiveZeroDtePlay[]> | null = null;

async function getActivePlays(now = Date.now()): Promise<ActiveZeroDtePlay[]> {
  if (activeCache && isWsUpdatedAtFresh(activeCache.fetchedAt, ACTIVE_SET_TTL_MS, now)) return activeCache.plays;
  if (activeInflight) return activeInflight;
  activeInflight = (async () => {
    try {
      if (!dbConfigured()) return [];
      const rows = await fetchZeroDteSetupLog(todayEt());
      const plays = boundActivePlays(rows);
      const rowsByKey = new Map<string, ZeroDteSetupLogRow>();
      for (const r of rows) {
        if (toActivePlay(r)) rowsByKey.set(`${r.session_date}:${r.ticker}`, r);
      }
      activeCache = { plays, fetchedAt: Date.now() };
      activeRowsByKey = rowsByKey;
      return plays;
    } catch {
      // DB hiccup: keep serving the previous set rather than dropping the lane.
      return activeCache?.plays ?? [];
    } finally {
      activeInflight = null;
    }
  })();
  return activeInflight;
}

// ---------------------------------------------------------------------------
// The poller — WS-first, batched-REST fill-in, bounded, self-idling
// ---------------------------------------------------------------------------

let pollTimer: ReturnType<typeof setInterval> | null = null;
let tickRunning = false;
let subscribedOccs = new Set<string>();
/** Per (session:ticker) persisted-state memo so status flips persist immediately
 *  and everything else heartbeats at PERSIST_HEARTBEAT_MS. */
const persistMemo = new Map<string, { status: PlayStatus; at: number }>();
const latchMemo = new Map<string, PlayLatch>();

/** One poll tick, exported for tests (deps injectable). Never throws. */
export async function runZeroDteMarkTick(deps?: {
  plays?: ActiveZeroDtePlay[];
  swingPlays?: ActiveZeroDtePlay[];
  setupQuotes?: ZeroDteSetupQuote[];
  rowsByKey?: Map<string, ZeroDteSetupLogRow>;
  fetchSnapshots?: typeof fetchLiveOptionsSnapshot;
  readWsMark?: typeof getLiveOptionMark;
  evaluateExit?: typeof evaluateLedgerRowExit;
  persist?: typeof updateZeroDteLiveState;
  nowMs?: number;
  nowEtMinutes?: number;
  skipPersist?: boolean;
}): Promise<void> {
  if (tickRunning) return; // a slow REST call must not stack ticks
  tickRunning = true;
  try {
    const now = deps?.nowMs ?? Date.now();
    // Entered ledger plays (priority) + the current board's watch-only setup contracts.
    // The merge caps at ZERODTE_LIVE_CONTRACT_CAP with entered FIRST (never evicted) and
    // dedupes setups against entered OCCs — see mergeTrackedContracts. Setups get a quote
    // ONLY; the persist/exit pass below iterates `entered`, never `setupPlays`.
    const enteredRawBase = deps?.plays ?? (await getActivePlays(now));
    const swingEntered = deps?.swingPlays ?? (await fetchActiveSwingPlaysForMarks());
    const enteredRaw = mergeSwingActivePlays(enteredRawBase, swingEntered);
    const quotesRaw = deps?.setupQuotes ?? getZeroDteSetupQuotes();
    const { enteredPlays: entered, setupPlays } = mergeTrackedContracts(enteredRaw, quotesRaw, todayEt());
    if (entered.length === 0 && setupPlays.length === 0) return;

    // Quote the FULL tracked set (entered + watch setups); the persist pass stays entered-only.
    const occs = Array.from(
      new Set([...entered, ...setupPlays].flatMap((p) => activePlayQuoteOccs(p)))
    );

    // Reconcile the mark store to the tracked set: drop marks for contracts that
    // are no longer tracked (closed/rolled entered plays, or setups that fell off the
    // board) so the store can't grow unbounded across a day of turnover. Runs against
    // the SAME set the WS reconcile uses, so a tracked OCC is never evicted
    // (pruneMarkStore only removes absent keys).
    pruneMarkStore(occs);

    // Keep the app-wide options WS pool subscribed to exactly the active set —
    // additive to its own user_positions reconciler (which set-diffs only against
    // symbols it added itself, so it never tears these down).
    if (!deps) reconcileWsSubscriptions(occs);

    // WS-first: any contract with a fresh WS tick skips the REST fill-in.
    const readWs = deps?.readWsMark ?? getLiveOptionMark;
    const misses: string[] = [];
    await Promise.all(
      occs.map(async (occ) => {
        try {
          const ws = await readWs(occ, WS_FRESH_MS);
          if (ws && ws.mark != null) {
            putZeroDteLiveMark({
              occ,
              bid: ws.bid,
              ask: ws.ask,
              mid: zeroDteMidOf(ws.bid, ws.ask),
              // The WS store's mark is already mid-preferred (options-socket midOf)
              // with a last-trade fallback baked in; provenance is flagged from
              // whether a two-sided quote backs it.
              last: null,
              mark: ws.mark,
              source: zeroDteMidOf(ws.bid, ws.ask) != null ? "mid" : "last",
              asOf: ws.ts,
              lane: "ws",
            });
            return;
          }
        } catch {
          /* WS read is best-effort — REST covers it */
        }
        misses.push(occ);
      })
    );

    if (misses.length > 0) {
      // Open plays are asked about often, watch-only ones rarely: every request here comes out of the
      // same small UW allowance that finds plays in the first place.
      const open = new Set(entered.flatMap((p) => activePlayQuoteOccs(p)));
      const fetchSnaps =
        deps?.fetchSnapshots ??
        (async (list: string[]) => {
          const ask = (occs: string[], ttlMs: number) =>
            occs.length ? fetchLiveOptionsSnapshot(occs, { ttlMs, stock: false, liveOnly: true }) : new Map<string, OptionSnapshot>();
          const [a, b] = await Promise.all([
            ask(list.filter((o) => open.has(o)), OPEN_QUOTE_TTL_MS),
            ask(list.filter((o) => !open.has(o)), WATCH_QUOTE_TTL_MS),
          ]);
          return new Map([...a, ...b]);
        });
      try {
        const snaps = await fetchSnaps(misses);
        const asOf = Date.now();
        for (const occ of misses) {
          const snap = snaps.get(occ);
          if (snap) putZeroDteLiveMark(markFromSnapshot(occ, snap, snap.observedAtMs ?? asOf));
        }
      } catch {
        /* best-effort: existing store entries simply age into staleness */
      }
    }

    // Ledger sync FROM THE SAME STORE (B-9 structural rule): latch peak/trough,
    // derive status, persist status flips immediately + heartbeat the rest. The
    // DB write itself is the same GREATEST/LEAST latch scan.ts's cron sync uses,
    // so concurrent writers can only widen, never fight. ENTERED plays ONLY —
    // `setupPlays` (watch-only quotes) are deliberately excluded: a watch setup gets
    // a quote/greeks but NEVER a ledger row, status, persist, exit eval, or latch.
    const persist = deps?.persist ?? (dbConfigured() ? updateZeroDteLiveState : null);
    if (!deps?.skipPersist && persist) {
      const nowEtMinutes =
        deps?.nowEtMinutes ??
        (() => {
          const { hour, minute } = etNowParts();
          return hour * 60 + minute;
        })();
      const rowsByKey = deps?.rowsByKey ?? activeRowsByKey;
      const evalExit = deps?.evaluateExit ?? evaluateLedgerRowExit;
      for (const play of entered) {
        const key = `${play.session_date}:${play.ticker}`;
        const resolved = resolveActivePlayStoreMark(play, (occ) => markStore.get(occ));
        // LATCH mark (peak/trough + the plan hard-stop): tolerates up to
        // LATCH_MAX_MARK_AGE_MS. The trough only ever widens, so a slightly-aged
        // mark can only DEEPEN a latched stop, never lift it — and once the trough
        // has crossed the stop, derivePlayStatus fires CLOSED off the LATCH alone,
        // independent of live-mark freshness (a null mark keeps the prior trough).
        // This protective stop path MUST survive staleness, so it keeps the 30s bar.
        const mark =
          resolved.mark != null &&
          resolved.asOf > 0 &&
          !isZeroDteMarkStale(resolved.asOf, now, LATCH_MAX_MARK_AGE_MS)
            ? resolved.mark
            : null;
        // ENGINE mark (ratchet floor / thesis / flat-timeout / fresh-mark stop-or-
        // target breach): a DIFFERENT contract. 0DTE premium moves 10–30%/min, so a
        // mark-DRIVEN engine exit may only act on a CURRENT quote (≤ ZERODTE_MARK_STALE_MS,
        // the app-wide 5s bar). When the freshest mark is staler, engineMark is null →
        // evaluateLedgerRowExit HOLDs (missing mark = no engine exit, by its own contract),
        // so the engine can never exit at a price nobody currently sees. The latch stop
        // above is unaffected, so capital protection never depends on live-mark freshness.
        const engineMark =
          resolved.mark != null && resolved.asOf > 0 && !isZeroDteMarkStale(resolved.asOf, now)
            ? resolved.mark
            : null;
        // Frozen rails (target/stop/regime) for this row, if the ledger has one — read
        // ONCE per tick and reused across both advancePlayLatch calls below, so the
        // ~1s lane's badge threshold agrees with the ~2min cron sync's (scan.ts) rather
        // than silently re-persisting a stale one every second (2026-09-09 finding: an
        // earlier draft of this fix only patched scan.ts, which this lane's own
        // higher-frequency persist would have kept clobbering back to the old +100%
        // literal within ~1s of every correct flip). Only `trimScaleFirstTranchePct` is
        // threaded through here — `targetPct`/`stopPct` deliberately keep this lane's
        // pre-existing (default PLAN_RULES) behavior, unchanged by this fix, to keep the
        // diff scoped to the trim_scale badge lag rather than also touching the
        // separate, narrower extended-runner-target gap this lane already had.
        const row = rowsByKey.get(key);
        const rails = row ? playRailsFromRow(row) : null;
        let latch = advancePlayLatch(play, latchMemo.get(key) ?? null, mark, nowEtMinutes, {
          deferPlanStop: true,
          trimScaleFirstTranchePct: rails?.trimScaleFirstTranchePct,
        });
        let finalStatus = latch.status;
        let persistMark = mark;

        // B-8 exit engine on the ~1s lane — runs BEFORE the plan-stop latch so a
        // breakeven floor can fire when trough already crossed −50%.
        if (finalStatus !== "CLOSED" && row) {
          const exit = await evalExit(
            row,
            { syncMark: engineMark, status: finalStatus },
            {
              nowMs: now,
              // Persist a newly-armed trim_scale tranche immediately (not just at the
              // heartbeat below) — the NEXT ~1s tick must already see it via
              // row.trims_taken, or the same tranche could re-arm repeatedly within
              // the heartbeat window. A no-op while ZERODTE_TRIM_BANK_LIVE is off.
              onTrimBank: async (trimsTaken) => {
                await persist(play.session_date, play.ticker, {
                  status: finalStatus,
                  mark: persistMark,
                  trimsTaken,
                }).catch(() => {});
              },
            }
          ).catch(() => null);
          if (exit) {
            finalStatus = "CLOSED";
            persistMark = exit.mark;
            latch = { ...latch, status: "CLOSED" };
          }
        }

        if (finalStatus !== "CLOSED") {
          latch = advancePlayLatch(play, latchMemo.get(key) ?? null, mark, nowEtMinutes, {
            trimScaleFirstTranchePct: rails?.trimScaleFirstTranchePct,
          });
          finalStatus = latch.status;
        }

        latchMemo.set(key, latch);
        const prev = persistMemo.get(key);
        const statusChanged = !prev || prev.status !== finalStatus;
        const due = !prev || now - prev.at >= PERSIST_HEARTBEAT_MS;
        if (statusChanged || due) {
          persistMemo.set(key, { status: finalStatus, at: now });
          await persist(play.session_date, play.ticker, { status: finalStatus, mark: persistMark }).catch(() => {});
        }
      }
    }
  } finally {
    tickRunning = false;
  }
}

function reconcileWsSubscriptions(occs: string[]): void {
  try {
    const desired = new Set(occs);
    const toAdd = occs.filter((o) => !subscribedOccs.has(o));
    const toRemove = Array.from(subscribedOccs).filter((o) => !desired.has(o));
    if (toAdd.length) subscribeContracts(toAdd); // strict no-op unless OPTIONS_WS_ENABLED
    if (toRemove.length) unsubscribeContracts(toRemove);
    subscribedOccs = desired;
  } catch {
    /* WS pool optional */
  }
}

/**
 * Start the ~1s live-mark poller for this replica (idempotent). Self-idling:
 * off cash RTH each tick is a single clock check; with no open plays it's one
 * cached-set check per tick and a DB read at most every 10s.
 */
export function ensureZeroDteMarkPoller(): void {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (!isEtCashRth(new Date())) return;
    void runZeroDteMarkTick().catch(() => {});
  }, POLL_TICK_MS);
  (pollTimer as unknown as { unref?: () => void }).unref?.();
}

// ---------------------------------------------------------------------------
// Member payload (SSE frame body + REST fallback body) — memoized per ~tick
// ---------------------------------------------------------------------------

let payloadMemo: { json: string; contentKey: string; builtAt: number } | null = null;

/**
 * A CONTENT signature of a live-marks payload that EXCLUDES the purely time-derived
 * fields — the top-level `as_of` and each row's `mark_age_ms`. Those two advance from
 * `now` on EVERY build even when no quote moved, so a raw-JSON identity compare could
 * never dedupe an unchanged market (the SSE lane's per-tick skip was dead code). The
 * per-quote instant `mark_as_of` is KEPT: it only changes when a NEW quote arrives —
 * which is exactly a content change the lane must push. `stale` is kept too (a mark
 * crossing the 5s bar is a real state change the UI must reflect, once).
 */
export function zeroDteMarksContentKey(payload: ZeroDteLiveMarksPayload): string {
  return JSON.stringify({
    available: payload.available,
    session_date: payload.session_date,
    idle: payload.idle,
    cap: payload.cap,
    marks: payload.marks.map(({ mark_age_ms: _ageOmitted, ...row }) => row),
  });
}

/**
 * Wire precision for the live-marks payload, per FIELD (see src/lib/round-floats.ts).
 *
 * WHY A MAP AND NOT ONE `dp`: this payload mixes three different scales, and a single
 * decimal count is wrong for at least one of them. Rounding it here — at the data layer,
 * on the ONE build both the SSE and the REST lane serialize — is the repo's standing rule;
 * doing it per-renderer is how the same delta ends up shown as 0.97 on one panel and
 * 0.9744760508898113 on another.
 *
 *  - PREMIUMS (bid/ask/mid/last/mark/entry_premium) → 4dp. The NBBO is penny-quoted, but
 *    `mid` = (bid+ask)/2 legitimately lands on a HALF cent (observed live: 128.905), and
 *    cheap 0DTE contracts trade sub-penny. 4dp is lossless for every value this pipeline
 *    actually produces (`midOf`/`mark` are already `toFixed(4)` upstream) while still
 *    capping IEEE noise. 2dp would silently destroy real half-cent mids.
 *  - STRIKE → 4dp. Almost always an integer (untouched by roundFloats anyway), but 2.50/7.50
 *    strikes exist and adjusted contracts can carry more; 4dp never truncates a real strike.
 *  - PERCENTAGES (live_pnl_pct / live_pnl_pct_exec) → 2dp. `pinnedLivePnlPct` already rounds
 *    to 2dp, so this is a no-op today; pinning it here means a future P&L formula can't
 *    reintroduce the noise without tripping the test.
 *  - GREEKS, split by magnitude — this is the part that makes a flat dp unusable:
 *      · delta 4dp  (|Δ| ≤ 1; 4dp = 0.01 shares per contract of resolution)
 *      · theta 4dp  ($/day, magnitudes ~0.01–5 — cents-of-a-cent is already past display)
 *      · iv    4dp  (decimal vol; 4dp = 1 basis point of vol)
 *      · gamma 6dp  ← the reason this override map exists. Live SPY 0DTE gamma is 0.000800;
 *                     at 2dp that is 0.00 (the number is GONE) and at 4dp it collapses to
 *                     one significant figure. 6dp keeps 3+ sig figs across the real range.
 *      · vega  6dp  (same small-magnitude argument: 0.019–0.031 typical, far smaller OTM)
 *
 * `source`/`status`/`occ`/timestamps are strings, `mark_age_ms` is an integer — all pass
 * through roundFloats untouched.
 */
export const ZERODTE_MARKS_WIRE_DP: RoundFloatsKeyDp = {
  bid: 4,
  ask: 4,
  mid: 4,
  last: 4,
  mark: 4,
  entry_premium: 4,
  strike: 4,
  live_pnl_pct: 2,
  live_pnl_pct_exec: 2,
  delta: 4,
  theta: 4,
  iv: 4,
  gamma: 6,
  vega: 6,
};

/** Build the live-marks payload from the active set + the mark store. Pure given
 *  injected inputs (tests); production callers use the cached active set. */
export function buildZeroDteLiveMarksPayloadFrom(
  plays: ActiveZeroDtePlay[],
  nowMs: number,
  sessionDate: string,
  readMark: (occ: string) => ZeroDteLiveMark | undefined = getZeroDteLiveMark,
  /** When set, prefer the 1s lane's latched lifecycle over the 10s active-set cache. */
  latchedStatus?: (play: ActiveZeroDtePlay) => PlayStatus | null
): ZeroDteLiveMarksPayload {
  const marks: ZeroDteLiveMarkRow[] = plays.flatMap((p) => {
    const resolved = resolveActivePlayStoreMark(p, readMark);
    const asOf = resolved.asOf;
    const stale = isZeroDteMarkStale(asOf, nowMs);
    const status = latchedStatus?.(p) ?? p.status;
    // A play the 1s lane has already latched CLOSED must never re-enter the live lane just
    // because ACTIVE_SET_TTL_MS (10s) hasn't re-fetched the ledger yet — `plays` here can still
    // carry a CLOSED play for up to that whole window (the entered-set cache only drops it on
    // its next DB refetch), and without this guard this builder kept computing a FRESH, moving
    // `mark`/`live_pnl_pct` and `stale:false` for it from the still-ticking mark store, so a
    // just-closed play kept rendering as an actively-updating "● LIVE" position for up to 10s
    // after it actually closed (`toActivePlay`'s own contract: "CLOSED = frozen by design").
    // `latchedStatus` already reflects the true per-tick status a full 10s cache cycle sooner
    // than `p.status`, so filtering on it (not `p.status`) drops the row the same tick the 1s
    // lane discovers the close, not the next active-set refresh.
    if (status === "CLOSED") return [];
    const pnlMark = resolved.mark;
    const row: ZeroDteLiveMarkRow = {
      ticker: p.ticker,
      occ: p.occ,
      direction: p.direction,
      strike: p.strike,
      status,
      entry_premium: p.entry_premium,
      bid: resolved.bid,
      ask: resolved.ask,
      mid: resolved.mid,
      last: null,
      mark: pnlMark,
      source: resolved.source,
      mark_as_of: asOf > 0 ? new Date(asOf).toISOString() : null,
      mark_age_ms: asOf > 0 ? Math.max(0, nowMs - asOf) : null,
      stale,
      live_pnl_pct: livePnlPctFor(p.is_condor === true, p.entry_premium, pnlMark),
      // WS-10 monitoring lane: longs mark at BID; condors use conservative 4-leg ask/bid debit.
      live_pnl_pct_exec:
        p.is_condor === true && p.condor_legs?.length === 4
          ? condorSellerPnlPct(
              p.entry_premium,
              condorNetDebitToCloseExec(p.condor_legs, (occ) => readMark(occ))
            )
          : pinnedLivePnlPct(p.entry_premium, resolved.bid),
      greeks: resolved.greeks,
    };
    row.brief_sig = liveMarkBriefSig(row);
    return [row];
  });
  // Round HERE, not in the routes: this is the single build that BOTH the SSE lane
  // (getZeroDteLiveMarksFrame → /marks/stream) and the REST fallback (/marks) serialize,
  // and it is also what `zeroDteMarksContentKey` hashes — so the SSE dedupe now compares
  // the values members actually see instead of re-pushing a frame because the 17th decimal
  // of vega moved.
  return roundFloats(
    {
      available: true,
      as_of: new Date(nowMs).toISOString(),
      session_date: sessionDate,
      idle: marks.length === 0,
      cap: ZERODTE_LIVE_CONTRACT_CAP,
      marks,
    },
    2,
    ZERODTE_MARKS_WIRE_DP
  );
}

/** Serialized payload + its time-independent content key for the SSE/REST routes —
 *  one build shared per ~tick. The SSE lane dedupes on `contentKey` (not `json`,
 *  which always differs via the per-build `as_of`/`mark_age_ms`). */
export async function getZeroDteLiveMarksFrame(): Promise<{ json: string; contentKey: string }> {
  const now = Date.now();
  if (payloadMemo && isWsUpdatedAtFresh(payloadMemo.builtAt, PAYLOAD_MEMO_MS + 1, now)) {
    return { json: payloadMemo.json, contentKey: payloadMemo.contentKey };
  }
  const sessionDate = todayEt();
  // Entered ledger plays (priority, latched status/persist) + the watch-only board
  // setup contracts (quote-only). Same merge the poller quotes, so a setup's OCC is in
  // the payload iff the poller quoted it. quote_only rows skip the latched-status
  // lookup (they have no latch) and carry entry_premium:null → live_pnl_pct:null.
  const enteredRawBase = await getActivePlays(now);
  const swingEntered = await fetchActiveSwingPlaysForMarks();
  const enteredRaw = mergeSwingActivePlays(enteredRawBase, swingEntered);
  const { enteredPlays: entered, setupPlays } = mergeTrackedContracts(
    enteredRaw,
    getZeroDteSetupQuotes(),
    sessionDate
  );
  const payload = buildZeroDteLiveMarksPayloadFrom(
    [...entered, ...setupPlays],
    now,
    sessionDate,
    getZeroDteLiveMark,
    (p) => (p.quote_only ? null : latchMemo.get(`${sessionDate}:${p.ticker}`)?.status ?? null)
  );
  const json = JSON.stringify(payload);
  const contentKey = zeroDteMarksContentKey(payload);
  payloadMemo = { json, contentKey, builtAt: now };
  return { json, contentKey };
}

/** Serialized payload for the REST fallback route — one build shared per ~tick. */
export async function getZeroDteLiveMarksJson(): Promise<string> {
  return (await getZeroDteLiveMarksFrame()).json;
}

// ---------------------------------------------------------------------------
// Test hooks
// ---------------------------------------------------------------------------

/** Test-only: reset every module store/memo between cases. */
export function _resetZeroDteLiveMarksForTest(): void {
  markStore.clear();
  latchMemo.clear();
  persistMemo.clear();
  subscribedOccs = new Set();
  boardSetupQuotes = [];
  activeCache = null;
  activeRowsByKey = new Map();
  activeInflight = null;
  payloadMemo = null;
  tickRunning = false;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
