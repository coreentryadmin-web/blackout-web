import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/**
 * Guards against dependency/build directories being committed.
 *
 * This is not hypothetical housekeeping. A self-referential `node_modules -> node_modules`
 * symlink was committed to main in #1906 and sat there undetected: `.gitignore` listed
 * `node_modules/` WITH a trailing slash, which matches a directory only, so a symlink of the same
 * name was never ignored and `git add` took it happily. Nothing downstream caught it either —
 * `.dockerignore` excludes node_modules from the build context (so production images kept
 * building), and `npm ci` unlinks whatever is there before installing (so CI stayed green).
 *
 * The damage only shows up on a developer machine: a fresh clone lands an ELOOP symlink, and any
 * `git checkout`/`git reset --hard` mid-session silently replaces a working install with it —
 * every subsequent node/npx invocation then fails with a bare non-zero exit and no message.
 */

function tracked(): string[] {
  return execFileSync("git", ["ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\n")
    .filter(Boolean);
}

const FORBIDDEN = ["node_modules", ".next", "out", "build"];

test("no dependency or build directory is tracked in git", () => {
  const bad = tracked().filter((p) => {
    const segments = p.split("/");
    return segments.some((s) => FORBIDDEN.includes(s));
  });
  assert.deepEqual(
    bad,
    [],
    `these paths must never be committed:\n  ${bad.join("\n  ")}`
  );
});

test("data-correctness cron's markdown scorecard is never tracked in git", () => {
  // docs/auto/data-correctness-<date>.md is best-effort local convenience output (the durable
  // record is logCronRun's structured payload, per docs/DATA_CORRECTNESS.md). Tracking it meant
  // a recurring no-op "chore: commit stray placeholder" PR every time a sandbox session's local
  // run happened to produce one (#3087, #3113, #3132) — see .gitignore for the full writeup.
  const bad = tracked().filter((p) => /^docs\/auto\/data-correctness-.*\.md$/.test(p));
  assert.deepEqual(
    bad,
    [],
    `these must stay gitignored, not committed:\n  ${bad.join("\n  ")}`
  );
});

/**
 * Guards against a redaction placeholder getting committed as a real config default.
 *
 * scripts/audit/zerodte-session-replay.mjs shipped, from its very first commit (#3419), with
 * `process.env.POLYGON_API_BASE = "[REDACTED]"` — a literal 12-character placeholder string,
 * not a URL. Confirmed byte-for-byte via `git show <sha>:<path> | sha256sum`, not a display
 * artifact: whatever wrote the self-default guard had its own view of the real URL redacted
 * (the same thing happens to anyone reading this file in a sandboxed session) and copied the
 * placeholder text verbatim instead of substituting the real value. The guard looked correct
 * (checks for a missing/malformed env var, assigns a fallback) but the fallback was itself
 * invalid, so `api-tracked-fetch.ts`'s host allowlist rejected every request with "refusing to
 * fetch disallowed host" — an error that reads like a security block, not a broken default, so
 * this went unnoticed until `npm run replay:0dte-session` was actually run for the first time.
 *
 * This scans every script using the same self-default pattern (~35 as of this writing) and
 * asserts the assigned literal always parses as an http(s) URL — catches this exact class of
 * bug in any script, present or future, not just the one instance that shipped broken.
 */
test("no scripts/audit/*.mjs POLYGON_API_BASE self-default is a non-URL placeholder", () => {
  const files = tracked().filter((p) => p.startsWith("scripts/audit/") && p.endsWith(".mjs"));
  const bad: string[] = [];
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    const assignments = content.matchAll(/process\.env\.POLYGON_API_BASE\s*=\s*"([^"]*)"/g);
    for (const m of assignments) {
      if (!/^https?:\/\//.test(m[1] ?? "")) {
        bad.push(`${file}: assigns "${m[1]}" (not an http(s) URL)`);
      }
    }
  }
  assert.deepEqual(bad, [], `these self-defaults are broken:\n  ${bad.join("\n  ")}`);
});

