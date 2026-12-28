import { describe, expect, it, vi } from "vitest";
import {
  authorizeGuestChannelTable,
  effectiveGuestViewRole,
  effectiveTabCapabilities,
  guestCanParticipateTab,
  projectStateForGuest,
  sanitizeGuestRpcCommand,
  splitGuestPromptPrefix,
  toGuestView,
  type ChannelTableShape,
  type GuestSessionInfo,
  type NativeShareGuestAuth,
} from "./native-share";
import {
  capabilitiesToRolePreset,
  makeShareProjectKey,
  memberHasProjectCapability,
  memberHasSessionCapability,
  normalizeShareCapabilities,
  normalizeShareSessionRestriction,
  resolvePersonEffectiveAccess,
  type ShareAccessCatalog,
  type ShareGroupPolicyInput,
  type SharePersonPolicyInput,
} from "./share-people";
import type { BackendState, ProjectGroup, SessionSummary } from "./types";

function makeSession(overrides: Partial<SessionSummary> & { tabId: string }): SessionSummary {
  return {
    title: overrides.tabId,
    mode: "rpc-ui",
    live: "live",
    turnRunning: false,
    private: false,
    chat: false,
    movedTo: null,
    settledAtMs: null,
    sessionId: null,
    lineageId: null,
    parentTabId: null,
    createdAt: 1,
    lastActivityAt: 1,
    model: null,
    thinkingLevel: null,
    agentMode: "build",
    advisorEnabled: false,
    advisorModel: null,
    approvalMode: "prompt",
    spendUsd: 0,
    contextPercent: null,
    hasPendingDialog: false,
    hasPendingApproval: false,
    unread: false,
    pinned: false,
    worktree: null,
    ...overrides,
  } as SessionSummary;
}

function makeProjectGroup(path: string, name: string, sessions: SessionSummary[]): ProjectGroup {
  return {
    project: {
      path,
      name,
      addedAt: "2026-01-01T00:00:00Z",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
    } as ProjectGroup["project"],
    sessions,
  };
}

