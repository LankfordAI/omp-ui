/**
 * Session handoff git helpers (issue #1858): pure Node/TS, zero Electron.
 * Preflight a target checkout, materialize a received worktree branch plus
 * dirty carry, roll it back on failure, and clean temporary sync refs.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  FLEET_GIT_BUNDLE_MAX_BYTES,
  FLEET_GIT_SYNC_REF_PREFIX,
  isSafeSyncId,
  isValidGitSha,
  sanitizeLocalPullBranchName,
} from "./fleet-git-sync";
import { git, refArg, type GitOptions } from "./git";
import type { FleetGitRunner } from "./fleet-git-bundle";
import type { SessionWorktree } from "./types";
import {
  addWorktree,
  addWorktreeForBranch,
  mintWorktreePath,
  removeWorktree,
} from "./worktree";

const GIT_PROBE_TIMEOUT_MS = 10_000;
const GIT_BUNDLE_TIMEOUT_MS = 60_000;
const SUBMODULE_WARNING = "submodules are not carried; run git submodule update --init in the new worktree if needed";

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function runner(runGit?: FleetGitRunner): FleetGitRunner {
  return runGit ?? ((cwd, args, options?: GitOptions) => git(cwd, args, options));
}

async function resolveCommit(cwd: string, rev: string, run: FleetGitRunner): Promise<string | null> {
  try {
    const out = await run(cwd, ["rev-parse", "--verify", "--quiet", `${refArg(rev)}^{commit}`], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    });
    const sha = out.trim().toLowerCase();
    return isValidGitSha(sha) ? sha : null;
  } catch {
    return null;
  }
}

async function isAncestor(cwd: string, ancestor: string, descendant: string, run: FleetGitRunner): Promise<boolean> {
  try {
    await run(cwd, ["merge-base", "--is-ancestor", refArg(ancestor), refArg(descendant)], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}

/** True when `branch` is checked out in any worktree of `projectCwd`. */
async function branchCheckedOut(projectCwd: string, branch: string, run: FleetGitRunner): Promise<string | null> {
  let out: string;
  try {
    out = await run(projectCwd, ["worktree", "list", "--porcelain"], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
  } catch {
    return null;
  }
  let currentPath: string | null = null;
  const wantedRef = `refs/heads/${branch}`;
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length);
    } else if (line.startsWith("branch ") && line.slice("branch ".length) === wantedRef) {
      return currentPath ?? "(unknown worktree)";
    }
  }
  return null;
}

export async function preflightHandoffWorktree(
  projectCwd: string,
  branch: string | null,
  branchSha: string | null,
  worktreesRoot: string,
  runGit?: FleetGitRunner,
): Promise<{ ok: true; worktreePath: string | null } | { ok: false; reason: string }> {
  const run = runner(runGit);
  try {
    await run(projectCwd, ["rev-parse", "--show-toplevel"], { timeoutMs: GIT_PROBE_TIMEOUT_MS });
  } catch {
    return { ok: false, reason: `${projectCwd} is not a git checkout` };
  }
  if (branch === null) return { ok: true, worktreePath: null };
  const safeBranch = sanitizeLocalPullBranchName(branch);
  if (safeBranch === null) return { ok: false, reason: `invalid target branch "${branch}"` };
  if (branchSha === null || !isValidGitSha(branchSha)) {
    return { ok: false, reason: `branch SHA is required for target branch "${safeBranch}"` };
  }
  const wantedSha = branchSha.toLowerCase();
  const targetSha = await resolveCommit(projectCwd, `refs/heads/${safeBranch}`, run);
  if (targetSha !== null && targetSha !== wantedSha) {
    // Before transfer the source commit may be absent on the target; ancestry
    // cannot be judged yet, so defer divergence refusal until materialize
    // runs after the session bundle lands. Once both objects exist, refuse a
    // non-fast-forward target branch.
    const wantedObject = await resolveCommit(projectCwd, wantedSha, run);
    if (wantedObject !== null) {
      const targetIsAncestor = await isAncestor(projectCwd, targetSha, wantedSha, run);
      if (!targetIsAncestor) {
        return { ok: false, reason: `target branch "${safeBranch}" already has commits the source lacks` };
      }
    }
  }
  const checkedOut = await branchCheckedOut(projectCwd, safeBranch, run);
  if (checkedOut !== null) {
    return { ok: false, reason: `target branch "${safeBranch}" is checked out in ${checkedOut}` };
  }
  const worktreePath = mintWorktreePath(worktreesRoot, projectCwd, safeBranch);
  if (fs.existsSync(worktreePath)) {
    return { ok: false, reason: `worktree path already exists: ${worktreePath}` };
  }
  return { ok: true, worktreePath };
}

