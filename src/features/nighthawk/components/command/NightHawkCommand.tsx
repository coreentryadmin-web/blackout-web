"use client";

import { TonightPlays } from "@/features/nighthawk/components/TonightPlays";
import useSWR from "swr";
import { useEffect, useMemo, useState } from "react";
import { mergePlays, overlayLiveMark, type BoardResponse, type PlayRow } from "@/features/nighthawk/components/ZeroDteBoard";
import { useZeroDteLiveMarks } from "@/features/nighthawk/hooks/useZeroDteLiveMarks";
import { passReasons } from "@/lib/nighthawk/pass-reasons";
import type { RadarPayload, RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";
import RunnerHunt from "./RunnerHunt";
import { FlowTerrain } from "./FlowTerrain";
import "./nighthawk-command.css";

const getJson = <T,>(url: string) => fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => r.json()) as Promise<T>;

type Tab = "all" | "open" | "watch" | "closed" | "passed";
const LIVE = new Set(["OPEN", "HOLD", "TRIM"]);

const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const pct = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`);
const num = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const etTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—";

const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function rowPnl(r: PlayRow): number | null {
  if (r.status === "CLOSED") return r.exit_pnl_pct ?? r.live_pnl_pct ?? r.plan_pnl_pct ?? null;
  return r.live_pnl_pct ?? null;
}
const contractOf = (r: PlayRow) => `${r.ticker} ${r.strike ?? ""}${r.direction === "long" ? "C" : "P"}`;
const tabOf = (r: PlayRow): Tab => (LIVE.has(r.status) ? "open" : r.status === "WATCH" ? "watch" : r.status === "SKIP" ? "passed" : "closed");

function whyPassed(r: PlayRow): string[] {
  const gate = r.setup?.gate;
  const blocks: { code: string }[] = gate?.verdict === "BLOCKED" ? [...gate.blocks] : [];
  if (r.setup?.plan?.entry_status === "MOVED") blocks.push({ code: "plan_moved" });
  if (r.setup?.plan?.illiquid) blocks.push({ code: "plan_illiquid" });
  return passReasons(blocks);
}

function useEtClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!now) return { time: "—", toClose: "—", sessionPct: 0, inSession: false };
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const secs = ny.getHours() * 3600 + ny.getMinutes() * 60 + ny.getSeconds();
  const open = 9.5 * 3600;
  const close = 16 * 3600;
  const weekday = ny.getDay() > 0 && ny.getDay() < 6;
  const inSession = weekday && secs >= open && secs < close;
  const left = close - secs;
  const p = (n: number) => String(n).padStart(2, "0");
  return {
    time: `${p(ny.getHours())}:${p(ny.getMinutes())}:${p(ny.getSeconds())}`,
    toClose: inSession ? `${Math.floor(left / 3600)}h ${p(Math.floor((left % 3600) / 60))}m` : "Closed",
    sessionPct: inSession ? ((secs - open) / (close - open)) * 100 : secs >= close && weekday ? 100 : 0,
    inSession,
  };
}

function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (data.length < 2) return <div className="nhc-spark nhc-spark-empty" />;
  const w = 200;
  const h = 34;
  const mn = Math.min(...data);
  const mx = Math.max(...data);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 2 - ((v - mn) / (mx - mn || 1)) * (h - 4)}`).join(" ");
  const col = up ? "#3dd68c" : "#ff6b6b";
  return (
    <svg className="nhc-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Tile({ t, live, on, onPick }: { t: RadarTicker; live: boolean; on: boolean; onPick: () => void }) {
  const up = (t.change_pct ?? 0) >= 0;
  const state = live ? "Play live" : t.prints === 0 ? "Quiet" : t.heat > 0.6 ? "Heavy flow" : t.heat > 0.3 ? "Steady flow" : "Light flow";
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className={`nhc-tile ${up ? "nhc-t-up" : "nhc-t-dn"}${live ? " nhc-fire" : ""}${on ? " nhc-picked" : ""}`}>
      <div className="nhc-tk">
        <b>{t.ticker}</b>
        <span className={up ? "nhc-up" : "nhc-dn"}>{pct(t.change_pct, 2)}</span>
      </div>
      <div className="nhc-px">{num(t.price)}</div>
      <Spark data={t.spark} up={up} />
      <div className="nhc-row">
        <span>{t.bull_pct == null ? "No prints" : `${t.bull_pct}% bullish`}</span>
        <span className={live || t.heat > 0.6 ? "nhc-hotword" : ""}>{state}</span>
      </div>
    </button>
  );
}

