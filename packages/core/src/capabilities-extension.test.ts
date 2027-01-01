import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CAPABILITIES_COMMAND,
  CAPABILITIES_OVERRIDE_ARG_PREFIX,
  CAPABILITIES_STATUS_KEY,
  CAPABILITIES_TOOL_ARG_PREFIX,
  parseCapabilitySnapshot,
  type CapabilitySnapshot,
} from "./capabilities";
import { capabilitiesExtensionPath, writeCapabilitiesExtension } from "./capabilities-extension";
import { transpileGeneratedExtension, typecheckGeneratedExtension } from "./generated-extension-test-utils";
import { MAGIC_KEYWORDS } from "./magic-keywords";

const dirs: string[] = [];

function tempLineage(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-capabilities-"));
  dirs.push(dir);
  return dir;
}

/** The fake root's full surface: read probes plus the tool-control methods. */
interface FakeSession {
  id: string;
  promptCalls: number;
  promptValue: unknown;
  promptError: unknown;
  disposeCalls: number;
  sessionManager: { getSessionId?: () => unknown } | undefined;
  skills: unknown[] | undefined;
  skillsSettings: { enableSkillCommands?: unknown } | undefined;
  settings: { values: Record<string, unknown> };
  toolInfos: Record<string, unknown>[];
  toolByName: Map<string, unknown>;
  enabledNames: string[];
  activeNames: string[];
  mountedNames: string[];
  evalBridgeNames: string[];
  setterCalls: { enabled: string[]; mounted: string[]; force: unknown }[];
  setterError: unknown;
  setterApplies: boolean;
  setterGate: Promise<void> | null;
  queueRuns: number;
  planMode: { enabled?: boolean } | undefined;
  headChangeHeld: boolean;
  isStreaming: boolean;
  isAborting: boolean;
  agent: { wireTools?: { tools: Array<{ name: string; customWireName?: string }> } } | undefined;
  refreshCalls: unknown[];
  refreshImpl: ((tools: unknown) => unknown) | null;
  forceHeadFoldCalls: number;
  forceHeadFoldError: unknown;
  getAllToolInfos(): Record<string, unknown>[];
  getEnabledToolNames(): string[];
  getActiveToolNames(): string[];
  getMountedXdevToolNames(): string[];
  getEvalBridgeToolNames(): string[];
  getPlanModeState(): { enabled?: boolean } | undefined;
  runToolRegistryMutation(work: () => Promise<unknown>): Promise<unknown>;
  setActiveToolPresentation(enabled: string[], mounted: string[], force?: boolean): Promise<void>;
  getToolByName(name: string): unknown;
  refreshRpcHostTools(tools: unknown): unknown;
  forceHeadFold?: () => Promise<void>;
  dispose(): void;
  prompt(...args: unknown[]): unknown;
}

interface CapabilitiesHarness {
  FakeAgentSession: new (id: string) => FakeSession;
  published: CapabilitySnapshot[];
  invoke: (args: string) => Promise<void>;
  arm: () => Promise<void>;
  latest: () => CapabilitySnapshot;
  emit: (event: string) => Promise<void>;
  reinvokeFactory: () => void;
}

/** The module space the generated bridge's literal imports resolve to (ADR-0036). */
interface CapabilitiesSeam {
  require(specifier: string): unknown;
  settings: Record<string, unknown>;
}

function keywordSettings(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const values: Record<string, unknown> = { "magicKeywords.enabled": true };
  for (const keyword of MAGIC_KEYWORDS) values[`magicKeywords.${keyword.id}`] = true;
  return { ...values, ...overrides };
}

function registryRequire(settingsBySession: unknown): unknown {
  return {
    lookup: (id: string) => ({
      get: (settings: unknown) =>
        (settings as { values?: Record<string, unknown> } | null)?.values?.[id] ??
        (settingsBySession as Record<string, unknown>)[id],
    }),
  };
}

interface FakeMcpManager {
  getConnectedServers(): string[];
  getServerResources(server: string): { resources: unknown[]; templates?: unknown[] } | undefined;
  ensureServerResources?(server: string): Promise<void>;
}

/** The full bridge environment: registry, keyword table, and optional MCPManager. */
function fullSeam(
  settings: Record<string, unknown> = keywordSettings(),
  mcpManager: FakeMcpManager | null = {
    getConnectedServers: () => [],
    getServerResources: () => undefined,
  },
): CapabilitiesSeam {
  return {
    settings,
    require: (specifier: string): unknown => {
      if (specifier === "@oh-my-pi/pi-coding-agent/config/registry") return registryRequire(settings);
      if (specifier === "@oh-my-pi/pi-coding-agent/modes/magic-keywords") {
        return { MAGIC_KEYWORDS };
      }
      if (specifier === "@oh-my-pi/pi-coding-agent/mcp/manager") {
        if (mcpManager === null) throw new Error("missing mcp/manager");
        return { MCPManager: { instance: () => mcpManager } };
      }
      throw new Error("generated bridge required an unowned module: " + specifier);
    },
  };
}

/** A module space where neither bundled specifier resolves. */
function emptySeam(): CapabilitiesSeam {
  return {
    settings: keywordSettings(),
    require: (specifier: string): unknown => {
      throw new Error("Cannot find package '@oh-my-pi/pi-coding-agent' from " + specifier);
    },
  };
}

