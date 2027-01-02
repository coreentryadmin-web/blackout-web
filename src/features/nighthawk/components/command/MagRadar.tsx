"use client";

import { useEffect, useRef } from "react";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "222,38,56";
/** A live play: gold, so it stands out from the red base. */
const LIVE = "255,194,61";
const UP = "52,211,153";
const DN = "245,114,138";
const NEUTRAL = "203,213,225";
const TAU = Math.PI * 2;

type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; beat: number };
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
type Ripple = { ang: number; r: number; k: number; c: string };

const reach = (heat: number) => 0.46 + heat * 0.3;
const tone = (b: RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);

/**
 * The Mag 7 + SPX on a red radar, laid on a slowly turning base and seen from an angle. Kept simple on
 * purpose: one light per name and one color per name. Farther out and bigger means more options money is
 * coming in; the color and the words under the name say which way it leans; gold means a play is live.
 * The sweep wakes each name as it goes by. Tap a name and the base turns until it
 * faces the picture of its next day, which opens out of it. Plain 2D canvas, no graphics library.
 */
export function MagRadar({
  tickers,
  live,
  latest,
  picked,
  onPick,
  onAnchor,
}: {
  tickers: RadarTicker[];
  live: Set<string>;
  latest: RadarSignal | null;
  picked: string | null;
  onPick: (ticker: string) => void;
  /** Where the picked name comes to rest, in CSS pixels from the radar's corner. */
  onAnchor: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pickRef = useRef(onPick);
  const anchorRef = useRef(onAnchor);
  useEffect(() => {
    pickRef.current = onPick;
    anchorRef.current = onAnchor;
  }, [onPick, onAnchor]);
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
      R = Math.min(W * (small ? 0.455 : 0.46), (H - 70) / 1.4);
      S = Math.max(0.8, Math.min(1.25, R / 340));
      cx = W / 2;
      cy = H / 2 - R * 0.1;
      rest = small ? 0.8 : 0.96;
    };

    let toldX = -1;
    let toldY = -1;
    /** The graduated edge creeps round on its own, so the base is never quite still. */
    let drift = 0;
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

    const DEEP = -0.12;
    /** Where the metal edge stops and the glass starts. */
    const LIP = 0.925;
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
        const w = wake(a + (to - from) / parts - 0.001, 3.6);
        // from a quiet grey to red, only a little lighter at the hand
        const grey = 255 * dim;
        const m = Math.min(1, w * 1.7);
        x.strokeStyle = `rgb(${Math.round(grey + (236 - grey) * m)},${Math.round(grey + (44 + w * 48 - grey) * m)},${Math.round(grey * 1.03 + (60 + w * 46 - grey) * m)})`;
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
    /** Paint laid flat on the base, in units where the base's middle is 0,0 and its edge is about R away. */
    const flat = (mx: number, my: number, go: () => void) => {
      x.save();
      x.translate(mx, my);
      x.scale(1, ct1);
      go();
      x.restore();
    };
    const band = (outer: number, inner: number) => {
      path(outer, 0);
      x.closePath();
      for (let i = 140; i >= 0; i--) {
        polar((i / 140) * TAU, inner);
        if (i === 140) x.moveTo(ox, oy);
        else x.lineTo(ox, oy);
      }
      x.closePath();
    };
    /** The base: brushed dark metal round a black glass face, lit from the upper left and by the sweep. */
    const base = () => {
      const Z = R;
      put(0, 0, 0);
      const mx = ox;
      const my = oy;
      polar(ang, LIP);
      const ex = ox;
      const ey = oy;
      const at = Math.atan2((ey - my) / ct1, ex - mx);

      // what it stands on: its own shadow, and a little of the sweep's light
      put(0, 0, DEEP * 1.6);
      flat(ox, oy, () => {
        const g = x.createRadialGradient(0, 0, Z * 0.8, 0, 0, Z * 1.13);
        g.addColorStop(0, "rgba(0,0,0,.85)");
        g.addColorStop(0.6, "rgba(0,0,0,.4)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        x.fillStyle = g;
        x.fillRect(-Z * 1.4, -Z * 1.4, Z * 2.8, Z * 2.8);
        const px = Math.cos(at - 0.3) * Z * 0.55;
        const py = Math.sin(at - 0.3) * Z * 0.55;
        const u = x.createRadialGradient(px, py, 0, px, py, Z * 0.6);
        u.addColorStop(0, `rgba(${HAWK},.13)`);
        u.addColorStop(1, `rgba(${HAWK},0)`);
        x.fillStyle = u;
        x.fillRect(-Z * 1.5, -Z * 1.5, Z * 3, Z * 3);
      });

      // the side: turned metal, with one thin strip of light let into it
      const front = Math.PI / 2 - yaw;
      path(1, 0, front - Math.PI / 2 - 0.2, front + Math.PI / 2 + 0.2);
      path(1, DEEP, front + Math.PI / 2 + 0.2, front - Math.PI / 2 - 0.2, true);
      x.closePath();
      const wall = x.createLinearGradient(cx - Z * 1.05, 0, cx + Z * 1.05, 0);
      for (const [q, c] of [[0, "#0b0b0d"], [0.1, "#2b2c32"], [0.2, "#5b5d66"], [0.3, "#26272c"], [0.5, "#111114"], [0.7, "#17181b"], [0.82, "#33353b"], [0.92, "#15161a"], [1, "#08080a"]] as [number, string][]) wall.addColorStop(q, c);
      x.fillStyle = wall;
      x.fill();
      polar(front, 1, 0);
      const t0 = oy;
      polar(front, 1, DEEP);
      const fall = x.createLinearGradient(0, t0 - Z * 0.1, 0, oy);
      fall.addColorStop(0, "rgba(0,0,0,0)");
      fall.addColorStop(1, "rgba(0,0,0,.62)");
      x.fillStyle = fall;
      x.fill();
      path(1, DEEP * 0.56, front - Math.PI / 2, front + Math.PI / 2);
      x.strokeStyle = "#020203";
      x.lineWidth = 4 * S;
      x.stroke();
      hotRing(1, DEEP * 0.56, 90, 0.07, 1.2 * S, 1.8 * S, front - Math.PI / 2, front + Math.PI / 2);

      // the metal edge
      x.beginPath();
      band(1, LIP);
      x.save();
      x.clip("evenodd");
      flat(mx, my, () => {
        const m = x.createConicGradient(0, 0, 0);
        for (const [q, c] of [[0, "#2a2b30"], [0.06, "#3c3d44"], [0.13, "#1d1e22"], [0.24, "#121215"], [0.34, "#26272c"], [0.4, "#4a4c54"], [0.46, "#26272b"], [0.55, "#3b3c43"], [0.625, "#9fa2ad"], [0.66, "#c9ccd6"], [0.7, "#767983"], [0.78, "#2c2d33"], [0.88, "#1a1b1e"], [1, "#2a2b30"]] as [number, string][]) m.addColorStop(q, c);
        x.fillStyle = m;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
        // red catching on it behind the hand
        const h = x.createConicGradient(at, 0, 0);
        h.addColorStop(0, `rgba(${HAWK},0)`);
        h.addColorStop(0.7, `rgba(${HAWK},0)`);
        h.addColorStop(0.9, `rgba(${HAWK},.2)`);
        h.addColorStop(0.995, `rgba(255,70,86,.72)`);
        h.addColorStop(1, `rgba(${HAWK},0)`);
        x.globalCompositeOperation = "overlay";
        x.fillStyle = h;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
        x.globalCompositeOperation = "lighter";
        x.globalAlpha = 0.35;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
      });
      // light from the day opening out of it
      const mine = st.picked && W >= 560 ? st.blips.find((b) => b.t.ticker === st.picked) : null;
      if (mine) {
        const g = x.createRadialGradient(cx + Z * 0.98, cy, 0, cx + Z * 0.98, cy, Z * 0.34);
        g.addColorStop(0, `rgba(${tone(mine.t.bias)},.42)`);
        g.addColorStop(1, `rgba(${tone(mine.t.bias)},0)`);
        x.globalCompositeOperation = "lighter";
        x.fillStyle = g;
        x.fillRect(cx, cy - Z, Z * 1.5, Z * 2);
      }
      x.restore();
      // engraved marks: a dark cut with light on its lip
      for (let i = 0; i < 120; i++) {
        const a = (i / 120) * TAU + drift;
        const big = i % 10 === 0;
        const w = wake(a, 1.4);
        for (const [da, c] of [[0, big ? `rgba(255,${Math.round(255 - w * 90)},${Math.round(255 - w * 80)},.95)` : "rgba(0,0,0,.6)"], [0.005, big ? "rgba(0,0,0,.45)" : "rgba(255,255,255,.13)"]] as [number, string][]) {
          x.strokeStyle = c;
          x.lineWidth = (big && !da ? 1.7 : 1) * S;
          x.beginPath();
          polar(a + da, big ? 0.945 : 0.955);
          x.moveTo(ox, oy);
          polar(a + da, 0.98);
          x.lineTo(ox, oy);
          x.stroke();
        }
      }
      // both lips of the metal, bright toward the light
      for (const [q, hi, lo] of [[1, 0.85, 0.16], [LIP, 0.3, 0.1]] as [number, number, number][]) {
        path(q, 0);
        const g = x.createLinearGradient(cx - Z * 0.8, cy - Z * 0.6, cx + Z * 0.5, cy + Z * 0.6);
        g.addColorStop(0, `rgba(255,255,255,${hi})`);
        g.addColorStop(0.5, `rgba(255,255,255,${lo})`);
        g.addColorStop(1, `rgba(255,255,255,${lo * 1.5})`);
        x.strokeStyle = g;
        x.lineWidth = 1;
        x.stroke();
      }

      // the glass, set down inside it
      path(LIP - 0.006, 0);
      x.save();
      x.clip();
      flat(mx, my, () => {
        const g = x.createRadialGradient(0, 0, 0, 0, 0, Z);
        g.addColorStop(0, "#121217");
        g.addColorStop(0.55, "#0a0a0d");
        g.addColorStop(1, "#040406");
        x.fillStyle = g;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
        const trail = x.createConicGradient(at, 0, 0);
        trail.addColorStop(0, `rgba(${HAWK},0)`);
        trail.addColorStop(0.5, `rgba(${HAWK},0)`);
        for (let i = 1; i <= 14; i++) trail.addColorStop(0.5 + (0.499 * i) / 14, `rgba(${HAWK},${(0.48 * (i / 14) ** 4).toFixed(3)})`);
        trail.addColorStop(1, `rgba(${HAWK},0)`);
        x.fillStyle = trail;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
        // dark toward the middle, so the light reads as light and not as a slice
        const mid = x.createRadialGradient(0, 0, 0, 0, 0, Z);
        mid.addColorStop(0, "rgba(6,6,8,.96)");
        mid.addColorStop(0.35, "rgba(6,6,8,.72)");
        mid.addColorStop(0.75, "rgba(6,6,8,.2)");
        mid.addColorStop(1, "rgba(6,6,8,0)");
        x.fillStyle = mid;
        x.fillRect(-Z * 1.5, -Z * 2, Z * 3, Z * 4);
      });
      // the metal's shadow on the glass
      for (const [w, a] of [[46, 0.1], [30, 0.14], [16, 0.2], [7, 0.3]]) {
        path(LIP, 0);
        x.strokeStyle = `rgba(0,0,0,${a})`;
        x.lineWidth = w * S;
        x.stroke();
      }
      x.restore();
      for (const q of [0.28, 0.5, 0.72]) hotRing(q, 0, 90, 0.105, 1, 1);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU + drift;
        polar(a, 0.28);
        x.beginPath();
        x.moveTo(ox, oy);
        polar(a, LIP - 0.02);
        x.lineTo(ox, oy);
        x.strokeStyle = "rgba(255,255,255,.035)";
        x.lineWidth = 1;
        x.stroke();
      }

      // the hand: a blade of light that fades toward the middle
      const hand = x.createLinearGradient(mx, my, ex, ey);
      hand.addColorStop(0, `rgba(${HAWK},0)`);
      hand.addColorStop(0.35, `rgba(${HAWK},.35)`);
      hand.addColorStop(1, "rgb(255,190,196)");
      x.strokeStyle = hand;
      x.lineWidth = 1.4 * S;
      x.beginPath();
      x.moveTo(mx, my);
      x.lineTo(ex, ey);
      x.stroke();
      // the hub, in the same metal
      flat(mx, my, () => {
        const q = Z * 0.034;
        const g = x.createLinearGradient(-q, -q, q, q);
        g.addColorStop(0, "#d5d8e0");
        g.addColorStop(0.45, "#4a4c54");
        g.addColorStop(1, "#17181b");
        x.fillStyle = g;
        x.beginPath();
        x.arc(0, 0, q, 0, TAU);
        x.fill();
        x.fillStyle = "#060608";
        x.beginPath();
        x.arc(0, 0, q * 0.66, 0, TAU);
        x.fill();
        x.fillStyle = `rgb(255,92,106)`;
        x.beginPath();
        x.arc(0, 0, q * 0.26, 0, TAU);
        x.fill();
      });
    };
    /** Light lying across the glass, over everything set into it. */
    const glare = () => {
      path(LIP - 0.008, 0);
      x.save();
      x.clip();
      const g = x.createLinearGradient(cx - R * 0.7, cy - R * 0.6, cx + R * 0.1, cy + R * 0.25);
      g.addColorStop(0, "rgba(255,255,255,.1)");
      g.addColorStop(0.4, "rgba(255,255,255,.028)");
      g.addColorStop(0.44, "rgba(255,255,255,0)");
      x.fillStyle = g;
      x.fillRect(cx - R * 1.3, cy - R * 1.3, R * 2.6, R * 2.6);
      x.restore();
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
      x.globalAlpha = 0.16;
      x.drawImage(soft, 0, 0, cv.width, cv.height);
      x.globalAlpha = 0.2;
      x.drawImage(softer, 0, 0, cv.width, cv.height);
      x.restore();
    };

    /** Seconds since the names arrived: the base comes up out of the dark and one fast sweep lights them. */
    let woke = reduce ? 9 : 0;
    const WAKE = 1.5;
    if (!reduce) cv.style.opacity = "0";
    let before = performance.now();
    const frame = () => {
      const now = performance.now();
      const dt = Math.min(0.06, (now - before) / 1000);
      before = now;
      if (!reduce) {
        // one slow turn of the base every two minutes; the sweep goes round every six seconds
        if (!st.picked) spin = (spin + (dt * TAU) / 120) % TAU;
        if (st.blips.length) woke += dt;
        if (woke < WAKE + 0.2) cv.style.opacity = Math.min(1, woke / 0.7).toFixed(3);
        if (woke < WAKE) {
          const k = woke / WAKE;
          ang = -Math.PI * 0.5 - yaw + (1 - (1 - k) ** 2.2) * TAU;
        } else ang = (ang + dt * 1.05) % TAU;
      }
      const want = st.blips.find((b) => b.t.ticker === st.picked) ?? null;
      if (want) {
        // turn the shorter way until the name faces the picture of its day: to the right, or toward us on a phone
        const rest = W < 560 ? Math.PI / 2 : 0;
        const off = (((rest - want.ang - spin) % TAU) + TAU * 1.5) % TAU;
        spin += (off - Math.PI) * (reduce ? 1 : 1 - Math.exp(-dt * 3.2));
        // its light floats a little above the glass
        const ax = W < 560 ? cx : cx + reach(want.t.heat) * R;
        const ay = W < 560 ? cy : cy - (6 + want.t.heat * 5) * S * 0.84;
        // say nothing until the radar has its real size, or the day would open from the wrong place
        if (R > 20 && Math.abs(ax - toldX) + Math.abs(ay - toldY) > 0.5) {
          toldX = ax;
          toldY = ay;
          anchorRef.current(ax, ay);
        }
      }
      drift += reduce ? 0 : dt * 0.035;
      lean += ((st.picked ? 0 : aimX * 0.22) - lean) * 0.06;
      tilt += (rest + (st.picked ? 0 : aimY * 0.08) - tilt) * 0.06;
      yaw = spin + lean;
      sy = Math.sin(yaw);
      cyw = Math.cos(yaw);
      st1 = Math.sin(tilt);
      ct1 = Math.cos(tilt);
      x.clearRect(0, 0, W, H);
      if (R <= 20) return;
      base();
      glare();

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
        x.strokeStyle = `rgba(${r.c},${((1 - r.k) * 0.45).toFixed(3)})`;
        x.lineWidth = 1.1 * S;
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
      st.spots = [];
      const order = [...st.blips].sort((a, b) => Math.sin(a.ang + yaw) * a.r - Math.sin(b.ang + yaw) * b.r);
      const small = W < 560;
      const name = Math.round(small ? 15.5 * S : Math.max(19, 21 * S));
      const sub = Math.round(small ? 12.5 * S : Math.max(14, 15 * S));
      x.textAlign = "center";
      const labels: { b: Blip; c: string; px: number; py: number; size: number; isLive: boolean; dim: number }[] = [];
      for (const b of order) {
        // not lit until the first sweep has gone by it
        if (woke < WAKE) {
          const start = -Math.PI * 0.5 - yaw;
          const gone = ang - start - ((((b.ang - start) % TAU) + TAU) % TAU);
          if (gone < 0) continue;
          x.globalAlpha = Math.min(1, gone * 2.5);
        } else x.globalAlpha = 1;
        const mine = b.t.ticker === st.picked;
        const isLive = st.live.has(b.t.ticker);
        const c = isLive ? LIVE : tone(b.t.bias);
        const pulse = reduce ? 0 : (Math.sin(b.beat) + 1) / 2;
        const hot = Math.max(b.lit, b.fire);
        polar(b.ang, b.r);
        const size = (6 + b.t.heat * 5) * S * (1 + hot * 0.1) * (mine ? 1.25 : 1);
        st.spots.push({ ticker: b.t.ticker, x: ox, y: oy - size });
        const pool = R * (0.1 + b.t.heat * 0.05) * (1 + hot * 0.25);
        x.save();
        x.translate(ox, oy);
        x.scale(1, ct1);
        x.globalCompositeOperation = "lighter";
        const g = x.createRadialGradient(0, 0, 0, 0, 0, pool);
        g.addColorStop(0, `rgba(${c},${(0.34 + hot * 0.24).toFixed(2)})`);
        g.addColorStop(0.3, `rgba(${c},${(0.11 + hot * 0.1).toFixed(2)})`);
        g.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = g;
        x.beginPath();
        x.arc(0, 0, pool, 0, TAU);
        x.fill();
        x.globalCompositeOperation = "source-over";
        // only a live play or the picked name wears a ring
        if (isLive || mine) {
          x.strokeStyle = `rgba(${c},.9)`;
          x.lineWidth = 1.3 * S;
          x.beginPath();
          x.arc(0, 0, size * 1.9 + (isLive ? pulse * 3 * S : 0), 0, TAU);
          x.stroke();
        }
        x.restore();
        // the name itself: a lit bead standing on the glass, with its own reflection
        const q = size * 0.84;
        const lift = q * 0.6;
        const [cr, cg, cb] = c.split(",").map(Number);
        const mirror = x.createLinearGradient(0, oy + q * 0.3, 0, oy + q * 1.9);
        mirror.addColorStop(0, `rgba(${c},.34)`);
        mirror.addColorStop(1, `rgba(${c},0)`);
        x.fillStyle = mirror;
        x.beginPath();
        x.ellipse(ox, oy + q * 1.05, q * 0.86, q * 0.9, 0, 0, TAU);
        x.fill();
        const by = oy - lift;
        const ball = x.createRadialGradient(ox - q * 0.34, by - q * 0.4, q * 0.05, ox, by, q);
        ball.addColorStop(0, "#fff");
        ball.addColorStop(0.28, `rgb(${Math.round(cr + (255 - cr) * 0.5)},${Math.round(cg + (255 - cg) * 0.5)},${Math.round(cb + (255 - cb) * 0.5)})`);
        ball.addColorStop(0.66, `rgb(${c})`);
        ball.addColorStop(1, `rgb(${Math.round(cr * 0.42)},${Math.round(cg * 0.42)},${Math.round(cb * 0.42)})`);
        x.fillStyle = ball;
        x.beginPath();
        x.arc(ox, by, q, 0, TAU);
        x.fill();
        labels.push({ b, c, px: ox, py: oy, size, isLive, dim: x.globalAlpha });
      }
      x.globalAlpha = 1;
      bloom();

      for (const { b, c, px, py, size, isLive, dim } of labels) {
        x.globalAlpha = dim;
        const bull = b.t.bull_pct;
        const words = isLive ? "Play live" : bull == null ? "Quiet" : b.t.bias === "bull" ? `${bull}% ${small ? "bull" : "bullish"}` : b.t.bias === "bear" ? `${100 - bull}% ${small ? "bear" : "bearish"}` : "Mixed";
        // the picked name's day opens to its right, so its words go on its left
        const aside = !small && b.t.ticker === st.picked;
        x.textAlign = aside ? "right" : "center";
        const tx = aside ? px - size - 14 * S : px;
        const y = aside ? py - 4 * S : py - size * 1.7 - sub - 9 * S;
        x.shadowColor = "#050506";
        x.shadowBlur = 8 * S;
        for (let twice = 0; twice < 2; twice++) {
          x.font = `600 ${name}px ${sans}`;
          x.fillStyle = "#fff";
          x.fillText(b.t.ticker, tx, y);
          x.font = `500 ${sub}px ${sans}`;
          x.fillStyle = isLive ? `rgb(${c})` : "rgba(226,230,240,.72)";
          x.fillText(words, tx, y + sub + 3 * S);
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
      if (hit) pickRef.current(hit);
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
          <button key={t.ticker} type="button" aria-pressed={picked === t.ticker} onClick={() => onPick(t.ticker)}>
            {t.ticker}
          </button>
        ))}
      </div>
    </div>
  );
}
