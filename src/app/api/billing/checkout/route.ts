import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth-server";
import { clerkClient } from "@clerk/nextjs/server";
import { parseTier } from "@/lib/tiers";
import { SITE } from "@/lib/site";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";
import { getStripe } from "@/lib/stripe-server";
import {
  isStripeEntitled,
  parseStripePlan,
  stripeCheckoutEnabled,
  stripeCheckoutPath,
  stripePriceIdForPlan,
} from "@/lib/stripe-billing";

export const dynamic = "force-dynamic";

/** 303 redirect that is never cached (per-user destination). */
function go(url: string) {
  return NextResponse.redirect(url, { status: 303, headers: NO_STORE_HEADERS });
}

/**
 * GET /api/billing/checkout?plan=monthly|yearly — every Join / Upgrade button lands here once
 * Stripe is switched on. Plain links (no client JS) so it works from any page and from email.
 *
 *  - Stripe off            → send the buyer to the existing pricing page (Whop keeps working).
 *  - signed out            → sign up first, then come straight back here.
 *  - already premium       → account page (Whop OR Stripe member — never bill anyone twice).
 *  - otherwise             → a fresh Stripe Checkout session for the chosen plan.
 */
export async function GET(req: NextRequest) {
  const base = SITE.url.replace(/\/$/, "");
  const plan = parseStripePlan(req.nextUrl.searchParams.get("plan")) ?? "monthly";

  if (!stripeCheckoutEnabled()) {
    return go(`${base}/pricing`);
  }

  const { userId } = await auth();
  if (!userId) {
    const back = encodeURIComponent(stripeCheckoutPath(plan));
    return go(`${base}/sign-up?redirect_url=${back}`);
  }

  const client = await clerkClient();
  const user = await client.users.getUser(userId);
  const meta = (user.publicMetadata ?? {}) as Record<string, unknown>;
  if (parseTier(meta.tier) === "premium" || isStripeEntitled(meta)) {
    return go(`${base}/account?already_member=1`);
  }

  const price = stripePriceIdForPlan(plan);
  if (!price) return go(`${base}/pricing`);

  const email =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ?? undefined;
  const existingCustomer =
    typeof meta.stripe_customer_id === "string" && meta.stripe_customer_id ? meta.stripe_customer_id : undefined;

  try {
    const session = await getStripe().checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price, quantity: 1 }],
      client_reference_id: userId,
      ...(existingCustomer ? { customer: existingCustomer } : { customer_email: email }),
      // The webhook maps every subscription event back to this Clerk user via this metadata.
      subscription_data: { metadata: { clerk_user_id: userId, plan } },
      metadata: { clerk_user_id: userId, plan },
      allow_promotion_codes: true,
      success_url: `${base}/account?welcome=1`,
      cancel_url: `${base}/pricing`,
    });
    if (!session.url) throw new Error("Stripe returned no checkout URL");
    return go(session.url);
  } catch (error) {
    console.error("[billing checkout]", error);
    return go(`${base}/pricing?checkout_error=1`);
  }
}
