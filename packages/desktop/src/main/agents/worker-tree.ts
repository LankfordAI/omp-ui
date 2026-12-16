import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { devNull } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { scheduler } from "node:timers/promises";
import { z } from "zod";
import { canonical, hash, scanSecrets } from "@omp-ui/core/agents/store";
import { allowedPath } from "./worker-files";
import { pinned } from "./worker-sandbox";

const file = z.strictObject({
  path: z.string().min(1).max(1024).refine(allowedPath),
  create: z.boolean().default(false),
});
const test = z.strictObject({
  image: z.string().max(512).regex(pinned),
  argv: z.array(z.string().min(1).max(1024).regex(/^[^\p{Cc}]+$/u)).min(1).max(64),
});
const config = z.strictObject({
  label: z.string().min(1).max(80).regex(/^[^/\\:\p{Cc}\p{Cf}]+$/u),
  project: z.string().max(4096).refine(path => isAbsolute(path) && path !== "/" && resolve(path) === path && !/\p{Cc}/u.test(path)),
  commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).refine(s => !/^0+$/.test(s)),
  files: z.array(file).min(1).max(32).refine(files => new Set(files.map(f => f.path)).size === files.length),
  tests: z.array(test).max(8).default([]),
});
export type WorkerConfig = z.infer<typeof config>;

export function workers(raw: string | undefined): Map<string, WorkerConfig> {
  const result = new Map<string, WorkerConfig>();
  if (!raw || Buffer.byteLength(raw) > 128 * 1024 || process.platform !== "linux") return result;
  let values: unknown;
  try { values = JSON.parse(raw); } catch { return result; }
  if (!Array.isArray(values) || values.length > 64) return result;
  for (const value of values) {
    const parsed = config.safeParse(value);
    if (!parsed.success || scanSecrets(canonical(parsed.data))) continue;
    const digest = hash(`worker:v1:${canonical(parsed.data)}`);
    const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
    result.set(id, parsed.data);
  }
  return result;
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Worker checkout unavailable");
}

function directory(path: string, privateDir = false) {
  const stat = lstatSync(path, { bigint: true });
  check(stat.isDirectory() && realpathSync.native(path) === path);
  if (privateDir) check(stat.uid === BigInt(process.getuid!()) && (stat.mode & 0o7777n) === 0o700n);
  return `${stat.dev}:${stat.ino}`;
}

// A linked checkout must point back from its common worktree registration.
// Never use a path from a .git file as a Git working directory or read its config.
function objects(project: string) {
  directory(project);
  const dot = join(project, ".git");
  let common = dot;
  if (lstatSync(dot).isFile()) {
    const pointer = (path: string) => {
      const s = lstatSync(path);
      check(s.isFile() && s.nlink === 1 && s.size <= 4096);
      return readFileSync(path, "utf8").trimEnd();
    };
    const link = pointer(dot);
    check(link.startsWith("gitdir: "));
    const admin = resolve(project, link.slice(8));
    directory(admin);
    common = dirname(dirname(admin));
    check(dirname(admin) === join(common, "worktrees") && pointer(join(admin, "commondir")) === "../.." &&
      resolve(admin, pointer(join(admin, "gitdir"))) === dot);
  }
  directory(common);
  const path = join(common, "objects");
  check(!/\p{Cc}/u.test(path));
  directory(path);
  return path;
}

// Commands operate only inside our fresh bare repository. Borrow object bytes,
// not source refs, config (including smudge filters), hooks, index or working files.
async function git(cwd: string, signal: AbortSignal, ...args: string[]): Promise<string> {
  signal.throwIfAborted();
  const child = spawn("git", ["--no-replace-objects", "-c", `core.hooksPath=${devNull}`, "-c", "core.fsmonitor=false", ...args], {
    cwd, detached: true, stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: "/usr/bin:/bin", LANG: "C", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
      GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "" },
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let failed = false;
  function kill() {
    failed = true;
    if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited; still wait for close. */ }
    }
  }
  const timer = setTimeout(kill, 30_000);
  signal.addEventListener("abort", kill, { once: true });
  try {
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) kill();
      else chunks.push(chunk);
    });
    child.stdout.on("error", kill);
    child.on("error", () => { failed = true; });
    const exited = Promise.withResolvers<number | null>();
    child.once("close", exited.resolve);
    const code = await exited.promise;
    check(code === 0 && !failed && !signal.aborted);
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    signal.removeEventListener("abort", kill);
    clearTimeout(timer);
  }
}

