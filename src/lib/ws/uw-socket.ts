/**
 * Singleton UW WebSocket manager — multiplex socket per official UW examples.
 * @see https://github.com/unusual-whales/api-examples
 */
import {
  persistAndPublishFlowAlert,
  alertId as computeFlowAlertId,
  MIN_PREMIUM_FETCH_FLOOR as FLOW_MIN_PREMIUM_FETCH_FLOOR,
  requiredMinPremium,
  dteFromExpiry,
} from "@/lib/flow-persist";
import { makeFlowDedup } from "@/lib/flow-dedup";
import { shouldResetBackoffOnOpen } from "./ws-connection-cap";
import { makeSourceHealth, requireHealthySourceEnabled } from "@/lib/ws/source-health";
import { computeBackfillWindowStartMs, reconcileGap } from "@/lib/ws/flow-reconciliation";
import { deadLetter, deadLetterStats } from "@/lib/flow-dlq";
import { isMaterialFlowAlert, createScanDebouncer } from "@/lib/zerodte/scan-trigger";
import {
  isMaterialSwingFlow,
  swingDirectionOf,
  createSwingFlowDebouncer,
} from "@/lib/swing/event-trigger";
import {
  UW_WS_CHANNELS,
  type UwWsChannel,
  PLAY_HALT_WATCH_SYMBOLS,
} from "@/lib/live-api-integrations";
import {
  UW_SOCKET_STALL_MS,
  UW_SOCKET_STALL_OFFHOURS_MS,
  UW_SOCKET_FIRST_MSG_GRACE_MS,
  UW_SOCKET_FIRST_MSG_GRACE_OFFHOURS_MS,
  freshestMessageAt as freshestFromMap,
  isUwSocketStalled,
  mergeFreshestTimestamps,
} from "./uw-socket-stall";
import { isUwErrorFrame } from "@/lib/ws/uw-frame";
import { ladderFromGexStrikeExpiryCells } from "@/lib/providers/gex-strike-expiry-ladder";
import {
  normalizeDarkPoolWsPayload,
  extractDarkPoolRawRows,
  normalizeGexStrikeExpiryWsPayload,
  normalizeIntervalFlowWsPayload,
  normalizeLitTradesWsPayload,
  normalizeOptionTradesWsPayload,
  normalizePriceWsPayload,
  normalizeTradingHaltsWsPayload,
  optionTradePrintToFlowRaw,
  parseUwFlowAlert,
  type DarkPoolSnapshot,
  type NetPremTick,
  type TradingHaltEvent,
  type UwGexStrikeExpiryRow,
  type UwLitTradePrint,
  type UwOptionTradePrint,
  type UwPriceTick,
} from "@/lib/providers/unusual-whales";
import {
  type StoredTradingHalt,
  pruneExpiredHalts,
} from "./trading-halts-expiry";
import {
  getActiveLuldHalts,
  hasActiveLuldHalt,
  isLuldHaltSourceStale,
  luldWsEnabled,
} from "@/lib/ws/stocks-socket";
import {
  mergeClusterHalts,
  persistClusterUwHalts,
  warmClusterHaltsFromRedis,
} from "@/lib/ws/halt-cluster-store";
import { getUwCacheRedis } from "@/lib/providers/uw-shared-cache";
import { getActiveRestHalts, isRestHaltSourceStale, warmRestHaltsFromRedis } from "./rest-halt-feed";
import { probeUwWsEntitlement } from "./uw-ws-entitlement";
import { isWsUpdatedAtFresh, wsUpdatedAtAgeMs } from "@/lib/ws/timestamp-freshness";
import { inOptionsMarketHours } from "./options-socket";
import {
  alertWsLeaderFailClosedOnce,
  clearWsLeaderFailClosedAlert,
  wsLeaderShouldFailOpenWithoutRedis,
} from "./leader-lock-shared";
import { newLockToken, releaseFencedLock, renewFencedLock, type FencedRedis } from "./leader-lock-fencing";

type Handler = (data: unknown) => void;

type ChannelState = "idle" | "connecting" | "open" | "degraded" | "auth_failed";

const ALL_CHANNELS: UwWsChannel[] = [...UW_WS_CHANNELS];

const CHANNEL_JOIN_NAME: Record<UwWsChannel, string> = Object.fromEntries(
  ALL_CHANNELS.map((ch) => [ch, ch])
) as Record<UwWsChannel, string>;

const AUTH_FAILED_BACKOFF_MS = 5 * 60_000;
/** A plan that does not include WebSockets won't change mid-session — re-check every 6h, not every 5 min. */
const PLAN_REJECTED_BACKOFF_MS = 6 * 60 * 60_000;
/** Consecutive closes that never reached onopen before we probe the handshake for the real status. */
const NEVER_OPENED_PROBE_AFTER = 3;

/**
 * May the cluster leader hold / (re)open the UW multiplex socket right now?
 * Always true for the leader — the `price` channel delivers spot prices for
 * SPY/equities after-hours and futures-correlated indices 24/7. Options-only
 * channels (GEX, flow) go quiet off-hours but that's expected silence, not a
 * reason to tear down the entire socket.
 */
export function uwSocketGateOpen(isLeader: boolean): boolean {
  return isLeader;
}

const UW_API_KEY = (process.env.UW_API_KEY ?? "").trim();
const UW_CLIENT_ID = process.env.UW_CLIENT_API_ID ?? "100001";

function normalizeSocketRoot(raw: string): string {
  const trimmed = raw.replace(/\/$/, "");
  if (trimmed.endsWith("/api/socket")) {
    return "wss://api.unusualwhales.com/socket";
  }
  return trimmed;
}

function buildSocketUrl(): string {
  const root = normalizeSocketRoot(
    process.env.UW_WS_BASE ?? "wss://api.unusualwhales.com/socket"
  );
  return `${root}?token=${encodeURIComponent(UW_API_KEY)}`;
}

function channelFromWireName(name: string): UwWsChannel | null {
  const base = name.split(":")[0].replace(/-/g, "_");
  return ALL_CHANNELS.includes(base as UwWsChannel) ? (base as UwWsChannel) : null;
}

function parseWsTickerCsv(raw: string | undefined, fallback: string): string[] {
  const src = (raw ?? fallback)
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return [...new Set(src)];
}

/** Wire channel names sent on join — ticker-scoped channels use `name:TICKER`. */
function joinWiresForChannel(channel: UwWsChannel): string[] {
  if (channel === "net_flow") {
    return parseWsTickerCsv(process.env.UW_WS_NET_FLOW_TICKERS, "SPX,SPY,QQQ,IWM").map(
      (t) => `net_flow:${t}`
    );
  }
  if (channel === "option_trades") {
    return parseWsTickerCsv(process.env.UW_WS_OPTION_TRADES_TICKERS, "SPX,SPY").map(
      (t) => `option_trades:${t}`
    );
  }
  if (channel === "lit_trades") {
    return parseWsTickerCsv(process.env.UW_WS_LIT_TRADES_TICKERS, "SPY").map((t) => `lit_trades:${t}`);
  }
  if (channel === "gex_strike_expiry") {
    return parseWsTickerCsv(process.env.UW_WS_GEX_STRIKE_EXPIRY_TICKERS, "SPX").map(
      (t) => `gex_strike_expiry:${t}`
    );
  }
  if (channel === "price") {
    return parseWsTickerCsv(process.env.UW_WS_PRICE_TICKERS, "SPX,SPY").map((t) => `price:${t}`);
  }
  if (channel === "flow_alerts") {
    // UW docs use `flow-alerts`; internal id is `flow_alerts`. Join both aliases for compat.
    return ["flow-alerts", "flow_alerts"];
  }
  return [CHANNEL_JOIN_NAME[channel]];
}

// ── Cross-replica leader election ────────────────────────────────────────────────────────────────
// UW streams to only ONE WebSocket per API key: with N web replicas each opening their own multiplex
// socket, UW silently delivers data to none of the contenders (no boot/close frame — just silence),
// so every replica's stall watchdog tears down and reconnects forever and the whole cluster goes
// dark during RTH (verified live: a single direct connection with the same key streams full data
// instantly). Mirror the proven options-socket pattern: a Redis SETNX lock so only ONE replica holds
// the UW socket. Non-leaders open NOTHING — flow_alerts are read cross-replica from Postgres (the
// leader persists them) and tide/dark-pool/interval-flow fall back to the REST path in spx-desk, so
// no replica serves empty live data. If the leader dies (SIGTERM drops the lock, or the 25s TTL
// lapses), the next reconcile tick on a standby wins the lock and takes over.
const UW_LEADER_KEY = "uw:ws:leader";
const UW_LEADER_TTL_SEC = 25;
/** Cross-replica UW delivery heartbeat — written by the cluster leader, read by standbys. */
const UW_CLUSTER_LAST_MSG_KEY = "uw:ws:last_msg_at";
const UW_CLUSTER_LAST_MSG_TTL_SEC = 180;
let uwIsLeader = false;
let uwLeaderRefreshTimer: ReturnType<typeof setInterval> | null = null;
/** Last UW delivery timestamp observed cluster-wide (local or Redis). */
let clusterFreshestAt: number | null = null;
let clusterFreshnessPollerStarted = false;

type IoredisLockExtra = FencedRedis & {
  set(k: string, v: string, ex: string, ttl: number, nx: string): Promise<string | null>;
};

// Random per-process identity for this lock. Written instead of a constant "1" so renew/release
// can atomically verify THIS replica still owns the lock before touching it — see
// leader-lock-fencing.ts for why a plain SETNX + unconditional EXPIRE/DEL split-brains.
const UW_LOCK_TOKEN = newLockToken();

