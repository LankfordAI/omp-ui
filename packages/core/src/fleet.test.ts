import { describe, expect, it } from "vitest";
import {
  choosePlacement,
  FLEET_COMMAND_MAX,
  FLEET_EXEC_POLL_WAIT_MAX_MS,
  FLEET_MACHINE_TAGS_MAX,
  FLEET_PROMPT_MAX,
  FLEET_REQUIRES_MAX,
  FLEET_SEND_MAX,
  FLEET_STATUS_WAIT_MAX_MS,
  FLEET_TOOLS,
  FLEET_VERSION_PATTERN,
  fleetAppUpdateAvailable,
  fleetMemberAddress,
  fleetOsLabel,
  fleetChoiceText,
  fleetToolExecPollRequest,
  fleetToolExecRequest,
  fleetToolUpdateRequest,
  fleetVersionsLine,
  formatFleetMachines,
  isFleetProvenance,
  isFilesystemRootPath,
  isOutsideSenderKind,
  maskCommandSecrets,
  matchesFleetRequirement,
  LOCAL_MACHINE_KEY,
  parseFleetDetachedExecRequest,
  parseFleetDispatchRequest,
  parseFleetExecPollRequest,
  parseFleetExecRequest,
  parseFleetFinishRequest,
  parseFleetGrants,
  parseFleetHostCapabilities,
  parseFleetHostOs,
  parseFleetMachineTags,
  parseFleetModelChoice,
  parseFleetModelFavorites,
  parseFleetPackageManagers,
  parseFleetProjectManageRequest,
  parseFleetRequester,
  parseFleetRequires,
  parseFleetProjectRoots,
  parseFleetProviderKeysRequest,
  parseFleetSpawnSpec,
  parseFleetSendRequest,
  parseFleetToolArguments,
  parseFleetUpdateFacts,
  parseFleetUpdateMemberRequest,
  parseFleetUpdatePollRequest,
  parseFleetUpdateRequest,
  placementScore,
  resolveFleetModelChoice,
  unmetFleetRequirements,
  validateFleetCommand,
  type FleetHostCapabilities,
  type FleetHostProject,
  type FleetModelChoiceInput,
  type FleetHostReport,
  type FleetMachine,
  type PlacementCandidate,
} from "./fleet";
import {
  parseSessionToolArguments,
  sessionToolAccess,
  sessionToolDispatchRequest,
  sessionToolsRegistered,
  type SessionToolDispatchArgs,
} from "./session-dispatch";

const NOW = 1_000_000;

function report(patch: Partial<FleetHostReport> = {}): FleetHostReport {
  return {
    instanceId: "instance-a",
    label: "box",
    version: "0.30.0",
    platform: "linux",
    arch: "x64",
    cpuCount: 8,
    cpuUtilization: 0.5,
    totalMemoryBytes: 1_000,
    availableMemoryBytes: 500,
    liveSessions: 0,
    runningTurns: 0,
    sampledAt: NOW,
    projects: [],
    user: "austin",
    projectRoots: [],
    os: { name: "Fedora Linux 44 (Workstation Edition)", version: "44" },
    packageManagers: [
      { name: "dnf", path: "/usr/bin/dnf", onPath: true },
      { name: "flatpak", path: "/usr/bin/flatpak", onPath: true },
      { name: "brew", path: "/home/linuxbrew/.linuxbrew/bin/brew", onPath: false },
    ],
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

function candidate(machineKey: string, patch: Partial<PlacementCandidate> = {}, reportPatch: Partial<FleetHostReport> = {}): PlacementCandidate {
  return { machineKey, projectCwd: `/${machineKey}/proj`, weight: 50, report: report(reportPatch), receivedAt: NOW, ...patch };
}

describe("sessionToolAccess (#1076)", () => {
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
  ] as const)("registers for %s exactly when granted", (_label, input, expected) => {
    expect(sessionToolAccess(input)).toBe(expected);
    expect(sessionToolsRegistered(sessionToolAccess(input))).toBe(expected === "granted");
  });

  it("isOutsideSenderKind covers webhook, mcp, and routine only", () => {
    expect(isOutsideSenderKind("webhook")).toBe(true);
    expect(isOutsideSenderKind("mcp")).toBe(true);
    expect(isOutsideSenderKind("routine")).toBe(true);
    expect(isOutsideSenderKind("user")).toBe(false);
    expect(isOutsideSenderKind("agent")).toBe(false);
    expect(isOutsideSenderKind(null)).toBe(false);
    expect(isOutsideSenderKind(undefined)).toBe(false);
  });
});

describe("placementScore", () => {
  it("scores an eligible report as weight * cores * idle CPU * free memory", () => {
    expect(placementScore(candidate("a"), NOW)).toBe(50 * 8 * 0.5 * 0.5);
  });

  it("penalizes active running turns with 1 / (1 + 0.35 * runningTurns) so idle beats busy", () => {
    const idle = candidate("idle", {}, { runningTurns: 0 });
    const busyOne = candidate("busy1", {}, { runningTurns: 1 });
    const busyFour = candidate("busy4", {}, { runningTurns: 4 });
    expect(placementScore(idle, NOW)).toBe(100);
    expect(placementScore(busyOne, NOW)).toBeCloseTo(100 / 1.35, 6);
    expect(placementScore(busyFour, NOW)).toBeCloseTo(100 / 2.4, 6);
    expect(choosePlacement([busyFour, busyOne, idle], NOW, 3).map((c) => c.machineKey)).toEqual([
      "idle",
      "busy1",
      "busy4",
    ]);
  });

  it.each([
    ["a report 15001 ms old", candidate("a", { receivedAt: NOW - 15_001 })],
    ["a report 5001 ms in the future", candidate("a", { receivedAt: NOW + 5_001 })],
    ["CPU at 0.95", candidate("a", {}, { cpuUtilization: 0.95 })],
    ["memory exactly 5% free", candidate("a", {}, { availableMemoryBytes: 50 })],
    ["weight 0", candidate("a", { weight: 0 })],
    ["unknown CPU", candidate("a", {}, { cpuUtilization: null })],
    ["zero cores", candidate("a", {}, { cpuCount: 0 })],
    ["no report", candidate("a", { report: null })],
  ])("is 0 for %s", (_label, c) => {
    expect(placementScore(c, NOW)).toBe(0);
  });

  it.each([
    ["a report exactly 15000 ms old", candidate("a", { receivedAt: NOW - 15_000 })],
    ["a report exactly 5000 ms in the future", candidate("a", { receivedAt: NOW + 5_000 })],
    ["CPU just under 0.95", candidate("a", {}, { cpuUtilization: 0.949 })],
    ["memory just over 5% free", candidate("a", {}, { availableMemoryBytes: 51 })],
  ])("stays above 0 at %s", (_label, c) => {
    expect(placementScore(c, NOW)).toBeGreaterThan(0);
  });
});

describe("choosePlacement", () => {
  it("puts the higher score first", () => {
    const busy = candidate("busy", {}, { cpuUtilization: 0.9 });
    const idle = candidate("idle", {}, { cpuUtilization: 0.1 });
    expect(choosePlacement([busy, idle], NOW, 2).map((c) => c.machineKey)).toEqual(["idle", "busy"]);
  });

  it("keeps input order on a tie", () => {
    expect(choosePlacement([candidate("b"), candidate("a")], NOW, 2).map((c) => c.machineKey)).toEqual(["b", "a"]);
  });

  it("picks distinct machines, the best project of each", () => {
    const best = candidate("a", { projectCwd: "/a/best", weight: 100 });
    const worse = candidate("a", { projectCwd: "/a/worse" });
    const other = candidate("b");
    expect(choosePlacement([worse, other, best], NOW, 2).map((c) => [c.machineKey, c.projectCwd])).toEqual([
      ["a", "/a/best"],
      ["b", "/b/proj"],
    ]);
  });

  it("returns [] when fewer eligible machines than copies remain", () => {
    const cands = [candidate("a"), candidate("a", { projectCwd: "/a/other" }), candidate("b", { weight: 0 })];
    expect(choosePlacement(cands, NOW, 2)).toEqual([]);
  });
});

const spec = {
  dispatchId: "dispatch-1",
  batchId: "batch-1",
  title: "Fix the login bug",
  prompt: "Fix the login bug.",
  requestedBy: { instanceId: "instance-a", label: "laptop", kind: "agent", sourceTabId: "tab-src" },
};

