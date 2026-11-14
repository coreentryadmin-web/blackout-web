> **kind:** FINDING

# Helix native-shell ticker search input reset the focus outline with no replacement

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (accessibility — a keyboard user tabbing to this real search input got zero visual indication of focus) |

## Root cause

`src/features/helix/components/FlowFeed.tsx`'s iOS native-shell ticker search `<input>` (the
Helix "tape" toolbar's `aria-label="Search ticker"` field) carried `outline-none` in its
className with no `focus-visible:` replacement:

```tsx
<input
  value={tickerFilter}
  onChange={...}
  placeholder="Ticker"
  aria-label="Search ticker"
  maxLength={6}
  className="helix-native-ticker-input font-mono font-bold rounded-lg border bg-[rgba(8,9,14,0.85)] outline-none tracking-widest uppercase border-[rgba(0,230,118,0.35)] text-[#a3e635] placeholder:text-[rgba(0,230,118,0.35)]"
/>
```

Checked every place `.helix-native-ticker-input` is styled — none set a focus state:
`src/app/globals.css` has no rule for this class at all; `ios-native-compact-controls.css` and
`ios-native-organize.css` both only override its sizing (width/min-height/padding/font-size) for
the native-shell layout, never a focus rule. A keyboard user tabbing to this genuinely
interactive, `aria-label`'d search field got zero visual indication of focus.

## Fix

Added a `focus-visible:ring-2` using an arbitrary-value color that reuses this same input's own
border/text color family (`rgba(0,230,118,…)` / `#a3e635`, the emerald-lime the field already
uses for its border and text), rather than inventing a new color:

```tsx
className="helix-native-ticker-input font-mono font-bold rounded-lg border bg-[rgba(8,9,14,0.85)] outline-none focus-visible:ring-2 focus-visible:ring-[rgba(0,230,118,0.6)] tracking-widest uppercase border-[rgba(0,230,118,0.35)] text-[#a3e635] placeholder:text-[rgba(0,230,118,0.35)]"
```

## Evidence (RED → GREEN)

New regression test `src/features/helix/components/FlowFeed-ticker-input-focus-ring.test.ts`
(source-assertion style — no DOM-render harness for this component family, same precedent as
`FlowFeed-cq-contract.test.ts`/`FlowFeed-freshness-badge.test.ts`).

RED (pre-fix, `git stash push -- src/features/helix/components/FlowFeed.tsx`): 2/2 new tests
fail. GREEN (post-fix, stash popped): 2/2 pass. Full `FlowFeed*.test.ts` suite: 21/21 pass, no
regressions.

Ran on Node 20 (`/opt/node20/bin/node`):
`node --import tsx --experimental-test-module-mocks --test src/features/helix/components/FlowFeed*.test.ts`.
`npx tsc --noEmit`: clean.

## Blast radius

Scoped to this one `<input>`'s className in `FlowFeed.tsx`. Pure visual addition (an
otherwise-invisible-until-focused ring), no layout/behavior change, no trading/decision logic
touched.

## Files

- `src/features/helix/components/FlowFeed.tsx` — added the missing focus-visible ring
- `src/features/helix/components/FlowFeed-ticker-input-focus-ring.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-helix-native-ticker-input-no-focus-ring.md` — this file
