"use client";

import { clsx } from "clsx";
import type { SpxDeskPayload } from "@/features/spx/lib/spx-desk";
import { dayChangeBorderClass, dayChangeTextClass, fmtPct, fmtPremium, fmtPrice } from "@/lib/api";
import { ProductMark } from "@/components/marks/ProductMark";
import { SpxLiveSpotPrice, priceVsLevel, PriceLevelIndicator } from "./SpxLiveSpotPrice";
import { SpxIosMarketStrip } from "./ios/SpxIosMarketStrip";
import { SpxIosMetricGroups } from "./ios/SpxIosMetricGroups";
import { SpxDeskLaneFreshness } from "./SpxDeskLaneFreshness";
import { SPX_DESK_MAX_PAIN_LABEL } from "@/features/spx/lib/spx-metric-labels";
import {
  deskInternalsEstimated,
  formatInternalReading,
  internalEstimatedTip,
  internalReadingTone,
} from "@/features/spx/lib/spx-internals-display";

type Props = {
  desk?: SpxDeskPayload;
  live?: boolean;
  /** Native iOS shell — drop duplicate product title; compact hero layout. */
  nativeShell?: boolean;
  sessionActive?: boolean;
  /** Vector focus — strip-only header; metrics live in Matrix/Intel panels. */
  iosVectorFocus?: boolean;
  /** Strip-only mode — price + live chips, no metric cards. */
  stripOnly?: boolean;
  laneFreshness?: {
    pulsePolledAt?: string | null;
    deskPolledAt?: string | null;
    flowPolledAt?: string | null;
    pulseValidating?: boolean;
    deskValidating?: boolean;
    flowValidating?: boolean;
    pulseSseConnected?: boolean;
    feedStalled?: boolean;
  };
};

export function SpxSniperHeader({
  desk,
  live,
  nativeShell = false,
  sessionActive = false,
  iosVectorFocus = false,
  stripOnly = false,
  laneFreshness,
}: Props) {
  const hasQuote = Boolean(desk?.available && (desk?.price ?? 0) > 0);
  const showValues = Boolean(live || hasQuote);
  const spot = desk?.price ?? null;
  const metricsOnly = stripOnly || iosVectorFocus;

  if (nativeShell) {
    return (
      <header
        className={clsx(
          "spx-sniper-command spx-sniper-command-native spx-ios-command",
          metricsOnly && "spx-ios-command--strip-only"
        )}
      >
        <SpxIosMarketStrip desk={desk} live={live} sessionActive={sessionActive} />
        {laneFreshness ? (
          <SpxDeskLaneFreshness
            sessionActive={sessionActive}
            className="px-1 pb-1"
            {...laneFreshness}
          />
        ) : null}
        {!metricsOnly ? (
          <details className="spx-ios-metrics-details" open={!iosVectorFocus}>
            <summary className="spx-ios-metrics-summary">Market context</summary>
            <SpxIosMetricGroups
              desk={desk}
              showValues={showValues}
              spot={spot}
              defaultCollapsed={iosVectorFocus}
            />
          </details>
        ) : null}
      </header>
    );
  }

  const topStatsRow = (
    <DeskTopStatsRow desk={desk} showValues={showValues} spot={spot} live={live} />
  );

  return (
    <header
      className={clsx(
        "spx-sniper-command border-b border-white/[0.06]",
        "pb-1.5"
      )}
    >
      <div className="spx-sniper-command-grid" aria-hidden />
      <div className="relative z-10 spx-sniper-command-band">
        <div className="spx-sniper-identity spx-sniper-identity-top shrink-0 flex items-center gap-2.5">
          <ProductMark product="spx" size={34} title="SPX Slayer" className="shrink-0" animated={false} />
          <div className="min-w-0 leading-tight">
            <h1 className="font-syne text-lg font-bold tracking-tight text-white md:text-xl">
              SPX Slayer
            </h1>
            <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-secondary">
              SPX · 0DTE desk
            </p>
          </div>
        </div>
        <div className="spx-sniper-command-stats w-full min-w-0">{topStatsRow}</div>
        {laneFreshness ? (
          <SpxDeskLaneFreshness
            sessionActive={sessionActive}
            className="mt-1.5"
            {...laneFreshness}
          />
        ) : null}
      </div>
    </header>
  );
}

