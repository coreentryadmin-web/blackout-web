// UW WebSocket entitlement probe.
//
// Node's global WebSocket (undici) hides the HTTP status of a rejected upgrade: a 401 "not on your
// plan" handshake surfaces only as close code 1006 with an empty reason, which the socket reads as a
// transient network drop and retries every few seconds forever. Measured 2026-12-21/22 on an
// API Basic key: ~4 reconnects/min all session, each one also firing the reconnect-gap REST
// backfill against the same UW rate budget. This probe performs the upgrade request directly over
// https so the real status + body are visible, and classifies a plan rejection.
import https from "node:https";
import { randomBytes } from "node:crypto";

export type UwWsEntitlement = { entitled: true } | { entitled: false; status: number; reason: string } | { entitled: null; error: string };

/** Pure: does this handshake response mean "the plan does not include WebSockets"? */
export function isPlanRejection(status: number, body: string): boolean {
  if (status !== 401 && status !== 403) return false;
  return /not included in your (current )?plan|websocket (access|streaming)|upgrade at|advanced plan/i.test(body);
}

export function probeUwWsEntitlement(url: string, headers: Record<string, string>, timeoutMs = 8_000): Promise<UwWsEntitlement> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: UwWsEntitlement) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    try {
      const u = new URL(url.replace(/^wss:/, "https:").replace(/^ws:/, "http:"));
      const req = https.request(
        {
          method: "GET",
          hostname: u.hostname,
          path: `${u.pathname}${u.search}`,
          headers: {
            ...headers,
            Connection: "Upgrade",
            Upgrade: "websocket",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
          },
          timeout: timeoutMs,
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => {
            if (body.length < 2_000) body += c;
          });
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            finish(isPlanRejection(status, body) || status === 401 || status === 403
              ? { entitled: false, status, reason: body.slice(0, 300).replace(/\s+/g, " ").trim() || `HTTP ${status}` }
              : { entitled: null, error: `HTTP ${status}` });
          });
        }
      );
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        finish({ entitled: true });
      });
      req.on("timeout", () => {
        req.destroy();
        finish({ entitled: null, error: "timeout" });
      });
      req.on("error", (e) => finish({ entitled: null, error: e.message }));
      req.end();
    } catch (e) {
      finish({ entitled: null, error: (e as Error).message });
    }
  });
}
