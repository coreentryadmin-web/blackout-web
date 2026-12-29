// Runner Hunt — live loop. Each tick (cron every minute in market hours, plus lazily when the
// panel is viewed): read the last 20 min of SPX/TSLA/META options flow, log any contract that
// qualifies under runner-hunt-logic.ts, then re-price every open alert from its own minute bars
// (peak = best 1-min CLOSE after the alert, the same conservative measure the study used — a
// single wick print does not count as "reached $10"). After the close the same pass grades the
// day's alerts once and freezes them.
import { dbConfigured, dbQuery } from "@/lib/db";
import { getFlowTape } from "@/lib/platform/flow-service";
import { fetchIndexSnapshots, fetchOptionMinuteBars, fetchStockSnapshots } from "@/lib/providers/polygon";
import { isEtCashRth } from "@/lib/et-market-hours";
import { todayEt, isTradingDayEt } from "@/features/nighthawk/lib/session";
import { etStamp } from "@/lib/largo/temporal/bar-session-date";
import { postDiscordWebhook } from "@/lib/discord-post";
import { formatRunnerDiscord, runnerMilestones, runnerWebhookUrl, type RunnerDiscordKind } from "./runner-hunt-discord";
import {
  RUNNER_BASELINE_HIT10,
  RUNNER_RULES,
  detectRunners,
  etMinutesOfDay,
  runnerStats,
  runnerStatus,
  type RunnerFlowRow,
  type RunnerStatus,
  type RunnerUnderlying,
  sessionYmd,
} from "./runner-hunt-logic";

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

type AlertRow = {
  id: string;
  session_date: string;
  occ: string;
  underlying: string;
  side: string;
  strike: string;
  entry_price: string;
  flow_premium: string;
  prints: number;
  otm_pct: string | null;
  alerted_at: string;
  last_price: string | null;
  peak_price: string | null;
  peak_at: string | null;
  graded: boolean;
};

const num = (v: string | number | null | undefined) => (v == null ? null : Number(v));

async function spots(): Promise<Partial<Record<RunnerUnderlying, number>>> {
  const [s, i] = await Promise.all([within(fetchStockSnapshots(["TSLA", "META"]), 5_000), within(fetchIndexSnapshots(["I:SPX"]), 5_000)]);
  return {
    SPX: i?.["I:SPX"]?.price ?? undefined,
    TSLA: s?.TSLA?.price ?? undefined,
    META: s?.META?.price ?? undefined,
  };
}

const FLOW_TICKERS = ["SPXW", "SPX", "TSLA", "META"] as const;

/** Flow for the runner set. `sinceHours` widens the read for a replay; `fetched` reports per-ticker
 *  row counts (-1 = the read timed out / failed) so a quiet tape and a broken read never look alike. */
async function recentFlow(sinceHours = 1): Promise<{ rows: RunnerFlowRow[]; fetched: Record<string, number> }> {
  const sets = await Promise.all(
    FLOW_TICKERS.map((t) => within(getFlowTape({ ticker: t, since_hours: sinceHours, limit: 500, order: "recent" }), 12_000))
  );
  const fetched: Record<string, number> = {};
  FLOW_TICKERS.forEach((t, i) => (fetched[t] = sets[i] ? sets[i]!.length : -1));
  return { rows: sets.flatMap((rows) => (rows ?? []) as RunnerFlowRow[]), fetched };
}

/** Re-price one alert from its own minute bars: best close after the alert, and the latest close. */
async function priceAlert(a: AlertRow): Promise<{ last: number; peak: number; peakAt: string } | null> {
  // The minute-bars URL needs YYYY-MM-DD; passing the raw pg Date put "Thu Dec 24 2026 …" in the
  // path, so every re-price silently came back empty and alerts never tracked a peak (2026-12-24).
  const day = sessionYmd(a.session_date);
  const bars = await within(fetchOptionMinuteBars(a.occ, day, day), 6_000);
  if (!bars?.length) return null;
  const since = new Date(a.alerted_at as unknown as string).getTime() - 60_000;
  const after = bars.filter((b): b is typeof b & { t: number } => b.t != null && b.t >= since && Number.isFinite(b.c) && b.c > 0);
  if (!after.length) return null;
  let peak = after[0];
  for (const b of after) if (b.c > peak.c) peak = b;
  return { last: after[after.length - 1].c, peak: peak.c, peakAt: new Date(peak.t).toISOString() };
}

