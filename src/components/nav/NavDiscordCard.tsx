"use client";

import { useEffect, useState } from "react";
import type React from "react";
import { SITE } from "@/lib/site";
import { DISCORD_FALLBACK_MEMBERS, DISCORD_FREE_CAP, freeSpotsLeft } from "@/lib/discord-invite";
import { DISCORD_ICON_PATH } from "@/components/landing/HomeCommunityRail";

/**
 * Discord card at the end of the Features menu — a compact version of the homepage Discord strip:
 * live member count, the first-500-free spots meter, and a Join button. The count is fetched when
 * the menu opens (falls back to the last known number), so it never blocks the menu.
 */
export function NavDiscordCard({ onNavigate, span = 1 }: { onNavigate?: () => void; span?: number }) {
  const [members, setMembers] = useState(DISCORD_FALLBACK_MEMBERS);
  useEffect(() => {
    let alive = true;
    fetch("/api/public/discord-members")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive && j && typeof j.members === "number" && j.members > 0) setMembers(j.members);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const left = freeSpotsLeft(members, DISCORD_FREE_CAP);
  const joined = Math.min(members, DISCORD_FREE_CAP);
  const pct = Math.min(100, Math.round((joined / DISCORD_FREE_CAP) * 100));

  return (
    <a
      role="menuitem"
      href={SITE.social.discord.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onNavigate}
      className="nav-card nav-accent-discord nav-card-discord"
      // How many of the menu's 5 columns to fill on wide screens (the rest of the last row).
      style={{ ["--dc-span" as string]: span } as React.CSSProperties}
      aria-label={`Join the BlackOut Discord free — ${left > 0 ? `${left} free spots left` : "free spots full"} (opens in a new tab)`}
    >
      <span className="ndc-top">
        <span className="ndc-chip" aria-hidden>
          <svg viewBox="0 0 24 24" width={24} height={24} fill="currentColor">
            <path d={DISCORD_ICON_PATH} />
          </svg>
        </span>
        <span className="ndc-head">
          <span className="ndc-kicker font-mono">
            <span className="ndc-live" aria-hidden />
            {members.toLocaleString("en-US")} traders inside
          </span>
          <span className="ndc-title font-syne">DISCORD IS FREE</span>
        </span>
      </span>
      <span className="ndc-sub">Free for the first {DISCORD_FREE_CAP} members. Trade talk, alerts &amp; updates.</span>
      <span className="ndc-meter" aria-hidden>
        <span className="ndc-meter-top">
          <span className="ndc-left">{left > 0 ? `${left} spots left` : "Free spots full"}</span>
          <span className="ndc-count font-mono">
            {joined} / {DISCORD_FREE_CAP}
          </span>
        </span>
        <span className="ndc-bar">
          <i style={{ width: `${pct}%` }} />
        </span>
      </span>
      <span className="ndc-join font-mono" aria-hidden>
        Join free →
      </span>
    </a>
  );
}
