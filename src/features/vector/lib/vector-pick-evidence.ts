/**
 * Per-contract evidence for the Vector pick drawer — structured, grounded sections a member can
 * audit. Built from the same desk context the chart already computed (no second model, no news
 * fabrication). Sections with no grounded data are omitted entirely.
 */
import type { PlayTechnicals } from "./vector-play-engine";
import type { VectorRegimePosture } from "./vector-regime";
import type { PlayPlatformFlowPrint, PlayPlatformInputs } from "./vector-play-platform";
import { darkPoolNearReference, summarizeSessionFlowBias } from "./vector-play-platform";
import type { VectorDarkPoolLevel } from "./vector-dark-pool-levels";
import type { ConfluenceZone } from "./vector-confluence";
import type { VectorPickCatalyst } from "./vector-pick-types";
import { fmtPremium } from "@/lib/fmt-money";
import { flowDirection } from "@/features/helix/lib/helix-flow-aggression";

export type VectorPickEvidenceItem = {
  label: string;
  value: string;
  detail?: string;
};

export type VectorPickEvidenceSection = {
  id: "strike" | "flow" | "positioning" | "structure" | "technicals" | "liquidity" | "session" | "gex" | "catalyst";
  title: string;
  items: VectorPickEvidenceItem[];
};

export type VectorPickEvidenceInput = {
  side: "call" | "put";
  strike: number;
  expiry: string;
  dte: number;
  premium: number;
  role: string;
  targetStrike: number;
  spot: number;
  callWall: number | null;
  putWall: number | null;
  magnetStrike: number | null;
  gammaFlip: number | null;
  regimePosture: VectorRegimePosture | null;
  technicals: PlayTechnicals | null;
  platformInputs: PlayPlatformInputs | null;
  confluenceZones: readonly ConfluenceZone[] | null;
  playStarred: readonly string[];
  caveat?: "premium_high" | "low_liquidity" | "premium_high_low_liquidity";
  gexKingStrike?: number | null;
  strikeGex?: number | null;
  catalysts?: readonly VectorPickCatalyst[];
  newsHeadline?: string | null;
};

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/**
 * Signed 2dp percent distance, e.g. "+1.36%" / "-0.42%" / "0.00%" — never a self-contradictory
 * "-0.00%"/"+0.00%".
 *
 * BUG FIX (2026-11-14, Vector/Helix display sweep): this used to read the +/- prefix off the RAW
 * `p` (`p >= 0 ? "+" : ""`) and hand that same raw value to `toFixed(2)` separately. Native
 * `toFixed` preserves the original sign even when the rounded magnitude is exactly zero
 * (`(-0.0005).toFixed(2) === "-0.00"`), and every call site below is a genuine near-zero case in
 * practice — "Spot ... vs VWAP"/"vs flip" and "Strike ... vs wall/magnet/king" are evidence lines
 * precisely for setups sitting ON or very near the level they're being measured against. Live
 * repro: spot 3999.98 vs VWAP 4000.00 rendered "Spot -0.00% vs VWAP" — a sign asserting a
 * direction the displayed "0.00" magnitude itself contradicts. Same bug class, same fix already
 * shipped for `fmtPct` (fmt-money.ts), `fmtSurprisePct` (meridian-earnings-analytics-core.ts) and
 * this feature's own sibling `vector-pick-live-status.ts signedWholePct`: round the MAGNITUDE
 * first, then reapply `Math.sign`, so a value that rounds to 0 produces `±0`, which
 * `(±0).toFixed(2)` renders as a bare "0.00" with no stray sign (verified, not assumed:
 * `(-0).toFixed(2) === "0.00"`), and the `> 0` sign check below is false for both `+0` and `-0`
 * so no prefix is added either.
 */
function pctDist(a: number, b: number): string {
  if (!(b > 0)) return "—";
  const raw = ((a - b) / b) * 100;
  const rounded = (Math.sign(raw) * Math.round(Math.abs(raw) * 100)) / 100;
  const sign = rounded > 0 ? "+" : "";
  return `${sign}${rounded.toFixed(2)}%`;
}

