"use client";

import useSWR from "swr";
import { useEffect, useMemo, useState } from "react";
import { mergePlays, overlayLiveMark, type BoardResponse, type PlayRow } from "@/features/nighthawk/components/ZeroDteBoard";
import { useZeroDteLiveMarks } from "@/features/nighthawk/hooks/useZeroDteLiveMarks";
import { passReasons } from "@/lib/nighthawk/pass-reasons";
import type { RadarPayload, RadarTicker } from "@/lib/nighthawk/radar-build";
import RunnerHunt from "./RunnerHunt";
import { PlayAhead } from "./PlayAhead";
import { marketClock } from "@/features/nighthawk/lib/market-clock";
import "./nighthawk-command.css";

const getJson = <T,>(url: string) => fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => r.json()) as Promise<T>;

type Tab = "all" | "open" | "watch" | "closed" | "passed";
const LIVE = new Set(["OPEN", "HOLD", "TRIM"]);

const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const pct = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}%`);
const num = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const etTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }) : "—";
/** "20:33:00" as people say it: "8:33:00 PM". */
const twelve = (time: string) => {
  const [h, ...rest] = time.split(":");
  return rest.length ? `${((Number(h) + 11) % 12) + 1}:${rest.join(":")} ${Number(h) < 12 ? "AM" : "PM"}` : time;
};
const dayOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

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
  if (!now) return { time: "—", label: "To close", left: "—", sessionPct: 0, inSession: false };
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const secs = ny.getHours() * 3600 + ny.getMinutes() * 60 + ny.getSeconds();
  const open = 9.5 * 3600;
  const close = 16 * 3600;
  // Knows holidays and early closes.
  const { time, inSession, label, left } = marketClock(now);
  return { time, label, left, inSession, sessionPct: inSession ? Math.min(100, ((secs - open) / (close - open)) * 100) : 0 };
}

/** The day's price as one smooth line, with a light on where it is now. */
function Trace({ t, up }: { t: RadarTicker; up: boolean }) {
  const closes = t.candles.length >= 20 ? t.candles.map((c) => c[4]) : t.spark;
  if (closes.length < 2) return <div className="nhc-trace" />;
  const every = Math.max(1, Math.floor(closes.length / 44));
  const data = closes.filter((_, i) => i % every === 0);
  data.push(closes[closes.length - 1]);
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const at = data.map((v, i) => [(i / (data.length - 1)) * 200, 6 + (1 - (v - lo) / (hi - lo || 1)) * 46] as const);
  let d = `M${at[0][0]},${at[0][1].toFixed(1)}`;
  for (let i = 1; i < at.length; i++) {
    const mid = (at[i - 1][0] + at[i][0]) / 2;
    d += `C${mid.toFixed(1)},${at[i - 1][1].toFixed(1)} ${mid.toFixed(1)},${at[i][1].toFixed(1)} ${at[i][0].toFixed(1)},${at[i][1].toFixed(1)}`;
  }
  const id = `nhc-tr-${t.ticker}`;
  return (
    <div className={`nhc-trace ${up ? "nhc-up" : "nhc-dn"}`} aria-hidden="true">
      <svg viewBox="0 0 200 64" preserveAspectRatio="none">
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".26" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={`${id}-l`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="currentColor" stopOpacity=".15" />
            <stop offset="1" stopColor="currentColor" />
          </linearGradient>
        </defs>
        <path d={`${d}L200,64L0,64Z`} fill={`url(#${id})`} />
        <path d={d} fill="none" stroke={`url(#${id}-l)`} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
      </svg>
      <i style={{ top: `${(at[at.length - 1][1] / 64) * 100}%` }} />
    </div>
  );
}

