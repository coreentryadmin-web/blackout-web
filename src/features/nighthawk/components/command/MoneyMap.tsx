"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CompanyIcon } from "@/features/nighthawk/components/command/CompanyIcon";
import { bullShare, type ScanName } from "@/lib/nighthawk/scan-build";
import { treemap } from "@/lib/nighthawk/treemap";

const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);

/** Red through slate to green. Money with no clear side stays slate. */
function shade(share: number | null): string {
  if (share == null) return "rgb(38,42,51)";
  const k = Math.min(1, Math.abs(share - 50) / 38) ** 0.8;
  const [r, g, b] = share >= 50 ? [13, 138, 88] : [176, 40, 56];
  const mix = (a: number, z: number) => Math.round(a + (z - a) * k);
  return `rgb(${mix(38, r)},${mix(42, g)},${mix(51, b)})`;
}

/** Bullish money above the line, bearish below, across the session. */
export function Pulse({ data }: { data: number[] }) {
  const max = Math.max(1, ...data.map(Math.abs));
  return (
    <svg className="nhc-pulse" viewBox={`0 0 ${data.length * 4} 40`} preserveAspectRatio="none" aria-hidden="true">
      {data.map((v, i) => {
        const h = v ? Math.max(1.5, Math.sqrt(Math.abs(v) / max) * 19) : 0;
        return h ? <rect key={i} x={i * 4 + 0.5} width={3} y={v > 0 ? 20 - h : 20} height={h} className={v > 0 ? "nhc-p-up" : "nhc-p-dn"} /> : null;
      })}
    </svg>
  );
}

/** Where the option money is. Tile size is dollars, color is which way they bet. */
export function MoneyMap({ names, picked, onPick }: { names: ScanName[]; picked: string | null; onPick: (ticker: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const tiles = useMemo(() => {
    // Only as many names as can be read at this size. The list has them all.
    const room = Math.max(8, Math.min(64, Math.floor((size.w * size.h) / 9000)));
    // A gentle curve, so one giant doesn't crush the rest into slivers.
    return treemap(names.slice(0, room), (n) => n.usd ** 0.72, size.w, size.h);
  }, [names, size]);
  return (
    <div ref={box} className="nhc-map">
      {tiles.map(({ item: n, x, y, w, h }) => {
        const left = Math.round(x);
        const top = Math.round(y);
        const wide = Math.round(x + w) - left - 2;
        const tall = Math.round(y + h) - top - 2;
        const share = bullShare(n);
        const big = wide > 150 && tall > 112;
        const mid = wide > 84 && tall > 56;
        const odd = mid && n.times != null && n.times >= 2 && n.usd >= 1e6;
        const font = Math.max(11, Math.min(42, Math.min(wide / 4.6, tall / 3.8)));
        return (
          <button
            key={n.ticker}
            type="button"
            className={`nhc-tile${big ? " nhc-tile-big" : ""}`}
            aria-pressed={picked === n.ticker}
            aria-label={`${n.ticker}, ${usd(n.usd)} in big option trades${share == null ? "" : `, ${share}% bullish`}`}
            title={`${n.ticker}  ${usd(n.usd)}${share == null ? "" : `, ${share}% bullish`}${n.times ? `, ${n.times}x a normal day` : ""}`}
            style={{ left, top, width: wide, height: tall, background: shade(share), fontSize: font }}
            onClick={() => onPick(n.ticker)}
          >
            {big && tall > 184 ? <CompanyIcon ticker={n.ticker} /> : null}
            <b>{n.ticker}</b>
            {mid ? <span>{usd(n.usd)}</span> : null}
            {big ? (
              <small>
                {share == null ? "no clear side" : share >= 50 ? `${share}% bullish` : `${100 - share}% bearish`}
                {n.change_pct == null || wide < 178 ? "" : `, stock ${n.change_pct >= 0 ? "+" : ""}${n.change_pct.toFixed(1)}%`}
              </small>
            ) : null}
            {odd && n.times != null ? <em>{n.times >= 10 ? Math.round(n.times) : n.times}x normal</em> : null}
            {big && tall > (odd ? 236 : 206) ? <Pulse data={n.pulse} /> : null}
          </button>
        );
      })}
    </div>
  );
}
