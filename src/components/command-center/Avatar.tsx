import { initial, tone } from "./format";
import s from "./CommandCenter.module.css";

export function Avatar({ name }: { name: string }) {
  return (
    <span className={s.avatar} style={{ background: tone(name) }} aria-hidden>
      {initial(name)}
    </span>
  );
}
