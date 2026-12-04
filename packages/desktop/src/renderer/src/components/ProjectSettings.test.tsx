// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  McpServerEntry,
  McpServersResult,
  ProjectRecord,
  ScopedCapabilitiesResult,
  SessionSummary,
} from "@omp-ui/core/types";
import { projectKey } from "../lib/project-key";
import type { ModelInfo } from "../lib/rpc-types";
import { CHAT_SCOPE_CWD } from "./settings/catalog";
import { backendState, remoteInstance, rpcTabState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

// store.ts and backend.ts capture the preload bridge at module load, so
// install the mock before dynamically importing either.
const backendMock = {
  readOmpSettings: vi.fn(async () => ({
    agentDir: "/home/u/.omp/agent",
    entries: [],
    error: null,
  })),
  writeOmpSetting: vi.fn(async () => {}),
  getMcpServers: vi.fn(),
  setMcpServerEnabled: vi.fn(),
  getScopedCapabilities: vi.fn(),
  setScopedCapability: vi.fn(),
  getChatToolOverrides: vi.fn(),
  setChatToolOverride: vi.fn(),
  clearChatToolOverride: vi.fn(),
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: "omp/advisor" })),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setProjectBrowserClock: vi.fn(async () => {}),
  setProjectWorkspacePolicy: vi.fn(async () => {}),
  setProjectMcpServerOverride: vi.fn(async () => {}),
  setProjectWorktreeSetup: vi.fn(async () => {}),
  setProjectSwarmModels: vi.fn(async () => {}),
  setProjectKnowledgeHome: vi.fn<(projectPath: string, home: ProjectRecord["knowledgeHome"]) => Promise<void>>(async () => {}),
  vaultNames: vi.fn(async () => [] as string[]),
  detectVaults: vi.fn(async () => ({ obsidianList: [], status: {} })),
  getCouncilRoster: vi.fn(async () => ({
    members: [],
    instructions: null,
    configWarnings: [],
    global: null,
    project: null,
    effective: [],
    trial: null,
    effectiveTrial: null,
  })),
  remoteInstanceRequest: vi.fn(),
  remoteInstanceNotify: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { Settings } = await import("./Settings");

const PROJECT = "/p";

const writableRow: McpServerEntry = {
  name: "native-one",
  transport: "stdio",
  endpoint: "native-bin --flag",
  source: "native",
  scope: "project",
  sourcePath: `${PROJECT}/.omp/mcp.json`,
  effective: true,
  state: "enabled",
  writable: true,
};

/** A live session record: its tab's rpc state is the palette's catalog source. */
function liveSession(tabId: string): SessionSummary {
  return {
    tabId,
    sessionId: "s1",
    lineageDir: "omp-ui--p--s1",
    projectCwd: PROJECT,
    launchedAt: "t",
    mode: "rpc-ui",
    worktree: null,
    planImplementationSource: null, experiment: null, fleet: null,
    agentMode: "build",
    compactionMethod: null,
    approvalMode: null,
    serviceTier: null,
    model: null,
    thinkingLevel: null,
    advisor: false,
    advisorModel: null, subagentModels: null,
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
    cachedTitle: "T",
    cachedModified: "t",
    title: "T",
    status: "complete",
    live: "live",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  };
}

/** A live session in the fixture: the dialog must still pin no tab. */
const liveSessionState = backendState({
  defaultAdvisor: false,
  projects: [
    {
      project: {
        path: PROJECT,
        name: "Proj",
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
        repositoryKey: null,
        icon: null,
      },
      sessions: [liveSession("tab-1")],
    },
  ],
});

const project: ProjectRecord = {
  path: PROJECT,
  name: "Project",
  addedAt: "t",
  lastModel: "last/main",
  lastThinkingLevel: null,
  lastAdvisor: false,
  lastAdvisorModel: "last/advisor",
  defaultModel: "pin/main",
  defaultAdvisorModel: "pin/advisor:high",
  browserClock: false,
  councilRoster: null,
  knowledgeHome: null,
  repositoryKey: null,
  icon: null,
};

/** The joined instance owning the remote project in the routing test below. */
const INSTANCE = "inst-1";

