"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { parseOptionsContract } from "@/features/nighthawk/lib/option-contract-parse";
import { publishedAtRef } from "@/features/nighthawk/lib/legacy-play-contract";
import { isTradingDayEt } from "@/features/nighthawk/lib/session";
import { playLevels, type Tonight } from "@/features/nighthawk/hooks/useTonight";
import { NIGHT, optionChange, plainWhy, reachChance, spread, type OptionPlay, type TomorrowName, type TomorrowPayload } from "@/lib/nighthawk/tomorrow-build";
import { CompanyIcon } from "./CompanyIcon";

type Rgb = [number, number, number];
const UP: Rgb = [61, 220, 151];
const DN: Rgb = [255, 92, 108];
const ICE: Rgb = [196, 208, 232];
const DIM: Rgb = [104, 122, 160];
const GROUND = "#07090e";
const ink = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

const usd = (n: number) => `$${n.toFixed(2)}`;
const odd = (n: number) => `${n < 1 ? "under 1" : Math.round(n)}% chance`;
const chance = (n: number) => odd(n).toUpperCase();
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
type Scene = { name: TomorrowName; play: Play | null; gains: [number | null, number | null]; odds: [number | null, number | null]; prev: string; day: string; minutes: number };

/**
 * The session before on the left, the one coming on the right. The threads are the ways the day could
 * go, spread by the move the options market is pricing in. A play draws its path, target and stop into
 * them, and once the day opens the real price draws itself over the top.
 */
