import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { WorkerIntent } from "@omp-ui/core/agents/tools";
import type { WorkerFiles } from "./worker-files";

/** Host configuration, never tool arguments. No short names, tags, transport
 * prefixes, registry lookup, image entrypoint or shell command construction. */
export interface WorkerTest { id: string; image: string; argv: readonly string[] }
type Run = Extract<WorkerIntent, { kind: "runApprovedTest" }>;
export const pinned = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)+@sha256:[a-f0-9]{64}$/;
const unavailable = "Worker sandbox unavailable";

function podman(home: string, env: NodeJS.ProcessEnv, args: string[], timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = spawn("/usr/bin/podman", ["--remote=false", `--hooks-dir=${home}/hooks`, ...args], {
    cwd: home, env, stdio: ["ignore", "pipe", "pipe"],
  });
  const { promise, resolve, reject } = Promise.withResolvers<{ code: number; output: string }>();
  const chunks: Buffer[] = [];
  let remaining = 16_384;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    child.kill("SIGKILL");
    child.stdout.destroy();
    child.stderr.destroy();
  };
  const timer = setTimeout(stop, timeout);
  signal?.addEventListener("abort", stop, { once: true });
  const collect = (chunk: Buffer) => {
    remaining -= chunk.length;
    if (remaining < 0) stop();
    else chunks.push(chunk);
  };
  child.stdout.on("data", collect).once("error", stop);
  child.stderr.on("data", collect).once("error", stop);
  child.once("error", stop);
  child.once("close", code => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    if (stopped || code === null) reject(new Error(unavailable));
    else resolve({ code, output: Buffer.concat(chunks).toString("utf8") });
  });
  return promise;
}

function checkHost(code: number, output: string) {
  if (code !== 0) throw new Error(unavailable);
  let host;
  try { host = JSON.parse(output).host; } catch { throw new Error(unavailable); }
  if (host?.os !== "linux" || host.serviceIsRemote !== false || host.security?.rootless !== true ||
      host.security.seccompEnabled !== true || host.cgroupVersion !== "v2" || host.cgroupManager !== "systemd" ||
      !Array.isArray(host.cgroupControllers) || !["cpu", "memory", "pids"].every(c => host.cgroupControllers.includes(c))) {
    throw new Error(unavailable);
  }
}

export async function runApprovedTest(files: WorkerFiles, tests: readonly WorkerTest[], intent: Run,
  signal: AbortSignal, current?: () => boolean): Promise<string> {
  signal.throwIfAborted();
  const matches = tests.filter(test => test.id === intent.testId);
  if (matches.length !== 1 || process.platform !== "linux") throw new Error(unavailable);
  const { image, argv } = matches[0];
  if (typeof image !== "string" || image.length > 512 || !pinned.test(image) || !Array.isArray(argv) ||
      !argv.length || argv.length > 128 || !argv.every(arg => typeof arg === "string" && !arg.includes("\0")) ||
      !argv[0].trim()) throw new Error(unavailable);
  const entrypoint = JSON.stringify(argv);
  if (Buffer.byteLength(entrypoint) > 16_384) throw new Error(unavailable);
  const { uid, homedir } = userInfo();
  if (uid <= 0) throw new Error(unavailable);

  // Private HOME disables ambient credentials, mounts.conf subscription secrets
  // and user config. Keep only the rootless local image store and runtime dir.
  const home = mkdtempSync("/tmp/omp-worker-");
  try {
    const config = join(home, ".config/containers");
    mkdirSync(config, { recursive: true });
    mkdirSync(join(home, "hooks"));
    writeFileSync(join(config, "mounts.conf"), "");
    writeFileSync(join(config, "containers.conf"), "");
    const env = {
      PATH: "/usr/bin:/bin", HOME: home, CONTAINERS_CONF: join(config, "containers.conf"),
      XDG_RUNTIME_DIR: `/run/user/${uid}`, XDG_DATA_HOME: join(homedir, ".local/share"),
    };
    const probe = await podman(home, env, ["info", "--format=json"], 5_000, signal);
    checkHost(probe.code, probe.output);
    signal.throwIfAborted();

    // Only broker-verified text is staged. The outer 0700 directory is never
    // mounted. Inside the bind, the unmapped container UID needs read access.
    const source = join(home, "source");
    mkdirSync(source);
    chmodSync(source, 0o755);
    for (const { path, text } of files.snapshot()) {
      const file = join(source, path);
      if (!file.startsWith(`${source}/`)) throw new Error(unavailable);
      const created = mkdirSync(dirname(file), { recursive: true });
      if (created) {
        for (let dir = dirname(file); dir !== source; dir = dirname(dir)) chmodSync(dir, 0o755);
      }
      writeFileSync(file, text, { flag: "wx" });
      chmodSync(file, 0o444);
    }

    if (current && !current()) throw new Error(unavailable);
    signal.throwIfAborted();
    const name = `omp-test-${randomUUID()}`;
    let output: string | null = null;
    let runError: unknown;
    let hasRunError = false;
    try {
      const result = await podman(home, env, [
        "run", "--rm", `--name=${name}`, "--pull=never", "--network=none", "--no-hosts", "--http-proxy=false",
        "--read-only", "--read-only-tmpfs=false", "--image-volume=ignore", "--no-healthcheck", "--systemd=false",
        "--userns=nomap", "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--pid=private", "--ipc=private", "--uts=private", "--cgroupns=private", "--cgroups=enabled",
        "--cpus=1", "--memory=512m", "--memory-swap=512m", "--pids-limit=128", "--ulimit=core=0:0",
        "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777", "--shm-size=16m",
        `--volume=${source}:/src:ro,Z,noexec,nosuid,nodev`, "--workdir=/src", "--unsetenv-all",
        "--env=HOME=/tmp", "--env=PATH=/usr/local/bin:/usr/bin:/bin", "--log-driver=none", "--timeout=60",
        `--entrypoint=${entrypoint}`, image,
      ], 65_000, signal);
      signal.throwIfAborted();
      if (result.code >= 125) throw new Error(unavailable);
      output = `exit ${result.code}\n${result.output}`;
    } catch (error) {
      runError = error;
      hasRunError = true;
    }
    // Killing the CLI alone does not stop conmon. Reap by our own random
    // name even on abort/overflow, with an independent, bounded deadline.
    const removed = await podman(home, env, ["rm", "--force", "--ignore", "--time=0", name], 5_000);
    if (removed.code !== 0) throw new Error(unavailable);
    if (hasRunError) throw runError;
    return output!;
  } finally { rmSync(home, { recursive: true, force: true }); }
}