function executableExtension(
  seam: CapabilitiesSeam = fullSeam(),
  mcpOverrideNames: readonly string[] = [],
): CapabilitiesHarness {
  class FakeAgentSession {
    id: string;
    promptCalls = 0;
    promptValue: unknown = undefined;
    promptError: unknown = null;
    disposeCalls = 0;
    sessionManager: { getSessionId?: () => unknown } | undefined;
    skills: unknown[] | undefined = [];
    skillsSettings: { enableSkillCommands?: unknown } | undefined = { enableSkillCommands: true };
    settings = { values: { ...seam.settings } };
    toolInfos: Record<string, unknown>[] = [
      { name: "alpha", description: "base tool", source: "builtin", sourcePath: "/pkg/alpha.ts" },
    ];
    toolByName = new Map<string, unknown>();
    enabledNames: string[] = [];
    activeNames: string[] = [];
    mountedNames: string[] = [];
    evalBridgeNames: string[] = [];
    setterCalls: { enabled: string[]; mounted: string[]; force: unknown }[] = [];
    setterError: unknown = null;
    setterApplies = true;
    setterGate: Promise<void> | null = null;
    queueRuns = 0;
    planMode: { enabled?: boolean } | undefined = undefined;
    headChangeHeld = false;
    isStreaming = false;
    isAborting = false;
    agent: { wireTools?: { tools: Array<{ name: string; customWireName?: string }> } } | undefined = {
      wireTools: { tools: [] },
    };
    refreshCalls: unknown[] = [];
    refreshImpl: ((tools: unknown) => unknown) | null = null;
    forceHeadFoldCalls = 0;
    forceHeadFoldError: unknown = null;

    constructor(id: string) {
      this.id = id;
      this.sessionManager = { getSessionId: (): string => this.id };
    }

    getAllToolInfos(): Record<string, unknown>[] {
      return this.toolInfos;
    }

    getEnabledToolNames(): string[] {
      return this.enabledNames;
    }

    getActiveToolNames(): string[] {
      return this.activeNames;
    }

    getMountedXdevToolNames(): string[] {
      return this.mountedNames;
    }

    getEvalBridgeToolNames(): string[] {
      return this.evalBridgeNames;
    }

    getPlanModeState(): { enabled?: boolean } | undefined {
      return this.planMode;
    }

    runToolRegistryMutation(work: () => Promise<unknown>): Promise<unknown> {
      this.queueRuns += 1;
      return work();
    }

    async setActiveToolPresentation(
      enabled: string[],
      mounted: string[],
      force?: boolean,
    ): Promise<void> {
      this.setterCalls.push({ enabled: [...enabled], mounted: [...mounted], force });
      if (this.setterError !== null) throw this.setterError;
      if (this.setterGate !== null) await this.setterGate;
      if (this.setterApplies) {
        this.enabledNames = [...enabled];
        this.mountedNames = [...mounted];
      }
    }

    getToolByName(name: string): unknown {
      return this.toolByName.get(name) ?? null;
    }

    refreshRpcHostTools(tools: unknown): unknown {
      this.refreshCalls.push(tools);
      if (this.refreshImpl) return this.refreshImpl(tools);
      return Promise.resolve();
    }

    forceHeadFold?: () => Promise<void> = async (): Promise<void> => {
      this.forceHeadFoldCalls += 1;
      if (this.forceHeadFoldError !== null) throw this.forceHeadFoldError;
      this.headChangeHeld = false;
      if (this.agent?.wireTools) {
        this.agent.wireTools.tools = this.activeNames.map((name) => ({ name }));
      }
    };

    dispose(): void {
      this.disposeCalls += 1;
    }

    prompt(...args: unknown[]): unknown {
      void args;
      this.promptCalls += 1;
      if (this.promptError !== null) throw this.promptError;
      return this.promptValue !== undefined ? this.promptValue : Promise.resolve();
    }
  }

  const source = fs.readFileSync(writeCapabilitiesExtension(tempLineage(), mcpOverrideNames), "utf8");
  const output = transpileGeneratedExtension(source, "cjs");
  const loaded = { exports: {} as { default?: (api: unknown) => void } };
  // The bridge reaches omp's registry and keyword table through literal dynamic
  // imports, which CommonJS transpilation turns into require() (ADR-0036).
  Function("module", "exports", "require", output)(loaded, loaded.exports, seam.require);
  const factory = loaded.exports.default;
  if (!factory) throw new Error("generated extension has no default factory");

  let handler:
    | ((args: string, ctx: { ui: { setStatus: (key: string, text: string | undefined) => void } }) => Promise<void>)
    | undefined;
  const eventHandlers = new Map<string, Array<() => Promise<void> | void>>();
  const published: CapabilitySnapshot[] = [];
  const register = (): void => {
    factory({
      pi: { AgentSession: FakeAgentSession, VERSION: "18.4.10" },
      on: (event: string, fn: () => Promise<void> | void): void => {
        const list = eventHandlers.get(event) ?? [];
        list.push(fn);
        eventHandlers.set(event, list);
      },
      registerCommand: (name: string, options: { handler: typeof handler }): void => {
        expect(name).toBe(CAPABILITIES_COMMAND);
        handler = options.handler;
      },
    });
  };
  register();
  const invoke = async (args: string): Promise<void> => {
    if (!handler) throw new Error("generated extension did not register its command");
    await handler(args, {
      ui: {
        setStatus: (key, text): void => {
          expect(key).toBe(CAPABILITIES_STATUS_KEY);
          const snapshot = parseCapabilitySnapshot(text);
          if (!snapshot) throw new Error("published a snapshot the shared wire parser rejects");
          published.push(snapshot);
        },
      },
    });
  };

  return {
    FakeAgentSession,
    published,
    invoke,
    // The bridge's literal imports settle a few microtasks after the factory
    // runs (ADR-0036); let them land before the first publish.
    arm: async (): Promise<void> => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
      await invoke("");
    },
    latest: (): CapabilitySnapshot => {
      const value = published.at(-1);
      if (!value) throw new Error("generated extension published no snapshot");
      return value;
    },
    emit: async (event: string): Promise<void> => {
      for (const fn of eventHandlers.get(event) ?? []) {
        await Promise.resolve(fn());
      }
    },
    reinvokeFactory: register,
  };
}

function publishedTools(snapshot: CapabilitySnapshot) {
  return snapshot.tools.status === "available" ? snapshot.tools.items : [];
}

function publishedSkills(snapshot: CapabilitySnapshot) {
  return snapshot.skills.status === "available" ? snapshot.skills.items : [];
}

/** Binds a two-tool root (alpha enabled, beta inactive) and arms the bridge. */
async function armRoot(harness: CapabilitiesHarness, id = "root-a"): Promise<FakeSession> {
  const root = new harness.FakeAgentSession(id);
  root.toolInfos = [
    { name: "alpha", description: "alpha", source: "builtin", sourcePath: "/pkg/alpha.ts" },
    { name: "beta", description: "beta", source: "builtin", sourcePath: "/pkg/beta.ts" },
  ];
  root.enabledNames = ["alpha"];
  await root.prompt();
  await harness.arm();
  return root;
}

function mutationArgs(input: {
  processKey: string;
  sessionId: string | null;
  name: string;
  enabled: boolean;
  id?: string;
  expiresAt?: number;
}): string {
  return (
    CAPABILITIES_TOOL_ARG_PREFIX +
    JSON.stringify({
      id: input.id ?? "mut-1",
      processKey: input.processKey,
      sessionId: input.sessionId,
      name: input.name,
      enabled: input.enabled,
      expiresAt: input.expiresAt ?? Date.now() + 30_000,
    })
  );
}

