"use client";

import { useEffect, useRef } from "react";

/* Animated "mini desk" previews for the homepage product cards. Sample data only. */

const R = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T,>(a: T[]): T => a[Math.floor(Math.random() * a.length)];
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Run `start` while `el` is on screen; `start` returns its own stop function. */
function whileVisible(el: Element, start: () => () => void): () => void {
  let stop: (() => void) | null = null;
  const io = new IntersectionObserver(([e]) => {
    if (e.isIntersecting && !stop) stop = start();
    else if (!e.isIntersecting && stop) {
      stop();
      stop = null;
    }
  });
  io.observe(el);
  return () => {
    io.disconnect();
    stop?.();
  };
}

function every(ms: number, fn: () => void): () => void {
  const id = window.setInterval(fn, ms);
  return () => window.clearInterval(id);
}

function loop(fn: () => void): () => void {
  let raf = requestAnimationFrame(function f() {
    fn();
    raf = requestAnimationFrame(f);
  });
  return () => cancelAnimationFrame(raf);
}

function setupCanvas(cv: HTMLCanvasElement, H: number) {
  const x = cv.getContext("2d")!;
  const D = Math.min(window.devicePixelRatio || 1, 2);
  const W = cv.parentElement?.clientWidth || 380;
  cv.width = W * D;
  cv.height = H * D;
  x.setTransform(D, 0, 0, D, 0, 0);
  return { x, W };
}

/* ── HELIX ─────────────────────────────────────────── */
export function HelixDesk() {
  const ref = useRef<HTMLDivElement>(null);
  const premRef = useRef<HTMLElement>(null);
  const cpRef = useRef<HTMLElement>(null);
  const meterRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const syms: [string, number, number][] = [["SPY", 590, 700], ["QQQ", 500, 640], ["NVDA", 120, 190], ["TSLA", 380, 520], ["META", 600, 760], ["AAPL", 230, 290], ["AMD", 140, 220], ["SPXW", 7100, 7500], ["MSFT", 420, 520], ["AVGO", 300, 420]];
    let t = new Date();
    t.setHours(14, 31, 0);
    let prem = 48.2;
    let calls = 62;
    const add = () => {
      t = new Date(t.getTime() + R(4, 40) * 1000);
      const [s, lo, hi] = pick(syms);
      const c = Math.random() < 0.58;
      const k = Math.round(R(lo, hi) / 5) * 5;
      const p = R(0.25, 4.6);
      const tg = pick(["sw", "sw", "bk", "dp"] as const);
      const r = document.createElement("div");
      r.className = "pd-hx-row";
      r.innerHTML = `<span style="color:rgba(255,255,255,.45)">${t.toTimeString().slice(0, 8)}</span><span class="pd-sym">${s}</span><span class="pd-cp ${c ? "pd-c" : "pd-p"}">${c ? "C" : "P"}</span><span>${k}</span><span style="display:flex;gap:5px;align-items:center"><span class="pd-tag pd-${tg}">${{ sw: "SWEEP", bk: "BLOCK", dp: "DARK" }[tg]}</span><span class="pd-bar" style="flex:1"><i style="width:${Math.min(100, (p / 4.6) * 100)}%"></i></span></span><span class="pd-prem" style="color:${p > 2 ? "#fff" : "rgba(255,255,255,.75)"}">$${p >= 1 ? p.toFixed(1) + "M" : Math.round(p * 1000) + "K"}</span>`;
      el.prepend(r);
      while (el.children.length > 7) el.lastChild?.remove();
    };
    const tick = () => {
      add();
      prem += R(0.2, 1.6);
      calls = Math.max(40, Math.min(75, calls + R(-2, 2)));
      if (premRef.current) premRef.current.textContent = `$${prem.toFixed(1)}M`;
      if (cpRef.current) cpRef.current.textContent = `${Math.round(calls)}% calls`;
      const m = meterRef.current;
      if (m) {
        (m.children[0] as HTMLElement).style.width = `${calls}%`;
        (m.children[1] as HTMLElement).style.width = `${100 - calls}%`;
      }
    };
    for (let i = 0; i < 7; i++) add();
    if (reduced()) return;
    return whileVisible(el, () => every(1300, tick));
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <div className="pd-hx-filters pd-mono"><span className="pd-on">$250K+</span><span className="pd-on">SWEEPS</span><span>BLOCKS</span><span>0DTE</span><span>DARK POOL</span></div>
        <div className="pd-hx-head pd-mono"><span>TIME</span><span>SYM</span><span>C/P</span><span>STRIKE</span><span>SIZE</span><span style={{ textAlign: "right" }}>PREM</span></div>
        <div className="pd-hx-rows pd-mono" ref={ref} style={{ height: 146, overflow: "hidden" }} />
      </div>
      <div className="pd-strip pd-mono">
        <span>CALL / PUT</span>
        <span className="pd-meter" ref={meterRef}><i style={{ width: "62%", background: "#34d399" }} /><i style={{ width: "38%", background: "#fb7185" }} /></span>
        <b ref={cpRef}>62% calls</b>
        <span className="pd-sp">SESSION PREM <b ref={premRef}>$48.2M</b></span>
      </div>
    </>
  );
}

