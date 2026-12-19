import { test } from "node:test";
import assert from "node:assert/strict";
import { citationKeys, isTraderQuestion, questionWindowDays, renumberCitations } from "./ask-helpers";
import { toOrTsQuery } from "../discord-index/tsquery";

test("question window", () => {
  assert.equal(questionWindowDays("What are today's results?"), 1);
  assert.equal(questionWindowDays("top trader this week"), 7);
  assert.equal(questionWindowDays("Who is the top trader this month?"), 31);
  assert.equal(questionWindowDays("How does Thermal work?"), 30);
});

test("trader questions", () => {
  assert.equal(isTraderQuestion("Who is the top trader?"), true);
  assert.equal(isTraderQuestion("What are today's results?"), true);
  assert.equal(isTraderQuestion("How does Thermal work?"), false);
});

test("tsquery is sanitized", () => {
  assert.equal(toOrTsQuery("NVDA's 150C & stuff!"), "nvda | 150c | stuff");
  assert.equal(toOrTsQuery("!!!"), "");
  assert.ok(!toOrTsQuery("a'); drop table x;--").includes("'"));
});

test("citations are renumbered to the shown source cards", () => {
  assert.equal(
    renumberCitations("Trade Monkey leads [D12][D3]. See Thermal [S2]. Old [D40].", ["D12", "D3", "S2"]),
    "Trade Monkey leads [1][2]. See Thermal [3]. Old."
  );
});

test("citation ranges and lists map to shown cards", () => {
  assert.equal(renumberCitations("Thermal snapshots show no gamma [D31–D50].", ["D40", "D33"]), "Thermal snapshots show no gamma [2][1].");
  assert.equal(renumberCitations("Both [D3, D9] agree.", ["D9"]), "Both [1] agree.");
});

test("citation keys", () => {
  assert.deepEqual(citationKeys("a [D2] b [D3–D5] c [S1, D2]"), ["D2", "D3", "D4", "D5", "S1"]);
});
