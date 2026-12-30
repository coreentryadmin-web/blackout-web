"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useCallback } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { AuthUserMenu } from "@/components/auth/AuthUserMenu";
import { useAppAuth } from "@/lib/auth-client";
import { clsx } from "clsx";
import { ProductMark, NAV_TO_MARK } from "@/components/marks/ProductMark";
import { toolKeyForHref, type ToolKey } from "@/lib/tool-access";
import { useFocusTrap } from "@/components/ui";
import { PushNotificationToggle } from "@/components/PushNotificationToggle";
import { isIosAppShell } from "@/lib/ios-app-shell";
import { getIosToolNavLabel } from "@/lib/ios-tool-routes";
import { readClientSignedIn } from "@/lib/client-signed-in";
import { useAdminFlag } from "@/hooks/use-admin-flag";
import { isSignedInOnDeskPage } from "@/lib/nav-desk-gate";
import { DESK_NAV_LINKS } from "@/lib/desk-nav-links";
import { NetworkIcon } from "@/components/search/NetworkIcon";
import { CommandIcon } from "@/components/command-center/CommandIcon";
import { NavDiscordCard } from "@/components/nav/NavDiscordCard";

const FEATURE_LINKS = DESK_NAV_LINKS;

/** Per-product glow class for each Features-menu card. Written out literally (not built from the
 *  href) so Tailwind's class scanner keeps the CSS in the production build. */
const NAV_GLOW_CLASS: Record<string, string> = {
  "/flows": "nav-p-flows",
  "/heatmap": "nav-p-heatmap",
  "/terminal": "nav-p-terminal",
  "/nighthawk": "nav-p-nighthawk",
  "/vector": "nav-p-vector",
  "/meridian": "nav-p-meridian",
};

/** Tool routes: `null` = App Router partial prefetch to each route's loading.tsx (not a full RSC burst). */
const TOOL_LINK_PREFETCH = null;

const TOP_LINKS = [
  { href: "/faq", label: "FAQ", iosHide: false as const },
  { href: "/pricing", label: "Pricing", iosHide: true as const },
] as const;

const CLERK_APPEARANCE = {
  variables: {
    colorBackground: "#040407",
    colorText: "#f4f6fb",
    colorTextSecondary: "#9fb4d4",
    colorPrimary: "#a3e635",
    colorNeutral: "rgba(255,255,255,0.16)",
    borderRadius: "12px",
  },
  elements: {
    avatarBox: "w-9 h-9 ring-1 ring-bull/40",
    userButtonPopoverCard: "!bg-[#040407] border border-white/10 shadow-[0_8px_40px_-8px_rgba(0,0,0,0.9)]",
    userButtonPopoverActionButton: "text-sky-200 hover:text-white hover:!bg-white/5",
    userButtonPopoverActionButtonText: "text-sky-200",
    userButtonPopoverFooter: "!bg-[#040407] border-t border-white/8",
  },
} as const;

