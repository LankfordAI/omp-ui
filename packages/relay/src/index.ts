import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  isAllowedGuestHttpRequest,
  isAllowedGuestWsUpgrade,
  sanitizeGuestRequestHeaders,
} from "./allowlist.ts";
import { defaultRelayLogSink, emitRelayLog, type RelayLogSink } from "./logger.ts";
import {
  decodeFrame,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  FrameType,
  RELAY_CONNECT_PATH,
  RELAY_HEARTBEAT_MS,
  RELAY_HTTP_UPSTREAM_TIMEOUT_MS,
  RELAY_MAX_CONCURRENT_HTTP_STREAMS,
  RELAY_MAX_CONCURRENT_WS_STREAMS,
  RELAY_MAX_HTTP_BODY_BYTES,
  RELAY_MAX_MISSED_PONGS,
  RELAY_MAX_WS_PAYLOAD_BYTES,
  RELAY_PROTOCOL_VERSION,
  verifyRelayTokenHash,
  type HelloAckPayload,
  type HttpResStartPayload,
  type WsClosePayload,
  type WsRejectPayload,
} from "./protocol.ts";

export interface RelaySubdomainHostEntry {
  slug: string;
  tokenHash: string;
}

export interface ShareRelayServerOptions {
  bind?: string;
  port?: number;
  routingMode: "single-host" | "subdomain";
  /** Required when routingMode === "single-host": bare https:// origin. */
  publicUrl?: string;
  /** Required when routingMode === "single-host": SHA-256 hex hash of host token. */
  tokenHash?: string;
  /** Required when routingMode === "subdomain": base domain (e.g. share.example.com). */
  baseDomain?: string;
  /** Optional explicit port for subdomain public origins (used in TLS tests). */
  publicPort?: number;
  /** Required when routingMode === "subdomain": allowed host slug + tokenHash list. */
  hosts?: RelaySubdomainHostEntry[];
  /** Direct TLS key & cert; omit only when running behind a reverse proxy with trustProxy: true. */
  tls?: { cert: string | Buffer; key: string | Buffer };
  /** When true without direct TLS, requires X-Forwarded-Proto: https on guest requests. */
  trustProxy?: boolean;
  heartbeatMs?: number;
  upstreamTimeoutMs?: number;
  log?: RelayLogSink | null;
}

export interface ShareRelayServerHandle {
  readonly port: number;
  readonly protocol: "https" | "http";
  connectedSlots(): string[];
  close(): Promise<void>;
}

interface PendingHttpStream {
  res: ServerResponse;
  timer: NodeJS.Timeout;
  headersSent: boolean;
  slot: string;
  method: string;
  rawPath: string;
  startedAt: number;
}

interface PendingWsUpgrade {
  req: IncomingMessage;
  socket: Duplex;
  head: Buffer;
  timer: NodeJS.Timeout;
}

const RELAY_MAX_HTTP_RES_BUFFER_BYTES = 8 * 1024 * 1024;
const RELAY_MAX_WS_BUFFER_BYTES = 16 * 1024 * 1024;

