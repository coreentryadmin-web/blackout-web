import { SITE } from "@/lib/site";

/** The free Discord tier is open to the first this-many members (owner, 2026-12-24). */
export const DISCORD_FREE_CAP = 500;
/** Last count the owner gave (2026-12-24) — used only when Discord can't be reached. */
export const DISCORD_FALLBACK_MEMBERS = 423;

export function discordInviteCode(url: string = SITE.social.discord.url): string | null {
  const m = url.match(/discord\.(?:gg|com\/invite)\/([\w-]+)/i);
  return m?.[1] ?? null;
}

/** Spots left in the free tier, clamped at 0. Pure. */
export function freeSpotsLeft(members: number, cap = DISCORD_FREE_CAP): number {
  return Math.max(0, cap - Math.round(members));
}

/**
 * Live member count of the BlackOut Discord from the public invite endpoint (no bot or key):
 * `approximate_member_count`. Cached 30 min under ISR; falls back to the owner's last count.
 */
export async function readDiscordMemberCount(): Promise<number> {
  const code = discordInviteCode();
  if (!code) return DISCORD_FALLBACK_MEMBERS;
  try {
    const res = await fetch(`https://discord.com/api/v10/invites/${code}?with_counts=true`, {
      next: { revalidate: 1800 },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return DISCORD_FALLBACK_MEMBERS;
    const n = Number(((await res.json()) as { approximate_member_count?: unknown }).approximate_member_count);
    return Number.isFinite(n) && n > 0 ? n : DISCORD_FALLBACK_MEMBERS;
  } catch {
    return DISCORD_FALLBACK_MEMBERS;
  }
}
