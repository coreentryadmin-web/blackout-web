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

const STATUS: Record<RunnerAlertView["status"], { label: string; cls: string }> = {
  HIT_10: { label: "HIT $10", cls: "nhc-rh-hit" },
  TRIPLED: { label: "3X+", cls: "nhc-rh-3x" },
  RUNNING: { label: "LIVE", cls: "nhc-rh-live" },
  DEAD: { label: "EXPIRED", cls: "nhc-rh-dead" },
  CLOSED: { label: "CLOSED", cls: "nhc-rh-dead" },
};

function AlertRow({ a }: { a: RunnerAlertView }) {
  const s = STATUS[a.status];
  const x = a.peak_multiple ?? 1;
  // Progress toward $10 on a log scale from entry → $10, so a 2x and a 5x read differently.
  const prog =
    a.peak_price != null && a.entry_price > 0
      ? Math.max(0, Math.min(1, Math.log(a.peak_price / a.entry_price) / Math.log(10 / a.entry_price)))
      : 0;
  return (
    <li className={`nhc-run ${s.cls}${x >= 2 ? " nhc-run-good" : ""}`}>
      <div className="nhc-run-name">
        <b>
          {a.underlying} {a.strike}
          {a.side}
        </b>
        <span>
          {etTime(a.alerted_at)}, {k(a.flow_premium)} of flow
        </span>
      </div>
      <div className="nhc-run-mid">
        <span>
          {money(a.entry_price)} to a high of <b>{money(a.peak_price)}</b>
          <em>
            {a.status === "RUNNING" || a.status === "TRIPLED" ? "now" : "ended"} {money(a.last_price)}
          </em>
        </span>
        <i aria-hidden="true">
          <u style={{ width: `${(prog * 100).toFixed(1)}%` }} />
        </i>
      </div>
      <b className="nhc-run-x">{a.status === "HIT_10" ? "$10" : `${x.toFixed(1)}x`}</b>
    </li>
  );
}

const SHOWN = 8;

/** Runner Hunt: $1–$3 0DTE contracts heavy flow is hitting, tracked to their real peak. */
export default function RunnerHunt() {
  const { data } = useSWR("/api/market/nighthawk/runners", getJson, { refreshInterval: 20_000 });
  const [all, setAll] = useState(false);
  const rec = data?.record;
  const base = data?.baseline.SPX ?? 0.18;
  const rate = rec?.hit10_rate ?? null;
  const today = data?.today ?? [];
  const list = [...(today.length ? today : (data?.recent ?? []))].sort((a, b) => (b.peak_multiple ?? 1) - (a.peak_multiple ?? 1));

  return (
    <div className="nhc-pan nhc-rh" id="runner-hunt">
      <div className="nhc-ph">
        <b>Runner Hunt</b>
        <span>cheap 0DTE contracts big money is hitting</span>
        <div className="nhc-r">
          <span className={`nhc-pill${data?.live ? " nhc-on" : ""}`}>{data?.live ? "Hunting" : "Closed"}</span>
        </div>
      </div>
      {list.length ? (
        <>
          <p className="nhc-run-cap">
            {today.length ? `${today.length} alert${today.length === 1 ? "" : "s"} today, best first` : "Recent alerts, best first"}
          </p>
          <ul className="nhc-run-list">
            {(all ? list : list.slice(0, SHOWN)).map((a) => (
              <AlertRow key={`${a.occ}-${a.alerted_at}`} a={a} />
            ))}
          </ul>
          {list.length > SHOWN ? (
            <button type="button" className="nhc-more" onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `Show all ${list.length}`}
            </button>
          ) : null}
        </>
      ) : (
        <p className="nhc-run-cap">
          {data ? "No runners yet. It fires when big buyers hit a $1 to $3 contract." : "Loading Runner Hunt…"}
        </p>
      )}
      {rec && rec.graded > 0 ? (
        <p className="nhc-run-rec">
          <b>Last {rec.days} days:</b> {rec.hit10} of {rec.graded} reached $10 ({pct(rate)}) and {rec.tripled} tripled. About {pct(base)} of all
          $1 to $3 SPX 0DTE contracts reach $10.
        </p>
      ) : null}
      <p className="nhc-rh-foot">
        Not a recommendation. Most 0DTE contracts in this price range expire worthless; reaching $10 means it traded there at some
        point, not that it was sold there.
      </p>
    </div>
  );
}
