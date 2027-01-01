"use client";

import { useState } from "react";
import { isFund } from "@/lib/nighthawk/scan-build";

/** Alphabet's icon is a word too small to read. */
const LETTER = new Set(["GOOGL", "GOOG"]);

/** A company's icon, or its first letter when there isn't a good one. */
export function CompanyIcon({ ticker }: { ticker: string }) {
  const [bad, setBad] = useState(false);
  if (bad || LETTER.has(ticker) || isFund(ticker))
    return (
      <i className="nhc-icon nhc-letter" aria-hidden="true">
        {ticker[0]}
      </i>
    );
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/no-noninteractive-element-interactions -- already small, and served by our own route
  return <img className="nhc-icon" src={`/api/market/nighthawk/icon?t=${ticker}`} alt="" loading="lazy" width={28} height={28} onError={() => setBad(true)} />;
}
