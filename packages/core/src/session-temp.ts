import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** Canonical leaf name for an omp-ui per-session temp directory (`ou-<12 hex>`). */
export const SESSION_TEMP_DIR_RE = /^ou-[0-9a-f]{12}$/;

/** Periodic sweep cadence (6 h, matching SettledRetention). */
export const TEMP_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Retention window for per-file pruning inside `omp-ui-attach` and `omp-ui-paste`. */
export const SCRATCH_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Retention window for crashed short-lived `omp-ui` mkdtemp dirs and unowned `ou-*` dirs. */
export const CRASH_LEFTOVER_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Grace period after a foreign host PID dies before another host reaps its `ou-*` dir. */
export const ORPHAN_DEAD_PID_GRACE_MS = 10 * 60 * 1000;

/**
 * Prefixes owned exclusively by omp-ui short-lived mkdtemp/temp calls.
 * `omp-ui-attach` and `omp-ui-paste` are intentionally excluded: they are pruned
 * per-file in Pass B so recently attached files survive even when the parent dir
 * mtime is old.
 */
export const OMP_UI_LEFTOVER_PREFIXES = [
  "omp-ui-cfg-",
  "omp-ui-compaction-",
  "omp-ui-goal-",
  "omp-ui-wssearch-",
  "omp-ui-agents-",
  "omp-ui-auth-",
  "omp-ui-issue-",
  "omp-ui-routine-cat-",
  "omp-ui-pack-",
  "omp-ui-ingest-",
  "omp-ui-git-sync-",
  "omp-fleet-pull-",
  "omp-ui-headless-",
  "omp-ui-anon-",
  "omp-ui-device-",
] as const;

const OWNER_FILE_NAME = ".owner";
const OWNER_FILE_MAX_BYTES = 4096;

export interface SessionTempOwner {
  hostId: string;
  pid: number;
  lineageDir: string;
}

export interface TempSweepResult {
  removedSessionDirs: string[];
  removedScratchFiles: string[];
  removedLeftovers: string[];
}

export interface SweepTempRootOptions {
  baseTmpDir?: string;
  hostId: string;
  isRetainedLineage: (lineageDir: string) => boolean;
  isPidAlive?: (pid: number) => boolean;
  now?: () => number;
  scratchMaxAgeMs?: number;
  leftoverMaxAgeMs?: number;
  orphanGraceMs?: number;
  pruneScratch?: boolean;
}

export interface TempSweepOptions extends SweepTempRootOptions {
  sweepIntervalMs?: number;
  onSwept?: (result: TempSweepResult) => void;
}

/**
 * Deterministic short leaf name derived from `lineageDir`:
 * `ou-<12-hex-sha256(lineageDir)>` (20 bytes under `/tmp` on Linux).
 * Keeping the path short avoids hitting Linux's 108-byte `sun_path` limit
 * when omp, Python, Chromium, or SSH creates Unix domain sockets inside TMPDIR.
 */
export function sessionTempDirName(lineageDir: string): string {
  const hash = createHash("sha256").update(lineageDir).digest("hex").slice(0, 12);
  return `ou-${hash}`;
}

/** Absolute path for a session's isolated temp directory under `baseTmpDir`. */
export function sessionTempDirPath(
  lineageDir: string,
  baseTmpDir: string = os.tmpdir(),
): string {
  return path.join(path.resolve(baseTmpDir), sessionTempDirName(lineageDir));
}

/**
 * Per-session temp directory isolation is POSIX-only (issues #1710, #1739).
 * On Windows, overriding `TEMP`/`TMP` splits `/tmp` between omp's virtual
 * `bash`/`eval` mapping (`os.tmpdir()`) and drive-root resolution (`C:\tmp`)
 * used by `read`/`write` and native child processes.
 */
export function supportsSessionTempIsolation(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== "win32";
}

/**
 * Environment overrides pointing an omp child's temp root at `dir`.
 * Merged into `childEnv` per spawn — never mutates omp-ui's own `process.env`.
 */
export function sessionTempChildEnv(
  dir: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  return supportsSessionTempIsolation(platform) ? { TMPDIR: dir } : {};
}

function isCanonicalSessionTempDir(baseTmpDir: string, dir: string): boolean {
  const abs = path.resolve(dir);
  return path.dirname(abs) === path.resolve(baseTmpDir) && SESSION_TEMP_DIR_RE.test(path.basename(abs));
}

/**
 * Creates the session temp directory (mode 0o700) and stamps its `.owner`
 * marker (mode 0o600) so concurrent omp-ui instances sharing `os.tmpdir()`
 * never sweep each other's live sessions.
 */
