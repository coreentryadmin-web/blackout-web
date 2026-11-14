> **kind:** FINDING

# iOS app shell's "command deck" sheet (`IosNativeMenu`) claimed `role="dialog" aria-modal="true"` with no actual focus trap

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard-only/switch-control/screen-reader user could not use the main iOS-shell navigation menu as a modal, despite it claiming to be one) |

## Root cause

`src/components/ios/IosNativeMenu.tsx` is the command-deck sheet opened from the iOS app shell's
header (`IosAppChrome.tsx` renders it, toggled by `menuOpen`/`setMenuOpen`). It renders:

```tsx
<motion.div role="dialog" aria-modal="true" aria-label="Command deck" className="ios-native-menu-sheet outline-none" ...>
```

`aria-modal="true"` is an explicit promise to assistive tech that focus is contained inside the
element while open. Nothing enforced that promise:

- No `Tab`/`Shift+Tab` trap existed anywhere in the file (confirmed by grep — zero matches for
  `"Tab"` or `useFocusTrap`/`focusTrap` before this fix). A keyboard user could Tab straight out
  of the open command deck into the rest of the app shell behind it.
- The only mechanism in the file was a bare `window.addEventListener("keydown", ...)` checking
  for `"Escape"` — functional for Escape, but with no accompanying focus-trap and no focus
  restoration to the trigger element on close.
- No focus was ever moved INTO the panel on open — a keyboard user who opened the menu via the
  header trigger stayed focused on that trigger, with the actual dialog contents unreachable by
  Tab until they happened to tab past everything else on the page first.

Every other dialog-labeled surface already fixed in this a11y sweep (`Modal`/`Drawer`,
`HelixCommandBar`'s mobile sheet, `VectorBoardFiltersDrawer`, `VectorAlertsBell`, the GEX heatmap's
native ticker sheet — see the companion PR from the same sweep) wires the shared `useFocusTrap`
hook (`src/components/ui/useFocusTrap.ts`) for exactly this. This command deck — the primary
navigation surface for the entire iOS app shell — was the one that had skipped it.

## Fix

```tsx
useFocusTrap(panelRef, { active: open, onEscape: onClose, lockScroll: false });
```

- `active: open` — armed only while the sheet is actually open.
- `onEscape: onClose` — the same close handler the scrim/tool-link clicks already use. The
  hook's capturing document-level `keydown` listener intercepts Escape (and calls
  `stopPropagation()`) before the existing bubble-phase `window` listener can also fire, so
  there is no double-close; the pre-existing listener is left in place untouched (harmless,
  effectively superseded while the trap is active) to keep the diff minimal.
- `lockScroll: false` — `IosAppChrome` (the only caller) already toggles a document-level
  `"nav-locked"` class while `menuOpen` is true; a second, independent `body.style.overflow` lock
  from the hook would fight that one on close.
- `ref={panelRef}` attached to the `role="dialog"` `motion.div` itself (not the scrim, which is a
  separate sibling `motion.button`, not a descendant — so unlike the GEX heatmap sibling fix in
  this sweep, there is no backdrop-steals-initial-focus landmine here; the scrim sits outside the
  trap's focusable-element query entirely).
- Added `tabIndex={-1}` to the dialog panel, matching the `Modal`/`HelixCommandBar`/
  `VectorBoardFiltersDrawer` convention for the container a `useFocusTrap` call targets.

## Evidence (RED → GREEN)

New regression test `src/components/ios/IosNativeMenu.test.ts` (source-assertion style — this
component family has no DOM-rendering test harness, same precedent as
`HelixCommandBar.test.ts`/`VectorBoardFiltersDrawer.test.ts`):

- RED (pre-fix, via `git stash` on just the `.tsx` file): 3/3 new tests fail — no `useFocusTrap`
  import, no hook call, no `tabIndex={-1}`.
- GREEN (post-fix): 3/3 pass.

Ran on Node 20 (`/opt/node20/bin/node`) via
`node --import tsx --experimental-test-module-mocks --test src/components/ios/IosNativeMenu.test.ts`.
`npx tsc --noEmit`: clean. `npx eslint` on the changed files: 0 errors, 0 warnings.

## Blast radius

Scoped entirely to `IosNativeMenu.tsx`'s own dialog panel. Its only caller, `IosAppChrome.tsx`,
is unchanged — the component's public `{ open, onClose, lockedTools, showAdmin }` props and
behavior are identical except for the newly-enforced focus containment. No other file imports
`IosNativeMenu`'s internals. Not touched: trading/data logic, any other dialog already fixed
earlier in this sweep (`HelixCommandBar.tsx`, `VectorBoardFiltersDrawer.tsx`, `HelixFlowTable.tsx`,
the GEX heatmap native ticker sheet).

## Files

- `src/components/ios/IosNativeMenu.tsx` — `useFocusTrap` import + wiring, `panelRef`,
  `tabIndex={-1}` on the dialog panel
- `src/components/ios/IosNativeMenu.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-ios-native-menu-no-focus-trap.md` — this file
