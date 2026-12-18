import type {
  PlanImplementationSource,
  ProjectGroup,
  ProjectIcon,
  SessionSummary,
  SwarmSummary,
} from "@omp-ui/core/types";
import { describe, expect, it } from "vitest";
import { backendState, remoteInstance } from "../test/fixtures";
import { projectIdentitySeed } from "./repository-members";
import {
  buildAttentionEntries,
  buildSidebarLists,
  sidebarListsSignature,
  sidebarRowKey,
  type SidebarEntry,
  type SidebarGroup,
} from "./sidebar-sessions";
import {
  CHATS_PROJECT_SEED,
  DEFAULT_SIDEBAR_VIEW,
  EMPTY_SIDEBAR_FILTERS,
  LOCAL_MACHINE_ID,
  NO_PROJECT_SEED,
  type SidebarView,
} from "./sidebar-view";

const EMPTY_SET: ReadonlySet<string> = new Set();

function view(patch: Partial<Omit<SidebarView, "filters">> & { filters?: Partial<SidebarView["filters"]> } = {}): SidebarView {
  return {
    ...DEFAULT_SIDEBAR_VIEW,
    ...patch,
    filters: { ...EMPTY_SIDEBAR_FILTERS, ...patch.filters },
  };
}

function flatEntries(groups: readonly SidebarGroup[]): SidebarEntry[] {
  return groups.flatMap((g) => g.entries);
}

function session(tabId: string, patch: Partial<SessionSummary> = {}): SessionSummary {
  return {
    tabId,
    sessionId: null,
    lineageDir: `lineage-${tabId}`,
    projectCwd: "/a",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    launchedAt: "2026-08-19T12:00:00.000Z",
    mode: "rpc-ui",
    model: null,
    thinkingLevel: null,
    agentMode: "build",
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    advisor: false,
    advisorModel: null,
    subagentModels: null,
    proposedPlans: [],
    autoTitled: false,
    snoozed: false,
    snoozedUntilMs: null,
    reminderAtMs: null,
    pinnedAtMs: null,
    settledAtMs: (patch.live ?? "live") === "live" ? null : 1_000,
    heldPrompt: null,
    scheduledPrompt: null,
    routine: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: null,
    cachedModified: null,
    title: `Session ${tabId}`,
    status: null,
    live: "live",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
    ...patch,
  };
}

function group(
  path: string,
  name: string,
  sessions: SessionSummary[],
  identity: { repositoryKey?: string | null; icon?: ProjectIcon | null } = {},
): ProjectGroup {
  return {
    project: {
      path,
      name,
      addedAt: "t",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      repositoryKey: identity.repositoryKey ?? null,
      icon: identity.icon ?? null,
    },
    sessions,
  };
}

function ids(entries: readonly SidebarEntry[] | readonly SidebarGroup[]): string[] {
  if (entries.length === 0) return [];
  const first = entries[0]!;
  if ("entries" in first) {
    return (entries as readonly SidebarGroup[]).flatMap((g) => g.entries.map((e) => e.session.tabId));
  }
  return (entries as readonly SidebarEntry[]).map((entry) => entry.session.tabId);
}

describe("buildSidebarLists", () => {
  it("puts live sessions in active and every other liveness in settled", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("live"),
          session("dormant", { live: "dormant" }),
          session("archived", { live: "archived" }),
          session("missing", { live: "missing" }),
        ]),
      ],
    });

    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);

    expect(ids(lists.active)).toEqual(["live"]);
    expect(ids(lists.settled)).toEqual(["dormant", "archived", "missing"]);
    expect(lists.counts).toEqual({ active: 1, working: 0, settled: 3, total: 4 });
  });

  it("orders project sessions, chats, and remote sessions together by open order", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("local-old", { launchedAt: "2026-08-19T10:00:00.000Z" }),
          // Activity does not reorder: newest cachedModified, oldest open.
          session("local-stale-but-active", {
            launchedAt: "2026-08-19T09:00:00.000Z",
            cachedModified: "2026-08-19T23:00:00.000Z",
          }),
          session("garbled", { launchedAt: "not a date" }),
        ]),
      ],
      chats: [
        session("chat", { projectCwd: "/chats", chat: true, launchedAt: "2026-08-19T14:00:00.000Z" }),
        session("tie-local", { chat: true, launchedAt: "2026-08-19T11:00:00.000Z" }),
      ],
      remoteInstances: [
        remoteInstance({
          projects: [
            group("/r", "remote", [
              session("remote", { launchedAt: "2026-08-19T12:30:00.000Z" }),
              session("tie-remote", { launchedAt: "2026-08-19T11:00:00.000Z" }),
            ]),
          ],
        }),
      ],
    });

    const { active } = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);

    expect(ids(active)).toEqual([
      "chat",
      "remote",
      // Equal opens keep build order: local chats before remote sessions.
      "tie-local",
      "tie-remote",
      "local-old",
      "local-stale-but-active",
      "garbled",
    ]);
  });

  it("labels entries with their project name, or null for a chat, and their host", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("p")])],
      chats: [session("c", { chat: true })],
      remoteInstances: [
        remoteInstance({ id: "inst-1", nickname: "box-a", projects: [group("/r", "remote", [session("r")])] }),
      ],
    });

    const { active } = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);

    expect(
      flatEntries(active).map(({ session: s, instanceId, nickname, project, reachable }) => ({
        id: s.tabId,
        instanceId,
        nickname,
        projectName: project?.name ?? null,
        reachable,
      })),
    ).toEqual([
      { id: "p", instanceId: null, nickname: null, projectName: "alpha", reachable: true },
      { id: "c", instanceId: null, nickname: null, projectName: null, reachable: true },
      { id: "r", instanceId: "inst-1", nickname: "box-a", projectName: "remote", reachable: true },
    ]);
  });

  it("faces share the quick-open identity", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [session("local")], {
          repositoryKey: "acme/alpha",
          icon: { source: "custom", dataUrl: "data:x" },
        }),
        group("/k", "keyless", [session("keyless", { projectCwd: "/k" })]),
      ],
      remoteInstances: [
        remoteInstance({
          id: "inst-1",
          projects: [group("/r/alpha", "alpha", [session("remote")], { repositoryKey: "acme/alpha" })],
        }),
      ],
    });

    const active = flatEntries(buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW).active);
    const face = (id: string) => active.find((e) => e.session.tabId === id)?.project;

    // One repository, one hue and one icon across machines: the remote
    // checkout without an icon borrows its local twin's.
    expect(face("local")).toEqual({ name: "alpha", seed: "repo:acme/alpha", icon: "data:x" });
    expect(face("remote")).toEqual({ name: "alpha", seed: "repo:acme/alpha", icon: "data:x" });
    expect(face("keyless")).toEqual({
      name: "keyless",
      seed: projectIdentitySeed({ repositoryKey: null, instanceId: null, projectCwd: "/k" }),
      icon: null,
    });
  });

  it("filters on title, plan title, project name, and nickname", () => {
    const plan: PlanImplementationSource = {
      sourceTabId: "gone",
      planTitle: "Refactor Parser",
      planFilePath: "local://plans/gone.md",
    };
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("by-title", { title: "Fix auth bug" }),
          session("by-plan", { planImplementationSource: plan }),
        ]),
        group("/b", "Beta Project", [session("by-project")]),
      ],
      chats: [session("chat", { chat: true, title: "Quarterly notes" })],
      remoteInstances: [
        remoteInstance({ nickname: "gpu-box", projects: [group("/r", "remote", [session("by-nick")])] }),
      ],
    });

    const pick = (query: string): string[] => ids(buildSidebarLists(state, view({ query })).active);

    expect(pick("  AUTH ")).toEqual(["by-title"]);
    expect(pick("parser")).toEqual(["by-plan"]);
    expect(pick("beta")).toEqual(["by-project"]);
    expect(pick("GPU")).toEqual(["by-nick"]);
    expect(pick("zzz")).toEqual([]);
    expect(pick("   ")).toHaveLength(5);
  });

  it("excludes self instances and marks non-joined instances unreachable", () => {
    const state = backendState({
      remoteInstances: [
        remoteInstance({ id: "self", status: "self", projects: [group("/s", "self", [session("mine")])] }),
        remoteInstance({
          id: "down",
          status: "unreachable",
          projects: [group("/d", "down", [session("down-live"), session("down-old", { live: "dormant" })])],
        }),
        remoteInstance({ id: "up", status: "joined", projects: [group("/u", "up", [session("up-live")])] }),
      ],
    });

    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    const all = [...flatEntries(lists.active), ...flatEntries(lists.settled)];

    expect(ids(all)).not.toContain("mine");
    expect(Object.fromEntries(all.map((e) => [e.session.tabId, e.reachable]))).toEqual({
      "down-live": false,
      "down-old": false,
      "up-live": true,
    });
  });

  it("resolves a live implementation's settled planning source", () => {
    const plan = session("plan", {
      live: "dormant",
      cachedModified: "2026-08-19T09:00:00.000Z",
    });
    const implementation = session("impl", {
      planImplementationSource: {
        sourceTabId: "plan",
        planTitle: "Ship it",
        planFilePath: "local://plans/plan.md",
      },
    });
    const state = backendState({ projects: [group("/a", "alpha", [implementation, plan])] });

    // The query hides the plan row, but resolution ran over the full set.
    const lists = buildSidebarLists(state, view({ query: "ship" }));

    expect(ids(lists.active)).toEqual(["impl"]);
    expect(flatEntries(lists.active)[0]!.handoff.source).toBe(plan);
    expect(flatEntries(buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW).settled)[0]!.handoff.hasDescendants).toBe(true);
  });
});

