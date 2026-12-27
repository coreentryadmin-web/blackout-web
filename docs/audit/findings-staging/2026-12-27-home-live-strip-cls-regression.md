> **kind:** FINDING

# Homepage live desk strip causes a real CLS regression on mobile (0.17-0.28, NEEDS-IMPROVEMENT/POOR) — self-heal fetch swaps chip count a few seconds after first paint

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P1 (correctness/perf — fails Core Web Vitals on mobile, the same metric class #2453 shipped a dedicated fix and standing audit tooling for) |

## Root cause

`HomeLiveDeskStrip.tsx` (the thin "live desk snapshot" row under the hero) and `usePublicGex.ts`
(the shared gamma-snapshot self-heal hook it uses) are each individually correct and each
individually documented — but composed together they produce a structural DOM swap a few seconds
after first paint:

1. The homepage route is `revalidate = 3600` (ISR) and edge-cached 7200s, so the server-seeded
   `gamma` prop can be stale or empty for anonymous visitors.
2. `usePublicGex` immediately re-fetches `/api/public/gex-snapshot` on mount (added in #3368 to
   fix a *different* bug — a stale seed staying wrong for up to 3 hours with nothing correcting
   it client-side).
3. Before that fetch resolves, `HomeLiveDeskStrip` rendered a single short chip ("GEX snapshot
   initializing"). After it resolves with real data, it renders up to six chips (ticker+spot,
   posture, flip, call wall, put wall, freshness, optionally "CACHED READ"). The sibling
   `HeroGammaLadder.tsx` (new today, #8125) has the same shape: a one-line "warming up" message
   collapses into a 4-row ladder once data arrives.

Going from ~1 chip to ~6 chips changes the row's width; on mobile (430px) that changes how many
chips wrap onto additional lines, and the row's height changes correspondingly. Both the
`<aside class="hgl">` (hero) and the `<div class="home-live-strip">` row are mid-page, well after
first paint, so this reads as the textbook late, asynchronous-content-driven layout shift —
exactly what `scripts/audit/cls-measure.cjs`'s own docstring was written to catch (it deliberately
scrolls the page and uses a buffered `PerformanceObserver` so a shift seconds after load isn't
missed), not a stale-cache measurement artifact.

## Evidence

Live-measured on production (`https://www.blackouttrades.com/`), Cloudflare edge HTML purged
before each measurement:

- **Desktop 1440×900** (3 of 4 runs): CLS **0.065-0.0796** — still under the 0.1 "GOOD" boundary,
  but a clear jump from every prior cycle's measurement that same day (0.0003-0.0009).
- **Mobile 430×932** (3 consecutive runs with the standard `cls-measure.cjs` tool, no custom
  script): CLS **0.1739, 0.2822, 0.1861** — NEEDS-IMPROVEMENT to POOR, i.e. genuinely failing Core
  Web Vitals, not a borderline reading.
- A one-off diagnostic (same tunneled-Chromium harness as `cls-measure.cjs`, extended to capture
  `entry.sources` node/rect detail) pinned the dominant desktop shift to the `<aside class="hgl">`
  element growing from `270.4375px` to `572.4375px` tall ~3.2s after navigation, before any
  scrolling — confirming it's the async-fetch swap, not a scroll-triggered entry animation.

Traced to landing the same day as this finding: `HeroGammaLadder`/the hero-split layout shipped in
**#8125** ("Homepage hero: split layout with live dealer map..."); the live-strip's own self-heal
dates to the older **#3368**, but its render shape changed alongside the hero redesign in the same
window, which is consistent with why this specific regression surfaced today and not earlier.

## Fix

Scoped to `HomeLiveDeskStrip.tsx` (the mobile-failing, more severe case). The fixed chip set
(ticker+spot, posture, flip, call wall, put wall, freshness) is now **always** rendered — each
already null-safe via the existing `fmtLevel`/`postureLabel` helpers, which already show `"—"` for
an unavailable value rather than inventing a number (the same convention this repo uses
everywhere else for absence) — so the strip's DOM shape is identical before and after the
mount-fetch resolves; only the text inside already-existing chip elements updates. The single
"GEX snapshot initializing" placeholder and the `hasGamma` branch that chose between it and the
full chip set are removed entirely. `degraded` ("CACHED READ") stays a genuine, occasional extra
signal — showing or hiding one small chip is a far smaller shift than swapping the whole row.

`HeroGammaLadder.tsx`'s own, smaller (still-"GOOD", under 0.1) desktop shift from the same root
pattern is **not fixed in this PR** — it has a real design constraint this fix doesn't share (its
rows are sorted by value, so a placeholder-shape fix needs to pick a fallback order and accept a
smaller row-reorder shift when real data arrives, which deserves its own scoped look rather than
being bolted onto this PR). Left as a follow-up; noted here so it isn't lost.

## Verification

- New regression test (`HomeLiveDeskStrip.test.ts`): confirmed RED against the pre-fix file
  (asserts no `hasGamma` branch and no single-chip placeholder in the render), then GREEN after
  the fix.
- `npx tsc --noEmit` — clean.
- `npx eslint src/components/landing/HomeLiveDeskStrip.tsx src/components/landing/HomeLiveDeskStrip.test.ts` — clean.
- `npx tsx --experimental-test-module-mocks --test src/components/landing/*.test.ts` — 41/41 pass.
- `npm run build` — in progress at the time of writing; result folded into the PR once complete.
- Live re-measurement after deploy is the real verification this class of fix needs (per the
  standing "a merge is not a verification" discipline) — to be done once this PR ships, the same
  way #2453's fix was confirmed live rather than from the diff.
