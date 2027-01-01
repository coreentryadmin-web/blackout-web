"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const ACCENT = "255,122,61";
const UP = "61,214,140";
const DN = "255,107,107";
const NEUTRAL = "214,218,226";

type Blip = { t: RadarTicker; ang: number; lit: number; fire: number };

/**
 * Canvas radar for the Mag 7 + SPX: a field of fine dots that lights up around each name. Distance
 * from the center is how fast options money is hitting it (rim = fastest), the size of its glow says
 * the same, and color is the flow bias. Names with a live Night Hawk play turn orange, and each new
 * print sends a ring out from its name.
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
      S = Math.max(1, Math.min(1.25, Math.min(W, H) / 620));
      Rr = Math.round(Math.min(W, H) / 2 - 20);
    };
    // A dark edge keeps the dots from running through the words.
    const say = (text: string, px: number, py: number, font: string, color: string) => {
      x.font = font;
      x.lineJoin = "round";
      x.lineWidth = 5;
      x.strokeStyle = "rgba(8,9,10,.9)";
      x.strokeText(text, Math.round(px), Math.round(py));
      x.fillStyle = color;
      x.fillText(text, Math.round(px), Math.round(py));
      x.lineWidth = 1;
    };
    const sans = `${getComputedStyle(cv).fontFamily || "Inter"}, system-ui, sans-serif`;
    const st = state.current;
    const spot = (b: Blip) => {
      const r = Rr * (0.3 + b.t.heat * 0.58);
      return { px: Math.round(cx + Math.cos(b.ang) * r), py: Math.round(cy + Math.sin(b.ang) * r) };
    };
    const colorOf = (b: Blip) => (st.live.has(b.t.ticker) ? ACCENT : b.t.bias === "bull" ? UP : b.t.bias === "bear" ? DN : NEUTRAL);

    // Every dot belongs to the name that lights it most. Worked out only when something moved.
    type Dot = { x: number; y: number; a: number; r: number; glow: number; c: string };
    let dots: Dot[] = [];
    let made = "";
    const still = document.createElement("canvas");
    const field = () => {
      const blips = [...st.blips.values()].map((b) => ({ ...spot(b), c: colorOf(b), s: (34 + b.t.heat * 62) * S }));
      const sig = `${cv.width}x${cv.height}|${blips.map((b) => `${b.px},${b.py},${b.c},${b.s | 0}`).join("|")}`;
      if (sig === made) return;
      made = sig;
      dots = [];
      // Leave clear space where the words go.
      const words = [...st.blips.values()].map((b) => {
        const { px, py } = spot(b);
        if (Math.sin(b.ang) > 0.9) return [px - 36 * S, py + 12 * S, px + 36 * S, py + 50 * S];
        const right = Math.cos(b.ang) >= -0.01;
        const h = st.live.has(b.t.ticker) ? 36 : 21;
        return right ? [px, py - 17 * S, px + 74 * S, py + h * S] : [px - 74 * S, py - 17 * S, px, py + h * S];
      });
      const step = Math.round(8 * S);
      const n = Math.floor((Rr - 8) / step);
      for (let gy = -n; gy <= n; gy++) {
        for (let gx = -n; gx <= n; gx++) {
          const dx = gx * step;
          const dy = gy * step;
          const r = Math.hypot(dx, dy);
          if (r > Rr - 10 || r < 20 * S) continue;
          const px = Math.round(cx + dx);
          const py = Math.round(cy + dy);
          if (words.some(([l, t, rt, bt]) => px > l && px < rt && py > t && py < bt)) continue;
          let glow = 0;
          let col = NEUTRAL;
          for (const b of blips) {
            const d = ((px - b.px) ** 2 + (py - b.py) ** 2) / (2 * b.s * b.s);
            const g = d > 6 ? 0 : Math.exp(-d);
            if (g > glow) {
              glow = g;
              col = b.c;
            }
          }
          dots.push({ x: px, y: py, a: Math.atan2(dy, dx), r: r / Rr, glow, c: glow > 0.06 ? col : NEUTRAL });
        }
      }
      dots.sort((p, q) => (p.c < q.c ? -1 : p.c > q.c ? 1 : 0));

      const D = cv.width / W;
      still.width = cv.width;
      still.height = cv.height;
      const s = still.getContext("2d");
      if (!s) return;
      s.setTransform(D, 0, 0, D, 0, 0);
      for (const d of dots) {
        s.fillStyle = `rgba(${d.c},${Math.min(1, 0.13 + d.glow * 0.6).toFixed(3)})`;
        const size = d.glow > 0.55 ? 3 : d.glow > 0.16 ? 2 : 1;
        s.fillRect(d.x, d.y, size, size);
      }
      s.strokeStyle = "rgba(255,255,255,.075)";
      for (let i = 1; i <= 3; i++) {
        s.beginPath();
        s.arc(cx, cy, (Rr * i) / 4, 0, 7);
        s.stroke();
      }
      for (let i = 0; i < 240; i++) tick(s, i, `rgba(255,255,255,${i % 20 === 0 ? 0.7 : i % 5 === 0 ? 0.34 : 0.17})`);
    };
    const tick = (g: CanvasRenderingContext2D, i: number, color: string) => {
      const a = (i / 240) * 6.28319;
      const l = i % 20 === 0 ? 13 : i % 5 === 0 ? 8 : 5;
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * Rr, cy + Math.sin(a) * Rr);
      g.lineTo(cx + Math.cos(a) * (Rr + l), cy + Math.sin(a) * (Rr + l));
      g.stroke();
    };
    const behind = (a: number) => {
      const d = (ang - a) % 6.28319;
      return d < 0 ? d + 6.28319 : d;
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(box);
    let ang = -Math.PI / 2;

    const frame = () => {
      x.clearRect(0, 0, W, H);
      if (Rr <= 0) return;
      field();

      x.save();
      x.beginPath();
      x.arc(cx, cy, Rr, 0, 7);
      x.clip();
      for (const b of st.blips.values()) {
        const { px, py } = spot(b);
        const c = colorOf(b);
        const r = (70 + b.t.heat * 120) * S;
        const g = x.createRadialGradient(px, py, 0, px, py, r);
        g.addColorStop(0, `rgba(${c},${(0.15 + 0.13 * Math.max(b.lit, b.fire)).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(${c},.045)`);
        g.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(px, py, r, 0, 7);
        x.fill();
      }
      x.restore();
      // The still part of the dial is drawn once. Each frame only adds what the hand just lit.
      x.drawImage(still, 0, 0, W, H);
      let last = "";
      for (const d of dots) {
        const wake = 1 - behind(d.a) / 1.5;
        if (wake <= 0.05) continue;
        if (d.c !== last) {
          x.fillStyle = `rgb(${d.c})`;
          last = d.c;
        }
        const lit = wake * wake;
        x.globalAlpha = lit * (0.3 + d.glow * 0.7);
        const s = d.glow > 0.55 ? 3 : d.glow > 0.16 || lit > 0.75 ? 2 : 1;
        x.fillRect(d.x, d.y, s, s);
      }
      x.globalAlpha = 1;
      // The bezel warms up as the hand goes by.
      for (let i = 0; i < 240; i++) {
        const near = 1 - behind((i / 240) * 6.28319) / 0.5;
        if (near > 0) tick(x, i, `rgba(${ACCENT},${(0.25 + near * 0.75).toFixed(3)})`);
      }

      if (typeof x.createConicGradient === "function") {
        const cg = x.createConicGradient(ang - 1.1, cx, cy);
        cg.addColorStop(0, `rgba(${ACCENT},0)`);
        cg.addColorStop(0.175, `rgba(${ACCENT},.17)`);
        cg.addColorStop(0.1751, `rgba(${ACCENT},0)`);
        x.fillStyle = cg;
        x.beginPath();
        x.arc(cx, cy, Rr, 0, 7);
        x.fill();
      }
      const hx = cx + Math.cos(ang) * Rr;
      const hy = cy + Math.sin(ang) * Rr;
      const hand = x.createLinearGradient(cx, cy, hx, hy);
      hand.addColorStop(0, `rgba(${ACCENT},0)`);
      hand.addColorStop(0.35, `rgba(${ACCENT},.45)`);
      hand.addColorStop(1, "rgba(255,214,190,1)");
      x.strokeStyle = hand;
      x.lineWidth = 1.5;
      x.beginPath();
      x.moveTo(cx, cy);
      x.lineTo(hx, hy);
      x.stroke();
      x.lineWidth = 1;
      x.strokeStyle = "rgba(255,255,255,.22)";
      x.beginPath();
      x.arc(cx, cy, 9 * S, 0, 7);
      x.stroke();
      x.fillStyle = `rgb(${ACCENT})`;
      x.beginPath();
      x.arc(cx, cy, 2.5 * S, 0, 7);
      x.fill();

      for (const b of st.blips.values()) {
        if (behind(b.ang) < 0.05) b.lit = 1;
        b.lit *= 0.985;
        const { px, py } = spot(b);
        const c = colorOf(b);
        if (b.fire > 0.98) st.ripples.push({ x: px, y: py, k: 0, c });
        const on = Math.max(b.lit, b.fire);
        x.fillStyle = "rgba(8,9,10,.85)";
        x.beginPath();
        x.arc(px, py, 9 * S, 0, 7);
        x.fill();
        x.strokeStyle = `rgba(${c},${(0.45 + on * 0.55).toFixed(3)})`;
        x.lineWidth = 1.25;
        x.beginPath();
        x.arc(px, py, 9 * S, 0, 7);
        x.stroke();
        x.fillStyle = `rgb(${c})`;
        x.beginPath();
        x.arc(px, py, 3.5 * S, 0, 7);
        x.fill();
        x.lineWidth = 1;

        const right = Math.cos(b.ang) >= -0.01;
        // The name at the bottom gets its label underneath, clear of its neighbours.
        const under = Math.sin(b.ang) > 0.9;
        const lx = under ? px : px + (right ? 17 : -17) * S;
        const ly = under ? py + 29 * S : py;
        x.textAlign = under ? "center" : right ? "left" : "right";
        say(b.t.ticker, lx, ly - 2 * S, `600 ${Math.round(15 * S)}px ${sans}`, "#fff");
        if (b.t.change_pct != null) {
          const pct = `${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%`;
          say(pct, lx, ly + 14 * S, `500 ${Math.round(12.5 * S)}px ${sans}`, `rgb(${b.t.change_pct >= 0 ? UP : DN})`);
        }
        if (st.live.has(b.t.ticker)) say("Play live", lx, ly + 30 * S, `600 ${Math.round(12 * S)}px ${sans}`, `rgb(${ACCENT})`);
        b.fire *= 0.97;
      }
      for (let i = st.ripples.length - 1; i >= 0; i--) {
        const r = st.ripples[i];
        r.k += 0.014;
        if (r.k > 1) {
          st.ripples.splice(i, 1);
          continue;
        }
        x.strokeStyle = `rgba(${r.c},${((1 - r.k) * 0.8).toFixed(3)})`;
        x.beginPath();
        x.arc(r.x, r.y, (9 + r.k * 70) * S, 0, 7);
        x.stroke();
      }
      if (!reduce) ang += 0.011;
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
    const slow = reduce ? window.setInterval(frame, 2000) : 0;
    return () => {
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
      window.clearInterval(slow);
    };
  }, []);

  return <canvas ref={ref} className="nhc-radar" role="img" aria-label="Radar of options flow across the Magnificent 7 and SPX" />;
}