async function updatePrices(rows: AlertRow[], grade: boolean): Promise<number> {
  let n = 0;
  await Promise.all(
    rows.map(async (a) => {
      const p = await priceAlert(a);
      if (!p && !grade) return;
      await dbQuery(
        `UPDATE nighthawk_runner_alerts
            SET last_price = COALESCE($2, last_price),
                peak_price = GREATEST(COALESCE(peak_price, entry_price), COALESCE($3, entry_price)),
                peak_at = CASE WHEN $3 IS NOT NULL AND $3 > COALESCE(peak_price, entry_price) THEN $4::timestamptz ELSE peak_at END,
                graded = graded OR $5,
                graded_at = CASE WHEN $5 AND NOT graded THEN NOW() ELSE graded_at END
          WHERE id = $1`,
        [a.id, p?.last ?? null, p?.peak ?? null, p?.peakAt ?? null, grade]
      );
      n++;
    })
  );
  return n;
}

const CLAIM_COL: Record<RunnerDiscordKind, string> = { alert: "discord_alert_at", tripled: "discord_3x_at", hit10: "discord_10_at" };

/** Post today's un-sent Runner Hunt messages to #nighthawk. Each (contract, kind) is claimed with an
 *  atomic UPDATE … WHERE col IS NULL RETURNING before posting, so overlapping ticks/replicas can
 *  never double-post. No webhook configured → no-op (nothing claimed, so it sends once it's set).
 *  Alerts older than 30 min are not announced late; milestones post whenever first reached. */
async function notifyDiscord(today: string): Promise<void> {
  const url = runnerWebhookUrl();
  if (!url) return;
  const { rows } = await dbQuery<AlertRow & { discord_alert_at: string | null; discord_3x_at: string | null; discord_10_at: string | null }>(
    `SELECT * FROM nighthawk_runner_alerts
      WHERE session_date = $1 AND (discord_alert_at IS NULL OR discord_3x_at IS NULL OR discord_10_at IS NULL)
      ORDER BY alerted_at`,
    [today]
  );
  for (const r of rows) {
    const input = {
      underlying: r.underlying,
      side: r.side,
      strike: Number(r.strike),
      entry_price: Number(r.entry_price),
      peak_price: num(r.peak_price),
      flow_premium: Number(r.flow_premium),
      prints: r.prints,
      otm_pct: num(r.otm_pct),
      alerted_at: new Date(r.alerted_at as unknown as string).toISOString(),
    };
    const m = runnerMilestones(input);
    const fresh = Date.now() - Date.parse(input.alerted_at) <= 30 * 60_000;
    const kinds: RunnerDiscordKind[] = [];
    if (!r.discord_alert_at && fresh) kinds.push("alert");
    if (!r.discord_10_at && m.hit10) kinds.push("hit10");
    else if (!r.discord_3x_at && m.tripled) kinds.push("tripled");
    for (const kind of kinds) {
      const col = CLAIM_COL[kind];
      const claim = await dbQuery(
        `UPDATE nighthawk_runner_alerts SET ${col} = NOW() WHERE id = $1 AND ${col} IS NULL RETURNING id`,
        [r.id]
      );
      if (!claim.rowCount) continue;
      // A $10 hit also settles the 3x milestone so it is never posted after the bigger news.
      if (kind === "hit10") {
        await dbQuery(`UPDATE nighthawk_runner_alerts SET discord_3x_at = COALESCE(discord_3x_at, NOW()) WHERE id = $1`, [r.id]);
      }
      const ok = await postDiscordWebhook(url, formatRunnerDiscord(kind, input), `runner-${kind}`);
      if (!ok) {
        // Release the claim so the next tick retries.
        await dbQuery(`UPDATE nighthawk_runner_alerts SET ${col} = NULL WHERE id = $1`, [r.id]);
      }
    }
  }
}