function Future({ scene, scan }: { scene: Scene; scan: TomorrowName[] | null }) {
  const probe = useRef(scan);
  useEffect(() => {
    probe.current = scan;
  }, [scan]);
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
    let X0 = 0;
    let X1 = 0;
    let Y = (v: number) => v;
    let threads: Thread[] = [];
    let grow = still ? 1 : 0;
    let t = 0;
    let hand: number | null = null;
    let raf = 0;

    const build = () => {
      const { name: n, play: p } = live.current;
      const r = box.getBoundingClientRect();
      D = Math.min(window.devicePixelRatio || 1, 2);
      W = r.width;
      H = r.height;
      if (W < 50 || H < 50 || !n.base) return;
      cv.width = layers[0].width = Math.round(W * D);
      cv.height = layers[0].height = Math.round(H * D);
      for (const [i, k] of [[1, 4], [2, 16]]) {
        layers[i].width = Math.max(1, Math.round((W * D) / k));
        layers[i].height = Math.max(1, Math.round((H * D) / k));
      }
      small = W < 720;
      S = W > 3400 ? 1.55 : W > 2100 ? 1.25 : 1;
      const base = n.base;
      const sd = ((n.move_pct ?? 0) / 100) * base;
      X0 = W * (small ? 0.22 : 0.2);
      X1 = W - (small ? 92 : 250 * S);
      const prices = [...n.before, ...n.day.map((d) => d[1]), ...(p ? [p.stop - sd * 0.3, p.target + sd * 0.4] : []), base - sd * 2.5, base + sd * 2.5];
      const lo = Math.min(...prices);
      const hi = Math.max(...prices);
      Y = (v) => H * 0.06 + ((hi - v) / (hi - lo || 1)) * (H * 0.82);

      let seed = 97 + n.ticker.charCodeAt(0) * 31 + n.ticker.charCodeAt(1);
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const count = sd > 0 ? (small ? 190 : 420) : 0;
      threads = Array.from({ length: count }, (_, i) => {
        const z = quantile((i + 0.5) / count);
        const wave = [0, 1, 2].map(() => (rnd() + rnd() + rnd() - 1.5) * 0.22);
        const pts: [number, number][] = [];
        for (let k = 0; k <= 64; k++) {
          const u = (k / 64) ** 1.5;
          pts.push([X0 + (X1 - X0) * u, Y(base + sd * (z * spread(u) + wave.reduce((s, g, m) => s + (g * Math.sin((m + 1) * Math.PI * u)) / (m + 1), 0)))]);
        }
        const ours = p ? z > 0 === p.up : true;
        return { pts, c: p && ours ? (p.up ? UP : DN) : DIM, ours, speed: rnd(), at: rnd() };
      });

      const g = layers[0].getContext("2d");
      const a = layers[1].getContext("2d");
      const b = layers[2].getContext("2d");
      if (!g || !a || !b) return;
      g.setTransform(D, 0, 0, D, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = "lighter";
      threads.forEach((q, i) => {
        const z = Math.abs(quantile((i + 0.5) / count));
        const s = (0.1 + Math.min(1, z * 0.8) * 0.34) * (0.55 + q.speed * 0.8) * (!p ? 0.95 : q.ours ? 1.15 : 0.62);
        const c = g.createLinearGradient(X0, 0, X1, 0);
        c.addColorStop(0, ink(q.c, 0.05));
        c.addColorStop(0.06, ink(q.c, s * 0.35));
        c.addColorStop(0.3, ink(q.c, s));
        c.addColorStop(0.8, ink(q.c, s));
        c.addColorStop(1, ink(q.c, 0));
        g.strokeStyle = c;
        g.lineWidth = 1;
        g.beginPath();
        q.pts.forEach((o, k) => (k ? g.lineTo(o[0], o[1]) : g.moveTo(o[0], o[1])));
        g.stroke();
      });
      // Glow: the threads shrunk until they blur, laid back over themselves as light.
      a.globalCompositeOperation = b.globalCompositeOperation = "copy";
      a.imageSmoothingQuality = b.imageSmoothingQuality = g.imageSmoothingQuality = "high";
      a.drawImage(layers[0], 0, 0, layers[1].width, layers[1].height);
      b.drawImage(layers[1], 0, 0, layers[2].width, layers[2].height);
      g.globalAlpha = 0.35;
      g.drawImage(layers[1], 0, 0, W, H);
      g.globalAlpha = 0.55;
      g.drawImage(layers[2], 0, 0, W, H);
      g.globalAlpha = 1;
    };

    const say = (s: string, f: string, c: string, px: number, py: number, al: CanvasTextAlign = "left") => {
      x.font = f;
      x.textAlign = al;
      x.fillStyle = c;
      x.fillText(s, px, py);
    };

    // On arrival: each name's last session and likely range, laid over the last one, all from one starting point.
    let count = 0;
    let since = 0;
    const sweep = (names: TomorrowName[], base: number, y0: number) => {
      if (names.length !== count) {
        count = names.length;
        since = t;
      }
      const into = 1 - (1 - Math.min(1, (t - since) / 0.16)) ** 3;
      names.forEach((m, i) => {
        if (!m.base) return;
        const now = i === names.length - 1;
        const k = base / m.base;
        const sd = ((m.move_pct ?? 0) / 100) * base;
        const reach = now ? into : 1;
        const c = m.bull_pct == null ? ICE : m.bull_pct >= 50 ? UP : DN;
        const cone = (z: number) => {
          for (let j = 0; j <= 40; j++) {
            const u = ((z > 0 ? j : 40 - j) / 40) ** 2;
            const q: [number, number] = [X0 + (X1 - X0) * u * reach, Y(base + z * sd * spread(u * reach))];
            if (j || z < 0) x.lineTo(q[0], q[1]);
            else x.moveTo(q[0], q[1]);
          }
        };
        x.beginPath();
        cone(1);
        cone(-1);
        x.fillStyle = ink(c, now ? 0.16 : 0.035);
        x.fill();
        x.strokeStyle = ink(c, now ? 0.95 : 0.24);
        x.lineWidth = now ? 2 : 1;
        x.stroke();
        x.beginPath();
        m.before.forEach((v, j) => {
          const px = (j / Math.max(1, m.before.length - 1)) * X0;
          if (j) x.lineTo(px, Y(v * k));
          else x.moveTo(px, Y(v * k));
        });
        x.strokeStyle = ink(ICE, now ? 0.95 : 0.12);
        x.stroke();
      });
      x.fillStyle = "#fff";
      x.beginPath();
      x.arc(X0, y0, 5, 0, 7);
      x.fill();
    };

    const draw = () => {
      const { name: n, play: p, odds, prev, day, minutes } = live.current;
      if (!n.base || W < 50) return;
      const base = n.base;
      const sd = ((n.move_pct ?? 0) / 100) * base;
      const y0 = Y(base);
      const open = 1 - (1 - grow) ** 3;
      const late = Math.max(0, (grow - 0.55) / 0.45);
      const at = (u: number) => X0 + (X1 - X0) * u;
      const when = (m: number) => NIGHT + Math.min(1, m / minutes) * (1 - NIGHT);
      x.setTransform(D, 0, 0, D, 0, 0);
      x.globalAlpha = 1;
      x.globalCompositeOperation = "source-over";
      x.fillStyle = GROUND;
      x.fillRect(0, 0, W, H);
      if (probe.current) {
        sweep(probe.current, base, y0);
        return;
      }

      // the day to come, opening
      x.save();
      x.beginPath();
      x.rect(X0 - 2, 0, (X1 - X0) * open + 2, H);
      x.clip();
      x.globalCompositeOperation = "lighter";
      x.drawImage(layers[0], 0, 0, W, H);
      if (!still) {
        for (const q of threads) {
          if (q.speed > (q.ours ? 0.34 : 0.1)) continue;
          const u = (t * (0.1 + q.speed * 0.25) + q.at) % 1;
          const i = Math.floor(u * 64);
          if (i < 9) continue;
          const a = q.pts[i - 4];
          const b = q.pts[i];
          const g = x.createLinearGradient(a[0], 0, b[0], 0);
          g.addColorStop(0, ink(q.c, 0));
          g.addColorStop(1, ink([255, 255, 255], 0.8 * Math.min(1, (1 - u) * 5)));
          x.strokeStyle = g;
          x.lineWidth = 1.4;
          x.beginPath();
          x.moveTo(a[0], a[1]);
          for (let j = i - 3; j <= i; j++) x.lineTo(q.pts[j][0], q.pts[j][1]);
          x.stroke();
        }
      }
      x.restore();

      // the session before
      const pad = small ? 8 : 14;
      const bx = (i: number) => pad + (i / Math.max(1, n.before.length - 1)) * (X0 - pad);
      if (n.before.length > 1) {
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
        for (let k = -58; k < 58; k++) {
          const z = k / 20;
          const w = 62 * S * a * Math.exp((-z * z) / 2);
          const c = p && z >= 0 === p.up ? (p.up ? UP : DN) : DIM;
          const top = Y(base + (z + 0.05) * sd);
          const g = x.createLinearGradient(X1, 0, X1 + w + 1, 0);
          g.addColorStop(0, ink(c, 0.1));
          g.addColorStop(1, ink(c, 0.5));
          x.fillStyle = g;
          x.fillRect(X1 + 2, top, w, Y(base + z * sd) - top - 1);
        }
      }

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
      const f = (small ? 12 : 13.5) * S;
      const foot = H * 0.965;
      say(prev.toUpperCase(), font(600, f), "#7d879b", X0 - 12, foot, "right");
      say(day.toUpperCase(), font(700, f), "#fff", X0 + 12, foot);
      if (!small) {
        for (const m of minutes > 300 ? [0, 150, 270, minutes] : [0, 90, minutes]) {
          const px = at(when(m));
          if (px - X0 > 130 * S) say(clock(m), font(500, f), "#7d879b", px, foot, m === minutes ? "right" : "center");
        }
      }

      const lx = X1 + (small ? 10 : 86 * S);
      const big = (small ? 14 : 22) * S;
      const note = (small ? 11.5 : 13) * S;
      if (p) {
        x.globalAlpha = late;
        const yt = Y(p.target);
        const ys = Y(p.stop);
        const y1 = Y(p.high);
        const y2 = Y(p.low);
        const z = x.createLinearGradient(X0, 0, X1, 0);
        z.addColorStop(0, ink([255, 255, 255], 0.12));
        z.addColorStop(1, ink([255, 255, 255], 0.04));
        x.fillStyle = z;
        x.fillRect(X0, y1, X1 - X0, Math.max(2, y2 - y1));
        x.setLineDash([2, 6]);
        x.lineWidth = 1.5;
        for (const [yy, c] of [[yt, UP], [ys, DN]] as [number, Rgb][]) {
          x.strokeStyle = ink(c, 0.75);
          x.beginPath();
          x.moveTo(X0, yy);
          x.lineTo(X1 + (small ? 0 : 72 * S), yy);
          x.stroke();
        }
        x.setLineDash([]);
        // the play's path, with dark either side so the threads never swallow it
        const way = (u: number): [number, number] => {
          const w = 1 - u;
          return [w ** 3 * X0 + 3 * w * w * u * at(0.42) + 3 * w * u * u * at(0.62) + u ** 3 * X1, w ** 3 * y0 + 3 * w * w * u * (y0 + (yt - y0) * 0.02) + 3 * w * u * u * (yt + (y0 - yt) * 0.06) + u ** 3 * yt];
        };
        x.lineCap = "round";
        const faint = n.day.length > 0;
        for (const [w, c] of [[13, "rgba(7,9,14,.62)"], [faint ? 2.4 : 3.6, faint ? "rgba(255,255,255,.55)" : "#fff"]] as [number, string][]) {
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
        x.fillStyle = ink(p.up ? UP : DN, 0.3);
        x.beginPath();
        x.arc(q[0], q[1], 13 + Math.sin(t * 3) * 3, 0, 7);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(q[0], q[1], 5.5, 0, 7);
        x.fill();
        for (const [name, price, yy, c, odd] of [["TARGET", p.target, yt, "rgb(130,245,190)", odds[0]], ["STOP", p.stop, ys, "rgb(255,140,150)", odds[1]]] as [string, number, number, string, number | null][]) {
          say(name, font(600, note), "#b9c2d3", lx, yy - big * 0.8);
          say(usd(price), font(700, big), c, lx, yy + big * 0.34);
          if (odd != null) say(small ? chance(odd).replace("UNDER ", "<") : chance(odd), font(600, note), "#b9c2d3", lx, yy + big * 1.35);
        }
        x.globalAlpha = 1;
      } else if (sd > 0) {
        x.globalAlpha = late;
        for (const k of [1, -1]) say(usd(base + sd * k), font(700, big * 0.86), "#e6ebf5", lx, Y(base + sd * k) + 6);
        if (!small) say("LIKELY RANGE", font(600, note), "#b9c2d3", lx, y0 + 5);
        x.globalAlpha = 1;
      }

      // what has really happened so far
      const last = n.day.at(-1);
      if (last) {
        for (const [w, c] of [[9, "rgba(7,9,14,.7)"], [2.6, "#fff"]] as [number, string][]) {
          x.beginPath();
          x.moveTo(X0, y0);
          for (const [m, price] of n.day) x.lineTo(at(when(m)), Y(price));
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
        x.font = font(700, size);
        x.textAlign = al;
        x.strokeStyle = "rgba(7,9,14,.85)";
        x.lineWidth = 7;
        x.strokeText(usd(last[1]), px, py - 20);
        say(usd(last[1]), font(700, size), "#fff", px, py - 20, al);
      }

      // moving through the day
      const auto = last || still ? 2 : (t * 0.055) % 1.3;
      const u = hand ?? auto;
      if (grow > 0.95 && u <= 1 && sd > 0) {
        const a = hand == null ? Math.max(0, Math.min(1, u * 12, (1.06 - u) * 10)) : 1;
        const half = sd * spread(u);
        const px = at(u);
        x.globalAlpha = a;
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
        const one = u < NIGHT ? "OVERNIGHT" : clock(((u - NIGHT) / (1 - NIGHT)) * minutes);
        const two = `${usd(base - half)} to ${usd(base + half)}`;
        const s = (small ? 12 : 14.5) * S;
        x.font = font(700, s);
        const w = x.measureText(two).width + 28;
        const left = Math.max(X0 + 8, Math.min(X1 - w - 4, px - w / 2));
        const top = H * 0.76;
        x.fillStyle = "rgba(20,25,36,.95)";
        x.beginPath();
        x.roundRect(left, top, w, s * 3.7, 10);
        x.fill();
        say(one, font(500, s * 0.86), "#9aa5ba", left + 14, top + s * 1.45);
        say(two, font(700, s), "#fff", left + 14, top + s * 2.85);
        x.globalAlpha = 1;
      }

      x.fillStyle = "rgba(255,255,255,.22)";
      x.beginPath();
      x.arc(X0, y0, 10, 0, 7);
      x.fill();
      x.fillStyle = "#fff";
      x.beginPath();
      x.arc(X0, y0, 4.5, 0, 7);
      x.fill();
      const near = n.before.slice(Math.floor(n.before.length * (small ? 0.1 : 0.45)));
      say(usd(base), font(700, (small ? 14 : 21) * S), "#fff", X0 - 14, Math.max(24, Math.min(y0, ...near.map(Y)) - 16), "right");
    };

    redo.current = (fresh) => {
      if (fresh && !still) grow = 0;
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
      grow = probe.current ? 0 : Math.min(1, grow + dt / 1.8);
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
      const u = (e.clientX - box.getBoundingClientRect().left - X0) / (X1 - X0);
      hand = u < 0 || u > 1.05 ? null : Math.min(1, u);
      if (still) draw();
    };
    const leave = () => {
      hand = null;
      if (still) draw();
    };
    box.addEventListener("pointermove", slide);
    box.addEventListener("pointerdown", slide);
    box.addEventListener("pointerleave", leave);
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      box.removeEventListener("pointermove", slide);
      box.removeEventListener("pointerdown", slide);
      box.removeEventListener("pointerleave", leave);
      redo.current = () => {};
    };
  }, []);

  const { name: n, play: p, day } = scene;
  const label = n.base
    ? `${n.ticker} closed at ${usd(n.base)}. ${n.move_pct ? `A likely range for ${day} is ${usd(n.base * (1 - n.move_pct / 100))} to ${usd(n.base * (1 + n.move_pct / 100))}. ` : ""}${p ? `Target ${usd(p.target)}, stop ${usd(p.stop)}.` : ""}`
    : n.ticker;
  return <canvas ref={ref} role="img" aria-label={label} />;
}

