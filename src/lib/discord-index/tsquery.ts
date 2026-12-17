/** Turn free text into an OR tsquery of safe word tokens (empty string when nothing usable). */
export function toOrTsQuery(q: string): string {
  const words = q
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && w.length <= 32)
    .slice(0, 12);
  return Array.from(new Set(words)).join(" | ");
}

