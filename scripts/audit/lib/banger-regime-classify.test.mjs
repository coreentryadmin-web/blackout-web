import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emaFromCloses,
  emaStackFromCloses,
  classifyRegimeLabel,
  buildRegimeByDateMap,
  classifyVolLabel,
  median,
} from "./banger-regime-classify.mjs";

// The REAL production function (swing-ingest.ts's emaStackFromCloses) — imported live, not
// reimplemented, so the ORACLE-PARITY tests below assert this file's deliberate "copy, not
// import" (see the module header's FINDINGS 2026-11-14 note) still agrees with the actual
// shipped function, not a stale memory of it. MIN_BARS_FOR_STACK/EMA_SLOPE_WINDOW are
// module-private in swing-ingest.ts (not exported), so this is a BEHAVIORAL comparison across
// real closes arrays rather than a direct constant-equality assertion — the only way to pin them
// against drift without exporting internals a different product has no business depending on.
const { emaStackFromCloses: realEmaStackFromCloses } = await import(
  new URL("../../../src/lib/swing/swing-ingest.ts", import.meta.url).pathname
);

function makeCloses(n, start, stepPct) {
  const out = [];
  let v = start;
  for (let i = 0; i < n; i++) {
    out.push(v);
    v = v * (1 + stepPct / 100);
  }
  return out;
}

test("emaFromCloses: too few bars -> null", () => {
  assert.equal(emaFromCloses([1, 2, 3], 20), null);
});

test("emaFromCloses: a flat series' EMA converges to the flat value", () => {
  const closes = Array(60).fill(100);
  assert.equal(Math.round(emaFromCloses(closes, 20)), 100);
});

test("classifyRegimeLabel: fewer than 55 bars -> null (absent, never fabricated)", () => {
  assert.equal(classifyRegimeLabel(makeCloses(30, 100, 0.5)), null);
});

test("classifyRegimeLabel: a steady uptrend -> BULL", () => {
  const closes = makeCloses(80, 100, 0.6); // steady +0.6%/day compounding uptrend
  assert.equal(classifyRegimeLabel(closes), "BULL");
});

test("classifyRegimeLabel: a steady downtrend -> BEAR", () => {
  const closes = makeCloses(80, 100, -0.6);
  assert.equal(classifyRegimeLabel(closes), "BEAR");
});

test("classifyRegimeLabel: a mixed signal (long decline then a sharp recent uptick, so the flags disagree) -> SIDEWAYS, never forced to BULL/BEAR", () => {
  const closes = [];
  let v = 100;
  for (let i = 0; i < 70; i++) {
    closes.push(v);
    v *= 0.995; // a longer, gentle decline
  }
  for (let i = 0; i < 10; i++) {
    closes.push(v);
    v *= 1.02; // a sharp recent uptick that pulls price above the 20-EMA but not the whole stack
  }
  assert.equal(classifyRegimeLabel(closes), "SIDEWAYS");
});

test("buildRegimeByDateMap: never leaks a future bar into an earlier date's label", () => {
  const uptrend = makeCloses(80, 100, 0.6);
  const bars = uptrend.map((c, i) => ({ t: Date.UTC(2026, 0, 1 + i), c }));
  const map = buildRegimeByDateMap(bars);
  // The early dates (fewer than 55 bars seen so far) must be null/absent, not BULL --
  // proving the map is built incrementally, not from the whole series at once.
  const firstDateKey = new Date(bars[10].t).toISOString().slice(0, 10);
  assert.equal(map.get(firstDateKey), null);
  const lastDateKey = new Date(bars.at(-1).t).toISOString().slice(0, 10);
  assert.equal(map.get(lastDateKey), "BULL");
});

test("median: odd and even length arrays", () => {
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
});

test("classifyVolLabel: split at the median", () => {
  const med = median([12, 14, 16, 18, 20]);
  assert.equal(classifyVolLabel(20, med), "HIGH_VOL");
  assert.equal(classifyVolLabel(12, med), "LOW_VOL");
  assert.equal(classifyVolLabel(med, med), "HIGH_VOL"); // ties resolve to HIGH_VOL (>=)
});

// ── ORACLE PARITY: this file's emaStackFromCloses vs. the REAL swing-ingest.ts one ──
// MIN_BARS_FOR_STACK (55) and EMA_SLOPE_WINDOW (5) in banger-regime-classify.mjs are a hand
// copy of production's own module-private constants (see this module's FINDINGS 2026-11-14
// header note). Comparing OUTPUT across the exact boundary pins both constants against silent
// drift without needing them exported.

function wiggle(n, start = 100) {
  // A non-monotonic series (unlike makeCloses' pure compounding trend above) so the EMA20 vs
  // EMA50 vs EMA50-slope flags can genuinely disagree with each other -- a flat/monotonic
  // fixture would trivially agree on every flag and couldn't catch an EMA_SLOPE_WINDOW drift.
  const out = [];
  let v = start;
  for (let i = 0; i < n; i++) {
    v += Math.sin(i / 3) * 0.5 + 0.08;
    out.push(v);
  }
  return out;
}

test("oracle parity: one bar BELOW MIN_BARS_FOR_STACK -> both real and copy are absent ({})", () => {
  const closes = wiggle(54); // MIN_BARS_FOR_STACK - 1
  assert.deepEqual(emaStackFromCloses(closes), {});
  assert.deepEqual(realEmaStackFromCloses(closes), {});
});

test("oracle parity: exactly MIN_BARS_FOR_STACK bars -> real and copy agree, byte-for-byte", () => {
  const closes = wiggle(55); // MIN_BARS_FOR_STACK exactly -- the boundary itself
  const real = realEmaStackFromCloses(closes);
  const copy = emaStackFromCloses(closes);
  assert.deepEqual(copy, real, "a MIN_BARS_FOR_STACK drift between the two files would fire exactly here");
});

test("oracle parity: a longer, non-trivial series -> real and copy still agree (pins EMA_SLOPE_WINDOW too)", () => {
  for (const n of [56, 60, 75, 120]) {
    const closes = wiggle(n);
    const real = realEmaStackFromCloses(closes);
    const copy = emaStackFromCloses(closes);
    assert.deepEqual(copy, real, `n=${n}: an EMA_SLOPE_WINDOW drift would show up as a priceAboveEma20/ema50Rising mismatch`);
  }
});