/** The name you flew to: its day, which way its money leans, and the big trades on it. */
function NameCard({ t, signals, onClose }: { t: RadarTicker; signals: RadarSignal[]; onClose: () => void }) {
  const up = (t.change_pct ?? 0) >= 0;
  const mine = signals.filter((s) => s.ticker === t.ticker).slice(0, 4);
  return (
    <section className="nhc-card" aria-label={`${t.ticker} up close`}>
      <header>
        <div>
          <h2>{t.ticker}</h2>
          <p>
            {num(t.price)} <span className={up ? "nhc-up" : "nhc-dn"}>{pct(t.change_pct, 2)}</span>
          </p>
        </div>
        <button type="button" onClick={onClose}>
          Back to all
        </button>
      </header>
      <Spark data={t.spark} up={up} />
      {t.bull_pct == null ? null : (
        <div className="nhc-lean">
          <div>
            <i style={{ width: `${t.bull_pct}%` }} />
          </div>
          <p>
            <span>{t.bull_pct}% bullish</span>
            <span>{100 - t.bull_pct}% bearish</span>
          </p>
        </div>
      )}
      <dl>
        <div>
          <dt>Options money, per hour</dt>
          <dd>{t.pace > 0 ? money(t.pace) : "—"}</dd>
        </div>
      </dl>
      {mine.length ? (
        <ul>
          {mine.map((s) => (
            <li key={`${s.at}-${s.strike}-${s.side}-${s.expiry}-${s.bias}`}>
              <i className={s.bias === "bull" ? "nhc-b-up" : "nhc-b-dn"} aria-hidden="true" />
              <b>
                {s.strike}
                {s.side}
              </b>
              <span>{s.zero_dte ? "today" : shortDay(s.expiry)}</span>
              <span>{s.bias === "bull" ? "Bullish" : "Bearish"}</span>
              <strong>{money(s.premium)}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="nhc-card-none">No big trades on {t.ticker} in the latest batch.</p>
      )}
    </section>
  );
}

function Grade({ r, big }: { r: PlayRow; big?: boolean }) {
  const g = r.tier?.tier ?? null;
  return <div className={`nhc-gr nhc-g${g ?? "none"}${big ? " nhc-gr-big" : ""}`}>{g ?? "·"}</div>;
}

function Progress({ r }: { r: PlayRow }) {
  const entry = r.entry_premium;
  const mark = r.last_mark;
  if (entry == null || mark == null) return <div className="nhc-prog nhc-prog-empty" />;
  const stop = entry * 0.5;
  const target = entry * 2;
  const pos = mark >= entry ? 33 + Math.min(1, (mark - entry) / (target - entry)) * 67 : 33 - Math.min(1, (entry - mark) / (entry - stop)) * 33;
  return (
    <div>
      <div className="nhc-prog">
        <span className="nhc-entry" />
        <span className="nhc-pin" style={{ left: `${pos}%` }} />
      </div>
      <div className="nhc-lv">
        <span>Stop {num(stop)}</span>
        <span>Target {num(target)}</span>
      </div>
    </div>
  );
}

function PlayRowView({ r, sel, onSel, why }: { r: PlayRow; sel: boolean; onSel: () => void; why: string | null }) {
  const p = rowPnl(r);
  const t = tabOf(r);
  return (
    <button type="button" className={`nhc-play${sel ? " nhc-sel" : ""}`} onClick={onSel}>
      <Grade r={r} />
      <div className="nhc-ct">
        <b>{contractOf(r)}</b>
        <span>
          {r.entry_premium != null ? `$${num(r.entry_premium)} → $${num(r.last_mark)}, ` : ""}
          {r.first_flagged_at ? `found ${etTime(r.first_flagged_at).replace(/:\d\d /, " ")}` : "watching"}
        </span>
        {why ? <span className="nhc-why">{why}</span> : null}
      </div>
      <Progress r={r} />
      <div className="nhc-pnl">
        <b className={p == null ? "" : p >= 0 ? "nhc-up" : "nhc-dn"}>{p == null ? "—" : pct(p)}</b>
        <span className={`nhc-mono nhc-st-${t}`}>{r.status[0] + r.status.slice(1).toLowerCase()}</span>
      </div>
    </button>
  );
}

function PassedRow({ r, sel, onSel }: { r: PlayRow; sel: boolean; onSel: () => void }) {
  return (
    <button type="button" className={`nhc-play nhc-passed${sel ? " nhc-sel" : ""}`} onClick={onSel}>
      <div className="nhc-ct">
        <b>{contractOf(r)}</b>
        <span>{whyPassed(r)[0]}</span>
      </div>
      <div className="nhc-pnl">
        <b>{Math.round(r.score)}</b>
        <span>Score</span>
      </div>
    </button>
  );
}

function PassedDetail({ r }: { r: PlayRow }) {
  const why = whyPassed(r);
  return (
    <div className="nhc-det">
      <div className="nhc-dh">
        <div>
          <h2 className="nhc-disp">{contractOf(r)}</h2>
          <p>
            Night Hawk found this one and passed on it. It scored {Math.round(r.score)} out of 100.
          </p>
        </div>
      </div>
      <div className="nhc-thesis">
        <small>Why it passed</small>
        <ul>
          {why.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Detail({ r, why }: { r: PlayRow | null; why: string | null }) {
  if (!r) return <div className="nhc-det-empty">Select a play to break it down.</div>;
  if (r.status === "SKIP") return <PassedDetail r={r} />;
  const p = rowPnl(r);
  const factors = r.tier?.factors ?? [];
  return (
    <div className="nhc-det">
      <div className="nhc-dh">
        <Grade r={r} big />
        <div>
          <h2 className="nhc-disp">{contractOf(r)}</h2>
          <p>
            0DTE · {r.direction === "long" ? "calls" : "puts"} · entry {num(r.entry_premium)} · mark {num(r.last_mark)}
          </p>
        </div>
        <div className="nhc-pnl">
          <b className={p == null ? "" : p >= 0 ? "nhc-up" : "nhc-dn"}>
            {p == null ? "—" : pct(p)}
          </b>
          <span className={`nhc-mono nhc-st-${tabOf(r)}`}>{r.status[0] + r.status.slice(1).toLowerCase()}</span>
        </div>
      </div>
      <Progress r={r} />
      <div className="nhc-checks">
        <div className="nhc-chk">
          <small>Peak</small>
          <b>{pct(r.peak_pnl_pct)}</b>
        </div>
        <div className="nhc-chk">
          <small>Stop floor</small>
          <b>{r.floor_pnl_pct != null ? pct(r.floor_pnl_pct) : "−50%"}</b>
        </div>
        <div className="nhc-chk">
          <small>Score</small>
          <b>{Math.round(r.score)}</b>
        </div>
        <div className="nhc-chk">
          <small>Flow fill</small>
          <b>{num(r.flow_avg_fill)}</b>
        </div>
      </div>
      {why ? (
        <div className="nhc-thesis">
          <small>Why Night Hawk picked it</small>
          <p>{why}</p>
        </div>
      ) : null}
      {factors.length > 0 ? (
        <div className="nhc-factors">
          <small>What earned the grade</small>
          {factors.map((f) => (
            <div key={f.label} className={`nhc-factor nhc-${f.direction}`}>
              <i />
              <span>
                <b>{f.label}</b> {f.detail}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {r.exit_detail ? (
        <div className="nhc-thesis nhc-exit">
          <small>Exit</small>
          <p>{r.exit_detail}</p>
        </div>
      ) : null}
    </div>
  );
}

/** Night Hawk 0DTE Command: Mag 7 radar, live flow, and the day's 0DTE plays. */
export function NightHawkCommand() {
  const clock = useEtClock();
  const { data: board } = useSWR<BoardResponse>("/api/market/zerodte/board", getJson, {
    refreshInterval: (d) => (d?.session?.heat?.state === "CLOSED" ? 60_000 : 10_000),
  });
  const { data: radar } = useSWR<RadarPayload>("/api/market/nighthawk/radar", getJson, { refreshInterval: 10_000 });
  const sessionLive = Boolean(board && board.available !== false && board.session?.heat?.state !== "CLOSED");
  const live = useZeroDteLiveMarks(sessionLive);
  const [focus, setFocus] = useState<string | null>(null);
  const [picked, setTab] = useState<Tab | null>(null);
  const [selKey, setSelKey] = useState<string | null>(null);

  const found = useMemo(() => {
    if (!board || board.available === false) return [];
    const now = live.nowMs || Date.now();
    return mergePlays(board.setups ?? [], board.ledger ?? [], board.session?.heat?.state)
      .map((r) => overlayLiveMark(r, live.byTicker.get(r.ticker), now));
  }, [board, live.byTicker, live.nowMs]);

  // The trigger reason ("why now") is pinned on the ledger row at commit.
  const whyBy = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of (board?.ledger ?? []) as unknown as { ticker: string; why_now?: { label?: string } | null }[]) {
      if (l.why_now?.label) m.set(l.ticker, l.why_now.label);
    }
    return m;
  }, [board]);
  const rows = found.filter((r) => r.status !== "SKIP");
  const passed = found.filter((r) => r.status === "SKIP");
  const counts = { all: rows.length, open: 0, watch: 0, closed: 0, passed: 0 } as Record<Tab, number>;
  found.forEach((r) => counts[tabOf(r)]++);
  // With nothing to trade, what it turned down is the news.
  const tab = picked ?? (rows.length === 0 && passed.length > 0 ? "passed" : "all");
  const shown = tab === "all" ? rows : found.filter((r) => tabOf(r) === tab);
  const checked = board?.discovery_funnel?.detected_tickers ?? null;
  const key = (r: PlayRow) => `${r.ticker}-${r.strike}-${r.direction}`;
  const selected = shown.find((r) => key(r) === selKey) ?? shown[0] ?? null;

  const closed = rows.filter((r) => r.status === "CLOSED" && rowPnl(r) != null);
  const wins = closed.filter((r) => (rowPnl(r) ?? 0) > 0).length;
  const avg = closed.length ? closed.reduce((s, r) => s + (rowPnl(r) ?? 0), 0) / closed.length : null;
  const best = rows.reduce<PlayRow | null>((b, r) => ((rowPnl(r) ?? -Infinity) > (b ? rowPnl(b) ?? -Infinity : -Infinity) ? r : b), null);
  const liveTickers = new Set(rows.filter((r) => LIVE.has(r.status)).map((r) => (r.ticker === "SPXW" ? "SPX" : r.ticker)));

  const spots = new Map((radar?.tickers ?? []).flatMap((t) => (t.price == null ? [] : [[t.ticker, t.price] as const])));

  const nums: { label: string; value: string; up?: boolean }[] = [
    { label: "0DTE plays", value: String(rows.length) },
    ...(rows.length > 0
      ? [
          { label: "Won", value: closed.length ? `${wins} of ${closed.length}` : "—" },
          { label: "Average", value: pct(avg), up: avg == null ? undefined : avg >= 0 },
          { label: best ? `Best, ${contractOf(best)}` : "Best", value: pct(best ? rowPnl(best) : null), up: best ? (rowPnl(best) ?? 0) >= 0 : undefined },
        ]
      : [
          { label: "Names checked", value: checked == null ? "—" : String(checked) },
          { label: "Passed on", value: String(passed.length) },
        ]),
  ];

  const near = radar?.tickers.find((t) => t.ticker === focus) ?? null;
  const fly = (ticker: string | null) => setFocus((was) => (was === ticker ? null : ticker));
  useEffect(() => {
    if (!focus) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setFocus(null);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [focus]);

  return (
    <div className="nhc">
      <div className="nhc-top">
        <div className="nhc-brand">
          <h1>Night Hawk</h1>
        </div>
        <div className={`nhc-mode${clock.inSession ? "" : " nhc-off"}`}>
          <i />
          {clock.inSession ? "Scanning live" : "Market closed"}
        </div>
        <dl className="nhc-nums">
          {nums.map((n) => (
            <div key={n.label}>
              <dt>{n.label}</dt>
              <dd className={n.up == null ? "" : n.up ? "nhc-up" : "nhc-dn"}>{n.value}</dd>
            </div>
          ))}
        </dl>
        <div className="nhc-clock">
          <div className="nhc-ck">
            <small>New York</small>
            <b>{clock.time}</b>
          </div>
          <div className="nhc-ck">
            <small>To close</small>
            <b>{clock.toClose}</b>
          </div>
          <div className="nhc-ck nhc-sess">
            <small>Session</small>
            <div className="nhc-bar">
              <i style={{ width: `${clock.sessionPct}%` }} />
            </div>
            <div className="nhc-ticks">
              <span>9:30</span>
              <span>12:45</span>
              <span>16:00</span>
            </div>
          </div>
        </div>
      </div>

      <div className="nhc-strip">
        {(radar?.tickers ?? []).map((t) => (
          <Tile key={t.ticker} t={t} live={liveTickers.has(t.ticker)} on={focus === t.ticker} onPick={() => fly(t.ticker)} />
        ))}
        {!radar ? Array.from({ length: 8 }, (_, i) => <div key={i} className="nhc-tile nhc-skel" />) : null}
      </div>

      <div className="nhc-desk">
        <section className="nhc-a-radar" aria-label="Radar">
          <FlowTerrain tickers={radar?.tickers ?? []} live={liveTickers} latest={radar?.signals[0] ?? null} focus={focus} onFocus={setFocus} />
          {near ? (
            <NameCard t={near} signals={radar?.signals ?? []} onClose={() => setFocus(null)} />
          ) : (
            <p className="nhc-legend">
              <span>Taller means faster money</span>
              {[
                ["#3dd68c", "Bullish"],
                ["#ff6b6b", "Bearish"],
                ["#ff7a3d", "Play live"],
              ].map(([c, label]) => (
                <span key={label}>
                  <i style={{ background: c }} />
                  {label}
                </span>
              ))}
            </p>
          )}
        </section>
        <div className="nhc-a-plays">
          <TonightPlays spots={spots} />
          <div className="nhc-pan">
          <div className="nhc-tabs" role="tablist">
            {(["all", "open", "watch", "closed", "passed"] as Tab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={`nhc-tab${tab === t ? " nhc-on" : ""}`} onClick={() => setTab(t)}>
                {t[0].toUpperCase() + t.slice(1)}
                <b>{counts[t]}</b>
              </button>
            ))}
          </div>
          <div className="nhc-plays">
            {tab === "passed" && shown.length > 0 && rows.length === 0 ? (
              <p className="nhc-lead">
                No 0DTE plays today. Night Hawk only prints one when every check agrees, and these didn&apos;t make it.
              </p>
            ) : null}
            {tab === "passed" ? shown.map((r) => <PassedRow key={key(r)} r={r} sel={selected ? key(selected) === key(r) : false} onSel={() => setSelKey(key(r))} />) : null}
            {(tab === "passed" ? [] : shown).map((r) => (
              <PlayRowView key={key(r)} r={r} why={whyBy.get(r.ticker) ?? null} sel={selected ? key(selected) === key(r) : false} onSel={() => setSelKey(key(r))} />
            ))}
            {shown.length === 0 ? (
              <p className="nhc-lead">
                {!board
                  ? "Loading plays…"
                  : tab !== "all"
                    ? "Nothing here right now."
                    : clock.inSession
                      ? "No 0DTE play yet. Night Hawk prints one only when every check agrees."
                      : "No 0DTE plays. Night Hawk looks again when the market opens."}
              </p>
            ) : null}
          </div>
        </div>
          <div className="nhc-pan nhc-sigs">
            <div className="nhc-ph">
              <b>Signals</b>
              <span>the latest big option trades</span>
              <div className="nhc-r">
                <span className="nhc-pill">{!radar ? "…" : clock.inSession ? "Live" : "Closed"}</span>
              </div>
            </div>
            <ul className="nhc-feed">
              {(radar?.signals ?? []).map((s) => (
                <li key={`${s.at}-${s.ticker}-${s.strike}-${s.side}-${s.expiry}`} className={`nhc-sig${liveTickers.has(s.ticker) ? " nhc-hot" : ""}`}>
                  <i className={s.bias === "bull" ? "nhc-b-up" : "nhc-b-dn"} aria-hidden="true" />
                  <b>
                    {s.ticker} {s.strike}
                    {s.side}
                  </b>
                  <span>{s.zero_dte ? "today" : shortDay(s.expiry)}</span>
                  <em className={s.bias === "bull" ? "nhc-up" : "nhc-dn"}>{s.bias === "bull" ? "Bullish" : "Bearish"}</em>
                  <strong>{money(s.premium)}</strong>
                  <time>{etTime(s.at).replace(/:\d\d /, " ")}</time>
                </li>
              ))}
              {radar && radar.signals.length === 0 ? <li className="nhc-empty">No big trades yet this session.</li> : null}
            </ul>
          </div>
        </div>
        {selected ? (
          <div className="nhc-pan nhc-a-detail">
            <Detail r={selected} why={whyBy.get(selected.ticker) ?? null} />
          </div>
        ) : null}
        <div className="nhc-a-run">
          <RunnerHunt />
        </div>
      </div>
    </div>
  );
}
