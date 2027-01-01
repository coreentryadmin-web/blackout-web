import { Pool, type PoolClient, type QueryResultRow } from "pg";
import { isTransientPgError } from "@/lib/db-transient";
import { resolveFlowTimes } from "@/lib/flow-timestamp";
// PR-N2: grading-methodology version tags (dependency-free leaf — safe to import here).
// db.ts stamps every grade write with the CURRENT tag and boot-backfills unstamped
// resolved rows with the LEGACY tag; analytics/display segment on the same constants.
import {
  GRADE_METHODOLOGY_CURRENT,
  GRADE_METHODOLOGY_LEGACY,
} from "@/features/nighthawk/lib/grade-methodology";

// Deliberately NOT importing rateLimiterEnvNumber from provider-rate-limiter-shared.ts here: that
// module's dynamic `import("@/lib/redis-pubsub")` drags `ioredis` (and `node:diagnostics_channel`)
// into any edge-runtime bundle that transitively imports db.ts, breaking `next build`. This is a
// trivial one-liner — inlined instead of shared.
function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

// AWS RDS has no shared pool per replica; each ECS task directly connects. PG_POOL_MAX is the
// per-task connection budget. N tasks × PG_POOL_MAX must fit within RDS max_connections (~NCONNMAX env).
// Overridable per deployment topology.
/**
 * Exported for unit testing — pure, no env/module-load-order dependence.
 * `reservedForOtherServices` (default 0, so an existing caller's result is unchanged) carves out
 * connections this process's own budget math should assume a SIBLING service already owns from
 * the SAME shared PgBouncer/RDS-Proxy backend budget — see the 2026-09-04 audit finding below.
 */
export function computeSafePgPoolMaxDefault(
  pgBouncerBackendBudget: number,
  replicaCount: number,
  reservedForOtherServices = 0
): number {
  const available = Math.max(1, pgBouncerBackendBudget - Math.max(0, reservedForOtherServices));
  return Math.max(1, Math.floor(available / Math.max(1, Math.floor(replicaCount))));
}

const REPLICA_COUNT_FOR_POOL = Math.max(1, Math.floor(envNumber("REPLICA_COUNT", 1)));
/**
 * Real autoscaling ceiling this service can run at — separate from REPLICA_COUNT_FOR_POOL, which
 * is only ever the steady-state FLOOR. Defaults to REPLICA_COUNT_FOR_POOL when unset, so a
 * deployment that never sets this keeps the exact prior behavior.
 *
 * WHY THIS EXISTS (2026-09-04 audit finding, live production). blackout-production-web's own
 * Application Auto Scaling target runs MinCapacity=8/MaxCapacity=12, but REPLICA_COUNT (the
 * env var this pool math read) was only ever the floor (8) — so this self-check stayed "safe"
 * right up to the exact moment autoscaling did what it is configured to do. Measured live:
 * RunningTaskCount for the web service routinely spikes to 9-10 during RTH, and each such blip
 * lines up with a burst of "Connection terminated due to connection timeout" (2740 events in one
 * 10-minute window, 2026-09-01) across every DB-touching subsystem. Set REPLICA_COUNT_MAX to the
 * service's real MaxCapacity to close this gap — clamped to never go below the floor.
 */
const REPLICA_COUNT_MAX_FOR_POOL = Math.max(
  REPLICA_COUNT_FOR_POOL,
  Math.floor(envNumber("REPLICA_COUNT_MAX", REPLICA_COUNT_FOR_POOL))
);
const PGBOUNCER_BACKEND_BUDGET = envNumber("PGBOUNCER_DEFAULT_POOL_SIZE", 20);
/**
 * Connections this process's own pool math should assume are ALREADY spoken for by sibling
 * services sharing the SAME PgBouncer/RDS-Proxy backend budget (e.g.
 * blackout-production-market-worker, which independently self-checks against the identical
 * PGBOUNCER_DEFAULT_POOL_SIZE with zero visibility into this service's own connections).
 * Defaults to 0 — preserves prior behavior exactly for any service that never sets this.
 *
 * WHY THIS EXISTS (2026-09-04 audit finding, live production). Two independently-deployed ECS
 * services each self-checked ONLY their own env vars and each passed in isolation (web:
 * 8×2=16, market-worker: 1×4=4), yet together they already consumed the FULL shared budget
 * (16+4=20=PGBOUNCER_DEFAULT_POOL_SIZE) with zero headroom for anything else. Neither
 * self-check had any way to know the other service existed. Set this on each service to the
 * connection count its siblings are known to consume, so the shared budget is never
 * oversubscribed even when every service's own self-check reports clean.
 */
const PGBOUNCER_RESERVED_FOR_OTHER_SERVICES = Math.max(
  0,
  envNumber("PGBOUNCER_RESERVED_FOR_OTHER_SERVICES", 0)
);
const SAFE_PG_POOL_MAX_DEFAULT = computeSafePgPoolMaxDefault(
  PGBOUNCER_BACKEND_BUDGET,
  REPLICA_COUNT_MAX_FOR_POOL,
  PGBOUNCER_RESERVED_FOR_OTHER_SERVICES
);

let pool: Pool | null = null;
let poolInit: Promise<Pool> | null = null;
let activeMode: "private" | "public" | "unknown" = "unknown";

/** A pg executor — the pool or a checked-out client (lets callers thread a real txn). */
export type Db = Pool | PoolClient;

export function dbConfigured(): boolean {
  return Boolean(
    process.env.DATABASE_URL?.trim() || process.env.DATABASE_PUBLIC_URL?.trim()
  );
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

/** Stateful engines require Postgres in production — no per-instance memory fallbacks. */
export function requireDatabaseInProduction(): Response | null {
  if (isProductionRuntime() && !dbConfigured()) {
    return new Response(
      JSON.stringify({
        error: "Database required",
        detail: "Set DATABASE_URL in production — play/lotto state cannot run in memory.",
      }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }
  return null;
}

export function databaseConnectionMode(): "private" | "public" | "unknown" {
  return activeMode;
}

function poolSsl(connectionString: string): false | { rejectUnauthorized: boolean } {
  if (process.env.DATABASE_SSL === "0") return false;
  if (connectionString.includes("localhost") || connectionString.includes("127.0.0.1")) return false;
  // Production (RDS Proxy): set DATABASE_SSL_STRICT=1 (or true) in Secrets Manager so the AWS CA
  // is verified. Unset/0 keeps rejectUnauthorized:false (legacy) — MITM risk if the path is
  // compromised. See docs/ops/AWS-SECRETS-MANIFEST.md.
  // Accept 1/true/yes — prod previously had STRICT=true which the ==="1" check silently ignored.
  const strict = /^(1|true|yes)$/i.test(process.env.DATABASE_SSL_STRICT?.trim() ?? "");
  return { rejectUnauthorized: strict };
}

/** True when the connection string targets a proxy/pooler (not direct Postgres). */
function connectionViaPooler(connectionString: string): boolean {
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return (
      host.includes("pgbouncer") ||
      host.includes("pooler") ||
      host.includes("-pool.") ||
      // AWS RDS Proxy: {name}.proxy-{id}.{region}.rds.amazonaws.com
      host.includes(".proxy-")
    );
  } catch {
    return false;
  }
}

function connectionCandidates(): Array<{ url: string; mode: "private" | "public" }> {
  const privateUrl = process.env.DATABASE_URL?.trim();
  const publicUrl = process.env.DATABASE_PUBLIC_URL?.trim();
  const isBuild = process.env.NEXT_PHASE === "phase-production-build";

  if (isBuild && publicUrl) return [{ url: publicUrl, mode: "public" }];

  const out: Array<{ url: string; mode: "private" | "public" }> = [];
  if (privateUrl) out.push({ url: privateUrl, mode: "private" });
  if (publicUrl && publicUrl !== privateUrl) {
    out.push({ url: publicUrl, mode: "public" });
  }
  return out;
}

async function createPool(): Promise<Pool> {
  const candidates = connectionCandidates();
  if (!candidates.length) throw new Error("DATABASE_URL not set");

  let lastError: unknown;
  for (const candidate of candidates) {
    const test = new Pool({
      connectionString: candidate.url,
      max: 1,
      ssl: poolSsl(candidate.url),
      connectionTimeoutMillis: 10_000,
    });
    // Swallow any idle-client 'error' from this short-lived probe pool — without a listener a
    // transient network blip mid-probe would escalate to an unhandled 'error' and crash. The
    // catch below still handles real connect failures (the awaited query rejects).
    test.on("error", () => undefined);
    try {
      await test.query("SELECT 1");
      await test.end();

      activeMode = candidate.mode;
      if (candidate.mode === "public") {
        console.warn(
          "[db] Private Postgres DNS failed — using DATABASE_PUBLIC_URL. " +
            "Switch blackout-web to ECS runtime for private networking via VPC."
        );
      }

      // PgBouncer sits in front of Postgres on RDS. It handles real connection pooling.
      // Default is computed from the documented PgBouncer backend budget divided across replicas
      // (SAFE_PG_POOL_MAX_DEFAULT, see top of file) rather than a flat guess — set PG_POOL_MAX to
      // override explicitly. statement_timeout (server-enforced) + query_timeout (driver-enforced)
      // bound EVERY runtime query so a single blocked/slow query can't pin a pooled connection
      // forever — without that, N unbounded queries would exhaust the pool and stall the replica.
      // Override via PG_STATEMENT_TIMEOUT_MS — keep it above the slowest legit query (heavy
      // flow_alerts JSONB scans).
      const statementTimeoutMs = parseInt(process.env.PG_STATEMENT_TIMEOUT_MS ?? "30000", 10);
      const explicitPoolMax = process.env.PG_POOL_MAX
        ? parseInt(process.env.PG_POOL_MAX, 10)
        : null;
      const poolMax =
        explicitPoolMax != null && Number.isFinite(explicitPoolMax) && explicitPoolMax > 0
          ? explicitPoolMax
          : SAFE_PG_POOL_MAX_DEFAULT;
      // An explicit override can still oversubscribe the pooler (e.g. production ran
      // PG_POOL_MAX=15 x 5 replicas = 75 against a 20-backend budget) — we don't silently clobber
      // an operator's explicit setting, but this makes the risk visible instead of invisible.
      if (poolMax * REPLICA_COUNT_FOR_POOL > PGBOUNCER_BACKEND_BUDGET) {
        console.warn(
          `[db] PG_POOL_MAX=${poolMax} x REPLICA_COUNT=${REPLICA_COUNT_FOR_POOL} = ` +
            `${poolMax * REPLICA_COUNT_FOR_POOL} exceeds the PgBouncer backend budget ` +
            `(PGBOUNCER_DEFAULT_POOL_SIZE=${PGBOUNCER_BACKEND_BUDGET}). Cluster-wide Postgres ` +
            `connection oversubscription risk — lower PG_POOL_MAX or raise PgBouncer's pool size.`
        );
      }
      // Same check at this service's real autoscaling CEILING (REPLICA_COUNT_MAX, not the floor)
      // plus whatever a sibling service is known to already consume — a check that only ever
      // looks at the steady-state floor stays "safe" right up until autoscaling does what it's
      // configured to do (2026-09-04 audit finding: web's own ASG runs 8-12 replicas, and the
      // 8-replica floor alone already summed to 100% of the shared budget with market-worker).
      // A no-op (identical to the check above) until REPLICA_COUNT_MAX / PGBOUNCER_RESERVED_FOR_
      // OTHER_SERVICES are actually set, so this changes no behavior on its own.
      const worstCaseDemand =
        poolMax * REPLICA_COUNT_MAX_FOR_POOL + PGBOUNCER_RESERVED_FOR_OTHER_SERVICES;
      if (worstCaseDemand > PGBOUNCER_BACKEND_BUDGET) {
        console.warn(
          `[db] At this service's autoscaling ceiling, PG_POOL_MAX=${poolMax} x ` +
            `REPLICA_COUNT_MAX=${REPLICA_COUNT_MAX_FOR_POOL} + reserved-for-other-services=` +
            `${PGBOUNCER_RESERVED_FOR_OTHER_SERVICES} = ${worstCaseDemand} would exceed the ` +
            `PgBouncer backend budget (PGBOUNCER_DEFAULT_POOL_SIZE=${PGBOUNCER_BACKEND_BUDGET}). ` +
            `A routine scale-out event (rolling deploy overlap, autoscale trigger) can oversubscribe ` +
            `the shared pooler even though the steady-state check above is clean.`
        );
      }
      const viaPooler = connectionViaPooler(candidate.url);
      const livePool = new Pool({
        connectionString: candidate.url,
        max: poolMax,
        // Keep warm connections around (was 30s). Every reconnect is a fresh TCP + TLS + auth
        // handshake over the private network, and on 2026-12-23 the web tier was opening
        // ~1–4K new Postgres connections an hour while holding only a handful — each one another
        // chance to hit the connect timeout below ("Connection terminated due to connection
        // timeout", ~15K times that day). Postgres has 100 slots and the cluster uses ~13.
        idleTimeoutMillis: envNumber("PG_IDLE_TIMEOUT_MS", 300_000),
        keepAlive: true,
        keepAliveInitialDelayMillis: 10_000,
        ssl: poolSsl(candidate.url),
        // The handshake is timed in-process, so a busy event loop (heavy GEX builds on the same
        // thread) counts against it even when Postgres answered promptly. 30s rides out those stalls.
        connectionTimeoutMillis: envNumber("PG_CONNECT_TIMEOUT_MS", 30_000),
        // PgBouncer rejects statement_timeout as a startup parameter — use driver query_timeout only.
        ...(viaPooler || statementTimeoutMs <= 0
          ? {}
          : { statement_timeout: statementTimeoutMs }),
        query_timeout:
          statementTimeoutMs > 0 ? statementTimeoutMs + 5_000 : undefined,
      });
      // CRITICAL: ECS drops idle private-network connections; node-postgres surfaces that
      // as an 'error' event on the pool's idle clients. With NO listener, Node escalates it to
      // an unhandled 'error' and CRASHES the entire replica. Swallow + log — the pool
      // transparently re-establishes on the next query. Mirrors the Redis fix in make-redis.ts.
      livePool.on("error", (err) => {
        console.warn(
          "[db] idle pool client error (recovered, pool will reconnect):",
          err instanceof Error ? err.message : err
        );
      });
      return livePool;
    } catch (error) {
      lastError = error;
      await test.end().catch(() => undefined);
      console.warn(
        `[db] ${candidate.mode} connect failed:`,
        error instanceof Error ? error.message : error
      );
    }
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(message || "Database connection failed");
}

async function getPool(): Promise<Pool> {
  if (pool) return pool;
  if (!poolInit) {
    poolInit = createPool().then((p) => {
      pool = p;
      return p;
    });
  }
  return poolInit;
}

/**
 * CRITICAL, same failure class as `livePool.on("error", ...)` above but a DIFFERENT gap it does
 * NOT cover: that pool-level listener only fires for IDLE clients — pg-pool's `_acquireClient`
 * explicitly REMOVES a client's error listener for the whole time it is checked out via
 * `pool.connect()` (re-added only on `.release()`). node-postgres's own Client, on an unexpected
 * connection drop, does two things UNCONDITIONALLY and independently: (1) rejects whatever query
 * is currently in flight (`_errorAllQueries` — this is what a surrounding try/catch around
 * `await client.query(...)` catches), and (2) ALSO emits a raw 'error' event on the client object
 * itself (`_handleErrorEvent` -> `this.emit('error', err)`), regardless of whether (1) had
 * anything to reject — e.g. if the drop happens between two statements in a held transaction, or
 * during a long-held session-advisory-lock window, with no query in flight at all. With no
 * listener for that event, Node's EventEmitter throws it as an uncaught exception — this is the
 * exact live-CloudWatch `uncaughtException: [Error: Connection terminated unexpectedly]` (2026-09
 * audit finding) that surfaced despite every checked-out-client query in this file already being
 * wrapped in try/catch: the try/catch only ever sees effect (1); effect (2) fires unconditionally
 * on a code path no try/catch can reach, because it isn't a rejected promise at all.
 * Call this immediately after every `pool.connect()` in this file — mirrors the pool-level
 * swallow+log pattern above, scoped to the one client that pattern doesn't reach.
 *
 * Exported for unit testing — real EventEmitter behavior (an 'error' event with zero listeners
 * throws), no DB/env/module-load-order dependence, same rationale as computeSafePgPoolMaxDefault.
 *
 * BUG FIX (2026-09-20, live CloudWatch: `MaxListenersExceededWarning: ... 11 error listeners
 * added to [Client]`): pg-pool recycles idle Client OBJECTS across checkouts — `pool.connect()`
 * does not construct a fresh Client each call, it hands back the same physical client from the
 * idle set. Every call site above wraps its OWN `pool.connect()` in `guardCheckedOutClient`, so
 * across the life of the process the SAME recycled client accumulates one MORE 'error' listener
 * every time it happens to be the one checked out — unbounded growth, not a one-time cost. A
 * marker on the client itself makes the guard idempotent per physical client: the first checkout
 * installs the listener, every later checkout of that same object is a no-op.
 */
const CHECKED_OUT_CLIENT_GUARD = Symbol.for("blackout.db.checkedOutClientGuard");

export function guardCheckedOutClient<T extends PoolClient>(client: T): T {
  const marked = client as T & { [CHECKED_OUT_CLIENT_GUARD]?: boolean };
  if (marked[CHECKED_OUT_CLIENT_GUARD]) return client;
  marked[CHECKED_OUT_CLIENT_GUARD] = true;
  client.on("error", (err) => {
    console.warn(
      "[db] checked-out client error (the in-flight query's own try/catch already handles the " +
        "rejection this same drop causes; this listener exists only so the client's separate, " +
        "unconditional 'error' event doesn't also escape as an uncaught exception):",
      err instanceof Error ? err.message : err
    );
  });
  return client;
}

let schemaReady: Promise<void> | null = null;

const MIGRATION_LOCK_ID = 42;

async function runMigrations(): Promise<void> {
  const realPool = await getPool();
  // Two-pass bootstrap. Statements here have accreted out of order over time: several ALTER /
  // CREATE INDEX statements reference a table whose CREATE TABLE appears further down. Against
  // an existing database that is harmless (the table is already there), but against a FRESH
  // database the first such statement throws `undefined_table` and aborts the whole run, leaving
  // every table after it uncreated. Pass 1 tolerates ONLY missing-relation / missing-column
  // errors so every CREATE TABLE gets to run; pass 2 re-runs the whole (idempotent — this runs
  // on every cold start already) body strictly, so any real error still surfaces.
  let tolerantPass = true;
  const TOLERATED_BOOTSTRAP_CODES = new Set(["42P01", "42703"]);
  const p = {
    query: (async (...args: unknown[]) => {
      try {
        return await (realPool.query as (...a: unknown[]) => Promise<unknown>)(...args);
      } catch (e) {
        const code = (e as { code?: string } | null)?.code;
        if (tolerantPass && code && TOLERATED_BOOTSTRAP_CODES.has(code)) {
          return { rows: [], rowCount: 0 };
        }
        throw e;
      }
    }) as Pool["query"],
  };
  // Hold the migration advisory lock on ONE dedicated connection for the whole run.
  // Session-level locks acquired via pool.query() land on a random pooled connection
  // and unlock on another — leaking the lock and failing to serialize concurrent
  // cold-start instances. A dedicated client keeps acquire + hold + release on one session.
  const lockClient = guardCheckedOutClient(await realPool.connect());
  try {
    // Statement timeout bounds the lock wait if a crashed instance still holds it.
    await lockClient.query(`SET statement_timeout = '30000'`);
    await lockClient.query(`SELECT pg_advisory_lock($1)`, [MIGRATION_LOCK_ID]);
    await lockClient.query(`RESET statement_timeout`);
  for (const pass of [1, 2] as const) {
    tolerantPass = pass === 1;
  await p.query(`
    CREATE TABLE IF NOT EXISTS flow_alerts (
      id BIGSERIAL PRIMARY KEY,
      alert_id TEXT UNIQUE,
      ticker TEXT,
      strike NUMERIC,
      expiry DATE,
      option_type TEXT,
      total_premium NUMERIC,
      score NUMERIC DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'unusual_whales',
      created_at TIMESTAMPTZ,
      inserted_at TIMESTAMPTZ DEFAULT NOW(),
      raw_payload JSONB
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_flow_alerts_created_at
    ON flow_alerts(created_at DESC);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_flow_alerts_ticker
    ON flow_alerts(ticker);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_flow_alerts_ticker_created
    ON flow_alerts(ticker, created_at DESC NULLS LAST);
  `);
  // Supports fetchRecentFlows ORDER BY COALESCE(total_premium, 0) DESC NULLS LAST.
  // Recreate when NULLS LAST was missing on an older deploy (IF NOT EXISTS is a no-op otherwise).
  await p.query(`DROP INDEX IF EXISTS idx_flow_alerts_recency_premium`);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_flow_alerts_recency_premium
    ON flow_alerts(
      (COALESCE(created_at, inserted_at)) DESC NULLS LAST,
      (COALESCE(total_premium, 0)) DESC NULLS LAST
    );
  `);
  // Supports fetchRecentFlows ORDER BY COALESCE(created_at, inserted_at) DESC NULLS LAST
  // (the "recent" tape sort). Separate from recency_premium so PG can pick the cheapest
  // single-column scan for this path (avoid multi-column sort that ignores premium col).
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_flow_alerts_event_at_recency
    ON flow_alerts((COALESCE(created_at, inserted_at)) DESC NULLS LAST);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS platform_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  /* zerodte_scan_rejections.counterfactual_json was only ever added lazily by skip-grading.ts at
   * grade time; on a FRESH database every rejection read errors ("column does not exist") until the
   * first 4 PM grade. Add it at boot too (idempotent, same column definition). Guarded: the table is
   * itself created lazily elsewhere, so a fresh DB may not have it yet. */
  await p.query(`
    DO $$ BEGIN
      IF to_regclass('public.zerodte_scan_rejections') IS NOT NULL THEN
        ALTER TABLE zerodte_scan_rejections ADD COLUMN IF NOT EXISTS counterfactual_json JSONB;
      END IF;
    END $$;
  `);
  /* Night Hawk Runner Hunt: flow-flagged $1–$3 0DTE contracts, graded by real same-day peak.
   * See src/lib/nighthawk/runner-hunt.ts. One row per contract per session (UNIQUE). */
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_runner_alerts (
      id BIGSERIAL PRIMARY KEY,
      session_date DATE NOT NULL,
      occ TEXT NOT NULL,
      underlying TEXT NOT NULL,
      side TEXT NOT NULL,
      strike NUMERIC NOT NULL,
      entry_price NUMERIC NOT NULL,
      flow_premium NUMERIC NOT NULL,
      prints INTEGER NOT NULL,
      otm_pct NUMERIC,
      alerted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_price NUMERIC,
      peak_price NUMERIC,
      peak_at TIMESTAMPTZ,
      graded BOOLEAN NOT NULL DEFAULT FALSE,
      graded_at TIMESTAMPTZ,
      UNIQUE (session_date, occ)
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_runner_alerts_session ON nighthawk_runner_alerts (session_date DESC);
  `);
  /* Runner Hunt → Discord once-only claims (alert / 3x / $10), set by runner-hunt.ts. */
  await p.query(`
    ALTER TABLE nighthawk_runner_alerts
      ADD COLUMN IF NOT EXISTS discord_alert_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS discord_3x_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS discord_10_at TIMESTAMPTZ;
  `);
  /* platform_meta: shared KV (key TEXT PK, value TEXT, updated_at). See platform-meta-keys.ts */
  await p.query(`
    CREATE TABLE IF NOT EXISTS spx_signal_log (
      id BIGSERIAL PRIMARY KEY,
      signal_key TEXT NOT NULL,
      action TEXT NOT NULL,
      bias TEXT NOT NULL,
      score INT NOT NULL,
      confidence INT NOT NULL,
      price NUMERIC,
      entry NUMERIC,
      stop NUMERIC,
      target NUMERIC,
      headline TEXT NOT NULL,
      factors JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_signal_log_created_at
    ON spx_signal_log(created_at DESC);
  `);
  // Dedup + unique index in one transaction with a table lock so concurrent
  // inserts from api-telemetry-persist cannot sneak in between the DELETE and
  // CREATE UNIQUE INDEX and re-introduce duplicates.
  const client = guardCheckedOutClient(await realPool.connect());
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE spx_signal_log IN SHARE ROW EXCLUSIVE MODE");
    await client.query(`
      DELETE FROM spx_signal_log a
      USING spx_signal_log b
      WHERE a.id > b.id AND a.signal_key = b.signal_key;
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_spx_signal_log_signal_key
      ON spx_signal_log(signal_key);
    `);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  await p.query(`
    CREATE TABLE IF NOT EXISTS spx_open_play (
      id BIGSERIAL PRIMARY KEY,
      session_date DATE NOT NULL,
      direction TEXT NOT NULL,
      entry_price NUMERIC NOT NULL,
      stop NUMERIC,
      target NUMERIC,
      grade TEXT NOT NULL,
      headline TEXT NOT NULL,
      trim_done BOOLEAN DEFAULT FALSE,
      mfe_pts NUMERIC DEFAULT 0,
      mae_pts NUMERIC DEFAULT 0,
      opened_at TIMESTAMPTZ NOT NULL,
      closed_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'open'
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_open_play_session_status
    ON spx_open_play(session_date, status);
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_spx_open_play_one_open_per_session
    ON spx_open_play(session_date) WHERE status = 'open';
  `);
  await p.query(`
    ALTER TABLE spx_open_play
    ADD COLUMN IF NOT EXISTS option_strike NUMERIC,
    ADD COLUMN IF NOT EXISTS option_type TEXT,
    ADD COLUMN IF NOT EXISTS option_label TEXT,
    ADD COLUMN IF NOT EXISTS option_premium TEXT,
    ADD COLUMN IF NOT EXISTS entry_score INT;
  `);
  await p.query(`
    ALTER TABLE spx_open_play
    ADD COLUMN IF NOT EXISTS playbook_id TEXT;
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS spx_play_outcomes (
      id BIGSERIAL PRIMARY KEY,
      open_play_id BIGINT NOT NULL,
      session_date DATE NOT NULL,
      direction TEXT NOT NULL,
      entry_path TEXT NOT NULL,
      grade TEXT NOT NULL,
      score INT NOT NULL,
      confidence INT NOT NULL,
      entry_price NUMERIC NOT NULL,
      exit_price NUMERIC,
      stop NUMERIC,
      target NUMERIC,
      mfe_pts NUMERIC DEFAULT 0,
      mae_pts NUMERIC DEFAULT 0,
      trim_done BOOLEAN DEFAULT FALSE,
      pnl_pts NUMERIC,
      outcome TEXT NOT NULL DEFAULT 'open',
      exit_action TEXT,
      headline TEXT NOT NULL,
      factors JSONB,
      confirmations JSONB,
      mtf JSONB,
      claude JSONB,
      option_ticket JSONB,
      opened_at TIMESTAMPTZ NOT NULL,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_play_outcomes_open_play
    ON spx_play_outcomes(open_play_id);
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_spx_play_outcomes_one_open
    ON spx_play_outcomes(open_play_id) WHERE outcome = 'open';
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_play_outcomes_closed
    ON spx_play_outcomes(closed_at DESC) WHERE outcome <> 'open';
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_play_outcomes_entry_path
    ON spx_play_outcomes(entry_path, outcome);
  `);
  // Context-at-entry (decision doc C-2), mirrored from zerodte_setup_log: day-open
  // VIX + SPY session bias + ET stamp captured by the outcome writer at entry.
  // Placed AFTER the CREATE TABLE above (unlike the playbook_id ALTERs) so a fresh
  // bootstrap can't ALTER a table that doesn't exist yet.
  await p.query(`
    ALTER TABLE spx_play_outcomes
    ADD COLUMN IF NOT EXISTS entry_context JSONB;
  `);
  // Moved here from before the CREATE TABLE: on a fresh database those ALTERs ran against a
  // table that didn't exist yet, threw, and aborted ensureSchema() for every table after them.
  await p.query(`
    ALTER TABLE spx_play_outcomes
    ADD COLUMN IF NOT EXISTS playbook_id TEXT;
  `);
  await p.query(`
    ALTER TABLE spx_play_outcomes
    ADD COLUMN IF NOT EXISTS playbook_instance_id TEXT;
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_play_outcomes_playbook
    ON spx_play_outcomes(playbook_id, outcome);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_spx_play_outcomes_playbook_instance
    ON spx_play_outcomes(playbook_instance_id)
    WHERE playbook_instance_id IS NOT NULL;
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS lotto_plays (
      id BIGSERIAL PRIMARY KEY,
      session_date DATE NOT NULL,
      pick_index INT NOT NULL DEFAULT 1,
      is_reversal BOOLEAN DEFAULT FALSE,
      phase TEXT NOT NULL,
      direction TEXT NOT NULL,
      strike NUMERIC NOT NULL,
      contract_label TEXT NOT NULL,
      entry_zone NUMERIC,
      target_price NUMERIC,
      target_pts NUMERIC,
      invalidation_level NUMERIC,
      catalyst_summary TEXT,
      catalysts JSONB,
      confidence INT,
      headline TEXT,
      thesis TEXT,
      entry_price NUMERIC,
      exit_price NUMERIC,
      outcome TEXT,
      picked_at TIMESTAMPTZ,
      buy_at TIMESTAMPTZ,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_lotto_plays_session_pick
    ON lotto_plays(session_date, pick_index);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS largo_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_largo_sessions_user
    ON largo_sessions(user_id, updated_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS largo_messages (
      id BIGSERIAL PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES largo_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      content TEXT NOT NULL,
      tools_used JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_largo_messages_session
    ON largo_messages(session_id, created_at ASC);
  `);
  /**
   * SOCIAL PUBLISHING TOKENS — one row per platform account.
   *
   * WHY THE DATABASE AND NOT AN ENV VAR. A TikTok access token lives ~24 hours; the refresh token
   * that mints the next one lives ~365 days and CHANGES on every refresh. An env var cannot be
   * rewritten by the process that discovers the new value, so a cron reading TIKTOK_ACCESS_TOKEN
   * from the environment works on day one and fails silently every day after — which is precisely
   * the failure mode the rest of this session has been about: a real capability with a broken path
   * to the layer that needs it.
   *
   * `expires_at` is stored rather than a TTL so a caller can decide to refresh EARLY. Refreshing
   * only on a 401 means the first request after expiry always fails, and on a scheduled post that
   * failure is the whole run.
   */
  await p.query(`
    CREATE TABLE IF NOT EXISTS social_tokens (
      platform TEXT NOT NULL,
      account_id TEXT NOT NULL,
      access_token TEXT NOT NULL,
      refresh_token TEXT,
      /** Absolute expiry of access_token. Refresh BEFORE this, never after a 401. */
      expires_at TIMESTAMPTZ,
      /** Absolute expiry of refresh_token — past this, a human must re-authorise. */
      refresh_expires_at TIMESTAMPTZ,
      scopes TEXT,
      display_name TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (platform, account_id)
    );
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_editions (
      id BIGSERIAL PRIMARY KEY,
      edition_for DATE NOT NULL UNIQUE,
      session_date DATE NOT NULL,
      published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      recap_headline TEXT,
      recap_summary TEXT,
      market_recap JSONB NOT NULL DEFAULT '{}'::jsonb,
      plays JSONB NOT NULL DEFAULT '[]'::jsonb,
      meta JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nighthawk_editions_published
    ON nighthawk_editions(published_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_play_outcomes (
      id BIGSERIAL PRIMARY KEY,
      edition_for DATE NOT NULL,
      ticker VARCHAR(16) NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('LONG', 'SHORT')),
      conviction TEXT NOT NULL,
      entry_range_low NUMERIC,
      entry_range_high NUMERIC,
      target NUMERIC,
      stop NUMERIC,
      score INT,
      sector TEXT,
      next_day_open NUMERIC,
      next_day_close NUMERIC,
      session_high NUMERIC,
      session_low NUMERIC,
      hit_target BOOLEAN DEFAULT FALSE,
      hit_stop BOOLEAN DEFAULT FALSE,
      outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('target', 'stop', 'open', 'ambiguous', 'pending')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (edition_for, ticker)
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nighthawk_play_outcomes_pending
    ON nighthawk_play_outcomes(edition_for DESC) WHERE outcome = 'pending';
  `);
  // 'unfilled' outcome (grading-honesty fix): re-issue the CHECK so pre-existing prod
  // tables accept it. DROP+ADD as a pair is idempotent across boots.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes DROP CONSTRAINT IF EXISTS nighthawk_play_outcomes_outcome_check;
  `);
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD CONSTRAINT nighthawk_play_outcomes_outcome_check
    CHECK (outcome IN ('target', 'stop', 'open', 'ambiguous', 'pending', 'unfilled'));
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nighthawk_play_outcomes_resolved
    ON nighthawk_play_outcomes(edition_for DESC) WHERE outcome <> 'pending';
  `);
  // PR-N4 (docs/audit/NIGHTHAWK-OVERNIGHT-DECISION.md §3.5 / C-2): publish-time decision
  // context, pinned per play at edition publish — what the builder actually saw (spot,
  // band-vs-spot geometry, regime/breadth, catalyst flags, score components). Mirrors the
  // 0DTE entry_context idiom (zerodte_setup_log below): additive JSONB, COALESCE
  // first-write-wins in the upsert so a force-rebuild refresh can never overwrite the
  // original publish-time pin. Idempotent ALTER so existing prod tables pick it up.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS publish_context JSONB;
  `);
  // PR-N4: the 9:15 ET morning-confirm verdict, persisted per play (previously Redis-only,
  // 24h TTL — verdict history evaporated daily, so confirm-vs-outcome calibration was
  // impossible; decision doc N-7). COALESCE first-write-wins like publish_context: the
  // FIRST verdict of the session is the calibration datum, a forced re-run never rewrites it.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS morning_verdict JSONB;
  `);
  // PR-N4: the INVALIDATED pull latch — one-way (SET-only, same latch discipline as the
  // 0DTE status latch, #326): an INVALIDATED play is presented as PULLED on the member
  // surface for the rest of its session and its grade becomes counterfactual-only (never
  // counted in the headline record). A later re-run that computes a softer verdict can
  // never un-pull (pulled = pulled OR new, reason/at COALESCE-pinned).
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS pulled BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS pulled_reason TEXT;
  `);
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS pulled_at TIMESTAMPTZ;
  `);
  // PR-N2 (decision doc §2.1/N-2, methodology blend): which resolveOutcome rule set graded
  // this row. Every grade write through updateNighthawkPlayOutcome stamps the CURRENT tag;
  // the legacy regrade path (regradeLegacyNighthawkOutcome below) promotes old rows after
  // re-verifying them under current rules. Analytics segments on this column and NEVER
  // aggregates the two segments into one win rate.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS grade_methodology TEXT;
  `);
  // PR-N2: the pre-regrade grade, preserved verbatim when a legacy row is re-graded under
  // current rules — history is quarantined, never destroyed (§3.5: both must stay visible).
  // COALESCE first-write-wins in the regrade UPDATE, same pinning discipline as
  // publish_context/morning_verdict above.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS legacy_grade JSONB;
  `);
  // PR-N10 (the Debrief): the automated end-of-session post-mortem pinned per play by
  // the outcomes cron AFTER grading (features/nighthawk/lib/debrief.ts — fill quality,
  // MFE/MAE from the fill edge, thesis scorecard, one failure-mode tag). COALESCE
  // first-write-wins in pinNighthawkPlayDebrief below, same pinning discipline as
  // publish_context/morning_verdict: the debrief written against the grading-time bars
  // is the datum; a later pass never rewrites it. Idempotent ALTER.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS debrief JSONB;
  `);
  // Step-6b: the banger scale-out grade blob {scale_out_realized_mult, hold_mult, ungradeable}
  // (banger-scale-out-grade.ts), pinned FIRST-WRITE-WINS by the expiry-gated banger grading pass once
  // the option's full forward window exists. Additive, nullable — non-banger rows stay NULL forever;
  // this is what the nighthawk-side scale-out calibration reader graduates the live managed exit on.
  // Idempotent ALTER (same discipline as debrief/publish_context above).
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS scale_out_grade JSONB;
  `);
  // Legacy Chief Trade Alert Bot live state — trims, scale-out latch, peak/trough, closed flag.
  // JSONB so the live-sync cron can persist management state without a wide ALTER per field.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS discord_live_state JSONB;
  `);
  // Night Hawk Legacy Signal Intelligence Phase 1.7: the OPTION-PREMIUM MFE/MAE observed by
  // the live Chief Trade Alert Bot (discord_live_state.peak_premium/trough_premium) relative
  // to entry_premium, computed and written every time resolveOutcome grades a row
  // (play-outcomes.ts's premiumExcursionFromLiveState). ADDITIVE and non-authoritative: it
  // never feeds hit_target/hit_stop/outcome above, which stay purely stock-price-based, same
  // as before this column existed — a distinct-basis measurement, not a replacement grade
  // (docs/audit/OUTCOME-GRADING-SPEC.md's "intentionally different views" discipline). Direct
  // overwrite on every grade write (no COALESCE pin) — it reflects the premium excursion AS OF
  // THE MOST RECENT grading pass, not a lifetime-final claim, since discord_live_state can keep
  // updating on later live-sync polls after this row's stock-based outcome already resolved.
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS premium_mfe_pct NUMERIC;
  `);
  await p.query(`
    ALTER TABLE nighthawk_play_outcomes ADD COLUMN IF NOT EXISTS premium_mae_pct NUMERIC;
  `);
  // PR-N2 boot backfill: a resolved row with no methodology stamp was, by construction,
  // graded before stamping existed (every post-PR-N2 grade write stamps at write time), so
  // its provenance is unprovable from the row — tag it LEGACY. Deliberately conservative:
  // the 12 rows the PR-N1 stuck-outcome repair graded under current rules land here too,
  // because "probably current" is not a record-keeping standard; the admin legacy regrade
  // re-runs them under current rules (idempotent — same persisted bars in, same grade out)
  // and promotes them with the old grade pinned in legacy_grade. Idempotent per boot: only
  // NULL-stamp resolved rows match, and after one pass none remain NULL.
  await p.query(`
    UPDATE nighthawk_play_outcomes
    SET grade_methodology = '${GRADE_METHODOLOGY_LEGACY}'
    WHERE outcome <> 'pending' AND grade_methodology IS NULL;
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_jobs (
      id BIGSERIAL PRIMARY KEY,
      edition_for DATE NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      current_stage TEXT,
      context_json JSONB,
      candidates_json JSONB,
      scored_json JSONB,
      error TEXT,
      started_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );
  `);
  await p.query(`
    ALTER TABLE nighthawk_jobs ADD COLUMN IF NOT EXISTS synthesis_json JSONB;
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nighthawk_jobs_status
    ON nighthawk_jobs(status, updated_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_dossiers_staging (
      id BIGSERIAL PRIMARY KEY,
      edition_for DATE NOT NULL,
      ticker TEXT NOT NULL,
      dossier_json JSONB NOT NULL,
      scored_json JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (edition_for, ticker)
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nighthawk_dossiers_staging_edition
    ON nighthawk_dossiers_staging(edition_for);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS nighthawk_job_log (
      id BIGSERIAL PRIMARY KEY,
      edition_for DATE NOT NULL,
      level TEXT NOT NULL,
      stage TEXT,
      message TEXT NOT NULL,
      meta_json JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_nh_job_log_edition
    ON nighthawk_job_log(edition_for, created_at DESC);
  `);
  // 0DTE Command scanner ledger — every qualifying setup the always-on scan flags,
  // one row per ticker per session (upserted as the tape evolves), graded against
  // the session close so the board's discovery hit-rate is measurable, not vibes.
  await p.query(`
    CREATE TABLE IF NOT EXISTS zerodte_setup_log (
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      direction TEXT NOT NULL,
      top_strike NUMERIC,
      expiry DATE,
      score INT NOT NULL,
      score_max INT NOT NULL,
      dossier_score INT,
      conviction TEXT,
      gross_premium NUMERIC,
      spike BOOLEAN NOT NULL DEFAULT FALSE,
      underlying_at_flag NUMERIC,
      underlying_latest NUMERIC,
      flags_json JSONB,
      first_flagged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      close_price NUMERIC,
      move_pct NUMERIC,
      direction_hit BOOLEAN,
      graded_at TIMESTAMPTZ,
      PRIMARY KEY (session_date, ticker)
    );
  `);
  // Contract-plan columns (added after first ship) — idempotent ALTERs so existing
  // prod tables pick them up on the next schema pass.
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS entry_premium NUMERIC;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS flow_avg_fill NUMERIC;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS plan_json JSONB;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS plan_outcome TEXT;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS plan_pnl_pct NUMERIC;
  `);
  // Live play lifecycle (Status column of the plays table) — latched intraday by the
  // scanner: peak/trough of the contract's mark since flag drive sticky transitions.
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS status TEXT;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS last_mark NUMERIC;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS last_mark_at TIMESTAMPTZ;
  `);
  // The swing lane writes its own last_mark on a DIFFERENT table, and its writer stamps
  // last_mark_at too — so the column has to exist on both or that UPDATE fails outright
  // (caught by CI against real PG: 42703 column "last_mark_at" does not exist).
  await p.query(`
    ALTER TABLE swing_positions ADD COLUMN IF NOT EXISTS last_mark_at TIMESTAMPTZ;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS peak_premium NUMERIC;
  `);
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS trough_premium NUMERIC;
  `);
  // FINDINGS 2026-10-15 (Ask Largo/Night Hawk standing mandate): zerodte_setup_log has the EXACT
  // SAME SEV-2 unbracketed-watermark shape FINDINGS 2026-08-06 already fixed on swing_positions
  // (see the converge-in-place UPDATE a few hundred lines up) — never ported here, and a THIRD
  // table found carrying this bug the same session as the banger_positions companion fix. Both
  // write paths to this table (ZERODTE_SETUP_LOG_UPSERT_SQL's single-row INSERT and
  // upsertZeroDteSetupLog's batched multi-row INSERT) now seed peak_premium/trough_premium from
  // entry_premium at INSERT, so this backfill only needs to repair rows written before that fix —
  // same converge-in-place, widen-only (GREATEST/LEAST) discipline as the swing_positions UPDATE
  // above, a no-op once converged, safe to re-run on every boot. Live proof 2026-10-15 (GET
  // /api/market/zerodte/board, 30-row ledger): CRWV (trough 1.80 > entry 1.77), FLEX (peak 2.38 <
  // entry 2.40), APLD (peak 0.56 < entry 0.59) — small gaps (0DTE positions move tick-to-tick, not
  // overnight-gap-to-gap like banger's weekly contracts), but the same arithmetically-impossible
  // shape: the entry fill itself IS an observed mark, so neither watermark should ever land on the
  // wrong side of it. A row with no entry_premium (e.g. an iron condor's credit structure, which
  // carries no single entry premium — see scan.ts's own comment on this population) is left alone.
  await p.query(`
    UPDATE zerodte_setup_log
       SET peak_premium = GREATEST(COALESCE(peak_premium, entry_premium), entry_premium),
           trough_premium = LEAST(COALESCE(trough_premium, entry_premium), entry_premium)
     WHERE entry_premium IS NOT NULL
       AND (peak_premium IS NULL
            OR trough_premium IS NULL
            OR peak_premium < entry_premium
            OR trough_premium > entry_premium);
  `);
  // Context-at-entry (decision doc C-2): day-open VIX, SPY session bias, gamma
  // regime, commit-time score, ET commit stamp — pinned at FIRST flag like the
  // plan columns, because the whole point is what the desk looked like when the
  // play committed. The 7/13 forensics' strongest factor (day-open VIX band) was
  // only derivable day-level because nothing persisted context per-play.
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS entry_context JSONB;
  `);
  // Hard-gate calibration verdicts (G-4 VIX throttle / G-6 cross-system conflict, decision doc
  // NIGHTHAWK-0DTE-DECISION.md §2 "calibration mode") — computed and PINNED at commit time on
  // every fresh row so 30 sessions from now the "harden or drop" call is made on per-play data
  // that actually exists (the C-2 lesson: none of regime/VIX/score-at-entry existed per-play
  // anywhere, which is what made the original forensics so painful). Never blocks; never
  // re-written by later refresh ticks (COALESCE-pinned like plan_json). Sits alongside
  // entry_context above: entry_context = what the DESK looked like, gate_calibration_json =
  // what the GATES said about it.
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS gate_calibration_json JSONB;
  `);
  // Feature vector pinned at commit — the flow-quality / regime / technicals / positioning snapshot
  // (src/lib/zerodte/feature-vector.ts) that the intelligence layer (probability engine, historical
  // similarity, Bayesian likelihoods, Kelly sizing) reads once it's joined to the graded outcome and
  // accumulated over N sessions. Additive JSONB, COALESCE-pinned first-write-wins exactly like
  // entry_context — a later refresh tick never re-stamps a committed row (no hindsight).
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS feature_vector JSONB;
  `);
  // Persisted trim-scale tranche count (2026-09-01 fix, ZERODTE_TRIM_BANK_LIVE-gated).
  // Before this column existed, exit-sync.ts derived "thirds already banked" by
  // RE-COMPUTING trimTranchesArmed(peak, regime) on every tick — the exact same
  // function exit-engine.ts's decideTrimScale ALSO calls internally to compute how
  // many thirds the peak has armed. Passing a freshly-recomputed "taken" count into a
  // function that recomputes an identical "armed" count from the same inputs makes
  // `armed > taken` structurally unable to ever be true: the trim ladder's own banking
  // branch (exit-engine.ts's decideTrimScale, "3. Trim ladder") could never fire, and
  // the 2026-08-27 breakeven-dead-zone fix's `!trimAvailable` guard was permanently a
  // no-op, so a peak that armed a tranche kept falling through to the coarse
  // breakeven-floor EXIT and dumping the WHOLE position instead of banking a third and
  // running the rest — silently defeating trim_scale's entire E5-backed edge (this
  // exit mode is the DEFAULT for A/B-tier, the desk's best setups) since the mode
  // shipped. This column gives "thirds banked" a real, monotonic, externally-persisted
  // home (GREATEST-latched below, same pattern as peak_premium/trough_premium) so a
  // tick can tell the difference between "peak has armed a tranche" and "we already
  // banked it" — exactly the distinction ratchet mode already has for free via its own
  // persisted `status = 'TRIM'` flag (see exit-sync.ts's `input.trimmed`), which
  // trim_scale never had an equivalent for.
  await p.query(`
    ALTER TABLE zerodte_setup_log ADD COLUMN IF NOT EXISTS trims_taken INT NOT NULL DEFAULT 0;
  `);
  // 2026-08-01 CTO perf audit (P3): fetchUngradedZeroDteRows (below) scans
  // `WHERE graded_at IS NULL AND session_date < $1` with no supporting index — a
  // backward PRIMARY KEY (session_date, ticker) scan that filters out every already-graded
  // row before finding LIMIT-12 ungraded ones, cost growing with total graded-row volume
  // rather than backlog size. swing_positions already has the identical partial index
  // (idx_swing_positions_ungraded, line ~1722) for the exact same lazy-grader access pattern;
  // this table never got the sibling index.
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_zerodte_setup_log_ungraded
    ON zerodte_setup_log(session_date DESC)
    WHERE graded_at IS NULL;
  `);
  // BLACKOUT Intelligence Engine — every answered question logged with its route
  // (deterministic router vs Claude fallback) and numeric-claim verification, so
  // router coverage, verification rate, and cost avoided are queryable from day one.
  await p.query(`
    CREATE TABLE IF NOT EXISTS bie_interactions (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT,
      question TEXT NOT NULL,
      intent TEXT,
      answer_source TEXT NOT NULL,
      claims_total INT,
      claims_verified INT,
      latency_ms INT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_bie_interactions_at ON bie_interactions(created_at DESC);
  `);
  // Task #103 groundwork for #112 (routing Largo turns through BIE's self-eval
  // loop): the loop needs to know what ACTUALLY happened on a turn, not just the
  // question/answer_source pair captured above. `tools_used` mirrors the same
  // JSONB-array idiom `largo_messages.tools_used` already uses (line ~458) — a
  // real JSON array via toJsonbParam()/`::jsonb`, never a bare array bind (that
  // serializes to a Postgres ARRAY-literal, not JSON — see toJsonbParam's doc
  // comment and the Stage-4 audit-trail correction this repo already hit once).
  // `intent_bucket` is additive alongside the existing `intent` column: `intent`
  // stays raw (the router's intent name, or NULL on fallback — unchanged
  // meaning, no existing reader touched), while `intent_bucket` normalizes NULL
  // to the explicit "claude_fallback" sentinel so a query never has to special-
  // case NULL to mean "fell through to Claude" vs. some future different
  // meaning of NULL.
  await p.query(`
    ALTER TABLE bie_interactions ADD COLUMN IF NOT EXISTS tools_used JSONB DEFAULT '[]'::jsonb;
  `);
  await p.query(`
    ALTER TABLE bie_interactions ADD COLUMN IF NOT EXISTS intent_bucket TEXT;
  `);
  // BIE Layer 2 — knowledge store. Embeddings live in portable JSONB (corpus is
  // thousands of chunks; cosine ranking happens in Node) — zero extension
  // dependency, clean upgrade path to pgvector if the corpus outgrows this.
  await p.query(`
    CREATE TABLE IF NOT EXISTS bie_knowledge (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL,
      source TEXT NOT NULL,
      chunk TEXT NOT NULL,
      chunk_hash TEXT NOT NULL UNIQUE,
      embedding JSONB,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_bie_knowledge_kind ON bie_knowledge(kind, created_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS cron_job_runs (
      id BIGSERIAL PRIMARY KEY,
      job_key TEXT NOT NULL,
      status TEXT NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      duration_ms INT,
      message TEXT,
      meta_json JSONB
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_cron_job_runs_key_at
    ON cron_job_runs(job_key, started_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS api_telemetry_events (
      seq_id BIGSERIAL PRIMARY KEY,
      event_id TEXT NOT NULL UNIQUE,
      correlation_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      method TEXT NOT NULL,
      status INT,
      ok BOOLEAN NOT NULL,
      latency_ms INT NOT NULL,
      error TEXT,
      severity TEXT NOT NULL,
      rate_limited BOOLEAN DEFAULT FALSE,
      sla_breach BOOLEAN DEFAULT FALSE,
      attempt INT NOT NULL,
      max_attempts INT NOT NULL,
      retry_status TEXT NOT NULL,
      phase TEXT NOT NULL,
      request_url TEXT,
      request_body TEXT,
      response_snippet TEXT,
      headers_sent JSONB DEFAULT '[]'::jsonb,
      at TIMESTAMPTZ NOT NULL
    );
  `);
  // Phase 1 instrumentation (queue-wait vs. HTTP-execution split, cancel reason —
  // api-telemetry-types.ts's ApiCallEvent.queue_wait_ms/cancel_reason) was added to the
  // live in-memory ring buffer (recordApiCall) and to api-tracked-fetch.ts's callers, but
  // the CREATE TABLE above was never updated and persistApiTelemetryEvent's INSERT never
  // carried the two new columns — so every persisted row silently dropped both fields, and
  // any admin event-detail lookup that falls back to the DB (an event aged out of the
  // 800-entry in-memory buffer, which fills fast across 5 ECS replicas) showed a bare
  // `cancel_reason: null` / missing `queue_wait_ms` even though the live call genuinely
  // captured both — exactly the UW/Anthropic rate-limiter queue-wait diagnosis these fields
  // exist for (see unusual-whales.ts/anthropic.ts's own queue_wait_ms incident comments).
  await p.query(`
    ALTER TABLE api_telemetry_events ADD COLUMN IF NOT EXISTS queue_wait_ms INT;
  `);
  await p.query(`
    ALTER TABLE api_telemetry_events ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_api_telemetry_events_at
    ON api_telemetry_events(at DESC);
  `);
  /* Existing deployments used app-assigned seq_id; wire Postgres sequence for multi-instance safety. */
  await p.query(`
    CREATE SEQUENCE IF NOT EXISTS api_telemetry_events_seq_id_seq;
  `);
  await p.query(`
    ALTER TABLE api_telemetry_events
    ALTER COLUMN seq_id SET DEFAULT nextval('api_telemetry_events_seq_id_seq');
  `);
  await p.query(`
    ALTER SEQUENCE api_telemetry_events_seq_id_seq OWNED BY api_telemetry_events.seq_id;
  `);
  /* Bootstrap the sequence to clear the legacy app-assigned seq_ids — but ONLY when it is
   * actually behind the table, and NEVER by rewinding it.
   *
   * This used to be an unconditional `setval(seq, MAX(seq_id)+1, false)`. Every boot re-ran it,
   * and boots happen while OTHER ECS tasks are inserting telemetry: task B calls nextval() and
   * gets 5001 but has not committed yet, so this task's `MAX(seq_id)` still reads 5000 and the
   * setval hands 5001 out a second time -> `duplicate key value violates unique constraint
   * "api_telemetry_events_pkey"`, and the losing row is DROPPED (the INSERT's `ON CONFLICT
   * (event_id) DO NOTHING` only covers the event_id UNIQUE index, not the seq_id PRIMARY KEY).
   * Live evidence: 24 such drops in prod between 2026-07-29 and 2026-08-06, a few per day,
   * tracking task starts rather than any one deploy.
   *
   * The guard compares the sequence's NEXT value (last_value, +1 when is_called) against the
   * table max, so once the sequence owns the column this is a permanent no-op and the race
   * window closes. Legacy rows still migrate on the first boot that sees them.
   */
  await p.query(`
    DO $$
    DECLARE next_val BIGINT; max_id BIGINT;
    BEGIN
      SELECT CASE WHEN is_called THEN last_value + 1 ELSE last_value END
        INTO next_val FROM api_telemetry_events_seq_id_seq;
      SELECT COALESCE(MAX(seq_id), 0) INTO max_id FROM api_telemetry_events;
      IF next_val <= max_id THEN
        PERFORM setval('api_telemetry_events_seq_id_seq', max_id + 1, false);
      END IF;
    END $$;
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS admin_audit_log (
      id BIGSERIAL PRIMARY KEY,
      actor_user_id TEXT,
      actor_email TEXT,
      action TEXT NOT NULL,
      detail JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created
    ON admin_audit_log(created_at DESC);
  `);
  // PR-N1 (P0): a stale pre-'unfilled' copy of the nighthawk_play_outcomes_outcome_check
  // DROP+ADD used to live HERE — running later in ensureSchema than the correct re-issue
  // above (see the 'unfilled' block near the table's CREATE), it clobbered the constraint
  // back to the 5-value set on every boot, so every `outcome = 'unfilled'` grade write threw
  // and 12 rows sat "pending" forever. The outcome CHECK must be issued exactly ONCE in this
  // function (db.test.ts pins this) — never re-add a second copy.
  await p.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE constraint_name = 'fk_spx_play_outcomes_open_play'
      ) THEN
        ALTER TABLE spx_play_outcomes
          ADD CONSTRAINT fk_spx_play_outcomes_open_play
          FOREIGN KEY (open_play_id) REFERENCES spx_open_play(id) ON DELETE CASCADE;
      END IF;
    END $$;
  `);
  // Durable error sink (P1: no external error tracking). Written by error-sink.ts
  // when DATABASE_URL is set; inert otherwise. Bounded via opportunistic prune.
  await p.query(`
    CREATE TABLE IF NOT EXISTS error_events (
      id BIGSERIAL PRIMARY KEY,
      source TEXT NOT NULL,
      scope TEXT,
      name TEXT NOT NULL,
      message TEXT NOT NULL,
      stack TEXT,
      meta_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_error_events_created_at
    ON error_events(created_at DESC);
  `);
  await p.query(`
    CREATE TABLE IF NOT EXISTS user_journal (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      open_play_id BIGINT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      tags JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_user_journal_user_play
    ON user_journal(user_id, open_play_id);
  `);
  // Clerk webhook user provisioning table — clerk_user_id is the Clerk sub ("user_xxx").
  // Provisioned on user.created, updated on user.updated. whop_user_id + tier are written
  // by the Whop webhook (or manually by admin) after the Clerk record already exists.
  await p.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      clerk_user_id TEXT UNIQUE NOT NULL,
      email TEXT,
      first_name TEXT,
      last_name TEXT,
      whop_user_id TEXT,
      tier TEXT DEFAULT 'free',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS users_clerk_user_id_idx ON users(clerk_user_id);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS users_tier_idx ON users(tier);
  `);
  await p.query(`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS role TEXT,
    ADD COLUMN IF NOT EXISTS membership_kind TEXT;
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS users_role_idx ON users(role) WHERE role = 'admin';
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS users_membership_kind_idx ON users(membership_kind)
    WHERE membership_kind IS NOT NULL;
  `);
  // Refund/chargeback revocation denylist — Postgres is the durable source of truth
  // (a security denylist must survive a Redis outage/flush); whop-revocation.ts keeps
  // Redis in front as the hot cache. Rows are permanent: a refunded one-time purchase
  // stays revoked forever, so no TTL/cleanup.
  await p.query(`
    CREATE TABLE IF NOT EXISTS whop_revoked_memberships (
      membership_id TEXT PRIMARY KEY,
      revoked_at TIMESTAMPTZ DEFAULT NOW()
    );

    -- past_due payment-retry grace — Postgres is the durable source of truth
    -- (a paying member in webhook-granted grace must survive a Redis outage);
    -- whop-dunning.ts keeps Redis in front as the hot cache. Rows carry an
    -- expires_at so stale grace self-invalidates without a cleanup cron.
    CREATE TABLE IF NOT EXISTS whop_dunning_grace (
      membership_id TEXT PRIMARY KEY,
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE INDEX IF NOT EXISTS whop_dunning_grace_expires_idx
      ON whop_dunning_grace (expires_at);

    -- spx_signal_observations/spx_signal_weight_reports: moved here from spx-signal-db.ts's
    -- initSpxSignalTables() (2026-07-03, live deadlock — see docs/audit/FINDINGS.md). That
    -- function guarded its own CREATE TABLE/INDEX/ALTER block with an in-process boolean,
    -- which does nothing across REPLICA_COUNT concurrent replicas booting from the same
    -- deploy — Postgres deadlocked when two fresh replicas ran the same multi-statement DDL
    -- concurrently. This block now runs under the SAME pg_advisory_lock(42) as every other
    -- migration, which already correctly serializes concurrent cold starts.
    CREATE TABLE IF NOT EXISTS spx_signal_observations (
      id                 BIGSERIAL PRIMARY KEY,
      observed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      price              NUMERIC NOT NULL,
      vwap               NUMERIC,
      price_vs_vwap      NUMERIC,
      score              INTEGER NOT NULL,
      grade              TEXT NOT NULL,
      direction          TEXT,
      engine_action      TEXT NOT NULL,
      session_window     TEXT NOT NULL DEFAULT 'other',
      vix                NUMERIC,
      market_open        BOOLEAN NOT NULL DEFAULT false,
      factors_json       JSONB NOT NULL DEFAULT '[]',
      raw_json           JSONB NOT NULL DEFAULT '{}',
      gates_blocked_json JSONB NOT NULL DEFAULT '[]',
      outcome_at         TIMESTAMPTZ,
      outcome_price      NUMERIC,
      outcome_move       NUMERIC,
      direction_correct  BOOLEAN
    );
    CREATE INDEX IF NOT EXISTS spx_signal_obs_at
      ON spx_signal_observations (observed_at DESC);
    CREATE INDEX IF NOT EXISTS spx_signal_obs_pending_outcome
      ON spx_signal_observations (observed_at)
      WHERE outcome_at IS NULL;

    CREATE TABLE IF NOT EXISTS spx_signal_weight_reports (
      id            BIGSERIAL PRIMARY KEY,
      computed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      lookback_days INTEGER NOT NULL,
      total_obs     INTEGER NOT NULL,
      baseline_pct  NUMERIC,
      report_json   JSONB NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS spx_signal_wt_computed_at
      ON spx_signal_weight_reports (computed_at DESC);

    ALTER TABLE spx_signal_observations
      ADD COLUMN IF NOT EXISTS gates_blocked_json JSONB NOT NULL DEFAULT '[]';

    -- BIE Stage 4 — unified per-alert audit trail (docs/bie/AUDIT-TRAIL-SCHEMA.md). Additive
    -- only: zerodte_setup_log and nighthawk_play_outcomes stay the system of record for their
    -- own UI/grading logic; this table is BIE's/admin's cross-product query surface, written
    -- ALONGSIDE those existing writes in a later PR, not a replacement for them. No consumers
    -- read this table yet — this migration alone cannot regress anything by construction.
    CREATE TABLE IF NOT EXISTS alert_audit_log (
      id                BIGSERIAL PRIMARY KEY,
      alert_type        TEXT NOT NULL,          -- 'zerodte' | 'nighthawk'
      source_table      TEXT NOT NULL,          -- 'zerodte_setup_log' | 'nighthawk_play_outcomes'
      source_key        JSONB NOT NULL,         -- source PK, e.g. {"session_date":"...","ticker":"AAPL"}
      ticker            TEXT NOT NULL,
      direction         TEXT,
      fired_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      confidence_score  NUMERIC,                -- the DETERMINISTIC score, never a model self-grade
      confidence_label  TEXT,
      trigger_reason    TEXT,
      decision_trace    JSONB,                  -- ordered [{check, passed, value, threshold}]
      input_snapshot    JSONB,                  -- specific values read at decision time
      source_apis       JSONB,                  -- [{provider, endpoint, rate_limited, ok}]
      final_output      JSONB,                  -- the actual member-visible payload
      outcome           TEXT,                   -- mirrors plan_outcome / nighthawk outcome
      outcome_graded_at TIMESTAMPTZ,
      later_correct     BOOLEAN,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_alert_audit_log_fired ON alert_audit_log(fired_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alert_audit_log_ticker ON alert_audit_log(ticker, fired_at DESC);
    CREATE INDEX IF NOT EXISTS idx_alert_audit_log_type ON alert_audit_log(alert_type, fired_at DESC);

    -- Dedup for the Night Hawk REJECTED-play write-path (Stage 4 step 4b, not yet wired —
    -- docs/bie/AUDIT-TRAIL-SCHEMA.md). Rejected plays have no upsert-able system-of-record table
    -- to check "have I seen this before" against (unlike zerodte_setup_log / nighthawk_play_
    -- outcomes, which the published-alert write-paths lean on via xmax = 0). A force-rebuild of
    -- an already-published edition resets synthesis_json to null (edition-builder.ts), which
    -- re-triggers generateEditionPlays() and would recompute the same rejections again — this
    -- index lets that future write-path use INSERT ... ON CONFLICT (...) DO NOTHING instead of a
    -- separate read-then-write race. Zero consumers yet (nothing writes alert_type =
    -- 'nighthawk_rejected' rows today) — purely additive, cannot regress anything by construction.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_audit_log_nighthawk_rejected_dedup
      ON alert_audit_log (alert_type, ticker, (source_key->>'edition_for'))
      WHERE alert_type = 'nighthawk_rejected';

    -- PR-N10 (the Debrief): counterfactual grade for a REJECTED play, pinned onto its
    -- audit row by the debrief pass (features/nighthawk/lib/debrief-persist.ts) — what a
    -- publish-gate-blocked play WOULD have done, graded on the same next-session daily
    -- bar the real grader uses. Deliberately NOT written into the existing outcome
    -- column: fetchResolvedAlertAuditRows feeds BIE precedent ingestion from outcome
    -- without excluding 'nighthawk_rejected', so a counterfactual there would masquerade
    -- as a real published-alert result. A dedicated JSONB keeps counterfactuals
    -- machine-readable and invisible to every real-record consumer by construction
    -- (same isolation idiom as zerodte_scan_rejections.counterfactual_json).
    ALTER TABLE alert_audit_log ADD COLUMN IF NOT EXISTS counterfactual_json JSONB;

    -- SPX Slayer SHADOW-MODE factor observations (docs/audit/FINDINGS.md, "SPX Slayer
    -- shadow signal framework"). Logs what a candidate factor WOULD have contributed
    -- to computeSpxConfluence() (src/lib/spx-signals.ts) WITHOUT it touching the real
    -- score/action/grade — see src/lib/spx-signals-shadow.ts's module doc for the full
    -- rationale (mirrors bie/calibration.ts's "prove it with n>=10 evidence before
    -- acting on it" philosophy). Deliberately GENERIC, not named after its first
    -- factor: factor_name is the discriminator column, so every future shadow factor
    -- (risk-reversal skew + realized vol, UW prediction-market consensus, Benzinga
    -- catalysts, ecosystem cross-instrument agreement) writes into this SAME table
    -- instead of spawning a new one per factor, and a later evidence query can compare
    -- factor_names against each other without a UNION across N tables.
    CREATE TABLE IF NOT EXISTS spx_confluence_shadow_observations (
      id                   BIGSERIAL PRIMARY KEY,
      observed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date         DATE NOT NULL,
      factor_name          TEXT NOT NULL,
      available            BOOLEAN NOT NULL,
      implied_weight       NUMERIC NOT NULL,
      direction            TEXT NOT NULL,
      detail               TEXT NOT NULL,
      price_at_observation NUMERIC,
      -- The REAL computeSpxConfluence() score/grade at the same moment this shadow
      -- observation was taken, for later correlation against actual outcomes —
      -- never fed back into the shadow scoring itself.
      actual_score         INTEGER,
      actual_grade         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_spx_confluence_shadow_obs_at
      ON spx_confluence_shadow_observations (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spx_confluence_shadow_obs_factor
      ON spx_confluence_shadow_observations (factor_name, observed_at DESC);

    -- spx_engine_snapshots (task #108): throttled, state-transition-only log of EVERY
    -- evaluateSpxPlay tick's phase/action/gate outcome (src/lib/spx-play-engine.ts) —
    -- not just committed BUY/SELL/TRIM signals, which is all spx_signal_log above ever
    -- captures. Before this table existed, a gate-blocked entry, a Claude veto, or a
    -- WATCHING/near-miss setup left NO trace anywhere once the next poll tick
    -- overwrote it in memory — "why was the last signal rejected" or "what was the
    -- engine doing at 10:15" was unanswerable after the fact. Deliberately a NEW,
    -- separate table rather than widening spx_signal_log's schema: a rejection/scan
    -- has no committed direction/entry/premium the way a real signal does, so forcing
    -- it into that row shape would mean a wall of nullable signal-only columns here.
    -- Written by maybeLogSpxEngineSnapshot (src/lib/providers/spx-signal-log.ts),
    -- throttled via the SAME platform_meta cursor idiom maybeLogSpxPlay uses above —
    -- one row per distinct phase/action/direction/gates.blocks state, not one row per
    -- poll tick (evaluateSpxPlay runs on every mutate:true poll, effectively every RTH
    -- minute — see spx-evaluator.ts's runSpxEvaluator — so unthrottled writes here
    -- would flood Postgres with near-duplicate rows while the engine idles unchanged).
    CREATE TABLE IF NOT EXISTS spx_engine_snapshots (
      id           BIGSERIAL PRIMARY KEY,
      observed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date DATE NOT NULL,
      phase        TEXT NOT NULL,
      action       TEXT NOT NULL,
      direction    TEXT,
      score        INTEGER NOT NULL,
      gates_passed BOOLEAN NOT NULL,
      gates_blocks JSONB NOT NULL DEFAULT '[]',
      thesis       TEXT NOT NULL,
      -- The engine's own as_of (desk.polled_at/desk.as_of at evaluation time) —
      -- kept separate from observed_at (this row's insert time, which lags as_of by
      -- however long the tick took to evaluate) so a caller can tell staleness apart
      -- from write latency.
      as_of        TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_spx_engine_snapshots_observed_at
      ON spx_engine_snapshots (observed_at DESC);

    -- SPX named-playbook shadow observations (Phase 1 evidence — PB-01..08).
    -- Logs what the playbook matcher WOULD have flagged as primary/fired WITHOUT
    -- gating BUY. Throttled at the caller (state-transition cursor) so we get one
    -- row per meaningful playbook shift, not every member poll tick.
    CREATE TABLE IF NOT EXISTS spx_playbook_shadow_observations (
      id                   BIGSERIAL PRIMARY KEY,
      observed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date         DATE NOT NULL,
      primary_playbook_id  TEXT,
      regime               TEXT,
      gamma_regime         TEXT,
      price_at_observation NUMERIC,
      engine_action        TEXT NOT NULL,
      engine_score         INTEGER NOT NULL,
      verdicts             JSONB NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_shadow_obs_at
      ON spx_playbook_shadow_observations (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_shadow_obs_primary
      ON spx_playbook_shadow_observations (primary_playbook_id, observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_shadow_obs_session
      ON spx_playbook_shadow_observations (session_date, observed_at DESC);

    ALTER TABLE spx_playbook_shadow_observations
      ADD COLUMN IF NOT EXISTS pipeline_audit JSONB,
      ADD COLUMN IF NOT EXISTS feature_snapshot JSONB,
      ADD COLUMN IF NOT EXISTS instance_transitions JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS gate_blocks JSONB,
      ADD COLUMN IF NOT EXISTS first_block_category TEXT;

    CREATE TABLE IF NOT EXISTS spx_playbook_instances (
      instance_id       TEXT PRIMARY KEY,
      session_date      DATE NOT NULL,
      playbook_id       TEXT NOT NULL,
      direction         TEXT,
      state             TEXT NOT NULL,
      armed_at          TIMESTAMPTZ,
      triggered_at      TIMESTAMPTZ,
      feature_snapshot  JSONB,
      detail            TEXT,
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_instances_session
      ON spx_playbook_instances (session_date, playbook_id);

    ALTER TABLE spx_playbook_instances
      ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS reason_blocked TEXT,
      ADD COLUMN IF NOT EXISTS reason_invalidated TEXT,
      ADD COLUMN IF NOT EXISTS executable BOOLEAN,
      ADD COLUMN IF NOT EXISTS trigger_price NUMERIC,
      ADD COLUMN IF NOT EXISTS counterfactual_mfe_pts NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS counterfactual_mae_pts NUMERIC DEFAULT 0,
      ADD COLUMN IF NOT EXISTS counterfactual_eval JSONB,
      ADD COLUMN IF NOT EXISTS option_contract_candidate JSONB,
      ADD COLUMN IF NOT EXISTS armed_poll_count INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE spx_playbook_instances
      ADD COLUMN IF NOT EXISTS trigger_count INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS spx_playbook_instance_events (
      id                   BIGSERIAL PRIMARY KEY,
      observed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date         DATE NOT NULL,
      instance_id          TEXT NOT NULL,
      playbook_id          TEXT NOT NULL,
      event_type           TEXT NOT NULL,
      direction            TEXT,
      price_at_event       NUMERIC,
      reason               TEXT,
      gate_blocks          JSONB,
      feature_snapshot     JSONB NOT NULL,
      engine_action        TEXT,
      executable           BOOLEAN,
      counterfactual_mfe_pts NUMERIC,
      counterfactual_mae_pts NUMERIC
    );
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_instance_events_session
      ON spx_playbook_instance_events (session_date, playbook_id, observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_spx_playbook_instance_events_instance
      ON spx_playbook_instance_events (instance_id, observed_at DESC);

    -- #38: orphan cleanup then FK — application-level refs become enforced at the DB layer.
    DELETE FROM spx_playbook_instance_events e
      WHERE NOT EXISTS (
        SELECT 1 FROM spx_playbook_instances i WHERE i.instance_id = e.instance_id
      );
    UPDATE spx_play_outcomes o
      SET playbook_instance_id = NULL
      WHERE o.playbook_instance_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM spx_playbook_instances i WHERE i.instance_id = o.playbook_instance_id
        );
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE constraint_name = 'fk_spx_playbook_instance_events_instance'
      ) THEN
        ALTER TABLE spx_playbook_instance_events
          ADD CONSTRAINT fk_spx_playbook_instance_events_instance
          FOREIGN KEY (instance_id) REFERENCES spx_playbook_instances(instance_id)
          ON DELETE CASCADE;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE constraint_name = 'fk_spx_play_outcomes_playbook_instance'
      ) THEN
        ALTER TABLE spx_play_outcomes
          ADD CONSTRAINT fk_spx_play_outcomes_playbook_instance
          FOREIGN KEY (playbook_instance_id) REFERENCES spx_playbook_instances(instance_id)
          ON DELETE SET NULL;
      END IF;
    END $$;

    -- nighthawk_scoring_history (task #129): durable copy of Night Hawk's per-candidate
    -- scoring dossiers, the Night Hawk analogue of spx_engine_snapshots above. scoreCandidate()
    -- (src/lib/nighthawk/scorer.ts) computes a FULL breakdown for every ticker the nightly hunt
    -- considers — flow/tech/pos/news/smart-money/fundamental/short-interest/catalyst sub-scores,
    -- fundamental_block, trading_halt — and edition-builder.ts stages it via saveDossierStaging()
    -- into nighthawk_dossiers_staging DURING the hunt run. But nighthawk_dossiers_staging is a
    -- SCRATCH table: clearNighthawkStaging() deletes it the moment the edition publishes (or the
    -- run collapses to a recap-only fallback), so the existing get_nighthawk_dossier Largo tool
    -- could only answer "why was ticker X scored/excluded tonight" WHILE the run was still in
    -- flight — by the next morning, when a member actually asks, the staging rows were already
    -- gone. This table is a durable copy, archived immediately before every clearNighthawkStaging()
    -- call (see archiveAndClearNighthawkStaging in edition-builder.ts) so the same question stays
    -- answerable indefinitely. UNIQUE(edition_for, ticker) + upsert (not append-only) because a
    -- checkpoint-resumed build can archive the same edition's partial staging more than once as
    -- more tickers get scored across resumes — later archives should supersede earlier ones for
    -- the same ticker, not duplicate them. No throttling needed (unlike spx_engine_snapshots,
    -- which guards against a tight per-minute poll loop): the nightly hunt runs once per night,
    -- and this is a single bulk archive of already-computed rows, not a per-tick write.
    CREATE TABLE IF NOT EXISTS nighthawk_scoring_history (
      id           BIGSERIAL PRIMARY KEY,
      edition_for  DATE NOT NULL,
      ticker       TEXT NOT NULL,
      dossier_json JSONB NOT NULL,
      scored_json  JSONB,
      -- created_at of the staging row this was archived from (when scoreCandidate actually ran),
      -- kept separate from archived_at (when the archive write happened) for the same
      -- staleness-vs-write-latency reason spx_engine_snapshots separates as_of from observed_at.
      staged_at    TIMESTAMPTZ NOT NULL,
      archived_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (edition_for, ticker)
    );
    CREATE INDEX IF NOT EXISTS idx_nighthawk_scoring_history_edition
      ON nighthawk_scoring_history(edition_for);

    -- nighthawk_candidate_snapshot (Night Hawk Legacy Signal Intelligence, Phase 1 foundation):
    -- append-only per-STAGE capture of every candidate the discovery/scoring/ranking/publish
    -- pipeline touches, published or not — the measurement gap nighthawk_scoring_history above
    -- does not close, because that table is upserted ONE ROW PER (edition_for, ticker), so a
    -- later archive overwrites an earlier one and there is no way to see how a candidate's score/
    -- rank changed as it moved through the pipeline's 5 distinct sort/filter passes
    -- (candidates.ts's confluence gate, scorer.ts's scoreCandidate, cross-edition-governor.ts,
    -- bearish-posture.ts, deterministic-edition.ts's grounding merge, edition-builder.ts's final
    -- PR-N26 sort). This table is append-only and structured like zerodte_discovery_events
    -- (typed filter columns + one frozen JSONB payload) rather than upserted like
    -- nighthawk_scoring_history, specifically so EVERY stage transition for a ticker within one
    -- edition gets its own durable row instead of being overwritten by the next stage.
    --
    -- stage is a free-text pipeline-stage tag (not CHECK-constrained, same convention as
    -- zerodte_discovery_events.kind), expected values as of this writing: 'discovery' (STAGE 2,
    -- pre-confluence-gate candidate pool), 'scored' (STAGE 4, scoreCandidate output),
    -- 'rank_initial'/'rank_governor'/'rank_bearish_posture'/'rank_grounding_merge'/'rank_final'
    -- (STAGE 5's 5 sort passes — see edition-builder.ts/cross-edition-governor.ts/
    -- bearish-posture.ts/deterministic-edition.ts), 'rejected' (STAGE 2 confluence gate or
    -- STAGE 6 geometry/premium-cap/illiquid/ungrounded/sector/publish-gate/governor rejection —
    -- ONLY confluence_gate and governor actually wrote here from Phase 1.5 through 2026-09-18;
    -- the other 5 wrote solely to the older alert_audit_log table, invisible to this table's own
    -- forward-return shadow grading, despite this comment already claiming full coverage — closed
    -- by buildStageRejectionSnapshotRows/recordStageRejectionSnapshots, edition-builder.ts),
    -- 'published' (STAGE 7 final decision). rank/score/gov_penalty are nullable because not
    -- every stage produces all three (e.g. a 'discovery' row has no rank yet; a 'rejected' row at
    -- the confluence gate never reached scoring). rejection_reason/selected_for_publish are
    -- only meaningful at terminal stages ('rejected'/'published' respectively) and null elsewhere.
    --
    -- snapshot_json is the frozen point-in-time payload — raw pipeline inputs and outputs at
    -- THIS stage only, written once and never rewritten later (same "freeze what the system saw
    -- that night, never re-derive" discipline publish_context/zerodte's entry_context/
    -- feature_vector already use) — never re-fetched or backfilled with "current" data. Shape is
    -- versioned via a schema_version key inside snapshot_json (mirrors PUBLISH_CONTEXT_VERSION's
    -- own in-payload versioning, publish-context.ts) rather than a DB column, so it can evolve
    -- additively without a migration. This is the mechanism that lets Phase 3's shadow-ranking
    -- variants (e.g. shadow_bugfix, correcting the unusualness-multiplier unit-mismatch bug and
    -- the governor-blind final-sort bug — both confirmed live, neither fixed here) be computed
    -- retroactively from real historical rows without look-ahead contamination: the raw inputs a
    -- correction needs (e.g. discovery-stage raw flow premium vs the normalized lane-point value
    -- production's own bug conflates) are captured once, here, even though production's own
    -- ranking logic is left completely unchanged by this table's existence.
    CREATE TABLE IF NOT EXISTS nighthawk_candidate_snapshot (
      id                   BIGSERIAL PRIMARY KEY,
      edition_for          DATE NOT NULL,
      ticker               TEXT NOT NULL,
      stage                TEXT NOT NULL,
      observed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      rank                 INTEGER,
      score                NUMERIC,
      gov_penalty          NUMERIC,
      rejection_reason     TEXT,
      selected_for_publish BOOLEAN,
      snapshot_json        JSONB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nighthawk_candidate_snapshot_edition
      ON nighthawk_candidate_snapshot (edition_for, ticker, observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_nighthawk_candidate_snapshot_stage
      ON nighthawk_candidate_snapshot (stage, edition_for);
    -- Night Hawk Legacy Signal Intelligence Phase 1.8: the multi-horizon (5m/15m/30m/1h/EOD)
    -- forward-return series for this (edition_for, ticker) session, computed offline by
    -- candidate-forward-grade.ts's computeCandidateForwardReturns from real Polygon minute bars,
    -- ANCHORED AT SESSION OPEN (same convention nighthawk_play_outcomes' next_day_open/
    -- next_day_close already use, not this row's own observed_at -- a candidate is typically
    -- captured overnight during edition build, well before market open). DIRECTION-AGNOSTIC: raw
    -- underlying % move, never sign-aligned against this row's own direction (see that module's
    -- header doc) -- every stage row for the same (edition_for, ticker) shares one identical
    -- blob. Frozen once computed (COALESCE first-write-wins in
    -- pinNighthawkCandidateSnapshotForwardReturns below), same "never re-derive" discipline as
    -- snapshot_json itself.
    ALTER TABLE nighthawk_candidate_snapshot ADD COLUMN IF NOT EXISTS forward_returns JSONB;
    CREATE INDEX IF NOT EXISTS idx_nighthawk_candidate_snapshot_forward_grade_pending
      ON nighthawk_candidate_snapshot (edition_for) WHERE forward_returns IS NULL;

    -- zerodte_scan_rejections (task #147): durable near-miss/rejection log for 0DTE
    -- Command's scanner (src/lib/zerodte/board.ts's deriveZeroDteSetups, src/lib/
    -- zerodte/scan.ts's warmZeroDteBoard) — the 0DTE-Command analogue of
    -- spx_engine_snapshots above, for the SEPARATE multi-ticker scanner (NOT SPX
    -- Slayer). deriveZeroDteSetups computes real gate metrics (gross premium,
    -- at-the-ask aggression share, side dominance, OTM%) for every candidate ticker
    -- it aggregates from the HELIX tape and checks them against 4 thresholds
    -- (SETUP_MIN_GROSS/SETUP_MIN_AGGR_SHARE/SETUP_MIN_DOMINANCE/SETUP_MAX_ITM_PCT),
    -- but short-circuits (continue) past any candidate that fails one — before
    -- this table existed nothing was written for a rejected candidate, so "why
    -- didn't ticker X ever hit the Grid board" was unanswerable after the fact.
    -- Committed setups already have a durable record via zerodte_setup_log/
    -- persistZeroDteScan — this table is deliberately the REJECTED half only, never
    -- a duplicate of that one. gate_failed records exactly which of the 4 gates (or
    -- the structural no_dominant_strike guard) stopped the candidate; the numeric
    -- columns are nullable because deriveZeroDteSetups short-circuits BEFORE
    -- computing later-gate metrics — a gross-premium rejection genuinely never
    -- computes aggression/dominance/otm_pct, so those stay null rather than being
    -- fabricated. threshold cites the actual live gate constant at rejection time
    -- (mirrors buildZeroDteAuditRow's same discipline) so a later threshold tune
    -- can't retroactively relabel a historical row. Written by
    -- persistZeroDteRejections (src/lib/zerodte/rejections.ts), throttled to one
    -- row per ticker per DISTINCT (gate_failed, direction) state per session — see
    -- that file's module doc for why this can't reuse spx_engine_snapshots' single-
    -- cursor throttle idiom (many simultaneous candidate tickers, not one
    -- instrument).
    CREATE TABLE IF NOT EXISTS zerodte_scan_rejections (
      id             BIGSERIAL PRIMARY KEY,
      observed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date   DATE NOT NULL,
      ticker         TEXT NOT NULL,
      gate_failed    TEXT NOT NULL,
      threshold      NUMERIC,
      gross_premium  NUMERIC,
      aggression     NUMERIC,
      side_dominance NUMERIC,
      otm_pct        NUMERIC,
      direction      TEXT,
      prints         INTEGER,
      first_seen     TIMESTAMPTZ,
      last_seen      TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_zerodte_scan_rejections_observed_at
      ON zerodte_scan_rejections (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_zerodte_scan_rejections_ticker
      ON zerodte_scan_rejections (ticker, observed_at DESC);
    -- Human-readable block sentence (hard-gate stack, decision doc NIGHTHAWK-0DTE-DECISION.md
    -- section 2): gate_failed stays the machine-readable code; reason is the member-facing
    -- sentence the board's SKIP cards render verbatim ("blocked, and here is exactly why" --
    -- visible discipline, never a silent drop). NULL for the original 4 evidence gates, whose
    -- rows predate the hard-gate stack and whose numeric columns already tell the whole story.
    ALTER TABLE zerodte_scan_rejections ADD COLUMN IF NOT EXISTS reason TEXT;
    -- blocks_json (2026-09-09): EVERY gate code that failed, not just the primary one
    -- gate_failed already carries. Prerequisite for gate-ablation/marginal-value analysis —
    -- see ZeroDteGateRejection's own doc comment (board.ts) for the full rationale. Additive
    -- nullable JSONB, same idempotent-ALTER pattern as counterfactual_json (skip-grading.ts):
    -- rows written before this column existed carry NULL forever, and every reader must
    -- treat it as optional.
    ALTER TABLE zerodte_scan_rejections ADD COLUMN IF NOT EXISTS blocks_json JSONB;

    -- swing_scan_rejections (Swing Engine V2 P1): durable near-miss / cap-drop log for the
    -- multi-day swing discovery funnel. Tier-1 budget caps silently dropped strong names before
    -- this table existed — recall was visible in cron logs only. gate_failed is machine-readable
    -- (tier1_cap, confluence, cortex_veto, etc.); reason is the human sentence.
    CREATE TABLE IF NOT EXISTS swing_scan_rejections (
      id               BIGSERIAL PRIMARY KEY,
      observed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date     DATE NOT NULL,
      scan_phase       TEXT,
      ticker           TEXT NOT NULL,
      gate_failed      TEXT NOT NULL,
      score            NUMERIC,
      origins          TEXT[],
      reason           TEXT,
      rank             INTEGER,
      tier0_pool_size  INTEGER,
      tier1_cap        INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_swing_scan_rejections_observed_at
      ON swing_scan_rejections (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_swing_scan_rejections_ticker
      ON swing_scan_rejections (ticker, observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_swing_scan_rejections_session
      ON swing_scan_rejections (session_date, observed_at DESC);

    -- zerodte_discovery_events (Phase 1 event sourcing): append-only lifecycle log for
    -- 0DTE discovery objects — detected, score bumps, gate blocks, commit, trim, stop.
    CREATE TABLE IF NOT EXISTS zerodte_discovery_events (
      id           BIGSERIAL PRIMARY KEY,
      observed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date DATE NOT NULL,
      ticker       TEXT NOT NULL,
      kind         TEXT NOT NULL,
      origins      JSONB,
      score        NUMERIC,
      weighted_score NUMERIC,
      gate_code    TEXT,
      detail       TEXT,
      payload      JSONB
    );
    CREATE INDEX IF NOT EXISTS idx_zerodte_discovery_events_session
      ON zerodte_discovery_events (session_date, ticker, observed_at DESC);

    -- gex_regime_events (task #136): durable log of BlackOut Thermal's GEX
    -- regime/flip/wall-crossing events, detected by computeGexEvents() (src/lib/
    -- providers/polygon-options-gex.ts) on every fresh GEX matrix compute (cache
    -- miss). Before this table existed, computeGexEvents' output only ever lived
    -- on the shared, TTL-capped gex-heatmap:{ticker} matrix cache and the
    -- gex-history:{ticker} intraday positioning-history RING (capped at
    -- GEX_HISTORY_MAX ~24 samples / ~2h, GEX_HISTORY_TTL_SEC ~3h) — once the ring
    -- rotated past a sample or the matrix cache/TTL expired, the event itself was
    -- gone. /api/cron/gex-alerts/route.ts consumes the SAME events array to fire
    -- live push alerts, but only ever writes a Redis DEDUP key on fire
    -- (gex-alert-sent:{ticker}:{type}:{etDate}[:level]) — a record that a push
    -- WAS sent, never a durable record of the event's own before/after values,
    -- and only for the 3-ticker REGIME_WATCHLIST (SPY/SPX/QQQ) + the subset of
    -- event types that are broadcast-worthy. So "at time T, SPY's gamma flip
    -- crossed" or "how many times has NVDA's call wall broken today" was
    -- unanswerable after the fact for ANY ticker, and unanswerable at ALL once
    -- the ring/cache/dedup keys rotated even for the 3 watchlist names.
    -- event_type is one of computeGexEvents' 4 GexEvent.type values
    -- (flip_crossed/wall_broken/regime_flipped/net_gex_sign_flipped); level/
    -- direction/message mirror GexEvent's own fields verbatim (never re-derived);
    -- from_value/to_value are the natural before/after numeric pair for that
    -- event type (spot before/after the crossed level for flip_crossed/
    -- wall_broken; the gamma-flip level at each end for regime_flipped, since
    -- posture there is computed per-end against that end's OWN flip; net GEX
    -- dollars before/after for net_gex_sign_flipped) — see GexEvent's own
    -- from_value/to_value doc comment in polygon-options-gex.ts for exactly
    -- which pair each type carries, and null when an event type has no single
    -- natural numeric pair (never fabricated). detected_at is computeGexEvents'
    -- own "at" (the ISO timestamp of the sample where the cross was detected),
    -- kept separate from observed_at (this row's insert time) for the same
    -- staleness-vs-write-latency reason spx_engine_snapshots separates as_of
    -- from observed_at. Written by persistGexRegimeEvents (src/lib/providers/
    -- gex-regime-events.ts), throttled via its OWN per-(ticker, event
    -- type+direction) platform_meta state-transition cursor — DELIBERATELY
    -- INDEPENDENT of gex-alerts' Redis dedup key (different storage, different
    -- key namespace, different throttle granularity: this one persists EVERY
    -- distinct transition all day, not once per ET-date) so durable history and
    -- live-alert dedup can never suppress each other.
    CREATE TABLE IF NOT EXISTS gex_regime_events (
      id           BIGSERIAL PRIMARY KEY,
      observed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      session_date DATE NOT NULL,
      ticker       TEXT NOT NULL,
      event_type   TEXT NOT NULL,
      severity     TEXT NOT NULL,
      message      TEXT NOT NULL,
      level        NUMERIC,
      direction    TEXT,
      from_value   NUMERIC,
      to_value     NUMERIC,
      detected_at  TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_gex_regime_events_observed_at
      ON gex_regime_events (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gex_regime_events_ticker
      ON gex_regime_events (ticker, observed_at DESC);

    -- flow_anomaly_near_misses (task #131): durable near-miss/rejection log for
    -- HELIX's flow-anomaly detector (src/app/api/cron/market-regime-detector/
    -- flow-anomaly-detection.ts's detectFlowAnomalies, route.ts's dedup loop) — the
    -- HELIX analogue of spx_engine_snapshots/zerodte_scan_rejections above, for a
    -- THIRD, separate engine (5-min market-wide flow-anomaly scan, not SPX Slayer's
    -- single-instrument engine or 0DTE Command's multi-ticker setup scanner).
    -- detectFlowAnomalies computes real per-ticker metrics (max single print,
    -- call/put premium totals + skew ratio) for every ticker with recent HELIX
    -- flow, but only ever surfaces an anomaly once it clears a hard threshold
    -- (LARGE_PREMIUM_PRINT >= $2M single print, DIRECTIONAL_FLOW_SKEW >= 10:1 on
    -- $500k+ total premium) — a candidate that falls short left NO trace anywhere.
    -- Note table (NOT view, NOT column) note: this is a genuinely THIRD-different
    -- discard path from the sibling tables' single "gate rejected, continue" shape
    -- — reason distinguishes the TWO structurally different ways a computed
    -- candidate never reaches flow_anomalies: 'BELOW_THRESHOLD' (the metric itself
    -- never cleared the hard threshold; severity is null because the real detector
    -- never assigns one to a candidate that doesn't fire) vs 'DEDUP_SUPPRESSED'
    -- (the candidate DID clear its threshold — it's a fully-formed anomaly with a
    -- real severity — but route.ts's own 15-minute same-type+ticker dedup window
    -- already had a match, so the INSERT into flow_anomalies never ran). Conflating
    -- these two into one reason would make "why didn't X fire" unanswerable in
    -- exactly the two most common follow-up shapes members actually ask ("was it
    -- just below the bar" vs. "did it already fire recently and get suppressed").
    -- metric_value/threshold are cited in the SAME unit the real detector compares
    -- (dollars for LARGE_PREMIUM_PRINT, a ratio for DIRECTIONAL_FLOW_SKEW — see
    -- flow-anomaly-detection.ts's FlowAnomaly.metric_value doc for why the plain
    -- premium column alone is the wrong unit for a skew row). Written by
    -- persistFlowAnomalyNearMisses (src/lib/platform/flow-anomaly-near-misses.ts),
    -- throttled via the SAME per-ticker platform_meta JSON-cursor idiom
    -- persistZeroDteRejections uses (many simultaneous candidate tickers per tick,
    -- not one instrument) — see that file's module doc for the full reasoning.
    CREATE TABLE IF NOT EXISTS flow_anomaly_near_misses (
      id            BIGSERIAL PRIMARY KEY,
      observed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      anomaly_type  TEXT NOT NULL,
      ticker        TEXT,
      reason        TEXT NOT NULL,
      metric_value  NUMERIC NOT NULL,
      threshold     NUMERIC NOT NULL,
      premium       NUMERIC,
      direction     TEXT,
      severity      TEXT,
      detail        TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_flow_anomaly_near_misses_observed_at
      ON flow_anomaly_near_misses (observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_flow_anomaly_near_misses_ticker
      ON flow_anomaly_near_misses (ticker, observed_at DESC);
  `);

  // God-tier tables (004_god_tier_features.sql) — inlined for ECS standalone cold starts.
  await p.query(`
    CREATE TABLE IF NOT EXISTS market_regime (
      id BIGSERIAL PRIMARY KEY,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      gex_regime TEXT NOT NULL,
      vol_regime TEXT NOT NULL,
      trend_regime TEXT NOT NULL,
      flow_regime TEXT NOT NULL,
      composite TEXT NOT NULL,
      playbook TEXT,
      net_gex NUMERIC,
      iv_percentile NUMERIC,
      above_vwap BOOLEAN,
      flow_ratio NUMERIC,
      raw JSONB
    );
    CREATE INDEX IF NOT EXISTS market_regime_captured_at_idx ON market_regime(captured_at DESC);

    CREATE TABLE IF NOT EXISTS flow_anomalies (
      id BIGSERIAL PRIMARY KEY,
      detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      anomaly_type TEXT NOT NULL,
      ticker TEXT,
      detail TEXT NOT NULL,
      premium NUMERIC,
      direction TEXT,
      severity TEXT NOT NULL,
      raw JSONB
    );
    CREATE INDEX IF NOT EXISTS flow_anomalies_detected_at_idx ON flow_anomalies(detected_at DESC);
    CREATE INDEX IF NOT EXISTS flow_anomalies_severity_idx ON flow_anomalies(severity, detected_at DESC);

    CREATE TABLE IF NOT EXISTS coaching_alerts (
      id BIGSERIAL PRIMARY KEY,
      generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      trigger_type TEXT NOT NULL,
      alert_text TEXT NOT NULL,
      urgency TEXT NOT NULL,
      spx_price NUMERIC,
      call_wall NUMERIC,
      put_wall NUMERIC,
      vwap NUMERIC,
      for_longs BOOLEAN DEFAULT true,
      for_shorts BOOLEAN DEFAULT false,
      raw JSONB
    );
    CREATE INDEX IF NOT EXISTS coaching_alerts_generated_at_idx ON coaching_alerts(generated_at DESC);

    CREATE TABLE IF NOT EXISTS platform_briefs (
      id BIGSERIAL PRIMARY KEY,
      published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      brief_date DATE NOT NULL,
      brief_type TEXT NOT NULL,
      content TEXT NOT NULL,
      spx_price NUMERIC,
      call_wall NUMERIC,
      put_wall NUMERIC,
      king_strike NUMERIC,
      net_gex NUMERIC,
      gex_bias TEXT,
      metadata JSONB,
      UNIQUE(brief_date, brief_type)
    );
    CREATE INDEX IF NOT EXISTS platform_briefs_date_type_idx ON platform_briefs(brief_date DESC, brief_type);

    CREATE TABLE IF NOT EXISTS signal_events (
      id BIGSERIAL PRIMARY KEY,
      fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      signal_source TEXT NOT NULL,
      signal_type TEXT NOT NULL,
      grade TEXT,
      spx_price NUMERIC,
      call_wall NUMERIC,
      put_wall NUMERIC,
      confluence_score NUMERIC,
      ticker TEXT,
      strike NUMERIC,
      expiry TEXT,
      option_type TEXT,
      entry_mark NUMERIC,
      metadata JSONB
    );
    CREATE INDEX IF NOT EXISTS signal_events_fired_at_idx ON signal_events(fired_at DESC);
    CREATE INDEX IF NOT EXISTS signal_events_source_idx ON signal_events(signal_source, fired_at DESC);

    CREATE TABLE IF NOT EXISTS signal_outcomes (
      id BIGSERIAL PRIMARY KEY,
      signal_event_id BIGINT REFERENCES signal_events(id) ON DELETE CASCADE,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      checkpoint TEXT NOT NULL,
      price_at_checkpoint NUMERIC,
      price_change NUMERIC,
      direction_correct BOOLEAN,
      pnl_pct NUMERIC,
      outcome TEXT
    );
    CREATE INDEX IF NOT EXISTS signal_outcomes_event_idx ON signal_outcomes(signal_event_id, checkpoint);
  `);

  // Vector wall-history durable write-through (007_vector_wall_history.sql) — inlined for
  // ECS standalone cold starts. Mirrors the Redis-only rail so it survives Redis restarts
  // and keeps ~90 days of past sessions for replay. UNIQUE(ticker, session_ymd, bucket_time)
  // makes the recorder's per-bucket upsert idempotent; pruned to 90 days by db-cleanup.
  await p.query(`
    CREATE TABLE IF NOT EXISTS vector_wall_history (
      id BIGSERIAL PRIMARY KEY,
      ticker TEXT NOT NULL,
      session_ymd DATE NOT NULL,
      bucket_time BIGINT NOT NULL,
      walls JSONB NOT NULL,
      gamma_flip DOUBLE PRECISION,
      vex_walls JSONB,
      vex_flip DOUBLE PRECISION,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (ticker, session_ymd, bucket_time)
    );
    CREATE INDEX IF NOT EXISTS vector_wall_history_lookup_idx ON vector_wall_history (ticker, session_ymd, bucket_time);
    CREATE INDEX IF NOT EXISTS vector_wall_history_updated_at_idx ON vector_wall_history (updated_at DESC);
  `);
  // Vector contract-pick closures — advisory Don't buy events for system analysis (Night Hawk Vector tab).
  await p.query(`
    CREATE TABLE IF NOT EXISTS vector_pick_closures (
      id BIGSERIAL PRIMARY KEY,
      commit_key TEXT NOT NULL,
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      occ TEXT NOT NULL,
      side TEXT NOT NULL,
      strike NUMERIC NOT NULL,
      expiry DATE NOT NULL,
      rank INT,
      label TEXT,
      role TEXT,
      entry_mid NUMERIC,
      close_mid NUMERIC,
      premium_pct_from_entry NUMERIC,
      close_reason TEXT NOT NULL,
      setup_invalidated BOOLEAN NOT NULL DEFAULT FALSE,
      spot NUMERIC,
      vector_play JSONB,
      pick_context JSONB,
      closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_vector_pick_closures_commit_key
    ON vector_pick_closures(commit_key);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_vector_pick_closures_session
    ON vector_pick_closures(session_date DESC, ticker);
  `);
  // Vector pick leaders — server sweep of ranked contract picks + live P&L (Night Hawk winners lane).
  await p.query(`
    CREATE TABLE IF NOT EXISTS vector_pick_leaders (
      id BIGSERIAL PRIMARY KEY,
      leader_key TEXT NOT NULL,
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      occ TEXT NOT NULL,
      side TEXT NOT NULL,
      strike NUMERIC NOT NULL,
      expiry DATE NOT NULL,
      rank INT,
      label TEXT,
      role TEXT,
      entry_mid NUMERIC,
      live_mid NUMERIC,
      premium_pct_from_entry NUMERIC,
      peak_premium_pct NUMERIC,
      action_status TEXT NOT NULL,
      action_reason TEXT NOT NULL,
      setup_invalidated BOOLEAN NOT NULL DEFAULT FALSE,
      spot NUMERIC,
      vector_play JSONB,
      pick_context JSONB,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_vector_pick_leaders_key
    ON vector_pick_leaders(leader_key);
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_vector_pick_leaders_session_pct
    ON vector_pick_leaders(session_date DESC, premium_pct_from_entry DESC NULLS LAST);
  `);
  await p.query(`
    ALTER TABLE largo_messages
    ADD COLUMN IF NOT EXISTS tool_results JSONB;
  `);
  await p.query(`
    ALTER TABLE largo_sessions
    ADD COLUMN IF NOT EXISTS metadata JSONB DEFAULT '{}'::jsonb;
  `);

  // Helix signal-outcome ledger (008_helix_signal_outcomes.sql) — inlined for ECS
  // standalone cold starts. Dedicated per-feature table (NOT the dead generic
  // signal_events/signal_outcomes bridge — see that file's header comment for why).
  // UNIQUE(signal_type, ticker, window_start) makes the recorder's insert idempotent
  // across cron runs that re-scan an overlapping window.
  await p.query(`
    CREATE TABLE IF NOT EXISTS helix_signal_outcomes (
      id BIGSERIAL PRIMARY KEY,
      signal_type TEXT NOT NULL CHECK (signal_type IN ('velocity_spike', 'split_flow')),
      ticker TEXT NOT NULL,
      window_start TIMESTAMPTZ NOT NULL,
      fired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      direction TEXT,
      context JSONB,
      price_at_fire NUMERIC,
      price_5m NUMERIC,
      price_15m NUMERIC,
      price_1h NUMERIC,
      outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'continued', 'reversed', 'flat')),
      created_at TIMESTAMPTZ DEFAULT NOW(),
      UNIQUE (signal_type, ticker, window_start)
    );
    CREATE INDEX IF NOT EXISTS idx_helix_signal_outcomes_pending
      ON helix_signal_outcomes(fired_at) WHERE outcome = 'pending';
    CREATE INDEX IF NOT EXISTS idx_helix_signal_outcomes_ticker
      ON helix_signal_outcomes(ticker, fired_at DESC);
  `);

  // ─────────────────────────────────────────────────────────────────────────────
  // Night Hawk SWING engine ledger (docs/audit/SWING-ENGINE.md §3.3, PR-10).
  //
  // Three tables — the greenfield persistence artifact every swing IO shell and all
  // grading depend on. Schema-only in PR-10: nothing writes yet (PR-11 is the first
  // writer). Three load-bearing invariants are baked into the DDL/accessors so they
  // survive even a careless writer:
  //
  //   1. ROLL CHAIN — a swing thesis is never overwritten across a roll. A roll =
  //      close+grade the parent (terminal ROLLED, realized_pnl_pct frozen) + insert a
  //      NEW linked child. root_position_id/parent_position_id/roll_seq thread the
  //      chain; the root row carries root_position_id = NULL (it IS the root) so
  //      fetchSwingPositionChain(root) = `id = root OR root_position_id = root`
  //      ORDER BY roll_seq. A loss on leg N can never be netted away by a winning
  //      leg N+1 (each leg keeps its own frozen grade).
  //
  //   2. FIRST-WRITE-WINS PINNING — entry_context/gate_calibration_json/feature_vector/
  //      plan_json capture what the desk/gates/features looked like AT COMMIT. A later
  //      refresh tick must NEVER re-stamp them with hindsight, so insertSwingPosition
  //      upserts on commit_key and COALESCE-pins every pinned column
  //      (`col = COALESCE(swing_positions.col, EXCLUDED.col)` — see coalescePinnedColumns).
  //      scale_out_grade is pinned the same way (pinSwingScaleOutGrade, WHERE ... IS NULL).
  //      Same discipline as zerodte_setup_log's plan_json/entry_context/feature_vector.
  //
  //   3. MONOTONIC STATUS — status only moves forward along the ladder
  //      PENDING < OPEN = HOLD < TRIM < {CLOSED, ROLLED terminal}. Two independent
  //      writers (cron sync + live-marks lane) share updateSwingLiveState, each with a
  //      possibly-stale row snapshot, so the regression guard lives IN the SQL CASE
  //      (a JS-side check reads a status that may already be stale) — mirrors the 0DTE
  //      one-way commit door (updateZeroDteLiveState). The pure
  //      isMonotonicSwingStatusTransition mirrors that CASE for unit testing.
  //
  // Underlying-terms thesis (thesis_invalidation_px/target_underlying_px) + premium
  // latches (peak/trough) + underlying MFE/MAE let the multi-truth grader
  // (swing/grade.ts) score execution/path/thesis/management/financial off one row.
  await p.query(`
    CREATE TABLE IF NOT EXISTS swing_positions (
      id BIGSERIAL PRIMARY KEY,
      -- Idempotency + first-write-wins target: PR-11 supplies a stable commit token
      -- (e.g. session:ticker:sub_lane:direction, and a fresh token per roll) so a
      -- re-running scan upserts the SAME row instead of duplicating a commit.
      commit_key TEXT NOT NULL,
      -- Roll chain (invariant #1). root NULL on the chain's first leg (it is the root).
      root_position_id BIGINT,
      parent_position_id BIGINT,
      roll_seq INT NOT NULL DEFAULT 0,
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      direction TEXT NOT NULL,
      sub_lane TEXT NOT NULL,
      archetype TEXT,
      -- Flow provenance: the top-flow strike the ranker SAW (never necessarily picked;
      -- SEV-4 — the swing instrument is a 0.50–0.75Δ directional contract, not the flow strike).
      top_flow_strike NUMERIC,
      -- The contract the ranker actually chose.
      contract_strike NUMERIC,
      contract_expiry DATE,
      contract_type TEXT,
      contract_occ TEXT,
      contract_delta NUMERIC,
      -- Thesis is expressed in UNDERLYING terms (structural stop + target), not premium.
      entry_underlying_px NUMERIC,
      thesis_invalidation_px NUMERIC,
      target_underlying_px NUMERIC,
      -- Premium latches (contract mark since commit) — running peak/trough.
      entry_premium NUMERIC,
      last_mark NUMERIC,
      -- Stamped only when a real quote lands (see updateZeroDteLiveState's comment).
      last_mark_at TIMESTAMPTZ,
      peak_premium NUMERIC,
      trough_premium NUMERIC,
      -- Underlying-terms maximum favorable / adverse excursion.
      underlying_mfe NUMERIC,
      underlying_mae NUMERIC,
      -- Frozen at close/roll — a leg's realized return can never be re-litigated.
      realized_pnl_pct NUMERIC,
      -- COALESCE-pinned at first write (invariant #2): commit-time context blobs.
      entry_context JSONB,
      gate_calibration_json JSONB,
      feature_vector JSONB,
      plan_json JSONB,
      -- Grades. scale_out_grade first-write-wins; grade_json is the multi-truth grade;
      -- legacy_grade preserves a prior grader's verdict across a methodology change.
      scale_out_grade JSONB,
      grade_json JSONB,
      grade_methodology TEXT,
      legacy_grade JSONB,
      -- Monotonic lifecycle (invariant #3). PENDING is the pre-commit rung.
      status TEXT NOT NULL DEFAULT 'PENDING',
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      committed_at TIMESTAMPTZ,
      closed_at TIMESTAMPTZ,
      graded_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_swing_positions_commit_key ON swing_positions(commit_key)`);
  // FINDINGS 2026-07-24 (SEV-2, fail-open status guard): the monotonic status ladder is enforced in the
  // updateSwingLiveState CASE, but nothing at the SCHEMA level stopped a buggy writer from persisting a
  // status OFF the ladder (a typo like 'CLOSE'/'ROLL', or a status invented by a future caller). A DB CHECK
  // is the last line of defense — a value off the ladder is rejected at write time regardless of which
  // accessor wrote it. Idempotent add (Postgres has no `ADD CONSTRAINT IF NOT EXISTS` for CHECK) via the
  // standard catch-duplicate_object DO block, so a migration re-run is a no-op.
  await p.query(`
    DO $$ BEGIN
      ALTER TABLE swing_positions ADD CONSTRAINT swing_positions_status_ck
        CHECK (status IN ('PENDING','OPEN','HOLD','TRIM','CLOSED','ROLLED'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);
  // Open-book scan: the active positions the manager/refresh loop walks each tick.
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_swing_positions_open
    ON swing_positions(status, session_date DESC)
    WHERE status NOT IN ('CLOSED','ROLLED');
  `);
  // Ungraded terminal rows the lazy grader picks up.
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_swing_positions_ungraded
    ON swing_positions(session_date DESC)
    WHERE graded_at IS NULL AND status IN ('CLOSED','ROLLED');
  `);
  // Roll-chain walk (fetchSwingPositionChain) + range/feature reads.
  await p.query(`CREATE INDEX IF NOT EXISTS idx_swing_positions_root ON swing_positions(root_position_id, roll_seq)`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_swing_positions_session ON swing_positions(session_date DESC)`);
  // FINDINGS 2026-07-24 (SEV-4, missing index): fetchGradedSwingFeatureRows scans WHERE graded_at IS NOT NULL
  // AND feature_vector IS NOT NULL ORDER BY session_date DESC — the feature store's hot read. Without a
  // matching partial index it degrades to a seq-scan + sort as the ledger grows. A partial index on
  // session_date DESC over exactly that predicate serves the read directly (index-ordered, pre-filtered).
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_swing_positions_graded_features
    ON swing_positions(session_date DESC)
    WHERE graded_at IS NOT NULL AND feature_vector IS NOT NULL;
  `);
  // FINDINGS 2026-08-06 (SEV-2, unbracketed watermarks): peak_premium/trough_premium are the running
  // high/low-water marks of the contract's premium SINCE COMMIT, but they were left NULL at insert and
  // only started accumulating on the FIRST successful updateSwingLiveState latch. Normally that is
  // seconds-to-minutes after commit and the gap is invisible — but the 42P08 outage (fixed in #1792)
  // blocked EVERY latch for days, so the series on the live book began at a post-outage mark instead
  // of at entry. Live proof from prod 2026-08-06 22:04 UTC: SPCX peak_premium 11.58 BELOW its
  // entry_premium 16.68, and MSFT trough_premium 23.08 ABOVE its entry 14.40 — arithmetically
  // impossible for watermarks that had been ratcheting since the position opened.
  //
  // The entry premium IS an observed mark of that contract (the one it was bought at), so bracketing
  // the watermarks around it is a repair, not a fabrication. This converge-in-place backfill only ever
  // WIDENS the bracket (GREATEST for peak, LEAST for trough) — it can never narrow a genuinely-ratcheted
  // extreme, and its WHERE clause makes it a no-op once converged, so re-running it on every boot is free.
  await p.query(`
    UPDATE swing_positions
       SET peak_premium = GREATEST(COALESCE(peak_premium, entry_premium), entry_premium),
           trough_premium = LEAST(COALESCE(trough_premium, entry_premium), entry_premium)
     WHERE entry_premium IS NOT NULL
       AND (peak_premium IS NULL
            OR trough_premium IS NULL
            OR peak_premium < entry_premium
            OR trough_premium > entry_premium);
  `);
  // FINDINGS 2026-09-11 (SEV-2, unbracketed watermarks at EXIT): the fix above only brackets
  // peak/trough_premium around ENTRY. Those columns are latched ONLY during RTH, on a 15-minute
  // cadence (swing-active-refresh's updateSwingLiveState), so they can never see an overnight/
  // pre-market gap or an intrabar move between polls — a CLOSED position's REALIZED exit can
  // land outside the very range its own command-deck card presents as "the full excursion since
  // entry" (PlayTerminal.tsx's Peak/Trough caption). Live proof 2026-09-11: AAPL (positionId 36)
  // showed trough -30.5% while its actual realized exit was -56.2%; INTC/MSTR/CCI/IGV all showed
  // the same shape the same window. Same repair discipline as the entry-premium fix above: only
  // WIDENS (GREATEST/LEAST), never narrows a genuinely-ratcheted extreme; the WHERE clause makes
  // it a no-op once converged, so it is safe (and cheap) to re-run on every boot. Going forward,
  // gradeSwingPosition itself performs the same widening at grade time (mirrored in the pure
  // swingGradeWatermarkBracket helper below) so newly-closed rows never regress into this state —
  // this migration only needs to repair rows graded before that fix shipped.
  await p.query(`
    UPDATE swing_positions
       SET peak_premium = GREATEST(peak_premium, entry_premium * (1 + realized_pnl_pct / 100.0)),
           trough_premium = LEAST(trough_premium, entry_premium * (1 + realized_pnl_pct / 100.0))
     WHERE entry_premium IS NOT NULL
       AND realized_pnl_pct IS NOT NULL
       AND graded_at IS NOT NULL
       AND (peak_premium < entry_premium * (1 + realized_pnl_pct / 100.0)
            OR trough_premium > entry_premium * (1 + realized_pnl_pct / 100.0));
  `);
  // FINDINGS 2026-10-17 (Ask Largo standing mandate): `gradeSwingPosition`'s `exit_mark` param
  // (this session) latches the grading tick's own mark onto `last_mark`/`last_mark_at` so a closed
  // row's `contract.mid` (closed-plays.ts:198 `mid: row.last_mark`) can never again disagree with
  // its own `exitPnlPct` — but that guard only protects rows graded AFTER it shipped. Every row
  // graded before it is an unrepaired historical mismatch: `last_mark` is whatever the LAST live
  // 15-min RTH latch happened to catch before the position closed, which has nothing to do with
  // the real exit fill (the mechanical trough/peak-bracketed stop/target price `realized_pnl_pct`
  // is actually computed from). Live proof, 100% of the 19-row closed deck as of 2026-10-17: BE
  // entry 17.95, last_mark 36.65 (implies +104.2%) vs the real exitPnlPct +70.61% (33.6pp gap);
  // INTC entry 4.72, last_mark 3.00 (implies -36.4%) vs real -73.12% (36.7pp gap); TSLA entry
  // 15.95, last_mark 11.78 (implies -26.1%) vs real -32.76%. Member impact: PlayTerminal.tsx labels
  // this field "Live mark" directly beside the correct P&L% badge on a CLOSED card, so every one of
  // these rows shows a mark that visibly contradicts its own P&L%.
  //
  // Same converge-in-place discipline as the two backfills above, with one necessary difference:
  // peak/trough above only ever WIDEN a range (GREATEST/LEAST are safe in any direction), but
  // `last_mark` is a single point value being REPLACED outright by the one the row's own frozen
  // entry_premium/realized_pnl_pct already prove is correct — not a widen, a correction. The WHERE
  // clause (a >1-cent disagreement, past ordinary float/rounding noise) still makes it a no-op once
  // converged, so it stays safe and cheap to re-run on every boot. `last_mark_at` is unconditionally
  // backdated to `graded_at` (when this corrected value was actually established), never `NOW()`
  // and never left at whatever earlier pre-close live latch it previously held — leaving a stale
  // `last_mark_at` next to a now-corrected `last_mark` would itself be a fresh instance of the
  // exact mark/timestamp mismatch this migration exists to repair. Covers CLOSED and ROLLED alike — a rolled
  // PARENT leg's grade freeze (roll-plan.ts's `gradeParentFromMark`) latches the identical
  // entry/mark/realized_pnl_pct triple through this same gradeSwingPosition call, so a rolled
  // parent graded before the fix carries the identical mismatch even though it never reaches the
  // member-facing closed deck directly (closedDeckSourceFromRow gates on status === 'CLOSED').
  await p.query(`
    UPDATE swing_positions
       SET last_mark = entry_premium * (1 + realized_pnl_pct / 100.0),
           last_mark_at = graded_at
     WHERE status IN ('CLOSED', 'ROLLED')
       AND entry_premium IS NOT NULL
       AND entry_premium > 0
       AND realized_pnl_pct IS NOT NULL
       AND graded_at IS NOT NULL
       AND ABS(COALESCE(last_mark, 0) - entry_premium * (1 + realized_pnl_pct / 100.0)) > 0.01;
  `);

  // ── swing_shadow_positions (2026-08-06, member-authorized) — a DELIBERATELY SEPARATE table, never
  // read by fetchOpenSwingPositions/active-refresh/the member board. A candidate that clears every
  // open-ability check (direction/contract/premium/sub-lane) but is turned away by a REAL-TIME risk
  // gate (armed budget or book-percent caps — never idempotency, since an already-open name is already
  // being traded for real) gets a shadow row here instead: same commit-time snapshot shape, zero real
  // capital, tracked so the calibration ladder can grade what the risk gates turned away without ever
  // being confused for (or contaminating the math of) a real position. Intentionally simpler than
  // swing_positions — no roll chain, no pinned-column upsert dance — since a shadow row is a one-shot
  // snapshot of "would have opened here," not a managed live position.
  await p.query(`
    CREATE TABLE IF NOT EXISTS swing_shadow_positions (
      id BIGSERIAL PRIMARY KEY,
      commit_key TEXT NOT NULL,
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      direction TEXT NOT NULL,
      sub_lane TEXT NOT NULL,
      archetype TEXT,
      contract_strike NUMERIC,
      contract_expiry DATE,
      contract_type TEXT,
      contract_occ TEXT,
      contract_delta NUMERIC,
      entry_underlying_px NUMERIC,
      thesis_invalidation_px NUMERIC,
      target_underlying_px NUMERIC,
      entry_premium NUMERIC,
      last_mark NUMERIC,
      peak_premium NUMERIC,
      trough_premium NUMERIC,
      realized_pnl_pct NUMERIC,
      -- Why this candidate was blocked from a REAL open (e.g. "budget:per_position_loss",
      -- "cap:max_same_week_expiry") — the whole reason this row exists instead of a real one.
      blocked_by TEXT[] NOT NULL DEFAULT '{}',
      entry_context JSONB,
      gate_calibration_json JSONB,
      feature_vector JSONB,
      status TEXT NOT NULL DEFAULT 'OPEN',
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ,
      graded_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_swing_shadow_positions_commit_key ON swing_shadow_positions(commit_key)`);
  await p.query(`
    DO $$ BEGIN
      ALTER TABLE swing_shadow_positions ADD CONSTRAINT swing_shadow_positions_status_ck
        CHECK (status IN ('OPEN','CLOSED'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_swing_shadow_positions_open ON swing_shadow_positions(status, session_date DESC) WHERE status = 'OPEN'`);

  // Append-only longitudinal series: one row per observation of a live position, never
  // upserted (each tick is evidence of the path, not a correction of the last). The
  // multi-truth grader + trajectory studies (PR-14) join this series to the outcome.
  await p.query(`
    CREATE TABLE IF NOT EXISTS swing_position_snapshots (
      id BIGSERIAL PRIMARY KEY,
      position_id BIGINT NOT NULL REFERENCES swing_positions(id) ON DELETE CASCADE,
      snapshot_kind TEXT NOT NULL,
      dte_remaining INT,
      underlying_px NUMERIC,
      option_mark NUMERIC,
      running_mfe NUMERIC,
      running_mae NUMERIC,
      thesis_state TEXT,
      feature_vector JSONB,
      event_json JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_swing_snapshots_position
    ON swing_position_snapshots(position_id, created_at ASC);
  `);

  // Pre-commit persistence memory: accretes one observation per scan per (ticker,
  // direction). The engine only promotes a candidate to WATCH once its thesis has
  // PERSISTED across sessions (distinct_session_days) — never on a lone print. Once
  // promoted, promoted_position_id links to the committed position; fadeStaleAccum
  // clears candidates that stopped showing up.
  await p.query(`
    CREATE TABLE IF NOT EXISTS swing_candidate_accumulation (
      ticker TEXT NOT NULL,
      direction TEXT NOT NULL,
      -- Thesis identity (FINDINGS 2026-07-30): PK includes archetype so Mon FLOW_ACCUMULATION and Tue
      -- MEAN_REVERSION on the same NVDA long do NOT share persistence history. UNCLASSIFIED = live-flow /
      -- pre-classify sightings that must not merge into a classified thesis.
      archetype TEXT NOT NULL DEFAULT 'UNCLASSIFIED',
      observation_count INT NOT NULL DEFAULT 0,
      distinct_session_days INT NOT NULL DEFAULT 0,
      last_session_day DATE,
      phases_seen JSONB NOT NULL DEFAULT '[]'::jsonb,
      promoted_position_id BIGINT,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (ticker, direction, archetype)
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_swing_accum_active
    ON swing_candidate_accumulation(last_seen_at DESC)
    WHERE promoted_position_id IS NULL;
  `);
  // signal_kinds: the SCREEN PROVENANCE a candidate surfaced under (FLOW / STRUCTURE / CATALYST — the Tier-0
  // screens + a grounded catalyst), the anti-lone-print CORROBORATION set for event archetypes. Distinct from
  // phases_seen (the cadence phase/channel: POST_CLOSE / LIVE_FLOW) — corroboration must count independent
  // signal KINDS, not the same evidence re-seen across cadence windows. Added as a separate column so a legacy
  // phases_seen (which stored cadence phases) can never be mis-read as two independent signals.
  await p.query(`
    ALTER TABLE swing_candidate_accumulation
    ADD COLUMN IF NOT EXISTS signal_kinds JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);
  // last_session_signal_kinds: corroboration counts kinds seen on the LATEST session_day only — lifetime
  // signal_kinds stays provenance; counting the union across days let Mon FLOW + Tue STRUCTURE falsely
  // corroborate within one session (FINDINGS 2026-07-30 P0 #2).
  await p.query(`
    ALTER TABLE swing_candidate_accumulation
    ADD COLUMN IF NOT EXISTS last_session_signal_kinds JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);
  // Migrate legacy PK (ticker, direction) → (ticker, direction, archetype). Existing rows land in
  // UNCLASSIFIED (honest: their archetype was never stored). Classified discovery observations start
  // fresh under their real archetype and cannot inherit that shared history.
  await p.query(`
    ALTER TABLE swing_candidate_accumulation
    ADD COLUMN IF NOT EXISTS archetype TEXT NOT NULL DEFAULT 'UNCLASSIFIED';
  `);
  await p.query(`
    DO $swing_accum_thesis_pk$
    BEGIN
      IF EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON c.conrelid = t.oid
         WHERE t.relname = 'swing_candidate_accumulation'
           AND c.contype = 'p'
           AND pg_get_constraintdef(c.oid) NOT LIKE '%archetype%'
      ) THEN
        ALTER TABLE swing_candidate_accumulation
          DROP CONSTRAINT swing_candidate_accumulation_pkey;
      END IF;
      IF NOT EXISTS (
        SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON c.conrelid = t.oid
         WHERE t.relname = 'swing_candidate_accumulation'
           AND c.contype = 'p'
      ) THEN
        ALTER TABLE swing_candidate_accumulation
          ADD CONSTRAINT swing_candidate_accumulation_pkey
          PRIMARY KEY (ticker, direction, archetype);
      END IF;
    END
    $swing_accum_thesis_pk$;
  `);
  // ENGINE B — banger_positions (009_banger_positions.sql), inlined for ECS standalone cold starts.
  // Whole-market weekly banger discovery + live mechanical scale-out tracking — a SEPARATE horizon from
  // swing_positions (multi-session underlying-terms thesis + roll chain). See that file's header for the
  // why-not-reuse-swing_positions rationale. Modeled after swing_positions' idempotency (commit_key
  // unique upsert) + monotonic status-ladder (schema CHECK as the last line of defense) patterns.
  await p.query(`
    CREATE TABLE IF NOT EXISTS banger_positions (
      id BIGSERIAL PRIMARY KEY,
      commit_key TEXT NOT NULL,
      session_date DATE NOT NULL,
      ticker TEXT NOT NULL,
      discovery_gain NUMERIC,
      discovery_vol NUMERIC,
      discovery_dollar_vol NUMERIC,
      discovery_close_strength NUMERIC,
      contract_strike NUMERIC NOT NULL,
      contract_expiry DATE NOT NULL,
      contract_occ TEXT NOT NULL,
      entry_premium NUMERIC NOT NULL,
      last_mark NUMERIC,
      peak_premium NUMERIC,
      scaled_already BOOLEAN NOT NULL DEFAULT FALSE,
      scale_out_action TEXT,
      scale_out_reason TEXT,
      partial_realized_premium NUMERIC,
      realized_pnl_pct NUMERIC,
      realized_pnl_usd NUMERIC,
      entry_context JSONB,
      status TEXT NOT NULL DEFAULT 'OPEN',
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      committed_at TIMESTAMPTZ,
      closed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_banger_positions_commit_key ON banger_positions(commit_key)`);
  await p.query(`
    DO $$ BEGIN
      ALTER TABLE banger_positions ADD CONSTRAINT banger_positions_status_ck
        CHECK (status IN ('OPEN', 'PARTIAL', 'CLOSED_RUNNER', 'STOPPED'));
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_banger_positions_open
    ON banger_positions(status, session_date DESC)
    WHERE status NOT IN ('CLOSED_RUNNER', 'STOPPED');
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_banger_positions_session ON banger_positions(session_date DESC)`);
  // FINDINGS 2026-09-11: banger_positions never carried a per-MARK timestamp — only a generic
  // `updated_at` that updateBangerLiveState stamps on EVERY tick regardless of whether a fresh
  // mark actually landed ($3 IS NOT NULL or not), so it can't distinguish "quoted just now" from
  // "some other field changed, mark untouched". swing_positions solved this exact problem with its
  // own CASE-guarded `last_mark_at` (see the ALTER above and updateSwingLiveState) — banger never
  // got the same column, so horizonPlayFromBangerPosition (banger-lane-merge.ts) has always served
  // its HorizonPlay with NO markAsOf at all. Since Engine B banger positions are folded into the
  // Swing lane's MANAGING/SCALING_OUT sections (mergeBangerPositionsIntoSwingPlays) and today make
  // up the large majority of that lane's live book, every consumer of mark freshness for that
  // majority — the swing-e2e-healthcheck Stage F staleness check AND Ask Largo's play-brief mark
  // narrative alike — has been silently blind for every banger-origin live position: mark=<value>
  // age=unknown, indistinguishable from "genuinely unknown" even when the mark is one tick old.
  // Mirrors swing_positions' own last_mark_at column + CASE-guarded stamp exactly.
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS last_mark_at TIMESTAMPTZ;
  `);
  // FINDINGS 2026-09-21 (Ask Largo/Night Hawk Swings audit): banger_positions only ever tracked
  // peak_premium (the running MAXIMUM mark since entry) — there was no trough_premium column at
  // all, unlike swing_positions which has always latched BOTH peak and trough (see the
  // peak_premium/trough_premium GREATEST/LEAST pair a few hundred lines up). Since Engine B
  // banger positions are folded into the Swing lane (banger-lane-merge.ts) and Ask Largo's
  // play-brief reads trough_premium for the Position card's "Trough" line and the closed-play
  // "Drawdown before outcome" narrative, every BANGER-origin swing play showed "Trough: —" — not
  // because the data was unavailable, but because the column that would hold it never existed.
  // Adding it here (mirrors the last_mark_at ALTER immediately above) and latching it in
  // updateBangerLiveState (positions-db.ts) lets it start filling on the very next live tick;
  // rows written before this migration keep trough_premium NULL, same honest-absence behavior
  // the play-brief already handles (never fabricated).
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS trough_premium NUMERIC;
  `);
  // FINDINGS 2026-10-08 (Ask Largo/Night Hawk Swings mark staleness): swing_position_snapshots
  // stored option marks but never recorded WHEN each mark was obtained, so positions served without
  // a fresh manage event quote showed age=unknown even when they had marks. Recording the timestamp
  // of when the mark was loaded gives the health check and brief narratives honest freshness info.
  // Mirrors swing_positions' own last_mark_at column but per-snapshot for fine-grained tracking.
  await p.query(`
    ALTER TABLE swing_position_snapshots ADD COLUMN IF NOT EXISTS mark_as_of TIMESTAMPTZ;
  `);
  // FINDINGS 2026-10-09 (Ask Largo standing mandate — same SEV-2 shape FINDINGS 2026-08-06 already
  // fixed on the swing_positions side, never ported here): horizonPlayFromBangerPosition
  // (banger-lane-merge.ts) has ALWAYS hardcoded bid/ask/openInterest/delta/gamma/theta/vega/iv to
  // null/0 on every committed BANGER-origin contract, regardless of what the provider actually
  // quotes — not because the data is unavailable, but because nowhere on this row was there a
  // column to hold it. The data is not even an extra fetch: banger-live-sync's cron ALREADY calls
  // fetchOptionsUnifiedSnapshot every tick and already has the full snapshot (bid/ask/OI/greeks) in
  // scope the moment it builds `banger_quote_tick_log` rows (quote-tick-log.ts) from the exact same
  // `snap` — it was captured for a historical research log and then discarded for the LIVE row.
  // Since Engine B banger positions are the large majority of the committed Swing book (today's
  // live snapshot: ~91 of ~92 committed SWING rows are BANGER-origin, 0 native), this is not a
  // one-ticker gap — it is the default experience for most of what a member/Ask Largo sees on the
  // Swing desk's Position panel and GEX/greeks surfaces. Columns added here (updateBangerQuoteFields,
  // positions-db.ts) are purely additive carriage, same discipline as last_mark_at/trough_premium
  // above and the native swing `quote` field (live-plays.ts/manage-sync.ts): never read by the
  // scale-out DECISION path (deriveScaleOutAction still reads only `mark`), evidence/display only.
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS bid NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS ask NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS open_interest NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS quote_delta NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS quote_gamma NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS quote_theta NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS quote_vega NUMERIC;
  `);
  await p.query(`
    ALTER TABLE banger_positions ADD COLUMN IF NOT EXISTS quote_iv NUMERIC;
  `);
  // FINDINGS 2026-10-15 (Ask Largo/Night Hawk Swings standing mandate): banger_positions has the
  // EXACT SAME SEV-2 unbracketed-watermark shape FINDINGS 2026-08-06 already fixed on
  // swing_positions (see the converge-in-place UPDATE a few hundred lines up) — never ported to
  // this sibling table. insertBangerPosition never seeded peak_premium/trough_premium at INSERT,
  // and updateBangerLiveState's ratchet (positions-db.ts) only ever seeds them from
  // COALESCE(peak_premium, $3)/(trough_premium, $3) — the FIRST OBSERVED MARK, not entry_premium.
  // A position whose contract gapped against it before the first live-sync tick ever sampled it
  // therefore seeded peak_premium BELOW its own entry (or trough_premium ABOVE it) —
  // arithmetically impossible for a watermark that is supposed to bracket the contract's whole
  // life since entry, since the entry fill itself IS an observed mark of that contract.
  // Live proof 2026-10-15 (Ask Largo play-brief sweep, GET /api/market/nighthawk/horizons?view=
  // swings): 7 real committed rows (SLS/METU/SNXX/MUU/ALAB/CBRS/WDC) showed
  // peak_premium < entry_premium and 2 (ORKA/SOXS) showed trough_premium > entry_premium — same
  // shape, same root cause, different table. insertBangerPosition now seeds both from
  // entry_premium directly (positions-db.ts), so this backfill only needs to repair rows written
  // before that fix — same converge-in-place, widen-only (GREATEST/LEAST) discipline as the
  // swing_positions UPDATE above, a no-op once converged, safe to re-run on every boot.
  await p.query(`
    UPDATE banger_positions
       SET peak_premium = GREATEST(COALESCE(peak_premium, entry_premium), entry_premium),
           trough_premium = LEAST(COALESCE(trough_premium, entry_premium), entry_premium)
     WHERE entry_premium IS NOT NULL
       AND (peak_premium IS NULL
            OR trough_premium IS NULL
            OR peak_premium < entry_premium
            OR trough_premium > entry_premium);
  `);
  // Prospective NBBO quote-tick log (015_banger_quote_tick_log.sql), inlined for ECS standalone cold
  // starts. Persists the SAME options-unified-snapshot data banger-live-sync already fetches every
  // tick (zero additional Polygon calls) so a future exit-rule validation can replay production's own
  // real, historically-faithful polling tape instead of Polygon's archived /v3/quotes tape, which a
  // real validation attempt found does not always agree with the live snapshot service at the exact
  // instant that matters (docs/audit/BANGER-EXIT-QUOTE-TICK-VALIDATION-2026-09-27.md). Purely
  // additive: never read by the live exit-decision path, only written to (best-effort, fire-and-forget
  // — see src/lib/banger/quote-tick-log.ts).
  await p.query(`
    CREATE TABLE IF NOT EXISTS banger_quote_tick_log (
      id BIGSERIAL PRIMARY KEY,
      contract_occ TEXT NOT NULL,
      polled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      bid NUMERIC,
      ask NUMERIC,
      last_trade NUMERIC,
      raw_mark NUMERIC,
      reliable_mark NUMERIC
    );
  `);
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_banger_quote_tick_log_occ_time
    ON banger_quote_tick_log(contract_occ, polled_at);
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_banger_quote_tick_log_polled_at ON banger_quote_tick_log(polled_at)`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS email_captures (
      id BIGSERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      source_path TEXT,
      utm_source TEXT,
      utm_campaign TEXT,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      lead_magnet_sent_at TIMESTAMPTZ
    );
  `);
  // One row per email — a repeat capture (same visitor, different session) is a no-op,
  // not a duplicate lead-magnet send.
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_email_captures_email ON email_captures(LOWER(email))`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_email_captures_captured_at ON email_captures(captured_at DESC)`);

  await p.query(`
    CREATE TABLE IF NOT EXISTS welcome_sequence_state (
      id BIGSERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      email TEXT NOT NULL,
      first_name TEXT,
      steps_sent INT NOT NULL DEFAULT 0,
      next_send_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    );
  `);
  await p.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_welcome_sequence_user ON welcome_sequence_state(user_id)`);
  // Partial index — the cron only ever queries incomplete rows whose next step is due, so
  // the index excludes completed rows entirely rather than carrying dead weight forever.
  await p.query(`
    CREATE INDEX IF NOT EXISTS idx_welcome_sequence_due
    ON welcome_sequence_state(next_send_at)
    WHERE completed_at IS NULL;
  `);

  // Resend delivery/engagement webhook log (email.sent/delivered/opened/clicked/bounced/
  // complained/failed/suppressed + contact.*) — see app/api/webhook/resend/route.ts.
  // metadata carries the full event payload; recipient/subject/template_tag are pulled out
  // for cheap filtering without a JSONB query on every read.
  await p.query(`
    CREATE TABLE IF NOT EXISTS email_events (
      id BIGSERIAL PRIMARY KEY,
      resend_email_id TEXT,
      event_type TEXT NOT NULL,
      recipient TEXT,
      subject TEXT,
      template_tag TEXT,
      occurred_at TIMESTAMPTZ NOT NULL,
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_email_events_resend_id ON email_events(resend_email_id)`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_email_events_type_time ON email_events(event_type, occurred_at DESC)`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_email_events_recipient ON email_events(LOWER(recipient))`);
  await p.query(`CREATE INDEX IF NOT EXISTS idx_email_events_template_tag ON email_events(template_tag, occurred_at DESC)`);

  // Meridian report snapshots — ONE ROW PER (ticker, event, calendar day), last write wins.
  //
  // The warm path runs every few minutes. An unkeyed insert would produce hundreds of
  // near-identical rows per name per day, and the "drift" computed from them would mostly be
  // measuring scan jitter. The day key collapses that to one real observation, and makes a
  // missed run harmless: the next pass overwrites the same slot instead of leaving a hole.
  await p.query(`
    CREATE TABLE IF NOT EXISTS meridian_report_snapshots (
      id BIGSERIAL PRIMARY KEY,
      ticker TEXT NOT NULL,
      event_date DATE NOT NULL,
      snapshot_day DATE NOT NULL,
      score NUMERIC,
      verdict TEXT,
      confidence TEXT,
      pillars JSONB,
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (ticker, event_date, snapshot_day)
    );
  `);
  await p.query(
    `CREATE INDEX IF NOT EXISTS idx_meridian_snap_lookup
       ON meridian_report_snapshots(ticker, event_date, snapshot_day DESC)`
  );

  // Meridian estimate-revision history — ONE ROW PER detected revision, kept (not overwritten).
  //
  // `diffEstimateRevisionTimeline` (Redis snapshot diff) only EMITS a revision in the single
  // ~20-min cached build that happens to run while the delta is fresh — the act of diffing also
  // advances the Redis snapshot, so the next build compares equal and stays silent forever after.
  // A member who loads the page outside that one build's window sees an empty "timeline" despite
  // real revisions having happened (measured 2026-08-18: 4 entries at 14:52 UTC, 0 at 14:57 UTC —
  // see FINDINGS.md). This table makes each emitted entry durable so it can be read back on any
  // later build within the lookback window, not just the one that detected it. UNIQUE on the same
  // fields that define the entry so a second build that races the diff (or re-observes the same
  // Benzinga row before the Redis snapshot has propagated) writes the identical row harmlessly.
  await p.query(`
    CREATE TABLE IF NOT EXISTS meridian_estimate_revisions (
      id BIGSERIAL PRIMARY KEY,
      ticker TEXT NOT NULL,
      event_date DATE NOT NULL,
      change_kind TEXT NOT NULL,
      revised_at TIMESTAMPTZ NOT NULL,
      company_name TEXT,
      eps_delta NUMERIC,
      revenue_delta_pct NUMERIC,
      estimated_eps NUMERIC,
      estimated_revenue NUMERIC,
      headline TEXT NOT NULL,
      inserted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (ticker, event_date, change_kind, revised_at)
    );
  `);
  await p.query(
    `CREATE INDEX IF NOT EXISTS idx_meridian_est_revisions_recent
       ON meridian_estimate_revisions(revised_at DESC)`
  );

  // X INTEL QUEUE — the hourly market-intelligence package a human reviews and publishes by hand.
  //
  // `cycle_key` is UNIQUE and carries the ET hour slot ("2026-08-21T11"), so a re-run of the same
  // cycle overwrites its own row instead of leaving a duplicate — same reasoning as
  // meridian_report_snapshots' day key above. It is TEXT rather than a timestamp on purpose: the
  // slot is an ET wall-clock concept and storing it as an instant would make it ambiguous across
  // the DST boundary, which is precisely the class of bug that silently stops the existing
  // x-autopost cron every November.
  //
  // `confidence` is nullable and MUST stay nullable. Largo contract C6: a package that cannot
  // calibrate a score omits it. A NOT NULL DEFAULT here would manufacture the exact fabricated
  // number the contract forbids, and it would be indistinguishable from a measured one.
  await p.query(`
    CREATE TABLE IF NOT EXISTS x_intel_queue (
      id BIGSERIAL PRIMARY KEY,
      cycle_key TEXT NOT NULL UNIQUE,
      session_date DATE NOT NULL,
      created_at_et TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status TEXT NOT NULL,
      ticker_or_market TEXT NOT NULL,
      headline TEXT NOT NULL,
      post_copy TEXT,
      thread JSONB,
      franchise TEXT,
      attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
      products_referenced JSONB NOT NULL DEFAULT '[]'::jsonb,
      underlying_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
      chronology JSONB,
      market_outcome JSONB,
      confidence JSONB,
      reason_selected TEXT NOT NULL,
      runners_up JSONB NOT NULL DEFAULT '[]'::jsonb,
      posted_tweet_id TEXT,
      cta JSONB,
      -- A SKIP is a result, but WHICH result matters: QUIET is a claim about the market, BLIND is
      -- a claim about the pipeline. Collapsing them lets an outage read as a calm tape.
      skip_kind TEXT,
      blind_spots JSONB NOT NULL DEFAULT '[]'::jsonb,
      -- True when the copy claims how TODAY'S session behaves. Gates the horizon check: an
      -- all-expiry aggregate must not be narrated as a description of the next six hours.
      session_claim BOOLEAN NOT NULL DEFAULT FALSE
    );
  `);
  await p.query(
    `CREATE INDEX IF NOT EXISTS idx_x_intel_queue_recent
       ON x_intel_queue(created_at DESC)`
  );
  await p.query(
    `CREATE INDEX IF NOT EXISTS idx_x_intel_queue_session
       ON x_intel_queue(session_date DESC, created_at DESC)`
  );
  // #2499 shipped the table without session_claim; #2574 added it to CREATE TABLE IF NOT EXISTS
  // which does not alter an existing relation. Prod x-intel cron INSERTs failed with
  // `column "session_claim" of relation "x_intel_queue" does not exist` until this runs.
  await p.query(`
    ALTER TABLE x_intel_queue
      ADD COLUMN IF NOT EXISTS session_claim BOOLEAN NOT NULL DEFAULT FALSE
  `);
  }

  } finally {
    // Release the advisory lock + return the dedicated connection to the pool.
    try { await lockClient.query(`SELECT pg_advisory_unlock($1)`, [MIGRATION_LOCK_ID]); } catch { /* ignore */ }
    lockClient.release();
  }
}

export async function ensureSchema(): Promise<void> {
  if (!dbConfigured()) return;
  // The Command Center worker creates its own few tables. The site's schema is the web tier's job.
  if (process.env.DB_SKIP_MIGRATIONS === "1") return;
  try {
    if (!schemaReady) schemaReady = runMigrations();
    await schemaReady;
  } catch (error) {
    schemaReady = null;
    pool = null;
    poolInit = null;
    throw error;
  }
}

async function resetPoolForRetry(failedPool?: Pool | null): Promise<void> {
  // Only tear down if this caller still owns the live singleton — a concurrent caller's
  // retry may have already replaced `pool` with a fresh instance. Ending a pool another
  // caller is mid-flight on produces the pg-library "Cannot use a pool after calling end"
  // cascade (measured 2026-08-31 and again 2026-09-01 during RDS/PgBouncer blips).
  if (failedPool && pool !== failedPool) return;
  if (pool) {
    try {
      await pool.end();
    } catch {
      /* ignore */
    }
  }
  pool = null;
  poolInit = null;
}

// Re-entrancy guard: captureError() -> persistErrorEvent() -> dbQuery(INSERT INTO
// error_events...) runs back through this exact function. If the DB is fully down (not
// just the original query failing), that INSERT fails too, which would call
// reportQueryFailure again, which would call captureError again — unbounded recursion.
// Set for the duration of any capture attempt; a dbQuery failure while it's set just logs,
// it never re-enters capture.
let capturingQueryFailure = false;

/** Fire-and-forget capture for a final (non-retryable or retries-exhausted) query failure —
 *  never awaited by the caller, so a fully-down DB can't compound latency on the failing
 *  path. Covers EVERY dbQuery call site in one place instead of auditing each one.
 *
 *  Correction 2026-07-03: this function's own original comment claimed a call-site audit
 *  found zero pre-existing captures, so this couldn't double-count — that audit undercounted
 *  dbQuery call sites (~74 across 32 files, not 19) and missed indirect/route-level wrapping
 *  entirely. Several admin routes' catch-all handlers (recordAdminRouteError,
 *  admin-route-errors.ts) DO independently capture the same failure when it propagates up
 *  uncaught. Marks the error via error-sink.ts's markDbQueryCaptured() so that second capture
 *  site can detect and skip the duplicate — see error-sink.ts and admin-route-errors.ts.
 *  Lazy import mirrors error-sink.ts's own lazy import of db.ts (reverse direction) — avoids
 *  a static circular module graph. */
function reportQueryFailure(text: string, err: unknown): void {
  if (capturingQueryFailure) {
    console.warn("[db] query failed while already reporting a failure — DB likely fully down:", err);
    return;
  }
  capturingQueryFailure = true;
  void import("@/lib/error-sink")
    .then(({ captureError, markDbQueryCaptured }) => {
      markDbQueryCaptured(err);
      const scope = text.replace(/\s+/g, " ").trim().slice(0, 80);
      return captureError(err, { source: "db_query", scope });
    })
    .catch(() => undefined)
    .finally(() => {
      capturingQueryFailure = false;
    });
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[]
) {
  await ensureSchema();
  const maxAttempts = Math.max(1, parseInt(process.env.PG_QUERY_RETRIES ?? "3", 10));
  const baseDelayMs = Math.max(50, parseInt(process.env.PG_QUERY_RETRY_DELAY_MS ?? "250", 10));

  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const activePool = await getPool();
    try {
      return await activePool.query<T>(text, values);
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts - 1 && isTransientPgError(err)) {
        console.warn(
          `[db] transient query error (attempt ${attempt + 1}/${maxAttempts}):`,
          err instanceof Error ? err.message : err
        );
        await resetPoolForRetry(activePool);
        await new Promise((resolve) => setTimeout(resolve, baseDelayMs * (attempt + 1)));
        continue;
      }
      reportQueryFailure(text, err);
      throw err;
    }
  }
  reportQueryFailure(text, lastError);
  throw lastError;
}

/**
 * Deletes rows from a table that may not exist yet — because it is created LAZILY by a
 * different route/module on first use (push_subscriptions, helix_alert_rules,
 * vector_alert_rules — none of them are part of the unconditional runMigrations() set) —
 * from WITHIN an already-open transaction, without aborting that transaction when the table
 * is missing.
 *
 * A bare `try { await client.query(...) } catch {}` around one statement in a Postgres
 * transaction is NOT enough to contain the failure: once ANY statement in a transaction block
 * errors, Postgres marks the whole transaction ABORTED, and every subsequent statement on that
 * same client — other than ROLLBACK — throws `current transaction is aborted, commands ignored
 * until end of transaction block`, regardless of whether the JS-level error was caught. So
 * catching the error here and continuing to issue more queries on the same client (as this
 * function used to) silently dooms every later statement in the surrounding BEGIN/COMMIT,
 * including the row the caller actually needs to commit (e.g. the `users` row below) — it
 * surfaces as the WHOLE deletion throwing and rolling back, not as "one optional table was
 * skipped". SAVEPOINT/ROLLBACK TO SAVEPOINT is the actual fix: it contains the failure to just
 * this one statement and leaves the surrounding transaction usable.
 */
export async function deleteFromOptionalTable(
  client: PoolClient,
  table: string,
  column: string,
  value: string
): Promise<number> {
  await client.query("SAVEPOINT optional_table_delete");
  try {
    const res = await client.query(`DELETE FROM ${table} WHERE ${column} = $1`, [value]);
    await client.query("RELEASE SAVEPOINT optional_table_delete");
    return res.rowCount ?? 0;
  } catch {
    // Table doesn't exist (or some other transient issue) — roll back to the savepoint so the
    // surrounding transaction stays usable, instead of leaving it ABORTED.
    await client.query("ROLLBACK TO SAVEPOINT optional_table_delete");
    return 0;
  }
}

/**
 * GDPR cleanup when Clerk sends user.deleted — removes all rows keyed by clerk_user_id.
 *
 * Covers every table that stores data keyed by the Clerk user id (verified against every
 * `CREATE TABLE` in this file plus the lazily-created `helix_alert_rules`/`vector_alert_rules`/
 * `push_subscriptions` tables each feature creates on first use):
 * - `users` (keyed by `clerk_user_id`)
 * - `largo_sessions`, `user_journal`, `welcome_sequence_state` (unconditionally migrated —
 *   always exist, so a straight DELETE is safe)
 * - `bie_interactions` (unconditionally migrated — `question`/`user_id` are real per-user
 *   content, not just an aggregate counter, so this is in scope for deletion, not just the
 *   time-based retention `db-cleanup-targets.ts` already applies to it)
 * - `push_subscriptions`, `helix_alert_rules`, `vector_alert_rules`, `command_center_*` (lazily created elsewhere —
 *   go through `deleteFromOptionalTable` so a fresh environment where the table was never
 *   created can't abort this whole deletion)
 */
export async function deleteUserDataForClerkId(clerkUserId: string): Promise<{
  users: number;
  largo_sessions: number;
  user_journal: number;
  welcome_sequence_state: number;
  bie_interactions: number;
  push_subscriptions: number;
  helix_alert_rules: number;
  vector_alert_rules: number;
  command_center_taps: number;
  command_center_devices: number;
}> {
  if (!clerkUserId) {
    return {
      users: 0,
      largo_sessions: 0,
      user_journal: 0,
      welcome_sequence_state: 0,
      bie_interactions: 0,
      push_subscriptions: 0,
      helix_alert_rules: 0,
      vector_alert_rules: 0,
      command_center_taps: 0,
      command_center_devices: 0,
    };
  }
  await ensureSchema();
  const client = guardCheckedOutClient(await (await getPool()).connect());
  try {
    await client.query("BEGIN");
    const largo = await client.query(
      `DELETE FROM largo_sessions WHERE user_id = $1`,
      [clerkUserId]
    );
    const journal = await client.query(
      `DELETE FROM user_journal WHERE user_id = $1`,
      [clerkUserId]
    );
    const welcome = await client.query(
      `DELETE FROM welcome_sequence_state WHERE user_id = $1`,
      [clerkUserId]
    );
    const bie = await client.query(
      `DELETE FROM bie_interactions WHERE user_id = $1`,
      [clerkUserId]
    );
    const pushDeleted = await deleteFromOptionalTable(
      client,
      "push_subscriptions",
      "user_id",
      clerkUserId
    );
    const helixDeleted = await deleteFromOptionalTable(
      client,
      "helix_alert_rules",
      "user_id",
      clerkUserId
    );
    const vectorDeleted = await deleteFromOptionalTable(
      client,
      "vector_alert_rules",
      "user_id",
      clerkUserId
    );
    const tapsDeleted = await deleteFromOptionalTable(client, "command_center_taps", "user_id", clerkUserId);
    const devicesDeleted = await deleteFromOptionalTable(client, "command_center_devices", "user_id", clerkUserId);
    const users = await client.query(
      `DELETE FROM users WHERE clerk_user_id = $1`,
      [clerkUserId]
    );
    await client.query("COMMIT");
    return {
      users: users.rowCount ?? 0,
      largo_sessions: largo.rowCount ?? 0,
      user_journal: journal.rowCount ?? 0,
      welcome_sequence_state: welcome.rowCount ?? 0,
      bie_interactions: bie.rowCount ?? 0,
      push_subscriptions: pushDeleted,
      helix_alert_rules: helixDeleted,
      vector_alert_rules: vectorDeleted,
      command_center_taps: tapsDeleted,
      command_center_devices: devicesDeleted,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Acquire a pool client for manual transaction management (caller must release). */
export async function dbClient() {
  await ensureSchema();
  return guardCheckedOutClient(await (await getPool()).connect());
}

export async function pingDatabaseConnectivity(): Promise<{
  ok: boolean;
  error?: string;
  mode?: string;
}> {
  if (!dbConfigured()) return { ok: false, error: "DATABASE_URL not set" };
  try {
    // Deliberately NOT routed through dbQuery: this probe exists to report the connection's
    // real, immediate state (e.g. for admin health/status endpoints) — masking a live outage
    // behind dbQuery's 3-attempt retry+backoff would make this ping lie about being healthy
    // for several seconds while it silently retries, defeating its purpose as a connectivity check.
    await (await getPool()).query("SELECT 1");
    return { ok: true, mode: activeMode };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message, mode: activeMode };
  }
}

/** Full ping — connectivity + schema migrations (admin dashboards, validators). */
export async function pingDatabase(): Promise<{
  ok: boolean;
  error?: string;
  mode?: string;
}> {
  const conn = await pingDatabaseConnectivity();
  if (!conn.ok) return conn;
  try {
    await ensureSchema();
    return { ok: true, mode: activeMode };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message, mode: activeMode };
  }
}

export async function getDatabasePoolStats(): Promise<{
  configured: boolean;
  total: number;
  idle: number;
  waiting: number;
} | null> {
  if (!dbConfigured()) {
    return { configured: false, total: 0, idle: 0, waiting: 0 };
  }
  try {
    const p = await getPool();
    return {
      configured: true,
      total: p.totalCount,
      idle: p.idleCount,
      waiting: p.waitingCount,
    };
  } catch {
    return { configured: true, total: 0, idle: 0, waiting: 0 };
  }
}

// Session-level advisory locks MUST be acquired and released on the SAME connection,
// and that connection must stay checked out for the lock's whole lifetime. pool.query()
// grabs a random pooled connection per call, so lock-on-A / unlock-on-B leaks the lock
// forever and gives no real mutual exclusion. We hold a dedicated client per held key.
const heldLockClients = new Map<string, PoolClient>();

async function acquireHeldLock(mapKey: string, lockSql: string, arg: string | number): Promise<boolean> {
  if (heldLockClients.has(mapKey)) return false; // already held by this process
  const client = guardCheckedOutClient(await (await getPool()).connect());
  try {
    const res = await client.query<{ ok: boolean }>(lockSql, [arg]);
    if (res.rows[0]?.ok === true) {
      heldLockClients.set(mapKey, client);
      return true;
    }
    client.release();
    return false;
  } catch (err) {
    client.release();
    throw err;
  }
}

async function releaseHeldLock(mapKey: string, unlockSql: string, arg: string | number): Promise<void> {
  const client = heldLockClients.get(mapKey);
  if (!client) return;
  heldLockClients.delete(mapKey);
  try {
    await client.query(unlockSql, [arg]);
  } finally {
    client.release();
  }
}

export async function tryAdvisoryLock(lockKey: string): Promise<boolean> {
  if (!dbConfigured()) return true;
  await ensureSchema();
  return acquireHeldLock(
    `gen:${lockKey}`,
    `SELECT pg_try_advisory_lock(hashtext($1::text)) AS ok`,
    lockKey
  );
}

export async function releaseAdvisoryLock(lockKey: string): Promise<void> {
  if (!dbConfigured()) return;
  await releaseHeldLock(`gen:${lockKey}`, `SELECT pg_advisory_unlock(hashtext($1::text))`, lockKey);
}

export async function getMeta(key: string): Promise<string | null> {
  await ensureSchema();
  const res = await dbQuery<{ value: string }>(
    "SELECT value FROM platform_meta WHERE key = $1",
    [key]
  );
  return res.rows[0]?.value ?? null;
}

export async function setMeta(key: string, value: string, db?: Db): Promise<void> {
  await ensureSchema();
  // Two paths, not one shared `q.query(...)`: a caller-supplied `db` is a transaction client
  // (already scoped, must use exactly that connection — dbQuery's retry would silently escape
  // the transaction onto a fresh pool connection). The no-`db` path is the common one (every
  // getMeta/setMeta caller outside an explicit transaction, e.g. play-engine-heartbeat.ts) and
  // now goes through dbQuery so it gets the same transient-error retry every other write in this
  // file has — this was the exact bug behind live "[play-engine-heartbeat] persist failed: Cannot
  // use a pool after calling end on the pool" warnings (2026-09-03), the same pool-teardown race
  // documented on isTransientPgError/resetPoolForRetry.
  if (db) {
    if (value === "") {
      await db.query("DELETE FROM platform_meta WHERE key = $1", [key]);
      return;
    }
    await db.query(
      `INSERT INTO platform_meta (key, value, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, value]
    );
    return;
  }
  if (value === "") {
    await dbQuery("DELETE FROM platform_meta WHERE key = $1", [key]);
    return;
  }
  await dbQuery(
    `INSERT INTO platform_meta (key, value, updated_at)
     VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}

/** Advisory lock for SPX evaluator — single-writer across ECS replicas. */
const SPX_EVAL_LOCK_ID = 872341;

export async function tryAcquireSpxEvaluateLock(): Promise<boolean> {
  await ensureSchema();
  return acquireHeldLock("spx-eval", `SELECT pg_try_advisory_lock($1) AS ok`, SPX_EVAL_LOCK_ID);
}

export async function releaseSpxEvaluateLock(): Promise<void> {
  await ensureSchema();
  await releaseHeldLock("spx-eval", `SELECT pg_advisory_unlock($1)`, SPX_EVAL_LOCK_ID);
}

export type FlowRow = {
  ticker: string;
  premium: number;
  option_type: string;
  expiry: string;
  strike: number;
  direction: string;
  score: number;
  route: string;
  /** UW alert time (created_at). '' (empty) when UW gave no real time — must NOT be coerced to
   *  now()/inserted_at, or FlowFeed sorts the timestampless row to the top as "LIVE". An empty
   *  string makes the client's alertedAtMs exclude it from the LIVE badge + newest-first sort,
   *  matching the SSE path + the parser's '' sentinel (gap #6). */
  alerted_at: string;
  /** Real UW print time; null when unknown (ingest fallback is not counted here). */
  event_at?: string | null;
  /** True when alerted_at is ingest time because UW gave no print timestamp. */
  tape_time_estimated?: boolean;
  dte?: number;
  /** Per-contract fill price from the UW alert payload (what the print paid). */
  fill_price?: number;
  alert_rule?: string;
  /** Number of individual trades this alert aggregates (UW `trade_count`); feeds the
   *  repeated-hits detector alongside alert_rule. */
  trade_count?: number;
  ask_pct?: number;
  underlying_price?: number;
  open_interest?: number;
  implied_volatility?: number;
  otm_pct?: number;
  /** Canonical UW alert id — enables HELIX deep links from Discord and REST tape. */
  alert_id?: string;
};

export async function fetchRecentFlows(params: {
  limit?: number;
  ticker?: string;
  min_premium?: number;
  since_hours?: number;
  /**
   * Row ordering (and thus which rows survive the LIMIT cap):
   *  - "premium" (default): biggest prints first — for the net-premium leaderboard,
   *    biggest-prints brief, and strike-stack consumers that must capture the largest
   *    prints within the cap. This preserves the historical behavior of every existing
   *    caller, so the split is non-breaking.
   *  - "recent": newest first — for the REAL-TIME TAPE, which must show the newest prints,
   *    not the top-N-by-premium reshuffled by the client (HELIX tape audit P0).
   */
  order?: "premium" | "recent";
  /**
   * Scope the tape to expiries within N days (ET calendar), 0-N inclusive. The 0DTE
   * board MUST pass this: without it, "premium"-ordered rows are ranked across ALL
   * expiries, and on a heavy tape day the top-LIMIT fills with far-dated whale prints
   * — squeezing every (naturally smaller) 0-1DTE print out of the result entirely.
   * Live-reproduced 2026-07-02: a $3.1M six-print AAPL 0DTE stack produced zero
   * setups because the window's 400th-largest print was >$500k across all expiries.
   */
  max_dte?: number;
  /** ISO timestamp — return rows strictly OLDER than this (cursor pagination for HELIX tape). */
  before?: string;
  /** Exact strike match — combined with ticker/expiry/option_type to scope to ONE contract
   *  (multi-day contract history drilldown). Not used by any existing caller. */
  strike?: number;
  /** Exact expiry match, 'YYYY-MM-DD'. Same contract-scoping use as `strike`. */
  expiry?: string;
  /** Exact option_type match ('CALL'/'PUT'). Same contract-scoping use as `strike`. */
  option_type?: string;
}): Promise<FlowRow[]> {
  await ensureSchema();
  const clauses: string[] = [];
  const values: (string | number)[] = [];
  let i = 1;

  // Default to last 48h — keeps the tape current without pulling months of history
  const sinceHours = params.since_hours ?? 48;
  clauses.push(`COALESCE(created_at, inserted_at) >= NOW() - ($${i++} || ' hours')::interval`);
  values.push(sinceHours);

  if (params.ticker) {
    clauses.push(`ticker = $${i++}`);
    values.push(params.ticker.toUpperCase());
  }
  if (params.min_premium && params.min_premium > 0) {
    clauses.push(`COALESCE(total_premium, 0) >= $${i++}`);
    values.push(params.min_premium);
  }
  if (params.strike != null && Number.isFinite(params.strike)) {
    clauses.push(`strike = $${i++}`);
    values.push(params.strike);
  }
  if (params.expiry) {
    clauses.push(`expiry = $${i++}::date`);
    values.push(params.expiry);
  }
  if (params.option_type) {
    clauses.push(`UPPER(option_type) = $${i++}`);
    values.push(params.option_type.toUpperCase());
  }
  if (params.max_dte != null && params.max_dte >= 0) {
    // ET calendar date to match the SELECT's dte expression; BETWEEN 0 AND N also
    // drops already-expired rows at the source (belt to the derive-side guard).
    clauses.push(
      `(expiry - (NOW() AT TIME ZONE 'America/New_York')::date) BETWEEN 0 AND $${i++}`
    );
    values.push(Math.floor(params.max_dte));
  }
  if (params.before) {
    clauses.push(`COALESCE(created_at, inserted_at) < $${i++}::timestamptz`);
    values.push(params.before);
  }

  const where = `WHERE ${clauses.join(" AND ")}`;
  const limit = params.limit ?? 5000;
  values.push(limit);

  // Two hardcoded ORDER BY literals (no user input interpolated) — recency for the live
  // tape, premium for everything else. "recent" sorts by the real alert time (created_at,
  // inserted_at fallback) DESC so the tape shows the NEWEST prints; rows with no timestamp
  // sort last (NULLS LAST) instead of pinning to the top.
  const orderBy =
    params.order === "recent"
      ? `ORDER BY COALESCE(created_at, inserted_at) DESC NULLS LAST`
      : `ORDER BY COALESCE(total_premium, 0) DESC NULLS LAST`;

  const res = await dbQuery<QueryResultRow>(
    `
    SELECT alert_id,
           ticker,
           COALESCE(total_premium, 0) AS premium,
           option_type,
           TO_CHAR(expiry, 'YYYY-MM-DD') AS expiry,
           strike,
           CASE
             WHEN LOWER(option_type) LIKE 'c%' THEN 'bullish'
             WHEN LOWER(option_type) LIKE 'p%' THEN 'bearish'
             ELSE 'unknown'
           END AS direction,
           COALESCE(score, 0) AS score,
           CASE
             WHEN COALESCE(total_premium, 0) >= 1000000 THEN 'whale'
             WHEN expiry = (NOW() AT TIME ZONE 'America/New_York')::date THEN '0dte'
             ELSE 'stock'
           END AS route,
           created_at,
           inserted_at,
           raw_payload,
           -- DTE against the ET calendar date (not UTC CURRENT_DATE) so labels match the rest of
           -- the app and don't go off-by-one/negative in the 8pm–midnight ET window.
           (expiry - (NOW() AT TIME ZONE 'America/New_York')::date) AS dte,
           NULLIF(COALESCE(
             raw_payload->>'alert_rule',
             raw_payload->>'rule_name'
           ), '') AS alert_rule,
           -- UW's flow_alerts payload carries trade_count as a JSON number on most rows but,
           -- same as the numeric fields below, sometimes as a numeric-looking string — accept
           -- both rather than silently NULLing it out. Feeds the repeated-hits detector
           -- (computeFlowStrikeStacks) alongside alert_rule; previously this was never
           -- extracted at all (confirmed live, 2026-10-16).
           CASE WHEN jsonb_typeof(raw_payload->'trade_count') = 'number'
                  OR (raw_payload->>'trade_count') ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (raw_payload->>'trade_count')::numeric END AS trade_count,
           -- ask_pct (0-100): prefer a real ask_side_pct, else DERIVE the ask-side share of
           -- two-sided premium as a 0-100 pct from total_ask_side_prem/total_bid_side_prem. UW
           -- does NOT send ask_side_pct on flow_alerts (live-verified 2026-07-24: 0/2780 rows)
           -- but sends both premium legs on 100% of rows. This is the SQL mirror of
           -- askPctFromTwoSidedPremium() in flow-raw-fields.ts (the SSE path) — both MUST agree
           -- so REST rows match SSE rows. Without it ask_pct was NULL on every row, pinning
           -- board.ts aggressionWeight to the neutral 0.5 for every ticker (dead
           -- SETUP_MIN_AGGR_SHARE gate + direction not aggressor-confirmed). NULLIF guards
           -- divide-by-zero -> NULL (never 0, which would read as 100% sold and invert
           -- conviction). Same string-tolerant numeric handling as the fields below (UW sends
           -- some values as JSON strings, not numbers).
           COALESCE(
             CASE WHEN jsonb_typeof(raw_payload->'ask_side_pct') = 'number'
                    OR (raw_payload->>'ask_side_pct') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'ask_side_pct')::numeric END,
             CASE WHEN (jsonb_typeof(raw_payload->'total_ask_side_prem') = 'number'
                        OR (raw_payload->>'total_ask_side_prem') ~ '^-?[0-9]+(\.[0-9]+)?$')
                   AND (jsonb_typeof(raw_payload->'total_bid_side_prem') = 'number'
                        OR (raw_payload->>'total_bid_side_prem') ~ '^-?[0-9]+(\.[0-9]+)?$')
                  THEN ((raw_payload->>'total_ask_side_prem')::numeric
                        / NULLIF((raw_payload->>'total_ask_side_prem')::numeric
                                 + (raw_payload->>'total_bid_side_prem')::numeric, 0)) * 100 END
           ) AS ask_pct,
           -- UW's WS flow_alerts feed sends these fields as JSON *strings* (e.g. "590.24")
           -- rather than JSON numbers on a large share of rows (live-verified: ~48% of
           -- HELIX rows), which the old jsonb_typeof = 'number' gate silently dropped to
           -- NULL. Accept a numeric-looking string too, but only cast when the text
           -- actually matches a number -- an unconditional numeric cast on a stray
           -- non-numeric string (e.g. "N/A") would throw and fail the entire query, not
           -- just null out that one row.
           COALESCE(
             CASE WHEN jsonb_typeof(raw_payload->'underlying_last') = 'number'
                    OR (raw_payload->>'underlying_last') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'underlying_last')::numeric END,
             CASE WHEN jsonb_typeof(raw_payload->'underlying_price') = 'number'
                    OR (raw_payload->>'underlying_price') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'underlying_price')::numeric END,
             CASE WHEN jsonb_typeof(raw_payload->'stock_price') = 'number'
                    OR (raw_payload->>'stock_price') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'stock_price')::numeric END
           ) AS underlying_price,
           -- Per-contract fill from the alert ('price'); same string-tolerant cast as above.
           CASE WHEN jsonb_typeof(raw_payload->'price') = 'number'
                  OR (raw_payload->>'price') ~ '^-?[0-9]+(\.[0-9]+)?$'
                THEN (raw_payload->>'price')::numeric END AS fill_price,
           COALESCE(
             CASE WHEN jsonb_typeof(raw_payload->'open_interest') = 'number'
                    OR (raw_payload->>'open_interest') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'open_interest')::numeric END,
             CASE WHEN jsonb_typeof(raw_payload->'oi') = 'number'
                    OR (raw_payload->>'oi') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'oi')::numeric END
           ) AS open_interest,
           COALESCE(
             CASE WHEN jsonb_typeof(raw_payload->'iv') = 'number'
                    OR (raw_payload->>'iv') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'iv')::numeric END,
             CASE WHEN jsonb_typeof(raw_payload->'implied_volatility') = 'number'
                    OR (raw_payload->>'implied_volatility') ~ '^-?[0-9]+(\.[0-9]+)?$'
                  THEN (raw_payload->>'implied_volatility')::numeric END
           ) AS implied_volatility
    FROM flow_alerts
    ${where}
    ${orderBy}
    LIMIT $${i}
    `,
    values
  );

  return res.rows.map((row) => {
    const rawPayload =
      row.raw_payload && typeof row.raw_payload === "object"
        ? (row.raw_payload as Record<string, unknown>)
        : null;
    const { event_at, display_at, tape_time_estimated } = resolveFlowTimes({
      created_at: row.created_at as string | Date | null | undefined,
      inserted_at: row.inserted_at as string | Date | null | undefined,
      raw_payload: rawPayload,
    });
    return {
    alert_id: row.alert_id ? String(row.alert_id) : undefined,
    ticker: String(row.ticker ?? ""),
    premium: Number(row.premium ?? 0),
    option_type: String(row.option_type ?? "").toUpperCase(),
    expiry: row.expiry ?? "",
    strike: Number(row.strike ?? 0),
    direction: String(row.direction ?? "bullish"),
    score: Number(row.score ?? 0),
    route: String(row.route ?? "stock"),
    alerted_at: display_at ?? "",
    event_at,
    tape_time_estimated,
    dte: row.dte != null ? Number(row.dte) : undefined,
    alert_rule: row.alert_rule ? String(row.alert_rule) : undefined,
    trade_count: row.trade_count != null ? Number(row.trade_count) : undefined,
    ask_pct: row.ask_pct != null ? Number(row.ask_pct) : undefined,
    fill_price: row.fill_price != null ? Number(row.fill_price) : undefined,
    underlying_price: row.underlying_price != null ? Number(row.underlying_price) : undefined,
    open_interest: row.open_interest != null ? Number(row.open_interest) : undefined,
    implied_volatility: row.implied_volatility != null ? Number(row.implied_volatility) : undefined,
    otm_pct: (() => {
      if (row.underlying_price != null) {
        const stock = Number(row.underlying_price);
        const k     = Number(row.strike ?? 0);
        if (stock > 0 && k > 0) {
          // Gap #6: only compute OTM% for a real call/put. An UNKNOWN/typeless row would
          // otherwise silently take the put branch (stock - k) and print a bogus OTM%; leave
          // it undefined so the tape omits the chip rather than mislabeling it.
          const opt = String(row.option_type ?? "").toLowerCase();
          if (!opt.startsWith("c") && !opt.startsWith("p")) return undefined;
          const isCall = opt.startsWith("c");
          return Math.round(((isCall ? k - stock : stock - k) / stock) * 1000) / 10;
        }
      }
      return undefined;
    })(),
  };
  });
}

/** One ET-session row of the trailing skew series: the session's call/put premium totals and the
 *  resulting call share. `call_pct` is NULL — never 50 — when no measurable premium landed that
 *  session, the same absence-vs-measurement rule sessionFlowSkew holds on the live tape. */
export type TrailingSessionSkewRow = {
  session_date: string; // ET calendar date, YYYY-MM-DD
  call_premium: number;
  put_premium: number;
  call_pct: number | null;
};

/**
 * The trailing per-ET-session call/put skew series for a ticker (Helix C10 baseline source).
 *
 * Powers `get_helix_tape_analytics.session_skew_baseline`: today's `session.call_pct` is only
 * meaningful next to what this ticker's daily skew USUALLY is, and that reference frame is a
 * whole-session aggregation of flow_alerts, grouped by ET calendar date so a print at 20:30 ET
 * counts to the session it traded in, not the next UTC day.
 *
 * DEFINITIONAL NOTE (disclosed on the payload): each day here is the FULL session's premium skew
 * (every print that ET date), whereas the live `session.call_pct` shown elsewhere is computed over
 * the capped, recent-ordered tape. On a ticker whose 500-print cap binds intraday the two can
 * differ slightly; the baseline is deliberately full-session so today's own full-session value
 * (the most recent row here) is compared against a like-for-like history, not against a mix.
 *
 * Returns the `sessions` most-recent ET sessions that have ANY flow (newest first). Sessions with
 * no measurable premium carry `call_pct: null` and the pure baseline helper excludes them.
 */
export async function fetchTrailingSessionSkew(params: {
  ticker?: string | null;
  /** How many trailing ET sessions (incl. today) to return. Clamped [2, 90]. */
  sessions?: number;
  /** Calendar-day scan window; must exceed `sessions` to survive weekends/holidays. Clamped. */
  lookbackDays?: number;
}): Promise<TrailingSessionSkewRow[]> {
  await ensureSchema();
  const clamp = (v: number, lo: number, hi: number) =>
    Math.min(Math.max(Math.trunc(Number.isFinite(v) ? v : lo), lo), hi);
  const sessions = clamp(params.sessions ?? 21, 2, 90);
  // Default the scan window well beyond `sessions` (≈1.8× + a week) so weekends/holidays cannot
  // starve the LIMIT — a 21-session baseline needs ~30+ calendar days of scan.
  const lookbackDays = clamp(params.lookbackDays ?? Math.ceil(sessions * 1.8) + 7, sessions, 200);

  const values: (string | number)[] = [lookbackDays];
  let tickerClause = "";
  if (params.ticker) {
    values.push(params.ticker.toUpperCase());
    tickerClause = `AND ticker = $2`;
  }

  const res = await dbQuery<QueryResultRow>(
    `
    WITH by_session AS (
      SELECT (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date AS session_date,
             SUM(CASE WHEN LOWER(option_type) LIKE 'c%' THEN COALESCE(total_premium, 0) ELSE 0 END) AS call_prem,
             SUM(CASE WHEN LOWER(option_type) LIKE 'p%' THEN COALESCE(total_premium, 0) ELSE 0 END) AS put_prem
      FROM flow_alerts
      WHERE COALESCE(created_at, inserted_at) >= NOW() - ($1::int || ' days')::interval
        ${tickerClause}
      GROUP BY 1
    )
    SELECT TO_CHAR(session_date, 'YYYY-MM-DD') AS session_date, call_prem, put_prem
    FROM by_session
    ORDER BY session_date DESC
    LIMIT ${sessions}
    `,
    values
  );

  return res.rows.map((r) => {
    const call = pgNumericOrNull(r.call_prem) ?? 0;
    const put = pgNumericOrNull(r.put_prem) ?? 0;
    const total = call + put;
    return {
      // DATE column — normalize through the shared helper, never a bare String() (which on a pg
      // Date would serialize "Fri Aug 07 2026 …"). isoDateString is the same funnel every other
      // session_date mapper in this file uses; the db-iso-timestamp guard enforces it.
      session_date: isoDateString(r.session_date),
      call_premium: call,
      put_premium: put,
      // null (never 50) when no measurable premium that session — sessionFlowSkew's rule.
      call_pct: total > 0 ? Math.round((call / total) * 100) : null,
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Helix signal-outcome ledger (Tier 2 item #9, 2026-08-02 audit). See
// 008_helix_signal_outcomes.sql for the full root-cause writeup — this is a
// dedicated per-feature table, not the confirmed-dead generic signal_events bridge.

export type HelixSignalOutcomeInsert = {
  signal_type: "velocity_spike" | "split_flow";
  ticker: string;
  window_start: string; // ISO — the detection window this firing belongs to (dedup key)
  direction: string | null;
  context: Record<string, unknown>;
  price_at_fire: number | null;
};

export type HelixSignalOutcomeRow = {
  id: number;
  signal_type: string;
  ticker: string;
  direction: string | null;
  fired_at: string;
  price_at_fire: number | null;
  price_5m: number | null;
  price_15m: number | null;
  price_1h: number | null;
  outcome: string;
};

/** Recent signal firings for the Tier 2 follow-through tracker UI (item #10) — most-recent
 *  first, graded and pending rows both included (a member should see a firing exists even
 *  before its 1h checkpoint has elapsed, not just once it's graded). */
/**
 * Coerce a Postgres NUMERIC to a JS number, preserving null.
 *
 * `pg` returns NUMERIC and BIGSERIAL as **strings** — deliberately, because neither fits float64
 * losslessly in general. Nothing here was casting them, so `HelixSignalOutcomeRow` declared
 * `number | null` while the runtime value was `"7641.63"`. Measured live 2026-08-20: **32 numeric
 * strings** in a single 50-row read.
 *
 * Two consequences, both real even though neither was visible on screen. `roundFloats` tests
 * `typeof v === "number"` and is therefore BLIND to a numeric string, so any excess precision
 * reaches the model unrounded. And the arithmetic only works by luck: `gradeOutcome` uses `-` and
 * `/`, which coerce, but a single `+` anywhere would concatenate instead of add and produce a
 * silently wrong grade.
 *
 * `Number(null)` is 0 and `Number("")` is 0 — a missing checkpoint price becoming a real 0.00 is
 * exactly the fabrication this repo keeps finding, so both map to null rather than through the
 * cast. Prices beyond float64 precision are not a concern for equity/index quotes.
 */
export function pgNumericOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchRecentHelixSignalOutcomes(limit = 50): Promise<HelixSignalOutcomeRow[]> {
  await ensureSchema();
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.min(Math.trunc(limit), 200) : 50;
  const res = await dbQuery<HelixSignalOutcomeRow>(
    `
    SELECT id, signal_type, ticker, direction, fired_at::text AS fired_at,
           price_at_fire, price_5m, price_15m, price_1h, outcome
    FROM helix_signal_outcomes
    ORDER BY fired_at DESC
    LIMIT $1
    `,
    [safeLimit]
  );
  return res.rows.map((row) => ({
    ...row,
    // BIGSERIAL — string over the wire.
    id: Number(row.id),
    price_at_fire: pgNumericOrNull(row.price_at_fire),
    price_5m: pgNumericOrNull(row.price_5m),
    price_15m: pgNumericOrNull(row.price_15m),
    price_1h: pgNumericOrNull(row.price_1h),
  }));
}

/** Insert newly-detected signal firings. ON CONFLICT DO NOTHING — the recorder cron
 *  re-scans an overlapping window every run, so already-recorded firings for the same
 *  (signal_type, ticker, window_start) are silently skipped, not duplicated or updated
 *  (a firing's context is a snapshot of the moment it fired, not a rolling upsert). */
export async function insertHelixSignalOutcomes(
  rows: HelixSignalOutcomeInsert[]
): Promise<number> {
  if (!rows.length) return 0;
  await ensureSchema();

  const params: Array<string | number | null> = [];
  const tuples = rows
    .map((row, i) => {
      const b = i * 6;
      params.push(
        row.signal_type,
        row.ticker,
        row.window_start,
        row.direction,
        JSON.stringify(row.context),
        row.price_at_fire
      );
      return `($${b + 1}, $${b + 2}, $${b + 3}::timestamptz, $${b + 4}, $${b + 5}::jsonb, $${b + 6})`;
    })
    .join(", ");

  const res = await dbQuery(
    `
    INSERT INTO helix_signal_outcomes (
      signal_type, ticker, window_start, direction, context, price_at_fire
    ) VALUES ${tuples}
    ON CONFLICT (signal_type, ticker, window_start) DO NOTHING
    `,
    params
  );
  return res.rowCount ?? 0;
}

export type HelixSignalOutcomePendingRow = {
  id: number;
  signal_type: string;
  ticker: string;
  direction: string | null;
  fired_at: string;
  price_at_fire: number | null;
};

/** Rows whose `checkpoint` (5m/15m/1h) is still unfilled AND old enough that the
 *  checkpoint time has actually elapsed — never asks Polygon for a price that's still
 *  in the future. */
/**
 * How far back the grader will keep retrying a checkpoint it has never managed to fill.
 *
 * The queue is oldest-first with a fixed LIMIT, so a row that can NEVER be graded does not merely
 * fail — it occupies a slot at the HEAD of every subsequent run, forever. Index signals did exactly
 * that (their price lookups hit the equity namespace and came back empty; see flow-price-symbol.ts),
 * and once enough of them accumulate they consume the whole per-run budget and no gradeable row is
 * ever reached again. The tracker would stop producing outcomes silently, with nothing in the logs.
 *
 * Fixing the index lookup removes today's cause; this bounds the CLASS. A delisted ticker, an index
 * root not in the map, or a symbol Polygon drops would otherwise reintroduce the same head-of-line
 * block. Seven days is comfortably past any weekend gap (a Friday-close firing's 1h checkpoint needs
 * the following Monday), and a 5m/15m/1h follow-through measurement that is a week late has no
 * product value left — it is not worth blocking live rows to keep asking for it.
 */
const HELIX_CHECKPOINT_MAX_AGE_DAYS = 7;

export async function fetchPendingHelixSignalCheckpoints(
  checkpoint: "price_5m" | "price_15m" | "price_1h",
  minAgeMinutes: number,
  limit = 200,
  maxAgeDays = HELIX_CHECKPOINT_MAX_AGE_DAYS
): Promise<HelixSignalOutcomePendingRow[]> {
  await ensureSchema();
  const res = await dbQuery<HelixSignalOutcomePendingRow>(
    `
    SELECT id, signal_type, ticker, direction,
           fired_at::text AS fired_at, price_at_fire
    FROM helix_signal_outcomes
    WHERE ${checkpoint} IS NULL
      AND price_at_fire IS NOT NULL
      AND fired_at <= NOW() - ($1 || ' minutes')::interval
      AND fired_at >= NOW() - ($3 || ' days')::interval
    ORDER BY fired_at ASC
    LIMIT $2
    `,
    [minAgeMinutes, limit, maxAgeDays]
  );
  // Same cast as the read above. This row feeds gradeOutcome(), which divides by price_at_fire —
  // it works on a string only because `-` and `/` coerce, and it must not depend on that.
  return res.rows.map((row) => ({
    ...row,
    id: Number(row.id),
    price_at_fire: pgNumericOrNull(row.price_at_fire),
  }));
}

/** Write one checkpoint price; when `outcome` is provided (the grader's final 1h
 *  checkpoint), the row's outcome graduates out of 'pending' in the same statement. */
export async function updateHelixSignalCheckpoint(
  id: number,
  checkpoint: "price_5m" | "price_15m" | "price_1h",
  price: number,
  outcome?: "continued" | "reversed" | "flat"
): Promise<void> {
  await ensureSchema();
  const setOutcome = outcome ? `, outcome = $3` : ``;
  const params: Array<number | string> = outcome ? [id, price, outcome] : [id, price];
  await dbQuery(
    `UPDATE helix_signal_outcomes SET ${checkpoint} = $2${setOutcome} WHERE id = $1`,
    params
  );
}

function parseDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

/**
 * Normalize a pg DATE column to a clean ISO `YYYY-MM-DD` string (#77 Bug 1).
 *
 * node-postgres returns DATE columns as JS Date objects by default (no setTypeParser override here),
 * so `String(r.edition_for).slice(0,10)` yields garbage like "Mon Jun 29" — which the client then
 * fed to `new Date("Mon Jun 29T12:00:00")` → Invalid Date → the "FOR INVALID DATE" headline. Handle
 * BOTH shapes: a Date object (read its UTC Y-M-D — DATE has no timezone, midnight-UTC is the day) and
 * an already-ISO string (slice). Falls back to the raw stringified first 10 chars only if neither
 * matches, so callers always get a stable value.
 *
 * Exported (2026-07-13 Night Hawk 0DTE audit): ecosystem-context.ts runs its own
 * raw dbQuery()s against DATE columns (nighthawk_play_outcomes.edition_for,
 * zerodte_setup_log.session_date) and was re-introducing the exact String(Date)
 * garbage this helper exists to prevent — live-caught on the 0DTE board's
 * nighthawk_echo ("Fri Jul 10 2026 00:00:00 GMT+0000 (Coordinated Universal
 * Time)"). Any raw-query consumer of a DATE column must funnel through here.
 */
export function isoDateString(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const s = String(value ?? "");
  // Already ISO (e.g. "2026-06-29" or "2026-06-29T00:00:00.000Z") — take the date part.
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  // A stringified Date ("Mon Jun 29 2026 …") — re-parse to recover the ISO date.
  const reparsed = new Date(s);
  if (!Number.isNaN(reparsed.getTime())) return reparsed.toISOString().slice(0, 10);
  return s.slice(0, 10);
}

/**
 * The TIMESTAMPTZ twin of {@link isoDateString} — normalize an outbound instant column to ISO 8601.
 *
 * node-postgres hands TIMESTAMPTZ back as a JS `Date` for the same reason it does DATE (no
 * `setTypeParser` override in this repo), so `String(r.observed_at)` runs `Date.prototype.toString()`
 * and serializes the wire as:
 *
 *   "Fri Aug 07 2026 17:31:36 GMT+0000 (Coordinated Universal Time)"
 *
 * — captured live on 2026-08-07 from `GET /api/admin/zerodte/funnel`, on every one of the 500
 * `raw_rejections` rows. The declared `observed_at: string` is TRUE as a type and FALSE as a
 * contract, exactly like the `session_date` case this file already documents above. Four concrete
 * consequences, none of which a type-check can see:
 *
 *  1. SECOND RESOLUTION. `Date.prototype.toString()` has no sub-second field, so the millisecond
 *     component is silently dropped. The 0DTE scanner writes on a ~5s cadence (1287 gate_blocked
 *     events on 2026-08-07 alone); once two rows share a second, their true order is unrecoverable
 *     at the API boundary even though the DB stored it.
 *  2. NOT A ROUND-TRIP GUARANTEE. This format is implementation-defined by ECMA-262 (§21.4.4.41.4) —
 *     V8 happens to re-parse it, but no other consumer is required to. Any non-JS reader of these
 *     admin/debug endpoints (a notebook, jq, a Python probe) gets an unparseable string.
 *  3. LOCAL TIME. `toString()` renders in the *process* timezone, so the same row serializes
 *     differently depending on the container's TZ. ISO with an explicit offset does not.
 *  4. LEXICOGRAPHIC SORT IS GARBAGE. Sorting a field typed `string` is the obvious client-side move,
 *     and on this format it orders by weekday name — "Fri" < "Mon" < "Sat" — silently scrambling a
 *     chronology. ISO 8601 is designed so lexicographic order IS chronological order.
 *
 * Returns `null` for a null/undefined/unparseable input rather than the string "null", so a genuinely
 * absent timestamp stays absent instead of becoming a truthy value downstream.
 */
export function isoTimestampString(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Normalize an UNTRUSTED inbound date string to a clean ISO `YYYY-MM-DD`, or null if it is not a safe
 * date (#77 Bug 1, inbound twin). Use this on any value bound for a `$n::date` parameter: a non-ISO
 * string (e.g. the legacy year-stripped `String(Date).slice(0,10)` label "Mon Jun 29") makes Postgres
 * throw `invalid input syntax for type date`, which surfaces as a 502 + error-sink record for what is
 * really bad client input. Accept an already-ISO value as-is; recover a stringified Date that still
 * carries a 4-digit year; reject a yearless/garbage label (a reparse would silently query the wrong
 * year). The inverse of {@link isoDateString} (which normalizes outbound DATE columns to ISO).
 */
export function normalizeIsoDateInput(raw: string | null | undefined): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  // Already ISO-shaped — round-trip through Date to reject structurally-ISO-but-invalid values
  // (e.g. "2026-13-45", "2026-02-30") that would still throw at `$1::date`.
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const iso = s.slice(0, 10);
    const d = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
  }
  // A stringified Date that still carries a 4-digit year (e.g. "Mon Jun 29 2026 …") — recover it.
  if (/\b\d{4}\b/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  return null;
}

function parseTimestamptz(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function insertFlowAlert(row: {
  alert_id: string;
  ticker: string;
  strike: number | null;
  expiry: string | null;
  option_type: string;
  total_premium: number;
  score: number;
  created_at: string | null;
  raw_payload: unknown;
}): Promise<boolean> {
  await ensureSchema();
  const res = await dbQuery(
    `
    INSERT INTO flow_alerts (
      alert_id, ticker, strike, expiry, option_type,
      total_premium, score, source, created_at, raw_payload
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,'unusual_whales',$8,$9::jsonb)
    ON CONFLICT (alert_id) DO NOTHING
    RETURNING id
    `,
    [
      row.alert_id,
      row.ticker,
      row.strike,
      parseDate(row.expiry),
      row.option_type,
      row.total_premium,
      Number.isFinite(row.score) ? row.score : 0,
      parseTimestamptz(row.created_at),
      JSON.stringify(row.raw_payload ?? {}),
    ]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function insertSpxSignalLog(row: {
  signal_key: string;
  action: string;
  bias: string;
  score: number;
  confidence: number;
  price: number | null;
  entry: number | null;
  stop: number | null;
  target: number | null;
  headline: string;
  factors: unknown;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO spx_signal_log (
      signal_key, action, bias, score, confidence, price,
      entry, stop, target, headline, factors
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
    ON CONFLICT (signal_key) DO NOTHING
    `,
    [
      row.signal_key,
      row.action,
      row.bias,
      row.score,
      row.confidence,
      row.price,
      row.entry,
      row.stop,
      row.target,
      row.headline,
      JSON.stringify(row.factors ?? []),
    ]
  );
}

/**
 * Persists one SHADOW-MODE factor observation (src/lib/spx-signals-shadow.ts).
 * Same idiom as insertSpxSignalLog above — no ON CONFLICT dedup, since unlike
 * spx_signal_log (one row per NEW play) this is expected to write one row per
 * factor per evaluation tick, and later evidence-gathering wants every tick,
 * not just changes.
 */
export async function insertShadowFactorObservation(row: {
  session_date: string;
  factor_name: string;
  available: boolean;
  implied_weight: number;
  direction: string;
  detail: string;
  price_at_observation: number | null;
  actual_score: number | null;
  actual_grade: string | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO spx_confluence_shadow_observations (
      session_date, factor_name, available, implied_weight, direction, detail,
      price_at_observation, actual_score, actual_grade
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `,
    [
      row.session_date,
      row.factor_name,
      row.available,
      row.implied_weight,
      row.direction,
      row.detail,
      row.price_at_observation,
      row.actual_score,
      row.actual_grade,
    ]
  );
}

/**
 * Persists one retrospective engine-state snapshot (task #108,
 * src/lib/providers/spx-signal-log.ts's maybeLogSpxEngineSnapshot). Same
 * "always insert, caller already decided whether to call" idiom as
 * insertShadowFactorObservation above — the throttle (only write on a real
 * phase/action/gates.blocks state transition) lives in the caller, not here,
 * so this function itself has no ON CONFLICT / dedup logic.
 */
export async function insertSpxEngineSnapshot(row: {
  session_date: string;
  phase: string;
  action: string;
  direction: string | null;
  score: number;
  gates_passed: boolean;
  gates_blocks: string[];
  thesis: string;
  as_of: string | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO spx_engine_snapshots (
      session_date, phase, action, direction, score,
      gates_passed, gates_blocks, thesis, as_of
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
    `,
    [
      row.session_date,
      row.phase,
      row.action,
      row.direction,
      row.score,
      row.gates_passed,
      JSON.stringify(row.gates_blocks ?? []),
      row.thesis,
      row.as_of,
    ]
  );
}

export async function fetchRecentSpxEngineSnapshots(limit = 50): Promise<
  Array<{
    id: number;
    observed_at: string;
    session_date: string;
    phase: string;
    action: string;
    direction: string | null;
    score: number;
    gates_passed: boolean;
    gates_blocks: unknown;
    thesis: string;
    as_of: string | null;
  }>
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, observed_at, session_date, phase, action, direction, score,
           gates_passed, gates_blocks, thesis, as_of
    FROM spx_engine_snapshots
    ORDER BY observed_at DESC
    LIMIT $1
    `,
    [limit]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    session_date: isoDateString(r.session_date),
    phase: String(r.phase),
    action: String(r.action),
    direction: r.direction != null ? String(r.direction) : null,
    score: Number(r.score),
    gates_passed: Boolean(r.gates_passed),
    gates_blocks: r.gates_blocks,
    thesis: String(r.thesis),
    as_of: isoTimestampString(r.as_of),
  }));
}

/** Persists one throttled playbook-shadow state transition (Phase 1 evidence). */
export async function insertPlaybookShadowObservation(row: {
  session_date: string;
  primary_playbook_id: string | null;
  regime: string | null;
  gamma_regime: string | null;
  price_at_observation: number | null;
  engine_action: string;
  engine_score: number;
  verdicts: unknown;
  pipeline_audit?: unknown;
  feature_snapshot?: unknown;
  instance_transitions?: unknown;
  gate_blocks?: unknown;
  first_block_category?: string | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO spx_playbook_shadow_observations (
      session_date, primary_playbook_id, regime, gamma_regime,
      price_at_observation, engine_action, engine_score, verdicts,
      pipeline_audit, feature_snapshot, instance_transitions,
      gate_blocks, first_block_category
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$13)
    `,
    [
      row.session_date,
      row.primary_playbook_id,
      row.regime,
      row.gamma_regime,
      row.price_at_observation,
      row.engine_action,
      row.engine_score,
      JSON.stringify(row.verdicts ?? []),
      row.pipeline_audit != null ? JSON.stringify(row.pipeline_audit) : null,
      row.feature_snapshot != null ? JSON.stringify(row.feature_snapshot) : null,
      JSON.stringify(row.instance_transitions ?? []),
      row.gate_blocks != null ? JSON.stringify(row.gate_blocks) : null,
      row.first_block_category ?? null,
    ]
  );
}

export async function loadPlaybookInstanceStates(
  sessionDate: string
): Promise<
  Array<{
    instance_id: string;
    playbook_id: string;
    direction: "long" | "short" | null;
    state:
      | "idle"
      | "armed"
      | "triggered"
      | "blocked"
      | "entry_pending"
      | "open"
      | "managing"
      | "exit_pending"
      | "closed"
      | "invalidated"
      | "expired"
      | "cancelled";
    armed_poll_count: number;
    triggered_at_ms: number | null;
    armed_at_ms: number | null;
    invalidated_at_ms: number | null;
    trigger_count: number;
  }>
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT instance_id, playbook_id, direction, state,
           COALESCE(armed_poll_count, 0) AS armed_poll_count,
           COALESCE(trigger_count, 0) AS trigger_count,
           (EXTRACT(EPOCH FROM triggered_at) * 1000)::bigint AS triggered_at_ms,
           (EXTRACT(EPOCH FROM armed_at) * 1000)::bigint AS armed_at_ms,
           (EXTRACT(EPOCH FROM invalidated_at) * 1000)::bigint AS invalidated_at_ms
    FROM spx_playbook_instances
    WHERE session_date = $1
    `,
    [sessionDate]
  );
  return res.rows.map((r) => ({
    instance_id: String(r.instance_id),
    playbook_id: String(r.playbook_id),
    direction:
      r.direction === "long" || r.direction === "short"
        ? r.direction
        : null,
    state: String(r.state) as
      | "idle"
      | "armed"
      | "triggered"
      | "blocked"
      | "entry_pending"
      | "open"
      | "managing"
      | "exit_pending"
      | "closed"
      | "invalidated"
      | "expired"
      | "cancelled",
    armed_poll_count: Number(r.armed_poll_count ?? 0),
    triggered_at_ms:
      r.triggered_at_ms != null && Number.isFinite(Number(r.triggered_at_ms))
        ? Number(r.triggered_at_ms)
        : null,
    armed_at_ms:
      r.armed_at_ms != null && Number.isFinite(Number(r.armed_at_ms))
        ? Number(r.armed_at_ms)
        : null,
    invalidated_at_ms:
      r.invalidated_at_ms != null && Number.isFinite(Number(r.invalidated_at_ms))
        ? Number(r.invalidated_at_ms)
        : null,
    trigger_count: Number(r.trigger_count ?? 0),
  }));
}

export async function loadPlaybookArmedPollCounts(sessionDate: string): Promise<Map<string, number>> {
  const rows = await loadPlaybookInstanceStates(sessionDate);
  return new Map(rows.map((r) => [r.instance_id, r.armed_poll_count]));
}

/** Count trigger episodes per playbook for session risk governor (includes invalidated-without-open). */
export async function loadPlaybookTriggerCountsByPb(sessionDate: string): Promise<Map<string, number>> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT playbook_id, COUNT(*)::int AS trigger_count
    FROM spx_playbook_instances
    WHERE session_date = $1
      AND (
        trigger_count > 0
        OR triggered_at IS NOT NULL
        OR opened_at IS NOT NULL
        OR state IN ('triggered', 'entry_pending', 'open', 'managing', 'exit_pending', 'blocked')
      )
    GROUP BY playbook_id
    `,
    [sessionDate]
  );
  return new Map(res.rows.map((r) => [String(r.playbook_id), Number(r.trigger_count)]));
}

export async function syncPlaybookArmedPollCounts(counts: ReadonlyMap<string, number>): Promise<void> {
  if (!counts.size) return;
  await ensureSchema();
  for (const [instanceId, count] of counts) {
    await dbQuery(
      `
      UPDATE spx_playbook_instances
      SET armed_poll_count = $2, updated_at = NOW()
      WHERE instance_id = $1
      `,
      [instanceId, count]
    );
  }
}

export async function upsertPlaybookInstances(
  sessionDate: string,
  rows: Array<{
    instance_id: string;
    playbook_id: string;
    direction: "long" | "short" | null;
    state:
      | "idle"
      | "armed"
      | "triggered"
      | "blocked"
      | "entry_pending"
      | "open"
      | "managing"
      | "exit_pending"
      | "closed"
      | "invalidated"
      | "expired"
      | "cancelled";
    feature_snapshot: unknown;
    detail: string;
    trigger_price?: number | null;
    reason_invalidated?: string | null;
    reason_blocked?: string | null;
    armed_poll_count?: number | null;
  }>
): Promise<void> {
  if (!rows.length) return;
  await ensureSchema();

  // 2026-08-01 CTO perf audit (P2): was one INSERT..ON CONFLICT round-trip per row on the SPX
  // playbook scan hot path — same fixable anti-pattern as upsertNighthawkPlayOutcomes (~line
  // 7352), just applied here. Each row's tuple repeats its own `state` parameter (e.g. $b+5)
  // across the armed_at/triggered_at/.../trigger_count CASE expressions — a bound parameter can
  // appear multiple times within one statement, so this reproduces the exact per-row derived-
  // timestamp logic from the old per-row query, just batched into one multi-row VALUES list. The
  // ON CONFLICT...DO UPDATE clause is unchanged and unconditionally shared: Postgres evaluates it
  // per conflicting row against EXCLUDED regardless of how many rows are in the VALUES list.
  const params: Array<string | number | null> = [];
  const tuples = rows
    .map((row, i) => {
      const b = i * 11;
      params.push(
        row.instance_id,
        sessionDate,
        row.playbook_id,
        row.direction,
        row.state,
        JSON.stringify(row.feature_snapshot),
        row.detail,
        row.trigger_price ?? null,
        row.reason_invalidated ?? null,
        row.reason_blocked ?? null,
        row.armed_poll_count ?? null
      );
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},
        CASE WHEN $${b + 5} = 'armed' THEN NOW() ELSE NULL END,
        CASE WHEN $${b + 5} IN ('triggered', 'blocked', 'entry_pending') THEN NOW() ELSE NULL END,
        CASE WHEN $${b + 5} = 'invalidated' THEN NOW() ELSE NULL END,
        CASE WHEN $${b + 5} = 'open' THEN NOW() ELSE NULL END,
        CASE WHEN $${b + 5} = 'closed' THEN NOW() ELSE NULL END,
        $${b + 6}::jsonb, $${b + 7},
        $${b + 8}, $${b + 9}, $${b + 10}, COALESCE($${b + 11}, 0),
        CASE WHEN $${b + 5} = 'triggered' THEN 1 ELSE 0 END,
        NOW())`;
    })
    .join(", ");

  await dbQuery(
    `
    INSERT INTO spx_playbook_instances (
      instance_id, session_date, playbook_id, direction, state,
      armed_at, triggered_at, invalidated_at, opened_at, closed_at,
      feature_snapshot, detail,
      trigger_price, reason_invalidated, reason_blocked, armed_poll_count, trigger_count, updated_at
    )
    VALUES ${tuples}
    ON CONFLICT (instance_id) DO UPDATE SET
      direction = EXCLUDED.direction,
      state = EXCLUDED.state,
      armed_at = COALESCE(spx_playbook_instances.armed_at,
        CASE WHEN EXCLUDED.state = 'armed' THEN NOW() ELSE NULL END),
      triggered_at = COALESCE(spx_playbook_instances.triggered_at,
        CASE WHEN EXCLUDED.state IN ('triggered', 'blocked', 'entry_pending') THEN NOW() ELSE NULL END),
      invalidated_at = COALESCE(spx_playbook_instances.invalidated_at,
        CASE WHEN EXCLUDED.state = 'invalidated' THEN NOW() ELSE NULL END),
      opened_at = COALESCE(spx_playbook_instances.opened_at,
        CASE WHEN EXCLUDED.state = 'open' THEN NOW() ELSE NULL END),
      closed_at = COALESCE(spx_playbook_instances.closed_at,
        CASE WHEN EXCLUDED.state = 'closed' THEN NOW() ELSE NULL END),
      feature_snapshot = EXCLUDED.feature_snapshot,
      detail = EXCLUDED.detail,
      trigger_price = COALESCE(spx_playbook_instances.trigger_price, EXCLUDED.trigger_price),
      reason_invalidated = COALESCE(EXCLUDED.reason_invalidated, spx_playbook_instances.reason_invalidated),
      reason_blocked = COALESCE(EXCLUDED.reason_blocked, spx_playbook_instances.reason_blocked),
      armed_poll_count = GREATEST(COALESCE(spx_playbook_instances.armed_poll_count, 0), COALESCE(EXCLUDED.armed_poll_count, 0)),
      trigger_count = CASE
        WHEN EXCLUDED.state = 'triggered'
          AND spx_playbook_instances.state IS DISTINCT FROM 'triggered'
        THEN COALESCE(spx_playbook_instances.trigger_count, 0) + 1
        ELSE COALESCE(spx_playbook_instances.trigger_count, EXCLUDED.trigger_count, 0)
      END,
      updated_at = NOW()
    `,
    params
  );
}

export async function insertPlaybookInstanceEvents(
  rows: Array<{
    session_date: string;
    instance_id: string;
    playbook_id: string;
    event_type: string;
    direction: "long" | "short" | null;
    price_at_event: number | null;
    reason: string | null;
    gate_blocks: string[] | null;
    feature_snapshot: unknown;
    engine_action: string | null;
    executable: boolean | null;
    counterfactual_mfe_pts: number | null;
    counterfactual_mae_pts: number | null;
  }>
): Promise<void> {
  if (!rows.length) return;
  await ensureSchema();
  const lockKey = `playbook-instance-events:${rows[0]!.session_date}`;
  const locked = await tryAdvisoryLock(lockKey);
  if (!locked) return;
  try {
    // 2026-08-01 CTO perf audit (P1): this loop used to run N sequential INSERTs while HOLDING
    // the advisory lock, so lock hold time (and any other caller blocked on the same
    // session-date key) scaled linearly with row count. Single multi-row INSERT (one
    // round-trip) instead — same pattern as upsertNighthawkPlayOutcomes (~line 7352).
    const params: Array<string | number | boolean | null> = [];
    const tuples = rows
      .map((row, i) => {
        const b = i * 13;
        params.push(
          row.session_date,
          row.instance_id,
          row.playbook_id,
          row.event_type,
          row.direction,
          row.price_at_event,
          row.reason,
          row.gate_blocks != null ? JSON.stringify(row.gate_blocks) : null,
          JSON.stringify(row.feature_snapshot),
          row.engine_action,
          row.executable,
          row.counterfactual_mfe_pts,
          row.counterfactual_mae_pts
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8}::jsonb,$${b + 9}::jsonb,$${b + 10},$${b + 11},$${b + 12},$${b + 13})`;
      })
      .join(", ");

    await dbQuery(
      `
      INSERT INTO spx_playbook_instance_events (
        session_date, instance_id, playbook_id, event_type, direction,
        price_at_event, reason, gate_blocks, feature_snapshot, engine_action,
        executable, counterfactual_mfe_pts, counterfactual_mae_pts
      )
      VALUES ${tuples}
      `,
      params
    );
  } finally {
    await releaseAdvisoryLock(lockKey);
  }
}

export async function patchPlaybookInstanceBlocked(input: {
  instance_id: string;
  reason_blocked: string;
  executable: boolean;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE spx_playbook_instances
    SET reason_blocked = $2, executable = $3, updated_at = NOW()
    WHERE instance_id = $1
    `,
    [input.instance_id, input.reason_blocked, input.executable]
  );
}

export async function patchPlaybookInstanceOpened(input: {
  instance_id: string;
  opened_at?: string;
  option_contract_candidate?: unknown;
  executable?: boolean;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE spx_playbook_instances
    SET opened_at = COALESCE($2::timestamptz, NOW()),
        option_contract_candidate = COALESCE($3::jsonb, option_contract_candidate),
        executable = COALESCE($4, executable, true),
        updated_at = NOW()
    WHERE instance_id = $1
    `,
    [
      input.instance_id,
      input.opened_at ?? null,
      input.option_contract_candidate != null ? JSON.stringify(input.option_contract_candidate) : null,
      input.executable ?? true,
    ]
  );
}

export async function loadTriggeredPlaybookInstances(sessionDate: string): Promise<
  Array<{
    instance_id: string;
    playbook_id: string;
    direction: "long" | "short" | null;
    trigger_price: number | null;
    triggered_at_ms: number | null;
    counterfactual_mfe_pts: number;
    counterfactual_mae_pts: number;
    counterfactual_eval: unknown;
    opened_at: string | null;
  }>
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT instance_id, playbook_id, direction, trigger_price,
           (EXTRACT(EPOCH FROM triggered_at) * 1000)::bigint AS triggered_at_ms,
           COALESCE(counterfactual_mfe_pts, 0) AS counterfactual_mfe_pts,
           COALESCE(counterfactual_mae_pts, 0) AS counterfactual_mae_pts,
           counterfactual_eval,
           opened_at
    FROM spx_playbook_instances
    WHERE session_date = $1
      AND state IN ('triggered', 'blocked', 'entry_pending')
      AND triggered_at IS NOT NULL
      AND opened_at IS NULL
    `,
    [sessionDate]
  );
  return res.rows.map((r) => ({
    instance_id: String(r.instance_id),
    playbook_id: String(r.playbook_id),
    direction:
      r.direction === "long" || r.direction === "short"
        ? r.direction
        : null,
    trigger_price: r.trigger_price != null ? Number(r.trigger_price) : null,
    triggered_at_ms:
      r.triggered_at_ms != null && Number.isFinite(Number(r.triggered_at_ms))
        ? Number(r.triggered_at_ms)
        : null,
    counterfactual_mfe_pts: Number(r.counterfactual_mfe_pts ?? 0),
    counterfactual_mae_pts: Number(r.counterfactual_mae_pts ?? 0),
    counterfactual_eval: r.counterfactual_eval ?? null,
    opened_at: isoTimestampString(r.opened_at),
  }));
}

export async function finalizePlaybookCounterfactualIfActive(
  instanceId: string,
  reason: string,
  nowMs: number
): Promise<void> {
  await ensureSchema();
  const res = await dbQuery(
    `SELECT counterfactual_eval FROM spx_playbook_instances WHERE instance_id = $1`,
    [instanceId]
  );
  const raw = res.rows[0]?.counterfactual_eval;
  if (!raw || typeof raw !== "object") return;
  const o = raw as { exit_reason_counterfactual?: string };
  if (o.exit_reason_counterfactual !== "active") return;
  await dbQuery(
    `
    UPDATE spx_playbook_instances
    SET counterfactual_eval = jsonb_set(
          jsonb_set(counterfactual_eval, '{exit_reason_counterfactual}', to_jsonb($2::text)),
          '{counterfactual_window_end_ms}',
          to_jsonb($3::bigint)
        ),
        updated_at = NOW()
    WHERE instance_id = $1
    `,
    [instanceId, reason, nowMs]
  );
}

export async function patchPlaybookInstanceCounterfactualEval(
  instanceId: string,
  evalPayload: unknown
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE spx_playbook_instances
    SET counterfactual_eval = $2::jsonb,
        updated_at = NOW()
    WHERE instance_id = $1
    `,
    [instanceId, JSON.stringify(evalPayload)]
  );
}

export async function updatePlaybookInstanceCounterfactual(
  instanceId: string,
  mfePts: number,
  maePts: number
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE spx_playbook_instances
    SET counterfactual_mfe_pts = GREATEST(COALESCE(counterfactual_mfe_pts, 0), $2),
        counterfactual_mae_pts = GREATEST(COALESCE(counterfactual_mae_pts, 0), $3),
        updated_at = NOW()
    WHERE instance_id = $1
    `,
    [instanceId, mfePts, maePts]
  );
}

export async function fetchPlaybookEvidenceRows(opts?: {
  oos_only?: boolean;
  since_date?: string;
}): Promise<
  Array<{
    instance_id: string;
    session_date: string;
    playbook_id: string;
    direction: string | null;
    state: string;
    armed_at: string | null;
    triggered_at: string | null;
    invalidated_at: string | null;
    opened_at: string | null;
    executable: boolean | null;
    reason_blocked: string | null;
    trigger_price: number | null;
    counterfactual_mfe_pts: number | null;
    counterfactual_mae_pts: number | null;
    pnl_pts: number | null;
    mfe_pts: number | null;
    mae_pts: number | null;
    outcome: string | null;
    gamma_regime: string | null;
    blocked_events: number;
  }>
> {
  await ensureSchema();
  const oosOnly = opts?.oos_only !== false;
  const since = opts?.since_date ?? "2026-07-10";
  const res = await dbQuery(
    `
    SELECT
      i.instance_id,
      i.session_date::text,
      i.playbook_id,
      i.direction,
      i.state,
      i.armed_at,
      i.triggered_at,
      i.invalidated_at,
      i.opened_at,
      i.executable,
      i.reason_blocked,
      i.trigger_price,
      i.counterfactual_mfe_pts,
      i.counterfactual_mae_pts,
      o.pnl_pts,
      o.mfe_pts,
      o.mae_pts,
      o.outcome,
      (i.feature_snapshot->>'gamma_regime') AS gamma_regime,
      (
        SELECT COUNT(*)::int FROM spx_playbook_instance_events e
        WHERE e.instance_id = i.instance_id AND e.event_type = 'blocked'
      ) AS blocked_events
    FROM spx_playbook_instances i
    LEFT JOIN spx_play_outcomes o
      ON o.outcome <> 'open'
     AND (
       o.playbook_instance_id = i.instance_id
       OR (
         o.playbook_instance_id IS NULL
         AND o.playbook_id = i.playbook_id
         AND o.session_date = i.session_date
         AND o.direction IS NOT DISTINCT FROM i.direction
       )
     )
    WHERE ($1::boolean = false OR i.session_date >= $2::date)
    ORDER BY i.session_date DESC, i.playbook_id
    `,
    [oosOnly, since]
  );
  return res.rows.map((r) => ({
    instance_id: String(r.instance_id),
    session_date: isoDateString(r.session_date),
    playbook_id: String(r.playbook_id),
    direction: r.direction != null ? String(r.direction) : null,
    state: String(r.state),
    armed_at: isoTimestampString(r.armed_at),
    triggered_at: isoTimestampString(r.triggered_at),
    invalidated_at: isoTimestampString(r.invalidated_at),
    opened_at: isoTimestampString(r.opened_at),
    executable: r.executable != null ? Boolean(r.executable) : null,
    reason_blocked: r.reason_blocked != null ? String(r.reason_blocked) : null,
    trigger_price: r.trigger_price != null ? Number(r.trigger_price) : null,
    counterfactual_mfe_pts:
      r.counterfactual_mfe_pts != null ? Number(r.counterfactual_mfe_pts) : null,
    counterfactual_mae_pts:
      r.counterfactual_mae_pts != null ? Number(r.counterfactual_mae_pts) : null,
    pnl_pts: r.pnl_pts != null ? Number(r.pnl_pts) : null,
    mfe_pts: r.mfe_pts != null ? Number(r.mfe_pts) : null,
    mae_pts: r.mae_pts != null ? Number(r.mae_pts) : null,
    outcome: r.outcome != null ? String(r.outcome) : null,
    gamma_regime: r.gamma_regime != null ? String(r.gamma_regime) : null,
    blocked_events: Number(r.blocked_events ?? 0),
  }));
}

/** Full promotion-evidence rows — mirrors CLI sample-builder query (#20b). */
export async function fetchPlaybookPromotionEvidenceRows(opts?: {
  oos_only?: boolean;
  since_date?: string;
}): Promise<
  Array<{
    instance_id: string;
    session_date: string;
    playbook_id: string;
    armed_at: string | null;
    triggered_at: string | null;
    opened_at: string | null;
    reason_blocked: string | null;
    counterfactual_mfe_pts: number | null;
    counterfactual_mae_pts: number | null;
    counterfactual_eval: unknown;
    option_contract_candidate: unknown;
    pnl_pts: number | null;
    mfe_pts: number | null;
    mae_pts: number | null;
    outcome: string | null;
    execution_sim: { round_trip_cost_pts?: number | null } | null;
    has_execution_sim: boolean;
    blocked_events: number;
    trigger_feature_snapshot: Record<string, unknown> | null;
  }>
> {
  await ensureSchema();
  const oosOnly = opts?.oos_only !== false;
  const since = opts?.since_date ?? "2026-07-10";
  const res = await dbQuery(
    `
    SELECT
      i.instance_id,
      i.session_date::text,
      i.playbook_id,
      i.armed_at,
      i.triggered_at,
      i.opened_at,
      i.reason_blocked,
      i.counterfactual_mfe_pts,
      i.counterfactual_mae_pts,
      i.counterfactual_eval,
      i.option_contract_candidate,
      o.pnl_pts,
      o.mfe_pts,
      o.mae_pts,
      o.outcome,
      o.option_ticket,
      (SELECT COUNT(*)::int FROM spx_playbook_instance_events e
        WHERE e.instance_id = i.instance_id AND e.event_type = 'blocked') AS blocked_events,
      (SELECT e.feature_snapshot FROM spx_playbook_instance_events e
        WHERE e.instance_id = i.instance_id AND e.event_type = 'triggered'
        ORDER BY e.observed_at ASC LIMIT 1) AS trigger_feature_snapshot
    FROM spx_playbook_instances i
    LEFT JOIN spx_play_outcomes o
      ON o.outcome <> 'open'
     AND (
       o.playbook_instance_id = i.instance_id
       OR (
         o.playbook_instance_id IS NULL
         AND o.playbook_id = i.playbook_id
         AND o.session_date = i.session_date
         AND o.direction IS NOT DISTINCT FROM i.direction
       )
     )
    WHERE ($1::boolean = false OR i.session_date >= $2::date)
    ORDER BY i.session_date, i.playbook_id
    LIMIT 50000
    `,
    [oosOnly, since]
  );
  return res.rows.map((r) => {
    const optionTicket =
      r.option_ticket && typeof r.option_ticket === "object"
        ? (r.option_ticket as Record<string, unknown>)
        : null;
    const executionSim =
      optionTicket?.execution_sim && typeof optionTicket.execution_sim === "object"
        ? (optionTicket.execution_sim as { round_trip_cost_pts?: number | null })
        : null;
    const triggerSnap =
      r.trigger_feature_snapshot && typeof r.trigger_feature_snapshot === "object"
        ? (r.trigger_feature_snapshot as Record<string, unknown>)
        : null;
    return {
      instance_id: String(r.instance_id),
      session_date: isoDateString(r.session_date),
      playbook_id: String(r.playbook_id),
      armed_at: isoTimestampString(r.armed_at),
      triggered_at: isoTimestampString(r.triggered_at),
      opened_at: isoTimestampString(r.opened_at),
      reason_blocked: r.reason_blocked != null ? String(r.reason_blocked) : null,
      counterfactual_mfe_pts:
        r.counterfactual_mfe_pts != null ? Number(r.counterfactual_mfe_pts) : null,
      counterfactual_mae_pts:
        r.counterfactual_mae_pts != null ? Number(r.counterfactual_mae_pts) : null,
      counterfactual_eval: r.counterfactual_eval ?? null,
      option_contract_candidate: r.option_contract_candidate ?? null,
      pnl_pts: r.pnl_pts != null ? Number(r.pnl_pts) : null,
      mfe_pts: r.mfe_pts != null ? Number(r.mfe_pts) : null,
      mae_pts: r.mae_pts != null ? Number(r.mae_pts) : null,
      outcome: r.outcome != null ? String(r.outcome) : null,
      execution_sim: executionSim,
      has_execution_sim: Boolean(executionSim),
      blocked_events: Number(r.blocked_events ?? 0),
      trigger_feature_snapshot: triggerSnap,
    };
  });
}

export async function fetchPlaybookShadowObservationsForSession(
  sessionDate: string,
  limit = 200
): Promise<
  Array<{
    id: number;
    observed_at: string;
    primary_playbook_id: string | null;
    regime: string | null;
    gamma_regime: string | null;
    price_at_observation: number | null;
    engine_action: string;
    engine_score: number;
    verdicts: unknown;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<{
    id: number;
    observed_at: string;
    primary_playbook_id: string | null;
    regime: string | null;
    gamma_regime: string | null;
    price_at_observation: number | null;
    engine_action: string;
    engine_score: number;
    verdicts: unknown;
  }>(
    `
    SELECT id, observed_at, primary_playbook_id, regime, gamma_regime,
           price_at_observation, engine_action, engine_score, verdicts
    FROM spx_playbook_shadow_observations
    WHERE session_date = $1
    ORDER BY observed_at DESC
    LIMIT $2
    `,
    [sessionDate, limit]
  );
  return res.rows;
}

/**
 * Persists one 0DTE Command near-miss/rejection row (task #147,
 * src/lib/zerodte/rejections.ts's persistZeroDteRejections). Same "always insert,
 * caller already decided whether to call" idiom as insertSpxEngineSnapshot above —
 * the throttle (only write on a real per-ticker gate_failed/direction state
 * transition) lives in the caller, not here, so this function itself has no ON
 * CONFLICT / dedup logic. Singular (one row, not a batch) because a scan cycle's
 * rejection count is bounded by the candidate universe (single digits to low
 * tens) — the caller loops this per changed ticker rather than needing a
 * multi-row statement.
 */
export async function insertZeroDteScanRejection(row: {
  session_date: string;
  ticker: string;
  gate_failed: string;
  threshold: number | null;
  gross_premium: number;
  aggression: number | null;
  side_dominance: number | null;
  otm_pct: number | null;
  direction: string | null;
  prints: number;
  first_seen: string | null;
  last_seen: string | null;
  /** Human-readable block sentence (hard-gate rows only; evidence-gate rows pass null). */
  reason?: string | null;
  /** EVERY gate code that failed this evaluation (see blocks_json's schema comment above). */
  blocks?: string[] | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO zerodte_scan_rejections (
      session_date, ticker, gate_failed, threshold, gross_premium,
      aggression, side_dominance, otm_pct, direction, prints,
      first_seen, last_seen, reason, blocks_json
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    `,
    [
      row.session_date,
      row.ticker,
      row.gate_failed,
      row.threshold,
      row.gross_premium,
      row.aggression,
      row.side_dominance,
      row.otm_pct,
      row.direction,
      row.prints,
      row.first_seen,
      row.last_seen,
      row.reason ?? null,
      row.blocks && row.blocks.length > 0 ? JSON.stringify(row.blocks) : null,
    ]
  );
}

export async function insertSwingScanRejection(row: {
  session_date: string;
  scan_phase: string | null;
  ticker: string;
  gate_failed: string;
  score: number | null;
  origins: string[] | null;
  reason: string | null;
  rank: number | null;
  tier0_pool_size: number | null;
  tier1_cap: number | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO swing_scan_rejections (
      session_date, scan_phase, ticker, gate_failed, score, origins,
      reason, rank, tier0_pool_size, tier1_cap
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    `,
    [
      row.session_date,
      row.scan_phase,
      row.ticker,
      row.gate_failed,
      row.score,
      row.origins,
      row.reason,
      row.rank,
      row.tier0_pool_size,
      row.tier1_cap,
    ],
  );
}

export async function fetchZeroDteScanRejections(opts?: {
  ticker?: string;
  session_date?: string;
  /** Filter to one gate code (e.g. "early_window_prime_score") — additive, optional;
   *  omitted means every gate, same as before this filter existed. */
  gate_failed?: string;
  limit?: number;
}): Promise<
  Array<{
    id: number;
    observed_at: string;
    session_date: string;
    ticker: string;
    gate_failed: string;
    threshold: number | null;
    gross_premium: number;
    aggression: number | null;
    side_dominance: number | null;
    otm_pct: number | null;
    direction: string | null;
    prints: number | null;
    first_seen: string | null;
    last_seen: string | null;
    reason: string | null;
    /** Every gate code that failed this evaluation — null on rows written before
     *  blocks_json existed (2026-09-09) or on the four evidence-gate rejections. */
    blocks: string[] | null;
    /** The skip-grading counterfactual (skip-grading.ts's SkipCounterfactual) — null on rows
     *  never graded (either the async grader hasn't reached them yet, or they're ungradeable:
     *  no direction, block after the 15:50 time-stop, or no bars in the plan window). Added
     *  so a caller can see WHICH specific ticker/session a gate's would_have_won/lost verdict
     *  belongs to, not just the aggregate rate `blockedValueLines` (calibration.ts) reports. */
    counterfactual: {
      verdict: "would_have_won" | "would_have_lost" | "ungradeable";
      outcome: "doubled" | "stopped" | "time_stop" | null;
      pnl_pct: number | null;
      basis: "premium" | "underlying" | null;
    } | null;
  }>
> {
  await ensureSchema();
  const limit = opts?.limit ?? 50;
  const ticker = opts?.ticker?.toUpperCase();
  const sessionDate = opts?.session_date;
  const gateFailed = opts?.gate_failed;
  const cols = `id, observed_at, session_date, ticker, gate_failed, threshold,
           gross_premium, aggression, side_dominance, otm_pct, direction, prints,
           first_seen, last_seen, reason, blocks_json, counterfactual_json`;
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (ticker) { params.push(ticker); conditions.push(`ticker = $${params.length}`); }
  if (sessionDate) { params.push(sessionDate); conditions.push(`session_date = $${params.length}`); }
  if (gateFailed) { params.push(gateFailed); conditions.push(`gate_failed = $${params.length}`); }
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const res = await dbQuery(
    `SELECT ${cols} FROM zerodte_scan_rejections ${where} ORDER BY observed_at DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    // `session_date` is a pg DATE, which node-postgres hands back as a JS Date (no setTypeParser
    // override in this repo). `String(aDate)` yields "Fri Aug 07 2026 00:00:00 GMT+0000", so the
    // declared `session_date: string` was TRUE as a type and FALSE as a contract — and that false
    // contract is what let `r.session_date === "2026-08-07"` typecheck in admin-zerodte-health.ts,
    // where it can never be true. Live 2026-08-07: /funnel (which filters in SQL) saw 146 rejection
    // rows while /health (which filtered in JS) reported 0 with `errors: []` — reading as an honest
    // "nothing scanned yet" rather than a dead metric. isoDateString is the repo's documented
    // funnel for exactly this ("Any raw-query consumer of a DATE column must funnel through here").
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
    gate_failed: String(r.gate_failed),
    threshold: r.threshold != null ? Number(r.threshold) : null,
    gross_premium: r.gross_premium != null ? Number(r.gross_premium) : 0,
    aggression: r.aggression != null ? Number(r.aggression) : null,
    side_dominance: r.side_dominance != null ? Number(r.side_dominance) : null,
    otm_pct: r.otm_pct != null ? Number(r.otm_pct) : null,
    direction: r.direction != null ? String(r.direction) : null,
    prints: r.prints != null ? Number(r.prints) : null,
    first_seen: isoTimestampString(r.first_seen),
    last_seen: isoTimestampString(r.last_seen),
    reason: r.reason != null ? String(r.reason) : null,
    // node-postgres parses JSONB columns into a JS value already (unlike DATE, which needs
    // isoDateString's funnel above) — but validate the shape rather than trust it blindly,
    // since a hand-edited row or a future schema change could leave something else there.
    blocks: Array.isArray(r.blocks_json) ? r.blocks_json.map((b: unknown) => String(b)) : null,
    counterfactual: parseZeroDteRejectionCounterfactual(r.counterfactual_json),
  })  );
}

/** Defensive parse of counterfactual_json — never trust a JSONB blob blindly (same discipline as
 *  blocks_json above); a malformed/legacy row reads as null, never as a fabricated verdict. */
export function parseZeroDteRejectionCounterfactual(v: unknown): {
  verdict: "would_have_won" | "would_have_lost" | "ungradeable";
  outcome: "doubled" | "stopped" | "time_stop" | null;
  pnl_pct: number | null;
  basis: "premium" | "underlying" | null;
} | null {
  if (v == null || typeof v !== "object") return null;
  const rec = v as Record<string, unknown>;
  const verdict = rec.verdict;
  if (verdict !== "would_have_won" && verdict !== "would_have_lost" && verdict !== "ungradeable") return null;
  const outcome = rec.outcome === "doubled" || rec.outcome === "stopped" || rec.outcome === "time_stop" ? rec.outcome : null;
  const basis = rec.basis === "premium" || rec.basis === "underlying" ? rec.basis : null;
  const pnl_pct = typeof rec.pnl_pct === "number" && Number.isFinite(rec.pnl_pct) ? rec.pnl_pct : null;
  return { verdict, outcome, pnl_pct, basis };
}

/**
 * TRUE per-kind counts for one session — a `GROUP BY`, not a sample.
 *
 * `fetchZeroDteDiscoveryEvents` takes the newest N rows and the funnel then counts kinds inside
 * that window. That is correct only while N exceeds the day's event count. It does not:
 * MEASURED ON PROD 2026-08-20, mid-session, the admin funnel returned
 * `detected 642 + gate_blocked 1354 + commit 4 = 2000` — exactly `EVENTS_SAMPLE_LIMIT`, i.e. the
 * window was saturated and everything older than the newest 2000 events was invisible.
 *
 * The damage is not evenly spread. `gate_blocked` runs to thousands a session while `commit` runs
 * to single digits, so commits are ~0.2% of the stream and whether ANY of them survive the window
 * is luck of the ordering. At the same instant the board reported `commit_events: 0`, the admin
 * funnel reported 4, and the ledger held 7 committed rows — one quantity, three answers, and the
 * most visible one said nothing had traded on a day that traded seven times.
 *
 * A rare-but-critical event must never compete with a high-volume one for sample slots. This counts
 * in the database, so it is exact regardless of volume, and cheap: one indexed aggregate per call.
 */
export async function countZeroDteDiscoveryEventsByKind(
  sessionDate: string
): Promise<Record<string, number>> {
  await ensureSchema();
  const res = await dbQuery(
    `SELECT kind, COUNT(*)::int AS n FROM zerodte_discovery_events WHERE session_date = $1 GROUP BY kind`,
    [sessionDate]
  );
  const out: Record<string, number> = {};
  for (const r of res.rows) out[String(r.kind)] = Number(r.n);
  return out;
}

/**
 * Distinct tickers that reached `detected` this session — also a real aggregate.
 *
 * Same reasoning as above: `detected` is the second-highest-volume kind, so a sampled distinct
 * count under-reports the funnel's mouth exactly when the session has been busiest.
 */
export async function countZeroDteDetectedTickers(sessionDate: string): Promise<number> {
  await ensureSchema();
  const res = await dbQuery(
    `SELECT COUNT(DISTINCT ticker)::int AS n FROM zerodte_discovery_events WHERE session_date = $1 AND kind = 'detected'`,
    [sessionDate]
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function fetchZeroDteDiscoveryEvents(opts?: {
  session_date?: string;
  ticker?: string;
  kind?: string;
  limit?: number;
}): Promise<
  Array<{
    id: number;
    observed_at: string;
    session_date: string;
    ticker: string;
    kind: string;
    origins: string[] | null;
    score: number | null;
    weighted_score: number | null;
    gate_code: string | null;
    detail: string | null;
    payload: Record<string, unknown> | null;
  }>
> {
  await ensureSchema();
  const limit = opts?.limit ?? 100;
  const sessionDate = opts?.session_date;
  const ticker = opts?.ticker?.toUpperCase();
  const kind = opts?.kind;
  const cols = `id, observed_at, session_date, ticker, kind, origins, score, weighted_score, gate_code, detail, payload`;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (sessionDate) {
    params.push(sessionDate);
    clauses.push(`session_date = $${params.length}`);
  }
  if (ticker) {
    params.push(ticker);
    clauses.push(`ticker = $${params.length}`);
  }
  if (kind) {
    params.push(kind);
    clauses.push(`kind = $${params.length}`);
  }
  params.push(limit);
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const res = await dbQuery(
    `SELECT ${cols} FROM zerodte_discovery_events ${where} ORDER BY observed_at DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
    kind: String(r.kind),
    origins: r.origins != null ? (JSON.parse(JSON.stringify(r.origins)) as string[]) : null,
    score: r.score != null ? Number(r.score) : null,
    weighted_score: r.weighted_score != null ? Number(r.weighted_score) : null,
    gate_code: r.gate_code != null ? String(r.gate_code) : null,
    detail: r.detail != null ? String(r.detail) : null,
    payload: r.payload != null ? (JSON.parse(JSON.stringify(r.payload)) as Record<string, unknown>) : null,
  }));
}

export async function insertZeroDteDiscoveryEvent(row: {
  session_date: string;
  ticker: string;
  kind: string;
  origins?: string[] | null;
  score?: number | null;
  weighted_score?: number | null;
  gate_code?: string | null;
  detail?: string | null;
  payload?: Record<string, unknown> | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `INSERT INTO zerodte_discovery_events (
      session_date, ticker, kind, origins, score, weighted_score, gate_code, detail, payload
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      row.session_date,
      row.ticker.toUpperCase(),
      row.kind,
      row.origins ? JSON.stringify(row.origins) : null,
      row.score ?? null,
      row.weighted_score ?? null,
      row.gate_code ?? null,
      row.detail ?? null,
      row.payload ? JSON.stringify(row.payload) : null,
    ]
  );
}

/**
 * Persists one GEX regime-transition row (task #136,
 * src/lib/providers/gex-regime-events.ts's persistGexRegimeEvents). Same "always
 * insert, caller already decided whether to call" idiom as
 * insertZeroDteScanRejection/insertSpxEngineSnapshot above — the throttle (only
 * write on a real per-(ticker, event type+direction) state transition) lives in
 * the caller, not here.
 */
export async function insertGexRegimeEvent(row: {
  session_date: string;
  ticker: string;
  event_type: string;
  severity: string;
  message: string;
  level: number | null;
  direction: string | null;
  from_value: number | null;
  to_value: number | null;
  detected_at: string | null;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO gex_regime_events (
      session_date, ticker, event_type, severity, message,
      level, direction, from_value, to_value, detected_at
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    `,
    [
      row.session_date,
      row.ticker,
      row.event_type,
      row.severity,
      row.message,
      row.level,
      row.direction,
      row.from_value,
      row.to_value,
      row.detected_at,
    ]
  );
}

export async function fetchGexRegimeEventRows(opts?: { ticker?: string; limit?: number }): Promise<
  Array<{
    id: number;
    observed_at: string;
    session_date: string;
    ticker: string;
    event_type: string;
    severity: string;
    message: string;
    level: number | null;
    direction: string | null;
    from_value: number | null;
    to_value: number | null;
    detected_at: string | null;
  }>
> {
  await ensureSchema();
  const limit = opts?.limit ?? 50;
  const ticker = opts?.ticker?.toUpperCase();
  const cols = `id, observed_at, session_date, ticker, event_type, severity, message,
           level, direction, from_value, to_value, detected_at`;
  const res = ticker
    ? await dbQuery(
        `SELECT ${cols} FROM gex_regime_events WHERE ticker = $1 ORDER BY observed_at DESC LIMIT $2`,
        [ticker, limit]
      )
    : await dbQuery(
        `SELECT ${cols} FROM gex_regime_events ORDER BY observed_at DESC LIMIT $1`,
        [limit]
      );
  return res.rows.map((r) => ({
    id: Number(r.id),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
    event_type: String(r.event_type),
    severity: String(r.severity),
    message: String(r.message),
    level: r.level != null ? Number(r.level) : null,
    direction: r.direction != null ? String(r.direction) : null,
    from_value: r.from_value != null ? Number(r.from_value) : null,
    to_value: r.to_value != null ? Number(r.to_value) : null,
    detected_at: isoTimestampString(r.detected_at),
  }));
}

/**
 * True, unbounded count of gex_regime_events rows observed within the trailing `windowMs` —
 * the exact-count sibling of fetchGexRegimeEventRows' own `ORDER BY observed_at DESC LIMIT`
 * sample. admin-gex-health.ts's "Regime events (24h)" headline on the Thermal health panel
 * used to derive that number from `rows.length` of the 200-row-capped sample, which can never
 * exceed 200 no matter how many real transitions fired across the ~11 heatmap-preset tickers
 * in the window — the same "total silently plateaus at the sample LIMIT" bug class as
 * error-sink.ts's countAuthFailures. This is a separate, cheap aggregate query (COUNT(*) over
 * the same indexed `observed_at` column) so the headline is a real total, not a sample length.
 */
export async function countGexRegimeEventsSince(windowMs: number): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM gex_regime_events
      WHERE observed_at > NOW() - ($1 || ' milliseconds')::interval`,
    [String(Math.max(0, Math.round(windowMs)))]
  );
  return Number(res.rows[0]?.count ?? 0);
}

/**
 * Persists one HELIX flow-anomaly near-miss/rejection row (task #131,
 * src/lib/platform/flow-anomaly-near-misses.ts's persistFlowAnomalyNearMisses).
 * Same "always insert, caller already decided whether/how to throttle" idiom as
 * insertZeroDteScanRejection above — this function has no ON CONFLICT/dedup logic
 * of its own. Singular (one row, not a batch) for the same reason: a single 5-min
 * detector tick's near-miss count is bounded by the candidate universe.
 */
export async function insertFlowAnomalyNearMiss(row: {
  anomaly_type: string;
  ticker: string | null;
  reason: string;
  metric_value: number;
  threshold: number;
  premium: number | null;
  direction: string | null;
  severity: string | null;
  detail: string;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO flow_anomaly_near_misses (
      anomaly_type, ticker, reason, metric_value, threshold,
      premium, direction, severity, detail
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `,
    [
      row.anomaly_type,
      row.ticker,
      row.reason,
      row.metric_value,
      row.threshold,
      row.premium,
      row.direction,
      row.severity,
      row.detail,
    ]
  );
}

export async function fetchFlowAnomalyNearMisses(opts?: { ticker?: string; limit?: number }): Promise<
  Array<{
    id: number;
    observed_at: string;
    anomaly_type: string;
    ticker: string | null;
    reason: string;
    metric_value: number;
    threshold: number;
    premium: number | null;
    direction: string | null;
    severity: string | null;
    detail: string;
  }>
> {
  await ensureSchema();
  const limit = opts?.limit ?? 50;
  const ticker = opts?.ticker?.toUpperCase();
  const cols = `id, observed_at, anomaly_type, ticker, reason, metric_value,
           threshold, premium, direction, severity, detail`;
  const res = ticker
    ? await dbQuery(
        `SELECT ${cols} FROM flow_anomaly_near_misses WHERE ticker = $1 ORDER BY observed_at DESC LIMIT $2`,
        [ticker, limit]
      )
    : await dbQuery(
        `SELECT ${cols} FROM flow_anomaly_near_misses ORDER BY observed_at DESC LIMIT $1`,
        [limit]
      );
  return res.rows.map((r) => ({
    id: Number(r.id),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    anomaly_type: String(r.anomaly_type),
    ticker: r.ticker != null ? String(r.ticker) : null,
    reason: String(r.reason),
    metric_value: Number(r.metric_value),
    threshold: Number(r.threshold),
    premium: r.premium != null ? Number(r.premium) : null,
    direction: r.direction != null ? String(r.direction) : null,
    severity: r.severity != null ? String(r.severity) : null,
    detail: String(r.detail),
  }));
}

/**
 * Reads the flow_anomalies table (migration 004_god_tier_features.sql) — the
 * COMMITTED half of HELIX's anomaly pipeline: every LARGE_PREMIUM_PRINT /
 * DIRECTIONAL_FLOW_SKEW candidate that cleared detectFlowAnomalies' real
 * threshold AND survived route.ts's 15-min same-type+ticker dedup window (see
 * flow-anomaly-detection.ts's module doc). Plain SELECT, no new writer — the
 * market-regime-detector cron (route.ts) is already the sole writer.
 *
 * Task #134's admin-helix-health.ts pairs this with fetchFlowAnomalyNearMisses
 * (task #131, the REJECTED half) using the SAME committed/rejected-union
 * pattern admin-zerodte-health.ts already established for
 * zerodte_setup_log/zerodte_scan_rejections — this is that pattern's THIRD
 * instance, after 0DTE Command and (implicitly) SPX Slayer's engine snapshots.
 */
export type FlowAnomalyRow = {
  id: number;
  detected_at: string;
  anomaly_type: string;
  ticker: string | null;
  detail: string;
  premium: number | null;
  direction: string | null;
  severity: string | null;
};

export async function fetchFlowAnomalies(opts?: { limit?: number }): Promise<FlowAnomalyRow[]> {
  await ensureSchema();
  const limit = opts?.limit ?? 500;
  const res = await dbQuery(
    `SELECT id, detected_at, anomaly_type, ticker, detail, premium, direction, severity
     FROM flow_anomalies ORDER BY detected_at DESC LIMIT $1`,
    [limit]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    detected_at: isoTimestampString(r.detected_at) ?? "",
    anomaly_type: String(r.anomaly_type),
    ticker: r.ticker != null ? String(r.ticker) : null,
    detail: String(r.detail),
    premium: r.premium != null ? Number(r.premium) : null,
    direction: r.direction != null ? String(r.direction) : null,
    severity: r.severity != null ? String(r.severity) : null,
  }));
}

export async function fetchRecentSpxSignalLogs(limit = 50): Promise<
  Array<{
    id: number;
    signal_key: string;
    action: string;
    bias: string;
    score: number;
    confidence: number;
    price: number | null;
    entry: number | null;
    stop: number | null;
    target: number | null;
    headline: string;
    factors: unknown;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, signal_key, action, bias, score, confidence, price,
           entry, stop, target, headline, factors, created_at
    FROM spx_signal_log
    ORDER BY created_at DESC
    LIMIT $1
    `,
    [limit]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    signal_key: String(r.signal_key),
    action: String(r.action),
    bias: String(r.bias),
    score: Number(r.score),
    confidence: Number(r.confidence),
    price: r.price != null ? Number(r.price) : null,
    entry: r.entry != null ? Number(r.entry) : null,
    stop: r.stop != null ? Number(r.stop) : null,
    target: r.target != null ? Number(r.target) : null,
    headline: String(r.headline),
    factors: r.factors,
    created_at: isoTimestampString(r.created_at)!,
  }));
}

export async function fetchOpenSpxPlay(sessionDate: string): Promise<{
  id: number;
  session_date: string;
  direction: "long" | "short";
  entry_price: number;
  entry_score: number;
  stop: number | null;
  target: number | null;
  grade: string;
  headline: string;
  trim_done: boolean;
  mfe_pts: number;
  mae_pts: number;
  opened_at: string;
  status: "open" | "closed";
  option_strike?: number | null;
  option_type?: string | null;
  option_label?: string | null;
  option_premium?: string | null;
  playbook_id?: string | null;
} | null> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, session_date, direction, entry_price, entry_score, stop, target, grade, headline,
           trim_done, mfe_pts, mae_pts, opened_at, status,
           option_strike, option_type, option_label, option_premium, playbook_id
    FROM spx_open_play
    WHERE session_date = $1::date AND status = 'open'
    ORDER BY opened_at DESC
    LIMIT 1
    `,
    [sessionDate]
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: Number(r.id),
    session_date: isoDateString(r.session_date),
    direction: r.direction === "short" ? "short" : "long",
    entry_price: Number(r.entry_price),
    entry_score: Number(r.entry_score ?? 0),
    stop: r.stop != null ? Number(r.stop) : null,
    target: r.target != null ? Number(r.target) : null,
    grade: String(r.grade),
    headline: String(r.headline),
    trim_done: Boolean(r.trim_done),
    mfe_pts: Number(r.mfe_pts ?? 0),
    mae_pts: Number(r.mae_pts ?? 0),
    opened_at: isoTimestampString(r.opened_at)!,
    status: "open",
    option_strike: r.option_strike != null ? Number(r.option_strike) : null,
    option_type: r.option_type != null ? String(r.option_type) : null,
    option_label: r.option_label != null ? String(r.option_label) : null,
    option_premium: r.option_premium != null ? String(r.option_premium) : null,
    playbook_id: r.playbook_id != null ? String(r.playbook_id) : null,
  };
}

/** Today's committed play counts — hydrates session meta after deploy/restart. */
export async function fetchTodaySpxSessionCounts(
  sessionDate: string
): Promise<{ entries: number; losses: number }> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT
      (SELECT COUNT(*)::int FROM spx_open_play WHERE session_date = $1::date) AS entries,
      (SELECT COUNT(*)::int FROM spx_play_outcomes
        WHERE session_date = $1::date AND outcome = 'loss') AS losses
    `,
    [sessionDate]
  );
  const r = res.rows[0];
  return {
    entries: Number(r?.entries ?? 0),
    losses: Number(r?.losses ?? 0),
  };
}

/**
 * Real CONSECUTIVE-loss streak for today's session, derived from the ordered
 * closed-outcome log in spx_play_outcomes (closed_at DESC — most recent first).
 *
 * Root cause this exists to fix: trade-governor.ts's "consecutive loss watch"
 * was actually reading session_losses_today, a cumulative daily loss counter
 * that never resets on a win. This walks the REAL chronological outcome
 * sequence and counts only the trailing run of losses since the last
 * non-loss, so a win correctly resets the streak to 0.
 *
 * 'superseded' rows (force-closed stale opens — bookkeeping only, not a real
 * trade result) are skipped without breaking or extending the streak. 'open'
 * rows are excluded entirely (not yet decided). Any 'win' or 'breakeven' ends
 * the streak.
 */
export async function fetchTodaySpxConsecutiveLosses(sessionDate: string): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ outcome: string }>(
    `
    SELECT outcome FROM spx_play_outcomes
    WHERE session_date = $1::date AND outcome <> 'open'
    ORDER BY closed_at DESC NULLS LAST, id DESC
    `,
    [sessionDate]
  );
  let streak = 0;
  for (const row of res.rows) {
    if (row.outcome === "superseded") continue;
    if (row.outcome === "loss") {
      streak += 1;
      continue;
    }
    break; // win or breakeven ends the trailing streak
  }
  return streak;
}

export async function insertOpenSpxPlay(
  row: {
    session_date: string;
    direction: string;
    entry_price: number;
    entry_score: number;
    stop: number | null;
    target: number | null;
    grade: string;
    headline: string;
    opened_at: string;
    option_strike?: number | null;
    option_type?: string | null;
    option_label?: string | null;
    option_premium?: string | null;
    playbook_id?: string | null;
    playbook_instance_id?: string | null;
  },
  outcome?: {
    entry_path: string;
    score: number;
    rawScore: number;
    factors: unknown;
    confirmations: unknown;
    mtf: unknown;
    claude: unknown;
    option_ticket: unknown;
    playbook_id?: string | null;
    playbook_instance_id?: string | null;
    /** Context-at-entry blob (C-2) — optional/additive so existing callers compile
     *  unchanged; null persists as SQL NULL. */
    entry_context?: Record<string, unknown> | null;
  }
): Promise<{ id: number; created: boolean }> {
  await ensureSchema();
  const pool = await getPool();
  const client = guardCheckedOutClient(await pool.connect());
  try {
    await client.query("BEGIN");
    // Close any prior open play and record a 'superseded' outcome row so it appears
    // in the track record (without this, the force-closed play would be silently dropped).
    const closed = await client.query<{ id: string }>(
      `UPDATE spx_open_play SET status = 'closed', closed_at = NOW()
       WHERE session_date = $1::date AND status = 'open'
       RETURNING id`,
      [row.session_date]
    );
    for (const prev of closed.rows) {
      await client.query(
        `UPDATE spx_play_outcomes
         SET outcome = 'superseded', exit_action = 'force_close', closed_at = NOW()
         WHERE open_play_id = $1 AND outcome = 'open'`,
        [prev.id]
      );
    }
    try {
      const res = await client.query<{ id: string }>(
        `
    INSERT INTO spx_open_play (
      session_date, direction, entry_price, entry_score, stop, target, grade, headline, opened_at, status,
      option_strike, option_type, option_label, option_premium, playbook_id
    )
    VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8,$9,'open',$10,$11,$12,$13,$14)
    RETURNING id
    `,
        [
          row.session_date,
          row.direction,
          row.entry_price,
          row.entry_score,
          row.stop,
          row.target,
          row.grade,
          row.headline,
          row.opened_at,
          row.option_strike ?? null,
          row.option_type ?? null,
          row.option_label ?? null,
          row.option_premium ?? null,
          row.playbook_id ?? null,
        ]
      );
      const openId = Number(res.rows[0]?.id ?? 0);
      if (outcome && openId > 0) {
        const outcomeRes = await client.query<{ id: string }>(
          `
    INSERT INTO spx_play_outcomes (
      open_play_id, session_date, direction, entry_path, grade, score, confidence,
      entry_price, stop, target, headline, factors, confirmations, mtf, claude,
      option_ticket, opened_at, outcome, playbook_id, playbook_instance_id, entry_context
    )
    VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb,$17,'open',$18,$19,$20::jsonb)
    ON CONFLICT (open_play_id) WHERE outcome = 'open' DO NOTHING
    RETURNING id
    `,
          [
            openId,
            row.session_date,
            row.direction,
            outcome.entry_path,
            row.grade,
            outcome.score,
            outcome.rawScore,
            row.entry_price,
            row.stop,
            row.target,
            row.headline,
            JSON.stringify(outcome.factors ?? []),
            JSON.stringify(outcome.confirmations ?? null),
            JSON.stringify(outcome.mtf ?? null),
            JSON.stringify(outcome.claude ?? null),
            JSON.stringify(outcome.option_ticket ?? null),
            row.opened_at,
            outcome.playbook_id ?? row.playbook_id ?? null,
            outcome.playbook_instance_id ?? row.playbook_instance_id ?? null,
            // C-2 context-at-entry — JSON.stringify like the other jsonb params
            // (top-level pg param serialization of objects is fine, but stay
            // consistent with this INSERT's existing ::jsonb convention).
            JSON.stringify(outcome.entry_context ?? null),
          ]
        );
        if (!outcomeRes.rows[0]?.id) {
          throw new Error(
            `spx_play_outcomes entry missing after open for open_play_id=${openId}`
          );
        }
      }
      await client.query("COMMIT");
      return { id: openId, created: true };
    } catch (err) {
      await client.query("ROLLBACK");
      const code = (err as { code?: string })?.code;
      if (code === "23505") {
        const existing = await fetchOpenSpxPlay(row.session_date);
        if (existing) return { id: existing.id, created: false };
      }
      throw err;
    }
  } finally {
    client.release();
  }
}

export async function updateOpenSpxPlayRow(
  id: number,
  patch: {
    stop?: number | null;
    target?: number | null;
    trim_done?: boolean;
    mfe_pts?: number;
    mae_pts?: number;
  }
): Promise<void> {
  await ensureSchema();
  const sets: string[] = [];
  const vals: unknown[] = [];
  let i = 1;
  if (patch.stop !== undefined) {
    sets.push(`stop = $${i++}`);
    vals.push(patch.stop);
  }
  if (patch.target !== undefined) {
    sets.push(`target = $${i++}`);
    vals.push(patch.target);
  }
  if (patch.trim_done !== undefined) {
    sets.push(`trim_done = $${i++}`);
    vals.push(patch.trim_done);
  }
  if (patch.mfe_pts !== undefined) {
    sets.push(`mfe_pts = GREATEST(mfe_pts, $${i++})`);
    vals.push(patch.mfe_pts);
  }
  if (patch.mae_pts !== undefined) {
    sets.push(`mae_pts = GREATEST(mae_pts, $${i++})`);
    vals.push(patch.mae_pts);
  }
  if (!sets.length) return;
  vals.push(id);
  await dbQuery(
    `UPDATE spx_open_play SET ${sets.join(", ")} WHERE id = $${i} AND status = 'open'`,
    vals
  );
}

export async function closeOpenSpxPlayRow(id: number, db?: Db): Promise<number> {
  await ensureSchema();
  // db-optional dual path (see setMeta's comment above for why): a transaction client must stay
  // on its own connection; the no-db common case now gets dbQuery's transient-error retry.
  const res = db
    ? await db.query(
        `UPDATE spx_open_play SET status = 'closed', closed_at = NOW() WHERE id = $1 AND status = 'open'`,
        [id]
      )
    : await dbQuery(
        `UPDATE spx_open_play SET status = 'closed', closed_at = NOW() WHERE id = $1 AND status = 'open'`,
        [id]
      );
  return res.rowCount ?? 0;
}

function mapPlayOutcomeRow(r: QueryResultRow): import("@/features/spx/lib/spx-play-outcomes").PlayOutcomeRow {
  return {
    id: Number(r.id),
    open_play_id: Number(r.open_play_id),
    session_date: isoDateString(r.session_date),
    direction: r.direction === "short" ? "short" : "long",
    entry_path: r.entry_path === "watch_promote" ? "watch_promote" : "cold_buy",
    grade: String(r.grade),
    score: Number(r.score),
    rawScore: Number(r.confidence),
    entry_price: Number(r.entry_price),
    exit_price: r.exit_price != null ? Number(r.exit_price) : null,
    stop: r.stop != null ? Number(r.stop) : null,
    target: r.target != null ? Number(r.target) : null,
    mfe_pts: Number(r.mfe_pts ?? 0),
    mae_pts: Number(r.mae_pts ?? 0),
    trim_done: Boolean(r.trim_done),
    pnl_pts: r.pnl_pts != null ? Number(r.pnl_pts) : null,
    outcome: String(r.outcome) as "open" | "win" | "loss" | "breakeven",
    exit_action:
      r.exit_action != null ? (String(r.exit_action) as import("@/features/spx/lib/spx-play-outcomes").PlayExitAction) : null,
    headline: String(r.headline),
    opened_at: isoTimestampString(r.opened_at)!,
    closed_at: isoTimestampString(r.closed_at),
  };
}

export async function insertPlayOutcomeEntry(row: {
  open_play_id: number;
  session_date: string;
  direction: string;
  entry_path: string;
  grade: string;
  score: number;
  rawScore: number;
  entry_price: number;
  stop: number | null;
  target: number | null;
  headline: string;
  factors: unknown;
  confirmations: unknown;
  mtf: unknown;
  claude: unknown;
  option_ticket: unknown;
  opened_at: string;
  playbook_instance_id?: string | null;
  /** Context-at-entry blob (C-2) — optional/additive, mirrors insertOpenSpxPlay. */
  entry_context?: Record<string, unknown> | null;
}): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ id: string }>(
    `
    INSERT INTO spx_play_outcomes (
      open_play_id, session_date, direction, entry_path, grade, score, confidence,
      entry_price, stop, target, headline, factors, confirmations, mtf, claude,
      option_ticket, opened_at, outcome, playbook_instance_id, entry_context
    )
    VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb,$17,'open',$18,$19::jsonb)
    ON CONFLICT (open_play_id) WHERE outcome = 'open' DO NOTHING
    RETURNING id
    `,
    [
      row.open_play_id,
      row.session_date,
      row.direction,
      row.entry_path,
      row.grade,
      row.score,
      row.rawScore,
      row.entry_price,
      row.stop,
      row.target,
      row.headline,
      JSON.stringify(row.factors ?? []),
      JSON.stringify(row.confirmations ?? null),
      JSON.stringify(row.mtf ?? null),
      JSON.stringify(row.claude ?? null),
      JSON.stringify(row.option_ticket ?? null),
      row.opened_at,
      row.playbook_instance_id ?? null,
      JSON.stringify(row.entry_context ?? null),
    ]
  );
  return Number(res.rows[0]?.id ?? 0);
}

export async function closePlayOutcomeRow(
  openPlayId: number,
  close: {
    exit_price: number;
    exit_action: string;
    mfe_pts: number;
    mae_pts: number;
    trim_done: boolean;
    pnl_pts: number;
    outcome: string;
    closed_at: string;
  },
  db?: Db
): Promise<number> {
  await ensureSchema();
  const sql = `
    UPDATE spx_play_outcomes
    SET exit_price = $2,
        exit_action = $3,
        mfe_pts = $4,
        mae_pts = $5,
        trim_done = $6,
        pnl_pts = $7,
        outcome = $8,
        closed_at = $9::timestamptz
    WHERE open_play_id = $1 AND outcome = 'open'
    `;
  const params = [
    openPlayId,
    close.exit_price,
    close.exit_action,
    close.mfe_pts,
    close.mae_pts,
    close.trim_done,
    close.pnl_pts,
    close.outcome,
    close.closed_at,
  ];
  // db-optional dual path (see setMeta's comment above): transaction client stays on its own
  // connection; the no-db common case now gets dbQuery's transient-error retry.
  const res = db ? await db.query(sql, params) : await dbQuery(sql, params);
  // rowCount lets the recorder detect the silent "play closed but no outcome row
  // to grade" case (the empty-ledger bug). null-coalesce for driver safety.
  return res.rowCount ?? 0;
}

/**
 * Lifecycle-health counts for the track-record data-correctness verifier.
 * - open_play_outcomes: rows in spx_play_outcomes still outcome='open' (recorded entries
 *   awaiting a close grade). >0 with 0 closed == opens record but closes don't fire.
 * - ever_opened_outcomes: total rows ever written to spx_play_outcomes (any outcome).
 *   0 here while spx_open_play has rows == the entry-INSERT is failing (empty-ledger bug).
 * - open_plays: rows in spx_open_play (the engine's own open-position table). >0 while
 *   ever_opened_outcomes==0 is the smoking gun that recordPlayEntry is throwing.
 */
export async function fetchPlayLifecycleCounts(): Promise<{
  open_play_outcomes: number;
  ever_opened_outcomes: number;
  open_plays: number;
}> {
  await ensureSchema();
  const [openOutcomes, everOutcomes, openPlays] = await Promise.all([
    dbQuery<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM spx_play_outcomes WHERE outcome = 'open'`
    ),
    dbQuery<{ n: string }>(`SELECT COUNT(*)::text AS n FROM spx_play_outcomes`),
    dbQuery<{ n: string }>(`SELECT COUNT(*)::text AS n FROM spx_open_play`),
  ]);
  return {
    open_play_outcomes: Number(openOutcomes.rows[0]?.n ?? 0),
    ever_opened_outcomes: Number(everOutcomes.rows[0]?.n ?? 0),
    open_plays: Number(openPlays.rows[0]?.n ?? 0),
  };
}

export type UserJournalRow = { open_play_id: number; note: string; tags: string[]; updated_at: string };

function mapUserJournalRow(r: QueryResultRow): UserJournalRow {
  return {
    open_play_id: Number(r.open_play_id),
    note: typeof r.note === "string" ? r.note : "",
    tags: Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [],
    updated_at: isoTimestampString(r.updated_at)!,
  };
}

export async function fetchUserJournalRows(userId: string): Promise<UserJournalRow[]> {
  await ensureSchema();
  const res = await dbQuery(
    `SELECT open_play_id, note, tags, updated_at FROM user_journal WHERE user_id = $1 ORDER BY updated_at DESC`,
    [userId]
  );
  return res.rows.map(mapUserJournalRow);
}

export async function upsertUserJournalEntry(
  userId: string,
  openPlayId: number,
  note: string,
  tags: string[]
): Promise<UserJournalRow> {
  await ensureSchema();
  const res = await dbQuery(
    `
    INSERT INTO user_journal (user_id, open_play_id, note, tags, updated_at)
    VALUES ($1, $2, $3, $4::jsonb, NOW())
    ON CONFLICT (user_id, open_play_id)
    DO UPDATE SET note = EXCLUDED.note, tags = EXCLUDED.tags, updated_at = NOW()
    RETURNING open_play_id, note, tags, updated_at
    `,
    [userId, openPlayId, note, JSON.stringify(tags)]
  );
  return mapUserJournalRow(res.rows[0]!);
}

export async function deleteUserJournalEntry(userId: string, openPlayId: number): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `DELETE FROM user_journal WHERE user_id = $1 AND open_play_id = $2`,
    [userId, openPlayId]
  );
}

export async function fetchClosedPlayOutcomes(limit = 500): Promise<
  import("@/features/spx/lib/spx-play-outcomes").PlayOutcomeRow[]
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, open_play_id, session_date, direction, entry_path, grade, score, confidence,
           entry_price, exit_price, stop, target, mfe_pts, mae_pts, trim_done, pnl_pts,
           outcome, exit_action, headline, opened_at, closed_at
    FROM spx_play_outcomes
    WHERE outcome <> 'open'
    -- Secondary sort key (id DESC) is REQUIRED, not cosmetic: closePlayEntryAtomic's
    -- force-close loop (above) stamps every superseded row it touches with the SAME
    -- closed_at = NOW() because NOW() is the transaction's start time in Postgres,
    -- not per-statement — so two or more rows closed in one force-close transaction
    -- are genuine, reproducible ties on closed_at, not a hypothetical edge case.
    -- Without a tiebreaker, Postgres does not guarantee a stable row order among
    -- ties, so two back-to-back LIMIT-bounded reads of this table (e.g. this
    -- function's own two call sites in one correctness-verifier pass — see
    -- track-record-verifier.ts's L1 shadow-recompute, which calls this function
    -- once directly and again indirectly via fetchPlayOutcomeStats()) could each
    -- resolve a tie at the row-500 boundary differently and return slightly
    -- different 500-row sets — a false-positive "ledger disagrees with itself"
    -- flag on a perfectly healthy ledger. id is the table's PK (monotonic,
    -- unique), so it fully determinizes the order and the LIMIT cutoff.
    ORDER BY closed_at DESC NULLS LAST, id DESC
    LIMIT $1
    `,
    [limit]
  );
  return res.rows.map(mapPlayOutcomeRow);
}

export async function fetchRecentPlayOutcomeRows(limit = 50): Promise<
  import("@/features/spx/lib/spx-play-outcomes").PlayOutcomeRow[]
> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, open_play_id, session_date, direction, entry_path, grade, score, confidence,
           entry_price, exit_price, stop, target, mfe_pts, mae_pts, trim_done, pnl_pts,
           outcome, exit_action, headline, opened_at, closed_at
    FROM spx_play_outcomes
    ORDER BY opened_at DESC
    LIMIT $1
    `,
    [limit]
  );
  return res.rows.map(mapPlayOutcomeRow);
}

export async function fetchSpxAdminRollups(): Promise<{
  grade_breakdown: Array<{
    grade: string;
    count: number;
    wins: number;
    losses: number;
    win_rate: number;
    avg_pnl: number;
  }>;
  exit_breakdown: Array<{ exit_action: string; count: number; avg_pnl: number }>;
  daily_rollup: Array<{
    day: string;
    trades: number;
    wins: number;
    losses: number;
    avg_pnl: number;
    total_pnl: number;
  }>;
  signal_actions_30d: Array<{ action: string; count: number }>;
  signals_today: number;
  flow_alerts_today: number;
  open_outcomes: number;
  avg_pnl_pts: number;
  avg_mfe_pts: number;
  avg_mae_pts: number;
  recent_signals: Awaited<ReturnType<typeof fetchRecentSpxSignalLogs>>;
}> {
  await ensureSchema();

  const gradeRes = await dbQuery(
    `
    SELECT grade,
           COUNT(*)::int AS count,
           COUNT(*) FILTER (WHERE outcome = 'win')::int AS wins,
           COUNT(*) FILTER (WHERE outcome = 'loss')::int AS losses,
           COALESCE(AVG(pnl_pts) FILTER (WHERE pnl_pts IS NOT NULL), 0) AS avg_pnl
    FROM spx_play_outcomes
    WHERE outcome <> 'open'
    GROUP BY grade
    ORDER BY grade
    `
  );

  const exitRes = await dbQuery(
    `
    SELECT COALESCE(exit_action, 'UNKNOWN') AS exit_action,
           COUNT(*)::int AS count,
           COALESCE(AVG(pnl_pts), 0) AS avg_pnl
    FROM spx_play_outcomes
    WHERE outcome <> 'open'
    GROUP BY exit_action
    ORDER BY count DESC
    `
  );

  const dailyRes = await dbQuery(
    `
    SELECT to_char(closed_at AT TIME ZONE 'America/New_York', 'YYYY-MM-DD') AS day,
           COUNT(*)::int AS trades,
           COUNT(*) FILTER (WHERE outcome = 'win')::int AS wins,
           COUNT(*) FILTER (WHERE outcome = 'loss')::int AS losses,
           COALESCE(AVG(pnl_pts), 0) AS avg_pnl,
           COALESCE(SUM(pnl_pts), 0) AS total_pnl
    FROM spx_play_outcomes
    WHERE outcome <> 'open' AND closed_at IS NOT NULL
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT 21
    `
  );

  const signalActionsRes = await dbQuery(
    `
    SELECT action, COUNT(*)::int AS count
    FROM spx_signal_log
    WHERE created_at >= NOW() - INTERVAL '30 days'
    GROUP BY action
    ORDER BY count DESC
    `
  );

  const signalsTodayRes = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::int AS count FROM spx_signal_log WHERE (created_at AT TIME ZONE 'America/New_York')::date = (NOW() AT TIME ZONE 'America/New_York')::date`
  );

  const flowTodayRes = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::int AS count FROM flow_alerts WHERE (inserted_at AT TIME ZONE 'America/New_York')::date = (NOW() AT TIME ZONE 'America/New_York')::date`
  );

  const openRes = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::int AS count FROM spx_play_outcomes WHERE outcome = 'open'`
  );

  const avgRes = await dbQuery<{
    avg_pnl: string;
    avg_mfe: string;
    avg_mae: string;
  }>(
    `
    SELECT COALESCE(AVG(pnl_pts), 0) AS avg_pnl,
           COALESCE(AVG(mfe_pts), 0) AS avg_mfe,
           COALESCE(AVG(mae_pts), 0) AS avg_mae
    FROM spx_play_outcomes
    WHERE outcome <> 'open'
    `
  );

  const recent_signals = await fetchRecentSpxSignalLogs(30);

  return {
    grade_breakdown: gradeRes.rows.map((r) => {
      const count = Number(r.count);
      const wins = Number(r.wins);
      const losses = Number(r.losses);
      return {
        grade: String(r.grade),
        count,
        wins,
        losses,
        win_rate: count > 0 ? wins / count : 0,
        avg_pnl: Number(r.avg_pnl),
      };
    }),
    exit_breakdown: exitRes.rows.map((r) => ({
      exit_action: String(r.exit_action),
      count: Number(r.count),
      avg_pnl: Number(r.avg_pnl),
    })),
    daily_rollup: dailyRes.rows.map((r) => ({
      day: String(r.day),
      trades: Number(r.trades),
      wins: Number(r.wins),
      losses: Number(r.losses),
      avg_pnl: Number(r.avg_pnl),
      total_pnl: Number(r.total_pnl),
    })),
    signal_actions_30d: signalActionsRes.rows.map((r) => ({
      action: String(r.action),
      count: Number(r.count),
    })),
    signals_today: Number(signalsTodayRes.rows[0]?.count ?? 0),
    flow_alerts_today: Number(flowTodayRes.rows[0]?.count ?? 0),
    open_outcomes: Number(openRes.rows[0]?.count ?? 0),
    avg_pnl_pts: Number(avgRes.rows[0]?.avg_pnl ?? 0),
    avg_mfe_pts: Number(avgRes.rows[0]?.avg_mfe ?? 0),
    avg_mae_pts: Number(avgRes.rows[0]?.avg_mae ?? 0),
    recent_signals,
  };
}

export async function insertLottoPlay(row: {
  session_date: string;
  pick_index: number;
  is_reversal: boolean;
  phase: string;
  direction: string;
  strike: number;
  contract_label: string;
  entry_zone: number;
  target_price: number;
  target_pts: number;
  invalidation_level: number;
  catalyst_summary: string;
  catalysts: string[];
  confidence: number;
  headline: string;
  thesis: string;
  picked_at: string;
}): Promise<number | null> {
  if (!dbConfigured()) return null;
  await ensureSchema();
  const res = await dbQuery<{ id: string }>(
    `
    INSERT INTO lotto_plays (
      session_date, pick_index, is_reversal, phase, direction, strike, contract_label,
      entry_zone, target_price, target_pts, invalidation_level, catalyst_summary, catalysts,
      confidence, headline, thesis, picked_at
    )
    VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17)
    ON CONFLICT (session_date, pick_index) DO NOTHING
    RETURNING id
    `,
    [
      row.session_date,
      row.pick_index,
      row.is_reversal,
      row.phase,
      row.direction,
      row.strike,
      row.contract_label,
      row.entry_zone,
      row.target_price,
      row.target_pts,
      row.invalidation_level,
      row.catalyst_summary,
      JSON.stringify(row.catalysts),
      row.confidence,
      row.headline,
      row.thesis,
      row.picked_at,
    ]
  );
  return res.rows[0] ? Number(res.rows[0].id) : null;
}

export async function updateLottoPlay(
  id: number,
  patch: {
    phase: string;
    entry_price?: number | null;
    buy_at?: string | null;
    outcome?: string | null;
    exit_price?: number | null;
    closed_at?: string | null;
  }
): Promise<void> {
  if (!dbConfigured()) return;
  await ensureSchema();
  await dbQuery(
    `
    UPDATE lotto_plays
    SET phase = $2,
        entry_price = COALESCE($3, entry_price),
        buy_at = COALESCE($4, buy_at),
        outcome = COALESCE($5, outcome),
        exit_price = COALESCE($6, exit_price),
        closed_at = COALESCE($7, closed_at)
    WHERE id = $1
    `,
    [
      id,
      patch.phase,
      patch.entry_price ?? null,
      patch.buy_at ?? null,
      patch.outcome ?? null,
      patch.exit_price ?? null,
      patch.closed_at ?? null,
    ]
  );
}

export async function fetchLottoPlaysForDate(sessionDate: string): Promise<
  Array<{
    id: number;
    session_date: string;
    pick_index: number;
    phase: string;
    direction: string;
    strike: number;
    contract_label: string;
    catalyst_summary: string | null;
    outcome: string | null;
    headline: string | null;
    picked_at: string | null;
    buy_at: string | null;
    closed_at: string | null;
  }>
> {
  if (!dbConfigured()) return [];
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, session_date, pick_index, phase, direction, strike, contract_label,
           catalyst_summary, outcome, headline, picked_at, buy_at, closed_at
    FROM lotto_plays
    WHERE session_date = $1::date
    ORDER BY pick_index ASC, id ASC
    `,
    [sessionDate]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    session_date: isoDateString(r.session_date),
    pick_index: Number(r.pick_index),
    phase: String(r.phase),
    direction: String(r.direction),
    strike: Number(r.strike),
    contract_label: String(r.contract_label),
    catalyst_summary: r.catalyst_summary != null ? String(r.catalyst_summary) : null,
    outcome: r.outcome != null ? String(r.outcome) : null,
    headline: r.headline != null ? String(r.headline) : null,
    picked_at: isoTimestampString(r.picked_at),
    buy_at: isoTimestampString(r.buy_at),
    closed_at: isoTimestampString(r.closed_at),
  }));
}

export type NighthawkEditionRow = {
  edition_for: string;
  session_date: string;
  published_at: string;
  recap_headline: string | null;
  recap_summary: string | null;
  market_recap: Record<string, unknown>;
  plays: unknown[];
  meta: Record<string, unknown>;
};

export async function upsertNighthawkEdition(row: {
  edition_for: string;
  session_date: string;
  recap_headline: string | null;
  recap_summary: string | null;
  market_recap: Record<string, unknown>;
  plays: unknown[];
  meta?: Record<string, unknown>;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO nighthawk_editions (
      edition_for, session_date, published_at,
      recap_headline, recap_summary, market_recap, plays, meta
    ) VALUES ($1::date, $2::date, NOW(), $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)
    ON CONFLICT (edition_for) DO UPDATE SET
      session_date = EXCLUDED.session_date,
      published_at = NOW(),
      recap_headline = EXCLUDED.recap_headline,
      recap_summary = EXCLUDED.recap_summary,
      market_recap = EXCLUDED.market_recap,
      plays = EXCLUDED.plays,
      meta = EXCLUDED.meta
    `,
    [
      row.edition_for,
      row.session_date,
      row.recap_headline,
      row.recap_summary,
      JSON.stringify(row.market_recap),
      JSON.stringify(row.plays),
      JSON.stringify(row.meta ?? {}),
    ]
  );
}

export async function fetchNighthawkEditionByDate(
  editionFor: string
): Promise<NighthawkEditionRow | null> {
  // Guard the `$1::date` cast against untrusted callers (#77 Bug 1, inbound twin): a non-ISO value
  // (e.g. the legacy "Mon Jun 29" label) would make Postgres throw rather than miss. Treat garbage as
  // "no such edition" (null) so callers degrade gracefully instead of 502-ing into the error sink.
  const normalized = normalizeIsoDateInput(editionFor);
  if (!normalized) return null;
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT edition_for, session_date, published_at,
           recap_headline, recap_summary, market_recap, plays, meta
    FROM nighthawk_editions
    WHERE edition_for = $1::date
    LIMIT 1
    `,
    [normalized]
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    edition_for: isoDateString(r.edition_for),
    session_date: isoDateString(r.session_date),
    published_at: isoTimestampString(r.published_at)!,
    recap_headline: r.recap_headline != null ? String(r.recap_headline) : null,
    recap_summary: r.recap_summary != null ? String(r.recap_summary) : null,
    market_recap: (r.market_recap as Record<string, unknown>) ?? {},
    plays: Array.isArray(r.plays) ? r.plays : [],
    meta: (r.meta as Record<string, unknown>) ?? {},
  };
}

export async function fetchLatestNighthawkEdition(): Promise<NighthawkEditionRow | null> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT edition_for, session_date, published_at,
           recap_headline, recap_summary, market_recap, plays, meta
    FROM nighthawk_editions
    ORDER BY edition_for DESC
    LIMIT 1
    `
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    edition_for: isoDateString(r.edition_for),
    session_date: isoDateString(r.session_date),
    published_at: isoTimestampString(r.published_at)!,
    recap_headline: r.recap_headline != null ? String(r.recap_headline) : null,
    recap_summary: r.recap_summary != null ? String(r.recap_summary) : null,
    market_recap: (r.market_recap as Record<string, unknown>) ?? {},
    plays: Array.isArray(r.plays) ? r.plays : [],
    meta: (r.meta as Record<string, unknown>) ?? {},
  };
}

// ── 0DTE Command scanner ledger ────────────────────────────────────────────────

export type ZeroDteSetupLogRow = {
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  top_strike: number | null;
  expiry: string | null;
  score: number;
  score_max: number;
  dossier_score: number | null;
  conviction: string | null;
  gross_premium: number | null;
  spike: boolean;
  underlying_at_flag: number | null;
  underlying_latest: number | null;
  flags_json: Record<string, unknown> | null;
  first_flagged_at: string;
  last_seen_at: string;
  close_price: number | null;
  move_pct: number | null;
  direction_hit: boolean | null;
  graded_at: string | null;
  /** Premium reference the plan was printed at (mark at first flag ?? flow fill). */
  entry_premium: number | null;
  /** Premium-weighted per-contract fill the flow actually paid on the top strike. */
  flow_avg_fill: number | null;
  /** The plan as printed at first flag (entry band, exits, occ) — what gets graded. */
  plan_json: Record<string, unknown> | null;
  /** Plan grade vs the contract's own minute bars: doubled | stopped | time_stop | ungradeable. */
  plan_outcome: string | null;
  plan_pnl_pct: number | null;
  /** Live lifecycle: OPEN | HOLD | TRIM | CLOSED (derived + latched by the scanner). */
  status: string | null;
  last_mark: number | null;
  /** When a real quote last landed on this row. NULL = a mark was never observed at all. */
  last_mark_at: string | null;
  peak_premium: number | null;
  trough_premium: number | null;
  /** G-4/G-6 calibration verdict + bias/score context, pinned at commit time (never blocks). */
  gate_calibration_json: Record<string, unknown> | null;
  /** Context-at-entry (C-2): vix_open / spy_bias / gamma_regime / score /
   *  committed_at_et as of FIRST flag — see zerodte/entry-context.ts. NULL on
   *  every row committed before the column shipped; consumers must not assume it. */
  entry_context: Record<string, unknown> | null;
  feature_vector: Record<string, unknown> | null;
  /** Persisted trim-scale tranches banked (0/1/2), monotonic — see the column's own
   *  ALTER TABLE comment for why this exists. Always 0 for ratchet-mode rows and for
   *  rows committed before this column shipped. */
  trims_taken: number;
};

export type ZeroDteSetupLogUpsert = {
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  top_strike: number | null;
  expiry: string | null;
  score: number;
  dossier_score: number | null;
  conviction: string | null;
  gross_premium: number | null;
  spike: boolean;
  underlying: number | null;
  flags_json: Record<string, unknown> | null;
  entry_premium: number | null;
  flow_avg_fill: number | null;
  plan_json: Record<string, unknown> | null;
  gate_calibration_json: Record<string, unknown> | null;
  /** Context-at-entry blob (C-2). Optional so existing callers/tests are untouched;
   *  pinned at first flag by the upsert below (never re-stamped by a refresh tick). */
  entry_context?: Record<string, unknown> | null;
  /** Setup feature vector (feature-vector.ts) pinned at first flag — the intelligence layer's raw
   *  material. Optional; COALESCE-pinned by the upsert exactly like entry_context. */
  feature_vector?: Record<string, unknown> | null;
};

/** Upsert scanner finds — one row per (session, ticker). First sighting pins
 *  underlying_at_flag/first_flagged_at/direction/top_strike/expiry/entry_premium/
 *  flow_avg_fill/plan_json/gate_calibration_json forever (that's the exact
 *  contract+price+gate-context that gets graded and shown as the ledger's entry);
 *  later scans only refresh conviction/scoring signals (score, dossier_score,
 *  conviction, gross_premium, spike, underlying_latest, flags_json) and ratchet
 *  score_max.
 *
 *  Returns the tickers that were a FRESH INSERT this call (first flag of the
 *  session), detected via the `xmax = 0` Postgres idiom (xmax is unset on a
 *  brand-new row; ON CONFLICT DO UPDATE sets it) — so callers can write a
 *  Stage 4 audit-trail row exactly once per alert, never on a refresh tick. */
// The one-and-only zerodte_setup_log upsert. Extracted so BOTH the plain pooled path
// (upsertZeroDteSetupLog) and the WS-01 atomic transactional path (commitFreshZeroDteRows
// Atomic) run byte-identical SQL — the pinning COALESCEs must never drift between a fresh
// commit and a refresh tick, and duplicating this string invited exactly that drift.
// SEV-2 FIX (Ask Largo/Night Hawk standing mandate, 2026-10-15): peak_premium/trough_premium are
// supposed to bracket a contract's premium SINCE ENTRY — the entry fill itself IS an observed mark,
// so neither watermark should ever land on the wrong side of entry_premium. This table used to leave
// both columns NULL at insert, so updateZeroDteLiveState's ratchet (GREATEST(COALESCE(peak_premium,
// $4), $4)) seeded peak_premium from the FIRST OBSERVED MARK instead — below entry whenever the
// contract moved against the position before the first live-sync tick ever sampled it. Live proof
// 2026-10-15 (GET /api/market/zerodte/board, 30-row ledger): CRWV (trough 1.80 > entry 1.77), FLEX
// (peak 2.38 < entry 2.40), APLD (peak 0.56 < entry 0.59) — the exact same shape FINDINGS 2026-08-06
// already fixed on swing_positions (and this session's companion fix on banger_positions), never
// ported to this THIRD table carrying the identical peak_premium/trough_premium GREATEST/LEAST
// ratchet. Seeded here ($13, entry_premium, reused — same convention as $6/$11 above) at insert;
// NOT added to any ON CONFLICT pinned column below, so the live ratchet still owns both after
// commit. A row with no entry_premium (e.g. an iron condor's credit structure — see scan.ts's own
// comment on why that population carries no single entry premium) simply seeds NULL, same as today.
const ZERODTE_SETUP_LOG_UPSERT_SQL = `
      INSERT INTO zerodte_setup_log (
        session_date, ticker, direction, top_strike, expiry, score, score_max,
        dossier_score, conviction, gross_premium, spike, underlying_at_flag,
        underlying_latest, flags_json, entry_premium, flow_avg_fill, plan_json,
        gate_calibration_json, entry_context, feature_vector, peak_premium, trough_premium,
        first_flagged_at, last_seen_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15,$16,$17,$18,$13,$13,NOW(),NOW())
      ON CONFLICT (session_date, ticker) DO UPDATE SET
        score = EXCLUDED.score,
        score_max = GREATEST(zerodte_setup_log.score_max, EXCLUDED.score),
        dossier_score = COALESCE(EXCLUDED.dossier_score, zerodte_setup_log.dossier_score),
        conviction = COALESCE(EXCLUDED.conviction, zerodte_setup_log.conviction),
        gross_premium = EXCLUDED.gross_premium,
        spike = zerodte_setup_log.spike OR EXCLUDED.spike,
        underlying_latest = COALESCE(EXCLUDED.underlying_latest, zerodte_setup_log.underlying_latest),
        flags_json = COALESCE(EXCLUDED.flags_json, zerodte_setup_log.flags_json),
        -- Plan fields are PINNED at first flag: the graded plan must be the plan as
        -- first printed, never re-priced by a later scan (no hindsight). direction/
        -- top_strike/expiry MUST be pinned together with entry_premium/plan_json —
        -- plan_json.occ is built from exactly these three fields in the SAME scan
        -- cycle that computes entry_premium (attachContractPlans -> buildOcc).
        direction = COALESCE(zerodte_setup_log.direction, EXCLUDED.direction),
        top_strike = COALESCE(zerodte_setup_log.top_strike, EXCLUDED.top_strike),
        expiry = COALESCE(zerodte_setup_log.expiry, EXCLUDED.expiry),
        entry_premium = COALESCE(zerodte_setup_log.entry_premium, EXCLUDED.entry_premium),
        flow_avg_fill = COALESCE(zerodte_setup_log.flow_avg_fill, EXCLUDED.flow_avg_fill),
        plan_json = COALESCE(zerodte_setup_log.plan_json, EXCLUDED.plan_json),
        -- G-4/G-6 calibration verdict is the verdict AT COMMIT — a refresh tick must
        -- never re-litigate it with later VIX/conflict context (same no-hindsight rule
        -- as plan_json above).
        gate_calibration_json = COALESCE(zerodte_setup_log.gate_calibration_json, EXCLUDED.gate_calibration_json),
        -- entry_context is PINNED with the plan fields: "what did the desk look like
        -- at commit" must never be re-stamped by a later refresh tick (C-2).
        entry_context = COALESCE(zerodte_setup_log.entry_context, EXCLUDED.entry_context),
        -- feature_vector pinned at first flag (same no-hindsight rule as entry_context): the
        -- intelligence layer must read the setup as it was at commit, never re-stamped by a refresh.
        feature_vector = COALESCE(zerodte_setup_log.feature_vector, EXCLUDED.feature_vector),
        last_seen_at = NOW()
      RETURNING (xmax = 0) AS inserted
      `;

/** Run ONE zerodte_setup_log upsert on the given executor (pool OR a checked-out
 *  transaction client) and return whether it was a FRESH insert (xmax=0). Shared by the
 *  plain and atomic paths so the row shape/pinning is identical on both. */
async function upsertOneZeroDteSetupRow(q: Db, r: ZeroDteSetupLogUpsert): Promise<boolean> {
  const res = await q.query<{ inserted: boolean }>(ZERODTE_SETUP_LOG_UPSERT_SQL, [
    r.session_date,
    r.ticker.toUpperCase(),
    r.direction,
    r.top_strike,
    r.expiry,
    Math.round(r.score),
    r.dossier_score != null ? Math.round(r.dossier_score) : null,
    r.conviction,
    r.gross_premium,
    r.spike,
    r.underlying,
    r.flags_json,
    r.entry_premium,
    r.flow_avg_fill,
    r.plan_json,
    r.gate_calibration_json,
    r.entry_context ?? null,
    r.feature_vector ?? null,
  ]);
  return res.rows[0]?.inserted === true;
}

export async function upsertZeroDteSetupLog(rows: ZeroDteSetupLogUpsert[]): Promise<Set<string>> {
  if (!rows.length) return new Set();
  await ensureSchema();

  // 2026-08-01 CTO perf audit (P2): was one upsertOneZeroDteSetupRow round-trip per row on
  // every 0DTE scan commit — same anti-pattern already fixed for upsertNighthawkPlayOutcomes.
  // Batched into one multi-row VALUES INSERT..ON CONFLICT (same ZERODTE_SETUP_LOG_UPSERT_SQL
  // pinning rules, just N rows in one round-trip); each row's tuple repeats its own `score` and
  // `underlying` params (score_max/underlying_latest mirror score/underlying at insert time,
  // matching the single-row SQL's $6,$6 / $11,$11 exactly). RETURNING now also carries `ticker`
  // so the multi-row response can be mapped back to the fresh-insert Set — the single-row path
  // didn't need this since each query already knew which row it was.
  //
  // commitFreshZeroDteRowsAtomic's loop (below) is intentionally left as a per-row loop: it runs
  // inside an existing pg_advisory_xact_lock-held transaction, and the audit's own adversarial
  // verification found its per-cycle N is realistically small/bounded (fresh commits after
  // governor/gate filtering, not the full candidate universe) — lower marginal value for more
  // risk than this plain-pool path, and this PR keeps to one well-scoped fix.
  const params: Array<string | number | boolean | Record<string, unknown> | null> = [];
  const tuples = rows
    .map((r, i) => {
      const b = i * 18;
      params.push(
        r.session_date,
        r.ticker.toUpperCase(),
        r.direction,
        r.top_strike,
        r.expiry,
        Math.round(r.score),
        r.dossier_score != null ? Math.round(r.dossier_score) : null,
        r.conviction,
        r.gross_premium,
        r.spike,
        r.underlying,
        r.flags_json,
        r.entry_premium,
        r.flow_avg_fill,
        r.plan_json,
        r.gate_calibration_json,
        r.entry_context ?? null,
        r.feature_vector ?? null
      );
      // $13,$13 (reusing entry_premium, same convention as the $6/$11 reuses above) seeds
      // peak_premium/trough_premium from entry_premium — see ZERODTE_SETUP_LOG_UPSERT_SQL's
      // header comment for the full rationale; this batched path carries the identical fix so
      // the two write paths never drift (the bug this guards against is EXACTLY a case of two
      // paths to the same table silently diverging).
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 11},$${b + 12},$${b + 13},$${b + 14},$${b + 15},$${b + 16},$${b + 17},$${b + 18},$${b + 13},$${b + 13},NOW(),NOW())`;
    })
    .join(", ");

  const res = await dbQuery<{ ticker: string; inserted: boolean }>(
    `
    INSERT INTO zerodte_setup_log (
      session_date, ticker, direction, top_strike, expiry, score, score_max,
      dossier_score, conviction, gross_premium, spike, underlying_at_flag,
      underlying_latest, flags_json, entry_premium, flow_avg_fill, plan_json,
      gate_calibration_json, entry_context, feature_vector, peak_premium, trough_premium,
      first_flagged_at, last_seen_at
    ) VALUES ${tuples}
    ON CONFLICT (session_date, ticker) DO UPDATE SET
      score = EXCLUDED.score,
      score_max = GREATEST(zerodte_setup_log.score_max, EXCLUDED.score),
      dossier_score = COALESCE(EXCLUDED.dossier_score, zerodte_setup_log.dossier_score),
      conviction = COALESCE(EXCLUDED.conviction, zerodte_setup_log.conviction),
      gross_premium = EXCLUDED.gross_premium,
      spike = zerodte_setup_log.spike OR EXCLUDED.spike,
      underlying_latest = COALESCE(EXCLUDED.underlying_latest, zerodte_setup_log.underlying_latest),
      flags_json = COALESCE(EXCLUDED.flags_json, zerodte_setup_log.flags_json),
      direction = COALESCE(zerodte_setup_log.direction, EXCLUDED.direction),
      top_strike = COALESCE(zerodte_setup_log.top_strike, EXCLUDED.top_strike),
      expiry = COALESCE(zerodte_setup_log.expiry, EXCLUDED.expiry),
      entry_premium = COALESCE(zerodte_setup_log.entry_premium, EXCLUDED.entry_premium),
      flow_avg_fill = COALESCE(zerodte_setup_log.flow_avg_fill, EXCLUDED.flow_avg_fill),
      plan_json = COALESCE(zerodte_setup_log.plan_json, EXCLUDED.plan_json),
      gate_calibration_json = COALESCE(zerodte_setup_log.gate_calibration_json, EXCLUDED.gate_calibration_json),
      entry_context = COALESCE(zerodte_setup_log.entry_context, EXCLUDED.entry_context),
      feature_vector = COALESCE(zerodte_setup_log.feature_vector, EXCLUDED.feature_vector),
      last_seen_at = NOW()
    RETURNING ticker, (xmax = 0) AS inserted
    `,
    params
  );

  const freshlyFlagged = new Set<string>();
  for (const row of res.rows) {
    if (row.inserted === true) freshlyFlagged.add(row.ticker.toUpperCase());
  }
  return freshlyFlagged;
}

/**
 * WS-01 — ATOMIC commit of FRESH 0DTE plays under a Postgres transaction advisory lock.
 *
 * THE RACE THIS CLOSES: the session governor (GOVERNOR_MAX_CONCURRENT_PLANS = 3) is
 * evaluated in the scan pipeline against an open-book snapshot read at scan START, then
 * persistZeroDteScan reads the pre-cycle book AGAIN and inserts. Between that read and the
 * insert there is NO DB-level serialization, so two overlapping scan passes (member-poll +
 * cron warm, or two ECS replicas) can each see "2 open, room for 1", each decide to commit,
 * and BOTH insert — 4 concurrently-open plans, past the cap. That over-exposure is exactly
 * the 7/13 incident the governor exists to prevent.
 *
 * THE FIX: wrap ONLY the count→evaluate→insert of fresh plays in a single transaction that
 * takes `pg_advisory_xact_lock(hashtext('zerodte:commit:<session_date>'))` FIRST. The XACT
 * variant auto-releases at COMMIT/ROLLBACK — no manual unlock, no leak on error (unlike the
 * held-client pg_try_advisory_lock path above, this can never strand a lock). The second
 * writer BLOCKS on the lock, and when it proceeds it RE-READS the ledger inside the txn — a
 * TRANSACTIONAL RECOUNT that now includes the first writer's just-committed rows — so the
 * caller's `select` re-runs the pure governor against the true current book and drops the
 * over-cap candidate instead of racing it in.
 *
 * The lock wraps count→evaluate→insert ONLY. All provider/network work (chain quotes,
 * Polygon, UW) already happened before persist; we deliberately hold the lock across zero
 * network I/O so the contention window stays sub-millisecond.
 *
 * `select` receives the CURRENT (in-transaction) ledger rows and returns exactly the upsert
 * rows to write (the survivors of the recount). It runs INSIDE the lock; keep it pure/sync
 * and free of network I/O. Returns the freshly-inserted tickers, or NULL if the atomic path
 * could not run (db not configured / bad date / lock or txn error) — the caller then falls
 * back to the plain pooled upsert. On any error the txn ROLLS BACK (nothing inserted), so a
 * fallback after null can never double-insert.
 */
export async function commitFreshZeroDteRowsAtomic(
  sessionDate: string,
  select: (currentLedger: ZeroDteSetupLogRow[]) => ZeroDteSetupLogUpsert[]
): Promise<Set<string> | null> {
  if (!dbConfigured()) return null;
  const normalized = normalizeIsoDateInput(sessionDate);
  if (!normalized) return null;
  let client: PoolClient;
  try {
    client = await dbClient();
  } catch {
    return null; // couldn't check out a connection — caller falls back to the plain path
  }
  try {
    await client.query("BEGIN");
    // Serialize the whole recount→insert against any concurrent committer for this session.
    // XACT lock: released automatically at COMMIT/ROLLBACK below, so an error path can't leak it.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1::text))", [
      `zerodte:commit:${normalized}`,
    ]);
    // TRANSACTIONAL RECOUNT — the open book as it stands right now, inside the lock. A writer
    // that was blocked sees the other writer's committed rows here; that is the whole point.
    const ledgerRes = await client.query<QueryResultRow>(
      `SELECT * FROM zerodte_setup_log WHERE session_date = $1::date`,
      [normalized]
    );
    const currentLedger = ledgerRes.rows.map(mapZeroDteLogRow);
    const rows = select(currentLedger);
    const freshlyFlagged = new Set<string>();
    for (const r of rows) {
      if (await upsertOneZeroDteSetupRow(client, r)) freshlyFlagged.add(r.ticker.toUpperCase());
    }
    await client.query("COMMIT");
    return freshlyFlagged;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* connection already broken — nothing committed either way */
    }
    console.warn("[zerodte-atomic] fresh-commit transaction failed, falling back to pooled upsert:", err);
    return null;
  } finally {
    client.release();
  }
}

/**
 * P0 fix (found 2026-07-03 while wiring source_apis attribution): node-postgres's
 * parameter serialization (`pg/lib/utils.js`'s prepareValue) converts a top-level JS
 * ARRAY into a Postgres ARRAY-literal string (`{"...","..."}, `), not a JSON array
 * (`[...]`) — verified directly against the installed pg version. `decision_trace`
 * is ALWAYS a non-empty array at both real call sites (buildZeroDteAuditRow,
 * buildNighthawkRejectedAuditRow), so every INSERT into alert_audit_log's `jsonb`
 * decision_trace column has been sending invalid JSON syntax and throwing
 * "invalid input syntax for type json" since Stage 4's write-paths shipped —
 * silently, because callers fire-and-forget these inserts behind a
 * `.catch(err => console.warn(...))`, which never reaches error_events/Sentry.
 * Confirmed empirically: an authenticated GET to /api/admin/bie-report showed
 * `audit_trail: { recent: [], counts_by_type: {} }` — ZERO rows, despite the
 * write-paths being marked SHIPPED across three PRs. Plain objects (source_key,
 * input_snapshot, final_output) are unaffected — prepareValue's object branch
 * DOES call JSON.stringify — only a value that is a JS array AT THE TOP LEVEL
 * hits the broken branch. Explicitly JSON.stringify() any array-shaped value
 * before binding it as a query parameter for a jsonb column; do not rely on the
 * driver's default object/array handling.
 */
export function toJsonbParam(value: unknown): string | null {
  if (value == null) return null;
  return JSON.stringify(value);
}

export type SourceApiAttribution = {
  provider: string;
  endpoint: string;
  rate_limited: boolean;
  ok: boolean;
  best_effort: true;
};

/**
 * Stage 4, attribution option 4a from docs/bie/AUDIT-TRAIL-SCHEMA.md: best-effort
 * source-API attribution via a time-window join, not exact per-alert correlation
 * (4b — threading a shared correlationId through every provider call — is a much
 * larger diff, left as a named follow-up if this proves too lossy in practice).
 *
 * Matches `api_telemetry_events` rows whose `request_url` contains the alert's
 * ticker. Approximate by construction: misses calls whose URL doesn't embed the
 * ticker (e.g. a batched market-tide pull covering many tickers at once) — every
 * returned entry carries `best_effort: true` so nothing downstream can mistake
 * this for exact attribution. Split from the DB query so the join logic itself is
 * unit-testable without a live Postgres connection.
 */
export function buildSourceApisAttribution(
  ticker: string,
  telemetryRows: Array<{ provider: string; endpoint: string; rate_limited: boolean; ok: boolean; request_url: string | null }>
): SourceApiAttribution[] | null {
  const upperTicker = ticker.toUpperCase();
  const matches = telemetryRows.filter((r) => r.request_url?.toUpperCase().includes(upperTicker));
  if (matches.length === 0) return null;
  // Dedup by provider+endpoint — retries/refresh polls in the window would otherwise
  // produce several identical attribution entries for the same real API call site.
  const seen = new Set<string>();
  const out: SourceApiAttribution[] = [];
  for (const m of matches) {
    const key = `${m.provider}:${m.endpoint}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider: m.provider, endpoint: m.endpoint, rate_limited: m.rate_limited, ok: m.ok, best_effort: true });
  }
  return out;
}

// How far back to look for provider calls that plausibly fed a just-fired alert.
// Generous but not unbounded — approximate by design (see buildSourceApisAttribution),
// so exact tuning matters less than staying well clear of the next scan cycle's calls.
const SOURCE_API_ATTRIBUTION_WINDOW_MS = 3 * 60_000;

/** Best-effort: a failed telemetry lookup must never block the audit-log write it's
 *  attributing, so this fails open to `null` (the row still gets written, just
 *  without source_apis — exactly like the "no write-path populates this yet" state
 *  it's replacing). */
async function attributeSourceApis(ticker: string): Promise<SourceApiAttribution[] | null> {
  try {
    const nowIso = new Date().toISOString();
    const res = await dbQuery<{
      provider: string;
      endpoint: string;
      rate_limited: boolean;
      ok: boolean;
      request_url: string | null;
    }>(
      `SELECT provider, endpoint, rate_limited, ok, request_url
       FROM api_telemetry_events
       WHERE at >= $1::timestamptz - ($2 || ' milliseconds')::interval
         AND at <= $1::timestamptz
       ORDER BY at DESC
       LIMIT 200`,
      [nowIso, SOURCE_API_ATTRIBUTION_WINDOW_MS]
    );
    return buildSourceApisAttribution(ticker, res.rows);
  } catch {
    return null;
  }
}

/** Stage 4 audit trail — one row per alert, written once at first flag (never on a
 *  refresh tick; see upsertZeroDteSetupLog's freshlyFlagged return). Best-effort:
 *  callers fire-and-forget this so an audit-log failure never breaks a scan. */
export async function insertAlertAuditLog(row: {
  alert_type: string;
  source_table: string;
  source_key: Record<string, unknown>;
  ticker: string;
  direction: string | null;
  confidence_score: number | null;
  confidence_label: string | null;
  trigger_reason: string | null;
  decision_trace: unknown;
  input_snapshot: Record<string, unknown> | null;
  final_output: Record<string, unknown> | null;
}): Promise<void> {
  const sourceApis = await attributeSourceApis(row.ticker);
  // dbQuery (not raw pool.query) so transient PgBouncer blips get the same retry/backoff
  // as every other write — a one-shot INSERT failure after a successful upsert would
  // otherwise leave a permanent audit gap (refresh ticks never re-write audit rows).
  // Every jsonb column goes through toJsonbParam() — see its doc comment for the
  // array-serialization bug this fixes (decision_trace is always an array here).
  await dbQuery(
    `INSERT INTO alert_audit_log (
      alert_type, source_table, source_key, ticker, direction,
      confidence_score, confidence_label, trigger_reason, decision_trace,
      input_snapshot, source_apis, final_output
    ) VALUES ($1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb)`,
    [
      row.alert_type,
      row.source_table,
      toJsonbParam(row.source_key),
      row.ticker.toUpperCase(),
      row.direction,
      row.confidence_score,
      row.confidence_label,
      row.trigger_reason,
      toJsonbParam(row.decision_trace),
      toJsonbParam(row.input_snapshot),
      toJsonbParam(sourceApis),
      toJsonbParam(row.final_output),
    ]
  );
}

/** Stage 4 audit trail for a Night Hawk REJECTED play (`alert_type = 'nighthawk_rejected'`).
 *  Unlike `insertAlertAuditLog`'s callers (0DTE, Night Hawk published), there is no
 *  upsert-able system-of-record table to pre-filter "have I seen this before" against —
 *  a rejected play is never written anywhere else. Relies instead on
 *  `idx_alert_audit_log_nighthawk_rejected_dedup` (partial unique index on
 *  `alert_type, ticker, source_key->>'edition_for'`) via `ON CONFLICT ... DO NOTHING`, so a
 *  force-rebuild that re-derives the same rejection never writes a duplicate row. */
export async function insertNighthawkRejectedAuditLog(row: {
  source_key: Record<string, unknown>;
  ticker: string;
  direction: string | null;
  confidence_score: number | null;
  confidence_label: string | null;
  trigger_reason: string | null;
  decision_trace: unknown;
  input_snapshot: Record<string, unknown> | null;
}): Promise<void> {
  // dbQuery (not raw pool.query) so transient PgBouncer blips get the same retry/backoff
  // as insertAlertAuditLog — see PR #341 for the same fix on that sibling function.
  // Every jsonb column goes through toJsonbParam() — see its doc comment for the
  // array-serialization bug this fixes (decision_trace is always an array here).
  await dbQuery(
    `INSERT INTO alert_audit_log (
      alert_type, source_table, source_key, ticker, direction,
      confidence_score, confidence_label, trigger_reason, decision_trace,
      input_snapshot, final_output
    ) VALUES ('nighthawk_rejected','claude_edition_synthesis',$1::jsonb,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,NULL)
    ON CONFLICT (alert_type, ticker, (source_key->>'edition_for'))
      WHERE alert_type = 'nighthawk_rejected'
      DO NOTHING`,
    [
      toJsonbParam(row.source_key),
      row.ticker.toUpperCase(),
      row.direction,
      row.confidence_score,
      row.confidence_label,
      row.trigger_reason,
      toJsonbParam(row.decision_trace),
      toJsonbParam(row.input_snapshot),
    ]
  );
}

export type AlertAuditTrailRow = {
  id: number;
  alert_type: string;
  ticker: string;
  direction: string | null;
  fired_at: string;
  confidence_score: number | null;
  confidence_label: string | null;
  trigger_reason: string | null;
  outcome: string | null;
};

export type AlertAuditTrailSummary = {
  recent: AlertAuditTrailRow[];
  counts_by_type: Record<string, number>;
  // Real coverage, computed from the table — not baked into a paragraph. Both
  // write-paths now call attributeSourceApis() (4a from docs/bie/AUDIT-TRAIL-SCHEMA.md,
  // a best-effort time-window join, always flagged best_effort:true). This can be
  // < 100% for two honest reasons: the join genuinely found no matching telemetry
  // in the window, or the row predates this attribution being wired in.
  source_api_attribution_pct: number;
};

/** Pure: raw `alert_audit_log` row -> typed row. Split out so the exact
 *  DB-boundary conversion (NUMERIC-as-string, nullable columns) is
 *  unit-testable without a connection, and so fetchAlertAuditTrail and
 *  fetchResolvedAlertAuditRows share one mapping instead of two. */
export function mapAlertAuditTrailRow(r: QueryResultRow): AlertAuditTrailRow {
  return {
    id: Number(r.id),
    alert_type: String(r.alert_type),
    ticker: String(r.ticker),
    direction: r.direction != null ? String(r.direction) : null,
    fired_at: isoTimestampString(r.fired_at)!,
    confidence_score: r.confidence_score != null ? Number(r.confidence_score) : null,
    confidence_label: r.confidence_label != null ? String(r.confidence_label) : null,
    trigger_reason: r.trigger_reason != null ? String(r.trigger_reason) : null,
    outcome: r.outcome != null ? String(r.outcome) : null,
  };
}

/** Stage 4 query surface — the unified cross-product view over `alert_audit_log`
 *  (0DTE, Night Hawk published, Night Hawk rejected). Reads only what the three
 *  write-paths already wrote; this function itself has zero decision logic. */
export type AlertAuditLargoRow = AlertAuditTrailRow & {
  source_table: string | null;
  final_output: Record<string, unknown> | null;
};

/** Largo-facing mapper — includes member-visible `final_output` (Discord/card payload). */
export function mapAlertAuditLargoRow(r: QueryResultRow): AlertAuditLargoRow {
  const base = mapAlertAuditTrailRow(r);
  const finalOutput = r.final_output;
  return {
    ...base,
    source_table: r.source_table != null ? String(r.source_table) : null,
    final_output:
      finalOutput != null && typeof finalOutput === "object" && !Array.isArray(finalOutput)
        ? (finalOutput as Record<string, unknown>)
        : null,
  };
}

/** Filtered alert_audit_log read for Largo — includes `final_output` for Discord history. */
export async function fetchAlertAuditRowsForLargo(opts?: {
  limit?: number;
  alert_type?: string;
  ticker?: string;
  since_days?: number;
}): Promise<{ rows: AlertAuditLargoRow[]; counts_by_type: Record<string, number> }> {
  await ensureSchema();
  const cappedLimit = Math.min(Math.max(Number(opts?.limit ?? 40) || 40, 1), 100);
  const sinceDays =
    opts?.since_days != null ? Math.min(Math.max(Number(opts.since_days) || 7, 1), 365) : null;

  const where: string[] = [];
  const params: unknown[] = [];
  let i = 1;

  if (opts?.alert_type?.trim()) {
    where.push(`alert_type = $${i++}`);
    params.push(opts.alert_type.trim());
  }
  if (opts?.ticker?.trim()) {
    where.push(`ticker = $${i++}`);
    params.push(opts.ticker.trim().toUpperCase());
  }
  if (sinceDays != null) {
    where.push(`fired_at >= NOW() - ($${i++} || ' days')::interval`);
    params.push(String(sinceDays));
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const [recentRes, countsRes] = await Promise.all([
    dbQuery<QueryResultRow>(
      `SELECT id, alert_type, source_table, ticker, direction, fired_at, confidence_score,
              confidence_label, trigger_reason, outcome, final_output
       FROM alert_audit_log
       ${whereSql}
       ORDER BY fired_at DESC
       LIMIT $${i}`,
      [...params, cappedLimit]
    ),
    dbQuery<QueryResultRow>(`SELECT alert_type, COUNT(*)::int AS n FROM alert_audit_log GROUP BY alert_type`),
  ]);

  const counts_by_type: Record<string, number> = {};
  for (const r of countsRes.rows) counts_by_type[String(r.alert_type)] = Number(r.n) || 0;

  return {
    rows: recentRes.rows.map(mapAlertAuditLargoRow),
    counts_by_type,
  };
}

export async function fetchAlertAuditTrail(limit = 20): Promise<AlertAuditTrailSummary> {
  await ensureSchema();
  const cappedLimit = Math.min(Math.max(limit, 1), 100);
  const [recentRes, countsRes, attributionRes] = await Promise.all([
    dbQuery<QueryResultRow>(
      `SELECT id, alert_type, ticker, direction, fired_at, confidence_score,
              confidence_label, trigger_reason, outcome
       FROM alert_audit_log ORDER BY fired_at DESC LIMIT $1`,
      [cappedLimit]
    ),
    dbQuery<QueryResultRow>(`SELECT alert_type, COUNT(*)::int AS n FROM alert_audit_log GROUP BY alert_type`),
    dbQuery<QueryResultRow>(
      `SELECT COUNT(*)::int AS total, COUNT(source_apis)::int AS with_apis FROM alert_audit_log`
    ),
  ]);

  const counts_by_type: Record<string, number> = {};
  for (const r of countsRes.rows) counts_by_type[String(r.alert_type)] = Number(r.n) || 0;

  const attrRow = attributionRes.rows[0];
  const total = attrRow ? Number(attrRow.total) || 0 : 0;
  const withApis = attrRow ? Number(attrRow.with_apis) || 0 : 0;

  return {
    recent: recentRes.rows.map(mapAlertAuditTrailRow),
    counts_by_type,
    source_api_attribution_pct: total > 0 ? Math.round((withApis / total) * 1000) / 10 : 0,
  };
}

// Resolved (terminal) outcomes only — "has this happened before, what
// happened" is only meaningful once an alert actually has an answer.
// Excludes 'open'/'pending' (still live, no answer yet) on purpose.
// Exported so alert-outcome-sync.ts (the propagation job that actually populates this
// column — see its doc comment for why it was a total no-op before that job existed) maps
// every origin table's own outcome vocabulary onto EXACTLY this list, never a value invented
// ad hoc at the sync call site.
export const TERMINAL_ALERT_OUTCOMES = ["target", "stop", "ambiguous", "unfilled"] as const;
export type TerminalAlertOutcome = (typeof TERMINAL_ALERT_OUTCOMES)[number];

/**
 * BIE precedent search — every RESOLVED alert from the last `days` days, for
 * embedding into the knowledge store (src/lib/bie/precedent-search.ts). Not
 * capped at 100 like fetchAlertAuditTrail's admin-display limit — this is a
 * bulk read for ingestion, not a UI page. A stable ORDER BY id keeps a
 * re-running ingest job's reads deterministic even if two rows share a
 * `fired_at` timestamp.
 */
export async function fetchResolvedAlertAuditRows(days = 60): Promise<AlertAuditTrailRow[]> {
  await ensureSchema();
  const cappedDays = Math.min(Math.max(days, 1), 365);
  const res = await dbQuery<QueryResultRow>(
    `SELECT id, alert_type, ticker, direction, fired_at, confidence_score,
            confidence_label, trigger_reason, outcome
     FROM alert_audit_log
     WHERE outcome = ANY($1::text[]) AND fired_at >= NOW() - ($2 || ' days')::interval
     ORDER BY fired_at DESC, id DESC
     LIMIT 5000`,
    [TERMINAL_ALERT_OUTCOMES, cappedDays]
  );
  return res.rows.map(mapAlertAuditTrailRow);
}

// ── Outcome propagation (BIE Stage 4 grading sync) ─────────────────────────────────
// alert_audit_log.outcome was defined at table-creation time but nothing ever UPDATEs it
// (grep the repo for "UPDATE alert_audit_log" — zero matches before this PR), so
// fetchResolvedAlertAuditRows() above has returned 0 rows for every product since Stage 4
// shipped. src/lib/bie/alert-outcome-sync.ts is the fix: a periodic job that looks up each
// audit row's already-graded origin row (via source_table/source_key) and copies its
// existing, already-computed outcome across — never a new "is this correct" computation.
// The three functions below are its only DB surface, split out here (not raw dbQuery calls
// in the sync module) to match this file's existing convention of owning all alert_audit_log
// SQL in one place (fetchAlertAuditTrail, fetchResolvedAlertAuditRows, insertAlertAuditLog).

export type UngradedAlertAuditRow = {
  id: number;
  alert_type: string;
  source_table: string;
  source_key: Record<string, unknown>;
  fired_at: string;
  /** SPX verdict grade at fire time — tightens play-outcome join when set. */
  confidence_label: string | null;
  direction: string | null;
};

/**
 * Rows with no outcome yet, old enough that their origin row is plausibly settled. The age
 * filter is just a cheap pre-filter to avoid repeatedly re-querying rows that are obviously
 * too fresh (a 0DTE flag from 5 minutes ago can't possibly be graded yet) — the REAL
 * "is this actually resolved" check happens per-product against the origin row itself
 * (alert-outcome-sync.ts), so an over-eager age threshold here can never cause a wrong grade,
 * only a wasted lookup. `nighthawk_rejected` rows are excluded: a rejected play is never
 * opened anywhere, so it has no origin outcome to ever propagate — it would stay NULL forever
 * regardless, but excluding it here saves a guaranteed-empty lookup every run.
 */
export async function fetchUngradedAlertAuditRows(
  minAgeMinutes: number,
  limit = 500
): Promise<UngradedAlertAuditRow[]> {
  const cappedMinutes = Math.min(Math.max(minAgeMinutes, 1), 60 * 24 * 30);
  const cappedLimit = Math.min(Math.max(limit, 1), 2000);
  const res = await dbQuery<QueryResultRow>(
    `SELECT id, alert_type, source_table, source_key, fired_at, confidence_label, direction
     FROM alert_audit_log
     WHERE outcome IS NULL
       AND alert_type <> 'nighthawk_rejected'
       AND fired_at <= NOW() - ($1 || ' minutes')::interval
     ORDER BY fired_at ASC
     LIMIT $2`,
    [cappedMinutes, cappedLimit]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    alert_type: String(r.alert_type),
    source_table: String(r.source_table),
    source_key: (r.source_key as Record<string, unknown>) ?? {},
    fired_at: isoTimestampString(r.fired_at)!,
    confidence_label: r.confidence_label != null ? String(r.confidence_label) : null,
    direction: r.direction != null ? String(r.direction) : null,
  }));
}

/** Direct copy, never a re-derivation: `outcome` must already be one of
 *  TERMINAL_ALERT_OUTCOMES (the caller maps the origin table's vocabulary onto it first).
 *  `WHERE outcome IS NULL` makes this idempotent/race-safe — a row graded by a concurrent
 *  run (or manually) is never clobbered. Returns whether a row actually changed so the sync
 *  loop's counters reflect DB reality, not just "we attempted an update". */
export async function gradeAlertAuditLogOutcome(
  id: number,
  outcome: TerminalAlertOutcome,
  laterCorrect: boolean | null
): Promise<boolean> {
  const res = await dbQuery(
    `UPDATE alert_audit_log
     SET outcome = $2, outcome_graded_at = NOW(), later_correct = $3
     WHERE id = $1 AND outcome IS NULL`,
    [id, outcome, laterCorrect]
  );
  return (res.rowCount ?? 0) > 0;
}

/** 0DTE origin lookup — `zerodte_setup_log`'s primary key is (session_date, ticker) (see the
 *  CREATE TABLE above). `graded_at` is the table's own "have I finished grading this row"
 *  signal (set by gradeZeroDteSetupRow, board.ts's gradeZeroDteLedger); direction_hit can
 *  still be NULL even once graded_at is set, for a genuinely ungradeable row (no flag price
 *  or no close price — computeLedgerGrade's documented behavior) rather than an unresolved
 *  one. Callers distinguish "not graded yet" (graded_at null -> keep waiting) from "graded but
 *  ungradeable" (graded_at set, direction_hit null -> never gets a real answer). */
export async function fetchZeroDteGradeForAudit(
  sessionDate: string,
  ticker: string
): Promise<{ direction_hit: boolean | null; graded_at: string | null } | null> {
  const res = await dbQuery<QueryResultRow>(
    `SELECT direction_hit, graded_at FROM zerodte_setup_log
     WHERE session_date = $1::date AND ticker = $2`,
    [sessionDate, ticker.toUpperCase()]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    direction_hit: row.direction_hit == null ? null : row.direction_hit === true,
    graded_at: row.graded_at != null ? new Date(String(row.graded_at)).toISOString() : null,
  };
}

/** Night Hawk origin lookup — `nighthawk_play_outcomes`'s natural key is
 *  (edition_for, ticker) (UNIQUE constraint on the CREATE TABLE above). Its own `outcome`
 *  column already uses the identical vocabulary this table needs (`target|stop|open|
 *  ambiguous|pending|unfilled` — a strict superset of TERMINAL_ALERT_OUTCOMES), so the
 *  caller's mapping is a pass-through filter, not a translation. */
export async function fetchNighthawkOutcomeForAudit(
  editionFor: string,
  ticker: string
): Promise<{ outcome: string } | null> {
  const res = await dbQuery<QueryResultRow>(
    `SELECT outcome FROM nighthawk_play_outcomes
     WHERE edition_for = $1::date AND ticker = $2`,
    [editionFor, ticker.toUpperCase()]
  );
  const row = res.rows[0];
  return row ? { outcome: String(row.outcome) } : null;
}

/**
 * SPX Slayer (Claude play-gate) origin lookup. Unlike the other two products,
 * `alert_audit_log.source_key` for `alert_type = 'spx_claude_play'` is
 * `{price, direction, at}` (spx-play-claude.ts's `logPlayVerdict`) — a snapshot of the GATE
 * VERDICT, not a foreign key into `spx_play_outcomes` (that table's real PK is
 * `open_play_id`, which the verdict never receives — a verdict is computed and logged
 * BEFORE the engine decides whether to open a play at all, so there is nothing to key on
 * yet). Most `spx_claude_play` rows are VETOs and will never match anything here — correctly
 * so, since a vetoed setup was never traded and has no trade outcome to report.
 *
 * For the rows that WERE approved and opened, `spx-play-engine.ts` opens the play from the
 * exact same in-memory `desk`/`confluence` used for the verdict (`entry_price: desk.price`,
 * same `direction`), moments after the verdict is logged — so (direction, price) match
 * exactly and `opened_at` always lands shortly after the audit row's `fired_at`. This looks
 * up the nearest such play within a generous 30-minute window and only matches CLOSED rows
 * (`outcome NOT IN ('open','superseded')`). When more than one play matches the same
 * direction+price window, returns null (ambiguous — safe no-grade) rather than picking the wrong
 * play. Optional `grade` tightens the match when the audit row captured the verdict grade.
 */
export async function fetchSpxClaudePlayOutcomeForAudit(
  direction: string,
  price: number,
  firedAt: string,
  grade?: string | null
): Promise<{ outcome: string } | null> {
  if (!Number.isFinite(price)) return null;
  const res = await dbQuery<QueryResultRow>(
    `WITH candidates AS (
       SELECT outcome,
              ABS(EXTRACT(EPOCH FROM (opened_at - $3::timestamptz))) AS delta_sec
       FROM spx_play_outcomes
       WHERE direction = $1
         AND ABS(entry_price - $2::numeric) < 0.01
         AND outcome NOT IN ('open', 'superseded')
         AND opened_at >= $3::timestamptz - interval '2 minutes'
         AND opened_at <= $3::timestamptz + interval '30 minutes'
         AND ($4::text IS NULL OR grade = $4)
     )
     SELECT outcome
     FROM candidates
     WHERE (SELECT COUNT(*)::int FROM candidates) = 1
     ORDER BY delta_sec ASC
     LIMIT 1`,
    [direction, price, firedAt, grade ?? null]
  );
  const row = res.rows[0];
  return row ? { outcome: String(row.outcome) } : null;
}

export type DuplicateAlertGroup = {
  alert_type: string;
  source_key: Record<string, unknown>;
  count: number;
};

/** BIE Stage 2 "duplicate alerts" — ground truth is `alert_audit_log`'s OWN
 *  documented design invariant (docs/bie/AUDIT-TRAIL-SCHEMA.md): exactly one
 *  row per real alert, keyed by (alert_type, source_key). All three write-paths
 *  (0DTE via `xmax = 0`, Night Hawk published via `xmax = 0`, Night Hawk
 *  rejected via a partial unique index) were built specifically to enforce
 *  this. This checks whether that invariant actually holds in production —
 *  zero invented definition, it verifies the system's own stated design
 *  against reality instead of guessing at a new one. */
export async function fetchDuplicateAlertGroups(limit = 20): Promise<DuplicateAlertGroup[]> {
  await ensureSchema();
  const cappedLimit = Math.min(Math.max(limit, 1), 100);
  const { rows } = await dbQuery<QueryResultRow>(
    `SELECT alert_type, source_key, COUNT(*)::int AS n
     FROM alert_audit_log
     GROUP BY alert_type, source_key
     HAVING COUNT(*) > 1
     ORDER BY n DESC
     LIMIT $1`,
    [cappedLimit]
  );
  return rows.map((r) => ({
    alert_type: String(r.alert_type),
    source_key: (r.source_key as Record<string, unknown>) ?? {},
    count: Number(r.n) || 0,
  }));
}

/**
 * True, unbounded count of (alert_type, source_key) groups in `alert_audit_log` sharing
 * more than one row — the exact-count sibling of fetchDuplicateAlertGroups' own
 * `ORDER BY n DESC LIMIT` sample. AdminBieDashboard's "Duplicate check" line used to derive
 * its headline count straight from `duplicateAlerts.length` of that LIMIT-20-capped sample,
 * which can never exceed 20 no matter how many real duplicate groups the dedup invariant has
 * actually broken into — the same "total silently plateaus at the sample LIMIT" bug class as
 * error-sink.ts's countAuthFailures and this file's own countGexRegimeEventsSince (both fixed
 * for the identical reason). This is a separate, cheap aggregate query (COUNT(*) over the
 * same GROUP BY/HAVING shape, no ORDER BY/LIMIT needed since only the count is wanted) so the
 * headline is a real total, not a sample length.
 */
export async function countDuplicateAlertGroups(): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM (
       SELECT 1 FROM alert_audit_log
       GROUP BY alert_type, source_key
       HAVING COUNT(*) > 1
     ) dup_groups`
  );
  return Number(res.rows[0]?.count ?? 0);
}

function mapZeroDteLogRow(r: QueryResultRow): ZeroDteSetupLogRow {
  return {
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
    direction: r.direction === "short" ? "short" : "long",
    top_strike: r.top_strike != null ? Number(r.top_strike) : null,
    expiry: r.expiry != null ? isoDateString(r.expiry) : null,
    score: Number(r.score) || 0,
    score_max: Number(r.score_max) || 0,
    dossier_score: r.dossier_score != null ? Number(r.dossier_score) : null,
    conviction: r.conviction != null ? String(r.conviction) : null,
    gross_premium: r.gross_premium != null ? Number(r.gross_premium) : null,
    spike: r.spike === true,
    underlying_at_flag: r.underlying_at_flag != null ? Number(r.underlying_at_flag) : null,
    underlying_latest: r.underlying_latest != null ? Number(r.underlying_latest) : null,
    flags_json: (r.flags_json as Record<string, unknown>) ?? null,
    first_flagged_at: isoTimestampString(r.first_flagged_at)!,
    last_seen_at: isoTimestampString(r.last_seen_at)!,
    close_price: r.close_price != null ? Number(r.close_price) : null,
    move_pct: r.move_pct != null ? Number(r.move_pct) : null,
    direction_hit: r.direction_hit == null ? null : r.direction_hit === true,
    graded_at: isoTimestampString(r.graded_at),
    entry_premium: r.entry_premium != null ? Number(r.entry_premium) : null,
    flow_avg_fill: r.flow_avg_fill != null ? Number(r.flow_avg_fill) : null,
    plan_json: (r.plan_json as Record<string, unknown>) ?? null,
    plan_outcome: r.plan_outcome != null ? String(r.plan_outcome) : null,
    plan_pnl_pct: r.plan_pnl_pct != null ? Number(r.plan_pnl_pct) : null,
    status: r.status != null ? String(r.status) : null,
    last_mark: r.last_mark != null ? Number(r.last_mark) : null,
    last_mark_at: r.last_mark_at ? new Date(r.last_mark_at).toISOString() : null,
    peak_premium: r.peak_premium != null ? Number(r.peak_premium) : null,
    trough_premium: r.trough_premium != null ? Number(r.trough_premium) : null,
    gate_calibration_json: (r.gate_calibration_json as Record<string, unknown>) ?? null,
    entry_context: (r.entry_context as Record<string, unknown>) ?? null,
    feature_vector: (r.feature_vector as Record<string, unknown>) ?? null,
    trims_taken: Number(r.trims_taken) || 0,
  };
}

export async function fetchZeroDteSetupLog(sessionDate: string): Promise<ZeroDteSetupLogRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sessionDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM zerodte_setup_log WHERE session_date = $1::date ORDER BY score_max DESC, first_flagged_at ASC LIMIT 30`,
    [normalized]
  );
  return res.rows.map(mapZeroDteLogRow);
}

/** Ledger rows across a session-date range — the calibration harness's input. */
export async function fetchZeroDteSetupLogRange(sinceDate: string, limit = 500): Promise<ZeroDteSetupLogRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sinceDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM zerodte_setup_log WHERE session_date >= $1::date ORDER BY session_date DESC, score_max DESC LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapZeroDteLogRow);
}

/** Ungraded ledger rows from sessions strictly before `beforeDate` (grading needs a
 *  finished session's close). Capped — grading is lazy/incremental. */
/**
 * Ungraded 0DTE ledger rows STRICTLY BEFORE `beforeDate` — callers pass today, so this never
 * returns the current session.
 *
 * ⚠ THE `session_date < $1` PREDICATE IS LOAD-BEARING FOR CORRECTNESS, NOT JUST SCOPE. It is the
 * only thing keeping `zerodte-grade` from stamping permanent wrong grades for ~5 months a year,
 * and nothing at the call site or in the cron says so (documented 2026-08-23,
 * `NIGHTHAWK-MAP.md` §12):
 *
 *   · the cron's UTC schedule (every 15 min across UTC hours 20-22) is 16:00-18:45 ET under EDT
 *     but **15:00-17:45 ET under EST**, so four fires a day land at or BEFORE the 16:00
 *     close every winter;
 *   · `/api/cron/zerodte-grade` has no ET gate — it calls `gradeZeroDteLedger(force: true)`
 *     unconditionally;
 *   · grading is TERMINAL: `gradeZeroDteSetupRow` stamps `graded_at`, which removes the row from
 *     every future pass, so a wrong grade is never revisited;
 *   · `gradePlanFromBars` on an incomplete session sees no bar past the 15:50 time stop and falls
 *     through to `time_stop` priced at the LAST AVAILABLE BAR.
 *
 * Compose those and a mid-session fire would freeze a fabricated outcome — wrong in the
 * flattering direction as often as not — onto a real member's play. The only reason it cannot is
 * that this query refuses today's rows.
 *
 * **So do not widen this to `<=` or to today's session** (the obvious "grade same-day plays
 * faster" change) without FIRST giving the cron a real ET post-close gate. Doing so is a
 * money-adjacent behaviour change that looks like a one-character scope tweak and would leave no
 * schedule edit for a reviewer to catch.
 */
export async function fetchUngradedZeroDteRows(beforeDate: string, limit = 12): Promise<ZeroDteSetupLogRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(beforeDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM zerodte_setup_log
     WHERE graded_at IS NULL AND session_date < $1::date
     ORDER BY session_date DESC LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapZeroDteLogRow);
}

/** A graded setup joined to its pinned feature vector — the feature store's read row
 *  (src/lib/zerodte/feature-store.ts shapes + summarizes these). Only the columns the
 *  intelligence layer needs, so the whole store can be pulled in one lean query. */
export type GradedFeatureVectorRow = {
  ticker: string;
  session_date: string;
  feature_vector: Record<string, unknown> | null;
  plan_outcome: string | null;
  plan_pnl_pct: number | null;
  /** WS-10/WS-11 executable / reconstructed-trim-scale blob (NH-R14 follow-up widening) — carried
   *  through so feature-store.ts's labelFromPlanOutcome can resolve the SAME official win/loss
   *  record.ts's isZeroDteWin does, instead of reading the raw mid columns above straight. Null
   *  for legacy (pre-WS10) rows, where mid IS official by construction anyway. */
  entry_context: Record<string, unknown> | null;
};

/**
 * The feature store's read side: every GRADED setup that carries a pinned feature_vector, newest first.
 * Filtered in SQL to rows that (a) have a feature vector and (b) graded to a win/loss plan_outcome — an
 * ungradeable or still-open row is not evidence, so it never leaves the DB. Capped; the store is meant to
 * be summarized into base rates, not streamed unbounded.
 *
 * Selects entry_context alongside the mid columns (NH-R14 follow-up) so the caller can resolve the
 * OFFICIAL (executable/reconstructed-preferred) win/loss the same way record.ts does — see
 * feature-store.ts's labelFromPlanOutcome / docs/audit/OUTCOME-GRADING-SPEC.md §4. The WHERE clause
 * still gates on the raw mid plan_outcome vocabulary (doubled/stopped/time_stop): every row that was
 * ever executable/reconstructed-graded was first mechanically graded to one of these three, so this
 * remains a superset "was this row graded at all" filter, not a source of the mid/official split.
 */
export async function fetchGradedFeatureVectorRows(limit = 5000): Promise<GradedFeatureVectorRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT ticker, session_date, feature_vector, plan_outcome, plan_pnl_pct, entry_context
       FROM zerodte_setup_log
      WHERE feature_vector IS NOT NULL
        AND plan_outcome IN ('doubled', 'stopped', 'time_stop')
      ORDER BY session_date DESC, first_flagged_at DESC
      LIMIT $1`,
    [limit]
  );
  return res.rows.map((r) => ({
    ticker: String(r.ticker ?? ""),
    session_date: isoDateString(r.session_date),
    feature_vector: (r.feature_vector as Record<string, unknown> | null) ?? null,
    plan_outcome: r.plan_outcome != null ? String(r.plan_outcome) : null,
    plan_pnl_pct: r.plan_pnl_pct != null ? Number(r.plan_pnl_pct) : null,
    entry_context: (r.entry_context as Record<string, unknown> | null) ?? null,
  }));
}

/**
 * P-6 backfill: un-stamp `graded_at` on historical index-root rows that carry the
 * null-grade signature of the pre-polygonSpotTicker bug (graded_at set, close_price
 * NULL — see zerodte/regrade.ts's needsIndexRootRegrade, the executable spec this
 * WHERE clause mirrors), so the EXISTING lazy grader re-grades them through the
 * fixed mapping. Nothing else is touched: move_pct/direction_hit are already NULL
 * on every matching row, and the grader owns re-stamping.
 *
 * Idempotent (a cleared row has graded_at NULL and can never match again) and
 * bounded (LIMIT inside the CTE; deterministic oldest-first order). dry_run runs
 * the identical SELECT without the UPDATE so an admin can preview the blast radius.
 */
export async function resetNullGradedZeroDteRows(opts: {
  tickers: readonly string[];
  beforeDate: string;
  limit: number;
  dryRun: boolean;
}): Promise<{ rows: Array<{ session_date: string; ticker: string }>; cleared: number }> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(opts.beforeDate);
  if (!normalized || opts.tickers.length === 0 || opts.limit <= 0) return { rows: [], cleared: 0 };
  const tickers = opts.tickers.map((t) => t.toUpperCase());
  const selectSql = `
    SELECT session_date, ticker FROM zerodte_setup_log
    WHERE graded_at IS NOT NULL
      AND close_price IS NULL
      AND ticker = ANY($1::text[])
      AND session_date < $2::date
    ORDER BY session_date ASC, ticker ASC
    LIMIT $3`;
  if (opts.dryRun) {
    const res = await dbQuery<QueryResultRow>(selectSql, [tickers, normalized, opts.limit]);
    return {
      rows: res.rows.map((r) => ({
        session_date: isoDateString(r.session_date),
        ticker: String(r.ticker),
      })),
      cleared: 0,
    };
  }
  const res = await dbQuery<QueryResultRow>(
    `WITH target AS (${selectSql} FOR UPDATE SKIP LOCKED)
     UPDATE zerodte_setup_log z
     SET graded_at = NULL
     FROM target t
     WHERE z.session_date = t.session_date AND z.ticker = t.ticker
     RETURNING z.session_date, z.ticker`,
    [tickers, normalized, opts.limit]
  );
  const rows = res.rows.map((r) => ({
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
  }));
  return { rows, cleared: rows.length };
}

export async function gradeZeroDteSetupRow(
  sessionDate: string,
  ticker: string,
  grade: { close_price: number | null; move_pct: number | null; direction_hit: boolean | null }
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE zerodte_setup_log
     SET close_price = $3, move_pct = $4, direction_hit = $5, graded_at = NOW()
     WHERE session_date = $1::date AND ticker = $2`,
    [sessionDate, ticker.toUpperCase(), grade.close_price, grade.move_pct, grade.direction_hit]
  );
}

/** Latch a play's live state: peak/trough only ever widen (GREATEST/LEAST), so a
 *  stop stays a stop even if the premium bounces; status is the derived lifecycle.
 *
 *  STATUS IS MONOTONIC at the SQL level (the one-way commit door, P0 fix — see
 *  FINDINGS.md "OPEN regressed to Watch"). The real ladder, per derivePlayStatus
 *  (zerodte/plan.ts): OPEN ↔ HOLD are the same "live" rung (the mark drifting in
 *  and out of the ±10% entry band — both directions legitimate every tick), then
 *  TRIM (sticky once the latched peak ever tagged +100%), then CLOSED (terminal).
 *  Guards, and WHY each exists:
 *  - CLOSED is TERMINAL (#321): exit-engine closes (ratchet floor / thesis break /
 *    flat timeout — zerodte/exit-engine.ts) are NOT re-derivable from the peak/
 *    trough latches the way plan stops are, so a concurrent writer working from a
 *    ≤10s-stale active set (the live-marks lane) could otherwise flip an
 *    engine-closed row back to HOLD and reopen a play the engine just protected.
 *  - TRIM never regresses to OPEN/HOLD: TRIM is derived from the latched peak, but
 *    each WRITER carries its own copy of that latch (live-marks' per-replica
 *    latchMemo, the cron sync's just-read row on another replica) — a writer whose
 *    latch predates the target tag derives HOLD and would demote a play members
 *    were already told to trim. The row's own peak_premium column is the shared
 *    truth, so a lower-rung write from a stale latch is dropped here, not raced.
 *  A regressing write still lands its mark and widens peak/trough (real quote
 *  data), it just cannot move the status rung backwards — UNLESS the row is
 *  already CLOSED, in which case last_mark/peak_premium/trough_premium freeze
 *  too (2026-08-27 fix): a closed row must never keep absorbing quotes from a
 *  writer whose stale active-set cache hasn't noticed the close yet. */
export async function updateZeroDteLiveState(
  sessionDate: string,
  ticker: string,
  s: { status: string; mark: number | null; trimsTaken?: number }
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE zerodte_setup_log SET
       status = CASE
         WHEN status = 'CLOSED' THEN status
         WHEN status = 'TRIM' AND $3 IN ('OPEN','HOLD') THEN status
         ELSE $3
       END,
       -- BUG FIX (2026-08-27): all four mark-anchored columns below now short-circuit on
       -- status = 'CLOSED' (the row's PRE-update value -- Postgres evaluates every SET
       -- expression against the row as it was before this statement, so this is the same
       -- "already closed" fact the status CASE above already tests). Before this fix only
       -- status was frozen at close; last_mark/peak_premium/trough_premium kept moving for
       -- up to ACTIVE_SET_TTL_MS (10s, live-marks.ts) after a row closed, because the ~1s
       -- live-marks poller's local active-set cache can still believe a just-closed row is
       -- OPEN/HOLD for that window and keeps heartbeat-persisting a fresh quote into it. The
       -- status guard silently absorbed the write (correct), but the mark fields were NOT
       -- guarded the same way, so they drifted post-close -- and reconcileLedgerLivePnlPct
       -- (marks-math.ts) reads last_mark directly for any closed_reason other than "stopped"/
       -- condor (i.e. every thesis/flat/ratchet close), so the DISPLAYED "realized" P&L kept
       -- reflecting the market's move for several seconds after the trade was actually over.
       -- Live evidence: MSTR closed "thesis" at a real exit_pnl_pct of +1.61% (the exit-context
       -- stamp is first-write-wins, trustworthy) but the board showed live_pnl_pct -3.23% — the
       -- market moved against the position in the post-close window and last_mark followed it,
       -- flipping the member-visible sign on an already-decided winning trade.
       last_mark = CASE WHEN status = 'CLOSED' THEN last_mark ELSE COALESCE($4, last_mark) END,
       -- STAMPED ONLY ON A REAL OBSERVATION, and that is the whole point of the column.
       -- last_mark is COALESCEd (correct: a stale tick must not discard a good mark), so a row
       -- whose contract NEVER produced a quote keeps the value it was seeded with — its entry
       -- premium — indefinitely. Downstream that is indistinguishable from a mark that was
       -- observed and happens to equal entry, which is how RIOT (2026-08-11) reported P&L of
       -- exactly 0.00% and closed "breakeven" on a contract that actually traded 0.24 -> 1.48
       -- (76 of 84 minute bars more than $0.05 away from the mark being shown).
       -- With this column, last_mark_at IS NULL says "no quote was ever seen" out loud.
       last_mark_at = CASE
         WHEN status = 'CLOSED' THEN last_mark_at
         WHEN $4 IS NOT NULL THEN now()
         ELSE last_mark_at
       END,
       peak_premium = CASE
         WHEN status = 'CLOSED' THEN peak_premium
         WHEN $4 IS NOT NULL THEN GREATEST(COALESCE(peak_premium, $4), $4)
         ELSE peak_premium
       END,
       trough_premium = CASE
         WHEN status = 'CLOSED' THEN trough_premium
         WHEN $4 IS NOT NULL THEN LEAST(COALESCE(trough_premium, $4), $4)
         ELSE trough_premium
       END,
       -- Monotonic latch, same pattern as peak_premium above: a tick that doesn't
       -- report a trim ($5 IS NULL, the overwhelming common case) leaves the column
       -- untouched; a tick that DOES report one can only raise it (GREATEST), never
       -- regress a tranche that was already banked by a concurrent writer.
       trims_taken = CASE
         WHEN status = 'CLOSED' THEN trims_taken
         WHEN $5::int IS NOT NULL THEN GREATEST(trims_taken, $5::int)
         ELSE trims_taken
       END
     WHERE session_date = $1::date AND ticker = $2`,
    [sessionDate, ticker.toUpperCase(), s.status, s.mark, s.trimsTaken ?? null]
  );
}

/**
 * Stamp the exit-engine's counterfactual record onto a row as entry_context.exit
 * (zerodte/exit-engine.ts's ZeroDteExitContext: reason/detail/mark/pnl_pct/
 * peak_pnl_pct/at). Deliberately a JSONB merge into the EXISTING entry_context
 * column — no migration, and the entry blob + exit blob travel together for the
 * calibration/record consumers. FIRST-WRITE-WINS: the `exit` key is the decision
 * that actually closed the play; a later tick (or a racing replica) re-deciding
 * against fresher marks must never rewrite history, so the WHERE guards re-stamps.
 */
export async function stampZeroDteExitContext(
  sessionDate: string,
  ticker: string,
  exit: Record<string, unknown>
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE zerodte_setup_log
     SET entry_context = COALESCE(entry_context, '{}'::jsonb) || jsonb_build_object('exit', $3::jsonb)
     WHERE session_date = $1::date AND ticker = $2 AND (entry_context -> 'exit') IS NULL`,
    [sessionDate, ticker.toUpperCase(), JSON.stringify(exit)]
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Night Hawk SWING engine ledger — accessors (docs/audit/SWING-ENGINE.md §3.3, PR-10).
//
// Schema-only PR: nothing writes yet (PR-11 is the first writer). The pure helpers +
// row mappers below are the unit-testable core (Postgres is not exercised in CI — see
// src/lib/db-swing-ledger.test.ts); the accessors carry the three ledger invariants
// documented on the DDL block in runMigrations: roll chain, first-write-wins pinning,
// monotonic status. Row types use plain string columns (direction/sub_lane/archetype/
// status) — db.ts stays free of swing-module imports so there is no cycle; the swing
// types (SwingArchetype/SwingSubLane/SwingGrade) live in src/lib/swing/*.
// ═════════════════════════════════════════════════════════════════════════════

/**
 * First-write-wins COALESCE-pin SQL fragment builder. Emits
 * `col = COALESCE(<table>.col, EXCLUDED.col)` for each pinned column — the EXISTING
 * (already-committed) value wins over the incoming EXCLUDED value, so a later refresh
 * tick can never overwrite a commit-time blob with hindsight. Mirrors the hand-written
 * pins in upsertZeroDteSetupLog; factored out so the swing upsert can't typo one.
 * Pure + exported so the semantics are unit-tested directly (no live PG).
 */
export function coalescePinnedColumns(table: string, cols: readonly string[]): string {
  return cols.map((c) => `${c} = COALESCE(${table}.${c}, EXCLUDED.${c})`).join(",\n        ");
}

/**
 * The monotonic swing status ladder rank. OPEN and HOLD share a rung (the mark drifting
 * in/out of the entry band is legitimate both ways, exactly like the 0DTE OPEN↔HOLD
 * pair); TRIM is sticky (never demotes to a live rung); CLOSED and ROLLED are terminal.
 */
const SWING_STATUS_RANK: Record<string, number> = {
  PENDING: 0,
  OPEN: 1,
  HOLD: 1,
  TRIM: 2,
  CLOSED: 3,
  ROLLED: 3,
};
// Exported (2026-11-01, Ask Largo standing mandate) so closed-plays.ts's `closedDeckSourceFromRow`
// can gate on the SAME terminal-status definition this module already treats as authoritative,
// instead of redefining (and silently drifting from) its own narrower "CLOSED"-only check — see
// that call site's own comment for the live bug this fixes.
export const SWING_TERMINAL_STATUSES = new Set(["CLOSED", "ROLLED"]);

/**
 * Pure guard mirroring the SQL CASE in updateSwingLiveState: is `to` a legal forward (or
 * lateral, or no-op) transition from `from`? Rejects any regression (CLOSED→OPEN,
 * TRIM→OPEN/HOLD/PENDING, OPEN/HOLD→PENDING), freezes the terminal states (CLOSED/ROLLED
 * accept only themselves), allows the lateral OPEN↔HOLD, and treats an idempotent
 * same-status write as legal. An unknown status on either side is rejected (fail-closed).
 */
export function isMonotonicSwingStatusTransition(from: string, to: string): boolean {
  const fromRank = SWING_STATUS_RANK[from];
  const toRank = SWING_STATUS_RANK[to];
  if (fromRank === undefined || toRank === undefined) return false;
  if (from === to) return true; // idempotent no-op is always legal
  if (SWING_TERMINAL_STATUSES.has(from)) return false; // terminal is frozen
  return toRank >= fromRank;
}

/**
 * Pure mirror of the peak/trough-premium bracket widening in gradeSwingPosition's SQL (and the
 * matching one-time backfill in ensureSchema — see its FINDINGS 2026-09-11 comment). The ledger's
 * peak_premium/trough_premium watermarks are latched ONLY during RTH, on a 15-minute cadence
 * (swing-active-refresh's updateSwingLiveState), so they can never capture an overnight/pre-market
 * gap or an intrabar move between polls — a CLOSED position's REALIZED exit can therefore land
 * outside the [trough, peak] range its own command-deck card presents as "the full excursion
 * since entry" (PlayTerminal.tsx). Live proof 2026-09-11: AAPL (positionId 36) showed trough
 * -30.5% while its actual realized exit was -56.2%; INTC/MSTR/CCI/IGV showed the same pattern the
 * same window. Same repair discipline as the entry_premium bracket (FINDINGS 2026-08-06, SEV-2):
 * only ever WIDENS the bracket, never narrows a genuinely-ratcheted extreme.
 */
export function swingGradeWatermarkBracket(
  entryPremium: number | null,
  peakPremium: number | null,
  troughPremium: number | null,
  realizedPnlPct: number | null
): { peakPremium: number | null; troughPremium: number | null } {
  if (entryPremium == null || realizedPnlPct == null) {
    return { peakPremium, troughPremium };
  }
  const exitPremium = entryPremium * (1 + realizedPnlPct / 100);
  return {
    peakPremium: Math.max(peakPremium ?? entryPremium, exitPremium),
    troughPremium: Math.min(troughPremium ?? entryPremium, exitPremium),
  };
}

/** Parse a JSONB column value into a plain object. node-pg usually hands back an already
 *  parsed object for jsonb, but some pool/type-parser configs surface it as a string —
 *  handle both so the mappers never leak a raw JSON string to a consumer. */
function jsonbColumnToObject(v: unknown): Record<string, unknown> | null {
  if (v == null) return null;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  return null;
}

/** Parse a JSONB array column (phases_seen) into a string[]. Same string-or-array
 *  tolerance as jsonbColumnToObject. */
function jsonbColumnToStringArray(v: unknown): string[] | null {
  let arr: unknown = v;
  if (typeof v === "string") {
    try {
      arr = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(arr)) return null;
  return arr.map((e) => String(e));
}

export type SwingPositionRow = {
  id: number;
  commit_key: string;
  root_position_id: number | null;
  parent_position_id: number | null;
  roll_seq: number;
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  sub_lane: string;
  archetype: string | null;
  top_flow_strike: number | null;
  contract_strike: number | null;
  contract_expiry: string | null;
  contract_type: string | null;
  contract_occ: string | null;
  contract_delta: number | null;
  entry_underlying_px: number | null;
  thesis_invalidation_px: number | null;
  target_underlying_px: number | null;
  entry_premium: number | null;
  last_mark: number | null;
  /** When a real quote last landed on this row. NULL = a mark was never observed at all. */
  last_mark_at: string | null;
  peak_premium: number | null;
  trough_premium: number | null;
  underlying_mfe: number | null;
  underlying_mae: number | null;
  realized_pnl_pct: number | null;
  entry_context: Record<string, unknown> | null;
  gate_calibration_json: Record<string, unknown> | null;
  feature_vector: Record<string, unknown> | null;
  plan_json: Record<string, unknown> | null;
  scale_out_grade: Record<string, unknown> | null;
  grade_json: Record<string, unknown> | null;
  grade_methodology: string | null;
  legacy_grade: Record<string, unknown> | null;
  status: string;
  first_seen_at: string;
  committed_at: string | null;
  closed_at: string | null;
  graded_at: string | null;
  updated_at: string;
};

/** Pure row mapper: NUMERIC strings (node-pg hands NUMERIC back as a string) → numbers,
 *  nulls stay null (never the "null" string or a 0), DATE/TIMESTAMPTZ → ISO, JSONB → object. */
export function mapSwingPositionRow(r: QueryResultRow): SwingPositionRow {
  return {
    id: Number(r.id),
    commit_key: String(r.commit_key),
    root_position_id: r.root_position_id != null ? Number(r.root_position_id) : null,
    parent_position_id: r.parent_position_id != null ? Number(r.parent_position_id) : null,
    roll_seq: Number(r.roll_seq) || 0,
    session_date: isoDateString(r.session_date),
    ticker: String(r.ticker),
    direction: r.direction === "short" ? "short" : "long",
    sub_lane: String(r.sub_lane),
    archetype: r.archetype != null ? String(r.archetype) : null,
    top_flow_strike: r.top_flow_strike != null ? Number(r.top_flow_strike) : null,
    contract_strike: r.contract_strike != null ? Number(r.contract_strike) : null,
    contract_expiry: r.contract_expiry != null ? isoDateString(r.contract_expiry) : null,
    contract_type: r.contract_type != null ? String(r.contract_type) : null,
    contract_occ: r.contract_occ != null ? String(r.contract_occ) : null,
    contract_delta: r.contract_delta != null ? Number(r.contract_delta) : null,
    entry_underlying_px: r.entry_underlying_px != null ? Number(r.entry_underlying_px) : null,
    thesis_invalidation_px: r.thesis_invalidation_px != null ? Number(r.thesis_invalidation_px) : null,
    target_underlying_px: r.target_underlying_px != null ? Number(r.target_underlying_px) : null,
    entry_premium: r.entry_premium != null ? Number(r.entry_premium) : null,
    last_mark: r.last_mark != null ? Number(r.last_mark) : null,
    last_mark_at: r.last_mark_at ? new Date(r.last_mark_at).toISOString() : null,
    peak_premium: r.peak_premium != null ? Number(r.peak_premium) : null,
    trough_premium: r.trough_premium != null ? Number(r.trough_premium) : null,
    underlying_mfe: r.underlying_mfe != null ? Number(r.underlying_mfe) : null,
    underlying_mae: r.underlying_mae != null ? Number(r.underlying_mae) : null,
    realized_pnl_pct: r.realized_pnl_pct != null ? Number(r.realized_pnl_pct) : null,
    entry_context: jsonbColumnToObject(r.entry_context),
    gate_calibration_json: jsonbColumnToObject(r.gate_calibration_json),
    feature_vector: jsonbColumnToObject(r.feature_vector),
    plan_json: jsonbColumnToObject(r.plan_json),
    scale_out_grade: jsonbColumnToObject(r.scale_out_grade),
    grade_json: jsonbColumnToObject(r.grade_json),
    grade_methodology: r.grade_methodology != null ? String(r.grade_methodology) : null,
    legacy_grade: jsonbColumnToObject(r.legacy_grade),
    status: String(r.status),
    first_seen_at: isoTimestampString(r.first_seen_at)!,
    committed_at: isoTimestampString(r.committed_at),
    closed_at: isoTimestampString(r.closed_at),
    graded_at: isoTimestampString(r.graded_at),
    updated_at: isoTimestampString(r.updated_at)!,
  };
}

export type SwingSnapshotRow = {
  id: number;
  position_id: number;
  snapshot_kind: string;
  dte_remaining: number | null;
  underlying_px: number | null;
  option_mark: number | null;
  running_mfe: number | null;
  running_mae: number | null;
  thesis_state: string | null;
  feature_vector: Record<string, unknown> | null;
  event_json: Record<string, unknown> | null;
  created_at: string;
};

export function mapSwingSnapshotRow(r: QueryResultRow): SwingSnapshotRow {
  return {
    id: Number(r.id),
    position_id: Number(r.position_id),
    snapshot_kind: String(r.snapshot_kind),
    dte_remaining: r.dte_remaining != null ? Number(r.dte_remaining) : null,
    underlying_px: r.underlying_px != null ? Number(r.underlying_px) : null,
    option_mark: r.option_mark != null ? Number(r.option_mark) : null,
    running_mfe: r.running_mfe != null ? Number(r.running_mfe) : null,
    running_mae: r.running_mae != null ? Number(r.running_mae) : null,
    thesis_state: r.thesis_state != null ? String(r.thesis_state) : null,
    feature_vector: jsonbColumnToObject(r.feature_vector),
    event_json: jsonbColumnToObject(r.event_json),
    created_at: isoTimestampString(r.created_at)!,
  };
}

export type SwingAccumRow = {
  ticker: string;
  direction: "long" | "short";
  /**
   * Thesis partition key. Classified SwingArchetype string, or `UNCLASSIFIED` for live-flow /
   * pre-classify sightings. Part of the PRIMARY KEY with (ticker, direction).
   */
  archetype: string;
  observation_count: number;
  distinct_session_days: number;
  last_session_day: string | null;
  /** Cadence phase/channel the name was seen in (POST_CLOSE / LIVE_FLOW …) — provenance, NOT corroboration. */
  phases_seen: string[] | null;
  /** Screen provenance (FLOW / STRUCTURE / CATALYST) — lifetime union for provenance. */
  signal_kinds: string[] | null;
  /** Signal kinds seen on `last_session_day` only — the corroboration axis for event archetypes. */
  last_session_signal_kinds: string[] | null;
  promoted_position_id: number | null;
  first_seen_at: string;
  last_seen_at: string;
};

export function mapSwingAccumRow(r: QueryResultRow): SwingAccumRow {
  return {
    ticker: String(r.ticker),
    direction: r.direction === "short" ? "short" : "long",
    archetype: r.archetype != null && String(r.archetype).length > 0
      ? String(r.archetype).toUpperCase()
      : "UNCLASSIFIED",
    observation_count: Number(r.observation_count) || 0,
    distinct_session_days: Number(r.distinct_session_days) || 0,
    last_session_day: r.last_session_day != null ? isoDateString(r.last_session_day) : null,
    phases_seen: jsonbColumnToStringArray(r.phases_seen),
    signal_kinds: jsonbColumnToStringArray(r.signal_kinds),
    last_session_signal_kinds: jsonbColumnToStringArray(r.last_session_signal_kinds),
    promoted_position_id: r.promoted_position_id != null ? Number(r.promoted_position_id) : null,
    first_seen_at: isoTimestampString(r.first_seen_at)!,
    last_seen_at: isoTimestampString(r.last_seen_at)!,
  };
}

// ─── swing_positions accessors ────────────────────────────────────────────────

export type SwingPositionInsert = {
  /** Stable idempotency + first-write-wins target. */
  commit_key: string;
  /** NULL on the chain's first leg (this row IS the root). */
  root_position_id?: number | null;
  parent_position_id?: number | null;
  roll_seq?: number;
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  sub_lane: string;
  archetype?: string | null;
  top_flow_strike?: number | null;
  contract_strike?: number | null;
  contract_expiry?: string | null;
  contract_type?: string | null;
  contract_occ?: string | null;
  contract_delta?: number | null;
  entry_underlying_px?: number | null;
  thesis_invalidation_px?: number | null;
  target_underlying_px?: number | null;
  entry_premium?: number | null;
  /** Commit-time context blobs — COALESCE-pinned first-write-wins by the upsert below. */
  entry_context?: Record<string, unknown> | null;
  gate_calibration_json?: Record<string, unknown> | null;
  feature_vector?: Record<string, unknown> | null;
  plan_json?: Record<string, unknown> | null;
  /** Initial lifecycle rung (defaults to OPEN — a committed position is live). */
  status?: string;
};

/** Columns pinned first-write-wins on the commit_key upsert (invariant #2). Identity +
 *  commit-time context: a re-running scan must not re-pick the contract, re-sign the
 *  thesis, or re-stamp the desk/gate/feature blobs. Scoring/live fields are NOT pinned —
 *  those are (re)set by updateSwingLiveState. */
// FINDINGS 2026-07-24 (SEV-4, root/parent clobber): root_position_id and parent_position_id are the roll
// chain's IDENTITY — fixed at first insert and load-bearing precisely when NULL (a root row carries
// root_position_id = NULL; it IS the chain root). COALESCE-pinning them (COALESCE(stored, EXCLUDED)) looks
// safe but a root row's semantically-meaningful NULL is NOT protected: COALESCE(NULL, EXCLUDED.x) returns
// the incoming EXCLUDED value, so a later upsert carrying a non-null would overwrite the root's NULL and
// silently re-thread the chain. They are therefore excluded from the DO UPDATE SET ENTIRELY — a column not
// in the SET keeps its stored value unconditionally (NULL included). roll_seq stays pinned (it is set once
// at insert and never legitimately changes on a re-touch; a non-null 0/N is safe under COALESCE).
export const SWING_POSITION_PINNED_COLUMNS = [
  "roll_seq",
  "direction",
  "sub_lane",
  "archetype",
  "top_flow_strike",
  "contract_strike",
  "contract_expiry",
  "contract_type",
  "contract_occ",
  "contract_delta",
  "entry_underlying_px",
  "thesis_invalidation_px",
  "target_underlying_px",
  "entry_premium",
  "entry_context",
  "gate_calibration_json",
  "feature_vector",
  "plan_json",
] as const;

/**
 * Insert (or idempotently re-touch) a committed swing position. Upserts on commit_key so a
 * re-running scan lands on the SAME row; every identity + commit-time column is COALESCE-pinned
 * first-write-wins (invariant #2) — only committed_at/updated_at advance on a re-touch.
 * Returns the position id.
 */
export async function insertSwingPosition(pos: SwingPositionInsert, db?: Db): Promise<number> {
  await ensureSchema();
  // `db` lets the caller run this write on an already-open transaction client (withSwingRollTx) instead of a
  // fresh autocommit pool connection — so a roll's child insert + parent grade share ONE atomic transaction.
  // No-db common case now goes through dbQuery for the same transient-error retry every other
  // write in this file gets (see setMeta's comment above); a supplied transaction client must
  // stay on exactly that connection.
  const sql = `
    INSERT INTO swing_positions (
      commit_key, root_position_id, parent_position_id, roll_seq, session_date, ticker,
      direction, sub_lane, archetype, top_flow_strike, contract_strike, contract_expiry,
      contract_type, contract_occ, contract_delta, entry_underlying_px, thesis_invalidation_px,
      target_underlying_px, entry_premium, peak_premium, trough_premium, entry_context,
      gate_calibration_json, feature_vector, plan_json, status, committed_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,
      -- SEED THE WATERMARKS AT ENTRY (FINDINGS 2026-08-06, SEV-2): peak/trough are the running
      -- high/low-water marks of premium SINCE COMMIT, so the entry premium — a genuinely observed
      -- mark of this contract — is their correct starting point. Left NULL (the old shape) the
      -- series instead begins at whenever the first live latch happens to succeed, which during
      -- the 42P08 outage was days later and produced peaks BELOW entry / troughs ABOVE it.
      -- $19 is entry_premium, reused. NOT in SWING_POSITION_PINNED_COLUMNS and not in the DO UPDATE
      -- SET below, so a re-touch of an existing commit_key leaves the ratcheted values untouched.
      $19,$19,
      $20::jsonb,$21::jsonb,$22::jsonb,$23::jsonb,$24,NOW(),NOW()
    )
    ON CONFLICT (commit_key) DO UPDATE SET
        ${coalescePinnedColumns("swing_positions", SWING_POSITION_PINNED_COLUMNS)},
        updated_at = NOW()
    RETURNING id
    `;
  const params = [
      pos.commit_key,
      pos.root_position_id ?? null,
      pos.parent_position_id ?? null,
      pos.roll_seq ?? 0,
      pos.session_date,
      pos.ticker.toUpperCase(),
      pos.direction,
      pos.sub_lane,
      pos.archetype ?? null,
      pos.top_flow_strike ?? null,
      pos.contract_strike ?? null,
      pos.contract_expiry ?? null,
      pos.contract_type ?? null,
      pos.contract_occ ?? null,
      pos.contract_delta ?? null,
      pos.entry_underlying_px ?? null,
      pos.thesis_invalidation_px ?? null,
      pos.target_underlying_px ?? null,
      pos.entry_premium ?? null,
      toJsonbParam(pos.entry_context ?? null),
      toJsonbParam(pos.gate_calibration_json ?? null),
      toJsonbParam(pos.feature_vector ?? null),
      toJsonbParam(pos.plan_json ?? null),
      pos.status ?? "OPEN",
  ];
  const res = db
    ? await db.query<{ id: string }>(sql, params)
    : await dbQuery<{ id: string }>(sql, params);
  return Number(res.rows[0]!.id);
}

/**
 * Latch live state on a held position. The status write is guarded by the SAME monotonic
 * ladder isMonotonicSwingStatusTransition encodes, IN THE SQL CASE (invariant #3) — two
 * writers (cron sync + live-marks lane) race here, so a JS check on a possibly-stale row
 * snapshot is not enough. Marks always land (real quote data is never dropped by the guard);
 * peak/trough + underlying MFE/MAE ratchet monotonically.
 */
export async function updateSwingLiveState(
  id: number,
  s: {
    status: string;
    mark?: number | null;
    underlyingMfe?: number | null;
    underlyingMae?: number | null;
  }
): Promise<number> {
  await ensureSchema();
  const res = await dbQuery(
    `UPDATE swing_positions SET
       status = CASE
         WHEN status IN ('CLOSED','ROLLED') THEN status                      -- terminal frozen
         WHEN status = 'TRIM' AND $2 IN ('PENDING','OPEN','HOLD') THEN status -- TRIM sticky
         WHEN status IN ('OPEN','HOLD') AND $2 = 'PENDING' THEN status        -- no regress to PENDING
         -- FINDINGS 2026-07-24 (SEV-2, fail-open guard): the CASE previously fell through to ELSE $2,
         -- writing ANY incoming status VERBATIM — including a value OFF the ladder (a CLOSE/ROLL typo
         -- or a status a future caller invents). That is fail-OPEN: garbage persists. This final arm makes
         -- the write fail-CLOSED — an unknown target keeps the current status (mirrors the pure
         -- isMonotonicSwingStatusTransition, which also rejects an unknown target). The DB CHECK constraint
         -- is the belt to this suspenders (it would reject the write outright); this keeps the mark/latch
         -- writes on the row succeeding while simply dropping the bad status.
         WHEN $2 NOT IN ('PENDING','OPEN','HOLD','TRIM','CLOSED','ROLLED') THEN status
         ELSE $2
       END,
       last_mark = COALESCE($3, last_mark),
       -- Same observation stamp as updateZeroDteLiveState — see the comment there for why a
       -- COALESCEd mark cannot, on its own, distinguish "never quoted" from "quoted at entry".
       last_mark_at = CASE WHEN $3 IS NOT NULL THEN now() ELSE last_mark_at END,
       peak_premium = CASE WHEN $3 IS NOT NULL THEN GREATEST(COALESCE(peak_premium, $3), $3) ELSE peak_premium END,
       trough_premium = CASE WHEN $3 IS NOT NULL THEN LEAST(COALESCE(trough_premium, $3), $3) ELSE trough_premium END,
       -- FINDINGS 2026-08-06 (SEV-1, unparseable statement): the ::numeric casts below are LOAD-BEARING,
       -- not cosmetic. node-pg uses the EXTENDED protocol with untyped parameters, so Postgres infers a
       -- param's type from its FIRST occurrence — and that occurrence must be a COERCION site. $3 is
       -- safe by accident: its first use is last_mark = COALESCE($3, last_mark) above, which types it
       -- numeric. $4/$5 had NO earlier use — their first appearance was the bare WHEN $4 IS NOT NULL
       -- NullTest, which coerces nothing, so parse analysis aborted with 42P08 "could not determine data
       -- type of parameter $4". The whole statement failed to PARSE, so nothing landed — including the
       -- correctly-typed last_mark/peak/trough columns above. The later COALESCE(underlying_mfe, $4) inside
       -- the same CASE arm does NOT rescue it (verified empirically on PG16). Casting at the NullTest gives
       -- the param an explicit type at first sight. RULE: a param's first occurrence in a statement must be
       -- a coercion site or carry an explicit cast — never a bare IS [NOT] NULL.
       underlying_mfe = CASE WHEN $4::numeric IS NOT NULL THEN GREATEST(COALESCE(underlying_mfe, $4), $4) ELSE underlying_mfe END,
       underlying_mae = CASE WHEN $5::numeric IS NOT NULL THEN LEAST(COALESCE(underlying_mae, $5), $5) ELSE underlying_mae END,
       updated_at = NOW()
     WHERE id = $1 AND status NOT IN ('CLOSED','ROLLED')`,
    [id, s.status, s.mark ?? null, s.underlyingMfe ?? null, s.underlyingMae ?? null]
  );
  return res.rowCount ?? 0;
}

/**
 * Freeze the multi-truth grade onto a terminal position (status becomes CLOSED unless the
 * caller passes ROLLED for a rolled leg). Guarded WHERE graded_at IS NULL so a leg is graded
 * exactly once — a re-run of the lazy grader can never re-litigate a frozen realized_pnl_pct.
 *
 * Returns the AFFECTED ROWCOUNT (0 or 1). 0 means the guarded UPDATE matched nothing — the row is
 * already graded/terminal (a grade race) — which the transactional roll (withSwingRollTx) treats as
 * an ERROR so a fresh child never commits linked to a parent this call did not actually terminate.
 * `db` runs the write on a caller-supplied transaction client instead of a fresh pool connection.
 */
export async function gradeSwingPosition(
  id: number,
  g: {
    grade_json: Record<string, unknown>;
    grade_methodology: string;
    legacy_grade?: Record<string, unknown> | null;
    realized_pnl_pct?: number | null;
    status?: "CLOSED" | "ROLLED";
    /** The same fresh mark realized_pnl_pct was frozen from — latched onto last_mark/last_mark_at
     *  in this same UPDATE so a closed row's contract.mid can never disagree with its own realized
     *  exit (FINDINGS 2026-10-17). Omitted/null leaves last_mark untouched. */
    exit_mark?: number | null;
  },
  db?: Db
): Promise<number> {
  await ensureSchema();
  const sql = `UPDATE swing_positions SET
       grade_json = $2::jsonb,
       grade_methodology = $3,
       legacy_grade = COALESCE($4::jsonb, legacy_grade),
       realized_pnl_pct = COALESCE($5, realized_pnl_pct),
       -- Ask Largo standing mandate (2026-10-07): capture whether a real scale-out trim was
       -- ENFORCED on this leg at any point before it closed. status below is immediately
       -- overwritten to CLOSED/ROLLED by this same statement, which previously discarded a sticky
       -- TRIM status permanently -- every closed position then read as "never trimmed" regardless
       -- of real history, because the play-brief adapter's trim-ladder gate (adapters.ts) only
       -- trusts a literal status === 'TRIM', which a CLOSED row can never satisfy again. In a SQL
       -- UPDATE, every expression in SET is evaluated against the row's PRE-update values, so
       -- status = 'TRIM' here reads the live status one statement before it's clobbered below --
       -- captured atomically, no separate read-then-write race. scale_out_grade was already a
       -- reserved, schema-present column for exactly this kind of frozen-at-close fact (see
       -- pinSwingScaleOutGrade above) but had zero writers; COALESCE leaves any future unrelated
       -- writer's value untouched rather than overwriting it.
       scale_out_grade = COALESCE(
         scale_out_grade,
         jsonb_build_object('trim_enforced_before_close', status = 'TRIM')
       ),
       status = CASE WHEN status = 'ROLLED' THEN 'ROLLED' ELSE $6 END,
       closed_at = COALESCE(closed_at, NOW()),
       graded_at = NOW(),
       updated_at = NOW(),
       -- FINDINGS 2026-09-11 (SEV-2, unbracketed watermarks at EXIT) — same widen-only bracket as
       -- the entry_premium fix (2026-08-06), mirrored in the pure swingGradeWatermarkBracket
       -- helper above. Applied HERE (at grade time) so a newly-CLOSED row's realized exit can
       -- never land outside the range its own card presents as "the full excursion since entry" —
       -- the one-time ensureSchema backfill only repairs rows graded before this shipped.
       peak_premium = CASE
         WHEN $5 IS NOT NULL AND entry_premium IS NOT NULL
           THEN GREATEST(COALESCE(peak_premium, entry_premium), entry_premium * (1 + $5 / 100.0))
         ELSE peak_premium
       END,
       trough_premium = CASE
         WHEN $5 IS NOT NULL AND entry_premium IS NOT NULL
           THEN LEAST(COALESCE(trough_premium, entry_premium), entry_premium * (1 + $5 / 100.0))
         ELSE trough_premium
       END,
       -- FINDINGS 2026-10-17: last_mark previously stayed frozen at whatever the prior evidence-only
       -- refresh tick latched (updateLiveState, the non-terminal path) — the terminal grade above
       -- computes realized_pnl_pct/peak/trough from a FRESH mark but never touched last_mark, so a
       -- closed position's displayed contract.mid (closed-plays.ts reads last_mark) could disagree
       -- with its own realized exit by a wide margin (observed live: >2x on one real closed INTC
       -- position). $7 is the SAME mark gradeParentFromMark used for realized_pnl_pct — latching it
       -- here makes the two agree by construction. COALESCE/CASE leave last_mark/last_mark_at
       -- untouched when $7 is omitted (a caller that didn't supply a fresh mark, e.g. a direct-call
       -- test) rather than nulling out a previously-good latched value.
       last_mark = COALESCE($7, last_mark),
       last_mark_at = CASE WHEN $7 IS NOT NULL THEN NOW() ELSE last_mark_at END
     WHERE id = $1 AND graded_at IS NULL`;
  const params = [
    id,
    toJsonbParam(g.grade_json),
    g.grade_methodology,
    toJsonbParam(g.legacy_grade ?? null),
    g.realized_pnl_pct ?? null,
    g.status ?? "CLOSED",
    g.exit_mark ?? null,
  ];
  // db-optional dual path (see setMeta's comment above): transaction client stays on its own
  // connection; the no-db common case now gets dbQuery's transient-error retry.
  const res = db ? await db.query(sql, params) : await dbQuery(sql, params);
  return res.rowCount ?? 0;
}

/**
 * FINDINGS 2026-07-24 (SEV-3, non-atomic roll): a roll is close+grade+link — insert the continuation
 * CHILD, then flip the PARENT to a terminal graded status. Done as two separate autocommit queries
 * (the prior shape) they can half-complete: the child commits, then the parent grade fails or races,
 * leaving an orphan child linked to a still-OPEN parent (or two live legs of one chain). This helper
 * runs BOTH writes on ONE pooled client inside BEGIN/COMMIT and ROLLBACKs on ANY error — all-or-nothing.
 *
 * The bound `gradeParent` reports affected rowcount and THROWS on 0 rows: a 0-row terminal flip means
 * the parent was already graded/terminal (a grade race), which must ABORT the roll (rolling back the
 * freshly-inserted child) rather than silently commit an orphan. Child-insert-before-parent-terminal
 * ordering is preserved by the caller (roll.ts); this just makes the pair atomic and race-safe.
 */
export async function withSwingRollTx<T>(
  fn: (tx: {
    insertChild: (pos: SwingPositionInsert) => Promise<number>;
    gradeParent: (
      id: number,
      g: {
        grade_json: Record<string, unknown>;
        grade_methodology: string;
        legacy_grade?: Record<string, unknown> | null;
        realized_pnl_pct?: number | null;
        status?: "CLOSED" | "ROLLED";
        exit_mark?: number | null;
      }
    ) => Promise<number>;
  }) => Promise<T>
): Promise<T> {
  await ensureSchema();
  const client = guardCheckedOutClient(await (await getPool()).connect());
  try {
    await client.query("BEGIN");
    const tx = {
      insertChild: (pos: SwingPositionInsert) => insertSwingPosition(pos, client),
      gradeParent: async (
        id: number,
        g: {
          grade_json: Record<string, unknown>;
          grade_methodology: string;
          legacy_grade?: Record<string, unknown> | null;
          realized_pnl_pct?: number | null;
          status?: "CLOSED" | "ROLLED";
          exit_mark?: number | null;
        }
      ): Promise<number> => {
        const affected = await gradeSwingPosition(id, g, client);
        if (affected === 0) {
          throw new Error(
            `swing roll: parent grade affected 0 rows (position ${id} already graded/terminal — grade race); rolling back`
          );
        }
        return affected;
      },
    };
    const result = await fn(tx);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* ignore rollback failure — surfacing the original error is what matters */
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Pin the scale-out (financial) grade first-write-wins — the exit decision that actually
 *  closed the play is frozen; a later re-grade against fresher bars must not rewrite it. */
export async function pinSwingScaleOutGrade(id: number, scaleOutGrade: Record<string, unknown>): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE swing_positions
       SET scale_out_grade = $2::jsonb, updated_at = NOW()
     WHERE id = $1 AND scale_out_grade IS NULL`,
    [id, toJsonbParam(scaleOutGrade)]
  );
}

/** Latest management event_json per open position — authoritative manage action for serving (#38). */
export async function fetchLatestSwingSnapshotEvents(
  positionIds: readonly number[],
): Promise<Map<number, Record<string, unknown>>> {
  await ensureSchema();
  if (positionIds.length === 0) return new Map();
  const res = await dbQuery<QueryResultRow>(
    `SELECT DISTINCT ON (position_id) position_id, event_json, thesis_state, running_mfe, running_mae, mark_as_of
       FROM swing_position_snapshots
      WHERE position_id = ANY($1::bigint[])
      ORDER BY position_id, created_at DESC`,
    [positionIds],
  );
  const out = new Map<number, Record<string, unknown>>();
  for (const r of res.rows) {
    const id = Number(r.position_id);
    const event: Record<string, unknown> = { ...(jsonbColumnToObject(r.event_json) ?? {}) };
    if (r.thesis_state != null) event.thesis_state = String(r.thesis_state);
    // Underlying excursion % (running_mfe/running_mae) — dedicated snapshot columns, not part of
    // event_json, so they must be selected/merged here explicitly. See HorizonPlay's own
    // `underlyingExcursion` doc comment for the full gap this closes.
    if (r.running_mfe != null) event.running_mfe = Number(r.running_mfe);
    if (r.running_mae != null) event.running_mae = Number(r.running_mae);
    // Mark timestamp — freshness evidence for live position quotes.
    if (r.mark_as_of != null) event.mark_as_of = String(r.mark_as_of);
    out.set(id, event);
  }
  return out;
}

/** Every live position (the manager/refresh loop's working set). */
export async function fetchOpenSwingPositions(): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions WHERE status NOT IN ('CLOSED','ROLLED') ORDER BY session_date DESC, id DESC`
  );
  return res.rows.map(mapSwingPositionRow);
}

/** Single position by primary key — used by swing Discord roll child BTO after active-refresh. */
export async function fetchSwingPositionById(id: number): Promise<SwingPositionRow | null> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(`SELECT * FROM swing_positions WHERE id = $1 LIMIT 1`, [id]);
  const row = res.rows[0];
  return row ? mapSwingPositionRow(row) : null;
}

// ─── swing_shadow_positions accessors (2026-08-06) — DELIBERATELY SEPARATE from swing_positions above.
// Never read by fetchOpenSwingPositions, active-refresh, budget/caps aggregation, or the member board —
// see the table's own migration comment for why. ──────────────────────────────────────────────────────

export type SwingShadowPositionInsert = {
  commit_key: string;
  session_date: string;
  ticker: string;
  direction: "long" | "short";
  sub_lane: string;
  archetype?: string | null;
  contract_strike?: number | null;
  contract_expiry?: string | null;
  contract_type?: string | null;
  contract_occ?: string | null;
  contract_delta?: number | null;
  entry_underlying_px?: number | null;
  thesis_invalidation_px?: number | null;
  target_underlying_px?: number | null;
  entry_premium?: number | null;
  /** Why this candidate was blocked from a REAL open (e.g. "budget:per_position_loss", "cap:..."). */
  blocked_by: string[];
  entry_context?: Record<string, unknown> | null;
  gate_calibration_json?: Record<string, unknown> | null;
  feature_vector?: Record<string, unknown> | null;
};

export type SwingShadowPositionRow = SwingShadowPositionInsert & {
  id: number;
  last_mark: number | null;
  /** When a real quote last landed on this row. NULL = a mark was never observed at all. */
  last_mark_at: string | null;
  peak_premium: number | null;
  trough_premium: number | null;
  realized_pnl_pct: number | null;
  status: "OPEN" | "CLOSED";
  first_seen_at: string;
  closed_at: string | null;
  graded_at: string | null;
  updated_at: string;
};

function mapSwingShadowPositionRow(row: QueryResultRow): SwingShadowPositionRow {
  return {
    id: Number(row.id),
    commit_key: String(row.commit_key),
    session_date: String(row.session_date),
    ticker: String(row.ticker),
    direction: row.direction as "long" | "short",
    sub_lane: String(row.sub_lane),
    archetype: row.archetype ?? null,
    contract_strike: row.contract_strike != null ? Number(row.contract_strike) : null,
    contract_expiry: row.contract_expiry ?? null,
    contract_type: row.contract_type ?? null,
    contract_occ: row.contract_occ ?? null,
    contract_delta: row.contract_delta != null ? Number(row.contract_delta) : null,
    entry_underlying_px: row.entry_underlying_px != null ? Number(row.entry_underlying_px) : null,
    thesis_invalidation_px: row.thesis_invalidation_px != null ? Number(row.thesis_invalidation_px) : null,
    target_underlying_px: row.target_underlying_px != null ? Number(row.target_underlying_px) : null,
    entry_premium: row.entry_premium != null ? Number(row.entry_premium) : null,
    last_mark: row.last_mark != null ? Number(row.last_mark) : null,
    last_mark_at: row.last_mark_at ? new Date(row.last_mark_at).toISOString() : null,
    peak_premium: row.peak_premium != null ? Number(row.peak_premium) : null,
    trough_premium: row.trough_premium != null ? Number(row.trough_premium) : null,
    realized_pnl_pct: row.realized_pnl_pct != null ? Number(row.realized_pnl_pct) : null,
    blocked_by: Array.isArray(row.blocked_by) ? row.blocked_by.map(String) : [],
    entry_context: row.entry_context ?? null,
    gate_calibration_json: row.gate_calibration_json ?? null,
    feature_vector: row.feature_vector ?? null,
    status: row.status as "OPEN" | "CLOSED",
    first_seen_at: String(row.first_seen_at),
    closed_at: row.closed_at ?? null,
    graded_at: row.graded_at ?? null,
    updated_at: String(row.updated_at),
  };
}

/** Insert (or idempotently re-touch) a shadow position. Upserts on commit_key — a re-running scan
 *  lands on the SAME row rather than duplicating. No real capital, no roll chain: a one-shot snapshot
 *  of "this candidate would have opened here if the risk gates had allowed it." */
export async function insertSwingShadowPosition(pos: SwingShadowPositionInsert): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ id: string }>(
    `
    INSERT INTO swing_shadow_positions (
      commit_key, session_date, ticker, direction, sub_lane, archetype, contract_strike,
      contract_expiry, contract_type, contract_occ, contract_delta, entry_underlying_px,
      thesis_invalidation_px, target_underlying_px, entry_premium, blocked_by, entry_context,
      gate_calibration_json, feature_vector, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19::jsonb,NOW()
    )
    ON CONFLICT (commit_key) DO UPDATE SET updated_at = NOW()
    RETURNING id
    `,
    [
      pos.commit_key,
      pos.session_date,
      pos.ticker.toUpperCase(),
      pos.direction,
      pos.sub_lane,
      pos.archetype ?? null,
      pos.contract_strike ?? null,
      pos.contract_expiry ?? null,
      pos.contract_type ?? null,
      pos.contract_occ ?? null,
      pos.contract_delta ?? null,
      pos.entry_underlying_px ?? null,
      pos.thesis_invalidation_px ?? null,
      pos.target_underlying_px ?? null,
      pos.entry_premium ?? null,
      pos.blocked_by,
      toJsonbParam(pos.entry_context ?? null),
      toJsonbParam(pos.gate_calibration_json ?? null),
      toJsonbParam(pos.feature_vector ?? null),
    ]
  );
  return Number(res.rows[0]!.id);
}

/** OPEN shadow positions — read-only observability (admin debug), never fed into the real book/budget. */
export async function fetchOpenSwingShadowPositions(): Promise<SwingShadowPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_shadow_positions WHERE status = 'OPEN' ORDER BY session_date DESC, id DESC`
  );
  return res.rows.map(mapSwingShadowPositionRow);
}

/** Latch mark + peak/trough on an OPEN shadow row. Returns affected rowcount (0 when already closed). */
export async function updateSwingShadowMarks(
  id: number,
  update: { mark: number; peakPremium: number; troughPremium: number },
): Promise<number> {
  await ensureSchema();
  const res = await dbQuery(
    `UPDATE swing_shadow_positions SET
       last_mark = $2,
       peak_premium = GREATEST(COALESCE(peak_premium, $2), $3),
       trough_premium = LEAST(COALESCE(trough_premium, $2), $4),
       updated_at = NOW()
     WHERE id = $1 AND status = 'OPEN'`,
    [id, update.mark, update.peakPremium, update.troughPremium],
  );
  return res.rowCount ?? 0;
}

/** Terminal close + grade for a shadow row (one-shot, no roll chain). */
export async function closeSwingShadowPosition(
  id: number,
  grade: {
    realized_pnl_pct: number;
    close_reason: string;
    close_detail: string;
  },
): Promise<number> {
  await ensureSchema();
  const res = await dbQuery(
    `UPDATE swing_shadow_positions SET
       status = 'CLOSED',
       realized_pnl_pct = $2,
       gate_calibration_json = COALESCE(gate_calibration_json, '{}'::jsonb) || jsonb_build_object(
         'shadow_close_reason', $3::text,
         'shadow_close_detail', $4::text,
         'shadow_graded_methodology', 'swing.shadow-refresh.v1'
       ),
       closed_at = NOW(),
       graded_at = NOW(),
       updated_at = NOW()
     WHERE id = $1 AND status = 'OPEN' AND graded_at IS NULL`,
    [id, grade.realized_pnl_pct, grade.close_reason, grade.close_detail],
  );
  return res.rowCount ?? 0;
}

/** Graded shadow rows — calibration harness input for gate-evidence review (Q35). */
export async function fetchGradedSwingShadowRows(limit = 5000): Promise<SwingShadowPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_shadow_positions
       WHERE graded_at IS NOT NULL AND realized_pnl_pct IS NOT NULL
       ORDER BY graded_at DESC, id DESC
       LIMIT $1`,
    [limit],
  );
  return res.rows.map(mapSwingShadowPositionRow);
}

/** Positions committed on/after a session date — the calibration harness's input. */
export async function fetchSwingPositionsRange(sinceDate: string, limit = 1000): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sinceDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions WHERE session_date >= $1::date ORDER BY session_date DESC, id DESC LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

/**
 * Terminal (CLOSED/ROLLED) legs that CLOSED on/after `sinceDate`, unbounded by how long ago the
 * position was ENTERED — the `/record` route's CLOSED-side sibling to `fetchOpenSwingPositions`'s
 * BUG FIX comment above (Ask Largo standing mandate, 2026-10-26, live repro MRNA#65): that fix
 * made "is this position currently open" a present-tense fact, independent of `days`, by unioning
 * in `fetchOpenSwingPositions()`'s unbounded rows — but "did this position close recently" was
 * left exactly as exposed as the original bug, because `fetchSwingPositionsRange`/
 * `fetchClosedSwingPositionsRange` both filter on `session_date` (ENTRY date), never `closed_at`.
 * Live-measured on prod: MRNA#65 (entered 2026-10-22, closed 2026-10-26T13:46:15Z, a real -34.47%
 * stop) was completely ABSENT from `closedDeck` under `?days=1/2/3` (whose `since` cutoff,
 * 2026-10-23..25, postdates the entry) and only appeared once `?days=5+` widened `since` back
 * past the entry date — so a member or Largo asking "what closed today" via the route's own
 * default/short-window path saw nothing, even though a real position had just stopped out.
 * Filters on `closed_at`, the column that actually answers "did this close in the window" —
 * `session_date`/`committed_at` answer a different question (when was it entered) that happens to
 * coincide for same-day round trips but diverges for anything held across sessions, which is most
 * of this product's real population (multi-day swings, not 0DTE).
 */
export async function fetchRecentlyClosedSwingPositions(sinceDate: string, limit = 500): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sinceDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions
      WHERE status IN ('CLOSED','ROLLED') AND closed_at >= $1::date
      ORDER BY closed_at DESC, id DESC
      LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

/**
 * Terminal (CLOSED/ROLLED) legs only, for the multi-truth-grade retrace (`swing/grade.ts`'s real
 * `gradeSwingPosition` — see grade-retrace.ts / the admin multi-truth-grade route). `grade_json` on
 * these rows is ALWAYS the markfreeze P&L snapshot (`gradeParentFromMark`, roll-plan.ts) — this
 * accessor exists so a caller can re-grade the SAME rows against the real 5-truth grader without a
 * status filter drifting from the one `gradeParentFromMark`/`decideRollAction` actually write.
 */
export async function fetchClosedSwingPositionsRange(sinceDate: string, limit = 500): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sinceDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions
      WHERE session_date >= $1::date AND status IN ('CLOSED','ROLLED')
      ORDER BY session_date DESC, id DESC
      LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

/**
 * Every row (any status/leg) on ONE ticker, most recent first — the ticker-scoped historical-
 * context read (Largo product contract C10; play-brief-ticker-history.ts). Deliberately unfiltered
 * on status: `record.ts`'s `selectSwingRecordRootIds` needs OPEN rows too (to know which roots to
 * SKIP as still-live, not just which to count), and rolled-leg children carry `root_position_id`
 * rather than a status of their own that would make a status filter safe here. `ticker` is indexed
 * implicitly via the existing `(ticker, ...)` access patterns elsewhere in this file (e.g. the
 * cross-session persistence query at line ~8484) — this is a small, ticker-scoped read, not a
 * table scan of the whole ledger.
 */
export async function fetchSwingPositionsByTicker(ticker: string, limit = 200): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions WHERE ticker = $1 ORDER BY session_date DESC, id DESC LIMIT $2`,
    [ticker.toUpperCase(), limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

/** Terminal-but-ungraded positions the lazy grader picks up (a leg is graded once it is
 *  CLOSED/ROLLED and its forward bars exist). Capped — grading is incremental. */
export async function fetchUngradedSwingPositions(limit = 25): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions
      WHERE graded_at IS NULL AND status IN ('CLOSED','ROLLED')
      ORDER BY session_date ASC, id ASC
      LIMIT $1`,
    [limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

/** The full roll chain for a root, oldest→newest by roll_seq (invariant #1). Accepts the
 *  root id: matches the root row itself (id = root, root_position_id NULL) OR any child
 *  (root_position_id = root). Each leg keeps its own frozen grade — the composite is
 *  assembled by the record layer (PR-14), never by netting rows here. */
export async function fetchSwingPositionChain(rootPositionId: number): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions
      WHERE id = $1 OR root_position_id = $1
      ORDER BY roll_seq ASC, id ASC`,
    [rootPositionId]
  );
  return res.rows.map(mapSwingPositionRow);
}

/** Graded positions carrying a pinned feature vector — the feature store's read row. Only
 *  rows that are both graded and feature-bearing are evidence; anything else stays in the DB. */
export async function fetchGradedSwingFeatureRows(limit = 5000): Promise<SwingPositionRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_positions
      WHERE graded_at IS NOT NULL AND feature_vector IS NOT NULL
      ORDER BY session_date DESC, id DESC
      LIMIT $1`,
    [limit]
  );
  return res.rows.map(mapSwingPositionRow);
}

export type SwingExposureRow = {
  ticker: string;
  direction: "long" | "short";
  open_positions: number;
  total_entry_premium: number | null;
};

/** Aggregate open exposure per (ticker, direction) — the allocation overlap check's live
 *  read (how much premium is already committed to a name/side). */
export async function fetchOpenSwingExposure(): Promise<SwingExposureRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT ticker, direction,
            COUNT(*)::int AS open_positions,
            SUM(entry_premium) AS total_entry_premium
       FROM swing_positions
      WHERE status NOT IN ('CLOSED','ROLLED')
      GROUP BY ticker, direction
      ORDER BY ticker ASC, direction ASC`
  );
  return res.rows.map((r) => ({
    ticker: String(r.ticker),
    direction: r.direction === "short" ? "short" : "long",
    open_positions: Number(r.open_positions) || 0,
    total_entry_premium: r.total_entry_premium != null ? Number(r.total_entry_premium) : null,
  }));
}

// ─── swing_position_snapshots accessors ───────────────────────────────────────

export type SwingSnapshotInsert = {
  position_id: number;
  snapshot_kind: string;
  dte_remaining?: number | null;
  underlying_px?: number | null;
  option_mark?: number | null;
  mark_as_of?: string | null;
  running_mfe?: number | null;
  running_mae?: number | null;
  thesis_state?: string | null;
  feature_vector?: Record<string, unknown> | null;
  event_json?: Record<string, unknown> | null;
};

/** Append one snapshot to a position's longitudinal series. NEVER an upsert — each tick is
 *  a distinct observation of the path, so history is preserved. Returns the snapshot id. */
export async function insertSwingSnapshot(s: SwingSnapshotInsert): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ id: string }>(
    `INSERT INTO swing_position_snapshots (
       position_id, snapshot_kind, dte_remaining, underlying_px, option_mark, mark_as_of,
       running_mfe, running_mae, thesis_state, feature_vector, event_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)
     RETURNING id`,
    [
      s.position_id,
      s.snapshot_kind,
      s.dte_remaining ?? null,
      s.underlying_px ?? null,
      s.option_mark ?? null,
      s.mark_as_of ?? null,
      s.running_mfe ?? null,
      s.running_mae ?? null,
      s.thesis_state ?? null,
      toJsonbParam(s.feature_vector ?? null),
      toJsonbParam(s.event_json ?? null),
    ]
  );
  return Number(res.rows[0]!.id);
}

/** A position's snapshot series, oldest→newest (the grader/trajectory walk order). */
export async function fetchSwingSnapshots(positionId: number, limit = 2000): Promise<SwingSnapshotRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_position_snapshots WHERE position_id = $1 ORDER BY created_at ASC, id ASC LIMIT $2`,
    [positionId, limit]
  );
  return res.rows.map(mapSwingSnapshotRow);
}

// ─── swing_candidate_accumulation accessors ───────────────────────────────────

/**
 * Accrete one observation of a candidate for (ticker, direction, archetype). distinct_session_days only
 * increments when the incoming session day is STRICTLY NEWER than the last one recorded (genuine
 * forward progress), and last_session_day is pinned to GREATEST(existing, incoming) — so an
 * out-of-order or replayed scan (an older day) neither double-counts nor rewinds the high-water
 * mark, keeping the persistence gate ("seen across ≥2 sessions") honest. phases_seen accumulates a
 * deduped set of the discovery phases the name showed up in; signal_kinds accumulates the deduped set of
 * SCREEN provenances (FLOW / STRUCTURE / CATALYST) — the independent-signal set corroboration counts.
 * Never re-stamps first_seen_at. Archetype is part of the conflict key so a thesis flip does not
 * inherit another archetype's session count.
 */
export async function upsertSwingAccum(a: {
  ticker: string;
  direction: "long" | "short";
  /** Classified archetype or `UNCLASSIFIED` (live-flow / unknown). Normalized uppercased. */
  archetype: string;
  session_day: string;
  phase: string;
  /** Screen provenance (FLOW / STRUCTURE / CATALYST). Deduped-unioned into signal_kinds for corroboration.
   *  Optional/empty for legacy callers — an empty set simply adds no corroboration (never a phantom kind). */
  signal_kinds?: string[];
}): Promise<void> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(a.session_day);
  if (!normalized) return;
  const signalKinds = Array.isArray(a.signal_kinds)
    ? [...new Set(a.signal_kinds.map((k) => String(k)).filter((k) => k.length > 0))]
    : [];
  const archetype =
    a.archetype && String(a.archetype).trim().length > 0
      ? String(a.archetype).trim().toUpperCase()
      : "UNCLASSIFIED";
  await dbQuery(
    `INSERT INTO swing_candidate_accumulation (
       ticker, direction, archetype, observation_count, distinct_session_days, last_session_day,
       phases_seen, signal_kinds, last_session_signal_kinds, first_seen_at, last_seen_at
     ) VALUES ($1,$2,$3,1,1,$4::date,$5::jsonb,$6::jsonb,$6::jsonb,NOW(),NOW())
     ON CONFLICT (ticker, direction, archetype) DO UPDATE SET
       observation_count = swing_candidate_accumulation.observation_count + 1,
       -- FINDINGS 2026-07-24 (SEV-3, distinct_session_days miscount): the prior guard used IS DISTINCT
       -- FROM, which increments on ANY day *change* — including an OUT-OF-ORDER arrival (a re-run or a
       -- backfill delivering an OLDER session day than last_session_day). That both double-counted the
       -- persistence gate AND rewound last_session_day to the older day (= EXCLUDED...), so the next
       -- in-order scan would count the same forward day AGAIN. Fix: increment ONLY on a STRICTLY-NEWER
       -- day (monotonic forward progress = a genuinely new session), and pin last_session_day to the
       -- GREATEST so an out-of-order day neither increments nor rewinds. (IS NULL guard: a legacy row with
       -- a null last_session_day still counts its first dated observation as one distinct day.)
       distinct_session_days = swing_candidate_accumulation.distinct_session_days
         + (CASE WHEN swing_candidate_accumulation.last_session_day IS NULL
                   OR EXCLUDED.last_session_day > swing_candidate_accumulation.last_session_day
                 THEN 1 ELSE 0 END),
       last_session_day = GREATEST(swing_candidate_accumulation.last_session_day, EXCLUDED.last_session_day),
       -- Deduped union of phases seen (cadence provenance).
       phases_seen = (
         SELECT COALESCE(jsonb_agg(DISTINCT e), '[]'::jsonb)
         FROM jsonb_array_elements(swing_candidate_accumulation.phases_seen || EXCLUDED.phases_seen) AS e
       ),
       -- Deduped union of signal KINDS (screen provenance) — lifetime provenance set.
       signal_kinds = (
         SELECT COALESCE(jsonb_agg(DISTINCT e), '[]'::jsonb)
         FROM jsonb_array_elements(swing_candidate_accumulation.signal_kinds || EXCLUDED.signal_kinds) AS e
       ),
       -- Session-scoped corroboration: reset on a strictly-newer session day; union within the same day;
       -- leave unchanged on an out-of-order older day (same monotonic rule as distinct_session_days).
       last_session_signal_kinds = CASE
         WHEN swing_candidate_accumulation.last_session_day IS NULL
           OR EXCLUDED.last_session_day > swing_candidate_accumulation.last_session_day
         THEN EXCLUDED.signal_kinds
         WHEN EXCLUDED.last_session_day = swing_candidate_accumulation.last_session_day
         THEN (
           SELECT COALESCE(jsonb_agg(DISTINCT e), '[]'::jsonb)
           FROM jsonb_array_elements(
             swing_candidate_accumulation.last_session_signal_kinds || EXCLUDED.signal_kinds
           ) AS e
         )
         ELSE swing_candidate_accumulation.last_session_signal_kinds
       END,
       last_seen_at = NOW()`,
    [a.ticker.toUpperCase(), a.direction, archetype, normalized, JSON.stringify([a.phase]), JSON.stringify(signalKinds)]
  );
}

/** Candidates still accumulating (not yet promoted), most-recent first. `minSessionDays`
 *  filters to those that have cleared the cross-session persistence bar. */
export async function fetchAccumulating(minSessionDays = 1, limit = 500): Promise<SwingAccumRow[]> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_candidate_accumulation
      WHERE promoted_position_id IS NULL AND distinct_session_days >= $1
      ORDER BY last_seen_at DESC
      LIMIT $2`,
    [minSessionDays, limit]
  );
  return res.rows.map(mapSwingAccumRow);
}

/**
 * Every accumulation row (promoted AND still-pending) first seen on or after `sinceDate` —
 * unlike `fetchAccumulating`, which drops any row with `promoted_position_id` set. A recall
 * study of the persistence gate needs BOTH cohorts to compare: candidates that cleared the bar
 * (promoted, or distinct_session_days >= MIN_PERSISTENCE_SESSIONS) against ones still stuck on
 * a single sighting, so dropping the promoted half would silently exclude the gate's own
 * "worked as intended" cases from the comparison. Read-only, admin-export use only.
 */
export async function fetchSwingAccumulationExport(
  sinceDate: string,
  limit = 2000
): Promise<SwingAccumRow[]> {
  await ensureSchema();
  const normalized = normalizeIsoDateInput(sinceDate);
  if (!normalized) return [];
  const res = await dbQuery<QueryResultRow>(
    `SELECT * FROM swing_candidate_accumulation
      WHERE first_seen_at >= $1::date
      ORDER BY first_seen_at DESC
      LIMIT $2`,
    [normalized, limit]
  );
  return res.rows.map(mapSwingAccumRow);
}

/** Link an accumulation row to the position it promoted into (stops further accretion counting
 *  as a fresh candidate). Requires the thesis archetype so a sibling thesis on the same name+side
 *  is not falsely retired. */
export async function markAccumPromoted(
  ticker: string,
  direction: "long" | "short",
  positionId: number,
  archetype: string = "UNCLASSIFIED",
): Promise<void> {
  await ensureSchema();
  const arch =
    archetype && String(archetype).trim().length > 0
      ? String(archetype).trim().toUpperCase()
      : "UNCLASSIFIED";
  await dbQuery(
    `UPDATE swing_candidate_accumulation
       SET promoted_position_id = $3, last_seen_at = NOW()
     WHERE ticker = $1 AND direction = $2 AND archetype = $4`,
    [ticker.toUpperCase(), direction, positionId, arch]
  );
}

/** Fade candidates that stopped showing up: delete unpromoted rows not seen since `beforeIso`.
 *  Returns the number faded. Promoted rows are never touched (they belong to a live position). */
export async function fadeStaleAccum(beforeIso: string): Promise<number> {
  await ensureSchema();
  const cutoff = parseTimestamptz(beforeIso);
  if (!cutoff) return 0;
  const res = await dbQuery(
    `DELETE FROM swing_candidate_accumulation
      WHERE promoted_position_id IS NULL AND last_seen_at < $1::timestamptz`,
    [cutoff]
  );
  return res.rowCount ?? 0;
}

export type BieKnowledgeRow = {
  id: number;
  kind: string;
  source: string;
  chunk: string;
  embedding: number[] | null;
  created_at: string;
};

/** Insert knowledge chunks, skipping ones already stored (hash-deduped). */
export async function insertBieKnowledge(
  rows: Array<{ kind: string; source: string; chunk: string; chunk_hash: string; embedding: number[] | null }>
): Promise<number> {
  if (rows.length === 0) return 0;
  await ensureSchema();
  let inserted = 0;
  for (const r of rows) {
    const res = await dbQuery(
      `INSERT INTO bie_knowledge (kind, source, chunk, chunk_hash, embedding)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (chunk_hash) DO NOTHING`,
      [r.kind, r.source, r.chunk.slice(0, 6000), r.chunk_hash, r.embedding != null ? JSON.stringify(r.embedding) : null]
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

/** Which of these chunk hashes already exist, and whether each already carries
 *  an embedding — lets ingestion embed ONLY new content (dedup) while still
 *  BACKFILLING chunks that were stored cold before the embeddings key existed. */
export async function fetchExistingBieHashes(hashes: string[]): Promise<Map<string, boolean>> {
  if (hashes.length === 0) return new Map();
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT chunk_hash, (embedding IS NOT NULL) AS embedded FROM bie_knowledge WHERE chunk_hash = ANY($1)`,
    [hashes]
  );
  return new Map(res.rows.map((r) => [String(r.chunk_hash), Boolean(r.embedded)]));
}

/** Backfill embeddings onto chunks stored cold. The `embedding IS NULL` guard
 *  makes this idempotent and race-safe — a chunk embedded elsewhere wins. */
export async function updateBieKnowledgeEmbeddings(
  rows: Array<{ chunk_hash: string; embedding: number[] }>
): Promise<number> {
  if (rows.length === 0) return 0;
  await ensureSchema();
  let updated = 0;
  for (const r of rows) {
    const res = await dbQuery(
      `UPDATE bie_knowledge SET embedding = $2 WHERE chunk_hash = $1 AND embedding IS NULL`,
      [r.chunk_hash, JSON.stringify(r.embedding)]
    );
    updated += res.rowCount ?? 0;
  }
  return updated;
}

/** Recent knowledge rows (optionally by kind) — ranking happens in the caller. */
export async function fetchBieKnowledge(opts?: { kind?: string; limit?: number }): Promise<BieKnowledgeRow[]> {
  await ensureSchema();
  const limit = Math.min(opts?.limit ?? 400, 1000);
  const res = opts?.kind
    ? await dbQuery<QueryResultRow>(
        `SELECT id, kind, source, chunk, embedding, created_at FROM bie_knowledge WHERE kind = $1 ORDER BY created_at DESC LIMIT $2`,
        [opts.kind, limit]
      )
    : await dbQuery<QueryResultRow>(
        `SELECT id, kind, source, chunk, embedding, created_at FROM bie_knowledge ORDER BY created_at DESC LIMIT $1`,
        [limit]
      );
  return res.rows.map((r) => ({
    id: Number(r.id),
    kind: String(r.kind),
    source: String(r.source),
    chunk: String(r.chunk),
    embedding: Array.isArray(r.embedding) ? (r.embedding as number[]).map(Number) : null,
    created_at: isoTimestampString(r.created_at)!,
  }));
}

/** Corpus size + embedded coverage by kind — the admin panel's readout of how
 *  much the engine knows and how much of it is retrievable (embedded). */
export async function fetchBieKnowledgeStats(): Promise<{
  total: number;
  embedded: number;
  by_kind: Array<{ kind: string; total: number; embedded: number }>;
  newest_at: string | null;
}> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT kind, COUNT(*)::int AS total, COUNT(embedding)::int AS embedded, MAX(created_at) AS newest_at
     FROM bie_knowledge GROUP BY kind ORDER BY kind`
  );
  const byKind = res.rows.map((r) => ({
    kind: String(r.kind),
    total: Number(r.total) || 0,
    embedded: Number(r.embedded) || 0,
  }));
  const newest = res.rows
    .map((r) => isoTimestampString(r.newest_at))
    .filter((s): s is string => s != null)
    .sort()
    .at(-1);
  return {
    total: byKind.reduce((s, k) => s + k.total, 0),
    embedded: byKind.reduce((s, k) => s + k.embedded, 0),
    by_kind: byKind,
    newest_at: newest ?? null,
  };
}

/** Aggregates for the daily BIE self-eval report. */
export async function fetchBieInteractionStats(sinceHours = 24): Promise<{
  total: number;
  routed: number;
  claude: number;
  avg_claims_total: number | null;
  avg_claims_verified: number | null;
  avg_latency_router_ms: number | null;
  avg_latency_claude_ms: number | null;
}> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE answer_source = 'bie-router')::int AS routed,
       COUNT(*) FILTER (WHERE answer_source = 'claude')::int AS claude,
       AVG(claims_total) FILTER (WHERE answer_source = 'claude') AS avg_claims_total,
       AVG(claims_verified) FILTER (WHERE answer_source = 'claude') AS avg_claims_verified,
       AVG(latency_ms) FILTER (WHERE answer_source = 'bie-router') AS avg_latency_router_ms,
       AVG(latency_ms) FILTER (WHERE answer_source = 'claude') AS avg_latency_claude_ms
     FROM bie_interactions
     WHERE created_at >= NOW() - ($1 || ' hours')::interval`,
    [sinceHours]
  );
  const r = res.rows[0] ?? {};
  const num = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : null);
  return {
    total: Number(r.total) || 0,
    routed: Number(r.routed) || 0,
    claude: Number(r.claude) || 0,
    avg_claims_total: num(r.avg_claims_total),
    avg_claims_verified: num(r.avg_claims_verified),
    avg_latency_router_ms: num(r.avg_latency_router_ms),
    avg_latency_claude_ms: num(r.avg_latency_claude_ms),
  };
}

/** BIE learning substrate — best-effort telemetry write, never blocks an answer.
 *  `tools_used`/`intent_bucket` (task #103) are additive groundwork for #112 (routing
 *  Largo turns through BIE's self-eval loop) — they capture what ACTUALLY happened on
 *  a turn (the real tool names invoked, and the router's decided bucket: an intent name
 *  for a deterministic route, or "claude_fallback" — see bieIntentBucket() in
 *  bie/router.ts) alongside the pre-existing question/intent/answer_source columns,
 *  which are untouched. */
export async function insertBieInteraction(row: {
  user_id: string | null;
  question: string;
  intent: string | null;
  answer_source: string;
  claims_total: number | null;
  claims_verified: number | null;
  latency_ms: number | null;
  tools_used: string[];
  intent_bucket: string;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `INSERT INTO bie_interactions
       (user_id, question, intent, answer_source, claims_total, claims_verified, latency_ms, tools_used, intent_bucket)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
    [
      row.user_id,
      row.question.slice(0, 2000),
      row.intent,
      row.answer_source,
      row.claims_total,
      row.claims_verified,
      row.latency_ms,
      toJsonbParam(row.tools_used),
      row.intent_bucket,
    ]
  );
}

/** Task #112 — the raw rows BIE's calibration harness needs to score "how good are
 *  Largo's answers specifically when SPX Slayer's own tools were involved"
 *  (src/lib/bie/calibration.ts's computeSpxToolCallCalibration). Cohort membership
 *  is a UNION of two conditions, filtered here at the SQL layer rather than
 *  fetch-then-filter-in-JS like fetchZeroDteSetupLogRange/fetchClosedPlayOutcomes:
 *  bie_interactions is one row per Largo QUESTION (much higher volume than the
 *  admission-gated setup-log / closed-play-outcome tables those functions read),
 *  so pulling the whole rolling window client-side just to throw most of it away
 *  in JS would be wasteful.
 *    1. `tools_used` overlaps `spxEngineToolNames` (jsonb `?|`) — the Claude
 *       tool-calling path dispatched one of SPX Slayer's own engine-state tools.
 *    2. `intent_bucket = 'spx_structure'` — the deterministic BIE router answered
 *       via composeBieAnswer's composeSpxStructure(), which internally calls
 *       runLargoTool("get_spx_structure", {}) — the SAME engine read condition 1
 *       is trying to detect — but logBie() always records the router path's
 *       tools_used as the single sentinel ["blackout_intelligence"], never the
 *       real tool name (see largo-terminal.ts's tryBieRoute call sites). Without
 *       this OR, the cohort could never contain a single router-matched row by
 *       construction, which would make "how often do SPX-engine questions land on
 *       the deterministic router vs. Claude fallback" — the very ratio task #112
 *       asks this harness to track — read a permanent, meaningless 0%. */
export async function fetchSpxToolCallingBieInteractions(
  sinceDate: string,
  spxEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND (tools_used ?| $2::text[] OR intent_bucket = 'spx_structure')
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, spxEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** Task #133 — the HELIX analogue of fetchSpxToolCallingBieInteractions above: the
 *  raw rows BIE's calibration harness needs to score "how good are Largo's answers
 *  specifically when HELIX's own tape/anomaly-detector state was involved"
 *  (src/lib/bie/calibration.ts's computeHelixToolCallCalibration). Same SQL-layer
 *  filtering rationale (bie_interactions is one row per Largo QUESTION, much
 *  higher volume than fetch-then-filter-in-JS tables like zerodte_setup_log), but
 *  DELIBERATELY WITHOUT an `intent_bucket = '...'` OR-clause — unlike SPX Slayer's
 *  fetcher above, this is not an oversight. Investigated src/lib/bie/router.ts's
 *  classifyBieIntent() directly: it recognizes exactly four intents
 *  (zerodte_plays, ticker_play_state, spx_structure, market_context) and NONE of
 *  them route a HELIX/flow question deterministically — there is no
 *  composeBieAnswer branch that reads the flow tape or the anomaly near-miss log
 *  the way composeSpxStructure reads SPX Slayer's engine state. So there is no
 *  intent_bucket value a router-matched HELIX turn could ever carry, and adding a
 *  clause like `OR intent_bucket = 'flow_analysis'` would be fabricating a match
 *  condition for a code path that does not exist. A pure tools_used check is the
 *  complete and correct membership test for this cohort today; if a future task
 *  adds a deterministic HELIX router intent, this fetcher (and
 *  computeHelixToolCallCalibration's router_matched_n, which will legitimately
 *  read 0 until then) should gain the analogous OR-clause at that time. */
export async function fetchHelixToolCallingBieInteractions(
  sinceDate: string,
  helixEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND tools_used ?| $2::text[]
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, helixEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** Task #137 — the raw rows BIE's calibration harness needs to score "how good are
 *  Largo's answers specifically when BlackOut Thermal's own GEX/positioning tools
 *  were involved" (src/lib/bie/calibration.ts's computeThermalToolCallCalibration).
 *  Same SQL-layer-filter rationale as fetchSpxToolCallingBieInteractions above
 *  (bie_interactions is one row per Largo QUESTION — much higher volume than the
 *  admission-gated setup-log/closed-play-outcome tables — so filtering here beats
 *  pulling the whole rolling window client-side just to throw most of it away).
 *
 *  DELIBERATE ASYMMETRY vs. fetchSpxToolCallingBieInteractions: this is a PLAIN
 *  `tools_used ?|` membership test, with NO `OR intent_bucket = '...'` clause.
 *  The SPX version needs that OR because BIE's deterministic router has a
 *  `spx_structure` intent that answers via the exact same engine read a
 *  Claude-tool-calling turn would make, but always logs the ["blackout_intelligence"]
 *  sentinel instead of the real tool name (see that function's doc comment). BIE's
 *  router (src/lib/bie/router.ts's classifyBieIntent) has NO intent at all for
 *  Thermal/GEX-positioning questions — only zerodte_plays/ticker_play_state/
 *  spx_structure/market_context exist — so there is no router path to reroute
 *  around and nothing to OR in. Every Thermal-engine-tool turn in bie_interactions
 *  necessarily went through Claude's tool-calling loop and recorded the real tool
 *  name, so a pure tools_used check already sees the complete cohort. */
export async function fetchThermalToolCallingBieInteractions(
  sinceDate: string,
  thermalEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND tools_used ?| $2::text[]
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, thermalEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** Task #144 — the Night Hawk analogue of fetchSpxToolCallingBieInteractions
 *  above: raw bie_interactions rows for "how good are Largo's answers
 *  specifically when Night Hawk's own tools were involved" (src/lib/bie/
 *  calibration.ts's computeNighthawkToolCallCalibration).
 *
 *  Deliberately ASYMMETRIC vs. the SPX version above: membership here is
 *  tools_used-ONLY — there is no `OR intent_bucket = '...'` clause. That's not
 *  an oversight: classifyBieIntent (bie/router.ts) recognizes exactly 4
 *  deterministic intents (zerodte_plays, ticker_play_state, spx_structure,
 *  market_context) and NONE of them route Night Hawk questions — there is no
 *  router path that ever answers a Night Hawk question deterministically.
 *  NIGHTHAWK_RE (largo/intent-keywords.ts) looks similar in spirit to the
 *  SPX_STRUCTURE_RE the router uses, but it does a completely different job:
 *  it only decides which TOOL BUNDLE Largo has on hand for a question
 *  (getToolsForIntent, tool-defs.ts) — it never feeds classifyBieIntent's
 *  answer path, so it can never produce a bie_interactions row whose
 *  intent_bucket is anything Night-Hawk-flavored. Adding a fake OR-clause here
 *  would just always evaluate false — dead SQL dressed up as a UNION, exactly
 *  the kind of thing a future reader might "fix" by fabricating a match. If a
 *  future task ever adds a real deterministic Night Hawk router intent, THIS
 *  is the query (and computeNighthawkToolCallCalibration's cohort test below)
 *  that should grow the matching OR-clause. */
export async function fetchNighthawkToolCallingBieInteractions(
  sinceDate: string,
  nighthawkEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND tools_used ?| $2::text[]
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, nighthawkEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** Task #149 — the analogous raw-rows fetch for BIE's calibration harness to score
 *  "how good are Largo's answers specifically when 0DTE Command's own tools were
 *  involved" (src/lib/bie/calibration.ts's computeZeroDteToolCallCalibration).
 *  Direct copy of fetchSpxToolCallingBieInteractions's shape/SQL above — same
 *  SQL-layer cohort filter for the same reason (bie_interactions is one row per
 *  Largo QUESTION, much higher volume than the admission-gated setup-log table),
 *  same UNION-of-conditions membership test:
 *    1. `tools_used` overlaps `zeroDteEngineToolNames` (jsonb `?|`) — the Claude
 *       tool-calling path dispatched get_zerodte_plays or get_zerodte_rejections.
 *    2. `intent_bucket = 'zerodte_plays'` — the deterministic BIE router answered
 *       via composeBieAnswer's 0DTE-plays composer, which internally reads the
 *       SAME zerodte_setup_log state condition 1 is trying to detect — but
 *       logBie() always records the router path's tools_used as the single
 *       sentinel ["blackout_intelligence"], never the real tool name (see
 *       largo-terminal.ts's tryBieRoute call sites, same as the SPX path above).
 *       Without this OR, the cohort could never contain a single router-matched
 *       row by construction, which would make "how often do 0DTE-board questions
 *       land on the deterministic router vs. Claude fallback" read a permanent,
 *       meaningless 0% — the exact same failure mode task #112 documented for
 *       SPX Slayer's own spx_structure intent.
 *    3. `intent_bucket = 'ticker_play_state'` — task #162 fix: this condition was
 *       MISSING until this commit, and its absence was a genuine undercounting
 *       bug, not a deliberate scope narrowing like the sibling products'
 *       tools_used-only cohorts. composeTickerPlayState (src/lib/bie/composers.ts)
 *       answers "how's the NVDA play" questions by calling the EXACT SAME
 *       zeroDtePlaysForLargo() board read as condition 2's composeZeroDtePlays,
 *       just pre-filtered to one ticker — genuinely 0DTE Command engine state,
 *       not a different product or an ambiguous cross-product tool. But
 *       router.ts's classifyBieIntent logs this turn's intent_bucket as the
 *       distinct value "ticker_play_state" (not "zerodte_plays"), and logBie()
 *       still records tools_used as the ["blackout_intelligence"] sentinel on
 *       this path too — so before this fix, neither condition 1 nor condition 2
 *       matched a ticker_play_state row. Every router-matched per-ticker
 *       0DTE-board turn was silently invisible to this cohort, undercounting
 *       n/router_matched_n by the same mechanism condition 2's comment already
 *       warns about, just one intent_bucket value further than this function's
 *       author accounted for. */
export async function fetchZeroDteToolCallingBieInteractions(
  sinceDate: string,
  zeroDteEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND (tools_used ?| $2::text[] OR intent_bucket = 'zerodte_plays' OR intent_bucket = 'ticker_play_state')
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, zeroDteEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

/** Task #161 — the raw rows BIE's calibration harness needs to score "how good are
 *  Largo's answers specifically when market_context's own state was involved"
 *  (src/lib/bie/calibration.ts's computeMarketContextToolCallCalibration). Direct
 *  copy of fetchSpxToolCallingBieInteractions's/fetchZeroDteToolCallingBieInteractions's
 *  shape/SQL above — same SQL-layer cohort filter for the same reason
 *  (bie_interactions is one row per Largo QUESTION, much higher volume than the
 *  admission-gated setup-log/closed-play-outcome tables), same UNION-of-two-
 *  conditions membership test:
 *    1. `tools_used` overlaps `marketEngineToolNames` (jsonb `?|`) — the Claude
 *       tool-calling path dispatched get_market_context directly.
 *    2. `intent_bucket = 'market_context'` — the deterministic BIE router answered
 *       via composeBieAnswer's composeMarketContext(), which internally calls
 *       runLargoTool("get_market_context", {}) — the SAME engine read condition 1
 *       is trying to detect — but logBie() always records the router path's
 *       tools_used as the single sentinel ["blackout_intelligence"], never the
 *       real tool name (see largo-terminal.ts's tryBieRoute call sites, same as
 *       the SPX/0DTE paths above). Without this OR, the cohort could never contain
 *       a single router-matched row by construction, which would make "how often
 *       do market-context questions land on the deterministic router vs. Claude
 *       fallback" read a permanent, meaningless 0% — the exact same failure mode
 *       task #112 documented for SPX Slayer's own spx_structure intent. */
export async function fetchMarketContextToolCallingBieInteractions(
  sinceDate: string,
  marketEngineToolNames: string[],
  limit = 3000
): Promise<
  Array<{
    tools_used: string[];
    intent_bucket: string | null;
    answer_source: string;
    claims_total: number | null;
    claims_verified: number | null;
    latency_ms: number | null;
    created_at: string;
  }>
> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `SELECT tools_used, intent_bucket, answer_source, claims_total, claims_verified, latency_ms, created_at
     FROM bie_interactions
     WHERE created_at >= $1::date
       AND (tools_used ?| $2::text[] OR intent_bucket = 'market_context')
     ORDER BY created_at DESC
     LIMIT $3`,
    [sinceDate, marketEngineToolNames, limit]
  );
  return res.rows.map((r) => ({
    tools_used: Array.isArray(r.tools_used) ? (r.tools_used as string[]) : [],
    intent_bucket: r.intent_bucket != null ? String(r.intent_bucket) : null,
    answer_source: String(r.answer_source),
    claims_total: r.claims_total != null ? Number(r.claims_total) : null,
    claims_verified: r.claims_verified != null ? Number(r.claims_verified) : null,
    latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export async function updateZeroDtePlanOutcome(
  sessionDate: string,
  ticker: string,
  grade: { plan_outcome: string; plan_pnl_pct: number | null }
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE zerodte_setup_log SET plan_outcome = $3, plan_pnl_pct = $4
     WHERE session_date = $1::date AND ticker = $2`,
    [sessionDate, ticker.toUpperCase(), grade.plan_outcome, grade.plan_pnl_pct]
  );
}

/**
 * WS-10 — stamp the CONSERVATIVE EXECUTABLE grade (bid/ask lane) alongside the mid grade,
 * as an ADDITIVE `executable` key merged into the row's existing entry_context (same
 * no-migration JSONB-merge pattern as stampZeroDteExitContext). This is the OFFICIAL P&L
 * calibration and the public record read (officialPlanPnlPct, record.ts), falling back to
 * the mid `plan_pnl_pct` column only for legacy rows graded before WS-10 (no `executable`
 * key). FIRST-WRITE-WINS: the grade is idempotent and pinned once — the WHERE guard keeps a
 * racing replica from rewriting it. Mid stays in plan_pnl_pct (monitoring/comparison).
 */
export async function stampZeroDteExecutableGrade(
  sessionDate: string,
  ticker: string,
  executable: Record<string, unknown>
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `UPDATE zerodte_setup_log
     SET entry_context = COALESCE(entry_context, '{}'::jsonb) || jsonb_build_object('executable', $3::jsonb)
     WHERE session_date = $1::date AND ticker = $2 AND (entry_context -> 'executable') IS NULL`,
    [sessionDate, ticker.toUpperCase(), JSON.stringify(executable)]
  );
}

export async function fetchLatestPlayableNighthawkEdition(): Promise<NighthawkEditionRow | null> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT edition_for, session_date, published_at,
           recap_headline, recap_summary, market_recap, plays, meta
    FROM nighthawk_editions
    WHERE jsonb_typeof(COALESCE(plays, '[]'::jsonb)) = 'array'
      AND jsonb_array_length(COALESCE(plays, '[]'::jsonb)) > 0
    ORDER BY edition_for DESC
    LIMIT 1
    `
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    edition_for: isoDateString(r.edition_for),
    session_date: isoDateString(r.session_date),
    published_at: isoTimestampString(r.published_at)!,
    recap_headline: r.recap_headline != null ? String(r.recap_headline) : null,
    recap_summary: r.recap_summary != null ? String(r.recap_summary) : null,
    market_recap: (r.market_recap as Record<string, unknown>) ?? {},
    plays: Array.isArray(r.plays) ? r.plays : [],
    meta: (r.meta as Record<string, unknown>) ?? {},
  };
}

export async function cacheNighthawkPlayExplanation(
  editionFor: string,
  ticker: string,
  explanation: string
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE nighthawk_editions
    SET meta = jsonb_set(
      COALESCE(meta, '{}'::jsonb),
      ARRAY['play_explanations', $2],
      to_jsonb($3::text),
      true
    )
    WHERE edition_for = $1::date
    `,
    [editionFor, ticker.toUpperCase(), explanation]
  );
}

export async function fetchTickerFlowDailyNet(
  ticker: string,
  lookbackDays = 10
): Promise<Array<{ day: string; net: number; call: number; put: number }>> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT
      (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date AS day,
      COALESCE(SUM(CASE WHEN LOWER(option_type) LIKE 'c%' THEN COALESCE(total_premium, 0) ELSE 0 END), 0) AS call_prem,
      COALESCE(SUM(CASE WHEN LOWER(option_type) LIKE 'p%' THEN COALESCE(total_premium, 0) ELSE 0 END), 0) AS put_prem
    FROM flow_alerts
    WHERE ticker = $1
      AND COALESCE(created_at, inserted_at) >= (NOW() AT TIME ZONE 'America/New_York')::date - ($2::int || ' days')::interval
    GROUP BY 1
    ORDER BY day DESC
    `,
    [ticker.toUpperCase(), lookbackDays]
  );
  return res.rows.map((row) => {
    const call = Number(row.call_prem ?? 0);
    const put = Number(row.put_prem ?? 0);
    return {
      day: isoDateString(row.day),
      call,
      put,
      net: call - put,
    };
  });
}

/** Trailing average daily total premium per ticker (excludes today). */
export async function fetchTickersAvgDailyPremium(
  tickers: string[],
  lookbackDays = 30
): Promise<Record<string, number>> {
  if (!tickers.length) return {};
  await ensureSchema();
  const syms = Array.from(new Set(tickers.map((t) => t.toUpperCase())));
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT ticker,
           COALESCE(AVG(daily_prem), 0) AS avg_premium
    FROM (
      SELECT ticker,
             (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date AS day,
             SUM(COALESCE(total_premium, 0)) AS daily_prem
      FROM flow_alerts
      WHERE ticker = ANY($1::text[])
        AND COALESCE(created_at, inserted_at) >= (NOW() AT TIME ZONE 'America/New_York')::date - ($2::int || ' days')::interval
        AND (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date < (NOW() AT TIME ZONE 'America/New_York')::date
      GROUP BY ticker, day
    ) daily
    GROUP BY ticker
    `,
    [syms, lookbackDays]
  );
  const out: Record<string, number> = {};
  for (const row of res.rows) {
    out[String(row.ticker).toUpperCase()] = Number(row.avg_premium ?? 0);
  }
  return out;
}

/** What each name's big option trades add up to on an ordinary day: the average over the trading days in the window before `day`. */
export async function fetchNormalDayPremium(day: string, lookbackDays = 30): Promise<Record<string, number>> {
  await ensureSchema();
  const res = await dbQuery<QueryResultRow>(
    `
    WITH daily AS (
      SELECT ticker,
             (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date AS day,
             SUM(COALESCE(total_premium, 0)) AS prem
      FROM flow_alerts
      WHERE COALESCE(created_at, inserted_at) >= ($1::date - $2::int)::timestamp AT TIME ZONE 'America/New_York'
        AND COALESCE(created_at, inserted_at) < $1::date::timestamp AT TIME ZONE 'America/New_York'
      GROUP BY 1, 2
    ), days AS (
      SELECT COUNT(DISTINCT day) AS n FROM daily WHERE EXTRACT(ISODOW FROM day) < 6
    )
    SELECT ticker, SUM(prem) / (SELECT n FROM days) AS usual
    FROM daily
    WHERE (SELECT n FROM days) >= 5
    GROUP BY ticker
    `,
    [day, lookbackDays]
  );
  return Object.fromEntries(res.rows.map((r) => [String(r.ticker).toUpperCase(), Number(r.usual ?? 0)]));
}

/** Per-ticker daily call/put nets for batch streak computation. */
export async function fetchTickersFlowDailyNets(
  tickers: string[],
  lookbackDays = 10
): Promise<Record<string, Array<{ day: string; net: number; call: number; put: number }>>> {
  if (!tickers.length) return {};
  await ensureSchema();
  const syms = Array.from(new Set(tickers.map((t) => t.toUpperCase())));
  const res = await dbQuery<QueryResultRow>(
    `
    SELECT
      ticker,
      (COALESCE(created_at, inserted_at) AT TIME ZONE 'America/New_York')::date AS day,
      COALESCE(SUM(CASE WHEN LOWER(option_type) LIKE 'c%' THEN COALESCE(total_premium, 0) ELSE 0 END), 0) AS call_prem,
      COALESCE(SUM(CASE WHEN LOWER(option_type) LIKE 'p%' THEN COALESCE(total_premium, 0) ELSE 0 END), 0) AS put_prem
    FROM flow_alerts
    WHERE ticker = ANY($1::text[])
      AND COALESCE(created_at, inserted_at) >= (NOW() AT TIME ZONE 'America/New_York')::date - ($2::int || ' days')::interval
    GROUP BY ticker, day
    ORDER BY ticker ASC, day DESC
    `,
    [syms, lookbackDays]
  );
  const out: Record<string, Array<{ day: string; net: number; call: number; put: number }>> = {};
  for (const row of res.rows) {
    const ticker = String(row.ticker).toUpperCase();
    const call = Number(row.call_prem ?? 0);
    const put = Number(row.put_prem ?? 0);
    const bucket = out[ticker] ?? [];
    bucket.push({
      day: isoDateString(row.day),
      call,
      put,
      net: call - put,
    });
    out[ticker] = bucket;
  }
  return out;
}

export type NighthawkPlayOutcomeRow = {
  id: number;
  edition_for: string;
  ticker: string;
  direction: "LONG" | "SHORT";
  conviction: string;
  entry_range_low: number | null;
  entry_range_high: number | null;
  target: number | null;
  stop: number | null;
  score: number | null;
  sector: string | null;
  next_day_open: number | null;
  next_day_close: number | null;
  session_high: number | null;
  session_low: number | null;
  hit_target: boolean;
  hit_stop: boolean;
  outcome: "target" | "stop" | "open" | "ambiguous" | "pending" | "unfilled";
  created_at: string;
  // PR-N4 additive fields — OPTIONAL (not `| null` required) so the many existing test
  // fixtures that build full row literals keep compiling; the mapper always sets them.
  /** One-way INVALIDATED pull latch (see the ALTERs in runMigrations). A pulled play's
   *  grade is counterfactual-only and must never count in the headline record. */
  pulled?: boolean;
  pulled_reason?: string | null;
  /** Publish-time decision context pinned at edition publish (first-write-wins). */
  publish_context?: Record<string, unknown> | null;
  /** Persisted 9:15 morning-confirm verdict blob (first-write-wins). */
  morning_verdict?: Record<string, unknown> | null;
  // PR-N2 additive fields — same optionality convention as the PR-N4 block above.
  /** Which resolveOutcome rule set graded this row (grade-methodology.ts tags). NULL only
   *  on 'pending' rows — the boot backfill stamps every resolved row, and every grade
   *  write stamps at write time. Analytics treats anything ≠ CURRENT as legacy. */
  grade_methodology?: string | null;
  /** The superseded grade a legacy regrade preserved (outcome/hit flags/old tag),
   *  COALESCE-pinned first-write-wins — never overwritten, never deleted. */
  legacy_grade?: Record<string, unknown> | null;
  // PR-N10 additive field — same optionality convention as the PR-N4/N2 blocks above.
  /** The pinned end-of-session debrief (debrief.ts PlayDebrief + debriefed_at), written
   *  first-write-wins by the outcomes cron after grading. NULL until the debrief pass
   *  visits the graded row. */
  debrief?: Record<string, unknown> | null;
  /** Step-6b: the pinned banger scale-out grade blob {scale_out_realized_mult, hold_mult, ungradeable,
   *  reason?} (banger-scale-out-grade.ts). Written first-write-wins by the expiry-gated banger grading
   *  pass once the option's full forward window exists. NULL until then; stays NULL forever for
   *  non-banger plays (exit_style ≠ "scale_out"). The nighthawk-side scale-out reader graduates on it. */
  scale_out_grade?: Record<string, unknown> | null;
  /** Live Chief Trade Alert Bot management state (trims, scale-out latch, closed flag). */
  discord_live_state?: LegacyDiscordLiveState | null;
  // Night Hawk Legacy Signal Intelligence Phase 1.7 additive fields — same optionality
  // convention as the blocks above. The live-managed OPTION-premium MFE/MAE (relative to
  // entry_premium), written by resolveOutcome/premiumExcursionFromLiveState every grade pass.
  // NULL until first graded, or when entry_premium/discord_live_state can't resolve one.
  premium_mfe_pct?: number | null;
  premium_mae_pct?: number | null;
};

export type LegacyDiscordLiveState = {
  closed?: boolean;
  closed_reason?: string | null;
  bto_posted?: boolean;
  last_mark?: number | null;
  peak_premium?: number | null;
  trough_premium?: number | null;
  trims_taken?: number;
  scaled_already?: boolean;
  last_action?: string | null;
  last_sync_at?: string | null;
};

function mapNighthawkPlayOutcomeRow(r: QueryResultRow): NighthawkPlayOutcomeRow {
  return {
    id: Number(r.id),
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker),
    direction: String(r.direction) as "LONG" | "SHORT",
    conviction: String(r.conviction),
    entry_range_low: r.entry_range_low != null ? Number(r.entry_range_low) : null,
    entry_range_high: r.entry_range_high != null ? Number(r.entry_range_high) : null,
    target: r.target != null ? Number(r.target) : null,
    stop: r.stop != null ? Number(r.stop) : null,
    score: r.score != null ? Number(r.score) : null,
    sector: r.sector != null ? String(r.sector) : null,
    next_day_open: r.next_day_open != null ? Number(r.next_day_open) : null,
    next_day_close: r.next_day_close != null ? Number(r.next_day_close) : null,
    session_high: r.session_high != null ? Number(r.session_high) : null,
    session_low: r.session_low != null ? Number(r.session_low) : null,
    hit_target: Boolean(r.hit_target),
    hit_stop: Boolean(r.hit_stop),
    outcome: String(r.outcome) as NighthawkPlayOutcomeRow["outcome"],
    created_at: isoTimestampString(r.created_at)!,
    pulled: Boolean(r.pulled),
    pulled_reason: r.pulled_reason != null ? String(r.pulled_reason) : null,
    publish_context: (r.publish_context as Record<string, unknown>) ?? null,
    morning_verdict: (r.morning_verdict as Record<string, unknown>) ?? null,
    grade_methodology: r.grade_methodology != null ? String(r.grade_methodology) : null,
    legacy_grade: (r.legacy_grade as Record<string, unknown>) ?? null,
    debrief: (r.debrief as Record<string, unknown>) ?? null,
    scale_out_grade: (r.scale_out_grade as Record<string, unknown>) ?? null,
    discord_live_state: (r.discord_live_state as LegacyDiscordLiveState) ?? null,
    premium_mfe_pct: r.premium_mfe_pct != null ? Number(r.premium_mfe_pct) : null,
    premium_mae_pct: r.premium_mae_pct != null ? Number(r.premium_mae_pct) : null,
  };
}

/** Upsert a Night Hawk edition's published plays into the outcomes ledger.
 *
 *  Returns the tickers that were a FRESH INSERT this call (first publish of that
 *  ticker for this edition), via the same `xmax = 0` idiom used by
 *  upsertZeroDteSetupLog — callers use this to write a Stage 4 audit-trail row
 *  exactly once per alert, never on a force-rebuild refresh. The DO UPDATE's
 *  `WHERE outcome = 'pending'` guard means an already-graded row (rare, but
 *  possible on a stale force-rebuild) is neither updated nor returned here — it
 *  correctly does not count as a fresh publish either. */
export async function upsertNighthawkPlayOutcomes(
  rows: Array<{
    edition_for: string;
    ticker: string;
    direction: "LONG" | "SHORT";
    conviction: string;
    entry_range_low: number | null;
    entry_range_high: number | null;
    target: number | null;
    stop: number | null;
    score: number;
    sector: string | null;
    /** PR-N4: publish-time decision context, pinned FIRST-WRITE-WINS (COALESCE below) —
     *  a force-rebuild refresh updates levels but can never rewrite what the builder saw
     *  at the ORIGINAL publish. Omit/null when the pinning builder failed (fail-soft:
     *  a missing pin must never block the outcome row itself). */
    publish_context?: Record<string, unknown> | null;
  }>
): Promise<Set<string>> {
  if (!rows.length) return new Set();
  await ensureSchema();

  // Single multi-row INSERT (one round-trip) instead of an awaited per-row loop (N round-trips).
  // Each row contributes 11 bound params; outcome is the 'pending' literal as before.
  const params: Array<string | number | null> = [];
  const tuples = rows
    .map((row, i) => {
      const b = i * 11;
      params.push(
        row.edition_for,
        row.ticker,
        row.direction,
        row.conviction,
        row.entry_range_low,
        row.entry_range_high,
        row.target,
        row.stop,
        row.score,
        row.sector,
        row.publish_context != null ? JSON.stringify(row.publish_context) : null
      );
      return `($${b + 1}::date, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}::jsonb, 'pending')`;
    })
    .join(", ");

  const res = await dbQuery<{ ticker: string; inserted: boolean }>(
    `
    INSERT INTO nighthawk_play_outcomes (
      edition_for, ticker, direction, conviction,
      entry_range_low, entry_range_high, target, stop, score, sector, publish_context, outcome
    ) VALUES ${tuples}
    ON CONFLICT (edition_for, ticker) DO UPDATE SET
      direction = EXCLUDED.direction,
      conviction = EXCLUDED.conviction,
      entry_range_low = EXCLUDED.entry_range_low,
      entry_range_high = EXCLUDED.entry_range_high,
      target = EXCLUDED.target,
      stop = EXCLUDED.stop,
      score = EXCLUDED.score,
      sector = EXCLUDED.sector,
      -- PR-N4 context pin: first-write-wins, mirroring zerodte_setup_log.entry_context.
      -- The whole point is "what did the builder see when this play FIRST published" —
      -- a later force-rebuild's fresher read must never replace the original evidence.
      publish_context = COALESCE(nighthawk_play_outcomes.publish_context, EXCLUDED.publish_context),
      updated_at = NOW()
    WHERE nighthawk_play_outcomes.outcome = 'pending'
    RETURNING ticker, (xmax = 0) AS inserted
    `,
    params
  );
  const freshlyPublished = new Set<string>();
  for (const r of res.rows) {
    if (r.inserted === true) freshlyPublished.add(r.ticker.toUpperCase());
  }
  return freshlyPublished;
}

/** Drop stale SPECULATIVE rows for tickers a rebuild no longer publishes for this
 *  edition_for — the sync-side cleanup for a same-day re-run whose ticker set
 *  shrank before the play ever graded (`syncNighthawkPlayOutcomes` calls this right
 *  after `upsertNighthawkPlayOutcomes`).
 *
 *  `AND outcome = 'pending'` is the load-bearing guard, same discipline as every
 *  other write against this table (`upsertNighthawkPlayOutcomes`'s own `WHERE
 *  outcome = 'pending'` two calls above this one; `updateNighthawkPlayOutcome`'s
 *  identical guard) — "no deleted calls" is a claim this table makes to members
 *  (docs/audit's `/methodology` "no cherry-picking, no deleted calls — the full
 *  ledger, always"), so a row that has already graded (target/stop/open/ambiguous/
 *  unfilled) must survive this DELETE even when a later rebuild's play list drops
 *  that ticker. Before this guard, the admin historical-recovery path
 *  (`POST /api/admin/nighthawk/run?asOfEt=<past date>&persist=1`, edition-
 *  builder.ts's own documented "admin recovery only" escape hatch) could
 *  hard-delete an already-graded win/loss the moment a re-run's reconstructed pick
 *  list didn't include that ticker — silently falsifying the ledger the claim
 *  promises, with no history and no trace. A still-pending row (the case this
 *  function exists for) is unaffected: it has no grade to lose. */
export async function pruneNighthawkPlayOutcomesForEdition(
  editionFor: string,
  tickers: string[]
): Promise<number> {
  await ensureSchema();
  const normalized = Array.from(
    new Set(tickers.map((ticker) => ticker.trim().toUpperCase()).filter(Boolean))
  );
  const res = await dbQuery(
    `
    DELETE FROM nighthawk_play_outcomes
    WHERE edition_for = $1::date
      AND NOT (ticker = ANY($2::varchar[]))
      AND outcome = 'pending'
    `,
    [editionFor, normalized]
  );
  return res.rowCount ?? 0;
}

export async function fetchPendingNighthawkOutcomes(lookbackDays = 14): Promise<NighthawkPlayOutcomeRow[]> {
  await ensureSchema();
  // Backstop: the $1::int cast below throws "invalid input syntax for type integer" for any
  // non-integer arg. Coerce to a safe positive integer so no caller (incl. LLM-driven tools)
  // can crash pg through this day-param.
  const safeLookbackDays =
    Number.isFinite(lookbackDays) && lookbackDays > 0 ? Math.trunc(lookbackDays) : 14;
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker, direction, conviction,
           entry_range_low, entry_range_high, target, stop, score, sector,
           next_day_open, next_day_close, session_high, session_low,
           hit_target, hit_stop, outcome, created_at,
           pulled, pulled_reason, publish_context, morning_verdict,
           grade_methodology, legacy_grade, debrief, discord_live_state
    FROM nighthawk_play_outcomes
    WHERE outcome = 'pending'
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    `,
    [safeLookbackDays]
  );
  return res.rows.map(mapNighthawkPlayOutcomeRow);
}

export type LegacyDiscordLiveRow = NighthawkPlayOutcomeRow & {
  contract_occ: string;
  entry_premium: number;
  exit_style: "scale_out" | null;
  options_play: string;
};

/** Outcome row id for edition+ticker — used to latch discord_live_state after publish BTO. */
export async function fetchNighthawkPlayOutcomeId(
  editionFor: string,
  ticker: string
): Promise<number | null> {
  await ensureSchema();
  const res = await dbQuery(
    `SELECT id FROM nighthawk_play_outcomes
     WHERE edition_for = $1::date AND ticker = $2`,
    [editionFor, ticker.toUpperCase()]
  );
  const id = res.rows[0]?.id;
  return typeof id === "number" && Number.isFinite(id) ? id : null;
}

/** Open Legacy plays for the Chief Trade Alert Bot live-sync loop — active edition date(s),
 *  pending outcome, not morning-pulled, not already closed in discord_live_state. */
export async function fetchLegacyDiscordLiveRows(editionFor?: string): Promise<LegacyDiscordLiveRow[]> {
  await ensureSchema();
  const { activeLegacyEditionDates } = await import(
    "@/features/nighthawk/lib/legacy-edition-dates"
  );
  const editionDates = editionFor ? [editionFor] : activeLegacyEditionDates();
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker, direction, conviction,
           entry_range_low, entry_range_high, target, stop, score, sector,
           next_day_open, next_day_close, session_high, session_low,
           hit_target, hit_stop, outcome, created_at,
           pulled, pulled_reason, publish_context, morning_verdict,
           grade_methodology, legacy_grade, debrief, scale_out_grade, discord_live_state
    FROM nighthawk_play_outcomes
    WHERE outcome = 'pending'
      AND COALESCE(pulled, FALSE) = FALSE
      AND COALESCE((discord_live_state->>'closed')::boolean, FALSE) = FALSE
      AND edition_for = ANY($1::date[])
      AND publish_context IS NOT NULL
    ORDER BY edition_for ASC, ticker ASC
    `,
    [editionDates]
  );

  const out: LegacyDiscordLiveRow[] = [];
  const { resolveLegacyPlayOcc, publishedAtRef } = await import(
    "@/features/nighthawk/lib/legacy-play-contract"
  );
  const { legacyPublishFieldsFrom } = await import(
    "@/features/nighthawk/lib/legacy-publish-fields"
  );

  const editionDatesUnique = [...new Set(res.rows.map((r) => isoDateString(r.edition_for)))];
  const editionPlayByKey = new Map<string, Record<string, unknown>>();
  // Anchors resolveLegacyPlayOcc's year-inference on each edition's own publish instant, not real
  // wall-clock now — activeLegacyEditionDates() can span editions up to 14 trading days old, and
  // re-resolving an already-expired play's bare "Mon DD" label against real "now" rolls it a full
  // year forward (see resolveLegacyPlayOcc's own doc comment + option-contract-parse.ts). Mirrors
  // the same anchor adapters.ts's terminalPlayFromEdition already applies.
  const editionPublishedAtByDate = new Map<string, string>();
  for (const editionDate of editionDatesUnique) {
    const edition = await fetchNighthawkEditionByDate(editionDate);
    if (!edition || !Array.isArray(edition.plays)) continue;
    editionPublishedAtByDate.set(editionDate, edition.published_at);
    for (const play of edition.plays) {
      if (!play || typeof play !== "object") continue;
      const ticker = String((play as { ticker?: string }).ticker ?? "").toUpperCase();
      if (!ticker) continue;
      editionPlayByKey.set(`${editionDate}:${ticker}`, play as Record<string, unknown>);
    }
  }

  for (const r of res.rows) {
    const row = mapNighthawkPlayOutcomeRow(r);
    const editionPlay = editionPlayByKey.get(`${row.edition_for}:${row.ticker.toUpperCase()}`);
    const fields = legacyPublishFieldsFrom({
      publish_context: row.publish_context as Record<string, unknown> | null | undefined,
      editionPlay: editionPlay
        ? {
            options_play:
              typeof editionPlay.options_play === "string" ? editionPlay.options_play : null,
            entry_premium:
              typeof editionPlay.entry_premium === "number" ? editionPlay.entry_premium : null,
            exit_style:
              typeof editionPlay.exit_style === "string" ? editionPlay.exit_style : null,
          }
        : null,
    });
    const { options_play: optionsPlay, entry_premium: entryPremium, exit_style: exitStyle } =
      fields;
    if (!optionsPlay || entryPremium == null) continue;

    const occ = resolveLegacyPlayOcc(
      row.ticker,
      optionsPlay,
      publishedAtRef(editionPublishedAtByDate.get(row.edition_for))
    );
    if (!occ) continue;

    out.push({
      ...row,
      contract_occ: occ,
      entry_premium: entryPremium,
      exit_style: exitStyle,
      options_play: optionsPlay,
    });
  }
  return out;
}

export type LegacyDiscordLiveStateUpdate = {
  closed?: boolean;
  closedReason?: string | null;
  btoPosted?: boolean;
  mark?: number | null;
  peakPremium?: number | null;
  troughPremium?: number | null;
  trimsTaken?: number | null;
  scaledNow?: boolean;
  lastAction?: string | null;
};

/** Latch Legacy discord live state on an open outcome row. Closed is one-way;
 *  peak ratchets up, trough down; trims_taken is monotonic GREATEST. */
export async function updateLegacyDiscordLiveState(
  id: number,
  update: LegacyDiscordLiveStateUpdate
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE nighthawk_play_outcomes
    SET discord_live_state = COALESCE(discord_live_state, '{}'::jsonb)
      || jsonb_strip_nulls(jsonb_build_object(
           'closed', CASE
             WHEN COALESCE((discord_live_state->>'closed')::boolean, FALSE) THEN TRUE
             WHEN $2::boolean IS TRUE THEN TRUE
             ELSE FALSE
           END,
           'closed_reason', COALESCE(discord_live_state->>'closed_reason', $3),
           'last_mark', COALESCE($4::numeric, (discord_live_state->>'last_mark')::numeric),
           'peak_premium', CASE
             WHEN $4::numeric IS NOT NULL THEN GREATEST(
               COALESCE((discord_live_state->>'peak_premium')::numeric, $4::numeric),
               $4::numeric
             )
             ELSE (discord_live_state->>'peak_premium')::numeric
           END,
           'trough_premium', CASE
             WHEN $4::numeric IS NOT NULL THEN LEAST(
               COALESCE((discord_live_state->>'trough_premium')::numeric, $4::numeric),
               $4::numeric
             )
             ELSE (discord_live_state->>'trough_premium')::numeric
           END,
           'trims_taken', CASE
             WHEN $5::int IS NOT NULL THEN GREATEST(
               COALESCE((discord_live_state->>'trims_taken')::int, 0),
               $5::int
             )
             ELSE COALESCE((discord_live_state->>'trims_taken')::int, 0)
           END,
           'scaled_already', COALESCE((discord_live_state->>'scaled_already')::boolean, FALSE)
             OR COALESCE($6::boolean, FALSE),
           'bto_posted', CASE
             WHEN COALESCE((discord_live_state->>'bto_posted')::boolean, FALSE) THEN TRUE
             WHEN $8::boolean IS TRUE THEN TRUE
             ELSE FALSE
           END,
           'last_action', COALESCE($7, discord_live_state->>'last_action'),
           'last_sync_at', NOW()
         )),
        updated_at = NOW()
    WHERE id = $1
      AND outcome = 'pending'
      AND COALESCE(pulled, FALSE) = FALSE
    `,
    [
      id,
      update.closed ?? null,
      update.closedReason ?? null,
      update.mark ?? null,
      update.trimsTaken ?? null,
      update.scaledNow ?? null,
      update.lastAction ?? null,
      update.btoPosted ?? null,
    ]
  );
}

/** PR-N8: fetch the most recent N editions' outcomes for the cross-edition governor.
 *  Returns ticker/direction/outcome/sector per row — the minimal shape the governor needs. */
export async function fetchRecentNighthawkOutcomesForGovernor(
  lookbackEditions = 3
): Promise<Array<{ edition_for: string; ticker: string; direction: string | null; outcome: string | null; sector: string | null }>> {
  await ensureSchema();
  const safeN =
    Number.isFinite(lookbackEditions) && lookbackEditions > 0 ? Math.trunc(lookbackEditions) : 3;
  const res = await dbQuery(
    `
    SELECT edition_for, ticker, direction, outcome, sector
    FROM nighthawk_play_outcomes
    WHERE edition_for >= (
      SELECT COALESCE(MIN(e), CURRENT_DATE)
      FROM (
        SELECT DISTINCT edition_for AS e
        FROM nighthawk_play_outcomes
        ORDER BY e DESC
        LIMIT $1
      ) sub
    )
    ORDER BY edition_for DESC, ticker ASC
    `,
    [safeN]
  );
  return res.rows.map((r: QueryResultRow) => ({
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker),
    direction: r.direction != null ? String(r.direction) : null,
    outcome: r.outcome != null ? String(r.outcome) : null,
    sector: r.sector != null ? String(r.sector) : null,
  }));
}

export async function updateNighthawkPlayOutcome(
  id: number,
  patch: {
    next_day_open: number;
    next_day_close: number;
    session_high: number;
    session_low: number;
    hit_target: boolean;
    hit_stop: boolean;
    outcome: "target" | "stop" | "open" | "ambiguous" | "pending" | "unfilled";
    // Night Hawk Legacy Signal Intelligence Phase 1.7 — optional so pre-existing callers
    // (and every prior test fixture) keep compiling; direct-overwrite like the other grade
    // fields above (see the column's own migration comment for why this is not pinned).
    premium_mfe_pct?: number | null;
    premium_mae_pct?: number | null;
  }
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE nighthawk_play_outcomes
    SET next_day_open = $2,
        next_day_close = $3,
        session_high = $4,
        session_low = $5,
        hit_target = $6,
        hit_stop = $7,
        outcome = $8,
        -- PR-N2: every grade written through this path (outcomes cron + PR-N1 stuck-row
        -- repair) comes from the CURRENT resolveOutcome — stamp it so the record can
        -- segment by rule set instead of silently blending methodologies. Grading a row
        -- back to 'pending' (no verdict yet) does not stamp: an ungraded row has no
        -- methodology to claim.
        grade_methodology = CASE WHEN $8 = 'pending' THEN grade_methodology ELSE '${GRADE_METHODOLOGY_CURRENT}' END,
        premium_mfe_pct = $9,
        premium_mae_pct = $10,
        updated_at = NOW()
    WHERE id = $1 AND outcome = 'pending'
    `,
    [
      id,
      patch.next_day_open,
      patch.next_day_close,
      patch.session_high,
      patch.session_low,
      patch.hit_target,
      patch.hit_stop,
      patch.outcome,
      patch.premium_mfe_pct ?? null,
      patch.premium_mae_pct ?? null,
    ]
  );
}

/** Step-6b: pin the banger scale-out grade blob, FIRST-WRITE-WINS. The grade is computed only once the
 *  option's forward window is COMPLETE (expiry passed), so it must never be overwritten by a later pass —
 *  the `COALESCE` + `WHERE scale_out_grade IS NULL` guard enforces that idempotently. Fail-soft caller:
 *  a grade failure never touches the row's headline stock outcome. */
export async function pinNighthawkScaleOutGrade(
  id: number,
  grade: Record<string, unknown>
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE nighthawk_play_outcomes
    SET scale_out_grade = COALESCE(scale_out_grade, $2::jsonb), updated_at = NOW()
    WHERE id = $1 AND scale_out_grade IS NULL
    `,
    [id, JSON.stringify(grade)]
  );
}

/** Step-6b: outcome rows still missing a banger scale-out grade, within lookback — the input to the
 *  expiry-gated grading pass. Non-banger rows can't be excluded in SQL (exit_style lives in the edition
 *  JSON, not on this table), so the pass filters them in code; the small lookback bounds the scan. */
export async function fetchNighthawkRowsMissingScaleOutGrade(
  lookbackDays = 21
): Promise<Array<{ id: number; edition_for: string; ticker: string }>> {
  await ensureSchema();
  const safe = Number.isFinite(lookbackDays) && lookbackDays > 0 ? Math.trunc(lookbackDays) : 21;
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker
    FROM nighthawk_play_outcomes
    WHERE scale_out_grade IS NULL
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    `,
    [safe]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker),
  }));
}

/** Step-6b READER: the PINNED banger scale-out grades within lookback (scale_out_grade IS NOT NULL) —
 *  the input the nighthawk-side recommendScaleOut graduates the live managed exit on. Returns the raw
 *  grade blobs + minimal row identity; the caller parses with readScaleOutGradeBlob (survivorship guard
 *  keeps ungradeable rows separate). */
export async function fetchNighthawkScaleOutGrades(
  lookbackDays = 120
): Promise<Array<{ edition_for: string; ticker: string; scale_out_grade: Record<string, unknown> | null }>> {
  await ensureSchema();
  const safe = Number.isFinite(lookbackDays) && lookbackDays > 0 ? Math.trunc(lookbackDays) : 120;
  const res = await dbQuery(
    `
    SELECT edition_for, ticker, scale_out_grade
    FROM nighthawk_play_outcomes
    WHERE scale_out_grade IS NOT NULL
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    `,
    [safe]
  );
  return res.rows.map((r) => ({
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker),
    scale_out_grade: (r.scale_out_grade as Record<string, unknown>) ?? null,
  }));
}

/** PR-N2: resolved rows still carrying a non-current grade methodology — the honest-
 *  regrade work queue. Selector matches analytics' segmentation rule exactly
 *  (isCurrentGradeMethodology): anything not explicitly stamped CURRENT is legacy,
 *  including NULL (defensive — the boot backfill stamps those, but a row inserted
 *  between backfill and read must still quarantine as legacy, never as current). */
export async function fetchLegacyGradedNighthawkOutcomes(
  windowDays = 90
): Promise<NighthawkPlayOutcomeRow[]> {
  await ensureSchema();
  const safeWindowDays = Number.isFinite(windowDays) && windowDays > 0 ? Math.trunc(windowDays) : 90;
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker, direction, conviction,
           entry_range_low, entry_range_high, target, stop, score, sector,
           next_day_open, next_day_close, session_high, session_low,
           hit_target, hit_stop, outcome, created_at,
           pulled, pulled_reason, publish_context, morning_verdict,
           grade_methodology, legacy_grade, debrief
    FROM nighthawk_play_outcomes
    WHERE outcome <> 'pending'
      AND (grade_methodology IS NULL OR grade_methodology <> '${GRADE_METHODOLOGY_CURRENT}')
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    `,
    [safeWindowDays]
  );
  return res.rows.map(mapNighthawkPlayOutcomeRow);
}

/** PR-N2: re-grade one LEGACY-resolved row under current rules, preserving the old grade.
 *
 *  Three invariants, all enforced in the SQL itself (not caller discipline):
 *  - `legacy_grade` is COALESCE first-write-wins and captures the row's PRE-UPDATE
 *    outcome/hit flags/tag (jsonb_build_object over the old column values evaluates
 *    against the pre-UPDATE tuple) — the superseded grade stays visible forever (§3.5:
 *    honest re-grade means BOTH grades remain inspectable, never history destruction).
 *  - Guarded to non-current-methodology resolved rows only: once a row is stamped
 *    CURRENT it can never match again — the regrade is idempotent by construction, the
 *    same discipline as updateNighthawkPlayOutcome's WHERE outcome='pending'.
 *  - Bars are NOT touched: the re-grade re-runs resolveOutcome over the bars already
 *    persisted on the row (same inputs ⇒ deterministic re-verdict); rewriting bar data
 *    here could silently change what the re-grade claims to have re-graded.
 *
 *  Returns true when the row was promoted this call (rowCount 1), false when it no
 *  longer matched (already current — the idempotent second run). */
export async function regradeLegacyNighthawkOutcome(
  id: number,
  verdict: {
    hit_target: boolean;
    hit_stop: boolean;
    outcome: "target" | "stop" | "open" | "ambiguous" | "unfilled";
  }
): Promise<boolean> {
  await ensureSchema();
  const res = await dbQuery(
    `
    UPDATE nighthawk_play_outcomes
    SET legacy_grade = COALESCE(legacy_grade, jsonb_build_object(
          'outcome', outcome,
          'hit_target', hit_target,
          'hit_stop', hit_stop,
          'grade_methodology', COALESCE(grade_methodology, '${GRADE_METHODOLOGY_LEGACY}'),
          'preserved_at', NOW()
        )),
        hit_target = $2,
        hit_stop = $3,
        outcome = $4,
        grade_methodology = '${GRADE_METHODOLOGY_CURRENT}',
        updated_at = NOW()
    WHERE id = $1
      AND outcome <> 'pending'
      AND (grade_methodology IS NULL OR grade_methodology <> '${GRADE_METHODOLOGY_CURRENT}')
    `,
    [id, verdict.hit_target, verdict.hit_stop, verdict.outcome]
  );
  return (res.rowCount ?? 0) > 0;
}

/** PR-N4: persist one morning-confirm verdict onto its play's outcome row.
 *
 *  Two pinning rules, both deliberate:
 *  - `morning_verdict` is COALESCE first-write-wins — the FIRST verdict of the session
 *    (the 9:15 read) is the calibration datum; a forced re-run later in the day computes
 *    different numbers and must not overwrite the record of what was knowable at 9:15.
 *  - `pulled` is a ONE-WAY latch (pulled OR new): once INVALIDATED has pulled a play it
 *    stays pulled even if a re-run computes a softer verdict — same no-flapping discipline
 *    as the 0DTE status latch (#326). reason/at are COALESCE-pinned to the first pull.
 *
 *  Returns per-row facts so the caller (the morning-confirm cron) can log honestly:
 *  matched=false ⇒ no outcome row exists for this edition/ticker (sync failed at publish —
 *  the verdict has nowhere durable to live; the Redis blob still carries it for the UI). */
export async function recordNighthawkMorningVerdict(row: {
  edition_for: string;
  ticker: string;
  verdict: Record<string, unknown>;
  /** True when the verdict is INVALIDATED — engages the pull latch. */
  pull: boolean;
  pull_reason: string | null;
}): Promise<{ matched: boolean; verdict_written: boolean; pulled: boolean }> {
  await ensureSchema();
  const res = await dbQuery<{
    wrote_verdict: boolean;
    pulled: boolean;
  }>(
    `
    WITH before AS (
      SELECT id, (morning_verdict IS NULL) AS was_empty
      FROM nighthawk_play_outcomes
      WHERE edition_for = $1::date AND ticker = $2
    )
    UPDATE nighthawk_play_outcomes o
    SET morning_verdict = COALESCE(o.morning_verdict, $3::jsonb),
        pulled = o.pulled OR $4::boolean,
        pulled_reason = CASE WHEN $4::boolean THEN COALESCE(o.pulled_reason, $5) ELSE o.pulled_reason END,
        pulled_at = CASE WHEN $4::boolean THEN COALESCE(o.pulled_at, NOW()) ELSE o.pulled_at END,
        updated_at = NOW()
    FROM before
    WHERE o.id = before.id
    RETURNING before.was_empty AS wrote_verdict, o.pulled
    `,
    [row.edition_for, row.ticker.toUpperCase(), JSON.stringify(row.verdict), row.pull, row.pull_reason]
  );
  const r = res.rows[0];
  if (!r) return { matched: false, verdict_written: false, pulled: false };
  return { matched: true, verdict_written: Boolean(r.wrote_verdict), pulled: Boolean(r.pulled) };
}

/** Re-anchor a play's entry band on the outcomes row at morning-confirm time.
 *  Called when pre-market price confirms the thesis direction but the prior-close
 *  band is unfillable. The grading engine reads entry_range from this row, so
 *  the re-anchored band replaces the stale one for outcome resolution. */
export async function reanchorNighthawkEntryBand(row: {
  edition_for: string;
  ticker: string;
  entry_range_low: number;
  entry_range_high: number;
}): Promise<boolean> {
  await ensureSchema();
  const res = await dbQuery(
    `
    UPDATE nighthawk_play_outcomes
    SET entry_range_low = $3,
        entry_range_high = $4,
        updated_at = NOW()
    WHERE edition_for = $1::date AND ticker = $2
      AND outcome = 'pending'
    `,
    [row.edition_for, row.ticker.toUpperCase(), row.entry_range_low, row.entry_range_high]
  );
  return (res.rowCount ?? 0) > 0;
}

export type NighthawkPulledPlay = {
  ticker: string;
  pulled_reason: string | null;
  pulled_at: string | null;
};

export type NighthawkEditionOutcomeOverlayRow = {
  ticker: string;
  publish_context: Record<string, unknown> | null;
  morning_verdict: Record<string, unknown> | null;
};

/** Durable outcome-row pins for one edition — tier assignment + morning verdict. */
export async function fetchNighthawkEditionOutcomeOverlays(
  editionFor: string
): Promise<NighthawkEditionOutcomeOverlayRow[]> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT ticker, publish_context, morning_verdict
    FROM nighthawk_play_outcomes
    WHERE edition_for = $1::date
    ORDER BY ticker ASC
    `,
    [editionFor]
  );
  return res.rows.map((r) => ({
    ticker: String(r.ticker).toUpperCase(),
    publish_context: (r.publish_context as Record<string, unknown>) ?? null,
    morning_verdict: (r.morning_verdict as Record<string, unknown>) ?? null,
  }));
}

/** PR-N4: the pulled plays for one edition — the read half of the pull latch, merged onto
 *  the member edition payload at read time (the edition row itself is never mutated). */
export async function fetchNighthawkPulledPlays(editionFor: string): Promise<NighthawkPulledPlay[]> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT ticker, pulled_reason, pulled_at
    FROM nighthawk_play_outcomes
    WHERE edition_for = $1::date AND pulled = TRUE
    ORDER BY ticker ASC
    `,
    [editionFor]
  );
  return res.rows.map((r) => ({
    ticker: String(r.ticker).toUpperCase(),
    pulled_reason: r.pulled_reason != null ? String(r.pulled_reason) : null,
    pulled_at: isoTimestampString(r.pulled_at),
  }));
}

/** PR-N10: graded rows still missing a debrief pin — the debrief pass's work queue.
 *  Bounded (window + limit) and idempotent by construction: once pinned, a row can
 *  never match again. Ordered oldest-first so a backlog drains deterministically. */
export async function fetchNighthawkDebriefPendingOutcomes(
  lookbackDays = 60,
  limit = 200
): Promise<NighthawkPlayOutcomeRow[]> {
  await ensureSchema();
  const safeLookbackDays =
    Number.isFinite(lookbackDays) && lookbackDays > 0 ? Math.trunc(lookbackDays) : 60;
  const safeLimit = Math.min(500, Math.max(1, Number.isFinite(limit) ? Math.trunc(limit) : 200));
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker, direction, conviction,
           entry_range_low, entry_range_high, target, stop, score, sector,
           next_day_open, next_day_close, session_high, session_low,
           hit_target, hit_stop, outcome, created_at,
           pulled, pulled_reason, publish_context, morning_verdict,
           grade_methodology, legacy_grade, debrief
    FROM nighthawk_play_outcomes
    WHERE outcome <> 'pending'
      AND debrief IS NULL
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    LIMIT $2
    `,
    [safeLookbackDays, safeLimit]
  );
  return res.rows.map(mapNighthawkPlayOutcomeRow);
}

/** PR-N10: pin one play's debrief — COALESCE first-write-wins (the debrief computed
 *  against the grading-time row is the datum; a re-run never rewrites it) and graded
 *  rows only (a pending row has no post-mortem to pin). Returns per-row facts so the
 *  cron pass can count honestly: matched=false ⇒ no such graded row; written=false ⇒
 *  a pin already existed (first-write-wins left it untouched). */
export async function pinNighthawkPlayDebrief(
  id: number,
  debrief: Record<string, unknown>
): Promise<{ matched: boolean; written: boolean }> {
  await ensureSchema();
  const res = await dbQuery<{ wrote: boolean }>(
    `
    WITH before AS (
      SELECT id, (debrief IS NULL) AS was_empty
      FROM nighthawk_play_outcomes
      WHERE id = $1 AND outcome <> 'pending'
    )
    UPDATE nighthawk_play_outcomes o
    SET debrief = COALESCE(o.debrief, $2::jsonb),
        updated_at = NOW()
    FROM before
    WHERE o.id = before.id
    RETURNING before.was_empty AS wrote
    `,
    [id, JSON.stringify(debrief)]
  );
  const r = res.rows[0];
  if (!r) return { matched: false, written: false };
  return { matched: true, written: Boolean(r.wrote) };
}

export type NighthawkPublishGateRejectionRow = {
  id: number;
  ticker: string;
  /** From source_key->>'edition_for' — the session the blocked play would have graded on. */
  edition_for: string;
  direction: "LONG" | "SHORT";
  fired_at: string;
  /** The rejection's decision-time snapshot (levels + gate_blocks), read structurally
   *  by the caller — this fetch never parses it. */
  input_snapshot: Record<string, unknown> | null;
  /** The pinned counterfactual grade (PR-N10), null until the debrief pass grades it. */
  counterfactual_json: Record<string, unknown> | null;
};

/** PR-N10: the publish-gate-blocked plays (PR-N3's `publish_gate` nighthawk_rejected
 *  audit rows) for counterfactual gate validation. Identified structurally by the
 *  gate_blocks key the publish_gate stage alone writes into input_snapshot — never by
 *  matching the human-readable trigger_reason sentence (which lives in the feature
 *  layer and would be a cycle to import here). */
export async function fetchNighthawkPublishGateRejections(
  windowDays = 30,
  opts: { ungradedOnly?: boolean; limit?: number } = {}
): Promise<NighthawkPublishGateRejectionRow[]> {
  await ensureSchema();
  const safeWindowDays =
    Number.isFinite(windowDays) && windowDays > 0 ? Math.trunc(windowDays) : 30;
  const safeLimit = Math.min(1000, Math.max(1, Math.trunc(opts.limit ?? 500)));
  const res = await dbQuery(
    `
    SELECT id, ticker, direction, fired_at, input_snapshot, counterfactual_json,
           source_key->>'edition_for' AS edition_for
    FROM alert_audit_log
    WHERE alert_type = 'nighthawk_rejected'
      AND input_snapshot ? 'gate_blocks'
      AND (source_key->>'edition_for')::date >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
      ${opts.ungradedOnly ? "AND counterfactual_json IS NULL" : ""}
    ORDER BY (source_key->>'edition_for') ASC, ticker ASC
    LIMIT $2
    `,
    [safeWindowDays, safeLimit]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    ticker: String(r.ticker).toUpperCase(),
    edition_for: String(r.edition_for ?? "").slice(0, 10),
    direction: String(r.direction) === "SHORT" ? "SHORT" : "LONG",
    fired_at: isoTimestampString(r.fired_at)!,
    input_snapshot: (r.input_snapshot as Record<string, unknown>) ?? null,
    counterfactual_json: (r.counterfactual_json as Record<string, unknown>) ?? null,
  }));
}

/** PR-N10: pin a rejection's counterfactual grade — COALESCE first-write-wins, same
 *  discipline as every other pin in this file. Returns whether THIS call wrote it. */
export async function setNighthawkRejectionCounterfactual(
  id: number,
  counterfactual: Record<string, unknown>
): Promise<boolean> {
  await ensureSchema();
  const res = await dbQuery(
    `
    UPDATE alert_audit_log
    SET counterfactual_json = COALESCE(counterfactual_json, $2::jsonb)
    WHERE id = $1 AND alert_type = 'nighthawk_rejected' AND counterfactual_json IS NULL
    `,
    [id, JSON.stringify(counterfactual)]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function fetchNighthawkOutcomeAnalytics(windowDays = 30): Promise<{
  rows: NighthawkPlayOutcomeRow[];
  pending_count: number;
}> {
  await ensureSchema();
  // Backstop: the $1::int cast below throws "invalid input syntax for type integer" for any
  // non-integer arg. Coerce to a safe positive integer so no caller (incl. LLM-driven tools)
  // can crash pg through this day-param.
  const safeWindowDays =
    Number.isFinite(windowDays) && windowDays > 0 ? Math.trunc(windowDays) : 30;
  const [resolvedRes, pendingRes] = await Promise.all([
    dbQuery(
      `
      SELECT o.id, o.edition_for, o.ticker, o.direction, o.conviction,
             o.entry_range_low, o.entry_range_high, o.target, o.stop, o.score, o.sector,
             o.next_day_open, o.next_day_close, o.session_high, o.session_low,
             o.hit_target, o.hit_stop, o.outcome, o.created_at,
             o.pulled, o.pulled_reason, o.publish_context, o.morning_verdict,
             o.grade_methodology, o.legacy_grade, o.debrief
      FROM nighthawk_play_outcomes o
      INNER JOIN nighthawk_editions e ON e.edition_for = o.edition_for
      WHERE o.outcome <> 'pending'
        -- ET calendar date, not the bare UTC-session date (2026-09-12) -- edition_for is an ET
        -- trading day, and the un-anchored SQL "today" resolves in the DB session's UTC
        -- timezone, so between 8pm and midnight ET it has already ticked to tomorrow and
        -- prematurely drops the oldest day out of the window. Same fix as the flow-alerts DTE
        -- query above.
        AND o.edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
      ORDER BY o.edition_for DESC, o.ticker ASC
      `,
      [safeWindowDays]
    ),
    dbQuery<{ count: string }>(
      `SELECT COUNT(*)::int AS count FROM nighthawk_play_outcomes WHERE outcome = 'pending'`
    ),
  ]);
  return {
    rows: resolvedRes.rows.map(mapNighthawkPlayOutcomeRow),
    pending_count: Number(pendingRes.rows[0]?.count ?? 0),
  };
}

export type NighthawkFunnelRawStats = {
  published_count: number;
  rejected_by_reason: Array<{ trigger_reason: string; n: number }>;
};

/**
 * Task #145: raw counts behind the admin Night Hawk dashboard's funnel/rejection-rate panel —
 * how many candidates were PUBLISHED vs REJECTED at synthesis over the window, the rejected
 * side broken down by `trigger_reason` (a plain TEXT column on `alert_audit_log`, one of the
 * 5 fixed strings `REJECTION_TRIGGER_REASON` in nighthawk/play-outcomes.ts writes — grouping
 * by it here means the stage breakdown needs zero `decision_trace` JSON parsing).
 *
 * Windowed the same way `fetchNighthawkOutcomeAnalytics` windows its own `edition_for` query,
 * so both sides of the funnel line up over the identical date range.
 *
 * `nighthawk_play_outcomes` (UNIQUE(edition_for, ticker) — see its CREATE TABLE above) is the
 * published-side ground truth, deliberately NOT `alert_audit_log`'s own `alert_type =
 * 'nighthawk'` count: `recordNighthawkAuditTrail` (play-outcomes.ts) only inserts a row for a
 * ticker's FIRST-ever publish (`freshlyPublished`), so it would undercount any play that
 * carries over or re-appears across editions within the window. The rejected side has no such
 * table to fall back on — `alert_audit_log` IS the only record of a rejection (see
 * `insertNighthawkRejectedAuditLog`'s doc comment) — so that side reads from it directly.
 */
export async function fetchNighthawkFunnelStats(windowDays = 30): Promise<NighthawkFunnelRawStats> {
  await ensureSchema();
  // Same backstop as fetchNighthawkOutcomeAnalytics — coerce to a safe positive integer so no
  // caller can crash the $1::int cast below with a non-integer arg.
  const safeWindowDays =
    Number.isFinite(windowDays) && windowDays > 0 ? Math.trunc(windowDays) : 30;
  const [publishedRes, rejectedRes] = await Promise.all([
    dbQuery<{ count: string }>(
      `SELECT COUNT(*)::int AS count
       FROM nighthawk_play_outcomes
       -- ET calendar date, not the bare UTC-session date -- see fetchNighthawkOutcomeAnalytics
       -- above, which this function must stay in lockstep with (same window, published vs
       -- rejected sides of the same funnel).
       WHERE edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)`,
      [safeWindowDays]
    ),
    dbQuery<{ trigger_reason: string; n: string }>(
      `SELECT trigger_reason, COUNT(*)::int AS n
       FROM alert_audit_log
       WHERE alert_type = 'nighthawk_rejected'
         AND (source_key->>'edition_for')::date >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
       GROUP BY trigger_reason
       ORDER BY n DESC`,
      [safeWindowDays]
    ),
  ]);
  return {
    published_count: Number(publishedRes.rows[0]?.count ?? 0),
    rejected_by_reason: rejectedRes.rows.map((r) => ({
      trigger_reason: String(r.trigger_reason),
      n: Number(r.n),
    })),
  };
}

export type NighthawkJobRow = {
  id: number;
  edition_for: string;
  status: string;
  current_stage: string | null;
  context_json: Record<string, unknown> | null;
  candidates_json: string[] | null;
  scored_json: unknown[] | null;
  synthesis_json: Record<string, unknown> | null;
  error: string | null;
  started_at: string;
  updated_at: string;
  published_at: string | null;
};

function mapNighthawkJobRow(r: QueryResultRow): NighthawkJobRow {
  const candidates = r.candidates_json;
  return {
    id: Number(r.id),
    edition_for: isoDateString(r.edition_for),
    status: String(r.status),
    current_stage: r.current_stage != null ? String(r.current_stage) : null,
    context_json: (r.context_json as Record<string, unknown>) ?? null,
    candidates_json: Array.isArray(candidates) ? candidates.map((t) => String(t).toUpperCase()) : null,
    scored_json: Array.isArray(r.scored_json) ? r.scored_json : null,
    synthesis_json: (r.synthesis_json as Record<string, unknown>) ?? null,
    error: r.error != null ? String(r.error) : null,
    started_at: isoTimestampString(r.started_at)!,
    updated_at: isoTimestampString(r.updated_at)!,
    published_at: isoTimestampString(r.published_at),
  };
}

export async function upsertNighthawkJob(
  editionFor: string,
  fields: {
    status?: string;
    current_stage?: string | null;
    context_json?: Record<string, unknown> | null;
    candidates_json?: string[] | null;
    scored_json?: unknown[] | null;
    synthesis_json?: Record<string, unknown> | null;
    error?: string | null;
    published_at?: string | null;
  }
): Promise<void> {
  await ensureSchema();
  const sets: string[] = ["updated_at = NOW()"];
  const values: unknown[] = [editionFor];
  let idx = 2;

  const add = (col: string, val: unknown, json = false) => {
    sets.push(`${col} = $${idx}${json ? "::jsonb" : ""}`);
    values.push(val);
    idx += 1;
  };

  if (fields.status !== undefined) add("status", fields.status);
  if (fields.current_stage !== undefined) add("current_stage", fields.current_stage);
  if (fields.context_json !== undefined) add("context_json", JSON.stringify(fields.context_json ?? null), true);
  if (fields.candidates_json !== undefined) add("candidates_json", JSON.stringify(fields.candidates_json ?? []), true);
  if (fields.scored_json !== undefined) add("scored_json", JSON.stringify(fields.scored_json ?? []), true);
  if (fields.synthesis_json !== undefined) add("synthesis_json", JSON.stringify(fields.synthesis_json ?? null), true);
  if (fields.error !== undefined) add("error", fields.error);
  if (fields.published_at !== undefined) add("published_at", fields.published_at);

  await dbQuery(
    `
    INSERT INTO nighthawk_jobs (edition_for, status, current_stage)
    VALUES ($1::date, 'running', 'stage_context')
    ON CONFLICT (edition_for) DO UPDATE SET ${sets.join(", ")}
    `,
    values
  );
}

export async function fetchNighthawkJob(editionFor: string): Promise<NighthawkJobRow | null> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, edition_for, status, current_stage, context_json, candidates_json, scored_json,
           synthesis_json, error, started_at, updated_at, published_at
    FROM nighthawk_jobs
    WHERE edition_for = $1::date
    LIMIT 1
    `,
    [editionFor]
  );
  const row = res.rows[0];
  return row ? mapNighthawkJobRow(row) : null;
}

export async function updateNighthawkJobStage(
  editionFor: string,
  stage: string,
  status: string
): Promise<void> {
  await upsertNighthawkJob(editionFor, { current_stage: stage, status });
}

export async function saveDossierStaging(
  editionFor: string,
  ticker: string,
  dossierJson: Record<string, unknown>,
  scoredJson?: Record<string, unknown> | null
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    INSERT INTO nighthawk_dossiers_staging (edition_for, ticker, dossier_json, scored_json)
    VALUES ($1::date, $2, $3::jsonb, $4::jsonb)
    ON CONFLICT (edition_for, ticker) DO UPDATE SET
      dossier_json = EXCLUDED.dossier_json,
      scored_json = EXCLUDED.scored_json,
      created_at = NOW()
    `,
    [editionFor, ticker.toUpperCase(), JSON.stringify(dossierJson), JSON.stringify(scoredJson ?? null)]
  );
}

export async function fetchStagedDossiers(
  editionFor: string
): Promise<Array<{ ticker: string; dossier: Record<string, unknown>; scored: Record<string, unknown> | null }>> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT ticker, dossier_json, scored_json
    FROM nighthawk_dossiers_staging
    WHERE edition_for = $1::date
    ORDER BY ticker ASC
    `,
    [editionFor]
  );
  return res.rows.map((r) => ({
    ticker: String(r.ticker).toUpperCase(),
    dossier: (r.dossier_json as Record<string, unknown>) ?? {},
    scored: (r.scored_json as Record<string, unknown>) ?? null,
  }));
}

export async function fetchStagedDossierTickers(editionFor: string): Promise<string[]> {
  await ensureSchema();
  const res = await dbQuery<{ ticker: string }>(
    `SELECT ticker FROM nighthawk_dossiers_staging WHERE edition_for = $1::date ORDER BY ticker ASC`,
    [editionFor]
  );
  return res.rows.map((r) => String(r.ticker).toUpperCase());
}

export function logNighthawkJob(
  editionFor: string,
  level: "info" | "warn" | "error",
  stage: string | null,
  message: string,
  meta?: Record<string, unknown>
): void {
  void (async () => {
    try {
      await ensureSchema();
      await dbQuery(
        `
        INSERT INTO nighthawk_job_log (edition_for, level, stage, message, meta_json)
        VALUES ($1::date, $2, $3, $4, $5::jsonb)
        `,
        [editionFor, level, stage, message, JSON.stringify(meta ?? null)]
      );
    } catch (err) {
      console.warn("[nighthawk/job-log] failed:", err);
    }
  })();
}

export async function clearNighthawkStaging(editionFor: string): Promise<void> {
  await ensureSchema();
  await dbQuery(`DELETE FROM nighthawk_dossiers_staging WHERE edition_for = $1::date`, [editionFor]);
}

/**
 * Archive (task #129) whatever is CURRENTLY in nighthawk_dossiers_staging for this edition into
 * the durable nighthawk_scoring_history table. Callers MUST invoke this before clearNighthawkStaging
 * — it reads the same staging rows clearNighthawkStaging is about to delete, so calling it after
 * (or not at all) would archive nothing. A single INSERT...SELECT (not a fetch-then-loop-insert from
 * the app layer) so the copy is one round trip and can never race a concurrent staging write.
 * ON CONFLICT DO UPDATE (not append-only): a checkpoint-resumed build can call this more than once
 * for the same edition_for as more tickers get staged across resumes — the later, fuller archive for
 * a given ticker should win, not stack duplicate rows. Returns the archived row count for logging;
 * never throws on an empty staging table (0 rows archived is a valid, common outcome — e.g. the
 * stage_candidates-zero recap-only fallback, which clears staging before any dossier was ever staged).
 */
export async function archiveNighthawkStaging(editionFor: string): Promise<number> {
  await ensureSchema();
  const res = await dbQuery(
    `
    INSERT INTO nighthawk_scoring_history (edition_for, ticker, dossier_json, scored_json, staged_at)
    SELECT edition_for, ticker, dossier_json, scored_json, created_at
    FROM nighthawk_dossiers_staging
    WHERE edition_for = $1::date
    ON CONFLICT (edition_for, ticker) DO UPDATE SET
      dossier_json = EXCLUDED.dossier_json,
      scored_json = EXCLUDED.scored_json,
      staged_at = EXCLUDED.staged_at,
      archived_at = NOW()
    `,
    [editionFor]
  );
  return res.rowCount ?? 0;
}

/**
 * Read path for the durable archive above. Same shape as fetchStagedDossiers so callers (the
 * get_nighthawk_dossier Largo tool) can fall back to this transparently once staging is cleared for
 * that edition. Pass `ticker` to scope to one candidate (mirrors fetchStagedDossiers' find-by-ticker
 * usage); omit it to list everything archived for the edition.
 */
export async function fetchNighthawkScoringHistory(
  editionFor: string,
  ticker?: string
): Promise<
  Array<{
    ticker: string;
    dossier: Record<string, unknown>;
    scored: Record<string, unknown> | null;
    staged_at: string;
    archived_at: string;
  }>
> {
  await ensureSchema();
  const res = ticker
    ? await dbQuery(
        `
        SELECT ticker, dossier_json, scored_json, staged_at, archived_at
        FROM nighthawk_scoring_history
        WHERE edition_for = $1::date AND ticker = $2
        `,
        [editionFor, ticker.toUpperCase()]
      )
    : await dbQuery(
        `
        SELECT ticker, dossier_json, scored_json, staged_at, archived_at
        FROM nighthawk_scoring_history
        WHERE edition_for = $1::date
        ORDER BY ticker ASC
        `,
        [editionFor]
      );
  return res.rows.map((r) => ({
    ticker: String(r.ticker).toUpperCase(),
    dossier: (r.dossier_json as Record<string, unknown>) ?? {},
    scored: (r.scored_json as Record<string, unknown>) ?? null,
    staged_at: String(r.staged_at),
    archived_at: String(r.archived_at),
  }));
}

/**
 * Write ONE candidate-snapshot row (nighthawk_candidate_snapshot, see that table's own doc
 * comment above for the full rationale). Always insert, never upsert — every call from every
 * pipeline stage produces its own durable row, by design, so a later stage's write never
 * overwrites an earlier stage's. Callers decide WHEN to call this (per-stage, per-candidate);
 * this function only persists what it's given.
 */
export async function insertNighthawkCandidateSnapshot(row: {
  edition_for: string;
  ticker: string;
  stage: string;
  rank?: number | null;
  score?: number | null;
  gov_penalty?: number | null;
  rejection_reason?: string | null;
  selected_for_publish?: boolean | null;
  snapshot_json: Record<string, unknown>;
}): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `INSERT INTO nighthawk_candidate_snapshot (
      edition_for, ticker, stage, rank, score, gov_penalty,
      rejection_reason, selected_for_publish, snapshot_json
    ) VALUES ($1::date,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      row.edition_for,
      row.ticker.toUpperCase(),
      row.stage,
      row.rank ?? null,
      row.score ?? null,
      row.gov_penalty ?? null,
      row.rejection_reason ?? null,
      row.selected_for_publish ?? null,
      JSON.stringify(row.snapshot_json),
    ]
  );
}

/**
 * Bulk write path for insertNighthawkCandidateSnapshot — a single stage transition typically
 * produces one row per candidate in the pool (e.g. every scored candidate at once), and a
 * per-row round trip for a 15-90 ticker pool would be needlessly slow. Same "insert, caller
 * already decided what to write" contract; still append-only, still no upsert.
 */
export async function insertNighthawkCandidateSnapshots(
  rows: Array<{
    edition_for: string;
    ticker: string;
    stage: string;
    rank?: number | null;
    score?: number | null;
    gov_penalty?: number | null;
    rejection_reason?: string | null;
    selected_for_publish?: boolean | null;
    snapshot_json: Record<string, unknown>;
  }>
): Promise<void> {
  if (!rows.length) return;
  await ensureSchema();
  const values: unknown[] = [];
  const tuples: string[] = [];
  rows.forEach((row, i) => {
    const base = i * 9;
    tuples.push(
      `($${base + 1}::date,$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9})`
    );
    values.push(
      row.edition_for,
      row.ticker.toUpperCase(),
      row.stage,
      row.rank ?? null,
      row.score ?? null,
      row.gov_penalty ?? null,
      row.rejection_reason ?? null,
      row.selected_for_publish ?? null,
      JSON.stringify(row.snapshot_json)
    );
  });
  await dbQuery(
    `INSERT INTO nighthawk_candidate_snapshot (
      edition_for, ticker, stage, rank, score, gov_penalty,
      rejection_reason, selected_for_publish, snapshot_json
    ) VALUES ${tuples.join(",")}`,
    values
  );
}

export type NighthawkCandidateSnapshotRow = {
  id: number;
  edition_for: string;
  ticker: string;
  stage: string;
  observed_at: string;
  rank: number | null;
  score: number | null;
  gov_penalty: number | null;
  rejection_reason: string | null;
  selected_for_publish: boolean | null;
  snapshot_json: Record<string, unknown>;
  /** Phase 1.8 additive field — see the column's own migration comment. NULL until graded. */
  forward_returns?: Record<string, unknown> | null;
};

/**
 * Pure row mapper for nighthawk_candidate_snapshot — separated from the query so it's directly
 * unit-testable without Postgres (raw PG is blocked in CI/this sandbox; source-inspection +
 * pure-mapper tests are this file's established substitute, see db-swing-ledger.test.ts). Handles
 * node-pg's usual surprises: NUMERIC columns arrive as strings, not numbers; JSONB columns already
 * arrive parsed as objects, never as strings needing a second JSON.parse.
 */
export function mapNighthawkCandidateSnapshotRow(r: Record<string, unknown>): NighthawkCandidateSnapshotRow {
  return {
    id: Number(r.id),
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker).toUpperCase(),
    stage: String(r.stage),
    observed_at: isoTimestampString(r.observed_at) ?? "",
    rank: r.rank != null ? Number(r.rank) : null,
    score: r.score != null ? Number(r.score) : null,
    gov_penalty: r.gov_penalty != null ? Number(r.gov_penalty) : null,
    rejection_reason: r.rejection_reason != null ? String(r.rejection_reason) : null,
    selected_for_publish: r.selected_for_publish != null ? Boolean(r.selected_for_publish) : null,
    snapshot_json: (r.snapshot_json as Record<string, unknown>) ?? {},
    forward_returns: (r.forward_returns as Record<string, unknown>) ?? null,
  };
}

/**
 * Night Hawk Legacy Signal Intelligence — Phase 0 diagnostic read (2026-09-20, "does the
 * current ranking actually have predictive value" audit). Plain additive SELECT spanning a
 * DATE RANGE across every `edition_for`, unlike `fetchNighthawkCandidateSnapshots` above which
 * is scoped to exactly one edition. No schema change, no write, purely a wider read of the same
 * table — safe to add without touching any existing caller or existing query shape.
 *
 * Restricted to the two terminal-and-ranked stages (`rank_final`, `rejected`) by default so a
 * rank-bucket analysis isn't diluted by the earlier `discovery`/`scored`/`rank_governor` rows
 * for the SAME ticker/edition (a ticker can appear once per stage it reached — see
 * `candidate-leaderboard.ts`'s own STAGE_ORDER doc) — pass `stages` to widen this for a
 * different read.
 */
export async function fetchNighthawkCandidateSnapshotsInRange(
  startDate: string,
  endDate: string,
  opts?: { stages?: string[] }
): Promise<NighthawkCandidateSnapshotRow[]> {
  await ensureSchema();
  const stages = opts?.stages ?? ["rank_final", "rejected"];
  const res = await dbQuery(
    `SELECT id, edition_for, ticker, stage, observed_at, rank, score, gov_penalty,
            rejection_reason, selected_for_publish, snapshot_json, forward_returns
     FROM nighthawk_candidate_snapshot
     WHERE edition_for >= $1::date AND edition_for <= $2::date AND stage = ANY($3::text[])
     ORDER BY edition_for ASC, observed_at ASC, id ASC`,
    [startDate, endDate, stages]
  );
  return res.rows.map(mapNighthawkCandidateSnapshotRow);
}

/**
 * Read path for nighthawk_candidate_snapshot. Pass `stage` to scope to one pipeline stage
 * (e.g. every 'rejected' row for the night); omit it to see a ticker's/edition's full
 * stage-by-stage history. Always ordered oldest-first so a caller reconstructing "how did this
 * candidate's rank change across the pipeline" gets rows in the order the pipeline actually
 * produced them.
 */
export async function fetchNighthawkCandidateSnapshots(
  editionFor: string,
  opts?: { ticker?: string; stage?: string }
): Promise<NighthawkCandidateSnapshotRow[]> {
  await ensureSchema();
  const conditions = ["edition_for = $1::date"];
  const params: unknown[] = [editionFor];
  if (opts?.ticker) {
    params.push(opts.ticker.toUpperCase());
    conditions.push(`ticker = $${params.length}`);
  }
  if (opts?.stage) {
    params.push(opts.stage);
    conditions.push(`stage = $${params.length}`);
  }
  const res = await dbQuery(
    `SELECT id, edition_for, ticker, stage, observed_at, rank, score, gov_penalty,
            rejection_reason, selected_for_publish, snapshot_json, forward_returns
     FROM nighthawk_candidate_snapshot
     WHERE ${conditions.join(" AND ")}
     ORDER BY observed_at ASC, id ASC`,
    params
  );
  return res.rows.map(mapNighthawkCandidateSnapshotRow);
}

/**
 * Phase 1.8: candidate_snapshot rows still missing their forward-return grade, within lookback.
 * Minimal projection (id/edition_for/ticker) -- the grading pass groups by (edition_for, ticker)
 * so it fetches each session's minute bars ONCE and shares the result across every stage row for
 * that ticker that night, same efficiency shape as fetchNighthawkRowsMissingScaleOutGrade's
 * sibling query for nighthawk_play_outcomes.
 */
export async function fetchNighthawkCandidateSnapshotsMissingForwardGrade(
  lookbackDays = 21
): Promise<Array<{ id: number; edition_for: string; ticker: string }>> {
  await ensureSchema();
  const safe = Number.isFinite(lookbackDays) && lookbackDays > 0 ? Math.trunc(lookbackDays) : 21;
  const res = await dbQuery(
    `
    SELECT id, edition_for, ticker
    FROM nighthawk_candidate_snapshot
    WHERE forward_returns IS NULL
      AND edition_for >= ((NOW() AT TIME ZONE 'America/New_York')::date - ($1::int || ' days')::interval)
    ORDER BY edition_for ASC, ticker ASC
    `,
    [safe]
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    edition_for: isoDateString(r.edition_for),
    ticker: String(r.ticker),
  }));
}

/** One (stage, rejection_reason) bucket of the coverage aggregate below. `stage` is free-text
 *  (no CHECK constraint on the column, see the table's own migration comment) and
 *  `rejection_reason` is only ever non-null for rejection-shaped rows -- both are reported
 *  exactly as stored, never coerced into a fixed enum the write side doesn't actually promise. */
export type NighthawkCandidateCoverageRow = {
  stage: string;
  rejection_reason: string | null;
  n: number;
  n_graded: number;
  /** Rows carrying the `__EDITION__` sentinel ticker — a single build-level diagnostic row
   *  (bearish-posture-shadow.ts, candidates-breakout-shadow.ts) rather than a real per-ticker
   *  candidate. `candidate-forward-grade.ts`'s grading pass fetches minute bars BY TICKER, so a
   *  sentinel row can never acquire forward_returns no matter how long it waits — it isn't
   *  "stuck," it was never gradable. Counted separately so a reader can tell that apart from a
   *  real stage that genuinely isn't grading. */
  n_sentinel: number;
  n_editions: number;
  first_edition: string | null;
  last_edition: string | null;
};

/**
 * Phase 3 (2026-09-23, operator directive: "determine how we can automatically accumulate a
 * larger, trustworthy dataset of completed trade outcomes"): the coverage-by-stage read that
 * turned out to be genuinely missing when a Phase 3 evidence survey checked for one -- every
 * existing candidate_snapshot reader (rank-bucket-analysis.ts, candidate-leaderboard.ts,
 * score-signal-analysis.ts) answers a narrower question over a fixed stage subset; none report
 * how many rows exist and how many are forward-graded, broken out by EVERY real stage/reason the
 * table actually holds. A GROUP BY aggregate in Postgres, rather than fetching every row and
 * counting in JS, both scales better as the table grows and sidesteps having to maintain a
 * hand-enumerated list of "every stage the write side might use" in application code (the stage
 * column is intentionally unconstrained free-text -- see the table's own migration comment -- so
 * a JS-side allowlist would silently under-report the moment a new stage tag ships).
 */
export async function fetchNighthawkCandidateSnapshotCoverage(
  startDate: string,
  endDate: string
): Promise<NighthawkCandidateCoverageRow[]> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT stage, rejection_reason,
           COUNT(*)::int AS n,
           COUNT(forward_returns)::int AS n_graded,
           COUNT(*) FILTER (WHERE ticker = '__EDITION__')::int AS n_sentinel,
           COUNT(DISTINCT edition_for)::int AS n_editions,
           MIN(edition_for) AS first_edition,
           MAX(edition_for) AS last_edition
    FROM nighthawk_candidate_snapshot
    WHERE edition_for >= $1::date AND edition_for <= $2::date
    GROUP BY stage, rejection_reason
    ORDER BY stage ASC, rejection_reason ASC NULLS FIRST
    `,
    [startDate, endDate]
  );
  return res.rows.map(mapNighthawkCandidateCoverageRow);
}

/** Pure row mapper for the coverage aggregate -- separated from the query for the same
 *  raw-PG-is-blocked-here unit-testing reason every other mapper in this file is. */
export function mapNighthawkCandidateCoverageRow(r: Record<string, unknown>): NighthawkCandidateCoverageRow {
  return {
    stage: String(r.stage),
    rejection_reason: r.rejection_reason != null ? String(r.rejection_reason) : null,
    n: Number(r.n),
    n_graded: Number(r.n_graded),
    n_sentinel: Number(r.n_sentinel ?? 0),
    n_editions: Number(r.n_editions),
    first_edition: r.first_edition != null ? isoDateString(r.first_edition) : null,
    last_edition: r.last_edition != null ? isoDateString(r.last_edition) : null,
  };
}

/**
 * Phase 1.8: pin one candidate_snapshot row's forward-return grade, FIRST-WRITE-WINS (same
 * COALESCE + WHERE-IS-NULL discipline as pinNighthawkScaleOutGrade) -- the grade is frozen once
 * computed and must never be silently recomputed/overwritten by a later pass.
 */
export async function pinNighthawkCandidateSnapshotForwardReturns(
  id: number,
  forwardReturns: Record<string, unknown>
): Promise<void> {
  await ensureSchema();
  await dbQuery(
    `
    UPDATE nighthawk_candidate_snapshot
    SET forward_returns = COALESCE(forward_returns, $2::jsonb)
    WHERE id = $1 AND forward_returns IS NULL
    `,
    [id, JSON.stringify(forwardReturns)]
  );
}

/** Fail jobs stuck in `running` (or intermediate stage) long enough to block resume/idempotency. */
export async function failStaleNighthawkJobs(
  staleAfterMinutes?: number
): Promise<number> {
  await ensureSchema();
  const { nighthawkStaleJobIdleMinutes } = await import("@/features/nighthawk/lib/edition-stale");
  const minutes =
    staleAfterMinutes != null && Number.isFinite(staleAfterMinutes) && staleAfterMinutes > 0
      ? staleAfterMinutes
      : nighthawkStaleJobIdleMinutes();
  const res = await dbQuery<{ edition_for: string }>(
    `
    UPDATE nighthawk_jobs j
    SET status = 'failed',
        error = COALESCE(error, 'Stale running job cleared for resume'),
        updated_at = NOW()
    WHERE j.status NOT IN ('published', 'failed')
      AND j.updated_at < NOW() - ($1::text || ' minutes')::interval
      AND NOT EXISTS (
        SELECT 1
        FROM nighthawk_jobs newer
        WHERE newer.edition_for > j.edition_for
          AND newer.status = 'published'
      )
    RETURNING edition_for::text AS edition_for
    `,
    [String(minutes)]
  );
  for (const row of res.rows) {
    logNighthawkJob(String(row.edition_for), "warn", null, `Stale job marked failed after ${minutes}m idle`);
  }
  return res.rowCount ?? 0;
}

export async function fetchLatestNighthawkJob(): Promise<NighthawkJobRow | null> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, edition_for, status, current_stage, context_json, candidates_json, scored_json,
           synthesis_json, error, started_at, updated_at, published_at
    FROM nighthawk_jobs
    ORDER BY edition_for DESC, updated_at DESC, id DESC
    LIMIT 1
    `
  );
  const row = res.rows[0];
  return row ? mapNighthawkJobRow(row) : null;
}

export type CronJobRunRow = {
  id: number;
  job_key: string;
  status: string;
  started_at: string;
  duration_ms: number | null;
  message: string | null;
  meta_json: Record<string, unknown> | null;
};

function mapCronJobRunRow(row: Record<string, unknown>): CronJobRunRow {
  return {
    id: Number(row.id),
    job_key: String(row.job_key),
    status: String(row.status),
    started_at: String(row.started_at),
    duration_ms: row.duration_ms != null ? Number(row.duration_ms) : null,
    message: row.message != null ? String(row.message) : null,
    meta_json: (row.meta_json as Record<string, unknown>) ?? null,
  };
}

export async function recordCronJobRun(input: {
  job_key: string;
  status: string;
  duration_ms?: number;
  message?: string;
  meta_json?: Record<string, unknown>;
}): Promise<void> {
  await ensureSchema();
  // Routed through dbQuery (not a raw pool.query call) so this benefits from the
  // same transient-error retry `dbQuery` already gives every other write — including the exact
  // "Cannot use a pool after calling end on the pool" client-side use-after-teardown race
  // `isTransientPgError`'s own comment documents (a caller mid-flight on a pool another caller
  // just reset via `resetPoolForRetry()`, not a real DB failure). Before this fix, that race hit
  // `logCronRun`'s `try { recordCronJobRun(...) } catch { console.warn(...) }` bypass unretried —
  // confirmed live 2026-09-03: `[cron-run/spx-evaluate] log failed: Error: Cannot use a pool after
  // calling end on the pool` fired twice in ECS logs within the same RTH session, both spurious
  // (the run itself succeeded; only its own log-write raced the pool and gave up instead of
  // retrying like every other query in this file already does).
  await dbQuery(
    `
    INSERT INTO cron_job_runs (job_key, status, duration_ms, message, meta_json)
    VALUES ($1, $2, $3, $4, $5::jsonb)
    `,
    [
      input.job_key,
      input.status,
      input.duration_ms ?? null,
      input.message ?? null,
      JSON.stringify(input.meta_json ?? null),
    ]
  );

  // Retention bound (audit B.7): cron_job_runs grows one row per cron tick and
  // was unbounded. Keep 30 days of history. Sampled (~1 in 20 inserts) so the
  // hot recording path stays cheap; the prune itself is a small, generous window.
  // NOTE: timestamp column is started_at (this table has no created_at).
  if (Math.random() < 0.05) {
    try {
      await dbQuery(`DELETE FROM cron_job_runs WHERE started_at < NOW() - INTERVAL '30 days'`);
    } catch {
      // Best-effort prune; never let retention failures break run recording.
    }
  }
}

/**
 * The most recent run of ONE cron job, or null if the table holds none.
 *
 * `fetchCronJobLastRuns()` returns the latest row for EVERY job — fine for the ops dashboard,
 * wasteful for a member request that cares about a single key. More importantly, a caller asking
 * "has this writer run at all?" must not have to distinguish "key missing from a 40-row array"
 * from "array empty because the query failed"; here the absence has one shape.
 *
 * Note what a null means: no run inside the table's 30-day retention (pruned above), NOT "never".
 * Callers must bound their claim accordingly.
 */
export async function fetchLatestCronJobRun(jobKey: string): Promise<CronJobRunRow | null> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, job_key, status, started_at, duration_ms, message, meta_json
    FROM cron_job_runs
    WHERE job_key = $1
    ORDER BY started_at DESC
    LIMIT 1
    `,
    [jobKey]
  );
  const row = res.rows[0];
  return row ? mapCronJobRunRow(row) : null;
}

export async function fetchCronJobLastRuns(): Promise<CronJobRunRow[]> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT DISTINCT ON (job_key)
      id, job_key, status, started_at, duration_ms, message, meta_json
    FROM cron_job_runs
    ORDER BY job_key, started_at DESC
    `
  );
  return res.rows.map(mapCronJobRunRow);
}

/**
 * All runs across every job in the last 24h — TIME-bounded, not row-count-bounded.
 *
 * This used to be `fetchCronJobRecentRuns(48)` (`ORDER BY started_at DESC LIMIT 48`, no per-job or
 * time filter at the query level) — deleted; its only caller (`admin-cron-health.ts`, feeding a
 * `runs_24h` aggregate) now calls this instead. A flat `LIMIT 48` across the WHOLE table starves
 * any job whose neighbors fire more often: with ~48 registered crons and several on 1-5 min
 * schedules, the 48 most recent rows fleet-wide can cover a few minutes, not a day. A moderately-
 * frequent job then reads `runs_24h: {ok:0,failed:0,skipped:2}` — which looks like "barely ran
 * today" to an admin, when the job may be running perfectly on schedule and simply lost the race
 * for a slot in those 48 rows. Bounding by TIME instead returns whatever a real 24h window
 * actually contains, matching the field's own name and the `idx_cron_job_runs_key_at (job_key,
 * started_at DESC)` index this table already carries.
 */
export async function fetchCronJobRunsLast24h(): Promise<CronJobRunRow[]> {
  await ensureSchema();
  const res = await dbQuery(
    `
    SELECT id, job_key, status, started_at, duration_ms, message, meta_json
    FROM cron_job_runs
    WHERE started_at > NOW() - INTERVAL '24 hours'
    ORDER BY job_key, started_at DESC
    `
  );
  return res.rows.map(mapCronJobRunRow);
}

export async function fetchCronJobRunCount(): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::int AS count FROM cron_job_runs`
  );
  return Number(res.rows[0]?.count ?? 0);
}

/* ── Meridian report snapshots ──────────────────────────────────────────────────────── */

const MERIDIAN_TICKER_RE = /^[A-Z0-9.]{1,20}$/;

/**
 * Allowlist-and-REJECT guard for a ticker before it reaches a log line.
 *
 * `ticker` here is user-supplied: it arrives from the `id` query parameter on the event route
 * (`earnings:<TICKER>:<DATE>`), so interpolating it into a log template is a format-string and
 * log-injection sink — CodeQL flagged both on the first version of this code.
 *
 * Rejecting to a constant rather than stripping bad characters is deliberate, and mirrors
 * `safeTicker` in unusual-whales.ts: CodeQL does not recognise `String.replace()` as clearing
 * taint (it is a value transform, not a validating guard), so a strip-and-pass-through version
 * still shows up as a live alert. A `RegExp.test()` guard with a hardcoded fallback on the
 * failing branch is the shape its sanitizer recognition is built for — and it is strictly safer,
 * since a malformed ticker now never reaches the log at all.
 */
function safeLogTicker(value: string): string {
  const upper = String(value ?? "").trim().toUpperCase();
  return MERIDIAN_TICKER_RE.test(upper) ? upper : "<invalid>";
}

export type MeridianSnapshotRow = {
  day: string;
  score: number | null;
  verdict: "bullish" | "bearish" | "neutral" | null;
  confidence: string | null;
  pillars: Record<string, string> | null;
};

/**
 * Record today's read for an event. Idempotent per day — the last write of the day wins.
 *
 * Never throws. A snapshot is an observation for a panel, not part of serving the page, so a
 * write failure must not take the event detail down with it.
 */
export async function recordMeridianReportSnapshot(input: {
  ticker: string;
  eventDate: string;
  snapshotDay: string;
  score: number | null;
  verdict: string | null;
  confidence: string | null;
  pillars: Record<string, string> | null;
}): Promise<void> {
  if (!dbConfigured()) return;
  try {
    await dbQuery(
      `INSERT INTO meridian_report_snapshots
         (ticker, event_date, snapshot_day, score, verdict, confidence, pillars)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (ticker, event_date, snapshot_day) DO UPDATE SET
         score = EXCLUDED.score,
         verdict = EXCLUDED.verdict,
         confidence = EXCLUDED.confidence,
         pillars = EXCLUDED.pillars,
         captured_at = NOW()`,
      [
        input.ticker.trim().toUpperCase(),
        input.eventDate,
        input.snapshotDay,
        input.score,
        input.verdict,
        input.confidence,
        input.pillars ? JSON.stringify(input.pillars) : null,
      ]
    );
  } catch (err) {
    console.warn(`[meridian-snapshot] write failed for ${safeLogTicker(input.ticker)}:`, err instanceof Error ? err.message : err);
  }
}

/** Day series for one event, oldest first. Empty on any failure — the panel simply hides. */
export async function readMeridianReportSnapshots(
  ticker: string,
  eventDate: string,
  limitDays = 30
): Promise<MeridianSnapshotRow[]> {
  if (!dbConfigured()) return [];
  try {
    const res = await dbQuery(
      `SELECT snapshot_day, score, verdict, confidence, pillars
         FROM meridian_report_snapshots
        WHERE ticker = $1 AND event_date = $2
        ORDER BY snapshot_day DESC
        LIMIT $3`,
      [ticker.trim().toUpperCase(), eventDate, Math.min(120, Math.max(2, limitDays))]
    );
    return res.rows
      .map((r: Record<string, unknown>) => ({
        day: String(r.snapshot_day instanceof Date ? r.snapshot_day.toISOString().slice(0, 10) : r.snapshot_day).slice(0, 10),
        score: r.score == null ? null : Number(r.score),
        verdict: (r.verdict ?? null) as MeridianSnapshotRow["verdict"],
        confidence: (r.confidence ?? null) as string | null,
        pillars: (r.pillars ?? null) as Record<string, string> | null,
      }))
      .reverse();
  } catch (err) {
    console.warn(`[meridian-snapshot] read failed for ${safeLogTicker(ticker)}:`, err instanceof Error ? err.message : err);
    return [];
  }
}

/* ── Meridian estimate-revision history ─────────────────────────────────────────────── */

export type MeridianEstimateRevisionRow = {
  ticker: string;
  company_name: string | null;
  date: string;
  last_updated: string;
  change_kind: "eps" | "revenue" | "date_status" | "print" | "calendar";
  eps_delta: number | null;
  revenue_delta_pct: number | null;
  estimated_eps: number | null;
  estimated_revenue: number | null;
  headline: string;
};

/**
 * Persist ONE detected estimate revision so it survives past the single ~20-min cached build
 * that emitted it. `diffEstimateRevisionTimeline`'s Redis snapshot advances the moment it diffs a
 * row, so without this the SAME revision can never be re-emitted by a later build (see the table
 * comment in runMigrations). Fire-and-forget from the caller, mirroring `recordMeridianReportSnapshot`;
 * never throws. ON CONFLICT DO NOTHING — a re-diffed row (overlapping cache windows racing, or the
 * same Benzinga row re-observed before the Redis snapshot has propagated) writes an identical row.
 */
export async function recordMeridianEstimateRevision(entry: MeridianEstimateRevisionRow): Promise<void> {
  if (!dbConfigured()) return;
  try {
    await dbQuery(
      `INSERT INTO meridian_estimate_revisions
         (ticker, event_date, change_kind, revised_at, company_name, eps_delta, revenue_delta_pct, estimated_eps, estimated_revenue, headline)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (ticker, event_date, change_kind, revised_at) DO NOTHING`,
      [
        entry.ticker.trim().toUpperCase(),
        entry.date,
        entry.change_kind,
        entry.last_updated,
        entry.company_name,
        entry.eps_delta,
        entry.revenue_delta_pct,
        entry.estimated_eps,
        entry.estimated_revenue,
        entry.headline,
      ]
    );
  } catch (err) {
    console.warn(
      `[meridian-est-revisions] write failed for ${safeLogTicker(entry.ticker)}:`,
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Recent revision history across ALL tickers, newest first — this is what turns the market-wide
 * `estimate_revision_timeline` panel from a momentary sample into an actual timeline: the caller
 * merges this with the current build's live diff, so a member landing outside the one build that
 * detected a revision still sees it until it ages out of `sinceIso`. Empty on any failure — the
 * panel simply falls back to whatever the live diff found this build.
 */
export async function readRecentMeridianEstimateRevisions(
  sinceIso: string,
  limit = 24
): Promise<MeridianEstimateRevisionRow[]> {
  if (!dbConfigured()) return [];
  try {
    const res = await dbQuery(
      `SELECT ticker, event_date, change_kind, revised_at, company_name, eps_delta, revenue_delta_pct, estimated_eps, estimated_revenue, headline
         FROM meridian_estimate_revisions
        WHERE revised_at >= $1
        ORDER BY revised_at DESC
        LIMIT $2`,
      [sinceIso, Math.min(200, Math.max(1, limit))]
    );
    return res.rows.map((r: Record<string, unknown>) => ({
      ticker: String(r.ticker),
      company_name: (r.company_name ?? null) as string | null,
      date: String(r.event_date instanceof Date ? r.event_date.toISOString().slice(0, 10) : r.event_date).slice(0, 10),
      last_updated: r.revised_at instanceof Date ? r.revised_at.toISOString() : String(r.revised_at),
      change_kind: r.change_kind as MeridianEstimateRevisionRow["change_kind"],
      eps_delta: r.eps_delta == null ? null : Number(r.eps_delta),
      revenue_delta_pct: r.revenue_delta_pct == null ? null : Number(r.revenue_delta_pct),
      estimated_eps: r.estimated_eps == null ? null : Number(r.estimated_eps),
      estimated_revenue: r.estimated_revenue == null ? null : Number(r.estimated_revenue),
      headline: String(r.headline),
    }));
  } catch (err) {
    console.warn(`[meridian-est-revisions] read failed:`, err instanceof Error ? err.message : err);
    return [];
  }
}
