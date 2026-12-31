import test from "node:test";
import assert from "node:assert/strict";
import { alertText, newsIn } from "./alerts";
import { findCommandChannel, TRADERS } from "./channels";
import { pushKeys, toDevice } from "./push";
import { buildTrades } from "./trades";

const channel = findCommandChannel(TRADERS.find((c) => c.name.includes("trade-monkey"))?.id ?? TRADERS[0].id)!;
const T0 = Date.parse("2026-12-30T15:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
const post = (id: string, min: number, content: string) => ({ id, channel_id: channel.id, author: "tm", content, at: at(min) });
const steps = [post("1", 0, "BTO 6 SPX 7325C 12/30 @ 1.58"), post("2", 11, "STC 2 SPX 7325C @ 1.98"), post("3", 53, "STC 4 SPX 7325C @ 3.01")];
const trades = (n: number) => buildTrades(steps.slice(0, n) as Parameters<typeof buildTrades>[0], channel, T0 + 60 * 60_000);
const newest = (n: number, min: number) => newsIn(trades(n), T0 + (min - 5) * 60_000);

test("a buy, a part sale and getting out are three separate alerts, each told once", () => {
  assert.deepEqual([newest(1, 0), newest(2, 11), newest(3, 53)].map((n) => n.map((x) => x.what)), [["bought"], ["some"], ["out"]]);
  assert.equal(new Set([newest(1, 0), newest(2, 11), newest(3, 53)].flat().map((n) => n.key)).size, 3);
  assert.deepEqual(newest(3, 70), []);
});

test("alerts say what happened, and the result counts every sale", () => {
  const [some] = newest(2, 11);
  const [out] = newest(3, 53);
  assert.match(alertText(newest(1, 0)[0]).title, /bought SPX 7325C$/);
  assert.equal(alertText(some).body, "Sold 2 at $1.98, +25.3%. Not fully out yet.");
  assert.match(alertText(out).title, / sold SPX 7325C$/);
  // (2 x 1.98 + 4 x 3.01) / 6 is 68.8% over 1.58; the last sale alone would claim 90.5%.
  assert.equal(alertText(out).body, "Fully out at $3.01. +68.8% on the trade.");
  assert.equal(alertText(out).url, "/command-center?trade=1");
});

test("only the browsers' own push services are accepted as a device", () => {
  const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };
  assert.ok(toDevice({ endpoint: "https://web.push.apple.com/QGk", keys }));
  assert.ok(toDevice({ endpoint: "https://fcm.googleapis.com/fcm/send/x", keys }));
  for (const endpoint of ["http://fcm.googleapis.com/x", "https://127.0.0.1/x", "https://evil.com/web.push.apple.com", "https://web.push.apple.com.evil.com/", "https://web.push.apple.com:8443/x", "nonsense"]) assert.equal(toDevice({ endpoint, keys }), null, endpoint);
  assert.equal(toDevice({ endpoint: "https://web.push.apple.com/x" }), null);
  assert.equal(toDevice(null), null);
});

test("the site-wide push keys do not switch this on", () => {
  const before = { ...process.env };
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = process.env.VAPID_PRIVATE_KEY = "x";
  delete process.env.COMMAND_CENTER_PUSH_PUBLIC_KEY;
  assert.equal(pushKeys(), null);
  process.env = before;
});
