"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { clsx } from "clsx";
import {
  fetchFlows, fetchEarningsCalendar, fetchDarkPoolPrints,
  createFlowEventSource, fmtPremium,
  type FlowAlert, type DarkPoolRow,
} from "@/lib/api";
import { computeFlowStrikeStacks } from "@/lib/largo/flow-strike-stacks";
import { HELIX_TOP_STRIKES_LIMIT } from "@/features/helix/lib/helix-strike-leaders";
import { getSector } from "@/lib/sector-map";
import {
  readDirection,
  thesisAgreement,
  thesisAgreementConfirms,
} from "@/features/helix/lib/helix-direction-read";
import { HelixFlowTable } from "@/features/helix/components/HelixFlowTable";
import { HelixMobileFlowTape } from "@/features/helix/components/HelixMobileFlowTape";
import { HelixCommandBar } from "@/features/helix/components/HelixCommandBar";
import { HelixSessionPulseBar } from "@/features/helix/components/HelixSessionPulseBar";
import { HelixHotTickersRail } from "@/features/helix/components/HelixHotTickersRail";
import {
  HELIX_INDEX_TICKERS,
  matchesDteFilter,
  type HelixDteFilter,
  type HelixTableDensity,
} from "@/features/helix/lib/helix-table-columns";
import { daysToExpiry, flowTimeMs } from "@/features/helix/lib/helix-flow-format";
import { findMatchingFlow, flowCompositeKey, mergeFlowAlerts } from "@/features/helix/lib/helix-flow-merge";
import {
  appendFlowTapePage,
  mergeFlowTapeHead,
} from "@/features/helix/lib/helix-flow-tape-merge";
import {
  dteFilterMaxDte,
  shouldAutoBackfillTape,
} from "@/features/helix/lib/helix-flow-filter-backfill";
import {
  formatHelixAnalyticsScopeLabel,
  isRestrictiveTapeFilter,
  showMarketWideAnalyticsPanels,
} from "@/features/helix/lib/helix-analytics-scope";
import {
  useHelixDeepLink,
  type HelixDarkpoolHighlight,
} from "@/features/helix/lib/use-helix-deep-link";
import {
  HELIX_DEFAULT_MIN_PREMIUM,
  HELIX_FLOW_DEFAULT_SINCE_HOURS,
  HELIX_FLOW_PAGE_SIZE,
  HELIX_MEMBER_PANEL_PREMIUM_FLOOR,
  HELIX_PREMIUM_PRESETS,
  WHALE_PRINT_PREMIUM,
} from "@/features/helix/lib/helix-flow-limits";
import { flowDirection } from "@/features/helix/lib/helix-flow-aggression";
import { positionIntent } from "@/features/helix/lib/helix-position-intent";
import {
  applyHelixFilterPreset,
  HELIX_DEFAULT_TAPE_FILTERS,
  HELIX_FILTER_PRESETS,
  type HelixDirectionFilter,
} from "@/features/helix/lib/helix-filter-presets";
import { hasCoincidentBlock } from "@/features/helix/lib/helix-coord-window";
import {
  watchlistFilterActive,
  watchlistFilterStuck,
} from "@/features/helix/lib/helix-watchlist-filter";
import { FlowBrief } from "@/features/helix/components/FlowBrief";
import { NetPremiumLeaderboard } from "@/features/helix/components/NetPremiumLeaderboard";
import { StrikeStackDetector } from "@/features/helix/components/StrikeStackDetector";
import dynamic from "next/dynamic";
// Code-split: recharts lives only inside CumulativeNetPremiumChart, so lazy-load it
// (ssr:false) to keep recharts out of the initial /flows client chunk. The
// chart already renders client-side once >=2 samples exist, so deferring it is
// behavior-identical; the loading placeholder matches its 72px container.
const CumulativeNetPremiumChart = dynamic(
  () =>
    import("@/features/helix/components/CumulativeNetPremiumChart").then(
      (m) => m.CumulativeNetPremiumChart
    ),
  { ssr: false, loading: () => <div className="flow-panel"><div className="flow-panel-header"><span className="flow-panel-title">Cumulative Net Prem (running)</span></div><div className="px-1 pt-2 pb-1"><div className="h-[72px]"><Skeleton width="100%" height={72} rounded="md" /></div></div></div> },
);
import { DarkPoolPanel } from "@/features/helix/components/DarkPoolPanel";
import { TickerDrawer } from "@/features/helix/components/TickerDrawer";
// Same recharts trap as CumulativeNetPremiumChart — drawer also imports recharts; keep it
// out of the initial /flows chunk until a member opens a contract.
const ContractDrilldownDrawer = dynamic(
  () =>
    import("@/features/helix/components/ContractDrilldownDrawer").then(
      (m) => m.ContractDrilldownDrawer
    ),
  { ssr: false }
);
import { SplitFlowRadar } from "@/features/helix/components/SplitFlowRadar";
import {
  VELOCITY_RADAR_DISPLAY_LIMIT,
  VelocityRadar,
} from "@/features/helix/components/VelocityRadar";
import {
  detectSplitFlow,
  detectVelocitySpikes,
  signalEligibility,
  signalWindowAgeMs,
} from "@/features/helix/lib/helix-signal-detection";
import { SectorFlowPanel, type SectorFlowEntry } from "@/features/helix/components/SectorFlowPanel";
import { NightHawkFlowPanel, type NightHawkPlayWithFlow } from "@/features/helix/components/NightHawkFlowPanel";
import { ExpiryConcentration } from "@/features/helix/components/ExpiryConcentration";
import { StrikeVolumeProfile } from "@/features/helix/components/StrikeVolumeProfile";
import { RouteBreakdown } from "@/features/helix/components/RouteBreakdown";
import { ExecutionAnalysisPanel } from "@/features/helix/components/ExecutionAnalysisPanel";
import { SessionCorrelationMatrix } from "@/features/helix/components/SessionCorrelationMatrix";
import { FlowClusterPanel } from "@/features/helix/components/FlowClusterPanel";
import { SignalOutcomeTracker } from "@/features/helix/components/SignalOutcomeTracker";
import { HighScorePrints } from "@/features/helix/components/HighScorePrints";
import { HelixContextHeader } from "@/features/helix/components/HelixContextHeader";
import { downloadHelixCsv } from "@/features/helix/lib/helix-csv-export";
import { WatchlistBar } from "@/features/helix/components/WatchlistBar";
import { useWatchlist } from "@/hooks/useWatchlist";
import { Skeleton, Modal } from "@/components/ui";
import type { NightHawkEdition } from "@/features/nighthawk/lib/types";
import { flowEventTimeMs } from "@/lib/flow-timestamp";
import { useIosNativeShell } from "@/hooks/useIosNativeShell";
import { useCompactDeskPanels } from "@/hooks/useCompactDeskPanels";
import { IosNativeSegment } from "@/components/ios/IosNativeSegment";
import { IosSectionHeader } from "@/components/ios/IosSectionHeader";
import { IosNativeChipRail } from "@/components/ios/IosNativeChipRail";

// Audit gap #16: the client floor MUST match the server ingest floor (flow-persist
// MIN_PREMIUM, default UW_FLOW_MIN_PREMIUM = $200K). A $100K floor was dead UI — no
// row below $200K is ever persisted, so requesting them returned nothing. Keep this
// in sync with UW_FLOW_MIN_PREMIUM if that env is lowered server-side.
// Single definition, shared with Largo's tape tools so the two surfaces cannot drift apart.
const FLOOR_PREMIUM = HELIX_MEMBER_PANEL_PREMIUM_FLOOR;
type TypeFilter = "ALL" | "CALL" | "PUT";
const FLOW_POLL_MS   = 30_000;
const REPLAY_TICK_MS = 450;

/** Defer non-critical panel fetches until after the main tape paints (reduces /flows load contention). */
function deferNonCriticalWork(fn: () => void) {
  if (typeof window !== "undefined" && "requestIdleCallback" in window) {
    window.requestIdleCallback(() => fn(), { timeout: 2_500 });
    return;
  }
  setTimeout(fn, 250);
}

