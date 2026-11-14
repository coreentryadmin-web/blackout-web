import { test } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateVectorPickLiveStatus,
  formatPickPremiumDriftPct,
  isSetupInvalidated,
  parseInvalidationLevel,
  pickPremiumDriftTone,
  pinVectorPickEntryMid,
  premiumDriftPct,
  resolveVectorPickLiveMid,
} from "./vector-pick-live-status";
import { effectivePickBias } from "./vector-pick-effective-bias";

test("formatPickPremiumDriftPct: signed whole-percent", () => {
  assert.equal(formatPickPremiumDriftPct(12.4), "+12%");
  assert.equal(formatPickPremiumDriftPct(-8.2), "-8%");
  assert.equal(formatPickPremiumDriftPct(null), null);
});

// REGRESSION (2026-11-14 audit finding): this used to read the +/- prefix off the RAW `pct`
// (`pct >= 0 ? "+" : ""`) and hand that same raw value to `toFixed(0)` separately. A drift that
// rounds to exactly 0 at whole-percent precision rendered the self-contradictory "-0%"/"+0%" via
// `(-0.06).toFixed(0) === "-0"` (sign check stayed negative, so no "+" either). Both the
// near-zero-negative and near-zero-positive cases must now render a bare "0%".
test("formatPickPremiumDriftPct: a drift that rounds to exactly 0% never prints a signed zero", () => {
  assert.equal(formatPickPremiumDriftPct(-0.06), "0%", "must not be \"-0%\"");
  assert.equal(formatPickPremiumDriftPct(0.06), "0%", "must not be \"+0%\"");
  assert.equal(formatPickPremiumDriftPct(-0.49), "0%", "must not be \"-0%\"");
});

// REGRESSION (round 551, 2026-11-14): `VectorContractPicksCard.tsx` colored the drift chip from
// the RAW `premiumPctFromEntry >= 0` at two call sites, independent of the already-fixed
// (#7930) TEXT rounding above — so a drift like -0.3% rendered the honest "0%" text right next
// to a green "up" color, a direction the displayed magnitude contradicts. `pickPremiumDriftTone`
// must round exactly like `signedWholePct`/`formatPickPremiumDriftPct` so text and color always
// agree: anything that rounds to a signed zero is "flat", never "up" or "down".
test("pickPremiumDriftTone: agrees with formatPickPremiumDriftPct's rounding — a near-zero drift is flat, not up/down", () => {
  assert.equal(pickPremiumDriftTone(-0.3), "flat", "rounds to \"0%\" text, must not color down");
  assert.equal(pickPremiumDriftTone(0.3), "flat", "rounds to \"0%\" text, must not color up");
  assert.equal(pickPremiumDriftTone(-0), "flat");
  assert.equal(pickPremiumDriftTone(0), "flat");
  assert.equal(pickPremiumDriftTone(12.4), "up");
  assert.equal(pickPremiumDriftTone(-8.2), "down");
  assert.equal(pickPremiumDriftTone(null), "flat");
  assert.equal(pickPremiumDriftTone(undefined), "flat");
});

test("parseInvalidationLevel extracts numeric level", () => {
  assert.equal(parseInvalidationLevel("5m close > 7,600 (wall breaks)"), 7600);
});

// REGRESSION (2026-08-29 audit finding): Vector is not restricted to a preset ticker
// universe (isVectorTickerAllowed accepts any optionable symbol), so a real sub-$10 spot
// price is a reachable case, not noise — the old `n >= 10` floor silently dropped it.
test("parseInvalidationLevel: a sub-$10 level parses (no arbitrary floor beyond timeframe tokens)", () => {
  assert.equal(parseInvalidationLevel("5m close < 8.50 (wall breaks → support lost)"), 8.5);
  assert.equal(parseInvalidationLevel("15m close > 3.25"), 3.25);
});

test("isSetupInvalidated: spot above ceiling invalidates fade", () => {
  const r = isSetupInvalidated(7620, "5m close > 7,600", "short", 7600, 7500, null);
  assert.equal(r.invalidated, true);
});

