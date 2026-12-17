import { DESK_NAV_LINKS } from "@/lib/desk-nav-links";
import { LEARN_ARTICLES } from "@/lib/learn/articles";
import { LEARN_NAV } from "@/lib/learn/nav";
import { glossaryTermsFlat } from "@/lib/learn/guides/glossary";

export type SiteSearchKind = "tool" | "guide" | "article" | "glossary" | "page";

export type SiteSearchEntry = {
  kind: SiteSearchKind;
  title: string;
  description: string;
  href: string;
  /** Extra words that should match but aren't shown. */
  keywords?: string;
};

export type SiteSearchHit = SiteSearchEntry & { score: number };

const STATIC_PAGES: SiteSearchEntry[] = [
  { kind: "page", title: "Pricing", description: "Membership plans and what each tier includes.", href: "/pricing", keywords: "plans price cost subscribe membership upgrade" },
  { kind: "page", title: "FAQ", description: "Answers to common questions about BLACKOUT.", href: "/faq", keywords: "help questions support" },
  { kind: "page", title: "Methodology", description: "How every BLACKOUT tool computes its signals.", href: "/methodology", keywords: "how it works data model" },
  { kind: "page", title: "Learn", description: "Guides, articles and the trading glossary.", href: "/learn", keywords: "education tutorials docs" },
  { kind: "page", title: "Why BLACKOUT", description: "What makes BLACKOUT different.", href: "/why-blackout" },
  { kind: "page", title: "About", description: "The team and the story behind BLACKOUT.", href: "/about" },
  { kind: "page", title: "Contact", description: "Get in touch with the BLACKOUT team.", href: "/contact", keywords: "support email help" },
  { kind: "page", title: "Account", description: "Your profile, membership and alert settings.", href: "/account", keywords: "settings profile billing alerts" },
  { kind: "page", title: "Gamma snapshot", description: "Free gamma levels snapshot tool.", href: "/tools/gamma-snapshot", keywords: "gex levels free" },
  { kind: "page", title: "Gamma levels research", description: "Research on dealer gamma levels.", href: "/research/gamma-levels" },
  { kind: "page", title: "Terms of service", description: "Legal terms for using BLACKOUT.", href: "/terms", keywords: "legal tos" },
  { kind: "page", title: "Privacy policy", description: "How BLACKOUT handles your data.", href: "/privacy", keywords: "legal data" },
  { kind: "page", title: "Refund policy", description: "Refunds and cancellations.", href: "/refund-policy", keywords: "cancel money back" },
  { kind: "page", title: "Disclaimer", description: "Trading risk disclaimer.", href: "/disclaimer", keywords: "legal risk" },
];

let cached: SiteSearchEntry[] | null = null;

export function siteSearchIndex(): SiteSearchEntry[] {
  if (cached) return cached;
  const tools: SiteSearchEntry[] = DESK_NAV_LINKS.filter((l) => !l.adminOnly).map((l) => ({
    kind: "tool",
    title: l.label,
    description: l.sub,
    href: l.href,
  }));
  const guides: SiteSearchEntry[] = LEARN_NAV.map((g) => ({
    kind: "guide",
    title: `${g.label} guide`,
    description: g.description,
    href: `/learn/${g.slug}`,
  }));
  const articles: SiteSearchEntry[] = LEARN_ARTICLES.map((a) => ({
    kind: "article",
    title: a.title,
    description: a.description,
    href: `/learn/${a.slug}`,
  }));
  const glossary: SiteSearchEntry[] = glossaryTermsFlat().map((t) => ({
    kind: "glossary",
    title: t.term,
    description: t.def,
    href: "/learn/glossary",
  }));
  cached = [...tools, ...guides, ...articles, ...glossary, ...STATIC_PAGES];
  return cached;
}

const KIND_BOOST: Record<SiteSearchKind, number> = { tool: 6, guide: 3, page: 2, article: 1, glossary: 0 };

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Score one entry against the query terms. 0 means "no match". Every term must match somewhere. */
export function scoreEntry(entry: SiteSearchEntry, terms: string[], phrase: string): number {
  const title = norm(entry.title);
  const desc = norm(entry.description);
  const kw = norm(entry.keywords ?? "");
  let score = 0;
  for (const t of terms) {
    if (title === t) score += 40;
    else if (title.split(" ").some((w) => w.startsWith(t))) score += 20;
    else if (title.includes(t)) score += 12;
    else if (kw.includes(t)) score += 8;
    else if (desc.includes(t)) score += 4;
    else return 0;
  }
  if (phrase.length > 0 && title.includes(phrase)) score += 15;
  return score + KIND_BOOST[entry.kind];
}

export function searchSite(query: string, limit = 20, index: SiteSearchEntry[] = siteSearchIndex()): SiteSearchHit[] {
  const phrase = norm(query);
  const terms = phrase.split(" ").filter(Boolean);
  if (terms.length === 0) return [];
  return index
    .map((e) => ({ ...e, score: scoreEntry(e, terms, phrase) }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, limit);
}
