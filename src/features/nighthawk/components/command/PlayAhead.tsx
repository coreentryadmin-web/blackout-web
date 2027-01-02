"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { parseOptionsContract } from "@/features/nighthawk/lib/option-contract-parse";
import { publishedAtRef } from "@/features/nighthawk/lib/legacy-play-contract";
import { isTradingDayEt } from "@/features/nighthawk/lib/session";
import { playLevels, useTonight, type Tonight } from "@/features/nighthawk/hooks/useTonight";
import { NIGHT, optionChange, plainWhy, spread, type OptionPlay, type TomorrowName, type TomorrowPayload } from "@/lib/nighthawk/tomorrow-build";
import type { RadarPayload } from "@/lib/nighthawk/radar-build";
import { MagRadar } from "./MagRadar";
import { gateWarning } from "@/features/nighthawk/lib/edition-status";

import { TonightPlays } from "@/features/nighthawk/components/TonightPlays";

type Rgb = [number, number, number];
const UP: Rgb = [61, 220, 151];
const DN: Rgb = [245, 114, 138];
const ICE: Rgb = [196, 208, 232];
const DIM: Rgb = [96, 108, 140];
/** The same color farther from the middle: deeper, so the spread has depth. */
const deep = (c: Rgb, k: number): Rgb => [c[0] * (1 - 0.72 * k), c[1] * (1 - 0.48 * k), c[2] * (1 - 0.4 * k)];
const ink = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

const usd = (n: number) => `$${n.toFixed(2)}`;
const money = (v: number) => (v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : `$${Math.round(v / 1e3)}K`);
const pctTo = (from: number, to: number) => `${to >= from ? "+" : "−"}${Math.abs((to / from - 1) * 100).toFixed(1)}%`;
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}%`;
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" });
const clock = (minutes: number) => {
  const m = 570 + Math.round(minutes / 5) * 5;
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

type Record90 = { available?: boolean; profitable_rate_edge_pct?: number | null; segments?: { current?: { scoreable?: number } } };
const getJson = <T,>(url: string) =>
  fetch(url, { cache: "no-store", credentials: "same-origin" }).then((r) => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json() as Promise<T>;
  });

type Play = {
  up: boolean;
  low: number;
  high: number;
  target: number;
  stop: number;
  contract: string;
  paid: number | null;
  now: number | null;
  grade: string;
  why: string;
  warning: string | null;
  option: OptionPlay | null;
};

/** Trading days from `day` to `expiry`, counting both. */
function tradingDays(day: string, expiry: string): number {
  let n = 0;
  for (let t = Date.parse(`${day}T12:00:00Z`), end = Date.parse(`${expiry}T12:00:00Z`); t <= end && n < 300; t += 86_400_000) {
    if (isTradingDayEt(new Date(t).toISOString().slice(0, 10))) n++;
  }
  return n;
}

function playsOf(tonight: Tonight | null, day: string): Map<string, Play> {
  const out = new Map<string, Play>();
  if (!tonight || tonight.ymd !== day) return out;
  for (const { p, now } of tonight.plays) {
    const levels = playLevels(p);
    if (!levels || out.has(p.ticker)) continue;
    const c = p.options_play ? parseOptionsContract(p.options_play, publishedAtRef(tonight.published)) : null;
    const expiry = c?.expiryYmd ? new Date(`${c.expiryYmd}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
    out.set(p.ticker, {
      up: String(p.direction).toUpperCase().startsWith("L"),
      ...levels,
      contract: c?.side ? `${c.strike}${c.side === "put" ? "P" : "C"}${expiry ? ` ${expiry}` : ""}` : "—",
      paid: p.entry_premium ?? null,
      now,
      grade: p.conviction,
      why: plainWhy(p.thesis ?? ""),
      warning: gateWarning(p),
      option: c?.side && c.expiryYmd && p.entry_premium ? { side: c.side, strike: c.strike, paid: p.entry_premium, days: tradingDays(day, c.expiryYmd) } : null,
    });
  }
  return out;
}

/** Standard deviations at evenly spaced odds, so the fan is densest where the day is likeliest to land. */
function quantile(q: number): number {
  const t = Math.sqrt(-2 * Math.log(Math.min(q, 1 - q)));
  const v = t - (2.30753 + 0.27061 * t) / (1 + 0.99229 * t + 0.04481 * t * t);
  return q < 0.5 ? -v : v;
}

type Thread = { pts: [number, number][]; c: Rgb; ours: boolean; speed: number; at: number };
type Scene = { name: TomorrowName; play: Play | null; gains: [number | null, number | null]; prev: string; day: string; minutes: number; /** Where the name sits on the radar beside it, when it is beside it. */ at: { x: number; y: number } | null };