/**
 * Guards against these modules being reintroduced dead.
 *
 * All shipped between #684 ("modular monolith feature folders") and #1210, and were never
 * imported by anything else in the repo — no component, no route, no barrel re-export, no test.
 * Confirmed by grepping the whole tree for each file's basename and every symbol it exports; each
 * hit was the file's own declaration (or, for the three "superseded" ones below, a prose comment
 * in the file that replaced it, explaining why it isn't used — never an actual import).
 *
 * Two are simply unfinished: `useSpxDayPerformance` computes a "today's SPX win rate" stat off
 * the live `/api/market/spx/outcomes` route but was never wired into a card, and
 * `spx-sniper-backdrops.ts` names ONE of four shipped `/spx-sniper/*.webp` hero images and emits
 * `spx-sniper-tint-*` CSS classes that are defined nowhere — even wired up today it would render
 * unstyled. `spx-session-phase.ts`'s doc comment claims it feeds "commentary + BIE composers",
 * neither of which calls it.
 *
 * The other three were SUPERSEDED, not abandoned:
 *  - `ThermalFreshnessBar` — `ThermalTripleDesk.tsx` grew its own inline
 *    `ThermalMatrixFreshnessChip`, a strict subset (Matrix chip only) of what this showed (Matrix
 *    + overlays + cross-val + wall-scope label); nothing pointed back at the fuller original.
 *  - `LandingBackdrop` — replaced by `StaticLandingBackdrop.tsx` (same idea, no framer-motion
 *    loops); `PricingBackdrop.tsx`'s own doc comment names it only to contrast itself against it.
 *  - `LearnPageShell` — `/learn`'s layout explicitly "drops the inner LearnPageShell/PageShell"
 *    per its own comment, to avoid a duplicate `<main id="main">` once `/learn` moved under the
 *    marketing group's shell.
 *  - `ThermalCompareStrip` — removed 2026-10-12. Orphaned since commit `230726ee0` (2026-07-28,
 *    "feat(thermal): SPY|SPX|QQQ triple desk"), which deleted its only render call site in
 *    `GexHeatmap.tsx` in favor of `ThermalTripleDesk`, but never deleted the component file
 *    itself. Went unnoticed for 2.5+ months — FINDINGS.md has at least five entries (2026-08-13,
 *    2026-08-14, 2026-09-05 x2, 2026-10-06) describing real fixes shipped INTO this already-dead
 *    file, none of which could ever render. `thermalCompareStripLabel` (`thermal-desk-state.ts`)
 *    was this component's only caller and is removed with it, for the same reason.
 *
 * Three more removed 2026-11-14 (round 586, dead-code sweep), the same shape again:
 *  - `HorizonLaneBoard.tsx` (nighthawk) — already flagged dead in FINDINGS 2026-08-04 ("zero
 *    importers... not rendered anywhere") when a display bug in it was fixed defensively rather
 *    than deleted, "so the dead component can never regress ... if it's ever wired up later."
 *    Nothing ever wired it up in the three months since.
 *  - `LargoShareRow.tsx` — zero references anywhere in the repo (no JSX, no test, no doc, no
 *    comment); its two backing `lib/api.ts` calls (`shareLargoToDiscord`/`draftLargoXPost`) have
 *    no other caller either but were left in place (a separate, larger decision).
 *  - `BangerBoard.tsx` (+ its own `BangerBoard.test.ts`) — orphaned since the 2026-09-04 "Swing
 *    Command unification" folded the standalone Bangers tab into the Swings view
 *    (`nighthawk-view.ts`'s `NightHawkView` no longer has a `BANGER` value), with banger-origin
 *    plays now rendering through the unified command-deck instead. Exactly the
 *    `ThermalCompareStrip` pattern above: two commits AFTER the unification (#7744, #7955) still
 *    polished display bugs in it believing it was the live "Bangers tab."
 *
 * `src/components/ScrollProgressBar.tsx` is the SAME kind of zero-importer orphan and was found in
 * this same sweep, but is deliberately NOT on this list and was NOT removed — FINDINGS.md
 * (2026-08-30, "ScrollProgressBar.tsx is a fully-built, never-wired-in component") already flagged
 * it for the landing-page owner to decide wire-in-vs-delete rather than removing it unilaterally,
 * and that decision has not been made yet. Re-flagging, not re-deciding.
 *
 * A file with zero importers is easy to miss forever — nothing fails, nothing lints, `tsc` is
 * silent, and each one predates most of the tests in this repo. This is a narrow allowlist of
 * PATHS, not a live orphan scanner: a generic "grep every file's basename" check would misfire on
 * Next.js `page.tsx`/`route.ts`/`layout.tsx` files, which the framework wires by filesystem
 * convention rather than by import.
 */
test("known-orphaned modules stay removed", () => {
  const removed = [
    "src/features/spx/hooks/useSpxDayPerformance.ts",
    "src/features/spx/lib/spx-sniper-backdrops.ts",
    "src/features/spx/lib/spx-session-phase.ts",
    "src/features/thermal/components/ThermalFreshnessBar.tsx",
    "src/features/thermal/components/ThermalCompareStrip.tsx",
    "src/components/landing/LandingBackdrop.tsx",
    "src/components/learn/LearnPageShell.tsx",
    // src/lib/bie/decompose.ts — removed 2026-09-04; compound detection for Largo stress lives
    // inline in scripts/largo-stress-run.mjs. dynamic-format.ts was restored 2026-09-07 because
    // scripts/largo-stress-shape.mjs still imports applyDynamicFormat (see staging finding).
    "src/lib/bie/decompose.ts",
    // Three more removed 2026-11-14 (round 586, dead-code sweep) — see the comment above.
    "src/features/nighthawk/components/HorizonLaneBoard.tsx",
    "src/features/largo/components/LargoShareRow.tsx",
    "src/features/nighthawk/components/BangerBoard.tsx",
    "src/features/nighthawk/components/BangerBoard.test.ts",
  ];
  const present = tracked().filter((p) => removed.includes(p));
  assert.deepEqual(
    present,
    [],
    `these dead files were removed as unused (see comment above) — do not reintroduce without ` +
      `wiring them into something that imports them:\n  ${present.join("\n  ")}`
  );
});

