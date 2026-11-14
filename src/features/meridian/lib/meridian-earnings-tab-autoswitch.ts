import type { EarningsTab } from "@/features/meridian/components/MeridianEarningsTabs";

/**
 * The slice of per-event state the earnings-tab auto-switch decision needs. Kept as plain data
 * (no refs, no component) so the decision is a pure function of "what did we last look at" vs
 * "what are we looking at now" — see `nextEarningsAutoSwitchTab` below for why that separation
 * matters.
 */
export type EarningsTabAutoSwitchState = {
  itemId: string;
  hasActual: boolean;
  hasPostPrint: boolean;
};

/**
 * Decide whether the earnings detail panel should jump the visible tab, and to what.
 *
 * Two situations are handled, and they must NOT be conflated:
 *
 * 1. A different event is now showing (`prev.itemId !== next.itemId`, or there is no `prev` at
 *    all — first look). This is a plain navigation, not a "something just happened" moment, so
 *    the panel opens on the reader's saved default tab (`savedPref`, falling back to "summary")
 *    — never force-switched just because the newly-selected event happens to already have actual
 *    results or post-print commentary. An event that reported last week is not "landing" by
 *    being clicked on today.
 *
 * 2. The SAME event's own data changed while the reader is looking at it (`actual_eps` becomes
 *    non-null, or post-print commentary appears) — a print genuinely landing mid-session. THIS
 *    is the one case that should override the reader's saved tab and jump to "estimates", because
 *    they are looking at the numbers update in real time and the summary/pre-print read is now
 *    stale.
 *
 * The caller is responsible for keeping `prev` as the state passed to the PREVIOUS call (i.e.
 * carrying the last-seen itemId/hasActual/hasPostPrint forward), not as a value that silently
 * survives an item change unexamined — that is exactly the bug this function's shape prevents:
 * a `useRef` baseline that is updated unconditionally but never resynced against the newly
 * selected item makes case 1 indistinguishable from case 2 (comparing event B's state against
 * event A's leftover baseline reads as "it just changed" for ANY two events whose hasActual/
 * hasPostPrint happen to differ), so a routine click into an already-reported event force-jumps
 * the tab AND overwrites the reader's saved default preference with "estimates".
 *
 * Returns the tab to switch to, or `null` when nothing should change (same event, no transition).
 */
export function nextEarningsAutoSwitchTab(
  prev: EarningsTabAutoSwitchState | null,
  next: EarningsTabAutoSwitchState,
  savedPref: EarningsTab | null
): EarningsTab | null {
  if (!prev || prev.itemId !== next.itemId) {
    return savedPref ?? "summary";
  }
  const actualJustLanded = next.hasActual && !prev.hasActual;
  const postPrintJustLanded = next.hasPostPrint && !prev.hasPostPrint;
  if (actualJustLanded || postPrintJustLanded) return "estimates";
  return null;
}