/** Plain-English tooltips for every ribbon metric — deterministic, no data claims. */
const METRIC_TIPS = {
  vix: "CBOE Volatility Index — the market's 30-day implied-volatility gauge. Higher = bigger expected swings.",
  vwap: "Volume-weighted average price for today's session — the fair-value line institutions track.",
  vwapVWProxy:
    "Volume-weighted using SPY 1-minute share volume as the index proxy — SPX index bars carry no volume of their own (ISSUE-16).",
  vwapVWNative: "Volume-weighted using the index bars' own volume.",
  vwapEqualWeight:
    "NOT volume-weighted: SPX index bars carry no volume, so this is an equal-weight average of each minute's typical price.",
  gex: "Net dealer gamma exposure, 0DTE-scoped (near-term positioning) — positive dampens moves, negative amplifies them. See GEX MATRIX panel for full-chain aggregate.",
  regime: "TREND regime — price vs the 20/50-day EMAs (bullish / bearish / neutral). Distinct from the GAMMA regime (long/short gamma) the chart banner and EOD pin show, which is spot vs the gamma flip — the two answer different questions.",
  flip: "Strike where net dealer gamma flips sign — above it dealers dampen moves, below it they amplify. This desk value is the NEAR-TERM aggregate (multiple expiries); the chart's flip line is 0DTE-scoped, so the two can read differently.",
  maxPain: "Strike where the most option value expires worthless — a common pin magnet into the close. OI-scoped: computed from open interest only, aggregated across the near-term expiries.",
  ivRank: "Where implied volatility sits inside its 1-year range (0–100).",
  ema: "Exponential moving averages (20/50/200-day) — trend guide rails; recent price weighs more.",
  sma: "Simple moving averages (50/200-day) — slower structural trend lines.",
  session: "Session structure — today's high/low and the prior day's high/low.",
  hod: "High of day",
  lod: "Low of day",
  pdh: "Prior-day high",
  pdl: "Prior-day low",
  gexStale: "Dealer positioning feed is stale — walls/flip are last-good, not live.",
  stalled: "Index feed stalled — values shown are the last live prints, dimmed until the feed recovers.",
  tick: "NYSE TICK — uptick/downtick volume imbalance across NYSE issues.",
  trin: "TRIN — ratio of advancing to declining volume; below 1 often reads bullish breadth.",
  add: "NYSE advance/decline line — net advancing minus declining issues.",
} as const;

