// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CustomizationsStatus,
  GitHubMcpPage,
  OmpPluginCatalogEntry,
  SkillsShPage,
} from "@omp-ui/core/customizations-types";
import type { SessionSummary } from "@omp-ui/core/types";
import type { SlashCommandInfo } from "../../lib/rpc-types";

const mockBackend = vi.hoisted(() => ({
  customizationsStatus: vi.fn<() => Promise<CustomizationsStatus>>(),
  customizationsBrowseGithubMcp: vi.fn<() => Promise<GitHubMcpPage>>(),
  customizationsBrowseSkillsSh: vi.fn<() => Promise<SkillsShPage>>(),
  customizationsPreviewSkillsSh: vi.fn(),
  customizationsReadSkillsShFile: vi.fn(),
  customizationsBrowseSkillshare: vi.fn(),
  customizationsDiscoverPlugins: vi.fn<() => Promise<OmpPluginCatalogEntry[]>>(),
  customizationsManageMarketplace: vi.fn(),
  customizationsInstallMcp: vi.fn(),
  customizationsRemoveMcp: vi.fn(),
  customizationsPluginAction: vi.fn(),
  customizationsInstallSkillsSh: vi.fn(),
  customizationsRemoveLocalSkill: vi.fn(),
  customizationsSkillshareAction: vi.fn(),
  setCustomizationsSources: vi.fn(),
  ptyWrite: vi.fn(),
}));

vi.mock("../../backend", () => ({
  backend: mockBackend,
  displayMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));

import { useStore } from "../../store";
import type { CustomizationsReloadPending, RpcTabState, TabInfo } from "../../store";
import { backendState, rpcTabState, tabInfo } from "../../test/fixtures";
import { CustomizationsView } from "./CustomizationsView";

const PROJECT_PATH = "/p";

const PROJECT = {
  path: PROJECT_PATH,
  name: "P",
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
};

const TAB = "tab-a";

const BUILTIN_REFRESH: SlashCommandInfo = {
  name: "refresh",
  description: "",
  source: "builtin",
};

function sessionRecord(tabId: string, mode: "rpc-ui" | "pty" = "rpc-ui"): SessionSummary {
  return {
    tabId,
    sessionId: null,
    lineageDir: "omp-ui--p--11111111-2222-3333-4444-555555555555",
    projectCwd: PROJECT_PATH,
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    launchedAt: "t",
    mode,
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
    cachedTitle: null,
    cachedModified: null,
    agentMode: "build",
    title: "New session",
    status: null,
    live: "live",
    pendingPlan: null,
    planSettle: null,
    streamStalled: false,
  };
}

function seedReload({
  reloadPending,
  records,
  tabs,
  rpc = {},
}: {
  reloadPending: CustomizationsReloadPending;
  records: SessionSummary[];
  tabs: TabInfo[];
  rpc?: Record<string, RpcTabState>;
}) {
  useStore.setState({
    state: backendState({ projects: [{ project: PROJECT, sessions: records }] }),
    tabs,
    rpc,
    customizationsScope: { kind: "user" },
    customizationsReloadPending: reloadPending,
  });
}

function reloadButton(): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === "Reload live sessions",
  );
  expect(button).toBeDefined();
  return button as HTMLButtonElement;
}

const realRunSlashCommand = useStore.getState().runSlashCommand;

