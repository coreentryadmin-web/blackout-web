"use client";

import Link from "next/link";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./product-deck.css";
import { HelixDesk, LargoDesk, MeridianDesk, NetworkDesk, NightHawkDesk, ThermalDesk, VectorDesk } from "./MiniDesks";

export type DeckProduct = { id: string; label: string; accent: string; href: string; learnHref?: string };

type Copy = {
  cat: string;
  aud: string;
  win: string;
  status?: string;
  headline: string;
  desc: string;
  feats: { icon: ReactNode; t: string; d: string }[];
  specs: [string, string][];
  desk: ReactNode;
};

const I = {
  bolt: <path d="M13 2L4 14h7l-1 8 9-12h-7z" />,
  chart: (
    <>
      <path d="M3 3v18h18" />
      <path d="M7 15l4-4 3 3 5-6" />
    </>
  ),
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  cross: <path d="M3 12h18M12 3v18" />,
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  refresh: (
    <>
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
      <path d="M21 3v5h-5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  star: <path d="M12 2l3 7h7l-5.5 4.5 2 7.5L12 17l-6.5 4 2-7.5L2 9h7z" />,
  lines: <path d="M4 6h16M4 12h16M4 18h10" />,
  radar: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 12l6-6" />
      <circle cx="12" cy="12" r="2" />
    </>
  ),
  check: (
    <>
      <path d="M9 11l3 3L22 4" />
      <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
    </>
  ),
  moon: <path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z" />,
  target: (
    <>
      <path d="M12 2v20M2 12h20" />
      <circle cx="12" cy="12" r="4" />
    </>
  ),
  bell: (
    <>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </>
  ),
  cal: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 10h18" />
    </>
  ),
  dollar: <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />,
  trophy: (
    <>
      <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" />
      <path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="9" cy="11" r="2" />
      <path d="M21 17l-5-5-9 7" />
    </>
  ),
  tick: <path d="M9 11l3 3L22 4" />,
};

