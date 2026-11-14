import { fmtPremium } from "@/lib/fmt-money";
import { fmtHeatmapStrike } from "@/lib/gex-heatmap-display";
import { GEX_KING_NODE_LABEL } from "@/lib/gex-king-node-labels";
import { flipReasonChip, type ThermalFlipReason } from "./thermal-flip-reason";

export type RegimeStripLens = "gex" | "vex" | "dex" | "charm";

export type RegimeStripSegment = {
  key: string;
  icon?: string;
  label: string;
  value: string;
  /** Hover / SR detail for chips without a numeric strike. */
  title?: string;
  /** Numeric strike for scroll-to-matrix — omitted for non-strike chips (VOL, Net GEX). */
  strike?: number | null;
  tone?: "bull" | "bear" | "flip" | "wall" | "sky" | "neutral";
  /** Intraday / vs-prior delta chip — never fabricated. */
  delta?: string | null;
  /** Delta chip's OWN color — the delta's direction, independent of the metric's absolute-level
   *  `tone` above. A metric can be net-positive (bull level) while down vs prior close (bear
   *  delta); without this field the chip borrowed the level's tone and could render a green ↓. */
  deltaTone?: "bull" | "bear" | "neutral" | null;
};

export type RegimeStripBadge = {
  emoji: string;
  text: string;
  tone: "bull" | "bear" | "sky" | "wall" | "neutral";
};

export type ThermalRegimeStripModel = {
  kicker: string;
  footnote?: string | null;
  /** Optional 0DTE / 3DTE / 7DTE wall summary line. */
  horizonLine?: string | null;
  badge: RegimeStripBadge | null;
  segments: RegimeStripSegment[];
  interpretation: string | null;
};

export type BuildThermalRegimeStripInput = {
  lens: RegimeStripLens;
  kicker: string;
  footnote?: string | null;
  spot: number;
  flip: number | null;
  /** When flip is null — explains why (net short everywhere, thin chain, etc.). */
  flipReason?: ThermalFlipReason | null;
  callWall: number | null;
  putWall: number | null;
  maxPain: number | null;
  netTotal: number;
  magnetStrike: number | null;
  /** GEX/VEX posture from server regime block. */
  gammaPosture?: "long" | "short" | null;
  vannaPosture?: "positive" | "negative" | null;
  dexPosture?: "long" | "short" | null;
  charmPosture?: "positive" | "negative" | null;
  netDelta?: string | null;
  netDeltaTone?: "bull" | "bear" | "neutral" | null;
  /** GEX-lens-only vs-prior-close deltas for the flip/wall levels — mirrors netDelta/netDeltaTone
   *  above, same server-computed `gexTileDeltas` source (GexHeatmap.tsx), omitted on every other
   *  lens (flip/walls/net-GEX are gamma concepts). */
  flipDelta?: string | null;
  flipDeltaTone?: "bull" | "bear" | "neutral" | null;
  callWallDelta?: string | null;
  callWallDeltaTone?: "bull" | "bear" | "neutral" | null;
  putWallDelta?: string | null;
  putWallDeltaTone?: "bull" | "bear" | "neutral" | null;
  /** Server regime read — used as interpretation fallback when builder cannot ground a line. */
  serverRead?: string | null;
  /** Intraday GEX migration proxy on DEX/CHARM lenses — omitted when unavailable. */
  gexShiftNet?: number | null;
  /** DTE-scoped wall summary (0DTE / 3DTE / 7DTE) — rendered below interpretation when set. */
  horizonLine?: string | null;
};

function fmtStrike(n: number): string {
  return fmtHeatmapStrike(n);
}

function fmtSignedMoney(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return fmtPremium(0);
  if (n < 0) return fmtPremium(n);
  return `+${fmtPremium(n)}`;
}

/** Arrow glyph for a signed delta chip — the chip's own sign decides direction; the arrow was
 *  previously hardcoded to "up" regardless of sign, so a negative delta (e.g. "-$3.7B") rendered
 *  as "↑-$3.7B", an up arrow glued to a decrease. */
export function deltaArrowText(delta: string): string {
  const negative = delta.startsWith("-");
  return `${negative ? "↓" : "↑"}${delta.replace(/^[+-]/, "")}`;
}

function volLabelForGamma(posture: "long" | "short" | null | undefined): string | null {
  if (posture === "long") return "SUPPRESSED";
  if (posture === "short") return "EXPANDED";
  return null;
}

function volLabelForVanna(posture: "positive" | "negative" | null | undefined): string | null {
  if (posture === "positive") return "AMPLIFYING";
  if (posture === "negative") return "FADING";
  return null;
}

