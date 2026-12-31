import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { networkInterfaces } from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import {
  CH,
  LOSSY_CHANNELS,
  PANE_FRAME_CHANNELS,
  dispatchNotify,
  dispatchRequest,
  type ChannelTable,
  type RemoteBind,
} from "@omp-ui/core";
import { AGENT_PEER_CHANNEL, type AgentPeerHandler } from "./agent-peer";
import { handleAgentIntake, type AgentIntake } from "./agent-intake";
export type { AgentIntake } from "./agent-intake";
import { loginPage } from "./login-page";
import { LoginThrottle } from "./login-throttle";
import {
  encodeBinaryEvent,
  encodeFrameDelivery,
  makeServerEventFrame,
  makeServerFrameStream,
  makeServerResponseErr,
  makeServerResponseOk,
  parseClientFrame,
  parseFrameAck,
  REMOTE_CLOSE_REVOKED,
  REMOTE_COOKIE,
  REMOTE_FRAME_KEY_PARAM,
  REMOTE_FRAME_WS_PATH,
  REMOTE_TOKEN_PARAM,
  REMOTE_WS_PATH,
  type ServerFrame,
} from "./protocol";
import {
  credentialDigest,
  passwordSessionCredential,
  tokenMatches,
  verifyRemotePassword,
} from "./token";
import {
  WEBHOOK_BODY_MAX_BYTES,
  WEBHOOK_ID_PATTERN,
  WEBHOOK_PATH_PREFIX,
  type WebhookAuth,
} from "@omp-ui/core/webhook";
import { verifyWebhookRequest } from "./webhook-auth";
import { MCP_PATH } from "@omp-ui/core/mcp-endpoint";
import { handleMcpRequest, type McpIntake } from "./mcp";
import {
  FLEET_PAIR_PATH,
  FLEET_PEER_TOKEN_PREFIX,
  parseFleetPairRedeemRequest,
  type FleetPairRedeemRequest,
  type FleetPairRedeemResponse,
} from "@omp-ui/core/fleet-peers";
import { computeSpkiFingerprint } from "./tls";
import { memberEnrollmentPage, memberSignInPage, sharePage, shareStatusPage } from "./share-page";
import {
  handleGuestProbeGet,
  tryHandleGuestProbeRedeem,
  tryHandleGuestProbeUpgrade,
  type GuestShareProbeChallenge,
  type GuestShareServerHandle,
  type GuestShareServerOptions,
} from "./guest-routes";
export {
  GUEST_SHARE_PROBE_COOKIE,
  type GuestShareProbeChallenge,
  type GuestShareServerHandle,
  type GuestShareServerOptions,
} from "./guest-routes";
import {
  authorizeGuestChannelTable,
  GUEST_ALLOWED_EVENTS,
  GUEST_CONTROL_NOTIFIES,
  GUEST_MAX_FRAME_BYTES,
  guestCanAccessTab,
  MEMBER_SESSION_COOKIE_MAX_AGE_MS,
  NATIVE_SHARE_COOKIE,
  NATIVE_SHARE_INVITE_APPROVAL_PATH,
  NATIVE_SHARE_INVITE_BEGIN_PATH,
  NATIVE_SHARE_INVITE_PATH_PREFIX,
  NATIVE_SHARE_INVITE_PREVIEW_PATH,
  NATIVE_SHARE_INVITE_REDEEM_PATH,
  NATIVE_SHARE_MAX_SOCKETS_PER_GUEST,
  NATIVE_SHARE_MEMBER_COOKIE,
  NATIVE_SHARE_MEMBER_TOKEN_PREFIX,
  NATIVE_SHARE_PATH_PREFIX,
  NATIVE_SHARE_PREVIEW_PATH,
  NATIVE_SHARE_REDEEM_PATH,
  NATIVE_SHARE_SIGNIN_BEGIN_PATH,
  NATIVE_SHARE_SIGNIN_FINISH_PATH,
  NATIVE_SHARE_SIGNIN_PATH,
  NATIVE_SHARE_TOKEN_PREFIX,
  parseGuestDisplayName,
  projectGuestRpcFrame,
  GuestRpcRedactionTracker,
  projectStateForGuest,
  toGuestView,
  type GuestSessionResolver,
  type NativeShareGuestAuth,
  type NativeShareRole,
  type NativeShareScopeKind,
} from "@omp-ui/core/native-share";
import type { SharedArtifactGrant } from "@omp-ui/core/native-share-artifacts";

/** What the transport needs from MainBackend — nothing about sessions, Electron, or the registry. */
export interface RemoteHost {
  handlers(): ChannelTable;
  addSink(sink: (channel: string, args: unknown[]) => void): () => void;
}

export interface RemoteServerOptions {
  host: RemoteHost;
  token: string;
  bind: RemoteBind;
  port: number;
  /** Directory holding the built browser bundle (index.html + assets + icon.png). */
  webRoot: string;
  /** Password credential; null = password auth disabled (token-only). */
  password?: { salt: string; hash: string } | null;
  /**
   * WebSocket keepalive ping cadence (issue #890). A socket that misses one
   * pong gets `terminate()`d at the next tick, releasing its FramePair when a
   * phone silently wanders off Wi-Fi. 0 disables. Tests shrink it.
   */
  keepAliveIntervalMs?: number;
  /**
   * Webhook intake (issue #997, ADR-0075). Absent, or `enabled()` false, means
   * `/webhooks/…` is not a route at all and falls through to the normal
   * unauthenticated handling.
   */
  webhooks?: WebhookIntake | null;
  /**
   * MCP endpoint intake (issue #996, ADR-0080). Absent, or `enabled()` false,
   * means `/mcp` is not a route at all and falls through to the normal
   * unauthenticated handling.
   */
  mcp?: McpIntake | null;
  /** The app version `initialize` reports as serverInfo.version. */
  version?: string;
  /**
   * Per-peer Fleet authentication and one-time pairing invite redemption.
   * Absent means `/fleet/pair/redeem` is not mounted and peer tokens are not accepted.
   */
  fleetPeers?: FleetPeerAuth | null;
  agentPeer?: AgentPeerHandler | null;
  agentIntake?: () => AgentIntake | undefined;
  /** When present, serves HTTPS/WSS with this PEM cert & key instead of plain HTTP. */
  tls?: { cert: string; key: string } | null;
  /** Host instance identifier; only its 8-char prefix is exposed via `/healthz?discover=1`. */
  instanceId?: string;
  /** Experimental single-session guest access; absent means `/share/…` is not mounted. */
  nativeShare?: NativeShareAuth | null;
  /** Optional live getter for the owner-configured Public share URL (used for Origin normalization). */
  publicOrigin?: () => string | null;
}

export type NativeShareLookupInfo =
  | {
      status?: "active";
      shareId: string;
      hostLabel: string;
      sessionTitle: string;
      role: NativeShareRole;
      scopeKind?: NativeShareScopeKind;
      hasBoundDisplayName?: boolean;
      allowStartSession?: boolean;
      allowResumeSession?: boolean;
    }
  | {
      status: "paused";
      hostLabel: string;
      sessionTitle?: string;
      scopeKind?: NativeShareScopeKind;
    };

export type NativeShareGuestTokenStatus =
  | { status: "active"; auth: NativeShareGuestAuth }
  | { status: "paused"; auth: NativeShareGuestAuth; hostLabel: string; sessionTitle: string };

export interface NativeShareRedeemRequest {
  shareId: string;
  secret: string;
  displayName?: string;
  role: NativeShareRole;
}

export type NativeShareRedeemResult =
  | { token: string; auth: NativeShareGuestAuth }
  | { status: 400 | 401 | 403 | 404 | 409 | 410 | 429; error: string };

/** Host-side hooks for invite lookup, redemption, and revocation. */
export interface NativeShareAuth {
  enabled(): boolean;
  lookupShare(shareId: string): NativeShareLookupInfo | null;
  previewShare?(req: {
    shareId: string;
    secret: string;
  }):
    | {
        shareId: string;
        hostLabel: string;
        sessionTitle: string;
        role: NativeShareRole;
        guestDisplayName: string | null;
      }
    | { status: 401 | 404 | 410; error: string };
  redeem(req: NativeShareRedeemRequest): NativeShareRedeemResult;
  resolveGuestToken(token: string): NativeShareGuestAuth | null;
  /** Distinguishes active live guest, paused/hibernated valid guest, and invalid/revoked (null). */
  resolveGuestTokenStatus?(token: string): NativeShareGuestTokenStatus | null;
  isEligibleSession?: GuestSessionResolver;
  /** Re-verifies share expiry, guest revocation, and session eligibility on active sockets. */
  isGuestActive?(auth: NativeShareGuestAuth): boolean;
  /** Final synchronous authorization and snapshot freshness check before sending review data. */
  checkReviewResponse?(auth: NativeShareGuestAuth, tabId: string, epoch: string, version: number): boolean;
  /** Final synchronous grant check before sending shared-document content. */
  checkSharedDocResponse?(auth: RemoteAuthContext | null, tabId: string, docId: string, epoch: string, revision: number): boolean;
  /** Live per-document grants for one guest, opaque ids only (no document bytes). */
  resolveSharedDocGrants?(auth: NativeShareGuestAuth, tabId: string): readonly { docId: string; tabId: string; title: string; access: "read" | "edit" }[];
  /** Live per-artifact grants for one guest, opaque ids only (no code, state, or library IDs). */
  resolveSharedArtifactGrants?(auth: NativeShareGuestAuth, tabId: string): readonly SharedArtifactGrant[];
  /** Final synchronous grant and epoch check before sending shared-artifact payloads. */
  checkSharedArtifactResponse?(auth: RemoteAuthContext | null, tabId: string, shareArtifactId: string, expectedEpoch: string): boolean;
  /** True when the guest may maintain a WS connection (active OR paused/hibernated). */
  isGuestSocketAllowed?(auth: NativeShareGuestAuth): boolean;
  /** True when accepting another WS connection for `guestId` stays within the per-tab guest cap. */
  canConnectGuest?(guestId: string): boolean;
  onGuestConnected?(guestId: string): void;
  onGuestDisconnected?(guestId: string): void;
  hostLabel?(): string;
  lookupMemberInvite?(inviteId: string): { hostLabel: string } | null;
  previewMemberInvite?(req: {
    inviteId: string;
    secret: string;
    origin: string;
  }):
    | {
        displayName: string;
        hostLabel: string;
        requireApproval: boolean;
        passkeySupported: boolean;
        accessSummary: string;
      }
    | { status: 400 | 401 | 403 | 404 | 410; error: string };
  beginMemberWebAuthnEnroll?(req: {
    inviteId: string;
    secret: string;
    origin: string;
  }):
    | {
        challenge: string;
        rpId: string;
        rpName: string;
        userId: string;
        userName: string;
        userDisplayName: string;
        pubKeyCredParams: Array<{ type: "public-key"; alg: number }>;
      }
    | { status: 400 | 401 | 403 | 404 | 410; error: string };
  redeemMemberInvite?(req: {
    inviteId: string;
    secret: string;
    deviceLabel: string;
    origin: string;
    userAgent: string;
    remoteAddress: string;
    webauthn?: {
      challenge: string;
      clientDataJSON: string;
      attestationObject: string;
    } | null;
  }):
    | {
        status: "active";
        token: string;
        maxAgeSeconds: number;
        auth: NativeShareGuestAuth;
      }
    | {
        status: "pending_approval";
        requestId: string;
        verificationCode: string;
        pollSecret: string;
      }
    | { status: 400 | 401 | 403 | 404 | 409 | 410 | 429; error: string };
  claimApprovedMemberDevice?(req: {
    requestId: string;
    pollSecret: string;
  }):
    | { status: "pending" }
    | { status: "denied" }
    | { status: "expired" }
    | { status: "approved"; token: string; maxAgeSeconds: number; auth: NativeShareGuestAuth };
  beginMemberPasskeySignIn?(req: { origin: string }):
    | { challenge: string; rpId: string }
    | { status: 400 | 403 | 404; error: string };
  authenticateMemberPasskey?(req: {
    challenge: string;
    credentialId: string;
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    origin: string;
    userAgent: string;
    remoteAddress: string;
  }):
    | { token: string; maxAgeSeconds: number; auth: NativeShareGuestAuth }
    | { status: 400 | 401 | 403 | 404 | 410; error: string };
  resolveMemberToken?(token: string): NativeShareGuestAuth | null;
}

/** Descriptor the server passes to `projectStateForGuest` (matches BackendState's used fields). */
export type GuestStateProjector = Parameters<typeof projectStateForGuest>[0];

/** What the route learns about one webhook id; null for an unknown id. */
export interface WebhookLookup {
  auth: WebhookAuth;
  /** Null when the stored secret no longer decrypts: every delivery is unauthorized. */
  secret: string | null;
  enabled: boolean;
}

/** Request facts handed to the intake; never the raw headers, never a credential. */
export interface WebhookRequestMeta {
  remoteAddress: string;
  event: string | null;
  deliveryId: string | null;
  contentType: string | null;
  bytes: number;
}

export type WebhookRefusal = "unauthorized" | "disabled" | "too-large" | "bad-request";

export interface WebhookAnswer {
  status: number;
  /** JSON body sent back to the caller. */
  body: Record<string, unknown>;
  retryAfterSeconds?: number;
}

/** Main's side of the webhook route; the server owns parsing, the body cap, and authentication. */
export interface WebhookIntake {
  enabled(): boolean;
  lookup(id: string): WebhookLookup | null;
  /** A known webhook's delivery the server refused; audit only. */
  refused(id: string, reason: WebhookRefusal, meta: WebhookRequestMeta): void;
  /** An authenticated delivery with a UTF-8 body. */
  accept(id: string, meta: WebhookRequestMeta, body: string): WebhookAnswer;
}

/** Identity carried across async WS request/notify dispatch. */
export type RemoteAuthContext =
  | { kind: "shared"; credentialDigest: string }
  | { kind: "peer"; peerId: string; instanceId: string; label: string; credentialDigest: string }
  | NativeShareGuestAuth;

/** Host-side callbacks for per-peer tokens and one-time Fleet pairing redemption. */
export interface FleetPeerAuth {
  verifyPeerToken(token: string): { peerId: string; instanceId: string; label: string; agentOnly?: true } | null;
  redeemInvite(
    req: FleetPairRedeemRequest,
  ): { status: 200; body: FleetPairRedeemResponse } | { status: 400 | 401 | 403; error: string };
}

