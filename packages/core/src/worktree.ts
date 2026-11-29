import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { git, refArg } from "./git";
import { countCommitsBetween, createBranch, readDefaultBranch } from "./branches";
import { buildMergeMessage } from "./merge-message";
import { projectSlug } from "./paths";
import { resolveBranchPushRemote } from "./pr-url";
import { allPullRequestsMerged } from "./pull-requests";
import {
  baseBranchSegment,
  composeWorktreeBranch,
  isMintedWorktreeBranch,
  worktreeBranchPrefix,
} from "./worktree-branch";
import type {
  MergeBackResult,
  MergeBackStatus,
  MergeDestination,
  MergePreview,
  OwnedSessionRecord,
  PullRequestLink,
  WorktreeBranchRemoval,
  WorktreeSyncResult,
  SessionWorktree,
} from "./types";

const ADD_TIMEOUT_MS = 60_000;
const REMOVE_TIMEOUT_MS = 30_000;
const MERGE_TIMEOUT_MS = 60_000;

/**
 * Per-session git worktrees (issue #224): each worktree session runs in its
 * own checkout of the project on a minted branch, so its edits never touch
 * the project's working tree — the per-session worktree model T3 Code uses.
 * Thin wrappers over git() from ./git, which rejects with git's stderr so
 * callers can surface the failure verbatim.
 */

/** 8 random hex chars — the only part of a worktree branch no human chose. */
export function mintBranchHash(): string {
  return randomBytes(4).toString("hex");
}

/** hex sha256 of `value`; the digest source for slot and slug suffixes. */
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * The per-project slot directory holding a project's worktree checkouts:
 * `<projectSlug>--<hash8>`. hash8 is the sha256 of the resolved project cwd,
 * so same-named projects in different locations stay distinct. Canonicality
 * of a checkout keys on this directory, not on the branch name — a renamed
 * branch stays in the slot its path was minted into.
 */
export function worktreeProjectDir(worktreesRoot: string, projectCwd: string): string {
  return path.join(worktreesRoot, `${projectSlug(projectCwd)}--${sha256(path.resolve(projectCwd)).slice(0, 8)}`);
}

/**
 * The checkout path for a worktree session under `worktreesRoot`:
 * `<projectSlug>--<hash8>/<branchSlug>`.
 */
export function mintWorktreePath(
  worktreesRoot: string,
  projectCwd: string,
  branch: string,
): string {
  const branchSlug = branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  // Issue #405: `omp-ui/<base>/<hash>` names can run long. A truncation that
  // drops the mint would collide two sessions on one slot, so an over-long
  // slug keeps a per-session tail: hash-of-branch for distinctness, last
  // chars of the sanitized branch for recognition. Deterministic — a renamed
  // branch still resolves to the slot its path was minted into.
  const slug =
    branchSlug.length <= 64
      ? branchSlug
      : `${branchSlug.slice(0, 47)}-${sha256(branch).slice(0, 8)}-${branchSlug.slice(-8)}`;
  return path.join(worktreeProjectDir(worktreesRoot, projectCwd), slug || "branch");
}

/**
 * Creates the checkout at `worktreePath` on the new branch `branch`, rooted
 * at `baseRef` (the project checkout's HEAD when null). Rejects with git's
 * own message — e.g. when the branch already exists or the cwd is not a repo.
 * Resolves to what the branch was cut from: `baseRef` verbatim when given
 * (so merge-base semantics tolerate the base branch moving forward), else
 * the project checkout's branch — its HEAD commit when detached.
 */
export async function addWorktree(
  projectCwd: string,
  worktreePath: string,
  branch: string,
  baseRef: string | null,
): Promise<string> {
  refArg(branch);
  if (baseRef !== null) refArg(baseRef);
  let base: string;
  if (baseRef !== null) {
    base = baseRef;
  } else {
    // The checkout's branch is the durable name for the cut point; only a
    // detached checkout has no name, and records its HEAD commit.
    const current = await currentBranch(projectCwd);
    base =
      current !== "" ? current : (await git(projectCwd, ["rev-parse", "HEAD"])).trim();
  }
  await fs.promises.mkdir(path.dirname(worktreePath), { recursive: true });
  await git(
    projectCwd,
    ["worktree", "add", "-b", refArg(branch), worktreePath, ...(baseRef ? [refArg(baseRef)] : [])],
    { timeoutMs: ADD_TIMEOUT_MS },
  );
  return base;
}

/**
 * Finalizes a minted branch name against git's truth (issue #482): the
 * renderer composes `<project>/[<base>/]<hash>` from its branch listing,
 * which may not have landed when the user submits. A mint that arrives
 * with no base segment while the checkout sits on a named branch gets
 * the segment added here, so the name and the recorded base agree no
 * matter how fast the click. A hand-typed branch, a mint under another
 * project's prefix, a named mint, and a detached HEAD all pass through
 * untouched (detached: addWorktree already records the HEAD SHA).
 * Returns [finalBranch, resolvedBaseRef] — baseRef null only when the
 * checkout is detached or branchless, matching addWorktree's own base
 * resolution.
 */
export async function finalizeMintBranch(
  projectCwd: string,
  branch: string,
  baseBranch: string | null,
  baseRef: string | null,
): Promise<[string, string | null]> {
  const prefix = worktreeBranchPrefix(projectCwd);
  const current = await currentBranch(projectCwd);
  // On a detached HEAD with no explicit baseRef, stay HEAD-relative so
  // detached cut-from-HEAD stays honest (issue #272). Otherwise, when
  // baseRef is null on a named branch, prefer the repo's default branch over
  // a checked-out feature branch so new worktrees don't accidentally stack.
  const defaultBranch =
    baseRef === null && current !== "" ? await readDefaultBranch(projectCwd) : null;
  const usableDefault =
    defaultBranch !== null && (await hasRef(projectCwd, `refs/heads/${defaultBranch}`))
      ? defaultBranch
      : null;
  const resolvedRef =
    baseRef !== null ? baseRef : (usableDefault ?? (current !== "" ? current : null));
  const segment = baseBranchSegment(baseBranch, resolvedRef, current === "" ? null : current);
  const finalBranch =
    isMintedWorktreeBranch(branch, prefix) && segment !== null
      ? composeWorktreeBranch(
          prefix,
          segment,
          branch.slice(branch.lastIndexOf("/") + 1),
        )
      : branch;
  return [finalBranch, resolvedRef];
}

/**
 * Creates a checkout at `worktreePath` on an EXISTING local branch (issue
 * #390): `git worktree add <path> <branch>`, no `-b`. Rejects with git's
 * stderr when the branch is missing or already held by another worktree.
 * Resolves the recorded base: the repo's default branch, else the project
 * checkout's branch, else its HEAD commit. When the default branch is
 * `branch` itself the base is still that name — merge status then reads
 * `alreadyMerged`, which is honest.
 */
export async function addWorktreeForBranch(
  projectCwd: string,
  worktreePath: string,
  branch: string,
): Promise<string> {
  refArg(branch);
  const current = await currentBranch(projectCwd);
  const base =
    (await readDefaultBranch(projectCwd)) ??
    (current !== "" ? current : (await git(projectCwd, ["rev-parse", "HEAD"])).trim());
  await fs.promises.mkdir(path.dirname(worktreePath), { recursive: true });
  await git(projectCwd, ["worktree", "add", worktreePath, refArg(branch)], {
    timeoutMs: ADD_TIMEOUT_MS,
  });
  return base;
}