/** One-line dealer read — grounded on spot, flip, posture, and optional magnet strike only. */
export function buildGexRegimeInterpretation(input: {
  flip: number | null;
  posture: "long" | "short" | null;
  magnetStrike: number | null;
  callWall: number | null;
}): string | null {
  const { flip, posture, magnetStrike, callWall } = input;
  if (flip == null || posture == null) return null;

  const parts: string[] = [];
  if (posture === "long") {
    parts.push(`Dealers remain stabilizing above ${fmtStrike(flip)}.`);
  } else {
    parts.push(`Dealers are amplifying moves below ${fmtStrike(flip)}.`);
  }

  if (magnetStrike != null) {
    parts.push(
      `${fmtStrike(magnetStrike)} is the ${GEX_KING_NODE_LABEL.toLowerCase()} (max |net γ|).`
    );
  } else if (callWall != null && posture === "long") {
    parts.push(`${fmtStrike(callWall)} is the dominant upside magnet.`);
  }

  if (posture === "long") {
    parts.push(`A loss of ${fmtStrike(flip)} changes the regime.`);
  } else {
    parts.push(`A reclaim of ${fmtStrike(flip)} changes the regime.`);
  }

  return parts.join(" ");
}

function gexBadge(posture: "long" | "short" | null | undefined): RegimeStripBadge | null {
  if (posture === "long") return { emoji: "🟢", text: "LONG GAMMA", tone: "bull" };
  if (posture === "short") return { emoji: "🔴", text: "SHORT GAMMA", tone: "bear" };
  return null;
}

function vexBadge(posture: "positive" | "negative" | null | undefined): RegimeStripBadge | null {
  if (posture === "positive") return { emoji: "🟢", text: "POSITIVE VANNA", tone: "sky" };
  if (posture === "negative") return { emoji: "🔴", text: "NEGATIVE VANNA", tone: "bear" };
  return null;
}

function dexBadge(posture: "long" | "short" | null | undefined): RegimeStripBadge | null {
  if (posture === "long") return { emoji: "🟢", text: "LONG DELTA", tone: "bull" };
  if (posture === "short") return { emoji: "🔴", text: "SHORT DELTA", tone: "bear" };
  return null;
}

function charmBadge(posture: "positive" | "negative" | null | undefined): RegimeStripBadge | null {
  if (posture === "positive") return { emoji: "🟢", text: "POSITIVE CHARM", tone: "wall" };
  if (posture === "negative") return { emoji: "🔴", text: "NEGATIVE CHARM", tone: "bear" };
  return null;
}

/** Normalizes a vs-prior-close delta string + its tone into the chip text the strip renders —
 *  shared by Net GEX/VEX/DEX/CHARM and (GEX-only) the flip/call-wall/put-wall segments. A neutral
 *  tone (unchanged level) or a "held" text suppresses the chip entirely: an unchanged level isn't
 *  worth a delta chip. */
function signedDeltaChip(
  delta: string | null | undefined,
  tone: "bull" | "bear" | "neutral" | null | undefined
): string | null {
  if (!delta || !tone || tone === "neutral") return null;
  if (delta.startsWith("+") || delta.startsWith("-")) return delta;
  if (delta === "held") return null;
  return delta;
}

function segment(
  key: string,
  label: string,
  value: string,
  opts?: Partial<Pick<RegimeStripSegment, "icon" | "tone" | "delta" | "deltaTone" | "strike" | "title">>
): RegimeStripSegment {
  return { key, label, value, ...opts };
}

