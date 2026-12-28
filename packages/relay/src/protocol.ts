import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const RELAY_PROTOCOL_VERSION = 1;
export const RELAY_CONNECT_PATH = "/_relay/connect";
export const RELAY_TOKEN_PREFIX = "ompui_rly_";

export const RELAY_HEARTBEAT_MS = 15_000;
export const RELAY_MAX_MISSED_PONGS = 2;
export const RELAY_MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;
export const RELAY_MAX_CONCURRENT_HTTP_STREAMS = 64;
export const RELAY_HTTP_UPSTREAM_TIMEOUT_MS = 30_000;
export const RELAY_MAX_CONCURRENT_WS_STREAMS = 32;
export const RELAY_MAX_WS_PAYLOAD_BYTES = 64 * 1024 * 1024;

export const FrameType = {
  HELLO_ACK: 0x01,
  PING: 0x02,
  PONG: 0x03,
  HOST_SHUTDOWN: 0x04,
  HTTP_REQ_START: 0x10,
  HTTP_REQ_BODY: 0x11,
  HTTP_REQ_END: 0x12,
  HTTP_RES_START: 0x13,
  HTTP_RES_BODY: 0x14,
  HTTP_RES_END: 0x15,
  HTTP_RES_ABORT: 0x16,
  WS_OPEN: 0x20,
  WS_OPENED: 0x21,
  WS_REJECT: 0x22,
  WS_DATA_TEXT: 0x23,
  WS_DATA_BIN: 0x24,
  WS_CLOSE: 0x25,
} as const;

export type FrameTypeValue = (typeof FrameType)[keyof typeof FrameType];

export interface DecodedFrame {
  type: FrameTypeValue;
  streamId: number;
  payload: Buffer;
}

export interface HelloAckPayload {
  protocol: number;
  publicOrigin: string;
  routingMode: "single-host" | "subdomain";
  heartbeatMs: number;
}

export interface HttpReqStartPayload {
  method: string;
  path: string;
  headers: Array<[string, string]>;
}

export interface HttpResStartPayload {
  status: number;
  headers: Array<[string, string]>;
}

export interface WsOpenPayload {
  path: string;
  headers: Array<[string, string]>;
}

export interface WsRejectPayload {
  status: number;
  reason?: string;
}

export interface WsClosePayload {
  code: number;
  reason: string;
}

/** Encodes `[u8 frameType][u32be streamId][payload...]`. */
export function encodeFrame(type: FrameTypeValue, streamId: number, payload?: Buffer | Uint8Array): Buffer {
  const bodyLen = payload ? payload.byteLength : 0;
  const out = Buffer.allocUnsafe(5 + bodyLen);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(streamId >>> 0, 1);
  if (payload && bodyLen > 0) {
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(out, 5);
  }
  return out;
}

export function encodeJsonFrame(type: FrameTypeValue, streamId: number, data: unknown): Buffer {
  return encodeFrame(type, streamId, Buffer.from(JSON.stringify(data), "utf8"));
}

export function decodeFrame(raw: Buffer | Uint8Array): DecodedFrame | null {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buf.length < 5) return null;
  const type = buf.readUInt8(0) as FrameTypeValue;
  const streamId = buf.readUInt32BE(1);
  const payload = buf.subarray(5);
  return { type, streamId, payload };
}

export function decodeJsonPayload<T>(payload: Buffer): T | null {
  try {
    return JSON.parse(payload.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function mintRelayToken(): { token: string; sha256Hex: string } {
  const token = `${RELAY_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, sha256Hex: hashRelayToken(token) };
}

export function hashRelayToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function verifyRelayTokenHash(presentedToken: string, expectedSha256Hex: string): boolean {
  if (!presentedToken || !expectedSha256Hex) return false;
  const actual = Buffer.from(hashRelayToken(presentedToken), "utf8");
  const expected = Buffer.from(expectedSha256Hex.trim().toLowerCase(), "utf8");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