/**
 * Creates the checkout on a new session branch cut from a NEW base branch
 * (issue #405): `git branch <baseBranch> <startPoint|HEAD>`, then
 * `git worktree add -b <branch> <path> <baseBranch>`. The recorded base is
 * `baseBranch`, so the branch diff, sync, and merge-back all target the
 * feature branch rather than the trunk it was cut from. Neither call checks
 * out anything, so the project's working tree never moves. Rolls the new ref
 * back when the add fails — git's message still propagates — so a rejected
 * create leaves no stray branch.
 */
export async function addWorktreeFromNewBase(
  projectCwd: string,
  worktreePath: string,
  branch: string,
  baseBranch: string,
  startPoint: string | null,
): Promise<string> {
  await createBranch(projectCwd, baseBranch, startPoint ?? "HEAD");
  try {
    await addWorktree(projectCwd, worktreePath, branch, baseBranch);
  } catch (err) {
    // Best-effort: an add that died after registering the checkout leaves the
    // new ref held by it and -D then refuses. The primary error still surfaces
    // and spawn rollback reclaims the path.
    await git(projectCwd, ["branch", "-D", refArg(baseBranch)]).catch(() => undefined);
    throw err;
  }
  return baseBranch;
}

/**
 * True when `candidate` is a strict descendant of `root` (both resolved):
 * not the root itself, not a sibling sharing a path prefix, and no `..`
 * escape. Gates the recursive removal fallback so a corrupt registry
 * `worktree.path` can never steer it outside the worktrees root.
 */
export function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
  );
}

/**
 * Links the project's `.omp/` into a worktree checkout (issue #325: project
 * MCP toggles never reached worktree sessions).
 *
 * omp resolves project-scope config — `.omp/mcp.json`, `config.yml`, skills,
 * rules — from its cwd, and a worktree session runs in the checkout, which
 * lives outside the project. `.omp/` is gitignored in most repos, so the
 * checkout has none and every project-scope setting silently vanished for
 * those sessions. A directory symlink keeps one source of truth: omp-ui's
 * project writes land on the project's real file through it, and no copy can
 * drift.
 *
 * Idempotent and never fatal. Skipped when the project has no `.omp/`, when
 * the checkout already owns one (a repo that tracks it), and when the
 * platform refuses the link (Windows without developer mode) — a warning is
 * logged and the session runs with omp's user-level config, exactly as it
 * does today.
 *
 * Deletion safety is load-bearing: every teardown path must unlink this
 * symlink, never traverse it. Node's recursive `fs.rm` lstats and unlinks
 * symlinks, which is what {@link removeWorktree}'s fallback and
 * {@link sweepOrphanWorktrees} rely on — regression-tested, because breaking
 * it deletes the user's project config.
 */
