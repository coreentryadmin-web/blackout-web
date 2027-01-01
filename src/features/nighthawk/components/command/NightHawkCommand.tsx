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
import { bullShare, type ScanPayload } from "@/lib/nighthawk/scan-build";
import RunnerHunt from "./RunnerHunt";
import { CompanyIcon } from "./CompanyIcon";
import { MoneyMap } from "./MoneyMap";
import { Moments, type Moment } from "./Moments";
import { PriceChart, type ChartLevel } from "./PriceChart";
import { RoundRadar } from "./RoundRadar";
import { ScanTable } from "./ScanTable";
import "./nighthawk-command.css";

const getChart = async (url: string) => {
  const r = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  if (!r.ok) throw new Error(String(r.status));
  return (await r.json()) as RadarTicker;
};
const getJson = <T,>(url: string) => fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => r.json()) as Promise<T>;

const NO_SIGNALS: RadarPayload["signals"] = [];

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

/** Night Hawk: the whole market's big option trades as a map and a ranked list, any name in a chart, and every play. */
export function NightHawkCommand() {
  const clock = useMarketClock();
  const { data: board } = useSWR<BoardResponse>("/api/market/zerodte/board", getJson, {
    refreshInterval: (d) => (d?.session?.heat?.state === "CLOSED" ? 60_000 : 10_000),
  });
  const { data: radar } = useSWR<RadarPayload>("/api/market/nighthawk/radar", getJson, { refreshInterval: 10_000 });
  const { data: scan } = useSWR<ScanPayload>("/api/market/nighthawk/scan", getJson, { refreshInterval: 15_000, keepPreviousData: true });
  const sessionLive = Boolean(board && board.available !== false && board.session?.heat?.state !== "CLOSED");
  const live = useZeroDteLiveMarks(sessionLive);
  const { data: hunt } = useSWR<RunnerHuntPayload | null>("/api/market/nighthawk/runners", getJson, { refreshInterval: 20_000 });
  const tonight = useTonight();
  const [funds, setFunds] = useState(false);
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

  const names = radar?.tickers ?? [];
  const market = scan?.names ?? [];
  const spots = new Map([...market, ...names].flatMap((t) => (t.price == null ? [] : [[t.ticker, t.price] as const])));

  const nums: { label: string; value: string; up?: boolean }[] = [
    { label: "Names scanned", value: scan ? String(market.length) : "—" },
    { label: "Big trades", value: scan ? scan.trades.toLocaleString("en-US") : "—" },
    { label: "Option money", value: scan ? money(scan.usd) : "—" },
    { label: "0DTE plays", value: String(rows.length) },
    ...(rows.length > 0
      ? [
          { label: "Won", value: closed.length ? `${wins} of ${closed.length}` : "—" },
          { label: "Average", value: pct(avg), up: avg == null ? undefined : avg >= 0 },
          { label: best ? `Best, ${contractOf(best)}` : "Best", value: pct(best ? rowPnl(best) : null), up: best ? (rowPnl(best) ?? 0) >= 0 : undefined },
        ]
      : [
          { label: "Passed on", value: String(passed.length) },
        ]),
  ];

  const busiest = useMemo(() => (scan?.names ?? []).filter((n) => !n.fund), [scan]);
  const rooted = (x: string) => (x === "SPXW" ? "SPX" : x);
  const known = (x: string) => names.some((n) => n.ticker === x) || market.some((n) => n.ticker === x);
  // Until you choose: a name with a live play, then one of tonight's plays, then the busiest stock.
  const auto = [...liveTickers, ...(tonight?.plays ?? []).map(({ p }) => p.ticker), ...market.filter((n) => !n.fund).slice(0, 1).map((n) => n.ticker), "SPX"].find(known) ?? null;
  const ticker = chosen ?? auto;
  const onRadar = names.find((n) => n.ticker === ticker) ?? null;
  const { data: other, error: noChart } = useSWR<RadarTicker>(ticker && radar && !onRadar ? `/api/market/nighthawk/scan?t=${ticker}` : null, getChart, { refreshInterval: 15_000 });
  const t = onRadar ?? (other?.ticker === ticker ? other : null);
  const pick = (x: string) => {
    if (known(rooted(x))) setChosen(rooted(x));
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
  const latest = (scan?.latest ?? radar?.signals ?? []).slice(0, 10);
  const top = Math.max(1, ...latest.map((s) => s.premium));
  const last = t?.candles.at(-1)?.[0] ?? null;
  const behind = clock.inSession && last ? Math.round(Date.now() / 60_000 - last / 60) - 3 : 0;
  const up = (t?.change_pct ?? 0) >= 0;
  const day = t?.candles.length ? { high: Math.max(...t.candles.map((c) => c[2])), low: Math.min(...t.candles.map((c) => c[3])), vwap: t.candles.at(-1)![6] } : null;

  // The day's headlines, each straight from the numbers below.
  const moments: Moment[] = [];
  const side = { bull: "bullish", bear: "bearish", flat: "no clear side" };
  const whale = [...market].sort((a, b) => b.top.usd - a.top.usd)[0];
  if (whale) {
    const m = whale.top;
    moments.push({
      label: "Biggest trade of the day",
      value: money(m.usd),
      note: `${m.ticker} ${m.contract}, ${shortDay(m.expiry)}, ${side[m.lean]}, ${etTime(m.at).replace(/:\d\d /, " ")}`,
      tone: m.lean === "bull" ? "up" : m.lean === "bear" ? "dn" : "flat",
      ticker: m.ticker,
    });
  }
  const stocks = busiest;
  const odd = stocks.filter((n) => n.usd >= 1e6 && (n.times ?? 0) >= 2).sort((a, b) => b.times! - a.times!)[0];
  if (odd) {
    const share = bullShare(odd);
    moments.push({ label: "Most unusual", value: `${odd.times! >= 10 ? Math.round(odd.times!) : odd.times}x normal`, note: `${odd.ticker}, ${money(odd.usd)} in option money${share == null ? "" : share >= 50 ? `, ${share}% bullish` : `, ${100 - share}% bearish`}`, tone: "hawk", ticker: odd.ticker });
  }
  const buy = [...stocks].sort((a, b) => b.bull - b.bear - (a.bull - a.bear))[0];
  if (buy && buy.bull > buy.bear) moments.push({ label: "Most bullish money", value: buy.ticker, note: `${money(buy.bull - buy.bear)} more bullish than bearish`, tone: "up", ticker: buy.ticker });
  const sell = [...stocks].sort((a, b) => b.bear - b.bull - (a.bear - a.bull))[0];
  if (sell && sell.bear > sell.bull) moments.push({ label: "Most bearish money", value: sell.ticker, note: `${money(sell.bear - sell.bull)} more bearish than bullish`, tone: "dn", ticker: sell.ticker });
  const hot = rows.filter((r) => LIVE.has(r.status) && rowPnl(r) != null).sort((a, b) => rowPnl(b)! - rowPnl(a)!)[0];
  if (hot) moments.push({ label: "Night Hawk play, live", value: pct(rowPnl(hot)), note: `${contractOf(hot)}, in at $${num(hot.entry_premium)}`, tone: "hawk", ticker: hot.ticker });
  const ran = [...(hunt?.today?.length ? hunt.today : (hunt?.recent ?? []))].filter((a) => (a.peak_multiple ?? 0) >= 2 && a.peak_price != null).sort((a, b) => b.peak_multiple! - a.peak_multiple!)[0];
  if (ran && !hot) moments.push({ label: hunt?.today?.length ? "Top runner today" : "Top recent runner", value: `$${num(ran.entry_price)} → $${num(ran.peak_price)}`, note: `${ran.underlying} ${ran.strike}${ran.side}, ${ran.peak_multiple!.toFixed(1)}x at its best`, tone: "up", ticker: ran.underlying });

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

      <div className="nhc-market">
        <section className="nhc-pan nhc-a-map" aria-label="Money map">
          <header className="nhc-ph">
            <h2>Money map</h2>
            <span>bigger tile, more option money. Green is betting up, red is betting down</span>
            <div className="nhc-tabs" role="tablist" aria-label="Map shows">
              <button type="button" role="tab" aria-selected={!funds} onClick={() => setFunds(false)}>
                Stocks
              </button>
              <button type="button" role="tab" aria-selected={funds} onClick={() => setFunds(true)}>
                Indexes and funds
              </button>
            </div>
          </header>
          <MoneyMap names={market.filter((n) => n.fund === funds)} picked={ticker} onPick={pick} />
        </section>

        <section className="nhc-pan nhc-a-radar" aria-label="Radar">
          <header className="nhc-ph">
            <h2>Market radar</h2>
            <span>longer is more money, orange is unusual</span>
            <em className={clock.inSession ? "nhc-on" : ""}>{clock.inSession ? "Live" : "Closed"}</em>
          </header>
          <div className="nhc-scopebox">
            <RoundRadar names={busiest} signals={scan?.latest ?? NO_SIGNALS} live={liveTickers} picked={ticker} onPick={pick} />
          </div>
        </section>
      </div>

      <div className="nhc-main">
        <section className="nhc-pan nhc-a-scan" aria-label="Scanner">
          <ScanTable names={market} live={liveTickers} picked={ticker} onPick={pick} />
        </section>

        <section className="nhc-pan nhc-a-chart" aria-label="Chart">
          {t ? (
            <>
              <header className="nhc-quote">
                <CompanyIcon key={`icon-${t.ticker}`} ticker={t.ticker} />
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
                    <span>{t.bull_pct == null ? "No clear side" : `${t.bull_pct}% bullish`}</span>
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
                <span>
                  <i className="nhc-b-flat" />
                  No clear side
                </span>
                <span>Bars underneath: money in big option trades, bullish up, bearish down</span>
              </p>
            </>
          ) : (
            <p className="nhc-lead">{noChart ? `No chart for ${ticker} right now.` : ticker ? `Loading ${ticker}…` : "Loading the chart…"}</p>
          )}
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
            <span>latest big option trades, whole market</span>
            <em className={clock.inSession ? "nhc-on" : ""}>{!scan ? "…" : clock.inSession ? "Live" : "Closed"}</em>
          </header>
          <ul className="nhc-rows">
            {latest.map((s) => (
              <li key={`${s.at}-${s.ticker}-${s.strike}-${s.side}-${s.expiry}-${s.bias}`}>
                <button type="button" className={`nhc-sig${s.premium >= 1e6 ? " nhc-whale" : ""}`} style={{ "--w": `${Math.max(3, Math.sqrt(s.premium / top) * 100)}%`, "--c": s.bias === "bull" ? "38,194,129" : s.bias === "bear" ? "240,82,95" : "139,145,157" } as React.CSSProperties} onClick={() => pick(s.ticker)}>
                  <i className={s.bias === "bull" ? "nhc-b-up" : s.bias === "bear" ? "nhc-b-dn" : "nhc-b-flat"} aria-hidden="true" />
                  <b>
                    {s.ticker} {s.strike}
                    {s.side}
                  </b>
                  <span>{s.zero_dte ? "Today" : shortDay(s.expiry)}</span>
                  <span className={s.bias === "bull" ? "nhc-up" : s.bias === "bear" ? "nhc-dn" : ""}>{s.bias === "bull" ? "Bullish" : s.bias === "bear" ? "Bearish" : "No clear side"}</span>
                  <b>{money(s.premium)}</b>
                  <time>{etTime(s.at).replace(/:\d\d /, " ")}</time>
                </button>
              </li>
            ))}
          </ul>
          {scan && latest.length === 0 ? <p className="nhc-lead">No big trades yet this session.</p> : null}
        </section>

        <RunnerHunt />
      </div>
    </div>
  );
}