test("isSetupInvalidated: sub-tick pierce below buffer does NOT invalidate (2026-09-01 IWM/AAPL noise)", () => {
  const r = isSetupInvalidated(325.46, "5m close > 325", "short", null, null, null);
  assert.equal(r.invalidated, false, "0.14% pierce should not fire with 0.15% buffer");
  const r2 = isSetupInvalidated(290.67, "5m close < 291", "long", null, null, null);
  assert.equal(r2.invalidated, false, "0.11% dip should not fire with 0.15% buffer");
});

test("isSetupInvalidated: range fade-dip invalidates when spot breaks put wall", () => {
  const r = isSetupInvalidated(566, "5m close < 570", "range", 580, 570, null, "fade-dip");
  assert.equal(r.invalidated, true);
  assert.equal(r.level, 570);
});

test("isSetupInvalidated: range fade-dip does NOT invalidate on call-wall side noise", () => {
  const r = isSetupInvalidated(578, "5m close < 570", "range", 580, 570, null, "fade-dip");
  assert.equal(r.invalidated, false);
});

test("isSetupInvalidated: a sub-$10 ticker's invalidation level still fires (was silently unreachable)", () => {
  const r = isSetupInvalidated(8.6, "5m close > 8.50 (wall breaks → fade void)", "short", null, null, null);
  assert.equal(r.invalidated, true);
  assert.equal(r.level, 8.5);
});

test("evaluateVectorPickLiveStatus: spot<=0 fails closed (CQ-054 latent gap)", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 0,
    side: "put",
    entryMid: 2.5,
    quote: { bid: 2.4, ask: 2.6, mid: 2.5, delta: -0.35 },
    bias: "short",
    intent: "fresh_entry",
  });
  assert.equal(r.status, "dont_buy");
  assert.match(r.reason, /Invalid spot/i);
});

test("evaluateVectorPickLiveStatus: still_buy on fresh quote near entry", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 3.25,
    quote: { bid: 3.2, ask: 3.5, mid: 3.35, delta: 0.42 },
    invalidation: "5m close < 570",
    bias: "long",
    putWall: 570,
  });
  assert.equal(r.status, "still_buy");
});

// REGRESSION (2026-11-14 audit finding): the "Still buy" reason string used to build its own
// inline "+"/"" prefix off the raw premiumPct and hand that same raw value to `toFixed(0)`, the
// exact bug this file's `formatPickPremiumDriftPct` had — entryMid 3.25 vs a live mid of 3.248 is
// a real, plausible "basically unchanged" quote refresh (drift -0.06%, well under the `>= 10`
// caution threshold so this still lands in the `still_buy` branch), and used to render
// "Still buy — live ... (-0% vs pick)".
test("evaluateVectorPickLiveStatus: still_buy reason never prints a signed-zero drift", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 3.25,
    quote: { bid: 3.2, ask: 3.3, mid: 3.248, delta: 0.42 },
    invalidation: "5m close < 570",
    bias: "long",
    putWall: 570,
  });
  assert.equal(r.status, "still_buy");
  assert.match(r.reason, /\(0% vs pick\)/);
  assert.doesNotMatch(r.reason, /-0% vs pick/);
});

test("evaluateVectorPickLiveStatus: +50% winner is caution even for fresh_entry intent", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 230,
    side: "call",
    entryMid: 2.0,
    quote: { bid: 3.0, ask: 3.2, mid: 3.1, delta: 0.5 },
    bias: "long",
    intent: "fresh_entry",
  });
  assert.equal(r.status, "caution");
  assert.match(r.reason, /Winner/i);
});

test("evaluateVectorPickLiveStatus: dont_buy when premium extended", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 3.0,
    quote: { bid: 3.8, ask: 4.0, mid: 3.9, delta: 0.42 },
    bias: "long",
  });
  assert.equal(r.status, "dont_buy");
  assert.match(r.reason, /extended/i);
});

test("evaluateVectorPickLiveStatus: tracked intent — +200% winner is caution, not dont_buy (2026-09-01 AAPL)", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 230,
    side: "call",
    entryMid: 1.5,
    quote: { bid: 4.4, ask: 4.8, mid: 4.6, delta: 0.55 },
    bias: "long",
    intent: "tracked",
  });
  assert.equal(r.status, "caution");
  assert.match(r.reason, /manage exit/i);
  assert.equal(r.setupInvalidated, false);
});

