"use client";

import { playLevels, TonightPlays, useTonight } from "@/features/nighthawk/components/TonightPlays";
import useSWR from "swr";
import { useEffect, useMemo, useRef, useState } from "react";
import { mergePlays, overlayLiveMark, type BoardResponse, type PlayRow } from "@/features/nighthawk/components/ZeroDteBoard";
import { useZeroDteLiveMarks } from "@/features/nighthawk/hooks/useZeroDteLiveMarks";
import { marketClock } from "@/features/nighthawk/lib/market-clock";
import type { RunnerHuntPayload } from "@/lib/nighthawk/runner-hunt";
import { passReasons } from "@/lib/nighthawk/pass-reasons";
import type { RadarPayload, RadarTicker } from "@/lib/nighthawk/radar-build";
import RunnerHunt from "./RunnerHunt";
import { Moments, type Moment } from "./Moments";
import { PriceChart, type ChartLevel } from "./PriceChart";
import { RoundRadar } from "./RoundRadar";
import "./nighthawk-command.css";

const getJson = <T,>(url: string) => fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => r.json()) as Promise<T>;

type Tab = "all" | "open" | "watch" | "closed" | "passed";
const LIVE = new Set(["OPEN", "HOLD", "TRIM"]);

const money = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const pct = (n: number | null | undefined, d = 0) => (n == null || !Number.isFinite(n) ? "—" : `${n >= 0 ? "+" : ""}${n.toFixed(d)}%`);
const num = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const pctOf = (n: number | null | undefined) => pct(n, 2);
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

function useMarketClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return useMemo(() => (now ? marketClock(now) : { time: "—", inSession: false, label: "Opens in", left: "—" }), [now]);
}

/** A number that lights up green or red for a moment when it changes. */
function Tick({ value, children }: { value: number | null; children: React.ReactNode }) {
  const was = useRef(value);
  const [hit, setHit] = useState({ n: 0, up: true });
  useEffect(() => {
    const before = was.current;
    was.current = value;
    if (value != null && before != null && value !== before) setHit((h) => ({ n: h.n + 1, up: value > before }));
  }, [value]);
  return (
    <b key={hit.n} className={hit.n ? (hit.up ? "nhc-rose" : "nhc-fell") : undefined}>
      {children}
    </b>
  );
}

