import { test } from "node:test";
import assert from "node:assert/strict";
import { atPrice, biggestMarks, buildRadarTicker, buildSignals, joinBars, lastSessionDate, moneyByCandle, sampleCloses, sessionCandles, signalKind, withHeat } from "./radar-build";

const row = (o: Partial<Parameters<typeof buildRadarTicker>[2][number]>) => ({
  ticker: "NVDA", premium: 1_000_000, option_type: "call", strike: 150, expiry: "2026-12-18", direction: "bullish", alerted_at: "2026-12-18T15:00:00Z", ask_pct: 90, ...o,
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
  // New Year's Day is a Friday with no session.
  assert.equal(lastSessionDate(new Date("2027-01-01T16:00:00Z")), "2026-12-31");
});

test("candles cover regular hours only and carry VWAP", () => {
  const at = (hhmm: string) => Date.parse(`2026-12-18T${hhmm}:00Z`);
  const bar = (t: number, c: number, v = 100) => ({ t, o: c, h: c, l: c, c, v });
  const got = sessionCandles([bar(at("14:29"), 1), bar(at("14:30"), 10), bar(at("14:31"), 20, 300), bar(at("14:33"), 30), bar(at("21:00"), 99)]);
  assert.deepEqual(got, [
    [at("14:30") / 1000, 10, 20, 10, 20, 400, 17.5],
    [at("14:33") / 1000, 30, 30, 30, 30, 100, 20],
  ]);
  assert.equal(sessionCandles([{ ...bar(at("15:00"), 7200), v: undefined }])[0][6], 0);
});

test("marks keep the biggest trades and pin late ones to the newest candle", () => {
  const t0 = Date.parse("2026-12-18T15:00:00Z") / 1000;
  const candles = [[t0, 1, 1, 1, 1, 0, 0], [t0 + 180, 1, 1, 1, 1, 0, 0]];
  const got = biggestMarks(
    [
      row({ alerted_at: "2026-12-18T15:00:30Z", premium: 5 }),
      row({ alerted_at: "2026-12-18T15:01:30Z", premium: 6 }),
      row({ alerted_at: "2026-12-18T15:20:00Z", premium: 9, strike: 160 }),
      row({ alerted_at: "2026-12-18T15:03:30Z", premium: 1, strike: 170 }),
      row({ alerted_at: "2026-12-17T15:00:00Z", premium: 99 }),
    ],
    candles,
    2
  );
  assert.deepEqual(got.map((m) => [m.t - t0, m.usd, m.contract]), [[0, 11, "150C"], [180, 9, "160C"]]);
  assert.deepEqual(biggestMarks([row({})], [], 5), []);
});

test("option money splits by side and ignores other sessions", () => {
  const t0 = Date.parse("2026-12-18T15:00:00Z") / 1000;
  const candles = [[t0, 1, 1, 1, 1, 0, 0], [t0 + 180, 1, 1, 1, 1, 0, 0]];
  const got = moneyByCandle([row({ premium: 5 }), row({ premium: 7, option_type: "put", direction: "bearish" }), row({ premium: 99, alerted_at: "2026-12-17T15:00:00Z" })], candles);
  assert.deepEqual(got, [[t0, 5, 7]]);
});

test("live bars take over from the late feed where they start", () => {
  const late = [1, 2, 3].map((t) => ({ t, o: 10, h: 10, l: 10, c: 10 }));
  const got = joinBars(late, [{ t: 3, h: 12, l: 11, c: 12 }, { t: 4, o: 12, h: 13, l: 12, c: 13 }]);
  // A live bar with no open starts where the last one closed.
  assert.deepEqual(got.map((b) => [b.t, b.o, b.l, b.c]), [[1, 10, 10, 10], [2, 10, 10, 10], [3, 10, 10, 12], [4, 12, 12, 13]]);
  assert.equal(joinBars(late, []), late);
});

test("a newer price keeps the previous close", () => {
  assert.deepEqual(atPrice({ price: 110, change_pct: 10 }, 105), { price: 105, change_pct: 5 });
  assert.equal(atPrice(null, 105), null);
});

test("a sold put is bullish, whatever the tape's label says", () => {
  const sold = row({ option_type: "put", direction: "bearish", ask_pct: 4 });
  assert.equal(buildRadarTicker("NVDA", null, [sold], []).bias, "bull");
  const mid = buildRadarTicker("NVDA", null, [row({ ask_pct: 50 })], []);
  assert.deepEqual([mid.bull_pct, mid.bias, mid.premium], [null, "neutral", 1_000_000]);
});
