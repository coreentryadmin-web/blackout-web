import test from "node:test";
import assert from "node:assert/strict";
import { along, endDay, nameAt, score, shownDay, traderDays } from "./day";
import type { Trade } from "./trades";

const at = (d: string, hm: string) => new Date(`${d}T${hm}:00-05:00`).toISOString();
let n = 0;
const T = (day: string, from: string, to: string | null, pct: number | null, o: Partial<Trade> = {}, kind: "close" | "expired" = "close") =>
  ({ id: String(++n), channel_id: "a", trader: "A", ticker: "SPX", strike: 1, side: "call", expiry: day, status: to ? "closed" : "open", openedAt: at(day, from), updatedAt: at(day, to ?? from), entry: 1, qty: 1, pct, outcome: null, note: null, targets: [], steps: [{ kind: "open", at: at(day, from), price: 1, qty: 1, pct: null }, ...(to ? [{ kind, at: at(day, to), price: null, qty: null, pct }] : [])], ...o }) as Trade;
const D = "2026-12-30";

test("a trade that expired belongs to the day its contract ended, not the day the bot said so", () => {
  const t = T(D, "10:00", "15:59", null, { outcome: "loss" }, "expired");
  t.steps[1].at = t.updatedAt = at("2026-12-31", "08:00");
  assert.equal(endDay(t), D);
  assert.deepEqual([score([t], D).won, score([t], D).lost], [0, 1]);
});

test("the score counts wins, losses and the best trade, and nothing without a result", () => {
  const s = score([T(D, "9:40".padStart(5, "0"), "10:30", 40), T(D, "11:00", "12:00", 68.8), T(D, "11:00", "12:00", -50), T(D, "11:00", "12:00", null), T("2026-12-29", "11:00", "12:00", 300)], D);
  assert.deepEqual([s.won, s.lost, s.ended.length, s.best?.pct], [2, 1, 4, 68.8]);
});

test("before the bell, at weekends and on holidays the page shows the last day with trades", () => {
  const t = [T(D, "10:00", "11:00", 5)];
  assert.equal(shownDay(t, Date.parse(at("2026-12-31", "08:00"))), D);
  assert.equal(shownDay(t, Date.parse(at("2026-12-31", "09:31"))), "2026-12-31");
  assert.equal(shownDay(t, Date.parse(at("2027-01-01", "12:00"))), D);
});

test("a trade sold near the close has its name on the left, with room kept for it", () => {
  assert.deepEqual([nameAt({ from: 10, to: 20 }), nameAt({ from: 90, to: 96 }), nameAt({ from: 0, to: 60 })], ["right", "left", "on"]);
  const [d] = traderDays([T(D, "13:00", "14:55", 1), T(D, "15:30", "15:50", 1), T(D, "10:00", "10:20", 1)], D);
  assert.deepEqual(d.lanes.map((l) => l.length), [2, 1]);
});

test("bars that would touch, or cover each other's names, go on separate rows", () => {
  const [d] = traderDays([T(D, "09:31", "10:24", 1), T(D, "09:50", "10:45", 1), T(D, "13:30", "14:00", 1), T(D, "10:30", null, null)], D);
  assert.deepEqual(d.lanes.map((l) => l.length), [2, 1, 1]);
  assert.equal(d.lanes[2][0].to, 100);
  assert.equal(along(at(D, "12:45")), 50);
  assert.equal(along(at(D, "18:00")), 100);
});