export interface RemoteServerHandle {
  /** Primary pairing URLs: bare when a password is set, otherwise see tokenUrls. */
  readonly urls: string[];
  /** Token-bearing pairing URLs (fallback), always carrying the token. */
  readonly tokenUrls: string[];
  /** Records entry-file absence at startup; later HTTP responses check availability per request. */
  readonly webBundleMissing: boolean;
  /** The bound port — meaningful when `port: 0` asked the OS to pick one. */
  readonly port: number;
  /** SPKI SHA-256 fingerprint (`sha256:...`) when TLS is enabled, else null. */
  readonly tlsFingerprint: string | null;
  close(): Promise<void>;
  /** Immediately closes every WS authenticated by `peerId` with REMOTE_CLOSE_REVOKED (4001). */
  disconnectPeer(peerId: string): void;
  /** Closes every WS belonging to one guest (4001 unless `reason === "going-away"`). */
  disconnectGuest(guestId: string, reason?: string): void;
  /** Closes every WS belonging to one share (4001 unless `reason === "going-away"`). */
  disconnectShare(shareId: string, reason?: string): void;
  /** Closes every guest WS (4001 unless `reason === "going-away"`). */
  disconnectAllGuests(reason?: string): void;
  /** Closes every WS belonging to `personId` across all devices (4001 unless `reason === "going-away"`). */
  disconnectMember(personId: string, reason?: string): void;
  /** Recomputes live WS auth for every socket of `personId`, disconnecting revoked devices and pushing fresh state. */
  refreshMemberAuth(
    personId: string,
    resolveForDevice: (deviceId: string) => NativeShareGuestAuth | null,
  ): void;
  /** Updates live WS auth context for `guestId` and pushes a newly projected state frame. */
  refreshGuestRole(guestId: string, role: NativeShareRole): void;
  /** Clears `shareId` on live WS auth contexts for `guestId` and pushes a newly projected state frame. */
  detachGuestLink(guestId: string): void;
  /** Sends one unicast event frame to all active sockets belonging to `guestId`. */
  sendToGuest(guestId: string, channel: string, args: unknown[]): void;
}

/** Matches core/rpc's maximum reassembled logical frame. */
const MAX_PAYLOAD = 64 * 1024 * 1024;
const COOKIE_MAX_AGE = 31_536_000;
/** How long a 1001 close handshake gets before the socket is torn down anyway. */
const CLOSE_DRAIN_MS = 250;
/** POST /login body ceiling; a real form is a few dozen bytes. */
const MAX_LOGIN_BODY = 8192;
/** Default WebSocket keepalive cadence; a missed pong costs the socket (issue #890). */
const REMOTE_KEEP_ALIVE_MS = 30_000;

interface PendingFrame {
  id: number;
  /** `${frameChannel}\u0000${tabId}`: one pending slot per pane per tab. */
  key: string;
  tabId: string;
  bytes: Uint8Array;
}

interface FramePair {
  reliable: WebSocket;
  frames: WebSocket | null;
  /** Viewer client ids keyed by `${frameChannel}\u0000${tabId}`. */
  subscriptions: Map<string, Set<string>>;
  pending: Map<string, PendingFrame>;
  inFlight: PendingFrame | null;
  replayInFlight: boolean;
}

type PaneFrameChannels = (typeof PANE_FRAME_CHANNELS)[number];

/** A tab's subscription key for one pane, so a browser viewer never receives that tab's device frames. */
function paneKey(frameChannel: string, tabId: string): string {
  return `${frameChannel}\u0000${tabId}`;
}

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function cookieToken(header: string | undefined): string | null {
  return namedCookie(header, REMOTE_COOKIE);
}

/**
 * A stale owner cookie must not shadow a valid guest cookie in the same
 * browser, but a valid owner cookie still takes precedence over a guest one.
 */
function guestCookieToken(header: string | undefined, nativeShare: NativeShareAuth | null): string | null {
  if (nativeShare === null || !nativeShare.enabled()) return null;
  const guest = namedCookie(header, NATIVE_SHARE_COOKIE);
  return guest !== null && guest.startsWith(NATIVE_SHARE_TOKEN_PREFIX) ? guest : null;
}

function memberCookieToken(header: string | undefined, nativeShare: NativeShareAuth | null): string | null {
  if (nativeShare === null || !nativeShare.enabled()) return null;
  const member = namedCookie(header, NATIVE_SHARE_MEMBER_COOKIE);
  return member !== null && member.startsWith(NATIVE_SHARE_MEMBER_TOKEN_PREFIX) ? member : null;
}

function namedCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    // A malformed escape in the cookie is a failed credential, not a crash.
    return safeDecode(part.slice(eq + 1).trim());
  }
  return null;
}

/** Where the presented token came from — a query hit is what earns the cookie. */
type TokenSource = "header" | "query" | "cookie" | null;

/** One shared Set-Cookie builder so the TLS-earned `Secure` attribute exists exactly once
 *  (security review, finding 1, incremental): emits `Secure` whenever the listener speaks TLS
 *  directly or behind a reverse proxy advertising `X-Forwarded-Proto: https`. */
/** True when the TCP peer is loopback (local reverse proxy like Tailscale Funnel/Serve, cloudflared, nginx/Caddy). */
function isLoopbackPeer(req: IncomingMessage): boolean {
  const raw = req.socket?.remoteAddress;
  if (typeof raw !== "string" || raw.length === 0) return false;
  const addr = raw.toLowerCase();
  if (addr === "::1" || addr === "127.0.0.1") return true;
  if (addr.startsWith("127.")) return true;
  if (addr.startsWith("::ffff:127.")) return true;
  return false;
}

function firstForwardedToken(req: IncomingMessage, name: string): string | null {
  const raw = singleHeader(req, name);
  if (raw === null) return null;
  const first = raw.split(",")[0]?.trim() ?? "";
  return first.length > 0 ? first : null;
}

function parseRfc7239ForwardedFirst(req: IncomingMessage): { proto?: string; host?: string } {
  const first = firstForwardedToken(req, "forwarded");
  if (first === null) return {};
  const out: { proto?: string; host?: string } = {};
  for (const part of first.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    let val = part.slice(eq + 1).trim();
    if (val.startsWith("\"") && val.endsWith("\"") && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key === "proto" && out.proto === undefined) out.proto = val.toLowerCase();
    if (key === "host" && out.host === undefined) out.host = val;
  }
  return out;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username !== "" || url.password !== "") return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    if (url.search !== "" || url.hash !== "") return null;
    return url.origin;
  } catch {
    return null;
  }
}

function cookieAttributes(
  sessionCred: string,
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  return `${REMOTE_COOKIE}=${encodeURIComponent(sessionCred)}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${COOKIE_MAX_AGE}`;
}

/**
 * True when the request arrived over TLS, a loopback HTTPS-terminating reverse
 * proxy, or matches an owner-configured `https://` Public share URL (via
 * `Origin` or `Host` so sidecar/off-host proxies that strip forwarded headers
 * still emit `Secure` cookies without breaking direct LAN HTTP access).
 */
export function isHttpsRequest(
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): boolean {
  if (tlsEnabled) return true;
  if (isLoopbackPeer(req)) {
    if (firstForwardedToken(req, "x-forwarded-proto")?.toLowerCase() === "https") return true;
    if (parseRfc7239ForwardedFirst(req).proto === "https") return true;
  }
  if (configuredPublicOrigin) {
    const pubNorm = normalizeOrigin(configuredPublicOrigin);
    if (pubNorm !== null && pubNorm.startsWith("https://")) {
      const origin = req.headers.origin;
      if (typeof origin === "string" && normalizeOrigin(origin) === pubNorm) return true;
      const pubHost = new URL(pubNorm).host.toLowerCase();
      const rawHost = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
      if (rawHost !== "" && rawHost === pubHost) return true;
    }
  }
  return false;
}

/** One builder for the guest cookie; never promotes a guest to owner access. */
function guestCookieAttributes(
  token: string,
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  return `${NATIVE_SHARE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

function clearGuestCookieAttributes(
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  return `${NATIVE_SHARE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

function memberCookieAttributes(
  token: string,
  maxAgeSeconds: number,
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  const clamped = Math.max(60, Math.min(Math.floor(MEMBER_SESSION_COOKIE_MAX_AGE_MS / 1000), Math.floor(maxAgeSeconds)));
  return `${NATIVE_SHARE_MEMBER_COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${clamped}; HttpOnly; SameSite=Lax${secure}`;
}

function clearMemberCookieAttributes(
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  return `${NATIVE_SHARE_MEMBER_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`;
}

/** Non-HttpOnly guest probe cookie; matches TLS Secure posture. */
function guestProbeCookieAttributes(
  active: boolean,
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): string {
  const secure = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "; Secure" : "";
  return active
    ? `omp_ui_guest_probe=1; Path=/; SameSite=Lax${secure}`
    : `omp_ui_guest_probe=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

/**
 * Validates that a browser `Origin` header strictly matches this request's
 * scheme, host, and effective port. Forwarded proxy headers (`X-Forwarded-*`,
 * RFC 7239 `Forwarded`) are honored ONLY when the TCP peer is loopback (a local
 * reverse proxy like Tailscale Funnel, cloudflared, or nginx/Caddy) so direct
 * non-loopback LAN clients cannot spoof forwarded headers. An explicit
 * owner-configured `configuredPublicOrigin` is always accepted as an exact match.
 */
export function isSameOriginRequest(
  req: IncomingMessage,
  tlsEnabled: boolean,
  configuredPublicOrigin?: string | null,
): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  const originNorm = normalizeOrigin(origin);
  if (originNorm === null) return false;
  const expectedProto = isHttpsRequest(req, tlsEnabled, configuredPublicOrigin) ? "https:" : "http:";
  const allowed = new Set<string>();

  const addHostCandidate = (rawHost: string, forwardedPort?: string | null): void => {
    if (!rawHost || /[\s/@?#]/.test(rawHost)) return;
    let hostWithPort = rawHost;
    const hasExplicitPort = rawHost.startsWith("[")
      ? rawHost.includes("]:")
      : rawHost.includes(":");
    if (!hasExplicitPort && forwardedPort && /^\d{1,5}$/.test(forwardedPort)) {
      const portNum = Number(forwardedPort);
      if (portNum >= 1 && portNum <= 65535) {
        hostWithPort = `${rawHost}:${portNum}`;
      }
    }
    const norm = normalizeOrigin(`${expectedProto}//${hostWithPort}`);
    if (norm !== null) allowed.add(norm);
  };

  if (typeof req.headers.host === "string" && req.headers.host.length > 0) {
    addHostCandidate(req.headers.host);
  }
  if (isLoopbackPeer(req)) {
    const fwdHost = firstForwardedToken(req, "x-forwarded-host");
    const fwdPort = firstForwardedToken(req, "x-forwarded-port");
    if (fwdHost !== null) {
      addHostCandidate(fwdHost, fwdPort);
    } else {
      const rfcHost = parseRfc7239ForwardedFirst(req).host;
      if (rfcHost) addHostCandidate(rfcHost, fwdPort);
    }
  }
  if (configuredPublicOrigin) {
    const pubNorm = normalizeOrigin(configuredPublicOrigin);
    if (pubNorm !== null) allowed.add(pubNorm);
  }

  return allowed.has(originNorm);
}

function presentedToken(
  req: IncomingMessage,
  url: URL,
  allowQuery: boolean,
  nativeShare: NativeShareAuth | null,
): { value: string | null; from: TokenSource } {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ")) return { value: auth.slice("Bearer ".length).trim(), from: "header" };
  // The query parameter authenticates only the pairing surface (the `/`
  // landing page and the WS upgrade — the pairing flow's very next step).
  // Every other route ignores it, so a tokened deep link cannot authenticate
  // an asset URL and a pasted link cannot leak the credential into Referer
  // headers of subresource loads (security review, finding 9).
  if (allowQuery) {
    const query = url.searchParams.get(REMOTE_TOKEN_PARAM);
    if (query !== null && query !== "") return { value: query, from: "query" };
  }
  const cookie = cookieToken(req.headers.cookie);
  if (cookie !== null) return { value: cookie, from: "cookie" };
  const member = memberCookieToken(req.headers.cookie, nativeShare);
  if (member !== null) return { value: member, from: "cookie" };
  const guest = guestCookieToken(req.headers.cookie, nativeShare);
  if (guest !== null) return { value: guest, from: "cookie" };
  return { value: null, from: null };
}

function requestUrl(req: IncomingMessage): URL {
  // The host header only shapes the URL object we parse against; nothing is echoed back to
  // the client from it, so a forged Host cannot poison a response.
  return new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
}

/** One header's value; a repeated header reads as absent rather than picking one. */
function singleHeader(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return typeof value === "string" ? value : null;
}

/** `decodeURIComponent` throws on malformed escapes — attacker-controlled text must never crash main. */
function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

function manifest(token: string | null): string {
  return JSON.stringify({
    name: "omp-ui",
    short_name: "omp-ui",
    // Password mode serves a bare start_url: the session cookie carries the credential, and
    // baking a token in would outlive a password change for an installed PWA.
    start_url: token ? `./?${REMOTE_TOKEN_PARAM}=${encodeURIComponent(token)}` : "./",
    scope: "./",
    display: "standalone",
    background_color: "#0a0b0d",
    theme_color: "#0a0b0d",
    icons: [{ src: "./icon.png", sizes: "512x512", type: "image/png" }],
  });
}

/** Bare (token-free) URLs, LAN first, loopback last. */
function lanHosts(port: number, scheme: "http" | "https"): string[] {
  const out: string[] = [];
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== "IPv4" || a.internal) continue;
      out.push(`${scheme}://${a.address}:${port}/`);
    }
  }
  out.push(`${scheme}://127.0.0.1:${port}/`);
  return out;
}

function withToken(urls: string[], token: string, tlsFingerprint: string | null): string[] {
  const fpSuffix = tlsFingerprint === null ? "" : `&fp=${encodeURIComponent(tlsFingerprint)}`;
  return urls.map((u) => `${u}?${REMOTE_TOKEN_PARAM}=${encodeURIComponent(token)}${fpSuffix}`);
}

/** null rather than a throw: a missing path is a routing decision here, not an error. */
async function statOrNull(file: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.stat(file);
  } catch {
    return null;
  }
}

interface RemoteServerInternalOptions extends RemoteServerOptions {
  guestOnly?: boolean;
  activeProbe?: () => GuestShareProbeChallenge | null;
  consumeProbeWsToken?: (token: string) => string | null;
  onGuestCountChanged?: (count: number) => void;
}

export function startRemoteServer(opts: RemoteServerOptions): Promise<RemoteServerHandle> {
  return startRemoteServerInternal(opts);
}

/**
 * Starts a strictly isolated loopback-only (`127.0.0.1:0`) guest share ingress
 * for Managed HTTPS connectivity (#1935). Exposes zero owner, peer, webhook,
 * MCP, discovery, or agent-intake routes.
 */
