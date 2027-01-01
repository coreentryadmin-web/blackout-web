"use client";

import { useEffect, useRef, useState } from "react";
import { CompanyIcon } from "@/features/nighthawk/components/command/CompanyIcon";
import type { RadarSignal } from "@/lib/nighthawk/radar-build";
import { bullShare, type ScanName } from "@/lib/nighthawk/scan-build";

const TAU = Math.PI * 2;
/** Cells in a full meter. */
const CELLS = 20;
/** Where the meters start, as a share of the dial. The middle holds the overall read. */
const HUB = 0.37;
/** Radians a second. Slow enough to read each name as it is called out. */
const TURN = 0.3;
const usd = (n: number) => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)}M` : `$${Math.round(n / 1e3)}K`);
const mix = (a: number[], b: number[], k: number) => a.map((v, i) => Math.round(v + (b[i] - v) * k)).join(",");
const BULL = [[14, 122, 82], [92, 255, 178]];
const BEAR = [[138, 34, 48], [255, 116, 128]];
const HAWK = [[150, 62, 22], [255, 158, 104]];

type Meter = { ticker: string; level: number; shown: number; bull: number | null; live: boolean; odd: boolean; lit: number };
type Shot = { i: number; off: number; size: number; bull: boolean; at: number };

/**
 * The busiest stocks in the market around one dial. The more option money a name has today, the
 * further its meter lights toward the rim, split by which way that money bets. The sweep calls
 * each name out in the middle as it passes. Sparks are the latest big trades, an orange rim is a
 * name trading far more than usual. Click a name to chart it.
 */
export function RoundRadar({
  names,
  signals,
  live,
  picked,
  onPick,
}: {
  names: ScanName[];
  signals: RadarSignal[];
  live: Set<string>;
  picked: string | null;
  onPick: (ticker: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tags = useRef<(HTMLButtonElement | null)[]>([]);
  const [room, setRoom] = useState(24);
  const [called, setCalled] = useState(0);
  const tickers = names.slice(0, room);
  const st = useRef({ meters: [] as Meter[], shots: [] as Shot[], picked: null as string | null, hover: -1, call: 0, lastSig: "", poke: () => {} });

  // As many names as there is room to label.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const side = Math.min(el.clientWidth, el.clientHeight);
      setRoom(side >= 560 ? 24 : side >= 430 ? 20 : 16);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const s = st.current;
    const list = names.slice(0, room);
    const max = Math.max(1, ...list.map((n) => n.usd));
    s.meters = list.map((n) => {
      const had = s.meters.find((m) => m.ticker === n.ticker);
      return {
        ticker: n.ticker,
        level: 0.1 + 0.9 * Math.sqrt(n.usd / max),
        shown: had?.shown ?? 0,
        bull: bullShare(n),
        live: live.has(n.ticker),
        odd: (n.times ?? 0) >= 2,
        lit: had?.lit ?? 0,
      };
    });
    s.picked = picked;
    s.poke();
  }, [names, room, live, picked]);

  useEffect(() => {
    const s = st.current;
    const list = names.slice(0, room);
    const top = Math.max(1, ...signals.map((x) => x.premium));
    const first = signals[0] ? `${signals[0].at}${signals[0].ticker}${signals[0].strike}` : "";
    const fresh = s.lastSig !== "" && s.lastSig !== first;
    s.lastSig = first;
    // Each big trade runs up its own meter, over and over. A brand new one goes first.
    s.shots = signals.flatMap((x, n) => {
      const i = list.findIndex((t) => t.ticker === x.ticker);
      if (i < 0 || x.bias === "flat") return [];
      const off = (((x.strike * 7919 + x.premium) % 1000) / 1000 - 0.5) * 0.6;
      return [{ i, off, size: 1.2 + 2.4 * Math.sqrt(x.premium / top), bull: x.bias === "bull", at: fresh && n === 0 ? 0 : -(n * 0.33 + 0.4) }];
    });
  }, [signals, names, room]);

  useEffect(() => {
    const cv = canvas.current;
    const host = box.current;
    const x = cv?.getContext("2d");
    if (!cv || !host || !x) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const soft = document.createElement("canvas");
    const sx = soft.getContext("2d");
    const s = st.current;
    let R = 0;
    let c = 0;
    let D = 1;
    let sweep = -Math.PI / 2;
    let before = 0;

    const fit = () => {
      D = Math.min(window.devicePixelRatio || 1, 2);
      const w = host.clientWidth;
      cv.width = cv.height = Math.max(1, Math.round(w * D));
      cv.style.width = cv.style.height = `${cv.width / D}px`;
      // Start on a whole screen pixel, or every line looks soft.
      cv.style.transform = "";
      const at = cv.getBoundingClientRect();
      cv.style.transform = `translate(${Math.round(at.left * D) / D - at.left}px, ${Math.round((at.top + window.scrollY) * D) / D - (at.top + window.scrollY)}px)`;
      soft.width = soft.height = Math.max(1, Math.round(cv.width / 7));
      c = cv.width / D / 2;
      R = c - 10;
    };
    const arc = (r: number, a: number, b: number, color: string, width: number) => {
      if (b <= a) return;
      x.strokeStyle = color;
      x.lineWidth = width;
      x.beginPath();
      x.arc(0, 0, r, a, b);
      x.stroke();
    };

    const frame = (now: number) => {
      const dt = before ? Math.min(0.05, (now - before) / 1000) : 0.016;
      before = now;
      const ease = still ? 1 : 1 - Math.exp(-dt * 2.4);
      const n = Math.max(1, s.meters.length);
      const wide = TAU / n;
      const row = (R * (0.955 - HUB)) / CELLS;
      x.setTransform(D, 0, 0, D, 0, 0);
      x.clearRect(0, 0, c * 2, c * 2);
      x.translate(c, c);

      for (let i = 0; i < s.meters.length; i++) {
        const m = s.meters[i];
        m.shown += (m.level - m.shown) * ease;
        const gap0 = ((sweep - (-Math.PI / 2 + (i + 0.5) * wide)) % TAU + TAU) % TAU;
        m.lit = still ? 0 : Math.max(0, 1 - gap0 / 1.1);
        tags.current[i]?.style.setProperty("--lit", m.lit.toFixed(2));
        const from = -Math.PI / 2 + i * wide;
        const on = s.picked === m.ticker;
        const near = s.hover === i;
        const lit = m.shown * CELLS;
        for (let k = 0; k < CELLS; k++) {
          const r = R * HUB + (k + 0.5) * row;
          // The space between meters is the same width all the way out, so they read as straight lanes.
          const gap = (n > 12 ? 2.6 : 4.5) / r;
          const a = from + gap;
          const b = from + wide - gap;
          const w = row * 0.66;
          const power = Math.max(0, Math.min(1, lit - k));
          if (power < 1) arc(r, a, b, `rgba(255,255,255,${on ? 0.13 : near ? 0.1 : 0.055})`, w);
          if (power <= 0) continue;
          const up = k / (CELLS - 1);
          x.globalAlpha = power;
          if (m.bull == null) arc(r, a, b, "rgb(150,157,170)", w);
          else {
            const cut = a + (b - a) * (m.bull / 100);
            const seam = m.bull > 0 && m.bull < 100 ? 1.2 / r : 0;
            const good = m.live ? HAWK : BULL;
            arc(r, a, cut - seam, `rgb(${mix(good[0], good[1], 0.18 + up * 0.82)})`, w);
            arc(r, cut + seam, b, `rgb(${mix(BEAR[0], BEAR[1], 0.18 + up * 0.82)})`, w);
          }
          x.globalAlpha = 1;
        }
        if (on) arc(R * 0.985, from + 3 / R, from + wide - 3 / R, "#fff", 3);
        else if (m.odd) arc(R * 0.985, from + 3 / R, from + wide - 3 / R, "#ff8a50", 3);
      }

      // The ring around the middle is the split of whichever name is being called out.
      const call = s.hover >= 0 ? s.hover : still ? Math.max(0, s.meters.findIndex((m) => m.ticker === s.picked)) : Math.floor((((sweep + Math.PI / 2) % TAU) + TAU) % TAU / wide) % n;
      if (call !== s.call) {
        s.call = call;
        setCalled(call);
      }
      const now0 = s.meters[call];
      if (now0) {
        const r = R * (HUB - 0.05);
        const end = -Math.PI / 2 + TAU * ((now0.bull ?? 0) / 100);
        if (now0.bull == null) arc(r, 0, TAU, "rgb(90,97,110)", R * 0.018);
        else {
          arc(r, end, -Math.PI / 2 + TAU, "rgb(240,82,95)", R * 0.018);
          arc(r, -Math.PI / 2, end, "rgb(52,214,146)", R * 0.018);
        }
      }

      // The sweep only ever lights what is already there, so the dial stays black behind it.
      if (!still) {
        sweep = (sweep + dt * TURN) % TAU;
        if (typeof x.createConicGradient === "function") {
          const g = x.createConicGradient(sweep, 0, 0);
          g.addColorStop(0, "rgba(255,255,255,0)");
          g.addColorStop(0.8, "rgba(255,255,255,0)");
          g.addColorStop(0.999, "rgba(255,255,255,.55)");
          g.addColorStop(1, "rgba(255,255,255,0)");
          x.globalCompositeOperation = "source-atop";
          x.fillStyle = g;
          x.beginPath();
          x.arc(0, 0, R, 0, TAU);
          x.arc(0, 0, R * HUB, 0, TAU, true);
          x.fill();
          x.globalCompositeOperation = "source-over";
        }
        x.strokeStyle = "rgba(255,255,255,.85)";
        x.lineWidth = 1.5;
        x.beginPath();
        x.moveTo(Math.cos(sweep) * R * HUB, Math.sin(sweep) * R * HUB);
        x.lineTo(Math.cos(sweep) * R * 0.97, Math.sin(sweep) * R * 0.97);
        x.stroke();
      }

      if (!still)
        for (const q of s.shots) {
          const m = s.meters[q.i];
          if (!m) continue;
          q.at += dt * 0.42;
          if (q.at > 1) q.at = -2.6;
          if (q.at < 0) continue;
          const reach = HUB + (0.955 - HUB) * Math.max(0.12, m.shown);
          const a = -Math.PI / 2 + (q.i + 0.5) * wide + q.off * wide;
          const r = R * (HUB + (reach - HUB) * (1 - (1 - q.at) ** 2));
          const fade = Math.min(1, q.at * 6, (1 - q.at) * 4);
          const tail = Math.max(R * HUB, r - R * 0.11);
          const g = x.createLinearGradient(Math.cos(a) * tail, Math.sin(a) * tail, Math.cos(a) * r, Math.sin(a) * r);
          const hue = q.bull ? "190,255,222" : "255,205,210";
          g.addColorStop(0, `rgba(${hue},0)`);
          g.addColorStop(1, `rgba(${hue},${fade.toFixed(2)})`);
          x.strokeStyle = g;
          x.lineWidth = q.size;
          x.lineCap = "round";
          x.beginPath();
          x.moveTo(Math.cos(a) * tail, Math.sin(a) * tail);
          x.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          x.stroke();
          x.lineCap = "butt";
          x.fillStyle = `rgba(255,255,255,${fade.toFixed(2)})`;
          x.beginPath();
          x.arc(Math.cos(a) * r, Math.sin(a) * r, q.size, 0, TAU);
          x.fill();
        }

      // Glow: the same picture, made tiny and laid back over itself.
      if (sx) {
        sx.clearRect(0, 0, soft.width, soft.height);
        sx.drawImage(cv, 0, 0, soft.width, soft.height);
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.globalCompositeOperation = "lighter";
        x.globalAlpha = 0.34;
        x.imageSmoothingQuality = "high";
        x.drawImage(soft, 0, 0, cv.width, cv.height);
        x.globalAlpha = 1;
        x.globalCompositeOperation = "source-over";
      }
    };

    let raf = 0;
    let visible = true;
    const loop = (now: number) => {
      frame(now);
      raf = visible ? requestAnimationFrame(loop) : 0;
    };
    s.poke = () => {
      if (still) requestAnimationFrame(frame);
    };
    fit();
    const ro = new ResizeObserver(() => {
      fit();
      s.poke();
    });
    ro.observe(host);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (!still && visible && !raf) {
        before = 0;
        raf = requestAnimationFrame(loop);
      }
    });
    io.observe(cv);
    s.poke();
    return () => {
      visible = false;
      cancelAnimationFrame(raf);
      s.poke = () => {};
      ro.disconnect();
      io.disconnect();
    };
  }, []);

  const meterAt = (e: React.MouseEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left - r.width / 2;
    const py = e.clientY - r.top - r.height / 2;
    if (Math.hypot(px, py) > r.width / 2) return -1;
    const a = (Math.atan2(py, px) + Math.PI / 2 + TAU) % TAU;
    return Math.floor((a / TAU) * tickers.length);
  };

  const now = tickers[called] ?? tickers[0];
  const share = now ? bullShare(now) : null;
  return (
    <div ref={root} className="nhc-scope">
      {/* The names around the dial are the buttons; clicking the meter itself is a shortcut to them. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        ref={box}
        className="nhc-dial"
        onClick={(e) => {
          const t = tickers[meterAt(e)];
          if (t) onPick(t.ticker);
        }}
        onMouseMove={(e) => {
          st.current.hover = Math.min(tickers.length - 1, meterAt(e));
        }}
        onMouseLeave={() => {
          st.current.hover = -1;
        }}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {now ? (
          <div className="nhc-core" aria-hidden="true">
            <CompanyIcon key={now.ticker} ticker={now.ticker} />
            <b>{now.ticker}</b>
            <span>{usd(now.usd)}</span>
            <small className={share == null ? "" : share >= 50 ? "nhc-up" : "nhc-dn"}>{share == null ? "no clear side" : share >= 50 ? `${share}% bullish` : `${100 - share}% bearish`}</small>
          </div>
        ) : null}
      </div>
      {tickers.map((t, i) => {
        const a = -Math.PI / 2 + ((i + 0.5) * TAU) / tickers.length;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const tall = Math.abs(sin) > 0.78;
        return (
          <button
            key={t.ticker}
            ref={(el) => {
              tags.current[i] = el;
            }}
            type="button"
            aria-pressed={picked === t.ticker}
            className={`nhc-name${tall ? " nhc-tall" : cos < 0 ? " nhc-flip" : ""}${live.has(t.ticker) ? " nhc-name-live" : (t.times ?? 0) >= 2 ? " nhc-name-odd" : ""}`}
            style={{ left: `calc(50% + (var(--r) + 7px) * ${cos.toFixed(4)})`, top: `calc(50% + (var(--r) + 7px) * ${sin.toFixed(4)})`, transform: `translate(${(-50 + cos * 50).toFixed(1)}%, ${(-50 + sin * 50).toFixed(1)}%)` }}
            onClick={() => onPick(t.ticker)}
          >
            <CompanyIcon ticker={t.ticker} />
            <b>{t.ticker}</b>
          </button>
        );
      })}
    </div>
  );
}
