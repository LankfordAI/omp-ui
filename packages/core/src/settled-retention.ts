import type { OwnedSessionRecord } from "./types";
import { planReviewPlannerTabId, swarmWorkerTabIds } from "./registry";
import { readWorktreeDirty, worktreeCheckoutMissing } from "./worktree";
import {
  SETTLED_RETENTION_DAY_MS,
  SETTLED_RETENTION_DEFAULT_DAYS,
  SETTLED_RETENTION_MAX_DAYS,
  SETTLED_RETENTION_MIN_DAYS,
  SETTLED_RETENTION_SWEEP_MS,
  isValidSettledRetentionDays,
} from "./settled-retention-constants";

export {
  SETTLED_RETENTION_DAY_MS,
  SETTLED_RETENTION_DEFAULT_DAYS,
  SETTLED_RETENTION_MAX_DAYS,
  SETTLED_RETENTION_MIN_DAYS,
  SETTLED_RETENTION_SWEEP_MS,
  isValidSettledRetentionDays,
};

export interface SettledRetentionDeps {
  getRetentionDays: () => number | null;
  getGraceFloorMs: () => number | null;
  sessions: () => readonly OwnedSessionRecord[];
  isLive: (tabId: string) => boolean;
  isViewed: (tabId: string) => boolean;
  awaitingHumanAnswer: (tabId: string) => boolean;
  reclaimMergedWorktree: (tabId: string) => Promise<boolean>;
  /** Calls SessionManager.deleteSession(tabId, false, { requireCleanWorktree: true }). */
  deleteSession: (tabId: string) => Promise<unknown>;
  /** Injectable for deterministic unit tests; defaults to readWorktreeDirty / worktreeCheckoutMissing. */
  readWorktreeDirty?: (projectCwd: string, worktreePath: string) => Promise<boolean | null>;
  worktreeCheckoutMissing?: (worktreePath: string) => Promise<boolean>;
  now?: () => number;
  sweepIntervalMs?: number;
}

/**
 * Automatic pruning of old Settled owned sessions (issue #1702): runs on boot,
 * on a periodic sweep (default 6 h), and whenever the retention window is
 * enabled or updated. Protects pinned sessions, routine runs, held/scheduled
 * prompts, live/viewed/answer-waiting sessions, linked plan-review planners,
 * active swarm coordinators/workers, and unshared dirty or unreadable worktrees.
 */
export class SettledRetention {
  private readonly now: () => number;
  private readonly sweepIntervalMs: number;
  private readonly checkDirty: (projectCwd: string, worktreePath: string) => Promise<boolean | null>;
  private readonly checkMissing: (worktreePath: string) => Promise<boolean>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<number> | null = null;
  private rerunRequested = false;
  private disposed = false;

  constructor(private readonly deps: SettledRetentionDeps) {
    this.now = deps.now ?? Date.now;
    this.sweepIntervalMs = deps.sweepIntervalMs ?? SETTLED_RETENTION_SWEEP_MS;
    this.checkDirty = deps.readWorktreeDirty ?? readWorktreeDirty;
    this.checkMissing = deps.worktreeCheckoutMissing ?? worktreeCheckoutMissing;
  }

  /** Runs one boot pass (fire-and-forget) and arms the periodic sweep timer. */
  start(): void {
    if (this.disposed) return;
    if (this.timer === null) {
      this.timer = setInterval(() => {
        if (!this.disposed) void this.prune();
      }, this.sweepIntervalMs);
      this.timer.unref?.();
    }
    void this.prune();
  }

