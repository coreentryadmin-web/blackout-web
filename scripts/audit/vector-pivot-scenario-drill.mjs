#!/usr/bin/env node

/**
 * Vector pivot-play scenario drill
 *
 * Tests all 4 committed pivot scenarios:
 * 1. Uncommitted pivot (spot on gammaFlip)
 * 2. Committed long (spot > gammaFlip + PIVOT_PICK_COMMIT_EPS)
 * 3. Committed short (spot < gammaFlip - PIVOT_PICK_COMMIT_EPS)
 * 4. Reversal (spot crosses gammaFlip again)
 *
 * First phase: offline logic verification
 * Second phase: live RTH validation against /vector API
 *
 * **CORRECTED 2026-11-14**: this script used to REIMPLEMENT `effectivePickBias` inline with its
 * own ad-hoc logic instead of importing the real production function from
 * `src/features/vector/lib/vector-pick-effective-bias.ts` — and the reimplementation had already
 * drifted from production in two ways: (1) its local `PIVOT_PICK_COMMIT_EPS` was hardcoded to
 * `0.001`, but the real exported constant is `0.0008`; (2) it never checked `play.setup ===
 * "pivot"` at all (the real function returns `null` for ANY non-pivot setup whose raw bias happens
 * to be `"neutral"`, which this reimplementation would have silently misclassified). A reimplemented
 * copy of production logic that quietly diverges from the real thing proves nothing about the real
 * thing — it was testing itself, not Vector. Now imports and exercises the REAL
 * `effectivePickBias`/`PIVOT_PICK_COMMIT_EPS` directly, so a future change to the real function's
 * behavior shows up here instead of being silently missed by a stale local copy.
 *
 * Run with: node --import tsx scripts/audit/vector-pivot-scenario-drill.mjs
 * (tsx is required to resolve the real .ts import below.)
 */

import { resolveAuditBase } from './lib/audit-base.mjs';
import {
  effectivePickBias,
  PIVOT_PICK_COMMIT_EPS,
} from '../../src/features/vector/lib/vector-pick-effective-bias.ts';

const args = process.argv.slice(2);
const flags = {
  json: args.includes('--json'),
  quiet: args.includes('--quiet'),
  live: args.includes('--live'),
  base: resolveAuditBase(args.find(a => a.startsWith('--base='))?.split('=')[1]),
};

const log = (msg, level = 'INFO') => {
  if (flags.quiet && level === 'INFO') return;
  console.log(`[${level}] ${msg}`);
};

let passed = 0;
let failed = 0;
const findings = [];

log('Vector pivot-play scenario drill', 'AUDIT');
log(`Real PIVOT_PICK_COMMIT_EPS = ${PIVOT_PICK_COMMIT_EPS} (imported from production)`, 'INFO');

// ============================================================================
// PHASE 1: Offline Logic Tests — against the REAL effectivePickBias
// ============================================================================

log('Phase 1: Offline logic verification (real effectivePickBias)', 'PHASE');

// Scenario 1: Uncommitted pivot
log('Scenario 1: Uncommitted pivot (spot on gammaFlip)', 'CHECK');
{
  const play = { bias: 'neutral', setup: 'pivot' };
  const effective = effectivePickBias(play, 100.0, 100.0);
  if (effective === null) {
    passed++;
    if (!flags.quiet) log('  ✓ Effective bias is null (uncommitted)', 'PASS');
  } else {
    failed++;
    findings.push({
      scenario: 1,
      test: 'Uncommitted pivot',
      expected: 'null',
      got: effective,
      severity: 'P1',
    });
    log(`  ✗ Expected null, got ${effective}`, 'FAIL');
  }
}

// Scenario 2: Committed long — just past the REAL epsilon, not an arbitrary 2% margin, so this
// actually exercises the real commit boundary rather than a value comfortably on either side of it.
log('Scenario 2: Committed long (spot > gammaFlip + real eps)', 'CHECK');
{
  const gammaFlip = 100.0;
  const spot = gammaFlip * (1 + PIVOT_PICK_COMMIT_EPS * 1.5);
  const play = { bias: 'neutral', setup: 'pivot' };
  const effective = effectivePickBias(play, spot, gammaFlip);
  if (effective === 'long') {
    passed++;
    if (!flags.quiet) log('  ✓ Effective bias is "long"', 'PASS');
  } else {
    failed++;
    findings.push({
      scenario: 2,
      test: 'Committed long',
      expected: '"long"',
      got: effective,
      severity: 'P1',
    });
    log(`  ✗ Expected "long", got ${effective}`, 'FAIL');
  }
}