function sendMutation(
  harness: CapabilitiesHarness,
  root: { id: string },
  name: string,
  enabled: boolean,
  overrides: { id?: string; expiresAt?: number; sessionId?: string } = {},
): Promise<void> {
  return harness.invoke(
    mutationArgs({
      processKey: harness.latest().processKey,
      sessionId: overrides.sessionId ?? root.id,
      name,
      enabled,
      id: overrides.id,
      expiresAt: overrides.expiresAt,
    }),
  );
}

/** Flushes the pure-microtask await chain from the handler down to the setter. */
async function settleMicrotasks(times = 64): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("writeCapabilitiesExtension", () => {
  it("writes the extension into the lineage dir, creating it when absent", () => {
    const lineage = path.join(tempLineage(), "nested");
    const file = writeCapabilitiesExtension(lineage);
    expect(file).toBe(capabilitiesExtensionPath(lineage));
    expect(fs.existsSync(file)).toBe(true);
  });

  it("is rewritten on every spawn, so a stale build cannot outvote the contract", () => {
    const lineage = tempLineage();
    const file = writeCapabilitiesExtension(lineage);
    fs.writeFileSync(file, "// stale from an older omp-ui\n", "utf8");
    writeCapabilitiesExtension(lineage);
    const output = transpileGeneratedExtension(fs.readFileSync(file, "utf8"), "cjs");
    const loaded = { exports: {} as { default?: unknown } };
    Function("module", "exports", output)(loaded, loaded.exports);
    expect(typeof loaded.exports.default).toBe("function");
  });

  it("writes a strict TypeScript extension omp can load", () => {
    typecheckGeneratedExtension(writeCapabilitiesExtension(tempLineage()));
  });
});

describe("generated capabilities extension", () => {
  it("publishes both sections missing-api when no session has ever prompted", async () => {
    const harness = executableExtension();
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.sessionId).toBeNull();
    expect(snapshot.skillCommandsEnabled).toBeNull();
    expect(snapshot.skills).toEqual({ status: "unavailable", reason: "missing-api" });
    expect(snapshot.tools).toEqual({ status: "unavailable", reason: "missing-api" });
  });

  it("lists hidden skills and keeps identifiers verbatim while sanitizing descriptions", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.skills = [
      {
        name: "deep\u0001skill",
        description: "uses\u0000control chars",
        filePath: "/skills/deep/SKILL.md",
        source: "curated",
        _source: { level: "user" },
        hide: true,
      },
      { name: "temp", description: "t", filePath: "/tmp/SKILL.md", _source: { level: "temporary" } },
    ];
    await root.prompt();
    await harness.arm();
    const snapshot = harness.latest();
    expect(publishedSkills(snapshot)).toEqual([
      {
        name: "deep\u0001skill",
        description: "uses control chars",
        descriptionTruncated: false,
        filePath: "/skills/deep/SKILL.md",
        source: "curated",
        scope: "user",
        hidden: true,
      },
      {
        name: "temp",
        description: "t",
        descriptionTruncated: false,
        filePath: "/tmp/SKILL.md",
        source: null,
        scope: null,
        hidden: null,
      },
    ]);
    expect(snapshot.sessionId).toBe("root-a");
    expect(snapshot.ompVersion).toBe("18.4.10");
    expect(snapshot.skillCommandsEnabled).toBe(true);
    expect(snapshot.revision).toBe(1);
    expect(snapshot.processKey.length).toBeGreaterThan(0);
  });

  it("reports exact access booleans and only probe-backed MCP ownership", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.toolInfos = [
      { name: "beta", description: "indirect", source: "extension", sourcePath: "/pkgs/beta.ts" },
      { name: "mcp__ghost__x", description: "name looks mcp", source: "unknown", sourcePath: null },
      { name: "drive.upload", description: "real mcp", source: "mcp", sourcePath: "/synth", scope: "temporary" },
      { name: "odd", description: "o", source: "plugin", sourcePath: "/p/odd.js" },
    ];
    root.toolByName.set("drive.upload", { name: "drive.upload", mcpServerName: "drive", mcpToolName: "upload" });
    root.enabledNames = ["beta", "drive.upload"];
    root.activeNames = ["drive.upload"];
    root.evalBridgeNames = ["beta"];
    await root.prompt();
    await harness.arm();
    const byName = new Map(publishedTools(harness.latest()).map((t) => [t.name, t]));
    expect(byName.get("beta")).toMatchObject({ enabled: true, direct: false, mounted: false, evalBridge: true });
    expect(byName.get("mcp__ghost__x")).toMatchObject({ source: "unknown", mcpServerName: null, mcpToolName: null });
    expect(byName.get("drive.upload")).toMatchObject({
      source: "mcp",
      sourcePath: null,
      mcpServerName: "drive",
      mcpToolName: "upload",
    });
    expect(byName.get("odd")).toMatchObject({ source: "unknown", sourcePath: "/p/odd.js" });
  });

  it("maps origin from sourceInfo scalars and treats synthesis markers as no path", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.toolInfos = [
      { name: "sourced", description: "real omp row", parameters: {}, sourceInfo: { kind: "Builtin" } },
      { name: "bare", description: "no sourceInfo at all", parameters: {} },
      {
        name: "ephemeral",
        description: "synthesized path",
        parameters: {},
        sourcePath: "/runtime/synth.ts",
        sourceInfo: { kind: "extension", scope: "temporary-runtime" },
      },
    ];
    await root.prompt();
    await harness.arm();
    const byName = new Map(publishedTools(harness.latest()).map((t) => [t.name, t]));
    expect(byName.get("sourced")).toMatchObject({ source: "builtin" });
    expect(byName.get("bare")).toMatchObject({ source: "unknown", sourcePath: null });
    expect(byName.get("ephemeral")).toMatchObject({ source: "extension", sourcePath: null });
  });

  it("yields null access fields per missing or throwing method without touching the others", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.enabledNames = ["alpha"];
    root.activeNames = ["alpha"];
    Object.assign(root, { getEnabledToolNames: undefined });
    Object.assign(root, {
      getMountedXdevToolNames: (): never => {
        throw new Error("disposed");
      },
    });
    await root.prompt();
    await harness.arm();
    expect(publishedTools(harness.latest())[0]).toMatchObject({
      enabled: null,
      direct: true,
      mounted: null,
      evalBridge: false,
    });
  });

  it("reads mounted tools and allows tool control via getMountedToolCommandNames on omp 19.1+", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.toolInfos = [
      { name: "alpha", description: "base", source: "builtin", sourcePath: null },
      { name: "lsp", description: "lang", source: "builtin", sourcePath: null },
    ];
    root.enabledNames = ["alpha", "lsp"];
    root.activeNames = ["alpha"];
    root.mountedNames = ["lsp"];
    // Simulate omp 19.1+: getMountedXdevToolNames removed, getMountedToolCommandNames present.
    Object.assign(root, {
      getMountedXdevToolNames: undefined,
      getMountedToolCommandNames: () => root.mountedNames,
    });
    await root.prompt();
    await harness.arm();

    const snap = harness.latest();
    expect(snap.toolControl).toBe("available");
    const byName = new Map(publishedTools(snap).map((t) => [t.name, t]));
    expect(byName.get("lsp")).toMatchObject({ enabled: true, direct: false, mounted: true });
    expect(byName.get("alpha")).toMatchObject({ enabled: true, direct: true, mounted: false });

    await sendMutation(harness, root, "lsp", false);
    expect(root.setterCalls[0]).toEqual({ enabled: ["alpha"], mounted: [], force: false });
    expect(harness.latest().toolMutation).toEqual({ id: "mut-1", name: "lsp", enabled: false, status: "applied" });
  });

  it("replaces metadata under an unchanged name and stops publishing once settled", async () => {
    vi.useFakeTimers();
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.skills = [{ name: "s", description: "d", filePath: "/s/SKILL.md", hide: true }];
    await root.prompt();
    await harness.arm();
    expect(harness.published).toHaveLength(1);

    root.toolInfos[0].description = "edited in place";
    (root.skills[0] as { hide?: boolean }).hide = false;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(harness.published).toHaveLength(2);
    const snapshot = harness.latest();
    expect(snapshot.revision).toBe(2);
    expect(snapshot.processKey).toBe(harness.published[0].processKey);
    expect(publishedTools(snapshot)[0].description).toBe("edited in place");
    expect(publishedSkills(snapshot)[0].hidden).toBe(false);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(harness.published).toHaveLength(2);
  });

  it("never lets a descendant prompt call replace the captured root", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    const child = new harness.FakeAgentSession("child");
    child.toolInfos = [{ name: "child-tool", description: "c", source: "sdk", sourcePath: null }];

    await root.prompt();
    await harness.arm();
    await child.prompt();
    expect(harness.published).toHaveLength(1);

    await root.prompt();
    expect(publishedTools(harness.latest()).map((t) => t.name)).toEqual(["alpha"]);
    expect(harness.published.every((frame) => publishedTools(frame).every((t) => t.name !== "child-tool"))).toBe(true);
  });

  it("passes the prompt result through, including thrown and rejected originals", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    await root.prompt();
    await harness.arm();

    root.promptValue = "sentinel";
    expect(root.prompt()).toBe("sentinel");
    root.promptValue = undefined;

    const boom = new Error("boom");
    root.promptError = boom;
    let caught: unknown;
    try {
      root.prompt();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(boom);
    root.promptError = null;

    const later = new Error("later");
    root.promptValue = Promise.reject(later);
    const pending = root.prompt();
    root.promptValue = undefined;
    await expect(pending).rejects.toBe(later);
    expect(root.promptCalls).toBe(4);
  });

  it("replaces the whole inventory when the root session id changes like /new", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    await root.prompt();
    await harness.arm();

    root.id = "root-b";
    root.toolInfos = [{ name: "fresh", description: "n", source: "builtin", sourcePath: null }];
    await root.prompt();
    const snapshot = harness.latest();
    expect(snapshot.sessionId).toBe("root-b");
    expect(publishedTools(snapshot).map((t) => t.name)).toEqual(["fresh"]);
    expect(snapshot.revision).toBe(2);
  });

  it("drops both rosters to payload-too-large instead of publishing a partial inventory", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    root.toolInfos = Array.from({ length: 200 }, (_unused, index) => ({
      name: "tool-" + index,
      description: "x".repeat(2_000),
      source: "builtin",
      sourcePath: "/pkg/tool.ts",
    }));
    await root.prompt();
    await harness.arm();
    const snapshot = harness.latest();
    expect(snapshot.version).toBe(1);
    expect(snapshot.skills).toEqual({ status: "unavailable", reason: "payload-too-large" });
    expect(snapshot.tools).toEqual({ status: "unavailable", reason: "payload-too-large" });
  });

  it("stops polling only when the root session shuts down", async () => {
    vi.useFakeTimers();
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    await root.prompt();
    await harness.arm();
    const child = new harness.FakeAgentSession("child");
    await child.prompt();
    child.dispose();

    root.toolInfos[0].description = "landed after a child shutdown";
    await vi.advanceTimersByTimeAsync(2_000);
    expect(harness.published).toHaveLength(2);

    root.dispose();
    root.toolInfos[0].description = "landed after the root shutdown";
    await vi.advanceTimersByTimeAsync(10_000);
    expect(harness.published).toHaveLength(2);
    expect(root.disposeCalls).toBe(1);
  });
});

