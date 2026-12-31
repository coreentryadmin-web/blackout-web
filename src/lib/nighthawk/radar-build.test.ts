import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRadarTicker, buildSignals, lastSessionDate, sampleCloses, signalKind, withHeat } from "./radar-build";

const row = (o: Partial<Parameters<typeof buildRadarTicker>[2][number]>) => ({
  ticker: "NVDA", premium: 1_000_000, option_type: "call", strike: 150, expiry: "2026-12-18", direction: "bullish", alerted_at: "2026-12-18T15:00:00Z", ...o,
});

test("bias follows bullish premium share", () => {
  const t = buildRadarTicker("NVDA", { price: 141, change_pct: -1.2 }, [row({}), row({ premium: 3_000_000, direction: "bearish", option_type: "put" })], []);
  assert.equal(t.bull_pct, 25);
  assert.equal(t.bias, "bear");
  assert.equal(t.prints, 2);
  assert.equal(buildRadarTicker("AAPL", null, [], []).bias, "neutral");
});

test("heat is relative to the busiest name", () => {
  const [a, b, c] = withHeat([
    buildRadarTicker("A", null, [row({ premium: 10_000_000 })], []),
    buildRadarTicker("B", null, [row({ premium: 100_000 })], []),
    buildRadarTicker("C", null, [], []),
  ]);
  assert.equal(a.heat, 1);
  assert.ok(b.heat > 0 && b.heat < 1);
  assert.equal(c.heat, 0);
});

test("heat follows how fast the money came, not how much of it we read", () => {
  const spaced = (ticker: string, minutes: number) =>
    buildRadarTicker(ticker, null, [0, 1, 2, 3].map((i) => row({ alerted_at: new Date(Date.parse("2026-12-18T20:00:00Z") - i * minutes * 60_000).toISOString() })), []);
  const [fast, slow] = withHeat([spaced("FAST", 2), spaced("SLOW", 60)]);
  assert.equal(fast.premium, slow.premium);
  assert.equal(fast.heat, 1);
  assert.ok(slow.heat < 0.4, String(slow.heat));
});

test("a contract hit again and again is one row that adds up", () => {
  const hit = (at: string) => ({ ...row({ alerted_at: at, strike: 7250 }), radar: "SPX" });
  const s = buildSignals([hit("2026-12-18T20:00:00Z"), hit("2026-12-18T20:05:00Z"), hit("2026-12-18T15:00:00Z")], 10);
  assert.deepEqual(s.map((x) => [x.prints, x.premium, x.at]), [[2, 2_000_000, "2026-12-18T20:05:00Z"]]);
});

test("signals are newest first and labelled", () => {
  const s = buildSignals(
    [
      { ...row({ alert_rule: "RepeatedHitsSweep", alerted_at: "2026-12-18T15:00:00Z", dte: 0 }), radar: "NVDA" },
      { ...row({ alert_rule: "FloorTradeLargeCap", alerted_at: "2026-12-18T16:00:00Z", option_type: "put", direction: "bearish" }), radar: "SPX" },
    ],
    10
  );
  assert.deepEqual(s.map((x) => [x.ticker, x.kind, x.side, x.bias, x.zero_dte]), [
    ["SPX", "BLOCK", "P", "bear", false],
    ["NVDA", "REPEAT HITS", "C", "bull", true],
  ]);
  assert.equal(signalKind("Sweep"), "SWEEP");
});

test("sampleCloses and lastSessionDate", () => {
  assert.equal(sampleCloses(Array.from({ length: 300 }, (_, i) => ({ c: i + 1 })), 60).length, 60);
  // Sunday → Friday
  assert.equal(lastSessionDate(new Date("2026-12-20T20:00:00Z")), "2026-12-18");
  // Monday before the open → Friday
  assert.equal(lastSessionDate(new Date("2026-12-21T13:00:00Z")), "2026-12-18");
  // Monday after the open → Monday
  assert.equal(lastSessionDate(new Date("2026-12-21T16:00:00Z")), "2026-12-21");
});
