"use client";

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
  HIT_10: { label: "Hit $10", cls: "nhc-rh-hit" },
  TRIPLED: { label: "Tripled", cls: "nhc-rh-3x" },
  RUNNING: { label: "Live", cls: "nhc-rh-live" },
  DEAD: { label: "Expired", cls: "nhc-rh-dead" },
  CLOSED: { label: "Closed", cls: "nhc-rh-dead" },
};

function AlertRow({ a }: { a: RunnerAlertView }) {
  const s = STATUS[a.status];
  const label = `${a.underlying} ${a.strike}${a.side}`;
  // Progress toward $10 on a log scale from entry → $10, so a 2x and a 5x read differently.
  const prog =
    a.peak_price != null && a.entry_price > 0
      ? Math.max(0, Math.min(1, Math.log(a.peak_price / a.entry_price) / Math.log(10 / a.entry_price)))
      : 0;
  return (
    <div className={`nhc-rh-row ${s.cls}`}>
      <div className="nhc-rh-ct">
        <b>{label}</b>
        <span>
          {k(a.flow_premium)} traded, flagged {etTime(a.alerted_at)}
          {a.otm_pct != null ? `, ${a.otm_pct.toFixed(1)}% OTM` : ""}
        </span>
      </div>
      <div className="nhc-rh-px nhc-mono">
        <small>Flagged, now</small>
        <b>
          {money(a.entry_price)} → {money(a.last_price)}
        </b>
      </div>
      <div className="nhc-rh-prog" aria-label={`Peak ${money(a.peak_price)}, ${a.peak_multiple ?? 1}x of entry`}>
        <i style={{ width: `${(prog * 100).toFixed(1)}%` }} />
        <span className="nhc-mono">
          High {money(a.peak_price)}
        </span>
      </div>
      <div className="nhc-rh-x">
        <b>{a.peak_multiple != null ? `${a.peak_multiple.toFixed(1)}x` : "—"}</b>
        <span className="nhc-rh-st">{s.label}</span>
      </div>
    </div>
  );
}

/** Runner Hunt: $1–$3 0DTE contracts heavy flow is hitting, tracked to their real peak. */
export default function RunnerHunt() {
  const { data } = useSWR("/api/market/nighthawk/runners", getJson, { refreshInterval: 20_000 });
  const rec = data?.record;
  const base = data?.baseline.SPX ?? 0.18;
  const rate = rec?.hit10_rate ?? null;
  const beat = rate != null && rec && rec.graded >= 20 ? rate - base : null;
  const today = data?.today ?? [];
  const list = today.length ? today : (data?.recent ?? []);

  return (
    <div className="nhc-pan nhc-rh" id="runner-hunt">
      <div className="nhc-ph nhc-mono">
        <b>Runner hunt</b>
        <span>$1 to $3 0DTE contracts with heavy trading, and how far each one ran</span>
        <div className="nhc-r">
          <span className={`nhc-pill${data?.live ? " nhc-on" : ""}`}>{data?.live ? "Hunting" : "Market closed"}</span>
        </div>
      </div>
      <div className="nhc-rh-stats">
        <div>
          <small className="nhc-mono">Alerts today</small>
          <b>{today.length}</b>
        </div>
        <div>
          <small className="nhc-mono">Reached $10, {rec?.days ?? 60} days</small>
          <b>{rec ? `${rec.hit10} of ${rec.graded}` : "—"}</b>
          <span>{pct(rate)}</span>
        </div>
        <div>
          <small className="nhc-mono">Tripled</small>
          <b>{rec ? rec.tripled : "—"}</b>
          <span>{pct(rec?.tripled_rate)}</span>
        </div>
        <div>
          <small className="nhc-mono">Versus all contracts</small>
          <b className={beat == null ? "" : beat >= 0 ? "nhc-up" : "nhc-dn"}>
            {beat == null ? "Building" : `${beat >= 0 ? "+" : "−"}${Math.abs(Math.round(beat * 100))} points`}
          </b>
          <span>{Math.round(base * 100)}% of all $1 to $3 SPX 0DTE reach $10</span>
        </div>
      </div>
      <div className="nhc-rh-list">
        {list.length ? (
          <>
            {!today.length ? <p className="nhc-rh-cap nhc-mono">Recent graded alerts</p> : null}
            {list.map((a) => (
              <AlertRow key={`${a.occ}-${a.alerted_at}`} a={a} />
            ))}
          </>
        ) : (
          <div className="nhc-none">
            <b>{data ? "No runners flagged yet" : "Loading Runner Hunt…"}</b>
            <p>
              Fires when big buyers hit a $1–$3 SPX 0DTE contract, or a TSLA/META contract 1–2% out of the money. Every alert
              is tracked to its real peak, so the hit rate here is earned, not promised.
            </p>
          </div>
        )}
      </div>
      <p className="nhc-rh-foot">
        Not a recommendation. Most 0DTE contracts in this price range expire worthless; reaching $10 means it traded there at some
        point, not that it was sold there.
      </p>
    </div>
  );
}
