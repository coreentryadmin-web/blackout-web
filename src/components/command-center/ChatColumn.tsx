"use client";

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { AboutMessage } from "@/lib/command-center/about";
import { COMMAND_CHANNELS, canSendTo, findCommandChannel, type ChannelGroup } from "@/lib/command-center/channels";
import type { CommandMessage } from "@/lib/command-center/messages";
import { endDay, score } from "@/lib/command-center/day";
import type { TradeEvent } from "@/lib/command-center/parse-alert";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { Composer } from "./Composer";
import { VERB, contract, dayTitle, etDay, etTime, expiryLabel, money, pct, sign } from "./format";
import type { TapState } from "./useFeed";
import s from "./CommandCenter.module.css";

const GROUPS: { key: ChannelGroup; title: string }[] = [
  { key: "everyone", title: "Everyone" },
  { key: "vip", title: "VIP traders" },
  { key: "alerts", title: "Alerts" },
];

type ThreadProps = {
  label: string;
  messages: (CommandMessage & { channelId?: string })[] | undefined;
  channelId: string;
  failed: boolean;
  now: number;
  empty: string;
  /** A message to scroll to. A new object each time, so asking twice works. */
  target?: { id: string } | null;
  trades: Trade[];
  taps: TapState;
  /** Whether answers can be written here. */
  canReply: boolean;
  children: (at: { toBottom: () => void; quote: Quote | null; clearQuote: () => void }) => ReactNode;
};
type Quote = { author: string; text: string };

/** The scrolling part of any chat. `children` is what sits under it. */
function Thread({ label, messages, channelId, failed, now, empty, target, trades, taps, canReply, children }: ThreadProps) {
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [below, setBelow] = useState(false);
  const [found, setFound] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const lastId = messages?.at(-1)?.id;
  const loaded = messages != null;

  const toBottom = () => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
    atBottom.current = true;
    setBelow(false);
  };
  // Follow new messages only while the reader is at the bottom; otherwise say they are there.
  useLayoutEffect(() => {
    if (atBottom.current) toBottom();
    else setBelow(true);
  }, [lastId]);

  // The box below grows when answering; keep the message being answered in view.
  useLayoutEffect(() => {
    if (quote && atBottom.current) toBottom();
  }, [quote]);

  useEffect(() => {
    if (!target || !loaded) return;
    const el = list.current?.querySelector(`[data-id="${CSS.escape(target.id)}"]`);
    if (!el) return;
    atBottom.current = false;
    el.scrollIntoView({ block: "center" });
    setFound(target.id);
    const t = setTimeout(() => setFound(null), 3_000);
    return () => clearTimeout(t);
  }, [target, loaded]);

  return (
    <>
      <div
        className={s.messages}
        ref={list}
        tabIndex={0}
        role="log"
        aria-label={label}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (atBottom.current) setBelow(false);
        }}
      >
        <div className={s.spacer} aria-hidden />
        {!messages && <p className={s.empty}>{failed ? "Messages couldn't load. Trying again." : "Loading messages"}</p>}
        {messages?.length === 0 && <p className={s.empty}>{empty}</p>}
        {messages?.map((m, i) => {
          const prev = messages[i - 1];
          const newDay = !prev || etDay(prev.at) !== etDay(m.at);
          const joined = !newDay && !m.re && prev.author === m.author && prev.channelId === m.channelId && Date.parse(m.at) - Date.parse(prev.at) < 5 * 60_000;
          return (
            <Fragment key={m.id}>
              {newDay && <h3 className={s.day}>{dayTitle(m.at, now)}</h3>}
              <article className={s.msg} data-id={m.id} data-joined={joined || undefined} data-found={found === m.id || undefined}>
                {joined ? <span /> : <Avatar name={m.author} of={m.who} size={36} />}
                <div>
                  {!joined && (
                    <div className={s.msgHead}>
                      <strong>{m.author}</strong>
                      <time dateTime={m.at}>{etTime(m.at)}</time>
                      {m.channelId && <span>in {findCommandChannel(m.channelId)?.name}</span>}
                    </div>
                  )}
                  {m.trades.length > 0 && <TradeChip events={m.trades} at={m.at} />}
                  {m.re && (
                    <blockquote className={s.quote}>
                      <strong>{m.re.author}</strong> {m.re.text || "a picture"}
                    </blockquote>
                  )}
                  {isRecap(m) ? (
                    <Recap message={m} channelId={m.channelId ?? channelId} trades={trades} />
                  ) : (
                    m.text && (
                      <p>
                        <Linked text={m.text} />
                      </p>
                    )
                  )}
                  {m.images.map((src) => (
                    <Picture key={src} src={src} author={m.author} href={discord(m.channelId ?? channelId, m.id)} onSize={() => atBottom.current && toBottom()} />
                  ))}
                  {m.files > 0 && (
                    <a href={discord(m.channelId ?? channelId, m.id)} target="_blank" rel="noopener noreferrer">
                      Open the file in Discord
                    </a>
                  )}
                  <Actions message={m} taps={taps} onReply={canReply ? () => setQuote({ author: m.author, text: m.text || m.trades.map(contract).join(", ") }) : undefined} />
                </div>
              </article>
            </Fragment>
          );
        })}
      </div>
      {below && (
        <button type="button" className={s.below} onClick={toBottom}>
          New messages
        </button>
      )}
      {children({ toBottom, quote, clearQuote: () => setQuote(null) })}
    </>
  );
}

