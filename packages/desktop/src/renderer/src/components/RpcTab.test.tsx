// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptySessionRuntime } from "../lib/rpc-types";
import { backendState, rpcTabState } from "../test/fixtures";
import { composerEditorHarness } from "../test/composer-editor";
import type { RenderItem } from "../lib/transcript";
import type { RpcFailure } from "../store/types";
import type { ModelCatalogSnapshot } from "@omp-ui/core/types";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.scrollIntoView = vi.fn();

// Parent-re-render probe for the memo contract (issue #867), the repo's
// #187 pattern: every TranscriptView render records the tab it was mounted for.
const transcriptRenders = vi.hoisted((): string[] => []);
vi.mock("./TranscriptView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./TranscriptView")>();
  return {
    ...actual,
    TranscriptView: function TranscriptViewProbe(
      props: Parameters<typeof actual.TranscriptView>[0],
    ) {
      transcriptRenders.push(props.tabId ?? "");
      return <actual.TranscriptView {...props} />;
    },
  };
});
// jsdom has neither layout nor ResizeObserver. The stub records callbacks so a
// test can deliver the resize a browser would.
const resizeCallbacks = new Set<ResizeObserverCallback>();
class ResizeObserverStub {
  constructor(private readonly cb: ResizeObserverCallback) {
    resizeCallbacks.add(cb);
  }
  observe() {}
  unobserve() {}
  disconnect() {
    resizeCallbacks.delete(this.cb);
  }
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;

function fireResize(): void {
  for (const cb of [...resizeCallbacks]) cb([], {} as ResizeObserver);
}

// #968: the live-voice controls ride canOpenLivePeer, false under jsdom (no
// WebRTC); tests that assert the controls opt in (same hoisted-getter
// pattern as ComposerSheet.test.tsx).
const peerMocks = vi.hoisted(() => ({ available: false }));

vi.mock("../lib/live-peer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/live-peer")>()),
  canOpenLivePeer: () => peerMocks.available,
}));
const backendMock = {
  rpcSend: vi.fn(),
  listProjectFiles: vi.fn(async () => ({ files: [], truncated: false })),
  checkProjectFiles: vi.fn(async () => []),
  resolveFileMentions: vi.fn(async () => ({ contextText: "", images: [] })),
  listBranches: vi.fn(async () => ({
    repoRoot: null, current: null, branches: [], defaultBranch: null,
    upstreamRef: null, upstreamRemote: null, hasUpstream: false,
    // Not a git repo at all: no remote to push to.
    ahead: 0, behind: 0, mergeInProgress: false, upstreamFetchedAt: null, upstreamRefreshError: null, defaultRemote: null,
  })),
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: null })),
  // PlanReview's Run-as-goal gate reads the goal.enabled config truth here.
  getScopedCapabilities: vi.fn(async () => ({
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
    agentDir: null,
    projectConfigPath: null,
    ompVersion: null,
  })),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setSessionAdvisor: vi.fn(async () => {}),
  browserPaneSubscribe: vi.fn(),
  readModelCatalog: vi.fn(
    async (): Promise<ModelCatalogSnapshot> => ({
      models: [],
      discovered: true,
      error: null,
    }),
  ),
  getSwarm: vi.fn(async () => null),
  listSwarmPosts: vi.fn(async () => ({ posts: [], hasMore: false, headSeq: 0 })),
  listSwarmActivity: vi.fn(async () => []),
  steerSwarm: vi.fn(async () => {}),
};
Object.assign(window, { ompBackend: backendMock });

// Dynamic imports are required because store.ts captures window.ompBackend at module evaluation.
const { useStore } = await import("../store");
const { RpcTab } = await import("./RpcTab");

const TAB = "tab-rpctab";
let root: Root | null = null;

// Shared ComposerEditor drivers (test/composer-editor.ts): the composer draft
// is a CodeMirror surface, not a textarea (issue #1222). Same convention
// Composer.test.tsx uses.
const { findComposer, composerInput, draftText, typeDraft } = composerEditorHarness(TAB);

