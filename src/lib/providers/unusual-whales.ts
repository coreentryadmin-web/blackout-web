import { trackedFetch } from "@/lib/api-tracked-fetch";
import { isUwUpstream5xx } from "@/lib/uw-upstream-5xx";
import { isUwTransientNetwork } from "@/lib/uw-transient-network";
import { isSpxEngineCronWindow } from "@/features/spx/lib/spx-play-session-guards";
import { isTradingDayEt, formatEtDate } from "@/features/nighthawk/lib/session";
import { execAtEtYmd, todayEt } from "@/lib/et-date";
import {
  buildUwRequestKey,
  isUwCircuitOpen,
  noteUw429,
  runUwPool,
  throttleUwCoalesced,
} from "@/lib/providers/uw-rate-limiter";
import { rateLimiterEnvNumber } from "@/lib/providers/provider-rate-limiter-shared";
import {
  getUwCacheRedis,
  uwCacheGet,
  uwCacheRead,
  uwCacheSet,
  UW_CACHE_TTL,
  UW_KEYS,
} from "@/lib/providers/uw-shared-cache";
import { uwConfigured } from "./config";
import { dteFromExpiry } from "@/lib/flow-dte";
import { isWsUpdatedAtFresh } from "@/lib/ws/timestamp-freshness";

// REDIS CACHE ACTIVE: with Redis caching most responses are served from cache, so
// live UW calls are rare. Pacing is owned by uw-rate-limiter.ts (UW_MAX_RPS default 2);
// override via the UW_MAX_RPS env var if a tighter/looser ceiling is ever needed.

const BASE = (process.env.UW_API_BASE ?? "https://api.unusualwhales.com").replace(/\/$/, "");
const KEY = process.env.UW_API_KEY ?? "";
const CLIENT_ID = process.env.UW_CLIENT_API_ID ?? "100001";

/** UW Advanced — live options chain, flow, GEX, lit/dark pool, vol analytics, WebSocket streaming. */
export const UW_PLAN_TIER = "advanced" as const;

const TICKER_CHARSET_RE = /^[A-Z0-9.]{1,20}$/;
const PATH_SEGMENT_CHARSET_RE = /^[a-z0-9-]{1,40}$/;
const DATE_SEGMENT_CHARSET_RE = /^[0-9-]{1,10}$/;

/**
 * `ticker` (and technical-indicator function names) are untrusted, user-supplied input on
 * every ticker-taking route, and every one of this file's ~40 `uwGetSafe`/`uwGet` call sites
 * splices it directly into a URL PATH segment via template literal — `/api/stock/${ticker}/
 * ...` — with no URL-encoding and no charset check (same class of bug as
 * polygon-options-gex.ts's `resolveOptionsRoot`, flagged there by CodeQL as request-forgery).
 *
 * Validates against an allowlist charset and REJECTS (returns "") anything that doesn't
 * already conform, rather than stripping bad characters and passing the mangled remainder
 * through. An earlier version of this function did strip-then-pass-through — CodeQL's
 * request-forgery taint tracking does not recognize `String.replace()` as clearing taint (it's
 * a value transform, not a validating guard), so that version still showed up as a live
 * critical alert on the exact commit that shipped it. A `RegExp.test()` guard with a hardcoded
 * fallback on the failing branch is the pattern CodeQL's sanitizer-guard recognition is built
 * for, and it's strictly safer besides: a malformed ticker now fails closed (empty path segment
 * → clean 404 upstream) instead of reaching UW with attacker-influenced-but-mangled content.
 * `.` is kept for BRK.A/BRK.B-style share classes.
 */
export function safeTicker(value: string): string {
  const upper = String(value ?? "").trim().toUpperCase();
  return TICKER_CHARSET_RE.test(upper) ? upper : "";
}

/** Same allowlist-and-reject guard as `safeTicker`, lowercased — for non-ticker path segments
 *  this file interpolates raw (indicator function names, group-flow slugs, OHLC candle sizes).
 *  Free-text values that can legitimately contain spaces (sector names, institution names) go
 *  through `encodeURIComponent` at their own call sites instead — they're not routed here. */
export function safePathSegment(value: string): string {
  const lower = String(value ?? "").trim().toLowerCase();
  return PATH_SEGMENT_CHARSET_RE.test(lower) ? lower : "";
}

/** ISO-date-shaped path segments (option expiries) — digits and hyphens only, allowlisted. */
export function safeDateSegment(value: string): string {
  const trimmed = String(value ?? "").trim();
  return DATE_SEGMENT_CHARSET_RE.test(trimmed) ? trimmed : "";
}

function uwEnvSec(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// Two-layer caching is INTENTIONAL — do not 'dedupe' this away.
//  * In-memory uwResponseCache (this file, L1): per-process, the ONLY cache for the
//    paths in uwCacheTtlMs that callers hit via raw uwGetSafe (economy, net-flow/expiry,
//    group-flow, economic-calendar). It also provides Redis-DOWN fresh-serve + the
//    circuit-open stale-serve fallback (up to UW_SLOW_CACHE_MAX_STALE_MS).
//  * Redis uwCacheGet (uw-shared-cache.ts, L2): cross-process/shared cache, used only by
//    the high-level fetchers (e.g. fetchUwMarketTide).
// /api/market/market-tide is the single path that passes through BOTH (Redis L2 in
// fetchUwMarketTide, then in-memory L1 inside uwGetSafe). That overlap is kept on purpose:
// removing market-tide from uwCacheTtlMs would drop its in-process hit + circuit-open
// stale fallback whenever Redis is unavailable, lowering the covered-path hit-rate and
// changing the resilience of an SPX-desk signal. So the L1 entry stays.
type UwCacheSlot = { data: unknown; fetchedAt: number; ttlMs: number };
const uwResponseCache = new Map<string, UwCacheSlot>();
const UW_SLOW_CACHE_MAX_STALE_MS = 60 * 60 * 1000;

function uwCacheTtlMs(path: string): number {
  if (path.startsWith("/api/economy/")) return uwEnvSec("UW_ECONOMY_CACHE_SEC", 3600) * 1000;
  if (path === "/api/market/market-tide") return uwEnvSec("UW_MARKET_TIDE_CACHE_SEC", 300) * 1000;
  if (path === "/api/net-flow/expiry") return uwEnvSec("UW_NET_FLOW_CACHE_SEC", 120) * 1000;
  // ROOT-CAUSE FIX (Ask Largo standing perf mandate, 2026-10-18 — live ALB TargetResponseTime p99
  // 8.94s/Max 43.2s, UW queue_wait_ms up to 19,460ms, recurring every 13-51min, traced to
  // [api-queue-timing] bursts naming flow-per-expiry + greek-exposure/expiry + net-flow/expiry
  // together). Unlike its two pool-siblings fetched in the SAME runUwPooled fan-out
  // (fetchDeskEnrichmentFields / buildSpxDeskFlow, spx-desk.ts) — fetchUwFlowPerExpiry (Redis L2,
  // 120s, UW_CACHE_TTL.flowPerExpiry) and fetchUwNetFlowExpiry (this file's own L1, just above,
  // 120s) — fetchUwGreekExposureExpiry had NO cache layer anywhere, L1 or L2. buildSpxDeskFlow's
  // wrapper (loadSpxDeskFlow, spx-desk-loader.ts) is cached for only 2s (deskFlowCacheTtlMs),
  // matching the client's own SPX_FLOW_POLL_MS SWR interval — so under live RTH/extended-hours
  // polling this was the single highest-frequency fully-live UW call in the app (~every 2s,
  // continuously), competing for the same cluster-wide GLOBAL_MAX_CONCURRENCY/GLOBAL_MAX_RPS budget
  // the periodic economy (GDP/CPI/UNRATE) + SPX-cluster enrichment bursts also need. 120s matches
  // both siblings exactly — dealer positioning-by-expiry doesn't need sub-2s freshness any more
  // than net-flow/expiry or flow-per-expiry do.
  if (path.endsWith("/greek-exposure/expiry")) {
    return uwEnvSec("UW_GREEK_EXPOSURE_EXPIRY_CACHE_SEC", 120) * 1000;
  }
  if (path.includes("/api/group-flow/")) return uwEnvSec("UW_GROUP_FLOW_CACHE_SEC", 180) * 1000;
  if (path === "/api/market/economic-calendar") return uwEnvSec("UW_MACRO_CALENDAR_CACHE_SEC", 3600) * 1000;
  // IV rank + its daily series are END-OF-DAY data (UW recomputes once per session ~22:35 UTC —
  // see `updated_at`), so they never move intraday. Long TTL as the in-process L1 layer, mirroring
  // /api/economy/. The Redis L2 (uwCacheGet in fetchUwIvRank/Series) is the cross-process cache;
  // this L1 entry also gives the raw-uwGetSafe path a hit + circuit-open stale fallback when Redis
  // is down. Same env knob (UW_IV_RANK_CACHE_SEC) so both layers share one long TTL.
  if (path.endsWith("/volatility/stats") || path.endsWith("/iv-rank")) {
    return uwEnvSec("UW_IV_RANK_CACHE_SEC", 3600) * 1000;
  }
  return 0;
}

function uwEffectiveTtlMs(baseMs: number): number {
  if (isUwCircuitOpen()) return Math.max(baseMs, 30 * 60 * 1000);
  return baseMs;
}

function readUwCache<T>(key: string, allowStale: boolean): T | undefined {
  const slot = uwResponseCache.get(key);
  if (!slot) return undefined;
  const ttl = uwEffectiveTtlMs(slot.ttlMs);
  if (isWsUpdatedAtFresh(slot.fetchedAt, ttl)) return slot.data as T;
  if (allowStale && isWsUpdatedAtFresh(slot.fetchedAt, UW_SLOW_CACHE_MAX_STALE_MS)) return slot.data as T;
  return undefined;
}

function writeUwCache(key: string, path: string, data: unknown): void {
  const ttlMs = uwCacheTtlMs(path);
  if (ttlMs <= 0) return;
  uwResponseCache.set(key, { data, fetchedAt: Date.now(), ttlMs });
}

/** A list is sent as the same key repeated, which is how UW takes `option_symbol[]`. */
type UwParams = Record<string, string | number | string[]>;

let uwCorrelationSeq = 0;

async function uwGet<T>(
  path: string,
  params: UwParams = {},
  signal?: AbortSignal
): Promise<T> {
  if (!uwConfigured()) throw new Error("UW_API_KEY not set");
  if (isUwCircuitOpen()) throw new Error(`Unusual Whales ${path} → 429 circuit`);
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");

  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) for (const x of v) qs.append(k, x);
    else qs.set(k, String(v));
  }

  const url = `${BASE}${path}${qs.size ? `?${qs}` : ""}`;
  const requestKey = buildUwRequestKey(path, params);
  // Generated here (not left to trackedFetch's own default) so the SAME id covers this
  // call's queue-admission wait and its eventual HTTP attempt(s) — joinable in the
  // [api-queue-timing] log / ApiCallEvent ring buffer by one correlation_id end to end.
  const corrId = `uw-${Date.now()}-${++uwCorrelationSeq}`;
  let queueWaitMs: number | null = null;

  // Coalesce on the PARSED JSON, not the Response. A Response body is a one-shot stream,
  // so handing the same in-flight Response to concurrent callers made the 2nd .json()
  // throw 'body already read' — silently dropping greek-exposure / net-prem desk data
  // under load (uwGetSafe swallowed it as null). Parsing inside the coalesced fn lets
  // every concurrent caller share one already-parsed payload.
  //
  // `signal` here is THIS caller's own cancellation intent, not the shared request's —
  // throttleUwCoalesced's reference-counted group (coalesced-abort-group.ts) only
  // actually cancels the underlying fetch once every attached caller (across every
  // product sharing this exact path+params) has detached. A single ticker's wall
  // timeout can never yank a response out from under a different, still-active caller.
  return throttleUwCoalesced(
    requestKey,
    async (groupSignal) => {
      const res = await trackedFetch("unusual_whales", path, url, {
        headers: {
          Authorization: `Bearer ${KEY}`,
          Accept: "application/json",
          "UW-CLIENT-API-ID": CLIENT_ID,
        },
        cache: "no-store",
        correlationId: corrId,
        queueWaitMs,
        signal: groupSignal,
      });
      if (res.status === 429) {
        // Do NOT count the 429 here. uwGetSafe's catch is the single counting site
        // (noteUw429) for the breaker; counting in both this fetch path AND the catch
        // double-incremented recent429Timestamps, tripping the breaker at half
        // CIRCUIT_429_THRESHOLD (and faster under request coalescing: 1 here + N waiters
        // in the catch). Direct-uwGet callers (fetchMarketFlowAlertRows) record the 429
        // in their own catch instead.
        throw new Error(`Unusual Whales ${path} → 429`);
      }
      if (!res.ok) throw new Error(`Unusual Whales ${path} → ${res.status}`);
      return res.json() as Promise<T>;
    },
    signal,
    (waitedMs) => {
      queueWaitMs = waitedMs;
    }
  );
}

/**
 * Governed raw READ passthrough for BIE's get_uw tool — a thin exported wrapper over the private
 * uwGet so BIE can read arbitrary (allowlisted) UW data endpoints WITHOUT bypassing the circuit
 * breaker / request-coalescer / rate limiter that live inside uwGet. Read-only by construction (GET
 * only). The path allowlist is enforced by the caller (provider-read-guard.ts); this keeps the
 * limiter+cache in the path. Never call this with an unvalidated path.
 */
export async function uwReadRaw<T>(path: string, params: Record<string, string | number> = {}): Promise<T> {
  return uwGet<T>(path, params);
}

function extractRows(payload: unknown, depth = 0): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload.filter((r) => r && typeof r === "object") as Record<string, unknown>[];
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    for (const key of ["data", "flow_alerts", "alerts", "body", "results", "indicators", "rows"]) {
      const block = obj[key];
      if (Array.isArray(block)) return block as Record<string, unknown>[];
      // Recurse one level for doubly-nested wrappers e.g. UW economy {"data":{"data":[...]}}
      if (depth === 0 && block && typeof block === "object" && !Array.isArray(block)) {
        const nested = extractRows(block, 1);
        if (nested.length > 0) return nested;
      }
    }
    // Fallback: treat the object itself as a single row if it has any numeric/string values
    const hasData = Object.values(obj).some(v => v !== null && v !== undefined && typeof v !== 'object');
    if (hasData) return [obj];
  }
  return [];
}

export type MarketFlowAlert = {
  ticker: string;
  premium: number;
  option_type: string;
  expiry: string;
  strike: number;
  direction: string;
  score: number;
  route: string;
  alerted_at: string;
  /** UW flow-alerts rule — RepeatedHits, RepeatedHitsAscendingFill, etc. */
  alert_rule: string | null;
  trade_count: number | null;
  has_sweep: boolean;
};

/** Parse an OCC option symbol (e.g. "GOOG260116C00200000") → strike + expiry + side.
 *  UW's WebSocket flow_alerts payload often carries the contract as an OCC symbol
 *  rather than split strike/expiry fields — which left HELIX rows showing "0C -"
 *  once the WS became the primary writer. */
function parseOccSymbol(sym: string): { strike: number; expiry: string; option_type: string } | null {
  const m = /([A-Z.]{1,6})(\d{6})([CP])(\d{8})/.exec(sym.toUpperCase());
  if (!m) return null;
  const [, , ymd, cp, strikeRaw] = m;
  const expiry = `20${ymd.slice(0, 2)}-${ymd.slice(2, 4)}-${ymd.slice(4, 6)}`;
  const strike = Number(strikeRaw) / 1000;
  return {
    strike: Number.isFinite(strike) ? strike : 0,
    expiry,
    option_type: cp === "P" ? "PUT" : "CALL",
  };
}

