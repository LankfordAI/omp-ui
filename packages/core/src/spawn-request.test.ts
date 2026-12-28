import { describe, expect, it } from "vitest";
import { parseFleetInteractiveSpawnRequest, parseSpawnRequest } from "./spawn-request";
import type { SpawnRequest } from "./types";

const newRpcRequest: SpawnRequest = {
  origin: "new",
  mode: "rpc-ui",
  projectCwd: "/project",
  advisor: true,
  advisorModel: "openrouter/advisor",
  cols: 120,
  rows: 40,
  worktree: {
    mint: { branch: "omp-ui/TECH-123/feature", baseRef: "main", baseBranch: "TECH-123" },
  },
  planMode: false,
  planImplementationSource: {
    sourceTabId: "planning-tab",
    planTitle: "Accepted plan",
    planFilePath: "local://plans/accepted.md",
  },
};

const newPtyRequest: SpawnRequest = {
  origin: "new",
  mode: "pty",
  projectCwd: "/project",
  advisor: false,
  cols: 80,
  rows: 24,
  worktree: {
    reuse: { path: "/worktrees/feature", branch: "omp-ui/feature", base: "main" },
  },
};

const newCheckoutRequest: SpawnRequest = {
  ...newPtyRequest,
  worktree: { checkout: { branch: "topic" } },
};

const newProjectRequest: SpawnRequest = {
  ...newPtyRequest,
  worktree: null,
};

const resumeRequest: SpawnRequest = {
  origin: "resume",
  resumeTabId: "tab-1",
  cols: 90,
  rows: 30,
  advisor: false,
  advisorModel: null,
  planMode: true,
};

const experiment = {
  goal: "cut p95 latency",
  metric: "p95_ms",
  unit: "ms",
  direction: "lower" as const,
  launchedBranch: "autoresearch/cut-p95-latency/ab12cd",
  launchedAt: "2026-09-17T10:00:00.000Z",
};

const newExperimentRequest: SpawnRequest = {
  ...newRpcRequest,
  planImplementationSource: null,
  experiment,
};

const fleetSpec = {
  dispatchId: "dispatch-1",
  batchId: null,
  title: "Fix the login bug",
  prompt: "Fix the login bug.\nRun the tests.",
  requestedBy: { instanceId: "instance-a", label: "laptop", kind: "user" as const, sourceTabId: null },
};

const newFleetRequest: SpawnRequest = {
  origin: "new",
  mode: "rpc-ui",
  projectCwd: "/project",
  advisor: false,
  advisorModel: null,
  cols: 80,
  rows: 24,
  worktree: { mint: { branch: "omp-ui/fleet", baseRef: null, baseBranch: null } },
  planMode: false,
  fleet: fleetSpec,
};