const state = backendState({
  projects: [{
    project: { path: "/p", name: "P", addedAt: "t", lastModel: null, lastThinkingLevel: null, lastAdvisor: null, lastAdvisorModel: null, defaultModel: null, defaultAdvisorModel: null, browserClock: false, councilRoster: null, knowledgeHome: null, repositoryKey: null, icon: null },
    sessions: [{
      tabId: TAB, sessionId: "s", lineageDir: "lineage", projectCwd: "/p", launchedAt: "t",
      mode: "rpc-ui", worktree: null, planImplementationSource: null, experiment: null, fleet: null, agentMode: "build", compactionMethod: null, approvalMode: null, serviceTier: null, model: null, thinkingLevel: null, advisor: false, advisorModel: null, subagentModels: null, proposedPlans: [], autoTitled: false, snoozed: false, snoozedUntilMs: null, reminderAtMs: null, pinnedAtMs: null, settledAtMs: null, heldPrompt: null, scheduledPrompt: null, routine: null, pullRequests: [], autoSettleOnMerge: null, capabilityOverrides: null, private: false, chat: false, askSource: null, cachedTitle: "T",
      cachedModified: "t", title: "T", status: "complete", live: "live", pendingPlan: null, planSettle: null, streamStalled: false,
    }],
  }],
});

const MAIN_ITEMS = [
  { kind: "assistant" as const, id: "a1", text: "main transcript", thinking: "", narration: "", streaming: false },
];
const SUB_ITEMS = [
  { kind: "assistant" as const, id: "s1", text: "sub transcript", thinking: "", narration: "", streaming: false },
];

function seed(selectedSubagent: string | null): void {
  useStore.setState({
    advisorDefaults: {},
    state,
    exited: {},
    branches: {
      "/p": {
        repoRoot: null, current: null, branches: [], defaultBranch: null,
        upstreamRef: null, upstreamRemote: null, hasUpstream: false,
        ahead: 0, behind: 0, mergeInProgress: false, upstreamFetchedAt: null, upstreamRefreshError: null, defaultRemote: null,
      },
    },
    rpc: {
      [TAB]: rpcTabState({
        status: "ready",
        hasRenamed: true,
        model: { id: "model-x", name: "Model X", provider: "test", input: ["text"], contextWindow: 1000 },
        session: { ...emptySessionRuntime(), thinkingLevel: "medium" },
        items: MAIN_ITEMS,
        subagents: [{ id: "agent-1", name: "worker", agent: "task", status: "running" }],
        selectedSubagent,
        subagentItems: { "agent-1": SUB_ITEMS },
      }),
    },
    compactSurface: null,
    sendPrompt: vi.fn(async () => true),
    abortAndPrompt: vi.fn(async () => true),
    abortAgent: vi.fn(async () => {}),
  });
}

function seedExited(failure?: RpcFailure): void {
  seed(null);
  useStore.setState((current) => {
    const tab = { ...current.rpc[TAB]! };
    if (failure) tab.failure = failure;
    else delete tab.failure;
    return {
      exited: { [TAB]: -1 },
      rpc: { ...current.rpc, [TAB]: tab },
    };
  });
}

function seedPendingReview(): void {
  seed(null);
  useStore.setState((current) => ({
    rpc: {
      ...current.rpc,
      [TAB]: {
        ...current.rpc[TAB]!,
        planReview: {
          request: {
            title: "Fix the login race",
            planFilePath: "local://fix-login-race-plan.md",
            planAbsPath: "/x/fix-login-race-plan.md",
          },
          frame: { id: "p1" },
        },
        planText: "# Fix\n\nsteps",
      },
    },
  }));
}

function renderTab(active = false): void {
  // App.tsx mounts every tab host with data-tab-id; the composer harness's
  // selector (test/composer-editor.ts) resolves the draft through it.
  const host = document.createElement("div");
  host.dataset.tabId = TAB;
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<RpcTab tabId={TAB} active={active} />));
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  document.body.innerHTML = "";
});

afterEach(() => {
  peerMocks.available = false;
  if (root) act(() => root!.unmount());
  root = null;
});

describe("compact browser pane ownership", () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });
  afterEach(() => vi.restoreAllMocks());

  it("shows only the active session's sheet while inactive views stay mounted", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    seed(null);
    useStore.setState((current) => ({
      activeTabId: TAB,
      compactSurface: "browser-pane",
      rpc: {
        ...current.rpc,
        [TAB]: { ...current.rpc[TAB]!, browserPane: {
          ...current.rpc[TAB]!.browserPane, open: true, ensure: "not-live",
        } },
      },
    }));
    renderTab(false);
    expect(document.querySelectorAll('[role="dialog"][aria-label="Browser pane"]')).toHaveLength(0);
    act(() => root!.render(<RpcTab tabId={TAB} active />));
    expect(document.querySelectorAll('[role="dialog"][aria-label="Browser pane"]')).toHaveLength(1);
    act(() => root!.render(<RpcTab tabId={TAB} active={false} />));
    expect(document.querySelectorAll('[role="dialog"][aria-label="Browser pane"]')).toHaveLength(0);
  });
});

