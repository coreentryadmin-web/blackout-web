import type { CommandMessage } from "./messages";
import { contractKey, type Trade } from "./trades";

export type AboutMessage = CommandMessage & { channelId: string };
/** Tickers nobody uses as a word, so "spx looks heavy" counts. "be", "now" and "all" are also tickers. */
const PLAIN = new Set(["SPX", "SPY", "QQQ", "NDX", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "AMD", "AVGO", "SNDK"]);

export function mentions(text: string, ticker: string): boolean {
  const t = text.replace(/https?:\/\/\S+/g, "");
  return new RegExp(`\\$${ticker}\\b`, "i").test(t) || new RegExp(`\\b${ticker}\\b`, PLAIN.has(ticker) ? "i" : "").test(t);
}

/** What everyone has said about a trade's ticker since it was opened, from all the channels, oldest first. */
export function aboutTrade(trade: Trade, messages: Record<string, CommandMessage[]>): AboutMessage[] {
  const from = Date.parse(trade.openedAt);
  const key = contractKey(trade);
  const out: AboutMessage[] = [];
  for (const [channelId, list] of Object.entries(messages))
    for (const m of list) {
      const at = Date.parse(m.at);
      // The trader types the entry first and the alert bot, which times the trade, confirms it after.
      if (at < from - 10 * 60_000) continue;
      const own = m.trades.some((e) => contractKey(e) === key) && channelId === trade.channel_id;
      if (own || (m.trades.length === 0 && at >= from && mentions(m.text, trade.ticker))) out.push({ ...m, channelId });
    }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-60);
}