/**
 * The session before on the left, the one coming on the right. The threads are the ways the day could
 * go, spread by the move the options market is pricing in. A play draws its path, target and stop into
 * them, and once the day opens the real price draws itself over the top.
 */
function Future({ scene }: { scene: Scene }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef(scene);
  const redo = useRef<(fresh: boolean) => void>(() => {});
  const shown = useRef("");

  useEffect(() => {
    live.current = scene;
    const key = `${scene.name.ticker}${scene.day}`;
    redo.current(shown.current !== key);
    shown.current = key;
  }, [scene]);

  useEffect(() => {
    const cv = ref.current;
    const x = cv?.getContext("2d");
    const box = cv?.parentElement;
    if (!cv || !x || !box) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const face = getComputedStyle(cv).fontFamily;
    const font = (w: number, s: number) => `${w} ${s}px ${face}`;
    const layers = [0, 1, 2].map(() => document.createElement("canvas"));
    let W = 0;
    let H = 0;
    let D = 1;
    let S = 1;
    let small = false;
    /** On a wide screen the day opens out of the name on the radar; on a phone it stands on its own. */
    let from: { x: number; y: number } | null = null;
    let X0 = 0;
    let X1 = 0;
    let Y = (v: number) => v;
    let threads: Thread[] = [];
    // the first time, the radar wakes before its day opens
    let grow = still ? 1 : -0.8;
    let t = 0;
    let hand: number | null = null;
    let raf = 0;

    const build = () => {
      const { name: n, play: p } = live.current;
      const r = box.getBoundingClientRect();
      // The page is scaled up on very wide screens, so one CSS pixel can be more than one shown.
      const zoom = box.clientWidth ? r.width / box.clientWidth : 1;
      D = Math.min((window.devicePixelRatio || 1) * zoom, 2.5);
      W = box.clientWidth;
      H = box.clientHeight;
      if (W < 50 || H < 50 || !n.base) return;
      cv.width = layers[0].width = Math.round(W * D);
      cv.height = layers[0].height = Math.round(H * D);
      for (const [i, k] of [[1, 4], [2, 16]]) {
        layers[i].width = Math.max(1, Math.round((W * D) / k));
        layers[i].height = Math.max(1, Math.round((H * D) / k));
      }
      small = W < 720;
      S = W > 2100 ? 1.25 : 1;
      const base = n.base;
      const sd = ((n.move_pct ?? 0) / 100) * base;
      from = small ? null : live.current.at;
      // start at the rim of the name's light, not over it
      X0 = from ? from.x + 11 * S : W * 0.26;
      X1 = W - (small ? 86 : 220 * S);
      const prices = [...(from ? [] : n.before), ...n.day.map((d) => d[1]), ...(p ? [p.stop - sd * 0.3, p.target + sd * 0.4] : []), base - sd * 2.5, base + sd * 2.5];
      const lo = Math.min(...prices);
      const hi = Math.max(...prices);
      if (from) {
        // the price it closed at stays level with the name
        const y = from.y;
        const k = Math.min((y - H * 0.04) / (hi - base || 1), (H * 0.9 - y) / (base - lo || 1));
        Y = (v) => y + (base - v) * k;
      } else Y = (v) => H * 0.06 + ((hi - v) / (hi - lo || 1)) * (H * 0.82);

      let seed = 97 + n.ticker.charCodeAt(0) * 31 + n.ticker.charCodeAt(1);
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const count = sd > 0 ? (small ? 190 : 420) : 0;
      threads = Array.from({ length: count }, (_, i) => {
        const z = quantile(0.01 + (0.98 * (i + 0.5)) / count);
        const wave = [0, 1, 2].map(() => (rnd() + rnd() + rnd() - 1.5) * 0.22);
        const pts: [number, number][] = [];
        for (let k = 0; k <= 64; k++) {
          const u = (k / 64) ** 1.5;
          pts.push([X0 + (X1 - X0) * u, Y(base + sd * (z * spread(u) + wave.reduce((s, g, m) => s + (g * Math.sin((m + 1) * Math.PI * u)) / (m + 1), 0)))]);
        }
        const ours = p ? z > 0 === p.up : true;
        return { pts, c: deep(p && ours ? (p.up ? UP : DN) : DIM, Math.min(1, Math.abs(z) / 2.3)), ours, speed: rnd(), at: rnd() };
      });

      const g = layers[0].getContext("2d");
      const a = layers[1].getContext("2d");
      const b = layers[2].getContext("2d");
      if (!g || !a || !b) return;
      g.setTransform(D, 0, 0, D, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.clearRect(0, 0, W, H);
      g.globalCompositeOperation = "lighter";
      // the same light packed into less height would glare, so a narrow day is drawn softer
      const ease = Math.max(0.5, Math.min(1, Math.abs(Y(base + sd * 2.3) - Y(base - sd * 2.3)) / (430 * S)));
      // a body of light first, then the lines drawn fine over it
      if (sd > 0) {
        for (const side of [1, -1]) {
          const ours = !p || side > 0 === p.up;
          const c = p && ours ? (p.up ? UP : DN) : DIM;
          const wash = g.createLinearGradient(X0, 0, X1, 0);
          wash.addColorStop(0, ink(c, 0));
          wash.addColorStop(0.12, ink(c, (ours ? 0.03 : 0.017) * ease));
          wash.addColorStop(0.75, ink(c, (ours ? 0.024 : 0.014) * ease));
          wash.addColorStop(1, ink(c, 0));
          g.fillStyle = wash;
          for (let q = 1; q <= 14; q++) {
            const z = (side * 2.1 * q) / 14;
            g.beginPath();
            g.moveTo(X0, Y(base));
            for (let k = 0; k <= 48; k++) g.lineTo(X0 + (X1 - X0) * (k / 48) ** 1.5, Y(base + sd * z * spread((k / 48) ** 1.5)));
            g.lineTo(X1, Y(base));
            g.fill();
          }
        }
      }
      threads.forEach((q, i) => {
        const z = Math.abs(quantile(0.01 + (0.98 * (i + 0.5)) / count));
        // a few lines carry the light; the rest are barely there
        const lead = q.speed > 0.86 ? 2.1 : 1;
        const s = (0.1 + Math.min(1, z * 0.8) * 0.24) * (0.4 + q.speed * 0.7) * lead * (!p ? 0.6 : q.ours ? 0.72 : 0.5) * ease;
        const c = g.createLinearGradient(X0, 0, X1, 0);
        c.addColorStop(0, ink(q.c, 0.04));
        c.addColorStop(0.06, ink(q.c, s * 0.4));
        c.addColorStop(0.3, ink(q.c, s));
        c.addColorStop(0.7, ink(q.c, s * 0.8));
        c.addColorStop(1, ink(q.c, 0));
        g.strokeStyle = c;
        g.lineWidth = lead > 1 ? 1 : 0.7;
        g.beginPath();
        q.pts.forEach((o, k) => (k ? g.lineTo(o[0], o[1]) : g.moveTo(o[0], o[1])));
        g.stroke();
      });
      // Glow: the threads shrunk until they blur, laid back over themselves as light.
      a.globalCompositeOperation = b.globalCompositeOperation = "copy";
      a.imageSmoothingQuality = b.imageSmoothingQuality = g.imageSmoothingQuality = "high";
      a.drawImage(layers[0], 0, 0, layers[1].width, layers[1].height);
      b.drawImage(layers[1], 0, 0, layers[2].width, layers[2].height);
      g.globalAlpha = 0.2;
      g.drawImage(layers[1], 0, 0, W, H);
      g.globalAlpha = 0.3;
      g.drawImage(layers[2], 0, 0, W, H);
      g.globalAlpha = 1;
    };

    const say = (s: string, f: string, c: string, px: number, py: number, al: CanvasTextAlign = "left") => {
      x.font = f;
      x.textAlign = al;
      x.fillStyle = c;
      x.fillText(s, px, py);
    };

    const draw = () => {
      const { name: n, play: p, gains, prev, day, minutes } = live.current;
      if (!n.base || W < 50) return;
      const base = n.base;
      const sd = ((n.move_pct ?? 0) / 100) * base;
      const y0 = Y(base);
      const open = 1 - (1 - Math.max(0, grow)) ** 3;
      const late = Math.max(0, (grow - 0.55) / 0.45);
      const at = (u: number) => X0 + (X1 - X0) * u;
      const when = (m: number) => NIGHT + Math.min(1, m / minutes) * (1 - NIGHT);
      x.setTransform(D, 0, 0, D, 0, 0);
      x.globalAlpha = 1;
      x.globalCompositeOperation = "source-over";
      x.clearRect(0, 0, W, H);
      // the day to come, opening
      x.save();
      x.beginPath();
      x.rect(X0 - 2, 0, (X1 - X0) * open + 2, H);
      x.clip();
      x.globalCompositeOperation = "lighter";
      x.drawImage(layers[0], 0, 0, W, H);
      if (!still) {
        for (const q of threads) {
          if (q.speed > (q.ours ? 0.16 : 0.05)) continue;
          const u = (t * (0.1 + q.speed * 0.25) + q.at) % 1;
          const i = Math.floor(u * 64);
          if (i < 9) continue;
          const a = q.pts[i - 4];
          const b = q.pts[i];
          const g = x.createLinearGradient(a[0], 0, b[0], 0);
          g.addColorStop(0, ink(q.c, 0));
          g.addColorStop(1, ink([255, 255, 255], (q.ours ? 0.55 : 0.28) * Math.min(1, (1 - u) * 5)));
          x.strokeStyle = g;
          x.lineWidth = 1.2;
          x.beginPath();
          x.moveTo(a[0], a[1]);
          for (let j = i - 3; j <= i; j++) x.lineTo(q.pts[j][0], q.pts[j][1]);
          x.stroke();
        }
      }
      x.restore();

      // the session before
      const pad = small ? 2 : 4;
      const bx = (i: number) => pad + (i / Math.max(1, n.before.length - 1)) * (X0 - pad);
      if (!from && n.before.length > 1) {
        x.beginPath();
        n.before.forEach((v, i) => (i ? x.lineTo(bx(i), Y(v)) : x.moveTo(bx(i), Y(v))));
        x.strokeStyle = ink(ICE, 0.95);
        x.lineWidth = 2;
        x.lineJoin = "round";
        x.stroke();
        x.lineTo(X0, H * 0.9);
        x.lineTo(pad, H * 0.9);
        const g = x.createLinearGradient(0, Y(Math.max(...n.before)), 0, H * 0.9);
        g.addColorStop(0, ink(ICE, 0.1));
        g.addColorStop(1, ink(ICE, 0));
        x.fillStyle = g;
        x.fill();
      }

      // where the day is likely to end: thicker where more threads land
      if (!small && sd > 0) {
        const a = Math.max(0, (grow - 0.7) / 0.3);
        for (const side of [1, -1]) {
          const ours = !p || side > 0 === p.up;
          const c = p && ours ? (p.up ? UP : DN) : DIM;
          const wide = 66 * S * a;
          const edge = new Path2D();
          for (let k = 0; k <= 56; k++) {
            const z = (side * k) / 20;
            const px = X1 + wide * Math.exp((-z * z) / 2);
            const py = Y(base + z * sd);
            if (k) edge.lineTo(px, py);
            else edge.moveTo(px, py);
          }
          const body = new Path2D(edge);
          body.lineTo(X1, Y(base + side * 2.8 * sd));
          body.lineTo(X1, y0);
          const g = x.createLinearGradient(X1, 0, X1 + wide + 1, 0);
          g.addColorStop(0, ink(c, 0));
          g.addColorStop(1, ink(c, ours ? 0.3 : 0.2));
          x.fillStyle = g;
          x.fill(body);
          const l = x.createLinearGradient(0, y0, 0, Y(base + side * 2.8 * sd));
          l.addColorStop(0, ink(c, 0.95 * a));
          l.addColorStop(1, ink(c, 0));
          x.strokeStyle = l;
          x.lineWidth = 1.3;
          if (a > 0) x.stroke(edge);
        }
      }

      if (!from) {
        const v = x.createLinearGradient(0, 0, 0, H * 0.92);
        v.addColorStop(0, ink(ICE, 0));
        v.addColorStop(0.5, ink([255, 255, 255], 0.75));
        v.addColorStop(1, ink(ICE, 0));
        x.strokeStyle = v;
        x.lineWidth = 1;
        x.beginPath();
        x.moveTo(X0, 0);
        x.lineTo(X0, H * 0.92);
        x.stroke();
      }
      const f = (small ? 12 : 13.5) * S;
      const foot = H * 0.965;
      if (!from) say(prev, font(500, f), "#8f95a1", X0 - 12, foot, "right");
      say(day, font(600, f), "#fff", X0 + 12, foot);
      if (!small) {
        for (const m of minutes > 300 ? [0, 150, 270, minutes] : [0, 90, minutes]) {
          const px = at(when(m));
          if (px - X0 > 130 * S) say(clock(m), font(500, f), "#949aa6", px, foot, m === minutes ? "right" : "center");
        }
      }

      const lx = X1 + (small ? 10 : 86 * S);
      const big = (small ? 14 : 27) * S;
      const note = (small ? 11.5 : 13) * S;
      if (p) {
        x.globalAlpha = late;
        const yt = Y(p.target);
        const ys = Y(p.stop);
        const y1 = Y(p.high);
        const y2 = Y(p.low);
        // where to buy, marked on the edge beside its name
        if (!small) {
          x.strokeStyle = "rgba(255,255,255,.55)";
          x.lineWidth = 1.5;
          const bx = lx - 12 * S;
          x.beginPath();
          x.moveTo(bx - 4, y1);
          x.lineTo(bx, y1);
          x.lineTo(bx, y2);
          x.lineTo(bx - 4, y2);
          x.stroke();
        }
        x.lineWidth = 1;
        for (const [yy, c] of [[yt, UP], [ys, DN]] as [number, Rgb][]) {
          const end = X1 + (small ? 0 : 68 * S);
          const from0 = from ? at(0.25) : X0;
          const l = x.createLinearGradient(from0, 0, end, 0);
          l.addColorStop(0, ink(c, 0));
          l.addColorStop(1, ink(c, 0.7));
          x.strokeStyle = l;
          x.beginPath();
          x.moveTo(from0, yy);
          x.lineTo(end, yy);
          x.stroke();
        }
        // the play's path, with dark either side so the threads never swallow it
        const way = (u: number): [number, number] => {
          const w = 1 - u;
          return [w ** 3 * X0 + 3 * w * w * u * at(0.42) + 3 * w * u * u * at(0.62) + u ** 3 * X1, w ** 3 * y0 + 3 * w * w * u * (y0 + (yt - y0) * 0.02) + 3 * w * u * u * (yt + (y0 - yt) * 0.06) + u ** 3 * yt];
        };
        x.lineCap = "round";
        const faint = n.day.length > 0;
        for (const [w, c] of [[16, "rgba(9,9,11,.3)"], [9, "rgba(9,9,11,.45)"], [faint ? 1.8 : 2.8, faint ? "rgba(255,255,255,.5)" : "#fff"]] as [number, string][]) {
          x.beginPath();
          for (let i = 0; i <= 50 * late; i++) {
            const q = way(i / 50);
            if (i) x.lineTo(q[0], q[1]);
            else x.moveTo(q[0], q[1]);
          }
          x.strokeStyle = c;
          x.lineWidth = w;
          x.stroke();
        }
        x.lineCap = "butt";
        const q = way(late);
        const halo = x.createRadialGradient(q[0], q[1], 0, q[0], q[1], 20 * S);
        halo.addColorStop(0, ink(p.up ? UP : DN, 0.6 + Math.sin(t * 2) * 0.12));
        halo.addColorStop(1, ink(p.up ? UP : DN, 0));
        x.fillStyle = halo;
        x.beginPath();
        x.arc(q[0], q[1], 20 * S, 0, 7);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(q[0], q[1], 5, 0, 7);
        x.fill();
        for (const [name, price, yy, c, gain] of [["Target", p.target, yt, "#fff", gains[0]], ["Stop", p.stop, ys, "#fff", gains[1]]] as [string, number, number, string, number | null][]) {
          say(name, font(500, note), "#a9afba", lx, yy - big * 0.85);
          say(usd(price), font(560, big), c, lx, yy + big * 0.34);
          if (gain != null) say(small ? signed(gain) : `Option ${signed(gain)}`, font(600, note * 1.08), ink(yy === yt ? UP : DN, 1), lx, yy + big * 1.2);
        }
        if (!small) say("Buy zone", font(500, note), "#a9afba", lx, (y1 + y2) / 2 + 5);
        x.globalAlpha = 1;
      } else if (sd > 0) {
        x.globalAlpha = late;
        for (const k of [1, -1]) say(usd(base + sd * k), font(620, big * 0.86), "#e6ebf5", lx, Y(base + sd * k) + 6);
        if (!small) say("Likely range", font(500, note), "#a9afba", lx, y0 + 5);
        x.globalAlpha = 1;
      }

      // what has really happened so far
      // it draws itself on as the day opens
      const reached = X0 + (X1 - X0) * open;
      const past = open >= 1 ? n.day : n.day.filter(([m]) => at(when(m)) <= reached);
      const last = past.at(-1);
      if (last) {
        for (const [w, c] of [[9, "rgba(12,12,15,.7)"], [2.6, "#fff"]] as [number, string][]) {
          x.beginPath();
          x.moveTo(X0, y0);
          for (const [m, price] of past) x.lineTo(at(when(m)), Y(price));
          x.strokeStyle = c;
          x.lineWidth = w;
          x.lineJoin = "round";
          x.stroke();
        }
        const px = at(when(last[0]));
        const py = Y(last[1]);
        x.fillStyle = `rgba(255,255,255,${(0.2 + Math.sin(t * 3) * 0.08).toFixed(3)})`;
        x.beginPath();
        x.arc(px, py, 12, 0, 7);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px, py, 5, 0, 7);
        x.fill();
        const size = (small ? 15 : 21) * S;
        const al = last[0] / minutes > 0.85 ? "right" : "center";
        x.font = font(620, size);
        x.textAlign = al;
        x.strokeStyle = "rgba(12,12,15,.85)";
        x.lineWidth = 7;
        x.strokeText(usd(last[1]), px, py - 20);
        say(usd(last[1]), font(620, size), "#fff", px, py - 20, al);
      }

      // moving through the day
      const u = hand ?? 2;
      if (grow > 0.95 && u <= 1 && sd > 0) {
                const half = sd * spread(u);
        const px = at(u);
        const g = x.createLinearGradient(0, 0, 0, H * 0.9);
        g.addColorStop(0, ink(ICE, 0));
        g.addColorStop(0.5, ink(ICE, 0.55));
        g.addColorStop(1, ink(ICE, 0.1));
        x.strokeStyle = g;
        x.lineWidth = 1;
        x.beginPath();
        x.moveTo(px, 0);
        x.lineTo(px, H * 0.9);
        x.stroke();
        x.strokeStyle = "#fff";
        x.lineWidth = 3;
        x.lineCap = "round";
        x.beginPath();
        x.moveTo(px, Y(base + half));
        x.lineTo(px, Y(base - half));
        x.stroke();
        x.lineCap = "butt";
        const one = u < NIGHT ? "Overnight" : clock(((u - NIGHT) / (1 - NIGHT)) * minutes);
        const two = `${usd(base - half)} to ${usd(base + half)}`;
        const s = (small ? 12 : 14.5) * S;
        x.font = font(620, s);
        const w = x.measureText(two).width + 28;
        const left = Math.max(X0 + 8, Math.min(X1 - w - 4, px - w / 2));
        const top = H * 0.76;
        x.fillStyle = "rgba(16,16,19,.94)";
        x.beginPath();
        x.roundRect(left, top, w, s * 3.7, 8);
        x.fill();
        x.strokeStyle = "rgba(255,255,255,.14)";
        x.lineWidth = 1;
        x.stroke();
        say(one, font(500, s * 0.86), "#9aa5ba", left + 14, top + s * 1.45);
        say(two, font(620, s), "#fff", left + 14, top + s * 2.85);
        x.globalAlpha = 1;
      }

      // on the radar, the name's own light is the start
      if (from) return;
      x.fillStyle = "rgba(255,255,255,.22)";
      x.beginPath();
      x.arc(X0, y0, 10, 0, 7);
      x.fill();
      x.fillStyle = "#fff";
      x.beginPath();
      x.arc(X0, y0, 4.5, 0, 7);
      x.fill();
      const near = n.before.slice(Math.floor(n.before.length * (small ? 0.1 : 0.45)));
      say(usd(base), font(620, (small ? 14 : 21) * S), "#fff", X0 - 14, Math.max(24, Math.min(y0, ...near.map(Y)) - 16), "right");
    };

    redo.current = (fresh) => {
      // wait for the base to turn before the day opens
      if (fresh && !still && t > 0) grow = live.current.at ? -0.4 : 0;
      build();
      draw();
    };
    build();
    draw();
    let seen = true;
    let was = 0;
    const loop = (ms: number) => {
      const dt = Math.min(0.05, (ms - was) / 1000);
      was = ms;
      t += dt;
      // hold for the radar's names, but not for long
      if (small || live.current.at || t > 4) grow = Math.min(1, grow + dt / 1.8);
      draw();
      raf = seen ? requestAnimationFrame(loop) : 0;
    };
    const ro = new ResizeObserver(() => redo.current(false));
    ro.observe(box);
    const io = new IntersectionObserver(([e]) => {
      seen = e.isIntersecting;
      if (seen && !raf && !still) raf = requestAnimationFrame(loop);
    });
    io.observe(box);
    const slide = (e: PointerEvent) => {
      const r = box.getBoundingClientRect();
      const u = (((e.clientX - r.left) / r.width) * W - X0) / (X1 - X0);
      hand = u < 0 || u > 1.05 ? null : Math.min(1, u);
      if (still) draw();
    };
    const leave = () => {
      hand = null;
      if (still) draw();
    };
    // the radar lies under this, so listen on what holds them both
    const stage = box.parentElement ?? box;
    stage.addEventListener("pointermove", slide);
    stage.addEventListener("pointerdown", slide);
    stage.addEventListener("pointerleave", leave);
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      stage.removeEventListener("pointermove", slide);
      stage.removeEventListener("pointerdown", slide);
      stage.removeEventListener("pointerleave", leave);
      redo.current = () => {};
    };
  }, []);

  const { name: n, play: p, day } = scene;
  const label = n.base
    ? `${n.ticker} closed at ${usd(n.base)}. ${n.move_pct ? `A likely range for ${day} is ${usd(n.base * (1 - n.move_pct / 100))} to ${usd(n.base * (1 + n.move_pct / 100))}. ` : ""}${p ? `Target ${usd(p.target)}, stop ${usd(p.stop)}.` : ""}`
    : n.ticker;
  return <canvas ref={ref} role="img" aria-label={label} />;
}