describe("RpcTab subagent view", () => {
  it("swaps the main column to the subagent view while selected", () => {
    seed("agent-1");
    renderTab();
    expect(document.body.textContent).toContain("sub transcript");
    // A running subagent is controllable (issue #684): no read-only note.
    expect(document.body.textContent).not.toContain("read-only subagent view");
    expect(document.body.querySelector('button[aria-label="Kill"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("main transcript");
    // No composer: the subagent view is not a chat surface.
    expect(findComposer()).toBeNull();
  });

  it("returns to the main transcript and composer on exit", () => {
    seed("agent-1");
    renderTab();
    const back = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Back to main agent"]',
    )!;
    act(() => back.click());
    expect(document.body.textContent).toContain("main transcript");
    expect(findComposer()).not.toBeNull();
  });

  it("renders the main transcript when no subagent is selected", () => {
    seed(null);
    renderTab();
    expect(document.body.textContent).toContain("main transcript");
    expect(document.body.textContent).not.toContain("read-only subagent view");
  });
});

describe("RpcTab plan-review takeover (issue #277)", () => {

  const voiceActions = {
    startLiveVoice: useStore.getState().startLiveVoice,
    listLiveHistory: useStore.getState().listLiveHistory,
  };
  afterEach(() => useStore.setState(voiceActions));

  const dock = () =>
    document.body.querySelector<HTMLElement>(
      '[role="region"][aria-labelledby="plan-review-title"]',
    );



  it("takes over the chat-history slot while the review is pending", () => {
    seedPendingReview();
    renderTab(true);
    expect(dock()).not.toBeNull();
    expect(document.body.textContent).not.toContain("main transcript");
    // The composer stays mounted but hidden: the only visible text input is
    // the dock's send-it-back box.
    const box = findComposer();
    expect(box).not.toBeNull();
  });

  it("restores the transcript when the review is deferred", () => {
    seedPendingReview();
    renderTab(true);
    expect(document.body.textContent).not.toContain("main transcript");
    act(() => useStore.getState().deferPlanReview(TAB));
    expect(dock()).toBeNull();
    expect(document.body.textContent).toContain("main transcript");
    // The composer comes back with the transcript, still mounted.
    const box = findComposer();
    expect(box).not.toBeNull();
  });

  it("preserves the staged execution context when the same gate is reopened", () => {
    seedPendingReview();
    renderTab(true);
    const openSetup = () => {
      const trigger = dock()!.querySelector<HTMLButtonElement>('button[aria-label="Implementation setup"]')!;
      if (trigger.getAttribute("aria-expanded") !== "true") {
        act(() => trigger.click());
      }
    };
    openSetup();
    const fresh = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (button) => button.textContent?.startsWith("Fresh session"),
    )!;
    act(() => fresh.click());
    expect(fresh.getAttribute("aria-pressed")).toBe("true");

    act(() => useStore.getState().deferPlanReview(TAB));
    expect(dock()).toBeNull();
    act(() => useStore.getState().showPlanReview(TAB));

    openSetup();
    const reopenedFresh = [...document.body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find(
      (button) => button.textContent?.startsWith("Fresh session"),
    )!;
    expect(reopenedFresh.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps an active tab's composer draft while the review is on screen", () => {
    seedPendingReview();
    renderTab(true);
    const box = composerInput();
    typeDraft("my draft");
    act(() => useStore.getState().deferPlanReview(TAB));
    // The same mounted node — hidden, not unmounted — still holds the draft.
    expect(box.isConnected).toBe(true);
    expect(draftText(box)).toBe("my draft");
  });

  it("hides composer options during review takeover and restores them on defer without losing the draft", async () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
    // A client that cannot open a call peer hides the live controls (#968).
    peerMocks.available = true;
    seed(null);
    const start = vi.fn(async () => {});
    useStore.setState((current) => ({
      activeTabId: TAB,
      liveVoice: {},
      liveReplay: null,
      startLiveVoice: start,
      listLiveHistory: vi.fn(async () => []),
      rpc: {
        ...current.rpc,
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
    renderTab(true);
    const box = composerInput();
    typeDraft("draft before review");
    act(() => {
      document.body.querySelector<HTMLButtonElement>('button[data-tip="Prompt options"]')!.click();
    });
    const sheet = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Prompt options"]')!;
    expect(sheet).not.toBeNull();
    expect(sheet.querySelector('button[aria-label="Start live voice"]')).not.toBeNull();

    act(() => useStore.setState((current) => ({
      rpc: {
        ...current.rpc,
        [TAB]: {
          ...current.rpc[TAB]!,
          planReview: {
            request: {
              title: "Fix the login race",
              planFilePath: "local://fix-login-race-plan.md",
              planAbsPath: "/x/fix-login-race-plan.md",
            },
            frame: { id: "p1" },
          },
          planText: "# Fix\n\nsteps",
          planSourceKey: "review:p1:read:1",
          planVoice: { ready: true, busy: false, error: null },
        },
      },
    })));

    expect(dock()).not.toBeNull();
    expect(document.body.querySelector('[role="dialog"][aria-label="Prompt options"]')).toBeNull();
    // Open Live voice in the PlanReview capsule to verify the review voice control is mounted.
    act(() => {
      dock()!.querySelector<HTMLButtonElement>('button[aria-label="Live voice"]')!.click();
    });
    expect(document.body.querySelectorAll('button[aria-label="Start live voice"]')).toHaveLength(1);
    expect(dock()!.querySelector('button[aria-label="Start live voice"]')).not.toBeNull();
    expect(findComposer()).toBe(box);
    expect(draftText(box)).toBe("draft before review");
    expect(start).not.toHaveBeenCalled();

    act(() => {
      dock()!.querySelector<HTMLButtonElement>('button[aria-label="Plan actions"]')!.click();
    });
    const defer = [...dock()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (button) => button.textContent?.trim() === "Not now",
    )!;
    await act(async () => defer.click());
    expect(dock()).toBeNull();
    const restoredSheet = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Prompt options"]')!;
    expect(restoredSheet).not.toBeNull();
    expect(findComposer()).toBe(box);
    expect(draftText(box)).toBe("draft before review");
    const restoredStart = restoredSheet.querySelector<HTMLButtonElement>('button[aria-label="Start live voice"]')!;
    expect(restoredStart).not.toBeNull();
    expect(restoredStart.disabled).toBe(false);
    await act(async () => restoredStart.click());
    expect(start).toHaveBeenCalledExactlyOnceWith(TAB);
  });

  it("keeps the transcript on an inactive tab, where the dock stays unmounted", () => {
    seedPendingReview();
    renderTab();
    expect(dock()).toBeNull();
    expect(document.body.textContent).toContain("main transcript");
    // The inactive tab keeps its composer mounted and unhidden (draft survives).
    const box = findComposer();
    expect(box).not.toBeNull();
  });
});

describe("RpcTab exit overlay", () => {
  it("surfaces a fatal process failure once with recovery and copy actions", () => {
    const message = "omp did not speak rpc-ui (no ready frame in 10 s); stderr: (empty)";
    seedExited({
      message,
      kind: "process",
      fatal: true,
      sessionStatus: "error",
      recovery: "The live session process stopped. Resume the session to continue.",
    });
    renderTab();

    const text = document.body.textContent ?? "";
    expect(text).toContain("Agent exited");
    expect(text).toContain("Exit -1");
    expect(text.match(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);
    expect(text).toContain("The live session process stopped. Resume the session to continue.");
    expect(text).toContain("Copy");
    expect(text).toContain("Resume session");
  });

  it("keeps the compact exit fallback when no process failure was captured", () => {
    seedExited();
    renderTab();

    const resume = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Resume session",
    );
    const overlayText = resume?.parentElement?.textContent ?? "";
    expect(overlayText).toContain("Agent exited");
    expect(overlayText).toContain("Exit -1");
    expect(overlayText).toContain("Resume session");
    expect(overlayText).not.toContain("The live session process stopped");
    expect(overlayText).not.toContain("Copy");
  });

  it("frames a hibernated tab as a memory save, not a crash", () => {
    seedExited();
    const resumeDead = vi.fn(async () => {});
    useStore.setState({
      exited: { [TAB]: 0 },
      hibernated: { [TAB]: true },
      resumeDead,
    });
    renderTab();

    const text = document.body.textContent ?? "";
    // One state word (round-3 judge): the card reads Settled — no second
    // Hibernated/Idle/dormant chip stacked on it.
    expect(text).toContain("Settled");
    expect(text).not.toContain("Agent exited");
    expect(text).not.toContain("exit 0");
    expect(text).toContain("Its transcript is safe on disk — resume to continue.");
    expect(text).toContain("Resume session");

    const resume = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Resume session",
    )!;
    act(() => resume.click());
    expect(resumeDead).toHaveBeenCalledWith(TAB);
  });
});

describe("RpcTab boot-stall watchdog (issue #892)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function seedStarting(): void {
    seed(null);
    useStore.setState((current) => ({
      rpc: {
        ...current.rpc,
        [TAB]: { ...current.rpc[TAB]!, status: "starting" as const, items: [] },
      },
    }));
  }

  it("swaps the skeleton for a boot failure when no frame ever lands", () => {
    vi.useFakeTimers();
    seedStarting();
    renderTab();
    expect(document.body.textContent ?? "").not.toContain("never reported ready");

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    const text = document.body.textContent ?? "";
    expect(text).toContain("The session process never reported ready.");
    expect(text).toContain("Retry boot");
    // The store owns the verdict: the tab is latched errored, not restarting.
    expect(useStore.getState().rpc[TAB]!.status).toBe("error");
  });

  it("never surfaces the panel when a ready frame lands first", () => {
    vi.useFakeTimers();
    seedStarting();
    renderTab();

    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    act(() => {
      useStore.setState((current) => ({
        rpc: {
          ...current.rpc,
          [TAB]: { ...current.rpc[TAB]!, status: "ready" as const, items: MAIN_ITEMS },
        },
      }));
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(document.body.textContent ?? "").not.toContain("never reported ready");
    expect(useStore.getState().rpc[TAB]!.status).toBe("ready");
  });
});

describe("RpcTab model recovery picker (issue #774)", () => {
  const restoreFailure: RpcFailure = {
    message: "omp exited with code 1; stderr: Could not restore model x/y",
    kind: "process",
    fatal: true,
    sessionStatus: "error",
    recovery: "The live session process stopped. Resume the session to continue.",
    failedModel: "x/y",
  };

  afterEach(() => {
    backendMock.readModelCatalog.mockReset();
    backendMock.readModelCatalog.mockResolvedValue({ models: [], discovered: true, error: null });
  });

  it("offers the choose-model control on the overlay and resumes with the pick", async () => {
    seedExited(restoreFailure);
    backendMock.readModelCatalog.mockResolvedValueOnce({
      models: [
        { provider: "litellm", id: "Qwen", name: "Qwen", input: ["text"] },
      ],
      discovered: true,
      error: null,
    });
    const resumeWithModel = vi.fn(async () => {});
    useStore.setState({ resumeWithModel });
    renderTab();

    const choose = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Choose a model…",
    )!;
    act(() => choose.click());
    await act(async () => {});

    expect(backendMock.readModelCatalog).toHaveBeenCalledWith(TAB);
    // The palette opens on Favorites, which is empty for a fresh store; the
    // provider tab lists the probed rows (the ModelSelector.test precedent).
    act(() => document.body.querySelector<HTMLButtonElement>('button[title="litellm"]')!.click());
    await act(async () => {});
    const row = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.includes("litellm/Qwen") === true,
    )!;
    act(() => row.click());
    await act(async () => {});

    expect(resumeWithModel).toHaveBeenCalledWith(TAB, "litellm/Qwen");
  });

  it("reports a failed probe instead of a spinner and keeps Resume", async () => {
    seedExited(restoreFailure);
    backendMock.readModelCatalog.mockResolvedValueOnce({
      models: [],
      discovered: false,
      error: "omp binary not found",
    });
    renderTab();

    const choose = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === "Choose a model…",
    )!;
    act(() => choose.click());
    await act(async () => {});

    expect(document.body.textContent).toContain("The model probe failed: omp binary not found");
    expect(
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].some(
        (button) => button.textContent?.trim() === "Resume session",
      ),
    ).toBe(true);
  });

  it("stays off both surfaces without the marker", () => {
    seedExited({ ...restoreFailure, failedModel: undefined });
    renderTab();
    expect(document.body.textContent).not.toContain("choose a model");
  });
});

