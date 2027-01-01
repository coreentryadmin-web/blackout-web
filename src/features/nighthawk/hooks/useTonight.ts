"use client";
// The evening edition, pinned at the top of Night Hawk on every tab so members never have to find it
// behind a toggle: "Tonight's plays" until the day they are for, "Today's plays" once it comes. Reads the same /api/market/nighthawk/edition payload the
// Evening tab renders; shows nothing until an edition with plays exists.
import useSWR from "swr";
import { fetchNightHawkEdition } from "@/lib/api";
import { useLegacyOptionMarks } from "@/features/nighthawk/command-deck/use-legacy-option-marks";
import { publishedAtRef, resolveLegacyPlayOcc } from "@/features/nighthawk/lib/legacy-play-contract";
import type { NightHawkEdition, PlaybookPlay } from "@/features/nighthawk/lib/types";

function dayLabel(ymd: string | null | undefined): string {
  if (!ymd) return "";
  const d = new Date(`${ymd}T12:00:00Z`);
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
}

const nums = (s: string | number | null | undefined) => (String(s ?? "").replace(/,(?=\d{3})/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map(Number);

/** The play's share-price levels as numbers, or null when the edition didn't give all three. */
export function playLevels(p: PlaybookPlay): { stop: number; target: number; low: number; high: number } | null {
  const [stop] = nums(p.stop);
  const [target] = nums(p.target);
  const entry = nums(p.entry_range);
  if (!stop || !target || stop === target || !entry.length) return null;
  return { stop, target, low: Math.min(...entry), high: Math.max(...entry) };
}

export type Tonight = { title: string; day: string; ymd: string | null; plays: { p: PlaybookPlay; now: number | null }[]; published: string | null | undefined };

/** A slow read answers "degraded" with no plays. That means "don't know yet", never "there are none". */
export const editionUnknown = (d: Pick<NightHawkEdition, "available" | "degraded"> | undefined): boolean => !d || (!d.available && d.degraded === true);
export const editionRefreshMs = (d: NightHawkEdition | undefined): number => (editionUnknown(d) ? 3_000 : 120_000);

/** The evening edition, ready to show. `tonight` is null until one with plays exists; `checking` is true while we can't tell. */
export function useTonight(): { tonight: Tonight | null; checking: boolean } {
  const { data } = useSWR<NightHawkEdition>("nighthawk-edition", () => fetchNightHawkEdition(), { refreshInterval: editionRefreshMs });
  const checking = editionUnknown(data);
  const plays = (data?.plays ?? []).filter((p) => !(p as { pulled?: boolean }).pulled).slice(0, 5);
  const day = data?.served_for ?? data?.edition_for ?? null;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  // Before the day they are for, there is nothing to follow yet.
  const started = day != null && day <= today;
  const occs = plays.map((p) => resolveLegacyPlayOcc(p.ticker, p.options_play, publishedAtRef(data?.published_at)));
  const marks = useLegacyOptionMarks(occs.filter((o): o is string => o != null), day === today);
  if (!data?.available || plays.length === 0) return { tonight: null, checking };
  const tonight: Tonight = {
    title: !started ? "Tonight's plays" : day === today ? "Today's plays" : "Last plays",
    day: dayLabel(day),
    ymd: day,
    plays: plays.map((p, i) => ({ p, now: marks.get(occs[i] ?? "")?.mark ?? null })),
    published: data.published_at,
  };
  return { tonight, checking };
}
