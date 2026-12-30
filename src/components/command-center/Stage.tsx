"use client";

import { useEffect, useMemo, useState } from "react";
import type { ChartBar } from "@/lib/command-center/bars";
import { findCommandChannel } from "@/lib/command-center/channels";
import type { Mark } from "@/lib/command-center/marks";
import { tradeOcc } from "@/lib/command-center/occ";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { useNow, type TapState } from "./useFeed";
import { VERB, ago, brief, change, contract, etDay, etTime, expiryLabel, gain, money, pct, sign } from "./format";
import s from "./CommandCenter.module.css";

/** How long a new alert stays lit up. */
const LANDING_MS = 90_000;
const seconds = (ms: number) => (ms < 2_000 ? "just now" : ms < 60_000 ? `${Math.floor(ms / 1000)} seconds ago` : "1 minute ago");

type Props = { trade: Trade; mark?: Mark; now: number; taps: TapState; onSeePost: () => void };

/** The trade in focus, large. */
export function Stage({ trade: t, mark, now: slow, taps, onSeePost }: Props) {
  const live = t.status === "open";
  const young = live && slow - Date.parse(t.openedAt) < 10 * 60_000;
  const now = Math.max(slow, useNow(young ? 1_000 : 60_000));
  const age = Math.max(0, now - Date.parse(t.openedAt));
  const landing = live && age < LANDING_MS;
  const c = live ? change(t, mark) : t.pct;
  const word = live ? (t.entry != null ? money(t.entry) : "New") : t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
  const exp = expiryLabel(t.expiry, now);
  const expText = !exp ? null : exp === "0DTE" ? (live ? "Expires today" : "Expired today") : `${t.expiry! < etDay(now) ? "Expired" : "Expires"} ${exp}`;
  const inIt = taps.is("in", t.id);
  const members = taps.count("in", t.id);
  return (
    <section className={s.stage} aria-label="Trade in focus" data-new={young || undefined} data-landing={landing || undefined}>
      <div className={s.stageHead}>
        <div className={s.stageLeft}>
          <p className={s.stageWho}>
            <Avatar name={t.trader} />
            <strong>{t.trader}</strong>
            <span data-new={young || undefined}>{landing ? `New alert, ${seconds(age)}` : live ? `${young ? "New, " : ""}${ago(t.openedAt, now)}` : `Finished ${brief(t.updatedAt, now)}`}</span>
          </p>
          <h2 className={s.stageName}>{contract(t)}</h2>
          <p className={s.stageNote}>{[expText, t.note].filter(Boolean).join(". ")}</p>
        </div>
        <div className={s.stageRight}>
          <p className={s.stagePct} data-sign={sign(c)} data-word={(!live && c == null) || undefined}>
            {c != null ? pct(c) : word}
          </p>
          <p className={s.stageNote}>
            {live && c == null && t.entry != null ? (t.qty ? `Entry price, ${t.qty} contracts` : "Entry price") : t.entry != null ? `${t.qty ? `${t.qty} at ` : "In at "}${money(t.entry)}` : "Entry not posted"}
            {live && mark && t.entry && mark.high > t.entry ? `, high ${pct(gain(mark.high, t.entry))}` : ""}
          </p>
          <div className={s.join}>
            {live && (
              <button type="button" aria-pressed={inIt} onClick={() => void taps.toggle("in", t.id)}>
                {inIt ? "You're in" : "I'm in"}
              </button>
            )}
            {members > 0 && (
              <span>
                {members} {members === 1 ? "member" : "members"} in this trade
              </span>
            )}
          </div>
        </div>
      </div>
      <PriceChart key={t.id} trade={t} now={now} />
      <div className={s.steps}>
        <ol>
          {t.steps
            .filter((x) => x.kind !== "update")
            .slice(-8)
            .map((x, i) => (
              <li key={i}>
                <time dateTime={x.at}>{etDay(x.at) === etDay(now) ? etTime(x.at) : `${brief(x.at, now)}, ${etTime(x.at)}`}</time> {VERB[x.kind]}
                {x.qty ? ` ${x.qty}` : ""}
                {x.price != null ? ` at ${money(x.price)}` : ""}
                {x.peak != null ? `, high was ${money(x.peak)}` : ""}
                {x.pct != null && (x.kind === "trim" || x.kind === "close") && <strong data-sign={sign(x.pct)}> {pct(x.pct)}</strong>}
              </li>
            ))}
        </ol>
        <button type="button" className={s.link} onClick={onSeePost}>
          See the post in {findCommandChannel(t.channel_id)?.name}
        </button>
      </div>
    </section>
  );
}

