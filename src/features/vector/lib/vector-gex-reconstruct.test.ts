import { test } from "node:test";
import assert from "node:assert/strict";
import {
  gammaFlipFromLadder,
  gammaPerShare,
  gexLadderAtSpot,
  reconstructGexRail,
  reconstructGexHeatmapGrid,
  selectHeatmapStrikes,
  yearsToExpiry,
  type ReconstructContract,
} from "./vector-gex-reconstruct";

test("gammaPerShare: peaks near ATM, decays OTM, zero on bad inputs", () => {
  const atm = gammaPerShare(100, 100, 0.05, 0.2);
  const otm = gammaPerShare(100, 130, 0.05, 0.2);
  assert.ok(atm > otm, "ATM gamma should exceed far-OTM gamma");
  assert.ok(atm > 0);
  assert.equal(gammaPerShare(0, 100, 0.05, 0.2), 0);
  assert.equal(gammaPerShare(100, 100, 0, 0.2), 0);
  assert.equal(gammaPerShare(100, 100, 0.05, 0), 0);
});

test("yearsToExpiry: positive & shrinks as expiry approaches, floored ≥ ~1min", () => {
  const far = yearsToExpiry("2026-08-15", "2026-07-10");
  const near = yearsToExpiry("2026-07-13", "2026-07-10");
  assert.ok(far > near && near > 0);
  assert.ok(yearsToExpiry("2026-07-10", "2026-07-10") > 0); // same-day floored, not zero
});

test("yearsToExpiry: DST-correct across the Nov 1 2026 EDT->EST transition", () => {
  // Session is late October (still EDT, UTC-4); expiry is early November (already EST, UTC-5).
  // Real wall-clock duration: 09:30 ET open on 2026-10-26 -> 16:00 ET close on 2026-11-06.
  // Both anchors are DST-correct ET times, so this is the ground truth to match, computed
  // independently of the function under test (not derived from its own hardcoded constants).
  const realOpenMs = Date.parse("2026-10-26T13:30:00.000Z"); // 09:30 ET under EDT = 13:30 UTC
  const realCloseMs = Date.parse("2026-11-06T21:00:00.000Z"); // 16:00 ET under EST = 21:00 UTC
  const expectedYears = (realCloseMs - realOpenMs) / (365 * 86_400_000);

  const got = yearsToExpiry("2026-11-06", "2026-10-26");
  assert.ok(
    Math.abs(got - expectedYears) < 1e-9,
    `expected ${expectedYears} (real DST-aware duration), got ${got}`
  );

  // The pre-fix hardcoded anchors (T20:00:00Z close / T13:30:00Z open) silently drop the one real
  // hour the EST expiry needed added back — same bug shape as marketCloseMs/sessionOpenMs's own
  // "was a hardcoded Txx:xx:00Z" fixes. Pin the exact stale value so a regression is caught even
  // if a future refactor changes the DST-correct result by some other small amount.
  const staleBuggyMs =
    Date.parse("2026-11-06T20:00:00.000Z") - Date.parse("2026-10-26T13:30:00.000Z");
  const staleBuggyYears = staleBuggyMs / (365 * 86_400_000);
  assert.ok(
    Math.abs(got - staleBuggyYears) > 1e-6,
    "must not reproduce the pre-fix DST-naive (1 hour short) duration"
  );
});

test("yearsToExpiry: same-DST-regime durations are unchanged by the DST-correct anchors", () => {
  // Both dates on the EDT side (well before the Nov 1 2026 flip) — the fix must not perturb the
  // ordinary, non-straddling case this function is called on every other day of the year.
  const sameRegime = yearsToExpiry("2026-07-13", "2026-07-10");
  const expected = (Date.parse("2026-07-13T20:00:00.000Z") - Date.parse("2026-07-10T13:30:00.000Z")) / (365 * 86_400_000);
  assert.ok(Math.abs(sameRegime - expected) < 1e-9);
});

const chain: ReconstructContract[] = [
  { strike: 7550, expiry: "2026-07-13", openInterest: 5000, iv: 0.15, type: "call" },
  { strike: 7600, expiry: "2026-07-13", openInterest: 8000, iv: 0.15, type: "call" },
  { strike: 7500, expiry: "2026-07-13", openInterest: 6000, iv: 0.15, type: "put" },
  { strike: 7450, expiry: "2026-07-13", openInterest: 9000, iv: 0.15, type: "put" },
];

