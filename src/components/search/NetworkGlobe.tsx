"use client";

import { useEffect, useRef } from "react";

type V3 = [number, number, number];

/** Rough continent outlines as [lon, lat] rings — enough to read as Earth at globe scale. */
const LAND: [number, number][][] = [
  [[-168, 66], [-140, 70], [-110, 72], [-85, 70], [-65, 62], [-55, 52], [-66, 44], [-76, 35], [-81, 25], [-90, 29], [-97, 26], [-105, 20], [-95, 16], [-85, 10], [-78, 8], [-85, 14], [-105, 22], [-117, 32], [-124, 40], [-125, 49], [-133, 56], [-150, 60], [-165, 60]],
  [[-80, 10], [-72, 12], [-60, 8], [-50, 0], [-35, -6], [-38, -15], [-48, -26], [-58, -36], [-65, -42], [-68, -54], [-74, -50], [-72, -35], [-71, -18], [-77, -8], [-80, -2]],
  [[-17, 15], [-16, 22], [-8, 33], [-5, 36], [10, 37], [20, 32], [32, 31], [34, 28], [43, 12], [51, 11], [42, -3], [40, -15], [35, -25], [20, -35], [17, -28], [12, -16], [9, -1], [5, 5], [-8, 5], [-14, 10]],
  [[-10, 36], [-9, 43], [-2, 44], [-5, 48], [2, 51], [8, 54], [5, 58], [10, 63], [20, 70], [30, 70], [40, 67], [30, 60], [28, 46], [22, 40], [15, 38], [12, 44], [3, 43]],
  [[28, 46], [40, 67], [60, 70], [80, 73], [105, 77], [130, 72], [160, 70], [180, 66], [175, 60], [160, 58], [142, 50], [140, 40], [130, 35], [122, 40], [121, 30], [110, 20], [106, 10], [100, 13], [98, 8], [92, 22], [80, 15], [77, 8], [72, 20], [67, 25], [57, 25], [56, 27], [50, 30], [48, 40], [42, 42], [36, 37]],
  [[114, -22], [122, -17], [131, -12], [137, -12], [142, -11], [146, -19], [153, -26], [150, -37], [141, -38], [131, -31], [116, -35], [114, -30]],
  [[-52, 60], [-45, 60], [-20, 70], [-25, 82], [-60, 82], [-70, 76], [-58, 68]],
  [[130, 31], [135, 34], [141, 38], [142, 45], [140, 42], [136, 36], [131, 33]],
  [[-6, 50], [0, 51], [2, 53], [-3, 58], [-6, 56], [-5, 54], [-10, 52]],
];

const CITIES: [string, number, number][] = [
  ["NYC", -74, 40.7], ["CHI", -87.6, 41.9], ["LA", -118, 34], ["MIA", -80, 25.8], ["TOR", -79, 43.7], ["MEX", -99, 19.4],
  ["SAO", -46.6, -23.5], ["LDN", -0.1, 51.5], ["FRA", 8.7, 50.1], ["ZUR", 8.5, 47.4], ["DXB", 55.3, 25.2], ["MUM", 72.9, 19.1],
  ["SIN", 103.8, 1.35], ["HKG", 114.2, 22.3], ["SHA", 121.5, 31.2], ["TYO", 139.7, 35.7], ["SYD", 151.2, -33.9],
  ["JNB", 28, -26.2], ["LAG", 3.4, 6.5], ["SEA", -122.3, 47.6],
];
const HUBS = [0, 7, 13, 15];

const RAD = Math.PI / 180;
const vec = (lo: number, la: number): V3 => [Math.cos(la * RAD) * Math.cos(lo * RAD), Math.sin(la * RAD), -Math.cos(la * RAD) * Math.sin(lo * RAD)];

