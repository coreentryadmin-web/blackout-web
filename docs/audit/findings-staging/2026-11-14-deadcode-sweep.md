> **kind:** `FINDING`

## Dead-code sweep: three orphaned Night Hawk/Largo UI components deleted — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk (0DTE/Swings), Largo UI |
| **Files** | `src/features/nighthawk/components/HorizonLaneBoard.tsx`, `src/features/nighthawk/components/BangerBoard.tsx` (+ `BangerBoard.test.ts`), `src/features/largo/components/LargoShareRow.tsx` |
| **Severity** | P3 — no live member exposure; codebase-hygiene deletion, not a correctness fix |

### What was checked

A prior round (584) flagged `HorizonLaneBoard.tsx` as never rendered as JSX anywhere in the repo
(only its unrelated type-name twin, the `HorizonLaneBoard` interface in `horizon-board.ts`, is
imported elsewhere) and asked this round to verify and, if genuinely dead, delete rather than fix
its missing-degraded-check bug. Confirmed via `grep -rn "<HorizonLaneBoard"` (zero hits) and a
full-repo grep for any `import` of the component file by path (zero hits outside its own file).
`docs/audit/FINDINGS.md`'s 2026-08-04 entry already independently confirmed this ("zero
importers... not rendered anywhere") when it fixed an INVALIDATED-thesis display bug in it
defensively, "so the dead component can never regress ... if it's ever wired up later." Three
months on, nothing ever wired it up — deleting it now is strictly better than continuing to
defend a render path nobody runs.

A broader sweep then checked every `.tsx` file under `src/features/*/components/` (~190 files)
for a component whose exported name never appears in a JSX `<Name` tag anywhere in the repo,
correcting for two false-positive shapes the naive check initially produced: (1) a component used
only WITHIN its own defining file (e.g. `MeridianCountUp`, `GovPill`) — not dead, just
self-referential; (2) a plain `export const UPPER_CASE = ...` constant matching the same regex as
a component export (e.g. `KIND_THEME`, `HISTORY_WINDOW_OPTIONS`) — not a component at all.

Several genuine-looking "dead" candidates turned out to be **deliberate, already-documented**
retentions, not accidental accumulation, and were left untouched:
- `HawkRecordStrip.tsx` — self-documented "is itself dead code" but has a maintained full test
  suite (`HawkRecordStrip.test.ts`) AND is cross-referenced by `record-honesty-contract.test.ts`
  as a behavioral specification other code is checked against. Deleting it breaks that contract
  test for no correctness gain.
- `src/features/largo/components/LargoDeskMiniPanel.tsx` — `src/lib/largo/mini-panel-orphaned.test.ts`
  explicitly states: *"Deleting the component and the route is a PRODUCT call (they may be staged
  for a re-mount), so this lane flags rather than actions it."* A tripwire test, not a cleanup
  target.
