import { NextResponse } from "next/server";
import { auth } from "@/lib/auth-server";
import { clerkClient } from "@clerk/nextjs/server";
import { SITE } from "@/lib/site";
import { getStripe } from "@/lib/stripe-server";

export const dynamic = "force-dynamic";

/**
 * GET /api/billing/portal — "Manage billing" for Stripe members: opens Stripe's own customer
 * portal (change card, switch plan, cancel, invoices). Whop members keep managing on Whop.
 */
export async function GET() {
  const base = SITE.url.replace(/\/$/, "");
  const { userId } = await auth();
  if (!userId) return NextResponse.redirect(`${base}/sign-in?redirect_url=%2Faccount`, 303);

  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const customer = (user.publicMetadata as Record<string, unknown> | undefined)?.stripe_customer_id;
  if (typeof customer !== "string" || !customer) {
    return NextResponse.redirect(`${base}/account`, 303);
  }

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer,
      return_url: `${base}/account`,
    });
    return NextResponse.redirect(session.url, 303);
  } catch (error) {
    console.error("[billing portal]", error);
    return NextResponse.redirect(`${base}/account?billing_error=1`, 303);
  }
}
