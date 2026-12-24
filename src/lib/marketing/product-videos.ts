import type { DeckVideo } from "@/components/landing/product-deck/ProductDeck";

/**
 * One YouTube breakdown video per homepage product card (owner-supplied, 2026-12-24).
 * Keys are MARKETING_PRODUCTS ids. To change a card's video, swap its YouTube video id here.
 */
export const PRODUCT_VIDEO_IDS: Record<string, { id: string; title: string }> = {
  helix: { id: "wRTkD3bEfPI", title: "HELIX: Follow the Flow" },
  thermal: { id: "Bopfm_UMQTo", title: "Thermal breakdown" },
  largo: { id: "gjnxvlbJFVI", title: "Largo: Research Deeper, Trade Smarter" },
  hawk: { id: "RTLtdK2vJe8", title: "Night Hawk breakdown" },
  vector: { id: "VOSGccNzUkc", title: "Vector full breakdown" },
  meridian: { id: "KouYEJsoeDs", title: "Meridian: catalyst & event analytics" },
};

export const PRODUCT_VIDEOS: Record<string, DeckVideo> = Object.fromEntries(
  Object.entries(PRODUCT_VIDEO_IDS).map(([product, v]) => [
    product,
    { href: `https://www.youtube.com/watch?v=${v.id}`, thumb: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`, title: v.title },
  ])
);