describe("RpcTab hero slash-command replies", () => {
  function seedHero(items: RenderItem[]): void {
    seed(null);
    useStore.setState((current) => ({
      rpc: { ...current.rpc, [TAB]: { ...current.rpc[TAB]!, items } },
    }));
  }

  const BOOT = { kind: "notice" as const, id: "boot", text: "xd://: mounted" };

  it("renders a settled command's output in the hero footer", () => {
    seedHero([
      BOOT,
      { kind: "command", id: "c1", name: "computer", args: "status",
        status: "done", output: "Computer use: disabled" },
    ]);
    renderTab();
    const pre = [...document.querySelectorAll("pre")].find(
      (p) => p.textContent?.includes("Computer use: disabled"),
    );
    expect(pre).toBeDefined();
    expect(pre?.hasAttribute("data-selectable")).toBe(true);
  });

  it("renders a failed command's error in the hero footer", () => {
    seedHero([
      BOOT,
      { kind: "command", id: "c1", name: "usage", args: "",
        status: "failed", error: 'RPC command "prompt" failed: timed out' },
    ]);
    renderTab();
    expect(document.body.textContent).toContain(
      'RPC command "prompt" failed: timed out',
    );
  });

  it("keeps the hero for command rows, docks when an exchange lands", () => {
    seedHero([
      BOOT,
      { kind: "command", id: "c1", name: "computer", args: "status",
        status: "done", output: "Computer use: disabled" },
    ]);
    renderTab();
    expect(document.body.textContent).toContain("What's next in p?");

    act(() => {
      useStore.setState((current) => ({
        rpc: {
          ...current.rpc,
          [TAB]: {
            ...current.rpc[TAB]!,
            items: [
              ...current.rpc[TAB]!.items,
              { kind: "user" as const, id: "u1", text: "hello" },
            ],
          },
        },
      }));
    });
    expect(document.body.textContent).not.toContain("What's next in p?");
    // The reply survives the dock, now rendered by TranscriptView's CommandRow.
    expect(document.body.textContent).toContain("Computer use: disabled");
  });

  it("tells a viewer nothing has started, and still greets a participant", () => {
    const guestSession = {
      guestId: "g", shareId: "s", tabId: TAB, role: "viewer" as const, displayName: "Alex", hostLabel: "devbox",
    };
    seedHero([]);
    useStore.setState({ state: { ...state, guestSession } });
    renderTab();
    expect(document.body.textContent).toContain("Nothing here yet");
    expect(document.body.textContent).toContain("once it starts on devbox.");
    expect(document.body.textContent).not.toContain("What's next");

    act(() => useStore.setState({ state: { ...state, guestSession: { ...guestSession, role: "participant" } } }));
    expect(document.body.textContent).toContain("What's next");
    expect(document.body.textContent).not.toContain("Nothing here yet");
  });

  // A session whose first input is one of omp's terminal-only /mcp verbs never
  // docks — the refusal lands in the hero footer, which must offer the handoff
  // too or the affordance is unreachable exactly when it is needed.
  const TUI_REFUSAL =
    "/mcp reauth requires OAuth or browser flows only available in the TUI client.";

  function handoffButton(): HTMLButtonElement | undefined {
    return [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Run in omp TUI",
    );
  }

  it("offers the TUI handoff on a refused verb that never left the hero", () => {
    const startTuiHandoff = vi.fn();
    seedHero([
      BOOT,
      { kind: "command", id: "c1", name: "mcp", args: "reauth linear",
        status: "done", output: TUI_REFUSAL },
    ]);
    useStore.setState({ startTuiHandoff });
    renderTab();
    // Still undocked: this is the hero surface, not TranscriptView's CommandRow.
    expect(document.body.textContent).toContain("What's next in p?");

    const button = handoffButton();
    expect(button).toBeDefined();
    act(() => button!.click());
    expect(startTuiHandoff.mock.calls).toEqual([[TAB, "/mcp reauth linear"]]);
  });

  it("leaves an ordinary hero reply without a handoff button", () => {
    seedHero([
      BOOT,
      { kind: "command", id: "c1", name: "mcp", args: "list",
        status: "done", output: "linear  http  connected" },
    ]);
    renderTab();
    expect(document.body.textContent).toContain("What's next in p?");
    expect(handoffButton()).toBeUndefined();
  });
});

