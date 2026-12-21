import { describe, expect, it } from "vitest";
import type { FleetRequester } from "./fleet";
import {
  SESSION_HANDOFF_MIN_OMP,
  parseContinueOnHostRequest,
  parseSessionHandoffCarry,
  parseSessionHandoffFinishGitSpec,
  parseSessionHandoffFinishRequest,
  parseSessionHandoffGitCleanupRequest,
  parseSessionHandoffGitOpenRequest,
  parseSessionHandoffInfoRequest,
  parseSessionHandoffMarkMovedRequest,
  parseSessionHandoffPreflightRequest,
  parseSessionHandoffPreviewRequest,
  parseSessionHandoffStopRequest,
  parseSessionMoveRef,
  supportsSessionHandoff,
} from "./session-handoff";

const REQUESTER: FleetRequester = {
  instanceId: "instance-1",
  label: "workstation",
  kind: "user",
  sourceTabId: null,
};

const CARRY = {
  mode: "rpc-ui" as const,
  agentMode: "build" as const,
  compactionMethod: null,
  approvalMode: null,
  serviceTier: null,
  model: "openrouter/openai/gpt-6.1-sol",
  thinkingLevel: "high",
  advisor: true,
  advisorModel: null,
  subagentModels: null,
  private: false,
  autoTitled: true,
  capabilityOverrides: { mcpServers: { github: true }, skills: {} },
  cachedTitle: "Handoff session",
};

const SHA = "a".repeat(40);
const MOVED_FROM = { instanceId: null, tabId: "tab-source", label: "This computer", movedAtMs: 1_700_000_000_000 };

