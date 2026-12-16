import Link from "next/link";
import { NavAuthLinks } from "./NavAuthLinks";
import { MarketingMobileNav, type MarketingNavLink } from "./MarketingMobileNav";

// Anchors must match the real section ids in RedesignHome:
// #protocol = "Identify. Validate. Execute." (the platform process)
// #modules  = "<N> products. One edge." (the product carousel) — headline is
//             dynamic (manifestModulesHeadline(), product-manifest.ts), scaling
//             with the live product count, not a fixed number in a literal string.
export const MARKETING_NAV_LINKS: MarketingNavLink[] = [
  { href: "/#protocol", label: "Platform" },
  { href: "/#modules", label: "Products" },
  { href: "/tools/gamma-snapshot", label: "Free Tool" },
  { href: "/learn", label: "Learn" },
  { href: "/faq", label: "FAQ" },
  { href: "/pricing", label: "Pricing", iosHide: true },
];

export function StaticMarketingNav({ signedIn = false }: { signedIn?: boolean }) {
  return (
    <header className="mkt-nav">
      <div className="mkt-nav-inner">
        <div className="flex items-center gap-3">
          <Link href="/" prefetch={false} className="mkt-wordmark font-anton">
            BLACKOUT
          </Link>
          {/* $NETWORK coin partner link — external, new tab. Hidden in the iOS app shell
              and below sm, where the wordmark + mobile menu already fill the bar. */}
          <a
            href="https://www.networkyournetworth.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="hide-in-ios-app hidden shrink-0 items-center gap-2 rounded-md border border-[#a3e635]/40 bg-[#a3e635]/[0.06] px-3 py-1.5 font-syne text-[11px] font-bold uppercase tracking-[0.14em] text-[#a3e635] no-underline transition-colors hover:border-[#a3e635]/70 hover:bg-[#a3e635]/[0.12] sm:inline-flex"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[#a3e635] shadow-[0_0_6px_#a3e635]" aria-hidden />
            Network Coin
          </a>
        </div>
        <nav className="mkt-nav-links hide-in-ios-app" aria-label="Marketing">
          {MARKETING_NAV_LINKS.map((l) => (
            <Link key={l.href} href={l.href} prefetch={false} className={l.iosHide ? "hide-in-ios-app" : undefined}>
              {l.label}
            </Link>
          ))}
        </nav>
        <MarketingMobileNav links={MARKETING_NAV_LINKS} signedIn={signedIn} />
        <div className="mkt-nav-auth">
          {/* Client-reconciled from the __client_uat cookie so the auth chrome is
              correct even on statically-generated / edge-cached marketing pages. */}
          <NavAuthLinks signedIn={signedIn} />
        </div>
      </div>
    </header>
  );
}
