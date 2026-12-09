/**
 * Fleet git-bundle member engine and local dispatcher helpers (Phase 6).
 * Pure Node — zero Electron imports — shared between desktop `FleetServer`
 * and `host-lite` `adapters-node.ts`.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isFilesystemRootPath } from "./fleet";
import {
  bundleTooLargeReason,
  FLEET_GIT_BUNDLE_CHUNK_BYTES,
  FLEET_GIT_BUNDLE_MAX_BYTES,
  FLEET_GIT_SYNC_REF_PREFIX,
  FLEET_GIT_TRANSFER_IDLE_MS,
  isSafeInitRepoName,
  isSafeSyncId,
  isValidGitSha,
  sanitizeLocalPullBranchName,
  type FleetGitBundlePullAbortRequest,
  type FleetGitBundlePullChunkOutcome,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePullStartOutcome,
  type FleetGitBundlePullStartRequest,
  type FleetGitBundlePushChunkOutcome,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishOutcome,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePushStartOutcome,
  type FleetGitBundlePushStartRequest,
} from "./fleet-git-sync";
import { git, refArg, type GitOptions } from "./git";

const GIT_BUNDLE_TIMEOUT_MS = 60_000;
const GIT_PROBE_TIMEOUT_MS = 10_000;
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export type FleetGitRunner = (cwd: string, args: string[], options?: GitOptions) => Promise<string>;

export interface FleetGitBundleServiceOptions {
  /** Override max bundle bytes (defaults to FLEET_GIT_BUNDLE_MAX_BYTES = 32 MiB). */
  maxBytes?: number;
  /** Override pull chunk size in bytes (defaults to FLEET_GIT_BUNDLE_CHUNK_BYTES = 1 MiB). */
  chunkBytes?: number;
  /** Override transfer idle expiry in ms (defaults to FLEET_GIT_TRANSFER_IDLE_MS = 60 s). */
  idleMs?: number;
  /** Override temp root directory (defaults to os.tmpdir()). */
  tmpDir?: string;
  /** Optional git runner override for testing. */
  runGit?: FleetGitRunner;
}

export interface FleetGitPushFinishContext {
  /** Resolve and authorize `projectCwd` for existing-repo push (returns resolved path or null/throw). */
  resolveProjectDir?: (projectCwd: string) => string | null;
  /** Declared `fleetProjectRoots` used when `initRepoName` is set. */
  projectRoots?: readonly string[];
  /** Register a newly initialized project directory when `initRepoName` is set. */
  addProject?: (projectCwd: string) => Promise<void> | void;
}

interface PushTransfer {
  ownerId: string;
  projectCwd: string;
  syncId: string;
  initRepoName: string | null;
  expectedBytes: number;
  receivedBytes: number;
  nextSeq: number;
  tempDir: string;
  bundlePath: string;
  fd: number | null;
  timer: NodeJS.Timeout;
}

interface PullTransfer {
  ownerId: string;
  tempDir: string;
  bundlePath: string;
  fd: number | null;
  totalBytes: number;
  offset: number;
  nextSeq: number;
  timer: NodeJS.Timeout;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function safeCleanupDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

function safeCloseFd(fd: number | null): void {
  if (fd === null) return;
  try {
    fs.closeSync(fd);
  } catch {
    // Already closed.
  }
}

function makeTempBundleDir(baseTmpDir: string): string {
  fs.mkdirSync(baseTmpDir, { recursive: true });
  return fs.mkdtempSync(path.join(baseTmpDir, "omp-ui-git-sync-"));
}

function hasSubmodulesFile(repoDir: string): boolean {
  try {
    return fs.existsSync(path.join(repoDir, ".gitmodules"));
  } catch {
    return false;
  }
}

function decodeBase64Chunk(data: string): Buffer | null {
  if (data.length === 0 || data.length % 4 !== 0 || !BASE64_STRICT_RE.test(data)) return null;
  const buf = Buffer.from(data, "base64");
  if (buf.length === 0) return null;
  return buf;
}

/**
 * Parses `git bundle unbundle` / `git bundle list-heads` stdout lines (`<sha> <ref>`).
 * Returns the preferred commit SHA (preferring `HEAD`, then `refs/heads/*`, then first valid line).
 */
function parseUnbundleOutput(stdout: string): { sha: string; refName: string } | null {
  let first: { sha: string; refName: string } | null = null;
  let headsMatch: { sha: string; refName: string } | null = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = /^([0-9a-f]{40,64})\s+(.+)$/i.exec(line);
    if (!match) continue;
    const entry = { sha: match[1]!.toLowerCase(), refName: match[2]!.trim() };
    if (entry.refName === "HEAD") return entry;
    if (headsMatch === null && entry.refName.startsWith("refs/heads/")) headsMatch = entry;
    if (first === null) first = entry;
  }
  return headsMatch ?? first;
}