/** Build the intelligence strip model for the active lens — never fabricates missing levels. */
export function buildThermalRegimeStrip(input: BuildThermalRegimeStripInput): ThermalRegimeStripModel {
  const {
    lens,
    kicker,
    footnote,
    flip,
    flipReason,
    callWall,
    putWall,
    maxPain,
    netTotal,
    magnetStrike,
    gammaPosture,
    vannaPosture,
    dexPosture,
    charmPosture,
    netDelta,
    netDeltaTone,
    flipDelta,
    flipDeltaTone,
    callWallDelta,
    callWallDeltaTone,
    putWallDelta,
    putWallDeltaTone,
    serverRead,
    gexShiftNet,
    horizonLine,
  } = input;

  const netDeltaChip = signedDeltaChip(netDelta, netDeltaTone);
  const flipDeltaChip = signedDeltaChip(flipDelta, flipDeltaTone);
  const callWallDeltaChip = signedDeltaChip(callWallDelta, callWallDeltaTone);
  const putWallDeltaChip = signedDeltaChip(putWallDelta, putWallDeltaTone);

  if (lens === "gex") {
    const badge = gexBadge(gammaPosture);
    const segments: RegimeStripSegment[] = [
      segment("netGex", "Net GEX", fmtSignedMoney(netTotal), {
        tone: netTotal >= 0 ? "bull" : "bear",
        delta: netDeltaChip,
        deltaTone: netDeltaTone ?? null,
      }),
    ];
    if (magnetStrike != null) {
      segments.push(
        segment("anchor", GEX_KING_NODE_LABEL, fmtStrike(magnetStrike), {
          icon: "🧲",
          tone: "wall",
          strike: magnetStrike,
        })
      );
    }
    if (flip != null) {
      segments.push(
        segment("flip", "Flip", fmtStrike(flip), {
          icon: "⚡",
          tone: "flip",
          strike: flip,
          delta: flipDeltaChip,
          deltaTone: flipDeltaTone ?? null,
        })
      );
    } else {
      const chip = flipReasonChip({ flip, reason: flipReason });
      if (chip) {
        segments.push(
          segment("flipReason", "γ Flip", chip.label, {
            icon: "⚡",
            tone: "neutral",
            title: chip.title,
          })
        );
      }
    }
    if (callWall != null) {
      segments.push(
        segment("callWall", "Call Wall", fmtStrike(callWall), {
          icon: "🧱",
          tone: "bull",
          strike: callWall,
          delta: callWallDeltaChip,
          deltaTone: callWallDeltaTone ?? null,
        })
      );
    }
    if (putWall != null) {
      segments.push(
        segment("putWall", "Put Wall", fmtStrike(putWall), {
          icon: "🛡",
          tone: "bear",
          strike: putWall,
          delta: putWallDeltaChip,
          deltaTone: putWallDeltaTone ?? null,
        })
      );
    }
    // Max pain is OI-gravity for the scoped front/nearest expiry — same tile the old Key Levels
    // row showed on GEX. Omitted in the first strip pass to shorten the line; members still ask for it.
    if (maxPain != null) {
      segments.push(segment("maxPain", "Max Pain", fmtStrike(maxPain), { tone: "sky", strike: maxPain }));
    }
    const vol = volLabelForGamma(gammaPosture);
    if (vol) segments.push(segment("vol", "VOL", vol, { tone: "sky" }));

    const interpretation =
      buildGexRegimeInterpretation({
        flip,
        posture: gammaPosture ?? null,
        magnetStrike,
        callWall,
      }) ??
      serverRead ??
      null;

    return { kicker, footnote, horizonLine, badge, segments, interpretation };
  }

  if (lens === "vex") {
    const badge = vexBadge(vannaPosture);
    const segments: RegimeStripSegment[] = [
      segment("netVex", "Net VEX", fmtSignedMoney(netTotal), {
        tone: netTotal >= 0 ? "sky" : "bear",
        delta: netDeltaChip,
        deltaTone: netDeltaTone ?? null,
      }),
    ];
    if (callWall != null) {
      segments.push(
        segment("posWall", "+Vanna Wall", fmtStrike(callWall), {
          icon: "🧱",
          tone: "sky",
          strike: callWall,
        })
      );
    }
    if (putWall != null) {
      segments.push(
        segment("negWall", "−Vanna Wall", fmtStrike(putWall), {
          icon: "🛡",
          tone: "wall",
          strike: putWall,
        })
      );
    }
    if (flip != null) {
      segments.push(
        segment("flip", "Vanna Flip", fmtStrike(flip), { icon: "⚡", tone: "flip", strike: flip })
      );
    }
    if (maxPain != null) {
      segments.push(
        segment("maxPain", "Max Pain", fmtStrike(maxPain), { tone: "sky", strike: maxPain })
      );
    }
    const vol = volLabelForVanna(vannaPosture);
    if (vol) segments.push(segment("vol", "VOL", vol, { tone: "sky" }));

    return { kicker, footnote, horizonLine, badge, segments, interpretation: serverRead ?? null };
  }

  if (lens === "dex") {
    const badge = dexBadge(dexPosture);
    const segments: RegimeStripSegment[] = [
      segment("netDex", "Net DEX", fmtSignedMoney(netTotal), {
        tone: netTotal >= 0 ? "flip" : "bear",
        delta: netDeltaChip,
        deltaTone: netDeltaTone ?? null,
      }),
    ];
    if (flip != null) {
      segments.push(
        segment("zero", "Delta-Zero", fmtStrike(flip), { icon: "⚡", tone: "flip", strike: flip })
      );
    }
    if (gexShiftNet != null) {
      segments.push(
        segment("gexShiftDelta", "GEX Shift Δ", fmtSignedMoney(gexShiftNet), {
          tone: gexShiftNet >= 0 ? "bull" : "bear",
        })
      );
    }
    return { kicker, footnote, horizonLine, badge, segments, interpretation: serverRead ?? null };
  }

  const badge = charmBadge(charmPosture);
  const segments: RegimeStripSegment[] = [
    segment("netCharm", "Net CHARM", fmtSignedMoney(netTotal), {
      tone: netTotal >= 0 ? "wall" : "bear",
      delta: netDeltaChip,
      deltaTone: netDeltaTone ?? null,
    }),
  ];
  if (flip != null) {
    segments.push(
      segment("zero", "Charm-Zero", fmtStrike(flip), { icon: "⚡", tone: "wall", strike: flip })
    );
  }
  if (gexShiftNet != null) {
    segments.push(
      segment("gexShiftDelta", "GEX Shift Δ", fmtSignedMoney(gexShiftNet), {
        tone: gexShiftNet >= 0 ? "bull" : "bear",
      })
    );
  }
  return { kicker, footnote, horizonLine, badge, segments, interpretation: serverRead ?? null };
}