describe("session handoff contract (issue #1858)", () => {
  it("sets the omp 18.10.0 floor", () => {
    expect(SESSION_HANDOFF_MIN_OMP).toBe("18.10.0");
    expect(supportsSessionHandoff("18.10.0")).toBe(true);
    expect(supportsSessionHandoff("19.8.3")).toBe(true);
    expect(supportsSessionHandoff("18.9.9")).toBe(false);
    expect(supportsSessionHandoff(null)).toBe(false);
    expect(supportsSessionHandoff("garbage")).toBe(false);
  });

  it("normalizes move references and rejects malformed values", () => {
    expect(parseSessionMoveRef(MOVED_FROM)).toEqual(MOVED_FROM);
    expect(parseSessionMoveRef({ ...MOVED_FROM, instanceId: "inst-a" })).toEqual({ ...MOVED_FROM, instanceId: "inst-a" });
    expect(parseSessionMoveRef({ ...MOVED_FROM, tabId: "" })).toBeNull();
    expect(parseSessionMoveRef({ ...MOVED_FROM, label: "bad\nlabel" })).toBeNull();
    expect(parseSessionMoveRef({ ...MOVED_FROM, instanceId: "__proto__" })).toBeNull();
    expect(parseSessionMoveRef({ ...MOVED_FROM, movedAtMs: Number.NaN })).toBeNull();
    expect(parseSessionMoveRef(null)).toBeNull();
  });

  it("parses each request shape strictly", () => {
    expect(parseSessionHandoffPreviewRequest({ sourceTabId: "tab-1", sourceInstanceId: null })).toEqual({
      sourceTabId: "tab-1",
      sourceInstanceId: null,
    });
    expect(parseSessionHandoffInfoRequest({ requester: REQUESTER, tabId: "tab-1" })).toEqual({
      requester: REQUESTER,
      tabId: "tab-1",
    });
    expect(parseSessionHandoffStopRequest({ requester: REQUESTER, tabId: "tab-1" }).tabId).toBe("tab-1");
    expect(parseSessionHandoffGitOpenRequest({ requester: REQUESTER, tabId: "tab-1", part: "base", sha: SHA.toUpperCase() })).toEqual({
      requester: REQUESTER,
      tabId: "tab-1",
      part: "base",
      sha: SHA,
    });
    expect(parseSessionHandoffPreflightRequest({
      requester: REQUESTER,
      projectCwd: "/repo",
      branch: "feature/x",
      branchSha: SHA,
    })).toEqual({ requester: REQUESTER, projectCwd: "/repo", branch: "feature/x", branchSha: SHA });
    expect(parseSessionHandoffGitCleanupRequest({
      requester: REQUESTER,
      projectCwd: "/repo",
      syncIds: ["handoff-1", "handoff-base-2"],
    }).syncIds).toEqual(["handoff-1", "handoff-base-2"]);
    expect(parseSessionHandoffFinishRequest({
      requester: REQUESTER,
      transferId: "transfer-1",
      projectCwd: "/repo",
      git: {
        syncId: "handoff-1",
        baseSyncId: null,
        baseSha: null,
        branch: "feature/x",
        base: "main",
        branchSha: SHA,
        headSha: "b".repeat(40),
        dirtyCount: 3,
        hasSubmodules: false,
      },
      carry: CARRY,
      movedFrom: MOVED_FROM,
    })).toMatchObject({ git: { branch: "feature/x", dirtyCount: 3 }, carry: { advisor: true } });
    expect(parseSessionHandoffMarkMovedRequest({
      requester: REQUESTER,
      tabId: "tab-1",
      target: { instanceId: "inst-1", tabId: "tab-2", label: "box-a", movedAtMs: 5 },
    }).target).toEqual({ instanceId: "inst-1", tabId: "tab-2", label: "box-a", movedAtMs: 5 });
    expect(parseContinueOnHostRequest({
      sourceTabId: "tab-1",
      sourceInstanceId: null,
      targetInstanceId: "inst-1",
      targetProjectCwd: null,
      cloneOnTarget: true,
    })).toEqual({
      sourceTabId: "tab-1",
      sourceInstanceId: null,
      targetInstanceId: "inst-1",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(parseSessionHandoffCarry(CARRY)).toEqual(CARRY);
  });

  it.each([
    ["unknown key", () => parseSessionHandoffInfoRequest({ requester: REQUESTER, tabId: "tab-1", extra: true })],
    ["bad requester", () => parseSessionHandoffInfoRequest({ requester: { instanceId: "__proto__", label: "x", kind: "user", sourceTabId: null }, tabId: "tab-1" })],
    ["bad SHA", () => parseSessionHandoffPreflightRequest({ requester: REQUESTER, projectCwd: "/repo", branch: "main", branchSha: "deadbeef" })],
    ["bad branch", () => parseSessionHandoffPreflightRequest({ requester: REQUESTER, projectCwd: "/repo", branch: "-bad", branchSha: null })],
    ["bad sync id", () => parseSessionHandoffGitCleanupRequest({ requester: REQUESTER, projectCwd: "/repo", syncIds: ["../escape"] })],
    ["bad part", () => parseSessionHandoffGitOpenRequest({ requester: REQUESTER, tabId: "tab-1", part: "other" })],
    ["bad target", () => parseSessionHandoffMarkMovedRequest({ requester: REQUESTER, tabId: "tab-1", target: { instanceId: null, tabId: "tab-2", label: "bad\u0001", movedAtMs: 1 } })],
    ["bad transfer", () => parseSessionHandoffFinishRequest({
      requester: REQUESTER,
      transferId: "bad/transfer",
      projectCwd: "/repo",
      git: null,
      carry: CARRY,
      movedFrom: MOVED_FROM,
    })],
    ["bad carry", () => parseSessionHandoffFinishRequest({
      requester: REQUESTER,
      transferId: "transfer-1",
      projectCwd: "/repo",
      git: null,
      carry: { ...CARRY, mode: "other" },
      movedFrom: MOVED_FROM,
    })],
    ["bad target cwd", () => parseContinueOnHostRequest({
      sourceTabId: "tab-1",
      sourceInstanceId: null,
      targetInstanceId: "inst-1",
      targetProjectCwd: "bad\u0002path",
      cloneOnTarget: false,
    })],
  ])("rejects %s", (_name, run) => {
    expect(run).toThrow();
  });

  it("requires a valid SHA on the base git-open part at semantic call time", () => {
    expect(parseSessionHandoffGitOpenRequest({ requester: REQUESTER, tabId: "tab-1", part: "session" }).sha).toBeUndefined();
  });

  it("requires and normalizes baseSha when baseSyncId is set in a finish git spec", () => {
    const base = {
      syncId: "handoff-1",
      baseSyncId: "handoff-base-1",
      baseSha: SHA.toUpperCase(),
      branch: "feature/x",
      base: "main",
      branchSha: SHA,
      headSha: "b".repeat(40),
      dirtyCount: 1,
      hasSubmodules: false,
    };
    expect(parseSessionHandoffFinishGitSpec(base)).toMatchObject({ baseSha: SHA, baseSyncId: "handoff-base-1" });
    expect(() => parseSessionHandoffFinishGitSpec({ ...base, baseSha: null })).toThrow(
      "session handoff git spec.baseSha is required when baseSyncId is set",
    );
  });
});
