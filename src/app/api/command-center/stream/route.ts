import { requireAdminApi } from "@/lib/admin-access";
import { onNews } from "@/lib/command-center/snapshot";
import { NO_STORE_STREAM_HEADERS } from "@/lib/no-store-headers";
import { sseBackpressureExceeded } from "@/lib/sse-backpressure";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_STREAMS = 500;
/** The browser reconnects by itself, and access is checked again when it does. */
const LIFE_MS = 10 * 60_000;
let streams = 0;

/** Tells open pages that something new is out. They then ask for it; nothing private is sent here. */
export async function GET() {
  const denied = await requireAdminApi();
  if (denied) return denied;
  if (streams >= MAX_STREAMS) return new Response("Too many streams", { status: 503 });

  const enc = new TextEncoder();
  let stop = () => {};
  streams++;
  const body = new ReadableStream<Uint8Array>({
    async start(ctl) {
      let done = false;
      let off: (() => void) | null = null;
      stop = () => {
        if (done) return;
        done = true;
        streams--;
        clearInterval(beat);
        clearTimeout(life);
        off?.();
        try {
          ctl.close();
        } catch {
          /* the reader left first */
        }
      };
      const say = (text: string) => {
        if (done) return;
        if (sseBackpressureExceeded(ctl.desiredSize)) return stop();
        try {
          ctl.enqueue(enc.encode(text));
        } catch {
          stop();
        }
      };
      const beat = setInterval(() => say(": still here\n\n"), 20_000);
      const life = setTimeout(() => stop(), LIFE_MS);
      off = await onNews((v) => say(`event: news\ndata: ${JSON.stringify(v)}\n\n`)).catch(() => null);
      // Without Redis there is no news to pass on: close, and the page keeps asking on its own.
      if (!off) return stop();
      if (done) return off();
      say("event: open\ndata: 1\n\n");
    },
    cancel: () => stop(),
  });
  return new Response(body, { headers: { ...NO_STORE_STREAM_HEADERS, "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" } });
}