async function tryAcquireUwLead(): Promise<boolean> {
  try {
    const redis = await getUwCacheRedis();
    if (!redis) {
      if (!wsLeaderShouldFailOpenWithoutRedis()) {
        alertWsLeaderFailClosedOnce("uw-socket");
        return false; // multi-replica, Redis down — fail closed to avoid N-way WS contention
      }
      return true; // single replica — safe to fail open, no contention possible
    }
    clearWsLeaderFailClosedAlert("uw-socket");
    const r = redis as unknown as IoredisLockExtra;
    const result = await r.set(UW_LEADER_KEY, UW_LOCK_TOKEN, "EX", UW_LEADER_TTL_SEC, "NX");
    return result === "OK";
  } catch {
    if (!wsLeaderShouldFailOpenWithoutRedis()) {
      alertWsLeaderFailClosedOnce("uw-socket");
      return false;
    }
    return true; // single replica — safe to fail open even on a Redis error
  }
}

/** Acquire leadership if we don't already hold it. The refresh timer keeps the lease alive. */
async function ensureUwLeadership(): Promise<boolean> {
  if (uwIsLeader) return true;
  uwIsLeader = await tryAcquireUwLead();
  if (uwIsLeader) {
    console.log("[uw-socket] acquired cluster lead — this replica holds the UW multiplex socket");
  }
  return uwIsLeader;
}

function startUwLeaderRefresh(): void {
  if (uwLeaderRefreshTimer) return;
  // Renew every 10s, well within the 25s TTL, so leadership persists while this replica lives.
  uwLeaderRefreshTimer = setInterval(() => {
    if (!uwIsLeader) return;
    getUwCacheRedis()
      .then(async (redis) => {
        if (!redis) return;
        const stillMine = await renewFencedLock(redis as unknown as IoredisLockExtra, UW_LEADER_KEY, UW_LOCK_TOKEN, UW_LEADER_TTL_SEC);
        if (!stillMine) {
          // Another replica already won this lock (we stalled past the TTL) — stand down instead
          // of re-arming a lease we no longer hold, which is exactly the split-brain this fencing
          // check exists to prevent.
          console.warn("[uw-socket] lost cluster lead to another replica (stalled past TTL) — standing down");
          uwIsLeader = false;
        }
      })
      .catch(() => undefined);
  }, 10_000);
  (uwLeaderRefreshTimer as unknown as { unref?: () => void }).unref?.();
}

function releaseUwLead(): void {
  uwIsLeader = false;
  if (uwLeaderRefreshTimer) {
    clearInterval(uwLeaderRefreshTimer);
    uwLeaderRefreshTimer = null;
  }
  // Best-effort: drop the lock (only if still ours) so a newly-booting replica can take over
  // immediately on SIGTERM, without ever deleting a lock another replica has since acquired.
  getUwCacheRedis()
    .then((redis) => redis && releaseFencedLock(redis as unknown as IoredisLockExtra, UW_LEADER_KEY, UW_LOCK_TOKEN))
    .catch(() => undefined);
}

class UwSocketManager {
  private ws: WebSocket | null = null;
  private handlers = new Map<UwWsChannel, Set<Handler>>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  /** How long the PREVIOUS socket stayed open. Gates the backoff reset — see
   *  shouldResetBackoffOnOpen for why opening is not evidence a connection is useful. */
  private lastConnectionMs: number | null = null;
  private joined = new Set<UwWsChannel>();
  private authenticated = new Map<UwWsChannel, boolean>();
  private channelState = new Map<UwWsChannel, ChannelState>();
  private authFailedUntil = 0;
  private neverOpenedCloses = 0;
  private entitlementProbeInFlight = false;
  private lastCloseReason: string | null = null;
  private authFailedLogged = false;
  private connectStarted = false;
  private shuttingDown = false;
  /** Timestamp when the current socket's `onopen` fired — used for first-message grace timeout. */
  private openedAt: number | null = null;

  private channelsWithHandlers(): UwWsChannel[] {
    return ALL_CHANNELS.filter((ch) => (this.handlers.get(ch)?.size ?? 0) > 0);
  }

  private markAuthFailed(reason: string) {
    this.authFailedUntil = Date.now() + AUTH_FAILED_BACKOFF_MS;
    this.lastCloseReason = reason;
    for (const ch of ALL_CHANNELS) {
      this.authenticated.set(ch, false);
      this.channelState.set(ch, "auth_failed");
    }
    this.joined.clear();
    this.teardownSocket();
    if (!this.authFailedLogged) {
      this.authFailedLogged = true;
      console.error(`[uw-socket] auth failed (${reason}) — check UW_API_KEY`);
    }
    this.scheduleReconnect();
  }

  /** The UW key's plan does not include WebSockets (API Basic). Stop the reconnect storm for 6h;
   *  REST flow ingest and the keyless halt feed (rest-halt-feed.ts) cover what the socket would. */
  private markPlanRejected(status: number, reason: string) {
    this.authFailedUntil = Date.now() + PLAN_REJECTED_BACKOFF_MS;
    this.lastCloseReason = `HTTP ${status}: ${reason}`;
    for (const ch of ALL_CHANNELS) {
      this.authenticated.set(ch, false);
      this.channelState.set(ch, "auth_failed");
    }
    this.joined.clear();
    this.teardownSocket();
    console.error(
      `[uw-socket] WebSocket not available on this UW plan (HTTP ${status}) — pausing reconnects for 6h; REST ingest covers flow. ${reason.slice(0, 160)}`
    );
    this.scheduleReconnect();
  }