describe("generated capabilities extension: tool mutation", () => {
  it("enables and disables a tool through the setter, preserving unrelated selections", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.toolInfos.push({ name: "gamma", description: "g", source: "sdk", sourcePath: null });
    root.enabledNames = ["alpha", "gamma"];
    root.mountedNames = ["gamma", "beta"];
    const frames = harness.published.length;

    await sendMutation(harness, root, "beta", true);
    expect(root.setterCalls[0]).toEqual({
      enabled: ["alpha", "gamma", "beta"],
      mounted: ["gamma", "beta"],
      force: false,
    });
    let snapshot = harness.latest();
    expect(snapshot.toolControl).toBe("available");
    expect(snapshot.toolMutation).toEqual({ id: "mut-1", name: "beta", enabled: true, status: "applied" });
    expect(publishedTools(snapshot).find((tool) => tool.name === "beta")?.enabled).toBe(true);

    await sendMutation(harness, root, "beta", false, { id: "mut-2" });
    expect(root.setterCalls[1]).toEqual({ enabled: ["alpha", "gamma"], mounted: ["gamma"], force: false });
    snapshot = harness.latest();
    expect(snapshot.toolMutation).toEqual({ id: "mut-2", name: "beta", enabled: false, status: "applied" });
    // Every publish after the first mutation carries the latest record.
    expect(harness.published.slice(frames).every((frame) => frame.toolMutation !== null)).toBe(true);
  });

  it("round-trips exact registry names with spaces and punctuation", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    const name = "web search (v2)!";
    root.toolInfos.push({ name, description: "w", source: "sdk", sourcePath: null });
    await sendMutation(harness, root, name, true);
    expect(root.setterCalls[0]?.enabled).toEqual(["alpha", name]);
    expect(harness.latest().toolMutation).toEqual({ id: "mut-1", name, enabled: true, status: "applied" });
  });

  it("throws on malformed or unknown args without arming or mutating", async () => {
    vi.useFakeTimers();
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    await root.prompt();
    const good = {
      id: "m",
      processKey: "pk",
      sessionId: "root-a",
      name: "beta",
      enabled: true,
      expiresAt: Date.now() + 1_000,
    };
    const bad = [
      "tool beta alpha",
      "tool",
      "tool " + JSON.stringify([good]),
      "tool " + JSON.stringify({ ...good, extra: true }),
      "tool " + JSON.stringify({ ...good, enabled: "yes" }),
      "tool " + JSON.stringify({ id: "m", processKey: "pk", name: "beta", enabled: true, expiresAt: 1 }),
      "tool not-json",
      "read beta",
    ];
    for (const args of bad) await expect(harness.invoke(args)).rejects.toThrow();
    expect(root.setterCalls).toHaveLength(0);
    // A failed verb never arms the poll either: timers advancing publish nothing.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(harness.published).toHaveLength(0);
  });

  it("refuses a second concurrent mutation and queues later root prompts", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    let releaseGate!: () => void;
    root.setterGate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });

    const first = sendMutation(harness, root, "beta", true);
    await settleMicrotasks();
    expect(root.setterCalls).toHaveLength(1);

    const callsBefore = root.promptCalls;
    const deferred = root.prompt("ship it");
    expect(root.promptCalls).toBe(callsBefore);

    await sendMutation(harness, root, "alpha", false, { id: "mut-2" });
    expect(harness.latest().toolMutation).toEqual({
      id: "mut-2",
      name: "alpha",
      enabled: false,
      status: "busy",
    });

    releaseGate();
    await first;
    await deferred;
    expect(root.promptCalls).toBe(callsBefore + 1);
    expect(root.setterCalls).toHaveLength(1);
    expect(harness.latest().toolMutation).toEqual({ id: "mut-1", name: "beta", enabled: true, status: "applied" });
  });

  it("keeps rosters available when control APIs are missing and settles mutations unsupported", async () => {
    const harness = executableExtension();
    const root = new harness.FakeAgentSession("root-a");
    Object.assign(root, { setActiveToolPresentation: undefined });
    root.enabledNames = ["alpha"];
    await root.prompt();
    await harness.arm();
    expect(harness.latest().tools.status).toBe("available");
    expect(harness.latest().toolControl).toBe("unsupported");

    await sendMutation(harness, root, "beta", true);
    const snapshot = harness.latest();
    expect(snapshot.toolMutation).toEqual({ id: "mut-1", name: "beta", enabled: true, status: "unsupported" });
    expect(snapshot.tools.status).toBe("available");
    expect(snapshot.toolControl).toBe("unsupported");
  });

  it("applies directly when the runtime exposes no registry queue", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    Object.assign(root, { runToolRegistryMutation: undefined });
    await sendMutation(harness, root, "beta", true);
    expect(root.queueRuns).toBe(0);
    expect(root.setterCalls).toHaveLength(1);
    expect(harness.latest().toolControl).toBe("available");
    expect(harness.latest().toolMutation?.status).toBe("applied");
  });

  it("settles setter failures, unconfirmed readback, and past deadlines into published statuses", async () => {
    const failing = executableExtension();
    const rootA = await armRoot(failing);
    rootA.setterError = new Error("registry refused");
    await sendMutation(failing, rootA, "beta", true);
    expect(failing.latest().toolMutation).toEqual({
      id: "mut-1",
      name: "beta",
      enabled: true,
      status: "apply-failed",
    });

    const stalled = executableExtension();
    const rootB = await armRoot(stalled);
    rootB.setterApplies = false;
    await sendMutation(stalled, rootB, "beta", true);
    expect(stalled.latest().toolMutation?.status).toBe("not-applied");

    const late = executableExtension();
    const rootC = await armRoot(late);
    await sendMutation(late, rootC, "beta", true, { expiresAt: Date.now() - 1 });
    expect(late.latest().toolMutation?.status).toBe("expired");
    expect(rootC.setterCalls).toHaveLength(0);
  });

  it("refuses to disable write while plan mode is on and still enables it", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.toolInfos.push({ name: "write", description: "w", source: "builtin", sourcePath: null });
    root.planMode = { enabled: true };
    root.enabledNames = ["alpha", "write"];
    await sendMutation(harness, root, "write", false);
    expect(harness.latest().toolMutation).toEqual({
      id: "mut-1",
      name: "write",
      enabled: false,
      status: "mode-required",
    });
    expect(root.setterCalls).toHaveLength(0);

    root.enabledNames = ["alpha"];
    await sendMutation(harness, root, "write", true, { id: "mut-2" });
    expect(harness.latest().toolMutation?.status).toBe("applied");
    expect(root.setterCalls).toHaveLength(1);
  });

  it("answers already-satisfied requests as applied without touching the setter", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    await sendMutation(harness, root, "alpha", true);
    expect(harness.latest().toolMutation).toEqual({ id: "mut-1", name: "alpha", enabled: true, status: "applied" });
    await sendMutation(harness, root, "beta", false, { id: "mut-2" });
    expect(harness.latest().toolMutation?.status).toBe("applied");
    expect(root.setterCalls).toHaveLength(0);
    expect(harness.published).toHaveLength(3);
  });

  it("force-publishes refused completions and reports busy while the runtime is occupied", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    const frames = harness.published.length;

    // Identity mismatch (a stale session id) refuses before anything else.
    await sendMutation(harness, root, "beta", true, { sessionId: "root-zombie" });
    expect(harness.published).toHaveLength(frames + 1);
    expect(harness.latest().toolMutation?.status).toBe("stale");
    expect(root.setterCalls).toHaveLength(0);

    // A non-capability root prompt in flight is busy — the barrier's guard.
    let releasePrompt!: () => void;
    root.promptValue = new Promise<void>((resolve) => {
      releasePrompt = resolve;
    });
    const inFlight = root.prompt("working");
    root.promptValue = undefined;
    await settleMicrotasks();
    await sendMutation(harness, root, "beta", true, { id: "mut-2" });
    expect(harness.latest().toolMutation?.status).toBe("busy");
    expect(root.setterCalls).toHaveLength(0);
    releasePrompt();
    await inFlight;

    // A present-and-busy streaming getter refuses too.
    Object.assign(root, { isStreaming: true });
    await sendMutation(harness, root, "beta", true, { id: "mut-3" });
    expect(harness.latest().toolMutation?.status).toBe("busy");
    expect(root.setterCalls).toHaveLength(0);
  });

  it("clears the retained mutation when the root session id changes like /new", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    await sendMutation(harness, root, "beta", true);
    expect(harness.latest().toolMutation?.status).toBe("applied");

    root.id = "root-b";
    await root.prompt();
    const snapshot = harness.latest();
    expect(snapshot.sessionId).toBe("root-b");
    expect(snapshot.toolMutation).toBeNull();
    expect(snapshot.toolControl).toBe("available");
  });
});
describe("magic keyword gate publishing", () => {
  it("publishes omp's rows with enabled = magicKeywords.enabled && magicKeywords.<id>", async () => {
    const h = executableExtension(fullSeam(keywordSettings({ "magicKeywords.orchestrate": false })));
    await armRoot(h);
    const section = h.latest().magicKeywords;
    expect(section.status).toBe("available");
    if (section.status !== "available") return;
    expect(section.items.map((row) => row.id)).toEqual(MAGIC_KEYWORDS.map((k) => k.id));
    expect(section.items.map((row) => row.word)).toEqual(MAGIC_KEYWORDS.map((k) => k.word));
    expect(section.items.map((row) => row.requires)).toEqual(MAGIC_KEYWORDS.map((k) => [...k.requires]));
    // Derived from the table's order so a new keyword row never desynchronises
    // this positional list; orchestrate is the one switched off above.
    expect(section.items.map((row) => row.enabled)).toEqual(
      MAGIC_KEYWORDS.map((k) => k.id !== "orchestrate"),
    );
    const off = executableExtension(fullSeam(keywordSettings({ "magicKeywords.enabled": false })));
    await armRoot(off);
    const master = off.latest().magicKeywords;
    expect(master.status).toBe("available");
    if (master.status !== "available") return;
    expect(master.items.every((row) => row.enabled === false)).toBe(true);
  });

  it("reports read-failed, not off, when a setting is not a boolean", async () => {
    const h = executableExtension(fullSeam(keywordSettings({ "magicKeywords.jevify": "off" })));
    await armRoot(h);
    expect(h.latest().magicKeywords).toEqual({ status: "unavailable", reason: "read-failed" });
  });

  it("reports missing-api when the registry does not resolve", async () => {
    const h = executableExtension(emptySeam());
    await armRoot(h);
    expect(h.latest().magicKeywords).toEqual({ status: "unavailable", reason: "missing-api" });
  });

  it("republishes on the next poll tick after a live setting change", async () => {
    vi.useFakeTimers();
    try {
      const h = executableExtension();
      const root = await armRoot(h);
      expect(h.published).toHaveLength(1);
      const values = root.settings.values;
      values["magicKeywords.workflow"] = false;
      await vi.advanceTimersByTimeAsync(2_000);
      const section = h.latest().magicKeywords;
      expect(section.status).toBe("available");
      if (section.status !== "available") return;
      expect(section.items.map((row) => row.enabled)).toEqual(
        MAGIC_KEYWORDS.map((k) => k.id !== "workflow"),
      );
    } finally {
      vi.useRealTimers();
    }
  });
});