/* ── THERMAL ───────────────────────────────────────── */
const EXPS = ["0D", "1D", "2D", "1W", "2W", "1M", "2M", "3M"];
const STRIKES = [7450, 7400, 7350, 7300, 7250, 7200, 7150, 7100, 7050];
export function ThermalDesk() {
  const gridRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  const lblRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const g = gridRef.current;
    if (!g) return;
    const cells = [...g.querySelectorAll<HTMLElement>(".pd-cell")];
    const col = (v: number) => {
      const a = Math.min(1, Math.abs(v) / 60);
      return v > 48 ? `rgba(250,204,21,${0.35 + a * 0.5})` : v > 0 ? `rgba(191,95,255,${0.12 + a * 0.6})` : `rgba(244,63,94,${0.12 + a * 0.55})`;
    };
    let ph = 0;
    const paint = () => {
      ph += 0.35;
      cells.forEach((d, i) => {
        const ri = Math.floor(i / 8);
        const c = i % 8;
        let v = Math.sin(ri * 0.9 + c * 0.6 + ph) * 30 + (ri === 1 ? 38 : 0) + (ri === 7 ? -34 : 0) - c * 2 + R(-6, 6);
        if (ri === 1 && c < 3) v = 55 + R(0, 8);
        d.style.background = col(v);
        d.textContent = (v > 0 ? "+" : "") + Math.round(v);
      });
    };
    paint();
    const spot = g.querySelector<HTMLElement>(".pd-spot-row");
    if (spot && lineRef.current && lblRef.current) {
      const y = spot.offsetTop + spot.offsetHeight / 2;
      lineRef.current.style.top = `${y}px`;
      lblRef.current.style.top = `${y}px`;
    }
    if (reduced()) return;
    return whileVisible(g, () => every(1600, paint));
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <div className="pd-th pd-mono" ref={gridRef}>
          <span />
          {EXPS.map((e) => <span key={e} className="pd-h">{e}</span>)}
          {STRIKES.map((s) => [
            <span key={`s${s}`} className={`pd-s${s === 7300 ? " pd-spot pd-spot-row" : ""}`}>{s}</span>,
            ...EXPS.map((e) => <span key={`${s}${e}`} className="pd-cell" />),
          ])}
        </div>
        <div className="pd-spotline" ref={lineRef} />
        <span className="pd-spotlbl pd-mono" ref={lblRef}>SPX 7,301</span>
      </div>
      <div className="pd-strip pd-mono">
        <span>CALL WALL <b>7,400</b></span><span>FLIP <b>7,309</b></span><span>PUT WALL <b>7,100</b></span>
        <span className="pd-sp pd-chip" style={{ color: "#fb7185", borderColor: "rgba(251,113,133,.35)" }}>SHORT γ</span>
      </div>
    </>
  );
}