test("evaluateVectorPickLiveStatus: tracked intent — +30% extended is caution, not chase-risk close", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 3.0,
    quote: { bid: 3.8, ask: 4.0, mid: 3.9, delta: 0.42 },
    bias: "long",
    intent: "tracked",
  });
  assert.equal(r.status, "caution");
  assert.match(r.reason, /limit only/i);
});

// REGRESSION (round 138 dead-code cleanup, 2026-10-31): evaluateVectorPickLiveStatus used to
// carry a nested `if (intent === "tracked") { if (premiumPct >= 50) {...} ... }` whose inner
// `premiumPct >= 50` branch could never run — the unconditional `premiumPct >= 50` check earlier
// in the function already returns for ANY premiumPct >= 50 regardless of intent, so by the time
// execution reaches the nested check premiumPct is always < 50. These two tests pin the boundary
// so a future refactor that collapses/reorders these checks cannot silently change which message
// a tracked pick gets just below vs at the 50% line.
test("evaluateVectorPickLiveStatus: tracked intent at exactly +50% hits the Winner/manage-exit message", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 2.0,
    quote: { bid: 2.9, ask: 3.1, mid: 3.0, delta: 0.42 },
    bias: "long",
    intent: "tracked",
  });
  assert.equal(r.premiumPctFromEntry, 50);
  assert.equal(r.status, "caution");
  assert.match(r.reason, /Winner \+50%.*manage exit/i);
});

test("evaluateVectorPickLiveStatus: tracked intent just under +50% hits the Extended/limit-only message", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 576,
    side: "call",
    entryMid: 2.0,
    quote: { bid: 2.88, ask: 3.08, mid: 2.98, delta: 0.42 },
    bias: "long",
    intent: "tracked",
  });
  assert.equal(r.premiumPctFromEntry, 49);
  assert.equal(r.status, "caution");
  assert.match(r.reason, /Extended \+49%.*limit only/i);
});

test("evaluateVectorPickLiveStatus: sub-$0.10 entry with wild % is caution, not chase risk", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 12,
    side: "call",
    entryMid: 0.05,
    quote: { bid: 0.12, ask: 0.16, mid: 0.14, delta: 0.35 },
    bias: "long",
    intent: "fresh_entry",
  });
  assert.equal(r.status, "caution");
  assert.match(r.reason, /verify premium/i);
});

test("evaluateVectorPickLiveStatus: bar close prevents tick-noise invalidation (2026-09-01 AAPL)", () => {
  const tf = 5;
  const tfSec = tf * 60;
  const nowMs = (tfSec * 4 + 120) * 1000;
  const bucketStart = Math.floor(nowMs / 1000 / tfSec) * tfSec - tfSec;
  const bars = [
    { time: bucketStart, open: 324, high: 325, low: 323.5, close: 324.2 },
    { time: bucketStart + 60, open: 324.2, high: 324.6, low: 324, close: 324.5 },
  ];
  const r = evaluateVectorPickLiveStatus({
    spot: 325.46,
    side: "put",
    entryMid: 2.5,
    quote: { bid: 2.1, ask: 2.3, mid: 2.2, delta: -0.4 },
    invalidation: "5m close > 325",
    bias: "short",
    bars,
    nowMs,
    intent: "tracked",
  });
  assert.equal(r.setupInvalidated, false);
});

test("evaluateVectorPickLiveStatus: dont_buy when setup invalidated and premium not favorable", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 568,
    side: "call",
    entryMid: 3.2,
    quote: { bid: 2.8, ask: 3.0, mid: 2.9, delta: 0.3 },
    invalidation: "5m close < 570",
    bias: "long",
    putWall: 570,
  });
  assert.equal(r.status, "dont_buy");
  assert.equal(r.setupInvalidated, true);
});

