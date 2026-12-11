import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CH,
  LOCAL_MACHINE_KEY,
  git,
  type FleetDispatchRequest,
  type FleetFinishRequest,
  type FleetHostCapabilities,
  type FleetHostProject,
  type FleetHostReport,
  type FleetMachine,
  type FleetSendRequest,
  type FleetSessionRequest,
  type NewRpcSpawnRequest,
  type RemoteInstanceSummary,
  type SessionRoutine,
  type SessionSummary,
} from "@omp-ui/core";
import { FleetHostManager } from "./fleet-host-manager";
import { SessionScheduler, type SessionSchedulerDeps } from "./session-scheduler";
const NOW = 1_000_000;

function project(patch: Partial<FleetHostProject> = {}): FleetHostProject {
  return {
    path: "/work/app",
    name: "app",
    repositoryKey: "github.com/acme/app",
    headCommit: "abc",
    providerReady: true,
    advisor: false,
    advisorModel: null,
    ...patch,
  };
}

function report(projects: FleetHostProject[], patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    instanceId: "id",
    label: "host",
    version: "1.0.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.1,
    totalMemoryBytes: 100,
    availableMemoryBytes: 80,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: NOW,
    projects,
    user: "austin",
    projectRoots: [],
    os: { name: "Fedora Linux 44 (Workstation Edition)", version: "44" },
    packageManagers: [{ name: "dnf", path: "/usr/bin/dnf", onPath: true }],
    ompVersion: null,
    ompPath: null,
    ompPinned: false,
    ompBelowMinimum: false,
    packageFormat: null,
    appLatestVersion: null,
    appUpdateStaged: false,
    modelFavorites: [],
    ...patch,
  };
}

function remote(id: string, patch: Partial<RemoteInstanceSummary> = {}): RemoteInstanceSummary {
  return {
    id,
    nickname: `box-${id}`,
    url: `http://${id}:4677`,
    status: "joined",
    error: null,
    version: "1.0.0",
    projects: [],
    modelFavorites: [],
    ...patch,
  };
}

interface Harness {
  hosts: FleetHostManager;
  scheduler: SessionScheduler;
  spawnLocal: ReturnType<typeof vi.fn<(req: NewRpcSpawnRequest) => Promise<{ tabId: string }>>>;
  request: ReturnType<typeof vi.fn<(id: string, channel: string, args: unknown[]) => Promise<unknown>>>;
  known: Set<string>;
  broadcasts: number;
}

/** `remotes` maps an instance id to its host-report answer (or rejection) and session:spawn answer. */
function harness(opts: {
  local: FleetHostReport;
  remotes?: Record<string, { report: () => Promise<FleetHostReport>; spawn?: (req: NewRpcSpawnRequest) => Promise<unknown> }>;
  deps?: Partial<SessionSchedulerDeps>;
}): Harness {
  let ids = 0;
  const known = new Set<string>();
  const remotes = opts.remotes ?? {};
  const h: Harness = {
    hosts: undefined as unknown as FleetHostManager,
    scheduler: undefined as unknown as SessionScheduler,
    spawnLocal: vi.fn(async () => ({ tabId: `local-tab-${++ids}` })),
    request: vi.fn(async (id: string, channel: string, args: unknown[]) => {
      const r = remotes[id]!;
      if (channel === CH.fleetHostReport) return r.report();
      if (channel === CH.spawnSession) return r.spawn!(args[0] as NewRpcSpawnRequest);
      throw new Error(`unexpected ${channel}`);
    }),
    known,
    broadcasts: 0,
  };
  h.hosts = new FleetHostManager({
    localReport: async () => opts.local,
    remotes: () => Object.keys(remotes).map((id) => remote(id)),
    request: h.request,
    preferences: () => ({}),
    requesterBase: () => ({ instanceId: "dispatcher", label: "desk" }),
    probeSsh: async () => true,
    providerKeyValue: () => null,
    readProjectCopy: async () => {
      throw new Error("not wired in this fixture");
    },
    now: () => NOW,
    uuid: () => `host-${++ids}`,
  });
  const deps: SessionSchedulerDeps = {
    hosts: h.hosts,
    spawnLocal: h.spawnLocal,
    request: h.request,
    knownDispatchIds: () => known,
    fleetSessions: async () => [],
    localSummary: async () => "",
    broadcast: async () => {
      h.broadcasts += 1;
    },
    watchAgentDispatch: () => {},
    nextBroadcast: async () => {},
    sendLocal: async () => ({ status: "delivered" }),
    finishLocal: async () => ({ status: "refused", reason: "not wired in this fixture" }),
    stopLocal: async () => ({ status: "refused", reason: "not wired in this fixture" }),
    settleLocal: async () => ({ status: "refused", reason: "not wired in this fixture" }),
    sessionCapabilityOverrides: () => null,
    now: () => NOW,
    uuid: () => `id-${++ids}`,
    ...opts.deps,
  };
  h.scheduler = new SessionScheduler(deps);
  return h;
}

function explicit(picks: Array<{ machineKey: string; projectCwd: string }>, workspace: "worktree" | "checkout" = "worktree"): FleetDispatchRequest {
  return { targets: { kind: "explicit", picks }, prompt: "Fix the flaky test", title: null, workspace, planMode: false };
}

function spawnsTo(h: Harness, id: string): NewRpcSpawnRequest[] {
  return h.request.mock.calls.filter(([to, ch]) => to === id && ch === CH.spawnSession).map(([, , args]) => args[0] as NewRpcSpawnRequest);
}

