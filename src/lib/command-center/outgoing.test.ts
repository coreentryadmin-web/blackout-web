import test from "node:test";
import assert from "node:assert/strict";
import { MAX_MESSAGE, botBody, cleanMessage, cleanName, webhookBody } from "./outgoing";
import { canSendTo, COMMAND_CHANNELS } from "./channels";

test("messages are trimmed, and empty or oversized ones are refused", () => {
  assert.equal(cleanMessage("  hi\r\nthere "), "hi\nthere");
  assert.equal(cleanMessage("   "), null);
  assert.equal(cleanMessage(5), null);
  assert.equal(cleanMessage("a".repeat(MAX_MESSAGE + 1)), null);
});

test("names Discord would refuse, or that break formatting, are refused or cleaned", () => {
  assert.equal(cleanName(" Chief  "), "Chief");
  assert.equal(cleanName("**Chief**"), "Chief");
  for (const n of ["", "@@", "Discord Team", "everyone", "x".repeat(33), null]) assert.equal(cleanName(n), null, String(n));
});

test("nothing sent from the site can ping the server", () => {
  for (const b of [webhookBody("Chief", "@everyone hi"), botBody("Chief", "@everyone hi")]) assert.deepEqual(b.allowed_mentions, { parse: [] });
});

test("alert channels are read-only from the site", () => {
  for (const c of COMMAND_CHANNELS) assert.equal(canSendTo(c), c.group !== "alerts", c.name);
});