/* ── LARGO ─────────────────────────────────────────── */
const CONVO: [string, string][] = [
  ["Where are dealers trapped on SPX?", '<span class="pd-k">Short gamma below 7,309.</span> Call wall <span class="pd-lv">7,400</span> caps upside, put wall <span class="pd-lv">7,100</span> is the floor. Moves can run, so size down. <span class="pd-k">Invalid</span> on a reclaim of <span class="pd-lv">7,310</span>.'],
  ["Is NVDA flow real or noise?", '<span class="pd-k">Real.</span> Heavy prints over 3 days, but the biggest are <span class="pd-lv">140P</span> and <span class="pd-lv">145P</span>. Call wall at <span class="pd-lv">170</span>. Bias leans <span class="pd-k">bearish</span> into the week.'],
  ["Give me today's market in 3 lines", '1. SPX <span class="pd-lv">7,301</span>, short gamma, expect wider ranges.<br>2. Flow is heavy in <span class="pd-lv">NVDA</span> and <span class="pd-lv">META</span> puts.<br>3. <span class="pd-k">CPI tomorrow</span>, expect a move of about <span class="pd-lv">±1.1%</span>.'],
];
export function LargoDesk() {
  const qRef = useRef<HTMLDivElement>(null);
  const aRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const q = qRef.current;
    const a = aRef.current;
    if (!q || !a) return;
    if (reduced()) {
      a.innerHTML = CONVO[0][1];
      return;
    }
    return whileVisible(a, () => {
      let alive = true;
      let timer = 0;
      let i = 0;
      const run = () => {
        if (!alive) return;
        const [qq, ans] = CONVO[i++ % CONVO.length];
        q.textContent = qq;
        const parts = ans.split(/(<[^>]+>)/);
        let out = "";
        let pi = 0;
        let ci = 0;
        a.innerHTML = '<span class="pd-caret"></span>';
        const tick = () => {
          if (!alive) return;
          if (pi >= parts.length) {
            a.innerHTML = out;
            timer = window.setTimeout(run, 3800);
            return;
          }
          const p = parts[pi];
          if (p.startsWith("<")) {
            out += p;
            pi++;
            tick();
            return;
          }
          out += p.slice(ci, ci + 3);
          ci += 3;
          if (ci >= p.length) {
            pi++;
            ci = 0;
          }
          a.innerHTML = out + '<span class="pd-caret"></span>';
          timer = window.setTimeout(tick, 22);
        };
        timer = window.setTimeout(tick, 500);
      };
      run();
      return () => {
        alive = false;
        window.clearTimeout(timer);
      };
    });
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <div className="pd-lg">
          <div className="pd-q" ref={qRef}>{CONVO[0][0]}</div>
          <div className="pd-a" ref={aRef} />
          <div className="pd-lg-in pd-mono">Ask the desk…<b>SEND</b></div>
        </div>
      </div>
      <div className="pd-strip pd-mono">
        <span>SOURCES</span><span className="pd-chip">Thermal</span><span className="pd-chip">Helix</span><span className="pd-chip">Vector</span>
        <span className="pd-sp">ANSWERS IN <b>SECONDS</b></span>
      </div>
    </>
  );
}

