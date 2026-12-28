import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket, WebSocketServer } from "ws";
import type { NativeShareGuestAuth, NativeShareRole } from "@omp-ui/core/native-share";
import type { NativeShareAuth, RemoteHost } from "./index";

export const GUEST_SHARE_PROBE_COOKIE = "omp_ui_share_probe";
export const GUEST_SHARE_PROBE_PATH_PREFIX = "/share/_probe/";

export interface GuestShareProbeChallenge {
  probeId: string;
  probeSecret: string;
  wsProbeToken: string;
  expiresAtMs: number;
}

export interface GuestShareServerOptions {
  host: RemoteHost;
  /** Directory holding the built browser bundle; "" in tests. */
  webRoot: string;
  nativeShare: NativeShareAuth;
  /** Live getter for the active managed HTTPS publicOrigin (https://...). */
  publicOrigin: () => string | null;
  /** Live getter for the active one-time synthetic readiness probe (memory-only, cleared when verification ends). */
  activeProbe?: () => GuestShareProbeChallenge | null;
  /** Marks a probe WS token consumed on successful handshake; returns probeId if valid. */
  consumeProbeWsToken?: (token: string) => string | null;
  keepAliveIntervalMs?: number;
  /** Called whenever connected managed guest count changes. */
  onGuestCountChanged?: (count: number) => void;
}

export interface GuestShareServerHandle {
  readonly port: number;
  connectedGuestCount(): number;
  disconnectGuest(guestId: string, reason?: string): void;
  disconnectShare(shareId: string, reason?: string): void;
  disconnectAllGuests(reason?: string): void;
  disconnectMember(personId: string, reason?: string): void;
  refreshMemberAuth(
    personId: string,
    resolve: (deviceId: string) => NativeShareGuestAuth | null,
  ): void;
  refreshGuestRole(guestId: string, role: NativeShareRole): void;
  detachGuestLink(guestId: string): void;
  sendToGuest(guestId: string, channel: string, args: unknown[]): void;
  close(): Promise<void>;
}

export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function extractNamedCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

/**
 * Handles `GET /share/_probe/health` and `GET /share/_probe/:probeId`.
 * Returns `true` if the request was handled.
 */
export function handleGuestProbeGet(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  activeProbe: (() => GuestShareProbeChallenge | null) | undefined,
): boolean {
  if (!pathname.startsWith(GUEST_SHARE_PROBE_PATH_PREFIX)) return false;
  if (req.method !== "GET") {
    res.writeHead(405, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      Allow: "GET",
    });
    res.end("method not allowed");
    return true;
  }
  const rest = pathname.slice(GUEST_SHARE_PROBE_PATH_PREFIX.length);
  if (rest === "health") {
    const body = JSON.stringify({ ok: true });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
    return true;
  }

  const probe = activeProbe?.() ?? null;
  if (
    probe === null ||
    Date.now() >= probe.expiresAtMs ||
    rest === "" ||
    rest.includes("/") ||
    !safeEqualString(rest, probe.probeId)
  ) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end("not found");
    return true;
  }

  const html = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>omp-ui probe</title></head><body>ok</body></html>";
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Omp-Share-Probe": "page",
  });
  res.end(html);
  return true;
}

/**
 * Checks whether a `POST /share/redeem` JSON body is a synthetic readiness probe.
 * Returns `true` if handled (either 200 probeOk or 401 invalid probe).
 */
export function tryHandleGuestProbeRedeem(
  body: Record<string, unknown>,
  res: ServerResponse,
  activeProbe: (() => GuestShareProbeChallenge | null) | undefined,
): boolean {
  if (typeof body.probeId !== "string" || typeof body.probeSecret !== "string") {
    return false;
  }
  const probe = activeProbe?.() ?? null;
  if (
    probe === null ||
    Date.now() >= probe.expiresAtMs ||
    !safeEqualString(body.probeId, probe.probeId) ||
    !safeEqualString(body.probeSecret, probe.probeSecret)
  ) {
    const err = JSON.stringify({ error: "invalid or expired probe" });
    res.writeHead(401, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(err),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(err);
    return true;
  }

  const ok = JSON.stringify({ probeOk: true });
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(ok),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Set-Cookie": `${GUEST_SHARE_PROBE_COOKIE}=${probe.wsProbeToken}; Path=/; HttpOnly; SameSite=Lax; Secure`,
  });
  res.end(ok);
  return true;
}

/**
 * Handles a synthetic readiness probe WebSocket upgrade on `/ws`.
 * Returns `true` if the upgrade carried a probe cookie (handled or rejected).
 */
export function tryHandleGuestProbeUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  wss: WebSocketServer,
  consumeProbeWsToken: ((token: string) => string | null) | undefined,
  isOriginOk: boolean,
): boolean {
  const token = extractNamedCookie(req.headers.cookie, GUEST_SHARE_PROBE_COOKIE);
  if (!token) return false;
  if (!isOriginOk) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return true;
  }
  const probeId = consumeProbeWsToken?.(token) ?? null;
  if (!probeId) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return true;
  }
  wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
    ws.send(JSON.stringify({ type: "probe_ok", probeId }), () => {
      ws.close(1000, "probe_ok");
    });
  });
  return true;
}
