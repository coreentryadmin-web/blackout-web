export type ChartBar = { t: number; o: number; h: number; l: number; c: number };

const ET = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** Minutes after midnight in New York, so daylight saving is always right. */
export function etMinutes(ms: number): number {
  const p = ET.formatToParts(ms);
  const get = (k: string) => Number(p.find((x) => x.type === k)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}
export const OPEN_MIN = 9 * 60 + 30;
export const CLOSE_MIN = 16 * 60;

/** Regular-hours minute bars → 5-minute candles. */
export function toFiveMinute(bars: (Omit<ChartBar, "t"> & { t?: number })[]): ChartBar[] {
  const out: ChartBar[] = [];
  for (const b of bars) {
    if (b.t == null || !Number.isFinite(b.t)) continue;
    const m = etMinutes(b.t);
    if (m < OPEN_MIN || m >= CLOSE_MIN || ![b.o, b.h, b.l, b.c].every(Number.isFinite)) continue;
    const t = Math.floor(b.t / 300_000) * 300_000;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
    } else out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c });
  }
  return out;
}

const INDEX: Record<string, string> = { SPX: "I:SPX", SPXW: "I:SPX", NDX: "I:NDX", NDXP: "I:NDX", RUT: "I:RUT", VIX: "I:VIX" };
export const indexSymbol = (ticker: string): string | null => INDEX[ticker] ?? null;