const MARKS = 40;
/** A name as a small instrument, in the radar's own metal and glass: how far its money leans, its price and its day. */
function Dial({ t, live }: { t: RadarTicker; live: boolean }) {
  const up = (t.change_pct ?? 0) >= 0;
  const bull = t.bull_pct;
  const share = bull == null ? null : bull >= 50 ? bull : 100 - bull;
  const lean = bull == null ? "quiet" : t.bias === "bull" ? "bullish" : t.bias === "bear" ? "bearish" : "mixed";
  const lit = share == null ? 0 : Math.round((share / 100) * MARKS);
  return (
    <div className={`nhc-dial nhc-is-${lean}${live ? " nhc-is-live" : ""}`}>
      <div className="nhc-gauge">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {Array.from({ length: MARKS + 1 }, (_, i) => (
            <line key={i} x1="60" x2="60" y1="9" y2={i % 10 === 0 ? 19 : 16} className={i <= lit && share != null ? "nhc-lit" : undefined} transform={`rotate(${-135 + (i / MARKS) * 270} 60 60)`} />
          ))}
        </svg>
        <b>{share ?? "—"}</b>
        <span>{lean}</span>
      </div>
      <div className="nhc-dial-t">
        <h3>{t.ticker}</h3>
        <b>{num(t.price)}</b>
        <span className={up ? "nhc-up" : "nhc-dn"}>{pct(t.change_pct, 2)}</span>
      </div>
      <Trace t={t} up={up} />
      <p>{live ? "Play live" : t.pace > 0 ? `${money(t.pace)} an hour` : "No big trades yet"}</p>
    </div>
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
      <div className="nhc-lv nhc-mono">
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
        <span className="nhc-mono">0DTE, {r.first_flagged_at ? `flagged ${etTime(r.first_flagged_at)}` : "watching"}</span>
        {why ? <span className="nhc-why">{why}</span> : null}
      </div>
      <div className="nhc-px2 nhc-mono">
        <small>Entry, now</small>
        <b>
          {num(r.entry_premium)} → {num(r.last_mark)}
        </b>
      </div>
      <Progress r={r} />
      <div className="nhc-pnl">
        <b className={p == null ? "" : p >= 0 ? "nhc-up" : "nhc-dn"}>{p == null ? "—" : pct(p)}</b>
        <span className={`nhc-mono nhc-st-${t}`}>{r.status}</span>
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
        <span className="nhc-mono">Score</span>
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
        <small className="nhc-mono">Why it passed</small>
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
          <p className="nhc-mono">
            0DTE {r.direction === "long" ? "calls" : "puts"}, entry {num(r.entry_premium)}, now {num(r.last_mark)}
          </p>
        </div>
        <div className="nhc-pnl">
          <b className={p == null ? "" : p >= 0 ? "nhc-up" : "nhc-dn"} style={{ fontSize: 34 }}>
            {p == null ? "—" : pct(p)}
          </b>
          <span className={`nhc-mono nhc-st-${tabOf(r)}`}>{r.status}</span>
        </div>
      </div>
      <Progress r={r} />
      <div className="nhc-checks">
        <div className="nhc-chk">
          <small className="nhc-mono">Peak</small>
          <b>{pct(r.peak_pnl_pct)}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">Stop floor</small>
          <b>{r.floor_pnl_pct != null ? pct(r.floor_pnl_pct) : "−50%"}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">Score</small>
          <b>{Math.round(r.score)}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">Flow fill</small>
          <b>{num(r.flow_avg_fill)}</b>
        </div>
      </div>
      {why ? (
        <div className="nhc-thesis">
          <small className="nhc-mono">Why Night Hawk flagged it</small>
          <p>{why}</p>
        </div>
      ) : null}
      {factors.length > 0 ? (
        <div className="nhc-factors">
          <small className="nhc-mono">Grade factors</small>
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
          <small className="nhc-mono">Exit</small>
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

  return (
    <div className="nhc">
      <div className="nhc-head">
        <div className="nhc-mark" aria-hidden="true">
          <i />
          <svg viewBox="0 0 24 24">
            <defs>
              <linearGradient id="nhc-moon" x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#fff" />
                <stop offset=".55" stopColor="#c6cad4" />
                <stop offset="1" stopColor="#7d828f" />
              </linearGradient>
            </defs>
            <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z" fill="url(#nhc-moon)" />
          </svg>
        </div>
        <div className="nhc-who">
          <h1>Night Hawk</h1>
          <p className={clock.inSession ? "nhc-on-air" : undefined}>
            <i />
            <em className={clock.inSession ? undefined : "nhc-shut"}>{clock.inSession ? "Scanning live" : "Market closed"}</em>
            <span>{clock.inSession ? `${clock.left} left` : `opens in ${clock.left}`}</span>
          </p>
        </div>
        <div className="nhc-time">
          <b>
            {twelve(clock.time).split(" ")[0]}
            <small>{twelve(clock.time).split(" ")[1]}</small>
          </b>
          <span>New York</span>
        </div>
        {clock.inSession ? (
          <div className="nhc-day" aria-hidden="true">
            <i style={{ width: `${clock.sessionPct}%` }} />
          </div>
        ) : null}
      </div>

      <PlayAhead radar={radar} live={liveTickers} />

      {/* zeros are not news: with no plays and nothing checked, this line stays away */}
      {rows.length > 0 || checked || passed.length > 0 ? (
        <dl className="nhc-line">
          {(rows.length > 0
            ? [
                ["Plays today", String(rows.length)],
                ["Open", String(counts.open)],
                ...(closed.length ? [["Won", `${wins} of ${closed.length}`]] : []),
                ...(avg != null ? [["Average", pct(avg)]] : []),
                ...(best && rowPnl(best) != null ? [["Best", `${contractOf(best)} ${pct(rowPnl(best))}`]] : []),
              ]
            : [
                ["Plays today", "0"],
                ["Names checked", String(checked ?? 0)],
                ["Passed on", String(passed.length)],
              ]
          ).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <section className="nhc-dials" aria-label="Price, money and lean for each name">
        {(radar?.tickers ?? []).map((t) => (
          <Dial key={t.ticker} t={t} live={liveTickers.has(t.ticker)} />
        ))}
        {!radar ? Array.from({ length: 8 }, (_, i) => <div key={i} className="nhc-dial nhc-skel" />) : null}
      </section>

      <div className="nhc-low">
        <div className="nhc-pan nhc-trades">
          <div className="nhc-ph">
            <b>Big trades</b>
            <div className="nhc-r">
              <span className="nhc-pill">{!radar ? "…" : clock.inSession ? "Live" : "Last session"}</span>
            </div>
          </div>
          <div className="nhc-tape">
            {(radar?.signals ?? []).slice(0, 24).map((s, i) => (
              <div key={`${s.at}-${s.ticker}-${s.strike}-${i}`} className={`nhc-is-${s.bias === "bull" ? "bullish" : s.bias === "bear" ? "bearish" : "mixed"}`}>
                <i />
                <div>
                  <b>
                    {s.ticker} {s.strike}
                    {s.side}
                  </b>
                  <span>
                    {s.zero_dte ? "0DTE" : `Expires ${dayOf(s.expiry)}`}
                    {s.prints > 1 ? `, ${s.prints} trades` : ""}
                    {liveTickers.has(s.ticker) ? <em>, play live</em> : null}
                  </span>
                </div>
                <strong>{money(s.premium)}</strong>
                <time>{etTime(s.at)}</time>
              </div>
            ))}
            {radar && radar.signals.length === 0 ? <p className="nhc-empty">No large prints yet this session.</p> : null}
          </div>
        </div>

        <div>
      {found.length > 0 || clock.inSession ? (
      <div className="nhc-boardwrap">
        <div className="nhc-pan">
          <div className="nhc-tabs nhc-mono" role="tablist">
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
                No plays today. Night Hawk only prints one when every check agrees, and these didn&apos;t make it.
              </p>
            ) : null}
            {tab === "passed" ? shown.map((r) => <PassedRow key={key(r)} r={r} sel={selected ? key(selected) === key(r) : false} onSel={() => setSelKey(key(r))} />) : null}
            {(tab === "passed" ? [] : shown).map((r) => (
              <PlayRowView key={key(r)} r={r} why={whyBy.get(r.ticker) ?? null} sel={selected ? key(selected) === key(r) : false} onSel={() => setSelKey(key(r))} />
            ))}
            {shown.length === 0 ? (
              <div className="nhc-none">
                <b>{board ? "No plays here yet" : "Loading plays…"}</b>
                <p>
                  Night Hawk scans the whole market every couple of minutes during the session. A 0DTE play only prints when flow,
                  gamma and every risk check agree.
                </p>
              </div>
            ) : null}
          </div>
        </div>
        <div className="nhc-pan">
          <div className="nhc-ph nhc-mono">
            <b>Play breakdown</b>
            <div className="nhc-r">{selected ? <span className="nhc-pill">{selected.status === "SKIP" ? "Passed" : selected.status[0] + selected.status.slice(1).toLowerCase()}</span> : null}</div>
          </div>
          <Detail r={selected} why={selected ? whyBy.get(selected.ticker) ?? null : null} />
        </div>
      </div>

      ) : null}
      <RunnerHunt />
        </div>
      </div>
    </div>
  );
}
