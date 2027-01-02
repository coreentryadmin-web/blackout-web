"use client";

import type { PlaybookPlay } from "@/features/nighthawk/lib/types";
import type { RadarTicker } from "@/lib/nighthawk/radar-build";

const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const clock = (sec: number) => new Date(sec * 1000).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const bare = (v: unknown) => String(v ?? "").replace(/^\$/, "");

/** What is behind the name you tapped on the radar. */
export function NameDetail({ t, play, day, onClose }: { t: RadarTicker; play: PlaybookPlay | null; day: string; onClose: () => void }) {
  const top = t.marks.reduce<RadarTicker["marks"][number] | null>((b, m) => (m.usd > (b?.usd ?? 0) ? m : b), null);
  const long = String(play?.direction ?? "").toUpperCase().startsWith("L");
  const up = (t.change_pct ?? 0) >= 0;
  return (
    <aside className="nhc-name" aria-live="polite" aria-label={`${t.ticker} details`}>
      <header>
        <h2 className="nhc-disp">{t.ticker}</h2>
        {t.price == null ? null : (
          <p>
            {t.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
            {t.change_pct == null ? null : <b className={up ? "nhc-up" : "nhc-dn"}>{`${up ? "+" : ""}${t.change_pct.toFixed(2)}%`}</b>}
          </p>
        )}
        <button type="button" onClick={onClose} aria-label="Back to the whole radar">
          Back
        </button>
      </header>
      {t.bull_pct == null ? null : (
        <div className="nhc-split">
          <span aria-hidden="true">
            <i style={{ width: `${t.bull_pct}%` }} />
          </span>
          <p>
            <b className="nhc-up">{t.bull_pct}% bullish</b>
            <b className="nhc-dn">{100 - t.bull_pct}% bearish</b>
          </p>
        </div>
      )}
      <dl>
        <div>
          <dt>Money coming in</dt>
          <dd>{t.pace > 0 ? `${money(t.pace)} an hour` : "Quiet"}</dd>
        </div>
        <div>
          {/* The feed reads a name's most recent trades, not its whole day. */}
          <dt>Latest {t.prints.toLocaleString("en-US")} trades</dt>
          <dd>{money(t.premium)}</dd>
        </div>
        {top ? (
          <div>
            <dt>Biggest trade, {clock(top.t)}</dt>
            <dd className={top.bias === "bull" ? "nhc-up" : top.bias === "bear" ? "nhc-dn" : ""}>
              {money(top.usd)} {top.contract}
            </dd>
          </div>
        ) : null}
        {play ? (
          <div>
            <dt>
              Night Hawk&apos;s play{day ? ` for ${day}` : ""}: {long ? "up" : "down"}
            </dt>
            <dd>
              Target {bare(play.target)}, stop {bare(play.stop)}
            </dd>
          </div>
        ) : null}
      </dl>
    </aside>
  );
}
