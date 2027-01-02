"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "255,107,43";
const UP = "52,211,153";
const DN = "251,113,133";
const NEUTRAL = "203,213,225";
const TAU = Math.PI * 2;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number };
type Ripple = { ang: number; r: number; k: number; c: string };

const reach = (heat: number) => 0.52 + heat * 0.36;
const tone = (b: RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.max(1, Math.round(n / 1e3))}K`);

/**
 * The Mag 7 + SPX on an orange radar, laid on a slowly turning base and seen from an angle. Kept simple on
 * purpose: one light per name and one color per name. Farther out and bigger means more options money is
 * coming in; the color and the words under the name say which way it leans; orange means a play is live.
 * The sweep wakes each name as it goes by. Plain 2D canvas, no graphics library.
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
      return had ? Object.assign(had, { t, ang }) : { t, ang, r: reach(t.heat), lit: 0, fire: 0, beat: i * 0.7 };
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
      R = Math.min(W * (small ? 0.44 : 0.45), (H - 76) / 1.34);
      S = Math.max(0.8, Math.min(1.25, R / 340));
      cx = W / 2;
      cy = H / 2 - R * 0.11;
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
    const behind = (a: number) => (((ang - a) % TAU) + TAU) % TAU;

    const DEEP = -0.07;
    /** The base: a slab of black glass with a lit edge, three rings and the sweep. */
    const base = () => {
      put(0, 0, DEEP * 2);
      const under = x.createRadialGradient(0, 0, R * 0.6, 0, 0, R * 1.28);
      under.addColorStop(0, `rgba(${HAWK},.34)`);
      under.addColorStop(1, `rgba(${HAWK},0)`);
      x.save();
      x.translate(ox, oy);
      x.scale(1, ct1);
      x.fillStyle = under;
      x.fillRect(-R * 1.3, -R * 1.3, R * 2.6, R * 2.6);
      x.restore();

      // the side facing us
      const front = Math.PI / 2 - yaw;
      path(1, 0, front - Math.PI / 2 - 0.15, front + Math.PI / 2 + 0.15);
      path(1, DEEP, front + Math.PI / 2 + 0.15, front - Math.PI / 2 - 0.15, true);
      x.closePath();
      x.fillStyle = "#100a08";
      x.fill();
      x.lineWidth = 1.5 * S;
      for (let i = 0; i < 60; i++) {
        const a = (i / 60) * TAU;
        const face = Math.sin(a + yaw);
        if (face < 0.03) continue;
        polar(a, 1, DEEP * 0.3);
        x.strokeStyle = `rgba(${HAWK},${(0.15 + face * 0.45).toFixed(2)})`;
        x.beginPath();
        x.moveTo(ox, oy);
        polar(a, 1, DEEP * 0.72);
        x.lineTo(ox, oy);
        x.stroke();
      }
      path(1, DEEP, front - Math.PI / 2, front + Math.PI / 2);
      x.strokeStyle = `rgba(${HAWK},.55)`;
      x.lineWidth = 1.2 * S;
      x.stroke();

      // the top
      path(1, 0);
      x.fillStyle = "#09090b";
      x.fill();
      put(0, 0, 0);
      const glow = x.createRadialGradient(ox, oy, 0, ox, oy, R);
      glow.addColorStop(0, `rgba(${HAWK},.13)`);
      glow.addColorStop(0.75, `rgba(${HAWK},.03)`);
      glow.addColorStop(1, `rgba(${HAWK},.1)`);
      x.fillStyle = glow;
      x.fill();
      for (const q of [0.34, 0.56, 0.78]) ring(q, 0, `rgba(${HAWK},.26)`, 1);

      // the sweep, with its light trailing off behind it
      polar(ang, 1);
      const hx = ox;
      const hy = oy;
      put(0, 0, 0);
      const at = Math.atan2((hy - oy) / ct1, hx - ox);
      x.save();
      path(1, 0);
      x.clip();
      put(0, 0, 0);
      x.translate(ox, oy);
      x.scale(1, ct1);
      const trail = x.createConicGradient(at, 0, 0);
      trail.addColorStop(0, `rgba(${HAWK},0)`);
      trail.addColorStop(0.7, `rgba(${HAWK},0)`);
      trail.addColorStop(0.88, `rgba(${HAWK},.14)`);
      trail.addColorStop(0.9995, `rgba(${HAWK},.56)`);
      trail.addColorStop(1, `rgba(${HAWK},0)`);
      x.fillStyle = trail;
      x.fillRect(-R * 1.5, -R * 2, R * 3, R * 4);
      x.restore();
      x.shadowColor = `rgb(${HAWK})`;
      x.shadowBlur = 18 * S;
      ring(1, 0, `rgb(${HAWK})`, 2.4 * S);
      polar(ang, 1);
      const ex = ox;
      const ey = oy;
      put(0, 0, 0);
      const hand = x.createLinearGradient(ox, oy, ex, ey);
      hand.addColorStop(0, `rgba(${HAWK},.2)`);
      hand.addColorStop(1, "rgb(255,226,205)");
      x.strokeStyle = hand;
      x.lineWidth = 2.2 * S;
      x.beginPath();
      x.moveTo(ox, oy);
      x.lineTo(ex, ey);
      x.stroke();
      // a small light in the middle
      put(0, 0, 0);
      x.fillStyle = `rgb(${HAWK})`;
      x.beginPath();
      x.ellipse(ox, oy, 7 * S, 7 * S * ct1, 0, 0, TAU);
      x.fill();
      x.shadowBlur = 0;
      x.lineWidth = 1;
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

      // the names, far ones first
      const order = [...st.blips].sort((a, b) => Math.sin(a.ang + yaw) * a.r - Math.sin(b.ang + yaw) * b.r);
      const small = W < 560;
      const name = Math.round((small ? 15 : 20) * S);
      const sub = Math.round((small ? 12 : 14.5) * S);
      x.textAlign = "center";
      for (const b of order) {
        const isLive = st.live.has(b.t.ticker);
        const bull = b.t.bull_pct;
        const c = isLive ? HAWK : tone(b.t.bias);
        const pulse = reduce ? 0 : (Math.sin(b.beat) + 1) / 2;
        const hot = Math.max(b.lit, b.fire);
        polar(b.ang, b.r);
        const size = (7 + b.t.heat * 7) * S * (1 + pulse * 0.06 + hot * 0.18);
        const pool = size * (4.2 + pulse * 0.4 + hot * 1.6);
        x.save();
        x.translate(ox, oy);
        x.scale(1, ct1);
        const g = x.createRadialGradient(0, 0, 0, 0, 0, pool);
        g.addColorStop(0, `rgba(${c},${(0.5 + hot * 0.4).toFixed(2)})`);
        g.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(0, 0, pool, 0, TAU);
        x.fill();
        if (isLive) {
          x.strokeStyle = `rgb(${HAWK})`;
          x.lineWidth = 2.4 * S;
          x.beginPath();
          x.arc(0, 0, size * 2.3 + pulse * 3 * S, 0, TAU);
          x.stroke();
        }
        x.restore();
        x.shadowColor = `rgb(${c})`;
        x.shadowBlur = (14 + hot * 18) * S;
        const ball = x.createRadialGradient(ox - size * 0.3, oy - size * 0.35, 0, ox, oy, size);
        ball.addColorStop(0, "#fff");
        ball.addColorStop(0.45, `rgb(${c})`);
        ball.addColorStop(1, `rgb(${c})`);
        x.fillStyle = ball;
        x.beginPath();
        x.arc(ox, oy, size, 0, TAU);
        x.fill();
        x.shadowBlur = 0;

        const words = isLive ? "Play live" : bull == null ? "Quiet" : b.t.bias === "bull" ? `${bull}% ${small ? "bull" : "bullish"}` : b.t.bias === "bear" ? `${100 - bull}% ${small ? "bear" : "bearish"}` : "Mixed";
        const y = oy - size - sub - 9 * S;
        x.shadowColor = "#050506";
        x.shadowBlur = 8 * S;
        for (let twice = 0; twice < 2; twice++) {
          x.font = `800 ${name}px ${sans}`;
          x.fillStyle = "#fff";
          x.fillText(b.t.ticker, ox, y);
          x.font = `600 ${sub}px ${sans}`;
          x.fillStyle = `rgb(${c})`;
          x.fillText(words, ox, y + sub + 3 * S);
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
