"use client";

import { useState } from "react";
import { CompanyIcon } from "@/features/nighthawk/components/command/CompanyIcon";
import { Pulse } from "@/features/nighthawk/components/command/MoneyMap";
import { bullShare, type ScanName } from "@/lib/nighthawk/scan-build";

const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const MAG7 = new Set(["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA"]);
const net = (n: ScanName) => n.bull - n.bear;

const SORTS = {
  money: { label: "Money", pick: () => true, rank: (n: ScanName) => n.usd },
  unusual: { label: "Unusual", pick: (n: ScanName) => n.usd >= 5e5 && (n.times ?? 0) >= 1.5, rank: (n: ScanName) => n.times ?? 0 },
  bullish: { label: "Bullish", pick: (n: ScanName) => net(n) > 0, rank: net },
  bearish: { label: "Bearish", pick: (n: ScanName) => net(n) < 0, rank: (n: ScanName) => -net(n) },
  movers: { label: "Movers", pick: (n: ScanName) => n.change_pct != null, rank: (n: ScanName) => Math.abs(n.change_pct ?? 0) },
  mag7: { label: "Mag 7", pick: (n: ScanName) => MAG7.has(n.ticker), rank: (n: ScanName) => n.usd },
} as const;
type Sort = keyof typeof SORTS;

/** Every scanned name, ranked the way you ask. */
export function ScanTable({ names, live, picked, onPick }: { names: ScanName[]; live: Set<string>; picked: string | null; onPick: (ticker: string) => void }) {
  const [sort, setSort] = useState<Sort>("money");
  const [find, setFind] = useState("");
  const q = find.trim().toUpperCase();
  const s = SORTS[sort];
  const list = q ? names.filter((n) => n.ticker.startsWith(q)) : names.filter(s.pick).sort((a, b) => s.rank(b) - s.rank(a));
  return (
    <>
      <header className="nhc-ph nhc-scan-head">
        <h2>Scanner</h2>
        <div className="nhc-tabs" role="tablist" aria-label="Rank by">
          {(Object.keys(SORTS) as Sort[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={!q && sort === k}
              onClick={() => {
                setSort(k);
                setFind("");
              }}
            >
              {SORTS[k].label}
            </button>
          ))}
        </div>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a ticker" aria-label="Find a ticker" maxLength={6} spellCheck={false} autoComplete="off" />
      </header>
      <div className="nhc-cols" aria-hidden="true">
        <span>Name</span>
        <span>Money</span>
        <span>vs normal</span>
        <span>Which way</span>
        <span>Biggest trade</span>
        <span>Through the day</span>
      </div>
      <ul className="nhc-scan">
        {list.map((n) => {
          const share = bullShare(n);
          return (
            <li key={n.ticker}>
              <button type="button" className="nhc-row" aria-pressed={picked === n.ticker} onClick={() => onPick(n.ticker)}>
                <span className="nhc-id">
                  <CompanyIcon ticker={n.ticker} />
                  <b>{n.ticker}</b>
                  <small className={live.has(n.ticker) ? "nhc-on" : n.change_pct == null ? "" : n.change_pct >= 0 ? "nhc-up" : "nhc-dn"}>
                    {live.has(n.ticker) ? "Play live" : n.change_pct == null ? "—" : `${n.change_pct >= 0 ? "+" : ""}${n.change_pct.toFixed(2)}%`}
                  </small>
                </span>
                <b className="nhc-usd">{usd(n.usd)}</b>
                <span className={`nhc-times${(n.times ?? 0) >= 2 ? " nhc-hot" : ""}`}>{n.times == null ? "—" : `${n.times >= 10 ? Math.round(n.times) : n.times}x`}</span>
                <span className="nhc-way">
                  {share == null ? (
                    <small>no clear side</small>
                  ) : (
                    <>
                      <small className={share >= 50 ? "nhc-up" : "nhc-dn"}>{share >= 50 ? `${share}% bullish` : `${100 - share}% bearish`}</small>
                      <i>
                        <u style={{ width: `${share}%` }} />
                      </i>
                    </>
                  )}
                </span>
                <span className="nhc-best">
                  <b>{usd(n.top.usd)}</b>
                  <small>{n.top.contract}</small>
                </span>
                <Pulse data={n.pulse} />
              </button>
            </li>
          );
        })}
        {list.length === 0 ? <li className="nhc-lead">{q ? `${q} has no big option trades this session.` : names.length ? "Nothing fits this list right now." : "Loading the market…"}</li> : null}
      </ul>
    </>
  );
}