describe("Working and Snoozed sections (issue #935)", () => {
  it("puts a live session with a running turn in working, not active", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("idle"), session("busy", { turnRunning: true })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["idle"]);
    expect(ids(lists.working)).toEqual(["busy"]);
  });

  it("never puts a terminal (pty) session in working", () => {
    // A PTY raises no rpc turn latch, so it reads as not in a turn.
    const state = backendState({
      projects: [group("/a", "alpha", [session("pty", { mode: "pty" })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["pty"]);
    expect(lists.working).toEqual([]);
  });

  it("parks a snoozed live in-turn session in snoozed, outranking working", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("busy", { turnRunning: true, snoozed: true })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.snoozed)).toEqual(["busy"]);
    expect(lists.working).toEqual([]);
    expect(lists.active).toEqual([]);
  });

  it("parks a snoozed dormant session in snoozed, not settled", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("dormant", { live: "dormant", snoozed: true })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.snoozed)).toEqual(["dormant"]);
    expect(lists.settled).toEqual([]);
  });

  it("always partitions snoozed sessions into snoozed with no opt-in setting (#1323)", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("idle", { snoozed: true }),
          session("busy", { turnRunning: true, snoozed: true }),
          session("dormant", { live: "dormant", snoozed: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.snoozed)).toEqual(["idle", "busy", "dormant"]);
    expect(lists.active).toEqual([]);
    expect(lists.working).toEqual([]);
    expect(lists.settled).toEqual([]);
  });

  it("orders working and snoozed newest open first", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("w-old", { turnRunning: true, launchedAt: "2026-08-19T10:00:00.000Z" }),
          session("w-new", { turnRunning: true, launchedAt: "2026-08-19T12:00:00.000Z" }),
          session("s-old", { snoozed: true, launchedAt: "2026-08-19T09:00:00.000Z" }),
          session("s-new", { snoozed: true, launchedAt: "2026-08-19T11:00:00.000Z" }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.working)).toEqual(["w-new", "w-old"]);
    expect(ids(lists.snoozed)).toEqual(["s-new", "s-old"]);
  });

  it("returns a query match in its snoozed section", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("parked", { snoozed: true, title: "Parked plan" })])],
    });
    const lists = buildSidebarLists(state, view({ query: "parked" }));
    expect(ids(lists.snoozed)).toEqual(["parked"]);
    expect(lists.active).toEqual([]);
  });

  it("puts an in-turn session awaiting a human answer in active, not working (issue #944)", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("busy", { turnRunning: true }),
          session("asking", { turnRunning: true, awaitingHumanAnswer: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["asking"]);
    expect(ids(lists.working)).toEqual(["busy"]);
  });

  it("puts an in-turn session with a pending plan in active even without the answer level (older host)", () => {
    const pendingPlan = {
      title: "Pending plan",
      planFilePath: "local://plan.md",
      planAbsPath: null,
      frameId: "pending",
      proposedAt: "2026-10-26T10:00:00.000Z",
    };
    const state = backendState({
      projects: [group("/a", "alpha", [session("plan", { turnRunning: true, pendingPlan })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["plan"]);
    expect(lists.working).toEqual([]);
  });

  it("keeps a snoozed session awaiting an answer in snoozed", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("parked", { turnRunning: true, awaitingHumanAnswer: true, snoozed: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.snoozed)).toEqual(["parked"]);
    expect(lists.active).toEqual([]);
    expect(lists.working).toEqual([]);
  });
});

describe("background work in flight (issue #1026)", () => {
  it("moves a live session with background work but no running turn into working", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("bg", { turnRunning: false })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW, { backgroundWorkTabIds: new Set(["bg"]) });
    expect(ids(lists.working)).toEqual(["bg"]);
    expect(lists.active).toEqual([]);
  });

  it("keeps a background-work row awaiting a human answer in active, not working", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("bg-asking", { turnRunning: false, awaitingHumanAnswer: true })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW, { backgroundWorkTabIds: new Set(["bg-asking"]) });
    expect(ids(lists.active)).toEqual(["bg-asking"]);
    expect(lists.working).toEqual([]);
  });

  it("keeps a background-work row with a pending plan in active, not working", () => {
    const pendingPlan = {
      title: "Pending plan",
      planFilePath: "local://plan.md",
      planAbsPath: null,
      frameId: "pending",
      proposedAt: "2026-10-26T10:00:00.000Z",
    };
    const state = backendState({
      projects: [group("/a", "alpha", [session("bg-plan", { turnRunning: false, pendingPlan })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW, { backgroundWorkTabIds: new Set(["bg-plan"]) });
    expect(ids(lists.active)).toEqual(["bg-plan"]);
    expect(lists.working).toEqual([]);
  });

  it("pin and snooze outrank background work", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("bg-pin", { turnRunning: false, pinnedAtMs: 1_000 }),
          session("bg-snoozed", { turnRunning: false, snoozed: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW, {
      backgroundWorkTabIds: new Set(["bg-pin", "bg-snoozed"]),
    });
    expect(ids(lists.pinned)).toEqual(["bg-pin"]);
    expect(ids(lists.snoozed)).toEqual(["bg-snoozed"]);
    expect(lists.working).toEqual([]);
  });

  it("a tab absent from the set is unaffected", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("idle", { turnRunning: false })])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["idle"]);
    expect(lists.working).toEqual([]);
  });
});