describe("parseFleetSpawnSpec", () => {
  it("returns a well-shaped spec unchanged", () => {
    expect(parseFleetSpawnSpec(spec)).toEqual(spec);
  });

  it("keeps a requested model and thinking level (#956)", () => {
    const raw = { ...spec, model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" };
    expect(parseFleetSpawnSpec(raw)).toEqual(raw);
    expect(Object.keys(parseFleetSpawnSpec(spec))).not.toContain("model");
  });

  it("keeps a preferredModel when present and omits the key when absent (#1329)", () => {
    const raw = { ...spec, preferredModel: "openrouter/openai/gpt-5.6-luna" };
    expect(parseFleetSpawnSpec(raw)).toEqual(raw);
    expect(Object.keys(parseFleetSpawnSpec(spec))).not.toContain("preferredModel");
    expect(() => parseFleetSpawnSpec({ ...spec, preferredModel: "bad-model" })).toThrow(/spawn request\.fleet\.preferredModel/);
  });

  const validRoutine = {
    id: "abcdefghijklmnopqrstuv",
    name: "Morning brief",
    approvalEntries: { read: "allow", bash: "deny" } as const,
    deniedBuiltins: ["bash"],
    warnCostUsd: 2,
    maxCostUsd: 5,
  };

  it("accepts routine requester kind and valid routine metadata (ADR-0100)", () => {
    const req = { instanceId: "instance-a", label: "laptop", kind: "routine" as const, sourceTabId: null };
    expect(parseFleetRequester(req)).toEqual(req);
    expect(
      isFleetProvenance({
        dispatchId: "d-1",
        batchId: null,
        dispatchedAt: "2026-11-22T08:00:00.000Z",
        requestedBy: req,
      }),
    ).toBe(true);
    const raw = { ...spec, requestedBy: req, routine: validRoutine };
    expect(parseFleetSpawnSpec(raw)).toEqual(raw);
    expect(Object.keys(parseFleetSpawnSpec({ ...spec, requestedBy: req }))).not.toContain("routine");
  });

  it.each([
    ["an unknown key", { ...spec, extra: 1 }],
    ["a blank prompt", { ...spec, prompt: " \n " }],
    ["a prompt over the limit", { ...spec, prompt: "x".repeat(FLEET_PROMPT_MAX + 1) }],
    ["a title with control characters", { ...spec, title: "Fix\u0007bug" }],
    ["a bad requester kind", { ...spec, requestedBy: { ...spec.requestedBy, kind: "robot" } }],
    ["an extra requestedBy key", { ...spec, requestedBy: { ...spec.requestedBy, prompt: "x" } }],
    ["a model without a provider", { ...spec, model: "luna" }],
    ["a model with whitespace", { ...spec, model: "a/b c" }],
    ["an uppercase thinking level", { ...spec, thinkingLevel: "High" }],
    ["a non-string thinking level", { ...spec, thinkingLevel: 3 }],
    ["routine metadata on a non-routine requester", { ...spec, routine: validRoutine }],
    [
      "routine metadata on a webhook requester",
      { ...spec, requestedBy: { ...spec.requestedBy, kind: "webhook", sourceTabId: null }, routine: validRoutine },
    ],
    [
      "malformed routine metadata on a routine requester",
      {
        ...spec,
        requestedBy: { ...spec.requestedBy, kind: "routine", sourceTabId: null },
        routine: { ...validRoutine, id: "too-short" },
      },
    ],
  ])("rejects %s", (_label, raw) => {
    expect(() => parseFleetSpawnSpec(raw)).toThrow(/spawn request\.fleet/);
  });
});

const pick = (machineKey: string, projectCwd = "/proj") => ({ machineKey, projectCwd });
const request = {
  targets: { kind: "explicit", picks: [pick("local")] },
  prompt: "Fix the login bug.",
  title: null,
  workspace: "worktree",
  planMode: false,
};

describe("parseFleetDispatchRequest", () => {
  it("accepts several copies on one machine in new worktrees", () => {
    const raw = { ...request, targets: { kind: "explicit", picks: [pick("local"), pick("local")] } };
    expect(parseFleetDispatchRequest(raw)).toEqual(raw);
  });

  it("accepts a retry of one explicit pick", () => {
    const raw = { ...request, retryOf: { dispatchId: "dispatch-1", batchId: null } };
    expect(parseFleetDispatchRequest(raw)).toEqual(raw);
  });

  it("accepts a model and thinking level (#956)", () => {
    const raw = { ...request, model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "auto" };
    expect(parseFleetDispatchRequest(raw)).toEqual(raw);
    expect(Object.keys(parseFleetDispatchRequest(request))).not.toContain("thinkingLevel");
  });

  it("rejects a bad model or thinking level (#956)", () => {
    expect(() => parseFleetDispatchRequest({ ...request, model: "nope" })).toThrow(
      "dispatch request.model must be a provider/id selector such as openrouter/openai/gpt-5.6-luna",
    );
    expect(() => parseFleetDispatchRequest({ ...request, thinkingLevel: "High" })).toThrow(
      "dispatch request.thinkingLevel must be a thinking level word such as low or high, or auto",
    );
  });

  it("accepts preferredModel and rejects an invalid preferredModel (#1329)", () => {
    const raw = { ...request, preferredModel: "openrouter/openai/gpt-5.6-luna" };
    expect(parseFleetDispatchRequest(raw)).toEqual(raw);
    expect(Object.keys(parseFleetDispatchRequest(request))).not.toContain("preferredModel");
    expect(() => parseFleetDispatchRequest({ ...request, preferredModel: "nope" })).toThrow(
      "dispatch request.preferredModel must be a provider/id selector such as openrouter/openai/gpt-5.6-luna",
    );
  });

  it("accepts and normalizes requires, omitting it when empty or absent", () => {
    const raw = { ...request, requires: [" GPU:NVIDIA ", "docker", "gpu:nvidia"] };
    expect(parseFleetDispatchRequest(raw)).toEqual({
      ...request,
      requires: ["gpu:nvidia", "docker"],
    });
    expect(Object.keys(parseFleetDispatchRequest({ ...request, requires: [] }))).not.toContain("requires");
    expect(Object.keys(parseFleetDispatchRequest(request))).not.toContain("requires");
    expect(() => parseFleetDispatchRequest({ ...request, requires: "gpu" })).toThrow();
    expect(() => parseFleetDispatchRequest({ ...request, requires: [""] })).toThrow();
    expect(() => parseFleetDispatchRequest({ ...request, requires: ["bad\x00tok"] })).toThrow();
    expect(() =>
      parseFleetDispatchRequest({
        ...request,
        requires: Array.from({ length: FLEET_REQUIRES_MAX + 1 }, (_, i) => `tag-${i}`),
      }),
    ).toThrow();
  });

  it.each([
    [
      "two checkout picks on one machine and project",
      { ...request, workspace: "checkout", targets: { kind: "explicit", picks: [pick("local"), pick("local")] } },
    ],
    [
      "several auto copies in the checkout",
      { ...request, workspace: "checkout", targets: { kind: "auto", reference: pick("local"), count: 2 } },
    ],
    [
      "a retry of an auto target",
      { ...request, targets: { kind: "auto", reference: pick("local"), count: 1 }, retryOf: { dispatchId: "d", batchId: null } },
    ],
    [
      "a retry of two explicit picks",
      { ...request, targets: { kind: "explicit", picks: [pick("local"), pick("remote-1")] }, retryOf: { dispatchId: "d", batchId: "b" } },
    ],
  ])("rejects %s", (_label, raw) => {
    expect(() => parseFleetDispatchRequest(raw)).toThrow();
  });
});

describe("fleet exec ladder contracts (issue #901)", () => {
  const requester = { instanceId: "inst-a", label: "studio", kind: "agent", sourceTabId: "tab-1" } as const;

  it("exposes the six remote fleet tools in registration order", () => {
    expect(FLEET_TOOLS).toEqual([
      "omp-ui_fleet_machines",
      "omp-ui_fleet_exec",
      "omp-ui_fleet_exec_poll",
      "omp-ui_fleet_project",
      "omp-ui_fleet_update",
      "omp-ui_fleet_grant_raise",
    ]);
  });

  it("allows newline (LF or CRLF) and tab in a command but no other control character", () => {
    expect(validateFleetCommand("ls\n\tpwd")).toBe("ls\n\tpwd");
    expect(validateFleetCommand("dir\r\nver")).toBe("dir\r\nver");
    for (const bad of ["", "   ", "echo \u0000", "printf \u001b[2J", "a\u007fb", "x".repeat(FLEET_COMMAND_MAX + 1)]) {
      expect(() => validateFleetCommand(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("parses an exec request strictly: no extra keys, no env, numeric timeout", () => {
    expect(parseFleetExecRequest({ requester, command: "uname", cwd: null, timeoutMs: 500 })).toEqual({ requester, command: "uname", cwd: null, timeoutMs: 500 });
    expect(() => parseFleetExecRequest({ requester, command: "uname", env: { PATH: "/tmp" } })).toThrow();
    expect(() => parseFleetExecRequest({ requester, command: "uname", timeoutMs: "5" })).toThrow();
    expect(() => parseFleetExecRequest({ requester, command: "uname", cwd: "" })).toThrow();
    expect(() => parseFleetExecRequest({ command: "uname" })).toThrow();
  });

  it("parses project manage with exactly the verb-matched field", () => {
    expect(parseFleetProjectManageRequest({ requester, verb: "clone", repositoryUrl: " https://github.com/acme/app " })).toEqual({
      requester,
      verb: "clone",
      repositoryUrl: "https://github.com/acme/app",
    });
    expect(parseFleetProjectManageRequest({ requester, verb: "register", path: "/srv/app" })).toEqual({ requester, verb: "register", path: "/srv/app" });
    expect(() => parseFleetProjectManageRequest({ requester, verb: "clone", path: "/srv/app" })).toThrow();
    expect(() => parseFleetProjectManageRequest({ requester, verb: "register", repositoryUrl: "https://x/y", path: "/srv/app" })).toThrow();
    expect(() => parseFleetProjectManageRequest({ requester, verb: "delete", path: "/srv/app" })).toThrow();
  });

  it("keeps only well-formed grant records, a missing rung included", () => {
    const grants = parseFleetGrants({
      good: { rung: "manage", label: "studio", updatedAt: "t" },
      named: { label: "laptop", updatedAt: "t" },
      badRung: { rung: "root", label: "x", updatedAt: "t" },
      extraKey: { rung: "full", label: "x", updatedAt: "t", credential: "secret" },
      noLabel: { rung: "full", updatedAt: "t" },
      scalar: "full",
      ["k".repeat(200)]: { rung: "full", label: "x", updatedAt: "t" },
    });
    expect(grants).toEqual({ good: { rung: "manage", label: "studio", updatedAt: "t" }, named: { label: "laptop", updatedAt: "t" } });
    expect(parseFleetGrants([1, 2])).toEqual({});
  });

  it("keeps only non-root normalized absolute project roots without traversal", () => {
    expect(
      parseFleetProjectRoots([
        "/",
        "//",
        "/./",
        "/.",
        "///./",
        "C:\\",
        "C:/",
        "\\\\server\\share",
        "\\\\server\\",
        "\\\\",
        "/srv/../etc",
        "C:\\code\\..\\secret",
        "\\\\srv\\share\\..\\other",
        "relative/dir",
        "",
        3,
        "/bad\u0000root",
        "/srv/repos/",
        "/srv/repos",
        "//srv///repos/./",
        "C:\\code\\",
        "C:\\\\code",
        "D:/code/",
        "\\\\srv\\share\\repos\\",
        "\\\\srv\\share\\repos",
      ]),
    ).toEqual(["/srv/repos", "C:\\code", "D:/code", "\\\\srv\\share\\repos"]);
    expect(parseFleetProjectRoots("not an array")).toEqual([]);
  });

  it("identifies POSIX, Windows drive, and bare UNC roots via isFilesystemRootPath", () => {
    for (const root of ["", "/", "//", "/.", "/./", "C:\\", "C:/", "c:", "\\\\", "\\\\server", "\\\\server\\share", "\\\\server\\share\\"]) {
      expect(isFilesystemRootPath(root), root).toBe(true);
    }
    for (const dir of ["/srv", "/srv/repos", "C:\\code", "D:/code", "\\\\server\\share\\repos"]) {
      expect(isFilesystemRootPath(dir), dir).toBe(false);
    }
  });

  it("parses the exec and project tool arguments with plain refusals", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_exec", { machine: " studio ", command: "uname", timeoutMs: 500 })).toEqual({
      ok: true,
      tool: "exec",
      args: { machine: "studio", command: "uname", cwd: null, timeoutMs: 500, detach: false },
    });
    expect(parseFleetToolArguments("omp-ui_fleet_exec", { machine: "studio", command: "ls", env: {} })).toEqual({ ok: false, reason: 'unknown argument "env"' });
    expect(parseFleetToolArguments("omp-ui_fleet_exec", { machine: "studio", command: "ls", timeoutMs: 0 })).toEqual({ ok: false, reason: "timeoutMs must be positive" });
    expect(parseFleetToolArguments("omp-ui_fleet_project", { machine: "studio", verb: "clone", path: "/x" })).toEqual({
      ok: false,
      reason: "clone needs repositoryUrl",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_project", { machine: "studio", verb: "register", path: "/srv/app" })).toEqual({
      ok: true,
      tool: "project",
      args: { machine: "studio", verb: "register", repositoryUrl: null, path: "/srv/app" },
    });
  });

  it("reports a member's rung in the machines answer, never this computer's", () => {
    const machine = (key: string, nickname: string | null, grantRung: FleetMachine["grantRung"]): FleetMachine => ({
      key,
      nickname,
      status: "ready",
      error: null,
      preference: "normal",
      receivedAt: NOW,
      grantRung,
      grantCeiling: null,
      memberExecEnabled: null,
      report: report(),
      address: key === LOCAL_MACHINE_KEY ? null : "10.0.0.5",
      sshReachable: null,
      maintenance: null,
    });
    const text = formatFleetMachines([machine(LOCAL_MACHINE_KEY, null, "full"), machine("r1", "studio", "manage"), machine("r2", "old", null)]);
    const [local, studio, old] = text.split("\n").filter((line) => line.startsWith("- "));
    expect(local).not.toContain("access");
    expect(studio).toMatch(/; access manage$/);
    expect(old).not.toContain("access");
  });
});

describe("member address and ssh line (issue #904)", () => {
  it("takes the join URL's hostname, IPv6 brackets stripped", () => {
    expect(fleetMemberAddress("http://box.tailnet:4677")).toBe("box.tailnet");
    expect(fleetMemberAddress("https://[fe80::1]:4677")).toBe("fe80::1");
    expect(fleetMemberAddress("not a url")).toBeNull();
  });

  const machine = (patch: Partial<FleetMachine>, reportPatch: Partial<FleetHostReport> = {}): FleetMachine => ({
    key: "r1",
    nickname: "studio",
    status: "ready",
    error: null,
    preference: "normal",
    receivedAt: NOW,
    grantRung: null,
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({
      projects: [{ path: "/srv/repos/app", name: "app", repositoryKey: null, headCommit: null, providerReady: true, advisor: false, advisorModel: null }],
      ...reportPatch,
    }),
    address: "10.0.0.5",
    sshReachable: true,
    maintenance: null,
    ...patch,
  });

  it("prints the ssh and system lines right after the member's machine line", () => {
    const lines = formatFleetMachines([
      machine({ key: LOCAL_MACHINE_KEY, nickname: null, address: null, sshReachable: null }),
      machine({}, { user: "austin", projectRoots: ["/srv/repos"] }),
      machine({ key: "r2", nickname: "two", address: "10.0.0.6", sshReachable: false }, { user: null, projectRoots: [], packageManagers: [] }),
      machine({ key: "r3", nickname: "three", address: "10.0.0.8", sshReachable: null }, { projectRoots: null, os: null, packageManagers: null }),
      machine({ key: "r4", nickname: "four", address: "10.0.0.7", status: "unreachable", error: null, report: null, sshReachable: null }),
    ]).split("\n");
    expect(lines[0]).toMatch(/^- this computer: ready/);
    expect(lines[1]).toBe("  versions: omp-ui 0.30.0, omp not reported");
    expect(lines[2]).toBe("  favorites: none starred");
    expect(lines[3]).toBe("  - /srv/repos/app (no repository key)");
    expect(lines[4]).toMatch(/^- studio: ready/);
    expect(lines[5]).toBe("  versions: omp-ui 0.30.0, omp not reported");
    expect(lines[6]).toBe("  favorites: none starred");
    expect(lines[7]).toBe("  ssh: austin@10.0.0.5 (port 22 open); platform linux x64; project roots: /srv/repos");
    expect(lines[8]).toBe(
      "  system: Fedora Linux 44 (Workstation Edition); package managers: dnf, flatpak, brew at /home/linuxbrew/.linuxbrew/bin/brew",
    );
    expect(lines[9]).toBe("  - /srv/repos/app (no repository key)");
    expect(lines[10]).toMatch(/^- two: ready/);
    expect(lines[11]).toBe("  versions: omp-ui 0.30.0, omp not reported");
    expect(lines[12]).toBe("  favorites: none starred");
    expect(lines[13]).toBe("  ssh: 10.0.0.6 (port 22 closed); platform linux x64; project roots: none declared");
    expect(lines[14]).toBe("  system: Fedora Linux 44 (Workstation Edition); package managers: none found");
    expect(lines[16]).toMatch(/^- three: ready/);
    expect(lines[17]).toBe("  versions: omp-ui 0.30.0, omp not reported");
    expect(lines[18]).toBe("  favorites: none starred");
    expect(lines[19]).toBe("  ssh: austin@10.0.0.8 (port 22 not checked); platform linux x64; project roots: not reported");
    expect(lines[20]).toBe("  system: not reported; package managers: not reported");
    expect(lines[22]).toBe("- four: unreachable; preference normal");
    expect(lines[23]).toBe("  address: 10.0.0.7 (not connected)");
    expect(lines).toHaveLength(24);
  });

  it("prints the system line for a ready member without an address (no ssh line)", () => {
    const lines = formatFleetMachines([machine({ address: null, sshReachable: null }, { os: { name: "macOS", version: "15.1" } })]).split("\n");
    expect(lines).toEqual([
      expect.stringMatching(/^- studio: ready/),
      "  versions: omp-ui 0.30.0, omp not reported",
      "  favorites: none starred",
      "  system: macOS 15.1; package managers: dnf, flatpak, brew at /home/linuxbrew/.linuxbrew/bin/brew",
      "  - /srv/repos/app (no repository key)",
    ]);
  });

  it("prints starred favorites in order, or not reported for an older member (#956)", () => {
    const starred = formatFleetMachines([machine({ address: null }, { modelFavorites: ["a/one", "b/two"] })]).split("\n");
    expect(starred[2]).toBe("  favorites: a/one, b/two");
    const older = formatFleetMachines([machine({ address: null }, { modelFavorites: null })]).split("\n");
    expect(older[2]).toBe("  favorites: not reported (update omp-ui there to choose models)");
  });

  it("prints a concise capabilities line when report.capabilities is present and omits empty sections", () => {
    const full = formatFleetMachines([
      machine(
        { address: null, sshReachable: null },
        {
          capabilities: {
            platform: "linux",
            arch: "x64",
            gpus: [{ name: "RTX 4090", vramMb: 24576, vendor: "nvidia" }],
            toolchains: ["docker", "cuda", "rust"],
            tags: ["build"],
          },
        },
      ),
    ]).split("\n");
    expect(full).toContain(
      "  capabilities: linux/x64 · gpu: RTX 4090 (24 GB) · tools: docker, cuda, rust · tags: build",
    );

    const minimal = formatFleetMachines([
      machine(
        { address: null, sshReachable: null },
        {
          capabilities: {
            platform: "darwin",
            arch: "arm64",
            gpus: [],
            toolchains: [],
            tags: [],
          },
        },
      ),
    ]).split("\n");
    expect(minimal).toContain("  capabilities: darwin/arm64");
  });
});

describe("member OS and package managers (issue #905)", () => {
  it("appends the version to the OS label only when the name lacks it", () => {
    expect(fleetOsLabel({ name: "Fedora Linux 44 (Workstation Edition)", version: "44" })).toBe("Fedora Linux 44 (Workstation Edition)");
    expect(fleetOsLabel({ name: "macOS", version: "15.1" })).toBe("macOS 15.1");
    expect(fleetOsLabel({ name: "Windows 11 Pro", version: null })).toBe("Windows 11 Pro");
  });

  it("shape-checks a remote report's os", () => {
    expect(parseFleetHostOs({ name: "macOS", version: "15.1" })).toEqual({ name: "macOS", version: "15.1" });
    expect(parseFleetHostOs({ name: "Linux", version: null })).toEqual({ name: "Linux", version: null });
    expect(parseFleetHostOs(undefined)).toBeNull();
    expect(parseFleetHostOs({ name: "", version: null })).toBeNull();
    expect(parseFleetHostOs({ name: "x".repeat(129), version: null })).toBeNull();
    expect(parseFleetHostOs({ name: "bad\u0007name", version: null })).toBeNull();
    expect(parseFleetHostOs({ name: "Linux", version: "1".repeat(65) })).toBeNull();
    expect(parseFleetHostOs({ name: "Linux", version: 44 })).toBeNull();
  });

  it("drops invalid package-manager entries and keeps at most 16", () => {
    const good = { name: "dnf", path: "/usr/bin/dnf", onPath: true };
    expect(
      parseFleetPackageManagers([
        good,
        { name: "Brew", path: "/opt/homebrew/bin/brew", onPath: false },
        { name: "brew", path: "", onPath: false },
        { name: "brew", path: "/bad\u0000path", onPath: false },
        { name: "brew", path: "/opt/homebrew/bin/brew", onPath: "no" },
        null,
        "dnf",
        { name: "port", path: "/opt/local/bin/port", onPath: false },
      ]),
    ).toEqual([good, { name: "port", path: "/opt/local/bin/port", onPath: false }]);
    expect(parseFleetPackageManagers(Array.from({ length: 20 }, () => good))).toHaveLength(16);
    expect(parseFleetPackageManagers({ dnf: true })).toBeNull();
    expect(parseFleetPackageManagers(null)).toBeNull();
  });
});

describe("detached exec and Provider key rollout contracts (issue #905)", () => {
  const requester = { instanceId: "inst-a", label: "studio", kind: "user", sourceTabId: null } as const;
  const SECRET = "sk-test-SECRET-value-1234";

  it("parses a detached exec start with the exec request's rules", () => {
    const req = { requester, command: "dnf -y install ripgrep", cwd: null, timeoutMs: null };
    expect(parseFleetDetachedExecRequest(req)).toEqual(req);
    expect(() => parseFleetDetachedExecRequest({ ...req, detach: true })).toThrow("detached exec request contains unknown field detach");
    expect(() => parseFleetDetachedExecRequest({ ...req, command: " " })).toThrow("command must not be blank");
  });

  it("parses a poll strictly", () => {
    const req = { requester, execId: "e-1", waitMs: 25_000, cancel: false };
    expect(parseFleetExecPollRequest(req)).toEqual(req);
    expect(() => parseFleetExecPollRequest({ ...req, execId: "" })).toThrow("exec poll request.execId must be a non-empty id");
    expect(() => parseFleetExecPollRequest({ ...req, execId: "x".repeat(129) })).toThrow("execId");
    expect(() => parseFleetExecPollRequest({ ...req, waitMs: Number.NaN })).toThrow("exec poll request.waitMs must be a number");
    expect(() => parseFleetExecPollRequest({ ...req, cancel: "yes" })).toThrow("exec poll request.cancel must be true or false");
  });

  it("parses a Provider key rollout and never echoes a value", () => {
    const req = { requester, keys: [{ envName: "ANTHROPIC_API_KEY", value: SECRET }] };
    expect(parseFleetProviderKeysRequest(req)).toEqual(req);
    const refusals = [
      { requester, keys: [] },
      { requester, keys: [{ envName: SECRET, value: SECRET }] },
      { requester, keys: [{ envName: "NOT_A_PROVIDER", value: SECRET }] },
      {
        requester,
        keys: [
          { envName: "ANTHROPIC_API_KEY", value: SECRET },
          { envName: "ANTHROPIC_API_KEY", value: SECRET },
        ],
      },
      { requester, keys: [{ envName: "ANTHROPIC_API_KEY", value: "" }] },
      { requester, keys: [{ envName: "ANTHROPIC_API_KEY", value: `${SECRET}${"x".repeat(8_192)}` }] },
      { requester, keys: [{ envName: "ANTHROPIC_API_KEY", value: SECRET, extra: SECRET }] },
    ];
    const messages = refusals.map((r) => {
      try {
        parseFleetProviderKeysRequest(r);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("expected a refusal");
    });
    for (const message of messages) expect(message).not.toContain(SECRET);
    expect(messages[1]).toBe("provider keys request.keys[0].envName is not a known provider variable");
    expect(messages[2]).toBe("provider keys request.keys[0].envName is not a known provider variable");
    expect(messages[3]).toBe("provider keys request.keys[1]: ANTHROPIC_API_KEY appears more than once");
    expect(messages[4]).toContain("the value for ANTHROPIC_API_KEY must be a non-empty string");
  });

  it("parses the detach flag and the poll tool's bounds", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_exec", { machine: "studio", command: "make", detach: true })).toEqual({
      ok: true,
      tool: "exec",
      args: { machine: "studio", command: "make", cwd: null, timeoutMs: null, detach: true },
    });
    expect(parseFleetToolArguments("omp-ui_fleet_exec", { machine: "studio", command: "make", detach: "yes" })).toEqual({
      ok: false,
      reason: "detach must be true or false",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_exec_poll", { machine: " studio ", execId: " e-1 " })).toEqual({
      ok: true,
      tool: "execPoll",
      args: { machine: "studio", execId: "e-1", cancel: false, waitMs: null },
    });
    expect(parseFleetToolArguments("omp-ui_fleet_exec_poll", { machine: "studio", execId: "e-1", cancel: true, waitMs: 0 })).toEqual({
      ok: true,
      tool: "execPoll",
      args: { machine: "studio", execId: "e-1", cancel: true, waitMs: 0 },
    });
    const refusal = (args: unknown) => parseFleetToolArguments("omp-ui_fleet_exec_poll", args);
    expect(refusal({ machine: "", execId: "e-1" })).toEqual({ ok: false, reason: "machine must be a non-empty string" });
    expect(refusal({ machine: "studio", execId: " " })).toEqual({ ok: false, reason: "execId must be a non-empty string" });
    expect(refusal({ machine: "studio", execId: "e-1", cancel: 1 })).toEqual({ ok: false, reason: "cancel must be true or false" });
    for (const waitMs of [-1, 25_001, 1.5, "100"]) {
      expect(refusal({ machine: "studio", execId: "e-1", waitMs })).toEqual({ ok: false, reason: "waitMs must be a whole number from 0 to 25000" });
    }
    expect(refusal({ machine: "studio", execId: "e-1", command: "ls" })).toEqual({ ok: false, reason: 'unknown argument "command"' });
  });

  it("translates the tool arguments into requests, the poll defaulting to the longest wait", () => {
    const machines: FleetMachine[] = [
      {
        key: "r1",
        nickname: "studio",
        status: "ready",
        error: null,
        preference: "normal",
        receivedAt: NOW,
        grantRung: "full",
        grantCeiling: null,
        memberExecEnabled: null,
        report: report(),
        address: "10.0.0.5",
        sshReachable: true,
        maintenance: null,
      },
    ];
    expect(fleetToolExecRequest({ machine: "Studio", command: "make", cwd: null, timeoutMs: null, detach: true }, machines)).toEqual({
      ok: true,
      machineKey: "r1",
      detach: true,
      request: { command: "make", cwd: null, timeoutMs: null },
    });
    expect(fleetToolExecPollRequest({ machine: "studio", execId: "e-1", cancel: false, waitMs: null }, machines)).toEqual({
      ok: true,
      machineKey: "r1",
      request: { execId: "e-1", waitMs: FLEET_EXEC_POLL_WAIT_MAX_MS, cancel: false },
    });
    expect(fleetToolExecPollRequest({ machine: "nope", execId: "e-1", cancel: false, waitMs: 5 }, machines).ok).toBe(false);
  });
});

describe("fleet remote version update rules", () => {
  it("accepts a plain version and a bounded prerelease, refuses everything else", () => {
    for (const good of ["1.2.3", "0.0.0", "18.13.1-rc.1", "1.2.3-" + "a".repeat(60)]) {
      expect(FLEET_VERSION_PATTERN.test(good), good).toBe(true);
    }
    for (const bad of ["", "1.2", "1.2.3.4", "v1.2.3", "1.2.3 ", "latest", "1.2.3-", "1.2.3-rc\u0007", "1.2.3-" + "a".repeat(61)]) {
      expect(FLEET_VERSION_PATTERN.test(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it("answers all-null/false for an old peer's report and keeps the valid facts of a new one", () => {
    const blank = {
      ompVersion: null,
      ompPath: null,
      ompPinned: false,
      ompBelowMinimum: false,
      packageFormat: null,
      appLatestVersion: null,
      appUpdateStaged: false,
    };
    expect(parseFleetUpdateFacts({})).toEqual(blank);
    expect(parseFleetUpdateFacts(undefined)).toEqual(blank);
    expect(parseFleetUpdateFacts(null)).toEqual(blank);
    const fresh = {
      ompVersion: "18.13.1",
      ompPath: "/home/austin/.omp/bin/omp",
      ompPinned: true,
      ompBelowMinimum: true,
      packageFormat: "appimage" as const,
      appLatestVersion: "0.31.0",
      appUpdateStaged: true,
    };
    expect(parseFleetUpdateFacts(fresh)).toEqual(fresh);
  });

  it("drops garbage update facts instead of trusting the peer", () => {
    const blank = parseFleetUpdateFacts({});
    expect(
      parseFleetUpdateFacts({
        ompVersion: "latest",
        ompPath: "/bad\u0007path",
        ompPinned: "yes",
        ompBelowMinimum: 1,
        packageFormat: "snap",
        appLatestVersion: 31,
        appUpdateStaged: "true",
      }),
    ).toEqual(blank);
    expect(parseFleetUpdateFacts({ ompPath: "x".repeat(4_097) }).ompPath).toBeNull();
    expect(parseFleetUpdateFacts({ ompVersion: "1.2.3", packageFormat: "nsis" })).toEqual({
      ...blank,
      ompVersion: "1.2.3",
      packageFormat: "nsis",
    });
  });

  it("calls the app update available only when latest outranks current", () => {
    expect(fleetAppUpdateAvailable("0.30.0", "0.31.0")).toBe(true);
    expect(fleetAppUpdateAvailable("0.30.0", "0.30.0")).toBe(false);
    expect(fleetAppUpdateAvailable("0.31.0", "0.30.0")).toBe(false);
    expect(fleetAppUpdateAvailable("0.30.0", null)).toBe(false);
  });

  it("prints the versions line with parentheticals only when a fact is true", () => {
    expect(fleetVersionsLine(report())).toBe("versions: omp-ui 0.30.0, omp not reported");
    expect(fleetVersionsLine(report({ ompVersion: "18.13.1" }))).toBe("versions: omp-ui 0.30.0, omp 18.13.1");
    expect(fleetVersionsLine(report({ appLatestVersion: "0.31.0" }))).toBe(
      "versions: omp-ui 0.30.0 (update available: 0.31.0), omp not reported",
    );
    expect(fleetVersionsLine(report({ appLatestVersion: "0.31.0", appUpdateStaged: true }))).toBe(
      "versions: omp-ui 0.30.0 (update staged), omp not reported",
    );
    expect(fleetVersionsLine(report({ version: "0.31.0", appLatestVersion: "0.31.0" }))).toBe(
      "versions: omp-ui 0.31.0, omp not reported",
    );
    expect(fleetVersionsLine(report({ ompVersion: "18.9.0", ompPinned: true, ompBelowMinimum: true }))).toBe(
      "versions: omp-ui 0.30.0, omp 18.9.0 (below the harness floor | pinned)",
    );
    expect(fleetVersionsLine(report({ appLatestVersion: "0.31.0", ompPinned: true }))).toBe(
      "versions: omp-ui 0.30.0 (update available: 0.31.0), omp not reported (pinned)",
    );
  });
});

describe("fleet update request parsers", () => {
  const requester = { instanceId: "inst-a", label: "studio", kind: "agent", sourceTabId: "tab-1" } as const;

  it("accepts the full local shape and defaults version and allowLiveSessions", () => {
    expect(parseFleetUpdateRequest({ target: "app", action: "check", version: null, allowLiveSessions: true }, "req")).toEqual({
      target: "app",
      action: "check",
      version: null,
      allowLiveSessions: true,
    });
    expect(parseFleetUpdateRequest({ target: "omp", action: "stage" }, "req")).toEqual({
      target: "omp",
      action: "stage",
      version: null,
      allowLiveSessions: false,
    });
    expect(parseFleetUpdateRequest({ target: "app", action: "stage", version: "18.13.1-rc.1" }, "req").version).toBe("18.13.1-rc.1");
  });

  it.each([
    ["an unknown key", { target: "app", action: "check", extra: 1 }],
    ["a bad target", { target: "firmware", action: "check" }],
    ["a bad action", { target: "app", action: "reboot" }],
    ["omp plus apply", { target: "omp", action: "apply" }],
    ["a version on a check", { target: "app", action: "check", version: "1.2.3" }],
    ["a garbage version", { target: "app", action: "stage", version: "latest" }],
    ["a non-string version", { target: "app", action: "stage", version: 3 }],
    ["a non-boolean allowLiveSessions", { target: "app", action: "apply", allowLiveSessions: "yes" }],
  ])("rejects %s", (_label, raw) => {
    expect(() => parseFleetUpdateRequest(raw, "fleet update request")).toThrow();
  });

  it("names the exact rule it broke", () => {
    expect(() => parseFleetUpdateRequest({ target: "omp", action: "apply" }, "req")).toThrow(
      "the omp binary installs as it downloads; there is no separate apply for it",
    );
    expect(() => parseFleetUpdateRequest({ target: "app", action: "check", version: "1.2.3" }, "req")).toThrow(
      "a version belongs on stage, not on a check",
    );
    expect(() => parseFleetUpdateRequest({ target: "app", action: "stage", version: "nope" }, "req")).toThrow(
      "req.version must be a version like 18.13.1",
    );
    expect(() => parseFleetUpdateRequest("app", "req")).toThrow("req must be an object");
  });

  it("parses the member request: the requester rides beside the body", () => {
    const raw = { requester, target: "app", action: "apply", version: null, allowLiveSessions: true };
    expect(parseFleetUpdateMemberRequest(raw)).toEqual(raw);
    expect(() => parseFleetUpdateMemberRequest({ ...raw, extra: 1 })).toThrow("fleet update request contains unknown field extra");
    expect(() => parseFleetUpdateMemberRequest({ ...raw, requester: { ...requester, kind: "robot" } })).toThrow(
      "fleet update request.requester.kind must be user, agent, webhook, mcp, or routine",
    );
    expect(() => parseFleetUpdateMemberRequest({ target: "app", action: "check" })).toThrow("fleet update request.requester must be an object");
  });

  it("parses the maintenance poll strictly", () => {
    const raw = { requester, jobId: "job-1", waitMs: 25_000 };
    expect(parseFleetUpdatePollRequest(raw)).toEqual(raw);
    expect(() => parseFleetUpdatePollRequest({ ...raw, cancel: false })).toThrow(
      "fleet update poll request contains unknown field cancel",
    );
    expect(() => parseFleetUpdatePollRequest({ ...raw, jobId: "" })).toThrow("fleet update poll request.jobId must be a non-empty id");
    expect(() => parseFleetUpdatePollRequest({ ...raw, waitMs: "soon" })).toThrow("fleet update poll request.waitMs must be a number");
    expect(() => parseFleetUpdatePollRequest({ ...raw, waitMs: Number.NaN })).toThrow("fleet update poll request.waitMs must be a number");
  });
});

describe("omp-ui_fleet_update tool arguments", () => {
  it("accepts the full shape and defaults version to null", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: " studio ", target: "app", action: "check" })).toEqual({
      ok: true,
      tool: "update",
      args: { machine: "studio", target: "app", action: "check", version: null },
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "omp", action: "update", version: "18.13.1" })).toEqual({
      ok: true,
      tool: "update",
      args: { machine: "studio", target: "omp", action: "update", version: "18.13.1" },
    });
  });

  it("requires machine and refuses unknown arguments", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_update", { target: "app", action: "check" })).toEqual({
      ok: false,
      reason: "machine must be a non-empty string",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: " ", target: "app", action: "check" })).toEqual({
      ok: false,
      reason: "machine must be a non-empty string",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "app", action: "check", force: true })).toEqual({
      ok: false,
      reason: 'unknown argument "force"',
    });
  });

  it("keeps target and action inside their enums", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "kernel", action: "check" })).toEqual({
      ok: false,
      reason: "target must be omp or app",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "app", action: "restart" })).toEqual({
      ok: false,
      reason: "action must be check, update, or apply",
    });
  });

  it("refuses a version that does not look like a version", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "app", action: "update", version: "latest" })).toEqual({
      ok: false,
      reason: "version must look like 18.13.1",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "app", action: "check", version: "1.2.3" })).toEqual({
      ok: false,
      reason: "a version belongs on action update, not check",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "app", action: "apply", version: "1.2.3" })).toEqual({
      ok: false,
      reason: "a version belongs on action update, not apply",
    });
  });

  it("refuses to apply the omp binary", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_update", { machine: "studio", target: "omp", action: "apply" })).toEqual({
      ok: false,
      reason: "the omp binary installs as it downloads; use action update",
    });
  });

  it("translates the agent action into the wire request, live sessions never allowed", () => {
    const machines: FleetMachine[] = [
      {
        key: LOCAL_MACHINE_KEY,
        nickname: null,
        status: "ready",
        error: null,
        preference: "normal",
        receivedAt: NOW,
        grantRung: null,
        grantCeiling: null,
        memberExecEnabled: null,
        report: report(),
        address: null,
        sshReachable: null,
        maintenance: null,
      },
      {
        key: "r1",
        nickname: "studio",
        status: "ready",
        error: null,
        preference: "normal",
        receivedAt: NOW,
        grantRung: "full",
        grantCeiling: null,
        memberExecEnabled: null,
        report: report(),
        address: "10.0.0.5",
        sshReachable: true,
        maintenance: null,
      },
    ];
    expect(fleetToolUpdateRequest({ machine: "This Computer", target: "app", action: "apply", version: null }, machines)).toEqual({
      ok: true,
      machineKey: LOCAL_MACHINE_KEY,
      request: { target: "app", action: "apply", version: null, allowLiveSessions: false },
    });
    expect(fleetToolUpdateRequest({ machine: "Studio", target: "omp", action: "update", version: "18.13.1" }, machines)).toEqual({
      ok: true,
      machineKey: "r1",
      request: { target: "omp", action: "stage", version: "18.13.1", allowLiveSessions: false },
    });
    expect(fleetToolUpdateRequest({ machine: "nope", target: "app", action: "check", version: null }, machines).ok).toBe(false);
  });
});

