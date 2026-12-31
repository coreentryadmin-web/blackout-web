"use client";

import Link from "next/link";
import type { PublicGexSnapshot } from "@/lib/public-gex-snapshot-types";
import { usePublicGex } from "./usePublicGex";

type Row = { key: string; label: string; value: number; tone: "call" | "spot" | "flip" | "put" };

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

function fmtDelta(d: number): string {
  const r = Math.round(d);
  if (r === 0) return "at spot";
  return `${r > 0 ? "+" : "−"}${fmt(Math.abs(r))} pts`;
}

/** Pure: the ladder rows, highest level first. Exported for tests. */
export function ladderRows(g: Pick<PublicGexSnapshot, "spot" | "call_wall" | "put_wall" | "flip">): Row[] {
  const rows: Row[] = [];
  if (g.call_wall != null) rows.push({ key: "call", label: "Call wall", value: g.call_wall, tone: "call" });
  if (g.spot != null) rows.push({ key: "spot", label: "Spot", value: g.spot, tone: "spot" });
  if (g.flip != null) rows.push({ key: "flip", label: "Gamma flip", value: g.flip, tone: "flip" });
  if (g.put_wall != null) rows.push({ key: "put", label: "Put wall", value: g.put_wall, tone: "put" });
  return rows.sort((a, b) => b.value - a.value);
}

function freshness(age: number | null | undefined): string {
  if (age == null) return "—";
  if (age < 5) return "live";
  if (age < 120) return `${age}s ago`;
  return `${Math.round(age / 60)}m ago`;
}

/**
 * Hero "dealer map": the call wall / spot / flip / put wall ladder for the live public GEX
 * snapshot. Same feed and self-heal as the live strip and the gamma promo — no invented data;
 * when the snapshot is unavailable it says so.
 */
export function HeroGammaLadder({ gamma: initial }: { gamma: PublicGexSnapshot }) {
  const g = usePublicGex(initial);
  const ticker = (g.ticker || "SPX").toUpperCase();
  const has = g.spot != null && (g.available || g.degraded);
  const rows = has ? ladderRows(g) : [];
  const spot = g.spot ?? 0;
  const posture =
    g.posture === "long"
      ? { chip: "Long gamma", note: "Dealers dampen moves" }
      : g.posture === "short"
        ? { chip: "Short gamma", note: "Dealers amplify moves" }
        : null;

  return (
    <aside className="hgl" aria-label={`${ticker} dealer positioning`}>
      <div className="hgl-head">
        <span className="hgl-title">{ticker} · Dealer map</span>
        <span className={`hgl-live${has && !g.degraded ? "" : " hgl-live--warn"}`}>
          <span className="hgl-dot" aria-hidden />
          {has ? (g.degraded ? "Cached" : freshness(g.snapshot_data_age_seconds)) : "Warming up"}
        </span>
      </div>

      {has ? (
        <>
          {posture ? (
            <div className={`hgl-posture hgl-posture--${g.posture}`}>
              <b>{posture.chip}</b>
              <span>{posture.note}</span>
            </div>
          ) : null}
          <ol className="hgl-rows">
            {rows.map((r) => (
              <li key={r.key} className={`hgl-row hgl-row--${r.tone}`}>
                <span className="hgl-label">{r.label}</span>
                <span className="hgl-val">{fmt(r.value)}</span>
                <span className="hgl-delta">{r.tone === "spot" ? "now" : fmtDelta(r.value - spot)}</span>
              </li>
            ))}
          </ol>
          {g.read ? <p className="hgl-read">{g.read}</p> : null}
        </>
      ) : (
        <p className="hgl-read">The live snapshot is warming up. Levels appear here as soon as the feed reports.</p>
      )}

      <Link href="/tools/gamma-snapshot" prefetch={false} className="hgl-cta">
        Open the full free snapshot <span aria-hidden>→</span>
      </Link>
    </aside>
  );
}
