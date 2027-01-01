import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the Night Hawk page can scroll: it is never locked to one screen", () => {
  const shell = readFileSync("src/features/nighthawk/components/NighthawkPageShell.tsx", "utf8").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(shell, /nighthawk-page-shell-fill|min-h-0/);

  // Nothing may hide the overflow of the page's own boxes unless the page asked for the lock.
  const css = readFileSync("src/app/nighthawk-v2.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/overflow:\s*hidden/.test(body)) continue;
    for (const s of selector.split(",")) {
      if (/\.nighthawk-page-(shell|content|root)\s*$/.test(s)) assert.match(s, /nighthawk-page-shell-fill/, s.trim());
    }
  }
});
