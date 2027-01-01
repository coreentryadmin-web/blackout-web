import { isFund } from "./scan-build";
import { polygonReadRaw, polygonRestApiKey, polygonRestBase } from "@/lib/providers/polygon";

const RADAR = new Set(["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA"]);
const TYPES = /^image\/(png|jpeg|webp|svg\+xml)$/;
const MAX_BYTES = 512 * 1024;
const RETRY_MS = 10 * 60_000;

export type Icon = { bytes: Uint8Array; type: string };
const kept = new Map<string, Icon>();
const failed = new Map<string, number>();
const inflight = new Map<string, Promise<Icon | null>>();

/** The picture's address, but only when it lives on the provider itself: our key goes along with the request. */
export function iconUrl(raw: unknown, base: string): URL | null {
  try {
    const url = new URL(String(raw));
    const home = new URL(base);
    return url.protocol === "https:" && (url.host === home.host || url.host === "api.polygon.io" || url.host === "api.massive.com") ? url : null;
  } catch {
    return null;
  }
}

async function load(t: string): Promise<Icon | null> {
  const got = await polygonReadRaw<{ results?: { branding?: { icon_url?: string; logo_url?: string } } }>(`/v3/reference/tickers/${t}`);
  const url = iconUrl(got.results?.branding?.icon_url ?? got.results?.branding?.logo_url, polygonRestBase());
  if (!url) return null;
  url.searchParams.set("apiKey", polygonRestApiKey());
  const res = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6_000) });
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!res.ok || !TYPES.test(type)) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.length > 0 && bytes.length <= MAX_BYTES ? { bytes, type } : null;
}

/** Only companies in today's scan, so the route can't be used to walk the provider. Loaded late: the scan pulls in the database. */
async function scanned(t: string): Promise<boolean> {
  if (RADAR.has(t)) return true;
  const { getMarketScan } = await import("./scan");
  return (await getMarketScan()).names.some((n) => n.ticker === t && !n.fund);
}

/** A scanned company's icon. Kept for the life of the server; a failure is not asked again for ten minutes. */
export async function companyIcon(raw: string): Promise<Icon | null> {
  const t = raw.trim().toUpperCase();
  if (!/^[A-Z]{1,5}$/.test(t) || isFund(t)) return null;
  const have = kept.get(t);
  if (have) return have;
  if (Date.now() - (failed.get(t) ?? 0) < RETRY_MS || !(await scanned(t).catch(() => false))) return null;
  let run = inflight.get(t);
  if (!run) {
    run = load(t)
      .catch(() => null)
      .then((icon) => {
        if (icon) kept.set(t, icon);
        else failed.set(t, Date.now());
        return icon;
      })
      .finally(() => inflight.delete(t));
    inflight.set(t, run);
  }
  return run;
}