/* ── NIGHT HAWK ────────────────────────────────────── */
const PLAYS: [string, string, string, number][] = [
  ["A", "NVDA 145P", "0DTE · entry 2.10", 38],
  ["A", "SPX 7300P", "0DTE · entry 4.80", 61],
  ["B", "META 700C", "0DTE · entry 3.25", -12],
  ["A", "SPX 7310C", "0DTE · entry 1.40", 27],
  ["B", "TSLA 480C", "0DTE · entry 2.95", 14],
];
export function NightHawkDesk() {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const cv = cvRef.current;
    const list = listRef.current;
    if (!cv || !list) return;
    const x = cv.getContext("2d")!;
    const D = Math.min(window.devicePixelRatio || 1, 2);
    const W = 150;
    const H = 212;
    cv.width = W * D;
    cv.height = H * D;
    x.setTransform(D, 0, 0, D, 0, 0);
    const cx = W / 2 + 4;
    const cy = H / 2;
    const Rr = 62;
    const blips = Array.from({ length: 12 }, () => ({ a: R(0, 6.28), r: R(14, 58), life: 0 }));
    let ang = 0;
    const frame = () => {
      x.clearRect(0, 0, W, H);
      for (let i = 1; i <= 4; i++) {
        x.beginPath();
        x.arc(cx, cy, (Rr * i) / 4, 0, 7);
        x.strokeStyle = `rgba(255,107,43,${0.08 + i * 0.03})`;
        x.stroke();
      }
      x.strokeStyle = "rgba(255,107,43,.12)";
      x.beginPath();
      x.moveTo(cx - Rr, cy);
      x.lineTo(cx + Rr, cy);
      x.moveTo(cx, cy - Rr);
      x.lineTo(cx, cy + Rr);
      x.stroke();
      if (typeof x.createConicGradient === "function") {
        const g = x.createConicGradient(ang - 1.2, cx, cy);
        g.addColorStop(0, "rgba(255,107,43,0)");
        g.addColorStop(0.19, "rgba(255,107,43,.35)");
        g.addColorStop(0.191, "rgba(255,107,43,0)");
        x.fillStyle = g;
        x.beginPath();
        x.arc(cx, cy, Rr, 0, 7);
        x.fill();
      }
      x.strokeStyle = "rgba(255,170,120,.9)";
      x.lineWidth = 1.4;
      x.beginPath();
      x.moveTo(cx, cy);
      x.lineTo(cx + Math.cos(ang) * Rr, cy + Math.sin(ang) * Rr);
      x.stroke();
      x.lineWidth = 1;
      for (const b of blips) {
        let d = (ang - b.a) % 6.283;
        if (d < 0) d += 6.283;
        if (d < 0.06) b.life = 1;
        b.life *= 0.985;
        if (b.life > 0.02) {
          const px = cx + Math.cos(b.a) * b.r;
          const py = cy + Math.sin(b.a) * b.r;
          x.fillStyle = `rgba(255,180,130,${b.life})`;
          x.beginPath();
          x.arc(px, py, 2.2, 0, 7);
          x.fill();
          x.strokeStyle = `rgba(255,107,43,${b.life * 0.6})`;
          x.beginPath();
          x.arc(px, py, 2 + (1 - b.life) * 8, 0, 7);
          x.stroke();
        }
      }
      x.fillStyle = "rgba(255,255,255,.4)";
      x.font = "600 8px ui-monospace,monospace";
      x.textAlign = "center";
      x.fillText("SPX + MAG 7", cx, H - 14);
      ang += 0.03;
    };
    let k = 0;
    let live: [string, string, string, number][] = [];
    const draw = () => {
      list.innerHTML = live
        .map((p) => `<div class="pd-play"><span class="pd-gr pd-${p[0]}">${p[0]}</span><span class="pd-pl"><b>${p[1]}</b><span class="pd-mono">${p[2]}</span></span><span class="pd-pnl" style="color:${p[3] >= 0 ? "#4ade80" : "#fb7185"}">${p[3] >= 0 ? "+" : ""}${Math.round(p[3])}%</span></div>`)
        .join("");
    };
    const addp = () => {
      live.unshift([...PLAYS[k++ % PLAYS.length]] as [string, string, string, number]);
      live = live.slice(0, 3);
      draw();
    };
    for (let i = 0; i < 3; i++) addp();
    frame();
    if (reduced()) return;
    return whileVisible(cv, () => {
      const s1 = loop(frame);
      const s2 = every(1200, () => {
        live.forEach((p) => (p[3] += R(-4, 6)));
        draw();
      });
      const s3 = every(5200, addp);
      return () => {
        s1();
        s2();
        s3();
      };
    });
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <div className="pd-nh">
          <canvas ref={cvRef} />
          <div className="pd-nh-list">
            <div className="pd-nh-lab pd-mono"><span>TODAY&apos;S PLAYS</span><span>3 OPEN</span></div>
            <div ref={listRef} style={{ display: "flex", flexDirection: "column", gap: 6 }} />
          </div>
        </div>
      </div>
      <div className="pd-strip pd-mono">
        <span>GATES</span><span className="pd-chip">FLOW</span><span className="pd-chip">GAMMA</span><span className="pd-chip">CONFLUENCE</span>
        <span className="pd-sp">BOARD <b>A–B ONLY</b></span>
      </div>
    </>
  );
}