test("evaluateVectorPickLiveStatus: caution when setup invalidated but premium still +15%", () => {
  const r = evaluateVectorPickLiveStatus({
    spot: 568,
    side: "put",
    entryMid: 1.0,
    quote: { bid: 3.4, ask: 3.8, mid: 3.6, delta: -0.4 },
    invalidation: "5m close < 570",
    bias: "long",
    putWall: 570,
  });
  assert.equal(r.status, "caution");
  assert.equal(r.setupInvalidated, true);
  assert.match(r.reason, /manage exit/i);
});

test("resolveVectorPickLiveMid: prefers bid/ask mid over a stale last-trade mark", () => {
  assert.equal(
    resolveVectorPickLiveMid({ bid: 3.2, ask: 3.6, mark: 1.05 }),
    3.4
  );
});

test("resolveVectorPickLiveMid: falls back to mark when quotes are one-sided", () => {
  assert.equal(resolveVectorPickLiveMid({ bid: null, ask: 2.5, mark: 2.5 }), 2.5);
});

test("premiumDriftPct matches pinnedLivePnlPct rounding", () => {
  assert.equal(premiumDriftPct(4.0, 4.5), 12.5);
});

test("pinVectorPickEntryMid: keeps first anchor across refreshes", () => {
  const pinned = new Map<string, number>();
  assert.equal(pinVectorPickEntryMid(pinned, "O:NVDA", 3.25), 3.25);
  assert.equal(pinVectorPickEntryMid(pinned, "O:NVDA", 3.8), 3.25);
});

// ── REGRESSION (2026-08-29 audit finding): a committed pivot play's raw card bias is always
// "neutral", so isSetupInvalidated's bias-gated branches ("back through", put/call wall breaks)
// can never fire for the whole pivot setup class unless the caller re-derives the EFFECTIVE
// (committed) bias via effectivePickBias first — exactly what the contract-picks/live route now
// does before calling evaluateVectorPickLiveStatus. This pins the composition, not just the pure
// pieces in isolation.
test("isSetupInvalidated: raw neutral bias from an uncommitted pivot play never invalidates on a 'back through' break", () => {
  const spot = 7490; // closed back below the flip
  const invalidation = "5m close back through 7495.51";
  // Passing the raw card bias (what the route did before the fix) — always "neutral" for pivot.
  const withRawBias = isSetupInvalidated(spot, invalidation, "neutral", null, null, 7495.51);
  assert.equal(withRawBias.invalidated, false, "raw neutral bias silently swallows the break");
});

test("isSetupInvalidated + effectivePickBias: a COMMITTED pivot play (spot cleared the flip, generated a real long pick) invalidates when spot closes back through the flip", () => {
  const play = { bias: "neutral" as const, setup: "pivot" as const };
  // Spot had committed long (0.3% above the flip -> effectivePickBias returns "long", matching
  // what vector-play-candidates.ts used to rank a real call contract).
  const committedBias = effectivePickBias(play, 7517, 7495.51);
  assert.equal(committedBias, "long", "sanity: spot must have actually committed for this scenario");

  const spot = 7490; // reverses and closes back below the flip -- the play's own thesis failure
  const invalidation = "5m close back through 7495.51";
  const result = isSetupInvalidated(spot, invalidation, committedBias, null, null, 7495.51);
  assert.equal(result.invalidated, true, "the effective (committed) bias must let the break invalidate the setup");
  assert.equal(result.level, 7495.51);
});

test("evaluateVectorPickLiveStatus: end-to-end, a committed pivot pick reports dont_buy once spot reverses through the flip", () => {
  const play = { bias: "neutral" as const, setup: "pivot" as const };
  const committedBias = effectivePickBias(play, 7517, 7495.51);
  const evalResult = evaluateVectorPickLiveStatus({
    spot: 7490,
    side: "call",
    entryMid: 3.5,
    invalidation: "5m close back through 7495.51",
    bias: committedBias ?? undefined,
    gammaFlip: 7495.51,
    quote: { bid: 3.4, ask: 3.6, mid: 3.5, delta: 0.4 },
  });
  assert.equal(evalResult.setupInvalidated, true);
  assert.equal(evalResult.status, "dont_buy");
});