export function parseUwFlowAlert(row: Record<string, unknown>): MarketFlowAlert {
  // strike/expiry/side: cover REST + WS key variants, then fall back to parsing the
  // OCC option symbol (the WS flow_alerts feed sends the contract symbol, not split
  // fields — REST already had strike/expiry, so this only adds, never overrides).
  let strike = Number(row.strike ?? row.strike_price ?? 0);
  let expiry = String(row.expiry ?? row.expiry_date ?? row.expiration ?? "").slice(0, 10);
  let optRaw = String(row.type ?? row.option_type ?? "").toLowerCase();
  if (!strike || !expiry || !optRaw) {
    const occRaw = String(
      row.option_chain ?? row.option_symbol ?? row.osi_symbol ?? row.chain ?? row.contract ?? ""
    );
    const occ = occRaw ? parseOccSymbol(occRaw) : null;
    if (occ) {
      if (!strike) strike = occ.strike;
      if (!expiry) expiry = occ.expiry;
      if (!optRaw) optRaw = occ.option_type.toLowerCase();
    }
  }
  // TRUTH MANDATE (audit gap #6): never DEFAULT a missing side to "call" — that
  // rendered a real PUT as BULLISH and inverted the whole bull/bear read. When the
  // side is genuinely unparseable, mark it UNKNOWN/non-directional so it is excluded
  // from CALL/PUT tallies and live bias rather than fabricated as a bullish call.
  const isPut = optRaw.startsWith("p");
  const isCall = optRaw.startsWith("c");
  const optionType = isPut ? "PUT" : isCall ? "CALL" : "UNKNOWN";
  const direction = isPut ? "bearish" : isCall ? "bullish" : "unknown";

  const premium = Number(row.total_premium ?? row.premium ?? 0);
  // Leave dte null (route unknown) when expiry is absent — do NOT default dte to 99,
  // which previously forced route="stock" on every timestamp/expiry-less print.
  //
  // ET-ANCHORED via the shared `dteFromExpiry` (HELIX-MAP.md §9.2). This was
  // `ceil((new Date(expiry).getTime() - Date.now()) / 86400000)`, a UTC diff — and
  // `new Date("YYYY-MM-DD")` is UTC midnight, so between 20:00 and 24:00 ET the UTC date is
  // already tomorrow and a NEXT-SESSION expiry evaluated as 0DTE. That fed `route` (the
  // TickerDrawer 0DTE badge), the +15 0DTE score bonus — which is PERSISTED and so outlives the
  // window — and the near-dated persistence floor. Shared rather than re-derived because §9.2 is
  // literally "two derivations of one number"; the read path in db.ts anchors the same way.
  const dte = expiry ? dteFromExpiry(expiry) : null;
  const route =
    premium >= 1_000_000 ? "whale" : dte == null ? "" : dte <= 0 ? "0dte" : "stock";

  // Do NOT fall back to NOW: a timestampless print defaulted to now() looked fresh and
  // produced false Velocity Radar / LIVE-badge spikes. Surface it as "" (unknown) — the
  // persist layer derives the REAL event time from raw.created_at/start_time, and the
  // live tape excludes empty alerted_at from LIVE + sort (audit gap #6).
  let alertedAt = String(row.created_at ?? "");
  if (!alertedAt && row.start_time) {
    const ts = Number(row.start_time);
    if (Number.isFinite(ts)) alertedAt = new Date(ts > 1e12 ? ts : ts * 1000).toISOString();
  }

  const ruleRaw = String(row.alert_rule ?? row.rule_name ?? "").trim();
  const tradeRaw = Number(row.trade_count ?? 0);
  const hasSweep = Boolean(row.has_sweep);

  // UW's flow-alerts API does not return a score field. Compute a derived
  // significance score (0–100) so the HELIX tape has a meaningful sort/filter signal:
  // premium drives ~60% of the score; sweep prints and 0DTE add urgency weight.
  const rawScore = Number(row.score ?? 0);
  const score =
    rawScore > 0
      ? Math.min(100, rawScore)
      : (() => {
          const premPts = premium > 0 ? Math.min(60, Math.round((premium / 1_000_000) * 60)) : 0;
          const sweepPts = hasSweep ? 25 : 0;
          const dtePts = route === "0dte" ? 15 : 0;
          return Math.min(100, premPts + sweepPts + dtePts);
        })();

  return {
    ticker: String(row.ticker ?? "").toUpperCase(),
    premium,
    option_type: optionType,
    expiry,
    strike,
    direction,
    score,
    route,
    // "" when UW gave no real timestamp — never a fabricated now(). An unknown-side
    // row still carries its real time when UW sent one (side and time are independent).
    alerted_at: alertedAt,
    alert_rule: ruleRaw || null,
    trade_count: Number.isFinite(tradeRaw) && tradeRaw > 0 ? tradeRaw : null,
    has_sweep: hasSweep,
  };
}

/** @deprecated use parseUwFlowAlert */
const rowToFlow = parseUwFlowAlert;

async function uwGetSafe<T>(
  path: string,
  params: UwParams = {},
  retries = 2,
  signal?: AbortSignal
): Promise<T | null> {
  if (!uwConfigured()) return null;
  // "Safe" means never throw — an already-cancelled caller gets its honest null,
  // exactly like every other early-out below, rather than propagating an AbortError.
  if (signal?.aborted) return null;

  const cacheKey = buildUwRequestKey(path, params);
  const cacheable = uwCacheTtlMs(path) > 0;
  const freshCached = cacheable ? readUwCache<T>(cacheKey, false) : undefined;
  if (freshCached !== undefined) return freshCached;

  if (isUwCircuitOpen()) {
    const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
    if (stale !== undefined) return stale;
    return null;
  }

  // Wall-clock time budget for the entire retry loop to prevent orphaned retries
  // from starving the shared 2-slot global UW concurrency pool (throttleUw's
  // GLOBAL_MAX_CONCURRENCY). Per-attempt budget checks ensure the loop exits before a
  // scheduled backoff would overshoot the wall. Read directly in milliseconds via
  // rateLimiterEnvNumber (matching the `_MS` name and the sibling `_MS`-suffixed knobs
  // this file's own uw-rate-limiter.ts already uses the same helper for, e.g.
  // UW_CIRCUIT_PAUSE_MS) rather than uwEnvSec, which is this file's SECONDS-based
  // helper (used elsewhere here only for `_SEC`-suffixed cache-TTL knobs) — routing an
  // `_MS` name through the seconds helper would silently turn a value the operator
  // wrote in milliseconds into that many SECONDS (a `UW_GET_SAFE_MAX_RETRY_BUDGET_MS`
  // set to 20000 expecting 20s would instead arm a ~5.5-HOUR budget).
  const maxRetryBudgetMs = rateLimiterEnvNumber("UW_GET_SAFE_MAX_RETRY_BUDGET_MS", 20_000);
  const attemptStartMs = Date.now();

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (signal?.aborted) return null; // cancelled between retries — do not spend another attempt
    try {
      const data = await uwGet<T>(path, params, signal);
      if (cacheable) writeUwCache(cacheKey, path, data);
      return data;
    } catch (err) {
      if (signal?.aborted) return null; // this attempt's failure IS the cancellation — do not retry it
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("403")) {
        console.error(`[uw] PLAN_BLOCKED ${path} — endpoint requires higher tier. Returning null.`);
        return null;
      }
      if (msg.includes("429")) {
        noteUw429(path);
        if (attempt < retries) {
          const delay = 1000 * Math.pow(2, attempt) + Math.random() * 500;
          const elapsedMs = Date.now() - attemptStartMs;
          if (elapsedMs + delay > maxRetryBudgetMs) {
            const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
            if (stale !== undefined) return stale;
            console.warn(`[uw] RATE_LIMITED ${path} — budget exhausted (${elapsedMs}ms/${maxRetryBudgetMs}ms)`);
            return null;
          }
          if (process.env.UW_DEBUG_RETRIES === "1") {
            console.debug(`[uw] RATE_LIMITED ${path} — retry ${attempt + 1} in ${delay.toFixed(0)}ms`);
          }
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
        if (stale !== undefined) return stale;
        console.warn(`[uw] RATE_LIMITED ${path} — exhausted retries`);
        return null;
      }
      // Transient upstream 5xx (502/503/504 blips). NOT a rate-limit, so do NOT call
      // noteUw429 — it must never feed the 429 breaker. Retry with bounded backoff, then
      // fall to stale cache so a single blip can't blank the desk.
      if (isUwUpstream5xx(msg)) {
        if (attempt < retries) {
          const delay = 1000 * Math.pow(2, attempt) + Math.random() * 500;
          const elapsedMs = Date.now() - attemptStartMs;
          if (elapsedMs + delay > maxRetryBudgetMs) {
            const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
            if (stale !== undefined) return stale;
            console.warn(`[uw] UPSTREAM_5XX ${path} — budget exhausted (${elapsedMs}ms/${maxRetryBudgetMs}ms)`);
            return null;
          }
          if (process.env.UW_DEBUG_RETRIES === "1") {
            console.debug(`[uw] UPSTREAM_5XX ${path} — retry ${attempt + 1} in ${delay.toFixed(0)}ms`);
          }
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
        if (stale !== undefined) return stale;
        console.warn(`[uw] UPSTREAM_5XX ${path} — exhausted retries`);
        return null;
      }
      // Transient connect/network blip (UND_ERR_CONNECT_TIMEOUT, EHOSTUNREACH, `fetch
      // failed`, ECONNRESET, a DNS hiccup — the RT-2 class in 00-RUNTIME-FINDINGS.md).
      // NOT an HTTP status error, so it must NOT feed the 429 breaker. Mirror the 5xx
      // branch: bounded-backoff retry, then fall to stale cache so a momentary
      // api.unusualwhales.com blip can't blank the desk (previously this fell straight
      // through to `return null` with no retry and no stale fallback).
      if (isUwTransientNetwork(msg)) {
        if (attempt < retries) {
          const delay = 1000 * Math.pow(2, attempt) + Math.random() * 500;
          const elapsedMs = Date.now() - attemptStartMs;
          if (elapsedMs + delay > maxRetryBudgetMs) {
            const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
            if (stale !== undefined) return stale;
            console.warn(`[uw] NETWORK_BLIP ${path} — budget exhausted (${elapsedMs}ms/${maxRetryBudgetMs}ms)`);
            return null;
          }
          if (process.env.UW_DEBUG_RETRIES === "1") {
            console.debug(`[uw] NETWORK_BLIP ${path} — retry ${attempt + 1} in ${delay.toFixed(0)}ms`);
          }
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        const stale = cacheable ? readUwCache<T>(cacheKey, true) : undefined;
        if (stale !== undefined) return stale;
        console.warn(`[uw] NETWORK_BLIP ${path} — exhausted retries`);
        return null;
      }
      return null;
    }
  }
  return null;
}

function analyzeStrikeGex(rows: Record<string, unknown>[]) {
  let totalCall = 0;
  let totalPut = 0;
  let king: { strike: number; net_gex: number } | null = null;

  for (const row of rows) {
    const strike = Number(row.strike);
    if (!Number.isFinite(strike)) continue;
    const callG = Number(row.call_gamma_oi ?? 0);
    const putG = Number(row.put_gamma_oi ?? 0);
    const net = callG + putG;
    if (!king || Math.abs(net) > Math.abs(king.net_gex)) {
      king = { strike, net_gex: net };
    }
    totalCall += callG;
    totalPut += putG;
  }

  return {
    net_gex: totalCall + totalPut,
    gex_king_strike: king?.strike ?? null,
  };
}

/** 0DTE strike GEX ladder — same expiry-strike feed, strike-level rows for gamma walls. */
export async function fetchUwOdteSpotExposuresByStrike(
  ticker = "SPX",
  expiry: string = todayEt(),
  limit = 500
) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/spot-exposures/expiry-strike`, {
    "expirations[]": expiry,
    limit,
  });
  return extractRows(data);
}

/** Normalize any UW per-strike GEX row to the {strike, call_gamma_oi, put_gamma_oi}
 *  shape analyzeStrikeGexRows expects, tolerating UW's varied field names across the
 *  spot-exposures and greek-exposure endpoints. */
function normalizeUwStrikeGexRow(r: Record<string, unknown>): Record<string, unknown> | null {
  const strike = Number(r.strike ?? r.strike_price);
  if (!Number.isFinite(strike) || strike <= 0) return null;
  let callG = Number(r.call_gamma_oi ?? r.call_gex ?? r.call_gamma ?? NaN);
  let putG = Number(r.put_gamma_oi ?? r.put_gex ?? r.put_gamma ?? NaN);
  if (!Number.isFinite(callG) && !Number.isFinite(putG)) {
    // Some greek-exposure rows give a single net gamma rather than a call/put split.
    const net = Number(r.gamma_oi ?? r.net_gamma_oi ?? r.gex ?? r.net_gex ?? NaN);
    if (!Number.isFinite(net)) return null;
    callG = net; // put the whole net on one side so (call+put) === net downstream
    putG = 0;
  } else {
    callG = Number.isFinite(callG) ? callG : 0;
    putG = Number.isFinite(putG) ? putG : 0;
  }
  return { strike, call_gamma_oi: callG, put_gamma_oi: putG };
}

/**
 * UW fallback for the GEX strike ladder when the Polygon/Massive chain is empty.
 * Tries the 0DTE-correct spot-exposures feed first, then greek-exposure/strike
 * (cumulative — available on plans where /greek-exposure works, which this one is).
 * NOTE: UW spot-exposures endpoints have been observed returning 503 in production
 * (see nighthawk/positioning.ts, spx-desk.ts) — Polygon is the primary GEX source and
 * this whole path is a last-resort fallback. The attempt is kept (cheap, self-logging)
 * so it auto-recovers if UW restores the feed.
 * Returns normalized rows + which source produced them. Logs each attempt so the live
 * source (and any 503/empty) is visible without exposing the UW key.
 */
/** True only during a real trading session (not weekend/holiday/off-hours) — the one window
 *  where "0DTE ladder returned 0 usable strikes" is actually unexpected and worth a warn
 *  instead of routine off-hours noise. Pure/exported so the condition is testable without
 *  the surrounding network calls. */
export function isLiveOdteSession(now = new Date()): boolean {
  return isTradingDayEt(formatEtDate(now)) && isSpxEngineCronWindow(now);
}

export async function fetchUwOdteGexLadder(
  ticker = "SPX"
): Promise<{ rows: Record<string, unknown>[]; source: string }> {
  const attempts: Array<[string, () => Promise<Record<string, unknown>[]>]> = [
    ["spot-exposures/expiry-strike (0DTE)", () => fetchUwOdteSpotExposuresByStrike(ticker)],
    ["greek-exposure/strike (cumulative)", () => fetchUwGreekExposureStrike(ticker)],
  ];
  for (const [name, fn] of attempts) {
    try {
      const raw = await fn();
      const rows = raw
        .map((r) => normalizeUwStrikeGexRow(r))
        .filter((r): r is Record<string, unknown> => r !== null);
      if (rows.length) {
        // Success → info, NOT warn: for SPX (an index not carried in the Polygon/Massive options feed)
        // this UW spot-exposures ladder is the DE-FACTO GEX source, not a degradation — logging it as
        // warn made a healthy per-cycle build read as a red error in production logs (finding #76). The
        // source-failure paths below still warn (those are genuine fallback-chain degradations).
        console.info(`[uw-gex] ${ticker} ladder from ${name}: ${rows.length} strikes`);
        return { rows, source: name };
      }
      // Same finding-#76 pattern as the success-path comment above, one tier earlier: 0DTE
      // contracts genuinely have no fresh data outside a real trading session (holidays,
      // weekends, off-hours) — that's expected and self-recovers via the next tier, not a
      // fallback-chain degradation. Only warn when it happens DURING a session where 0DTE
      // data should exist, so a real regression (UW response shape change, parsing bug)
      // still surfaces instead of being drowned out by routine off-hours noise.
      if (isLiveOdteSession()) {
        console.warn(`[uw-gex-fallback] ${ticker} ${name} returned 0 usable strikes`);
      } else {
        console.info(`[uw-gex-fallback] ${ticker} ${name} returned 0 usable strikes (off-hours/holiday, expected)`);
      }
    } catch (err) {
      console.warn(`[uw-gex-fallback] ${ticker} ${name} threw: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { rows: [], source: "none" };
}

export async function fetchUwMaxPain(ticker = "SPX") {
  const rows = await fetchUwMaxPainRows(ticker);
  const today = todayEt();
  let chosen: number | null = null;
  for (const row of rows) {
    const exp = String(row.expiry ?? "").slice(0, 10);
    const strike = Number(row.max_pain ?? 0);
    if (strike <= 0) continue;
    if (exp === today) return strike;
    if (chosen == null) chosen = strike;
  }
  return chosen;
}

export async function fetchUwMaxPainRows(ticker = "SPX") {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/max-pain`, {});
  return extractRows(data);
}

export async function fetchUwMarketTide() {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.marketTide(), UW_CACHE_TTL.marketTide, async () => {
    const data = await uwGetSafe<Record<string, unknown>>("/api/market/market-tide", {
      interval_5m: "false",
    });
    if (!data) return null;
    const block = data.data;
    const row = Array.isArray(block) ? block[block.length - 1] : block;
    if (!row || typeof row !== "object") return null;
    const r = row as Record<string, unknown>;
    const call = Number(r.net_call_premium ?? r.call_premium ?? 0);
    const put = Number(r.net_put_premium ?? r.put_premium ?? 0);
    const bias = call > put ? "bullish" : put > call ? "bearish" : "neutral";
    return { call_premium: call, put_premium: put, net: call - put, bias };
  });
}

export async function fetchUwNope(ticker = "SPX") {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.nope(ticker), UW_CACHE_TTL.nope, async () => {
    const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/nope`, {});
    if (!data || typeof data !== "object") return null;
    const obj = data as Record<string, unknown>;
    const block = obj.data;
    const row = Array.isArray(block) ? block[block.length - 1] : block;
    if (!row || typeof row !== "object") return null;
    const r = row as Record<string, unknown>;
    // `net_delta` is NOT a real field UW returns here — same class of dead-field-lookup bug as
    // `summarizeGroupGreekFlow`'s `net_delta`/`net_gamma` (PR #3290, 2026-09-02). Live-verified
    // 2026-10-08 against the real `/api/stock/{t}/nope` row shape: `timestamp`, `call_delta`,
    // `put_delta`, `call_vol`, `put_vol`, `stock_vol`, `call_fill_delta`, `put_fill_delta`,
    // `nope_fill`, `nope` — there is no `net_delta` key anywhere on it, so `r.net_delta ?? 0`
    // ALWAYS evaluated to the fabricated fallback. Every caller (SPX desk's `nope_net_delta`,
    // and Largo's `get_nope` tool directly for every non-SPX ticker) rendered "net delta flow =
    // 0" — perfectly balanced dealer positioning — on literally every call, never a measured
    // number. Net option delta flow is the sum of the two signed per-side components UW's own
    // `nope` is itself derived from (same inputs, same row) — compute it when at least one side
    // is present, and OMIT (null) rather than fabricate when neither is, per the absence
    // principle (docs/audit/LARGO-PRODUCT-CONTRACT.md).
    const callDelta = r.call_delta != null ? Number(r.call_delta) : null;
    const putDelta = r.put_delta != null ? Number(r.put_delta) : null;
    return {
      nope: Number(r.nope ?? 0),
      net_delta: callDelta != null || putDelta != null ? (callDelta ?? 0) + (putDelta ?? 0) : null,
    };
  });
}

