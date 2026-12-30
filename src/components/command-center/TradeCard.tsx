"use client";

import { useEffect, useMemo, useState } from "react";
import { findCommandChannel } from "@/lib/command-center/channels";
import type { ChartBar } from "@/lib/command-center/bars";
import type { Mark } from "@/lib/command-center/marks";
import { tradeOcc } from "@/lib/command-center/occ";
import type { Trade } from "@/lib/command-center/trades";
import { VERB, ago, brief, contract, etDay, etTime, expiryLabel, gain, money, pct } from "./format";
import { Avatar } from "./Avatar";
import s from "./CommandCenter.module.css";

type Props = { trade: Trade; mark?: Mark; now: number; open: boolean; onToggle: () => void; onSeePost: () => void };
const sign = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.05 ? undefined : v > 0 ? "up" : "down");
const isSale = (k: string) => k === "trim" || k === "close";

function Spark({ values, entry }: { values: number[]; entry: number | null }) {
  const all = entry ? [...values, entry] : values;
  const hi = Math.max(...all);
  const lo = Math.min(...all);
  const y = (v: number) => 3 + ((hi - v) / (hi - lo || 1)) * 50;
  const x = (i: number) => (values.length < 2 ? 0 : (i / (values.length - 1)) * 300);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  return (
    <svg className={s.spark} viewBox="0 0 300 56" preserveAspectRatio="none" aria-hidden>
      <path d={`${line}L300 56L0 56Z`} className={s.sparkFill} />
      {entry && <path d={`M0 ${y(entry).toFixed(1)}H300`} className={s.sparkEntry} />}
      <path d={line} className={s.sparkLine} />
    </svg>
  );
}

/** A trade that is still on. */
export function OpenCard({ trade: t, mark, now, open, onToggle, onSeePost }: Props) {
  const isNew = now - Date.parse(t.openedAt) < 10 * 60_000;
  const lastPosted = t.steps.filter((x) => x.pct != null).at(-1);
  const change = mark && t.entry ? gain(mark.price, t.entry) : (lastPosted?.pct ?? null);
  return (
    <article className={s.card} data-new={isNew || undefined} data-wide={open || undefined}>
      <button type="button" className={s.cardMain} aria-expanded={open} onClick={onToggle}>
        <span className={s.who}>
          <Avatar name={t.trader} />
          <strong>{t.trader}</strong>
          <span className={s.when}>{isNew ? "New, " : ""}{ago(t.openedAt, now)}</span>
        </span>
        <span className={s.headline}>
          <span className={s.contract}>
            {contract(t)} <small>{expiryLabel(t.expiry, now)}</small>
          </span>
          {change != null && (
            <span className={s.change} data-sign={sign(change)}>
              {pct(change)}
            </span>
          )}
        </span>
        {mark && mark.spark.length > 1 ? <Spark values={mark.spark} entry={t.entry} /> : <span className={s.noSpark}>{t.note ?? "No price yet"}</span>}
        <span className={s.facts}>
          <span>
            {t.entry != null ? `In ${money(t.entry)}` : "Entry not posted"}
            {t.qty ? ` × ${t.qty}` : ""}
          </span>
          {mark && (
            <span>
              {money(Math.round(mark.price * 100) / 100)} at {brief(mark.at, now)}
            </span>
          )}
          {mark && t.entry && mark.high > t.entry && <span>High {pct(gain(mark.high, t.entry))}</span>}
        </span>
      </button>
      {open && <Detail trade={t} now={now} onSeePost={onSeePost} />}
    </article>
  );
}

/** A trade that is over. */
export function ResultCard({ trade: t, now, open, onToggle, onSeePost }: Props) {
  const sales = t.steps.filter((x) => isSale(x.kind) && x.price != null);
  const end = t.steps.at(-1);
  const verdict = t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
  const how = t.status === "silent" ? "No close posted" : end?.kind === "expired" ? "Expired" : null;
  return (
    <article className={s.result} data-wide={open || undefined}>
      <button type="button" className={s.resultMain} aria-expanded={open} onClick={onToggle}>
        <Avatar name={t.trader} />
        <span className={s.resultText}>
          <span className={s.resultName}>
            {contract(t)} <small>{expiryLabel(t.expiry, now)}</small>
          </span>
          <span className={s.path}>
            {t.entry != null ? money(t.entry) : "Entry not posted"}
            {sales.length > 0 && ` → ${sales.slice(0, 5).map((x) => money(x.price!)).join(", ")}`}
            {end?.peak != null && ` → high ${money(end.peak)}`}
            {how && `${sales.length || end?.peak != null ? ", " : " → "}${how.toLowerCase()}`}
          </span>
        </span>
        <span className={s.resultEnd}>
          <span className={s.resultPct} data-sign={sign(t.pct ?? (t.outcome === "win" ? 1 : t.outcome === "loss" ? -1 : null))}>
            {t.pct != null ? pct(t.pct) : verdict}
          </span>
          <span className={s.path}>
            {t.trader}, {brief(t.updatedAt, now)}
          </span>
        </span>
      </button>
      {open && <Detail trade={t} now={now} onSeePost={onSeePost} />}
    </article>
  );
}

