import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { RemoteBind, RemoteState, RemoteTlsMode } from "@omp-ui/core/types";
import {
  ensureSelfSignedTlsCert,
  mintRemoteToken,
  startRemoteServer,
  type FleetPeerAuth,
  type RemoteHost,
  type WebhookIntake,
  type McpIntake,
  type RemoteServerHandle,
  type NativeShareAuth,
} from "@omp-ui/server";
import { MdnsAdvertiser } from "./fleet-discovery";

// Main-process lifecycle for the embedded remote-access server (issue #37), mirroring
// app-update.ts/omp-update.ts: packages/server owns the transport, this class owns the state
// machine the settings page renders and the reconciliation against persisted settings. It is the
// only place that knows the server is embedded rather than standalone.
//
// Deliberately session-blind: it holds no reference to `live`, `spawning`, or `killAll`, so
// flipping a remote setting can never disturb a running session.

export interface RemoteSettings {
  enabled: boolean;
  bind: RemoteBind;
  port: number;
  token: string;
  /** Salted scrypt hash (hex) of the sign-in password; "" = password auth off. */
  passwordHash: string;
  /** Hex salt for passwordHash; "" = password auth off. */
  passwordSalt: string;
  /** TLS listener mode; defaults to "off" when omitted. */
  tlsMode?: RemoteTlsMode;
  /** Whether mDNS LAN advertisement is enabled when bound to LAN; defaults to false. */
  advertiseLan?: boolean;
  /** Optional HTTPS/HTTP base URL for Multiplayer invite links; "" = unset. */
  publicOrigin?: string;
}

import type { NativeShareGuestAuth } from "@omp-ui/core/native-share";
import type { AgentPeerHandler } from "@omp-ui/server/agent-peer";
import type { AgentIntake } from "@omp-ui/server/agent-intake";
export interface RemoteServerManagerDeps {
  host: RemoteHost;
  /** Directory holding the built browser bundle; "" in tests, which serves the WS transport only. */
  webRoot: string;
  getSettings: () => RemoteSettings;
  setToken: (token: string) => void;
  send: (state: RemoteState) => void;
  /** Directory storing `tls-cert.pem` and `tls-key.pem` for self-signed/custom TLS modes. */
  tlsDir?: string;
  /** This host's instance ID; its 8-char prefix is surfaced via `/healthz?discover=1` and mDNS TXT. */
  instanceId?: () => string;
  /** Human-readable host label for mDNS announcements; defaults to os.hostname(). */
  label?: () => string;
  /** Webhook intake (issue #997); it reads its own switch per request, so toggling never restarts the server. */
  webhooks?: WebhookIntake;
  /** MCP endpoint intake (issue #996); it reads its own switch per request, so toggling never restarts the server. */
  mcp?: McpIntake;
  /** The app version the MCP endpoint reports. */
  version?: string;
  /** Per-peer Fleet authentication and one-time pairing invite redemption. */
  fleetPeers?: FleetPeerAuth;
  agentPeer?: AgentPeerHandler;
  agentIntake?: () => AgentIntake | undefined;
  nativeShare?: NativeShareAuth;
}

function effectiveTlsMode(s: RemoteSettings): RemoteTlsMode {
  return s.tlsMode ?? "off";
}

function effectiveAdvertiseLan(s: RemoteSettings): boolean {
  return s.advertiseLan ?? false;
}

