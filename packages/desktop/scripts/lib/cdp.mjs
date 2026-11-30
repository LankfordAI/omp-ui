// Minimal Chrome DevTools Protocol client shared by the headless scripts
// (routines-smoke.mjs, perf-launch.mjs). Node's global WebSocket, no deps.
import * as fs from "node:fs";
import * as path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Cdp {
  /** `baseDir` is what screenshot() reports its paths relative to. */
  static async connect(wsUrl, { baseDir = process.cwd() } = {}) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error(`CDP connect failed: ${wsUrl}`)), { once: true });
    });
    return new Cdp(ws, baseDir);
  }
  constructor(ws, baseDir) {
    this.ws = ws;
    this.baseDir = baseDir;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      const waiter = msg.id === undefined ? undefined : this.pending.get(msg.id);
      if (waiter === undefined) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`${msg.error.message} (${waiter.method})`));
      else waiter.resolve(msg.result);
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** Evaluates `fn(arg)` in the page's main world; promises are awaited. */
  async run(fn, arg) {
    const res = await this.send("Runtime.evaluate", {
      expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`page threw: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    }
    return res.result.value;
  }
  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    return path.relative(this.baseDir, file);
  }
  async key(key, code, keyCode, modifiers) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, modifiers });
    }
  }
  close() {
    this.ws.close();
  }
}

export async function waitFor(probe, timeoutMs, what) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      // A throwing probe is just "not ready yet" (e.g. pageTarget's fetch
      // racing the pane client's CDP bind); only a plain timeout fails.
      last = await probe();
    } catch {
      last = undefined;
    }
    if (last !== undefined && last !== null && last !== false) return last;
    if (Date.now() - start > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(250);
  }
}

export async function pageTarget(port, accept) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  return list.find((t) => t.type === "page" && accept(t.url)) ?? null;
}