describe("generated capabilities extension: MCP overrides (#1431)", () => {
  function overrideArgs(input: {
    processKey: string;
    sessionId: string | null;
    mcpServers: Record<string, boolean>;
    id?: string;
    expiresAt?: number;
  }): string {
    return (
      CAPABILITIES_OVERRIDE_ARG_PREFIX +
      JSON.stringify({
        id: input.id ?? "ovr-1",
        processKey: input.processKey,
        sessionId: input.sessionId,
        mcpServers: input.mcpServers,
        expiresAt: input.expiresAt ?? Date.now() + 30_000,
      })
    );
  }

  function sendOverride(
    harness: CapabilitiesHarness,
    root: { id: string },
    mcpServers: Record<string, boolean>,
    overrides: { id?: string; expiresAt?: number; sessionId?: string } = {},
  ): Promise<void> {
    return harness.invoke(
      overrideArgs({
        processKey: harness.latest().processKey,
        sessionId: overrides.sessionId ?? root.id,
        mcpServers,
        id: overrides.id,
        expiresAt: overrides.expiresAt,
      }),
    );
  }

  /** An MCP-owned tool registered on the fake root. */
  function addMcpTool(
    root: InstanceType<CapabilitiesHarness["FakeAgentSession"]>,
    name: string,
    server: string,
  ): void {
    root.toolInfos.push({ name, description: name, source: "mcp", sourcePath: null });
    root.toolByName.set(name, { name, mcpServerName: server, mcpToolName: name });
  }

  it("masks a server's tools live and reports the readback verdict", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    addMcpTool(root, "drive.upload", "drive");
    root.enabledNames = ["alpha", "drive.upload"];
    await harness.arm();

    await sendOverride(harness, root, { drive: false });
    const calls = root.setterCalls.at(-1);
    expect(calls?.enabled).toEqual(["alpha"]);
    const snapshot = harness.latest();
    expect(snapshot.overrideMutation).toMatchObject({ id: "ovr-1", mcpServers: { drive: false }, status: "applied" });
  });

  it("bakes the spawn-time mask into the first usable roster", async () => {
    const harness = executableExtension(fullSeam(), ["drive"]);
    const root = new harness.FakeAgentSession("root-a");
    addMcpTool(root, "drive.upload", "drive");
    root.enabledNames = ["alpha", "drive.upload"];
    root.toolInfos.push({ name: "alpha", description: "a", source: "builtin", sourcePath: null });
    root.mountedNames = ["drive.upload"];
    await root.prompt();
    await harness.arm();
    // The arm path reconciles before the first publish.
    const setter = root.setterCalls.at(-1);
    expect(setter?.enabled ?? root.enabledNames).toEqual(["alpha"]);
  });

  it("treats an unknown server name as a no-op until discovery adds it", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    await sendOverride(harness, root, { ghost: false });
    expect(root.setterCalls).toHaveLength(0);
    expect(harness.latest().overrideMutation).toMatchObject({ status: "applied" });
  });

  it("keeps a #379-disabled tool disabled across mask/unmask (ownership discipline)", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    addMcpTool(root, "drive.upload", "drive");
    root.enabledNames = ["alpha", "drive.upload"];
    await harness.arm();
    // The user disables the MCP tool through #379 first.
    await sendMutation(harness, root, "drive.upload", false);
    expect(root.enabledNames).toEqual(["alpha"]);
    // The session mask removes the server's remaining tools.
    await sendOverride(harness, root, { drive: false });
    expect(root.enabledNames).toEqual(["alpha"]);
    // Unmasking restores exactly the mask-owned set — not the #379-disabled tool.
    await sendOverride(harness, root, {});
    expect(root.enabledNames).toEqual(["alpha"]);
    expect(root.enabledNames).not.toContain("drive.upload");
  });

  it("restores mask-owned tools when the override clears", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    addMcpTool(root, "drive.upload", "drive");
    root.enabledNames = ["alpha", "drive.upload"];
    await harness.arm();
    await sendOverride(harness, root, { drive: false });
    expect(root.enabledNames).toEqual(["alpha"]);
    await sendOverride(harness, root, {});
    expect(root.enabledNames).toEqual(["alpha", "drive.upload"]);
  });

  it("refuses a second concurrent override as busy", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    addMcpTool(root, "drive.upload", "drive");
    root.enabledNames = ["alpha", "drive.upload"];
    await harness.arm();
    // A real mask holds the barrier across the setter gate.
    let release!: () => void;
    root.setterGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = sendOverride(harness, root, { drive: false });
    await settleMicrotasks();
    await sendOverride(harness, root, { drive: false }, { id: "ovr-2" });
    release();
    await first;
    await settleMicrotasks();
    const statuses = harness.published
      .map((s) => s.overrideMutation?.status)
      .filter((s) => s !== undefined && s !== null);
    expect(statuses).toContain("busy");
  });

  it("refuses an override whose identity no longer matches as stale", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    await harness.invoke(
      overrideArgs({
        processKey: "not-this-process",
        sessionId: root.id,
        mcpServers: {},
      }),
    );
    await settleMicrotasks();
    expect(harness.latest().overrideMutation).toMatchObject({ status: "stale" });
  });

  it("an override through the wrapped prompt runs without queueing behind the mutation barrier", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    let release!: () => void;
    root.setterGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = sendMutation(harness, root, "beta", true);
    await settleMicrotasks();
    const before = root.promptCalls;
    // A counted root prompt queues behind the barrier and only invokes the
    // original prompt after release(); a capability command runs at once.
    root.prompt(
      "/" + CAPABILITIES_COMMAND + " " +
        CAPABILITIES_OVERRIDE_ARG_PREFIX +
        JSON.stringify({
          id: "ovr-p",
          processKey: harness.latest().processKey,
          sessionId: root.id,
          mcpServers: {},
          expiresAt: Date.now() + 30_000,
        }),
    );
    expect(root.promptCalls).toBe(before + 1);
    release();
    await first;
    await settleMicrotasks();
  });
});

