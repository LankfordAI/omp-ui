import {
  allPullRequestsMerged,
  listBranchPullRequests,
  type AutoSettledSession,
  type OwnedSessionRecord,
  type PullRequestLink,
  type PullRequestLookup,
} from "@omp-ui/core";

/** Poll cadence while an omp-ui window has focus. */
export const PR_POLL_FOCUSED_MS = 60_000;
/** Poll cadence while no window has focus (issue #985: back off). */
export const PR_POLL_BLURRED_MS = 5 * 60_000;
/** A repository gh cannot answer (gh missing, logged out, not GitHub) waits
 *  this long; a transient failure (a GitHub 5xx, a timeout) retries on the next poll. */
export const PR_POLL_FAILED_MS = 15 * 60_000;
/** Focus polls at once only when the last poll is at least this old. */
const PR_POLL_FOCUS_STALE_MS = 30_000;
/** Debounce before a terminal turn-end refreshes its repository's PR links (coalesces bursts and buffers GraphQL read-after-write lag). */
export const PR_REFRESH_DEBOUNCE_MS = 1_500;
/** Minimum interval between turn-end PR link refreshes for the same repository. */
export const PR_REFRESH_COOLDOWN_MS = 10_000;
/** Caps concurrent `git branch --show-current` subprocesses per repository poll. */
const CURRENT_BRANCH_CONCURRENCY = 8;

export interface PullRequestPollerDeps {
  /** The live registry's records, re-read on every poll. */
  sessions: () => readonly OwnedSessionRecord[];
  /** The registry's partial write. */
  updateSession: (tabId: string, patch: Pick<OwnedSessionRecord, "pullRequests">) => unknown;
  /** The app-wide default; a record's autoSettleOnMerge overrides it. */
  autoSettleDefault: () => boolean;
  isLive: (tabId: string) => boolean;
  isTurnRunning: (tabId: string) => boolean;
  /** The Settle reap (`SessionManager.settleSession`): true = settled. */
  settle: (tabId: string) => Promise<boolean>;
  /** Quietly reclaims a merged worktree on an already-settled dormant session (issue #1408). */
  reclaimMergedWorktree?: (tabId: string) => Promise<boolean>;
  /**
   * The worktree's actual HEAD branch: an agent may have left the minted
   * branch (`git checkout -b fix/...`) and opened its PR from there, so the
   * recorded `worktree.branch` no longer names the branch to poll.
   */
  currentBranch?: (worktreePath: string) => Promise<string | null>;
  /** Fans the changed rows out to every renderer and joined client. */
  broadcast: () => void;
  /** Tells renderers which sessions a merge settled, so they can offer Undo. */
  announceSettled: (sessions: AutoSettledSession[]) => void;
  isFocused: () => boolean;
  lookup?: (cwd: string, branches: readonly string[]) => Promise<PullRequestLookup>;
  now?: () => number;
}

function sameLinks(a: readonly PullRequestLink[], b: readonly PullRequestLink[]): boolean {
  return a.length === b.length && a.every((link, i) => {
    const other = b[i]!;
    return (
      link.number === other.number &&
      link.url === other.url &&
      link.state === other.state &&
      link.checks === other.checks &&
      link.headRefOid === other.headRefOid
    );
  });
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const i = nextIndex++;
        if (i >= items.length) return;
        results[i] = await fn(items[i]!);
      }
    }),
  );
  return results;
}

/**
 * Links pull requests to worktree sessions and settles a session once its
 * PRs merge (issue #985). One `gh` call per repository per poll answers every
 * worktree branch in it; a repository whose lookup fails backs off. The
 * settle fires on the transition only — a session whose links were already
 * all merged when it was resumed is never settled again — and waits out a
 * running turn instead of reaping it.
 */
export class PullRequestPoller {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private started = false;
  private disposed = false;
  private lastPollAt = 0;
  /** projectCwd → epoch ms before which a failed repository is skipped. */
  private readonly failedUntil = new Map<string, number>();
  /** Sessions whose PRs merged, waiting for their turn to end before settling. */
  private readonly pendingSettle = new Set<string>();
  /** Per-repository execution tail: prevents concurrent lookups for one repo and stops slow siblings from blocking fast repos. */
  private readonly repoChain = new Map<string, Promise<void>>();
  /** Repos that already have a trailing link-only refresh queued in repoChain (capped at one). */
  private readonly queuedRefreshRepos = new Set<string>();
  /** Pending per-repo debounce/cooldown timers for turn-end refreshes. */
  private readonly refreshTimers = new Map<string, NodeJS.Timeout>();
  /** projectCwd → epoch ms when the last turn-end refresh began (periodic polls never stamp this). */
  private readonly lastRefreshAtByRepo = new Map<string, number>();
  private readonly now: () => number;
  private readonly lookup: (cwd: string, branches: readonly string[]) => Promise<PullRequestLookup>;

