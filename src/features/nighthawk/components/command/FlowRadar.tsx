"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal } from "@/lib/nighthawk/radar-build";

type Rgb = [number, number, number];
const ACCENT = "255,128,66";
const UP = "72,205,160";
const DN = "240,104,120";
const NEUTRAL = "176,190,220";
const rgb = (c: string) => c.split(",").map(Number) as Rgb;
const TAU = Math.PI * 2;
/** What the page behind the canvas looks like. Ridges are filled with it so near ones hide far ones. */
const GROUND = "#07090e";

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

    // The ground is a stack of ridges, back to front. Each point knows how much every name lifts it,
    // so a mountain can grow or sink without working the grid out again.
    type Row = { gy: number; gx: number[]; pull: Float32Array[]; ang: number[]; r: number[] };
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
      R = Math.round(Math.min(W * 0.46, (H - 112) / 1.68));
      S = Math.max(0.92, Math.min(1.3, R / 380));
      cx = Math.round(W / 2);
      cy = Math.round(H - R * 0.87 - 14);
      made = "";
    };

    const build = () => {
      const key = `${W}x${H}x${st.peaks.length}x${grain}`;
      if (key === made || R <= 0) return;
      made = key;
      rows = [];
      const lines = Math.round(Math.max(30, Math.min(66, R / 6.6)) * grain);
      const across = Math.round(Math.max(60, Math.min(132, R / 3.4)) * grain);
      for (let j = 0; j <= lines; j++) {
        const gy = -0.985 + (j / lines) * 1.97;
        const half = Math.sqrt(Math.max(0, 0.985 ** 2 - gy * gy));
        if (half < 0.08) continue;
        const row: Row = { gy, gx: [], pull: [], ang: [], r: [] };
        for (let i = 0; i <= across; i++) {
          const px = -half + (i / across) * half * 2;
          const pull = new Float32Array(st.peaks.length);
          st.peaks.forEach((p, k) => {
            const d = ((px - Math.cos(p.ang) * PLACE) ** 2 + (gy - Math.sin(p.ang) * PLACE) ** 2) / (2 * WIDE * WIDE);
            pull[k] = d > 7 ? 0 : Math.exp(-d);
          });
          row.gx.push(px);
          row.pull.push(pull);
          row.ang.push(Math.atan2(gy, px));
          row.r.push(Math.hypot(px, gy));
        }
        rows.push(row);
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

      ring(1.0, "rgba(160,178,215,.2)");
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * TAU;
        const near = Math.max(0, 1 - behind(a) / 0.7);
        const big = i % 10 === 0;
        x.strokeStyle = near > 0 ? `rgba(${ACCENT},${(0.2 + near * 0.8).toFixed(3)})` : `rgba(160,178,215,${big ? 0.55 : 0.2})`;
        put(Math.cos(a) * 1.022, Math.sin(a) * 1.022, 0);
        x.beginPath();
        x.moveTo(ox, oy);
        put(Math.cos(a) * (big ? 1.055 : 1.038), Math.sin(a) * (big ? 1.055 : 1.038), 0);
        x.lineTo(ox, oy);
        x.stroke();
      }

      const colors = st.peaks.map((p) => rgb(colorOf(p)));
      const plain = rgb(NEUTRAL);
      const centers = st.waves.map((w) => ({ gx: Math.cos(st.peaks[w.ix]?.ang ?? 0) * PLACE, gy: Math.sin(st.peaks[w.ix]?.ang ?? 0) * PLACE, r: w.k * 0.9, a: 1 - w.k }));
      const xs: number[] = [];
      const ys: number[] = [];
      const hs: number[] = [];
      const ls: number[] = [];
      for (const row of rows) {
        const n = row.gx.length;
        let crest = 0;
        for (let i = 0; i < n; i++) {
          let h = 0;
          const pull = row.pull[i];
          for (let k = 0; k < pull.length; k++) h += pull[k] * st.peaks[k].h;
          const wake = 1 - behind(row.ang[i]) / 1.5;
          let light = wake > 0 ? wake ** 3 : 0;
          for (const w of centers) {
            const d = Math.abs(Math.hypot(row.gx[i] - w.gx, row.gy - w.gy) - w.r);
            if (d < 0.05) {
              const up = (1 - d / 0.05) * w.a;
              h += up * 0.03;
              light = Math.max(light, up);
            }
          }
          // A slow swell keeps the plain from ever looking frozen.
          h += Math.sin(row.r[i] * 16 - t * 0.02) * 0.0025;
          put(row.gx[i], row.gy, h);
          xs[i] = ox;
          ys[i] = oy;
          hs[i] = h;
          ls[i] = light;
          if (h > crest) crest = h;
        }

        // Each ridge is one smooth ribbon of color: every mountain tints the ground near it, light
        // comes from the left, and the crest burns toward white.
        const x0 = xs[0];
        const span = xs[n - 1] - x0 || 1;
        const line = x.createLinearGradient(x0, 0, x0 + span, 0);
        const body = x.createLinearGradient(x0, 0, x0 + span, 0);
        const fade = Math.min(1, (1 - Math.abs(row.gy)) * 5);
        for (let i = 0; i < n; i += 2) {
          const pull = row.pull[i];
          let sum = 0.05;
          let cr = plain[0] * 0.05;
          let cg = plain[1] * 0.05;
          let cb = plain[2] * 0.05;
          for (let k = 0; k < pull.length; k++) {
            const w = pull[k];
            if (w < 0.004) continue;
            sum += w;
            cr += colors[k][0] * w;
            cg += colors[k][1] * w;
            cb += colors[k][2] * w;
          }
          const h = Math.max(0, hs[i]);
          const slope = (hs[Math.min(n - 1, i + 1)] - hs[Math.max(0, i - 1)]) / (((row.gx[n - 1] - row.gx[0]) / (n - 1)) * 2);
          const lit = Math.max(-1, Math.min(1, slope * 0.55));
          const hot = Math.min(0.85, Math.max(0, h - 0.1) * 1.5 + ls[i] * 0.3);
          // The sweep itself: a warm front that runs over the ground and up the mountains.
          const front = Math.max(0, 1 - Math.min(behind(row.ang[i]), TAU - behind(row.ang[i])) / 0.085) * Math.min(1, row.r[i] * 2.2);
          const mix = (c: number, toward: number, warm: number) => {
            const base = c / sum + (toward - c / sum) * hot;
            return Math.round(base + (warm - base) * front);
          };
          const color = `${mix(cr, 255, 255)},${mix(cg, 252, 172)},${mix(cb, 248, 120)}`;
          const rise = Math.min(1, h * 9);
          const at = Math.max(0, Math.min(1, (xs[i] - x0) / span));
          const edge = Math.min(1, i / 8, (n - 1 - i) / 8);
          line.addColorStop(at, `rgba(${color},${(edge * fade * Math.min(1, 0.07 + rise * 0.42 + h * 0.9 + lit * 0.16 * rise + ls[i] * 0.3 + front * 0.8)).toFixed(3)})`);
          body.addColorStop(at, `rgba(${Math.round(cr / sum)},${Math.round(cg / sum)},${Math.round(cb / sum)},${(edge * Math.max(0, rise * (0.1 + h * 0.62 + lit * 0.13) + ls[i] * 0.1)).toFixed(3)})`);
        }

        const trace = () => {
          x.beginPath();
          x.moveTo(xs[0], ys[0]);
          for (let i = 1; i < n; i++) x.lineTo(xs[i], ys[i]);
        };
        // Hide what is behind this ridge, color its face, then draw its edge.
        trace();
        put(row.gx[n - 1], row.gy, 0);
        x.lineTo(ox, oy + 3);
        put(row.gx[0], row.gy, 0);
        x.lineTo(ox, oy + 3);
        x.closePath();
        x.fillStyle = GROUND;
        x.fill();
        x.fillStyle = body;
        x.fill();
        trace();
        x.lineJoin = "round";
        x.strokeStyle = line;
        if (crest > 0.22) {
          x.globalAlpha = 0.16;
          x.lineWidth = 5;
          x.stroke();
          x.globalAlpha = 1;
        }
        x.lineWidth = 1.15;
        x.stroke();
        x.lineWidth = 1;
      }

      put(0, 0, 0);
      x.fillStyle = `rgb(${ACCENT})`;
      x.beginPath();
      x.arc(ox, oy, 2.5 * S, 0, 7);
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
        const top = py - Math.round(24 * S);
        const stem = x.createLinearGradient(0, top, 0, py);
        stem.addColorStop(0, "rgba(255,255,255,.1)");
        stem.addColorStop(1, "rgba(255,255,255,.9)");
        x.strokeStyle = stem;
        x.beginPath();
        x.moveTo(px + 0.5, py);
        x.lineTo(px + 0.5, top);
        x.stroke();
        x.fillStyle = `rgba(${c},${(0.28 + p.lit * 0.3).toFixed(3)})`;
        x.beginPath();
        x.arc(px + 0.5, py, (7 + p.lit * 5) * S, 0, 7);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px + 0.5, py, 2.6 * S, 0, 7);
        x.fill();

        const small = W < 480;
        const name = `600 ${Math.round((small ? 13 : 16.5) * S)}px ${sans}`;
        const sub = `500 ${Math.round((small ? 12 : 13.5) * S)}px ${sans}`;
        const pct = p.t.change == null ? "" : `${p.t.change >= 0 ? "+" : ""}${p.t.change.toFixed(2)}%`;
        const second = st.live.has(p.t.ticker) ? "Play live" : p.t.note;
        x.textAlign = "left";
        x.font = name;
        const nw = x.measureText(p.t.ticker).width;
        x.font = sub;
        const pw = small ? 0 : x.measureText(pct).width + 7;
        const sw = x.measureText(small ? pct : second).width;
        const line = Math.round(18 * S);
        const tw = Math.max(nw + pw, sw);
        const lx = Math.round(Math.max(4, Math.min(W - tw - 4, px - tw / 2)));
        const base = top - 7 - (small || second ? line : 0);
        st.spots.push({ ticker: p.t.ticker, x: px, y: py, w: tw + 14, top: base - line });
        // The charted name sits on a solid plate. The rest get a dark halo, so ridges never run through the words.
        if (on) {
          x.fillStyle = "#222838";
          x.beginPath();
          x.roundRect(lx - 9, base - line, tw + 18, (small || second ? line * 2 : line) + 9, 8);
          x.fill();
        }
        const say = (text: string, font: string, color: string, tx: number, ty: number) => {
          x.font = font;
          if (!on) {
            x.strokeStyle = "rgba(7,9,14,.82)";
            x.lineWidth = 5;
            x.strokeText(text, tx, ty);
            x.lineWidth = 1;
          }
          x.fillStyle = color;
          x.fillText(text, tx, ty);
        };
        const way = `rgb(${(p.t.change ?? 0) >= 0 ? UP : DN})`;
        say(p.t.ticker, name, "#fff", lx, base);
        if (small) say(pct, sub, way, lx, base + line);
        else {
          say(pct, sub, way, lx + nw + 7, base);
          say(second, sub, second === "Play live" ? `rgb(${ACCENT})` : "#aeb7c9", lx, base + line);
        }
      }
      if (!reduce) ang += 0.008;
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
      if (cost > 10 && grain > 0.6 && t > 90) {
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