describe("MCP resource sampling in capabilities-extension (#1720)", () => {
  it("samples cached resources, ignores templates, and sorts by (server, uri)", async () => {
    const catalogs = new Map<string, { resources: unknown[]; templates?: unknown[] }>([
      [
        "zeta",
        {
          resources: [
            { uri: "zeta://b", name: "Beta", description: "line1\nline2" },
            { uri: "zeta://a", title: "Alpha Title", name: "alpha", description: "first" },
          ],
          templates: [{ uriTemplate: "zeta://tpl/{id}", name: "Template" }],
        },
      ],
      [
        "alpha",
        {
          resources: [{ uri: "alpha://only", description: "no name or title" }],
        },
      ],
    ]);
    const harness = executableExtension(
      fullSeam(keywordSettings(), {
        getConnectedServers: () => ["zeta", "alpha"],
        getServerResources: (s) => catalogs.get(s),
      }),
    );
    await armRoot(harness);
    expect(harness.latest().mcpResources).toEqual({
      status: "available",
      items: [
        { server: "alpha", uri: "alpha://only", label: "alpha://only", description: "no name or title" },
        { server: "zeta", uri: "zeta://a", label: "Alpha Title", description: "first" },
        { server: "zeta", uri: "zeta://b", label: "Beta", description: "line1 line2" },
      ],
    });
  });

  it("triggers a one-shot non-blocking ensureServerResources and publishes when resources arrive", async () => {
    const catalogs = new Map<string, { resources: unknown[] }>();
    const warmCalls: string[] = [];
    let releaseWarm!: () => void;
    const warmGate = new Promise<void>((resolve) => {
      releaseWarm = resolve;
    });
    const harness = executableExtension(
      fullSeam(keywordSettings(), {
        getConnectedServers: () => ["notes"],
        getServerResources: (s) => catalogs.get(s),
        ensureServerResources: async (s) => {
          warmCalls.push(s);
          await warmGate;
          catalogs.set(s, {
            resources: [{ uri: "notes://today", title: "Today", description: "Daily notes" }],
          });
        },
      }),
    );
    await armRoot(harness);
    expect(harness.latest().mcpResources).toEqual({ status: "available", items: [] });
    expect(warmCalls).toEqual(["notes"]);

    // A second arm before warm completes does not re-trigger ensureServerResources.
    await harness.arm();
    expect(warmCalls).toEqual(["notes"]);

    const revBefore = harness.latest().revision;
    releaseWarm();
    await settleMicrotasks();
    expect(harness.latest().revision).toBeGreaterThan(revBefore);
    expect(harness.latest().mcpResources).toEqual({
      status: "available",
      items: [{ server: "notes", uri: "notes://today", label: "Today", description: "Daily notes" }],
    });
  });

  it("degrades cleanly to unavailable/missing-api when MCPManager module is absent", async () => {
    const harness = executableExtension(fullSeam(keywordSettings(), null));
    await armRoot(harness);
    expect(harness.latest().mcpResources).toEqual({ status: "unavailable", reason: "missing-api" });
  });
});

