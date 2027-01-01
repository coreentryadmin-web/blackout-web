"use client";

import { useEffect, useRef, useState } from "react";
import { createTerrain, type Summit, type Vec3 } from "@/features/nighthawk/components/command/flow-terrain-gl";
import { MagRadar } from "@/features/nighthawk/components/command/MagRadar";
import type { RadarSignal, RadarTicker } from "@/lib/nighthawk/radar-build";

const TAU = Math.PI * 2;
const PLACE = 0.69;
const HAWK: Vec3 = [1, 0.36, 0.13];
const TINT: Record<RadarTicker["bias"], Vec3> = { bull: [0.1, 0.86, 0.47], bear: [1, 0.2, 0.24], neutral: [0.45, 0.6, 0.9] };

const perHour = (n: number) => (n >= 1e6 ? `$${Math.round(n / 1e6)}M/hr` : `$${Math.max(1, Math.round(n / 1e3))}K/hr`);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

type Peak = Summit & { name: string };

/**
 * The Mag 7 + SPX as a mountain range the whole page sits in. A mountain's height is how fast
 * options money is hitting that name, its color which way the money leans, and the sweep climbs
 * over whatever it crosses. The picture fills its parent; `slot` is the clear space between the
 * panels, where the dial is centered. Click a name to fly to it.
 */
