import { createServer } from "node:http";
import { ensureCommandCenterLane, laneDoneAt } from "@/lib/command-center/lane";
import { ensureCommandCenterSender } from "@/lib/command-center/sender";

/**
 * Command Center's own process: Discord in, Discord out, and the page's data. Small on purpose. It used
 * to share the market-worker, whose heavy jobs block it for minutes at a time.
 * Built by deploy/command-worker.Dockerfile. Needs DISCORD_BOT_TOKEN, DATABASE_URL, REDIS_URL, POLYGON_API_KEY.
 */
const STUCK_MS = 3 * 60_000;

for (const name of ["DISCORD_BOT_TOKEN", "DATABASE_URL", "REDIS_URL"])
  if (!process.env[name]?.trim()) {
    console.error(`[command-center] ${name} is not set`);
    process.exit(1);
  }
process.on("unhandledRejection", (e) => console.error("[command-center] unhandled:", e));
for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => process.exit(0));

ensureCommandCenterLane(true);
ensureCommandCenterSender();

createServer((req, res) => {
  const quiet = Date.now() - laneDoneAt();
  res.writeHead(req.url === "/health" && quiet < STUCK_MS ? 200 : 503, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: quiet < STUCK_MS, last_pass_ms_ago: quiet }));
}).listen(Number(process.env.PORT) || 3000);

setInterval(() => {
  if (Date.now() - laneDoneAt() < STUCK_MS) return;
  console.error("[command-center] no completed pass in three minutes, restarting");
  process.exit(1);
}, 15_000);
