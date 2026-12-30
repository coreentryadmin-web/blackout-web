import { fetchOption5MinBars } from "@/lib/providers/polygon";
import { etDay } from "./parse-alert";
import type { Trade } from "./trades";
import { tradeOcc } from "./occ";

export type Mark = {
  /** Last traded price of this exact contract, and when. Delayed by the data plan. */
  price: number;
  at: string;
  /** Highest price since the alert. */
  high: number;
  spark: number[];
};

export function markFrom(bars: { t?: number; h: number; c: number }[], openedAt: string): Mark | null {
  const from = Date.parse(openedAt) - 300_000;
  const since = bars.filter((b): b is { t: number; h: number; c: number } => b.t != null && b.t > from && Number.isFinite(b.c) && Number.isFinite(b.h));
  const last = since.at(-1);
  if (!last) return null;
  const step = Math.max(1, Math.ceil(since.length / 60));
  return {
    price: last.c,
    at: new Date(last.t + 300_000).toISOString(),
    high: Math.max(...since.map((b) => b.h)),
    spark: since.filter((_, i) => i % step === 0 || i === since.length - 1).map((b) => b.c),
  };
}

/** Prices for trades still open. A contract that can't be priced is left out, never guessed. */
export async function fetchMarks(trades: Trade[], now = Date.now()): Promise<Record<string, Mark>> {
  const out: Record<string, Mark> = {};
  const open = trades.filter((t) => t.status === "open" && t.expiry).slice(0, 24);
  const today = etDay(now);
  for (let i = 0; i < open.length; i += 4) {
    await Promise.all(
      open.slice(i, i + 4).map(async (t) => {
        const occ = tradeOcc(t);
        if (!occ) return;
        try {
          const m = markFrom(await fetchOption5MinBars(occ, etDay(t.openedAt), today), t.openedAt);
          if (m) out[t.id] = m;
        } catch (e) {
          console.warn(`[command-center] no price for ${occ}:`, e instanceof Error ? e.message : e);
        }
      })
    );
  }
  return out;
}
