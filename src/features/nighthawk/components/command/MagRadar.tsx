"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "#ff6b2b";
const UP = "#34d399";
const DN = "#fb7185";
const NEUTRAL = "#cbd5e1";

type Blip = { t: RadarTicker; ang: number; lit: number; fire: number; run: number };

/**
 * Canvas radar for the Mag 7 + SPX. Each name sits at the end of a beam; the length of the beam is how fast options money
 * is hitting a name (touching the rim = fastest); color is the flow bias. Names with a live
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
      else st.blips.set(t.ticker, { t, ang: -Math.PI / 2 + (i * Math.PI * 2) / Math.max(1, tickers.length), lit: 0, fire: 0, run: i / 8 });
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
    const box = cv.parentElement ?? cv;
    let S = 1;
    // One drawn pixel has to land on exactly one screen pixel. The panel's own size and position are
    // fractions, and stretching the drawing to fit them is what made the labels look soft.
    const fit = () => {
      const D = Math.min(window.devicePixelRatio || 1, 3);
      const r = box.getBoundingClientRect();
      cv.width = Math.floor(r.width * D);
      cv.height = Math.floor(r.height * D);
      W = cv.width / D;
      H = cv.height / D;
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      const left = r.left + box.clientLeft;
      cv.style.left = `${Math.ceil(left * D) / D - left}px`;
      x.setTransform(D, 0, 0, D, 0, 0);
      cx = Math.round(W / 2) + 0.5;
      cy = Math.round(H / 2) + 0.5;
      // Text grows with the dial, so it stays in proportion on a big screen.
      S = Math.max(1, Math.min(1.3, Math.min(W, H) / 560));
      Rr = Math.round(Math.min(W, H) / 2 - 34);
    };
    // A dark edge keeps the rings from running through the words.
    const say = (text: string, px: number, py: number, font: string, color: string) => {
      x.font = font;
      x.lineJoin = "round";
      x.lineWidth = 4;
      x.strokeStyle = "rgba(11,12,14,.92)";
      x.strokeText(text, Math.round(px), Math.round(py));
      x.fillStyle = color;
      x.fillText(text, Math.round(px), Math.round(py));
      x.lineWidth = 1;
    };
    const sans = "Inter,system-ui,sans-serif";
    // The hawk's eye. It follows the sweep.
    const eye = () => {
      const r = 34 * S;
      x.fillStyle = "#060607";
      x.beginPath();
      x.arc(cx, cy, r + 6, 0, 7);
      x.fill();
      const iris = x.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
      iris.addColorStop(0, "#ffe2a8");
      iris.addColorStop(0.45, "#ff9a3d");
      iris.addColorStop(0.8, HAWK);
      iris.addColorStop(1, "#8a2c08");
      x.fillStyle = iris;
      x.beginPath();
      x.arc(cx, cy, r, 0, 7);
      x.fill();
      x.strokeStyle = "rgba(90,24,0,.45)";
      for (let i = 0; i < 40; i++) {
        const a = (i / 40) * 6.283;
        x.beginPath();
        x.moveTo(cx + Math.cos(a) * r * 0.58, cy + Math.sin(a) * r * 0.58);
        x.lineTo(cx + Math.cos(a) * r * 0.94, cy + Math.sin(a) * r * 0.94);
        x.stroke();
      }
      const ox = cx + Math.cos(ang) * r * 0.2;
      const oy = cy + Math.sin(ang) * r * 0.2;
      x.fillStyle = "#060202";
      x.beginPath();
      x.arc(ox, oy, r * 0.46, 0, 7);
      x.fill();
      x.fillStyle = "rgba(255,255,255,.95)";
      x.beginPath();
      x.arc(ox + r * 0.15, oy - r * 0.05, r * 0.08, 0, 7);
      x.fill();
      // A heavy brow, so it glares instead of staring.
      x.save();
      x.beginPath();
      x.arc(cx, cy, r + 1, 0, 7);
      x.clip();
      x.fillStyle = "#060607";
      x.beginPath();
      x.moveTo(cx - r * 1.1, cy - r * 1.1);
      x.lineTo(cx + r * 1.1, cy - r * 1.1);
      x.lineTo(cx + r * 1.1, cy - r * 0.72);
      x.quadraticCurveTo(cx, cy - r * 0.42, cx - r * 1.1, cy - r * 0.12);
      x.closePath();
      x.fill();
      x.restore();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    let ang = -Math.PI / 2;
    const st = state.current;

    const frame = () => {
      x.clearRect(0, 0, W, H);
      if (Rr <= 0) return;
      let g = x.createRadialGradient(cx, cy, 0, cx, cy, Rr * 1.1);
      g.addColorStop(0, "rgba(255,107,43,.26)");
      g.addColorStop(0.55, "rgba(255,107,43,.07)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, Rr * 1.1, 0, 7);
      x.fill();
      for (let i = 1; i <= 5; i++) {
        x.beginPath();
        x.arc(cx, cy, (Rr * i) / 5, 0, 7);
        x.strokeStyle = `rgba(255,140,80,${i === 5 ? 0.85 : 0.17})`;
        x.lineWidth = i === 5 ? 2 : 1;
        x.stroke();
      }
      x.lineWidth = 1;
      x.textAlign = "left";
      say("Heavy flow", cx + 7, cy - Rr + 8 + 11 * S, `600 ${Math.round(11 * S)}px ${sans}`, "rgba(255,200,160,.8)");
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * 6.283;
        const l = i % 6 === 0 ? 10 : 4;
        x.strokeStyle = `rgba(255,140,80,${i % 6 === 0 ? 0.75 : 0.35})`;
        x.beginPath();
        x.moveTo(cx + Math.cos(a) * Rr, cy + Math.sin(a) * Rr);
        x.lineTo(cx + Math.cos(a) * (Rr + l), cy + Math.sin(a) * (Rr + l));
        x.stroke();
      }
      if (typeof x.createConicGradient === "function") {
        const cg = x.createConicGradient(ang - 1.4, cx, cy);
        cg.addColorStop(0, "rgba(255,107,43,0)");
        cg.addColorStop(0.22, "rgba(255,107,43,.42)");
        cg.addColorStop(0.2228, "rgba(255,107,43,0)");
        x.fillStyle = cg;
        x.beginPath();
        x.arc(cx, cy, Rr, 0, 7);
        x.fill();
      }
      x.strokeStyle = "rgba(255,190,140,.95)";
      x.lineWidth = 2;
      x.shadowColor = HAWK;
      x.shadowBlur = 8;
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
        const px = Math.round(cx + Math.cos(b.ang) * Rr * radius) + 0.5;
        const py = Math.round(cy + Math.sin(b.ang) * Rr * radius) + 0.5;
        if (b.fire > 0.98) st.ripples.push({ x: px, y: py, k: 0, c: b.t.bias === "bear" ? DN : UP });
        const isLive = st.live.has(b.t.ticker);
        const col = isLive ? HAWK : b.t.bias === "bull" ? UP : b.t.bias === "bear" ? DN : NEUTRAL;
        const beam = x.createLinearGradient(cx, cy, px, py);
        beam.addColorStop(0, `${col}00`);
        beam.addColorStop(1, `${col}b3`);
        x.strokeStyle = beam;
        x.lineWidth = (2 + b.t.heat * 4) * S;
        x.lineCap = "round";
        x.beginPath();
        x.moveTo(cx, cy);
        x.lineTo(px, py);
        x.stroke();
        x.lineWidth = 1;
        x.lineCap = "butt";
        // Money running out along the beam, faster for a busier name.
        if (!reduce) b.run = (b.run + 0.0015 + b.t.heat * 0.007) % 1;
        x.fillStyle = "#fff";
        for (let i = 0; i < 3; i++) {
          const k = (b.run + i / 3) % 1;
          x.globalAlpha = 0.75 * Math.sin(k * Math.PI);
          x.beginPath();
          x.arc(cx + (px - cx) * k, cy + (py - cy) * k, 1.6 * S, 0, 7);
          x.fill();
        }
        x.globalAlpha = 1;
        const a = 0.35 + 0.65 * Math.max(b.lit, b.fire, isLive ? 0.7 : 0);
        x.fillStyle = col;
        x.globalAlpha = 0.16 * a;
        x.beginPath();
        x.arc(px, py, (12 + b.t.heat * 12) * S, 0, 7);
        x.fill();
        x.globalAlpha = 1;
        x.shadowColor = col;
        x.shadowBlur = 8 * a;
        x.fillStyle = col;
        x.beginPath();
        x.arc(px, py, (5.5 + b.t.heat * 3) * S, 0, 7);
        x.fill();
        x.shadowBlur = 0;
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px, py, 2, 0, 7);
        x.fill();
        const right = Math.cos(b.ang) >= -0.01;
        // The name at the bottom gets its label underneath, clear of its neighbours.
        const under = Math.sin(b.ang) > 0.9;
        const lx = under ? px : px + (right ? 15 : -15) * S;
        const ly = under ? py + 28 * S : py;
        x.textAlign = under ? "center" : right ? "left" : "right";
        say(b.t.ticker, lx, ly - 2 * S, `800 ${Math.round(16 * S)}px ${sans}`, "#fff");
        if (b.t.change_pct != null) {
          const pct = `${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`;
          say(pct, lx, ly + 14 * S, `700 ${Math.round(13 * S)}px ${sans}`, b.t.change_pct >= 0 ? UP : DN);
        }
        if (isLive) say("Play live", lx, ly + 30 * S, `700 ${Math.round(12 * S)}px ${sans}`, HAWK);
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
      eye();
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