const discord = (channel: string, message = "") => `https://discord.com/channels/1504001263795306587/${channel}${message && `/${message}`}`;

type ColumnProps = {
  channelId: string;
  taken: string[];
  messages: CommandMessage[] | undefined;
  failed: boolean;
  now: number;
  target: { id: string } | null;
  trades: Trade[];
  taps: TapState;
  onChange: (id: string) => void;
  onClose?: () => void;
  onSent: () => void;
};

export function ChatColumn({ channelId, taken, messages, failed, now, target, trades, taps, onChange, onClose, onSent }: ColumnProps) {
  const channel = findCommandChannel(channelId)!;
  return (
    <section className={s.column} aria-label={`${channel.name} chat`}>
      <header className={s.columnHead}>
        <label>
          <span className={s.sr}>Channel</span>
          <select value={channelId} onChange={(e) => onChange(e.target.value)}>
            {GROUPS.map((g) => (
              <optgroup key={g.key} label={g.title}>
                {COMMAND_CHANNELS.filter((c) => c.group === g.key).map((c) => (
                  <option key={c.id} value={c.id} disabled={c.id !== channelId && taken.includes(c.id)}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {onClose && (
          <button type="button" className={s.close} onClick={onClose} aria-label={`Close ${channel.name}`}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        )}
      </header>
      <Thread key={channel.id} label={`Messages in ${channel.name}`} messages={messages} channelId={channel.id} failed={failed} now={now} target={target} trades={trades} taps={taps} canReply={canSendTo(channel)} empty="No messages here yet.">
        {({ toBottom, quote, clearQuote }) =>
          canSendTo(channel) ? (
            <Composer key={channel.id} channel={channel} quote={quote} onQuoteDone={clearQuote} messages={messages} onSent={onSent} onSubmit={toBottom} />
          ) : (
            <a className={s.reply} href={discord(channel.id)} target="_blank" rel="noopener noreferrer">
              Post in Discord
            </a>
          )
        }
      </Thread>
    </section>
  );
}

const TALK = COMMAND_CHANNELS.find((c) => c.name === "market-talk")!;

/** Everything said about one trade, wherever it was said. What you write here goes to market-talk. */
type RoomProps = { trade: Trade; trades: Trade[]; taps: TapState; messages: AboutMessage[] | undefined; failed: boolean; now: number; onSent: () => void };

export function TradeRoom({ trade, trades, taps, messages, failed, now, onSent }: RoomProps) {
  return (
    <section className={s.column} aria-label={`Chat about ${contract(trade)}`}>
      <header className={s.columnHead}>
        <h2>About {contract(trade)}</h2>
      </header>
      <Thread key={trade.id} label={`Messages about ${trade.ticker}`} messages={messages} channelId={TALK.id} failed={failed} now={now} trades={trades} taps={taps} canReply empty={`Nobody has mentioned ${trade.ticker} since this trade opened.`}>
        {({ toBottom, quote, clearQuote }) => <Composer key={trade.id} channel={TALK} quote={quote} onQuoteDone={clearQuote} about={contract(trade)} messages={messages} onSent={onSent} onSubmit={toBottom} />}
      </Thread>
    </section>
  );
}

/** Reactions from Discord, the site's own likes, and Reply. */
function Actions({ message: m, taps, onReply }: { message: CommandMessage; taps: TapState; onReply?: () => void }) {
  const likes = taps.count("like", m.id);
  const liked = taps.is("like", m.id);
  return (
    <div className={s.actions} data-quiet={(!likes && !liked && !m.reactions?.length) || undefined}>
      {m.reactions?.map((x) => (
        <span key={x.id ?? x.name} className={s.reaction} title={`:${x.name}: on Discord`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {x.id ? <img src={`https://cdn.discordapp.com/emojis/${x.id}.webp?size=32`} alt={x.name} width={16} height={16} /> : x.name} {x.count}
        </span>
      ))}
      <button type="button" aria-pressed={liked} aria-label={`Like, ${likes}`} onClick={() => void taps.toggle("like", m.id)}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
          <path d="M2 7h2.500v7H2zM4.500 7.500 7.500 2c1.200 0 1.800.9 1.600 2L8.700 6.300H13c.9 0 1.500.8 1.300 1.700l-1 4.800c-.1.700-.7 1.200-1.400 1.200H4.500" />
        </svg>
        {likes || ""}
      </button>
      {onReply && (
        <button type="button" onClick={onReply}>
          Reply
        </button>
      )}
    </div>
  );
}

const isRecap = (m: CommandMessage) => /\bdaily recap\b/i.test(m.text.slice(0, 80));

/**
 * A trader's end-of-day post as a card. The numbers are what the trades on this page ended at. Traders'
 * own recaps often list the best price a trade reached instead, so the original stays one click away.
 */
function Recap({ message: m, channelId, trades }: { message: CommandMessage; channelId: string; trades: Trade[] }) {
  const day = etDay(m.at);
  const mine = trades.filter((t) => t.channel_id === channelId && (t.status === "open" ? etDay(t.openedAt) : endDay(t)) === day);
  const { won, lost } = score(mine, day);
  if (!mine.length)
    return (
      <p>
        <Linked text={m.text} />
      </p>
    );
  return (
    <div className={s.recap}>
      <div>
        <strong>{findCommandChannel(channelId)?.trader}&apos;s day</strong>
        <strong>
          {won} won, {lost} lost
        </strong>
      </div>
      <ul>
        {mine.map((t) => {
          const out = t.steps.filter((x) => (x.kind === "trim" || x.kind === "close") && x.price != null).at(-1);
          const word = t.status === "open" ? "Still open" : t.pct != null ? pct(t.pct) : t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
          return (
            <li key={t.id}>
              <span>
                {contract(t)}{" "}
                <small>
                  {t.entry != null ? money(t.entry) : ""}
                  {out ? ` → ${money(out.price!)}` : ""}
                </small>
              </span>
              <strong data-sign={t.status === "open" ? undefined : sign(t.pct ?? (t.outcome === "win" ? 1 : t.outcome === "loss" ? -1 : null))}>{word}</strong>
            </li>
          );
        })}
      </ul>
      <details>
        <summary>Results by sale price. Show the original post</summary>
        <p>
          <Linked text={m.text} />
        </p>
      </details>
    </div>
  );
}

/** One post can hold a whole trade (bought, then closed): show where it stands. */
function TradeChip({ events, at }: { events: TradeEvent[]; at: string }) {
  const last = events[events.length - 1];
  const first = events[0];
  const over = last.kind === "close" || last.kind === "expired";
  const result = last.kind === "open" || last.kind === "add" ? null : last.pct;
  return (
    <div className={s.chip} data-over={over || undefined}>
      <span className={s.chipVerb}>{VERB[last.kind]}</span>
      <span className={s.chipName}>
        {contract(last)} <small>{expiryLabel(last.expiry, Date.parse(at))}</small>
      </span>
      <span className={s.chipPrice}>
        {events.length > 1 && first.price != null ? `${money(first.price)} → ` : ""}
        {last.price != null ? money(last.price) : ""}
        {(last.qty ?? first.qty) ? ` × ${last.qty ?? first.qty}` : ""}
      </span>
      {result != null && (
        <strong data-sign={result > 0 ? "up" : result < 0 ? "down" : undefined}>{pct(result)}</strong>
      )}
    </div>
  );
}

function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]+)/).map((part, i) => {
        if (i % 2 === 0) return part;
        let url: URL;
        try {
          url = new URL(part);
        } catch {
          return part;
        }
        return (
          <a key={i} href={url.href} target="_blank" rel="noopener noreferrer nofollow">
            {url.hostname.replace(/^www\./, "")}
            {url.pathname.length > 1 ? "/…" : ""}
          </a>
        );
      })}
    </>
  );
}

function Picture({ src, author, href, onSize }: { src: string; author: string; href: string; onSize: () => void }) {
  const [gone, setGone] = useState(false);
  return (
    <a className={s.picture} href={href} target="_blank" rel="noopener noreferrer">
      {gone ? (
        "Open the image in Discord"
      ) : (
        // Discord signs these links for a day; next/image would cache them past that.
        // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions
        <img src={src} alt={`Image posted by ${author}`} loading="lazy" referrerPolicy="no-referrer" onLoad={onSize} onError={() => setGone(true)} />
      )}
    </a>
  );
}
