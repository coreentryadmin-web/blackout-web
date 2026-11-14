> **kind:** FINDING

# GEX heatmap's iOS native ticker-search sheet claimed `role="dialog" aria-modal="true"` with no actual focus trap

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard-only/switch-control/screen-reader user could not use the ticker picker as a modal, despite it claiming to be one) |

## Root cause

`src/features/thermal/components/GexHeatmap.tsx`'s `TickerSwitcher` renders a mobile/iOS
native-shell ticker search as a bottom sheet (`nativeSheet`), marked:

```tsx
<div ref={menuRef} className="gex-ticker-native-sheet" role="dialog" aria-modal="true" aria-label="Select ticker">
```

`aria-modal="true"` is an explicit promise to assistive tech that focus is contained inside the
element while it is open. Nothing in the component enforced that promise:

- No `Tab`/`Shift+Tab` trap existed anywhere in the file (confirmed by grep — zero matches for
  `"Tab"` or `useFocusTrap`/`focusTrap` before this fix). A keyboard user could Tab straight out
  of the open sheet into the heatmap grid rendered behind it.
- The only `Escape` handling lived inside the search `<input>`'s own `onKeyDown`
  (`onSearchKeyDown`), so pressing Escape did nothing once focus had moved off the input — e.g.
  onto one of the ticker option `<button>`s in the list below it.
- The dialog's own backdrop was a real, Tab-reachable `<button aria-label="Close ticker search">`
  that sits FIRST in DOM order inside the dialog — ahead of the search input. This made it a
  live landmine for the correct fix: trapping focus without also fixing this would have the
  trap's own "focus the first focusable node on open" step land on the invisible backdrop button
  instead of the search input, a regression on open.

Every other dialog-labeled surface already fixed in this codebase (`Modal`/`Drawer`,
`HelixCommandBar`'s mobile filter sheet, `VectorBoardFiltersDrawer`, `VectorAlertsBell`) wires the
shared `useFocusTrap` hook (`src/components/ui/useFocusTrap.ts`) for exactly this. This native
ticker sheet was the one dialog-labeled surface in the `role="button"`/modal sweep that had
skipped it.

## Fix

```tsx
useFocusTrap(menuRef, {
  active: nativeShell && open,
  onEscape: closeNativeSheet,
  lockScroll: false,
});
```

- `active: nativeShell && open` — armed only for the native dialog; the sibling non-native
  dropdown makes no `role="dialog"`/`aria-modal` claim, so it is intentionally left untrapped.
- `onEscape: closeNativeSheet` — the same close handler the backdrop/pick handlers already use.
  The hook's capturing document-level `keydown` listener intercepts Escape before it can reach
  the search input's own handler (`stopPropagation`), so there is no double-close.
- `lockScroll: false` — the sheet already manages its own scroll lock via a separate effect that
  toggles the `"nav-locked"` class on `document.documentElement`; a second, independent
  `body.style.overflow` lock from the hook would fight that one on close.
- The backdrop changed from a focusable `<button>` to a non-focusable scrim, matching `Modal.tsx`'s
  own convention exactly (an `aria-hidden` `<div>`, click-to-dismiss, never in the Tab order):

```tsx
<div aria-hidden="true" className="gex-ticker-native-sheet-backdrop" onClick={closeNativeSheet} />
```

  This removes it from the focusable set so the trap's initial auto-focus lands on the search
  input (the real first focusable node), exactly matching the pre-existing manual
  `requestAnimationFrame(() => inputRef.current?.focus())` in `openMenu()` — no change in
  behavior for that path, just no longer racing an invisible button for the same outcome.
  `.gex-ticker-native-sheet-backdrop`'s CSS (`src/app/ios-native-pages.css`) already sets
  `position/inset/border/background` explicitly, so the element swap is visually identical.
- Added `tabIndex={-1}` to the dialog panel itself, matching the `HelixCommandBar`/
  `VectorBoardFiltersDrawer` convention for the container a `useFocusTrap` call targets (somewhere
  for focus to land if the container were ever empty).

## Evidence (RED → GREEN)

New regression test `src/features/thermal/components/GexHeatmap-ticker-sheet-focus-trap.test.ts`
(source-assertion style — this component family has no DOM-rendering test harness, same
precedent as `HelixCommandBar.test.ts`/`VectorBoardFiltersDrawer.test.ts`):

- RED (pre-fix, via `git stash` on just the `.tsx` file): 4/4 new tests fail — no `useFocusTrap`
  import, no hook call, no `tabIndex={-1}`, backdrop still a `<button>`.
- GREEN (post-fix): 4/4 pass.

Ran on Node 20 (`/opt/node20/bin/node`) via
`node --import tsx --experimental-test-module-mocks --test src/features/thermal/components/GexHeatmap*.test.ts`:
39/39 pass post-fix, no regressions in any sibling `GexHeatmap-*.test.ts` file.
`npx tsc --noEmit`: clean. `npx eslint` on the changed files: 0 errors (3 pre-existing,
unrelated `react-hooks/exhaustive-deps` warnings elsewhere in the same file, untouched by this
change).

## Blast radius

Scoped entirely to `TickerSwitcher`'s native-shell ticker picker inside `GexHeatmap.tsx` — the
one `<button role="button">`-free, `role="dialog"` surface in this file. The sibling non-native
dropdown (`dropdown` variable, same component) is untouched: it makes no modal claim, so it needs
no trap. No other file imports or renders `TickerSwitcher`'s internals directly. Not touched:
trading/data logic, the heatmap's own matrix/levels computation, any other dialog already fixed
earlier this sweep (`HelixCommandBar.tsx`, `VectorBoardFiltersDrawer.tsx`, `HelixFlowTable.tsx`).

## Files

- `src/features/thermal/components/GexHeatmap.tsx` — `useFocusTrap` import + wiring, backdrop
  button → div, `tabIndex={-1}` on the dialog panel
- `src/features/thermal/components/GexHeatmap-ticker-sheet-focus-trap.test.ts` — new regression
  test
- `docs/audit/findings-staging/2026-11-14-gex-ticker-sheet-no-focus-trap.md` — this file
