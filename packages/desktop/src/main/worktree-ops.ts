import {
  FLEET_GIT_SYNC_REF_PREFIX,
  addWorktree,
  addWorktreeForBranch,
  applyDiscardedChange,
  addWorktreeFromNewBase,
  checkoutBranch,
  finalizeMintBranch,
  git,
  landedInDestination,
  mintWorktreePath,
  readMergeBackStatus,
  readWorktreeDirty,
  readWorktreeLanding,
  listDiscardedChanges,
  reclaimCheckouts,
  removeWorktreeBranch,
  renameWorktreeBranch,
  resolveMergeDestination,
  syncWorktree,
  worktreeCheckoutMissing,
  type DiscardedApplyResult,
  type DiscardedChange,
  type Registry,
  type SessionWorktree,
  type WorktreeBranchRemoval,
  type WorktreeLanding,
  type SpawnRequest,
  type WorktreeCheckoutDescriptor,
  type WorktreeReleaseResult,
  type WorktreeSyncResult,
} from "@omp-ui/core";

export interface WorktreeOpsDependencies {
  registry: Registry;
  getWorktreesRoot: () => string;
}

export class WorktreeOps {
  constructor(private readonly deps: WorktreeOpsDependencies) {}

  async prepareSpawn(
    projectCwd: string,
    request: Exclude<SpawnRequest["worktree"], undefined>,
  ): Promise<{ worktree: SessionWorktree | null; minted: SessionWorktree | null }> {
    if (request === null) return { worktree: null, minted: null };
    if ("reuse" in request) return { worktree: { ...request.reuse }, minted: null };
    if ("checkout" in request) {
      const { branch } = request.checkout;
      const worktreePath = mintWorktreePath(this.deps.getWorktreesRoot(), projectCwd, branch);
      const base = await addWorktreeForBranch(projectCwd, worktreePath, branch);
      const worktree = { path: worktreePath, branch, base };
      return { worktree, minted: worktree };
    }
    const { branch, baseRef, baseBranch } = request.mint;
    const [mintBranch, mintBaseRef] = await finalizeMintBranch(
      projectCwd,
      branch,
      baseBranch,
      baseRef,
    );
    const worktreePath = mintWorktreePath(
      this.deps.getWorktreesRoot(),
      projectCwd,
      mintBranch,
    );
    const base =
      baseBranch === null
        ? await addWorktree(projectCwd, worktreePath, mintBranch, mintBaseRef)
        : await addWorktreeFromNewBase(
            projectCwd,
            worktreePath,
            mintBranch,
            baseBranch,
            mintBaseRef,
          );
    if (mintBaseRef !== null && mintBaseRef.startsWith(FLEET_GIT_SYNC_REF_PREFIX)) {
      await git(projectCwd, ["update-ref", "-d", mintBaseRef]).catch(() => {});
    }
    const worktree = { path: worktreePath, branch: mintBranch, base };
    return { worktree, minted: worktree };
  }

  async convert(
    tabId: string,
    projectCwd: string,
    spec:
      | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
      | { checkout: { branch: string } },
  ): Promise<SessionWorktree> {
    const { worktree } = await this.prepareSpawn(projectCwd, spec);
    if (worktree === null) throw new Error("worktree conversion produced no checkout");
    this.deps.registry.updateSession(tabId, { worktree });
    return worktree;
  }

  async assertClean(projectCwd: string, worktree: SessionWorktree): Promise<void> {
    if ((await readWorktreeDirty(projectCwd, worktree.path)) === true) {
      throw new Error(
        "the worktree has uncommitted changes — commit or discard them before returning",
      );
    }
  }

  reclaim(
    checkouts: ReadonlyArray<WorktreeCheckoutDescriptor>,
    opts?: { excludeTabIds?: ReadonlySet<string> },
  ) {
    const surviving =
      opts?.excludeTabIds === undefined
        ? this.deps.registry.sessions
        : this.deps.registry.sessions.filter((s) => !opts.excludeTabIds!.has(s.tabId));
    return reclaimCheckouts(checkouts, {
      worktreesRoot: this.deps.getWorktreesRoot(),
      survivingSessions: surviving,
    });
  }

  async reclaimOne(
    projectCwd: string,
    worktree: SessionWorktree,
    extra?: Pick<
      WorktreeCheckoutDescriptor,
      "keepBranch" | "mergedInto" | "mergedCommits" | "requireClean"
    > & { excludeTabId?: string; excludeTabIds?: ReadonlySet<string> },
  ): Promise<Pick<WorktreeReleaseResult, "checkoutKept" | "branchOutcome">> {
    const { excludeTabId, excludeTabIds, ...descriptorExtra } = extra ?? {};
    const exclusions = new Set(excludeTabIds ?? []);
    if (excludeTabId !== undefined) exclusions.add(excludeTabId);
    const [result] = await this.reclaim(
      [{ projectCwd, worktree, ...descriptorExtra }],
      exclusions.size === 0 ? undefined : { excludeTabIds: exclusions },
    );
    return result
      ? { checkoutKept: result.checkoutKept, branchOutcome: result.branchOutcome }
      : { checkoutKept: "failed", branchOutcome: "not-attempted" };
  }

