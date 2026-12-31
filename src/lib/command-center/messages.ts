import type { CommandChannel } from "./channels";
import { isAlertBot, isBotNoise, parsePost, type Post, type TradeEvent } from "./parse-alert";
import { contractKey } from "./trades";

export type StoredPost = Post & { author_id?: string; attachments: { url: string; name: string; content_type?: string }[] };
export type CommandMessage = {
  id: string;
  author: string;
  /** Key into the feed's `faces`. */
  who?: string;
  text: string;
  /** Trades this post announces, drawn as cards instead of the bot's raw text. */
  trades: TradeEvent[];
  images: string[];
  files: number;
  at: string;
  /** What this answers. */
  re?: { author: string; text: string };
  reactions?: Reaction[];
};
/** `id` is set for the server's own emoji. */
export type Reaction = { name: string; id: string | null; count: number };
export type Extras = Map<string, { reactions: Reaction[]; re: { author: string; text: string } | null }>;

/** Replies written on the site arrive as a quoted line, because a webhook can't reply. Read it back. */
const QUOTE = /^> \*\*(.{1,40}?):\*\* (.{1,200})\n([\s\S]+)$/;
export const quoteFor = (author: string, text: string) => `> **${author.replace(/[*\n]/g, "")}:** ${text.replace(/\s+/g, " ").trim().slice(0, 140) || "a picture"}\n`;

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
export function toMessages(posts: StoredPost[], channel: CommandChannel, extras?: Extras, faceKey?: (authorId: string, name: string) => string): CommandMessage[] {
  const out: (CommandMessage & { typed: boolean })[] = [];
  for (const raw of posts) {
    if (isBotNoise(raw)) continue;
    const quoted = raw.content.match(QUOTE);
    const p = quoted ? { ...raw, content: quoted[3] } : raw;
    const x = extras?.get(p.id);
    const re = quoted ? { author: quoted[1], text: quoted[2] } : x?.re ? { author: x.re.author, text: plainText(x.re.text).replace(/\s+/g, " ").slice(0, 140) } : null;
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
    out.push({ id: p.id, author: p.author, ...(p.author_id && faceKey && { who: faceKey(p.author_id, p.author) }), text: text.slice(0, 2000), trades, images, files: p.attachments.length - images.length, at: p.at, ...(re && { re }), ...(x?.reactions.length && { reactions: x.reactions }), typed });
  }
  return out.map(({ typed: _t, ...m }) => m);
}
