import type { CommandChannel } from "./channels";
import { isAlertBot, isBotNoise, parsePost, type Post, type TradeEvent } from "./parse-alert";
import { contractKey } from "./trades";

export type StoredPost = Post & { attachments: { url: string; name: string; content_type?: string }[] };
export type CommandMessage = {
  id: string;
  author: string;
  text: string;
  /** Trades this post announces, drawn as cards instead of the bot's raw text. */
  trades: TradeEvent[];
  images: string[];
  files: number;
  at: string;
};

/** Discord's markup as plain text. Links stay as links; the page turns them into real ones. */
export function plainText(content: string): string {
  return content
    .replace(/<a?:(\w+):\d+>/g, ":$1:")
    .replace(/<@[!&]?\d+>/g, "")
    .replace(/<#\d+>/g, "#channel")
    .replace(/<t:\d+(?::\w)?>/g, "")
    .replace(/\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, "$1 $2")
    .replace(/(\*\*|__|~~|\|\||```|`)/g, "")
    .replace(/\\([^\w\s])/g, "$1")
    .replace(/@(everyone|here)\b/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const isImage = (a: { name: string; content_type?: string }) => (a.content_type ?? "").startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(a.name);
const TYPED = /^\s*(bto|stc)\s/i;

/** Posts oldest first → what the chat column shows. */
export function toMessages(posts: StoredPost[], channel: CommandChannel): CommandMessage[] {
  const out: (CommandMessage & { typed: boolean })[] = [];
  for (const p of posts) {
    if (isBotNoise(p)) continue;
    const trades = channel.trader ? parsePost(p, channel) : [];
    if (isAlertBot(p.author) && trades.length) {
      // The bot repeats what the trader just typed. Keep the trader's post, with the bot's numbers.
      const k = contractKey(trades[0]);
      const typed = out.slice(-4).find((m) => m.typed && m.trades.some((t) => contractKey(t) === k) && Date.parse(p.at) - Date.parse(m.at) < 180_000);
      if (typed) {
        typed.trades = trades;
        continue;
      }
    }
    const typed = trades.length > 0 && p.content.split("\n").some((l) => TYPED.test(l) || (channel.bareEntries && !/—/.test(l)));
    const text = plainText(typed ? p.content.split("\n").filter((l) => !parsePost({ ...p, content: l }, channel).length).join("\n") : trades.length ? (trades.find((t) => t.note)?.note ?? "") : p.content);
    const images = p.attachments.filter(isImage).map((a) => a.url).filter((u) => u.startsWith("https://"));
    if (!text && !trades.length && !p.attachments.length) continue;
    out.push({ id: p.id, author: p.author, text: text.slice(0, 2000), trades, images, files: p.attachments.length - images.length, at: p.at, typed });
  }
  return out.map(({ typed: _t, ...m }) => m);
}