// IV rank is EOD data — UW recomputes it once per session (~22:35 UTC), so a live hit per call was
// pure rate-limit exposure (this fetcher was previously uncached: uwGetSafe direct, ttl=0). Now it
// rides the Redis shared cache (L2) with a long EOD-cadence TTL, and /volatility/stats also sits in
// uwCacheTtlMs (L1) — same double-layer resilience as market-tide. Return contract is UNCHANGED
// (number|null) so every caller (SPX desk, Nighthawk dossier, Largo, cold-profile runner) is
// unaffected. The circuit-breaker / coalescer still run inside uwGetSafe → uwGet.
export async function fetchUwIvRank(ticker = "SPX", signal?: AbortSignal) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(
    redis,
    UW_KEYS.ivRank(ticker),
    uwEnvSec("UW_IV_RANK_CACHE_SEC", UW_CACHE_TTL.ivRank),
    async (s) => {
      const data = await uwGetSafe<Record<string, unknown>>(`/api/stock/${safeTicker(ticker)}/volatility/stats`, {}, 2, s);
      if (!data) return null;
      const block = data.data;
      const row = Array.isArray(block) ? block[0] : block;
      if (!row || typeof row !== "object") return null;
      const ivRank = (row as Record<string, unknown>).iv_rank;
      return ivRank != null ? Number(ivRank) : null;
    },
    signal,
  );
}

/**
 * Aggregate flow-per-strike rows → the 0DTE flow tilt `{ call_premium, put_premium, net }`.
 * SHARED by `fetchUwFlow0dte` (the live read) and the `uw-cache-refresh` cron (the warm) so both
 * produce the IDENTICAL aggregate and the warm can never write a shape the live read doesn't expect.
 * SHAPE/KEY CONTRACT: this AGGREGATE lives under `UW_KEYS.flowPerStrike` (`flow_per_strike:`); the
 * RAW rows live under the DISTINCT `flow_per_strike_rows:` key (`fetchUwFlowPerStrikeRows`). Never
 * cross-write the two — doing so poisons the SPX desk + Largo 0DTE-flow reads (array vs aggregate).
 */
export function aggregateFlowPerStrikeRows(rows: ReadonlyArray<Record<string, unknown>>): {
  call_premium: number;
  put_premium: number;
  net: number;
} {
  let calls = 0;
  let puts = 0;
  for (const row of rows) {
    calls += Number(row.call_premium ?? 0);
    puts += Number(row.put_premium ?? 0);
  }
  return { call_premium: calls, put_premium: puts, net: calls - puts };
}

/**
 * A flow-per-strike aggregate with BOTH sides exactly 0 is a transient empty/degraded upstream
 * read (live 0DTE flow essentially never nets to exact zero on both legs), not a genuine "no
 * flow" reading. Caching it verbatim under `UW_CACHE_TTL.flowPerStrike` (120s) would overwrite a
 * real aggregate for the full TTL and silently corrupt every downstream reader — confirmed live
 * 2026-10-14: SPX Slayer's desk `flow_0dte_net` field (and the score factor + gate block it
 * drives) flipped between a real multi-hundred-million value and exactly 0/0/0 every ~2 minutes,
 * 1:1 matching this TTL, with every response still reporting `feed_stalled:false` — the bad poll
 * was accepted and served as valid.
 */
export function isDegenerateFlowAggregate(agg: { call_premium: number; put_premium: number }): boolean {
  return agg.call_premium === 0 && agg.put_premium === 0;
}

/** Per-process last-good flow-per-strike aggregate, keyed by ticker — the same in-process sticky
 *  pattern `spx-desk.ts` already uses for GEX walls/flip/unified tape (`lastGoodGexWalls` etc.),
 *  applied here so a single degenerate poll substitutes the prior real value before it ever
 *  reaches the shared Redis cache that every replica and both callers (spx-desk, Largo's
 *  run-tool) read from. */
const lastGoodFlow0dteByTicker = new Map<string, { call_premium: number; put_premium: number; net: number }>();

/**
 * Thrown ONLY from `fetchUwFlow0dte`'s own `uwCacheGet` fetcher, for the genuine cold-start case
 * (a degenerate poll with no per-process `lastGoodFlow0dteByTicker` value to substitute yet) — see
 * that function's own doc comment for why this must never reach `uwCacheGet`'s normal return path.
 */
class ColdStartDegenerateFlow0dteError extends Error {
  constructor(readonly fresh: { call_premium: number; put_premium: number; net: number }) {
    super("cold-start degenerate 0DTE flow aggregate — honest zero, must not be cached");
  }
}

export async function fetchUwFlow0dte(ticker = "SPX") {
  const redis = await getUwCacheRedis();
  const key = safeTicker(ticker);
  try {
    return await uwCacheGet(redis, UW_KEYS.flowPerStrike(ticker), UW_CACHE_TTL.flowPerStrike, async () => {
      const data = await uwGetSafe<unknown>(`/api/stock/${key}/flow-per-strike-intraday`, {});
      const fresh = aggregateFlowPerStrikeRows(extractRows(data));
      if (!isDegenerateFlowAggregate(fresh)) {
        lastGoodFlow0dteByTicker.set(key, fresh);
        return fresh;
      }
      const lastGood = lastGoodFlow0dteByTicker.get(key);
      if (lastGood) return lastGood;
      // BUG FIX (Ask Largo standing mandate, 2026-10-22, follow-up to the 2026-10-14 fix above):
      // the 2026-10-14 fix substitutes a per-process `lastGood` value before a degenerate result
      // reaches `uwCacheGet`'s own write — but on a TRUE cold start (no `lastGood` yet anywhere in
      // THIS process, e.g. right after a deploy restarts every ECS task, or simply the first poll
      // this process has ever made for this ticker), there is nothing to substitute, and
      // `uwCacheGet`'s wrapper (its own `result != null` write-skip, never shape-aware) would still
      // write the bare zero to the SHARED Redis cache for the full 120s TTL — poisoning it for
      // every OTHER replica too, including ones whose OWN in-process `lastGood` map already holds
      // a perfectly real value, because a Redis cache HIT short-circuits before ever calling this
      // fetcher (so their real value is never even consulted). Throwing here — instead of
      // returning `fresh` — stops `uwCacheGet` from ever persisting it, mirroring the
      // `uw-cache-refresh` cron's own write-skip discipline for the identical degenerate shape.
      // Caught just below and converted back into the same honest zero for THIS ONE caller only;
      // every other caller/replica is left free to populate the shared cache with a real value on
      // its own next poll instead of being locked out for the TTL by this process's bad luck.
      throw new ColdStartDegenerateFlow0dteError(fresh);
    });
  } catch (err) {
    if (err instanceof ColdStartDegenerateFlow0dteError) return err.fresh;
    throw err;
  }
}

type MarketFlowRow = { raw: Record<string, unknown>; flow: MarketFlowAlert };

const MARKET_FLOW_CACHE_KEY = "uw:market_flow_alerts";

let marketFlowCache: { expiresAt: number; cachedAt: number; rows: MarketFlowRow[] } | null = null;

const MARKET_FLOW_MAX_STALE_MS = 30 * 60 * 1000;

function marketFlowCacheMs(): number {
  const sec = Number(process.env.UW_FLOW_ALERTS_CACHE_SEC ?? 15);
  return (Number.isFinite(sec) && sec > 0 ? sec : 15) * 1000;
}

function filterMarketFlowRows(
  rows: MarketFlowRow[],
  params?: { limit?: number; ticker?: string; min_premium?: number }
): MarketFlowRow[] {
  let out = rows;
  if (params?.ticker) {
    const t = params.ticker.toUpperCase();
    out = out.filter((r) => r.flow.ticker === t);
  }
  if (params?.min_premium) {
    out = out.filter((r) => r.flow.premium >= params.min_premium!);
  }
  const limit = Math.min(params?.limit ?? 50, 450);
  return out.slice(0, limit);
}

export async function fetchMarketFlowAlerts(params?: {
  limit?: number;
  ticker?: string;
  min_premium?: number;
  newer_than?: string;
}): Promise<MarketFlowAlert[]> {
  const rows = await fetchMarketFlowAlertRows(params);
  return rows.map((r) => r.flow);
}

function flowRowTimestamp(row: MarketFlowRow): number {
  const ms = Date.parse(row.flow.alerted_at);
  return Number.isFinite(ms) ? ms : 0;
}

function flowRowKey(row: MarketFlowRow): string {
  const id = row.raw.id ?? row.raw.uuid ?? row.raw.alert_id;
  if (id != null && String(id).trim()) return String(id);
  const f = row.flow;
  return `${f.ticker}|${f.alerted_at}|${f.strike}|${f.premium}`;
}

/**
 * uwGet wrapper that retries ONLY transient upstream blips — connect-level network errors
 * (the RT-2 class: UND_ERR_CONNECT_TIMEOUT, EHOSTUNREACH, `fetch failed`, ECONNRESET, DNS
 * hiccups) and upstream 5xx — with bounded exponential backoff before rethrowing. 429 and
 * every other HTTP-status error are NOT retried here: they bubble unchanged so the flow-alerts
 * breaker accounting (noteUw429) + 403/partial-serve semantics in fetchMarketFlowAlertRows keep
 * owning them exactly as before. This mirrors uwGetSafe's transient-network / 5xx branches for
 * the DIRECT-uwGet flow path, which previously had NO retry at all — a single momentary
 * api.unusualwhales.com blip on the first page threw straight to the outer catch and served `[]`
 * (a blank HELIX tape) whenever no fresh-enough stale cache existed. Bounded to `retries`
 * attempts (≤3 total, same ceiling as uwGetSafe) — no loop.
 */
