## 2026-11-14 — [FINDING, P3 Ask Largo / Night Hawk Swings] `GexPositioning.shift_summary` (intraday gamma-migration one-liner) was computed into every swing play-brief but never rendered — the one sibling of the already-fixed VEX/DEX/CHARM dead-wiring gap in the same function that never got the same treatment — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Standing Ask Largo "own this feature" deep-dive mandate — a dedicated dead-wiring sweep agent, independently adversarially verified before being acted on |
| **Scope** | `src/lib/swing/play-brief-intel.ts`'s `gexPostureSection` only; `gex-positioning.ts` (the field's computation) and every other consumer are correct and untouched |

### Summary

`gexPostureSection` (the swing play-brief's "GEX posture" evidence block) already reads
`gex.net_gex`/`net_vex`/`net_dex`/`net_charm` off `ctx.ecosystem.gex_positioning` — the exact fix
shipped 2026-10-14 for a prior dead-wiring finding on this same object (see the still-present
"BUG FIX (2026-10-14...)" comment immediately above the new code in this PR). That object carries
one more field computed unconditionally alongside those four: `shift_summary`, an intraday
gamma-migration one-liner (`gex-positioning.ts:394`, `const shift_summary = hm.shift?.available ?
hm.shift.summary ?? null : null;`). It was loaded into every swing brief's `ctx.ecosystem` with no
extra fetch — same as VEX/DEX/CHARM were — but `gexPostureSection` never surfaced it. It is the one
sibling field on this object that never got the 2026-10-14 treatment.

### Root cause

`gexPostureSection` renders `net_gex`/`net_vex`/`net_dex`/`net_charm` each behind its own `!stale`
null-gated `lines.push(...)`, but had no corresponding line for `gex.shift_summary` at all — not a
suppressed/omitted case, a line that was simply never written.

### Reproduction

A repo-wide grep for `shift_summary` found exactly two real non-test consumers outside
`gex-positioning.ts` itself — `src/lib/bie/spx-desk-intel.ts:119-120` (SPX desk's own diff
narration) and Largo's general ad-hoc tool-calling path (`src/lib/largo/gex-heatmap-for-largo.ts:255`,
`src/lib/largo/largo-live-feed.ts:623-624`, and `tool-defs.ts`'s own tool description, which
explicitly advertises "Plus intraday shift_summary" as a raw passthrough for Largo's ad-hoc tool
calls) — and **zero** hits anywhere under `src/lib/swing/` outside a test fixture
(`src/lib/swing/v2/origins/positioning.test.ts`) that merely stubs the field to `null`. Even
Thermal's own sibling deterministic composer (`formatPositioningBlock`, `thermal-read.ts` — the
exact function the 2026-10-14 VEX/DEX/CHARM fix cites as its parity reference) drops it too: its
`ThermalPositioningSummary`/`compactThermalPositioning` type (`thermal-matrix-summary.ts`) carries
no `shift_summary` field at all. `docs/audit/FINDINGS.md`'s entry for the 2026-09 dealer-posture
narrative fix (`flip_crossings`/`flip_nearest`/`distance_to_nearest_flip_pct`) cites
`shift_summary`'s use in `spx-desk-intel.ts` only as supporting precedent that these
`GexPositioning` fields are real, consumed signals — it never added `shift_summary` itself to any
swing surface, and no later fix picked it up either.

### Fix

Added one more `!stale`-gated, null-safe line to `gexPostureSection`, directly mirroring the
existing VEX/DEX/CHARM pattern immediately above it:

```ts
if (!stale && gex.shift_summary) lines.push(`Intraday gamma shift: ${gex.shift_summary}`);
```

Placed after the `net_charm` line and before the "nearest wall" recomputation, keeping it grouped
with the other GEX/VEX/DEX/CHARM dealer-posture facts rather than the wall/flip/session-change
lines that follow. Gated on `!stale` for the same reason every other field in this block already
is — an intraday gamma-migration read taken off a cold matrix would misrepresent itself as
describing *today's* move.

### Blast radius

Single call site. `gex.shift_summary` is read nowhere else in `src/lib/swing/`, so no other
function needed the same fix. SPX's own narration (`spx-desk-intel.ts`) and Largo's ad-hoc tool
path already surface this field correctly and are untouched — this PR only closes the one gap in
the deterministic swing play-brief composer.

### Evidence

- RED: 3 new regression tests (`gexPostureSection: renders shift_summary when present` / `omits
  shift_summary cleanly when null...` / `shift_summary is suppressed while the matrix is stale...`)
  — the "renders" test failed against the pre-fix source (`not ok` — no `Intraday gamma shift`
  line rendered even with `shift_summary` present and the matrix live).
- GREEN: all 3 pass after the fix; confirmed by temporarily stashing only the implementation change
  and re-running (fails), then restoring it (passes) — not just a before/after glance.
- Full `src/lib/swing/play-brief-intel.test.ts` run (Node 20, `--experimental-test-module-mocks`):
  **376 pass / 0 fail**.
- `npx tsc --noEmit` clean.
