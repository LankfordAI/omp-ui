import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import {
  scrubManagedShareLogLine,
  type ManagedShareTunnelStatus,
} from "@omp-ui/core/managed-share";
import type { resolveCloudflaredBinary } from "@omp-ui/core";
import type { ManagedShareProvider, ManagedShareProviderCallbacks } from "./provider";
import {
  CLOUDFLARED_EDGE_LOCATION_RE,
  CLOUDFLARED_REGISTERED_RE,
  ensureCloudflaredBinary,
  stopCloudflaredChild,
} from "./cloudflared-shared";
import {
  CloudflaredNamedError,
  provisionCloudflaredTunnel,
  routeCloudflaredDns,
  type CloudflaredExecFileImpl,
} from "./cloudflared-named-cli";

export interface CloudflaredNamedProviderOptions {
  hostname: string;
  overwriteDns: boolean;
  originCertPem: string | null;
  tunnelId: string | null;
  tunnelCredsJson: string | null;
  routedHostname: string | null;
  allowBinaryDownload?: boolean;
  startupTimeoutMs?: number;
  onDownloadProgress?: (
    progress: { receivedBytes: number; totalBytes: number | null } | null,
  ) => void;
  onTunnelState?: (state: {
    tunnel: ManagedShareTunnelStatus;
    edgeLocation: string | null;
  }) => void;
  onBinaryInstalled?: () => void;
  onTunnelProvisioned?: (info: {
    tunnelId: string;
    tunnelName: string;
    credsJson: string;
  }) => void;
  onHostnameRouted?: (hostname: string) => void;
  resolveBinary?: typeof resolveCloudflaredBinary;
  spawnImpl?: typeof spawn;
  execFileImpl?: CloudflaredExecFileImpl;
}

const TUNNEL_MISSING_RE =
  /tunnel\s+(?:not found|does not exist|has been deleted)|invalid tunnel(?:\s+(?:credentials|secret|token))?|failed to (?:refresh|authenticate|register) tunnel|unauthorized.*tunnel|tunnel.*unauthorized/i;

export class CloudflaredNamedManagedShareProvider implements ManagedShareProvider {
  readonly kind = "cloudflared-named" as const;
  private readonly opts: CloudflaredNamedProviderOptions;
  private child: ChildProcess | null = null;
  private startAbort: AbortController | null = null;
  private clearStartupTimers: (() => void) | null = null;
  private stopping = false;

  constructor(opts: CloudflaredNamedProviderOptions) {
    this.opts = opts;
  }

  async start(
    guestPort: number,
    callbacks: ManagedShareProviderCallbacks,
  ): Promise<{ publicOrigin: string }> {
    this.stopping = false;
    const abort = new AbortController();
    this.startAbort = abort;

    const resolved = await ensureCloudflaredBinary({
      allowBinaryDownload: this.opts.allowBinaryDownload,
      signal: abort.signal,
      onPhase: callbacks.onPhase,
      onDownloadProgress: this.opts.onDownloadProgress,
      onBinaryInstalled: this.opts.onBinaryInstalled,
      resolveBinary: this.opts.resolveBinary,
    });

    if (this.stopping || abort.signal.aborted) {
      throw new Error("Cloudflare Named Tunnel startup cancelled");
    }

    let tunnelId = this.opts.tunnelId;
    let credsJson = this.opts.tunnelCredsJson;
    let routedHostname = this.opts.routedHostname;

    if (!tunnelId || !credsJson) {
      if (!this.opts.originCertPem) {
        throw new CloudflaredNamedError(
          "auth_invalid",
          "Cloudflare sign-in is required before creating a Named Tunnel.",
          "Click Sign in with Cloudflare, then try enabling public HTTPS again.",
        );
      }
      callbacks.onPhase("Creating Cloudflare Named Tunnel…");
      const tunnelName = `omp-ui-${randomBytes(4).toString("hex")}`;
      const provisioned = await provisionCloudflaredTunnel({
        binaryPath: resolved.path,
        certPem: this.opts.originCertPem,
        tunnelName,
        signal: abort.signal,
        execFileImpl: this.opts.execFileImpl,
      });
      tunnelId = provisioned.tunnelId;
      credsJson = provisioned.credsJson;
      routedHostname = null;
      this.opts.onTunnelProvisioned?.(provisioned);
    }

    if (this.stopping || abort.signal.aborted) {
      throw new Error("Cloudflare Named Tunnel startup cancelled");
    }

    if (routedHostname !== this.opts.hostname) {
      if (!this.opts.originCertPem) {
        throw new CloudflaredNamedError(
          "auth_invalid",
          "Cloudflare sign-in is required to route DNS for this hostname.",
          "Click Sign in with Cloudflare, then try enabling public HTTPS again.",
        );
      }
      callbacks.onPhase("Configuring Cloudflare DNS route…");
      await routeCloudflaredDns({
        binaryPath: resolved.path,
        certPem: this.opts.originCertPem,
        tunnelId,
        hostname: this.opts.hostname,
        overwriteDns: this.opts.overwriteDns,
        signal: abort.signal,
        execFileImpl: this.opts.execFileImpl,
      });
      this.opts.onHostnameRouted?.(this.opts.hostname);
    }

    if (this.stopping || abort.signal.aborted) {
      throw new Error("Cloudflare Named Tunnel startup cancelled");
    }

    callbacks.onPhase("Connecting Cloudflare Named Tunnel…");
    this.opts.onTunnelState?.({ tunnel: "registering", edgeLocation: null });

    const spawnFn = this.opts.spawnImpl ?? spawn;
    const child = spawnFn(
      resolved.path,
      [
        "tunnel",
        "--no-autoupdate",
        "--loglevel",
        "info",
        "--url",
        `http://127.0.0.1:${guestPort}`,
        "run",
        tunnelId,
      ],
      {
        env: { ...withoutAgentEnv(), TUNNEL_CRED_CONTENTS: credsJson },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.child = child;

    const publicOrigin = `https://${this.opts.hostname}`;
    const timeoutMs = this.opts.startupTimeoutMs ?? 25_000;
    const { promise, resolve, reject } = Promise.withResolvers<{ publicOrigin: string }>();
    let settled = false;
    let lastScrubbedLine = "";
    let tunnelMissingLine: string | null = null;

    const clearTimers = (): void => {
      clearTimeout(timer);
      if (this.clearStartupTimers === clearTimers) {
        this.clearStartupTimers = null;
      }
    };
    this.clearStartupTimers = clearTimers;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        clearTimers();
        void this.stop();
        reject(
          new Error(
            lastScrubbedLine
              ? `Timed out waiting for Cloudflare Named Tunnel connection (${lastScrubbedLine})`
              : "Timed out waiting for Cloudflare Named Tunnel connection",
          ),
        );
      }
    }, timeoutMs);

