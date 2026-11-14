> **kind:** FINDING

# Helix flow table's `role="button"` ticker cell only activated on Enter — Space, the native-button activation key, did nothing

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard user's standard "activate" muscle memory, Space, silently did nothing on a control labeled as a button) |

## Root cause

`HelixFlowTable.tsx`'s ticker cell renders a `<span role="button" tabIndex={0}>` (not a real
`<button>`) when `onTickerClick` is wired, to open ticker detail:

```tsx
onKeyDown={(e) => {
  if (e.key === "Enter") {
    e.stopPropagation();
    onTickerClick?.(flow.ticker);
  }
}}
role={onTickerClick ? "button" : undefined}
tabIndex={onTickerClick ? 0 : undefined}
```

`role="button"` is a promise that the element behaves like a native `<button>`, which activates on
BOTH Enter and Space (WAI-ARIA Authoring Practices' own button pattern). Only Enter was wired. A
keyboard user who presses Space — the equally-valid, arguably more habitual "activate" key for a
button — got nothing.

This file's own sibling control for the identical interaction, `HelixMobileFlowTape.tsx`'s flow
card (same `role="button" tabIndex={0}` pattern, same ticker-detail action), already handles both
keys correctly: `if (e.key === "Enter" || e.key === " ") { e.preventDefault(); ... }`. This file
was the inconsistent one.

## Fix

```tsx
if (e.key === "Enter" || e.key === " ") {
  e.preventDefault();
  e.stopPropagation();
  onTickerClick?.(flow.ticker);
}
```

Added `e.preventDefault()` on Space as well, matching `HelixMobileFlowTape`'s pattern — a real
`<button>` prevents the page from scrolling on Space, and a `role="button"` substitute should too.

## Evidence (RED → GREEN)

New source-level regression test (`HelixFlowTable.test.ts` — this component family has no
DOM-render harness) asserting the `onKeyDown` handler checks for both `"Enter"` and `" "` and
calls `preventDefault()` before activating. Confirmed RED against the pre-fix source (`git show
origin/main:<path>` swapped in): 2/2 fail. Confirmed GREEN against the fix: 2/2 pass.
`npx tsc --noEmit`: clean.

## Blast radius

Contained to this one `<span>` in `HelixFlowTable.tsx`. The watchlist-star `<button>` beside it was
already a real `<button>` (native Enter/Space handling, untouched). No other file reuses this
markup.
