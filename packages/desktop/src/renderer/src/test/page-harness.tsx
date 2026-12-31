// Shared by the tests of the session card's pages: one native tab in one
// project, a mocked backend, and a render helper. Importing it registers the
// per-test store reset and unmount.
import type { LiveAudioEntry } from "@omp-ui/core/live-voice";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { emptySessionRuntime, type SessionStats } from "../lib/rpc-types";
import type { RpcTabState } from "../store";
import { backendState } from "./fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
HTMLElement.prototype.setPointerCapture = vi.fn();

export const backendMock = {
  rpcSend: vi.fn(),
  dismissProposedPlan: vi.fn(async (): Promise<void> => {}),
  deleteSideQuestion: vi.fn(async () => true),
  // The subagent models popover reads the settings layers when it opens.
  readOmpSettings: vi.fn(async () => null),
  getProjectSubagentModels: vi.fn(async () => null),
  // The #810 recordings section lists through the confined channel.
  listLiveAudio: vi.fn(async (): Promise<LiveAudioEntry[]> => []),
  readLiveAudio: vi.fn(async () => ({ status: "unavailable" as const })),
  // backend.ts copies the bridge at import, so every mock has to be here already.
  getBranchDiffStat: vi.fn(async () => ({ added: 12, removed: 3, uncommittedFiles: 1 })),
  getProjectOpenAvailability: vi.fn(async () => ({ vscode: false, files: false, terminal: false })),
  managedShareCheckCloudflared: vi.fn(async () => ({ installed: false, source: "none" as const })),
  managedShareConfigureCloudflaredNamed: vi.fn(),
  managedShareCloudflaredLogin: vi.fn(),
  managedShareCloudflaredCancelLogin: vi.fn(),
  managedShareCloudflaredDisconnect: vi.fn(),
  hostStats: vi.fn(async () => ({
    cpuUtilization: 0.4,
    cpuCount: 8,
    totalMemoryBytes: 100,
    availableMemoryBytes: 10,
    disk: { totalBytes: 100, availableBytes: 2 },
  })),
};
Object.assign(window, { ompBackend: backendMock });

// A dynamic import because store.ts captures window.ompBackend at module evaluation.
export const { useStore } = await import("../store");

export const TAB = "tab-page";
let root: Root | null = null;
export const PROJECT = "/projects/alpha";
export const state = backendState({
  projects: [
    {
      project: {
        path: PROJECT,
        name: "Alpha",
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
      sessions: [
        {
          tabId: TAB,
          sessionId: "session-page",
          lineageDir: "omp-ui--alpha--session-page",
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
          cachedTitle: "Inspect",
          cachedModified: "t",
          title: "Inspect",
          status: "complete",
          live: "live",
          pendingPlan: null,
          planSettle: null,
              streamStalled: false,
        },
      ],
    },
  ],
});

export function runtime(patch: Partial<RpcTabState> = {}): RpcTabState {
  return {
    status: "ready",
    activeTurnKeywords: [],
    goal: null,
    loop: null,
    modelPresets: null,
    vibe: null,
    precise: null,
    preciseCorrections: null,
    sideQuestions: null,
    sideCommands: null,
    live: null,
    subagentControlBusy: {},
    subagentControlError: null,
    autoresearch: null,
    limits: null,
    contextBreakdown: null,
    asyncJobs: null,
    asyncNotices: {},
    asyncJobsKill: null,
    asyncJobsKillError: null,
    sessionSpend: null,
    composerPredictions: null,
    stepSummaries: null,
    cacheWarming: null,
    items: [],
    transcriptRevision: 0,
    todos: [{ phase: "work", tasks: [{ content: "First task", status: "pending" }] }],
    model: null,
    availableModels: [],
    commands: [],
    session: emptySessionRuntime(),
    stats: null,
    subagents: [{ id: "agent-1", name: "worker", status: "working" }],
    subagentItems: {},
    subagentRuns: {},
    selectedSubagent: null,
    subagentMarkers: new Map(),
    stallCount: 0,
    extensionStatus: {},
    extensionQueue: [],
    busy: false,
    initialPrompt: null,
    hasRenamed: true,
    titleAttempt: null,
    plan: null,
    planReview: null,
    planText: null,
    planHtml: null,
    planDeferred: false,
    planReadiness: null,
    planSourceKey: null,
    planVoice: { ready: false, busy: false, error: null },
    experimentProposal: null,
    approvalPrompt: null,
    advisorStats: null,
    mcpStatus: null,
    capabilities: null,
    capabilitiesLoad: "idle",
    advisorReply: true,
    browserPane: { open: false, fullscreen: false, agentOpened: false, ensure: "idle", unavailableReason: null, state: null, frame: null },
    devicePane: { open: false, fullscreen: false, ensure: "idle", state: null, inventory: null, frame: null, streamGeneration: 0 },
    diffPane: { open: false, fullscreen: false, scope: "branch", anchorId: null, selectedPath: null, focusNonce: 0, viewedPaths: [] },
    editorPane: { open: false, fullscreen: false, openFiles: [], activePath: null, jumpNonce: 0 },
    ...patch,
  };
}

export function sessionStats(patch: Partial<SessionStats> = {}): SessionStats {
  return {
    userMessages: 1, assistantMessages: 1, toolCalls: 3, toolResults: 3, totalMessages: 8,
    tokens: { input: 10, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 20 },
    cost: 0, premiumRequests: 0, aiu: null, editRejections: [], contextUsage: null,
    ...patch,
  };
}

/** The block of a page whose heading reads `title`. */
export function pageSection(title: string): HTMLElement | undefined {
  return [...document.body.querySelectorAll<HTMLElement>("section")].find(
    (s) => s.firstElementChild?.textContent === title,
  );
}

export function renderPage(page: ReactNode): void {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(page));
}

export function button(label: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  useStore.setState({
    state: null,
    branches: {},
    branchDiffRevision: {},
    rpc: { [TAB]: runtime() },
    compactSurface: null,
  });
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
});
