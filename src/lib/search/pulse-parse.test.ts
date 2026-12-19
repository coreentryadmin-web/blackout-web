import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanDiscordText, parseWin } from "./pulse-parse";

test("parseWin picks the best percent and the contract", () => {
  const w = parseWin("CLOSED · AMD 440P · entry 5.30 → trim +72% then +107% 🔥");
  assert.deepEqual(w && { label: w.label, contract: w.contract }, { label: "+107%", contract: "AMD 440P" });
});

test("parseWin reads dollar gains", () => {
  assert.equal(parseWin("+ $4,497.47 for the week")?.label, "+$4,497");
});

test("parseWin ignores losses and plain numbers", () => {
  assert.equal(parseWin("MU 790C stopped -22%"), null);
  assert.equal(parseWin("SPX at 6050 today"), null);
});

test("cleanDiscordText strips Discord markup", () => {
  assert.equal(cleanDiscordText("**GM** <@123> see <#456> <:fire:789> https://x.com/a"), "GM @member see #channel :fire: 🔗");
  assert.equal(cleanDiscordText("a".repeat(30), 10), `${"a".repeat(9)}…`);
});