/** The company's own icon from our market data, in the radar's metal. Funds have none, so they get a light. */
function Crest({ ticker, up }: { ticker: string; up: boolean | null }) {
  const [bare, setBare] = useState<string | null>(null);
  return (
    <span className={`nhc-crest ${up == null ? "nhc-is-mixed" : up ? "nhc-is-bullish" : "nhc-is-bearish"}`} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions */}
      {bare === ticker ? <i /> : <img key={ticker} src={`/api/market/nighthawk/icon?t=${ticker}`} alt="" onError={() => setBare(ticker)} />}
    </span>
  );
}

const leans = (bull: number | null) => (bull == null ? "No clear side" : bull >= 50 ? `${bull}% bullish` : `${100 - bull}% bearish`);

/** Night Hawk's job in one screen: what it picked for the next session, and how far that day could go. */
export function PlayAhead({ radar, live }: { radar: RadarPayload | undefined; live: Set<string> }) {
  const { tonight, checking } = useTonight();
  const [chosen, setChosen] = useState<string | null>(null);
  const extra = (tonight?.plays ?? []).map(({ p }) => p.ticker).join(",");
  const { data, error } = useSWR<TomorrowPayload>(`/api/market/nighthawk/tomorrow?for=${tonight?.ymd ?? ""}&also=${extra}`, getJson, {
    refreshInterval: (d) => (d && d.day === d.today ? 20_000 : 120_000),
    keepPreviousData: true,
  });
  const { data: record } = useSWR<Record90>("/api/market/nighthawk/record?days=90", getJson, { refreshInterval: 600_000 });
  const plays = useMemo(() => (data ? playsOf(tonight, data.day) : new Map<string, Play>()), [tonight, data]);
  // Plays first, in Night Hawk's own order.
  const names = useMemo(() => {
    const order = [...plays.keys()];
    const rank = (t: string) => (order.includes(t) ? order.indexOf(t) : 99);
    return [...(data?.names ?? [])].filter((n) => n.base).sort((a, b) => rank(a.ticker) - rank(b.ticker));
  }, [data, plays]);
  // The radar carries SPX; SPY stands in for its next day.
  const n = names.find((v) => v.ticker === (chosen === "SPX" ? "SPY" : chosen)) ?? names[0] ?? null;
  const spot = n?.ticker === "SPY" ? "SPX" : (n?.ticker ?? null);
  const onRadar = radar?.tickers.find((t) => t.ticker === spot) ?? null;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const play = (n && plays.get(n.ticker)) ?? null;
  const anchor = useCallback((x: number, y: number) => setAt({ x, y }), []);
  const scene = useMemo<Scene | null>(() => {
    if (!n?.base || !data) return null;
    const name = (ymd: string) => (ymd === data.today ? "Today" : weekday(ymd));
    return {
      name: n,
      play,
      gains: play?.option ? [optionChange(play.option, n.base, play.target), optionChange(play.option, n.base, play.stop)] : [null, null],
      prev: name(data.prev),
      day: name(data.day),
      minutes: data.minutes,
      at,
    };
  }, [n, play, data, at]);

  // The picture needs prices. If they won't load, the play itself still shows.
  if (!scene || !n || !data) {
    return (
      <section className="nhc-pan nhc-ah" aria-label="Night Hawk radar">
        {error ? <TonightPlays /> : null}
        <div className="nhc-ah-stage nhc-ah-alone">
          <MagRadar tickers={radar?.tickers ?? []} live={live} latest={radar?.signals[0] ?? null} picked={null} onPick={setChosen} onAnchor={anchor} />
        </div>
      </section>
    );
  }

  const day = scene.day === "Today" ? "today" : scene.day;
  const graded = record?.segments?.current?.scoreable ?? 0;
  const won = graded && record?.profitable_rate_edge_pct != null ? Math.round((record.profitable_rate_edge_pct / 100) * graded) : null;
  // Two things big, the rest small: what to buy and what it costs, or where it closed and how far it could move.
  const now = play?.now && data.day === data.today ? play.now : null;
  const main: [string, string][] = play
    ? [["Buy", play.contract], ...(now ? ([["Option now", usd(now)]] as [string, string][]) : play.paid ? ([["Cost when picked", usd(play.paid)]] as [string, string][]) : [])]
    : [["Last close", usd(n.base!)], ...(n.move_pct ? ([["Likely move", `±${n.move_pct}%`]] as [string, string][]) : [])];
  const top = onRadar?.marks.reduce<(typeof onRadar.marks)[number] | null>((b, m) => (m.usd > (b?.usd ?? 0) ? m : b), null);
  const rest: [string, string][] = play
    ? [
        ["Last close", usd(n.base!)],
        ...(now && play.paid ? ([["Cost when picked", usd(play.paid)]] as [string, string][]) : []),
        ["Buy between", play.low === play.high ? usd(play.low) : `${usd(play.low)} to ${usd(play.high)}`],
        ["Grade", play.grade],
        // This counts the stock, from a fill at the edge of the buy zone to the close. It says nothing about the option.
        ...(won != null ? ([["Plays that went our way", `${won} of ${graded} in 90 days`]] as [string, string][]) : []),
      ]
    : [
        ["Money leans", leans(n.bull_pct)],
        ...(onRadar && onRadar.pace > 0 ? ([["Options money", `${money(onRadar.pace)} an hour`]] as [string, string][]) : []),
        ...(top ? ([["Biggest trade", `${money(top.usd)} ${top.contract}`]] as [string, string][]) : []),
      ];
  const list = (items: [string, string][], name: string) => (
    <dl className={name}>
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
  const why = play
    ? play.why
    : checking
      ? "Night Hawk's plays are slow to load. This updates on its own."
      : plays.size
      ? `Night Hawk scanned ${n.ticker} and passed.${chosen === "SPX" ? " SPY stands in for SPX here." : ""}`
      : tonight?.ymd === data.day
        ? `Nothing passed every check for ${day}.`
        : `No plays for ${day} yet. Night Hawk picks in the evening.`;

  return (
    <section className="nhc-pan nhc-ah" aria-label={`Night Hawk for ${day}`}>
      <header>
        <div>
          <p>{play ? `Night Hawk's play for ${day}` : checking ? `Loading the play for ${day}` : `No play for ${day}`}</p>
          <div className="nhc-title">
            <Crest ticker={n.ticker} up={play ? play.up : null} />
            <h2 className={n.ticker.length > 4 ? "nhc-long" : undefined}>{n.ticker}</h2>
            {play ? (
              <div className={`nhc-way ${play.up ? "nhc-is-bullish" : "nhc-is-bearish"}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d={play.up ? "M6 18 18 6M8.5 6H18v9.5" : "M6 6l12 12M18 8.5V18H8.5"} />
                </svg>
                <p>
                  <b>{play.up ? "Up" : "Down"}</b>
                  <span>
                    {pctTo(n.base!, play.target)}<em> to target</em>
                  </span>
                </p>
              </div>
            ) : null}
          </div>
        </div>
        {/* room for a play's facts, which are the longest, so a phone's page stays put too */}
        <div className="nhc-ah-facts" style={{ ["--rows" as string]: plays.size ? 4 + (data.day === data.today && [...plays.values()].some((p) => p.now && p.paid) ? 1 : 0) : 3 }}>
          {list(main, "nhc-ah-main")}
          {list(rest, "nhc-ah-rest")}
        </div>
        <div className="nhc-ah-say">
          <div>
            <p>{why}</p>
            {play?.warning ? <p className="ntp-card__warn">{play.warning}</p> : null}
          </div>
          {/* every play's words hold their room, so the page stays put when another name is tapped */}
          {[...plays].map(([t, p]) =>
            p === play ? null : (
              <div key={t} aria-hidden="true">
                <p>{p.why}</p>
                {p.warning ? <p className="ntp-card__warn">{p.warning}</p> : null}
              </div>
            ),
          )}
        </div>
      </header>
      {plays.size > 1 ? (
        <nav aria-label="Night Hawk's plays">
          {[...plays].map(([t, p]) => (
            <button key={t} type="button" aria-pressed={t === n.ticker} onClick={() => setChosen(t)}>
              {t} <span className={p.up ? "nhc-up" : "nhc-dn"}>{p.up ? "up" : "down"}</span>
            </button>
          ))}
        </nav>
      ) : null}
      <div className="nhc-ah-stage">
        <MagRadar tickers={radar?.tickers ?? []} live={live} latest={radar?.signals[0] ?? null} picked={onRadar?.ticker ?? null} onPick={setChosen} onAnchor={anchor} />
        <div className="nhc-ah-fan">
          <Future scene={scene} />
        </div>
      </div>
      <p className="nhc-ah-foot">
        Tap any name to see its day. The lines show how far {day} could go, based on {n.move_from === "options" ? "option prices" : "how much this stock has moved lately"}. They are not a forecast, and option gains are estimates. Not financial advice.
      </p>
    </section>
  );
}
