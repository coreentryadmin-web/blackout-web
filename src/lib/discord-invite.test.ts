import { test } from "node:test";
import assert from "node:assert/strict";
import { discordInviteCode, freeSpotsLeft } from "./discord-invite";

test("discordInviteCode reads discord.gg and discord.com/invite links", () => {
  assert.equal(discordInviteCode("https://discord.gg/j9FNuBXfMH"), "j9FNuBXfMH");
  assert.equal(discordInviteCode("https://discord.com/invite/abc-123"), "abc-123");
  assert.equal(discordInviteCode("https://example.com"), null);
});

test("freeSpotsLeft counts down to zero and never goes negative", () => {
  assert.equal(freeSpotsLeft(423), 77);
  assert.equal(freeSpotsLeft(500), 0);
  assert.equal(freeSpotsLeft(612), 0);
});