export async function linkProjectOmpDir(
  projectCwd: string,
  worktreePath: string,
): Promise<void> {
  const src = path.resolve(projectCwd, ".omp");
  const dest = path.join(worktreePath, ".omp");
  try {
    if (!(await fs.promises.stat(src)).isDirectory()) return;
  } catch {
    return; // no project .omp/ — nothing to link
  }
  try {
    await fs.promises.lstat(dest);
    return; // the checkout already has its own .omp (tracked, or linked earlier)
  } catch {
    // absent — link it below
  }
  try {
    // "junction" is ignored on POSIX and is the unprivileged directory link
    // on Windows; it requires the absolute target `src` already is.
    await fs.promises.symlink(src, dest, "junction");
  } catch (err) {
    console.warn(
      `[worktree] could not link ${dest} -> ${src}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Removes the checkout at `worktreePath`. omp-ui's own generated project `.omp`
 * link is unlinked first, so no recursive delete descends through it (issue
 * #325) — and on Windows git's delete could not remove the junction anyway:
 * Git for Windows reads a junction's directory attribute, walks into the
 * project's real `.omp`, and leaves the checkout standing (issue #424). A
 * checkout that owns a real `.omp` keeps it: it is the repo's own content, for
 * git to remove as such. `--force` accepts dirty checkouts; when git fails
 * (e.g. the directory was already deleted) the leftover is removed from disk
 * and stale metadata pruned — pruning fails silently, as an unreachable repo
 * has nothing left to prune. The branch survives. The fallback removes whatever
 * `worktreePath` names: callers must pass only a path verified to be inside the
 * worktrees root (isWithin).
 */
export async function removeWorktree(
  projectCwd: string,
  worktreePath: string,
  opts?: { requireClean?: boolean },
): Promise<void> {
  if (opts?.requireClean === true) {
    if ((await readWorktreeDirty(projectCwd, worktreePath)) !== false) {
      throw new Error(`refusing to remove dirty or unreadable worktree at ${worktreePath}`);
    }
    const ompLink = path.join(worktreePath, ".omp");
    let unlinkedOmp = false;
    try {
      const stat = await fs.promises.lstat(ompLink);
      if (stat.isSymbolicLink() && sameCheckoutPath(ompLink, path.join(projectCwd, ".omp"))) {
        await fs.promises.unlink(ompLink);
        unlinkedOmp = true;
      }
    } catch {
      // No generated .omp link to unlink.
    }
    try {
      await git(projectCwd, ["worktree", "remove", worktreePath], {
        timeoutMs: REMOVE_TIMEOUT_MS,
      });
    } catch (err) {
      if (unlinkedOmp) {
        await linkProjectOmpDir(projectCwd, worktreePath).catch(() => {});
      }
      throw err;
    }
    return;
  }
  // Unlink symlinks inside worktreePath (including omp-ui's `.omp` link and
  // any opt-in worktreeSetup symlinks) before git worktree remove / recursive rm,
  // so neither git nor Windows junction walks ever touch targets in projectCwd.
  const unlinkSymlinks = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        await fs.promises.unlink(full).catch(() => {});
      } else if (entry.isDirectory()) {
        await unlinkSymlinks(full, depth + 1);
      }
    }
  };
  await unlinkSymlinks(worktreePath, 0);
  try {
    await git(projectCwd, ["worktree", "remove", "--force", worktreePath], {
      timeoutMs: REMOVE_TIMEOUT_MS,
    });
  } catch {
    await fs.promises.rm(worktreePath, { recursive: true, force: true });
    await git(projectCwd, ["worktree", "prune"], { timeoutMs: REMOVE_TIMEOUT_MS }).catch(() => {});
  }
}

/**
 * Removes checkout directories under `worktreesRoot` that no session record
 * references (issue #262). Layout is fixed two-level
 * (`<projectSlug--hash8>/<branchSlug>`), so anything else at those depths is
 * either an orphan checkout or stray debris — both deletable. The
 * `.merge/<8 hex>` scratch checkouts of mergeWorktreeBranch (issue #385)
 * obey the same rule: the two-level sweep reads `.merge` as a project dir
 * and its children as unreferenced leaves, so a crash between add and
 * remove is cleaned at the next boot. `referenced`
 * only *protects* paths; deletions remain gated by isWithin(worktreesRoot),
 * so a corrupt registry path can never steer removal outside the root.
 * Returns the removed paths. Never throws: a missing root resolves to [];
 * per-entry failures are skipped.
 */
export async function sweepOrphanWorktrees(
  worktreesRoot: string,
  referenced: ReadonlySet<string>,
): Promise<string[]> {
  const root = path.resolve(worktreesRoot);
  let projects: fs.Dirent[];
  try {
    projects = await fs.promises.readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const project of projects) {
    const projectDir = path.join(root, project.name);
    try {
      if (!project.isDirectory()) {
        // Nothing but checkout dirs legitimately lives here.
        await fs.promises.rm(projectDir, { force: true });
        removed.push(projectDir);
        continue;
      }
      const leaves = await fs.promises.readdir(projectDir, { withFileTypes: true });
      for (const leaf of leaves) {
        const leafPath = path.join(projectDir, leaf.name);
        if (referenced.has(path.resolve(leafPath))) continue;
        if (!isWithin(root, leafPath)) continue;
        try {
          await fs.promises.rm(leafPath, { recursive: true, force: true });
          removed.push(leafPath);
        } catch {
          // A busy or permission-locked entry is skipped, not fatal.
        }
      }
      // Prune an emptied project dir; fails harmlessly when not empty.
      await fs.promises.rmdir(projectDir).catch(() => {});
    } catch {
      // An unreadable project dir is skipped, not fatal.
    }
  }
  return removed;
}

/** Probe: true when `ref` exists; a failed rev-parse is the answer false. */
async function hasRef(cwd: string, ref: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

/** Probe: true when `oid` resolves to a local commit object. */
async function hasCommit(cwd: string, oid: string): Promise<boolean> {
  if (!/^[0-9a-f]{40,64}$/i.test(oid)) return false;
  try {
    await git(cwd, ["cat-file", "-e", `${oid}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** Probe: resolves `ref` to its commit SHA, or null when unreadable. */
async function readCommitSha(cwd: string, ref: string): Promise<string | null> {
  try {
    const sha = (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).trim();
    return sha === "" ? null : sha;
  } catch {
    return null;
  }
}

/**
 * Probe: true when `ancestor` is an ancestor of `descendant`. Both refs
 * are verified to exist by the caller, so a non-zero exit is the boolean
 * answer false, not an error.
 */
async function isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await git(cwd, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Probe: every commit `ref` has that `destination` lacks already lives there
 * as an equivalent patch (issue #1313) — the shape a landing left behind when
 * it rebased or cherry-picked the branch instead of merging it: the content
 * is fully landed, but at different SHAs, so raw ancestry fails. `git cherry`
 * compares patch-ids, so a moved copy counts. Two refusals are deliberate and
 * proven against real git: a branch carrying a MERGE commit stays refused
 * (git cherry ignores merges; an evil merge's conflict-resolution content
 * exists in no parent's patch), and a SQUASH landing stays refused (the
 * combined commit shares no patch-id with any individual one — the per-commit
 * provenance really is gone). An unreadable probe answers false.
 */
async function patchEquivalentLanded(
  cwd: string,
  ref: string,
  destination: string,
): Promise<boolean> {
  try {
    const merges = (
      await git(cwd, ["rev-list", "--merges", "--count", `${refArg(destination)}..${refArg(ref)}`])
    ).trim();
    if (merges !== "0") return false;
    const out = await git(cwd, ["cherry", "-v", refArg(destination), refArg(ref)]);
    return !out.split(/\r?\n/).some((line) => line.startsWith("+"));
  } catch {
    return false;
  }
}

/**
 * The work at `ref` is fully contained in `destination`: raw ancestry (a
 * merge landing) or patch equivalence (#1313: a rebase/cherry-pick landing
 * left copies at different SHAs). One exported gate because every already-
 * landed decision must lockstep: the finish flow's recorded-branch check, its
 * gone-checkout fallback, the HEAD/visited-branch read, and branch deletion
 * all answer with this. Never "landed" on an unreadable probe.
 */
export async function landedInDestination(
  cwd: string,
  ref: string,
  destination: string,
): Promise<boolean> {
  return (await isAncestor(cwd, ref, destination)) || (await patchEquivalentLanded(cwd, ref, destination));
}

/**
 * Destination resolution from a recorded base (issue #323), the body behind
 * resolveMergeDestination: (1) a local branch named by `base`; (2) else, when
 * `base` resolves to a commit — a unique local branch pointing at it, else
 * the project's current branch when it contains that commit; (3) else null
 * with "base-gone" (deleted name / unknown SHA) or "no-branch-match".
 */
async function currentBranch(projectCwd: string): Promise<string> {
  try {
    return (await git(projectCwd, ["branch", "--show-current"])).trim();
  } catch {
    return "";
  }
}
async function readConflictedPaths(cwd: string): Promise<string[]> {
  try {
    return (await git(cwd, ["diff", "--name-only", "--diff-filter=U"]))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  } catch {
    return [];
  }
}


async function resolveMergeDestinationForCurrent(
  projectCwd: string,
  base: string | null,
  current: string,
): Promise<MergeDestination> {
  const safeBase = base !== null && !base.startsWith("-") ? base : null;
  const baseIsBranch =
    safeBase !== null &&
    !/^[0-9a-f]{40}$/.test(safeBase) &&
    (await hasRef(projectCwd, `refs/heads/${safeBase}`));
  let destination: string | null = null;
  let reason: MergeDestination["reason"] = "base-gone";
  if (baseIsBranch) {
    destination = safeBase;
    reason = null;
  }
  if (destination === null && safeBase !== null) {
    let sha: string;
    try {
      sha = (await git(projectCwd, ["rev-parse", "--verify", "--quiet", `${safeBase}^{commit}`]))
        .trim();
    } catch {
      sha = "";
    }
    if (sha !== "") {
      let pointsAt: string[];
      try {
        pointsAt = (await git(projectCwd, ["branch", "--points-at", sha]))
          .split("\n")
          .map((line) => line.replace(/^[* ]+/, "").trim())
          .filter((line) => line !== "");
      } catch {
        pointsAt = [];
      }
      if (pointsAt.length === 1) {
        destination = pointsAt[0];
        reason = null;
      } else if (current !== "" && (await isAncestor(projectCwd, sha, current))) {
        destination = current;
        reason = null;
      } else {
        reason = "no-branch-match";
      }
    }
  }
  return { destination, reason };
}

/**
 * Resolves the default merge destination from a recorded base (issue #323).
 * The rev-parse toplevel probe lives here: a non-repo resolves to
 * `{ destination: null, reason: "no-repo" }` instead of throwing (issue #385
 * — callers ask before the finish dialog shows any destination UI).
 */
export async function resolveMergeDestination(
  projectCwd: string,
  base: string | null,
): Promise<MergeDestination> {
  try {
    await git(projectCwd, ["rev-parse", "--show-toplevel"]);
  } catch {
    return { destination: null, reason: "no-repo" };
  }
  return resolveMergeDestinationForCurrent(projectCwd, base, await currentBranch(projectCwd));
}

/**
 * True when the checkout at `worktreePath` has user-owned uncommitted or
 * untracked changes (issues #388, #417). The `.omp` omp-ui generates into the
 * checkout is application state, so it alone does not make the checkout dirty;
 * another `.omp`, or any status beside that link, still does. POSIX shows the
 * generated link as a lone symlink entry, `?? .omp`; Git for Windows reads the
 * junction's directory attribute and shows it as an untracked directory,
 * `?? .omp/`, so both forms are excused by resolution rather than by the entry
 * text (issue #423). A checkout that owns a real `.omp` resolves to itself, so the
 * user's own project config stays dirty work. Any failure — not a repo, missing
 * path — resolves to null, "unreadable", never an error.
 */
export async function readWorktreeDirty(
  projectCwd: string,
  worktreePath: string,
): Promise<boolean | null> {
  try {
    const out = (await git(worktreePath, ["status", "--porcelain", "--untracked-files=normal"])).trim();
    if (out === "") return false;
    if (out !== "?? .omp" && out !== "?? .omp/") return true;
    return !sameCheckoutPath(path.join(worktreePath, ".omp"), path.join(projectCwd, ".omp"));
  } catch {
    return null;
  }
}

/**
 * True iff the worktree is clean (ignoring omp-ui's `.omp` link) and has 0
 * commits ahead of its resolved base (or defaultBranch). Returns false on any
 * git error or unreadable state (fail-safe: never silently reclaim if uncertain).
 */
export async function isEmptyCleanWorktree(
  projectCwd: string,
  worktree: SessionWorktree,
): Promise<boolean> {
  try {
    const dirty = await readWorktreeDirty(projectCwd, worktree.path);
    if (dirty !== false) return false;
    const resolved = await resolveMergeDestination(projectCwd, worktree.base);
    const defaultBranch = await readDefaultBranch(projectCwd);
    const dest = resolved.destination ?? defaultBranch;
    if (dest === null || worktree.branch === dest || worktree.branch === defaultBranch) return false;
    const branchRef = `refs/heads/${worktree.branch}`;
    const destRef = `refs/heads/${dest}`;
    if (!(await hasRef(projectCwd, branchRef))) return false;
    if (!(await hasRef(projectCwd, destRef))) return false;
    const head = await readCommitSha(worktree.path, "HEAD");
    if (head === null) return false;
    return (await isAncestor(projectCwd, branchRef, destRef)) && (await isAncestor(projectCwd, head, destRef));
  } catch {
    return false;
  }
}

export type MergedWorktreeReclaimPlan =
  | { reclaim: false }
  | { reclaim: true; deleteBranch: boolean; mergedCommits: string[] };

/**
 * Plans whether a worktree whose linked pull requests are all merged is safe
 * to reclaim without running `git fetch` (issue #1408).
 *
 * - Tier 1 (cryptographic proof): every commit at `HEAD` and `refs/heads/<branch>`
 *   is covered by a locally present merged PR `headRefOid` (or already landed in
 *   local base) — safe to remove checkout cleanly and delete the local branch.
 * - Tier 2 (remote-tracking fallback): when a merged PR's `headRefOid` is absent
 *   locally (e.g. a commit added via GitHub web UI before merge), require matching
 *   fetch/push remote URLs, `HEAD` covered by `refs/heads/<branch>`, and targets
 *   covered by `refs/remotes/<remote>/<branch>` — remove checkout only and keep
 *   the local branch intact as a safety net.
 */
export async function planMergedWorktreeReclaim(
  projectCwd: string,
  worktree: SessionWorktree,
  pullRequests: readonly PullRequestLink[],
): Promise<MergedWorktreeReclaimPlan> {
  try {
    if (!allPullRequestsMerged(pullRequests)) return { reclaim: false };
    if ((await readWorktreeDirty(projectCwd, worktree.path)) !== false) return { reclaim: false };
    const resolved = await resolveMergeDestination(projectCwd, worktree.base);
    const defaultBranch = await readDefaultBranch(projectCwd);
    const dest = resolved.destination ?? defaultBranch;
    if (
      (dest !== null && worktree.branch === dest) ||
      (defaultBranch !== null && worktree.branch === defaultBranch)
    ) {
      return { reclaim: false };
    }

    const head = await readCommitSha(worktree.path, "HEAD");
    if (head === null) return { reclaim: false };
    const branchRef = `refs/heads/${worktree.branch}`;
    const branchExists = await hasRef(projectCwd, branchRef);
    const branchSha = branchExists ? await readCommitSha(projectCwd, branchRef) : null;
    if (branchExists && branchSha === null) return { reclaim: false };
    const targets = branchSha !== null && branchSha !== head ? [head, branchSha] : [head];

    const uniqueOids = [
      ...new Set(
        pullRequests
          .map((pr) => pr.headRefOid)
          .filter((oid): oid is string => typeof oid === "string" && oid.length > 0),
      ),
    ];
    const localMergedOids: string[] = [];
    for (const oid of uniqueOids) {
      if (await hasCommit(projectCwd, oid)) localMergedOids.push(oid);
    }
    const destRef =
      dest !== null && (await hasRef(projectCwd, `refs/heads/${dest}`)) ? `refs/heads/${dest}` : null;

    const coveredByDest = async (sha: string): Promise<boolean> =>
      destRef !== null && (await landedInDestination(projectCwd, sha, destRef));

    const coveredByOids = async (sha: string): Promise<boolean> => {
      for (const oid of localMergedOids) {
        if (await isAncestor(projectCwd, sha, oid)) return true;
      }
      return false;
    };

    // Tier 1: cryptographic proof via local merged headRefOid (or local destination).
    if (localMergedOids.length > 0) {
      let allCovered = true;
      for (const sha of targets) {
        if (!(await coveredByOids(sha)) && !(await coveredByDest(sha))) {
          allCovered = false;
          break;
        }
      }
      if (allCovered) {
        return { reclaim: true, deleteBranch: true, mergedCommits: localMergedOids };
      }
    }

    // Tier 2: last-known remote-tracking fallback — runs only when at least one
    // PR lacks a locally present headRefOid. Keeps the local branch intact.
    const hasUnresolvedPrHead = pullRequests.some(
      (pr) => pr.headRefOid === undefined || !localMergedOids.includes(pr.headRefOid),
    );
    if (!hasUnresolvedPrHead) return { reclaim: false };
    if (!branchExists) return { reclaim: false };
    if (!(await isAncestor(projectCwd, head, branchRef))) return { reclaim: false };

    const pushRemote = await resolveBranchPushRemote(projectCwd, worktree.branch);
    if (pushRemote === null || !pushRemote.sameFetchAndPushRepo) return { reclaim: false };

    const remoteRef = `refs/remotes/${pushRemote.remote}/${worktree.branch}`;
    if (!(await hasRef(projectCwd, remoteRef))) return { reclaim: false };

    for (const sha of targets) {
      if (!(await isAncestor(projectCwd, sha, remoteRef)) && !(await coveredByDest(sha))) {
        return { reclaim: false };
      }
    }
    return { reclaim: true, deleteBranch: false, mergedCommits: [] };
  } catch {
    return { reclaim: false };
  }
}

/**
 * True when the checkout directory at `worktreePath` no longer exists on disk
 * (issue #1014): a dispatched session's worktree removed out-of-band, before
 * or after its finish. Deliberately NOT `readWorktreeDirty === null`, which
 * conflates missing with non-repo and permission failures — the finish path
 * must only relax on a path that is verifiably absent. Note that git's admin
 * entry for the worktree can survive the directory; the prune belongs to
 * {@link removeWorktree}'s fallback, not here.
 */
export async function worktreeCheckoutMissing(worktreePath: string): Promise<boolean> {
  try {
    await fs.promises.stat(worktreePath);
    return false;
  } catch {
    return true;
  }
}

/**
 * The branch the checkout at `worktreePath` currently has checked out — the
 * effective branch a PR poll must key on, because an agent may have left the
 * minted branch with `git checkout -b fix/...` and opened its PR from there
 * (the drift the recorded `worktree.branch` cannot see). Null on any failure:
 * a missing checkout, a detached HEAD, a non-repo — callers fall back to the
 * recorded branch.
 */
export async function currentWorktreeBranch(worktreePath: string): Promise<string | null> {
  try {
    const out = (await git(worktreePath, ["branch", "--show-current"])).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export interface ReconcileGhostWorktreesOptions {
  /** The managed worktrees root: only checkouts minted under it may clear. */
  worktreesRoot: string;
  /** Registry write clearing a record's stale `worktree` pointer. */
  clear: (tabId: string) => Promise<void>;
  warn?: (message: string, error?: unknown) => void;
}

/**
 * Startup reconciliation for ghost worktree records (#1531-class): a settled
 * record whose referenced checkout directory is gone is registry cruft the
 * reclaim planners fail closed on forever. Clears the pointer only on
 * positive evidence the volume is really up and the checkout really absent:
 * the managed root readable (mount state), the record's slot parent readable,
 * a specific ENOENT from the checkout stat (never EACCES/EPERM/EINVAL, which
 * may be an unmounted or locked volume), and the project checkout present.
 * Only canonical managed paths are considered — an external path is never
 * touched. Never deletes session records (they own transcripts); after any
 * clear, `git worktree prune` runs once per affected project, best-effort.
 *
 * `sessions` is an accessor, not a snapshot: the mid-flight guard re-reads
 * through it immediately before clearing, so a record that acquired a
 * different checkout while the pass ran is never cleared.
 */
export async function reconcileGhostWorktrees(
  sessions: () => readonly OwnedSessionRecord[],
  opts: ReconcileGhostWorktreesOptions,
): Promise<number> {
  const warn =
    opts.warn ??
    ((message: string, error?: unknown) =>
      error === undefined ? console.warn(message) : console.warn(message, error));
  const root = path.resolve(opts.worktreesRoot);
  // (b) Positive evidence the volume holding the slots is mounted; `isWithin`
  // is lexical and proves nothing about mount state.
  try {
    await fs.promises.readdir(root);
  } catch (err) {
    // A missing root is the normal fresh-install shape: nothing minted yet,
    // nothing to reconcile, no warning. Only a root that exists but cannot be
    // read (an unmounted or locked volume) skips the pass loudly.
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      warn(`[backend] worktree reconciliation skipped: managed root ${root} unreadable`, err);
    }
    return 0;
  }
  const cleared = new Set<string>();
  const prunedProjects = new Set<string>();
  for (const rec of sessions()) {
    if (rec.worktree === null) continue;
    const inspected = path.resolve(rec.worktree.path);
    // (a) Canonical managed slot only: an external or minted-elsewhere path is
    // never declared gone by this pass.
    if (!isWithin(root, inspected)) continue;
    const slotParent = path.dirname(inspected);
    try {
      await fs.promises.readdir(slotParent);
    } catch (err) {
      // (c) Unreadable slot parent: likely an unmounted volume; keep the record.
      warn(`[backend] worktree reconciliation: slot parent ${slotParent} unreadable; keeping ${rec.tabId}`, err);
      continue;
    }
    try {
      await fs.promises.stat(inspected);
      continue; // checkout present — nothing to reconcile
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // (d) ENOENT specifically: every other stat failure keeps the record.
      if (code !== "ENOENT") {
        warn(`[backend] worktree reconciliation: ${inspected} stat ${code ?? err}; keeping ${rec.tabId}`);
        continue;
      }
    }
    // (e) The project checkout must exist for the prune that follows.
    try {
      await fs.promises.stat(rec.projectCwd);
    } catch {
      continue;
    }
    // Re-read immediately before clearing, through the accessor: the
    // fire-and-forget pass can finish after the record acquired a different
    // checkout — never clear that one.
    const recordNow = sessions().find((s) => s.tabId === rec.tabId);
    if (recordNow === undefined || recordNow.worktree === null) continue;
    if (path.resolve(recordNow.worktree.path) !== inspected) continue;
    cleared.add(rec.tabId);
    if (!prunedProjects.has(rec.projectCwd)) prunedProjects.add(rec.projectCwd);
    try {
      await opts.clear(rec.tabId);
    } catch (err) {
      warn(`[backend] worktree reconciliation: clearing ${rec.tabId} failed`, err);
      cleared.delete(rec.tabId);
    }
  }
  for (const projectCwd of prunedProjects) {
    try {
      await git(projectCwd, ["worktree", "prune"]);
    } catch (err) {
      warn(`[backend] worktree prune failed for ${projectCwd}`, err);
    }
  }
  return cleared.size;
}

/** Compares two filesystem paths for sameness across platform separators. */
function sameCheckoutPath(a: string, b: string): boolean {
  const real = (p: string): string => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  // git emits porcelain paths in forward-slash form on every platform, but
  // realpathSync.native carries the platform separator — normalize both sides
  // so the comparison holds on Windows too (issues #230, #317).
  const norm = (p: string): string => real(p).replace(/[\\/]+/g, "/");
  const [left, right] =
    process.platform === "win32" ? [norm(a).toLowerCase(), norm(b).toLowerCase()] : [norm(a), norm(b)];
  return left === right;
}

/**
 * Where the local branch `destination` is checked out (issue #385): the
 * project checkout, nowhere, or another worktree. Parsed from
 * `git worktree list --porcelain` — blocks separated by blank lines,
 * `worktree <path>` and `branch refs/heads/<name>` within a block. Any
 * failure answers "none": an unreadable repo holds nothing.
 */
export async function readDestinationCheckout(
  projectCwd: string,
  destination: string,
): Promise<MergeBackStatus["destinationCheckout"]> {
  // Both probes are awaited even when one fails. `Promise.all` answered "none"
  // the moment the first rejected, leaving the sibling `git` child alive and —
  // on Windows — holding a handle on `projectCwd` until it was reaped, which is
  // what outlived the test harness's delete retries (issue #402).
  const [listing, toplevel] = await Promise.allSettled([
    git(projectCwd, ["worktree", "list", "--porcelain"]),
    git(projectCwd, ["rev-parse", "--show-toplevel"]),
  ]);
  if (listing.status === "rejected" || toplevel.status === "rejected") return "none";
  for (const block of listing.value.split(/\r?\n\r?\n/)) {
    let worktree: string | null = null;
    let branch: string | null = null;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) worktree = line.slice("worktree ".length).trim();
      else if (line.startsWith("branch refs/heads/"))
        branch = line.slice("branch refs/heads/".length).trim();
    }
    if (branch !== destination || worktree === null) continue;
    return sameCheckoutPath(worktree, toplevel.value.trim()) ? "project" : "other";
  }
  return "none";
}

/**
 * Predicts the merge destination ← branch without touching any working tree
 * (issue #387): `git merge-tree --write-tree --name-only`. Exit 0 is clean;
 * exit 1's output is the tree OID, then conflicted paths up to the first
 * blank line. Anything else — exit ≥ 2, git without `--write-tree` (< 2.38),
 * a non-repo — answers "unknown": the dialog works, it just cannot predict.
 */
export async function previewMerge(
  projectCwd: string,
  destination: string,
  branch: string,
): Promise<MergePreview> {
  let out: string;
  try {
    out = await git(
      projectCwd,
      ["merge-tree", "--write-tree", "--name-only", destination, branch],
      { allowExit: [0, 1] },
    );
  } catch {
    return { kind: "unknown" };
  }
  const lines = out.split(/\r?\n/);
  if (lines.length === 0) return { kind: "unknown" };
  // The probe answered (exit 0 or 1): everything from line 2 up to the
  // first blank line is a conflicted path.
  const files: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === "") break;
    files.push(line.trim());
  }
  return files.length > 0 ? { kind: "conflicts", files } : { kind: "clean" };
}

/**
 * Uncommitted entries of the checkout at `cwd` — staged edits, unstaged edits
 * and untracked files alike — parsed from NUL-separated porcelain v1, so no
 * quoting or pathname ambiguity. A rename/copy entry carries its original
 * path in the record right after it, and both sides are kept: a staged local
 * rename collides with a branch edit on either name — git refuses overwriting
 * the renamed file when the merge rewrites the old one. `collapsed` marks the
 * directory-form untracked records (`dir/`) git does not descend into — under
 * `--untracked-files=all` that is a nested repository, and nothing else; see
 * {@link readDestinationDirtyOverlap} for why they match exactly only. Throws
 * with git's failure: "could not read" is never answered as "clean".
 */
interface UncommittedEntry {
  path: string;
  collapsed: boolean;
}

async function readUncommittedPaths(cwd: string): Promise<UncommittedEntry[]> {
  const out = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const records = out.split("\0").filter((record) => record !== "");
  const entries = new Map<string, boolean>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    // Every entry is "XY path": the two status codes and a space, always.
    const raw = record.slice(3);
    entries.set(raw.replace(/\/$/, ""), raw.endsWith("/"));
    const xy = record.slice(0, 2);
    if (xy[0] === "R" || xy[0] === "C") {
      i++;
      const original = records[i];
      if (original !== undefined) entries.set(original.replace(/\/$/, ""), false);
    }
  }
  return [...entries].map(([path, collapsed]) => ({ path, collapsed }));
}

/** True when two repo-relative paths are equal or one is a directory
 *  ancestor of the other — `dir` vs `dir/file`, never siblings. */
function pathCollides(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * The uncommitted destination-checkout paths the merge of `branch` into
 * `destination` would be blocked on (issue #1050), covering the refusal
 * classes this read can predict:
 * - an exact path the merge rewrites;
 * - a file/directory collision — dirty file `dir/file.txt` against a branch
 *   file at `dir`, or dirty file `dir` against branch files under `dir/`
 *   (git aborts both, and pathCollides draws the component boundary so
 *   siblings `dir/one` vs `dir/two` stay unrelated);
 * - a branch rename: the diff runs `--no-renames`, so F→G lists BOTH paths —
 *   git refuses over an unstaged edit to F even though the rename's new name
 *   is G.
 * One exception: a collapsed untracked record (`dir/` under `-uall` — git
 * refused to descend, i.e. a nested repository) matches EXACTLY only. Git
 * merges branch files inside such a directory into it (proven against real
 * git), and refuses only when the branch brings a FILE named `dir` itself;
 * treating that record as an ancestor set would block merges git completes.
 * The three-dot diff compares against the merge base, so dirty work the
 * branch never touches stays out — unrelated dirt must never block. This is
 * a prediction of the classes above, not a proof of every refusal git can
 * raise; git's own working-tree guard stays the authority. Reports the DIRTY
 * paths (what the user must commit or stash). null when either read fails —
 * "unknown", never "clean". Sorted.
 */
async function readDestinationDirtyOverlap(
  projectCwd: string,
  destination: string,
  branch: string,
): Promise<string[] | null> {
  let dirty: UncommittedEntry[];
  try {
    // `-uall` lists untracked files one by one instead of collapsing whole
    // directories, which exact matching would over-report against siblings.
    dirty = await readUncommittedPaths(projectCwd);
  } catch {
    return null;
  }
  if (dirty.length === 0) return [];
  let changed: string[];
  try {
    changed = (
      await git(
        projectCwd,
        ["diff", "--name-only", "--no-renames", "-z", `${destination}...${branch}`],
      )
    )
      .split("\0")
      .filter((rel) => rel !== "");
  } catch {
    return null;
  }
  const hits = new Set<string>();
  for (const entry of dirty) {
    const collides = entry.collapsed
      ? changed.includes(entry.path)
      : changed.some((file) => pathCollides(entry.path, file));
    if (collides) hits.add(entry.path);
  }
  return [...hits].sort();
}

/**
 * Merge-back feasibility for one CHOSEN destination (issues #272, #385,
 * #387, #388, #1050). Never throws: an unreadable repo resolves to
 * all-false/zero with `destinationExists: false`. The caller selects the
 * destination — the finish dialog passes the user's pick; the default
 * suggestion comes from resolveMergeDestination(base).
 */
export async function readMergeBackStatus(
  projectCwd: string,
  branch: string,
  destination: string,
  worktreePath: string | null,
): Promise<MergeBackStatus> {
  refArg(branch);
  refArg(destination);
  const [branchExists, destinationExists, mergeInProgress, destinationCheckout, worktreeDirty] =
    await Promise.all([
      hasRef(projectCwd, `refs/heads/${branch}`),
      hasRef(projectCwd, `refs/heads/${destination}`),
      hasRef(projectCwd, "MERGE_HEAD"),
      readDestinationCheckout(projectCwd, destination),
      worktreePath === null ? Promise.resolve(null) : readWorktreeDirty(projectCwd, worktreePath),
    ]);
  if (!branchExists || !destinationExists) {
    return {
      destination,
      destinationExists,
      destinationCheckout,
      branchExists,
      mergeInProgress,
      alreadyMerged: false,
      ahead: 0,
      behind: 0,
      worktreeDirty,
      destinationDirtyFiles: null,
      ...NO_PUSH_FACTS,
      preview: { kind: "unknown" },
    };
  }
  const alreadyMerged = await isAncestor(projectCwd, branch, destination);
  let ahead = 0;
  let behind = 0;
  if (!alreadyMerged) {
    ahead =
      (await countCommitsBetween(projectCwd, `${destination}..${branch}`)) ?? 0;
    behind =
      (await countCommitsBetween(projectCwd, `${branch}..${destination}`)) ?? 0;
  }
  // The destination's own push facts ride the same snapshot (issue #414): the
  // finish dialog's done row needs "destination ahead of origin/main", which
  // the `ahead` above (branch vs destination) reads 0 for once the merge lands.
  const destinationFacts = await readDestinationPushFacts(projectCwd, destination);
  const preview: MergePreview = alreadyMerged
    ? { kind: "clean" }
    : await previewMerge(projectCwd, destination, branch);
  // The working-tree overlap that would make git refuse the merge (issue
  // #1050) exists only where the merge will run in a live tree: the project
  // checkout. An already-merged branch merges nothing, so nothing can collide.
  const destinationDirtyFiles =
    !alreadyMerged && destinationCheckout === "project"
      ? await readDestinationDirtyOverlap(projectCwd, destination, branch)
      : null;
  return {
    destination,
    destinationExists,
    destinationCheckout,
    branchExists,
    mergeInProgress,
    alreadyMerged,
    ahead,
    behind,
    worktreeDirty,
    destinationDirtyFiles,
    ...destinationFacts,
    preview,
  };
}

/** A destination with no readable upstream: no push affordance to offer. */
const NO_PUSH_FACTS = { destinationUpstream: null, destinationAhead: null } as const;

/**
 * Destination vs its own upstream, from stored refs only — never a fetch
 * (issue #414). A stale count is harmless: the push itself answers `rejected`.
 * Any miss or failure resolves null/null, so the status call stays
 * never-throwing on git state.
 */
async function readDestinationPushFacts(
  projectCwd: string,
  destination: string,
): Promise<{ destinationUpstream: string | null; destinationAhead: number | null }> {
  try {
    await git(projectCwd, ["rev-parse", "--verify", "--quiet", `${destination}@{upstream}`]);
    const upstream = (
      await git(projectCwd, ["rev-parse", "--abbrev-ref", `${destination}@{upstream}`])
    ).trim();
    if (upstream === "" || upstream === destination) return NO_PUSH_FACTS;
    const ahead = await countCommitsBetween(
      projectCwd,
      `${upstream}..${destination}`,
    );
    return ahead === null
      ? NO_PUSH_FACTS
      : { destinationUpstream: upstream, destinationAhead: ahead };
  } catch {
    return NO_PUSH_FACTS;
  }
}

/**
 * Full messages of the non-merge commits `destination` lacks, oldest first.
 * NUL-delimited so bodies with blank lines survive the split. Never fatal: a
 * failed read degrades to a bare "Merge work into <destination>" subject
 * rather than blocking the merge.
 */
async function foldedCommitMessages(
  projectCwd: string,
  destination: string,
  branch: string,
): Promise<string[]> {
  let out: string;
  try {
    out = await git(projectCwd, [
      "log",
      "--no-merges",
      "--reverse",
      "--format=%B%x00",
      `${destination}..${branch}`,
    ]);
  } catch {
    return [];
  }
  return out
    .split("\0")
    .map((message) => message.trim())
    .filter((message) => message !== "");
}

/**
 * Runs the merge of `branch` into the current branch of `cwd`: one `--no-ff`
 * merge commit whose message records the session's work (issue #333) — the
 * folded commits' subjects, every closing reference they carry, and a
 * `Refs #N` line for every other issue they cite (#949) — never the
 * worktree branch name, which is local-only scaffolding (issue #490). A
 * fast-forward would leave no trace that a worktree session landed — and
 * finishing a worktree deletes the branch — so the merge commit is the only
 * durable record. Conflicts are detected by the `--diff-filter=U` probe and
 * left exactly as git abandoned them; any other failure aborts a merge git
 * left staged, then rethrows.
 */
async function mergeInto(
  cwd: string,
  branch: string,
  destination: string,
): Promise<Omit<MergeBackResult, "conflictsLeftIn">> {
  const commits = (await countCommitsBetween(cwd, `${destination}..${branch}`)) ?? 0;
  const message = buildMergeMessage({
    destination,
    messages: await foldedCommitMessages(cwd, destination, branch),
  });
  // `--no-edit` alongside `-m` so a repo with merge.edit set cannot park the
  // merge in an editor no one can see.
  const args = ["merge", "--no-ff", "--no-edit", "-m", message.subject];
  if (message.body !== "") args.push("-m", message.body);
  args.push(refArg(branch));
  try {
    await git(cwd, args, { timeoutMs: MERGE_TIMEOUT_MS });
  } catch (error) {
    const conflicted = await readConflictedPaths(cwd);
    if (conflicted.length > 0) {
      return { kind: "conflicts", destination, commits, files: conflicted };
    }
    // A commit-msg hook that refuses the message stops git after it staged the
    // merge: MERGE_HEAD stays, nothing is conflicted. Undo it so the checkout
    // is as it was, then surface the refusal (git's stderr carries the hook's).
    if (await hasRef(cwd, "MERGE_HEAD")) {
      await git(cwd, ["merge", "--abort"]).catch(() => {});
    }
    throw error;
  }
  return { kind: "merged", destination, commits, files: [] };
}

/**
 * Merges `branch` into `destination` (issue #272), wherever the destination
 * lives (issue #385): in the project checkout when that holds it — conflicts
 * then stop there, unresolved, `conflictsLeftIn: "project"`, the generated
 * message waiting in MERGE_MSG for `git merge --continue` — or in a scratch
 * worktree under `opts.scratchRoot` when the destination is checked out
 * nowhere. The scratch checkout exists only for the duration of this call; a
 * conflicted merge there is aborted and leaves nothing behind
 * (`conflictsLeftIn: null`), so the worktree session can sync, resolve, and
 * finish again. A destination held by ANOTHER worktree refuses: git would
 * refuse too, and picking elsewhere is the user's call. The scratch directory
 * is under the worktrees root, so a crash leaves a leftover that
 * sweepOrphanWorktrees deletes at next boot.
 */
export async function mergeWorktreeBranch(
  projectCwd: string,
  branch: string,
  destination: string,
  opts: { scratchRoot: string },
): Promise<MergeBackResult> {
  refArg(branch);
  refArg(destination);
  if (!(await hasRef(projectCwd, `refs/heads/${branch}`))) {
    throw new Error(`branch ${branch} no longer exists`);
  }
  if (!(await hasRef(projectCwd, `refs/heads/${destination}`))) {
    throw new Error(`destination ${destination} no longer exists`);
  }
  if (await isAncestor(projectCwd, branch, destination)) {
    return { kind: "already-merged", destination, commits: 0, files: [], conflictsLeftIn: null };
  }
  const checkout = await readDestinationCheckout(projectCwd, destination);
  if (checkout === "other") {
    throw new Error(`${destination} is checked out in another worktree — pick another destination`);
  }
  if (checkout === "project") {
    // Refuse before git does (issue #1050): the finish dialog's preflight can
    // go stale between its read and this call, and git's own refusal carries
    // the whole strategy transcript. Same overlap the dialog named; naming it
    // here keeps a late dirty edit from ever reaching `git merge`. An
    // unreadable working tree (null) stays git's call — its guard protects the
    // files either way, and nothing here discards anything.
    const overlap = await readDestinationDirtyOverlap(projectCwd, destination, branch);
    if (overlap !== null && overlap.length > 0) {
      throw new Error(
        `the project checkout has uncommitted changes to files this merge would overwrite: ${overlap.join(", ")} — commit or stash them in the project checkout first`,
      );
    }
    const result = await mergeInto(projectCwd, branch, destination);
    return {
      ...result,
      conflictsLeftIn: result.kind === "conflicts" ? "project" : null,
    };
  }
  const scratch = path.join(opts.scratchRoot, randomBytes(4).toString("hex"));
  await fs.promises.mkdir(path.dirname(scratch), { recursive: true });
  try {
    await git(projectCwd, ["worktree", "add", scratch, destination], {
      timeoutMs: ADD_TIMEOUT_MS,
    });
  } catch (err) {
    // The add may have half-created the directory; the rm+prune fallback of
    // removeWorktree cleans whatever is there before the error propagates.
    await removeWorktree(projectCwd, scratch).catch(() => {});
    throw err;
  }
  let result: Omit<MergeBackResult, "conflictsLeftIn"> | undefined;
  let failure: unknown;
  try {
    result = await mergeInto(scratch, branch, destination);
    if (result.kind === "conflicts") {
      // Nothing is left behind (issue #385): undo the conflicted merge.
      await git(scratch, ["merge", "--abort"]).catch(() => {});
    }
  } catch (err) {
    failure = err;
  }
  await removeWorktree(projectCwd, scratch).catch((err) =>
    console.warn(`[worktree] scratch cleanup failed for ${scratch}:`, err),
  );
  if (failure !== undefined) throw failure;
  return { ...result!, conflictsLeftIn: null };
}

/**
 * Merges `source` INTO the worktree checkout at `worktreePath` (issue #387):
 * the branch catching up with its destination, so conflicts are resolved in
 * the sandbox by the session that owns the change. Precondition: the checkout
 * is clean — a dirty tree would mix the sync's conflicts with the user's
 * uncommitted work. Unlike merge-back this may fast-forward; the durable
 * merge commit belongs to the landing, not the catch-up. Conflicts are LEFT
 * IN PLACE (MERGE_HEAD and the files) and reported — that is the point.
 */
export async function syncWorktree(
  projectCwd: string,
  worktreePath: string,
  source: string,
): Promise<WorktreeSyncResult> {
  refArg(source);
  if ((await readWorktreeDirty(projectCwd, worktreePath)) !== false) {
    throw new Error("commit or discard the worktree's changes before syncing");
  }
  // Worktrees share refs; the read answers in any checkout of the repo.
  if (!(await hasRef(worktreePath, `refs/heads/${source}`))) {
    throw new Error(`branch ${source} no longer exists`);
  }
  if (await isAncestor(worktreePath, source, "HEAD")) {
    return { kind: "up-to-date", source, files: [] };
  }
  try {
    await git(worktreePath, ["merge", "--no-edit", refArg(source)], { timeoutMs: MERGE_TIMEOUT_MS });
  } catch (error) {
    const conflicted = await readConflictedPaths(worktreePath);
    if (conflicted.length > 0) {
      return { kind: "conflicts", source, files: conflicted };
    }
    throw error;
  }
  return { kind: "merged", source, files: [] };
}

/**
 * Renames the branch the checkout at `worktreePath` has checked out (issue
 * #389): `git branch -m <from> <to>` inside the checkout, so git updates that
 * worktree's HEAD symref along with the ref. Git is the authority on names —
 * an existing or invalid `to` rejects with git's stderr, no pre-validation
 * (same stance as checkoutBranch).
 */
export async function renameWorktreeBranch(
  worktreePath: string,
  from: string,
  to: string,
): Promise<void> {
  await git(worktreePath, ["branch", "-m", refArg(from), refArg(to)]);
}

/**
 * Deletes the worktree branch once it is verified fully landed in one of
 * the candidate destinations (issue #323, widened by #386: the caller's
 * mergedInto plus the destination resolved from the recorded base; #1313:
 * landed means raw ancestry OR patch equivalence — a rebased landing whose
 * every ahead commit the destination holds as an equivalent patch is fully
 * landed and safe to delete). Runs in the project checkout, after the
 * checkout's worktree has been removed. The explicit `landedInDestination`
 * check is what licenses `branch -D` — plain `-d` tests against HEAD only and
 * would refuse a branch merged into a destination that is not checked out
 * (issue #385); the safety property, never deleting unlanded work, moves into
 * that check. git still refuses a branch another worktree holds — reported as
 * kept-refused.
 */
export async function removeWorktreeBranch(
  projectCwd: string,
  branch: string,
  destinations: readonly string[],
  opts?: { mergedCommits?: readonly string[] },
): Promise<WorktreeBranchRemoval> {
  const branchRef = `refs/heads/${branch}`;
  if (!(await hasRef(projectCwd, branchRef))) {
    return { kind: "already-gone" };
  }
  // Unconditional protected-branch guards (run before both proof paths):
  // never let a branch self-justify its own deletion (#1363) and never delete
  // a destination branch or the repository's default branch.
  if (destinations.includes(branch)) {
    return { kind: "kept-no-destination" };
  }
  const defaultBranch = await readDefaultBranch(projectCwd);
  if (defaultBranch !== null && branch === defaultBranch) {
    return { kind: "kept-refused", detail: "refusing to delete the repository's default branch" };
  }
  const existing: string[] = [];
  for (const candidate of destinations) {
    if (await hasRef(projectCwd, `refs/heads/${candidate}`)) existing.push(candidate);
  }
  let merged = false;
  for (const candidate of existing) {
    if (await landedInDestination(projectCwd, branchRef, `refs/heads/${candidate}`)) {
      merged = true;
      break;
    }
  }
  if (!merged && opts?.mergedCommits && opts.mergedCommits.length > 0) {
    for (const oid of opts.mergedCommits) {
      if ((await hasCommit(projectCwd, oid)) && (await isAncestor(projectCwd, branchRef, oid))) {
        merged = true;
        break;
      }
    }
  }
  if (!merged) {
    return existing.length === 0 ? { kind: "kept-no-destination" } : { kind: "kept-unmerged" };
  }
  try {
    await git(projectCwd, ["branch", "-D", branch]);
  } catch (err) {
    return {
      kind: "kept-refused",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  return { kind: "removed" };
}

/** A branch the worktree's HEAD has been on, other than its recorded one (issue #978). */
export interface WorktreeVisitedBranch {
  branch: string;
  /** The branch's own reflog starts strictly after the worktree's: it was made during the worktree's life. */
  createdInWorktree: boolean;
}

/** Whether a worktree's current state is already in `destination`, and which branches it visited (issue #978). */
export interface WorktreeLanding {
  /** The branch the worktree has checked out now; null when detached or unreadable. */
  headBranch: string | null;
  /** The worktree's HEAD commit is an ancestor of (or equal to) `destination`. */
  headLanded: boolean;
  /** Local branches the worktree's HEAD reflog checked out, minus `recordedBranch` and `destination`. */
  visited: WorktreeVisitedBranch[];
}

/** Reflog entries as [unix seconds, message], newest first; [] when there is no reflog. */
async function readReflog(cwd: string, ref: string): Promise<Array<[number, string]>> {
  let out: string;
  try {
    out = await git(cwd, ["reflog", "show", "--date=unix", "--format=%gd%x09%gs", ref, "--"]);
  } catch {
    return [];
  }
  const entries: Array<[number, string]> = [];
  for (const line of out.split(/\r?\n/)) {
    const match = /@\{(\d+)\}\t(.*)$/.exec(line);
    if (match) entries.push([Number(match[1]), match[2]!]);
  }
  return entries;
}

/**
 * Reads what an already-merged finish needs beyond readMergeBackStatus (issue
 * #978): an agent may have left the recorded branch for its own working
 * branch inside the worktree, so the recorded branch being merged proves
 * nothing about HEAD. The worktree's HEAD reflog is per-worktree (it lives
 * under the worktree's admin dir), so its `checkout: moving from A to B`
 * entries name exactly the branches this checkout held. A visited branch
 * counts as made here only when its own reflog starts strictly after the
 * worktree's first HEAD entry; a branch with no reflog is never claimed.
 * Must run while the worktree still exists: removal deletes its HEAD reflog.
 */
export async function readWorktreeLanding(
  projectCwd: string,
  worktreePath: string,
  recordedBranch: string,
  destination: string,
): Promise<WorktreeLanding> {
  let head: string;
  try {
    head = (await git(worktreePath, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])).trim();
  } catch {
    head = "";
  }
  const headBranch = (await currentBranch(worktreePath)) || null;
  // #1313: a rebase/cherry-pick landing holds HEAD's content as equivalent
  // patches at different SHAs — landed, though not ancestral.
  const headLanded = head !== "" && (await landedInDestination(projectCwd, head, destination));
  const headLog = await readReflog(worktreePath, "HEAD");
  const born = headLog.length === 0 ? null : Math.min(...headLog.map(([at]) => at));
  const names = new Set<string>();
  for (const [, message] of headLog) {
    const match = /^checkout: moving from (.+) to (.+)$/.exec(message);
    if (match) names.add(match[2]!.trim());
  }
  if (headBranch !== null) names.add(headBranch);
  names.delete(recordedBranch);
  names.delete(destination);
  const visited: WorktreeVisitedBranch[] = [];
  for (const branch of names) {
    if (!(await hasRef(projectCwd, `refs/heads/${branch}`))) continue;
    const log = await readReflog(projectCwd, `refs/heads/${branch}`);
    const created = log.length === 0 ? null : Math.min(...log.map(([at]) => at));
    // Strictly later: reflogs keep whole seconds, and a tie is never claimed.
    visited.push({ branch, createdInWorktree: born !== null && created !== null && created > born });
  }
  return { headBranch, headLanded, visited };
}
