import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { countActiveHelixFilters } from "./HelixCommandBar";

const SRC = readFileSync(
  join(process.cwd(), "src/features/helix/components/HelixCommandBar.tsx"),
  "utf8"
);

const BASE = {
  minPremium: 200_000,
  typeFilter: "ALL" as const,
  whalesOnly: false,
  dteFilter: "all" as const,
  indicesOnly: false,
  watchlistOnly: false,
  watchlistCount: 0,
  tickerFilter: "",
};

// Root cause (2026-08-02 Helix audit, Tier 1 item #7): the desktop filter bar rendered
// as-is on mobile web with no responsive fallback, forcing a cramped/scrolling layout.
// The fix collapses it into a mobile bottom sheet behind a "Filters · N" trigger — this
// pins the active-count math that drives that label.
test("countActiveHelixFilters: all-default filters count as zero", () => {
  assert.equal(countActiveHelixFilters(BASE), 0);
});

test("countActiveHelixFilters: counts each non-default filter independently", () => {
  assert.equal(countActiveHelixFilters({ ...BASE, minPremium: 1_000_000 }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, typeFilter: "CALL" }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, whalesOnly: true }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, dteFilter: "0dte" }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, indicesOnly: true }), 1);
  // CHANGED 2026-08-23, deliberately: this line used to read `{ ...BASE, watchlistOnly: true }`
  // and expect 1 — i.e. it asserted the defect. `applyTapeFilters` skips the watchlist filter on
  // an empty list, so the flag alone narrows nothing, and counting it told the member they had
  // filtered something when the tape was unfiltered. The count now needs the list too.
  assert.equal(countActiveHelixFilters({ ...BASE, watchlistOnly: true, watchlistCount: 3 }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, tickerFilter: "SPX" }), 1);
});

test("countActiveHelixFilters: sums multiple simultaneous non-default filters", () => {
  assert.equal(
    countActiveHelixFilters({
      ...BASE,
      minPremium: 1_000_000,
      whalesOnly: true,
      tickerFilter: "SPX",
    }),
    3
  );
});

test("countActiveHelixFilters: counts direction and opening filters", () => {
  assert.equal(countActiveHelixFilters({ ...BASE, directionFilter: "bullish" }), 1);
  assert.equal(countActiveHelixFilters({ ...BASE, openingOnly: true }), 1);
});

test("countActiveHelixFilters: an INERT watchlist filter counts as zero", () => {
  // The flag is on and the chip renders lit, but the list is empty so nothing is filtered. This
  // is the state the old assertion above blessed.
  assert.equal(countActiveHelixFilters({ ...BASE, watchlistOnly: true, watchlistCount: 0 }), 0);
});

test("countActiveHelixFilters: starred tickers alone are not a filter", () => {
  // A member can star names without switching the filter on; that must not read as filtering.
  assert.equal(countActiveHelixFilters({ ...BASE, watchlistCount: 9 }), 0);
});

// BUG THIS GUARDS (2026-11-14 a11y sweep): the mobile "Tape filters" bottom sheet renders
// `role="dialog" aria-modal="true"` — telling assistive tech focus is trapped inside it —
// but had NO focus trap, NO Escape-to-close, and NO focus restoration: Tab walked straight
// past it into the rest of the page and Escape did nothing. Every other hand-rolled dialog/
// sheet in the codebase (Modal/Drawer, Nav's mobile sheet, AdminApiEventDetail,
// VectorAlertsBell) wires the shared `useFocusTrap` hook for exactly this; this sheet was the
// one dialog-labeled surface that skipped it. These assertions are source-level (this
// component has no DOM-rendering test infra — same idiom as Modal.test.ts) and pin the wiring
// that makes the aria-modal claim actually true, not just present.
test("HelixCommandBar imports the shared useFocusTrap hook used by every other hand-rolled dialog", () => {
  assert.match(
    SRC,
    /import\s*\{\s*useFocusTrap\s*\}\s*from\s*["']@\/components\/ui\/useFocusTrap["']/,
    "expected HelixCommandBar.tsx to import useFocusTrap, the hook every other dialog/sheet " +
      "in this codebase (Modal, Nav, AdminApiEventDetail, VectorAlertsBell) uses for " +
      "Esc-to-close + focus trapping + focus restoration"
  );
});

test("the mobile filter sheet wires useFocusTrap to its own ref, armed only while open, with an Escape handler that closes it", () => {
  const hookCallMatch = SRC.match(/useFocusTrap\((\w+),\s*\{([^}]*)\}\)/);
  assert.ok(
    hookCallMatch,
    "expected a useFocusTrap(<ref>, { ... }) call wiring the mobile sheet's focus trap"
  );
  const [, refArg, optionsBody] = hookCallMatch!;

  assert.match(
    optionsBody,
    /active:\s*mobileSheetOpen\b/,
    "the trap must only be armed while the sheet is actually open — otherwise it either " +
      "traps focus on the page before the sheet exists, or never arms at all"
  );
  assert.match(
    optionsBody,
    /onEscape:\s*\(\)\s*=>\s*setMobileSheetOpen\(false\)/,
    "Escape must close the sheet — every sibling dialog in this codebase closes on Escape, " +
      "and a dialog-labeled surface that swallows Escape is a real regression, not a nitpick"
  );

  // The same ref the hook traps must be the ref on the actual dialog-role DOM node — otherwise
  // the trap is wired to nothing the user can ever reach.
  const refOnDialogPattern = new RegExp(
    `ref=\\{${refArg}\\}[\\s\\S]{0,400}role=\\{mobileSheetOpen \\? "dialog" : undefined\\}`
  );
  assert.match(
    SRC,
    refOnDialogPattern,
    `expected the "${refArg}" ref passed to useFocusTrap to be attached to the role="dialog" ` +
      "sheet panel itself, not some unrelated node"
  );
});