const leans = (bull: number | null) => (bull == null ? "No clear side" : bull >= 50 ? `${bull}% bullish` : `${100 - bull}% bearish`);

function Small({ n, play }: { n: TomorrowName; play: Play | null }) {
  if (!n.base || n.before.length < 2) return <svg viewBox="0 0 100 44" aria-hidden="true" />;
  const sd = ((n.move_pct ?? 0) / 100) * n.base;
  const lo = Math.min(...n.before, n.base - sd * 1.3);
  const hi = Math.max(...n.before, n.base + sd * 1.3);
  const y = (v: number) => (((hi - v) / (hi - lo || 1)) * 44).toFixed(1);
  return (
    <svg viewBox="0 0 100 44" preserveAspectRatio="none" aria-hidden="true">
      {sd ? <path d={`M50 ${y(n.base)}L100 ${y(n.base + sd)}V${y(n.base - sd)}Z`} className={play ? (play.up ? "nhc-t-up" : "nhc-t-dn") : "nhc-t-no"} /> : null}
      <polyline points={n.before.map((v, i) => `${((i / (n.before.length - 1)) * 50).toFixed(1)},${y(v)}`).join(" ")} />
    </svg>
  );
}

/** The arrival scan plays once per page load. */
let arrived = false;
const STEP_MS = 210;
const HOLD_MS = 10_000;

