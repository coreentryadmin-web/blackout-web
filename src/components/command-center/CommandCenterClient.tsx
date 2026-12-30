"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { COMMAND_CHANNELS, TRADERS, findCommandChannel } from "@/lib/command-center/channels";
import { CLOSE_MIN, OPEN_MIN, etMinutes } from "@/lib/command-center/bars";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { ChatColumn } from "./ChatColumn";
import { OpenCard, ResultCard } from "./TradeCard";
import { ago, contract, etTime } from "./format";
import { useFeed, useNow, useStored } from "./useFeed";
import s from "./CommandCenter.module.css";

const id = (name: string) => COMMAND_CHANNELS.find((c) => c.name === name)!.id;
const MAX_COLUMNS = 5;
const isColumns = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= MAX_COLUMNS && new Set(v).size === v.length && v.every((x) => typeof x === "string" && findCommandChannel(x) != null);
const isSeen = (v: unknown): v is Record<string, string> => v != null && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
const isFlag = (v: unknown): v is boolean => typeof v === "boolean";

/** Two short rising notes, drawn in code so there is no file to load at the wrong moment. */
function chime(ctx: AudioContext) {
  [660, 990].forEach((f, i) => {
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

/** Drawn in the browser only: the layout depends on the screen's width, saved choices and the clock. */
export function CommandCenterClient() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return ready ? <Deck /> : <div className={s.root} aria-busy="true" />;
}

function Deck() {
  const [columns, setColumns, ready] = useStored<string[]>(
    "command-center:columns",
    () => {
      const w = window.innerWidth;
      return [id("market-talk"), id("trade-monkey"), id("swiftx")].slice(0, w >= 2500 ? 3 : w >= 1800 ? 2 : 1);
    },
    isColumns
  );
  const [seen, setSeen] = useStored<Record<string, string>>("command-center:seen", () => ({}), isSeen);
  const [sound, setSound] = useStored<boolean>("command-center:sound", () => false, isFlag);
  const [who, setWho] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [tab, setTab] = useState<"alerts" | "chat">("alerts");
  const [target, setTarget] = useState<{ channel: string; id: string } | null>(null);
  const [arrived, setArrived] = useState<Trade | null>(null);
  const { feed, failed, reload } = useFeed(columns);
  const now = useNow(15_000);
  const audio = useRef<AudioContext | null>(null);
  const board = useRef<HTMLElement>(null);

  // Everything already there on the first load is not news.
  const known = useRef<Set<string> | null>(null);
  const trades = useMemo(() => feed?.trades ?? [], [feed?.trades]);
  useEffect(() => {
    if (!feed) return;
    const before = known.current;
    known.current = new Set(trades.map((t) => t.id));
    if (!before) return;
    const fresh = trades.find((t) => !before.has(t.id) && t.status === "open" && Date.now() - Date.parse(t.openedAt) < 15 * 60_000);
    if (!fresh) return;
    setArrived(fresh);
    if (sound && audio.current) chime(audio.current);
  }, [feed, trades, sound]);
  useEffect(() => {
    if (!arrived) return;
    const title = document.title;
    document.title = `${arrived.trader}: ${contract(arrived)}`;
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
  const open = shown.filter((t) => t.status === "open");
  const done = shown.filter((t) => t.status !== "open");
  const trader = who ? findCommandChannel(who) : null;
  const scored = done.filter((t) => t.pct != null || t.outcome != null);

  const show = useCallback(
    (channel: string) => {
      setColumns((p) => (p.includes(channel) ? p : [...p.slice(0, -1), channel]));
      setTab("chat");
    },
    [setColumns]
  );
  const seePost = (t: Trade) => {
    show(t.channel_id);
    setTarget({ channel: t.channel_id, id: t.id });
  };
  const pick = (channel: string | null) => {
    setWho(channel);
    setOpenId(null);
    board.current?.scrollTo({ top: 0 });
    if (channel) setColumns((p) => (p.includes(channel) ? p : [...p.slice(0, -1), channel]));
  };
  const late = feed != null && now - Date.parse(feed.at) > 90_000;
  const next = COMMAND_CHANNELS.find((c) => !columns.includes(c.id) && c.group !== "alerts");

  const card = (t: Trade) => ({ trade: t, mark: feed?.marks[t.id], now, open: openId === t.id, onToggle: () => setOpenId((p) => (p === t.id ? null : t.id)), onSeePost: () => seePost(t) });

  return (
    <div className={s.root} data-tab={tab}>
      <header className={s.bar}>
        <h1>Command Center</h1>
        <p className={s.clock}>
          <strong>{etTime(now)} ET</strong> {session(now)}
        </p>
        {(failed || late) && feed && <p className={s.late}>{failed ? "Connection lost." : "Updates have stopped."} Last updated {etTime(feed.at)}.</p>}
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

      <div className={s.tabs}>
        <button type="button" aria-pressed={tab === "alerts"} onClick={() => setTab("alerts")}>
          Alerts{open.length ? ` (${open.length})` : ""}
        </button>
        <button type="button" aria-pressed={tab === "chat"} onClick={() => setTab("chat")}>
          Chat
        </button>
      </div>

      <nav className={s.rail} aria-label="Traders and channels">
        <button type="button" className={s.railAll} aria-pressed={who == null} onClick={() => pick(null)}>
          All traders
        </button>
        {TRADERS.map((c) => {
          const n = trades.filter((t) => t.channel_id === c.id && t.status === "open").length;
          const head = feed?.heads[c.id];
          return (
            <button key={c.id} type="button" className={s.railItem} aria-pressed={who === c.id} onClick={() => pick(c.id)}>
              <Avatar name={c.trader!} />
              <span className={s.railText}>
                <strong>{c.trader}</strong>
                <span>{n ? `${n} open` : head ? ago(head.at, now) : "No posts"}</span>
              </span>
              {head && seen[c.id] !== head.id && <span className={s.unread} role="img" aria-label="New posts" />}
            </button>
          );
        })}
        <h2>Chat</h2>
        {COMMAND_CHANNELS.filter((c) => !c.trader).map((c) => {
          const head = feed?.heads[c.id];
          return (
            <button key={c.id} type="button" className={s.railChat} data-on={columns.includes(c.id) || undefined} onClick={() => show(c.id)}>
              <span>{c.name}</span>
              {head && seen[c.id] !== head.id && <span className={s.unread} role="img" aria-label="New messages" />}
            </button>
          );
        })}
      </nav>

      <section className={s.board} ref={board} aria-label="Trades">
        {arrived && (
          <button type="button" className={s.arrived} onClick={() => { setWho(null); setOpenId(arrived.id); setArrived(null); board.current?.scrollTo({ top: 0 }); }}>
            <strong>{arrived.trader}</strong> just alerted {contract(arrived)}
          </button>
        )}
        <div className={s.boardHead}>
          <h2>{trader ? `${trader.trader}'s open trades` : "Open now"}</h2>
          {feed && <span className={s.count}>{open.length}</span>}
        </div>
        {!feed && <p className={s.empty}>{failed ? "Alerts couldn't load. Trying again." : "Loading alerts"}</p>}
        {feed && open.length === 0 && <p className={s.empty}>{trader ? `${trader.trader} has nothing open right now.` : "Nobody has a trade open right now."} New alerts show up here within seconds.</p>}
        {open.length > 0 && <div className={s.cards}>{open.map((t) => <OpenCard key={t.id} {...card(t)} />)}</div>}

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
            <div className={s.results}>{done.map((t) => <ResultCard key={t.id} {...card(t)} />)}</div>
          </>
        )}
        {feed && trader && shown.length === 0 && <p className={s.empty}>No trades written out in the last 45 days. {trader.trader}&apos;s posts are in the chat.</p>}
      </section>

      <div className={s.deck} style={{ ["--columns" as string]: columns.length }}>
        {columns.map((c, i) => (
          <ChatColumn
            key={c}
            channelId={c}
            taken={columns}
            messages={feed?.messages[c]}
            failed={failed}
            now={now}
            target={target?.channel === c ? target : null}
            onChange={(to) => setColumns((p) => p.map((x, j) => (j === i ? to : x)))}
            onClose={columns.length > 1 ? () => setColumns((p) => p.filter((x) => x !== c)) : undefined}
            onSent={reload}
          />
        ))}
        {columns.length < MAX_COLUMNS && next && (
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
