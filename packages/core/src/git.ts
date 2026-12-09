import { execFile } from "node:child_process";
import { withoutAppImageRuntime } from "./appimage-env";
import { withoutProviderKeys } from "./provider-catalog";


/**
 * A branch or ref name accepted from a renderer or remote client: never a git
 * option. `git branch` has no `--` end-of-options marker, so a leading dash is
 * refused outright instead of escaped.
 */
export function refArg(name: string): string {
  if (name.startsWith("-")) throw new Error(`refusing ref-like argument: ${name}`);
  return name;
}

export interface GitOptions {
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Exit codes that are answers, not failures: their stdout resolves instead of rejecting. */
  allowExit?: number[];
  /** Optional UTF-8 stdin payload (used by `git commit-tree` for verbatim messages). */
  input?: string;
}

interface GitFailure extends Error {
  killed?: boolean;
  stderr?: string;
  stdout?: string;
  code?: number | null;
}

/** Runs git in `cwd`; rejects on non-zero exit or when `cwd` is outside a repo. Exit codes listed in `allowExit` resolve with their stdout instead — probes like `merge-tree` answer through them. */
export async function git(
  cwd: string,
  args: string[],
  options: GitOptions = {},
): Promise<string> {
  try {
    const child = execFile("git", args, {
      cwd,
      // Provider keys never ride a git child (finding 9): a repo's hook or
      // credential helper runs with this env.
      env: Object.assign(withoutProviderKeys(withoutAppImageRuntime()), options.env),
      timeout: options.timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      encoding: "utf8",
    });
    if (options.input !== undefined && child.stdin !== null) {
      child.stdin.end(options.input, "utf8");
    } else if (child.stdin !== null) {
      child.stdin.end();
    }
    let out = "";
    let err = "";
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      err += chunk;
    });
    const promise = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      child.on("error", (error) => {
        reject(Object.assign(error, { stdout: out, stderr: err }));
      });
      child.on("close", (code, signal) => {
        if (code === 0) {
          resolve({ stdout: out, stderr: err });
        } else {
          const error = Object.assign(
            new Error(err.trim() || `git ${args[0]} exited with ${code ?? signal}`),
            { code, signal, killed: signal !== null && child.killed, stdout: out, stderr: err },
          );
          reject(error);
        }
      });
    });
    const { stdout } = await promise;
    return stdout;
  } catch (error) {
    const failure = error as GitFailure;
    const exitCode = typeof failure.code === "number" ? failure.code : null;
    if (
      exitCode !== null &&
      options.allowExit !== undefined &&
      options.allowExit.includes(exitCode)
    ) {
      return typeof failure.stdout === "string" ? failure.stdout : "";
    }
    const stderr = typeof failure.stderr === "string" ? failure.stderr.trim() : "";
    if (stderr) throw new Error(stderr, { cause: error });
    if (failure.killed && options.timeoutMs !== undefined) {
      throw new Error(`git ${args[0]} timed out after ${options.timeoutMs} ms`, {
        cause: error,
      });
    }
    throw error;
  }
}

const GIT_OID_RE = /^[0-9a-f]{40,64}$/i;

export interface GitWorkTreeProbe {
  isGitRepo: boolean;
  headCommit: string | null;
}

/**
 * Probes whether `cwd` sits inside a git work tree and its `HEAD` OID in one
 * `git` invocation. Rejects on spawn/timeout/unexpected failures so callers
 * can distinguish a non-git folder from a failed probe.
 */
export async function probeGitWorkTree(
  cwd: string,
  timeoutMs = 5_000,
): Promise<GitWorkTreeProbe> {
  const stdout = await git(cwd, ["rev-parse", "--is-inside-work-tree", "HEAD"], {
    timeoutMs,
    allowExit: [128],
  });
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines[0] !== "true") return { isGitRepo: false, headCommit: null };
  const head = lines[1];
  return {
    isGitRepo: true,
    headCommit: head !== undefined && GIT_OID_RE.test(head) ? head : null,
  };
}
