import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CH } from "@omp-ui/core/backend-channels";
import {
  encodeFrameDelivery,
  makeServerFrameStream,
  REMOTE_CLOSE_REVOKED,
  REMOTE_FRAME_KEY_PARAM,
  REMOTE_FRAME_WS_PATH,
  REMOTE_TOKEN_PARAM,
  REMOTE_WS_PATH,
} from "@omp-ui/server/protocol";
import { ANDROID_PINNED_BRIDGE, openRemoteSocket, PinnedTransportUnavailableError } from "./android-pinned-socket";
import { connectRemoteBackend } from "./remote-backend";

const KEY = "c".repeat(64);
const PINNED_ORIGIN = `https://omp-${"a1".repeat(24)}.invalid/`;

type Sent = { op: string; id: number; lane?: string; key?: string; text?: string };

const textDecoder = new TextDecoder("utf-8", { fatal: true });

/** Stands in for the androidx WebMessageListener injected object. */
class Bridge {
  readonly sent: Sent[] = [];
  readonly rawSent: Array<string | ArrayBuffer> = [];
  private readonly listeners: Array<(ev: MessageEvent) => void> = [];
  full = false;

  postMessage(message: string | ArrayBuffer): void {
    if (this.full) throw new Error("native send queue full");
    this.rawSent.push(message);
    if (message instanceof ArrayBuffer) {
      const view = new DataView(message);
      const id = view.getUint32(0, false);
      const text = textDecoder.decode(new Uint8Array(message, 4));
      this.sent.push({ op: "send", id, text });
    } else {
      this.sent.push(JSON.parse(message) as Sent);
    }
  }

  addEventListener(_type: "message", listener: (ev: MessageEvent) => void): void {
    this.listeners.push(listener);
  }

  deliver(data: string | ArrayBuffer): void {
    for (const listener of this.listeners) listener(new MessageEvent("message", { data }));
  }

  event(body: Record<string, unknown>): void {
    this.deliver(JSON.stringify(body));
  }

  binary(id: number, payload: Uint8Array): void {
    const out = new Uint8Array(4 + payload.byteLength);
    new DataView(out.buffer).setUint32(0, id, false);
    out.set(payload, 4);
    this.deliver(out.buffer);
  }

  opened(lane: string): Sent {
    const open = this.sent.findLast((m) => m.op === "open" && m.lane === lane);
    if (open === undefined) throw new Error(`no ${lane} open`);
    return open;
  }
}

class DirectSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: DirectSocket[] = [];
  constructor(readonly url: string) {
    super();
    DirectSocket.instances.push(this);
  }
}

function record(socket: WebSocket): { messages: unknown[]; closes: number[]; errors: number } {
  const seen = { messages: [] as unknown[], closes: [] as number[], errors: 0 };
  socket.addEventListener("message", (ev) => seen.messages.push(ev.data));
  socket.addEventListener("close", (ev) => seen.closes.push(ev.code));
  socket.addEventListener("error", () => seen.errors++);
  return seen;
}

let bridge: Bridge;

