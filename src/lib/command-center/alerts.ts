import { dbQuery } from "@/lib/db";
import { sharedCacheSetNx } from "@/lib/shared-cache";
import { ensureDevices, push, pushKeys, type Device, type Push } from "./push";
import { ensureTaps } from "./taps";
import { lastSale, type Trade, type TradeStep } from "./trades";

/** What just happened to a trade. "some": part of it was sold. "out": all of it, or it expired. */
export type News = { key: string; what: "bought" | "some" | "out"; trade: Trade; step?: TradeStep };

export function newsIn(trades: Trade[], since: number): News[] {
  return trades.flatMap((t): News[] => {
    const sale = lastSale(t);
    if (sale && Date.parse(sale.at) >= since) return [{ key: `${t.id}:${sale.kind}:${sale.at}`, what: t.status === "closed" ? "out" : "some", trade: t, step: sale }];
    return t.status === "open" && Date.parse(t.openedAt) >= since ? [{ key: t.id, what: "bought", trade: t }] : [];
  });
}

const usd = (v: number) => `$${v.toFixed(Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? 2 : 3)}`;
const pct = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)}%`;

export function alertText({ what, trade: t, step }: News): Push {
  const name = `${t.ticker} ${t.strike}${t.side === "call" ? "C" : "P"}`;
  const base = { url: `/command-center?trade=${t.id}`, tag: `command-center:${t.id}` };
  if (what === "bought") {
    const exp = t.expiry ? `, expires ${Number(t.expiry.slice(5, 7))}/${Number(t.expiry.slice(8))}` : "";
    return { ...base, title: `${t.trader} bought ${name}`, body: `${t.qty ? `${t.qty} contracts` : "In"}${t.entry != null ? ` at ${usd(t.entry)}` : ""}${exp}.${t.note ? ` ${t.note}` : ""}`.slice(0, 220) };
  }
  const at = step?.price != null ? ` at ${usd(step.price)}` : "";
  if (what === "some") return { ...base, title: `${t.trader} sold some ${name}`, body: `Sold ${step?.qty ?? "part"}${at}${step?.pct != null ? `, ${pct(step.pct)}` : ""}. Not fully out yet.` };
  const result = t.pct != null ? ` ${pct(t.pct)} on the trade.` : t.outcome ? ` Called it a ${t.outcome}.` : "";
  return step?.kind === "expired"
    ? { ...base, title: `${t.trader}'s ${name} expired`, body: `This trade is over.${result}` }
    : { ...base, title: `${t.trader} sold ${name}`, body: `Fully out${at}.${result}` };
}

const STILL_IN = `EXISTS (SELECT 1 FROM command_center_taps i WHERE i.kind = 'in' AND i.target = $1 AND i.user_id = d.user_id)
  AND NOT EXISTS (SELECT 1 FROM command_center_taps o WHERE o.kind = 'out' AND o.target = $1 AND o.user_id = d.user_id)`;
/**
 * A buy goes to everyone who follows the trader. Getting out also goes to every member still in the trade,
 * even with that trader muted. Selling a part only matters to members who are in it.
 */
async function devicesFor(n: News): Promise<Device[]> {
  const where = { bought: `NOT ($2 = ANY(d.muted)) AND $1::text IS NOT NULL`, some: `$2::text IS NOT NULL AND ${STILL_IN}`, out: `(NOT ($2 = ANY(d.muted)) OR (${STILL_IN}))` }[n.what];
  return (await dbQuery<Device>(`SELECT d.endpoint, d.p256dh, d.auth FROM command_center_devices d WHERE ${where}`, [n.trade.id, n.trade.channel_id])).rows;
}

const told = new Set<string>();
/** Sends nothing until the site has its keys (push.ts). */
export async function notify(trades: Trade[], since: number): Promise<number> {
  const news = newsIn(trades, since).filter((n) => !told.has(n.key));
  if (!news.length || !pushKeys()) return 0;
  await Promise.all([ensureDevices(), ensureTaps()]);
  let sent = 0;
  for (const n of news) {
    told.add(n.key);
    // Claimed once for good, so a restart or a hand-over can't send it twice.
    if (!(await sharedCacheSetNx(`command-center:alerted:${n.key}`, 1, 86_400))) continue;
    sent += await push(await devicesFor(n), alertText(n));
  }
  return sent;
}
