import { test } from "node:test";
import assert from "node:assert/strict";
import { isTraderQuestion, questionWindowDays, renumberCitations } from "./ask-helpers";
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
