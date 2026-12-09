import { describe, expect, it } from "vitest";
import {
  FLEET_SEND_MAX,
  FLEET_STATUS_WAIT_MAX_MS,
  LOCAL_MACHINE_KEY,
  type FleetHostProject,
  type FleetHostReport,
  type FleetMachine,
} from "./fleet";
import {
  PROJECT_TOOLS,
  SESSION_TOOLS,
  fleetHostToolsRegistered,
  formatProjectList,
  parseProjectToolArguments,
  parseSessionToolArguments,
  sessionToolAccess,
  sessionToolDispatchRequest,
  sessionToolsRegistered,
  type SessionToolDispatchArgs,
} from "./session-dispatch";

const NOW = 1_000_000;

function report(patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    label: "host",
    sampledAt: NOW,
    instanceId: "inst-1",
    version: "0.30.0",
    user: "austin",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.2,
    availableMemoryBytes: 8_000_000_000,
    totalMemoryBytes: 16_000_000_000,
    liveSessions: 1,
    runningTurns: 0,
    projects: [],
    projectRoots: null,
    os: null,
    packageManagers: null,
    modelFavorites: [],
    ompVersion: null,
    ompPath: null,
    ompPinned: false,
    ompBelowMinimum: false,
    packageFormat: null,
    appLatestVersion: null,
    appUpdateStaged: false,
    ...patch,
  };
}

function project(path: string, patch: Partial<FleetHostProject> = {}): FleetHostProject {
  return {
    path,
    name: path.split("/").pop() ?? "app",
    repositoryKey: "github.com/acme/app",
    headCommit: null,
    providerReady: true,
    advisor: false,
    advisorModel: null,
    ...patch,
  };
}

function machine(
  key: string,
  nickname: string | null,
  projects: FleetHostProject[],
  patch: Partial<FleetMachine> = {},
): FleetMachine {
  return {
    key,
    nickname,
    status: "ready",
    error: null,
    preference: "normal",
    receivedAt: NOW,
    grantRung: key === LOCAL_MACHINE_KEY ? null : "dispatch",
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({ projects }),
    address: key === LOCAL_MACHINE_KEY ? null : "10.0.0.5",
    sshReachable: null,
    maintenance: null,
    ...patch,
  };
}

describe("SESSION_TOOLS & PROJECT_TOOLS (#1629)", () => {
  it("lists the seven session tools and two project tools in registration order", () => {
    expect(SESSION_TOOLS).toEqual([
      "omp-ui_session_dispatch",
      "omp-ui_session_status",
      "omp-ui_session_send",
      "omp-ui_session_stop",
      "omp-ui_session_finish",
      "omp-ui_session_settle",
      "omp-ui_session_pull",
    ]);
    expect(PROJECT_TOOLS).toEqual([
      "omp-ui_project_list",
      "omp-ui_project_add",
    ]);
  });
});