interface ConnectedHostSlot {
  slot: string;
  sessionId: string;
  publicOrigin: string;
  publicHost: string;
  ws: WebSocket;
  missedPongs: number;
  heartbeatTimer: NodeJS.Timeout;
  nextStreamId: number;
  httpStreams: Map<number, PendingHttpStream>;
  pendingWs: Map<number, PendingWsUpgrade>;
  activeWs: Map<number, WebSocket>;
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function singleHeader(req: IncomingMessage, name: string): string | null {
  const val = req.headers[name];
  if (typeof val === "string") return val;
  if (Array.isArray(val) && val.length > 0) return val[0] ?? null;
  return null;
}

function parseBearerToken(req: IncomingMessage): string | null {
  const auth = singleHeader(req, "authorization");
  if (!auth) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  return match ? match[1] : null;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1" || addr === "localhost";
}

function isRequestHttps(req: IncomingMessage, directTls: boolean, trustProxy: boolean): boolean {
  if (directTls) return true;
  if (!trustProxy) return false;
  if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
  const proto = singleHeader(req, "x-forwarded-proto");
  if (!proto) return false;
  return proto.split(",")[0]?.trim().toLowerCase() === "https";
}

function rejectHttp(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function startShareRelayServer(opts: ShareRelayServerOptions): Promise<ShareRelayServerHandle> {
  const directTls = opts.tls !== undefined;
  const trustProxy = opts.trustProxy === true;
  if (!directTls && !trustProxy) {
    return Promise.reject(
      new Error("Relay requires either direct TLS (--tls-cert/--tls-key) or --trust-proxy behind an HTTPS reverse proxy"),
    );
  }
  const bind = opts.bind ?? (trustProxy && !directTls ? "127.0.0.1" : "0.0.0.0");
  if (trustProxy && !directTls && !isLoopbackAddress(bind)) {
    return Promise.reject(
      new Error("--trust-proxy without direct TLS requires a loopback bind address (127.0.0.1 or ::1)"),
    );
  }
  const port = opts.port ?? 0;
  const heartbeatMs = opts.heartbeatMs ?? RELAY_HEARTBEAT_MS;
  const upstreamTimeoutMs = opts.upstreamTimeoutMs ?? RELAY_HTTP_UPSTREAM_TIMEOUT_MS;
  const logSink = opts.log === undefined ? defaultRelayLogSink : opts.log;

  let singleOrigin: URL | null = null;
  if (opts.routingMode === "single-host") {
    if (!opts.publicUrl || !opts.tokenHash) {
      return Promise.reject(new Error("single-host mode requires publicUrl and tokenHash"));
    }
    singleOrigin = new URL(opts.publicUrl);
    if (singleOrigin.protocol !== "https:") {
      return Promise.reject(new Error("publicUrl must use https://"));
    }
  } else {
    if (!opts.baseDomain || !opts.hosts) {
      return Promise.reject(new Error("subdomain mode requires baseDomain and hosts"));
    }
  }

  const hostMap = new Map<string, string>();
  if (opts.routingMode === "subdomain" && opts.hosts) {
    for (const h of opts.hosts) {
      hostMap.set(h.slug.toLowerCase(), h.tokenHash.toLowerCase());
    }
  }

  const slots = new Map<string, ConnectedHostSlot>();
  const controlWss = new WebSocketServer({ noServer: true, maxPayload: RELAY_MAX_WS_PAYLOAD_BYTES + 1024 });
  const guestWss = new WebSocketServer({ noServer: true, maxPayload: RELAY_MAX_WS_PAYLOAD_BYTES });

  const teardownSlot = (entry: ConnectedHostSlot, closeCode: number, reason: string): void => {
    clearInterval(entry.heartbeatTimer);
    if (slots.get(entry.slot) === entry) {
      slots.delete(entry.slot);
    }
    for (const [streamId, pending] of entry.httpStreams) {
      clearTimeout(pending.timer);
      if (!pending.headersSent) {
        rejectHttp(pending.res, 503, "host disconnected");
      } else {
        pending.res.destroy();
      }
      entry.httpStreams.delete(streamId);
    }
    for (const [streamId, pending] of entry.pendingWs) {
      clearTimeout(pending.timer);
      rejectUpgrade(pending.socket, 503, "Service Unavailable");
      entry.pendingWs.delete(streamId);
    }
    for (const [streamId, gws] of entry.activeWs) {
      if (gws.readyState === WebSocket.OPEN || gws.readyState === WebSocket.CONNECTING) {
        gws.close(closeCode, reason);
      }
      entry.activeWs.delete(streamId);
    }
    emitRelayLog(logSink, "host_disconnected", { slot: entry.slot });
  };

  const isExpectedSingleHost = (req: IncomingMessage): boolean => {
    const rawHost = singleHeader(req, "host");
    if (!rawHost || !singleOrigin) return false;
    const expectedHost = singleOrigin.host.toLowerCase();
    const expectedHostname = singleOrigin.hostname.toLowerCase();
    const presented = rawHost.trim().toLowerCase();
    if (presented === expectedHost) return true;
    // Allow explicit :443 when publicUrl omitted default port 443, or bare hostname behind reverse proxy
    if (singleOrigin.port === "" && (presented === expectedHostname || presented === `${expectedHostname}:443`)) {
      return true;
    }
    return false;
  };

  const resolveSlotForGuestHost = (req: IncomingMessage): ConnectedHostSlot | null => {
    if (opts.routingMode === "single-host") {
      if (!isExpectedSingleHost(req)) return null;
      return slots.get("default") ?? null;
    }
    const rawHost = singleHeader(req, "host");
    if (!rawHost || !opts.baseDomain) return null;
    const hostname = rawHost.split(":")[0]?.toLowerCase() ?? "";
    const suffix = `.${opts.baseDomain.toLowerCase()}`;
    if (!hostname.endsWith(suffix)) return null;
    const slug = hostname.slice(0, -suffix.length);
    if (!slug || slug.includes(".")) return null;
    return slots.get(slug) ?? null;
  };

  const handleControlFrame = (entry: ConnectedHostSlot, raw: RawData): void => {
    const frame = decodeFrame(rawDataToBuffer(raw));
    if (!frame) return;
    switch (frame.type) {
      case FrameType.PONG:
        entry.missedPongs = 0;
        return;
      case FrameType.PING:
        if (entry.ws.readyState === WebSocket.OPEN) {
          entry.ws.send(encodeFrame(FrameType.PONG, 0));
        }
        return;
      case FrameType.HOST_SHUTDOWN:
        teardownSlot(entry, 4001, "host_shutdown");
        if (entry.ws.readyState === WebSocket.OPEN) entry.ws.close(1000, "host_shutdown");
        return;
      case FrameType.HTTP_RES_START: {
        const pending = entry.httpStreams.get(frame.streamId);
        if (!pending || pending.headersSent) return;
        const meta = decodeJsonPayload<HttpResStartPayload>(frame.payload);
        if (!meta) return;
        pending.headersSent = true;
        // Preserve multi-value headers (e.g. multiple Set-Cookie headers)
        const grouped = new Map<string, string[]>();
        for (const [k, v] of meta.headers) {
          const lower = k.toLowerCase();
          if (lower === "transfer-encoding" || lower === "connection") continue;
          const arr = grouped.get(lower) ?? [];
          arr.push(v);
          grouped.set(lower, arr);
        }
        for (const [k, vals] of grouped) {
          pending.res.setHeader(k, vals.length === 1 ? vals[0]! : vals);
        }
        pending.res.statusCode = meta.status;
        emitRelayLog(logSink, "guest_http", {
          slot: pending.slot,
          method: pending.method,
          rawPath: pending.rawPath,
          status: meta.status,
          durationMs: Date.now() - pending.startedAt,
        });
        return;
      }
      case FrameType.HTTP_RES_BODY: {
        const pending = entry.httpStreams.get(frame.streamId);
        if (!pending) return;
        if (
          pending.res.destroyed ||
          pending.res.writableLength + frame.payload.length > RELAY_MAX_HTTP_RES_BUFFER_BYTES
        ) {
          clearTimeout(pending.timer);
          entry.httpStreams.delete(frame.streamId);
          pending.res.destroy();
          if (entry.ws.readyState === WebSocket.OPEN) {
            entry.ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, frame.streamId));
          }
          return;
        }
        if (!pending.headersSent) {
          pending.headersSent = true;
          pending.res.statusCode = 200;
        }
        // Never pause the shared host control socket (would stall PING/PONG heartbeats and other guests);
        // per-stream memory is strictly bounded by the RELAY_MAX_HTTP_RES_BUFFER_BYTES check above.
        pending.res.write(frame.payload);
        return;
      }
      case FrameType.HTTP_RES_END: {
        const pending = entry.httpStreams.get(frame.streamId);
        if (!pending) return;
        clearTimeout(pending.timer);
        entry.httpStreams.delete(frame.streamId);
        pending.res.end();
        return;
      }
      case FrameType.HTTP_RES_ABORT: {
        const pending = entry.httpStreams.get(frame.streamId);
        if (!pending) return;
        clearTimeout(pending.timer);
        entry.httpStreams.delete(frame.streamId);
        if (!pending.headersSent) {
          rejectHttp(pending.res, 502, "upstream aborted");
        } else {
          pending.res.destroy();
        }
        return;
      }
      case FrameType.WS_OPENED: {
        const pending = entry.pendingWs.get(frame.streamId);
        if (!pending) return;
        clearTimeout(pending.timer);
        entry.pendingWs.delete(frame.streamId);
        guestWss.handleUpgrade(pending.req, pending.socket, pending.head, (gws) => {
          entry.activeWs.set(frame.streamId, gws);
          gws.on("message", (msg, isBinary) => {
            if (entry.ws.readyState !== WebSocket.OPEN) return;
            const buf = rawDataToBuffer(msg);
            if (entry.ws.bufferedAmount + buf.length > RELAY_MAX_WS_BUFFER_BYTES) {
              gws.close(1008, "backpressure_limit");
              return;
            }
            entry.ws.send(
              encodeFrame(isBinary ? FrameType.WS_DATA_BIN : FrameType.WS_DATA_TEXT, frame.streamId, buf),
            );
          });
          gws.on("close", (code, reasonBuf) => {
            entry.activeWs.delete(frame.streamId);
            if (entry.ws.readyState === WebSocket.OPEN) {
              const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
              entry.ws.send(
                encodeJsonFrame(FrameType.WS_CLOSE, frame.streamId, {
                  code: safeCode,
                  reason: reasonBuf.toString("utf8").slice(0, 120),
                } satisfies WsClosePayload),
              );
            }
          });
          gws.on("error", () => {
            entry.activeWs.delete(frame.streamId);
          });
        });
        return;
      }
      case FrameType.WS_REJECT: {
        const pending = entry.pendingWs.get(frame.streamId);
        if (!pending) return;
        clearTimeout(pending.timer);
        entry.pendingWs.delete(frame.streamId);
        const rej = decodeJsonPayload<WsRejectPayload>(frame.payload);
        const status = rej?.status ?? 401;
        rejectUpgrade(pending.socket, status, rej?.reason ?? "Unauthorized");
        return;
      }
      case FrameType.WS_DATA_TEXT:
      case FrameType.WS_DATA_BIN: {
        const gws = entry.activeWs.get(frame.streamId);
        if (!gws || gws.readyState !== WebSocket.OPEN) return;
        if (gws.bufferedAmount + frame.payload.length > RELAY_MAX_WS_BUFFER_BYTES) {
          entry.activeWs.delete(frame.streamId);
          gws.close(1008, "slow_consumer");
          if (entry.ws.readyState === WebSocket.OPEN) {
            entry.ws.send(
              encodeJsonFrame(FrameType.WS_CLOSE, frame.streamId, {
                code: 1008,
                reason: "slow_consumer",
              } satisfies WsClosePayload),
            );
          }
          return;
        }
        if (frame.type === FrameType.WS_DATA_TEXT) {
          gws.send(frame.payload.toString("utf8"));
        } else {
          gws.send(frame.payload);
        }
        return;
      }
      case FrameType.WS_CLOSE: {
        const gws = entry.activeWs.get(frame.streamId);
        if (!gws) return;
        entry.activeWs.delete(frame.streamId);
        const closePayload = decodeJsonPayload<WsClosePayload>(frame.payload);
        const code = closePayload?.code ?? 1000;
        const reason = closePayload?.reason ?? "";
        if (gws.readyState === WebSocket.OPEN || gws.readyState === WebSocket.CONNECTING) {
          gws.close(code, reason);
        }
        return;
      }
      default:
        return;
    }
  };