  private clearReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private teardownSocket() {
    const ws = this.ws;
    this.ws = null;
    this.connectStarted = false;
    // Capture how long this socket lived BEFORE clearing the marker — the next open() reads it to
    // decide whether the connection was stable enough to justify resetting the backoff.
    this.lastConnectionMs = this.openedAt != null ? Date.now() - this.openedAt : null;
    this.openedAt = null;
    // WS-21: teardown paths (stall watchdog, markAuthFailed) detach onclose, so mark the flow
    // source OFFLINE here too — otherwise a silent-stall reconnect would never reset the state
    // machine. Idempotent with the onclose path (peer-initiated close), which teardown bypasses.
    flowSourceHealth.onDisconnect();
    if (ws) {
      // Detach handlers BEFORE closing: the ws close handshake can DEFER the 'close' event up to ~30s
      // on a half-open peer (exactly when reconnectIfStalled tears down), so a still-attached onclose
      // could fire AFTER a new socket is live and null/clobber it + double-schedule a reconnect. The
      // onclose identity guard below is the second line of defence. (Mirrors shutdown().)
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
      } catch {
        /* ignore */
      }
      if (ws.readyState <= 1) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
    }
  }

  private scheduleReconnect() {
    if (this.shuttingDown) return; // shutting down — do not resurrect the socket
    if (!uwIsLeader) return; // only the cluster leader holds the UW socket; standbys stay closed
    if (this.channelsWithHandlers().length === 0) return;
    // WS-21: a reconnect is now scheduled — advance OFFLINE → RECOVERING (no-op if already past it).
    flowSourceHealth.onReconnecting();
    this.clearReconnect();
    // Jitter (matches polygon-socket.ts/options-socket.ts) so a shared upstream blip that drops
    // every replica's socket at once doesn't have them all retry in lockstep.
    const jitter = Math.floor(Math.random() * 400);
    const delay =
      Date.now() < this.authFailedUntil
        ? Math.max(0, this.authFailedUntil - Date.now())
        : Math.min(this.reconnectDelay, 30_000) + jitter;
    this.reconnectTimer = setTimeout(() => {
      this.authFailedLogged = false;
      this.connect();
    }, delay || 1000);
  }

  private sendJoin(channel: UwWsChannel) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    for (const wire of joinWiresForChannel(channel)) {
      ws.send(
        JSON.stringify({
          channel: wire,
          msg_type: "join",
        })
      );
    }
  }

  private joinActiveChannels() {
    for (const channel of this.channelsWithHandlers()) {
      if (!this.joined.has(channel)) {
        this.sendJoin(channel);
      }
    }
    this.rejoinDynamicGexTickers();
  }

  /** Re-join dynamically subscribed gex_strike_expiry tickers after a reconnect. */
  private rejoinDynamicGexTickers() {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    for (const sym of dynamicGexTickers) {
      const wire = `gex_strike_expiry:${sym}`;
      ws.send(JSON.stringify({ channel: wire, msg_type: "join" }));
    }
    if (dynamicGexTickers.size > 0) {
      console.log(`[uw-socket] re-joined ${dynamicGexTickers.size} dynamic gex_strike_expiry tickers`);
    }
  }

  private dispatch(channel: UwWsChannel, payload: unknown) {
    if (
      payload &&
      typeof payload === "object" &&
      "status" in (payload as Record<string, unknown>)
    ) {
      const status = String((payload as Record<string, unknown>).status ?? "");
      if (status === "ok") {
        this.joined.add(channel);
        this.authenticated.set(channel, true);
        this.channelState.set(channel, "open");
        this.lastCloseReason = null;
      } else {
        // A status frame that is not an ok-ack (e.g. status:error) is a
        // server-side problem, not proof of a healthy authenticated channel.
        // Do NOT flip authenticated and do NOT forward to data handlers.
        this.channelState.set(channel, "degraded");
      }
      return;
    }

    // An error frame (e.g. ["gex", { error: "..." }]) must never be treated as
    // an authenticated data row. Mark the channel degraded and drop it — auth
    // failures are detected separately from the top-level error frame path.
    if (isUwErrorFrame(payload)) {
      this.channelState.set(channel, "degraded");
      return;
    }

    // Only a genuine data row proves the channel is open + authenticated.
    this.authenticated.set(channel, true);
    this.channelState.set(channel, "open");
    this.lastCloseReason = null;

    this.handlers.get(channel)?.forEach((h) => {
      try {
        h(payload);
      } catch {
        /* ignore handler errors */
      }
    });
  }

  private handleMessage(raw: string) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      // WS-21 dead-letter: a malformed frame is captured (best-effort) rather than silently
      // dropped, so operators can see corrupt-frame rates without it ever breaking ingest.
      deadLetter("uw_frame", raw, err instanceof Error ? err.message : "JSON parse failed");
      return;
    }

    if (Array.isArray(parsed) && parsed.length >= 2) {
      const wireChannel = String(parsed[0] ?? "");
      const channel = channelFromWireName(wireChannel);
      if (channel) {
        this.dispatch(channel, parsed[1]);
      }
      return;
    }

    if (parsed && typeof parsed === "object") {
      const row = parsed as Record<string, unknown>;
      if (row.error) {
        const err = String(row.error).toLowerCase();
        if (err.includes("unauthorized") || err.includes("forbidden") || err.includes("invalid token")) {
          this.markAuthFailed(String(row.error));
        }
      }
    }
  }

  subscribe(channel: UwWsChannel, handler: Handler): () => void {
    if (!this.handlers.has(channel)) this.handlers.set(channel, new Set());
    this.handlers.get(channel)!.add(handler);
    this.connect();
    if (this.ws?.readyState === 1 && !this.joined.has(channel)) {
      this.sendJoin(channel);
    }
    return () => {
      this.handlers.get(channel)?.delete(handler);
    };
  }

  private connect() {
    if (this.shuttingDown) return; // shutting down — do not open a new socket
    if (!uwIsLeader) return; // only the cluster leader holds the UW socket (reconcile tick re-checks)
    if (!UW_API_KEY) {
      this.markAuthFailed("UW_API_KEY not set");
      return;
    }

    if (this.channelsWithHandlers().length === 0) return;

    if (Date.now() < this.authFailedUntil) {
      for (const ch of this.channelsWithHandlers()) {
        this.channelState.set(ch, "auth_failed");
      }
      this.scheduleReconnect();
      return;
    }

    if (this.ws && this.ws.readyState <= 1) return;
    if (this.connectStarted) return;

    this.clearReconnect();
    this.connectStarted = true;
    for (const ch of this.channelsWithHandlers()) {
      this.channelState.set(ch, "connecting");
    }

    try {
      const ws = new WebSocket(buildSocketUrl(), {
        headers: {
          Accept: "application/json",
          "UW-CLIENT-API-ID": UW_CLIENT_ID,
        },
      } as unknown as string[]);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return; // superseded socket — ignore late open
        this.connectStarted = false;
        // Only reset the curve if the LAST connection actually survived. Resetting here
        // unconditionally meant any condition that opens the socket and then closes it promptly —
        // a capacity refusal, a rejected subscription, a server-side teardown — flapped at ~1/sec
        // forever, because the backoff was wiped on every open.
        if (shouldResetBackoffOnOpen(this.lastConnectionMs)) this.reconnectDelay = 1000;
        this.openedAt = Date.now();
        console.log("[uw-socket] multiplex connected — joining channels");
        this.joinActiveChannels();
        // WS-21: begin the source-recovery catch-up (reconcile the reconnect gap when the gate is
        // armed; otherwise pure observability). Never throws into the socket path.
        try {
          handleFlowSourceConnected();
        } catch {
          /* health/reconcile wiring must never break the socket */
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return; // superseded socket — ignore late frames
        this.handleMessage(String(event.data));
      };

      ws.onerror = () => {
        /* onclose carries actionable detail */
      };

      ws.onclose = (event) => {
        // Identity guard: a superseded socket's late close must not null/clobber the live ws or
        // double-schedule a reconnect (teardownSocket also detaches handlers; this covers any close
        // path that bypasses it).
        if (this.ws !== ws) return;
        this.connectStarted = false;
        const wasOpened = this.openedAt != null;
        this.openedAt = null;
        this.neverOpenedCloses = wasOpened ? 0 : this.neverOpenedCloses + 1;
        const reason = event.reason?.trim() || `code=${event.code}`;
        this.lastCloseReason = reason;
        this.ws = null;
        this.joined.clear();
        // WS-21: peer-initiated close — reset the flow source to OFFLINE (scheduleReconnect below
        // advances it to RECOVERING; the next onopen re-enters CATCHING_UP).
        flowSourceHealth.onDisconnect();
        for (const ch of ALL_CHANNELS) {
          this.authenticated.set(ch, false);
          if (this.channelState.get(ch) !== "auth_failed") {
            this.channelState.set(ch, "idle");
          }
        }

        const authFailure =
          event.code === 1008 ||
          event.code === 4401 ||
          event.code === 4403 ||
          /401|403|unauthorized|forbidden|authentication/i.test(reason);

        if (authFailure) {
          this.markAuthFailed(reason);
          return;
        }

        console.warn(`[uw-socket] multiplex closed (${reason}) — reconnecting`);
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
        if (this.neverOpenedCloses >= NEVER_OPENED_PROBE_AFTER && !this.entitlementProbeInFlight) {
          // The handshake keeps failing before open — ask the server why instead of retrying blind.
          this.entitlementProbeInFlight = true;
          void probeUwWsEntitlement(buildSocketUrl(), { Accept: "application/json", "UW-CLIENT-API-ID": UW_CLIENT_ID })
            .then((r) => {
              if (r.entitled === false) {
                this.markPlanRejected(r.status, r.reason);
                return;
              }
              this.neverOpenedCloses = 0;
              this.scheduleReconnect();
            })
            .catch(() => this.scheduleReconnect())
            .finally(() => {
              this.entitlementProbeInFlight = false;
            });
          return;
        }
        this.scheduleReconnect();
      };
    } catch (err) {
      this.connectStarted = false;
      const msg = err instanceof Error ? err.message : "open failed";
      console.warn(`[uw-socket] failed to open: ${msg}`);
      this.scheduleReconnect();
    }
  }

  heartbeat() {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return;
    const pingable = ws as WebSocket & { ping?: () => void };
    if (typeof pingable.ping === "function") {
      try {
        pingable.ping();
      } catch {
        /* ignore */
      }
    }
  }

  /** True only while the multiplex socket reports OPEN (readyState 1). */
  isOpen(): boolean {
    return this.ws?.readyState === 1;
  }

  /** Leader-side: open the multiplex socket if it isn't already connecting/open. Idempotent. */
  ensureConnected(): void {
    if (this.shuttingDown) return;
    if (this.ws && this.ws.readyState <= 1) return; // already connecting/open
    this.connect();
  }

  /**
   * Standby-side: release any socket this replica holds without scheduling a reconnect, so it stops
   * contending for the single UW streaming slot. Called from the reconcile tick when this replica is
   * not (or no longer) the cluster leader.
   */
  standDown(): void {
    this.clearReconnect();
    if (this.ws) this.teardownSocket();
  }

  /**
   * Half-open watchdog. Two stall modes:
   * 1. Had data before: stalled when freshest delivery > `stallMs` ago.
   * 2. Never received ANY data: stalled when socket has been open >
   *    `firstMsgGraceMs` — catches UW silently accepting a duplicate API-key
   *    connection and never sending data (the connection looks healthy but is
   *    dead). Without this, the socket sat OPEN+silent indefinitely after ECS
   *    deploy races.
   */
  reconnectIfStalled(
    freshestMessageAt: number | null,
    stallMs: number,
    now = Date.now(),
    firstMsgGraceMs?: number
  ): boolean {
    if (!this.isOpen()) return false;
    if (this.channelsWithHandlers().length === 0) return false;
    if (!isUwSocketStalled(freshestMessageAt, stallMs, now, this.openedAt, firstMsgGraceMs)) return false;
    const silentConnect = freshestMessageAt == null;
    const elapsed = silentConnect
      ? Math.round((now - (this.openedAt ?? now)) / 1000)
      : Math.round((now - freshestMessageAt) / 1000);
    console.warn(
      silentConnect
        ? `[uw-socket] stall watchdog — OPEN ${elapsed}s with ZERO messages, reconnecting (possible API-key contention)`
        : `[uw-socket] stall watchdog — OPEN but no data for ${elapsed}s, reconnecting`
    );
    this.reconnectDelay = 1000;
    this.teardownSocket();
    this.scheduleReconnect();
    return true;
  }

  /**
   * Graceful shutdown of the multiplex socket. Sets the shutdown flag (so
   * scheduleReconnect / connect bail and cannot rejoin), clears the reconnect
   * timer, and closes the live WS with a normal close (1000) so UW releases this
   * container's slot immediately on SIGTERM. Idempotent and never throws.
   */
  shutdown(): void {
    this.shuttingDown = true;
    this.clearReconnect();
    const ws = this.ws;
    this.ws = null;
    this.connectStarted = false;
    this.openedAt = null;
    if (ws) {
      // Detach handlers first so onclose can't schedule a reconnect.
      try {
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.onopen = null;
      } catch {
        /* ignore */
      }
      try {
        if (ws.readyState <= 1) {
          ws.close(1000, "server shutdown");
        }
      } catch {
        /* best-effort — must not block shutdown */
      }
    }
  }

  getStatus(): Record<string, string> {
    const result: Record<string, string> = {};
    for (const channel of ALL_CHANNELS) {
      if (this.channelState.get(channel) === "auth_failed") {
        result[channel] = "AUTH_FAILED";
      } else if (this.authenticated.get(channel)) {
        result[channel] = "OPEN";
      } else if (this.ws?.readyState === 1) {
        result[channel] = "CONNECTING";
      } else {
        result[channel] = "CLOSED";
      }
    }
    return result;
  }

  getChannelHealth(): Record<
    UwWsChannel,
    {
      ws_state: string;
      authenticated: boolean;
      handlers: number;
      auth_failed: boolean;
      auth_retry_at: number | null;
      last_close_reason: string | null;
      last_error: string | null;
    }
  > {
    const multiplexOpen = this.ws?.readyState === 1;
    const out = {} as Record<
      UwWsChannel,
      {
        ws_state: string;
        authenticated: boolean;
        handlers: number;
        auth_failed: boolean;
        auth_retry_at: number | null;
        last_close_reason: string | null;
        last_error: string | null;
      }
    >;

    for (const channel of ALL_CHANNELS) {
      const authFailed = this.channelState.get(channel) === "auth_failed";
      const authed = Boolean(this.authenticated.get(channel));
      const retryAt = this.authFailedUntil > Date.now() ? this.authFailedUntil : null;
      out[channel] = {
        ws_state: authFailed
          ? "AUTH_FAILED"
          : authed
            ? "OPEN"
            : multiplexOpen
              ? "CONNECTING"
              : "CLOSED",
        authenticated: authed,
        handlers: this.handlers.get(channel)?.size ?? 0,
        auth_failed: authFailed,
        auth_retry_at: retryAt,
        last_close_reason: this.lastCloseReason,
        last_error: authFailed ? this.lastCloseReason : null,
      };
    }
    return out;
  }
}

