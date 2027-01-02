"use client";
// The evening edition, pinned at the top of Night Hawk on every tab so members never have to find it
// behind a toggle: "Tonight's plays" until the day they are for, "Today's plays" once it comes. Reads the same /api/market/nighthawk/edition payload the
// Evening tab renders; shows nothing until an edition with plays exists.
import { useState } from "react";
import useSWR from "swr";
import { fetchNightHawkEdition } from "@/lib/api";
import { useLegacyOptionMarks } from "@/features/nighthawk/command-deck/use-legacy-option-marks";
import { publishedAtRef, resolveLegacyPlayOcc } from "@/features/nighthawk/lib/legacy-play-contract";
import { editionRefreshMs, gateWarning } from "@/features/nighthawk/lib/edition-status";
import type { NightHawkEdition, PlaybookPlay } from "@/features/nighthawk/lib/types";

function dayLabel(ymd: string | null | undefined): string {
  if (!ymd) return "";
  const d = new Date(`${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

const dollars = (n: number) => `$${n.toFixed(2)}`;

function PlayCard({ p, now }: { p: PlaybookPlay; now: number | null }) {
  const then = p.entry_premium ?? null;
  const change = then && now ? Math.round((now / then - 1) * 100) : null;
  const warning = gateWarning(p);
  const long = String(p.direction).toUpperCase().startsWith("L");
  return (
    <article className={`ntp-card ${long ? "ntp-card--long" : "ntp-card--short"}`}>
      <header className="ntp-card__head">
        <span className="ntp-card__ticker">{p.ticker}</span>
        <span className={`ntp-pill ${long ? "ntp-pill--long" : "ntp-pill--short"}`}>{long ? "LONG" : "SHORT"}</span>
        {p.conviction ? <span className="ntp-pill ntp-pill--grade">Grade {p.conviction}</span> : null}
      </header>
      {p.options_play ? <p className="ntp-card__contract">{p.options_play.replace(/,\s*entry prem.*$/i, "")}</p> : null}
      {warning ? <p className="ntp-card__warn">{warning}</p> : null}
      {change != null && then && now ? (
        <p className="ntp-card__now">
          Option was {dollars(then)}, now {dollars(now)} <b className={change >= 0 ? "ntp-up" : "ntp-dn"}>{change >= 0 ? "+" : ""}{change}%</b>
        </p>
      ) : null}
      <dl className="ntp-card__levels" aria-label={`${p.ticker} share price levels`}>
        <div>
          <dt>Shares: entry</dt>
          <dd>{p.entry_range || "—"}</dd>
        </div>
        <div>
          <dt>Target</dt>
          <dd>{p.target ? `$${String(p.target).replace(/^\$/, "")}` : "—"}</dd>
        </div>
        <div>
          <dt>Stop</dt>
          <dd>{p.stop ? `$${String(p.stop).replace(/^\$/, "")}` : "—"}</dd>
        </div>
      </dl>
      {p.thesis ? <p className="ntp-card__why">{p.thesis}</p> : null}
    </article>
  );
}

export function TonightPlays({ onOpenFull }: { onOpenFull?: () => void }) {
  const [open, setOpen] = useState(true);
  const { data } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: editionRefreshMs });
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
            {open ? "▾" : "▸"}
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
            <PlayCard key={`${p.ticker}-${p.rank}`} p={p} now={marks.get(occs[i] ?? "")?.mark ?? null} />
          ))}
        </div>
      ) : null}
      {open ? <p className="ntp__foot">Not financial advice. Plays are graded against what the market does next session.</p> : null}
    </section>
  );
}