export interface MaterializedHandoffWorktree {
  worktree: SessionWorktree;
  appliedDirty: boolean;
  warnings: string[];
  rollback: () => Promise<void>;
}

export async function materializeHandoffWorktree(params: {
  projectCwd: string;
  worktreesRoot: string;
  branch: string;
  base: string | null;
  baseSha: string | null;
  branchSha: string;
  headSha: string;
  dirtyCount: number;
  syncId: string;
  baseSyncId: string | null;
  runGit?: FleetGitRunner;
}): Promise<{ ok: true; materialized: MaterializedHandoffWorktree } | { ok: false; reason: string }> {
  const run = runner(params.runGit);
  if (!isSafeSyncId(params.syncId)) return { ok: false, reason: "invalid sync id" };
  if (params.baseSyncId !== null && !isSafeSyncId(params.baseSyncId)) {
    return { ok: false, reason: "invalid base sync id" };
  }
  const safeBranch = sanitizeLocalPullBranchName(params.branch);
  if (safeBranch === null) return { ok: false, reason: `invalid branch "${params.branch}"` };
  if (!isValidGitSha(params.branchSha) || !isValidGitSha(params.headSha)) {
    return { ok: false, reason: "invalid handoff commit SHA" };
  }
  const branchSha = params.branchSha.toLowerCase();
  const headSha = params.headSha.toLowerCase();

  // Verify the session bundle landed and its head matches the finish spec.
  const syncRef = `${FLEET_GIT_SYNC_REF_PREFIX}${params.syncId}`;
  const syncSha = await resolveCommit(params.projectCwd, syncRef, run);
  if (syncSha === null || syncSha !== headSha) {
    return { ok: false, reason: "session git bundle sync ref is missing or does not match the head SHA" };
  }
  if (params.baseSha !== null || params.baseSyncId !== null) {
    if (params.baseSha === null || !isValidGitSha(params.baseSha)) {
      return { ok: false, reason: "base commit SHA is required for base bundle" };
    }
    const baseSha = params.baseSha.toLowerCase();
    const baseObject = await resolveCommit(params.projectCwd, baseSha, run);
    if (baseObject === null) return { ok: false, reason: "base commit object is missing on the target" };
    if (params.baseSyncId !== null) {
      const baseSyncRef = `${FLEET_GIT_SYNC_REF_PREFIX}${params.baseSyncId}`;
      const baseSyncSha = await resolveCommit(params.projectCwd, baseSyncRef, run);
      if (baseSyncSha === null) return { ok: false, reason: "base git bundle sync ref is missing" };
      if (baseSyncSha !== baseSha) {
        return { ok: false, reason: "base git bundle sync ref does not match the base commit SHA" };
      }
    }
  }

  const preflight = await preflightHandoffWorktree(
    params.projectCwd,
    safeBranch,
    branchSha,
    params.worktreesRoot,
    run,
  );
  if (!preflight.ok) return preflight;
  const worktreePath = preflight.worktreePath;
  if (worktreePath === null) return { ok: false, reason: "worktree path was not resolved" };

  const priorSha = await resolveCommit(params.projectCwd, `refs/heads/${safeBranch}`, run);
  const branchExisted = priorSha !== null;
  let rolledBack = false;

  const rollback = async (): Promise<void> => {
    if (rolledBack) return;
    rolledBack = true;
    try {
      // The carried dirty patch is discarded on rollback. removeWorktree's
      // default path removes dirty checkouts with --force and prunes stale
      // metadata if git refuses, so the normal dirty case leaves no checkout
      // registered when the branch ref is restored or deleted.
      await removeWorktree(params.projectCwd, worktreePath, { requireClean: false });
    } catch {
      // Best-effort: continue restoring the branch ref.
    }
    try {
      if (branchExisted && priorSha !== null) {
        await run(params.projectCwd, ["update-ref", `refs/heads/${safeBranch}`, priorSha], {
          timeoutMs: GIT_PROBE_TIMEOUT_MS,
        });
      } else {
        await run(params.projectCwd, ["branch", "-D", refArg(safeBranch)], {
          timeoutMs: GIT_PROBE_TIMEOUT_MS,
        });
      }
    } catch {
      // Best-effort rollback; never mask the primary error.
    }
  };

  try {
    if (!branchExisted) {
      await addWorktree(params.projectCwd, worktreePath, safeBranch, branchSha);
    } else {
      if (priorSha !== branchSha) {
        await run(params.projectCwd, ["update-ref", `refs/heads/${safeBranch}`, branchSha], {
          timeoutMs: GIT_PROBE_TIMEOUT_MS,
        });
      }
      await addWorktreeForBranch(params.projectCwd, worktreePath, safeBranch);
    }
  } catch (err) {
    await rollback();
    return { ok: false, reason: errorMessage(err) };
  }

  let appliedDirty = false;
  if (headSha !== branchSha) {
    try {
      const raw = await run(params.projectCwd, ["diff", "--raw", "--no-renames", branchSha, headSha], {
        timeoutMs: GIT_PROBE_TIMEOUT_MS,
      });
      let hasSubmoduleChange = false;
      for (const line of raw.split(/\r?\n/)) {
        if (!line.startsWith(":")) continue;
        const fields = line.slice(1).split(/[ \t]/);
        const oldMode = fields[0];
        const newMode = fields[1];
        if (oldMode === "160000" || newMode === "160000") {
          hasSubmoduleChange = true;
          break;
        }
      }
      if (hasSubmoduleChange) {
        await rollback();
        return { ok: false, reason: "submodule changes cannot be carried; commit and push them first" };
      }
      const patch = await run(params.projectCwd, ["diff", "--binary", "--full-index", branchSha, headSha], {
        timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
        maxBuffer: FLEET_GIT_BUNDLE_MAX_BYTES,
      });
      if (patch.length > 0) {
        const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "omp-ui-handoff-"));
        await fs.promises.chmod(tempDir, 0o700);
        const patchFile = path.join(tempDir, "carry.patch");
        try {
          await fs.promises.writeFile(patchFile, patch, { mode: 0o600 });
          await fs.promises.chmod(patchFile, 0o600);
          await run(worktreePath, ["apply", "--binary", "--whitespace=nowarn", patchFile], {
            timeoutMs: GIT_BUNDLE_TIMEOUT_MS,
          });
          appliedDirty = true;
        } finally {
          await fs.promises.rm(patchFile, { force: true }).catch(() => undefined);
          await fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    } catch (err) {
      await rollback();
      return { ok: false, reason: `could not apply carried edits: ${errorMessage(err)}` };
    }
  }

  const warnings: string[] = [];
  try {
    const root = (await run(params.projectCwd, ["rev-parse", "--show-toplevel"], {
      timeoutMs: GIT_PROBE_TIMEOUT_MS,
    })).trim();
    if (root !== "" && fs.existsSync(path.join(root, ".gitmodules"))) {
      warnings.push(SUBMODULE_WARNING);
    }
  } catch {
    // Warning probe is best-effort.
  }

  return {
    ok: true,
    materialized: {
      worktree: { path: worktreePath, branch: safeBranch, base: params.base },
      appliedDirty,
      warnings,
      rollback,
    },
  };
}

export async function cleanupSyncRefs(
  projectCwd: string,
  syncIds: readonly string[],
  runGit?: FleetGitRunner,
): Promise<void> {
  const run = runner(runGit);
  for (const id of syncIds) {
    if (!isSafeSyncId(id)) continue;
    try {
      await run(projectCwd, ["update-ref", "-d", `${FLEET_GIT_SYNC_REF_PREFIX}${id}`], {
        timeoutMs: GIT_PROBE_TIMEOUT_MS,
      });
    } catch {
      // Best-effort cleanup.
    }
  }
}
