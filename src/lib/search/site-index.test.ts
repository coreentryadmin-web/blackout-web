import { test } from "node:test";
import assert from "node:assert/strict";
import { searchSite, type SiteSearchEntry } from "./site-index";

const idx: SiteSearchEntry[] = [
  { kind: "tool", title: "HELIX", description: "Institutional options flow", href: "/flows" },
  { kind: "article", title: "Gamma Flip Explained", description: "Where dealers switch", href: "/learn/gamma-flip-explained" },
  { kind: "glossary", title: "Gamma flip", description: "Price where dealer gamma changes sign", href: "/learn/glossary" },
  { kind: "page", title: "Pricing", description: "Plans", href: "/pricing", keywords: "cost subscribe" },
];

test("empty query returns nothing", () => {
  assert.deepEqual(searchSite("   ", 10, idx), []);
});

test("tool name ranks first", () => {
  assert.equal(searchSite("helix", 10, idx)[0].href, "/flows");
});

test("every term must match", () => {
  const hits = searchSite("gamma flip", 10, idx);
  assert.equal(hits.length, 2);
  assert.ok(hits.every((h) => h.title.toLowerCase().includes("gamma flip")));
  assert.deepEqual(searchSite("gamma pricing", 10, idx), []);
});

test("keywords match but description-only matches rank lower", () => {
  assert.equal(searchSite("cost", 10, idx)[0].href, "/pricing");
  assert.equal(searchSite("flow", 10, idx)[0].href, "/flows");
});

test("real index builds and finds the tools", () => {
  const hits = searchSite("thermal");
  assert.ok(hits.some((h) => h.href === "/heatmap"));
});
