#!/usr/bin/env node
/**
 * Default-deny API auth guard — every API route.ts under src/app/api must call a known
 * guard helper OR be explicitly allowlisted as a public endpoint.
 *
 * Exit 1 on drift — wired into CI verify job.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** Routes intentionally public — keep this list small and documented. */
const PUBLIC_ROUTE_ALLOWLIST = new Set([
  "src/app/api/health/route.ts",
  "src/app/api/ready/route.ts",
  // ECS worker-tier health probes — called by ECS/ALB, not users.
  // Guarded by isIngestProcess() (returns 404 on non-worker containers).
  "src/app/api/worker/boot/route.ts",
  "src/app/api/worker/health/route.ts",
  "src/app/api/worker/ready/route.ts",
  "src/app/api/webhook/whop/route.ts",
  // Stripe subscription webhook — authenticated by the Stripe-Signature HMAC
  // (constructEvent with STRIPE_WEBHOOK_SECRET), rejected 400 when unsigned/forged.
  "src/app/api/webhook/stripe/route.ts",
  "src/app/api/webhooks/clerk/route.ts",
  "src/app/api/webhook/clerk/route.ts",
  // Resend's own delivery/engagement webhook (email.sent/delivered/opened/...) —
  // verified via the Resend SDK's built-in resend.webhooks.verify() (Svix-based),
  // same pattern as the Whop/Clerk webhooks above.
  "src/app/api/webhook/resend/route.ts",
  "src/app/api/market/regime/route.ts",
  // The signed, expiring card image a social platform FETCHES for itself. TikTok's
  // PULL_FROM_URL and Instagram's Graph API do not accept raw bytes for a still and do not
  // carry our cookies, so this cannot take a session guard — the request is made by Meta or
  // ByteDance, not by a member.
  //
  // Authorisation is an HMAC over turn id + OWNER + size + format + expiry
  // (`verifyCardLink`, constant-time, expiry checked after the signature). OWNERSHIP is
  // still enforced by the same `fetchLargoTurnResults(turnId, userId)` JOIN the
  // authenticated path uses — the signature says which user to scope the read to, it does
  // NOT replace the scoping. Every rejection returns an identical 404 so the endpoint
  // cannot be used to probe which turn ids exist.
  "src/app/api/public/largo-card/[turnId]/route.ts",
  // Deliberately public write endpoint — browsers can't carry admin auth, and
  // a logged-out visitor's JS erroring is exactly the coverage it exists for.
  // Secured by per-IP rate limit + hard body-size cap, not a guard helper —
  // see src/middleware.ts's isPublicTelemetryRoute exemption + the route file.
  "src/app/api/telemetry/client-error/route.ts",
  // Same reasoning: a visitor on /sign-in isn't authenticated yet by definition,
  // so this can't require a guard helper. Same protections as the route above.
  "src/app/api/telemetry/auth-failure/route.ts",
  // Native iOS Sign in with Google/Apple bridge — public by definition (the
  // caller isn't signed in yet; this endpoint mints the session). Security is
  // enforced by verifying the provider's identity token against JWKS + the
  // audience allow-list pinned in env (`NATIVE_OAUTH_{GOOGLE,APPLE}_CLIENT_IDS`);
  // any token from a different client-id is rejected as `verify_failed`.
  "src/app/api/auth/native-oauth/complete/route.ts",
  // Deliberately public write endpoint (see docs/marketing/SEO-GROWTH.md
  // finding #7) — a logged-out visitor closing the tab is exactly who this
  // exists for, so it can't require a signed-in guard. Secured by an IP rate
  // limit (5 req/60s) + a hard body-field-length cap, matching the same
  // reasoning as the telemetry public routes above.
  "src/app/api/public/email-capture/route.ts",
  // Public Discord member count for the Features-menu Discord card — one public number, rate-limited.
  "src/app/api/public/discord-members/route.ts",
  // Deliberately public — a recipient clicking "unsubscribe" in their inbox
  // isn't signed in and shouldn't need to be. Secured by an HMAC-signed
  // per-email token (lib/email/unsubscribe-token.ts), not a guard helper —
  // an invalid/forged token is a silent no-op, never an error that leaks
  // whether an address exists.
  "src/app/api/public/email-unsubscribe/route.ts",
  // Deliberately public lead-magnet endpoint (see docs/marketing/SEO-GROWTH.md
  // finding #5). Serves ONLY a thin, several-minutes-delayed projection
  // (spot/call-put wall/flip/regime for a 3-ticker allowlist) via
  // buildPublicGexSnapshot — never the live matrix members get. Protected by
  // an IP rate limit (20 req/60s) + a shared-cache TTL that bounds upstream
  // Polygon calls to at most once per ticker per TTL regardless of traffic —
  // powers /tools/gamma-snapshot.
  "src/app/api/public/gex-snapshot/route.ts",
]);

const GUARD_PATTERNS = [
  /requireTierApi\s*\(/,
  /requireAdminApi\s*\(/,
  /resolveAdminApi\s*\(/,
  /getAdminApiActor\s*\(/,
  /isCronAuthorized\s*\(/,
  /authorizeMarketDeskApi\s*\(/,
  /authorizePremiumDeskApi\s*\(/,
  /authorizeCronOrTierApi\s*\(/,
  /requireToolApi\s*\(/,
  /webhooks\.unwrap\s*\(/,
  /wh\.verify\s*\(/,
  /if\s*\(\s*!userId\s*\)/,
];

function walkApiRoutes(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walkApiRoutes(path, out);
    else if (entry === "route.ts") out.push(path);
  }
  return out;
}

const routes = walkApiRoutes(join(ROOT, "src/app/api")).sort();
const failures = [];

for (const absPath of routes) {
  const rel = relative(ROOT, absPath).replace(/\\/g, "/");
  if (PUBLIC_ROUTE_ALLOWLIST.has(rel)) continue;

  const src = readFileSync(absPath, "utf8");
  const guarded = GUARD_PATTERNS.some((re) => re.test(src));
  if (!guarded) {
    failures.push(rel);
  }
}

console.log(`API auth guard scan: ${routes.length} routes, ${PUBLIC_ROUTE_ALLOWLIST.size} public allowlist`);

if (failures.length) {
  console.error("\n[FAIL] Routes missing a recognized auth guard:");
  for (const f of failures) console.error(`  - ${f}`);
  console.error(
    "\nAdd requireTierApi / isCronAuthorized / etc., or document the route in PUBLIC_ROUTE_ALLOWLIST."
  );
  process.exit(1);
}

console.log("GREEN — all non-public API routes declare an auth guard.");
process.exit(0);