describe("sessionToolAccess & fleetHostToolsRegistered (#1076, #1629)", () => {
  it.each([
    ["a chat with the setting off", { chat: true, agentDispatchEnabled: false, requestedByKind: null }, "granted"],
    ["a chat with the setting on", { chat: true, agentDispatchEnabled: true, requestedByKind: null }, "granted"],
    ["an ordinary session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: null }, "granted"],
    ["an ordinary session with the setting off", { chat: false, agentDispatchEnabled: false, requestedByKind: null }, "setting-off"],
    ["an agent-dispatched session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: "agent" }, "agent-recursion"],
    ["an agent-dispatched session with the setting off", { chat: false, agentDispatchEnabled: false, requestedByKind: "agent" }, "agent-recursion"],
    ["a webhook-started session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: "webhook" }, "external-sender"],
    ["an MCP-started session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: "mcp" }, "external-sender"],
    ["a routine-started session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: "routine" }, "external-sender"],
    ["a routine-started session with the setting off", { chat: false, agentDispatchEnabled: false, requestedByKind: "routine" }, "external-sender"],
    ["a user-dispatched session with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: "user" }, "granted"],
    ["a user-dispatched session with the setting off", { chat: false, agentDispatchEnabled: false, requestedByKind: "user" }, "setting-off"],
    ["a non-coordinator swarm worker with the setting on", { chat: false, agentDispatchEnabled: true, requestedByKind: null, swarmMember: true }, "agent-recursion"],
    ["a non-coordinator swarm worker with the setting off", { chat: false, agentDispatchEnabled: false, requestedByKind: null, swarmMember: true }, "agent-recursion"],
  ] as const)("registers session tools for %s exactly when granted", (_label, input, expected) => {
    expect(sessionToolAccess(input)).toBe(expected);
    expect(sessionToolsRegistered(sessionToolAccess(input))).toBe(expected === "granted");
  });

  it.each([
    ["chat with remotes, hostToolsEnabled false", { chat: true, sessionAccess: "granted", hasRemoteInstances: true, hostToolsEnabled: false }, true],
    ["chat with remotes, hostToolsEnabled true", { chat: true, sessionAccess: "granted", hasRemoteInstances: true, hostToolsEnabled: true }, true],
    ["chat with 0 remotes", { chat: true, sessionAccess: "granted", hasRemoteInstances: false, hostToolsEnabled: true }, false],
    ["project session granted, remotes, hostToolsEnabled true", { chat: false, sessionAccess: "granted", hasRemoteInstances: true, hostToolsEnabled: true }, true],
    ["project session granted, remotes, hostToolsEnabled false", { chat: false, sessionAccess: "granted", hasRemoteInstances: true, hostToolsEnabled: false }, false],
    ["project session granted, 0 remotes, hostToolsEnabled true", { chat: false, sessionAccess: "granted", hasRemoteInstances: false, hostToolsEnabled: true }, false],
    ["setting-off with remotes and hostToolsEnabled true", { chat: false, sessionAccess: "setting-off", hasRemoteInstances: true, hostToolsEnabled: true }, false],
    ["agent-recursion with remotes and hostToolsEnabled true", { chat: false, sessionAccess: "agent-recursion", hasRemoteInstances: true, hostToolsEnabled: true }, false],
    ["external-sender with remotes and hostToolsEnabled true", { chat: false, sessionAccess: "external-sender", hasRemoteInstances: true, hostToolsEnabled: true }, false],
  ] as const)("fleetHostToolsRegistered for %s -> %s", (_label, input, expected) => {
    expect(fleetHostToolsRegistered(input)).toBe(expected);
  });
});

describe("parseSessionToolArguments (#1629)", () => {
  it("parses omp-ui_session_dispatch with defaults and optional fields", () => {
    expect(parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "fix it", project: "/work/app" })).toEqual({
      ok: true,
      tool: "dispatch",
      args: {
        prompt: "fix it",
        title: null,
        project: "/work/app",
        machines: null,
        count: null,
        workspace: null,
        planMode: false,
        model: null,
        thinkingLevel: null,
        requires: null,
      },
    });
    expect(
      parseSessionToolArguments("omp-ui_session_dispatch", {
        prompt: "plan it",
        title: "  Plan  ",
        project: "/work/app",
        machines: [" this computer "],
        workspace: "checkout",
        planMode: true,
        model: "anthropic/claude-sonnet-4-5",
        thinkingLevel: "high",
      }),
    ).toEqual({
      ok: true,
      tool: "dispatch",
      args: {
        prompt: "plan it",
        title: "Plan",
        project: "/work/app",
        machines: ["this computer"],
        count: null,
        workspace: "checkout",
        planMode: true,
        model: "anthropic/claude-sonnet-4-5",
        thinkingLevel: "high",
        requires: null,
      },
    });
  });

  it("parses omp-ui_session_status waitMs and rejects invalid values", () => {
    expect(parseSessionToolArguments("omp-ui_session_status", { dispatchId: " d-1 " })).toEqual({
      ok: true,
      tool: "status",
      selector: { dispatchId: "d-1" },
      waitMs: 0,
    });
    expect(parseSessionToolArguments("omp-ui_session_status", { batchId: "b", waitMs: FLEET_STATUS_WAIT_MAX_MS })).toEqual({
      ok: true,
      tool: "status",
      selector: { batchId: "b" },
      waitMs: FLEET_STATUS_WAIT_MAX_MS,
    });
    for (const waitMs of [-1, FLEET_STATUS_WAIT_MAX_MS + 1, 1.5, "100", null]) {
      expect(parseSessionToolArguments("omp-ui_session_status", { dispatchId: "d", waitMs })).toEqual({
        ok: false,
        reason: `waitMs must be a whole number from 0 to ${FLEET_STATUS_WAIT_MAX_MS}`,
      });
    }
  });

  it("parses omp-ui_session_send, _stop, _finish, _settle", () => {
    expect(parseSessionToolArguments("omp-ui_session_send", { dispatchId: " d-1 ", message: " go " })).toEqual({
      ok: true,
      tool: "send",
      args: { dispatchId: "d-1", message: " go ", mode: "queue" },
    });
    expect(parseSessionToolArguments("omp-ui_session_send", { dispatchId: "d-1", message: "x".repeat(FLEET_SEND_MAX + 1) })).toEqual({
      ok: false,
      reason: `message exceeds ${FLEET_SEND_MAX} characters`,
    });
    expect(parseSessionToolArguments("omp-ui_session_stop", { dispatchId: " d-1 " })).toEqual({
      ok: true,
      tool: "stop",
      args: { dispatchId: "d-1" },
    });
    expect(parseSessionToolArguments("omp-ui_session_settle", { dispatchId: "d-1" })).toEqual({
      ok: true,
      tool: "settle",
      args: { dispatchId: "d-1" },
    });
    const bare = parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1" });
    if (!bare.ok || bare.tool !== "finish") throw new Error("expected finish");
    expect(Object.keys(bare.args)).toEqual(["dispatchId"]);
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1", landedOn: " release/1 " })).toEqual({
      ok: true,
      tool: "finish",
      args: { dispatchId: "d-1", landedOn: "release/1" },
    });
    expect(parseSessionToolArguments("omp-ui_fleet_dispatch", { prompt: "p", project: "/a" })).toEqual({
      ok: false,
      reason: 'unknown host tool "omp-ui_fleet_dispatch"',
    });
  });

  it("parses omp-ui_session_pull and dispatch syncBase/autoProvision arguments", () => {
    expect(parseSessionToolArguments("omp-ui_session_pull", { dispatchId: " d-1 " })).toEqual({
      ok: true,
      tool: "pull",
      args: { dispatchId: "d-1", localBranch: null, includeDirty: false },
    });
    expect(
      parseSessionToolArguments("omp-ui_session_pull", {
        dispatchId: "d-1",
        localBranch: " fleet/studio/fix-1 ",
        includeDirty: true,
      }),
    ).toEqual({
      ok: true,
      tool: "pull",
      args: { dispatchId: "d-1", localBranch: "fleet/studio/fix-1", includeDirty: true },
    });
    expect(
      parseSessionToolArguments("omp-ui_session_pull", {
        dispatchId: "d-1",
        localBranch: "-bad-branch",
      }),
    ).toEqual({ ok: false, reason: "localBranch must be a valid git branch name" });
    expect(
      parseSessionToolArguments("omp-ui_session_pull", {
        dispatchId: "d-1",
        includeDirty: "yes",
      }),
    ).toEqual({ ok: false, reason: "includeDirty must be true or false" });
    expect(
      parseSessionToolArguments("omp-ui_session_dispatch", {
        prompt: "run tests",
        project: "/work/app",
        syncBase: "commit-and-wip",
        autoProvision: true,
      }),
    ).toEqual({
      ok: true,
      tool: "dispatch",
      args: {
        prompt: "run tests",
        title: null,
        project: "/work/app",
        machines: null,
        count: null,
        workspace: null,
        planMode: false,
        model: null,
        thinkingLevel: null,
        requires: null,
        syncBase: "commit-and-wip",
        autoProvision: true,
      },
    });
    expect(
      parseSessionToolArguments("omp-ui_session_dispatch", {
        prompt: "run tests",
        project: "/work/app",
        syncBase: "invalid",
      }),
    ).toEqual({ ok: false, reason: "syncBase must be none, commit, or commit-and-wip" });
    expect(
      parseSessionToolArguments("omp-ui_session_dispatch", {
        prompt: "run tests",
        project: "/work/app",
        autoProvision: "yes",
      }),
    ).toEqual({ ok: false, reason: "autoProvision must be true or false" });
  });
});

describe("parseProjectToolArguments (#1629)", () => {
  it("parses omp-ui_project_list with empty args and rejects unknown keys", () => {
    expect(parseProjectToolArguments("omp-ui_project_list", {})).toEqual({ ok: true, tool: "list" });
    expect(parseProjectToolArguments("omp-ui_project_list", undefined)).toEqual({ ok: true, tool: "list" });
    expect(parseProjectToolArguments("omp-ui_project_list", { machine: "local" })).toEqual({
      ok: false,
      reason: 'unknown argument "machine"',
    });
  });

  it("parses omp-ui_project_add without machine key and validates verb/field pairing", () => {
    expect(parseProjectToolArguments("omp-ui_project_add", { verb: "register", path: "/repos/app" })).toEqual({
      ok: true,
      tool: "add",
      args: { verb: "register", repositoryUrl: null, path: "/repos/app" },
    });
    expect(parseProjectToolArguments("omp-ui_project_add", { verb: "clone", repositoryUrl: " https://github.com/acme/app.git " })).toEqual({
      ok: true,
      tool: "add",
      args: { verb: "clone", repositoryUrl: "https://github.com/acme/app.git", path: null },
    });
    expect(parseProjectToolArguments("omp-ui_project_add", { machine: "this computer", verb: "register", path: "/repos/app" })).toEqual({
      ok: false,
      reason: 'unknown argument "machine"',
    });
    expect(parseProjectToolArguments("omp-ui_project_add", { verb: "clone", path: "/repos/app" })).toEqual({
      ok: false,
      reason: "clone needs repositoryUrl",
    });
    expect(parseProjectToolArguments("omp-ui_project_add", { verb: "register", repositoryUrl: "https://x/y" })).toEqual({
      ok: false,
      reason: "register needs path",
    });
    expect(parseProjectToolArguments("omp-ui_project_add", { verb: "register", path: "/a", repositoryUrl: "https://x/y" })).toEqual({
      ok: false,
      reason: "give exactly one of repositoryUrl or path, matching the verb",
    });
    expect(parseProjectToolArguments("omp-ui_unknown", {})).toEqual({
      ok: false,
      reason: 'unknown host tool "omp-ui_unknown"',
    });
  });
});

describe("formatProjectList (#1629)", () => {
  it("reports empty local projects when none are registered", () => {
    expect(formatProjectList([machine(LOCAL_MACHINE_KEY, null, [])])).toBe("No projects registered on this computer.");
    expect(formatProjectList([])).toBe("No projects registered on this computer.");
  });

  it("orders ready projects before unready, distinguishes non-git vs no-repo-key, and aggregates remote keys", () => {
    const local = machine(LOCAL_MACHINE_KEY, null, [
      project("/work/unready-first", { repositoryKey: "github.com/acme/unready", providerReady: false }),
      project("/work/ready-a", { repositoryKey: "github.com/acme/a", providerReady: true }),
      project("/work/plain", { repositoryKey: null, isGitRepo: false, providerReady: true }),
      project("/work/no-key", { repositoryKey: null, isGitRepo: true, providerReady: false }),
    ]);
    const studio = machine("r1", "studio", [
      project("/srv/a", { repositoryKey: "github.com/acme/a", providerReady: true }),
      project("/srv/a-copy", { repositoryKey: "github.com/acme/a", providerReady: true }),
      project("/srv/b", { repositoryKey: "github.com/acme/b", providerReady: true }),
      project("/srv/unready", { repositoryKey: "github.com/acme/unready-remote", providerReady: false }),
      project("/srv/nokey", { repositoryKey: null, providerReady: true }),
    ]);
    const mini = machine("r2", "mini", [
      project("/Users/u/a", { repositoryKey: "github.com/acme/a", providerReady: true }),
    ]);
    const offline = machine("r3", "offline", [project("/off/c", { repositoryKey: "github.com/acme/c", providerReady: true })], {
      status: "unreachable",
      report: null,
    });

    expect(formatProjectList([local, studio, mini, offline])).toBe(
      [
        "Projects on this computer:",
        "- /work/ready-a (github.com/acme/a)",
        "- /work/plain (not a git repo)",
        "- /work/unready-first (github.com/acme/unready; provider not ready)",
        "- /work/no-key (no repository key; provider not ready)",
        "",
        "Available on fleet machines:",
        "- github.com/acme/a (studio, mini)",
        "- github.com/acme/b (studio)",
      ].join("\n"),
    );
  });
});

describe("sessionToolDispatchRequest (#943, #1581, #1629)", () => {
  const dispatchArgs = (patch: Partial<SessionToolDispatchArgs> = {}): SessionToolDispatchArgs => ({
    prompt: "p",
    title: null,
    project: "/work/app",
    machines: null,
    count: null,
    workspace: null,
    planMode: false,
    model: null,
    thinkingLevel: null,
    ...patch,
  });

  it("defaults single-copy dispatch to this computer when ready and not manual", () => {
    const local = machine(LOCAL_MACHINE_KEY, null, [project("/work/app")]);
    const studio = machine("r1", "studio", [project("/srv/app")]);
    const res = sessionToolDispatchRequest(dispatchArgs(), [local, studio]);
    expect(res).toMatchObject({
      ok: true,
      request: {
        workspace: "worktree",
        targets: { kind: "explicit", picks: [{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }] },
      },
    });
  });

  it("auto-falls back omitted workspace to checkout for a single-copy non-git project", () => {
    const local = machine(LOCAL_MACHINE_KEY, null, [project("/work/plain", { repositoryKey: null, isGitRepo: false })]);
    const res = sessionToolDispatchRequest(dispatchArgs({ project: "/work/plain" }), [local]);
    expect(res).toMatchObject({ ok: true, request: { workspace: "checkout" } });
  });
});