async function uwGetWithTransientRetry<T>(
  path: string,
  params: Record<string, string | number>,
  retries = 2,
  signal?: AbortSignal
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
    try {
      return await uwGet<T>(path, params, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const is5xx = isUwUpstream5xx(msg);
      const isNet = isUwTransientNetwork(msg);
      if ((!is5xx && !isNet) || attempt >= retries) throw err;
      const delay = 1000 * Math.pow(2, attempt) + Math.random() * 500;
      if (process.env.UW_DEBUG_RETRIES === "1") {
        console.debug(
          `[uw] flow-alerts ${is5xx ? "UPSTREAM_5XX" : "NETWORK_BLIP"} ${path} — retry ${attempt + 1} in ${delay.toFixed(0)}ms`
        );
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

async function fetchMarketFlowAlertPage(
  query: Record<string, string | number>,
  signal?: AbortSignal
): Promise<MarketFlowRow[]> {
  // Retry transient connect/5xx blips before giving up (429 still bubbles to the caller's
  // breaker + partial-serve logic). Without this a single blip blanked the HELIX tape.
  const data = await uwGetWithTransientRetry<unknown>("/api/option-trades/flow-alerts", query, 2, signal);
  return extractRows(data).map((raw) => ({ raw, flow: rowToFlow(raw) }));
}

export async function fetchMarketFlowAlertRows(params?: {
  limit?: number;
  ticker?: string;
  min_premium?: number;
  newer_than?: string;
  older_than?: string;
}, signal?: AbortSignal): Promise<MarketFlowRow[]> {
  const now = Date.now();
  const hasFreshCache =
    marketFlowCache &&
    isWsUpdatedAtFresh(marketFlowCache.cachedAt, marketFlowCacheMs(), now);
  const desired = Math.min(params?.limit ?? 50, 450);

  if (!params?.newer_than && !params?.older_than) {
    if (hasFreshCache) {
      return filterMarketFlowRows(marketFlowCache!.rows, params);
    }
    try {
      const { sharedCacheGet } = await import("../shared-cache");
      const redisRows = await sharedCacheGet<MarketFlowRow[]>(MARKET_FLOW_CACHE_KEY);
      if (redisRows?.length) {
        marketFlowCache = { expiresAt: now + marketFlowCacheMs(), cachedAt: now, rows: redisRows };
        return filterMarketFlowRows(redisRows, params);
      }
    } catch {
      /* fall through to fetch */
    }
  }

  const baseQuery: Record<string, string | number> = {
    limit: Math.min(desired, 200),
  };
  if (params?.ticker) baseQuery.ticker_symbol = params.ticker.toUpperCase();
  if (params?.min_premium) baseQuery.min_premium = params.min_premium;
  if (params?.newer_than) baseQuery.newer_than = params.newer_than;

  try {
    const paginate = !params?.ticker && desired > 200;
    const merged: MarketFlowRow[] = [];
    const seen = new Set<string>();
    let olderThan: string | undefined = params?.older_than;

    for (let page = 0; page < (paginate ? 3 : 1); page++) {
      const query: Record<string, string | number> = {
        ...baseQuery,
        limit: Math.min(200, desired - merged.length),
      };
      if (olderThan) query.older_than = olderThan;

      let batch: MarketFlowRow[];
      try {
        batch = await fetchMarketFlowAlertPage(query, signal);
      } catch (pageErr) {
        // fetchMarketFlowAlertPage now retries transient connect/5xx blips internally but still
        // has no stale fallback and does NOT retry 429, so a 429 (or an exhausted transient blip)
        // on page 2+ still throws out of the loop and would DISCARD pages already merged, serving
        // only the (older) marketFlowCache. Instead: keep the pages we have.
        //  - first page failed (nothing merged yet) → rethrow so the outer catch runs the
        //    existing stale-cache / breaker-accounting path UNCHANGED.
        //  - already have pages → note the 429 here (the outer catch won't run; preserve the
        //    once-per-failed-attempt breaker count) and break to return the partial merge.
        if (merged.length === 0) throw pageErr;
        const pmsg = pageErr instanceof Error ? pageErr.message : String(pageErr);
        if (pmsg.includes("429")) noteUw429("market/flow-alerts");
        console.warn(
          `[uw] flow-alerts page ${page} failed after ${merged.length} rows — serving partial:`,
          pmsg
        );
        break;
      }
      if (!batch.length) break;

      for (const row of batch) {
        const key = flowRowKey(row);
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(row);
      }

      if (!paginate || merged.length >= desired || batch.length < 200) break;

      const oldest = batch.reduce(
        (acc, row) => {
          const ts = flowRowTimestamp(row);
          return ts < acc.ts ? { ts, iso: row.flow.alerted_at } : acc;
        },
        { ts: Infinity, iso: "" }
      );
      if (!oldest.iso || oldest.ts === Infinity) break;
      olderThan = oldest.iso;
    }

    if (!params?.newer_than && !params?.older_than) {
      marketFlowCache = { expiresAt: now + marketFlowCacheMs(), cachedAt: now, rows: merged };
      void import("../shared-cache").then(({ sharedCacheSet }) =>
        sharedCacheSet(MARKET_FLOW_CACHE_KEY, merged, Math.ceil(marketFlowCacheMs() / 1000))
      );
    }
    return filterMarketFlowRows(merged, params);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("429")) {
      // fetchMarketFlowAlertRows uses uwGet directly (not uwGetSafe), and the 429 count
      // was removed from uwGet's fetch path — record it here so this endpoint still
      // contributes to the breaker once per failed attempt (path isn't in scope at this
      // catch, so use the static endpoint label).
      noteUw429("market/flow-alerts");
    }
    if (marketFlowCache && isWsUpdatedAtFresh(marketFlowCache.cachedAt, MARKET_FLOW_MAX_STALE_MS, now)) {
      console.warn("[uw] flow-alerts rate limited — serving cache:", message);
      return filterMarketFlowRows(marketFlowCache.rows, params);
    }
    if (marketFlowCache) {
      console.warn("[uw] flow-alerts cache too stale — not serving:", message);
    } else {
      console.warn("[uw] flow-alerts failed:", message);
    }
    return [];
  }
}

export type DarkPoolPrint = {
  strike: number;
  premium: number;
  side: string;
  executed_at: string;
  ticker?: string;
};

export type DarkPoolSnapshot = {
  prints: DarkPoolPrint[];
  total_premium: number;
  call_premium: number;
  put_premium: number;
  bias: string;
  pcr: number | null;
  detail: string;
};

function bucketPrice(price: number, step = 5): number {
  return Math.round(Math.round(price / step) * step * 100) / 100;
}

/**
 * ── THE DEFECT ──────────────────────────────────────────────────────────────────────────────────
 * `call`/`put` come from `row.type`/`row.option_type` on a UW **dark-pool** print
 * (`fetchUwDarkPool`/`fetchUwDarkPoolMarketWide`). Dark-pool prints are equity block trades, not
 * options — VERIFIED LIVE against `/api/darkpool/recent` and `/api/darkpool/{ticker}` (2026-08-30):
 * every row carries `ticker`/`price`/`size`/`premium`/`nbbo_bid`/`nbbo_ask`/`market_center`/etc,
 * and NEVER a `type` or `option_type` field. So `optType` is always `""`, and `call`/`put` are
 * always **0** for every ticker, every session, permanently — this is not an intermittent gap in
 * the feed, it is a field the endpoint never had.
 *
 * Before this guard, `call=0, put=0, total>0` fell through to `Math.abs(0 - 0) < total * 0.15` —
 * always true for a positive `total` — and returned `"mixed"`: a confident "measured, balanced
 * institutional flow" verdict computed from a 0/0 split, i.e. from NOTHING. That string is shown
 * to members verbatim on the Meridian Earnings Intel panel (`"$2.2M total · mixed"`,
 * `MeridianEarningsIntelPanel.tsx`), in the Night Hawk dossier text (`"bias mixed"`,
 * `nighthawk/lib/format.ts`), and shipped to Largo as `dark_pool_bias: "mixed"`
 * (`meridian-earnings-intel.ts`) — every one of them a specific, false claim about institutional
 * positioning that was never actually measured. This is the same absence-as-measurement failure
 * `readDarkPoolBias` (helix-darkpool-bias.ts) already fixed for the CLIENT-side buy/sell bias on
 * 2026-08-23 — that fix left this SERVER-side call/put bias, used by a much wider set of
 * consumers, still doing the old thing.
 *
 * ── WHY "neutral" AND NOT A NEW VALUE ───────────────────────────────────────────────────────────
 * `"neutral"` is this function's own existing "nothing to say" value (the `total <= 0` branch,
 * three lines up) — reusing it rather than inventing e.g. `"unknown"` keeps every downstream type
 * union (`"bullish" | "bearish" | "mixed" | null` in `evidence-bundle-map.ts`/`legacy-bridge.ts`/
 * `play-similarity.ts`/`scan.ts`) valid with no signature change, because `total<=0` already
 * produces `"neutral"` through those exact same paths today. VERIFIED SAFE for every scoring
 * consumer found: `nighthawk/lib/scorer.ts`'s `darkPoolBiasMatchesDirection` already treats
 * `"neutral"` and `"mixed"` identically (both -> `null` -> half credit); `spx-signals.ts` excludes
 * both (`dpBias !== "neutral" && dpBias !== "mixed"`); `spx-play-confirmations.ts` passes both
 * (`dp === "neutral" || dp === "mixed"`); `meridian-earnings-report-core.ts`'s `biasScore` scores
 * both 0; `spx-lotto-catalyst.ts`'s `darkPoolDirection` never even reaches the `bias` check
 * (its own `call+put < 500_000` gate already bails first, since call+put is always 0). So this is
 * a pure truthfulness fix to the DISPLAYED/exposed claim — zero scoring or ranking behavior
 * changes anywhere it was checked.
 */
export function darkPoolBias(call: number, put: number, total: number): string {
  if (total <= 0) return "neutral";
  // No typed premium at all -> nothing was actually measured. Falling through to the ratio
  // branches on a 0/0 split would read as "measured, and it's balanced" (see above).
  if (call + put <= 0) return "neutral";
  if (call >= total * 0.65) return "bullish";
  if (put >= total * 0.65) return "bearish";
  if (Math.abs(call - put) < total * 0.15) return "mixed";
  return call > put ? "bullish" : "bearish";
}

/**
 * The snapshot for a ticker whose tape the upstream ANSWERED for, and which is genuinely empty.
 *
 * Exported so the sentence has one home and a test can pin what it asserts. It says something
 * definite about the trading day, so it must only ever be reached when the day was actually
 * looked at — see the guard in `fetchUwDarkPool`.
 */
export function emptyDarkPoolSnapshot(): DarkPoolSnapshot {
  return {
    prints: [],
    total_premium: 0,
    call_premium: 0,
    put_premium: 0,
    bias: "neutral",
    pcr: null,
    detail: "No large dark pool prints today",
  };
}

/**
 * Does today's print count/premium total risk being a silent undercount of the real session?
 *
 * `fetchUwDarkPool`/`fetchUwDarkPoolMarketWide` both ask UW for at most `requestedLimit` rows
 * (default 20, capped 100) and then filter down to today's session — the same "total capped at
 * sample-query LIMIT" shape already fixed this cycle in `error-sink.ts`'s `countAuthFailures`
 * (#7574), `admin-gex-health.ts`'s `summarizeRegimeEvents` (#7575), and
 * `discord-eod-recap.ts`'s HELIX/dark-pool EOD headlines (#7576) — just one layer deeper here:
 * the cap is on an EXTERNAL provider's own page size, not one of our own `LIMIT`-bounded queries,
 * so there is no cheap unbounded `COUNT(*)` to fall back on the way #7575 did.
 *
 * `fetchUwDarkPoolRecent`'s own name, and the UW API convention every other "recent" fetcher in
 * this file follows (`fetchRecentFlows`, `/api/darkpool/recent`), is newest-trade-first. So when
 * the raw response is exactly `requestedLimit` rows long, the real tape may hold MORE than what
 * was fetched — and whether that unfetched remainder falls inside TODAY's own total (making it a
 * real undercount) or entirely before today (making the capped sample already complete) is
 * decidable from the OLDEST row actually returned: if it is still from `today`, the cutoff landed
 * mid-session and there is real, unseen premium from earlier today; if it is from a prior day,
 * every today-row necessarily sorted before it and the full day is already captured.
 *
 * A request that returned FEWER rows than asked for proves there was nothing more to fetch —
 * never flagged as truncated regardless of date. A returned row with no parseable execution
 * timestamp is treated as the worst case (assume truncated) rather than silently assumed safe —
 * absence of a trustworthy boundary is not evidence the sample is complete, same principle as
 * this file's other `uwGetSafe`-null-vs-empty distinction a few lines up.
 */
export function darkPoolSampleMayBeTruncated(
  rawRows: ReadonlyArray<{ executed_at?: unknown; date?: unknown }>,
  requestedLimit: number,
  today: string
): boolean {
  if (rawRows.length < requestedLimit) return false;
  const oldest = rawRows[rawRows.length - 1];
  const execAt = String(oldest?.executed_at ?? oldest?.date ?? "");
  if (!execAt) return true;
  return execAtEtYmd(execAt) === today;
}

/**
 * `${count} print(s) | $${totalM}M` — appends a `+` to BOTH figures when
 * `darkPoolSampleMayBeTruncated` found the sample may not cover the whole session, so the
 * headline reads as the honest lower bound it is rather than a definite day total. Shared by
 * `fetchUwDarkPool`/`fetchUwDarkPoolMarketWide` so the two cannot drift into different wording
 * for the identical condition.
 */
export function darkPoolDetailLine(printCount: number, totalPremium: number, truncated: boolean): string {
  if (!printCount) return "No prints today";
  const plus = truncated ? "+" : "";
  return `${printCount}${plus} print(s) | $${(totalPremium / 1_000_000).toFixed(2)}M${plus}`;
}

/** GET /api/darkpool/{ticker} — large institutional prints */
export async function fetchUwDarkPool(
  ticker = "SPX",
  opts?: { limit?: number; min_premium?: number },
  signal?: AbortSignal
): Promise<DarkPoolSnapshot | null> {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.darkPoolTicker(ticker, opts), UW_CACHE_TTL.darkPoolTicker, async (s) => {
    const params: Record<string, string | number> = {
      limit: Math.min(opts?.limit ?? 20, 100),
    };
    if (opts?.min_premium) params.min_premium = opts.min_premium;

    const data = await uwGetSafe<unknown>(`/api/darkpool/${safeTicker(ticker)}`, params, 2, s);
    // DID THE UPSTREAM ANSWER? `uwGetSafe` never throws — it returns null when UW is not
    // configured, when the circuit breaker is open with no stale cache, on a 403, and when the
    // retries are exhausted. `extractRows(null)` is `[]`, so without this guard a call that never
    // got an answer produced the same object as a call that was answered "there are none", and
    // that object carries a positive claim about the whole trading day.
    //
    // Measured on prod 2026-08-21: `earnings:BEKE:2026-08-21` served `9 print(s) | $2.19M` at
    // ~11:33 and ~11:53 ET and then "No large dark pool prints today" from 12:25, stable across
    // three reads. Dark-pool prints are executed trades already on the tape, so a session's set
    // cannot shrink — 9 to 0 is not something that can be true of the day. And because this
    // fetcher is wrapped in `uwCacheGet`, that false sentence is CACHED for the TTL, which is
    // why it did not flicker.
    //
    // Absence of evidence is not evidence of absence. Unknown returns null, and the consumers
    // already say nothing when they get one: `shapeMeridianDarkPool(null)` emits `detail: null`,
    // and the heatmap's `buildDarkPoolLevels` already treats a null snapshot as no overlay.
    if (data == null) return null;
    const rows = extractRows(data);
    if (!rows.length) return emptyDarkPoolSnapshot();

    const today = todayEt();
    const truncated = darkPoolSampleMayBeTruncated(rows, Number(params.limit), today);
    const prints: DarkPoolPrint[] = [];
    let callPrem = 0;
    let putPrem = 0;
    let total = 0;

    for (const row of rows) {
      const execAt = String(row.executed_at ?? row.date ?? "");
      // Gap #6 (truth): a print with no real executed_at must be DROPPED, not stamped now()
      // — fabricating the current time sorted undated prints into the live tape as
      // just-executed. No trustworthy timestamp → not on the tape.
      if (!execAt) continue;
      const execDay = execAtEtYmd(execAt);
      if (execDay !== today) continue;

      const premium = Number(row.premium ?? row.size ?? row.notional ?? 0);
      if (premium <= 0) continue;

      const strikeRaw = Number(row.strike ?? row.price ?? row.ref_price ?? 0);
      const strike = Number.isFinite(strikeRaw) ? bucketPrice(strikeRaw) : 0;
      const side = String(row.side ?? row.direction ?? "unknown").toLowerCase();
      const optType = String(row.type ?? row.option_type ?? "").toLowerCase();

      prints.push({
        strike,
        premium,
        side,
        // VERBATIM — no `.slice(0, 19)`. See the sibling-propagation note on
        // `normalizeDarkPoolWsPayload` below: slicing strips a trailing "Z" (and any
        // sub-second precision) off a UW ISO timestamp, which `new Date()`/`Date.parse()`
        // then reinterpret as LOCAL time — the exact defect already fixed on
        // `normalizeOptionTradesWsPayload`/`normalizeLitTradesWsPayload`, never propagated here.
        executed_at: execAt,
      });
      total += premium;
      if (optType.includes("call")) callPrem += premium;
      else if (optType.includes("put")) putPrem += premium;
    }

    const bias = darkPoolBias(callPrem, putPrem, total);
    return {
      prints: prints.slice(0, 20),
      total_premium: total,
      call_premium: callPrem,
      put_premium: putPrem,
      bias,
      pcr: callPrem > 0 ? Math.round((putPrem / callPrem) * 100) / 100 : null,
      detail: darkPoolDetailLine(prints.length, total, truncated),
    };
  }, signal);
}

/**
 * Market-wide dark pool snapshot — uses /api/darkpool/recent instead of the ticker-specific
 * endpoint, so it returns data even when the ticker is a cash index (e.g. SPX) that has no
 * equity dark pool entries. Used as the desk fallback when ticker-specific returns empty.
 *
 * Reuses fetchUwDarkPoolRecent (same Redis key + UW pull) and shapes rows into DarkPoolSnapshot —
 * do NOT cache a DarkPoolSnapshot under darkPoolRecent (that key stores raw API rows for Largo/tools).
 */
export async function fetchUwDarkPoolMarketWide(
  opts?: { limit?: number; min_premium?: number }
): Promise<DarkPoolSnapshot | null> {
  const limit = Math.min(opts?.limit ?? 20, 100);
  const rows = await fetchUwDarkPoolRecent(limit);
  const minPremium = opts?.min_premium ?? 0;
  const today = todayEt();
  // Same sample-truncation disclosure as fetchUwDarkPool above, over the RAW rows (before the
  // today/min-premium filter below) — the question is whether the UW page cap itself cut off
  // mid-session, not whether this caller's own premium floor happened to drop a row.
  const truncated = darkPoolSampleMayBeTruncated(rows, limit, today);
  const prints: DarkPoolPrint[] = [];
  let callPrem = 0;
  let putPrem = 0;
  let total = 0;

  for (const row of rows) {
    const execAt = String(row.executed_at ?? row.date ?? "");
    const execDay = execAtEtYmd(execAt);
    if (!execDay || execDay !== today) continue;
    const premium = Number(row.premium ?? row.size ?? row.notional ?? 0);
    if (premium <= 0 || (minPremium > 0 && premium < minPremium)) continue;
    const strikeRaw = Number(row.strike ?? row.price ?? row.ref_price ?? 0);
    const strike = Number.isFinite(strikeRaw) ? bucketPrice(strikeRaw) : 0;
    const side = String(row.side ?? row.direction ?? "unknown").toLowerCase();
    const optType = String(row.type ?? row.option_type ?? "").toLowerCase();
    const ticker = row.ticker ? String(row.ticker) : undefined;
    // VERBATIM — no `.slice(0, 19)`; same sibling-propagation fix as `fetchUwDarkPool` above.
    prints.push({ strike, premium, side, executed_at: execAt, ticker });
    total += premium;
    if (optType.includes("call")) callPrem += premium;
    else if (optType.includes("put")) putPrem += premium;
  }

  const bias = darkPoolBias(callPrem, putPrem, total);
  return {
    prints: prints.slice(0, 20),
    total_premium: total,
    call_premium: callPrem,
    put_premium: putPrem,
    bias,
    pcr: callPrem > 0 ? Math.round((putPrem / callPrem) * 100) / 100 : null,
    detail: darkPoolDetailLine(prints.length, total, truncated),
  };
}

/** Extract raw UW dark-pool row objects from REST or WS payloads (preserves ticker + size). */
export function extractDarkPoolRawRows(raw: unknown): Record<string, unknown>[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  return list.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object"));
}

/**
 * `dark_pool_recent` must store raw UW rows (array). Older builds mistakenly cached a
 * DarkPoolSnapshot object when WS was fresh — unwrap so HELIX/Largo don't see an empty tape.
 */
export function coerceDarkPoolRecentRows(cached: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(cached)) {
    return cached.filter((row): row is Record<string, unknown> => Boolean(row && typeof row === "object"));
  }
  if (cached && typeof cached === "object" && Array.isArray((cached as DarkPoolSnapshot).prints)) {
    const snap = cached as DarkPoolSnapshot;
    return snap.prints.map((p) => ({
      ticker: p.ticker,
      premium: p.premium,
      side: p.side,
      executed_at: p.executed_at,
      price: p.strike,
      strike: p.strike,
    }));
  }
  return null;
}

/**
 * Normalize a raw UW `off_lit_trades` WebSocket payload into DarkPoolSnapshot shape.
 * The WS sends individual trade objects (or arrays of them) — not the REST aggregate structure.
 *
 * ── THE DEFECT (ticker scoping) ────────────────────────────────────────────────────────────────
 * `off_lit_trades` is joined UNSCOPED (`joinWiresForChannel` in uw-socket.ts has no
 * `off_lit_trades` branch, so it falls through to the bare channel name with no `:TICKER`
 * suffix — unlike `option_trades:SPX`/`lit_trades:SPY`/`net_flow:SPX` etc) — i.e. it is a
 * MARKET-WIDE stream of every ticker's dark-pool block prints, not an SPX-only one. The
 * `uw-ws-cache-bridge.ts` seeder's own comment calls it "the SPX ticker-level snapshot" and
 * caches whatever this function returns under `UW_KEYS.darkPoolTicker("SPX")` — but without a
 * ticker filter here, a single WS frame carrying AAPL/TSLA/NVDA (etc.) prints alongside, or
 * instead of, any real SPX print gets aggregated into ONE snapshot (total_premium/bias/pcr all
 * blended across tickers) and stamped onto the "SPX" cache key. Any non-SPX frame — the common
 * case, since the index itself never actually dark-pool-prints under the ticker "SPX" the way
 * single-name equities do — silently overwrites the SPX slot with another name's tape, which
 * `spx-desk.ts`'s `readUwDarkPoolFromRedis("SPX")` then presents as SPX's own dark-pool read.
 * Scoping the normalizer call to `onlyTicker` (passed by the one real caller, the `off_lit_trades`
 * subscribe handler) is the fix — optional and default-unfiltered so every other caller (incl.
 * the existing precision test below, which intentionally uses a non-SPX `symbol`) is unaffected.
 */
export function normalizeDarkPoolWsPayload(raw: unknown, onlyTicker?: string): DarkPoolSnapshot | null {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  if (!list.length) return null;
  const wantTicker = onlyTicker ? onlyTicker.toUpperCase() : null;

  const today = todayEt();
  const prints: DarkPoolPrint[] = [];
  let callPrem = 0;
  let putPrem = 0;
  let total = 0;

  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (wantTicker) {
      const rowTicker = String(r.ticker ?? r.symbol ?? r.underlying ?? "").toUpperCase();
      if (rowTicker !== wantTicker) continue;
    }
    const execAt = String(r.executed_at ?? r.date ?? r.timestamp ?? "");
    // Convert the trade timestamp to ET before extracting the date, so trades between
    // 8 PM–midnight ET (UTC next day) are not silently discarded as "wrong date".
    const execDate = execAt
      ? new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/New_York",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date(execAt))
      : "";
    // Gap #6 (truth): no real executed_at → DROP the print, never stamp now(). A fabricated
    // timestamp sorted undated prints into the live tape as just-executed.
    if (!execAt) continue;
    if (execDate !== today) continue;
    const premium = Number(r.premium ?? r.size ?? r.notional ?? 0);
    if (premium <= 0) continue;
    const strikeRaw = Number(r.strike ?? r.price ?? r.ref_price ?? 0);
    const strike = Number.isFinite(strikeRaw) ? bucketPrice(strikeRaw) : 0;
    const side = String(r.side ?? r.direction ?? "unknown").toLowerCase();
    const optType = String(r.type ?? r.option_type ?? "").toLowerCase();
    const ticker = String(r.ticker ?? r.symbol ?? r.underlying ?? "").toUpperCase() || undefined;
    // VERBATIM — no `.slice(0, 19)`.
    //
    // The slice was there to trim sub-second precision, but on a UW ISO timestamp it strips the
    // trailing "Z": `"2026-06-30T15:04:00Z"` becomes `"2026-06-30T15:04:00"`, which
    // `new Date()`/`Date.parse()` read as LOCAL time, not UTC — silently correct only because
    // production runs UTC, and silently wrong the moment it does not. On UW's real
    // microsecond-precision shape (`"2026-08-21T20:14:37.211537Z"`, captured live on the sibling
    // `created_at` field) it drops the fractional seconds AND the "Z" at once. Every downstream
    // reader that re-parses `DarkPoolPrint.executed_at` — `uw-lit-dark-ratio.ts`'s
    // `latestPrintAgeMs`, `discord-eod-recap.ts`, `helix-coord-window.ts` — inherited the
    // truncated value. This is the SAME defect already fixed on
    // `normalizeOptionTradesWsPayload`/`normalizeLitTradesWsPayload` above (and on
    // `fetchUwDarkPool`/`fetchUwDarkPoolMarketWide`, this function's own REST-path siblings) —
    // never propagated to this `off_lit_trades` WS normalizer, which parses the identical
    // `executed_at ?? date ?? timestamp` shape off the same UW WS transport.
    prints.push({ strike, premium, side, executed_at: execAt, ticker });
    total += premium;
    if (optType.includes("call")) callPrem += premium;
    else if (optType.includes("put")) putPrem += premium;
  }

  if (!prints.length) return null;
  const bias = darkPoolBias(callPrem, putPrem, total);
  return {
    prints: prints.slice(0, 20),
    total_premium: total,
    call_premium: callPrem,
    put_premium: putPrem,
    bias,
    pcr: callPrem > 0 ? Math.round((putPrem / callPrem) * 100) / 100 : null,
    detail: `${prints.length} print(s) · $${(total / 1_000_000).toFixed(2)}M`,
  };
}