describe("SessionScheduler", () => {
  it("turns a lost remote connection into an unknown outcome held in pending, never re-sent", async () => {
    const h = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async () => {
            throw new Error("remote connection lost");
          },
        },
      },
    });
    const result = await h.scheduler.dispatch(explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), { kind: "user" });

    expect(result.outcomes).toEqual([
      expect.objectContaining({ machineKey: "r1", status: "unknown", message: expect.stringContaining("remote connection lost") }),
    ]);
    const [pending] = h.scheduler.pending();
    expect(pending).toMatchObject({ dispatchId: result.outcomes[0]!.dispatchId, machineKey: "r1", nickname: "box-r1", projectCwd: "/srv/app", title: "Fix the flaky test" });
    expect(h.broadcasts).toBe(1);
    expect(spawnsTo(h, "r1")).toHaveLength(1);
    await h.hosts.machines();
    h.scheduler.pending();
    expect(spawnsTo(h, "r1")).toHaveLength(1);
  });

  it("drops a pending entry once a session carrying its dispatchId is known", async () => {
    const h = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async () => {
            throw new Error("remote connection lost");
          },
        },
      },
    });
    const result = await h.scheduler.dispatch(explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), { kind: "user" });
    expect(h.scheduler.pending()).toHaveLength(1);

    h.known.add(result.outcomes[0]!.dispatchId);
    expect(h.scheduler.pending()).toEqual([]);
  });

  it("auto placement skips machines with another repository or no ready model provider", async () => {
    const h = harness({
      local: report([project()], { cpuUtilization: 0.9 }),
      remotes: {
        other: { report: async () => report([project({ path: "/srv/other", repositoryKey: "github.com/acme/other" })]) },
        nokey: { report: async () => report([project({ path: "/srv/app", providerReady: false })]) },
        good: { report: async () => report([project({ path: "/srv/app-clone" })]), spawn: async () => ({ tabId: "good-tab" }) },
      },
    });
    const reference = { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" };
    const req: FleetDispatchRequest = {
      targets: { kind: "auto", reference, count: 2 },
      prompt: "Fix it",
      title: null,
      workspace: "worktree",
      planMode: false,
    };
    const result = await h.scheduler.dispatch(req, { kind: "user" });

    expect(result.outcomes.map((o) => [o.machineKey, o.projectCwd, o.status])).toEqual([
      ["good", "/srv/app-clone", "started"],
      [LOCAL_MACHINE_KEY, "/work/app", "started"],
    ]);
    expect(spawnsTo(h, "other")).toEqual([]);
    expect(spawnsTo(h, "nokey")).toEqual([]);
    await expect(h.scheduler.dispatch({ ...req, targets: { kind: "auto", reference, count: 3 } }, { kind: "user" })).rejects.toThrow(
      "Only 2 fleet machines can take this work now",
    );
  });

  it("mints a distinct worktree branch for each explicit pick on one machine", async () => {
    const h = harness({ local: report([project()]) });
    const pick = { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" };
    const result = await h.scheduler.dispatch(explicit([pick, pick, pick]), { kind: "user" });

    expect(result.batchId).not.toBeNull();
    expect(result.outcomes.every((o) => o.status === "started")).toBe(true);
    const branches = h.spawnLocal.mock.calls.map(([req]) =>
      req.worktree !== null && "mint" in req.worktree ? req.worktree.mint.branch : null,
    );
    expect(branches).toHaveLength(3);
    expect(new Set(branches).size).toBe(3);
    for (const branch of branches) expect(branch).toMatch(/^app\/[0-9a-f]{8}$/);
    expect(new Set(h.spawnLocal.mock.calls.map(([req]) => req.fleet!.dispatchId)).size).toBe(3);
    expect(new Set(h.spawnLocal.mock.calls.map(([req]) => req.fleet!.batchId))).toEqual(new Set([result.batchId]));
  });

  it("turns targets still unsettled at the deadline into unknown outcomes", async () => {
    vi.useFakeTimers();
    try {
      const h = harness({
        local: report([project()]),
        remotes: {
          slow: { report: async () => report([project({ path: "/srv/app" })]), spawn: () => new Promise(() => {}) },
        },
      });
      const pending = h.scheduler.dispatch(
        explicit([
          { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" },
          { machineKey: "slow", projectCwd: "/srv/app" },
        ]),
        { kind: "agent", sourceTabId: "agent-tab" },
        { deadlineMs: 45_000 },
      );
      await vi.advanceTimersByTimeAsync(45_000);
      const result = await pending;

      expect(result.outcomes.map((o) => [o.machineKey, o.status])).toEqual([
        [LOCAL_MACHINE_KEY, "started"],
        ["slow", "unknown"],
      ]);
      expect(h.scheduler.pending().map((p) => p.machineKey)).toEqual(["slow"]);
      expect(spawnsTo(h, "slow")[0]!.fleet!.requestedBy).toEqual({
        instanceId: "dispatcher",
        label: "desk",
        kind: "agent",
        sourceTabId: "agent-tab",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds a user dispatch whose remote spawn never answers (issue #907)", async () => {
    vi.useFakeTimers();
    try {
      const h = harness({
        local: report([project()]),
        remotes: {
          slow: { report: async () => report([project({ path: "/srv/app" })]), spawn: () => new Promise(() => {}) },
        },
      });
      const pending = h.scheduler.dispatch(explicit([{ machineKey: "slow", projectCwd: "/srv/app" }]), { kind: "user" });
      await vi.advanceTimersByTimeAsync(90_000);
      const result = await pending;

      expect(result.outcomes).toEqual([
        expect.objectContaining({
          machineKey: "slow",
          status: "unknown",
          message: "no answer within 90 s; the session may still start",
        }),
      ]);
      expect(h.scheduler.pending().map((p) => p.machineKey)).toEqual(["slow"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a retry re-sends with both the original dispatchId and batchId", async () => {
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([project({ path: "/srv/app" })]), spawn: async () => ({ tabId: "r1-tab" }) } },
    });
    const result = await h.scheduler.dispatch(
      { ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), retryOf: { dispatchId: "d-original", batchId: "b-original" } },
      { kind: "user" },
    );

    expect(result).toEqual({
      batchId: "b-original",
      outcomes: [{ dispatchId: "d-original", machineKey: "r1", projectCwd: "/srv/app", status: "started", tabId: "r1-tab", choice: null }],
    });
    expect(spawnsTo(h, "r1")[0]!.fleet).toMatchObject({ dispatchId: "d-original", batchId: "b-original" });
  });

  describe("dispatch model choice (#956)", () => {
    it("carries model and thinkingLevel in spawn.fleet only when requested", async () => {
      const h = harness({ local: report([project()]) });
      const pick = { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" };
      await h.scheduler.dispatch({ ...explicit([pick]), model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" }, { kind: "user" });
      await h.scheduler.dispatch(explicit([pick]), { kind: "user" });

      const [chosen, bare] = h.spawnLocal.mock.calls.map(([spawn]) => spawn);
      expect(chosen!.fleet).toMatchObject({ model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" });
      expect(Object.keys(bare!.fleet!)).not.toContain("model");
      expect(Object.keys(bare!.fleet!)).not.toContain("thinkingLevel");
    });

    it("stamps private: true, requestedBy.kind: routine, and fleet.routine on routine dispatch (ADR-0100)", async () => {
      const routine: SessionRoutine = {
        id: "abcdefghijklmnopqrstuv",
        name: "Morning brief",
        approvalEntries: { read: "allow", bash: "deny" },
        deniedBuiltins: ["bash"],
        warnCostUsd: 2,
        maxCostUsd: 5,
      };
      const h = harness({
        local: report([project()]),
        remotes: { r1: { report: async () => report([project({ path: "/srv/app" })]), spawn: async () => ({ tabId: "r1-tab" }) } },
      });
      const pick = { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" };
      const res = await h.scheduler.dispatch(explicit([pick]), { kind: "routine", routine });
      expect(res.outcomes).toEqual([expect.objectContaining({ status: "started", tabId: expect.stringMatching(/^local-tab-/) })]);

      const spawn = h.spawnLocal.mock.calls[0]![0];
      expect(spawn.private).toBe(true);
      expect(spawn.fleet?.requestedBy).toEqual({
        instanceId: "dispatcher",
        label: "desk",
        kind: "routine",
        sourceTabId: null,
      });
      expect(spawn.fleet?.routine).toEqual(routine);

      const remoteRes = await h.scheduler.dispatch(
        explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
        { kind: "routine", routine },
      );
      expect(remoteRes.outcomes).toEqual([
        expect.objectContaining({ status: "failed", message: "routines only target local projects" }),
      ]);
      expect(spawnsTo(h, "r1")).toEqual([]);
    });

    it("fails an explicit choice on a member that predates #956 without sending it", async () => {
      const { modelFavorites: _modelFavorites, ...older } = report([project({ path: "/srv/app" })]);
      const h = harness({
        local: report([project()]),
        remotes: { r1: { report: async () => older as FleetHostReport, spawn: async () => ({ tabId: "r1-tab" }) } },
      });
      const result = await h.scheduler.dispatch(
        { ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), model: "openrouter/openai/gpt-5.6-luna" },
        { kind: "user" },
      );

      expect(result.outcomes).toEqual([
        expect.objectContaining({
          status: "failed",
          message: "box-r1 runs an omp-ui without dispatch model selection; update omp-ui there",
        }),
      ]);
      expect(spawnsTo(h, "r1")).toEqual([]);
    });

    it("auto placement with a model skips a member that predates #956", async () => {
      const { modelFavorites: _modelFavorites, ...older } = report([project({ path: "/srv/app-old" })]);
      const h = harness({
        local: report([project()], { cpuUtilization: 0.9 }),
        remotes: {
          old: { report: async () => older as FleetHostReport, spawn: async () => ({ tabId: "old-tab" }) },
          good: { report: async () => report([project({ path: "/srv/app-clone" })], { configuredProviders: ["openrouter"] }), spawn: async () => ({ tabId: "good-tab" }) },
        },
      });
      const req: FleetDispatchRequest = {
        targets: { kind: "auto", reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }, count: 2 },
        prompt: "Fix it",
        title: null,
        workspace: "worktree",
        planMode: false,
        model: "openrouter/openai/gpt-5.6-luna",
      };
      const result = await h.scheduler.dispatch(req, { kind: "user" });

      expect(result.outcomes.map((o) => [o.machineKey, o.status])).toEqual([
        ["good", "started"],
        [LOCAL_MACHINE_KEY, "started"],
      ]);
      expect(spawnsTo(h, "old")).toEqual([]);
      await expect(
        h.scheduler.dispatch({ ...req, targets: { ...req.targets, count: 3 } as FleetDispatchRequest["targets"] }, { kind: "user" }),
      ).rejects.toThrow("a ready model provider, an omp-ui that supports model selection, CPU under 95%");
    });

    it("takes the started outcome's choice from the owner's answer, or null for a bare tabId", async () => {
      const choice = { model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" };
      const h = harness({
        local: report([project()]),
        remotes: {
          r1: { report: async () => report([project({ path: "/srv/app" })]), spawn: async () => ({ tabId: "r1-tab", choice }) },
          r2: { report: async () => report([project({ path: "/srv/app" })]), spawn: async () => ({ tabId: "r2-tab" }) },
        },
      });
      const result = await h.scheduler.dispatch(
        explicit([
          { machineKey: "r1", projectCwd: "/srv/app" },
          { machineKey: "r2", projectCwd: "/srv/app" },
        ]),
        { kind: "user" },
      );

      expect(result.outcomes).toEqual([
        expect.objectContaining({ machineKey: "r1", status: "started", tabId: "r1-tab", choice }),
        expect.objectContaining({ machineKey: "r2", status: "started", tabId: "r2-tab", choice: null }),
      ]);
    });

    it("forwards preferredModel on FleetSpawnSpec and retries once without it against an older remote owner (#1329)", async () => {
      const seenFleets: Array<Record<string, unknown>> = [];
      const h = harness({
        local: report([project()]),
        remotes: {
          r1: {
            report: async () => report([project({ path: "/srv/app" })]),
            spawn: async (req) => {
              seenFleets.push({ ...(req.fleet as unknown as Record<string, unknown>) });
              if ("preferredModel" in (req.fleet ?? {})) {
                throw new Error("spawn request.fleet contains unknown field preferredModel");
              }
              return { tabId: "r1-tab", choice: { model: "zai/glm-flash", thinkingLevel: null } };
            },
          },
        },
      });
      const result = await h.scheduler.dispatch(
        { ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), preferredModel: "anthropic/claude-opus-5" },
        { kind: "agent", sourceTabId: "src-tab" },
      );
      expect(result.outcomes).toEqual([
        expect.objectContaining({
          machineKey: "r1",
          status: "started",
          tabId: "r1-tab",
          choice: { model: "zai/glm-flash", thinkingLevel: null },
        }),
      ]);
      expect(seenFleets).toHaveLength(2);
      expect(seenFleets[0]?.preferredModel).toBe("anthropic/claude-opus-5");
      expect("preferredModel" in seenFleets[1]!).toBe(false);
    });

    it("still dispatches with preferredModel to a pre-#956 remote without triggering explicit-model skew refusal (#1329)", async () => {
      const { modelFavorites: _modelFavorites, ...older } = report([project({ path: "/srv/app" })]);
      const h = harness({
        local: report([project()]),
        remotes: {
          r1: {
            report: async () => older as FleetHostReport,
            spawn: async (req) => {
              if ("preferredModel" in (req.fleet ?? {})) {
                throw new Error("spawn request.fleet contains unknown field preferredModel");
              }
              return { tabId: "r1-tab" };
            },
          },
        },
      });
      const result = await h.scheduler.dispatch(
        { ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), preferredModel: "anthropic/claude-opus-5" },
        { kind: "agent", sourceTabId: "src-tab" },
      );
      expect(result.outcomes).toEqual([
        expect.objectContaining({ machineKey: "r1", status: "started", tabId: "r1-tab", choice: null }),
      ]);
    });
  });
});

/** A live dispatched session; by default it finished its run (settled). */
function fleetSession(
  machineKey: string,
  dispatchId: string,
  patch: Partial<SessionSummary> = {},
): { machineKey: string; nickname: string | null; summary: SessionSummary } {
  return {
    machineKey,
    nickname: null,
    summary: {
      tabId: `tab-${dispatchId}`,
      title: "Fix the flaky test",
      live: "live",
      pendingPlan: null,
      awaitingHumanAnswer: false,
      turnRunning: false,
      sessionId: `session-${dispatchId}`,
      status: "complete",
      fleet: {
        dispatchId,
        batchId: null,
        title: "Fix the flaky test",
        prompt: "Fix the flaky test",
        requestedBy: { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "parent" },
      },
      ...patch,
    } as unknown as SessionSummary,
  };
}

describe("SessionScheduler wake-up, long-poll status, send/finish/stop/settle (issues #957-#959, #1400)", () => {
  it("watches only an agent dispatch's non-failed outcomes, never a user dispatch", async () => {
    const watch = vi.fn();
    const picks = [
      { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" },
      { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/nowhere" },
    ];
    const h = harness({ local: report([project()]), deps: { watchAgentDispatch: watch } });
    const result = await h.scheduler.dispatch(explicit(picks), { kind: "agent", sourceTabId: "parent" });
    const started = result.outcomes.find((o) => o.status === "started")!;
    expect(result.outcomes.some((o) => o.status === "failed")).toBe(true);
    expect(watch).toHaveBeenCalledTimes(1);
    expect(watch).toHaveBeenCalledWith("parent", [{ dispatchId: started.dispatchId, machineKey: LOCAL_MACHINE_KEY }]);

    await h.scheduler.dispatch(explicit(picks), { kind: "user" });
    expect(watch).toHaveBeenCalledTimes(1);
  });

  it("answers at once with waitMs when the session already settled", async () => {
    const nextBroadcast = vi.fn(async () => {});
    const h = harness({
      local: report([project()]),
      deps: { nextBroadcast, fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1")] },
    });
    expect(await h.scheduler.statusText({ dispatchId: "d1" }, 30_000)).toContain("idle");
    expect(nextBroadcast).not.toHaveBeenCalled();
  });

  it("answers after the broadcast that turns a working session idle", async () => {
    let running = true;
    let broadcasts = 0;
    const h = harness({
      local: report([project()]),
      deps: {
        fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1", { turnRunning: running })],
        nextBroadcast: async () => {
          broadcasts += 1;
          if (broadcasts === 2) running = false;
        },
      },
    });
    expect(await h.scheduler.statusText({ dispatchId: "d1" }, 30_000)).toContain("idle");
    expect(broadcasts).toBe(2);
  });

  it("keeps waiting on a fresh child through its first turn and answers once it settles", async () => {
    let summary: Partial<SessionSummary> = { turnRunning: false, sessionId: null, status: null };
    let broadcasts = 0;
    const h = harness({
      local: report([project()]),
      deps: {
        fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1", summary)],
        nextBroadcast: async () => {
          broadcasts += 1;
          summary =
            broadcasts === 1
              ? { turnRunning: true, sessionId: "session-d1", status: null }
              : { turnRunning: false, sessionId: "session-d1", status: "complete" };
        },
      },
    });
    expect(await h.scheduler.statusText({ dispatchId: "d1" }, 30_000)).toContain("idle");
    expect(broadcasts).toBe(2);
  });

  it("gives up at the deadline while the session keeps working", async () => {
    let now = NOW;
    const waits: number[] = [];
    const h = harness({
      local: report([project()]),
      deps: {
        now: () => now,
        fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1", { turnRunning: true })],
        nextBroadcast: async (timeoutMs) => {
          waits.push(timeoutMs);
          now += 4_000;
        },
      },
    });
    expect(await h.scheduler.statusText({ dispatchId: "d1" }, 10_000)).toContain("working");
    expect(waits).toEqual([10_000, 6_000, 2_000]);
  });

  it("refuses a send from a session that did not dispatch the child, without contacting the owner", async () => {
    const sendLocal = vi.fn(async () => ({ status: "delivered" as const }));
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([]) } },
      deps: { sendLocal, fleetSessions: async () => [fleetSession("r1", "d1")] },
    });
    const outcome = await h.scheduler.send("stranger", { dispatchId: "d1", message: "hi", mode: "queue" });
    expect(outcome.status).toBe("refused");
    expect(sendLocal).not.toHaveBeenCalled();
    expect(h.request.mock.calls.some(([, ch]) => ch === CH.fleetSend)).toBe(false);
  });

  it("sends to a remote child through fleet:send on its owner", async () => {
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([]) } },
      deps: { fleetSessions: async () => [fleetSession("r1", "d1")] },
    });
    h.request.mockImplementation(async (_id, channel) => {
      if (channel === CH.fleetSend) return { status: "delivered" };
      throw new Error(`unexpected ${channel}`);
    });
    const outcome = await h.scheduler.send("parent", { dispatchId: "d1", message: "hi", mode: "steer" });
    expect(outcome).toEqual({ status: "delivered" });
    const call = h.request.mock.calls.find(([, ch]) => ch === CH.fleetSend)!;
    expect(call[0]).toBe("r1");
    expect(CH.fleetSend).toBe("fleet:send");
    expect(call[2][0] as FleetSendRequest).toMatchObject({
      requester: { instanceId: "dispatcher", kind: "agent", sourceTabId: "parent" },
      dispatchId: "d1",
      message: "hi",
      mode: "steer",
    });
  });

  it("relays landedOn to the owner and omits the key entirely when unset (#1013)", async () => {
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([]) } },
      deps: { fleetSessions: async () => [fleetSession("r1", "d1")] },
    });
    h.request.mockImplementation(async (_id, channel) => {
      if (channel === CH.fleetFinish) return { status: "refused", reason: "fixture" };
      throw new Error(`unexpected ${channel}`);
    });
    await h.scheduler.finish("parent", { dispatchId: "d1", landedOn: "feature/x" });
    const call = h.request.mock.calls.find(([, ch]) => ch === CH.fleetFinish)!;
    expect(call[2][0] as FleetFinishRequest).toMatchObject({ dispatchId: "d1", landedOn: "feature/x" });

    await h.scheduler.finish("parent", { dispatchId: "d1" });
    const bare = h.request.mock.calls.filter(([, ch]) => ch === CH.fleetFinish).at(-1)![2][0];
    expect(bare).not.toHaveProperty("landedOn");
  });

  it("passes a declared destination to finishLocal for a local child (#1013)", async () => {
    const seen: FleetFinishRequest[] = [];
    const h = harness({
      local: report([project()]),
      deps: {
        fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1")],
        finishLocal: async (req) => {
          seen.push(req);
          return { status: "refused", reason: "fixture" };
        },
      },
    });
    await h.scheduler.finish("parent", { dispatchId: "d1", landedOn: "release/9" });
    await h.scheduler.finish("parent", { dispatchId: "d1" });
    expect(seen[0]).toMatchObject({ dispatchId: "d1", landedOn: "release/9" });
    expect("landedOn" in seen[1]!).toBe(false);
  });

  it.each([
    ["stop", CH.fleetStop],
    ["settle", CH.fleetSettle],
  ] as const)(
    "routes an MCP client's %s to a remote child's owner and refuses a stranger without contacting it",
    async (verb, channel) => {
      const h = harness({
        local: report([project()]),
        remotes: { r1: { report: async () => report([]) } },
        deps: {
          fleetSessions: async () => [
            fleetSession("r1", "d1", {
              fleet: {
                dispatchId: "d1",
                batchId: null,
                title: "Fix the flaky test",
                prompt: "Fix the flaky test",
                requestedBy: { instanceId: "dispatcher", label: "desk", kind: "mcp", sourceTabId: "client-1" },
              },
            } as unknown as Partial<SessionSummary>),
          ],
        },
      });
      h.request.mockImplementation(async (_id, ch) => {
        if (ch === channel) return { status: verb === "stop" ? "stopped" : "settled" };
        throw new Error(`unexpected ${ch}`);
      });
      expect((await h.scheduler[verb]("client-2", "d1", "mcp")).status).toBe("refused");
      expect(h.request).not.toHaveBeenCalled();
      expect(await h.scheduler[verb]("client-1", "d1", "mcp")).toEqual({ status: verb === "stop" ? "stopped" : "settled" });
      const call = h.request.mock.calls.find(([, ch]) => ch === channel)!;
      expect(call[0]).toBe("r1");
      expect(call[2][0]).toEqual({
        requester: expect.objectContaining({ instanceId: "dispatcher", kind: "mcp", sourceTabId: "client-1" }),
        dispatchId: "d1",
      });
    },
  );

  it.each([
    ["stop", CH.fleetStop, { status: "stopped" }],
    ["settle", CH.fleetSettle, { status: "settled" }],
  ] as const)(
    "routes an agent's %s for a remote child through the owner channel with the agent requester",
    async (verb, channel, answer) => {
      const h = harness({
        local: report([project()]),
        remotes: { r1: { report: async () => report([]) } },
        deps: { fleetSessions: async () => [fleetSession("r1", "d1")] },
      });
      h.request.mockImplementation(async (_id, ch) => {
        if (ch === channel) return answer;
        throw new Error(`unexpected ${ch}`);
      });
      expect(await h.scheduler[verb]("parent", "d1")).toEqual(answer);
      const call = h.request.mock.calls.find(([, ch]) => ch === channel)!;
      expect(call[0]).toBe("r1");
      expect(call[2][0]).toEqual({
        requester: { instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "parent" },
        dispatchId: "d1",
      });
    },
  );

  it.each([
    ["stop", CH.fleetStop],
    ["settle", CH.fleetSettle],
  ] as const)("answers %s for a local child through stopLocal/settleLocal", async (verb, channel) => {
    const seen: FleetSessionRequest[] = [];
    const h = harness({
      local: report([project()]),
      deps: {
        fleetSessions: async () => [fleetSession(LOCAL_MACHINE_KEY, "d1")],
        stopLocal: async (req) => {
          seen.push(req);
          return { status: "idle" };
        },
        settleLocal: async (req) => {
          seen.push(req);
          return { status: "settled" };
        },
      },
    });
    expect(await h.scheduler[verb]("parent", "d1")).toEqual(verb === "stop" ? { status: "idle" } : { status: "settled" });
    expect(seen[0]!.requester).toEqual({ instanceId: "dispatcher", label: "desk", kind: "agent", sourceTabId: "parent" });
    expect(h.request.mock.calls.some(([, ch]) => ch === channel)).toBe(false);
  });

  it.each([
    ["stop", "stop"],
    ["settle", "settle"],
  ] as const)("refuses a stranger's %s without contacting the owner", async (verb, noun) => {
    const stopLocal = vi.fn(async () => ({ status: "stopped" as const }));
    const settleLocal = vi.fn(async () => ({ status: "settled" as const }));
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([]) } },
      deps: { stopLocal, settleLocal, fleetSessions: async () => [fleetSession("r1", "d1")] },
    });
    const outcome = await h.scheduler[verb]("stranger", "d1");
    expect(outcome).toEqual({ status: "refused", reason: `only the session that dispatched this work can ${noun} it` });
    expect(stopLocal).not.toHaveBeenCalled();
    expect(settleLocal).not.toHaveBeenCalled();
    expect(h.request.mock.calls.some(([, ch]) => ch === CH.fleetStop || ch === CH.fleetSettle)).toBe(false);
  });

  it.each(["stop", "settle"] as const)("refuses an agent's %s on an MCP-started child", async (verb) => {
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([]) } },
      deps: {
        fleetSessions: async () => [
          fleetSession("r1", "d1", {
            fleet: {
              dispatchId: "d1",
              batchId: null,
              title: "Fix the flaky test",
              prompt: "Fix the flaky test",
              requestedBy: { instanceId: "dispatcher", label: "desk", kind: "mcp", sourceTabId: "client-1" },
            },
          } as unknown as Partial<SessionSummary>),
        ],
      },
    });
    const outcome = await h.scheduler[verb]("parent", "d1");
    expect(outcome).toEqual({ status: "refused", reason: `only the session that dispatched this work can ${verb} it` });
    expect(h.request).not.toHaveBeenCalled();
  });

  it.each(["stop", "settle"] as const)("refuses %s for an unknown dispatch id, naming a pending dispatch as unknown", async (verb) => {
    const h = harness({
      local: report([project()]),
      remotes: { r1: { report: async () => report([project()]) } },
      deps: {
        request: async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([project()]);
          throw new Error("remote connection lost");
        },
        fleetSessions: async () => [fleetSession("r1", "d1")],
      },
    });
    const dispatchResult = await h.scheduler.dispatch(explicit([{ machineKey: "r1", projectCwd: "/work/app" }]), {
      kind: "agent",
      sourceTabId: "parent",
    });
    const dispatchId = dispatchResult.outcomes[0]!.dispatchId;
    const outcome = await h.scheduler[verb]("parent", "nope");
    expect(outcome.status).toBe("refused");
    if (outcome.status !== "refused") throw new Error(`expected refusal, got ${outcome.status}`);
    expect(outcome.reason).toMatch(/no dispatched session has dispatch/);

    const pendingOutcome = await h.scheduler[verb]("parent", dispatchId);
    expect(pendingOutcome).toEqual({ status: "refused", reason: "that dispatch's outcome is still unknown" });
  });
});