describe("Pinned group (issue #981)", () => {
  it("places a snoozed pinned session in Snoozed while keeping un-snoozed pinned rows in Pinned (#1323)", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("idle"),
          session("late-pin", { pinnedAtMs: 2_000, launchedAt: "2026-08-19T09:00:00.000Z" }),
          session("busy-pin", { pinnedAtMs: 1_000, turnRunning: true, launchedAt: "2026-08-19T12:00:00.000Z" }),
          session("snoozed-pin", { pinnedAtMs: 3_000, snoozed: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.pinned)).toEqual(["busy-pin", "late-pin"]);
    expect(ids(lists.active)).toEqual(["idle"]);
    expect(lists.working).toEqual([]);
    expect(ids(lists.snoozed)).toEqual(["snoozed-pin"]);
  });

  it("files a settled pinned session under settled, or snoozed when also snoozed", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("gone", { pinnedAtMs: 1_000, live: "dormant" }),
          session("parked", { pinnedAtMs: 2_000, live: "dormant", snoozed: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(lists.pinned).toEqual([]);
    expect(ids(lists.settled)).toEqual(["gone"]);
    expect(ids(lists.snoozed)).toEqual(["parked"]);
  });

  it("reads an older remote host's absent pinnedAtMs as unpinned", () => {
    const legacy = session("old-host", { turnRunning: true }) as Partial<SessionSummary>;
    delete legacy.pinnedAtMs;
    const state = backendState({
      projects: [group("/a", "alpha", [legacy as SessionSummary])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(lists.pinned).toEqual([]);
    expect(ids(lists.working)).toEqual(["old-host"]);
  });
});

describe("settledAtMs persistence across restarts and reboots (issue #1137)", () => {
  it("keeps dormant unsettled sessions in active and pinned instead of dropping them into settled", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("restarted-active", { live: "dormant", settledAtMs: null }),
          session("restarted-pinned", { live: "dormant", settledAtMs: null, pinnedAtMs: 1_000 }),
          session("deliberately-settled", { live: "dormant", settledAtMs: 2_000 }),
          session("archived-unsettled", { live: "archived", settledAtMs: null }),
          session("missing-unsettled", { live: "missing", settledAtMs: null }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.pinned)).toEqual(["restarted-pinned"]);
    expect(ids(lists.active)).toEqual(["restarted-active"]);
    expect(ids(lists.settled)).toEqual(["deliberately-settled", "archived-unsettled", "missing-unsettled"]);
  });

  it("falls back to live !== 'live' when settledAtMs is undefined on an older remote host", () => {
    const legacyDormant = session("legacy-dormant", { live: "dormant" }) as Partial<SessionSummary>;
    delete legacyDormant.settledAtMs;
    const state = backendState({
      projects: [group("/a", "alpha", [legacyDormant as SessionSummary])],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(lists.active).toEqual([]);
    expect(ids(lists.settled)).toEqual(["legacy-dormant"]);
  });
});

describe("Routine runs (ADR-0100, issue #1261)", () => {
  const routine = {
    id: "r".repeat(22),
    name: "Morning overview",
    approvalEntries: {},
    deniedBuiltins: [],
    warnCostUsd: 2,
    maxCostUsd: 5,
  };
  const all = (lists: ReturnType<typeof buildSidebarLists>): string[] => [
    ...ids(lists.pinned),
    ...ids(lists.active),
    ...ids(lists.working),
    ...ids(lists.snoozed),
    ...ids(lists.settled),
  ];

  it("files a local routine run into no section, whatever its state, while coding sessions stay", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("coding"),
          session("run-idle", { routine }),
          session("run-working", { routine, turnRunning: true }),
          session("run-pinned", { routine, pinnedAtMs: 5 }),
          session("run-snoozed", { routine, snoozed: true }),
          session("run-settled", { routine, live: "dormant" }),
        ]),
      ],
      chats: [session("run-chat", { routine, chat: true })],
    });
    expect(all(buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW))).toEqual(["coding"]);
  });

  it("excludes a joined instance's routine runs from every sidebar section (#1304)", () => {
    const state = backendState({
      remoteInstances: [
        remoteInstance({
          projects: [
            group("/r", "remote", [
              session("remote-coding"),
              session("remote-run-idle", { routine }),
              session("remote-run-working", { routine, turnRunning: true }),
              session("remote-run-pinned", { routine, pinnedAtMs: 5 }),
              session("remote-run-snoozed", { routine, snoozed: true }),
              session("remote-run-settled", { routine, live: "dormant" }),
            ]),
          ],
        }),
      ],
    });
    expect(all(buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW))).toEqual(["remote-coding"]);
  });

  it("surfaces a joined remote routine run awaiting approval in the attention stack and omits unreachable or non-waiting ones (#1304)", () => {
    const state = backendState({
      remoteInstances: [
        remoteInstance({
          id: "inst-fw",
          nickname: "FW-Desktop",
          status: "joined",
          projects: [
            group("/r", "omp-ui", [
              session("remote-wait", { routine, live: "live", awaitingHumanAnswer: true }),
              session("remote-idle", { routine, live: "live", awaitingHumanAnswer: false }),
              session("remote-dormant-wait", { routine, live: "dormant", awaitingHumanAnswer: true }),
            ]),
          ],
        }),
        remoteInstance({
          id: "inst-off",
          nickname: "Offline-Box",
          status: "unreachable",
          projects: [
            group("/r", "omp-ui", [
              session("offline-wait", { routine, live: "live", awaitingHumanAnswer: true }),
            ]),
          ],
        }),
      ],
    });
    const derive = (s: SessionSummary): string =>
      s.live === "live" && s.awaitingHumanAnswer === true ? "awaiting-answer" : s.live;
    const entries = buildAttentionEntries(state, {}, derive);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      state: "awaiting-answer",
      entry: {
        instanceId: "inst-fw",
        nickname: "FW-Desktop",
        session: { tabId: "remote-wait" },
      },
    });
  });

  it("excludes finished, working, errored, stalled, snoozed, and settled routine runs even when marked unread (#1305, #1465)", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("run-ready", { routine, live: "live", settledAtMs: null }),
          session("run-grace", { routine, live: "live", settledAtMs: null }),
          session("run-settled", { routine, live: "dormant", settledAtMs: 100 }),
          session("run-working", { routine, live: "live", turnRunning: true }),
          session("run-error", { routine, live: "live" }),
          session("run-stalled", { routine, live: "live" }),
          session("run-snoozed-wait", { routine, live: "live", snoozed: true, awaitingHumanAnswer: true }),
          session("coding-ready", { live: "live" }),
        ]),
      ],
    });
    const mark = { atMs: 10, snippet: "done" };
    const derivedByTab: Record<string, string> = {
      "run-ready": "ready",
      "run-grace": "live",
      "run-settled": "dormant",
      "run-working": "working",
      "run-error": "error",
      "run-stalled": "stalled",
      "run-snoozed-wait": "awaiting-answer",
      "coding-ready": "ready",
    };
    const derive = (s: SessionSummary): string => derivedByTab[s.tabId] ?? s.live;
    const marked = buildAttentionEntries(
      state,
      {
        "run-ready": mark,
        "run-grace": mark,
        "run-settled": mark,
        "run-working": mark,
        "run-error": mark,
        "run-stalled": mark,
        "run-snoozed-wait": mark,
        "coding-ready": mark,
      },
      derive,
    );
    expect(marked.map((a) => [a.entry.session.tabId, a.state])).toEqual([["coding-ready", "ready"]]);
    expect(buildAttentionEntries(state, {}, derive)).toEqual([]);
  });

  it("surfaces live local and joined-remote routine runs in awaiting-answer (approval, pendingPlan, or dialog) with snippet: null", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("run-approval", { routine, live: "live", awaitingHumanAnswer: true, launchedAt: "2026-11-30T10:00:00.000Z" }),
          session("run-plan", { routine, live: "live", awaitingHumanAnswer: false, launchedAt: "2026-11-30T10:01:00.000Z" }),
          session("run-dialog", { routine, live: "live", awaitingHumanAnswer: false, launchedAt: "2026-11-30T10:02:00.000Z" }),
          session("coding", { awaitingHumanAnswer: true }),
        ]),
      ],
      remoteInstances: [
        remoteInstance({
          id: "inst-fw",
          nickname: "FW-Desktop",
          status: "joined",
          projects: [
            group("/r", "omp-ui", [
              session("remote-plan", { routine, live: "live", awaitingHumanAnswer: false, launchedAt: "2026-11-30T10:03:00.000Z" }),
              session("remote-ready", { routine, live: "live", awaitingHumanAnswer: false, launchedAt: "2026-11-30T10:04:00.000Z" }),
            ]),
          ],
        }),
      ],
    });
    const waitingIds: Record<string, true> = {
      "run-approval": true,
      "run-plan": true,
      "run-dialog": true,
      coding: true,
      "remote-plan": true,
    };
    const derive = (s: SessionSummary): string => (waitingIds[s.tabId] ? "awaiting-answer" : "ready");
    const entries = buildAttentionEntries(
      state,
      { "run-approval": { atMs: 999, snippet: "leaked text" } },
      derive,
    );
    expect(entries.map((a) => [a.entry.session.tabId, a.state, a.mark.snippet, a.entry.instanceId])).toEqual([
      ["remote-plan", "awaiting-answer", null, "inst-fw"],
      ["run-dialog", "awaiting-answer", null, null],
      ["run-plan", "awaiting-answer", null, null],
      ["run-approval", "awaiting-answer", null, null],
    ]);
  });
});