describe("omp-ui_session_status waitMs (#958)", () => {
  it("defaults to 0 and accepts whole numbers up to the cap", () => {
    expect(parseSessionToolArguments("omp-ui_session_status", { dispatchId: " d-1 " })).toEqual({ ok: true, tool: "status", selector: { dispatchId: "d-1" }, waitMs: 0 });
    expect(parseSessionToolArguments("omp-ui_session_status", { batchId: "b", waitMs: FLEET_STATUS_WAIT_MAX_MS })).toEqual({
      ok: true,
      tool: "status",
      selector: { batchId: "b" },
      waitMs: FLEET_STATUS_WAIT_MAX_MS,
    });
  });

  it.each([-1, FLEET_STATUS_WAIT_MAX_MS + 1, 1.5, "100", null])("refuses waitMs %j", (waitMs) => {
    expect(parseSessionToolArguments("omp-ui_session_status", { dispatchId: "d", waitMs })).toEqual({
      ok: false,
      reason: `waitMs must be a whole number from 0 to ${FLEET_STATUS_WAIT_MAX_MS}`,
    });
  });
});

describe("omp-ui_session_send (#959)", () => {
  const requester = { instanceId: "inst-a", label: "studio", kind: "agent", sourceTabId: "tab-1" } as const;
  const send = (args: unknown) => parseSessionToolArguments("omp-ui_session_send", args);

  it("defaults to queue and trims the dispatchId, never the message", () => {
    expect(send({ dispatchId: " d-1 ", message: " go on " })).toEqual({ ok: true, tool: "send", args: { dispatchId: "d-1", message: " go on ", mode: "queue" } });
    expect(send({ dispatchId: "d-1", message: "stop", mode: "steer" })).toEqual({ ok: true, tool: "send", args: { dispatchId: "d-1", message: "stop", mode: "steer" } });
  });

  it.each([
    [{ dispatchId: "d", message: "m", extra: 1 }, 'unknown argument "extra"'],
    [{ message: "m" }, "dispatchId must be a non-empty string"],
    [{ dispatchId: " ", message: "m" }, "dispatchId must be a non-empty string"],
    [{ dispatchId: "d", message: "  " }, "message must not be blank"],
    [{ dispatchId: "d" }, "message must not be blank"],
    [{ dispatchId: "d", message: "x".repeat(FLEET_SEND_MAX + 1) }, `message exceeds ${FLEET_SEND_MAX} characters`],
    [{ dispatchId: "d", message: "m", mode: "now" }, "mode must be queue or steer"],
  ])("refuses %j", (args, reason) => {
    expect(send(args)).toEqual({ ok: false, reason });
  });

  it("parses a send request strictly", () => {
    const req = { requester, dispatchId: "d-1", message: "hi", mode: "queue" };
    expect(parseFleetSendRequest(req)).toEqual(req);
    expect(() => parseFleetSendRequest({ ...req, extra: true })).toThrow();
    expect(() => parseFleetSendRequest({ ...req, mode: undefined })).toThrow();
    expect(() => parseFleetSendRequest({ ...req, message: " " })).toThrow();
    expect(() => parseFleetSendRequest({ ...req, message: "x".repeat(FLEET_SEND_MAX + 1) })).toThrow();
    expect(() => parseFleetSendRequest({ ...req, dispatchId: "" })).toThrow();
    expect(() => parseFleetSendRequest({ ...req, requester: undefined })).toThrow();
  });
});

