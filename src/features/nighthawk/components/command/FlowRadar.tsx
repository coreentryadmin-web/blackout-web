"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal } from "@/lib/nighthawk/radar-build";

const ACCENT = "255,122,61";
const UP = "61,214,140";
const DN = "255,107,107";
const NEUTRAL = "205,211,222";
const TAU = Math.PI * 2;
/** What the page behind the canvas looks like. Ridges are filled with it so near ones hide far ones. */
const GROUND = "#050506";

/** One mountain. `height` runs from 0 to 1, `note` is the line under its name. */
export type FlowPeak = { ticker: string; change: number | null; lean: "bull" | "bear" | "flat"; height: number; note: string };

type Peak = { t: FlowPeak; ang: number; h: number; lit: number };
type Wave = { ix: number; k: number };

/**
 * The market as a living landscape. Each name is a mountain: its height is how much options money is
 * hitting it, its color which way that money leans. A hand sweeps the ground and climbs over whatever
 * is in its way, and each new print sends a wave out from its name. Names with a live Night Hawk play
 * turn orange. Click a mountain to chart it. Drawn on a plain 2D canvas, so it needs no graphics library.
 */
export function FlowRadar({ peaks: tickers, live, latest, picked, onPick }: { peaks: FlowPeak[]; live: Set<string>; latest: RadarSignal | null; picked: string | null; onPick: (ticker: string) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<{ peaks: Peak[]; waves: Wave[]; live: Set<string>; lastSig: string; picked: string | null; spots: { ticker: string; x: number; y: number; w: number; top: number }[] }>({ peaks: [], waves: [], live: new Set(), lastSig: "", picked: null, spots: [] });

  // Keep the peaks in sync with the latest data without restarting the animation.
  useEffect(() => {
    const st = state.current;
    st.waves = st.peaks.length === tickers.length ? st.waves : [];
    st.peaks = tickers.map((t, i) => {
      const had = st.peaks.find((p) => p.t.ticker === t.ticker);
      return { t, ang: -Math.PI / 2 + ((i + 0.5) * TAU) / Math.max(1, tickers.length), h: had?.h ?? 0, lit: had?.lit ?? 0 };
    });
    st.live = live;
    st.picked = picked;
  }, [tickers, live, picked]);

  useEffect(() => {
    if (!latest) return;
    const k = `${latest.at}${latest.ticker}${latest.strike}`;
    const st = state.current;
    if (st.lastSig && st.lastSig !== k) {
      const ix = st.peaks.findIndex((p) => p.t.ticker === latest.ticker);
      if (ix >= 0 && st.waves.length < 4) st.waves.push({ ix, k: 0 });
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

    // The ground is a grid of points kept in rows, back to front. Each point knows how much every
    // name lifts it, so a mountain can grow or sink without working the grid out again.
    type Row = { gy: number; gx: number[]; pull: Float32Array[]; top: number[]; ang: number[]; r: number[] };
    let rows: Row[] = [];
    let made = "";
    let grain = 1;
    let cost = 0;
    const PLACE = 0.63;
    const WIDE = 0.115;

    // One drawn pixel has to land on exactly one screen pixel, or everything looks soft. The panel's
    // own size and position are fractions.
    const fit = () => {
      const D = Math.min(window.devicePixelRatio || 1, 2);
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
      R = Math.round(Math.min(W * 0.45, (H - 84) / 1.66));
      S = Math.max(0.92, Math.min(1.15, R / 400));
      cx = Math.round(W / 2);
      cy = Math.round(H - R * 0.87 - 14);
      made = "";
    };

    const build = () => {
      const key = `${W}x${H}x${st.peaks.length}x${grain}`;
      if (key === made || R <= 0) return;
      made = key;
      rows = [];
      const step = 1 / Math.round(Math.max(22, Math.min(46, R / 11.5) * grain));
      const n = Math.floor(0.985 / step);
      for (let j = -n; j <= n; j++) {
        const row: Row = { gy: j * step, gx: [], pull: [], top: [], ang: [], r: [] };
        for (let i = -n; i <= n; i++) {
          const px = i * step;
          const r = Math.hypot(px, row.gy);
          if (r > 0.985) continue;
          const pull = new Float32Array(st.peaks.length);
          let top = 0;
          st.peaks.forEach((p, k) => {
            const d = ((px - Math.cos(p.ang) * PLACE) ** 2 + (row.gy - Math.sin(p.ang) * PLACE) ** 2) / (2 * WIDE * WIDE);
            pull[k] = d > 7 ? 0 : Math.exp(-d);
            if (pull[k] > (pull[top] ?? 0)) top = k;
          });
          row.gx.push(px);
          row.pull.push(pull);
          row.top.push(top);
          row.ang.push(Math.atan2(row.gy, px));
          row.r.push(r);
        }
        if (row.gx.length > 1) rows.push(row);
      }
    };

    // Camera: looking down at the dial from an angle, leaning a little toward the pointer.
    let yaw = 0;
    let tilt = 1.0;
    let aimX = 0;
    let aimY = 0;
    let ang = -2.2;
    let t = 0;
    let sy = 0;
    let cyw = 1;
    let st1 = 0;
    let ct1 = 1;
    const aim = () => {
      const wantYaw = aimX * 0.3 + (reduce ? 0 : Math.sin(t * 0.004) * 0.1);
      const wantTilt = 1.0 + aimY * 0.12;
      yaw += (wantYaw - yaw) * 0.05;
      tilt += (wantTilt - tilt) * 0.05;
      sy = Math.sin(yaw);
      cyw = Math.cos(yaw);
      st1 = Math.sin(tilt);
      ct1 = Math.cos(tilt);
    };
    let ox = 0;
    let oy = 0;
    /** Ground point (in dial radii) and height (in dial radii) to a screen point, left in ox and oy. */
    const put = (gx: number, gy: number, h: number) => {
      const X = gx * cyw - gy * sy;
      const Y = gx * sy + gy * cyw;
      const k = 2.9 / (2.9 - Y * st1 - h * ct1);
      ox = cx + X * k * R;
      oy = cy + (Y * ct1 - h * st1) * k * R;
    };
    const behind = (a: number) => {
      const d = (ang - a) % TAU;
      return d < 0 ? d + TAU : d;
    };
    const colorOf = (p: Peak) => (st.live.has(p.t.ticker) ? ACCENT : p.t.lean === "bull" ? UP : p.t.lean === "bear" ? DN : NEUTRAL);
    const liftAt = (gx: number, gy: number) => {
      let h = 0;
      for (const p of st.peaks) {
        const d = ((gx - Math.cos(p.ang) * PLACE) ** 2 + (gy - Math.sin(p.ang) * PLACE) ** 2) / (2 * WIDE * WIDE);
        if (d < 7) h += Math.exp(-d) * p.h;
      }
      return h;
    };

    const ring = (r: number, color: string, width = 1) => {
      x.strokeStyle = color;
      x.lineWidth = width;
      x.beginPath();
      for (let i = 0; i <= 120; i++) {
        put(Math.cos((i / 120) * TAU) * r, Math.sin((i / 120) * TAU) * r, 0);
        if (i) x.lineTo(ox, oy);
        else x.moveTo(ox, oy);
      }
      x.stroke();
      x.lineWidth = 1;
    };

    /** The sweep, drawn along the ground so it climbs the mountains. */
    const hand = () => {
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      for (const [width, alpha] of [
        [7, 0.16],
        [1.75, 1],
      ]) {
        x.beginPath();
        for (let i = 0; i <= 60; i++) {
          const r = (i / 60) * 0.985;
          put(c * r, s * r, liftAt(c * r, s * r) + 0.004);
          if (i) x.lineTo(ox, oy);
          else x.moveTo(ox, oy);
        }
        const ex = ox;
        const ey = oy;
        put(0, 0, 0);
        const g = x.createLinearGradient(ox, oy, ex, ey);
        g.addColorStop(0, `rgba(${ACCENT},0)`);
        g.addColorStop(0.4, `rgba(${ACCENT},${0.55 * alpha})`);
        g.addColorStop(1, `rgba(255,205,175,${alpha})`);
        x.strokeStyle = g;
        x.lineWidth = width;
        x.lineJoin = "round";
        x.stroke();
      }
      x.lineWidth = 1;
    };

    const frame = () => {
      if (!reduce) t++;
      aim();
      build();
      x.clearRect(0, 0, W, H);
      if (R <= 0) return;
      for (const p of st.peaks) {
        const want = p.t.height <= 0 ? 0.03 : 0.07 + p.t.height * 0.52;
        p.h += (want - p.h) * (reduce ? 1 : 0.035);
        if (behind(p.ang) < 0.05) p.lit = 1;
        p.lit *= 0.982;
      }
      for (let i = st.waves.length - 1; i >= 0; i--) {
        st.waves[i].k += 0.009;
        if (st.waves[i].k > 1) st.waves.splice(i, 1);
      }

      // Light pooled on the ground under each mountain.
      for (const p of st.peaks) {
        put(Math.cos(p.ang) * PLACE, Math.sin(p.ang) * PLACE, p.h * 0.3);
        const rr = R * (0.2 + p.h * 0.5);
        const g = x.createRadialGradient(ox, oy, 0, ox, oy, rr);
        g.addColorStop(0, `rgba(${colorOf(p)},${(0.13 + p.h * 0.24 + p.lit * 0.1).toFixed(3)})`);
        g.addColorStop(1, `rgba(${colorOf(p)},0)`);
        x.fillStyle = g;
        x.fillRect(ox - rr, oy - rr, rr * 2, rr * 2);
      }

      ring(1.0, "rgba(255,255,255,.16)");
      for (let i = 0; i < 240; i++) {
        const a = (i / 240) * TAU;
        const near = Math.max(0, 1 - behind(a) / 0.6);
        const l = i % 20 === 0 ? 0.05 : i % 5 === 0 ? 0.03 : 0.017;
        x.strokeStyle = near > 0 ? `rgba(${ACCENT},${(0.25 + near * 0.75).toFixed(3)})` : `rgba(255,255,255,${i % 20 === 0 ? 0.7 : i % 5 === 0 ? 0.34 : 0.17})`;
        put(Math.cos(a) * 1.018, Math.sin(a) * 1.018, 0);
        x.beginPath();
        x.moveTo(ox, oy);
        put(Math.cos(a) * (1.018 + l), Math.sin(a) * (1.018 + l), 0);
        x.lineTo(ox, oy);
        x.stroke();
      }

      const colors = st.peaks.map(colorOf);
      const centers = st.waves.map((w) => ({ gx: Math.cos(st.peaks[w.ix]?.ang ?? 0) * PLACE, gy: Math.sin(st.peaks[w.ix]?.ang ?? 0) * PLACE, r: w.k * 0.9, a: 1 - w.k }));
      const xs: number[] = [];
      const ys: number[] = [];
      const hs: number[] = [];
      const ls: number[] = [];
      for (const row of rows) {
        const n = row.gx.length;
        for (let i = 0; i < n; i++) {
          let h = 0;
          const pull = row.pull[i];
          for (let k = 0; k < pull.length; k++) h += pull[k] * st.peaks[k].h;
          const wake = 1 - behind(row.ang[i]) / 1.7;
          let light = wake > 0 ? wake * wake : 0;
          for (const w of centers) {
            const d = Math.abs(Math.hypot(row.gx[i] - w.gx, row.gy - w.gy) - w.r);
            if (d < 0.05) {
              const up = (1 - d / 0.05) * w.a;
              h += up * 0.045;
              light = Math.max(light, up);
            }
          }
          // A slow swell keeps the plain from ever looking frozen.
          h += Math.sin(row.r[i] * 16 - t * 0.02) * 0.0035;
          put(row.gx[i], row.gy, h);
          xs[i] = ox;
          ys[i] = oy;
          hs[i] = h;
          ls[i] = light;
        }
        // Hide what is behind this ridge, then draw its line.
        x.beginPath();
        x.moveTo(xs[0], ys[0]);
        for (let i = 1; i < n; i++) x.lineTo(xs[i], ys[i]);
        put(row.gx[n - 1], row.gy, 0);
        x.lineTo(ox, oy + 2);
        put(row.gx[0], row.gy, 0);
        x.lineTo(ox, oy + 2);
        x.closePath();
        x.globalAlpha = 0.72;
        x.fillStyle = GROUND;
        x.fill();
        x.globalAlpha = 1;
        // Only the parts that rise get a line; the plain stays a field of points.
        let style = "";
        for (let i = 1; i < n; i++) {
          const h = (hs[i] + hs[i - 1]) / 2;
          if (h < 0.016) {
            if (style) x.stroke();
            style = "";
            continue;
          }
          const near = row.pull[i][row.top[i]];
          // Rounded, so neighbours share a style and go down in one stroke.
          const a = Math.round(Math.min(1, 0.1 + near * 0.5 + h * 0.5 + ls[i] * 0.35) * 12) / 12;
          const next = `rgba(${colors[row.top[i]] ?? NEUTRAL},${a.toFixed(2)})`;
          if (next !== style) {
            if (style) x.stroke();
            style = next;
            x.strokeStyle = next;
            x.beginPath();
            x.moveTo(xs[i - 1], ys[i - 1]);
          }
          x.lineTo(xs[i], ys[i]);
        }
        if (style) x.stroke();
        let last = "";
        for (let i = 0; i < n; i++) {
          const h = hs[i];
          const c = h > 0.3 ? "255,255,255" : h > 0.022 ? (colors[row.top[i]] ?? NEUTRAL) : NEUTRAL;
          if (c !== last) {
            x.fillStyle = `rgb(${c})`;
            last = c;
          }
          x.globalAlpha = Math.min(1, 0.2 + h * 1.9 + ls[i] * 0.5);
          const s = h > 0.1 || ls[i] > 0.75 ? 2 : 1;
          x.fillRect(Math.round(xs[i]), Math.round(ys[i]), s, s);
        }
        x.globalAlpha = 1;
      }

      hand();
      put(0, 0, 0);
      x.fillStyle = `rgb(${ACCENT})`;
      x.beginPath();
      x.arc(ox, oy, 3 * S, 0, 7);
      x.fill();

      // A pin on every summit, far ones first.
      const pins = [...st.peaks].sort((a, b) => Math.sin(a.ang + yaw) - Math.sin(b.ang + yaw));
      st.spots = [];
      for (const p of pins) {
        const on = st.picked === p.t.ticker;
        const c = colorOf(p);
        put(Math.cos(p.ang) * PLACE, Math.sin(p.ang) * PLACE, p.h);
        const px = Math.round(ox);
        const py = Math.round(oy);
        const top = py - Math.round(20 * S);
        x.strokeStyle = `rgba(${c},.8)`;
        x.beginPath();
        x.moveTo(px + 0.5, py);
        x.lineTo(px + 0.5, top);
        x.stroke();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px + 0.5, py, 2.5 * S + p.lit * 1.5, 0, 7);
        x.fill();
        x.strokeStyle = `rgba(${c},${(0.35 + p.lit * 0.65).toFixed(3)})`;
        x.beginPath();
        x.arc(px + 0.5, py, (6 + (1 - p.lit) * 3) * S, 0, 7);
        x.stroke();

        const small = W < 480;
        const name = `600 ${Math.round((small ? 13 : 15.5) * S)}px ${sans}`;
        const sub = `500 ${Math.round((small ? 12 : 13) * S)}px ${sans}`;
        const pct = p.t.change == null ? "" : `${p.t.change >= 0 ? "+" : ""}${p.t.change.toFixed(2)}%`;
        const second = st.live.has(p.t.ticker) ? "Play live" : p.t.note;
        x.textAlign = "left";
        x.font = name;
        const nw = x.measureText(p.t.ticker).width;
        x.font = sub;
        const pw = small ? 0 : x.measureText(pct).width + 7;
        const sw = x.measureText(small ? pct : second).width;
        const line = Math.round(17 * S);
        const tw = Math.max(nw + pw, sw);
        const lx = Math.round(Math.max(4, Math.min(W - tw - 4, px - tw / 2)));
        const base = top - 7 - (small || second ? line : 0);
        st.spots.push({ ticker: p.t.ticker, x: px, y: py, w: tw + 14, top: base - line });
        // A soft plate keeps ridges from running through the words. The charted name gets a solid one.
        x.fillStyle = on ? "#272b34" : "rgba(5,5,6,.72)";
        x.beginPath();
        x.roundRect(lx - 7, base - line + 1, tw + 14, (small || second ? line * 2 : line) + 6, 6);
        x.fill();
        x.font = name;
        x.fillStyle = "#fff";
        x.fillText(p.t.ticker, lx, base);
        x.font = sub;
        x.fillStyle = `rgb(${(p.t.change ?? 0) >= 0 ? UP : DN})`;
        if (small) x.fillText(pct, lx, base + line);
        else {
          x.fillText(pct, lx + nw + 7, base);
          x.fillStyle = second === "Play live" ? `rgb(${ACCENT})` : "#aab0bc";
          x.fillText(second, lx, base + line);
        }
      }
      if (!reduce) ang += 0.011;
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
      const began = performance.now();
      frame();
      // A slow computer gets a coarser grid, not a choppy one.
      cost = cost * 0.96 + (performance.now() - began) * 0.04;
      if (cost > 9 && grain > 0.6 && t > 90) {
        grain -= 0.2;
        cost = 0;
      }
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
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(raf);
      window.clearInterval(slow);
    };
  }, []);

  /** The name whose label or summit is under the pointer. Near mountains win over far ones. */
  const at = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - r.left;
    const my = e.clientY - r.top;
    return [...state.current.spots].reverse().find((s) => Math.abs(mx - s.x) <= Math.max(24, s.w / 2) && my >= s.top && my <= s.y + 34)?.ticker ?? null;
  };

  return (
    // The strip and the scanner hold the same names as real buttons; clicking here is a shortcut.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <canvas
      ref={ref}
      onClick={(e) => {
        const hit = at(e);
        if (hit) onPick(hit);
      }}
      onMouseMove={(e) => {
        e.currentTarget.style.cursor = at(e) ? "pointer" : "";
      }}
      className="nhc-radar"
      role="img"
      aria-label={`Landscape of options flow. ${tickers.map((t) => `${t.ticker} ${t.note || "quiet"}`).join(", ")}`}
    />
  );
}
