"use client";

// Slim icon rail for switching between systems — the left-rail piece of the X Ads
// Manager reference the Night Hawk reskin (#3081) was built from. Desktop-only
// (hidden below 1024px via .desk-sidebar's CSS, see globals.css) so it never
// touches the mobile chrome, which already has its own navigation (Nav's hamburger
// menu + IosAppTabBar) — this is additive for wide viewports only, not a
// replacement for either. Reads Nav's DESK_NAV_LINKS data (via the dependency-free
// desk-nav-links.ts module, not Nav.tsx itself) so the two navs can never drift
// into listing different systems.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { clsx } from "clsx";
import { ProductMark, NAV_TO_MARK, type MarkProduct } from "@/components/marks/ProductMark";
import { toolKeyForHref, type ToolKey } from "@/lib/tool-access";
import { DESK_NAV_LINKS } from "@/lib/desk-nav-links";
import { NetworkIcon } from "@/components/search/NetworkIcon";
import { CommandIcon } from "@/components/command-center/CommandIcon";
import type React from "react";
import { SITE } from "@/lib/site";
import { DISCORD_ICON_PATH } from "@/components/landing/HomeCommunityRail";

// desk-nav-links.ts's DeskNavLink carries `sub`/`adminOnly` (Nav.tsx's mega-menu needs them);
// the rail only ever shows href/label/accent. It has no admin context, so adminOnly (hidden)
// desks are left off the rail entirely; admins still reach them from the Features menu.
/** Each product's own color — the same colors as the Features menu cards and homepage cards. */
const RAIL_GLOW: Record<string, string> = {
  "/flows": "#a855f7",
  "/heatmap": "#ff7a1a",
  "/terminal": "#38bdf8",
  "/nighthawk": "#ef2b2b",
  "/vector": "#3d6bff",
  "/meridian": "#aeb6c4",
  "/search": "#2fd58c",
  "/command-center": "#dcb95a",
};
/** Short label printed under each rail icon. */
const RAIL_SHORT: Record<string, string> = {
  "/flows": "HELIX",
  "/heatmap": "THERMAL",
  "/terminal": "LARGO",
  "/nighthawk": "HAWK",
  "/vector": "VECTOR",
  "/meridian": "MERIDIAN",
  "/search": "NETWORK",
};
const glowStyle = (href: string) => ({ ["--rail-glow" as string]: RAIL_GLOW[href] ?? "#00d9a3" }) as React.CSSProperties;

const RAIL_LINKS = DESK_NAV_LINKS.filter((l) => !l.adminOnly && !l.hidden).map(({ href, label, accent }) => ({ href, label, accent }));

export function DeskSidebar({ lockedTools = [], showNetwork = false }: { lockedTools?: ToolKey[]; showNetwork?: boolean }) {
  const path = usePathname();

  return (
    <nav className="desk-sidebar" aria-label="Switch system">
      <ul className="desk-sidebar-list">
        {RAIL_LINKS.map((link) => {
          const active = path.startsWith(link.href);
          const key = toolKeyForHref(link.href);
          const locked = key != null && lockedTools.includes(key);
          const mark: MarkProduct | undefined = NAV_TO_MARK[link.accent] as MarkProduct | undefined;
          return (
            <li key={link.href}>
              <Link
                href={link.href}
                className={clsx("desk-sidebar-item", active && "is-active", locked && "is-locked")}
                style={glowStyle(link.href)}
                aria-current={active ? "page" : undefined}
                title={link.label}
              >
                <span className="desk-sidebar-icon" aria-hidden>
                  {link.href === "/meridian" ? (
                    <span className="meridian-mark text-[1.5rem]">✦</span>
                  ) : mark ? (
                    <ProductMark product={mark} size={34} animated={false} />
                  ) : null}
                </span>
                <span className="desk-sidebar-label">{RAIL_SHORT[link.href] ?? link.label}</span>
                <span className="desk-sidebar-tooltip">{link.label}</span>
              </Link>
            </li>
          );
        })}
        {showNetwork && (
          <li key="/search">
            <Link
              href="/search"
              className={clsx("desk-sidebar-item", path.startsWith("/search") && "is-active")}
              style={glowStyle("/search")}
              aria-current={path.startsWith("/search") ? "page" : undefined}
              title="NETWORK"
            >
              <span className="desk-sidebar-icon" aria-hidden>
                <NetworkIcon size={32} />
              </span>
              <span className="desk-sidebar-label">NETWORK</span>
              <span className="desk-sidebar-tooltip">NETWORK</span>
            </Link>
          </li>
        )}
        {showNetwork && (
          <li key="/command-center">
            <Link
              href="/command-center"
              className={clsx("desk-sidebar-item", path.startsWith("/command-center") && "is-active")}
              style={glowStyle("/command-center")}
              aria-current={path.startsWith("/command-center") ? "page" : undefined}
              title="Command Center"
            >
              <span className="desk-sidebar-icon" aria-hidden>
                <CommandIcon size={30} />
              </span>
              <span className="desk-sidebar-label">COMMAND</span>
              <span className="desk-sidebar-tooltip">Command Center</span>
            </Link>
          </li>
        )}
        <li className="desk-sidebar-sep" aria-hidden />
        <li key="discord">
          <a
            href={SITE.social.discord.url}
            target="_blank"
            rel="noopener noreferrer"
            className="desk-sidebar-item desk-sidebar-discord"
            style={{ ["--rail-glow" as string]: "#5865f2" } as React.CSSProperties}
            title="Discord (free)"
            aria-label="Join the BlackOut Discord (free, opens in a new tab)"
          >
            <span className="desk-sidebar-icon" aria-hidden>
              <svg viewBox="0 0 24 24" width={28} height={28} fill="currentColor">
                <path d={DISCORD_ICON_PATH} />
              </svg>
            </span>
            <span className="desk-sidebar-label">DISCORD</span>
            <span className="desk-sidebar-tooltip">Discord · free</span>
          </a>
        </li>
      </ul>
    </nav>
  );
}

export default DeskSidebar;
