import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTLED_RETENTION_DAY_MS,
  SettledRetention,
  type SettledRetentionDeps,
} from "./settled-retention";
import type { OwnedSessionRecord } from "./types";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");

function makeSession(patch: Partial<OwnedSessionRecord> = {}): OwnedSessionRecord {
  return {
    tabId: "tab-1",
    sessionId: null,
    lineageDir: "omp-ui--proj--11111111-2222-3333-4444-555555555555",
    projectCwd: "/proj",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    launchedAt: "2026-10-01T00:00:00.000Z",
    mode: "rpc-ui",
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
    settledAtMs: NOW - 40 * SETTLED_RETENTION_DAY_MS,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    swarm: null,
    planReview: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: null,
    cachedModified: null,
    agentMode: "build",
    ...patch,
  };
}

function makeHarness(
  initialSessions: OwnedSessionRecord[],
  overrides: {
    days?: number | null;
    graceFloorMs?: number | null;
    now?: number;
    live?: Set<string>;
    viewed?: Set<string>;
    awaiting?: Set<string>;
    dirtyByPath?: Map<string, boolean | null>;
    missingByPath?: Map<string, boolean>;
    reclaimMergedWorktree?: (tabId: string) => Promise<boolean>;
    deleteSession?: (tabId: string) => Promise<unknown>;
    sweepIntervalMs?: number;
  } = {},
) {
  let sessions = [...initialSessions];
  const state = {
    days: overrides.days !== undefined ? overrides.days : 30,
    graceFloorMs: overrides.graceFloorMs !== undefined ? overrides.graceFloorMs : null,
    now: overrides.now ?? NOW,
  };
  const live = overrides.live ?? new Set<string>();
  const viewed = overrides.viewed ?? new Set<string>();
  const awaiting = overrides.awaiting ?? new Set<string>();
  const dirtyByPath = overrides.dirtyByPath ?? new Map<string, boolean | null>();
  const missingByPath = overrides.missingByPath ?? new Map<string, boolean>();

  const reclaimMergedWorktree = vi.fn(
    overrides.reclaimMergedWorktree ?? (async () => false),
  );
  const deleteSession = vi.fn(
    overrides.deleteSession ??
      (async (tabId: string) => {
        sessions = sessions.filter((s) => s.tabId !== tabId);
      }),
  );
  const readWorktreeDirty = vi.fn(async (_projectCwd: string, wtPath: string) =>
    dirtyByPath.has(wtPath) ? dirtyByPath.get(wtPath)! : false,
  );
  const worktreeCheckoutMissing = vi.fn(async (wtPath: string) =>
    missingByPath.get(wtPath) ?? false,
  );

  const deps: SettledRetentionDeps = {
    getRetentionDays: () => state.days,
    getGraceFloorMs: () => state.graceFloorMs,
    sessions: () => sessions,
    isLive: (id) => live.has(id),
    isViewed: (id) => viewed.has(id),
    awaitingHumanAnswer: (id) => awaiting.has(id),
    reclaimMergedWorktree,
    deleteSession,
    readWorktreeDirty,
    worktreeCheckoutMissing,
    now: () => state.now,
    ...(overrides.sweepIntervalMs === undefined ? {} : { sweepIntervalMs: overrides.sweepIntervalMs }),
  };

  const retention = new SettledRetention(deps);
  return {
    retention,
    state,
    live,
    viewed,
    awaiting,
    getSessions: () => sessions,
    setSessions: (next: OwnedSessionRecord[]) => {
      sessions = next;
    },
    reclaimMergedWorktree,
    deleteSession,
    readWorktreeDirty,
    worktreeCheckoutMissing,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SettledRetention", () => {
  it("prunes settled sessions past the retention cutoff and keeps fresher ones", async () => {
    const h = makeHarness([
      makeSession({ tabId: "old", settledAtMs: NOW - 31 * SETTLED_RETENTION_DAY_MS }),
      makeSession({ tabId: "boundary", settledAtMs: NOW - 30 * SETTLED_RETENTION_DAY_MS }),
      makeSession({ tabId: "fresh", settledAtMs: NOW - 5 * SETTLED_RETENTION_DAY_MS }),
    ]);

    await expect(h.retention.prune()).resolves.toBe(1);
    expect(h.deleteSession).toHaveBeenCalledTimes(1);
    expect(h.deleteSession).toHaveBeenCalledWith("old");
    expect(h.getSessions().map((s) => s.tabId)).toEqual(["boundary", "fresh"]);
  });

  it("does nothing when retention is disabled (null)", async () => {
    const h = makeHarness([makeSession({ tabId: "old" })], { days: null });
    await expect(h.retention.prune()).resolves.toBe(0);
    expect(h.deleteSession).not.toHaveBeenCalled();
  });

  it("respects graceFloorMs until graceFloorMs + days * 86400s elapses", async () => {
    const upgradeMs = NOW - 10 * SETTLED_RETENTION_DAY_MS;
    const h = makeHarness(
      [makeSession({ tabId: "pre-upgrade", settledAtMs: NOW - 120 * SETTLED_RETENTION_DAY_MS })],
      { days: 30, graceFloorMs: upgradeMs },
    );

    // 10 days after upgrade: still inside the 30-day grace window.
    await expect(h.retention.prune()).resolves.toBe(0);
    expect(h.deleteSession).not.toHaveBeenCalled();

    // Advance past 30 days after upgrade: now eligible.
    h.state.now = upgradeMs + 30 * SETTLED_RETENTION_DAY_MS + 1;
    await expect(h.retention.prune()).resolves.toBe(1);
    expect(h.deleteSession).toHaveBeenCalledWith("pre-upgrade");
  });

  it("exempts unsettled, snoozed, pinned, routine, held/scheduled prompt, live, viewed, and awaiting sessions", async () => {
    const h = makeHarness(
      [
        makeSession({ tabId: "unsettled", settledAtMs: null }),
        makeSession({ tabId: "snoozed", snoozed: true }),
        makeSession({ tabId: "pinned", pinnedAtMs: NOW - 50 * SETTLED_RETENTION_DAY_MS }),
        makeSession({
          tabId: "routine",
          routine: {
            id: "AAAAAAAAAAAAAAAAAAAAAA",
            name: "Daily",
            approvalEntries: {},
            deniedBuiltins: [],
            warnCostUsd: 2,
            maxCostUsd: 5,
          },
        }),
        makeSession({
          tabId: "held",
          heldPrompt: {
            id: "hp-1",
            preview: "continue",
            imageCount: 0,
            documentCount: 0,
            createdAtMs: NOW - 10_000,
            sendAtMs: NOW + 60_000,
            sentAtMs: null,
            attempts: 0,
            error: null,
          },
        }),
        makeSession({
          tabId: "scheduled",
          scheduledPrompt: {
            id: "sp-1",
            text: "later",
            schedule: { kind: "once", atMs: NOW + 60_000 },
            timeZone: "UTC",
            createdAtMs: NOW - 10_000,
            nextRunAtMs: NOW + 60_000,
            lastRunAtMs: null,
            notices: [],
          },
        }),
        makeSession({ tabId: "live" }),
        makeSession({ tabId: "viewed" }),
        makeSession({ tabId: "awaiting" }),
      ],
      {
        live: new Set(["live"]),
        viewed: new Set(["viewed"]),
        awaiting: new Set(["awaiting"]),
      },
    );

    await expect(h.retention.prune()).resolves.toBe(0);
    expect(h.deleteSession).not.toHaveBeenCalled();
  });

  it("handles linked plan-review builders and nested planners safely", async () => {
    const builder = makeSession({
      tabId: "builder",
      planReview: { linkId: "link-1", role: "builder", partnerTabId: "planner" },
    });
    const pinnedPlanner = makeSession({
      tabId: "planner",
      pinnedAtMs: NOW - 50 * SETTLED_RETENTION_DAY_MS,
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "builder" },
    });

    // While nested planner is pinned, neither builder nor planner is pruned.
    const h1 = makeHarness([builder, pinnedPlanner]);
    await expect(h1.retention.prune()).resolves.toBe(0);
    expect(h1.deleteSession).not.toHaveBeenCalled();

    // Once nested planner is unpinned and safe, only builder is passed to deleteSession (planner is exempt directly).
    const cleanPlanner = makeSession({
      tabId: "planner",
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "builder" },
    });
    const h2 = makeHarness([builder, cleanPlanner]);
    await expect(h2.retention.prune()).resolves.toBe(1);
    expect(h2.deleteSession).toHaveBeenCalledTimes(1);
    expect(h2.deleteSession).toHaveBeenCalledWith("builder");

    // If the nested planner has a distinct dirty worktree, skip pruning the builder.
    const dirtyPlanner = makeSession({
      tabId: "planner",
      worktree: { path: "/wt/planner-dirty", branch: "omp-ui/p", base: "main" },
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "builder" },
    });
    const h3 = makeHarness([builder, dirtyPlanner], {
      dirtyByPath: new Map([["/wt/planner-dirty", true]]),
    });
    await expect(h3.retention.prune()).resolves.toBe(0);
    expect(h3.deleteSession).not.toHaveBeenCalled();
  });

  it("exempts swarm workers while coordinator exists, and skips coordinator if a worker is live or viewed", async () => {
    const coord = makeSession({
      tabId: "coord",
      swarm: { swarmId: "sw-1", role: "coordinator", handle: "lead", group: null, coordinatorTabId: "coord" },
    });
    const worker = makeSession({
      tabId: "worker",
      swarm: { swarmId: "sw-1", role: "worker", handle: "w1", group: null, coordinatorTabId: "coord" },
    });

    const hLive = makeHarness([coord, worker], { live: new Set(["worker"]) });
    await expect(hLive.retention.prune()).resolves.toBe(0);
    expect(hLive.deleteSession).not.toHaveBeenCalled();

    const hViewed = makeHarness([coord, worker], { viewed: new Set(["worker"]) });
    await expect(hViewed.retention.prune()).resolves.toBe(0);
    expect(hViewed.deleteSession).not.toHaveBeenCalled();

    const hDormant = makeHarness([coord, worker]);
    await expect(hDormant.retention.prune()).resolves.toBe(1);
    expect(hDormant.deleteSession).toHaveBeenCalledTimes(1);
    expect(hDormant.deleteSession).toHaveBeenCalledWith("coord");
  });

  it("runs reclaimMergedWorktree first and enforces worktree safety (dirty, unreadable, ghost, shared, clean)", async () => {
    const wt = (p: string) => ({ path: p, branch: `omp-ui/${p.split("/").pop()}`, base: "main" });
    const h = makeHarness(
      [
        makeSession({ tabId: "dirty", worktree: wt("/wt/dirty") }),
        makeSession({ tabId: "unreadable", worktree: wt("/wt/unreadable") }),
        makeSession({ tabId: "ghost", worktree: wt("/wt/ghost") }),
        makeSession({ tabId: "clean", worktree: wt("/wt/clean") }),
        makeSession({ tabId: "shared-settled", worktree: wt("/wt/shared") }),
        makeSession({ tabId: "shared-survivor", settledAtMs: null, worktree: wt("/wt/shared") }),
        makeSession({ tabId: "reclaimed", worktree: wt("/wt/reclaimed") }),
      ],
      {
        dirtyByPath: new Map([
          ["/wt/dirty", true],
          ["/wt/unreadable", null],
          ["/wt/ghost", null],
          ["/wt/clean", false],
          ["/wt/shared", true], // even dirty shared checkout is safe because reclaimCheckouts preserves shared checkouts
        ]),
        missingByPath: new Map([
          ["/wt/unreadable", false],
          ["/wt/ghost", true],
        ]),
        reclaimMergedWorktree: async (tabId) => {
          if (tabId === "reclaimed") {
            h.setSessions(
              h.getSessions().map((s) => (s.tabId === "reclaimed" ? { ...s, worktree: null } : s)),
            );
            return true;
          }
          return false;
        },
      },
    );

    await expect(h.retention.prune()).resolves.toBe(4);
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("dirty");
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("unreadable");
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("ghost");
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("clean");
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("shared-settled");
    expect(h.reclaimMergedWorktree).toHaveBeenCalledWith("reclaimed");
    expect(h.deleteSession.mock.calls.map(([id]) => id)).toEqual([
      "ghost",
      "clean",
      "shared-settled",
      "reclaimed",
    ]);
  });

  it("re-checks eligibility after async worktree checks (TOCTOU) and isolates delete errors", async () => {
    const wt = { path: "/wt/raced", branch: "omp-ui/raced", base: "main" };
    const h = makeHarness(
      [
        makeSession({ tabId: "raced-pinned", worktree: wt }),
        makeSession({ tabId: "fails" }),
        makeSession({ tabId: "succeeds" }),
      ],
      {
        reclaimMergedWorktree: async (tabId) => {
          if (tabId === "raced-pinned") {
            // User pinned the session while reclaim was in flight.
            h.setSessions(
              h.getSessions().map((s) =>
                s.tabId === "raced-pinned" ? { ...s, pinnedAtMs: NOW } : s,
              ),
            );
          }
          return false;
        },
        deleteSession: async (tabId) => {
          if (tabId === "fails") throw new Error("EBUSY");
          h.setSessions(h.getSessions().filter((s) => s.tabId !== tabId));
        },
      },
    );

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(h.retention.prune()).resolves.toBe(1);
    } finally {
      warn.mockRestore();
    }
    expect(h.deleteSession.mock.calls.map(([id]) => id)).toEqual(["fails", "succeeds"]);
  });

  it("coalesces concurrent prune() calls and runs one follow-up pass when settings tighten mid-flight", async () => {
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const deleted: string[] = [];
    const h = makeHarness(
      [
        makeSession({ tabId: "old-40d", settledAtMs: NOW - 40 * SETTLED_RETENTION_DAY_MS }),
        makeSession({ tabId: "mid-10d", settledAtMs: NOW - 10 * SETTLED_RETENTION_DAY_MS }),
      ],
      {
        days: 30,
        deleteSession: async (tabId) => {
          if (tabId === "old-40d") await firstBlocked;
          deleted.push(tabId);
          h.setSessions(h.getSessions().filter((s) => s.tabId !== tabId));
        },
      },
    );

    const p1 = h.retention.prune();
    // Tighten retention while first pass is deleting old-40d.
    h.state.days = 7;
    const p2 = h.retention.prune();
    expect(p2).toBe(p1);
    releaseFirst();

    await expect(p1).resolves.toBe(2);
    expect(deleted).toEqual(["old-40d", "mid-10d"]);
  });

  it("stops between records and clears interval on dispose()", async () => {
    vi.useFakeTimers();
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const h = makeHarness(
      [makeSession({ tabId: "first" }), makeSession({ tabId: "second" })],
      {
        sweepIntervalMs: 1_000,
        deleteSession: async (tabId) => {
          if (tabId === "first") {
            markFirstStarted();
            await firstBlocked;
          }
          h.setSessions(h.getSessions().filter((s) => s.tabId !== tabId));
        },
      },
    );

    h.retention.start();
    await firstStarted;
    // Dispose while first delete is still in flight.
    h.retention.dispose();
    releaseFirst();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(h.deleteSession).toHaveBeenCalledTimes(1);
    expect(h.deleteSession).toHaveBeenCalledWith("first");
    await expect(h.retention.prune()).resolves.toBe(0);
  });

  it("fails closed on a throwing worktree probe without aborting remaining candidates", async () => {
    const wt = (p: string) => ({ path: p, branch: `omp-ui/${p.split("/").pop()}`, base: "main" });
    const h = makeHarness([
      makeSession({ tabId: "probe-throws", worktree: wt("/wt/boom") }),
      makeSession({ tabId: "after-boom" }),
    ]);
    h.readWorktreeDirty.mockImplementationOnce(async () => {
      throw new Error("EIO");
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(h.retention.prune()).resolves.toBe(1);
    } finally {
      warn.mockRestore();
    }
    expect(h.deleteSession).toHaveBeenCalledTimes(1);
    expect(h.deleteSession).toHaveBeenCalledWith("after-boom");
  });
});