describe("SessionScheduler capability-override inheritance (#1431)", () => {
  const overrides = { mcpServers: { drive: false }, skills: { deploy: false } };

  it("an agent dispatch copies its source session's overrides onto the spawn", async () => {
    const h = harness({
      local: report([project()]),
      deps: { sessionCapabilityOverrides: (tabId) => (tabId === "parent" ? overrides : null) },
    });
    await h.scheduler.dispatch(explicit([{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }]), {
      kind: "agent",
      sourceTabId: "parent",
    });
    const spawn = h.spawnLocal.mock.calls.at(-1)![0] as NewRpcSpawnRequest;
    expect(spawn.capabilityOverrides).toEqual(overrides);
  });

  it("an unresolvable agent source starts clean", async () => {
    const h = harness({
      local: report([project()]),
      deps: { sessionCapabilityOverrides: () => null },
    });
    await h.scheduler.dispatch(explicit([{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }]), {
      kind: "agent",
      sourceTabId: "unknown-tab",
    });
    const spawn = h.spawnLocal.mock.calls.at(-1)![0] as NewRpcSpawnRequest;
    expect(spawn.capabilityOverrides).toBeUndefined();
  });

  it("an MCP dispatch attempts the same lookup and starts clean when it misses", async () => {
    const h = harness({
      local: report([project()]),
      deps: { sessionCapabilityOverrides: () => null },
    });
    await h.scheduler.dispatch(explicit([{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }]), {
      kind: "mcp",
      sourceTabId: "mcp-client-id",
    });
    const spawn = h.spawnLocal.mock.calls.at(-1)![0] as NewRpcSpawnRequest;
    expect(spawn.capabilityOverrides).toBeUndefined();
  });

  it("a user dispatch starts clean even when a session carries overrides", async () => {
    const h = harness({
      local: report([project()]),
      deps: { sessionCapabilityOverrides: () => overrides },
    });
    await h.scheduler.dispatch(explicit([{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }]), {
      kind: "user",
    });
    const spawn = h.spawnLocal.mock.calls.at(-1)![0] as NewRpcSpawnRequest;
    expect(spawn.capabilityOverrides).toBeUndefined();
  });

  it("a remote dispatch carries the key, and an older host's unknown-field refusal retries once without it", async () => {
    const spawns: NewRpcSpawnRequest[] = [];
    const h = harness({
      local: report([]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async (req) => {
            spawns.push(req);
            if (req.capabilityOverrides !== undefined) {
              throw new Error("spawn request contains unknown field capabilityOverrides");
            }
            return { tabId: "remote-tab" };
          },
        },
      },
      deps: { sessionCapabilityOverrides: (tabId) => (tabId === "parent" ? overrides : null) },
    });
    const result = await h.scheduler.dispatch(explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]), {
      kind: "agent",
      sourceTabId: "parent",
    });
    expect(result.outcomes[0]).toMatchObject({ status: "started", tabId: "remote-tab" });
    expect(spawns).toHaveLength(2);
    expect(spawns[0]!.capabilityOverrides).toEqual(overrides);
    expect(spawns[1]!.capabilityOverrides).toBeUndefined();
  });
});

