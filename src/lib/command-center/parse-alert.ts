import type { CommandChannel } from "./channels";

/**
 * Turns Discord posts into trade events. Each trader's tool writes its own format; these are the
 * ones really used in the server (see parse-alert.test.ts for the posts they were taken from):
 *   typed by hand      "Bto 10 spy 740c 12/28 @ 0.47"
 *   BlackOut Alert Bot "SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47"
 *   Trade Monkey       "🟢 ENTRY · MU 700P 2026-12-30 — ENTRY $1.15 · 5x", later EDITED to CLOSED,
 *                      or to "OPEN · …" with a "TRIM1 $6.00 +135.3% · 1x" line per part sold
 *   Swift Alerts       "🟢 BUY — QQQ 672C · Dec 31 — Entered …", then TRIM, AVERAGING DOWN, EXPIRED
 *   spy.exe            "SPX 7100P@ 1.10", then bare prices as it runs
 * Anything else is a normal message. Never guess: a wrong trade is worse than no trade.
 */
export type TradeEvent = {
  kind: "open" | "add" | "trim" | "close" | "expired" | "update";
  ticker: string;
  strike: number;
  side: "call" | "put";
  /** YYYY-MM-DD, or null when the post did not say. */
  expiry: string | null;
  qty?: number | null;
  price?: number | null;
  /** The poster's own result, in percent. */
  pct?: number | null;
  /** The poster's own new average and size after adding. */
  avg?: number | null;
  size?: number | null;
  entry?: number | null;
  /** Highest price reached, when the poster says so. Not a result. */
  peak?: number | null;
  /** The poster's own verdict, for posts that give no final number. */
  outcome?: "win" | "loss" | null;
  note?: string | null;
  /** Prices the poster plans to sell at, lowest first. */
  targets?: number[];
  at: string;
};

export type Post = { id: string; channel_id: string; author: string; content: string; at: string; edited_at: string | null };

const n = (s: string | undefined | null) => {
  if (s == null) return null;
  const v = Number(s.replace(/[,$+]/g, ""));
  return Number.isFinite(v) ? v : null;
};
const PRICE = "\\$?\\s?(\\d*\\.?\\d+)";
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ET_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
export const etDay = (at: string | number) => ET_DAY.format(new Date(at));