    const handleLine = (rawLine: string): void => {
      const scrubbed = scrubManagedShareLogLine(rawLine.trim());
      if (scrubbed) {
        lastScrubbedLine = scrubbed;
        if (!settled && !tunnelMissingLine && TUNNEL_MISSING_RE.test(scrubbed)) {
          tunnelMissingLine = scrubbed;
        }
      }
      if (!this.stopping && CLOUDFLARED_REGISTERED_RE.test(rawLine)) {
        this.opts.onTunnelState?.({
          tunnel: "registered",
          edgeLocation: CLOUDFLARED_EDGE_LOCATION_RE.exec(rawLine)?.[1] ?? null,
        });
        if (!settled) {
          settled = true;
          clearTimers();
          callbacks.onReady(publicOrigin);
          resolve({ publicOrigin });
        }
      }
    };

    const attachReader = (stream: NodeJS.ReadableStream | null): void => {
      if (!stream) return;
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk: string) => {
        buf += chunk;
        let idx = buf.indexOf("\n");
        while (idx !== -1) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
          idx = buf.indexOf("\n");
        }
      });
      stream.on("end", () => {
        if (buf.trim()) handleLine(buf);
      });
    };

    attachReader(child.stdout);
    attachReader(child.stderr);

    child.on("error", (err) => {
      clearTimers();
      if (!settled) {
        settled = true;
        reject(new Error(`Failed to start cloudflared: ${scrubManagedShareLogLine(err.message)}`));
      } else if (!this.stopping) {
        callbacks.onInterrupted(
          `cloudflared process error: ${scrubManagedShareLogLine(err.message)}`,
          `Click Reconnect to restart your Cloudflare Named Tunnel on ${publicOrigin}, or Stop public access.`,
        );
      }
    });

    child.on("exit", (code, signal) => {
      clearTimers();
      if (this.child === child) this.child = null;
      if (!settled) {
        settled = true;
        if (tunnelMissingLine) {
          reject(
            new CloudflaredNamedError(
              "tunnel_missing",
              `Cloudflare Named Tunnel could not be authenticated or was deleted (${tunnelMissingLine})`,
              "Click Reset tunnel to provision a fresh Cloudflare Named Tunnel for this hostname.",
            ),
          );
        } else {
          reject(
            new Error(
              `cloudflared exited before registering a tunnel connection (code=${code ?? "null"}, signal=${signal ?? "null"})${lastScrubbedLine ? `: ${lastScrubbedLine}` : ""}`,
            ),
          );
        }
      } else if (!this.stopping) {
        callbacks.onInterrupted(
          `Cloudflare Named Tunnel exited unexpectedly (code=${code ?? "null"})`,
          `Click Reconnect to restart your Cloudflare Named Tunnel on ${publicOrigin}, or Stop public access.`,
        );
      }
    });

    return promise;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearStartupTimers?.();
    this.clearStartupTimers = null;
    this.startAbort?.abort();
    this.startAbort = null;
    const child = this.child;
    this.child = null;
    await stopCloudflaredChild(child);
  }
}
