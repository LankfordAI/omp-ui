// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BackendState,
  OmpUpdateState,
  ProjectGroup,
  ProviderKeysSnapshot,
  ProviderKeyStatus,
  ProviderOAuthState,
  ProviderOAuthStatus,
  PythonCheckSnapshot,
  SessionSummary,
} from "@omp-ui/core/types";
import { MIN_SUPPORTED_OMP } from "@omp-ui/core/harness-floor";
import { backendState } from "../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const idleOmpUpdate: OmpUpdateState = {
  status: "idle",
  installPath: null,
  installedVersion: null,
  latestVersion: null,
  belowMinimum: false,
  progress: null,
  error: null,
};

const idleProviderOAuth: ProviderOAuthState = {
  providerId: null,
  phase: "idle",
  url: null,
  instructions: null,
  prompt: null,
  error: null,
};

const emptyKeys: ProviderKeysSnapshot = {
  providers: [],
  configFileProviders: [],
  encryptionAvailable: true,
  backend: "test_stub",
};

// The python row's live answer, overridden per case (issue #671). A box so
// afterEach can restore the default without touching vi.fn implementations.
const pythonSnapshot: { snapshot: PythonCheckSnapshot } = {
  snapshot: { status: "ok", pythonPath: "/usr/bin/python3", version: "Python 3.12.11", error: null },
};

// store.ts captures the preload bridge at module load, so install the mock
// before dynamically importing either the store or GettingStarted.
const backendMock = {
  getState: vi.fn(),
  rpcSend: vi.fn(),
  readProviderKeys: vi.fn(async (): Promise<ProviderKeysSnapshot> => emptyKeys),
  readProviderOAuth: vi.fn(async (): Promise<ProviderOAuthStatus[]> => []),
  downloadOmpUpdate: vi.fn(async () => {}),
  checkOmpUpdate: vi.fn(async () => {}),
  checkPython: vi.fn(async (): Promise<PythonCheckSnapshot> => pythonSnapshot.snapshot),
  setGettingStartedSeen: vi.fn(async () => {}),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onSessionHibernated: vi.fn(),
  onSessionsAutoSettled: vi.fn(),
  onFocusSession: vi.fn(),
  onFocusRoutine: vi.fn(),
  onShellData: vi.fn(),
  onShellExit: vi.fn(),
  onBrowserPaneFrame: vi.fn(),
  onBrowserPaneState: vi.fn(),
  onRpcFrame: vi.fn(),
  onAppUpdateState: vi.fn(),
  // The GPU-process notice subscription (performance plan Phase 4).
  onGpuProcessCrashed: vi.fn(() => () => {}),
  onOmpUpdateState: vi.fn(),
  onRemoteState: vi.fn(),
  getWebhooksState: vi.fn(async () => ({ enabled: false, credentialStore: false, webhooks: [], deliveries: [] })),
  onWebhooksState: vi.fn(),
  onRoutinesState: vi.fn(),
  onRemoteRoutinesState: vi.fn(),
  onSwarmEvent: vi.fn(),
  onRemoteSwarmEvent: vi.fn(),
  listSwarmActivity: vi.fn(async () => []),
  steerSwarm: vi.fn(async () => {}),
  getMcpEndpointState: vi.fn(async () => ({ enabled: false, clients: [], calls: [] })),
  onMcpEndpointState: vi.fn(),
  onProviderOAuthState: vi.fn(),
  onStateChanged: vi.fn(),
  onBranchChanged: vi.fn(),
  tabViewed: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

const { useStore } = await import("../store");
const { GettingStarted } = await import("./GettingStarted");

function ompUpdateState(patch: Partial<OmpUpdateState>): OmpUpdateState {
  return { ...idleOmpUpdate, ...patch };
}

function keyRow(patch: Partial<ProviderKeyStatus>): ProviderKeyStatus {
  return {
    id: "openrouter",
    label: "OpenRouter",
    group: "models",
    env: "OPENROUTER_API_KEY",
    activeEnv: "OPENROUTER_API_KEY",
    source: "none",
    masked: null,
    hint: null,
    sunsetAt: null,
    shadowsEnvironment: false,
    unreadableStoredEnvs: [],
    ...patch,
  };
}

function subscriptionRow(label: string): ProviderOAuthStatus {
  return {
    id: "openai-codex",
    providerId: "openai-codex",
    label: "ChatGPT",
    hint: "",
    credentials: [
      { credentialId: 1, provider: "openai-codex", label, detail: "", type: "oauth", active: true },
    ],
    accountsUnsupported: false,
  };
}

function sessionSummary(): SessionSummary {
  return {
    tabId: "tab-1",
    sessionId: null,
    lineageDir: "omp-ui--p--11111111-2222-3333-4444-555555555555",
    projectCwd: "/p",
    worktree: null,
    planImplementationSource: null,
    experiment: null,
    fleet: null,
    launchedAt: "t",
    mode: "rpc-ui",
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

/** The one-project state; `sessions` picks the empty-project vs has-life gate. */
function stateWithSessions(sessions: "none" | "one"): BackendState {
  const group: ProjectGroup = {
    project: {
      path: "/p",
      name: "p",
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
    sessions: sessions === "one" ? [sessionSummary()] : [],
  };
  return backendState({ projects: [group] });
}

/** One seed: everything unmet and unvisited, overwritten per case. */
function seed(patch: Partial<Parameters<typeof useStore.setState>[0]> = {}): void {
  useStore.setState({
    state: null,
    tabs: [],
    activeTabId: null,
    settingsPage: null,
    ompUpdate: idleOmpUpdate,
    providerOAuth: idleProviderOAuth,
    errorNotices: [],
    ...patch,
  });
}

let root: Root | null = null;

/** Mounts the checklist and flushes the mount-time provider read. */
async function renderChecklist(): Promise<void> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<GettingStarted />);
  });
}

