> **kind:** FINDING

# Night Hawk's `VectorBoardFiltersDrawer` popover has no focus trap or focus restoration — the one sibling of `VectorAlertsBell` that skipped the shared hook

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — Tab escapes the open panel into background board content, and closing it never returns focus to the trigger) |

## Root cause

`VectorBoardFiltersDrawer.tsx` (the Night Hawk board's "Filters" trigger + anchored panel) is the
exact same shape as `VectorAlertsBell.tsx` — a `role="dialog"` popover anchored to a trigger
button, dismissed by clicking outside or pressing Escape. `VectorAlertsBell`'s own comment calls
out this precedent explicitly: *"Follows the click-outside pattern already used by `Select`
... and the shared `useFocusTrap` hook ... used by every hand-rolled dialog in this repo."*

`VectorBoardFiltersDrawer` did not follow it. Its only keyboard handling was a bare
`document.addEventListener("keydown", (e) => { if (e.key === "Escape") onOpenChange(false); })` —
no focus trap (Tab could walk straight out of the open panel into the board behind it), and no
focus restoration (closing the panel, by Escape or by clicking a filter chip, left focus wherever
it happened to land instead of back on the "Filters" trigger button).

## Fix

Replaced the ad-hoc Escape listener with the same `useFocusTrap` hook
(`src/components/ui/useFocusTrap.ts`) `VectorAlertsBell` already uses, with the identical
`lockScroll: false` (a small anchored panel, not a full-page modal):

```tsx
useFocusTrap(panelRef, {
  active: open,
  onEscape: () => onOpenChange(false),
  lockScroll: false,
});
```

Kept the existing click-outside-to-close `mousedown` listener unchanged (same pattern as
`Select.tsx`'s dropdown). Added `ref={panelRef}` and `tabIndex={-1}` to the dialog panel itself so
the trap has both a container to trap within and a landing spot when the panel has no focusable
children yet.

## Evidence (RED → GREEN)

Source-level regression test (`VectorBoardFiltersDrawer.test.ts`, new file — this component family
has no DOM-render harness, same precedent as `VectorAlertsBell.test.ts`): asserts the shared hook
is imported and wired with `active: open` / `onEscape: () => onOpenChange(false)` /
`lockScroll: false`, that the trapped ref sits on the actual `role="dialog"` panel with
`tabIndex={-1}`, and that the old ad-hoc `addEventListener("keydown"` call is gone.

Confirmed RED against the pre-fix source (`git show origin/main:<path>` swapped in): 4/4 fail.
Confirmed GREEN against the fix: 4/4 pass. `npx tsc --noEmit`: clean.

## Blast radius

Contained to `VectorBoardFiltersDrawer.tsx`. No other component imports this file's markup. The
`mousedown` click-outside behavior, the trigger button, and every filter-chip `onClick` are
byte-identical to before — only the Escape/focus-trap mechanism changed. Also removed an unused
`useState` import that predated this fix (never referenced in the component body).
