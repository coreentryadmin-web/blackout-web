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

const UP = "#26c281";
const DN = "#f0525f";
const et = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", ...o });
const clock = et({ hour: "numeric", minute: "2-digit" });
const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);

export type ChartLevel = { price: number; label: string; tone: "stop" | "entry" | "target" };

type Parts = {
  chart: IChartApi;
  candles: ISeriesApi<"Candlestick">;
  volume: ISeriesApi<"Histogram">;
  vwap: ISeriesApi<"Line">;
  marks: ISeriesMarkersPluginApi<Time>;
  lines: IPriceLine[];
  shown: string;
};

/** The session in candles, with the biggest option trades pinned where they hit and the play's levels drawn across. */
export function PriceChart({ t, levels }: { t: RadarTicker; levels: ChartLevel[] }) {
  const box = useRef<HTMLDivElement>(null);
  const parts = useRef<Parts | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    const chart = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8b919d", fontSize: 12, fontFamily: getComputedStyle(box.current).fontFamily },
      grid: { vertLines: { color: "rgba(255,255,255,.035)" }, horzLines: { color: "rgba(255,255,255,.035)" } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: "#5c6270", labelBackgroundColor: "#2a2e37" }, horzLine: { color: "#5c6270", labelBackgroundColor: "#2a2e37" } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.2 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 3, tickMarkFormatter: (v: Time) => clock.format(Number(v) * 1000) },
      localization: { locale: "en-US", timeFormatter: (v: Time) => `${clock.format(Number(v) * 1000)} ET` },
      // The page scrolls with the wheel. Drag and pinch still move the chart.
      handleScroll: { mouseWheel: false, vertTouchDrag: false },
      handleScale: { mouseWheel: false },
    });
    const volume = chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.86, bottom: 0 } });
    const vwap = chart.addSeries(LineSeries, { color: "#e0b04c", lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DN, wickUpColor: UP, wickDownColor: DN, borderVisible: false, priceLineStyle: LineStyle.Dotted });
    parts.current = { chart, candles, volume, vwap, marks: createSeriesMarkers(candles, []), lines: [], shown: "" };
    setReady(true);
    return () => {
      parts.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const p = parts.current;
    if (!p || !ready) return;
    const at = (c: number[]) => c[0] as Time;
    p.candles.setData(t.candles.map((c) => ({ time: at(c), open: c[1], high: c[2], low: c[3], close: c[4] })));
    p.volume.setData(t.candles.filter((c) => c[5] > 0).map((c) => ({ time: at(c), value: c[5], color: c[4] >= c[1] ? "rgba(38,194,129,.3)" : "rgba(240,82,95,.3)" })));
    p.vwap.setData(t.candles.filter((c) => c[6] > 0).map((c) => ({ time: at(c), value: c[6] })));
    // Every big trade gets a dot; only the biggest few get words, so they can be read. One set of words per spot.
    const top = Math.max(1, ...t.marks.map((m) => m.usd));
    const words = (box.current?.clientWidth ?? 0) < 500 ? 2 : 4;
    const spoken: number[] = [];
    const named = new Set(
      [...t.marks]
        .sort((a, b) => b.usd - a.usd)
        .filter((m) => {
          if (spoken.length >= words || spoken.some((s) => Math.abs(s - m.t) < 3600)) return false;
          spoken.push(m.t);
          return true;
        })
    );
    p.marks.setMarkers(
      t.marks.map((m) => ({
        time: m.t as Time,
        position: m.bias === "bull" ? ("belowBar" as const) : ("aboveBar" as const),
        shape: "circle" as const,
        color: m.bias === "bull" ? UP : DN,
        size: 0.6 + 1.5 * Math.sqrt(m.usd / top),
        text: named.has(m) ? `${m.contract} ${usd(m.usd)}` : undefined,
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
  }, [t, levels, ready]);

  return <div ref={box} className="nhc-chart" role="img" aria-label={`${t.ticker} price today with its biggest option trades`} />;
}