function flowsAtStrike(
  flows: readonly PlayPlatformFlowPrint[] | null | undefined,
  strike: number,
  side: "call" | "put"
): PlayPlatformFlowPrint[] {
  if (!flows?.length) return [];
  // Aggressor-aware, not raw option_type — a SOLD call at this strike is bearish flow, not
  // confirming evidence for a bought-call pick (and a sold put is bullish, not bearish). Every
  // sibling flow-reading helper in this codebase already applies this fix (flowPremiumAtStrike /
  // largestFlowPremium in vector-play-candidates.ts, largestAlignedFlowPremium and
  // summarizeSessionFlowBias in vector-play-platform.ts) — this one was the missed consumer: it
  // rendered "Print at strike $X" directly under the "HELIX flow" evidence section for whatever
  // contract the member is looking at, reading as confirmation regardless of which side of the
  // tape actually initiated the trade. An undetermined-aggressor print (no ask_pct, or midpoint)
  // is excluded rather than guessed, matching every sibling helper.
  const wantDir = side === "call" ? "bullish" : "bearish";
  return flows
    .filter(
      (f) => flowDirection(f) === wantDir && typeof f.strike === "number" && f.strike === strike
    )
    .sort((a, b) => (b.premium ?? 0) - (a.premium ?? 0))
    .slice(0, 3);
}

function confluenceAtStrike(
  zones: readonly ConfluenceZone[] | null | undefined,
  strike: number,
  spot: number
): ConfluenceZone | null {
  if (!zones?.length || !(spot > 0)) return null;
  const tol = spot * 0.006;
  let best: ConfluenceZone | null = null;
  for (const z of zones) {
    const dist = Math.abs(z.center - strike);
    if (dist > tol) continue;
    if (!best || z.score > best.score) best = z;
  }
  return best;
}

const ROLE_LABEL: Record<string, string> = {
  "primary-long": "Primary long leg",
  "primary-short": "Primary short leg",
  "fade-dip": "Range fade — buy the dip",
  "fade-rip": "Range fade — sell the rip",
  "flow-whale": "HELIX whale anchor",
  "gex-king-pin": "Thermal GEX king node",
  "magnet-mean": "Range mean-revert anchor",
};

/**
 * Build grounded evidence sections for one ranked contract. Omits empty sections — never invents
 * catalysts or Thermal numbers we did not receive in context.
 */
