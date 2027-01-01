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

/** The play's share-price levels as numbers, or null when the edition didn't give all three. */
export function playLevels(p: PlaybookPlay): { stop: number; target: number; low: number; high: number } | null {
  const [stop] = nums(p.stop);
  const [target] = nums(p.target);
  const entry = nums(p.entry_range);
  if (!stop || !target || stop === target || !entry.length) return null;
  return { stop, target, low: Math.min(...entry), high: Math.max(...entry) };
}

/** Stop is always on the left and target on the right, whichever way the play bets. */
function Levels({ p, spot }: { p: PlaybookPlay; spot: number | null }) {
  const v = playLevels(p);
  if (!v) return <div />;
  const at = (n: number) => Math.max(0, Math.min(100, ((n - v.stop) / (v.target - v.stop)) * 100));
  const [from, to] = [at(v.low), at(v.high)].sort((a, b) => a - b);
  return (
    <div className="nhc-lv">
      <div className="nhc-rail" aria-hidden="true">
        <i className="nhc-zone" style={{ left: `${from}%`, width: `${Math.max(1, to - from)}%` }} />
        {spot != null ? <u style={{ left: `${at(spot)}%` }} /> : null}
      </div>
      <p>
        <span className="nhc-dn">{dollars(v.stop)}</span>
        <span>
          buy {dollars(v.low)} to {dollars(v.high)}
        </span>
        <span className="nhc-up">{dollars(v.target)}</span>
      </p>
    </div>
  );
}

export type Tonight = { title: string; day: string; plays: { p: PlaybookPlay; now: number | null }[]; published: string | null | undefined };

/** The evening edition, ready to show. Null until one with plays exists. */
export function useTonight(): Tonight | null {
  const { data } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: 120_000 });
  const plays = (data?.plays ?? []).filter((p) => !(p as { pulled?: boolean }).pulled).slice(0, 5);
  const day = data?.served_for ?? data?.edition_for ?? null;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  // Before the day they are for, there is nothing to follow yet.
  const started = day != null && day <= today;
  const occs = plays.map((p) => resolveLegacyPlayOcc(p.ticker, p.options_play, publishedAtRef(data?.published_at)));
  const marks = useLegacyOptionMarks(occs.filter((o): o is string => o != null), day === today);
  if (!data?.available || plays.length === 0) return null;
  return {
    title: !started ? "Tonight's plays" : day === today ? "Today's plays" : "Last plays",
    day: dayLabel(day),
    plays: plays.map((p, i) => ({ p, now: marks.get(occs[i] ?? "")?.mark ?? null })),
    published: data.published_at,
  };
}

function PlayLine({ p, now, spot, published, open, onPick }: { p: PlaybookPlay; now: number | null; spot: number | null; published: string | null | undefined; open: boolean; onPick: () => void }) {
  const long = String(p.direction).toUpperCase().startsWith("L");
  const opt = p.options_play ? parseOptionsContract(p.options_play, publishedAtRef(published)) : null;
  const then = p.entry_premium ?? null;
  const change = then && now ? Math.round((now / then - 1) * 100) : null;
  return (
    <li>
      <button type="button" className="nhc-line" aria-expanded={open} onClick={onPick}>
        <span className="nhc-who">
          <b>{opt?.side ? `${p.ticker} ${opt.strike}${opt.side === "put" ? "P" : "C"}` : p.ticker}</b>
          <small>
            <em className={long ? "nhc-up" : "nhc-dn"}>{long ? "Up" : "Down"}</em>
            {opt?.expiryYmd ? `, ${dayLabel(opt.expiryYmd)}` : ""}
            {p.conviction ? `, grade ${p.conviction}` : ""}
          </small>
        </span>
        <Levels p={p} spot={spot} />
        <span className="nhc-pnl">
          {change != null && now && then ? (
            <>
              <b className={change >= 0 ? "nhc-up" : "nhc-dn"}>
                {change >= 0 ? "+" : ""}
                {change}%
              </b>
              <small>
                {dollars(then)} → {dollars(now)}
              </small>
            </>
          ) : then ? (
            <>
              <b>{dollars(then)}</b>
              <small>when picked</small>
            </>
          ) : null}
        </span>
      </button>
      {open && p.thesis ? <p className="nhc-more-info">{p.thesis}</p> : null}
    </li>
  );
}

export function TonightPlays({ tonight, spots, onPick }: { tonight: Tonight; spots: Map<string, number>; onPick: (ticker: string) => void }) {
  // A single play has the room to say why it was picked.
  const alone = tonight.plays.length === 1;
  const [open, setOpen] = useState<number | null>(alone ? 0 : null);
  return (
    <section className={alone ? "nhc-feature" : undefined}>
      <header className="nhc-ph">
        <h2>{tonight.title}</h2>
        <span>
          {tonight.plays.length} for {tonight.day}
        </span>
      </header>
      <ul className="nhc-rows">
        {tonight.plays.map(({ p, now }, i) => (
          <PlayLine
            key={`${p.ticker}-${p.rank}`}
            p={p}
            now={now}
            spot={spots.get(p.ticker) ?? null}
            published={tonight.published}
            open={open === i}
            onPick={() => {
              setOpen(open === i ? null : i);
              onPick(p.ticker);
            }}
          />
        ))}
      </ul>
      <p className="nhc-foot">Not financial advice. Plays are graded against what the market does next session.</p>
    </section>
  );
}
