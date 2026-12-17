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