describe("RpcTab floating composer (issue #395)", () => {
  /** Column bottom 800, float top 660 => 140px of tail clearance. */
  function measure(): { frame: HTMLElement; float: HTMLElement } {
    const float = document.body.querySelector<HTMLElement>("[data-composer-float]")!;
    const column = float.parentElement!;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue({ bottom: 800 } as DOMRect);
    vi.spyOn(float, "getBoundingClientRect").mockReturnValue({ top: 660 } as DOMRect);
    act(() => fireResize());
    // The frame holds the column's wrapper and the Canvas, which reads the inset too.
    return { frame: column.parentElement!.parentElement!, float };
  }

  it("floats the composer and reserves its height as the transcript's tail inset", () => {
    seed(null); // a settled assistant item: the session is docked, not at the hero
    renderTab(true);
    const { frame, float } = measure();
    expect(float.className).toContain("absolute");
    // The wrapper is transparent to the pointer (its cards re-enable their
    // own) — the frosted card itself lives in Composer; its fill classes are
    // not pinned here (round-4 owner directive restored the floating card,
    // and class wording gets deleted rather than re-pinned).
    expect(float.className).toContain("pointer-events-none");
    expect(frame.style.getPropertyValue("--transcript-bottom-inset")).toBe("140px");
  });

  it("keeps the stack in flow at the hero, where the transcript is not mounted", () => {
    seed(null);
    useStore.setState((current) => ({
      rpc: { ...current.rpc, [TAB]: { ...current.rpc[TAB]!, items: [] } },
    }));
    renderTab(true);
    const { frame, float } = measure();
    expect(float.className).not.toContain("absolute");
    expect(frame.style.getPropertyValue("--transcript-bottom-inset")).toBe("");
  });

  it("keeps the stack in flow while the plan review owns the column", () => {
    seedPendingReview();
    renderTab(true);
    const { frame, float } = measure();
    expect(float.className).not.toContain("absolute");
    expect(frame.style.getPropertyValue("--transcript-bottom-inset")).toBe("");
  });
});

