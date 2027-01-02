"use client";

import { useEffect, useRef } from "react";
import type { Lean, RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "#ff6b2b";
const UP = "#34d399";
const DN = "#fb7185";
const NEUTRAL = "#cbd5e1";

const TAU = Math.PI * 2;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number; due: number };
/** A bit of money on its way in from the edge to its name. */
type Spark = { b: Blip; k: number; off: number; speed: number; c: string };

const reach = (heat: number) => 0.34 + heat * 0.58;
const tone = (b: Lean | RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);

/**
 * Canvas radar for the Mag 7 + SPX. Distance from the center is how fast options money
 * is hitting a name (outer ring = fastest); color is the flow bias. Names with a live
 * Night Hawk play glow orange, and each new print sends a ripple out from its name.
 *
 * What moves is the data: money streams in from the edge to each name, more of it for busier names and
 * in the color it leans; dots beat faster when more is coming in; the sweep wakes a name and calls out
 * its biggest trade.
 */
export function MagRadar({ tickers, live, latest }: { tickers: RadarTicker[]; live: Set<string>; latest: RadarSignal | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<{ blips: Map<string, Blip>; ripples: { x: number; y: number; k: number; c: string }[]; live: Set<string>; lastSig: string }>({
    blips: new Map(),
    ripples: [],
    live: new Set(),
    lastSig: "",
  });

  // Keep blips in sync with the latest data without restarting the animation.
  useEffect(() => {
    const st = state.current;
    tickers.forEach((t, i) => {
      const b = st.blips.get(t.ticker);
      if (b) b.t = t;
      else st.blips.set(t.ticker, { t, ang: -Math.PI / 2 + (i * TAU) / Math.max(1, tickers.length), r: reach(t.heat), lit: 0, fire: 0, beat: i * 0.7, due: 0 });
    });
    st.live = live;
  }, [tickers, live]);

  useEffect(() => {
    if (!latest) return;
    const k = `${latest.at}${latest.ticker}${latest.strike}`;
    const st = state.current;
    if (st.lastSig && st.lastSig !== k) {
      const b = st.blips.get(latest.ticker);
      if (b) b.fire = 1;
    }
    st.lastSig = k;
  }, [latest]);

  useEffect(() => {
    const cv = ref.current;
    const x = cv?.getContext("2d");
    if (!cv || !x) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let W = 0;
    let H = 0;
    let cx = 0;
    let cy = 0;
    let Rr = 0;
    let k = 1;
    const sparks: Spark[] = [];
    const fit = () => {
      // The page is scaled up on very wide screens; draw at the pixels really shown.
      W = cv.clientWidth;
      H = cv.clientHeight;
      const D = Math.min((window.devicePixelRatio || 1) * (W ? cv.getBoundingClientRect().width / W : 1), 3);
      cv.width = W * D;
      cv.height = H * D;
      x.setTransform(D, 0, 0, D, 0, 0);
      cx = W / 2;
      cy = H / 2;
      Rr = Math.min(W, H) / 2 - 38;
      k = Math.min(1.35, Math.max(0.78, Rr / 250));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    let ang = -Math.PI / 2;
    const st = state.current;

    let before = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - before) / 1000));
      before = now;
      x.clearRect(0, 0, W, H);
      if (Rr <= 0) return;
      let g = x.createRadialGradient(cx, cy, 0, cx, cy, Rr * 1.1);
      g.addColorStop(0, "rgba(255,107,43,.10)");
      g.addColorStop(0.7, "rgba(255,107,43,.03)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, Rr * 1.1, 0, 7);
      x.fill();
      for (let i = 1; i <= 5; i++) {
        x.beginPath();
        x.arc(cx, cy, (Rr * i) / 5, 0, 7);
        x.strokeStyle = `rgba(255,140,80,${i === 5 ? 0.35 : 0.1})`;
        x.lineWidth = i === 5 ? 1.4 : 1;
        x.stroke();
      }
      x.lineWidth = 1;
      x.font = `600 ${9.5 * k}px ui-monospace,monospace`;
      x.fillStyle = "rgba(255,180,130,.45)";
      x.textAlign = "left";
      x.fillText("LIGHT FLOW", cx + 4, cy - (Rr * 1) / 5 + 12);
      x.fillText("HEAVY FLOW", cx + 4, cy - Rr + 12);
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * 6.283;
        const l = i % 6 === 0 ? 10 : 4;
        x.strokeStyle = `rgba(255,140,80,${i % 6 === 0 ? 0.5 : 0.2})`;
        x.beginPath();
        x.moveTo(cx + Math.cos(a) * Rr, cy + Math.sin(a) * Rr);
        x.lineTo(cx + Math.cos(a) * (Rr + l), cy + Math.sin(a) * (Rr + l));
        x.stroke();
      }
      x.strokeStyle = "rgba(255,140,80,.08)";
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * 6.283;
        x.beginPath();
        x.moveTo(cx, cy);
        x.lineTo(cx + Math.cos(a) * Rr, cy + Math.sin(a) * Rr);
        x.stroke();
      }
      if (typeof x.createConicGradient === "function") {
        const cg = x.createConicGradient(ang - 1.4, cx, cy);
        cg.addColorStop(0, "rgba(255,107,43,0)");
        cg.addColorStop(0.22, "rgba(255,107,43,.32)");
        cg.addColorStop(0.2228, "rgba(255,107,43,0)");
        x.fillStyle = cg;
        x.beginPath();
        x.arc(cx, cy, Rr, 0, 7);
        x.fill();
      }
      x.strokeStyle = "rgba(255,190,140,.95)";
      x.lineWidth = 2;
      x.shadowColor = HAWK;
      x.shadowBlur = 14;
      x.beginPath();
      x.moveTo(cx, cy);
      x.lineTo(cx + Math.cos(ang) * Rr, cy + Math.sin(ang) * Rr);
      x.stroke();
      // the rim glows where the sweep touches it
      x.beginPath();
      x.arc(cx, cy, Rr, ang - 0.22, ang);
      x.stroke();
      x.shadowBlur = 0;
      x.lineWidth = 1;

      // money streaming in
      if (!reduce) {
        for (const b of st.blips.values()) {
          if (b.t.pace <= 0) continue;
          b.due += dt * (1.2 + b.t.heat * 9);
          while (b.due > 1) {
            b.due -= 1;
            const bull = b.t.bull_pct;
            sparks.push({ b, k: 0, off: (Math.random() - 0.5) * 0.62, speed: 0.38 + Math.random() * 0.3, c: bull == null ? NEUTRAL : Math.random() * 100 < bull ? UP : DN });
          }
        }
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.k += dt * p.speed;
        if (p.k >= 1) {
          p.b.beat += 0.25;
          sparks.splice(i, 1);
          continue;
        }
        const at = (q: number): [number, number] => {
          const e = q * q;
          const rr = Rr * (1 + (p.b.r - 1) * e);
          const aa = p.b.ang + p.off * (1 - e);
          return [cx + Math.cos(aa) * rr, cy + Math.sin(aa) * rr];
        };
        const show = Math.min(1, p.k * 5, (1 - p.k) * 8);
        x.fillStyle = p.c;
        for (let j = 7; j >= 0; j--) {
          const [qx, qy] = at(Math.max(0, p.k - j * 0.014));
          x.globalAlpha = show * (j ? 0.34 * (1 - j / 8) : 1);
          x.beginPath();
          x.arc(qx, qy, (j ? 1.5 - j * 0.12 : 1.9) * k, 0, TAU);
          x.fill();
        }
      }
      x.globalAlpha = 1;
      x.lineWidth = 1;

      for (const b of st.blips.values()) {
        let d = (ang - b.ang) % 6.283;
        if (d < 0) d += 6.283;
        if (d < 0.08 && b.lit < 0.9 && !reduce) {
          b.lit = 1;
          st.ripples.push({ x: cx + Math.cos(b.ang) * Rr * b.r, y: cy + Math.sin(b.ang) * Rr * b.r, k: 0.35, c: st.live.has(b.t.ticker) ? HAWK : tone(b.t.bias) });
        }
        b.lit *= Math.exp(-dt * 0.9);
        b.r += (reach(b.t.heat) - b.r) * (1 - Math.exp(-dt * 2));
        b.beat += dt * (1.6 + b.t.heat * 5);
        const pulse = reduce ? 0 : (Math.sin(b.beat) + 1) / 2;
        const radius = b.r;
        const px = cx + Math.cos(b.ang) * Rr * radius;
        const py = cy + Math.sin(b.ang) * Rr * radius;
        if (b.fire > 0.98) st.ripples.push({ x: px, y: py, k: 0, c: b.t.bias === "bear" ? DN : UP });
        const isLive = st.live.has(b.t.ticker);
        const col = isLive ? HAWK : tone(b.t.bias);
        if (isLive) {
          x.strokeStyle = "rgba(255,107,43,.35)";
          x.setLineDash([3, 4]);
          x.beginPath();
          x.moveTo(cx, cy);
          x.lineTo(px, py);
          x.stroke();
          x.setLineDash([]);
        }
        const a = 0.35 + 0.65 * Math.max(b.lit, b.fire, isLive ? 0.7 : 0);
        x.fillStyle = col;
        x.globalAlpha = 0.18 * a;
        x.beginPath();
        x.arc(px, py, (14 + b.t.heat * 14) * k * (0.92 + pulse * 0.3 + b.lit * 0.3), 0, 7);
        x.fill();
        x.globalAlpha = 1;
        x.shadowColor = col;
        x.shadowBlur = 18 * a;
        x.fillStyle = col;
        x.beginPath();
        x.arc(px, py, (5 + b.t.heat * 3) * k * (1 + pulse * 0.1 + b.lit * 0.25), 0, 7);
        x.fill();
        x.shadowBlur = 0;
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px, py, 2 * k, 0, 7);
        x.fill();
        x.shadowColor = "#0c0b0c";
        x.shadowBlur = 7 * k;
        const right = Math.cos(b.ang) >= -0.01;
        const lx = px + (right ? 14 : -14) * k;
        const ly = py - 12 * k;
        x.textAlign = right ? "left" : "right";
        x.font = `800 ${13 * k}px Inter,system-ui,sans-serif`;
        x.fillStyle = `rgba(255,255,255,${0.65 + 0.35 * a})`;
        x.fillText(b.t.ticker, lx, ly);
        if (b.t.change_pct != null) {
          x.font = `600 ${11 * k}px ui-monospace,monospace`;
          x.fillStyle = b.t.change_pct >= 0 ? UP : DN;
          x.fillText(`${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`, lx, ly + 13 * k);
        }
        if (isLive) {
          x.font = `700 ${10 * k}px ui-monospace,monospace`;
          x.fillStyle = HAWK;
          x.fillText("PLAY LIVE", lx, ly + 26 * k);
        }
        // the sweep calls out its biggest trade, then lets it go
        const top = b.t.marks.reduce<RadarTicker["marks"][number] | null>((m, t) => (t.usd > (m?.usd ?? 0) ? t : m), null);
        const say = Math.min(1, Math.max(0, b.lit * 2.4 - 0.7));
        if (top && say > 0.02) {
          x.globalAlpha = say;
          x.font = `700 ${11 * k}px ui-monospace,monospace`;
          x.fillStyle = tone(top.bias);
          x.fillText(`${money(top.usd)} ${top.contract}`, lx, ly + (isLive ? 39 : 26) * k);
          x.globalAlpha = 1;
        }
        x.shadowBlur = 0;
        b.fire *= 0.97;
      }
      for (let i = st.ripples.length - 1; i >= 0; i--) {
        const r = st.ripples[i];
        r.k += dt * 1.1;
        if (r.k > 1) {
          st.ripples.splice(i, 1);
          continue;
        }
        x.strokeStyle = r.c;
        x.globalAlpha = 1 - r.k;
        x.lineWidth = 2;
        x.beginPath();
        x.arc(r.x, r.y, (6 + r.k * 60) * k, 0, 7);
        x.stroke();
        x.globalAlpha = 1;
        x.lineWidth = 1;
      }
      x.fillStyle = "#0b0c0e";
      x.strokeStyle = "rgba(255,140,80,.6)";
      x.beginPath();
      x.arc(cx, cy, 26, 0, 7);
      x.fill();
      x.stroke();
      x.textAlign = "center";
      x.font = "700 8px ui-monospace,monospace";
      x.fillStyle = "rgba(255,180,130,.8)";
      x.fillText("0DTE", cx, cy - 2);
      x.font = "800 11px Inter,system-ui,sans-serif";
      x.fillStyle = "#fff";
      x.fillText("HAWK", cx, cy + 11);
      if (!reduce) ang = (ang + dt * 1.05) % TAU;
    };

    let raf = 0;
    let visible = true;
    const loop = (now: number) => {
      frame(now);
      raf = visible && !reduce ? requestAnimationFrame(loop) : 0;
    };
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(loop);
    });
    io.observe(cv);
    raf = requestAnimationFrame(loop);
    const still = reduce ? window.setInterval(() => frame(performance.now()), 2000) : 0;
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      window.clearInterval(still);
    };
  }, []);

  return <canvas ref={ref} className="nhc-radar" role="img" aria-label="Radar of options flow across the Magnificent 7 and SPX" />;
}
