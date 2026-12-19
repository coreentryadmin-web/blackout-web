/** Pure ticker detection for NETWORK live-data answers. */

export const INDEX_SYMBOLS = new Set(["SPX", "NDX", "VIX", "RUT", "DJI", "XSP"]);

/** Lowercase words people type for tickers without a $ ("how's spy", "nvda flow"). */
const COMMON = new Set([
  "spx", "spy", "qqq", "iwm", "dia", "vix", "ndx", "rut", "xsp", "nvda", "tsla", "aapl", "amd", "meta", "msft", "amzn",
  "googl", "goog", "nflx", "mstr", "pltr", "smci", "avgo", "mu", "intc", "uber", "sofi",
  "rivn", "nio", "baba", "crwd", "snow", "tsm", "orcl", "jpm", "xom", "gld", "slv", "tlt",
  "uvxy", "soxl", "tqqq", "sqqq", "asts", "oklo", "rklb", "ionq", "cvna",
]);

/** Uppercase words that are not tickers in normal questions. */
const NOT_TICKERS = new Set([
  "I", "A", "AM", "PM", "ET", "EST", "PST", "UTC", "OK", "US", "USA", "AI", "IT", "IS", "ON", "OR", "AND", "THE", "FOR",
  "TO", "IN", "OF", "AT", "BY", "MY", "ME", "WE", "DO", "IF", "SO", "UP", "NO", "GM", "GN", "LOL", "ATH", "ATL",
  "EOD", "DTE", "ODTE", "OTM", "ITM", "ATM", "IV", "PNL", "PL", "GEX", "DEX", "VEX", "OI", "CEO", "CPI", "FOMC",
  "FED", "PPI", "GDP", "NFP", "BTO", "STO", "BTC", "STC", "WHO", "WHAT", "HOW", "WHY", "WHEN", "TOP", "BEST",
  "NETWORK", "BLACKOUT", "THERMAL", "HELIX", "LARGO", "VECTOR", "MERIDIAN", "DM", "LIVE", "NOW", "NEW",
]);

/** Up to `max` tickers named in a question: $nvda, NVDA, or a well-known ticker in lowercase. */
export function detectTickers(q: string, max = 3): string[] {
  const out: string[] = [];
  const add = (t: string) => {
    const u = t.toUpperCase();
    if (!out.includes(u) && out.length < max) out.push(u);
  };
  for (const m of q.matchAll(/\$([A-Za-z]{1,5})\b/g)) add(m[1]);
  // In an all-caps question every word looks like a ticker, so only trust $tags and known names.
  const shouting = q === q.toUpperCase();
  for (const m of q.matchAll(/\b([A-Za-z]{1,5})\b/g)) {
    const w = m[1];
    if (!shouting && w === w.toUpperCase() && w.length >= 2 && !NOT_TICKERS.has(w)) add(w);
    else if (COMMON.has(w.toLowerCase()) && (w === w.toLowerCase() || w === w.toUpperCase())) add(w);
  }
  return out;
}

/** Questions about the market right now, even without a ticker ("what's flow look like today?"). */
export function isMarketQuestion(q: string): boolean {
  return /\b(market|flow|tape|gex|gamma|levels?|walls?|moving|movers|price|prices|quote|vix|sweeps?|unusual|options activity|right now)\b/i.test(q);
}
