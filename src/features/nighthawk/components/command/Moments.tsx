"use client";

import type { ReactNode } from "react";

export type Moment = { label: string; value: ReactNode; note: string; tone: "up" | "dn" | "hawk" | "flat"; ticker: string };

/** The day's headlines in big type. Each one opens its name in the chart. */
export function Moments({ list, onPick }: { list: Moment[]; onPick: (ticker: string) => void }) {
  return (
    <div className="nhc-moments">
      {list.map((m) => (
        <button key={m.label} type="button" className={`nhc-moment nhc-m-${m.tone}`} onClick={() => onPick(m.ticker)}>
          <small>{m.label}</small>
          <strong>{m.value}</strong>
          <span>{m.note}</span>
        </button>
      ))}
    </div>
  );
}
