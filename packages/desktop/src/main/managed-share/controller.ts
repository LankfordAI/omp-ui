import type { KeyCipher } from "@omp-ui/core";
import {
  installManagedCloudflared,
  probeCloudflaredVersion,
} from "@omp-ui/core/cloudflared-install";
import {
  INITIAL_MANAGED_SHARE_STATE,
  scrubManagedShareLogLine,
  type ManagedShareCloudflaredDisconnectInput,
  type ManagedShareCloudflaredLoginInput,
  type ManagedShareCloudflaredNamedConfigureInput,
  type ManagedShareCloudflaredView,
  type ManagedShareDnsWait,
  type ManagedShareProviderKind,
  type ManagedShareRelayConfigureInput,
  type ManagedShareStartInput,
  type ManagedShareState,
} from "@omp-ui/core/managed-share";
import { resolveCloudflaredBinary } from "@omp-ui/core";
import type { NativeShareGuestAuth, NativeShareRole } from "@omp-ui/core/native-share";
import {
  startGuestShareServer,
  type GuestShareProbeChallenge,
  type GuestShareServerHandle,
  type NativeShareAuth,
  type RemoteHost,
} from "@omp-ui/server";
import {
  CloudflaredNamedError,
  deleteCloudflaredTunnel,
  runCloudflaredLogin,
} from "./cloudflared-named-cli";
import { CloudflaredNamedManagedShareProvider } from "./cloudflared-named-provider";
import { CloudflaredManagedShareProvider } from "./cloudflared-provider";
import { ensureCloudflaredBinary } from "./cloudflared-shared";
import type { ManagedShareProvider } from "./provider";
import { RelayManagedShareProvider } from "./relay-provider";
import { ManagedShareStore } from "./store";
import {
  CLOUDFLARED_DNS_RECOVERY_HINT,
  CLOUDFLARED_DNS_WAIT_BUDGET_MS,
  checkManagedShareLiveness,
  mintGuestShareProbeChallenge,
  verifyManagedSharePublicOrigin,
  waitForTryCloudflareDns,
  type ProbeVerifyResult,
} from "./verifier";

export interface ManagedShareControllerDeps {
  dataDir: string;
  cipher: KeyCipher;
  host: RemoteHost;
  webRoot: string;
  nativeShare: NativeShareAuth;
  onStateChanged: (state: ManagedShareState) => void;
  onGuestPortChanged?: (port: number | null) => void;
  log?: (line: string) => void;
  /** Optional custom CA (tests only). */
  ca?: string | Buffer | Array<string | Buffer>;
  /** Optional provider factory override (tests only). */
  createProvider?: (
    kind: ManagedShareProviderKind,
    input: ManagedShareStartInput,
  ) => ManagedShareProvider;
  /** Optional verifier override (tests only). */
  verifyOrigin?: (
    publicOrigin: string,
    challenge: GuestShareProbeChallenge,
  ) => Promise<ProbeVerifyResult>;
  /** Optional liveness check interval in ms (default 30s; 0 disables in tests). */
  livenessIntervalMs?: number;
  /** Optional DNS publication wait budget for cloudflared in ms (default 30 minutes). */
  cloudflaredDnsWaitBudgetMs?: number;
  /** Optional authoritative DNS pre-flight override (tests only). */
  waitForCloudflaredDns?: typeof waitForTryCloudflareDns;
  /** Opens a URL in the user's system browser (used on Linux during cloudflared login). */
  openExternal?: (url: string) => Promise<void>;
  /** Optional test seams for Named Tunnel CLI operations. */
  runCloudflaredLoginImpl?: typeof runCloudflaredLogin;
  deleteCloudflaredTunnelImpl?: typeof deleteCloudflaredTunnel;
  resolveCloudflaredBinaryImpl?: typeof resolveCloudflaredBinary;
  installCloudflaredBinaryImpl?: typeof installManagedCloudflared;
}

/**
 * Serialized state machine owning the isolated guest-only loopback ingress,
 * active managed HTTPS provider (self-hosted relay or Cloudflare Quick Tunnel),
 * 3-step public readiness probe, and periodic liveness monitor (#1935).
 */
