import type { CommandAlert } from "@/lib/command-center/parse-alert";

const TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const SHORT = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });

export const etTime = (iso: string) => TIME.format(new Date(iso));
/** YYYY-MM-DD in New York. */
export const etDay = (iso: string) => DAY.format(new Date(iso));
/** Time today, date and time otherwise. */
export const etStamp = (iso: string) => (etDay(iso) === etDay(new Date().toISOString()) ? etTime(iso) : `${SHORT.format(new Date(iso))}, ${etTime(iso)}`);

export const contractLabel = (a: CommandAlert) => `${a.ticker} ${a.strike}${a.side === "call" ? "C" : "P"}${a.expiry ? ` ${a.expiry}` : ""}`;
export const ACTION = { open: "Opened", close: "Closed", expired: "Expired" } as const;

export function alertDetail(a: CommandAlert): string {
  const parts: string[] = [ACTION[a.action]];
  if (a.qty != null) parts.push(String(a.qty));
  if (a.price != null) parts.push(`${a.action === "expired" ? "worth" : "at"} $${a.price.toFixed(2)}`);
  return parts.join(" ");
}
export const pctLabel = (p: number) => `${p > 0 ? "+" : ""}${p}%`;