/** The remote session's live catalog: `Change` opens the palette, not the editor. */
const catalogModels: ModelInfo[] = [
  { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic" },
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
];

/** A catalog read with no rows: the sections still render, per #374's rule. */
const emptyCatalog = (): ScopedCapabilitiesResult => ({
  skills: {
    status: "available" as const,
    items: [],
    roots: [],
    masterEnabled: true,
    skillCommandsEnabled: true,
    note: "bundles-not-listed" as const,
    truncated: false,
  },
  tools: { status: "available" as const, items: [] },
  agentDir: "/home/u/.omp/agent",
  projectConfigPath: null,
  ompVersion: "18.1.10",
});

/** A catalog with tool rows: the Chat panel's rows and badges need them. */
function catalogWithToolRows(
  overrides: Record<string, boolean> = {},
): ScopedCapabilitiesResult {
  const base = emptyCatalog();
  const rows = [
    { tool: "bash", key: "bash.enabled", enabled: true, layer: "default" as const },
    { tool: "web_search", key: "web_search.enabled", enabled: false, layer: "global" as const },
  ].map((row) =>
    Object.prototype.hasOwnProperty.call(overrides, row.tool)
      ? { ...row, enabled: overrides[row.tool] ?? null }
      : row,
  );
  return { ...base, tools: { status: "available", items: rows } };
}

/** Mirrors App.tsx's mounting: the dialog reads its project from the owning
 * registry — this host's, or a joined instance's (issue #416) — and passes the
 * instance id down; the dialog exists only while the store says so. */
function Gate() {
  const open = useStore((s) => s.settingsPage !== null || s.settingsTarget !== null);
  return open ? <Settings /> : null;
}

let root: Root | null = null;

async function renderDialog(): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Gate />));
  // The modal claims initial focus from a requestAnimationFrame once it is
  // mounted (ui/overlays.tsx useOverlay), so that handoff is still queued when
  // the render's promise settles. Drain the frame — the real signal, never a
  // guessed sleep — or it lands later and steals focus mid-assertion from any
  // test that tracks focus itself (issue #566).
  await act(async () => new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame())));
}

function button(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  expect(found).toBeDefined();
  return found!;
}

function tabButton(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (b) => b.textContent?.includes(label),
  );
  if (found === undefined) throw new Error(`tab not found: ${label}`);
  return found;
}

function buttons(text: string): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (candidate) => candidate.textContent?.trim() === text,
  );
}

function switchFor(label: string): HTMLButtonElement {
  const found = document.body.querySelector<HTMLButtonElement>(
    `button[role="switch"][aria-label="${label}"]`,
  );
  if (found === null) throw new Error(`switch not found: ${label}`);
  return found;
}

function buttonTitled(title: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.title === title,
  );
  expect(found).toBeDefined();
  return found!;
}

function buttonContaining(text: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent?.includes(text),
  );
  expect(found).toBeDefined();
  return found!;
}

async function type(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** This host's state with the given vault names and the project's Knowledge home. */
function withKnowledge(names: string[], knowledgeHome: ProjectRecord["knowledgeHome"]): void {
  useStore.setState({
    state: backendState({
      defaultAdvisor: false,
      projects: [{ project: { ...project, knowledgeHome }, sessions: [] }],
      vaultRegistry: {
        vaults: names.map((name) => ({ name, path: `/vaults/${name}`, homeFolder: "omp-ui/", allowWritesOutsideHome: false })),
        defaultWriteVault: names[0] ?? null,
      },
    }),
  });
}

function radio(label: string): HTMLButtonElement {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (found === undefined) throw new Error(`radio not found: ${label}`);
  return found;
}

function knowledgeSelect(): HTMLSelectElement | null {
  return document.body.querySelector<HTMLSelectElement>('select[aria-label="Knowledge home"]');
}

async function choose(select: HTMLSelectElement, value: string): Promise<void> {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.getMcpServers.mockResolvedValue({ servers: [], errors: [] });
  backendMock.setMcpServerEnabled.mockResolvedValue({ servers: [], errors: [] });
  backendMock.getScopedCapabilities.mockResolvedValue(emptyCatalog());
  backendMock.setScopedCapability.mockResolvedValue(emptyCatalog());
  backendMock.getChatToolOverrides.mockResolvedValue({
    result: catalogWithToolRows(),
    overrides: {},
  });
  backendMock.setChatToolOverride.mockResolvedValue({
    result: catalogWithToolRows(),
    overrides: { bash: false },
  });
  backendMock.clearChatToolOverride.mockResolvedValue({
    result: catalogWithToolRows(),
    overrides: {},
  });
  // A joined instance answers the same channels the local backend does.
  backendMock.remoteInstanceRequest.mockImplementation(
    async (_instanceId: string, channel: string) =>
      channel === "mcp:list"
        ? { servers: [], errors: [] }
        : channel === "capabilities:scoped"
          ? emptyCatalog()
          : channel === "vault:names"
            ? ["Remote"]
            : {},
  );
  useStore.setState({
    capabilitiesViewer: null,
    state: backendState({
      defaultAdvisor: false,
      projects: [{ project, sessions: [] }],
    }),
    rpc: {},
    advisorDefaults: { [PROJECT]: { enabled: false, model: "omp/advisor" } },
  });
  useStore.getState().openProjectSettings(PROJECT, null);
});

afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});

describe("ProjectSettings", () => {
  const navDomain = (label: string): HTMLButtonElement => {
    const found = [...document.body.querySelectorAll<HTMLButtonElement>("nav button")].find(
      (b) => b.textContent?.trim() === label,
    );
    if (!found) throw new Error(`nav domain not found: ${label}`);
    return found;
  };

  const openSection = async (domainLabel: string, subTabLabel?: string): Promise<void> => {
    await act(async () => navDomain(domainLabel).click());
    if (subTabLabel !== undefined) {
      await act(async () => tabButton(subTabLabel).click());
    }
  };

  it("renders the project scope header and opens on the MCP servers sub-tab", async () => {
    await renderDialog();

    // Header carries the project identity and scope.
    expect(document.body.textContent).toContain("Settings");
    expect(document.body.textContent).toContain("Project");
    expect(document.body.textContent).toContain(PROJECT);

    // MCP servers is the active sub-tab under Tools & Safety.
    expect(tabButton("MCP servers").getAttribute("aria-selected")).toBe("true");
    expect(backendMock.getMcpServers).toHaveBeenCalledWith(PROJECT);
    expect(document.body.textContent).toContain("No MCP servers configured for this project.");

    // Other sections are unmounted until visited.
    expect(document.body.textContent).not.toContain("pin/main");
    expect(document.body.textContent).not.toContain("what omp can load");
  });

  it("switches sections across domains and sub-tabs, one at a time", async () => {
    await renderDialog();

    // Skills: the catalog resolves at THIS project's scope on first visit.
    await act(async () => tabButton("Skills").click());
    expect(tabButton("Skills").getAttribute("aria-selected")).toBe("true");
    expect(backendMock.getScopedCapabilities).toHaveBeenCalledWith(PROJECT);
    expect(document.body.textContent).toContain("what omp can load");
    expect(document.body.textContent).not.toContain("No MCP servers configured for this project.");

    // Tools: same catalog, same scope.
    await act(async () => tabButton("Tools").click());
    expect(tabButton("Tools").getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("Tool enable settings for this project's scope");

    // Default models: under Models & Providers domain.
    await openSection("Models & Providers", "Default models");
    expect(tabButton("Default models").getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("pin/main");
    expect(document.body.textContent).toContain("pin/advisor:high");

    // Back to MCP servers under Tools & Safety.
    await openSection("Tools & Safety", "MCP servers");
    expect(tabButton("MCP servers").getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("No MCP servers configured for this project.");
    expect(document.body.textContent).not.toContain("pin/main");
  });

  it("turns the project's browser clock on from the Browser & Icon sub-tab", async () => {
    await renderDialog();
    await openSection("Sessions", "Browser & Icon");
    const clock = switchFor("Clock");
    expect(clock.getAttribute("aria-checked")).toBe("false");
    await act(async () => clock.click());
    expect(backendMock.setProjectBrowserClock).toHaveBeenCalledWith(PROJECT, true);
  });

  it("moves sub-tab selection and focus with arrow keys, Home, and End", async () => {
    await renderDialog();

    const keydown = async (tab: HTMLButtonElement, key: string): Promise<void> => {
      await act(async () => {
        tab.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };

    const mcp = tabButton("MCP servers");
    mcp.focus();
    await keydown(mcp, "ArrowRight");
    expect(tabButton("Skills").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabButton("Skills"));

    await keydown(tabButton("Skills"), "End");
    expect(tabButton("Tool approval").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabButton("Tool approval"));

    await keydown(tabButton("Tool approval"), "Home");
    expect(tabButton("MCP servers").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabButton("MCP servers"));
  });
  it("shows an unset Knowledge home with no chip checked and no Clear", async () => {
    withKnowledge(["Notes"], null);
    await renderDialog();
    await openSection("Memory & Vault");
    expect(document.body.querySelector('[role="radio"][aria-checked="true"]')).toBeNull();
    expect(document.body.textContent).toContain("Not set. The routing default applies.");
    expect(buttons("Clear")).toHaveLength(0);
  });

  it("names the sole vault on its chip and stores the kind without a vault key", async () => {
    withKnowledge(["Notes"], null);
    await renderDialog();
    await openSection("Memory & Vault");
    await act(async () => radio("Vault: Notes").click());
    expect(backendMock.setProjectKnowledgeHome).toHaveBeenCalledWith(PROJECT, { home: "vault" });
    expect(Object.keys(backendMock.setProjectKnowledgeHome.mock.calls[0]![1]!)).toEqual(["home"]);
    // One vault: no select to pick between.
    expect(knowledgeSelect()).toBeNull();
  });

  it("keeps the vault pin when switching kind", async () => {
    withKnowledge(["A", "B"], { home: "both", vault: "B" });
    await renderDialog();
    await openSection("Memory & Vault");
    expect(radio("Both").getAttribute("aria-checked")).toBe("true");
    await act(async () => radio("Repo docs").click());
    expect(backendMock.setProjectKnowledgeHome).toHaveBeenCalledWith(PROJECT, { home: "docs", vault: "B" });
  });

  it("pins a vault from the select and follows the default with no vault key", async () => {
    withKnowledge(["A", "B"], { home: "vault" });
    await renderDialog();
    await openSection("Memory & Vault");
    const select = knowledgeSelect()!;
    expect(select.disabled).toBe(false);
    expect(select.value).toBe("");
    await choose(select, "B");
    expect(backendMock.setProjectKnowledgeHome).toHaveBeenLastCalledWith(PROJECT, { home: "vault", vault: "B" });

    withKnowledge(["A", "B"], { home: "vault", vault: "B" });
    await choose(knowledgeSelect()!, "");
    const last = backendMock.setProjectKnowledgeHome.mock.calls.at(-1)!;
    expect(last).toEqual([PROJECT, { home: "vault" }]);
    expect(Object.keys(last[1]!)).toEqual(["home"]);
  });

  it("disables the vault select while the Knowledge home is unset", async () => {
    withKnowledge(["A", "B"], null);
    await renderDialog();
    await openSection("Memory & Vault");
    expect(knowledgeSelect()!.disabled).toBe(true);
  });

  it("clears the Knowledge home", async () => {
    withKnowledge(["Notes"], { home: "vault" });
    await renderDialog();
    await openSection("Memory & Vault");
    await act(async () => button("Clear").click());
    expect(backendMock.setProjectKnowledgeHome).toHaveBeenCalledWith(PROJECT, null);
  });

  it("flags a pin naming an unregistered vault and offers the select", async () => {
    withKnowledge(["Notes"], { home: "vault", vault: "Gone" });
    await renderDialog();
    await openSection("Memory & Vault");
    expect(document.body.textContent).toContain(
      "Vault Gone is no longer registered. Pick another vault; until then the agent writes nothing to a vault.",
    );
    const select = knowledgeSelect()!;
    expect(select.value).toBe("Gone");
    expect([...select.options].map((option) => option.value)).toEqual(["Gone", "", "Notes"]);
  });

  it("disables Vault and Both without a registered vault and links to Settings", async () => {
    withKnowledge([], null);
    await renderDialog();
    await openSection("Memory & Vault");
    for (const label of ["Vault", "Both"]) {
      expect(radio(label).disabled).toBe(true);
      expect(radio(label).title).toBe("Add a vault in Settings first");
    }
    expect(radio("Repo docs").disabled).toBe(false);
    await act(async () => button("Open Settings").click());
    expect(useStore.getState().settingsTarget).toMatchObject({
      scope: "global",
      domain: "memory",
      subTab: "vault",
    });
    expect(useStore.getState().settingsPage).toBe("knowledge-vault");
  });

  it("routes a joined project's Knowledge home through its instance", async () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ projects: [{ project, sessions: [] }] })],
      }),
    });
    useStore.getState().openProjectSettings(PROJECT, INSTANCE);
    await renderDialog();
    await openSection("Memory & Vault");
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(INSTANCE, "vault:names", []);
    await act(async () => radio("Vault: Remote").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setKnowledgeHome",
      [PROJECT, { home: "vault" }],
    );
    expect(backendMock.setProjectKnowledgeHome).not.toHaveBeenCalled();
    expect(backendMock.vaultNames).not.toHaveBeenCalled();
    expect(buttons("Open Settings")).toHaveLength(0);
  });

  it("sends a joined project's picked icon to its instance and shows a refusal (#1000)", async () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [remoteInstance({ projects: [{ project, sessions: [] }] })],
      }),
    });
    useStore.getState().openProjectSettings(PROJECT, INSTANCE);
    const answer = backendMock.remoteInstanceRequest.getMockImplementation()!;
    backendMock.remoteInstanceRequest.mockImplementation(async (id: string, channel: string, args: unknown[]) => {
      const req = args[1];
      if (channel === "project:setIcon" && typeof req === "object" && req !== null && "data" in req) {
        throw new Error("Error invoking remote method 'remote-instance:request': Error: that file is not an image");
      }
      return answer(id, channel, args);
    });
    await renderDialog();
    await openSection("Sessions", "Browser & Icon");
    const input = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {});
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(INSTANCE, "project:setIcon", [
      PROJECT,
      { kind: "custom", data: "iVBORw==" },
    ]);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("that file is not an image");

    // Use initials is a standing choice on the owner, not a local write.
    await act(async () => button("Use initials").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(INSTANCE, "project:setIcon", [PROJECT, { kind: "none" }]);
  });

  it("routes catalog toggles to the project scope, never across it", async () => {
    backendMock.getScopedCapabilities.mockResolvedValue({
      ...emptyCatalog(),
      tools: {
        status: "available",
        items: [{ tool: "bash", key: "bash.enabled", enabled: true, layer: "default" }],
      },
    });
    backendMock.setScopedCapability.mockImplementation(
      async (req: { scopeCwd: string | null }) => ({
        ...emptyCatalog(),
        tools: {
          status: "available",
          items: [{ tool: "bash", key: "bash.enabled", enabled: false, layer: "project" }],
        },
        projectConfigPath: `${req.scopeCwd}/.omp/config.yml`,
      }),
    );
    await renderDialog();
    await act(async () => tabButton("Tools").click());

    await act(async () => {
      switchFor("Disable bash").click();
    });
    // scopeCwd is the project path: a project toggle never writes the global layer.
    expect(backendMock.setScopedCapability).toHaveBeenCalledWith({
      scopeCwd: PROJECT,
      kind: "tool",
      tool: "bash",
      enabled: false,
    });
    expect(document.body.textContent).toContain("bash.enabled");
  });

  it("updates project MCP overrides via 3-way control and opens project-scoped Capabilities viewer", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [writableRow],
      errors: [],
    } satisfies McpServersResult);
    const openCapabilitiesViewer = vi.fn();
    const closeSettings = vi.fn();
    useStore.setState({ openCapabilitiesViewer, closeSettings });
    await renderDialog();

    const group = document.body.querySelector<HTMLElement>(
      '[role="group"][aria-label="Project override for native-one"]',
    );
    expect(group).not.toBeNull();
    const disabledBtn = [...group!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Disabled",
    );
    await act(async () => {
      disabledBtn!.click();
    });
    expect(backendMock.setProjectMcpServerOverride).toHaveBeenCalledWith(
      PROJECT,
      "native-one",
      "disabled",
    );

    const editBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Edit project mcp.json…",
    );
    expect(editBtn).not.toBeUndefined();
    await act(async () => {
      editBtn!.click();
    });
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(openCapabilitiesViewer).toHaveBeenCalledWith(PROJECT, undefined, "mcp", null);
  });

  it("offers no session-scoped affordances even with a live session", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [writableRow],
      errors: [],
    } satisfies McpServersResult);
    useStore.setState({ state: liveSessionState });

    await renderDialog();

    // The dialog pins no tab: neither the reload footer (a CapabilitiesViewer
    // affordance) nor the TUI-reauth handoff exists.
    expect(document.body.textContent).not.toContain("restart session to apply");
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
        (b) => b.textContent === "authenticate",
      ),
    ).toHaveLength(0);
  });

  it("renders both pins and explains a dormant advisor pin", async () => {
    await renderDialog();
    await openSection("Models & Providers", "Default models");

    expect(document.body.textContent).toContain("Default model");
    expect(document.body.textContent).toContain("pin/main");
    expect(document.body.textContent).toContain("Default advisor model");
    expect(document.body.textContent).toContain("pin/advisor:high");
    expect(document.body.textContent).toContain("The advisor starts off for new sessions");
    expect(buttons("Clear")).toHaveLength(2);
  });

  it("clears each pin through its project action", async () => {
    await renderDialog();
    await openSection("Models & Providers", "Default models");

    await act(async () => buttons("Clear")[0]!.click());
    expect(backendMock.setProjectDefaultModel).toHaveBeenCalledWith(PROJECT, null);

    await act(async () => buttons("Clear")[1]!.click());
    expect(backendMock.setProjectDefaultAdvisorModel).toHaveBeenCalledWith(PROJECT, null);
  });

  it("validates a typed main selector, then saves the valid value", async () => {
    useStore.setState({
      state: backendState({
        defaultAdvisor: false,
        projects: [{ project: { ...project, defaultModel: null }, sessions: [] }],
      }),
    });
    await renderDialog();
    await openSection("Models & Providers", "Default models");

    await act(async () => buttons("Change")[0]!.click());
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="Default model"]')!;
    await type(input, "missing-provider");
    await act(async () => button("Set").click());
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "Use provider/model-id",
    );
    expect(backendMock.setProjectDefaultModel).not.toHaveBeenCalled();

    await type(input, "provider/model-id");
    await act(async () => button("Set").click());
    expect(backendMock.setProjectDefaultModel).toHaveBeenCalledWith(
      PROJECT,
      "provider/model-id",
    );
  });

  it("treats an empty typed advisor selector as clearing the pin", async () => {
    useStore.setState({
      state: backendState({
        defaultAdvisor: false,
        projects: [{ project: { ...project, defaultAdvisorModel: null, browserClock: false, councilRoster: null }, sessions: [] }],
      }),
    });
    await renderDialog();
    await openSection("Models & Providers", "Default models");

    await act(async () => buttons("Change")[1]!.click());
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Default advisor model"]',
    )!;
    await type(input, "   ");
    await act(async () => button("Set").click());

    expect(backendMock.setProjectDefaultAdvisorModel).toHaveBeenCalledWith(PROJECT, null);
  });

  it("unmounts when the project is removed while open", async () => {
    await renderDialog();
    const dialogs = document.body.querySelectorAll<HTMLElement>('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.getAttribute("aria-labelledby")).toBe("settings-title");

    const state = useStore.getState().state!;
    await act(async () => useStore.setState({ state: { ...state, projects: [] } }));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it("routes every pin mutation on a remote project through its instance (issue #440)", async () => {
    // The project is registered on a joined instance, not this host; its live
    // session carries the catalog, and the advisor cache keys on instance+cwd.
    useStore.setState({
      state: backendState({
        remoteInstances: [
          remoteInstance({ projects: [{ project, sessions: [liveSession("remote-tab")] }] }),
        ],
      }),
      rpc: {},
      advisorDefaults: {
        [projectKey(INSTANCE, PROJECT)]: { enabled: false, model: "omp/advisor" },
      },
    });
    useStore.getState().openProjectSettings(PROJECT, INSTANCE);
    await renderDialog();
    await openSection("Models & Providers");

    // No catalog yet: Change opens the typed editor, and a typed set rides
    // the instance's project channels with the exact pin args.
    await act(async () => buttons("Change")[0]!.click());
    await type(
      document.body.querySelector<HTMLInputElement>('input[aria-label="Default model"]')!,
      "provider/model-id",
    );
    await act(async () => button("Set").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultModel",
      [PROJECT, "provider/model-id"],
    );

    await act(async () => buttons("Change")[1]!.click());
    await type(
      document.body.querySelector<HTMLInputElement>(
        'input[aria-label="Default advisor model"]',
      )!,
      "provider/advisor-id",
    );
    await act(async () => button("Set").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultAdvisorModel",
      [PROJECT, "provider/advisor-id"],
    );

    // Clear rides the same instance channels — a remote project never writes
    // the local registry.
    await act(async () => buttons("Clear")[0]!.click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultModel",
      [PROJECT, null],
    );
    await act(async () => buttons("Clear")[1]!.click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultAdvisorModel",
      [PROJECT, null],
    );

    // The remote session's catalog turns Change into a palette pick; picks
    // ride the instance's channels too.
    act(() =>
      useStore.setState({ rpc: { "remote-tab": rpcTabState({ availableModels: catalogModels }) } }),
    );
    await act(async () => buttons("Change")[0]!.click());
    await act(async () => buttonTitled("anthropic").click());
    await act(async () => buttonContaining("Claude Sonnet").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultModel",
      [PROJECT, "anthropic/claude-sonnet"],
    );

    await act(async () => buttons("Change")[1]!.click());
    await act(async () => buttonTitled("openai").click());
    await act(async () => buttonContaining("GPT-5").click());
    expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
      INSTANCE,
      "project:setDefaultAdvisorModel",
      [PROJECT, "openai/gpt-5"],
    );

    // The local registry is never written for a remote project.
    expect(backendMock.setProjectDefaultModel).not.toHaveBeenCalled();
    expect(backendMock.setProjectDefaultAdvisorModel).not.toHaveBeenCalled();
  });

  it("hides the Council tab with the council flag off (issue #1049)", async () => {
    const state = useStore.getState().state!;
    expect(state.councilEnabled).toBe(false);
    await renderDialog();
    const navButtons = [...document.body.querySelectorAll<HTMLButtonElement>("nav button")];
    expect(navButtons.some((b) => b.textContent?.includes("Capabilities"))).toBe(false);
    expect(backendMock.getCouncilRoster).not.toHaveBeenCalled();
  });

  it("shows the Council section and mounts the roster editor with the flag on", async () => {
    const state = useStore.getState().state!;
    act(() => useStore.setState({ state: { ...state, councilEnabled: true } }));
    await renderDialog();
    await openSection("Capabilities");
    expect(backendMock.getCouncilRoster).toHaveBeenCalledWith(PROJECT);
    expect(document.body.textContent).toContain("Add member");
    expect(document.body.textContent).toContain("No members — /council asks you to add some first.");
  });

  it("renders the Workspace tab with policy override and worktree setup editor, routing mutations for local and remote projects", async () => {
    await renderDialog();
    await openSection("Sessions", "Workspace");
    expect(tabButton("Workspace").getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("Default workspace");
    expect(document.body.textContent).toContain("Worktree setup");

    const worktreePolicyBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Worktree",
    )!;
    await act(async () => worktreePolicyBtn.click());
    expect(backendMock.setProjectWorkspacePolicy).toHaveBeenCalledWith(PROJECT, "worktree");

    const pathsInput = document.body.querySelector<HTMLTextAreaElement>("#project-worktree-copy-paths")!;
    const cmdInput = document.body.querySelector<HTMLInputElement>("#project-worktree-post-cmd")!;
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    const inSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      taSetter.call(pathsInput, ".env\n.env.local");
      pathsInput.dispatchEvent(new Event("input", { bubbles: true }));
      inSetter.call(cmdInput, "npm ci --prefer-offline");
      cmdInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Save worktree setup",
    )!;
    await act(async () => saveBtn.click());
    expect(backendMock.setProjectWorktreeSetup).toHaveBeenCalledWith(PROJECT, {
      copyPaths: [".env", ".env.local"],
      copyMode: "copy",
      postCreateCommand: "npm ci --prefer-offline",
    });
  });

  it("hides the Swarm tab with swarmEnabled off", async () => {
    const state = useStore.getState().state!;
    expect(state.swarmEnabled).toBe(false);
    await renderDialog();
    const navButtons = [...document.body.querySelectorAll<HTMLButtonElement>("nav button")];
    expect(navButtons.some((b) => b.textContent?.includes("Capabilities"))).toBe(false);
  });

  it("shows the Swarm section when swarmEnabled is on and commits role models via setProjectSwarmModels", async () => {
    const state = useStore.getState().state!;
    act(() => useStore.setState({ state: { ...state, swarmEnabled: true } }));
    await renderDialog();
    await openSection("Capabilities");
    expect(document.body.textContent).toContain("Default models by agent type");

    const workerInput = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Worker model"]',
    )!;
    const inSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      inSetter.call(workerInput, "openai/gpt-5:high");
      workerInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      workerInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {});

    expect(backendMock.setProjectSwarmModels).toHaveBeenCalledWith(PROJECT, {
      coordinator: null,
      worker: "openai/gpt-5:high",
      verifier: null,
    });
  });

  describe("Chat scope (issue #1579)", () => {
    /** Open the dialog on the synthetic Chat target instead of a project. */
    async function openChatScope(): Promise<void> {
      await act(async () => {
        useStore.getState().setSettingsProject(CHAT_SCOPE_CWD, null);
      });
      await act(async () => {});
    }

    it("lists a Chat option and shows only the Tools panel when picked", async () => {
      await renderDialog();
      const picker = document.body.querySelector<HTMLSelectElement>('select[aria-label="Project"]')!;
      const chatOption = [...picker.options].find((o) => o.value === `local:${CHAT_SCOPE_CWD}`);
      expect(chatOption).toBeDefined();
      expect(chatOption!.textContent).toBe("Chat");
      backendMock.getMcpServers.mockClear();
      await choose(picker, `local:${CHAT_SCOPE_CWD}`);
      await act(async () => {});

      // Only the safety domain's tools panel survives: the Tools section mounts
      // (its single sub-tab means no tab strip renders), and no MCP/skills
      // panel or catalog read happens.
      expect(document.querySelector('[data-setting-id="project-tools"]')).not.toBeNull();
      expect(document.querySelector('[data-setting-id="project-mcp"]')).toBeNull();
      expect(document.querySelector('[data-setting-id="project-skills"]')).toBeNull();
      expect(backendMock.getMcpServers).not.toHaveBeenCalled();
      // The chat panel reads through the chat channel, never the project catalog.
      expect(backendMock.getChatToolOverrides).toHaveBeenCalled();
      expect(backendMock.getScopedCapabilities).not.toHaveBeenCalled();
    });

    it("toggles through setChatToolOverride and resets through clearChatToolOverride", async () => {
      await renderDialog();
      await openChatScope();

      const section = document.querySelector<HTMLElement>('[data-setting-id="project-tools"]')!;
      // No override yet: bash follows the global (on), no Chat badge.
      expect(section.textContent).not.toContain("Reset to global");
      const bashSwitch = switchFor("Disable bash");
      await act(async () => {
        bashSwitch.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await act(async () => {});
      expect(backendMock.setChatToolOverride).toHaveBeenCalledWith({ tool: "bash", enabled: false });

      // The refreshed answer carries the override: badge + reset appear.
      expect(section.textContent).toContain("Reset to global");
      const reset = [...section.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "Reset to global",
      )!;
      await act(async () => {
        reset.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await act(async () => {});
      expect(backendMock.clearChatToolOverride).toHaveBeenCalledWith({ tool: "bash" });
    });

    it("keeps the dialog open when only the chat sentinel resolves (no real projects)", async () => {
      useStore.setState({
        state: backendState({ defaultAdvisor: false, projects: [] }),
      });
      useStore.getState().openProjectSettings(CHAT_SCOPE_CWD, null);
      await renderDialog();
      expect(document.querySelector('[data-setting-id="project-tools"]')).not.toBeNull();
    });
  });
});