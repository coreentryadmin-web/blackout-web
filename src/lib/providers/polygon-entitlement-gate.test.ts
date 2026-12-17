import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DENY_TTL_MS,
  isEndpointDenied,
  noteEndpointStatus,
  __resetEntitlementGate,
} from "./polygon-entitlement-gate";

test("a 403 closes the endpoint until the TTL passes, then reopens", () => {
  __resetEntitlementGate();
  const t0 = 1_000_000;
  assert.equal(isEndpointDenied("option-trades/trades", t0), false);
  noteEndpointStatus("option-trades/trades", 403, t0);
  assert.equal(isEndpointDenied("option-trades/trades", t0 + 1), true);
  assert.equal(isEndpointDenied("other", t0 + 1), false);
  assert.equal(isEndpointDenied("option-trades/trades", t0 + DENY_TTL_MS), false);
});

test("only 403 closes; a success clears; other errors don't close", () => {
  __resetEntitlementGate();
  noteEndpointStatus("k", 500, 0);
  noteEndpointStatus("k", 429, 0);
  assert.equal(isEndpointDenied("k", 1), false);
  noteEndpointStatus("k", 403, 0);
  noteEndpointStatus("k", 200, 1);
  assert.equal(isEndpointDenied("k", 2), false);
});