/**
 * Guards against a raw NUL byte (U+0000) silently landing in a tracked source file.
 *
 * Found live 2026-09-11 in `src/lib/swing/play-brief-intel.ts` (introduced by #4799): a dedup-key
 * template literal — intended as `` `${a.anomaly_type} ${a.detail}` `` with a plain space
 * separator — instead carried a literal `\x00` byte in that exact position. It renders as
 * invisible whitespace in an editor/terminal (this file's own diff and `git blame` both showed
 * what looked like an ordinary space), so nothing about reading the code would ever catch it —
 * the only way to see it was a byte-level scan, which is exactly what this test does. Concretely
 * it broke line-oriented tooling on the file: plain `grep` (no `-a`) reported it as a binary file
 * and silently skipped every future search inside it, and `file` classified it as "data" instead
 * of source. The DEDUP LOGIC itself did not break (V8 strings tolerate an embedded NUL as any
 * other code unit, so Set-based dedup still worked) — the damage was entirely to the file's
 * byte-level cleanliness and to every text tool that assumes source files don't contain control
 * bytes. The exact same pattern (a NUL used as a template-literal join separator) was found
 * independently in `src/lib/zerodte/calibration.ts` in the same sweep — not fixed here (0DTE is a
 * different lane's surface), flagged separately.
 */
test("no tracked source file contains a raw NUL byte", () => {
  const files = tracked().filter((p) => /\.(ts|tsx|mjs|cjs|js|jsx)$/.test(p));
  const bad: string[] = [];
  for (const file of files) {
    let buf: Buffer;
    try {
      buf = readFileSync(file);
    } catch {
      continue; // deleted-but-still-listed in a stale git ls-files cache — not this test's concern
    }
    const idx = buf.indexOf(0);
    if (idx >= 0) bad.push(`${file} (offset ${idx})`);
  }
  assert.deepEqual(
    bad,
    [],
    `these tracked files contain a raw NUL byte — almost certainly an accidental control-character ` +
      `paste where a plain space/character was intended (see this test's doc comment):\n  ${bad.join("\n  ")}`
  );
});

/**
 * Guards against TypeScript-only syntax landing in a `.mjs` file.
 *
 * Found live 2026-09-13: `scripts/audit/thesis-rank-calibration.mjs` (added #2903, 2026-08-25) was
 * written with TypeScript parameter/return type annotations (`row: Record<string, unknown>`),
 * a generic type argument (`new Map<string, {...}>()`), and a type assertion
 * (`{} as Record<string, unknown>`) — none of which are valid in a plain `.mjs` ES module. Its own
 * `package.json` script (`calibration:thesis-rank`) invokes it with bare `node`, which cannot parse
 * any of that; even `node --import tsx` fails identically, because tsx's loader hook transforms by
 * FILE EXTENSION (`.ts`/`.tsx`), not by content, so a `.mjs` file gets no TypeScript transform
 * regardless of what's inside it. The script had been completely unrunnable since the day it was
 * added — nothing in `npm test`/`tsc` covers `scripts/` `.mjs` files, so this went unnoticed for 19
 * days until GitHub's CodeQL scan (which parses every tracked JS/TS file for its own reasons) choked
 * on the same parse error and failed the `main`-branch CodeQL workflow run.
 *
 * `node --check` parses (but does not execute or resolve imports for) a file and exits non-zero on
 * a syntax error — exactly the class of defect this guards, without the flakiness of trying to run
 * each script's real logic (network calls, auth, env vars).
 */
test("every tracked scripts/**/*.mjs file parses as valid plain JavaScript (no leaked TS syntax)", () => {
  const files = tracked().filter((p) => p.startsWith("scripts/") && p.endsWith(".mjs"));
  const bad: string[] = [];
  for (const file of files) {
    try {
      execFileSync("node", ["--check", file], { stdio: "pipe" });
    } catch (err) {
      const stderr = err instanceof Error && "stderr" in err ? String((err as { stderr: unknown }).stderr) : String(err);
      bad.push(`${file}:\n${stderr.split("\n").slice(0, 4).join("\n")}`);
    }
  }
  assert.deepEqual(
    bad,
    [],
    `these scripts/**/*.mjs files fail to parse as plain JavaScript — likely TypeScript syntax ` +
      `leaked into a .mjs file (see this test's doc comment):\n\n${bad.join("\n\n")}`
  );
});

test("gitignore entries for node_modules have no trailing slash", () => {
  // A trailing slash restricts the pattern to directories, leaving a same-named symlink or file
  // un-ignored. Every node_modules rule must match regardless of file type.
  const ignore = readFileSync(".gitignore", "utf8");
  const lines = ignore.split("\n").map((l) => l.trim());
  for (const line of lines) {
    if (line.startsWith("#") || !line.includes("node_modules")) continue;
    assert.ok(
      !line.endsWith("/"),
      `.gitignore rule "${line}" ends in "/" and so ignores only a directory — drop the slash`
    );
  }
});