describe("parseSpawnRequest", () => {
  const nullPlanSource: SpawnRequest = {
    ...newRpcRequest,
    planImplementationSource: null, experiment: null,
  };
  it.each([newRpcRequest, newPtyRequest, newCheckoutRequest, newProjectRequest, nullPlanSource, newExperimentRequest, newFleetRequest, resumeRequest])(
    "round-trips a well-shaped $origin request",
    (request) => {
      expect(parseSpawnRequest(request)).toEqual(request);
      expect(parseSpawnRequest(request)).not.toBe(request);
    },
  );

  it.each([
    ["non-object", null],
    ["host-only agent launch", { ...newRpcRequest, isolatedAgent: { kind: "isolatedAgent" } }],
    ["host-only agent resume", { ...resumeRequest, isolatedAgent: {} }],
    ["unknown origin", { ...newRpcRequest, origin: "restart" }],
    ["unknown mode", { ...newRpcRequest, mode: "tui" }],
    ["missing new mode", { ...newRpcRequest, mode: undefined }],
    ["missing new columns", { ...newRpcRequest, cols: undefined }],
    ["missing new rows", { ...newRpcRequest, rows: undefined }],
    ["non-boolean advisor", { ...newRpcRequest, advisor: "yes" }],
    ["non-string advisor model", { ...newRpcRequest, advisorModel: 42 }],
    ["non-boolean plan mode", { ...newRpcRequest, planMode: "yes" }],
    ["missing new project", { ...newRpcRequest, projectCwd: undefined }],
    ["missing new advisor", { ...newRpcRequest, advisor: undefined }],
    ["non-finite columns", { ...newRpcRequest, cols: Number.POSITIVE_INFINITY }],
    ["non-finite rows", { ...newRpcRequest, rows: Number.NaN }],
    ["pty plan mode", { ...newPtyRequest, planMode: false }],
    ["missing worktree", { ...newRpcRequest, worktree: undefined }],
    ["ambiguous worktree", { ...newRpcRequest, worktree: { mint: {}, reuse: {} } }],
    ["ambiguous checkout worktree", { ...newRpcRequest, worktree: { mint: { branch: "b", baseRef: null }, checkout: { branch: "t" } } }],
    ["malformed checkout", { ...newRpcRequest, worktree: { checkout: { branch: "" } } }],
    ["unknown checkout key", { ...newRpcRequest, worktree: { checkout: { branch: "t", path: "/x" } } }],
    ["malformed mint", { ...newRpcRequest, worktree: { mint: { branch: "", baseRef: 1 } } }],
    ["non-string mint baseBranch", { ...newRpcRequest, worktree: { mint: { branch: "b", baseRef: null, baseBranch: 42 } } }],
    ["unknown mint key", { ...newRpcRequest, worktree: { mint: { branch: "b", baseRef: null, baseBranch: null, extra: true } } }],
    ["malformed reuse", { ...newRpcRequest, worktree: { reuse: { path: "", branch: "b" } } }],
    [
      "malformed plan source",
      { ...newRpcRequest, planImplementationSource: { sourceTabId: "tab", planTitle: "" } },
    ],
    ["resume project", { ...resumeRequest, projectCwd: "/project" }],
    ["resume worktree", { ...resumeRequest, worktree: null }],
    ["resume plan source", { ...resumeRequest, planImplementationSource: null }],
    ["resume experiment", { ...resumeRequest, experiment: null }],
    ["unknown experiment key", { ...newExperimentRequest, experiment: { ...experiment, slug: "x" } }],
    ["experiment direction", { ...newExperimentRequest, experiment: { ...experiment, direction: "up" } }],
    ["experiment without launch branch key", { ...newExperimentRequest, experiment: { ...experiment, launchedBranch: undefined } }],
    ["experiment metric", { ...newExperimentRequest, experiment: { ...experiment, metric: "" } }],
    ["missing resume tab", { ...resumeRequest, resumeTabId: "" }],
    ["legacy plan field", { ...newRpcRequest, startInPlanMode: false }],
    ["resume non-string model", { ...resumeRequest, model: 42 }],
    ["resume empty model", { ...resumeRequest, model: "" }],
    ["resume null model", { ...resumeRequest, model: null }],
    ["resume non-string carryover", { ...resumeRequest, carryoverContext: 42 }],
    ["resume empty carryover", { ...resumeRequest, carryoverContext: "" }],
    ["resume private (record-persisted, no resume key)", { ...resumeRequest, private: true }],
    ["fleet on pty", { ...newPtyRequest, fleet: fleetSpec }],
    ["fleet on resume", { ...resumeRequest, fleet: fleetSpec }],
    ["fleet alongside planImplementationSource", { ...newRpcRequest, fleet: fleetSpec }],
    ["fleet alongside a null planImplementationSource", { ...newFleetRequest, planImplementationSource: null }],
    ["fleet alongside experiment", { ...newExperimentRequest, fleet: fleetSpec }],
    ["fleet with a blank prompt", { ...newFleetRequest, fleet: { ...fleetSpec, prompt: "  " } }],
    ["fleet with an unknown key", { ...newFleetRequest, fleet: { ...fleetSpec, extra: true } }],
    ["fleet with a bad model", { ...newFleetRequest, fleet: { ...fleetSpec, model: "nope" } }],
  ] as const)("rejects %s", (_label, raw) => {
    expect(() => parseSpawnRequest(raw)).toThrow(/spawn request/);
  });

  it("keeps a fleet model and thinking level (#956)", () => {
    const raw = { ...newFleetRequest, fleet: { ...fleetSpec, model: "openrouter/openai/gpt-5.6-luna", thinkingLevel: "low" } };
    expect(parseSpawnRequest(raw)).toEqual(raw);
  });

  it("accepts the recovery-resume model override (issue #774)", () => {
    const request: SpawnRequest = { ...resumeRequest, model: "litellm/Qwen3.8-Flash-Next" };
    expect(parseSpawnRequest(request)).toEqual(request);
  });

  it("round-trips the #824 carryover digest", () => {
    const request: SpawnRequest = {
      ...resumeRequest,
      carryoverContext: '<turn role="user">\nhello\n</turn>',
    };
    expect(parseSpawnRequest(request)).toEqual(request);
  });

  it("rejects a carryover digest over the 65536-character ceiling", () => {
    expect(() =>
      parseSpawnRequest({ ...resumeRequest, carryoverContext: "x".repeat(65_537) }),
    ).toThrow(/carryoverContext exceeds/);
  });

  it("still rejects an unknown key beside the carryover digest", () => {
    expect(() =>
      parseSpawnRequest({ ...resumeRequest, carryoverContext: "x", carryoverContex: "y" }),
    ).toThrow(/spawn request/);
  });

  it("normalises an absent mint baseBranch to null (older remote client)", () => {
    const parsed = parseSpawnRequest({
      ...newRpcRequest,
      worktree: { mint: { branch: "omp-ui/feature", baseRef: "main" } },
    });
    expect(parsed).toMatchObject({ worktree: { mint: { baseBranch: null } } });
  });

  it("parses private: true on a new request (issue #852)", () => {
    const request: SpawnRequest = { ...newRpcRequest, private: true };
    expect(parseSpawnRequest(request)).toEqual(request);
  });

  it("rejects a non-boolean private", () => {
    expect(() => parseSpawnRequest({ ...newRpcRequest, private: "yes" })).toThrow(
      /spawn request\.private must be a boolean/,
    );
  });

  it("round-trips a valid capabilityOverrides on a fresh rpc request (issue #1431)", () => {
    const request: SpawnRequest = {
      ...newRpcRequest,
      capabilityOverrides: { mcpServers: { atlas: false }, skills: { deploy: true } },
    };
    expect(parseSpawnRequest(request)).toEqual(request);
  });

  it("round-trips null capabilityOverrides (explicit none)", () => {
    const request: SpawnRequest = { ...newRpcRequest, capabilityOverrides: null };
    expect(parseSpawnRequest(request)).toEqual(request);
  });

  it("absent capabilityOverrides stays absent, defaulting undefined", () => {
    const parsed = parseSpawnRequest(newRpcRequest);
    expect("capabilityOverrides" in parsed).toBe(false);
  });

  it.each([
    ["non-boolean member entry", { ...newRpcRequest, capabilityOverrides: { mcpServers: { atlas: "no" }, skills: {} } }],
    ["non-object mcpServers", { ...newRpcRequest, capabilityOverrides: { mcpServers: [], skills: {} } }],
    ["array overrides", { ...newRpcRequest, capabilityOverrides: [] }],
    ["unknown member key", { ...newRpcRequest, capabilityOverrides: { mcpServers: {}, skills: {}, extra: {} } }],
  ] as const)("rejects capabilityOverrides %s", (_label, raw) => {
    expect(() => parseSpawnRequest(raw)).toThrow(/spawn request\.capabilityOverrides/);
  });

  it("rejects capabilityOverrides on a resume request (the record already holds it)", () => {
    expect(() =>
      parseSpawnRequest({
        ...resumeRequest,
        capabilityOverrides: { mcpServers: {}, skills: {} },
      }),
    ).toThrow(/spawn request/);
  });

  describe("chat requests (issue #894)", () => {
    const chatRaw = { origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 };

    it("parses a minimal chat request to the exact NewChatSpawnRequest", () => {
      const parsed = parseSpawnRequest(chatRaw);
      expect(parsed).toStrictEqual({ origin: "new", chat: true, mode: "rpc-ui", advisor: false, cols: 80, rows: 24 });
    });

    it.each([
      ["chat: false", { ...chatRaw, chat: false }],
      ["pty mode", { ...chatRaw, mode: "pty" }],
      ["a project cwd", { ...chatRaw, projectCwd: "/project" }],
      ["a worktree", { ...chatRaw, worktree: null }],
      ["plan mode", { ...chatRaw, planMode: false }],
      ["a plan source", { ...chatRaw, planImplementationSource: null }],
      ["an experiment", { ...chatRaw, experiment: null }],
      ["a fleet dispatch", { ...chatRaw, fleet: fleetSpec }],
    ] as const)("rejects a chat with %s", (_label, raw) => {
      expect(() => parseSpawnRequest(raw)).toThrow(/spawn request/);
    });

    describe("Ask chats (issue #895)", () => {
      const askSource = { tabId: "tab-source", title: "Ask: Fix the login bug" };

      it("round-trips the askSource exactly", () => {
        const parsed = parseSpawnRequest({ ...chatRaw, private: true, askSource });
        expect(parsed).toStrictEqual({ ...chatRaw, private: true, askSource });
      });

      it.each([
        ["an empty title", { ...chatRaw, askSource: { ...askSource, title: "" } }],
        ["an empty source tab", { ...chatRaw, askSource: { ...askSource, tabId: "" } }],
        ["a missing title", { ...chatRaw, askSource: { tabId: askSource.tabId } }],
        ["a non-object askSource", { ...chatRaw, askSource: "tab-source" }],
        ["a null askSource", { ...chatRaw, askSource: null }],
        ["an extra askSource key", { ...chatRaw, askSource: { ...askSource, sessionId: "sid" } }],
      ] as const)("rejects %s", (_label, raw) => {
        expect(() => parseSpawnRequest(raw)).toThrow(/spawn request\.askSource/);
      });

      it.each([
        ["a project request", { ...newRpcRequest, askSource }],
        ["a resume request", { ...resumeRequest, askSource }],
      ] as const)("rejects an askSource on %s", (_label, raw) => {
        expect(() => parseSpawnRequest(raw)).toThrow(/spawn request contains unknown field askSource/);
      });
    });
  });

  describe("ephemeralProviderEnv validation", () => {
    it("accepts valid PROVIDER_ENV_NAMES on rpc-ui requests", () => {
      const parsed = parseSpawnRequest({
        ...newRpcRequest,
        ephemeralProviderEnv: {
          ANTHROPIC_API_KEY: "sk-ant-valid-123",
          OPENROUTER_API_KEY: "sk-or-valid-456",
        },
      });
      expect(parsed).toMatchObject({
        ephemeralProviderEnv: {
          ANTHROPIC_API_KEY: "sk-ant-valid-123",
          OPENROUTER_API_KEY: "sk-or-valid-456",
        },
      });
    });

    it("omits ephemeralProviderEnv when passed an empty object", () => {
      const parsed = parseSpawnRequest({ ...newRpcRequest, ephemeralProviderEnv: {} });
      expect("ephemeralProviderEnv" in parsed).toBe(false);
    });

    it("rejects ephemeralProviderEnv on pty requests", () => {
      expect(() =>
        parseSpawnRequest({
          ...newPtyRequest,
          ephemeralProviderEnv: { ANTHROPIC_API_KEY: "sk-ant-secret" },
        }),
      ).toThrow(/requires rpc-ui/);
    });

    it("rejects unknown env keys and never echoes secret values", () => {
      const secret = "super-secret-value-never-leak";
      expect(() =>
        parseSpawnRequest({
          ...newRpcRequest,
          ephemeralProviderEnv: { PATH: secret },
        }),
      ).toThrow(/not a known provider env variable/);
      try {
        parseSpawnRequest({ ...newRpcRequest, ephemeralProviderEnv: { PATH: secret } });
      } catch (err) {
        expect((err as Error).message).not.toContain(secret);
      }
    });
    it("rejects non-forwardable OAuth env variables without echoing values", () => {
      const secret = "oauth-session-token-secret";
      let thrown: Error | null = null;
      try {
        parseSpawnRequest({
          ...newRpcRequest,
          ephemeralProviderEnv: { ANTHROPIC_OAUTH_TOKEN: secret },
        });
      } catch (err) {
        thrown = err as Error;
      }
      expect(thrown).not.toBeNull();
      expect(thrown!.message).toMatch(/cannot be forwarded/);
      expect(thrown!.message).not.toContain(secret);
    });

    it("rejects empty, whitespace, NUL, and >8192-byte values without echoing secret values", () => {
      const cases: Array<[string, string, RegExp]> = [
        ["empty", "", /non-empty string/],
        ["whitespace", "sk-secret with-space", /whitespace or NUL/],
        ["newline", "sk-secret\nnext-line", /whitespace or NUL/],
        ["NUL", "sk-secret\0tail", /whitespace or NUL/],
        ["oversized", "s".repeat(8193), /exceeds 8192 bytes/],
      ];
      for (const [label, badValue, pattern] of cases) {
        let thrown: Error | null = null;
        try {
          parseSpawnRequest({
            ...newRpcRequest,
            ephemeralProviderEnv: { ANTHROPIC_API_KEY: badValue },
          });
        } catch (err) {
          thrown = err as Error;
        }
        expect(thrown, label).not.toBeNull();
        expect(thrown!.message, label).toMatch(pattern);
        if (badValue.length > 0) {
          expect(thrown!.message, label).not.toContain(badValue);
          expect(thrown!.message, label).not.toContain("sk-secret");
        }
      }
    });
  });

  describe("top-level ephemeralWorkspace and preferredModel validation", () => {
    const validEphemeralWorkspace = {
      workspacePath: "/data/fleet-workspaces/ws-11111111-2222-4333-8444-555555555555",
      projectName: "demo",
      originRepositoryKey: "github.com/acme/demo",
      originProjectCwd: "/local/demo",
      originInstanceId: "inst-local",
      originBaseSha: "a".repeat(40),
      ephemeralBaseSha: "b".repeat(40),
      branch: "omp-ui/demo-1234",
      syncId: "sync-123",
    };

    it("accepts top-level ephemeralWorkspace and preferredModel on rpc-ui requests with worktree: null", () => {
      const parsed = parseSpawnRequest({
        ...newRpcRequest,
        worktree: null,
        ephemeralWorkspace: validEphemeralWorkspace,
        preferredModel: "anthropic/claude-sonnet-4-5",
      });
      expect(parsed).toMatchObject({
        mode: "rpc-ui",
        ephemeralWorkspace: validEphemeralWorkspace,
        preferredModel: "anthropic/claude-sonnet-4-5",
      });
    });

    it("rejects ephemeralWorkspace and preferredModel on pty requests", () => {
      expect(() =>
        parseSpawnRequest({
          ...newPtyRequest,
          worktree: null,
          ephemeralWorkspace: validEphemeralWorkspace,
        }),
      ).toThrow(/requires rpc-ui/);
      expect(() =>
        parseSpawnRequest({
          ...newPtyRequest,
          preferredModel: "anthropic/claude-sonnet-4-5",
        }),
      ).toThrow(/requires rpc-ui/);
    });

    it("rejects ephemeralWorkspace alongside a non-null worktree or nested fleet.ephemeralWorkspace", () => {
      expect(() =>
        parseSpawnRequest({
          ...newRpcRequest,
          ephemeralWorkspace: validEphemeralWorkspace,
        }),
      ).toThrow(/cannot be combined with worktree/);
      expect(() =>
        parseSpawnRequest({
          origin: "new",
          mode: "rpc-ui",
          projectCwd: validEphemeralWorkspace.workspacePath,
          advisor: false,
          cols: 80,
          rows: 24,
          worktree: null,
          ephemeralWorkspace: validEphemeralWorkspace,
          fleet: {
            dispatchId: "d1",
            batchId: null,
            title: "Task",
            prompt: "Do work",
            requestedBy: { instanceId: "inst-local", label: "host", kind: "user", sourceTabId: null },
            ephemeralWorkspace: validEphemeralWorkspace,
          },
        }),
      ).toThrow(/cannot be combined with fleet or swarm ephemeralWorkspace/);
    });
  });
});