export const uwSocket = new UwSocketManager();

export const tideStore: {
  call_premium: number;
  put_premium: number;
  net: number;
  bias: string;
  updatedAt: number;
} = { call_premium: 0, put_premium: 0, net: 0, bias: "neutral", updatedAt: 0 };

export const darkPoolStore: {
  data: DarkPoolSnapshot | null;
  updatedAt: number;
} = { data: null, updatedAt: 0 };

/** Session ring of raw UW dark-pool rows — feeds Redis `dark_pool_recent` (HELIX tape). */
const DARK_POOL_RING_MAX = 200;

export const darkPoolRecentRing: {
  rows: Record<string, unknown>[];
  updatedAt: number;
  total_received: number;
} = { rows: [], updatedAt: 0, total_received: 0 };

function darkPoolRawDedupKey(row: Record<string, unknown>): string {
  const ticker = String(row.ticker ?? row.symbol ?? row.underlying ?? "").toUpperCase();
  const prem = Math.round(Number(row.premium ?? row.notional ?? row.size_premium ?? 0));
  const at = String(row.executed_at ?? row.date ?? row.timestamp ?? "").slice(0, 19);
  const px = Math.round(Number(row.price ?? row.strike ?? row.ref_price ?? 0) * 100);
  return `${ticker}|${at}|${prem}|${px}`;
}

function pushDarkPoolRawRows(rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const seen = new Set(darkPoolRecentRing.rows.map(darkPoolRawDedupKey));
  const fresh = rows.filter((row) => {
    const key = darkPoolRawDedupKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!fresh.length) return;
  darkPoolRecentRing.rows = [...fresh, ...darkPoolRecentRing.rows].slice(0, DARK_POOL_RING_MAX);
  darkPoolRecentRing.updatedAt = Date.now();
  darkPoolRecentRing.total_received += fresh.length;
}

/**
 * Session accumulator for ticker-scoped ("SPX") `off_lit_trades` raw rows — see the BUG FIX
 * comment on the `off_lit_trades` subscribe handler below for what this fixes and why.
 */
const SPX_DARK_POOL_ACCUM_MAX = 2000;
let spxDarkPoolAccumRows: Record<string, unknown>[] = [];

function rawRowTicker(row: Record<string, unknown>): string {
  return String(row.ticker ?? row.symbol ?? row.underlying ?? "").toUpperCase();
}

/**
 * Pure reducer: merge a frame's raw dark-pool rows into a session-long accumulator, deduped by
 * the SAME key `pushDarkPoolRawRows` uses for the market-wide ring (`darkPoolRawDedupKey`), and
 * capped to `max` rows (oldest dropped first once the cap is hit — mirrors every other WS ring in
 * this file, e.g. `DARK_POOL_RING_MAX`/`OPTION_TRADES_RING_MAX`). Exported so the accumulation
 * behavior — unlike the single-frame overwrite it replaces — has a test that pins it directly.
 */
export function mergeDarkPoolAccumRows(
  existing: Record<string, unknown>[],
  freshRows: Record<string, unknown>[],
  max = SPX_DARK_POOL_ACCUM_MAX
): Record<string, unknown>[] {
  if (!freshRows.length) return existing;
  const seen = new Set(existing.map(darkPoolRawDedupKey));
  const toAdd = freshRows.filter((row) => {
    const key = darkPoolRawDedupKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!toAdd.length) return existing;
  const merged = [...existing, ...toAdd];
  return merged.length > max ? merged.slice(merged.length - max) : merged;
}

export const intervalFlowStore: {
  rows: Record<string, unknown>[];
  updatedAt: number;
} = { rows: [], updatedAt: 0 };

const intervalFlowByTicker = new Map<string, { rows: Record<string, unknown>[]; updatedAt: number }>();

/** Per-ticker interval-flow rows from the UW WS (defaults to SPX aggregate store). */
export function getIntervalFlowForTicker(ticker = "SPX"): { rows: Record<string, unknown>[]; updatedAt: number } {
  const sym = ticker.toUpperCase();
  return intervalFlowByTicker.get(sym) ?? (sym === "SPX" ? intervalFlowStore : { rows: [], updatedAt: 0 });
}

/**
 * Pure reducer for the `interval_flow` WS handler (channel is joined UNSCOPED — see
 * `joinWiresForChannel`'s default-case fallthrough — the same market-wide-feed shape
 * already fixed for `off_lit_trades` in #7307, not a per-ticker join like `net_flow`/
 * `lit_trades`/`price`). Buckets normalized rows by ticker, and separately reports the
 * SPX-only subset so a frame containing ONLY other tickers' rows (e.g. a pure AAPL
 * interval-flow push) never gets stored under the SPX-labeled snapshot — `spxRows` is
 * `null`, not "every row in the frame", when no row's ticker is actually SPX.
 */
export function bucketIntervalFlowRows(rows: Record<string, unknown>[]): {
  byTicker: Map<string, Record<string, unknown>[]>;
  spxRows: Record<string, unknown>[] | null;
} {
  const byTicker = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) {
    const sym = String(row.ticker ?? "SPX").toUpperCase();
    const bucket = byTicker.get(sym) ?? [];
    bucket.push(row);
    byTicker.set(sym, bucket);
  }
  return { byTicker, spxRows: byTicker.get("SPX") ?? null };
}

export const tradingHaltsStore: {
  halts: Map<string, StoredTradingHalt>;
  updatedAt: number;
} = { halts: new Map(), updatedAt: 0 };

/**
 * Per-ticker net-flow store — populated by the UW `net_flow` WS channel.
 * The channel delivers messages keyed by ticker (e.g. "SPX") with
 * call_premium / put_premium / net fields. We hold only the latest
 * SPX snapshot since that's the only ticker the desk currently needs.
 */
export const netFlowStore: {
  call_premium: number;
  put_premium: number;
  net: number;
  updatedAt: number;
} = { call_premium: 0, put_premium: 0, net: 0, updatedAt: 0 };

type NetFlowTickerSnapshot = {
  call_premium: number;
  put_premium: number;
  net: number;
  updatedAt: number;
  ticks: NetPremTick[];
};

const NET_FLOW_TICKERS = new Set(["SPX", "SPY", "QQQ", "IWM"]);
const NET_PREM_TICKS_MAX = 40;

const netFlowByTicker = new Map<string, NetFlowTickerSnapshot>();

function recordNetFlowForTicker(
  ticker: string,
  call: number,
  put: number,
  net: number,
  at = Date.now()
) {
  const sym = ticker.toUpperCase();
  const prev = netFlowByTicker.get(sym);
  const tick: NetPremTick = { time: new Date(at).toISOString(), net };
  const ticks = [...(prev?.ticks ?? []), tick].slice(-NET_PREM_TICKS_MAX);
  netFlowByTicker.set(sym, {
    call_premium: call,
    put_premium: put,
    net,
    updatedAt: at,
    ticks,
  });
  if (sym === "SPX") {
    Object.assign(netFlowStore, { call_premium: call, put_premium: put, net, updatedAt: at });
  }
}

/**
 * Pure parser for one `net_flow` WS row. Returns `null` when the row's own ticker cannot be
 * determined — NEVER defaults an unresolvable row to "SPX".
 *
 * `net_flow` is joined per-ticker (`net_flow:SPX`, `net_flow:SPY`, `net_flow:QQQ`,
 * `net_flow:IWM` — see `joinWiresForChannel`), but `handleMessage` strips the wire's own
 * `:TICKER` suffix before dispatch and routes every one of those four subscriptions into
 * this SAME base-channel handler (`channelFromWireName`). So if a frame ever omits BOTH
 * `ticker` and `symbol` — relying on the now-discarded wire suffix to convey which of the
 * four subscribed tickers it is for — this handler has no way to tell SPX from SPY/QQQ/IWM.
 * The old code defaulted that ambiguous case to `"SPX"`, which would silently overwrite the
 * shared `netFlowStore` snapshot (the ONLY source `spx-desk.ts`'s net-flow panel and
 * `uw-ws-cache-bridge.ts`'s `uw_cache:net_prem_ticks:SPX` seed read for "SPX net premium")
 * with another ticker's call/put premium. This is the exact same architecture gap already
 * fixed for `off_lit_trades` (#7307) and `interval_flow` (#7308) on this same multiplexed
 * socket — dropping an unresolvable row here matches the fail-closed discipline every
 * sibling WS normalizer in `unusual-whales.ts` already uses (`normalizeLitTradesWsPayload`/
 * `normalizePriceWsPayload`/`normalizeOptionTradesWsPayload` all require a real ticker field
 * and drop the row otherwise, never guessing one).
 */
export function parseNetFlowWsRow(
  raw: unknown
): { ticker: string; call: number; put: number; net: number } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tickerRaw = r.ticker ?? r.symbol;
  if (tickerRaw == null) return null;
  const ticker = String(tickerRaw).toUpperCase();
  if (!ticker || !NET_FLOW_TICKERS.has(ticker)) return null;
  const call = Number(r.call_premium ?? r.calls ?? r.net_call_premium ?? 0);
  const put = Number(r.put_premium ?? r.puts ?? r.net_put_premium ?? 0);
  const net = Number(r.net ?? call - put);
  return { ticker, call, put, net };
}

/** Net-premium tick history derived from the UW `net_flow` WS channel. */
export function getNetPremTicksForTicker(ticker: string): NetPremTick[] {
  const snap = netFlowByTicker.get(ticker.toUpperCase());
  if (!snap?.ticks.length) return [];
  return snap.ticks;
}

