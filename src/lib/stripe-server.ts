import "server-only";
import Stripe from "stripe";

let client: Stripe | null = null;

/** Lazily-built Stripe client. Throws only when actually used without a key. */
export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  if (!client) client = new Stripe(key, { appInfo: { name: "blackout-web" } });
  return client;
}
