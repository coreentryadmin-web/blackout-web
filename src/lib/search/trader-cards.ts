import { dbQuery } from "@/lib/db";
import { ensureDiscordTables } from "@/lib/discord-index/store";
import { getMembers, getRoles } from "@/lib/discord-index/members";
import { computeTraderStats, type TraderMsg, type TraderStats } from "./trader-stats";

export type TraderCard = Omit<TraderStats, "authorId" | "score"> & {
  id: string;
  username: string | null;
  avatarUrl: string | null;
  color: string;
  roles: { name: string; color: string | null }[];
  moreRoles: number;
  discordUrl: string;
};

const TRADING_CHANNELS = "profit|loss|trad|alert|challenge|win|result|play|floor|monkey|kitty|chief";
const FALLBACK_COLORS = ["#2fd58c", "#fbbf24", "#8b9cff", "#f472b6", "#38bdf8", "#a78bfa", "#fb923c"];

export async function loadTraderCards(limit = 12, days = 30): Promise<TraderCard[]> {
  await ensureDiscordTables();
  const hasReads = (await dbQuery<{ t: string | null }>(`SELECT to_regclass('discord_image_reads')::text AS t`)).rows[0]?.t;
  const r = await dbQuery<TraderMsg>(
    hasReads
      ? `SELECT m.author_id, m.author_name, m.channel_name, m.content, m.created_at::text AS created_at, ir.read AS image_read
           FROM discord_messages m LEFT JOIN discord_image_reads ir ON ir.message_id = m.id
          WHERE m.created_at >= now() - ($1::int * interval '1 day') AND m.channel_name ~* $2
          ORDER BY m.created_at DESC LIMIT 20000`
      : `SELECT author_id, author_name, channel_name, content, created_at::text AS created_at
           FROM discord_messages
          WHERE created_at >= now() - ($1::int * interval '1 day') AND channel_name ~* $2
          ORDER BY created_at DESC LIMIT 20000`,
    [days, TRADING_CHANNELS]
  );
  const stats = computeTraderStats(r.rows);
  const members = await getMembers(stats.slice(0, limit * 3).map((s) => s.authorId)).catch(() => []);
  const memberById = new Map(members.map((m) => [m.id, m]));
  const roles = await getRoles().catch(() => []);
  const roleById = new Map(roles.map((x) => [x.id, x]));
  // With a member snapshot, keep only real members (drops bots and webhooks like news feeds).
  const pool = members.length ? stats.filter((s) => memberById.has(s.authorId)) : stats;

  return pool.slice(0, limit).map((s, i) => {
    const m = memberById.get(s.authorId);
    const memberRoles = (m?.role_ids ?? [])
      .map((id) => roleById.get(id))
      .filter((x): x is NonNullable<typeof x> => Boolean(x && x.name !== "@everyone"))
      .sort((a, b) => b.position - a.position);
    const { authorId, score: _score, ...rest } = s;
    return {
      ...rest,
      id: authorId,
      name: m?.display_name || s.name,
      username: m?.username ?? null,
      avatarUrl: m?.avatar_url ?? null,
      color: m?.banner_color || FALLBACK_COLORS[i % FALLBACK_COLORS.length],
      roles: memberRoles.slice(0, 2).map((x) => ({ name: x.name, color: x.color })),
      moreRoles: Math.max(0, memberRoles.length - 2),
      discordUrl: `https://discord.com/users/${authorId}`,
    } satisfies TraderCard;
  });
}