const OPTION_TRADES_RING_MAX = 250;
const LIT_TRADES_RING_MAX = 120;

export const optionTradesStore: {
  rows: UwOptionTradePrint[];
  updatedAt: number;
  total_received: number;
} = { rows: [], updatedAt: 0, total_received: 0 };

export const litTradesStore: {
  rows: UwLitTradePrint[];
  updatedAt: number;
  total_received: number;
} = { rows: [], updatedAt: 0, total_received: 0 };

const priceByTicker = new Map<string, UwPriceTick>();

function upsertPriceTicks(ticks: UwPriceTick[]) {
  if (!ticks.length) return;
  for (const tick of ticks) {
    priceByTicker.set(tick.ticker.toUpperCase(), tick);
  }
}

const GEX_STRIKE_EXPIRY_CELL_MAX = 2500;

type GexStrikeExpiryTickerState = {
  cells: Map<string, UwGexStrikeExpiryRow>;
  updatedAt: number;
  total_received: number;
};

const gexStrikeExpiryByTicker = new Map<string, GexStrikeExpiryTickerState>();

// ── Dynamic per-ticker gex_strike_expiry subscription ───────────────────────────────────
// Any ticker opened on Vector dynamically joins `gex_strike_expiry:TICKER` on the
// multiplexed UW socket (stress-tested: 48 concurrent subscriptions, all acked, no cap).
// Static tickers from UW_WS_GEX_STRIKE_EXPIRY_TICKERS are always joined at init; dynamic
// tickers are joined on demand and auto-left after an idle timeout.

const dynamicGexTickers = new Set<string>();
const dynamicGexLastAccess = new Map<string, number>();
const DYNAMIC_GEX_IDLE_MS = 120_000;
const DYNAMIC_GEX_FRESHNESS_MS = 60_000;

function staticGexTickers(): Set<string> {
  const tickers = parseWsTickerCsv(process.env.UW_WS_GEX_STRIKE_EXPIRY_TICKERS, "SPX");
  return new Set(tickers);
}

/**
 * Dynamically subscribe `gex_strike_expiry:TICKER` on the UW multiplexed socket.
 * Idempotent — does nothing if the ticker is already joined (static or dynamic).
 * Only the cluster leader sends join frames; non-leaders silently skip (they fall
 * back to REST-sourced walls anyway since the in-memory WS store is leader-only).
 */
export function joinGexStrikeExpiryTicker(ticker: string): void {
  const sym = ticker.toUpperCase();
  dynamicGexLastAccess.set(sym, Date.now());
  if (staticGexTickers().has(sym)) return;
  if (dynamicGexTickers.has(sym)) return;
  dynamicGexTickers.add(sym);
  if (!uwIsLeader) return;
  const ws = uwSocket as unknown as { ws: WebSocket | null };
  const sock = ws.ws;
  if (!sock || sock.readyState !== 1) return;
  const wire = `gex_strike_expiry:${sym}`;
  sock.send(JSON.stringify({ channel: wire, msg_type: "join" }));
  console.log(`[uw-socket] dynamic join gex_strike_expiry:${sym}`);
}

/**
 * True when the in-memory UW WS store has recent per-strike GEX data for this
 * ticker (static or dynamically subscribed). Callers use this to decide between
 * the WS ladder (5s walls) and the REST fallback (15s walls).
 */
export function hasLiveGexStrikeExpiry(ticker: string): boolean {
  const sym = ticker.toUpperCase();
  const state = gexStrikeExpiryByTicker.get(sym);
  if (!state || state.cells.size === 0) return false;
  return isWsUpdatedAtFresh(state.updatedAt, DYNAMIC_GEX_FRESHNESS_MS);
}

/** Prune dynamic subscriptions that haven't been accessed recently. */
function pruneIdleDynamicGexTickers(): void {
  const now = Date.now();
  for (const sym of [...dynamicGexTickers]) {
    const lastAccess = dynamicGexLastAccess.get(sym) ?? 0;
    if (now - lastAccess > DYNAMIC_GEX_IDLE_MS) {
      dynamicGexTickers.delete(sym);
      dynamicGexLastAccess.delete(sym);
      gexStrikeExpiryByTicker.delete(sym);
    }
  }
}

function gexStrikeExpiryCellKey(expiry: string, strike: number): string {
  return `${expiry}|${strike}`;
}

function upsertGexStrikeExpiryRows(rows: UwGexStrikeExpiryRow[]) {
  if (!rows.length) return;
  const now = Date.now();
  for (const row of rows) {
    const sym = row.ticker.toUpperCase();
    let state = gexStrikeExpiryByTicker.get(sym);
    if (!state) {
      state = { cells: new Map(), updatedAt: 0, total_received: 0 };
      gexStrikeExpiryByTicker.set(sym, state);
    }
    state.cells.set(gexStrikeExpiryCellKey(row.expiry, row.strike), row);
    state.updatedAt = now;
    state.total_received += 1;
    if (state.cells.size > GEX_STRIKE_EXPIRY_CELL_MAX) {
      const drop = state.cells.size - GEX_STRIKE_EXPIRY_CELL_MAX;
      const keys = Array.from(state.cells.keys()).slice(0, drop);
      for (const k of keys) state.cells.delete(k);
    }
  }
}

/**
 * Per-strike net GEX ladder aggregated from the UW `gex_strike_expiry` WS feed.
 * Pass `allowedExpiries` to restrict the sum to a matching expiry set — needed
 * so cross-validation compares this ladder against Polygon's near-term-only
 * walls on the SAME scope (see gex-strike-expiry-ladder.ts for why).
 */
export function getGexStrikeExpiryLadder(
  ticker: string,
  allowedExpiries?: readonly string[]
): { ladder: Map<number, number>; updatedAt: number; cell_count: number } | null {
  const sym = ticker.toUpperCase();
  const state = gexStrikeExpiryByTicker.get(sym);
  if (!state || state.cells.size === 0) return null;
  const { ladder, cell_count } = ladderFromGexStrikeExpiryCells(state.cells, allowedExpiries);
  if (ladder.size === 0) return null;
  return { ladder, updatedAt: state.updatedAt, cell_count };
}

function pushOptionTradeRows(prints: UwOptionTradePrint[]) {
  if (!prints.length) return;
  optionTradesStore.rows = [...prints, ...optionTradesStore.rows].slice(0, OPTION_TRADES_RING_MAX);
  optionTradesStore.updatedAt = Date.now();
  optionTradesStore.total_received += prints.length;
}

function pushLitTradeRows(prints: UwLitTradePrint[]) {
  if (!prints.length) return;
  litTradesStore.rows = [...prints, ...litTradesStore.rows].slice(0, LIT_TRADES_RING_MAX);
  litTradesStore.updatedAt = Date.now();
  litTradesStore.total_received += prints.length;
}

const TRADING_HALT_CHANNEL_MAX_AGE_MS = 120_000;

/**
 * Max age for a stored active halt before it is treated as resolved. A halt is
 * normally cleared by a resume event (active:false), but that event can be
 * dropped or missed across a reconnect — without an expiry the symbol would
 * stay "halted" (and block entries) forever. UW halts on watched symbols are
 * minutes-scale; 30m is a safe ceiling well past any real intraday halt.
 */
const TRADING_HALT_MAX_AGE_MS = 30 * 60_000;

/**
 * True when the UW trading_halts feed can NOT be trusted (so live entries should fail closed).
 *
 * trading_halts is an EVENT-ONLY channel: it delivers a message ONLY when a symbol actually
 * halts, so a perfectly healthy subscription is silent for entire no-halt sessions. Keying
 * staleness off its OWN last message (the old behavior) therefore flagged virtually EVERY normal
 * session "stale" and blocked all desk entries. The channel is genuinely untrustworthy only when
 * (a) there's no API key, (b) its subscription was rejected (auth_failed → we'd never SEE a halt),
 * or (c) the whole socket is dead — proxied by the freshest delivery across ALL channels, since
 * flow_alerts / market_tide stream constantly during RTH. A recent halt OR a live socket
 * with an accepted subscription ⇒ fresh.
 */
function isUwHaltSourceStale(maxAgeMs = TRADING_HALT_CHANNEL_MAX_AGE_MS): boolean {
  if (!UW_API_KEY) return true;
  if (isUwChannelFresh("trading_halts", maxAgeMs)) return false;
  if (uwSocket.getChannelHealth()?.trading_halts?.auth_failed) return true;
  const freshest = effectiveFreshestUwMessageAt();
  return freshest == null || !isWsUpdatedAtFresh(freshest, maxAgeMs);
}

export function isTradingHaltChannelStale(maxAgeMs = TRADING_HALT_CHANNEL_MAX_AGE_MS): boolean {
  // Stale only when EVERY halt source is unavailable. Sources: UW trading_halts WS (needs UW API
  // Advanced), Polygon/Massive LULD WS (needs a stocks-streaming plan), and the keyless Nasdaq
  // trade-halt RSS poll (rest-halt-feed.ts) — the third keeps G-11 honest on plans without either.
  if (!isRestHaltSourceStale(maxAgeMs)) return false;
  const uwStale = isUwHaltSourceStale(maxAgeMs);
  if (!luldWsEnabled()) return uwStale;
  const luldStale = isLuldHaltSourceStale(maxAgeMs);
  return uwStale && luldStale;
}

/** Check if any watched symbol has an active trading halt. */
export function hasActiveTradingHalt(symbols: readonly string[] = PLAY_HALT_WATCH_SYMBOLS): boolean {
  if (hasActiveLuldHalt(symbols)) return true;
  if (getActiveRestHalts(symbols).length) return true;
  pruneExpiredHalts(tradingHaltsStore.halts, Date.now(), TRADING_HALT_MAX_AGE_MS);
  const watch = new Set(symbols.map((s) => s.toUpperCase()));
  for (const sym of Array.from(tradingHaltsStore.halts.keys())) {
    const halt = tradingHaltsStore.halts.get(sym);
    if (halt && watch.has(sym) && halt.active) return true;
  }
  return false;
}

