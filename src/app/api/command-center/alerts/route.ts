import { NextRequest, NextResponse } from "next/server";
import { resolveAdminApi } from "@/lib/admin-access";
import { findCommandChannel } from "@/lib/command-center/channels";
import { dropDevice, push, pushKeys, saveDevice, toDevice } from "@/lib/command-center/push";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/** The public key a browser needs to sign up for phone alerts. Null until the site has one. */
export async function GET() {
  const { denied } = await resolveAdminApi();
  return denied ?? reply({ key: pushKeys()?.pub ?? null });
}

/** Sign this device up, or update whose alerts it wants. `hello` sends it a first alert, as proof. */
export async function POST(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  const b = (await req.json().catch(() => ({}))) as { device?: unknown; muted?: unknown; hello?: unknown };
  const device = toDevice(b.device);
  if (!device || !Array.isArray(b.muted)) return reply({ error: "Bad request" }, 400);
  try {
    await saveDevice(actor.userId, device, b.muted.filter((c): c is string => typeof c === "string" && findCommandChannel(c) != null));
    const got = b.hello === true ? await push([device], { title: "Alerts are on", body: "You'll hear when a trader buys, and when they get out.", url: "/command-center", tag: "command-center:hello" }) : 1;
    return got ? reply({ ok: true }) : reply({ error: "Not delivered" }, 502);
  } catch {
    return reply({ error: "Not saved" }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  const { actor, denied } = await resolveAdminApi();
  if (denied || !actor) return denied ?? reply({ error: "Forbidden" }, 403);
  const b = (await req.json().catch(() => ({}))) as { endpoint?: unknown };
  if (typeof b.endpoint !== "string") return reply({ error: "Bad request" }, 400);
  try {
    await dropDevice(actor.userId, b.endpoint);
    return reply({ ok: true });
  } catch {
    return reply({ error: "Not saved" }, 503);
  }
}
