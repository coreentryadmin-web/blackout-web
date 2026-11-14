"use client";

import { useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";
import type { TerminalPlay } from "./types";
import type { ConvictionRankContext } from "./deck-command-center";
import {
  convictionDisplay,
  decisionWindowLabel,
  engineConfidencePct,
  expectedMovePct,
  managementActionDisplay,
  marketContextItems,
  markDollarPnl,
  riskUnitLabel,
  strengthBarSegmentFills,
  thesisStrengthPct,
  tradeOutcomeDisplay,
  tradeSummaryDisplay,
  trimLadderVisual,
  unifiedChecklist,
} from "./terminal-display";
import { playContractHeadline } from "./play-card-lifecycle";
import {
  closedRealizedPct,
  playFreshnessDisplay,
  playLifecycleTimestamps,
  playPrimaryEvent,
  playStatusDisplay,
} from "./play-card-lifecycle";
import {
  entryCenteredExcursionLayout,
  formatExcursionPct,
} from "./trade-excursion-graphic";
import {
  legacyPrimaryPeakPct,
  legacyPrimaryPnlPct,
  legacyPrimaryTroughPct,
} from "@/features/nighthawk/lib/legacy-primary-pnl";
import { blendedTrimPnlPct } from "@/lib/zerodte/terminal-ladder";
import { formatReturnPct } from "./play-card-display";
import { signColorClass } from "@/lib/zerodte/terminal-edge";
import { ConfidenceBadge } from "./ConfidenceBadge";
import { AgeDecayBadge, StatusPill } from "./DeckStatusBadges";
import { etNowParts } from "@/features/nighthawk/lib/session";
import { etClock, signPct } from "./PlayTerminal";
import { timeStopClock } from "@/lib/zerodte/terminal-ladder";
import type { Recommendation } from "./types";

const usd = (n: number | null | undefined): string =>
  n != null && Number.isFinite(n) ? `$${n.toFixed(2)}` : "—";

/** Engine confidence strip — directly under the ticker in the trade hero. */
export function EngineConfidenceBlock({
  play,
  rankContext,
}: {
  play: TerminalPlay;
  rankContext: ConvictionRankContext | null;
}) {
  const pct = engineConfidencePct(play);
  if (pct == null && !rankContext) return null;

  return (
    <section className="nh-deck-engine-conf" aria-label="Engine confidence">
      {pct != null && (
        <>
          <StrengthBar pct={pct} className="nh-deck-engine-conf__bar" />
          <div className="nh-deck-engine-conf__row">
            <span className="nh-deck-engine-conf__label">Engine Confidence</span>
            <span className="nh-deck-engine-conf__score">{pct}</span>
          </div>
        </>
      )}
      {rankContext?.isHighestToday && (
        <div className="nh-deck-engine-conf__badge">Highest today</div>
      )}
      {rankContext && (
        <div className="nh-deck-engine-conf__rank">
          Rank #{rankContext.rank} / {rankContext.total}
        </div>
      )}
    </section>
  );
}

/** Lifecycle timestamps — detail surfaces (trade hero + timeline tab). */
export function PlayLifecycleStrip({ play }: { play: TerminalPlay }) {
  const stamps = playLifecycleTimestamps(play);
  if (stamps.length === 0) return null;
  return (
    <div className="nh-deck-lifecycle-strip" aria-label="Trade lifecycle">
      {stamps.map((s) => (
        <div key={s.key} className="nh-deck-lifecycle-strip__cell">
          <span className="nh-deck-lifecycle-strip__lab">{s.label}</span>
          <span className="nh-deck-lifecycle-strip__val">{s.et} ET</span>
        </div>
      ))}
    </div>
  );
}

/**
 * BUG FIX (Ask Largo standing mandate, round 556, 2026-11-14 — same tone-vs-text contradiction
 * class as #7945/#7946/#7947/#7948/#7955/#7966): `TradeSummaryHero`'s "Current" and "Peak" tiles
 * each painted their value's color with a strict two-way `(x ?? 0) >= 0 ? "nh-deck-pos" :
 * "nh-deck-neg"` split, with NO neutral branch — identical in shape to round 554's
 * SpxSniperHeader fix. `summary.currentPct`/`summary.peakPct` (`tradeSummaryDisplay` in
 * terminal-display.ts: `play.pnlPct ?? null` / `play.peak ?? null`, and `TerminalPlay.pnlPct`/
 * `.peak` are both typed `number | null` in types.ts) are genuinely null for a play with no live
 * tracking yet, and genuinely exactly 0 for a play whose live/peak excursion is flat. Both cases
 * reached the SAME `?? 0` coalesce-then-`>=0` path:
 *   - MISSING (null): the tile's own TEXT already renders "—" (see the `summary.currentPct !=
 *     null ? ... : "—"` / `summary.peakPct != null ? ... : "—"` branches below) — but the color
 *     class ignored that and painted the em-dash hard bullish green, via `(null ?? 0) >= 0`.
 *   - FLAT (exactly 0): the TEXT correctly rounds to "0%" (formatReturnPct's own
 *     `Math.sign(n) * Math.round(Math.abs(n))` gives `0`, no "+"/"-" prefix) — but the color was
 *     still forced green via `0 >= 0`.
 * Fix: a single pure helper, mirroring the neutral-for-null-or-zero convention this same file's
 * sibling component `PlayLifecycleCard.tsx` already uses one line away from this one (`n != null
 * && n > 0 ? "nh-deck-pos" : n != null && n < 0 ? "nh-deck-neg" : undefined`) — `undefined` lets
 * the tile fall back to `.nh-deck-trade-hero__metric .v`'s own default `color:
 * var(--dk-text-primary)` (a neutral ink, confirmed in globals.css — NOT green), so a missing or
 * flat value now reads visually neutral, matching its own flat/dash text.
 */
export function pnlToneClass(n: number | null | undefined): "nh-deck-pos" | "nh-deck-neg" | undefined {
  if (n == null || !Number.isFinite(n) || n === 0) return undefined;
  return n > 0 ? "nh-deck-pos" : "nh-deck-neg";
}

/** Persistent trade summary — dense hero visible across all tabs (0DTE). */
export function TradeSummaryHero({
  play,
  streamKind,
  markFlash,
  rankContext = null,
  nowMs = Date.now(),
}: {
  play: TerminalPlay;
  streamKind: string;
  markFlash?: boolean;
  rankContext?: ConvictionRankContext | null;
  nowMs?: number;
}) {
  const summary = tradeSummaryDisplay(play);
  const dollar = summary.dollarPnl;
  const dollarSign = dollar != null && dollar >= 0 ? "+" : "";
  const primary = playPrimaryEvent(play);
  const freshness = playFreshnessDisplay(play, nowMs, primary.iso);
  const status = playStatusDisplay(play.status);
  const ageLabel = freshness.compactAge ?? "—";
  const swingHeadline = play.horizon === "SWING" || play.horizon === "LEAPS" ? playContractHeadline(play) : null;

  return (
    <header className="nh-deck-trade-hero nh-deck-trade-hero-dense" aria-label="Selected trade summary">
      <div className="nh-deck-trade-hero__headrow">
        <div className="nh-deck-trade-hero__identity">
          {swingHeadline ? (
            <>
              <span className="nh-deck-trade-hero__tk nh-deck-trade-hero__tk-contract">{swingHeadline}</span>
              <span className={clsx("nh-deck-trade-hero__dir", play.direction === "LONG" ? "long" : "short")}>
                {summary.direction}
              </span>
            </>
          ) : (
            <>
              <span className="nh-deck-trade-hero__tk">{summary.ticker}</span>
              <span className={clsx("nh-deck-trade-hero__dir", play.direction === "LONG" ? "long" : "short")}>
                {summary.direction}
                {summary.origin ? ` • ${summary.origin}` : ""}
              </span>
            </>
          )}
          <StatusPill label={status.label} tone={status.tone} />
        </div>
        <ConfidenceBadge play={play} hero className="nh-deck-trade-hero__conf-badge" />
      </div>

      <div className="nh-deck-trade-hero__chips">
        {!swingHeadline && <span className="nh-deck-trade-hero__chip">{summary.horizonLabel}</span>}
        {!swingHeadline && <span className="nh-deck-trade-hero__chip contract">{summary.contract}</span>}
        {swingHeadline && summary.grade && (
          <span className="nh-deck-trade-hero__chip">Grade {summary.grade}</span>
        )}
        {swingHeadline && play.entry != null && (
          <span className="nh-deck-trade-hero__chip">Entry ${play.entry.toFixed(2)}</span>
        )}
        {rankContext?.isHighestToday && (
          <span className="nh-deck-trade-hero__chip orig">Highest today</span>
        )}
      </div>

      <div className="nh-deck-trade-hero__metrics" aria-label="Live trade metrics">
        <div className="nh-deck-trade-hero__metric is-primary">
          <span className="k">Current</span>
          <span
            className={clsx(
              "v",
              markFlash && "neon",
              pnlToneClass(dollar != null ? dollar : summary.currentPct),
            )}
          >
            {dollar != null && play.entry != null
              ? `${dollarSign}${usd(dollar)}`
              : summary.currentPct != null
                ? formatReturnPct(summary.currentPct)
                : "—"}
          </span>
        </div>
        <div className="nh-deck-trade-hero__metric">
          <span className="k">Peak</span>
          <span className={clsx("v", pnlToneClass(summary.peakPct))}>
            {summary.peakPct != null ? formatReturnPct(summary.peakPct) : "—"}
          </span>
        </div>
        <div className="nh-deck-trade-hero__metric">
          {/* Canonical location for the thesis-strength/conviction number (Night Hawk panel
              declutter, docs/audit/FINDINGS.md 2026-08-05): previously this tile showed
              `convictionDisplay(play).score` (== `summary.confidence`, effectively `play.score`
              since `play.confidence` is never populated by any adapter) — a STATIC entry-time
              score that is ALSO rendered right above in `ConfidenceBadge` (grade + strength bar +
              same score, headrow). Meanwhile the Thesis tab's `ThesisStrengthBlock` and the
              Management tab's `ManagementActionCard` both rendered `thesisHealth.health` — a LIVE,
              decaying number — under yet another label ("Conviction" / "Confidence") in yet
              another tab. Consolidated to ONE canonical number in ONE canonical place: this tile
              now shows the LIVE thesis-health strength (falling back to the static score only when
              no thesisHealth is wired, e.g. Legacy/WATCH rows), labeled "Thesis Strength", and the
              other two renders were removed (see ThesisStrengthBlock removal + ManagementActionCard
              below). The static entry score keeps its own home in `ConfidenceBadge` — a genuinely
              different, non-live measure, not touched. */}
          <span className="k">Thesis Strength</span>
          <span className="v">{thesisStrengthPct(play) ?? summary.confidence ?? "—"}</span>
        </div>
        <div className="nh-deck-trade-hero__metric">
          <span className="k">Rank</span>
          <span className="v">
            {rankContext ? `#${rankContext.rank}` : "—"}
            {rankContext ? <span className="nh-deck-trade-hero__rank-den"> / {rankContext.total}</span> : null}
          </span>
        </div>
        <div className="nh-deck-trade-hero__metric">
          <span className="k">Age</span>
          <span className="v nh-deck-trade-hero__age">
            {play.status !== "CLOSED" ? (
              <AgeDecayBadge
                compactAge={ageLabel}
                decayTone={freshness.decayTone}
                pulse={freshness.pulse}
              />
            ) : (
              "Closed"
            )}
          </span>
        </div>
      </div>

      <PlayLifecycleStrip play={play} />
    </header>
  );
}

/** Market context chips — shown when greeks are unavailable. */
export function MarketContextRow({ play }: { play: TerminalPlay }) {
  const items = marketContextItems(play);
  if (items.length === 0) return null;
  return (
    <div className="nh-deck-mkt-ctx" aria-label="Market context">
      <span className="nh-deck-mkt-ctx__title">Market Context</span>
      <div className="nh-deck-mkt-ctx__grid">
        {items.map((item) => (
          <div key={item.label} className={clsx("nh-deck-mkt-ctx__cell", `is-${item.tone}`)}>
            <span className="nh-deck-mkt-ctx__label">{item.label}</span>
            <span className="nh-deck-mkt-ctx__val">{item.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ThesisExpectedMove({ play }: { play: TerminalPlay }) {
  const move = expectedMovePct(play);
  const risk = riskUnitLabel(play);
  if (move == null && risk == null) return null;
  return (
    <section className="nh-deck-thesis-move" aria-label="Expected move and risk">
      <div className="nh-deck-thesis-move__grid">
        <div className="nh-deck-thesis-move__cell">
          <span className="k">Expected Move</span>
          <span className={clsx("v", move != null && move >= 0 && "nh-deck-pos")}>
            {move != null ? `+${move}%` : "—"}
          </span>
        </div>
        <div className="nh-deck-thesis-move__cell">
          <span className="k">Risk</span>
          <span className="v">{risk ?? "—"}</span>
        </div>
      </div>
    </section>
  );
}

/** Entry-centered MAE/MFE bar + journey spine — replaces the old premium line chart. */
export function TradeExcursionGraphic({
  play,
  markFlash = false,
}: {
  play: TerminalPlay;
  markFlash?: boolean;
}) {
  const closed = play.status === "CLOSED";
  // BUG FIX (Ask Largo standing mandate, 2026-10-24): this used to be a standalone
  // `play.exitPnlPct ?? play.pnlPct` ternary — a simpler reimplementation of "realized P&L on a
  // closed position" that skipped the as-managed trim-scale blend `closedRealizedPct`
  // (play-card-lifecycle.ts) already applies for a `closedReason === "stopped"` row with armed
  // trim tranches and no recorded `exitPnlPct`. Both render in the SAME panel for the SAME play
  // (ZeroDteCommandPanel.tsx's "Trade outcome" section computes `closedRealizedPct(play)` a few
  // lines above where this component renders) — the two could disagree on a closed position's
  // headline P&L number. Routing through the one canonical function keeps them in sync.
  //
  // BUG FIX (Ask Largo standing mandate — live-audit confirmed finding, 2026-11-09): a sibling
  // instance of the SAME within-panel-contradiction class the comment above already fixed for
  // CLOSED rows, left open for a still-OPEN SWING TRIM row. ZeroDteCommandPanel.tsx's verdict-band
  // headline (#7834) was fixed to show the BLENDED whole-position P&L (`blendedTrimPnlPct`) once a
  // trim tranche has banked, but this component mounts in the SAME panel for the SAME play
  // (`hasEntry && !isCandidate` renders `TradeExcursionGraphic` right below the verdict band) and
  // still read `legacyPrimaryPnlPct(play)` — the raw, unblended return on the open runner leg
  // only. Live repro carried over from #7834 (SWING:APP/positionId 2397, entry $17.34, mark
  // $98.00, one tranche fired at the +100%/50% rung): the verdict band now shows the correct
  // blended +282.6% while this "Current" stat, two inches below it in the same card, showed the
  // raw +465.2% — the exact contradiction #6619 fixed for the CLOSED case, reopened here for the
  // OPEN-TRIM case. Scoped to `play.horizon === "SWING"` only, mirroring #7834's own scoping
  // rationale exactly (a 0DTE TRIM row's `pnlPct` comes from a different, unaudited server-side
  // path) — `blendedTrimPnlPct` is additionally a no-op (null) whenever nothing has fired yet, so
  // a fully-OPEN/HOLD SWING position is provably unaffected.
  const currentPct = closed
    ? closedRealizedPct(play)
    : play.horizon === "SWING"
      ? blendedTrimPnlPct(play.pnlPct, play.exitPolicy?.trim_levels) ?? legacyPrimaryPnlPct(play)
      : legacyPrimaryPnlPct(play);
  const worst = legacyPrimaryTroughPct(play);
  const best = legacyPrimaryPeakPct(play);
  const layout = entryCenteredExcursionLayout(worst, best, currentPct, { closed });

  if (!layout) return null;

  const entryUsd =
    play.entry != null && Number.isFinite(play.entry) ? `$${play.entry.toFixed(2)}` : "—";

  return (
    <section className="nh-deck-excursion-graphic" aria-label="Trade excursion">
      <div className="nh-deck-excursion-graphic__stats">
        <div className="nh-deck-excursion-graphic__stat">
          <span className="k">Entry</span>
          <span className="v">{entryUsd}</span>
          <span className="s">0%</span>
        </div>
        <div className="nh-deck-excursion-graphic__stat">
          <span className="k">Peak</span>
          <span className={clsx("v", signColorClass(layout.best))}>{formatExcursionPct(layout.best)}</span>
        </div>
        <div className="nh-deck-excursion-graphic__stat">
          <span className="k">{closed ? "Close" : "Current"}</span>
          <span
            className={clsx(
              "v",
              markFlash && "neon",
              currentPct != null ? signColorClass(currentPct) : "flat",
            )}
          >
            {currentPct != null ? formatExcursionPct(currentPct) : "—"}
          </span>
        </div>
      </div>

      <div className="nh-deck-excursion-graphic__bar-head">
        <span>Worst</span>
        <span>Entry</span>
        <span>Best</span>
      </div>
      <div className="nh-deck-excursion-graphic__bar" role="img" aria-hidden>
        <div className="nh-deck-excursion-graphic__bar-fill" />
        <span className="nh-deck-excursion-graphic__bar-zero" style={{ left: "50%" }} aria-hidden />
        {layout.markers.map((m) => (
          <div
            key={m.key}
            className={clsx(
              "nh-deck-excursion-graphic__marker",
              `is-${m.key}`,
              m.key === "current" && markFlash && "is-flash",
            )}
            style={{ left: `${m.posPct}%` }}
          >
            <span className={clsx("nh-deck-excursion-graphic__dot", signColorClass(m.pct))} />
            <span className={clsx("nh-deck-excursion-graphic__marker-lab", signColorClass(m.pct))}>
              {m.label}
            </span>
            <span className={clsx("nh-deck-excursion-graphic__marker-val", signColorClass(m.pct))}>
              {formatExcursionPct(m.pct)}
            </span>
          </div>
        ))}
      </div>

      <p className="nh-deck-excursion-graphic__note">
        Excursion from entry — latched best/worst marks, not tick-by-tick history.
      </p>
    </section>
  );
}

function StrengthBar({
  pct,
  className = "",
  animate = true,
}: {
  pct: number | null;
  className?: string;
  animate?: boolean;
}) {
  const fills = strengthBarSegmentFills(pct);
  const val = pct ?? 0;
  return (
    <div
      className={`nh-deck-strength-bar ${className}`.trim()}
      role="meter"
      aria-valuenow={pct ?? undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={pct != null ? `${val}% strength` : "Strength unavailable"}
    >
      {fills.map((filled, i) => (
        <span
          key={i}
          className={clsx(
            "nh-deck-strength-bar__block",
            filled && "is-filled",
            animate && "is-animated",
          )}
          style={animate ? { animationDelay: `${i * 45}ms` } : undefined}
        />
      ))}
    </div>
  );
}

export function ConvictionHero({ play }: { play: TerminalPlay }) {
  const conviction = convictionDisplay(play);
  const strength = thesisStrengthPct(play) ?? conviction.score;
  return (
    <section className="nh-deck-conviction" aria-label="Conviction">
      <div className="nh-deck-conviction__label">Conviction</div>
      <div className="nh-deck-conviction__row">
        <div className="nh-deck-conviction__grade">{conviction.grade ?? "—"}</div>
        <div className="nh-deck-conviction__score">
          <span className="nh-deck-conviction__score-num">
            {conviction.score ?? "—"}
          </span>
          <span className="nh-deck-conviction__score-denom">/{conviction.max}</span>
        </div>
      </div>
      <StrengthBar pct={strength} className="nh-deck-conviction__battery" />
    </section>
  );
}

// NOTE: `ThesisStrengthBlock` (Thesis-tab "Conviction" % — `thesisStrengthPct(play)`, i.e.
// `thesisHealth.health`) was removed here (Night Hawk panel declutter, docs/audit/FINDINGS.md
// 2026-08-05). It carried no content beyond that single %, and that % is now the hero's canonical
// "Thesis Strength" tile (see `TradeSummaryHero` above) — always visible regardless of tab, so a
// second identical rendering buried in the collapsible Thesis tab added nothing but confusion
// ("which number do I trust — the one on top, or the one in the tab?"). `thesisStrengthPct` itself
// is untouched (pure, still exported, still unit-tested in terminal-display.test.ts) — this was a
// presentation-layer removal only, not a math change.

/** ONE merged checklist — replaces the prior three separate renders that described
 *  overlapping/related gate-and-scoring state under three different label taxonomies
 *  (`EngineChecklistPanel`'s 5-row list, `ConfluenceGrid`'s 6-cell grid, and the "Conviction
 *  tier breakdown" list built from `play.tierFactors`). Section 1 (pillar checks) fires for
 *  0DTE plays with thesis-health wired; Section 2 (tier factors) fires for Legacy plays with a
 *  pinned tier blob — the two data sources are mutually exclusive per play today (see
 *  docs/audit/FINDINGS.md 2026-08-04), so in practice a given play shows exactly one section,
 *  but both live in this single component/taxonomy instead of three separate render sites.
 *  Renders nothing when neither source has data (never an empty shell). */
export function ThesisChecklistPanel({ play }: { play: TerminalPlay }) {
  const pillarItems = unifiedChecklist(play);
  const hasPillarSignal = pillarItems.some((item) => item.ok !== null);
  const tierFactors = play.tierFactors ?? [];

  if (!hasPillarSignal && tierFactors.length === 0) return null;

  return (
    <section className="nh-deck-engine-check" aria-label="Engine checklist">
      <h4 className="nh-deck-premium__heading">Engine Checklist</h4>
      {hasPillarSignal && (
        <div className="nh-deck-confluence__grid">
          {pillarItems.map((item) => (
            <div
              key={item.label}
              className={clsx(
                "nh-deck-confluence__cell",
                item.ok === true && "is-pass",
                item.ok === false && "is-fail",
                item.ok == null && "is-na",
              )}
            >
              <span className="nh-deck-confluence__mark">
                {item.ok === true ? "✓" : item.ok === false ? "✕" : "—"}
              </span>
              <span className="nh-deck-confluence__name">{item.label}</span>
            </div>
          ))}
        </div>
      )}
      {tierFactors.length > 0 && (
        <div className="nh-deck-tierfactors" style={hasPillarSignal ? { marginTop: 10 } : undefined}>
          <div className="nh-deck-tierfactors-hd">
            <span className="nh-deck-tierfactors-lb">Merit tier · graded at publish</span>
            <span className="nh-deck-tierfactors-val">tier {play.tierLabel ?? "?"}</span>
          </div>
          <ul className="nh-deck-tierfactors-list">
            {tierFactors.map((f, i) => (
              <li key={`${f.label}-${i}`} className="nh-deck-tierfactor">
                <span className={`nh-deck-tierfactor-dir ${f.direction}`}>
                  {f.direction === "up" ? "▲" : "▼"} {f.label}
                </span>
                <span className="nh-deck-tierfactor-detail">{f.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

export function ManagementActionCard({
  play,
  recommendation,
  progress,
}: {
  play: TerminalPlay;
  recommendation: Recommendation;
  progress: number | null;
}) {
  const action = managementActionDisplay(play, recommendation, progress);
  // The 15:50-ET "Decision Window" countdown is a 0DTE-ONLY same-session discipline (flat by the
  // hard exit THIS session) — a Swing position runs 2-30 days, so a same-day countdown would be
  // flatly false. The verb/size/urgency banner + reason + confidence rows above are horizon-agnostic
  // (extended to Swing 2026-08-05, docs/audit/FINDINGS.md) and render for both; only this clock
  // section is conditional. No swing-side "days remaining" substitute is shown — a Swing play has
  // no pinned hard-exit instant to count down to (unlike 0DTE's fixed 15:50 ET), so a fabricated
  // countdown would be dishonest; the Thesis tab's swing-status line covers the "why hold" context.
  const showsClock = play.horizon === "ZERO_DTE";
  const [minutesRemaining, setMinutesRemaining] = useState<number | null>(null);

  useEffect(() => {
    if (!showsClock) return;
    const tick = () => {
      const { hour, minute } = etNowParts();
      const clock = timeStopClock(hour * 60 + minute);
      setMinutesRemaining(clock.minutes_remaining);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [showsClock]);

  const windowLabel = useMemo(
    () => (minutesRemaining != null ? decisionWindowLabel(minutesRemaining) : null),
    [minutesRemaining],
  );

  return (
    <section className="nh-deck-action-card" aria-label="Recommended action">
      <div className="nh-deck-action-card__banner">Recommended Action</div>
      <div className="nh-deck-action-card__primary">
        <span className="nh-deck-action-card__verb">{action.verb}</span>
        {action.sizePct != null ? (
          <span className="nh-deck-action-card__size">{action.sizePct}%</span>
        ) : null}
        <span className="nh-deck-action-card__now">{action.urgency}</span>
      </div>
      <div className="nh-deck-action-card__meta">
        <div className="nh-deck-action-card__row">
          <span className="nh-deck-action-card__key">Reason</span>
          <span className="nh-deck-action-card__val">{action.reason}</span>
        </div>
        {/* `action.probabilityPct` (labeled "Confidence" here) was removed from this render
            (Night Hawk panel declutter, docs/audit/FINDINGS.md 2026-08-05): for the common
            HOLD/TRIM path it is `thesisHealth.health` verbatim (`actionProbability` in
            terminal-display.ts returns it unchanged), and for SELL it is `100 - health` — still
            the SAME underlying field, just complemented. That number is now the hero's canonical
            "Thesis Strength" tile, always visible above every tab including this one — showing it
            a 2nd time here (a 3rd rendering counting the old Thesis-tab block) added no new
            information, only a risk that the two numbers drift/disagree in a future refactor.
            `action.probabilityPct` itself is untouched (still computed, still unit-tested) in case
            a future consumer needs the SELL-complemented framing specifically. */}
      </div>
      {showsClock && (
        <div className="nh-deck-action-card__window">
          <span className="nh-deck-action-card__window-label">Decision Window</span>
          <span className="nh-deck-action-card__window-clock">
            {windowLabel ? (
              <>
                {windowLabel.mins}m <span className="nh-deck-action-card__window-sep" /> {windowLabel.secs}s
              </>
            ) : (
              "—"
            )}
          </span>
        </div>
      )}
    </section>
  );
}

export function VisualTrimLadder({ play }: { play: TerminalPlay }) {
  const rungs = trimLadderVisual(play.exitPolicy, play.runnerProfile?.targetPct ?? null);
  if (rungs.length === 0) return null;
  return (
    <section className="nh-deck-trim-visual" aria-label="Trim ladder">
      <h4 className="nh-deck-premium__heading">Trim Ladder</h4>
      <div className="nh-deck-trim-visual__list">
        {rungs.map((rung) => (
          <div key={rung.label} className={clsx("nh-deck-trim-visual__rung", `is-${rung.state}`)}>
            <div className="nh-deck-trim-visual__head">
              <span className="nh-deck-trim-visual__label">{rung.label}</span>
              <span className="nh-deck-trim-visual__state">
                {rung.state === "banked"
                  ? "BANKED"
                  : rung.state === "live"
                    ? "LIVE"
                    : "—"}
              </span>
            </div>
            <StrengthBar pct={Math.round(rung.fill * 100)} animate={false} />
          </div>
        ))}
      </div>
    </section>
  );
}

export function TradeOutcomePanel({ play }: { play: TerminalPlay }) {
  const outcome = tradeOutcomeDisplay(play);
  const closePct = outcome.closePct;
  const mfeCapture = outcome.mfeCapturePct;
  const bestPct = outcome.bestPct;
  const worstPct = outcome.worstPct;

  return (
    <section className="nh-deck-outcome" aria-label="Trade outcome">
      <div className={clsx("nh-deck-outcome__banner", `is-${outcome.verdict.toLowerCase()}`)}>
        {outcome.verdict === "OPEN" ? "LIVE" : outcome.verdict}
      </div>
      {/*
       * BUG FIX (Ask Largo standing mandate, round 558, 2026-11-14 — sibling of round 556/557's
       * tone-vs-text contradiction fixes, #7968/#7971): this used to build its own "+"/"" sign
       * prefix locally with a strict `n >= 0 ? "+" : ""` check and `.toFixed(0)`, which rendered
       * a bullish-looking "+0%" at exactly 0 — directly contradicting the `FLAT` verdict banner
       * `tradeOutcomeDisplay` already computes for this exact case (`p > 0 ? "WIN" : p < 0 ?
       * "LOSS" : "FLAT"`, terminal-display.ts). Replaced with `signPct` (PlayTerminal.tsx) — the
       * established convention this codebase already uses for the identical Peak/Trough shape
       * (its own doc comment names this component by name) and already zero-tested
       * (`signPct(0) === "0%"`, play-terminal-signpct.test.ts) — so a flat close/peak/trough now
       * reads "0%" with no sign, matching the FLAT banner instead of fighting it. The color class
       * below was already correct (strict `> 0`/`< 0`, no `nh-deck-pos` at exactly 0) — only the
       * TEXT's sign prefix had the bug, the mirror image of round 556/557's color-only bugs.
       */}
      <div
        className={clsx(
          "nh-deck-outcome__close",
          (closePct ?? 0) > 0 && "nh-deck-pos",
          (closePct ?? 0) < 0 && "nh-deck-neg",
        )}
      >
        {signPct(closePct)}
      </div>
      {outcome.verdict !== "OPEN" && (bestPct != null || worstPct != null || mfeCapture != null) && (
        <div className="nh-deck-outcome__excursion" aria-label="Excursion and capture">
          {bestPct != null && (
            <span className="nh-deck-outcome__peak">Peak {signPct(bestPct)}</span>
          )}
          {mfeCapture != null && bestPct != null && bestPct > 0 && (
            <span className="nh-deck-outcome__capture">
              Captured {mfeCapture.toFixed(0)}% of peak
            </span>
          )}
          {worstPct != null && (
            <span className="nh-deck-outcome__trough">Trough {signPct(worstPct)}</span>
          )}
        </div>
      )}
    </section>
  );
}