test("gexLadderAtSpot: calls net positive, puts net negative", () => {
  const ladder = gexLadderAtSpot(chain, 7550, "2026-07-10");
  assert.ok((ladder.get(7600) ?? 0) > 0, "call strike positive");
  assert.ok((ladder.get(7450) ?? 0) < 0, "put strike negative");
});

test("reconstructGexRail: produces a dense sample per spot point with real walls", () => {
  const spots = Array.from({ length: 20 }, (_, i) => ({ time: 1000 + i * 300, spot: 7500 + i * 5 }));
  const rail = reconstructGexRail(chain, spots, "2026-07-10");
  assert.equal(rail.length, 20, "one sample per spot point (dense)");
  for (const s of rail) {
    assert.ok(s.walls.callWalls.length > 0 || s.walls.putWalls.length > 0, "each sample has walls");
    assert.ok(Number.isFinite(s.time));
  }
});

test("reconstructGexRail: the top call wall's WEIGHT shifts as spot moves toward it (rail moves)", () => {
  // As spot climbs from 7500 toward the 7600 call wall, 7600's gamma weight rises
  // relative to 7550's — the reconstruction reflects the true spot path, not a
  // static snapshot copied across time.
  const low = gexLadderAtSpot(chain, 7500, "2026-07-10").get(7600)!;
  const high = gexLadderAtSpot(chain, 7590, "2026-07-10").get(7600)!;
  assert.ok(high > low, "7600 call GEX grows as spot approaches it");
});

test("reconstructGexRail: bead reconstruction uses unconstrained wall ranking (Sep-3 desk)", () => {
  const spot = 7580;
  const contracts: ReconstructContract[] = [
    { strike: 7500, expiry: "2026-07-13", openInterest: 100000, iv: 0.15, type: "call" },
    { strike: 7620, expiry: "2026-07-13", openInterest: 5000, iv: 0.15, type: "call" },
    { strike: 7450, expiry: "2026-07-13", openInterest: 9000, iv: 0.15, type: "put" },
  ];
  const [sample] = reconstructGexRail(contracts, [{ time: 1000, spot }], "2026-07-10");
  assert.ok(sample, "sample must be produced");
  assert.equal(
    sample!.walls.callWalls[0]?.strike,
    7500,
    "bead rail ranks by |gamma| — deep ITM 7500 wins over modest 7620 above spot"
  );
});

test("empty/invalid inputs → empty rail, never throws or fabricates", () => {
  assert.deepEqual(reconstructGexRail([], [{ time: 1, spot: 7500 }], "2026-07-10"), []);
  assert.deepEqual(reconstructGexRail(chain, [], "2026-07-10"), []);
  assert.deepEqual(reconstructGexRail(chain, [{ time: 1, spot: 0 }], "2026-07-10"), []);
});

test("reconstructGexHeatmapGrid: dense strike×time matrix — signed cells, call+/put−", () => {
  const spots = Array.from({ length: 6 }, (_, i) => ({ time: 1000 + i * 300, spot: 7500 + i * 10 }));
  const grid = reconstructGexHeatmapGrid(chain, spots, "2026-07-10");
  // One column per spot sample; rows = the 4 chain strikes, ascending.
  assert.equal(grid.times.length, 6);
  assert.equal(grid.cells.length, 6);
  assert.deepEqual(grid.strikes, [7450, 7500, 7550, 7600]);
  for (const col of grid.cells) assert.equal(col.length, grid.strikes.length);
  // Signed: the call strikes (7550/7600) are +, the put strikes (7450/7500) are − at every column.
  const iCall = grid.strikes.indexOf(7600);
  const iPut = grid.strikes.indexOf(7450);
  for (const col of grid.cells) {
    assert.ok(col[iCall] > 0, "7600 call cell positive");
    assert.ok(col[iPut] < 0, "7450 put cell negative");
  }
  assert.ok(grid.maxAbs > 0);
});