function DeskTopStatsRow({
  desk,
  showValues,
  spot,
  live,
}: {
  desk?: SpxDeskPayload;
  showValues: boolean;
  spot: number | null;
  live?: boolean;
}) {
  // Stale-honesty: a frozen tape (feed_stalled) dims every value tone — CSS-only, no
  // layout shift — so last-good numbers are never presented with live-confidence color.
  const stalled = Boolean(live && desk?.feed_stalled);
  const internalsEst = deskInternalsEstimated(desk);
  return (
    <div
      className={clsx("spx-desk-top-stats-stack", stalled && "spx-hero-stats-stale")}
      title={stalled ? METRIC_TIPS.stalled : undefined}
    >
      {/* Single numeric strip (user spec 2026-07-13): EMA · SMA · Session blocks first,
          then the stat pills — one line at desktop, graceful two-line wrap below 1440.
          Live SPX spot LEADS the strip (user-directed 2026-07-14: moved here from the matrix
          column so the Dealer Gamma Map gets the full panel height; no snapshot caption —
          the strip's stale-dimming carries frozen-tape honesty). */}
      <div className="spx-desk-top-stats spx-desk-top-stats--compact spx-desk-top-stats--strip">
        <StripSpot desk={desk} showValues={showValues} />
        <InlineMetricGroup
          title="EMA"
          tone="orange"
          tip={METRIC_TIPS.ema}
          spot={spot}
          items={[
            { label: "20", value: showValues ? fmtPrice(desk?.ema20 ?? null) : "—", tone: "orange", level: desk?.ema20 ?? null, tip: "20-day exponential moving average" },
            { label: "50", value: showValues ? fmtPrice(desk?.ema50 ?? null) : "—", tone: "magenta", level: desk?.ema50 ?? null, tip: "50-day exponential moving average" },
            { label: "200", value: showValues ? fmtPrice(desk?.ema200 ?? null) : "—", tone: "cyan", level: desk?.ema200 ?? null, tip: "200-day exponential moving average" },
          ]}
        />
        <InlineMetricGroup
          title="SMA"
          tone="violet"
          tip={METRIC_TIPS.sma}
          spot={spot}
          items={[
            { label: "50", value: showValues ? fmtPrice(desk?.sma50 ?? null) : "—", tone: "orange", level: desk?.sma50 ?? null, tip: "50-day simple moving average" },
            { label: "200", value: showValues ? fmtPrice(desk?.sma200 ?? null) : "—", tone: "cyan", level: desk?.sma200 ?? null, tip: "200-day simple moving average" },
          ]}
        />
        <InlineMetricGroup
          title="Session"
          tone="bull"
          grid2
          tip={METRIC_TIPS.session}
          spot={spot}
          items={[
            { label: "HOD", value: showValues ? fmtPrice(desk?.hod ?? null) : "—", tone: "resistance", level: desk?.hod ?? null, tip: METRIC_TIPS.hod },
            { label: "LOD", value: showValues ? fmtPrice(desk?.lod ?? null) : "—", tone: "support", level: desk?.lod ?? null, tip: METRIC_TIPS.lod },
            { label: "PDH", value: showValues ? fmtPrice(desk?.pdh ?? null) : "—", tone: "resistance", level: desk?.pdh ?? null, tip: METRIC_TIPS.pdh },
            { label: "PDL", value: showValues ? fmtPrice(desk?.pdl ?? null) : "—", tone: "support", level: desk?.pdl ?? null, tip: METRIC_TIPS.pdl },
          ]}
        />
        <StatPill
          label="TICK"
          value={showValues ? formatInternalReading(desk?.tick, internalsEst.tick, 0) : "—"}
          tone={showValues ? internalReadingTone(desk?.tick) : "neutral"}
          title={
            internalsEst.tick
              ? `${METRIC_TIPS.tick} ${internalEstimatedTip("tick")}`
              : METRIC_TIPS.tick
          }
          estimated={internalsEst.tick}
        />
        <StatPill
          label="TRIN"
          value={showValues ? formatInternalReading(desk?.trin, internalsEst.trin, 2) : "—"}
          tone="orange"
          title={
            internalsEst.trin
              ? `${METRIC_TIPS.trin} ${internalEstimatedTip("trin")}`
              : METRIC_TIPS.trin
          }
          estimated={internalsEst.trin}
        />
        <StatPill
          label="ADD"
          value={showValues ? formatInternalReading(desk?.add, internalsEst.add, 0) : "—"}
          tone={showValues ? internalReadingTone(desk?.add) : "neutral"}
          title={
            internalsEst.add
              ? `${METRIC_TIPS.add} ${internalEstimatedTip("add")}`
              : METRIC_TIPS.add
          }
          estimated={internalsEst.add}
        />
        <StatPill
          label="VIX"
          value={showValues && desk?.vix != null ? fmtPrice(desk.vix, 2) : "—"}
          tone="orange"
          title={METRIC_TIPS.vix}
        />
        <StatPill
          label="VWAP"
          value={showValues ? fmtPrice(desk?.vwap ?? null) : "—"}
          // Tone from the SAME displayed VWAP as the value/arrow (spot vs desk.vwap), not the raw
          // pulse `above_vwap` flag — when pulse.vwap momentarily goes null the flag and the shown
          // (sticky) VWAP could disagree, painting a bear tone above a VWAP drawn below spot.
          tone={
            desk?.vwap != null && spot != null
              ? spot >= desk.vwap
                ? "bull"
                : "bear"
              : desk?.above_vwap
                ? "bull"
                : "bear"
          }
          level={desk?.vwap ?? null}
          spot={spot}
          title={
            // Name the actual basis. The old copy hardcoded "via SPY minute volume" for every
            // weighted read, which would be a false provenance claim the moment the bars carry
            // their own volume — and said nothing at all in the unweighted case, leaving a member
            // to assume a plain VWAP. `vwap_volume_source` is the field that knows.
            desk?.vwap_volume_source === "spy_proxy"
              ? `${METRIC_TIPS.vwap} ${METRIC_TIPS.vwapVWProxy}`
              : desk?.vwap_volume_source === "native"
                ? `${METRIC_TIPS.vwap} ${METRIC_TIPS.vwapVWNative}`
                : `${METRIC_TIPS.vwap} ${METRIC_TIPS.vwapEqualWeight}`
          }
          vw={desk?.vwap_volume_weighted === true}
        />
        <StatPill
          label="GEX (0DTE)"
          value={showValues && desk?.gex_net != null ? fmtPremium(desk.gex_net) : "—"}
          tone={(desk?.gex_net ?? 0) >= 0 ? "bull" : "bear"}
          title={METRIC_TIPS.gex}
        />
        <StatPill
          label="Trend"
          value={showValues ? (desk?.regime ?? "—") : "—"}
          tone="violet"
          capitalize
          title={METRIC_TIPS.regime}
        />
        <StatPill
          label="γ Flip"
          value={showValues && desk?.gamma_flip ? fmtPrice(desk.gamma_flip) : "—"}
          tone="magenta"
          level={desk?.gamma_flip ?? null}
          spot={spot}
          title={METRIC_TIPS.flip}
        />
        <StatPill
          label={SPX_DESK_MAX_PAIN_LABEL}
          value={showValues ? fmtPrice(desk?.max_pain ?? null) : "—"}
          tone="cyan"
          level={desk?.max_pain ?? null}
          spot={spot}
          title={METRIC_TIPS.maxPain}
        />
        <StatPill
          label="IV Rank"
          value={showValues && desk?.uw_iv_rank != null ? fmtPrice(desk.uw_iv_rank, 0) : "—"}
          tone="gold"
          title={METRIC_TIPS.ivRank}
        />
        {live && desk?.gex_stale && (
          <span
            className="spx-hero-stat-pill border-amber-400/35 bg-amber-400/10 px-2 py-1.5 font-mono text-[9px] uppercase tracking-wider text-amber-200 self-stretch flex items-center"
            title={METRIC_TIPS.gexStale}
          >
            GEX stale
          </span>
        )}
      </div>
    </div>
  );
}