export async function startGuestShareServer(
  opts: GuestShareServerOptions,
): Promise<GuestShareServerHandle> {
  let latestGuestCount = 0;
  const handle = await startRemoteServerInternal({
    host: opts.host,
    token: randomBytes(32).toString("hex"),
    bind: "localhost",
    port: 0,
    webRoot: opts.webRoot,
    nativeShare: opts.nativeShare,
    publicOrigin: opts.publicOrigin,
    keepAliveIntervalMs: opts.keepAliveIntervalMs,
    guestOnly: true,
    activeProbe: opts.activeProbe,
    consumeProbeWsToken: opts.consumeProbeWsToken,
    onGuestCountChanged: (count) => {
      latestGuestCount = count;
      opts.onGuestCountChanged?.(count);
    },
  });
  return {
    port: handle.port,
    connectedGuestCount: () => latestGuestCount,
    disconnectGuest: (guestId, reason) => handle.disconnectGuest(guestId, reason),
    disconnectShare: (shareId, reason) => handle.disconnectShare(shareId, reason),
    disconnectAllGuests: (reason) => handle.disconnectAllGuests(reason),
    disconnectMember: (personId, reason) => handle.disconnectMember(personId, reason),
    refreshMemberAuth: (personId, resolve) => handle.refreshMemberAuth(personId, resolve),
    refreshGuestRole: (guestId, role) => handle.refreshGuestRole(guestId, role),
    detachGuestLink: (guestId) => handle.detachGuestLink(guestId),
    sendToGuest: (guestId, channel, args) => handle.sendToGuest(guestId, channel, args),
    close: () => handle.close(),
  };
}

