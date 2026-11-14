> **kind:** FINDING

# FAQ `/faq` (crawlable, FAQPageJsonLd-marked-up) has no "What is X?" entity question for 3 of 7 live products — Vector, Thermal, Meridian never named

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (GEO / structured-data completeness — no crash, no wrong data, a missed entity-clarity surface for AI answer engines) |

## Root cause

`src/lib/marketing/product-manifest.ts`'s `PRODUCT_MANIFEST` is the canonical single source for
all 7 live products' public copy, and every entry carries a `faqAnswer` field whose own type
comment states its purpose exactly: `/** FAQ "What is X?" answer body */`. Grepping every call
site of `.faqAnswer` across `src/` found exactly **one** use: `src/lib/faq/content.ts`'s "What is
Night Hawk?" item reads `PRODUCT_MANIFEST.hawk.faqAnswer` directly. The other six products'
`faqAnswer` strings — `spx`, `helix`, `largo`, **`vector`, `thermal`, `meridian`** — were never
wired into the one FAQ list they were purpose-built for.

For `spx`/`helix`/`largo` this was benign: the `arsenal` FAQ category already carried older,
hand-written "What is the SPX Slayer desk?" / "What is Largo..." / "What is the HELIX..." items
with materially equivalent (if not byte-identical) content, so those three products were still
named and described. **`vector`, `thermal`, and `meridian` had no equivalent at all** — not a
drift risk, an outright absence. The closest things to coverage were:
- A generic "Is there a market overview / heatmap?" item that describes Thermal's mechanics
  (GEX/VEX/DEX/CHARM by strike) without ever using the name "Thermal".
- Two passing mentions of "Vector"/"Meridian" inside OTHER questions' answers ("What's the
  difference between SPX Slayer and Premium?" and "How do I get started in 5 minutes?") — a
  one-clause pointer, not a dedicated entity definition.

`/faq` renders `FAQ_ITEMS` (the full, unfiltered list) through `FAQPageJsonLd`
(`src/app/(marketing)/faq/page.tsx`), making it the one public, fully schema-marked-up surface on
the site built specifically to answer "what is X" for an AI crawler or answer engine. An engine
asked "what is BlackOut Vector" (or Thermal, or Meridian) had no `Question`/`Answer` pair on that
page naming the product at all, even though the correct, purpose-built description already
existed in `PRODUCT_MANIFEST`, completely unused. This is the identical bug class
`src/lib/faq/content.test.ts` already has a regression test for from 2026-10-11 (the `platform-1`
"What exactly is BlackOut?" answer once omitted Vector and Meridian from its lead sentence) —
that fix addressed the platform-level summary; this is the same omission one layer down, in the
per-product entity Q&A.

## Fix

Added three new `arsenal`-category FAQ items to `src/lib/faq/content.ts`, following the exact
pattern "What is Night Hawk?" already established — each sourcing its answer directly from the
canonical manifest field instead of hand-typing new prose that could drift:

```ts
{ q: "What is Vector?", a: PRODUCT_MANIFEST.vector.faqAnswer },
{ q: "What is BlackOut Thermal?", a: PRODUCT_MANIFEST.thermal.faqAnswer },
{ q: "What is Meridian?", a: PRODUCT_MANIFEST.meridian.faqAnswer },
```

Appended at the end of the `arsenal` array (after the existing generic heatmap item) rather than
inserted in the middle, so no existing `arsenal-N` id shifts — `HOME_FAQ_IDS`/`PRICING_FAQ_IDS`
reference no `arsenal-*` ids today, but keeping existing ids stable is free and avoids creating a
new drift risk for whichever surface references one next. The existing generic heatmap item was
left as-is (not deleted) since it still reads naturally as a follow-up question.

## Evidence (RED → GREEN)

Added `src/lib/faq/content.test.ts` regression tests:
1. `every live PRODUCT_MANIFEST entry has its own named 'What is X?' FAQ item` — for every live
   manifest product, asserts some `arsenal` FAQ question contains that product's `label`. This is
   the general guard: it would have caught today's gap directly, and will catch the next product
   launch that forgets to add its own FAQ entry.
2. `the new Vector/Thermal/Meridian FAQ answers are sourced from PRODUCT_MANIFEST, not a frozen
   copy` — exact-string anti-drift check against `PRODUCT_MANIFEST.{vector,thermal,meridian}.faqAnswer`.

RED proof: swapped `content.ts` back to the pre-fix version from `origin/main` (keeping the new
test file), ran `npx tsx --experimental-test-module-mocks --test src/lib/faq/content.test.ts` on
Node 20 → 2 failures: `no arsenal FAQ item names "BlackOut Thermal" (PRODUCT_MANIFEST.thermal)`
and a strict-equal failure (`undefined` vs the real Vector `faqAnswer` string).

GREEN proof: restored the fix → same command → **11/11 pass**.

Also ran `src/lib/marketing/product-manifest-consistency.test.ts` + `src/lib/faq/content.test.ts`
+ `src/components/seo/JsonLd.ssr.test.ts` together → **30/30 pass**, no regressions in the
surrounding manifest/schema anti-drift suite. `npx tsc --noEmit` and `npx eslint` on both touched
files: clean.

## Blast radius

`src/lib/faq/content.ts`'s `FAQ_ITEMS` export feeds every FAQPage JSON-LD on the site:
`/faq` (the full list, unfiltered), `/` homepage (`HOME_FAQ_IDS` subset — unaffected, no id in
that list changed), and `/pricing` (`PRICING_FAQ_IDS` subset — unaffected, same reason). Only
`/faq`'s full render gains the three new items; no other surface's visible content or JSON-LD
changes shape. No other file imports the three new literal `faqAnswer` strings a second time, so
there is nothing else that could now disagree with them.

## Files

- `src/lib/faq/content.ts` — three new FAQ items in the `arsenal` category
- `src/lib/faq/content.test.ts` — two new regression tests
- `docs/audit/findings-staging/2026-11-14-geo-faq-missing-vector-thermal-meridian.md` — this file
