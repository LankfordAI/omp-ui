// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRecord } from "@omp-ui/core/types";
import { backendState, remoteInstance } from "../../test/fixtures";
import { CHAT_SCOPE_CWD } from "./catalog";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

(window as unknown as { ompBackend: Record<string, unknown> }).ompBackend = {
  getState: vi.fn(),
  onStateChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
};

const { useStore } = await import("../../store");
const { HostToolsOverrideSection } = await import("./HostToolsOverrideSection");

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    path: "/repo",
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
    workspacePolicy: null,
    lastFinishOutcome: null,
    worktreeSetup: null,
    swarmModels: null,
    mcpOverrides: null,
    hostToolOverrides: null,
    ...overrides,
  };
}

describe("HostToolsOverrideSection (#1740)", () => {
  const initialState = useStore.getState();
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    useStore.setState(initialState, true);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => root!.unmount());
      root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  const mount = (project: ProjectRecord, instanceId: string | null) => {
    act(() => {
      root!.render(<HostToolsOverrideSection project={project} instanceId={instanceId} />);
    });
  };

  it("renders all 4 groups with local global status and commits project overrides", async () => {
    const setProjectHostToolOverride = vi.fn().mockResolvedValue(undefined);
    useStore.setState({
      state: backendState({
        renderUiAgentAccess: true,
        renderHtmlAgentAccess: true,
        sessionToolsAgentAccess: false,
        projectToolsAgentAccess: false,
        chatHostToolOverrides: { sessionTools: true, projectTools: true },
        remoteInstances: [],
      }),
      setProjectHostToolOverride,
    });

    mount(makeProject(), null);

    const text = container!.textContent ?? "";
    expect(text).toContain("OpenUI cards");
    expect(text).toContain("HTML artifacts");
    expect(text).toContain("Session tools");
    expect(text).toContain("Project tools");
    expect(text.match(/Inherits Global \(On\)/g)?.length).toBe(2);
    expect(text.match(/Inherits Global \(Off\)/g)?.length).toBe(2);

    const offButtons = [...container!.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent === "Off",
    );
    await act(async () => {
      offButtons[0]!.click();
    });
    expect(setProjectHostToolOverride).toHaveBeenCalledWith("/repo", "renderUi", "disabled", null);
  });

  it("reads and writes Chat overrides when project is CHAT_SCOPE_CWD", async () => {
    const setChatHostToolOverride = vi.fn().mockResolvedValue(undefined);
    useStore.setState({
      state: backendState({
        renderUiAgentAccess: true,
        renderHtmlAgentAccess: true,
        sessionToolsAgentAccess: false,
        projectToolsAgentAccess: false,
        chatHostToolOverrides: { sessionTools: true, projectTools: true },
        remoteInstances: [],
      }),
      setChatHostToolOverride,
    });

    mount(makeProject({ path: CHAT_SCOPE_CWD, name: "Chat" }), null);

    const text = container!.textContent ?? "";
    expect(text.match(/Overrides Global \(Off\)/g)?.length).toBe(2);

    const offButtons = [...container!.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent === "Off",
    );
    await act(async () => {
      offButtons[2]!.click();
    });
    expect(setChatHostToolOverride).toHaveBeenCalledWith("sessionTools", "disabled");
  });

  it("renders graceful fallback for older remote peers omitting global host-tool booleans", () => {
    useStore.setState({
      state: backendState({
        remoteInstances: [
          remoteInstance({
            id: "rem-1",
            nickname: "box-a",
            url: "http://box-a:4677",
            status: "joined",
          }),
        ],
      }),
    });

    mount(makeProject(), "rem-1");
    const text = container!.textContent ?? "";
    expect(text.match(/Inherits remote host default/g)?.length).toBe(4);
  });
});
