import { anthropicText, anthropicConfigured, COMMENTARY_MODEL } from "@/lib/providers/anthropic";
import { searchSite, type SiteSearchHit } from "./site-index";
import { buildLiveContext } from "./live-context";
import { isTraderQuestion, questionWindowDays, renumberCitations, TRADING_CHANNELS } from "./ask-helpers";
import {
  discordAuthorStats,
  recentDiscordMessages,
  searchDiscordMessages,
  type DiscordHit,
} from "@/lib/discord-index/store";

export type AskSource =
  | { kind: "discord"; label: string; text: string; url: string }
  | { kind: "site"; label: string; text: string; url: string };

export type AskResult = { answer: string; sources: AskSource[]; ai: boolean };

const GUILD = process.env.DISCORD_GUILD_ID?.trim() || "1504001263795306587";

const discordUrl = (m: DiscordHit) => `https://discord.com/channels/${GUILD}/${m.channel_id}/${m.id}`;
const day = (iso: string) => new Date(iso).toISOString().slice(0, 16).replace("T", " ");

function fmtMsg(m: DiscordHit, i: number): string {
  const img = m.image_text
    ? ` [screenshot: ${m.image_text}]`
    : m.attachment_count > 0
      ? ` [+${m.attachment_count} image, not read]`
      : "";
  return `[D${i}] ${day(m.created_at)} UTC #${m.channel_name} @${m.author_name}: ${m.content.replace(/\s+/g, " ").slice(0, 500)}${img}`;
}

const SYSTEM = `You are NETWORK, the search assistant for BLACKOUT, an options-trading platform with a Discord community.
Answer the user's question using ONLY the context provided: Discord messages (tagged [D#]), BLACKOUT site pages (tagged [S#]) and, when present, a LIVE market data block.
Rules:
- Be concise and direct. Lead with the answer. Use a short markdown table when comparing traders or listing trades.
- Cite the context you used inline like [D3] or [S1].
- For "top trader" style questions, rank from posted results (gains, P&L, win posts, and screenshots NETWORK has read). Say plainly that rankings are estimated from what members posted in Discord. Only mention unread screenshots if many posts are marked "not read".
- "[screenshot: ...]" is what a posted image showed. Treat it like the member's own words.
- Use LIVE market data for current prices, gamma levels and options flow. Say it is live and give its time. Don't cite it with a tag.
- If the context doesn't contain the answer, say so in one sentence and suggest a better question. Never invent trades, numbers or people.
- Never give personal financial advice.`;

export async function answerQuestion(question: string): Promise<AskResult> {
  const q = question.trim().slice(0, 300);
  const days = questionWindowDays(q);
  const trader = isTraderQuestion(q);

  const [hits, recent, stats, live] = await Promise.all([
    searchDiscordMessages(q, 50, trader ? Math.max(days, 7) : undefined).catch(() => [] as DiscordHit[]),
    trader ? recentDiscordMessages(days, 150, TRADING_CHANNELS).catch(() => [] as DiscordHit[]) : Promise.resolve([] as DiscordHit[]),
    trader ? discordAuthorStats(days, TRADING_CHANNELS).catch(() => []) : Promise.resolve([]),
    buildLiveContext(q).catch(() => ""),
  ]);
  const site: SiteSearchHit[] = searchSite(q, 6);

  const seen = new Set<string>();
  const msgs = [...hits, ...recent].filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true))).slice(0, 180);

  const sources: AskSource[] = [
    ...msgs.map((m) => ({
      kind: "discord" as const,
      label: `#${m.channel_name} · @${m.author_name} · ${day(m.created_at)}`,
      text: m.content.slice(0, 200) || (m.image_text ? `📷 ${m.image_text}` : m.attachment_count ? "[image]" : ""),
      url: discordUrl(m),
    })),
    ...site.map((s) => ({ kind: "site" as const, label: `${s.kind} · ${s.title}`, text: s.description, url: s.href })),
  ];

  if (!anthropicConfigured()) {
    return {
      ai: false,
      answer:
        msgs.length || site.length
          ? "AI answers turn on once the Anthropic key is added. Here are the closest matches."
          : "No matches yet. AI answers turn on once the Anthropic key is added.",
      sources: sources.slice(0, 12),
    };
  }

  const context = [
    `Question window: last ${days} day(s). Now: ${new Date().toISOString()}.`,
    stats.length
      ? `Posting activity in trading channels (last ${days}d):\n` +
        stats
          .map((s) => `@${s.author_name}: ${s.posts} posts (${s.with_images} with images; screenshots read as ${s.shot_wins} wins / ${s.shot_losses} losses)`)
          .join("\n")
      : "",
    live,
    msgs.length ? `Discord messages:\n${msgs.map((m, i) => fmtMsg(m, i + 1)).join("\n")}` : "Discord messages: none matched.",
    site.length ? `BLACKOUT site:\n${site.map((s, i) => `[S${i + 1}] ${s.title} (${s.href}): ${s.description}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  // Haiku: fast, cheap, no extended thinking eating the token budget (Sonnet 5 returned no text
  // block at 900 max_tokens). Override with NETWORK_SEARCH_MODEL.
  const model = process.env.NETWORK_SEARCH_MODEL?.trim() || COMMENTARY_MODEL;
  const answer = await anthropicText(`${context}\n\nQuestion: ${q}`, 1500, SYSTEM, {
    model,
    timeoutMs: 45_000,
    maxRetries: 1,
  });
  if (answer == null) console.warn(`[network-search] no answer from ${model} (context ${context.length} chars)`);

  // Keep only the sources the answer cited, in citation order.
  const cited: AskSource[] = [];
  const citedKeys: string[] = [];
  for (const m of (answer ?? "").matchAll(/\[(D|S)(\d+)\]/g)) {
    const idx = Number(m[2]) - 1;
    const src = m[1] === "D" ? sources[idx] : sources[msgs.length + idx];
    if (src && !cited.includes(src) && cited.length < 10) {
      cited.push(src);
      citedKeys.push(`${m[1]}${m[2]}`);
    }
  }

  return {
    ai: answer != null,
    answer: answer != null ? renumberCitations(answer, citedKeys) : "The AI didn't respond in time. Try again in a moment.",
    sources: (cited.length ? cited : sources).slice(0, 10),
  };
}
