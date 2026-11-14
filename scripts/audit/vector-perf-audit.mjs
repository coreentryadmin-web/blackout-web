#!/usr/bin/env node

/**
 * Vector performance audit (UNKNOWN #6)
 *
 * Collects metrics during RTH (09:30–16:00 ET):
 * - Cache hit rate (target: ≥80%)
 * - Universe snapshot staleness (target: ≤5 min declared)
 * - SSE frame latency P50/P95 (target: <100ms/<200ms)
 *
 * Run during entire RTH window, collect samples every 5s, analyze post-RTH.
 *
 * Requires instrumentation in:
 * - fetchVectorFullState (cache hit/miss logging)
 * - buildVectorStreamPayload (latency timing)
 *
 * **CORRECTED 2026-11-14 — this script's target endpoint, `/api/market/vector/metrics`, DOES NOT
 * EXIST in the codebase (confirmed by `find`/`grep` across `src/app/api/market/vector/`, and
 * across the whole `src/` tree for any cache-hit-rate/SSE-latency instrumentation matching this
 * sample shape — none found).** This script was nonetheless marked "✓ DONE" in
 * `docs/audit/VECTOR-PHASE2-STATUS.md`'s "All Scripts Complete" summary, alongside its own inline
 * comment admitting the target is "hypothetical" ("In real implementation, this would be an
 * actual instrumented endpoint"). Run as originally written, this collects ZERO real samples for
 * its entire configured duration (default 6 hours) and writes an empty output file — which then
 * reads as "the audit ran clean" rather than "the audit never had anything to measure", exactly
 * the absence-as-fact trap this repo's own CLAUDE.md warns about elsewhere. Fixed to fail loudly
 * and fast instead of silently running to completion with nothing collected: a startup warning
 * states the endpoint is unconfirmed, and the collector aborts with a clear non-zero exit after a
 * run of consecutive failures rather than looping for the full duration. This is NOT a rebuild —
 * building the real `fetchVectorFullState`/`buildVectorStreamPayload` instrumentation and the
 * route that serves it is genuine new production work, out of scope for this fix. See the status
 * doc's corrected UNKNOWN #6 entry.
 */

import fs from 'fs';
import { resolveAuditBase } from './lib/audit-base.mjs';

const args = process.argv.slice(2);
const flags = {
  json: args.includes('--json'),
  quiet: args.includes('--quiet'),
  out: args.find(a => a.startsWith('--out='))?.split('=')[1] || './vector-perf-samples.jsonl',
  interval: parseInt(args.find(a => a.startsWith('--interval='))?.split('=')[1] || '5000'),
  duration: parseInt(args.find(a => a.startsWith('--duration='))?.split('=')[1] || '21600000'), // 6 hours
  base: resolveAuditBase(args.find(a => a.startsWith('--base='))?.split('=')[1]),
};

const log = (msg, level = 'INFO') => {
  if (flags.quiet && level === 'INFO') return;
  console.log(`[${level}] ${msg}`);
};

let sampleCount = 0;
let consecutiveFailures = 0;
// After this many consecutive unavailable/error responses (~1 minute at the default 5s interval),
// stop looping and exit loudly instead of silently running for the full configured duration (up
// to 6 hours) and writing an empty output file. An empty-but-clean-looking run is worse than a
// loud failure: see the header correction above.
const MAX_CONSECUTIVE_FAILURES = 12;
const samples = [];

(async () => {
  log('Vector performance audit — metric collection phase', 'AUDIT');
  log('⚠ WARNING: /api/market/vector/metrics is NOT a confirmed-existing endpoint as of this writing — see the header correction note. If it 404s/errors consistently, this script will abort early rather than run silently with zero samples.', 'WARN');
  log(`Collecting samples every ${flags.interval}ms for ${flags.duration}ms (${(flags.duration / 3600000).toFixed(1)} hours)`, 'INFO');
  log(`Output: ${flags.out}`, 'INFO');

  const startTime = Date.now();
  const stream = fs.createWriteStream(flags.out, { flags: 'a' });

  const collector = async () => {
    const now = Date.now();
    const elapsed = now - startTime;

    if (elapsed > flags.duration) {
      log(`Collection complete after ${(elapsed / 1000).toFixed(0)}s, ${sampleCount} samples`, 'PASS');
      stream.end();
      process.exit(0);
    }

    try {
      const metricsRes = await fetch(`${flags.base}/api/market/vector/metrics`, {
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);

      if (metricsRes && metricsRes.ok) {
        const metrics = await metricsRes.json();
        const sample = {
          timestamp: new Date().toISOString(),
          elapsed_ms: elapsed,
          cache_hit_rate: metrics.cache?.hit_rate || null,
          universe_age_ms: metrics.universe?.age_ms || null,
          sse_latency_p50_ms: metrics.sse?.p50_ms || null,
          sse_latency_p95_ms: metrics.sse?.p95_ms || null,
        };

        stream.write(JSON.stringify(sample) + '\n');
        samples.push(sample);
        sampleCount++;
        consecutiveFailures = 0;

        if (!flags.quiet && sampleCount % 12 === 0) { // Log every 60s at 5s interval
          log(`Sample ${sampleCount}: cache=${sample.cache_hit_rate}, sse_p50=${sample.sse_latency_p50_ms}ms`, 'INFO');
        }
      } else {
        consecutiveFailures++;
        log(`Metrics endpoint unavailable (${metricsRes?.status || 'no response'}) — ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES} consecutive failures`, 'WARN');
      }
    } catch (err) {
      consecutiveFailures++;
      log(`Collection error: ${err.message} — ${consecutiveFailures}/${MAX_CONSECUTIVE_FAILURES} consecutive failures`, 'WARN');
    }

    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      console.error(`[FAIL] Aborting: ${MAX_CONSECUTIVE_FAILURES} consecutive failures fetching /api/market/vector/metrics — this endpoint likely does not exist (see header correction note). Collected ${sampleCount} real sample(s) before aborting. This is a HARD FAILURE, not a clean "no data" run — do not read the resulting (likely empty) ${flags.out} as evidence of anything.`);
      stream.end();
      process.exit(1);
    }

    // Schedule next collection
    setTimeout(collector, flags.interval);
  };

  // Start collection
  collector();
})();
