"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPulseEventSource, type PulseStreamSnapshot } from "@/lib/api";
import type { SpxDeskPulse } from "@/features/spx/lib/spx-desk";
import {
  pulseChangePctFromPriorClose,
  restAnchoredIndexChangePct,
} from "@/features/spx/lib/spx-change-anchor";
import { computeVixTermStructure } from "@/lib/vix-term-utils";

function indexPrice(snap?: { price: number } | null): number | null {
  const p = snap?.price;
  return p != null && p > 0 ? p : null;
}

/** Exported for unit test only — the SSE overlay's field merge is pure and must stay checkable. */
export function overlayFromStream(
  snap: PulseStreamSnapshot,
  base?: SpxDeskPulse | null
): Partial<SpxDeskPulse> {
  const price = indexPrice(snap.spx);
  if (price == null) return {};

  const vix = indexPrice(snap.vix);
  const vix9d = indexPrice(snap.vix9d);
  const vix3m = indexPrice(snap.vix3m);
  const tick = indexPrice(snap.tick);
  const trin = indexPrice(snap.trin);
  const add = indexPrice(snap.add);

  const vixTerm =
    vix != null
      ? computeVixTermStructure(vix, vix9d, vix3m)
      : base?.vix_term;

  const tideOverlay: Partial<SpxDeskPulse> = snap.tide
    ? {
        tide_bias: snap.tide.bias,
        tide_call_premium: snap.tide.call_premium,
        tide_put_premium: snap.tide.put_premium,
      }
    : {};

  // BUG FIX (2026-11-14, round 545): tick/trin/add below overlay the REST pulse's own values
  // with whatever the SSE stream just pushed from the server's real-time index socket
  // (indexStore, via /api/market/spx/pulse/stream) — a genuine live print, never the breadth-
  // estimated proxy `resolveMarketInternals()` falls back to on the slower REST path. Every
  // prior field in this file reassigns its own value on every overlay tick, but
  // `internals_estimated` (the paired provenance flag `SpxDeskPulse` carries for exactly these
  // three fields) was never touched here — so a fresh real SSE tick/trin/add value kept
  // whatever "estimated" label the REST pulse's LAST poll happened to carry, pairing a live
  // number with a stale provenance flag describing an older, possibly-estimated value. Same bug
  // class as spx-desk-merge.ts's `mergePulseIntoDesk` `internals_estimated` fix, one layer
  // upstream: that merge-layer fix resolves provenance per sub-field based on which source
  // (`pulse` vs `base`) actually supplied the value — but it trusts `pulse.internals_estimated`
  // to already describe `pulse.tick`/`trin`/`add` correctly, which only holds if THIS overlay
  // keeps the pairing honest first. A value present in the SSE snap is always real (false); a
  // value that falls back to the REST base keeps that base's own provenance for the SAME field.
  const internalsEstimated = {
    tick: tick != null ? false : base?.internals_estimated?.tick ?? false,
    trin: trin != null ? false : base?.internals_estimated?.trin ?? false,
    add: add != null ? false : base?.internals_estimated?.add ?? false,
  };

  return {
    available: true,
    polled_at: snap.t ? new Date(snap.t).toISOString() : new Date().toISOString(),
    price,
    // DERIVE, don't transport — the same rule the REST pulse already follows
    // (spx-desk.ts:1683/2017). `snap.spx.change_pct` arrives from polygon-socket.ts's indexStore,
    // where the anchor it was measured against is NOT carried with it: `open_source:"rest"` anchors
    // to the PRIOR CLOSE (seedSessionOpenFromRest derives it from Polygon's session.change_percent)
    // while `open_source:"ws-bar"` anchors to a BAR OPEN — and the REST seed only runs on a connect
    // after 09:31 ET, so a replica connected before the bell rides a bar-open anchor all session.
    // Spreading that over the derived REST value made the SSE overlay disagree with the tile it
    // overwrote by exactly the overnight gap, which is the 2026-08-07 P0 arriving through a second
    // door. Deriving here makes the two paths agree by construction: same price, same prior close,
    // same arithmetic. Falls back to the transported value only when there is no prior close to
    // derive from (pre-open cold cache) — strictly no worse than before.
    spx_change_pct: pulseChangePctFromPriorClose(
      price,
      base?.prior_close,
      snap.spx?.change_pct ?? base?.spx_change_pct ?? null
    ),
    vix: vix ?? base?.vix ?? null,
    // VIX has no prior close on the pulse payload — gate transported change% on REST anchor only.
    vix_change_pct: restAnchoredIndexChangePct(snap.vix, base?.vix_change_pct ?? null),
    tick: tick ?? base?.tick ?? null,
    trin: trin ?? base?.trin ?? null,
    add: add ?? base?.add ?? null,
    internals_estimated: internalsEstimated,
    vix_term: vixTerm,
    above_vwap:
      base?.vwap != null && base.vwap > 0 ? price >= base.vwap : base?.above_vwap ?? false,
    ...tideOverlay,
  };
}

/** Live Polygon index overlay via SSE — merges over REST pulse for structure fields. */
export function usePulseStream(
  basePulse?: SpxDeskPulse | null,
  onConnectionChange?: (connected: boolean) => void
): { pulse: SpxDeskPulse | undefined; sseConnected: boolean } {
  const [overlay, setOverlay] = useState<Partial<SpxDeskPulse> | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const baseRef = useRef(basePulse);
  baseRef.current = basePulse;
  const onConnectionChangeRef = useRef(onConnectionChange);
  onConnectionChangeRef.current = onConnectionChange;

  useEffect(() => {
    const conn = createPulseEventSource(
      (snap) => {
        setOverlay((prev) => ({
          ...prev,
          ...overlayFromStream(snap, baseRef.current ?? undefined),
        }));
      },
      {
        onOpen: () => {
          setSseConnected(true);
          onConnectionChangeRef.current?.(true);
        },
        onClose: () => {
          setSseConnected(false);
          onConnectionChangeRef.current?.(false);
        },
      }
    );

    return () => {
      conn?.close();
    };
  }, []);

  const pulse = useMemo((): SpxDeskPulse | undefined => {
    if (!basePulse && !overlay) return undefined;
    if (!basePulse) return overlay as SpxDeskPulse;
    if (!overlay) return basePulse;
    return { ...basePulse, ...overlay };
  }, [basePulse, overlay]);

  return { pulse, sseConnected };
}
