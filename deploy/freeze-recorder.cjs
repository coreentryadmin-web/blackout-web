"use strict";
/**
 * Says what is running when the server stops answering.
 *
 * The market-worker locks up for a minute or two several times a day and its health check then kills
 * it. Nothing is logged, because a blocked process can't log. This starts a second thread that expects a
 * heartbeat from the main one. When the heartbeat stops, it pauses the main thread through the
 * debugger, writes down the call stack, and lets it carry on.
 *
 * Loaded with NODE_OPTIONS=--require by deploy/market-worker.mjs. FREEZE_RECORDER=0 turns it off.
 */
const { Worker, isMainThread, workerData } = require("node:worker_threads");
const LATE_MS = 5000;
const AGAIN_MS = 15000;

if (isMainThread) {
  // Only the server itself, not every small script npm or Next starts.
  if (process.env.FREEZE_RECORDER !== "0" && /server\.js$/.test(process.argv[1] || "")) {
    const beat = new Int32Array(new SharedArrayBuffer(4));
    setInterval(() => Atomics.add(beat, 0, 1), 500).unref();
    const w = new Worker(__filename, { workerData: beat, execArgv: [], env: { ...process.env, NODE_OPTIONS: "" } });
    w.on("error", (e) => console.warn("[freeze-recorder] off:", e.message));
    w.unref();
  }
} else {
  const { Session } = require("node:inspector");
  const { writeSync } = require("node:fs");
  // Straight to the file descriptor: a worker's console goes through the main thread, which is stuck.
  const say = (m) => writeSync(2, `[freeze-recorder] ${m}\n`);
  let seen = Atomics.load(workerData, 0);
  let since = Date.now();
  let told = 0;

  const capture = (ms) => {
    const s = new Session();
    s.connectToMainThread();
    const end = () => {
      try {
        s.post("Debugger.resume");
        s.post("Debugger.disable");
        s.disconnect();
      } catch {
        /* already gone */
      }
    };
    const giveUp = setTimeout(() => {
      say(`main thread silent for ${Math.round(ms / 1000)}s and not running JavaScript (garbage collection or a native call)`);
      end();
    }, 4000);
    const files = new Map();
    s.on("Debugger.scriptParsed", ({ params }) => files.set(params.scriptId, params.url));
    s.on("Debugger.paused", ({ params }) => {
      clearTimeout(giveUp);
      const stack = params.callFrames.slice(0, 12).map((f) => `${f.functionName || "(anonymous)"} ${(f.url || files.get(f.location.scriptId) || "").split("/").slice(-3).join("/")}:${f.location.lineNumber + 1}:${(f.location.columnNumber || 0) + 1}`);
      const m = process.memoryUsage();
      say(`main thread blocked for ${Math.round(ms / 1000)}s, memory ${Math.round(m.rss / 1048576)}MB, at: ${stack.join(" < ")}`);
      end();
    });
    s.post("Debugger.enable", () => s.post("Debugger.pause"));
  };

  setInterval(() => {
    const now = Date.now();
    const n = Atomics.load(workerData, 0);
    if (n !== seen) {
      if (told) say(`main thread answered again after ${Math.round((now - since) / 1000)}s`);
      seen = n;
      since = now;
      told = 0;
      return;
    }
    if (now - since > LATE_MS && now - told > AGAIN_MS) {
      told = now;
      capture(now - since);
    }
  }, 500);
}
