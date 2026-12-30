"use client";

import { useEffect, useMemo, useState } from "react";
import type { CommandAlert } from "@/lib/command-center/parse-alert";
import { CLOSE_MIN, OPEN_MIN, etMinutes, type ChartBar } from "@/lib/command-center/bars";
import { etDay, etTime } from "./format";
import s from "./CommandCenter.module.css";

const W = 960;
const H = 300;
const x = (min: number) => ((min - OPEN_MIN) / (CLOSE_MIN - OPEN_MIN)) * (W - 12) + 6;
const LABEL = { open: "Alert", close: "Closed", expired: "Expired" } as const;

export function AlertChart({ alert }: { alert: CommandAlert }) {
  const day = etDay(alert.at);
  const [state, setState] = useState<{ key: string; bars: ChartBar[] | null; failed: boolean }>({ key: "", bars: null, failed: false });
  const key = `${alert.ticker}|${day}`;

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/command-center/chart?ticker=${alert.ticker}&day=${day}`);
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { bars: ChartBar[] };
        if (alive) setState({ key, bars: j.bars, failed: false });
      } catch {
        // Keep the last good chart on a failed refresh; only say so when there is none.
        if (alive) setState((p) => (p.key === key && p.bars ? p : { key, bars: null, failed: true }));
      }
    };
    void load();
    const live = day === etDay(new Date().toISOString());
    const t = live ? setInterval(load, 60_000) : null;
    return () => {
      alive = false;
      if (t) clearInterval(t);
    };
  }, [alert.ticker, day, key]);

  const bars = state.key === key ? state.bars : null;
  const view = useMemo(() => {
    if (!bars?.length) return null;
    const hi = Math.max(...bars.map((b) => b.h));
    const lo = Math.min(...bars.map((b) => b.l));
    const y = (v: number) => 46 + ((hi - v) / (hi - lo || 1)) * (H - 58);
    let up = "";
    let down = "";
    let wick = "";
    for (const b of bars) {
      const cx = x(etMinutes(b.t) + 2.5);
      const top = y(Math.max(b.o, b.c));
      const bot = Math.max(y(Math.min(b.o, b.c)), top + 1.5);
      wick += `M${cx.toFixed(1)} ${y(b.h).toFixed(1)}V${top.toFixed(1)}M${cx.toFixed(1)} ${bot.toFixed(1)}V${y(b.l).toFixed(1)}`;
      const box = `M${(cx - 4).toFixed(1)} ${top.toFixed(1)}h8V${bot.toFixed(1)}h-8Z`;
      if (b.c >= b.o) up += box;
      else down += box;
    }
    const at = etMinutes(Date.parse(alert.at));
    const last = bars[bars.length - 1];
    const inSession = at >= OPEN_MIN && at < CLOSE_MIN && Date.parse(alert.at) < last.t + 300_000;
    const hit = inSession ? bars.find((b) => Date.parse(alert.at) < b.t + 300_000) : undefined;
    const pin = hit ? { left: (x(etMinutes(hit.t) + 2.5) / W) * 100, top: ((y(hit.h) - 3) / H) * 100 } : null;
    return { up, down, wick, pin, last: last.t + 300_000 };
  }, [bars, alert.at]);

  if (!view)
    return (
      <div className={s.chartEmpty}>
        {state.key !== key ? "Loading chart" : state.failed ? "The chart couldn't load. It will try again when you pick an alert." : `No ${alert.ticker} trading yet for this day.`}
      </div>
    );

  return (
    <div>
      <div className={s.chart}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`${alert.ticker} price on ${day}, 5-minute candles`}>
          <path d="M0 75H960M0 150H960M0 225H960" className={s.gridline} />
          <path d={view.wick} className={s.wick} />
          <path d={view.down} className={s.down} />
          <path d={view.up} className={s.up} />
        </svg>
        {view.pin && (
          <div className={s.pin} style={{ left: `clamp(70px, ${view.pin.left}%, calc(100% - 70px))`, top: `${view.pin.top}%` }}>
            <span>
              {LABEL[alert.action]} {etTime(alert.at)}
            </span>
          </div>
        )}
      </div>
      <div className={s.axis}>
        <span>9:30</span>
        <span>
          {alert.ticker} through {etTime(new Date(Math.min(view.last, Date.now())).toISOString())} ET
        </span>
        <span>4:00</span>
      </div>
    </div>
  );
}
