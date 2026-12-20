// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendState, RemoteInstanceSummary } from "@omp-ui/core/types";
import type {
  ContinueOnHostRequest,
  SessionHandoffCarry,
  SessionHandoffInfoOutcome,
  SessionHandoffProgress,
} from "@omp-ui/core/session-handoff";
import { backendState, remoteInstance } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const backendMock = {
  getState: vi.fn(),
  handoffPreview: vi.fn(),
  continueOnHost: vi.fn(),
  onHandoffProgress: vi.fn(),
  refreshRemoteInstanceState: vi.fn(async () => {}),
  onStateChanged: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

// Dynamic import: ../backend captures window.ompBackend at module load, so the
// bridge stub above must land before the store module evaluates (existing test convention).
const { useStore } = await import("../store");
const { ContinueOnHostDialog } = await import("./ContinueOnHostDialog");

const TAB = "src-tab";
const SHA = "a".repeat(40);

const carry: SessionHandoffCarry = {
  mode: "rpc-ui",
  agentMode: "build",
  compactionMethod: null,
  approvalMode: null,
  serviceTier: null,
  model: null,
  thinkingLevel: null,
  advisor: false,
  advisorModel: null,
  subagentModels: null,
  private: false,
  autoTitled: false,
  capabilityOverrides: null,
  cachedTitle: "Source title",
};

function okInfo(patch: Partial<Extract<SessionHandoffInfoOutcome, { status: "ok" }>> = {}): SessionHandoffInfoOutcome {
  return {
    status: "ok",
    carry,
    worktree: { branch: "feature/x", base: "main", branchSha: SHA },
    cloneUrl: "https://github.com/acme/app",
    cloneRemote: "https",
    live: true,
    title: "Source title",
    ...patch,
  };
}

const baseSession = {
  tabId: TAB,
  sessionId: "session-1",
  lineageDir: "omp-ui--proj--11111111-2222-3333-4444-555555555555",
  projectCwd: "/proj",
  launchedAt: "2026-08-03T00:00:00.000Z",
  mode: "rpc-ui" as const,
  worktree: null,
  planImplementationSource: null,
  experiment: null,
  fleet: null,
  agentMode: "build" as const,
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
  cachedTitle: "Source title",
  cachedModified: "2026-08-03T00:00:00.000Z",
  title: "Source title",
  status: "complete" as const,
  live: "live" as const,
  pendingPlan: null,
  planSettle: null,
  streamStalled: false,
};

const localProject = {
  project: {
    path: "/proj",
    name: "App",
    addedAt: "2026-08-03T00:00:00.000Z",
    lastModel: null,
    lastThinkingLevel: null,
    lastAdvisor: null,
    lastAdvisorModel: null,
    defaultModel: null,
    defaultAdvisorModel: null,
    browserClock: false,
    councilRoster: null,
    knowledgeHome: null,
    repositoryKey: "acme/app",
    icon: null,
  },
  sessions: [baseSession],
};

const remoteCheckout = {
  project: { ...localProject.project, path: "/remote/proj", name: "Remote App" },
  sessions: [],
};

function testState(patch: {
  remoteProjects?: RemoteInstanceSummary["projects"];
  remoteStatus?: "joined" | "unreachable";
  cloneUrl?: string | null;
  worktree?: Extract<SessionHandoffInfoOutcome, { status: "ok" }>["worktree"];
} = {}): BackendState {
  return backendState({
    projects: [localProject],
    remoteInstances: [
      remoteInstance({
        id: "box-a",
        nickname: "box-a",
        status: patch.remoteStatus ?? "joined",
        projects: patch.remoteProjects ?? [remoteCheckout],
      }),
      remoteInstance({ id: "box-b", nickname: "box-b", status: patch.remoteStatus ?? "joined", projects: [] }),
      remoteInstance({ id: "box-down", nickname: "box-down", status: "unreachable", projects: [] }),
    ],
  });
}

const continueMock = vi.fn(async (req: ContinueOnHostRequest): Promise<void> => {
  void req;
});

let root: Root | null = null;

async function render(
  tabId = TAB,
  state = testState(),
  progress: Record<string, SessionHandoffProgress> = {},
): Promise<void> {
  useStore.setState({ state, handoffDialog: { tabId }, handoffProgress: progress, continueOnHost: continueMock });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<ContinueOnHostDialog tabId={tabId} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
}

function buttons(): HTMLButtonElement[] {
  return [...document.body.querySelectorAll<HTMLButtonElement>("button")];
}

beforeEach(() => {
  vi.clearAllMocks();
  backendMock.handoffPreview.mockResolvedValue(okInfo());
  continueMock.mockClear();
});

afterEach(() => {
  if (root !== null) act(() => root!.unmount());
  root = null;
  document.body.replaceChildren();
  useStore.setState({ state: null, handoffDialog: null, handoffProgress: {} });
});

describe("ContinueOnHostDialog (issue #1858)", () => {
  it("loads a preview, lists existing checkouts and clones, and submits the chosen target", async () => {
    await render();
    expect(backendMock.handoffPreview).toHaveBeenCalledWith({ sourceTabId: TAB, sourceInstanceId: null });
    const text = document.body.textContent ?? "";
    expect(text).toContain("Branch feature/x · Base main");
    expect(text).toContain("Carries branch commits, uncommitted edits, and untracked files");
    expect(text).toContain("Stopped before moving and resumes on the target host.");

    const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.dataset.targetInstance)).toEqual(["box-a", "box-b"]);
    expect(radios[0]!.checked).toBe(true);
    expect(radios[1]!.dataset.clone).toBe("true");
    expect(text).not.toContain("box-down");

    act(() => radios[1]!.click());
    expect(radios[1]!.checked).toBe(true);
    const submit = buttons().find((b) => b.textContent === "Continue on host")!;
    act(() => submit.click());
    expect(continueMock).toHaveBeenCalledWith({
      sourceTabId: TAB,
      sourceInstanceId: null,
      targetInstanceId: "box-b",
      targetProjectCwd: null,
      cloneOnTarget: true,
    });
    expect(useStore.getState().handoffDialog).toBeNull();
  });

  it("renders a checkout-only option when there is no clone URL and explains checkout carry", async () => {
    backendMock.handoffPreview.mockResolvedValue(
      okInfo({ cloneUrl: null, cloneRemote: "none", worktree: null, live: false }),
    );
    await render();
    const text = document.body.textContent ?? "";
    expect(text).toContain("Only the transcript moves; commits and uncommitted edits stay on the source host.");
    expect(text).toContain("Arrives stopped; open it on the target host when ready.");
    const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.dataset.targetInstance)).toEqual(["box-a"]);
    expect(radios[0]!.dataset.clone).toBeUndefined();
  });

  it("explains when no other host can receive the session", async () => {
    backendMock.handoffPreview.mockResolvedValue(okInfo({ cloneUrl: null, cloneRemote: "none" }));
    await render(TAB, testState({ remoteStatus: "unreachable" }));
    const text = document.body.textContent ?? "";
    expect(text).toContain("No other host has this repository's checkout, and no web remote is available to clone it.");
    expect(document.body.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    const submit = buttons().find((b) => b.textContent === "Continue on host")!;
    expect(submit.disabled).toBe(true);
  });

  it("renders refusal and error previews without enabling submit", async () => {
    backendMock.handoffPreview.mockResolvedValueOnce({ status: "refused", reason: "chats are host-local and cannot be moved" });
    await render();
    expect(document.body.textContent).toContain("chats are host-local and cannot be moved");
    expect(buttons().find((b) => b.textContent === "Continue on host")!.disabled).toBe(true);

    act(() => root!.unmount());
    root = null;
    document.body.replaceChildren();
    backendMock.handoffPreview.mockRejectedValueOnce(new Error("Error invoking remote method 'x': Error: preview failed"));
    await render();
    expect(document.body.textContent).toContain("preview failed");
    expect(buttons().find((b) => b.textContent === "Continue on host")!.disabled).toBe(true);
  });

  it("locks dismissal and controls while progress is active", async () => {
    await render(TAB, testState(), { [TAB]: { tabId: TAB, phase: "git", percent: 42 } });
    expect(document.body.textContent).toContain("Moving 42%");
    const cancel = buttons().find((b) => b.textContent === "Cancel")!;
    expect(cancel.disabled).toBe(true);
    for (const radio of document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      expect(radio.disabled).toBe(true);
    }
    act(() => cancel.click());
    expect(useStore.getState().handoffDialog).toEqual({ tabId: TAB });
  });
});