describe("SessionScheduler capability requires filtering (Phase 5)", () => {
  function caps(patch: Partial<FleetHostCapabilities> = {}): FleetHostCapabilities {
    return {
      platform: "linux",
      arch: "x64",
      gpus: [],
      toolchains: [],
      tags: [],
      ...patch,
    };
  }

  it("selects only the matching machine in auto mode when requires is set", async () => {
    const h = harness({
      local: report([project()], {
        cpuUtilization: 0.05,
        capabilities: caps({ toolchains: ["docker"], gpus: [] }),
      }),
      remotes: {
        gpuBox: {
          report: async () =>
            report([project({ path: "/srv/app" })], {
              cpuUtilization: 0.4,
              capabilities: caps({
                gpus: [{ vendor: "nvidia", name: "RTX 4090", vramMb: 24576 }],
                toolchains: ["docker", "cuda"],
              }),
            }),
          spawn: async () => ({ tabId: "gpu-tab" }),
        },
        amdBox: {
          report: async () =>
            report([project({ path: "/srv/app" })], {
              cpuUtilization: 0.05,
              capabilities: caps({
                gpus: [{ vendor: "amd", name: "RX 7900 XTX", vramMb: 24576 }],
                toolchains: ["docker"],
              }),
            }),
          spawn: async () => ({ tabId: "amd-tab" }),
        },
      },
    });
    const req: FleetDispatchRequest = {
      targets: { kind: "auto", reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }, count: 1 },
      prompt: "Train the model",
      title: null,
      workspace: "worktree",
      planMode: false,
      requires: ["gpu:nvidia", "docker"],
    };
    const result = await h.scheduler.dispatch(req, { kind: "user" });

    expect(result.outcomes.map((o) => [o.machineKey, o.projectCwd, o.status])).toEqual([
      ["gpuBox", "/srv/app", "started"],
    ]);
    expect(h.spawnLocal).not.toHaveBeenCalled();
    expect(spawnsTo(h, "amdBox")).toEqual([]);
  });

  it("excludes an older peer without capabilities when requires is non-empty, and still selects it when requires is omitted or empty", async () => {
    const h = harness({
      local: report([project()], {
        cpuUtilization: 0.9,
        capabilities: caps({ gpus: [{ vendor: "nvidia", name: "RTX 4090", vramMb: 24576 }], toolchains: ["docker"] }),
      }),
      remotes: {
        legacy: {
          report: async () => report([project({ path: "/srv/legacy-app" })], { cpuUtilization: 0.05 }),
          spawn: async () => ({ tabId: "legacy-tab" }),
        },
      },
    });
    const reference = { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" };

    const withRequires = await h.scheduler.dispatch(
      {
        targets: { kind: "auto", reference, count: 1 },
        prompt: "Run on GPU",
        title: null,
        workspace: "worktree",
        planMode: false,
        requires: ["gpu:nvidia"],
      },
      { kind: "user" },
    );
    expect(withRequires.outcomes.map((o) => [o.machineKey, o.status])).toEqual([[LOCAL_MACHINE_KEY, "started"]]);
    expect(spawnsTo(h, "legacy")).toEqual([]);

    const withoutRequires = await h.scheduler.dispatch(
      {
        targets: { kind: "auto", reference, count: 1 },
        prompt: "Run anywhere",
        title: null,
        workspace: "worktree",
        planMode: false,
      },
      { kind: "user" },
    );
    expect(withoutRequires.outcomes.map((o) => [o.machineKey, o.status])).toEqual([["legacy", "started"]]);

    const emptyRequires = await h.scheduler.dispatch(
      {
        targets: { kind: "auto", reference, count: 1 },
        prompt: "Run anywhere with empty requires",
        title: null,
        workspace: "worktree",
        planMode: false,
        requires: [],
      },
      { kind: "user" },
    );
    expect(emptyRequires.outcomes.map((o) => [o.machineKey, o.status])).toEqual([["legacy", "started"]]);
  });

  it("throws an actionable refusal naming each candidate and missed requirements when no machine matches requires", async () => {
    const h = harness({
      local: report([project()], {
        capabilities: caps({ platform: "linux", toolchains: ["docker"] }),
      }),
      remotes: {
        mini: {
          report: async () =>
            report([project({ path: "/srv/app" })], {
              capabilities: caps({ platform: "darwin", arch: "arm64", toolchains: [] }),
            }),
        },
      },
    });
    const req: FleetDispatchRequest = {
      targets: { kind: "auto", reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }, count: 1 },
      prompt: "Run GPU build",
      title: null,
      workspace: "worktree",
      planMode: false,
      requires: ["linux", "gpu:nvidia"],
    };

    await expect(h.scheduler.dispatch(req, { kind: "user" })).rejects.toThrow(
      "No fleet machines satisfy requires [linux, gpu:nvidia]: this computer (missing: gpu:nvidia), box-mini (missing: linux, gpu:nvidia)",
    );
  });

  it("throws an actionable refusal naming excluded candidates when count exceeds matching machines", async () => {
    const h = harness({
      local: report([project()], {
        capabilities: caps({ platform: "linux", gpus: [{ vendor: "nvidia", name: "RTX 4090", vramMb: 24576 }], toolchains: ["docker"] }),
      }),
      remotes: {
        cpuOnly: {
          report: async () =>
            report([project({ path: "/srv/app" })], {
              capabilities: caps({ platform: "linux", toolchains: ["docker"] }),
            }),
        },
      },
    });
    const req: FleetDispatchRequest = {
      targets: { kind: "auto", reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }, count: 2 },
      prompt: "Run two GPU jobs",
      title: null,
      workspace: "worktree",
      planMode: false,
      requires: ["gpu:nvidia"],
    };

    await expect(h.scheduler.dispatch(req, { kind: "user" })).rejects.toThrow(
      "Only 1 fleet machines satisfy requires [gpu:nvidia]: box-cpuOnly (missing: gpu:nvidia)",
    );
  });

  it("reports a clear failure naming missed requirements for an explicit target missing requires", async () => {
    const h = harness({
      local: report([project()], {
        capabilities: caps({ platform: "linux", toolchains: [] }),
      }),
      remotes: {
        r1: {
          report: async () =>
            report([project({ path: "/srv/app" })], {
              capabilities: caps({ platform: "linux", toolchains: ["docker"] }),
            }),
          spawn: async () => ({ tabId: "r1-tab" }),
        },
      },
    });
    const req: FleetDispatchRequest = {
      ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
      requires: ["gpu:nvidia", "docker", "tag:prod"],
    };
    const result = await h.scheduler.dispatch(req, { kind: "user" });

    expect(result.outcomes).toEqual([
      expect.objectContaining({
        machineKey: "r1",
        status: "failed",
        message: "box-r1 is missing required capabilities: gpu:nvidia, tag:prod",
      }),
    ]);
    expect(spawnsTo(h, "r1")).toEqual([]);
  });
});

