/**
 * Regression (round 575, 2026-11-14): a stray ~24x16px rounded, bordered, empty box was observed
 * floating at the top-left of the Vector desk's chart canvas (confirmed live via
 * `proxy-browser.cjs` on `/vector?ticker=SPX`, and reproduced independently in this round via a
 * fresh temp Clerk session + headless Chromium through the agent-proxy tunnel). It localized to
 * `VectorCrosshairLegend`'s shell `<div>`: `document.elementFromPoint` skipped it (because of
 * `pointer-events-none`) and returned the chart's canvas underneath, which is why a prior round's
 * investigation attributed it to the canvas — but a direct computed-style query on the element
 * found it live:
 *
 *   hiddenAttr: true, hiddenProp: true, computedDisplay: "flex", innerHTML: "",
 *   rect: { x: 291, y: 262.5, w: 26, h: 18 }
 *
 * ROOT CAUSE: the shell set the native `hidden` boolean attribute (`el.hidden = true` in
 * `renderVectorCrosshairLegend`, `hidden` in the JSX) to hide itself, but ALSO carried Tailwind's
 * `flex` class in the same `className`. Per the CSS cascade, origin+importance is sorted BEFORE
 * specificity: an author stylesheet rule in normal importance (Tailwind's `.flex { display: flex
 * }`) always beats a user-agent stylesheet rule in normal importance (`[hidden] { display: none
 * }`), regardless of selector specificity. So the element was NEVER actually hidden — it just sat
 * at `display: flex` with empty `innerHTML` (because `renderVectorCrosshairLegend` clears content
 * in the same branch that tries to hide it), collapsing to exactly its own padding
 * (`px-3` = 12px each side = 24px, `py-2` = 8px each side = 16px) — a tiny, empty,
 * rounded (`rounded-md`), bordered (`border border-white/10`) box. This fires on EVERY page load
 * before the first real crosshair move, and every time the mouse leaves the chart afterward
 * (`flushCrosshairCompute`'s `!param.time || !param.point` branch in `VectorChart.tsx`) — not
 * just a no-data/weekend edge case.
 *
 * FIX: toggle visibility via `el.style.display` (an inline style, which always wins over any
 * class — no cascade ambiguity) instead of the native `hidden` attribute, both in the imperative
 * paint function and in the static shell's initial state.
 *
 * `VectorWallEventTooltip.tsx` (the sibling imperative-paint tooltip sharing this same
 * `hidden`-attribute pattern) was checked and is NOT affected: its className carries no `display`
 * utility class at all, so there is no author-stylesheet rule to out-rank `[hidden]` — the
 * UA stylesheet's own `[hidden]` (specificity 0,0,1,0) already beats the UA stylesheet's own
 * `div { display: block }` (specificity 0,0,0,1) within that single origin, so it hides correctly
 * as-is and was deliberately left unchanged.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderVectorCrosshairLegend } from "./VectorCrosshairLegend";

const source = readFileSync(
  join(process.cwd(), "src/features/vector/components/VectorCrosshairLegend.tsx"),
  "utf8"
);

test("VectorCrosshairLegend: the static shell hides via inline style, not the hidden attribute that its own flex class defeats", () => {
  assert.doesNotMatch(
    source,
    /\n\s*hidden\n\s*className="[^"]*\bflex\b/,
    "a bare `hidden` JSX attribute followed by a className carrying `flex` reintroduces the bug " +
      "— Tailwind's `.flex` always wins over `[hidden]`'s `display: none` in the CSS cascade"
  );
  assert.match(
    source,
    /style=\{\{\s*display:\s*"none"\s*\}\}/,
    "the shell's initial hidden state must be set via inline style, which always wins over a class"
  );
});

test("VectorCrosshairLegend: renderVectorCrosshairLegend toggles el.style.display, not el.hidden", () => {
  assert.doesNotMatch(
    source,
    /el\.hidden = (true|false)/,
    "el.hidden has no effect once the shell carries a `flex` class — this must stay removed"
  );
  assert.match(source, /el\.style\.display = "none"/);
  assert.match(source, /el\.style\.display = "flex"/);
});

/** Minimal fake element — only the members renderVectorCrosshairLegend actually touches. */
function fakeEl(): HTMLElement {
  return {
    style: { display: "" },
    textContent: "",
    innerHTML: "",
  } as unknown as HTMLElement;
}

test("renderVectorCrosshairLegend: null state hides via style.display, never via the (ineffective) hidden property", () => {
  const el = fakeEl();
  // Simulate a populated, visible legend first (mirrors the real app: shown, then hidden again).
  renderVectorCrosshairLegend(
    el,
    {
      time: "12:34",
      close: 100,
      lens: "gex",
      flip: null,
      callWalls: [],
      putWalls: [],
      darkPoolLevels: [],
    },
    "SPX"
  );
  assert.equal(el.style.display, "flex");
  assert.notEqual(el.innerHTML, "");

  renderVectorCrosshairLegend(el, null, "SPX");
  assert.equal(el.style.display, "none", "must hide via style.display — the exact fix this guards");
  assert.equal(el.textContent, "");
});

test("renderVectorCrosshairLegend: populated state sets style.display to flex and real content", () => {
  const el = fakeEl();
  renderVectorCrosshairLegend(
    el,
    {
      time: "12:34",
      close: 7543.7,
      lens: "gex",
      flip: 7500,
      callWalls: [{ strike: 7600, pct: 12 }],
      putWalls: [],
      darkPoolLevels: [],
    },
    "SPX"
  );
  assert.equal(el.style.display, "flex");
  assert.match(el.innerHTML, /12:34/);
  assert.match(el.innerHTML, /7,544/); // fmtStrike rounds 7543.7 -> 7544
});