// Scenario 3: Committed short — symmetric just-past-eps on the downside.
log('Scenario 3: Committed short (spot < gammaFlip - real eps)', 'CHECK');
{
  const gammaFlip = 100.0;
  const spot = gammaFlip * (1 - PIVOT_PICK_COMMIT_EPS * 1.5);
  const play = { bias: 'neutral', setup: 'pivot' };
  const effective = effectivePickBias(play, spot, gammaFlip);
  if (effective === 'short') {
    passed++;
    if (!flags.quiet) log('  ✓ Effective bias is "short"', 'PASS');
  } else {
    failed++;
    findings.push({
      scenario: 3,
      test: 'Committed short',
      expected: '"short"',
      got: effective,
      severity: 'P1',
    });
    log(`  ✗ Expected "short", got ${effective}`, 'FAIL');
  }
}

// Scenario 4: Reversal
log('Scenario 4: Reversal (spot crosses flip, effective toggles)', 'CHECK');
{
  const gammaFlip = 100.0;
  const play = { bias: 'neutral', setup: 'pivot' };
  const effectiveLong = effectivePickBias(play, gammaFlip * (1 + PIVOT_PICK_COMMIT_EPS * 1.5), gammaFlip);
  const effectiveShort = effectivePickBias(play, gammaFlip * (1 - PIVOT_PICK_COMMIT_EPS * 1.5), gammaFlip);

  if (effectiveLong === 'long' && effectiveShort === 'short') {
    passed++;
    if (!flags.quiet) log('  ✓ Effective bias toggles on reversal (long → short)', 'PASS');
  } else {
    failed++;
    findings.push({
      scenario: 4,
      test: 'Reversal toggle',
      expected: 'long → short',
      got: `${effectiveLong} → ${effectiveShort}`,
      severity: 'P1',
    });
    log(`  ✗ Expected long → short, got ${effectiveLong} → ${effectiveShort}`, 'FAIL');
  }
}

// Scenario 5: Non-pivot setup with raw bias "neutral" — the real function's own early-exit
// (`play.setup !== "pivot"`) that the old reimplementation never tested at all because it never
// knew the real function even checked `setup`.
log('Scenario 5: Non-pivot setup with raw bias "neutral" stays null (not derived from spot)', 'CHECK');
{
  const play = { bias: 'neutral', setup: 'breakout' };
  // Even with spot way past where a pivot play would commit "long", a non-pivot setup must NOT
  // derive a side from spot/gammaFlip — only a real pivot setup does that.
  const effective = effectivePickBias(play, 200.0, 100.0);
  if (effective === null) {
    passed++;
    if (!flags.quiet) log('  ✓ Non-pivot neutral setup stays null', 'PASS');
  } else {
    failed++;
    findings.push({
      scenario: 5,
      test: 'Non-pivot neutral setup',
      expected: 'null',
      got: effective,
      severity: 'P1',
    });
    log(`  ✗ Expected null, got ${effective}`, 'FAIL');
  }
}

// ============================================================================
// PHASE 2: Live RTH validation (if --live flag)
// ============================================================================

if (flags.live) {
  log('Phase 2: Live RTH validation', 'PHASE');
  log('Live validation requires --live flag and running during RTH', 'INFO');
  // TODO: Implement live fetch + API validation when called with --live
  log('Live phase not implemented yet (requires next market open)', 'WARN');
}

// ============================================================================
// SUMMARY
// ============================================================================

log(`Offline drill complete: ${passed} pass, ${failed} fail`, failed === 0 ? 'PASS' : 'FAIL');

if (flags.json) {
  const output = {
    generated_at: new Date().toISOString(),
    audit: 'vector-pivot-scenario-drill',
    phase: 'offline-logic',
    results: {
      total: passed + failed,
      passed,
      failed,
      findings,
    },
    scenarios: {
      '1-uncommitted': findings.filter(f => f.scenario === 1).length === 0,
      '2-committed-long': findings.filter(f => f.scenario === 2).length === 0,
      '3-committed-short': findings.filter(f => f.scenario === 3).length === 0,
      '4-reversal': findings.filter(f => f.scenario === 4).length === 0,
      '5-non-pivot-neutral': findings.filter(f => f.scenario === 5).length === 0,
    },
  };
  console.log(JSON.stringify(output, null, 2));
}

process.exit(failed > 0 ? 1 : 0);