describe("omp-ui_session_finish landedOn (#1013)", () => {
  const finishRequester = {
    instanceId: "inst-a",
    label: "studio",
    kind: "agent",
    sourceTabId: "tab-1",
  } as const;
  const req = { requester: finishRequester, dispatchId: "d-1" };
  it("parses landedOn strictly and keeps the older two-field shape decoding", () => {
    expect(parseFleetFinishRequest(req)).toEqual(req);
    // An absent field emits NO own key: byte-identical to what an older peer sent.
    expect(Object.keys(parseFleetFinishRequest(req))).toEqual(["requester", "dispatchId"]);
    expect(parseFleetFinishRequest({ ...req, landedOn: "release/9" })).toEqual({ ...req, landedOn: "release/9" });
    expect(() => parseFleetFinishRequest({ ...req, landedOn: "" })).toThrow();
    expect(() => parseFleetFinishRequest({ ...req, landedOn: 7 })).toThrow();
    expect(() => parseFleetFinishRequest({ ...req, landedOn: null })).toThrow();
    expect(() => parseFleetFinishRequest({ ...req, extra: true })).toThrow();
  });

  it("parses the tool argument trimmed, and refuses empty or wrong-typed landedOn", () => {
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: " d-1 " })).toEqual({
      ok: true,
      tool: "finish",
      args: { dispatchId: "d-1" },
    });
    const bare = parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1" });
    if (!bare.ok || bare.tool !== "finish") throw new Error("bare finish args must parse");
    expect(Object.keys(bare.args)).toEqual(["dispatchId"]);
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1", landedOn: " feature/x " })).toEqual({
      ok: true,
      tool: "finish",
      args: { dispatchId: "d-1", landedOn: "feature/x" },
    });
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1", landedOn: "  " })).toEqual({
      ok: false,
      reason: "landedOn must be a non-empty branch name",
    });
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1", landedOn: 7 })).toEqual({
      ok: false,
      reason: "landedOn must be a non-empty branch name",
    });
    expect(parseSessionToolArguments("omp-ui_session_finish", { dispatchId: "d-1", bogus: true })).toEqual({
      ok: false,
      reason: 'unknown argument "bogus"',
    });
  });
});

