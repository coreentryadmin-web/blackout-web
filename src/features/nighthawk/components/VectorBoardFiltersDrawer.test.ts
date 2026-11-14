/**
 * Regression guard (2026-11-14 a11y sweep). `VectorBoardFiltersDrawer` renders a `role="dialog"`
 * anchored popover — the exact same "trigger button + anchored panel + click-outside-closes"
 * shape as `VectorAlertsBell` (src/features/vector/components/VectorAlertsBell.tsx). That sibling
 * wires the shared `useFocusTrap` hook (src/components/ui/useFocusTrap.ts) for Escape-to-close,
 * Tab-trapping inside the panel, and focus restoration to the trigger on close. This component
 * previously only had a bare `document.addEventListener("keydown", ...)` Escape check — no trap,
 * no focus restore — so Tab walked straight out of the open panel into the rest of the Night Hawk
 * board behind it, and closing the panel left focus wherever it happened to land rather than back
 * on the "Filters" button.
 *
 * Does not render the component (no DOM-rendering harness for this family — same precedent as
 * VectorAlertsBell.test.ts); asserts on source so a future edit can't silently drop the wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = readFileSync(
  join(process.cwd(), "src/features/nighthawk/components/VectorBoardFiltersDrawer.tsx"),
  "utf8"
);

test("VectorBoardFiltersDrawer: uses the shared useFocusTrap hook, same as its VectorAlertsBell sibling", () => {
  assert.match(
    src,
    /import \{ useFocusTrap \} from "@\/components\/ui\/useFocusTrap"/,
    "expected the shared focus-trap hook, not a bare keydown listener"
  );
  assert.match(src, /useFocusTrap\(panelRef,/, "expected useFocusTrap to be wired to the dialog panel's own ref");
});

test("VectorBoardFiltersDrawer: the trap is armed only while open and closes on Escape", () => {
  const hookCall = src.match(/useFocusTrap\(panelRef,\s*\{([^}]*)\}\)/);
  assert.ok(hookCall, "expected a useFocusTrap(panelRef, { ... }) call");
  const body = hookCall![1];
  assert.match(body, /active:\s*open\b/, "the trap must only be armed while the panel is actually open");
  assert.match(
    body,
    /onEscape:\s*\(\)\s*=>\s*onOpenChange\(false\)/,
    "Escape must close the panel via the same onOpenChange(false) the trigger/outside-click use"
  );
  assert.match(
    body,
    /lockScroll:\s*false/,
    "a small anchored panel must not freeze page scroll like a full modal (matches VectorAlertsBell)"
  );
});

test("VectorBoardFiltersDrawer: the trapped ref is attached to the actual dialog panel DOM node", () => {
  assert.match(
    src,
    /ref=\{panelRef\}[\s\S]{0,200}role="dialog"/,
    "expected panelRef to be on the role=\"dialog\" panel itself, not some unrelated node"
  );
  assert.match(
    src,
    /role="dialog"[\s\S]{0,200}tabIndex=\{-1\}/,
    "the panel needs tabIndex={-1} so the trap has somewhere to land when it has no focusable children yet"
  );
});

test("VectorBoardFiltersDrawer: no longer rolls its own ad-hoc Escape keydown listener", () => {
  assert.doesNotMatch(
    src,
    /addEventListener\("keydown"/,
    "Escape handling should come from useFocusTrap, not a second, parallel keydown listener"
  );
});
