// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServerEntry, McpServersResult, ProjectRecord } from "@omp-ui/core/types";
import { backendState } from "../../test/fixtures";

const backendMock = vi.hoisted(() => ({
  getMcpServers: vi.fn<
    (projectCwd: string | null) => Promise<McpServersResult>
  >(async () => ({ servers: [], errors: [] })),
  setGlobalMcpServerEnabled: vi.fn<
    (name: string, enabled: boolean) => Promise<void>
  >(async () => {}),
  setProjectMcpServerOverride: vi.fn<
    (projectPath: string, name: string, pref: "default" | "enabled" | "disabled") => Promise<void>
  >(async () => {}),
}));

const remoteBackendMock = vi.hoisted(() => ({
  getMcpServers: vi.fn<
    (projectCwd: string | null) => Promise<McpServersResult>
  >(async () => ({ servers: [], errors: [] })),
  setGlobalMcpServerEnabled: vi.fn<
    (name: string, enabled: boolean) => Promise<void>
  >(async () => {}),
  setProjectMcpServerOverride: vi.fn<
    (projectPath: string, name: string, pref: "default" | "enabled" | "disabled") => Promise<void>
  >(async () => {}),
}));

vi.mock("../../backend", () => ({
  backend: backendMock,
  backendFor: (instanceId: string | null | undefined) =>
    instanceId ? remoteBackendMock : backendMock,
  displayMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}));

import { useStore } from "../../store";
import { McpPreferencesSection } from "./McpPreferencesSection";

const PROJECT_PATH = "/home/user/repo";
const PROJECT: ProjectRecord = {
  path: PROJECT_PATH,
  name: "repo",
  addedAt: "2026-01-01T00:00:00.000Z",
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

function makeServer(patch: Partial<McpServerEntry> & { name: string }): McpServerEntry {
  return {
    transport: "stdio",
    endpoint: "npx -y @example/server",
    source: "native",
    scope: "user",
    sourcePath: "/home/user/.omp/mcp.json",
    state: "enabled",
    disabledBy: undefined,
    effective: true,
    shadowedBy: undefined,
    writable: true,
    ...patch,
  };
}

let container: HTMLDivElement;
let root: Root;

function optionInGroup(groupLabel: string, optionLabel: string): HTMLButtonElement {
  const group = document.body.querySelector<HTMLElement>(`[role="group"][aria-label="${groupLabel}"]`);
  if (!group) throw new Error(`Missing group "${groupLabel}"`);
  const btn = [...group.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === optionLabel,
  );
  if (!btn) throw new Error(`Missing option "${optionLabel}" in "${groupLabel}"`);
  return btn;
}

function buttonWithText(text: string): HTMLButtonElement {
  const btn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent?.trim() === text,
  );
  if (!btn) throw new Error(`Missing button "${text}"`);
  return btn;
}