export function FlowTerrain({
  tickers,
  live,
  latest,
  focus,
  onFocus,
}: {
  tickers: RadarTicker[];
  live: Set<string>;
  latest: RadarSignal | null;
  focus: string | null;
  onFocus: (ticker: string | null) => void;
}) {
  const cvRef = useRef<HTMLCanvasElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const tags = useRef(new Map<string, HTMLButtonElement>());
  const [flat, setFlat] = useState(false);
  const st = useRef({ peaks: [] as Peak[], want: [] as number[], waves: [] as { i: number; k: number }[], focus: null as string | null, lastSig: "", poke: () => {} });

  useEffect(() => {
    const s = st.current;
    s.want = tickers.map((t) => (t.prints === 0 ? 0.03 : 0.09 + t.heat * 0.8));
    s.peaks = tickers.map((t, i) => {
      const had = s.peaks.find((p) => p.name === t.ticker);
      const a = -Math.PI / 2 + ((i + 0.5) * TAU) / Math.max(1, tickers.length);
      const on = live.has(t.ticker);
      return { name: t.ticker, x: Math.cos(a) * PLACE, z: Math.sin(a) * PLACE, h: had?.h ?? 0.01, lit: had?.lit ?? 0, color: on ? HAWK : TINT[t.bias], live: on };
    });
    s.poke();
  }, [tickers, live]);

  useEffect(() => {
    st.current.focus = focus;
    st.current.poke();
  }, [focus]);

  useEffect(() => {
    if (!latest) return;
    const s = st.current;
    const k = `${latest.at}${latest.ticker}${latest.strike}`;
    if (s.lastSig && s.lastSig !== k && s.waves.length < 4) {
      const i = s.peaks.findIndex((p) => p.name === latest.ticker);
      if (i >= 0) s.waves.push({ i, k: 0 });
    }
    s.lastSig = k;
  }, [latest]);

  useEffect(() => {
    const cv = cvRef.current;
    const slot = slotRef.current;
    const box = cv?.parentElement;
    if (!cv || !slot || !box || flat) return;
    const gl = createTerrain(cv);
    if (!gl) {
      setFlat(true);
      return;
    }
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const s = st.current;
    let W = 0;
    let H = 0;
    let scale = 1;
    let sl = { x: 0, y: 0, w: 1, h: 1 };
    const fit = () => {
      const r = slot.getBoundingClientRect();
      // The picture runs from the top of the page to just under the dial.
      box.style.height = `${Math.round(r.bottom - box.getBoundingClientRect().top + 60)}px`;
      const b = box.getBoundingClientRect();
      W = b.width;
      H = b.height;
      // Room on top for the tallest name's label, and below for the key.
      sl = { x: r.left - b.left, y: r.top - b.top + 66, w: r.width, h: Math.max(1, r.height - 96) };
      // Sharp on a phone or laptop, and never more pixels than a big monitor can move smoothly.
      const D = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_500_000 / Math.max(1, W * H))) * scale;
      if (W > 1 && H > 1) gl.size(Math.round(W * D), Math.round(H * D));
    };

    let yaw = 0.35;
    let pitch = 0.5;
    let dist = 3.9;
    let tx = 0;
    let ty = 0.08;
    let tz = 0;
    let aimX = 0;
    let aimY = 0;
    let spun = 0;
    let aside = 0;
    let sweep = 0;
    let time = 0;
    let before = 0;
    let slow = 0;
    let drawn = 0;

    const frame = (now: number) => {
      const dt = before ? Math.min(0.05, (now - before) / 1000) : 0.016;
      before = now;
      time += still ? 0 : dt;
      const glide = (rate: number) => (still ? 1 : 1 - Math.exp(-dt * rate));
      s.peaks.forEach((p, i) => {
        p.h += ((s.want[i] ?? 0) - p.h) * glide(1.7);
        const gap = (((sweep - Math.atan2(p.z, p.x)) % TAU) + TAU) % TAU;
        if (gap < 0.05) p.lit = 1;
        p.lit *= Math.exp(-dt * 1.1);
      });
      for (const w of s.waves) w.k += dt * 0.5;
      s.waves = s.waves.filter((w) => w.k < 1);

      const on = s.peaks.find((p) => p.name === s.focus);
      const go = glide(2.2);
      yaw += (spun + aimX * 0.16 + (still ? 0 : Math.sin(time * 0.13) * 0.16) - yaw) * go;
      pitch += ((on ? 0.36 : 0.5) + aimY * 0.07 - pitch) * go;
      // Back far enough for the whole dial, its tallest name and that name's label.
      const roomy = sl.w / sl.h;
      dist += ((on ? 1.75 : Math.max(2.5, 3.1 / roomy)) - dist) * go;
      tx += ((on ? on.x : 0) - tx) * go;
      ty += ((on ? on.h * 0.55 : 0.16) - ty) * go;
      tz += ((on ? on.z : 0) - tz) * go;
      // The card sits on the left, so the mountain it talks about moves to the right of it.
      aside += ((on && sl.w > 700 ? 180 : 0) - aside) * go;
      if (W < 2 || H < 2) return;
      gl.draw({
        summits: s.peaks,
        waves: s.waves.map((w) => [s.peaks[w.i]?.x ?? 0, s.peaks[w.i]?.z ?? 0, w.k * 0.9, 1 - w.k]),
        sweep,
        time,
        yaw,
        pitch,
        dist,
        target: [tx, ty, tz],
        shift: [((sl.x + sl.w / 2 + aside) / W) * 2 - 1, 1 - ((sl.y + sl.h * 0.535) / H) * 2],
        lens: (2.35 * sl.h) / H,
      });
      if (!still) sweep = (sweep + dt * 0.62) % TAU;

      // Names ride on their summits. Farther ones give way upward when two would touch.
      const put: { l: number; r: number; t: number; b: number }[] = [];
      const order = s.peaks
        .map((p) => ({ p, at: gl.place(p.x, p.h + 0.02, p.z), el: tags.current.get(p.name) }))
        .sort((a, b) => b.at[1] - a.at[1]);
      for (const { at, el } of order) {
        if (!el) continue;
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const px = Math.round(at[0] * W);
        const py = Math.round(at[1] * H);
        const l = Math.round(clamp(px - w / 2, sl.x + 2, Math.max(sl.x + 2, sl.x + sl.w - w - 2)));
        let b = py - 20;
        for (const k of put) if (l < k.r + 6 && l + w > k.l - 6 && b > k.t - 4 && b - h < k.b + 4) b = k.t - 5;
        put.push({ l, r: l + w, t: b - h, b });
        const seen = (aside > 90 ? l > sl.x + 412 : px > sl.x - 20) && px < sl.x + sl.w + 20 && b - h > sl.y - 70 && py < H;
        el.style.transform = `translate3d(${l}px,${b - h}px,0)`;
        el.style.opacity = seen ? "1" : "0";
        el.style.pointerEvents = seen ? "" : "none";
        el.style.setProperty("--stem", `${Math.max(0, py - b)}px`);
        el.style.setProperty("--stem-x", `${px - l}px`);
      }
    };

    let raf = 0;
    let visible = true;
    const loop = (now: number) => {
      const took = before ? now - before : 16;
      frame(now);
      // A slower computer gets fewer pixels, not a choppy picture.
      if (took < 250) slow = slow * 0.95 + took * 0.05;
      if (++drawn > 90 && slow > 24 && scale > 0.5) {
        scale -= 0.17;
        drawn = 0;
        fit();
      }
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
    ro.observe(box);
    ro.observe(slot);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (still) return;
      if (visible && !raf) {
        before = 0;
        raf = requestAnimationFrame(loop);
      }
    });
    io.observe(cv);
    if (still) s.poke();

    // The mouse leans the view; holding and dragging turns it.
    let from: { x: number; spun: number } | null = null;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || still) return;
      const r = slot.getBoundingClientRect();
      aimX = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      aimY = clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      if (from) spun = from.spun - (e.clientX - from.x) * 0.004;
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button === 0) from = { x: e.clientX, spun };
    };
    const up = () => {
      from = null;
    };
    const lost = (e: Event) => {
      e.preventDefault();
      setFlat(true);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    slot.addEventListener("pointerdown", down);
    cv.addEventListener("webglcontextlost", lost);
    return () => {
      visible = false;
      cancelAnimationFrame(raf);
      s.poke = () => {};
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      slot.removeEventListener("pointerdown", down);
      cv.removeEventListener("webglcontextlost", lost);
      gl.dispose();
    };
  }, [flat]);

  return (
    <>
      {flat ? null : (
        <div className="nhc-sky">
          <canvas ref={cvRef} aria-hidden="true" />
          {tickers.map((t) => (
            <button
              key={t.ticker}
              ref={(el) => {
                if (el) tags.current.set(t.ticker, el);
                else tags.current.delete(t.ticker);
              }}
              type="button"
              className={`nhc-tag${live.has(t.ticker) ? " nhc-tag-live" : ""}${focus && focus !== t.ticker ? " nhc-tag-dim" : ""}`}
              aria-pressed={focus === t.ticker}
              onClick={() => onFocus(focus === t.ticker ? null : t.ticker)}
            >
              <b>{t.ticker}</b>
              {t.change_pct == null ? null : <span className={t.change_pct >= 0 ? "nhc-up" : "nhc-dn"}>{`${t.change_pct >= 0 ? "+" : ""}${t.change_pct.toFixed(2)}%`}</span>}
              <small>{live.has(t.ticker) ? "Play live" : t.pace > 0 ? perHour(t.pace) : "Quiet"}</small>
            </button>
          ))}
        </div>
      )}
      <div ref={slotRef} className="nhc-slot">
        {flat ? <MagRadar tickers={tickers} live={live} latest={latest} /> : null}
      </div>
    </>
  );
}
