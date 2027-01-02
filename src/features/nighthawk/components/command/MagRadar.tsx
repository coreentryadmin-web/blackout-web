"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "255,36,54";
/** A live play: gold, so it stands out from the red base. */
const LIVE = "255,194,61";
const UP = "52,211,153";
const DN = "255,127,174";
const NEUTRAL = "203,213,225";
const TAU = Math.PI * 2;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number };
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
/** How far apart each next trade sits around a name, so they never line up. */
const GOLDEN = 2.39996;

type Ripple = { ang: number; r: number; k: number; c: string };

const reach = (heat: number) => 0.52 + heat * 0.36;
const tone = (b: RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);

/**
 * The Mag 7 + SPX on a red radar, laid on a slowly turning base and seen from an angle. Kept simple on
 * purpose: one light per name and one color per name. Farther out and bigger means more options money is
 * coming in; the color and the words under the name say which way it leans; gold means a play is live.
 * The sweep wakes each name as it goes by. Tap a name and the base turns to it and moves in close, with its
 * biggest trades around it. Plain 2D canvas, no graphics library.
 */
export function MagRadar({
  tickers,
  live,
  latest,
  picked,
  onPick,
}: {
  tickers: RadarTicker[];
  live: Set<string>;
  latest: RadarSignal | null;
  picked: string | null;
  onPick: (ticker: string | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pickRef = useRef(onPick);
  useEffect(() => {
    pickRef.current = onPick;
  }, [onPick]);
  const state = useRef<{ blips: Blip[]; ripples: Ripple[]; live: Set<string>; lastSig: string; picked: string | null; spots: { ticker: string; x: number; y: number }[]; paint: () => void }>({
    blips: [],
    ripples: [],
    live: new Set(),
    lastSig: "",
    picked: null,
    spots: [],
    paint: () => {},
  });

  useEffect(() => {
    state.current.picked = picked;
    state.current.paint();
  }, [picked]);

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
      R = Math.min(W * (small ? 0.455 : 0.45), (H - 84) / 1.45);
      S = Math.max(0.8, Math.min(1.25, R / 340));
      cx = W / 2;
      cy = H / 2 - R * 0.1;
      rest = small ? 0.8 : 0.96;
    };

    // Moving in on a name: how far in, and how much the view has slid to hold it in the middle.
    let near = 0;
    let zoomed = 1;
    let dx = 0;
    let dy = 0;
    let held: Blip | null = null;
    let spin = 0.2;
    let yaw = 0.2;
    /** Phones look down on it more steeply, so the names have room. */
    let rest = 0.96;
    let tilt = 0.96;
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
      ox = cx + dx + X * k * R * zoomed;
      oy = cy + dy + (Y * ct1 - h * st1) * k * R * zoomed;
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

    const DEEP = -0.075;
    /** How much of the sweep's light is still on a point this far behind it: 1 at the hand, 0 after `far`. */
    const wake = (a: number, far: number) => {
      const d = behind(a) / far;
      return d < 1 ? (1 - d) ** 2.4 : 0;
    };
    /** A ring of light that is hottest where the sweep has just been, and cools off behind it. */
    const hotRing = (rr: number, h: number, parts: number, dim: number, thin: number, thick: number, from = ang, to = ang + TAU) => {
      x.lineCap = "butt";
      for (let i = 0; i < parts; i++) {
        const a = from + ((to - from) * i) / parts;
        // judged at its leading end, so nothing lights up ahead of the hand; solid color, so joins don't show
        const w = wake(a + (to - from) / parts, 4.4);
        const v = dim + w * (1 - dim);
        x.strokeStyle = `rgb(${Math.round(255 * v)},${Math.round((30 + w ** 2 * 190) * v)},${Math.round((48 + w ** 2 * 175) * v)})`;
        x.lineWidth = thin + w * (thick - thin);
        x.beginPath();
        polar(a, rr, h);
        x.moveTo(ox, oy);
        polar(a + ((to - from) / parts) * 0.5, rr, h);
        x.lineTo(ox, oy);
        polar(a + ((to - from) / parts) * 1.04, rr, h);
        x.lineTo(ox, oy);
        x.stroke();
      }
    };
    // A fine weave in the glass that only shows while the sweep's light is on it.
    const weave: { a: number; r: number }[] = [];
    for (let j = 4; j <= 27; j++) {
      const n = Math.round(j * 6);
      for (let i = 0; i < n; i++) weave.push({ a: ((i + (j % 2) / 2) / n) * TAU, r: j / 29 });
    }

    /** The base: a slab of black glass with a strip of light in its side, lit by the sweep. */
    const base = () => {
      const Z = R * zoomed;
      // light falling on what is under it, strongest on the side the sweep is on
      polar(ang - 0.35, 0.45, DEEP * 2);
      const under = x.createRadialGradient(0, 0, 0, 0, 0, Z * 1.12);
      under.addColorStop(0, `rgba(${HAWK},.2)`);
      under.addColorStop(0.5, `rgba(${HAWK},.075)`);
      under.addColorStop(1, `rgba(${HAWK},0)`);
      x.save();
      x.translate(ox, oy);
      x.scale(1, ct1);
      x.fillStyle = under;
      x.fillRect(-Z * 1.3, -Z * 1.3, Z * 2.6, Z * 2.6);
      x.restore();

      // the side facing us
      const front = Math.PI / 2 - yaw;
      path(1, 0, front - Math.PI / 2 - 0.15, front + Math.PI / 2 + 0.15);
      path(1, DEEP, front + Math.PI / 2 + 0.15, front - Math.PI / 2 - 0.15, true);
      x.closePath();
      x.fillStyle = "#070506";
      x.fill();
      const run = x.createLinearGradient(cx + dx - Z, 0, cx + dx + Z, 0);
      run.addColorStop(0.08, "rgba(255,225,228,0)");
      run.addColorStop(0.24, "rgba(255,225,228,.16)");
      run.addColorStop(0.36, "rgba(255,225,228,0)");
      run.addColorStop(0.72, "rgba(255,225,228,0)");
      run.addColorStop(0.83, "rgba(255,225,228,.09)");
      run.addColorStop(0.92, "rgba(255,225,228,0)");
      x.fillStyle = run;
      x.fill();
      hotRing(1, DEEP * 0.56, 80, 0.3, 2.2 * S, 4.6 * S, front - Math.PI / 2, front + Math.PI / 2);
      path(1, DEEP, front - Math.PI / 2, front + Math.PI / 2);
      x.strokeStyle = "rgba(255,210,214,.22)";
      x.lineWidth = 1;
      x.stroke();

      // the top: black glass, catching a little light along the far side
      path(1, 0);
      x.fillStyle = "#050507";
      x.fill();
      polar(front + Math.PI, 1);
      const far = oy;
      polar(front, 1);
      const shine = x.createLinearGradient(0, far, 0, oy);
      shine.addColorStop(0, "rgba(255,235,238,.115)");
      shine.addColorStop(0.32, "rgba(255,235,238,.02)");
      shine.addColorStop(1, "rgba(255,235,238,0)");
      x.fillStyle = shine;
      x.fill();

      // the sweep
      polar(ang, 1);
      const ex = ox;
      const ey = oy;
      put(0, 0, 0);
      const mx = ox;
      const my = oy;
      const at = Math.atan2((ey - my) / ct1, ex - mx);
      x.save();
      path(0.985, 0);
      x.clip();
      x.translate(mx, my);
      x.scale(1, ct1);
      const trail = x.createConicGradient(at, 0, 0);
      trail.addColorStop(0, `rgba(${HAWK},0)`);
      trail.addColorStop(0.58, `rgba(${HAWK},0)`);
      for (let i = 1; i <= 10; i++) trail.addColorStop(0.58 + (0.4195 * i) / 10, `rgba(${HAWK},${(0.58 * (1 - near * 0.62) * (i / 10) ** 3).toFixed(3)})`);
      trail.addColorStop(1, `rgba(${HAWK},0)`);
      x.fillStyle = trail;
      x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
      x.restore();

      for (const p of weave) {
        const w = wake(p.a, 1.7);
        if (w < 0.03) continue;
        polar(p.a, p.r);
        x.fillStyle = `rgba(255,${Math.round(120 + w * 110)},${Math.round(130 + w * 100)},${(w * 0.75).toFixed(2)})`;
        const q = (0.8 + w * 0.9) * S;
        x.fillRect(ox - q / 2, oy - q / 2, q, q);
      }
      for (const q of [0.34, 0.56, 0.78]) hotRing(q, 0, 72, 0.15, 1, 1.5 * S);
      for (let i = 0; i < 180; i++) {
        const a = (i / 180) * TAU;
        const w = wake(a, 1.8);
        const big = i % 15 === 0;
        polar(a, big ? 0.925 : 0.95);
        x.strokeStyle = `rgba(255,${Math.round(90 + w * 130)},${Math.round(100 + w * 120)},${Math.min(1, (big ? 0.5 : 0.14) + w * 0.8).toFixed(2)})`;
        x.lineWidth = big ? 1.5 * S : 1;
        x.beginPath();
        x.moveTo(ox, oy);
        polar(a, 0.97);
        x.lineTo(ox, oy);
        x.stroke();
      }
      hotRing(1, 0, 150, 0.42, 1.6 * S, 3.6 * S);

      const hand = x.createLinearGradient(mx, my, ex, ey);
      hand.addColorStop(0, `rgba(${HAWK},.15)`);
      hand.addColorStop(0.6, "rgba(255,120,130,.9)");
      hand.addColorStop(1, "rgb(255,244,245)");
      x.strokeStyle = hand;
      x.lineWidth = 2 * S;
      x.beginPath();
      x.moveTo(mx, my);
      x.lineTo(ex, ey);
      x.stroke();
      // the middle
      x.fillStyle = "#050507";
      x.strokeStyle = `rgba(${HAWK},.95)`;
      x.lineWidth = 1.5 * S;
      x.beginPath();
      x.ellipse(mx, my, Z * 0.045, Z * 0.045 * ct1, 0, 0, TAU);
      x.fill();
      x.stroke();
      x.fillStyle = "#fff";
      x.beginPath();
      x.ellipse(mx, my, 2.8 * S, 2.8 * S * ct1, 0, 0, TAU);
      x.fill();
      x.lineWidth = 1;
    };

    /** Real glow: the bright parts of the picture, shrunk until they blur, laid back over it. */
    const soft = document.createElement("canvas");
    const softer = document.createElement("canvas");
    const sg = soft.getContext("2d");
    const sg2 = softer.getContext("2d");
    const bloom = () => {
      if (!sg || !sg2) return;
      const w = Math.max(2, Math.ceil(cv.width / 5));
      const h = Math.max(2, Math.ceil(cv.height / 5));
      if (soft.width !== w || soft.height !== h) {
        soft.width = w;
        soft.height = h;
        softer.width = Math.ceil(w / 4);
        softer.height = Math.ceil(h / 4);
      }
      sg.globalCompositeOperation = "copy";
      sg.drawImage(cv, 0, 0, w, h);
      // squaring the picture keeps what is bright and drops the rest
      sg.globalCompositeOperation = "multiply";
      sg.drawImage(soft, 0, 0);
      sg2.globalCompositeOperation = "copy";
      sg2.drawImage(soft, 0, 0, softer.width, softer.height);
      x.save();
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.globalCompositeOperation = "lighter";
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = "high";
      x.globalAlpha = 0.55;
      x.drawImage(soft, 0, 0, cv.width, cv.height);
      x.globalAlpha = 0.7;
      x.drawImage(softer, 0, 0, cv.width, cv.height);
      x.restore();
    };

    const motes = Array.from({ length: 46 }, () => ({ a: Math.random() * TAU, r: Math.sqrt(Math.random()) * 0.97, h: Math.random() * 0.42, v: 0.02 + Math.random() * 0.045, s: 0.8 + Math.random() * 1.1 }));

    /** A name's biggest trades, set around it: the bigger the trade, the bigger the dot. The top three are named. */
    const trades = (b: Blip, now: number) => {
      const list = [...b.t.marks].sort((p, q) => q.usd - p.usd);
      const most = list[0]?.usd ?? 1;
      const gx = Math.cos(b.ang) * b.r;
      const gy = Math.sin(b.ang) * b.r;
      const around = (rr: number, q: number) => put(gx + Math.cos(q) * rr, gy + Math.sin(q) * rr, 0);
      x.globalAlpha = near;
      for (const rr of [0.17, 0.27]) {
        x.strokeStyle = "rgba(255,255,255,.16)";
        x.lineWidth = 1;
        x.beginPath();
        for (let j = 0; j <= 60; j++) {
          around(rr, (j / 60) * TAU);
          if (j) x.lineTo(ox, oy);
          else x.moveTo(ox, oy);
        }
        x.stroke();
      }
      const turn = reduce ? 0 : now / 16000;
      const said: [number, number, string, string][] = [];
      list.forEach((m, i) => {
        // the top three go left, right and in front, where there is room for their words
        const q = i < 3 ? [Math.PI * 0.86, Math.PI * 0.14, Math.PI * 0.5][i] - yaw : i * GOLDEN + turn;
        around(i < 3 ? 0.27 : 0.17, q);
        const c = tone(m.bias === "flat" ? "neutral" : m.bias);
        const z = (2.4 + Math.sqrt(m.usd / most) * 5.5) * S;
        x.shadowColor = `rgb(${c})`;
        x.shadowBlur = 10 * S;
        x.fillStyle = `rgb(${c})`;
        x.beginPath();
        x.arc(ox, oy, z, 0, TAU);
        x.fill();
        x.shadowBlur = 0;
        if (i < 3) said.push([ox, oy + z + 15 * S, `${money(m.usd)} ${m.contract}`, c]);
      });
      x.textAlign = "center";
      x.font = `700 ${Math.round(13 * S)}px ${sans}`;
      x.lineWidth = 4 * S;
      x.lineJoin = "round";
      x.strokeStyle = "rgba(6,6,8,.85)";
      for (const [px, py, t, c] of said) {
        const half = x.measureText(t).width / 2 + 6;
        const tx = Math.max(half, Math.min(W - half, px));
        x.strokeText(t, tx, py);
        x.fillStyle = `rgb(${c})`;
        x.fillText(t, tx, py);
      }
      x.globalAlpha = 1;
    };

    let before = performance.now();
    const frame = () => {
      const now = performance.now();
      const dt = Math.min(0.06, (now - before) / 1000);
      before = now;
      if (!reduce) {
        // one slow turn of the base every two minutes; the sweep goes round every six seconds
        if (!st.picked) spin = (spin + (dt * TAU) / 120) % TAU;
        ang = (ang + dt * 1.05) % TAU;
      }
      const want = st.blips.find((b) => b.t.ticker === st.picked) ?? null;
      if (want) held = want;
      const ease = reduce ? 1 : 1 - Math.exp(-dt * 4);
      near += ((want ? 1 : 0) - near) * ease;
      if (near < 0.002) held = null;
      if (want) {
        // turn the shorter way until the name faces us
        const off = (((Math.PI / 2 - want.ang - spin) % TAU) + TAU * 1.5) % TAU;
        spin += (off - Math.PI) * ease;
      }
      lean += (aimX * 0.22 * (1 - near) - lean) * 0.06;
      tilt += (rest + aimY * 0.08 - tilt) * 0.06;
      yaw = spin + lean;
      sy = Math.sin(yaw);
      cyw = Math.cos(yaw);
      st1 = Math.sin(tilt);
      ct1 = Math.cos(tilt);
      x.clearRect(0, 0, W, H);
      if (R <= 20) return;
      zoomed = 1;
      dx = 0;
      dy = 0;
      if (held) {
        zoomed = 1 + near * 0.9;
        polar(held.ang, held.r);
        // beside the details on a wide screen, in the middle on a phone
        dx = (cx + (W < 560 ? 0 : Math.min(130, W * 0.13)) - ox) * near;
        dy = (H * 0.56 - oy) * near;
      }
      base();

      for (const b of st.blips) {
        b.r += (reach(b.t.heat) - b.r) * (1 - Math.exp(-dt * 2));
        if (!reduce && behind(b.ang) < 0.09 && b.lit < 0.9) {
          b.lit = 1;
          st.ripples.push({ ang: b.ang, r: b.r, k: 0, c: st.live.has(b.t.ticker) ? LIVE : tone(b.t.bias) });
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

      // dust in the light, drifting up
      if (!reduce) {
        for (const m of motes) {
          m.h += dt * m.v;
          if (m.h > 0.42) m.h = 0;
          polar(m.a, m.r, m.h);
          x.fillStyle = `rgba(255,150,155,${(0.5 * Math.sin((m.h / 0.42) * Math.PI)).toFixed(3)})`;
          const q = m.s * S;
          x.fillRect(ox, oy, q, q);
        }
      }

      if (held && near > 0.05) trades(held, now);

      // the names, far ones first
      st.spots = [];
      const order = [...st.blips].sort((a, b) => Math.sin(a.ang + yaw) * a.r - Math.sin(b.ang + yaw) * b.r);
      const small = W < 560;
      const name = Math.round((small ? 15 : 20) * S);
      const sub = Math.round((small ? 12 : 14.5) * S);
      x.textAlign = "center";
      const labels: { b: Blip; c: string; px: number; py: number; size: number; isLive: boolean; dim: number }[] = [];
      for (const b of order) {
        const mine = b === held;
        x.globalAlpha = mine ? 1 : 1 - near * 0.82;
        const isLive = st.live.has(b.t.ticker);
        const c = isLive ? LIVE : tone(b.t.bias);
        const pulse = reduce ? 0 : (Math.sin(b.beat) + 1) / 2;
        const hot = Math.max(b.lit, b.fire);
        polar(b.ang, b.r);
        const size = (7 + b.t.heat * 7) * S * (1 + pulse * 0.06 + hot * 0.18) * (mine ? 1 + near * 0.35 : 1);
        st.spots.push({ ticker: b.t.ticker, x: ox, y: oy - size });
        const Z = R * zoomed;
        const pool = Z * (0.1 + b.t.heat * 0.05) * (1 + pulse * 0.08 + hot * 0.45);
        x.save();
        x.translate(ox, oy);
        x.scale(1, ct1);
        x.globalCompositeOperation = "lighter";
        const g = x.createRadialGradient(0, 0, 0, 0, 0, pool);
        g.addColorStop(0, `rgba(${c},${(0.42 + hot * 0.4).toFixed(2)})`);
        g.addColorStop(0.35, `rgba(${c},${(0.13 + hot * 0.16).toFixed(2)})`);
        g.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(0, 0, pool, 0, TAU);
        x.fill();
        x.globalCompositeOperation = "source-over";
        x.strokeStyle = `rgba(${c},${isLive ? 1 : 0.5 + hot * 0.5})`;
        x.lineWidth = (isLive ? 2.4 : 1.2) * S;
        x.beginPath();
        x.arc(0, 0, size * 2 + (isLive ? pulse * 3 * S : 0), 0, TAU);
        x.stroke();
        x.restore();
        // the light itself, floating just above its ring, with a streak of it in the glass below
        const fy = oy;
        const streak = x.createLinearGradient(0, fy, 0, fy + size * 3.2);
        streak.addColorStop(0, `rgba(${c},.5)`);
        streak.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = streak;
        x.beginPath();
        x.ellipse(ox, fy + size * 1.5, size * 0.42, size * 1.7, 0, 0, TAU);
        x.fill();
        oy = fy - size * 0.7;
        const aura = x.createRadialGradient(ox, oy, 0, ox, oy, size * 1.9);
        aura.addColorStop(0, `rgba(${c},1)`);
        aura.addColorStop(0.42, `rgba(${c},.85)`);
        aura.addColorStop(0.55, `rgba(${c},.32)`);
        aura.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = aura;
        x.beginPath();
        x.arc(ox, oy, size * 1.9, 0, TAU);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(ox, oy, size * 0.48, 0, TAU);
        x.fill();
        labels.push({ b, c, px: ox, py: oy, size, isLive, dim: x.globalAlpha });
      }
      x.globalAlpha = 1;
      bloom();

      for (const { b, c, px, py, size, isLive, dim } of labels) {
        x.globalAlpha = dim;
        const bull = b.t.bull_pct;
        const words = isLive ? "Play live" : bull == null ? "Quiet" : b.t.bias === "bull" ? `${bull}% ${small ? "bull" : "bullish"}` : b.t.bias === "bear" ? `${100 - bull}% ${small ? "bear" : "bearish"}` : "Mixed";
        const y = py - size - sub - 9 * S;
        x.shadowColor = "#050506";
        x.shadowBlur = 8 * S;
        for (let twice = 0; twice < 2; twice++) {
          x.font = `800 ${name}px ${sans}`;
          x.fillStyle = "#fff";
          x.fillText(b.t.ticker, px, y);
          x.font = `600 ${sub}px ${sans}`;
          x.fillStyle = `rgb(${c})`;
          x.fillText(words, px, y + sub + 3 * S);
        }
        x.shadowBlur = 0;
      }
      x.globalAlpha = 1;
    };

    st.paint = () => {
      if (reduce) frame();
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
    const tap = (e: MouseEvent) => {
      const r = cv.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const py = ((e.clientY - r.top) / r.height) * H;
      let hit: string | null = null;
      let best = W < 560 ? 44 : 60;
      // the name sits above its light, so the middle of the target is a little higher than the light
      for (const p of st.spots) {
        const d = Math.hypot(px - p.x, py - (p.y - 16 * S));
        if (d < best) {
          best = d;
          hit = p.ticker;
        }
      }
      pickRef.current(st.picked ? null : hit);
    };
    cv.addEventListener("click", tap);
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
      cv.removeEventListener("click", tap);
      st.paint = () => {};
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(raf);
      window.clearInterval(slow);
    };
  }, []);

  return (
    <div className="nhc-scope">
      <canvas ref={ref} className="nhc-radar" role="img" aria-label={`Radar of options flow. ${tickers.map((t) => `${t.ticker} ${t.pace > 0 ? `${money(t.pace)} an hour` : "quiet"}`).join(", ")}`} />
      {/* the same picks for a keyboard or a screen reader */}
      <div className="nhc-picks">
        {tickers.map((t) => (
          <button key={t.ticker} type="button" aria-pressed={picked === t.ticker} onClick={() => onPick(picked === t.ticker ? null : t.ticker)}>
            {t.ticker}
          </button>
        ))}
      </div>
    </div>
  );
}
