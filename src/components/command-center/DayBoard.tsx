"use client";

import { useState } from "react";
import { LABEL, along, endDay, score, traderDays, won, type Bar } from "@/lib/command-center/day";
import type { Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { contract, etDay, etTime, longDay, pct } from "./format";
import { savePicture } from "./picture";
import s from "./CommandCenter.module.css";

const result = (t: Trade) => (t.pct != null ? pct(t.pct) : t.outcome === "win" ? "won" : t.outcome === "loss" ? "lost" : "no result");
const tint = (t: Trade) => (t.status === "open" ? "open" : won(t) === false ? "lost" : won(t) ? "won" : "none");

/** The trading day so far as one line: every buy, and how each trade that ended turned out. */
export function DayLine({ trades, day, now, open }: { trades: Trade[]; day: string; now: number; open: boolean }) {
  const buys = trades.filter((t) => etDay(t.openedAt) === day);
  const { ended, won: w, lost: l } = score(trades, day);
  const sales = ended.map((t) => ({ t, at: t.steps.findLast((x) => x.kind === "close" || x.kind === "trim" || x.kind === "expired") }));
  const edge = open ? along(now) : 100;
  return (
    <div className={s.dayLine}>
      <span>9:30</span>
      <div role="img" aria-label={`${longDay(day)}: ${buys.length} buys, ${w} won, ${l} lost`}>
        <i style={{ width: `${edge}%` }} />
        {buys.map((t) => (
          <b key={t.id} data-kind="buy" style={{ left: `${along(t.openedAt)}%` }} title={`${etTime(t.openedAt)} ${t.trader} bought ${contract(t)}`} />
        ))}
        {sales.map(({ t, at }) => (
          <b key={t.id} data-kind={tint(t)} style={{ left: `${!at || at.kind === "expired" ? 100 : along(at.at)}%` }} title={`${t.trader}, ${contract(t)}, ${result(t)}`} />
        ))}
        {open && <em style={{ left: `${edge}%` }} />}
      </div>
      <span>4:00</span>
      <span className={s.dayKey}>
        <span data-kind="buy">buy</span>
        <span data-kind="won">won</span>
        <span data-kind="lost">lost</span>
      </span>
    </div>
  );
}

/** What the page turns into once the market has closed. */
export function DayBoard({ trades, day, onPick }: { trades: Trade[]; day: string; onPick: (t: Trade) => void }) {
  const { won: w, lost: l, ended, best } = score(trades, day);
  const days = traderDays(trades, day);
  const [saving, setSaving] = useState<"" | "busy" | "failed">("");
  return (
    <>
      <section className={s.dayHero} aria-label="The day's result">
        <div>
          <p>{longDay(day)}</p>
          <h2>{w + l ? `${w} won, ${l} lost` : ended.length ? `${ended.length} finished` : "No trades finished"}</h2>
        </div>
        {best && (
          <button type="button" onClick={() => onPick(best)}>
            <Avatar name={best.trader} of={best.channel_id} size={104} />
            <span>
              <small>Best trade, by {best.trader}</small>
              <strong>{contract(best)}</strong>
              <strong data-sign="up">{pct(best.pct!)}</strong>
            </span>
          </button>
        )}
      </section>
      {days.length > 0 && (
        <section className={s.dayTrades} aria-label="Every trade that day">
          <header>
            <h2>Every trade, from buy to sell</h2>
            {w + l > 0 && (
              <button
                type="button"
                disabled={saving === "busy"}
                onClick={async (e) => {
                  const font = getComputedStyle(e.currentTarget).fontFamily;
                  setSaving("busy");
                  setSaving((await savePicture(trades, day, font).catch(() => false)) ? "" : "failed");
                }}
              >
                {saving === "failed" ? "Didn't work. Try again" : "Get the picture for X"}
              </button>
            )}
          </header>
          <div className={s.dayScroll}>
            <div className={s.hours} aria-hidden>
              {[["9:30", 0], ["11:00", 23.08], ["12:30", 46.15], ["2:00", 69.23], ["4:00", 100]].map(([w2, x]) => (
                <span key={w2} style={{ left: `${x}%` }}>
                  {w2}
                </span>
              ))}
            </div>
            {days.map((d) => (
              <div key={d.channel} className={s.dayRow}>
                <Avatar name={d.trader} of={d.channel} size={48} />
                <div className={s.dayWho}>
                  <strong>{d.trader}</strong>
                  <Record trades={trades.filter((t) => t.channel_id === d.channel)} day={day} />
                </div>
                <div className={s.lanes}>
                  {d.lanes.map((lane, i) => (
                    <div key={i}>
                      {lane.map((b) => (
                        <DayBar key={b.trade.id} bar={b} day={day} onPick={() => onPick(b.trade)} />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function Record({ trades, day }: { trades: Trade[]; day: string }) {
  const { won: w, lost: l } = score(trades, day);
  return <span>{w + l ? `${w} won, ${l} lost` : "Still in"}</span>;
}

function DayBar({ bar: b, day, onPick }: { bar: Bar; day: string; onPick: () => void }) {
  const t = b.trade;
  const wide = b.to - b.from >= LABEL;
  const since = etDay(t.openedAt) === day ? etTime(t.openedAt) : "an earlier day";
  return (
    <button
      type="button"
      className={s.dayBar}
      data-kind={tint(t)}
      data-wide={wide || undefined}
      style={{ left: `${b.from}%`, width: `${Math.max(1.2, b.to - b.from)}%` }}
      aria-label={`${t.trader}, ${contract(t)}, bought ${since}, ${b.open ? "still open" : result(t)}`}
      title={`Bought ${since}${endDay(t) ? "" : ", still open"}`}
      onClick={onPick}
    >
      <span>
        {contract(t)} {b.open ? "still open" : result(t)}
      </span>
    </button>
  );
}
