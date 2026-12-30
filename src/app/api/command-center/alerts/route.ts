import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { hasAlerts, setAlerts } from "@/lib/command-center/alerts";
import { findCommandChannel } from "@/lib/command-center/channels";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";
import { vapidConfigured } from "@/lib/push/send-web-push";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/** Phone alerts: the public key a browser needs to sign up (null until the site has one), and the caller's choice. */
export async function GET() {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  if (!vapidConfigured()) return reply({ key: null, on: false });
  try {
    return reply({ key: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!.trim(), on: await hasAlerts(actor.userId) });
  } catch {
    return reply({ error: "Unavailable" }, 503);
  }
}

export async function POST(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  const b = (await req.json().catch(() => ({}))) as { on?: unknown; muted?: unknown };
  if (typeof b.on !== "boolean" || !Array.isArray(b.muted)) return reply({ error: "Bad request" }, 400);
  try {
    await setAlerts(actor.userId, b.on, b.muted.filter((c): c is string => typeof c === "string" && findCommandChannel(c) != null));
    return reply({ ok: true });
  } catch {
    return reply({ error: "Not saved" }, 503);
  }
}
