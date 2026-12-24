"use client";

import Link from "next/link";
import { BorderBeam } from "@/components/ui/motion/BorderBeam";
import { RetroGrid } from "@/components/ui/motion/RetroGrid";
import { CheckoutLink } from "@/components/analytics/CheckoutLink";
import { FeatureComparison } from "@/components/upgrade/FeatureComparison";
import { PRICING_FAQ_IDS, selectFaqItems } from "@/lib/faq/content";
import { MEMBERSHIP_PRICING, usd } from "@/lib/pricing";
import { PLAN_MATRIX } from "@/lib/plan-matrix";
import { WHOP_CHECKOUT } from "@/lib/whop-checkout";
import { SITE } from "@/lib/site";
import { FreeSpotsMeter } from "./FreeSpotsMeter";
import { DISCORD_FALLBACK_MEMBERS } from "@/lib/discord-invite";

/** Full-desk perks — every product, one membership. */
const DESK_PERKS = PLAN_MATRIX.premium_monthly.includes;


/** Redesigned pricing page — three tiers, real perks, the "lights on" language. */
export function RedesignPricing({ discordMembers = DISCORD_FALLBACK_MEMBERS }: { discordMembers?: number } = {}) {
  return (
    <div className="rl">
      <section className="rl-pricing-page">
        {/* Perspective phosphor floor behind the tier grid. */}
        <RetroGrid lineColor="rgba(191,95,255,0.16)" opacity={0.42} />
        <div className="rl-wrap">
          <div className="rl-pricing-head">
            <span className="rl-kicker" style={{ justifyContent: "center" }}>
              <span className="dot" aria-hidden />Membership
            </span>
            <h1>One desk. <span className="rl-gt">Your price.</span></h1>
            <p>Start free in the Discord, or get the full desk — monthly or yearly. Priced for traders who already pay for edge. No broker lock-in, cancel anytime.</p>
          </div>

          <div className="rl-tier-grid">
            {/* Free Discord (replaced the retired $49 SPX Slayer tier, 2026-12-24) */}
            <div className="rl-plan">
              <div className="pl">Community</div>
              <div className="amt">Free</div>
              <div className="save">Start in the BlackOut Discord</div>
              <FreeSpotsMeter members={discordMembers} />
              <ul className="perks">
                <li>Trade talk with BlackOut members</li>
                <li>Announcements &amp; platform updates</li>
                <li>Free guides &amp; gamma snapshot</li>
                <li>Upgrade to the full desk anytime</li>
              </ul>
              <a href={SITE.social.discord.url} target="_blank" rel="noopener noreferrer" className="rl-btn rl-btn-ghost">
                Join the Discord free
              </a>
              <p className="trust">No card needed</p>
            </div>

            {/* Premium Monthly — featured */}
            <div className="rl-plan feat">
              {/* Border beam marks the recommended tier — bull-green to match its accent. */}
              <BorderBeam color="var(--rl-bull)" duration="6s" width="1.6px" />
              <div className="badge">Full desk</div>
              <div className="pl">Premium · Monthly</div>
              <div className="amt">{usd(MEMBERSHIP_PRICING.monthly)}<span> / mo</span></div>
              <div className="save">Every product · one membership</div>
              <ul className="perks">
                {DESK_PERKS.map((p) => <li key={p}>{p}</li>)}
              </ul>
              <CheckoutLink
                href={WHOP_CHECKOUT.monthly || "/sign-up?redirect_url=%2Fupgrade"}
                plan="monthly"
                campaignSource="pricing"
                campaign="premium_monthly"
                className="rl-btn rl-btn-primary"
              >
                Start monthly →
              </CheckoutLink>
              <p className="trust">Cancel anytime · no contracts</p>
            </div>

            {/* Premium Yearly */}
            <div className="rl-plan">
              <div className="pl">Premium · Yearly</div>
              <div className="amt">{usd(MEMBERSHIP_PRICING.yearly)}<span> / yr</span></div>
              <div className="save">≈ {usd(MEMBERSHIP_PRICING.yearlyEffectiveMonthly)}/mo · save {usd(MEMBERSHIP_PRICING.yearlySavingsVsMonthly)} vs monthly</div>
              <ul className="perks">
                {DESK_PERKS.map((p) => <li key={p}>{p}</li>)}
              </ul>
              <CheckoutLink
                href={WHOP_CHECKOUT.yearly || "/sign-up?redirect_url=%2Fupgrade"}
                plan="yearly"
                campaignSource="pricing"
                campaign="premium_yearly"
                className="rl-btn rl-btn-ghost"
              >
                Go yearly
              </CheckoutLink>
              <p className="trust">7-day money-back guarantee · cancel anytime</p>
            </div>
          </div>

          <FeatureComparison />

          <section className="rl-pricing-faq" aria-label="Pricing FAQ">
            <h2>Questions?</h2>
            {selectFaqItems(PRICING_FAQ_IDS).map((item) => (
              <details className="faq-item" key={item.id}>
                <summary>{item.q}</summary>
                <p>{item.a}</p>
              </details>
            ))}
            <p className="trust" style={{ marginTop: "1.5rem" }}>
              <Link href="/refund-policy" prefetch={false}>Full refund policy →</Link>
            </p>
          </section>
        </div>
      </section>
    </div>
  );
}
