import WebSocket from "ws";

/**
 * A live connection to Discord, used only as a doorbell: it says which channel changed and lane.ts
 * reads that channel. No message text is requested, so no privileged permission is needed. The bot
 * connects as invisible, so nobody in the server sees it come online.
 */
const URL = process.env.DISCORD_GATEWAY_URL?.trim() || "wss://gateway.discord.gg/?v=10&encoding=json";
const GUILD_MESSAGES = 1 << 9;
const GUILD_MESSAGE_REACTIONS = 1 << 10;
/** Discord will refuse these however often we ask: bad token, bad settings. */
const FATAL = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

export type Gateway = { live: () => boolean; stop: () => void };
type Packet = { op: number; d: unknown; s: number | null; t: string | null };

export function startGateway(onChannel: (id: string) => void, onReady: () => void, url = URL): Gateway {
  let ws: WebSocket | null = null;
  let beat: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let ready = false;
  let stopped = false;
  let tries = 0;

  const connect = () => {
    let seq: number | null = null;
    let acked = true;
    const sock = new WebSocket(url);
    ws = sock;
    const send = (op: number, d: unknown) => sock.readyState === WebSocket.OPEN && sock.send(JSON.stringify({ op, d }));
    sock.on("message", (raw) => {
      let p: Packet;
      try {
        p = JSON.parse(String(raw)) as Packet;
      } catch {
        return;
      }
      if (p.s != null) seq = p.s;
      if (p.op === 10) {
        const asked = Number((p.d as { heartbeat_interval?: unknown } | null)?.heartbeat_interval);
        // Discord asks for about 41 seconds. Anything odd must not become a timer that never rests.
        const every = asked >= 5_000 && asked <= 60_000 ? asked : 41_250;
        if (beat) clearInterval(beat);
        beat = setInterval(() => {
          // No answer to the last heartbeat: the line is dead even if it looks open.
          if (!acked) return sock.terminate();
          acked = false;
          send(1, seq);
        }, every);
        send(2, {
          token: process.env.DISCORD_BOT_TOKEN?.trim(),
          intents: GUILD_MESSAGES | GUILD_MESSAGE_REACTIONS,
          properties: { os: "linux", browser: "blackout", device: "blackout" },
          presence: { status: "invisible", since: null, activities: [], afk: false },
        });
      } else if (p.op === 11) acked = true;
      else if (p.op === 1) send(1, seq);
      else if (p.op === 7 || p.op === 9) sock.close(4000);
      else if (p.op === 0 && p.t === "READY") {
        ready = true;
        tries = 0;
        console.log("[command-center] live connection to Discord is up");
        onReady();
      } else if (p.op === 0 && p.t?.startsWith("MESSAGE_")) {
        const id = (p.d as { channel_id?: unknown }).channel_id;
        if (typeof id === "string") onChannel(id);
      }
    });
    sock.on("error", (e) => console.warn("[command-center] live connection:", e.message));
    sock.on("close", (code) => {
      if (beat) clearInterval(beat);
      beat = null;
      ready = false;
      if (stopped) return;
      if (FATAL.has(code)) return console.warn(`[command-center] Discord refused the live connection (${code}); reading every few seconds instead`);
      const wait = Math.min(60_000, 1_000 * 2 ** tries++) + Math.random() * 1_000;
      retry = setTimeout(connect, wait);
    });
  };
  connect();
  return {
    live: () => ready,
    stop: () => {
      stopped = true;
      ready = false;
      if (retry) clearTimeout(retry);
      if (beat) clearInterval(beat);
      ws?.close(1000);
    },
  };
}
