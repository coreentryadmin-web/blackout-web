import { SITE } from "@/lib/site";

export type YoutubeVideo = { id: string; title: string; published: string };

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();

/** Parse a YouTube channel Atom feed into videos (newest first, as YouTube lists them). Pure. */
export function parseYoutubeFeed(xml: string, limit = 15): YoutubeVideo[] {
  const out: YoutubeVideo[] = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const e = m[1];
    const id = e.match(/<yt:videoId>([\w-]{6,20})<\/yt:videoId>/)?.[1];
    const title = e.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    const published = e.match(/<published>([^<]+)<\/published>/)?.[1] ?? "";
    if (!id || !title) continue;
    // Shorts carry /shorts/ links; they crop badly in a 16:9 carousel.
    if (/youtube\.com\/shorts\//.test(e)) continue;
    out.push({ id, title: decode(title), published });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Latest uploads from the BLACKOUT YouTube channel via its public RSS feed (no API key).
 * Cached by Next for 30 min under ISR; any failure returns [] so the homepage just hides the row.
 */
export async function readYoutubeVideos(): Promise<YoutubeVideo[]> {
  const url = `https://www.youtube.com/feeds/videos.xml?channel_id=${SITE.social.youtube.channelId}`;
  try {
    const res = await fetch(url, { next: { revalidate: 1800 }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [];
    return parseYoutubeFeed(await res.text());
  } catch {
    return [];
  }
}
