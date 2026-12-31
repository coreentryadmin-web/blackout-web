import type { CommandChannel } from "./channels";
import { barePrice, etDay, isAlertBot, parsePost, type Post, type TradeEvent } from "./parse-alert";

export type TradeStep = { kind: TradeEvent["kind"]; at: string; price: number | null; qty: number | null; pct: number | null; peak?: number };
export type Trade = {
  /** The message that opened it (or first mentioned it). */
  id: string;
  channel_id: string;
  trader: string;
  ticker: string;
  strike: number;
  side: "call" | "put";
  expiry: string | null;
  /** "silent": the contract has expired, or gone quiet, and nobody posted how it ended. */
  status: "open" | "closed" | "silent";
  openedAt: string;
  /** When anything last happened to it. */
  updatedAt: string;
  entry: number | null;
  qty: number | null;
  /** The result, for a finished trade. Null when the posts don't say. */
  pct: number | null;
  /** The poster called it a win or a loss without giving the number. */
  outcome: "win" | "loss" | null;
  note: string | null;
  /** Prices the trader said they would sell at. Empty when they didn't say. */
  targets: number[];
  steps: TradeStep[];
};

type Working = Trade & { sold: number; left: number | null; cost: number; bought: number };

/** The latest time any of it was sold, or it expired. Null while the trader still holds everything. */
export const lastSale = (t: Pick<Trade, "steps">): TradeStep | null => t.steps.filter((s) => s.kind === "trim" || s.kind === "close" || s.kind === "expired").at(-1) ?? null;

const ECHO_MS = 10 * 60_000;
const round1 = (v: number) => Math.round(v * 10) / 10;
export const contractKey = (e: Pick<TradeEvent, "ticker" | "strike" | "side">) => `${e.ticker}|${e.strike}|${e.side}`;
const sameExpiry = (a: string | null, b: string | null) => a == null || b == null || a === b;

/** 4:00 PM New York on the expiry day, near enough: 21:00 UTC is 4 or 5 PM there. */
const expired = (day: string, now: number) => now > Date.parse(`${day}T21:00:00Z`);

function apply(t: Working, e: TradeEvent): void {
  t.updatedAt = e.at;
  t.expiry ??= e.expiry;
  t.note ??= e.note ?? null;
  if (e.targets?.length) t.targets = e.targets;
  if (t.entry == null && e.entry != null) t.entry = e.entry;
  if (e.kind === "open" || e.kind === "add") {
    const q = e.qty ?? null;
    if (q != null) {
      t.bought += q;
      t.qty = t.bought;
      t.left = (t.left ?? 0) + q;
    }
    if (e.price != null) {
      t.cost += e.price * (q ?? 1);
      t.entry = round4(t.cost / (t.bought || t.steps.filter((s) => s.kind === "open" || s.kind === "add").length + 1));
    }
    // The poster's own average wins over ours.
    if (e.avg != null) {
      t.entry = e.avg;
      if (e.size != null) {
        t.qty = t.bought = t.left = e.size;
        t.cost = e.avg * e.size;
      }
    }
  }
  let pct = e.pct ?? null;
  if (pct == null && e.price != null && t.entry && e.kind !== "open" && e.kind !== "add") pct = round1((e.price / t.entry - 1) * 100);
  t.steps.push({ kind: e.kind, at: e.at, price: e.price ?? null, qty: e.qty ?? null, pct, ...(e.peak != null && { peak: e.peak }) });
  t.outcome = e.outcome ?? null;
  if (e.kind === "trim" || e.kind === "close") {
    if (e.qty != null && t.left != null) t.left -= e.qty;
    // A typed "stc 2" of 5 is a partial sale, whatever the word.
    const partly = e.kind === "trim" || (t.left != null && t.left > 0 && e.qty != null);
    if (!partly) t.status = "closed";
  }
  if (e.kind === "expired") t.status = "closed";
  if (t.status === "closed") t.pct = result(t);
}
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

