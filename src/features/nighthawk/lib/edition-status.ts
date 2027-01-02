import type { NightHawkEdition } from "@/features/nighthawk/lib/types";

/** A slow read answers "degraded" with no plays. That means "don't know yet", never "there are none". */
export const editionUnknown = (d: Pick<NightHawkEdition, "available" | "degraded"> | undefined): boolean => !d || (!d.available && d.degraded === true);
export const editionRefreshMs = (d: NightHawkEdition | undefined): number => (editionUnknown(d) ? 3_000 : 120_000);

const REASONS: [RegExp, string][] = [
  [/^spot quote is from/i, "the price it used was out of date"],
  [/^entry band edge/i, "the buy zone is far from the price"],
  [/ATR14/i, "the target is a long way off for one day"],
  [/own tape/i, "the stock's own trend points the other way"],
  [/^publish-time geometry/i, "some of its prices were missing"],
];

/** Why a play that failed a final check still shows, in plain words. Null when it passed them all. */
export function gateWarning(p: { gate_promoted?: boolean; gate_warnings?: string[] }): string | null {
  if (!p.gate_promoted) return null;
  const why = [...new Set((p.gate_warnings ?? []).map((w) => REASONS.find(([re]) => re.test(w))?.[1]).filter((x): x is string => x != null))];
  return `Didn't pass every check${why.length ? `: ${why.join(", and ")}` : ""}. Night Hawk picked it as the best one left, so look it over before you trade it.`;
}