// Include ignored/untracked files, empty directories, links and Git metadata.
// ctime cannot be restored by touching mtimes. Any uncertainty preserves the tree.
async function fingerprint(root: string): Promise<string> {
  const digest = createHash("sha256");
  const walk = [root];
  let n = 0;
  while (walk.length) {
    if (++n % 256 === 0) await scheduler.yield();
    check(n <= 100_000);
    const path = walk.pop()!;
    const stat = lstatSync(path, { bigint: true });
    // Moving the private parent for the final check changes that directory's
    // ctime, not the entries (including the exposed source directory) in it.
    digest.update(`${path.slice(root.length)}\0${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${path === root ? 0 : stat.ctimeNs}\0`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) walk.push(join(path, name));
    }
  }
  return digest.digest("hex");
}

export class WorkerTree {
  readonly path: string;
  private readonly root: string;
  private owner?: string;
  private baseline?: string;

  constructor(registry: string, id: string) {
    this.root = join(registry, "agents", `worker-${id}`);
    this.path = join(this.root, "source");
  }

  async prepare(spec: WorkerConfig, signal: AbortSignal) {
    const alternate = objects(spec.project);
    directory(dirname(this.root), true);
    mkdirSync(this.root, { mode: 0o700 });
    this.owner = directory(this.root, true);
    const gitDir = join(this.root, "repository.git");
    const { commit } = spec;
    await git(this.root, signal, "init", "--bare", "--template=", `--object-format=${commit.length === 40 ? "sha1" : "sha256"}`, gitDir);
    writeFileSync(join(gitDir, "objects/info/alternates"), `${alternate}\n`, { flag: "wx", mode: 0o600 });
    check((await git(gitDir, signal, "cat-file", "-t", commit)).trim() === "commit");
    const manifest = await git(gitDir, signal, "ls-tree", "-rlz", commit);
    const paths = new Map<string, string>();
    let bytes = 0;
    for (const entry of manifest.split("\0")) {
      if (!entry) continue;
      const tab = entry.indexOf("\t");
      const [mode, type, , size] = entry.slice(0, tab).split(/ +/);
      const name = entry.slice(tab + 1);
      check(tab > 0 && !name.includes("\ufffd") && paths.size < 50_000);
      if (type === "blob") bytes += Number(size);
      check(bytes <= 512 * 1024 * 1024);
      paths.set(name, mode);
    }
    for (const { path, create } of spec.files) {
      check(create ? !paths.has(path) : /^100(?:644|755)$/.test(paths.get(path) ?? ""));
    }
    await git(gitDir, signal, "worktree", "add", "--detach", this.path, commit);
    directory(this.path);
    this.baseline = await fingerprint(this.root);
  }

  async cleanup(): Promise<boolean> {
    // Before successful preparation only our own partial checkout exists. No
    // worktree path is published or file capability granted during preparation.
    if (!this.owner) return false;
    try {
      if (directory(this.root, true) !== this.owner) return false;
      if (this.baseline && await fingerprint(this.root) !== this.baseline) return false;
      if (directory(this.root, true) !== this.owner) return false;
      // Withdraw the advertised path atomically. A concurrent edit via that
      // path during the first scan must not be lost to a recursive removal.
      const retired = join(dirname(this.root), `retired-${randomUUID()}`);
      renameSync(this.root, retired);
      try {
        if (directory(retired, true) !== this.owner || (this.baseline && await fingerprint(retired) !== this.baseline)) {
          renameSync(retired, this.root);
          return false;
        }
        await rm(retired, { recursive: true });
        return true;
      } catch {
        if (!lstatSync(this.root, { throwIfNoEntry: false })) renameSync(retired, this.root);
        return false;
      }
    } catch { return false; }
  }
}