function startRemoteServerInternal(opts: RemoteServerInternalOptions): Promise<RemoteServerHandle> {
  const guestOnly = opts.guestOnly === true;
  const { host, token, bind, port, webRoot } = opts;
  const tlsOpts = opts.tls ?? null;
  const tlsEnabled = tlsOpts !== null;
  const tlsFingerprint = tlsOpts !== null ? computeSpkiFingerprint(tlsOpts.cert) : null;
  const scheme: "http" | "https" = tlsEnabled ? "https" : "http";
  const password = opts.password ?? null;
  // The session credential is derived from the stored hash, never from the password: a logged-in
  // browser can present it indefinitely, and it rotates the moment the hash changes.
  const sessionCred = password ? passwordSessionCredential(password.hash) : null;
  const root = path.resolve(webRoot);
  const indexFile = path.join(root, "index.html");
  const webBundleMissing = !fs.existsSync(indexFile);
  const send = (res: ServerResponse, code: number, body: string, type = "text/plain; charset=utf-8"): void => {
    res.writeHead(code, { "Content-Type": type, "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  };

  /** Accepts the bearer token or the password-derived session credential. */
  const credentialMatches = (value: string | null): boolean => {
    if (guestOnly || value === null) return false;
    return tokenMatches(token, value) || (sessionCred !== null && tokenMatches(sessionCred, value));
  };
  /** High-entropy digest of the accepted WS connection credential, for fleet grant binding (finding 6). */
  const acceptedCredentialDigest = (value: string | null): string | null => {
    if (value === null) return null;
    if (tokenMatches(token, value)) return credentialDigest(token);
    if (sessionCred !== null && tokenMatches(sessionCred, value)) return credentialDigest(sessionCred);
    return null;
  };
  const fleetPeers = opts.fleetPeers ?? null;
  const nativeShare = opts.nativeShare ?? null;
  /** Resolves a presented WS credential to a shared, per-peer, or guest auth context. */
  const resolveWsAuth = (value: string | null, machine: boolean): RemoteAuthContext | null => {
    if (machine) {
      if (guestOnly) return null;
      // Machine-credential sockets are gated below to AGENT_PEER_CHANNEL and
      // instance:identity; a peer token authenticates the peer identity here.
      if (fleetPeers !== null && value !== null && value.startsWith(FLEET_PEER_TOKEN_PREFIX)) {
        const peer = fleetPeers.verifyPeerToken(value);
        if (peer !== null) {
          return {
            kind: "peer",
            peerId: peer.peerId,
            instanceId: peer.instanceId,
            label: peer.label,
            credentialDigest: credentialDigest(value),
          };
        }
      }
      return null;
    }
    if (!guestOnly) {
      const shared = acceptedCredentialDigest(value);
      if (shared !== null) return { kind: "shared", credentialDigest: shared };
    }
    if (
      nativeShare !== null &&
      nativeShare.enabled() &&
      value !== null &&
      value.startsWith(NATIVE_SHARE_MEMBER_TOKEN_PREFIX) &&
      nativeShare.resolveMemberToken !== undefined
    ) {
      return nativeShare.resolveMemberToken(value);
    }
    if (nativeShare !== null && nativeShare.enabled() && value !== null && value.startsWith(NATIVE_SHARE_TOKEN_PREFIX)) {
      if (nativeShare.resolveGuestTokenStatus !== undefined) {
        return nativeShare.resolveGuestTokenStatus(value)?.auth ?? null;
      }
      return nativeShare.resolveGuestToken(value);
    }
    if (fleetPeers !== null && value !== null && value.startsWith(FLEET_PEER_TOKEN_PREFIX)) {
      const peer = fleetPeers.verifyPeerToken(value);
      if (peer !== null && !peer.agentOnly) {
        return {
          kind: "peer",
          peerId: peer.peerId,
          instanceId: peer.instanceId,
          label: peer.label,
          credentialDigest: credentialDigest(value),
        };
      }
    }
    return null;
  };
  // One throttle per server: a restart (config change) resetting the lockout is the
  // documented v1 behavior.
  const loginThrottle = new LoginThrottle();
  const shareRedeemThrottle = new LoginThrottle();
  const shareStatusRateByIp = new Map<string, { count: number; resetAt: number }>();
  const SHARE_STATUS_WINDOW_MS = 60_000;
  const SHARE_STATUS_MAX_PER_WINDOW = 60;
  /** Per-IP burst limiter for successful share redemptions (max 30 / 60s) to prevent guest-table churn. */
  const shareRedeemBurst = new Map<string, number[]>();
  const SHARE_REDEEM_BURST_MAX = 30;
  const SHARE_REDEEM_BURST_WINDOW_MS = 60_000;
  const checkRedeemBurst = (ip: string): boolean => {
    const now = Date.now();
    const cutoff = now - SHARE_REDEEM_BURST_WINDOW_MS;
    const recent = (shareRedeemBurst.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= SHARE_REDEEM_BURST_MAX) {
      shareRedeemBurst.set(ip, recent);
      return false;
    }
    recent.push(now);
    shareRedeemBurst.set(ip, recent);
    if (shareRedeemBurst.size > 1024) {
      for (const [k, v] of shareRedeemBurst) {
        if (v.every((ts) => ts <= cutoff)) shareRedeemBurst.delete(k);
      }
    }
    return true;
  };

  const serveStatic = async (res: ServerResponse, pathname: string): Promise<void> => {
    const indexStat = await statOrNull(indexFile);
    if (!indexStat?.isFile()) {
      send(res, 503, 'omp-ui web bundle not built — run "npm run build:web"');
      return;
    }
    // Safety ordering (server.test.ts proves it): decode first, then path.resolve, then the
    // containment check below. WHATWG URL keeps percent-escapes verbatim, so encoded separators
    // only become separators here — the check after this line is what rejects them.
    const decoded = safeDecode(pathname);
    if (decoded === null) {
      send(res, 400, "bad request");
      return;
    }
    const rel = decoded.replace(/^\/+/, "");
    const resolved = path.resolve(root, rel);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      send(res, 403, "forbidden");
      return;
    }
    let file = resolved;
    let stat = file === indexFile ? indexStat : await statOrNull(file);
    // SPA fallback: an extensionless unknown path is a client route, not a missing asset.
    if (stat?.isDirectory() || (stat === null && path.extname(file) === "")) {
      file = indexFile;
      stat = indexStat;
    }
    if (!stat?.isFile()) {
      send(res, 404, "not found");
      return;
    }

    const contentLength = stat.size;
    const stream = fs.createReadStream(file);
    stream.once("open", () => {
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": contentLength,
      });
      stream.pipe(res);
    });
    stream.once("error", (err) => {
      // Opening can lose a race with replacement/deletion after stat. Before headers this is a
      // normal missing-file response; once streaming has begun the only honest response is reset.
      if (!res.headersSent) send(res, 404, "not found");
      else res.destroy(err);
    });
  };

  const handleLogin = (req: IncomingMessage, res: ServerResponse): void => {
    // Cross-site login CSRF (finding N2): a form auto-posted from another
    // origin could fix the victim's session to an attacker-known password.
    // A present Origin that names a different host (or Sec-Fetch-Site:
    // cross-site when Origin is absent) is refused before any body parsing
    // and does not count against the throttle — it is not a password guess.
    // Absent Origin + absent Sec-Fetch-Site (CLI, curl) proceeds unchanged.
    const origin = req.headers.origin;
    const rejectCrossSite = (): void => {
      req.resume();
      send(res, 403, loginPage("This sign-in did not come from this server's own pages."), "text/html; charset=utf-8");
    };
    if (origin !== undefined) {
      let originUrl: URL;
      let requestHostUrl: URL;
      try {
        originUrl = new URL(origin);
        const rawHost = req.headers.host;
        if (typeof rawHost !== "string" || rawHost === "") return rejectCrossSite();
        requestHostUrl = new URL(`${originUrl.protocol}//${rawHost}`);
      } catch {
        return rejectCrossSite();
      }
      if (originUrl.host !== requestHostUrl.host) return rejectCrossSite();
    } else if (req.headers["sec-fetch-site"] === "cross-site") {
      return rejectCrossSite();
    }
    const ip = req.socket.remoteAddress ?? "?";
    const retryAfter = loginThrottle.retryAfter(ip);
    if (retryAfter > 0) {
      res.writeHead(429, {
        "Content-Type": "text/html; charset=utf-8",
        "Retry-After": String(retryAfter),
      });
      res.end(loginPage(`Too many attempts. Try again in ${retryAfter}s.`));
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_LOGIN_BODY) {
        // Deliberately reset instead of replying: continuing to read an oversized unauthenticated
        // body wastes resources, while destroying the request prevents its `end` handler running.
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const contentType = req.headers["content-type"] ?? "";
      if (!contentType.includes("application/x-www-form-urlencoded")) {
        send(res, 400, "expected form-encoded body");
        return;
      }
      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const pw = params.get("password") ?? "";
      if (pw === "") {
        // An empty field is not a guess, so it is not counted against the rate limit.
        send(res, 400, loginPage("Password is required."), "text/html; charset=utf-8");
        return;
      }
      if (!password || !verifyRemotePassword(pw, password.salt, password.hash)) {
        loginThrottle.recordFailure(ip);
        send(res, 401, loginPage("Wrong password. Try again."), "text/html; charset=utf-8");
        return;
      }
      loginThrottle.clear(ip);
      res.writeHead(302, {
        "Set-Cookie": cookieAttributes(sessionCred!, req, tlsEnabled, opts.publicOrigin?.() ?? null),
        Location: "/",
      });
      res.end();
    });
  };

  // --- Webhooks (issue #997, ADR-0075) ---
  // Matched before the remote credential check and never consulting it: the remote token or
  // cookie never authenticates a delivery, and a webhook secret never opens the app.
  const webhooks = opts.webhooks ?? null;
  const handleWebhook = (req: IncomingMessage, res: ServerResponse, id: string): void => {
    const intake = webhooks!;
    const json = (code: number, body: Record<string, unknown>, extra: Record<string, string> = {}): void => {
      const text = JSON.stringify(body);
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(text), ...extra });
      res.end(text);
    };
    if (req.method !== "POST") {
      json(405, { error: "method not allowed" }, { Allow: "POST" });
      return;
    }
    const hook = intake.lookup(id);
    if (hook === null) {
      // Same answer as a bad signature: the endpoint never reveals which ids exist.
      json(401, { error: "unauthorized" });
      return;
    }
    const meta = (bytes: number): WebhookRequestMeta => ({
      remoteAddress: req.socket.remoteAddress ?? "?",
      event: singleHeader(req, "x-github-event"),
      deliveryId: singleHeader(req, "x-github-delivery"),
      contentType: singleHeader(req, "content-type"),
      bytes,
    });
    const tooLarge = (bytes: number): void => {
      intake.refused(id, "too-large", meta(bytes));
      // Stop reading an oversized body: answer 413, then drop the connection once it flushed.
      res.once("finish", () => req.destroy());
      json(413, { error: `body exceeds ${WEBHOOK_BODY_MAX_BYTES} bytes` }, { Connection: "close" });
    };
    const declared = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > WEBHOOK_BODY_MAX_BYTES) {
      tooLarge(declared);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > WEBHOOK_BODY_MAX_BYTES) {
        aborted = true;
        tooLarge(size);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      const body = Buffer.concat(chunks);
      const facts = meta(body.length);
      // Re-read after the body: the webhook may have been removed or rotated meanwhile.
      const current = intake.lookup(id);
      if (current === null || current.secret === null || !verifyWebhookRequest(current.auth, current.secret, req.headers, body)) {
        if (current !== null) intake.refused(id, "unauthorized", facts);
        json(401, { error: "unauthorized" });
        return;
      }
      if (!current.enabled || !intake.enabled()) {
        intake.refused(id, "disabled", facts);
        json(401, { error: "unauthorized" });
        return;
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(body);
      } catch {
        intake.refused(id, "bad-request", facts);
        json(400, { error: "body must be UTF-8 text" });
        return;
      }
      let answer: WebhookAnswer;
      try {
        answer = intake.accept(id, facts, text);
      } catch (err) {
        console.warn("[remote] webhook intake failed:", err instanceof Error ? err.message : String(err));
        json(500, { error: "internal error" });
        return;
      }
      json(
        answer.status,
        answer.body,
        answer.retryAfterSeconds === undefined ? {} : { "Retry-After": String(answer.retryAfterSeconds) },
      );
    });
  };

  // --- Fleet pairing redemption ---
  // Matched before the normal credential gate so a joiner holding only a one-time pairing code
  // can exchange it for a scoped peer token. Rate-limited per IP by the same throttle as /login.
  const handleFleetPairRedeem = (req: IncomingMessage, res: ServerResponse): void => {
    const auth = fleetPeers!;
    const json = (code: number, body: unknown, extra: Record<string, string> = {}): void => {
      const text = JSON.stringify(body);
      res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(text),
        ...extra,
      });
      res.end(text);
    };
    if (req.method !== "POST") {
      json(405, { error: "method not allowed" }, { Allow: "POST" });
      return;
    }
    const ip = req.socket.remoteAddress ?? "?";
    const retryAfter = loginThrottle.retryAfter(ip);
    if (retryAfter > 0) {
      json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` }, { "Retry-After": String(retryAfter) });
      return;
    }
    const declared = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > MAX_LOGIN_BODY) {
      res.once("finish", () => req.destroy());
      json(413, { error: `body exceeds ${MAX_LOGIN_BODY} bytes` }, { Connection: "close" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_LOGIN_BODY) {
        aborted = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      let rawBody: unknown;
      try {
        rawBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        json(400, { error: "invalid JSON body" });
        return;
      }
      let parsed: FleetPairRedeemRequest;
      try {
        parsed = parseFleetPairRedeemRequest(rawBody);
      } catch (err) {
        json(400, { error: err instanceof Error ? err.message : "invalid pairing request" });
        return;
      }
      if (parsed.agentOnly && !opts.tls) {
        json(403, { error: "Agent pairing requires TLS" });
        return;
      }
      let outcome: ReturnType<FleetPeerAuth["redeemInvite"]>;
      try {
        outcome = auth.redeemInvite(parsed);
      } catch {
        json(500, { error: "internal pairing error" });
        return;
      }
      if (outcome.status === 200) {
        loginThrottle.clear(ip);
        json(200, outcome.body);
        return;
      }
      if (outcome.status === 401 || outcome.status === 403) {
        loginThrottle.recordFailure(ip);
      }
      json(outcome.status, { error: outcome.error });
    });
  };

  // --- Native share join (scanner-safe) ---
  // Mounted before the owner credential gate. GET never mutates state or touches
  // the login throttle, so chat unfurlers cannot consume an invite; the secret
  // rides in the client-side fragment and only POST /share/redeem exchanges it.
  const sendShareStatusHtml = (res: ServerResponse, statusCode: 404 | 503, html: string): void => {
    res.writeHead(statusCode, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(html),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    });
    res.end(html);
  };

  const handleShareGet = (req: IncomingMessage, res: ServerResponse, shareId: string): void => {
    if (nativeShare === null || !nativeShare.enabled()) {
      sendShareStatusHtml(res, 404, shareStatusPage("unavailable"));
      return;
    }
    const info = shareId === "" ? null : nativeShare.lookupShare(shareId);
    if (info === null) {
      sendShareStatusHtml(res, 404, shareStatusPage("unavailable"));
      return;
    }
    if (info.status === "paused") {
      const nonce = randomBytes(16).toString("base64url");
      const html = shareStatusPage("paused", info.hostLabel, info.sessionTitle, shareId, nonce);
      res.writeHead(503, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'`,
      });
      res.end(html);
      return;
    }
    const alreadySignedInAsHost = credentialMatches(cookieToken(req.headers.cookie));
    const nonce = randomBytes(16).toString("base64url");
    const html = sharePage({ ...info, alreadySignedInAsHost }, nonce);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(html),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'`,
    });
    res.end(html);
  };

  const handleShareRedeem = (req: IncomingMessage, res: ServerResponse): void => {
    const json = (code: number, body: unknown, extra: Record<string, string> = {}): void => {
      const text = JSON.stringify(body);
      res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(text),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        ...extra,
      });
      res.end(text);
    };
    if (nativeShare === null || (!nativeShare.enabled() && !guestOnly)) {
      json(404, { error: "not found" });
      return;
    }
    if (req.method !== "POST") {
      json(405, { error: "method not allowed" }, { Allow: "POST" });
      return;
    }
    if (req.headers.origin !== undefined) {
      if (!isSameOriginRequest(req, tlsEnabled, opts.publicOrigin?.() ?? null)) {
        json(403, { error: "forbidden origin" });
        return;
      }
    } else if (req.headers["sec-fetch-site"] === "cross-site") {
      json(403, { error: "forbidden origin" });
      return;
    }
    const contentType = singleHeader(req, "content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      json(415, { error: "content-type must be application/json" });
      return;
    }
    const ip = req.socket.remoteAddress ?? "?";
    const retryAfter = shareRedeemThrottle.retryAfter(ip);
    if (retryAfter > 0) {
      json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` }, { "Retry-After": String(retryAfter) });
      return;
    }
    const declared = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > MAX_LOGIN_BODY) {
      res.once("finish", () => req.destroy());
      json(413, { error: `body exceeds ${MAX_LOGIN_BODY} bytes` }, { Connection: "close" });
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_LOGIN_BODY) {
        aborted = true;
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      let rawBody: unknown;
      try {
        rawBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        json(400, { error: "invalid JSON body" });
        return;
      }
      if (typeof rawBody !== "object" || rawBody === null) {
        json(400, { error: "invalid JSON body" });
        return;
      }
      const body = rawBody as Record<string, unknown>;
      if (guestOnly && tryHandleGuestProbeRedeem(body, res, opts.activeProbe)) {
        return;
      }
      if (!nativeShare.enabled()) {
        json(404, { error: "not found" });
        return;
      }
      let displayName: string | undefined;
      if (body.displayName !== undefined) {
        const parsedName = parseGuestDisplayName(body.displayName);
        if (parsedName === null) {
          json(400, { error: "invalid share request" });
          return;
        }
        displayName = parsedName;
      }
      const shareId = body.shareId;
      const secret = body.secret;
      const role = body.role;
      if (
        typeof shareId !== "string" || shareId === "" ||
        typeof secret !== "string" || secret === "" ||
        (role !== "viewer" && role !== "participant")
      ) {
        json(400, { error: "invalid share request" });
        return;
      }
      if (!checkRedeemBurst(ip)) {
        json(429, { error: "Too many join requests. Try again shortly." }, { "Retry-After": "60" });
        return;
      }
      let outcome: NativeShareRedeemResult;
      try {
        outcome = nativeShare!.redeem({ shareId, secret, ...(displayName !== undefined ? { displayName } : {}), role });
      } catch {
        json(500, { error: "internal share error" });
        return;
      }
      if ("token" in outcome) {
        shareRedeemThrottle.clear(ip);
        res.setHeader(
          "Set-Cookie",
          guestCookieAttributes(outcome.token, req, tlsEnabled, opts.publicOrigin?.() ?? null),
        );
        // Strip credentialDigest — browsers receive only NativeShareGuestView.
        json(200, { guest: toGuestView(outcome.auth) });
        return;
      }
      if (outcome.status === 401 || outcome.status === 403 || outcome.status === 429) {
        shareRedeemThrottle.recordFailure(ip);
      }
      json(outcome.status, { error: outcome.error });
    });
  };
  const requestHandler = (req: IncomingMessage, res: ServerResponse): void => {
    let url: URL;
    try {
      url = requestUrl(req);
    } catch {
      send(res, 400, "bad request");
      return;
    }
    if (guestOnly) {
      if (handleGuestProbeGet(req, res, url.pathname, opts.activeProbe)) {
        return;
      }
      if (
        url.pathname === "/login" ||
        url.pathname.startsWith("/agents/v1/") ||
        url.pathname.startsWith("/webhooks/") ||
        url.pathname === "/mcp" ||
        url.pathname.startsWith("/mcp/") ||
        url.pathname.startsWith("/fleet/")
      ) {
        send(res, 404, "not found");
        return;
      }
      if (
        url.pathname === "/healthz" &&
        (url.searchParams.get("discover") === "1" || singleHeader(req, "x-omp-discover") === "1")
      ) {
        send(res, 404, "not found");
        return;
      }
    }
    if (
      !guestOnly &&
      url.pathname === "/healthz" &&
      req.method === "GET" &&
      (url.searchParams.get("discover") === "1" || singleHeader(req, "x-omp-discover") === "1")
    ) {
      const payload = JSON.stringify({
        app: "omp-ui",
        version: opts.version ?? "0.0.0",
        tls: tlsEnabled,
        instanceIdPrefix: (opts.instanceId ?? "").slice(0, 8),
        tlsFingerprint,
      });
      send(res, 200, payload, "application/json; charset=utf-8");
      return;
    }
    if (url.pathname.startsWith("/agents/v1/")) {
      const intake = opts.agentIntake?.();
      if (!intake?.enabled()) { send(res, 404, "not found"); return; }
      handleAgentIntake(req, res, intake);
      return;
    }
    if (webhooks !== null && webhooks.enabled() && url.pathname.startsWith(WEBHOOK_PATH_PREFIX)) {
      const id = url.pathname.slice(WEBHOOK_PATH_PREFIX.length);
      if (WEBHOOK_ID_PATTERN.test(id)) {
        handleWebhook(req, res, id);
        return;
      }
    }
    // MCP endpoint (issue #996, ADR-0080): matched before the remote credential check and never
    // consulting it, exactly like webhooks — a client token never opens the app.
    if (opts.mcp != null && opts.mcp.enabled() && url.pathname === MCP_PATH) {
      handleMcpRequest(req, res, opts.mcp, opts.version ?? "0.0.0");
      return;
    }
    if (fleetPeers !== null && url.pathname === FLEET_PAIR_PATH) {
      handleFleetPairRedeem(req, res);
      return;
    }
    const requestOrigin = (): string => {
      const originHeader = singleHeader(req, "origin");
      if (originHeader) return originHeader;
      const scheme = isHttpsRequest(req, tlsEnabled, opts.publicOrigin?.() ?? null) ? "https" : "http";
      const host = singleHeader(req, "host") ?? "127.0.0.1";
      return `${scheme}://${host}`;
    };

    const handleMemberJsonPost = (
      handler: (
        body: Record<string, unknown>,
        meta: { origin: string; userAgent: string; remoteAddress: string },
        json: (status: number, payload: Record<string, unknown>, extraHeaders?: Record<string, string>) => void,
      ) => void,
    ): void => {
      const json = (
        status: number,
        payload: Record<string, unknown>,
        extraHeaders?: Record<string, string>,
      ): void => {
        const body = JSON.stringify(payload);
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          ...extraHeaders,
        });
        res.end(body);
      };
      if (req.method !== "POST") {
        json(405, { error: "method not allowed" }, { Allow: "POST" });
        return;
      }
      if (!nativeShare?.enabled()) {
        json(404, { error: "Sharing is disabled" });
        return;
      }
      if (req.headers.origin !== undefined || req.headers.referer !== undefined) {
        if (!isSameOriginRequest(req, tlsEnabled, opts.publicOrigin?.() ?? null)) {
          json(403, { error: "forbidden origin" });
          return;
        }
      } else if (req.headers["sec-fetch-site"] === "cross-site") {
        json(403, { error: "forbidden origin" });
        return;
      }
      const contentType = singleHeader(req, "content-type") ?? "";
      if (!contentType.toLowerCase().startsWith("application/json")) {
        json(415, { error: "content-type must be application/json" });
        return;
      }
      const ip = req.socket.remoteAddress ?? "?";
      const retryAfter = shareRedeemThrottle.retryAfter(ip);
      if (retryAfter > 0) {
        json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` }, { "Retry-After": String(retryAfter) });
        return;
      }
      const declared = Number(req.headers["content-length"] ?? "0");
      if (Number.isFinite(declared) && declared > MAX_LOGIN_BODY) {
        res.once("finish", () => req.destroy());
        json(413, { error: `body exceeds ${MAX_LOGIN_BODY} bytes` }, { Connection: "close" });
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let aborted = false;
      req.on("data", (chunk: Buffer) => {
        if (aborted) return;
        size += chunk.length;
        if (size > MAX_LOGIN_BODY) {
          aborted = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (aborted) return;
        let rawBody: unknown;
        try {
          rawBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          json(400, { error: "invalid JSON body" });
          return;
        }
        if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
          json(400, { error: "invalid JSON body" });
          return;
        }
        if (!checkRedeemBurst(ip)) {
          json(429, { error: "Too many requests. Try again shortly." }, { "Retry-After": "60" });
          return;
        }
        handler(
          rawBody as Record<string, unknown>,
          {
            origin: requestOrigin(),
            userAgent: singleHeader(req, "user-agent") ?? "",
            remoteAddress: ip,
          },
          json,
        );
      });
    };

    // Scanner-safe share surfaces (mounted before the owner auth check).
    if (nativeShare !== null && url.pathname.startsWith(NATIVE_SHARE_PATH_PREFIX)) {
      if (url.pathname === NATIVE_SHARE_PREVIEW_PATH) {
        handleMemberJsonPost((body, meta, json) => {
          if (!nativeShare.previewShare) {
            json(404, { error: "Share preview unavailable" });
            return;
          }
          const shareId = typeof body.shareId === "string" ? body.shareId : "";
          const secret = typeof body.secret === "string" ? body.secret : "";
          if (!shareId || !secret) {
            json(400, { error: "invalid share preview request" });
            return;
          }
          if (!checkRedeemBurst(meta.remoteAddress)) {
            json(429, { error: "Too many preview requests. Try again shortly." }, { "Retry-After": "60" });
            return;
          }
          const out = nativeShare.previewShare({ shareId, secret });
          if ("status" in out) {
            if (out.status === 401) shareRedeemThrottle.recordFailure(meta.remoteAddress);
            json(out.status, { error: out.error });
            return;
          }
          json(200, out);
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_REDEEM_PATH) {
        handleShareRedeem(req, res);
        return;
      }
      if (url.pathname === NATIVE_SHARE_INVITE_PREVIEW_PATH) {
        handleMemberJsonPost((body, meta, json) => {
          if (!nativeShare.previewMemberInvite) {
            json(404, { error: "Member invites unavailable" });
            return;
          }
          const inviteId = typeof body.inviteId === "string" ? body.inviteId : "";
          const secret = typeof body.secret === "string" ? body.secret : "";
          if (!inviteId || !secret) {
            json(400, { error: "invalid invite request" });
            return;
          }
          const out = nativeShare.previewMemberInvite({ inviteId, secret, origin: meta.origin });
          if ("status" in out) {
            if (out.status === 401 || out.status === 403) shareRedeemThrottle.recordFailure(meta.remoteAddress);
            json(out.status, { error: out.error });
            return;
          }
          json(200, out);
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_INVITE_BEGIN_PATH) {
        handleMemberJsonPost((body, meta, json) => {
          if (!nativeShare.beginMemberWebAuthnEnroll) {
            json(404, { error: "Passkey enrollment unavailable" });
            return;
          }
          const inviteId = typeof body.inviteId === "string" ? body.inviteId : "";
          const secret = typeof body.secret === "string" ? body.secret : "";
          if (!inviteId || !secret) {
            json(400, { error: "invalid invite request" });
            return;
          }
          const out = nativeShare.beginMemberWebAuthnEnroll({ inviteId, secret, origin: meta.origin });
          if ("status" in out) {
            if (out.status === 401 || out.status === 403) shareRedeemThrottle.recordFailure(meta.remoteAddress);
            json(out.status, { error: out.error });
            return;
          }
          json(200, out);
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_INVITE_REDEEM_PATH) {
        handleMemberJsonPost((body, meta, json) => {
          if (!nativeShare.redeemMemberInvite) {
            json(404, { error: "Member invites unavailable" });
            return;
          }
          const inviteId = typeof body.inviteId === "string" ? body.inviteId : "";
          const secret = typeof body.secret === "string" ? body.secret : "";
          const deviceLabel = typeof body.deviceLabel === "string" ? body.deviceLabel.trim().slice(0, 64) : "Browser";
          if (!inviteId || !secret) {
            json(400, { error: "invalid invite request" });
            return;
          }
          let webauthn: { challenge: string; clientDataJSON: string; attestationObject: string } | null = null;
          if (body.webauthn && typeof body.webauthn === "object" && !Array.isArray(body.webauthn)) {
            const w = body.webauthn as Record<string, unknown>;
            if (
              typeof w.challenge === "string" &&
              typeof w.clientDataJSON === "string" &&
              typeof w.attestationObject === "string"
            ) {
              webauthn = {
                challenge: w.challenge,
                clientDataJSON: w.clientDataJSON,
                attestationObject: w.attestationObject,
              };
            }
          }
          const out = nativeShare.redeemMemberInvite({
            inviteId,
            secret,
            deviceLabel: deviceLabel || "Browser",
            origin: meta.origin,
            userAgent: meta.userAgent,
            remoteAddress: meta.remoteAddress,
            webauthn,
          });
          if (out.status === "active") {
            shareRedeemThrottle.clear(meta.remoteAddress);
            res.setHeader(
              "Set-Cookie",
              memberCookieAttributes(out.token, out.maxAgeSeconds, req, tlsEnabled, opts.publicOrigin?.() ?? null),
            );
            json(200, { status: "active", guest: toGuestView(out.auth) });
            return;
          }
          if (out.status === "pending_approval") {
            shareRedeemThrottle.clear(meta.remoteAddress);
            json(202, {
              status: "pending_approval",
              requestId: out.requestId,
              verificationCode: out.verificationCode,
              pollSecret: out.pollSecret,
            });
            return;
          }
          if (out.status === 401 || out.status === 403 || out.status === 429) {
            shareRedeemThrottle.recordFailure(meta.remoteAddress);
          }
          json(out.status, { error: out.error });
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_INVITE_APPROVAL_PATH) {
        handleMemberJsonPost((body, _meta, json) => {
          if (!nativeShare.claimApprovedMemberDevice) {
            json(404, { error: "Approval status unavailable" });
            return;
          }
          const requestId = typeof body.requestId === "string" ? body.requestId : "";
          const pollSecret = typeof body.pollSecret === "string" ? body.pollSecret : "";
          if (!requestId || !pollSecret) {
            json(400, { error: "invalid approval request" });
            return;
          }
          const out = nativeShare.claimApprovedMemberDevice({ requestId, pollSecret });
          if (out.status === "approved") {
            res.setHeader(
              "Set-Cookie",
              memberCookieAttributes(out.token, out.maxAgeSeconds, req, tlsEnabled, opts.publicOrigin?.() ?? null),
            );
            json(200, { status: "approved", guest: toGuestView(out.auth) });
            return;
          }
          json(200, { status: out.status });
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_SIGNIN_BEGIN_PATH) {
        handleMemberJsonPost((_body, meta, json) => {
          if (!nativeShare.beginMemberPasskeySignIn) {
            json(404, { error: "Passkey sign-in unavailable" });
            return;
          }
          const out = nativeShare.beginMemberPasskeySignIn({ origin: meta.origin });
          if ("status" in out) {
            json(out.status, { error: out.error });
            return;
          }
          json(200, out);
        });
        return;
      }
      if (url.pathname === NATIVE_SHARE_SIGNIN_FINISH_PATH) {
        handleMemberJsonPost((body, meta, json) => {
          if (!nativeShare.authenticateMemberPasskey) {
            json(404, { error: "Passkey sign-in unavailable" });
            return;
          }
          const challenge = typeof body.challenge === "string" ? body.challenge : "";
          const credentialId = typeof body.credentialId === "string" ? body.credentialId : "";
          const clientDataJSON = typeof body.clientDataJSON === "string" ? body.clientDataJSON : "";
          const authenticatorData = typeof body.authenticatorData === "string" ? body.authenticatorData : "";
          const signature = typeof body.signature === "string" ? body.signature : "";
          if (!challenge || !credentialId || !clientDataJSON || !authenticatorData || !signature) {
            json(400, { error: "invalid passkey assertion" });
            return;
          }
          const out = nativeShare.authenticateMemberPasskey({
            challenge,
            credentialId,
            clientDataJSON,
            authenticatorData,
            signature,
            origin: meta.origin,
            userAgent: meta.userAgent,
            remoteAddress: meta.remoteAddress,
          });
          if ("status" in out) {
            if (out.status === 401 || out.status === 403) shareRedeemThrottle.recordFailure(meta.remoteAddress);
            json(out.status, { error: out.error });
            return;
          }
          shareRedeemThrottle.clear(meta.remoteAddress);
          res.setHeader(
            "Set-Cookie",
            memberCookieAttributes(out.token, out.maxAgeSeconds, req, tlsEnabled, opts.publicOrigin?.() ?? null),
          );
          json(200, { guest: toGuestView(out.auth) });
        });
        return;
      }
      if (req.method === "GET" && url.pathname === NATIVE_SHARE_SIGNIN_PATH) {
        if (!nativeShare.enabled()) {
          const html = shareStatusPage("unavailable");
          res.writeHead(404, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": Buffer.byteLength(html),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          });
          res.end(html);
          return;
        }
        const nonce = randomBytes(16).toString("base64");
        const html = memberSignInPage({ hostLabel: nativeShare.hostLabel?.() ?? "omp-ui" }, nonce);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(html),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
        });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith(NATIVE_SHARE_INVITE_PATH_PREFIX)) {
        const inviteId = url.pathname.slice(NATIVE_SHARE_INVITE_PATH_PREFIX.length);
        const info =
          nativeShare.enabled() && inviteId.length > 0 && !inviteId.includes("/")
            ? (nativeShare.lookupMemberInvite?.(inviteId) ?? null)
            : null;
        if (!info) {
          const html = shareStatusPage("unavailable");
          res.writeHead(404, {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Length": Buffer.byteLength(html),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
          });
          res.end(html);
          return;
        }
        const nonce = randomBytes(16).toString("base64");
        const ownerCookie = cookieToken(req.headers.cookie);
        const alreadySignedInAsHost = ownerCookie !== null && credentialMatches(ownerCookie);
        const html = memberEnrollmentPage({ inviteId, hostLabel: info.hostLabel, alreadySignedInAsHost }, nonce);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(html),
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
        });
        res.end(html);
        return;
      }
      if (req.method === "GET") {
        const rest = url.pathname.slice(NATIVE_SHARE_PATH_PREFIX.length);
        if (rest.endsWith("/status")) {
          const ip = req.socket.remoteAddress ?? "?";
          const now = Date.now();
          let bucket = shareStatusRateByIp.get(ip);
          if (bucket === undefined || bucket.resetAt <= now) {
            if (shareStatusRateByIp.size > 1024) {
              for (const [k, v] of shareStatusRateByIp) {
                if (v.resetAt <= now) shareStatusRateByIp.delete(k);
              }
            }
            bucket = { count: 0, resetAt: now + SHARE_STATUS_WINDOW_MS };
            shareStatusRateByIp.set(ip, bucket);
          }
          bucket.count += 1;
          if (bucket.count > SHARE_STATUS_MAX_PER_WINDOW) {
            const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
            const errBody = JSON.stringify({ error: "Too many requests" });
            res.writeHead(429, {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Length": Buffer.byteLength(errBody),
              "Cache-Control": "no-store",
              "Retry-After": String(retryAfter),
            });
            res.end(errBody);
            return;
          }
          const shareId = rest.slice(0, -"/status".length);
          const info =
            nativeShare.enabled() && shareId.length > 0 && !shareId.includes("/")
              ? nativeShare.lookupShare(shareId)
              : null;
          const status = info === null ? "unavailable" : info.status === "paused" ? "paused" : "active";
          const body = JSON.stringify({ status });
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Length": Buffer.byteLength(body),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(body);
          return;
        }
        handleShareGet(req, res, rest);
        return;
      }
    }
    // The query token authenticates only the pairing landing page; every other
    // HTTP route requires the header or the session cookie (finding 9).
    const { value, from } = presentedToken(req, url, url.pathname === "/", nativeShare);
    // Owner credentials take precedence over a guest cookie on both HTTP and WS
    // so the two layers never disagree, while a stale/invalid owner cookie falls
    // through cleanly to a valid guest cookie below.
    if (credentialMatches(value)) {
      if (from === "query" && value !== null) {
        // A query hit re-sets the cookie to the exact credential presented, so a pairing link
        // (token) and the login page (session credential) both work for the WS upgrade.
        res.setHeader("Set-Cookie", cookieAttributes(value, req, tlsEnabled, opts.publicOrigin?.() ?? null));
      }
      if (url.pathname === "/healthz") {
        send(res, 200, "ok");
        return;
      }
      if (url.pathname === "/manifest.webmanifest") {
        // Password mode: bare start_url, the cookie carries the credential.
        send(res, 200, manifest(password ? null : token), "application/manifest+json");
        return;
      }
      void serveStatic(res, url.pathname);
      return;
    }
    const memberToken = memberCookieToken(req.headers.cookie, nativeShare);
    const memberTokenValid =
      memberToken !== null &&
      nativeShare !== null &&
      nativeShare.resolveMemberToken !== undefined &&
      nativeShare.resolveMemberToken(memberToken) !== null;
    const guestToken = memberTokenValid ? null : guestCookieToken(req.headers.cookie, nativeShare);
    const guestTokenValid =
      memberTokenValid ||
      (guestToken !== null &&
        nativeShare !== null &&
        (nativeShare.resolveGuestTokenStatus !== undefined
          ? nativeShare.resolveGuestTokenStatus(guestToken) !== null
          : nativeShare.resolveGuestToken(guestToken) !== null));
    // A valid guest cookie (active or paused/hibernated) loads only the static
    // web bundle; it never satisfies credentialMatches, and every WS request is
    // still gated by resolveWsAuth + authorizeGuestChannelTable.
    if (
      guestTokenValid &&
      req.method === "GET" &&
      (url.pathname === "/healthz" || url.pathname === "/" || url.pathname === "/index.html" ||
       url.pathname.startsWith("/assets/") || url.pathname === "/icon.png" ||
       url.pathname === "/manifest.webmanifest")
    ) {
      if (url.pathname === "/healthz") {
        res.setHeader(
          "Set-Cookie",
          guestProbeCookieAttributes(true, req, tlsEnabled, opts.publicOrigin?.() ?? null),
        );
        send(res, 200, "ok");
        return;
      }
      if (url.pathname === "/manifest.webmanifest") {
        send(res, 200, manifest(null), "application/manifest+json");
        return;
      }
      void serveStatic(res, url.pathname === "/" ? "/index.html" : url.pathname);
      return;
    }
    // --- Unauthenticated ---
    // /healthz stays a bare 401 so the reconnect probe in main.web.tsx can distinguish
    // "server down" from "credential revoked". Clear the guest probe marker on 401 so a
    // revoked guest sees the session-ended strip rather than looping reconnect.
    const clearProbeOn401 = (): void => {
      const pubOrigin = opts.publicOrigin?.() ?? null;
      const cookies: string[] = [];
      if (url.pathname === "/healthz") {
        cookies.push(guestProbeCookieAttributes(false, req, tlsEnabled, pubOrigin));
      }
      if (
        namedCookie(req.headers.cookie, NATIVE_SHARE_MEMBER_COOKIE) !== null &&
        (url.pathname === "/healthz" || url.pathname === "/")
      ) {
        cookies.push(clearMemberCookieAttributes(req, tlsEnabled, pubOrigin));
      }
      if (
        namedCookie(req.headers.cookie, NATIVE_SHARE_COOKIE) !== null &&
        (url.pathname === "/healthz" || url.pathname === "/")
      ) {
        cookies.push(clearGuestCookieAttributes(req, tlsEnabled, pubOrigin));
      }
      if (cookies.length > 0) {
        res.setHeader("Set-Cookie", cookies);
      }
    };
    if (guestOnly) {
      const isGuestAssetOrHealth =
        url.pathname === "/healthz" ||
        url.pathname === "/" ||
        url.pathname === "/index.html" ||
        url.pathname.startsWith("/assets/") ||
        url.pathname === "/icon.png" ||
        url.pathname === "/manifest.webmanifest";
      if (isGuestAssetOrHealth) {
        clearProbeOn401();
        send(res, 401, "unauthorized");
        return;
      }
      send(res, 404, "not found");
      return;
    }
    if (password === null) {
      // Token-only mode: an unauthenticated caller learns nothing beyond the fact that
      // something listens here.
      clearProbeOn401();
      send(res, 401, "unauthorized");
      return;
    }

    if (url.pathname === "/healthz") {
      clearProbeOn401();
      send(res, 401, "unauthorized");
      return;
    }

    if (url.pathname === "/login") {
      if (req.method === "GET") {
        send(res, 200, loginPage(null), "text/html; charset=utf-8");
        return;
      }
      if (req.method === "POST") {
        handleLogin(req, res);
        return;
      }
    }

    if (req.method === "GET") {
      res.writeHead(302, { Location: "/login" });
      res.end();
      return;
    }

    send(res, 401, "unauthorized");
  };

  const server: HttpServer | HttpsServer = tlsOpts !== null
    ? createHttpsServer({ cert: tlsOpts.cert, key: tlsOpts.key }, requestHandler)
    : createServer(requestHandler);

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const frameWss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  /** Authenticated WS connection identity, recorded at upgrade, read in `connection`. */
  const wsAuthContext = new WeakMap<WebSocket, RemoteAuthContext>();
  const machineSockets = new WeakSet<WebSocket>();
  /** Live reliable sockets per authenticated peerId, for immediate revocation disconnect. */
  const peerSockets = new Map<string, Set<WebSocket>>();
  /** Live guest reliable sockets, keyed by guestId, for immediate kick/stop/disable. */
  const guestSockets = new Map<string, Set<WebSocket>>();
  /** Tracks guest-originated `rpc:send` command IDs for response scoping (5-minute TTL). */
  const GUEST_RPC_OWNER_TTL_MS = 5 * 60 * 1000;
  const guestRpcOwners = new Map<string, { guestId: string; expiresAt: number }>();
  const recordGuestRpcOwner = (id: string, guestId: string): void => {
    const now = Date.now();
    if (guestRpcOwners.size > 512) {
      for (const [k, v] of guestRpcOwners) {
        if (v.expiresAt <= now) guestRpcOwners.delete(k);
      }
    }
    guestRpcOwners.set(id, { guestId, expiresAt: now + GUEST_RPC_OWNER_TTL_MS });
  };
  const lookupGuestRpcOwner = (id: string): string | null => {
    const entry = guestRpcOwners.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now()) {
      guestRpcOwners.delete(id);
      return null;
    }
    return entry.guestId;
  };
  /** Memoized per-tick state projection, keyed by guestId; zero work when no guests are connected. */
  const guestStateCache = new Map<string, string>();
  let guestStateTick: unknown = null;
  const guestRpcTrackers = new Map<string, GuestRpcRedactionTracker>();
  /** Per-socket live shared-artifact subscriptions (`${tabId}\0${shareArtifactId}`), bounded at 32 per socket. */
  const wsSharedArtifactSubs = new WeakMap<WebSocket, Set<string>>();
  const SHARED_ARTIFACT_MAX_SUBS_PER_SOCKET = 32;
  const isGuestSocketActive = (auth: NativeShareGuestAuth): boolean => {
    if (nativeShare === null || !nativeShare.enabled()) return false;
    if (nativeShare.isGuestSocketAllowed !== undefined) return nativeShare.isGuestSocketAllowed(auth);
    if (nativeShare.isGuestActive !== undefined) return nativeShare.isGuestActive(auth);
    return nativeShare.isEligibleSession?.(auth.tabId) != null;
  };
  const guestCanAccessEventTab = (auth: NativeShareGuestAuth, tabId: unknown): boolean => {
    if (typeof tabId !== "string" || tabId.length === 0) return false;
    if (nativeShare?.isEligibleSession !== undefined) {
      return guestCanAccessTab(auth, tabId, nativeShare.isEligibleSession);
    }
    return (auth.scopeKind ?? "tab") === "tab" && tabId === auth.tabId;
  };
  const guestCanReceiveSharedDocEvent = (auth: NativeShareGuestAuth, tabId: unknown, docId: unknown): boolean => {
    if (typeof docId !== "string" || docId.length === 0 || !guestCanAccessEventTab(auth, tabId)) return false;
    const grants = nativeShare?.resolveSharedDocGrants?.(auth, tabId as string) ?? [];
    return grants.some((g) => g.docId === docId);
  };
  const guestCanReceiveSharedArtifactEvent = (
    auth: NativeShareGuestAuth,
    tabId: unknown,
    shareArtifactId: unknown,
  ): boolean => {
    if (
      typeof shareArtifactId !== "string" ||
      shareArtifactId.length === 0 ||
      !guestCanAccessEventTab(auth, tabId)
    ) {
      return false;
    }
    const grants = nativeShare?.resolveSharedArtifactGrants?.(auth, tabId as string) ?? [];
    return grants.some((g) => g.shareArtifactId === shareArtifactId);
  };
  const guestEventAllowed = (
    channel: string,
    args: unknown[],
    auth: NativeShareGuestAuth,
    ws: WebSocket,
  ): boolean => {
    if (!GUEST_ALLOWED_EVENTS.has(channel)) return false;
    if (!isGuestSocketActive(auth)) return false;
    if (channel === "state:changed") return true;
    if (channel === CH.onSharedDocRevoked) return false; // unicast only through sendToGuest
    if (channel === CH.onSharedArtifactRevoked) return false; // unicast only through sendToGuest
    if (channel === CH.onSharedDocGrants) return guestCanAccessEventTab(auth, args[0]);
    if (channel === CH.onSharedArtifactGrants) return guestCanAccessEventTab(auth, args[0]);
    if (channel === CH.onSharedDocChanged || channel === CH.onSharedDocPresence) {
      return guestCanReceiveSharedDocEvent(auth, args[0], args[1]);
    }
    if (channel === CH.onSharedArtifactChanged) {
      const subKey = `${String(args[0])}\u0000${String(args[1])}`;
      return (
        guestCanReceiveSharedArtifactEvent(auth, args[0], args[1]) &&
        (wsSharedArtifactSubs.get(ws)?.has(subKey) ?? false)
      );
    }
    return guestCanAccessEventTab(auth, args[0]);
  };
  const closeWithDrain = (ws: WebSocket, reason: string): void => {
    const code = reason === "going-away" ? 1001 : REMOTE_CLOSE_REVOKED;
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close(code, reason);
    }
    const timer = setTimeout(() => {
      if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
    }, CLOSE_DRAIN_MS);
    timer.unref();
    ws.once("close", () => clearTimeout(timer));
  };
  const disconnectGuests = (predicate: (auth: NativeShareGuestAuth) => boolean, reason: string): void => {
    for (const [guestId, sockets] of [...guestSockets]) {
      const auth = [...sockets].map((ws) => wsAuthContext.get(ws)).find((a): a is NativeShareGuestAuth => a?.kind === "guest");
      if (auth === undefined || predicate(auth)) {
        guestSockets.delete(guestId);
        for (const key of [...guestStateCache.keys()]) {
          if (key.startsWith(`${guestId}\u0000`)) guestStateCache.delete(key);
        }
        for (const ws of [...sockets]) {
          closeWithDrain(ws, reason);
          // Closing the reliable socket tears down its FramePair; also close
          // the paired frame socket immediately so revocation is atomic.
          for (const pair of pairs.values()) {
            if (pair.reliable !== ws) continue;
            const frames = pair.frames;
            pair.frames = null;
            if (frames !== null) closeWithDrain(frames, reason);
          }
        }
      }
    }
  };
  const pairs = new Map<string, FramePair>();
  let nextFrameId = 0;
  let closing = false;

  // --- Keepalive (issue #890) ---
  // Phones that background the tab stop answering pongs; without this their
  // half-open sockets keep FramePairs (and upstream pane capture) alive forever.
  // Browsers answer pongs automatically, so a healthy client needs no change.
  const keepAliveIntervalMs = opts.keepAliveIntervalMs ?? REMOTE_KEEP_ALIVE_MS;
  const aliveSockets = new WeakMap<WebSocket, boolean>();
  const markAlive = (ws: WebSocket): void => {
    aliveSockets.set(ws, true);
    ws.on("pong", () => aliveSockets.set(ws, true));
  };
  const keepAliveTimer =
    keepAliveIntervalMs > 0
      ? setInterval(() => {
          for (const ws of [...wss.clients, ...frameWss.clients]) {
            if (aliveSockets.get(ws) === true) {
              aliveSockets.set(ws, false);
              ws.ping();
            } else {
              ws.terminate();
            }
          }
        }, keepAliveIntervalMs)
      : undefined;
  keepAliveTimer?.unref();

  const flushFrame = (pair: FramePair): void => {
    if (pair.inFlight !== null || pair.frames?.readyState !== WebSocket.OPEN) return;
    const next = pair.pending.entries().next();
    if (next.done) return;
    const [key, frame] = next.value;
    pair.pending.delete(key);
    pair.inFlight = frame;
    pair.replayInFlight = true;
    pair.frames.send(frame.bytes);
  };

  const attachFrames = (pair: FramePair, ws: WebSocket): void => {
    pair.frames = ws;
    markAlive(ws);
    ws.on("error", () => {});
    ws.on("message", (raw: Buffer, isBinary: boolean) => {
      if (isBinary || pair.frames !== ws) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      const ack = parseFrameAck(parsed);
      if (ack === null || ack.id !== pair.inFlight?.id) return;
      pair.inFlight = null;
      pair.replayInFlight = false;
      flushFrame(pair);
    });
    ws.on("close", () => {
      if (pair.frames !== ws) return;
      pair.frames = null;
      const frame = pair.inFlight;
      if (
        frame !== null && pair.replayInFlight && pair.subscriptions.has(frame.key) &&
        !pair.pending.has(frame.key)
      ) {
        pair.pending.set(frame.key, frame);
      }
      pair.inFlight = null;
      pair.replayInFlight = false;
    });
    flushFrame(pair);
  };

  /** Releases one viewer tuple upstream only after no live pair still holds it: two sockets from one
   *  browser share a stable client id, and the host's sink set is keyed by that id alone. */
  const releaseUpstream = (subscribe: PaneFrameChannels["subscribe"], tabId: string, clientId: string): void => {
    const pane = PANE_FRAME_CHANNELS.find((row) => row.subscribe === subscribe)!;
    const key = paneKey(pane.frame, tabId);
    for (const other of pairs.values()) {
      if (other.subscriptions.get(key)?.has(clientId) === true) return;
    }
    table.notify[subscribe](tabId, clientId, false);
  };

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = requestUrl(req);
    } catch {
      socket.destroy();
      return;
    }
    if (guestOnly && url.pathname === REMOTE_WS_PATH) {
      const originOk =
        req.headers.origin === undefined ||
        isSameOriginRequest(req, tlsEnabled, opts.publicOrigin?.() ?? null);
      if (tryHandleGuestProbeUpgrade(req, socket, head, wss, opts.consumeProbeWsToken, originOk)) {
        return;
      }
    }
    // Pairing-friendly: the token in the upgrade query is the pairing flow's
    // very next step after the landing page; the frame socket additionally
    // requires a valid pair key below.
    let { value, from } = presentedToken(req, url, true, nativeShare);
    if (resolveWsAuth(value, false) === null) {
      const member = memberCookieToken(req.headers.cookie, nativeShare);
      if (
        member !== null &&
        nativeShare !== null &&
        nativeShare.resolveMemberToken !== undefined &&
        nativeShare.resolveMemberToken(member) !== null
      ) {
        value = member;
        from = "cookie";
      } else {
        const guest = guestCookieToken(req.headers.cookie, nativeShare);
        const guestAllowed =
          guest !== null &&
          nativeShare !== null &&
          (nativeShare.resolveGuestTokenStatus !== undefined
            ? nativeShare.resolveGuestTokenStatus(guest) !== null
            : nativeShare.resolveGuestToken(guest) !== null);
        if (guestAllowed) {
          value = guest;
          from = "cookie";
        }
      }
    }
    const machine = !!opts.tls && from === "header" && req.headers["x-omp-agent-peer"] === "1";
    const authContext = resolveWsAuth(value, machine);
    if (
      closing || authContext === null ||
      (url.pathname !== REMOTE_WS_PATH && url.pathname !== REMOTE_FRAME_WS_PATH)
    ) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    // Block cross-site WebSocket hijacking (CSWSH) on cookie-authenticated or
    // guest upgrades whenever a browser sends an Origin header.
    if (req.headers.origin !== undefined && (from === "cookie" || authContext.kind === "guest")) {
      if (!isSameOriginRequest(req, tlsEnabled, opts.publicOrigin?.() ?? null)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    if (url.pathname === REMOTE_FRAME_WS_PATH) {
      const key = url.searchParams.get(REMOTE_FRAME_KEY_PARAM);
      const pair = key === null ? undefined : pairs.get(key);
      const ownerAuth = pair === undefined ? null : wsAuthContext.get(pair.reliable) ?? null;
      const guestInvolved = ownerAuth?.kind === "guest" || authContext.kind === "guest";
      const guestPair = ownerAuth?.kind === "guest" && authContext.kind === "guest" &&
        ownerAuth.guestId === authContext.guestId && ownerAuth.credentialDigest === authContext.credentialDigest;
      if (pair === undefined || ownerAuth === null || pair.reliable.readyState !== WebSocket.OPEN ||
          (guestInvolved
            ? !guestPair
            : (machineSockets.has(pair.reliable) !== machine ||
               (machine && ownerAuth.credentialDigest !== authContext.credentialDigest)))) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      if (pair.frames !== null) {
        socket.write("HTTP/1.1 409 Conflict\r\n\r\n");
        socket.destroy();
        return;
      }
      frameWss.handleUpgrade(req, socket, head, (ws) => attachFrames(pair, ws));
      return;
    }
    // Enforce per-guest concurrent socket cap and per-tab connected guest cap
    // on reliable WS upgrade so a link holder cannot exceed the guest limit.
    if (authContext.kind === "guest") {
      const currentSockets = guestSockets.get(authContext.guestId)?.size ?? 0;
      if (
        currentSockets >= NATIVE_SHARE_MAX_SOCKETS_PER_GUEST ||
        (currentSockets === 0 && nativeShare?.canConnectGuest !== undefined && !nativeShare.canConnectGuest(authContext.guestId))
      ) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wsAuthContext.set(ws, authContext);
      if (machine && authContext.kind === "peer") {
        machineSockets.add(ws);
      }
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const authContext = wsAuthContext.get(ws) ?? null;
    if (authContext?.kind === "peer") {
      let set = peerSockets.get(authContext.peerId);
      if (set === undefined) {
        set = new Set();
        peerSockets.set(authContext.peerId, set);
      }
      set.add(ws);
    }
    if (authContext?.kind === "guest") {
      let set = guestSockets.get(authContext.guestId);
      if (set === undefined) {
        set = new Set();
        guestSockets.set(authContext.guestId, set);
      }
      set.add(ws);
      if (opts.onGuestCountChanged) {
        let total = 0;
        for (const s of guestSockets.values()) total += s.size;
        opts.onGuestCountChanged(total);
      }
      nativeShare?.onGuestConnected?.(authContext.guestId);
    }
    markAlive(ws);
    const key = randomBytes(32).toString("hex");
    const pair: FramePair = {
      reliable: ws,
      frames: null,
      subscriptions: new Map(),
      pending: new Map(),
      inFlight: null,
      replayInFlight: false,
    };
    pairs.set(key, pair);
    const liveGuest = (): NativeShareGuestAuth | null => {
      const live = wsAuthContext.get(ws);
      if (authContext?.kind !== "guest" || live?.kind !== "guest" ||
          live.guestId !== authContext.guestId || live.credentialDigest !== authContext.credentialDigest) return null;
      return ws.readyState === WebSocket.OPEN && guestSockets.get(live.guestId)?.has(ws) === true
        ? live
        : null;
    };
    // Guest-scoped channel table built once per connection; re-verifies guest
    // liveness, share expiry, and session eligibility on every request/notify.
    const guestDispatchTable: ChannelTable | null =
      authContext?.kind === "guest"
        ? authorizeGuestChannelTable(
            table,
            liveGuest,
            (tabId) => nativeShare?.isEligibleSession?.(tabId) ?? null,
            (auth) => isGuestSocketActive(auth),
            (auth, tabId) => nativeShare?.resolveSharedDocGrants?.(auth, tabId) ?? [],
            (auth, tabId) => nativeShare?.resolveSharedArtifactGrants?.(auth, tabId) ?? [],
          )
        : null;
    // Let the shared notify decoder validate the tuple before recording it, then call the
    // host. A subscribe may synchronously replay the cached frame through our sink.
    const subscriptionTable: ChannelTable = {
      request: guestDispatchTable?.request ?? table.request,
      notify: Object.fromEntries(
        PANE_FRAME_CHANNELS.map((pane) => [
          pane.subscribe,
          (tabId: string, clientId: string, on: boolean) => {
            let effectiveClientId = clientId;
            const liveAuth = wsAuthContext.get(ws);
            if (liveAuth?.kind === "guest") {
              if (!GUEST_CONTROL_NOTIFIES.has(pane.subscribe)) return;
              if (!isGuestSocketActive(liveAuth) || !guestCanAccessEventTab(liveAuth, tabId)) return;
              // Isolate guest subscriptions under a server-assigned id so a guest
              // holds at most one slot and can never spoof another viewer's clientId.
              effectiveClientId = `guest:${liveAuth.guestId}:${key}`;
            }
            const subKey = paneKey(pane.frame, tabId);
            if (on) {
              let viewers = pair.subscriptions.get(subKey);
              if (viewers === undefined) {
                viewers = new Set();
                pair.subscriptions.set(subKey, viewers);
              }
              viewers.add(effectiveClientId);
              table.notify[pane.subscribe](tabId, effectiveClientId, true);
            } else {
              const viewers = pair.subscriptions.get(subKey);
              viewers?.delete(effectiveClientId);
              if (viewers?.size === 0) {
                pair.subscriptions.delete(subKey);
                pair.pending.delete(subKey);
                if (pair.inFlight?.key === subKey) pair.replayInFlight = false;
              }
              releaseUpstream(pane.subscribe, tabId, effectiveClientId);
            }
          },
        ]),
      ) as unknown as ChannelTable["notify"],
    };
    ws.on("close", () => {
      if (authContext?.kind === "peer") {
        const set = peerSockets.get(authContext.peerId);
        set?.delete(ws);
        if (set?.size === 0) peerSockets.delete(authContext.peerId);
      }
      if (authContext?.kind === "guest") {
        const set = guestSockets.get(authContext.guestId);
        const had = set?.delete(ws) === true;
        if (set?.size === 0) guestSockets.delete(authContext.guestId);
        if (had && opts.onGuestCountChanged) {
          let total = 0;
          for (const s of guestSockets.values()) total += s.size;
          opts.onGuestCountChanged(total);
        }
        for (const key of [...guestStateCache.keys()]) {
          if (key.startsWith(`${authContext.guestId}\u0000`)) guestStateCache.delete(key);
        }
        if (had && !guestSockets.has(authContext.guestId)) nativeShare?.onGuestDisconnected?.(authContext.guestId);
      }
      pairs.delete(key);
      for (const [subKey, viewers] of pair.subscriptions) {
        const pane = PANE_FRAME_CHANNELS.find((row) => subKey.startsWith(`${row.frame}\u0000`))!;
        const tabId = subKey.slice(pane.frame.length + 1);
        for (const clientId of viewers) releaseUpstream(pane.subscribe, tabId, clientId);
      }
      pair.subscriptions.clear();
      pair.pending.clear();
      pair.inFlight = null;
      pair.replayInFlight = false;
      const frames = pair.frames;
      pair.frames = null;
      if (frames !== null) {
        frames.close(1001);
        const timer = setTimeout(() => frames.terminate(), CLOSE_DRAIN_MS);
        timer.unref();
        frames.once("close", () => clearTimeout(timer));
      }
    });
    // `ws` emits receiver failures (including maxPayload close 1009) here. A
    // malformed remote client may lose its socket, but must never crash the
    // Electron main process with an uncaught exception.
    ws.on("error", () => {});
    ws.on("message", (raw: Buffer, isBinary: boolean) => {
      if (isBinary) return; // clients never send binary — nothing upstream takes bytes.
      if (ws.readyState !== WebSocket.OPEN) return;
      const caller = authContext?.kind === "guest" ? liveGuest() : authContext;
      if (authContext?.kind === "guest" && (raw.length > GUEST_MAX_FRAME_BYTES || caller === null)) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }
      const frame = parseClientFrame(parsed);
      if (frame === null) return;
      const activeTable = guestDispatchTable ?? table;
      const run = (): void => {
        if (frame.t === "notify") {
          if (machineSockets.has(ws)) return;
          if (authContext?.kind === "guest") {
            if (caller?.kind !== "guest" || !isGuestSocketActive(caller)) return;
            if (frame.ch === "rpc:send") {
              const rpcCmd = frame.args[1];
              if (
                rpcCmd &&
                typeof rpcCmd === "object" &&
                typeof (rpcCmd as Record<string, unknown>).id === "string"
              ) {
                recordGuestRpcOwner((rpcCmd as Record<string, unknown>).id as string, authContext.guestId);
              }
            }
          }
          const paneSubscribe = PANE_FRAME_CHANNELS.some((row) => row.subscribe === frame.ch);
          dispatchNotify(paneSubscribe ? subscriptionTable : activeTable, frame.ch, frame.args);
          return;
        }
        const id = frame.id;
        if (machineSockets.has(ws) && frame.ch !== AGENT_PEER_CHANNEL && frame.ch !== "instance:identity") {
          reply(ws, makeServerResponseErr(id, "Not available to agent peers"));
          return;
        }
        if (frame.ch === AGENT_PEER_CHANNEL) {
          if (!opts.agentPeer || authContext?.kind !== "peer" || !machineSockets.has(ws) ||
              !peerSockets.get(authContext.peerId)?.has(ws) || ws.readyState !== WebSocket.OPEN) {
            reply(ws, makeServerResponseErr(id, "Agent peer unavailable"));
            return;
          }
          void Promise.resolve().then(() => opts.agentPeer!(authContext, frame.args))
            .then((receipt) => reply(ws, makeServerResponseOk(id, receipt)))
            .catch(() => reply(ws, makeServerResponseErr(id, "Agent peer refused")));
          return;
        }
        // Local consent is never a LAN capability. A paired machine credential
        // is not an operator session, even if the machine has Fleet grants.
        if (frame.ch === CH.setPersistentAgentsEnabled ||
            frame.ch === CH.setNativeSharingEnabled ||
            frame.ch === CH.nativeShareInventory ||
            frame.ch === CH.nativeShareRetrySaves ||
            frame.ch === CH.nativeSharePurge ||
            ((frame.ch === CH.getAgents || frame.ch === CH.commandAgent) && authContext?.kind !== "shared")) {
          reply(ws, makeServerResponseErr(id, `unknown channel ${frame.ch}`));
          return;
        }
        // Guest request dispatch fails closed to the single bound tab and its role.
        const guestReviewRead = authContext?.kind === "guest" && frame.ch === CH.nativeShareGetReview;
        const guestSharedDocRead = authContext?.kind === "guest" && (
          frame.ch === CH.sharedDocOpen || frame.ch === CH.sharedDocSync ||
          frame.ch === CH.sharedDocApply || frame.ch === CH.sharedDocUndo ||
          frame.ch === CH.sharedDocSendToAgent
        );
        const guestSharedArtifactCall = authContext?.kind === "guest" && (
          frame.ch === CH.sharedArtifactOpen ||
          frame.ch === CH.sharedArtifactSync ||
          frame.ch === CH.sharedArtifactSubscribe ||
          frame.ch === CH.sharedArtifactPatchState
        );
        void dispatchRequest(activeTable, frame.ch, frame.args)
          .then((value) => {
            if (guestSharedArtifactCall) {
              const live = liveGuest();
              const tabId = frame.args[0];
              const shareArtifactId = frame.args[1];
              if (frame.ch === CH.sharedArtifactSubscribe && frame.args[2] === false) {
                if (typeof tabId === "string" && typeof shareArtifactId === "string") {
                  wsSharedArtifactSubs.get(ws)?.delete(`${tabId}\u0000${shareArtifactId}`);
                }
              } else {
                const payload = value as Record<string, unknown> | null;
                let responseEpoch: unknown;
                if (frame.ch === CH.sharedArtifactOpen) {
                  responseEpoch = payload?.epoch;
                } else if (frame.ch === CH.sharedArtifactSync) {
                  const snap = payload?.snapshot as Record<string, unknown> | null | undefined;
                  responseEpoch =
                    snap && typeof snap === "object"
                      ? snap.epoch
                      : (frame.args[2] as { epoch?: unknown } | undefined)?.epoch;
                } else if (frame.ch === CH.sharedArtifactPatchState) {
                  if (payload?.status === "accepted") {
                    responseEpoch = payload.epoch;
                  } else if (payload?.status === "conflict") {
                    const snap = payload.snapshot as Record<string, unknown> | undefined;
                    responseEpoch = snap?.epoch;
                  } else if (payload?.status === "incompatible_revision") {
                    responseEpoch = payload.currentEpoch;
                  }
                }
                if (
                  !live ||
                  !isGuestSocketActive(live) ||
                  typeof tabId !== "string" ||
                  typeof shareArtifactId !== "string" ||
                  !guestCanReceiveSharedArtifactEvent(live, tabId, shareArtifactId) ||
                  (typeof responseEpoch === "string" &&
                    nativeShare?.checkSharedArtifactResponse?.(
                      caller,
                      tabId,
                      shareArtifactId,
                      responseEpoch,
                    ) === false)
                ) {
                  reply(ws, makeServerResponseErr(id, "Access to this shared artifact has ended."));
                  return;
                }
                if (frame.ch === CH.sharedArtifactSubscribe && frame.args[2] === true) {
                  let subs = wsSharedArtifactSubs.get(ws);
                  if (subs === undefined) {
                    subs = new Set<string>();
                    wsSharedArtifactSubs.set(ws, subs);
                  }
                  const subKey = `${tabId}\u0000${shareArtifactId}`;
                  if (!subs.has(subKey)) {
                    if (subs.size >= SHARED_ARTIFACT_MAX_SUBS_PER_SOCKET) {
                      reply(
                        ws,
                        makeServerResponseErr(
                          id,
                          `Too many active shared artifact subscriptions (max ${SHARED_ARTIFACT_MAX_SUBS_PER_SOCKET}). Close another shared artifact first.`,
                        ),
                      );
                      return;
                    }
                    subs.add(subKey);
                  }
                }
              }
            }
            if (guestSharedDocRead) {
              const live = liveGuest();
              const tabId = frame.args[0];
              const docId = frame.ch === CH.sharedDocSendToAgent
                ? (frame.args[1] as { docId?: unknown } | undefined)?.docId
                : frame.args[1];
              const payload = value as { epoch?: unknown; revision?: unknown } | null;
              const revision = payload !== null && typeof payload === "object" && frame.ch === CH.sharedDocSync
                ? payload.revision as { epoch?: unknown; revision?: unknown } | null
                : payload;
              if (!live || !isGuestSocketActive(live) || typeof tabId !== "string" ||
                  typeof docId !== "string" ||
                  !guestCanReceiveSharedDocEvent(live, tabId, docId) ||
                  (revision !== null && typeof revision === "object" &&
                    typeof revision.epoch === "string" && typeof revision.revision === "number" &&
                    nativeShare?.checkSharedDocResponse?.(caller, tabId, docId,
                      revision.epoch, revision.revision) === false)) {
                reply(ws, makeServerResponseErr(id, "Shared document changed. Refresh and try again."));
                return;
              }
            }
            if (guestReviewRead) {
              // Reads can outlive a grant, a session or a newer snapshot. Do not
              // yield between these checks and serializing the response.
              const live = liveGuest();
              const tabId = frame.args[0];
              const snapshot = value as { epoch?: unknown; version?: unknown } | null;
              if (!live || !isGuestSocketActive(live) || typeof tabId !== "string" ||
                  !guestCanAccessEventTab(live, tabId) || typeof snapshot?.epoch !== "string" ||
                  typeof snapshot.version !== "number" ||
                  nativeShare?.checkReviewResponse?.(live, tabId, snapshot.epoch, snapshot.version) !== true) {
                reply(ws, makeServerResponseErr(id, "Review changed. Refresh and try again."));
                return;
              }
            }
            const projected = caller?.kind === "guest" && frame.ch === "state:get"
              ? projectStateForGuest(
                  value as GuestStateProjector,
                  caller,
                  (guest) => nativeShare?.resolveSharedDocGrants?.(guest, guest.tabId) ?? [],
                  (guest) => nativeShare?.resolveSharedArtifactGrants?.(guest, guest.tabId) ?? [],
                )
              : value;
            reply(ws, makeServerResponseOk(id, projected));
          })
          .catch((err: unknown) => {
            reply(ws, makeServerResponseErr(id, err instanceof Error ? err.message : String(err)));
          });
      };
      if (caller !== null) {
        remoteAuthStore.run(caller, run);
      } else {
        run();
      }
    });
    reply(ws, makeServerFrameStream(key));
  });

  // Built once per server, not per message: the handlers are stateless closures over the
  // host and nothing invalidates the table (issue #301).
  const table = host.handlers();

  /** A guest further behind than this misses pointer updates, never edits. */
  const POINTER_BACKLOG_BYTES = 256 * 1024;
  // One sink for the whole server, not one per socket: the host fans out once and we fan to clients.
  const unsink = host.addSink((channel, args) => {
    const payload = args[1];
    if (LOSSY_CHANNELS.has(channel)) {
      // Lossy bytes never share the reliable socket, even before a companion has connected.
      if (!(payload instanceof Uint8Array) || typeof args[0] !== "string") return;
      const tabId = args[0];
      const subKey = paneKey(channel, tabId);
      let frame: PendingFrame | null = null;
      for (const pair of pairs.values()) {
        if (!pair.subscriptions.has(subKey) || pair.reliable.readyState !== WebSocket.OPEN) continue;
        const pairAuth = wsAuthContext.get(pair.reliable) ?? null;
        if (pairAuth?.kind === "guest") {
          if (!GUEST_ALLOWED_EVENTS.has(channel) || !isGuestSocketActive(pairAuth) || !guestCanAccessEventTab(pairAuth, tabId)) continue;
        }
        if (frame === null) {
          nextFrameId = nextFrameId === 0xffffffff ? 1 : nextFrameId + 1;
          frame = {
            id: nextFrameId,
            key: subKey,
            tabId,
            bytes: encodeFrameDelivery(nextFrameId, channel, tabId, payload),
          };
        }
        // Replacing an entry preserves its insertion order: busy tabs cannot starve others.
        pair.pending.set(subKey, frame);
        flushFrame(pair);
      }
      return;
    }
    // Structural detection, not a channel allowlist: remaining byte events (PTY and shell)
    // retain their reliable binary format.
    const frame =
      payload instanceof Uint8Array && typeof args[0] === "string"
        ? encodeBinaryEvent(channel, args[0], payload)
        : JSON.stringify(makeServerEventFrame(channel, args));
    const state = args[0] as GuestStateProjector | undefined;
    if (channel === "state:changed" && guestRpcTrackers.size > 0 && state && typeof state === "object") {
      const sessions = (state as { sessions?: ReadonlyArray<{ tabId?: string }> }).sessions;
      if (Array.isArray(sessions)) {
        const liveTabs = new Set(sessions.map((s) => s.tabId).filter((id): id is string => typeof id === "string"));
        for (const tabId of guestRpcTrackers.keys()) {
          if (!liveTabs.has(tabId)) guestRpcTrackers.delete(tabId);
        }
      }
    }
    if (channel === "rpc:frame" && typeof args[0] === "string") {
      let tracker = guestRpcTrackers.get(args[0]);
      if (!tracker) {
        tracker = new GuestRpcRedactionTracker();
        guestRpcTrackers.set(args[0], tracker);
      }
      tracker.observe(args[1]);
    }
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN || machineSockets.has(client)) continue;
      const auth = wsAuthContext.get(client) ?? null;
      if (auth?.kind === "guest") {
        if (channel === CH.onNativeShareRestoredDrafts) continue;
        if (!guestEventAllowed(channel, args, auth, client)) continue;
        if (channel === "state:changed") {
          if (state === undefined || state === null || typeof state !== "object") continue;
          if (guestStateTick !== state) {
            guestStateTick = state;
            guestStateCache.clear();
          }
          const grants = nativeShare?.resolveSharedDocGrants?.(auth, auth.tabId) ?? [];
          const artifactGrants = nativeShare?.resolveSharedArtifactGrants?.(auth, auth.tabId) ?? [];
          const cacheKey = `${auth.guestId}\u0000${auth.shareId}\u0000${auth.tabId}\u0000${auth.displayName}\u0000${auth.role}\u0000${auth.hostLabel}\u0000${auth.allowStartSession ? 1 : 0}\u0000${auth.allowResumeSession ? 1 : 0}\u0000${auth.projectHostStatus ?? ""}\u0000${auth.authVersion ?? 0}\u0000${grants.map((g) => `${g.docId}:${g.access}:${g.title}`).join(",")}\u0000${artifactGrants.map((g) => `${g.shareArtifactId}:${g.access}:${g.revisionNumber}:${g.stateRevision}:${g.revisionStatus}:${g.title}`).join(",")}`;
          let projected = guestStateCache.get(cacheKey);
          if (projected === undefined) {
            projected = JSON.stringify(makeServerEventFrame(channel, [
              projectStateForGuest(state, auth, () => grants, () => artifactGrants),
            ]));
            guestStateCache.set(cacheKey, projected);
          }
          client.send(projected);
        } else if (channel === "rpc:frame") {
          const sourceTabId = typeof args[0] === "string" ? args[0] : "";
          const rawRpc = args[1];
          const tracker = guestRpcTrackers.get(sourceTabId);
          const projected = projectGuestRpcFrame(rawRpc, auth.guestId, lookupGuestRpcOwner, tracker);
          if (projected === null) continue;
          if (projected === rawRpc) {
            client.send(frame);
          } else {
            client.send(JSON.stringify(makeServerEventFrame(channel, [args[0], projected])));
          }
        } else {
          if (channel === CH.onSharedSketchPointer && client.bufferedAmount > POINTER_BACKLOG_BYTES) continue;
          client.send(frame);
        }
        continue;
      }
      client.send(frame);
    }
  });

  const updateGuestSocketAuth = (
    guestId: string,
    patch: Partial<Pick<NativeShareGuestAuth, "role" | "shareId">>,
  ): void => {
    const sockets = guestSockets.get(guestId);
    if (sockets === undefined || sockets.size === 0) return;
    const updated: Array<{ ws: WebSocket; auth: NativeShareGuestAuth }> = [];
    for (const ws of sockets) {
      const current = wsAuthContext.get(ws);
      if (current?.kind !== "guest") continue;
      const next: NativeShareGuestAuth = { ...current, ...patch };
      wsAuthContext.set(ws, next);
      updated.push({ ws, auth: next });
    }
    for (const key of [...guestStateCache.keys()]) {
      if (key.startsWith(`${guestId}\u0000`)) guestStateCache.delete(key);
    }
    if (updated.length === 0) return;
    const pushState = (latest: GuestStateProjector | null | undefined): void => {
      if (!latest || typeof latest !== "object") return;
      for (const { ws, auth } of updated) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        const projected = JSON.stringify(
          makeServerEventFrame("state:changed", [
            projectStateForGuest(
              latest,
              auth,
              (guest) => nativeShare?.resolveSharedDocGrants?.(guest, guest.tabId) ?? [],
              (guest) => nativeShare?.resolveSharedArtifactGrants?.(guest, guest.tabId) ?? [],
            ),
          ]),
        );
        ws.send(projected);
      }
    };
    if (guestStateTick !== null) {
      pushState(guestStateTick as GuestStateProjector);
    } else {
      void Promise.resolve(table.request["state:get"]?.())
        .then((s) => pushState(s as GuestStateProjector | null | undefined))
        .catch(() => {});
    }
  };

  return new Promise<RemoteServerHandle>((resolve, reject) => {
    const onEarlyError = (err: NodeJS.ErrnoException): void => {
      unsink();
      wss.close();
      frameWss.close();
      reject(
        new Error(
          err.code === "EADDRINUSE" ? `port ${port} is already in use` : err.message,
        ),
      );
    };
    server.once("error", onEarlyError);
    server.listen(port, bind === "lan" ? "0.0.0.0" : "127.0.0.1", () => {
      server.removeListener("error", onEarlyError);
      const address = server.address();
      const bound = typeof address === "object" && address !== null ? address.port : port;
      const bare = bind === "lan" ? lanHosts(bound, scheme) : [`${scheme}://127.0.0.1:${bound}/`];
      resolve({
        urls: bare,
        tokenUrls: withToken(bare, token, tlsFingerprint),
        webBundleMissing,
        port: bound,
        tlsFingerprint,
        disconnectPeer: (peerId: string) => {
          const set = peerSockets.get(peerId);
          if (set === undefined) return;
          peerSockets.delete(peerId);
          for (const ws of [...set]) {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close(REMOTE_CLOSE_REVOKED, "peer revoked");
            }
          }
        },
        disconnectGuest: (guestId: string, reason = "guest-kicked") => {
          disconnectGuests((auth) => auth.guestId === guestId, reason);
        },
        disconnectShare: (shareId: string, reason = "share-stopped") => {
          disconnectGuests((auth) => auth.shareId === shareId, reason);
        },
        disconnectAllGuests: (reason = "share-stopped") => {
          disconnectGuests(() => true, reason);
        },
        disconnectMember: (personId: string, reason = "member-revoked") => {
          disconnectGuests((auth) => auth.personId === personId, reason);
        },
        refreshMemberAuth: (
          personId: string,
          resolveForDevice: (deviceId: string) => NativeShareGuestAuth | null,
        ) => {
          const updated: Array<{ ws: WebSocket; auth: NativeShareGuestAuth }> = [];
          const toDisconnect: WebSocket[] = [];
          for (const ws of wss.clients) {
            const current = wsAuthContext.get(ws);
            if (current?.kind !== "guest" || current.personId !== personId) continue;
            const next = current.deviceId ? resolveForDevice(current.deviceId) : null;
            if (next === null) {
              toDisconnect.push(ws);
              continue;
            }
            wsAuthContext.set(ws, next);
            updated.push({ ws, auth: next });
            // Tear down any pane subscriptions owned by this socket for tabs this member can no longer access.
            if (nativeShare?.isEligibleSession) {
              for (const pair of pairs.values()) {
                if (pair.reliable !== ws) continue;
                for (const [subKey, viewers] of [...pair.subscriptions.entries()]) {
                  const pane = PANE_FRAME_CHANNELS.find((row) => subKey.startsWith(`${row.frame}\u0000`));
                  if (!pane) continue;
                  const tabId = subKey.slice(pane.frame.length + 1);
                  if (!guestCanAccessTab(next, tabId, nativeShare.isEligibleSession)) {
                    for (const clientId of viewers) {
                      releaseUpstream(pane.subscribe, tabId, clientId);
                    }
                    pair.subscriptions.delete(subKey);
                    pair.pending.delete(subKey);
                    if (pair.inFlight?.key === subKey) pair.replayInFlight = false;
                  }
                }
              }
            }
          }
          for (const ws of toDisconnect) {
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
              ws.close(REMOTE_CLOSE_REVOKED, "member-revoked");
            }
          }
          guestStateCache.clear();
          if (updated.length === 0) return;
          const pushState = (latest: GuestStateProjector | null | undefined): void => {
            if (!latest || typeof latest !== "object") return;
            for (const { ws, auth } of updated) {
              if (ws.readyState !== WebSocket.OPEN) continue;
              const projected = JSON.stringify(
                makeServerEventFrame("state:changed", [
                  projectStateForGuest(latest, auth,
                    (guest) => nativeShare?.resolveSharedDocGrants?.(guest, guest.tabId) ?? []),
                ]),
              );
              ws.send(projected);
            }
          };
          if (guestStateTick !== null) {
            pushState(guestStateTick as GuestStateProjector);
          } else {
            void Promise.resolve(table.request["state:get"]?.())
              .then((s) => pushState(s as GuestStateProjector | null | undefined))
              .catch(() => {});
          }
        },
        refreshGuestRole: (guestId: string, role: NativeShareRole) => {
          updateGuestSocketAuth(guestId, { role });
        },
        detachGuestLink: (guestId: string) => {
          updateGuestSocketAuth(guestId, { shareId: null });
        },
        sendToGuest: (guestId: string, channel: string, args: unknown[]) => {
          const sockets = guestSockets.get(guestId);
          if (sockets === undefined || sockets.size === 0) return;
          if (channel === CH.onSharedArtifactRevoked && typeof args[0] === "string" && typeof args[1] === "string") {
            const subKey = `${args[0]}\u0000${args[1]}`;
            for (const ws of sockets) {
              wsSharedArtifactSubs.get(ws)?.delete(subKey);
            }
          }
          const serialized = JSON.stringify(makeServerEventFrame(channel, args));
          for (const ws of sockets) {
            if (ws.readyState !== WebSocket.OPEN) continue;
            const auth = wsAuthContext.get(ws);
            if (auth?.kind !== "guest" || !isGuestSocketActive(auth)) continue;
            ws.send(serialized);
          }
        },
        close: async () => {
          closing = true;
          clearInterval(keepAliveTimer);
          unsink();
          // A graceful 1001 first so a live browser client sees "going away" and starts its
          // reconnect probe rather than a bare socket reset.
          for (const client of wss.clients) client.close(1001);
          for (const client of frameWss.clients) client.close(1001);
          await Promise.all([
            settledClients(wss, CLOSE_DRAIN_MS),
            settledClients(frameWss, CLOSE_DRAIN_MS),
          ]);
          wss.close();
          frameWss.close();
          pairs.clear();
          peerSockets.clear();
          guestSockets.clear();
          guestStateCache.clear();
          guestRpcTrackers.clear();
          guestStateTick = null;
          await new Promise<void>((done) => {
            server.close(() => done());
            // Upgraded sockets are never "idle" to the HTTP server, so a client that ignored
            // the close handshake would otherwise hold the port past this promise.
            server.closeAllConnections();
          });
        },
      });
    });
  });
}

