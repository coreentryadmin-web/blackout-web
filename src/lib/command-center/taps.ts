import { dbQuery } from "@/lib/db";

/** One tap per member: "I'm in" on a trade, "I'm out" once the trader has sold, or a like on a message. */
export type TapKind = "in" | "out" | "like";
export const TAP_KINDS: TapKind[] = ["in", "out", "like"];
export type Taps = Record<TapKind, Record<string, number>>;
const DAYS = 45;

let ensured: Promise<unknown> | null = null;
export function ensureTaps(): Promise<unknown> {
  ensured ??= dbQuery(`
    CREATE TABLE IF NOT EXISTS command_center_taps (
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      user_id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, target, user_id)
    )`).catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

export async function setTap(kind: TapKind, target: string, userId: string, on: boolean): Promise<void> {
  await ensureTaps();
  if (on) await dbQuery(`INSERT INTO command_center_taps (kind, target, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [kind, target, userId]);
  else await dbQuery(`DELETE FROM command_center_taps WHERE kind = $1 AND target = $2 AND user_id = $3`, [kind, target, userId]);
}

export async function countTaps(): Promise<Taps> {
  await ensureTaps();
  const r = await dbQuery<{ kind: TapKind; target: string; n: number }>(
    `SELECT kind, target, count(*)::int AS n FROM command_center_taps WHERE created_at > now() - ($1::int * interval '1 day') GROUP BY kind, target`,
    [DAYS]
  );
  const out: Taps = { in: {}, out: {}, like: {} };
  for (const x of r.rows) if (out[x.kind]) out[x.kind][x.target] = x.n;
  return out;
}

export async function myTaps(userId: string): Promise<Record<TapKind, string[]>> {
  await ensureTaps();
  const r = await dbQuery<{ kind: TapKind; target: string }>(
    `SELECT kind, target FROM command_center_taps WHERE user_id = $1 AND created_at > now() - ($2::int * interval '1 day')`,
    [userId, DAYS]
  );
  const of = (k: TapKind) => r.rows.filter((x) => x.kind === k).map((x) => x.target);
  return { in: of("in"), out: of("out"), like: of("like") };
}
