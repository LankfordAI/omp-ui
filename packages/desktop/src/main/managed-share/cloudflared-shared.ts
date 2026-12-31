import type { ChildProcess } from "node:child_process";
import { installManagedCloudflared } from "@omp-ui/core/cloudflared-install";
import { resolveCloudflaredBinary, type ResolvedCloudflaredBinary } from "@omp-ui/core";

export const CLOUDFLARED_REGISTERED_RE = /\bRegistered tunnel connection\b/i;
export const CLOUDFLARED_EDGE_LOCATION_RE = /\blocation=([a-z]{3}\d{2})\b/i;

export interface EnsureCloudflaredBinaryOptions {
  allowBinaryDownload?: boolean;
  signal?: AbortSignal;
  onPhase?: (detail: string) => void;
  onDownloadProgress?: (
    progress: { receivedBytes: number; totalBytes: number | null } | null,
  ) => void;
  onBinaryInstalled?: () => void;
  resolveBinary?: typeof resolveCloudflaredBinary;
  installBinary?: typeof installManagedCloudflared;
}

/**
 * Resolves an existing `cloudflared` binary or downloads the pinned,
 * SHA-256-verified managed release when `allowBinaryDownload` is true.
 */
export async function ensureCloudflaredBinary(
  opts: EnsureCloudflaredBinaryOptions,
): Promise<ResolvedCloudflaredBinary> {
  const resolveFn = opts.resolveBinary ?? resolveCloudflaredBinary;
  const resolved = resolveFn();
  if (resolved) return resolved;

  if (!opts.allowBinaryDownload) {
    throw new Error(
      "cloudflared binary was not found on PATH. Confirm download in the disclosure dialog or install cloudflared.",
    );
  }

  opts.onPhase?.("Downloading verified cloudflared binary…");
  const installFn = opts.installBinary ?? installManagedCloudflared;
  try {
    const installed = await installFn({
      signal: opts.signal,
      onProgress: (p) => opts.onDownloadProgress?.(p),
    });
    opts.onBinaryInstalled?.();
    return { path: installed.binaryPath, source: "managed" };
  } finally {
    opts.onDownloadProgress?.(null);
  }
}

/**
 * Gracefully terminates a `cloudflared` child process with SIGTERM, escalating
 * to SIGKILL after `graceMs` (default 2000ms).
 */
export async function stopCloudflaredChild(
  child: ChildProcess | null,
  graceMs = 2_000,
): Promise<void> {
  if (!child || child.exitCode != null || child.signalCode != null) return;

  const { promise, resolve } = Promise.withResolvers<void>();
  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    clearTimeout(killTimer);
    clearTimeout(fallbackTimer);
    child.off("exit", finish);
    resolve();
  };
  const killTimer = setTimeout(() => {
    try {
      if (child.kill("SIGKILL") === false) finish();
    } catch {
      finish();
    }
  }, graceMs);
  const fallbackTimer = setTimeout(finish, graceMs + 1_000);
  child.once("exit", finish);
  try {
    if (child.kill("SIGTERM") === false) finish();
  } catch {
    finish();
  }
  await promise;
}