async function renderSection(props: {
  scope: "global" | "project";
  project: ProjectRecord | null;
  instanceId: string | null;
}) {
  await act(async () => {
    root.render(<McpPreferencesSection {...props} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  vi.clearAllMocks();
  backendMock.getMcpServers.mockResolvedValue({ servers: [], errors: [] });
  remoteBackendMock.getMcpServers.mockResolvedValue({ servers: [], errors: [] });

  useStore.setState({
    state: backendState({ mcpDisabled: [] }),
    settingsPage: "general",
    capabilitiesViewer: null,
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("McpPreferencesSection", () => {
  it("renders global 2-way ChoiceCapsule and calls setGlobalMcpServerEnabled", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [makeServer({ name: "github" }), makeServer({ name: "linear" })],
      errors: [],
    });
    useStore.setState({ state: backendState({ mcpDisabled: ["linear"] }) });

    await renderSection({ scope: "global", project: null, instanceId: null });

    expect(optionInGroup("Global state for github", "Enabled").getAttribute("aria-pressed")).toBe("true");
    expect(optionInGroup("Global state for linear", "Disabled").getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      optionInGroup("Global state for github", "Disabled").click();
    });

    expect(backendMock.setGlobalMcpServerEnabled).toHaveBeenCalledWith("github", false);
  });

  it("renders project 3-way ChoiceCapsule with inheritance, override, and pinned indicators", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [
        makeServer({ name: "alpha" }), // global enabled, project default -> Inherits Global (Enabled)
        makeServer({ name: "beta" }), // global disabled, project enabled -> Override · Enabled
        makeServer({ name: "gamma" }), // global enabled, project disabled -> Override · Disabled
        makeServer({ name: "delta" }), // global enabled, project enabled -> Pinned
      ],
      errors: [],
    });
    useStore.setState({ state: backendState({ mcpDisabled: ["beta"] }) });
    const projectWithOverrides: ProjectRecord = {
      ...PROJECT,
      mcpOverrides: { beta: true, gamma: false, delta: true },
    };

    await renderSection({ scope: "project", project: projectWithOverrides, instanceId: null });

    expect(document.body.textContent).toContain("Inherits Global (Enabled)");
    expect(document.body.textContent).toContain("Override · Enabled");
    expect(document.body.textContent).toContain("Overrides Global (Disabled)");
    expect(document.body.textContent).toContain("Override · Disabled");
    expect(document.body.textContent).toContain("Overrides Global (Enabled)");
    expect(document.body.textContent).toContain("Pinned");

    await act(async () => {
      optionInGroup("Project override for alpha", "Disabled").click();
    });

    expect(backendMock.setProjectMcpServerOverride).toHaveBeenCalledWith(
      PROJECT_PATH,
      "alpha",
      "disabled",
    );
  });

  it.each([
    ["config", "Disabled in native (/home/user/.omp/mcp.json)."],
    ["denylist", "Disabled by user denylist in mcp.json."],
    ["disabledExtensions", "Disabled in config.yml (disabledExtensions)."],
  ] as const)("renders a source-disabled row without toggles for %s", async (disabledBy, cause) => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [makeServer({ name: "off-server", state: "disabled", disabledBy })],
      errors: [],
    });

    await renderSection({ scope: "global", project: null, instanceId: null });

    expect(Array.from(container.querySelectorAll("*"), (node) => node.textContent)).toContain(cause);
    expect(document.body.querySelectorAll('[role="group"]')).toHaveLength(0);
  });

  it("says when an enabledExtensions config layer outranks the preference", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [makeServer({ name: "rescued", keptEnabledBy: "enabledExtensions" })],
      errors: [],
    });
    useStore.setState({ state: backendState({ mcpDisabled: ["rescued"] }) });

    await renderSection({ scope: "global", project: null, instanceId: null });

    expect(document.body.textContent).toContain(
      "A config layer's enabledExtensions outranks the preference shown here.",
    );
  });

  it("routes Edit mcp.json configs… and Edit project mcp.json… including remote instanceId", async () => {
    const openCapabilitiesViewer = vi.fn();
    const closeSettings = vi.fn();
    useStore.setState({ openCapabilitiesViewer, closeSettings });

    await renderSection({ scope: "global", project: null, instanceId: null });
    await act(async () => {
      buttonWithText("Edit mcp.json configs…").click();
    });
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(openCapabilitiesViewer).toHaveBeenCalledWith(null, undefined, "mcp", null);

    openCapabilitiesViewer.mockClear();
    closeSettings.mockClear();

    await renderSection({ scope: "project", project: PROJECT, instanceId: "remote-1" });
    await act(async () => {
      buttonWithText("Edit project mcp.json…").click();
    });
    expect(closeSettings).toHaveBeenCalledTimes(1);
    expect(openCapabilitiesViewer).toHaveBeenCalledWith(PROJECT_PATH, undefined, "mcp", "remote-1");
  });

  it("renders orphan global-disabled and orphan project-override cleanup controls", async () => {
    backendMock.getMcpServers.mockResolvedValue({ servers: [], errors: [] });
    useStore.setState({ state: backendState({ mcpDisabled: ["ghost-global"] }) });

    await renderSection({ scope: "global", project: null, instanceId: null });
    expect(document.body.textContent).toContain("Other locally disabled servers");
    expect(document.body.textContent).toContain("ghost-global");
    await act(async () => {
      buttonWithText("Re-enable").click();
    });
    expect(backendMock.setGlobalMcpServerEnabled).toHaveBeenCalledWith("ghost-global", true);

    await renderSection({
      scope: "project",
      project: { ...PROJECT, mcpOverrides: { "ghost-proj": false } },
      instanceId: null,
    });
    expect(document.body.textContent).toContain("Removed from config");
    expect(document.body.textContent).toContain("ghost-proj");
    await act(async () => {
      buttonWithText("Reset to Default").click();
    });
    expect(backendMock.setProjectMcpServerOverride).toHaveBeenCalledWith(
      PROJECT_PATH,
      "ghost-proj",
      "default",
    );
  });

  it("surfaces inline error on rejection without optimistic flip", async () => {
    backendMock.getMcpServers.mockResolvedValue({
      servers: [makeServer({ name: "github" })],
      errors: [],
    });
    backendMock.setGlobalMcpServerEnabled.mockRejectedValueOnce(new Error("disk full"));

    await renderSection({ scope: "global", project: null, instanceId: null });

    await act(async () => {
      optionInGroup("Global state for github", "Disabled").click();
    });

    expect(document.body.textContent).toContain("disk full");
    expect(optionInGroup("Global state for github", "Enabled").getAttribute("aria-pressed")).toBe("true");
  });
});