/* ── VECTOR ────────────────────────────────────────── */
const VTK: [string, string][] = [["TSLA", "FLIP"], ["NVDA", "MAGNET"], ["AMD", "SQUEEZE"], ["META", "FLIP"], ["PLTR", "MAGNET"], ["COIN", "SQUEEZE"]];
export function VectorDesk() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>(".pd-vr")].map((r) => ({ r, s: R(55, 95) }));
    const lay = () => {
      rows.forEach((o) => (o.s = Math.max(40, Math.min(99, o.s + R(-7, 7)))));
      [...rows]
        .sort((a, b) => b.s - a.s)
        .forEach((o, i) => {
          o.r.style.transform = `translateY(${i * 28}px)`;
          (o.r.querySelector(".pd-rk") as HTMLElement).textContent = String(i + 1);
          (o.r.querySelector(".pd-sc") as HTMLElement).textContent = String(Math.round(o.s));
          (o.r.querySelector(".pd-bar i") as HTMLElement).style.width = `${o.s}%`;
        });
    };
    lay();
    if (reduced()) return;
    return whileVisible(el, () => every(1800, lay));
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <div className="pd-vc">
          <div className="pd-vc-lab pd-mono"><span>MOST EXPLOSIVE</span><span>SCORE</span></div>
          <div ref={ref} style={{ position: "relative", height: 170 }}>
            {VTK.map(([t, g]) => (
              <div key={t} className="pd-vr pd-mono" style={{ position: "absolute", left: 0, right: 0 }}>
                <span className="pd-rk" /><span className="pd-tk">{t}</span><span className="pd-bar"><i /></span><span className="pd-sc" /><span className="pd-tg">{g}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="pd-strip pd-mono">
        <span>PRESET</span>
        <span className="pd-chip" style={{ color: "#c4b5fd", borderColor: "rgba(124,92,255,.45)" }}>MOST EXPLOSIVE</span>
        <span className="pd-chip">MOST PINNED</span>
        <span className="pd-sp">TICKERS <b>ALL</b></span>
      </div>
    </>
  );
}

/* ── MERIDIAN ──────────────────────────────────────── */
const EVENTS: [string, string, number][] = [["OPEX", "#a3e635", -1], ["CPI", "#38bdf8", 1], ["NVDA", "#fbbf24", -1], ["FOMC", "#f472b6", 1], ["FDA", "#a78bfa", -1], ["JOBS", "#fb923c", 1], ["TSLA", "#fbbf24", -1], ["PPI", "#38bdf8", 1]];
export function MeridianDesk() {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const cdRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const { x, W } = setupCanvas(cv, 212);
    let off = 0;
    const frame = () => {
      x.clearRect(0, 0, W, 212);
      const y = 128;
      const g = x.createLinearGradient(0, 0, W, 0);
      g.addColorStop(0, "rgba(56,189,248,0)");
      g.addColorStop(0.5, "rgba(56,189,248,.5)");
      g.addColorStop(1, "rgba(56,189,248,0)");
      x.strokeStyle = g;
      x.setLineDash([3, 5]);
      x.beginPath();
      x.moveTo(0, y);
      x.lineTo(W, y);
      x.stroke();
      x.setLineDash([]);
      x.fillStyle = "rgba(56,189,248,.08)";
      x.fillRect(W * 0.34, 40, 2, 150);
      x.fillStyle = "rgba(125,211,252,.7)";
      x.font = "600 8px ui-monospace,monospace";
      x.textAlign = "center";
      x.fillText("NOW", W * 0.34 + 1, 34);
      const sp = 82;
      const t = performance.now() / 1000;
      EVENTS.forEach(([name, color, side], i) => {
        const span = EVENTS.length * sp;
        const px = ((((i * sp - off) % span) + span) % span) - 20;
        const pu = (Math.sin(t * 2.4 + i) + 1) / 2;
        x.fillStyle = color;
        x.globalAlpha = 0.25 * (1 - pu);
        x.beginPath();
        x.arc(px, y, 6 + pu * 10, 0, 7);
        x.fill();
        x.globalAlpha = 1;
        x.beginPath();
        x.arc(px, y, 5, 0, 7);
        x.fill();
        const ly = y + side * 38;
        x.strokeStyle = color;
        x.globalAlpha = 0.45;
        x.beginPath();
        x.moveTo(px, y + side * 7);
        x.lineTo(px, ly - side * 9);
        x.stroke();
        x.globalAlpha = 1;
        x.font = "700 9px ui-monospace,monospace";
        const w = x.measureText(name).width + 14;
        x.fillStyle = "rgba(5,10,16,.95)";
        x.beginPath();
        if (typeof x.roundRect === "function") x.roundRect(px - w / 2, ly - 9, w, 18, 5);
        else x.rect(px - w / 2, ly - 9, w, 18);
        x.fill();
        x.stroke();
        x.fillStyle = color;
        x.fillText(name, px, ly + 3);
      });
      off += 0.25;
    };
    frame();
    let s = 12 * 3600 + 4 * 60 + 31;
    const countdown = () => {
      s = s > 0 ? s - 1 : 12 * 3600;
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const ss = s % 60;
      if (cdRef.current) cdRef.current.textContent = `0d ${String(h).padStart(2, "0")}h ${String(m).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`;
    };
    if (reduced()) return;
    return whileVisible(cv, () => {
      const a = loop(frame);
      const b = every(1000, countdown);
      return () => {
        a();
        b();
      };
    });
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <canvas ref={cvRef} />
        <div className="pd-cd"><small className="pd-mono">NEXT · CPI</small><b ref={cdRef}>0d 12h 04m 31s</b></div>
      </div>
      <div className="pd-strip pd-mono">
        <span>NEXT</span><b>CPI</b><span>EXPECTED MOVE <b>±1.1%</b></span>
        <span className="pd-sp">THIS WEEK <b>8 EVENTS</b></span>
      </div>
    </>
  );
}