describe("SessionScheduler.resolveEphemeralProviderEnv (Phase 3)", () => {
  function makeMachine(patch: Partial<FleetHostReport> = {}): FleetMachine {
    return {
      key: "r1",
      nickname: "box-r1",
      status: "ready",
      error: null,
      preference: "normal",
      receivedAt: NOW,
      address: "10.0.0.5",
      sshReachable: null,
      maintenance: null,
      report: report([project({ path: "/srv/app" })], patch),
    };
  }

  it("forwards nothing when the worker already configures the target model's provider", () => {
    const providerKeyValue = vi.fn(() => "sk-openrouter-local");
    const h = harness({
      local: report([project()]),
      deps: { providerKeyValue },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: ["openrouter"] }),
      "openrouter/openai/gpt-5.6-luna",
      null,
    );
    expect(plan).toEqual({ ok: true });
    expect(providerKeyValue).not.toHaveBeenCalled();
  });

  it("forwards the missing API key when the worker lacks the target model's provider", () => {
    const keys: Record<string, string> = {
      OPENROUTER_API_KEY: "sk-or-v1-test-key",
      ANTHROPIC_API_KEY: "sk-ant-unrelated",
    };
    const h = harness({
      local: report([project()]),
      deps: { providerKeyValue: (name) => keys[name] ?? null },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: [] }),
      "openrouter/openai/gpt-5.6-luna",
      null,
    );
    expect(plan).toEqual({
      ok: true,
      env: { OPENROUTER_API_KEY: "sk-or-v1-test-key" },
    });
  });

  it("fails pre-spawn with an actionable error for an OAuth-only provider and never forwards OAuth tokens", () => {
    const providerKeyValue = vi.fn((name: string) =>
      name.includes("OAUTH") || name.includes("CODEX") ? "oauth-refresh-token" : null,
    );
    const h = harness({
      local: report([project()]),
      deps: { providerKeyValue },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: [] }),
      "openai-codex/gpt-5.3-codex",
      null,
    );
    expect(plan).toEqual({
      ok: false,
      reason: "box-r1 has no credential for provider openai-codex; sign in on box-r1 or choose a model backed by an API key.",
    });
    const queriedNames = providerKeyValue.mock.calls.map(([name]) => name);
    expect(queriedNames.some((n) => /OAUTH|CODEX/i.test(n))).toBe(false);
  });

  it("ignores search-only configuredProviders on worker and forwards local model API keys without OAuth env tokens", () => {
    const h = harness({
      local: report([project()]),
      deps: {
        providerKeyValue: (name) =>
          name === "OPENROUTER_API_KEY" ? "sk-or-local" : name === "ANTHROPIC_OAUTH_TOKEN" ? "oauth-secret" : null,
      },
    });
    const machine: FleetMachine = {
      key: "r1",
      nickname: "box-r1",
      status: "ready",
      preference: "normal",
      report: report([], { configuredProviders: ["exa", "brave"] }),
      receivedAt: 1000,
      address: "10.0.0.2",
      sshReachable: null,
      maintenance: null,
      error: null,
    };
    const plan = h.scheduler.resolveEphemeralProviderEnv(machine, null, null);
    expect(plan).toEqual({
      ok: true,
      env: { OPENROUTER_API_KEY: "sk-or-local" },
    });
  });

  it("returns { ok: true } without overriding a self-sufficient worker when no model is requested", () => {
    const providerKeyValue = vi.fn(() => "sk-ant-local");
    const h = harness({
      local: report([project()]),
      deps: {
        providerKeyValue,
        localModelFavorites: () => ["anthropic/claude-sonnet-4-5"],
      },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: ["openrouter"] }),
      null,
      null,
    );
    expect(plan).toEqual({ ok: true });
    expect(providerKeyValue).not.toHaveBeenCalled();
  });

  it("prefers local favorites when preferLocalFavorites is true on a self-sufficient worker", () => {
    const providerKeyValue = vi.fn(() => "sk-ant-local");
    const h = harness({
      local: report([project()]),
      deps: {
        providerKeyValue,
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
      },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: ["openrouter"] }),
      null,
      null,
      { preferLocalFavorites: true },
    );
    expect(plan).toEqual({ ok: true, preferredModel: "openrouter/openai/gpt-5.6-luna" });
    expect(providerKeyValue).not.toHaveBeenCalled();
  });

  it("forwards a local API key for top local favorite when absent on worker under preferLocalFavorites", () => {
    const h = harness({
      local: report([project()]),
      deps: {
        providerKeyValue: (name) => (name === "ANTHROPIC_API_KEY" ? "sk-ant-local" : null),
        localModelFavorites: () => ["anthropic/claude-sonnet-4-5", "openrouter/openai/gpt-5.6-luna"],
      },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: ["openrouter"] }),
      null,
      null,
      { preferLocalFavorites: true },
    );
    expect(plan).toEqual({
      ok: true,
      env: { ANTHROPIC_API_KEY: "sk-ant-local" },
      preferredModel: "anthropic/claude-sonnet-4-5",
    });
  });

  it("skips an unforwardable OAuth local favorite and selects the next runnable favorite under preferLocalFavorites", () => {
    const h = harness({
      local: report([project()]),
      deps: {
        providerKeyValue: (name) => (name.includes("OAUTH") ? "oauth-token" : null),
        localModelFavorites: () => ["openai-codex/gpt-5.3-codex", "openrouter/openai/gpt-5.6-luna"],
      },
    });
    const plan = h.scheduler.resolveEphemeralProviderEnv(
      makeMachine({ configuredProviders: ["openrouter"] }),
      null,
      null,
      { preferLocalFavorites: true },
    );
    expect(plan).toEqual({ ok: true, preferredModel: "openrouter/openai/gpt-5.6-luna" });
  });

  it("returns { ok: true } without failing when preferLocalFavorites finds no runnable local favorite", () => {
    const hEmpty = harness({
      local: report([project()]),
      deps: {
        providerKeyValue: () => null,
        localModelFavorites: () => [],
      },
    });
    expect(
      hEmpty.scheduler.resolveEphemeralProviderEnv(
        makeMachine({ configuredProviders: ["openrouter"] }),
        null,
        null,
        { preferLocalFavorites: true },
      ),
    ).toEqual({ ok: true });

    const hOAuthOnly = harness({
      local: report([project()]),
      deps: {
        providerKeyValue: () => null,
        localModelFavorites: () => ["openai-codex/gpt-5.3-codex"],
      },
    });
    expect(
      hOAuthOnly.scheduler.resolveEphemeralProviderEnv(
        makeMachine({ configuredProviders: ["openrouter"] }),
        null,
        null,
        { preferLocalFavorites: true },
      ),
    ).toEqual({ ok: true });
  });
});

