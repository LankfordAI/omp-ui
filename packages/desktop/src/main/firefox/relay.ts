import * as crypto from "node:crypto";
import * as http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  FIREFOX_LIMITS,
  FIREFOX_PROTOCOL_VERSION,
  FIREFOX_WS_PATH,
  isValidFirefoxExtensionOrigin,
  parseFirefoxEnvelope,
  type FirefoxEnvelope,
} from "@omp-ui/core/firefox-companion";
import type { FirefoxPairingStore } from "./pairings";

interface DerivedKeys {
  c2sKey: Buffer;
  s2cKey: Buffer;
  c2sInfo: Buffer;
  s2cInfo: Buffer;
  verificationHex: string;
}

function deriveKeys(
  secret: Buffer,
  id: string,
  clientNonce: Buffer,
  serverNonce: Buffer,
): DerivedKeys {
  const salt = Buffer.concat([clientNonce, serverNonce]);
  const c2sInfo = Buffer.from(`${FIREFOX_PROTOCOL_VERSION}:${id}:c2s`, "utf8");
  const s2cInfo = Buffer.from(`${FIREFOX_PROTOCOL_VERSION}:${id}:s2c`, "utf8");
  const verifyInfo = Buffer.from(`${FIREFOX_PROTOCOL_VERSION}:${id}:verify`, "utf8");
  const c2sKey = Buffer.from(crypto.hkdfSync("sha256", secret, salt, c2sInfo, 32));
  const s2cKey = Buffer.from(crypto.hkdfSync("sha256", secret, salt, s2cInfo, 32));
  const verifyBits = Buffer.from(crypto.hkdfSync("sha256", secret, salt, verifyInfo, 4));
  return {
    c2sKey,
    s2cKey,
    c2sInfo,
    s2cInfo,
    verificationHex: verifyBits.toString("hex").toUpperCase(),
  };
}

function seqToIv(seq: number): Buffer {
  const iv = Buffer.alloc(12);
  const hi = Math.floor(seq / 0x100000000);
  const lo = seq >>> 0;
  iv.writeUInt32BE(hi, 4);
  iv.writeUInt32BE(lo, 8);
  return iv;
}

function encryptFrame(key: Buffer, aad: Buffer, seq: number, payload: unknown): { seq: number; ct: string } {
  const iv = seqToIv(seq);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(aad);
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { seq, ct: Buffer.concat([enc, tag]).toString("base64") };
}