function Detail({ trade: t, now, onSeePost }: { trade: Trade; now: number; onSeePost: () => void }) {
  return (
    <div className={s.detail}>
      <PriceChart trade={t} now={now} />
      <div className={s.story}>
        {t.note && <p>{t.note}</p>}
        <ol>
          {t.steps.map((x, i) => (
            <li key={i}>
              <time dateTime={x.at}>{etDay(x.at) === etDay(t.openedAt) && i ? etTime(x.at) : `${brief(x.at, now)}${etDay(x.at) === etDay(now) ? "" : `, ${etTime(x.at)}`}`}</time>
              <span>
                {VERB[x.kind]}
                {x.qty ? ` ${x.qty}` : ""}
                {x.price != null ? ` at ${money(x.price)}` : ""}
                {x.peak != null ? `, high was ${money(x.peak)}` : ""}
              </span>
              {x.pct != null && x.kind !== "open" && x.kind !== "add" && <strong data-sign={sign(x.pct)}>{pct(x.pct)}</strong>}
            </li>
          ))}
        </ol>
        <button type="button" className={s.link} onClick={onSeePost}>
          See it in {findCommandChannel(t.channel_id)?.name}
        </button>
      </div>
    </div>
  );
}

const W = 1000;
const H = 220;

function PriceChart({ trade: t, now }: { trade: Trade; now: number }) {
  const occ = tradeOcc(t);
  const from = etDay(t.openedAt);
  const lastDay = t.status === "open" ? etDay(now) : etDay(t.updatedAt);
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
        if (alive) setBars(j.bars);
      } catch {
        if (alive) setFailed(true);
      }
    };
    void load();
    const timer = t.status === "open" ? setInterval(load, 60_000) : null;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [occ, from, to, t.status]);

  const view = useMemo(() => {
    if (!bars || bars.length < 2) return null;
    const prices = t.steps.flatMap((x) => (x.price ? [x.price] : []));
    const hi = Math.max(...bars.map((b) => b.h), ...prices);
    const lo = Math.min(...bars.map((b) => b.l), ...prices);
    const y = (v: number) => 14 + ((hi - v) / (hi - lo || 1)) * (H - 28);
    const slot = W / bars.length;
    const w = Math.min(slot * 0.62, 14);
    let up = "", down = "", wick = "";
    bars.forEach((b, i) => {
      const cx = (i + 0.5) * slot;
      const top = y(Math.max(b.o, b.c));
      const bot = Math.max(y(Math.min(b.o, b.c)), top + 1.5);
      wick += `M${cx.toFixed(1)} ${y(b.h).toFixed(1)}V${top.toFixed(1)}M${cx.toFixed(1)} ${bot.toFixed(1)}V${y(b.l).toFixed(1)}`;
      const box = `M${(cx - w / 2).toFixed(1)} ${top.toFixed(1)}h${w.toFixed(1)}V${bot.toFixed(1)}h-${w.toFixed(1)}Z`;
      if (b.c >= b.o) up += box;
      else down += box;
    });
    const pins = t.steps
      .filter((x) => x.price != null && x.kind !== "update")
      .map((x) => {
        const at = Date.parse(x.at);
        const i = bars.findIndex((b) => at < b.t + 300_000);
        return { left: (((i < 0 ? bars.length - 1 : i) + 0.5) / bars.length) * 100, top: (y(x.price!) / H) * 100, buy: x.kind === "open" || x.kind === "add", label: `${VERB[x.kind]} ${money(x.price!)}` };
      });
    return { up, down, wick, pins, hi, lo, entry: t.entry ? (y(t.entry) / H) * 100 : null, start: bars[0].t, end: bars[bars.length - 1].t + 300_000 };
  }, [bars, t]);

  if (!view)
    return (
      <div className={s.chartEmpty}>
        {!occ ? "The post didn't give an expiry, so this contract can't be charted." : failed ? "The chart couldn't load. Close and reopen to try again." : bars ? "No trades on this contract yet." : "Loading chart"}
      </div>
    );
  const label = (ms: number) => `${brief(new Date(ms).toISOString(), now)}${etDay(ms) === etDay(now) ? "" : `, ${etTime(ms)}`}`;
  return (
    <div className={s.chartWrap}>
      <div className={s.chart}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Price of ${contract(t)}, from ${money(view.lo)} to ${money(view.hi)}`}>
          {view.entry != null && <path d={`M0 ${(view.entry * H) / 100}H${W}`} className={s.sparkEntry} />}
          <path d={view.wick} className={s.wick} />
          <path d={view.down} className={s.down} />
          <path d={view.up} className={s.up} />
        </svg>
        {view.pins.map((p, i) => (
          <span key={i} className={s.dot} data-buy={p.buy || undefined} style={{ left: `${p.left}%`, top: `${p.top}%` }} title={p.label} />
        ))}
        <span className={s.hi}>{money(view.hi)}</span>
        <span className={s.lo}>{money(view.lo)}</span>
      </div>
      <div className={s.axis}>
        <span>{label(view.start)}</span>
        <span>Price of this contract</span>
        <span>{label(Math.min(view.end, now))}</span>
      </div>
    </div>
  );
}
