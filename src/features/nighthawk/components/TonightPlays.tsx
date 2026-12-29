"use client";
// "Tonight's Plays" — the evening edition, pinned at the top of Night Hawk on every tab so members
// never have to find it behind a toggle. Reads the same /api/market/nighthawk/edition payload the
// Evening tab renders; shows nothing until an edition with plays exists.
import { useState } from "react";
import useSWR from "swr";
import { fetchNightHawkEdition } from "@/lib/api";
import type { NightHawkEdition, PlaybookPlay } from "@/features/nighthawk/lib/types";

function dayLabel(ymd: string | null | undefined): string {
  if (!ymd) return "";
  const d = new Date(`${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

function clip(text: string | null | undefined, n = 140): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

function PlayCard({ p }: { p: PlaybookPlay }) {
  const long = String(p.direction).toUpperCase().startsWith("L");
  return (
    <article className={`ntp-card ${long ? "ntp-card--long" : "ntp-card--short"}`}>
      <header className="ntp-card__head">
        <span className="ntp-card__ticker">{p.ticker}</span>
        <span className={`ntp-pill ${long ? "ntp-pill--long" : "ntp-pill--short"}`}>{long ? "LONG" : "SHORT"}</span>
        {p.conviction ? <span className="ntp-pill ntp-pill--grade">Grade {p.conviction}</span> : null}
      </header>
      {p.options_play ? <p className="ntp-card__contract">{p.options_play.replace(/,\s*entry prem.*$/i, "")}</p> : null}
      <dl className="ntp-card__levels">
        <div>
          <dt>Entry</dt>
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
      {p.thesis ? <p className="ntp-card__why">{clip(p.thesis)}</p> : null}
    </article>
  );
}

export function TonightPlays({ onOpenFull }: { onOpenFull?: () => void }) {
  const [open, setOpen] = useState(true);
  const { data } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: 120_000 });
  const plays = (data?.plays ?? []).filter((p) => !(p as { pulled?: boolean }).pulled).slice(0, 5);
  if (!data?.available || plays.length === 0) return null;
  const forDay = dayLabel(data.served_for ?? data.edition_for);
  return (
    <section className="ntp" aria-label="Tonight's Night Hawk plays">
      <div className="ntp__bar">
        <button type="button" className="ntp__toggle" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="ntp__title">🦅 Tonight&apos;s Plays</span>
          <span className="ntp__sub">
            {plays.length} play{plays.length === 1 ? "" : "s"} for {forDay}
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
          {plays.map((p) => (
            <PlayCard key={`${p.ticker}-${p.rank}`} p={p} />
          ))}
        </div>
      ) : null}
      {open ? <p className="ntp__foot">Not financial advice. Plays are graded against what the market does next session.</p> : null}
    </section>
  );
}