describe("Snooze reminders in Attention stack (issue #1323)", () => {
  it("surfaces local and joined-remote dormant unsettled rows with reminderAtMs, suppresses duplicate rows, and hides snoozed/settled ones", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("local-due", { live: "dormant", settledAtMs: null, reminderAtMs: 5_000 }),
          session("local-snoozed", { live: "dormant", settledAtMs: null, snoozed: true, reminderAtMs: 6_000 }),
          session("local-settled", { live: "dormant", settledAtMs: 1_000, reminderAtMs: 7_000 }),
        ]),
      ],
      remoteInstances: [
        remoteInstance({
          id: "inst-r",
          nickname: "Remote-Box",
          status: "joined",
          projects: [
            group("/r", "beta", [
              session("remote-due", { live: "dormant", settledAtMs: null, reminderAtMs: 8_000 }),
            ]),
          ],
        }),
      ],
    });
    const entries = buildAttentionEntries(state, {}, (s) => s.live);
    expect(entries.map((a) => [a.entry.session.tabId, a.state, a.entry.instanceId])).toEqual([
      ["remote-due", "reminder", "inst-r"],
      ["local-due", "reminder", null],
    ]);

    const suppress = new Set(entries.map((a) => a.entry.session.tabId));
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW, { suppressTabIds: suppress });
    expect(ids(lists.active)).toEqual([]);
    expect(ids(lists.snoozed)).toEqual(["local-snoozed"]);
    expect(ids(lists.settled)).toEqual(["local-settled"]);
  });
});

