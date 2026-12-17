"use client";

import { useId } from "react";

/** NETWORK globe + N mark (64 viewBox, animated meridians). */
export function NetworkIcon({ size = 40, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  const g = `nwGlass${id}`, w = `nwWire${id}`, glow = `nwGlow${id}`, halo = `nwHalo${id}`, clip = `nwClip${id}`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <radialGradient id={g} cx="72%" cy="38%" r="70%">
          <stop offset="0" stopColor="#3dffa8" stopOpacity=".55" />
          <stop offset=".45" stopColor="#0f8f5a" stopOpacity=".35" />
          <stop offset="1" stopColor="#03140d" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={w} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e8fff4" />
          <stop offset=".55" stopColor="#9fe8c6" />
          <stop offset="1" stopColor="#2fd58c" />
        </linearGradient>
        <filter id={glow} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.1" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <filter id={halo} x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <clipPath id={clip}>
          <circle cx="32" cy="32" r="22" />
        </clipPath>
      </defs>
      <circle cx="32" cy="32" r="22" fill="#1fd17f" opacity=".28" filter={`url(#${halo})`} />
      <circle cx="32" cy="32" r="22" fill="#020806" />
      <circle cx="32" cy="32" r="22" fill={`url(#${g})`} />
      <g fill="none" stroke={`url(#${w})`} strokeWidth="1.1" clipPath={`url(#${clip})`} filter={`url(#${glow})`}>
        <line x1="10" y1="32" x2="54" y2="32" />
        <path d="M12.5 22 Q32 25 51.5 22" />
        <path d="M12.5 42 Q32 39 51.5 42" />
        <path d="M17.5 14.5 Q32 17 46.5 14.5" />
        <path d="M17.5 49.5 Q32 47 46.5 49.5" />
        <ellipse cx="32" cy="32" rx="16" ry="22">
          <animate attributeName="rx" values="16;4;16" dur="6s" repeatCount="indefinite" />
        </ellipse>
        <ellipse cx="32" cy="32" rx="8" ry="22">
          <animate attributeName="rx" values="8;20;8" dur="6s" repeatCount="indefinite" />
        </ellipse>
        <line x1="32" y1="10" x2="32" y2="54" />
      </g>
      <circle cx="32" cy="32" r="22" fill="none" stroke={`url(#${w})`} strokeWidth="1.6" filter={`url(#${glow})`} />
      <g filter={`url(#${glow})`}>
        <path d="M23 43V21h5.2l7.6 12.2V21H41v22h-5.2l-7.6-12.2V43z" fill="#020806" transform="translate(.8 .8)" />
        <path d="M23 43V21h5.2l7.6 12.2V21H41v22h-5.2l-7.6-12.2V43z" fill="#fff" />
      </g>
    </svg>
  );
}