  /**
   * The already-landed check behind omp-ui_session_finish (issue #978): the
   * destination resolved from the recorded base, the recorded branch in it,
   * the checkout clean, and the checkout's HEAD in it — an agent may have
   * worked on a branch of its own. Reads the HEAD reflog, so it must run
   * before the checkout is removed. A refusal is a user-facing reason.
   * When the checkout directory is already gone (#1014) the two
   * checkout-bound reads are impossible, so the answer degrades to
   * `{ ok: true, destination, gone: true }` on project-side facts alone:
   * destination exists, and the recorded branch ref — if it still exists —
   * is an ancestor of the destination. Refusal needs provable non-containment.
   * `landedOn` (#1013) declares where the work landed when it is not the
   * base-derived destination: it replaces the derivation for every check
   * below, nothing more — never a merge, never a push.
   */
  async landedFinish(
    projectCwd: string,
    worktree: SessionWorktree,
    landedOn?: string,
  ): Promise<
    | { ok: true; destination: string; landing: WorktreeLanding }
    | { ok: true; destination: string; gone: true }
    | { ok: false; reason: string }
  > {
    let destination: string | null;
    if (landedOn !== undefined) {
      destination = landedOn;
    } else {
      destination = (await resolveMergeDestination(projectCwd, worktree.base)).destination;
      if (destination === null) {
        return { ok: false, reason: `no local branch matches the worktree's base ${worktree.base ?? "(unrecorded)"}` };
      }
    }
    if (await worktreeCheckoutMissing(worktree.path)) {
      // #1014: an out-of-band removal must not strand the row forever. The
      // destination existence check and the branch-ancestry check both run
      // with cwd = projectCwd, so they survive the missing checkout; a ref
      // that vanished with the directory simply proves nothing to refuse on.
      const goneStatus = await readMergeBackStatus(projectCwd, worktree.branch, destination, null);
      if (!goneStatus.destinationExists) {
        return { ok: false, reason: `the base branch ${destination} no longer exists` };
      }
      // #1313: same patch-equivalence acceptance as the live path; a truly
      // unlanded commit still answers "+" to git cherry and refuses.
      if (goneStatus.branchExists && !(await landedInDestination(projectCwd, worktree.branch, destination))) {
        return {
          ok: false,
          reason: `${worktree.branch} has ${goneStatus.ahead} commit${goneStatus.ahead === 1 ? "" : "s"} ${destination} lacks; land the work first`,
        };
      }
      return { ok: true, destination, gone: true };
    }
    const status = await readMergeBackStatus(projectCwd, worktree.branch, destination, worktree.path);
    if (!status.destinationExists) return { ok: false, reason: `the base branch ${destination} no longer exists` };
    if (status.worktreeDirty === null) return { ok: false, reason: `the worktree at ${worktree.path} cannot be read` };
    if (status.worktreeDirty) return { ok: false, reason: "the worktree has uncommitted changes" };
    // #1313: ancestry alone refuses a rebase/cherry-pick landing whose every
    // ahead commit the destination already holds as an equivalent patch;
    // readMergeBackStatus stays raw (its other consumer, the finish dialog,
    // offers a real merge, where only ancestry means "nothing left to merge").
    if (status.branchExists && !(await landedInDestination(projectCwd, worktree.branch, destination))) {
      return {
        ok: false,
        reason: `${worktree.branch} has ${status.ahead} commit${status.ahead === 1 ? "" : "s"} ${destination} lacks; land the work first`,
      };
    }
    const landing = await readWorktreeLanding(projectCwd, worktree.path, worktree.branch, destination);
    if (!landing.headLanded) {
      return {
        ok: false,
        reason: `the worktree's checked-out ${landing.headBranch ?? "HEAD"} holds commits ${destination} lacks; land the work first`,
      };
    }
    return { ok: true, destination, landing };
  }

  /** Deletes `branch` only when it is fully in `destination` (removeWorktreeBranch's ancestry rule). */
  removeMergedBranch(projectCwd: string, branch: string, destination: string): Promise<WorktreeBranchRemoval> {
    return removeWorktreeBranch(projectCwd, branch, [destination]);
  }

  checkout(projectCwd: string, branch: string): Promise<void> {
    return checkoutBranch(projectCwd, branch);
  }

  sync(projectCwd: string, worktreePath: string, source: string): Promise<WorktreeSyncResult> {
    return syncWorktree(projectCwd, worktreePath, source);
  }

  /** omp's git-guard saves this checkout made (issue #973). */
  discarded(worktree: SessionWorktree): Promise<DiscardedChange[]> {
    return listDiscardedChanges(worktree.path, worktree.branch);
  }

  /** Re-applies one of `discarded`'s saves into the checkout (issue #973). */
  applyDiscarded(worktree: SessionWorktree, commit: string): Promise<DiscardedApplyResult> {
    return applyDiscardedChange(worktree.path, worktree.branch, commit);
  }

  async rename(tabId: string, worktree: SessionWorktree, newName: string): Promise<void> {
    await renameWorktreeBranch(worktree.path, worktree.branch, newName);
    this.deps.registry.updateSession(tabId, {
      worktree: { ...worktree, branch: newName },
    });
  }
}