function result(t: Working): number | null {
  const last = t.steps[t.steps.length - 1];
  const sales = t.steps.filter((s) => s.kind === "trim" || s.kind === "close" || (s.kind === "expired" && s.price != null));
  if (t.entry && sales.length > 1 && sales.every((s) => s.price != null && s.qty != null)) {
    const q = sales.reduce((a, s) => a + s.qty!, 0);
    return round1((sales.reduce((a, s) => a + s.price! * s.qty!, 0) / q / t.entry - 1) * 100);
  }
  return last.pct;
}

/** Posts from one channel, oldest first. */
export function buildTrades(posts: Post[], channel: CommandChannel, now = Date.now()): Trade[] {
  type Item = TradeEvent & { id: string; bot: boolean };
  const items: Item[] = [];
  const bare: { at: string; price: number }[] = [];
  for (const p of posts) {
    const events = parsePost(p, channel);
    for (const e of events) items.push({ ...e, id: p.id, bot: isAlertBot(p.author) });
    const price = events.length ? null : barePrice(p, channel);
    if (price != null) bare.push({ at: p.at, price });
  }
  const ms = (x: { at: string }) => Date.parse(x.at);
  const botAt = new Map<string, number[]>();
  for (const i of items) if (i.bot) botAt.set(contractKey(i), [...(botAt.get(contractKey(i)) ?? []), ms(i)]);
  // The alert bot confirms typed trades; count each once, by the bot's cleaner version.
  const events = items
    .filter((i) => i.bot || !(botAt.get(contractKey(i)) ?? []).some((t) => Math.abs(t - ms(i)) <= ECHO_MS))
    .sort((a, b) => ms(a) - ms(b));

  const all: Working[] = [];
  const live = new Map<string, Working[]>();
  for (const e of events) {
    const k = contractKey(e);
    const open = live.get(k) ?? [];
    let t = open.filter((x) => x.status === "open" && sameExpiry(x.expiry, e.expiry)).at(-1);
    // A second entry in an expired contract's name is a new trade, not an add.
    if (t && t.expiry && expired(t.expiry, ms(e)) && e.kind === "open") t = undefined;
    if (!t) {
      // A repeat "sold" after the trade is finished adds nothing.
      if (e.kind !== "open" && open.some((x) => x.status === "closed" && sameExpiry(x.expiry, e.expiry) && ms(e) - Date.parse(x.updatedAt) < 86_400_000)) continue;
      t = {
        id: e.id, channel_id: channel.id, trader: channel.trader ?? channel.name, ticker: e.ticker, strike: e.strike, side: e.side, expiry: e.expiry,
        status: "open", openedAt: e.at, updatedAt: e.at, entry: null, qty: null, pct: null, outcome: null, note: null, targets: [], steps: [], sold: 0, left: null, cost: 0, bought: 0,
      };
      all.push(t);
      live.set(k, [...open, t]);
    }
    apply(t, e);
  }

  for (const b of bare) {
    const t = all.filter((x) => Date.parse(x.openedAt) < Date.parse(b.at) && etDay(x.openedAt) === etDay(b.at)).at(-1);
    if (!t?.entry) continue;
    t.steps.push({ kind: "update", at: b.at, price: b.price, qty: null, pct: round1((b.price / t.entry - 1) * 100) });
    t.updatedAt = b.at;
  }

  return all.map(({ sold: _s, left: _l, cost: _c, bought: _b, ...t }) => {
    const idle = now - Date.parse(t.updatedAt);
    // An alert nobody ever put a price on can't be followed, so it doesn't stay up for weeks.
    const over = t.entry == null ? idle > 86_400_000 : t.expiry ? expired(t.expiry, now) : idle > 3 * 86_400_000;
    return t.status === "open" && over ? { ...t, status: "silent" as const } : t;
  });
}
