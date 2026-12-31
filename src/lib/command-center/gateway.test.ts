import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { startGateway } from "./gateway";

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(ok());
};

test("rings for the channel that changed, asks for no message text, stays invisible, and reconnects", async () => {
  const wss = new WebSocketServer({ port: 0 });
  const hellos: { op: number; d: { intents: number; presence: { status: string } } }[] = [];
  let sock: WebSocket | null = null;
  wss.on("connection", (s) => {
    sock = s;
    s.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 40 }, s: null, t: null }));
    s.on("message", (m) => {
      const p = JSON.parse(String(m));
      if (p.op === 1) s.send(JSON.stringify({ op: 11 }));
      if (p.op === 2) {
        hellos.push(p);
        s.send(JSON.stringify({ op: 0, t: "READY", s: 1, d: {} }));
      }
    });
  });
  const rung: string[] = [];
  let ready = 0;
  const g = startGateway((id) => rung.push(id), () => ready++, `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  try {
    await until(() => g.live());
    assert.equal(hellos[0].d.intents & (1 << 15), 0);
    assert.equal(hellos[0].d.presence.status, "invisible");
    for (const t of ["MESSAGE_CREATE", "MESSAGE_UPDATE", "MESSAGE_DELETE", "MESSAGE_REACTION_ADD", "TYPING_START"]) sock!.send(JSON.stringify({ op: 0, t, s: 2, d: { channel_id: t } }));
    await until(() => rung.length === 4);
    assert.ok(!rung.includes("TYPING_START"));
    sock!.close(4000);
    await until(() => ready === 2);
  } finally {
    g.stop();
    wss.close();
  }
  assert.equal(g.live(), false);
});

test("stops asking when Discord refuses for good", async () => {
  const wss = new WebSocketServer({ port: 0 });
  let n = 0;
  wss.on("connection", (s) => {
    n++;
    s.close(4004);
  });
  const g = startGateway(() => {}, () => {}, `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  await new Promise((r) => setTimeout(r, 2_500));
  assert.equal(n, 1);
  g.stop();
  wss.close();
});

test("an odd heartbeat time from the server never becomes a runaway timer", async () => {
  const wss = new WebSocketServer({ port: 0 });
  let beats = 0;
  wss.on("connection", (s) => {
    s.on("message", (m) => {
      const op = JSON.parse(String(m)).op;
      if (op === 1) beats++;
      if (op === 1) s.send(JSON.stringify({ op: 11 }));
      if (op === 2) s.send(JSON.stringify({ op: 0, t: "READY", s: 1, d: {} }));
    });
    s.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 0 }, s: null, t: null }));
  });
  const g = startGateway(() => {}, () => {}, `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  try {
    await until(() => g.live());
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(beats, 0);
    assert.ok(g.live());
  } finally {
    g.stop();
    wss.close();
  }
});