describe("parseFleetInteractiveSpawnRequest", () => {
  const base = {
    machineKey: "remote-1",
    projectCwd: "/local/demo",
    cols: 80,
    rows: 24,
  };

  it("accepts minimal and full interactive remote spawn requests", () => {
    expect(parseFleetInteractiveSpawnRequest(base)).toEqual(base);
    expect(
      parseFleetInteractiveSpawnRequest({
        ...base,
        remoteProjectCwd: null,
        mode: "rpc-ui",
        planMode: true,
        private: true,
        advisor: true,
        advisorModel: "openrouter/advisor",
        worktree: null,
        ephemeralBranch: "feat/remote-branch",
        syncBase: "commit-and-wip",
      }),
    ).toMatchObject({
      machineKey: "remote-1",
      remoteProjectCwd: null,
      mode: "rpc-ui",
      planMode: true,
      ephemeralBranch: "feat/remote-branch",
      syncBase: "commit-and-wip",
    });
  });

  it("rejects LOCAL_MACHINE_KEY, planMode on pty, bad branch names, and unknown keys", () => {
    expect(() => parseFleetInteractiveSpawnRequest({ ...base, machineKey: "local" })).toThrow(/not local/);
    expect(() => parseFleetInteractiveSpawnRequest({ ...base, mode: "pty", planMode: true })).toThrow(/planMode/);
    expect(() => parseFleetInteractiveSpawnRequest({ ...base, ephemeralBranch: "../bad" })).toThrow(/branch/);
    expect(() => parseFleetInteractiveSpawnRequest({ ...base, extraField: 1 })).toThrow(/unknown field extraField/);
  });
});

