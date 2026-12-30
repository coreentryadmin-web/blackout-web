"use client";

import { useEffect, useMemo, useState } from "react";
import type { ChartBar } from "@/lib/command-center/bars";
import { findCommandChannel } from "@/lib/command-center/channels";
import type { Mark } from "@/lib/command-center/marks";
import { tradeOcc } from "@/lib/command-center/occ";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { VERB, ago, brief, change, contract, etDay, etTime, expiryLabel, gain, money, pct, sign } from "./format";
import s from "./CommandCenter.module.css";

/** The trade in focus, large. */
export function Stage({ trade: t, mark, now, onSeePost }: { trade: Trade; mark?: Mark; now: number; onSeePost: () => void }) {
  const live = t.status === "open";
  const fresh = live && now - Date.parse(t.openedAt) < 10 * 60_000;
  const c = live ? change(t, mark) : t.pct;
  const word = live ? "No price yet" : t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
  const exp = expiryLabel(t.expiry, now);
  const expText = !exp ? null : exp === "0DTE" ? (live ? "Expires today" : "Expired today") : `${t.expiry! < etDay(now) ? "Expired" : "Expires"} ${exp}`;
  return (
    <section className={s.stage} aria-label="Trade in focus" data-new={fresh || undefined}>
      <div className={s.stageHead}>
        <div className={s.stageLeft}>
          <p className={s.stageWho}>
            <Avatar name={t.trader} />
            <strong>{t.trader}</strong>
            <span data-new={fresh || undefined}>{live ? `${fresh ? "New, " : ""}${ago(t.openedAt, now)}` : `Finished ${brief(t.updatedAt, now)}`}</span>
          </p>
          <h2 className={s.stageName}>{contract(t)}</h2>
          <p className={s.stageNote}>{[expText, t.note].filter(Boolean).join(". ")}</p>
        </div>
        <div className={s.stageRight}>
          <p className={s.stagePct} data-sign={sign(c)} data-word={c == null || undefined}>
            {c != null ? pct(c) : word}
          </p>
          <p className={s.stageNote}>
            {t.entry != null ? `${t.qty ? `${t.qty} at ` : "In at "}${money(t.entry)}` : "Entry not posted"}
            {live && mark && t.entry && mark.high > t.entry ? `, high ${pct(gain(mark.high, t.entry))}` : ""}
          </p>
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
    const targets = t.targets.filter((v) => !t.entry || v > t.entry);
    const sales = t.steps.filter((x) => (x.kind === "trim" || x.kind === "close" || x.kind === "add") && x.price != null);
    const top = Math.max(...since.map((b) => b.h), t.entry ?? 0);
    // A far target would squash the price into a flat line: leave it out until the price gets near.
    const near = targets.filter((v) => v <= top * 2.2);
    const all = [top, ...near, ...since.map((b) => b.l), ...(t.entry ? [t.entry] : [])];
    const hi = Math.max(...all);
    const lo = Math.min(...all);
    const y = (v: number) => 6 + ((hi - v) / (hi - lo || 1)) * 88;
    // Start at the trader's own entry, then each candle's close.
    const pts = [...(t.entry ? [t.entry] : []), ...since.map((b) => b.c)];
    const x = (i: number) => (i / (pts.length - 1)) * 1000;
    const line = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${(y(v) * 3).toFixed(1)}`).join("");
    const tags: Tag[] = [
      ...near.map((v, i) => ({ word: `Target ${i + 1}${top >= v ? " hit" : ""}`, price: v, top: y(v), kind: "target" as const })),
      ...(t.entry ? [{ word: "Entry", price: t.entry, top: y(t.entry), kind: "entry" as const }] : []),
      { word: live ? "Now" : "End", price: last.c, top: y(last.c), kind: "now" },
    ];
    const dots = sales.map((x2) => {
      const at = Date.parse(x2.at);
      const i = since.findIndex((b) => at < b.t + 300_000);
      return { left: x((i < 0 ? since.length - 1 : i) + (t.entry ? 1 : 0)) / 10, top: y(Math.min(hi, Math.max(lo, x2.price!))), buy: x2.kind === "add", title: `${VERB[x2.kind]} at ${money(x2.price!)}` };
    });
    return { line, dots, tags: spread(tags), entry: t.entry ? y(t.entry) * 3 : null, targets: near.map((v) => y(v) * 3), now: y(last.c), start: since[0].t, end: Math.min(last.t + 300_000, Date.now()), lo, hi };
  }, [bars, t, live]);

  if (!view)
    return (
      <div className={s.chartEmpty}>
        {!occ ? "The post didn't give an expiry, so this contract can't be charted." : failed ? "The chart couldn't load. Trying again soon." : bars ? "No price for this contract yet. Prices run about 15 minutes behind." : "Loading chart"}
      </div>
    );
  const label = (ms: number) => (etDay(ms) === etDay(now) ? etTime(ms) : `${brief(new Date(ms).toISOString(), now)}, ${etTime(ms)}`);
  return (
    <div className={s.chartWrap}>
      <div className={s.plot}>
        <svg viewBox="0 0 1000 300" preserveAspectRatio="none" role="img" aria-label={`Price of ${contract(t)} since the alert, from ${money(view.lo)} to ${money(view.hi)}`}>
          <path d={`${view.line}L1000 300L0 300Z`} className={s.fill} />
          {view.targets.map((v) => (
            <path key={v} d={`M0 ${v}H1000`} className={s.targetLine} />
          ))}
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
        <span>{live ? `Latest price ${label(view.end)}` : label(view.end)}</span>
      </div>
    </div>
  );
}