  /**
   * Prunes eligible settled sessions once; concurrent callers share the
   * in-flight pass and queue at most one follow-up rerun so tightened settings
   * take effect immediately after an active pass finishes.
   */
  prune(): Promise<number> {
    if (this.disposed) return Promise.resolve(0);
    if (this.running !== null) {
      this.rerunRequested = true;
      return this.running;
    }
    this.running = this.runLoop().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  dispose(): void {
    this.disposed = true;
    this.rerunRequested = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async runLoop(): Promise<number> {
    let totalDeleted = 0;
    for (;;) {
      this.rerunRequested = false;
      if (this.disposed) break;
      totalDeleted += await this.pass();
      if (this.disposed || !this.rerunRequested) break;
    }
    return totalDeleted;
  }

  private cutoffMs(): number | null {
    const days = this.deps.getRetentionDays();
    if (days === null || !isValidSettledRetentionDays(days)) return null;
    return this.now() - days * SETTLED_RETENTION_DAY_MS;
  }

  private isPastCutoff(settledAtMs: number, cutoffMs: number): boolean {
    const graceFloorMs = this.deps.getGraceFloorMs();
    const effectiveSettledAt =
      graceFloorMs !== null && Number.isFinite(graceFloorMs)
        ? Math.max(settledAtMs, graceFloorMs)
        : settledAtMs;
    return Number.isFinite(effectiveSettledAt) && effectiveSettledAt < cutoffMs;
  }

  private isRecordEligible(
    record: OwnedSessionRecord,
    sessions: readonly OwnedSessionRecord[],
    cutoffMs: number,
  ): boolean {
    if (record.settledAtMs === null || record.snoozed) return false;
    if (record.pinnedAtMs !== null) return false;
    if (record.routine !== null) return false;
    if (record.heldPrompt !== null || record.scheduledPrompt !== null) return false;
    if (
      this.deps.isLive(record.tabId) ||
      this.deps.isViewed(record.tabId) ||
      this.deps.awaitingHumanAnswer(record.tabId)
    ) {
      return false;
    }
    if (!this.isPastCutoff(record.settledAtMs, cutoffMs)) return false;

    // Nested plan-review planner: deleted automatically with its builder; deleting
    // it directly throws in SessionManager.deleteSession while its builder exists.
    if (record.planReview?.role === "planner") {
      const builder = sessions.find((s) => s.tabId === record.planReview!.partnerTabId);
      if (builder?.planReview?.linkId === record.planReview.linkId) return false;
    }

    // Swarm worker/verifier: coordinator deletion handles workers while coordinator exists.
    if (record.swarm != null && record.swarm.role !== "coordinator") {
      const coordinator = sessions.find(
        (s) =>
          s.swarm?.swarmId === record.swarm!.swarmId &&
          s.swarm.role === "coordinator",
      );
      if (coordinator !== undefined) return false;
    }

    // Linked plan-review builder: its nested planner is deleted with it, so the
    // planner must also be safe to remove.
    const linkedPlannerId = planReviewPlannerTabId(sessions, record.tabId);
    if (linkedPlannerId !== null) {
      const planner = sessions.find((s) => s.tabId === linkedPlannerId);
      if (planner !== undefined && !this.isLinkedPlannerSafe(planner)) return false;
    }

    // Swarm coordinator: every worker must be dormant and unviewed.
    if (record.swarm?.role === "coordinator") {
      const workerIds = swarmWorkerTabIds(sessions, record.tabId);
      for (const workerId of workerIds) {
        if (this.deps.isLive(workerId) || this.deps.isViewed(workerId)) return false;
      }
    }

    return true;
  }

  private isLinkedPlannerSafe(planner: OwnedSessionRecord): boolean {
    if (planner.snoozed || planner.pinnedAtMs !== null) return false;
    if (planner.heldPrompt !== null || planner.scheduledPrompt !== null) return false;
    if (
      this.deps.isLive(planner.tabId) ||
      this.deps.isViewed(planner.tabId) ||
      this.deps.awaitingHumanAnswer(planner.tabId)
    ) {
      return false;
    }
    return true;
  }

  private async isWorktreeSafeToPrune(
    record: OwnedSessionRecord,
    sessions: readonly OwnedSessionRecord[],
    excludeTabIds: ReadonlySet<string>,
  ): Promise<boolean> {
    if (record.worktree === null) return true;
    const worktreePath = record.worktree.path;
    const sharedWithSurvivor = sessions.some(
      (s) => !excludeTabIds.has(s.tabId) && s.worktree?.path === worktreePath,
    );
    if (sharedWithSurvivor) return true;
    try {
      const dirty = await this.checkDirty(record.projectCwd, worktreePath);
      if (dirty === false) return true;
      if (dirty === true) return false;
      // dirty === null (unreadable): only proceed when the directory is confirmed gone.
      return await this.checkMissing(worktreePath);
    } catch (err) {
      console.warn(`[settled-retention] worktree probe failed for ${record.tabId}:`, err);
      return false;
    }
  }

  private async pass(): Promise<number> {
    const initialCutoff = this.cutoffMs();
    if (initialCutoff === null) return 0;

    const initialSessions = this.deps.sessions();
    const candidateIds = initialSessions
      .filter((record) => this.isRecordEligible(record, initialSessions, initialCutoff))
      .map((record) => record.tabId);

    let deleted = 0;
    for (const tabId of candidateIds) {
      if (this.disposed) break;

      const preCutoff = this.cutoffMs();
      if (preCutoff === null) break;

      const beforeReclaimSessions = this.deps.sessions();
      const beforeReclaim = beforeReclaimSessions.find((s) => s.tabId === tabId);
      if (!beforeReclaim || !this.isRecordEligible(beforeReclaim, beforeReclaimSessions, preCutoff)) {
        continue;
      }

      if (beforeReclaim.worktree !== null) {
        try {
          await this.deps.reclaimMergedWorktree(tabId);
        } catch (err) {
          console.warn(`[settled-retention] could not reclaim merged worktree for ${tabId}:`, err);
        }
      }

      if (this.disposed) break;

      // Re-read after reclaimMergedWorktree and verify worktree safety.
      const checkSessions = this.deps.sessions();
      const current = checkSessions.find((s) => s.tabId === tabId);
      const checkCutoff = this.cutoffMs();
      if (
        checkCutoff === null ||
        !current ||
        !this.isRecordEligible(current, checkSessions, checkCutoff)
      ) {
        continue;
      }

      const linkedPlannerId = planReviewPlannerTabId(checkSessions, tabId);
      const deletingIds = new Set<string>([tabId]);
      if (linkedPlannerId !== null) deletingIds.add(linkedPlannerId);

      if (!(await this.isWorktreeSafeToPrune(current, checkSessions, deletingIds))) {
        continue;
      }

      if (linkedPlannerId !== null) {
        const planner = checkSessions.find((s) => s.tabId === linkedPlannerId);
        if (
          planner?.worktree != null &&
          planner.worktree.path !== current.worktree?.path &&
          !(await this.isWorktreeSafeToPrune(planner, checkSessions, deletingIds))
        ) {
          continue;
        }
      }

      if (this.disposed) break;

      // TOCTOU re-check right before deleteSession: settings or session state
      // may have changed while git worktree probes were running.
      const finalCutoff = this.cutoffMs();
      if (finalCutoff === null) break;
      const finalSessions = this.deps.sessions();
      const finalRecord = finalSessions.find((s) => s.tabId === tabId);
      if (!finalRecord || !this.isRecordEligible(finalRecord, finalSessions, finalCutoff)) {
        continue;
      }
      // If a worktree appeared or changed path after our probe, skip until next pass.
      if (finalRecord.worktree?.path !== current.worktree?.path) {
        continue;
      }

      try {
        await this.deps.deleteSession(tabId);
        deleted += 1;
      } catch (err) {
        console.warn(`[settled-retention] could not delete ${tabId}:`, err);
      }
    }

    return deleted;
  }
}
