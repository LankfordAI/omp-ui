import { randomUUID } from "node:crypto";
import http from "node:http";
import { WebSocket, type RawData } from "ws";
import {
  decodeFrame,
  decodeJsonPayload,
  encodeFrame,
  encodeJsonFrame,
  FrameType,
  RELAY_CONNECT_PATH,
  RELAY_MAX_WS_PAYLOAD_BYTES,
  RELAY_PROTOCOL_VERSION,
  type HelloAckPayload,
  type HttpReqStartPayload,
  type HttpResStartPayload,
  type WsClosePayload,
  type WsOpenPayload,
  type WsRejectPayload,
} from "./protocol.ts";

export interface ShareRelayClientOptions {
  /** Bare https:// origin of the relay server (e.g. https://share.example.com). */
  relayUrl: string;
  /** Host Bearer token (ompui_rly_...). */
  token: string;
  /** Optional subdomain slug when relay runs in subdomain mode. */
  subdomain?: string;
  /** Local loopback guest ingress port (127.0.0.1:<guestPort>). */
  guestPort: number;
  /** Optional custom CA / TLS options (used in tests with self-signed certs). */
  ca?: string | Buffer | Array<string | Buffer>;
  /** Optional reconnect backoff bounds. */
  initialReconnectMs?: number;
  maxReconnectMs?: number;
  onInterrupted?: (reason: string) => void;
  onReconnected?: (publicOrigin: string) => void;
}

const RELAY_CLIENT_MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const RELAY_CLIENT_MAX_HTTP_REQ_BUFFER_BYTES = 8 * 1024 * 1024;

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/**
 * Outbound WSS client that connects a desktop host's local guest-only loopback
 * ingress (`127.0.0.1:<guestPort>`) to a self-hosted `@omp-ui/relay` server.
 */
export class ShareRelayClient {
  private readonly opts: ShareRelayClientOptions;
  private readonly sessionId = randomUUID();
  private ws: WebSocket | null = null;
  private stopped = false;
  private everConnected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private readonly httpReqs = new Map<number, http.ClientRequest>();
  private readonly httpResponses = new Map<number, http.IncomingMessage>();
  private readonly guestSockets = new Map<number, WebSocket>();
  private publicOrigin: string | null = null;

  constructor(opts: ShareRelayClientOptions) {
    this.opts = opts;
  }