test("reconstructGexHeatmapGrid: caps the strike axis to the heaviest strikes by peak |GEX|", () => {
  // 100 call strikes of trivial OI + the 4 heavy fixture strikes → cap keeps the heavy ones.
  const many: ReconstructContract[] = [
    ...chain,
    ...Array.from({ length: 100 }, (_, i) => ({
      strike: 8000 + i,
      expiry: "2026-07-13",
      openInterest: 1,
      iv: 0.15,
      type: "call" as const,
    })),
  ];
  const spots = [{ time: 1000, spot: 7550 }];
  const grid = reconstructGexHeatmapGrid(many, spots, "2026-07-10", 4);
  assert.equal(grid.strikes.length, 4);
  // The four fixture strikes (thousands of OI) dominate peak |GEX| over the OI=1 filler.
  assert.deepEqual(grid.strikes, [7450, 7500, 7550, 7600]);
});

test("reconstructGexHeatmapGrid: empty/invalid inputs → empty grid, never throws", () => {
  const empty = reconstructGexHeatmapGrid(chain, [], "2026-07-10");
  assert.deepEqual(empty.times, []);
  assert.deepEqual(empty.strikes, []);
  assert.deepEqual(empty.cells, []);
  assert.equal(empty.maxAbs, 0);
  assert.deepEqual(reconstructGexHeatmapGrid([], [{ time: 1, spot: 7500 }], "2026-07-10"), {
    times: [],
    strikes: [],
    cells: [],
    maxAbs: 0,
    bucketSec: undefined,
    volumeAdjustedLastColumn: false,
    spot: 7500,
  });
});

test("reconstructGexHeatmapGrid: volumeAdjustLastColumn only on the last time column", () => {
  const contracts = [
    { strike: 400, expiry: "2026-07-17", openInterest: 10000, dayVolume: 0, iv: 0.4, type: "call" as const },
    { strike: 405, expiry: "2026-07-17", openInterest: 0, dayVolume: 25000, iv: 0.4, type: "call" as const },
  ];
  const spots = [
    { time: 1000, spot: 402 },
    { time: 1300, spot: 402 },
  ];
  const grid = reconstructGexHeatmapGrid(contracts, spots, "2026-07-13", {
    volumeAdjustLastColumn: true,
    bucketSec: 300,
  });
  assert.equal(grid.volumeAdjustedLastColumn, true);
  assert.equal(grid.bucketSec, 300);
  const i405 = grid.strikes.indexOf(405);
  assert.ok(i405 >= 0, "405 enters the strike axis when the last column is vol-adjusted");
  const firstCol405 = grid.cells[0]![i405] ?? 0;
  const lastCol405 = grid.cells[grid.cells.length - 1]![i405] ?? 0;
  assert.equal(firstCol405, 0, "earlier column stays OI-only — no back-projected volume");
  assert.ok(lastCol405 > 0, "last column includes today's volume at 405");
});

test("selectHeatmapStrikes: includes near-spot band before peak-|GEX| cap", () => {
  const peak = new Map<number, number>([
    [7000, 100],
    [7500, 50],
    [8000, 200],
    [8050, 180],
  ]);
  const strikes = selectHeatmapStrikes(peak, 3, 8025, 0.02);
  assert.ok(strikes.includes(8050), "near-spot strike included");
  assert.equal(strikes.length, 3);
});

test("selectHeatmapStrikes: NEVER exceeds maxStrikes even when the near-spot band alone has more candidates than the cap (round 479 regression)", () => {
  // A tight-increment chain (SPX weeklies run $5, sometimes finer, near the money): a 4% band
  // around spot 7500 spans +/-300 points, and at $2 spacing that is 301 candidate strikes — far
  // more than the 80-strike cap the live caller (vector-gex-heatmap-server.ts) passes specifically
  // to keep the heatmap grid bounded. Before the fix, the band loop had no cap check at all, so it
  // added every one of the 301 candidates regardless of maxStrikes.
  const peak = new Map<number, number>();
  for (let s = 7200; s <= 7800; s += 2) {
    peak.set(s, 100);
  }
  assert.equal(peak.size, 301, "sanity: band alone has more candidates than maxStrikes");
  const strikes = selectHeatmapStrikes(peak, 80, 7500, 0.04);
  assert.equal(strikes.length, 80, "axis must be capped at maxStrikes, never exceed it");
});

