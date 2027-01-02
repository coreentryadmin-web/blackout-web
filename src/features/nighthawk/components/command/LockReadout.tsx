"use client";

import type { PlaybookPlay } from "@/features/nighthawk/lib/types";
import type { RadarTicker } from "@/lib/nighthawk/radar-build";

const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);

/** What the radar knows about the name it is locked on. */
export function LockReadout({ t, play, day }: { t: RadarTicker; play: PlaybookPlay | null; day: string }) {
  const top = t.marks.reduce<RadarTicker["marks"][number] | null>((b, m) => (m.usd > (b?.usd ?? 0) ? m : b), null);
  const long = String(play?.direction ?? "").toUpperCase().startsWith("L");
  const bull = t.bull_pct;
  return (
    <aside className="nhc-lock" aria-live="polite" aria-label={`Locked on ${t.ticker}`}>
      <small className="nhc-mono">LOCKED</small>
      <h2 className="nhc-disp">{t.ticker}</h2>
      {play ? (
        <p className={`nhc-lock-play ${long ? "nhc-up" : "nhc-dn"}`}>
          Night Hawk says {long ? "up" : "down"} {day}
        </p>
      ) : null}
      <dl>
        <div>
          <dt>Price</dt>
          <dd>
            {t.price == null ? "—" : t.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
            {t.change_pct == null ? null : <i className={t.change_pct >= 0 ? "nhc-up" : "nhc-dn"}>{`${t.change_pct >= 0 ? "+" : ""}${t.change_pct.toFixed(2)}%`}</i>}
          </dd>
        </div>
        <div>
          <dt>Money leans</dt>
          <dd className={bull == null ? "" : bull >= 50 ? "nhc-up" : "nhc-dn"}>{bull == null ? "No clear side" : bull >= 50 ? `${bull}% bullish` : `${100 - bull}% bearish`}</dd>
        </div>
        <div>
          <dt>Coming in</dt>
          <dd>{t.pace > 0 ? `${money(t.pace)} an hour` : "Quiet"}</dd>
        </div>
        {top ? (
          <div>
            <dt>Biggest trade</dt>
            <dd className={top.bias === "bull" ? "nhc-up" : top.bias === "bear" ? "nhc-dn" : ""}>
              {money(top.usd)} {top.contract}
            </dd>
          </div>
        ) : null}
        {play ? (
          <>
            <div>
              <dt>Buy between</dt>
              <dd>{play.entry_range}</dd>
            </div>
            <div>
              <dt>Target and stop</dt>
              <dd>
                <i className="nhc-up">{String(play.target).replace(/^\$/, "")}</i> and <i className="nhc-dn">{String(play.stop).replace(/^\$/, "")}</i>
              </dd>
            </div>
          </>
        ) : null}
      </dl>
    </aside>
  );
}
