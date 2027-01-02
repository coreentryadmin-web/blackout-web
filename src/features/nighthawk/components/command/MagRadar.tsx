"use client";

import { useEffect, useRef } from "react";
import type { Lean, RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "255,107,43";
const UP = "52,211,153";
const DN = "251,113,133";
const NEUTRAL = "203,213,225";
const TAU = Math.PI * 2;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number; due: number };
/** A bit of money on its way in from the edge to its name. */
type Spark = { b: Blip; k: number; off: number; speed: number; c: string };
type Ripple = { ang: number; r: number; k: number; c: string };

const reach = (heat: number) => 0.52 + heat * 0.36;
const tone = (b: Lean | RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.max(1, Math.round(n / 1e3))}K`);

/**
 * The Mag 7 + SPX on an orange radar, thrown up as a hologram: thin rings floating over
 * each other, turning against each other, seen from an angle. Each name is a light standing on it: the farther out, the faster options money is hitting it, and its color is the way
 * that money leans (orange when a Night Hawk play is live). Money streams in from the edge to each name,
 * and the sweep wakes a name and calls out its biggest trade. Plain 2D canvas, no graphics library.
 */
export function MagRadar({ tickers, live, latest }: { tickers: RadarTicker[]; live: Set<string>; latest: RadarSignal | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<{ blips: Blip[]; ripples: Ripple[]; live: Set<string>; lastSig: string }>({ blips: [], ripples: [], live: new Set(), lastSig: "" });

  // Keep the names in sync with the latest data without restarting the animation.
  useEffect(() => {
    const st = state.current;
    st.blips = tickers.map((t, i) => {
      const ang = -Math.PI / 2 + ((i + 0.5) * TAU) / Math.max(1, tickers.length);
      const had = st.blips.find((b) => b.t.ticker === t.ticker);
      // Kept as the same object, so money already on its way still lands.
      return had ? Object.assign(had, { t, ang }) : { t, ang, r: reach(t.heat), lit: 0, fire: 0, beat: i * 0.7, due: 0 };
    });
    st.live = live;
  }, [tickers, live]);

  useEffect(() => {
    if (!latest) return;
    const k = `${latest.at}${latest.ticker}${latest.strike}`;
    const st = state.current;
    if (st.lastSig && st.lastSig !== k) {
      const b = st.blips.find((p) => p.t.ticker === latest.ticker);
      if (b) b.fire = 1;
    }
    st.lastSig = k;
  }, [latest]);

  useEffect(() => {
    const cv = ref.current;
    const x = cv?.getContext("2d");
    if (!cv || !x) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const box = cv.parentElement ?? cv;
    const st = state.current;
    const sans = `${getComputedStyle(cv).fontFamily || "Inter"}, system-ui, sans-serif`;
    const mono = `${getComputedStyle(cv).getPropertyValue("--font-jetbrains") || "JetBrains Mono"}, ui-monospace, monospace`;
    const sparks: Spark[] = [];
    let W = 0;
    let H = 0;
    let cx = 0;
    let cy = 0;
    let R = 0;
    let S = 1;

    // One drawn pixel lands on one screen pixel. The page itself is scaled up on very wide screens, so
    // one CSS pixel can be more than one shown.
    const fit = () => {
      const r = box.getBoundingClientRect();
      const zoom = box.clientWidth ? r.width / box.clientWidth : 1;
      const dpr = window.devicePixelRatio || 1;
      const D = Math.min(dpr * zoom, 2.5);
      cv.width = Math.floor((r.width / zoom) * D);
      cv.height = Math.floor((r.height / zoom) * D);
      W = cv.width / D;
      H = cv.height / D;
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      cv.style.left = `${(Math.ceil(r.left * dpr) / dpr - r.left) / zoom}px`;
      x.setTransform(D, 0, 0, D, 0, 0);
      const small = W < 560;
      R = Math.min(W * (small ? 0.415 : 0.405), (H - 110) / 1.5);
      S = Math.max(0.8, Math.min(1.25, R / 340));
      cx = W / 2;
      cy = H / 2 - R * 0.15;
    };

    let spin = 0.2;
    let yaw = 0.2;
    let tilt = 0.98;
    let aimX = 0;
    let aimY = 0;
    let lean = 0;
    let sy = 0;
    let cyw = 1;
    let st1 = 0;
    let ct1 = 1;
    let ang = -2.2;
    let ox = 0;
    let oy = 0;
    /** A point on the base (in dial radii) and its height to a screen point, left in ox and oy. */
    const put = (gx: number, gy: number, h: number) => {
      const X = gx * cyw - gy * sy;
      const Y = gx * sy + gy * cyw;
      const k = 3.1 / (3.1 - Y * st1 - h * ct1);
      ox = cx + X * k * R;
      oy = cy + (Y * ct1 - h * st1) * k * R;
    };
    const polar = (a: number, r: number, h = 0) => put(Math.cos(a) * r, Math.sin(a) * r, h);
    const path = (r: number, h: number, a0 = 0, a1 = TAU, go = false) => {
      const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) / TAU) * 140));
      if (!go) x.beginPath();
      for (let i = 0; i <= n; i++) {
        polar(a0 + ((a1 - a0) * i) / n, r, h);
        if (i || go) x.lineTo(ox, oy);
        else x.moveTo(ox, oy);
      }
    };
    const ring = (r: number, h: number, color: string, width = 1) => {
      path(r, h);
      x.strokeStyle = color;
      x.lineWidth = width;
      x.stroke();
    };
    const spoke = (a: number, r0: number, r1: number, h = 0) => {
      polar(a, r0, h);
      x.beginPath();
      x.moveTo(ox, oy);
      polar(a, r1, h);
      x.lineTo(ox, oy);
      x.stroke();
    };
    const behind = (a: number) => (((ang - a) % TAU) + TAU) % TAU;

    // The floor is a field of points on rings, lit as the sweep goes by.
    const grid: { a: number; r: number }[] = [];
    for (let j = 3; j <= 23; j++) {
      const n = Math.round(j * 5.2);
      for (let i = 0; i < n; i++) grid.push({ a: (i / n) * TAU, r: j / 24 });
    }

    const arcs = (r: number, h: number, turn: number, parts: number, fill: number, color: string, width: number) => {
      x.strokeStyle = color;
      x.lineWidth = width;
      for (let i = 0; i < parts; i++) {
        path(r, h, turn + (i / parts) * TAU, turn + ((i + fill) / parts) * TAU);
        x.stroke();
      }
    };

    /** The hologram: rings floating under the scope, then the scope itself. */
    const base = () => {
      x.globalCompositeOperation = "lighter";
      // light thrown up from below
      put(0, 0, -0.34);
      const g0 = x.createRadialGradient(0, 0, 0, 0, 0, R * 1.1);
      g0.addColorStop(0, `rgba(${HAWK},.3)`);
      g0.addColorStop(0.5, `rgba(${HAWK},.09)`);
      g0.addColorStop(1, `rgba(${HAWK},0)`);
      x.save();
      x.translate(ox, oy);
      x.scale(1, ct1);
      x.fillStyle = g0;
      x.fillRect(-R * 1.2, -R * 1.2, R * 2.4, R * 2.4);
      x.restore();

      const back = -spin * 3;
      ring(0.6, -0.3, `rgba(${HAWK},.4)`, 1);
      arcs(0.66, -0.3, spin * 5, 3, 0.6, `rgba(${HAWK},.75)`, 2 * S);
      ring(0.84, -0.2, `rgba(${HAWK},.28)`, 1);
      arcs(0.88, -0.2, back * 1.6, 36, 0.55, `rgba(${HAWK},.55)`, 2 * S);

      // the compass ring: fine ticks and bearings, turning the other way
      ring(1.07, -0.1, `rgba(${HAWK},.5)`, 1);
      ring(1.17, -0.1, `rgba(${HAWK},.2)`, 1);
      for (let i = 0; i < 240; i++) {
        const a = (i / 240) * TAU + back;
        const near = Math.max(0, 1 - behind(a) / 0.8);
        const big = i % 20 === 0;
        x.strokeStyle = `rgba(255,${Math.round(125 + near * 90)},${Math.round(65 + near * 120)},${Math.min(1, (big ? 0.9 : i % 5 === 0 ? 0.5 : 0.24) + near * 0.55).toFixed(2)})`;
        x.lineWidth = big ? 1.6 * S : 1;
        spoke(a, 1.07, big ? 1.125 : i % 5 === 0 ? 1.1 : 1.088, -0.1);
      }
      arcs(1.21, -0.1, back, 4, 0.34, `rgba(${HAWK},.95)`, 2.2 * S);
      if (W >= 560) {
        x.font = `500 ${Math.round(10 * S)}px ${mono}`;
        x.textAlign = "center";
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * TAU + back;
          polar(a, 1.145, -0.1);
          x.fillStyle = `rgba(255,170,125,${(0.55 + Math.max(0, 1 - behind(a) / 0.8) * 0.45).toFixed(2)})`;
          x.fillText(String(i * 30).padStart(3, "0"), ox, oy + 3);
        }
      }
      // thin struts holding the layers together
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * TAU;
        polar(a, 1, 0);
        const ax = ox;
        const ay = oy;
        polar(a, 0.84, -0.2);
        const st = x.createLinearGradient(ax, ay, ox, oy);
        st.addColorStop(0, `rgba(${HAWK},.42)`);
        st.addColorStop(1, `rgba(${HAWK},0)`);
        x.strokeStyle = st;
        x.lineWidth = 1;
        x.beginPath();
        x.moveTo(ax, ay);
        x.lineTo(ox, oy);
        x.stroke();
      }
      x.globalCompositeOperation = "source-over";

      // the scope: a sheet of black glass
      path(1, 0);
      x.fillStyle = "rgba(6,6,8,.86)";
      x.fill();
      put(0, 0, 0);
      const g = x.createRadialGradient(ox, oy, 0, ox, oy, R * 1.02);
      g.addColorStop(0, `rgba(${HAWK},.1)`);
      g.addColorStop(0.7, `rgba(${HAWK},.015)`);
      g.addColorStop(1, `rgba(${HAWK},.1)`);
      x.fillStyle = g;
      x.fill();
      x.globalCompositeOperation = "lighter";
      for (let i = 1; i <= 26; i++) {
        path(0.965, 0, ang - (i / 26) ** 1.4 * 1.5, ang);
        put(0, 0, 0);
        x.lineTo(ox, oy);
        x.closePath();
        x.fillStyle = `rgba(${HAWK},.017)`;
        x.fill();
      }
      for (const p of grid) {
        const d = behind(p.a);
        const wake = d < 1.9 ? (1 - d / 1.9) ** 2 : 0;
        polar(p.a, p.r);
        x.fillStyle = wake > 0.02 ? `rgba(255,${Math.round(130 + wake * 100)},${Math.round(75 + wake * 130)},${(0.2 + wake * 0.8).toFixed(2)})` : "rgba(255,130,75,.2)";
        const q = (wake > 0.45 ? 2.2 : 1.3) * S;
        x.fillRect(ox - q / 2, oy - q / 2, q, q);
      }
      for (const q of [0.25, 0.5, 0.75]) ring(q, 0, `rgba(${HAWK},.34)`, 1);
      arcs(0.5, 0, spin * 4, 2, 0.16, `rgba(${HAWK},.9)`, 1.6 * S);
      arcs(0.75, 0, back * 1.4, 3, 0.1, `rgba(${HAWK},.9)`, 1.6 * S);
      x.strokeStyle = `rgba(${HAWK},.2)`;
      x.lineWidth = 1;
      for (let i = 0; i < 4; i++) spoke((i / 4) * TAU, 0.13, 0.965);

      // the rim: a band of cells that fire as the sweep goes by
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * TAU;
        const d = behind(a);
        const wake = d < 2.4 ? (1 - d / 2.4) ** 2 : 0;
        x.strokeStyle = `rgba(255,${Math.round(107 + wake * 110)},${Math.round(43 + wake * 150)},${(0.26 + wake * 0.74).toFixed(2)})`;
        x.lineWidth = 4.5 * S;
        path(0.982, 0, a, a + (TAU / 120) * 0.6);
        x.stroke();
      }
      x.shadowColor = `rgb(${HAWK})`;
      x.shadowBlur = 14 * S;
      ring(1, 0, `rgb(${HAWK})`, 1.5 * S);

      // the hand
      polar(ang, 0.975);
      const ex = ox;
      const ey = oy;
      polar(ang, 0.13);
      const hg = x.createLinearGradient(ox, oy, ex, ey);
      hg.addColorStop(0, `rgba(${HAWK},.3)`);
      hg.addColorStop(1, "rgb(255,232,214)");
      x.strokeStyle = hg;
      x.lineWidth = 1.6 * S;
      x.beginPath();
      x.moveTo(ox, oy);
      x.lineTo(ex, ey);
      x.stroke();
      x.shadowBlur = 0;
      x.lineWidth = 1;
      x.globalCompositeOperation = "source-over";
    };

    /** The sweep as a standing sheet of light, brightest along the floor. */
    const curtain = () => {
      const tall = 0.24;
      x.globalCompositeOperation = "lighter";
      for (let i = 0; i < 22; i++) {
        const h = (i / 22) * tall;
        const fade = (1 - i / 22) ** 1.7;
        polar(ang, 0.13, h);
        const ax = ox;
        const ay = oy;
        polar(ang, 0.975, h);
        const g = x.createLinearGradient(ax, ay, ox, oy);
        g.addColorStop(0, `rgba(${HAWK},0)`);
        g.addColorStop(1, `rgba(255,160,110,${(fade * 0.55).toFixed(3)})`);
        x.strokeStyle = g;
        x.lineWidth = 1;
        x.beginPath();
        x.moveTo(ax, ay);
        x.lineTo(ox, oy);
        x.stroke();
      }
      x.globalCompositeOperation = "source-over";
    };

    let before = performance.now();
    const frame = () => {
      const now = performance.now();
      const dt = Math.min(0.06, (now - before) / 1000);
      before = now;
      if (!reduce) {
        // one slow turn of the base every two minutes; the sweep goes round every six seconds
        spin = (spin + (dt * TAU) / 120) % TAU;
        ang = (ang + dt * 1.05) % TAU;
      }
      lean += (aimX * 0.22 - lean) * 0.06;
      tilt += (0.98 + aimY * 0.08 - tilt) * 0.06;
      yaw = spin + lean;
      sy = Math.sin(yaw);
      cyw = Math.cos(yaw);
      st1 = Math.sin(tilt);
      ct1 = Math.cos(tilt);
      x.clearRect(0, 0, W, H);
      if (R <= 20) return;
      base();

      for (const b of st.blips) {
        b.r += (reach(b.t.heat) - b.r) * (1 - Math.exp(-dt * 2));
        if (!reduce && behind(b.ang) < 0.09 && b.lit < 0.9) {
          b.lit = 1;
          st.ripples.push({ ang: b.ang, r: b.r, k: 0, c: st.live.has(b.t.ticker) ? HAWK : tone(b.t.bias) });
        }
        if (b.fire > 0.98) st.ripples.push({ ang: b.ang, r: b.r, k: 0, c: b.t.bias === "bear" ? DN : UP });
        b.lit *= Math.exp(-dt * 0.9);
        b.fire *= Math.exp(-dt * 1.8);
        b.beat += dt * (1.6 + b.t.heat * 5);
        if (reduce || b.t.pace <= 0) continue;
        b.due += dt * (1.5 + b.t.heat * 9);
        while (b.due > 1) {
          b.due -= 1;
          const bull = b.t.bull_pct;
          sparks.push({ b, k: 0, off: (Math.random() - 0.5) * 0.62, speed: 0.34 + Math.random() * 0.3, c: bull == null ? NEUTRAL : Math.random() * 100 < bull ? UP : DN });
        }
      }

      // rings spreading over the face
      for (let i = st.ripples.length - 1; i >= 0; i--) {
        const r = st.ripples[i];
        r.k += dt * 0.9;
        if (r.k > 1) {
          st.ripples.splice(i, 1);
          continue;
        }
        const gx = Math.cos(r.ang) * r.r;
        const gy = Math.sin(r.ang) * r.r;
        x.strokeStyle = `rgba(${r.c},${((1 - r.k) * 0.9).toFixed(3)})`;
        x.lineWidth = 1.8 * S;
        x.beginPath();
        for (let j = 0; j <= 40; j++) {
          const q = (j / 40) * TAU;
          put(gx + Math.cos(q) * (0.03 + r.k * 0.17), gy + Math.sin(q) * (0.03 + r.k * 0.17), 0);
          if (j) x.lineTo(ox, oy);
          else x.moveTo(ox, oy);
        }
        x.stroke();
      }

      // money streaming in
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.k += dt * p.speed;
        if (p.k >= 1) {
          p.b.beat += 0.25;
          sparks.splice(i, 1);
          continue;
        }
        const show = Math.min(1, p.k * 5, (1 - p.k) * 8);
        const on = (k: number) => {
          const e = Math.max(0, k) ** 2;
          polar(p.b.ang + p.off * (1 - e), 0.965 + (p.b.r - 0.965) * e, 0.004);
        };
        on(p.k - 0.11);
        const ax = ox;
        const ay = oy;
        on(p.k);
        const tail = x.createLinearGradient(ax, ay, ox, oy);
        tail.addColorStop(0, `rgba(${p.c},0)`);
        tail.addColorStop(1, `rgba(${p.c},.95)`);
        x.globalAlpha = show;
        x.strokeStyle = tail;
        x.lineWidth = 1.3 * S;
        x.beginPath();
        x.moveTo(ax, ay);
        x.lineTo(ox, oy);
        x.stroke();
        x.fillStyle = "#fff";
        x.fillRect(ox - S, oy - S, 2 * S, 2 * S);
      }
      x.globalAlpha = 1;

      put(0, 0, 0);
      const core = x.createRadialGradient(0, 0, 0, 0, 0, R * 0.15);
      core.addColorStop(0, `rgba(${HAWK},.6)`);
      core.addColorStop(1, `rgba(${HAWK},0)`);
      x.save();
      x.translate(ox, oy);
      x.scale(1, ct1);
      x.fillStyle = core;
      x.fillRect(-R * 0.15, -R * 0.15, R * 0.3, R * 0.3);
      x.restore();
      ring(0.125, 0.01, `rgba(${HAWK},.5)`, 1);
      arcs(0.105, 0.02, spin * 20, 3, 0.62, `rgb(${HAWK})`, 2 * S);
      arcs(0.075, 0.035, -spin * 28, 2, 0.7, "rgba(255,205,175,.9)", 1.4 * S);
      put(0, 0, 0.05);
      x.fillStyle = "#fff";
      x.shadowColor = `rgb(${HAWK})`;
      x.shadowBlur = 16 * S;
      x.beginPath();
      x.arc(ox, oy, 3.4 * S, 0, TAU);
      x.fill();
      x.shadowBlur = 0;

      // the names, far ones first
      const order = [...st.blips].sort((a, b) => Math.sin(a.ang + yaw) * a.r - Math.sin(b.ang + yaw) * b.r);
      // The sheet of light goes in between: behind the names nearer than it, in front of the rest.
      const edge = Math.sin(ang + yaw) * 0.55;
      let drawn = reduce;
      const spots = order.map((b) => {
        if (!drawn && Math.sin(b.ang + yaw) * b.r > edge) {
          curtain();
          drawn = true;
        }
        const isLive = st.live.has(b.t.ticker);
        const c = isLive ? HAWK : tone(b.t.bias);
        const pulse = reduce ? 0 : (Math.sin(b.beat) + 1) / 2;
        const hot = Math.max(b.lit, b.fire);
        polar(b.ang, b.r);
        const fx = ox;
        const fy = oy;
        // the pool of light it stands in
        const pool = R * (0.1 + b.t.heat * 0.07) * (0.9 + pulse * 0.2 + hot * 0.35);
        x.save();
        x.translate(fx, fy);
        x.scale(1, ct1);
        const g = x.createRadialGradient(0, 0, 0, 0, 0, pool);
        g.addColorStop(0, `rgba(${c},${(0.3 + hot * 0.45).toFixed(2)})`);
        g.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(0, 0, pool, 0, TAU);
        x.fill();
        x.restore();
        const gx = Math.cos(b.ang) * b.r;
        const gy = Math.sin(b.ang) * b.r;
        const flat = (rr: number, a0: number, a1: number) => {
          x.beginPath();
          const n = Math.max(2, Math.ceil((Math.abs(a1 - a0) / TAU) * 40));
          for (let j = 0; j <= n; j++) {
            const q = a0 + ((a1 - a0) * j) / n;
            put(gx + Math.cos(q) * rr, gy + Math.sin(q) * rr, 0.002);
            if (j) x.lineTo(ox, oy);
            else x.moveTo(ox, oy);
          }
          x.stroke();
        };
        // which way its money leans, as a ring on the floor: green share, red share
        const wide = 0.062 + b.t.heat * 0.018;
        if (b.t.bull_pct != null) {
          const from = -Math.PI / 2 - yaw;
          const cut = from + (b.t.bull_pct / 100) * TAU;
          x.lineWidth = 1.8 * S;
          x.strokeStyle = `rgb(${UP})`;
          flat(wide, from, cut);
          x.strokeStyle = `rgb(${DN})`;
          flat(wide, cut, from + TAU);
        }
        x.strokeStyle = `rgba(${c},.45)`;
        x.lineWidth = 1;
        flat(wide * 0.62, 0, TAU);
        // a live play is locked on
        if (isLive) {
          x.strokeStyle = `rgb(${HAWK})`;
          x.lineWidth = 2.4 * S;
          const turn = reduce ? 0 : now / 1400;
          for (let j = 0; j < 4; j++) flat(wide + 0.04, turn + (j * TAU) / 4, turn + (j * TAU) / 4 + 0.95);
          x.setLineDash([4 * S, 5 * S]);
          x.lineDashOffset = reduce ? 0 : -now / 40;
          x.lineWidth = 1.4 * S;
          spoke(b.ang, 0.11, b.r - wide - 0.05);
          x.setLineDash([]);
        }
        // the beam it stands on, with a mark every so often, and a cut light at the top
        const high = 0.17;
        const size = (5.5 + b.t.heat * 2.5) * S * (1 + pulse * 0.08 + hot * 0.25);
        polar(b.ang, b.r, high);
        x.globalCompositeOperation = "lighter";
        const beam = x.createLinearGradient(0, fy, 0, oy);
        beam.addColorStop(0, `rgba(${c},.5)`);
        beam.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = beam;
        x.beginPath();
        x.moveTo(fx - R * wide * 0.62, fy);
        x.lineTo(ox - size * 0.3, oy);
        x.lineTo(ox + size * 0.3, oy);
        x.lineTo(fx + R * wide * 0.62, fy);
        x.closePath();
        x.fill();
        x.strokeStyle = `rgba(${c},.95)`;
        x.lineWidth = 1.2 * S;
        x.beginPath();
        x.moveTo(fx, fy);
        x.lineTo(ox, oy);
        x.stroke();
        x.lineWidth = 1;
        for (let j = 1; j < 4; j++) {
          const q = reduce ? j / 4 : (j / 4 + now / 3200) % 1;
          x.strokeStyle = `rgba(${c},${(0.75 * (1 - q)).toFixed(2)})`;
          x.beginPath();
          const w = wide * 0.62 * (1 - q * 0.8);
          for (let m = 0; m <= 24; m++) {
            put(gx + Math.cos((m / 24) * TAU) * w, gy + Math.sin((m / 24) * TAU) * w, q * high);
            if (m) x.lineTo(ox, oy);
            else x.moveTo(ox, oy);
          }
          x.stroke();
        }
        polar(b.ang, b.r, high);
        x.globalCompositeOperation = "source-over";
        x.shadowColor = `rgb(${c})`;
        x.shadowBlur = (18 + hot * 22) * S;
        x.fillStyle = `rgb(${c})`;
        x.beginPath();
        x.moveTo(ox, oy - size * 1.25);
        x.lineTo(ox + size, oy);
        x.lineTo(ox, oy + size * 1.25);
        x.lineTo(ox - size, oy);
        x.closePath();
        x.fill();
        x.shadowBlur = 0;
        x.fillStyle = "#fff";
        x.beginPath();
        x.moveTo(ox, oy - size * 0.55);
        x.lineTo(ox + size * 0.44, oy);
        x.lineTo(ox, oy + size * 0.55);
        x.lineTo(ox - size * 0.44, oy);
        x.closePath();
        x.fill();
        return { b, isLive, px: ox, py: oy - size * 1.25 };
      });

      if (!drawn) curtain();

      const small = W < 560;
      const line = Math.round((small ? 14 : 18) * S);
      const name = `700 ${Math.round((small ? 14 : 18) * S)}px ${sans}`;
      const sub = `600 ${Math.round((small ? 11.5 : 13) * S)}px ${mono}`;
      x.textAlign = "left";
      for (const { b, isLive, px, py } of spots) {
        const c = isLive ? HAWK : tone(b.t.bias);
        const pct = b.t.change_pct == null ? "" : `${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`;
        const top = b.t.marks.reduce<RadarTicker["marks"][number] | null>((m, t) => (t.usd > (m?.usd ?? 0) ? t : m), null);
        // Awake: its biggest trade. Otherwise what is coming in.
        const call = !small && !isLive && top && b.lit > 0.3 ? `${money(top.usd)} ${top.contract}` : "";
        const second = small ? (isLive ? "LIVE" : pct) : call || (isLive ? "PLAY LIVE" : b.t.pace > 0 ? `${money(b.t.pace)}/HR` : "");
        x.font = name;
        const nw = x.measureText(b.t.ticker).width;
        x.font = sub;
        const pw = small || !pct ? 0 : x.measureText(pct).width + 8;
        const tw = Math.max(nw + pw, second ? x.measureText(second).width : 0);
        const pad = (small ? 5 : 8) * S;
        const bw = tw + pad * 2;
        const bh = line * (second ? 2 : 1) + pad * 1.2;
        // Words lean outward, off the neighbour behind, tied to their light by a fine line.
        const out = Math.max(-1, Math.min(1, ((px - cx) / R) * 1.5));
        const bx = Math.round(Math.max(4, Math.min(W - bw - 4, px - bw / 2 + out * bw * 0.42)));
        const by = Math.round(Math.max(3, py - bh - (small ? 5 : 11) * S));
        x.strokeStyle = `rgba(${c},.8)`;
        x.lineWidth = 1;
        x.beginPath();
        x.moveTo(px, py);
        x.lineTo(px, by + bh);
        x.stroke();
        x.fillStyle = "rgba(8,8,11,.78)";
        x.fillRect(bx, by, bw, bh);
        if (b.lit > 0.05 || isLive) {
          x.fillStyle = `rgba(${c},${Math.min(0.2, 0.06 + b.lit * 0.16).toFixed(3)})`;
          x.fillRect(bx, by, bw, bh);
        }
        // corners
        const q = 6 * S;
        x.strokeStyle = `rgba(${c},.95)`;
        x.lineWidth = 1.4 * S;
        x.beginPath();
        x.moveTo(bx, by + q);
        x.lineTo(bx, by);
        x.lineTo(bx + q, by);
        x.moveTo(bx + bw - q, by);
        x.lineTo(bx + bw, by);
        x.lineTo(bx + bw, by + q);
        x.stroke();
        // the bottom edge is the split: green share, red share
        const share = b.t.bull_pct == null ? null : (b.t.bull_pct / 100) * bw;
        x.fillStyle = share == null ? `rgba(${NEUTRAL},.6)` : `rgb(${UP})`;
        x.fillRect(bx, by + bh - 1, share ?? bw, 2);
        if (share != null) {
          x.fillStyle = `rgb(${DN})`;
          x.fillRect(bx + share, by + bh - 1, bw - share, 2);
        }
        const tx = bx + pad;
        const y = by + line;
        x.font = name;
        x.fillStyle = "#fff";
        x.fillText(b.t.ticker, tx, y);
        x.font = sub;
        x.fillStyle = `rgb(${(b.t.change_pct ?? 0) >= 0 ? UP : DN})`;
        if (pw) x.fillText(pct, tx + nw + 8, y);
        if (isLive) x.fillStyle = `rgb(${HAWK})`;
        else if (call && top) x.fillStyle = `rgb(${tone(top.bias)})`;
        else if (!small) x.fillStyle = "#b9bec9";
        x.fillText(second, tx, y + line);
      }
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || reduce) return;
      const r = box.getBoundingClientRect();
      aimX = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      aimY = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1));
    };
    const leave = () => {
      aimX = 0;
      aimY = 0;
    };
    box.addEventListener("pointermove", move);
    box.addEventListener("pointerleave", leave);

    let raf = 0;
    let visible = true;
    const loop = () => {
      frame();
      raf = visible && !reduce ? requestAnimationFrame(loop) : 0;
    };
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(loop);
    });
    io.observe(cv);
    raf = requestAnimationFrame(loop);
    const slow = reduce ? window.setInterval(frame, 2000) : 0;
    return () => {
      ro.disconnect();
      io.disconnect();
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(raf);
      window.clearInterval(slow);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      className="nhc-radar"
      role="img"
      aria-label={`Radar of options flow. ${tickers.map((t) => `${t.ticker} ${t.pace > 0 ? `${money(t.pace)} an hour` : "quiet"}`).join(", ")}`}
    />
  );
}
