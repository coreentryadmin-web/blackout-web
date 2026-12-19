/**
 * Pure helpers for the NETWORK "pulse" (live wins tape + Discord feed).
 * Everything is read from what members typed, so it is a best-effort parse.
 */

const CONTRACT_RE = /\$?\b([A-Z]{1,5})\s+\$?(\d{1,5}(?:\.\d+)?)\s?([CP])\b/;
const PCT_RE = /(^|[\s(])\+\s?(\d{1,4}(?:\.\d+)?)\s?%/g;
const MONEY_RE = /(^|[\s(])\+\s?\$\s?([\d,]{1,9}(?:\.\d+)?)/g;
const NOT_TICKERS = new Set(["BTO", "STO", "BTC", "STC", "ITM", "OTM", "ATM", "DTE", "EOD", "ENTRY", "EXIT", "TRIM", "OPEN", "CLOSED", "AVG", "ADD", "THE", "AND", "FOR"]);

export type WinParse = { label: string; contract: string | null; score: number };

/** The best gain a post reports ("+107%", "+$4,497"), or null when it reports none. */
export function parseWin(content: string): WinParse | null {
  let bestPct = 0;
  for (const m of content.matchAll(PCT_RE)) {
    const v = Number(m[2]);
    if (Number.isFinite(v) && v > bestPct && v <= 5000) bestPct = v;
  }
  let bestMoney = 0;
  for (const m of content.matchAll(MONEY_RE)) {
    const v = Number(m[2].replace(/,/g, ""));
    if (Number.isFinite(v) && v > bestMoney && v < 10_000_000) bestMoney = v;
  }
  if (!bestPct && !bestMoney) return null;
  const c = content.match(CONTRACT_RE);
  const contract = c && !NOT_TICKERS.has(c[1]) ? `${c[1]} ${c[2]}${c[3]}` : null;
  const label = bestPct
    ? `+${Number.isInteger(bestPct) ? bestPct : bestPct.toFixed(1)}%`
    : `+$${Math.round(bestMoney).toLocaleString("en-US")}`;
  return { label, contract, score: bestPct || bestMoney / 50 };
}

/** Make raw Discord text readable in a one-line feed. */
export function cleanDiscordText(content: string, max = 160): string {
  const s = content
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<@[!&]?\d+>/g, "@member")
    .replace(/<#\d+>/g, "#channel")
    .replace(/<t:(\d+)(?::\w)?>/g, "")
    .replace(/https?:\/\/\S+/g, "🔗")
    .replace(/[*_~`|>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}
