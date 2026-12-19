/** Discord CDN URLs. Guild (server) avatar wins over the global one; default avatar otherwise. */
export function discordAvatarUrl(opts: { guildId: string; userId: string; guildAvatar?: string | null; userAvatar?: string | null }): string {
  const { guildId, userId, guildAvatar, userAvatar } = opts;
  if (guildAvatar) {
    const ext = guildAvatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/guilds/${guildId}/users/${userId}/avatars/${guildAvatar}.${ext}?size=128`;
  }
  if (userAvatar) {
    const ext = userAvatar.startsWith("a_") ? "gif" : "png";
    return `https://cdn.discordapp.com/avatars/${userId}/${userAvatar}.${ext}?size=128`;
  }
  let idx = 0;
  try {
    idx = Number((BigInt(userId) >> BigInt(22)) % BigInt(6));
  } catch {
    idx = 0;
  }
  return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

/** Discord role colors are integers; 0 means "no color". */
export function roleColorHex(color: number | null | undefined): string | null {
  if (!color) return null;
  return `#${color.toString(16).padStart(6, "0")}`;
}
