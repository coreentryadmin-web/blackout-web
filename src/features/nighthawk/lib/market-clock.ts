import { getEarlyCloseMinutes } from "@/features/spx/lib/spx-play-session-guards";
import { isTradingDayEt, nextTradingDayEt } from "@/features/nighthawk/lib/session";

const OPEN = 9.5 * 3600;
const two = (n: number) => String(n).padStart(2, "0");
const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function newYork(at: number): { ymd: string; secs: number; time: string } {
  const p = Object.fromEntries(parts.formatToParts(at).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, secs: Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second), time: `${p.hour}:${p.minute}:${p.second}` };
}

/** 9:30 in New York on that day, whichever side of the clock change it falls. */
function openOf(ymd: string): number {
  const winter = Date.parse(`${ymd}T09:30:00-05:00`);
  return newYork(winter).secs === OPEN ? winter : Date.parse(`${ymd}T09:30:00-04:00`);
}

const span = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${two(m % 60)}m` : `${m % 60}m`;
};

export type MarketClock = { time: string; inSession: boolean; label: "To close" | "Opens in"; left: string };

/** New York time and how long until the next bell. Knows weekends, holidays and early closes. */
export function marketClock(now: Date): MarketClock {
  const ny = newYork(now.getTime());
  const trading = isTradingDayEt(ny.ymd);
  const close = (getEarlyCloseMinutes(now) ?? 16 * 60) * 60;
  if (trading && ny.secs >= OPEN && ny.secs < close) return { time: ny.time, inSession: true, label: "To close", left: span((close - ny.secs) * 1000) };
  const next = trading && ny.secs < OPEN ? ny.ymd : nextTradingDayEt(ny.ymd);
  return { time: ny.time, inSession: false, label: "Opens in", left: span(openOf(next) - now.getTime()) };
}
