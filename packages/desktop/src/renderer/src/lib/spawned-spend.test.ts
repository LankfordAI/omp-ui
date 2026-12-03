// @vitest-environment node
import { describe, expect, it } from "vitest";
import { emptySpendTotals, type SpendTotals } from "@omp-ui/core/session-spend";
import type { ProjectGroup, SessionSummary } from "@omp-ui/core/types";
import {
  aggregateSpawnedSpend,
  resolveSpawnedChildren,
  spawnedSpendFingerprint,
  spawnedSpendForTab,
  type SpawnedChildKind,
  type SpawnedChildLink,
} from "./spawned-spend";
import { backendState, remoteInstance, rpcTabState } from "../test/fixtures";

function makeTotals(
  cost: number,
  totalTokens: number,
  premiumRequests = 0,
  aiuNano = 0,
  aiuUnknownCalls = 0,
): SpendTotals {
  return {
    ...emptySpendTotals(),
    cost,
    input: Math.floor(totalTokens * 0.7),
    output: Math.ceil(totalTokens * 0.3),
    totalTokens,
    premiumRequests,
    aiuNano,
    aiuUnknownCalls,
    requests: cost > 0 ? 1 : 0,
  };
}

function makeSession(tabId: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    tabId,
    sessionId: `session-${tabId}`,
    lineageDir: `lineage-${tabId}`,
    projectCwd: "/p",
    launchedAt: "2026-11-22T10:00:00.000Z",
    mode: "rpc-ui",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    swarm: null,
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
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: tabId,
    cachedModified: "2026-11-22T10:00:00.000Z",
    title: tabId,
    status: "complete",
    live: "dormant",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
    ...overrides,
  };
}

function makeLink(
  tabId: string,
  overrides: Partial<SessionSummary> = {},
  reachable = true,
  kind: SpawnedChildKind = "dispatched",
): SpawnedChildLink {
  return {
    kind,
    reachable,
    session: makeSession(tabId, overrides),
  };
}

function dispatchedBy(sourceTabId: string, dispatchId = `disp-${sourceTabId}`) {
  return {
    dispatchId,
    batchId: "batch-1",
    dispatchedAt: "2026-11-22T10:00:00.000Z",
    requestedBy: { kind: "agent" as const, instanceId: "inst-1", label: "host", sourceTabId },
  };
}

function swarmMemberOf(
  coordinatorTabId: string,
  role: "coordinator" | "worker" | "verifier" = "worker",
  swarmId = "sw-1",
) {
  return {
    swarmId,
    role,
    handle: role === "coordinator" ? "coordinator" : `${role}-1`,
    group: null,
    coordinatorTabId,
  };
}

