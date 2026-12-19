export type ScreenshotRead = {
  is_pnl: boolean;
  percent: number | null;
  dollars: number | null;
  outcome: "win" | "loss" | "unknown";
  tickers: string[];
  /** One short line describing what the image shows (any image, not just P&L). */
  summary: string | null;
};

export function parseRead(text: string | null): ScreenshotRead | null {
  if (!text) return null;
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]) as Partial<ScreenshotRead>;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const outcome = j.outcome === "win" || j.outcome === "loss" ? j.outcome : "unknown";
    return {
      is_pnl: j.is_pnl === true,
      percent: num(j.percent),
      dollars: num(j.dollars),
      outcome,
      tickers: Array.isArray(j.tickers) ? j.tickers.filter((t): t is string => typeof t === "string").map((t) => t.toUpperCase()).slice(0, 3) : [],
      summary: typeof j.summary === "string" && j.summary.trim() ? j.summary.replace(/\s+/g, " ").trim().slice(0, 160) : null,
    };
  } catch {
    return null;
  }
}