const COPY: Record<string, Copy> = {
  helix: {
    cat: "Options flow", aud: "Flow traders", win: "helix · flow tape",
    headline: "See the big money the second it hits.",
    desc: "Every large options trade on one live tape, with the sweeps, blocks and dark-pool prints that move price.",
    feats: [
      { icon: I.bolt, t: "Sweeps and blocks, live", d: "Aggressive orders flagged the moment they print." },
      { icon: I.chart, t: "Dark pool on the same tape", d: "Big hidden stock prints next to the options flow." },
      { icon: I.filter, t: "Filter out the noise", d: "By premium, expiry, ticker or side." },
    ],
    specs: [["Feed", "Real-time"], ["Covers", "All US options"], ["Feeds", "Night Hawk"]],
    desk: <HelixDesk />,
  },
  thermal: {
    cat: "Dealer gamma", aud: "Gamma readers", win: "thermal · gamma matrix",
    headline: "See exactly where dealers are pinned.",
    desc: "A live heat map of dealer gamma by strike and expiry, so you know where price will stick and where it can run.",
    feats: [
      { icon: I.cross, t: "Walls, flip and magnets", d: "Call wall, put wall and the gamma flip at a glance." },
      { icon: I.grid, t: "Any ticker, every expiry", d: "SPX, QQQ, single stocks, side by side." },
      { icon: I.refresh, t: "Watch it shift", d: "See positioning change through the session." },
    ],
    specs: [["Views", "GEX · VEX · DEX"], ["Tickers", "Any"], ["Refresh", "Live"]],
    desk: <ThermalDesk />,
  },
  largo: {
    cat: "Desk AI", aud: "Every trader", win: "largo · desk ai", status: "ONLINE",
    headline: "Ask the desk anything. Get a real answer.",
    desc: "Ask in plain English. Largo pulls live data from every desk and gives you levels, bias, and what would prove it wrong.",
    feats: [
      { icon: I.clock, t: "Live data on every answer", d: "Never stale, never guessed." },
      { icon: I.star, t: "Levels, not fluff", d: "Clear entries, targets and invalidation." },
      { icon: I.lines, t: "Every desk in one chat", d: "Flow, gamma, scanners and catalysts." },
    ],
    specs: [["Sources", "All desks"], ["Answers", "Seconds"], ["Style", "Levels-first"]],
    desk: <LargoDesk />,
  },
  hawk: {
    cat: "0DTE scanner", aud: "Day traders", win: "night hawk · 0dte radar", status: "SCANNING",
    headline: "0DTE plays, found for you all day.",
    desc: "Watches SPX and the Mag 7 on one live radar and only surfaces a play when flow, gamma and price agree.",
    feats: [
      { icon: I.radar, t: "SPX + Mag 7 radar", d: "Every name on one sweep, live from the open." },
      { icon: I.check, t: "Every play graded A–F", d: "Only setups that pass every check make the board." },
      { icon: I.bolt, t: "Runner Hunt", d: "Cheap contracts with heavy buying, flagged early." },
    ],
    specs: [["Covers", "SPX + Mag 7"], ["Grades", "A–F"], ["Expiry", "0DTE only"]],
    desk: <NightHawkDesk />,
  },
  vector: {
    cat: "Market scanner", aud: "Scanners", win: "vector · universe radar",
    headline: "Find the best setups beyond SPX.",
    desc: "Ranks the whole market by gamma and flow, so the most explosive tickers rise to the top on their own.",
    feats: [
      { icon: I.filter, t: "One-click presets", d: "Most explosive, most pinned, nearest flip." },
      { icon: I.target, t: "Magnet levels", d: "Where gamma pulls price, for every ticker." },
      { icon: I.bell, t: "Alerts and replay", d: "Get pinged, then replay the session." },
    ],
    specs: [["Universe", "Whole market"], ["Ranks by", "Gamma + flow"], ["Alerts", "Yes"]],
    desk: <VectorDesk />,
  },
  meridian: {
    cat: "Catalysts", aud: "Event traders", win: "meridian · catalysts",
    headline: "Never get caught by a catalyst.",
    desc: "Earnings, Fed, CPI, OpEx and FDA dates on one timeline, with the expected move and how traders are positioned.",
    feats: [
      { icon: I.cal, t: "Every catalyst, one timeline", d: "Filter by earnings, macro, OpEx or FDA." },
      { icon: I.dollar, t: "Expected move", d: "What options are pricing in for each event." },
      { icon: I.chart, t: "Flow around the event", d: "How the money is positioned going in." },
    ],
    specs: [["Events", "4 types"], ["Shows", "Expected move"], ["Countdown", "Live"]],
    desk: <MeridianDesk />,
  },
};

const NETWORK: Copy = {
  cat: "Community AI", aud: "Members", win: "network · search engine", status: "SOON",
  headline: "Ask the whole community.",
  desc: "Search every Discord channel and guide at once. Find who's printing, what hit today, and how every tool works.",
  feats: [
    { icon: I.trophy, t: "Top traders, from real posts", d: "Ranked from wins people actually posted." },
    { icon: I.image, t: "Reads trade screenshots", d: "Even trades posted only as an image." },
    { icon: I.tick, t: "Answers with the receipts", d: "Every claim links to the message." },
  ],
  specs: [["Searches", "215K+ posts"], ["Channels", "37"], ["Status", "Early access"]],
  desk: <NetworkDesk />,
};

/** Card titles drop the brand prefix ("BLACKOUT THERMAL" → "THERMAL") so every name reads as one word. */
const displayLabel = (p: DeckProduct) => p.label.replace(/^blackout\s+/i, "");
const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

const Arrow = () => (
  <svg viewBox="0 0 24 24">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);
const Book = () => (
  <svg viewBox="0 0 24 24">
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" />
  </svg>
);

export type DeckVideo = { href: string; thumb: string; title?: string };

