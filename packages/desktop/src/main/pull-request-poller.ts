import {
  allPullRequestsMerged,
  listRepositoryPullRequests,
  type AutoSettledSession,
  type OwnedSessionRecord,
  type PullRequestLink,
  type PullRequestLookup,
  type RepositoryPullRequestLookup,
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
  /** Epoch ms the tab's current live process started; null when dormant. */
  liveStartedAt?: (tabId: string) => number | null;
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
  lookupRepo?: (
    cwd: string,
    request: { branches: readonly string[]; numbers: readonly number[] },
  ) => Promise<RepositoryPullRequestLookup>;
  now?: () => number;
}

function isPollable(s: OwnedSessionRecord): boolean {
  return !s.chat && (s.worktree !== null || s.pullRequests.length > 0);
}

function sameLinks(a: readonly PullRequestLink[], b: readonly PullRequestLink[]): boolean {
  return a.length === b.length && a.every((link, i) => {
    const other = b[i]!;
    return (
      link.number === other.number &&
      link.url === other.url &&
      link.state === other.state &&
      link.checks === other.checks &&
      link.headRefOid === other.headRefOid &&
      link.mergedAtMs === other.mergedAtMs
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
 * settle fires on the open-to-merged transition or a first merged sighting
 * whose forge `mergedAtMs` postdates the live process start (never on a
 * resumed-after-merge or branch-after-merge session), and waits out a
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
  /** tabId -> live process start when armed; null when dormant or unavailable. */
  private readonly pendingSettle = new Map<string, number | null>();
  /** Per-repository execution tail: prevents concurrent lookups for one repo and stops slow siblings from blocking fast repos. */
  private readonly repoChain = new Map<string, Promise<void>>();
  /** Repos that already have a trailing link-only refresh queued in repoChain (capped at one). */
  private readonly queuedRefreshRepos = new Set<string>();
  /** Pending per-repo debounce/cooldown timers for turn-end refreshes. */
  private readonly refreshTimers = new Map<string, NodeJS.Timeout>();
  /** projectCwd → epoch ms when the last turn-end refresh began (periodic polls never stamp this). */
  private readonly lastRefreshAtByRepo = new Map<string, number>();
  private readonly now: () => number;
  private readonly lookupRepo: (
    cwd: string,
    request: { branches: readonly string[]; numbers: readonly number[] },
  ) => Promise<RepositoryPullRequestLookup>;

  constructor(private readonly deps: PullRequestPollerDeps) {
    this.now = deps.now ?? Date.now;
    if (deps.lookupRepo !== undefined) {
      this.lookupRepo = deps.lookupRepo;
    } else if (deps.lookup !== undefined) {
      const legacy = deps.lookup;
      this.lookupRepo = async (cwd, request) => {
        if (request.numbers.length > 0) {
          throw new Error("PullRequestPoller: legacy `lookup` does not support number-based polling; pass `lookupRepo` instead");
        }
        const res = await legacy(cwd, request.branches);
        if (!res.ok) return res;
        return { ok: true, byBranch: res.byBranch, byNumber: new Map() };
      };
    } else {
      this.lookupRepo = (cwd, request) => listRepositoryPullRequests(cwd, request);
    }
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

  /** A live session finished a terminal run: refresh its repo's PR links, then settle pending merges without shifting poll timers. */
  onTurnEnded(tabId: string): void {
    if (!this.started || this.disposed) return;
    const record = this.deps.sessions().find((s) => s.tabId === tabId);
    if (record === undefined || !isPollable(record)) return;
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
        if (this.disposed) return;
        await this.settlePending();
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
      if (isPollable(s)) repos.add(s.projectCwd);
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
    const worktreeSessions = allSessions.filter((s) => {
      if (s.projectCwd !== cwd || s.worktree === null || s.chat) return false;
      // A linked plan-review planner sharing its builder's worktree does not poll or auto-settle
      // independently — the builder owns PR polling and atomically settles both when PRs merge.
      if (s.planReview?.role === "planner") {
        const builder = allSessions.find((b) => b.tabId === s.planReview!.partnerTabId);
        if (builder?.worktree != null && builder.worktree.path === s.worktree.path) {
          return false;
        }
      }
      return true;
    });
    const checkoutSessions = allSessions.filter(
      (s) => s.projectCwd === cwd && s.worktree === null && !s.chat && s.pullRequests.length > 0,
    );
    if (worktreeSessions.length === 0 && checkoutSessions.length === 0) return;
    // The effective branch a PR poll must key on: the worktree's actual HEAD
    // when it can be read, else the recorded mint. One sub-second git call per
    // worktree-holding session; no cache, because branch drift is exactly what
    // must be observed.
    const effectiveBranch = new Map<string, string>();
    const branches = new Set<string>();
    if (worktreeSessions.length > 0) {
      const resolvedStart = await mapWithConcurrency(
        worktreeSessions,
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
    }
    const checkoutTabIds = new Set<string>();
    const numbers = new Set<number>();
    for (const s of checkoutSessions) {
      checkoutTabIds.add(s.tabId);
      for (const link of s.pullRequests) numbers.add(link.number);
    }
    let answer: RepositoryPullRequestLookup;
    try {
      answer = await this.lookupRepo(cwd, { branches: [...branches], numbers: [...numbers] });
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
      if (s.projectCwd !== cwd || s.chat) continue;
      let next: PullRequestLink[];
      if (s.worktree !== null) {
        // branchNow is the mid-poll re-resolution: null = the record's
        // effective branch left this poll's grouping while gh ran, so this
        // answer must not touch it. undefined = not a record of this repo
        // grouping (e.g. its worktree vanished), same verdict.
        const branch = branchNow.get(s.tabId);
        if (branch === undefined || branch === null || !branches.has(branch)) continue;
        // Stale results for a branch the record has since drifted away from
        // must not be applied: answers are keyed by the effective branch the
        // grouping resolved for this poll.
        next = answer.byBranch.get(branch) ?? [];
      } else {
        if (!checkoutTabIds.has(s.tabId) || s.pullRequests.length === 0) continue;
        // Keep-last rule: if the forge answer omits a linked PR number, keep
        // the previously stored link and preserve newest-first order.
        next = s.pullRequests.map((link) => answer.byNumber.get(link.number) ?? link);
      }
      if (sameLinks(s.pullRequests, next)) continue;
      // A branch whose PR vanished (deleted head, transferred repo) keeps
      // its last links rather than reading as "no PR": an empty answer
      // never erases history the forge once reported.
      if (next.length === 0) continue;
      // A merge settles on the observed open-to-merged transition, or on a
      // first merged sighting whose forge merge time postdates the current
      // live process start. A session whose PR merged before this live
      // process started (resumed after merge, fresh branch checkout) is left
      // alone, as is a legacy link without a merge time.
      const live = this.deps.isLive(s.tabId);
      const liveStartedAt = live ? (this.deps.liveStartedAt?.(s.tabId) ?? null) : null;
      const mergedDuringLive =
        liveStartedAt !== null &&
        next.some((link) => link.mergedAtMs !== undefined && link.mergedAtMs > liveStartedAt);
      if (
        allPullRequestsMerged(next) &&
        ((s.pullRequests.length > 0 && !allPullRequestsMerged(s.pullRequests)) ||
          mergedDuringLive ||
          (allPullRequestsMerged(s.pullRequests) &&
            !live &&
            s.settledAtMs !== null &&
            !s.snoozed &&
            s.worktree !== null))
      ) {
        this.pendingSettle.set(s.tabId, liveStartedAt);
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
    for (const tabId of [...this.pendingSettle.keys()]) {
      const armedStart = this.pendingSettle.get(tabId) ?? null;
      const record = this.deps.sessions().find((s) => s.tabId === tabId);
      if (
        record === undefined ||
        !allPullRequestsMerged(record.pullRequests) ||
        !(record.autoSettleOnMerge ?? this.deps.autoSettleDefault())
      ) {
        this.pendingSettle.delete(tabId);
        continue;
      }
      const live = this.deps.isLive(tabId);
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
      if (live) {
        const currentStart = this.deps.liveStartedAt?.(tabId) ?? null;
        if (currentStart !== null && armedStart !== currentStart) {
          // A resume replaced the process after the merge: never settle the successor.
          this.pendingSettle.delete(tabId);
          continue;
        }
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
        if (await this.deps.settle(tabId)) {
          settled.push(entry);
        } else if (
          !this.pendingSettle.has(tabId) &&
          this.deps.isLive(tabId) &&
          (this.deps.liveStartedAt?.(tabId) ?? null) === armedStart
        ) {
          // The kill was ignored / the process is still the same one: retry next poll,
          // unless a concurrent poll already re-armed a newer intent for this tab.
          this.pendingSettle.set(tabId, armedStart);
        }
      } catch (err) {
        console.warn(`[pull-requests] ${tabId}: merge settle failed:`, err);
      }
    }
    if (settled.length > 0) this.deps.announceSettled(settled);
  }
}
