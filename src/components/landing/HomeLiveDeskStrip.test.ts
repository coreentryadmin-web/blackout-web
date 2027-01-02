import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

// 2026-09-02, P1 (user report): the homepage route is `revalidate = 3600` (ISR) AND
// force-cached at the Cloudflare edge for `edge_ttl 7200` for anonymous visitors/crawlers —
// so a single bad SSR moment (a transient upstream stall, e.g. the multi-minute ALB
// tail-latency episodes in FINDINGS 2026-09-02) can bake a "GEX snapshot initializing" seed
// into the cached page for up to ~3 hours. This component used to be a pure server-rendered
// prop with NO client-side hook at all, so nothing ever corrected a bad seed even once a real
// browser loaded the page and ran its JS — unlike its sibling `HomeGammaPromo`, which already
// self-heals via a mount-fetch + 5s poll. Source-text assertions (this file's existing
// convention — no React Testing Library in this repo) rather than a render test.
test("HomeLiveDeskStrip is a client component that self-heals a stale gamma seed on mount", () => {
  const strip = readFileSync(join(root, "src/components/landing/HomeLiveDeskStrip.tsx"), "utf8");
  assert.match(strip, /^"use client";/, "must be a client component to run a mount-fetch/poll effect");
  assert.match(strip, /usePublicGex\(initial\)/, "must take its gamma from the self-healing hook, not the raw seed");
  // The fetch/poll lives in the shared hook (also used by the hero dealer map).
  const src = readFileSync(join(root, "src/components/landing/usePublicGex.ts"), "utf8");
  assert.match(src, /^"use client";/);
  assert.match(
    src,
    /fetch\(`\/api\/public\/gex-snapshot\?ticker=\$\{ticker\}`,\s*\{\s*cache:\s*"no-store"\s*\}\)/,
    "must re-fetch the live, never-cached snapshot endpoint client-side"
  );
  assert.match(src, /useEffect/, "must run its refresh in an effect, not only from the initial prop");
  assert.match(
    src,
    /PUBLIC_GEX_POLL_MS = 5_000/,
    "must poll on the same 5s cadence as the underlying snapshot cache/matrix"
  );
  assert.match(
    src,
    /if \(f\.listeners\.size === 1\)/,
    "one shared poller per ticker — two components polling separately exceeded the route's per-IP limit"
  );
});

// 2026-12-27, P1 (live-measured): the self-heal above fixed a 3-hour-stale seed but introduced
// its own CLS regression — the "warming up" state rendered a single short chip ("GEX snapshot
// initializing") while the loaded state renders up to six, so the strip's shape (and on mobile,
// its wrapped line count) changed the instant the mount-fetch resolved a few seconds after first
// paint. Measured live on production: desktop homepage CLS jumped from ~0.001 (prior cycles) to
// 0.065-0.08 (still under the 0.1 "GOOD" boundary) and mobile to 0.17-0.28 (NEEDS-IMPROVEMENT/
// POOR). Fix: the fixed chip set (ticker+spot, posture, flip, call wall, put wall, freshness) is
// now always rendered — each already null-safe via fmtLevel/postureLabel ("—" for unavailable,
// not an invented number) — so no chip is added or removed once the fetch resolves.
test("home live desk strip renders the SAME fixed chip set regardless of gamma availability (no CLS-causing structural swap)", () => {
  const strip = readFileSync(join(root, "src/components/landing/HomeLiveDeskStrip.tsx"), "utf8");
  assert.doesNotMatch(
    strip,
    /hasGamma/,
    "must not gate the chip set on a derived has-data flag — that is exactly the branch that caused the live CLS regression"
  );
  assert.doesNotMatch(
    strip,
    /<span[^>]*>GEX snapshot initializing<\/span>/,
    "the short single-chip warming-up placeholder must be gone from the render — it is what made the strip narrower before the fetch resolved (the phrase may still appear in a comment describing the old behavior)"
  );
  for (const chip of [
    /FLIP \{fmtLevel\(gamma\.flip\)\}/,
    /CALL \{fmtLevel\(gamma\.call_wall\)\}/,
    /PUT \{fmtLevel\(gamma\.put_wall\)\}/,
  ]) {
    assert.match(strip, chip, `expected an unconditional, null-safe chip matching ${chip}`);
  }
  // Each of these chip lines must NOT be preceded by its own `!= null ?` guard — unconditional
  // rendering (with fmtLevel's own "—" fallback) is what keeps the chip count constant.
  assert.doesNotMatch(strip, /gamma\.flip\s*!=\s*null\s*\?/);
  assert.doesNotMatch(strip, /gamma\.call_wall\s*!=\s*null\s*\?/);
  assert.doesNotMatch(strip, /gamma\.put_wall\s*!=\s*null\s*\?/);
});

test("home live desk strip keeps the page's shared 1.5rem side margin", () => {
  // HomeLiveDeskStrip renders its row as <div className="w home-live-strip-inner">, combining
  // the shared `.w` class (max-width + centering + `padding:0 1.5rem`, used by every other
  // section on the homepage) with its own `.home-live-strip-inner` class. `.rl
  // .home-live-strip-inner` is more specific than `.w`, so its own `padding` shorthand fully
  // overrides all four sides rather than layering on top — a bare `padding:.65rem 0` here
  // silently zeroes the 1.5rem horizontal margin `.w` was added for, making the row (the "GEX
  // snapshot initializing" chip and the product-link ticker beneath it) run edge-to-edge while
  // every sibling section on the page keeps its 1.5rem side padding. Confirmed live on prod
  // mobile (430px viewport): the row's text sits flush at x=0, unlike the rest of the hero.
  const css = readFileSync(join(root, "src/app/marketing-redesign.css"), "utf8");
  const rule = css.match(/\.rl \.home-live-strip-inner\{([^}]*)\}/);
  assert.ok(rule, "expected a .rl .home-live-strip-inner rule in marketing-redesign.css");
  const padding = rule![1].match(/padding:([^;]+);/);
  assert.ok(padding, "expected a padding declaration on .rl .home-live-strip-inner");
  assert.match(
    padding![1].trim(),
    /^\S+ 1\.5rem$/,
    "the horizontal component must restate .w's 1.5rem side padding, not zero it out"
  );
});
