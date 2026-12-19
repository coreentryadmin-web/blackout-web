"use client";

import { useEffect, useId, useRef } from "react";

/**
 * Homepage Meridian card visual: catalyst events (earnings, CPI, FOMC, OpEx, FDA, jobs) slide along
 * a timeline past a NOW cursor; the next event pulses and the header counts down to it.
 * Illustrative schedule, not live data. Animation runs only while on screen and is static under
 * prefers-reduced-motion. Positions are written straight to the DOM each frame (no React renders).
 */
type EventType = "EARN" | "CPI" | "FOMC" | "OPEX" | "FDA" | "NFP";

const TYPES: Record<EventType, { c: string; n: string }> = {
  EARN: { c: "#fbbf24", n: "EARNINGS" },
  CPI: { c: "#f472b6", n: "CPI" },
  FOMC: { c: "#38bdf8", n: "FOMC" },
  OPEX: { c: "#a3e635", n: "OPEX" },
  FDA: { c: "#a78bfa", n: "FDA" },
  NFP: { c: "#fb923c", n: "JOBS" },
};

const SCHEDULE: [EventType, number, string][] = [
  ["EARN", 0.6, "NVDA"], ["CPI", 2.2, ""], ["EARN", 3.4, "AAPL"], ["FDA", 4.7, "PDUFA"], ["FOMC", 6.1, ""],
  ["EARN", 7.3, "MSFT"], ["OPEX", 8.6, ""], ["NFP", 10.0, ""], ["EARN", 11.2, "TSLA"], ["FDA", 12.4, "AdCom"],
  ["OPEX", 13.4, "VIX"],
];

const LOOP = 14;
const PX_PER_DAY = 78;
const NOW_X = 190;
const RAIL_Y = 200;
const SPEED = 0.45; // days per second
const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
const MONO = "ui-monospace, SFMono-Regular, Menlo, monospace";

const EVENTS = [0, 1].flatMap((copy) =>
  SCHEDULE.map(([type, day, sub], i) => ({ key: `${copy}-${i}`, type, sub, day: day + copy * LOOP, up: i % 2 === 0 }))
);
const TICKS = Array.from({ length: LOOP * 2 }, (_, d) => d);
const LEGEND: EventType[] = ["EARN", "CPI", "FOMC", "OPEX", "FDA"];

const relDay = (day: number, now: number) => {
  let rel = day - now;
  if (rel < -3) rel += LOOP * 2;
  return rel;
};

