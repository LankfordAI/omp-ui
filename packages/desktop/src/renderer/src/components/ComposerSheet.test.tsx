// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BranchList, ServiceTier } from "@omp-ui/core/types";
import { backendState, rpcTabState } from "../test/fixtures";
import type { CapabilitySnapshot } from "@omp-ui/core/capabilities";
import { emptySessionRuntime } from "../lib/rpc-types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const peerMocks = vi.hoisted(() => ({ available: false }));

// The live row gates on this client opening a call peer (issue #968); jsdom
// has no WebRTC, so the live-gate tests opt in.
vi.mock("../lib/live-peer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/live-peer")>()),
  canOpenLivePeer: () => peerMocks.available,
}));

const OFF_REPO: BranchList = {
  repoRoot: null,
  current: null,
  branches: [],
  defaultBranch: null,
  upstreamRef: null,
  upstreamRemote: null,
  hasUpstream: false,
  ahead: 0,
  behind: 0,
  mergeInProgress: false,
  upstreamFetchedAt: null,
  upstreamRefreshError: null,
  // OFF_REPO: not a git repo, so there is no remote at all.
  defaultRemote: null,
};

const backendMock = {
  listBranches: vi.fn(async (): Promise<BranchList> => OFF_REPO),
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: null })),
  setSessionModel: vi.fn(async () => {}),
  rpcSend: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });
// Dynamic import is required because store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../store");
const { ComposerSheet } = await import("./ComposerSheet");
const realSetThinkingLevel = useStore.getState().setThinkingLevel;

const TAB = "tab-sheet";
const state = backendState({
  projects: [{ project: { path: "/p", name: "P", addedAt: "t", lastModel: null, lastThinkingLevel: null, lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null, browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null }, sessions: [{
    tabId: TAB, sessionId: "s", lineageDir: "lineage", projectCwd: "/p", launchedAt: "t", mode: "rpc-ui",
    worktree: null, planImplementationSource: null, experiment: null, fleet: null, agentMode: "build", compactionMethod: null, approvalMode: null, serviceTier: null, model: null, thinkingLevel: null, advisor: false, advisorModel: null, subagentModels: null, proposedPlans: [], autoTitled: false, snoozed: false, snoozedUntilMs: null, reminderAtMs: null, pinnedAtMs: null, settledAtMs: null, heldPrompt: null, scheduledPrompt: null, routine: null, pullRequests: [], autoSettleOnMerge: null, capabilityOverrides: null, private: false, chat: false, askSource: null, cachedTitle: "Sheet", cachedModified: "t", title: "Sheet", status: "complete", live: "live", pendingPlan: null, planSettle: null, streamStalled: false,
  }] }],
});

const setThinkingLevel = vi.fn(async () => {});
const setFastMode = vi.fn(async () => {});
const setServiceTier = vi.fn(async () => {});
const sendPrompt = vi.fn(async () => true);
const abortAgent = vi.fn(async () => {});
let onSubmitRoute: (route: string) => void;
let onClose: () => void;
let root: Root | null = null;

function seed(status: "ready" | "running"): void {
  useStore.setState({
    advisorDefaults: {},
    state,
    branches: { "/p": OFF_REPO },
    rpc: { [TAB]: rpcTabState({
      status,
      model: {
        id: "model-x",
        name: "Model X",
        provider: "test",
        input: ["text"],
        contextWindow: 1000,
        thinking: { efforts: ["low", "medium", "high"] },
      },
      session: { ...emptySessionRuntime(), thinkingLevel: "medium", queuedMessageCount: 2 },
      hasRenamed: true,
    }) },
    compactSurface: "composer-options",
    sendPrompt,
    setFastMode,
    setServiceTier,
    abortAgent,
    setThinkingLevel,
  });
}

