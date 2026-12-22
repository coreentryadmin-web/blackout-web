import { test } from "node:test";
import assert from "node:assert/strict";
import { isPlanRejection } from "./uw-ws-entitlement";

// Body captured live from the production key on 2026-12-21 (UW API Basic).
const LIVE =
  "WebSocket streaming is not included in your current plan. Basic plans (API Basic and Whale Bundle Basic) include REST API access only. WebSocket access requires an Advanced plan (API Advanced or Whale Bundle Advanced), or an Enterprise or Startup API plan. Upgrade at https://unusualwhales.com/pricing";

test("the live UW API Basic handshake rejection is classified as a plan rejection", () => {
  assert.equal(isPlanRejection(401, LIVE), true);
});

test("a bare 401 (bad key) or a 5xx is not mistaken for a plan rejection", () => {
  assert.equal(isPlanRejection(401, "Unauthorized"), false);
  assert.equal(isPlanRejection(502, LIVE), false);
  assert.equal(isPlanRejection(200, LIVE), false);
});