  constructor(private readonly deps: PullRequestPollerDeps) {
    this.now = deps.now ?? Date.now;
    this.lookup = deps.lookup ?? ((cwd, branches) => listBranchPullRequests(cwd, branches));
  }

  /** Starts polling: one poll now, then on the focus-dependent cadence. */
  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    void this.poll();
  }

  /** A window gained focus: poll now if the last answer is stale, and return to the fast cadence. */
  onFocus(): void {
    if (!this.started || this.disposed) return;
    if (this.now() - this.lastPollAt >= PR_POLL_FOCUS_STALE_MS) void this.poll();
    else this.arm();
  }

  /** A live session finished a terminal run: refresh its repo's PR links without settling or shifting poll timers. */
  onTurnEnded(tabId: string): void {
    if (!this.started || this.disposed) return;
    const record = this.deps.sessions().find((s) => s.tabId === tabId);
    if (record === undefined || record.worktree === null || record.chat) return;
    this.scheduleRepoRefresh(record.projectCwd);
  }

  /** One poll; a poll already in flight is joined, never doubled. */
  poll(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.running ??= this.runPoll().finally(() => {
      this.running = null;
      this.arm();
    });
    return this.running;
  }

  dispose(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const timer of this.refreshTimers.values()) clearTimeout(timer);
    this.refreshTimers.clear();
    this.queuedRefreshRepos.clear();
    return Promise.allSettled([
      this.running ?? Promise.resolve(),
      ...this.repoChain.values(),
    ]).then(() => undefined);
  }

  private arm(): void {
    if (this.disposed || !this.started) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.poll(), this.deps.isFocused() ? PR_POLL_FOCUSED_MS : PR_POLL_BLURRED_MS);
    this.timer.unref?.();
  }

  private scheduleRepoRefresh(cwd: string): void {
    if (!this.started || this.disposed) return;
    if ((this.failedUntil.get(cwd) ?? 0) > this.now()) return;
    if (this.queuedRefreshRepos.has(cwd) || this.refreshTimers.has(cwd)) return;
    const lastRefresh = this.lastRefreshAtByRepo.get(cwd) ?? 0;
    const cooldownRemaining = lastRefresh > 0 ? lastRefresh + PR_REFRESH_COOLDOWN_MS - this.now() : 0;
    const delayMs = Math.max(PR_REFRESH_DEBOUNCE_MS, cooldownRemaining);
    const timer = setTimeout(() => {
      this.refreshTimers.delete(cwd);
      if (!this.started || this.disposed || this.queuedRefreshRepos.has(cwd)) return;
      this.queuedRefreshRepos.add(cwd);
      void this.enqueueRepo(cwd, async () => {
        this.queuedRefreshRepos.delete(cwd);
        if (this.disposed) return;
        this.lastRefreshAtByRepo.set(cwd, this.now());
        await this.pollRepo(cwd, { allowReclaim: false });
      });
    }, delayMs);
    timer.unref?.();
    this.refreshTimers.set(cwd, timer);
  }

  private enqueueRepo(cwd: string, work: () => Promise<void>): Promise<void> {
    const prev = this.repoChain.get(cwd) ?? Promise.resolve();
    const next = prev.then(work, work);
    const tracked = next.finally(() => {
      if (this.repoChain.get(cwd) === tracked) this.repoChain.delete(cwd);
    });
    this.repoChain.set(cwd, tracked);
    return tracked;
  }

  private async runPoll(): Promise<void> {
    this.lastPollAt = this.now();
    const repos = new Set<string>();
    for (const s of this.deps.sessions()) {
      if (s.worktree !== null && !s.chat) repos.add(s.projectCwd);
    }
    await Promise.all(
      [...repos].map((cwd) =>
        this.enqueueRepo(cwd, () => this.pollRepo(cwd, { allowReclaim: true })),
      ),
    );
    if (this.disposed) return;
    await this.settlePending();
  }

  private async pollRepo(cwd: string, opts: { allowReclaim: boolean }): Promise<void> {
    if (this.disposed || (this.failedUntil.get(cwd) ?? 0) > this.now()) return;
    const allSessions = this.deps.sessions();
    const repoSessions = allSessions.filter((s) => {
      if (s.projectCwd !== cwd || s.worktree === null || s.chat) return false;
      // A linked plan-review builder sharing its planner's worktree does not poll or auto-settle
      // independently — the planner owns PR polling and atomically settles both when PRs merge.
      if (s.planReview?.role === "builder") {
        const planner = allSessions.find((p) => p.tabId === s.planReview!.partnerTabId);
        if (planner?.worktree != null && planner.worktree.path === s.worktree.path) {
          return false;
        }
      }
      return true;
    });
    if (repoSessions.length === 0) return;
    // The effective branch a PR poll must key on: the worktree's actual HEAD
    // when it can be read, else the recorded mint. One sub-second git call per
    // worktree-holding session; no cache, because branch drift is exactly what
    // must be observed.
    const effectiveBranch = new Map<string, string>();
    const branches = new Set<string>();
    const resolvedStart = await mapWithConcurrency(
      repoSessions,
      CURRENT_BRANCH_CONCURRENCY,
      async (s) => {
        let branch = s.worktree!.branch;
        if (this.deps.currentBranch !== undefined) {
          branch = (await this.deps.currentBranch(s.worktree!.path).catch(() => null)) ?? s.worktree!.branch;
        }
        return { tabId: s.tabId, branch };
      },
    );
    if (this.disposed) return;
    for (const { tabId, branch } of resolvedStart) {
      effectiveBranch.set(tabId, branch);
      branches.add(branch);
    }
    let answer: PullRequestLookup;
    try {
      answer = await this.lookup(cwd, [...branches]);
    } catch (err) {
      answer = { ok: false, reason: "failed", detail: err instanceof Error ? err.message : String(err) };
    }
    if (this.disposed) return;
    if (!answer.ok) {
      if (answer.reason !== "failed") this.failedUntil.set(cwd, this.now() + PR_POLL_FAILED_MS);
      console.warn(`[pull-requests] ${cwd}: ${answer.reason}${answer.detail ? ` (${answer.detail})` : ""}`);
      return;
    }
    this.failedUntil.delete(cwd);
    // A drift while gh ran (agent ran `git checkout -b` in the worktree):
    // re-resolve the effective branch now that the answer is here. Only a
    // branch that still resolves to the answer's grouping may consume its
    // results — links for a pre-drift branch are never applied.
    const candidates = this.deps
      .sessions()
      .filter((s) => s.projectCwd === cwd && s.worktree !== null && effectiveBranch.has(s.tabId));
    const resolvedNow = await mapWithConcurrency(
      candidates,
      CURRENT_BRANCH_CONCURRENCY,
      async (s) => {
        const startBranch = effectiveBranch.get(s.tabId)!;
        let branch = startBranch;
        if (this.deps.currentBranch !== undefined) {
          branch = (await this.deps.currentBranch(s.worktree!.path).catch(() => null)) ?? s.worktree!.branch;
        }
        return { tabId: s.tabId, branch: branches.has(branch) ? branch : null };
      },
    );
    if (this.disposed) return;
    const branchNow = new Map<string, string | null>();
    for (const { tabId, branch } of resolvedNow) {
      branchNow.set(tabId, branch);
    }
    let changed = false;
    /** Records whose links were persisted this poll: fresh transitions, not stable state. */
    const persisted = new Set<string>();
    // Re-read: a record may have been deleted or released while gh ran.
    for (const s of this.deps.sessions()) {
      // branchNow is the mid-poll re-resolution: null = the record's
      // effective branch left this poll's grouping while gh ran, so this
      // answer must not touch it. undefined = not a record of this repo
      // grouping (e.g. its worktree vanished), same verdict.
      const branch = branchNow.get(s.tabId);
      if (branch === undefined || branch === null) continue;
      if (s.projectCwd !== cwd || s.worktree === null || !branches.has(branch)) continue;
      // Stale results for a branch the record has since drifted away from
      // must not be applied: answers are keyed by the effective branch the
      // grouping resolved for this poll.
      const next = answer.byBranch.get(branch) ?? [];
      if (sameLinks(s.pullRequests, next)) continue;
      // A branch whose PR vanished (deleted head, transferred repo) keeps
      // its last links rather than reading as "no PR": an empty answer
      // never erases history the forge once reported.
      if (next.length === 0) continue;
      // Only the observed transition settles: links that were already
      // known and not all merged, now all merged. A first sighting of an
      // already-merged PR (an upgrade, a branch checked out after its
      // merge) and a session resumed after its merge are left alone.
      if (
        allPullRequestsMerged(next) &&
        ((s.pullRequests.length > 0 && !allPullRequestsMerged(s.pullRequests)) ||
          (allPullRequestsMerged(s.pullRequests) &&
            !this.deps.isLive(s.tabId) &&
            s.settledAtMs !== null &&
            !s.snoozed &&
            s.worktree !== null))
      ) {
        this.pendingSettle.add(s.tabId);
      }
      // Fresh links persist BEFORE any reclaim decision, so a newly opened
      // PR on a merged branch lands in the registry and blocks reclaim,
      // and a headRefOid backfill reaches the reclaim planner.
      this.deps.updateSession(s.tabId, { pullRequests: next });
      persisted.add(s.tabId);
      changed = true;
    }
    if (changed) this.deps.broadcast();
    // Reclaim is a condition, not an event: every successful poll re-checks
    // stuck dormant records, regardless of sameLinks. The settle transition
    // logic above stays event-driven (ADR-0079). A settled record is acted
    // on the same poll its links change (the headRefOid backfill); an
    // unsettled record whose links just changed belongs to the settle path
    // this poll — settleSession reclaims as part of settling — and the arm
    // picks it up on the next poll if it is still dormant and unsettled.
    if (opts.allowReclaim && this.deps.reclaimMergedWorktree !== undefined) {
      for (const s of this.deps.sessions()) {
        const branch = branchNow.get(s.tabId);
        if (branch === undefined || branch === null) continue;
        if (s.projectCwd !== cwd || s.worktree === null || !branches.has(branch)) continue;
        if (this.deps.isLive(s.tabId) || s.snoozed) continue;
        if (this.pendingSettle.has(s.tabId) || (s.settledAtMs === null && persisted.has(s.tabId))) continue;
        // The keep-last rule: an empty fresh answer freezes the stored
        // links, so the reclaim decision reads them, not the answer —
        // but only when the effective branch is still the recorded one.
        // On a drifted branch the stored links belong to the pre-drift
        // branch, and an empty answer for the drifted branch proves
        // nothing about it; drift requires fresh merged links here.
        const fresh = answer.byBranch.get(branch) ?? [];
        const merged =
          allPullRequestsMerged(fresh) ||
          (fresh.length === 0 &&
            branch === s.worktree.branch &&
            allPullRequestsMerged(s.pullRequests));
        if (!merged) continue;
        if (!(s.autoSettleOnMerge ?? this.deps.autoSettleDefault())) continue;
        try {
          await this.deps.reclaimMergedWorktree(s.tabId);
        } catch (err) {
          console.warn(`[pull-requests] ${s.tabId}: merged worktree reclaim failed:`, err);
        }
      }
    }
  }

  private async settlePending(): Promise<void> {
    const settled: AutoSettledSession[] = [];
    for (const tabId of [...this.pendingSettle]) {
      const record = this.deps.sessions().find((s) => s.tabId === tabId);
      // Gone, reopened (a new open PR), or opted out: nothing to settle.
      if (record === undefined || !allPullRequestsMerged(record.pullRequests) || !(record.autoSettleOnMerge ?? this.deps.autoSettleDefault())) {
        this.pendingSettle.delete(tabId);
        continue;
      }
      const live = this.deps.isLive(tabId);
      // Already settled and unsnoozed: nothing left to settle, but quietly
      // reclaim its clean merged worktree if one still lingers on disk (#1408).
      if (!live && record.settledAtMs !== null && !record.snoozed) {
        this.pendingSettle.delete(tabId);
        if (record.worktree !== null && this.deps.reclaimMergedWorktree !== undefined) {
          try {
            await this.deps.reclaimMergedWorktree(tabId);
          } catch (err) {
            console.warn(`[pull-requests] ${tabId}: merged worktree reclaim failed:`, err);
          }
        }
        continue;
      }
      // Never reap a turn: the agent may have merged the PR itself and still be reporting.
      if (live && this.deps.isTurnRunning(tabId)) continue;
      this.pendingSettle.delete(tabId);
      const entry: AutoSettledSession = {
        tabId,
        title: record.cachedTitle?.trim() || "New session",
        wasLive: live,
        snoozed: record.snoozed,
        snoozedUntilMs: record.snoozed ? record.snoozedUntilMs : null,
      };
      try {
        if (await this.deps.settle(tabId)) settled.push(entry);
      } catch (err) {
        console.warn(`[pull-requests] ${tabId}: merge settle failed:`, err);
      }
    }
    if (settled.length > 0) this.deps.announceSettled(settled);
  }
}
