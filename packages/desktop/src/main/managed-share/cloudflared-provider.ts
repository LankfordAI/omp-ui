import { spawn, type ChildProcess } from "node:child_process";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import { installManagedCloudflared } from "@omp-ui/core/cloudflared-install";
import {
  parseCloudflaredQuickTunnelUrl,
  scrubManagedShareLogLine,
  type ManagedShareTunnelStatus,
} from "@omp-ui/core/managed-share";
import { resolveCloudflaredBinary } from "@omp-ui/core";
import type { ManagedShareProvider, ManagedShareProviderCallbacks } from "./provider";

const CLOUDFLARED_REGISTERED_RE = /\bRegistered tunnel connection\b/i;
const CLOUDFLARED_EDGE_LOCATION_RE = /\blocation=([a-z]{3}\d{2})\b/i;

export interface CloudflaredProviderOptions {
  allowBinaryDownload?: boolean;
  startupTimeoutMs?: number;
  /** Max time to wait for "Registered tunnel connection" after the URL line prints (default 8_000ms). */
  registrationGraceMs?: number;
  onDownloadProgress?: (progress: { receivedBytes: number; totalBytes: number | null } | null) => void;
  onTunnelState?: (state: {
    tunnel: ManagedShareTunnelStatus;
    edgeLocation: string | null;
  }) => void;
  onBinaryInstalled?: () => void;
  /** Test seam: override binary resolution. */
  resolveBinary?: typeof resolveCloudflaredBinary;
  /** Test seam: override child_process.spawn. */
  spawnImpl?: typeof spawn;
}

export class CloudflaredManagedShareProvider implements ManagedShareProvider {
  readonly kind = "cloudflared" as const;
  private readonly opts: CloudflaredProviderOptions;
  private child: ChildProcess | null = null;
  private startAbort: AbortController | null = null;
  private clearStartupTimers: (() => void) | null = null;
  private stopping = false;

  constructor(opts: CloudflaredProviderOptions = {}) {
    this.opts = opts;
  }

  async start(
    guestPort: number,
    callbacks: ManagedShareProviderCallbacks,
  ): Promise<{ publicOrigin: string }> {
    this.stopping = false;
    const abort = new AbortController();
    this.startAbort = abort;
    let resolved = (this.opts.resolveBinary ?? resolveCloudflaredBinary)();
    if (!resolved) {
      if (!this.opts.allowBinaryDownload) {
        throw new Error(
          "cloudflared binary was not found on PATH. Confirm download in the disclosure dialog or install cloudflared.",
        );
      }
      callbacks.onPhase("Downloading verified cloudflared binary…");
      try {
        const installed = await installManagedCloudflared({
          signal: abort.signal,
          onProgress: (p) => this.opts.onDownloadProgress?.(p),
        });
        resolved = { path: installed.binaryPath, source: "managed" };
        this.opts.onBinaryInstalled?.();
      } finally {
        this.opts.onDownloadProgress?.(null);
      }
    }

    if (this.stopping || abort.signal.aborted) {
      throw new Error("Cloudflare Quick Tunnel startup cancelled");
    }

    callbacks.onPhase("Starting Cloudflare Quick Tunnel…");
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
      ],
      {
        env: withoutAgentEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    this.child = child;

    const timeoutMs = this.opts.startupTimeoutMs ?? 25_000;
    const registrationGraceMs = this.opts.registrationGraceMs ?? 8_000;
    const { promise, resolve, reject } = Promise.withResolvers<{ publicOrigin: string }>();
    let settled = false;
    let lastScrubbedLine = "";
    let assignedOrigin: string | null = null;
    let connectionRegistered = false;
    let registrationTimer: NodeJS.Timeout | null = null;

    const clearTimers = (): void => {
      clearTimeout(timer);
      if (registrationTimer) {
        clearTimeout(registrationTimer);
        registrationTimer = null;
      }
      if (this.clearStartupTimers === clearTimers) {
        this.clearStartupTimers = null;
      }
    };
    this.clearStartupTimers = clearTimers;

    const finishReady = (origin: string): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      callbacks.onReady(origin);
      resolve({ publicOrigin: origin });
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        clearTimers();
        void this.stop();
        reject(
          new Error(
            lastScrubbedLine
              ? `Timed out waiting for Cloudflare Quick Tunnel URL (${lastScrubbedLine})`
              : "Timed out waiting for Cloudflare Quick Tunnel URL",
          ),
        );
      }
    }, timeoutMs);

    const handleLine = (rawLine: string): void => {
      const scrubbed = scrubManagedShareLogLine(rawLine.trim());
      if (scrubbed) lastScrubbedLine = scrubbed;
      // Read before the settled check so a late registration still updates the display.
      if (!this.stopping && CLOUDFLARED_REGISTERED_RE.test(rawLine)) {
        connectionRegistered = true;
        this.opts.onTunnelState?.({
          tunnel: "registered",
          edgeLocation: CLOUDFLARED_EDGE_LOCATION_RE.exec(rawLine)?.[1] ?? null,
        });
      }
      if (settled) return;
      if (!assignedOrigin) assignedOrigin = parseCloudflaredQuickTunnelUrl(rawLine);
      if (assignedOrigin && connectionRegistered) {
        finishReady(assignedOrigin);
      } else if (assignedOrigin && !registrationTimer) {
        this.opts.onTunnelState?.({ tunnel: "registering", edgeLocation: null });
        callbacks.onPhase("Registering Cloudflare Quick Tunnel connection…");
        const originForTimer = assignedOrigin;
        registrationTimer = setTimeout(() => {
          registrationTimer = null;
          if (!settled && !this.stopping) {
            this.opts.onTunnelState?.({ tunnel: "unconfirmed", edgeLocation: null });
            finishReady(originForTimer);
          }
        }, registrationGraceMs);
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
          "Click Start new tunnel to establish a fresh Cloudflare Quick Tunnel, or switch to Self-hosted relay.",
        );
      }
    });

    child.on("exit", (code, signal) => {
      clearTimers();
      if (this.child === child) this.child = null;
      if (!settled) {
        settled = true;
        if (/\b429\b|rate[- ]?limit/i.test(lastScrubbedLine)) {
          reject(
            new Error(
              `Cloudflare Quick Tunnel provisioning was rate-limited (HTTP 429): ${lastScrubbedLine}`,
            ),
          );
        } else {
          reject(
            new Error(
              `cloudflared exited before publishing a tunnel URL (code=${code ?? "null"}, signal=${signal ?? "null"})${lastScrubbedLine ? `: ${lastScrubbedLine}` : ""}`,
            ),
          );
        }
      } else if (!this.stopping) {
        callbacks.onInterrupted(
          `Cloudflare Quick Tunnel exited unexpectedly (code=${code ?? "null"})`,
          "Ephemeral Quick Tunnel hostnames do not auto-rotate. Click Start new tunnel to generate a new link, or Stop public access.",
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
    if (!child || child.exitCode !== null) return;

    const { promise, resolve } = Promise.withResolvers<void>();
    const killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already exited
      }
    }, 2_000);
    child.once("exit", () => {
      clearTimeout(killTimer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(killTimer);
      resolve();
    }
    await promise;
  }
}