- `ZeroDteBoard.tsx` / `PlaybookBoard.tsx` / `PlayDetailModal.tsx` — self-documented dead
  (`PlaybookBoard.tsx`'s own header: *"this component (and its ZeroDteBoard.tsx sibling) is DEAD
  CODE as of the tab-based [rewrite]"*) but heavily cross-referenced as a canonical-logic
  reference from LIVE files (`src/lib/zerodte/governor.ts`, `src/lib/platform/zerodte-service.ts`,
  `src/lib/zerodte/exit-engine.ts`) and several dedicated contract tests that `readFileSync` their
  source directly. Removing this is a much larger, separate effort (migrating what those live
  files check against) — out of scope for a narrow cleanup round; left for a future round to
  scope deliberately rather than touched incidentally here.
- `VectorChartViewSelect.tsx` / `VectorDailyChart.tsx` / `VectorTechnicalsPanel.tsx` — each has an
  explicit, dated comment in a sibling test (`vector-chart-viewport.test.ts`,
  `vector-ios-native.test.ts`) saying they are "left in place (unused) rather than deleted" by a
  prior product decision. Respected as-is.

### Root cause — three files this sweep DID delete

**1. `HorizonLaneBoard.tsx`** — confirmed dead per the investigation above; no test file existed
for it (so no test needed updating), the only prose referencing it by name is FINDINGS.md's own
historical record of the fix-then-flag decision.

**2. `LargoShareRow.tsx`** — zero references anywhere in the repo: no JSX usage, no test file, no
doc mention, no comment. Its two backing API calls (`shareLargoToDiscord`, `draftLargoXPost`,
`src/lib/api.ts`) have no other caller either (left untouched — deleting a shared `lib/api.ts`
export is a separate, larger decision outside this component-sweep's scope; flagged here for a
future round rather than acted on).

**3. `BangerBoard.tsx` (+ its test file)** — the most interesting find: **still being actively
"fixed" by recent PRs that believed it was live.** `src/features/nighthawk/lib/nighthawk-view.ts`
documents that the 2026-09-04 "Swing Command unification" folded the standalone Bangers tab INTO
the Swings view (`NightHawkView` is now only `"ZERO_DTE" | "SWING" | "LEGACY"` — no `BANGER`
value exists), and banger-origin plays now render through the unified command-deck
(`containers.tsx`/`adapters.ts`'s `isBangerOrigin`/`BANGER_LEDGER_REGIME_LABEL` handling, its own
comment: *"78/81 of the live committed Swing book is Banger-origin"*) — never through the
standalone `BangerBoard.tsx` component, which was never updated to say so and was never removed.
Confirmed via `git log`: two commits since the unification — `#7744` ("Bangers tab dollar-volume
stat...") and `#7955` ("BangerBoard's day-gain/realized-P&L could render '-0%'...", merged the
SAME day as this round) — both titled and reasoned as if the "Bangers tab" were a live member
surface, polishing display bugs in a component that has had zero render path for over two months.
Neither fix was wrong on its own terms (both are real, narrow display-correctness fixes, left
intact in git history), but both were effort spent on dead code because nobody had connected the
`nighthawk-view.ts` unification comment to this file's own stale header ("Mounted 2026-08-04 as
the 'Bangers' tab... functional against /api/market/banger/board, polled every 30s" — never
corrected after 09-04). The `/api/market/banger/board` route itself and its backing data layer
(`fetchBangerBoardRows`, `banger-lane-merge.ts`) are untouched — those still feed the unified
command-deck's banger-origin display; only the standalone, now-unreachable UI component is
removed.

### Evidence

- `HorizonLaneBoard`: `grep -rn "<HorizonLaneBoard" src/` → no matches; `grep -rln
  "HorizonLaneBoard"` outside the type-name twin → only the component's own file.
- `LargoShareRow`: `grep -rln "LargoShareRow" src docs` → only the component's own file (zero
  other hits anywhere, including comments/docs).
- `BangerBoard`: `grep -rn "BangerBoard" src/features/nighthawk/components/NightHawkFeed.tsx
  src/features/nighthawk/command-deck/containers.tsx` → no matches (no mount path);
  `src/features/nighthawk/lib/nighthawk-view.ts`'s own header comment confirms the 2026-09-04
  unification removed the `BANGER` view value; `git log --oneline -- .../BangerBoard.tsx` shows
  two post-unification commits still framing it as "the Bangers tab."

### Fix

Deleted all three component files. `BangerBoard.test.ts` deleted alongside `BangerBoard.tsx`
since it tests only that file's own private helpers (`fmtPct`, `PlayRow`, `DiscoveryRationale`),
none of which are imported anywhere else. `HorizonLaneBoard.tsx` and `LargoShareRow.tsx` had no
test files. Full `npx tsc --noEmit` clean after each deletion; full `npm test` run clean (see PR).

### Blast radius

Three standalone component files + one test file. No barrel export (`src/features/nighthawk/
index.ts`) references any of the three. No other `.tsx`/`.ts` file imports any of them. The
backing `/api/market/banger/board` route and its data-layer callers are untouched and continue to
serve the unified command-deck's banger-origin display.

### Fix rationale

Per this round's explicit instruction: dead code that nobody runs gets deleted outright rather
than kept and defensively patched further — a defensive fix inside code nothing executes has zero
runtime value and only adds to the pile a future sweep has to re-investigate from scratch (as
happened twice here with `#7744`/`#7955` on `BangerBoard.tsx`). Components with an explicit,
dated, product-level "leave this unused" decision recorded in a sibling test were deliberately
left alone — this round's job is removing ACCIDENTAL staleness, not overriding a deliberate one.