test("selectHeatmapStrikes: when the band overflows the cap, keeps the heaviest in-band strikes first", () => {
  // Two in-band strikes outweigh the rest of a larger in-band pool — with the cap enforced inside
  // the band loop, the heaviest-|GEX| in-band strikes must survive, not an arbitrary Map-iteration
  // prefix.
  const peak = new Map<number, number>();
  for (let s = 7400; s <= 7600; s += 10) {
    peak.set(s, 10); // 21 low-weight in-band candidates
  }
  peak.set(7490, 999); // heaviest in-band strike
  peak.set(7510, 998); // second-heaviest in-band strike
  const strikes = selectHeatmapStrikes(peak, 2, 7500, 0.04);
  assert.deepEqual(strikes, [7490, 7510]);
});

test("gammaFlipFromLadder: interpolates the single zero-crossing of cumulative net GEX", () => {
  // Cumulative low→high: 7400→-2, 7500→-2+(-1)=-3? build so the sum crosses once between two strikes.
  // Use a simple monotone-cross ladder: puts negative below, calls positive above.
  const ladder = new Map<number, number>([
    [7400, -4],
    [7500, -2], // cum: -4, -6
    [7550, 8], // cum: 2 → crossed between 7500 (-6) and 7550 (2)
    [7600, 3], // cum: 5
  ]);
  const flip = gammaFlipFromLadder(ladder, 7525)!;
  // Linear interp between 7500 (cum -6) and 7550 (cum 2): frac = 6/8 = 0.75 → 7500 + 0.75*50 = 7537.5
  assert.ok(Math.abs(flip - 7537.5) < 1e-6, `expected ~7537.5, got ${flip}`);
});

test("gammaFlipFromLadder: returns the crossing NEAREST spot, not the first from the bottom (weekly 5991 regression)", () => {
  // Reproduces the live bug: a spurious deep-OTM up-crossing far below spot PLUS the real near-spot
  // crossing. Spot 7575. Before the fix this returned the ~5990 crossing; it must return ~7470.
  const ladder = new Map<number, number>([
    [5900, -1], // cum: -1
    [6000, 3], //  cum:  2  → spurious up-crossing ~5967 (thin far-OTM noise)
    [6500, -5], // cum: -3  → back negative through the put-dominated body
    [7000, -4], // cum: -7
    [7450, -2], // cum: -9
    [7500, 6], //  cum: -3
    [7550, 8], //  cum:  5  → REAL up-crossing between 7500 (-3) and 7550 (5): 7500 + 3/8*50 = 7518.75
    [7600, 4], //  cum:  9
  ]);
  const spot = 7575;
  const flip = gammaFlipFromLadder(ladder, spot)!;
  assert.ok(flip > 7000, `flip must be the near-spot crossing, not the deep-OTM one — got ${flip}`);
  assert.ok(Math.abs(flip - 7518.75) < 1e-6, `expected ~7518.75, got ${flip}`);
  // And it must be far closer to spot than the spurious ~5967 crossing.
  assert.ok(Math.abs(flip - spot) < Math.abs(5967 - spot));
});

test("gammaFlipFromLadder: null when no up-crossing and when <2 strikes", () => {
  // All-negative cumulative (never turns net-long) → no honest flip.
  assert.equal(gammaFlipFromLadder(new Map([[7400, -1], [7500, -2], [7600, -3]]), 7500), null);
  // All-positive (starts net-long, never was short) → the running sum only ever rises, no ≤0→>0 edge.
  assert.equal(gammaFlipFromLadder(new Map([[7400, 1], [7500, 2]]), 7450) === null, false); // first strike >0 registers a crossing at the bottom strike
  assert.equal(gammaFlipFromLadder(new Map([[7500, 5]]), 7500), null); // <2 strikes
});

