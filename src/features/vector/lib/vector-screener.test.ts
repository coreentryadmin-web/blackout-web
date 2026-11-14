import { test } from "node:test";
import assert from "node:assert/strict";
import {
  screenUniverse,
  screenerRegimeOf,
  flipDistancePct,
  fmtSignedDistPct,
  wallStrength,
} from "./vector-screener";
import type { VectorUniverseRow } from "./vector-universe";

function row(p: Partial<VectorUniverseRow> & { ticker: string }): VectorUniverseRow {
  return {
    ticker: p.ticker,
    spot: p.spot ?? null,
    gammaFlip: p.gammaFlip ?? null,
    vexFlip: p.vexFlip ?? null,
    topCallWall: p.topCallWall ?? null,
    topPutWall: p.topPutWall ?? null,
    topCallPct: p.topCallPct ?? null,
    topPutPct: p.topPutPct ?? null,
    asOf: p.asOf ?? null,
  };
}

const rows: VectorUniverseRow[] = [
  row({ ticker: "AAA", spot: 100, gammaFlip: 101, topCallPct: 90, topPutPct: 10 }), // below, 1% to flip, strength 90
  row({ ticker: "BBB", spot: 100, gammaFlip: 99.8, topCallPct: 40, topPutPct: 30 }), // above, 0.2% to flip, strength 40
  row({ ticker: "CCC", spot: 100, gammaFlip: 90, topCallPct: 20, topPutPct: 55 }), // above, 10% to flip, strength 55
  row({ ticker: "ZZZ", spot: null, gammaFlip: null }), // no data
];

test("screenerRegimeOf / flipDistancePct / wallStrength: basic derivations", () => {
  assert.equal(screenerRegimeOf(rows[0]!), "below");
  assert.equal(screenerRegimeOf(rows[1]!), "above");
  assert.equal(screenerRegimeOf(rows[3]!), "unknown");
  assert.equal(Math.round(flipDistancePct(rows[0]!)! * 100) / 100, 1);
  assert.equal(wallStrength(rows[2]!), 55);
  assert.equal(flipDistancePct(rows[3]!), null);
});

// REGRESSION (round 551, 2026-11-14 sign-ternary audit): VectorScanner.tsx and
// VectorTickerComparisonStrip.tsx each had their own private `fmtDist` that computed
// `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%` — native toFixed preserves the sign of a value
// whose rounded magnitude is exactly zero (`(-0.006).toFixed(1) === "-0.0"`), so a flip/wall
// distance genuinely near zero rendered the self-contradictory "-0.0%"/"+0.0%". Both now share
// this helper, which must round the magnitude before deciding the sign.
test("fmtSignedDistPct: a distance that rounds to exactly 0.0% never prints a signed zero", () => {
  assert.equal(fmtSignedDistPct(-0.006), "0.0%", "must not be \"-0.0%\"");
  assert.equal(fmtSignedDistPct(0.006), "0.0%", "must not be \"+0.0%\"");
  assert.equal(fmtSignedDistPct(-0.049), "0.0%", "must not be \"-0.0%\"");
  assert.equal(fmtSignedDistPct(0), "0.0%");
  assert.equal(fmtSignedDistPct(-0), "0.0%");
  assert.equal(fmtSignedDistPct(null), "—");
});

test("fmtSignedDistPct: ordinary signed distances keep their sign and one decimal", () => {
  assert.equal(fmtSignedDistPct(1.25), "+1.3%");
  assert.equal(fmtSignedDistPct(-1.25), "-1.3%");
  assert.equal(fmtSignedDistPct(10), "+10.0%");
});

test("preset nearest-flip: closest |flip distance| first, null-data row last", () => {
  const out = screenUniverse(rows, { preset: "nearest-flip" });
  assert.deepEqual(out.map((r) => r.ticker), ["BBB", "AAA", "CCC", "ZZZ"]);
  assert.equal(out[out.length - 1]!.ticker, "ZZZ", "no-data row sorts to the bottom");
});

test("preset most-pinned: only above-flip names, strongest wall first", () => {
  const out = screenUniverse(rows, { preset: "most-pinned" });
  // above-flip = BBB(40), CCC(55) → CCC first (55 > 40); AAA(below) and ZZZ excluded
  assert.deepEqual(out.map((r) => r.ticker), ["CCC", "BBB"]);
});

test("preset most-explosive: only below-flip names, nearest flip first", () => {
  const out = screenUniverse(rows, { preset: "most-explosive" });
  assert.deepEqual(out.map((r) => r.ticker), ["AAA"]); // only AAA is below flip
});

test("regime filter + wall-strength sort desc, nulls last", () => {
  const out = screenUniverse(rows, { regime: "all", sort: "wall-strength", dir: "desc" });
  assert.deepEqual(out.map((r) => r.ticker), ["AAA", "CCC", "BBB", "ZZZ"]);
});

test("default: ticker sort asc, never throws on empty", () => {
  assert.deepEqual(screenUniverse(rows).map((r) => r.ticker), ["AAA", "BBB", "CCC", "ZZZ"]);
  assert.deepEqual(screenUniverse([]), []);
});