function FeatureCards({
  path,
  lockedTools = [],
  showAdmin = false,
  onNavigate,
}: {
  path: string;
  lockedTools?: ToolKey[];
  showAdmin?: boolean;
  onNavigate?: () => void;
}) {
  const links = FEATURE_LINKS.filter((it) => !it.hidden && (!it.adminOnly || showAdmin));

  return (
    <>
      {links.map((it) => {
        const key = toolKeyForHref(it.href);
        const locked = key != null && lockedTools.includes(key);
        return (
          <Link
            key={it.href}
            role="menuitem"
            href={it.href}
            prefetch={TOOL_LINK_PREFETCH}
            onClick={onNavigate}
            className={clsx(
              "nav-card",
              `nav-accent-${it.accent}`,
              NAV_GLOW_CLASS[it.href],
              path.startsWith(it.href) && "nav-card-active",
              locked && "nav-card-locked"
            )}
          >
            <span className="nav-card-chip" aria-hidden>
              {it.href === "/meridian" ? (
                <span className="meridian-mark text-[1.1rem]">✦</span>
              ) : (
                <ProductMark product={NAV_TO_MARK[it.accent]} size={46} />
              )}
            </span>
            <span className="nav-card-label font-syne">{it.label}</span>
            {path.startsWith(it.href) && (
              <span className="nav-card-live font-mono" aria-label="Current product">
                ● LIVE
              </span>
            )}
            <span className="nav-card-sub font-mono">{it.sub}</span>
            <span className="nav-card-open font-mono" aria-hidden>
              {locked ? "Preview" : "Open →"}
            </span>
          </Link>
        );
      })}
      {showAdmin && (
        <Link
          key="/search"
          role="menuitem"
          href="/search"
          prefetch={TOOL_LINK_PREFETCH}
          onClick={onNavigate}
          className={clsx("nav-card", "nav-accent-green", "nav-p-search", path.startsWith("/search") && "nav-card-active")}
        >
          <span className="nav-card-chip" aria-hidden>
            <NetworkIcon size={46} />
          </span>
          <span className="nav-card-label font-syne">NETWORK</span>
          <span className="nav-card-live font-mono" aria-label="Coming soon to members">
            ● SOON
          </span>
          <span className="nav-card-sub font-mono">Ask the desk anything — site, traders &amp; Discord results</span>
          <span className="nav-card-open font-mono" aria-hidden>
            Open →
          </span>
        </Link>
      )}
      {showAdmin && (
        <Link
          key="/command-center"
          role="menuitem"
          href="/command-center"
          prefetch={TOOL_LINK_PREFETCH}
          onClick={onNavigate}
          className={clsx("nav-card", "nav-accent-green", path.startsWith("/command-center") && "nav-card-active")}
        >
          <span className="nav-card-chip" style={{ color: "#dcb95a" }} aria-hidden>
            <CommandIcon size={42} />
          </span>
          <span className="nav-card-label font-syne">COMMAND CENTER</span>
          <span className="nav-card-live font-mono" aria-label="Coming soon to members">
            ● SOON
          </span>
          <span className="nav-card-sub font-mono">Every trader&apos;s alerts and the Discord chat on one screen</span>
          <span className="nav-card-open font-mono" aria-hidden>
            Open →
          </span>
        </Link>
      )}
      {/* Free community — last card in the Features menu, for everyone. */}
      {/* Fill the rest of the last row (menu is 5 columns wide on desktop). */}
      <NavDiscordCard onNavigate={onNavigate} span={5 - ((links.length + (showAdmin ? 2 : 0)) % 5)} />
    </>
  );
}