/** Normalize UW `interval_flow` WS payload into strike-level intraday flow rows. */
export function normalizeIntervalFlowWsPayload(raw: unknown): Record<string, unknown>[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: Record<string, unknown>[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const strike = Number(r.strike ?? 0);
    const ticker = String(r.ticker ?? r.symbol ?? "SPX").toUpperCase();
    if (!Number.isFinite(strike)) continue;
    out.push({
      ticker,
      strike,
      call_premium: Number(r.call_premium ?? r.call_volume ?? 0),
      put_premium: Number(r.put_premium ?? r.put_volume ?? 0),
    });
  }
  return out;
}

export type TradingHaltEvent = {
  symbol: string;
  halt_type: string;
  reason: string | null;
  halted_at: string | null;
  active: boolean;
};

export type UwOptionTradePrint = {
  id: string;
  underlying: string;
  option_symbol: string;
  price: number;
  size: number;
  premium: number;
  executed_at: string;
  tags: string[];
  /** IV from UW WS payload (present on option_trades channel, absent on flow_alerts channel) */
  iv?: number;
};

/** Normalize UW `option_trades` / `option_trades:TICKER` WS payloads into tape rows. */
export function normalizeOptionTradesWsPayload(raw: unknown): UwOptionTradePrint[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: UwOptionTradePrint[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const underlying = String(r.underlying_symbol ?? r.underlying ?? r.ticker ?? "").toUpperCase();
    if (!underlying) continue;
    const price = Number(r.price ?? 0);
    const size = Number(r.size ?? r.qty ?? 0);
    const premium = Number(r.premium ?? price * size * 100);
    if (!Number.isFinite(premium) || premium <= 0) continue;
    const executedAt = String(r.executed_at ?? r.timestamp ?? "");
    if (!executedAt) continue;
    const tagsRaw = r.tags ?? r.trade_code;
    const tags = Array.isArray(tagsRaw)
      ? tagsRaw.map(String)
      : tagsRaw
        ? [String(tagsRaw)]
        : [];
    const ivRaw = Number(r.iv ?? r.implied_volatility ?? r.volatility ?? NaN);
    out.push({
      // The id is derived from the RAW `executedAt`, deliberately unchanged. It is the dedupe key
      // (`ON CONFLICT (alert_id) DO NOTHING`), so re-deriving it from a normalised timestamp would
      // mint new ids for prints already stored and re-insert a window of duplicates.
      id: String(r.id ?? `${underlying}-${executedAt}-${price}-${size}`),
      underlying,
      option_symbol: String(r.option_symbol ?? r.option_chain ?? ""),
      price,
      size,
      premium,
      /**
       * VERBATIM — no `.slice(0, 19)`.
       *
       * The slice was there to trim sub-second precision, but it destroyed two things instead.
       * On an ISO string it strips the trailing `Z`: `"2026-06-30T15:04:00Z"` becomes
       * `"2026-06-30T15:04:00"`, which ES parses as **LOCAL time**, not UTC — silently correct only
       * because production runs UTC, and silently wrong the moment it does not. On an epoch it
       * kept the digits and left a value `new Date()` cannot parse at all, which is how 70% of the
       * tape lost its print time (see `flow-timestamp.ts`). Sub-second precision parses fine in
       * both forms, so there was nothing to trim.
       */
      executed_at: executedAt,
      tags,
      ...(Number.isFinite(ivRaw) && ivRaw > 0 ? { iv: ivRaw } : {}),
    });
  }
  return out;
}

export type UwLitTradePrint = {
  symbol: string;
  price: number;
  size: number;
  executed_at: string;
  premium: number;
};

/** Normalize UW `lit_trades` / `lit_trades:TICKER` WS payloads. */
export function normalizeLitTradesWsPayload(raw: unknown): UwLitTradePrint[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: UwLitTradePrint[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const symbol = String(r.symbol ?? r.ticker ?? "").toUpperCase();
    if (!symbol) continue;
    const price = Number(r.price ?? 0);
    const size = Number(r.size ?? r.volume ?? 0);
    const premium = Number(r.premium ?? price * size);
    if (!Number.isFinite(price) || price <= 0) continue;
    const executedAt = String(r.executed_at ?? r.timestamp ?? "");
    if (!executedAt) continue;
    out.push({
      symbol,
      price,
      size,
      premium: Number.isFinite(premium) ? premium : price * size,
      /**
       * VERBATIM — no `.slice(0, 19)`. Same defect `normalizeOptionTradesWsPayload` (above)
       * was fixed for, never propagated to this sibling, which parses the identical
       * `r.executed_at ?? r.timestamp` shape off the same UW WS transport. Slicing to 19
       * chars strips an ISO string's trailing `Z` — `"2026-06-30T15:04:00Z"` becomes
       * `"2026-06-30T15:04:00"`, which `new Date()`/`Date.parse()` read as LOCAL time, not
       * UTC (silently correct only on a UTC container) — and on a microsecond-precision
       * timestamp (UW's real shape for the sibling `created_at` field, captured live:
       * `"2026-08-21T20:14:37.211537Z"`) it drops both the fractional seconds AND the `Z` at
       * once. Sub-second-free timestamps parse fine either way, so there was nothing worth
       * trimming here.
       */
      executed_at: executedAt,
    });
  }
  return out;
}

export type UwPriceTick = {
  ticker: string;
  price: number;
  volume: number | null;
  updatedAt: number;
};

/** Normalize UW `price:TICKER` WS payloads. */
export function normalizePriceWsPayload(raw: unknown): UwPriceTick[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: UwPriceTick[] = [];
  const now = Date.now();
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const ticker = String(r.ticker ?? r.symbol ?? r.underlying ?? "").toUpperCase();
    const price = Number(r.close ?? r.price ?? r.last ?? 0);
    if (!ticker || !Number.isFinite(price) || price <= 0) continue;
    const volRaw = Number(r.vol ?? r.volume ?? NaN);
    out.push({
      ticker,
      price,
      volume: Number.isFinite(volRaw) ? volRaw : null,
      updatedAt: now,
    });
  }
  return out;
}

export type UwGexStrikeExpiryRow = {
  ticker: string;
  strike: number;
  expiry: string;
  call_gamma_oi: number;
  put_gamma_oi: number;
  net_gex: number;
  price: number | null;
};

/** Normalize UW `gex_strike_expiry:TICKER` WS payloads into per-strike/expiry GEX rows. */
export function normalizeGexStrikeExpiryWsPayload(raw: unknown): UwGexStrikeExpiryRow[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: UwGexStrikeExpiryRow[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const ticker = String(r.ticker ?? r.symbol ?? r.underlying ?? "").toUpperCase();
    const strike = Number(r.strike ?? r.strike_price ?? 0);
    const expiryRaw = String(r.expiry ?? r.expiration ?? r.expiry_date ?? "").slice(0, 10);
    if (!ticker || !Number.isFinite(strike) || strike <= 0 || !expiryRaw) continue;
    const callG = Number(r.call_gamma_oi ?? r.call_gex ?? r.call_gamma ?? 0);
    const putG = Number(r.put_gamma_oi ?? r.put_gex ?? r.put_gamma ?? 0);
    const call = Number.isFinite(callG) ? callG : 0;
    const put = Number.isFinite(putG) ? putG : 0;
    const priceRaw = Number(r.price ?? r.underlying_price ?? NaN);
    out.push({
      ticker,
      strike,
      expiry: expiryRaw,
      call_gamma_oi: call,
      put_gamma_oi: put,
      net_gex: call + put,
      price: Number.isFinite(priceRaw) ? priceRaw : null,
    });
  }
  return out;
}

/** Sum net GEX across expiries for each strike (matches REST strike-ladder semantics). */
export function aggregateGexStrikeExpiryToLadder(
  rows: readonly UwGexStrikeExpiryRow[],
  ticker: string
): Map<number, number> {
  const sym = ticker.toUpperCase();
  const ladder = new Map<number, number>();
  for (const row of rows) {
    if (row.ticker !== sym) continue;
    ladder.set(row.strike, (ladder.get(row.strike) ?? 0) + row.net_gex);
  }
  return ladder;
}

/** Convert a WS `option_trades` print into `parseUwFlowAlert`-compatible raw fields. */
export function optionTradePrintToFlowRaw(print: UwOptionTradePrint): Record<string, unknown> {
  return {
    id: print.id,
    ticker: print.underlying,
    option_chain: print.option_symbol,
    option_symbol: print.option_symbol,
    premium: print.premium,
    total_premium: print.premium,
    created_at: print.executed_at,
    executed_at: print.executed_at,
    tags: print.tags,
    // Per-contract fill — without this, WS option_trades rows show blank Fill until REST poll.
    ...(Number.isFinite(print.price) && print.price > 0 ? { price: print.price } : {}),
    ...(Number.isFinite(print.size) && print.size > 0 ? { size: print.size } : {}),
    // Forward IV when present so fetchRecentFlows can extract it via raw_payload->'iv'.
    ...(print.iv != null ? { iv: print.iv } : {}),
  };
}

/** Build flow-per-strike row shape from the WS option tape (cron warm / desk overlay). */
export function aggregateOptionTradesToStrikeRows(
  prints: readonly UwOptionTradePrint[],
  ticker: string
): Record<string, unknown>[] {
  const sym = ticker.toUpperCase();
  const byStrike = new Map<number, { call_premium: number; put_premium: number }>();
  for (const p of prints) {
    if (p.underlying !== sym) continue;
    const occ = p.option_symbol ? parseOccSymbol(p.option_symbol) : null;
    const strike = occ?.strike ?? 0;
    if (!strike) continue;
    const bucket = byStrike.get(strike) ?? { call_premium: 0, put_premium: 0 };
    if (occ?.option_type === "PUT") bucket.put_premium += p.premium;
    else bucket.call_premium += p.premium;
    byStrike.set(strike, bucket);
  }
  return [...byStrike.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([strike, prem]) => ({ strike, ...prem }));
}

/** Normalize UW `trading_halts` WS payload into halt events. */
export function normalizeTradingHaltsWsPayload(raw: unknown): TradingHaltEvent[] {
  const rows = Array.isArray(raw) ? raw : (raw as Record<string, unknown>)?.data;
  const list = Array.isArray(rows) ? rows : typeof raw === "object" && raw !== null ? [raw] : [];
  const out: TradingHaltEvent[] = [];
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const symbol = String(r.ticker ?? r.symbol ?? "").toUpperCase();
    if (!symbol) continue;
    const haltType = String(r.halt_type ?? r.type ?? r.state ?? "halt").toLowerCase();
    const active =
      haltType.includes("halt") ||
      haltType.includes("paused") ||
      Boolean(r.halted ?? r.is_halted ?? r.active);
    out.push({
      symbol,
      halt_type: haltType,
      reason: r.reason != null ? String(r.reason) : null,
      halted_at: r.halted_at != null ? String(r.halted_at) : r.timestamp != null ? String(r.timestamp) : null,
      active,
    });
  }
  return out;
}

/** Full strike GEX ladder — GET /api/stock/{t}/spot-exposures/strike */
export async function fetchUwSpotExposuresByStrike(ticker = "SPX", limit = 500) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/spot-exposures/strike`, { limit });
  return extractRows(data);
}

/**
 * Same upstream call as `fetchUwSpotExposuresByStrike`, but ALSO reports whether the fetch ever
 * got a confirmed answer — the same "did it answer" distinction `fetchUwDarkPool`'s
 * `if (data == null) return null` and `fetchUwTickerFlowAlertsResult`'s `failed` flag already
 * encode for their own upstreams. `uwGetSafe` resolves "UW not configured", a 403, the circuit
 * breaker open with no stale cache, and exhausted retries to the IDENTICAL `null` as a
 * genuinely-answered-but-empty page, and `extractRows(null)` is `[]` — so the plain
 * `fetchUwSpotExposuresByStrike` above cannot tell "confirmed no exposures" from "never asked
 * successfully". `polygon-options-gex.ts`'s chain-less negative cache (`markNoChainTicker`) needs
 * exactly that distinction: it must only ever fire for a root CONFIRMED to carry no UW exposures
 * either, never for one where this call simply failed (audit finding, 2026-11-09).
 */
export async function fetchUwSpotExposuresByStrikeResult(
  ticker = "SPX",
  limit = 500
): Promise<{ rows: Record<string, unknown>[]; failed: boolean }> {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/spot-exposures/strike`, { limit });
  return { rows: extractRows(data), failed: data == null };
}

/**
 * Per-ticker flow, WITH the raw UW row alongside the parsed alert — GET /api/stock/{t}/flow-alerts
 *
 * `parseUwFlowAlert` deliberately narrows to the fields `MarketFlowAlert` declares, and the
 * aggressor is not one of them: UW does not send `ask_side_pct` on flow-alerts (0/50 rows on both
 * SPX and SPXW, live-verified 2026-08-23 — the same 0/2780 the persist path measured in July) but
 * DOES send `total_ask_side_prem` + `total_bid_side_prem` on every row. Callers that need to know
 * WHO was the aggressor must therefore see the raw row and derive it with
 * `askPctFromTwoSidedPremium`, exactly as `extractChainFieldsFromRaw` already does on the persist
 * path. Same shape as `fetchMarketFlowAlertPage` returns for the market-wide feed.
 */