export function buildVectorPickEvidence(input: VectorPickEvidenceInput): VectorPickEvidenceSection[] {
  const sections: VectorPickEvidenceSection[] = [];
  const { spot, strike, side, role, targetStrike } = input;

  // —— Strike thesis ——
  const strikeItems: VectorPickEvidenceItem[] = [
    {
      label: "Contract",
      value: `${fmt(strike)}${side === "call" ? "C" : "P"} · ${input.dte === 0 ? "0DTE" : `${input.dte}D`}`,
      detail: `@ $${input.premium.toFixed(2)} mid`,
    },
    {
      label: "Role",
      value: ROLE_LABEL[role] ?? role,
    },
    {
      label: "Anchor level",
      value: fmt(targetStrike),
      detail:
        Math.abs(strike - targetStrike) / (spot || 1) <= 0.004
          ? "Strike matches the keyed level"
          : `${pctDist(strike, targetStrike)} from anchor`,
    },
  ];
  sections.push({ id: "strike", title: "Why this strike", items: strikeItems });

  // —— HELIX flow ——
  const atStrike = flowsAtStrike(input.platformInputs?.sessionFlows, strike, side);
  const flowSummary = summarizeSessionFlowBias(input.platformInputs?.sessionFlows);
  const flowItems: VectorPickEvidenceItem[] = [];
  for (const f of atStrike) {
    const prem = f.premium ?? 0;
    flowItems.push({
      label: "Print at strike",
      // `fmtPremium` (already imported below for the GEX-at-strike value) rounds the quotient
      // FIRST and promotes to the next unit when that rounded value overflows it — the inline
      // formula this replaced picked K vs M off the RAW premium, then separately rounded the K
      // quotient, so a premium just under $1M (e.g. 999_600) rounded to "1000K" instead of
      // promoting to "$1.0M". See this file's own regression test for the live reproduction.
      value: fmtPremium(prem),
      detail: f.expiry ? `exp ${f.expiry.slice(5).replace("-", "/")}` : undefined,
    });
  }
  if (flowSummary && !atStrike.length) {
    const callM = Math.round(flowSummary.callPremium / 1_000_000);
    const putM = Math.round(flowSummary.putPremium / 1_000_000);
    flowItems.push({
      label: "Session tape",
      value: `${flowSummary.bias.toUpperCase()} bias`,
      detail: `${callM}M calls / ${putM}M puts (≥$200K prints)`,
    });
  }
  if (flowItems.length) {
    sections.push({ id: "flow", title: "HELIX flow", items: flowItems });
  }

  // —— Positioning (walls / flip / magnet — dealer gamma context) ——
  const posItems: VectorPickEvidenceItem[] = [];
  if (input.regimePosture && input.regimePosture !== "unknown") {
    const regimeLabel =
      input.regimePosture === "long"
        ? "Long gamma — dealers fade extremes"
        : input.regimePosture === "short"
          ? "Short gamma — dealers amplify breaks"
          : "Transition — sitting on the gamma flip";
    posItems.push({ label: "Regime", value: regimeLabel });
  }
  if (input.gammaFlip != null && spot > 0) {
    posItems.push({
      label: "Gamma flip",
      value: fmt(input.gammaFlip),
      detail: `Spot ${pctDist(spot, input.gammaFlip)} vs flip`,
    });
  }
  if (input.callWall != null) {
    posItems.push({
      label: "Call wall",
      value: fmt(input.callWall),
      detail: `Strike ${pctDist(strike, input.callWall)} vs wall`,
    });
  }
  if (input.putWall != null) {
    posItems.push({
      label: "Put wall",
      value: fmt(input.putWall),
      detail: `Strike ${pctDist(strike, input.putWall)} vs wall`,
    });
  }
  if (input.magnetStrike != null) {
    posItems.push({
      label: "Max pain / magnet",
      value: fmt(input.magnetStrike),
      detail: `Strike ${pctDist(strike, input.magnetStrike)} vs magnet`,
    });
  }
  if (posItems.length) {
    sections.push({ id: "positioning", title: "Positioning", items: posItems });
  }

  // —— Thermal GEX at this strike ——
  const gexItems: VectorPickEvidenceItem[] = [];
  if (input.strikeGex != null) {
    const sign = input.strikeGex >= 0 ? "Long gamma" : "Short gamma";
    gexItems.push({
      label: "Net GEX at strike",
      value: fmtPremium(input.strikeGex),
      detail: `${sign} at this node (near-term matrix)`,
    });
  }
  if (input.gexKingStrike != null) {
    gexItems.push({
      label: "GEX king",
      value: fmt(input.gexKingStrike),
      detail:
        input.gexKingStrike === strike
          ? "This strike is the largest |net gamma| node"
          : `Strike ${pctDist(strike, input.gexKingStrike)} vs king`,
    });
  }
  if (gexItems.length) {
    sections.push({ id: "gex", title: "Thermal GEX", items: gexItems });
  }

  // —— Catalysts & news (grounded only) ——
  const catItems: VectorPickEvidenceItem[] = [];
  for (const c of input.catalysts ?? []) {
    if (!c.label) continue;
    const detail =
      c.kind === "earnings" && c.daysUntil != null
        ? `${c.daysUntil === 0 ? "Today" : c.daysUntil === 1 ? "Tomorrow" : `${c.daysUntil}d`}${c.when ? ` · ${c.when}` : ""}${c.detail ? ` · ${c.detail}` : ""}`
        : c.detail;
    catItems.push({
      label: c.kind === "earnings" ? "Earnings" : "Catalyst",
      value: c.label,
      detail,
    });
  }
  if (input.newsHeadline && !catItems.some((i) => i.value === input.newsHeadline)) {
    catItems.push({ label: "Latest headline", value: input.newsHeadline });
  }
  if (catItems.length) {
    sections.push({ id: "catalyst", title: "Catalysts & news", items: catItems.slice(0, 4) });
  }

  // —— Structure (confluence + dark pool) ——
  const structItems: VectorPickEvidenceItem[] = [];
  const zone = confluenceAtStrike(input.confluenceZones, strike, spot);
  if (zone) {
    structItems.push({
      label: "Confluence zone",
      value: fmt(zone.center),
      detail: `${zone.kinds.length} kinds stacked · score ${zone.score.toFixed(1)}`,
    });
  }
  const dp = darkPoolNearReference(input.platformInputs?.darkPoolLevels, strike, spot);
  if (dp) {
    structItems.push({
      label: "Dark pool",
      value: fmt(dp.strike),
      detail: `${dp.pct.toFixed(0)}% of session dark-pool tape near this strike`,
    });
  }
  if (structItems.length) {
    sections.push({ id: "structure", title: "Structure", items: structItems });
  }

  // —— Technicals (chart summary — only fields present) ——
  const t = input.technicals;
  const techItems: VectorPickEvidenceItem[] = [];
  if (t?.vwap != null && spot > 0) {
    techItems.push({
      label: "VWAP",
      value: fmt(t.vwap),
      detail: `Spot ${pctDist(spot, t.vwap)} vs VWAP`,
    });
  }
  if (t?.emaStack) {
    techItems.push({
      label: "EMA 9/21/50",
      value: t.emaStack === "up" ? "Stacked bullish" : t.emaStack === "down" ? "Stacked bearish" : "Mixed",
    });
  }
  if (t?.rsi != null) {
    techItems.push({
      label: "RSI",
      value: String(Math.round(t.rsi)),
      detail: t.rsi >= 70 ? "overbought" : t.rsi <= 30 ? "oversold" : "neutral",
    });
  }
  if (t?.macd) {
    techItems.push({ label: "MACD", value: t.macd === "bull" ? "Bullish cross" : "Bearish cross" });
  }
  if (t?.structure) {
    techItems.push({
      label: "Market structure",
      value: `${t.structure.type} ${t.structure.direction}`,
      detail: `@ ${fmt(t.structure.level)}`,
    });
  }
  if (t?.goldenPocket) {
    techItems.push({
      label: "Golden pocket",
      value: `${fmt(t.goldenPocket.low)}–${fmt(t.goldenPocket.high)}`,
    });
  }
  if (techItems.length) {
    sections.push({ id: "technicals", title: "Chart technicals", items: techItems });
  }

  // —— Liquidity ——
  const liqItems: VectorPickEvidenceItem[] = [];
  if (input.caveat === "premium_high") {
    liqItems.push({ label: "Premium", value: "Above standard cap", detail: "Size down or use a limit" });
  } else if (input.caveat === "low_liquidity") {
    liqItems.push({ label: "Open interest", value: "Thin", detail: "Use a limit order" });
  } else if (input.caveat === "premium_high_low_liquidity") {
    liqItems.push({ label: "Liquidity", value: "Thin OI + high premium", detail: "Verify size" });
  } else {
    liqItems.push({ label: "Liquidity", value: "Passes Night Hawk gates", detail: "OI + premium within caps" });
  }
  sections.push({ id: "liquidity", title: "Liquidity", items: liqItems });

  // —— Session watch items (from play starred — already fused on chart) ——
  const starred = input.playStarred.filter(Boolean).slice(0, 4);
  if (starred.length) {
    sections.push({
      id: "session",
      title: "On the desk now",
      items: starred.map((line, i) => ({ label: i === 0 ? "Primary" : "Watch", value: line })),
    });
  }

  return sections;
}
