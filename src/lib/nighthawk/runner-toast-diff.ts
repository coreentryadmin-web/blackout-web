// Runner Hunt site pop-ups — PURE diff. Given today's alerts and the keys already shown, return
// the events to pop now. One key per (contract, milestone) so each pops once: new alert, 3x, $10.
export type RunnerToastAlert = {
  occ: string;
  underlying: string;
  side: "C" | "P";
  strike: number;
  entry_price: number;
  peak_price: number | null;
  flow_premium: number;
  prints: number;
  otm_pct: number | null;
  alerted_at: string;
};

export type RunnerToastKind = "alert" | "tripled" | "hit10";
export type RunnerToastEvent = { key: string; kind: RunnerToastKind; alert: RunnerToastAlert };

export function runnerToastKeys(a: RunnerToastAlert): { kind: RunnerToastKind; key: string }[] {
  const peak = a.peak_price ?? a.entry_price;
  const out: { kind: RunnerToastKind; key: string }[] = [{ kind: "alert", key: `${a.occ}|alert` }];
  if (a.entry_price > 0 && peak >= a.entry_price * 3) out.push({ kind: "tripled", key: `${a.occ}|3x` });
  if (peak >= 10) out.push({ kind: "hit10", key: `${a.occ}|10` });
  return out;
}

/** Events not yet in `seen`. A $10 hit swallows a same-batch 3x so members get the bigger news once.
 *  Alerts older than `maxAlertAgeMs` are marked seen without popping (no stale "new runner" pops). */
export function diffRunnerToasts(
  alerts: RunnerToastAlert[],
  seen: ReadonlySet<string>,
  nowMs: number,
  maxAlertAgeMs = 15 * 60_000,
  /** Owner's call (2026-12-28): pop only winners (3x / $10), not every new runner. */
  popNewAlerts = false
): { events: RunnerToastEvent[]; newlySeen: string[] } {
  const events: RunnerToastEvent[] = [];
  const newlySeen: string[] = [];
  for (const a of alerts) {
    const keys = runnerToastKeys(a).filter((k) => !seen.has(k.key));
    if (!keys.length) continue;
    const has10 = keys.some((k) => k.kind === "hit10");
    for (const k of keys) {
      newlySeen.push(k.key);
      if (k.kind === "tripled" && has10) continue;
      if (k.kind === "alert" && (!popNewAlerts || nowMs - Date.parse(a.alerted_at) > maxAlertAgeMs)) continue;
      events.push({ key: k.key, kind: k.kind, alert: a });
    }
  }
  return { events, newlySeen };
}
