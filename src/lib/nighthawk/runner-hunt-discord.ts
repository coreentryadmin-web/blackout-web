// Runner Hunt → Discord (#nighthawk). PURE formatting here; delivery + once-only claims live in
// runner-hunt.ts. Three messages per contract at most: the alert, a 3x milestone, a $10 hit.
import type { DiscordPayload } from "@/lib/discord-post";

export type RunnerDiscordKind = "alert" | "tripled" | "hit10";

export type RunnerDiscordInput = {
  underlying: string;
  side: string; // "C" | "P"
  strike: number;
  entry_price: number;
  peak_price: number | null;
  flow_premium: number;
  prints: number;
  otm_pct: number | null;
  alerted_at: string;
};

const GREEN = 0x2bd99f;
const AMBER = 0xf5a524;
const LIME = 0xb6f24a;

const money = (n: number) => `$${n.toFixed(2)}`;
const k = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const etTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const strikeLabel = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function runnerContractLabel(a: Pick<RunnerDiscordInput, "underlying" | "strike" | "side">): string {
  return `${a.underlying} ${strikeLabel(a.strike)}${a.side.toUpperCase().startsWith("P") ? "P" : "C"}`;
}

/** Which milestones a contract has reached (peak measured on 1-min closes, same as the panel). */
export function runnerMilestones(a: Pick<RunnerDiscordInput, "entry_price" | "peak_price">): { tripled: boolean; hit10: boolean } {
  const peak = a.peak_price ?? a.entry_price;
  return { tripled: a.entry_price > 0 && peak >= a.entry_price * 3, hit10: peak >= 10 };
}

const FOOT = "Runner Hunt · Not a recommendation. Most 0DTE contracts in this range expire worthless.";
const SITE = "https://www.blackouttrades.com/nighthawk";

export function formatRunnerDiscord(kind: RunnerDiscordKind, a: RunnerDiscordInput): DiscordPayload {
  const label = runnerContractLabel(a);
  const peak = a.peak_price ?? a.entry_price;
  const mult = a.entry_price > 0 ? peak / a.entry_price : 1;
  const flowLine = `${k(a.flow_premium)} flow · ${a.prints} prints${a.otm_pct != null ? ` · ${a.otm_pct.toFixed(1)}% OTM` : ""}`;
  if (kind === "alert") {
    return {
      embeds: [
        {
          title: `🎯 RUNNER · ${label} (0DTE)`,
          url: SITE,
          color: LIME,
          description: `Heavy flow just hit this contract at **${money(a.entry_price)}**.\n${flowLine}`,
          fields: [
            { name: "Alert price", value: money(a.entry_price), inline: true },
            { name: "Flagged", value: `${etTime(a.alerted_at)} ET`, inline: true },
            { name: "Goal", value: "$10.00", inline: true },
          ],
          footer: { text: FOOT },
          timestamp: new Date(a.alerted_at).toISOString(),
        },
      ],
    };
  }
  const hit = kind === "hit10";
  return {
    embeds: [
      {
        title: hit ? `✅ HIT $10 · ${label}` : `🔥 3X · ${label}`,
        url: SITE,
        color: hit ? GREEN : AMBER,
        description: `Flagged at **${money(a.entry_price)}** (${etTime(a.alerted_at)} ET) → traded **${money(peak)}** · **${mult.toFixed(1)}x**`,
        footer: { text: `${FOOT} Peak = best 1-min close, not a fill.` },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function runnerWebhookUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env.DISCORD_NIGHTHAWK_WEBHOOK_URL?.trim();
  return url ? url : null;
}
