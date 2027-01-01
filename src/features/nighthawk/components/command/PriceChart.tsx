"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
} from "lightweight-charts";
import type { RadarTicker } from "@/lib/nighthawk/radar-build";

const UP = "#48cda0";
const DN = "#e0606f";
const et = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...o });
const clock = et({ hour: "numeric", minute: "2-digit" });
const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);

export type ChartLevel = { price: number; label: string; tone: "stop" | "entry" | "target" };

type Parts = {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  bull: ISeriesApi<"Histogram">;
  bear: ISeriesApi<"Histogram">;
  place: () => void;
  vwap: ISeriesApi<"Line">;
  marks: ISeriesMarkersPluginApi<Time>;
  lines: IPriceLine[];
  shown: string;
};

/** The session in candles, with the biggest option trades flagged where they hit, option money under it, and the play's levels drawn across. */
export function PriceChart({ t, levels, live }: { t: RadarTicker; levels: ChartLevel[]; live: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const parts = useRef<Parts | null>(null);
  const bars = useRef(t.candles);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    const chart = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#7d879b", attributionLogo: false, fontSize: window.innerWidth >= 3500 ? 17 : window.innerWidth >= 2200 ? 14 : 12, fontFamily: getComputedStyle(box.current).fontFamily },
      grid: { vertLines: { visible: false }, horzLines: { color: "rgba(160,178,215,.055)" } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: "#5c6270", labelBackgroundColor: "#2a2e37" }, horzLine: { color: "#5c6270", labelBackgroundColor: "#2a2e37" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.22 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 3, tickMarkFormatter: (v: Time) => clock.format(Number(v) * 1000) },
      localization: { locale: "en-US", timeFormatter: (v: Time) => `${clock.format(Number(v) * 1000)} ET` },
      // The page scrolls with the wheel. Drag and pinch still move the chart.
      handleScroll: { mouseWheel: false, vertTouchDrag: false },
      handleScale: { mouseWheel: false },
    });
    const money = { priceScaleId: "money", priceFormat: { type: "custom" as const, formatter: (v: number) => usd(Math.abs(v)) }, priceLineVisible: false, lastValueVisible: false };
    const bull = chart.addSeries(HistogramSeries, { ...money, color: "rgba(72,205,160,.34)" });
    const bear = chart.addSeries(HistogramSeries, { ...money, color: "rgba(224,96,111,.34)" });
    chart.priceScale("money").applyOptions({ scaleMargins: { top: 0.84, bottom: 0.01 } });
    const vwap = chart.addSeries(LineSeries, { color: "rgba(226,190,120,.75)", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DN, wickUpColor: UP, wickDownColor: DN, borderVisible: false, priceLineStyle: LineStyle.Dotted });

    // Flags are real text over the chart. They move with it and step aside for each other.
    const place = () => {
      const host = over.current;
      if (!host) return;
      const W = chart.timeScale().width();
      const H = host.clientHeight;
      const put: { l: number; r: number; t: number; b: number }[] = [];
      for (const el of Array.from(host.children) as HTMLElement[]) {
        const x = chart.timeScale().timeToCoordinate(Number(el.dataset.t) as Time);
        const y = candles.priceToCoordinate(Number(el.dataset.p));
        if (x == null || y == null || x < 0 || x > W) {
          el.style.opacity = "0";
          continue;
        }
        el.style.opacity = "1";
        if (el.dataset.dot != null) {
          el.style.transform = `translate(${x}px,${y}px)`;
          continue;
        }
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const down = el.dataset.side === "bull";
        const l = Math.round(Math.max(4, Math.min(W - w - 4, x - w / 2)));
        // Clear of every candle the flag spans, not only its own.
        let clear: number = y;
        for (const c of bars.current) {
          const cx = chart.timeScale().timeToCoordinate(c[0] as Time);
          if (cx == null || cx < l - 5 || cx > l + w + 5) continue;
          const cy = candles.priceToCoordinate(down ? c[3] : c[2]);
          if (cy != null) clear = down ? Math.max(clear, cy) : Math.min(clear, cy);
        }
        let top = Math.round(down ? Math.max(y + 26, clear + 12) : Math.min(y - 26, clear - 12) - h);
        for (let i = 0; i < 6; i++) {
          const hit = put.find((k) => l < k.r + 4 && l + w > k.l - 4 && top < k.b + 4 && top + h > k.t - 4);
          if (!hit) break;
          top = down ? hit.b + 5 : hit.t - h - 5;
        }
        top = Math.max(4, Math.min(H - h - 30, top));
        put.push({ l, r: l + w, t: top, b: top + h });
        el.style.transform = `translate(${l}px,${top}px)`;
        el.style.setProperty("--stem", `${Math.max(0, (down ? top - y : y - top - h) - 3)}px`);
        el.style.setProperty("--x", `${Math.round(x - l)}px`);
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(place);
    chart.timeScale().subscribeSizeChange(place);
    chart.subscribeCrosshairMove(place);
    parts.current = { chart, candles, bull, bear, place, vwap, marks: createSeriesMarkers(candles, []), lines: [], shown: "" };
    setReady(true);
    return () => {
      parts.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const p = parts.current;
    if (!p || !ready) return;
    bars.current = t.candles;
    const at = (c: number[]) => c[0] as Time;
    p.candles.setData(t.candles.map((c) => ({ time: at(c), open: c[1], high: c[2], low: c[3], close: c[4] })));
    p.bull.setData(t.flow.filter((f) => f[1] > 0).map((f) => ({ time: at(f), value: f[1] })));
    p.bear.setData(t.flow.filter((f) => f[2] > 0).map((f) => ({ time: at(f), value: -f[2] })));
    p.vwap.setData(t.candles.filter((c) => c[6] > 0).map((c) => ({ time: at(c), value: c[6] })));
    const top = Math.max(1, ...t.marks.map((m) => m.usd));
    p.marks.setMarkers(
      t.marks.map((m) => ({
        time: m.t as Time,
        position: m.bias === "bull" ? ("belowBar" as const) : ("aboveBar" as const),
        shape: "circle" as const,
        color: m.bias === "bull" ? UP : m.bias === "bear" ? DN : "#8b919d",
        size: 0.4 + 0.7 * Math.sqrt(m.usd / top),
      }))
    );
    for (const l of p.lines) p.candles.removePriceLine(l);
    p.lines = levels.map((l) =>
      p.candles.createPriceLine({
        price: l.price,
        title: l.label,
        color: l.tone === "stop" ? DN : l.tone === "target" ? UP : "#d7dbe3",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      })
    );
    if (p.shown !== t.ticker && t.candles.length) {
      p.shown = t.ticker;
      p.chart.priceScale("right").applyOptions({ autoScale: true });
      p.chart.timeScale().fitContent();
    }
    const id = requestAnimationFrame(p.place);
    return () => cancelAnimationFrame(id);
  }, [t, levels, ready, live]);

  // Every big trade is a dot on the chart. The biggest few also get a flag.
  const at = new Map(t.candles.map((c) => [c[0], c]));
  const flags = [...t.marks].sort((a, b) => b.usd - a.usd).slice(0, 5).filter((m) => at.has(m.t));
  const last = t.candles.at(-1);
  return (
    <div className="nhc-chart">
      <div ref={box} role="img" aria-label={`${t.ticker} price today with its biggest option trades`} />
      <div ref={over} className="nhc-flags" aria-hidden="true">
        {flags.map((m) => (
          <p key={`${t.ticker}-${m.t}-${m.contract}-${m.expiry}-${m.bias}`} className={`nhc-flag nhc-flag-${m.bias}`} data-side={m.bias} data-t={m.t} data-p={at.get(m.t)![m.bias === "bull" ? 3 : 2]}>
            <b>{usd(m.usd)}</b> {m.contract}
          </p>
        ))}
        {live && last ? <i key="now" className="nhc-now" data-dot="" data-t={last[0]} data-p={last[4]} /> : null}
      </div>
    </div>
  );
}