function Spark({ data, up }: { data: number[]; up: boolean }) {
  if (data.length < 2) return <div className="nhc-spark nhc-spark-empty" />;
  const w = 200;
  const h = 34;
  const mn = Math.min(...data);
  const mx = Math.max(...data);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - 2 - ((v - mn) / (mx - mn || 1)) * (h - 4)}`).join(" ");
  const col = up ? "#26c281" : "#f0525f";
  return (
    <svg className="nhc-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.25" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A company's icon, or its first letter when there isn't one. */
function Icon({ ticker }: { ticker: string }) {
  const [bad, setBad] = useState(false);
  if (bad || ticker === "SPX")
    return (
      <i className="nhc-icon nhc-letter" aria-hidden="true">
        {ticker[0]}
      </i>
    );
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- already small, and served by our own route
  return <img className="nhc-icon" src={`/api/market/nighthawk/icon?t=${ticker}`} alt="" width={28} height={28} onError={() => setBad(true)} />;
}

function WatchRow({ t, live, on, onPick }: { t: RadarTicker; live: boolean; on: boolean; onPick: () => void }) {
  const up = (t.change_pct ?? 0) >= 0;
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className="nhc-watch">
      <span className="nhc-id">
        <Icon ticker={t.ticker} />
        <b>{t.ticker}</b>
        <small className={live ? "nhc-on" : ""}>{live ? "Play live" : t.bull_pct == null ? "No trades" : `${t.bull_pct}% bullish`}</small>
      </span>
      <Spark data={t.spark} up={up} />
      <span>
        <Tick value={t.price}>{num(t.price)}</Tick>
        <small className={up ? "nhc-up" : "nhc-dn"}>{pctOf(t.change_pct)}</small>
      </span>
    </button>
  );
}

function Progress({ r }: { r: PlayRow }) {
  const entry = r.entry_premium;
  const mark = r.last_mark;
  if (entry == null || mark == null) return <div />;
  const stop = entry * 0.5;
  const target = entry * 2;
  const pos = mark >= entry ? 33 + Math.min(1, (mark - entry) / (target - entry)) * 67 : 33 - Math.min(1, (entry - mark) / (entry - stop)) * 33;
  return (
    <div className="nhc-lv">
      <div className="nhc-rail" aria-hidden="true">
        <i className="nhc-zone" style={{ left: "33%", width: "1%" }} />
        <u style={{ left: `${pos}%` }} />
      </div>
      <p>
        <span className="nhc-dn">{num(stop)}</span>
        <span>in at {num(entry)}</span>
        <span className="nhc-up">{num(target)}</span>
      </p>
    </div>
  );
}

function Breakdown({ r, why }: { r: PlayRow; why: string | null }) {
  if (r.status === "SKIP") return <p className="nhc-more-info">{whyPassed(r).join(" ")}</p>;
  const facts = [
    ["Best so far", pct(r.peak_pnl_pct)],
    ["Stop now", r.floor_pnl_pct != null ? pct(r.floor_pnl_pct) : "−50%"],
    ["Score", String(Math.round(r.score))],
    ["Big buyers paid", num(r.flow_avg_fill)],
  ];
  return (
    <div className="nhc-more-info">
      <dl>
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {why ? <p>{why}</p> : null}
      {(r.tier?.factors ?? []).map((f) => (
        <p key={f.label}>
          <b>{f.label}.</b> {f.detail}
        </p>
      ))}
      {r.exit_detail ? (
        <p>
          <b>Exit.</b> {r.exit_detail}
        </p>
      ) : null}
    </div>
  );
}

function ZeroDteRow({ r, open, onPick, why }: { r: PlayRow; open: boolean; onPick: () => void; why: string | null }) {
  const p = rowPnl(r);
  const skip = r.status === "SKIP";
  const grade = r.tier?.tier;
  return (
    <li>
      <button type="button" className={`nhc-line${skip ? " nhc-skip" : ""}`} aria-expanded={open} onClick={onPick}>
        <span className="nhc-who">
          <b>{contractOf(r)}</b>
          <small>
            {skip
              ? whyPassed(r)[0]
              : `${r.first_flagged_at ? etTime(r.first_flagged_at).replace(/:\d\d /, " ") : "Watching"}${grade ? `, grade ${grade}` : ""}`}
          </small>
        </span>
        {skip ? null : <Progress r={r} />}
        <span className="nhc-pnl">
          {skip ? (
            <>
              <b>{Math.round(r.score)}</b>
              <small>score</small>
            </>
          ) : (
            <>
              <b className={p == null ? "" : p >= 0 ? "nhc-up" : "nhc-dn"}>{p == null ? "—" : pct(p)}</b>
              <small className={LIVE.has(r.status) ? "nhc-on" : ""}>{r.status[0] + r.status.slice(1).toLowerCase()}</small>
            </>
          )}
        </span>
      </button>
      {open ? <Breakdown r={r} why={why} /> : null}
    </li>
  );
}

/** The Night Hawk desk: a chart with the big option trades on it, the flow radar, and every play. */
export function NightHawkCommand() {
  const clock = useMarketClock();
  const { data: board } = useSWR<BoardResponse>("/api/market/zerodte/board", getJson, {
    refreshInterval: (d) => (d?.session?.heat?.state === "CLOSED" ? 60_000 : 10_000),
  });
  const { data: radar } = useSWR<RadarPayload>("/api/market/nighthawk/radar", getJson, { refreshInterval: 10_000 });
  const sessionLive = Boolean(board && board.available !== false && board.session?.heat?.state !== "CLOSED");
  const live = useZeroDteLiveMarks(sessionLive);
  const { data: hunt } = useSWR<RunnerHuntPayload | null>("/api/market/nighthawk/runners", getJson, { refreshInterval: 20_000 });
  const tonight = useTonight();
  const [chosen, setChosen] = useState<string | null>(null);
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

  const names = radar?.tickers ?? [];
  // Until you choose: a name with a live play, then one of tonight's plays, then SPX.
  const onRadar = (x: string) => names.some((t) => t.ticker === x);
  const auto = [...liveTickers, ...(tonight?.plays ?? []).map(({ p }) => p.ticker), "SPX"].find(onRadar) ?? null;
  const ticker = chosen ?? auto;
  const t = names.find((n) => n.ticker === ticker) ?? null;
  const pick = (x: string) => {
    const name = x === "SPXW" ? "SPX" : x;
    if (onRadar(name)) setChosen(name);
  };
  const play = tonight?.plays.find(({ p }) => p.ticker === ticker)?.p ?? null;
  const levels = useMemo<ChartLevel[]>(() => {
    const v = play ? playLevels(play) : null;
    if (!v) return [];
    return [
      { price: v.target, label: "Target", tone: "target" },
      { price: v.high, label: v.low === v.high ? "Entry" : "Entry high", tone: "entry" },
      ...(v.low === v.high ? [] : [{ price: v.low, label: "Entry low", tone: "entry" as const }]),
      { price: v.stop, label: "Stop", tone: "stop" },
    ];
  }, [play]);
  const top = Math.max(1, ...(radar?.signals ?? []).slice(0, 10).map((s) => s.premium));
  const last = t?.candles.at(-1)?.[0] ?? null;
  const behind = clock.inSession && last ? Math.round(Date.now() / 60_000 - last / 60) - 3 : 0;
  const up = (t?.change_pct ?? 0) >= 0;
  const day = t?.candles.length ? { high: Math.max(...t.candles.map((c) => c[2])), low: Math.min(...t.candles.map((c) => c[3])), vwap: t.candles.at(-1)![6] } : null;

  // The day's headlines, each straight from the numbers below.
  const moments: Moment[] = [];
  const whale = names.flatMap((n) => n.marks.map((m) => ({ n, m }))).sort((a, b) => b.m.usd - a.m.usd)[0];
  if (whale) {
    const { n, m } = whale;
    moments.push({
      label: "Biggest trade of the day",
      value: money(m.usd),
      note: `${n.ticker} ${m.contract}, ${shortDay(m.expiry)}, ${m.bias === "bull" ? "bullish" : "bearish"}, ${etTime(new Date(m.t * 1000).toISOString()).replace(/:\d\d /, " ")}`,
      tone: m.bias === "bull" ? "up" : "dn",
      ticker: n.ticker,
    });
  }
  const fast = [...names].sort((a, b) => b.pace - a.pace)[0];
  if (fast?.pace > 0) moments.push({ label: "Fastest money", value: `${money(fast.pace)}/hr`, note: `${fast.ticker}, ${fast.bull_pct}% bullish`, tone: fast.bias === "bear" ? "dn" : fast.bias === "bull" ? "up" : "flat", ticker: fast.ticker });
  const sided = names.filter((n) => n.bull_pct != null && n.ticker !== fast?.ticker).sort((a, b) => Math.abs(b.bull_pct! - 50) - Math.abs(a.bull_pct! - 50))[0];
  if (sided) {
    const bull = sided.bull_pct! >= 50;
    moments.push({ label: "Most one-sided", value: `${bull ? sided.bull_pct : 100 - sided.bull_pct!}% ${bull ? "bullish" : "bearish"}`, note: `${sided.ticker}, ${money(sided.premium)} in its latest trades`, tone: bull ? "up" : "dn", ticker: sided.ticker });
  }
  const hot = rows.filter((r) => LIVE.has(r.status) && rowPnl(r) != null).sort((a, b) => rowPnl(b)! - rowPnl(a)!)[0];
  const mover = names.filter((n) => n.change_pct != null).sort((a, b) => Math.abs(b.change_pct!) - Math.abs(a.change_pct!))[0];
  if (hot) moments.push({ label: "Night Hawk play, live", value: pct(rowPnl(hot)), note: `${contractOf(hot)}, in at $${num(hot.entry_premium)}`, tone: "hawk", ticker: hot.ticker });
  else if (mover) moments.push({ label: "Biggest move", value: pctOf(mover.change_pct), note: `${mover.ticker} at ${num(mover.price)}`, tone: mover.change_pct! >= 0 ? "up" : "dn", ticker: mover.ticker });
  const ran = [...(hunt?.today?.length ? hunt.today : (hunt?.recent ?? []))].filter((a) => (a.peak_multiple ?? 0) >= 2 && a.peak_price != null).sort((a, b) => b.peak_multiple! - a.peak_multiple!)[0];
  if (ran) moments.push({ label: hunt?.today?.length ? "Top runner today" : "Top recent runner", value: `$${num(ran.entry_price)} → $${num(ran.peak_price)}`, note: `${ran.underlying} ${ran.strike}${ran.side}, ${ran.peak_multiple!.toFixed(1)}x at its best`, tone: "up", ticker: ran.underlying });

  return (
    <div className="nhc">
      <header className="nhc-top">
        <h1>Night Hawk</h1>
        <p className={`nhc-mode${clock.inSession ? " nhc-on" : ""}`}>
          <i />
          {clock.inSession ? "Scanning live" : "Market closed"}
        </p>
        <dl>
          {nums.map((n) => (
            <div key={n.label}>
              <dt>{n.label}</dt>
              <dd className={n.up == null ? "" : n.up ? "nhc-up" : "nhc-dn"}>{n.value}</dd>
            </div>
          ))}
        </dl>
        <dl className="nhc-clock">
          <div>
            <dt>New York</dt>
            <dd>{clock.time}</dd>
          </div>
          <div>
            <dt>{clock.label}</dt>
            <dd>{clock.left}</dd>
          </div>
        </dl>
      </header>

      {moments.length ? <Moments list={moments} onPick={pick} /> : null}

      <div className="nhc-main">
        <section className="nhc-pan nhc-a-watch" aria-label="Watchlist">
          {names.map((n) => (
            <WatchRow key={n.ticker} t={n} live={liveTickers.has(n.ticker)} on={n.ticker === ticker} onPick={() => pick(n.ticker)} />
          ))}
        </section>

        <section className="nhc-pan nhc-a-chart" aria-label="Chart">
          {t ? (
            <>
              <header className="nhc-quote">
                <Icon key={`icon-${t.ticker}`} ticker={t.ticker} />
                <h2>{t.ticker}</h2>
                <Tick key={`price-${t.ticker}`} value={t.price}>
                  {num(t.price)}
                </Tick>
                <span className={up ? "nhc-up" : "nhc-dn"}>{pctOf(t.change_pct)}</span>
                {behind >= 5 ? <small>Candles run about {behind} minutes behind</small> : null}
                {day ? (
                  <dl>
                    <div>
                      <dt>High</dt>
                      <dd>{num(day.high)}</dd>
                    </div>
                    <div>
                      <dt>Low</dt>
                      <dd>{num(day.low)}</dd>
                    </div>
                    {day.vwap ? (
                      <div>
                        <dt>VWAP</dt>
                        <dd>{num(day.vwap)}</dd>
                      </div>
                    ) : null}
                  </dl>
                ) : null}
                <div className="nhc-lean">
                  <p>
                    <span>{t.bull_pct == null ? "No trades yet" : `${t.bull_pct}% bullish`}</span>
                    <span>{t.pace > 0 ? `${money(t.pace)} an hour` : ""}</span>
                  </p>
                  <div>
                    <i style={{ width: `${t.bull_pct ?? 0}%` }} />
                  </div>
                </div>
              </header>
              {t.candles.length ? <PriceChart t={t} levels={levels} live={clock.inSession} /> : <p className="nhc-lead">No candles for {t.ticker} yet.</p>}
              <p className="nhc-key">
                <span>
                  <i className="nhc-b-up" />
                  Big bullish trade
                </span>
                <span>
                  <i className="nhc-b-dn" />
                  Big bearish trade
                </span>
                {t.candles.some((c) => c[6] > 0) ? (
                  <span>
                    <i className="nhc-b-vwap" />
                    VWAP
                  </span>
                ) : null}
                <span>Bars underneath: money in big option trades, bullish up, bearish down</span>
              </p>
            </>
          ) : null}
        </section>

        <section className="nhc-pan nhc-a-radar" aria-label="Radar">
          <header className="nhc-ph">
            <h2>Radar</h2>
            <span>edge is fastest money</span>
            <em className={clock.inSession ? "nhc-on" : ""}>{clock.inSession ? "Live" : "Closed"}</em>
          </header>
          <div className="nhc-scopebox">
            <RoundRadar tickers={names} signals={radar?.signals ?? []} live={liveTickers} picked={ticker} onPick={pick} />
          </div>
        </section>
      </div>

      <div className="nhc-below">
        <div className="nhc-pan nhc-stack">
          {tonight ? <TonightPlays tonight={tonight} spots={spots} onPick={pick} /> : null}

          <section>
            <header className="nhc-ph">
              <h2>0DTE plays</h2>
              <div className="nhc-tabs" role="tablist">
                {(["all", "open", "watch", "closed", "passed"] as Tab[]).map((x) => (
                  <button key={x} type="button" role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>
                    {x[0].toUpperCase() + x.slice(1)} {counts[x]}
                  </button>
                ))}
              </div>
            </header>
            {tab === "passed" && shown.length > 0 && rows.length === 0 ? (
              <p className="nhc-lead">No 0DTE play yet today. Night Hawk prints one only when every check agrees, and these didn&apos;t make it.</p>
            ) : null}
            <ul className="nhc-rows">
              {shown.map((r) => (
                <ZeroDteRow
                  key={key(r)}
                  r={r}
                  why={whyBy.get(r.ticker) ?? null}
                  open={selKey === key(r)}
                  onPick={() => {
                    setSelKey(selKey === key(r) ? null : key(r));
                    pick(r.ticker);
                  }}
                />
              ))}
            </ul>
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
          </section>
        </div>

        <section className="nhc-pan">
          <header className="nhc-ph">
            <h2>Signals</h2>
            <span>latest big option trades</span>
            <em className={clock.inSession ? "nhc-on" : ""}>{!radar ? "…" : clock.inSession ? "Live" : "Closed"}</em>
          </header>
          <ul className="nhc-rows">
            {(radar?.signals ?? []).slice(0, 10).map((s) => (
              <li key={`${s.at}-${s.ticker}-${s.strike}-${s.side}-${s.expiry}-${s.bias}`}>
                <button type="button" className={`nhc-sig${s.premium >= 1e6 ? " nhc-whale" : ""}`} style={{ "--w": `${Math.max(3, Math.sqrt(s.premium / top) * 100)}%`, "--c": s.bias === "bull" ? "38,194,129" : "240,82,95" } as React.CSSProperties} onClick={() => pick(s.ticker)}>
                  <i className={s.bias === "bull" ? "nhc-b-up" : "nhc-b-dn"} aria-hidden="true" />
                  <b>
                    {s.ticker} {s.strike}
                    {s.side}
                  </b>
                  <span>{s.zero_dte ? "Today" : shortDay(s.expiry)}</span>
                  <span className={s.bias === "bull" ? "nhc-up" : "nhc-dn"}>{s.bias === "bull" ? "Bullish" : "Bearish"}</span>
                  <b>{money(s.premium)}</b>
                  <time>{etTime(s.at).replace(/:\d\d /, " ")}</time>
                </button>
              </li>
            ))}
          </ul>
          {radar && radar.signals.length === 0 ? <p className="nhc-lead">No big trades yet this session.</p> : null}
        </section>

        <RunnerHunt />
      </div>
    </div>
  );
}
