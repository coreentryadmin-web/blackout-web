/**
 * Dominant "accent" color of an avatar, for the card banner. Reads a tiny downscaled copy in a
 * canvas, ignores near-gray / near-black / near-white pixels, averages the rest weighted by
 * saturation, then lifts it so dark avatars still give a visible banner. Null when the image
 * can't be read (CORS) or has no color.
 */
export function avatarAccent(img: HTMLImageElement): string | null {
  try {
    const n = 24;
    const c = document.createElement("canvas");
    c.width = n;
    c.height = n;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, n, n);
    const d = ctx.getImageData(0, 0, n, n).data;
    return accentFromPixels(d);
  } catch {
    return null;
  }
}

export function accentFromPixels(d: ArrayLike<number>): string | null {
  let r = 0, g = 0, b = 0, w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const R = d[i] / 255, G = d[i + 1] / 255, B = d[i + 2] / 255, A = d[i + 3] / 255;
    if (A < 0.5) continue;
    const max = Math.max(R, G, B), min = Math.min(R, G, B);
    const l = (max + min) / 2;
    const sat = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    if (sat < 0.25 || l < 0.12 || l > 0.9) continue;
    r += R * sat; g += G * sat; b += B * sat; w += sat;
  }
  if (w === 0) return null;
  r /= w; g /= w; b /= w;
  // lift: scale so the brightest channel reaches ~0.85
  const k = 0.85 / Math.max(r, g, b, 0.01);
  const hx = (v: number) => Math.round(Math.min(1, v * k) * 255).toString(16).padStart(2, "0");
  return `#${hx(r)}${hx(g)}${hx(b)}`;
}