beforeEach(() => {
  DirectSocket.instances = [];
  bridge = new Bridge();
  vi.stubGlobal("WebSocket", DirectSocket);
  vi.stubGlobal("location", new URL(PINNED_ORIGIN));
  vi.stubGlobal(ANDROID_PINNED_BRIDGE, bridge);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("pinned Android transport", () => {
  it("opens lanes by name through the bridge and never dials upstream", () => {
    const reliable = openRemoteSocket("reliable");
    const frames = openRemoteSocket("frames", KEY);
    expect(DirectSocket.instances).toHaveLength(0);
    const r = bridge.opened("reliable");
    const f = bridge.opened("frames");
    expect(r).toEqual({ op: "open", id: r.id, lane: "reliable" });
    expect(f).toEqual({ op: "open", id: f.id, lane: "frames", key: KEY });
    expect(r.id).toBeGreaterThan(0);
    expect(f.id).toBeGreaterThan(r.id);
    expect(reliable.readyState).toBe(WebSocket.CONNECTING);
    expect(frames.readyState).toBe(WebSocket.CONNECTING);
  });

  it("rejects a frames lane without an exact lowercase hex key", () => {
    expect(() => openRemoteSocket("frames")).toThrow();
    expect(() => openRemoteSocket("frames", "C".repeat(64))).toThrow();
    expect(() => openRemoteSocket("frames", "c".repeat(63))).toThrow();
    expect(bridge.sent).toHaveLength(0);
  });

  it("delivers open, text, and send through the bridge by socket id", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    let opened = false;
    socket.addEventListener("open", () => (opened = true));
    bridge.event({ event: "open", id });
    expect(opened).toBe(true);
    expect(socket.readyState).toBe(WebSocket.OPEN);
    bridge.event({ event: "text", id, text: "{\"t\":\"ev\"}" });
    expect(seen.messages).toEqual(["{\"t\":\"ev\"}"]);
    socket.send("hello");
    expect(bridge.rawSent.at(-1)).toBeInstanceOf(ArrayBuffer);
    expect(bridge.sent.at(-1)).toEqual({ op: "send", id, text: "hello" });
  });

  it("frames outbound text with 4-byte id plus raw UTF-8 without double JSON escaping and fails explicitly above 64 MiB", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    bridge.event({ event: "open", id });

    const quoted = "\"\\".repeat(1024);
    socket.send(quoted);
    const raw = bridge.rawSent.at(-1);
    expect(raw).toBeInstanceOf(ArrayBuffer);
    expect((raw as ArrayBuffer).byteLength).toBe(4 + quoted.length);
    expect(bridge.sent.at(-1)).toEqual({ op: "send", id, text: quoted });

    // Oversized send (> 64 MiB UTF-8 bytes) fails explicitly with error + abnormal close.
    const oversized = "x".repeat(64 * 1024 * 1024 + 1);
    socket.send(oversized);
    await Promise.resolve();
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(seen.errors).toBe(1);
    expect(seen.closes).toEqual([1006]);
    expect(bridge.sent.at(-1)).toEqual({ op: "close", id });
  });

  it("strips the id prefix and preserves the binary payload byte for byte", () => {
    const socket = openRemoteSocket("frames", KEY);
    socket.binaryType = "arraybuffer";
    const seen = record(socket);
    const { id } = bridge.opened("frames");
    bridge.event({ event: "open", id });
    const payload = new Uint8Array([0, 255, 1, 2, 3, 0, 128]);
    bridge.binary(id, payload);
    expect(seen.messages).toHaveLength(1);
    expect(seen.messages[0]).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(seen.messages[0] as ArrayBuffer)).toEqual(payload);
  });

  it("ignores events and binary for stale or unknown ids", async () => {
    const first = openRemoteSocket("reliable");
    const stale = bridge.opened("reliable").id;
    bridge.event({ event: "open", id: stale });
    first.close();
    const second = openRemoteSocket("reliable");
    second.binaryType = "arraybuffer";
    const seen = record(second);
    const { id } = bridge.opened("reliable");
    expect(id).not.toBe(stale);
    bridge.event({ event: "open", id: stale });
    bridge.event({ event: "text", id: stale, text: "late" });
    bridge.binary(stale, new Uint8Array([9]));
    bridge.event({ event: "close", id: stale, code: REMOTE_CLOSE_REVOKED });
    bridge.event({ event: "text", id: 0, text: "zero" });
    expect(second.readyState).toBe(WebSocket.CONNECTING);
    bridge.event({ event: "open", id });
    bridge.event({ event: "text", id: stale, text: "late" });
    await Promise.resolve();
    expect(seen.messages).toEqual([]);
    expect(seen.closes).toEqual([]);
    expect(second.readyState).toBe(WebSocket.OPEN);
  });

  it("propagates the native close code and tells native when the page closes", async () => {
    const native = openRemoteSocket("reliable");
    const seen = record(native);
    const nativeId = bridge.opened("reliable").id;
    bridge.event({ event: "open", id: nativeId });
    bridge.event({ event: "close", id: nativeId, code: REMOTE_CLOSE_REVOKED });
    await Promise.resolve();
    expect(seen.closes).toEqual([REMOTE_CLOSE_REVOKED]);
    expect(native.readyState).toBe(WebSocket.CLOSED);

    const local = openRemoteSocket("frames", KEY);
    const localId = bridge.opened("frames").id;
    bridge.event({ event: "open", id: localId });
    local.close();
    expect(bridge.sent.at(-1)).toEqual({ op: "close", id: localId });
    expect(local.readyState).toBe(WebSocket.CLOSED);
  });

  it("closes locally with an abnormal code when native reports a failure", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    bridge.event({ event: "open", id });
    bridge.event({ event: "error", id });
    await Promise.resolve();
    expect(seen.errors).toBe(1);
    expect(seen.closes).toEqual([1006]);
    expect(bridge.sent.at(-1)).toEqual({ op: "close", id });
  });

  it("latches abnormal close before dispatching error so close() inside error listener cannot produce 1005", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    bridge.event({ event: "open", id });
    socket.addEventListener("error", () => {
      socket.close();
    });
    bridge.event({ event: "error", id });
    await Promise.resolve();
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(seen.errors).toBe(1);
    expect(seen.closes).toEqual([1006]);
    expect(bridge.sent.filter((m) => m.op === "close")).toEqual([{ op: "close", id }]);
  });

  it("delivers exactly one 1006 when both error and close events arrive from native", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    bridge.event({ event: "open", id });
    bridge.event({ event: "error", id });
    bridge.event({ event: "close", id, code: 1006 });
    await Promise.resolve();
    expect(seen.errors).toBe(1);
    expect(seen.closes).toEqual([1006]);
  });

  it("closes locally instead of queueing when the native send queue overflows", async () => {
    const socket = openRemoteSocket("reliable");
    const seen = record(socket);
    const { id } = bridge.opened("reliable");
    bridge.event({ event: "open", id });
    bridge.full = true;
    socket.send("one too many");
    await Promise.resolve();
    expect(socket.readyState).toBe(WebSocket.CLOSED);
    expect(seen.closes).toEqual([1006]);
    bridge.full = false;
    socket.send("after close");
    expect(bridge.sent.filter((m) => m.op === "send")).toEqual([]);
  });

  it("refuses to open without a compatible bridge rather than dialing directly", () => {
    vi.stubGlobal(ANDROID_PINNED_BRIDGE, undefined);
    expect(() => openRemoteSocket("reliable")).toThrow(PinnedTransportUnavailableError);
    vi.stubGlobal(ANDROID_PINNED_BRIDGE, { postMessage() {} });
    expect(() => openRemoteSocket("reliable")).toThrow(PinnedTransportUnavailableError);
    vi.stubGlobal(ANDROID_PINNED_BRIDGE, { postMessage: true, addEventListener() {} });
    expect(() => openRemoteSocket("reliable")).toThrow(PinnedTransportUnavailableError);
    expect(DirectSocket.instances).toHaveLength(0);
  });

  it("fails the remote boot with the bridge error when the bridge is missing", async () => {
    vi.stubGlobal(ANDROID_PINNED_BRIDGE, undefined);
    await expect(connectRemoteBackend()).rejects.toBeInstanceOf(PinnedTransportUnavailableError);
    expect(DirectSocket.instances).toHaveLength(0);
  });

  it("pairs both lanes and delivers frame payloads through the bridge", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout: globalThis.setTimeout });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ status: 200 }));
    const connecting = connectRemoteBackend();
    const reliable = bridge.opened("reliable").id;
    bridge.event({ event: "open", id: reliable });
    bridge.event({ event: "text", id: reliable, text: JSON.stringify(makeServerFrameStream(KEY)) });
    const frames = bridge.opened("frames");
    expect(frames.key).toBe(KEY);
    bridge.event({ event: "open", id: frames.id });
    const { backend } = await connecting;

    const received: unknown[] = [];
    backend.onBrowserPaneFrame((tabId, payload) => received.push([tabId, payload]));
    const frame = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 42]);
    bridge.binary(frames.id, encodeFrameDelivery(7, CH.onBrowserPaneFrame, "tab-1", frame));
    await vi.advanceTimersByTimeAsync(0);
    expect(received).toHaveLength(1);
    const [tabId, payload] = received[0] as [string, Uint8Array];
    expect(tabId).toBe("tab-1");
    expect(new Uint8Array(payload)).toEqual(frame);
    const ack = bridge.sent.findLast((m) => m.op === "send" && m.id === frames.id);
    expect(ack).toBeDefined();
    expect(DirectSocket.instances).toHaveLength(0);
  });
});