function reply(ws: WebSocket, frame: ServerFrame): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(frame));
}

/**
 * Carries the authenticated remote WebSocket connection's identity across async
 * handler dispatch (finding 6) so FleetServer/registerFleetLegs can identify
 * per-peer callers or enforce `fleetGrants[id].credentialDigest` on every
 * rung-gated call without changing channel signatures. Null outside a remote WS request.
 */
const remoteAuthStore = new AsyncLocalStorage<RemoteAuthContext>();

/** Auth context of the active remote WS connection, or null for local/direct calls. */
export function currentRemoteAuth(): RemoteAuthContext | null {
  return remoteAuthStore.getStore() ?? null;
}

/** Test helper: run `fn` as if dispatched over a remote WS with `auth`. */
export function withRemoteAuth<T>(auth: RemoteAuthContext, fn: () => T): T {
  return remoteAuthStore.run(auth, fn);
}

/** Digest of the active remote WS connection's credential, or null for local/direct calls. */
export function currentRemoteCredentialDigest(): string | null {
  return remoteAuthStore.getStore()?.credentialDigest ?? null;
}

/** Test helper: run `fn` as if dispatched over a remote WS authenticated with `digest`. */
export function withRemoteCredentialDigest<T>(digest: string, fn: () => T): T {
  return remoteAuthStore.run({ kind: "shared", credentialDigest: digest }, fn);
}

