"use client";

import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const perHour = (n: number) => (n >= 1e6 ? `$${Math.round(n / 1e6)}M/hr` : `$${Math.max(1, Math.round(n / 1e3))}K/hr`);
const spot = (deg: number, r: number) => ({ left: `${50 + Math.cos(deg) * r * 50}%`, top: `${50 + Math.sin(deg) * r * 50}%` });

/**
 * The eight names around a scope. The faster options money hits a name, the closer it sits to the
 * edge and the bigger its dot; the color is which way that money leans. The specks by a name are
 * its latest big trades. Click a name to chart it.
 */
export function RoundRadar({
  tickers,
  signals,
  live,
  picked,
  onPick,
}: {
  tickers: RadarTicker[];
  signals: RadarSignal[];
  live: Set<string>;
  picked: string | null;
  onPick: (ticker: string) => void;
}) {
  const angle = (i: number) => -Math.PI / 2 + ((i + 0.5) * 2 * Math.PI) / Math.max(1, tickers.length);
  const reach = (t: RadarTicker) => (t.prints === 0 ? 0.4 : 0.42 + t.heat * 0.38);
  const max = Math.max(1, ...signals.map((s) => s.premium));
  const first = signals[0];
  // Where the money on all eight names leans together.
  const all = tickers.reduce((s, t) => s + (t.bull_pct == null ? 0 : t.premium), 0);
  const lean = all > 0 ? Math.round(tickers.reduce((s, t) => s + (t.bull_pct ?? 0) * t.premium, 0) / all) : null;
  return (
    <div className="nhc-scope">
      <svg viewBox="-106 -106 212 212" aria-hidden="true">
        {[25, 50, 75, 100].map((r) => (
          <circle key={r} r={r} className={r === 100 ? "nhc-rim" : "nhc-ring"} />
        ))}
        <path d="M-100 0H100M0-100V100" className="nhc-ring" />
        {Array.from({ length: 120 }, (_, i) => (
          <line key={i} x1={i % 10 ? 102 : 101} x2={i % 10 ? 103.5 : 105.5} className={i % 10 ? "nhc-tick" : "nhc-tick nhc-tick-big"} transform={`rotate(${i * 3})`} />
        ))}
      </svg>
      <div className="nhc-dial">
        <div className="nhc-sweep" />
        {signals.map((s, n) => {
          const i = tickers.findIndex((t) => t.ticker === s.ticker);
          if (i < 0) return null;
          // Spread a name's trades around it, always in the same place for the same contract.
          const j = ((s.strike * 7919 + s.premium) % 1000) / 1000;
          const k = ((s.strike * 104729 + s.premium * 3) % 1000) / 1000;
          const d = 3 + 4 * Math.sqrt(s.premium / max);
          return (
            <i
              key={`${s.at}-${s.ticker}-${s.strike}-${s.side}-${s.expiry}-${s.bias}`}
              className={`nhc-speck ${s.bias === "bull" ? "nhc-b-up" : "nhc-b-dn"}`}
              style={{ ...spot(angle(i) + (j - 0.5) * 0.62, Math.min(0.95, reach(tickers[i]) + (k - 0.5) * 0.4)), width: d, height: d, opacity: 0.85 - n * 0.022 }}
            />
          );
        })}
        {lean == null ? null : (
          <p className={`nhc-core ${lean >= 50 ? "nhc-up" : "nhc-dn"}`}>
            <b>{lean >= 50 ? lean : 100 - lean}%</b>
            <small>{lean >= 50 ? "bullish" : "bearish"}</small>
          </p>
        )}
        {tickers.map((t, i) => {
          const a = angle(i);
          const size = 11 + t.heat * 13;
          return (
            <button
              key={t.ticker}
              type="button"
              aria-pressed={picked === t.ticker}
              className={`nhc-name nhc-${live.has(t.ticker) ? "live" : t.bias}${Math.cos(a) < 0 ? " nhc-left" : ""}`}
              style={spot(a, reach(t))}
              onClick={() => onPick(t.ticker)}
            >
              <i style={{ width: size, height: size }}>
                {first?.ticker === t.ticker ? <u key={`${first.at}-${first.strike}`} /> : null}
              </i>
              <span style={{ [Math.cos(a) < 0 ? "right" : "left"]: size / 2 + 9 }}>
                <b>{t.ticker}</b>
                <small>{live.has(t.ticker) ? "Play live" : t.pace > 0 ? perHour(t.pace) : "Quiet"}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
