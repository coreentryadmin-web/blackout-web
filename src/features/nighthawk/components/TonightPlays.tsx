"use client";
// The evening edition, pinned at the top of Night Hawk on every tab so members never have to find it
// behind a toggle: "Tonight's plays" until the day they are for, "Today's plays" once it comes. Reads the same /api/market/nighthawk/edition payload the
// Evening tab renders; shows nothing until an edition with plays exists.
import { useState } from "react";
import useSWR from "swr";
import { fetchNightHawkEdition } from "@/lib/api";
import { useLegacyOptionMarks } from "@/features/nighthawk/command-deck/use-legacy-option-marks";
import { parseOptionsContract } from "@/features/nighthawk/lib/option-contract-parse";
import { publishedAtRef, resolveLegacyPlayOcc } from "@/features/nighthawk/lib/legacy-play-contract";
import type { NightHawkEdition, PlaybookPlay } from "@/features/nighthawk/lib/types";

function dayLabel(ymd: string | null | undefined): string {
  if (!ymd) return "";
  const d = new Date(`${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

const dollars = (n: number) => `$${n.toFixed(2)}`;

const nums = (s: string | number | null | undefined) => (String(s ?? "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** Share price levels on one line. Stop is always on the left and target on the right, whichever way the play bets. */
function Levels({ p, spot }: { p: PlaybookPlay; spot: number | null }) {
  const [stop] = nums(p.stop);
  const [target] = nums(p.target);
  const entry = nums(p.entry_range);
  if (!stop || !target || stop === target || !entry.length) return null;
  const at = (v: number) => Math.max(0, Math.min(100, ((v - stop) / (target - stop)) * 100));
  const a = at(Math.min(...entry));
  const b = at(Math.max(...entry));
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  const mid = Math.max(32, Math.min(68, (from + to) / 2));
  return (
    <div className="ntp-lv">
      {spot != null ? (
        <span className="ntp-lv__now" style={{ left: `${at(spot)}%` }}>
          <b>{dollars(spot)}</b>
        </span>
      ) : null}
      <div className="ntp-lv__line" aria-hidden="true">
        <i className="ntp-lv__risk" style={{ width: `${from}%` }} />
        <i className="ntp-lv__entry" style={{ left: `${from}%`, width: `${Math.max(1, to - from)}%` }} />
        <i className="ntp-lv__gain" style={{ left: `${to}%` }} />
        {spot != null ? <u style={{ left: `${at(spot)}%` }} /> : null}
      </div>
      <dl>
        <div>
          <dt>Stop</dt>
          <dd>{dollars(stop)}</dd>
        </div>
        <div style={{ left: `${mid}%` }}>
          <dt>{p.ticker} entry</dt>
          <dd>
            {dollars(Math.min(...entry))} to {dollars(Math.max(...entry))}
          </dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{dollars(target)}</dd>
        </div>
      </dl>
    </div>
  );
}

function PlayCard({ p, now, spot, alone, published }: { p: PlaybookPlay; now: number | null; spot: number | null; alone: boolean; published: string | null | undefined }) {
  const long = String(p.direction).toUpperCase().startsWith("L");
  const opt = p.options_play ? parseOptionsContract(p.options_play, publishedAtRef(published)) : null;
  const then = p.entry_premium ?? null;
  const change = then && now ? Math.round((now / then - 1) * 100) : null;
  return (
    <article className="ntp-card">
      <header className="ntp-card__head">
        <div>
          <h3>{opt?.side ? `${p.ticker} ${opt.strike}${opt.side === "put" ? "P" : "C"}` : p.ticker}</h3>
          <p>
            <b className={long ? "ntp-up" : "ntp-dn"}>{long ? "Betting up" : "Betting down"}</b>
            {opt?.expiryYmd ? `, expires ${dayLabel(opt.expiryYmd)}` : ""}
            {p.conviction ? `, grade ${p.conviction}` : ""}
          </p>
        </div>
        {then ? (
          <div className="ntp-card__price">
            {change != null && now ? (
              <>
                <b className={change >= 0 ? "ntp-up" : "ntp-dn"}>
                  {change >= 0 ? "+" : ""}
                  {change}%
                </b>
                <span>
                  {dollars(then)} → {dollars(now)}
                </span>
              </>
            ) : (
              <>
                <b>{dollars(then)}</b>
                <span>when picked</span>
              </>
            )}
          </div>
        ) : null}
      </header>
      <Levels p={p} spot={spot} />
      {p.thesis ? (
        <details className="ntp-card__why" open={alone}>
          <summary>Why this one</summary>
          <p>{p.thesis}</p>
        </details>
      ) : null}
    </article>
  );
}

export function TonightPlays({ onOpenFull, spots }: { onOpenFull?: () => void; spots?: Map<string, number> }) {
  const [open, setOpen] = useState(true);
  const { data } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: 120_000 });
  const plays = (data?.plays ?? []).filter((p) => !(p as { pulled?: boolean }).pulled).slice(0, 5);
  const day = data?.served_for ?? data?.edition_for ?? null;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  // Before the day they are for, there is nothing to follow yet.
  const started = day != null && day <= today;
  const occs = plays.map((p) => resolveLegacyPlayOcc(p.ticker, p.options_play, publishedAtRef(data?.published_at)));
  const marks = useLegacyOptionMarks(occs.filter((o): o is string => o != null), open && day === today);
  if (!data?.available || plays.length === 0) return null;
  const title = !started ? "Tonight's plays" : day === today ? "Today's plays" : "Last plays";
  return (
    <section className="ntp" aria-label="Night Hawk evening plays">
      <div className="ntp__bar">
        <button type="button" className="ntp__toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="ntp__title">{title}</span>
          <span className="ntp__sub">
            {plays.length} for {dayLabel(day)}{started ? ", picked the night before" : ""}
          </span>
          <span className="ntp__chev" aria-hidden>
            {open ? "Hide" : "Show"}
          </span>
        </button>
        {onOpenFull ? (
          <button type="button" className="ntp__full" onClick={onOpenFull}>
            Full breakdown →
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="ntp__grid">
          {plays.map((p, i) => (
            <PlayCard key={`${p.ticker}-${p.rank}`} p={p} spot={spots?.get(p.ticker) ?? null} alone={plays.length === 1} published={data.published_at} now={marks.get(occs[i] ?? "")?.mark ?? null} />
          ))}
        </div>
      ) : null}
      {open ? <p className="ntp__foot">Not financial advice. Plays are graded against what the market does next session.</p> : null}
    </section>
  );
}