function buttonWithText(text: string): HTMLButtonElement | null {
  return (
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === text,
    ) ?? null
  );
}

function click(el: HTMLElement): void {
  act(() => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  backendMock.readProviderKeys.mockResolvedValue(emptyKeys);
  backendMock.readProviderOAuth.mockResolvedValue([]);
  pythonSnapshot.snapshot = {
    status: "ok",
    pythonPath: "/usr/bin/python3",
    version: "Python 3.12.11",
    error: null,
  };
});

afterEach(() => {
  vi.clearAllMocks();
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("Getting started checklist rows (issue #623)", () => {
  it("offers Install while the omp binary is missing, and it starts the download", async () => {
    seed({ ompUpdate: ompUpdateState({ status: "missing" }) });
    await renderChecklist();
    const install = buttonWithText("Install");
    expect(install).not.toBeNull();
    click(install!);
    expect(backendMock.downloadOmpUpdate).toHaveBeenCalledTimes(1);
  });

  it("offers Check for a not-yet-checked binary state, and flips done once installed", async () => {
    seed({ ompUpdate: ompUpdateState({ status: "idle" }) });
    await renderChecklist();
    expect(buttonWithText("Check")).not.toBeNull();

    // The live broadcast is the only writer: the row flips without a remount.
    act(() => {
      useStore.setState({
        ompUpdate: ompUpdateState({ status: "up-to-date", installedVersion: MIN_SUPPORTED_OMP }),
      });
    });
    expect(buttonWithText("Install")).toBeNull();
    expect(buttonWithText("Check")).toBeNull();
  });

  it("shows the download progress while installing", async () => {
    seed({ ompUpdate: ompUpdateState({ status: "downloading", progress: 42 }) });
    await renderChecklist();
    expect(document.body.textContent).toContain("Installing — 42%");
  });

  it("keeps Install as the retry with the error message shown", async () => {
    seed({
      ompUpdate: ompUpdateState({
        status: "error",
        error: { kind: "failed", message: "checksum mismatch" },
      }),
    });
    await renderChecklist();
    expect(document.body.textContent).toContain("checksum mismatch");
    const install = buttonWithText("Install");
    expect(install).not.toBeNull();
    click(install!);
    expect(backendMock.downloadOmpUpdate).toHaveBeenCalledTimes(1);
  });

  it("a supplied key row flips the provider step", async () => {
    backendMock.readProviderKeys.mockResolvedValue({
      ...emptyKeys,
      providers: [keyRow({ source: "stored", masked: "sk-…4f2a" })],
    });
    await renderChecklist();
    expect(buttonWithText("Open provider settings")).toBeNull();
  });

  it("an unsupplied snapshot leaves the provider step open with its action", async () => {
    backendMock.readProviderKeys.mockResolvedValue({
      ...emptyKeys,
      providers: [keyRow({})],
    });
    await renderChecklist();
    expect(buttonWithText("Open provider settings")).not.toBeNull();
  });

  it("a signed-in subscription flips the provider step even with no key rows", async () => {
    backendMock.readProviderOAuth.mockResolvedValue([subscriptionRow("me@example.com")]);
    await renderChecklist();
    expect(buttonWithText("Open provider settings")).toBeNull();
  });

  it("a models.yml provider flips the provider step with no key rows (issue #814)", async () => {
    backendMock.readProviderKeys.mockResolvedValue({
      ...emptyKeys,
      providers: [keyRow({})],
      configFileProviders: ["litellm"],
    });
    backendMock.readProviderOAuth.mockResolvedValue([]);
    await renderChecklist();
    expect(buttonWithText("Open provider settings")).toBeNull();
  });

  it("a failed provider read leaves the step open, never a false done", async () => {
    backendMock.readProviderKeys.mockRejectedValue(new Error("provider read blew up"));
    await renderChecklist();
    expect(buttonWithText("Open provider settings")).not.toBeNull();
    expect(useStore.getState().errorNotices.map((n) => n.message)).toContain(
      "provider read blew up",
    );
  });

  it("re-reads the provider rows when the Settings overlay it opened closes", async () => {
    await renderChecklist();
    expect(backendMock.readProviderKeys).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.getState().openSettings("providers");
    });
    expect(backendMock.readProviderKeys).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.getState().closeSettings();
    });
    expect(backendMock.readProviderKeys).toHaveBeenCalledTimes(2);
  });

  it("re-reads the provider rows when a subscription sign-in finishes", async () => {
    await renderChecklist();
    expect(backendMock.readProviderOAuth).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.setState({
        providerOAuth: { ...idleProviderOAuth, phase: "browser", url: "https://auth" },
      });
    });
    expect(backendMock.readProviderOAuth).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.setState({ providerOAuth: { ...idleProviderOAuth, phase: "done" } });
    });
    expect(backendMock.readProviderOAuth).toHaveBeenCalledTimes(2);
  });

  it("the project step offers the picker while no project is tracked", async () => {
    seed();
    await renderChecklist();
    const add = buttonWithText("Add project");
    expect(add).not.toBeNull();
    click(add!);
    expect(useStore.getState().projectPickerOpen).toBe(true);
    // The click event must never reach the optional instanceId (#624): a
    // non-null id routes the picker's browses through remoteInstanceRequest
    // and the modal lists nothing forever.
    expect(useStore.getState().projectPickerInstanceId).toBeNull();
  });

  it("the session step waits on the project step, then fires on the first project", async () => {
    const newSession = vi.fn(async (): Promise<void> => {});
    seed({ state: null, newSession });
    await renderChecklist();
    expect(buttonWithText("New session")?.disabled).toBe(true);

    act(() => {
      useStore.setState({ state: stateWithSessions("none") });
    });
    const next = buttonWithText("New session");
    expect(next?.disabled).toBe(false);
    await act(async () => {
      next!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(newSession).toHaveBeenCalledWith("/p");
  });

  it("an existing session flips the last step", async () => {
    seed({ state: stateWithSessions("one") });
    await renderChecklist();
    expect(buttonWithText("New session")).toBeNull();
    expect(buttonWithText("Add project")).toBeNull();
  });
});

