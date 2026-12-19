"use client";

import { useState } from "react";
import { MiniMarkdown } from "./MiniMarkdown";
import { NetworkIcon } from "./NetworkIcon";
import { TraderCards } from "./TraderCards";

type Source = { kind: "discord" | "site"; label: string; text: string; url: string };
type Answer = { answer: string; sources: Source[]; ai: boolean };

const SAMPLES = [
  "Who is the top trader this month?",
  "What are today's results?",
  "What has Apex.Angler been trading?",
  "How does Thermal work?",
];

export function SearchPageClient({ initialQuery }: { initialQuery: string }) {
  const [query, setQuery] = useState(initialQuery);
  const [asked, setAsked] = useState<string | null>(null);
  const [result, setResult] = useState<Answer | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error" | "denied">("idle");

  async function ask(q: string) {
    const question = q.trim();
    if (!question || state === "loading") return;
    setQuery(question);
    setAsked(question);
    window.scrollTo({ top: 0, behavior: "smooth" });
    setResult(null);
    setState("loading");
    window.history.replaceState(null, "", `/search?q=${encodeURIComponent(question)}`);
    try {
      const r = await fetch("/api/search/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: question }),
      });
      if (r.status === 401 || r.status === 403) {
        setState("denied");
        return;
      }
      if (!r.ok) throw new Error(String(r.status));
      setResult((await r.json()) as Answer);
      setState("idle");
    } catch {
      setState("error");
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10">
      <div className="flex items-center gap-4">
        <NetworkIcon size={56} />
        <div>
          <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-emerald-300/75">◆ NETWORK</p>
          <h1 className="mt-1 font-syne text-3xl font-bold text-white">NETWORK Search Engine</h1>
        </div>
      </div>
      <p className="mt-1 text-sm text-white/55">Ask anything about BLACKOUT, the tools, or what&apos;s happening in the Discord.</p>

      <form
        className="mt-6 flex items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] py-2 pl-4 pr-2 focus-within:border-emerald-400/60"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(query);
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value.slice(0, 300))}
          placeholder="Ask a question…"
          aria-label="Ask the NETWORK Search Engine"
          autoFocus
          className="w-full bg-transparent text-base text-white placeholder:text-white/30 outline-none"
        />
        <button
          type="submit"
          disabled={state === "loading" || !query.trim()}
          className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-bold text-[#04110b] disabled:opacity-50"
        >
          Ask
        </button>
      </form>

      <div className="mt-3 flex flex-wrap gap-2">
        {SAMPLES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => void ask(s)}
            className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-[13px] text-white/70 hover:border-emerald-400/50"
          >
            {s}
          </button>
        ))}
      </div>

      {asked && <h2 className="mt-8 text-lg font-semibold text-white">{asked}</h2>}

      {state === "loading" && <p className="mt-3 text-sm text-white/45">Searching Discord and the site…</p>}
      {state === "error" && <p className="mt-3 text-sm text-white/45">Something went wrong. Try again in a moment.</p>}
      {state === "denied" && <p className="mt-3 text-sm text-white/45">The NETWORK Search Engine is admin-only for now.</p>}

      {result && (
        <div className="mt-3 rounded-2xl border border-white/10 bg-white/[0.025] p-5">
          <div className="mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.14em] text-emerald-300">
            <NetworkIcon size={20} /> NETWORK
          </div>
          <MiniMarkdown text={result.answer} />
          {result.sources.length > 0 && (
            <div className="mt-4">
              <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-white/40">Sources</h3>
              <ul className="space-y-1.5">
                {result.sources.map((s) => (
                  <li key={s.url + s.label}>
                    <a
                      href={s.url}
                      target={s.kind === "discord" ? "_blank" : undefined}
                      rel={s.kind === "discord" ? "noopener noreferrer" : undefined}
                      className="flex items-start gap-2.5 rounded-xl border border-white/10 px-3 py-2.5 text-[13px] text-white/75 hover:border-emerald-400/40"
                    >
                      <span
                        className={`whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${
                          s.kind === "discord" ? "bg-indigo-400/15 text-indigo-300" : "bg-emerald-400/15 text-emerald-300"
                        }`}
                      >
                        {s.kind === "discord" ? "Discord" : "Site"}
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs text-white/40">{s.label}</span>
                        <span className="line-clamp-2">{s.text}</span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      {state !== "denied" && <TraderCards onAsk={(q) => void ask(q)} />}
    </div>
  );
}
