"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COMMAND_CHANNELS, TRADERS, findCommandChannel } from "@/lib/command-center/channels";
import { CLOSE_MIN, OPEN_MIN, etMinutes } from "@/lib/command-center/bars";
import { lastSale, type Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { ChatColumn, TradeRoom } from "./ChatColumn";
import { Stage } from "./Stage";
import { OpenRow, ResultRow } from "./TradeCard";
import { ago, change, contract, etTime, today } from "./format";
import { PhoneAlerts } from "./PhoneAlerts";
import { useFeed, useNow, useStored, useTaps } from "./useFeed";
import s from "./CommandCenter.module.css";

const id = (name: string) => COMMAND_CHANNELS.find((c) => c.name === name)!.id;
const MAX_COLUMNS = 5;
const isColumns = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_COLUMNS && new Set(v).size === v.length && v.every((x) => typeof x === "string" && findCommandChannel(x) != null);
const isSeen = (v: unknown): v is Record<string, string> => v != null && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
const isMuted = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isFlag = (v: unknown): v is boolean => typeof v === "boolean";

/** Two short notes, rising for a buy and falling for a sale, drawn in code so there is no file to load at the wrong moment. */
function chime(ctx: AudioContext, sale = false) {
  (sale ? [880, 587] : [660, 990]).forEach((f, i) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const t = ctx.currentTime + i * 0.13;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.34);
  });
}

function session(now: number): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
  const m = etMinutes(now);
  if (/Sat|Sun/.test(day)) return "Weekend";
  if (m < OPEN_MIN) return "Before the open";
  if (m >= CLOSE_MIN) return "After the close";
  const left = CLOSE_MIN - m;
  return `${left >= 60 ? `${Math.floor(left / 60)}h ` : ""}${left % 60}m to the close`;
}

/** Down this much, a trade is folded away: it is still open, but nobody is watching it. */
const GONE = -75;
const WIDE = "(min-width: 1800px)";

/** Drawn in the browser only: the layout depends on the screen's width, saved choices and the clock. */
export function CommandCenterClient() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? <Deck /> : <div className={s.root} aria-busy="true" />;
}

