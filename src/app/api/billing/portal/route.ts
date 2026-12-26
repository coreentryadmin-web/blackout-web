import { NextResponse } from "next/server";
import { auth } from "@/lib/auth-server";
import { clerkClient } from "@clerk/nextjs/server";
import { SITE } from "@/lib/site";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";
import { getStripe } from "@/lib/stripe-server";

export const dynamic = "force-dynamic";

/** 303 redirect that is never cached (per-user destination). */
function go(url: string) {
  return NextResponse.redirect(url, { status: 303, headers: NO_STORE_HEADERS });
}

/**
 * GET /api/billing/portal — "Manage billing" for Stripe members: opens Stripe's own customer
 * portal (change card, switch plan, cancel, invoices). Whop members keep managing on Whop.
 */
export async function GET() {
  const base = SITE.url.replace(/\/$/, "");
  const { userId } = await auth();
  if (!userId) return go(`${base}/sign-in?redirect_url=%2Faccount`);

  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const customer = (user.publicMetadata as Record<string, unknown> | undefined)?.stripe_customer_id;
  if (typeof customer !== "string" || !customer) {
    return go(`${base}/account`);
  }

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer,
      return_url: `${base}/account`,
    });
    return go(session.url);
  } catch (error) {
    console.error("[billing portal]", error);
    return go(`${base}/account?billing_error=1`);
  }
}