export { REMOTE_CLOSE_REVOKED, REMOTE_COOKIE, REMOTE_TOKEN_PARAM, REMOTE_WS_PATH } from "./protocol";
export {
  hashRemotePassword,
  mintRemoteToken,
  passwordSessionCredential,
  REMOTE_PASSWORD_MAX_BYTES,
  REMOTE_PASSWORD_MIN,
  credentialDigest,
  tokenMatches,
  validateRemotePassword,
  verifyRemotePassword,
  type PasswordHash,
} from "./token";
export { decodeBinaryEvent, encodeBinaryEvent } from "./protocol";
export type { ClientFrame, ServerFrame } from "./protocol";
export {
  connectInstanceClient,
  InstanceConnectError,
  redeemFleetPairingCode,
  signInForCredential,
  type InstanceClient,
  type InstanceConnectFailure,
} from "./client";
export { mintWebhookId, mintWebhookSecret, verifyWebhookRequest, webhookSignature } from "./webhook-auth";
export { mintMcpClientId, mintMcpToken, type McpCaller, type McpIntake, type McpRequestMeta, type McpToolResult } from "./mcp";
export {
  computeSpkiFingerprint,
  createPinnedHttpsAgent,
  createPinnedTlsSocket,
  ensureSelfSignedTlsCert,
  generateSelfSignedCert,
  isValidTlsFingerprint,
  pinnedHttpsRequest,
  probeTlsCertificate,
  TlsFingerprintMismatchError,
  verifySpkiFingerprint,
  type GeneratedTlsCert,
  type PinnedHttpResponse,
  type SelfSignedCertOptions,
  type TlsCertificateProbe,
} from "./tls";

/**
 * Resolves once every client socket has left OPEN/CLOSING, or after `ms` — whichever first. A
 * wedged client must not stall the caller's `close()`; the hard teardown below handles it.
 */
function settledClients(wss: WebSocketServer, ms: number): Promise<void> {
  const pending = [...wss.clients].filter((c) => c.readyState !== WebSocket.CLOSED);
  if (pending.length === 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let left = pending.length;
    const timer = setTimeout(() => {
      for (const c of pending) c.terminate();
      resolve();
    }, ms);
    for (const c of pending) {
      c.once("close", () => {
        if (--left > 0) return;
        clearTimeout(timer);
        resolve();
      });
    }
  });
}