  async start(): Promise<{ publicOrigin: string }> {
    this.stopped = false;
    const origin = await this.connectOnce();
    this.everConnected = true;
    this.publicOrigin = origin;
    return { publicOrigin: origin };
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupStreams();
    const ws = this.ws;
    this.ws = null;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(encodeFrame(FrameType.HOST_SHUTDOWN, 0));
      } catch {
        // ignore send errors during shutdown
      }
      ws.close(1000, "host_shutdown");
    } else if (ws) {
      ws.terminate();
    }
  }

  private cleanupStreams(): void {
    for (const req of this.httpReqs.values()) {
      req.destroy();
    }
    this.httpReqs.clear();
    for (const res of this.httpResponses.values()) {
      res.destroy();
    }
    this.httpResponses.clear();
    for (const gws of this.guestSockets.values()) {
      if (gws.readyState === WebSocket.OPEN || gws.readyState === WebSocket.CONNECTING) {
        gws.close(4001, "host_shutdown");
      }
    }
    this.guestSockets.clear();
  }

  private connectOnce(): Promise<string> {
    const parsed = new URL(this.opts.relayUrl);
    if (parsed.protocol !== "https:") {
      return Promise.reject(new Error("Relay URL must use https://"));
    }
    const wsUrl = `wss://${parsed.host}${RELAY_CONNECT_PATH}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.token}`,
      "X-Omp-Relay-Protocol": String(RELAY_PROTOCOL_VERSION),
      "X-Omp-Relay-Session-Id": this.sessionId,
    };
    if (this.opts.subdomain) {
      headers["X-Omp-Relay-Slug"] = this.opts.subdomain;
    }

    return new Promise<string>((resolve, reject) => {
    let settled = false;

    const ws = new WebSocket(wsUrl, {
      headers,
      maxPayload: RELAY_MAX_WS_PAYLOAD_BYTES + 1024,
      ca: this.opts.ca,
      rejectUnauthorized: true,
    });
    this.ws = ws;

    const helloTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        reject(new Error("Relay handshake timed out waiting for HELLO_ACK"));
      }
    }, 15_000);

    ws.on("unexpected-response", (_req, res) => {
      clearTimeout(helloTimer);
      if (!settled) {
        settled = true;
        const code = res.statusCode ?? 0;
        if (code === 401) {
          reject(new Error("Relay rejected host token (HTTP 401)"));
        } else if (code === 409) {
          reject(new Error("Relay slot is already in use by another host (HTTP 409)"));
        } else {
          reject(new Error(`Relay rejected connection (HTTP ${code})`));
        }
      }
    });

    ws.on("message", (raw) => {
      const frame = decodeFrame(rawDataToBuffer(raw));
      if (!frame) return;
      if (frame.type === FrameType.HELLO_ACK) {
        clearTimeout(helloTimer);
        const ack = decodeJsonPayload<HelloAckPayload>(frame.payload);
        if (!ack || ack.protocol !== RELAY_PROTOCOL_VERSION || !ack.publicOrigin.startsWith("https://")) {
          if (!settled) {
            settled = true;
            ws.close(1002, "invalid_hello_ack");
            reject(new Error("Relay returned an invalid or non-HTTPS public origin"));
          }
          return;
        }
        this.reconnectAttempt = 0;
        if (!settled) {
          settled = true;
          resolve(ack.publicOrigin);
        }
        return;
      }
      this.handleFrame(ws, frame.type, frame.streamId, frame.payload);
    });

    ws.on("close", (code, reasonBuf) => {
      clearTimeout(helloTimer);
      this.cleanupStreams();
      if (!settled) {
        settled = true;
        reject(new Error(`Relay connection closed before ready (${code})`));
        return;
      }
      if (!this.stopped && this.everConnected) {
        const reason = reasonBuf.toString("utf8") || `Relay tunnel disconnected (${code})`;
        this.opts.onInterrupted?.(reason);
        this.scheduleReconnect();
      }
    });

    ws.on("error", (err) => {
      clearTimeout(helloTimer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    });
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const base = this.opts.initialReconnectMs ?? 1_000;
    const cap = this.opts.maxReconnectMs ?? 30_000;
    const delay = Math.min(cap, base * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) return;
      void this.connectOnce()
        .then((origin) => {
          this.publicOrigin = origin;
          if (!this.stopped) {
            this.opts.onReconnected?.(origin);
          }
        })
        .catch(() => {
          if (!this.stopped) {
            this.scheduleReconnect();
          }
        });
    }, delay);
  }

  private handleFrame(ws: WebSocket, type: number, streamId: number, payload: Buffer): void {
    switch (type) {
      case FrameType.PING:
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(encodeFrame(FrameType.PONG, 0));
        }
        return;
      case FrameType.HTTP_REQ_START: {
        const meta = decodeJsonPayload<HttpReqStartPayload>(payload);
        if (!meta) return;
        const headers: Record<string, string | string[]> = {};
        for (const [k, v] of meta.headers) {
          const existing = headers[k];
          if (existing === undefined) headers[k] = v;
          else if (Array.isArray(existing)) existing.push(v);
          else headers[k] = [existing, v];
        }
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: this.opts.guestPort,
            method: meta.method,
            path: meta.path,
            headers,
            timeout: 30_000,
          },
          (res) => {
            this.httpResponses.set(streamId, res);
            const resHeaders: Array<[string, string]> = [];
            for (let i = 0; i < res.rawHeaders.length; i += 2) {
              resHeaders.push([res.rawHeaders[i]!, res.rawHeaders[i + 1]!]);
            }
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                encodeJsonFrame(FrameType.HTTP_RES_START, streamId, {
                  status: res.statusCode ?? 502,
                  headers: resHeaders,
                } satisfies HttpResStartPayload),
              );
            }
            res.on("data", (chunk: Buffer) => {
              if (ws.readyState !== WebSocket.OPEN) return;
              if (ws.bufferedAmount + chunk.length > RELAY_CLIENT_MAX_BUFFER_BYTES) {
                this.httpReqs.delete(streamId);
                this.httpResponses.delete(streamId);
                req.destroy();
                res.destroy();
                ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, streamId));
                return;
              }
              ws.send(encodeFrame(FrameType.HTTP_RES_BODY, streamId, chunk));
            });
            res.on("end", () => {
              this.httpReqs.delete(streamId);
              this.httpResponses.delete(streamId);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(encodeFrame(FrameType.HTTP_RES_END, streamId));
              }
            });
            res.on("error", () => {
              this.httpReqs.delete(streamId);
              this.httpResponses.delete(streamId);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, streamId));
              }
            });
          },
        );
        req.on("timeout", () => {
          req.destroy(new Error("local guest ingress timeout"));
        });
        req.on("error", () => {
          this.httpReqs.delete(streamId);
          const activeRes = this.httpResponses.get(streamId);
          if (activeRes) {
            this.httpResponses.delete(streamId);
            activeRes.destroy();
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, streamId));
          }
        });
        this.httpReqs.set(streamId, req);
        return;
      }
      case FrameType.HTTP_REQ_BODY: {
        const req = this.httpReqs.get(streamId);
        if (!req) return;
        if (req.destroyed || req.writableLength + payload.length > RELAY_CLIENT_MAX_HTTP_REQ_BUFFER_BYTES) {
          this.httpReqs.delete(streamId);
          req.destroy();
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeFrame(FrameType.HTTP_RES_ABORT, streamId));
          }
          return;
        }
        req.write(payload);
        return;
      }
      case FrameType.HTTP_REQ_END: {
        const req = this.httpReqs.get(streamId);
        if (req) req.end();
        return;
      }
      case FrameType.HTTP_RES_ABORT: {
        const req = this.httpReqs.get(streamId);
        this.httpReqs.delete(streamId);
        if (req) req.destroy();
        const activeRes = this.httpResponses.get(streamId);
        this.httpResponses.delete(streamId);
        if (activeRes) activeRes.destroy();
        return;
      }
      case FrameType.WS_OPEN: {
        const meta = decodeJsonPayload<WsOpenPayload>(payload);
        if (!meta) return;
        const headers: Record<string, string> = {};
        for (const [k, v] of meta.headers) {
          const lower = k.toLowerCase();
          if (lower === "host" || lower.startsWith("sec-websocket-")) continue;
          headers[k] = v;
        }
        const gws = new WebSocket(`ws://127.0.0.1:${this.opts.guestPort}${meta.path}`, {
          headers,
          maxPayload: RELAY_MAX_WS_PAYLOAD_BYTES,
        });
        let opened = false;
        gws.on("open", () => {
          opened = true;
          this.guestSockets.set(streamId, gws);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(encodeFrame(FrameType.WS_OPENED, streamId));
          }
        });
        gws.on("unexpected-response", (_req, res) => {
          if (!opened && ws.readyState === WebSocket.OPEN) {
            ws.send(
              encodeJsonFrame(FrameType.WS_REJECT, streamId, {
                status: res.statusCode ?? 401,
                reason: res.statusMessage ?? "Unauthorized",
              } satisfies WsRejectPayload),
            );
          }
        });
        gws.on("message", (msg, isBinary) => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const buf = rawDataToBuffer(msg);
          if (ws.bufferedAmount + buf.length > RELAY_CLIENT_MAX_BUFFER_BYTES) {
            gws.close(1008, "backpressure_limit");
            return;
          }
          ws.send(encodeFrame(isBinary ? FrameType.WS_DATA_BIN : FrameType.WS_DATA_TEXT, streamId, buf));
        });
        gws.on("close", (code, reasonBuf) => {
          this.guestSockets.delete(streamId);
          if (opened && ws.readyState === WebSocket.OPEN) {
            const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
            ws.send(
              encodeJsonFrame(FrameType.WS_CLOSE, streamId, {
                code: safeCode,
                reason: reasonBuf.toString("utf8").slice(0, 120),
              } satisfies WsClosePayload),
            );
          }
        });
        gws.on("error", () => {
          if (!opened && ws.readyState === WebSocket.OPEN) {
            ws.send(
              encodeJsonFrame(FrameType.WS_REJECT, streamId, {
                status: 502,
                reason: "Bad Gateway",
              } satisfies WsRejectPayload),
            );
          }
        });
        return;
      }
      case FrameType.WS_DATA_TEXT:
      case FrameType.WS_DATA_BIN: {
        const gws = this.guestSockets.get(streamId);
        if (!gws || gws.readyState !== WebSocket.OPEN) return;
        if (gws.bufferedAmount + payload.length > RELAY_CLIENT_MAX_BUFFER_BYTES) {
          this.guestSockets.delete(streamId);
          gws.close(1008, "slow_consumer");
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              encodeJsonFrame(FrameType.WS_CLOSE, streamId, {
                code: 1008,
                reason: "slow_consumer",
              } satisfies WsClosePayload),
            );
          }
          return;
        }
        if (type === FrameType.WS_DATA_TEXT) {
          gws.send(payload.toString("utf8"));
        } else {
          gws.send(payload);
        }
        return;
      }
      case FrameType.WS_CLOSE: {
        const gws = this.guestSockets.get(streamId);
        if (!gws) return;
        this.guestSockets.delete(streamId);
        const closePayload = decodeJsonPayload<WsClosePayload>(payload);
        if (gws.readyState === WebSocket.OPEN || gws.readyState === WebSocket.CONNECTING) {
          gws.close(closePayload?.code ?? 1000, closePayload?.reason ?? "");
        }
        return;
      }
      default:
        return;
    }
  }
}
