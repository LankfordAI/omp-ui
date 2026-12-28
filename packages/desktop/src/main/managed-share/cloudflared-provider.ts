import { spawn, type ChildProcess } from "node:child_process";
import { withoutAgentEnv } from "@omp-ui/core/child-env";
import { installManagedCloudflared } from "@omp-ui/core/cloudflared-install";
import {
  parseCloudflaredQuickTunnelUrl,
  scrubManagedShareLogLine,
} from "@omp-ui/core/managed-share";
import { resolveCloudflaredBinary } from "@omp-ui/core";
import type { ManagedShareProvider, ManagedShareProviderCallbacks } from "./provider";

export interface CloudflaredProviderOptions {
  allowBinaryDownload?: boolean;
  startupTimeoutMs?: number;
  onDownloadProgress?: (progress: { receivedBytes: number; totalBytes: number | null } | null) => void;
  onBinaryInstalled?: () => void;
}

export class CloudflaredManagedShareProvider implements ManagedShareProvider {
  readonly kind = "cloudflared" as const;
  private readonly opts: CloudflaredProviderOptions;
  private child: ChildProcess | null = null;
  private startAbort: AbortController | null = null;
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
    let resolved = resolveCloudflaredBinary();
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
    const child = spawn(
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
    const { promise, resolve, reject } = Promise.withResolvers<{ publicOrigin: string }>();
    let settled = false;
    let lastScrubbedLine = "";

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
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
      if (settled) return;
      const origin = parseCloudflaredQuickTunnelUrl(rawLine);
      if (origin) {
        settled = true;
        clearTimeout(timer);
        callbacks.onReady(origin);
        resolve({ publicOrigin: origin });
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
      clearTimeout(timer);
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
      clearTimeout(timer);
      if (this.child === child) this.child = null;
      if (!settled) {
        settled = true;
        reject(
          new Error(
            `cloudflared exited before publishing a tunnel URL (code=${code ?? "null"}, signal=${signal ?? "null"})`,
          ),
        );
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