export type RunnerTickDiag = { fetched: Record<string, number>; zero_dte: number; in_band: number; candidates: number; candidate_occs: string[] };
export type RunnerTickResult = { ok: true; skipped?: boolean; reason?: string; logged: number; repriced: number; graded: number; diag?: RunnerTickDiag; dry_run?: boolean };

/** One Runner Hunt pass. Safe to call often: inserts are idempotent per (session, contract). */
/**
 * @param opts.dryRun replay mode for diagnosis: evaluate the rules as of `now` (a past moment) over
 *   the flow that existed then, report what WOULD fire, and write nothing.
 */
export async function runRunnerHuntTick(now = new Date(), opts: { dryRun?: boolean } = {}): Promise<RunnerTickResult> {
  if (!dbConfigured()) return { ok: true, skipped: true, reason: "no database", logged: 0, repriced: 0, graded: 0 };
  const today = todayEt(now);
  if (!isTradingDayEt(today)) return { ok: true, skipped: true, reason: `non-trading day (${today})`, logged: 0, repriced: 0, graded: 0 };

  let logged = 0;
  let diag: RunnerTickDiag | undefined;
  if (isEtCashRth(now)) {
    const ageH = Math.max(0, (Date.now() - now.getTime()) / 3_600_000);
    const [{ rows: allRows, fetched }, spot] = await Promise.all([recentFlow(Math.ceil(1 + ageH)), spots()]);
    // Replay: only prints that existed at `now`.
    const rows = opts.dryRun ? allRows.filter((r) => Date.parse(r.alerted_at) <= now.getTime()) : allRows;
    const found = detectRunners(rows, { today, nowMs: now.getTime(), spots: spot });
    const zero = rows.filter((r) => r.expiry === today);
    diag = {
      fetched,
      zero_dte: zero.length,
      in_band: zero.filter((r) => Number(r.fill_price) >= 1 && Number(r.fill_price) <= 3).length,
      candidates: found.length,
      candidate_occs: found.slice(0, 8).map((c) => `${c.occ}@${c.entry_price}`),
    };
    if (opts.dryRun) return { ok: true, dry_run: true, logged: 0, repriced: 0, graded: 0, diag };
    for (const c of found) {
      const r = await dbQuery(
        `INSERT INTO nighthawk_runner_alerts
           (session_date, occ, underlying, side, strike, entry_price, flow_premium, prints, otm_pct, alerted_at, last_price, peak_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW(),$6,$6)
         ON CONFLICT (session_date, occ) DO NOTHING`,
        [today, c.occ, c.underlying, c.side, c.strike, c.entry_price, c.flow_premium, c.prints, c.otm_pct]
      );
      logged += r.rowCount ?? 0;
    }
  }

  // Re-price today's open alerts during the session; after 16:02 ET grade them once and freeze.
  const afterClose = etMinutesOfDay(now.getTime()) >= 16 * 60 + 2;
  const open = await dbQuery<AlertRow>(
    `SELECT * FROM nighthawk_runner_alerts WHERE session_date = $1 AND graded = FALSE ORDER BY alerted_at`,
    [today]
  );
  // Any older session left ungraded (missed close tick) gets graded too.
  const stale = await dbQuery<AlertRow>(
    `SELECT * FROM nighthawk_runner_alerts WHERE session_date < $1 AND graded = FALSE ORDER BY alerted_at LIMIT 50`,
    [today]
  );
  const repriced = await updatePrices(open.rows, afterClose);
  const gradedStale = await updatePrices(stale.rows, true);
  await notifyDiscord(today).catch((err) => console.error("[runner-hunt] discord notify failed:", err));
  return { ok: true, logged, repriced, graded: (afterClose ? open.rows.length : 0) + gradedStale, diag };
}

