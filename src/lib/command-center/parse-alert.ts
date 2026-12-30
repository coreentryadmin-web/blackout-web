/**
 * Turns Discord posts into trades. Two real formats exist in the server:
 *   a trader's own post:   "Bto 10 spy 740c 12/28 @ 0.47"
 *   the alert bot's card:  "SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47"
 *                          "… Closed 10 QQQ 668C 12/2 @ $1.18 (Entry: $0.72) | Gain: +63.9%"
 *                          "⏰ Auto-Expired Position — … SPY 740C 12/28 | LONG | Qty 10 | Avg Entry $0.47 …"
 * Anything else is a normal message. Never guess: a wrong trade is worse than no trade.
 */
export type TradeAction = "open" | "close" | "expired";
export type ParsedTrade = {
  action: TradeAction;
  ticker: string;
  strike: number;
  side: "call" | "put";
  /** As posted, e.g. "12/28". Null when the post did not say. */
  expiry: string | null;
  qty: number | null;
  price: number | null;
  /** Result of a close or expiry, in percent. */
  pct: number | null;
};

const NUM = "\\$?\\s?(\\d*\\.?\\d+)";
const CONTRACT = "\\$?([A-Za-z]{1,5})\\s+\\$?(\\d{1,5}(?:\\.\\d+)?)\\s?([CcPp])\\b(?:\\s+(\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|0dte)\\b)?";
const MANUAL_RE = new RegExp(`^\\s*(bto|stc)\\s+(?:(\\d{1,4})\\s*x?\\s+)?${CONTRACT}(?:\\s*(?:@|at)\\s*${NUM})?`, "i");
const BOT_RE = new RegExp(`\\b(opened|closed)\\s+(\\d{1,4})\\s+${CONTRACT}\\s*@\\s*${NUM}`, "i");
const EXPIRED_RE = new RegExp(`${CONTRACT}\\s*\\|\\s*(?:long|short)\\s*\\|\\s*qty\\s+(\\d{1,4})\\s*\\|\\s*avg entry\\s*${NUM}`, "i");

const num = (s: string | undefined) => {
  if (s == null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const contract = (t: string, k: string, s: string, e: string | undefined) => ({
  ticker: t.toUpperCase(),
  strike: Number(k),
  side: s.toLowerCase() === "c" ? ("call" as const) : ("put" as const),
  expiry: e ? e.toUpperCase() : null,
});

export function parseTrades(content: string): ParsedTrade[] {
  const text = content.replace(/[*_`~]/g, "");
  if (/auto-expired position/i.test(text)) {
    const m = text.match(EXPIRED_RE);
    if (!m) return [];
    const entry = num(m[6]);
    const out = num(text.match(/auto-closed at\s*\$?\s?(\d*\.?\d+)/i)?.[1]);
    const pct = entry && out != null ? Math.round(((out - entry) / entry) * 1000) / 10 : null;
    return [{ action: "expired", ...contract(m[1], m[2], m[3], m[4]), qty: num(m[5]), price: out, pct }];
  }
  const bot = text.match(BOT_RE);
  if (bot) {
    const action = bot[1].toLowerCase() === "opened" ? "open" : "close";
    const pct = action === "close" ? num(text.match(/(?:gain|loss|p\/?l)\s*:\s*([+-]?\d+(?:\.\d+)?)\s*%/i)?.[1]) : null;
    return [{ action, ...contract(bot[3], bot[4], bot[5], bot[6]), qty: num(bot[2]), price: num(bot[7]), pct }];
  }
  const out: ParsedTrade[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(MANUAL_RE);
    if (!m) continue;
    out.push({
      action: m[1].toLowerCase() === "bto" ? "open" : "close",
      ...contract(m[3], m[4], m[5], m[6]),
      qty: num(m[2]),
      price: num(m[7]),
      pct: null,
    });
  }
  return out;
}

export type AlertSource = { id: string; channel_id: string; author: string; bot: boolean; content: string; at: string };
export type CommandAlert = ParsedTrade & { id: string; channel_id: string; author: string | null; at: string };

const ECHO_MS = 3 * 60_000;
const key = (a: CommandAlert) => `${a.channel_id}|${a.action}|${a.ticker}|${a.strike}|${a.side}`;

/** Newest first. A trader's post and the bot's confirmation of it become one alert. */
export function buildAlerts(rows: AlertSource[], limit = 40): CommandAlert[] {
  const own: CommandAlert[] = [];
  const bot: CommandAlert[] = [];
  for (const r of rows) {
    parseTrades(r.content).forEach((t, i) => {
      const a = { ...t, id: i ? `${r.id}-${i}` : r.id, channel_id: r.channel_id, author: r.bot ? null : r.author, at: r.at };
      (r.bot ? bot : own).push(a);
    });
  }
  const used = new Set<string>();
  const merged = bot.map((b) => {
    const match = own.find((o) => !used.has(o.id) && key(o) === key(b) && Math.abs(Date.parse(o.at) - Date.parse(b.at)) <= ECHO_MS);
    if (!match) return b;
    used.add(match.id);
    return { ...b, author: match.author, at: match.at, expiry: b.expiry ?? match.expiry };
  });
  return [...merged, ...own.filter((o) => !used.has(o.id))]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, limit);
}
