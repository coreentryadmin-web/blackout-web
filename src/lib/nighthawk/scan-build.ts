/** Pure builders for the Night Hawk market scan: every name with big option trades this session. */
import { leanOf, type Lean, type RadarFlowRow, type RadarSignal } from "./radar-build";

/** Weekly and PM-settled roots trade under their own symbol but are the same index. */
const ROOT: Record<string, string> = { SPXW: "SPX", NDXP: "NDX", RUTW: "RUT", VIXW: "VIX", XSPW: "XSP" };
export const rootOf = (ticker: string) => ROOT[ticker.toUpperCase()] ?? ticker.toUpperCase();

export const INDEXES = new Set(["SPX", "NDX", "RUT", "VIX", "XSP", "DJX", "OEX"]);
/** Funds are ranked apart from companies: index hedging would bury every stock on the page. */
const FUNDS = new Set(
  (
    "SPY QQQ IWM DIA VOO VTI IVV RSP QQQM MDY TLT IEF SHY LQD HYG JNK AGG BND TMF TBT GLD SLV GDX GDXJ IAU USO BNO UNG UCO " +
    "XLF XLE XLK XLV XLI XLP XLY XLU XLB XLC XLRE XBI XRT XOP XHB XME KRE KBE ITB IYR VNQ SMH SOXX SOXL SOXS IGV ARKK ARKG ARKW " +
    "TQQQ SQQQ UPRO SPXL SPXS SPXU SSO SDS QLD QID TNA TZA UVXY UVIX SVIX SVXY VXX VIXY LABU LABD FAS FAZ NUGT DUST BOIL KOLD " +
    "IBIT FBTC GBTC BITO BITX ETHA ETHE ETHU EEM EFA FXI KWEB ASHR YINN YANG EWZ EWY EWJ EWT INDA VWO KORU NVDL NVDX NVDU TSLL TSLQ TSLZ " +
    "MSTU MSTX MSTZ CONL AMDL GGLL METU AAPU MSFU PLTU SMCX MUU SNDQ NAIL URA URNM LIT TAN ICLN JETS HACK CIBR BOTZ AIQ COPX REMX DBA DBC CORN WEAT FXE UUP GDXU AGQ UGL SPCX"
  ).split(" ")
);
// SPCX is a company on this tape, not the old fund that shared its symbol.
FUNDS.delete("SPCX");
export const isFund = (root: string) => INDEXES.has(root) || FUNDS.has(root);

/** Fifteen-minute slots in a session. */
export const SLOTS = 26;

export type ScanTrade = { ticker: string; contract: string; expiry: string; usd: number; lean: Lean; at: string };
export type ScanName = {
  ticker: string;
  fund: boolean;
  price: number | null;
  change_pct: number | null;
  /** Money in its big option trades this session. */
  usd: number;
  trades: number;
  /** The part whose direction could be read. */
  bull: number;
  bear: number;
  /** This session next to an ordinary full day for this name. Null without enough history. */
  times: number | null;
  top: ScanTrade;
  /** Bullish minus bearish dollars in each 15-minute slot. */
  pulse: number[];
};
export type ScanPayload = {
  session_date: string;
  as_of: string;
  trades: number;
  usd: number;
  bull: number;
  bear: number;
  names: ScanName[];
  /** The latest big trades across the whole market, newest first. */
  latest: RadarSignal[];
};

export type Quote = { price: number; change_pct: number | null };

/** A name has to normally trade at least this much for "times normal" to mean something. */
const NORMAL_FLOOR = 100_000;
const contractOf = (r: RadarFlowRow) => `${r.strike}${r.option_type.toLowerCase().startsWith("c") ? "C" : "P"}`;

export function buildScan(
  rows: RadarFlowRow[],
  openMs: number,
  normal: Record<string, number>,
  quotes: Record<string, Quote | null | undefined>
): Omit<ScanPayload, "session_date" | "as_of" | "latest"> {
  const by = new Map<string, ScanName>();
  const contracts = new Map<string, ScanTrade>();
  const total = { trades: 0, usd: 0, bull: 0, bear: 0 };
  for (const r of rows) {
    const at = r.event_at || r.alerted_at;
    const ms = Date.parse(at);
    if (!(r.premium > 0) || !Number.isFinite(ms) || !r.ticker) continue;
    const ticker = rootOf(r.ticker);
    const lean = leanOf(r);
    // One contract hit many times in the same slot is one trade to a reader.
    const slot = Math.max(0, Math.min(SLOTS - 1, Math.floor((ms - openMs) / 900_000)));
    const key = [ticker, contractOf(r), r.expiry, lean, slot].join();
    const had = contracts.get(key);
    const trade = had ?? { ticker, contract: contractOf(r), expiry: r.expiry, usd: 0, lean, at };
    trade.usd += r.premium;
    if (at > trade.at) trade.at = at;
    if (!had) contracts.set(key, trade);

    let n = by.get(ticker);
    if (!n) by.set(ticker, (n = { ticker, fund: isFund(ticker), price: null, change_pct: null, usd: 0, trades: 0, bull: 0, bear: 0, times: null, top: trade, pulse: new Array<number>(SLOTS).fill(0) }));
    n.usd += r.premium;
    n.trades += 1;
    if (trade.usd > n.top.usd) n.top = trade;
    total.usd += r.premium;
    total.trades += 1;
    if (lean === "bull") {
      n.bull += r.premium;
      n.pulse[slot] += r.premium;
      total.bull += r.premium;
    } else if (lean === "bear") {
      n.bear += r.premium;
      n.pulse[slot] -= r.premium;
      total.bear += r.premium;
    }
  }
  for (const n of by.values()) {
    const q = quotes[n.ticker];
    if (q && q.price > 0) Object.assign(n, { price: q.price, change_pct: q.change_pct });
    const usual = normal[n.ticker];
    if (usual > 0) n.times = Number((n.usd / Math.max(usual, NORMAL_FLOOR)).toFixed(1));
  }
  return { ...total, names: [...by.values()].sort((a, b) => b.usd - a.usd) };
}

/** Bullish share of the money whose side is known, 0-100. Null when almost none of it is. */
export function bullShare(n: { usd: number; bull: number; bear: number }): number | null {
  const sided = n.bull + n.bear;
  return sided > 0 && sided >= n.usd * 0.15 ? Math.round((n.bull / sided) * 100) : null;
}
