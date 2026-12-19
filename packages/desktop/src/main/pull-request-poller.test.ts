import { describe, expect, it, vi } from "vitest";
import type {
  AutoSettledSession,
  OwnedSessionRecord,
  PullRequestLink,
  PullRequestLookup,
  RepositoryPullRequestLookup,
} from "@omp-ui/core";
import {
  PR_POLL_FOCUSED_MS,
  PR_REFRESH_COOLDOWN_MS,
  PR_REFRESH_DEBOUNCE_MS,
  PullRequestPoller,
} from "./pull-request-poller";
import { ownedSessionRecord } from "./test/fixtures";

const open: PullRequestLink = { number: 7, url: "https://github.com/o/r/pull/7", state: "open", checks: "passing" };
const merged: PullRequestLink = { ...open, state: "merged" };
const mergedAt = (ms: number, patch: Partial<PullRequestLink> = {}): PullRequestLink => ({
  ...merged,
  ...patch,
  mergedAtMs: ms,
});

function harness(opts: {
  records: OwnedSessionRecord[];
  live?: boolean;
  isLive?: (tabId: string) => boolean;
  liveStartedAt?: (tabId: string) => number | null;
  turn?: boolean;
  autoDefault?: boolean;
  currentBranch?: string;
  isFocused?: () => boolean;
  lookup?: (cwd: string, branches: readonly string[]) => Promise<PullRequestLookup>;
  now?: () => number;
}) {
  const records = opts.records;
  let answer: PullRequestLookup = { ok: true, byBranch: new Map() };
  let turn = opts.turn ?? false;
  const lookup = vi.fn(opts.lookup ?? (async () => answer));
  const settle = vi.fn(async () => true);
  // Success semantics like the manager's: a successful reclaim writes
  // `worktree: null`, so the record drops out of later polls.
  const reclaimMergedWorktree = vi.fn(async (tabId: string) => {
    const rec = records.find((r) => r.tabId === tabId);
    if (rec !== undefined) rec.worktree = null;
    return true;
  });
  const currentBranch =
    opts.currentBranch === undefined ? undefined : vi.fn(async () => currentBranchValue);
  let currentBranchValue: string | null = opts.currentBranch ?? null;
  const broadcast = vi.fn();
  const announced: AutoSettledSession[][] = [];
  const poller = new PullRequestPoller({
    sessions: () => records,
    updateSession: (tabId, patch) => Object.assign(records.find((r) => r.tabId === tabId)!, patch),
    autoSettleDefault: () => opts.autoDefault ?? true,
    isLive: opts.isLive ?? (() => opts.live ?? true),
    liveStartedAt: opts.liveStartedAt ?? (() => null),
    isTurnRunning: () => turn,
    settle,
    reclaimMergedWorktree,
    ...(currentBranch === undefined ? {} : { currentBranch }),
    broadcast,
    announceSettled: (s) => announced.push(s),
    isFocused: opts.isFocused ?? (() => true),
    lookup,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  });
  return {
    poller,
    lookup,
    settle,
    reclaimMergedWorktree,
    currentBranch,
    broadcast,
    announced,
    answer: (byBranch: Record<string, PullRequestLink[]>) => {
      answer = { ok: true, byBranch: new Map(Object.entries(byBranch)) };
    },
    fail: (reason: "unauthenticated" | "failed" = "unauthenticated") => {
      answer = { ok: false, reason, detail: "" };
    },
    setTurn: (v: boolean) => {
      turn = v;
    },
    driftBranch: (v: string | null) => {
      currentBranchValue = v;
    },
  };
}

const worktreeRecord = (patch: Partial<OwnedSessionRecord> = {}): OwnedSessionRecord =>
  ownedSessionRecord({
    tabId: "t1",
    projectCwd: "/repo",
    worktree: { path: "/wt/t1", branch: "feature", base: "main" },
    cachedTitle: "Feature",
    ...patch,
  });