function Deck() {
  const [columns, setColumns, ready] = useStored<string[]>(
    "command-center:chats",
    () => [id("market-talk"), id("trade-monkey")].slice(0, window.innerWidth >= 2500 ? 2 : 1),
    isColumns
  );
  const [seen, setSeen] = useStored<Record<string, string>>("command-center:seen", () => ({}), isSeen);
  const [muted, setMuted] = useStored<string[]>("command-center:muted", () => [], isMuted);
  const [sound, setSound] = useStored<boolean>("command-center:sound", () => false, isFlag);
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  const [room, setRoom] = useState<"trade" | "chat">("trade");
  const [who, setWho] = useState<string | null>(null);
  // A notification links straight to its trade.
  const [picked, setPicked] = useState<string | null>(() => new URLSearchParams(window.location.search).get("trade"));
  const [showGone, setShowGone] = useState(false);
  const [tab, setTab] = useState<"alerts" | "chat">("alerts");
  const [target, setTarget] = useState<{ channel: string; id: string } | null>(null);
  const [arrived, setArrived] = useState<{ trade: Trade; what: string } | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const { feed, failed, reload } = useFeed(columns, focus);
  const now = useNow(15_000);
  const taps = useTaps(feed);
  const audio = useRef<AudioContext | null>(null);
  const board = useRef<HTMLElement>(null);

  useEffect(() => {
    const m = window.matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);

  const trades = useMemo(() => feed?.trades ?? [], [feed?.trades]);
  const top = () => board.current?.scrollTo({ top: 0 });

  // Everything already there on the first load is not news.
  const known = useRef<Map<string, string> | null>(null);
  const isIn = taps.is;
  useEffect(() => {
    if (!feed) return;
    const before = known.current;
    known.current = new Map(trades.map((t) => [t.id, lastSale(t)?.at ?? ""]));
    if (!before) return;
    const recent = (at: string) => Date.now() - Date.parse(at) < 15 * 60_000;
    const follows = (t: Trade) => !muted.includes(t.channel_id);
    const mine = (t: Trade) => isIn("in", t.id) && !isIn("out", t.id);
    // Getting out concerns everyone who follows the trader or is in the trade; selling a part only those who are in.
    const sale = trades.find((t) => {
      const at = lastSale(t)?.at;
      return at && at !== before.get(t.id) && recent(at) && t.status !== "silent" && (mine(t) || (t.status === "closed" && follows(t)));
    });
    const buy = trades.find((t) => !before.has(t.id) && follows(t) && t.status === "open" && recent(t.openedAt));
    const fresh = sale ?? buy;
    if (!fresh) return;
    if (sound && audio.current) chime(audio.current, !!sale);
    setArrived({ trade: fresh, what: !sale ? "just alerted" : lastSale(sale)!.kind === "expired" ? "just closed out" : sale.status === "closed" ? "just sold" : "just sold some" });
    // It takes over the page, unless that would pull a half-written message out from under someone.
    const el = document.activeElement;
    if (!(el instanceof HTMLTextAreaElement && el.value.trim())) {
      setWho(null);
      setPicked(fresh.id);
      top();
    }
  }, [feed, trades, sound, muted, isIn]);
  useEffect(() => {
    if (!arrived) return;
    const title = document.title;
    document.title = `${arrived.trade.trader} ${arrived.what} ${contract(arrived.trade)}`;
    const t = setTimeout(() => setArrived(null), 30_000);
    return () => {
      clearTimeout(t);
      document.title = title;
    };
  }, [arrived]);
  // Browsers only allow sound after a click, so a remembered "on" starts with the first one.
  useEffect(() => {
    if (!sound) return;
    const unlock = () => {
      audio.current ??= new AudioContext();
      void audio.current.resume();
    };
    document.addEventListener("pointerdown", unlock, { once: true });
    return () => document.removeEventListener("pointerdown", unlock);
  }, [sound]);

  // A channel on screen counts as read.
  useEffect(() => {
    if (!feed || !ready) return;
    const next = Object.fromEntries(columns.flatMap((c) => (feed.heads[c] && seen[c] !== feed.heads[c].id ? [[c, feed.heads[c].id]] : [])));
    if (Object.keys(next).length) setSeen((p) => ({ ...p, ...next }));
  }, [feed, columns, seen, setSeen, ready]);

  const shown = who ? trades.filter((t) => t.channel_id === who) : trades;
  const open = shown.filter((t) => t.status === "open").sort((a, b) => Date.parse(b.openedAt) - Date.parse(a.openedAt));
  const isGone = (t: Trade) => (change(t, feed?.marks[t.id]) ?? 0) <= GONE;
  const running = open.filter((t) => !isGone(t));
  const gone = open.filter(isGone);
  const done = shown.filter((t) => t.status !== "open");
  const trader = who ? findCommandChannel(who) : null;
  const scored = done.filter((t) => t.pct != null || t.outcome != null);
  const stage = shown.find((t) => t.id === picked) ?? running.find((t) => feed?.marks[t.id] || now - Date.parse(t.openedAt) < 20 * 60_000) ?? running[0] ?? open[0] ?? done[0] ?? null;
  const stageId = stage?.id ?? null;
  useEffect(() => setFocus(stageId), [stageId]);

  const strip = useMemo(() => {
    const at = (c: string) => Date.parse(feed?.heads[c]?.at ?? "") || 0;
    return [...TRADERS].sort((a, b) => at(b.id) - at(a.id));
  }, [feed?.heads]);

  const pick = (t: Trade) => {
    setPicked(t.id);
    setRoom("trade");
    top();
  };
  const show = useCallback(
    (channel: string) => {
      setColumns((p) => (window.matchMedia(WIDE).matches ? (p.includes(channel) ? p : [...p.slice(0, -1), channel]) : [channel, ...p.filter((x) => x !== channel)].slice(0, p.length)));
      setRoom("chat");
      setTab("chat");
    },
    [setColumns]
  );
  const late = feed != null && now - Date.parse(feed.at) > 90_000;
  const next = COMMAND_CHANNELS.find((c) => !columns.includes(c.id) && c.group !== "alerts");
  const row = (t: Trade) => ({ trade: t, mark: feed?.marks[t.id], now, on: t.id === stageId, onPick: () => pick(t) });
  const shownColumns = wide ? columns : columns.slice(0, 1);

  return (
    <div className={s.root} data-tab={tab}>
      <header className={s.bar}>
        <h1>Command Center</h1>
        <p className={s.clock}>
          <strong>{etTime(now)} ET</strong> {session(now)}
        </p>
        {(failed || late) && feed && <p className={s.late}>{failed ? "Connection lost." : "Updates have stopped."} Last updated {etTime(feed.at)}.</p>}
        <span className={s.gap} />
        <PhoneAlerts muted={muted} />
        <button
          type="button"
          className={s.sound}
          aria-pressed={sound}
          onClick={() => {
            audio.current ??= new AudioContext();
            void audio.current.resume();
            if (!sound) chime(audio.current);
            setSound(!sound);
          }}
        >
          Alert sound {sound ? "on" : "off"}
        </button>
      </header>

      <nav className={s.strip} aria-label="Traders">
        <button type="button" className={s.stripAll} aria-pressed={who == null} onClick={() => { setWho(null); setPicked(null); top(); }}>
          All traders
        </button>
        {strip.map((c) => {
          const mine = trades.filter((t) => t.channel_id === c.id);
          const n = mine.filter((t) => t.status === "open").length;
          const { won, lost } = today(mine, now);
          const head = feed?.heads[c.id];
          const off = muted.includes(c.id);
          return (
            <div key={c.id} className={s.stripItem} data-on={who === c.id || undefined}>
              <button type="button" aria-pressed={who === c.id} onClick={() => { setWho(c.id); setPicked(null); top(); }}>
                <Avatar name={c.trader!} />
                <span className={s.stripText}>
                  <strong>{c.trader}</strong>
                  <span>{won + lost ? `${won} won, ${lost} lost today` : n ? `${n} open` : head ? `Last post ${ago(head.at, now)}` : "No posts"}</span>
                </span>
              </button>
              <button
                type="button"
                className={s.bell}
                aria-pressed={!off}
                aria-label={`Alerts from ${c.trader}`}
                title={off ? "Alerts are off" : "Alerts are on"}
                onClick={() => setMuted((p) => (off ? p.filter((x) => x !== c.id) : [...p, c.id]))}
              >
                <svg viewBox="0 0 20 20" width="19" height="19" aria-hidden>
                  <path d="M10 2.5a5 5 0 0 0-5 5c0 4.500-2 6-2 6h14s-2-1.500-2-6a5 5 0 0 0-5-5zM8.300 16.500a2 2 0 0 0 3.400 0" />
                </svg>
              </button>
            </div>
          );
        })}
      </nav>

      <div className={s.tabs}>
        <button type="button" aria-pressed={tab === "alerts"} onClick={() => setTab("alerts")}>
          Alerts{running.length ? ` (${running.length})` : ""}
        </button>
        <button type="button" aria-pressed={tab === "chat"} onClick={() => setTab("chat")}>
          Chat
        </button>
      </div>

      <section className={s.board} ref={board} aria-label="Trades">
        {arrived && arrived.trade.id !== stageId && (
          <button type="button" className={s.arrived} onClick={() => { setWho(null); pick(arrived.trade); setArrived(null); }}>
            <strong>{arrived.trade.trader}</strong> {arrived.what} {contract(arrived.trade)}
          </button>
        )}
        {stage && <Stage trade={stage} mark={feed?.marks[stage.id]} now={now} taps={taps} onSeePost={() => { show(stage.channel_id); setTarget({ channel: stage.channel_id, id: stage.id }); }} />}
        {!feed && <p className={s.empty}>{failed ? "Alerts couldn't load. Trying again." : "Loading alerts"}</p>}
        {feed && !stage && trader && <p className={s.empty}>No trades written out in the last 45 days. {trader.trader}&apos;s posts are in the chat.</p>}

        <div className={s.lists}>
          {feed && (
            <div className={s.boardHead}>
              <h2>{trader ? `${trader.trader}'s open trades` : "Still running"}</h2>
              {running.length > 0 && <span className={s.count}>{running.length}</span>}
            </div>
          )}
          {feed && running.length === 0 && <p className={s.empty}>{gone.length ? "Everything still open is nearly worthless." : "Nothing is open right now."} New alerts show up here within seconds.</p>}
          <div className={s.rows}>{running.map((t) => <OpenRow key={t.id} {...row(t)} />)}</div>
          {gone.length > 0 && (
            <>
              <button type="button" className={s.gone} aria-expanded={showGone} onClick={() => setShowGone(!showGone)}>
                <span>
                  {gone.length} open {gone.length === 1 ? "trade" : "trades"} down 75% or more
                </span>
                <span>{showGone ? "Hide" : "Show"}</span>
              </button>
              {showGone && <div className={s.rows}>{gone.map((t) => <OpenRow key={t.id} {...row(t)} />)}</div>}
            </>
          )}
          {done.length > 0 && (
            <>
              <div className={s.boardHead} data-second>
                <h2>Finished</h2>
                {trader && scored.length > 0 && (
                  <p>
                    {scored.filter((t) => (t.pct != null ? t.pct > 0 : t.outcome === "win")).length} of {scored.length} made money in the last 45 days
                  </p>
                )}
              </div>
              <div className={s.results}>{done.map((t) => <ResultRow key={t.id} {...row(t)} />)}</div>
            </>
          )}
        </div>
      </section>

      <div className={s.deck} data-room={wide ? "both" : room}>
        {!wide && stage && (
          <div className={s.roomTabs}>
            <button type="button" aria-pressed={room === "trade"} onClick={() => setRoom("trade")}>
              {contract(stage)}
            </button>
            <button type="button" aria-pressed={room === "chat"} onClick={() => setRoom("chat")}>
              {findCommandChannel(columns[0])?.name}
            </button>
          </div>
        )}
        {stage && (wide || room === "trade") && <TradeRoom trade={stage} trades={trades} taps={taps} messages={feed?.about?.id === stage.id ? feed.about.messages : undefined} failed={failed} now={now} onSent={reload} />}
        {(wide || room === "chat" || !stage) &&
          shownColumns.map((c, i) => (
            <ChatColumn
              key={c}
              channelId={c}
              taken={columns}
              messages={feed?.messages[c]}
              failed={failed}
              now={now}
              target={target?.channel === c ? target : null}
              trades={trades}
              taps={taps}
              onChange={(to) => setColumns((p) => p.map((x, j) => (j === i ? to : x)))}
              onClose={wide && columns.length > 1 ? () => setColumns((p) => p.filter((x) => x !== c)) : undefined}
              onSent={reload}
            />
          ))}
        {wide && columns.length < MAX_COLUMNS && next && (
          <button type="button" className={s.add} onClick={() => setColumns((p) => [...p, next.id])} aria-label="Add another chat">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
              <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
