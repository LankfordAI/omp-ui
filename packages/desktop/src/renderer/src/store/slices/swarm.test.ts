import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SwarmActivityEntry,
  SwarmPost,
  SwarmStartOptions,
  SwarmSummary,
} from "@omp-ui/core/types";
import { remoteInstance, rpcTabState } from "../../test/fixtures";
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
  unlandedWorktreeCount: 0,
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

// ADR-0103 swarm attention: frame-reduction suppresses routine reply marks for
// swarm sessions; the swarm slice's transition edges (completed close, swarm
// pause, coordinator quota-pause) carry the coordinator's only marks, and a
// stopped/deleted close clears instead. Node env: no DOM ⇒ every tab reads
// out-of-view in unreadRaisePredicate.
describe("swarm attention marks (ADR-0103)", () => {
  const makeSummary = (status: "active" | "paused" | "closed"): SwarmSummary => ({
    swarmId: "sw-1",
    title: "Attention swarm",
    projectCwd: "/repo",
    coordinatorTabId: "tab-coord",
    status,
    revision: 1,
    postCount: 0,
    activeCount: 1,
    waitingCount: 0,
    pausedCount: 0,
    retiredCount: 0,
    pendingApprovalTabIds: [],
    unlandedWorktreeCount: 0,
    totalSpendUsd: 0,
    spendCapUsd: null,
    createdAtMs: 0,
    closedAtMs: status === "closed" ? 5_000 : null,
  });

  const metaMember = (patch: Partial<{
    handle: string;
    role: "coordinator" | "worker";
    tabId: string;
    state: "booting" | "active" | "waiting" | "paused" | "retired";
    pauseReason: string | null;
  }> = {}) => ({
    memberId: patch.role === "coordinator" ? "m-coord" : "m-1",
    handle: patch.handle ?? "coordinator",
    group: null,
    role: patch.role ?? "coordinator",
    tabId: patch.tabId ?? "tab-coord",
    sessionId: null,
    workspace: "shared" as const,
    worktreeBranch: null,
    worktreePath: null,
    model: null,
    thinkingLevel: null,
    state: patch.state ?? "active",
    pauseReason: patch.pauseReason ?? null,
    resetsAtMs: null,
    briefPostSeq: null,
    lastReadSeq: 0,
    deliveredSeq: 0,
    lastPostSeq: 0,
    wakeCount: 0,
    lastActivityMs: 0,
    retiredAtMs: null,
  });

  const makeMeta = (
    patch: Partial<{
      status: "active" | "paused" | "closed";
      closeReason: "completed" | "stopped" | "deleted";
      pauseReason: string | null;
      coordState: "booting" | "active" | "waiting" | "paused" | "retired";
      coordPauseReason: string | null;
    }> = {},
  ) => ({
    schemaVersion: 1 as const,
    swarmId: "sw-1",
    title: "Attention swarm",
    projectCwd: "/repo",
    coordinatorTabId: "tab-coord",
    status: patch.status ?? "active",
    pauseReason: patch.pauseReason ?? null,
    revision: 1,
    postCount: 0,
    totalWakes: 0,
    totalSpendUsd: 0,
    spendCapUsd: null,
    approvalMode: null,
    lastQuiescencePostSeq: 0,
    members: [
      metaMember({ state: patch.coordState ?? "active", pauseReason: patch.coordPauseReason ?? null }),
      metaMember({ handle: "parser", role: "worker", tabId: "tab-worker" }),
    ],
    deliveredWakeIds: [],
    createdAtMs: 0,
    closedAtMs: patch.status === "closed" ? 5_000 : null,
    ...(patch.closeReason !== undefined ? { closeReason: patch.closeReason } : {}),
  });

  const seedDetail = (detailPatch: Parameters<typeof makeMeta>[0] = {}) => {
    h.useStore.setState({
      swarmsById: {
        "sw-1": {
          detail: { meta: makeMeta(detailPatch), summary: makeSummary((detailPatch.status ?? "active")) },
          posts: [],
          hasMore: false,
          headSeq: 0,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 5,
        },
      },
    });
  };

  beforeEach(() => {
    h.useStore.setState({ unread: {}, activeTabId: "tab-other", rpc: { "tab-coord": rpcTabState() } });
  });

  it("marks the coordinator on a completed close, snippet from the post body", () => {
    seedDetail();
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "post",
      post: {
        seq: 1,
        postId: "p-close",
        fromMemberId: "m-coord",
        fromHandle: "coordinator",
        to: ["all"],
        resolvedMemberIds: ["m-coord", "m-1"],
        kind: "message",
        body: "All work landed.\nDetails elided.",
        createdAtMs: 5_000,
      },
      detail: { meta: makeMeta({ status: "closed", closeReason: "completed" }), summary: makeSummary("closed") },
    });
    expect(h.useStore.getState().unread["tab-coord"]).toEqual({
      atMs: expect.any(Number),
      snippet: "All work landed.",
    });

    // Fallback when the closing event carries no post body.
    h.useStore.setState({ unread: {} });
    seedDetail();
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 7,
      kind: "meta",
      detail: { meta: makeMeta({ status: "closed", closeReason: "completed" }), summary: makeSummary("closed") },
    });
    expect(h.useStore.getState().unread["tab-coord"]?.snippet).toBe("Swarm completed.");
  });

  it("clears the coordinator mark when a paused swarm resumes to active", () => {
    h.useStore.getState().markUnread("tab-coord", "Swarm paused");
    seedDetail({ status: "paused", pauseReason: "Spend cap reached" });
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "meta",
      detail: { meta: makeMeta({ status: "active" }), summary: makeSummary("active") },
    });
    expect(h.useStore.getState().unread["tab-coord"]).toBeUndefined();
  });

  it("marks the coordinator on a swarm pause edge and a coordinator quota-pause", () => {
    seedDetail();
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "meta",
      detail: { meta: makeMeta({ status: "paused", pauseReason: "Spend cap reached" }), summary: makeSummary("paused") },
    });
    expect(h.useStore.getState().unread["tab-coord"]?.snippet).toBe("Spend cap reached");

    h.useStore.setState({ unread: {} });
    seedDetail();
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "meta",
      detail: {
        meta: makeMeta({ status: "active", coordState: "paused", coordPauseReason: "Daily limit" }),
        summary: makeSummary("active"),
      },
    });
    expect(h.useStore.getState().unread["tab-coord"]?.snippet).toBe("Daily limit");
  });

  it("clears the coordinator mark on a stopped close and raises nothing after the swarm was already closed", () => {
    h.useStore.getState().markUnread("tab-coord", "unseen reply");
    seedDetail();
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "meta",
      detail: { meta: makeMeta({ status: "closed", closeReason: "stopped" }), summary: makeSummary("closed") },
    });
    expect(h.useStore.getState().unread["tab-coord"]).toBeUndefined();

    // Already-closed swarm: a re-delivered event raises no mark.
    seedDetail({ status: "closed", closeReason: "completed" });
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 7,
      kind: "meta",
      detail: { meta: makeMeta({ status: "closed", closeReason: "completed" }), summary: makeSummary("closed") },
    });
    expect(h.useStore.getState().unread["tab-coord"]).toBeUndefined();
  });

  it("clears the stale completion mark when a closed swarm reopens, and keeps closed -> closed a no-op", () => {
    seedDetail({ status: "closed", closeReason: "completed" });
    h.useStore.getState().markUnread("tab-coord", "Swarm completed.");
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 6,
      kind: "meta",
      detail: { meta: makeMeta({ status: "active" }), summary: makeSummary("active") },
    });
    expect(h.useStore.getState().unread["tab-coord"]).toBeUndefined();

    seedDetail({ status: "closed", closeReason: "completed" });
    h.useStore.getState().markUnread("tab-coord", "unseen reply");
    h.useStore.getState().applySwarmEvent({
      tabId: "tab-coord",
      swarmId: "sw-1",
      revision: 7,
      kind: "meta",
      detail: { meta: makeMeta({ status: "closed", closeReason: "completed" }), summary: makeSummary("closed") },
    });
    expect(h.useStore.getState().unread["tab-coord"]?.snippet).toBe("unseen reply");
  });

  it("frame-reduction skips routine message_end marks during an active or paused swarm and resumes once closed", () => {
    const base = h.stateWithRecord(null);
    const coord = {
      ...base.projects[0]!.sessions[0]!,
      tabId: "tab-coord",
      swarm: {
        swarmId: "sw-1",
        role: "coordinator" as const,
        handle: "coordinator",
        group: null,
        coordinatorTabId: "tab-coord",
      },
    };
    const withSwarmStatus = (status: "active" | "paused" | "closed"): void => {
      h.useStore.setState({
        state: {
          ...base,
          projects: [{ ...base.projects[0]!, sessions: [coord] }],
          swarms: [makeSummary(status)],
        },
      });
    };
    const endMessage = (): void =>
      h.useStore.getState().handleRpcFrame("tab-coord", {
        type: "message_end",
        message: { role: "assistant", content: "intermediate reply" },
      });

    for (const status of ["active", "paused"] as const) {
      h.useStore.setState({ unread: {} });
      withSwarmStatus(status);
      endMessage();
      expect(h.useStore.getState().unread["tab-coord"]).toBeUndefined();
    }

    h.useStore.setState({ unread: {} });
    withSwarmStatus("closed");
    endMessage();
    expect(h.useStore.getState().unread["tab-coord"]?.snippet).toBe("intermediate reply");
  });
});