describe("PullRequestPoller (issue #985)", () => {
  it("settles a live session when its open PR merges, and announces it for Undo", async () => {
    const rec = worktreeRecord();
    const h = harness({ records: [rec] });
    h.answer({ feature: [open] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([open]);
    expect(h.settle).not.toHaveBeenCalled();

    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledWith("t1");
    expect(h.announced).toEqual([[{ tabId: "t1", title: "Feature", wasLive: true, snoozed: false, snoozedUntilMs: null }]]);
  });

  it("never settles on the first sighting of an already-merged PR", async () => {
    const rec = worktreeRecord();
    const h = harness({ records: [rec] });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([merged]);
    expect(h.settle).not.toHaveBeenCalled();
  });

  it("settles a live session whose first merged sighting postdates live start", async () => {
    const rec = worktreeRecord();
    const h = harness({ records: [rec], liveStartedAt: () => 1_000_000 });
    h.answer({ feature: [mergedAt(1_001_000)] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([mergedAt(1_001_000)]);
    expect(h.settle).toHaveBeenCalledWith("t1");
    expect(h.announced).toEqual([
      [{ tabId: "t1", title: "Feature", wasLive: true, snoozed: false, snoozedUntilMs: null }],
    ]);
  });

  it("does not settle a resumed-after-merge session when mergedAt predates live start", async () => {
    const rec = worktreeRecord({ pullRequests: [mergedAt(1_000)] });
    const h = harness({ records: [rec], liveStartedAt: () => 2_000 });
    h.answer({ feature: [mergedAt(1_000)] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([mergedAt(1_000)]);
    expect(h.settle).not.toHaveBeenCalled();
  });

  it("does not arm a first sighting when mergedAt is absent (legacy link)", async () => {
    const rec = worktreeRecord();
    const h = harness({ records: [rec], liveStartedAt: () => 1_000 });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([merged]);
    expect(h.settle).not.toHaveBeenCalled();
  });

  it("drops pending settle when a resume replaces the live process", async () => {
    const rec = worktreeRecord();
    let liveStart = 1_000;
    const h = harness({ records: [rec], liveStartedAt: () => liveStart, turn: true });
    h.answer({ feature: [mergedAt(2_000)] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([mergedAt(2_000)]);
    expect(h.settle).not.toHaveBeenCalled();

    liveStart = 3_000;
    h.setTurn(false);
    await h.poller.poll();
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.announced).toEqual([]);
  });

  it("retries a settle that returned false for the same live process", async () => {
    const rec = worktreeRecord();
    const h = harness({ records: [rec], liveStartedAt: () => 1_000 });
    h.answer({ feature: [mergedAt(2_000)] });
    h.settle.mockResolvedValueOnce(false);
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledTimes(1);
    expect(h.announced).toEqual([]);

    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledTimes(2);
    expect(h.announced).toEqual([
      [{ tabId: "t1", title: "Feature", wasLive: true, snoozed: false, snoozedUntilMs: null }],
    ]);
  });

  it("waits out a running turn, then settles on a later poll", async () => {
    const rec = worktreeRecord({ pullRequests: [open] });
    const h = harness({ records: [rec], turn: true });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.settle).not.toHaveBeenCalled();
    h.setTurn(false);
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledTimes(1);
  });

  it("keeps a session the user opted out of, whatever the app default", async () => {
    const rec = worktreeRecord({ pullRequests: [open], autoSettleOnMerge: false });
    const h = harness({ records: [rec], autoDefault: true });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([merged]);
    expect(h.settle).not.toHaveBeenCalled();
  });

  it("settles an opted-in session while the app default is off", async () => {
    const rec = worktreeRecord({ pullRequests: [open], autoSettleOnMerge: true });
    const h = harness({ records: [rec], autoDefault: false });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledTimes(1);
  });

  it("waits until every linked PR merged", async () => {
    const second: PullRequestLink = { ...open, number: 8, url: "https://github.com/o/r/pull/8" };
    const rec = worktreeRecord({ pullRequests: [second, open] });
    const h = harness({ records: [rec] });
    h.answer({ feature: [second, merged] });
    await h.poller.poll();
    expect(h.settle).not.toHaveBeenCalled();
    h.answer({ feature: [{ ...second, state: "merged" }, merged] });
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledTimes(1);
  });

  it("quietly reclaims a merged worktree on an already-settled dormant session without settling or announcing Undo (#1408)", async () => {
    const sha = "a".repeat(40);
    const rec = worktreeRecord({ pullRequests: [open], settledAtMs: 1_000 });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [{ ...merged, headRefOid: sha }] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([{ ...merged, headRefOid: sha }]);
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.announced).toEqual([]);
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("t1");
  });

  it("updates persisted headRefOid and reclaims once when a pre-upgrade settled session backfills headRefOid (#1408)", async () => {
    const sha = "b".repeat(40);
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000 });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [{ ...merged, headRefOid: sha }] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([{ ...merged, headRefOid: sha }]);
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.announced).toEqual([]);
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
    // Success nulls the worktree, so unchanged links on the now-reclaimed
    // record never re-reclaim (the record dropped out of the arm).
    expect(rec.worktree).toBeNull();
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
  });

  it("retries reclaim every poll on a stuck dormant record with stable merged links (reclaim is a condition)", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000 });
    const h = harness({ records: [rec], live: false });
    // Stable answer: links unchanged, so the old sameLinks short-circuit
    // would never have reached reclaim. First attempt fails (stuck record:
    // the mock nulls worktree only on success; here it refuses).
    h.reclaimMergedWorktree.mockImplementation(async () => false);
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(2);
    // A later success memoizes itself via the worktree: null registry write.
    h.reclaimMergedWorktree.mockImplementation(async () => {
      rec.worktree = null;
      return true;
    });
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(3);
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(3);
  });

  it("reclaims an unsettled dormant record with merged links on a later poll, after the settle transition passed", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: null });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
  });

  it("skips the reclaim arm on the same poll an unsettled record's links change, then picks it up", async () => {
    const rec = worktreeRecord({ pullRequests: [open] });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    // The settle path owns the transition poll for unsettled records.
    expect(h.settle).toHaveBeenCalledTimes(1);
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
    // Still unsettled (the harness settle does not stamp), dormant: the arm
    // picks it up on the next poll.
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
  });

  it("does not reclaim when a fresh open PR arrives on the merged branch (blocks reclaim)", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000 });
    const h = harness({ records: [rec], live: false });
    h.reclaimMergedWorktree.mockImplementation(async () => true);
    h.answer({ feature: [{ ...open, number: 9, url: "https://github.com/o/r/pull/9" }] });
    await h.poller.poll();
    expect(rec.pullRequests).not.toEqual([]);
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("excludes a snoozed record from the condition-driven reclaim arm", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000, snoozed: true, snoozedUntilMs: Date.now() + 60_000 });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("excludes a live record from the condition-driven reclaim arm", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000 });
    const h = harness({ records: [rec], live: true });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("skips the reclaim arm for a record the user opted out of", async () => {
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000, autoSettleOnMerge: false });
    const h = harness({ records: [rec], live: false, autoDefault: true });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    await h.poller.poll();
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("links a drifted-branch PR through the effective-branch map and applies only matching answers", async () => {
    const rec = worktreeRecord({ pullRequests: [] });
    const h = harness({ records: [rec], currentBranch: "fix/drifted" });
    h.answer({ "fix/drifted": [open] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([open]);
    expect(h.lookup).toHaveBeenCalledWith("/repo", ["fix/drifted"]);
    // A stale result for the old minted branch must not be applied: the
    // answer carries only the drifted branch, so nothing changes.
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([open]);
    // The drifted branch merges: persists, then the settle path fires (dormant
    // unsettled) on the transition.
    h.answer({ "fix/drifted": [merged] });
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([merged]);
    expect(h.settle).toHaveBeenCalledWith("t1");
  });

  it("never applies pre-drift results when the branch drifts while gh runs (mid-poll drift guard)", async () => {
    // Poll starts on "feature" (already merged); the record drifts to
    // "fix/drifted" while gh is in flight — modeled by mutating the dep before
    // the re-read loops run.
    const rec = worktreeRecord({ pullRequests: [merged], settledAtMs: 1_000 });
    const h = harness({ records: [rec], currentBranch: "feature", live: false });
    h.reclaimMergedWorktree.mockImplementation(async () => true);
    h.answer({ feature: [merged] });
    h.driftBranch("fix/drifted");
    await h.poller.poll();
    // The re-read re-resolves the effective branch now that the answer is
    // here: "fix/drifted" is not in this poll's grouping, so the merged links
    // for "feature" are never applied and the reclaim never fires.
    expect(rec.pullRequests).toEqual([merged]);
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("skips reclaimMergedWorktree on an opted-out already-settled session (#1408)", async () => {
    const sha = "c".repeat(40);
    const rec = worktreeRecord({ pullRequests: [open], settledAtMs: 1_000, autoSettleOnMerge: false });
    const h = harness({ records: [rec], live: false, autoDefault: true });
    h.answer({ feature: [{ ...merged, headRefOid: sha }] });
    await h.poller.poll();
    expect(h.settle).not.toHaveBeenCalled();
    expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
  });

  it("settles a dormant unsettled session when its open PR merges (issue #1137)", async () => {
    const rec = worktreeRecord({ pullRequests: [open], settledAtMs: null });
    const h = harness({ records: [rec], live: false });
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.settle).toHaveBeenCalledWith("t1");
    expect(h.announced).toEqual([[{ tabId: "t1", title: "Feature", wasLive: false, snoozed: false, snoozedUntilMs: null }]]);
  });

  it("keeps the last links when the forge answers none, and backs off a failing repository", async () => {
    const rec = worktreeRecord({ pullRequests: [open] });
    const h = harness({ records: [rec] });
    h.answer({});
    await h.poller.poll();
    expect(rec.pullRequests).toEqual([open]);

    h.fail();
    await h.poller.poll();
    await h.poller.poll();
    // A logged-out gh is skipped on the next poll instead of re-running.
    expect(h.lookup).toHaveBeenCalledTimes(2);
  });

  it("retries a transient failure (a GitHub 5xx) on the next poll", async () => {
    const rec = worktreeRecord({ pullRequests: [open] });
    const h = harness({ records: [rec] });
    h.fail("failed");
    await h.poller.poll();
    h.answer({ feature: [merged] });
    await h.poller.poll();
    expect(h.lookup).toHaveBeenCalledTimes(2);
    expect(h.settle).toHaveBeenCalledTimes(1);
  });

  it("asks once per repository for every worktree branch in it", async () => {
    const a = worktreeRecord();
    const b = worktreeRecord({ tabId: "t2", worktree: { path: "/wt/t2", branch: "other", base: "main" } });
    const h = harness({ records: [a, b] });
    await h.poller.poll();
    expect(h.lookup).toHaveBeenCalledTimes(1);
    expect(h.lookup).toHaveBeenCalledWith("/repo", ["feature", "other"]);
  });

  it("onTurnEnded refreshes open -> merged, settles at debounce, and leaves the scheduled poll cadence intact", async () => {
    vi.useFakeTimers();
    const rec = worktreeRecord();
    const h = harness({ records: [rec] });
    try {
      h.answer({ feature: [open] });
      h.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(rec.pullRequests).toEqual([open]);
      expect(h.lookup).toHaveBeenCalledTimes(1);
      h.broadcast.mockClear();

      // 5s later the agent merges the PR and finishes its turn.
      await vi.advanceTimersByTimeAsync(5_000);
      h.answer({ feature: [merged] });
      h.poller.onTurnEnded("t1");

      // Still inside debounce window: nothing queried yet.
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS - 1);
      expect(h.lookup).toHaveBeenCalledTimes(1);
      expect(rec.pullRequests).toEqual([open]);

      // Debounce elapses: links update and broadcast, settle runs, and reclaim does not run.
      await vi.advanceTimersByTimeAsync(1);
      expect(h.lookup).toHaveBeenCalledTimes(2);
      expect(rec.pullRequests).toEqual([merged]);
      expect(h.broadcast).toHaveBeenCalledTimes(1);
      expect(h.settle).toHaveBeenCalledTimes(1);
      expect(h.settle).toHaveBeenCalledWith("t1");
      expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();
      expect(h.announced).toEqual([
        [{ tabId: "t1", title: "Feature", wasLive: true, snoozed: false, snoozedUntilMs: null }],
      ]);

      // Next scheduled poll still lands on the original PR_POLL_FOCUSED_MS mark and does not settle again.
      const remainingToScheduledPoll = PR_POLL_FOCUSED_MS - (5_000 + PR_REFRESH_DEBOUNCE_MS);
      await vi.advanceTimersByTimeAsync(remainingToScheduledPoll - 1);
      expect(h.settle).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.lookup).toHaveBeenCalledTimes(3);
      expect(h.settle).toHaveBeenCalledTimes(1);
      expect(h.announced).toHaveLength(1);
    } finally {
      await h.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("onTurnEnded is a no-op for chats, non-worktree sessions, unstarted/disposed pollers, and repos under backoff", async () => {
    vi.useFakeTimers();
    const chatRec = worktreeRecord({ tabId: "t-chat", chat: true });
    const plainRec = worktreeRecord({ tabId: "t-plain", worktree: null });
    const wtRec = worktreeRecord({ tabId: "t-wt", projectCwd: "/backed-off" });
    const h = harness({ records: [chatRec, plainRec, wtRec] });
    try {
      // Unstarted poller ignores onTurnEnded.
      h.poller.onTurnEnded("t-wt");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS + 100);
      expect(h.lookup).not.toHaveBeenCalled();

      // Start with a permanent failure so /backed-off enters failedUntil backoff.
      h.fail("unauthenticated");
      h.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lookup).toHaveBeenCalledTimes(1);

      h.poller.onTurnEnded("t-chat");
      h.poller.onTurnEnded("t-plain");
      h.poller.onTurnEnded("t-missing");
      h.poller.onTurnEnded("t-wt");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS + 100);
      expect(h.lookup).toHaveBeenCalledTimes(1);

      // Disposed poller also ignores onTurnEnded.
      await h.poller.dispose();
      h.poller.onTurnEnded("t-wt");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS + 100);
      expect(h.lookup).toHaveBeenCalledTimes(1);
    } finally {
      await h.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("coalesces bursts, never suppresses right after a periodic poll, and defers during cooldown instead of dropping", async () => {
    vi.useFakeTimers();
    const a = worktreeRecord({ tabId: "t1", worktree: { path: "/wt/t1", branch: "feat-a", base: "main" } });
    const b = worktreeRecord({ tabId: "t2", worktree: { path: "/wt/t2", branch: "feat-b", base: "main" } });
    const h = harness({ records: [a, b] });
    try {
      h.answer({ "feat-a": [open], "feat-b": [open] });
      h.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.lookup).toHaveBeenCalledTimes(1);

      // 2s after the periodic poll (well inside PR_REFRESH_COOLDOWN_MS), a burst of turn ends arrives.
      // Periodic polls do not stamp lastRefreshAtByRepo, so this runs after PR_REFRESH_DEBOUNCE_MS once.
      await vi.advanceTimersByTimeAsync(2_000);
      h.poller.onTurnEnded("t1");
      await vi.advanceTimersByTimeAsync(500);
      h.poller.onTurnEnded("t2");
      h.poller.onTurnEnded("t1");

      // Coalesced into the first timer (1_000ms remaining, not pushed out).
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS - 500);
      expect(h.lookup).toHaveBeenCalledTimes(2);

      // 2s after that turn-end refresh started, another turn ends with a newly merged PR.
      await vi.advanceTimersByTimeAsync(2_000);
      h.answer({ "feat-a": [merged], "feat-b": [open] });
      h.poller.onTurnEnded("t1");

      // Still inside cooldown (8s remaining): does not fire at debounce.
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS);
      expect(h.lookup).toHaveBeenCalledTimes(2);
      expect(a.pullRequests).toEqual([open]);

      // Fires once cooldown expires (not dropped), settles feat-a, and leaves feat-b open.
      await vi.advanceTimersByTimeAsync(PR_REFRESH_COOLDOWN_MS - 2_000 - PR_REFRESH_DEBOUNCE_MS);
      expect(h.lookup).toHaveBeenCalledTimes(3);
      expect(a.pullRequests).toEqual([merged]);
      expect(b.pullRequests).toEqual([open]);
      expect(h.settle).toHaveBeenCalledTimes(1);
      expect(h.settle).toHaveBeenCalledWith("t1");
      expect(h.settle).not.toHaveBeenCalledWith("t2");
    } finally {
      await h.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("serializes a trailing turn-end refresh behind an in-flight poll without dropping or overwriting", async () => {
    vi.useFakeTimers();
    const rec = worktreeRecord();
    const firstPollStarted = Promise.withResolvers<void>();
    const firstPollDeferred = Promise.withResolvers<PullRequestLookup>();
    const trailingStarted = Promise.withResolvers<void>();
    const trailingDeferred = Promise.withResolvers<PullRequestLookup>();
    let callCount = 0;
    const h = harness({
      records: [rec],
      lookup: async () => {
        callCount += 1;
        if (callCount === 1) return { ok: true, byBranch: new Map([["feature", [open]]]) };
        if (callCount === 2) {
          firstPollStarted.resolve();
          return firstPollDeferred.promise;
        }
        trailingStarted.resolve();
        return trailingDeferred.promise;
      },
    });
    try {
      h.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(rec.pullRequests).toEqual([open]);
      expect(callCount).toBe(1);

      // Start a regular poll whose lookup is in flight (will return stale `open`).
      const inFlightPoll = h.poller.poll();
      await firstPollStarted.promise;
      expect(callCount).toBe(2);

      // Turn ends mid-poll; advance debounce so the trailing refresh enqueues on repoChain.
      h.poller.onTurnEnded("t1");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS);
      // Serialized: lookup #3 has not started while #2 is still in flight.
      expect(callCount).toBe(2);

      // Resolve the older poll as `open`; trailing lookup #3 starts immediately after.
      firstPollDeferred.resolve({ ok: true, byBranch: new Map([["feature", [open]]]) });
      await inFlightPoll;
      await trailingStarted.promise;
      expect(callCount).toBe(3);
      expect(rec.pullRequests).toEqual([open]);
      expect(h.settle).not.toHaveBeenCalled();

      // Trailing refresh returns `merged`: persists, broadcasts, and settles t1.
      trailingDeferred.resolve({ ok: true, byBranch: new Map([["feature", [merged]]]) });
      await vi.advanceTimersByTimeAsync(0);
      expect(rec.pullRequests).toEqual([merged]);
      expect(h.broadcast).toHaveBeenCalledTimes(2);
      expect(h.settle).toHaveBeenCalledTimes(1);
      expect(h.settle).toHaveBeenCalledWith("t1");
    } finally {
      await h.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("preserves dormant unsettled sibling settle path when onTurnEnded persists merged links first", async () => {
    vi.useFakeTimers();
    const liveRec = worktreeRecord({ tabId: "t1", worktree: { path: "/wt/t1", branch: "feat-1", base: "main" } });
    const dormantRec = worktreeRecord({
      tabId: "t2",
      worktree: { path: "/wt/t2", branch: "feat-2", base: "main" },
      settledAtMs: null,
    });
    const h = harness({
      records: [liveRec, dormantRec],
      isLive: (tabId) => tabId === "t1",
    });
    try {
      h.answer({ "feat-1": [open], "feat-2": [open] });
      h.poller.start();
      await vi.advanceTimersByTimeAsync(0);

      // Both branches merge; t1 ends its turn. The debounced refresh persists
      // both merged links and settles both through settlePending.
      h.answer({ "feat-1": [merged], "feat-2": [merged] });
      h.poller.onTurnEnded("t1");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS);
      expect(liveRec.pullRequests).toEqual([merged]);
      expect(dormantRec.pullRequests).toEqual([merged]);
      expect(h.settle).toHaveBeenCalledTimes(2);
      expect(h.settle).toHaveBeenCalledWith("t1");
      expect(h.settle).toHaveBeenCalledWith("t2");
      expect(h.announced).toHaveLength(1);
      expect(h.announced[0]?.map((s) => s.tabId)).toEqual(["t1", "t2"]);
      expect(h.reclaimMergedWorktree).not.toHaveBeenCalled();

      // Next periodic poll: the harness settle does not stamp settledAtMs, so
      // dormant t2 is still unsettled and the reclaim arm picks up only t2.
      await h.poller.poll();
      expect(h.reclaimMergedWorktree).toHaveBeenCalledTimes(1);
      expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("t2");
      expect(h.settle).toHaveBeenCalledTimes(2);
      expect(h.announced).toHaveLength(1);
    } finally {
      await h.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("broadcasts a repository's PR link update before slow sibling repos and before worktree reclaim finishes", async () => {
    const repoAChanged = worktreeRecord({
      tabId: "tA",
      projectCwd: "/repo-a",
      worktree: { path: "/wt/a", branch: "feat-a", base: "main" },
      pullRequests: [open],
    });
    const repoAReclaim = worktreeRecord({
      tabId: "tA2",
      projectCwd: "/repo-a",
      worktree: { path: "/wt/a2", branch: "feat-a2", base: "main" },
      pullRequests: [merged],
      settledAtMs: 1_000,
    });
    const repoB = worktreeRecord({
      tabId: "tB",
      projectCwd: "/repo-b",
      worktree: { path: "/wt/b", branch: "feat-b", base: "main" },
      pullRequests: [open],
    });
    const repoBLookup = Promise.withResolvers<PullRequestLookup>();
    const reclaimEntered = Promise.withResolvers<void>();
    const reclaimDeferred = Promise.withResolvers<boolean>();
    const h = harness({
      records: [repoAChanged, repoAReclaim, repoB],
      isLive: (tabId) => tabId !== "tA2",
      lookup: async (cwd) => {
        if (cwd === "/repo-a") {
          return { ok: true, byBranch: new Map([["feat-a", [merged]], ["feat-a2", [merged]]]) };
        }
        return repoBLookup.promise;
      },
    });
    h.reclaimMergedWorktree.mockImplementation(async () => {
      reclaimEntered.resolve();
      return reclaimDeferred.promise;
    });

    let pollSettled = false;
    const pollPromise = h.poller.poll().then(() => {
      pollSettled = true;
    });
    await reclaimEntered.promise;

    expect(repoAChanged.pullRequests).toEqual([merged]);
    expect(h.broadcast).toHaveBeenCalledTimes(1);
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("tA2");
    expect(pollSettled).toBe(false);

    reclaimDeferred.resolve(true);
    repoBLookup.resolve({ ok: true, byBranch: new Map([["feat-b", [open]]]) });
    await pollPromise;
    expect(pollSettled).toBe(true);
  });

  it("dispose() cancels armed debounce timers and waits for in-flight repo refreshes to settle", async () => {
    vi.useFakeTimers();
    // (a) Armed debounce timer is cancelled by dispose().
    const rec1 = worktreeRecord({ tabId: "t1" });
    const h1 = harness({ records: [rec1] });
    try {
      h1.answer({ feature: [open] });
      h1.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(h1.lookup).toHaveBeenCalledTimes(1);

      h1.poller.onTurnEnded("t1");
      await h1.poller.dispose();
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS + 1_000);
      expect(h1.lookup).toHaveBeenCalledTimes(1);
    } finally {
      await h1.poller.dispose();
    }

    // (b) In-flight repo refresh blocks dispose() until it settles, and writes nothing after disposal.
    const rec2 = worktreeRecord({ tabId: "t2" });
    const inFlight = Promise.withResolvers<PullRequestLookup>();
    let calls = 0;
    const h2 = harness({
      records: [rec2],
      lookup: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, byBranch: new Map([["feature", [open]]]) };
        return inFlight.promise;
      },
    });
    try {
      h2.poller.start();
      await vi.advanceTimersByTimeAsync(0);
      h2.broadcast.mockClear();

      h2.poller.onTurnEnded("t2");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS);
      expect(calls).toBe(2);

      let disposed = false;
      const disposePromise = h2.poller.dispose().then(() => {
        disposed = true;
      });
      await Promise.resolve();
      expect(disposed).toBe(false);

      inFlight.resolve({ ok: true, byBranch: new Map([["feature", [merged]]]) });
      await disposePromise;
      expect(disposed).toBe(true);
      expect(rec2.pullRequests).toEqual([open]);
      expect(h2.broadcast).not.toHaveBeenCalled();
      expect(h2.settle).not.toHaveBeenCalled();
    } finally {
      await h2.poller.dispose();
      vi.useRealTimers();
    }
  });

  it("skips a nested plan-review planner sharing its builder worktree and polls/auto-settles on the builder", async () => {
    const sharedWt = { path: "/tmp/wt-linked", branch: "feat/linked-pr", base: "main" };
    const builder = worktreeRecord({
      tabId: "t-builder",
      worktree: sharedWt,
      planReview: { linkId: "link-pr-1", role: "builder", partnerTabId: "t-planner" },
    });
    const planner = worktreeRecord({
      tabId: "t-planner",
      worktree: sharedWt,
      planReview: { linkId: "link-pr-1", role: "planner", partnerTabId: "t-builder" },
    });
    const h = harness({
      records: [builder, planner],
      live: true,
    });
    // First poll sees open PR; second poll sees it merge
    h.answer({ "feat/linked-pr": [open] });
    await h.poller.poll();
    expect(builder.pullRequests).toEqual([open]);
    expect(planner.pullRequests).toEqual([]);

    h.answer({ "feat/linked-pr": [merged] });
    await h.poller.poll();

    // PR link attached to builder only; nested planner is skipped
    expect(builder.pullRequests).toEqual([merged]);
    expect(planner.pullRequests).toEqual([]);
    // Auto-settle triggers on builder (which settles the nested planner atomically)
    expect(h.settle).toHaveBeenCalledWith("t-builder");
    expect(h.settle).not.toHaveBeenCalledWith("t-planner");
  });

  it("polls checkout sessions with linked PRs by number, auto-settles on merge, and never reclaims a worktree", async () => {
    const checkout = ownedSessionRecord({
      tabId: "t-checkout",
      projectCwd: "/repo",
      worktree: null,
      pullRequests: [{ number: 42, url: "https://github.com/o/r/pull/42", state: "open", checks: null }],
    });
    const emptyCheckout = ownedSessionRecord({
      tabId: "t-empty",
      projectCwd: "/other-repo",
      worktree: null,
      pullRequests: [],
    });
    let byNumber = new Map<number, PullRequestLink>([
      [42, { number: 42, url: "https://github.com/o/r/pull/42", state: "open", checks: "passing" }],
    ]);
    const lookupRepo = vi.fn(
      async (
        _cwd: string,
        _req: { branches: readonly string[]; numbers: readonly number[] },
      ): Promise<RepositoryPullRequestLookup> => ({ ok: true, byBranch: new Map(), byNumber }),
    );
    const settle = vi.fn(async () => true);
    const reclaimMergedWorktree = vi.fn(async () => true);
    const broadcast = vi.fn();
    const announced: AutoSettledSession[][] = [];
    const poller = new PullRequestPoller({
      sessions: () => [checkout, emptyCheckout],
      updateSession: (tabId, patch) => {
        const rec = [checkout, emptyCheckout].find((r) => r.tabId === tabId)!;
        Object.assign(rec, patch);
      },
      autoSettleDefault: () => true,
      isLive: () => true,
      liveStartedAt: () => 1_000,
      isTurnRunning: () => false,
      settle,
      reclaimMergedWorktree,
      broadcast,
      announceSettled: (s) => announced.push(s),
      isFocused: () => true,
      lookupRepo,
    });

    // First poll updates checks for checkout session and skips emptyCheckout's repo.
    await poller.poll();
    expect(lookupRepo).toHaveBeenCalledTimes(1);
    expect(lookupRepo).toHaveBeenCalledWith("/repo", { branches: [], numbers: [42] });
    expect(checkout.pullRequests[0]?.checks).toBe("passing");
    expect(settle).not.toHaveBeenCalled();

    // Second poll observes open -> merged and auto-settles without calling reclaimMergedWorktree.
    byNumber = new Map([
      [42, { number: 42, url: "https://github.com/o/r/pull/42", state: "merged", checks: "passing", mergedAtMs: 2_000 }],
    ]);
    await poller.poll();
    expect(checkout.pullRequests[0]?.state).toBe("merged");
    expect(settle).toHaveBeenCalledWith("t-checkout");
    expect(reclaimMergedWorktree).not.toHaveBeenCalled();
    expect(announced).toHaveLength(1);
  });

  it("preserves existing checkout PR links (keep-last rule) when byNumber omits a PR and refreshes on onTurnEnded", async () => {
    vi.useFakeTimers();
    const initial: PullRequestLink = {
      number: 55,
      url: "https://github.com/o/r/pull/55",
      state: "open",
      checks: "pending",
    };
    const checkout = ownedSessionRecord({
      tabId: "t-checkout",
      projectCwd: "/repo",
      worktree: null,
      pullRequests: [initial],
    });
    const lookupRepo = vi.fn(
      async (): Promise<RepositoryPullRequestLookup> => ({ ok: true, byBranch: new Map(), byNumber: new Map() }),
    );
    const broadcast = vi.fn();
    const poller = new PullRequestPoller({
      sessions: () => [checkout],
      updateSession: (tabId, patch) => Object.assign(checkout, patch),
      autoSettleDefault: () => true,
      isLive: () => true,
      isTurnRunning: () => false,
      settle: vi.fn(async () => true),
      broadcast,
      announceSettled: vi.fn(),
      isFocused: () => true,
      lookupRepo,
    });
    try {
      poller.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(lookupRepo).toHaveBeenCalledTimes(1);
      expect(checkout.pullRequests).toEqual([initial]);
      expect(broadcast).not.toHaveBeenCalled();

      poller.onTurnEnded("t-checkout");
      await vi.advanceTimersByTimeAsync(PR_REFRESH_DEBOUNCE_MS);
      expect(lookupRepo).toHaveBeenCalledTimes(2);
      expect(checkout.pullRequests).toEqual([initial]);
    } finally {
      await poller.dispose();
      vi.useRealTimers();
    }
  });
});