describe("parseSpawnRequest sharedLaunch and sharedResume (#1932)", () => {
  const actor = {
    name: "Alex",
    principalKind: "member" as const,
    principalId: "per_alex",
    at: "2026-12-27T00:00:00.000Z",
  };

  it("accepts valid sharedLaunch on rpc-ui and rejects yolo/private/pty", () => {
    const ok = parseSpawnRequest({
      origin: "new",
      projectCwd: "/repo/a",
      mode: "rpc-ui",
      advisor: false,
      cols: 80,
      rows: 24,
      worktree: null,
      sharedLaunch: {
        startedBy: actor,
        approvalMode: "write",
        maxCostUsd: 5,
        warnCostUsd: 4,
      },
    });
    expect(ok.origin === "new" && !("chat" in ok) && ok.mode === "rpc-ui" && ok.sharedLaunch?.approvalMode).toBe("write");

    expect(() =>
      parseSpawnRequest({
        origin: "new",
        projectCwd: "/repo/a",
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
        sharedLaunch: { startedBy: actor, approvalMode: "yolo", maxCostUsd: null, warnCostUsd: null },
      }),
    ).toThrow(/approvalMode/);

    expect(() =>
      parseSpawnRequest({
        origin: "new",
        projectCwd: "/repo/a",
        mode: "rpc-ui",
        advisor: false,
        cols: 80,
        rows: 24,
        worktree: null,
        private: true,
        sharedLaunch: { startedBy: actor, approvalMode: "write", maxCostUsd: null, warnCostUsd: null },
      }),
    ).toThrow(/private/);
  });

  it("accepts valid sharedResume on rpc-ui and rejects yolo and pty", () => {
    const ok = parseSpawnRequest({
      origin: "resume",
      resumeTabId: "tab-1",
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
      sharedResume: {
        resumedBy: actor,
        approvalFloor: "write",
        maxCostUsd: 5,
        warnCostUsd: 4,
      },
    });
    expect(ok.origin === "resume" && ok.sharedResume?.approvalFloor).toBe("write");

    expect(() =>
      parseSpawnRequest({
        origin: "resume",
        resumeTabId: "tab-1",
        mode: "rpc-ui",
        cols: 80,
        rows: 24,
        sharedResume: { resumedBy: actor, approvalFloor: "yolo", maxCostUsd: null, warnCostUsd: null },
      }),
    ).toThrow(/approvalFloor/);

    expect(() =>
      parseSpawnRequest({
        origin: "resume",
        resumeTabId: "tab-1",
        mode: "pty",
        cols: 80,
        rows: 24,
        sharedResume: { resumedBy: actor, approvalFloor: "write", maxCostUsd: null, warnCostUsd: null },
      }),
    ).toThrow(/pty/);
  });
});
