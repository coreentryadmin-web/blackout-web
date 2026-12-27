import test from "node:test";
import assert from "node:assert/strict";
import {
  isStripeEntitled,
  stripeCheckoutEnabled,
  parseStripePlan,
  stripePriceIdForPlan,
  stripeMetaFromSubscription,
  stripeCheckoutPath,
} from "./stripe-billing";

const NOW = Date.parse("2026-12-24T20:00:00Z");
const DAY = 86_400_000;

test("isStripeEntitled: active/trialing/past_due with a future period end grant access", () => {
  for (const s of ["active", "trialing", "past_due"]) {
    assert.equal(isStripeEntitled({ stripe_status: s, stripe_period_end: NOW + 10 * DAY }, NOW), true, s);
  }
});

test("isStripeEntitled: canceled/unpaid/incomplete never grant access", () => {
  for (const s of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"]) {
    assert.equal(isStripeEntitled({ stripe_status: s, stripe_period_end: NOW + 10 * DAY }, NOW), false, s);
  }
});

test("isStripeEntitled: a Whop-only member (no stripe fields) is NOT treated as Stripe-entitled", () => {
  assert.equal(isStripeEntitled({ tier: "premium", whop_membership_id: "mem_1" }, NOW), false);
  assert.equal(isStripeEntitled(undefined, NOW), false);
  assert.equal(isStripeEntitled(null, NOW), false);
});

test("isStripeEntitled: lapsed period end loses access after the short grace", () => {
  assert.equal(isStripeEntitled({ stripe_status: "active", stripe_period_end: NOW - 2 * 60 * 60 * 1000 }, NOW), true);
  assert.equal(isStripeEntitled({ stripe_status: "active", stripe_period_end: NOW - 2 * DAY }, NOW), false);
});

test("stripeCheckoutEnabled needs the public flag AND secret key AND both prices", () => {
  const full = {
    NEXT_PUBLIC_STRIPE_CHECKOUT: "1",
    STRIPE_SECRET_KEY: "sk_test_x",
    STRIPE_PRICE_MONTHLY: "price_m",
    STRIPE_PRICE_YEARLY: "price_y",
  };
  assert.equal(stripeCheckoutEnabled(full), true);
  assert.equal(stripeCheckoutEnabled({ ...full, NEXT_PUBLIC_STRIPE_CHECKOUT: undefined }), false);
  assert.equal(stripeCheckoutEnabled({ ...full, STRIPE_SECRET_KEY: "" }), false);
  assert.equal(stripeCheckoutEnabled({ ...full, STRIPE_PRICE_YEARLY: " " }), false);
  assert.equal(stripeCheckoutEnabled({}), false);
});

test("plan parsing and price lookup", () => {
  const env = { STRIPE_PRICE_MONTHLY: "price_m", STRIPE_PRICE_YEARLY: "price_y" };
  assert.equal(parseStripePlan("monthly"), "monthly");
  assert.equal(parseStripePlan("yearly"), "yearly");
  assert.equal(parseStripePlan("weekly"), null);
  assert.equal(parseStripePlan(null), null);
  assert.equal(stripePriceIdForPlan("monthly", env), "price_m");
  assert.equal(stripePriceIdForPlan("yearly", env), "price_y");
  assert.equal(stripeCheckoutPath("yearly"), "/api/billing/checkout?plan=yearly");
});

test("stripeMetaFromSubscription reads period end from the item (new API) or the sub (old API)", () => {
  const env = { STRIPE_PRICE_MONTHLY: "price_m", STRIPE_PRICE_YEARLY: "price_y" };
  const endSec = Math.floor((NOW + 30 * DAY) / 1000);
  const fromItem = stripeMetaFromSubscription(
    { id: "sub_1", status: "active", customer: "cus_1", items: { data: [{ current_period_end: endSec, price: { id: "price_y" } }] } },
    env
  );
  assert.deepEqual(fromItem, {
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_1",
    stripe_status: "active",
    stripe_period_end: endSec * 1000,
    stripe_plan: "yearly",
  });
  const fromSub = stripeMetaFromSubscription(
    { id: "sub_2", status: "canceled", customer: { id: "cus_2" }, current_period_end: endSec, items: { data: [] } },
    env
  );
  assert.equal(fromSub.stripe_customer_id, "cus_2");
  assert.equal(fromSub.stripe_period_end, endSec * 1000);
  assert.equal(fromSub.stripe_plan, null);
  assert.equal(isStripeEntitled(fromSub as Record<string, unknown>, NOW), false);
});

test("stripe keys resolve from aliases by prefix", async () => {
  const { stripeSecretKey, stripeWebhookSecret, stripeCheckoutEnabled } = await import("./stripe-billing");
  const env = { sk: "sk_test_abc", secret: "pk_test_x", secret1: "whsec_def" };
  assert.equal(stripeSecretKey(env), "sk_test_abc");
  assert.equal(stripeWebhookSecret(env), "whsec_def");
  assert.equal(stripeSecretKey({ secret: "whsec_def" }), null);
  assert.equal(stripeSecretKey({ STRIPE_SECRET_KEY: "sk_live_1", sk: "sk_test_2" }), "sk_live_1");
  assert.equal(
    stripeCheckoutEnabled({ NEXT_PUBLIC_STRIPE_CHECKOUT: "1", secret: "sk_test_a", STRIPE_PRICE_MONTHLY: "p1", STRIPE_PRICE_YEARLY: "p2" }),
    true
  );
});
