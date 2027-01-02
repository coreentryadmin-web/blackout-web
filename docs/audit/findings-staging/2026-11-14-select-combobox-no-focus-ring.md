> **kind:** FINDING

# Shared `ui/Select` combobox trigger reset the focus outline with no replacement

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard user tabbing to this combobox trigger got zero visual indication of focus) |

## Root cause

`src/components/ui/Select.tsx`'s combobox trigger `<button role="combobox">` carried
`"focus-visible:outline-none"` in its class list with no replacement anywhere in the component:

```tsx
className={clsx(
  "flex w-full items-center justify-between gap-2.5 rounded-xl border bg-void/70 px-3.5 py-3 text-sm text-white",
  "transition-[border-color,box-shadow] duration-base ease-snap",
  "focus-visible:outline-none",
  open
    ? "border-bull/55 shadow-[0_0_0_3px_rgba(0,230,118,0.14)]"
    : "border-white/15 hover:border-white/25",
  "disabled:cursor-not-allowed disabled:opacity-45"
)}
```

The `open`-state border/shadow only reacts to the menu being open, not to keyboard focus — a
closed trigger that has keyboard focus (e.g. a user tabbing past it without opening it, or
tabbing back to it after closing the menu) renders identically to an unfocused one. The
component's own caller-facing `className` prop is applied to the OUTER wrapper `<div>` (line
110: `<div className={clsx("flex min-w-[220px] flex-col gap-1.5", className)}>`), never to the
trigger `<button>` itself, so a consuming page cannot patch this in from outside — the fix had to
live inside the component.

This is a straightforward instance of the `outline-none`-reset-with-no-`focus-visible`-
replacement bug class this sweep targeted, and it directly contradicts the component's own doc
comment one line above the trigger:

> Accessible dropdown select — glass menu, **emerald focus ring**, keyboard driven
> (↑/↓/Home/End/Enter/Esc), click-outside + Escape close.

The ring the comment promises was never actually added — the component currently has zero live
call sites in the app (only its own `Select.test.tsx` imports it), so this never shipped visibly
broken; it would have shipped broken the first time a caller actually used it.

## Fix

Added the missing `focus-visible:ring` to the trigger's existing `focus-visible:outline-none`,
reusing the exact bull/emerald color family the trigger's own `open` state already uses
(`border-bull/55`, `rgba(0,230,118,0.14)`), rather than inventing a new color or copying the
app-wide `sky-400` ring used by most other buttons in the codebase — this component's own
established visual language (its doc comment + its own `open`-state color) is the better match:

```tsx
"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-bull/55 focus-visible:ring-offset-2 focus-visible:ring-offset-void",
```

`ring-offset-void` matches the convention already used by `Switch.tsx`
(`focus-visible:ring-offset-void`) for the same dark-background ring-offset need.

## Evidence (RED → GREEN)

New regression tests in `src/components/ui/Select.test.tsx` (source-assertion style, matching
this component family's existing precedent — no DOM-render harness needed):

- `Select's combobox trigger resets the default outline AND provides a focus-visible replacement`
- `Select's focus-visible ring reuses the component's own emerald/bull color, not an invented one`

RED (pre-fix, `git stash push -- src/components/ui/Select.tsx`): 2/2 new tests fail ("expected a
focus-visible:ring replacement" / "expected ... bull/emerald color family"), 3/3 pre-existing
tests still pass. GREEN (post-fix, stash popped): 5/5 pass.

Ran on Node 20 (`/opt/node20/bin/node`):
`node --import tsx --experimental-test-module-mocks --test src/components/ui/Select.test.tsx`.
`npx tsc --noEmit`: clean.

## Blast radius

Scoped to `src/components/ui/Select.tsx`'s own trigger `<button>`. No other file renders this
trigger's internals; the component has no live call sites in the app today (confirmed via
repo-wide grep for `<Select` / the `@/components/ui` barrel import), so no page's rendered output
changes — this fixes the shared primitive before its first real caller inherits the gap. No
trading/decision logic touched.

## Files

- `src/components/ui/Select.tsx` — added the missing focus-visible ring
- `src/components/ui/Select.test.tsx` — two new regression tests
- `docs/audit/findings-staging/2026-11-14-select-combobox-no-focus-ring.md` — this file
