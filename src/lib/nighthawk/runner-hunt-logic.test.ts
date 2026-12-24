import { test } from "node:test";
import assert from "node:assert/strict";
import { detectRunners, runnerOcc, otmPct, runnerStatus, runnerStats, type RunnerFlowRow } from "./runner-hunt-logic";

// 2026-12-21 is a Monday. 15:00Z = 10:00 ET (EST).
const TODAY = "2026-12-21";
const at = (hhmmUtc: string) => `${TODAY}T${hhmmUtc}:00.000Z`;
const NOW_10AM = Date.parse(at("15:00"));

function row(p: Partial<RunnerFlowRow>): RunnerFlowRow {
  return {
    ticker: "SPXW",
    premium: 50_000,
    option_type: "call",
    expiry: TODAY,
    strike: 7330,
    alerted_at: at("14:55"),
    fill_price: 2.1,
    trade_count: 1,
    ask_pct: 80,
    ...p,
  };
}

const spots = { SPX: 7300, TSLA: 400, META: 700 };

test("runnerOcc builds OCC symbols for SPXW and single stocks", () => {
  assert.equal(runnerOcc("SPX", TODAY, "C", 7330), "O:SPXW261221C07330000");
  assert.equal(runnerOcc("TSLA", TODAY, "P", 392.5), "O:TSLA261221P00392500");
});

test("otmPct is positive out of the money for both sides", () => {
  assert.ok(Math.abs(otmPct("C", 404, 400) - 1) < 1e-9);
  assert.ok(Math.abs(otmPct("P", 396, 400) - 1) < 1e-9);
  assert.ok(otmPct("C", 396, 400) < 0);
});

test("heavy SPX flow on a $1–$3 0DTE contract qualifies; prints and premium aggregate", () => {
  const got = detectRunners([row({}), row({ alerted_at: at("14:58"), fill_price: 2.4 })], { today: TODAY, nowMs: NOW_10AM, spots });
  assert.equal(got.length, 1);
  assert.equal(got[0].occ, "O:SPXW261221C07330000");
  assert.equal(got[0].flow_premium, 100_000);
  assert.equal(got[0].prints, 2);
  assert.equal(got[0].entry_price, 2.4, "entry = latest print's fill");
});

test("thin contracts are skipped: one print, or too little premium", () => {
  assert.equal(detectRunners([row({ premium: 90_000 })], { today: TODAY, nowMs: NOW_10AM, spots }).length, 0, "single print");
  assert.equal(detectRunners([row({ premium: 20_000 }), row({ premium: 20_000 })], { today: TODAY, nowMs: NOW_10AM, spots }).length, 0, "under SPX premium floor");
});

test("price band, expiry, lookback and ask-side filters", () => {
  const two = (p: Partial<RunnerFlowRow>) => [row(p), row(p)];
  const ctx = { today: TODAY, nowMs: NOW_10AM, spots };
  assert.equal(detectRunners(two({ fill_price: 0.6 }), ctx).length, 0, "below $1");
  assert.equal(detectRunners(two({ fill_price: 3.5 }), ctx).length, 0, "above $3");
  assert.equal(detectRunners(two({ expiry: "2026-12-22" }), ctx).length, 0, "not 0DTE");
  assert.equal(detectRunners(two({ alerted_at: at("14:30") }), ctx).length, 0, "older than 20 min");
  assert.equal(detectRunners(two({ ask_pct: 30 }), ctx).length, 0, "sold at the bid, not bought");
});

test("nothing fires outside 9:35–15:30 ET", () => {
  const rows = [row({ alerted_at: at("14:33") }), row({ alerted_at: at("14:33") })];
  assert.equal(detectRunners(rows, { today: TODAY, nowMs: Date.parse(at("14:34")), spots }).length, 0, "9:34 ET");
  const late = [row({ alerted_at: at("20:35") }), row({ alerted_at: at("20:35") })];
  assert.equal(detectRunners(late, { today: TODAY, nowMs: Date.parse(at("20:40")), spots }).length, 0, "15:40 ET");
});

test("Mag 7: only TSLA/META, only 1–2% OTM, never 1–2 PM ET", () => {
  const stock = (p: Partial<RunnerFlowRow>) => [row({ ticker: "TSLA", strike: 406, ...p }), row({ ticker: "TSLA", strike: 406, ...p })];
  const ctx = { today: TODAY, nowMs: NOW_10AM, spots };
  assert.equal(detectRunners(stock({}), ctx).length, 1, "TSLA 1.5% OTM call qualifies");
  assert.equal(detectRunners(stock({ strike: 401 }), ctx).length, 0, "0.25% OTM is too close");
  assert.equal(detectRunners(stock({ strike: 412 }), ctx).length, 0, "3% OTM is too far");
  assert.equal(detectRunners(stock({ ticker: "NVDA" }), ctx).length, 0, "NVDA not in the runner set");
  const lunch = [row({ ticker: "META", strike: 710, alerted_at: at("18:20") }), row({ ticker: "META", strike: 710, alerted_at: at("18:25") })];
  assert.equal(detectRunners(lunch, { today: TODAY, nowMs: Date.parse(at("18:30")), spots }).length, 0, "1:30 PM ET dead zone");
});

test("runnerStatus: $10 beats 3x, graded dead vs closed", () => {
  assert.equal(runnerStatus({ entry_price: 2, peak_price: 11, last_price: 0, graded: true }), "HIT_10");
  assert.equal(runnerStatus({ entry_price: 2, peak_price: 6.5, last_price: 4, graded: false }), "TRIPLED");
  assert.equal(runnerStatus({ entry_price: 2, peak_price: 3, last_price: 2.5, graded: false }), "RUNNING");
  assert.equal(runnerStatus({ entry_price: 2, peak_price: 3, last_price: 0.05, graded: true }), "DEAD");
  assert.equal(runnerStatus({ entry_price: 2, peak_price: 3, last_price: 1.2, graded: true }), "CLOSED");
});

test("runnerStats counts only graded alerts", () => {
  const s = runnerStats([
    { underlying: "SPX", entry_price: 2, peak_price: 12, graded: true },
    { underlying: "SPX", entry_price: 2, peak_price: 7, graded: true },
    { underlying: "TSLA", entry_price: 2, peak_price: 2.5, graded: true },
    { underlying: "SPX", entry_price: 2, peak_price: 20, graded: false },
  ]);
  assert.equal(s.graded, 3);
  assert.equal(s.hit10, 1);
  assert.equal(s.tripled, 2);
  assert.equal(s.spx_graded, 2);
  assert.equal(s.spx_hit10_rate, 0.5);
});

test("sessionYmd: pg Date and string session dates both become YYYY-MM-DD (minute-bars URL)", async () => {
  const { sessionYmd } = await import("./runner-hunt-logic");
  assert.equal(sessionYmd(new Date("2026-12-24T00:00:00.000Z")), "2026-12-24");
  assert.equal(sessionYmd("2026-12-24"), "2026-12-24");
  assert.equal(sessionYmd("2026-12-24T00:00:00.000Z"), "2026-12-24");
});
