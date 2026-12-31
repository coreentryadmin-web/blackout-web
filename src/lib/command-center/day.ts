import { isTradingDayEt } from "@/features/nighthawk/lib/session";
import { CLOSE_MIN, OPEN_MIN, etMinutes } from "./bars";
import { etDay } from "./parse-alert";
import { lastSale, type Trade } from "./trades";

/** The day a trade ended. An expired one ended with its contract, whenever the bot got round to saying so. */
export function endDay(t: Trade): string | null {
  if (t.status !== "closed") return null;
  const x = lastSale(t);
  return x?.kind === "expired" && t.expiry ? t.expiry : etDay(x?.at ?? t.updatedAt);
}
export const won = (t: Trade): boolean | null => (t.pct != null && t.pct !== 0 ? t.pct > 0 : t.outcome ? t.outcome === "win" : null);

export function score(trades: Trade[], day: string): { won: number; lost: number; ended: Trade[]; best: Trade | null } {
  const ended = trades.filter((t) => endDay(t) === day).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const best = ended.filter((t) => (t.pct ?? 0) > 0).sort((a, b) => b.pct! - a.pct!)[0] ?? null;
  return { won: ended.filter((t) => won(t) === true).length, lost: ended.filter((t) => won(t) === false).length, ended, best };
}

/** Today from the opening bell on; before it, on weekends and on holidays the last day with trades. */
export function shownDay(trades: Trade[], now: number): string {
  const today = etDay(now);
  if (isTradingDayEt(today) && etMinutes(now) >= OPEN_MIN) return today;
  const days = trades.flatMap((t) => [etDay(t.openedAt), endDay(t) ?? ""]).filter((d) => d && d <= today && isTradingDayEt(d));
  return days.sort().at(-1) ?? today;
}

const LENGTH = CLOSE_MIN - OPEN_MIN;
/** How far through the trading day, 0 to 100. Early and late posts sit at the edges. */
export const along = (iso: string | number) => (Math.min(LENGTH, Math.max(0, etMinutes(new Date(iso).getTime()) - OPEN_MIN)) / LENGTH) * 100;

/** The room a name needs, as a share of the day's width. */
export const LABEL = 28;

export type Bar = { trade: Trade; from: number; to: number; open: boolean };
/** Where a bar's name goes: on it, or beside it, on the left when it ended too late for the right. */
export const nameAt = (b: Pick<Bar, "from" | "to">, label = LABEL): "on" | "right" | "left" => (b.to - b.from >= label ? "on" : b.to + label <= 100 ? "right" : "left");
const room = (b: Bar, label: number): [number, number] => {
  const at = nameAt(b, label);
  return [at === "left" ? b.from - label : b.from, at === "right" ? b.to + label : b.to];
};
export type TraderDay = { channel: string; trader: string; lanes: Bar[][] };

/** Each trader's day as rows of bars from buy to sell. `label`: see LABEL. */
export function traderDays(trades: Trade[], day: string, label = LABEL): TraderDay[] {
  const out = new Map<string, TraderDay>();
  const items = trades
    .flatMap((t): Bar[] => {
      const end = endDay(t);
      const began = etDay(t.openedAt) === day;
      if (end !== day && !(began && t.status === "open")) return [];
      const x = lastSale(t);
      return [{ trade: t, from: began ? along(t.openedAt) : 0, to: end === day && x?.kind !== "expired" ? along(x?.at ?? t.updatedAt) : 100, open: t.status === "open" }];
    })
    .sort((a, b) => a.from - b.from);
  for (const b of items) {
    const g = out.get(b.trade.channel_id) ?? { channel: b.trade.channel_id, trader: b.trade.trader, lanes: [] };
    out.set(g.channel, g);
    const free = (l: Bar[]) => l.every((x) => room(x, label)[1] <= room(b, label)[0] || room(b, label)[1] <= room(x, label)[0]);
    const lane = g.lanes.find(free);
    if (lane) lane.push(b);
    else g.lanes.push([b]);
  }
  return [...out.values()].sort((a, b) => b.lanes.flat().length - a.lanes.flat().length);
}