export function ensureSessionTempDir(
  lineageDir: string,
  hostId: string,
  baseTmpDir: string = os.tmpdir(),
  pid: number = process.pid,
): string {
  const dir = sessionTempDirPath(lineageDir, baseTmpDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ownerPath = path.join(dir, OWNER_FILE_NAME);
  const payload: SessionTempOwner = { hostId, pid, lineageDir };
  try {
    fs.writeFileSync(ownerPath, JSON.stringify(payload), { mode: 0o600 });
    fs.chmodSync(ownerPath, 0o600);
  } catch {
    // Best-effort metadata: never block a session spawn on .owner write/chmod.
  }
  return dir;
}

/**
 * Removes a session's isolated temp directory if it is canonical under `baseTmpDir`.
 * Returns `true` when removed (or already absent), `false` on confinement refusal
 * or filesystem error (e.g. Windows EBUSY), leaving retries to periodic `TempSweep`.
 *
 * Note on `omp`'s detached `__omp_worker_daemon`: omp-ui runs host-level omp probes
 * under the system `/tmp` at boot, so in steady state the daemon runs under default
 * `/tmp`. Even if a daemon inherited a session's TMPDIR and the dir is removed on
 * settle, omp's `mkdtempSync` for `omp-worker-stderr-*` catches ENOENT and degrades
 * gracefully to `"ignore"`.
 */
export async function removeSessionTempDir(
  lineageDir: string,
  baseTmpDir: string = os.tmpdir(),
): Promise<boolean> {
  const abs = sessionTempDirPath(lineageDir, baseTmpDir);
  return removeCanonicalSessionTempPath(abs, baseTmpDir);
}

/**
 * Removes an already-resolved session temp directory path after verifying strict
 * confinement directly under `baseTmpDir` with `SESSION_TEMP_DIR_RE`.
 */
export async function removeCanonicalSessionTempPath(
  dir: string,
  baseTmpDir: string = os.tmpdir(),
): Promise<boolean> {
  if (!isCanonicalSessionTempDir(baseTmpDir, dir)) return false;
  try {
    await fs.promises.rm(path.resolve(dir), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Default liveness probe for a local PID: `ESRCH` means dead; `EPERM` means alive. */
export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function readOwnerMarker(dir: string): Promise<SessionTempOwner | null> {
  const ownerPath = path.join(dir, OWNER_FILE_NAME);
  let stat: fs.Stats;
  try {
    stat = await fs.promises.lstat(ownerPath);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > OWNER_FILE_MAX_BYTES) {
    return null;
  }
  try {
    const raw = await fs.promises.readFile(ownerPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.hostId !== "string" ||
      obj.hostId.length === 0 ||
      typeof obj.pid !== "number" ||
      !Number.isInteger(obj.pid) ||
      obj.pid <= 0 ||
      typeof obj.lineageDir !== "string" ||
      obj.lineageDir.length === 0
    ) {
      return null;
    }
    return { hostId: obj.hostId, pid: obj.pid, lineageDir: obj.lineageDir };
  } catch {
    return null;
  }
}

/**
 * Prunes direct non-symlink files inside a scratch directory (`omp-ui-attach` or
 * `omp-ui-paste`) whose mtime is at or older than `nowMs - maxAgeMs`. Never removes
 * the directory itself while the host runs so concurrent writes cannot race ENOENT.
 */
export async function pruneScratchFiles(
  dir: string,
  maxAgeMs: number = SCRATCH_FILE_MAX_AGE_MS,
  nowMs: number = Date.now(),
): Promise<string[]> {
  const root = path.resolve(dir);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const cutoff = nowMs - maxAgeMs;
  const removed: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const filePath = path.join(root, entry.name);
    try {
      const stat = await fs.promises.lstat(filePath);
      if (stat.isSymbolicLink() || !stat.isFile()) continue;
      if (stat.mtimeMs <= cutoff) {
        await fs.promises.rm(filePath, { force: true });
        removed.push(filePath);
      }
    } catch {
      // Hygiene pass only; next cycle retries.
    }
  }
  return removed;
}

function matchesLeftoverPrefix(name: string): boolean {
  for (const prefix of OMP_UI_LEFTOVER_PREFIXES) {
    if (name.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Sweeps `baseTmpDir` in three bounded passes:
 * - Pass A: `ou-<12hex>` per-session temp dirs (ownership + PID + retention gated)
 * - Pass B: stale files inside `omp-ui-attach` and `omp-ui-paste`
 * - Pass C: crashed short-lived `omp-ui-*` / `omp-fleet-pull-*` leftovers past 24 h
 *
 * Skips symlinks in shared `/tmp` and swallows per-entry errors so hygiene never
 * throws into callers.
 */
export async function sweepTempRoot(opts: SweepTempRootOptions): Promise<TempSweepResult> {
  const root = path.resolve(opts.baseTmpDir ?? os.tmpdir());
  const nowMs = (opts.now ?? Date.now)();
  const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
  const scratchMaxAgeMs = opts.scratchMaxAgeMs ?? SCRATCH_FILE_MAX_AGE_MS;
  const leftoverMaxAgeMs = opts.leftoverMaxAgeMs ?? CRASH_LEFTOVER_MAX_AGE_MS;
  const orphanGraceMs = opts.orphanGraceMs ?? ORPHAN_DEAD_PID_GRACE_MS;

  const result: TempSweepResult = {
    removedSessionDirs: [],
    removedScratchFiles: [],
    removedLeftovers: [],
  };

  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return result;
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(root, entry.name);

    // Pass A: per-session temp dirs
    if (entry.isDirectory() && SESSION_TEMP_DIR_RE.test(entry.name)) {
      try {
        const owner = await readOwnerMarker(abs);
        let shouldRemove = false;
        if (owner !== null) {
          if (owner.hostId === opts.hostId) {
            shouldRemove = !opts.isRetainedLineage(owner.lineageDir);
          } else if (!isPidAlive(owner.pid)) {
            const stat = await fs.promises.lstat(abs);
            if (!stat.isSymbolicLink() && stat.mtimeMs <= nowMs - orphanGraceMs) {
              shouldRemove = true;
            }
          }
        } else {
          const stat = await fs.promises.lstat(abs);
          if (!stat.isSymbolicLink() && stat.mtimeMs <= nowMs - leftoverMaxAgeMs) {
            shouldRemove = true;
          }
        }
        if (shouldRemove) {
          await fs.promises.rm(abs, { recursive: true, force: true });
          result.removedSessionDirs.push(abs);
        }
      } catch {
        // Hygiene only; retries next cycle.
      }
      continue;
    }

    // Pass C: crashed short-lived omp-ui-* leftovers
    if (matchesLeftoverPrefix(entry.name)) {
      try {
        const stat = await fs.promises.lstat(abs);
        if (!stat.isSymbolicLink() && stat.mtimeMs <= nowMs - leftoverMaxAgeMs) {
          await fs.promises.rm(abs, { recursive: true, force: true });
          result.removedLeftovers.push(abs);
        }
      } catch {
        // Hygiene only; retries next cycle.
      }
    }
  }

  // Pass B: per-file pruning of attachment/paste scratch directories
  if (opts.pruneScratch !== false) {
    const attachRemoved = await pruneScratchFiles(
      path.join(root, "omp-ui-attach"),
      scratchMaxAgeMs,
      nowMs,
    );
    const pasteRemoved = await pruneScratchFiles(
      path.join(root, "omp-ui-paste"),
      scratchMaxAgeMs,
      nowMs,
    );
    result.removedScratchFiles.push(...attachRemoved, ...pasteRemoved);
  }

  return result;
}

const EMPTY_SWEEP_RESULT: TempSweepResult = {
  removedSessionDirs: [],
  removedScratchFiles: [],
  removedLeftovers: [],
};

/**
 * Boot + periodic `/tmp` hygiene sweeper (mirrors `SettledRetention`): runs one
 * non-overlapping pass on `start()` and repeats on an unref'd interval (default 6 h).
 */
export class TempSweep {
  private readonly sweepIntervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<TempSweepResult> | null = null;
  private disposed = false;

  constructor(private readonly opts: TempSweepOptions) {
    this.sweepIntervalMs = opts.sweepIntervalMs ?? TEMP_SWEEP_INTERVAL_MS;
  }

  /** Runs one boot pass (fire-and-forget) and arms the periodic sweep timer. */
  start(): void {
    if (this.disposed) return;
    if (this.timer === null) {
      this.timer = setInterval(() => {
        if (!this.disposed) void this.runOnce();
      }, this.sweepIntervalMs);
      this.timer.unref?.();
    }
    void this.runOnce();
  }

  /**
   * Executes one single-flight sweep pass. Concurrent callers receive the
   * in-flight result without overlapping filesystem walks.
   */
  runOnce(): Promise<TempSweepResult> {
    if (this.disposed) return Promise.resolve(EMPTY_SWEEP_RESULT);
    if (this.running !== null) return this.running;
    this.running = sweepTempRoot(this.opts)
      .then((res) => {
        if (!this.disposed) this.opts.onSwept?.(res);
        return res;
      })
      .catch(() => EMPTY_SWEEP_RESULT)
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
