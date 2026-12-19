/** Discord channels that carry trade posts, results and plays (regex, case-insensitive). */
export const TRADING_CHANNELS = "profit|loss|trad|alert|challenge|win|result|play|floor|monkey";

/** How far back the question is asking about. */
export function questionWindowDays(q: string): number {
  const s = q.toLowerCase();
  if (/\btoday|this morning|right now|tonight\b/.test(s)) return 1;
  if (/\byesterday\b/.test(s)) return 2;
  if (/\bthis week|past week|last week|7 days\b/.test(s)) return 7;
  if (/\bthis month|past month|last month|30 days\b/.test(s)) return 31;
  if (/\bthis year|ytd|all time|ever\b/.test(s)) return 365;
  return 30;
}

export function isTraderQuestion(q: string): boolean {
  return /\b(top|best|worst|most|leader|rank|who('s| is)|trader|results?|wins?|loss(es)?|p&?l|profits?|status|trade[sd]?|plays?|calls?|puts?)\b/i.test(q);
}


/**
 * Rewrite the model's context tags ([D12], [S3]) to the 1-based position of each source in the
 * list the page actually shows, so "[2]" in the answer points at source card 2. Tags for sources
 * that are not shown are removed.
 */
export function renumberCitations(answer: string, shownKeys: string[]): string {
  const pos = new Map(shownKeys.map((k, i) => [k, i + 1]));
  return answer
    .replace(/\[((?:[DS]\d+)(?:\s*[,–—-]\s*[DS]?\d+)*)\]/g, (_, inner: string) => {
      // "[D3]", "[D3, D4]" and ranges like "[D31–D50]" → the shown cards among them.
      const nums: string[] = [];
      for (const part of inner.split(/\s*,\s*/)) {
        const m = part.match(/^([DS])(\d+)(?:\s*[–—-]\s*[DS]?(\d+))?$/);
        if (!m) continue;
        const lo = Number(m[2]);
        const hi = m[3] ? Math.min(Number(m[3]), lo + 60) : lo;
        for (let n = lo; n <= hi; n++) {
          const p = pos.get(`${m[1]}${n}`);
          if (p && !nums.includes(`[${p}]`)) nums.push(`[${p}]`);
        }
      }
      return nums.join("");
    })
    .replace(/[ \t]+([.,;:])/g, "$1");
}

/** Every context key the answer cites, in order: [D3], [D3, S1] and [D31–D50] all count. */
export function citationKeys(answer: string): string[] {
  const out: string[] = [];
  for (const b of answer.matchAll(/\[((?:[DS]\d+)(?:\s*[,–—-]\s*[DS]?\d+)*)\]/g)) {
    for (const part of b[1].split(/\s*,\s*/)) {
      const m = part.match(/^([DS])(\d+)(?:\s*[–—-]\s*[DS]?(\d+))?$/);
      if (!m) continue;
      const lo = Number(m[2]);
      const hi = m[3] ? Math.min(Number(m[3]), lo + 60) : lo;
      for (let n = lo; n <= hi; n++) if (!out.includes(`${m[1]}${n}`)) out.push(`${m[1]}${n}`);
    }
  }
  return out;
}