describe("Swarm workers (ADR-0103, issue #1492)", () => {
  const coordSwarm = {
    swarmId: "sw-1",
    role: "coordinator" as const,
    handle: "coordinator",
    group: null,
    coordinatorTabId: "tab-coord",
  };
  const workerSwarm = {
    swarmId: "sw-1",
    role: "worker" as const,
    handle: "parser",
    group: "fix",
    coordinatorTabId: "tab-coord",
  };
  const verifierSwarm = {
    swarmId: "sw-1",
    role: "verifier" as const,
    handle: "verifier",
    group: null,
    coordinatorTabId: "tab-coord",
  };

  it("omits non-coordinator swarm workers from all top-level sidebar sections while keeping the coordinator", () => {
    const state = backendState({
      swarmEnabled: true,
      projects: [
        group("/repo", "omp-ui", [
          session("tab-coord", { live: "live", swarm: coordSwarm, launchedAt: "2026-12-01T10:00:00.000Z" }),
          session("tab-worker", { live: "live", turnRunning: true, swarm: workerSwarm, launchedAt: "2026-12-01T10:01:00.000Z" }),
          session("tab-verifier", { live: "dormant", settledAtMs: null, swarm: verifierSwarm, launchedAt: "2026-12-01T10:02:00.000Z" }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.active)).toEqual(["tab-coord"]);
    expect(ids(lists.working)).toEqual([]);
    expect(ids(lists.pinned)).toEqual([]);
    expect(ids(lists.snoozed)).toEqual([]);
    expect(ids(lists.settled)).toEqual([]);
  });

  it("surfaces swarm workers in Attention stack ONLY when live and awaiting-answer", () => {
    const state = backendState({
      swarmEnabled: true,
      projects: [
        group("/repo", "omp-ui", [
          session("tab-coord", { live: "live", swarm: coordSwarm, launchedAt: "2026-12-01T10:00:00.000Z" }),
          session("tab-worker-ask", { live: "live", awaitingHumanAnswer: true, swarm: workerSwarm, launchedAt: "2026-12-01T10:01:00.000Z" }),
          session("tab-worker-ready", { live: "live", awaitingHumanAnswer: false, swarm: verifierSwarm, launchedAt: "2026-12-01T10:02:00.000Z" }),
          session("tab-worker-dormant", { live: "dormant", awaitingHumanAnswer: true, swarm: workerSwarm, launchedAt: "2026-12-01T10:03:00.000Z" }),
        ]),
      ],
    });
    const derive = (s: SessionSummary) => (s.awaitingHumanAnswer ? "awaiting-answer" : "ready");
    const entries = buildAttentionEntries(
      state,
      { "tab-worker-ready": { atMs: 9_999, snippet: "finished" } },
      derive,
    );
    expect(entries.map((a) => [a.entry.session.tabId, a.state])).toEqual([
      ["tab-worker-ask", "awaiting-answer"],
    ]);
  });
});

describe("Swarm attention and working placement (ADR-0103, swarm-working slice)", () => {
  const coordSwarm = {
    swarmId: "sw-att",
    role: "coordinator" as const,
    handle: "coordinator",
    group: null,
    coordinatorTabId: "coord-tab",
  };
  function swarmSummary(patch: Partial<SwarmSummary> = {}): SwarmSummary {
    return {
      swarmId: "sw-att",
      title: "Working swarm",
      projectCwd: "/repo",
      coordinatorTabId: "coord-tab",
      status: "active",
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
      closedAtMs: null,
      ...patch,
    };
  }

  it("files an unpinned coordinator with swarmWorking: true in working", () => {
    const state = backendState({
      swarmEnabled: true,
      swarms: [swarmSummary()],
      projects: [
        group("/repo", "omp-ui", [
          session("coord-tab", { swarm: coordSwarm, swarmWorking: true }),
        ]),
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.working)).toEqual(["coord-tab"]);
    expect(ids(lists.active)).toEqual([]);
  });

  it("surfaces an active local swarm coordinator in awaiting-answer without an unread mark", () => {
    const state = backendState({
      swarmEnabled: true,
      swarms: [swarmSummary()],
      projects: [
        group("/repo", "omp-ui", [
          session("coord-tab", {
            swarm: coordSwarm,
            awaitingHumanAnswer: true,
            launchedAt: "2026-12-01T10:00:00.000Z",
          }),
        ]),
      ],
    });
    const entries = buildAttentionEntries(state, {}, (s) =>
      s.awaitingHumanAnswer === true ? "awaiting-answer" : "ready",
    );
    expect(entries.map((a) => [a.entry.session.tabId, a.state, a.mark.snippet])).toEqual([
      ["coord-tab", "awaiting-answer", null],
    ]);
  });

  it("surfaces an active joined-remote swarm coordinator in awaiting-answer without a mark, and omits closed-swarm or non-awaiting ones", () => {
    const state = backendState({
      swarmEnabled: true,
      remoteInstances: [
        remoteInstance({
          id: "inst-sw",
          nickname: "Swarm-Box",
          status: "joined",
          swarms: [swarmSummary(), swarmSummary({ swarmId: "sw-done", status: "closed", closeReason: "completed" })],
          projects: [
            group("/r", "beta", [
              session("remote-coord", {
                swarm: coordSwarm,
                awaitingHumanAnswer: true,
                launchedAt: "2026-12-01T10:00:00.000Z",
              }),
              session("remote-coord-ready", {
                swarm: coordSwarm,
                awaitingHumanAnswer: false,
                launchedAt: "2026-12-01T10:01:00.000Z",
              }),
              session("remote-coord-closed", {
                swarm: { ...coordSwarm, swarmId: "sw-done" },
                awaitingHumanAnswer: true,
                launchedAt: "2026-12-01T10:02:00.000Z",
              }),
            ]),
          ],
        }),
      ],
    });
    const entries = buildAttentionEntries(state, {}, (s) =>
      s.awaitingHumanAnswer === true ? "awaiting-answer" : "ready",
    );
    expect(entries.map((a) => [a.entry.session.tabId, a.state, a.entry.instanceId])).toEqual([
      ["remote-coord", "awaiting-answer", "inst-sw"],
    ]);
  });

  it("changes sidebarListsSignature when a swarm flips status", () => {
    const state = backendState({
      swarmEnabled: true,
      swarms: [swarmSummary({ status: "active" })],
      projects: [group("/repo", "omp-ui", [session("coord-tab", { swarm: coordSwarm })])],
    });
    const flipped = backendState({
      swarmEnabled: true,
      swarms: [swarmSummary({ status: "closed", closeReason: "completed" })],
      projects: [group("/repo", "omp-ui", [session("coord-tab", { swarm: coordSwarm })])],
    });
    const sig = (s: typeof state) => sidebarListsSignature(s, EMPTY_SET);
    expect(sig(state)).not.toEqual(sig(flipped));

    const remoteA = backendState({
      remoteInstances: [remoteInstance({ id: "inst-sw", swarms: [swarmSummary({ status: "active" })] })],
    });
    const remoteB = backendState({
      remoteInstances: [remoteInstance({ id: "inst-sw", swarms: [swarmSummary({ status: "paused" })] })],
    });
    expect(sig(remoteA)).not.toEqual(sig(remoteB));
  });
});

describe("Linked plan-to-build review sidebar nesting and attention (issue #1690)", () => {
  it("hides nested planners from top-level lists, keeps live and post-restart dormant builders in Working via planReviewWorking, and surfaces nested planner in Attention only when awaiting-answer", () => {
    const builder = session("builder-tab", {
      live: "dormant",
      settledAtMs: null,
      turnRunning: false,
      planReviewWorking: true,
      planReview: { linkId: "link-1", role: "builder", partnerTabId: "planner-tab" },
      launchedAt: "2026-12-10T10:01:00.000Z",
    });
    const planner = session("planner-tab", {
      live: "live",
      turnRunning: true,
      awaitingHumanAnswer: false,
      planReview: { linkId: "link-1", role: "planner", partnerTabId: "builder-tab" },
      launchedAt: "2026-12-10T10:00:00.000Z",
    });
    const state = backendState({
      projects: [group("/repo", "omp-ui", [planner, builder])],
      planReviews: [
        {
          linkId: "link-1",
          plannerTabId: "planner-tab",
          builderTabId: "builder-tab",
          planTitle: "Plan",
          planFilePath: "local://plan.html",
          phase: "reviewing",
          exchanges: 1,
          maxExchanges: 5,
          reason: null,
          verdictSummary: null,
          updatedAt: "2026-12-10T10:01:00.000Z",
        },
      ],
    });
    const lists = buildSidebarLists(state, DEFAULT_SIDEBAR_VIEW);
    expect(ids(lists.working)).toEqual(["builder-tab"]);
    expect(lists.active).toEqual([]);
    expect(lists.settled).toEqual([]);

    // Live builder with planReviewWorking: true also stays in Working
    const liveState = backendState({
      projects: [group("/repo", "omp-ui", [planner, { ...builder, live: "live" }])],
      planReviews: state.planReviews,
    });
    const liveLists = buildSidebarLists(liveState, DEFAULT_SIDEBAR_VIEW);
    expect(ids(liveLists.working)).toEqual(["builder-tab"]);
    expect(liveLists.active).toEqual([]);
    expect(liveLists.settled).toEqual([]);

    // Nested planner not awaiting human answer does NOT join Attention stack
    const attNone = buildAttentionEntries(state, {}, (s) =>
      s.awaitingHumanAnswer ? "awaiting-answer" : "working",
    );
    expect(attNone).toEqual([]);

    // Nested planner awaiting human answer DOES join Attention stack
    const waitingState = backendState({
      projects: [
        group("/repo", "omp-ui", [
          { ...planner, awaitingHumanAnswer: true },
          { ...builder, planReviewWorking: false },
        ]),
      ],
    });
    const attWait = buildAttentionEntries(waitingState, {}, (s) =>
      s.awaitingHumanAnswer ? "awaiting-answer" : "ready",
    );
    expect(attWait.map((a) => [a.entry.session.tabId, a.state])).toEqual([
      ["planner-tab", "awaiting-answer"],
    ]);
  });
});

describe("Sidebar view controls: filters, sort, and group-by (#1807)", () => {
  const pr = (
    state: "open" | "draft" | "merged" | "closed",
    checks: "passing" | "failing" | "pending" | null = "passing",
  ) => ({
    number: 42,
    url: "https://github.com/acme/repo/pull/42",
    state,
    checks,
    ...(state === "merged" ? { mergedAtMs: 1_000 } : {}),
  });

  const allIds = (lists: ReturnType<typeof buildSidebarLists>): string[] => [
    ...ids(lists.pinned),
    ...ids(lists.active),
    ...ids(lists.working),
    ...ids(lists.snoozed),
    ...ids(lists.settled),
  ];

  it("evaluates State facet across host levels, backgroundWork, swarm, planReview, stalled/error, and archived/missing", () => {
    const pendingPlan = {
      title: "Plan",
      planFilePath: "local://plan.md",
      planAbsPath: null,
      frameId: "f1",
      proposedAt: "2026-12-18T10:00:00.000Z",
    };
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("s-ready", { live: "live" }),
          session("s-turn", { live: "live", turnRunning: true }),
          session("s-bg", { live: "live" }),
          session("s-swarm", { live: "live", swarmWorking: true }),
          session("s-planrev", { live: "live", planReviewWorking: true }),
          session("s-ask", { live: "live", awaitingHumanAnswer: true }),
          session("s-plan", { live: "live", pendingPlan }),
          session("s-stalled", { live: "live", streamStalled: true }),
          session("s-error", { live: "live" }),
          session("s-dormant", { live: "dormant", settledAtMs: 1_000 }),
          session("s-archived", { live: "archived" }),
          session("s-missing", { live: "missing" }),
        ]),
      ],
    });
    const opts = {
      backgroundWorkTabIds: new Set(["s-bg"]),
      derivedStateByTabId: new Map([
        ["s-stalled", "stalled" as const],
        ["s-error", "error" as const],
      ]),
    };

    expect(allIds(buildSidebarLists(state, view({ filters: { state: ["needs-you"] } }), opts))).toEqual([
      "s-ask",
      "s-plan",
      "s-stalled",
      "s-error",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { state: ["working"] } }), opts))).toEqual([
      "s-turn",
      "s-bg",
      "s-swarm",
      "s-planrev",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { state: ["ready"] } }), opts))).toEqual(["s-ready"]);
    expect(allIds(buildSidebarLists(state, view({ filters: { state: ["dormant"] } }), opts))).toEqual([
      "s-dormant",
      "s-archived",
      "s-missing",
    ]);
    // OR within State facet.
    expect(allIds(buildSidebarLists(state, view({ filters: { state: ["ready", "dormant"] } }), opts))).toEqual([
      "s-ready",
      "s-dormant",
      "s-archived",
      "s-missing",
    ]);
  });

  it("evaluates Kind 3-way partition, Flags AND intersection, and Linked PR OR against pullRequests[0]", () => {
    const worktree = { path: "/wt", branch: "feat/a", base: "main", createdAt: "2026-12-18T00:00:00.000Z" };
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("wt-fail", { worktree, pullRequests: [pr("open", "failing"), pr("merged", "passing")] }),
          session("wt-pass", { worktree, pullRequests: [pr("open", "passing")] }),
          session("wt-pin-priv", { worktree, pinnedAtMs: 100, private: true, forkSourceTabId: "orig" }),
          session("term", { mode: "pty" }),
          session("draft-fail", { pullRequests: [pr("draft", "failing")] }),
          session("merged-pr", { pullRequests: [pr("merged", "failing")] }),
        ]),
      ],
      chats: [session("chat-1", { chat: true })],
    });

    // Kind 3-way partition: native excludes chat and pty.
    expect(allIds(buildSidebarLists(state, view({ filters: { kind: ["native"] } })))).toEqual([
      "wt-pin-priv",
      "wt-fail",
      "wt-pass",
      "draft-fail",
      "merged-pr",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { kind: ["terminal"] } })))).toEqual(["term"]);
    expect(allIds(buildSidebarLists(state, view({ filters: { kind: ["chat"] } })))).toEqual(["chat-1"]);

    // Flags combine with AND; facets combine with AND (worktree + PR: CI failing).
    expect(
      allIds(buildSidebarLists(state, view({ filters: { flags: ["worktree"], pr: ["failing"] } }))),
    ).toEqual(["wt-fail"]);
    expect(
      allIds(buildSidebarLists(state, view({ filters: { flags: ["worktree", "pinned", "private", "fork"] } }))),
    ).toEqual(["wt-pin-priv"]);

    // Merged PR with failing checks does NOT match CI failing (mirrors pullRequestFace).
    expect(allIds(buildSidebarLists(state, view({ filters: { pr: ["failing"] } })))).toEqual([
      "wt-fail",
      "draft-fail",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { pr: ["merged", "draft"] } })))).toEqual([
      "draft-fail",
      "merged-pr",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { pr: ["any"] } })))).toEqual([
      "wt-fail",
      "wt-pass",
      "draft-fail",
      "merged-pr",
    ]);
  });

  it("merges local, remote, and ephemeral checkouts of the same repository under one Project seed and isolates Chats", () => {
    const state = backendState({
      projects: [
        group("/local/omp", "omp-ui", [session("s-local")], { repositoryKey: "lankford/omp-ui" }),
        group("/local/other", "other", [session("s-other", { projectCwd: "/local/other" })]),
      ],
      chats: [session("s-chat", { chat: true })],
      remoteInstances: [
        remoteInstance({
          id: "inst-1",
          nickname: "linux-box",
          projects: [
            group("/remote/omp", "omp-ui", [session("s-remote")], { repositoryKey: "lankford/omp-ui" }),
          ],
          ephemeralSessions: [
            session("s-eph", {
              ephemeralWorkspace: {
                workspacePath: "/fleet-ws/ws-00000000-0000-0000-0000-000000000001",
                projectName: "omp-ui",
                originRepositoryKey: "lankford/omp-ui",
                originProjectCwd: "/local/omp",
                originInstanceId: "local-1",
                originBaseSha: "a".repeat(40),
                ephemeralBaseSha: "b".repeat(40),
                branch: "main",
              },
            }),
          ],
        }),
      ],
    });

    expect(
      allIds(buildSidebarLists(state, view({ filters: { project: ["repo:lankford/omp-ui"] } }))),
    ).toEqual(["s-local", "s-remote", "s-eph"]);
    expect(allIds(buildSidebarLists(state, view({ filters: { project: [CHATS_PROJECT_SEED] } })))).toEqual([
      "s-chat",
    ]);

    // A non-chat session without a project face lands in NO_PROJECT_SEED ("No project"), never Chats.
    const withProjectless = backendState({
      ...state,
      ephemeralSessions: [session("s-projectless", { chat: false, ephemeralWorkspace: null })],
    });
    expect(
      allIds(buildSidebarLists(withProjectless, view({ filters: { project: [CHATS_PROJECT_SEED] } }))),
    ).toEqual(["s-chat"]);
    expect(
      allIds(buildSidebarLists(withProjectless, view({ filters: { project: [NO_PROJECT_SEED] } }))),
    ).toEqual(["s-projectless"]);
    const groupedProjectless = buildSidebarLists(withProjectless, view({ groupBy: "project" }));
    expect(groupedProjectless.active.map((g) => [g.key, g.label])).toContainEqual([
      NO_PROJECT_SEED,
      "No project",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { machine: [LOCAL_MACHINE_ID] } })))).toEqual([
      "s-local",
      "s-other",
      "s-chat",
    ]);
    expect(allIds(buildSidebarLists(state, view({ filters: { machine: ["inst-1"] } })))).toEqual([
      "s-remote",
      "s-eph",
    ]);
  });

  it("supports open, activity (with fallback & frozenActivityOrder), and title sorts while keeping Pinned in pin order", () => {
    const state = backendState({
      projects: [
        group("/a", "alpha", [
          session("a-old-hot", {
            title: "Zebra",
            launchedAt: "2026-12-10T10:00:00.000Z",
            cachedModified: "2026-12-18T15:00:00.000Z",
          }),
          session("b-mid-badmod", {
            title: "alpha 2",
            launchedAt: "2026-12-15T10:00:00.000Z",
            cachedModified: "not-a-date",
          }),
          session("c-new-cold", {
            title: "alpha 10",
            launchedAt: "2026-12-17T10:00:00.000Z",
            cachedModified: null,
          }),
          session("pin-late", { title: "AAA", pinnedAtMs: 2_000, launchedAt: "2026-12-18T00:00:00.000Z" }),
          session("pin-early", { title: "ZZZ", pinnedAtMs: 1_000, launchedAt: "2026-12-01T00:00:00.000Z" }),
        ]),
      ],
    });

    // Activity sort: cachedModified ?? launchedAt desc; Pinned stays pin order.
    const byActivity = buildSidebarLists(state, view({ sort: "activity" }));
    expect(ids(byActivity.pinned)).toEqual(["pin-early", "pin-late"]);
    expect(ids(byActivity.active)).toEqual(["a-old-hot", "c-new-cold", "b-mid-badmod"]);

    // Title sort: natural numeric base order; Pinned stays pin order.
    const byTitle = buildSidebarLists(state, view({ sort: "title" }));
    expect(ids(byTitle.pinned)).toEqual(["pin-early", "pin-late"]);
    expect(ids(byTitle.active)).toEqual(["b-mid-badmod", "c-new-cold", "a-old-hot"]);

    // Frozen activity order preserves captured ranks for existing rows and
    // places newly spawned rows ahead of frozen ones.
    const initialEntries = flatEntries(byActivity.active);
    const frozen = new Map(initialEntries.map((e, i) => [sidebarRowKey(e), i]));
    const updatedState = backendState({
      projects: [
        group("/a", "alpha", [
          session("a-old-hot", {
            title: "Zebra",
            launchedAt: "2026-12-10T10:00:00.000Z",
            cachedModified: "2026-12-18T15:00:00.000Z",
          }),
          session("b-mid-badmod", {
            title: "alpha 2",
            launchedAt: "2026-12-15T10:00:00.000Z",
            cachedModified: "2026-12-18T20:00:00.000Z", // fresher now, but frozen
          }),
          session("c-new-cold", {
            title: "alpha 10",
            launchedAt: "2026-12-17T10:00:00.000Z",
            cachedModified: null,
          }),
          session("d-spawned", {
            title: "Fresh",
            launchedAt: "2026-12-18T19:00:00.000Z",
          }),
        ]),
      ],
    });
    const whileFrozen = buildSidebarLists(updatedState, view({ sort: "activity" }), {
      frozenActivityOrder: frozen,
    });
    expect(ids(whileFrozen.active)).toEqual(["d-spawned", "a-old-hot", "c-new-cold", "b-mid-badmod"]);
    const afterRelease = buildSidebarLists(updatedState, view({ sort: "activity" }));
    expect(ids(afterRelease.active)).toEqual(["b-mid-badmod", "d-spawned", "a-old-hot", "c-new-cold"]);
  });

  it("groups active, working, and settled by project, machine, date, and kind while keeping pinned and snoozed flat", () => {
    // Fixed local noon on 2026-12-18.
    const now = new Date(2026, 11, 18, 12, 0, 0);
    const isoAt = (dayOffset: number, hour = 10) =>
      new Date(2026, 11, 18 + dayOffset, hour, 0, 0).toISOString();

    const state = backendState({
      projects: [
        group("/b", "beta", [
          session("s-today", { launchedAt: isoAt(0) }),
          session("s-pin", { pinnedAtMs: 1, launchedAt: isoAt(0) }),
          session("s-snooze", { snoozed: true, launchedAt: isoAt(-1) }),
        ]),
        group("/a", "alpha", [
          session("s-yest", { launchedAt: isoAt(-1), mode: "pty" }),
          session("s-work", { turnRunning: true, launchedAt: isoAt(0) }),
        ]),
      ],
      chats: [session("s-week-chat", { chat: true, launchedAt: isoAt(-4) })],
      remoteInstances: [
        remoteInstance({
          id: "inst-off",
          nickname: "aaa-offline",
          status: "unreachable",
          projects: [group("/r1", "zeta", [session("s-older-off", { launchedAt: isoAt(-20) })])],
        }),
        remoteInstance({
          id: "inst-on",
          nickname: "zzz-online",
          status: "joined",
          projects: [group("/r2", "gamma", [session("s-bad-date", { launchedAt: "invalid" })])],
        }),
      ],
    });

    const byProject = buildSidebarLists(state, view({ groupBy: "project" }), { nowMs: now.getTime() });
    expect(byProject.active.map((g) => g.label)).toEqual(["alpha", "beta", "gamma", "zeta", "Chats"]);
    expect(ids(byProject.pinned)).toEqual(["s-pin"]);
    expect(ids(byProject.snoozed)).toEqual(["s-snooze"]);
    expect(byProject.working.map((g) => g.label)).toEqual(["alpha"]);

    const byMachine = buildSidebarLists(state, view({ groupBy: "machine" }), { nowMs: now.getTime() });
    // This computer first, reachable remote next, unreachable remote last even if alphabetically earlier.
    expect(byMachine.active.map((g) => [g.label, g.reachable])).toEqual([
      ["This computer", true],
      ["zzz-online", true],
      ["aaa-offline", false],
    ]);

    const byDate = buildSidebarLists(state, view({ groupBy: "date" }), { nowMs: now.getTime() });
    expect(byDate.active.map((g) => [g.key, g.label, ids(g.entries)])).toEqual([
      ["today", "Today", ["s-today"]],
      ["yesterday", "Yesterday", ["s-yest"]],
      ["week", "This week", ["s-week-chat"]],
      ["older", "Older", ["s-older-off", "s-bad-date"]],
    ]);

    const byKind = buildSidebarLists(state, view({ groupBy: "kind" }), { nowMs: now.getTime() });
    expect(byKind.active.map((g) => [g.key, g.label])).toEqual([
      ["native", "Native"],
      ["terminal", "Terminal"],
      ["chat", "Chats"],
    ]);

    // Opened date filter uses local calendar days (today, 7d, 30d) and drops unparseable timestamps.
    expect(
      allIds(buildSidebarLists(state, view({ filters: { opened: "today" } }), { nowMs: now.getTime() })),
    ).toEqual(["s-pin", "s-today", "s-work"]);
    expect(
      allIds(buildSidebarLists(state, view({ filters: { opened: "7d" } }), { nowMs: now.getTime() })),
    ).toEqual(["s-pin", "s-today", "s-yest", "s-week-chat", "s-work", "s-snooze"]);
    expect(
      allIds(buildSidebarLists(state, view({ filters: { opened: "30d" } }), { nowMs: now.getTime() })),
    ).toEqual(["s-pin", "s-today", "s-yest", "s-week-chat", "s-older-off", "s-work", "s-snooze"]);
  });

  it("keeps sidebarListsSignature independent of view state so Attention stack avoids churn", () => {
    const state = backendState({
      projects: [group("/a", "alpha", [session("s1")])],
    });
    expect(sidebarListsSignature(state, EMPTY_SET)).toBe(sidebarListsSignature(state, EMPTY_SET));
    expect(sidebarListsSignature(state, new Set(["s1"]))).not.toBe(sidebarListsSignature(state, EMPTY_SET));
  });
});