test("gammaFlipFromLadder: rejects implausible far-from-spot crossings (SPX weekly 5,996 artifact)", () => {
  // Ladder shaped so the running sum crosses zero deep OTM (-20% from spot) AND near spot (+6%).
  const ladder = new Map<number, number>([
    [6000, 1], // deep-OTM artifact crossing (≤0 → >0 at 6000)
    [6500, -3], // back negative
    [8000, 5], // real crossing near-ish spot
  ]);
  const spot = 7522;
  const flip = gammaFlipFromLadder(ladder, spot);
  assert.ok(flip != null && Math.abs(flip - spot) <= spot * 0.12, `flip ${flip} within plausibility band`);
  // Only-implausible-crossings ladder → null (honest no-flip), never the 20%-away artifact.
  const artifactOnly = new Map<number, number>([[6000, 1], [6500, -3], [7000, -1]]);
  assert.equal(gammaFlipFromLadder(artifactOnly, spot), null);
});

test("gexLadderAtSpot volumeAdjusted: today's volume builds walls OI can't see (mid-session births)", () => {
  const contracts = [
    { strike: 400, expiry: "2026-07-17", openInterest: 10000, dayVolume: 0, iv: 0.4, type: "call" as const },
    // brand-new wall: barely any OI (built TODAY), huge same-day volume
    { strike: 405, expiry: "2026-07-17", openInterest: 0, dayVolume: 25000, iv: 0.4, type: "call" as const },
  ];
  const oiOnly = gexLadderAtSpot(contracts, 402, "2026-07-13");
  assert.equal(oiOnly.has(405), false, "OI-only: the new strike is invisible");
  const volAdj = gexLadderAtSpot(contracts, 402, "2026-07-13", { volumeAdjusted: true });
  assert.ok((volAdj.get(405) ?? 0) > (volAdj.get(400) ?? 0), "vol-adjusted: today's flow dominates");
});

test("gexLadderAtSpot: dayVolume absent → identical to OI-only (reconstruction unchanged)", () => {
  const contracts = [{ strike: 400, expiry: "2026-07-17", openInterest: 5000, iv: 0.35, type: "put" as const }];
  const a = gexLadderAtSpot(contracts, 402, "2026-07-13");
  const b = gexLadderAtSpot(contracts, 402, "2026-07-13", { volumeAdjusted: true });
  assert.deepEqual([...a.entries()], [...b.entries()]);
});

test("flip sign safety: unsigned day-volume must not move the zero-crossing (sweep #4 N4-1)", () => {
  // Calls hold the cumulative sum positive above 400 under OI; a giant same-day put volume print
  // must NOT drag the OI-only crossing — only the volumeAdjusted ladder may see it.
  const contracts = [
    { strike: 390, expiry: "2026-07-17", openInterest: 2000, dayVolume: 50000, iv: 0.4, type: "put" as const },
    { strike: 400, expiry: "2026-07-17", openInterest: 8000, dayVolume: 0, iv: 0.4, type: "call" as const },
  ];
  const oi = gexLadderAtSpot(contracts, 401, "2026-07-13");
  const vol = gexLadderAtSpot(contracts, 401, "2026-07-13", { volumeAdjusted: true });
  // OI-only: put side small vs call side; volumeAdjusted: put side dominates.
  assert.ok(Math.abs(oi.get(390) ?? 0) < (oi.get(400) ?? 0));
  assert.ok(Math.abs(vol.get(390) ?? 0) > (vol.get(400) ?? 0));
});

test("the heatmap asks for each day's New York offset once, not once per contract and column", (t) => {
  let made = 0;
  const Real = Intl.DateTimeFormat;
  t.mock.method(Intl, "DateTimeFormat", function (...a: ConstructorParameters<typeof Real>) {
    made++;
    return new Real(...a);
  });
  const contracts = ["2031-03-03", "2031-03-10"].flatMap((expiry) =>
    Array.from({ length: 100 }, (_, i) => ({ strike: 100 + i, expiry, openInterest: 10 + i, iv: 0.3, type: i % 2 ? ("call" as const) : ("put" as const) }))
  );
  const spots = Array.from({ length: 40 }, (_, i) => ({ time: 1_000 + i * 300, spot: 150 + i / 10 }));
  assert.equal(reconstructGexHeatmapGrid(contracts, spots, "2031-03-03").times.length, 40);
  assert.ok(made <= 2, `${made} formatters built`);
});
