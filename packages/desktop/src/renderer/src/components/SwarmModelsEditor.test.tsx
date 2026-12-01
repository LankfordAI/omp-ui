// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CatalogModelOption,
  ModelCatalogSnapshot,
  ProjectRecord,
  SwarmRoleModels,
} from "@omp-ui/core/types";
import { backendState, remoteInstance, rpcTabState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

const backendMock = {
  setSwarmModels: vi.fn<(_models: SwarmRoleModels) => Promise<void>>(async () => {}),
  setProjectSwarmModels: vi.fn<(_projectPath: string, _models: SwarmRoleModels | null) => Promise<void>>(
    async () => {},
  ),
  readChatModels: vi.fn(
    async (): Promise<ModelCatalogSnapshot> => ({
      models: [],
      discovered: true,
      error: null,
    }),
  ),
  remoteInstanceRequest: vi.fn(async () => undefined),
  remoteInstanceNotify: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

// Dynamic imports: window.ompBackend must be installed before store/backend load.
const { useStore } = await import("../store");
const { SwarmModelsEditor } = await import("./SwarmModelsEditor");

const CATALOG_MODELS: CatalogModelOption[] = [
  { id: "claude-sonnet", name: "Claude Sonnet", provider: "anthropic" },
  { id: "gpt-5", name: "GPT-5", provider: "openai" },
];

function makeProject(over: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    path: "/repo",
    name: "repo",
    addedAt: "2026-12-01T10:00:00.000Z",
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
    swarmModels: null,
    ...over,
  };
}

let root: Root | null = null;
async function mount(node: React.ReactNode): Promise<void> {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  await act(async () => {});
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

const inputByLabel = (label: string): HTMLInputElement =>
  document.body.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

const buttonsWithText = (text: string): HTMLButtonElement[] =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].filter(
    (b) => b.textContent?.trim() === text,
  );

const buttonContaining = (text: string): HTMLButtonElement =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes(text),
  )!;

const buttonTitled = (title: string): HTMLButtonElement =>
  [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.title === title,
  )!;

const typeInto = async (el: HTMLInputElement, value: string): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const pressKey = async (el: HTMLElement, key: string): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await act(async () => {});
};

