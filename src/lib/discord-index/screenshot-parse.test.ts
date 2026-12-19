import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRead } from "./screenshot-parse";

test("parses model JSON, tolerating extra text", () => {
  const r = parseRead('Here: {"is_pnl": true, "percent": 107.5, "dollars": 430, "outcome": "win", "tickers": ["amd"], "summary": "AMD 440P closed  +107.5%, +$430"}');
  assert.deepEqual(r, { is_pnl: true, percent: 107.5, dollars: 430, outcome: "win", tickers: ["AMD"], summary: "AMD 440P closed +107.5%, +$430" });
});

test("bad input gives null or safe defaults", () => {
  assert.equal(parseRead(null), null);
  assert.equal(parseRead("no json"), null);
  const r = parseRead('{"is_pnl": "yes", "percent": "12", "outcome": "huge"}');
  assert.deepEqual(r, { is_pnl: false, percent: null, dollars: null, outcome: "unknown", tickers: [], summary: null });
});