describe("swarm graduation store & remote sync", () => {

  it("records loadSwarm errors for remote tabs via findRecord and handles null getSwarm", async () => {
    const base = h.stateWithRecord(null);
    const remoteSession = {
      ...base.projects[0]!.sessions[0]!,
      tabId: "remote-tab-1",
      swarm: {
        swarmId: "sw-remote",
        role: "coordinator" as const,
        handle: "coordinator",
        group: null,
        coordinatorTabId: "remote-tab-1",
      },
    };
    h.useStore.setState({
      state: {
        ...base,
        remoteInstances: [
          remoteInstance({
            id: "inst-1",
            status: "joined",
            projects: [{ ...base.projects[0]!, sessions: [remoteSession] }],
            swarmEnabled: true,
            swarms: [],
          }),
        ],
      },
    });

    h.mockBackend.getSwarm.mockRejectedValueOnce(new Error("remote offline"));
    await h.useStore.getState().loadSwarm("remote-tab-1");
    expect(h.useStore.getState().swarmsById["sw-remote"]?.loading).toBe(false);
    expect(h.useStore.getState().swarmsById["sw-remote"]?.error).toBe("remote offline");

    h.mockBackend.getSwarm.mockResolvedValueOnce(null);
    await h.useStore.getState().loadSwarm("remote-tab-1");
    expect(h.useStore.getState().swarmsById["sw-remote"]?.loading).toBe(false);
    expect(h.useStore.getState().swarmsById["sw-remote"]?.error).toBe("Swarm details are unavailable.");
  });

  it("delegates pauseSwarm, abortSwarmMember, and unpauseSwarmMember to backend", async () => {
    await h.useStore.getState().pauseSwarm("tab-coord");
    expect(h.mockBackend.pauseSwarm).toHaveBeenCalledWith("tab-coord");
    await h.useStore.getState().abortSwarmMember("tab-coord", "m-1");
    expect(h.mockBackend.abortSwarmMember).toHaveBeenCalledWith("tab-coord", "m-1");
    await h.useStore.getState().unpauseSwarmMember("tab-coord", "m-1");
    expect(h.mockBackend.unpauseSwarmMember).toHaveBeenCalledWith("tab-coord", "m-1");
  });

  it("subscribes to onRemoteSwarmEvent, reloads on remote rejoin, and prunes stale swarmsById", async () => {
    await h.useStore.getState().init();
    expect(h.mockBackend.onRemoteSwarmEvent).toHaveBeenCalledTimes(1);

    const onStateChanged = h.mockBackend.onStateChanged.mock.calls[0]![0];
    const base = h.stateWithRecord(null);
    const remoteSession = {
      ...base.projects[0]!.sessions[0]!,
      tabId: "remote-tab-2",
      swarm: {
        swarmId: "sw-rejoin",
        role: "coordinator" as const,
        handle: "coordinator",
        group: null,
        coordinatorTabId: "remote-tab-2",
      },
    };
    h.useStore.setState({
      tabs: [
        {
          tabId: "remote-tab-2",
          projectCwd: base.projects[0]!.project.path,
          instanceId: "inst-2",
          mode: "rpc-ui",
          hidden: false,
        },
      ],
      swarmsById: {
        "sw-stale": {
          detail: null,
          posts: [],
          hasMore: false,
          headSeq: 0,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 0,
        },
      },
      state: {
        ...base,
        remoteInstances: [
          remoteInstance({
            id: "inst-2",
            status: "connecting",
            projects: [{ ...base.projects[0]!, sessions: [remoteSession] }],
            swarmEnabled: true,
            swarms: [],
          }),
        ],
      },
    });

    h.mockBackend.getSwarm.mockClear();
    onStateChanged({
      ...base,
      remoteInstances: [
        remoteInstance({
          id: "inst-2",
          status: "joined",
          projects: [{ ...base.projects[0]!, sessions: [remoteSession] }],
          swarmEnabled: true,
          swarms: [],
        }),
      ],
    });
    expect(h.mockBackend.getSwarm).toHaveBeenCalledWith("remote-tab-2");
    expect(h.useStore.getState().swarmsById["sw-stale"]).toBeUndefined();
  });
});