const blurEl = async (el: HTMLElement): Promise<void> => {
  await act(async () => {
    el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  await act(async () => {});
};

describe("SwarmModelsEditor", () => {
  describe("global scope", () => {
    it("renders Coordinator, Worker, and Verifier inputs and commits valid selectors via setSwarmModels", async () => {
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: null, worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      const worker = inputByLabel("Worker model");
      const verifier = inputByLabel("Verifier model");
      expect(coord).toBeTruthy();
      expect(worker).toBeTruthy();
      expect(verifier).toBeTruthy();
      expect(document.body.textContent).toContain("Uses session or project default");

      // Commit provider/id on Enter
      await typeInto(coord, "anthropic/claude-opus-4-6");
      await pressKey(coord, "Enter");
      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: "anthropic/claude-opus-4-6",
        worker: null,
        verifier: null,
      });

      // Commit provider/id:level on blur — preserves the just-committed coordinator value before broadcast arrives
      backendMock.setSwarmModels.mockClear();
      await typeInto(worker, "openai/gpt-5:high");
      await blurEl(worker);
      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: "anthropic/claude-opus-4-6",
        worker: "openai/gpt-5:high",
        verifier: null,
      });
    });

    it("shows an inline alert and rolls back committed state when setSwarmModels rejects", async () => {
      backendMock.setSwarmModels.mockRejectedValueOnce(new Error("settings write failed"));
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: null, worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      await typeInto(coord, "anthropic/claude-opus-4-6");
      await pressKey(coord, "Enter");

      const alert = document.body.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("settings write failed");

      // A subsequent commit on worker should not carry the failed coordinator value.
      backendMock.setSwarmModels.mockClear();
      const worker = inputByLabel("Worker model");
      await typeInto(worker, "openai/gpt-5:high");
      await pressKey(worker, "Enter");
      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: null,
        worker: "openai/gpt-5:high",
        verifier: null,
      });
    });

    it("rejects an invalid selector with an inline alert and does not call backend", async () => {
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: "anthropic/claude-sonnet", worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      await typeInto(coord, "not-a-valid-model");
      await pressKey(coord, "Enter");

      expect(backendMock.setSwarmModels).not.toHaveBeenCalled();
      const alert = document.body.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Use provider/model-id or provider/model-id:level");

      // Escape reverts draft and clears alert
      await pressKey(coord, "Escape");
      expect(coord.value).toBe("anthropic/claude-sonnet");
      expect(document.body.querySelector('[role="alert"]')).toBeNull();
    });

    it("opens ModelPalette from readChatModels on Pick… and commits selected model", async () => {
      backendMock.readChatModels.mockResolvedValueOnce({
        models: CATALOG_MODELS,
        discovered: true,
        error: null,
      });
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: null, worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      // Pick for Worker (index 1)
      await act(async () => buttonsWithText("Pick…")[1]!.click());
      await act(async () => {});
      expect(backendMock.readChatModels).toHaveBeenCalledTimes(1);

      await act(async () => buttonTitled("openai").click());
      await act(async () => buttonContaining("GPT-5").click());
      await act(async () => {});

      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: null,
        worker: "openai/gpt-5",
        verifier: null,
      });
    });

    it("clears a configured role to null when Clear is clicked", async () => {
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: {
            coordinator: "anthropic/claude-sonnet",
            worker: "openai/gpt-5",
            verifier: null,
          },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const clearButtons = buttonsWithText("Clear");
      expect(clearButtons.length).toBe(2);
      await act(async () => clearButtons[0]!.click());
      await act(async () => {});

      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: null,
        worker: "openai/gpt-5",
        verifier: null,
      });
    });

    it("falls back to live session models when local readChatModels fails", async () => {
      backendMock.readChatModels.mockResolvedValueOnce({
        models: [],
        discovered: false,
        error: "omp unavailable",
      });
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          projects: [
            {
              project: makeProject(),
              sessions: [
                {
                  tabId: "tab-live",
                  sessionId: "s1",
                  lineageDir: "d1",
                  projectCwd: "/repo",
                  launchedAt: "2026-12-01T10:00:00.000Z",
                  mode: "rpc-ui",
                  worktree: null,
                  planImplementationSource: null,
                  experiment: null,
                  fleet: null,
                  agentMode: "build",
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
                  cachedTitle: "Live",
                  cachedModified: "t",
                  title: "Live",
                  status: "complete",
                  live: "live",
                  pendingPlan: null,
                  planSettle: null,
                  streamStalled: false,
                },
              ],
            },
          ],
        }),
        rpc: { "tab-live": rpcTabState({ availableModels: CATALOG_MODELS }) },
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      await act(async () => buttonsWithText("Pick…")[0]!.click());
      await act(async () => {});

      await act(async () => buttonTitled("anthropic").click());
      await act(async () => buttonContaining("Claude Sonnet").click());
      await act(async () => {});

      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: "anthropic/claude-sonnet",
        worker: null,
        verifier: null,
      });
    });
  });

  describe("project scope", () => {
    it("shows inherited global value when project role is null and commits only the overridden role", async () => {
      const project = makeProject({ swarmModels: null });
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: {
            coordinator: "anthropic/claude-opus-4-6",
            worker: "openai/gpt-5:medium",
            verifier: null,
          },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={project} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      expect(coord.placeholder).toBe("Inherit global (anthropic/claude-opus-4-6)");
      expect(document.body.textContent).toContain("Inherits global: anthropic/claude-opus-4-6");
      expect(document.body.textContent).toContain("Inherits global: openai/gpt-5:medium");
      expect(buttonsWithText("Reset all to global").length).toBe(0);

      // Override only verifier
      const verifier = inputByLabel("Verifier model");
      await typeInto(verifier, "google/gemini-4-neon:high");
      await pressKey(verifier, "Enter");

      expect(backendMock.setProjectSwarmModels).toHaveBeenCalledWith("/repo", {
        coordinator: null,
        worker: null,
        verifier: "google/gemini-4-neon:high",
      });
    });

    it("passes null to setProjectSwarmModels when clearing the last project override", async () => {
      const project = makeProject({
        swarmModels: { coordinator: null, worker: "openai/gpt-5", verifier: null },
      });
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: "anthropic/claude-opus-4-6", worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={project} instanceId={null} />);

      const clearButtons = buttonsWithText("Clear");
      expect(clearButtons.length).toBe(1);
      await act(async () => clearButtons[0]!.click());
      await act(async () => {});

      expect(backendMock.setProjectSwarmModels).toHaveBeenCalledWith("/repo", null);
    });

    it("calls setProjectSwarmModels(path, null) when clicking Reset all to global", async () => {
      const project = makeProject({
        swarmModels: {
          coordinator: "anthropic/claude-sonnet",
          worker: "openai/gpt-5",
          verifier: null,
        },
      });
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: null, worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={project} instanceId={null} />);

      const resetBtn = buttonsWithText("Reset all to global")[0]!;
      expect(resetBtn).toBeTruthy();
      await act(async () => resetBtn.click());
      await act(async () => {});

      expect(backendMock.setProjectSwarmModels).toHaveBeenCalledWith("/repo", null);
    });

    it("shows an inline alert when setProjectSwarmModels rejects", async () => {
      backendMock.setProjectSwarmModels.mockRejectedValueOnce(new Error("disk read-only"));
      const project = makeProject({ swarmModels: null });
      useStore.setState({
        state: backendState({ swarmEnabled: true }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={project} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      await typeInto(coord, "anthropic/claude-sonnet");
      await pressKey(coord, "Enter");

      const alert = document.body.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("disk read-only");
    });

    it("reads global defaults and routes saves through the remote instance when instanceId is set", async () => {
      const project = makeProject({ swarmModels: null });
      useStore.setState({
        state: backendState({
          swarmEnabled: false,
          remoteInstances: [
            remoteInstance({
              id: "inst-1",
              swarmEnabled: true,
              swarmModels: {
                coordinator: "openai/gpt-5",
                worker: null,
                verifier: null,
              },
              projects: [{ project, sessions: [] }],
            }),
          ],
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={project} instanceId="inst-1" />);

      expect(inputByLabel("Coordinator model").placeholder).toBe("Inherit global (openai/gpt-5)");
      // No live sessions on remote -> Pick… buttons disabled
      for (const btn of buttonsWithText("Pick…")) {
        expect(btn.disabled).toBe(true);
      }

      const worker = inputByLabel("Worker model");
      await typeInto(worker, "anthropic/claude-sonnet");
      await pressKey(worker, "Enter");

      expect(backendMock.remoteInstanceRequest).toHaveBeenCalledWith(
        "inst-1",
        "project:setSwarmModels",
        ["/repo", { coordinator: null, worker: "anthropic/claude-sonnet", verifier: null }],
      );
      expect(backendMock.setProjectSwarmModels).not.toHaveBeenCalled();
    });

    it("clicking Clear after typing an uncommitted edit clears the role without first saving the typed text", async () => {
      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: "anthropic/claude-opus-4", worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      const clearBtn = buttonsWithText("Clear")[0]!;
      await typeInto(coord, "openai/gpt-5");
      await act(async () => {
        coord.dispatchEvent(new FocusEvent("blur", { bubbles: true, relatedTarget: clearBtn }));
        clearBtn.click();
      });
      await act(async () => {});

      expect(backendMock.setSwarmModels).toHaveBeenCalledTimes(1);
      expect(backendMock.setSwarmModels).toHaveBeenCalledWith({
        coordinator: null,
        worker: null,
        verifier: null,
      });
    });

    it("preserves unsaved drafts in sibling roles and queued edits when an earlier save broadcast lands", async () => {
      const save1 = Promise.withResolvers<void>();
      const save2 = Promise.withResolvers<void>();
      backendMock.setSwarmModels
        .mockImplementationOnce(() => save1.promise)
        .mockImplementationOnce(() => save2.promise);

      useStore.setState({
        state: backendState({
          swarmEnabled: true,
          swarmModels: { coordinator: null, worker: null, verifier: null },
        }),
        rpc: {},
      });

      await mount(<SwarmModelsEditor project={null} instanceId={null} />);

      const coord = inputByLabel("Coordinator model");
      const worker = inputByLabel("Worker model");
      const verifier = inputByLabel("Verifier model");

      // Start save 1 (coordinator) and save 2 (worker), plus unsaved typing in verifier.
      await typeInto(coord, "anthropic/claude-opus-4");
      await blurEl(coord);
      await typeInto(worker, "openai/gpt-5");
      await blurEl(worker);
      await typeInto(verifier, "openrouter/google/gemini");

      // Save 1 finishes and broadcasts while save 2 is still in flight.
      save1.resolve();
      await act(async () => {
        useStore.setState({
          state: backendState({
            swarmEnabled: true,
            swarmModels: { coordinator: "anthropic/claude-opus-4", worker: null, verifier: null },
          }),
        });
      });

      // Unsaved verifier typing must stay intact.
      expect(verifier.value).toBe("openrouter/google/gemini");

      // Finishing verifier before save 2 broadcasts must still include worker from lastCommittedRef.
      await typeInto(verifier, "openrouter/google/gemini-4-neon");
      await pressKey(verifier, "Enter");
      save2.resolve();
      await act(async () => {});

      expect(backendMock.setSwarmModels).toHaveBeenNthCalledWith(3, {
        coordinator: "anthropic/claude-opus-4",
        worker: "openai/gpt-5",
        verifier: "openrouter/google/gemini-4-neon",
      });
    });
  });
});
