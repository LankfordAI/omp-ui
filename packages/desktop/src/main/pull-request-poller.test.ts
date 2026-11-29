import { describe, expect, it, vi } from "vitest";
import type { AutoSettledSession, OwnedSessionRecord, PullRequestLink, PullRequestLookup } from "@omp-ui/core";
import { PullRequestPoller } from "./pull-request-poller";
import { ownedSessionRecord } from "./test/fixtures";

const open: PullRequestLink = { number: 7, url: "https://github.com/o/r/pull/7", state: "open", checks: "passing" };
const merged: PullRequestLink = { ...open, state: "merged" };

function harness(opts: { records: OwnedSessionRecord[]; live?: boolean; turn?: boolean; autoDefault?: boolean; currentBranch?: string }) {
  const records = opts.records;
  let answer: PullRequestLookup = { ok: true, byBranch: new Map() };
  let turn = opts.turn ?? false;
  const lookup = vi.fn(async () => answer);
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
  const announced: AutoSettledSession[][] = [];
  const poller = new PullRequestPoller({
    sessions: () => records,
    updateSession: (tabId, patch) => Object.assign(records.find((r) => r.tabId === tabId)!, patch),
    autoSettleDefault: () => opts.autoDefault ?? true,
    isLive: () => opts.live ?? true,
    isTurnRunning: () => turn,
    settle,
    reclaimMergedWorktree,
    ...(currentBranch === undefined ? {} : { currentBranch }),
    broadcast: vi.fn(),
    announceSettled: (s) => announced.push(s),
    isFocused: () => true,
    lookup,
  });
  return {
    poller,
    lookup,
    settle,
    reclaimMergedWorktree,
    currentBranch,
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
});
