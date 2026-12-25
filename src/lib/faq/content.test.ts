import assert from "node:assert/strict";
import { test } from "node:test";
import { FAQ_ITEMS, HOME_FAQ_IDS, PRICING_FAQ_IDS, selectFaqItems } from "./content.ts";
import { MANIFEST_PRODUCT_ORDER, PRODUCT_MANIFEST } from "@/lib/marketing/product-manifest.ts";
import { MEMBERSHIP_PRICING, usd } from "@/lib/pricing.ts";

// CodeQL (js/incomplete-sanitization, 2026-10-12): `usd()` output was being turned into a regex
// source via `.replace("$", "\\$")` — a non-global replace that only escapes the FIRST "$" and
// leaves every other regex metacharacter (".", "(", etc., should `usd()` ever emit one) live. A
// value with more than one such character would silently build a wrong/unsafe regex instead of
// matching the literal price string. Escape every regex metacharacter, not just the leading "$".
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("every FAQ_ITEMS id is unique", () => {
  const ids = FAQ_ITEMS.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("selectFaqItems returns items in the requested order", () => {
  const ids = ["platform-1", "start-2"];
  const items = selectFaqItems(ids);
  assert.deepEqual(items.map((i) => i.id), ids);
  assert.equal(items[0]?.q, "What exactly is BlackOut?");
});

test("selectFaqItems throws on an unknown id", () => {
  assert.throws(() => selectFaqItems(["not-a-real-id"]), /unknown FAQ id/);
});

test("HOME_FAQ_IDS and PRICING_FAQ_IDS resolve without throwing — guards against a future RAW edit silently breaking a live surface", () => {
  assert.equal(selectFaqItems(HOME_FAQ_IDS).length, HOME_FAQ_IDS.length);
  assert.equal(selectFaqItems(PRICING_FAQ_IDS).length, PRICING_FAQ_IDS.length);
});

// Regression for 2026-10-12: "How do I get access?" (member-1) quoted all three membership
// prices as hardcoded literal text instead of the {{communityPrice}}/{{premiumMonthly}}/
// {{premiumYearly}} tokens the very next item (member-2) already used for the same prices —
// correct today, but an unguarded drift risk on the next price change (member-2 would update,
// member-1 wouldn't silently). Derives the expected strings from the live MEMBERSHIP_PRICING/
// usd() — not hardcoded literals — so this breaks the moment member-1's answer disagrees with
// the canonical source, the same drift this file's token system exists to prevent.
test("the 'How do I get access?' prices agree with the live MEMBERSHIP_PRICING, not a frozen copy", () => {
  const item = FAQ_ITEMS.find((i) => i.id === "member-1");
  assert.ok(item, "member-1 (How do I get access?) must exist");
  assert.ok(!/\{\{/.test(item!.a), "answer must not contain an unresolved {{token}}");
  assert.match(item!.a, /BlackOut Discord free/);
  assert.match(item!.a, new RegExp(`${escapeRegExp(usd(MEMBERSHIP_PRICING.monthly))}/mo`));
  assert.match(item!.a, new RegExp(`${escapeRegExp(usd(MEMBERSHIP_PRICING.yearly))}/yr`));
});

test("the free Discord vs Full Desk answer resolves real prices and never mentions the retired SPX Slayer tier", () => {
  const item = FAQ_ITEMS.find((i) => i.id === "member-2");
  assert.ok(item, "member-2 (free Discord vs Full Desk) must exist");
  assert.doesNotMatch(item!.q + item!.a, /SPX Slayer|\$49\/mo/);
  assert.ok(!/\{\{/.test(item!.a), "answer must not contain an unresolved {{token}}");
  assert.match(item!.a, /\$199\/mo/);
  assert.match(item!.a, /\$1,999\/yr/);
});

test("home accordion and its JSON-LD share one id list — the exact drift this refactor fixes", () => {
  // RedesignHome.tsx and (marketing)/page.tsx both call selectFaqItems(HOME_FAQ_IDS)
  // directly, so there is no second copy of the wording left to go stale.
  assert.deepEqual([...HOME_FAQ_IDS], ["member-5", "platform-4", "member-2", "platform-5", "start-1"]);
  const items = selectFaqItems(HOME_FAQ_IDS);
  assert.deepEqual(items.map((i) => i.q), [
    "Can I cancel anytime?",
    "Do I need to connect a broker?",
    "What's the difference between the free Discord and the Full Desk?",
    "Is any of this financial advice?",
    "How do I get started in 5 minutes?",
  ]);
});

// Regression for a live GEO bug (2026-10-11): the "What exactly is BlackOut?" FAQ answer
// (id platform-1) pre-enumerated 5 of the 7 live products by name in its own hardcoded lead
// sentence, then appended manifestPlatformSummary()'s full 7-product list right after —
// producing a redundant answer that named SPX Slayer/Night Hawk/Largo TWICE while Vector and
// Meridian only ever appeared in the auto-generated tail, never in the descriptive sentence
// naming them. This item is rendered unfiltered into FAQPageJsonLd on /faq (a real GEO surface
// AI answer engines parse), so a lopsided answer is a real defect, not cosmetic. Same
// "hardcoded prose not updated after Meridian" root cause as the email-template bug found
// earlier this session — fixed here by making the lead sentence product-name-agnostic instead
// of re-patching it with two more names that will go stale again at the next product launch.

function platformIntroAnswer(): string {
  const item = FAQ_ITEMS.find((i) => i.id === "platform-1");
  assert.ok(item, "FAQ_ITEMS is missing platform-1 (\"What exactly is BlackOut?\")");
  return item!.a;
}

test("FAQ platform-1 answer names every live product exactly once, never twice", () => {
  const answer = platformIntroAnswer();
  for (const id of MANIFEST_PRODUCT_ORDER) {
    if (PRODUCT_MANIFEST[id].launchStatus !== "live") continue;
    const label = PRODUCT_MANIFEST[id].label;
    const occurrences = answer.split(label).length - 1;
    assert.equal(occurrences, 1, `"${label}" should appear exactly once in the platform-1 answer, found ${occurrences}`);
  }
});

test("FAQ platform-1 answer includes every live product, including ones launched after this answer was first written", () => {
  const answer = platformIntroAnswer();
  assert.match(answer, /Vector/);
  assert.match(answer, /Meridian/);
});

// Regression (GEO, 2026-11-14): Vector, Thermal, and Meridian are 3 of the platform's 7 live
// products — each already had a canonical `faqAnswer` in PRODUCT_MANIFEST ("FAQ 'What is X?'
// answer body" per that file's own type comment) — but until this fix, none of them had ANY
// "What is X?" question naming them in the `arsenal` category, the only category this page
// renders as crawlable, schema-marked-up (FAQPageJsonLd) Q&A. An AI answer engine reading /faq
// had no entity-level basis to answer "what is BlackOut Vector/Thermal/Meridian" even though the
// description already existed, unused — the same class of omission `platform-1` above was
// already fixed for once. This asserts every LIVE manifest product — not just today's three — has
// a dedicated "What is X?" FAQ item naming it, so a future 8th product silently missing one fails
// loudly instead of repeating this gap.
test("every live PRODUCT_MANIFEST entry has its own named 'What is X?' FAQ item", () => {
  for (const id of MANIFEST_PRODUCT_ORDER) {
    const product = PRODUCT_MANIFEST[id];
    if (product.launchStatus !== "live") continue;
    const match = FAQ_ITEMS.find(
      (item) => item.catKey === "arsenal" && item.q.includes(product.label)
    );
    assert.ok(match, `no arsenal FAQ item names "${product.label}" (PRODUCT_MANIFEST.${id})`);
  }
});

// Vector/Thermal/Meridian's new items reuse the canonical manifest string directly (the same
// single-source pattern "What is Night Hawk?" already followed) rather than a hand-typed copy
// that can silently drift from PRODUCT_MANIFEST the next time that product's positioning changes.
test("the new Vector/Thermal/Meridian FAQ answers are sourced from PRODUCT_MANIFEST, not a frozen copy", () => {
  const vector = FAQ_ITEMS.find((i) => i.q === "What is Vector?");
  const thermal = FAQ_ITEMS.find((i) => i.q === "What is BlackOut Thermal?");
  const meridian = FAQ_ITEMS.find((i) => i.q === "What is Meridian?");
  assert.equal(vector?.a, PRODUCT_MANIFEST.vector.faqAnswer);
  assert.equal(thermal?.a, PRODUCT_MANIFEST.thermal.faqAnswer);
  assert.equal(meridian?.a, PRODUCT_MANIFEST.meridian.faqAnswer);
});
