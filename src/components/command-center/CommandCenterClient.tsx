"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommandCenterFeed } from "@/lib/command-center/feed";
import { COMMAND_CHANNELS, DEFAULT_CHANNEL_ID, canSendTo, findCommandChannel, type ChannelGroup } from "@/lib/command-center/channels";
import { Composer } from "./Composer";
import { AlertChart } from "./AlertChart";
import { alertDetail, contractLabel, etStamp, pctLabel } from "./format";
import s from "./CommandCenter.module.css";

const POLL_MS = 15_000;
const GROUPS: { key: ChannelGroup; title: string }[] = [
  { key: "alerts", title: "Alerts" },
  { key: "everyone", title: "Everyone" },
  { key: "vip", title: "VIP members" },
];
const TONES = ["#3b4a5c", "#5c3b2f", "#3f4f36", "#54405f", "#5a4a26"];
const tone = (n: string) => TONES[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
const initial = (n: string) => (n.match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();

export function CommandCenterClient() {
  const [channelId, setChannelId] = useState(DEFAULT_CHANNEL_ID);
  const [feed, setFeed] = useState<CommandCenterFeed | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [tab, setTab] = useState<"alerts" | "chat">("alerts");
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const reload = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.hidden) return;
      try {
        const r = await fetch(`/api/command-center?channel=${channelId}`);
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as CommandCenterFeed;
        if (alive) {
          setFeed(j);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    atBottom.current = true;
    reload.current = () => void load();
    void load();
    const t = setInterval(load, POLL_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener("visibilitychange", load);
    };
  }, [channelId]);

  const channel = findCommandChannel(channelId)!;
  const messages = feed?.channel.id === channelId ? feed.messages : null;
  const outgoing = feed?.channel.id === channelId ? feed.outgoing : [];
  const alerts = feed?.alerts ?? [];
  const sel = alerts.find((a) => a.id === picked) ?? alerts[0] ?? null;

  // Follow new messages only when the reader is already at the bottom.
  useLayoutEffect(() => {
    if (atBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages, tab]);

  return (
    <div className={s.root} data-tab={tab}>
      <div className={s.mobileTabs}>
        <button type="button" aria-pressed={tab === "alerts"} onClick={() => setTab("alerts")}>
          Alerts
        </button>
        <button type="button" aria-pressed={tab === "chat"} onClick={() => setTab("chat")}>
          Chat
        </button>
      </div>

      <section className={s.main} aria-label="Alerts">
        <div className={s.hero}>
          <div className={s.heroTop}>
            <h1>Command Center</h1>
            <span className={s.preview}>Admins only</span>
          </div>
          {sel ? (
            <>
              <div className={s.contract}>{contractLabel(sel)}</div>
              <div className={s.detail}>
                <span>{alertDetail(sel)}</span>
                {sel.pct != null && <strong>{pctLabel(sel.pct)}</strong>}
                <button type="button" onClick={() => { setChannelId(sel.channel_id); setTab("chat"); }}>
                  {sel.author ? `${sel.author} in ` : ""}
                  {findCommandChannel(sel.channel_id)?.name}
                </button>
                <span>{etStamp(sel.at)} ET</span>
              </div>
              <AlertChart alert={sel} />
            </>
          ) : (
            <p className={s.empty}>{failed ? "Alerts couldn't load. Trying again." : feed ? "No alerts in the last 30 days." : "Loading alerts"}</p>
          )}
        </div>

        {alerts.length > 0 && (
          <div className={s.alerts}>
            {alerts.map((a) => (
              <button key={a.id} type="button" className={s.alert} aria-pressed={a.id === sel?.id} onClick={() => setPicked(a.id)}>
                <span className={s.alertName}>{contractLabel(a)}</span>
                <span className={s.alertPct}>{a.pct != null ? pctLabel(a.pct) : ""}</span>
                <span className={s.alertSub}>{alertDetail(a)}</span>
                <span className={s.alertSub}>{a.author ?? findCommandChannel(a.channel_id)?.name}</span>
                <span className={s.alertTime}>{etStamp(a.at)}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className={s.chat} aria-label="Chat Center">
        <div className={s.chatHead}>
          <h2>Chat Center</h2>
          <label>
            <span className={s.sr}>Channel</span>
            <select value={channelId} onChange={(e) => setChannelId(e.target.value)}>
              {GROUPS.map((g) => (
                <optgroup key={g.key} label={g.title}>
                  {COMMAND_CHANNELS.filter((c) => c.group === g.key).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
        </div>
        {failed && feed && <p className={s.stale}>Connection lost. Showing the last messages received.</p>}
        <div
          className={s.messages}
          ref={list}
          tabIndex={0}
          role="log"
          aria-label={`Messages in ${channel.name}`}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
        >
          <div className={s.spacer} aria-hidden />
          {!messages && <p className={s.empty}>{failed ? "Messages couldn't load. Trying again." : "Loading messages"}</p>}
          {messages?.length === 0 && <p className={s.empty}>No messages saved from this channel yet.</p>}
          {messages?.map((m) => (
            <article key={m.id} className={s.msg}>
              <span className={s.avatar} style={{ background: m.bot ? "#c7a44a" : tone(m.author), color: m.bot ? "#0b0a07" : undefined }} aria-hidden>
                {initial(m.author)}
              </span>
              <div>
                <div className={s.msgHead}>
                  <strong>{m.author}</strong>
                  <time dateTime={m.at}>{etStamp(m.at)}</time>
                </div>
                {m.text && <p>{m.text}</p>}
                {m.images > 0 && (
                  <a href={m.url} target="_blank" rel="noopener noreferrer">
                    {m.images === 1 ? "View attachment in Discord" : `View ${m.images} attachments in Discord`}
                  </a>
                )}
              </div>
            </article>
          ))}
        </div>
        {canSendTo(channel) ? (
          <Composer
            key={channel.id}
            channel={channel}
            outgoing={outgoing}
            onQueued={() => {
              atBottom.current = true;
              // The worker posts within a couple of seconds, so look sooner than the usual poll.
              for (const ms of [0, 2_000, 4_000, 8_000]) setTimeout(() => reload.current(), ms);
            }}
          />
        ) : (
          <a className={s.reply} href={`https://discord.com/channels/1504001263795306587/${channel.id}`} target="_blank" rel="noopener noreferrer">
            Reply in Discord
          </a>
        )}
      </section>
    </div>
  );
}