function seedTier(
  serviceTier: ServiceTier | null,
  enabled = true,
  active = true,
): void {
  seed("ready");
  useStore.setState((s) => ({
    state: {
      ...s.state!,
      projects: s.state!.projects.map((group) => ({
        ...group,
        sessions: group.sessions.map((record) =>
          record.tabId === TAB ? { ...record, serviceTier } : record,
        ),
      })),
    },
    rpc: {
      [TAB]: {
        ...s.rpc[TAB]!,
        model: { ...s.rpc[TAB]!.model!, serviceTiers: ["priority", "ultrafast"] },
        session: { ...s.rpc[TAB]!.session, fastModeEnabled: enabled, fastModeActive: active },
      },
    },
  }));
}

/** Live-capable seed: omp 18.5.1 advertises the native live verbs (issue #778). */
function seedLiveCapable(): void {
  seed("ready");
  useStore.setState((s) => ({
    rpc: {
      [TAB]: {
        ...s.rpc[TAB]!,
        capabilities: { ompVersion: "18.14.0" } as unknown as CapabilitySnapshot,
      },
    },
  }));
}

function render(open = true): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <ComposerSheet
        open={open}
        onClose={onClose}
        tabId={TAB}
        projectCwd="/p"
        unavailable={false}
        canSend={true}
        onSubmit={(route) => onSubmitRoute(route)}
        onSketch={() => {}}
        stash="stash"
        onStash={() => {}}
      />,
    ),
  );
}

const buttonByText = (text: string): HTMLButtonElement => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === text,
  );
  expect(found).toBeDefined();
  return found!;
};

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  vi.clearAllMocks();
  onSubmitRoute = vi.fn();
  onClose = vi.fn();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  peerMocks.available = false;
});

