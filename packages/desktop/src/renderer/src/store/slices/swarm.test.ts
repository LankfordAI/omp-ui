import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SwarmActivityEntry,
  SwarmPost,
  SwarmStartOptions,
  SwarmSummary,
} from "@omp-ui/core/types";
import { rpcTabState } from "../../test/fixtures";
import { h } from "../../test/store-harness";
import { peekTabRuntime } from "./shared";

function makeActivity(seq: number): SwarmActivityEntry {
  return {
    seq,
    memberId: "m-1",
    atMs: 1_000 + seq * 100,
    state: "active",
    awaitingHuman: false,
    label: `Step ${seq}`,
  };
}

function makePost(seq: number): SwarmPost {
  return {
    seq,
    postId: `p-${seq}`,
    fromMemberId: "m-1",
    fromHandle: "worker",
    to: ["coordinator"],
    resolvedMemberIds: ["m-coord"],
    kind: "message",
    body: `Post #${seq}`,
    createdAtMs: 1_000 + seq * 100,
  };
}

describe("swarm slice activity backfill and post hole fill", () => {
  beforeEach(() => {
    h.useStore.setState({
      swarmsById: {},
      state: {
        ...h.backendState,
        projects: [
          {
            project: {
              path: "/repo",
              name: "Repo",
              addedAt: "2026-12-01T00:00:00Z",
              lastModel: null,
              lastThinkingLevel: null,
              lastAdvisor: null,
              lastAdvisorModel: null,
              defaultModel: null,
              defaultAdvisorModel: null,
              browserClock: false,
              councilRoster: null,
              knowledgeHome: null,
              repositoryKey: null,
              icon: null,
            },
            sessions: [
              {
                tabId: "tab-coord",
                sessionId: "s-coord",
                lineageDir: "lin",
                projectCwd: "/repo",
                launchedAt: "2026-12-01T00:00:00Z",
                mode: "rpc-ui",
                worktree: null,
                planImplementationSource: null,
                experiment: null,
                fleet: null,
                agentMode: "build",
                compactionMethod: null,
                approvalMode: null,
                serviceTier: null,
                model: null,
                thinkingLevel: null,
                advisor: false,
                advisorModel: null,
                subagentModels: null,
                proposedPlans: [],
                autoTitled: false,
                snoozed: false,
                snoozedUntilMs: null,
                reminderAtMs: null,
                pinnedAtMs: null,
                settledAtMs: null,
                heldPrompt: null,
                scheduledPrompt: null,
                routine: null,
                swarm: {
                  swarmId: "sw-1",
                  role: "coordinator",
                  handle: "coordinator",
                  group: null,
                  coordinatorTabId: "tab-coord",
                },
                pullRequests: [],
                autoSettleOnMerge: null,
                capabilityOverrides: null,
                private: false,
                chat: false,
                askSource: null,
                cachedTitle: "Coord",
                cachedModified: null,
                title: "Coord",
                status: "complete",
                live: "live",
                pendingPlan: null,
                planSettle: null,
                streamStalled: false,
              },
            ],
          },
        ],
      },
    });
  });

  it("backfills entries 1..500 when an activity event with seq 501 arrives before first load", async () => {
    const allEntries = Array.from({ length: 501 }, (_, idx) => makeActivity(idx + 1));
    h.mockBackend.listSwarmActivity.mockImplementation(
      async (_tabId: string, _swarmId: string, afterSeq: number, limit: number) =>
        allEntries.filter((e) => e.seq > afterSeq).slice(0, limit),
    );

    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 3,
      kind: "activity",
      activity: allEntries[500]!,
    });

    await vi.waitFor(() => {
      const cache = h.useStore.getState().swarmsById["sw-1"];
      expect(cache?.activityLoadedSeq).toBe(501);
    });

    const cache = h.useStore.getState().swarmsById["sw-1"]!;
    expect(cache.activity).toHaveLength(501);
    expect(cache.activity[0]!.seq).toBe(1);
    expect(cache.activity[500]!.seq).toBe(501);
    expect(h.mockBackend.listSwarmActivity).toHaveBeenCalledWith("tab-coord", "sw-1", 0, 500);
  });

  it("fillSwarmPosts fills a hole in the middle of cached posts and stops after one failed page", async () => {
    h.useStore.setState({
      swarmsById: {
        "sw-1": {
          detail: null,
          posts: [makePost(1), makePost(2), makePost(5), makePost(6)],
          hasMore: false,
          headSeq: 6,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 6,
        },
      },
    });

    h.mockBackend.listSwarmPosts.mockResolvedValueOnce({
      posts: [makePost(3), makePost(4)],
      hasMore: true,
      headSeq: 6,
    });

    await h.useStore.getState().fillSwarmPosts("tab-coord", "sw-1");
    const filled = h.useStore.getState().swarmsById["sw-1"]!;
    expect(filled.posts.map((p) => p.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(h.mockBackend.listSwarmPosts).toHaveBeenCalledWith("tab-coord", -5, 100);

    h.mockBackend.listSwarmPosts.mockClear();
    h.useStore.setState({
      swarmsById: {
        "sw-1": {
          detail: null,
          posts: [makePost(5)],
          hasMore: true,
          headSeq: 5,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 5,
        },
      },
    });
    h.mockBackend.listSwarmPosts.mockRejectedValueOnce(new Error("RPC offline"));

    await h.useStore.getState().fillSwarmPosts("tab-coord", "sw-1");
    expect(h.mockBackend.listSwarmPosts).toHaveBeenCalledTimes(1);
    expect(h.useStore.getState().swarmsById["sw-1"]?.error).toBe("RPC offline");
  });
});