export async function fetchUwTickerFlowAlertsWithRaw(
  ticker = "SPX",
  limit = 15
): Promise<Array<{ raw: Record<string, unknown>; flow: MarketFlowAlert }>> {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/flow-alerts`, {
    limit: Math.min(limit, 50),
  });
  return extractRows(data).map((raw) => ({ raw, flow: rowToFlow(raw) }));
}

/** Per-ticker flow — GET /api/stock/{t}/flow-alerts */
export async function fetchUwTickerFlowAlerts(ticker = "SPX", limit = 15) {
  return (await fetchUwTickerFlowAlertsWithRaw(ticker, limit)).map((r) => r.flow);
}

/**
 * Per-ticker flow, WITH explicit tracking of whether the upstream call itself failed —
 * GET /api/stock/{t}/flow-alerts. Sibling of `fetchUwTickerFlowAlertsWithRaw`/
 * `fetchUwTickerFlowAlerts` above, which — like every other `uwGetSafe`-backed fetcher in this
 * file — inherit `uwGetSafe`'s deliberate "never throw" contract: UW not configured, the circuit
 * breaker open with no stale cache, a 403, or an exhausted-retries 429/5xx/network blip ALL
 * resolve to the identical `null`, and `extractRows(null)` is `[]` — the exact same empty array a
 * genuinely-answered, genuinely-quiet ticker produces. Because `fetchUwTickerFlowAlerts` therefore
 * never rejects, a caller's `.catch(() => [])` around it (e.g. `fetchIndexFlowsPooled` in
 * nighthawk/lib/market-wide.ts) can structurally never fire, so a genuine per-ticker UW outage was
 * silently indistinguishable from a flat tape (2026-11-09 audit finding).
 *
 * `fetchUwDarkPool` elsewhere in this file already names this exact collapse and guards it with
 * `if (data == null) return null` before calling `extractRows` — this is the same guard, applied
 * here as a `failed` flag (rather than a nullable return) so the existing callers of
 * `fetchUwTickerFlowAlerts`/`fetchUwTickerFlowAlertsWithRaw` (largo/run-tool.ts, spx-desk.ts) keep
 * their unchanged non-nullable-array contract.
 */
export async function fetchUwTickerFlowAlertsResult(
  ticker = "SPX",
  limit = 15
): Promise<{ alerts: MarketFlowAlert[]; failed: boolean }> {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/flow-alerts`, {
    limit: Math.min(limit, 50),
  });
  return {
    alerts: extractRows(data).map((row) => rowToFlow(row)),
    // `data == null` is the one value `uwGetSafe`'s success path (`uwGet`'s raw parsed JSON body
    // — an array, an object, even `{}`) cannot produce; it is the real, distinguishing failure
    // signal, not a bare `.catch()` (which never fires — see the doc above).
    failed: data == null,
  };
}

export type NetPremTick = { time: string; net: number };

/** Tick-level net premium velocity */
export async function fetchUwNetPremTicks(ticker = "SPY"): Promise<NetPremTick[]> {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.netPremTicks(ticker), UW_CACHE_TTL.netPremTicks, async () => {
    const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/net-prem-ticks`, {});
    const rows = extractRows(data);
    return rows
      .map((r) => ({
        time: String(r.timestamp ?? r.time ?? r.t ?? ""),
        net: Number(r.net_premium ?? r.net ?? r.value ?? 0),
      }))
      .filter((t) => t.time)
      .slice(-40);
  });
}

export type OiChangeItem = {
  strike: number;
  oi_change: number;
  kind: string;
};

/** Intraday OI changes by strike */
export async function fetchUwOiChange(ticker = "SPX", signal?: AbortSignal): Promise<OiChangeItem[]> {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/oi-change`, {}, 2, signal);
  return extractRows(data)
    .map((r) => ({
      strike: Number(r.strike ?? 0),
      oi_change: Number(r.oi_change ?? r.change ?? r.diff ?? 0),
      kind: String(r.type ?? r.option_type ?? "unknown").toLowerCase(),
    }))
    .filter((r) => r.strike > 0 && r.oi_change !== 0)
    .sort((a, b) => Math.abs(b.oi_change) - Math.abs(a.oi_change))
    .slice(0, 12);
}

export type IvTermPoint = { expiry: string; iv: number };

/** IV term structure curve */
export async function fetchUwIvTermStructure(ticker = "SPX", signal?: AbortSignal): Promise<IvTermPoint[]> {
  const sym = safeTicker(ticker);
  for (const path of [
    `/api/stock/${sym}/volatility/term-structure`,
    `/api/stock/${sym}/implied-volatility-term-structure`,
  ]) {
    const data = await uwGetSafe<unknown>(path, {}, 2, signal);
    const rows = extractRows(data)
      .map((r) => ({
        expiry: String(r.expiry ?? r.expiration ?? r.date ?? "").slice(0, 10),
        iv: Number(r.iv ?? r.implied_volatility ?? r.volatility ?? 0),
      }))
      .filter((p) => p.expiry && p.iv > 0)
      .slice(0, 12);
    if (rows.length) return rows;
  }
  return [];
}

/**
 * Per-strike intraday flow ROWS. Cache-reader, like its ~25 sibling accessors: the upstream
 * /flow-per-strike-intraday call is wrapped in `uwCacheGet` so staggered callers (heatmap overlay
 * limit 250, Largo + cron limit 30) collapse to ONE upstream fetch per ticker per TTL — previously
 * it was only request-COALESCED, so each staggered caller spent from the scarce 2-RPS cluster UW
 * budget.
 *
 * KEY: a DISTINCT `flow_per_strike_rows:${ticker}` key (NOT the existing `UW_KEYS.flowPerStrike`,
 * which `fetchUwFlow0dte` already uses for an incompatible AGGREGATE shape — reusing it would
 * collide row-array vs {call_premium,put_premium,net}). TTL mirrors the sibling flow accessor
 * (`UW_CACHE_TTL.flowPerStrike`, 2 min). We cache the UNSLICED rows and slice per-caller AFTER
 * the read, so the 250-row heatmap caller and the 30-row Largo/cron callers share one cached fetch
 * without one starving the other's window.
 */
/** Max rows requested from UW for flow-per-strike (cron + heatmap share one cached fetch). */
export const UW_FLOW_PER_STRIKE_FETCH_CAP = 500;

export async function fetchUwFlowPerStrikeRows(ticker = "SPX", limit = 30) {
  const sym = safeTicker(ticker);
  const cap = Math.min(Math.max(1, limit), UW_FLOW_PER_STRIKE_FETCH_CAP);
  const redis = await getUwCacheRedis();
  const rows = await uwCacheGet(redis, `flow_per_strike_rows:${sym}`, UW_CACHE_TTL.flowPerStrike, async () => {
    const data = await uwGetSafe<unknown>(`/api/stock/${sym}/flow-per-strike-intraday`, {
      limit: UW_FLOW_PER_STRIKE_FETCH_CAP,
    });
    return extractRows(data);
  });
  return rows.slice(0, cap);
}

export async function fetchUwOiPerStrike(ticker = "SPX", limit = 40) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/oi-per-strike`, { limit });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwGreeksByStrike(ticker: string, expiry?: string, limit = 30) {
  const params: Record<string, string | number> = { limit };
  if (expiry) params.expiry = expiry;
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/greeks`, params);
  return extractRows(data).slice(0, limit);
}

// UW's Sector Tide enum uses Yahoo/ETF-style GICS sector NAMES (e.g. "Financial Services",
// "Consumer Cyclical"), matched case-insensitively. Single-word sectors (technology/energy/
// healthcare) worked by luck; "financials" and "consumer_discretionary" are the classic GICS
// labels UW does NOT accept and were 400ing ("Invalid sector") on every uw-cache-refresh cron
// + any Largo get_sector_flow call. This normalizes common GICS/legacy aliases to the exact UW
// enum name so both call sites stop failing. Unknown values pass through (lowercased) unchanged.
const UW_SECTOR_ALIASES: Record<string, string> = {
  financials: "financial services",
  financial: "financial services",
  "financial-services": "financial services",
  consumer: "consumer cyclical",
  "consumer discretionary": "consumer cyclical",
  consumer_discretionary: "consumer cyclical",
  "consumer-discretionary": "consumer cyclical",
  "consumer staples": "consumer defensive",
  consumer_staples: "consumer defensive",
  "consumer-staples": "consumer defensive",
  materials: "basic materials",
  "basic-materials": "basic materials",
  communications: "communication services",
  communication: "communication services",
  telecom: "communication services",
  "communication-services": "communication services",
  "information technology": "technology",
  tech: "technology",
  "health care": "healthcare",
  reit: "real estate",
  reits: "real estate",
  "real-estate": "real estate",
};

export function normalizeUwSector(sector: string): string {
  const lower = sector.trim().toLowerCase().replace(/\s+/g, " ");
  return UW_SECTOR_ALIASES[lower] ?? lower;
}

export async function fetchUwSectorTide(sector = "technology") {
  const normalized = normalizeUwSector(sector);
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.sectorTide(normalized), UW_CACHE_TTL.sectorTide, async () => {
    const data = await uwGetSafe<Record<string, unknown>>(`/api/market/${encodeURIComponent(normalized)}/sector-tide`, {});
    if (!data) return null;
    const block = data.data;
    const row = Array.isArray(block) ? block[block.length - 1] : block;
    return row ?? null;
  });
}

export async function fetchUwInsiderFlow(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/insider-buy-sells`, {});
}

export async function fetchUwCongressTrades(ticker?: string, limit = 25, signal?: AbortSignal) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.congress(ticker?.toUpperCase()), UW_CACHE_TTL.congress, async (s) => {
    const params: Record<string, string | number> = { limit: Math.min(limit, 100) };
    if (ticker) params.ticker = ticker.toUpperCase();
    return uwGetSafe<unknown>("/api/congress/recent-trades", params, 2, s);
  }, signal);
}

/** @deprecated Use fetchShortInterest from polygon.ts as primary (Polygon short interest — no rate limit). UW short float is fallback only when Polygon returns null. */
export async function fetchUwShortFloat(ticker: string) {
  return uwGetSafe<unknown>(`/api/shorts/${safeTicker(ticker)}/interest-float/v2`, {});
}

export async function fetchUwShortScreener(limit = 15) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.shortScreener(), UW_CACHE_TTL.shortScreener, async () => {
    const data = await uwGetSafe<unknown>("/api/short_screener", { limit: Math.min(limit, 50) });
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwFlowPerExpiry(ticker: string, limit = 12, signal?: AbortSignal) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.flowPerExpiry(ticker), UW_CACHE_TTL.flowPerExpiry, async (s) => {
    const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/flow-per-expiry`, {}, 2, s);
    return extractRows(data).slice(0, limit);
  }, signal);
}

/** @deprecated Use fetchPolygonTickerDetails from polygon-largo.ts instead (Polygon reference data — no rate limit). */
export async function fetchUwStockInfo(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/info`, {});
}

/** @deprecated Use fetchBenzingaEarnings from polygon.ts as primary (unlimited, no rate limit). UW earnings is supplemental only. */
export async function fetchUwEarnings(ticker: string) {
  const sym = safeTicker(ticker);
  for (const path of [`/api/earnings/${sym}`, `/api/stock/${sym}/earnings`]) {
    const data = await uwGetSafe<unknown>(path, {});
    const rows = extractRows(data);
    if (rows.length) return rows;
  }
  return [];
}

export async function fetchUwScreenerStocks(limit = 15, signal?: AbortSignal) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.screenerStocks(), UW_CACHE_TTL.screenerStocks, async (s) => {
    const data = await uwGetSafe<unknown>("/api/screener/stocks", { limit: Math.min(limit, 50) }, 2, s);
    return extractRows(data).slice(0, limit);
  }, signal);
}

export async function fetchUwUnusualTrades(ticker?: string, limit = 20) {
  const redis = await getUwCacheRedis();
  // Cache the RAW market-wide feed; filter per-ticker AFTER the cache read.
  // Filtering inside the builder stored one ticker's rows under the shared
  // market-wide key — the same cross-contamination as the congress cache.
  const rows = await uwCacheGet(redis, UW_KEYS.unusualTrades(), UW_CACHE_TTL.unusualTrades, async () => {
    const data = await uwGetSafe<unknown>("/api/unusual-trades/recent", { limit: 100 });
    return extractRows(data);
  });
  let out = Array.isArray(rows) ? rows : [];
  if (ticker) {
    const t = ticker.toUpperCase();
    out = out.filter((r) => String((r as Record<string, unknown>).ticker ?? "").toUpperCase() === t);
  }
  return out.slice(0, limit);
}

export async function fetchUwMarketTopNetImpact(limit = 15) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.topNetImpact(), UW_CACHE_TTL.topNetImpact, async () => {
    const data = await uwGetSafe<unknown>("/api/market/top-net-impact", { limit: Math.min(limit, 50) });
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwMarketOiChange(limit = 25) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.marketOiChange(), UW_CACHE_TTL.marketOiChange, async () => {
    const data = await uwGetSafe<unknown>("/api/market/oi-change", { limit: Math.min(limit, 100) });
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwAtmChains(ticker: string, expirationDate?: string, limit = 30) {
  const params: Record<string, string | number> = {
    limit,
    expiration_date: expirationDate ?? todayEt(),
  };
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/atm-chains`, params);
  return extractRows(data).slice(0, limit);
}

export async function fetchUwOiPerExpiry(ticker: string, limit = 12) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/oi-per-expiry`, {});
  return extractRows(data).slice(0, limit);
}

export async function fetchUwOptionsVolume(ticker: string, limit = 20) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/options-volume`, {});
  return extractRows(data).slice(0, limit);
}

export async function fetchUwEtfInOutflow(etf: string) {
  return uwGetSafe<unknown>(`/api/etfs/${safeTicker(etf)}/in-outflow`, {});
}

export async function fetchUwEtfTide(etf: string) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.etfTide(etf), UW_CACHE_TTL.etfTide, () =>
    uwGetSafe<unknown>(`/api/market/${safeTicker(etf)}/etf-tide`, {})
  );
}

export async function fetchUwLitFlow(ticker: string, limit = 20) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.litFlow(ticker), UW_CACHE_TTL.litFlow, async () => {
    // `ticker` is a PATH param, not a query param. The old call requested the
    // literal route `/api/lit-flow/ticker` (the word "ticker") with the real
    // symbol tacked on as a query — UW returns 200-empty for that bogus path, so
    // the mistake surfaced as "no lit-flow data" rather than an error. Catalog
    // ground truth: `/api/lit-flow/{ticker}`.
    const data = await uwGetSafe<unknown>(`/api/lit-flow/${safeTicker(ticker)}`, {
      limit: Math.min(limit, 50),
    });
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwScreenerContracts(limit = 20) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.screenerContracts(), UW_CACHE_TTL.screenerContracts, async () => {
    const data = await uwGetSafe<unknown>("/api/screener/option-contracts", { limit: Math.min(limit, 100) });
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwSeasonality(ticker: string) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.seasonality(ticker), UW_CACHE_TTL.seasonality, async () => {
    const data = await uwGetSafe<unknown>(`/api/seasonality/${safeTicker(ticker)}/monthly`, {});
    return extractRows(data);
  });
}

export async function fetchUwCongressLateReports(limit = 20) {
  const data = await uwGetSafe<unknown>("/api/congress/late-reports", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

/** @deprecated Use fetchShortVolume from polygon.ts as primary (Polygon short volume data — no rate limit). UW short volume is fallback only when Polygon returns empty results. */
export async function fetchUwShortVolume(ticker: string, limit = 15) {
  const data = await uwGetSafe<unknown>(`/api/shorts/${safeTicker(ticker)}/volume-and-ratio`, {});
  return extractRows(data).slice(0, limit);
}

export async function fetchUwFtds(ticker: string, limit = 15) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.ftds(ticker), UW_CACHE_TTL.ftds, async () => {
    const data = await uwGetSafe<unknown>(`/api/shorts/${safeTicker(ticker)}/ftds`, {});
    return extractRows(data).slice(0, limit);
  });
}

export async function fetchUwRealizedVol(ticker: string, limit = 15, signal?: AbortSignal) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/volatility/realized`, {}, 2, signal);
  return extractRows(data).slice(0, limit);
}

export async function fetchUwRiskReversalSkew(ticker: string, limit = 15, signal?: AbortSignal) {
  const data = await uwGetSafe<unknown>(
    `/api/stock/${safeTicker(ticker)}/historical-risk-reversal-skew`,
    {},
    2,
    signal
  );
  return extractRows(data).slice(0, limit);
}

export async function fetchUwInsiderTransactions(ticker: string, limit = 15, signal?: AbortSignal) {
  // Live-verified 2026-09-12: `/api/insider/transactions` silently IGNORES a `ticker` query
  // param (and `symbol`/`symbols`/`tickers`/`ticker_symbols`) — it 200s and returns the
  // unfiltered market-wide latest-transactions feed regardless of what `ticker` is set to. The
  // real per-ticker filter param is `ticker_symbol` (confirmed: `ticker_symbol=AAPL` returns only
  // AAPL rows; every other spelling returned FSLY/GETY/DBX/... for every ticker tried). Every
  // caller of this function was therefore reading a different, random ticker's transactions and
  // presenting it as the requested ticker's own insider activity — see
  // docs/audit/findings-staging/2026-09-12-nighthawk-insider-ticker-param.md.
  const data = await uwGetSafe<unknown>(
    "/api/insider/transactions",
    {
      ticker_symbol: ticker.toUpperCase(),
      limit: Math.min(limit, 50),
    },
    2,
    signal
  );
  return extractRows(data).slice(0, limit);
}

export async function fetchUwFdaCalendar(ticker: string, limit = 10, signal?: AbortSignal) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.fdaCalendar(), UW_CACHE_TTL.fdaCalendar, async (s) => {
    const data = await uwGetSafe<unknown>("/api/market/fda-calendar", {
      ticker: ticker.toUpperCase(),
      limit: Math.min(limit, 20),
    }, 2, s);
    return extractRows(data).slice(0, limit);
  }, signal);
}

/** Market-wide FDA calendar (no ticker filter) — Meridian timeline + desk scans. */
export async function fetchUwFdaCalendarAll(limit = 50) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(redis, UW_KEYS.fdaCalendarAll(), UW_CACHE_TTL.fdaCalendar, async () => {
    const data = await uwGetSafe<unknown>("/api/market/fda-calendar", {
      limit: Math.min(limit, 50),
    });
    return extractRows(data);
  });
}

export async function fetchUwEarningsEstimates(ticker: string) {
  const data = await uwGetSafe<unknown>(`/api/companies/${safeTicker(ticker)}/earnings-estimates`, {});
  return extractRows(data);
}

export async function fetchUwOptionContractFlow(contractId: string, limit = 20) {
  const data = await uwGetSafe<unknown>(`/api/option-contract/${safeTicker(contractId)}/flow`, {
    limit: Math.min(limit, 50),
  });
  return extractRows(data).slice(0, limit);
}

/** Live NBBO options chain — UW Advanced (real-time). Cross-check with Polygon Options Advanced. */
export async function fetchUwOptionContracts(
  ticker: string,
  opts?: { expiry?: string; option_type?: string; limit?: number }
) {
  const params: Record<string, string | number> = { limit: Math.min(opts?.limit ?? 250, 500) };
  if (opts?.expiry) params.expiry = opts.expiry;
  if (opts?.option_type) params.option_type = opts.option_type;
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/option-contracts`, params);
  return extractRows(data);
}

