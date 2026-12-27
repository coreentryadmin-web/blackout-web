import "server-only";
import Stripe from "stripe";
import { stripeSecretKey } from "./stripe-billing";

let client: Stripe | null = null;

/** Lazily-built Stripe client. Throws only when actually used without a key. */
export function getStripe(): Stripe {
  const key = stripeSecretKey();
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set");
  if (!client) client = new Stripe(key, { appInfo: { name: "blackout-web" } });
  return client;
}
