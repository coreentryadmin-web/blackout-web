import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildGexRegimeInterpretation,
  buildThermalRegimeStrip,
  deltaArrowText,
} from "./thermal-regime-strip";

// FINDINGS: the regime strip's delta chip hardcoded an "up" arrow regardless of the delta's own
// sign, so a negative delta (e.g. "-$3.7B") rendered as "↑-$3.7B" — an up arrow glued to a
// decrease. The arrow must reflect the sign, not be fixed.
describe("deltaArrowText", () => {
  test("negative delta gets a down arrow and drops the sign", () => {
    assert.equal(deltaArrowText("-$3.7B"), "↓$3.7B");
  });
  test("positive (explicit +) delta gets an up arrow and drops the sign", () => {
    assert.equal(deltaArrowText("+$1.2M"), "↑$1.2M");
  });
  test("unsigned delta defaults to an up arrow, text unchanged", () => {
    assert.equal(deltaArrowText("held"), "↑held");
  });
});

describe("buildGexRegimeInterpretation", () => {
  test("long gamma above flip — stabilizing + pin + regime loss", () => {
    const read = buildGexRegimeInterpretation({
      flip: 773,
      posture: "long",
      magnetStrike: 780,
      callWall: 780,
    });
    assert.match(read!, /stabilizing above 773/);
    assert.match(read!, /780 is the king node \(max \|net γ\|\)/);
    assert.match(read!, /loss of 773 changes the regime/);
  });

  test("short gamma — reclaim wording", () => {
    const read = buildGexRegimeInterpretation({
      flip: 400,
      posture: "short",
      magnetStrike: null,
      callWall: 410,
    });
    assert.match(read!, /amplifying moves below 400/);
    assert.match(read!, /reclaim of 400 changes the regime/);
  });

  test("returns null when flip or posture missing", () => {
    assert.equal(buildGexRegimeInterpretation({ flip: null, posture: "long", magnetStrike: null, callWall: null }), null);
    assert.equal(buildGexRegimeInterpretation({ flip: 400, posture: null, magnetStrike: null, callWall: null }), null);
  });
});

describe("buildThermalRegimeStrip", () => {
  test("GEX strip includes badge, net gex, walls, vol suppressed", () => {
    const model = buildThermalRegimeStrip({
      lens: "gex",
      kicker: "SPY · near-term GEX",
      spot: 777,
      flip: 773,
      callWall: 780,
      putWall: 770,
      maxPain: 763,
      netTotal: 12_300_000_000,
      magnetStrike: 780,
      gammaPosture: "long",
      netDelta: "+$412M",
      netDeltaTone: "bull",
    });
    assert.equal(model.badge?.text, "LONG GAMMA");
    assert.ok(model.segments.some((s) => s.key === "netGex" && s.value.includes("12.3B")));
    assert.ok(model.segments.some((s) => s.key === "maxPain" && s.value === "763"));
    assert.ok(model.segments.some((s) => s.key === "vol" && s.value === "SUPPRESSED"));
    assert.ok(model.interpretation?.includes("king node"));
    assert.ok(model.segments.some((s) => s.key === "anchor" && s.label === "King node"));
  });

  test("net-positive GEX with a down delta carries a bear deltaTone independent of the bull level tone", () => {
    const model = buildThermalRegimeStrip({
      lens: "gex",
      kicker: "SPY · near-term GEX",
      spot: 777,
      flip: 773,
      callWall: 780,
      putWall: 770,
      maxPain: 763,
      netTotal: 12_300_000_000,
      magnetStrike: 780,
      gammaPosture: "long",
      netDelta: "-$17.7B",
      netDeltaTone: "bear",
    });
    const netGex = model.segments.find((s) => s.key === "netGex");
    assert.equal(netGex?.tone, "bull");
    assert.equal(netGex?.deltaTone, "bear");
  });

  // FINDINGS 2026-11-14: the server computes vs-prior-close deltas for flip/call-wall/put-wall
  // (GexHeatmap.tsx's `gexTileDeltas`) exactly the same way it does for Net GEX, but only Net
  // GEX's delta/deltaTone ever reached `buildThermalRegimeStrip` — flip/callWall/putWall segments
  // never received theirs even though `segment()` has always supported it. Real computed data
  // that never reached the member-visible strip.
  test("flip/call-wall/put-wall segments carry their own vs-prior-close delta chip", () => {
    const model = buildThermalRegimeStrip({
      lens: "gex",
      kicker: "SPY · near-term GEX",
      spot: 777,
      flip: 773,
      callWall: 780,
      putWall: 770,
      maxPain: 763,
      netTotal: 12_300_000_000,
      magnetStrike: 780,
      gammaPosture: "long",
      flipDelta: "+5.0",
      flipDeltaTone: "bull",
      callWallDelta: "-2.0",
      callWallDeltaTone: "bear",
      putWallDelta: "held",
      putWallDeltaTone: "neutral",
    });
    const flipSeg = model.segments.find((s) => s.key === "flip");
    const callWallSeg = model.segments.find((s) => s.key === "callWall");
    const putWallSeg = model.segments.find((s) => s.key === "putWall");
    assert.equal(flipSeg?.delta, "+5.0");
    assert.equal(flipSeg?.deltaTone, "bull");
    assert.equal(callWallSeg?.delta, "-2.0");
    assert.equal(callWallSeg?.deltaTone, "bear");
    // A "held" (neutral) delta is suppressed, same rule Net GEX already follows — an unchanged
    // level isn't worth a chip.
    assert.equal(putWallSeg?.delta, null);
  });

  test("missing posture omits vol segment and uses server read fallback", () => {
    const model = buildThermalRegimeStrip({
      lens: "gex",
      kicker: "test",
      spot: 100,
      flip: null,
      callWall: null,
      putWall: null,
      maxPain: null,
      netTotal: 0,
      magnetStrike: null,
      serverRead: "Gamma flip undetermined.",
    });
    assert.equal(model.badge, null);
    assert.equal(model.interpretation, "Gamma flip undetermined.");
    assert.ok(!model.segments.some((s) => s.key === "vol"));
  });
});