export function Nav({
  lockedTools = [],
  initialSignedIn = false,
}: {
  lockedTools?: ToolKey[];
  /** Server auth() guess from (site)/layout — seeds chrome before Clerk JS hydrates so a
   *  premium desk page never flashes "Sign In" while content is already gated. */
  initialSignedIn?: boolean;
}) {
  const path = usePathname();
  const isHome = path === "/";
  const { isSignedIn: clerkSignedIn, isLoaded, userId } = useAppAuth();
  const reduced = useReducedMotion();

  // Cookie self-heal (same `__client_uat` path as marketing NavAuthLinks): desk content can be
  // cookie-authed while Clerk client still reports signed-out → "Sign In" over a live /nighthawk.
  const [cookieSignedIn, setCookieSignedIn] = useState<boolean | null>(() => readClientSignedIn());
  const isSignedIn =
    Boolean(clerkSignedIn) ||
    cookieSignedIn === true ||
    (!isLoaded && initialSignedIn);

  const isAdmin = useAdminFlag();
  const [featuresOpen, setFeaturesOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [routePending, setRoutePending] = useState(false);
  const routePendingRef = useRef(false);

  const headerRef = useRef<HTMLElement>(null);
  const featuresRef = useRef<HTMLLIElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hamburgerRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(false);
  const isHomeRef = useRef(isHome);
  isHomeRef.current = isHome;

  const applyNavSolid = (scrollScrolled: boolean) => {
    const solid = scrollScrolled || !isHomeRef.current;
    headerRef.current?.setAttribute("data-scrolled", solid ? "true" : "false");
  };

  const showAdmin = isLoaded && isSignedIn && isAdmin;
  const isFeatureActive = FEATURE_LINKS.some((l) => path.startsWith(l.href));
  // See nav-desk-gate.ts for why: hides FAQ/Pricing/Learn once a signed-in member is on a desk
  // page, keeps the Features dropdown (the real in-app product switcher there).
  const onDeskPage = isSignedInOnDeskPage(
    isSignedIn,
    path,
    FEATURE_LINKS.map((l) => l.href)
  );
  const isLearnActive = path.startsWith("/learn");
  const isFaqActive = path.startsWith("/faq");
  const isPricingActive = path.startsWith("/pricing");
  const isAdminActive = path.startsWith("/admin");

  const [iosApp, setIosApp] = useState(false);
  useEffect(() => {
    setIosApp(isIosAppShell());
  }, []);
  const brandHref = "/";
  const iosToolLabel = iosApp && isSignedIn ? getIosToolNavLabel(path) : null;
  const iosToolChrome = Boolean(iosToolLabel);

  useEffect(() => {
    let ticking = false;
    const ON = 16, OFF = 8;
    const read = () => {
      const y = window.scrollY;
      const next = scrolledRef.current ? y > OFF : y > ON;
      if (next !== scrolledRef.current) {
        scrolledRef.current = next;
        applyNavSolid(next);
      }
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, y / max)) : 0;
      headerRef.current?.style.setProperty("--nav-progress", String(p));
      ticking = false;
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(read);
      }
    };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    applyNavSolid(scrolledRef.current);
  }, [path]);

  /** Route transition feedback — desk RSC can take several seconds; without motion the page reads stuck. */
  useEffect(() => {
    if (!routePendingRef.current) return;
    let cancelled = false;
    const tick = () => {
      if (cancelled || !routePendingRef.current) return;
      if (document.body.innerText.length > 280) {
        routePendingRef.current = false;
        setRoutePending(false);
      }
    };
    const poll = window.setInterval(tick, 120);
    const max = window.setTimeout(() => {
      routePendingRef.current = false;
      setRoutePending(false);
    }, 30_000);
    tick();
    return () => {
      cancelled = true;
      window.clearInterval(poll);
      window.clearTimeout(max);
    };
  }, [path, routePending]);

  const markRoutePending = useCallback(() => {
    routePendingRef.current = true;
    setRoutePending(true);
  }, []);

  useEffect(() => {
    const onPending = () => markRoutePending();
    window.addEventListener("blackout:route-pending", onPending);
    return () => window.removeEventListener("blackout:route-pending", onPending);
  }, [markRoutePending]);

  useEffect(() => {
    setFeaturesOpen(false);
    setMobileOpen(false);
  }, [path]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (!featuresRef.current?.contains(e.target as Node)) setFeaturesOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (featuresOpen) {
        setFeaturesOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [featuresOpen]);

  useEffect(() => {
    document.documentElement.classList.toggle("nav-locked", mobileOpen);
    return () => document.documentElement.classList.remove("nav-locked");
  }, [mobileOpen]);

  useFocusTrap(sheetRef, {
    active: mobileOpen,
    onEscape: () => setMobileOpen(false),
    lockScroll: false,
  });

  return (
    <motion.header
      ref={headerRef}
      role="banner"
      data-scrolled={!isHome ? "true" : "false"}
      data-route-pending={routePending ? "true" : "false"}
      initial={isHome && !reduced ? { opacity: 0, y: -20 } : undefined}
      animate={isHome && !reduced ? { opacity: 1, y: 0 } : undefined}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] as const }}
      className={clsx("nav-bar", iosToolChrome && "nav-bar-ios-tool")}
    >
      <div className="nav-surface" aria-hidden>
        <span className="nav-progress" />
      </div>

      <div className="nav-inner">
        {/* A REAL GRID ITEM, not an absolute overlay.
            It used to be `absolute inset-x-0 … text-center`, i.e. centred on the VIEWPORT — but the
            space this label actually has is not viewport-centred: in this chrome the brand collapses
            to width 0 while the trailing controls (☰ + "Open desk →") occupy 188.8px. Measured live
            on /vector at 430px: label span [189.2, 240.8] against the hamburger at [225.2, 269.2] —
            15.6px of the word rendering underneath a button. Because the overlay was
            `pointer-events-none` the button still worked, so nothing functional ever failed; it just
            looked broken. As a grid item the browser does the arithmetic, so it cannot overlap at
            any label length or button width. */}
        {iosToolLabel && (
          <span className="ios-nav-context pointer-events-none min-w-0 truncate font-syne text-[13px] font-bold tracking-[0.06em] text-white">
            {iosToolLabel}
          </span>
        )}
        <Link href={brandHref} className={clsx("nav-brand group", iosToolChrome && "nav-brand-ios-compact")}>
          <span className="nav-dot" aria-hidden />
          <span className="nav-brand-stack">
            <span className="nav-wordmark font-anton">BLACKOUT</span>
            <span className="nav-kicker font-mono">Trading</span>
          </span>
        </Link>

        <ul className="nav-pill" role="menubar">
          <li ref={featuresRef} className="nav-pill-li">
            <button
              ref={triggerRef}
              type="button"
              className={clsx("nav-pill-item", (isFeatureActive || featuresOpen) && "nav-pill-item-active")}
              aria-haspopup="menu"
              aria-expanded={featuresOpen}
              aria-controls="nav-mega"
              onClick={() => setFeaturesOpen((o) => !o)}
            >
              Features
              <span className={clsx("nav-feat-chevron", featuresOpen && "nav-feat-chevron-open")} aria-hidden>
                ▾
              </span>
            </button>

            <AnimatePresence>
              {featuresOpen && (
                <motion.div
                  id="nav-mega"
                  role="menu"
                  className="nav-mega"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6 }}
                  transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] as const }}
                >
                  <div className="nav-mega-head">
                    <span className="nav-mega-kicker font-mono">All instruments · one desk</span>
                    <Link
                      href={isHome ? "#features" : "/#features"}
                      className="nav-mega-all font-mono"
                      onClick={() => setFeaturesOpen(false)}
                    >
                      Overview →
                    </Link>
                  </div>
                  <div className="nav-mega-grid">
                    <FeatureCards
                      path={path}
                      lockedTools={lockedTools}
                      showAdmin={showAdmin}
                      onNavigate={() => {
                        markRoutePending();
                        setFeaturesOpen(false);
                      }}
                    />
                  </div>
                  <div className="nav-mega-foot font-mono">Tab to explore · Esc to close</div>
                </motion.div>
              )}
            </AnimatePresence>
          </li>

          {!onDeskPage &&
            TOP_LINKS.map(({ href, label, iosHide }) => {
              const active = href === "/faq" ? isFaqActive : isPricingActive;
              const li = iosHide ? "nav-pill-li hide-in-ios-app" : "nav-pill-li";
              return (
                <li key={href} className={li}>
                  <Link href={href} className={clsx("nav-pill-item", active && "nav-pill-item-active")}>
                    {label}
                  </Link>
                </li>
              );
            })}

          {!onDeskPage && (
            <li className="nav-pill-li">
              <Link
                href="/learn"
                className={clsx("nav-pill-item", isLearnActive && "nav-pill-item-active")}
              >
                Learn
              </Link>
            </li>
          )}

          {showAdmin && (
            <li className="nav-pill-li">
              <Link
                href="/admin"
                className={clsx("nav-pill-item nav-pill-admin", isAdminActive && "nav-pill-item-active")}
              >
                Admin
              </Link>
            </li>
          )}
        </ul>

        <div className="nav-auth">
          <button
            ref={hamburgerRef}
            type="button"
            className="nav-sheet-toggle lg:hidden"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            aria-controls="nav-drawer"
            onClick={() => setMobileOpen((o) => !o)}
          >
            {mobileOpen ? "✕" : "☰"}
          </button>

          {!isSignedIn && (
            <>
              <Link href="/sign-in" className="nav-signin font-syne hidden sm:inline">
                Sign In
              </Link>
              <Link href="/sign-up" className="nav-join font-syne">
                Get access →
              </Link>
            </>
          )}
          {isSignedIn && isLoaded && clerkSignedIn && (
            <div className="flex items-center gap-2">
              <span className="nav-push-slot">
                <PushNotificationToggle compact />
              </span>
              <AuthUserMenu />
            </div>
          )}
          {/* Cookie/server say signed-in but Clerk JS hasn't confirmed yet (or disagrees) —
              never fall back to "Sign In"; offer the desk instead. */}
          {isSignedIn && !(isLoaded && clerkSignedIn) && (
            <Link href="/dashboard" className="nav-join font-syne" prefetch={false}>
              Open desk →
            </Link>
          )}
        </div>
      </div>

      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              className="nav-sheet-scrim lg:hidden"
              aria-hidden
              onClick={() => setMobileOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            />
            <motion.div
              ref={sheetRef}
              id="nav-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Menu"
              tabIndex={-1}
              className="nav-sheet lg:hidden outline-none"
              initial={reduced ? { opacity: 0 } : { x: "100%" }}
              animate={reduced ? { opacity: 1 } : { x: 0 }}
              exit={reduced ? { opacity: 0 } : { x: "100%" }}
              transition={reduced ? { duration: 0.15 } : { type: "spring", stiffness: 320, damping: 34 }}
            >
              <div className="nav-sheet-head">
                <span className="nav-wordmark font-anton">BLACKOUT</span>
                <button className="nav-sheet-close" aria-label="Close menu" onClick={() => setMobileOpen(false)}>
                  ✕
                </button>
              </div>
              <p className="nav-sheet-label font-mono">Features</p>
              <div className="nav-sheet-cards">
                <FeatureCards
                  path={path}
                  lockedTools={lockedTools}
                  showAdmin={showAdmin}
                  onNavigate={() => {
                    markRoutePending();
                    setMobileOpen(false);
                  }}
                />
              </div>
              <div className="nav-sheet-divider" />
              {!onDeskPage &&
                TOP_LINKS.map(({ href, label, iosHide }) => {
                  const active = href === "/faq" ? isFaqActive : isPricingActive;
                  return (
                    <Link
                      key={href}
                      href={href}
                      onClick={() => setMobileOpen(false)}
                      className={clsx(
                        "nav-sheet-link font-syne",
                        iosHide && "hide-in-ios-app",
                        active && "nav-sheet-link-active"
                      )}
                    >
                      {label}
                    </Link>
                  );
                })}
              {!onDeskPage && (
                <Link
                  href="/learn"
                  onClick={() => setMobileOpen(false)}
                  className={clsx("nav-sheet-link font-syne", isLearnActive && "nav-sheet-link-active")}
                >
                  Learn
                </Link>
              )}
              {showAdmin && (
                <Link
                  href="/admin"
                  onClick={() => setMobileOpen(false)}
                  className={clsx("nav-sheet-link font-syne nav-pill-admin", isAdminActive && "nav-sheet-link-active")}
                >
                  Admin
                </Link>
              )}
              <div className="nav-sheet-divider" />
              <div className="nav-sheet-auth">
                {!isSignedIn && (
                  <>
                    <Link href="/sign-in" className="nav-signin font-syne" onClick={() => setMobileOpen(false)}>
                      Sign In
                    </Link>
                    <Link href="/sign-up" className="nav-join font-syne w-full justify-center" onClick={() => setMobileOpen(false)}>
                      Get access →
                    </Link>
                  </>
                )}
                {isSignedIn && isLoaded && clerkSignedIn && (
                  <div className="flex items-center gap-2">
                    <PushNotificationToggle compact />
                    <AuthUserMenu />
                  </div>
                )}
                {isSignedIn && !(isLoaded && clerkSignedIn) && (
                  <Link href="/dashboard" className="nav-join font-syne w-full justify-center" prefetch={false} onClick={() => setMobileOpen(false)}>
                    Open desk →
                  </Link>
                )}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </motion.header>
  );
}