/** Fail closed when halt feed is stale during live sessions (empty map ≠ safe). */
export function shouldBlockForTradingHalt(
  symbols: readonly string[] = PLAY_HALT_WATCH_SYMBOLS,
  opts?: { failClosedOnStale?: boolean }
): { block: boolean; reason: string | null } {
  if (hasActiveTradingHalt(symbols)) {
    const labels = getActiveTradingHalts(symbols)
      .map((h) => h.symbol)
      .join(", ");
    return { block: true, reason: `Trading halt active — ${labels} halted, no entries` };
  }
  if (opts?.failClosedOnStale !== false && isTradingHaltChannelStale()) {
    return {
      block: true,
      reason: "Trading halt feed stale — entries blocked until a halt source (UW, LULD or Nasdaq) recovers",
    };
  }
  return { block: false, reason: null };
}

/** List active halts for watched symbols (local ingest store + Redis cluster mirror). */
export function getActiveTradingHalts(symbols: readonly string[] = PLAY_HALT_WATCH_SYMBOLS): TradingHaltEvent[] {
  const luld = [...getActiveLuldHalts(symbols), ...getActiveRestHalts(symbols)];
  pruneExpiredHalts(tradingHaltsStore.halts, Date.now(), TRADING_HALT_MAX_AGE_MS);
  const watch = new Set(symbols.map((s) => s.toUpperCase()));
  const uw = Array.from(tradingHaltsStore.halts.values()).filter((h) => watch.has(h.symbol) && h.active);
  return mergeClusterHalts(
    uw.map((h) => ({
      symbol: h.symbol,
      halt_type: h.halt_type,
      reason: h.reason,
      halted_at: h.halted_at,
      active: true,
    })),
    luld
  ).filter((h) => {
    const sym = h.symbol.toUpperCase();
    return watch.has(sym) || sym.includes("←");
  });
}

const flowAlertDedup = makeFlowDedup();
const optionTradeDedup = makeFlowDedup();

// Event-driven 0DTE scan: a big swept short-dated print wakes the scanner out-of-band (react to the
// tape, not just the 5-min cron). Throttled so a burst can't spam it; the scan self-skips off-hours.
const eventScanDebouncer = createScanDebouncer();
// Event-driven SWING accumulation advance: a big DIRECTIONAL swing-dated print (see event-trigger.ts's
// SWING_EVENT_MIN_DTE/MAX_DTE, derived from HORIZONS.SWING) ADVANCES the cross-session accumulation memory
// out-of-band (never commits — see swing/event-trigger.ts). Keyed by (ticker,direction) so a burst on one
// name collapses to one advance while distinct names still advance in the same tick.
const swingFlowDebouncer = createSwingFlowDebouncer();
let uwSocketInitialized = false;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
// Reconcile cadence: pings + leadership re-check + stall watchdog. Must be < UW_LEADER_TTL_SEC so a
// standby acquires the lock within one tick of the leader dying.
const UW_RECONCILE_INTERVAL_MS = 15_000;
const lastMessageAt: Partial<Record<UwWsChannel, number>> = {};

/**
 * Freshest delivery across all subscribed channels. initUwSocket subscribes
 * every UW_WS_CHANNELS entry unconditionally, so ALL_CHANNELS == the
 * channels-with-handlers and is the correct active set here.
 */
function freshestUwMessageAt(): number | null {
  return freshestFromMap(lastMessageAt, ALL_CHANNELS);
}

/** Local + cluster (Redis) freshest delivery — standbys lack in-process WS timestamps. */
function effectiveFreshestUwMessageAt(): number | null {
  return mergeFreshestTimestamps(freshestUwMessageAt(), clusterFreshestAt);
}

function touchClusterFreshness(at: number): void {
  clusterFreshestAt = mergeFreshestTimestamps(clusterFreshestAt, at);
  if (!uwIsLeader) return;
  void getUwCacheRedis()
    .then((redis) =>
      redis?.setex(UW_CLUSTER_LAST_MSG_KEY, UW_CLUSTER_LAST_MSG_TTL_SEC, String(at))
    )
    .catch(() => undefined);
}

function recordUwDelivery(channel: UwWsChannel): void {
  const at = Date.now();
  lastMessageAt[channel] = at;
  touchClusterFreshness(at);
}

const UW_CLUSTER_WARM_RACE_MS = 250;

/** Web tier: load cluster halts + LULD heartbeat before sync gate reads. */
export async function warmUwClusterFreshnessFromRedis(): Promise<void> {
  await Promise.race([
    warmUwClusterFreshnessFromRedisCore(),
    new Promise<void>((resolve) => setTimeout(resolve, UW_CLUSTER_WARM_RACE_MS)),
  ]);
}

async function warmUwClusterFreshnessFromRedisCore(): Promise<void> {
  await Promise.all([warmClusterHaltsFromRedis(), warmRestHaltsFromRedis()]);
  try {
    const redis = await getUwCacheRedis();
    if (!redis) return;
    const val = await redis.get(UW_CLUSTER_LAST_MSG_KEY);
    if (!val) return;
    const at = Number(val);
    if (Number.isFinite(at) && at > 0) {
      clusterFreshestAt = mergeFreshestTimestamps(clusterFreshestAt, at);
    }
  } catch {
    /* redis optional — stale check stays fail-closed until a later warm */
  }
}

/**
 * Start the Redis-backed UW cluster freshness poller without opening an upstream socket.
 * Web tier (PROCESS_ROLE=web) must call this — initUwSocket is skipped there, but
 * isTradingHaltChannelStale() still needs clusterFreshestAt from the ingest leader heartbeat.
 */
export function ensureUwClusterFreshnessPoller(): void {
  if (clusterFreshnessPollerStarted) return;
  clusterFreshnessPollerStarted = true;
  void warmUwClusterFreshnessFromRedis();
  const poll = () => {
    void warmRestHaltsFromRedis();
    void getUwCacheRedis()
      .then(async (redis) => {
        if (!redis) return;
        const val = await redis.get(UW_CLUSTER_LAST_MSG_KEY);
        if (!val) return;
        const at = Number(val);
        if (Number.isFinite(at)) clusterFreshestAt = at;
      })
      .catch(() => undefined);
  };
  poll();
  const timer = setInterval(poll, 3_000);
  (timer as unknown as { unref?: () => void }).unref?.();
}

// ── WS-21 flow-source recovery health + reconnect gap reconciliation ─────────────────────────────
// The UW multiplex socket is the live flow SOURCE. When it drops and reconnects, frames delivered
// during the outage were never seen in-process — a GAP. This tracks the recovery lifecycle
// (OFFLINE→RECOVERING→CATCHING_UP→WARM→HEALTHY) and, ONLY when ZERODTE_REQUIRE_HEALTHY_SOURCE=1,
// runs a REST backfill of that gap on reconnect before the source is trusted to warm to HEALTHY.
// The commit GATE that consumes the health STATE lives in zerodte/gates.ts and is likewise
// DEFAULT-OFF (byte-for-byte unchanged live behavior). No admin route currently surfaces the full
// snapshot — see getFlowSourceHealthState() below for the one consumer that exists today.
const flowSourceHealth = makeSourceHealth();

/** Current flow-source health state — read by the (default-off) WS-21 commit gate in the scan. */
export function getFlowSourceHealthState() {
  return flowSourceHealth.snapshot().state;
}

/** Provider event time (ms) from a raw UW flow row — mirrors flow-persist's realCreatedAt logic. */
function providerTsFromRaw(raw: Record<string, unknown>): number | null {
  if (raw.created_at) {
    const t = Date.parse(String(raw.created_at));
    return Number.isFinite(t) ? t : null;
  }
  const st = raw.start_time;
  if (st != null) {
    const ts = Number(st);
    if (Number.isFinite(ts)) return ts > 1e12 ? ts : ts * 1000;
  }
  return null;
}

/**
 * Reconcile the reconnect gap: REST-backfill from `last_confirmed_provider_ts − overlap_buffer`,
 * dedupe by alert_id (same key the live path + DB ON-CONFLICT use), persist the genuinely-missed
 * rows, then mark catch-up complete so the source can warm to HEALTHY. Best-effort — a fetch/persist
 * failure still completes catch-up (fail toward "let live frames warm it" rather than wedge OFFLINE),
 * and any poison row is routed to the DLQ inside `process`. Only invoked when the gate is armed.
 */
async function runFlowSourceReconciliation(now = Date.now()): Promise<void> {
  const snap = flowSourceHealth.snapshot();
  const windowStartMs = computeBackfillWindowStartMs(snap.last_confirmed_provider_ts, undefined, now);
  const dedup = makeFlowDedup({ ttlMs: 5 * 60_000, maxKeys: 20_000 });
  try {
    const result = await reconcileGap<{ alert_id: string; provider_ts: number | null; raw: Record<string, unknown>; flow: ReturnType<typeof parseUwFlowAlert> }>({
      windowStartMs,
      fetchSince: async (sinceMs) => {
        const { fetchMarketFlowAlertRows } = await import("@/lib/providers/unusual-whales");
        const rows = await fetchMarketFlowAlertRows({
          limit: 200,
          // Fetch at the lower (near-dated) floor — persistAndPublishFlowAlert applies the
          // precise DTE-aware floor per-row (FINDINGS 2026-08-04).
          min_premium: FLOW_MIN_PREMIUM_FETCH_FLOOR,
          newer_than: new Date(sinceMs).toISOString(),
        });
        return rows.map(({ raw, flow }) => ({
          alert_id: computeFlowAlertId(raw, flow),
          provider_ts: providerTsFromRaw(raw),
          raw,
          flow,
        }));
      },
      dedup,
      process: async (row) => {
        try {
          await persistAndPublishFlowAlert(row.raw, row.flow);
        } catch (err) {
          deadLetter("reconcile", row.raw, err instanceof Error ? err.message : String(err), now);
          throw err; // let reconcileGap count it as errored; row is already dead-lettered
        }
      },
      now,
    });
    if (result.newestProviderTs != null) flowSourceHealth.recordConfirmedProviderTs(result.newestProviderTs);
    flowSourceHealth.completeCatchUp(now, {
      at: now,
      backfilled: result.backfilled,
      duplicates: result.duplicates,
      window_start_ms: windowStartMs,
    });
    console.log(
      `[uw-socket] reconnect reconciliation — backfilled ${result.backfilled}, ${result.duplicates} dup, ${result.errored} errored`
    );
  } catch (err) {
    // Reconciliation must never wedge the source OFFLINE forever. Complete catch-up so live frames
    // can still warm it; the existing flow-ingest cron also backfills via its durable cursor.
    console.warn(`[uw-socket] reconnect reconciliation failed (best-effort): ${err instanceof Error ? err.message : String(err)}`);
    flowSourceHealth.completeCatchUp(now, { at: now, backfilled: 0, duplicates: 0, window_start_ms: windowStartMs });
  }
}

