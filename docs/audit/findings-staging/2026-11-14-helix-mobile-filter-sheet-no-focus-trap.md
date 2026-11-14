> **kind:** FINDING

# Helix's mobile "Tape filters" sheet claims `aria-modal="true"` but traps nothing — Escape does nothing, confirmed live on production

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P2 (accessibility — a keyboard/AT user cannot dismiss the sheet with Escape, and the `aria-modal` claim actively misleads assistive tech about the page's real behavior) |

## Root cause

`HelixCommandBar.tsx` (the `/flows` desk's filter bar) collapses into a fixed bottom sheet below
640px (`.helix-tape-bar-primary--sheet-open`, a genuine full-width `position: fixed` overlay with
its own backdrop, same shape as `Modal`'s drawer variant). When open, the panel renders:

```tsx
<div
  className={clsx("helix-tape-bar-primary", mobileSheetOpen && "helix-tape-bar-primary--sheet-open")}
  role={mobileSheetOpen ? "dialog" : undefined}
  aria-modal={mobileSheetOpen ? true : undefined}
>
```

`role="dialog" aria-modal="true"` is a promise to assistive tech that focus is trapped inside this
element while it's open. Nothing in the component ever enforced that promise: there was no focus
trap, no Escape handler, and no focus restoration to the trigger button on close. The only keyboard
affordance in the whole file is an unrelated `/`-to-focus-search shortcut.

Every other hand-rolled dialog/sheet in this codebase (`Modal`/`Drawer`, `Nav`'s mobile sheet,
`AdminApiEventDetail`, `VectorAlertsBell`) wires the shared `useFocusTrap` hook
(`src/components/ui/useFocusTrap.ts`) for exactly this — Esc-to-close, Tab-trapping inside the
container, and focus restoration to the opener. This sheet was the one dialog-labeled surface in
the codebase that skipped it, despite claiming the same `aria-modal` contract as the others.

## Evidence

**Live, confirmed on production** (`https://blackouttrades.com/flows`, phone viewport, through a
temp Clerk session + the tunneled-Chromium harness described in `docs/audit/LIVE-UI-CONNECTION.md`
— one-off read-only probe, temp user deleted in a `finally`):

```
Sheet open after click: true
Sheet still open after Escape: true   (BUG)
```

Opening the sheet and pressing Escape leaves it open — exactly the defect this fix addresses,
reproduced against the live, currently-deployed (pre-fix) code.

**RED → GREEN** (source-level regression test — this component family has no DOM-rendering test
harness, same precedent as `Modal.test.ts`/`VectorAlertsBell.test.ts`):
`src/features/helix/components/HelixCommandBar.test.ts` gained two tests asserting (1) the file
imports the shared `useFocusTrap` hook, and (2) it's wired to the sheet's own ref with
`active: mobileSheetOpen` and `onEscape: () => setMobileSheetOpen(false)`. Confirmed RED against
the pre-fix source (2 failures) and GREEN against the fix (8/8 pass). `npx tsc --noEmit`: clean.

## Fix

Added a `mobileSheetRef`, wired `useFocusTrap(mobileSheetRef, { active: mobileSheetOpen, onEscape:
() => setMobileSheetOpen(false) })` (default `lockScroll`/`returnFocus` — appropriate here since
this is a genuine full-screen-overlay sheet, same as `Modal`'s default), and attached
`ref={mobileSheetRef}` + `tabIndex={mobileSheetOpen ? -1 : undefined}` + `aria-label={mobileSheetOpen
? "Tape filters" : undefined}` (there was no accessible name at all previously — only a visual
title) to the dialog-role panel itself. No new pattern invented — this is byte-for-byte the same
hook and wiring shape `VectorAlertsBell` already uses for an anchored popover.

## Blast radius

Contained to `HelixCommandBar.tsx`'s mobile sheet. No other component imports or reuses this
sheet's markup. The desktop inline filter bar (`mobileSheetOpen === false`, i.e. ≥640px) is
unaffected — `role`/`aria-modal`/`aria-label` are all `undefined` in that state exactly as before,
and `tabIndex={undefined}` leaves the bar out of the tab order the same way it always was.