export type RunnerAlertView = {
  occ: string;
  underlying: string;
  side: "C" | "P";
  strike: number;
  entry_price: number;
  last_price: number | null;
  peak_price: number | null;
  peak_multiple: number | null;
  flow_premium: number;
  prints: number;
  otm_pct: number | null;
  alerted_at: string;
  peak_at: string | null;
  status: RunnerStatus;
};

export type RunnerHuntPayload = {
  as_of: string;
  session_date: string;
  live: boolean;
  rules: typeof RUNNER_RULES;
  baseline: typeof RUNNER_BASELINE_HIT10;
  today: RunnerAlertView[];
  record: ReturnType<typeof runnerStats> & { days: number };
  recent: RunnerAlertView[];
};

function toView(a: AlertRow): RunnerAlertView {
  const entry = Number(a.entry_price);
  const peak = num(a.peak_price);
  const graded = Boolean(a.graded);
  return {
    occ: a.occ,
    underlying: a.underlying,
    side: a.side === "P" ? "P" : "C",
    strike: Number(a.strike),
    entry_price: entry,
    last_price: num(a.last_price),
    peak_price: peak,
    peak_multiple: peak != null && entry > 0 ? Number((peak / entry).toFixed(2)) : null,
    flow_premium: Number(a.flow_premium),
    prints: Number(a.prints),
    otm_pct: num(a.otm_pct),
    alerted_at: new Date(a.alerted_at).toISOString(),
    peak_at: a.peak_at ? new Date(a.peak_at).toISOString() : null,
    status: runnerStatus({ entry_price: entry, peak_price: peak, last_price: num(a.last_price), graded }),
  };
}

let lazyTickAt = 0;
let cache: { at: number; value: RunnerHuntPayload } | null = null;

/** Panel payload: today's alerts + the graded record. Also drives a tick at most every 45s while viewed. */
export async function getRunnerHunt(days = 60): Promise<RunnerHuntPayload> {
  const now = new Date();
  if (cache && Date.now() - cache.at < 10_000) return cache.value;
  if (isEtCashRth(now) && Date.now() - lazyTickAt > 45_000) {
    lazyTickAt = Date.now();
    await within(runRunnerHuntTick(now), 12_000);
  }
  const today = todayEt(now);
  const empty = { graded: 0, hit10: 0, tripled: 0, hit10_rate: null, tripled_rate: null, spx_graded: 0, spx_hit10_rate: null };
  if (!dbConfigured()) {
    return { as_of: etStamp(Date.now()) ?? "", session_date: today, live: isEtCashRth(now), rules: RUNNER_RULES, baseline: RUNNER_BASELINE_HIT10, today: [], record: { ...empty, days }, recent: [] };
  }
  const [t, hist] = await Promise.all([
    dbQuery<AlertRow>(`SELECT * FROM nighthawk_runner_alerts WHERE session_date = $1 ORDER BY alerted_at DESC LIMIT 60`, [today]),
    dbQuery<AlertRow>(
      `SELECT * FROM nighthawk_runner_alerts WHERE session_date >= (CURRENT_DATE - $1::int) ORDER BY alerted_at DESC LIMIT 2000`,
      [days]
    ),
  ]);
  const histRows = hist.rows.map((r) => ({ underlying: r.underlying, entry_price: Number(r.entry_price), peak_price: num(r.peak_price), graded: Boolean(r.graded) }));
  const value: RunnerHuntPayload = {
    as_of: etStamp(Date.now()) ?? "",
    session_date: today,
    live: isEtCashRth(now),
    rules: RUNNER_RULES,
    baseline: RUNNER_BASELINE_HIT10,
    today: t.rows.map(toView),
    record: { ...runnerStats(histRows), days },
    recent: hist.rows.filter((r) => r.graded).slice(0, 12).map(toView),
  };
  cache = { at: Date.now(), value };
  return value;
}