const SAMPLE_STATUS: CustomizationsStatus = {
  ompAvailable: true,
  ompVersion: "19.2.0",
  sources: { githubMcp: true, skillsSh: true, skillshare: true },
  marketplaces: [],
  officialMarketplaceConnected: false,
  installedPlugins: [
    {
      id: "code-review@claude-plugins-official",
      name: "code-review",
      marketplace: "claude-plugins-official",
      scope: "user",
      enabled: true,
      version: "1.0.0",
      updateAvailable: null,
    },
  ],
  installedSkills: [
    {
      skillId: "handwritten",
      name: "Handwritten skill",
      description: "User authored",
      scope: "user",
      dirPath: "/home/user/.omp/skills/handwritten",
      origin: null,
    },
    {
      skillId: "managed-skill",
      name: "Managed skill",
      description: "From skills.sh",
      scope: "user",
      dirPath: "/home/user/.omp/skills/managed-skill",
      origin: {
        source: "skills.sh",
        repo: "vercel-labs/agent-skills",
        skillId: "managed-skill",
        commit: "abc123456789",
        installedAt: "2026-12-08T00:00:00.000Z",
      },
    },
  ],
  mcpServers: {
    servers: [
      {
        name: "context7",
        transport: "http",
        endpoint: "https://mcp.context7.com/mcp",
        source: "native",
        scope: "user",
        sourcePath: "/home/user/.omp/agent/mcp.json",
        effective: true,
        state: "enabled",
        writable: true,
      },
    ],
    errors: [],
  },
  errors: [],
};

const SAMPLE_MCP_PAGE: GitHubMcpPage = {
  servers: [
    {
      id: "io.github.upstash/context7",
      serverKey: "context7",
      title: "Context7",
      description: "Up-to-date docs for any library",
      version: "1.0.0",
      repo: "upstash/context7",
      homepage: null,
      stars: 12500,
      isOrg: true,
      license: "MIT",
      transports: [
        {
          id: "http",
          label: "Hosted HTTP",
          badge: "HTTP",
          transport: "http",
          url: "https://mcp.context7.com/mcp",
          fields: [
            {
              kind: "header",
              name: "Authorization",
              description: "API token",
              isSecret: true,
              required: false,
            },
          ],
        },
      ],
      unsupportedPackageNote: null,
    },
  ],
  nextCursor: null,
  total: 1,
};

