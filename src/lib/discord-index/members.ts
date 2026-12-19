import { dbQuery } from "@/lib/db";

/**
 * Discord member + role snapshot for NETWORK trader cards: display name, profile picture and
 * server roles (with colors). Refreshed by the ingest worker; read by the trader-cards API.
 */
let ensured: Promise<void> | null = null;

export function ensureMemberTables(): Promise<void> {
  ensured ??= (async () => {
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS discord_members (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        display_name TEXT NOT NULL,
        avatar_url TEXT,
        banner_color TEXT,
        role_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        joined_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
    await dbQuery(`
      CREATE TABLE IF NOT EXISTS discord_roles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT,
        position INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`);
  })().catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export type StoredMember = {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  banner_color: string | null;
  role_ids: string[];
  joined_at: string | null;
};

export type StoredRole = { id: string; name: string; color: string | null; position: number };

export async function upsertMembers(rows: StoredMember[]): Promise<void> {
  if (!rows.length) return;
  await ensureMemberTables();
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200);
    const vals: unknown[] = [];
    const tuples = chunk.map((r, j) => {
      const b = j * 7;
      vals.push(r.id, r.username, r.display_name, r.avatar_url, r.banner_color, JSON.stringify(r.role_ids), r.joined_at);
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6}::jsonb,$${b + 7},now())`;
    });
    await dbQuery(
      `INSERT INTO discord_members (id,username,display_name,avatar_url,banner_color,role_ids,joined_at,updated_at)
       VALUES ${tuples.join(",")}
       ON CONFLICT (id) DO UPDATE SET username=EXCLUDED.username, display_name=EXCLUDED.display_name,
         avatar_url=EXCLUDED.avatar_url, banner_color=COALESCE(EXCLUDED.banner_color, discord_members.banner_color),
         role_ids=EXCLUDED.role_ids, joined_at=EXCLUDED.joined_at, updated_at=now()`,
      vals
    );
  }
}

export async function upsertRoles(rows: StoredRole[]): Promise<void> {
  if (!rows.length) return;
  await ensureMemberTables();
  const vals: unknown[] = [];
  const tuples = rows.map((r, j) => {
    const b = j * 4;
    vals.push(r.id, r.name, r.color, r.position);
    return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},now())`;
  });
  await dbQuery(
    `INSERT INTO discord_roles (id,name,color,position,updated_at) VALUES ${tuples.join(",")}
     ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, color=EXCLUDED.color, position=EXCLUDED.position, updated_at=now()`,
    vals
  );
}

export async function getMembers(ids: string[]): Promise<StoredMember[]> {
  if (!ids.length) return [];
  await ensureMemberTables();
  const r = await dbQuery<StoredMember>(
    `SELECT id, username, display_name, avatar_url, banner_color, role_ids, joined_at::text AS joined_at
       FROM discord_members WHERE id = ANY($1::text[])`,
    [ids]
  );
  return r.rows;
}

export async function getRoles(): Promise<StoredRole[]> {
  await ensureMemberTables();
  const r = await dbQuery<StoredRole>(`SELECT id, name, color, position FROM discord_roles`);
  return r.rows;
}