describe("memo-isolated tab body (issue #867)", () => {
  it("an App re-render with unchanged props never reaches a hidden tab's transcript", () => {
    seed(null);
    const host = document.createElement("div");
    document.body.append(host);
    const probeRoot = createRoot(host);
    act(() => {
      probeRoot.render(
        <div data-n={0}>
          <RpcTab tabId={TAB} active={false} />
        </div>,
      );
    });
    const mounted = transcriptRenders.length;
    expect(mounted).toBeGreaterThan(0);

    // The parent re-renders with fresh content; the tab's props are the same
    // primitives, so memo stops there — no work reaches the transcript.
    act(() => {
      probeRoot.render(
        <div data-n={1}>
          <RpcTab tabId={TAB} active={false} />
        </div>,
      );
    });
    expect(transcriptRenders).toHaveLength(mounted);
    act(() => probeRoot.unmount());
  });
});

describe("RpcTab Swarm stage mounting", () => {
  function seedSwarmTab(role: "coordinator" | "worker", swarmEnabled: boolean) {
    const summary = {
      swarmId: "sw-stage",
      title: "Stage Swarm",
      projectCwd: "/p",
      coordinatorTabId: role === "coordinator" ? TAB : "tab-other-coord",
      status: "active" as const,
      revision: 1,
      postCount: 1,
      activeCount: 1,
      waitingCount: 0,
      pausedCount: 0,
      retiredCount: 0,
      pendingApprovalTabIds: [],
      unlandedWorktreeCount: 0,
      totalSpendUsd: 0.1,
      spendCapUsd: null,
      createdAtMs: 1_000,
      closedAtMs: null,
    };
    const member = {
      memberId: "m-1",
      handle: role === "coordinator" ? "coordinator" : "worker-1",
      group: null,
      role,
      tabId: TAB,
      sessionId: "s",
      workspace: "shared" as const,
      worktreeBranch: null,
      worktreePath: null,
      model: null,
      thinkingLevel: null,
      state: "active" as const,
      pauseReason: null,
      resetsAtMs: null,
      briefPostSeq: 1,
      lastReadSeq: 1,
      deliveredSeq: 1,
      lastPostSeq: 0,
      wakeCount: 0,
      lastActivityMs: 1_000,
      retiredAtMs: null,
    };
    const swarmState = backendState({
      swarmEnabled,
      swarms: [summary],
      projects: [
        {
          project: state.projects[0]!.project,
          sessions: [
            {
              ...state.projects[0]!.sessions[0]!,
              swarm: {
                swarmId: "sw-stage",
                role,
                handle: member.handle,
                group: null,
                coordinatorTabId: summary.coordinatorTabId,
              },
            },
          ],
        },
      ],
    });
    useStore.setState({
      state: swarmState,
      activeTabId: TAB,
      rpc: {
        [TAB]: rpcTabState({
          status: "ready",
          items: MAIN_ITEMS,
          session: emptySessionRuntime(),
        }),
      },
      swarmsById: {
        "sw-stage": {
          detail: {
            meta: {
              schemaVersion: 1,
              swarmId: "sw-stage",
              title: "Stage Swarm",
              projectCwd: "/p",
              coordinatorTabId: summary.coordinatorTabId,
              status: "active",
              pauseReason: null,
              revision: 1,
              postCount: 1,
              totalWakes: 0,
              totalSpendUsd: 0.1,
              spendCapUsd: null,
              approvalMode: null,
              lastQuiescencePostSeq: 0,
              members: [member],
              deliveredWakeIds: [],
              createdAtMs: 1_000,
              closedAtMs: null,
            },
            summary,
          },
          posts: [],
          hasMore: false,
          headSeq: 1,
          activity: [],
          activityLoadedSeq: 0,
          loading: false,
          error: null,
          lastRevision: 1,
        },
      },
      loadSwarm: vi.fn(async () => {}),
      exited: {},
      hibernated: {},
    });
  }

  it("shows the Swarm stage and hides the composer on a coordinator tab, and switches to Transcript with header retained", async () => {
    seedSwarmTab("coordinator", true);
    renderTab(true);

    expect(document.body.textContent).toContain("Stage Swarm");
    await vi.waitFor(() => {
      expect(document.body.querySelector('select[aria-label="Recipient"]')).not.toBeNull();
    });
    const hiddenComposer = findComposer();
    expect(hiddenComposer).not.toBeNull();
    expect(hiddenComposer!.closest(".hidden")).not.toBeNull();

    // Switch to Transcript surface
    const transcriptBtn = [...document.body.querySelectorAll("header button")].find(
      (b) => b.textContent === "Transcript",
    ) as HTMLButtonElement;
    expect(transcriptBtn).toBeDefined();
    act(() => {
      transcriptBtn.click();
    });

    // Header stays present, stage steer bar unmounts, transcript and composer show
    expect(document.body.textContent).toContain("Stage Swarm");
    expect(document.body.textContent).toContain("main transcript");
    expect(document.body.querySelector('select[aria-label="Recipient"]')).toBeNull();
    const shownComposer = findComposer();
    expect(shownComposer).not.toBeNull();
    expect(shownComposer!.closest(".hidden")).toBeNull();
  });

  it("shows no Swarm stage on a worker tab", () => {
    seedSwarmTab("worker", true);
    renderTab(true);

    expect(document.body.textContent).toContain("main transcript");
    expect(document.body.querySelector('select[aria-label="Recipient"]')).toBeNull();
    expect(document.body.querySelector("header")).toBeNull();
  });
});