const PILL_BORDER: Record<string, string> = {
  bull: "border-emerald-500/40",
  bear: "border-rose-500/40",
  support: "border-emerald-500/35",
  resistance: "border-rose-500/35",
  orange: "border-orange-500/40",
  violet: "border-violet-500/40",
  magenta: "border-fuchsia-500/40",
  cyan: "border-cyan-500/40",
  gold: "border-gold/40",
  neutral: "border-white/10",
};

const VALUE_TONE: Record<string, string> = {
  bull: "text-emerald-300",
  bear: "text-rose-300",
  support: "text-emerald-300",
  resistance: "text-rose-300",
  orange: "text-orange-300",
  violet: "text-violet-200",
  magenta: "text-fuchsia-300",
  cyan: "text-cyan-300",
  gold: "text-gold",
  neutral: "text-white",
};

type InlineMetric = {
  label: string;
  value: string;
  tone: string;
  level: number | null;
  tip?: string;
};

/**
 * Pill-height metric group for the single-strip ribbon: block title on top, all values
 * inline beneath — same silhouette as StatPill so EMA/SMA/Session sit flush with the
 * stat pills on one line. Every value keeps its tone color + PriceLevelIndicator arrow.
 */
/** Live SPX spot as the strip's lead element — price + day % in the pill silhouette.
 *  Deliberately caption-free ("last session snapshot" line removed, user-directed 2026-07-14);
 *  the strip-level stale dimming already communicates a frozen tape. */
