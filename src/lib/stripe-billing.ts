/**
 * Stripe signup — runs NEXT TO Whop, never instead of it.
 *
 * Existing members keep billing on Whop untouched. New signups go through Stripe Checkout once
 * NEXT_PUBLIC_STRIPE_CHECKOUT=1 (and the server keys) are set; until then everything here is inert
 * and the site keeps sending buyers to Whop.
 *
 * Access rule: a user is premium if Whop says so OR their Stripe subscription is entitled. The
 * Stripe state lives in Clerk publicMetadata (stripe_* fields, written only by the Stripe webhook),
 * and syncWhopMembershipForEmail consults `isStripeEntitled` so a Whop sync / nightly reconcile can
 * never downgrade a Stripe payer to free.
 *
 * Pure helpers only (no SDK import) so they're unit-testable and safe in any bundle.
 */

export type StripePlan = "monthly" | "yearly";

/** Stripe subscription fields mirrored into Clerk publicMetadata. */
export type StripeMembershipMeta = {
  stripe_customer_id?: string | null;
  stripe_subscription_id?: string | null;
  /** Stripe subscription.status (active, trialing, past_due, canceled, unpaid, incomplete, …). */
  stripe_status?: string | null;
  /** End of the paid period, epoch ms. Access holds until then even after cancel-at-period-end. */
  stripe_period_end?: number | null;
  stripe_plan?: StripePlan | null;
};

/** Statuses that grant access (past_due = card retrying; Stripe's own dunning decides the end). */
const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);

/** Small slack so a renewal webhook landing a few minutes late doesn't flicker access. */
const PERIOD_END_GRACE_MS = 6 * 60 * 60 * 1000;

export function isStripeEntitled(
  meta: Record<string, unknown> | undefined | null,
  nowMs: number = Date.now()
): boolean {
  if (!meta) return false;
  const status = typeof meta.stripe_status === "string" ? meta.stripe_status : "";
  if (!ENTITLED_STATUSES.has(status)) return false;
  const end = typeof meta.stripe_period_end === "number" ? meta.stripe_period_end : 0;
  // No period end recorded but status is good → trust the status (webhook will correct it).
  if (!end) return true;
  return end + PERIOD_END_GRACE_MS > nowMs;
}

/** Extra variable names the Stripe keys may have been saved under in Railway. */
const STRIPE_KEY_ALIASES = ["sk", "secret", "secret1", "STRIPE_SECRET", "STRIPE_KEY"];

function findByPrefix(
  env: Record<string, string | undefined>,
  primary: string,
  prefixes: string[]
): string | null {
  const own = env[primary]?.trim();
  if (own) return own;
  for (const name of STRIPE_KEY_ALIASES) {
    const v = env[name]?.trim();
    if (v && prefixes.some((p) => v.startsWith(p))) return v;
  }
  return null;
}

/** Stripe secret key: STRIPE_SECRET_KEY, else an alias holding an sk_/rk_ key. */
export function stripeSecretKey(env: Record<string, string | undefined> = process.env): string | null {
  return findByPrefix(env, "STRIPE_SECRET_KEY", ["sk_test_", "sk_live_", "rk_test_", "rk_live_"]);
}

/** Webhook signing secret: STRIPE_WEBHOOK_SECRET, else an alias holding a whsec_ value. */
export function stripeWebhookSecret(env: Record<string, string | undefined> = process.env): string | null {
  return findByPrefix(env, "STRIPE_WEBHOOK_SECRET", ["whsec_"]);
}

/** Server-side switch: Stripe checkout only turns on once the public flag AND keys are set. */
export function stripeCheckoutEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (
    env.NEXT_PUBLIC_STRIPE_CHECKOUT === "1" &&
    !!stripeSecretKey(env) &&
    !!env.STRIPE_PRICE_MONTHLY?.trim() &&
    !!env.STRIPE_PRICE_YEARLY?.trim()
  );
}

export function parseStripePlan(v: string | null | undefined): StripePlan | null {
  return v === "monthly" || v === "yearly" ? v : null;
}

export function stripePriceIdForPlan(
  plan: StripePlan,
  env: Record<string, string | undefined> = process.env
): string | null {
  const id = plan === "monthly" ? env.STRIPE_PRICE_MONTHLY : env.STRIPE_PRICE_YEARLY;
  return id?.trim() || null;
}

export function stripePlanForPriceId(
  priceId: string | null | undefined,
  env: Record<string, string | undefined> = process.env
): StripePlan | null {
  if (!priceId) return null;
  if (priceId === env.STRIPE_PRICE_MONTHLY?.trim()) return "monthly";
  if (priceId === env.STRIPE_PRICE_YEARLY?.trim()) return "yearly";
  return null;
}

/** Minimal shape of a Stripe Subscription that we read (kept loose to avoid SDK-version coupling). */
export type StripeSubscriptionLike = {
  id: string;
  status: string;
  customer: string | { id: string };
  metadata?: Record<string, string> | null;
  /** Older API versions put this on the subscription… */
  current_period_end?: number | null;
  /** …newer ones put it on each item. */
  items?: { data?: Array<{ current_period_end?: number | null; price?: { id?: string } | null }> } | null;
};

/** Map a Stripe subscription to the Clerk metadata we store. */
export function stripeMetaFromSubscription(
  sub: StripeSubscriptionLike,
  env: Record<string, string | undefined> = process.env
): StripeMembershipMeta {
  const item = sub.items?.data?.[0];
  const endSec = item?.current_period_end ?? sub.current_period_end ?? null;
  return {
    stripe_customer_id: typeof sub.customer === "string" ? sub.customer : sub.customer?.id ?? null,
    stripe_subscription_id: sub.id,
    stripe_status: sub.status,
    stripe_period_end: endSec ? endSec * 1000 : null,
    stripe_plan: stripePlanForPriceId(item?.price?.id, env),
  };
}

/** Public URL for the Stripe checkout route behind every Join / Upgrade button. */
export function stripeCheckoutPath(plan: StripePlan): string {
  return `/api/billing/checkout?plan=${plan}`;
}