// Audit gap #6: LIVE/freshness uses real UW print time only — not ingest fallback.
function flowFreshnessAtMs(a: {
  event_at?: string | null;
  alerted_at?: string | null;
  tape_time_estimated?: boolean;
}): number | null {
  return flowEventTimeMs(a);
}

// Audit gap #13: dedup on the canonical alert_id the persist layer used for the
// Postgres ON-CONFLICT. SSE rows now carry alert_id; DB-served REST rows do not, so we
// fall back to the seconds-precision composite for cross-path (REST↔SSE) matching. The
// SSE path registers BOTH keys so a reconnect can't slip a duplicate past either one.
function flowAlertId(a: { alert_id?: string }): string | null {
  return a.alert_id ? `id:${a.alert_id}` : null;
}

/**
 * Trading-day diff between `now` and a `"YYYY-MM-DD"` ET report date from `earningsMap`
 * (`fetchEarningsCalendar()`), anchored to US/Eastern rather than the runtime's own zone.
 * Exported for testing.
 *
 * BUG FIX (2026-09-04): the caller used to build both endpoints via `new Date()`/
 * `new Date(dateStr + "T00:00:00")` + `.setHours(0,0,0,0)` — per ECMA-262, a date-time string
 * with no offset (and the Date object `setHours` mutates) resolves in the BROWSER'S LOCAL
 * timezone, not America/New_York. `earningsMap`'s report dates are ET trading-calendar dates
 * (same convention as Meridian's `report_date`), so for a member off ET the local-midnight
 * boundary and the ET-midnight boundary don't coincide, and the integer day-diff feeding the
 * EARN/E{n}D badge (`flowSignals` → `ctx.earnIn`, helix-flow-format.ts) can be off by exactly
 * one for several hours around either midnight, in either direction (ahead of ET, e.g. Europe,
 * or behind it, e.g. US West Coast).
 *
 * VERIFIED (2026-09-04, `TZ=America/Los_Angeles`): at 2026-09-04T22:00:00-07:00 (already
 * 2026-09-05 01:00 ET — the ET trading day has rolled) the old code diffed against
 * "2026-09-05" as 1 day away when it is actually today in ET terms; this helper returns 0.
 *
 * Fixed by anchoring both endpoints to literal UTC midnight of their ET/report calendar date —
 * the same DST-safe technique `daysToExpiry` (helix-flow-format.ts) already uses for the DTE
 * column — rather than constructing local-zone Date objects. Because both timestamps are
 * `Date.parse` of an explicit `...T00:00:00Z` calendar string, their difference is always an
 * exact multiple of 86_400_000 (no real-world DST offset is ever applied), so this needs no
 * DST special-casing despite being pure arithmetic — unlike a hand-appended `-04:00`/`-05:00`
 * offset, which the task deliberately warns against for exactly that reason.
 *
 * Deliberately does NOT clamp to `Math.max(0, …)` the way `daysToExpiry` does — a report date
 * that has already passed (relative to `now`) must return a negative diff so the caller's
 * `diff >= 0` filter can still exclude it, rather than a clamped 0 misreading a past print as
 * "today".
 */