describe("Getting started Python readiness row (issue #671)", () => {
  // The binary row is pinned done so "Check" belongs to the Python row alone.
  const binaryInstalled = {
    ompUpdate: ompUpdateState({ status: "up-to-date", installedVersion: MIN_SUPPORTED_OMP }),
  };

  it("reads done and names the version on a passing probe", async () => {
    seed(binaryInstalled);
    await renderChecklist();
    expect(document.body.textContent).toContain("Python 3.12.11 — the eval tool is ready.");
    expect(buttonWithText("Check")).toBeNull();
    expect(backendMock.checkPython).toHaveBeenCalledTimes(1);
  });

  it("offers Open Python settings for a configured-but-broken interpreter", async () => {
    pythonSnapshot.snapshot = {
      status: "unavailable",
      pythonPath: "/opt/py",
      version: null,
      error: null,
    };
    seed(binaryInstalled);
    await renderChecklist();
    expect(document.body.textContent).toContain(
      "The configured interpreter (/opt/py) is not usable.",
    );
    const open = buttonWithText("Open Python settings");
    expect(open).not.toBeNull();
    click(open!);
    expect(useStore.getState().settingsPage).toBe("omp");
  });

  it("re-checks on demand when the probe itself failed", async () => {
    pythonSnapshot.snapshot = {
      status: "error",
      pythonPath: null,
      version: null,
      error: "boom",
    };
    seed(binaryInstalled);
    await renderChecklist();
    expect(document.body.textContent).toContain("This omp could not answer the Python check: boom");
    const check = buttonWithText("Check");
    expect(check).not.toBeNull();
    click(check!);
    expect(backendMock.checkPython).toHaveBeenCalledTimes(2);
  });

  it("re-runs the probe when Settings closes", async () => {
    seed();
    await renderChecklist();
    expect(backendMock.checkPython).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.getState().openSettings("omp");
    });
    expect(backendMock.checkPython).toHaveBeenCalledTimes(1);

    act(() => {
      useStore.getState().closeSettings();
    });
    expect(backendMock.checkPython).toHaveBeenCalledTimes(2);
  });
});

describe("Getting started dismissal (issue #623)", () => {
  it("Done closes the checklist and marks it seen once", () => {
    seed({ gettingStartedOpen: true, state: backendState({ gettingStartedSeen: false }) });
    act(() => {
      useStore.getState().dismissGettingStarted();
    });
    expect(useStore.getState().gettingStartedOpen).toBe(false);
    expect(backendMock.setGettingStartedSeen).toHaveBeenCalledTimes(1);
    expect(backendMock.setGettingStartedSeen).toHaveBeenCalledWith(true);
  });

  it("a palette re-open on an already-seen install dismisses without a write", () => {
    seed({ gettingStartedOpen: true, state: backendState({ gettingStartedSeen: true }) });
    act(() => {
      useStore.getState().dismissGettingStarted();
    });
    expect(backendMock.setGettingStartedSeen).not.toHaveBeenCalled();
  });
});