function StripSpot({ desk, showValues }: { desk?: SpxDeskPayload; showValues: boolean }) {
  const changeTone = dayChangeTextClass(desk?.spx_change_pct ?? null);
  return (
    <div
      className={clsx("spx-hero-stat-pill spx-strip-spot", dayChangeBorderClass(desk?.spx_change_pct ?? null))}
      title="Live SPX spot — index level and day change"
      aria-label="SPX spot price"
    >
      <p className="spx-hero-stat-label">SPX</p>
      <div className="spx-hero-stat-value-row">
        <p className={clsx("spx-strip-spot-price t-num", changeTone)}>
          {showValues ? fmtPrice(desk?.price ?? null, 2) : "—"}
        </p>
        <p className={clsx("spx-strip-spot-pct t-num", changeTone)}>
          {showValues ? fmtPct(desk?.spx_change_pct ?? null) : ""}
        </p>
      </div>
    </div>
  );
}

function InlineMetricGroup({
  title,
  tone = "bull",
  tip,
  items,
  spot,
  grid2 = false,
}: {
  title: string;
  tone?: string;
  tip?: string;
  items: InlineMetric[];
  spot: number | null;
  /** 2x2 grid layout inside the pill (Session group) — reclaims strip width so the
   *  one-line header fits at 1920 with the spot pill present (2026-07-14). */
  grid2?: boolean;
}) {
  return (
    <div
      className={clsx("spx-hero-stat-pill spx-hero-stat-pill--group", PILL_BORDER[tone] ?? PILL_BORDER.neutral)}
      title={tip}
    >
      <p className="spx-hero-stat-label">{title}</p>
      <div className={clsx("spx-hero-stat-group-row", grid2 && "spx-hero-stat-group-row--grid2")}>
        {items.map((it) => (
          <span key={it.label} className="spx-hero-stat-group-item" title={it.tip}>
            <span className="spx-hero-metric-row-label">{it.label}</span>
            <PriceLevelIndicator direction={priceVsLevel(spot, it.level)} />
            <span
              className={clsx(
                "spx-hero-metric-row-value t-num",
                VALUE_TONE[it.tone] ?? VALUE_TONE.neutral
              )}
            >
              {it.value}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

function StatPill({
  label,
  value,
  tone = "neutral",
  capitalize: cap,
  spot,
  level,
  title,
  vw,
  estimated,
}: {
  label: string;
  value: string;
  tone?: string;
  capitalize?: boolean;
  spot?: number | null;
  level?: number | null;
  /** Plain-English tooltip explaining the metric (deterministic copy). */
  title?: string;
  /** True volume-weighted VWAP affordance (staging SPY-volume proxy). */
  vw?: boolean;
  /** Breadth-derived proxy — not a live Polygon I:TICK/I:TRIN/I:ADD print (CQ-095 / CLQ-012). */
  estimated?: boolean;
}) {
  const direction = priceVsLevel(spot, level);
  return (
    <div className={clsx("spx-hero-stat-pill", PILL_BORDER[tone] ?? PILL_BORDER.neutral)} title={title}>
      <p className="spx-hero-stat-label">
        {label}
        {vw && (
          <span className="spx-hero-vw-badge" title="true volume-weighted via SPY minute volume">
            VW
          </span>
        )}
        {estimated && (
          <span className="spx-hero-est-badge" title="Breadth-derived estimate — not a live index print">
            est
          </span>
        )}
      </p>
      <div className="spx-hero-stat-value-row">
        {level != null && <PriceLevelIndicator direction={direction} />}
        <p
          className={clsx(
            "spx-hero-stat-value t-num",
            cap && "capitalize",
            VALUE_TONE[tone] ?? VALUE_TONE.neutral
          )}
        >
          {value}
        </p>
      </div>
    </div>
  );
}
