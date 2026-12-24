import { DISCORD_FREE_CAP, freeSpotsLeft } from "@/lib/discord-invite";

/**
 * "Free for the first 500 members" meter on the free Community pricing card. Shows members so far
 * and spots left; once the cap is reached it just says the free spots are full.
 */
export function FreeSpotsMeter({ members, cap = DISCORD_FREE_CAP }: { members: number; cap?: number }) {
  const left = freeSpotsLeft(members, cap);
  const pct = Math.min(100, Math.round((Math.min(members, cap) / cap) * 100));
  return (
    <div className="free-spots" role="group" aria-label={`Free for the first ${cap} members`}>
      <div className="free-spots-top">
        <span className="free-spots-tag">First {cap} members free</span>
        <span className="free-spots-left">{left > 0 ? `${left} spots left` : "Free spots full"}</span>
      </div>
      <div className="free-spots-bar" aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      <div className="free-spots-count">
        {Math.min(members, cap).toLocaleString("en-US")} / {cap} joined
      </div>
    </div>
  );
}
