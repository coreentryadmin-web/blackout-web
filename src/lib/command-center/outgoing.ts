/** Rules for messages sent from the site into Discord. Pure, so they are easy to test. */
export const MAX_MESSAGE = 1800;
export const MAX_NAME = 32;

export function cleanMessage(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\r\n?/g, "\n").trim();
  return t && t.length <= MAX_MESSAGE ? t : null;
}

/** Discord refuses webhook names holding "discord" or "clyde", or equal to "everyone"/"here". */
export function cleanName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\p{C}@#:`*_~|\\]/gu, "").replace(/\s+/g, " ").trim();
  if (!t || t.length > MAX_NAME || !/[\p{L}\p{N}]/u.test(t)) return null;
  return /discord|clyde/i.test(t) || /^(everyone|here)$/i.test(t) ? null : t;
}

/** No message from the site may ping @everyone, a role or a member, whatever its text says. */
const NO_PINGS = { parse: [] as string[] };
export const webhookBody = (name: string, content: string, avatar?: string | null) => ({ username: name, ...(avatar && { avatar_url: avatar }), content, allowed_mentions: NO_PINGS });
export const botBody = (name: string, content: string) => ({ content: `**${name}:** ${content}`, allowed_mentions: NO_PINGS });