describe("omp-ui_session_stop / omp-ui_session_settle arguments (#1400)", () => {
  it("parses dispatchId only, trimmed, discriminating stop from settle", () => {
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
    const bare = parseSessionToolArguments("omp-ui_session_stop", { dispatchId: "d-1" });
    if (!bare.ok || bare.tool !== "stop") throw new Error("bare stop args must parse");
    expect(Object.keys(bare.args)).toEqual(["dispatchId"]);
  });

  it("refuses unknown keys and blank, absent, or wrong-typed dispatchId", () => {
    expect(parseSessionToolArguments("omp-ui_session_stop", { dispatchId: "d-1", landedOn: "x" })).toEqual({
      ok: false,
      reason: 'unknown argument "landedOn"',
    });
    expect(parseSessionToolArguments("omp-ui_session_settle", { dispatchId: "  " })).toEqual({
      ok: false,
      reason: "dispatchId must be a non-empty string",
    });
    expect(parseSessionToolArguments("omp-ui_session_settle", {})).toEqual({
      ok: false,
      reason: "dispatchId must be a non-empty string",
    });
    expect(parseSessionToolArguments("omp-ui_session_settle", { dispatchId: 7 })).toEqual({
      ok: false,
      reason: "dispatchId must be a non-empty string",
    });
  });
});