describe("SessionScheduler automatic ephemeral workspace fallback (Phase 2)", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function makeLocalGitRepo(): Promise<{ dir: string; sha: string }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-sched-ephemeral-"));
    tempDirs.push(dir);
    await git(dir, ["init", "-b", "main"]);
    await git(dir, ["config", "user.name", "Test"]);
    await git(dir, ["config", "user.email", "test@example.com"]);
    fs.writeFileSync(path.join(dir, "README.md"), "hello\n", "utf8");
    await git(dir, ["add", "README.md"]);
    await git(dir, ["commit", "-m", "initial"]);
    const sha = (await git(dir, ["rev-parse", "HEAD"])).trim().toLowerCase();
    return { dir, sha };
  }

  it("stages an ephemeral workspace and sends ephemeralWorkspace on spawn when the remote lacks a checkout", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();
    const remoteWorkspacePath = "/remote/fleet-workspaces/ws-1";
    const bundleChannels: string[] = [];
    const spawnedReqs: NewRpcSpawnRequest[] = [];

    const h = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: ["openrouter"] }),
          spawn: async (req) => {
            spawnedReqs.push(req);
            return { tabId: "ephemeral-tab-1" };
          },
        },
      },
      deps: {
        request: vi.fn(async (id: string, channel: string, args: unknown[]) => {
          if (channel === CH.fleetHostReport) {
            return report([], { configuredProviders: ["openrouter"] });
          }
          if (channel === CH.fleetGitBundlePushStart) {
            bundleChannels.push(channel);
            return { status: "accepted", transferId: "tx-1" };
          }
          if (channel === CH.fleetGitBundlePushChunk) {
            bundleChannels.push(channel);
            return { status: "accepted" };
          }
          if (channel === CH.fleetGitBundlePushFinish) {
            bundleChannels.push(channel);
            return { status: "accepted", projectCwd: remoteWorkspacePath, sha: "e".repeat(40) };
          }
          if (channel === CH.spawnSession) {
            const req = args[0] as NewRpcSpawnRequest;
            spawnedReqs.push(req);
            return { tabId: "ephemeral-tab-1" };
          }
          throw new Error(`unexpected ${id}:${channel}`);
        }),
      },
    });

    const req: FleetDispatchRequest = {
      targets: { kind: "explicit", picks: [{ machineKey: "r1", projectCwd: localRepo }] },
      prompt: "Run tests on worker",
      title: null,
      workspace: "worktree",
      planMode: false,
      model: "openrouter/openai/gpt-5.6-luna",
    };
    const result = await h.scheduler.dispatch(req, { kind: "user" });

    expect(result.outcomes).toEqual([
      expect.objectContaining({
        machineKey: "r1",
        projectCwd: remoteWorkspacePath,
        status: "started",
        tabId: "ephemeral-tab-1",
      }),
    ]);
    expect(bundleChannels).toEqual([
      CH.fleetGitBundlePushStart,
      CH.fleetGitBundlePushChunk,
      CH.fleetGitBundlePushFinish,
    ]);
    expect(spawnedReqs).toHaveLength(1);
    expect(spawnedReqs[0]!.projectCwd).toBe(remoteWorkspacePath);
    expect(spawnedReqs[0]!.worktree).toBeNull();
    expect(spawnedReqs[0]!.fleet?.ephemeralWorkspace).toMatchObject({
      workspacePath: remoteWorkspacePath,
      projectName: "app",
      originRepositoryKey: "github.com/acme/app",
      originProjectCwd: localRepo,
      originBaseSha: localSha,
      ephemeralBaseSha: "e".repeat(40),
    });
  });

  it("translates older-peer unknown field ephemeralWorkspace and ephemeralProviderEnv errors into upgrade messages", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();

    const hWorkspace = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: ["openrouter"] }),
        },
      },
      deps: {
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-1" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws", sha: "f".repeat(40) };
          if (channel === CH.spawnSession) throw new Error("unknown field ephemeralWorkspace");
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });

    const wsRes = await hWorkspace.scheduler.dispatch(
      {
        targets: { kind: "explicit", picks: [{ machineKey: "r1", projectCwd: localRepo }] },
        prompt: "Run tests",
        title: null,
        workspace: "worktree",
        planMode: false,
        model: "openrouter/openai/gpt-5.6-luna",
      },
      { kind: "user" },
    );
    expect(wsRes.outcomes[0]).toMatchObject({
      status: "failed",
      message: "box-r1 runs an older omp-ui without ephemeral workspaces — update omp-ui there.",
    });

    const hProvider = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })], { configuredProviders: [] }),
          spawn: async () => {
            throw new Error("unknown field ephemeralProviderEnv");
          },
        },
      },
      deps: {
        providerKeyValue: (name) => (name === "OPENROUTER_API_KEY" ? "sk-or-test" : null),
      },
    });

    const provRes = await hProvider.scheduler.dispatch(
      {
        ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
        model: "openrouter/openai/gpt-5.6-luna",
      },
      { kind: "user" },
    );
    expect(provRes.outcomes[0]).toMatchObject({
      status: "failed",
      message: "box-r1 runs an older omp-ui without ephemeral key forwarding — update omp-ui there.",
    });
  });

  it("handles spawnRequestCodec-wrapped unknown-field errors and legacy bare codec errors on dispatch", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();

    // 1. Upgraded peer returns codec-wrapped unknown-field detail.
    const hWrapped = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-1" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws", sha: "f".repeat(40) };
          if (channel === CH.spawnSession) {
            throw new Error(
              "invalid arguments for session:spawn: argument 0 must be a valid spawn request (spawn request.fleet contains unknown field ephemeralWorkspace)",
            );
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    const wrappedRes = await hWrapped.scheduler.dispatch(
      {
        targets: { kind: "explicit", picks: [{ machineKey: "r1", projectCwd: localRepo }] },
        prompt: "Run tests",
        title: null,
        workspace: "worktree",
        planMode: false,
        model: "openrouter/openai/gpt-5.6-luna",
      },
      { kind: "user" },
    );
    expect(wrappedRes.outcomes[0]).toMatchObject({
      status: "failed",
      message: "box-r1 runs an older omp-ui without ephemeral workspaces — update omp-ui there.",
    });

    // 2. Legacy bare codec error with ephemeralWorkspace -> upgrade message.
    const hBareWs = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-2" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws", sha: "f".repeat(40) };
          if (channel === CH.spawnSession) {
            throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    const bareWsRes = await hBareWs.scheduler.dispatch(
      {
        targets: { kind: "explicit", picks: [{ machineKey: "r1", projectCwd: localRepo }] },
        prompt: "Run tests",
        title: null,
        workspace: "worktree",
        planMode: false,
        model: "openrouter/openai/gpt-5.6-luna",
      },
      { kind: "user" },
    );
    expect(bareWsRes.outcomes[0]).toMatchObject({
      status: "failed",
      message: "box-r1 runs an older omp-ui without ephemeral workspaces — update omp-ui there.",
    });

    // 3. Legacy bare codec error with ephemeralProviderEnv -> key-forwarding upgrade message.
    const hBareKey = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })], { configuredProviders: [] }),
          spawn: async () => {
            throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
          },
        },
      },
      deps: {
        providerKeyValue: (name) => (name === "OPENROUTER_API_KEY" ? "sk-or-test" : null),
      },
    });
    const bareKeyRes = await hBareKey.scheduler.dispatch(
      {
        ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
        model: "openrouter/openai/gpt-5.6-luna",
      },
      { kind: "user" },
    );
    expect(bareKeyRes.outcomes[0]).toMatchObject({
      status: "failed",
      message: "box-r1 runs an older omp-ui without ephemeral key forwarding — update omp-ui there.",
    });

    // 4. Legacy bare codec error with preferredModel + capabilityOverrides retries once with both stripped.
    const bareRetrySpawns: NewRpcSpawnRequest[] = [];
    const hBareRetry = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async (req) => {
            bareRetrySpawns.push(req);
            if (req.fleet?.preferredModel !== undefined || req.capabilityOverrides !== undefined) {
              throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
            }
            return { tabId: "tab-compat" };
          },
        },
      },
      deps: {
        sessionCapabilityOverrides: () => ({ mcpServers: { docs: false }, skills: {} }),
      },
    });
    const bareRetryRes = await hBareRetry.scheduler.dispatch(
      {
        ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
        preferredModel: "anthropic/claude-opus-5",
      },
      { kind: "agent", sourceTabId: "parent-tab" },
    );
    expect(bareRetryRes.outcomes[0]).toMatchObject({ status: "started", tabId: "tab-compat" });
    expect(bareRetrySpawns).toHaveLength(2);
    expect(bareRetrySpawns[0]!.fleet?.preferredModel).toBe("anthropic/claude-opus-5");
    expect(bareRetrySpawns[0]!.capabilityOverrides).toEqual({ mcpServers: { docs: false }, skills: {} });
    expect(bareRetrySpawns[1]!.fleet?.preferredModel).toBeUndefined();
    expect(bareRetrySpawns[1]!.capabilityOverrides).toBeUndefined();

    // 5. Detailed codec error rejecting capabilityOverrides then preferredModel retries both sequentially.
    const sequentialSpawns: NewRpcSpawnRequest[] = [];
    const hSequential = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async (req) => {
            sequentialSpawns.push(req);
            if (req.capabilityOverrides !== undefined) {
              throw new Error("argument 0 must be a valid spawn request (spawn request contains unknown field capabilityOverrides)");
            }
            if (req.fleet?.preferredModel !== undefined) {
              throw new Error("argument 0 must be a valid spawn request (spawn request.fleet contains unknown field preferredModel)");
            }
            return { tabId: "tab-seq" };
          },
        },
      },
      deps: {
        sessionCapabilityOverrides: () => ({ mcpServers: { docs: false }, skills: {} }),
      },
    });
    const seqRes = await hSequential.scheduler.dispatch(
      {
        ...explicit([{ machineKey: "r1", projectCwd: "/srv/app" }]),
        preferredModel: "anthropic/claude-opus-5",
      },
      { kind: "agent", sourceTabId: "parent-tab" },
    );
    expect(seqRes.outcomes[0]).toMatchObject({ status: "started", tabId: "tab-seq" });
    expect(sequentialSpawns).toHaveLength(3);
  });

  it("seeds fleet.preferredModel from localModelFavorites on ephemeral fallback dispatch even when worker has providers, leaving persistent dispatches unchanged", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();
    const remoteWorkspacePath = "/remote/fleet-workspaces/ws-fav";
    const ephemeralSpawns: NewRpcSpawnRequest[] = [];
    const hEphemeral = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: ["openrouter"] }),
        },
      },
      deps: {
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
        request: vi.fn(async (_id: string, channel: string, args: unknown[]) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-fav" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) {
            return { status: "accepted", projectCwd: remoteWorkspacePath, sha: "f".repeat(40) };
          }
          if (channel === CH.spawnSession) {
            ephemeralSpawns.push(args[0] as NewRpcSpawnRequest);
            return { tabId: "ephemeral-fav-1" };
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });

    const ephemRes = await hEphemeral.scheduler.dispatch(
      {
        targets: { kind: "explicit", picks: [{ machineKey: "r1", projectCwd: localRepo }] },
        prompt: "Run task",
        title: null,
        workspace: "worktree",
        planMode: false,
      },
      { kind: "user" },
    );
    expect(ephemRes.outcomes[0]).toMatchObject({ status: "started", tabId: "ephemeral-fav-1" });
    expect(ephemeralSpawns).toHaveLength(1);
    expect(ephemeralSpawns[0]!.fleet?.preferredModel).toBe("openrouter/openai/gpt-5.6-luna");
    expect(ephemeralSpawns[0]!.ephemeralProviderEnv).toBeUndefined();

    const persistentSpawns: NewRpcSpawnRequest[] = [];
    const hPersistent = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: {
          report: async () =>
            report([project({ path: "/srv/app", headCommit: localSha })], { configuredProviders: ["openrouter"] }),
          spawn: async (req) => {
            persistentSpawns.push(req);
            return { tabId: "persistent-fav-1" };
          },
        },
      },
      deps: {
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
      },
    });

    const persRes = await hPersistent.scheduler.dispatch(
      explicit([{ machineKey: "r1", projectCwd: "/srv/app" }], "checkout"),
      { kind: "user" },
    );
    expect(persRes.outcomes[0]).toMatchObject({ status: "started", tabId: "persistent-fav-1" });
    expect(persistentSpawns).toHaveLength(1);
    expect(persistentSpawns[0]!.fleet?.preferredModel).toBeUndefined();
  });
});

