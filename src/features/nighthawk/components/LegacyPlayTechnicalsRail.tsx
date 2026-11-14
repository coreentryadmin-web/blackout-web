"use client";

import { clsx } from "clsx";
import type { TerminalPlay } from "@/features/nighthawk/command-deck/types";
import { fmtPct } from "@/lib/fmt-money";
import { targetReachabilityNote } from "@/features/nighthawk/lib/target-reachability";
import {
  legacyMorningHeadline,
  legacyScorecardLine,
  legacyTopFactors,
  legacyWhyPickedSummary,
} from "@/features/nighthawk/lib/legacy-board-detail-copy";
import {
  LegacyDetailBullet,
  LegacyDetailBullets,
  LegacyDetailProse,
  LegacyDetailSection,
} from "@/features/nighthawk/components/legacy-board-detail-primitives";
import type { LegacyBoardTableRow } from "@/features/nighthawk/lib/legacy-board-table-utils";
import { ThesisChecklistPanel } from "@/features/nighthawk/command-deck/TerminalPremiumPanels";

function factorTone(points: number): "up" | "down" | "muted" | undefined {
  if (points > 0) return "up";
  if (points < 0) return "down";
  return "muted";
}

/**
 * BUG FIX (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep, follow-up
 * to the round 556 fix immediately below for the "Stock peak"/"Stock trough" bullets). Round 556
 * fixed the EXACT-zero case (an exactly-flat 0.0% painting a hard up/down arrow) by routing
 * "Stock peak" through `factorTone` and giving "Stock trough" a three-way shape — but both still
 * call `factorTone(play.stockPeakPct)` / `play.stockTroughPct < 0 ? "down" : "muted"` on the RAW
 * `stockPeakPct`/`stockTroughPct` (already rounded to 2dp upstream by `use-legacy-quotes.ts`'s
 * `round2`, but that's a FINER precision than this bullet's own `.toFixed(1)` display), while the
 * TEXT separately truncates that same raw value to 1dp. A genuinely reachable near-zero 2dp value
 * (e.g. stockPeakPct = -0.03, a session high barely above entry that has since round-tripped to
 * just below it) renders flat "−0.0%" text (native `toFixed` preserves the original sign even
 * once the rounded magnitude is exactly zero) while still painting a decisive "down" (red) arrow
 * — the identical contradiction round 556 closed for the EXACT-zero case, still open for the
 * NEAR-zero one. `pctToneAt1dp` shares `fmtPct`'s exact 1dp rounding so tone and text can never
 * disagree again, for either bullet.
 */
function pctToneAt1dp(n: number): "up" | "down" | "muted" {
  const rounded = (Math.sign(n) * Math.round(Math.abs(n) * 10)) / 10;
  if (rounded > 0) return "up";
  if (rounded < 0) return "down";
  return "muted";
}

/**
 * BUG FIX (Ask Largo standing mandate, round 556, 2026-11-14 — same tone-vs-text contradiction
 * class as #7945/#7946/#7947/#7948/#7955/#7966/#7968): the "Stock peak" bullet below used to
 * decide its `tone` with a strict `play.stockPeakPct >= 0 ? "up" : "down"` split and no neutral
 * branch — painting an exactly-flat (0.0%) session-high "up" (green), even though its own
 * sibling bullet three lines down ("Stock trough") already uses the correct three-way shape for
 * the identical threshold (`play.stockTroughPct < 0 ? "down" : "muted"`), and this very file
 * already defines `factorTone` above with the same correct shape for scoring factors. A stock
 * peak of exactly 0.0% is a routine, reachable state — it is the value right after entry, before
 * the underlying has ticked in either direction (`use-legacy-quotes.ts`'s `stockPeakPct:
 * round2(peak)` tracks the session high since entry, which starts at 0 and only ever moves
 * once price moves). Reusing `factorTone` here (`>0` up / `<0` down / else muted) makes "Stock
 * peak" consistent with both its own file-local sibling conventions instead of inventing a third
 * shape.
 */

