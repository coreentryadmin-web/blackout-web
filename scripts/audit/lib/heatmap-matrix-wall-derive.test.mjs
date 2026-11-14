import { before, test, mock } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveWalls as auditDeriveWalls } from "./heatmap-matrix-wall-derive.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..", "..", "..");

// `scripts/heatmap-matrix-audit.mjs`'s header claims this helper "Mirrors the invariant layers
// in src/lib/correctness/heatmap-verifier.ts" — but nothing ever proved that beyond reading the
// source once. This test is the actual oracle-parity check: it imports the REAL, exported
// production `deriveWalls` from heatmap-verifier.ts (not a re-implementation, not a fixture
// someone hand-copied) and asserts the audit script's own copy agrees with it, strike for strike,
// including on the exact-tie case that was the whole reason heatmap-verifier.ts's own copy needed
// a 2026-11-01 bug fix (see that file's own header comment on `deriveWalls`).
//
// heatmap-verifier.ts does `import "server-only"`, which crashes under plain `node --test` (no
// Next.js "react-server" export condition) — stub it the same way heatmap-verifier.test.ts already
// does. heatmap-verifier.ts is an ALIAS ("@/...") import graph, so mock.module() (RELATIVE-only,
// per this repo's documented Node 20 finding) cannot intercept anything inside it anyway — every
// other import in the chain loads for REAL, unmocked, the same as heatmap-verifier.test.ts's own
// documented approach.
mock.module("server-only", { namedExports: {} });

let productionDeriveWalls;

before(async () => {
  ({ deriveWalls: productionDeriveWalls } = await import(
    join(REPO_ROOT, "src/lib/correctness/heatmap-verifier.ts")
  ));
});

test("REGRESSION: an exact tie on SPX-style decimal strikes — audit script's deriveWalls must agree with production, not with whichever strike the payload happened to insert first", () => {
  // Same shape as heatmap-verifier.test.ts's own tie fixtures: a decimal-keyed strike object,
  // built with the HIGHER strike inserted first, which is exactly the insertion order an unsorted
  // scan gets wrong.
  const tiedHighFirst = { "7700.5": 5e9, "7650.5": 5e9, "7800.5": 1e9 };
  const tiedLowFirst = { "7650.5": 5e9, "7700.5": 5e9, "7800.5": 1e9 };

  assert.equal(productionDeriveWalls(tiedHighFirst).callWall, 7650.5, "sanity: production keeps the lower strike");
  assert.equal(auditDeriveWalls(tiedHighFirst).callWall, productionDeriveWalls(tiedHighFirst).callWall);
  assert.equal(auditDeriveWalls(tiedLowFirst).callWall, productionDeriveWalls(tiedLowFirst).callWall);

  const tiedPutHighFirst = { "7700.5": -5e9, "7650.5": -5e9, "7600.5": -1e9 };
  const tiedPutLowFirst = { "7650.5": -5e9, "7700.5": -5e9, "7600.5": -1e9 };
  assert.equal(productionDeriveWalls(tiedPutHighFirst).putWall, 7650.5, "sanity: production keeps the lower strike");
  assert.equal(auditDeriveWalls(tiedPutHighFirst).putWall, productionDeriveWalls(tiedPutHighFirst).putWall);
  assert.equal(auditDeriveWalls(tiedPutLowFirst).putWall, productionDeriveWalls(tiedPutLowFirst).putWall);

  const tiedKingHighFirst = { "7700.5": 5e9, "7650.5": -5e9, "7600.5": 1e9 };
  assert.equal(productionDeriveWalls(tiedKingHighFirst).king, 7650.5, "sanity: production keeps the lower |net| tie");
  assert.equal(auditDeriveWalls(tiedKingHighFirst).king, productionDeriveWalls(tiedKingHighFirst).king);
});

test("tie-break determinism holds under the spot side-constraint too, matching production", () => {
  const tiedHighFirst = { "710.5": 5e9, "700.5": 5e9, "720.5": 1e9 };
  const tiedLowFirst = { "700.5": 5e9, "710.5": 5e9, "720.5": 1e9 };
  // Spot sits below both tied strikes, so the constraint doesn't exclude either — the tie-break
  // is still the only thing deciding it, and it must still deterministically pick the lower one.
  assert.equal(productionDeriveWalls(tiedHighFirst, 690).callWall, 700.5);
  assert.equal(auditDeriveWalls(tiedHighFirst, 690).callWall, productionDeriveWalls(tiedHighFirst, 690).callWall);
  assert.equal(auditDeriveWalls(tiedLowFirst, 690).callWall, productionDeriveWalls(tiedLowFirst, 690).callWall);
});

test("ordinary (non-tied) books agree with production, unconstrained and constrained", () => {
  const spy = { 760: -3e8, 765: -9e8, 770: -1e8, 775: 2e9, 780: 8e9, 785: 1e9 };
  assert.deepEqual(auditDeriveWalls(spy), productionDeriveWalls(spy));
  assert.deepEqual(auditDeriveWalls(spy, 777.06), productionDeriveWalls(spy, 777.06));

  const spx = { 7500: -1.468e9, 7800: 1.075e10, 7810: 6.809e9, 8000: -2.086e9 };
  assert.deepEqual(auditDeriveWalls(spx), productionDeriveWalls(spx));
  assert.deepEqual(auditDeriveWalls(spx, 7788.84), productionDeriveWalls(spx, 7788.84));
});

test("empty/garbage input: both agree on nulls, no fabricated wall", () => {
  assert.deepEqual(auditDeriveWalls({}), productionDeriveWalls({}));
  assert.deepEqual(auditDeriveWalls({ abc: 5, 700: "x" }), productionDeriveWalls({ abc: 5, 700: "x" }));
});
