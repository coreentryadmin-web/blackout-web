"use client";

import { useEffect, useState } from "react";
import s from "./TraderCards.module.css";
import { avatarAccent } from "./avatar-color";

type Trader = {
  id: string;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  color: string;
  posts: number;
  postsToday: number;
  topChannel: string;
  tickers: string[];
  winPct: number | null;
  best: string | null;
  latest: string | null;
  spark: number[];
  roles: { name: string; color: string | null }[];
  moreRoles: number;
  discordUrl: string;
};

function Spark({ v, c }: { v: number[]; c: string }) {
  const w = 200, h = 28, m = Math.max(1, ...v);
  const pts = v.map((y, i) => `${(i * w) / Math.max(1, v.length - 1)},${h - 2 - (y / m) * (h - 6)}`).join(" ");
  return (
    <svg className={s.spark} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <polyline fill="none" stroke={c} strokeWidth="2" points={pts} />
    </svg>
  );
}

const initials = (n: string) =>
  n.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";

function Avatar({ t, onColor }: { t: Trader; onColor: (c: string) => void }) {
  const [broken, setBroken] = useState(false);
  if (!t.avatarUrl || broken) return <div className={s.initials}>{initials(t.name)}</div>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- Discord CDN avatar; remotePatterns stays empty on purpose
    <img
      className={s.avatar}
      src={t.avatarUrl}
      alt=""
      loading="lazy"
      crossOrigin="anonymous"
      referrerPolicy="no-referrer"
      onLoad={(e) => {
        const c = avatarAccent(e.currentTarget);
        if (c) onColor(c);
      }}
      onError={() => setBroken(true)}
    />
  );
}

function Card({ t, rank, onAsk }: { t: Trader; rank: number; onAsk: (q: string) => void }) {
  const [color, setColor] = useState(t.color);
  return (
    <article className={s.card} style={{ ["--c" as string]: color }}>
      <div className={s.banner} />
      <div className={s.avatarWrap}>
        <Avatar t={t} onColor={setColor} />
      </div>
      <div className={s.body}>
        <div className={s.name}>
          {t.name}
          {rank < 5 && <span className={s.top}>TOP 5</span>}
        </div>
        {t.username && <div className={s.user}>{t.username}</div>}
        <div className={s.meta}>
          #{t.topChannel} · {t.postsToday ? `${t.postsToday} posts today` : "quiet today"}
        </div>
        <div className={s.bio}>{t.latest ?? "No recent posts."}</div>
        <div className={s.stats}>
          <div className={s.stat}>
            <div className={s.statV}>{t.posts}</div>
            <div className={s.statK}>POSTS</div>
          </div>
          <div className={s.stat}>
            <div className={`${s.statV} ${s.up}`}>{t.winPct == null ? "—" : `${t.winPct}%`}</div>
            <div className={s.statK}>WIN POSTS</div>
          </div>
          <div className={s.stat}>
            <div className={`${s.statV} ${s.up}`}>{t.best ?? "—"}</div>
            <div className={s.statK}>BEST</div>
          </div>
        </div>
        <Spark v={t.spark} c={color} />
        <div className={s.chips}>
          {t.roles.map((r) => (
            <span key={r.name} className={s.chip}>
              <i className={s.dot} style={{ background: r.color ?? "#80848e" }} />
              {r.name}
            </span>
          ))}
          {t.moreRoles > 0 && <span className={s.chip}>+{t.moreRoles}</span>}
          {t.tickers.map((k) => (
            <span key={k} className={`${s.chip} ${s.tick}`}>{k}</span>
          ))}
        </div>
        <a className={s.msg} href={t.discordUrl} target="_blank" rel="noopener noreferrer">
          <span>Message @{t.name}</span>💬
        </a>
        <button type="button" className={s.view} onClick={() => onAsk(`What has ${t.name} been trading?`)}>
          View trades
        </button>
      </div>
    </article>
  );
}

export function TraderCards({ onAsk }: { onAsk: (q: string) => void }) {
  const [traders, setTraders] = useState<Trader[] | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/search/traders")
      .then((r) => (r.ok ? r.json() : { traders: [] }))
      .then((d: { traders?: Trader[] }) => live && setTraders(d.traders ?? []))
      .catch(() => live && setTraders([]));
    return () => {
      live = false;
    };
  }, []);

  if (!traders || traders.length === 0) return null;

  return (
    <section className="mt-10">
      <div className="flex items-center gap-3">
        <h2 className="font-syne text-xl font-bold text-white">Discover traders</h2>
        <span className="rounded-md border border-white/10 px-2 py-0.5 font-mono text-xs text-white/50">{traders.length}</span>
        <span className="ml-auto font-mono text-[11px] text-white/35">From Discord posts · last 30 days</span>
      </div>
      <div className={s.grid}>
        {traders.map((t, i) => (
          <Card key={t.id} t={t} rank={i} onAsk={onAsk} />
        ))}
      </div>
    </section>
  );
}
