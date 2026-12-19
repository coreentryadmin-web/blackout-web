/**
 * Pure stats for NETWORK trader cards, computed from what members posted in Discord.
 * Everything here is an estimate from free-text posts: contracts are parsed from patterns like
 * "SPX 6050C" / "IWM 274P", results from "+55%" / "-22%" / "+$4,497", wins/losses from those
 * plus ✅/❌ and "stopped".
 */
export type TraderMsg = {
  author_id: string;
  author_name: string;
  channel_name: string;
  content: string;
  created_at: string;
  /** AI read of an attached P&L screenshot, when there is one. */
  image_read?: { is_pnl: boolean; percent: number | null; dollars: number | null; outcome: "win" | "loss" | "unknown"; tickers: string[] } | null;
};

export type TraderStats = {
  authorId: string;
  name: string;
  posts: number;
  postsToday: number;
  topChannel: string;
  tickers: string[];
  callsPct: number | null;
  wins: number;
  losses: number;
  winPct: number | null;
  best: string | null;
  latest: string | null;
  spark: number[];
  score: number;
};

const CONTRACT_RE = /\$?\b([A-Z]{1,5})\s+\$?(\d{1,5}(?:\.\d+)?)\s?([CP])\b/g;
const PCT_RE = /(^|[\s(])([+\-−])\s?(\d{1,4}(?:\.\d+)?)\s?%/g;
const MONEY_RE = /\+\s?\$\s?([\d,]+(?:\.\d+)?)/g;
const WIN_RE = /✅|\bwin(s|ner)?\b|\bprinted\b/i;
const LOSS_RE = /❌|\bstopped( out)?\b|\bloss\b|\bL\b/i;
const NOT_TICKERS = new Set(["BTO", "STO", "BTC", "STC", "ITM", "OTM", "ATM", "DTE", "EOD", "ENTRY", "EXIT", "TRIM", "OPEN", "CLOSED", "AVG", "ADD", "THE", "AND", "FOR"]);

export function parsePost(content: string) {
  const contracts: { ticker: string; side: "C" | "P" }[] = [];
  for (const m of content.matchAll(CONTRACT_RE)) {
    if (NOT_TICKERS.has(m[1])) continue;
    contracts.push({ ticker: m[1], side: m[3] as "C" | "P" });
  }
  const pcts: number[] = [];
  for (const m of content.matchAll(PCT_RE)) {
    const v = Number(m[3]);
    if (Number.isFinite(v)) pcts.push(m[2] === "+" ? v : -v);
  }
  const money: number[] = [];
  for (const m of content.matchAll(MONEY_RE)) {
    const v = Number(m[1].replace(/,/g, ""));
    if (Number.isFinite(v)) money.push(v);
  }
  const win = pcts.some((p) => p > 0) || money.length > 0 || WIN_RE.test(content);
  const loss = pcts.some((p) => p < 0) || LOSS_RE.test(content);
  return { contracts, pcts, money, win: win && !(loss && !pcts.some((p) => p > 0)), loss: loss && !pcts.some((p) => p > 0) };
}

export function computeTraderStats(msgs: TraderMsg[], now = new Date(), sparkDays = 10): TraderStats[] {
  const dayKey = (d: Date) => d.toISOString().slice(0, 10);
  const today = dayKey(now);
  const by = new Map<string, TraderMsg[]>();
  for (const m of msgs) {
    const arr = by.get(m.author_id) ?? [];
    arr.push(m);
    by.set(m.author_id, arr);
  }
  const out: TraderStats[] = [];
  for (const [authorId, list] of by) {
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    const tickerCount = new Map<string, number>();
    const channelCount = new Map<string, number>();
    let calls = 0, puts = 0, wins = 0, losses = 0, bestPct = -Infinity, bestMoney = 0, postsToday = 0;
    let latest: string | null = null;
    const spark = new Array(sparkDays).fill(0);
    for (const m of list) {
      const p = parsePost(m.content);
      const img = m.image_read;
      if (img?.is_pnl) {
        if (img.percent != null) p.pcts.push(img.percent);
        if (img.dollars != null && img.dollars > 0) p.money.push(img.dollars);
        if (img.outcome === "win" || (img.percent ?? 0) > 0 || (img.dollars ?? 0) > 0) p.win = true;
        if (img.outcome === "loss" && !p.win) p.loss = true;
        for (const t of img.tickers) if (!p.contracts.some((c) => c.ticker === t)) tickerCount.set(t, (tickerCount.get(t) ?? 0) + 1);
      }
      for (const c of p.contracts) {
        tickerCount.set(c.ticker, (tickerCount.get(c.ticker) ?? 0) + 1);
        if (c.side === "C") calls++; else puts++;
      }
      if (p.win) wins++;
      if (p.loss) losses++;
      for (const v of p.pcts) if (v > bestPct) bestPct = v;
      for (const v of p.money) if (v > bestMoney) bestMoney = v;
      channelCount.set(m.channel_name, (channelCount.get(m.channel_name) ?? 0) + 1);
      const d = new Date(m.created_at);
      if (dayKey(d) === today) postsToday++;
      const ago = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
      if (ago >= 0 && ago < sparkDays) spark[sparkDays - 1 - ago]++;
      if (!latest && m.content.trim().length >= 15) latest = m.content.replace(/\s+/g, " ").trim().slice(0, 140);
    }
    const tickers = [...tickerCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);
    const topChannel = [...channelCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    const decided = wins + losses;
    const best = bestPct > 0 ? `+${Math.round(bestPct)}%` : bestMoney > 0 ? `+$${Math.round(bestMoney).toLocaleString("en-US")}` : null;
    out.push({
      authorId,
      name: list[0].author_name,
      posts: list.length,
      postsToday,
      topChannel,
      tickers,
      callsPct: calls + puts ? Math.round((calls / (calls + puts)) * 100) : null,
      wins,
      losses,
      winPct: decided >= 3 ? Math.round((wins / decided) * 100) : null,
      best,
      latest,
      spark,
      score: wins * 3 + list.length,
    });
  }
  return out.sort((a, b) => b.score - a.score);
}
