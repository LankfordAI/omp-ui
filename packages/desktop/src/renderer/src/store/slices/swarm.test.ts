import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SwarmActivityEntry, SwarmPost } from "@omp-ui/core/types";
import { h } from "../../test/store-harness";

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