function Card(props: { label: string; accent: string; href: string; learnHref?: string; guideLabel?: string; copy: Copy; cta: string; soon?: boolean; video?: DeckVideo }) {
  const { label, accent, href, learnHref, guideLabel, copy, cta, soon, video } = props;
  return (
    <article className="pd-card" style={{ "--ac": accent } as CSSProperties}>
      <div className="pd-win" aria-hidden="true">
        <div className="pd-chrome">
          <div className="pd-dots"><i /><i /><i /></div>
          <div className="pd-ctitle pd-mono">{copy.win}</div>
          <div className={`pd-live pd-mono${soon ? " pd-soon" : ""}`}><i />{copy.status ?? "LIVE"}</div>
        </div>
        {copy.desk}
      </div>
      <div className="pd-body">
        <div className="pd-meta">
          <span className="pd-cat"><i />{copy.cat}</span>
          <span className="pd-aud">For {copy.aud.toLowerCase()}</span>
        </div>
        <h3 className="pd-name">{titleCase(label)}</h3>
        <div className="pd-copy">
          <p className="pd-hl">{copy.headline}</p>
          <p className="pd-desc">{copy.desc}</p>
        </div>
        <ul className="pd-feats">
          {copy.feats.map((f) => (
            <li key={f.t} className="pd-feat">
              <svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7" /></svg>
              <span><b>{f.t}</b> <span>{f.d}</span></span>
            </li>
          ))}
        </ul>
        <dl className="pd-specs">
          {copy.specs.map(([k, v]) => (
            <div key={k} className="pd-spec"><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
        {video ? (
          <a className="pd-vid" href={video.href} target="_blank" rel="noopener noreferrer" aria-label={`Watch the ${titleCase(label)} breakdown on YouTube`}>
            <span className="pd-vid-thumb">
              {/* eslint-disable-next-line @next/next/no-img-element -- remote YouTube thumbnail */}
              <img src={video.thumb} alt="" loading="lazy" decoding="async" />
              <i aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg></i>
            </span>
            <span className="pd-vid-text">
              <b>Watch the breakdown</b>
              <span>{video.title ?? "Full walkthrough on YouTube"}</span>
            </span>
            <svg className="pd-vid-go" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>
          </a>
        ) : null}
        <div className="pd-foot">
          <Link href={href} prefetch={false} className="pd-cta">{cta}<Arrow /></Link>
          {learnHref ? (
            <Link href={learnHref} prefetch={false} className="pd-guide" aria-label={`${guideLabel ?? "Guide"}: ${label}`}><Book />Guide</Link>
          ) : null}
        </div>
      </div>
    </article>
  );
}

/** Homepage "every product" section: animated mini-desk cards with tabs, tilt and spotlight. */
export function ProductDeck({
  products,
  headline,
  eyebrow,
  sub,
  guideLabel,
  videos,
}: {
  products: DeckProduct[];
  /** Optional per-product breakdown video (keyed by product id, e.g. "thermal"). */
  videos?: Record<string, DeckVideo>;
  headline: string;
  eyebrow: string;
  sub: string;
  guideLabel: string;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const progRef = useRef<HTMLElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const known = products.filter((p) => COPY[p.id]);
  const tabs = [...known.map((p) => ({ label: titleCase(displayLabel(p)), accent: p.accent })), { label: "Network", accent: "#2fd58c" }];

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const cards = [...row.querySelectorAll<HTMLElement>(".pd-card")];
    const tabBtns = [...(tabsRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const sync = () => {
      const m = row.scrollWidth - row.clientWidth;
      const f = m ? row.scrollLeft / m : 0;
      const vis = row.clientWidth / row.scrollWidth;
      if (progRef.current) {
        progRef.current.style.width = `${vis * 100}%`;
        progRef.current.style.transform = `translateX(${f * (100 / vis - 100)}%)`;
      }
      const mid = row.getBoundingClientRect().left + row.clientWidth / 2;
      let best = 0;
      let bd = Infinity;
      cards.forEach((c, i) => {
        const r = c.getBoundingClientRect();
        const d = Math.abs(r.left + r.width / 2 - mid);
        if (d < bd) { bd = d; best = i; }
      });
      if (m > 30 && row.scrollLeft < 30) best = 0;
      if (m > 30 && row.scrollLeft > m - 30) best = cards.length - 1;
      // A tab the user clicked stays selected until they scroll the row themselves; on wide
      // screens the row can't scroll far enough to center an end card, so position alone
      // would snap the highlight back to the first or last tab.
      select(picked >= 0 ? picked : best);
      row.classList.toggle("pd-scroll", m > 30);
    };
    let picked = -1;
    const select = (idx: number) => {
      tabBtns.forEach((t, i) => {
        t.classList.toggle("pd-on", i === idx);
        t.setAttribute("aria-selected", String(i === idx));
      });
      // Light up the card in focus; when the row scrolls, the others step back a little.
      cards.forEach((c, i) => c.classList.toggle("pd-act", i === idx));
    };
    const release = () => (picked = -1);
    row.addEventListener("wheel", release, { passive: true });
    row.addEventListener("touchstart", release, { passive: true });
    row.addEventListener("pointerdown", release);
    // Land centered: when the cards are wider than the screen, start with the middle card
    // (Night Hawk) in the center instead of pinned to the left edge.
    const center = () => {
      const mid = cards[Math.floor(cards.length / 2)];
      if (!mid || row.scrollWidth <= row.clientWidth) return;
      const r = mid.getBoundingClientRect();
      const rr = row.getBoundingClientRect();
      row.scrollLeft += r.left + r.width / 2 - (rr.left + row.clientWidth / 2);
    };
    center();
    const onScroll = () => requestAnimationFrame(sync);
    row.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", sync);
    sync();
    const pulses: number[] = [];
    tabBtns.forEach((t, i) => {
      t.onclick = () => {
        const card = cards[i];
        if (!card) return;
        picked = i;
        select(i);
        // Scroll only the row (never the page) so the chosen card sits as close to center as it can.
        const target = card.offsetLeft + card.offsetWidth / 2 - row.clientWidth / 2;
        row.scrollTo({ left: Math.max(0, Math.min(target, row.scrollWidth - row.clientWidth)), behavior: "smooth" });
        card.classList.remove("pd-pulse");
        void card.offsetWidth;
        card.classList.add("pd-pulse");
        pulses.push(window.setTimeout(() => card.classList.remove("pd-pulse"), 900));
      };
    });

    return () => {
      pulses.forEach((id) => clearTimeout(id));
      row.removeEventListener("wheel", release);
      row.removeEventListener("touchstart", release);
      row.removeEventListener("pointerdown", release);
      row.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", sync);
    };
  }, []);

  const step = (dir: number) => rowRef.current?.scrollBy({ left: dir * 428, behavior: "smooth" });

  return (
    <div className="pd">
      <div className="pd-atmos" />
      <div className="pd-grain" />

      <header>
        <div className="pd-beam" />
        <div className="pd-eyebrow pd-mono"><i />{eyebrow.toUpperCase()}</div>
        <h2 className="pd-disp">
          <span className="pd-h2a">{headline}</span>
          <span className="pd-b">One edge.</span>
        </h2>
        <p className="pd-sub">{sub}</p>
        <div className="pd-pills">
          <span><b>{tabs.length}</b> desks</span>
          <span><b>1</b> membership</span>
          <span>Built for <b>options traders</b></span>
        </div>
      </header>

      <div className="pd-tabs" ref={tabsRef} role="tablist" aria-label="Products">
        {tabs.map((t, i) => (
          <button key={t.label} type="button" role="tab" aria-selected={i === 0} className={i === 0 ? "pd-on" : undefined} style={{ "--ac": t.accent } as CSSProperties}>
            <i />{t.label}
          </button>
        ))}
      </div>

      <div className="pd-stage">
        <div className="pd-row" ref={rowRef}>
          {known.map((p) => {
            const label = displayLabel(p);
            return <Card key={p.id} label={label} accent={p.accent} href={p.href} learnHref={p.learnHref} guideLabel={guideLabel} copy={COPY[p.id]} cta={`Open ${titleCase(label)}`} video={videos?.[p.id]} />;
          })}
          <Card label="Network" accent="#2fd58c" href="/pricing" copy={NETWORK} cta="Get early access" soon />
        </div>
        <div className="pd-nav">
          <button type="button" aria-label="Previous product" onClick={() => step(-1)}>
            <svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
          <div className="pd-prog"><i ref={progRef} /></div>
          <button type="button" aria-label="Next product" onClick={() => step(1)}>
            <svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </div>
      </div>
      <p className="pd-note">Mini desks show sample data.</p>
    </div>
  );
}
