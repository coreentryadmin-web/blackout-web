/**
 * Regression guard (round613 a11y sweep, 2026-11-14). `TickerSwitcher`'s iOS native-shell
 * ticker picker (`nativeSheet`, inside GexHeatmap.tsx) renders `role="dialog" aria-modal="true"`
 * — telling assistive tech that focus is contained inside it while open — but until now nothing
 * enforced that: no Tab trap, so a keyboard user (an external keyboard paired to the device, or
 * a switch-control/screen-reader user) could Tab straight out of the open sheet into the heatmap
 * grid rendered behind it, and the only Escape handling lived inside the search input's own
 * onKeyDown, so Escape did nothing once focus had moved to one of the option rows. Every other
 * dialog-labeled surface in this codebase (Modal/Drawer, HelixCommandBar's mobile sheet,
 * VectorBoardFiltersDrawer, VectorAlertsBell) wires the shared `useFocusTrap` hook
 * (src/components/ui/useFocusTrap.ts) for exactly this; this sheet was the one that skipped it.
 *
 * Also guards the backdrop fix that makes the trap's own "focus the first focusable node" step
 * land correctly: the backdrop used to be a real, Tab-reachable `<button>` that sat FIRST in DOM
 * order inside the dialog, ahead of the search input — so trapping focus without also removing
 * it from the Tab order would have made the trap steal focus onto the (functionally invisible)
 * backdrop instead of the search input, a regression on open. The fix follows Modal.tsx's own
 * scrim convention: an `aria-hidden` div, click-to-dismiss, never focusable.
 *
 * Does not render the component (no DOM-rendering harness for this family — same precedent as
 * HelixCommandBar.test.ts/VectorBoardFiltersDrawer.test.ts); asserts on source so a future edit
 * can't silently drop the wiring.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = readFileSync(
  join(process.cwd(), "src/features/thermal/components/GexHeatmap.tsx"),
  "utf8"
);

test("GexHeatmap TickerSwitcher: imports the shared useFocusTrap hook", () => {
  assert.match(
    src,
    /import\s*\{\s*useFocusTrap\s*\}\s*from\s*["']@\/components\/ui\/useFocusTrap["']/,
    "expected GexHeatmap.tsx to import useFocusTrap, the hook every other dialog/sheet in this " +
      "codebase (Modal, HelixCommandBar, VectorBoardFiltersDrawer, VectorAlertsBell) uses for " +
      "Esc-to-close + focus trapping + focus restoration"
  );
});

test("the native ticker sheet wires useFocusTrap to its own ref, armed only for the native dialog while open", () => {
  const hookCallMatch = src.match(/useFocusTrap\((\w+),\s*\{([^}]*)\}\)/);
  assert.ok(
    hookCallMatch,
    "expected a useFocusTrap(<ref>, { ... }) call wiring the native ticker sheet's focus trap"
  );
  const [, refArg, optionsBody] = hookCallMatch!;

  assert.match(
    optionsBody,
    /active:\s*nativeShell\s*&&\s*open\b/,
    "the trap must only be armed while the NATIVE dialog is actually open — the non-native " +
      "dropdown makes no role=\"dialog\"/aria-modal claim, so it must not be trapped"
  );
  assert.match(
    optionsBody,
    /onEscape:\s*closeNativeSheet\b/,
    "Escape must close the sheet via the same closeNativeSheet() the backdrop/pick handlers use"
  );
  assert.match(
    optionsBody,
    /lockScroll:\s*false/,
    "the sheet already scroll-locks itself via the document-level \"nav-locked\" class; a second " +
      "independent body-overflow lock from the hook would fight it on close"
  );

  // The same ref the hook traps must be the ref on the actual dialog-role DOM node.
  const refOnDialogPattern = new RegExp(
    `ref=\\{${refArg}\\}[\\s\\S]{0,120}className="gex-ticker-native-sheet"[\\s\\S]{0,200}role="dialog"`
  );
  assert.match(
    src,
    refOnDialogPattern,
    `expected the "${refArg}" ref passed to useFocusTrap to be attached to the role="dialog" ` +
      "native sheet itself, not some unrelated node"
  );
});

test("the native sheet's dialog panel carries tabIndex={-1} so the trap has somewhere to land", () => {
  assert.match(
    src,
    /className="gex-ticker-native-sheet"[\s\S]{0,260}tabIndex=\{-1\}/,
    'expected the role="dialog" panel to be focusable via tabIndex={-1}, matching the ' +
      "HelixCommandBar/VectorBoardFiltersDrawer convention for a container useFocusTrap targets"
  );
});

test("the native sheet's backdrop is a non-focusable aria-hidden scrim, not a Tab-reachable button", () => {
  const sheetBlock = src.match(/const nativeSheet =[\s\S]*?\) : null;/);
  assert.ok(sheetBlock, "expected to find the nativeSheet JSX block");
  const block = sheetBlock![0];

  assert.match(
    block,
    /aria-hidden="true"\s*\n\s*className="gex-ticker-native-sheet-backdrop"/,
    'expected the backdrop to be an aria-hidden div (Modal.tsx\'s own scrim convention) — a ' +
      "focusable <button> here sits first in DOM order, ahead of the search input, which would " +
      "steal useFocusTrap's initial auto-focus away from the search box on open"
  );
  assert.doesNotMatch(
    block,
    /<button[\s\S]{0,40}className="gex-ticker-native-sheet-backdrop"/,
    "the backdrop must not be a <button> — it would be the first focusable node in the dialog, " +
      "ahead of the search input, breaking the trap's initial-focus behavior"
  );
});