/** "12/28", "2026-12-28", "Dec 31", "0DTE" → YYYY-MM-DD, using the post's own day for the year. */
export function resolveExpiry(raw: string | undefined, at: string): string | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  const day = etDay(at);
  if (s === "0dte") return day;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let month: number, date: number, year: number | null = null;
  const slash = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  const word = s.match(/^([a-z]{3})[a-z]*\s*(\d{1,2})(?:,?\s*'?(\d{2,4}))?$/);
  if (slash) {
    month = Number(slash[1]);
    date = Number(slash[2]);
    if (slash[3]) year = Number(slash[3]);
  } else if (word && MONTHS.includes(word[1])) {
    month = MONTHS.indexOf(word[1]) + 1;
    date = Number(word[2]);
    if (word[3]) year = Number(word[3]);
  } else return null;
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  if (year != null && year < 100) year += 2000;
  const iso = (y: number) => `${y}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
  if (year != null) return iso(year);
  const y = Number(day.slice(0, 4));
  // "1/15" posted in December means next January.
  return Date.parse(iso(y)) < Date.parse(day) - 7 * 86_400_000 ? iso(y + 1) : iso(y);
}

const EXP = "(\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}(?:\\/\\d{2,4})?|0dte|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\s*\\d{1,2})";
const CONTRACT = `\\$?([A-Za-z]{1,5})\\s+\\$?(\\d{1,5}(?:\\.\\d+)?)\\s?([CcPp])\\b(?:\\s*[·•-]?\\s*${EXP}\\b)?`;
const re = (s: string, f = "i") => new RegExp(s, f);

const MANUAL = re(`^\\s*(bto|stc)\\s+(?:(\\d{1,4})\\s*x?\\s+)?${CONTRACT}(?:(?:\\s*(?:@|at)\\s*|\\s+)${PRICE})?`);
const BOT = re(`\\b(opened|partially closed|closed)\\s+(\\d{1,4})\\s+${CONTRACT}\\s*@\\s*${PRICE}`);
const BOT_EXPIRED = re(`${CONTRACT}\\s*\\|\\s*(?:long|short)\\s*\\|\\s*qty\\s+(\\d{1,4})\\s*\\|\\s*avg entry\\s*${PRICE}`);
const MONKEY = re(`\\b(entry|open|closed|close|trim\\w*|partial\\w*|stop\\w*|expired)\\s*·\\s*${CONTRACT}\\s*—`);
const MONKEY_TRIM = re(`(?:^|\\n)\\s*trim\\s*\\d*\\s*${PRICE}(?:\\s*([+-]?\\d[\\d,]*(?:\\.\\d+)?)\\s*%)?(?:\\s*·\\s*(\\d{1,4})\\s*x)?`, "gi");
const SWIFT = re(`^[^A-Za-z0-9]*([+\\-−A-Z0-9% ·]+?)\\s*—\\s*${CONTRACT}(?:\\s*—|\\s*$)`, "im");
const BARE = re(`^\\s*${CONTRACT}\\s*@\\s*${PRICE}(?:\\s*-\\s*${PRICE})?`);
const BARE_PRICE = /^\s*(\d{0,3}\.\d{1,2})\s*(?:@\w+)?\s*$/;

const contract = (m: RegExpMatchArray, i: number, at: string) => ({
  ticker: m[i].toUpperCase(),
  strike: Number(m[i + 1]),
  side: m[i + 2].toLowerCase() === "c" ? ("call" as const) : ("put" as const),
  expiry: resolveExpiry(m[i + 3], at),
});
const field = (t: string, name: string) => t.match(re(`(?:^|\\n)\\s*${name}\\s*:\\s*${PRICE}`))?.[1];
const pctField = (t: string) => n(t.match(/(?:gain|loss|p\s?\/?\s?l)\s*:\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%/i)?.[1]);
const noteOf = (t: string) => {
  const s = t.match(/(?:^|\n)\s*(?:why|notes?)\s*:\s*([\s\S]+?)(?=\n\s*[A-Z][\w ()/]*:|\n\n|$)/i)?.[1];
  return s ? s.replace(/\s+/g, " ").trim().slice(0, 240) : null;
};

const targetsOf = (t: string) => {
  const s = t.match(/(?:^|\n)\s*trim targets\s*:\s*([\s\S]+?)(?=\n\s*[A-Z][\w ()/]*:|\n\n|$)/i)?.[1] ?? "";
  return [...s.matchAll(/\$\s?(\d*\.?\d+)/g)].map((m) => Number(m[1])).filter((v) => v > 0).sort((a, b) => a - b).slice(0, 4);
};

export const isAlertBot = (author: string) => /^blackout alert/i.test(author);
/** The alert bot's nightly pings and list replies: noise on a page that already shows open trades. */
export const isBotNoise = (p: Pick<Post, "author" | "content">) =>
  (isAlertBot(p.author) && /open positions reminder|current open trades/i.test(p.content)) || /^\s*!\w+\s*$/.test(p.content);

export function parsePost(p: Post, channel: CommandChannel): TradeEvent[] {
  const t = p.content.replace(/[*_`~]/g, "");
  const at = p.at;

  if (/auto-expired position/i.test(t)) {
    const m = t.match(BOT_EXPIRED);
    if (!m) return [];
    return [{ kind: "expired", ...contract(m, 1, at), qty: n(m[5]), entry: n(m[6]), price: n(t.match(/auto-closed at\s*\$?\s?(\d*\.?\d+)/i)?.[1]), at }];
  }
  if (isBotNoise(p)) return [];

  const bot = t.match(BOT);
  if (bot) {
    const kind = /^opened/i.test(bot[1]) ? "open" : /^part/i.test(bot[1]) ? "trim" : "close";
    return [{ kind, ...contract(bot, 3, at), qty: n(bot[2]), price: n(bot[7]), pct: kind === "open" ? null : pctField(t), at }];
  }

  const monkey = t.match(MONKEY);
  if (monkey) {
    const c = contract(monkey, 2, at);
    const e = t.match(re(`entry\\s*${PRICE}(?:\\s*·\\s*(\\d{1,4})\\s*x)?`));
    const open: TradeEvent = { kind: "open", ...c, price: n(e?.[1]), qty: n(e?.[2]), note: noteOf(t), at };
    const word = monkey[1].toLowerCase();
    // One message is edited through the trade's whole life, so it holds both ends.
    const end = p.edited_at ?? at;
    const trims = [...t.matchAll(MONKEY_TRIM)].map((m): TradeEvent => ({ kind: "trim", ...c, price: n(m[1]), pct: n(m[2]), qty: n(m[3]), at: end }));
    if (word === "entry" || word === "open") return [open, ...trims];
    const price = n(t.match(re(`exit\\s*${PRICE}`))?.[1]);
    const kind = /^(trim|partial)/.test(word) ? "trim" : word === "expired" ? "expired" : "close";
    if (kind === "trim" && trims.length) return [open, ...trims];
    // What was left when the trade ended, so the result weighs every sale.
    const left = trims.length && open.qty != null ? open.qty - trims.reduce((a, x) => a + (x.qty ?? 0), 0) : null;
    return [open, ...trims, { kind, ...c, price, qty: left != null && left > 0 ? left : null, pct: pctField(t), at: end }];
  }

  const swift = t.match(SWIFT);
  if (swift) {
    const c = contract(swift, 2, at);
    const head = swift[1].toUpperCase();
    if (/^(BUY|ENTRY|OPEN)/.test(head)) return [{ kind: "open", ...c, price: n(field(t, "Entry")), qty: n(field(t, "Contracts")), note: noteOf(t), targets: targetsOf(t), at }];
    if (/AVERAG|ADD/.test(head)) {
      const add = t.match(re(`added\\s+(\\d{1,4})\\s*@\\s*${PRICE}`));
      const avg = t.match(re(`average\\s*${PRICE}\\s*→\\s*${PRICE}(?:\\s*·\\s*(\\d{1,4})\\s*→\\s*(\\d{1,4}))?`));
      return [{ kind: "add", ...c, qty: n(add?.[1]), price: n(add?.[2]), entry: n(avg?.[1]), avg: n(avg?.[2]), size: n(avg?.[4]), note: noteOf(t), at }];
    }
    const from = t.match(re(`${PRICE}\\s*→\\s*${PRICE}`));
    if (/TRIM/.test(head)) return [{ kind: "trim", ...c, qty: n(t.match(/sold\s+(\d{1,4})\s+of/i)?.[1]), price: n(t.match(re(`avg\\s*${PRICE}`))?.[1]) ?? n([...t.matchAll(re(`(?:@|×)\\s*${PRICE}`, "gi"))].at(-1)?.[1]), at }];
    // "Peaked at $3.50 from $1.425 · +86.7%" is how high it went, never how it ended.
    if (/EXPIRED/.test(head)) return [{ kind: "expired", ...c, entry: n(t.match(re(`from\\s*${PRICE}`))?.[1]), peak: n(t.match(re(`peaked at\\s*${PRICE}`))?.[1]), outcome: /WIN/.test(head) ? "win" : /LOSS/.test(head) ? "loss" : null, at }];
    // "Realized" is the result. The "Peak" percentage right after it is not.
    const pct = n(t.match(/realized\s*:?\s*([+-]?\d[\d,]*(?:\.\d+)?)\s*%/i)?.[1]);
    if (/CLOS|SOLD|SELL|EXIT|STOP/.test(head)) return [{ kind: "close", ...c, price: n(from?.[2]) ?? n(field(t, "Exit")), pct, at }];
    if (/^[+-]?\d+\s*%/.test(head)) return [{ kind: "update", ...c, entry: n(from?.[1]), price: n(from?.[2]), pct: n(t.match(/·\s*([+-]\d+(?:\.\d+)?)\s*%/)?.[1]), at }];
    return [];
  }

  const out: TradeEvent[] = [];
  for (const line of t.split("\n")) {
    const m = line.match(MANUAL);
    if (m) {
      out.push({ kind: m[1].toLowerCase() === "bto" ? "open" : "close", ...contract(m, 3, at), qty: n(m[2]), price: n(m[7]), at });
      continue;
    }
    const b = channel.bareEntries ? line.match(BARE) : null;
    if (b) out.push({ kind: "open", ...contract(b, 1, at), price: n(b[6]) ?? n(b[5]), at });
  }
  return out;
}

/** "1.55 @here" after an entry, in a channel that writes that way. */
export const barePrice = (p: Pick<Post, "content">, c: CommandChannel) => (c.bareEntries ? n(p.content.match(BARE_PRICE)?.[1]) : null);