const summaryStub: SwarmSummary = {
  swarmId: "sw-title",
  title: "Swarm",
  projectCwd: "/p",
  coordinatorTabId: h.TAB,
  status: "active",
  revision: 1,
  postCount: 1,
  activeCount: 0,
  waitingCount: 0,
  pausedCount: 0,
  retiredCount: 0,
  pendingApprovalTabIds: [],
  totalSpendUsd: 0,
  spendCapUsd: null,
  createdAtMs: 1_000,
  closedAtMs: null,
};

const startSwarmMock = vi.fn<
  (tabId: string, task: string, opts?: SwarmStartOptions) => Promise<SwarmSummary>
>(async () => summaryStub);

describe("startSwarm auto-title arming", () => {
  beforeEach(() => {
    h.backendState = h.stateWithRecord("sess-1");
    h.useStore.setState({
      state: h.backendState,
      rpc: { [h.TAB]: rpcTabState({ status: "running" }) },
    });
    startSwarmMock.mockReset();
    startSwarmMock.mockResolvedValue(summaryStub);
    Object.assign(h.mockBackend, { startSwarm: startSwarmMock });
  });

  const renames = (): Array<{ cmd: Record<string, unknown> }> =>
    h.sent.filter(
      (s) =>
        s.cmd.type === "set_session_name" ||
        (s.cmd.type === "prompt" && String(s.cmd.message).startsWith("/rename")),
    );

  it("arms the title before backend.startSwarm resolves and fires at the kickoff user message", async () => {
    const gate = h.deferred<SwarmSummary>();
    startSwarmMock.mockImplementation(() => gate.promise);

    const started = h.useStore.getState().startSwarm(h.TAB, "Fix flaky swarm bootstrap tests");

    // The arm lands synchronously, before the dispatch resolves: the swarm
    // kickoff's user `message_start` must find the latch armed.
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe(
      "Fix flaky swarm bootstrap tests",
    );
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);

    h.useStore.getState().handleRpcFrame(h.TAB, {
      type: "message_start",
      message: { role: "user" },
    });
    await h.flushMicrotasks();
    expect(h.mockBackend.claimFirstTitle).toHaveBeenCalledWith(h.TAB);
    expect(h.mockBackend.setSessionAutoTitled).toHaveBeenCalledWith(h.TAB, true);
    expect(renames()).toHaveLength(1);

    gate.resolve(summaryStub);
    await expect(started).resolves.toBe(summaryStub);
  });

  it("defers a low-signal task to a later prompt instead of arming", async () => {
    const summary = await h.useStore.getState().startSwarm(h.TAB, "test");
    expect(summary).toBe(summaryStub);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toEqual({ words: 0 });
    expect(renames()).toHaveLength(0);
  });

  it("prefers opts.title over the task as the seed", async () => {
    await h.useStore.getState().startSwarm(h.TAB, "test", { title: "Refactor billing module" });
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe("Refactor billing module");
  });

  it("rolls the armed title back when backend.startSwarm rejects", async () => {
    startSwarmMock.mockRejectedValue(new Error("swarm spawn failed"));
    const summary = await h.useStore.getState().startSwarm(h.TAB, "Fix flaky swarm bootstrap tests");
    expect(summary).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(h.useStore.getState().rpc[h.TAB]!.hasRenamed).toBe(false);
    expect(h.errorMessages().some((m) => m.includes("swarm spawn failed"))).toBe(true);
    // A later prompt still gets the shot.
    h.useStore.getState().setInitialPrompt(h.TAB, "Follow-up work");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe("Follow-up work");
  });

  it("rolls the zero-word deferral back when backend.startSwarm rejects on a low-signal task", async () => {
    startSwarmMock.mockRejectedValue(new Error("swarm spawn failed"));
    const summary = await h.useStore.getState().startSwarm(h.TAB, "test");
    expect(summary).toBeNull();
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toBeUndefined();
  });

  it("leaves an existing deferral's word count alone on rollback", async () => {
    // A mid-context deferral belongs to a previous turn: rejecting swarm must
    // not retire the accumulated words.
    h.useStore.getState().setInitialPrompt(h.TAB, "hi");
    peekTabRuntime(h.TAB)!.deferredTitle = { words: 42 };
    startSwarmMock.mockRejectedValue(new Error("swarm spawn failed"));
    await h.useStore.getState().startSwarm(h.TAB, "test");
    expect(peekTabRuntime(h.TAB)!.deferredTitle).toEqual({ words: 42 });
  });

  it("does not arm when the session record is already titled", async () => {
    const titled = structuredClone(h.backendState);
    titled.projects[0]!.sessions[0]!.title = "Billing refactor";
    h.useStore.setState({ state: titled });
    const summary = await h.useStore.getState().startSwarm(
      h.TAB,
      "Add invoice export to the billing module",
    );
    expect(summary).toBe(summaryStub);
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBeNull();
    expect(renames()).toHaveLength(0);
  });

  it("keeps a pre-existing arm untouched when backend.startSwarm rejects", async () => {
    h.useStore.getState().setInitialPrompt(h.TAB, "Original worktree task");
    startSwarmMock.mockRejectedValue(new Error("swarm spawn failed"));
    // Same seed would trip the equality guard on purpose only if the arm came
    // from this call; a foreign seed proves the rollback never clears it.
    await h.useStore.getState().startSwarm(h.TAB, "Different swarm task");
    expect(h.useStore.getState().rpc[h.TAB]!.initialPrompt).toBe("Original worktree task");
  });
});
