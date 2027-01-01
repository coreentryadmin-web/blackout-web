"use client";

import { useState } from "react";
import { CompanyIcon } from "@/features/nighthawk/components/command/CompanyIcon";
import type { RadarTicker } from "@/lib/nighthawk/radar-build";
import { bullShare, type ScanName } from "@/lib/nighthawk/scan-build";

const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const net = (n: ScanName) => n.bull - n.bear;

const SORTS = {
  mag7: "Mag 7",
  money: "Busiest",
  unusual: "Unusual",
  bullish: "Bullish",
  bearish: "Bearish",
} as const;
type Sort = keyof typeof SORTS;

function ranked(names: ScanName[], by: Sort): ScanName[] {
  const stocks = names.filter((n) => !n.fund);
  if (by === "unusual") return stocks.filter((n) => n.usd >= 5e5 && (n.times ?? 0) >= 1.5).sort((a, b) => b.times! - a.times!);
  if (by === "bullish") return stocks.filter((n) => net(n) > 0).sort((a, b) => net(b) - net(a));
  if (by === "bearish") return stocks.filter((n) => net(n) < 0).sort((a, b) => net(a) - net(b));
  return names;
}

function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (data.length < 2) return <span />;
  const lo = Math.min(...data);
  const tall = Math.max(...data) - lo || 1;
  return (
    <svg className={`nhc-spark ${up ? "nhc-up" : "nhc-dn"}`} viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={data.map((v, i) => `${((i / (data.length - 1)) * 100).toFixed(1)},${(30 - ((v - lo) / tall) * 28).toFixed(1)}`).join(" ")} />
    </svg>
  );
}

/** Money through the day: up is bullish, down is bearish. */
function Pulse({ data }: { data: number[] }) {
  const max = Math.max(1, ...data.map(Math.abs));
  return (
    <svg className="nhc-spark" viewBox={`0 0 ${data.length * 4} 40`} preserveAspectRatio="none" aria-hidden="true">
      {data.map((v, i) => {
        const h = v ? Math.max(1.5, Math.sqrt(Math.abs(v) / max) * 19) : 0;
        return h ? <rect key={i} x={i * 4 + 0.5} width={3} y={v > 0 ? 20 - h : 20} height={h} className={v > 0 ? "nhc-p-up" : "nhc-p-dn"} /> : null;
      })}
    </svg>
  );
}

type Row = { ticker: string; note: string; hot: boolean; line: React.ReactNode; value: string; change: number | null };

/** The Mag 7 to watch, or any ranking of every name with big option trades today. */
export function WatchList({ mag7, names, live, picked, onPick }: { mag7: RadarTicker[]; names: ScanName[]; live: Set<string>; picked: string | null; onPick: (ticker: string) => void }) {
  const [sort, setSort] = useState<Sort>("mag7");
  const [find, setFind] = useState("");
  const q = find.trim().toUpperCase();
  const core = !q && sort === "mag7";
  const scanned = new Map(names.map((n) => [n.ticker, bullShare(n)]));
  const rows: Row[] = core
    ? mag7.map((v) => ({ ...v, bull_pct: scanned.has(v.ticker) ? scanned.get(v.ticker)! : v.bull_pct })).map((t) => ({
        ticker: t.ticker,
        note: t.bull_pct == null ? "No clear side" : t.bull_pct >= 50 ? `${t.bull_pct}% bullish` : `${100 - t.bull_pct}% bearish`,
        hot: false,
        line: <Spark data={t.spark} up={(t.change_pct ?? 0) >= 0} />,
        value: t.price == null ? "—" : t.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        change: t.change_pct,
      }))
    : (q ? names.filter((n) => n.ticker.startsWith(q)) : ranked(names, sort)).map((n) => {
        const share = bullShare(n);
        const odd = sort === "unusual" && n.times != null;
        return {
          ticker: n.ticker,
          note: odd ? `${n.times! >= 10 ? Math.round(n.times!) : n.times}x normal` : share == null ? "No clear side" : share >= 50 ? `${share}% bullish` : `${100 - share}% bearish`,
          hot: odd,
          line: <Pulse data={n.pulse} />,
          value: usd(n.usd),
          change: n.change_pct,
        };
      });
  return (
    <>
      <header className="nhc-watch-head">
        <select value={sort} onChange={(e) => (setSort(e.target.value as Sort), setFind(""))} aria-label="Show">
          {(Object.keys(SORTS) as Sort[]).map((k) => (
            <option key={k} value={k}>
              {SORTS[k]}
            </option>
          ))}
        </select>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={"Find a ticker"} aria-label="Find a ticker" maxLength={6} spellCheck={false} autoComplete="off" />
      </header>
      <ul className={`nhc-watch${core ? " nhc-watch-fill" : ""}`}>
        {rows.map((r) => (
          <li key={r.ticker}>
            <button type="button" aria-pressed={picked === r.ticker} onClick={() => onPick(r.ticker)}>
              <CompanyIcon ticker={r.ticker} />
              <span>
                <b>{r.ticker}</b>
                <small className={live.has(r.ticker) || r.hot ? "nhc-on" : ""}>{live.has(r.ticker) ? "Play live" : r.note}</small>
              </span>
              {r.line}
              <span>
                <b>{r.value}</b>
                <small className={r.change == null ? "" : r.change >= 0 ? "nhc-up" : "nhc-dn"}>{r.change == null ? "—" : `${r.change >= 0 ? "+" : ""}${r.change.toFixed(2)}%`}</small>
              </span>
            </button>
          </li>
        ))}
        {rows.length === 0 ? <li className="nhc-lead">{q ? `${q} has no big option trades this session.` : names.length || core ? "Nothing fits this list right now." : "Loading the market…"}</li> : null}
      </ul>
    </>
  );
}