export function earningsDayDiffEt(dateStr: string, now: Date = new Date()): number {
  const todayEt  = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(now);
  const todayMs  = Date.parse(`${todayEt}T00:00:00Z`);
  const targetMs = Date.parse(`${dateStr.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(todayMs) || !Number.isFinite(targetMs)) return NaN;
  return Math.round((targetMs - todayMs) / 86_400_000);
}

/**
 * Null-safe ASCENDING (oldest-first) time comparator for `FlowAlert` rows, keyed on
 * `flowTimeMs` (the same `alerted_at`-derived helper `displayAlerts` below already sorts with).
 * Exported for `startReplay()` and for testing.
 *
 * BUG FIX (2026-09-04): `startReplay()` used to sort with raw
 * `new Date(a.alerted_at).getTime() - new Date(b.alerted_at).getTime()`. `flow-persist.ts`
 * documents that a freshly-streamed SSE row can carry `alerted_at: ""` when the real UW print
 * time is unknown (`event.alerted_at = realCreatedAt ?? ""`), and the merge path
 * (`helix-flow-tape-merge.ts`) deliberately keeps such rows in `alerts` rather than dropping
 * them. `new Date("").getTime()` is `NaN`, so any comparison involving that row returned NaN —
 * an `Array.prototype.sort` comparator contract violation (the spec leaves the resulting order
 * unspecified/engine-dependent), unlike every other place in this file that reads this same
 * field (`displayAlerts`'s sort a few lines below, `flowFreshnessAtMs`'s callers) which already
 * treat a missing time as "sorts last", never as "compares as zero".
 *
 * Undated rows sort AFTER every dated row here, regardless of which side of the pairwise
 * comparison they land on — matching the convention `displayAlerts` already established for
 * this exact field, just for the opposite (ascending vs its descending) direction.
 */
export function compareFlowAlertsByTimeAsc(a: FlowAlert, b: FlowAlert): number {
  const am = flowTimeMs(a);
  const bm = flowTimeMs(b);
  if (am == null && bm == null) return 0;
  if (am == null) return 1;
  if (bm == null) return -1;
  return am - bm;
}

/**
 * Runs `fetchFn`, applying its result via `apply` only if `getGeneration()` reads the SAME
 * value once the fetch resolves as it did right before the fetch started — i.e. nothing bumped
 * the counter while the request was in flight.
 *
 * WHY: `loadOlderFlows` pages in an OLDER slice of the tape and appends it to whatever `alerts`
 * currently holds. It has no way to tell, once its response lands, whether the filter changed
 * (and `loadFlows` already reset `alerts`/pagination to the NEW filter's results) while it was
 * waiting on the network — ordinary async code has no such guard for free. Without this check,
 * a slow older-page fetch started under filter A could resolve AFTER filter B's reload and
 * silently splice filter A's rows into filter B's tape, plus overwrite `hasMorePages`/
 * `nextBefore` with filter A's pagination cursor — breaking "load more" for the filter actually
 * on screen. Pure + exported, same shape as `AdminApiEventDetail.tsx`'s
 * `loadEventDetailIfCurrent`, so the race itself is unit-testable without rendering FlowFeed.
 */
export async function applyIfGenerationUnchanged<T>(
  fetchFn: () => Promise<T>,
  getGeneration: () => number,
  apply: (data: T) => void
): Promise<void> {
  const generationAtStart = getGeneration();
  const data = await fetchFn();
  if (getGeneration() === generationAtStart) apply(data);
}

// Bug 14: synthetic beep for whale prints (>$1M) using Web Audio API
function playWhaleBeep() {
  if (typeof AudioContext === "undefined") return;
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch { /* AudioContext unavailable in this environment */ }
}

function helixFilterSummary(f: {
  minPremium: number;
  typeFilter: string;
  dteFilter: string;
  tickerFilter: string;
  whalesOnly: boolean;
  directionFilter?: string;
  openingOnly?: boolean;
}): string {
  const parts: string[] = [];
  if (f.minPremium !== HELIX_DEFAULT_MIN_PREMIUM) parts.push(`minPremium=${f.minPremium}`);
  if (f.typeFilter !== "ALL") parts.push(`type=${f.typeFilter}`);
  if (f.dteFilter !== "all") parts.push(`dte=${f.dteFilter}`);
  if (f.tickerFilter) parts.push(`ticker=${f.tickerFilter}`);
  if (f.whalesOnly) parts.push("whalesOnly");
  if (f.directionFilter && f.directionFilter !== "all") parts.push(`dir=${f.directionFilter}`);
  if (f.openingOnly) parts.push("openingOnly");
  return parts.join("; ") || "default";
}

function exportCSV(alerts: FlowAlert[], filterSummary?: string) {
  try {
    downloadHelixCsv(alerts, filterSummary);
  } catch (e) {
    console.error("[FlowFeed] CSV export failed:", e);
    alert("Export failed — check console for details.");
  }
}

export function FlowFeed() {
  const searchParams = useSearchParams();
  // Data
  const [alerts, setAlerts]               = useState<FlowAlert[]>([]);
  const nativeShell = useIosNativeShell();
  // Tier 1 item #8 (2026-08-02 Helix audit): mobile web + the native iOS shell both went
  // through this same wide desktop grid table, forcing horizontal scroll on a phone. Reuse
  // the SPX/Vector desks' own compact-viewport hook (same 767px threshold) rather than a
  // new bespoke breakpoint here.
  const compactTape = useCompactDeskPanels(nativeShell);
  // Live tape is the primary HELIX surface on iOS — default here, not Analytics.
  const [iosView, setIosView] = useState<"tape" | "analytics">("tape");
  const [helixToolsOpen, setHelixToolsOpen] = useState(false);
  const [loading, setLoading]             = useState(true);
  const [loadingOlder, setLoadingOlder]   = useState(false);
  const [autoBackfilling, setAutoBackfilling] = useState(false);
  const [hasMorePages, setHasMorePages]   = useState(false);
  const [nextBefore, setNextBefore]       = useState<string | null>(null);
  const [live, setLive]                   = useState(false);
  // Filters
  const [minPremium, setMinPremium]       = useState<number>(HELIX_DEFAULT_MIN_PREMIUM);
  const [typeFilter, setTypeFilter]       = useState<TypeFilter>("ALL");
  const [whalesOnly, setWhalesOnly]         = useState(false);
  const [dteFilter, setDteFilter]           = useState<HelixDteFilter>("all");
  const [indicesOnly, setIndicesOnly]       = useState(false);
  const [density, setDensity] = useState<HelixTableDensity>("full");
  const [directionFilter, setDirectionFilter] = useState<HelixDirectionFilter>("all");
  const [openingOnly, setOpeningOnly] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(true);
  const [tickerFilter, setTickerFilter]   = useState("");

  useEffect(() => {
    const t = searchParams.get("ticker")?.trim().toUpperCase();
    if (t) setTickerFilter(t);
  }, [searchParams]);
  // UI
  const [selectedTicker, setSelectedTicker] = useState<string | null>(null);
  // Store the FULL clicked print, not just ticker/strike/expiry — the drilldown window
  // renders that print's own real payload (premium, fill, spot-at-fill, OI/IV/OTM/DTE,
  // rule tags, gamma-wall proximity), then fetches aggregate contract activity on top.
  const [selectedContract, setSelectedContract] = useState<FlowAlert | null>(null);
  // P2: saved-tickers watchlist (localStorage-backed, client-only)
  const watchlist = useWatchlist();
  const [watchlistOnly, setWatchlistOnly] = useState(false);
  const [showMorePanels, setShowMorePanels] = useState(false);
  const [darkpoolHighlight, setDarkpoolHighlight] = useState<HelixDarkpoolHighlight>(null);
  const [replayMode, setReplayMode]         = useState(false);
  const [replayAlerts, setReplayAlerts]     = useState<FlowAlert[]>([]);
  // Bug 12: replay speed control
  const [replaySpeed, setReplaySpeed]       = useState<number>(1);
  // Bug 14: audio toggle
  const [audioEnabled, setAudioEnabled]     = useState(false);
  const audioEnabledRef                     = useRef(false);

  // Feature 7: earnings calendar
  const [earningsMap, setEarningsMap] = useState<Record<string, string>>({});
  // Feature 2: dark pool prints for coordination signal
  const [darkPoolPrints, setDarkPoolPrints] = useState<DarkPoolRow[]>([]);
  // Feature 12: Night Hawk edition for flow conviction
  const [nighthawkEdition, setNighthawkEdition] = useState<NightHawkEdition | null>(null);

  const seenRef         = useRef(new Set<string>());
  const hasOlderPagesRef = useRef(false);
  const loadGenerationRef = useRef(0);
  // Bumped exactly once per FILTER change (inside loadFlows, which only ever runs when
  // `flowFetchParams` — and therefore the filter — changes identity; see the effect at the
  // `loadFlows` call site). Deliberately separate from `loadGenerationRef`: that counter is
  // ALSO bumped by `refreshHead`'s routine 30s poll with no filter change at all, so reusing it
  // here would discard a perfectly valid in-flight older-page fetch any time a poll tick landed
  // mid-fetch — a false positive on the common case. This ref exists so `loadOlderFlows` can
  // detect the one case that actually matters: the filter changed underneath it.
  const filterGenerationRef = useRef(0);
  const filterBackfillPagesRef = useRef(0);
  const filterBackfillInFlightRef = useRef(false);
  const replaySourceRef = useRef<FlowAlert[]>([]);
  const replayIdxRef    = useRef(0);
  const replayTimerRef  = useRef<ReturnType<typeof setInterval> | null>(null);

  // Bug 14: keep ref in sync so SSE closure always reads current value
  useEffect(() => { audioEnabledRef.current = audioEnabled; }, [audioEnabled]);

  // Feature 7: earnings calendar (cached 12h server-side). Deferred until idle so the
  // primary flows tape wins the first network slice on /flows navigation.
  useEffect(() => {
    const load = () =>
      fetchEarningsCalendar().then(setEarningsMap).catch((e) => console.warn("[FlowFeed] earnings fetch:", e));
    deferNonCriticalWork(load);
    const id = setInterval(load, 30 * 60_000);
    return () => clearInterval(id);
  }, []);

  // Feature 2: dark pool prints — deferred like earnings (secondary panel).
  useEffect(() => {
    const load = () =>
      // EXPLICIT LIMIT, not the route's default. `/api/market/dark-pool` defaults `limit` to 50 and
      // hard-caps it at 100, and this population feeds the COORD signal below — the
      // dark-pool-block-plus-options-sweep coincidence search. Passing no limit meant that search
      // ran over HALF the prints the endpoint would return, by omission rather than decision, while
      // `DarkPoolPanel` right beside it already asks for the full 100.
      //
      // The failure is one-directional and therefore invisible: a smaller pool can only produce
      // FALSE NEGATIVES — a coordination that happened and was not found — and a member reading no
      // COORD badge concludes there was none. 100 is not a tuned number; it is all the data the
      // endpoint will give, which is the only defensible size for a coincidence search.
      fetchDarkPoolPrints({ min_premium: 500_000, limit: 100 })
        .then((d) => setDarkPoolPrints(d.prints ?? []))
        .catch((e) => console.warn("[FlowFeed] dark-pool fetch:", e));
    deferNonCriticalWork(load);
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, []);

  // Feature 12: Night Hawk edition — deferred; tape is P0 on /flows first paint.
  useEffect(() => {
    const load = () =>
      fetch("/api/market/nighthawk/edition", { credentials: "same-origin", cache: "no-store" })
        .then((r) => r.ok ? r.json() : null)
        .then((d: NightHawkEdition | null) => { if (d?.plays) setNighthawkEdition(d); })
        .catch((e) => console.warn("[FlowFeed] nighthawk edition fetch:", e));
    deferNonCriticalWork(load);
    const id = setInterval(load, 120_000);
    return () => clearInterval(id);
  }, []);

  // Derived counts for filter pills — single pass over alerts instead of two
  // full filter() scans, and one memo recompute per SSE message instead of two.
  // (Both still depend on `alerts`; a new alert legitimately changes the counts,
  // so they must recompute — but we do it once, in O(n), not twice.)
  const applyTapeFilters = useCallback(
    (base: FlowAlert[], { includeType = true }: { includeType?: boolean } = {}) => {
      let rows = base.filter((a) => a.premium >= Math.max(FLOOR_PREMIUM, minPremium));
      if (tickerFilter) rows = rows.filter((a) => a.ticker === tickerFilter.toUpperCase());
      // Same predicate the chip counter reads, so the filter and the chrome cannot disagree
      // about whether this filter is doing anything.
      if (watchlistFilterActive(watchlistOnly, watchlist.watchlistSet.size)) {
        rows = rows.filter((a) => watchlist.watchlistSet.has(a.ticker));
      }
      if (whalesOnly) rows = rows.filter((a) => a.premium >= WHALE_PRINT_PREMIUM);
      if (indicesOnly) {
        rows = rows.filter((a) =>
          (HELIX_INDEX_TICKERS as readonly string[]).includes(a.ticker)
        );
      }
      if (dteFilter !== "all") {
        rows = rows.filter((a) => {
          const dte = a.dte ?? daysToExpiry(a.expiry);
          return matchesDteFilter(dte, dteFilter);
        });
      }
      if (includeType && typeFilter !== "ALL") {
        rows = rows.filter((a) => a.option_type === typeFilter);
      }
      if (directionFilter === "bullish") {
        rows = rows.filter((a) => flowDirection(a) === "bullish");
      } else if (directionFilter === "bearish") {
        rows = rows.filter((a) => flowDirection(a) === "bearish");
      }
      if (openingOnly) {
        rows = rows.filter((a) => positionIntent(a).intent === "opening");
      }
      return rows;
    },
    [
      minPremium,
      tickerFilter,
      watchlistOnly,
      watchlist.watchlistSet,
      whalesOnly,
      indicesOnly,
      dteFilter,
      typeFilter,
      directionFilter,
      openingOnly,
    ]
  );

  // Filter-scoped counts for CALL/PUT/ALL pills — match active tape filters except side.
  const countSource = useMemo(
    () => applyTapeFilters(replayMode ? replayAlerts : alerts, { includeType: false }),
    [applyTapeFilters, replayMode, replayAlerts, alerts]
  );

  const { callCount, putCount, allCount } = useMemo(() => {
    let call = 0, put = 0;
    for (const a of countSource) {
      if (a.option_type === "CALL") call++;
      else if (a.option_type === "PUT") put++;
    }
    return { callCount: call, putCount: put, allCount: call + put };
  }, [countSource]);

  // Removing the LAST ticker — via the bar's ✕, or by un-starring from the tape or the drawer —
  // used to leave `watchlistOnly` on with nothing to filter: a lit, counted chip that narrowed
  // nothing, and `disabled` (because the list is empty) so it could not be switched off. `onClear`
  // hand-applied this reset; the other two paths did not. Here it holds for all of them.
  useEffect(() => {
    if (watchlistFilterStuck(watchlistOnly, watchlist.watchlistSet.size)) setWatchlistOnly(false);
  }, [watchlistOnly, watchlist.watchlistSet]);

  const tapeBuffer = replayMode ? replayAlerts : alerts;

  useHelixDeepLink({
    alerts: tapeBuffer,
    setTickerFilter,
    setSelectedContract,
    setShowMorePanels,
    setDarkpoolHighlight,
  });

  const filteredTapeBuffer = useMemo(
    () => applyTapeFilters(tapeBuffer),
    [tapeBuffer, applyTapeFilters]
  );

  // Bug 9: strike-stack computation over the filtered in-memory buffer (up to 5k rows).
  const compoundTickers = useMemo<Set<string>>(() => {
    const stacks = computeFlowStrikeStacks(filteredTapeBuffer.slice(0, 5000), {
      minAlerts: 2,
      limit: HELIX_TOP_STRIKES_LIMIT,
    });
    return new Set(stacks.map((s) => s.ticker));
  }, [filteredTapeBuffer]);

  // Feature 6: detect opposing call+put flow within 30-min window (>= $500K each leg).
  // Detection logic lives in helix-signal-detection.ts (Tier 2 item #9) — shared with
  // the server cron that persists these firings for outcome grading, so the live badge
  // here and the persisted record can never disagree about what counts as a split.
  const splitFlowEntries = useMemo(
    () => detectSplitFlow(filteredTapeBuffer, Date.now()),
    [filteredTapeBuffer]
  );
  // The denominator BOTH radars were computed over. Same buffer the detectors get, and the same
  // eligibility rule they use — so the number the panels report cannot drift from what was
  // actually scanned. HELIX-MAP.md §9.0.
  const signalCoverage = useMemo(
    () => signalEligibility(filteredTapeBuffer),
    [filteredTapeBuffer]
  );
  const splitFlowTickers = useMemo(
    () => new Set(splitFlowEntries.map((e) => e.ticker)),
    [splitFlowEntries]
  );

  // Feature 7: earnings days until event (ticker → days, only ≤ 30d shown)
  const earningsDays = useMemo<Record<string, number>>(() => {
    const out: Record<string, number> = {};
    for (const [ticker, dateStr] of Object.entries(earningsMap)) {
      const diff = earningsDayDiffEt(dateStr);
      if (Number.isFinite(diff) && diff >= 0 && diff <= 30) out[ticker] = diff;
    }
    return out;
  }, [earningsMap]);

  // Feature 1: velocity spike detection — prints per 15min vs prior 15min window.
  // Same shared helix-signal-detection.ts as the split-flow detector above.
  const { velocityEntries, velocityTotal, velocitySpikeTickers } = useMemo(() => {
    const spikes = detectVelocitySpikes(filteredTapeBuffer, Date.now());
    return {
      velocityEntries: spikes.slice(0, VELOCITY_RADAR_DISPLAY_LIMIT),
      // The FULL count, handed to the panel so its header can say "8 of 14" rather than assert
      // that 8 is how many there were. `velocitySpikeTickers` below is deliberately built from the
      // full list — the tape badges every spiking ticker — which is exactly why the radar must not
      // claim a smaller number: one computation, two surfaces, and they were disagreeing.
      velocityTotal: spikes.length,
      velocitySpikeTickers: new Set(spikes.map((e) => e.ticker)),
    };
  }, [filteredTapeBuffer]);

  // Feature 2: coordinated signal — dark pool block + options sweep on same ticker within 5 min
  const coordinatedTickers = useMemo<Set<string>>(() => {
    if (!darkPoolPrints.length) return new Set();
    const WINDOW_MS = 5 * 60 * 1000;
    const coordinated = new Set<string>();

    for (const alert of filteredTapeBuffer) {
      // Gap #6: raw new Date(alerted_at) was NaN for undated rows, so abs(NaN) > WINDOW
      // is always false and COORD never fired. Use flowFreshnessAtMs (the file's helper) and
      // skip rows with no trustworthy time — they can't be time-correlated to a block.
      const alertTime = flowFreshnessAtMs(alert);
      if (alertTime == null) continue;
      const hasBlock = hasCoincidentBlock(darkPoolPrints, alert.ticker, alertTime, WINDOW_MS);
      if (hasBlock) coordinated.add(alert.ticker);
    }
    return coordinated;
  }, [filteredTapeBuffer, darkPoolPrints]);

  // Feature 11: sector rotation — aggregate flow premium by sector
  const sectorFlowEntries = useMemo<SectorFlowEntry[]>(() => {
    const map = new Map<string, { callPremium: number; putPremium: number; flows: FlowAlert[] }>();

    for (const alert of filteredTapeBuffer) {
      const sector = getSector(alert.ticker);
      const cur = map.get(sector) ?? { callPremium: 0, putPremium: 0, flows: [] };
      if (alert.option_type === "CALL") cur.callPremium += alert.premium;
      else if (alert.option_type === "PUT") cur.putPremium += alert.premium;
      // gap-#6: UNKNOWN/typeless prints count toward NEITHER side (never fabricate a put)
      cur.flows.push(alert);
      map.set(sector, cur);
    }

    return Array.from(map.entries())
      .map(([sector, { callPremium, putPremium, flows }]) => {
        const total   = callPremium + putPremium;
        // `50` here was a fabricated even split; a sector with no premium has no share.
        const callPct = total > 0 ? Math.round((callPremium / total) * 100) : null;
        return { sector, callPremium, putPremium, total, callPct, direction: readDirection(flows) };
      })
      .filter((e) => e.total >= 100_000)
      .sort((a, b) => b.total - a.total)
      .slice(0, 10);
  }, [filteredTapeBuffer]);

  // Feature 12: Night Hawk plays enriched with flow conviction from the loaded tape.
  const { nighthawkPlaysWithFlow, hawkTickers } = useMemo(() => {
    if (!nighthawkEdition?.plays?.length) {
      return { nighthawkPlaysWithFlow: [] as NightHawkPlayWithFlow[], hawkTickers: new Set<string>() };
    }

    const alertsByTicker = new Map<
      string,
      { callPremium: number; putPremium: number; topPrint: number; count: number; flows: FlowAlert[] }
    >();
    for (const a of filteredTapeBuffer) {
      const e = alertsByTicker.get(a.ticker) ?? { callPremium: 0, putPremium: 0, topPrint: 0, count: 0, flows: [] };
      if (a.option_type === "CALL") e.callPremium += a.premium;
      else if (a.option_type === "PUT") e.putPremium += a.premium;
      if (a.premium > e.topPrint) e.topPrint = a.premium;
      e.count += 1;
      e.flows.push(a);
      alertsByTicker.set(a.ticker, e);
    }

    const playsWithFlow: NightHawkPlayWithFlow[] = nighthawkEdition.plays.map((play) => {
      const agg = alertsByTicker.get(play.ticker) ?? { callPremium: 0, putPremium: 0, topPrint: 0, count: 0, flows: [] };
      const { callPremium, putPremium, topPrint, count: printCount, flows } = agg;
      const totalPremium = callPremium + putPremium;

      const isLong = play.direction?.toLowerCase().includes("long") ||
                     play.direction?.toLowerCase().includes("bull");
      // Agreement is a claim about DIRECTION, so it reads the aggression-aware rule rather than
      // call-vs-put share: a wall of SOLD calls is bearish flow, and under the old rule it
      // "confirmed" a long thesis. Measured live 2026-08-23 over the 59 tickers at the $2M
      // strong-conviction gate: 32 (54%) disagreed, CG among them at 100% call premium, 100%
      // readable, verdict BEARISH.
      const flowRead      = readDirection(flows);
      const flowThesis    = thesisAgreement(flowRead, Boolean(isLong));
      const flowAgreement = thesisAgreementConfirms(flowThesis);

      // "strong" still requires genuine agreement — and now that is evidenced agreement, so an
      // unreadable tape can no longer produce it. That is the intended effect, not a side effect:
      // conviction asserted from flow nobody could read is the thing being removed.
      const conviction = totalPremium >= 2_000_000 && flowAgreement ? "strong"
        : totalPremium >= 500_000 ? "moderate"
        : totalPremium > 0       ? "weak"
        : "none";

      return {
        ...play,
        flowData: {
          callPremium,
          putPremium,
          totalPremium,
          topPrint,
          printCount,
          flowAgreement,
          flowThesis,
          flowRead,
          conviction,
        },
      } as NightHawkPlayWithFlow;
    });

    return {
      nighthawkPlaysWithFlow: playsWithFlow,
      hawkTickers: new Set(nighthawkEdition.plays.map((p) => p.ticker)),
    };
  }, [nighthawkEdition, filteredTapeBuffer]);

  const flowFetchParams = useCallback(
    () => ({
      limit: HELIX_FLOW_PAGE_SIZE,
      since_hours: HELIX_FLOW_DEFAULT_SINCE_HOURS,
      min_premium: Math.max(FLOOR_PREMIUM, minPremium),
      ticker: tickerFilter || undefined,
      max_dte: dteFilterMaxDte(dteFilter),
    }),
    [minPremium, tickerFilter, dteFilter]
  );

  // ── Data loading ──────────────────────────────────────────────────────────
  const loadFlows = useCallback(async () => {
    const generation = ++loadGenerationRef.current;
    // loadFlows only ever runs when `flowFetchParams` (the filter) changed identity — see the
    // `[loadFlows]` effect below — so this is the one place a genuine filter change can be
    // observed, distinct from refreshHead's routine polling which never fires this function.
    ++filterGenerationRef.current;
    try {
      const d = await fetchFlows(flowFetchParams());
      if (generation !== loadGenerationRef.current) return;
      const seeded = new Set<string>();
      for (const a of d.flows as Array<FlowAlert & { alert_id?: string }>) {
        const id = flowAlertId(a);
        if (id) seeded.add(id);
        seeded.add(flowCompositeKey(a));
      }
      seenRef.current = seeded;
      setHasMorePages(Boolean(d.has_more));
      setNextBefore(d.next_before ?? null);
      hasOlderPagesRef.current = false;
      setAlerts(d.flows);
      setLive(true);
    } catch {
      setLive(false);
    } finally {
      setLoading(false);
    }
  }, [flowFetchParams]);

  const loadOlderFlows = useCallback(async () => {
    if (!nextBefore || loadingOlder) return;
    setLoadingOlder(true);
    try {
      // Guarded against `filterGenerationRef` (not `loadGenerationRef`, which `refreshHead`'s
      // routine 30s poll also bumps with no filter change at all — reusing it here would
      // discard a perfectly valid older-page fetch any time a poll tick landed mid-fetch, a
      // false positive on the common case). See `applyIfGenerationUnchanged` above.
      await applyIfGenerationUnchanged(
        () => fetchFlows({ ...flowFetchParams(), before: nextBefore }),
        () => filterGenerationRef.current,
        (d) => {
          for (const a of d.flows as Array<FlowAlert & { alert_id?: string }>) {
            const id = flowAlertId(a);
            if (id) seenRef.current.add(id);
            seenRef.current.add(flowCompositeKey(a));
          }
          setAlerts((prev) => appendFlowTapePage(prev, d.flows));
          setHasMorePages(Boolean(d.has_more));
          setNextBefore(d.next_before ?? null);
          hasOlderPagesRef.current = true;
        }
      );
    } catch (e) {
      console.warn("[FlowFeed] load older:", e);
    } finally {
      setLoadingOlder(false);
    }
  }, [flowFetchParams, nextBefore, loadingOlder]);

  const refreshHead = useCallback(async () => {
    const generation = ++loadGenerationRef.current;
    try {
      const d = await fetchFlows(flowFetchParams());
      if (generation !== loadGenerationRef.current) return;
      for (const a of d.flows as Array<FlowAlert & { alert_id?: string }>) {
        const id = flowAlertId(a);
        if (id) seenRef.current.add(id);
        seenRef.current.add(flowCompositeKey(a));
      }
      setHasMorePages((prev) => (hasOlderPagesRef.current ? prev : Boolean(d.has_more)));
      setNextBefore((prev) => (hasOlderPagesRef.current ? prev : d.next_before ?? null));
      setAlerts((prev) =>
        hasOlderPagesRef.current ? mergeFlowTapeHead(prev, d.flows) : d.flows
      );
      setLive(true);
    } catch {
      setLive(false);
    }
  }, [flowFetchParams]);

  useEffect(() => { setLoading(true); loadFlows(); }, [loadFlows]);

  const tapeFilterSnapshot = useMemo(
    () => ({
      dteFilter,
      typeFilter,
      whalesOnly,
      indicesOnly,
      watchlistOnly,
      tickerFilter,
      directionFilter,
      openingOnly,
    }),
    [dteFilter, typeFilter, whalesOnly, indicesOnly, watchlistOnly, tickerFilter, directionFilter, openingOnly]
  );

  const applyHelixPreset = useCallback((presetId: string) => {
    const preset = HELIX_FILTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next = applyHelixFilterPreset(preset);
    setMinPremium(next.minPremium);
    setTypeFilter(next.typeFilter);
    setWhalesOnly(next.whalesOnly);
    setDteFilter(next.dteFilter);
    setIndicesOnly(next.indicesOnly);
    setDirectionFilter(next.directionFilter);
    setOpeningOnly(next.openingOnly);
  }, []);

  const resetHelixFilters = useCallback(() => {
    setMinPremium(HELIX_DEFAULT_TAPE_FILTERS.minPremium);
    setTypeFilter(HELIX_DEFAULT_TAPE_FILTERS.typeFilter);
    setWhalesOnly(HELIX_DEFAULT_TAPE_FILTERS.whalesOnly);
    setDteFilter(HELIX_DEFAULT_TAPE_FILTERS.dteFilter);
    setIndicesOnly(HELIX_DEFAULT_TAPE_FILTERS.indicesOnly);
    setDirectionFilter(HELIX_DEFAULT_TAPE_FILTERS.directionFilter);
    setOpeningOnly(HELIX_DEFAULT_TAPE_FILTERS.openingOnly);
    setTickerFilter("");
    setWatchlistOnly(false);
  }, []);

  useEffect(() => {
    filterBackfillPagesRef.current = 0;
    filterBackfillInFlightRef.current = false;
  }, [tapeFilterSnapshot]);

  useEffect(() => {
    if (filterBackfillInFlightRef.current) return;
    if (
      !shouldAutoBackfillTape({
        filters: tapeFilterSnapshot,
        filteredCount: filteredTapeBuffer.length,
        hasMorePages,
        loading,
        loadingOlder,
        replayMode,
        pagesLoaded: filterBackfillPagesRef.current,
      })
    ) {
      return;
    }

    filterBackfillInFlightRef.current = true;
    filterBackfillPagesRef.current += 1;
    setAutoBackfilling(true);
    void loadOlderFlows().finally(() => {
      filterBackfillInFlightRef.current = false;
      setAutoBackfilling(false);
    });
  }, [
    tapeFilterSnapshot,
    filteredTapeBuffer.length,
    hasMorePages,
    loading,
    loadingOlder,
    replayMode,
    loadOlderFlows,
  ]);

  useEffect(() => {
    let poll: ReturnType<typeof setInterval> | null = null;
    const go   = () => { if (!poll) poll = setInterval(refreshHead, FLOW_POLL_MS); };
    const stop = () => { if (poll) { clearInterval(poll); poll = null; } };

    const conn = createFlowEventSource(
      (alert) => {
        // Gap #13: prefer the canonical alert_id (matches the persist ON-CONFLICT id);
        // the composite is the cross-path fallback that tolerates sub-second drift vs the
        // DB-served REST rows (which carry no alert_id). A hit on EITHER key is a dupe.
        const widened = alert as FlowAlert & { alert_id?: string };
        const idKey = flowAlertId(widened);
        const compositeKey = flowCompositeKey(alert);
        if ((idKey && seenRef.current.has(idKey)) || seenRef.current.has(compositeKey)) return;
        if (idKey) seenRef.current.add(idKey);
        seenRef.current.add(compositeKey);
        // Trim seenRef when it grows large; keep newest 1000 to prevent unbounded memory growth
        if (seenRef.current.size > 2000) {
          const entries = Array.from(seenRef.current);
          seenRef.current = new Set(entries.slice(-1000));
        }
        setAlerts((prev) => {
          const idx = findMatchingFlow(prev, alert);
          if (idx >= 0) {
            const merged = mergeFlowAlerts(alert, prev[idx]);
            const rest = prev.filter((_, i) => i !== idx);
            return [merged, ...rest];
          }
          return [alert, ...prev];
        });
        setLive(true);
        // Bug 14: play beep for whale prints when audio is enabled
        if (audioEnabledRef.current && alert.premium >= WHALE_PRINT_PREMIUM) playWhaleBeep();
      },
      { onOpen: () => { setLive(true); stop(); }, onClose: () => { setLive(false); go(); refreshHead(); } }
    );
    if (conn) return () => { conn.close(); stop(); };
    go();
    return () => stop();
  }, [refreshHead]);

  // ── Replay ────────────────────────────────────────────────────────────────
  const startReplay = useCallback(() => {
    if (!alerts.length) return;
    const sorted = [...alerts].sort(compareFlowAlertsByTimeAsc);
    replaySourceRef.current = sorted;
    replayIdxRef.current    = 0;
    setReplayAlerts([]);
    setReplayMode(true);
    if (replayTimerRef.current) clearInterval(replayTimerRef.current);
    replayTimerRef.current = setInterval(() => {
      const idx = replayIdxRef.current;
      const src = replaySourceRef.current;
      if (idx >= src.length) { if (replayTimerRef.current) clearInterval(replayTimerRef.current); return; }
      setReplayAlerts((prev) => [src[idx], ...prev]);
      replayIdxRef.current = idx + 1;
    }, REPLAY_TICK_MS / Math.max(0.1, replaySpeed));
  }, [alerts, replaySpeed]);

  // Bug 12: restart replay interval when speed changes mid-replay
  useEffect(() => {
    if (!replayMode) return;
    if (replayTimerRef.current) clearInterval(replayTimerRef.current);
    const src = replaySourceRef.current;
    replayTimerRef.current = setInterval(() => {
      const idx = replayIdxRef.current;
      if (idx >= src.length) { if (replayTimerRef.current) clearInterval(replayTimerRef.current); return; }
      setReplayAlerts((prev) => [src[idx], ...prev]);
      replayIdxRef.current = idx + 1;
    }, REPLAY_TICK_MS / Math.max(0.1, replaySpeed));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replaySpeed, replayMode]);

  const stopReplay = useCallback(() => {
    if (replayTimerRef.current) { clearInterval(replayTimerRef.current); replayTimerRef.current = null; }
    setReplayMode(false);
    setReplayAlerts([]);
  }, []);

  useEffect(() => () => { if (replayTimerRef.current) clearInterval(replayTimerRef.current); }, []);

  const displayAlerts = useMemo(() => {
    return [...filteredTapeBuffer].sort((a, b) => {
      const am = flowTimeMs(a);
      const bm = flowTimeMs(b);
      if (am == null && bm == null) return 0;
      if (am == null) return 1;
      if (bm == null) return -1;
      return bm - am;
    });
  }, [filteredTapeBuffer]);

  // Tape freshness — newest print age drives an honest LIVE/STALE badge.
  // Connection success alone is NOT data freshness: a stale tape over a weekend
  // or a dead ingest must read STALE, not green LIVE.
  // Gap #6: derive "newest" from the freshest row with a TRUSTWORTHY alerted_at —
  // never from a row whose time UW omitted (those would otherwise read as epoch 0 /
  // NaN and either falsely age the tape or mask a genuinely stale one).
  // BUG FIX (2026-09-03): also exclude a print dated beyond FUTURE_PRINT_TOLERANCE_MS into
  // the future (UW clock skew / bad alerted_at) — using it as "newest" made dataAgeMs
  // negative below, which trivially passed `dataAgeMs > 5min` as false and painted the
  // badge green LIVE for a tape that could actually be dead. signalWindowAgeMs is the same
  // future-timestamp guard the split/velocity detectors already apply to this exact field.
  const newestAt = useMemo(() => {
    let max = 0;
    const nowMs = Date.now();
    for (const a of displayAlerts) {
      const ms = flowFreshnessAtMs(a);
      if (ms == null || signalWindowAgeMs(ms, nowMs) == null) continue;
      if (ms > max) max = ms;
    }
    return max;
  }, [displayAlerts]);
  // Age ticker — without this the "Ns ago" label and the 5-min Stale flip only
  // advance when a new flow event arrives, so during quiet periods the displayed
  // age freezes (and a tape can read "Live" past the stale threshold). A 10s timer
  // re-renders ONLY this label off the already-held newestAt — no network fetch.
  // 10s precision is sufficient: the stale threshold is 5 min and the age label
  // rounds to the nearest second/minute anyway.
  const [ageTick, setAgeTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setAgeTick((t) => t + 1), 10_000);
    return () => clearInterval(id);
  }, []);
  const dataAgeMs = useMemo(
    () => (newestAt ? Math.max(0, Date.now() - newestAt) : null),
    // ageTick is intentional: it is the heartbeat that re-evaluates Date.now().
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [newestAt, ageTick],
  );
  const dataStale = dataAgeMs != null && dataAgeMs > 5 * 60_000;
  const newestAgeLabel =
    dataAgeMs == null || !Number.isFinite(dataAgeMs)
      ? "—"
      : dataAgeMs < 60_000
        ? `${Math.round(dataAgeMs / 1000)}s ago`
        : dataAgeMs < 3_600_000
          ? `${Math.round(dataAgeMs / 60_000)}m ago`
          : `${Math.round(dataAgeMs / 3_600_000)}h ago`;

  const analyticsScopeLabel = useMemo(
    () => formatHelixAnalyticsScopeLabel(tapeFilterSnapshot),
    [tapeFilterSnapshot]
  );
  const marketWidePanels = showMarketWideAnalyticsPanels(tickerFilter);
  const scopedTicker = tickerFilter.trim().toUpperCase();

  const nighthawkPlaysVisible = useMemo(() => {
    if (!scopedTicker) return nighthawkPlaysWithFlow;
    return nighthawkPlaysWithFlow.filter((p) => p.ticker === scopedTicker);
  }, [nighthawkPlaysWithFlow, scopedTicker]);

  const analyticsBackfillActive =
    (autoBackfilling || loadingOlder) &&
    isRestrictiveTapeFilter(tapeFilterSnapshot) &&
    !replayMode;

  const csvFilterSummary = helixFilterSummary({
    minPremium,
    typeFilter,
    dteFilter,
    tickerFilter,
    whalesOnly,
    directionFilter,
    openingOnly,
  });

  const flowTapeProps = {
    flows: displayAlerts,
    live,
    loading,
    density,
    typeFilter,
    tickerFilter,
    hasData: alerts.length > 0,
    compoundTickers,
    onTickerClick: setSelectedTicker,
    onContractClick: (flow: FlowAlert) => setSelectedContract(flow),
    replayMode,
    splitFlowTickers,
    earningsDays,
    velocitySpikeTickers,
    coordinatedTickers,
    hawkTickers,
    watchlistTickers: watchlist.watchlistSet,
    onToggleStar: watchlist.toggle,
    hasMorePages: !replayMode && hasMorePages,
    loadingOlder: loadingOlder || autoBackfilling,
    autoBackfilling,
    onLoadOlder: loadOlderFlows,
  };

  const analyticsRailHeader = (
    <>
      {nativeShell ? (
        <IosSectionHeader
          label={`Analytics · ${analyticsScopeLabel}`}
          action={{
            label: showMorePanels ? "Fewer panels" : "More panels",
            onClick: () => setShowMorePanels((v) => !v),
          }}
        />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="helix-pro-rail-section-label">Analytics</span>
            <span className="helix-analytics-scope-label">{analyticsScopeLabel}</span>
          </div>
          <button
            type="button"
            onClick={() => setShowMorePanels((v) => !v)}
            className="helix-pro-tool-btn shrink-0"
          >
            {showMorePanels ? "Fewer panels" : "More panels"}
          </button>
        </div>
      )}
      {analyticsBackfillActive && (
        <p className="helix-analytics-backfill-hint" role="status">
          Loading matching history…
        </p>
      )}
    </>
  );

  const analyticsRail = (
    <>
      {analyticsRailHeader}
      <HighScorePrints
        alerts={displayAlerts}
        loading={loading}
        onSelect={setSelectedContract}
        timeAnchor={ageTick}
      />
      <div className="helix-analytics-wide">
        <NetPremiumLeaderboard alerts={displayAlerts} loading={loading} />
      </div>
      <ExpiryConcentration alerts={displayAlerts} loading={loading} />
      <div className="helix-analytics-wide">
        <StrikeStackDetector alerts={displayAlerts} onSelectTicker={setSelectedTicker} />
      </div>
      <DarkPoolPanel tapeTicker={tickerFilter} highlight={darkpoolHighlight} />
    </>
  );

  const moreAnalyticsPanels = (
    <>
      {marketWidePanels && (
        <VelocityRadar
          entries={velocityEntries}
          totalSpikes={velocityTotal}
          onTickerClick={setSelectedTicker}
          eligibility={signalCoverage}
        />
      )}
      <NightHawkFlowPanel
        plays={nighthawkPlaysVisible}
        editionFor={nighthawkEdition?.edition_for}
        scopedTicker={scopedTicker || undefined}
        onTickerClick={setSelectedTicker}
      />
      <SplitFlowRadar entries={splitFlowEntries} onTickerClick={setSelectedTicker} eligibility={signalCoverage} />
      {/* Strike price is only a shared axis for ONE underlying — $150 on AAPL and $150 on GME
          are unrelated levels — so this only renders once the tape is scoped to a single name
          (the same condition ExpiryConcentration's sibling market-wide panels below invert). */}
      {!marketWidePanels && <StrikeVolumeProfile alerts={displayAlerts} loading={loading} />}
      <ExecutionAnalysisPanel alerts={displayAlerts} loading={loading} />
      <RouteBreakdown alerts={displayAlerts} loading={loading} />
      {marketWidePanels && (
        <SessionCorrelationMatrix
          alerts={displayAlerts}
          loading={loading}
          onSelectTicker={setSelectedTicker}
        />
      )}
      {marketWidePanels && (
        <FlowClusterPanel alerts={displayAlerts} onSelectTicker={setSelectedTicker} />
      )}
      <SignalOutcomeTracker />
      {marketWidePanels && <SectorFlowPanel entries={sectorFlowEntries} />}
      <div className="helix-analytics-grid-wide">
        <CumulativeNetPremiumChart alerts={displayAlerts} />
      </div>
    </>
  );

  return (
    <div className="desk-layout helix-desk helix-pro-desk helix-desk-terminal">
      {nativeShell && <FlowBrief />}

      {/* ── Watchlist rail (P2) ─────────────────────────────────────────── */}
      {!nativeShell && (
        <WatchlistBar
          watchlist={watchlist.watchlist}
          activeTicker={tickerFilter}
          onSelect={(t) => setTickerFilter(t)}
          onRemove={watchlist.remove}
          onClear={() => { watchlist.clear(); setWatchlistOnly(false); }}
        />
      )}

      {nativeShell && (
        <IosNativeSegment
          value={iosView}
          onChange={setIosView}
          accent="#bf5fff"
          variant="compact"
          aria-label="HELIX lens"
          className="ios-native-desk-segment"
          segments={[
            { id: "tape", label: "Live tape" },
            { id: "analytics", label: "Analytics" },
          ]}
        />
      )}

      {nativeShell && watchlist.watchlist.length > 0 && (
        <IosNativeChipRail
          ariaLabel="Watchlist"
          value={tickerFilter}
          onChange={setTickerFilter}
          chips={[
            { id: "", label: "ALL" },
            ...watchlist.watchlist.map((t) => ({ id: t, label: t })),
          ]}
        />
      )}

      {/* ── Filter bar ──────────────────────────────────────────────────── */}
      {nativeShell ? (
        <div className="helix-native-toolbar">
          <IosSectionHeader
            label={iosView === "tape" ? "Tape filters" : "Scope & filters"}
            action={{
              label: helixToolsOpen ? "Hide tools" : "More tools",
              onClick: () => setHelixToolsOpen((v) => !v),
            }}
          />
          <div className="helix-native-toolbar-row">
            <div className="flow-seg-group">
              {(["ALL", "CALL", "PUT"] as TypeFilter[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(t)}
                  className={clsx(
                    "flow-seg-btn",
                    typeFilter === t &&
                      (t === "CALL"
                        ? "flow-seg-btn-active-call"
                        : t === "PUT"
                          ? "flow-seg-btn-active-put"
                          : "flow-seg-btn-active-all")
                  )}
                >
                  {t}
                </button>
              ))}
            </div>
            <input
              value={tickerFilter}
              onChange={(e) => {
                const val = e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6);
                setTickerFilter(val);
              }}
              placeholder="Ticker"
              aria-label="Search ticker"
              maxLength={6}
              // outline-none resets the browser default; the focus-visible:ring below reuses
              // this same input's own emerald/lime (#00e666 / rgba(0,230,118,…)) border/text
              // color family for the replacement, so a keyboard user tabbing to this ticker
              // search field (the iOS native Helix tape toolbar) gets a visible indicator
              // consistent with the field's own styling rather than an invented color.
              className="helix-native-ticker-input font-mono font-bold rounded-lg border bg-[rgba(8,9,14,0.85)] outline-none focus-visible:ring-2 focus-visible:ring-[rgba(0,230,118,0.6)] tracking-widest uppercase border-[rgba(0,230,118,0.35)] text-[#a3e635] placeholder:text-[rgba(0,230,118,0.35)]"
            />
          </div>
          {iosView === "tape" ? (
          <div className="helix-native-toolbar-row">
            <div className="flow-seg-group">
              {HELIX_PREMIUM_PRESETS.map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setMinPremium(v)}
                  className={clsx("flow-seg-btn", minPremium === v && "flow-seg-btn-active-all")}
                >
                  {v >= 1_000_000 ? `$${v / 1_000_000}M+` : `$${v / 1000}K+`}
                </button>
              ))}
            </div>
          </div>
          ) : null}
          {helixToolsOpen ? (
            <div className="helix-native-toolbar-tools">
              <button
                type="button"
                onClick={replayMode ? stopReplay : startReplay}
                disabled={!replayMode && alerts.length === 0}
                className={clsx(
                  "font-mono text-[10px] font-semibold px-3 py-[5px] rounded-lg border transition-all",
                  replayMode
                    ? "border-gold/70 text-gold bg-gold/15"
                    : "border-[rgba(0,230,118,0.3)] text-[#a3e635]"
                )}
              >
                {replayMode ? "■ Stop" : "▶ Replay"}
              </button>
              {replayMode &&
                [0.5, 1, 2].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setReplaySpeed(s)}
                    className={clsx(
                      "font-mono text-[10px] px-1.5 py-[3px] rounded border",
                      replaySpeed === s
                        ? "bg-gold/20 text-gold border-gold/60"
                        : "text-cyan-400 border-white/10"
                    )}
                  >
                    {s}×
                  </button>
                ))}
              <button
                type="button"
                onClick={() => setAudioEnabled((v) => !v)}
                className={clsx(
                  "font-mono text-[10px] font-semibold px-2 py-[5px] rounded-lg border",
                  audioEnabled ? "border-purple/60 text-purple-light bg-purple/15" : "border-white/10 text-cyan-400"
                )}
              >
                {audioEnabled ? "Audio on" : "Audio"}
              </button>
              <button
                type="button"
                onClick={() => setWatchlistOnly((v) => !v)}
                disabled={watchlist.watchlist.length === 0}
                className={clsx(
                  "font-mono text-[10px] font-semibold px-2 py-[5px] rounded-lg border disabled:opacity-30",
                  watchlistOnly ? "border-gold/70 text-gold bg-gold/15" : "border-cyan-800/40 text-cyan-400"
                )}
              >
                ★ Watch
              </button>
              <button
                type="button"
                onClick={() => exportCSV(displayAlerts, csvFilterSummary)}
                disabled={displayAlerts.length === 0}
                className="font-mono text-[10px] font-semibold px-2 py-[5px] rounded-lg border border-white/10 text-cyan-400 disabled:opacity-30"
              >
                Export CSV
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <HelixCommandBar
          minPremium={minPremium}
          onMinPremiumChange={setMinPremium}
          typeFilter={typeFilter}
          onTypeFilterChange={setTypeFilter}
          callCount={callCount}
          putCount={putCount}
          allCount={allCount}
          tickerFilter={tickerFilter}
          onTickerFilterChange={setTickerFilter}
          whalesOnly={whalesOnly}
          onWhalesOnlyChange={setWhalesOnly}
          dteFilter={dteFilter}
          onDteFilterChange={setDteFilter}
          indicesOnly={indicesOnly}
          onIndicesOnlyChange={setIndicesOnly}
          watchlistOnly={watchlistOnly}
          onWatchlistOnlyChange={setWatchlistOnly}
          watchlistCount={watchlist.watchlist.length}
          directionFilter={directionFilter}
          onDirectionFilterChange={setDirectionFilter}
          openingOnly={openingOnly}
          onOpeningOnlyChange={setOpeningOnly}
          density={density}
          onDensityChange={setDensity}
          onApplyPreset={applyHelixPreset}
          onResetFilters={resetHelixFilters}
          analyticsOpen={analyticsOpen}
          onAnalyticsOpenChange={setAnalyticsOpen}
          replayMode={replayMode}
          onReplayToggle={replayMode ? stopReplay : startReplay}
          replaySpeed={replaySpeed}
          onReplaySpeedChange={setReplaySpeed}
          audioEnabled={audioEnabled}
          onAudioToggle={() => setAudioEnabled((v) => !v)}
          onExportCsv={() => exportCSV(displayAlerts, csvFilterSummary)}
          exportDisabled={displayAlerts.length === 0}
          loading={loading}
          live={live}
          dataStale={dataStale}
          displayCount={displayAlerts.length}
          newestAgeLabel={newestAgeLabel}
          replayDisabled={!replayMode && alerts.length === 0}
        />
      )}

      {!nativeShell && (
        <>
          <HelixSessionPulseBar flows={displayAlerts} scopeLabel={analyticsScopeLabel} />
          <HelixHotTickersRail
            flows={filteredTapeBuffer}
            activeTicker={tickerFilter}
            onSelect={setTickerFilter}
          />
        </>
      )}

      {/* ── Main grid — table-first; analytics optional ─────────────────── */}
      <div
        className={clsx(
          "helix-desk-terminal-grid",
          !analyticsOpen && !nativeShell && "helix-desk-terminal-grid--tape-max"
        )}
      >
        <div
          key={nativeShell ? iosView : "tape"}
          className={clsx(
            "helix-desk-tape-col helix-ios-tape-col",
            nativeShell && iosView !== "tape" && "ios-native-panel-hidden",
            nativeShell && iosView === "tape" && "ios-native-panel-visible"
          )}
        >
          {scopedTicker ? (
            <HelixContextHeader alerts={displayAlerts} ticker={scopedTicker} className="mb-2" />
          ) : null}
          {compactTape ? (
            <HelixMobileFlowTape {...flowTapeProps} />
          ) : (
            <HelixFlowTable {...flowTapeProps} />
          )}
        </div>
        {(analyticsOpen || (nativeShell && iosView === "analytics")) && (
          <div
            key={nativeShell ? iosView : "analytics"}
            className={clsx(
              "helix-desk-analytics-rail helix-ios-analytics-col helix-pro-rail",
              nativeShell && iosView !== "analytics" && "ios-native-panel-hidden",
              nativeShell && iosView === "analytics" && "ios-native-panel-visible"
            )}
          >
            {analyticsRail}
          </div>
        )}
      </div>

      {/* "More panels" — fullscreen grid instead of stacking into the narrow rail
          (root cause: the rail is a fixed-width scrolling column, so appending 7
          more analytics panels into it meant scrolling the whole page to see any
          of them). */}
      <Modal
        open={showMorePanels}
        onClose={() => setShowMorePanels(false)}
        title={`All analytics panels · ${analyticsScopeLabel}`}
        size="lg"
        className="helix-analytics-overlay"
      >
        <div className="helix-analytics-overlay-grid">{moreAnalyticsPanels}</div>
      </Modal>

      {/* Ticker drawer — all prints for symbol */}
      <TickerDrawer
        ticker={selectedTicker}
        typeFilter={typeFilter}
        onClose={() => setSelectedTicker(null)}
        isStarred={selectedTicker ? watchlist.watchlistSet.has(selectedTicker) : false}
        onToggleStar={watchlist.toggle}
      />

      {/* Contract drilldown — per-leg volume/OI/fill history (FLOWCHECKER-style) */}
      <ContractDrilldownDrawer
        flow={selectedContract}
        sessionAlerts={displayAlerts}
        onClose={() => setSelectedContract(null)}
        onViewTicker={(t) => {
          setSelectedContract(null);
          setSelectedTicker(t);
        }}
      />

      {/* Persistent compliance disclaimer (matches SPX / GEX wording) — web only; native header carries tool context */}
      {!nativeShell && (
        <p className="helix-pro-disclaimer">Educational. Not advice. You decide.</p>
      )}
    </div>
  );
}