describe("direct browser transport", () => {
  it("dials the page host with the cold-load token and the frame key", () => {
    vi.stubGlobal("location", new URL("https://remote.test:7777/?t=cold%20token"));
    openRemoteSocket("reliable");
    openRemoteSocket("frames", KEY);
    const [reliable, frames] = DirectSocket.instances.map((s) => new URL(s.url));
    expect(reliable!.protocol).toBe("wss:");
    expect(reliable!.host).toBe("remote.test:7777");
    expect(reliable!.pathname).toBe(REMOTE_WS_PATH);
    expect(reliable!.searchParams.get(REMOTE_TOKEN_PARAM)).toBe("cold token");
    expect(reliable!.searchParams.has(REMOTE_FRAME_KEY_PARAM)).toBe(false);
    expect(frames!.pathname).toBe(REMOTE_FRAME_WS_PATH);
    expect(frames!.searchParams.get(REMOTE_TOKEN_PARAM)).toBe("cold token");
    expect(frames!.searchParams.get(REMOTE_FRAME_KEY_PARAM)).toBe(KEY);
    expect(bridge.sent).toHaveLength(0);
  });

  it("uses ws over plain HTTP and omits an absent token", () => {
    vi.stubGlobal("location", new URL("http://192.168.1.5:7777/"));
    openRemoteSocket("reliable");
    const url = new URL(DirectSocket.instances[0]!.url);
    expect(url.protocol).toBe("ws:");
    expect(url.searchParams.has(REMOTE_TOKEN_PARAM)).toBe(false);
  });

  it("does not treat lookalike hosts as pinned origins", () => {
    for (const origin of [
      `http://omp-${"a1".repeat(24)}.invalid/`,
      `https://omp-${"g1".repeat(24)}.invalid/`,
      `https://omp-${"a1".repeat(23)}.invalid/`,
      `https://x.omp-${"a1".repeat(24)}.invalid/`,
    ]) {
      vi.stubGlobal("location", new URL(origin));
      openRemoteSocket("reliable");
    }
    expect(DirectSocket.instances).toHaveLength(4);
    expect(bridge.sent).toHaveLength(0);
  });
});
