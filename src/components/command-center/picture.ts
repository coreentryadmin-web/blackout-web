import { score } from "@/lib/command-center/day";
import type { Trade } from "@/lib/command-center/trades";
import { contract, longDay, pct } from "./format";

const SIZE = 1080;
const PAD = 64;
const ROWS = 8;

/** The day's rows: the best and the worst when there are too many, so losses are never the ones left out. */
export function pictureRows(trades: Trade[], day: string): { rows: Trade[]; more: number } {
  const all = score(trades, day).ended.filter((t) => t.pct != null || t.outcome);
  const worth = (t: Trade) => t.pct ?? (t.outcome === "win" ? 0.01 : -0.01);
  const sorted = [...all].sort((a, b) => worth(b) - worth(a));
  if (sorted.length <= ROWS) return { rows: sorted, more: 0 };
  const losses = Math.min(3, sorted.filter((t) => worth(t) < 0).length);
  return { rows: [...sorted.slice(0, ROWS - losses), ...(losses ? sorted.slice(-losses) : [])], more: sorted.length - ROWS };
}

/** Draws the day as a square picture and downloads it. */
export async function savePicture(trades: Trade[], day: string, font: string): Promise<boolean> {
  const { rows, more } = pictureRows(trades, day);
  const { won, lost } = score(trades, day);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const c = canvas.getContext("2d");
  if (!c) return false;
  await document.fonts.ready;
  const text = (v: string, x: number, y: number, size: number, weight: number, right = false, wide = false) => {
    c.font = `${weight} ${size}px ${font}`;
    c.fontStretch = wide ? "expanded" : "normal";
    c.letterSpacing = wide ? `${-size * 0.04}px` : "0px";
    c.textAlign = right ? "right" : "left";
    c.fillText(v, x, y);
  };
  c.fillStyle = "#dcb95a";
  c.fillRect(0, 0, SIZE, SIZE);
  c.fillStyle = "#0b0a07";
  text("BLACKOUT", PAD, 88, 36, 900, false, true);
  text(longDay(day), SIZE - PAD, 88, 28, 700, true);
  text(`${won} won,`, PAD - 4, 220, 138, 900, false, true);
  text(`${lost} lost`, PAD - 4, 344, 138, 900, false, true);
  const step = Math.min(70, 560 / Math.max(1, rows.length));
  rows.forEach((t, i) => {
    const y = 394 + i * step;
    c.fillRect(PAD, y, SIZE - PAD * 2, 2);
    const base = y + step / 2 + 14;
    text(contract(t), PAD, base, 36, 800, false, true);
    text(t.trader, 800, base, 26, 600, true);
    text(t.pct != null ? pct(t.pct) : t.outcome === "win" ? "Win" : "Loss", SIZE - PAD, base, 38, 900, true, true);
  });
  text(`${more ? `And ${more} more. ` : ""}Options are risky.`, PAD, SIZE - 74, 21, 500);
  text("Past results don't predict the next trade.", PAD, SIZE - 46, 21, 500);
  text("blackouttrades.com", SIZE - PAD, SIZE - 46, 28, 800, true);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) return false;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `blackout-${day}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return true;
}
