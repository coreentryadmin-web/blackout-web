import test from "node:test";
import assert from "node:assert/strict";
import type { RawMessage } from "@/lib/discord-index/ingest";
import { faceByName, faceKey, faceOf, seeFaces } from "./faces";

const m = (id: string, name: string, avatar: string | null, hook = false) => ({ id: "1", channel_id: "c", content: "", timestamp: "", edited_timestamp: null, author: { id, username: "u", global_name: name, avatar }, ...(hook && { webhook_id: id }) }) as RawMessage;

test("a member's picture is known by who they are, and follows a change", () => {
  assert.equal(seeFaces([m("10", "Chief", "aa")]), true);
  assert.equal(seeFaces([m("10", "Chief", "aa")]), false);
  assert.equal(faceOf(faceKey("10", "Chief")), "10/aa");
  assert.equal(seeFaces([m("10", "Chief", "bb")]), true);
  assert.equal(faceOf("10"), "10/bb");
  assert.equal(seeFaces([m("10", "Chief", null)]), true);
  assert.equal(faceOf("10"), null);
});

test("names posting through one webhook keep their own pictures", () => {
  seeFaces([m("11", "Kit", "cc"), m("99", "Swift Alerts", "s2", true), m("99", "Kit", "zz", true), m("99", "Swift Alerts", "s1", true)]);
  assert.equal(faceOf(faceKey("99", "Swift Alerts")), "99/s2");
  assert.equal(faceOf(faceKey("99", "Kit")), "11/cc");
  assert.equal(faceOf(faceKey("99", "Nobody")), null);
  assert.equal(faceByName("Nobody"), null);
});
