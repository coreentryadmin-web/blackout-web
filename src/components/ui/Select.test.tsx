import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { resolveSelectActiveIndex, type SelectOption } from "./Select";

const src = readFileSync(join(process.cwd(), "src/components/ui/Select.tsx"), "utf8");

const OPTIONS: SelectOption[] = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
  { value: "c", label: "C" },
];

test("resolveSelectActiveIndex finds the index matching the current value", () => {
  assert.equal(resolveSelectActiveIndex(OPTIONS, "b"), 1);
});

test("resolveSelectActiveIndex falls back to 0 when value matches no option", () => {
  assert.equal(resolveSelectActiveIndex(OPTIONS, "missing"), 0);
});

test("resolveSelectActiveIndex re-derives a fresh index for a changed value — the bug was reusing a stale one", () => {
  // Real-world failure this guards: `active` used to be seeded from `value` once at
  // mount and never resynced. A parent changing `value` after mount (the normal case
  // for a controlled component) left `active` pointing at the old option, so opening
  // the menu and pressing Enter called `commit(active)` and silently re-selected it
  // instead of the option `value` actually names. The fix re-runs this same resolver
  // in a `useEffect` keyed on `value`/`options`, so it must give a different answer
  // for a different value rather than memoizing the first one.
  const first = resolveSelectActiveIndex(OPTIONS, "a");
  const second = resolveSelectActiveIndex(OPTIONS, "c");
  assert.equal(first, 0);
  assert.equal(second, 2);
  assert.notEqual(first, second);
});

// Regression guard (round615 a11y sweep, 2026-11-14). The combobox trigger button resets the
// browser's default focus outline (`focus-visible:outline-none`) but, until now, provided no
// replacement — a keyboard user tabbing to the (closed) trigger saw no indication of focus at
// all. `className` is only ever applied to the OUTER wrapper div (see the component body), so a
// caller cannot patch this in from outside; the fix must live on the trigger's own class list.
test("Select's combobox trigger resets the default outline AND provides a focus-visible replacement", () => {
  const triggerBlock = src.match(/role="combobox"[\s\S]{0,2500}/);
  assert.ok(triggerBlock, "expected to find the combobox trigger <button> in Select.tsx");
  const block = triggerBlock![0];

  assert.match(
    block,
    /outline-none/,
    "expected the trigger to reset the browser default outline (as a baseline for a custom ring)"
  );
  assert.match(
    block,
    /focus-visible:ring-(?:2|1)\b/,
    "expected a focus-visible:ring replacement — outline-none with no replacement leaves a " +
      "keyboard user with zero visual indication of focus on the trigger"
  );
});

test("Select's focus-visible ring reuses the component's own emerald/bull color, not an invented one", () => {
  // The doc comment above the component promises an "emerald focus ring", and the trigger's own
  // `open` state already uses the bull/emerald family (`border-bull/55`,
  // `rgba(0,230,118,0.14)`) for its menu-open shadow — the focus ring should match that, not a
  // different app-wide color, since this is the component's own established visual language.
  const triggerBlock = src.match(/role="combobox"[\s\S]{0,2500}/)![0];
  assert.match(
    triggerBlock,
    /focus-visible:ring-bull\//,
    "expected the focus-visible ring to use the bull/emerald color family already used by this " +
      "same trigger's `open` state, matching the component's own doc comment"
  );
});
