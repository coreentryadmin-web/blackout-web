// REST halt feed — Nasdaq Trader's public trading-halt RSS (all US listings, incl. LULD pauses).
//
// WHY: the UW `trading_halts` WebSocket needs UW API Advanced; on API Basic the handshake is
// rejected (HTTP 401 "WebSocket streaming is not included in your current plan"), so the UW halt
// source is permanently cold and G-11 fails EVERY 0DTE commit closed. The Polygon/Massive LULD
// socket is the second source but also needs a plan that includes stocks streaming. This third,
// keyless source restores an honest halt read: the ingest worker polls the RSS every 30s, keeps
// the active-halt set in memory, and mirrors it to Redis so web replicas read the same state.
//
// Freshness is "the last poll that returned a parseable feed", not "the last halt we saw" —
// a quiet session with zero halts is still a FRESH read, exactly like the UW socket semantics.
import type { TradingHaltEvent } from "@/lib/providers/unusual-whales";
import { getUwCacheRedis } from "@/lib/providers/uw-shared-cache";

export const NASDAQ_HALTS_URL = "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts";
const POLL_MS = 30_000;
const REDIS_KEY = "halts:rest:nasdaq:v1";
const REDIS_TTL_SEC = 600;

export type RestHaltRow = {
  symbol: string;
  reasonCode: string;
  haltedAtEt: string; // "MM/DD/YYYY HH:MM:SS"
  resumeTradeAtEt: string | null;
};

const state: { halts: Map<string, TradingHaltEvent>; lastOkAt: number } = { halts: new Map(), lastOkAt: 0 };

export function restHaltFeedEnabled(): boolean {
  const v = (process.env.REST_HALT_FEED_ENABLED ?? "1").trim().toLowerCase();
  return !(v === "0" || v === "false" || v === "off" || v === "no");
}

const tag = (block: string, name: string): string => {
  const m = block.match(new RegExp(`<ndaq:${name}>([^<]*)</ndaq:${name}>`));
  return (m?.[1] ?? "").trim();
};

/** Parse the Nasdaq trade-halt RSS. Returns null when the body isn't the expected feed. */
export function parseNasdaqHaltsRss(xml: string): RestHaltRow[] | null {
  if (!xml.includes("<rss") && !xml.includes("<channel")) return null;
  const out: RestHaltRow[] = [];
  for (const block of xml.split("<item>").slice(1)) {
    const symbol = tag(block, "IssueSymbol").toUpperCase();
    const haltDate = tag(block, "HaltDate");
    const haltTime = tag(block, "HaltTime").split(".")[0];
    if (!symbol || !haltDate || !haltTime) continue;
    const resumeDate = tag(block, "ResumptionDate");
    const resumeTime = tag(block, "ResumptionTradeTime").split(".")[0];
    out.push({
      symbol,
      reasonCode: tag(block, "ReasonCode"),
      haltedAtEt: `${haltDate} ${haltTime}`,
      resumeTradeAtEt: resumeDate && resumeTime ? `${resumeDate} ${resumeTime}` : null,
    });
  }
  return out;
}

/** "MM/DD/YYYY HH:MM:SS" (ET wall clock) → sortable "YYYY-MM-DD HH:MM:SS". */
function etKey(s: string): string {
  const [d, t] = s.split(" ");
  const [m, day, y] = d.split("/");
  return `${y}-${m.padStart(2, "0")}-${day.padStart(2, "0")} ${(t ?? "00:00:00").padStart(8, "0")}`;
}

export function nowEtKey(nowMs: number): string {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(nowMs));
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")} ${g("hour") === "24" ? "00" : g("hour")}:${g("minute")}:${g("second")}`;
}

/** A halt is active from its halt time until its resumption trade time (or indefinitely if none is posted). */
export function activeRestHalts(rows: RestHaltRow[], nowMs: number): TradingHaltEvent[] {
  const now = nowEtKey(nowMs);
  const today = now.slice(0, 10);
  const latest = new Map<string, RestHaltRow>();
  for (const r of rows) {
    const prev = latest.get(r.symbol);
    if (!prev || etKey(r.haltedAtEt) > etKey(prev.haltedAtEt)) latest.set(r.symbol, r);
  }
  const out: TradingHaltEvent[] = [];
  for (const r of latest.values()) {
    const haltKey = etKey(r.haltedAtEt);
    if (haltKey > now) continue;
    const resumeKey = r.resumeTradeAtEt ? etKey(r.resumeTradeAtEt) : null;
    // Resumed already → inactive. No resumption posted → active only if halted today
    // (a stale multi-day regulatory halt stays listed, and it IS still halted, so keep those too).
    if (resumeKey && resumeKey <= now) continue;
    if (!resumeKey && haltKey.slice(0, 10) !== today && r.reasonCode.startsWith("LUD")) continue;
    out.push({ symbol: r.symbol, halt_type: "halt", reason: r.reasonCode || null, halted_at: haltKey, active: true });
  }
  return out;
}

export async function pollRestHaltsOnce(nowMs = Date.now()): Promise<boolean> {
  try {
    const res = await fetch(NASDAQ_HALTS_URL, {
      headers: { "User-Agent": "Mozilla/5.0 BlackOut halt monitor", Accept: "application/rss+xml,text/xml" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    });
    if (!res.ok) return false;
    const rows = parseNasdaqHaltsRss(await res.text());
    if (!rows) return false;
    const active = activeRestHalts(rows, nowMs);
    state.halts = new Map(active.map((h) => [h.symbol, h]));
    state.lastOkAt = Date.now();
    void getUwCacheRedis()
      .then((r) => r?.setex(REDIS_KEY, REDIS_TTL_SEC, JSON.stringify({ at: state.lastOkAt, halts: active })))
      .catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Ingest worker: start polling (idempotent). */
export function startRestHaltPoller(): void {
  if (timer || !restHaltFeedEnabled()) return;
  void pollRestHaltsOnce();
  timer = setInterval(() => void pollRestHaltsOnce(), POLL_MS);
  timer.unref?.();
  console.log("[rest-halt-feed] Nasdaq trade-halt poller started (30s)");
}

/** Web replicas: pull the worker's mirrored state from Redis. */
export async function warmRestHaltsFromRedis(): Promise<void> {
  try {
    const redis = await getUwCacheRedis();
    const raw = redis ? await redis.get(REDIS_KEY) : null;
    if (!raw) return;
    const parsed = JSON.parse(raw) as { at?: number; halts?: TradingHaltEvent[] };
    if (!parsed.at || parsed.at <= state.lastOkAt) return;
    state.lastOkAt = parsed.at;
    state.halts = new Map((parsed.halts ?? []).map((h) => [h.symbol, h]));
  } catch {
    /* keep local state */
  }
}

export function isRestHaltSourceStale(maxAgeMs: number): boolean {
  if (!restHaltFeedEnabled()) return true;
  return !state.lastOkAt || Date.now() - state.lastOkAt > maxAgeMs;
}

export function getActiveRestHalts(symbols: readonly string[]): TradingHaltEvent[] {
  const watch = new Set(symbols.map((s) => s.toUpperCase()));
  return Array.from(state.halts.values()).filter((h) => watch.has(h.symbol));
}

export function restHaltFeedHealth() {
  return { enabled: restHaltFeedEnabled(), last_ok_at: state.lastOkAt || null, active: state.halts.size };
}

/** Test seam. */
export function __setRestHaltStateForTest(halts: TradingHaltEvent[], lastOkAt: number): void {
  state.halts = new Map(halts.map((h) => [h.symbol, h]));
  state.lastOkAt = lastOkAt;
}