function effectivePublicOrigin(s: RemoteSettings): string | null {
  const trimmed = (s.publicOrigin ?? "").trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** True when both tuples name the same listener. */
function sameTarget(a: RemoteSettings, b: RemoteSettings): boolean {
  return (
    a.enabled === b.enabled &&
    a.bind === b.bind &&
    a.port === b.port &&
    a.token === b.token &&
    a.passwordHash === b.passwordHash &&
    a.passwordSalt === b.passwordSalt &&
    effectiveTlsMode(a) === effectiveTlsMode(b) &&
    effectiveAdvertiseLan(a) === effectiveAdvertiseLan(b)
  );
}

export class RemoteServerManager {
  #state: RemoteState;
  #handle: RemoteServerHandle | null = null;
  readonly #advertiser = new MdnsAdvertiser();
  /** The tuple `#handle` was started for; null whenever no server runs. */
  #running: RemoteSettings | null = null;
  /**
   * Serializes reconciliation. Two rapid settings changes must not race two listeners onto one
   * port, so every apply/restart/stop queues behind the previous one.
   */
  #chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: RemoteServerManagerDeps) {
    const s = deps.getSettings();
    this.#state = {
      status: "stopped",
      enabled: s.enabled,
      bind: s.bind,
      port: s.port,
      tlsMode: effectiveTlsMode(s),
      tlsFingerprint: null,
      advertiseLan: effectiveAdvertiseLan(s),
      publicOrigin: effectivePublicOrigin(s),
      token: s.token,
      hasPassword: s.passwordHash !== "",
      urls: [],
      tokenUrls: [],
      webBundleMissing: false,
      error: null,
    };
  }
  get state(): RemoteState {
    return this.#state;
  }

  /** Every publish is a full RemoteState push — never a partial patch. */
  #publish(next: RemoteState): void {
    this.#state = next;
    this.deps.send(next);
  }

  /** Reconciles the running server against persisted settings. No-op when nothing changed. */
  apply(): Promise<void> {
    return this.#queue(false);
  }

  /** Publishes an updated Public share URL without restarting the listener or dropping sockets. */
  refreshPublicOrigin(): void {
    const next = effectivePublicOrigin(this.deps.getSettings());
    if (this.#state.publicOrigin === next) return;
    this.#publish({ ...this.#state, publicOrigin: next });
  }

  /** Stops and restarts even when settings are unchanged (token regeneration). */
  restart(): Promise<void> {
    return this.#queue(true);
  }

  stop(): Promise<void> {
    return this.#enqueue(async () => {
      await this.#closeRunning();
      const s = this.deps.getSettings();
      this.#publish({
        status: "stopped",
        enabled: s.enabled,
        bind: s.bind,
        port: s.port,
        tlsMode: effectiveTlsMode(s),
        tlsFingerprint: null,
        advertiseLan: effectiveAdvertiseLan(s),
        publicOrigin: effectivePublicOrigin(s),
        token: s.token,
        hasPassword: s.passwordHash !== "",
        urls: [],
        tokenUrls: [],
        webBundleMissing: false,
        error: null,
      });
    });
  }
  /** Immediately closes every remote WebSocket authenticated by `peerId`. */
  disconnectPeer(peerId: string): void {
    this.#handle?.disconnectPeer(peerId);
  }
  /** Immediately closes every WebSocket belonging to one guest (4001 unless `reason === "going-away"`). */
  disconnectGuest(guestId: string, reason?: string): void {
    this.#handle?.disconnectGuest(guestId, reason);
  }
  /** Immediately closes every WebSocket belonging to one share (4001 unless `reason === "going-away"`). */
  disconnectShare(shareId: string, reason?: string): void {
    this.#handle?.disconnectShare(shareId, reason);
  }
  /** Immediately closes every guest WebSocket (4001 unless `reason === "going-away"`). */
  disconnectAllGuests(reason?: string): void {
    this.#handle?.disconnectAllGuests(reason);
  }
  disconnectMember(personId: string, reason?: string): void {
    this.#handle?.disconnectMember(personId, reason);
  }
  refreshMemberAuth(
    personId: string,
    resolveForDevice: (deviceId: string) => NativeShareGuestAuth | null,
  ): void {
    this.#handle?.refreshMemberAuth(personId, resolveForDevice);
  }
  /** Updates live WS auth context for `guestId` and pushes a newly projected state frame. */
  refreshGuestRole(guestId: string, role: "viewer" | "participant"): void {
    this.#handle?.refreshGuestRole(guestId, role);
  }
  /** Clears `shareId` on live WS auth contexts for `guestId` and pushes updated state. */
  detachGuestLink(guestId: string): void {
    this.#handle?.detachGuestLink(guestId);
  }
  /** Sends one unicast event frame to all active sockets belonging to `guestId`. */
  sendToGuest(guestId: string, channel: string, args: unknown[]): void {
    this.#handle?.sendToGuest(guestId, channel, args);
  }

  #queue(force: boolean): Promise<void> {
    return this.#enqueue(() => this.#reconcile(force));
  }

  #enqueue(work: () => Promise<void>): Promise<void> {
    // A rejection inside `work` must not poison the chain for the next caller, so the chain
    // itself swallows while the returned promise still reports.
    const run = this.#chain.then(work);
    this.#chain = run.catch(() => {});
    return run;
  }

  async #closeRunning(): Promise<void> {
    this.#advertiser.stop();
    const handle = this.#handle;
    this.#handle = null;
    this.#running = null;
    if (handle) {
      // Close guest sockets with 1001 going-away on server stop/restart so
      // persisted shares survive host restarts and Remote access toggles.
      handle.disconnectAllGuests("going-away");
      await handle.close();
    }
  }

  #loadTls(mode: RemoteTlsMode): { cert: string; key: string } | null {
    if (mode === "off") return null;
    const tlsDir = this.deps.tlsDir;
    if (tlsDir === undefined) {
      throw new Error(`TLS mode "${mode}" requires a configured tlsDir`);
    }
    if (mode === "self-signed") {
      const generated = ensureSelfSignedTlsCert(tlsDir);
      return { cert: generated.certPem, key: generated.keyPem };
    }
    const certPath = path.join(tlsDir, "tls-cert.pem");
    const keyPath = path.join(tlsDir, "tls-key.pem");
    if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
      throw new Error(`custom TLS files not found in ${tlsDir} (expected tls-cert.pem and tls-key.pem)`);
    }
    return {
      cert: fs.readFileSync(certPath, "utf8"),
      key: fs.readFileSync(keyPath, "utf8"),
    };
  }

  async #reconcile(force: boolean): Promise<void> {
    // A token is minted lazily but eagerly enough that the settings page always has one to show.
    if (this.deps.getSettings().token === "") this.deps.setToken(mintRemoteToken());
    const desired = this.deps.getSettings();
    const tlsMode = effectiveTlsMode(desired);
    const advertiseLan = effectiveAdvertiseLan(desired);
    const publicOrigin = effectivePublicOrigin(desired);

    if (!force && this.#running !== null && sameTarget(this.#running, desired)) {
      if (this.#state.publicOrigin !== publicOrigin) {
        this.#publish({ ...this.#state, publicOrigin });
      }
      return;
    }

    await this.#closeRunning();

    if (!desired.enabled) {
      this.#publish({
        status: "stopped",
        enabled: desired.enabled,
        bind: desired.bind,
        port: desired.port,
        tlsMode,
        tlsFingerprint: null,
        advertiseLan,
        publicOrigin,
        token: desired.token,
        hasPassword: desired.passwordHash !== "",
        urls: [],
        tokenUrls: [],
        webBundleMissing: false,
        error: null,
      });
      return;
    }

    this.#publish({
      status: "starting",
      enabled: desired.enabled,
      bind: desired.bind,
      port: desired.port,
      tlsMode,
      tlsFingerprint: null,
      advertiseLan,
      publicOrigin,
      token: desired.token,
      hasPassword: desired.passwordHash !== "",
      urls: [],
      tokenUrls: [],
      webBundleMissing: false,
      error: null,
    });
    try {
      // Both must be non-empty: a hash without its salt is a partial/corrupt write, and the
      // safe fallback is token-only mode rather than a crash.
      const password =
        desired.passwordHash !== "" && desired.passwordSalt !== ""
          ? { salt: desired.passwordSalt, hash: desired.passwordHash }
          : null;
      const tls = this.#loadTls(tlsMode);
      const instanceId = this.deps.instanceId?.();
      const handle = await startRemoteServer({
        host: this.deps.host,
        token: desired.token,
        bind: desired.bind,
        port: desired.port,
        webRoot: this.deps.webRoot,
        password,
        webhooks: this.deps.webhooks ?? null,
        mcp: this.deps.mcp ?? null,
        version: this.deps.version,
        fleetPeers: this.deps.fleetPeers ?? null,
        agentPeer: this.deps.agentPeer,
        agentIntake: this.deps.agentIntake,
        nativeShare: this.deps.nativeShare ?? null,
        publicOrigin: () => this.#state.publicOrigin ?? null,
        tls,
        instanceId,
      });
      this.#handle = handle;
      this.#running = desired;
      if (desired.bind === "lan" && advertiseLan) {
        this.#advertiser.start({
          instanceId: instanceId ?? "",
          label: this.deps.label?.() || os.hostname(),
          port: handle.port,
          tls: handle.tlsFingerprint !== null,
          tlsFingerprint: handle.tlsFingerprint,
          lite: false,
        });
      } else {
        this.#advertiser.stop();
      }
      this.#publish({
        status: "listening",
        enabled: desired.enabled,
        bind: desired.bind,
        port: desired.port,
        tlsMode,
        tlsFingerprint: handle.tlsFingerprint,
        advertiseLan,
        publicOrigin,
        token: desired.token,
        hasPassword: desired.passwordHash !== "",
        // Primary URLs are bare once a password exists; the token fallback then
        // stops being advertised at all (security review, finding 1,
        // incremental): the manifest already omits the token in password mode,
        // so the fallback URLs should too. Built field by field — never spread
        // desired — so passwordHash and passwordSalt can never ride a
        // remote:state push to a client.
        urls: desired.passwordHash !== "" ? handle.urls : handle.tokenUrls,
        tokenUrls: desired.passwordHash !== "" ? [] : handle.tokenUrls,
        webBundleMissing: handle.webBundleMissing,
        error: null,
      });
    } catch (err) {
      this.#advertiser.stop();
      // No server is left running on this path — #closeRunning already ran and the failed
      // startRemoteServer never handed one back.
      this.#publish({
        status: "error",
        enabled: desired.enabled,
        bind: desired.bind,
        port: desired.port,
        tlsMode,
        tlsFingerprint: null,
        advertiseLan,
        publicOrigin,
        token: desired.token,
        hasPassword: desired.passwordHash !== "",
        urls: [],
        tokenUrls: [],
        webBundleMissing: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