const SAMPLE_SKILLS_PAGE: SkillsShPage = {
  feed: "all-time",
  page: 1,
  hasMore: false,
  skills: [
    {
      id: "vercel-labs/agent-skills/react-best-practices",
      source: "vercel-labs/agent-skills",
      skillId: "react-best-practices",
      name: "React Best Practices",
      installs: 4200,
      weeklyInstalls: [100, 120, 150, 200, 250, 300, 380, 420],
      isOfficial: true,
      installableViaGithub: true,
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mockBackend.customizationsStatus.mockResolvedValue(SAMPLE_STATUS);
  mockBackend.customizationsBrowseGithubMcp.mockResolvedValue(SAMPLE_MCP_PAGE);
  mockBackend.customizationsBrowseSkillsSh.mockResolvedValue(SAMPLE_SKILLS_PAGE);
  mockBackend.customizationsDiscoverPlugins.mockResolvedValue([]);
  mockBackend.customizationsBrowseSkillshare.mockResolvedValue({ query: "", items: [] });
  mockBackend.customizationsManageMarketplace.mockResolvedValue({ ok: true, output: "Added" });

  useStore.setState({
    state: backendState(),
    tabs: [],
    rpc: {},
    runSlashCommand: realRunSlashCommand,
    customizationsOpen: true,
    customizationsRoute: { kind: "discover" },
    customizationsScope: { kind: "user" },
    customizationsReloadPending: null,
  });

  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("CustomizationsView", () => {
  it("renders Discover shelves, official marketplace banner, and opens MCP detail drawer", async () => {
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    expect(container.textContent).toContain("Connect Anthropic official");
    expect(container.textContent).toContain("Context7");
    expect(container.textContent).toContain("React Best Practices");

    const card = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Context7"),
    );
    expect(card).toBeDefined();
    await act(async () => {
      card!.click();
    });

    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    expect(container.textContent).toContain("Add MCP server");
    expect(container.querySelector('input[type="password"]')).not.toBeNull();

    // Pressing Escape closes the drawer.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("renders Installed tab and marks hand-written skills as read-only", async () => {
    useStore.setState({ customizationsRoute: { kind: "installed" } });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    expect(container.textContent).toContain("Handwritten skill");
    expect(container.textContent).toContain("Managed skill");
    expect(container.textContent).toContain("Read-only");
    expect(container.textContent).toContain("Managed");
  });

  it("opens Sources drawer and toggles feed", async () => {
    mockBackend.setCustomizationsSources.mockResolvedValue(undefined);
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    const sourcesBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Sources",
    );
    expect(sourcesBtn).toBeDefined();
    await act(async () => {
      sourcesBtn!.click();
    });

    expect(container.querySelector('[aria-label="Customization sources"]')).not.toBeNull();
    expect(container.textContent).toContain("Built-in feeds");
  });

  it("surfaces an error when connecting the official marketplace fails", async () => {
    mockBackend.customizationsManageMarketplace.mockRejectedValueOnce(new Error("omp binary not found"));
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    const connectBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Connect Anthropic official"),
    );
    expect(connectBtn).toBeDefined();
    await act(async () => {
      connectBtn!.click();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("omp binary not found");
  });

  it("self-heals status and hides official banner when connect rejects with already exists", async () => {
    mockBackend.customizationsManageMarketplace.mockRejectedValueOnce(
      new Error('Marketplace "claude-plugins-official" already exists'),
    );
    mockBackend.customizationsStatus
      .mockResolvedValueOnce(SAMPLE_STATUS)
      .mockResolvedValueOnce({
        ...SAMPLE_STATUS,
        officialMarketplaceConnected: true,
        marketplaces: [
          {
            name: "claude-plugins-official",
            source: "anthropics/claude-plugins-official",
            pluginCount: 5,
          },
        ],
      });

    await act(async () => {
      root.render(<CustomizationsView />);
    });

    expect(container.textContent).toContain("Connect Anthropic official");

    const connectBtn = [...container.querySelectorAll("button")].find(
      (b) => b.textContent?.includes("Connect Anthropic official"),
    );
    expect(connectBtn).toBeDefined();
    await act(async () => {
      connectBtn!.click();
    });

    expect(mockBackend.customizationsStatus).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain("Connect Anthropic official");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows restart guidance without reload button for skill changes", async () => {
    useStore.setState({
      customizationsReloadPending: {
        kind: "skill",
        needsRestart: true,
        summary: "Installed skill React Best Practices",
      },
    });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    expect(container.textContent).toContain("Restart live sessions to apply this change.");
    expect(container.textContent).not.toContain("Reload live sessions");
  });

  it("deduplicates Spotlight MCPs from the first shelf when more than 6 servers load", async () => {
    const manyServers: GitHubMcpPage = {
      servers: Array.from({ length: 10 }, (_, idx) => ({
        id: `io.github.org${idx}/server-${idx}`,
        serverKey: `server-${idx}`,
        title: `Server ${idx}`,
        description: `Description for server ${idx}`,
        version: "1.0.0",
        repo: `https://github.com/org${idx}/server-${idx}`,
        homepage: null,
        stars: 10000 - idx * 500,
        isOrg: true,
        license: "MIT",
        owner: `org${idx}`,
        language: "TypeScript",
        transports: [
          {
            id: "http",
            label: "Hosted HTTP",
            badge: "HTTP",
            transport: "http",
            url: `https://mcp.example.com/${idx}`,
            fields: [],
          },
        ],
        unsupportedPackageNote: null,
      })),
      nextCursor: null,
      total: 10,
    };
    mockBackend.customizationsBrowseGithubMcp.mockResolvedValueOnce(manyServers);

    await act(async () => {
      root.render(<CustomizationsView />);
    });

    // Hero displays lead Server 0 and side pick Server 1 (when no plugins are loaded).
    const hero = container.querySelector('section[aria-label="Featured customizations"]');
    expect(hero).not.toBeNull();
    expect(hero!.textContent).toContain("Server 0");
    expect(hero!.textContent).toContain("Server 1");

    // GitHub MCP shelf excludes hero MCPs (0, 1, 2, 3) and starts at Server 4.
    const mcpHeading = [...container.querySelectorAll("h3")].find(
      (h) => h.textContent?.trim() === "GitHub MCP servers",
    );
    expect(mcpHeading).toBeDefined();
    const mcpSection = mcpHeading!.closest("section");
    expect(mcpSection).not.toBeNull();
    expect(mcpSection!.textContent).not.toContain("Server 0");
    expect(mcpSection!.textContent).not.toContain("Server 1");
    expect(mcpSection!.textContent).toContain("Server 4");
    expect(mcpSection!.textContent).toContain("Server 9");
  });

  it("shows Installed badges on Discover and header count badge for active scope", async () => {
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    // SAMPLE_STATUS has 1 MCP (context7) + 1 plugin + 2 skills = 4 installed in user scope.
    const header = container.querySelector("header");
    expect(header?.textContent).toContain("Installed");
    expect(header?.textContent).toContain("4");

    // Context7 is installed in SAMPLE_STATUS and should display an Installed chip on Discover.
    const hero = container.querySelector('section[aria-label="Featured customizations"]');
    expect(hero?.textContent).toContain("Context7");
    expect(hero?.textContent).toContain("Installed");
    expect(hero?.textContent).toContain("Configure");
  });

  it("wires the header close button to closeCustomizations", async () => {
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    expect(useStore.getState().customizationsOpen).toBe(true);
    const closeBtn = container.querySelector('button[aria-label="Close customizations"]');
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      (closeBtn as HTMLButtonElement).click();
    });
    expect(useStore.getState().customizationsOpen).toBe(false);
  });

  it("renders enriched skills.sh drawer with description, allowed tools, SKILL.md, links, trend delta, update state, and file inspector", async () => {
    const oldCommit = "1".repeat(40);
    const newCommit = "2".repeat(40);
    const skillSha = "3".repeat(40);
    const scriptSha = "4".repeat(40);

    mockBackend.customizationsPreviewSkillsSh.mockResolvedValue({
      repo: "vercel-labs/agent-skills",
      skillId: "react-best-practices",
      commit: newCommit,
      rootPath: "skills/react-best-practices",
      files: [
        { relPath: "SKILL.md", size: 220, isScript: false, sha: skillSha },
        { relPath: "scripts/check.sh", size: 128, isScript: true, sha: scriptSha },
      ],
      totalBytes: 348,
      hasScripts: true,
      alreadyExists: true,
      ownedByOmpUi: true,
      installedOrigin: {
        source: "skills.sh",
        repo: "vercel-labs/agent-skills",
        skillId: "react-best-practices",
        commit: oldCommit,
        installedAt: "2026-10-01T00:00:00.000Z",
      },
      frontmatter: {
        name: "React Best Practices",
        description: "Guides agents through modern React component and hook patterns.",
        license: "MIT",
        version: "2.1.0",
        author: "vercel-labs",
        compatibility: "omp",
        allowedTools: ["Bash(agent-browser:*)", "Read"],
      },
      skillMarkdown: "# React Guide\n\nPrefer pure render functions.",
      skillMarkdownTruncated: false,
      skillMarkdownError: null,
    });

    mockBackend.customizationsReadSkillsShFile.mockResolvedValue({
      relPath: "scripts/check.sh",
      size: 128,
      isBinary: false,
      truncated: false,
      text: "#!/bin/sh\necho checking react\n",
    });

    await act(async () => {
      root.render(<CustomizationsView />);
    });

    const skillRow = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("React Best Practices"),
    );
    expect(skillRow).toBeDefined();
    await act(async () => {
      skillRow!.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const text = dialog!.textContent ?? "";
    expect(text).toContain("Guides agents through modern React component and hook patterns.");
    expect(text).toContain("Allowed tools");
    expect(text).toContain("Bash(agent-browser:*)");
    expect(text).toContain("MIT");
    expect(text).toContain("v2.1.0");
    expect(text).toContain("View on GitHub");
    expect(text).toContain("View on skills.sh");
    expect(text).toContain("420 / wk");
    expect(text).toContain("+320%");
    expect(text).toContain("Update available");
    expect(text).toContain("Update skill");
    expect(text).toContain("Remove");
    expect(text).toContain("Prefer pure render functions.");

    // Click script file to inspect its verified contents inline.
    const scriptBtn = [...dialog!.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("scripts/check.sh"),
    );
    expect(scriptBtn).toBeDefined();
    await act(async () => {
      scriptBtn!.click();
    });

    expect(mockBackend.customizationsReadSkillsShFile).toHaveBeenCalledWith({
      repo: "vercel-labs/agent-skills",
      commit: newCommit,
      rootPath: "skills/react-best-practices",
      relPath: "scripts/check.sh",
      expectedSha: scriptSha,
    });
    expect(dialog!.textContent).toContain("echo checking react");
  });

  const BUILTIN_RELOAD: SlashCommandInfo = {
    name: "reload",
    description: "Reload runtime extensions and context",
    source: "builtin",
    aliases: ["refresh"],
  };
  const BUILTIN_RELOAD_PLUGINS: SlashCommandInfo = {
    name: "reload-plugins",
    description: "Reload plugins",
    source: "builtin",
  };
  const BUILTIN_MCP: SlashCommandInfo = {
    name: "mcp",
    description: "MCP commands",
    source: "builtin",
  };

  it("omp 19.7.1+ plugin reload sends /reload keep and never /reload-plugins (#1814)", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "plugin",
        needsRestart: false,
        summary: "Installed plugin code-review",
      },
      records: [sessionRecord(TAB)],
      tabs: [tabInfo({ tabId: TAB, projectCwd: PROJECT_PATH })],
      rpc: { [TAB]: rpcTabState({ commands: [BUILTIN_RELOAD] }) },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(1));
    expect(runSlashCommand.mock.calls).toEqual([[TAB, "/reload keep"]]);
    expect(useStore.getState().customizationsReloadPending).toBeNull();
  });

  it("omp 19.7.1+ MCP reload sends /mcp reload then /reload (#1814)", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "mcp",
        needsRestart: false,
        summary: "Installed MCP server context7",
      },
      records: [sessionRecord(TAB)],
      tabs: [tabInfo({ tabId: TAB, projectCwd: PROJECT_PATH })],
      rpc: { [TAB]: rpcTabState({ commands: [BUILTIN_MCP, BUILTIN_RELOAD] }) },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(2));
    expect(runSlashCommand.mock.calls).toEqual([
      [TAB, "/mcp reload"],
      [TAB, "/reload"],
    ]);
    expect(useStore.getState().customizationsReloadPending).toBeNull();
  });

  it("Legacy 19.7.0 plugin reload sends /reload-plugins then /refresh when both are builtin", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "plugin",
        needsRestart: false,
        summary: "Installed plugin code-review",
      },
      records: [sessionRecord(TAB)],
      tabs: [tabInfo({ tabId: TAB, projectCwd: PROJECT_PATH })],
      rpc: { [TAB]: rpcTabState({ commands: [BUILTIN_RELOAD_PLUGINS, BUILTIN_REFRESH] }) },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(2));
    expect(runSlashCommand.mock.calls).toEqual([
      [TAB, "/reload-plugins"],
      [TAB, "/refresh"],
    ]);
    expect(useStore.getState().customizationsReloadPending).toBeNull();
  });

  it("Legacy 19.7.0 MCP reload sends /mcp reload then /refresh", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "mcp",
        needsRestart: false,
        summary: "Installed MCP server context7",
      },
      records: [sessionRecord(TAB)],
      tabs: [tabInfo({ tabId: TAB, projectCwd: PROJECT_PATH })],
      rpc: { [TAB]: rpcTabState({ commands: [BUILTIN_MCP, BUILTIN_REFRESH] }) },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(2));
    expect(runSlashCommand.mock.calls).toEqual([
      [TAB, "/mcp reload"],
      [TAB, "/refresh"],
    ]);
    expect(useStore.getState().customizationsReloadPending).toBeNull();
  });

  it.each([
    { label: "no commands", commands: [] as SlashCommandInfo[] },
    {
      label: "extension reload",
      commands: [{ name: "reload", description: "", source: "extension" }] as SlashCommandInfo[],
    },
    {
      label: "extension refresh",
      commands: [{ name: "refresh", description: "", source: "extension" }] as SlashCommandInfo[],
    },
  ])(
    "Skips plugin reload when tab advertises neither builtin reload nor reload-plugins ($label)",
    async ({ commands }) => {
      const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
      seedReload({
        reloadPending: {
          kind: "plugin",
          needsRestart: false,
          summary: "Installed plugin code-review",
        },
        records: [sessionRecord(TAB)],
        tabs: [tabInfo({ tabId: TAB, projectCwd: PROJECT_PATH })],
        rpc: { [TAB]: rpcTabState({ commands }) },
      });
      useStore.setState({ runSlashCommand });
      await act(async () => {
        root.render(<CustomizationsView />);
      });

      await act(async () => {
        reloadButton().click();
      });
      await vi.waitFor(() =>
        expect(container.textContent).toContain("without a reload command skipped"),
      );
      expect(runSlashCommand).not.toHaveBeenCalled();
    },
  );

  it("Each tab uses its own catalog (mixed 19.7.1+ and 19.7.0 tabs)", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "plugin",
        needsRestart: false,
        summary: "Installed plugin code-review",
      },
      records: [sessionRecord("tab-a"), sessionRecord("tab-b")],
      tabs: [
        tabInfo({ tabId: "tab-a", projectCwd: PROJECT_PATH }),
        tabInfo({ tabId: "tab-b", projectCwd: PROJECT_PATH }),
      ],
      rpc: {
        "tab-a": rpcTabState({ commands: [BUILTIN_RELOAD] }),
        "tab-b": rpcTabState({ commands: [BUILTIN_RELOAD_PLUGINS, BUILTIN_REFRESH] }),
      },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(3));
    expect(runSlashCommand.mock.calls).toEqual([
      ["tab-a", "/reload keep"],
      ["tab-b", "/reload-plugins"],
      ["tab-b", "/refresh"],
    ]);
  });

  it("Busy and terminal tabs stay skipped and hint /reload keep for plugins", async () => {
    const runSlashCommand = vi.fn<(tabId: string, line: string) => Promise<void>>(async () => {});
    seedReload({
      reloadPending: {
        kind: "plugin",
        needsRestart: false,
        summary: "Installed plugin code-review",
      },
      records: [
        sessionRecord("tab-idle"),
        sessionRecord("tab-busy"),
        sessionRecord("tab-pty", "pty"),
      ],
      tabs: [
        tabInfo({ tabId: "tab-idle", projectCwd: PROJECT_PATH }),
        tabInfo({ tabId: "tab-busy", projectCwd: PROJECT_PATH }),
        tabInfo({ tabId: "tab-pty", projectCwd: PROJECT_PATH, mode: "pty" }),
      ],
      rpc: {
        "tab-idle": rpcTabState({ commands: [BUILTIN_RELOAD] }),
        "tab-busy": rpcTabState({ status: "running", commands: [BUILTIN_RELOAD] }),
      },
    });
    useStore.setState({ runSlashCommand });
    await act(async () => {
      root.render(<CustomizationsView />);
    });

    await act(async () => {
      reloadButton().click();
    });
    await vi.waitFor(() => expect(runSlashCommand.mock.calls).toHaveLength(1));
    expect(runSlashCommand.mock.calls).toEqual([["tab-idle", "/reload keep"]]);
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "Reloaded 1 idle session; 1 busy session skipped; 1 terminal session skipped (run /reload keep manually).",
      ),
    );
  });
});