describe("omp-ui_fleet_grant_raise arguments (#1393)", () => {
  it("parses a valid call with trimmed machine", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: " box-b ", rung: "manage" })).toEqual({
      ok: true,
      tool: "grantRaise",
      args: { machine: "box-b", rung: "manage" },
    });
    for (const rung of ["manage", "full", "terminal"]) {
      expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "box-b", rung })).toEqual({
        ok: true,
        tool: "grantRaise",
        args: { machine: "box-b", rung },
      });
    }
  });

  it("refuses an unknown key, a rung outside the raise set, and an empty machine", () => {
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "box-b", rung: "manage", secret: "x" })).toEqual({
      ok: false,
      reason: 'unknown argument "secret"',
    });
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "box-b", rung: "dispatch" })).toEqual({
      ok: false,
      reason: "rung must be one of: manage, full, terminal",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "box-b", rung: "observe" })).toEqual({
      ok: false,
      reason: "rung must be one of: manage, full, terminal",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "  ", rung: "manage" })).toEqual({
      ok: false,
      reason: "machine must be a non-empty string",
    });
    expect(parseFleetToolArguments("omp-ui_fleet_grant_raise", { machine: "box-b" })).toEqual({
      ok: false,
      reason: "rung must be one of: manage, full, terminal",
    });
  });
});

describe("dispatch tool planMode (#942)", () => {
  const local: FleetMachine = {
    key: LOCAL_MACHINE_KEY,
    nickname: null,
    status: "ready",
    error: null,
    preference: "normal",
    receivedAt: NOW,
    grantRung: null,
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({
      projects: [
        {
          path: "/work/app",
          name: "app",
          repositoryKey: null,
          headCommit: null,
          providerReady: true,
          advisor: false,
          advisorModel: null,
        },
      ],
    }),
    address: null,
    sshReachable: null,
    maintenance: null,
  };

  it("defaults planMode to false when omitted", () => {
    const parsed = parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "p", project: "/work/app" });
    if (!parsed.ok || parsed.tool !== "dispatch") throw new Error("expected dispatch args");
    expect(parsed.args.planMode).toBe(false);
  });

  it("carries planMode true through to the explicit dispatch request", () => {
    const parsed = parseSessionToolArguments("omp-ui_session_dispatch", {
      prompt: "p",
      project: "/work/app",
      machines: ["this computer"],
      planMode: true,
    });
    if (!parsed.ok || parsed.tool !== "dispatch") throw new Error("expected dispatch args");
    expect(parsed.args.planMode).toBe(true);
    const result = sessionToolDispatchRequest(parsed.args, [local]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.request.planMode).toBe(true);
    expect(result.request.targets).toEqual({ kind: "explicit", picks: [{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }] });
  });

  it("refuses a non-boolean planMode", () => {
    expect(parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "p", project: "/work/app", planMode: "yes" })).toEqual({
      ok: false,
      reason: "planMode must be true or false",
    });
  });
});

describe("dispatch tool defaults to this computer (#943)", () => {
  const KEY = "github.com/acme/app";
  const project = (path: string, patch: Partial<FleetHostProject> = {}): FleetHostProject => ({
    path,
    name: "app",
    repositoryKey: KEY,
    headCommit: null,
    providerReady: true,
    advisor: false,
    advisorModel: null,
    ...patch,
  });
  const machine = (key: string, nickname: string | null, projects: FleetHostProject[], patch: Partial<FleetMachine> = {}): FleetMachine => ({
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
  });
  const args = (patch: Partial<SessionToolDispatchArgs> = {}): SessionToolDispatchArgs => ({
    prompt: "p",
    title: null,
    project: "/work/app",
    machines: null,
    count: null,
    workspace: "worktree",
    planMode: false,
    model: null,
    thinkingLevel: null,
    ...patch,
  });
  const targets = (a: SessionToolDispatchArgs, machines: FleetMachine[]) => {
    const result = sessionToolDispatchRequest(a, machines);
    if (!result.ok) throw new Error(result.reason);
    return result.request.targets;
  };
  const local = machine(LOCAL_MACHINE_KEY, null, [project("/work/app")]);
  const studio = machine("r1", "studio", [project("/srv/app")]);
  const HERE = { kind: "explicit", picks: [{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }] };

  it("starts one session on this computer for a local path", () => {
    expect(targets(args(), [local, studio])).toEqual(HERE);
  });

  it("takes this computer's checkout for a repository key even when a member is listed first", () => {
    expect(targets(args({ project: "GitHub.com/Acme/App" }), [studio, local])).toEqual(HERE);
  });

  it("places automatically when this computer has no checkout of the repository", () => {
    expect(targets(args({ project: KEY }), [machine(LOCAL_MACHINE_KEY, null, []), studio])).toEqual({
      kind: "auto",
      reference: { machineKey: "r1", projectCwd: "/srv/app" },
      count: 1,
    });
  });

  it("places automatically when this computer's checkout has no ready model provider", () => {
    const unready = machine(LOCAL_MACHINE_KEY, null, [project("/work/app", { providerReady: false })]);
    expect(targets(args(), [unready, studio])).toEqual({
      kind: "auto",
      reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" },
      count: 1,
    });
  });

  it("places automatically when this computer is Manual only", () => {
    const manual = machine(LOCAL_MACHINE_KEY, null, [project("/work/app")], { preference: "manual" });
    expect(targets(args(), [manual, studio])).toEqual({
      kind: "auto",
      reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" },
      count: 1,
    });
  });

  it("places every copy automatically when count asks for more than one", () => {
    expect(targets(args({ count: 2 }), [local, studio])).toEqual({
      kind: "auto",
      reference: { machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" },
      count: 2,
    });
  });
});

describe("non-git projects in fleet dispatch and machines listing (#1581)", () => {
  const project = (p: string, patch: Partial<FleetHostProject> = {}): FleetHostProject => ({
    path: p,
    name: "plain",
    repositoryKey: null,
    headCommit: null,
    providerReady: true,
    advisor: false,
    advisorModel: null,
    ...patch,
  });
  const localMachine = (projects: FleetHostProject[], patch: Partial<FleetMachine> = {}): FleetMachine => ({
    key: LOCAL_MACHINE_KEY,
    nickname: null,
    status: "ready",
    error: null,
    preference: "normal",
    receivedAt: NOW,
    grantRung: null,
    grantCeiling: null,
    memberExecEnabled: null,
    report: report({ projects }),
    address: null,
    sshReachable: null,
    maintenance: null,
    ...patch,
  });
  const dispatchArgs = (patch: Partial<SessionToolDispatchArgs> = {}): SessionToolDispatchArgs => ({
    prompt: "inspect notes",
    title: null,
    project: "/work/plain",
    machines: null,
    count: null,
    workspace: null,
    planMode: false,
    model: null,
    thinkingLevel: null,
    ...patch,
  });

  it("parseSessionToolArguments preserves omitted workspace as null and explicit values verbatim", () => {
    const omitted = parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "p", project: "/work/plain" });
    expect(omitted).toMatchObject({ ok: true, tool: "dispatch", args: { workspace: null } });
    const explicitWt = parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "p", project: "/work/plain", workspace: "worktree" });
    expect(explicitWt).toMatchObject({ ok: true, tool: "dispatch", args: { workspace: "worktree" } });
    const explicitCo = parseSessionToolArguments("omp-ui_session_dispatch", { prompt: "p", project: "/work/plain", workspace: "checkout" });
    expect(explicitCo).toMatchObject({ ok: true, tool: "dispatch", args: { workspace: "checkout" } });
  });

  it("auto-falls back omitted workspace to checkout for a single-copy non-git project", () => {
    const local = localMachine([project("/work/plain", { isGitRepo: false })]);
    const localDefault = sessionToolDispatchRequest(dispatchArgs(), [local]);
    expect(localDefault).toMatchObject({ ok: true, request: { workspace: "checkout" } });

    const explicitLocal = sessionToolDispatchRequest(dispatchArgs({ machines: ["this computer"] }), [local]);
    expect(explicitLocal).toMatchObject({ ok: true, request: { workspace: "checkout" } });

    const autoSingle = sessionToolDispatchRequest(dispatchArgs(), [localMachine([project("/work/plain", { isGitRepo: false })], { preference: "manual" })]);
    expect(autoSingle).toMatchObject({
      ok: true,
      request: { workspace: "checkout", targets: { kind: "auto", count: 1 } },
    });
  });

  it("keeps omitted workspace as worktree when isGitRepo is true or omitted, and honors explicit worktree", () => {
    const gitLocal = localMachine([project("/work/git", { isGitRepo: true })]);
    expect(sessionToolDispatchRequest(dispatchArgs({ project: "/work/git" }), [gitLocal])).toMatchObject({
      ok: true,
      request: { workspace: "worktree" },
    });

    const olderPeer = localMachine([project("/work/legacy")]);
    expect(sessionToolDispatchRequest(dispatchArgs({ project: "/work/legacy" }), [olderPeer])).toMatchObject({
      ok: true,
      request: { workspace: "worktree" },
    });

    const nonGit = localMachine([project("/work/plain", { isGitRepo: false })]);
    expect(sessionToolDispatchRequest(dispatchArgs({ workspace: "worktree" }), [nonGit])).toMatchObject({
      ok: true,
      request: { workspace: "worktree" },
    });
  });

  it("refuses multi-copy dispatches on a non-git project when workspace is omitted", () => {
    const nonGit = localMachine([project("/work/plain", { isGitRepo: false })]);
    expect(sessionToolDispatchRequest(dispatchArgs({ count: 2 }), [nonGit])).toEqual({
      ok: false,
      reason: '"/work/plain" is not a git repository, so it cannot run multiple copies in parallel worktrees',
    });
    expect(
      sessionToolDispatchRequest(dispatchArgs({ machines: ["this computer", "this computer"] }), [nonGit]),
    ).toEqual({
      ok: false,
      reason: '"/work/plain" is not a git repository, so it cannot run multiple copies in parallel worktrees',
    });
  });

  it("formatFleetMachines prints (not a git repo) only when repositoryKey is null and isGitRepo is false", () => {
    const text = formatFleetMachines([
      localMachine([
        project("/work/plain", { isGitRepo: false }),
        project("/work/git-local", { isGitRepo: true }),
        project("/work/legacy"),
        project("/work/repo", { repositoryKey: "github.com/acme/repo", isGitRepo: true }),
      ]),
    ]);
    expect(text).toContain("  - /work/plain (not a git repo)");
    expect(text).toContain("  - /work/git-local (no repository key)");
    expect(text).toContain("  - /work/legacy (no repository key)");
    expect(text).toContain("  - /work/repo (github.com/acme/repo)");
  });
});

