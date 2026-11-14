#!/usr/bin/env node

/**
 * Vector invalidation-level edge case audit
 *
 * Tests all 5 edge cases for the REAL `parseInvalidationLevel` (fix #3136):
 * 1. Sub-$10 levels ("close < 8.50")
 * 2. Negative-looking levels ("close < -0.50")
 * 3. Zero levels ("close = 0")
 * 4. Timeframe token skip ("5m", "1H")
 * 5. Malformed text ("bad data")
 *
 * Runs offline — no market dependency.
 *
 * **CORRECTED 2026-11-14**: this script used to test a hand-rolled, inline regex defined inside
 * each test closure instead of importing the REAL `parseInvalidationLevel` from
 * `src/features/vector/lib/vector-pick-live-status.ts` — it was testing its own just-written
 * regex against itself, which can never report a regression in the real parser no matter how
 * broken it becomes. Now imports and calls the real function directly. One genuinely informative
 * correction fell out of switching to the real function: `parseInvalidationLevel`'s regex
 * (`/([\d,]+(?:\.\d+)?)/g`) has no sign character in its character class at all, so a string like
 * "close < -0.50" extracts the MAGNITUDE `0.5`, not `-0.5` — the old test accepted `[null, -0.5]`
 * as "either is fine", which papered over this real, checkable behavior rather than asserting it.
 *
 * Run with: node --import tsx scripts/audit/vector-invalidation-edge-cases.mjs
 * (tsx is required to resolve the real .ts import below.)
 */

import { parseInvalidationLevel } from '../../src/features/vector/lib/vector-pick-live-status.ts';

const args = process.argv.slice(2);
const flags = {
  json: args.includes('--json'),
  quiet: args.includes('--quiet'),
};

const log = (msg, level = 'INFO') => {
  if (flags.quiet && level === 'INFO') return;
  console.log(`[${level}] ${msg}`);
};

let passed = 0;
let failed = 0;
const findings = [];

const test = (name, expected, fn) => {
  try {
    const result = fn();
    if (Object.is(result, expected)) {
      passed++;
      if (!flags.quiet) console.log(`[PASS] ${name}`);
    } else {
      failed++;
      findings.push({ test: name, expected, got: result, severity: 'P1' });
      console.log(`[FAIL] ${name} — expected ${expected}, got ${result}`);
    }
  } catch (err) {
    failed++;
    findings.push({ test: name, error: err.message, severity: 'P1' });
    console.log(`[FAIL] ${name} — error: ${err.message}`);
  }
};

log('Vector invalidation edge-case audit', 'AUDIT');
log('Running offline scenario tests against the REAL parseInvalidationLevel (no market dependency)', 'INFO');

// Edge case 1: Sub-$10 levels (fix #3136) — the real regression this parser exists to fix.
log('Edge case 1: Sub-$10 invalidation levels', 'CHECK');
test('"5m close < 8.50 (wall breaks → support lost)" extracts 8.5', 8.5, () =>
  parseInvalidationLevel('5m close < 8.50 (wall breaks → support lost)'));
test('"15m close > 3.25" extracts 3.25', 3.25, () => parseInvalidationLevel('15m close > 3.25'));

// Edge case 2: Negative-looking levels. The real parser's regex has NO sign character in its
// class, so it extracts the MAGNITUDE of a "negative" string, not a negative number. This is a
// real, checkable property of production — not a loosely-accepted "either is fine" like the old
// fake test's `[null, -0.5]` expected-value array.
log('Edge case 2: Negative-looking invalidation levels', 'CHECK');
test('"spread close < -0.50" extracts magnitude 0.5 (no sign support)', 0.5, () =>
  parseInvalidationLevel('spread close < -0.50'));

// Edge case 3: Zero levels
log('Edge case 3: Zero invalidation levels', 'CHECK');
test('"close > 0" extracts 0', 0, () => parseInvalidationLevel('close > 0'));

// Edge case 4: Timeframe token skip — the real tail-character guard ("m"/"M"/"H" immediately
// after the digits means "this was a timeframe, not a price level").
log('Edge case 4: Timeframe token skip ("5m", "1H")', 'CHECK');
test('"5m" alone is null (timeframe token, not a level)', null, () => parseInvalidationLevel('5m'));
test('"1H" alone is null (timeframe token, not a level)', null, () => parseInvalidationLevel('1H'));
test('"10m close < 5" extracts 5, skipping the "10m" timeframe prefix', 5, () =>
  parseInvalidationLevel('10m close < 5'));

// Edge case 5: Malformed text (graceful fallback)
log('Edge case 5: Malformed text', 'CHECK');
test('"bad data" has no digits — null', null, () => parseInvalidationLevel('bad data'));
test('empty string — null', null, () => parseInvalidationLevel(''));
test('null input — null', null, () => parseInvalidationLevel(null));
test('"alert: 12.50 breach" extracts 12.5 from mixed text', 12.5, () =>
  parseInvalidationLevel('alert: 12.50 breach'));

// Summary
log(`Audit complete: ${passed} pass, ${failed} fail`, failed === 0 ? 'PASS' : 'FAIL');

if (flags.json) {
  const output = {
    generated_at: new Date().toISOString(),
    audit: 'vector-invalidation-edge-cases',
    results: {
      total: passed + failed,
      passed,
      failed,
      findings,
    },
    summary: {
      'sub-$10': findings.filter(f => f.test.includes('8.5')).length === 0,
      'negative': findings.filter(f => f.test.includes('-0.50')).length === 0,
      'zero': findings.filter(f => f.test.includes('> 0')).length === 0,
      'timeframe-skip': findings.filter(f => f.test.includes('1H') || f.test.includes('5m')).length === 0,
      'malformed': findings.filter(f => f.test.includes('bad data')).length === 0,
    },
  };
  console.log(JSON.stringify(output, null, 2));
}

process.exit(failed > 0 ? 1 : 0);
