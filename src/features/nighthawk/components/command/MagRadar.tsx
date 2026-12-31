"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "#ff6b2b";
const UP = "#34d399";
const DN = "#fb7185";
const NEUTRAL = "#cbd5e1";

type Blip = { t: RadarTicker; ang: number; lit: number; fire: number };

/**
 * Canvas radar for the Mag 7 + SPX. Distance from the center is how fast options money
 * is hitting a name (outer ring = fastest); color is the flow bias. Names with a live
 * Night Hawk play glow orange, and each new print sends a ripple out from its name.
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
      else st.blips.set(t.ticker, { t, ang: -Math.PI / 2 + (i * Math.PI * 2) / Math.max(1, tickers.length), lit: 0, fire: 0 });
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
    const D = Math.min(window.devicePixelRatio || 1, 2);
    const fit = () => {
      const r = cv.getBoundingClientRect();
      W = r.width;
      H = r.height;
      cv.width = W * D;
      cv.height = H * D;
      x.setTransform(D, 0, 0, D, 0, 0);
      cx = W / 2;
      cy = H / 2;
      Rr = Math.min(W, H) / 2 - 38;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    let ang = -Math.PI / 2;
    const st = state.current;

    const frame = () => {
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
      x.font = "600 9px ui-monospace,monospace";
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
      x.shadowBlur = 0;
      x.lineWidth = 1;

      for (const b of st.blips.values()) {
        let d = (ang - b.ang) % 6.283;
        if (d < 0) d += 6.283;
        if (d < 0.05) b.lit = 1;
        b.lit *= 0.985;
        const radius = 0.34 + b.t.heat * 0.58;
        const px = cx + Math.cos(b.ang) * Rr * radius;
        const py = cy + Math.sin(b.ang) * Rr * radius;
        if (b.fire > 0.98) st.ripples.push({ x: px, y: py, k: 0, c: b.t.bias === "bear" ? DN : UP });
        const isLive = st.live.has(b.t.ticker);
        const col = isLive ? HAWK : b.t.bias === "bull" ? UP : b.t.bias === "bear" ? DN : NEUTRAL;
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
        x.arc(px, py, 14 + b.t.heat * 14, 0, 7);
        x.fill();
        x.globalAlpha = 1;
        x.shadowColor = col;
        x.shadowBlur = 18 * a;
        x.fillStyle = col;
        x.beginPath();
        x.arc(px, py, 5 + b.t.heat * 3, 0, 7);
        x.fill();
        x.shadowBlur = 0;
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px, py, 2, 0, 7);
        x.fill();
        const right = Math.cos(b.ang) >= -0.01;
        const lx = px + (right ? 14 : -14);
        const ly = py - 12;
        x.textAlign = right ? "left" : "right";
        x.font = "800 12px Inter,system-ui,sans-serif";
        x.fillStyle = `rgba(255,255,255,${0.65 + 0.35 * a})`;
        x.fillText(b.t.ticker, lx, ly);
        if (b.t.change_pct != null) {
          x.font = "600 10px ui-monospace,monospace";
          x.fillStyle = b.t.change_pct >= 0 ? UP : DN;
          x.fillText(`${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`, lx, ly + 13);
        }
        if (isLive) {
          x.font = "700 9px ui-monospace,monospace";
          x.fillStyle = HAWK;
          x.fillText("PLAY LIVE", lx, ly + 26);
        }
        b.fire *= 0.97;
      }
      for (let i = st.ripples.length - 1; i >= 0; i--) {
        const r = st.ripples[i];
        r.k += 0.018;
        if (r.k > 1) {
          st.ripples.splice(i, 1);
          continue;
        }
        x.strokeStyle = r.c;
        x.globalAlpha = 1 - r.k;
        x.lineWidth = 2;
        x.beginPath();
        x.arc(r.x, r.y, 6 + r.k * 60, 0, 7);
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
      if (!reduce) ang += 0.018;
    };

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
    loop();
    const still = reduce ? window.setInterval(frame, 2000) : 0;
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      window.clearInterval(still);
    };
  }, []);

  return <canvas ref={ref} className="nhc-radar" role="img" aria-label="Radar of options flow across the Magnificent 7 and SPX" />;
}
