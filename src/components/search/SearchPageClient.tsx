"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MiniMarkdown } from "./MiniMarkdown";
import { NetworkIcon } from "./NetworkIcon";
import { NetworkGlobe } from "./NetworkGlobe";
import type { NetworkPulse } from "@/lib/search/pulse";
import s from "./SearchPage.module.css";

type Source = { kind: "discord" | "site"; label: string; text: string; url: string };
type Answer = { answer: string; sources: Source[]; ai: boolean };
type Turn = { id: number; q: string; state: "loading" | "done" | "error" | "denied"; result?: Answer };
type Mode = "All" | "Traders" | "Today" | "Tools";

const DEX_URL = "https://dexscreener.com/solana/8THZ69JP2ErZuHVj4G5rcwkFfsQafp5mQsaoQReApump";

const MODES: Mode[] = ["All", "Traders", "Today", "Tools"];
const STEPS = ["Searching Discord", "Reading posts", "Checking guides", "Writing answer"];

const STARTERS: Record<Mode, { tag: Exclude<Mode, "All">; icon: string; t: string; d: string }[]> = {
  All: [
    { tag: "Traders", icon: "🏆", t: "Who's on top this month?", d: "Ranked from posted wins and closes." },
    { tag: "Today", icon: "⚡", t: "What hit today?", d: "Every result posted since the open." },
    { tag: "Tools", icon: "🧭", t: "How do I read Thermal?", d: "Plain-English walkthroughs of every desk." },
  ],
  Traders: [
    { tag: "Traders", icon: "🏆", t: "Who is the top trader this week?", d: "Most wins and biggest closes." },
    { tag: "Traders", icon: "🎯", t: "Who's best on SPX 0DTE?", d: "Same-day index plays, ranked." },
    { tag: "Traders", icon: "📈", t: "What are the top traders holding right now?", d: "Open positions people posted." },
  ],
  Today: [
    { tag: "Today", icon: "⚡", t: "What hit today?", d: "Every result posted since the open." },
    { tag: "Today", icon: "🔥", t: "What's the biggest win today?", d: "Largest gain anyone posted." },
    { tag: "Today", icon: "🗣️", t: "What is the server talking about today?", d: "Hot tickers and themes." },
  ],
  Tools: [
    { tag: "Tools", icon: "🧭", t: "How do I read Thermal?", d: "Heat, flow and what to act on." },
    { tag: "Tools", icon: "🌐", t: "What does Helix show?", d: "Options flow, explained." },
    { tag: "Tools", icon: "🌙", t: "How does Night Hawk pick plays?", d: "From discovery to the board." },
  ],
};

const TAG_STYLE: Record<string, { color: string; background: string }> = {
  Traders: { color: "#fbbf24", background: "rgba(251,191,36,.1)" },
  Today: { color: "#8b9cff", background: "rgba(139,156,255,.12)" },
  Tools: { color: "#2fd58c", background: "rgba(47,213,140,.1)" },
};

const AVATAR = ["#2fd58c", "#fbbf24", "#8b9cff", "#f472b6", "#38bdf8", "#a78bfa", "#fb923c"];
const colorFor = (name: string) => AVATAR[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length];
const initials = (name: string) =>
  name
    .replace(/[^A-Za-z0-9 ]/g, " ")
    .trim()
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase() || "?";

function ago(iso: string | null, now: number): string {
  if (!iso) return "—";
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function followUps(result: Answer, q: string): string[] {
  const out: string[] = [];
  for (const src of result.sources) {
    const who = src.kind === "discord" ? src.label.match(/@([^·]+)/)?.[1]?.trim() : null;
    const ask = who ? `What has ${who} been trading lately?` : null;
    if (ask && !out.includes(ask) && !q.toLowerCase().includes(who!.toLowerCase())) out.push(ask);
    if (out.length === 2) break;
  }
  if (!/today/i.test(q)) out.push("What hit today?");
  else out.push("Who is the top trader this week?");
  return out.slice(0, 3);
}

function CountUp({ value }: { value: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let cur = 0;
    const id = window.setInterval(() => {
      cur += Math.ceil((value - cur) / 10);
      setN(cur);
      if (cur >= value) window.clearInterval(id);
    }, 40);
    return () => window.clearInterval(id);
  }, [value]);
  return <>{n.toLocaleString("en-US")}</>;
}

