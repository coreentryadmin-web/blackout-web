import { fetchIndexSnapshots, fetchStockSnapshots } from "@/lib/providers/polygon";
import { getGexPositioning } from "@/lib/providers/gex-positioning";
import { getFlowTapeSummary } from "@/lib/platform/flow-service";
import { detectTickers, INDEX_SYMBOLS, isMarketQuestion } from "./live-tickers";

const TIMEOUT_MS = 6_000;

function within<T>(p: Promise<T>, ms = TIMEOUT_MS): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);
}

const money = (n: number) => (Math.abs(n) >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
const pct = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "" : ` (${n >= 0 ? "+" : ""}${n.toFixed(2)}%)`);
const lvl = (n: number | null | undefined) => (n == null ? "n/a" : String(Math.round(n * 100) / 100));

async function quotes(tickers: string[]): Promise<string[]> {
  const idx = tickers.filter((t) => INDEX_SYMBOLS.has(t));
  const stk = tickers.filter((t) => !INDEX_SYMBOLS.has(t));
  const [iq, sq] = await Promise.all([
    idx.length ? within(fetchIndexSnapshots(idx)) : Promise.resolve(null),
    stk.length ? within(fetchStockSnapshots(stk)) : Promise.resolve(null),
  ]);
  const lines: string[] = [];
  for (const t of tickers) {
    const q = INDEX_SYMBOLS.has(t) ? iq?.[t] : sq?.[t];
    if (q && q.price > 0) lines.push(`${t}: ${lvl(q.price)}${pct(q.change_pct)}`);
  }
  return lines;
}

async function gex(t: string): Promise<string | null> {
  if (t === "VIX") return null;
  // Index matrices (SPX) can take several seconds to build when the cache is cold.
  const g = await within(getGexPositioning(t), 12_000);
  if (!g) return null;
  return `${t} gamma: ${g.gamma_posture} gamma, flip ${lvl(g.flip)}, call wall ${lvl(g.call_wall)}, put wall ${lvl(g.put_wall)}, max pain ${lvl(g.max_pain)}, biggest gamma strike ${lvl(g.gex_king_strike)} (as of ${g.as_of_et})`;
}

async function flow(t: string | null): Promise<string | null> {
  const f = await within(getFlowTapeSummary({ ticker: t ?? undefined, since_hours: 72, limit: t ? 60 : 120 }));
  if (!f || !f.count) return t ? `${t} options flow (last 3 days): no large prints recorded.` : null;
  const skew = f.pull_skew?.call_pct != null ? `, ${Math.round(f.pull_skew.call_pct)}% call premium` : "";
  const head = `${t ?? "Market"} options flow (last 3 days, ${f.count} large prints, ${money(f.total_premium)} premium${skew})`;
  if (!t) {
    const top = f.top_tickers.slice(0, 6).map((x) => `${x.ticker} ${money(x.premium)}`).join(", ");
    return `${head}. Most premium: ${top}.`;
  }
  const prints = f.recent
    .slice(0, 4)
    .map((r) => `${r.option_type.toUpperCase().startsWith("C") ? "C" : "P"} ${r.strike} ${r.expiry} ${money(r.premium)}${r.direction ? ` ${r.direction}` : ""}`)
    .join("; ");
  return `${head}. Biggest: ${prints}.`;
}

/**
 * Live market context for a NETWORK question: quotes, GEX levels and options flow for the tickers
 * it names, or a market overview for general "what's the market doing" questions. Every read has
 * its own timeout and fails silently, so a slow feed never blocks an answer.
 */
export async function buildLiveContext(q: string): Promise<string> {
  const tickers = detectTickers(q);
  const market = isMarketQuestion(q);
  if (!tickers.length && !market) return "";
  const focus = tickers.length ? tickers : ["SPX", "SPY", "QQQ", "VIX"];
  const gexFor = tickers.length ? tickers : ["SPX"];
  const flowFor: (string | null)[] = tickers.length ? tickers.filter((t) => !INDEX_SYMBOLS.has(t) || t === "SPX") : [null];
  const [q1, g, f] = await Promise.all([
    quotes(focus),
    Promise.all(gexFor.map(gex)),
    Promise.all(flowFor.map(flow)),
  ]);
  const lines = [...q1, ...g, ...f].filter((x): x is string => Boolean(x));
  console.log(
    `[network-search] live: ${focus.join(",")} quotes ${q1.length}/${focus.length}, gex ${g.filter(Boolean).length}/${gexFor.length}, flow ${f.filter(Boolean).length}/${flowFor.length}`
  );
  if (!lines.length) return "";
  const at = new Date().toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return `LIVE market data (pulled ${at} ET; quotes may be delayed):\n${lines.join("\n")}`;
}