describe("dispatch model choice (#956)", () => {
  const LUNA = "openrouter/openai/gpt-5.6-luna";
  const FLASH = "zai/glm-flash";
  const PLAIN = "acme/plain";
  const catalog = {
    discovered: true,
    error: null,
    models: [
      { provider: "openrouter", id: "openai/gpt-5.6-luna", name: "Luna", thinking: { efforts: ["low", "medium", "high", "xhigh", "max"] } },
      { provider: "zai", id: "glm-flash", name: "GLM Flash", thinking: { efforts: ["low", "high", "max"] } },
      { provider: "acme", id: "plain", name: "Plain" },
    ],
  };
  const input = (patch: Partial<FleetModelChoiceInput> = {}): FleetModelChoiceInput => ({
    requestedModel: null,
    requestedLevel: null,
    favoritesFirst: true,
    catalog,
    favorites: [],
    projectModel: "proj/pinned",
    seedLevel: "medium",
    reachable: async () => true,
    ...patch,
  });

  it("takes a requested model in the catalog", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: FLASH, seedLevel: "high" }))).toEqual({
      ok: true,
      choice: { model: FLASH, thinkingLevel: "high" },
    });
  });

  it("refuses a requested model missing from the catalog", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: "x/missing" }))).toEqual({
      ok: false,
      reason: "model x/missing is not in this machine's model catalog",
    });
  });

  it("refuses a :level suffix whose base model exists", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: `${LUNA}:low` }))).toEqual({
      ok: false,
      reason: "pass the level as thinkingLevel, not a :low suffix on model",
    });
  });

  it("refuses a requested model when the catalog is unreadable, naming the error", async () => {
    const unread = { models: [], discovered: false, error: "omp models timed out" };
    expect(await resolveFleetModelChoice(input({ requestedModel: LUNA, catalog: unread }))).toEqual({
      ok: false,
      reason: "could not read the model catalog here (omp models timed out)",
    });
  });

  it("refuses a requested model whose endpoint does not answer", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: LUNA, reachable: async () => false }))).toEqual({
      ok: false,
      reason: `model ${LUNA}'s provider endpoint did not answer here`,
    });
  });

  it("an agent default skips an uncatalogued and an unreachable favorite, taking the third", async () => {
    const probed: string[] = [];
    const result = await resolveFleetModelChoice(
      input({
        favorites: ["x/missing", LUNA, FLASH, PLAIN],
        reachable: async (m) => {
          probed.push(m);
          return m !== LUNA;
        },
      }),
    );
    expect(result).toEqual({ ok: true, choice: { model: FLASH, thinkingLevel: null } });
    expect(probed).toEqual([LUNA, FLASH]);
  });

  it("a user default keeps the project chain and the seed", async () => {
    expect(await resolveFleetModelChoice(input({ favoritesFirst: false, favorites: [LUNA] }))).toEqual({
      ok: true,
      choice: { model: "proj/pinned", thinkingLevel: "medium" },
    });
  });

  it("falls back to the project chain and the seed when no favorite is runnable", async () => {
    expect(await resolveFleetModelChoice(input({ favorites: ["x/missing", LUNA], reachable: async () => false }))).toEqual({
      ok: true,
      choice: { model: "proj/pinned", thinkingLevel: "medium" },
    });
  });

  it("refuses a level the model does not offer, listing its levels", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: FLASH, requestedLevel: "medium" }))).toEqual({
      ok: false,
      reason: `model ${FLASH} has no thinking level medium (it offers: low, high, max)`,
    });
  });

  it("refuses a level on a model with no levels", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: PLAIN, requestedLevel: "low" }))).toEqual({
      ok: false,
      reason: `model ${PLAIN} has no thinking levels; omit thinkingLevel`,
    });
  });

  it("always accepts auto", async () => {
    expect(await resolveFleetModelChoice(input({ requestedModel: PLAIN, requestedLevel: "auto" }))).toEqual({
      ok: true,
      choice: { model: PLAIN, thinkingLevel: "auto" },
    });
    expect(await resolveFleetModelChoice(input({ projectModel: null, requestedLevel: "auto" }))).toEqual({
      ok: true,
      choice: { model: null, thinkingLevel: "auto" },
    });
  });

  it("refuses a concrete level when no model resolves", async () => {
    expect(await resolveFleetModelChoice(input({ projectModel: null, requestedLevel: "high" }))).toEqual({
      ok: false,
      reason: "thinkingLevel high needs a model: pass model, or star a favorite on that machine",
    });
  });

  it("accepts a concrete level as given on an uncatalogued project-chain model", async () => {
    expect(await resolveFleetModelChoice(input({ requestedLevel: "turbo" }))).toEqual({
      ok: true,
      choice: { model: "proj/pinned", thinkingLevel: "turbo" },
    });
  });

  it("drops a seed level the favorite does not offer", async () => {
    expect(await resolveFleetModelChoice(input({ favorites: [PLAIN] }))).toEqual({
      ok: true,
      choice: { model: PLAIN, thinkingLevel: null },
    });
  });

  it("keeps an auto seed on a favorite", async () => {
    expect(await resolveFleetModelChoice(input({ favorites: [PLAIN], seedLevel: "auto" }))).toEqual({
      ok: true,
      choice: { model: PLAIN, thinkingLevel: "auto" },
    });
  });

  it("prefers preferredModel over favorites when catalogued and reachable (#1329)", async () => {
    expect(
      await resolveFleetModelChoice(input({ preferredModel: FLASH, favorites: [LUNA], seedLevel: "high" })),
    ).toEqual({
      ok: true,
      choice: { model: FLASH, thinkingLevel: "high" },
    });
  });

  it("falls back from uncatalogued or unreachable preferredModel to first runnable favorite, then project default (#1329)", async () => {
    expect(
      await resolveFleetModelChoice(input({ preferredModel: "x/missing", favorites: [LUNA], seedLevel: "medium" })),
    ).toEqual({
      ok: true,
      choice: { model: LUNA, thinkingLevel: "medium" },
    });
    expect(
      await resolveFleetModelChoice(
        input({
          preferredModel: LUNA,
          favorites: [FLASH],
          seedLevel: "high",
          reachable: async (m) => m !== LUNA,
        }),
      ),
    ).toEqual({
      ok: true,
      choice: { model: FLASH, thinkingLevel: "high" },
    });
    expect(
      await resolveFleetModelChoice(
        input({
          preferredModel: "x/missing",
          favorites: ["y/missing"],
          projectModel: "proj/pinned",
          seedLevel: "medium",
        }),
      ),
    ).toEqual({
      ok: true,
      choice: { model: "proj/pinned", thinkingLevel: "medium" },
    });
  });

  it("explicit requestedModel overrides preferredModel and still refuses if unrunnable (#1329)", async () => {
    expect(
      await resolveFleetModelChoice(input({ requestedModel: FLASH, preferredModel: LUNA, seedLevel: "high" })),
    ).toEqual({
      ok: true,
      choice: { model: FLASH, thinkingLevel: "high" },
    });
    expect(
      await resolveFleetModelChoice(input({ requestedModel: "x/missing", preferredModel: LUNA })),
    ).toEqual({
      ok: false,
      reason: "model x/missing is not in this machine's model catalog",
    });
  });

  it("drops an incompatible seedLevel and enforces requestedLevel against preferredModel (#1329)", async () => {
    // FLASH offers low/high/max (not medium), so seedLevel medium is dropped.
    expect(
      await resolveFleetModelChoice(input({ preferredModel: FLASH, seedLevel: "medium" })),
    ).toEqual({
      ok: true,
      choice: { model: FLASH, thinkingLevel: null },
    });
    // auto seed is kept on preferredModel even with no efforts.
    expect(
      await resolveFleetModelChoice(input({ preferredModel: PLAIN, seedLevel: "auto" })),
    ).toEqual({
      ok: true,
      choice: { model: PLAIN, thinkingLevel: "auto" },
    });
    // Explicit requestedLevel not offered by preferredModel is refused.
    expect(
      await resolveFleetModelChoice(input({ preferredModel: FLASH, requestedLevel: "medium" })),
    ).toEqual({
      ok: false,
      reason: `model ${FLASH} has no thinking level medium (it offers: low, high, max)`,
    });
  });

  describe("dispatch tool arguments", () => {
    const base = { prompt: "p", project: "/work/app" };
    const parse = (extra: Record<string, unknown>) => parseSessionToolArguments("omp-ui_session_dispatch", { ...base, ...extra });
    const local: FleetMachine = {
      key: LOCAL_MACHINE_KEY,
      nickname: null,
      status: "ready",
      error: null,
      preference: "normal",
      receivedAt: NOW,
      grantRung: null,
      grantCeiling: null,
      memberExecEnabled: null,
      report: report({
        projects: [{ path: "/work/app", name: "app", repositoryKey: null, headCommit: null, providerReady: true, advisor: false, advisorModel: null }],
      }),
      address: null,
      sshReachable: null,
      maintenance: null,
    };

    it("defaults model and thinkingLevel to null and leaves them off the request", () => {
      const parsed = parse({});
      if (!parsed.ok || parsed.tool !== "dispatch") throw new Error("expected dispatch args");
      expect(parsed.args.model).toBeNull();
      expect(parsed.args.thinkingLevel).toBeNull();
      const result = sessionToolDispatchRequest(parsed.args, [local]);
      if (!result.ok) throw new Error(result.reason);
      expect(Object.keys(result.request)).not.toContain("model");
      expect(Object.keys(result.request)).not.toContain("thinkingLevel");
    });

    it("passes valid values into the dispatch request", () => {
      const parsed = parse({ model: ` ${LUNA} `, thinkingLevel: "low" });
      if (!parsed.ok || parsed.tool !== "dispatch") throw new Error("expected dispatch args");
      const result = sessionToolDispatchRequest(parsed.args, [local]);
      if (!result.ok) throw new Error(result.reason);
      expect(result.request.model).toBe(LUNA);
      expect(result.request.thinkingLevel).toBe("low");
    });

    it("refuses bad values with the validator messages", () => {
      expect(parse({ model: "luna" })).toEqual({
        ok: false,
        reason: "model must be a provider/id selector such as openrouter/openai/gpt-5.6-luna",
      });
      expect(parse({ thinkingLevel: "Turbo" })).toEqual({
        ok: false,
        reason: "thinkingLevel must be a thinking level word such as low or high, or auto",
      });
    });
  });

  it("parseFleetModelFavorites drops invalid and duplicate entries, caps at 128, nulls non-arrays", () => {
    expect(parseFleetModelFavorites([LUNA, "bad", 3, LUNA, ` ${FLASH}`, "a/ b"])).toEqual([LUNA, FLASH]);
    expect(parseFleetModelFavorites(Array.from({ length: 200 }, (_, i) => `p/m${i}`))).toHaveLength(128);
    expect(parseFleetModelFavorites(undefined)).toBeNull();
    expect(parseFleetModelFavorites("a/b")).toBeNull();
    expect(parseFleetModelFavorites([])).toEqual([]);
  });

  it("parseFleetModelChoice accepts valid shapes and nulls older or garbage answers", () => {
    expect(parseFleetModelChoice({ model: LUNA, thinkingLevel: "low" })).toEqual({ model: LUNA, thinkingLevel: "low" });
    expect(parseFleetModelChoice({ model: null, thinkingLevel: null })).toEqual({ model: null, thinkingLevel: null });
    expect(parseFleetModelChoice(undefined)).toBeNull();
    expect(parseFleetModelChoice({ model: LUNA })).toBeNull();
    expect(parseFleetModelChoice({ model: 3, thinkingLevel: null })).toBeNull();
    expect(parseFleetModelChoice({ model: LUNA, thinkingLevel: "High" })).toBeNull();
    expect(parseFleetModelChoice([LUNA])).toBeNull();
  });

  it("fleetChoiceText names the model and level, or nothing when unreported", () => {
    expect(fleetChoiceText(null)).toBe("");
    expect(fleetChoiceText({ model: LUNA, thinkingLevel: "low" })).toBe(`; model ${LUNA}, thinking low`);
    expect(fleetChoiceText({ model: null, thinkingLevel: null })).toBe("; model omp default, thinking model default");
  });
});

