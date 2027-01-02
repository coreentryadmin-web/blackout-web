"use client";

import { TonightPlays } from "@/features/nighthawk/components/TonightPlays";
import useSWR from "swr";
import { useEffect, useMemo, useState } from "react";
import { mergePlays, overlayLiveMark, type BoardResponse, type PlayRow } from "@/features/nighthawk/components/ZeroDteBoard";
import { useZeroDteLiveMarks } from "@/features/nighthawk/hooks/useZeroDteLiveMarks";
import { passReasons } from "@/lib/nighthawk/pass-reasons";
import type { RadarPayload, RadarTicker } from "@/lib/nighthawk/radar-build";
import RunnerHunt from "./RunnerHunt";
import { MagRadar } from "./MagRadar";
import { LockReadout } from "./LockReadout";
import { fetchNightHawkEdition } from "@/lib/api";
import { editionRefreshMs } from "@/features/nighthawk/lib/edition-status";
import { marketClock } from "@/features/nighthawk/lib/market-clock";
import type { NightHawkEdition } from "@/features/nighthawk/lib/types";
import "./nighthawk-command.css";

const getJson = <T,>(url: string) => fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => r.json()) as Promise<T>;

type Tab = "all" | "open" | "watch" | "closed" | "passed";
const LIVE = new Set(["OPEN", "HOLD", "TRIM"]);

const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const pct = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`);
const num = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const etTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—";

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
  if (!now) return { time: "—", label: "TO CLOSE", left: "—", sessionPct: 0, inSession: false };
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const secs = ny.getHours() * 3600 + ny.getMinutes() * 60 + ny.getSeconds();
  const open = 9.5 * 3600;
  const close = 16 * 3600;
  // Knows holidays and early closes.
  const { time, inSession, label, left } = marketClock(now);
  return { time, label: label.toUpperCase(), left, inSession, sessionPct: inSession ? Math.min(100, ((secs - open) / (close - open)) * 100) : 0 };
}

function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (data.length < 2) return <div className="nhc-spark nhc-spark-empty" />;
  const w = 200;
  const h = 34;
  const mn = Math.min(...data);
  const mx = Math.max(...data);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 2 - ((v - mn) / (mx - mn || 1)) * (h - 4)}`).join(" ");
  const col = up ? "#34d399" : "#fb7185";
  const id = `sg${up ? "u" : "d"}`;
  return (
    <svg className="nhc-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={col} stopOpacity=".35" />
          <stop offset="1" stopColor={col} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={`0,${h} ${pts} ${w},${h}`} fill={`url(#${id})`} />
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.6" />
    </svg>
  );
}