describe("SessionScheduler.spawnInteractive", () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function makeLocalGitRepo(): Promise<{ dir: string; sha: string }> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-sched-interactive-"));
    tempDirs.push(dir);
    await git(dir, ["init", "-b", "main"]);
    await git(dir, ["config", "user.name", "Test"]);
    await git(dir, ["config", "user.email", "test@example.com"]);
    fs.writeFileSync(path.join(dir, "README.md"), "hello\n", "utf8");
    await git(dir, ["add", "README.md"]);
    await git(dir, ["commit", "-m", "initial"]);
    const sha = (await git(dir, ["rev-parse", "HEAD"])).trim().toLowerCase();
    return { dir, sha };
  }

  it("stages an ephemeral workspace with syncId, forwards RAM keys + preferredModel, and sends no fleet spec", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();
    const remoteWorkspacePath = "/remote/fleet-workspaces/ws-11111111-2222-4333-8444-555555555555";
    const spawnedReqs: NewRpcSpawnRequest[] = [];
    const h = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true, repositoryKey: null })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: [] }),
        },
      },
      deps: {
        uuid: () => "sync-interactive-1",
        providerKeyValue: (name) => (name === "ANTHROPIC_API_KEY" ? "sk-ant-local" : null),
        localModelFavorites: () => ["anthropic/claude-sonnet-4-5"],
        request: vi.fn(async (_id: string, channel: string, args: unknown[]) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: [] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-1" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) {
            return { status: "accepted", projectCwd: remoteWorkspacePath, sha: "e".repeat(40) };
          }
          if (channel === CH.spawnSession) {
            spawnedReqs.push(args[0] as NewRpcSpawnRequest);
            return { tabId: "tab-ephem-1" };
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });

    const res = await h.scheduler.spawnInteractive({
      machineKey: "r1",
      projectCwd: localRepo,
      remoteProjectCwd: null,
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
      worktree: null,
      ephemeralBranch: "feat/remote-work",
      syncBase: "commit",
    });

    expect(res).toMatchObject({
      tabId: "tab-ephem-1",
      mode: "rpc-ui",
      projectCwd: remoteWorkspacePath,
      forwardedKeys: true,
      ephemeralWorkspace: {
        workspacePath: remoteWorkspacePath,
        originProjectCwd: localRepo,
        originBaseSha: localSha,
        ephemeralBaseSha: "e".repeat(40),
        branch: "feat/remote-work",
        syncId: "sync-interactive-1",
      },
    });
    expect(spawnedReqs).toHaveLength(1);
    expect(spawnedReqs[0]!.fleet).toBeUndefined();
    expect(spawnedReqs[0]!.ephemeralWorkspace?.syncId).toBe("sync-interactive-1");
    expect(spawnedReqs[0]!.ephemeralProviderEnv).toEqual({ ANTHROPIC_API_KEY: "sk-ant-local" });
    expect(spawnedReqs[0]!.preferredModel).toBe("anthropic/claude-sonnet-4-5");
  });

  it("sends preferredModel from localModelFavorites on ephemeral spawnInteractive even when worker already has providers configured", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();
    const remoteWorkspacePath = "/remote/fleet-workspaces/ws-interactive-fav";
    const spawnedReqs: NewRpcSpawnRequest[] = [];
    const h = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true, repositoryKey: null })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: ["openrouter"] }),
        },
      },
      deps: {
        uuid: () => "sync-interactive-fav",
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
        request: vi.fn(async (_id: string, channel: string, args: unknown[]) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-ifav" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) {
            return { status: "accepted", projectCwd: remoteWorkspacePath, sha: "d".repeat(40) };
          }
          if (channel === CH.spawnSession) {
            spawnedReqs.push(args[0] as NewRpcSpawnRequest);
            return { tabId: "tab-ephem-fav" };
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });

    const res = await h.scheduler.spawnInteractive({
      machineKey: "r1",
      projectCwd: localRepo,
      remoteProjectCwd: null,
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
      worktree: null,
      syncBase: "commit",
    });

    expect(res.tabId).toBe("tab-ephem-fav");
    expect(res.forwardedKeys).toBe(false);
    expect(spawnedReqs).toHaveLength(1);
    expect(spawnedReqs[0]!.preferredModel).toBe("openrouter/openai/gpt-5.6-luna");
    expect(spawnedReqs[0]!.ephemeralProviderEnv).toBeUndefined();
  });

  it("forwards RAM keys to a persistent remote checkout when worker lacks credentials", async () => {
    const spawnedReqs: NewRpcSpawnRequest[] = [];
    const h = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () =>
            report([project({ path: "/srv/app", providerReady: false })], { configuredProviders: [] }),
          spawn: async (req) => {
            spawnedReqs.push(req);
            return { tabId: "tab-pers-1" };
          },
        },
      },
      deps: {
        providerKeyValue: (name) => (name === "OPENROUTER_API_KEY" ? "sk-or-local" : null),
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
      },
    });

    const res = await h.scheduler.spawnInteractive({
      machineKey: "r1",
      projectCwd: "/work/app",
      remoteProjectCwd: "/srv/app",
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
      worktree: null,
    });

    expect(res).toEqual({
      tabId: "tab-pers-1",
      mode: "rpc-ui",
      projectCwd: "/srv/app",
      ephemeralWorkspace: null,
      forwardedKeys: true,
    });
    expect(spawnedReqs[0]!.ephemeralProviderEnv).toEqual({ OPENROUTER_API_KEY: "sk-or-local" });
    expect(spawnedReqs[0]!.preferredModel).toBe("openrouter/openai/gpt-5.6-luna");
  });

  it("refuses ephemeral fallback when the local project is not a git repo", async () => {
    const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-sched-nongit-"));
    tempDirs.push(nonGitDir);
    const h = harness({
      local: report([project({ path: nonGitDir, isGitRepo: false })]),
      remotes: {
        r1: {
          report: async () => report([], { configuredProviders: ["openrouter"] }),
        },
      },
    });

    await expect(
      h.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: nonGitDir,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/ephemeral workspaces require a local git repository/);
  });

  it("does not retry without preferredModel when forwarded keys depend on it, and translates older-peer skew", async () => {
    const spawnMock = vi.fn(async () => {
      throw new Error("spawn request contains unknown field preferredModel");
    });
    const h = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () =>
            report([project({ path: "/srv/app", providerReady: false })], { configuredProviders: [] }),
          spawn: spawnMock,
        },
      },
      deps: {
        providerKeyValue: (name) => (name === "OPENROUTER_API_KEY" ? "sk-or-local" : null),
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
      },
    });

    await expect(
      h.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: "/work/app",
        remoteProjectCwd: "/srv/app",
        mode: "rpc-ui",
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/without interactive model selection for forwarded keys/);
    expect(spawnMock).toHaveBeenCalledTimes(1);
  });

  it("translates bare legacy codec errors on spawnInteractive and preserves detailed validation errors", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();

    // 1. Bare legacy codec error with ephemeralWorkspace -> interactive ephemeral workspace upgrade message.
    const hBareEphem = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-1" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws", sha: "d".repeat(40) };
          if (channel === CH.spawnSession) {
            throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    await expect(
      hBareEphem.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: localRepo,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/without interactive ephemeral workspaces — update omp-ui there/);

    // 2. Bare legacy codec error with forwarded keys on a persistent checkout -> key-forwarding upgrade message.
    const hBareKeys = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () =>
            report([project({ path: "/srv/app", providerReady: false })], { configuredProviders: [] }),
          spawn: async () => {
            throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
          },
        },
      },
      deps: {
        providerKeyValue: (name) => (name === "OPENROUTER_API_KEY" ? "sk-or-local" : null),
        localModelFavorites: () => ["openrouter/openai/gpt-5.6-luna"],
      },
    });
    await expect(
      hBareKeys.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: "/work/app",
        remoteProjectCwd: "/srv/app",
        mode: "rpc-ui",
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/without ephemeral key forwarding — update omp-ui there/);

    // 3. Bare legacy codec error when only preferredModel is present retries without preferredModel.
    const retrySpawns: NewRpcSpawnRequest[] = [];
    const hBarePreferred = harness({
      local: report([project()]),
      remotes: {
        r1: {
          report: async () => report([project({ path: "/srv/app" })]),
          spawn: async (req) => {
            retrySpawns.push(req);
            if (req.preferredModel !== undefined) {
              throw new Error("invalid arguments for session:spawn: argument 0 must be a valid spawn request");
            }
            return { tabId: "tab-compat-interactive" };
          },
        },
      },
    });
    vi.spyOn(hBarePreferred.scheduler, "resolveEphemeralProviderEnv").mockReturnValueOnce({
      ok: true,
      preferredModel: "anthropic/claude-sonnet-4-5",
    });
    const retryRes = await hBarePreferred.scheduler.spawnInteractive({
      machineKey: "r1",
      projectCwd: "/work/app",
      remoteProjectCwd: "/srv/app",
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
    });
    expect(retryRes.tabId).toBe("tab-compat-interactive");
    expect(retrySpawns).toHaveLength(2);
    expect(retrySpawns[0]!.preferredModel).toBe("anthropic/claude-sonnet-4-5");
    expect(retrySpawns[1]!.preferredModel).toBeUndefined();

    // 4. Detailed codec error from an upgraded peer is NOT misclassified as version skew.
    const hDetailed = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-4" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws", sha: "d".repeat(40) };
          if (channel === CH.spawnSession) {
            throw new Error(
              "invalid arguments for session:spawn: argument 0 must be a valid spawn request (spawn request.cols must be a finite number)",
            );
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    await expect(
      hDetailed.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: localRepo,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
      }),
    ).rejects.toThrow(/spawn request\.cols must be a finite number/);
  });

  it("preserves per-launch WIP pin ref on disconnect/timeout, deletes only its own syncId ref on definitive refusal, and cleans it on pullBranch", async () => {
    const { dir: localRepo, sha: localSha } = await makeLocalGitRepo();
    fs.writeFileSync(path.join(localRepo, "wip.txt"), "dirty\n", "utf8");

    // 1. Definitive refusal deletes its own syncId pin ref.
    const hRefused = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        uuid: () => "sync-definitive-fail",
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-1" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws-1", sha: "d".repeat(40) };
          if (channel === CH.spawnSession) throw new Error("disk full");
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    await expect(
      hRefused.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: localRepo,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
        syncBase: "commit-and-wip",
      }),
    ).rejects.toThrow(/disk full/);
    const refAfterFail = await git(localRepo, ["show-ref", "refs/omp-ui/ephemeral-base/sync-definitive-fail"], { allowExit: [1] });
    expect(refAfterFail.trim()).toBe("");

    // 2. Disconnect preserves the WIP pin ref.
    const hDisconnect = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        uuid: () => "sync-disconnect-keep",
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-2" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) return { status: "accepted", projectCwd: "/remote/ws-2", sha: "d".repeat(40) };
          if (channel === CH.spawnSession) throw new Error("remote connection lost");
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    await expect(
      hDisconnect.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: localRepo,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
        syncBase: "commit-and-wip",
      }),
    ).rejects.toThrow(/remote connection lost/);
    const refAfterDisconnect = await git(localRepo, ["show-ref", "refs/omp-ui/ephemeral-base/sync-disconnect-keep"]);
    expect(refAfterDisconnect.trim()).toContain("refs/omp-ui/ephemeral-base/sync-disconnect-keep");

    // 3. Budget exhaustion after staging (before session:spawn is sent) deletes its own WIP pin ref.
    let now = NOW;
    const hBudgetExhausted = harness({
      local: report([project({ path: localRepo, headCommit: localSha, isGitRepo: true })]),
      remotes: {
        r1: { report: async () => report([], { configuredProviders: ["openrouter"] }) },
      },
      deps: {
        now: () => now,
        uuid: () => "sync-budget-exhausted",
        request: vi.fn(async (_id: string, channel: string) => {
          if (channel === CH.fleetHostReport) return report([], { configuredProviders: ["openrouter"] });
          if (channel === CH.fleetGitBundlePushStart) return { status: "accepted", transferId: "tx-3" };
          if (channel === CH.fleetGitBundlePushChunk) return { status: "accepted" };
          if (channel === CH.fleetGitBundlePushFinish) {
            now += 100_000;
            return { status: "accepted", projectCwd: "/remote/ws-3", sha: "d".repeat(40) };
          }
          throw new Error(`unexpected ${channel}`);
        }),
      },
    });
    await expect(
      hBudgetExhausted.scheduler.spawnInteractive({
        machineKey: "r1",
        projectCwd: localRepo,
        remoteProjectCwd: null,
        cols: 80,
        rows: 24,
        syncBase: "commit-and-wip",
      }),
    ).rejects.toThrow(/Timed out preparing session/);
    const refAfterBudgetExhausted = await git(
      localRepo,
      ["show-ref", "refs/omp-ui/ephemeral-base/sync-budget-exhausted"],
      { allowExit: [1] },
    );
    expect(refAfterBudgetExhausted.trim()).toBe("");
  });
});