/* ── NETWORK ───────────────────────────────────────── */
type V3 = [number, number, number];
export function NetworkDesk() {
  const cvRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = cvRef.current;
    if (!cv) return;
    const { x, W } = setupCanvas(cv, 212);
    const R0 = 92;
    const cx = W / 2;
    const cy = 112;
    const pts: V3[] = [];
    for (let i = 0; i < 900; i++) {
      const y = 1 - (2 * (i + 0.5)) / 900;
      const r = Math.sqrt(1 - y * y);
      const th = i * 2.39996;
      pts.push([Math.cos(th) * r, y, Math.sin(th) * r]);
    }
    const cities: V3[] = Array.from({ length: 9 }, () => {
      const la = (R(-50, 60) * Math.PI) / 180;
      const lo = (R(0, 360) * Math.PI) / 180;
      return [Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo)];
    });
    const arcs: { a: V3; b: V3; t: number }[] = [];
    const spawn = () => {
      const a = pick(cities);
      const b = pick(cities);
      if (a !== b) arcs.push({ a, b, t: 0 });
    };
    for (let i = 0; i < 5; i++) spawn();
    let rot = 0;
    const pr = (v: V3): V3 => {
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const X = v[0] * c - v[2] * s;
      const Z = v[0] * s + v[2] * c;
      const Y = v[1];
      return [cx + X * R0, cy - (Y * 0.93 - Z * 0.37) * R0, Y * 0.37 + Z * 0.93];
    };
    const sl = (a: V3, b: V3, t: number): V3 => {
      const d = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
      if (d < 1e-3) return a;
      const s1 = Math.sin((1 - t) * d) / Math.sin(d);
      const s2 = Math.sin(t * d) / Math.sin(d);
      const h = 1 + Math.sin(Math.PI * t) * 0.18;
      return [(a[0] * s1 + b[0] * s2) * h, (a[1] * s1 + b[1] * s2) * h, (a[2] * s1 + b[2] * s2) * h];
    };
    const frame = () => {
      x.clearRect(0, 0, W, 212);
      let g = x.createRadialGradient(cx, cy, R0 * 0.8, cx, cy, R0 * 1.35);
      g.addColorStop(0, "rgba(47,213,140,.2)");
      g.addColorStop(1, "rgba(47,213,140,0)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, R0 * 1.35, 0, 7);
      x.fill();
      g = x.createRadialGradient(cx - 30, cy - 35, 10, cx, cy, R0);
      g.addColorStop(0, "rgba(20,70,45,.6)");
      g.addColorStop(1, "rgba(2,10,6,.95)");
      x.fillStyle = g;
      x.beginPath();
      x.arc(cx, cy, R0, 0, 7);
      x.fill();
      for (const v of pts) {
        const p = pr(v);
        if (p[2] < 0) continue;
        x.fillStyle = `rgba(150,245,200,${0.15 + p[2] * 0.6})`;
        x.fillRect(p[0], p[1], 1.3, 1.3);
      }
      x.strokeStyle = "rgba(120,240,185,.45)";
      x.beginPath();
      x.arc(cx, cy, R0, 0, 7);
      x.stroke();
      for (let i = arcs.length - 1; i >= 0; i--) {
        const A = arcs[i];
        A.t += 0.008;
        if (A.t > 1.3) {
          arcs.splice(i, 1);
          spawn();
          continue;
        }
        const n = 30;
        const hi = Math.floor(Math.min(1, A.t) * n);
        x.lineWidth = 1.3;
        for (let k = 1; k <= hi; k++) {
          const p0 = pr(sl(A.a, A.b, (k - 1) / n));
          const p1 = pr(sl(A.a, A.b, k / n));
          if (p0[2] < -0.1) continue;
          x.strokeStyle = `rgba(47,213,140,${0.8 * Math.max(0.15, 1 - ((hi - k) / n) * 1.5) * (A.t > 1 ? 1 - (A.t - 1) / 0.3 : 1)})`;
          x.beginPath();
          x.moveTo(p0[0], p0[1]);
          x.lineTo(p1[0], p1[1]);
          x.stroke();
        }
        x.lineWidth = 1;
        if (A.t < 1) {
          const p = pr(sl(A.a, A.b, A.t));
          if (p[2] > -0.1) {
            x.fillStyle = "#e6fff3";
            x.beginPath();
            x.arc(p[0], p[1], 2.2, 0, 7);
            x.fill();
          }
        }
      }
      for (const c of cities) {
        const p = pr(c);
        if (p[2] < 0) continue;
        x.fillStyle = "#e6fff3";
        x.beginPath();
        x.arc(p[0], p[1], 2, 0, 7);
        x.fill();
      }
      rot += 0.004;
    };
    frame();
    if (reduced()) return;
    return whileVisible(cv, () => loop(frame));
  }, []);
  return (
    <>
      <div className="pd-view">
        <div className="pd-scanl" />
        <canvas ref={cvRef} />
        <div className="pd-nw-q pd-mono"><span style={{ color: "#2fd58c" }}>/</span>Who&apos;s the hottest trader this week?<b>ASK</b></div>
      </div>
      <div className="pd-strip pd-mono">
        <span>INDEXED <b>215K+</b></span><span>CHANNELS <b>37</b></span>
        <span className="pd-sp">SCREENSHOTS <b>READ</b></span>
      </div>
    </>
  );
}
