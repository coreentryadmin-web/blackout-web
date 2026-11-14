/**
 * Regression guard (round613 a11y sweep, 2026-11-14). `IosNativeMenu` (the iOS app shell's
 * "command deck" sheet, opened from `IosAppChrome`) renders `role="dialog" aria-modal="true"` —
 * telling assistive tech focus is contained inside it while open — but until now nothing
 * enforced that: no Tab trap and no focus restoration existed anywhere in the file (it only had
 * a bare `window.addEventListener("keydown", ...)` Escape check). A keyboard user could Tab
 * straight out of the open command deck into the rest of the app shell behind it, and closing
 * it (Escape, or picking a tool link) left focus wherever it happened to land rather than back
 * on the trigger that opened it. Every other dialog-labeled surface in this codebase (Modal/
 * Drawer, HelixCommandBar, VectorBoardFiltersDrawer, VectorAlertsBell, the GEX native ticker
 * sheet) wires the shared `useFocusTrap` hook (src/components/ui/useFocusTrap.ts) for exactly
 * this; this one had skipped it.
 *
 * Does not render the component (no DOM-rendering harness for this family — same precedent as
 * HelixCommandBar.test.ts/VectorBoardFiltersDrawer.test.ts); asserts on source so a future edit
 * can't silently drop the wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = readFileSync(join(process.cwd(), "src/components/ios/IosNativeMenu.tsx"), "utf8");

test("IosNativeMenu: imports the shared useFocusTrap hook", () => {
  assert.match(
    src,
    /import\s*\{\s*useFocusTrap\s*\}\s*from\s*["']@\/components\/ui\/useFocusTrap["']/,
    "expected IosNativeMenu.tsx to import useFocusTrap, the hook every other dialog/sheet in " +
      "this codebase (Modal, HelixCommandBar, VectorBoardFiltersDrawer, VectorAlertsBell, the " +
      "GEX native ticker sheet) uses for Esc-to-close + focus trapping + focus restoration"
  );
});

test("the command-deck sheet wires useFocusTrap to its own ref, armed only while open, with an Escape handler that closes it", () => {
  const hookCallMatch = src.match(/useFocusTrap\((\w+),\s*\{([^}]*)\}\)/);
  assert.ok(
    hookCallMatch,
    "expected a useFocusTrap(<ref>, { ... }) call wiring the command deck's focus trap"
  );
  const [, refArg, optionsBody] = hookCallMatch!;

  assert.match(
    optionsBody,
    /active:\s*open\b/,
    "the trap must only be armed while the sheet is actually open"
  );
  assert.match(
    optionsBody,
    /onEscape:\s*onClose\b/,
    "Escape must close the sheet via the same onClose the scrim/tool-links use"
  );
  assert.match(
    optionsBody,
    /lockScroll:\s*false/,
    "IosAppChrome already scroll-locks via its own document-level \"nav-locked\" class toggle " +
      "while this menu is open; a second independent body-overflow lock from the hook would " +
      "fight that one on close"
  );

  // The same ref the hook traps must be the ref on the actual role="dialog" panel node.
  const refOnDialogPattern = new RegExp(
    `ref=\\{${refArg}\\}[\\s\\S]{0,120}role="dialog"[\\s\\S]{0,120}aria-modal="true"`
  );
  assert.match(
    src,
    refOnDialogPattern,
    `expected the "${refArg}" ref passed to useFocusTrap to be attached to the role="dialog" ` +
      "command-deck panel itself, not some unrelated node (e.g. the scrim button, which is a " +
      "sibling, not a child, of the panel)"
  );
});

test("the dialog panel carries tabIndex={-1} so the trap has somewhere to land", () => {
  assert.match(
    src,
    /role="dialog"[\s\S]{0,200}tabIndex=\{-1\}/,
    'expected the role="dialog" command-deck panel to be focusable via tabIndex={-1}, matching ' +
      "the Modal/HelixCommandBar/VectorBoardFiltersDrawer convention for a container useFocusTrap targets"
  );
});