/**
 * Resolves whether `ancestor` is an ancestor commit of `descendant` in `cwd`.
 */
async function isAncestorCommit(
  cwd: string,
  ancestor: string,
  descendant: string,
  runGit: FleetGitRunner,
): Promise<boolean> {
  try {
    await runGit(cwd, ["merge-base", "--is-ancestor", refArg(ancestor), refArg(descendant)], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a git rev to its full commit SHA in `cwd`, or null if missing.
 */
async function resolveCommitSha(
  cwd: string,
  rev: string,
  runGit: FleetGitRunner,
): Promise<string | null> {
  try {
    const out = await runGit(cwd, ["rev-parse", "--verify", "--quiet", `${refArg(rev)}^{commit}`], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    });
    const sha = out.trim().toLowerCase();
    return isValidGitSha(sha) ? sha : null;
  } catch {
    return null;
  }
}

/**
 * Counts dirty entries in a git worktree via `git status --porcelain`.
 */
async function countDirtyEntries(cwd: string, runGit: FleetGitRunner): Promise<number> {
  const out = await runGit(cwd, ["status", "--porcelain"], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
  if (out.trim() === "") return 0;
  return out
    .split(/\r?\n/)
    .filter((line) => line.length > 0).length;
}

/**
 * Creates a dangling snapshot commit capturing tracked + untracked uncommitted
 * worktree changes without modifying the working tree or index.
 * Falls back to `HEAD` when the working tree is clean.
 */
async function snapshotWipCommit(cwd: string, runGit: FleetGitRunner): Promise<string> {
  const headSha = await resolveCommitSha(cwd, "HEAD", runGit);
  if (headSha === null) {
    throw new Error("repository has no HEAD commit to snapshot");
  }
  const dirtyCount = await countDirtyEntries(cwd, runGit);
  if (dirtyCount === 0) return headSha;

  // First try `git stash create` for tracked staged/unstaged changes; if there are
  // untracked non-ignored files too, snapshot via a temporary index file so both
  // tracked modifications and untracked files are captured without mutating worktree/index.
  const untrackedOut = await runGit(
    cwd,
    ["ls-files", "--others", "--exclude-standard"],
    { timeoutMs: GIT_PROBE_TIMEOUT_MS },
  );
  const hasUntracked = untrackedOut.trim().length > 0;

  if (!hasUntracked) {
    const stashSha = (await runGit(cwd, ["stash", "create", "omp-ui fleet wip snapshot"], {
      timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
    })).trim();
    if (isValidGitSha(stashSha)) {
      return stashSha.toLowerCase();
    }
    return headSha;
  }

  // Snapshot tracked + untracked files using an isolated temporary GIT_INDEX_FILE.
  const tmpDir = makeTempBundleDir(os.tmpdir());
  const tmpIndex = path.join(tmpDir, "index");
  try {
    const env = { GIT_INDEX_FILE: tmpIndex };
    await runGit(cwd, ["read-tree", headSha], { timeoutMs: GIT_PROBE_TIMEOUT_MS, env });
    await runGit(cwd, ["add", "-A"], { timeoutMs: GIT_BUNDLE_TIMEOUT_MS, env });
    const treeSha = (await runGit(cwd, ["write-tree"], { timeoutMs: GIT_PROBE_TIMEOUT_MS, env })).trim();
    const headTreeSha = (await runGit(cwd, ["rev-parse", `${headSha}^{tree}`], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    })).trim();
    if (treeSha === headTreeSha) return headSha;
    const commitSha = (
      await runGit(
        cwd,
        [
          "-c",
          "user.name=omp-ui",
          "-c",
          "user.email=omp-ui@local",
          "commit-tree",
          treeSha,
          "-p",
          headSha,
          "-m",
          "omp-ui fleet wip snapshot",
        ],
        { timeoutMs: GIT_PROBE_TIMEOUT_MS },
      )
    ).trim();
    if (!isValidGitSha(commitSha)) {
      throw new Error("failed to create WIP snapshot commit");
    }
    return commitSha.toLowerCase();
  } finally {
    safeCleanupDir(tmpDir);
  }
}

/**
 * Picks the first free `<root>/<initRepoName>` across declared non-root `projectRoots`.
 */
function pickFreeInitDestination(
  projectRoots: readonly string[],
  initRepoName: string,
): { ok: true; dest: string } | { ok: false; reason: string } {
  if (projectRoots.length === 0) {
    return { ok: false, reason: "no project roots are declared on this machine" };
  }
  for (const root of projectRoots) {
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (isFilesystemRootPath(realRoot)) continue;
    const candidate = path.join(realRoot, initRepoName);
    if (!fs.existsSync(candidate)) {
      return { ok: true, dest: candidate };
    }
  }
  return {
    ok: false,
    reason: `every declared project root already holds a directory named ${initRepoName}`,
  };
}

/**
 * Member-side git-bundle transfer engine shared between desktop `FleetServer`
 * and `host-lite` `adapters-node.ts`.
 */
export class FleetGitBundleService {
  readonly #maxBytes: number;
  readonly #chunkBytes: number;
  readonly #idleMs: number;
  readonly #tmpDir: string;
  readonly #runGit: FleetGitRunner;
  readonly #pushes = new Map<string, PushTransfer>();
  readonly #pulls = new Map<string, PullTransfer>();

  constructor(options: FleetGitBundleServiceOptions = {}) {
    this.#maxBytes = options.maxBytes ?? FLEET_GIT_BUNDLE_MAX_BYTES;
    this.#chunkBytes = options.chunkBytes ?? FLEET_GIT_BUNDLE_CHUNK_BYTES;
    this.#idleMs = options.idleMs ?? FLEET_GIT_TRANSFER_IDLE_MS;
    this.#tmpDir = options.tmpDir ?? os.tmpdir();
    this.#runGit = options.runGit ?? git;
  }

  /** True when `projectCwd` holds commit `sha`. Refuses invalid SHA formats cleanly. */
  async hasCommit(projectCwd: string, sha: string): Promise<boolean> {
    if (!isValidGitSha(sha)) return false;
    try {
      await this.#runGit(projectCwd, ["cat-file", "-e", `${refArg(sha)}^{commit}`], {
        timeoutMs: GIT_PROBE_TIMEOUT_MS,
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Begins a chunked push of a git bundle into a member-local temp file. */
  pushStart(
    ownerId: string,
    req: FleetGitBundlePushStartRequest,
  ): FleetGitBundlePushStartOutcome {
    if (!isSafeSyncId(req.syncId)) {
      return { status: "refused", reason: "invalid syncId" };
    }
    if (req.initRepoName !== undefined && req.initRepoName !== null && !isSafeInitRepoName(req.initRepoName)) {
      return { status: "refused", reason: "invalid initRepoName" };
    }
    if (!Number.isInteger(req.totalBytes) || req.totalBytes <= 0) {
      return { status: "refused", reason: "totalBytes must be a positive integer" };
    }
    if (req.totalBytes > this.#maxBytes) {
      return { status: "refused", reason: bundleTooLargeReason(req.totalBytes, this.#maxBytes) };
    }

    const transferId = crypto.randomUUID();
    const tempDir = makeTempBundleDir(this.#tmpDir);
    const bundlePath = path.join(tempDir, "incoming.bundle");
    let fd: number | null = null;
    try {
      fd = fs.openSync(bundlePath, "wx", 0o600);
    } catch (err) {
      safeCleanupDir(tempDir);
      return { status: "refused", reason: `failed to stage bundle file: ${errorMessage(err)}` };
    }

    const transfer: PushTransfer = {
      ownerId,
      projectCwd: req.projectCwd,
      syncId: req.syncId,
      initRepoName: req.initRepoName ?? null,
      expectedBytes: req.totalBytes,
      receivedBytes: 0,
      nextSeq: 0,
      tempDir,
      bundlePath,
      fd,
      timer: this.#armTimer(() => this.#dropPush(transferId)),
    };
    this.#pushes.set(transferId, transfer);
    return { status: "accepted", transferId };
  }

  /** Appends one ordered base64 chunk to an open push transfer. */
  pushChunk(
    ownerId: string,
    req: FleetGitBundlePushChunkRequest,
  ): FleetGitBundlePushChunkOutcome {
    const transfer = this.#pushes.get(req.transferId);
    if (!transfer || transfer.ownerId !== ownerId) {
      return { status: "refused", reason: "unknown or expired git bundle transfer" };
    }
    if (req.seq !== transfer.nextSeq) {
      return {
        status: "refused",
        reason: `unexpected chunk sequence ${req.seq} (expected ${transfer.nextSeq})`,
      };
    }
    const bytes = decodeBase64Chunk(req.data);
    if (bytes === null) {
      return { status: "refused", reason: "chunk data is not valid base64" };
    }
    if (bytes.length > this.#chunkBytes) {
      return {
        status: "refused",
        reason: `chunk exceeds maximum size of ${this.#chunkBytes} bytes`,
      };
    }
    const nextTotal = transfer.receivedBytes + bytes.length;
    if (nextTotal > this.#maxBytes) {
      this.#dropPush(req.transferId);
      return { status: "refused", reason: bundleTooLargeReason(nextTotal, this.#maxBytes) };
    }
    if (transfer.fd === null) {
      this.#dropPush(req.transferId);
      return { status: "refused", reason: "bundle staging handle is closed" };
    }
    try {
      fs.writeSync(transfer.fd, bytes);
    } catch (err) {
      this.#dropPush(req.transferId);
      return { status: "refused", reason: `failed to write bundle chunk: ${errorMessage(err)}` };
    }
    transfer.receivedBytes = nextTotal;
    transfer.nextSeq += 1;
    this.#resetPushTimer(req.transferId, transfer);
    return { status: "accepted" };
  }

  /**
   * Finalizes a push transfer: unbundles into `refs/omp-ui/sync/<syncId>` without
   * touching any existing local branch, OR when `initRepoName` was requested,
   * initializes a new repo under the first free declared non-root project root,
   * unbundles, checks out the commit, and calls `ctx.addProject(dest)`.
   */
  async pushFinish(
    ownerId: string,
    req: FleetGitBundlePushFinishRequest,
    ctx: FleetGitPushFinishContext = {},
  ): Promise<FleetGitBundlePushFinishOutcome> {
    const transfer = this.#pushes.get(req.transferId);
    if (!transfer || transfer.ownerId !== ownerId) {
      return { status: "refused", reason: "unknown or expired git bundle transfer" };
    }
    this.#pushes.delete(req.transferId);
    clearTimeout(transfer.timer);
    safeCloseFd(transfer.fd);
    transfer.fd = null;

    try {
      if (transfer.receivedBytes === 0) {
        return { status: "refused", reason: "git bundle transfer is empty" };
      }

      const syncRef = `${FLEET_GIT_SYNC_REF_PREFIX}${transfer.syncId}`;

      if (transfer.initRepoName !== null) {
        const picked = pickFreeInitDestination(ctx.projectRoots ?? [], transfer.initRepoName);
        if (!picked.ok) {
          return { status: "refused", reason: picked.reason };
        }
        const dest = picked.dest;
        let createdDest = false;
        try {
          fs.mkdirSync(dest, { recursive: false });
          createdDest = true;
          await this.#runGit(dest, ["init"], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
          const unbundleOut = await this.#runGit(dest, ["bundle", "unbundle", transfer.bundlePath], {
            timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
          });
          const parsed = parseUnbundleOutput(unbundleOut);
          if (parsed === null) {
            throw new Error("git bundle contained no commits");
          }
          await this.#runGit(dest, ["update-ref", refArg(syncRef), parsed.sha], {
            timeoutMs: GIT_PROBE_TIMEOUT_MS,
          });
          // Create a local branch from the bundle's head name when available (default "main") and check it out.
          const branchName =
            parsed.refName.startsWith("refs/heads/") && sanitizeLocalPullBranchName(parsed.refName) !== null
              ? sanitizeLocalPullBranchName(parsed.refName)!
              : "main";
          await this.#runGit(dest, ["checkout", "-B", refArg(branchName), parsed.sha], {
            timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
          });
          if (ctx.addProject) {
            await ctx.addProject(dest);
          }
          return {
            status: "accepted",
            ref: syncRef,
            sha: parsed.sha,
            projectCwd: dest,
            hasSubmodules: hasSubmodulesFile(dest),
          };
        } catch (err) {
          if (createdDest) safeCleanupDir(dest);
          return { status: "refused", reason: `failed to initialize repo from bundle: ${errorMessage(err)}` };
        }
      }

      // Existing repository path: unbundle into `refs/omp-ui/sync/<syncId>` only.
      const resolvedCwd = ctx.resolveProjectDir ? ctx.resolveProjectDir(transfer.projectCwd) : transfer.projectCwd;
      if (resolvedCwd === null || resolvedCwd === "") {
        return { status: "refused", reason: "project directory is not registered or accessible on this machine" };
      }

      const unbundleOut = await this.#runGit(
        resolvedCwd,
        ["bundle", "unbundle", transfer.bundlePath],
        { timeoutMs: GIT_BUNDLE_TIMEOUT_MS },
      );
      const parsed = parseUnbundleOutput(unbundleOut);
      if (parsed === null) {
        return { status: "refused", reason: "git bundle contained no commits" };
      }
      await this.#runGit(resolvedCwd, ["update-ref", refArg(syncRef), parsed.sha], {
        timeoutMs: GIT_PROBE_TIMEOUT_MS,
      });

      return {
        status: "accepted",
        ref: syncRef,
        sha: parsed.sha,
        projectCwd: resolvedCwd,
        hasSubmodules: hasSubmodulesFile(resolvedCwd),
      };
    } catch (err) {
      return { status: "refused", reason: `failed to unbundle git bundle: ${errorMessage(err)}` };
    } finally {
      safeCleanupDir(transfer.tempDir);
    }
  }

  /**
   * Prepares a bundle on the member for pull-back from `req.worktreePath`.
   * Counts dirty files, optionally snapshots uncommitted edits without touching
   * the working tree, creates a delta or full bundle, enforces maxBytes, and opens
   * a chunked pull transfer.
   */
  async pullStart(
    ownerId: string,
    req: FleetGitBundlePullStartRequest,
  ): Promise<FleetGitBundlePullStartOutcome> {
    const worktreePath = req.worktreePath;
    let tempDir: string | null = null;
    try {
      const dirtyCount = await countDirtyEntries(worktreePath, this.#runGit);
      const hasSubmodules = hasSubmodulesFile(worktreePath);

      let targetSha: string | null;
      let resolvedBranch = req.branch;
      if (req.includeDirty === true && dirtyCount > 0) {
        targetSha = await snapshotWipCommit(worktreePath, this.#runGit);
      } else {
        targetSha = await resolveCommitSha(worktreePath, req.branch, this.#runGit);
        if (targetSha === null) {
          targetSha = await resolveCommitSha(worktreePath, "HEAD", this.#runGit);
          resolvedBranch = "HEAD";
        }
      }
      if (targetSha === null) {
        return { status: "refused", reason: `cannot resolve commit for "${req.branch}"` };
      }

      // Create a temporary ref pointing to targetSha so `git bundle create` always gets a named ref
      // (git bundle create rejects bare SHAs in some versions when not referenced).
      const bundleRef = `refs/omp-ui/sync/pull-${crypto.randomUUID().slice(0, 12)}`;
      tempDir = makeTempBundleDir(this.#tmpDir);
      const bundlePath = path.join(tempDir, "outgoing.bundle");

      await this.#runGit(worktreePath, ["update-ref", bundleRef, targetSha], {
        timeoutMs: GIT_PROBE_TIMEOUT_MS,
      });
      try {
        let baseSha: string | null = null;
        if (req.baseRef !== null) {
          const candidateBase = await resolveCommitSha(worktreePath, req.baseRef, this.#runGit);
          if (
            candidateBase !== null &&
            candidateBase !== targetSha &&
            (await isAncestorCommit(worktreePath, candidateBase, targetSha, this.#runGit))
          ) {
            baseSha = candidateBase;
          }
        }

        if (baseSha !== null) {
          await this.#runGit(
            worktreePath,
            ["bundle", "create", bundlePath, `${baseSha}..${bundleRef}`],
            { timeoutMs: GIT_BUNDLE_TIMEOUT_MS },
          );
        } else {
          await this.#runGit(worktreePath, ["bundle", "create", bundlePath, bundleRef], {
            timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
          });
        }
      } finally {
        try {
          await this.#runGit(worktreePath, ["update-ref", "-d", bundleRef], {
            timeoutMs: GIT_PROBE_TIMEOUT_MS,
          });
        } catch {
          // Best-effort ref cleanup.
        }
      }

      const stat = fs.statSync(bundlePath);
      const totalBytes = stat.size;
      if (totalBytes <= 0) {
        safeCleanupDir(tempDir);
        return { status: "refused", reason: "git bundle produced no data" };
      }
      if (totalBytes > this.#maxBytes) {
        safeCleanupDir(tempDir);
        return { status: "refused", reason: bundleTooLargeReason(totalBytes, this.#maxBytes) };
      }

      const fd = fs.openSync(bundlePath, "r");
      const transferId = crypto.randomUUID();
      const transfer: PullTransfer = {
        ownerId,
        tempDir,
        bundlePath,
        fd,
        totalBytes,
        offset: 0,
        nextSeq: 0,
        timer: this.#armTimer(() => this.#dropPull(transferId)),
      };
      this.#pulls.set(transferId, transfer);

      return {
        status: "accepted",
        transferId,
        totalBytes,
        headSha: targetSha,
        branch: resolvedBranch,
        dirtyCount,
        hasSubmodules,
      };
    } catch (err) {
      if (tempDir !== null) safeCleanupDir(tempDir);
      return { status: "refused", reason: `failed to create git bundle: ${errorMessage(err)}` };
    }
  }

  /** Reads the next base64 chunk from an open pull transfer; cleans up when `done`. */
  pullChunk(
    ownerId: string,
    req: FleetGitBundlePullChunkRequest,
  ): FleetGitBundlePullChunkOutcome {
    const transfer = this.#pulls.get(req.transferId);
    if (!transfer || transfer.ownerId !== ownerId) {
      return { status: "refused", reason: "unknown or expired git bundle transfer" };
    }
    if (transfer.fd === null) {
      this.#dropPull(req.transferId);
      return { status: "refused", reason: "bundle file handle is closed" };
    }

    const remaining = transfer.totalBytes - transfer.offset;
    const toRead = Math.min(this.#chunkBytes, Math.max(0, remaining));
    const buf = Buffer.allocUnsafe(toRead);
    let bytesRead = 0;
    try {
      bytesRead = toRead > 0 ? fs.readSync(transfer.fd, buf, 0, toRead, transfer.offset) : 0;
    } catch (err) {
      this.#dropPull(req.transferId);
      return { status: "refused", reason: `failed to read bundle chunk: ${errorMessage(err)}` };
    }

    const seq = transfer.nextSeq;
    transfer.offset += bytesRead;
    transfer.nextSeq += 1;
    const done = transfer.offset >= transfer.totalBytes || bytesRead === 0;
    const data = buf.subarray(0, bytesRead).toString("base64");

    if (done) {
      this.#dropPull(req.transferId);
    } else {
      this.#resetPullTimer(req.transferId, transfer);
    }

    return { status: "chunk", seq, data, done };
  }

  /** Aborts an open pull transfer and removes its temporary bundle file. */
  pullAbort(ownerId: string, req: FleetGitBundlePullAbortRequest): void {
    const transfer = this.#pulls.get(req.transferId);
    if (!transfer || transfer.ownerId !== ownerId) return;
    this.#dropPull(req.transferId);
  }

  /** Cleans up all active transfers belonging to a disconnected peer/owner. */
  cleanupOwner(ownerId: string): void {
    for (const [id, transfer] of this.#pushes) {
      if (transfer.ownerId === ownerId) this.#dropPush(id);
    }
    for (const [id, transfer] of this.#pulls) {
      if (transfer.ownerId === ownerId) this.#dropPull(id);
    }
  }

  /** Disposes all active push and pull transfers, closing handles, clearing timers, and removing temp files. */
  dispose(): void {
    for (const id of [...this.#pushes.keys()]) this.#dropPush(id);
    for (const id of [...this.#pulls.keys()]) this.#dropPull(id);
  }

  #armTimer(onExpire: () => void): NodeJS.Timeout {
    const timer = setTimeout(onExpire, this.#idleMs);
    timer.unref();
    return timer;
  }

  #resetPushTimer(transferId: string, transfer: PushTransfer): void {
    clearTimeout(transfer.timer);
    transfer.timer = this.#armTimer(() => this.#dropPush(transferId));
  }

  #resetPullTimer(transferId: string, transfer: PullTransfer): void {
    clearTimeout(transfer.timer);
    transfer.timer = this.#armTimer(() => this.#dropPull(transferId));
  }

  #dropPush(transferId: string): void {
    const transfer = this.#pushes.get(transferId);
    if (!transfer) return;
    this.#pushes.delete(transferId);
    clearTimeout(transfer.timer);
    safeCloseFd(transfer.fd);
    transfer.fd = null;
    safeCleanupDir(transfer.tempDir);
  }

  #dropPull(transferId: string): void {
    const transfer = this.#pulls.get(transferId);
    if (!transfer) return;
    this.#pulls.delete(transferId);
    clearTimeout(transfer.timer);
    safeCloseFd(transfer.fd);
    transfer.fd = null;
    safeCleanupDir(transfer.tempDir);
  }
}

// ── Local dispatcher helpers ────────────────────────────────────────────────

export interface CreateLocalGitBundleOptions {
  maxBytes?: number;
  tmpDir?: string;
  runGit?: FleetGitRunner;
}

/**
 * Creates a temporary git bundle in `cwd` containing `targetSha` (as a delta
 * `<memberHeadSha>..<targetSha>` when `memberHeadSha` is a strict ancestor of
 * `targetSha`, otherwise a full bundle of `targetSha`). Enforces the 32 MiB cap.
 */
export async function createLocalGitBundle(
  cwd: string,
  targetSha: string,
  memberHeadSha: string | null,
  options: CreateLocalGitBundleOptions = {},
): Promise<{ bundlePath: string; totalBytes: number; cleanup: () => void }> {
  const maxBytes = options.maxBytes ?? FLEET_GIT_BUNDLE_MAX_BYTES;
  const runGit = options.runGit ?? git;
  if (!isValidGitSha(targetSha)) {
    throw new Error(`invalid target commit SHA: ${targetSha}`);
  }
  const tempDir = makeTempBundleDir(options.tmpDir ?? os.tmpdir());
  const bundlePath = path.join(tempDir, "outbound.bundle");
  const bundleRef = `refs/omp-ui/sync/push-${crypto.randomUUID().slice(0, 12)}`;
  const cleanup = (): void => safeCleanupDir(tempDir);

  try {
    await runGit(cwd, ["update-ref", bundleRef, targetSha], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
    try {
      let useDelta = false;
      if (memberHeadSha !== null && isValidGitSha(memberHeadSha) && memberHeadSha.toLowerCase() !== targetSha.toLowerCase()) {
        useDelta = await isAncestorCommit(cwd, memberHeadSha, targetSha, runGit);
      }
      if (useDelta) {
        await runGit(cwd, ["bundle", "create", bundlePath, `${memberHeadSha}..${bundleRef}`], {
          timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
        });
      } else {
        await runGit(cwd, ["bundle", "create", bundlePath, bundleRef], {
          timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
        });
      }
    } finally {
      try {
        await runGit(cwd, ["update-ref", "-d", bundleRef], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
      } catch {
        // Best-effort ref cleanup.
      }
    }

    const totalBytes = fs.statSync(bundlePath).size;
    if (totalBytes <= 0) {
      cleanup();
      throw new Error("git bundle produced no data");
    }
    if (totalBytes > maxBytes) {
      cleanup();
      throw new Error(bundleTooLargeReason(totalBytes, maxBytes));
    }
    return { bundlePath, totalBytes, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/**
 * Snapshots uncommitted local working-tree changes in `cwd` into a dangling
 * commit SHA without mutating the working tree or index. Returns `HEAD` when clean.
 */
export async function snapshotLocalWipCommit(
  cwd: string,
  runGit: FleetGitRunner = git,
): Promise<string> {
  return snapshotWipCommit(cwd, runGit);
}

/**
 * Unbundles `bundlePath` into `localCheckout` and creates or fast-forwards
 * `refs/heads/<localBranch>`. Refuses non-fast-forward overwrites when
 * `refs/heads/<localBranch>` already exists and has diverged.
 */
export async function unbundlePulledBranch(
  localCheckout: string,
  bundlePath: string,
  localBranch: string,
  runGit: FleetGitRunner = git,
): Promise<{ headSha: string }> {
  const safeBranch = sanitizeLocalPullBranchName(localBranch);
  if (safeBranch === null) {
    throw new Error(`invalid local branch name: "${localBranch}"`);
  }
  const fullRef = `refs/heads/${safeBranch}`;

  const unbundleOut = await runGit(localCheckout, ["bundle", "unbundle", bundlePath], {
    timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
  });
  const parsed = parseUnbundleOutput(unbundleOut);
  if (parsed === null) {
    throw new Error("pulled git bundle contained no commits");
  }

  const existingSha = await resolveCommitSha(localCheckout, fullRef, runGit);
  if (existingSha !== null && existingSha !== parsed.sha) {
    const canFastForward = await isAncestorCommit(localCheckout, existingSha, parsed.sha, runGit);
    if (!canFastForward) {
      throw new Error(
        `local branch "${safeBranch}" already exists and has diverged (${existingSha.slice(0, 8)} vs ${parsed.sha.slice(0, 8)}); choose a different branch name`,
      );
    }
  }

  if (existingSha !== parsed.sha) {
    await runGit(localCheckout, ["update-ref", refArg(fullRef), parsed.sha], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    });
  }
  return { headSha: parsed.sha };
}
