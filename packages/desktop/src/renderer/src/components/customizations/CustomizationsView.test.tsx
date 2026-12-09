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

const mockBackend = vi.hoisted(() => ({
  customizationsStatus: vi.fn<() => Promise<CustomizationsStatus>>(),
  customizationsBrowseGithubMcp: vi.fn<() => Promise<GitHubMcpPage>>(),
  customizationsBrowseSkillsSh: vi.fn<() => Promise<SkillsShPage>>(),
  customizationsPreviewSkillsSh: vi.fn(),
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
import { backendState } from "../../test/fixtures";
import { CustomizationsView } from "./CustomizationsView";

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
});
