import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  SECRET_OUTPUT_MAX_BYTES,
  isDeniedSecretEnvVar,
  withoutAppImageRuntime,
  withoutProviderKeys,
  type SecretExecToolArgs,
} from "@omp-ui/core";
import { killProcessTree } from "./fleet-shell";
import { scrubSecretOutput, truncateUtf8Bytes } from "./secret-scrubber";

const STREAM_CAPTURE_LIMIT_BYTES = 2 * SECRET_OUTPUT_MAX_BYTES;

export interface SecretExecOptions {
  sessionCwd: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

export type SecretExecOutcome =
  | {
      ok: true;
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
      aborted: boolean;
      stdout: string;
      stderr: string;
    }
  | {
      ok: false;
      error: string;
    };

export function resolveSecretExecCwd(
  sessionCwd: string,
  argCwd: string | null,
): { ok: true; cwd: string } | { ok: false; error: string } {
  const resolved = argCwd === null ? path.resolve(sessionCwd) : path.resolve(sessionCwd, argCwd);
  try {
    if (!fs.statSync(resolved).isDirectory()) {
      return { ok: false, error: `cwd "${resolved}" is not a directory` };
    }
  } catch {
    return { ok: false, error: `cwd "${resolved}" does not exist or is not accessible` };
  }
  return { ok: true, cwd: resolved };
}

class BoundedStreamCollector {
  private readonly chunks: Buffer[] = [];
  private collectedBytes = 0;
  private droppedBytes = 0;

  push(chunk: Buffer): void {
    const remaining = STREAM_CAPTURE_LIMIT_BYTES - this.collectedBytes;
    if (remaining <= 0) {
      this.droppedBytes += chunk.length;
      return;
    }
    if (chunk.length <= remaining) {
      this.chunks.push(chunk);
      this.collectedBytes += chunk.length;
      return;
    }
    this.chunks.push(chunk.subarray(0, remaining));
    this.collectedBytes += remaining;
    this.droppedBytes += chunk.length - remaining;
  }

  finish(secretBuf: Buffer): string {
    const raw = Buffer.concat(this.chunks, this.collectedBytes).toString("utf8");
    const scrubbed = scrubSecretOutput(raw, secretBuf);
    return truncateUtf8Bytes(scrubbed, SECRET_OUTPUT_MAX_BYTES, this.droppedBytes).text;
  }
}

/**
 * Runs one argv-only command (`shell: false`) with a secret injected via stdin
 * or a single validated env var (ADR-0105). Never invokes a shell, strips
 * provider keys and AppImage runtime vars, scrubs stdout/stderr before
 * truncation, and tears down the entire process tree on timeout or abort.
 */
export async function runSecretExec(
  args: SecretExecToolArgs,
  secretBuf: Buffer,
  opts: SecretExecOptions,
): Promise<SecretExecOutcome> {
  const resolvedCwd = resolveSecretExecCwd(opts.sessionCwd, args.cwd);
  if (!resolvedCwd.ok) return resolvedCwd;

  if (opts.signal?.aborted) {
    return { ok: false, error: "command aborted before start" };
  }

  const platform = opts.platform ?? process.platform;
  const env = withoutProviderKeys(withoutAppImageRuntime(opts.env ?? process.env));
  if (args.deliver.kind === "env") {
    if (isDeniedSecretEnvVar(args.deliver.envVar)) return { ok: false, error: "Reserved environment variable" };
    env[args.deliver.envVar] = secretBuf.toString("utf8");
  }

  let child: ChildProcess;
  try {
    child = spawn(args.argv[0]!, args.argv.slice(1), {
      cwd: resolvedCwd.cwd,
      env,
      shell: false,
      detached: platform !== "win32",
      stdio: [args.deliver.kind === "stdin" ? "pipe" : "ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (args.deliver.kind === "env") delete env[args.deliver.envVar];
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: scrubSecretOutput(`failed to spawn executable: ${msg}`, secretBuf) };
  }
  if (args.deliver.kind === "env") {
    delete env[args.deliver.envVar];
  }

  const stdout = new BoundedStreamCollector();
  const stderr = new BoundedStreamCollector();
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

  if (args.deliver.kind === "stdin" && child.stdin !== null) {
    child.stdin.on("error", () => {
      // Ignore EPIPE when the child exits before consuming stdin.
    });
    child.stdin.write(secretBuf);
    if (args.deliver.appendNewline) {
      child.stdin.write("\n");
    }
    child.stdin.end();
  }

  const { promise, resolve } = Promise.withResolvers<SecretExecOutcome>();
  let settled = false;
  let timedOut = false;
  let aborted = false;

  const cleanup = (): void => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onAbort);
  };

  const onAbort = (): void => {
    if (settled) return;
    aborted = true;
    killProcessTree(child, platform);
  };

  const timer = setTimeout(() => {
    if (settled) return;
    timedOut = true;
    killProcessTree(child, platform);
  }, args.timeoutMs);
  timer.unref?.();

  if (opts.signal !== undefined) {
    if (opts.signal.aborted) {
      onAbort();
    } else {
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }
  }

  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    cleanup();
    const msg = err instanceof Error ? err.message : String(err);
    resolve({ ok: false, error: scrubSecretOutput(`failed to execute command: ${msg}`, secretBuf) });
  });

  child.on("close", (code, sig) => {
    if (settled) return;
    settled = true;
    cleanup();
    resolve({
      ok: true,
      exitCode: code,
      signal: sig,
      timedOut,
      aborted,
      stdout: stdout.finish(secretBuf),
      stderr: stderr.finish(secretBuf),
    });
  });
  return promise;
}

export function formatSecretExecOutcome(outcome: SecretExecOutcome): { ok: true; text: string } | { ok: false; error: string } {
  if (!outcome.ok) return outcome;
  const lines: string[] = [];
  if (outcome.timedOut) {
    lines.push("status: timed out");
  } else if (outcome.aborted) {
    lines.push("status: aborted");
  } else if (outcome.signal !== null) {
    lines.push(`status: terminated by signal ${outcome.signal}`);
  } else {
    lines.push(`exit code: ${outcome.exitCode ?? "unknown"}`);
  }
  if (outcome.stdout.length > 0) {
    lines.push("stdout:", outcome.stdout);
  }
  if (outcome.stderr.length > 0) {
    lines.push("stderr:", outcome.stderr);
  }
  return { ok: true, text: lines.join("\n") };
}
