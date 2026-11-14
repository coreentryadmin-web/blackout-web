"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { clsx } from "clsx";
import type { TerminalPlay } from "./types";
import { isZeroDteMarkStale, ZERODTE_MARK_STALE_MS, LEGACY_QUOTE_STALE_MS } from "@/lib/zerodte/marks-math";
import { etNowParts } from "@/features/nighthawk/lib/session";
import { dispatchGotoSwing } from "@/features/nighthawk/lib/goto-swing";
import { ZeroDteCommandPanel } from "./ZeroDteCommandPanel";
import { SwingLargoInsightsPanel } from "./SwingLargoInsightsPanel";
import { LegacyPlayDetailPanel } from "./LegacyPlayDetailPanel";
import { LegacyManageGeometry } from "./legacy-play-geometry";
import { CondorPanel, TimeStopClock } from "./play-terminal-shared";
import { ThesisRankCard } from "@/features/nighthawk/components/ThesisRankCard";
import { showsTimeStopClock, showsTrimScaleLadder } from "./terminal-guards";
import { managementFor } from "./adapters";
import { markStreamKind } from "./deck-session-ui";
import { legacyPrimaryPnlPct } from "@/features/nighthawk/lib/legacy-primary-pnl";
import { fmtPct, pctSign } from "@/lib/fmt-money";
import { useFlash, useSecondTick } from "./use-deck-live";
import { isZeroDtePremiumTerminal, swingStatusLine } from "./terminal-display";
import { etClock as formatEtClock } from "@/lib/et-clock";
import type { ConvictionRankContext } from "./deck-command-center";
import {
  ManagementActionCard,
  MarketContextRow,
  TradeExcursionGraphic,
  ThesisChecklistPanel,
  ThesisExpectedMove,
  pnlToneClass,
  TradeOutcomePanel,
  TradeSummaryHero,
  VisualTrimLadder,
} from "./TerminalPremiumPanels";

const PlayMarkHistoryChart = dynamic(
  () => import("@/features/nighthawk/components/PlayMarkHistoryChart").then((m) => m.PlayMarkHistoryChart),
  { ssr: false }
);

type Tab = "thesis" | "manage" | "pnl" | "timeline";

const GLAB: Record<string, string> = {
  delta: "Δ DELTA", gamma: "Γ GAMMA", theta: "Θ THETA", vega: "V VEGA", iv: "IV",
};

// BUG FOUND (Ask Largo standing mandate, 2026-09-20): mirrors `normalizeImpliedVol`
// (`src/lib/providers/options-snapshot.ts`) — that server-side helper exists specifically to
// catch a real provider placeholder (some expired/edge-row option snapshots return
// `implied_volatility` on the PERCENT scale, e.g. 20 = 2000%, instead of the normal DECIMAL
// scale, e.g. 0.20 = 20%) but had ZERO call sites anywhere in the app, including here: this
// greek strip formatted the raw `iv` straight through `Math.round(v * 100)`, so a placeholder
// would have rendered as "IV 2000%" on a live position. `options-snapshot.ts` is a heavy
// server-only module (Polygon fetch/rate-limiter chain) unsafe to import into this client
// component, so the guard is duplicated here — same small pure rule, same threshold, no
// import — rather than pulling server code into the client bundle. A real IV reading
// (including a genuine near-0% one) passes through completely unchanged.
const IV_DECIMAL_MAX = 5; // 500% — safely above any real decimal-scale option IV; see options-snapshot.ts's own constant.
function normalizeIvForDisplay(iv: number): number {
  if (iv <= 0) return iv;
  return iv >= IV_DECIMAL_MAX ? iv / 100 : iv;
}

function fmtGreek(k: string, v: number | null): string {
  if (v == null) return "—";
  if (k === "iv") return `${Math.round(normalizeIvForDisplay(v) * 100)}%`;
  if (k === "theta") return v.toFixed(2);
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
}

const usd = (n: number | null | undefined): string => (n != null ? `$${n.toFixed(2)}` : "—");
// ROUNDS BY MAGNITUDE, THEN REAPPLIES SIGN — plain `Math.round(n)` ties toward +Infinity
// (`Math.round(-2.5) === -2` but `Math.round(2.5) === 3`), a sign-biased asymmetry: a losing
// position's Peak/Trough chip (TradeOutcomePanel) or scorecard-hint average sitting exactly on a
// half-percent tie rendered a SMALLER magnitude than the identical-distance gain. Same bug class
// already fixed in `fmt-money.ts`'s `fmtPct` (2026-10-26), `round-floats.ts`, and
// `thermal/lib/gex-heatmap/shift-math.ts`'s `fmtShiftPercentForStrike` — this was an independent,
// un-migrated paste of the same formatter in the Night Hawk command deck.
export const signPct = (n: number | null | undefined): string => {
  if (n == null) return "—";
  const rounded = Math.sign(n) * Math.round(Math.abs(n));
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
};

function formatScorecardHint(s: { avg: number; n: number; scope?: "conviction_bucket" | "play" }): string {
  const n = Number.isFinite(s.n) ? s.n : 0;
  const bucket = s.scope === "conviction_bucket" ? " · tier bucket" : "";
  return `${signPct(s.avg)} avg · n=${n}${bucket}`;
}

/** ET wall-clock (HH:MM) for the why-now ribbon and deck row chips. Delegates to `@/lib/et-clock`
 *  so Largo C1 stamps (`YYYY-MM-DD HH:mm ET`) and ISO instants share one parser (#4152). */
export function etClock(iso: string | null | undefined): string | null {
  return formatEtClock(iso, { hour12: false, pad: true });
}

/** One-tap OCC copy control on the contract label — copies the exact OCC symbol to the clipboard.
 *  Pure client, accessible (real button, keyboard-focusable, aria-label, "Copied" feedback).
 *  Renders nothing when no OCC is on the row (graceful absence — never a dead/empty control). */
function OccCopy({ occ }: { occ: string | null | undefined }) {
  const [copied, setCopied] = useState(false);
  if (!occ) return null;
  const copy = () => {
    // navigator.clipboard is unavailable in insecure/legacy contexts — fail silently, never throw.
    void navigator.clipboard?.writeText(occ).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => {},
    );
  };
  return (
    <button
      type="button"
      className={clsx("nh-deck-occcopy", copied && "done")}
      onClick={copy}
      aria-label={copied ? `Copied OCC symbol ${occ}` : `Copy OCC symbol ${occ}`}
      title={occ}
    >
      {copied ? "✓ copied" : "⧉ OCC"}
    </button>
  );
}

/** Flash a cell when its value changes between renders — skip the first paint so mount doesn't
 *  neon-flash every static number (honest live-change feedback only). */
function GreekCell({ k, v }: { k: string; v: number | null }) {
  const flash = useFlash(v);
  // THETA is the 0DTE enemy — always highlight it (amber) so the decay cost reads at a glance;
  // a negative delta (a put's directional delta) still renders red.
  const theta = k === "theta";
  const neg = !theta && k === "delta" && (v ?? 0) < 0;
  return (
    <div className="nh-deck-gk">
      <div className="gl">{GLAB[k]}</div>
      <div className={clsx("gv", theta && "th", neg && "dn", flash && "neon")}>{fmtGreek(k, v)}</div>
    </div>
  );
}