/** Night Hawk's job in one screen: what it picked for the next session, and how far that day could go. */
export function TomorrowView({ tonight, checking, onPick }: { tonight: Tonight | null; checking: boolean; onPick: (ticker: string) => void }) {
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
  const n = names.find((v) => v.ticker === chosen) ?? names[0] ?? null;
  const play = (n && plays.get(n.ticker)) ?? null;
  const [step, setStep] = useState(() => (arrived ? 99 : 0));
  const total = names.length;
  const scanning = total > 0 && step < total;
  useEffect(() => {
    if (!total) return;
    if (!scanning || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      arrived = true;
      setStep(99);
      return;
    }
    // Hold on the last name until the plays are in, so the scan never lands on "no play" by mistake.
    const id = setTimeout(() => setStep((v) => v + 1), checking && step === total - 1 ? HOLD_MS : STEP_MS);
    return () => clearTimeout(id);
  }, [total, scanning, step, checking]);
  // Runs in from the far end, so it finishes on the name Night Hawk picked.
  const scan = useMemo(() => (scanning ? names.slice(total - 1 - step).reverse() : null), [scanning, names, total, step]);
  const scene = useMemo<Scene | null>(() => {
    if (!n?.base || !data) return null;
    const name = (ymd: string) => (ymd === data.today ? "Today" : weekday(ymd));
    return {
      name: n,
      play,
      gains: play?.option ? [optionChange(play.option, n.base, play.target), optionChange(play.option, n.base, play.stop)] : [null, null],
      odds: play && n.move_pct ? [reachChance(n.base, play.target, n.move_pct), reachChance(n.base, play.stop, n.move_pct)] : [null, null],
      prev: name(data.prev),
      day: name(data.day),
      minutes: data.minutes,
    };
  }, [n, play, data]);

  if (!scene || !n || !data) return <p className="nhc-lead nhc-tm-wait">{error ? "Can't load the next session right now. It tries again on its own." : "Looking ahead…"}</p>;

  const day = scene.day === "Today" ? "today" : scene.day;
  const graded = record?.segments?.current?.scoreable ?? 0;
  const won = graded && record?.profitable_rate_edge_pct != null ? Math.round((record.profitable_rate_edge_pct / 100) * graded) : null;
  const facts: [string, string][] = play
    ? [
        ["Buy", play.contract],
        ...(play.paid ? ([["Cost when picked", usd(play.paid)]] as [string, string][]) : []),
        ...(play.now && data.day === data.today ? ([["Option now", usd(play.now)]] as [string, string][]) : []),
        ["Buy between", play.low === play.high ? usd(play.low) : `${usd(play.low)} - ${usd(play.high)}`],
        ["Grade", play.grade],
      ]
    : [
        ["Last close", usd(n.base!)],
        ["Money leans", leans(n.bull_pct)],
      ];
  const head = scan?.at(-1) ?? n;
  // This counts the stock, from a fill at the edge of the buy zone to the close. It says nothing about the option.
  if (won != null) facts.push(["Stock went our way, 90 days", `${won} of ${graded}`]);
  const why = play
    ? play.why
    : checking
      ? "Night Hawk's plays are slow to load. This updates on its own."
      : plays.size
      ? `Night Hawk scanned ${n.ticker} and passed.`
      : tonight?.ymd === data.day
        ? `Nothing passed every check for ${day}.`
        : `No plays for ${day} yet. Night Hawk picks in the evening.`;

  return (
    <section className="nhc-tm" aria-label={`Night Hawk for ${day}`}>
      <header data-scan={scanning || undefined}>
        <div className="nhc-tm-call">
          <CompanyIcon key={head.ticker} ticker={head.ticker} />
          <div>
            <p>{scanning ? `Scanning ${step + 1} of ${total}` : play ? `Night Hawk's play for ${day}` : checking ? `Loading the play for ${day}` : `No play for ${day}`}</p>
            <h2>
              {head.ticker} {play && !scanning ? <span className={play.up ? "nhc-up" : "nhc-dn"}>{play.up ? "UP" : "DOWN"}</span> : null}
            </h2>
          </div>
        </div>
        <ul>
          {play
            ? ([["nhc-up", "target", play.target], ["nhc-dn", "stop", play.stop]] as const).map(([tone, word, level], i) =>
                scene.gains[i] == null ? null : (
                  <li key={word}>
                    <b className={tone}>{signed(scene.gains[i]!)}</b>
                    <span>
                      on the option at the {usd(level)} {word}
                      {scene.odds[i] == null ? "" : `, ${odd(scene.odds[i]!)}`}
                    </span>
                  </li>
                ),
              )
            : n.move_pct
              ? (
                  <li>
                    <b>±{n.move_pct}%</b>
                    <span>likely move {day}</span>
                  </li>
                )
              : null}
        </ul>
        <p>{why}</p>
        <dl>
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </header>
      <div className="nhc-tm-stage">
        <Future scene={scene} scan={scan} />
      </div>
      <nav aria-label="Names scanned">
        {names.map((v, i) => {
          const p = plays.get(v.ticker) ?? null;
          const price = <em>{usd(v.day.at(-1)?.[1] ?? v.base!)}</em>;
          const gain = p?.option ? optionChange(p.option, v.base!, p.target) : null;
          return (
            <button
              key={v.ticker}
              type="button"
              className={p ? (p.up ? "nhc-pick-up" : "nhc-pick-dn") : undefined}
              data-scan={!scanning ? undefined : i === total - 1 - step ? "now" : i < total - 1 - step ? "wait" : undefined}
              aria-pressed={!scanning && v.ticker === n.ticker}
              onClick={() => {
                setStep(99);
                setChosen(v.ticker);
                onPick(v.ticker);
              }}
            >
              <span>
                <CompanyIcon ticker={v.ticker} />
                <b>{v.ticker}</b>
                {p ? price : null}
              </span>
              <Small n={v} play={p} />
              <span>
                {p ? <strong className={p.up ? "nhc-up" : "nhc-dn"}>{`${p.up ? "Up" : "Down"}${gain == null ? "" : ` ${signed(gain)}`}`}</strong> : price}
                <small>{v.bull_pct == null ? "Mixed" : leans(v.bull_pct).replace("ish", "")}</small>
              </span>
              <i className="nhc-tilt" aria-hidden="true">
                {v.bull_pct == null ? null : <i className={v.bull_pct >= 50 ? "nhc-b-up" : "nhc-b-dn"} style={{ width: `${Math.abs(v.bull_pct - 50)}%`, [v.bull_pct >= 50 ? "left" : "right"]: "50%" }} />}
              </i>
            </button>
          );
        })}
      </nav>
      <p className="nhc-foot">
        Threads show how far {day} could go, from {n.move_from === "options" ? "the move option prices are pricing in" : "how much this stock has moved lately"}. They are not a forecast. The chance is how often a move that size happens in one day. Option gains are estimates for the close. Not financial advice.
      </p>
    </section>
  );
}
