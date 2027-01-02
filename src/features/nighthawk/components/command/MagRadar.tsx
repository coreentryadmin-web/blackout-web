"use client";

import { useEffect, useRef } from "react";
import type { Lean, RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "255,107,43";
const UP = "52,211,153";
const DN = "251,113,133";
const NEUTRAL = "203,213,225";
const TAU = Math.PI * 2;
/** How thick the base is, in dial radii. */
const THICK = 0.085;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number; due: number };
/** A bit of money on its way in from the edge to its name. */
type Spark = { b: Blip; k: number; off: number; speed: number; c: string };
type Ripple = { ang: number; r: number; k: number; c: string };

const reach = (heat: number) => 0.52 + heat * 0.36;
const tone = (b: Lean | RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.max(1, Math.round(n / 1e3))}K`);

/**
 * The Mag 7 + SPX on an orange radar, laid on a turning base and seen from an angle. Each name is a light
 * standing on the base: the farther out, the faster options money is hitting it, and its color is the way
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
      R = Math.min(W * (small ? 0.44 : 0.43), (H - 110) / 1.5);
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

    /** The turning base: a thick disc with a lit edge, the scope on top of it. */
    const base = () => {
      // light spilling out underneath
      put(0, 0, -THICK * 2.2);
      const g0 = x.createRadialGradient(ox, oy, R * 0.5, ox, oy, R * 1.35);
      g0.addColorStop(0, `rgba(${HAWK},.2)`);
      g0.addColorStop(1, `rgba(${HAWK},0)`);
      x.save();
      x.translate(ox, oy);
      x.scale(1, 0.62);
      x.translate(-ox, -oy);
      x.fillStyle = g0;
      x.fillRect(ox - R * 1.4, oy - R * 1.4, R * 2.8, R * 2.8);
      x.restore();

      // outer ring, a step lower, with the ticks that show it turning
      path(1.13, -THICK);
      x.fillStyle = "#0c0a0a";
      x.fill();
      ring(1.13, -THICK, `rgba(${HAWK},.34)`, 1);
      const back = -spin * 2.6;
      for (let i = 0; i < 180; i++) {
        const a = (i / 180) * TAU + back;
        const near = Math.max(0, 1 - behind(a) / 0.7);
        const big = i % 15 === 0;
        x.strokeStyle = `rgba(255,${Math.round(140 + near * 70)},${Math.round(85 + near * 80)},${Math.min(1, (big ? 0.8 : i % 5 === 0 ? 0.4 : 0.2) + near * 0.5).toFixed(2)})`;
        x.lineWidth = big ? 2 * S : 1;
        spoke(a, big ? 1.06 : 1.085, 1.115, -THICK);
      }
      x.lineWidth = 3.5 * S;
      x.strokeStyle = `rgba(${HAWK},.75)`;
      for (let i = 0; i < 4; i++) {
        path(1.155, -THICK, back + (i / 4) * TAU, back + (i / 4) * TAU + 0.5);
        x.stroke();
      }

      // the wall of the disc, facing us
      const front = Math.PI / 2 - yaw;
      path(1, 0, front - Math.PI / 2 - 0.12, front + Math.PI / 2 + 0.12);
      path(1, -THICK, front + Math.PI / 2 + 0.12, front - Math.PI / 2 - 0.12, true);
      x.closePath();
      polar(front, 1, 0);
      const top = oy;
      polar(front, 1, -THICK);
      const wall = x.createLinearGradient(0, top, 0, oy);
      wall.addColorStop(0, "#8a3715");
      wall.addColorStop(0.16, "#4a1d0e");
      wall.addColorStop(0.7, "#1c0d09");
      wall.addColorStop(1, "#3a170b");
      x.fillStyle = wall;
      x.fill();
      x.lineWidth = 1;
      for (let i = 0; i < 90; i++) {
        const a = (i / 90) * TAU;
        if (Math.sin(a + yaw) < 0.02) continue;
        polar(a, 1, -0.02);
        x.strokeStyle = `rgba(255,150,95,${i % 15 === 0 ? 0.9 : 0.26})`;
        x.beginPath();
        x.moveTo(ox, oy);
        polar(a, 1, -THICK + 0.012);
        x.lineTo(ox, oy);
        x.stroke();
      }

      // the sheen where light catches the edge
      const sheen = x.createLinearGradient(cx - R, 0, cx + R, 0);
      sheen.addColorStop(0.18, "rgba(255,190,150,0)");
      sheen.addColorStop(0.34, "rgba(255,190,150,.3)");
      sheen.addColorStop(0.46, "rgba(255,190,150,0)");
      path(1, 0, front - Math.PI / 2, front + Math.PI / 2);
      path(1, -THICK, front + Math.PI / 2, front - Math.PI / 2, true);
      x.closePath();
      x.fillStyle = sheen;
      x.fill();

      // the face
      path(1, 0);
      x.fillStyle = "#0d0a0a";
      x.fill();
      put(0, 0, 0);
      const g = x.createRadialGradient(ox, oy, 0, ox, oy, R * 1.05);
      g.addColorStop(0, `rgba(${HAWK},.2)`);
      g.addColorStop(0.65, `rgba(${HAWK},.075)`);
      g.addColorStop(1, `rgba(${HAWK},.05)`);
      x.fillStyle = g;
      x.fill();
      const glass = x.createLinearGradient(cx - R * 0.7, cy - R * 0.5, cx + R * 0.3, cy + R * 0.5);
      glass.addColorStop(0, "rgba(255,255,255,.07)");
      glass.addColorStop(0.45, "rgba(255,255,255,.012)");
      glass.addColorStop(0.46, "rgba(255,255,255,0)");
      x.fillStyle = glass;
      x.fill();
      // Overlapping wedges that all end at the hand: brightest beside it, gone a quarter turn back.
      for (let i = 1; i <= 30; i++) {
        path(1, 0, ang - (i / 30) ** 1.3 * 1.7, ang);
        put(0, 0, 0);
        x.lineTo(ox, oy);
        x.closePath();
        x.fillStyle = `rgba(${HAWK},.027)`;
        x.fill();
      }
      for (let i = 1; i < 10; i++) ring(i / 10, 0, `rgba(255,140,80,${i % 2 ? 0.07 : 0.22})`);
      x.strokeStyle = "rgba(255,140,80,.15)";
      x.lineWidth = 1;
      for (let i = 0; i < 8; i++) spoke((i / 8) * TAU, 0.1, 1);
      for (let i = 0; i < 120; i++) {
        x.strokeStyle = `rgba(255,150,95,${i % 10 === 0 ? 0.6 : 0.24})`;
        spoke((i / 120) * TAU, i % 10 === 0 ? 0.955 : 0.975, 1);
      }
      ring(1, 0, `rgba(${HAWK},.22)`, 9 * S);
      ring(1, 0, `rgb(${HAWK})`, 2 * S);

      // the hand
      polar(ang, 1);
      const ex = ox;
      const ey = oy;
      put(0, 0, 0);
      x.strokeStyle = "rgb(255,214,184)";
      x.lineWidth = 2.2 * S;
      x.shadowColor = `rgb(${HAWK})`;
      x.shadowBlur = 18 * S;
      x.beginPath();
      x.moveTo(ox, oy);
      x.lineTo(ex, ey);
      x.stroke();
      path(1, 0, ang - 0.24, ang);
      x.stroke();
      x.shadowBlur = 0;
      x.lineWidth = 1;
    };

    /** The sweep as a standing sheet of light, brightest along the floor. */
    const curtain = () => {
      const tall = 0.2;
      const steps = 8;
      for (let i = 0; i < steps; i++) {
        const h0 = (i / steps) * tall;
        const h1 = ((i + 1) / steps) * tall;
        x.beginPath();
        polar(ang, 0.1, h0);
        x.moveTo(ox, oy);
        polar(ang, 1, h0);
        x.lineTo(ox, oy);
        polar(ang, 1, h1);
        x.lineTo(ox, oy);
        polar(ang, 0.1, h1);
        x.lineTo(ox, oy);
        x.closePath();
        x.fillStyle = `rgba(255,140,80,${(0.34 * (1 - i / steps) ** 2).toFixed(3)})`;
        x.fill();
      }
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
        x.fillStyle = `rgb(${p.c})`;
        for (let j = 7; j >= 0; j--) {
          const e = Math.max(0, p.k - j * 0.014) ** 2;
          polar(p.b.ang + p.off * (1 - e), 1 + (p.b.r - 1) * e, 0.006);
          x.globalAlpha = show * (j ? 0.34 * (1 - j / 8) : 1);
          x.beginPath();
          x.arc(ox, oy, (j ? 1.6 - j * 0.12 : 2) * S, 0, TAU);
          x.fill();
        }
      }
      x.globalAlpha = 1;

      put(0, 0, 0);
      const hub = R * 0.1;
      x.fillStyle = "#0b0c0e";
      x.strokeStyle = `rgb(${HAWK})`;
      x.lineWidth = 1.6 * S;
      x.beginPath();
      x.ellipse(ox, oy, hub, hub * ct1, 0, 0, TAU);
      x.fill();
      x.stroke();
      x.textAlign = "center";
      x.font = `800 ${Math.max(9, R * 0.042)}px ${sans}`;
      x.fillStyle = "#fff";
      x.fillText("HAWK", ox, oy + R * 0.015);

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
        g.addColorStop(0, `rgba(${c},${(0.55 + hot * 0.4).toFixed(2)})`);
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
          x.lineWidth = 3 * S;
          x.strokeStyle = `rgb(${UP})`;
          flat(wide, from, cut);
          x.strokeStyle = `rgb(${DN})`;
          flat(wide, cut, from + TAU);
        }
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
        // the beam it stands on
        polar(b.ang, b.r, 0.13);
        const size = (6.5 + b.t.heat * 3.5) * S * (1 + pulse * 0.1 + hot * 0.25);
        const beam = x.createLinearGradient(fx, fy, ox, oy);
        beam.addColorStop(0, `rgba(${c},.75)`);
        beam.addColorStop(1, `rgba(${c},.12)`);
        x.fillStyle = beam;
        x.beginPath();
        x.moveTo(fx - size * 0.95, fy);
        x.lineTo(ox - size * 0.5, oy);
        x.lineTo(ox + size * 0.5, oy);
        x.lineTo(fx + size * 0.95, fy);
        x.closePath();
        x.fill();
        x.strokeStyle = `rgba(255,255,255,.75)`;
        x.lineWidth = 1.2 * S;
        x.beginPath();
        x.moveTo(fx, fy);
        x.lineTo(ox, oy);
        x.stroke();
        x.shadowColor = `rgb(${c})`;
        x.shadowBlur = (16 + hot * 20) * S;
        x.fillStyle = `rgb(${c})`;
        x.beginPath();
        x.arc(ox, oy, size, 0, TAU);
        x.fill();
        x.shadowBlur = 0;
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(ox, oy, size * 0.38, 0, TAU);
        x.fill();
        return { b, isLive, px: ox, py: oy - size };
      });

      if (!drawn) curtain();

      const small = W < 560;
      const line = Math.round((small ? 15 : 18) * S);
      const name = `800 ${Math.round((small ? 14.5 : 18) * S)}px ${sans}`;
      const sub = `600 ${Math.round((small ? 12.5 : 14) * S)}px ${sans}`;
      x.textAlign = "left";
      for (const { b, isLive, px, py } of spots) {
        const pct = b.t.change_pct == null ? "" : `${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`;
        const top = b.t.marks.reduce<RadarTicker["marks"][number] | null>((m, t) => (t.usd > (m?.usd ?? 0) ? t : m), null);
        // Awake: its biggest trade. Otherwise what is coming in.
        const call = !small && !isLive && top && b.lit > 0.3 ? `${money(top.usd)} ${top.contract}` : "";
        const rest = isLive ? "Play live" : b.t.pace > 0 ? `${money(b.t.pace)}/hr` : "";
        const second = small ? (isLive ? "Play live" : pct) : call || rest;
        x.font = name;
        const nw = x.measureText(b.t.ticker).width;
        x.font = sub;
        const pw = small || !pct ? 0 : x.measureText(pct).width + 7;
        const tw = Math.max(nw + pw, second ? x.measureText(second).width : 0);
        // Words lean outward, off the neighbour behind.
        const out = Math.max(-1, Math.min(1, ((px - cx) / R) * 1.5));
        const lx = Math.round(Math.max(6, Math.min(W - tw - 6, px - tw / 2 + out * tw * 0.42)));
        const y = Math.max(line + 2, py - 7 * S - (second ? line : 0) - 4);
        // A soft plate keeps a neighbour's ring from running through the words.
        x.fillStyle = "rgba(10,8,8,.6)";
        x.beginPath();
        x.roundRect(lx - 6, y - line + 2, tw + 12, (second ? line * 2 : line) + 4, 6);
        x.fill();
        x.shadowColor = "#0a0808";
        x.shadowBlur = 8 * S;
        for (let twice = 0; twice < 2; twice++) {
          x.font = name;
          x.fillStyle = "#fff";
          x.fillText(b.t.ticker, lx, y);
          x.font = sub;
          x.fillStyle = `rgb(${(b.t.change_pct ?? 0) >= 0 ? UP : DN})`;
          if (pw) x.fillText(pct, lx + nw + 7, y);
          if (second === "Play live") x.fillStyle = `rgb(${HAWK})`;
          else if (call && top) x.fillStyle = `rgb(${tone(top.bias)})`;
          else if (!small) x.fillStyle = "#c3c7d0";
          x.fillText(second, lx, y + line);
        }
        x.shadowBlur = 0;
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