function Typed({ text }: { text: string }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text.length);
      return;
    }
    const step = Math.max(3, Math.ceil(text.length / 90));
    const id = window.setInterval(() => {
      setShown((v) => {
        if (v + step >= text.length) window.clearInterval(id);
        return Math.min(text.length, v + step);
      });
    }, 16);
    return () => window.clearInterval(id);
  }, [text]);
  if (shown >= text.length) return <MiniMarkdown text={text} />;
  return (
    <div className="text-[15px] leading-relaxed text-white/85">
      {text.slice(0, shown).replace(/\*\*/g, "")}
      <span className={s.caret} />
    </div>
  );
}

function Steps({ loading }: { loading: boolean }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!loading) return;
    const id = window.setInterval(() => setAt((v) => Math.min(STEPS.length - 1, v + 1)), 900);
    return () => window.clearInterval(id);
  }, [loading]);
  return (
    <div className={`${s.steps} ${s.mono}`}>
      {STEPS.map((label, i) => (
        <span key={label} className={`${s.step} ${!loading || i < at ? s.stepDone : i === at ? s.stepOn : ""}`}>
          {label}
        </span>
      ))}
    </div>
  );
}

export function SearchPageClient({ initialQuery }: { initialQuery: string }) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("All");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pulse, setPulse] = useState<NetworkPulse | null>(null);
  const [pulseDenied, setPulseDenied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);
  const busy = turns.some((t) => t.state === "loading");

  const ask = useCallback(
    async (raw: string) => {
      const q = raw.trim().slice(0, 300);
      if (!q || busy) return;
      const id = nextId.current++;
      setQuery("");
      setTurns((ts): Turn[] => [{ id, q, state: "loading" as const }, ...ts].slice(0, 8));
      window.history.replaceState(null, "", `/search?q=${encodeURIComponent(q)}`);
      requestAnimationFrame(() => threadRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
      const patch = (p: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
      try {
        const r = await fetch("/api/search/ask", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ q }),
        });
        if (r.status === 401 || r.status === 403) return patch({ state: "denied" });
        if (!r.ok) throw new Error(String(r.status));
        patch({ state: "done", result: (await r.json()) as Answer });
      } catch {
        patch({ state: "error" });
      }
    },
    [busy]
  );

  // Ask the ?q= question once on load.
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current && initialQuery.trim()) {
      asked.current = true;
      void ask(initialQuery);
    }
  }, [ask, initialQuery]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const r = await fetch("/api/search/pulse", { cache: "no-store" });
        if (r.status === 401 || r.status === 403) return alive && setPulseDenied(true);
        if (r.ok && alive) setPulse((await r.json()) as NetworkPulse);
      } catch {
        /* keep the last pulse */
      }
      if (alive) setNow(Date.now());
    };
    void load();
    const id = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = document.activeElement;
      if (e.key === "/" && el !== inputRef.current && !(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const wins = pulse?.wins ?? [];
  const leaders = pulse?.leaders ?? [];
  const topPosts = leaders[0]?.posts || 1;

  return (
    <div className={s.root}>
      <div className={s.amb} aria-hidden />
      <div className={s.grid} aria-hidden />

      {wins.length > 0 && (
        <div className={`${s.tape} ${s.mono}`}>
          <div className={s.tapeLabel}>
            <span className={s.dot} />
            LIVE WINS
          </div>
          <div className={s.track}>
            {[...wins, ...wins].map((w, i) => (
              <a key={`${w.url}-${i}`} href={w.url} target="_blank" rel="noopener noreferrer" tabIndex={i < wins.length ? 0 : -1}>
                {w.author} · <b>{w.label}</b>
                {w.contract ? ` ${w.contract}` : ""}
              </a>
            ))}
          </div>
        </div>
      )}

      <div className={s.shell}>
        <div className="min-w-0">
          <section className={s.hero}>
            <NetworkGlobe className={s.globe} />
            <div className={s.heroIn}>
              <div className={`${s.kick} ${s.mono}`}>
                <NetworkIcon size={30} />
                NETWORK · SEARCH ENGINE
              </div>
              <h1 className={s.title}>
                Your network is
                <br />
                <em>your net worth.</em>
              </h1>
              <p className={s.lede}>
                Ask who&apos;s printing, what hit today, or how any BLACKOUT tool works. NETWORK reads every Discord channel
                and guide, and every answer comes with the receipts.
              </p>
              <form
                className={s.box}
                onSubmit={(e) => {
                  e.preventDefault();
                  void ask(query);
                }}
              >
                <span className={`${s.slash} ${s.mono}`}>/</span>
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value.slice(0, 300))}
                  placeholder="Who's the hottest trader this week?"
                  aria-label="Ask the NETWORK Search Engine"
                  autoComplete="off"
                  autoFocus
                />
                <button type="submit" className={s.ask} disabled={busy || !query.trim()}>
                  {busy ? "…" : "Ask"}
                </button>
              </form>
              <div className={s.modes} role="group" aria-label="Question type">
                {MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    className={`${s.mode} ${mode === m ? s.modeOn : ""}`}
                    onClick={() => setMode(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className={s.stats}>
                <div>
                  <div className={`${s.statV} ${s.mono}`}>{pulse ? <CountUp value={pulse.messages} /> : "—"}</div>
                  <div className={s.statK}>Messages indexed</div>
                </div>
                <div>
                  <div className={`${s.statV} ${s.mono}`}>{pulse ? pulse.channels : "—"}</div>
                  <div className={s.statK}>Channels</div>
                </div>
                <div>
                  <div className={`${s.statV} ${s.mono}`}>
                    <span className={s.dot} /> {ago(pulse?.newest ?? null, now)}
                  </div>
                  <div className={s.statK}>Latest post</div>
                </div>
              </div>
            </div>
          </section>

          <div className={s.starters}>
            {STARTERS[mode].map((c) => (
              <button key={c.t} type="button" className={s.st} onClick={() => void ask(c.t)} disabled={busy}>
                <span className={`${s.tag} ${s.mono}`} style={TAG_STYLE[c.tag]}>
                  {c.tag.toUpperCase()}
                </span>
                <div className={s.stIc}>{c.icon}</div>
                <div className={s.stT}>{c.t}</div>
                <div className={s.stD}>{c.d}</div>
              </button>
            ))}
          </div>

          <div ref={threadRef} className={s.thread} aria-live="polite">
            {turns.map((t) => (
              <div key={t.id}>
                <div className={s.q}>
                  <span className={`${s.you} ${s.mono}`}>YOU</span>
                  <span className="min-w-0">{t.q}</span>
                </div>
                <Steps loading={t.state === "loading"} />
                {t.state === "error" && <p className={s.msg}>Something went wrong. Try again in a moment.</p>}
                {t.state === "denied" && <p className={s.msg}>The NETWORK Search Engine is admin-only for now.</p>}
                {t.state === "done" && t.result && (
                  <div className={s.ans}>
                    <div className={`${s.ansHead} ${s.mono}`}>
                      <NetworkIcon size={22} /> NETWORK
                    </div>
                    <Typed text={t.result.answer} />
                    {t.result.sources.length > 0 && (
                      <div className={s.srcs}>
                        {t.result.sources.map((src, i) => (
                          <a
                            key={src.url + i}
                            href={src.url}
                            className={s.src}
                            target={src.kind === "discord" ? "_blank" : undefined}
                            rel={src.kind === "discord" ? "noopener noreferrer" : undefined}
                          >
                            <span className={`${s.srcN} ${s.mono} ${src.kind === "discord" ? s.srcD : s.srcS}`}>{i + 1}</span>
                            <span className="min-w-0">
                              <span className={s.srcM}>{src.label}</span>
                              <span className={s.srcT}>{src.text || "[image]"}</span>
                            </span>
                          </a>
                        ))}
                      </div>
                    )}
                    <div className={s.follow}>
                      {followUps(t.result, t.q).map((f) => (
                        <button key={f} type="button" onClick={() => void ask(f)} disabled={busy}>
                          {f}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        <aside className={s.rail}>
          <div className={s.panel}>
            <div className={`${s.ph} ${s.mono}`}>
              <span>🏆 Most active traders</span>
              <span>posts · 30d</span>
            </div>
            {pulseDenied ? (
              <p className={s.empty}>Admin only for now.</p>
            ) : leaders.length === 0 ? (
              <p className={s.empty}>{pulse ? "No trade posts yet." : "Loading…"}</p>
            ) : (
              leaders.map((l, i) => (
                <button
                  key={l.name}
                  type="button"
                  className={s.lb}
                  onClick={() => void ask(`What has ${l.name} been trading this month?`)}
                  disabled={busy}
                  title={`Ask about ${l.name}`}
                >
                  <span className={`${s.pos} ${s.mono}`}>{i + 1}</span>
                  <span className={s.av} style={{ background: colorFor(l.name) }}>
                    {initials(l.name)}
                  </span>
                  <span className={s.nm}>{l.name}</span>
                  <span className={s.bar}>
                    <i style={{ width: `${Math.round((l.posts / topPosts) * 100)}%` }} />
                  </span>
                  <span className={`${s.cnt} ${s.mono}`}>{l.posts}</span>
                </button>
              ))
            )}
          </div>

          <div className={s.panel}>
            <div className={`${s.ph} ${s.mono}`}>
              <span>
                <span className={s.dot} />
                &nbsp; Live from Discord
              </span>
              <span>{pulse ? `${pulse.channels} ch` : ""}</span>
            </div>
            <div className={s.feed}>
              {pulseDenied ? (
                <p className={s.empty}>Admin only for now.</p>
              ) : !pulse?.feed.length ? (
                <p className={s.empty}>{pulse ? "Quiet right now." : "Loading…"}</p>
              ) : (
                pulse.feed.map((f) => (
                  <a key={f.id} href={f.url} target="_blank" rel="noopener noreferrer" className={s.fi}>
                    <div className={s.fm}>
                      #{f.channel} · <b>{f.author}</b> · {ago(f.at, now)}
                    </div>
                    {f.text || `📷 posted ${f.images > 1 ? `${f.images} screenshots` : "a screenshot"}`}
                  </a>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
      <section className={s.dex}>
        <div className={s.dexHead}>
          <div className={s.dexTitle}>
            <NetworkIcon size={26} />
            $NETWORK <small className={s.mono}>LIVE CHART</small>
          </div>
          <div className={s.dexLinks}>
            <a href={DEX_URL} target="_blank" rel="noopener noreferrer">
              DexScreener ↗
            </a>
            <a className={s.dexBuy} href="https://www.networkyournetworth.com/#top" target="_blank" rel="noopener noreferrer">
              Buy $NETWORK
            </a>
          </div>
        </div>
        <iframe
          className={s.dexFrame}
          src={`${DEX_URL}?embed=1&theme=dark&trades=0&info=0`}
          title="$NETWORK live chart on DexScreener"
          loading="lazy"
        />
      </section>

      <div className={s.adbox}>
        <div className={s.adTxt}>
          <div className={`${s.adK} ${s.mono}`}>AD SPACE · AVAILABLE</div>
          <h3 className={s.adT}>Showcase your business here</h3>
          <p className={s.adD}>
            Put your brand in front of the options traders who use BLACKOUT every day, on the search page and in the Discord.
          </p>
        </div>
        <div className={s.adCta}>
          <a className={s.adBtn} href="mailto:support@blackouttrades.com?subject=Advertising%20inquiry">
            Advertise with us →
          </a>
          <span className={`${s.adMail} ${s.mono}`}>support@blackouttrades.com</span>
        </div>
      </div>
    </div>
  );
}
