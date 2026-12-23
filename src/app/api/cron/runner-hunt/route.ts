// Cron: Night Hawk Runner Hunt tick — logs flow-flagged $1–$3 0DTE contracts and re-prices /
// grades them from their own minute bars. Driven ~every minute in market hours by the in-app RTH
// warm leader (cron-dispatch.ts), with the runner-hunt-fn Railway function every 5 min as a
// backup; the Night Hawk panel also drives a lazy tick while viewed.
import { NextRequest, NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/market-api-auth";
import { logCronRun } from "@/lib/cron-run";
import { runRunnerHuntTick } from "@/lib/nighthawk/runner-hunt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const started = Date.now();
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    // ?asof=<ISO> replays the rules at a past moment (dry run, writes nothing) — diagnosis only,
    // still behind the cron bearer.
    const asof = req.nextUrl.searchParams.get("asof");
    if (asof && Number.isFinite(Date.parse(asof))) {
      return NextResponse.json(await runRunnerHuntTick(new Date(asof), { dryRun: true }));
    }
    const payload = await runRunnerHuntTick(new Date(started));
    await logCronRun("runner-hunt", started, payload);
    return NextResponse.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const payload = { ok: false, error: message };
    await logCronRun("runner-hunt", started, payload);
    return NextResponse.json(payload, { status: 500 });
  }
}