/** Live NBBO for exactly these contracts of one ticker (bare OCC symbols, no "O:"). */
export async function fetchUwOptionQuotes(ticker: string, symbols: string[]) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/option-contracts`, { "option_symbol[]": symbols, limit: 500 }, 0);
  return extractRows(data).filter((x) => typeof x.option_symbol === "string");
}

/** Recent ticker flow prints — complements flow-alerts for per-ticker tape. */
export async function fetchUwFlowRecent(ticker: string, limit = 25): Promise<MarketFlowAlert[]> {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/flow-recent`, {
    limit: Math.min(limit, 100),
  });
  return extractRows(data)
    .map((raw) => parseUwFlowAlert(raw))
    .slice(0, limit);
}

/** Interpolated IV + percentile for a ticker. */
export async function fetchUwInterpolatedIv(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/interpolated-iv`, {});
}

/** Static GEX by strike (vs spot-exposures which is interpolated). */
export async function fetchUwGreekExposureStrike(ticker: string, limit = 500) {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/greek-exposure/strike`, {
    limit: Math.min(limit, 500),
  });
  return extractRows(data);
}

/** Market-wide dark pool prints. */
export async function fetchUwDarkPoolRecent(limit = 25) {
  const redis = await getUwCacheRedis();
  const key = UW_KEYS.darkPoolRecent();
  const capped = Math.min(limit, 100);
  const cached = await uwCacheRead<unknown>(key);
  const coerced = coerceDarkPoolRecentRows(cached);
  if (coerced?.length) return coerced.slice(0, capped);

  const rows = await uwCacheGet(redis, key, UW_CACHE_TTL.darkPoolRecent, async () => {
    const data = await uwGetSafe<unknown>("/api/darkpool/recent", { limit: capped });
    return extractRows(data).slice(0, capped);
  });
  const normalized = coerceDarkPoolRecentRows(rows);
  if (normalized?.length) return normalized.slice(0, capped);

  // Poisoned cache (snapshot object) — bypass and rewrite with a REST pull.
  const data = await uwGetSafe<unknown>("/api/darkpool/recent", { limit: capped });
  const fresh = extractRows(data).slice(0, capped);
  if (redis && fresh.length) {
    await uwCacheSet(redis, key, UW_CACHE_TTL.darkPoolRecent, fresh);
  }
  return fresh;
}

/** Hottest chains / bullish-bearish option screener. */
export async function fetchUwScreenerOptionContracts(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/screener/option-contracts", { limit: Math.min(limit, 150) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwFinancials(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/financials`, {});
}

export async function fetchUwIncomeStatements(ticker: string, reportType = "quarterly") {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/income-statements`, {
    report_type: reportType,
  });
  return extractRows(data);
}

export async function fetchUwBalanceSheets(ticker: string, reportType = "quarterly") {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/balance-sheets`, {
    report_type: reportType,
  });
  return extractRows(data);
}

export async function fetchUwCashFlows(ticker: string, reportType = "quarterly") {
  const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/cash-flows`, {
    report_type: reportType,
  });
  return extractRows(data);
}

/**
 * @deprecated Use fetchPolygonMtfTechnicals from polygon-largo.ts instead (full MTF stack via Polygon — no rate limit).
 * UW technical indicators are fallback only when Polygon MTF returns null.
 */
export async function fetchUwTechnicalIndicator(
  ticker: string,
  fn: string,
  opts?: { interval?: string; time_period?: number; series_type?: string }
) {
  const params: Record<string, string | number> = {};
  if (opts?.interval) params.interval = opts.interval;
  if (opts?.time_period) params.time_period = opts.time_period;
  if (opts?.series_type) params.series_type = opts.series_type;
  const data = await uwGetSafe<unknown>(
    `/api/stock/${safeTicker(ticker)}/technical-indicator/${safePathSegment(fn)}`,
    params
  );
  return extractRows(data);
}

/** Daily IV rank time series. EOD data (same ~22:35 UTC cadence as fetchUwIvRank) → long-TTL cached
 *  (Redis L2 + /iv-rank in uwCacheTtlMs L1) so the series doesn't re-hit UW per call. Return contract
 *  unchanged (rows[]); the limit is part of the cache key so divergent callers don't cross-poison. */
export async function fetchUwIvRankSeries(ticker: string, limit = 30) {
  const redis = await getUwCacheRedis();
  return uwCacheGet(
    redis,
    UW_KEYS.ivRankSeries(ticker, limit),
    uwEnvSec("UW_IV_RANK_CACHE_SEC", UW_CACHE_TTL.ivRankSeries),
    async () => {
      const data = await uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/iv-rank`, {});
      return extractRows(data).slice(0, limit);
    },
  );
}

export function formatUwOptionContracts(
  rows: Record<string, unknown>[],
  spot: number,
  optionType?: "call" | "put",
  limit = 28
) {
  const want = optionType?.toLowerCase();
  return rows
    .filter((r) => {
      const type = String(r.type ?? r.option_type ?? r.contract_type ?? "").toLowerCase();
      if (want && !type.startsWith(want.slice(0, 1))) return false;
      return Number(r.strike ?? r.strike_price ?? 0) > 0;
    })
    .sort(
      (a, b) =>
        Math.abs(Number(a.strike ?? a.strike_price ?? 0) - spot) -
        Math.abs(Number(b.strike ?? b.strike_price ?? 0) - spot)
    )
    .slice(0, limit)
    .map((r) => ({
      strike: Number(r.strike ?? r.strike_price ?? 0),
      type: r.type ?? r.option_type ?? r.contract_type,
      expiry: String(r.expiry ?? r.expiration ?? r.expiration_date ?? "").slice(0, 10),
      oi: Number(r.open_interest ?? r.oi ?? 0),
      iv: Number(r.implied_volatility ?? r.iv ?? 0),
      delta: Number(r.delta ?? 0),
      gamma: Number(r.gamma ?? 0),
      bid: Number(r.nbbo_bid ?? r.bid ?? 0),
      ask: Number(r.nbbo_ask ?? r.ask ?? 0),
      volume: Number(r.volume ?? 0),
    }));
}

export function uwOptionsMeta() {
  return { data_delay: "real-time", source: "unusual_whales_advanced", plan: UW_PLAN_TIER };
}

export function sym(ticker: string): string {
  // Strip the I: index prefix BEFORE the charset guard (safeTicker would otherwise strip the
  // colon and leave the prefix's "I" stuck to the symbol, e.g. "I:SPX" -> "ISPX").
  return safeTicker(String(ticker ?? "").toUpperCase().replace(/^I:/, ""));
}

export async function fetchUwGexLevels(ticker: string, limit = 500) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/gex-levels`, { limit: Math.min(limit, 500) });
  return extractRows(data);
}

export async function fetchUwPredictionsInsiders(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/predictions/insiders", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwPredictionsSmartMoney(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/predictions/smart-money", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwPredictionsUnusual(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/predictions/unusual", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwPredictionsWhales(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/predictions/whales", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export type PredictionConsensusSignal = {
  ticker: string;
  direction: "bullish" | "bearish" | "neutral";
  confidence_pct: number;
  sources: string[];
  headline: string;
};

function parsePredictionRow(row: Record<string, unknown>, source: string): PredictionConsensusSignal | null {
  const ticker = String(row.ticker ?? row.symbol ?? row.asset ?? row.underlying ?? "").toUpperCase();
  if (!ticker || ticker.length > 6) return null;

  const bullish = Number(row.bullish_pct ?? row.bullish ?? row.yes_pct ?? row.long_pct ?? 0);
  const bearish = Number(row.bearish_pct ?? row.bearish ?? row.no_pct ?? row.short_pct ?? 0);
  let confidence = Number(row.confidence ?? row.confidence_score ?? row.score ?? row.conviction ?? 0);
  if (confidence <= 0) confidence = Math.max(bullish, bearish);

  let direction: "bullish" | "bearish" | "neutral" = "neutral";
  if (bullish > bearish + 5) direction = "bullish";
  else if (bearish > bullish + 5) direction = "bearish";

  const confidence_pct = confidence > 0 && confidence <= 1 ? confidence * 100 : confidence;
  if (!Number.isFinite(confidence_pct) || confidence_pct <= 0) return null;

  const pct = Number(confidence_pct.toFixed(0));
  return {
    ticker,
    direction,
    confidence_pct: pct,
    sources: [source],
    headline: `${source.replace(/_/g, " ")} ${pct}% ${direction} on ${ticker}`,
  };
}

function mergePredictionSignals(
  byTicker: Map<string, PredictionConsensusSignal>,
  rows: Record<string, unknown>[],
  source: string
) {
  for (const r of rows) {
    const sig = parsePredictionRow(r, source);
    if (!sig) continue;
    const cur = byTicker.get(sig.ticker);
    if (!cur) {
      byTicker.set(sig.ticker, sig);
      continue;
    }
    byTicker.set(sig.ticker, {
      ...cur,
      confidence_pct: Math.max(cur.confidence_pct, sig.confidence_pct),
      sources: Array.from(new Set([...cur.sources, ...sig.sources])),
      direction: sig.confidence_pct >= cur.confidence_pct ? sig.direction : cur.direction,
      headline:
        sig.confidence_pct >= cur.confidence_pct
          ? sig.headline
          : `${cur.sources.join("+")} ${cur.confidence_pct}% ${cur.direction} on ${cur.ticker}`,
    });
  }
}

/** UW prediction-market consensus — insiders, smart money, unusual, whales. */
export async function fetchUwPredictionsConsensus(limit = 20, ticker?: string) {
  const [insiders, smart, unusual, whales] = await Promise.all([
    fetchUwPredictionsInsiders(limit),
    fetchUwPredictionsSmartMoney(limit),
    fetchUwPredictionsUnusual(limit),
    fetchUwPredictionsWhales(limit),
  ]);

  const byTicker = new Map<string, PredictionConsensusSignal>();
  mergePredictionSignals(byTicker, insiders, "insiders");
  mergePredictionSignals(byTicker, smart, "smart_money");
  mergePredictionSignals(byTicker, unusual, "unusual");
  mergePredictionSignals(byTicker, whales, "whales");

  let signals = Array.from(byTicker.values()).sort((a, b) => b.confidence_pct - a.confidence_pct);
  if (ticker) {
    const filterSym = sym(ticker);
    signals = signals.filter((s) => s.ticker === filterSym);
  }

  return {
    source: "unusual_whales",
    signal_count: signals.length,
    top_signals: signals.slice(0, limit),
    raw_counts: {
      insiders: insiders.length,
      smart_money: smart.length,
      unusual: unusual.length,
      whales: whales.length,
    },
  };
}

export async function fetchUwGreekFlow(ticker: string, expiry?: string, limit = 500, signal?: AbortSignal) {
  const s = sym(ticker);
  const path = expiry
    ? `/api/stock/${s}/greek-flow/${safeDateSegment(expiry)}`
    : `/api/stock/${s}/greek-flow`;
  const data = await uwGetSafe<unknown>(path, { limit: Math.min(limit, 500) }, 2, signal);
  return extractRows(data);
}

export type UwMacroIndicatorSnapshot = {
  indicator: string;
  label: string;
  latest_value: number | null;
  prior_value: number | null;
  change_pct: number | null;
  as_of: string | null;
  rows: Record<string, unknown>[];
};

export const UW_MACRO_INDICATORS = [
  { id: "GDP", slug: "gdp", label: "GDP" },
  { id: "CPI", slug: "cpi", label: "CPI" },
  { id: "UNRATE", slug: "unemployment", label: "Unemployment" },
] as const;

/** UW economy paths use kebab slugs — not FRED tickers (UNRATE) or uppercase (GDP). */
const UW_ECONOMY_SLUG_ALIASES: Record<string, string> = {
  GDP: "gdp",
  CPI: "cpi",
  UNRATE: "unemployment",
  UNEMPLOYMENT: "unemployment",
  INFLATION: "inflation",
  "FED-FUNDS": "fed-funds",
  FED_FUNDS: "fed-funds",
  "TREASURY-YIELD": "treasury-yield",
  TREASURY_YIELD: "treasury-yield",
  "GDP-PER-CAPITA": "gdp-per-capita",
  GDP_PER_CAPITA: "gdp-per-capita",
  "RETAIL-SALES": "retail-sales",
  RETAIL_SALES: "retail-sales",
  DURABLES: "durables",
  PAYROLLS: "payrolls",
};

const UW_ECONOMY_VALID_SLUGS = new Set([
  "gdp",
  "gdp-per-capita",
  "treasury-yield",
  "fed-funds",
  "cpi",
  "inflation",
  "retail-sales",
  "durables",
  "unemployment",
  "payrolls",
]);

function resolveUwEconomySlug(indicator: string): string {
  const trimmed = indicator.trim();
  const upper = trimmed.toUpperCase().replace(/_/g, "-");
  const fromAlias = UW_ECONOMY_SLUG_ALIASES[upper];
  if (fromAlias) return fromAlias;

  const lower = trimmed.toLowerCase();
  if (UW_ECONOMY_VALID_SLUGS.has(lower)) return lower;

  // Unrecognized indicator — still splices into the /api/economy/${slug} path below, so it
  // must go through the same charset guard as every other raw path-segment interpolation.
  return safePathSegment(lower);
}

function resolveMacroLabel(indicator: string, slug: string): string {
  const id = indicator.toUpperCase().trim();
  return UW_MACRO_INDICATORS.find((m) => m.id === id)?.label ?? slug;
}

function parseEconomyIndicatorRows(
  indicator: string,
  label: string,
  rows: Record<string, unknown>[]
): UwMacroIndicatorSnapshot {
  const sorted = [...rows].sort((a, b) => {
    const ta = String(a.date ?? a.as_of ?? a.period ?? a.release_date ?? a.period_date ?? a.updated_at ?? "");
    const tb = String(b.date ?? b.as_of ?? b.period ?? b.release_date ?? b.period_date ?? b.updated_at ?? "");
    return tb.localeCompare(ta);
  });
  const latest = sorted[0];
  const prior = sorted[1];
  const latestVal = latest ? Number(
    latest.value ?? latest.actual ?? latest.reading ?? latest.release ??
    latest.release_value ?? latest.indicator_value ?? latest.period_value ??
    latest.consensus ?? latest.estimate ?? NaN
  ) : NaN;
  const priorVal = prior ? Number(
    prior.value ?? prior.actual ?? prior.reading ?? prior.release ??
    prior.release_value ?? prior.indicator_value ?? prior.period_value ??
    prior.consensus ?? prior.estimate ?? NaN
  ) : NaN;
  const latest_value = Number.isFinite(latestVal) ? latestVal : null;
  const prior_value = Number.isFinite(priorVal) ? priorVal : null;
  const change_pct =
    latest_value != null && prior_value != null && prior_value !== 0
      ? Number((((latest_value - prior_value) / Math.abs(prior_value)) * 100).toFixed(2))
      : null;
  return {
    indicator,
    label,
    latest_value,
    prior_value,
    change_pct,
    as_of: latest ? String(latest.date ?? latest.as_of ?? latest.period ?? latest.release_date ?? latest.period_date ?? latest.updated_at ?? "") || null : null,
    rows: sorted.slice(0, 12),
  };
}

export async function fetchUwEconomyIndicator(indicator: string): Promise<UwMacroIndicatorSnapshot> {
  const id = indicator.toUpperCase().trim();
  const slug = resolveUwEconomySlug(indicator);
  const label = resolveMacroLabel(indicator, slug);
  const data = await uwGetSafe<unknown>(`/api/economy/${slug}`, {});
  const rows = extractRows(data as Record<string, unknown>);
  return parseEconomyIndicatorRows(id, label, rows);
}

/**
 * BUG FIX (Ask Largo standing performance mandate, 2026-10-15, live repro: `[uw] queue wait
 * 13581ms (background sweep)` / `17303ms` on GDP + CPI inside ONE `fetchDeskEnrichmentFields`
 * pass, coincident minute-for-minute with that session's AWS/ApplicationELB `TargetResponseTime`
 * Max spiking to 40-43s): this used to fan `UW_MACRO_INDICATORS` out through `runUwSequential`
 * (`await task()` one at a time), so each indicator's own rate-limiter admission wait was paid
 * back-to-back rather than overlapped — with 3 indicators that can nearly TRIPLE the worst-case
 * wall time under real contention, exactly the shape measured live. This function is shared by a
 * latency-critical caller (`spx-desk.ts`'s `fetchDeskEnrichmentFields`, already documented
 * elsewhere in this codebase as needing the pooled primitive for exactly this reason) and a batch
 * one (nighthawk `market-wide.ts`, which can tolerate either shape) — it had defaulted to the
 * slower, serializing shape for BOTH. `runUwPool` lets the fixed, small list (today: GDP/CPI/
 * UNRATE) overlap their admission waits instead of stacking them, with no behavior change for
 * either caller (same results, same per-task `.catch(() => null)` resilience) — just less total
 * time spent competing for the shared UW rate limiter. Deliberately left at `runUwPool`'s own
 * default concurrency (shared `MAX_CONCURRENCY`, currently 3 — matching today's 3-indicator list
 * exactly) rather than passing `indicators.length` explicitly, so a future longer indicator list
 * still respects the shared concurrency ceiling instead of silently bypassing it. See the
 * regression test in unusual-whales.test.ts for a RED/GREEN reproduction of the stacking vs.
 * overlap difference.
 */
export async function fetchUwMacroIndicators(
  indicators: string[] = UW_MACRO_INDICATORS.map((m) => m.id)
): Promise<UwMacroIndicatorSnapshot[]> {
  const results = await runUwPool(
    indicators.map((id) => () => fetchUwEconomyIndicator(id).catch(() => null))
  );
  return results.filter((r): r is UwMacroIndicatorSnapshot => r != null);
}

export async function fetchUwGroupGreekFlow(group: string, expiry?: string, limit = 500) {
  const g = safePathSegment(group);
  const path = expiry
    ? `/api/group-flow/${g}/greek-flow/${safeDateSegment(expiry)}`
    : `/api/group-flow/${g}/greek-flow`;
  const data = await uwGetSafe<unknown>(path, { limit: Math.min(limit, 500) });
  return extractRows(data);
}

export async function fetchUwSpotExposuresExpiryStrike(
  ticker: string,
  expiry: string,
  limit = 500
) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/spot-exposures/expiry-strike`, {
    "expirations[]": expiry,
    limit: Math.min(limit, 500),
  });
  return extractRows(data);
}