function Bar({ pts }: { pts: number }) {
  const w = Math.max(2, Math.min(100, (Math.abs(pts) / 30) * 100));
  return <div className="bar"><i style={{ width: `${w}%` }} /></div>;
}

/** ⅓ / ½ etc — a compact fraction glyph for a tranche's share of the original position. */
function fractionGlyph(f: number): string {
  const map: Record<string, string> = { "0.33": "⅓", "0.34": "⅓", "0.50": "½", "0.25": "¼", "0.67": "⅔", "1.00": "ALL" };
  return map[f.toFixed(2)] ?? `${Math.round(f * 100)}%`;
}

export function PlayTerminal({
  play,
  sessionClosed = false,
  nowMs: nowMsProp,
  convictionRank = null,
  initialTab,
  onBack,
}: {
  play: TerminalPlay | null;
  /** Mobile-only "‹ back to plays" affordance — CSS hides the button entirely above the
   *  `.nh-deck` stacked-layout breakpoint (see globals.css), so passing it is a no-op on desktop. */
  onBack?: () => void;
  /** Board heat.state === CLOSED — right-rail must not claim LIVE/greeks after the session. */
  sessionClosed?: boolean;
  /**
   * Optional shared clock from a parent that already runs its own useSecondTick (e.g. CommandDeck) —
   * avoids a second, unsynchronized 1s setInterval ticking alongside the parent's when both mount
   * together. Falls back to this component's own tick so standalone callers are unaffected.
   */
  nowMs?: number;
  /** Engine conviction rank on today's full board (0DTE command deck). */
  convictionRank?: ConvictionRankContext | null;
  /** Test-only escape hatch: SSR renders whatever tab is selected at mount, and the real tab-switch
   *  effect (0DTE OPEN/HOLD/TRIM → Management) never runs under renderToStaticMarkup — there's no
   *  click simulation in that harness. Lets PlayTerminal.ssr.test.ts assert on Management/PnL tab
   *  markup (e.g. the Legacy stop/target dedup) without a DOM. Omit in real usage — defaults to
   *  the normal "thesis" first paint. */
  initialTab?: Tab;
}) {
  // DEAD-CODE CLEANUP (Ask Largo standing mandate, 2026-10-24): this comment used to say
  // "Tabbed horizons (Swing/Legacy/…)" — stale on both counts. `commandSinglePanel` (below)
  // already routes ZERO_DTE/SWING to ZeroDteCommandPanel, and `legacySinglePanel` unconditionally
  // routes every LEGACY play to LegacyPlayDetailPanel — so LEAPS is the only horizon that ever
  // reaches this tab bar / PnlPanel at all. See the LegacyPnlPanel removal below for the concrete
  // consequence of the stale claim (an entire function that could never render, discovered while
  // investigating what looked like a live display bug in it).
  // (Working 0DTE rows used to auto-switch to Management; that path was removed with the tab bar
  // in #2909 — do not reintroduce auto-switch for other horizons.)
  const [tab, setTab] = useState<Tab>(initialTab ?? "thesis");
  const [tabTouched, setTabTouched] = useState(false);
  useEffect(() => {
    if (play?.horizon === "ZERO_DTE") return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "1") { setTabTouched(true); setTab("thesis"); }
      else if (e.key === "2") { setTabTouched(true); setTab("manage"); }
      else if (e.key === "3") { setTabTouched(true); setTab("pnl"); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [play?.horizon]);
  // Hooks must run unconditionally (before any early return). Pause the internal tick when a
  // parent already supplies one (see the nowMs prop doc above) — the hook stays mounted (rules of
  // hooks) but its own setInterval never fires, so only one 1Hz timer runs for the whole deck.
  const markFlash = useFlash(play?.mark ?? null);
  const stockFlash = useFlash(play?.stockPrice ?? null);
  const internalNowMs = useSecondTick(nowMsProp === undefined);
  const nowMs = nowMsProp ?? internalNowMs;

  if (!play) {
    return (
      <div className="nh-deck-right">
        {onBack && (
          <button type="button" className="nh-deck-mobile-back" onClick={onBack}>
            ‹ Plays
          </button>
        )}
        <div className="nh-deck-empty">◂ select a play to break it down</div>
      </div>
    );
  }
  const g = play.greeks;
  // A CONDOR is a CREDIT structure closed by BUYING back — the directional "sell into the BID" fill
  // (a long-premium framing) is inverted for it, so the executable-fill lines are suppressed on condor
  // rows across the terminal. Its P&L IS the premium decay (pnlPct), which stays honest.
  const isCondor = play.isCondor === true;

  // ── Honest liveliness: the mark is LIVE only when it carries a fresh per-quote timestamp. A
  //    legacy SYNC mark (no timestamp) is unknown-age; a timestamp older than the stale window is
  //    STALE. We NEVER render a stale/sync mark under a confident green "LIVE" pulse. ──
  const asOfMs = play.markAsOf ? Date.parse(play.markAsOf) : NaN;
  const hasAsOf = Number.isFinite(asOfMs);
  const ageMs = hasAsOf ? Math.max(0, nowMs - asOfMs) : null;
  const isLegacy = play.horizon === "LEGACY";
  const staleThresholdMs = isLegacy ? LEGACY_QUOTE_STALE_MS : ZERODTE_MARK_STALE_MS;
  const stale = hasAsOf ? isZeroDteMarkStale(asOfMs, nowMs, staleThresholdMs) : false;
  const sync = play.markIsSync === true || (!hasAsOf && play.mark != null);
  const live = play.mark != null && hasAsOf && !stale;
  const streamKind = markStreamKind({
    live,
    sync,
    stale,
    playClosed: play.status === "CLOSED",
    sessionClosed: sessionClosed && play.horizon === "ZERO_DTE",
    hasMark: play.mark != null,
  });
  const ageLabel =
    ageMs == null
      ? null
      : ageMs < 1000
        ? "now"
        : ageMs < 60_000
          ? `${Math.round(ageMs / 1000)}s ago`
          : `${Math.round(ageMs / 60_000)}m ago`;
  const greeksLive = Boolean(
    g && (g.delta != null || g.gamma != null || g.theta != null || g.vega != null || g.iv != null),
  );
  const greeksOff = !live || !greeksLive || streamKind === "CLOSED";
  const premium = isZeroDtePremiumTerminal(play);
  /** 0DTE + SWING share the unified command panel (scale-out for swings, ratchet-only widgets gated inside). */
  const commandSinglePanel = play.horizon === "ZERO_DTE" || play.horizon === "SWING";
  const legacySinglePanel = play.horizon === "LEGACY";

  return (
    <div className={clsx("nh-deck-right", premium && "nh-deck-right-premium", (stale || streamKind === "CLOSED") && "nh-deck-dim")}>
      {onBack && (
        <button type="button" className="nh-deck-mobile-back" onClick={onBack}>
          ‹ Plays
        </button>
      )}
      {premium ? (
        <>
          <TradeSummaryHero
            play={play}
            streamKind={streamKind}
            markFlash={markFlash}
            rankContext={convictionRank}
            nowMs={nowMs}
          />
          <div className="nh-deck-stream nh-deck-stream-compact" title={streamKind === "CLOSED" ? "Session closed — showing last known marks" : undefined}>
            {streamKind === "LIVE" ? (
              <><span className="nh-deck-dot" /><span className="lv">LIVE</span></>
            ) : streamKind === "CLOSED" ? (
              <><span className="nh-deck-dot off" /><span className="cl">SESSION CLOSED</span></>
            ) : streamKind === "SYNC" ? (
              <><span className="nh-deck-dot sync" /><span className="sy">SYNC</span></>
            ) : streamKind === "STALE" ? (
              <><span className="nh-deck-dot off" /><span className="of">STALE</span></>
            ) : (
              <><span className="nh-deck-dot off" /><span className="of">—</span></>
            )}
            {" · mark "}
            <span className={clsx(markFlash && "neon", (stale || streamKind === "CLOSED") && "nh-deck-stale-mark")}>{usd(play.mark)}</span>
            {play.occ && <OccCopy occ={play.occ} />}
            {streamKind === "LIVE" && ageLabel && <span className="nh-deck-age"> · {ageLabel}</span>}
          </div>
        </>
      ) : (
        <>
      <div className="nh-deck-th">
        <span className="tk">{play.ticker} · {play.direction}</span>
        <span className="ct">{play.contract}<OccCopy occ={play.occ} /></span>
        <span className="nh-deck-cursor" aria-hidden />
        <span className="big"><div className="nh-deck-score">{play.scoreWithheld ? "—" : play.score}</div><div className="lab">SCORE</div></span>
      </div>

      <HeaderBadges play={play} />

      {play.horizon === "LEGACY" ? (
        <div className="nh-deck-stream">
          {play.stockPrice != null ? (
            <>
              {stale ? (
                <><span className="nh-deck-dot off" /><span className="of">STALE</span></>
              ) : (
                <><span className="nh-deck-dot" /><span className="lv">LIVE</span></>
              )}
              {" · "}{play.ticker}{" "}
              <span className={clsx((markFlash || stockFlash) && "neon", stale && "nh-deck-stale-mark")}>${play.stockPrice.toFixed(2)}</span>
              {legacyPrimaryPnlPct(play) != null ? (
                // BUG FIX (round 570, 2026-11-14): tone used to read the RAW legacyPrimaryPnlPct
                // sign while the text already used the sign-safe `fmtPct` below — the 2026-11-14
                // fix two branches down only fixed the TEXT (via fmtPct), not the TONE, so a value
                // that rounds to flat "0.0%" could still paint a decisive nh-deck-pos/neg badge.
                // `pctSign` shares fmtPct's exact rounding so tone and text can never disagree —
                // see fmt-money.ts's `pctSign` header for the full repro.
                <span className={clsx(pctSign(legacyPrimaryPnlPct(play), 1) === "pos" && "nh-deck-pos", pctSign(legacyPrimaryPnlPct(play), 1) === "neg" && "nh-deck-neg")}>
                  {" "}{fmtPct(legacyPrimaryPnlPct(play), 1)} from entry
                </span>
              ) : (play.status === "WATCH" || play.status === "SKIP") && play.stockMovePct != null ? (
                // BUG FIX (2026-11-01, 4th instance of the WATCH/SKIP-exclusion defect in this file
                // family): same root cause/fix as LegacyPlayDetailPanel.tsx's verdict band — no
                // position was ever entered, so `stockMovePct` is a hypothetical move, not P&L.
                // Reuses the exact "Since flag" framing instead of the "from entry" text above.
                //
                // BUG FIX (2026-11-14, same audit pass as LegacyPlayDetailPanel.tsx's sibling fix):
                // this and the branch above used to build their "+"/"" prefix off the RAW
                // signed value and hand that same raw value to a separate toFixed(1) — native
                // toFixed preserves the original sign even when the rounded magnitude is exactly
                // zero (`(-0.03).toFixed(1) === "-0.0"`), rendering a self-contradictory "-0.0%"
                // for a position/underlying that has barely moved. `fmtPct` rounds the magnitude
                // first and reapplies sign (src/lib/fmt-money.ts, fixed 2026-10-26).
                //
                // BUG FIX (round 570, 2026-11-14): that fix only covered the TEXT — the TONE
                // below still read the raw `play.stockMovePct`'s sign, so a value that rounds to
                // flat "0.0%" (e.g. -0.03) could still paint red/green. Switched to `pctSign`,
                // which shares fmtPct's exact rounding.
                <span className={clsx(pctSign(play.stockMovePct, 1) === "pos" && "nh-deck-pos", pctSign(play.stockMovePct, 1) === "neg" && "nh-deck-neg")}>
                  {" "}{fmtPct(play.stockMovePct, 1)} · Since flag
                </span>
              ) : play.stockChangePct != null ? (
                <span className={clsx(pctSign(play.stockChangePct, 1) === "pos" && "nh-deck-pos", pctSign(play.stockChangePct, 1) === "neg" && "nh-deck-neg")}>
                  {" "}{fmtPct(play.stockChangePct, 1)} today
                </span>
              ) : null}
              {ageLabel && <span className="nh-deck-age"> · {ageLabel}</span>}
              {stale && <span className="nh-deck-stalebadge">stale &gt;{Math.round(LEGACY_QUOTE_STALE_MS / 1000)}s</span>}
            </>
          ) : (
            <>
              <span className="nh-deck-dot off" /><span className="of">PENDING</span>
              {" · stock quote polling"}
            </>
          )}
          {play.entry != null && <span className="nh-deck-fill"> · stock entry {usd(play.entry)}</span>}
        </div>
      ) : (
        <div className="nh-deck-stream" title={streamKind === "CLOSED" ? "Session closed — showing last known marks" : undefined}>
          {streamKind === "LIVE" ? (
            <><span className="nh-deck-dot" /><span className="lv">LIVE</span></>
          ) : streamKind === "CLOSED" ? (
            <><span className="nh-deck-dot off" /><span className="cl">SESSION CLOSED</span></>
          ) : streamKind === "SYNC" ? (
            <><span className="nh-deck-dot sync" /><span className="sy">SYNC</span></>
          ) : streamKind === "STALE" ? (
            <><span className="nh-deck-dot off" /><span className="of">STALE</span></>
          ) : (
            <><span className="nh-deck-dot off" /><span className="of">—</span></>
          )}
          {!isCondor && play.stockPrice != null && (
            <>{" · "}{play.ticker}{" "}
              <span className={clsx(stockFlash && "neon")}>${play.stockPrice.toFixed(2)}</span>
            </>
          )}
          {" · mark "}
          <span className={clsx(markFlash && "neon", (stale || streamKind === "CLOSED") && "nh-deck-stale-mark")}>{usd(play.mark)}</span>
          {!isCondor && play.execMark != null && streamKind === "LIVE" && (
            <span className="nh-deck-fill"> · fill ≈{usd(play.execMark)}</span>
          )}
          {streamKind === "CLOSED" && (
            <span className="nh-deck-age"> · last known{ageLabel ? ` · ${ageLabel}` : ""}</span>
          )}
          {streamKind === "SYNC" && <span className="nh-deck-age"> · last known</span>}
          {streamKind === "LIVE" && ageLabel && <span className="nh-deck-age"> · {ageLabel}</span>}
          {streamKind === "STALE" && (
            <span className="nh-deck-stalebadge">stale &gt;{Math.round(ZERODTE_MARK_STALE_MS / 1000)}s</span>
          )}
        </div>
      )}
        </>
      )}

      {!isLegacy && !premium && (
        <div className={clsx("nh-deck-greeks", greeksOff && "off")} title={greeksOff ? "Greeks update with live marks — offline after the session" : undefined}>
          <GreekCell k="delta" v={greeksOff ? null : (g?.delta ?? null)} />
          <GreekCell k="gamma" v={greeksOff ? null : (g?.gamma ?? null)} />
          <GreekCell k="theta" v={greeksOff ? null : (g?.theta ?? null)} />
          <GreekCell k="vega" v={greeksOff ? null : (g?.vega ?? null)} />
          <GreekCell k="iv" v={greeksOff ? null : (g?.iv ?? null)} />
        </div>
      )}

      {premium && !commandSinglePanel && (greeksOff ? <MarketContextRow play={play} /> : (
        <div className={clsx("nh-deck-greeks", greeksOff && "off")} title={greeksOff ? "Greeks update with live marks" : undefined}>
          <GreekCell k="delta" v={g?.delta ?? null} />
          <GreekCell k="gamma" v={g?.gamma ?? null} />
          <GreekCell k="theta" v={g?.theta ?? null} />
          <GreekCell k="vega" v={g?.vega ?? null} />
          <GreekCell k="iv" v={g?.iv ?? null} />
        </div>
      ))}

      {play.horizon === "SWING" && (
        // Desktop already shows this in the dedicated 3-column `.nh-deck-largo` rail
        // (CommandDeck.tsx) — that rail is CSS-hidden below the 1100px 3-column breakpoint with
        // no fallback, so a member on a phone or narrow tablet who taps a Swing play into this
        // mobile detail overlay never saw the Structure Ladder / Ask Largo read at all. This
        // second mount is CSS-gated the opposite way (`.nh-deck-right-largo-mobile`, hidden above
        // 1100px) so it fills exactly that gap without duplicating the desktop rail. Same
        // component + same useSwingPlayBrief SWR key as the desktop copy, so mounting it here
        // costs no extra fetch when both are visible during a resize.
        <div className="nh-deck-right-largo-mobile">
          <SwingLargoInsightsPanel play={play} />
        </div>
      )}
      {commandSinglePanel ? (
        <ZeroDteCommandPanel play={play} nowMs={nowMs} sessionClosed={sessionClosed} />
      ) : legacySinglePanel ? (
        <LegacyPlayDetailPanel play={play} />
      ) : (
        <>
          <div className="nh-deck-tabs">
            <button className={clsx(tab === "thesis" && "on")} onClick={() => { setTabTouched(true); setTab("thesis"); }}><span className="n">[1]</span>Thesis</button>
            <button className={clsx(tab === "manage" && "on")} onClick={() => { setTabTouched(true); setTab("manage"); }}><span className="n">[2]</span>Management</button>
            <button className={clsx(tab === "pnl" && "on")} onClick={() => { setTabTouched(true); setTab("pnl"); }}><span className="n">[3]</span>PnL</button>
          </div>

          <div className="nh-deck-body">
            {tab === "thesis" && <ThesisPanel play={play} sessionClosed={sessionClosed} />}
            {tab === "manage" && <ManagePanel play={play} nowMs={nowMs} />}
            {tab === "pnl" && <PnlPanel play={play} />}
          </div>
        </>
      )}

      <div className="nh-deck-foot">
        <span>EXIT · {play.exitModel === "SCALE_OUT" ? "TRIM-SCALE" : play.horizon === "LEGACY" ? "STOCK LEVELS" : play.exitModel}</span>
        <span>{play.tierLabel ? `TIER ${play.tierLabel}` : play.scorecard ? formatScorecardHint(play.scorecard) : ""}</span>
        {play.allocation && <span style={{ marginLeft: "auto" }}>{play.allocation.role} · {play.allocation.sizing}</span>}
      </div>
    </div>
  );
}

function HeaderBadges({ play }: { play: TerminalPlay }) {
  const hasBadges = play.tierLabel || play.confluence != null || (play.discoveryOrigin?.length ?? 0) > 0 || play.sector || play.morningStatus;
  if (!hasBadges && !play.scorecard) return null;
  return (
    <>
      {play.morningStatus && (
        <div className={clsx(
          "nh-deck-verdict",
          play.morningStatus === "CONFIRMED" ? "verdict-ok"
          : play.morningStatus === "DEGRADED" ? "verdict-warn"
          : play.morningStatus === "INVALIDATED" ? "verdict-brk"
          : "verdict-pending",
        )}>
          {play.morningStatus === "CONFIRMED" ? "PRE-MARKET CONFIRMED"
          : play.morningStatus === "DEGRADED" ? "PRE-MARKET DEGRADED"
          : play.morningStatus === "INVALIDATED" ? "INVALIDATED"
          : play.morningStatus === "UNVERIFIED" ? "MORNING UNVERIFIED"
          : "MORNING CONFIRM PENDING"}
        </div>
      )}
      <div className="nh-deck-badges">
      {play.sector && <span className="nh-deck-badge sector">{play.sector.toUpperCase()}</span>}
      {play.tierLabel && <span className="nh-deck-badge tier">TIER {play.tierLabel}</span>}
      {play.confluence != null && <span className="nh-deck-badge conf">CONFLUENCE {play.confluence}{play.horizon === "LEGACY" ? "" : "/2"}</span>}
      {play.discoveryOrigin?.map((o) => (
        <span key={o} className="nh-deck-badge orig">{o}</span>
      ))}
      {play.scorecard && (
        <span
          className="nh-deck-badge sc"
          title={
            play.scorecard.scope === "conviction_bucket"
              ? `Historical average return for all ${play.tierLabel ?? "this tier"}-tier plays (n=${play.scorecard.n}) — not this play alone`
              : "Calibrated strategy average return (sample size)"
          }
        >
          {formatScorecardHint(play.scorecard)}
        </span>
      )}
    </div>
    </>
  );
}

function ThesisPanel({ play, sessionClosed = false }: { play: TerminalPlay; sessionClosed?: boolean }) {
  const level = play.thesisBreak?.level ?? "intact";
  const broke = level === "warn" || level === "break";
  const unknown = level === "unknown";
  const liveRec = play.recommendation;
  const whyAt = etClock(play.firstFlaggedAt);
  const topFactors = play.factors.slice(0, 2);
  const moreFactors = play.factors.slice(2);
  const hasThesisHealth = play.horizon === "ZERO_DTE" && play.thesisHealth != null;
  const premium = isZeroDtePremiumTerminal(play);
  const isWorking =
    play.status === "OPEN" || play.status === "HOLD" || play.status === "TRIM";
  const monitorTitle =
    play.status === "CLOSED" || sessionClosed
      ? "◉ THESIS (SESSION CLOSED)"
      : hasThesisHealth
        ? "◉ THESIS LIFECYCLE"
        : "◉ THESIS MONITOR";
  const monitorNote = hasThesisHealth
    ? play.thesisHealth!.advisory
    : broke
      ? null
      : unknown
        ? null
        : play.horizon === "LEGACY"
          ? play.regime?.includes("CONFIRMED")
            ? "pre-market confirmed — entry levels validated."
            : "evening thesis holds; morning confirmation updates before the open."
          : sessionClosed || play.status === "CLOSED"
            ? "frozen at close — gates/factors are the last board read, not a live stream."
            : "tape alignment from the board poll; mark/P&L from the marks stream.";

  // Swing-only: the pre-entry/live observables the serving router (serving.ts) already keys on to
  // place this name in a section (COMMIT_NOW/WAITING_FOR_ENTRY/WATCH/…) — surfaced here as the
  // honest "why is this still WATCH" a member asks when a high-scoring name isn't actionable yet.
  const swingLine = swingStatusLine(play);

  const commitSnapshot = (
    <>
      {swingLine && (
        <div className="nh-deck-recnote" style={{ opacity: 0.8, marginBottom: 6 }} title="Pre-entry setup maturity, entry-execution stance, and the serving section this name resolved to">
          {swingLine}
        </div>
      )}
      {play.whyNow && (
        <div className="nh-deck-whynow" title="The event-driven scan trigger that surfaced this play">
          <span className="ic" aria-hidden>⚡</span>
          <span className="lb">triggered by:</span>
          <span className="rs">{play.whyNow.label}</span>
          {whyAt && <span className="at"> · {whyAt} ET</span>}
        </div>
      )}
      {play.gates.length > 0 && (
        <>
          <div className="nh-deck-lab">Gates at commit</div>
          <div className="nh-deck-gaterow">
            {play.gates.map((g) => (
              <span key={g.label} className={clsx("nh-deck-gate", g.ok ? "ok" : "no")}>{g.ok ? "✓" : "✗"} {g.label}</span>
            ))}
          </div>
        </>
      )}
      <details className="nh-deck-why" open={!hasThesisHealth && play.factors.length <= 2}>
        <summary className="nh-deck-lab nh-deck-why-sum">
          Why this play was picked
          {play.factors.length > 0 && (
            <span className="nh-deck-why-n"> · {play.factors.length} factors</span>
          )}
        </summary>
        {play.factors.length === 0 && (
          <div className="nh-deck-recnote">
            {play.scoreWithheld
              ? "No pillar breakdown on this row — grade is from lane score only."
              : `Component breakdown not served for this lane yet — score ${play.score}.`}
          </div>
        )}
        {topFactors.map((f) => (
          <div key={f.label} className={clsx("nh-deck-fac", f.points < 0 && "neg")}>
            <div>{f.label}{f.points > 0 && <Bar pts={f.points} />}</div>
            <div className="pts">{f.points > 0 ? "+" : ""}{f.points}</div>
          </div>
        ))}
        {moreFactors.length > 0 && (
          <details className="nh-deck-why-more">
            <summary className="nh-deck-recnote">Show {moreFactors.length} more factors</summary>
            {moreFactors.map((f) => (
              <div key={f.label} className={clsx("nh-deck-fac", f.points < 0 && "neg")}>
                <div>{f.label}{f.points > 0 && <Bar pts={f.points} />}</div>
                <div className="pts">{f.points > 0 ? "+" : ""}{f.points}</div>
              </div>
            ))}
          </details>
        )}
      </details>
      {play.thesis && (
        <div className="nh-deck-recnote" style={{ marginTop: 8, fontStyle: "italic" }}>{play.thesis}</div>
      )}
      {play.keySignal && (
        <div className="nh-deck-recnote" style={{ marginTop: 4 }}>Key signal: {play.keySignal}</div>
      )}
      <div className="nh-deck-meta">
        {play.regime && <div><span className="k">Regime</span><span className="v">{play.regime}</span></div>}
        {play.tierLabel && <div><span className="k">Conviction</span><span className="v">{play.tierLabel}</span></div>}
        {play.allocation && <div><span className="k">Allocation</span><span className="v">{play.allocation.role}</span></div>}
        <div><span className="k">Exit model</span><span className="v">{play.exitModel === "SCALE_OUT" ? "trim-scale" : play.exitModel.toLowerCase()}</span></div>
        {/* Entry range / target / stop are Legacy-only fields (terminalPlayFromEdition is the sole
            adapter that populates them). For Legacy plays the Management tab's LegacyManageGeometry
            renders these same three values PLUS live distance-to-level and an entry-zone track — the
            richer treatment — so showing the bare levels here too was a straight duplicate. Kept
            conditional (not deleted outright) in case a future non-Legacy horizon ever populates
            these fields without its own geometry panel. */}
        {play.horizon !== "LEGACY" && play.entryRange && <div><span className="k">Entry range</span><span className="v">{play.entryRange}</span></div>}
        {play.horizon !== "LEGACY" && play.targetLevel && <div><span className="k">Target</span><span className="v">{play.targetLevel}</span></div>}
        {play.horizon !== "LEGACY" && play.stopLevel && <div><span className="k">Stop</span><span className="v">{play.stopLevel}</span></div>}
        {/* R:R + Underlying + Premium-cap folded in here from the Management tab's
            ZeroDteEntryPlan/LegacyEntryPlan (Night Hawk panel declutter, docs/audit/FINDINGS.md
            2026-08-05): those components' Contract/Current-mark/Entry-premium/Cost-per-contract
            rows all duplicated the header/hero (0DTE: `play.contract` + OccCopy'd `play.occ` ==
            `optionsPlay`, "mark" already streams in the hero strip) or the single-panel render
            (Legacy: `LegacyPlayDetailPanel` already shows Contract/Entry-premium/Stock-entry) —
            see the PR write-up for the exact duplicate mapping. R:R (both horizons), Underlying
            (0DTE only — Legacy's stock price already streams in the persistent header for
            non-premium rows), and Premium-cap (Legacy only) were the genuinely NEW data those
            components carried, so they move here instead of disappearing. */}
        {play.rrRatio != null && (
          <div>
            <span className="k">Risk : Reward</span>
            <span className={clsx("v", play.rrRatio >= 2 && "nh-deck-pos", play.rrRatio < 1 && "nh-deck-neg")}>
              {/* Floor to 1 decimal, same fix/rationale as ZeroDtePreEntryContext below and
                  deterministic-edition.ts's R:R line (PR #4813) — toFixed(1) rounds e.g. 1.95 up
                  to "2.0" while the color class still reads the raw (uncolored) rr < 2, so a
                  member would see "2.0" printed in the neutral color instead of the green the
                  number implies. Flooring keeps the printed number and its color consistent. */}
              {(Math.floor(play.rrRatio * 10 + 1e-9) / 10).toFixed(1)}:1
            </span>
          </div>
        )}
        {play.horizon === "ZERO_DTE" && play.stockPrice != null && (
          <div><span className="k">Underlying</span><span className="v">${play.stockPrice.toFixed(2)}</span></div>
        )}
        {play.horizon === "LEGACY" && play.premiumCapOk != null && (
          <div>
            <span className="k">Premium cap</span>
            <span className={clsx("v", play.premiumCapOk ? "nh-deck-pos" : "nh-deck-neg")}>
              {play.premiumCapOk ? "✓ within cap" : "✗ above cap"}
            </span>
          </div>
        )}
      </div>
    </>
  );

  return (
    <>
      {play.horizon === "ZERO_DTE" && play.thesisFirst && (
        <div className="nh-deck-thesis-rank mb-3">
          <ThesisRankCard thesis={play.thesisFirst} />
        </div>
      )}
      {premium ? (
        <div className="nh-deck-premium-stack">
          <ThesisChecklistPanel play={play} />
          <ThesisExpectedMove play={play} />
        </div>
      ) : (
        // Non-premium (e.g. Legacy) plays never carry thesisHealth pillars, but may carry a
        // pinned tier-factor breakdown — ThesisChecklistPanel renders that section alone here
        // (was previously a separate "Conviction tier breakdown" block further down this panel).
        <ThesisChecklistPanel play={play} />
      )}
      {/* A dead branch (`hasThesisHealth` requires horizon===ZERO_DTE, which makes `premium`
          always true, so `!premium` here was always false) rendered `ThesisHealthPanel` — the
          THIRD surface of the same thesis-health number, never actually reachable in production.
          Removed along with its now-unused import (Night Hawk panel declutter,
          docs/audit/FINDINGS.md 2026-08-05); ThesisHealthPanel.tsx itself is left on disk
          untouched in case its richer per-pillar entry→now breakdown is wired up deliberately
          later, but it should never be reachable behind a `!premium` guard again. */}
      {hasThesisHealth ? (
        <details className="nh-deck-commit-snap" open={false}>
          <summary className="nh-deck-lab nh-deck-why-sum">Why we entered · commit snapshot (frozen)</summary>
          {commitSnapshot}
        </details>
      ) : (
        commitSnapshot
      )}
      <div
        className="nh-deck-break"
        style={broke ? undefined : { borderColor: unknown ? "rgba(255,255,255,.14)" : "rgba(0,217,163,.2)" }}
      >
        <div className="bh" style={broke ? undefined : { color: unknown ? "var(--dk-amber)" : "var(--dk-green)" }}>{monitorTitle}</div>
        <div className="nh-deck-feed">
          {broke ? (
            <div><span className="brk">✗ THESIS DEGRADING</span> — {play.thesisBreak!.note}. Recommend {liveRec}.</div>
          ) : unknown ? (
            <div><span className="warn">• thesis not monitored</span> — {play.thesisBreak?.note ?? "live tape read unavailable for this play"}.</div>
          ) : hasThesisHealth ? (
            <div>
              <span className={broke ? "brk" : "ok"}>
                {broke ? "✗" : "◉"} THESIS HEALTH {play.thesisHealth!.health}
              </span>
              {" — "}{monitorNote}
            </div>
          ) : (
            <div><span className="ok">✓ thesis intact</span> — {monitorNote}</div>
          )}
          {play.swingPromoted && (
            <button
              type="button"
              className="nh-deck-recnote nh-deck-swing-promoted-link"
              style={{ display: "block", marginTop: 6, textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", color: "var(--dk-green)" }}
              onClick={() => dispatchGotoSwing(play.ticker)}
              title="Jump to this ticker's row on the Swing board"
            >
              The play is still active and moved to Swings Open →
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function ManagePanel({ play, nowMs }: { play: TerminalPlay; nowMs: number }) {
  const isCandidate = play.status === "WATCH" || play.status === "SKIP";
  // ZERO_DTE: recommendation/recNote already carry thesis overlay from the ~1s live deck pipeline.
  const mgmt = managementFor(play.exitModel, play.status, play.pnlPct ?? null);
  const badge =
    play.horizon === "ZERO_DTE" && play.recommendation
      ? play.recommendation
      : play.exitModel === "PLAN" && play.recommendation
        ? play.recommendation
        : mgmt.recommendation;
  const recNote =
    play.horizon === "ZERO_DTE" && play.recNote
      ? play.recNote
      : play.exitModel === "PLAN" && play.recNote
        ? play.recNote
        : mgmt.recNote;
  const premium = isZeroDtePremiumTerminal(play);
  // A CONDOR is a credit structure — its profit comes from decay/pin, NOT a rising long premium,
  // so it must never draw the directional trim ladder OR the −50/+100 ratchet track (both inverted).
  const isCondor = play.isCondor === true;
  const isTrimScale = showsTrimScaleLadder(play);
  // Lead with distance to stop/target when the frozen ladder carries absolute premiums.
  const mark = play.mark;
  const stopP = play.exitPolicy?.stop_premium ?? null;
  const tgtP = play.exitPolicy?.target_premium ?? null;
  const distLine = (() => {
    if (mark == null || (stopP == null && tgtP == null)) return null;
    const parts: string[] = [];
    if (stopP != null) {
      const d = stopP - mark;
      parts.push(`stop ${d >= 0 ? "+" : ""}${d.toFixed(2)} (${usd(stopP)})`);
    }
    if (tgtP != null) {
      const d = tgtP - mark;
      parts.push(`target ${d >= 0 ? "+" : ""}${d.toFixed(2)} (${usd(tgtP)})`);
    }
    return parts.join(" · ");
  })();
  return (
    <>
      {isCandidate && (
        <div className="nh-deck-recnote nh-deck-premium-note">{recNote}</div>
      )}
      {premium && !isCondor && !isCandidate && (
        <div className="nh-deck-premium-stack">
          <ManagementActionCard play={play} recommendation={badge} progress={mgmt.progress} />
          <VisualTrimLadder play={play} />
        </div>
      )}
      {!premium && !isCandidate && (
        <>
          <div className="nh-deck-lab">Trade management — advisory (we recommend, you execute)</div>
          <div className="nh-deck-rec">
            <span className={clsx("nh-deck-recb", badge)}>{badge}</span>
            <span className="nh-deck-recnote">{recNote}</span>
          </div>
        </>
      )}
      {premium && recNote && (
        <div className="nh-deck-recnote nh-deck-premium-note">{recNote}</div>
      )}
      {distLine && play.horizon === "ZERO_DTE" && !isCondor && !isCandidate && (
        <div className="nh-deck-dist" title="Distance from live mark to the plan rails">
          <span className="k">Rails</span>
          <span className="v">{distLine}</span>
          {play.pnlPct != null && (
            <span className={clsx("pnl", play.pnlPct > 0 && "nh-deck-pos", play.pnlPct < 0 && "nh-deck-neg")}>
              {play.pnlPct >= 0 ? "+" : ""}{play.pnlPct.toFixed(1)}%
            </span>
          )}
        </div>
      )}

      {/* Time-stop clock is a 0DTE-ONLY discipline (flat by hard exit the SAME session). A Swing/
          LEAPS/Legacy position runs for days/weeks, so showing it a same-day countdown
          would be flatly false. Also suppressed once a 0DTE row is CLOSED (nothing left to time out). */}
      {showsTimeStopClock(play) && <TimeStopClock nowMs={nowMs} />}

      {isCondor && <CondorPanel play={play} />}

      {!isCondor && !isCandidate && play.exitModel === "RATCHET" && mgmt.progress != null && (
        <>
          <div className="nh-deck-track">
            <span className="lo">STOP −50%</span><span className="hi">TARGET +100%</span>
            <span className="mk" style={{ left: `${Math.round((mgmt.progress ?? 0) * 100)}%` }} />
          </div>
          <div className="nh-deck-recnote">Ratchet: fast 0DTE exit — stop trails up as it runs. Marker = distance stop→target.</div>
        </>
      )}

      {/* The REAL trim-scale ladder — each tranche with its trigger %, real premium level, and FIRED
          (banked) vs pending. Rendered only when the row's FROZEN policy is trim_scale (dormant under
          the prod ratchet default) AND it is not a condor. */}
      {isTrimScale && !premium && !isCandidate && <TrimScaleLadder play={play} />}

      {/* Legacy entry geometry — structured levels + live stock-price progress track. */}
      {play.horizon === "LEGACY" && (play.entryRange || play.targetLevel || play.stopLevel || play.progress != null) && (
        <LegacyManageGeometry play={play} />
      )}

      {/* Legacy SCALE_OUT fallback (horizon lanes carry no resolved policy): the pre-Terminal-v2
          derive-from-status tranche view, unchanged. */}
      {!isCondor && !isCandidate && play.exitModel === "SCALE_OUT" && !isTrimScale && (
        <>
          <div className="nh-deck-tranches">
            <div className={clsx("nh-deck-tr", (play.pnlPct ?? 0) >= 50 && "done")}><span className="p">⅓</span>@ +50%</div>
            <div className={clsx("nh-deck-tr", (play.pnlPct ?? 0) >= 100 ? "done" : "run")}><span className="p">⅓</span>@ +100%</div>
            <div className="nh-deck-tr"><span className="p">⅓</span>runner · trail</div>
          </div>
          <div className="nh-deck-recnote">Scale-out: bank partials at each tranche, trail the runner — the positive-skew exit.</div>
        </>
      )}
    </>
  );
}

// REGRESSION (sibling of `signPct` above): this helper's `pct` leg applied a bare
// `Math.round(pct)` with a separately-decided `pct >= 0 ? "+" : ""` sign prefix — the same
// sign-biased rounding-tie paste `signPct`'s own doc comment names as already fixed elsewhere
// (`fmt-money.ts`'s `fmtPct`, `round-floats.ts`, `shift-math.ts`'s `fmtShiftPercentForStrike`,
// and `signPct` itself in this very file). `Math.round` ties toward +Infinity
// (`Math.round(-2.5) === -2` but `Math.round(2.5) === 3`), so a runner's target/stop level
// sitting exactly a half-percent tie away from the live mark rendered a SMALLER magnitude on
// the loss side than the identical-distance gain side would show — e.g. stop 2.5% below mark
// read "-2% away" while an equidistant target 2.5% above read "+3% away". Extracted to a pure,
// exported function (was an inline closure over `mark`) so it is unit-testable without
// rendering the component, matching the `signPct` precedent immediately above.
export function trimLadderDistanceLabel(
  level: number | null,
  mark: number | null | undefined
): string {
  if (level == null || mark == null) return "";
  const dollars = level - mark;
  const pct = mark > 0 ? (level / mark - 1) * 100 : null;
  const roundedPct = pct != null ? Math.sign(pct) * Math.round(Math.abs(pct)) : null;
  return ` · ${dollars >= 0 ? "+" : ""}${dollars.toFixed(2)}${roundedPct != null ? ` / ${roundedPct > 0 ? "+" : ""}${roundedPct}%` : ""} away`;
}

/** The real trim-scale ladder from the frozen exit policy: profit tranches (banked/pending) + the
 *  runner's target/stop rails with live distance-to-each in $ and %. */
function TrimScaleLadder({ play }: { play: TerminalPlay }) {
  const p = play.exitPolicy!;
  const mark = play.mark;
  const distTo = (level: number | null): string => trimLadderDistanceLabel(level, mark);
  return (
    <>
      <div className="nh-deck-lab" style={{ marginTop: 4 }}>Trim-scale ladder — the engine banks partials, then runs the rest</div>
      <div className="nh-deck-ladder">
        {p.trim_levels.map((t, i) => (
          <div key={i} className={clsx("nh-deck-rung", t.fired ? "fired" : "pending")}>
            <span className="frac">{fractionGlyph(t.fraction)}</span>
            <span className="trg">@ +{Math.round(t.trigger_pct)}%</span>
            <span className="lvl">{usd(t.premium)}</span>
            <span className="state">{t.fired ? "✓ BANKED" : "• pending"}</span>
          </div>
        ))}
        <div className="nh-deck-rung runner">
          <span className="frac">{fractionGlyph(p.runner_fraction)}</span>
          <span className="trg">RUNNER</span>
          <span className="lvl">
            <span className="tgt">tgt {usd(p.target_premium)}</span>
            <span className="stp">stop {usd(p.stop_premium)}</span>
          </span>
          <span className="state run">rides the rails</span>
        </div>
      </div>
      <div className="nh-deck-runner-rails">
        <div className="rail tgt">▲ target {usd(p.target_premium)}<span className="d">{distTo(p.target_premium)}</span></div>
        <div className="rail stp">▼ stop {usd(p.stop_premium)}<span className="d">{distTo(p.stop_premium)}</span></div>
        <div className="rail ts">◷ hard time-stop {p.time_stop_et} ET</div>
      </div>
      <div className="nh-deck-recnote">Trim-scale: bank ⅓ at each trim as the peak arms it (FIRED), run the last third to target/stop — the positive-skew exit the engine actually trades.</div>
    </>
  );
}

function PnlPanel({ play }: { play: TerminalPlay }) {
  const markFlash = useFlash(play.mark ?? play.pnlPct ?? null);
  const premium = isZeroDtePremiumTerminal(play);
  const has = play.entry != null;
  // BUG FIX (Ask Largo standing mandate, 2026-10-24): this used to be a bare `play.pnlPct` read,
  // even for a CLOSED play with a real recorded `exitPnlPct` that disagrees with the last live
  // mid (e.g. a stale -50% mid vs a +42% actual exit fill) — this is the only render path this
  // horizon (LEAPS; ZERO_DTE/SWING divert to ZeroDteCommandPanel's own closedRealizedPct-backed
  // "Realized" stat, LEGACY never reaches PnlPanel at all — `legacySinglePanel` above routes it
  // to LegacyPlayDetailPanel unconditionally; see that file's own already-correct
  // legacyPrimaryPnlPct/Peak/Trough usage) ever reaches for its headline P&L number. Deliberately
  // NOT routed through the full closedRealizedPct() (play-card-lifecycle.ts) here, unlike the
  // sibling TradeExcursionGraphic fix (PR #6619) — that function's stopped-row fallback blends via
  // trimScaleBlendedPnlAtStop(peak, PLAN_RULES.stop_pct), a 0DTE-specific -50% stop convention
  // that is unconfirmed for LEAPS's own (likely much wider, multi-session) stop/exit mechanics;
  // even SWING's own SWING_SCALE_OUT_POLICY uses a different -60% hard stop than PLAN_RULES'
  // -50%, so reusing that constant here would risk a confidently wrong blended number rather than
  // the honest raw one. Only the universally-safe part of the fix applies: prefer the recorded
  // exit stamp over the live mid once the play is closed.
  const live = play.status === "CLOSED" ? (play.exitPnlPct ?? play.pnlPct) : play.pnlPct;
  const exec = play.execPnlPct;
  return (
    <>
      {premium && has && (
        <>
          <TradeOutcomePanel play={play} />
          <TradeExcursionGraphic play={play} markFlash={markFlash} />
          {play.horizon === "ZERO_DTE" && (
            <PlayMarkHistoryChart
              occ={play.occ}
              since={play.committedAt ?? play.firstFlaggedAt}
              entry={play.entry}
            />
          )}
        </>
      )}
      {!premium && (
        <>
          <div className="nh-deck-lab">Live P&amp;L</div>
          <div className={clsx("nh-deck-pnlbig", (live ?? 0) > 0 && "nh-deck-pos", (live ?? 0) < 0 && "nh-deck-neg")}>
            {has && live != null ? `${live > 0 ? "+" : ""}${live.toFixed(1)}%` : "— not entered"}
          </div>
        </>
      )}
      {exec != null && (
        <div className="nh-deck-execline">
          mid <b>{live != null ? `${live > 0 ? "+" : ""}${live.toFixed(1)}%` : "—"}</b>
          {" · "}fill ≈<b className={clsx(exec < 0 && "nh-deck-neg")}>{`${exec > 0 ? "+" : ""}${exec.toFixed(1)}%`}</b>
          {play.execMark != null && <span className="nh-deck-recnote"> (sell into {usd(play.execMark)} bid)</span>}
        </div>
      )}
      {!has && play.mark != null && (
        <ZeroDtePreEntryContext play={play} />
      )}
      {has && !premium && <TradeExcursionGraphic play={play} markFlash={markFlash} />}
      <div className="nh-deck-grid">
        <div><span className="k">Entry</span><span className="v">{has ? usd(play.entry) : "—"}</span></div>
        <div><span className="k">Live mark</span><span className="v">{usd(play.mark)}</span></div>
        {/* BUG FIX (round 559, Ask Largo standing mandate, 2026-11-14): this used to hardcode
            `nh-deck-pos`/`nh-deck-neg` with NO sign check at all — Peak always rendered green,
            Trough always rendered red, regardless of their actual sign. `latchLiveExcursion`
            (use-live-marks.ts) seeds `peak`/`trough` straight from the FIRST live pnl% it ever
            sees once no server latch exists yet (`play.peak == null ? pnl : Math.max(play.peak,
            pnl)` / the mirrored `Math.min` for trough) — so a position whose first observed
            excursion is already negative gets a genuinely negative `peak` (hard green), and one
            whose first observed excursion is already positive gets a genuinely positive `trough`
            (hard red). Reuses `pnlToneClass` (TerminalPremiumPanels.tsx, PR #7972, same session)
            rather than re-deriving the sign-aware ternary a third time in this file. */}
        {has && !premium && (
          <div>
            <span className="k">Peak</span>
            <span className={clsx("v", pnlToneClass(play.peak))}>{signPct(play.peak)}</span>
          </div>
        )}
        {has && !premium && (
          <div>
            <span className="k">Trough</span>
            <span className={clsx("v", pnlToneClass(play.trough))}>{signPct(play.trough)}</span>
          </div>
        )}
      </div>
      {has && !premium && <div className="nh-deck-recnote" style={{ marginTop: 16 }}>Peak/trough = the full excursion since entry — how much heat you took and gave back.</div>}
    </>
  );
}

/** Pre-entry context for 0DTE plays: shows live mark relative to the plan's stop/target levels. */
function ZeroDtePreEntryContext({ play }: { play: TerminalPlay }) {
  const rr = play.rrRatio;
  return (
    <div className="nh-deck-meta" style={{ marginTop: 8 }}>
      <div className="nh-deck-recnote" style={{ marginBottom: 8, opacity: 0.7 }}>
        Not yet committed — mark vs plan levels:
      </div>
      {play.optionsPlay && (
        <div><span className="k">Contract</span><span className="v" style={{ fontSize: "0.85em" }}>{play.optionsPlay}</span></div>
      )}
      {rr != null && (
        <div>
          <span className="k">Risk : Reward</span>
          <span className={clsx("v", rr >= 2 && "nh-deck-pos", rr < 1 && "nh-deck-neg")}>
            {/* Round DOWN to 1 decimal for display, never to-nearest: rr.toFixed(1) rounds 0.49
                up to "0.5", printing "0.5:1 (tight)" — a member reads 0.5 against the very
                threshold ladder the label uses (0.5 is the "acceptable" cutoff) and sees an
                apparent contradiction. Flooring means the shown number can never read at-or-above
                a threshold the true rr hasn't reached. Same fix as deterministic-edition.ts's
                R:R line (PR #4813); the epsilon guards a clean multiple of 0.1 from landing on
                the wrong side of Math.floor due to binary floating-point representation. */}
            {(Math.floor(rr * 10 + 1e-9) / 10).toFixed(1)}:1{rr >= 2 ? " (strong)" : rr >= 1 ? " (favorable)" : rr >= 0.5 ? " (acceptable)" : " (tight)"}
          </span>
        </div>
      )}
    </div>
  );
}

// NOTE: `LegacyEntryPlan` and `ZeroDteEntryPlan` (the Management tab's Contract/Current-mark/
// Underlying/Entry-premium/Cost-per-contract/Premium-cap/R:R trio) were removed here (Night Hawk
// panel declutter, docs/audit/FINDINGS.md 2026-08-05). Verified duplicate mapping per field:
//  - Contract (`optionsPlay`) — for 0DTE this is LITERALLY `play.occ` (adapters.ts sets
//    `optionsPlay: occ` verbatim), already shown via the `OccCopy` control in the hero stream
//    strip; for Legacy it duplicated `LegacyPlayDetailPanel`'s own contract row (same field).
//  - Current mark (0DTE) — already streams live in the hero's compact stream strip above the tabs.
//  - Entry premium / Cost-per-contract (Legacy) — duplicated `LegacyPlayDetailPanel`'s "Stock
//    entry" / "Option premium" rows — same fields (`play.entry` / `play.entryCostPerContract`),
//    just relabeled inconsistently between the two renders (worth noting: this Management copy
//    mislabeled `play.entry` — the STOCK entry price — as "Entry premium", which the single-panel
//    correctly reserves for `entryCostPerContract`; removing this row also removes that mislabel).
// R:R (both horizons), Underlying (0DTE only — Legacy's stock price already streams in the
// persistent non-premium header), and Premium-cap (Legacy only) were the genuinely NEW fields
// these components carried — they now live in the Thesis tab's meta grid (`ThesisPanel`'s
// `commitSnapshot`, always reachable regardless of committed status) instead of disappearing.
// `usd()` above stays in use elsewhere in this file (PnL/rails formatting).

// `LegacyManageGeometry` lives in legacy-play-geometry.tsx (shared with LegacyPlayDetailPanel).

// DEAD-CODE REMOVAL (Ask Largo standing mandate, 2026-10-24): `LegacyPnlPanel` used to live
// here — a "stock position" render with its own "stock P&L from entry" line, a TradeExcursion-
// Graphic MFE/MAE bar, and a footer note. It read raw `play.pnlPct`/`peak`/`trough` instead of
// the legacyPrimaryPnlPct/Peak/Trough fallback helpers (use-legacy-quotes.ts nulls those three
// fields for EVERY Legacy play by design — a real option mark isn't sourced yet for Legacy), so
// every one of those three renders was permanently dead/wrong-looking. Investigated as a live
// display bug before realizing it could never actually render: `PnlPanel`'s old
// `if (play.horizon === "LEGACY") return <LegacyPnlPanel .../>` line was itself unreachable,
// because `legacySinglePanel` (`play.horizon === "LEGACY"`, unconditional, checked earlier in
// this file) always diverts a Legacy play to `LegacyPlayDetailPanel` before the tab bar / PnlPanel
// branch is ever considered — confirmed via the sole call site (removed from PnlPanel above) and
// no other reference to either symbol anywhere in the repo. `LegacyPlayDetailPanel` is the real,
// reachable renderer for Legacy's stock-position view and already uses `legacyPrimaryPnlPct`/
// `legacyPrimaryPeakPct`/`legacyPrimaryTroughPct` correctly (its TradeExcursionGraphic mount gate
// checks `stockPeakPct`/`stockTroughPct` directly, which is equivalent for real Legacy data since
// `pnlPct`/`peak`/`trough` are always null there) — so there was no live defect to fix, only a
// dead function and a stale comment (above) asserting Legacy was still tabbed. Removed rather than
// "fixed" so a future audit pass doesn't re-discover and re-diagnose the same unreachable code.