export class ManagedShareController {
  private readonly deps: ManagedShareControllerDeps;
  private readonly store: ManagedShareStore;
  private state: ManagedShareState;
  private chain: Promise<void> = Promise.resolve();
  private runGeneration = 0;
  private loginGeneration = 0;
  private loginAbort: AbortController | null = null;
  private guestServer: GuestShareServerHandle | null = null;
  private provider: ManagedShareProvider | null = null;
  private activeProbe: GuestShareProbeChallenge | null = null;
  private consumedProbeTokens = new Set<string>();
  private verifyAbort: AbortController | null = null;
  private livenessTimer: NodeJS.Timeout | null = null;
  private consecutiveLivenessFailures = 0;

  constructor(deps: ManagedShareControllerDeps) {
    this.deps = deps;
    this.store = new ManagedShareStore(deps.dataDir, deps.cipher);
    this.state = {
      ...INITIAL_MANAGED_SHARE_STATE,
      selectedProvider: this.store.getSelectedProvider(),
      relayConfig: this.store.getRelayConfigView(),
      cloudflared: this.probeCloudflaredSync(),
      cloudflaredNamedConfig: this.store.getCloudflaredNamedConfigView(),
      cloudflaredLogin: { ...INITIAL_MANAGED_SHARE_STATE.cloudflaredLogin },
    };
  }

  getState(): ManagedShareState {
    return {
      ...this.state,
      relayConfig: this.store.getRelayConfigView(),
      cloudflaredNamedConfig: this.store.getCloudflaredNamedConfigView(),
      cloudflaredLogin: { ...this.state.cloudflaredLogin },
      verification: this.state.verification ? { ...this.state.verification } : null,
      cloudflared: { ...this.state.cloudflared },
    };
  }

  private emit(): void {
    this.deps.onStateChanged(this.getState());
  }

  private log(line: string): void {
    this.deps.log?.(`[managed-share] ${scrubManagedShareLogLine(line)}`);
  }

  /** Replaces the object, so states already emitted never change. */
  private updateDnsWait(patch: Partial<ManagedShareDnsWait>): void {
    const startup = this.state.cloudflaredStartup;
    if (!startup?.dns) return;
    this.state.cloudflaredStartup = { ...startup, dns: { ...startup.dns, ...patch } };
    this.emit();
  }

  private probeCloudflaredSync(): ManagedShareCloudflaredView {
    const resolved = (this.deps.resolveCloudflaredBinaryImpl ?? resolveCloudflaredBinary)();
    return {
      installed: resolved !== null,
      source: resolved?.source ?? null,
      version: null,
      binaryPath: resolved?.path ?? null,
      downloadProgress: null,
    };
  }

