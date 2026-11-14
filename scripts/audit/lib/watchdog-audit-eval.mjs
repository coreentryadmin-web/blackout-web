/**
 * Cron staleness watchdog verdict for CI audits (cron-audit-query, gha-rth-audit, full-site-deep-audit).
 * Mirrors ops-collect: P0 only on market_hours_stale during RTH; post-close schedule
 * gaps must not fail the deep audit when rth_stale_keys is empty.
 *
 * ops-collect-action-items.mjs's own real severity ladder for `error_spike` (the field this
 * mirrors, re-verified against its live source 2026-11-14):
 *   `error_spike === "critical"` -> P0 (`add("P0", ...)`, same tier as an RTH-stale cron)
 *   `error_spike === "warning"`  -> P1 (`add("P1", ...)`, same tier as an off-hours problem_key)
 * This helper used to expose only `criticalErrorSpike`, so a real `"warning"` error_spike —
 * present in `body` and genuinely P1-worthy per ops-collect — fell through every branch below
 * silently: not a failKey, not in warnKeys (that array is sourced from `problem_keys`, never
 * from `error_spike`), and `criticalErrorSpike` is false for it, so the summary read `"ok"`.
 * `warningErrorSpike` closes that gap so a caller can surface it instead of reporting a clean
 * board while ops-collect is actively paging P1 on the exact same payload.
 */

/**
 * @param {{ problem_keys?: string[], rth_stale_keys?: string[], error_spike?: string }} body
 * @param {{ inRth: boolean }} ctx
 */
export function evaluateCronWatchdogAudit(body, { inRth }) {
  const rthStale = [...new Set(body.rth_stale_keys ?? [])];
  const problemKeys = [...new Set(body.problem_keys ?? [])];
  const nonRthProblems = problemKeys.filter((k) => !rthStale.includes(k));

  const failKeys = [...rthStale];
  const warnKeys = nonRthProblems;
  const criticalErrorSpike = body.error_spike === "critical";
  const warningErrorSpike = body.error_spike === "warning";

  // ops-collect pages P0 on rth_stale_keys + critical error_spike only; problem_keys and a
  // warning-tier error_spike are both P1 — neither one fails this audit's overall verdict.
  const shouldFail = failKeys.length > 0 || criticalErrorSpike;

  return {
    rthStale,
    nonRthProblems,
    failKeys,
    warnKeys,
    criticalErrorSpike,
    warningErrorSpike,
    shouldFail,
    summary:
      failKeys.length > 0
        ? `RTH stale: ${failKeys.join(", ")}`
        : criticalErrorSpike || warningErrorSpike
          ? `error_spike=${body.error_spike}`
          : nonRthProblems.length > 0
            ? inRth
              ? `RTH problems (warn only): ${nonRthProblems.join(", ")}`
              : `off-hours problems (ignored): ${nonRthProblems.join(", ")}`
            : "ok",
  };
}
