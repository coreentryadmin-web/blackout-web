import { test } from "node:test";
import assert from "node:assert/strict";
import { diffRunnerToasts, runnerToastKeys } from "./runner-toast-diff";

const now = Date.parse("2026-12-28T18:25:00Z");
const a = {
  occ: "SPXW261228C07410000",
  underlying: "SPX",
  side: "C" as const,
  strike: 7410,
  entry_price: 2.64,
  peak_price: 2.64,
  flow_premium: 142_000,
  prints: 109,
  otm_pct: 0.1,
  alerted_at: "2026-12-28T18:19:00Z",
};

test("new runners do not pop by default (winners only)", () => {
  const r = diffRunnerToasts([a], new Set(), now);
  assert.equal(r.events.length, 0);
  assert.ok(r.newlySeen.includes(`${a.occ}|alert`));
});

test("fresh alert pops once when new-alert pops are on", () => {
  const r1 = diffRunnerToasts([a], new Set(), now, 15 * 60_000, true);
  assert.deepEqual(r1.events.map((e) => e.kind), ["alert"]);
  const r2 = diffRunnerToasts([a], new Set(r1.newlySeen), now, 15 * 60_000, true);
  assert.equal(r2.events.length, 0);
});

test("3x then $10 each pop once; $10 swallows same-batch 3x", () => {
  const seen = new Set([`${a.occ}|alert`]);
  const r = diffRunnerToasts([{ ...a, peak_price: 8.1 }], seen, now);
  assert.deepEqual(r.events.map((e) => e.kind), ["tripled"]);
  r.newlySeen.forEach((k) => seen.add(k));
  const r2 = diffRunnerToasts([{ ...a, peak_price: 12.4 }], seen, now);
  assert.deepEqual(r2.events.map((e) => e.kind), ["hit10"]);
  const jump = diffRunnerToasts([{ ...a, peak_price: 12.4 }], new Set([`${a.occ}|alert`]), now);
  assert.deepEqual(jump.events.map((e) => e.kind), ["hit10"]);
});

test("stale alerts are marked seen without popping", () => {
  const r = diffRunnerToasts([a], new Set(), now + 60 * 60_000, 15 * 60_000, true);
  assert.equal(r.events.length, 0);
  assert.ok(r.newlySeen.includes(`${a.occ}|alert`));
});

test("keys", () => {
  assert.deepEqual(runnerToastKeys({ ...a, peak_price: null }).map((k) => k.kind), ["alert"]);
});
