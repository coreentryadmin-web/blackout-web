import { test } from "node:test";
import assert from "node:assert/strict";
import { buildVectorPickEvidence } from "./vector-pick-evidence";

test("buildVectorPickEvidence: includes strike, flow, positioning, technicals when grounded", () => {
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 575,
    expiry: "2026-08-28",
    dte: 2,
    premium: 12.5,
    role: "flow-whale",
    targetStrike: 575,
    spot: 576,
    callWall: 580,
    putWall: 570,
    magnetStrike: 575,
    gammaFlip: 572,
    regimePosture: "long",
    technicals: { vwap: 576.5, emaStack: "up", rsi: 55, macd: "bull" },
    platformInputs: {
      sessionFlows: [
        { option_type: "call", premium: 2_600_000, strike: 575, expiry: "2026-08-28", ask_pct: 85 },
      ],
      darkPoolLevels: [{ strike: 575, premium: 1_000_000, pct: 18 }],
    },
    confluenceZones: [{ center: 575, low: 574, high: 576, score: 8.5, kinds: ["call-wall", "max-pain"], levels: [] }],
    playStarred: ["Fade the 575 put wall", "Flip cross imminent"],
    caveat: undefined,
  });

  const ids = sections.map((s) => s.id);
  assert.ok(ids.includes("strike"));
  assert.ok(ids.includes("flow"));
  assert.ok(ids.includes("positioning"));
  assert.ok(ids.includes("structure"));
  assert.ok(ids.includes("technicals"));
  assert.ok(ids.includes("liquidity"));
  assert.ok(ids.includes("session"));

  const flow = sections.find((s) => s.id === "flow");
  assert.ok(flow?.items.some((i) => i.value.includes("2.6M")));
});

test("buildVectorPickEvidence: includes Thermal GEX and catalyst sections when grounded", () => {
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 575,
    expiry: "2026-08-28",
    dte: 2,
    premium: 12.5,
    role: "primary-long",
    targetStrike: 575,
    spot: 576,
    callWall: 580,
    putWall: 570,
    magnetStrike: 575,
    gammaFlip: 572,
    regimePosture: "long",
    technicals: null,
    platformInputs: null,
    confluenceZones: null,
    playStarred: [],
    gexKingStrike: 575,
    strikeGex: 18_500_000,
    catalysts: [
      { kind: "earnings", label: "NVDA earnings 2026-08-27", daysUntil: 3, when: "afterhours" },
      { kind: "catalyst", label: "Analyst raises price target", detail: "guidance" },
    ],
    newsHeadline: "NVDA options flow surges ahead of print",
  });

  const ids = sections.map((s) => s.id);
  assert.ok(ids.includes("gex"));
  assert.ok(ids.includes("catalyst"));

  const gex = sections.find((s) => s.id === "gex");
  assert.ok(gex?.items.some((i) => i.label === "Net GEX at strike"));

  const cat = sections.find((s) => s.id === "catalyst");
  assert.ok(cat?.items.some((i) => i.label === "Earnings"));
});

test("buildVectorPickEvidence: a SOLD call at the strike is bearish flow, not confirming evidence for a bought call pick", () => {
  // ask_pct 8 => seller-initiated (ASK_SIDE_SOLD_PCT=40 floor) => a SOLD call => bearish, per
  // flowDirection's CALL-sold->bearish rule. The pick's own side is "call" (a long/bought-call
  // recommendation), so this print must NOT appear under "HELIX flow" as a supporting print —
  // doing so would show bearish tape as if it confirmed a bullish pick.
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 575,
    expiry: "2026-08-28",
    dte: 2,
    premium: 12.5,
    role: "primary-long",
    targetStrike: 575,
    spot: 576,
    callWall: 580,
    putWall: 570,
    magnetStrike: 575,
    gammaFlip: 572,
    regimePosture: "long",
    technicals: null,
    platformInputs: {
      sessionFlows: [
        { option_type: "call", premium: 2_600_000, strike: 575, expiry: "2026-08-28", ask_pct: 8 },
      ],
      darkPoolLevels: null,
    },
    confluenceZones: null,
    playStarred: [],
  });

  const flow = sections.find((s) => s.id === "flow");
  assert.ok(
    !flow?.items.some((i) => i.label === "Print at strike"),
    "a sold (bearish) call print must not render as a confirming print-at-strike item for a bought-call pick"
  );

  // A genuinely bought call (ask_pct 85, bullish) at the same strike DOES confirm the pick and
  // must still render — proves the fix filters by aggressor direction, not by hiding the section.
  const confirming = buildVectorPickEvidence({
    side: "call",
    strike: 575,
    expiry: "2026-08-28",
    dte: 2,
    premium: 12.5,
    role: "primary-long",
    targetStrike: 575,
    spot: 576,
    callWall: 580,
    putWall: 570,
    magnetStrike: 575,
    gammaFlip: 572,
    regimePosture: "long",
    technicals: null,
    platformInputs: {
      sessionFlows: [
        { option_type: "call", premium: 2_600_000, strike: 575, expiry: "2026-08-28", ask_pct: 85 },
      ],
      darkPoolLevels: null,
    },
    confluenceZones: null,
    playStarred: [],
  });
  const confirmingFlow = confirming.find((s) => s.id === "flow");
  assert.ok(confirmingFlow?.items.some((i) => i.label === "Print at strike" && i.value.includes("2.6M")));
});