function decryptFrame(key: Buffer, aad: Buffer, expectedSeq: number, frame: { seq: number; ct: string }): unknown {
  if (frame.seq !== expectedSeq) {
    throw new Error(`Sequence mismatch: expected ${expectedSeq}, got ${frame.seq}`);
  }
  const raw = Buffer.from(frame.ct, "base64");
  if (raw.length < 16) throw new Error("Ciphertext too short");
  const iv = seqToIv(expectedSeq);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  const plain = Buffer.concat([decipher.update(raw.subarray(0, raw.length - 16)), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as unknown;
}

export interface ActiveInvitation {
  inviteId: string;
  port: number;
  code: string;
  expiresAtMs: number;
  verificationHex: string | null;
  pendingLabel: string | null;
}

interface PendingInviteInternal {
  inviteId: string;
  secret: Buffer;
  code: string;
  expiresAtMs: number;
  failures: number;
  ws: WebSocket | null;
  keys: DerivedKeys | null;
  installationId: string | null;
  label: string | null;
  clientApproved: boolean;
  ownerApproved: boolean;
  c2sSeq: number;
  s2cSeq: number;
  provisionedPairingId: string | null;
  provisionedSecret: Buffer | null;
}

export interface ConnectedPeer {
  pairingId: string;
  installationId: string;
  connectionId: string;
  ws: WebSocket;
  keys: DerivedKeys;
  c2sSeq: number;
  s2cSeq: number;
  lastSeenMs: number;
}

export interface FirefoxRelayEvents {
  onChange: () => void;
  onEnvelope: (pairingId: string, connectionId: string, env: FirefoxEnvelope) => void;
  onPeerDisconnected: (pairingId: string, connectionId: string) => void;
}

export class FirefoxRelayServer {
  readonly #store: FirefoxPairingStore;
  readonly #events: FirefoxRelayEvents;
  #server: http.Server | null = null;
  #wss: WebSocketServer | null = null;
  #port: number | null = null;
  #portError: string | null = null;
  #preAuthCount = 0;
  #invite: PendingInviteInternal | null = null;
  readonly #peers = new Map<string, ConnectedPeer>();
  readonly #pendingReplies = new Map<
    string,
    {
      connectionId: string;
      resolve: (env: FirefoxEnvelope) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(store: FirefoxPairingStore, events: FirefoxRelayEvents) {
    this.#store = store;
    this.#events = events;
  }

  get running(): boolean {
    return this.#server !== null && this.#port !== null;
  }

  get port(): number | null {
    return this.#port;
  }

  get portError(): string | null {
    return this.#portError;
  }

  isPeerConnected(pairingId: string): boolean {
    return this.#peers.has(pairingId);
  }

  getConnectionId(pairingId: string): string | null {
    return this.#peers.get(pairingId)?.connectionId ?? null;
  }

  getActiveInvitation(): ActiveInvitation | null {
    if (!this.#invite) return null;
    if (Date.now() >= this.#invite.expiresAtMs) {
      this.cancelInvitation();
      return null;
    }
    return {
      inviteId: this.#invite.inviteId,
      port: this.#port ?? 0,
      code: this.#invite.code,
      expiresAtMs: this.#invite.expiresAtMs,
      verificationHex: this.#invite.keys?.verificationHex ?? null,
      pendingLabel: this.#invite.label,
    };
  }

  async start(): Promise<{ ok: boolean; port?: number; error?: string }> {
    if (this.#server && this.#port !== null) {
      return { ok: true, port: this.#port };
    }
    this.#portError = null;
    const desiredPort = this.#store.port ?? 0;
    const server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    const wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      // Account for double base64 (JPEG in JSON + encrypted frame) plus envelope overhead.
      maxPayload: Math.ceil((FIREFOX_LIMITS.maxImagePayloadBytes * 16) / 9) + 128 * 1024,
    });

    server.on("upgrade", (req, socket, head) => {
      const expectedHost = `127.0.0.1:${this.#port}`;
      if (
        req.headers.host !== expectedHost ||
        req.url !== FIREFOX_WS_PATH ||
        !isValidFirefoxExtensionOrigin(req.headers.origin) ||
        this.#preAuthCount >= FIREFOX_LIMITS.maxPreAuthPeers
      ) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      this.#preAuthCount += 1;
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.#handleSocket(ws);
      });
    });

    const { promise, resolve } = Promise.withResolvers<{ ok: boolean; port?: number; error?: string }>();
    server.once("error", (err: NodeJS.ErrnoException) => {
      this.#portError = err.code === "EADDRINUSE" ? "Port unavailable" : err.message;
      this.#events.onChange();
      resolve({ ok: false, error: this.#portError });
    });
    server.listen(desiredPort, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        this.#portError = "Failed to bind loopback port";
        resolve({ ok: false, error: this.#portError });
        return;
      }
      this.#server = server;
      this.#wss = wss;
      this.#port = addr.port;
      if (this.#store.port !== addr.port) {
        this.#store.setPort(addr.port);
      }
      this.#events.onChange();
      resolve({ ok: true, port: addr.port });
    });
    return promise;
  }

  async stop(): Promise<void> {
    this.cancelInvitation();
    for (const [id, pending] of this.#pendingReplies.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Relay stopped"));
      this.#pendingReplies.delete(id);
    }
    const disconnected = Array.from(this.#peers.values());
    this.#peers.clear();
    for (const peer of disconnected) {
      try {
        peer.ws.close();
      } catch {
        // ignore
      }
      this.#events.onPeerDisconnected(peer.pairingId, peer.connectionId);
    }
    const wss = this.#wss;
    const server = this.#server;
    this.#wss = null;
    this.#server = null;
    this.#port = null;
    wss?.close();
    if (server) {
      await new Promise<void>((r) => server.close(() => r()));
    }
    this.#events.onChange();
  }

  createInvitation(): ActiveInvitation | null {
    if (!this.#port) return null;
    this.cancelInvitation();
    const inviteId = crypto.randomUUID();
    const secret = crypto.randomBytes(32);
    const payload = {
      v: FIREFOX_PROTOCOL_VERSION,
      port: this.#port,
      id: inviteId,
      secretB64: secret.toString("base64"),
    };
    const code = Buffer.from(JSON.stringify(payload), "utf8").toString("base64");
    this.#invite = {
      inviteId,
      secret,
      code,
      expiresAtMs: Date.now() + FIREFOX_LIMITS.inviteTtlMs,
      failures: 0,
      ws: null,
      keys: null,
      installationId: null,
      label: null,
      clientApproved: false,
      ownerApproved: false,
      c2sSeq: 0,
      s2cSeq: 0,
      provisionedPairingId: null,
      provisionedSecret: null,
    };
    this.#events.onChange();
    return this.getActiveInvitation();
  }

  confirmInvitation(): boolean {
    if (!this.#invite || !this.#invite.keys || !this.#invite.ws) return false;
    this.#invite.ownerApproved = true;
    this.#maybeProvisionInvite();
    this.#events.onChange();
    return true;
  }

  cancelInvitation(): void {
    if (!this.#invite) return;
    this.#invite.secret.fill(0);
    this.#invite.provisionedSecret?.fill(0);
    try {
      this.#invite.ws?.close();
    } catch {
      // ignore
    }
    this.#invite = null;
    this.#events.onChange();
  }

  disconnectPeer(pairingId: string): void {
    const peer = this.#peers.get(pairingId);
    if (!peer) return;
    this.#peers.delete(pairingId);
    try {
      peer.ws.close();
    } catch {
      // ignore
    }
    this.#events.onPeerDisconnected(pairingId, peer.connectionId);
    this.#events.onChange();
  }

  sendEnvelope(pairingId: string, env: Omit<FirefoxEnvelope, "v" | "connection">): boolean {
    const peer = this.#peers.get(pairingId);
    if (!peer || peer.ws.readyState !== peer.ws.OPEN) return false;
    const full: FirefoxEnvelope = {
      ...env,
      v: FIREFOX_PROTOCOL_VERSION,
      connection: peer.connectionId,
    };
    const frame = encryptFrame(peer.keys.s2cKey, peer.keys.s2cInfo, peer.s2cSeq, full);
    peer.s2cSeq += 1;
    peer.ws.send(JSON.stringify(frame));
    return true;
  }

  request(
    pairingId: string,
    env: Omit<FirefoxEnvelope, "v" | "connection" | "id">,
    timeoutMs: number,
  ): Promise<FirefoxEnvelope> {
    const peer = this.#peers.get(pairingId);
    if (!peer || peer.ws.readyState !== peer.ws.OPEN) {
      return Promise.reject(new Error("offline"));
    }
    const id = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<FirefoxEnvelope>();
    const timer = setTimeout(() => {
      this.#pendingReplies.delete(id);
      reject(new Error("timeout"));
    }, timeoutMs);
    this.#pendingReplies.set(id, { connectionId: peer.connectionId, resolve, reject, timer });
    this.sendEnvelope(pairingId, { ...env, id });
    return promise;
  }

  #maybeProvisionInvite(): void {
    const inv = this.#invite;
    if (!inv || !inv.ownerApproved || !inv.clientApproved || !inv.keys || !inv.ws) return;
    if (inv.provisionedPairingId) return;
    const pairingId = crypto.randomUUID();
    const secret = crypto.randomBytes(32);
    inv.provisionedPairingId = pairingId;
    inv.provisionedSecret = secret;
    const frame = encryptFrame(inv.keys.s2cKey, inv.keys.s2cInfo, inv.s2cSeq, {
      type: "provision",
      pairingId,
      secretB64: secret.toString("base64"),
    });
    inv.s2cSeq += 1;
    inv.ws.send(JSON.stringify(frame));
  }

  #handleSocket(ws: WebSocket): void {
    let releasedPreAuth = false;
    const releasePreAuth = () => {
      if (!releasedPreAuth) {
        releasedPreAuth = true;
        this.#preAuthCount = Math.max(0, this.#preAuthCount - 1);
      }
    };

    const handshakeTimer = setTimeout(() => {
      ws.close();
    }, FIREFOX_LIMITS.handshakeTimeoutMs);

    let mode: "init" | "invite_confirm" | "invite_wait" | "pair_confirm" | "open" = "init";
    let pendingPair: {
      pairingId: string;
      installationId: string;
      connectionId: string;
      keys: DerivedKeys;
      serverNonceB64: string;
    } | null = null;
    let activePeer: ConnectedPeer | null = null;

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;

        if (mode === "init") {
          if (msg.type === "invite_hello") {
            const inv = this.#invite;
            if (
              !inv ||
              Date.now() >= inv.expiresAtMs ||
              inv.failures >= FIREFOX_LIMITS.maxAuthFailuresPerMinute ||
              msg.v !== FIREFOX_PROTOCOL_VERSION ||
              msg.inviteId !== inv.inviteId ||
              typeof msg.clientNonceB64 !== "string" ||
              typeof msg.installationId !== "string"
            ) {
              if (inv) inv.failures += 1;
              ws.close();
              return;
            }
            const clientNonce = Buffer.from(msg.clientNonceB64, "base64");
            if (clientNonce.length !== 32) {
              ws.close();
              return;
            }
            const serverNonce = crypto.randomBytes(32);
            const keys = deriveKeys(inv.secret, inv.inviteId, clientNonce, serverNonce);
            inv.ws = ws;
            inv.keys = keys;
            inv.installationId = msg.installationId;
            inv.label = typeof msg.label === "string" && msg.label.trim() ? msg.label.trim().slice(0, 64) : "Firefox";
            inv.c2sSeq = 0;
            inv.s2cSeq = 1;
            const challenge = encryptFrame(keys.s2cKey, keys.s2cInfo, 0, {
              clientNonceB64: msg.clientNonceB64,
            });
            ws.send(
              JSON.stringify({
                type: "server_challenge",
                serverNonceB64: serverNonce.toString("base64"),
                frame: challenge,
              }),
            );
            mode = "invite_confirm";
            this.#events.onChange();
            return;
          }

          if (msg.type === "pair_auth") {
            if (
              msg.v !== FIREFOX_PROTOCOL_VERSION ||
              typeof msg.pairingId !== "string" ||
              typeof msg.installationId !== "string" ||
              typeof msg.clientNonceB64 !== "string"
            ) {
              ws.close();
              return;
            }
            const stored = this.#store.getByPairingId(msg.pairingId);
            if (!stored || stored.installationId !== msg.installationId) {
              ws.close();
              return;
            }
            // Reject simultaneous duplicate installation identity
            if (this.#peers.has(stored.pairingId)) {
              ws.close();
              return;
            }
            const clientNonce = Buffer.from(msg.clientNonceB64, "base64");
            if (clientNonce.length !== 32) {
              ws.close();
              return;
            }
            const serverNonce = crypto.randomBytes(32);
            const keys = deriveKeys(stored.secret, stored.pairingId, clientNonce, serverNonce);
            const connectionId = crypto.randomUUID();
            const challenge = encryptFrame(keys.s2cKey, keys.s2cInfo, 0, {
              clientNonceB64: msg.clientNonceB64,
              connectionId,
            });
            pendingPair = {
              pairingId: stored.pairingId,
              installationId: stored.installationId,
              connectionId,
              keys,
              serverNonceB64: serverNonce.toString("base64"),
            };
            ws.send(
              JSON.stringify({
                type: "server_challenge",
                serverNonceB64: pendingPair.serverNonceB64,
                frame: challenge,
              }),
            );
            mode = "pair_confirm";
            return;
          }

          ws.close();
          return;
        }

        if (mode === "invite_confirm" && this.#invite?.keys) {
          if (msg.type !== "client_confirm") {
            ws.close();
            return;
          }
          decryptFrame(
            this.#invite.keys.c2sKey,
            this.#invite.keys.c2sInfo,
            0,
            msg.frame as { seq: number; ct: string },
          );
          this.#invite.c2sSeq = 1;
          clearTimeout(handshakeTimer);
          releasePreAuth();
          mode = "invite_wait";
          this.#events.onChange();
          return;
        }

        if (mode === "invite_wait" && this.#invite?.keys) {
          const plain = decryptFrame(
            this.#invite.keys.c2sKey,
            this.#invite.keys.c2sInfo,
            this.#invite.c2sSeq,
            msg as { seq: number; ct: string },
          ) as { type?: string; pairingId?: string };
          this.#invite.c2sSeq += 1;
          if (plain.type === "client_approved") {
            this.#invite.clientApproved = true;
            this.#maybeProvisionInvite();
          } else if (
            plain.type === "provision_ack" &&
            this.#invite.provisionedPairingId &&
            plain.pairingId === this.#invite.provisionedPairingId &&
            this.#invite.provisionedSecret &&
            this.#invite.installationId
          ) {
            this.#store.addPairing({
              pairingId: this.#invite.provisionedPairingId,
              installationId: this.#invite.installationId,
              label: this.#invite.label ?? "Firefox",
              secret: this.#invite.provisionedSecret,
            });
            this.cancelInvitation();
          }
          return;
        }

        if (mode === "pair_confirm" && pendingPair) {
          if (msg.type !== "client_confirm") {
            ws.close();
            return;
          }
          const confirm = decryptFrame(
            pendingPair.keys.c2sKey,
            pendingPair.keys.c2sInfo,
            0,
            msg.frame as { seq: number; ct: string },
          ) as { serverNonceB64?: string };
          if (confirm.serverNonceB64 !== pendingPair.serverNonceB64) {
            ws.close();
            return;
          }
          clearTimeout(handshakeTimer);
          releasePreAuth();
          activePeer = {
            pairingId: pendingPair.pairingId,
            installationId: pendingPair.installationId,
            connectionId: pendingPair.connectionId,
            ws,
            keys: pendingPair.keys,
            c2sSeq: 1,
            s2cSeq: 1,
            lastSeenMs: Date.now(),
          };
          this.#peers.set(activePeer.pairingId, activePeer);
          mode = "open";
          this.#events.onChange();
          return;
        }

        if (mode === "open" && activePeer) {
          const plain = decryptFrame(
            activePeer.keys.c2sKey,
            activePeer.keys.c2sInfo,
            activePeer.c2sSeq,
            msg as { seq: number; ct: string },
          );
          activePeer.c2sSeq += 1;
          activePeer.lastSeenMs = Date.now();
          const env = parseFirefoxEnvelope(plain);
          if (!env || env.connection !== activePeer.connectionId) {
            ws.close();
            return;
          }
          if (env.kind === "ping") {
            this.sendEnvelope(activePeer.pairingId, { kind: "pong", id: env.id, body: {} });
            return;
          }
          if (env.kind === "reply") {
            const pending = this.#pendingReplies.get(env.id);
            if (pending && pending.connectionId === activePeer.connectionId) {
              clearTimeout(pending.timer);
              this.#pendingReplies.delete(env.id);
              pending.resolve(env);
              return;
            }
          }
          this.#events.onEnvelope(activePeer.pairingId, activePeer.connectionId, env);
        }
      } catch {
        ws.close();
      }
    });

    ws.on("close", () => {
      clearTimeout(handshakeTimer);
      releasePreAuth();
      if (activePeer && this.#peers.get(activePeer.pairingId)?.connectionId === activePeer.connectionId) {
        this.#peers.delete(activePeer.pairingId);
        for (const [id, pending] of this.#pendingReplies.entries()) {
          if (pending.connectionId === activePeer.connectionId) {
            clearTimeout(pending.timer);
            pending.reject(new Error("disconnected"));
            this.#pendingReplies.delete(id);
          }
        }
        this.#events.onPeerDisconnected(activePeer.pairingId, activePeer.connectionId);
        this.#events.onChange();
      }
    });
  }
}