function projectGroup(sessions: SessionSummary[], path = "/p"): ProjectGroup {
  return {
    project: {
      path,
      name: "p",
      addedAt: "2026-11-22T10:00:00.000Z",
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
    sessions,
  };
}

describe("aggregateSpawnedSpend", () => {
  it("returns null when there are no spawned children", () => {
    expect(aggregateSpawnedSpend([], {})).toBeNull();
  });

  it("prefers live renderer sessionSpend when available, else uses SessionSummary.spend", () => {
    const childLiveOpen = makeLink("c-live", { live: "live", spend: makeTotals(0.1, 100, 1) });
    const childUnopened = makeLink("c-unopened", { live: "live", spend: makeTotals(0.3, 300, 2) });
    const childDormant = makeLink("c-dormant", { live: "dormant", spend: makeTotals(0.25, 250, 0) });

    const result = aggregateSpawnedSpend([childLiveOpen, childUnopened, childDormant], {
      "c-live": rpcTabState({
        sessionSpend: {
          version: 1,
          processKey: "p",
          revision: 3,
          available: true,
          unavailable: null,
          sessionFile: "/s/c-live.jsonl",
          main: makeTotals(0.15, 150, 1),
          subagents: makeTotals(0.05, 50, 0),
          total: makeTotals(0.2, 200, 1),
          transcripts: 1,
          cacheWarm: emptySpendTotals(),
        },
      }),
    });

    expect(result).not.toBeNull();
    expect(result!.count).toBe(3);
    expect(result!.reported).toBe(3);
    expect(result!.missing).toBe(0);
    expect(result!.totals.cost).toBeCloseTo(0.75, 6);
    expect(result!.totals.totalTokens).toBe(750);
    expect(result!.totals.premiumRequests).toBe(3);
    expect(result!.dispatched).toEqual({
      count: 3,
      reported: 3,
      missing: 0,
      totals: result!.totals,
    });
    expect(result!.swarm).toBeNull();
  });

  it("treats newly spawned unmaterialized children as known $0, not missing", () => {
    const brandNewDispatched = makeLink("c-new", { live: "live", sessionId: null, spend: null }, true, "dispatched");
    const brandNewSwarm = makeLink("w-new", { live: "live", sessionId: null, spend: null }, true, "swarm");
    const result = aggregateSpawnedSpend([brandNewDispatched, brandNewSwarm], {});
    expect(result).toEqual({
      count: 2,
      reported: 2,
      missing: 0,
      totals: emptySpendTotals(),
      dispatched: { count: 1, reported: 1, missing: 0, totals: emptySpendTotals() },
      swarm: { count: 1, reported: 1, missing: 0, totals: emptySpendTotals() },
    });
  });

  it("marks older remote host (undefined spend), unreachable remote, missing, and unreadable persisted children as missing", () => {
    const reported = makeLink("c-ok", { live: "dormant", spend: makeTotals(0.5, 500, 1) }, true, "swarm");
    const olderRemote = makeLink("c-older", { live: "live", spend: undefined }, true, "swarm");
    const disconnected = makeLink("c-offline", { live: "live", spend: makeTotals(0.9, 900, 0) }, false, "swarm");
    const missingFile = makeLink("c-missing", { live: "missing", spend: null }, true, "dispatched");
    const unreadable = makeLink("c-corrupt", { live: "dormant", sessionId: "s-corrupt", spend: null }, true, "dispatched");

    const result = aggregateSpawnedSpend(
      [reported, olderRemote, disconnected, missingFile, unreadable],
      {},
    );
    expect(result!.count).toBe(5);
    expect(result!.reported).toBe(1);
    expect(result!.missing).toBe(4);
    expect(result!.totals.cost).toBeCloseTo(0.5, 6);
    expect(result!.totals.totalTokens).toBe(500);
    expect(result!.totals.premiumRequests).toBe(1);
    expect(result!.dispatched).toEqual({
      count: 2,
      reported: 0,
      missing: 2,
      totals: emptySpendTotals(),
    });
    expect(result!.swarm?.count).toBe(3);
    expect(result!.swarm?.reported).toBe(1);
    expect(result!.swarm?.missing).toBe(2);
    expect(result!.swarm?.totals.cost).toBeCloseTo(0.5, 6);
  });
});

describe("resolveSpawnedChildren & spawnedSpendForTab", () => {
  it("rolls live and dormant/retired swarm members into coordinator spend without including coordinator or leaking to workers", () => {
    const coord = makeSession("coord", {
      live: "live",
      spend: makeTotals(0.5, 500, 1),
      swarm: swarmMemberOf("coord", "coordinator"),
    });
    const workerLive = makeSession("w-live", {
      live: "live",
      spend: makeTotals(0.4, 400, 1),
      swarm: swarmMemberOf("coord", "worker"),
    });
    const workerRetired = makeSession("w-retired", {
      live: "dormant",
      settledAtMs: 12345,
      spend: makeTotals(0.8, 800, 2),
      swarm: swarmMemberOf("coord", "verifier"),
    });

    const state = backendState({
      projects: [projectGroup([coord, workerLive, workerRetired])],
    });

    // Live rpc spend on open worker tab overrides throttled SessionSummary.spend.
    const summary = spawnedSpendForTab(
      state,
      {
        "w-live": rpcTabState({
          sessionSpend: {
            version: 1,
            processKey: "p",
            revision: 2,
            available: true,
            unavailable: null,
            sessionFile: "/s/w-live.jsonl",
            main: makeTotals(0.45, 450, 1),
            subagents: makeTotals(0.15, 150, 1),
            total: makeTotals(0.6, 600, 2),
            transcripts: 1,
            cacheWarm: emptySpendTotals(),
          },
        }),
      },
      "coord",
    );

    expect(summary).not.toBeNull();
    expect(summary!.count).toBe(2);
    expect(summary!.reported).toBe(2);
    expect(summary!.missing).toBe(0);
    expect(summary!.totals.cost).toBeCloseTo(1.4, 6);
    expect(summary!.totals.totalTokens).toBe(1400);
    expect(summary!.totals.premiumRequests).toBe(4);
    expect(summary!.dispatched).toBeNull();
    expect(summary!.swarm?.count).toBe(2);
    expect(summary!.swarm?.totals.cost).toBeCloseTo(1.4, 6);

    // Worker's own tab does not pull coordinator or sibling workers.
    expect(spawnedSpendForTab(state, {}, "w-live")).toBeNull();
    expect(spawnedSpendForTab(state, {}, "w-retired")).toBeNull();
  });

  it("separates mixed fleet-dispatched children and swarm members while combining totals", () => {
    const coord = makeSession("coord", { live: "live", swarm: swarmMemberOf("coord", "coordinator") });
    const fleetChild = makeSession("f-1", {
      live: "dormant",
      spend: makeTotals(0.3, 300, 1, 2e9, 0),
      fleet: dispatchedBy("coord"),
    });
    const swarmChild = makeSession("w-1", {
      live: "live",
      spend: makeTotals(0.7, 700, 2, 1.5e9, 1),
      swarm: swarmMemberOf("coord", "worker"),
    });

    const state = backendState({ projects: [projectGroup([coord, fleetChild, swarmChild])] });
    const summary = spawnedSpendForTab(state, {}, "coord");

    expect(summary).not.toBeNull();
    expect(summary!.count).toBe(2);
    expect(summary!.totals.cost).toBeCloseTo(1.0, 6);
    expect(summary!.totals.totalTokens).toBe(1000);
    expect(summary!.totals.premiumRequests).toBe(3);
    expect(summary!.totals.aiuNano).toBe(3.5e9);
    expect(summary!.totals.aiuUnknownCalls).toBe(1);
    expect(summary!.dispatched?.count).toBe(1);
    expect(summary!.dispatched?.totals.cost).toBeCloseTo(0.3, 6);
    expect(summary!.swarm?.count).toBe(1);
    expect(summary!.swarm?.totals.cost).toBeCloseTo(0.7, 6);
  });

  it("walks recursive grandchildren across fleet + swarm edges without double-counting", () => {
    // Grandparent (chat) dispatches fleet child A; A is a swarm coordinator with worker B;
    // B dispatches fleet child C.
    const grandparent = makeSession("gp", { chat: true, live: "live" });
    const childA = makeSession("a", {
      live: "live",
      spend: makeTotals(0.2, 200, 1),
      fleet: dispatchedBy("gp", "d-a"),
      swarm: swarmMemberOf("a", "coordinator"),
    });
    const grandchildB = makeSession("b", {
      live: "live",
      spend: makeTotals(0.5, 500, 2),
      swarm: swarmMemberOf("a", "worker"),
    });
    const greatGrandchildC = makeSession("c", {
      live: "dormant",
      spend: makeTotals(0.3, 300, 1),
      fleet: dispatchedBy("b", "d-c"),
    });

    const state = backendState({
      chats: [grandparent],
      projects: [projectGroup([childA, grandchildB, greatGrandchildC])],
    });

    const gpSpend = spawnedSpendForTab(state, {}, "gp");
    expect(gpSpend!.count).toBe(3);
    expect(gpSpend!.totals.cost).toBeCloseTo(1.0, 6);
    expect(gpSpend!.dispatched?.count).toBe(2);
    expect(gpSpend!.dispatched?.totals.cost).toBeCloseTo(0.5, 6);
    expect(gpSpend!.swarm?.count).toBe(1);
    expect(gpSpend!.swarm?.totals.cost).toBeCloseTo(0.5, 6);

    // Child A only sees its own swarm worker B and B's dispatched child C.
    const aSpend = spawnedSpendForTab(state, {}, "a");
    expect(aSpend!.count).toBe(2);
    expect(aSpend!.totals.cost).toBeCloseTo(0.8, 6);
    expect(aSpend!.swarm?.count).toBe(1);
    expect(aSpend!.dispatched?.count).toBe(1);
  });

  it("terminates safely on cycles and never double-counts sessions with both fleet and swarm metadata", () => {
    const a = makeSession("a", {
      live: "live",
      spend: makeTotals(0.25, 250),
      fleet: dispatchedBy("b", "d-ab"),
    });
    const b = makeSession("b", {
      live: "live",
      spend: makeTotals(0.35, 350),
      swarm: swarmMemberOf("a", "worker"),
    });
    // Corrupt session carrying both fleet and swarm metadata pointing at `a`.
    const corrupt = makeSession("both", {
      live: "live",
      spend: makeTotals(0.4, 400),
      fleet: dispatchedBy("a", "d-both"),
      swarm: swarmMemberOf("a", "worker"),
    });

    const state = backendState({ projects: [projectGroup([a, b, corrupt])] });
    const aSpend = spawnedSpendForTab(state, {}, "a");
    // `a` sees `b` (swarm) and `corrupt` (fleet via else-if), never re-visits `a`.
    expect(aSpend!.count).toBe(2);
    expect(aSpend!.totals.cost).toBeCloseTo(0.75, 6);
    expect(aSpend!.dispatched?.count).toBe(1);
    expect(aSpend!.swarm?.count).toBe(1);
  });

  it("excludes duplicate tabIds as both parent and child (ADR-0098 R2)", () => {
    const dupParent1 = makeSession("dup", { live: "live", spend: makeTotals(0.1, 100) });
    const dupParent2 = makeSession("dup", { live: "live", spend: makeTotals(0.2, 200) });
    const workerOfDup = makeSession("w-dup", {
      live: "live",
      spend: makeTotals(0.5, 500),
      swarm: swarmMemberOf("dup", "worker"),
    });
    const okParent = makeSession("ok", { live: "live" });
    const dupChild1 = makeSession("dup-c", {
      live: "live",
      spend: makeTotals(0.3, 300),
      swarm: swarmMemberOf("ok", "worker"),
    });
    const dupChild2 = makeSession("dup-c", {
      live: "live",
      spend: makeTotals(0.4, 400),
      swarm: swarmMemberOf("ok", "worker"),
    });

    const state = backendState({
      projects: [projectGroup([dupParent1, workerOfDup, okParent, dupChild1])],
      remoteInstances: [
        remoteInstance({
          id: "r1",
          status: "joined",
          projects: [projectGroup([dupParent2, dupChild2])],
        }),
      ],
    });

    expect(resolveSpawnedChildren(state).get("dup")).toBeUndefined();
    expect(resolveSpawnedChildren(state).get("ok")).toBeUndefined();
    expect(spawnedSpendForTab(state, {}, "dup")).toBeNull();
    expect(spawnedSpendForTab(state, {}, "ok")).toBeNull();
  });

  it("resolves remote swarm members and flags unreachable or older-host members as missing", () => {
    const remoteCoord = makeSession("r-coord", {
      live: "live",
      spend: makeTotals(0.2, 200),
      swarm: swarmMemberOf("r-coord", "coordinator"),
    });
    const remoteWorkerOk = makeSession("r-w1", {
      live: "live",
      spend: makeTotals(0.6, 600, 1),
      swarm: swarmMemberOf("r-coord", "worker"),
    });
    const remoteWorkerOlder = makeSession("r-w2", {
      live: "live",
      spend: undefined,
      swarm: swarmMemberOf("r-coord", "worker"),
    });

    const joinedState = backendState({
      remoteInstances: [
        remoteInstance({
          id: "r1",
          status: "joined",
          projects: [projectGroup([remoteCoord, remoteWorkerOk, remoteWorkerOlder])],
        }),
      ],
    });

    const joinedSpend = spawnedSpendForTab(joinedState, {}, "r-coord");
    expect(joinedSpend!.count).toBe(2);
    expect(joinedSpend!.reported).toBe(1);
    expect(joinedSpend!.missing).toBe(1);
    expect(joinedSpend!.swarm?.totals.cost).toBeCloseTo(0.6, 6);

    const offlineState = backendState({
      remoteInstances: [
        remoteInstance({
          id: "r1",
          status: "unreachable",
          projects: [projectGroup([remoteCoord, remoteWorkerOk])],
        }),
      ],
    });

    const offlineSpend = spawnedSpendForTab(offlineState, {}, "r-coord");
    expect(offlineSpend!.count).toBe(1);
    expect(offlineSpend!.reported).toBe(0);
    expect(offlineSpend!.missing).toBe(1);
    expect(offlineSpend!.swarm?.totals.cost).toBe(0);
  });

  it("updates spawnedSpendFingerprint when bucket counts or partial coverage change", () => {
    const coord = makeSession("coord", { live: "live", swarm: swarmMemberOf("coord", "coordinator") });
    const w1 = makeSession("w1", { live: "live", spend: makeTotals(0.5, 500), swarm: swarmMemberOf("coord", "worker") });
    const w2New = makeSession("w2", { live: "live", sessionId: null, spend: null, swarm: swarmMemberOf("coord", "worker") });
    const w2Older = makeSession("w2", { live: "live", spend: undefined, swarm: swarmMemberOf("coord", "worker") });

    const s1 = spawnedSpendForTab(backendState({ projects: [projectGroup([coord, w1])] }), {}, "coord");
    const s2 = spawnedSpendForTab(backendState({ projects: [projectGroup([coord, w1, w2New])] }), {}, "coord");
    const s3 = spawnedSpendForTab(backendState({ projects: [projectGroup([coord, w1, w2Older])] }), {}, "coord");

    const f1 = spawnedSpendFingerprint(s1);
    const f2 = spawnedSpendFingerprint(s2);
    const f3 = spawnedSpendFingerprint(s3);
    expect(f1).not.toBe("");
    expect(f1).not.toBe(f2);
    expect(f2).not.toBe(f3);
    expect(spawnedSpendFingerprint(null)).toBe("");
  });
});