export function LegacyPlayTechnicalsRail({ row }: { row: LegacyBoardTableRow | null }) {
  if (!row) return null;

  const play: TerminalPlay = row.play;
  const factors = legacyTopFactors(play, 12);
  const reachability =
    play.targetAtrMultiple != null ? targetReachabilityNote(play.targetAtrMultiple) : null;
  const morningLine = legacyMorningHeadline(play);
  const tierFactors = play.tierFactors ?? [];

  return (
    <footer className="legacy-board-technicals" aria-label={`${row.ticker} pick reasoning and technicals`}>
      <div className="legacy-board-technicals-head">
        <span className="legacy-board-technicals-ticker">{row.ticker}</span>
        <span className="legacy-board-technicals-sub">
          Pick reasoning · flows · levels · gates
        </span>
        {row.rank != null ? (
          <span className="legacy-board-technicals-badge">Rank #{row.rank}</span>
        ) : null}
        {play.tierLabel ? (
          <span className="legacy-board-technicals-badge">Tier {play.tierLabel}</span>
        ) : null}
        {play.score > 0 ? (
          <span className="legacy-board-technicals-badge">Score {play.score}</span>
        ) : null}
        {play.gatePromoted ? (
          <span className="legacy-board-technicals-badge is-warn">Gate promoted</span>
        ) : null}
        {play.playType ? (
          <span className="legacy-board-technicals-badge">{play.playType.toUpperCase()}</span>
        ) : null}
      </div>

      <div className="legacy-board-technicals-grid">
        <LegacyDetailSection title="Why we picked it" className="legacy-board-technicals-col">
          <LegacyDetailProse>{legacyWhyPickedSummary(play)}</LegacyDetailProse>
          <LegacyDetailBullets>
            {play.direction ? (
              <LegacyDetailBullet
                label="Direction"
                value={play.direction}
                sub={play.regime ?? undefined}
              />
            ) : null}
            {play.confluence != null ? (
              <LegacyDetailBullet label="Confluence" value={`${play.confluence} confirming signals`} />
            ) : null}
            {play.keySignal?.trim() ? (
              <LegacyDetailBullet label="Key signal" value={play.keySignal.trim()} />
            ) : null}
            {play.sector ? <LegacyDetailBullet label="Sector" value={play.sector} /> : null}
            {play.whyNow?.label ? (
              <LegacyDetailBullet label="Trigger" value={play.whyNow.label} />
            ) : null}
            {play.flowStreakDays != null && play.flowStreakDays > 0 ? (
              <LegacyDetailBullet label="Flow streak" value={`${play.flowStreakDays} sessions`} tone="up" />
            ) : null}
            {play.discoveryOrigin?.includes("FLOW") ? (
              <LegacyDetailBullet label="Discovery" value="FLOW accumulation" />
            ) : null}
            {legacyScorecardLine(play) ? (
              <LegacyDetailBullet label="Track record" value={legacyScorecardLine(play)!} />
            ) : null}
            {play.riskNote?.trim() ? (
              <LegacyDetailBullet label="Risk" value={play.riskNote.trim()} tone="warn" />
            ) : null}
            {play.pulledReason ? (
              <LegacyDetailBullet label="Pulled" value={play.pulledReason} tone="down" />
            ) : null}
          </LegacyDetailBullets>
        </LegacyDetailSection>

        <LegacyDetailSection title="Scoring factors" className="legacy-board-technicals-col">
          {factors.length > 0 ? (
            <LegacyDetailBullets>
              {factors.map((f) => (
                <LegacyDetailBullet
                  key={f.label}
                  label={f.label}
                  value={`${f.points > 0 ? "+" : ""}${f.points}`}
                  tone={factorTone(f.points)}
                />
              ))}
            </LegacyDetailBullets>
          ) : play.score > 0 ? (
            <LegacyDetailProse>Composite score {play.score} — factor breakdown not pinned.</LegacyDetailProse>
          ) : (
            <LegacyDetailProse>No scored factors on this edition.</LegacyDetailProse>
          )}
          {tierFactors.length > 0 ? (
            <LegacyDetailBullets className="legacy-detail-bullets--tier">
              {tierFactors.slice(0, 6).map((f, i) => (
                <LegacyDetailBullet
                  key={`${f.label}-${i}`}
                  label={f.label}
                  value={f.direction === "up" ? "▲" : "▼"}
                  sub={f.detail}
                  tone={f.direction === "up" ? "up" : "down"}
                />
              ))}
            </LegacyDetailBullets>
          ) : null}
        </LegacyDetailSection>

        <LegacyDetailSection title="Levels & technicals" className="legacy-board-technicals-col">
          <LegacyDetailBullets>
            {play.stopLevel ? <LegacyDetailBullet label="Support / stop" value={play.stopLevel} tone="down" /> : null}
            {play.entryRange ? <LegacyDetailBullet label="Entry band" value={play.entryRange} /> : null}
            {play.targetLevel ? (
              <LegacyDetailBullet label="Resistance / target" value={play.targetLevel} tone="up" />
            ) : null}
            {play.ivRank != null ? (
              <LegacyDetailBullet label="IV rank" value={`${Math.round(play.ivRank)}`} />
            ) : null}
            {play.targetAtrMultiple != null ? (
              <LegacyDetailBullet label="Target reach" value={`${play.targetAtrMultiple.toFixed(1)}× ATR`} />
            ) : null}
            {reachability ? <LegacyDetailBullet label="Reachability" value={reachability} tone="warn" /> : null}
            {play.stockPeakPct != null ? (
              <LegacyDetailBullet
                label="Stock peak"
                value={fmtPct(play.stockPeakPct, 1)}
                tone={pctToneAt1dp(play.stockPeakPct)}
              />
            ) : null}
            {play.stockTroughPct != null ? (
              <LegacyDetailBullet
                label="Stock trough"
                value={fmtPct(play.stockTroughPct, 1)}
                tone={pctToneAt1dp(play.stockTroughPct)}
              />
            ) : null}
          </LegacyDetailBullets>
        </LegacyDetailSection>

        <LegacyDetailSection title="Gates & checks" className="legacy-board-technicals-col">
          <LegacyDetailBullets>
            {morningLine ? (
              <LegacyDetailBullet
                label="Pre-market"
                value={morningLine}
                tone={
                  play.morningStatus === "CONFIRMED"
                    ? "up"
                    : play.morningStatus === "DEGRADED"
                      ? "warn"
                      : play.morningStatus === "INVALIDATED"
                        ? "down"
                        : "muted"
                }
              />
            ) : null}
            {play.gates.length > 0 ? (
              play.gates.map((g) => (
                <LegacyDetailBullet
                  key={g.label}
                  label={g.label}
                  value={g.ok ? "Pass" : "Caveat"}
                  tone={g.ok ? "up" : "down"}
                />
              ))
            ) : play.gatePromoted ? (
              <LegacyDetailBullet
                label="Publish"
                value="Promoted as best available — validate levels"
                tone="warn"
              />
            ) : (
              <LegacyDetailBullet label="Publish gates" value="Cleared standard funnel" tone="up" />
            )}
            {play.thesisBreak?.level === "warn" && play.thesisBreak.note ? (
              <LegacyDetailBullet label="Caveat" value={play.thesisBreak.note} tone="warn" />
            ) : null}
            {play.premiumCapOk === false ? (
              <LegacyDetailBullet label="Premium cap" value="Above desk cap at publish" tone="down" />
            ) : null}
          </LegacyDetailBullets>
          {tierFactors.length === 0 ? (
            <div className="legacy-board-technicals-checklist">
              <ThesisChecklistPanel play={play} />
            </div>
          ) : null}
        </LegacyDetailSection>
      </div>
    </footer>
  );
}
