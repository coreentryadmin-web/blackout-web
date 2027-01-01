"use client";

import { useState } from "react";
import useSWR from "swr";
import type { RunnerAlertView, RunnerHuntPayload } from "@/lib/nighthawk/runner-hunt";

const getJson = (url: string) =>
  fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null)) as Promise<RunnerHuntPayload | null>;

const money = (n: number | null | undefined) => (n == null ? "—" : `$${n.toFixed(2)}`);
const pct = (n: number | null | undefined) => (n == null ? "—" : `${Math.round(n * 100)}%`);
const k = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const etTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

function AlertRow({ a }: { a: RunnerAlertView }) {
  const x = a.peak_multiple ?? 1;
  const open = a.status === "RUNNING" || a.status === "TRIPLED";
  // Progress toward $10 on a log scale from entry → $10, so a 2x and a 5x read differently.
  const prog =
    a.peak_price != null && a.entry_price > 0
      ? Math.max(0, Math.min(1, Math.log(a.peak_price / a.entry_price) / Math.log(10 / a.entry_price)))
      : 0;
  return (
    <li className={`nhc-line${x >= 3 ? " nhc-ran" : ""}`}>
      <span className="nhc-who">
        <b>
          {a.underlying} {a.strike}
          {a.side}
        </b>
        <small>
          {etTime(a.alerted_at)}, {k(a.flow_premium)}
        </small>
      </span>
      <div className="nhc-lv">
        <div className="nhc-rail nhc-climb" aria-hidden="true">
          <i style={{ width: `${(prog * 100).toFixed(1)}%` }} />
        </div>
        <p>
          <span>{money(a.entry_price)}</span>
          <span>high {money(a.peak_price)}</span>
          <span>
            {open ? "now" : "ended"} {money(a.last_price)}
          </span>
        </p>
      </div>
      <span className="nhc-pnl">
        <b className={x >= 3 ? "nhc-up" : ""}>{a.status === "HIT_10" ? "$10" : `${x.toFixed(1)}x`}</b>
        <small>at best</small>
      </span>
    </li>
  );
}

const SHOWN = 6;

/** Runner Hunt: $1–$3 0DTE contracts heavy flow is hitting, tracked to their real peak. */
export default function RunnerHunt() {
  const { data } = useSWR("/api/market/nighthawk/runners", getJson, { refreshInterval: 20_000 });
  const [all, setAll] = useState(false);
  const rec = data?.record;
  const base = data?.baseline.SPX ?? 0.18;
  const today = data?.today ?? [];
  const list = [...(today.length ? today : (data?.recent ?? []))].sort((a, b) => (b.peak_multiple ?? 1) - (a.peak_multiple ?? 1));
  return (
    <section className="nhc-pan nhc-rh" id="runner-hunt">
      <header className="nhc-ph">
        <h2>Runner Hunt</h2>
        <span>{today.length ? `${today.length} alert${today.length === 1 ? "" : "s"} today` : list.length ? "recent alerts" : ""}</span>
        <em className={data?.live ? "nhc-on" : ""}>{data?.live ? "Hunting" : "Closed"}</em>
      </header>
      {list.length ? (
        <ul className="nhc-rows">
          {(all ? list : list.slice(0, SHOWN)).map((a) => (
            <AlertRow key={`${a.occ}-${a.alerted_at}`} a={a} />
          ))}
        </ul>
      ) : (
        <p className="nhc-lead">{data ? "No runners yet. It fires when big buyers hit a $1 to $3 contract." : "Loading Runner Hunt…"}</p>
      )}
      {list.length > SHOWN ? (
        <button type="button" className="nhc-all" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${list.length}`}
        </button>
      ) : null}
      <p className="nhc-foot">
        {rec && rec.graded > 0 ? (
          <>
            <b>
              Last {rec.days} days: {rec.hit10} of {rec.graded} reached $10 ({pct(rec.hit10_rate)}), {rec.tripled} tripled.
            </b>{" "}
            About {pct(base)} of all $1 to $3 SPX 0DTE contracts reach $10.{" "}
          </>
        ) : null}
        Not a recommendation. Most 0DTE contracts at this price expire worthless, and reaching $10 means it traded there, not that it was sold there.
      </p>
    </section>
  );
}
