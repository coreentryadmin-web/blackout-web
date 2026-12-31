"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChartBar } from "@/lib/command-center/bars";
import { findCommandChannel } from "@/lib/command-center/channels";
import type { Mark } from "@/lib/command-center/marks";
import { tradeOcc } from "@/lib/command-center/occ";
import { lastSale, type Trade } from "@/lib/command-center/trades";
import { Avatar } from "./Avatar";
import { useNow, useStored, type TapState } from "./useFeed";
import { VERB, ago, brief, change, contract, etDay, etTime, expiryLabel, gain, money, pct, sign } from "./format";
import s from "./CommandCenter.module.css";

/** How long a buy or a sale stays lit up. */
const LANDING_MS = 90_000;
const seconds = (ms: number) => (ms < 2_000 ? "just now" : ms < 60_000 ? `${Math.floor(ms / 1000)} seconds ago` : "1 minute ago");

type Props = { trade: Trade; mark?: Mark; now: number; taps: TapState; onSeePost: () => void; onBack?: () => void };

/** The trade in focus, large. */
export function Stage({ trade: t, mark, now: slow, taps, onSeePost, onBack }: Props) {
  const live = t.status === "open";
  const sale = lastSale(t);
  const soldAt = sale ? Date.parse(sale.at) : 0;
  const young = live && slow - Date.parse(t.openedAt) < 10 * 60_000;
  const now = Math.max(slow, useNow(young || slow - soldAt < 3 * 60_000 ? 1_000 : 60_000));
  const age = Math.max(0, now - Date.parse(t.openedAt));
  const soldAge = Math.max(0, now - soldAt);
  const sold = sale != null && t.status !== "silent" && soldAge < LANDING_MS;
  const landing = live && !sold && age < LANDING_MS;
  const c = live ? change(t, mark) : t.pct;
  const word = live ? (t.entry != null ? money(t.entry) : "New") : t.outcome === "win" ? "Win" : t.outcome === "loss" ? "Loss" : "No result";
  const exp = expiryLabel(t.expiry, now);
  const expText = !exp ? null : exp === "0DTE" ? (live || (sale && sale.kind !== "expired" && t.status === "closed") ? "Expires today" : "Expired today") : `${t.expiry! < etDay(now) ? "Expired" : "Expires"} ${exp}`;
  const inIt = taps.is("in", t.id);
  // Asked for a day after the trader got out; after that the question means nothing.
  const over = t.status === "closed" && now - Date.parse(t.updatedAt) < 86_400_000;
  const still = Math.max(0, taps.count("in", t.id) - (over ? taps.count("out", t.id) : 0));
  return (
    <section className={s.stage} aria-label="Trade in focus" data-new={young || undefined} data-landing={landing || undefined} data-sold={sold || undefined}>
      {onBack && (
        <button type="button" className={s.link} onClick={onBack}>
          Back to the day
        </button>
      )}
      <div className={s.stageHead}>
        <div className={s.stageFace}>
          <Avatar name={t.trader} of={t.channel_id} size={118} />
        </div>
        <div className={s.stageLeft}>
          <p className={s.stageWho}>
            <span className={s.stageSmall}>
              <Avatar name={t.trader} of={t.channel_id} size={30} />
            </span>
            <strong>{t.trader}</strong>
            <span data-new={young || undefined}>{sold ? `${sale.kind === "expired" ? "Expired" : live ? "Sold some" : "Sold"}, ${seconds(soldAge)}` : landing ? `New alert, ${seconds(age)}` : live ? `${young ? "New, " : ""}${ago(t.openedAt, now)}` : `Finished ${brief(t.updatedAt, now)}`}</span>
          </p>
          <h2 className={s.stageName}>{contract(t)}</h2>
          <p className={s.stageNote}>{sold ? saleText(t) : [expText, t.note].filter(Boolean).join(". ")}</p>
        </div>
        <div className={s.stageRight}>
          <p className={s.stagePct} data-sign={sign(c)} data-word={(!live && c == null) || undefined}>
            {c != null ? <Ticking value={c} /> : word}
          </p>
          <p className={s.stageNote}>
            {live && c == null && t.entry != null ? (t.qty ? `Entry price, ${t.qty} contracts` : "Entry price") : t.entry != null ? `${t.qty ? `${t.qty} at ` : "In at "}${money(t.entry)}` : "Entry not posted"}
            {allCounted(t) ? ", every sale counted" : ""}
            {live && mark && t.entry && mark.high > t.entry ? `, high ${pct(gain(mark.high, t.entry))}` : ""}
          </p>
          <div className={s.join}>
            {live && (
              <button type="button" aria-pressed={inIt} onClick={() => void taps.toggle("in", t.id)}>
                {inIt ? "You're in" : "I'm in"}
              </button>
            )}
            {still > 0 && (
              <span>
                {still} {still === 1 ? "member" : "members"} {live ? "in this trade" : over ? "still in this trade" : "took this trade"}
              </span>
            )}
          </div>
        </div>
      </div>
      {over && inIt && <StillIn trade={t} taps={taps} />}
      <PriceChart key={t.id} trade={t} mark={mark} now={now} />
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

function saleText(t: Trade): string {
  const x = lastSale(t);
  if (!x || x.kind === "expired") return "This trade is over.";
  const before = t.steps.filter((p) => p.kind === "trim" || p.kind === "close").length > 1;
  const out = t.status === "closed";
  return `Sold ${out && before ? "the last " : ""}${x.qty ?? (out ? (before ? "part" : "everything") : "part")}${x.price != null ? ` at ${money(x.price)}` : ""}. ${t.trader} ${out ? "is fully out" : "isn't fully out yet"}.`;
}
/** True when the result is worked out from several sales, each with a price and a size. */
function allCounted(t: Trade): boolean {
  const sales = t.steps.filter((x) => x.kind === "trim" || x.kind === "close");
  return t.status === "closed" && t.entry != null && sales.length > 1 && sales.every((x) => x.price != null && x.qty != null);
}

const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
/** The trader is out and this member isn't. */
function StillIn({ trade: t, taps }: { trade: Trade; taps: TapState }) {
  const [held, setHeld] = useStored<string[]>("command-center:holding", () => [], isIds);
  const out = taps.is("out", t.id);
  const holding = !out && held.includes(t.id);
  const hold = (on: boolean) => setHeld((p) => [...p.filter((x) => x !== t.id), ...(on ? [t.id] : [])].slice(-50));
  return (
    <div className={s.ask}>
      <strong role="status">{out ? "You're out of this one." : holding ? `You're still in. ${t.trader} won't post on this trade again.` : `${t.trader} is out. Are you?`}</strong>
      <div>
        <button type="button" aria-pressed={out} data-main={!holding || undefined} onClick={() => { hold(false); void taps.toggle("out", t.id); }}>
          I&apos;m out too
        </button>
        <button type="button" aria-pressed={holding} data-main={holding || undefined} onClick={() => { if (out) void taps.toggle("out", t.id); hold(!holding); }}>
          Still holding
        </button>
      </div>
    </div>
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

/** A number that lights up for a moment when it changes. */
function Ticking({ value }: { value: number }) {
  const was = useRef(value);
  const [move, setMove] = useState<{ n: number; up: boolean } | null>(null);
  useEffect(() => {
    if (was.current === value) return;
    const up = value > was.current;
    was.current = value;
    setMove((m) => ({ n: (m?.n ?? 0) + 1, up }));
  }, [value]);
  return (
    <span key={move?.n ?? 0} className={s.tick} data-move={move ? (move.up ? "up" : "down") : undefined}>
      {pct(value)}
    </span>
  );
}

function PriceChart({ trade: t, mark, now }: { trade: Trade; mark?: Mark; now: number }) {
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
    const lastBar = since[since.length - 1].t + 300_000;
    // A finished trade ends at the trader's own sale, not at the last (late) price before it.
    const end = t.status === "closed" ? lastSale(t) : null;
    // The price beside the trade's name can be a minute newer than the chart. Both must say the same.
    const newer = live && mark && Date.parse(mark.at) >= lastBar ? mark : null;
    if (newer && Date.parse(newer.at) > lastBar) since.push({ t: Date.parse(newer.at) - 300_000, o: newer.price, h: newer.price, l: newer.price, c: newer.price });
    else if (newer) since[since.length - 1] = { ...since[since.length - 1], c: newer.price };
    if (end?.price != null) since.push({ t: Date.parse(end.at), o: end.price, h: end.price, l: end.price, c: end.price });
    const last = since[since.length - 1];
    // The candle the alert came in also holds prices from before it, so its extremes prove nothing.
    const after = since.filter((b) => b.t >= Date.parse(t.openedAt));
    const top = Math.max(t.entry ?? 0, since[0].c, ...after.map((b) => b.h));
    const low = Math.min(t.entry ?? Infinity, since[0].c, ...after.map((b) => b.l));
    const targets = t.targets.filter((v) => !t.entry || v > t.entry);
    // Only the next target is on the chart, and only once it is near: a far one flattens the price line.
    const next = targets.findIndex((v) => v > top);
    const shown = live && next >= 0 && targets[next] - low <= (top - low) * 2.5 ? targets[next] : null;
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
      { word: live ? "Last" : end?.price != null ? "Sold" : "End", price: last.c, top: y(last.c), kind: "now" },
    ];
    const dots = t.steps
      .filter((s2) => (s2.kind === "trim" || s2.kind === "close" || s2.kind === "add") && s2.price != null && s2 !== end && (!live || Date.parse(s2.at) < lastBar))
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
      end: end?.price != null ? last.t : Math.min(last.t + 300_000, Date.now()),
      low,
      top,
    };
  }, [bars, t, live, mark]);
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
  // A target reached while the page is open glows for a while.
  const hits = targets.filter((v) => best >= v).length;
  const before = useRef<number | null>(null);
  const [glow, setGlow] = useState(-1);
  useEffect(() => {
    // The chart loads after the page: its first answer is history, not news.
    const news = before.current != null && best > 0 && hits > before.current;
    if (best > 0) before.current = hits;
    if (!news) return;
    setGlow(hits - 1);
    const timer = setTimeout(() => setGlow(-1), 20_000);
    return () => clearTimeout(timer);
  }, [hits, best]);
  if (!targets.length) return null;
  return (
    <ol className={s.ladder} aria-label="Targets" style={{ gridTemplateColumns: `repeat(${targets.length}, minmax(0, 1fr))` }}>
      {targets.map((v, i) => (
        <li key={v} data-hit={best >= v || undefined} data-glow={glow === i || undefined}>
          {money(v)}
          {best >= v ? " hit" : t.entry ? <small> {pct(gain(v, t.entry))}</small> : null}
        </li>
      ))}
    </ol>
  );
}
