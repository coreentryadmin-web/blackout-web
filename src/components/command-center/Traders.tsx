"use client";

import { useState } from "react";
import { TRADERS, type CommandChannel } from "@/lib/command-center/channels";
import { endDay, score } from "@/lib/command-center/day";
import type { Head } from "@/lib/command-center/snapshot";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { ago, contract, dayWord, etDay, pct, sign } from "./format";
import s from "./CommandCenter.module.css";

type Props = {
  trades: Trade[];
  heads: Record<string, Head>;
  day: string;
  now: number;
  who: string | null;
  stageId: string | null;
  muted: string[];
  isGone: (t: Trade) => boolean;
  onWho: (channel: string | null) => void;
  onMute: (channel: string) => void;
  onPick: (t: Trade) => void;
};

/** The traders, those with something going on first. A column on wide screens, a strip on small ones. */
export function Traders({ trades, heads, day, now, who, stageId, muted, isGone, onWho, onMute, onPick }: Props) {
  const [more, setMore] = useState(false);
  const at = (c: string) => Date.parse(heads[c]?.at ?? "") || 0;
  const running = (c: string) => trades.filter((t) => t.channel_id === c && t.status === "open" && !isGone(t));
  const all = [...TRADERS].sort((a, b) => at(b.id) - at(a.id));
  const busy = (c: CommandChannel) => running(c.id).length > 0 || (at(c.id) > 0 && etDay(at(c.id)) >= day) || trades.some((t) => t.channel_id === c.id && endDay(t) === day);
  const on = all.filter(busy);
  const quiet = all.filter((c) => !busy(c));
  const { ended } = score(trades, day);

  const item = (c: CommandChannel, small = false) => {
    const mine = trades.filter((t) => t.channel_id === c.id);
    const { won, lost } = score(mine, day);
    const open = running(c.id);
    const off = muted.includes(c.id);
    return (
      <li key={c.id} className={s.trader} data-on={who === c.id || undefined} data-small={small || undefined}>
        <button type="button" aria-pressed={who === c.id} onClick={() => onWho(who === c.id ? null : c.id)}>
          <Avatar name={c.trader!} of={c.id} size={small ? 32 : 50} />
          <span className={s.traderText}>
            <strong>{c.trader}</strong>
            {!small && won + lost > 0 && (
              <span>
                {won} won, {lost} lost
              </span>
            )}
            {!small && open.length > 0 ? (
              <span data-in>
                In {contract(open[0])}
                {open.length > 1 ? ` +${open.length - 1}` : ""}
              </span>
            ) : (
              (small || won + lost === 0) && <span>{heads[c.id] ? `Posted ${ago(heads[c.id].at, now)}` : "No posts"}</span>
            )}
          </span>
        </button>
        <button type="button" className={s.bell} aria-pressed={!off} aria-label={`Alerts from ${c.trader}`} title={off ? "Alerts are off" : "Alerts are on"} onClick={() => onMute(c.id)}>
          <svg viewBox="0 0 20 20" width="19" height="19" aria-hidden>
            <path d="M10 2.500a5 5 0 0 0-5 5c0 4.500-2 6-2 6h14s-2-1.500-2-6a5 5 0 0 0-5-5zM8.300 16.500a2 2 0 0 0 3.400 0" />
          </svg>
        </button>
      </li>
    );
  };

  return (
    <nav className={s.traders} aria-label="Traders">
      <ul>
        {on.map((c) => item(c))}
        {quiet.length > 0 && (
          <li className={s.quiet}>
            <button type="button" aria-expanded={more} onClick={() => setMore(!more)}>
              <span>{quiet.length} quiet</span>
              <span>{more ? "Hide" : "Show"}</span>
            </button>
          </li>
        )}
        {more && quiet.map((c) => item(c, true))}
      </ul>
      {ended.length > 0 && (
        <section className={s.ended} aria-label="Finished trades">
          <h2>Finished {dayWord(day, now)}</h2>
          {ended.map((t) => (
            <button key={t.id} type="button" aria-pressed={t.id === stageId} onClick={() => onPick(t)}>
              <Avatar name={t.trader} of={t.channel_id} size={28} />
              <strong>{contract(t)}</strong>
              <strong data-sign={sign(t.pct ?? (t.outcome === "win" ? 1 : t.outcome === "loss" ? -1 : null))}>{t.pct != null ? pct(t.pct) : t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result"}</strong>
            </button>
          ))}
        </section>
      )}
    </nav>
  );
}