function Tile({ t, live }: { t: RadarTicker; live: boolean }) {
  const up = (t.change_pct ?? 0) >= 0;
  const state = live ? "PLAY LIVE" : t.prints === 0 ? "QUIET" : t.heat > 0.6 ? "HEAVY FLOW" : t.heat > 0.3 ? "STEADY FLOW" : "LIGHT FLOW";
  return (
    <div className={`nhc-tile${live ? " nhc-fire" : ""}`}>
      <div className="nhc-tk">
        <b>{t.ticker}</b>
        <span className={up ? "nhc-up" : "nhc-dn"}>{pct(t.change_pct, 2)}</span>
      </div>
      <div className="nhc-px nhc-mono">{num(t.price)}</div>
      <Spark data={t.spark} up={up} />
      <div className="nhc-row nhc-mono">
        <span>{t.bull_pct == null ? "NO PRINTS" : `${t.bull_pct}% BULL`}</span>
        <span>{t.pace > 0 ? `${money(t.pace)}/HR` : ""}</span>
      </div>
      <div className="nhc-meter">
        <i style={{ width: `${t.bull_pct ?? 50}%`, background: t.bull_pct == null ? "rgba(255,255,255,.12)" : "#34d399" }} />
        <i style={{ width: `${100 - (t.bull_pct ?? 50)}%`, background: t.bull_pct == null ? "rgba(255,255,255,.06)" : "#fb7185" }} />
      </div>
      <span className="nhc-stt nhc-mono">{state}</span>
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
        <span>STOP {num(stop)}</span>
        <span>TARGET {num(target)}</span>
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
        <span className="nhc-mono">0DTE · {r.first_flagged_at ? `flagged ${etTime(r.first_flagged_at)}` : "watching"}</span>
        {why ? <span className="nhc-why">{why}</span> : null}
      </div>
      <div className="nhc-px2 nhc-mono">
        <small>ENTRY → MARK</small>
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
        <span className="nhc-mono">SCORE</span>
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
        <small className="nhc-mono">WHY IT PASSED</small>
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
            0DTE · {r.direction === "long" ? "calls" : "puts"} · entry {num(r.entry_premium)} · mark {num(r.last_mark)}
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
          <small className="nhc-mono">PEAK</small>
          <b>{pct(r.peak_pnl_pct)}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">STOP FLOOR</small>
          <b>{r.floor_pnl_pct != null ? pct(r.floor_pnl_pct) : "−50%"}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">SCORE</small>
          <b>{Math.round(r.score)}</b>
        </div>
        <div className="nhc-chk">
          <small className="nhc-mono">FLOW FILL</small>
          <b>{num(r.flow_avg_fill)}</b>
        </div>
      </div>
      {why ? (
        <div className="nhc-thesis">
          <small className="nhc-mono">WHY NIGHT HAWK FLAGGED IT</small>
          <p>{why}</p>
        </div>
      ) : null}
      {factors.length > 0 ? (
        <div className="nhc-factors">
          <small className="nhc-mono">GRADE FACTORS</small>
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
          <small className="nhc-mono">EXIT</small>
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
  const { data: edition } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: editionRefreshMs });
  const [chosen, setChosen] = useState<string | null>(null);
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
  // Locked until you choose: a live play, then the evening's play, then whoever the money is hitting hardest.
  const names = radar?.tickers ?? [];
  const evening = (edition?.available ? (edition.plays ?? []) : []).filter((p) => !p.pulled);
  const busiest = names.reduce<RadarTicker | null>((b, t) => (t.heat > (b?.heat ?? 0) ? t : b), null);
  const lockOn = names.find((t) => t.ticker === chosen) ?? names.find((t) => liveTickers.has(t.ticker)) ?? names.find((t) => evening.some((p) => p.ticker === t.ticker)) ?? busiest;
  const editionDay = edition?.served_for ?? edition?.edition_for ?? null;
  const spx = radar?.tickers.find((t) => t.ticker === "SPX");
  const heat = board?.session?.heat?.state ?? null;

  return (
    <div className="nhc">
      <div className="nhc-top">
        <div className="nhc-brand">
          <div className="nhc-logo">
            <svg viewBox="0 0 24 24">
              <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z" />
            </svg>
          </div>
          <div>
            <h1 className="nhc-disp">NIGHT HAWK</h1>
            <small className="nhc-mono">0DTE COMMAND</small>
          </div>
        </div>
        <div className={`nhc-mode nhc-mono${clock.inSession ? "" : " nhc-off"}`}>
          <i />
          {clock.inSession ? "SCANNING · LIVE" : heat ? `MARKET ${heat}` : "MARKET CLOSED"}
        </div>
        <div className="nhc-clock">
          <div className="nhc-ck">
            <small className="nhc-mono">NEW YORK</small>
            <b className="nhc-mono">{clock.time}</b>
          </div>
          <div className="nhc-ck">
            <small className="nhc-mono">{clock.label}</small>
            <b className="nhc-mono">{clock.left}</b>
          </div>
          <div className="nhc-ck nhc-sess">
            <small className="nhc-mono">SESSION</small>
            <div className="nhc-bar">
              <i style={{ width: `${clock.sessionPct}%` }} />
            </div>
            <div className="nhc-ticks nhc-mono">
              <span>9:30</span>
              <span>12:45</span>
              <span>16:00</span>
            </div>
          </div>
        </div>
      </div>

      <TonightPlays />

      <div className="nhc-stats">
        <div className="nhc-st">
          <small className="nhc-mono">PLAYS TODAY</small>
          <b>{rows.length}</b>
          <span>
            {counts.open} open · {counts.watch} watch · {counts.closed} closed
          </span>
        </div>
        {rows.length > 0 ? (
          <>
          <div className="nhc-st" style={{ ["--c" as string]: "#34d399" }}>
            <small className="nhc-mono">WIN RATE</small>
            <b>{closed.length ? `${Math.round((wins / closed.length) * 100)}%` : "—"}</b>
            <span>{closed.length ? `${wins} of ${closed.length} closed` : "no closed plays yet"}</span>
          </div>
          <div className="nhc-st" style={{ ["--c" as string]: "#34d399" }}>
            <small className="nhc-mono">AVG P&amp;L</small>
            <b className={avg == null ? "" : avg >= 0 ? "nhc-up" : "nhc-dn"}>{avg == null ? "—" : pct(avg)}</b>
            <span>across closed plays</span>
          </div>
          <div className="nhc-st" style={{ ["--c" as string]: "#fbbf24" }}>
            <small className="nhc-mono">BEST</small>
            <b>{best && rowPnl(best) != null ? pct(rowPnl(best)) : "—"}</b>
            <span>{best ? contractOf(best) : "waiting on the first play"}</span>
          </div>
          </>
        ) : (
          <>
            <div className="nhc-st" style={{ ["--c" as string]: "#fbbf24" }}>
              <small className="nhc-mono">NAMES CHECKED</small>
              <b>{checked ?? "—"}</b>
              <span>so far this session</span>
            </div>
            <div className="nhc-st" style={{ ["--c" as string]: "#fbbf24" }}>
              <small className="nhc-mono">PASSED ON RIGHT NOW</small>
              <b>{board ? passed.length : "—"}</b>
              <span>{passed.length ? "the reasons are below" : "nothing waiting"}</span>
            </div>
          </>
        )}
        <div className="nhc-st" style={{ ["--c" as string]: "#a78bfa" }}>
          <small className="nhc-mono">SPX</small>
          <b style={{ fontSize: 22 }}>{num(spx?.price)}</b>
          <span className={(spx?.change_pct ?? 0) >= 0 ? "nhc-up" : "nhc-dn"}>{pct(spx?.change_pct, 2)}</span>
        </div>
      </div>

      <div className="nhc-cols">
      <div className="nhc-main">
        <div className="nhc-pan">
          <div className="nhc-ph nhc-mono">
            <b>MAG 7 RADAR</b>
            <span>· farther out means more money. Tap a name to lock on.</span>
            <div className="nhc-r">
              <span className="nhc-pill nhc-on">MAG 7 + SPX</span>
            </div>
          </div>
          <div className="nhc-radarbox">
            <div className="nhc-rwrap">
              <MagRadar tickers={names} live={liveTickers} latest={radar?.signals[0] ?? null} locked={lockOn?.ticker ?? null} onLock={setChosen} />
              {lockOn ? (
                <LockReadout
                  t={lockOn}
                  play={evening.find((p) => p.ticker === lockOn.ticker) ?? null}
                  day={editionDay ? new Date(`${editionDay}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }) : ""}
                />
              ) : null}
              <div className="nhc-legend nhc-mono">
                <span>
                  <i style={{ background: "#34d399" }} />
                  BULL FLOW
                </span>
                <span>
                  <i style={{ background: "#fb7185" }} />
                  BEAR FLOW
                </span>
                <span>
                  <i style={{ background: "#ff6b2b" }} />
                  PLAY LIVE
                </span>
              </div>
            </div>
            <div className="nhc-sigs">
              <div className="nhc-ph nhc-mono">
                <b>SIGNALS</b>
                <div className="nhc-r">
                  <span className="nhc-pill">{!radar ? "…" : clock.inSession ? "LIVE" : "LAST SESSION"}</span>
                </div>
              </div>
              <div className="nhc-feed">
                {(radar?.signals ?? []).slice(0, 14).map((s, i) => {
                  const hot = liveTickers.has(s.ticker);
                  return (
                    <div key={`${s.at}-${s.ticker}-${s.strike}-${i}`} className={`nhc-sig${hot ? " nhc-hot" : ""}`}>
                      <div className="nhc-t">
                        <span>{s.ticker}</span>
                        <em className={s.bias === "bull" ? "nhc-bull" : s.bias === "bear" ? "nhc-bear" : "nhc-flat"}>{s.kind}</em>
                        <time className="nhc-mono">{etTime(s.at)}</time>
                      </div>
                      <p>
                        {s.strike}
                        {s.side} {s.zero_dte ? "0DTE" : s.expiry.slice(5)} · {money(s.premium)}
                        {s.prints > 1 ? ` in ${s.prints} hits` : ""}
                        {hot ? <b> · PLAY LIVE</b> : null}
                      </p>
                    </div>
                  );
                })}
                {radar && radar.signals.length === 0 ? <p className="nhc-empty">No large prints yet this session.</p> : null}
              </div>
            </div>
          </div>
        </div>
        <div className="nhc-pan">
          <div className="nhc-ph nhc-mono">
            <b>MAG 7 BOARD</b>
            <span>· price, flow and bias per name</span>
            <div className="nhc-r">
              <span className="nhc-pill">0DTE ONLY</span>
            </div>
          </div>
          <div className="nhc-mag">
            {(radar?.tickers ?? []).map((t) => (
              <Tile key={t.ticker} t={t} live={liveTickers.has(t.ticker)} />
            ))}
            {!radar ? Array.from({ length: 8 }, (_, i) => <div key={i} className="nhc-tile nhc-skel" />) : null}
          </div>
        </div>
      </div>

        <div>
      <div className="nhc-boardwrap">
        <div className="nhc-pan">
          <div className="nhc-tabs nhc-mono" role="tablist">
            {(["all", "open", "watch", "closed", "passed"] as Tab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={`nhc-tab${tab === t ? " nhc-on" : ""}`} onClick={() => setTab(t)}>
                {t.toUpperCase()}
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
            <b>PLAY BREAKDOWN</b>
            <div className="nhc-r">{selected ? <span className="nhc-pill">{selected.status === "SKIP" ? "PASSED" : selected.status}</span> : null}</div>
          </div>
          <Detail r={selected} why={selected ? whyBy.get(selected.ticker) ?? null : null} />
        </div>
      </div>

      <RunnerHunt />
        </div>
      </div>
    </div>
  );
}
