import { fetchIndexMinuteBars, fetchIndexSnapshots, fetchStockMinuteBars, fetchStockSnapshots } from "@/lib/providers/polygon";
import { getFlowTape } from "@/lib/platform/flow-service";
import { etStamp } from "@/lib/largo/temporal/bar-session-date";
import { buildRadarTicker, buildSignals, lastSessionDate, sampleCloses, withHeat, type RadarFlowRow, type RadarPayload } from "./radar-build";

/** The names on the Night Hawk radar: the Magnificent 7 plus SPX. */
export const RADAR_TICKERS = ["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "SPX"] as const;
const INDEX = new Set(["SPX"]);

function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

let sparkCache: { day: string; at: number; data: Record<string, number[]> } | null = null;

async function sparklines(day: string): Promise<Record<string, number[]>> {
  if (sparkCache && sparkCache.day === day && Date.now() - sparkCache.at < 60_000) return sparkCache.data;
  const out: Record<string, number[]> = {};
  await Promise.all(
    RADAR_TICKERS.map(async (t) => {
      const bars = await within(INDEX.has(t) ? fetchIndexMinuteBars(`I:${t}`, day, day) : fetchStockMinuteBars(t, day, day), 6_000);
      out[t] = sampleCloses(bars ?? [], 60);
    })
  );
  sparkCache = { day, at: Date.now(), data: out };
  return out;
}

async function build(): Promise<RadarPayload> {
  const day = lastSessionDate(new Date());
  const stocks = RADAR_TICKERS.filter((t) => !INDEX.has(t));
  const [sq, iq, spark, flows] = await Promise.all([
    within(fetchStockSnapshots([...stocks]), 6_000),
    within(fetchIndexSnapshots(["SPX"]), 6_000),
    sparklines(day),
    Promise.all(
      RADAR_TICKERS.map(async (t) => {
        // SPX options print as SPXW on the tape.
        const rows = await within(getFlowTape({ ticker: t === "SPX" ? "SPXW" : t, since_hours: 72, limit: 80, order: "recent" }), 6_000);
        return [t, (rows ?? []) as RadarFlowRow[]] as const;
      })
    ),
  ]);
  const flowBy = new Map(flows);
  const tickers = RADAR_TICKERS.map((t) => {
    const q = INDEX.has(t) ? iq?.[t] : sq?.[t];
    return buildRadarTicker(t, q ? { price: q.price, change_pct: q.change_pct ?? null } : null, flowBy.get(t) ?? [], spark[t] ?? []);
  });
  return { as_of: etStamp(Date.now()) ?? "", session_date: day, tickers: withHeat(tickers), signals: buildSignals(flows.flatMap(([t, rows]) => rows.map((r) => ({ ...r, radar: t }))), 24) };
}

let cache: { at: number; value: RadarPayload } | null = null;
let inflight: Promise<RadarPayload> | null = null;

/** Mag 7 + SPX radar: live quotes, intraday sparkline and recent options flow. Cached 8s. */
export async function getNightHawkRadar(): Promise<RadarPayload> {
  if (cache && Date.now() - cache.at < 8_000) return cache.value;
  inflight ??= build()
    .then((value) => {
      cache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}
