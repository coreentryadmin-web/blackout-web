import type { RawMessage } from "@/lib/discord-index/ingest";

/**
 * Everyone's current Discord picture, read off the messages the worker already fetches, so a changed
 * picture shows up within seconds and nothing extra is asked of Discord. Kept in memory: every start
 * re-reads each channel. A face is "authorId/hash", the variable part of its address.
 */
const people = new Map<string, { name: string; face: string | null }>();
/** Webhooks post under any name, each with its own picture, so those go by name. */
const hooks = new Set<string>();
const hookFaces = new Map<string, string>();

const nameOf = (m: RawMessage) => m.author.global_name || m.author.username;
const pathOf = (m: RawMessage) => (m.author.avatar ? `${m.author.id}/${m.author.avatar}` : null);

/** Newest first, as Discord sends them. True when a picture changed. */
export function seeFaces(msgs: RawMessage[]): boolean {
  let changed = false;
  for (const m of [...msgs].reverse()) {
    const name = nameOf(m);
    const face = pathOf(m);
    if (m.webhook_id) {
      hooks.add(m.author.id);
      if (face && hookFaces.get(name) !== face) {
        hookFaces.set(name, face);
        changed = true;
      }
      continue;
    }
    const was = people.get(m.author.id);
    if (was?.name === name && was.face === face) continue;
    people.set(m.author.id, { name, face });
    changed = true;
  }
  return changed;
}

/** The picture of the server member with exactly this name. */
export const faceByName = (name: string): string | null => [...people.values()].find((p) => p.name === name)?.face ?? null;
/** Who a post is by, as a key into the snapshot's faces. */
export const faceKey = (authorId: string, name: string): string => (hooks.has(authorId) ? `~${name}` : authorId);
/** A post sent from the website is by a webhook, under the member's own name: show that member's picture. */
export const faceOf = (key: string): string | null => (key.startsWith("~") ? (faceByName(key.slice(1)) ?? hookFaces.get(key.slice(1)) ?? null) : (people.get(key)?.face ?? null));

export const faceUrl = (face: string, size = 128) => `https://cdn.discordapp.com/avatars/${face}.webp?size=${size}`;
