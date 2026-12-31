import { createContext, useContext, useState } from "react";
import { faceUrl } from "@/lib/command-center/faces";
import { initial, tone } from "./format";
import s from "./CommandCenter.module.css";

/** Discord pictures from the feed, by a message's `who` or a trader's channel. */
export const Faces = createContext<Record<string, string>>({});

export function Avatar({ name, of, size = 34 }: { name: string; of?: string; size?: number }) {
  const face = useContext(Faces)[of ?? ""];
  const [broken, setBroken] = useState<string | null>(null);
  const px = (n: number) => `calc(var(--face, 1) * ${Math.round(n)}px)`;
  const style = { width: px(size), height: px(size), fontSize: px(size * 0.46), borderRadius: Math.max(4, Math.round(size / 9)) };
  if (face && broken !== face)
    // Discord's own picture server; next/image would only keep an old picture longer.
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions
    return <img className={s.avatar} style={style} src={faceUrl(face, size > 60 ? 256 : 128)} alt="" width={size} height={size} referrerPolicy="no-referrer" onError={() => setBroken(face)} />;
  return (
    <span className={s.avatar} style={{ ...style, background: tone(name) }} aria-hidden>
      {initial(name)}
    </span>
  );
}