describe("container packageFormat (#1372)", () => {
  it("accepts packageFormat container in parseFleetUpdateFacts and formats it in fleetVersionsLine", () => {
    expect(parseFleetUpdateFacts({ packageFormat: "container", ompPinned: true, ompVersion: "19.2.1" })).toMatchObject({
      packageFormat: "container",
      ompPinned: true,
      ompVersion: "19.2.1",
    });
    expect(
      fleetVersionsLine(
        report({
          version: "0.40.0",
          packageFormat: "container",
          ompVersion: "19.2.1",
          ompPinned: true,
        }),
      ),
    ).toBe("versions: omp-ui 0.40.0 (container image), omp 19.2.1 (pinned)");
  });
});

describe("maskCommandSecrets (fleet audit ring)", () => {
  it("masks an uppercase KEY=value assignment with a long value", () => {
    expect(maskCommandSecrets("FOO=sk-abcdef123456 run")).toBe("FOO=[masked] run");
  });

  it("leaves ordinary commands and short flag values untouched", () => {
    expect(maskCommandSecrets("git push origin main")).toBe("git push origin main");
    expect(maskCommandSecrets("ls --format=short")).toBe("ls --format=short");
  });

  it("masks a quoted value", () => {
    expect(maskCommandSecrets('API_KEY="super-secret-value" node')).toBe('API_KEY=[masked] node');
    expect(maskCommandSecrets("TOKEN='abcdefgh12345678' cmd")).toBe("TOKEN=[masked] cmd");
  });

  it("keeps a 7-char value — below the mask threshold", () => {
    expect(maskCommandSecrets("X=abc1234 run")).toBe("X=abc1234 run");
  });

  it("does not mask lowercase names", () => {
    expect(maskCommandSecrets("path=/very/long/path/value run")).toBe(
      "path=/very/long/path/value run",
    );
  });
});

describe("fleet host capabilities, tags, and requirements (Phase 5)", () => {
  const linuxGpu: FleetHostCapabilities = {
    platform: "linux",
    arch: "x64",
    gpus: [{ name: "NVIDIA GeForce RTX 4090", vramMb: 24576, vendor: "nvidia" }],
    toolchains: ["docker", "cuda", "rust", "node"],
    tags: ["gpu-box", "build.fast"],
  };
  const macArm: FleetHostCapabilities = {
    platform: "darwin",
    arch: "arm64",
    gpus: [{ name: "Apple M3 Max", vramMb: 65536, vendor: "apple" }],
    toolchains: ["xcode", "node", "bun"],
    tags: ["ios"],
  };

  it("parseFleetMachineTags normalizes, validates, deduplicates, and caps at FLEET_MACHINE_TAGS_MAX", () => {
    expect(
      parseFleetMachineTags(["  GPU-Box ", "gpu-box", "Build_1.0", "-bad", "has space", "", 42, "ok"]),
    ).toEqual(["gpu-box", "build_1.0", "ok"]);
    expect(
      parseFleetMachineTags(Array.from({ length: FLEET_MACHINE_TAGS_MAX + 5 }, (_, i) => `t${i}`)),
    ).toHaveLength(FLEET_MACHINE_TAGS_MAX);
    expect(parseFleetMachineTags("not-an-array")).toEqual([]);
  });

  it("parseFleetHostCapabilities bounds gpus/toolchains/tags, strips control chars, and rejects invalid shapes", () => {
    const parsed = parseFleetHostCapabilities({
      platform: "linux",
      arch: " X64\u0007 ",
      gpus: [
        { name: "RTX 4090\u0000", vramMb: 24576.4, vendor: "nvidia" },
        { name: "Mystery", vramMb: null, vendor: "unknown-vendor" },
        { name: "", vramMb: 100, vendor: "amd" },
        ...Array.from({ length: 12 }, (_, i) => ({ name: `GPU ${i}`, vramMb: 1024, vendor: "intel" })),
      ],
      toolchains: ["Docker", "docker", "CUDA\u001b", ...Array.from({ length: 40 }, (_, i) => `tc${i}`)],
      tags: ["Build", "-invalid", "build"],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.platform).toBe("linux");
    expect(parsed!.arch).toBe("x64");
    expect(parsed!.gpus).toHaveLength(8);
    expect(parsed!.gpus[0]).toEqual({ name: "RTX 4090", vramMb: 24576, vendor: "nvidia" });
    expect(parsed!.gpus[1]).toEqual({ name: "Mystery", vramMb: null, vendor: "other" });
    expect(parsed!.toolchains).toHaveLength(32);
    expect(parsed!.toolchains.slice(0, 2)).toEqual(["docker", "cuda"]);
    expect(parsed!.tags).toEqual(["build"]);

    expect(parseFleetHostCapabilities(null)).toBeNull();
    expect(parseFleetHostCapabilities({ platform: "solaris", arch: "x64" })).toBeNull();
    expect(parseFleetHostCapabilities({ platform: "linux", arch: "" })).toBeNull();
  });

  it("parseFleetRequires trims, lowercases, dedupes, filters invalid tokens, and caps", () => {
    expect(parseFleetRequires([" GPU:NVIDIA ", "gpu:nvidia", "", "bad\u0001", "x".repeat(65), "docker"])).toEqual([
      "gpu:nvidia",
      "docker",
    ]);
    expect(
      parseFleetRequires(Array.from({ length: FLEET_REQUIRES_MAX + 5 }, (_, i) => `req${i}`)),
    ).toHaveLength(FLEET_REQUIRES_MAX);
  });

  it("matchesFleetRequirement handles platforms, arch aliases, GPUs, toolchains, tags, and older null caps", () => {
    expect(matchesFleetRequirement(null, "linux")).toBe(false);
    expect(matchesFleetRequirement(undefined, "gpu")).toBe(false);

    expect(matchesFleetRequirement(linuxGpu, "linux")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "macos")).toBe(false);
    expect(matchesFleetRequirement(linuxGpu, "amd64")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "x64")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "arm64")).toBe(false);
    expect(matchesFleetRequirement(linuxGpu, "gpu")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "gpu:nvidia")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "gpu:apple")).toBe(false);
    expect(matchesFleetRequirement(linuxGpu, "docker")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "tag:gpu-box")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "gpu-box")).toBe(true);
    expect(matchesFleetRequirement(linuxGpu, "tag:docker")).toBe(false);

    expect(matchesFleetRequirement(macArm, "macos")).toBe(true);
    expect(matchesFleetRequirement(macArm, "darwin")).toBe(true);
    expect(matchesFleetRequirement(macArm, "mac")).toBe(true);
    expect(matchesFleetRequirement(macArm, "aarch64")).toBe(true);
    expect(matchesFleetRequirement(macArm, "gpu:apple")).toBe(true);
    expect(matchesFleetRequirement(macArm, "xcode")).toBe(true);
    expect(matchesFleetRequirement(macArm, "ios")).toBe(true);
  });

  it("unmetFleetRequirements returns only unsatisfied tokens", () => {
    expect(unmetFleetRequirements(linuxGpu, ["linux", "gpu:nvidia", "xcode", "tag:missing"])).toEqual([
      "xcode",
      "tag:missing",
    ]);
    expect(unmetFleetRequirements(null, ["linux", "docker"])).toEqual(["linux", "docker"]);
  });

  it("threads requires through parseSessionToolArguments and sessionToolDispatchRequest, falling back to auto when local does not match", () => {
    const parsed = parseSessionToolArguments("omp-ui_session_dispatch", {
      prompt: "run cuda bench",
      project: "github.com/acme/app",
      requires: [" GPU:NVIDIA ", "cuda"],
    });
    if (!parsed.ok || parsed.tool !== "dispatch") throw new Error("expected dispatch args");
    expect(parsed.args.requires).toEqual(["gpu:nvidia", "cuda"]);

    const proj: FleetHostProject = {
      path: "/work/app",
      name: "app",
      repositoryKey: "github.com/acme/app",
      headCommit: null,
      providerReady: true,
      advisor: false,
      advisorModel: null,
    };
    const localMac: FleetMachine = {
      key: LOCAL_MACHINE_KEY,
      nickname: null,
      status: "ready",
      error: null,
      preference: "normal",
      receivedAt: NOW,
      grantRung: null,
      grantCeiling: null,
      memberExecEnabled: null,
      report: report({ projects: [proj], capabilities: macArm }),
      address: null,
      sshReachable: null,
      maintenance: null,
    };
    const remoteGpu: FleetMachine = {
      ...localMac,
      key: "r1",
      nickname: "rig",
      grantRung: "dispatch",
      report: report({ projects: [{ ...proj, path: "/srv/app" }], capabilities: linuxGpu }),
      address: "10.0.0.5",
    };

    // Local Mac does not match gpu:nvidia + cuda -> routes to auto instead of local explicit
    const autoRes = sessionToolDispatchRequest(parsed.args, [localMac, remoteGpu]);
    if (!autoRes.ok) throw new Error(autoRes.reason);
    expect(autoRes.request.requires).toEqual(["gpu:nvidia", "cuda"]);
    expect(autoRes.request.targets.kind).toBe("auto");

    // When local DOES satisfy requires, single-copy default still picks local
    const macParsed = parseSessionToolArguments("omp-ui_session_dispatch", {
      prompt: "build ios",
      project: "github.com/acme/app",
      requires: ["macos", "xcode"],
    });
    if (!macParsed.ok || macParsed.tool !== "dispatch") throw new Error("expected dispatch args");
    const localRes = sessionToolDispatchRequest(macParsed.args, [localMac, remoteGpu]);
    if (!localRes.ok) throw new Error(localRes.reason);
    expect(localRes.request.requires).toEqual(["macos", "xcode"]);
    expect(localRes.request.targets).toEqual({
      kind: "explicit",
      picks: [{ machineKey: LOCAL_MACHINE_KEY, projectCwd: "/work/app" }],
    });
  });
});
