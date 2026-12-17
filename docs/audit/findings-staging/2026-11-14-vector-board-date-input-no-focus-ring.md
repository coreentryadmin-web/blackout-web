> **kind:** FINDING

# Vector board's custom-day date input reset the focus outline with no replacement

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard user tabbing to this real `<input type="date">` got zero visual indication of focus) |

## Root cause

`.vector-board-date-input` (`src/app/globals.css`) styles a genuinely interactive, focusable
native `<input type="date">` — the "Custom day" picker inside
`src/features/nighthawk/components/VectorBoardDatePresetDropdown.tsx`:

```tsx
<input
  type="date"
  className="vector-board-date-input"
  value={activeDate || ""}
  onChange={(e) => { ... }}
  aria-label="Pick custom session day"
/>
```

```css
.vector-board-date-input {
  @apply border-0 bg-transparent font-mono text-[11px] font-semibold text-sky-100 outline-none;
  color-scheme: dark;
}
```

`outline-none` removes the browser default with nothing standing in for it. Its two siblings in
the exact same file region — `.vector-board-search`/`.nh-history-search` — both get a
`:focus-within` border/box-shadow change on their WRAPPING element when their inner `<input>` is
focused; `.vector-board-date-input` has no wrapper rule and no `:focus`/`:focus-visible` rule of
its own, so it was the one input in this panel's family that fell through the established
pattern.

## Fix

Added a `.vector-board-date-input:focus-visible` rule with a box-shadow ring (not a border,
since the element is `border-0` by design), reusing the exact same emerald/teal
`rgba(0, 217, 163, …)` color the sibling `.vector-board-search:focus-within` rule a few lines
below already uses for this same panel's focus state:

```css
.vector-board-date-input:focus-visible {
  box-shadow: 0 0 0 2px rgba(0, 217, 163, 0.45);
  border-radius: 3px;
}
```

## Evidence (RED → GREEN)

New regression tests in
`src/features/nighthawk/components/vector-board-date-input-focus.test.ts` (source-assertion
style against `globals.css`, matching the established precedent in this codebase, e.g.
`helix-tape-empty-state-css.test.ts`).

RED (pre-fix, `git stash push -- src/app/globals.css`): 2/3 new tests fail ("rule not found" /
assertion error), the baseline sanity test (outline-none still present) passes. GREEN (post-fix,
stash popped): 3/3 pass.

Ran on Node 20 (`/opt/node20/bin/node`):
`node --import tsx --experimental-test-module-mocks --test src/features/nighthawk/components/vector-board-date-input-focus.test.ts`.
`npx tsc --noEmit`: clean.

## Blast radius

Scoped to the single `.vector-board-date-input` CSS rule. Its only consumer is
`VectorBoardDatePresetDropdown.tsx`'s "Custom day" input — a pure visual addition (an
otherwise-invisible-until-focused box-shadow), no layout or markup change, no trading/decision
logic touched.

## Files

- `src/app/globals.css` — added `.vector-board-date-input:focus-visible`
- `src/features/nighthawk/components/vector-board-date-input-focus.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-vector-board-date-input-no-focus-ring.md` — this file