type Tag = { word: string; price: number; top: number; kind: "now" | "entry" | "target" };
const GAP = 9;

/** Labels keep their order but never sit on top of each other. Tops are percentages of the height. */
export function spread(tags: Tag[]): Tag[] {
  const out = [...tags].sort((a, b) => a.top - b.top).map((t) => ({ ...t }));
  for (let i = 1; i < out.length; i++) out[i].top = Math.max(out[i].top, out[i - 1].top + GAP);
  const over = (out.at(-1)?.top ?? 0) - 97;
  if (over > 0) {
    out[out.length - 1].top -= over;
    for (let i = out.length - 2; i >= 0; i--) out[i].top = Math.min(out[i].top, out[i + 1].top - GAP);
  }
  return out;
}

function PriceChart({ trade: t, now }: { trade: Trade; now: number }) {
  const occ = tradeOcc(t);
  const live = t.status === "open";
  const from = etDay(t.openedAt);
  const lastDay = live ? etDay(now) : etDay(t.updatedAt);
  const to = t.expiry && t.expiry < lastDay ? t.expiry : lastDay;
  const [bars, setBars] = useState<ChartBar[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!occ) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch(`/api/command-center/chart?occ=${encodeURIComponent(occ)}&from=${from}&to=${to}`);
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { bars: ChartBar[] };
        if (alive) {
          setBars(j.bars);
          setFailed(false);
        }
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const timer = live ? setInterval(load, 60_000) : null;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [occ, from, to, live]);

  const view = useMemo(() => {
    // From the alert until the trader got out (or the latest price).
    const until = t.status === "closed" ? Date.parse(t.updatedAt) : Infinity;
    const since = (bars ?? []).filter((b) => b.t + 300_000 > Date.parse(t.openedAt) && b.t <= until);
    if (since.length < 2) return null;
    const last = since[since.length - 1];
    // The candle the alert came in also holds prices from before it, so its extremes prove nothing.
    const after = since.filter((b) => b.t >= Date.parse(t.openedAt));
    const top = Math.max(t.entry ?? 0, since[0].c, ...after.map((b) => b.h));
    const low = Math.min(t.entry ?? Infinity, since[0].c, ...after.map((b) => b.l));
    const targets = t.targets.filter((v) => !t.entry || v > t.entry);
    // Only the next target is on the chart, and only once it is near: a far one flattens the price line.
    const next = targets.findIndex((v) => v > top);
    const shown = next >= 0 && targets[next] - low <= (top - low) * 2.5 ? targets[next] : null;
    const hi = Math.max(top, shown ?? 0);
    const y = (v: number) => 7 + ((hi - v) / (hi - low || 1)) * 86;
    // Start at the trader's own entry, then each candle's close.
    const lead = t.entry ? [t.entry] : [];
    const n = lead.length + since.length - 1;
    const x = (i: number) => (i / n) * 1000;
    const path = (v: number[]) => v.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${(y(Math.min(hi, Math.max(low, p))) * 3).toFixed(1)}`).join("");
    const highs = [...lead, ...since.map((b, i) => (i ? b.h : b.c))];
    const lows = [...lead, ...since.map((b, i) => (i ? b.l : b.c))];
    const back = lows
      .map((p, i) => `L${x(i).toFixed(1)} ${(y(Math.min(hi, Math.max(low, p))) * 3).toFixed(1)}`)
      .reverse()
      .join("");
    const tags: Tag[] = [
      ...(shown != null ? [{ word: `Target ${next + 1}`, price: shown, top: y(shown), kind: "target" as const }] : []),
      ...(t.entry ? [{ word: "Entry", price: t.entry, top: y(t.entry), kind: "entry" as const }] : []),
      { word: live ? "Last" : "End", price: last.c, top: y(last.c), kind: "now" },
    ];
    const dots = t.steps
      .filter((s2) => (s2.kind === "trim" || s2.kind === "close" || s2.kind === "add") && s2.price != null)
      .map((s2) => {
        const at = Date.parse(s2.at);
        const i = since.findIndex((b) => at < b.t + 300_000);
        return { left: x((i < 0 ? since.length - 1 : i) + lead.length) / 10, top: y(Math.min(hi, Math.max(low, s2.price!))), buy: s2.kind === "add", title: `${VERB[s2.kind]} at ${money(s2.price!)}` };
      });
    return {
      line: path([...lead, ...since.map((b) => b.c)]),
      band: `${path(highs)}${back}Z`,
      dots,
      tags: spread(tags),
      entry: t.entry ? y(t.entry) * 3 : null,
      target: shown != null ? y(shown) * 3 : null,
      now: y(last.c),
      start: since[0].t,
      end: Math.min(last.t + 300_000, Date.now()),
      low,
      top,
    };
  }, [bars, t, live]);
  // Targets are hit by what the contract traded at, or when the trader says they sold there.
  const best = Math.max(view?.top ?? 0, ...t.steps.flatMap((x) => (x.kind !== "open" && x.price != null ? [x.price] : [])));

  if (!view)
    return (
      <>
        <div className={s.chartEmpty}>
          {!occ
            ? "The post didn't give an expiry, so this contract can't be charted."
            : failed
              ? "The chart couldn't load. Trying again soon."
              : bars
                ? "Prices run about 15 minutes behind, so the chart starts a little after the alert."
                : "Loading chart"}
        </div>
        <Targets trade={t} best={best} />
      </>
    );
  const label = (ms: number) => (etDay(ms) === etDay(now) ? etTime(ms) : `${brief(new Date(ms).toISOString(), now)}, ${etTime(ms)}`);
  return (
    <>
      <div className={s.chartWrap}>
        <div className={s.plot}>
          <svg viewBox="0 0 1000 300" preserveAspectRatio="none" role="img" aria-label={`Price of ${contract(t)} since the alert, from ${money(view.low)} to ${money(view.top)}`}>
            <path d={view.band} className={s.fill} />
            {view.target != null && <path d={`M0 ${view.target}H1000`} className={s.targetLine} />}
            {view.entry != null && <path d={`M0 ${view.entry}H1000`} className={s.entryLine} />}
            <path d={view.line} className={s.priceLine} />
          </svg>
          {view.dots.map((d, i) => (
            <span key={i} className={s.dot} data-buy={d.buy || undefined} style={{ left: `${d.left}%`, top: `${d.top}%` }} title={d.title} />
          ))}
          <span className={s.head} data-live={live || undefined} style={{ top: `${view.now}%` }} aria-hidden />
        </div>
        <ul className={s.tags}>
          {view.tags.map((g) => (
            <li key={g.word} data-kind={g.kind} style={{ top: `${g.top}%` }}>
              <span>{g.word}</span>
              <span>{money(Math.round(g.price * 1000) / 1000)}</span>
            </li>
          ))}
        </ul>
        <div className={s.axis}>
          <span>{label(view.start)}</span>
          <span>{live ? `Last price ${label(view.end)}, about 15 minutes behind` : label(view.end)}</span>
        </div>
      </div>
      <Targets trade={t} best={best} />
    </>
  );
}

/** The trader's targets as a bar that fills up. */
function Targets({ trade: t, best }: { trade: Trade; best: number }) {
  const targets = t.targets.filter((v) => !t.entry || v > t.entry);
  if (!targets.length) return null;
  return (
    <ol className={s.ladder} aria-label="Targets" style={{ gridTemplateColumns: `repeat(${targets.length}, minmax(0, 1fr))` }}>
      {targets.map((v) => (
        <li key={v} data-hit={best >= v || undefined}>
          {money(v)}
          {best >= v ? " hit" : t.entry ? <small> {pct(gain(v, t.entry))}</small> : null}
        </li>
      ))}
    </ol>
  );
}
