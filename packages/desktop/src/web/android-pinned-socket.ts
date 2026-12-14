import {
  REMOTE_FRAME_KEY_PARAM,
  REMOTE_FRAME_WS_PATH,
  REMOTE_TOKEN_PARAM,
  REMOTE_WS_PATH,
} from "@omp-ui/server/protocol";

// One seam for both remote sockets. A normal browser dials the host directly. The omp-ui
// Android app instead loads the hosted page from a virtual `omp-<pin>.invalid` HTTPS origin and
// owns the certificate-pinned upstream itself; there the page must route every socket through the
// injected native bridge and never dial upstream (the virtual host would not resolve anyway, and a
// direct dial would bypass the pin).

export type RemoteLane = "reliable" | "frames";

/** Name of the WebMessageListener object the Android app injects into pinned origins. */
export const ANDROID_PINNED_BRIDGE = "__ompAndroidPinnedSockets";

const PINNED_HOST = /^omp-[0-9a-f]{48}\.invalid$/;
const FRAME_KEY = /^[0-9a-f]{64}$/;
// Native ids are positive signed 32-bit Ints; the binary prefix carries the same value unsigned.
const MAX_SOCKET_ID = 0x7fff_ffff;
const ABNORMAL_CLOSE = 1006;
const NO_STATUS_CLOSE = 1005;
const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const textEncoder = new TextEncoder();

/** The androidx WebMessageListener injected object's documented EventTarget-compatible surface. */
interface PinnedBridge {
  postMessage(message: string | ArrayBuffer): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
}

type NativeEvent =
  | { event: "open"; id: number }
  | { event: "text"; id: number; text: string }
  | { event: "error"; id: number }
  | { event: "close"; id: number; code: number };

function socketUrl(path: string, key?: string): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  const url = new URL(`${scheme}//${location.host}${path}`);
  const token = new URLSearchParams(location.search).get(REMOTE_TOKEN_PARAM);
  // The cookie covers the normal case; the query keeps a cold load working.
  if (token) url.searchParams.set(REMOTE_TOKEN_PARAM, token);
  if (key) url.searchParams.set(REMOTE_FRAME_KEY_PARAM, key);
  return url.href;
}

function isSocketId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_SOCKET_ID;
}

function parseNativeEvent(raw: string): NativeEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const f = value as { event?: unknown; id?: unknown; text?: unknown; code?: unknown };
  if (!isSocketId(f.id)) return null;
  switch (f.event) {
    case "open":
    case "error":
      return { event: f.event, id: f.id };
    case "text":
      return typeof f.text === "string" ? { event: "text", id: f.id, text: f.text } : null;
    case "close":
      return {
        event: "close",
        id: f.id,
        code: typeof f.code === "number" && Number.isInteger(f.code) && f.code >= 1000 && f.code <= 4999
          ? f.code
          : ABNORMAL_CLOSE,
      };
    default:
      return null;
  }
}

/** Thrown when a pinned origin lacks a usable native bridge; the page must not fall back to a direct dial. */
export class PinnedTransportUnavailableError extends Error {
  constructor() {
    super("this omp-ui Android app cannot open pinned connections — update the app and pair again");
    this.name = "PinnedTransportUnavailableError";
  }
}

function findBridge(): PinnedBridge | null {
  const candidate: unknown = (globalThis as Record<string, unknown>)[ANDROID_PINNED_BRIDGE];
  if (typeof candidate !== "object" || candidate === null) return null;
  const b = candidate as Partial<PinnedBridge>;
  return typeof b.postMessage === "function" && typeof b.addEventListener === "function"
    ? (candidate as PinnedBridge)
    : null;
}

class PinnedSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState: number = PinnedSocket.CONNECTING;
  binaryType: BinaryType = "blob";

  constructor(
    private readonly mux: PinnedMux,
    readonly id: number,
  ) {
    super();
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState === PinnedSocket.CONNECTING) {
      throw new DOMException("pinned socket is still connecting", "InvalidStateError");
    }
    if (this.readyState !== PinnedSocket.OPEN) return;
    if (typeof data !== "string") {
      throw new TypeError("the pinned transport carries text frames only");
    }
    this.mux.postSend(this, data);
  }

  close(code?: number): void {
    if (this.readyState === PinnedSocket.CLOSING || this.readyState === PinnedSocket.CLOSED) return;
    this.mux.post(this, { op: "close", id: this.id });
    this.finish(code ?? NO_STATUS_CLOSE, true);
  }

  /** Native accepted the upstream handshake. */
  opened(): void {
    if (this.readyState !== PinnedSocket.CONNECTING) return;
    this.readyState = PinnedSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  text(text: string): void {
    if (this.readyState !== PinnedSocket.OPEN) return;
    this.dispatchEvent(new MessageEvent("message", { data: text }));
  }

  binary(payload: ArrayBuffer): void {
    if (this.readyState !== PinnedSocket.OPEN) return;
    const data = this.binaryType === "arraybuffer" ? payload : new Blob([payload]);
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  /** Native failure (including an overflowing native send queue): error, then a local abnormal close. */
  failed(): void {
    if (this.readyState === PinnedSocket.CLOSING || this.readyState === PinnedSocket.CLOSED) return;
    this.mux.post(this, { op: "close", id: this.id });
    this.finish(ABNORMAL_CLOSE, false);
    this.dispatchEvent(new Event("error"));
  }

  finish(code: number, wasClean: boolean): void {
    if (this.readyState === PinnedSocket.CLOSED) return;
    this.readyState = PinnedSocket.CLOSED;
    this.mux.release(this);
    // Like a browser socket, close is observed after the current task: a failure while opening
    // must still reach listeners attached right after openRemoteSocket returns. Plain Event +
    // fields because CloseEvent is not constructible in every runtime this runs under.
    queueMicrotask(() =>
      this.dispatchEvent(Object.assign(new Event("close"), { code, wasClean, reason: "" })),
    );
  }
}

/** Demultiplexes the single native bridge into per-socket events by id. */
class PinnedMux {
  private readonly sockets = new Map<number, PinnedSocket>();

  constructor(readonly bridge: PinnedBridge) {
    bridge.addEventListener("message", (ev) => this.receive(ev.data));
  }

  open(lane: RemoteLane, key: string | undefined): PinnedSocket {
    if (nextSocketId > MAX_SOCKET_ID) throw new Error("pinned socket ids exhausted — reload the page");
    const socket = new PinnedSocket(this, nextSocketId++);
    this.sockets.set(socket.id, socket);
    this.post(socket, key === undefined ? { op: "open", id: socket.id, lane } : { op: "open", id: socket.id, lane, key });
    return socket;
  }

  post(socket: PinnedSocket, message: object): void {
    try {
      this.bridge.postMessage(JSON.stringify(message));
    } catch {
      // The bridge refused the message (torn down, or native rejected it): this socket cannot
      // continue. Close locally rather than queue anything on this side.
      socket.finish(ABNORMAL_CLOSE, false);
    }
  }

  postSend(socket: PinnedSocket, text: string): void {
    // Prefix with 4-byte unsigned socket id + raw UTF-8 bytes so the payload is never JSON-escaped
    // a second time and the 64 MiB limit applies strictly to original wire text bytes.
    const encoded = textEncoder.encode(text);
    if (encoded.byteLength > MAX_MESSAGE_BYTES) {
      socket.failed();
      return;
    }
    const frame = new Uint8Array(4 + encoded.byteLength);
    new DataView(frame.buffer).setUint32(0, socket.id, false);
    frame.set(encoded, 4);
    try {
      this.bridge.postMessage(frame.buffer);
    } catch {
      socket.finish(ABNORMAL_CLOSE, false);
    }
  }

  release(socket: PinnedSocket): void {
    if (this.sockets.get(socket.id) === socket) this.sockets.delete(socket.id);
  }

  private receive(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      if (data.byteLength < 4) return;
      const socket = this.sockets.get(new DataView(data).getUint32(0, false));
      socket?.binary(data.slice(4));
      return;
    }
    if (typeof data !== "string") return;
    const event = parseNativeEvent(data);
    if (event === null) return;
    // Unknown ids are stale (already closed here) or never issued: drop them.
    const socket = this.sockets.get(event.id);
    if (socket === undefined) return;
    switch (event.event) {
      case "open":
        socket.opened();
        return;
      case "text":
        socket.text(event.text);
        return;
      case "error":
        socket.failed();
        return;
      case "close":
        socket.finish(event.code, event.code !== ABNORMAL_CLOSE);
        return;
    }
  }
}

// Page-wide so ids stay monotonic even if the bridge object is ever replaced.
let nextSocketId = 1;
let mux: PinnedMux | null = null;

function pinnedMux(): PinnedMux {
  const bridge = findBridge();
  if (bridge === null) throw new PinnedTransportUnavailableError();
  if (mux === null || mux.bridge !== bridge) mux = new PinnedMux(bridge);
  return mux;
}

/**
 * Opens one remote lane. Pinned Android origins go through the native bridge (lane names only,
 * native authenticates); everywhere else this is a direct WebSocket to the page's own host.
 */
export function openRemoteSocket(lane: RemoteLane, frameKey?: string): WebSocket {
  if (lane === "frames" ? frameKey === undefined || !FRAME_KEY.test(frameKey) : frameKey !== undefined) {
    throw new Error(`invalid frame key for the ${lane} lane`);
  }
  if (location.protocol === "https:" && PINNED_HOST.test(location.hostname)) {
    // PinnedSocket implements the WebSocket surface remote-backend drives (readyState, binaryType,
    // send, close, open/message/error/close events); it never offers url/protocol/extensions.
    return pinnedMux().open(lane, frameKey) as unknown as WebSocket;
  }
  return new WebSocket(
    lane === "frames" ? socketUrl(REMOTE_FRAME_WS_PATH, frameKey) : socketUrl(REMOTE_WS_PATH),
  );
}
