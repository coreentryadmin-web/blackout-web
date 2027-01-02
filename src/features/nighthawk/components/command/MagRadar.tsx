"use client";

import { useEffect, useMemo, useRef } from "react";
import type { Lean, RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const HAWK = "#ff6b2b";
const UP = "#34d399";
const DN = "#fb7185";
const NEUTRAL = "#cbd5e1";
const TAU = Math.PI * 2;
const SESSION = 6.5 * 3600;
/** The share of a name's slice left empty on each side, so neighbours never touch. */
const PAD = 0.1;

const tone = (b: Lean | RadarTicker["bias"]) => (b === "bull" ? UP : b === "bear" ? DN : NEUTRAL);
const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** More money sits farther out. Names by how fast it is coming in, trades by their size ($50K near the middle, $10M at the edge). */
const nameRadius = (heat: number) => 0.34 + heat * 0.5;
const tradeRadius = (usd: number) => 0.24 + clamp(Math.log10(Math.max(usd, 1) / 5e4) / Math.log10(200), 0, 1) * 0.7;

type Ping = { ang: number; r: number; usd: number; bias: Lean; contract: string; lit: number; top: boolean };
type Blip = { t: RadarTicker; ang: number; r: number; lit: number; fire: number; pings: Ping[] };

/** Where a moment of the session falls inside a name's slice: the open on one side, the close on the other. */
function angleAt(mid: number, slice: number, t: number, open: number): number {
  return mid - slice / 2 + slice * (PAD + (1 - 2 * PAD) * clamp((t - open) / SESSION, 0, 1));
}

/**
 * The scope. Each name owns a slice: its big dot moves out as options money speeds up, its biggest trades
 * of the day sit around it in the order they hit, and the rim shows the whole session's money, bullish
 * out and bearish in. The sweep lights whatever it crosses. One name is always locked.
 */
export function MagRadar({
  tickers,
  live,
  latest,
  locked,
  onLock,
}: {
  tickers: RadarTicker[];
  live: Set<string>;
  latest: RadarSignal | null;
  locked: string | null;
  onLock: (ticker: string) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef<{ blips: Map<string, Blip>; ripples: { x: number; y: number; k: number; c: string }[]; live: Set<string>; lastSig: string; locked: string | null; lockAt: number; paint: () => void }>({
    blips: new Map(),
    ripples: [],
    live: new Set(),
    lastSig: "",
    locked: null,
    lockAt: 0,
    paint: () => {},
  });
  const slice = TAU / Math.max(1, tickers.length);

  // Keep blips in sync with the latest data without restarting the animation.
  useEffect(() => {
    const st = state.current;
    tickers.forEach((t, i) => {
      const ang = -Math.PI / 2 + i * slice;
      const was = st.blips.get(t.ticker);
      const open = t.candles[0]?.[0] ?? 0;
      const most = Math.max(0, ...t.marks.map((m) => m.usd));
      const pings = t.marks.map((m) => ({ ang: angleAt(ang, slice, m.t, open), r: tradeRadius(m.usd), usd: m.usd, bias: m.bias, contract: m.contract, lit: 0, top: m.usd === most }));
      st.blips.set(t.ticker, { t, ang, r: was?.r ?? nameRadius(t.heat), lit: was?.lit ?? 0, fire: was?.fire ?? 0, pings: pings.map((p, j) => ({ ...p, lit: was?.pings[j]?.lit ?? 0 })) });
    });
    st.live = live;
    st.paint();
  }, [tickers, live, slice]);

  useEffect(() => {
    state.current.locked = locked;
    state.current.lockAt = performance.now();
    state.current.paint();
  }, [locked]);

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
    const plate = document.createElement("canvas");
    const s = plate.getContext("2d");
    if (!cv || !x || !s) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const st = state.current;
    let W = 0;
    let H = 0;
    let D = 1;
    let cx = 0;
    let cy = 0;
    let Rr = 0;
    let k = 1;
    const at = (a: number, r: number): [number, number] => [cx + Math.cos(a) * Rr * r, cy + Math.sin(a) * Rr * r];

    /** Everything that only changes with new data: glass, rings, ticks, and the rim of money. */
    const engrave = () => {
      s.setTransform(D, 0, 0, D, 0, 0);
      s.clearRect(0, 0, W, H);
      if (Rr <= 0) return;
      const arc = (r: number, a0 = 0, a1 = TAU) => {
        s.beginPath();
        s.arc(cx, cy, Rr * r, a0, a1);
      };
      const glass = s.createRadialGradient(cx, cy, 0, cx, cy, Rr);
      glass.addColorStop(0, "rgba(255,107,43,.16)");
      glass.addColorStop(0.55, "rgba(255,107,43,.055)");
      glass.addColorStop(0.92, "rgba(255,107,43,.03)");
      glass.addColorStop(1, "rgba(255,107,43,.12)");
      s.fillStyle = glass;
      arc(1);
      s.fill();
      for (let i = 1; i <= 20; i++) {
        arc(i / 20);
        s.strokeStyle = `rgba(255,140,80,${i % 4 ? 0.035 : 0.17})`;
        s.lineWidth = 1;
        s.stroke();
      }
      for (let i = 0; i < 360; i += 3) {
        const a = (i / 360) * TAU;
        const big = i % 15 === 0;
        const [x0, y0] = at(a, 1);
        const [x1, y1] = at(a, big ? 0.965 : 0.985);
        s.strokeStyle = `rgba(255,150,95,${big ? 0.6 : 0.28})`;
        s.beginPath();
        s.moveTo(x0, y0);
        s.lineTo(x1, y1);
        s.stroke();
      }
      const n = st.blips.size;
      const wide = TAU / Math.max(1, n);
      for (const b of st.blips.values()) {
        const edge = b.ang - wide / 2;
        const [x0, y0] = at(edge, 0.12);
        const [x1, y1] = at(edge, 1);
        s.strokeStyle = "rgba(255,140,80,.13)";
        s.beginPath();
        s.moveTo(x0, y0);
        s.lineTo(x1, y1);
        s.stroke();
        // The rim: the session's money in order, each name on its own scale.
        const open = b.t.candles[0]?.[0] ?? 0;
        const bins = Array.from({ length: 26 }, () => [0, 0]);
        for (const [t, bull, bear] of b.t.flow) {
          const i = clamp(Math.floor(((t - open) / SESSION) * bins.length), 0, bins.length - 1);
          bins[i][0] += bull;
          bins[i][1] += bear;
        }
        const top = Math.max(1, ...bins.flat());
        s.lineWidth = Math.max(1.5, (Rr * wide * (1 - 2 * PAD)) / bins.length / 2.1);
        bins.forEach(([bull, bear], i) => {
          const a = angleAt(b.ang, wide, open + ((i + 0.5) / bins.length) * SESSION, open);
          for (const [usd, sign, c] of [[bull, 1, UP], [bear, -1, DN]] as const) {
            if (!usd) continue;
            const reach = 0.008 + Math.sqrt(usd / top) * 0.062;
            const [p0, q0] = at(a, 1.092 + sign * 0.006);
            const [p1, q1] = at(a, 1.092 + sign * (0.006 + reach));
            s.strokeStyle = c;
            s.globalAlpha = 0.85;
            s.beginPath();
            s.moveTo(p0, q0);
            s.lineTo(p1, q1);
            s.stroke();
          }
        });
        s.globalAlpha = 1;
      }
      arc(1);
      s.strokeStyle = HAWK;
      s.lineWidth = 2 * k;
      s.shadowColor = HAWK;
      s.shadowBlur = 16 * k * D;
      s.stroke();
      s.shadowBlur = 0;
      arc(1.092);
      s.strokeStyle = "rgba(255,160,110,.25)";
      s.lineWidth = 1;
      s.stroke();
    };
    const fit = () => {
      // The page is scaled up on very wide screens; draw at the pixels really shown.
      const shown = cv.getBoundingClientRect().width / (cv.clientWidth || 1);
      D = Math.min((window.devicePixelRatio || 1) * (shown || 1), 3);
      W = cv.clientWidth;
      H = cv.clientHeight;
      cv.width = plate.width = Math.round(W * D);
      cv.height = plate.height = Math.round(H * D);
      cx = W / 2;
      cy = H / 2;
      Rr = Math.min(W, H) / 2 / 1.185;
      k = clamp(Rr / 270, 0.74, 1.7);
      engrave();
    };

    let ang = -Math.PI / 2;
    let before = performance.now();
    const text = (t: string, px: number, py: number, font: string, c: string, align: CanvasTextAlign) => {
      x.textAlign = align;
      x.font = font;
      x.lineWidth = 3.5 * k;
      x.lineJoin = "round";
      x.strokeStyle = "rgba(8,7,7,.85)";
      x.strokeText(t, px, py);
      x.fillStyle = c;
      x.fillText(t, px, py);
    };
    const mono = (w: number, px: number) => `${w} ${px * k}px "JetBrains Mono",ui-monospace,monospace`;

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.clearRect(0, 0, cv.width, cv.height);
      x.drawImage(plate, 0, 0);
      x.setTransform(D, 0, 0, D, 0, 0);
      if (Rr <= 0) return;
      const fade = Math.exp(-dt * 0.75);

      // the sweep and the glow it leaves behind
      if (!reduce) ang = (ang + dt * 0.95) % TAU;
      const cg = x.createConicGradient(ang - 1.9, cx, cy);
      cg.addColorStop(0, "rgba(255,107,43,0)");
      cg.addColorStop(0.16, "rgba(255,107,43,.09)");
      cg.addColorStop(1.9 / TAU, "rgba(255,128,62,.46)");
      cg.addColorStop(1.9 / TAU + 0.0008, "rgba(255,107,43,0)");
      x.fillStyle = cg;
      x.beginPath();
      x.arc(cx, cy, Rr, 0, TAU);
      x.fill();
      const [sx, sy] = at(ang, 1);
      x.strokeStyle = "rgba(255,214,184,.98)";
      x.lineWidth = 2 * k;
      x.shadowColor = HAWK;
      x.shadowBlur = 18 * k * D;
      x.beginPath();
      x.moveTo(cx, cy);
      x.lineTo(sx, sy);
      x.stroke();
      x.shadowBlur = 0;

      const crossed = (a: number) => {
        const d = (((ang - a) % TAU) + TAU) % TAU;
        return d < Math.max(0.03, dt * 1.2);
      };
      for (const b of st.blips.values()) {
        const mine = b.t.ticker === st.locked;
        for (const p of b.pings) {
          if (crossed(p.ang)) p.lit = 1;
          p.lit *= fade;
          const [px, py] = at(p.ang, p.r);
          const glow = Math.max(p.lit, mine ? 0.75 : reduce ? 0.5 : 0.18);
          const size = (1.7 + Math.sqrt(p.usd / 1e6) * 1.9) * k;
          x.globalAlpha = 0.2 * glow;
          x.fillStyle = tone(p.bias);
          x.beginPath();
          x.arc(px, py, Math.min(size, 7 * k) * 2.8, 0, TAU);
          x.fill();
          x.globalAlpha = 0.3 + 0.7 * glow;
          x.beginPath();
          x.arc(px, py, Math.min(size, 7 * k), 0, TAU);
          x.fill();
        }
        x.globalAlpha = 1;
      }

      for (const b of st.blips.values()) {
        if (crossed(b.ang)) b.lit = 1;
        b.lit *= fade;
        b.r += (nameRadius(b.t.heat) - b.r) * (1 - Math.exp(-dt * 2));
        const [px, py] = at(b.ang, b.r);
        if (b.fire > 0.98) st.ripples.push({ x: px, y: py, k: 0, c: b.t.bias === "bear" ? DN : UP });
        b.fire *= 0.97;
        const isLive = st.live.has(b.t.ticker);
        const mine = b.t.ticker === st.locked;
        const col = isLive ? HAWK : tone(b.t.bias);
        const a = Math.max(0.42, b.lit, b.fire, isLive || mine ? 0.85 : 0);
        const size = (6.5 + b.t.heat * 4) * k;
        const halo = x.createRadialGradient(px, py, 0, px, py, size * 4);
        halo.addColorStop(0, col);
        halo.addColorStop(1, "rgba(0,0,0,0)");
        x.globalAlpha = 0.42 * a;
        x.fillStyle = halo;
        x.beginPath();
        x.arc(px, py, size * 4, 0, TAU);
        x.fill();
        x.globalAlpha = 1;
        x.fillStyle = col;
        x.beginPath();
        x.arc(px, py, size, 0, TAU);
        x.fill();
        x.fillStyle = "#fff";
        x.beginPath();
        x.arc(px, py, size * 0.36, 0, TAU);
        x.fill();
        // how its money splits, as a ring around the dot
        if (b.t.bull_pct != null) {
          const r = size + 5 * k;
          const cut = -Math.PI / 2 + (b.t.bull_pct / 100) * TAU;
          x.lineWidth = 2.6 * k;
          for (const [c, a0, a1] of [[UP, -Math.PI / 2, cut], [DN, cut, 1.5 * Math.PI]] as const) {
            x.strokeStyle = c;
            x.beginPath();
            x.arc(px, py, r, a0, a1);
            x.stroke();
          }
        }
        if (mine) {
          const since = reduce ? 1 : clamp((now - st.lockAt) / 420, 0, 1);
          const r = (size + 15 * k) * (1 + (1 - since) ** 3 * 2.4);
          const turn = reduce ? 0 : now / 2600;
          x.strokeStyle = `rgba(255,255,255,${0.95 * since})`;
          x.lineWidth = 2.2 * k;
          for (let i = 0; i < 4; i++) {
            x.beginPath();
            x.arc(px, py, r, turn + (i * TAU) / 4 + 0.3, turn + ((i + 1) * TAU) / 4 - 0.3);
            x.stroke();
            const q = (i * TAU) / 4;
            x.beginPath();
            x.moveTo(px + Math.cos(q) * (r + 4 * k), py + Math.sin(q) * (r + 4 * k));
            x.lineTo(px + Math.cos(q) * (r + 13 * k), py + Math.sin(q) * (r + 13 * k));
            x.stroke();
          }
        }
        // its biggest trade speaks up as the sweep passes, or while it is locked
        const top = b.pings.find((p) => p.top);
        const say = top ? (mine ? 1 : clamp(top.lit * 1.6 - 0.35, 0, 1)) : 0;
        if (top && say > 0.02) {
          const [tx, ty] = at(top.ang, top.r);
          const east = Math.cos(top.ang) >= 0;
          // keep clear of the name's own label
          const crowds = Math.abs(tx - px) < 95 * k && ty > py - 20 * k && ty < py + 27 * k;
          x.globalAlpha = say;
          text(`${money(top.usd)} ${top.contract}`, tx + (east ? 10 : -10) * k, crowds ? py + 31 * k : ty + 4 * k, mono(700, 11.5), tone(top.bias), east ? "left" : "right");
          x.globalAlpha = 1;
        }
        const right = Math.cos(b.ang) >= -0.01;
        const off = size + (mine ? 32 : 13) * k;
        const lx = px + (right ? off : -off);
        const side = right ? "left" : "right";
        text(b.t.ticker, lx, py - 1 * k, `800 ${(mine ? 20 : 16) * k}px Inter,system-ui,sans-serif`, "#fff", side);
        const sub = isLive ? "PLAY LIVE" : b.t.change_pct != null ? `${b.t.change_pct >= 0 ? "+" : ""}${b.t.change_pct.toFixed(2)}%` : "";
        if (sub) text(sub, lx, py + 14 * k, mono(600, 12), isLive ? HAWK : (b.t.change_pct ?? 0) >= 0 ? UP : DN, side);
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
        x.lineWidth = 2 * k;
        x.beginPath();
        x.arc(r.x, r.y, (6 + r.k * 64) * k, 0, TAU);
        x.stroke();
        x.globalAlpha = 1;
      }

      x.fillStyle = "#0b0c0e";
      x.strokeStyle = HAWK;
      x.lineWidth = 1.5 * k;
      x.beginPath();
      x.arc(cx, cy, Rr * 0.1, 0, TAU);
      x.fill();
      x.stroke();
      x.textAlign = "center";
      x.font = `800 ${Rr * 0.046}px Inter,system-ui,sans-serif`;
      x.fillStyle = "#fff";
      x.fillText("HAWK", cx, cy + Rr * 0.016);
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(cv);
    let raf = 0;
    let visible = true;
    const loop = (now: number) => {
      frame(now);
      raf = visible && !reduce ? requestAnimationFrame(loop) : 0;
    };
    st.paint = () => {
      engrave();
      if (!raf) frame(performance.now());
    };
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(loop);
    });
    io.observe(cv);
    raf = requestAnimationFrame(loop);
    return () => {
      st.paint = () => {};
      ro.disconnect();
      io.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  // Real buttons over the dots, so a name can be locked by touch, mouse or keyboard.
  const spots = useMemo(() => tickers.map((t, i) => ({ t: t.ticker, a: -Math.PI / 2 + i * slice, r: nameRadius(t.heat) })), [tickers, slice]);
  return (
    <div className="nhc-scope">
      <canvas ref={ref} className="nhc-radar" role="img" aria-label="Radar of options money across the Magnificent 7 and SPX" />
      <div className="nhc-spots">
        {spots.map((v) => (
          <button
            key={v.t}
            type="button"
            aria-label={`Lock on ${v.t}`}
            aria-pressed={v.t === locked}
            style={{ left: `${50 + (Math.cos(v.a) * v.r * 50) / 1.185}%`, top: `${50 + (Math.sin(v.a) * v.r * 50) / 1.185}%` }}
            onClick={() => onLock(v.t)}
          />
        ))}
      </div>
    </div>
  );
}