  async checkCloudflared(): Promise<ManagedShareCloudflaredView> {
    const resolved = (this.deps.resolveCloudflaredBinaryImpl ?? resolveCloudflaredBinary)();
    const version = resolved ? await probeCloudflaredVersion(resolved.path) : null;
    const view: ManagedShareCloudflaredView = {
      installed: resolved !== null,
      source: resolved?.source ?? null,
      version,
      binaryPath: resolved?.path ?? null,
      downloadProgress: this.state.cloudflared.downloadProgress,
    };
    this.state.cloudflared = view;
    this.emit();
    return { ...view };
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  configureRelay(input: ManagedShareRelayConfigureInput): Promise<ManagedShareState> {
    return this.enqueue(async () => {
      const view = this.store.configureRelay(input);
      this.state.relayConfig = view;
      this.emit();
      return this.getState();
    });
  }

  configureCloudflaredNamed(
    input: ManagedShareCloudflaredNamedConfigureInput,
  ): Promise<ManagedShareState> {
    return this.enqueue(async () => {
      const view = this.store.configureCloudflaredNamed(input);
      this.state.cloudflaredNamedConfig = view;
      this.emit();
      return this.getState();
    });
  }

  private cancelCloudflaredLoginInternal(): void {
    this.loginGeneration += 1;
    const abort = this.loginAbort;
    this.loginAbort = null;
    abort?.abort();
    if (
      this.state.cloudflaredLogin.status !== "idle" ||
      this.state.cloudflaredLogin.loginUrl !== null
    ) {
      this.state.cloudflaredLogin = {
        status: "idle",
        loginUrl: null,
        startedAtMs: null,
        error: null,
      };
    }
  }

  async cancelCloudflaredLogin(): Promise<ManagedShareState> {
    this.cancelCloudflaredLoginInternal();
    this.emit();
    return this.getState();
  }

  async startCloudflaredLogin(
    input: ManagedShareCloudflaredLoginInput = {},
  ): Promise<ManagedShareState> {
    this.cancelCloudflaredLoginInternal();
    if (this.state.status !== "stopped") {
      this.state.cloudflaredLogin = {
        status: "idle",
        loginUrl: null,
        startedAtMs: null,
        error: "Stop active public HTTPS before signing in with Cloudflare.",
      };
      this.emit();
      return this.getState();
    }

    const gen = this.loginGeneration;
    const abort = new AbortController();
    this.loginAbort = abort;

    try {
      // Wait for any short queued configure/stop/disconnect operation before mutating login state.
      await this.chain;
      if (gen !== this.loginGeneration || abort.signal.aborted) {
        return this.getState();
      }
      if (this.state.status !== "stopped") {
        this.state.cloudflaredLogin = {
          status: "idle",
          loginUrl: null,
          startedAtMs: null,
          error: "Stop active public HTTPS before signing in with Cloudflare.",
        };
        this.emit();
        return this.getState();
      }

      const resolveFn = this.deps.resolveCloudflaredBinaryImpl ?? resolveCloudflaredBinary;
      const existing = resolveFn();
      if (!existing && input.allowBinaryDownload) {
        this.state.cloudflaredLogin = {
          status: "downloading",
          loginUrl: null,
          startedAtMs: Date.now(),
          error: null,
        };
        this.emit();
      }

      const resolved = await ensureCloudflaredBinary({
        allowBinaryDownload: input.allowBinaryDownload,
        signal: abort.signal,
        onDownloadProgress: (progress) => {
          if (gen !== this.loginGeneration) return;
          this.state.cloudflared = { ...this.state.cloudflared, downloadProgress: progress };
          this.emit();
        },
        onBinaryInstalled: () => {
          if (gen !== this.loginGeneration) return;
          this.state.cloudflared = this.probeCloudflaredSync();
          this.emit();
        },
        resolveBinary: resolveFn,
        installBinary: this.deps.installCloudflaredBinaryImpl,
      });

      if (gen !== this.loginGeneration || abort.signal.aborted) {
        return this.getState();
      }

      this.state.cloudflaredLogin = {
        status: "awaiting-browser",
        loginUrl: null,
        startedAtMs: Date.now(),
        error: null,
      };
      this.emit();

      const loginFn = this.deps.runCloudflaredLoginImpl ?? runCloudflaredLogin;
      const result = await loginFn({
        binaryPath: resolved.path,
        signal: abort.signal,
        onLoginUrl: (url) => {
          if (gen !== this.loginGeneration) return;
          this.state.cloudflaredLogin = {
            ...this.state.cloudflaredLogin,
            loginUrl: url,
          };
          this.emit();
        },
        openExternal: this.deps.openExternal,
      });

      return await this.enqueue(async () => {
        if (gen !== this.loginGeneration || abort.signal.aborted) {
          return this.getState();
        }
        const prevCfg = this.store.getCloudflaredNamedConfigView();
        const accountChanged =
          (prevCfg.accountId !== null && prevCfg.accountId !== result.accountId) ||
          (prevCfg.zoneId !== null && prevCfg.zoneId !== result.zoneId);
        if (accountChanged && prevCfg.tunnelId) {
          const prevCert = this.store.readCloudflaredOriginCert();
          if (prevCert.certPem && prevCert.readable) {
            const deleteFn = this.deps.deleteCloudflaredTunnelImpl ?? deleteCloudflaredTunnel;
            try {
              await deleteFn({
                binaryPath: resolved.path,
                certPem: prevCert.certPem,
                tunnelId: prevCfg.tunnelId,
              });
            } catch (err) {
              this.log(
                `best-effort remote tunnel delete on account switch failed: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
        this.store.saveCloudflaredOriginCert(
          result.certPem,
          {
            accountId: result.accountId,
            zoneId: result.zoneId,
            zoneHint: result.zoneHint,
          },
          input.sessionOnlySecrets === true,
        );
        this.state.cloudflaredNamedConfig = this.store.getCloudflaredNamedConfigView();
        this.state.cloudflaredLogin = {
          status: "idle",
          loginUrl: null,
          startedAtMs: null,
          error: null,
        };
        this.emit();
        return this.getState();
      });
    } catch (err) {
      if (gen !== this.loginGeneration || abort.signal.aborted) {
        return this.getState();
      }
      const msg = scrubManagedShareLogLine(err instanceof Error ? err.message : String(err));
      this.log(`cloudflared login failed: ${msg}`);
      this.state.cloudflaredLogin = {
        status: "idle",
        loginUrl: null,
        startedAtMs: null,
        error: msg,
      };
      this.emit();
      return this.getState();
    } finally {
      if (this.loginAbort === abort) {
        this.loginAbort = null;
      }
    }
  }

  disconnectCloudflared(
    input: ManagedShareCloudflaredDisconnectInput,
  ): Promise<ManagedShareState> {
    this.cancelCloudflaredLoginInternal();
    return this.enqueue(async () => {
      if (this.state.activeProvider === "cloudflared-named") {
        await this.stopInternal();
        this.state = {
          ...this.state,
          status: "stopped",
          activeProvider: null,
          publicOrigin: null,
          connectedGuests: 0,
          verification: null,
          cloudflaredStartup: null,
          phaseDetail: null,
          error: null,
          recoveryHint: null,
          startedAtMs: null,
          lastVerifiedAtMs: null,
        };
      }

      const cfg = this.store.getCloudflaredNamedConfigView();
      const { certPem, readable } = this.store.readCloudflaredOriginCert();
      const resolved = (this.deps.resolveCloudflaredBinaryImpl ?? resolveCloudflaredBinary)();
      if (cfg.tunnelId && certPem && readable && resolved) {
        const deleteFn = this.deps.deleteCloudflaredTunnelImpl ?? deleteCloudflaredTunnel;
        try {
          await deleteFn({
            binaryPath: resolved.path,
            certPem,
            tunnelId: cfg.tunnelId,
          });
        } catch (err) {
          this.log(
            `best-effort remote tunnel delete failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (input.scope === "account") {
        this.store.clearCloudflaredAccount();
      } else {
        this.store.clearCloudflaredTunnel();
      }
      this.state.cloudflaredNamedConfig = this.store.getCloudflaredNamedConfigView();
      this.emit();
      return this.getState();
    });
  }

  start(input: ManagedShareStartInput): Promise<ManagedShareState> {
    this.cancelCloudflaredLoginInternal();
    return this.enqueue(async () => {
      if (input.disclosureAccepted !== true) {
        throw new Error("Disclosure must be explicitly accepted before enabling public HTTPS");
      }

      // Stop any existing session cleanly before starting a new one.
      await this.stopInternal();

      this.store.setSelectedProvider(input.provider);
      this.state = {
        ...this.state,
        status: "connecting",
        selectedProvider: input.provider,
        activeProvider: input.provider,
        publicOrigin: null,
        connectedGuests: 0,
        verification: {
          guestPage: "pending",
          redeemPath: "pending",
          liveSocket: "pending",
        },
        cloudflaredStartup:
          input.provider === "cloudflared" || input.provider === "cloudflared-named"
            ? { tunnel: "starting", edgeLocation: null, dns: null }
            : null,
        phaseDetail: "Starting isolated guest ingress…",
        error: null,
        recoveryHint: null,
        startedAtMs: Date.now(),
        lastVerifiedAtMs: null,
        relayConfig: this.store.getRelayConfigView(),
      };
      this.emit();

      const gen = this.runGeneration;
      const startupInterruption: { value: { reason: string; recoveryHint: string } | null } = {
        value: null,
      };
      try {
        // 1. Start isolated loopback-only guest ingress
        const guestServer = await startGuestShareServer({
          host: this.deps.host,
          webRoot: this.deps.webRoot,
          nativeShare: this.deps.nativeShare,
          publicOrigin: () => this.state.publicOrigin,
          activeProbe: () => this.activeProbe,
          consumeProbeWsToken: (token) => {
            if (!this.activeProbe) return null;
            if (Date.now() >= this.activeProbe.expiresAtMs) return null;
            if (this.consumedProbeTokens.has(token)) return null;
            if (token !== this.activeProbe.wsProbeToken) return null;
            this.consumedProbeTokens.add(token);
            return this.activeProbe.probeId;
          },
          onGuestCountChanged: (count) => {
            if (this.state.connectedGuests !== count) {
              this.state.connectedGuests = count;
              this.emit();
            }
          },
        });
        this.guestServer = guestServer;
        this.deps.onGuestPortChanged?.(guestServer.port);
        if (gen !== this.runGeneration) {
          await this.stopInternal();
          return this.getState();
        }

        // 2. Construct provider
        const provider = this.buildProvider(input);
        this.provider = provider;

        // 3. Start provider tunnel
        const { publicOrigin } = await provider.start(guestServer.port, {
          onPhase: (detail) => {
            if (gen !== this.runGeneration) return;
            this.state.phaseDetail = detail;
            this.emit();
          },
          onReady: (origin) => {
            if (gen !== this.runGeneration) return;
            this.state.publicOrigin = origin;
            this.emit();
          },
          onInterrupted: (reason, recoveryHint) => {
            if (gen !== this.runGeneration) return;
            this.stopLivenessMonitor();
            if (this.state.status === "stopped") return;
            if (this.state.status === "connecting" && this.state.lastVerifiedAtMs === null) {
              startupInterruption.value = { reason, recoveryHint };
              this.verifyAbort?.abort();
              return;
            }
            this.verifyAbort?.abort();
            this.state.status = "interrupted";
            this.state.error = reason;
            this.state.recoveryHint = recoveryHint;
            this.state.phaseDetail = null;
            this.emit();
          },
          onReconnected: (origin) => {
            void this.enqueue(() => this.handleProviderReconnected(origin, gen));
          },
        });

        if (gen !== this.runGeneration) {
          await this.stopInternal();
          return this.getState();
        }

        this.log(`tunnel ready provider=${input.provider} origin=${publicOrigin}`);
        this.state.publicOrigin = publicOrigin;
        this.emit();

        // 4. Run 3-step public HTTPS/WSS readiness probe
        const probeResult = await this.runPublicVerification(publicOrigin, gen, input.provider);
        if (gen !== this.runGeneration) {
          await this.stopInternal();
          return this.getState();
        }
        if (startupInterruption.value !== null) {
          this.log(`failed: ${startupInterruption.value.reason}`);
          await this.stopInternal();
          this.state = {
            ...this.state,
            status: "stopped",
            activeProvider: null,
            publicOrigin: null,
            connectedGuests: 0,
            verification: probeResult.verification,
            cloudflaredStartup: null,
            phaseDetail: null,
            error: startupInterruption.value.reason,
            recoveryHint: startupInterruption.value.recoveryHint,
          };
          this.emit();
          return this.getState();
        }
        if (!probeResult.ok) {
          this.log(`failed: ${probeResult.error}`);
          await this.stopInternal();
          this.state = {
            ...this.state,
            status: "stopped",
            activeProvider: null,
            publicOrigin: null,
            connectedGuests: 0,
            verification: probeResult.verification,
            cloudflaredStartup: null,
            phaseDetail: null,
            error: probeResult.error,
            recoveryHint: probeResult.recoveryHint,
          };
          this.emit();
          return this.getState();
        }

        this.log(`reachable origin=${publicOrigin}`);
        this.state.status = "reachable";
        this.state.verification = probeResult.verification;
        this.state.cloudflaredStartup = null;
        this.state.phaseDetail = null;
        this.state.error = null;
        this.state.recoveryHint = null;
        this.state.lastVerifiedAtMs = Date.now();
        this.emit();
        this.startLivenessMonitor();
        return this.getState();
      } catch (err) {
        if (gen !== this.runGeneration || this.state.status === "stopped") {
          await this.stopInternal();
          return this.getState();
        }
        const msg = scrubManagedShareLogLine(err instanceof Error ? err.message : String(err));
        this.log(`failed: ${msg}`);
        await this.stopInternal();
        this.state = {
          ...this.state,
          status: "stopped",
          activeProvider: null,
          publicOrigin: null,
          connectedGuests: 0,
          cloudflaredStartup: null,
          phaseDetail: null,
          error: msg,
          recoveryHint:
            err instanceof CloudflaredNamedError
              ? err.recoveryHint
              : input.provider === "relay"
                ? "Verify your relay URL, host token, and that the relay server is running."
                : input.provider === "cloudflared-named"
                  ? "Check your internet connection, Cloudflare sign-in, and custom hostname, then try again."
                  : /\b429\b|rate[- ]?limit/i.test(msg)
                    ? "Cloudflare Quick Tunnel provisioning is temporarily rate-limited. Wait a few minutes before retrying, or switch to Self-hosted relay."
                    : "Check your internet connection or try installing cloudflared manually.",
        };
        this.emit();
        return this.getState();
      }
    });
  }

  stop(): Promise<ManagedShareState> {
    // Immediately invalidate any in-flight start/download/verification so stop()
    // cancels them instead of waiting behind a download or 30s probe on this.chain.
    this.cancelCloudflaredLoginInternal();
    this.runGeneration += 1;
    this.verifyAbort?.abort();
    void this.provider?.stop().catch(() => {});
    return this.enqueue(async () => {
      await this.stopInternal();
      this.state = {
        ...this.state,
        status: "stopped",
        activeProvider: null,
        publicOrigin: null,
        connectedGuests: 0,
        verification: null,
        cloudflaredStartup: null,
        phaseDetail: null,
        error: null,
        recoveryHint: null,
        startedAtMs: null,
        lastVerifiedAtMs: null,
      };
      this.emit();
      return this.getState();
    });
  }

  private async stopInternal(): Promise<void> {
    this.runGeneration += 1;
    this.stopLivenessMonitor();
    this.verifyAbort?.abort();
    this.verifyAbort = null;
    this.activeProbe = null;
    this.consumedProbeTokens.clear();

    const provider = this.provider;
    this.provider = null;
    if (provider) {
      await provider.stop().catch(() => {});
    }

    const guestServer = this.guestServer;
    this.guestServer = null;
    if (guestServer) {
      guestServer.disconnectAllGuests("managed-disabled");
      await guestServer.close().catch(() => {});
      this.deps.onGuestPortChanged?.(null);
    }
  }

  private buildProvider(input: ManagedShareStartInput): ManagedShareProvider {
    if (this.deps.createProvider) {
      return this.deps.createProvider(input.provider, input);
    }
    if (input.provider === "relay") {
      const cfg = this.store.getRelayConfigView();
      const { token, readable } = this.store.readRelayToken();
      if (!cfg.url) {
        throw new Error("Configure a self-hosted relay HTTPS URL before enabling public HTTPS");
      }
      if (!token) {
        throw new Error(
          readable
            ? "Configure a relay host token before enabling public HTTPS"
            : "Saved relay token could not be decrypted. Re-enter your relay token.",
        );
      }
      return new RelayManagedShareProvider({
        url: cfg.url,
        routingMode: cfg.routingMode,
        subdomain: cfg.subdomain,
        token,
        ca: this.deps.ca,
      });
    }
    if (input.provider === "cloudflared-named") {
      const cfg = this.store.getCloudflaredNamedConfigView();
      if (!cfg.hostname) {
        throw new CloudflaredNamedError(
          "route_failed",
          "Configure a custom hostname before enabling Cloudflare Named Tunnel.",
          "Enter a hostname on your Cloudflare domain (for example, share.example.com) and try again.",
        );
      }
      const { certPem, readable: certReadable } = this.store.readCloudflaredOriginCert();
      const { credsJson, readable: credsReadable } = this.store.readCloudflaredTunnelCreds();
      const hasReadyTunnel =
        cfg.tunnelId !== null &&
        credsJson !== null &&
        credsReadable &&
        cfg.routedHostname === cfg.hostname;

      if (!hasReadyTunnel) {
        if (cfg.hasOriginCert && !certReadable) {
          throw new CloudflaredNamedError(
            "auth_invalid",
            "Saved Cloudflare origin certificate could not be decrypted.",
            "Your OS credential store changed or was reset. Click Sign out and sign in with Cloudflare again.",
          );
        }
        if (!certPem) {
          throw new CloudflaredNamedError(
            "auth_invalid",
            "Sign in with Cloudflare before enabling a Named Tunnel.",
            "Click Sign in with Cloudflare to authorize your domain, then enable public HTTPS.",
          );
        }
      }
      if (cfg.hasTunnelCredentials && !credsReadable) {
        throw new CloudflaredNamedError(
          "auth_invalid",
          "Saved Cloudflare tunnel credentials could not be decrypted.",
          "Click Reset tunnel or Sign out and sign in with Cloudflare again.",
        );
      }

      return new CloudflaredNamedManagedShareProvider({
        hostname: cfg.hostname,
        overwriteDns: cfg.overwriteDns,
        originCertPem: certPem,
        tunnelId: credsReadable ? cfg.tunnelId : null,
        tunnelCredsJson: credsReadable ? credsJson : null,
        routedHostname: credsReadable ? cfg.routedHostname : null,
        allowBinaryDownload: input.allowBinaryDownload,
        resolveBinary: this.deps.resolveCloudflaredBinaryImpl,
        onDownloadProgress: (progress) => {
          this.state.cloudflared = { ...this.state.cloudflared, downloadProgress: progress };
          this.emit();
        },
        onTunnelState: (tunnel) => {
          if (!this.state.cloudflaredStartup) return;
          this.state.cloudflaredStartup = { ...this.state.cloudflaredStartup, ...tunnel };
          this.emit();
        },
        onBinaryInstalled: () => {
          this.state.cloudflared = this.probeCloudflaredSync();
          this.emit();
        },
        onTunnelProvisioned: (info) => {
          this.store.saveCloudflaredTunnel(info, cfg.sessionOnlySecrets);
          this.state.cloudflaredNamedConfig = this.store.getCloudflaredNamedConfigView();
          this.emit();
        },
        onHostnameRouted: (hostname) => {
          this.store.markCloudflaredHostnameRouted(hostname);
          this.state.cloudflaredNamedConfig = this.store.getCloudflaredNamedConfigView();
          this.emit();
        },
      });
    }
    return new CloudflaredManagedShareProvider({
      allowBinaryDownload: input.allowBinaryDownload,
      onDownloadProgress: (progress) => {
        this.state.cloudflared = { ...this.state.cloudflared, downloadProgress: progress };
        this.emit();
      },
      onTunnelState: (tunnel) => {
        if (!this.state.cloudflaredStartup) return;
        this.state.cloudflaredStartup = { ...this.state.cloudflaredStartup, ...tunnel };
        this.emit();
      },
      onBinaryInstalled: () => {
        this.state.cloudflared = this.probeCloudflaredSync();
        this.emit();
      },
    });
  }

  private async runPublicVerification(
    publicOrigin: string,
    gen: number,
    provider: ManagedShareProviderKind,
  ): Promise<ProbeVerifyResult> {
    if (gen !== this.runGeneration) {
      return {
        ok: false,
        verification: { guestPage: "pending", redeemPath: "pending", liveSocket: "pending" },
        error: "Verification cancelled",
        recoveryHint: "Try enabling public HTTPS again when ready.",
      };
    }
    const abort = new AbortController();
    this.verifyAbort = abort;
    try {
      if (this.deps.verifyOrigin) {
        const challenge = mintGuestShareProbeChallenge(60_000);
        this.activeProbe = challenge;
        this.consumedProbeTokens.clear();
        return await this.deps.verifyOrigin(publicOrigin, challenge);
      }

      let dnsBudgetMs = 30_000;
      let retryIntervalMs = 1_000;
      let initialDelayMs = 0;

      if (provider === "cloudflared") {
        const budgetMs = this.deps.cloudflaredDnsWaitBudgetMs ?? CLOUDFLARED_DNS_WAIT_BUDGET_MS;
        const startedAtMs = Date.now();
        if (this.state.cloudflaredStartup) {
          this.state.cloudflaredStartup = {
            ...this.state.cloudflaredStartup,
            dns: {
              source: "authoritative",
              startedAtMs,
              deadlineMs: startedAtMs + budgetMs,
              checks: 0,
              lastCheckedAtMs: null,
              lastAnswer: null,
            },
          };
        }
        this.state.phaseDetail = "Waiting for Cloudflare DNS to publish hostname…";
        this.emit();

        const waitFn = this.deps.waitForCloudflaredDns ?? waitForTryCloudflareDns;
        const dnsWait = await waitFn(publicOrigin, {
          budgetMs,
          signal: abort.signal,
          onProgress: (progress) => {
            if (gen !== this.runGeneration) return;
            this.updateDnsWait(progress);
          },
        });
        this.log(
          `dns ${dnsWait.status} origin=${publicOrigin} elapsedMs=${dnsWait.elapsedMs} checks=${this.state.cloudflaredStartup?.dns?.checks ?? 0}`,
        );
        if (dnsWait.status === "aborted" || gen !== this.runGeneration) {
          return {
            ok: false,
            verification: { guestPage: "pending", redeemPath: "pending", liveSocket: "pending" },
            error: "Verification cancelled",
            recoveryHint: "Try enabling public HTTPS again when ready.",
          };
        }
        if (dnsWait.status === "timeout") {
          return {
            ok: false,
            verification: { guestPage: "failed", redeemPath: "pending", liveSocket: "pending" },
            error: `Cloudflare had not published this tunnel's hostname after ${Math.max(1, Math.round(dnsWait.elapsedMs / 60_000))} minutes`,
            recoveryHint: CLOUDFLARED_DNS_RECOVERY_HINT,
          };
        }
        if (dnsWait.status === "ready") {
          // Outlasts the zone's 60s negative-cache TTL.
          dnsBudgetMs = 150_000;
          retryIntervalMs = 3_000;
        } else {
          this.updateDnsWait({ source: "system", lastAnswer: null });
          initialDelayMs = 5_000;
          dnsBudgetMs = Math.max(90_000, budgetMs - dnsWait.elapsedMs);
          retryIntervalMs = 15_000;
        }
      }

      const challenge = mintGuestShareProbeChallenge(initialDelayMs + dnsBudgetMs + 60_000);
      this.activeProbe = challenge;
      this.consumedProbeTokens.clear();

      return await verifyManagedSharePublicOrigin({
        publicOrigin,
        challenge,
        provider,
        ca: this.deps.ca,
        initialDelayMs,
        dnsBudgetMs,
        retryIntervalMs,
        signal: abort.signal,
        onUpdate: (verification, phaseDetail) => {
          this.state.verification = verification;
          this.state.phaseDetail = phaseDetail;
          this.emit();
        },
      });
    } finally {
      this.activeProbe = null;
      this.verifyAbort = null;
    }
  }

  private async handleProviderReconnected(origin: string, gen: number): Promise<void> {
    if (gen !== this.runGeneration || this.state.status === "stopped") return;
    this.state.status = "connecting";
    this.state.publicOrigin = origin;
    this.state.phaseDetail = "Re-verifying public HTTPS link…";
    this.emit();
    const result = await this.runPublicVerification(
      origin,
      gen,
      this.state.activeProvider ?? "relay",
    );
    if (gen !== this.runGeneration || (this.state.status as string) === "stopped") return;
    if (result.ok) {
      this.state.status = "reachable";
      this.state.verification = result.verification;
      this.state.phaseDetail = null;
      this.state.error = null;
      this.state.recoveryHint = null;
      this.state.lastVerifiedAtMs = Date.now();
      this.emit();
      this.startLivenessMonitor();
    } else {
      this.state.status = "interrupted";
      this.state.verification = result.verification;
      this.state.phaseDetail = null;
      this.state.error = result.error;
      this.state.recoveryHint = result.recoveryHint;
      this.emit();
    }
  }

  private startLivenessMonitor(): void {
    this.stopLivenessMonitor();
    const intervalMs = this.deps.livenessIntervalMs ?? 30_000;
    if (intervalMs <= 0) return;
    this.consecutiveLivenessFailures = 0;
    const gen = this.runGeneration;
    this.livenessTimer = setInterval(() => {
      const origin = this.state.publicOrigin;
      if (gen !== this.runGeneration || this.state.status !== "reachable" || !origin) return;
      void checkManagedShareLiveness(origin, this.deps.ca).then((ok) => {
        if (gen !== this.runGeneration || this.state.status !== "reachable") return;
        if (ok) {
          this.consecutiveLivenessFailures = 0;
          this.state.lastVerifiedAtMs = Date.now();
          return;
        }
        this.consecutiveLivenessFailures += 1;
        if (this.consecutiveLivenessFailures >= 2) {
          this.stopLivenessMonitor();
          this.state.status = "interrupted";
          this.state.error = "Public HTTPS health check failed twice in a row";
          this.state.recoveryHint =
            this.state.activeProvider === "relay"
              ? "Check your network connection and relay server status."
              : this.state.activeProvider === "cloudflared-named"
                ? "Click Reconnect to restart your Cloudflare Named Tunnel, or Stop public access."
                : "Click Start new tunnel to establish a fresh Cloudflare Quick Tunnel, or Stop public access.";
          this.emit();
        }
      });
    }, intervalMs);
  }

  private stopLivenessMonitor(): void {
    if (this.livenessTimer) {
      clearInterval(this.livenessTimer);
      this.livenessTimer = null;
    }
    this.consecutiveLivenessFailures = 0;
  }

  // --- Guest lifecycle fan-out from NativeShareManager ---
  disconnectGuest(guestId: string, reason?: string): void {
    this.guestServer?.disconnectGuest(guestId, reason);
  }
  disconnectShare(shareId: string, reason?: string): void {
    this.guestServer?.disconnectShare(shareId, reason);
  }
  disconnectAllGuests(reason?: string): void {
    this.guestServer?.disconnectAllGuests(reason);
  }
  disconnectMember(personId: string, reason?: string): void {
    this.guestServer?.disconnectMember(personId, reason);
  }
  refreshMemberAuth(
    personId: string,
    resolve: (deviceId: string) => NativeShareGuestAuth | null,
  ): void {
    this.guestServer?.refreshMemberAuth(personId, resolve);
  }
  refreshGuestRole(guestId: string, role: NativeShareRole): void {
    this.guestServer?.refreshGuestRole(guestId, role);
  }
  detachGuestLink(guestId: string): void {
    this.guestServer?.detachGuestLink(guestId);
  }
  sendToGuest(guestId: string, channel: string, args: unknown[]): void {
    this.guestServer?.sendToGuest(guestId, channel, args);
  }
}
