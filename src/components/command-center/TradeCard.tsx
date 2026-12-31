"use client";

import type { Mark } from "@/lib/command-center/marks";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { ago, brief, change, contract, expiryLabel, money, pct, sign } from "./format";
import s from "./CommandCenter.module.css";

type Props = { trade: Trade; mark?: Mark; now: number; on: boolean; onPick: () => void };

function Spark({ values, entry }: { values: number[]; entry: number | null }) {
  const all = entry ? [...values, entry] : values;
  const hi = Math.max(...all);
  const lo = Math.min(...all);
  const y = (v: number) => (3 + ((hi - v) / (hi - lo || 1)) * 34).toFixed(1);
  return (
    <svg className={s.spark} viewBox="0 0 160 40" preserveAspectRatio="none" aria-hidden>
      {entry && <path d={`M0 ${y(entry)}H160`} className={s.entryLine} />}
      <path d={values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * 160).toFixed(1)} ${y(v)}`).join("")} className={s.priceLine} />
    </svg>
  );
}

/** A trade that is still on, as one row. */
export function OpenRow({ trade: t, mark, now, on, onPick }: Props) {
  const c = change(t, mark);
  return (
    <button type="button" className={s.openRow} aria-pressed={on} onClick={onPick}>
      <Avatar name={t.trader} of={t.channel_id} size={40} />
      <span className={s.rowName}>
        <strong>
          {contract(t)} <small>{expiryLabel(t.expiry, now)}</small>
        </strong>
        <span>
          {t.trader}, {ago(t.openedAt, now)}
        </span>
      </span>
      {mark && mark.spark.length > 1 ? <Spark values={mark.spark} entry={t.entry} /> : <span />}
      <span className={s.rowPrice}>
        {t.entry != null ? money(t.entry) : "No entry"}
        {mark ? ` → ${money(Math.round(mark.price * 100) / 100)}` : ""}
      </span>
      <strong className={s.rowPct} data-sign={sign(c)}>
        {c != null ? pct(c) : "No price"}
      </strong>
    </button>
  );
}

const isSale = (k: string) => k === "trim" || k === "close";

/** A trade that is over. */
export function ResultRow({ trade: t, now, on, onPick }: Props) {
  const sales = t.steps.filter((x) => isSale(x.kind) && x.price != null);
  const end = t.steps.at(-1);
  const verdict = t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
  const how = t.status === "silent" ? "No close posted" : end?.kind === "expired" ? "Expired" : null;
  return (
    <button type="button" className={s.resultMain} aria-pressed={on} onClick={onPick}>
      <Avatar name={t.trader} of={t.channel_id} size={40} />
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
  );
}
