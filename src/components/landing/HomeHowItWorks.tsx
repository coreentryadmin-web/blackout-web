import Link from "next/link";
import { SITE } from "@/lib/site";
import { DISCORD_FREE_CAP } from "@/lib/discord-invite";

/**
 * "How it works" — three steps a first-time visitor can read in five seconds. Replaces the
 * old four-stage animated "intelligence engine" section (five canvases, ~4 phone screens tall).
 * Static markup: no client JS, nothing invented — each step links to the real place it happens.
 */
export function HomeHowItWorks({ members }: { members: number }) {
  const steps = [
    {
      n: "01",
      title: "Join free",
      body: `Start in the BLACKOUT Discord — ${members.toLocaleString("en-US")} traders, free for the first ${DISCORD_FREE_CAP}.`,
      cta: "Join the Discord",
      href: SITE.social.discord.url,
      external: true,
    },
    {
      n: "02",
      title: "Open the desk",
      body: "Live flow, dealer gamma, heatmaps and scanners — every product on one screen, one membership.",
      cta: "See the products",
      href: "#modules",
      external: false,
    },
    {
      n: "03",
      title: "Trade with an edge",
      body: "Put the desk's data and the Discord together to make sharper, better-informed trades — with every play graded in the open.",
      cta: "How grading works",
      href: "/methodology",
      external: false,
    },
  ];

  return (
    <section className="sec-how" id="how-it-works" aria-labelledby="how-title">
      <div className="w">
        <span className="kk"><span className="dot" />How it works</span>
        <h2 id="how-title">
          Three steps to <span className="gt">the full desk.</span>
        </h2>
        <ol className="how-steps">
          {steps.map((s) => (
            <li key={s.n} className="how-step">
              <span className="how-n" aria-hidden>{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
              {s.external ? (
                <a href={s.href} target="_blank" rel="noopener noreferrer" className="how-cta">
                  {s.cta} <span aria-hidden>→</span>
                </a>
              ) : (
                <Link href={s.href} prefetch={false} className="how-cta">
                  {s.cta} <span aria-hidden>→</span>
                </Link>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