export function MeridianTimeline() {
  const uid = useId().replace(/:/g, "");
  const svgRef = useRef<SVGSVGElement>(null);
  const evRefs = useRef<(SVGGElement | null)[]>([]);
  const haloRefs = useRef<(SVGCircleElement | null)[]>([]);
  const tickRefs = useRef<(SVGGElement | null)[]>([]);
  const nextLblRef = useRef<SVGTextElement>(null);
  const nextCdRef = useRef<SVGTextElement>(null);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let raf = 0;
    let visible = false;
    let elapsed = 0;
    let last: number | null = null;

    const draw = (now: number, ts: number) => {
      let next: { i: number; rel: number } | null = null;
      EVENTS.forEach((e, i) => {
        const rel = relDay(e.day, now);
        const x = NOW_X + rel * PX_PER_DAY;
        const g = evRefs.current[i];
        if (g) {
          g.setAttribute("transform", `translate(${x.toFixed(1)} 0)`);
          g.setAttribute("opacity", String(x < -40 || x > 580 ? 0 : rel < 0 ? Math.max(0.25, 1 + rel / 3) : 1));
        }
        const h = haloRefs.current[i];
        if (h) {
          h.setAttribute("r", "9");
          h.setAttribute("opacity", "0.18");
        }
        if (rel >= 0 && (!next || rel < next.rel)) next = { i, rel };
      });
      TICKS.forEach((d, i) => {
        tickRefs.current[i]?.setAttribute("transform", `translate(${(NOW_X + relDay(d, now) * PX_PER_DAY).toFixed(1)} 0)`);
      });
      const n = next as { i: number; rel: number } | null;
      if (n) {
        const e = EVENTS[n.i];
        const p = (Math.sin(ts / 260) + 1) / 2;
        const h = haloRefs.current[n.i];
        if (h) {
          h.setAttribute("r", (10 + p * 8).toFixed(1));
          h.setAttribute("opacity", (0.35 - p * 0.2).toFixed(2));
        }
        const hrs = n.rel * 24;
        const name = e.type === "EARN" ? `${e.sub} EARNINGS` : TYPES[e.type].n;
        if (nextLblRef.current) {
          nextLblRef.current.textContent = `NEXT · ${name}`;
          nextLblRef.current.setAttribute("fill", TYPES[e.type].c);
        }
        if (nextCdRef.current) {
          nextCdRef.current.textContent = `${Math.floor(hrs / 24)}d ${String(Math.floor(hrs % 24)).padStart(2, "0")}h`;
        }
      }
    };

    const frame = (ts: number) => {
      if (last !== null) elapsed += (ts - last) / 1000;
      last = ts;
      draw((elapsed * SPEED) % LOOP, ts);
      raf = visible ? requestAnimationFrame(frame) : 0;
    };

    draw(0, 0);
    if (reduced) return;

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible && !raf) {
        last = null;
        raf = requestAnimationFrame(frame);
      }
    });
    io.observe(svg);
    return () => {
      io.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const rail = `mt-rail-${uid}`, nowg = `mt-now-${uid}`, glow = `mt-glow-${uid}`, soft = `mt-soft-${uid}`, grid = `mt-grid-${uid}`;

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 540 338"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Meridian catalyst timeline: earnings, CPI, FOMC, OpEx and FDA events counting down"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", background: "radial-gradient(ellipse at 50% 40%, rgba(56,189,248,.12), transparent 65%), #04070b" }}
    >
      <defs>
        <linearGradient id={rail} x1="0" x2="1">
          <stop offset="0" stopColor="#38bdf8" stopOpacity="0" />
          <stop offset=".15" stopColor="#38bdf8" stopOpacity=".55" />
          <stop offset=".85" stopColor="#38bdf8" stopOpacity=".55" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={nowg} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e0f6ff" stopOpacity="0" />
          <stop offset=".5" stopColor="#e0f6ff" />
          <stop offset="1" stopColor="#e0f6ff" stopOpacity="0" />
        </linearGradient>
        <filter id={glow} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id={soft}>
          <feGaussianBlur stdDeviation="8" />
        </filter>
        <pattern id={grid} width="27" height="27" patternUnits="userSpaceOnUse">
          <path d="M27 0H0V27" fill="none" stroke="#38bdf8" strokeOpacity=".05" />
        </pattern>
      </defs>
      <rect width="540" height="338" fill={`url(#${grid})`} />
      <text x="24" y="34" fontFamily={MONO} fontSize="9" letterSpacing="2.2" fill="#5b8aa3">CATALYST TIMELINE</text>
      <text ref={nextLblRef} x="516" y="34" textAnchor="end" fontFamily={MONO} fontSize="9" letterSpacing="2" fill="#7fd3f7">NEXT ·</text>
      <text ref={nextCdRef} x="516" y="62" textAnchor="end" fontFamily={MONO} fontSize="26" fontWeight="700" fill="#fff" filter={`url(#${glow})`}>—</text>
      <line x1="0" y1={RAIL_Y} x2="540" y2={RAIL_Y} stroke={`url(#${rail})`} strokeWidth="1.5" />
      <g>
        {TICKS.map((d, i) => (
          <g key={d} ref={(n) => { tickRefs.current[i] = n; }}>
            <line x1="0" y1={RAIL_Y - 4} x2="0" y2={RAIL_Y + 4} stroke="#38bdf8" strokeOpacity=".3" />
            <text x="0" y={RAIL_Y + 22} textAnchor="middle" fontFamily={MONO} fontSize="7" letterSpacing="1.2" fill="#35505f">{DAYS[d % 7]}</text>
          </g>
        ))}
      </g>
      <g>
        {EVENTS.map((e, i) => {
          const t = TYPES[e.type];
          const y = e.up;
          return (
            <g key={e.key} ref={(n) => { evRefs.current[i] = n; }}>
              <line x1="0" y1={RAIL_Y} x2="0" y2={y ? RAIL_Y - 46 : RAIL_Y + 46} stroke={t.c} strokeOpacity=".35" />
              <circle ref={(n) => { haloRefs.current[i] = n; }} cx="0" cy={RAIL_Y} r="9" fill={t.c} opacity=".18" />
              <rect x="-27" y={y ? RAIL_Y - 66 : RAIL_Y + 46} width="54" height="18" rx="4" fill="#06131c" stroke={t.c} strokeOpacity=".55" />
              <text x="0" y={y ? RAIL_Y - 53.5 : RAIL_Y + 58.5} textAnchor="middle" fontFamily={MONO} fontSize="8.5" fontWeight="700" letterSpacing="1.2" fill={t.c}>
                {e.type === "EARN" ? e.sub : t.n}
              </text>
              <text x="0" y={y ? RAIL_Y - 72 : RAIL_Y + 76} textAnchor="middle" fontFamily={MONO} fontSize="7" letterSpacing="1.4" fill="#6c7b88">
                {e.type === "EARN" ? "EARNINGS" : e.sub}
              </text>
              <circle cx="0" cy={RAIL_Y} r="4.2" fill={t.c} filter={`url(#${glow})`} />
            </g>
          );
        })}
      </g>
      <g transform={`translate(${NOW_X} 0)`}>
        <rect x="-20" y="80" width="40" height="200" fill="#38bdf8" opacity=".08" filter={`url(#${soft})`} />
        <line x1="0" y1="82" x2="0" y2="292" stroke={`url(#${nowg})`} strokeWidth="1.2" />
        <rect x="-19" y="292" width="38" height="16" rx="3" fill="#0b2231" stroke="#38bdf8" strokeOpacity=".6" />
        <text x="0" y="303.5" textAnchor="middle" fontFamily={MONO} fontSize="8.5" fontWeight="700" letterSpacing="1.5" fill="#bfeaff">NOW</text>
      </g>
      <g fontFamily={MONO} fontSize="8" letterSpacing="1.4">
        {LEGEND.map((k, i) => (
          <g key={k} transform={`translate(${24 + i * 58} 0)`}>
            <circle cx="3" cy="322" r="2.6" fill={TYPES[k].c} />
            <text x="10" y="325" fill="#6c7b88">{k}</text>
          </g>
        ))}
      </g>
    </svg>
  );
}
