/** Why Night Hawk passed on a setup, in words a member would use. */

type Block = { code: string; reason?: string };

/** In the order that explains the most: a missing price makes everything after it moot. */
const REASONS: { say: string; codes: string[] }[] = [
  {
    say: "It couldn't get a live price, so it wouldn't guess.",
    codes: ["no_market_bias", "input_desync", "input_desync_underlying", "plan_no_quote", "plan_quote_invalid", "plan_quote_stale", "gate_context_unavailable", "source_recovering", "vix_unavailable", "regime_blind"],
  },
  { say: "Trading in it was halted.", codes: ["halted", "halt_feed_stale"] },
  { say: "Earnings are too close.", codes: ["earnings", "earnings_unavailable"] },
  { say: "Big economic news is due.", codes: ["macro_hard_block", "macro_unavailable"] },
  { say: "The market was moving the other way.", codes: ["tape_alignment"] },
  { say: "The setup wasn't strong enough.", codes: ["score_floor", "early_window_prime_score"] },
  { say: "The market was jumpy, so it wanted a stronger setup.", codes: ["vix_elevated", "vix_extreme"] },
  { say: "Not enough signals agreed.", codes: ["confluence_floor", "single_rail_corroboration", "conditional_band_unmet", "flow_accumulation_conflict"] },
  { say: "The option had already moved.", codes: ["plan_moved", "qualification_dislocation"] },
  { say: "The option was too hard to get in and out of.", codes: ["plan_illiquid"] },
  { say: "The strike was too far from the price.", codes: ["max_otm_pct", "max_itm_pct"] },
  { say: "Too much was already at risk.", codes: ["governor_premium_budget"] },
  { say: "It was too early. The first minutes are left alone.", codes: ["opening_window"] },
  { say: "It was too late in the day.", codes: ["late_afternoon"] },
];

/** One line per reason, most telling first. Never empty: a pass always gets some explanation. */
export function passReasons(blocks: readonly Block[]): string[] {
  const codes = new Set(blocks.map((b) => b.code));
  const out = REASONS.filter((r) => r.codes.some((c) => codes.has(c))).map((r) => r.say);
  return out.length ? out : ["One of its safety checks said no."];
}