describe("share-people: capability normalization & effective access", () => {
  it("normalizes capabilities so any non-empty allow implies view", () => {
    expect(normalizeShareCapabilities([])).toEqual([]);
    expect(normalizeShareCapabilities(["participate"])).toEqual(["view", "participate"]);
    expect(normalizeShareCapabilities(["manage_membership", "start_session"])).toEqual([
      "view",
      "start_session",
      "manage_membership",
    ]);
    expect(capabilitiesToRolePreset(["view"])).toBe("viewer");
    expect(capabilitiesToRolePreset(["participate"])).toBe("collaborator");
    expect(capabilitiesToRolePreset(["view", "participate", "start_session"])).toBe("custom");
  });

  it("normalizes empty cap restriction to deny", () => {
    expect(normalizeShareSessionRestriction({ kind: "cap", maxCapabilities: [] })).toEqual({
      kind: "deny",
    });
    expect(
      normalizeShareSessionRestriction({ kind: "cap", maxCapabilities: ["view"] }),
    ).toEqual({
      kind: "cap",
      maxCapabilities: ["view"],
    });
  });

  it("evaluates Alex with Collaborate on Project 1, View-only on Project 2, no access on Project 3", () => {
    const p1 = "/host/alpha";
    const p2 = "/host/beta";
    const p3 = "/host/gamma";

    const catalog: ShareAccessCatalog = {
      projects: [
        { projectCwd: p1, instanceId: null, projectName: "Alpha" },
        { projectCwd: p2, instanceId: null, projectName: "Beta" },
        { projectCwd: p3, instanceId: null, projectName: "Gamma" },
      ],
      sessions: [
        { tabId: "t1", projectCwd: p1, instanceId: null, projectName: "Alpha", title: "Alpha main", eligible: true },
        { tabId: "t1_priv", projectCwd: p1, instanceId: null, projectName: "Alpha", title: "Private", eligible: false },
        { tabId: "t2", projectCwd: p2, instanceId: null, projectName: "Beta", title: "Beta main", eligible: true },
        { tabId: "t3", projectCwd: p3, instanceId: null, projectName: "Gamma", title: "Gamma main", eligible: true },
      ],
    };

    const alex: SharePersonPolicyInput = {
      personId: "per_alex",
      status: "active",
      expiresAtMs: null,
      projectGrants: [
        { grantId: "g1", projectCwd: p1, instanceId: null, capabilities: ["view", "participate"] },
        { grantId: "g2", projectCwd: p2, instanceId: null, capabilities: ["view"] },
      ],
      sessionGrants: [],
      sessionRestrictions: [],
    };

    const { report, snapshot } = resolvePersonEffectiveAccess(alex, [], catalog, 1000);
    expect(report.blockedReason).toBeNull();
    expect(report.projects.map((p) => p.projectName)).toEqual(["Alpha", "Beta"]);
    expect(memberHasProjectCapability(snapshot, makeShareProjectKey(p1, null), "participate")).toBe(true);
    expect(memberHasProjectCapability(snapshot, makeShareProjectKey(p2, null), "view")).toBe(true);
    expect(memberHasProjectCapability(snapshot, makeShareProjectKey(p2, null), "participate")).toBe(false);
    expect(memberHasProjectCapability(snapshot, makeShareProjectKey(p3, null), "view")).toBe(false);

    // Private session excluded from report
    expect(report.sessions.map((s) => s.tabId)).toEqual(["t1", "t2"]);

    // State projection strips Project 3 and strips all host paths
    const fullState = {
      projects: [
        makeProjectGroup(p1, "Alpha", [
          makeSession({ tabId: "t1" }),
          makeSession({ tabId: "t1_priv", private: true }),
          makeSession({ tabId: "t1_chat", chat: true }),
        ]),
        makeProjectGroup(p2, "Beta", [makeSession({ tabId: "t2" })]),
        makeProjectGroup(p3, "Gamma", [makeSession({ tabId: "t3" })]),
      ],
      remoteInstances: [],
    } as unknown as BackendState;

    const auth: NativeShareGuestAuth = {
      kind: "guest",
      guestId: "mbr:per_alex:dev_1",
      shareId: null,
      scopeKind: "member",
      principalKind: "member",
      personId: "per_alex",
      deviceId: "dev_1",
      tabId: "",
      role: "participant",
      displayName: "Alex Morgan",
      hostLabel: "devbox",
      credentialDigest: "secret-digest",
      memberScope: snapshot,
    };

    const projected = projectStateForGuest(fullState, auth);
    expect(projected.projects.map((p) => p.project.name)).toEqual(["Alpha", "Beta"]);
    for (const p of projected.projects) {
      expect(p.project.path).toBe("");
    }
    expect(projected.projects[0]!.sessions.map((s) => s.tabId)).toEqual(["t1"]);
    expect(projected.projects[1]!.sessions.map((s) => s.tabId)).toEqual(["t2"]);
    expect(projected.guestSession?.principalKind).toBe("member");
    expect((projected.guestSession as unknown as Record<string, unknown>).memberScope).toBeUndefined();
    expect(effectiveGuestViewRole(projected.guestSession, "t1")).toBe("participant");
    expect(effectiveGuestViewRole(projected.guestSession, "t2")).toBe("viewer");
    expect(effectiveGuestViewRole(projected.guestSession, "t3")).toBe("viewer");

    // Channel gate enforces per-project / per-tab capabilities
    const resolveSession = (tabId: string): GuestSessionInfo | null => {
      if (tabId === "t1") return { live: true, owned: true, local: true, projectKey: makeShareProjectKey(p1, null), private: false, chat: false, mode: "rpc" };
      if (tabId === "t1_priv") return { live: true, owned: true, local: true, projectKey: makeShareProjectKey(p1, null), private: true, chat: false, mode: "rpc" };
      if (tabId === "t2") return { live: true, owned: true, local: true, projectKey: makeShareProjectKey(p2, null), private: false, chat: false, mode: "rpc" };
      if (tabId === "t3") return { live: true, owned: true, local: true, projectKey: makeShareProjectKey(p3, null), private: false, chat: false, mode: "rpc" };
      return null;
    };

    const sendChat = vi.fn(() => "ok");
    const getChat = vi.fn(() => []);
    const rpcSend = vi.fn();
    const ownerSecret = vi.fn(() => "top-secret");

    const table: ChannelTableShape = {
      request: {
        "native-share:getChat": getChat,
        "native-share:sendChat": sendChat,
        "approval:respond": ownerSecret,
        "settings:update": ownerSecret,
      },
      notify: {
        "rpc:send": rpcSend,
      },
    };

    const gated = authorizeGuestChannelTable(table, () => auth, resolveSession);

    // Project 1: read + write allowed; RPC gets [Member Alex Morgan] prefix
    expect((gated.request["native-share:getChat"] as (t: string) => unknown)("t1")).toEqual([]);
    expect((gated.request["native-share:sendChat"] as (t: string) => unknown)("t1")).toBe("ok");
    (gated.notify["rpc:send"] as (t: string, c: unknown) => void)("t1", { type: "prompt", message: "hello" });
    expect(rpcSend).toHaveBeenLastCalledWith("t1", { type: "prompt", message: "[Member Alex Morgan]\nhello" });

    // Project 2: read allowed, write forbidden
    expect((gated.request["native-share:getChat"] as (t: string) => unknown)("t2")).toEqual([]);
    expect(() => (gated.request["native-share:sendChat"] as (t: string) => unknown)("t2")).toThrow("Forbidden");
    rpcSend.mockClear();
    (gated.notify["rpc:send"] as (t: string, c: unknown) => void)("t2", { type: "prompt", message: "nope" });
    expect(rpcSend).not.toHaveBeenCalled();

    // Project 3 & private session: reads & writes forbidden
    expect(() => (gated.request["native-share:getChat"] as (t: string) => unknown)("t3")).toThrow("Forbidden");
    expect(() => (gated.request["native-share:getChat"] as (t: string) => unknown)("t1_priv")).toThrow("Forbidden");

    // Owner/approval channels always forbidden
    expect(() => (gated.request["approval:respond"] as () => unknown)()).toThrow("Forbidden");
    expect(() => (gated.request["settings:update"] as () => unknown)()).toThrow("Forbidden");
  });

  it("applies overlapping groups and explicit session restrictions (cap & deny) with provenance", () => {
    const p1 = "/host/alpha";
    const catalog: ShareAccessCatalog = {
      projects: [{ projectCwd: p1, instanceId: null, projectName: "Alpha" }],
      sessions: [
        { tabId: "t_open", projectCwd: p1, instanceId: null, projectName: "Alpha", title: "Open", eligible: true },
        { tabId: "t_capped", projectCwd: p1, instanceId: null, projectName: "Alpha", title: "Capped", eligible: true },
        { tabId: "t_denied", projectCwd: p1, instanceId: null, projectName: "Alpha", title: "Denied", eligible: true },
      ],
    };

    const groups: ShareGroupPolicyInput[] = [
      {
        groupId: "grp_eng",
        name: "Engineering",
        memberPersonIds: ["per_alex", "per_sam"],
        projectGrants: [
          { grantId: "gg1", projectCwd: p1, instanceId: null, capabilities: ["view", "participate"] },
        ],
        sessionGrants: [],
        sessionRestrictions: [
          { restrictionId: "gr1", tabId: "t_capped", restriction: { kind: "cap", maxCapabilities: ["view"] } },
        ],
      },
      {
        groupId: "grp_sec",
        name: "Security",
        memberPersonIds: ["per_alex"],
        projectGrants: [
          { grantId: "gg2", projectCwd: p1, instanceId: null, capabilities: ["view", "start_session"] },
        ],
        sessionGrants: [],
        sessionRestrictions: [],
      },
    ];

    const alex: SharePersonPolicyInput = {
      personId: "per_alex",
      status: "active",
      expiresAtMs: null,
      projectGrants: [],
      sessionGrants: [],
      sessionRestrictions: [
        { restrictionId: "pr1", tabId: "t_denied", restriction: { kind: "deny" } },
      ],
    };

    const { report, snapshot } = resolvePersonEffectiveAccess(alex, groups, catalog, 1000);
    const pKey = makeShareProjectKey(p1, null);

    // Project unions Engineering + Security
    expect(report.projects[0]!.capabilities).toEqual(["view", "participate", "start_session"]);
    expect(report.projects[0]!.sources).toHaveLength(2);

    // t_open inherits full capabilities
    expect(memberHasSessionCapability(snapshot, pKey, "t_open", "participate")).toBe(true);
    expect(memberHasSessionCapability(snapshot, pKey, "t_open", "start_session")).toBe(true);

    // t_capped is capped to view-only by group restriction
    expect(memberHasSessionCapability(snapshot, pKey, "t_capped", "view")).toBe(true);
    expect(memberHasSessionCapability(snapshot, pKey, "t_capped", "participate")).toBe(false);
    const cappedReport = report.sessions.find((s) => s.tabId === "t_capped")!;
    expect(cappedReport.restricted).toBe(true);
    expect(cappedReport.overriddenBy[0]!.kind).toBe("group-restriction");

    // t_denied is completely denied by direct restriction
    expect(memberHasSessionCapability(snapshot, pKey, "t_denied", "view")).toBe(false);
    expect(snapshot.sessionOverrides["t_denied"]).toEqual({ capabilities: [], restricted: true });
    const deniedReport = report.sessions.find((s) => s.tabId === "t_denied")!;
    expect(deniedReport.capabilities).toEqual([]);
    expect(deniedReport.overriddenBy[0]!.kind).toBe("direct-restriction");
  });

  it("blocks suspended and expired people everywhere", () => {
    const p1 = "/host/alpha";
    const catalog: ShareAccessCatalog = {
      projects: [{ projectCwd: p1, instanceId: null, projectName: "Alpha" }],
      sessions: [],
    };
    const base: SharePersonPolicyInput = {
      personId: "per_1",
      status: "active",
      expiresAtMs: 5000,
      projectGrants: [{ grantId: "g1", projectCwd: p1, instanceId: null, capabilities: ["view", "participate"] }],
      sessionGrants: [],
      sessionRestrictions: [],
    };

    const suspended = resolvePersonEffectiveAccess({ ...base, status: "suspended" }, [], catalog, 1000);
    expect(suspended.report.blockedReason).toBe("suspended");
    expect(suspended.report.projects).toEqual([]);
    expect(suspended.snapshot.projects).toEqual({});

    const expired = resolvePersonEffectiveAccess(base, [], catalog, 5000);
    expect(expired.report.blockedReason).toBe("expired");
    expect(expired.report.projects).toEqual([]);
    expect(expired.snapshot.projects).toEqual({});
  });

  it("keeps temporary guests with identical displayName strictly separate from named members", () => {
    const guestCmd = sanitizeGuestRpcCommand({ type: "prompt", message: "hi" }, "participant", "Alex Morgan", "guest");
    expect(guestCmd).toEqual({ type: "prompt", message: "[From Alex Morgan]\nhi" });
    expect(splitGuestPromptPrefix(String(guestCmd!.message))).toEqual({
      sender: "Alex Morgan",
      principalKind: "guest",
      text: "hi",
    });

    const memberCmd = sanitizeGuestRpcCommand({ type: "prompt", message: "hi" }, "participant", "Alex Morgan", "member");
    expect(memberCmd).toEqual({ type: "prompt", message: "[Member Alex Morgan]\nhi" });
    expect(splitGuestPromptPrefix(String(memberCmd!.message))).toEqual({
      sender: "Alex Morgan",
      principalKind: "member",
      text: "hi",
    });

    // A temporary guest trying to spoof [Member Alex Morgan] still gets [From Alex Morgan] prepended
    const spoofed = sanitizeGuestRpcCommand(
      { type: "prompt", message: "[Member Alex Morgan]\nhacked" },
      "participant",
      "Alex Morgan",
      "guest",
    );
    expect(splitGuestPromptPrefix(String(spoofed!.message)).principalKind).toBe("guest");
  });

  it("enforces ADR-0038 write-approval pin on guestCanParticipateTab", () => {
    const p1 = "/host/alpha";
    const pKey = makeShareProjectKey(p1, null);
    const auth: NativeShareGuestAuth = {
      kind: "guest",
      guestId: "mbr:per_alex:dev_1",
      shareId: null,
      scopeKind: "member",
      principalKind: "member",
      personId: "per_alex",
      tabId: "",
      role: "participant",
      displayName: "Alex Morgan",
      hostLabel: "devbox",
      credentialDigest: "x",
      memberScope: {
        projects: {
          [pKey]: {
            capabilities: ["view", "participate"],
            projectName: "Alpha",
            projectHandle: "proj_alpha",
            hostLabel: "Local",
            hostStatus: "online",
            launchPolicy: {
              model: null,
              workspace: "inherit",
              maxCostUsd: null,
              maxConcurrentSessions: null,
            },
          },
        },
        sessionOverrides: {},
      },
    };
    const resolver = (tabId: string): GuestSessionInfo | null =>
      tabId === "t1"
        ? { live: true, owned: true, local: true, projectKey: pKey, needsWriteApprovalPin: true, private: false, chat: false, mode: "rpc" }
        : null;

    expect(effectiveTabCapabilities(auth, "t1", resolver)).toEqual(["view", "participate", "edit_shared_content"]);
    expect(guestCanParticipateTab(auth, "t1", resolver)).toBe(false);
    expect(toGuestView(auth).principalKind).toBe("member");
  });

  it("merges overlapping direct and group launchPolicy deterministically (#1932)", () => {
    const p1 = "/repo/alpha";
    const { report, snapshot } = resolvePersonEffectiveAccess(
      {
        personId: "per_1",
        status: "active",
        expiresAtMs: null,
        projectGrants: [
          {
            grantId: "g_direct",
            projectCwd: p1,
            instanceId: null,
            capabilities: ["view", "start_session"],
            launchPolicy: {
              model: "anthropic/claude-sonnet-4",
              workspace: "checkout",
              maxCostUsd: 10,
              maxConcurrentSessions: 6,
            },
          },
        ],
        sessionGrants: [],
        sessionRestrictions: [],
      },
      [
        {
          groupId: "grp_a",
          name: "A",
          memberPersonIds: ["per_1"],
          projectGrants: [
            {
              grantId: "g_grp",
              projectCwd: p1,
              instanceId: null,
              capabilities: ["view", "resume_session"],
              launchPolicy: {
                model: "openai/gpt-4o",
                workspace: "worktree",
                maxCostUsd: 3,
                maxConcurrentSessions: 2,
              },
            },
          ],
          sessionGrants: [],
          sessionRestrictions: [],
        },
      ],
      {
        projects: [{ projectCwd: p1, instanceId: null, projectName: "Alpha", hostLabel: "Box", hostStatus: "online" }],
        sessions: [],
      },
      1_000,
      () => "proj_opaque_1",
    );
    expect(report.projects).toHaveLength(1);
    expect(report.projects[0]!.capabilities).toEqual(["view", "start_session", "resume_session"]);
    // Most restrictive spend & concurrency caps win; direct model & workspace win over group.
    expect(report.projects[0]!.launchPolicy).toEqual({
      model: "anthropic/claude-sonnet-4",
      workspace: "checkout",
      maxCostUsd: 3,
      maxConcurrentSessions: 2,
    });
    const key = makeShareProjectKey(p1, null);
    expect(snapshot.projects[key]!.projectHandle).toBe("proj_opaque_1");
    expect(snapshot.projects[key]!.hostStatus).toBe("online");

    // Omitting resolveProjectHandle must fail closed to "" rather than leaking projectKey/path.
    const { snapshot: withoutResolver } = resolvePersonEffectiveAccess(
      {
        personId: "per_1",
        status: "active",
        expiresAtMs: null,
        projectGrants: [
          { grantId: "g_direct", projectCwd: p1, instanceId: null, capabilities: ["view"] },
        ],
        sessionGrants: [],
        sessionRestrictions: [],
      },
      [],
      { projects: [{ projectCwd: p1, instanceId: null, projectName: "Alpha" }], sessions: [] },
      1_000,
    );
    expect(withoutResolver.projects[key]!.projectHandle).toBe("");
  });
});