describe("host-tool head-fold reconciliation", () => {
  it("calls forceHeadFold once before resolving when a mid-session add is held off the wire", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify"];
    root.agent = { wireTools: { tools: [{ name: "omp-ui_notify" }] } };
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify", "omp-ui_canvas_view"];
      root.headChangeHeld = true;
      return { ok: true };
    };

    const result = await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_canvas_view" },
    ]);

    expect(result).toEqual({ ok: true });
    expect(root.forceHeadFoldCalls).toBe(1);
    expect(root.headChangeHeld).toBe(false);
  });

  it("does not fold on warm session resume when active host tools are already declared on the wire", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify", "omp-ui_render_ui"];
    root.agent = {
      wireTools: { tools: [{ name: "omp-ui_notify" }, { name: "omp-ui_render_ui" }] },
    };
    root.headChangeHeld = true;

    await root.refreshRpcHostTools([{ name: "omp-ui_notify" }, { name: "omp-ui_render_ui" }]);

    expect(root.forceHeadFoldCalls).toBe(0);
    expect(root.headChangeHeld).toBe(true);
  });

  it("does not fold on revoke or downgrade when remaining active host tools are already on the wire", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify", "omp-ui_canvas_view"];
    root.agent = {
      wireTools: { tools: [{ name: "omp-ui_notify" }, { name: "omp-ui_canvas_view" }] },
    };
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify"];
      root.headChangeHeld = true;
    };

    await root.refreshRpcHostTools([{ name: "omp-ui_notify" }]);

    expect(root.forceHeadFoldCalls).toBe(0);
  });

  it("does not fold for hidden, bash-mounted (inactive), or already-carried tools", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify", "omp-ui_hidden_tool", "omp-ui_carried"];
    root.agent = {
      wireTools: {
        tools: [
          { name: "omp-ui_notify" },
          { name: "internal_alias", customWireName: "omp-ui_carried" },
        ],
      },
    };
    root.headChangeHeld = true;

    await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_hidden_tool", hidden: true },
      { name: "omp-ui_bash_mounted" }, // absent from activeNames
      { name: "omp-ui_carried" }, // declared via customWireName
    ]);

    expect(root.forceHeadFoldCalls).toBe(0);
  });

  it("defers fold while streaming and flushes at agent_end, or cancels if revoked before idle", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify"];
    root.agent = { wireTools: { tools: [{ name: "omp-ui_notify" }] } };
    root.isStreaming = true;
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify", "omp-ui_canvas_view"];
      root.headChangeHeld = true;
    };

    await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_canvas_view" },
    ]);
    expect(root.forceHeadFoldCalls).toBe(0);

    // Still streaming at agent_end -> remains deferred.
    await harness.emit("agent_end");
    expect(root.forceHeadFoldCalls).toBe(0);

    // Idle at agent_end -> flushes once.
    root.isStreaming = false;
    await harness.emit("agent_end");
    expect(root.forceHeadFoldCalls).toBe(1);

    // Deferred fold is cancelled if a revoke removes the tool before idle.
    root.isStreaming = true;
    root.agent = { wireTools: { tools: [{ name: "omp-ui_notify" }] } };
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify", "omp-ui_canvas_edit"];
      root.headChangeHeld = true;
    };
    await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_canvas_edit" },
    ]);
    expect(root.forceHeadFoldCalls).toBe(1);

    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify"];
      root.headChangeHeld = true;
    };
    await root.refreshRpcHostTools([{ name: "omp-ui_notify" }]);

    root.isStreaming = false;
    await harness.emit("agent_end");
    expect(root.forceHeadFoldCalls).toBe(1);
  });

  it("flushes a deferred fold before the next root prompt runs if agent_end fired while still busy", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify"];
    root.agent = { wireTools: { tools: [{ name: "omp-ui_notify" }] } };
    root.isStreaming = true;
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify", "omp-ui_canvas_view"];
      root.headChangeHeld = true;
    };

    await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_canvas_view" },
    ]);
    // agent_end fires while isStreaming is still true -> stays deferred.
    await harness.emit("agent_end");
    expect(root.forceHeadFoldCalls).toBe(0);

    // Session becomes idle before the next turn starts; verify forceHeadFold runs
    // BEFORE original prompt executes so the next request sees the new tools.
    root.isStreaming = false;
    let foldsAtPromptStart = -1;
    let wireNamesAtPromptStart: string[] = [];
    const order: string[] = [];
    const origFold = root.forceHeadFold!;
    root.forceHeadFold = async (): Promise<void> => {
      order.push("fold");
      await origFold();
    };
    // Observe order once at the start of FakeAgentSession.prompt() via promptError.
    root.promptValue = Promise.resolve("next-turn-ok");
    Object.defineProperty(root, "promptError", {
      configurable: true,
      get: () => {
        order.push("prompt");
        foldsAtPromptStart = root.forceHeadFoldCalls;
        wireNamesAtPromptStart = (root.agent?.wireTools?.tools ?? []).map((t) => t.name);
        return null;
      },
    });

    const result = await root.prompt("use canvas now");
    expect(result).toBe("next-turn-ok");
    expect(order).toEqual(["fold", "prompt"]);
    expect(foldsAtPromptStart).toBe(1);
    expect(wireNamesAtPromptStart).toContain("omp-ui_canvas_view");
    expect(root.forceHeadFoldCalls).toBe(1);
  });

  it("wraps refreshRpcHostTools once across repeated factory invocations (subagent guard)", async () => {
    const harness = executableExtension();
    harness.reinvokeFactory();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_notify"];
    root.agent = { wireTools: { tools: [{ name: "omp-ui_notify" }] } };
    root.refreshImpl = () => {
      root.activeNames = ["omp-ui_notify", "omp-ui_canvas_view"];
      root.headChangeHeld = true;
    };

    await root.refreshRpcHostTools([
      { name: "omp-ui_notify" },
      { name: "omp-ui_canvas_view" },
    ]);

    expect(root.forceHeadFoldCalls).toBe(1);
  });

  it("is a clean no-op on legacy omp (< 19.7) and propagates refresh or fold errors", async () => {
    const harness = executableExtension();
    const root = await armRoot(harness);
    root.activeNames = ["omp-ui_canvas_view"];
    root.headChangeHeld = true;
    root.agent = undefined;
    root.forceHeadFold = undefined;

    await expect(
      root.refreshRpcHostTools([{ name: "omp-ui_canvas_view" }]),
    ).resolves.toBeUndefined();

    // Rejection from originalRefresh skips forceHeadFold and rethrows.
    const root2 = new harness.FakeAgentSession("root-err");
    root2.activeNames = ["omp-ui_canvas_view"];
    root2.agent = { wireTools: { tools: [] } };
    root2.headChangeHeld = true;
    root2.refreshImpl = () => Promise.reject(new Error("invalid host tool"));

    await expect(
      root2.refreshRpcHostTools([{ name: "omp-ui_canvas_view" }]),
    ).rejects.toThrow("invalid host tool");
    expect(root2.forceHeadFoldCalls).toBe(0);

    // Rejection from forceHeadFold propagates to the caller.
    root2.refreshImpl = () => Promise.resolve();
    root2.forceHeadFoldError = new Error("fold failed");
    await expect(
      root2.refreshRpcHostTools([{ name: "omp-ui_canvas_view" }]),
    ).rejects.toThrow("fold failed");
    expect(root2.forceHeadFoldCalls).toBe(1);
  });
});
