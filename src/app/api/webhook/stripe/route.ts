import { NextRequest, NextResponse } from "next/server";
import type Stripe from "stripe";
import { clerkClient } from "@clerk/nextjs/server";
import { getStripe } from "@/lib/stripe-server";
import { stripeMetaFromSubscription, type StripeSubscriptionLike } from "@/lib/stripe-billing";
import { syncWhopMembershipForEmail } from "@/lib/membership";
import { publishTierChanged } from "@/lib/tier-cache";
import { NO_STORE_HEADERS } from "@/lib/no-store-headers";
import { notifyOpsDiscord } from "@/features/spx/lib/spx-play-notify";

export const dynamic = "force-dynamic";

/**
 * POST /api/webhook/stripe — the ONLY writer of the stripe_* fields in Clerk publicMetadata.
 *
 * Flow per event: find the Clerk user (subscription.metadata.clerk_user_id, set at checkout) →
 * mirror the subscription state into publicMetadata → re-run the SAME membership sync Whop uses.
 * That sync resolves premium if Whop OR Stripe is entitled (see isStripeEntitled in
 * membership.ts), so a Stripe cancel falls back to whatever Whop says (usually free) and a Whop
 * member who also has Stripe never loses access. One code path decides the tier — no second
 * tier-writer that could fight the Whop one.
 *
 * Signature-verified with STRIPE_WEBHOOK_SECRET; an unsigned/forged call is rejected with 400.
 * Returns 500 on a processing failure so Stripe retries (its retries are the self-heal).
 */

const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

async function applySubscription(sub: Stripe.Subscription, fallbackUserId?: string | null) {
  const clerkUserId = sub.metadata?.clerk_user_id || fallbackUserId || null;
  if (!clerkUserId) {
    console.warn(`[stripe webhook] subscription ${sub.id} has no clerk_user_id — skipped`);
    return;
  }
  const client = await clerkClient();
  await client.users.updateUserMetadata(clerkUserId, {
    publicMetadata: stripeMetaFromSubscription(sub as unknown as StripeSubscriptionLike),
  });

  const user = await client.users.getUser(clerkUserId);
  const email = user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress;
  if (!email) return;
  const { updatedUserIds, tier } = await syncWhopMembershipForEmail(email);
  for (const uid of updatedUserIds) publishTierChanged(uid);
  console.log(`[stripe webhook] sub=${sub.id} status=${sub.status} user=${clerkUserId} tier=${tier}`);
}

export async function POST(req: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret || !process.env.STRIPE_SECRET_KEY?.trim()) {
    return NextResponse.json({ error: "Stripe not configured" }, { status: 503, headers: NO_STORE_HEADERS });
  }
  const signature = req.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing signature" }, { status: 400, headers: NO_STORE_HEADERS });

  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(raw, signature, secret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400, headers: NO_STORE_HEADERS });
  }

  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode === "subscription" && session.subscription) {
        const subId = typeof session.subscription === "string" ? session.subscription : session.subscription.id;
        const sub = await getStripe().subscriptions.retrieve(subId);
        await applySubscription(sub, session.client_reference_id);
      }
    } else if (SUBSCRIPTION_EVENTS.has(event.type)) {
      await applySubscription(event.data.object as Stripe.Subscription);
    } else if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object as Stripe.Invoice & { subscription?: string | { id: string } | null };
      const subRef = invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null;
      const subId = typeof subRef === "string" ? subRef : subRef?.id;
      if (subId) await applySubscription(await getStripe().subscriptions.retrieve(subId));
    }
    return NextResponse.json({ received: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[stripe webhook]", event.type, error);
    void notifyOpsDiscord({
      title: "Stripe webhook FAILED (500)",
      body: `event=${event.type} id=${event.id} — Stripe will retry. error=${String(error).slice(0, 300)}`,
    }).catch(() => {});
    return NextResponse.json({ error: "Processing failed" }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
