import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseNasdaqHaltsRss,
  activeRestHalts,
  nowEtKey,
  isRestHaltSourceStale,
  getActiveRestHalts,
  __setRestHaltStateForTest,
} from "./rest-halt-feed";

// Shape copied from the live feed (2026-12-21).
const item = (sym: string, haltTime: string, resume: string | null, reason = "LUDP", date = "12/21/2026") => `
<item>
  <title>${sym}</title>
  <ndaq:HaltDate>${date}</ndaq:HaltDate>
  <ndaq:HaltTime>${haltTime}</ndaq:HaltTime>
  <ndaq:IssueSymbol>${sym}</ndaq:IssueSymbol>
  <ndaq:IssueName>${sym} Inc</ndaq:IssueName>
  <ndaq:Market>NASDAQ</ndaq:Market>
  <ndaq:ReasonCode>${reason}</ndaq:ReasonCode>
  <ndaq:PauseThresholdPrice />
  <ndaq:ResumptionDate>${resume ? date : ""}</ndaq:ResumptionDate>
  <ndaq:ResumptionQuoteTime>${resume ?? ""}</ndaq:ResumptionQuoteTime>
  <ndaq:ResumptionTradeTime>${resume ?? ""}</ndaq:ResumptionTradeTime>
</item>`;
const feed = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>Trade Halts</title>${items.join("")}</channel></rss>`;

// 2026-12-21 17:00:00Z = 12:00:00 ET (EST).
const NOON_ET = Date.parse("2026-12-21T17:00:00Z");

test("nowEtKey renders ET wall clock", () => {
  assert.equal(nowEtKey(NOON_ET), "2026-12-21 12:00:00");
});

test("parses the real Nasdaq RSS shape, strips fractional seconds", () => {
  const rows = parseNasdaqHaltsRss(feed(item("BVC", "12:11:13.056", "12:16:13")));
  assert.deepEqual(rows, [{ symbol: "BVC", reasonCode: "LUDP", haltedAtEt: "12/21/2026 12:11:13", resumeTradeAtEt: "12/21/2026 12:16:13" }]);
});

test("non-feed bodies are rejected so an error page never reads as a fresh, halt-free tape", () => {
  assert.equal(parseNasdaqHaltsRss("<html><body>Service Unavailable</body></html>"), null);
  assert.deepEqual(parseNasdaqHaltsRss(feed()), [], "a real feed with zero items is a valid empty read");
});

test("active = halted and not yet resumed; resumed and future halts are inactive", () => {
  const rows = parseNasdaqHaltsRss(
    feed(
      item("PAUSED", "11:58:00", "12:03:00"), // still paused at 12:00
      item("RESUMED", "11:40:00", "11:45:00"), // resumed
      item("NEWS", "11:30:00", null, "T1"), // news pending, no resumption posted
      item("LATER", "12:30:00", "12:35:00") // not halted yet
    )
  )!;
  const active = activeRestHalts(rows, NOON_ET).map((h) => h.symbol).sort();
  assert.deepEqual(active, ["NEWS", "PAUSED"]);
});

test("a symbol's latest halt wins (re-halted after a resume is active again)", () => {
  const rows = parseNasdaqHaltsRss(feed(item("X", "10:00:00", "10:05:00"), item("X", "11:59:00", "12:04:00")))!;
  assert.deepEqual(activeRestHalts(rows, NOON_ET).map((h) => h.symbol), ["X"]);
});

test("an old LULD pause without a resumption time is not carried into a new day; a regulatory halt is", () => {
  const rows = parseNasdaqHaltsRss(
    feed(item("OLDLULD", "15:50:00", null, "LUDP", "12/18/2026"), item("REGHALT", "09:00:00", null, "T12", "12/18/2026"))
  )!;
  assert.deepEqual(activeRestHalts(rows, NOON_ET).map((h) => h.symbol), ["REGHALT"]);
});

test("source freshness follows the last good poll, not the last halt seen", () => {
  __setRestHaltStateForTest([], 0);
  assert.equal(isRestHaltSourceStale(120_000), true, "never polled = stale");
  __setRestHaltStateForTest([], Date.now() - 30_000);
  assert.equal(isRestHaltSourceStale(120_000), false, "quiet but polled 30s ago = fresh");
  __setRestHaltStateForTest([], Date.now() - 300_000);
  assert.equal(isRestHaltSourceStale(120_000), true, "5 min since a good poll = stale");
});

test("active halts are filtered to the watched symbols", () => {
  __setRestHaltStateForTest(
    [{ symbol: "AAPL", halt_type: "halt", reason: "LUDP", halted_at: "x", active: true }],
    Date.now()
  );
  assert.equal(getActiveRestHalts(["MSFT"]).length, 0);
  assert.equal(getActiveRestHalts(["aapl"]).length, 1);
});