describe("RpcTab docked session card scrollbar reserve", () => {
  it("publishes --session-card-inset on column instead of marginRight and pads floatRef", () => {
    seed(null);
    useStore.setState((current) => ({
      sessionCardPinned: true,
      sessionCardWidth: 304,
      rpc: { ...current.rpc },
    }));
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 1400, configurable: true });
    try {
      act(() => fireResize());
      renderTab(true);
      const float = document.body.querySelector<HTMLElement>("[data-composer-float]")!;
      const column = float.parentElement!;
      expect(column.style.marginRight).toBe("");
      expect(column.style.getPropertyValue("--session-card-inset")).toBe("328px");
      expect(float.style.paddingRight).toBe("var(--session-card-inset, 0px)");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevWidth, configurable: true });
    }
  });

  it("leaves --session-card-inset unset when the plan review owns the column", () => {
    seedPendingReview();
    useStore.setState({
      sessionCardPinned: true,
      sessionCardWidth: 304,
    });
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 1400, configurable: true });
    try {
      act(() => fireResize());
      renderTab(true);
      const float = document.body.querySelector<HTMLElement>("[data-composer-float]")!;
      const column = float.parentElement!;
      expect(column.style.marginRight).toBe("");
      expect(column.style.getPropertyValue("--session-card-inset")).toBe("");
    } finally {
      Object.defineProperty(window, "innerWidth", { value: prevWidth, configurable: true });
    }
  });
});