/**
 * Called from the socket's onopen. Enter CATCHING_UP, then either run the REST gap reconciliation
 * (gate ARMED) or immediately mark catch-up done (gate OFF — no new REST, pure observability so
 * admin health still shows WARM→HEALTHY; live behavior byte-for-byte unchanged).
 */
function handleFlowSourceConnected(now = Date.now()): void {
  flowSourceHealth.onConnected(now);
  if (requireHealthySourceEnabled()) {
    void runFlowSourceReconciliation(now);
  } else {
    flowSourceHealth.completeCatchUp(now, null);
  }
}

export function initUwSocket() {
  if (uwSocketInitialized) return;
  if (!UW_API_KEY) {
    console.warn("[uw-socket] UW_API_KEY not set — WebSocket disabled, falling back to REST polling");
    return;
  }
  uwSocketInitialized = true;
  ensureUwClusterFreshnessPoller();

  uwSocket.subscribe("flow_alerts", (payload) => {
    try {
      const block = Array.isArray(payload) ? payload : [payload];
      recordUwDelivery("flow_alerts");
      const now = Date.now();
      // WS-21: a live flow frame proves the source is delivering — drives WARM → HEALTHY.
      flowSourceHealth.recordLiveFrame(now);
      for (const raw of block) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        // WS-21: per-row isolation. A poison row (unparseable/throws) is dead-lettered and skipped
        // so it can never abort ingestion of the surrounding good rows in the same frame.
        try {
        const flow = parseUwFlowAlert(rec);
        // WS-21: advance the confirmed provider cursor so the reconnect backfill window is precise.
        flowSourceHealth.recordConfirmedProviderTs(providerTsFromRaw(rec));
        // Premium pre-filter BEFORE persist: identical DTE-aware threshold/comparison to
        // persistAndPublishFlowAlert (dropped there too), so this only skips work persist
        // would also reject (FINDINGS 2026-08-04: was a flat MIN_PREMIUM, missing 0-1DTE
        // prints between the near-dated and standard floors). A NaN premium yields false
        // here (same as persist) and falls through to persist, the authority.
        if (flow.premium < requiredMinPremium(dteFromExpiry(flow.expiry))) continue;
        // Cheap in-process dedup keyed on the EXACT id used for DB ON-CONFLICT.
        // A hit here would be an ON-CONFLICT duplicate persist already suppresses,
        // so skipping it cannot drop a genuinely-distinct alert.
        if (flowAlertDedup.seen(computeFlowAlertId(rec, flow), now)) continue;
        void persistAndPublishFlowAlert(rec, flow);
        // A material (big, swept, short-dated) print fires an out-of-band 0DTE scan immediately —
        // throttled + fire-and-forget. warmZeroDteBoard self-skips outside the warm window, so this
        // is a no-op off-hours; dynamic import keeps the heavy scan module out of the hot socket path.
        if (isMaterialFlowAlert(flow, now)) {
          eventScanDebouncer.maybeFire(now, () => {
            void import("@/lib/zerodte/scan").then((m) => m.warmZeroDteBoard()).catch(() => {});
          });
        }
        // A big DIRECTIONAL swing-dated print (SWING_EVENT_MIN_DTE-MAX_DTE, derived from HORIZONS.SWING)
        // ADVANCES the swing accumulation memory out-of-band — throttled per (ticker,direction),
        // fire-and-forget, fail-soft. This ONLY accretes an observation; it has no commit path, so a live
        // event can never open a trade (persistence still needs ≥2 sessions).
        // db + et-date are dynamic-imported inside the debounced callback to keep the hot socket path light.
        if (isMaterialSwingFlow(flow, now)) {
          const swingDir = swingDirectionOf(flow.option_type);
          if (flow.ticker && swingDir) {
            swingFlowDebouncer.maybeFire(`${flow.ticker}|${swingDir}`, now, () => {
              void (async () => {
                const [et, db, trigger] = await Promise.all([
                  import("@/lib/et-date"),
                  import("@/lib/db"),
                  import("@/lib/swing/event-trigger"),
                ]);
                await trigger.advanceSwingAccumulationFromFlow(
                  flow,
                  {
                    accum: {
                      upsertSwingAccum: db.upsertSwingAccum,
                      fetchAccumulating: db.fetchAccumulating,
                      markAccumPromoted: db.markAccumPromoted,
                      fadeStaleAccum: db.fadeStaleAccum,
                    },
                    sessionDay: et.todayEt(new Date(now)),
                  },
                  now,
                );
              })().catch(() => {});
            });
          }
        }
        } catch (err) {
          // WS-21 dead-letter: an unprocessable row is captured (not swallowed, not fatal) so the
          // rest of the frame still ingests. Best-effort — deadLetter itself never throws.
          deadLetter("flow_alerts", rec, err instanceof Error ? err.message : String(err), now);
        }
      }
    } catch {
      /* ignore */
    }
  });

  uwSocket.subscribe("market_tide", (payload) => {
    try {
      const row = Array.isArray(payload) ? payload[payload.length - 1] : payload;
      if (!row || typeof row !== "object") return;
      if ("status" in (row as Record<string, unknown>)) return;
      recordUwDelivery("market_tide");
      const r = row as Record<string, unknown>;
      const call = Number(r.net_call_premium ?? r.call_premium ?? 0);
      const put = Number(r.net_put_premium ?? r.put_premium ?? 0);
      Object.assign(tideStore, {
        call_premium: call,
        put_premium: put,
        net: call - put,
        bias: call > put ? "bullish" : put > call ? "bearish" : "neutral",
        updatedAt: Date.now(),
      });
    } catch {
      /* ignore */
    }
  });

  uwSocket.subscribe("off_lit_trades", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    pushDarkPoolRawRows(extractDarkPoolRawRows(payload));
    // off_lit_trades is a MARKET-WIDE channel (no `:TICKER` join suffix, see
    // joinWiresForChannel) — scope the snapshot stamped onto the "SPX" cache key to actual
    // SPX prints, else another ticker's frame silently overwrites SPX's own dark-pool read.
    // `normalizedThisFrame` is used ONLY as the "did this frame actually carry a genuine,
    // today-dated SPX print" gate below — unchanged from before this fix.
    const normalizedThisFrame = normalizeDarkPoolWsPayload(payload, "SPX");
    if (normalizedThisFrame) {
      recordUwDelivery("off_lit_trades");
      // BUG FIX: this used to be `darkPoolStore.data = normalizedThisFrame` — a flat
      // per-frame overwrite. `normalizeDarkPoolWsPayload` builds a full `DarkPoolSnapshot`
      // (total_premium/call_premium/put_premium/bias/pcr/detail) — the SAME shape the
      // REST-path day-aggregate functions (fetchUwDarkPool/fetchUwDarkPoolMarketWide)
      // produce — and every downstream reader treats it as a running SESSION total, not a
      // single tick: `resolveDarkPool()` (spx-desk.ts) prefers this store over the REST
      // aggregate whenever it's fresh, `uw-ws-cache-bridge.ts` seeds the `dark_pool:SPX`
      // Redis cache from it and SKIPS the REST refresh entirely while the WS channel is
      // fresh (`darkPoolTickerWsFresh`), and `uw-lit-dark-ratio.ts` sums `total_premium`
      // straight into a lit-vs-dark share. But a genuine ticker=SPX dark-pool print is a
      // RARE event on this market-wide, mostly-other-tickers channel (see this function's
      // own module comment below on normalizeDarkPoolWsPayload — "the index itself never
      // actually dark-pool-prints under the ticker SPX the way single-name equities do").
      // So the very next SPX print frame silently REPLACED the prior one's total_premium/
      // bias instead of adding to it — a second $3M SPX print at 2pm made an earlier $5M
      // print at 10am vanish from the day's total, not because it stopped being true, but
      // because nothing ever accumulated it. Dark-pool prints are executed trades already
      // on the tape; a session's set cannot shrink (the same invariant `fetchUwDarkPool`'s
      // own comment states for its REST path). Accumulate the raw SPX-ticker rows across
      // the whole session (`mergeDarkPoolAccumRows`, same dedup key as the market-wide
      // ring) and re-normalize from the FULL accumulated set every frame —
      // `normalizeDarkPoolWsPayload`'s own today-ET + premium>0 filters still drop
      // anything stale, so a day rollover or a malformed row still can't leak in.
      const spxRawRows = extractDarkPoolRawRows(payload).filter((row) => rawRowTicker(row) === "SPX");
      spxDarkPoolAccumRows = mergeDarkPoolAccumRows(spxDarkPoolAccumRows, spxRawRows);
      const accumulated = normalizeDarkPoolWsPayload(spxDarkPoolAccumRows, "SPX");
      darkPoolStore.data = accumulated ?? normalizedThisFrame;
      darkPoolStore.updatedAt = Date.now();
    }
    // Community #blackout-darkpool — fire-and-forget on ingest worker only.
    void (async () => {
      try {
        const { extractDarkPoolWsPrints } = await import("@/lib/darkpool-discord-format");
        const { notifyDarkpoolDiscordPrints } = await import("@/lib/darkpool-discord-notify");
        const prints = extractDarkPoolWsPrints(payload);
        if (prints.length) await notifyDarkpoolDiscordPrints(prints);
      } catch (err) {
        console.warn("[uw-socket] darkpool discord notify:", err);
      }
    })();
  });

  uwSocket.subscribe("interval_flow", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const rows = normalizeIntervalFlowWsPayload(payload);
    if (rows.length) {
      recordUwDelivery("interval_flow");
      const now = Date.now();
      const { byTicker, spxRows } = bucketIntervalFlowRows(rows);
      for (const [sym, tickerRows] of byTicker) {
        intervalFlowByTicker.set(sym, { rows: tickerRows, updatedAt: now });
      }
      // Only overwrite the legacy SPX-labeled snapshot when this frame actually carried
      // an SPX-ticker row — never with another ticker's rows (see bucketIntervalFlowRows).
      if (spxRows) {
        intervalFlowStore.rows = spxRows;
        intervalFlowStore.updatedAt = now;
      }
    }
  });

  uwSocket.subscribe("trading_halts", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const events = normalizeTradingHaltsWsPayload(payload);
    if (!events.length) return;
    const now = Date.now();
    recordUwDelivery("trading_halts");
    for (const ev of events) {
      if (ev.active) {
        tradingHaltsStore.halts.set(ev.symbol, { ...ev, receivedAt: now });
      } else {
        tradingHaltsStore.halts.delete(ev.symbol);
      }
    }
    tradingHaltsStore.updatedAt = now;
    void persistClusterUwHalts(tradingHaltsStore.halts, now);
  });

  uwSocket.subscribe("net_flow", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const rows = Array.isArray(payload) ? payload : [payload];
    for (const raw of rows) {
      const parsed = parseNetFlowWsRow(raw);
      if (!parsed) continue;
      recordUwDelivery("net_flow");
      recordNetFlowForTicker(parsed.ticker, parsed.call, parsed.put, parsed.net);
    }
  });

  uwSocket.subscribe("option_trades", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    // Broad pre-filter at the LOWER (near-dated) floor — precise DTE-aware floor at persist.
    const prints = normalizeOptionTradesWsPayload(payload).filter((p) => p.premium >= FLOW_MIN_PREMIUM_FETCH_FLOOR);
    if (!prints.length) return;
    recordUwDelivery("option_trades");
    const now = Date.now();
    pushOptionTradeRows(prints);
    for (const print of prints) {
      const raw = optionTradePrintToFlowRaw(print);
      const flow = parseUwFlowAlert(raw);
      if (flow.premium < requiredMinPremium(dteFromExpiry(flow.expiry))) continue;
      const id = computeFlowAlertId(raw, flow);
      if (optionTradeDedup.seen(id, now)) continue;
      void persistAndPublishFlowAlert(raw, flow);
    }
  });

  uwSocket.subscribe("lit_trades", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const prints = normalizeLitTradesWsPayload(payload);
    if (!prints.length) return;
    recordUwDelivery("lit_trades");
    pushLitTradeRows(prints);
  });

  uwSocket.subscribe("price", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const ticks = normalizePriceWsPayload(payload);
    if (!ticks.length) return;
    recordUwDelivery("price");
    upsertPriceTicks(ticks);
  });

  uwSocket.subscribe("gex_strike_expiry", (payload) => {
    if (payload && typeof payload === "object" && "status" in (payload as Record<string, unknown>)) {
      return;
    }
    const rows = normalizeGexStrikeExpiryWsPayload(payload);
    if (!rows.length) return;
    recordUwDelivery("gex_strike_expiry");
    upsertGexStrikeExpiryRows(rows);
  });

  startUwLeaderRefresh();

  // Leadership reconcile: only the cluster leader holds the UW socket. Run once immediately so the
  // leader starts streaming without waiting a full interval, then every UW_RECONCILE_INTERVAL_MS
  // (well within the 25s lock TTL, so a standby fails over within one tick if the leader dies).
  void runUwReconcileTick();
  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      void runUwReconcileTick();
    }, UW_RECONCILE_INTERVAL_MS);
  }

  console.log(
    `[uw-socket] initialized — multiplex ${ALL_CHANNELS.join(", ")}`
  );
}

