import { test } from "node:test";
import assert from "node:assert/strict";
import { formatRunnerDiscord, runnerContractLabel, runnerMilestones, runnerWebhookUrl } from "./runner-hunt-discord";

const base = {
  underlying: "SPX",
  side: "C",
  strike: 7410,
  entry_price: 2.64,
  peak_price: 12.4,
  flow_premium: 142_000,
  prints: 109,
  otm_pct: 0.1,
  alerted_at: "2026-12-28T18:19:00Z",
};

test("contract label", () => {
  assert.equal(runnerContractLabel(base), "SPX 7410C");
  assert.equal(runnerContractLabel({ ...base, side: "put", strike: 7405 }), "SPX 7405P");
});

test("milestones use peak vs entry and the $10 line", () => {
  assert.deepEqual(runnerMilestones(base), { tripled: true, hit10: true });
  assert.deepEqual(runnerMilestones({ entry_price: 2, peak_price: 5 }), { tripled: false, hit10: false });
  assert.deepEqual(runnerMilestones({ entry_price: 2, peak_price: 6 }), { tripled: true, hit10: false });
  assert.deepEqual(runnerMilestones({ entry_price: 2, peak_price: null }), { tripled: false, hit10: false });
});

test("alert embed carries price, flow and ET time", () => {
  const p = formatRunnerDiscord("alert", base);
  const e = p.embeds![0];
  assert.match(e.title!, /RUNNER · SPX 7410C/);
  assert.match(e.description!, /\$2\.64/);
  assert.match(e.description!, /\$142K flow · 109 prints · 0\.1% OTM/);
  assert.equal(e.fields!.find((f) => f.name === "Flagged")!.value, "1:19 PM ET");
  assert.match(e.footer!.text, /Not a recommendation/);
});

test("hit10 embed shows the multiple", () => {
  const e = formatRunnerDiscord("hit10", base).embeds![0];
  assert.match(e.title!, /HIT \$10 · SPX 7410C/);
  assert.match(e.description!, /\$12\.40\*\* · \*\*4\.7x/);
});

test("webhook url only from DISCORD_NIGHTHAWK_WEBHOOK_URL", () => {
  assert.equal(runnerWebhookUrl({} as NodeJS.ProcessEnv), null);
  assert.equal(runnerWebhookUrl({ DISCORD_NIGHTHAWK_WEBHOOK_URL: "  https://x/y  " } as NodeJS.ProcessEnv), "https://x/y");
});
