import type { Mark } from "@/lib/command-center/marks";
import type { TradeEvent } from "@/lib/command-center/parse-alert";
import type { Trade } from "@/lib/command-center/trades";

const TZ = "America/New_York";
const TIME = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const SHORT = new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const LONG = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "long", month: "long", day: "numeric" });

export const etTime = (iso: string | number) => TIME.format(new Date(iso));
export const etDay = (iso: string | number) => DAY.format(new Date(iso));
export const etShort = (iso: string | number) => SHORT.format(new Date(iso));
/** The time if it was today, the date otherwise. */
export const brief = (iso: string, now: number) => (etDay(iso) === etDay(now) ? etTime(iso) : etShort(iso));
export function dayTitle(iso: string, now: number): string {
  const d = etDay(iso);
  if (d === etDay(now)) return "Today";
  return d === etDay(now - 86_400_000) ? "Yesterday" : LONG.format(new Date(iso));
}
export function ago(iso: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  if (m < 60 * 12 && etDay(iso) === etDay(now)) return `${Math.floor(m / 60)}h ago`;
  return brief(iso, now);
}

/** "2026-12-31" → "12/31", or "0DTE" when that is today. */
export function expiryLabel(expiry: string | null, now: number): string {
  if (!expiry) return "";
  return expiry === etDay(now) ? "0DTE" : `${Number(expiry.slice(5, 7))}/${Number(expiry.slice(8))}`;
}
export const contract = (t: Pick<Trade, "ticker" | "strike" | "side">) => `${t.ticker} ${t.strike}${t.side === "call" ? "C" : "P"}`;
export const money = (v: number) => `$${v.toFixed(v >= 0.1 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? 2 : 3)}`;
export const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v) >= 100 ? Math.round(Math.abs(v)) : Math.round(Math.abs(v) * 10) / 10}%`;
export const gain = (price: number, entry: number) => (price / entry - 1) * 100;
export const VERB: Record<TradeEvent["kind"], string> = { open: "Bought", add: "Added", trim: "Trimmed", close: "Closed", expired: "Expired", update: "Update" };

const TONES = ["#6b5a2a", "#3f5266", "#5f4034", "#445438", "#574463", "#2f5753"];
export const tone = (name: string) => TONES[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
export const initial = (name: string) => (name.normalize("NFKD").match(/[A-Za-z0-9]/)?.[0] ?? "?").toUpperCase();
export const sign = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.05 ? undefined : v > 0 ? "up" : "down");

/** How an open trade is doing: by its latest price, or else by what the trader last said. */
export function change(t: Trade, mark: Mark | undefined): number | null {
  if (mark && t.entry) return gain(mark.price, t.entry);
  return t.steps.filter((x) => x.pct != null).at(-1)?.pct ?? null;
}
/** Wins and losses on trades that ended today. */
export function today(trades: Trade[], now: number): { won: number; lost: number } {
  const d = etDay(now);
  const done = trades.filter((t) => t.status === "closed" && etDay(t.updatedAt) === d);
  const won = done.filter((t) => (t.pct != null ? t.pct > 0 : t.outcome === "win")).length;
  return { won, lost: done.filter((t) => (t.pct != null ? t.pct < 0 : t.outcome === "loss")).length };
}