test("buildVectorPickEvidence: 'Print at strike' promotes a near-$1M print to M, never an overflowed 4-digit K", () => {
  // ROOT CAUSE: the "Print at strike" value chose its display unit (K vs M) by comparing the
  // RAW premium against the 1_000_000 threshold, then separately rounded the quotient for the K
  // branch (`Math.round(prem / 1000)`) — so a premium whose raw value sits just under $1M but
  // whose rounded K-quotient reaches 1000 fell through to the K branch and overflowed past its
  // own unit ("$1000K" instead of "$1.0M"). Same unit-boundary class already fixed in
  // fmt-money.ts's fmtPremium (which this file already imports and uses for the GEX-at-strike
  // value a few lines below, but NOT for this one) — `fmtPremium` rounds first, THEN decides
  // whether the rounded quotient still fits its chosen unit, promoting to the next unit when it
  // doesn't. Reusing it here instead of the file's own second, divergent inline formula is the
  // fix (one correct implementation, not two that can disagree at the exact same boundary).
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 575,
    expiry: "2026-08-28",
    dte: 2,
    premium: 12.5,
    role: "flow-whale",
    targetStrike: 575,
    spot: 576,
    callWall: 580,
    putWall: 570,
    magnetStrike: 575,
    gammaFlip: 572,
    regimePosture: "long",
    technicals: null,
    platformInputs: {
      sessionFlows: [
        { option_type: "call", premium: 999_600, strike: 575, expiry: "2026-08-28", ask_pct: 85 },
      ],
      darkPoolLevels: null,
    },
    confluenceZones: null,
    playStarred: [],
  });

  const flow = sections.find((s) => s.id === "flow");
  const printItem = flow?.items.find((i) => i.label === "Print at strike");
  assert.ok(printItem, "a near-$1M bought-call print at the strike must still render as evidence");
  assert.equal(printItem!.value, "$1.0M");
  assert.ok(
    !printItem!.value.includes("1000K"),
    `premium just under $1M must promote to the M unit, got "${printItem!.value}"`
  );
});

test("buildVectorPickEvidence: omits gex/catalyst when not provided", () => {
  const sections = buildVectorPickEvidence({
    side: "put",
    strike: 100,
    expiry: "2026-08-28",
    dte: 2,
    premium: 3,
    role: "primary-short",
    targetStrike: 100,
    spot: 102,
    callWall: null,
    putWall: null,
    magnetStrike: null,
    gammaFlip: null,
    regimePosture: null,
    technicals: null,
    platformInputs: null,
    confluenceZones: null,
    playStarred: [],
  });
  assert.equal(sections.some((s) => s.id === "flow"), false);
  assert.equal(sections.some((s) => s.id === "technicals"), false);
  assert.equal(sections.some((s) => s.id === "gex"), false);
  assert.equal(sections.some((s) => s.id === "catalyst"), false);
});

test("buildVectorPickEvidence: gex-king-pin role labels king node, not pin forecast", () => {
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 95,
    expiry: "2026-09-08",
    dte: 0,
    premium: 4,
    role: "gex-king-pin",
    targetStrike: 95,
    spot: 100,
    callWall: 105,
    putWall: 90,
    magnetStrike: 100,
    gammaFlip: 98,
    regimePosture: "long",
    technicals: null,
    platformInputs: null,
    confluenceZones: null,
    playStarred: [],
    gexKingStrike: 95,
  });
  const strike = sections.find((s) => s.id === "strike");
  assert.ok(strike?.items.some((i) => /king node/i.test(i.value) && !/king pin/i.test(i.value)));
});

// REGRESSION (2026-11-14 audit finding): pctDist used to read its +/- prefix off the RAW,
// unrounded percent, so a spot genuinely sitting a hair below a level (spot 3999.98 vs
// gammaFlip/vwap 4000.00 -> raw pct = -0.0005%) rendered the self-contradictory "-0.00%" via
// `(-0.0005).toFixed(2) === "-0.00"` while the sign check `p >= 0` stayed false. Same for the
// mirror-image tiny-positive case, which rendered a stray "+0.00%". Both must now render a bare
// "0.00%".
test("buildVectorPickEvidence: a spot/VWAP distance that rounds to exactly 0.00% never prints a self-contradictory signed zero", () => {
  const sections = buildVectorPickEvidence({
    side: "call",
    strike: 4000,
    expiry: "2026-09-08",
    dte: 0,
    premium: 4,
    role: "flow-whale",
    targetStrike: 4000,
    spot: 3999.98, // 0.0005% below gammaFlip/vwap — rounds to 0.00% but the raw sign is negative
    callWall: null,
    putWall: null,
    magnetStrike: null,
    gammaFlip: 4000,
    regimePosture: "long",
    technicals: { vwap: 4000, emaStack: "up", rsi: 55, macd: "bull" },
    platformInputs: null,
    confluenceZones: null,
    playStarred: [],
  });

  const positioning = sections.find((s) => s.id === "positioning");
  const flipDetail = positioning?.items.find((i) => i.label === "Gamma flip")?.detail;
  assert.equal(flipDetail, "Spot 0.00% vs flip", `got "${flipDetail}" — must not be "-0.00%"`);

  const technicals = sections.find((s) => s.id === "technicals");
  const vwapDetail = technicals?.items.find((i) => i.label === "VWAP")?.detail;
  assert.equal(vwapDetail, "Spot 0.00% vs VWAP", `got "${vwapDetail}" — must not be "-0.00%"`);
});
