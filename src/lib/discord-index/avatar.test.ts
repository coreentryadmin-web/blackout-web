import { test } from "node:test";
import assert from "node:assert/strict";
import { discordAvatarUrl, roleColorHex } from "./avatar";

test("guild avatar wins, animated hashes use gif", () => {
  assert.equal(
    discordAvatarUrl({ guildId: "g", userId: "1", guildAvatar: "a_abc", userAvatar: "xyz" }),
    "https://cdn.discordapp.com/guilds/g/users/1/avatars/a_abc.gif?size=128"
  );
  assert.equal(discordAvatarUrl({ guildId: "g", userId: "1", userAvatar: "xyz" }), "https://cdn.discordapp.com/avatars/1/xyz.png?size=128");
});

test("default avatar from snowflake", () => {
  assert.match(discordAvatarUrl({ guildId: "g", userId: "1504001263795306587" }), /embed\/avatars\/[0-5]\.png$/);
  assert.match(discordAvatarUrl({ guildId: "g", userId: "not-a-number" }), /embed\/avatars\/0\.png$/);
});

test("role colors", () => {
  assert.equal(roleColorHex(0), null);
  assert.equal(roleColorHex(0x23a55a), "#23a55a");
});
