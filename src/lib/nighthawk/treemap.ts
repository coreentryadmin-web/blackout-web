export type Tile<T> = { item: T; x: number; y: number; w: number; h: number };

/** Squarified treemap: every tile's area is its share of the total, kept as close to square as possible. Input must be largest first. */
export function treemap<T>(items: T[], value: (t: T) => number, width: number, height: number): Tile<T>[] {
  const live = items.filter((t) => value(t) > 0);
  const total = live.reduce((s, t) => s + value(t), 0);
  if (!(total > 0) || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const out: Tile<T>[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let row: { item: T; area: number }[] = [];
  const worst = (r: { area: number }[], side: number) => {
    const sum = r.reduce((s, c) => s + c.area, 0);
    return Math.max(...r.map((c) => Math.max((side * side * c.area) / (sum * sum), (sum * sum) / (side * side * c.area))));
  };
  const flush = () => {
    const sum = row.reduce((s, c) => s + c.area, 0);
    const tall = w >= h;
    const thick = sum / (tall ? h : w);
    let at = 0;
    for (const c of row) {
      const len = c.area / thick;
      out.push(tall ? { item: c.item, x, y: y + at, w: thick, h: len } : { item: c.item, x: x + at, y, w: len, h: thick });
      at += len;
    }
    if (tall) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    row = [];
  };
  for (const item of live) {
    const next = { item, area: value(item) * scale };
    const side = Math.min(w, h);
    if (row.length && worst([...row, next], side) > worst(row, side)) flush();
    row.push(next);
  }
  if (row.length) flush();
  return out;
}