export async function fetchUwSpotExposuresByExpiry(ticker: string, expiry: string, limit = 500) {
  const data = await uwGetSafe<unknown>(
    `/api/stock/${sym(ticker)}/spot-exposures/${safeDateSegment(expiry)}/strike`,
    { limit: Math.min(limit, 500) }
  );
  return extractRows(data);
}

export async function fetchUwGreekExposureExpiry(ticker: string, limit = 500) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/greek-exposure/expiry`, {
    limit: Math.min(limit, 500),
  });
  return extractRows(data);
}

export async function fetchUwStockState(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/stock-state`, {});
}

export async function fetchUwLitFlowRecent(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/lit-flow/recent", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwMarketTotalOptionsVolume() {
  return uwGetSafe<unknown>("/api/market/total-options-volume", {});
}

export async function fetchUwMarketCorrelations(limit = 30) {
  const data = await uwGetSafe<unknown>("/api/market/correlations", { limit: Math.min(limit, 100) });
  return extractRows(data);
}

export async function fetchUwMarketEconomicCalendar(limit = 20) {
  const data = await uwGetSafe<unknown>("/api/market/economic-calendar", { limit: Math.min(limit, 50) });
  return extractRows(data);
}

export async function fetchUwSpotExposures(ticker = "SPX") {
  return uwGetSafe<unknown>(`/api/stock/${safeTicker(ticker)}/spot-exposures`, {});
}

export async function fetchUwEarningsPremarket(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/earnings/premarket", { limit: Math.min(limit, 50) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwEarningsAfterhours(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/earnings/afterhours", { limit: Math.min(limit, 50) });
  return extractRows(data).slice(0, limit);
}

/**
 * Earnings feed read that keeps "UW answered: nobody reports" apart from "the read failed":
 * rows (possibly empty) when UW returned a payload, null when the request failed. The plain
 * fetchUwEarnings* helpers above collapse both into [], which made a quiet holiday-week calendar
 * look like a dead feed to the Night Hawk G-11 earnings gate.
 */
export async function fetchUwEarningsFeed(
  kind: "premarket" | "afterhours",
  limit = 20
): Promise<Record<string, unknown>[] | null> {
  const data = await uwGetSafe<unknown>(`/api/earnings/${kind}`, { limit: Math.min(limit, 50) });
  if (data == null) return null;
  return extractRows(data).slice(0, limit);
}

// Fetches historical earnings for a specific ticker
export async function fetchUwTickerEarningsHistory(ticker: string, limit = 8) {
  const data = await uwGetSafe<unknown>(`/api/earnings/${safeTicker(ticker)}`, { limit });
  return extractRows(data as Record<string, unknown>).slice(0, limit);
}

/**
 * PURE: pick the next not-yet-reported row out of the `/api/earnings/{ticker}` feed, which
 * carries BOTH future estimates and past prints in one array (see `fetchUwTickerEarningsHistory`'s
 * own comment). `d >= todayYmd` alone is not "upcoming" — a same-day row keeps its
 * `report_date`/`earnings_date` unchanged after it reports, so a BMO print that already posted
 * `actual_eps` THIS morning still has `date === todayYmd` and would otherwise sort to the front
 * and be returned as "next" for the rest of the day, until the following quarter's date gets
 * calendared. Same bug shape already fixed twice in the Meridian/Benzinga lane:
 * `meridian-ticker-lookup-core.ts`'s `pickUpcomingEarningsRow` (#7100) and
 * `meridian-benzinga-earnings-core.ts`'s `parseNextEarningsFromBenzinga` (#7101) — a date-only
 * "upcoming" filter needs a companion not-yet-reported check, not just a boundary on the date
 * itself. `actual_eps` is this row's own "has this printed" signal (verified live,
 * `uw-earnings-normalize.test.ts`'s WMT fixture: `actual_eps: null` pre-print) — `== null` so a
 * genuine EPS of 0 still counts as reported, not accidentally treated as "no actual yet".
 */
export function pickUwNextEarningsRow(
  rows: ReadonlyArray<Record<string, unknown>>,
  todayYmd: string
): Record<string, unknown> | null {
  return (
    rows.find((r) => {
      const d = String(r.earnings_date ?? r.date ?? r.report_date ?? "").slice(0, 10);
      return d >= todayYmd && r.actual_eps == null;
    }) ?? null
  );
}

/**
 * PURE: the calendar-date anchor `fetchUwTickerNextEarnings` filters "upcoming" rows against.
 *
 * BUG THIS FIXES: the call site used `new Date().toISOString().slice(0, 10)` — the UTC calendar
 * date, not ET's. UTC is 4-5 hours ahead of America/New_York, so from roughly 8pm ET (7pm during
 * EST) to midnight ET every single day, the UTC date has already rolled over to tomorrow while
 * it is still today in New York. A same-day earnings row (report_date === today's real ET date)
 * then compared as `d(ET-today) >= todayYmd(UTC-tomorrow)` → false, so `pickUwNextEarningsRow`
 * wrongly treated TODAY's own report as already in the past and skipped straight to the next
 * scheduled print — reporting the wrong `earnings_date`/`days_until` for the rest of the evening,
 * every evening. Every other `today`/`now` anchor in this same file already uses `todayEt()`
 * (see e.g. lines 624/1200/1267/1363) — this one call site was the outlier, not a deliberate
 * choice.
 */
export function uwEarningsAnchorYmd(now: Date = new Date()): string {
  return todayEt(now);
}

// Next expected earnings date.
// NOTE: the old path `/api/stock/{ticker}/earnings-dates` is not a real UW route — it 404s
// ("Route not found") for every ticker, so this silently returned null everywhere. UW exposes
// per-ticker earnings (including the upcoming estimated `report_date`) under `/api/earnings/{ticker}`
// — the same endpoint fetchUwTickerEarningsHistory already uses. Verified live: 200 with a future
// report_date row.
export async function fetchUwTickerNextEarnings(ticker: string) {
  const data = await uwGetSafe<unknown>(`/api/earnings/${safeTicker(ticker)}`, {});
  const rows = extractRows(data as Record<string, unknown>);
  const today = uwEarningsAnchorYmd();
  return pickUwNextEarningsRow(rows, today);
}

export async function fetchUwOptionChains(ticker: string, limit = 500) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/option-chains`, { limit: Math.min(limit, 500) });
  return extractRows(data);
}

export async function fetchUwOwnership(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/ownership`, {});
}

/** @deprecated Use fetchAggBars from polygon-largo.ts as primary (Polygon OHLCV aggregates — no rate limit). UW OHLC is fallback only when Polygon returns empty results. */
export async function fetchUwOhlc(ticker: string, candleSize = "1d", limit = 60) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/ohlc/${safePathSegment(candleSize)}`, {
    limit: Math.min(limit, 500),
  });
  return extractRows(data);
}

export async function fetchUwOptionContractIntraday(contractId: string, limit = 30) {
  const data = await uwGetSafe<unknown>(`/api/option-contract/${safeTicker(contractId)}/intraday`, {
    limit: Math.min(limit, 100),
  });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwOptionContractVolumeProfile(contractId: string) {
  return uwGetSafe<unknown>(`/api/option-contract/${safeTicker(contractId)}/volume-profile`, {});
}

export async function fetchUwInsiderTicker(ticker: string, limit = 25) {
  const data = await uwGetSafe<unknown>(`/api/insider/${sym(ticker)}`, { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwCongressUnusualTrades(ticker?: string, limit = 25, signal?: AbortSignal) {
  const params: Record<string, string | number> = { limit: Math.min(limit, 100) };
  if (ticker) params.ticker = sym(ticker);
  // /api/congress/unusual-trades is premium-gated on our UW plan — it 422s
  // ("Missing access") on EVERY call (100% failure, ~250 wasted calls/day,
  // caught by the BIE discovery report 2026-07-03). recent-trades is the
  // plan-included feed with the same row shape (name/ticker/txn_type/amounts/
  // transaction_date); our scorers do their own significance weighting anyway.
  const data = await uwGetSafe<unknown>("/api/congress/recent-trades", params, 2, signal);
  return extractRows(data).slice(0, limit);
}

export async function fetchUwCongressPoliticians(limit = 30) {
  const data = await uwGetSafe<unknown>("/api/congress/politicians", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwEtfHoldings(etf: string, limit = 50) {
  const data = await uwGetSafe<unknown>(`/api/etfs/${safeTicker(etf)}/holdings`, { limit: Math.min(limit, 200) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwEtfExposure(etf: string) {
  return uwGetSafe<unknown>(`/api/etfs/${safeTicker(etf)}/exposure`, {});
}

export async function fetchUwEtfInfo(etf: string) {
  return uwGetSafe<unknown>(`/api/etfs/${safeTicker(etf)}/info`, {});
}

export async function fetchUwEtfWeights(etf: string, limit = 50) {
  const data = await uwGetSafe<unknown>(`/api/etfs/${safeTicker(etf)}/weights`, { limit: Math.min(limit, 200) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwInstitutionActivity(name: string, limit = 30) {
  const data = await uwGetSafe<unknown>(`/api/institution/${encodeURIComponent(name)}/activity`, {
    limit: Math.min(limit, 100),
  });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwInstitutionHoldings(name: string, limit = 30) {
  const data = await uwGetSafe<unknown>(`/api/institution/${encodeURIComponent(name)}/holdings`, {
    limit: Math.min(limit, 100),
  });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwInstitutionsLatestFilings(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/institutions/latest_filings", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwInstitutionOwnership(ticker: string, limit = 30, signal?: AbortSignal) {
  const data = await uwGetSafe<unknown>(`/api/institution/${sym(ticker)}/ownership`, { limit: Math.min(limit, 100) }, 2, signal);
  return extractRows(data).slice(0, limit);
}

export async function fetchUwNetFlowExpiry(limit = 30) {
  const data = await uwGetSafe<unknown>("/api/net-flow/expiry", { limit: Math.min(limit, 100) });
  return extractRows(data).slice(0, limit);
}

/** @deprecated Use fetchPolygonDividends from polygon-largo.ts as primary. UW dividends is fallback only when Polygon returns empty results. */
export async function fetchUwCompaniesDividends(ticker: string, limit = 20) {
  const data = await uwGetSafe<unknown>(`/api/companies/${sym(ticker)}/dividends`, { limit: Math.min(limit, 50) });
  return extractRows(data).slice(0, limit);
}

/** @deprecated Use fetchPolygonSplits from polygon-largo.ts as primary. UW splits is fallback only when Polygon returns empty results. */
export async function fetchUwCompaniesSplits(ticker: string, limit = 20) {
  const data = await uwGetSafe<unknown>(`/api/companies/${sym(ticker)}/splits`, { limit: Math.min(limit, 50) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwCompaniesProfile(ticker: string) {
  return uwGetSafe<unknown>(`/api/companies/${sym(ticker)}/profile`, {});
}

export async function fetchUwSeasonalityMarket() {
  return uwGetSafe<unknown>("/api/seasonality/market", {});
}

export async function fetchUwMarketSectorEtfs() {
  return uwGetSafe<unknown>("/api/market/sector-etfs", {});
}

/** @deprecated Use fetchBenzingaAnalystRatings from polygon.ts as primary. UW screener/analysts is fallback only when Benzinga returns no results for the ticker. */
export async function fetchUwScreenerAnalysts(limit = 25) {
  const data = await uwGetSafe<unknown>("/api/screener/analysts", { limit: Math.min(limit, 50) });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwShortsData(ticker: string) {
  return uwGetSafe<unknown>(`/api/shorts/${sym(ticker)}/data`, {});
}

export async function fetchUwShortVolumesByExchange(ticker: string, limit = 15) {
  const data = await uwGetSafe<unknown>(`/api/shorts/${sym(ticker)}/volumes-by-exchange`, {});
  return extractRows(data).slice(0, limit);
}

export async function fetchUwFundamentalBreakdown(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/fundamental-breakdown`, {});
}

export async function fetchUwExpiryBreakdown(ticker: string) {
  return uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/expiry-breakdown`, {});
}

export async function fetchUwOptionVolumeOiExpiry(ticker: string, limit = 30) {
  const data = await uwGetSafe<unknown>(`/api/stock/${sym(ticker)}/option/volume-oi-expiry`, {
    limit: Math.min(limit, 100),
  });
  return extractRows(data).slice(0, limit);
}

export async function fetchUwGlobalFlowAlerts(
  limit = 30,
  params?: Record<string, string | number>
): Promise<MarketFlowAlert[]> {
  const data = await uwGetSafe<unknown>("/api/option-trades/flow-alerts", {
    limit: Math.min(limit, 200),
    ...params,
  });
  return extractRows(data)
    .map((raw) => parseUwFlowAlert(raw))
    .slice(0, limit);
}

/**
 * The universe of tickers with LISTED OPTIONS (~6.3k names, probed live 2026-08-18).
 *
 * Cached for 12h because the listed-options universe changes at most daily, and because the
 * consumer (Meridian's earnings lane) would otherwise pull it on every timeline build.
 *
 * Returns `null` — never `[]` — when the list cannot be fetched, so callers can distinguish
 * "no options universe available" from "the universe is empty". Consumers of this list FAIL
 * OPEN: filtering a lane against an empty set would blank it, which reads to a member as
 * "there are no earnings", a lie an infrastructure error should never be allowed to tell.
 */
export async function fetchUwOptionableTickers(): Promise<string[] | null> {
  if (!uwConfigured()) return null;
  try {
    const redis = await getUwCacheRedis();
    const rows = await uwCacheGet(redis, UW_KEYS.optionableTickers(), UW_CACHE_TTL.optionableTickers, async () => {
      const data = await uwGetSafe<unknown>("/api/option-trades/optionable-tickers", {});
      // The live shape is a bare array of strings under `data`; tolerate object rows in case
      // the provider enriches it, rather than silently returning nothing if it ever does.
      const list = Array.isArray(data)
        ? data
        : Array.isArray((data as { data?: unknown })?.data)
          ? ((data as { data: unknown[] }).data)
          : [];
      return list
        .map((x) => (typeof x === "string" ? x : ((x as { ticker?: string; symbol?: string })?.ticker ?? (x as { symbol?: string })?.symbol)))
        .filter((x): x is string => typeof x === "string" && x.length > 0);
    });
    return Array.isArray(rows) && rows.length > 0 ? (rows as string[]) : null;
  } catch {
    return null;
  }
}
