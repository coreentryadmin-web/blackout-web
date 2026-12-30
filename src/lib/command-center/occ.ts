import { buildOcc } from "@/lib/occ-symbol";
import type { Trade } from "./trades";

/** NDX's daily and weekly contracts trade under NDXP, as SPX's do under SPXW (handled by buildOcc). */
export function tradeOcc(t: Pick<Trade, "ticker" | "strike" | "side" | "expiry">): string | null {
  return t.expiry ? buildOcc(t.ticker === "NDX" ? "NDXP" : t.ticker, t.expiry, t.side, t.strike) : null;
}
