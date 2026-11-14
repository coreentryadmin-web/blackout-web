import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { dbConfigured, dbQuery } from "@/lib/db";
import { logAdminAction } from "@/lib/admin-audit";
import { recordAdminRouteError } from "@/lib/admin-route-errors";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";

export type AuditLogEntry = {
  id: number;
  actor_email: string | null;
  actor_user_id: string | null;
  action: string;
  detail: Record<string, unknown>;
  created_at: string;
};

export type AuditLogPayload = {
  entries: AuditLogEntry[];
  total: number;
  // Platform-wide row count, ALWAYS unaffected by `action`/`actor`. `total`
  // above is intentionally scoped to the request's own filters (correct for
  // the Audit Trail panel's own "N total actions logged" kicker, which sits
  // right beside those filter inputs) — but the dashboard's hero strip shows
  // an "audit" stat alongside genuinely unfiltered counts (critical/warning/
  // open incidents, error-sink events) and must never shrink just because an
  // admin typed into a filter box in an unrelated part of the page. See
  // admin-operations-audit-summary.ts for the client-side consumer.
  total_unfiltered: number;
  db: boolean;
  generated_at: string;
};

export async function GET(req: NextRequest): Promise<NextResponse> {
  // Single resolve: one getUser for both the gate and the read-audit actor.
  const { actor, denied } = await resolveAdminApi();
  if (denied) return denied as NextResponse;

  // Audit admin READ access to this sensitive dashboard (fire-and-forget;
  // logAdminAction swallows its own errors and never affects the response).
  void logAdminAction({
    actorUserId: actor?.userId,
    actorEmail: actor?.email,
    action: "admin_view",
    detail: { path: "admin/audit-log" },
  });

  try {
    if (!dbConfigured()) {
      return NextResponse.json<AuditLogPayload>({
        entries: [],
        total: 0,
        total_unfiltered: 0,
        db: false,
        generated_at: new Date().toISOString(),
      }, { headers: NO_STORE_HEADERS });
    }

    const url = new URL(req.url);
    // parseInt("abc", 10) (or a negative/zero value) must not reach the LIMIT parameter below
    // unchecked — Postgres rejects a non-integer or negative LIMIT outright, turning a typo in
    // the query string into a 502 instead of the sane default every sibling limit param in this
    // repo falls back to (e.g. market/vector/pick-closures/board, market/ticker-search).
    const rawLimit = Number(url.searchParams.get("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.round(rawLimit))) : 50;
    const actionFilter = url.searchParams.get("action")?.trim() || null;
    const actorFilter  = url.searchParams.get("actor")?.trim()  || null;

    const conditions: string[] = [];
    const filterParams: unknown[] = [];

    if (actionFilter) {
      conditions.push(`action ILIKE $${filterParams.length + 1}`);
      filterParams.push(`%${actionFilter}%`);
    }
    if (actorFilter) {
      conditions.push(`actor_email ILIKE $${filterParams.length + 1}`);
      filterParams.push(`%${actorFilter}%`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const queryParams = [...filterParams, limit];

    // The unfiltered count is only a DIFFERENT query from the filtered one
    // when a filter is actually active — with no filter, `where` is empty
    // and the two counts are identical by construction, so skip the
    // redundant third query rather than always paying for it.
    const [rows, countRow, unfilteredCountRow] = await Promise.all([
      dbQuery<{
        id: number;
        actor_email: string | null;
        actor_user_id: string | null;
        action: string;
        detail: Record<string, unknown>;
        created_at: Date;
      }>(
        `SELECT id, actor_email, actor_user_id, action, detail, created_at
         FROM admin_audit_log
         ${where}
         ORDER BY created_at DESC
         LIMIT $${queryParams.length}`,
        queryParams
      ),
      dbQuery<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM admin_audit_log ${where}`,
        filterParams
      ),
      where
        ? dbQuery<{ count: string }>(`SELECT COUNT(*)::text AS count FROM admin_audit_log`)
        : null,
    ]);

    const filteredTotal = parseInt(countRow.rows[0]?.count ?? "0", 10);

    return NextResponse.json<AuditLogPayload>({
      entries: rows.rows.map((row) => ({
        ...row,
        created_at: (row.created_at as Date).toISOString(),
      })),
      total: filteredTotal,
      total_unfiltered: unfilteredCountRow
        ? parseInt(unfilteredCountRow.rows[0]?.count ?? "0", 10)
        : filteredTotal,
      db: true,
      generated_at: new Date().toISOString(),
    }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    recordAdminRouteError("admin/audit-log", error);
    return NextResponse.json({ error: "Failed to load audit log" }, { status: 502 });
  }
}