describe("ComposerSheet", () => {
  const voiceActions = { startLiveVoice: useStore.getState().startLiveVoice };
  afterEach(() => useStore.setState(voiceActions));

  it("keeps live voice available by default and starts it from the sheet", async () => {
    peerMocks.available = true;
    seed("ready");
    const start = vi.fn(async () => {});
    useStore.setState((current) => ({
      exited: {}, liveVoice: {}, liveReplay: null,
      startLiveVoice: start,
      rpc: {
        [TAB]: {
          ...current.rpc[TAB]!,
          capabilities: {
            version: 1 as const, processKey: "voice-process", sessionId: null,
            revision: 1, updatedAt: 0, ompVersion: "18.14.0", skillCommandsEnabled: null,
            skills: { status: "unavailable" as const, reason: "missing-api" as const },
            tools: { status: "unavailable" as const, reason: "missing-api" as const },
            magicKeywords: { status: "unavailable" as const, reason: "missing-api" as const },
            mcpResources: { status: "unavailable" as const, reason: "missing-api" as const },
            toolControl: "unsupported" as const, toolMutation: null, overrideMutation: null,
          },
        },
      },
    }));
    render();
    const startButton = document.querySelector<HTMLButtonElement>(
      '[role="dialog"] button[aria-label="Start live voice"]',
    )!;
    expect(startButton).not.toBeNull();
    expect(startButton.disabled).toBe(false);
    await act(async () => startButton.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(TAB);
  });

  it("stays unmounted while closed", () => {
    seed("ready");
    render(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens with the selected model, thinking level, and parked queue count", () => {
    seed("ready");
    render(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('button[title="model-x"]')).not.toBeNull();
    const thinking = dialog.querySelector('[role="group"][aria-label="Thinking"]')!;
    expect([...thinking.querySelectorAll('button[aria-pressed="true"]')].map((button) => button.textContent))
      .toEqual(["medium"]);
    expect(dialog.textContent).toContain("parked: 2");
  });

  it("selects automatic thinking and commits a manual level with the sheet slider keyboard controls", async () => {
    seed("ready");
    useStore.setState({ setThinkingLevel: realSetThinkingLevel });
    render(true);
    // The sheet claims initial focus from a requestAnimationFrame once it is
    // mounted (ui/overlays.tsx useOverlay), so that handoff is still queued
    // when the render settles. Drain the frame — the real signal, never a
    // guessed sleep — or it lands later and steals focus mid-assertion from
    // this test's own focus tracking (the CapabilitiesViewer.test.tsx pattern).
    await act(async () => new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame())));
    const dialog = document.querySelector('[role="dialog"]')!;
    const auto = dialog.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Auto"]')!;
    const thinking = dialog.querySelector('[role="group"][aria-label="Thinking"]')!;
    const ticks = [...thinking.querySelectorAll<HTMLButtonElement>("button")];

    async function change(action: () => void): Promise<void> {
      await act(async () => {
        action();
        const [tabId, command] = backendMock.rpcSend.mock.calls.at(-1)! as [string, Record<string, unknown>];
        useStore.getState().handleRpcFrame(tabId, {
          type: "response", id: command.id, command: command.type, success: true, data: {},
        });
      });
    }

    expect(auto.getAttribute("aria-checked")).toBe("false");
    await change(() => auto.click());
    expect(useStore.getState().rpc[TAB]!.session.thinkingConfigured).toBe("auto");
    expect(useStore.getState().rpc[TAB]!.session.thinkingLevel).toBe("medium");
    expect(auto.getAttribute("aria-checked")).toBe("true");
    expect(ticks.every((tick) => tick.getAttribute("aria-pressed") === "false")).toBe(true);
    expect(backendMock.setSessionModel).toHaveBeenLastCalledWith(TAB, "test/model-x", "auto");

    await change(() => auto.click());
    expect(useStore.getState().rpc[TAB]!.session.thinkingConfigured).toBeNull();
    expect(ticks.find((tick) => tick.textContent === "medium")!.getAttribute("aria-pressed")).toBe("true");
    expect(backendMock.setSessionModel).toHaveBeenLastCalledWith(TAB, "test/model-x", "medium");

    await change(() => auto.click());
    await change(() => ticks.find((tick) => tick.textContent === "medium")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }),
    ));
    expect(useStore.getState().rpc[TAB]!.session.thinkingConfigured).toBeNull();
    expect(useStore.getState().rpc[TAB]!.session.thinkingLevel).toBe("high");
    expect(auto.getAttribute("aria-checked")).toBe("false");
    expect(ticks.find((tick) => tick.textContent === "high")!.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(ticks.find((tick) => tick.textContent === "high"));
    expect(backendMock.setSessionModel).toHaveBeenLastCalledWith(TAB, "test/model-x", "high");
  });

  it("hides the while-running section while idle", () => {
    seed("ready");
    render(true);
    expect(document.body.textContent).not.toContain("while running");
    expect(
      [...document.querySelectorAll<HTMLButtonElement>("button")].some(
        (button) => button.textContent === "Queue",
      ),
    ).toBe(false);
  });

  it("offers Queue and Interrupt-and-send while running, routing to their verbs", async () => {
    seed("running");
    render(true);
    expect(document.body.textContent).toContain("while running");
    const queue = buttonByText("Queue");
    const interrupt = buttonByText("Interrupt-and-send");
    await act(async () => queue.click());
    expect(onSubmitRoute).toHaveBeenCalledWith("follow_up");
    await act(async () => interrupt.click());
    expect(onSubmitRoute).toHaveBeenCalledWith("interrupt");
  });

  it("the sheet close control calls onClose", () => {
    seed("ready");
    render(true);
    const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close Prompt options"]')!;
    expect(close).not.toBeNull();
    act(() => close.click());
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("fast mode shows the declined wording and the switch drives set_fast_mode", async () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          session: { ...s.rpc[TAB]!.session, fastModeEnabled: true, fastModeActive: false },
        },
      },
    }));
    render(true);
    expect(document.body.textContent).toContain("On — provider declined");
    const sw = document.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="Fast mode"]`,
    )!;
    expect(sw).not.toBeNull();
    expect(sw.dataset.tip).toBe("Fast mode enabled but the provider declined it · click to retry");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    await act(async () => sw.click());
    expect(setFastMode).toHaveBeenCalledWith(TAB, false);
  });

  it("the fast mode switch on an off session sends enable", async () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { [TAB]: { ...s.rpc[TAB]!, model: { ...s.rpc[TAB]!.model!, provider: "openai" } } },
    }));
    render(true);
    const sw = document.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="Fast mode"]`,
    )!;
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).toContain("Fast mode");
    await act(async () => sw.click());
    expect(setFastMode).toHaveBeenCalledWith(TAB, true);
  });

  // A sheet must never present duplicate controls for the same fast setting.
  const fastSwitches = (): HTMLButtonElement[] =>
    [...document.body.querySelectorAll<HTMLButtonElement>('button[role="switch"][aria-label="Fast mode"]')];


  it("keeps the fast mode switch for an OpenAI model without service tiers", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: { [TAB]: { ...s.rpc[TAB]!, model: { ...s.rpc[TAB]!.model!, provider: "openai" } } },
    }));
    render(true);
    expect(fastSwitches()).toHaveLength(1);
    expect(fastSwitches()[0]!.getAttribute("aria-checked")).toBe("false");
    expect(document.body.querySelector('[role="group"][aria-label="Fast mode"]')).toBeNull();
  });

  it("keeps the fast mode switch for an OpenAI model advertising only priority", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { ...s.rpc[TAB]!.model!, provider: "openai", serviceTiers: ["priority"] },
        },
      },
    }));
    render(true);
    expect(fastSwitches()).toHaveLength(1);
    expect(fastSwitches()[0]!.getAttribute("aria-checked")).toBe("false");
    expect(document.body.querySelector('[role="group"][aria-label="Fast mode"]')).toBeNull();
  });

  it("offers off, priority and ultrafast and dispatches tier selection and off", async () => {
    seedTier(null, false, false);
    render(true);
    const group = document.body.querySelector('[role="group"][aria-label="Fast mode"]')!;
    expect(group).not.toBeNull();
    expect(fastSwitches()).toHaveLength(0);
    const choices = [...group.querySelectorAll<HTMLButtonElement>("button")];
    expect(choices.map((button) => button.textContent)).toEqual([
      "Off",
      "Priority",
      "Ultrafast",
    ]);
    await act(async () => choices[2]!.click());
    expect(setServiceTier).toHaveBeenCalledWith(TAB, "ultrafast");
    await act(async () => choices[1]!.click());
    expect(setServiceTier).toHaveBeenCalledWith(TAB, "priority");
    expect(setFastMode).not.toHaveBeenCalled();
    await act(async () => choices[0]!.click());
    expect(setFastMode).toHaveBeenCalledWith(TAB, false);
  });

  it.each([
    { serviceTier: null, enabled: true, selected: "Priority" },
    { serviceTier: "priority" as const, enabled: true, selected: "Priority" },
    { serviceTier: "ultrafast" as const, enabled: true, selected: "Ultrafast" },
    { serviceTier: "ultrafast" as const, enabled: false, selected: "Off" },
  ])("selects $selected for record tier $serviceTier with enabled=$enabled", ({ serviceTier, enabled, selected }) => {
    seedTier(serviceTier, enabled, enabled);
    render(true);
    const group = document.body.querySelector('[role="group"][aria-label="Fast mode"]')!;
    const choices = [...group.querySelectorAll<HTMLButtonElement>("button")];
    expect(choices.filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent)).toEqual([selected]);
    expect(choices.filter((button) => button.getAttribute("aria-pressed") === "false")).toHaveLength(2);
  });

  it("keeps declined ultrafast selected with the declined tooltip and allows retry", async () => {
    seedTier("ultrafast", true, false);
    render(true);
    const group = document.body.querySelector('[role="group"][aria-label="Fast mode"]')!;
    const choices = [...group.querySelectorAll<HTMLButtonElement>("button")];
    const ultrafast = choices.find((button) => button.textContent === "Ultrafast")!;
    expect(ultrafast.getAttribute("aria-pressed")).toBe("true");
    expect(ultrafast.dataset.tip).toBe("Fast mode enabled but the provider declined it · click to retry");
    expect(choices.find((button) => button.textContent === "Priority")!.dataset.tip)
      .toBe("Priority serving · click to set this tier");
    await act(async () => ultrafast.click());
    expect(setServiceTier).toHaveBeenCalledWith(TAB, "ultrafast");
  });

  it("lists the queued follow-ups below the branch row when omp reports them", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          session: { ...s.rpc[TAB]!.session, queuedMessages: { steering: [], followUp: ["first", "second"] } },
        },
      },
    }));
    render(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("parked: 2");
    expect(dialog.textContent).toContain("follow-up");
    expect(dialog.textContent).toContain("first");
    expect(dialog.textContent).toContain("second");
  });
});

