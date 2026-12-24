"use client";

import { useRef, useState } from "react";
import type { YoutubeVideo } from "@/lib/youtube-feed";
import { SITE } from "@/lib/site";

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};

/**
 * Homepage "Latest videos" rail: the newest uploads from the BLACKOUT YouTube channel in a
 * scroll-snap row. A card shows the thumbnail until clicked, then swaps in the privacy-enhanced
 * (youtube-nocookie) player so nothing from YouTube loads until a visitor asks for it.
 */
export function HomeVideoCarousel({ videos }: { videos: YoutubeVideo[] }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  if (!videos.length) return null;

  const scrollBy = (dir: 1 | -1) => {
    const row = rowRef.current;
    if (!row) return;
    row.scrollBy({ left: dir * Math.max(row.clientWidth * 0.8, 300), behavior: "smooth" });
  };

  return (
    <section className="sec-videos" id="videos" aria-label="Latest BlackOut videos">
      <div className="w">
        <div className="videos-head">
          <div>
            <span className="kk"><span className="dot" />On YouTube</span>
            <h2>Watch the desk <span className="gt">in action.</span></h2>
          </div>
          <div className="videos-nav">
            <button type="button" className="videos-arrow" aria-label="Previous videos" onClick={() => scrollBy(-1)}>‹</button>
            <button type="button" className="videos-arrow" aria-label="Next videos" onClick={() => scrollBy(1)}>›</button>
            <a href={SITE.social.youtube.url} target="_blank" rel="noopener noreferrer" className="btn-g videos-channel">
              View channel →
            </a>
          </div>
        </div>
        <div className="videos-row" ref={rowRef}>
          {videos.map((v) => (
            <article key={v.id} className="video-card">
              <div className="video-frame">
                {playing === v.id ? (
                  <iframe
                    src={`https://www.youtube-nocookie.com/embed/${v.id}?autoplay=1&rel=0`}
                    title={v.title}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                ) : (
                  <button type="button" className="video-thumb" onClick={() => setPlaying(v.id)} aria-label={`Play: ${v.title}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- remote YouTube thumbnail, lazy */}
                    <img src={`https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`} alt="" loading="lazy" decoding="async" />
                    <span className="video-play" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="22" height="22"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
                    </span>
                  </button>
                )}
              </div>
              <div className="video-meta">
                <h3 title={v.title}>{v.title}</h3>
                {fmtDate(v.published) ? <time dateTime={v.published}>{fmtDate(v.published)}</time> : null}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