/**
 * One leadership-gated reconcile tick. The leader opens/maintains the multiplex socket, pings it,
 * and runs the stall watchdog. A standby stands down (releases any socket) and serves flow from
 * Postgres + the REST fallback until it wins the lock.
 */
async function runUwReconcileTick(): Promise<void> {
  const leader = await ensureUwLeadership();
  if (!leader) {
    uwSocket.standDown();
    return;
  }
  uwSocket.ensureConnected();
  uwSocket.heartbeat();
  // Off-hours: price channel still delivers but options channels go quiet —
  // use a wider stall window so expected AH silence doesn't trigger reconnects.
  const rth = inOptionsMarketHours();
  const stallMs = rth ? UW_SOCKET_STALL_MS : UW_SOCKET_STALL_OFFHOURS_MS;
  // Same widening for the "never delivered ANY message yet" first-connect grace —
  // without this, a freshly (re)connected socket that legitimately sees zero
  // traffic off-hours (nights, weekends) gets torn down every ~30s forever. See
  // UW_SOCKET_FIRST_MSG_GRACE_OFFHOURS_MS's own comment for the live incident.
  const firstMsgGraceMs = rth ? UW_SOCKET_FIRST_MSG_GRACE_MS : UW_SOCKET_FIRST_MSG_GRACE_OFFHOURS_MS;
  uwSocket.reconnectIfStalled(freshestUwMessageAt(), stallMs, Date.now(), firstMsgGraceMs);
  pruneIdleDynamicGexTickers();
}

/**
 * Graceful shutdown for the UW multiplex socket. Clears the heartbeat/stall
 * watchdog interval and closes the live multiplex connection (the manager sets
 * its own shutdown flag so it won't rejoin). Best-effort, idempotent, never
 * throws. Called on SIGTERM so the old container releases its UW slot at once.
 */
export function shutdownUwSocket(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  // Drop the cluster lead so a newly-booting replica can take over the UW socket immediately.
  releaseUwLead();
  uwSocket.shutdown();
}

/**
 * True only if the channel has delivered a message within `maxAgeMs`. A channel
 * can report "OPEN" (authenticated) while silently delivering nothing — callers
 * that depend on live data (e.g. flow ingest fallback) must check freshness, not
 * just connection status.
 */
export function isUwChannelFresh(channel: UwWsChannel, maxAgeMs = 120_000): boolean {
  const at = lastMessageAt[channel];
  return isWsUpdatedAtFresh(at, maxAgeMs);
}

export function getUwSocketHealth() {
  const now = Date.now();
  const channels = uwSocket.getChannelHealth();
  const authFailedChannels = (Object.entries(channels) as [UwWsChannel, (typeof channels)[UwWsChannel]][])
    .filter(([, row]) => row.auth_failed)
    .map(([ch]) => ch);

  const last_message_at: Record<string, number | null> = {};
  const last_message_age_ms: Record<string, number | null> = {};
  for (const ch of ALL_CHANNELS) {
    const at = lastMessageAt[ch] ?? null;
    last_message_at[ch] = at;
    last_message_age_ms[ch] = at != null ? wsUpdatedAtAgeMs(at, now) : null;
  }

  const clusterAt = effectiveFreshestUwMessageAt();
  const clusterAge = clusterAt != null ? wsUpdatedAtAgeMs(clusterAt, now) : null;

  return {
    configured: Boolean(UW_API_KEY),
    initialized: uwSocketInitialized,
    is_leader: uwIsLeader,
    cluster_last_message_at: clusterAt,
    cluster_last_message_age_ms: clusterAge,
    cluster_live: clusterAt != null && isWsUpdatedAtFresh(clusterAt, 120_000, now),
    auth_failed: authFailedChannels.length > 0,
    auth_failed_channels: authFailedChannels,
    // WS-21: live flow-source recovery state machine + the dead-letter queue stats.
    flow_source_health: flowSourceHealth.snapshot(),
    flow_dlq: deadLetterStats(),
    channels,
    last_message_at,
    last_message_age_ms,
    stores: {
      tide_updated_at: tideStore.updatedAt || null,
      dark_pool_updated_at: darkPoolStore.updatedAt || null,
      interval_flow_updated_at: intervalFlowStore.updatedAt || null,
      trading_halts_updated_at: tradingHaltsStore.updatedAt || null,
      net_flow_updated_at: netFlowStore.updatedAt || null,
      option_trades_updated_at: optionTradesStore.updatedAt || null,
      option_trades_buffered: optionTradesStore.rows.length,
      option_trades_total_received: optionTradesStore.total_received,
      lit_trades_updated_at: litTradesStore.updatedAt || null,
      lit_trades_buffered: litTradesStore.rows.length,
      lit_trades_total_received: litTradesStore.total_received,
      gex_strike_expiry_updated_at: gexStrikeExpiryByTicker.get("SPX")?.updatedAt || null,
      gex_strike_expiry_cells: gexStrikeExpiryByTicker.get("SPX")?.cells.size ?? 0,
      gex_strike_expiry_strikes: getGexStrikeExpiryLadder("SPX")?.ladder.size ?? 0,
      gex_strike_expiry_dynamic_tickers: dynamicGexTickers.size,
      gex_strike_expiry_active_tickers: [...gexStrikeExpiryByTicker.keys()],
      price_spx_updated_at: priceByTicker.get("SPX")?.updatedAt || null,
      price_spy_updated_at: priceByTicker.get("SPY")?.updatedAt || null,
      active_halts: Array.from(tradingHaltsStore.halts.values())
        .filter((h) => h.active)
        .map((h) => h.symbol),
    },
  };
}