// Issue #968: the sheet's live row shows wherever this client can open the
// call's peer — desktop, remote web client, or a joined remote-instance
// tab — next to the model/effort controls it belongs to; a client with no
// WebRTC or microphone (a non-secure origin) never offers it.
describe("ComposerSheet live voice gate (issue #968)", () => {
  const liveSwitch = (): HTMLButtonElement | null =>
    document.body.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${"Start live voice"}"]`,
    );

  beforeEach(() => {
    peerMocks.available = true;
  });

  afterEach(() => {
    peerMocks.available = false;
  });


  it("is absent on a client that cannot open a peer", () => {
    peerMocks.available = false;
    seedLiveCapable();
    render(true);
    expect(liveSwitch()).toBeNull();
    expect(document.body.textContent).not.toContain("Start live voice");
  });
});

describe("ComposerSheet fastModeSupported states (#1838)", () => {
  it("hides the compact sheet fallback Fast mode row when fastModeSupported is false", () => {
    seed("ready");
    useStore.setState((s) => ({
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "m", name: "M", provider: "custom" },
          session: { ...s.rpc[TAB]!.session, fastModeSupported: false, fastModeEnabled: false, fastModeActive: false },
        },
      },
    }));
    render(true);
    expect(document.body.querySelector('button[role="switch"][aria-label="Fast mode"]')).toBeNull();
  });

  it("renders forced-Fast as read-only Always on and never invokes setFastMode", async () => {
    seed("ready");
    const setFastMode = vi.fn(async () => {});
    useStore.setState((s) => ({
      setFastMode,
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "m", name: "M", provider: "custom" },
          session: { ...s.rpc[TAB]!.session, fastModeSupported: false, fastModeEnabled: false, fastModeActive: true },
        },
      },
    }));
    render(true);
    expect(document.body.textContent ?? "").toContain("Always on");
    const sw = document.body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Fast mode"]')!;
    expect(sw.disabled).toBe(true);
    await act(async () => sw.click());
    expect(setFastMode).not.toHaveBeenCalled();
  });

  it("allows turning off carried-over fastModeEnabled when fastModeSupported is false", async () => {
    seed("ready");
    const setFastMode = vi.fn(async () => {});
    useStore.setState((s) => ({
      setFastMode,
      rpc: {
        [TAB]: {
          ...s.rpc[TAB]!,
          model: { id: "m", name: "M", provider: "custom" },
          session: { ...s.rpc[TAB]!.session, fastModeSupported: false, fastModeEnabled: true, fastModeActive: false },
        },
      },
    }));
    render(true);
    const sw = document.body.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Fast mode"]')!;
    expect(sw.disabled).toBe(false);
    await act(async () => sw.click());
    expect(setFastMode).toHaveBeenCalledWith(TAB, false);
  });
});