function inPoly(lo: number, la: number, poly: [number, number][]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > la !== yj > la && lo < ((xj - xi) * (la - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function slerp(a: V3, b: V3, t: number): V3 {
  const d = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const w = Math.acos(d);
  if (w < 1e-4) return a;
  const s1 = Math.sin((1 - t) * w) / Math.sin(w);
  const s2 = Math.sin(t * w) / Math.sin(w);
  return [a[0] * s1 + b[0] * s2, a[1] * s1 + b[1] * s2, a[2] * s1 + b[2] * s2];
}

let points: { land: V3[]; sea: V3[] } | null = null;
function spherePoints() {
  if (points) return points;
  const land: V3[] = [];
  const sea: V3[] = [];
  const N = 5200;
  for (let i = 0; i < N; i++) {
    const y = 1 - (2 * (i + 0.5)) / N;
    const r = Math.sqrt(1 - y * y);
    const th = i * 2.399963;
    const v: V3 = [Math.cos(th) * r, y, Math.sin(th) * r];
    const la = Math.asin(v[1]) / RAD;
    const lo = Math.atan2(-v[2], v[0]) / RAD;
    (LAND.some((p) => inPoly(lo, la, p)) ? land : sea).push(v);
  }
  points = { land, sea };
  return points;
}

/**
 * Dotted-continent globe with city hubs and green connection arcs firing between them.
 * Animates only while on screen; holds still for prefers-reduced-motion.
 */
export function NetworkGlobe({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    const x = cv?.getContext("2d");
    if (!cv || !x) return;
    const S = 520;
    const D = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = S * D;
    cv.height = S * D;
    x.scale(D, D);
    const R = 200;
    const cx = S / 2;
    const cy = S / 2;
    const { land, sea } = spherePoints();
    const city = CITIES.map(([n, lo, la]) => ({ n, v: vec(lo, la), p: Math.random() * 6 }));
    type Arc = { pts: V3[]; t: number; life: number; spd: number };
    const arcs: Arc[] = [];
    const spawn = () => {
      const i = Math.random() < 0.55 ? HUBS[Math.floor(Math.random() * HUBS.length)] : Math.floor(Math.random() * city.length);
      let j = Math.floor(Math.random() * city.length);
      if (i === j) j = (j + 5) % city.length;
      const a = city[i].v;
      const b = city[j].v;
      const dist = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      const pts: V3[] = [];
      for (let k = 0; k <= 48; k++) {
        const t = k / 48;
        const m = slerp(a, b, t);
        const h = 1 + Math.sin(Math.PI * t) * (0.04 + dist * 0.07);
        pts.push([m[0] * h, m[1] * h, m[2] * h]);
      }
      arcs.push({ pts, t: 0, life: 0, spd: 0.006 + Math.random() * 0.006 });
    };
    for (let i = 0; i < 14; i++) {
      spawn();
      arcs[i].t = Math.random();
      arcs[i].life = Math.random() * 0.6;
    }
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let rot = -1.2;
    const tilt = 0.38;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const proj = (v: V3): V3 => {
      const ca = Math.cos(rot);
      const sa = Math.sin(rot);
      const X = v[0] * ca - v[2] * sa;
      const Z = v[0] * sa + v[2] * ca;
      const Y = v[1];
      return [cx + X * R, cy - (Y * ct - Z * st) * R, Y * st + Z * ct];
    };
    const line = (path: V3[], alpha: number) => {
      x.beginPath();
      let pen = false;
      for (const v of path) {
        const p = proj(v);
        if (p[2] < 0) {
          pen = false;
          continue;
        }
        if (pen) x.lineTo(p[0], p[1]);
        else x.moveTo(p[0], p[1]);
        pen = true;
      }
      x.strokeStyle = `rgba(47,213,140,${alpha})`;
      x.stroke();
    };
    const lats = [-60, -30, 0, 30, 60].map((la) => Array.from({ length: 61 }, (_, k) => vec(-180 + k * 6, la)));
    const lons = Array.from({ length: 12 }, (_, i) => Array.from({ length: 29 }, (_, k) => vec(-180 + i * 30, -84 + k * 6)));

    const frame = () => {
      if (!reduce) rot += 0.0016;
      x.clearRect(0, 0, S, S);
      let g = x.createRadialGradient(cx, cy, R * 0.9, cx, cy, R * 1.28);
      g.addColorStop(0, "rgba(47,213,140,.22)");
      g.addColorStop(1, "rgba(47,213,140,0)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, R * 1.28, 0, 7);
      x.fill();
      g = x.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
      g.addColorStop(0, "rgba(20,70,45,.55)");
      g.addColorStop(1, "rgba(2,10,6,.92)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, R, 0, 7);
      x.fill();
      x.lineWidth = 0.6;
      for (const l of lats) line(l, 0.1);
      for (const l of lons) line(l, 0.08);
      for (const v of sea) {
        const p = proj(v);
        if (p[2] < 0) continue;
        x.fillStyle = `rgba(47,213,140,${0.05 + p[2] * 0.12})`;
        x.fillRect(p[0], p[1], 1, 1);
      }
      for (const v of land) {
        const p = proj(v);
        if (p[2] < -0.05) continue;
        x.fillStyle = `rgba(170,250,210,${(0.25 + 0.75 * Math.max(0, p[2])) * 0.85})`;
        x.fillRect(p[0] - 0.8, p[1] - 0.8, 1.7, 1.7);
      }
      x.strokeStyle = "rgba(120,240,185,.45)";
      x.lineWidth = 1.2;
      x.beginPath();
      x.arc(cx, cy, R, 0, 7);
      x.stroke();

      for (let i = arcs.length - 1; i >= 0; i--) {
        const A = arcs[i];
        if (!reduce) {
          A.t += A.spd;
          A.life += 0.004;
        }
        if (A.t > 1.35 || A.life > 1.6) {
          arcs.splice(i, 1);
          spawn();
          continue;
        }
        const head = Math.min(1, A.t);
        const n = A.pts.length - 1;
        const hi = Math.floor(head * n);
        const fade = A.t > 1 ? Math.max(0, 1 - (A.t - 1) / 0.35) : 1;
        x.lineWidth = 1.3;
        for (let k = 1; k <= hi; k++) {
          const p0 = proj(A.pts[k - 1]);
          const p1 = proj(A.pts[k]);
          if (p0[2] < -0.08 || p1[2] < -0.08) continue;
          const tail = Math.max(0.12, 1 - ((hi - k) / n) * 1.4);
          x.strokeStyle = `rgba(47,213,140,${0.75 * tail * fade})`;
          x.beginPath();
          x.moveTo(p0[0], p0[1]);
          x.lineTo(p1[0], p1[1]);
          x.stroke();
        }
        if (A.t <= 1) {
          const p = proj(A.pts[hi]);
          if (p[2] > -0.08) {
            const gg = x.createRadialGradient(p[0], p[1], 0, p[0], p[1], 9);
            gg.addColorStop(0, "rgba(230,255,244,1)");
            gg.addColorStop(0.35, "rgba(47,213,140,.8)");
            gg.addColorStop(1, "rgba(47,213,140,0)");
            x.fillStyle = gg;
            x.beginPath();
            x.arc(p[0], p[1], 9, 0, 7);
            x.fill();
          }
        }
      }

      const t = performance.now() / 1000;
      x.font = "600 8px ui-monospace,monospace";
      for (const c of city) {
        const p = proj(c.v);
        if (p[2] < 0) continue;
        const pu = reduce ? 0.5 : (Math.sin(t * 2 + c.p) + 1) / 2;
        x.strokeStyle = `rgba(47,213,140,${0.5 * (1 - pu)})`;
        x.lineWidth = 1;
        x.beginPath();
        x.arc(p[0], p[1], 3 + pu * 9, 0, 7);
        x.stroke();
        x.fillStyle = "#e6fff3";
        x.beginPath();
        x.arc(p[0], p[1], 2.3, 0, 7);
        x.fill();
        if (p[2] > 0.55) {
          x.fillStyle = `rgba(159,245,201,${(p[2] - 0.55) * 1.6})`;
          x.fillText(c.n, p[0] + 6, p[1] - 5);
        }
      }
    };

    let raf = 0;
    let visible = true;
    const loop = () => {
      frame();
      raf = visible && !reduce ? requestAnimationFrame(loop) : 0;
    };
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf && !reduce) raf = requestAnimationFrame(loop);
    });
    io.observe(cv);
    loop();
    return () => {
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden />;
}
