/**
 * Regression guard: `connectLive`'s live SSE tick handler captures `prevStruct` — the PRIOR
 * tick's wall/flip structure — specifically so `detectSpotStructureEvents`'s `flipStable`/
 * `callStable`/`putStable` guards can tell "the level sat still while spot moved across it"
 * (a real break) apart from "the level itself just moved onto spot" (a fabricated one; see that
 * function's own doc comment).
 *
 * `gexWallsRef.current`/`vexWallsRef.current` were correctly overwritten with `snap.walls`/
 * `snap.vexWalls` AFTER `prevStruct` captured them. `gammaFlipRef.current`/`vexFlipRef.current`
 * were overwritten with `snap.gammaFlip`/`snap.vexFlip` BEFORE `prevStruct` captured them — so by
 * the time `prevStruct.gammaFlip`/`prevStruct.vexFlip` were read, those refs already held THIS
 * tick's new value, not the previous tick's. `prevFlip` passed into `detectSpotStructureEvents`
 * was therefore always equal to the `flip` it was being compared against, so
 * `Math.round(prevFlip) === Math.round(flip)` was trivially true on every call — `flipStable`
 * could never be false, and a bad single GEX read that relocated the flip right onto a flat spot
 * could never be rejected as the fabricated break the guard exists to catch.
 *
 * Does not render VectorChart (no local test harness, per VectorChart-footer-labels.test.ts's
 * precedent); asserts on the source so a future edit near this handler can't silently reintroduce
 * the write-before-capture ordering.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("guard: gammaFlipRef/vexFlipRef are overwritten AFTER prevStruct captures them, not before", () => {
  const src = readFileSync(join(process.cwd(), "src/features/vector/components/VectorChart.tsx"), "utf8");

  const prevStructIdx = src.indexOf("const prevStruct = {");
  assert.ok(prevStructIdx >= 0, "expected the prevStruct capture to exist");

  const gammaFlipWriteIdx = src.indexOf("gammaFlipRef.current = snap.gammaFlip ?? null;");
  const vexFlipWriteIdx = src.indexOf("vexFlipRef.current = snap.vexFlip ?? null;");
  assert.ok(gammaFlipWriteIdx >= 0, "expected the live-tick gammaFlipRef write to exist");
  assert.ok(vexFlipWriteIdx >= 0, "expected the live-tick vexFlipRef write to exist");

  assert.ok(
    gammaFlipWriteIdx > prevStructIdx,
    "gammaFlipRef must be written AFTER prevStruct captures the previous tick's value, not before " +
      "(the previous-value capture becomes a self-comparison otherwise)"
  );
  assert.ok(
    vexFlipWriteIdx > prevStructIdx,
    "vexFlipRef must be written AFTER prevStruct captures the previous tick's value, not before " +
      "(the previous-value capture becomes a self-comparison otherwise)"
  );

  // Same invariant already holds for the wall refs — pin it too so the three fields can't drift
  // apart from each other again in either direction.
  const gexWallsWriteIdx = src.indexOf("gexWallsRef.current = snap.walls;");
  const vexWallsWriteIdx = src.indexOf("vexWallsRef.current = snap.vexWalls;");
  assert.ok(gexWallsWriteIdx > prevStructIdx, "gexWallsRef must be written after prevStruct");
  assert.ok(vexWallsWriteIdx > prevStructIdx, "vexWallsRef must be written after prevStruct");
});