  const requestHandler = (req: IncomingMessage, res: ServerResponse): void => {
    const rawUrl = req.url ?? "/";
    if (!isRequestHttps(req, directTls, trustProxy)) {
      rejectHttp(res, 426, "HTTPS required");
      return;
    }
    if (!isAllowedGuestHttpRequest(req.method, rawUrl)) {
      rejectHttp(res, 404, "not found");
      return;
    }
    if (opts.routingMode === "single-host" && !isExpectedSingleHost(req)) {
      rejectHttp(res, 404, "not found");
      return;
    }
    const entry = resolveSlotForGuestHost(req);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
      rejectHttp(res, 503, "host offline");
      return;
    }
    if (entry.httpStreams.size >= RELAY_MAX_CONCURRENT_HTTP_STREAMS) {
      rejectHttp(res, 503, "too many concurrent requests");
      return;
    }

    const streamId = entry.nextStreamId++;
    const startedAt = Date.now();
    let aborted = false;
    const cancelStreamToHost = (): void => {
      const pending = entry.httpStreams.get(streamId);
      if (pending) {
        clearTimeout(pending.timer);
        entry.httpStreams.delete(streamId);
      }
      if (entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, streamId));
      }
    };

    const timer = setTimeout(() => {
      const pending = entry.httpStreams.get(streamId);
      if (!pending) return;
      aborted = true;
      cancelStreamToHost();
      if (!pending.headersSent) {
        rejectHttp(pending.res, 504, "upstream timeout");
      } else {
        pending.res.destroy();
      }
    }, upstreamTimeoutMs);

    entry.httpStreams.set(streamId, {
      res,
      timer,
      headersSent: false,
      slot: entry.slot,
      method: req.method ?? "GET",
      rawPath: rawUrl,
      startedAt,
    });

    res.on("close", () => {
      if (!res.writableEnded && entry.httpStreams.has(streamId)) {
        aborted = true;
        cancelStreamToHost();
      }
    });

    const headers = sanitizeGuestRequestHeaders(req.headers, entry.publicHost);
    entry.ws.send(
      encodeJsonFrame(FrameType.HTTP_REQ_START, streamId, {
        method: req.method ?? "GET",
        path: rawUrl,
        headers,
      }),
    );

    let totalBytes = 0;
    const abortRequestStream = (): void => {
      if (aborted) return;
      aborted = true;
      cancelStreamToHost();
    };
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > RELAY_MAX_HTTP_BODY_BYTES) {
        abortRequestStream();
        rejectHttp(res, 413, "payload too large");
        req.destroy();
        return;
      }
      if (entry.ws.readyState === WebSocket.OPEN) {
        if (entry.ws.bufferedAmount + chunk.length > RELAY_MAX_WS_BUFFER_BYTES) {
          abortRequestStream();
          rejectHttp(res, 503, "relay busy");
          req.destroy();
          return;
        }
        entry.ws.send(encodeFrame(FrameType.HTTP_REQ_BODY, streamId, chunk));
      }
    });
    req.on("end", () => {
      if (aborted) return;
      if (entry.ws.readyState === WebSocket.OPEN) {
        entry.ws.send(encodeFrame(FrameType.HTTP_REQ_END, streamId));
      }
    });
    req.on("aborted", abortRequestStream);
    req.on("error", abortRequestStream);
    req.on("close", () => {
      if (!req.complete) abortRequestStream();
    });
  };

  const server = directTls
    ? https.createServer({ cert: opts.tls!.cert, key: opts.tls!.key }, requestHandler)
    : http.createServer(requestHandler);

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const rawUrl = req.url ?? "/";
    if (rawUrl === RELAY_CONNECT_PATH) {
      if (!isRequestHttps(req, directTls, trustProxy)) {
        rejectUpgrade(socket, 426, "Upgrade Required");
        return;
      }
      const protoVer = singleHeader(req, "x-omp-relay-protocol");
      if (protoVer !== String(RELAY_PROTOCOL_VERSION)) {
        rejectUpgrade(socket, 400, "Unsupported Protocol");
        return;
      }
      const sessionId = singleHeader(req, "x-omp-relay-session-id")?.trim();
      if (!sessionId || sessionId.length > 128) {
        rejectUpgrade(socket, 400, "Missing Session ID");
        return;
      }
      const token = parseBearerToken(req);
      if (!token) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }

      let slot = "default";
      let publicOrigin = "";
      let publicHost = "";
      if (opts.routingMode === "single-host") {
        if (!verifyRelayTokenHash(token, opts.tokenHash!)) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        publicOrigin = singleOrigin!.origin;
        publicHost = singleOrigin!.host;
      } else {
        const slug = singleHeader(req, "x-omp-relay-slug")?.trim().toLowerCase() ?? "";
        const expectedHash = hostMap.get(slug);
        if (!slug || !expectedHash || !verifyRelayTokenHash(token, expectedHash)) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        slot = slug;
        const portSuffix = opts.publicPort && opts.publicPort !== 443 ? `:${opts.publicPort}` : "";
        publicHost = `${slug}.${opts.baseDomain!.toLowerCase()}${portSuffix}`;
        publicOrigin = `https://${publicHost}`;
      }

      const existing = slots.get(slot);
      if (existing && existing.ws.readyState === WebSocket.OPEN) {
        if (existing.sessionId !== sessionId) {
          rejectUpgrade(socket, 409, "Conflict");
          return;
        }
        // Same session ID reconnecting: cleanly replace previous socket.
        teardownSlot(existing, 1001, "reconnecting");
        existing.ws.close(1000, "replaced");
      }

      controlWss.handleUpgrade(req, socket, head, (ws) => {
        const entry: ConnectedHostSlot = {
          slot,
          sessionId,
          publicOrigin,
          publicHost,
          ws,
          missedPongs: 0,
          heartbeatTimer: setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) return;
            entry.missedPongs += 1;
            if (entry.missedPongs > RELAY_MAX_MISSED_PONGS) {
              teardownSlot(entry, 1001, "heartbeat_timeout");
              ws.terminate();
              return;
            }
            ws.send(encodeFrame(FrameType.PING, 0));
          }, heartbeatMs),
          nextStreamId: 1,
          httpStreams: new Map(),
          pendingWs: new Map(),
          activeWs: new Map(),
        };
        slots.set(slot, entry);
        emitRelayLog(logSink, "host_connected", { slot });

        ws.send(
          encodeJsonFrame(FrameType.HELLO_ACK, 0, {
            protocol: RELAY_PROTOCOL_VERSION,
            publicOrigin,
            routingMode: opts.routingMode,
            heartbeatMs,
          } satisfies HelloAckPayload),
        );

        ws.on("message", (data) => handleControlFrame(entry, data));
        ws.on("close", () => teardownSlot(entry, 1001, "host_offline"));
        ws.on("error", () => teardownSlot(entry, 1001, "host_error"));
      });
      return;
    }

    // Guest WebSocket upgrade
    if (!isRequestHttps(req, directTls, trustProxy)) {
      rejectUpgrade(socket, 426, "Upgrade Required");
      return;
    }
    if (!isAllowedGuestWsUpgrade(rawUrl)) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (opts.routingMode === "single-host" && !isExpectedSingleHost(req)) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    const entry = resolveSlotForGuestHost(req);
    if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    if (entry.activeWs.size + entry.pendingWs.size >= RELAY_MAX_CONCURRENT_WS_STREAMS) {
      rejectUpgrade(socket, 429, "Too Many Requests");
      return;
    }

    const streamId = entry.nextStreamId++;
    const timer = setTimeout(() => {
      const pending = entry.pendingWs.get(streamId);
      if (!pending) return;
      entry.pendingWs.delete(streamId);
      rejectUpgrade(pending.socket, 504, "Gateway Timeout");
    }, upstreamTimeoutMs);

    entry.pendingWs.set(streamId, { req, socket, head, timer });
    const headers = sanitizeGuestRequestHeaders(req.headers, entry.publicHost);
    entry.ws.send(
      encodeJsonFrame(FrameType.WS_OPEN, streamId, {
        path: rawUrl,
        headers,
      }),
    );
  });

  return new Promise<ShareRelayServerHandle>((resolve, reject) => {
    const onEarlyError = (err: Error): void => {
      controlWss.close();
      guestWss.close();
      reject(err);
    };
    server.once("error", onEarlyError);
    server.listen(port, bind, () => {
      server.removeListener("error", onEarlyError);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr !== null ? addr.port : port;
      resolve({
        port: boundPort,
        protocol: directTls ? "https" : "http",
        connectedSlots: () => [...slots.keys()],
        close: async () => {
          for (const entry of [...slots.values()]) {
            teardownSlot(entry, 1001, "relay_shutdown");
            entry.ws.close(1001, "relay_shutdown");
          }
          controlWss.close();
          guestWss.close();
          await new Promise<void>((res) => server.close(() => res()));
        },
      });
    });
  });
}
