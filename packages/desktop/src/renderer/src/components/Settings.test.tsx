// @vitest-environment jsdom
import type { WebhookSecretReveal } from "@omp-ui/core/webhook";
import type { McpTokenReveal } from "@omp-ui/core/mcp-endpoint";
import { STORED_THEMES_MAX, type ThemeSource } from "@omp-ui/core/theme";
import { sourceFromDraft, type SaveStoredThemeResult } from "@omp-ui/core/theme-file";
import {
  EMPTY_THEME_META,
  parseThemeDetails,
  type RepositoryThemeBackdropResult,
  type ThemeRepositoryAddResult,
  type ThemeRepositoryListingResult,
} from "@omp-ui/core/theme-repository-format";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSearchIndex, countProjectOverrides } from "./settings/search-index";
import type {
  McpServerEntry,
  AppUpdateState,
  AudioDeviceRole,
  AudioDevicesSnapshot,
  CouncilRosterView,
  ModelCatalogSnapshot,
  JudgeModelSnapshot,
  TtsModelSnapshot,
  MemoryOverview,
  OmpSettingValue,
  OmpSettingsSnapshot,
  OmpUpdateState,
  PlanFormat,
  ProjectScalarResult,
  ProjectSpendCapsResult,
  ProviderKeyStatus,
  ProviderOAuthState,
  ProviderOAuthStatus,
  ProviderSignOutResult,
  RemoteState,
  WebSearchProviderSnapshot,
} from "@omp-ui/core/types";
import { backendState, rpcTabState, tabInfo } from "../test/fixtures";
import type { SettingsPage } from "../store";
import { currentThemePreview } from "../lib/themes";

// The General page gates the audio-device row on the Electron shell (issue #855);
// the hoisted flag lets one suite opt in while every other test keeps jsdom's
// browser identity.
const platform = vi.hoisted(() => ({ electron: false }));
vi.mock("../lib/platform", () => ({
  get IS_ELECTRON() {
    return platform.electron;
  },
  IS_MAC: false,
  IS_WINDOWS: false,
}));

// The Providers page's terminal sign-in dialog (#1197) builds a real xterm;
// the terminal-login tests drive it through the store, so one shared mock
// (same shape as ShellDrawer.test.tsx) keeps every other test untouched.
vi.mock("@xterm/xterm", () => ({
  Terminal: class TerminalMock {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    open() {}
    loadAddon() {}
    onData() {
      return { dispose() {} };
    }
    write() {}
    refresh() {}
    reset() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FitAddonMock {
    fit() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class WebLinksAddonMock {} }));
vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class WebglAddonMock {
    onContextLoss() {}
    dispose() {}
  },
}));
class ResizeObserverStub {
  observe() {}
  disconnect() {}
}
(globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;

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

const emptyOmpSettings: OmpSettingsSnapshot = {
  entries: [],
  agentDir: null,
  projectConfigPath: null,
  error: null,
};

/** The Providers page's discovery answer when there is no omp binary. */
const emptyWebSearchProviders: WebSearchProviderSnapshot = {
  providers: [],
  discovered: false,
  error: "omp binary not found",
};

const idleRemote: RemoteState = {
  status: "stopped",
  enabled: false,
  bind: "localhost",
  port: 4677,
  token: "t",
  hasPassword: false,
  urls: [],
  tokenUrls: [],
  webBundleMissing: false,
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

// store.ts captures the preload bridge at module load, so install the mock
// before dynamically importing either the store or Settings.
const backendMock = {
  getState: vi.fn(),
  addProject: vi.fn(),
  browseDirectories: vi.fn(),
  removeProject: vi.fn(),
  setDefaultMode: vi.fn(),
  setDefaultAgentMode: vi.fn(async () => {}),
  listCompactionMethods: vi.fn(async () => ["remote", "soft"]),
  setDefaultCompactionMethod: vi.fn(async () => {}),
  setPlanFormat: vi.fn(async () => {}),
  setHibernateIdleMinutes: vi.fn(async () => {}),
  setStreamStallAbortSeconds: vi.fn(async () => {}),
  setAdvisorAutoReply: vi.fn(async () => {}),
  setStallAutoContinue: vi.fn(async () => {}),
  setDesktopNotifications: vi.fn(async () => {}),
  setDesktopNotificationSounds: vi.fn(async () => {}),
  setDefaultAdvisor: vi.fn(async () => {}),
  setDefaultAutoThinking: vi.fn(async () => {}),
  setSkipDeleteConfirmation: vi.fn(),
  setSkipTerminateConfirmation: vi.fn(),
  setExperimentsEnabled: vi.fn(async () => {}),
  setAutoresearchEnabled: vi.fn(async () => {}),
  setArtifactLibraryEnabled: vi.fn(async () => {}),
  setRoutinesEnabled: vi.fn(async () => {}),
  setRoutineSpendDefaults: vi.fn(async () => {}),
  setCouncilEnabled: vi.fn(async () => {}),
  // Empty roster: a mounted editor resolves its load and renders no member
  // rows, so the council page's switch stays the only role="switch" node.
  getCouncilRoster: vi.fn(async (): Promise<CouncilRosterView> => ({
    members: [],
    instructions: null,
    configWarnings: [],
    global: null,
    project: null,
    effective: [],
    trial: null,
    effectiveTrial: null,
  })),
  setCouncilRoster: vi.fn(async (): Promise<CouncilRosterView> => ({
    members: [],
    instructions: null,
    configWarnings: [],
    global: null,
    project: null,
    effective: [],
    trial: null,
    effectiveTrial: null,
  })),
  setAutoSettleMergedPullRequests: vi.fn(async () => {}),
  setSettledRetentionDays: vi.fn(async () => {}),
  setSettledRetentionNoticeSeen: vi.fn(async () => {}),
  setRemoteVsCodeEnabled: vi.fn(async () => {}),
  artifactList: vi.fn(async () => ({
    artifacts: [],
    nextCursor: null,
    libraryBytesUsed: 2048,
    totalCount: 3,
    pendingReviewCount: 0,
    pendingReviewPreview: [],
    origins: [],
  })),
  spawnSession: vi.fn(),
  switchMode: vi.fn(),
  deleteSession: vi.fn(async (tabId: string) => ({ deleted: [tabId], failed: [] })),
  deleteSessionPreview: vi.fn(async () => ({ descendants: [] })),
  forkSession: vi.fn(),
  setSessionAdvisor: vi.fn(),
  getAdvisorDefaults: vi.fn(),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  setSessionModel: vi.fn(),
  setSessionSnoozed: vi.fn(async () => {}),
  readPlanFile: vi.fn(),
  getBranchDiff: vi.fn(),
  ptyPasteImage: vi.fn(),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  rpcSend: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onRpcFrame: vi.fn(),
  onStateChanged: vi.fn(),
  toggleFavorite: vi.fn(),
  getOmpUpdateState: vi.fn(async () => idleOmpUpdate),
  checkOmpUpdate: vi.fn(),
  downloadOmpUpdate: vi.fn(),
  dismissOmpUpdate: vi.fn(),
  onOmpUpdateState: vi.fn(),
  getAppUpdateState: vi.fn(),
  checkAppUpdate: vi.fn(),
  downloadAppUpdate: vi.fn(),
  openAppUpdateReleaseNotes: vi.fn(),
  showAppUpdateDownload: vi.fn(),
  restartForAppUpdate: vi.fn(),
  setAppUpdateInstallOnQuit: vi.fn(),
  dismissAppUpdate: vi.fn(),
  onAppUpdateState: vi.fn(),
  // The GPU-process notice subscription (performance plan Phase 4).
  onGpuProcessCrashed: vi.fn(() => () => {}),
  setThemeId: vi.fn(async () => {}),
  setThemeMode: vi.fn(async () => {}),
  setLightThemeId: vi.fn(async () => {}),
  setDarkThemeId: vi.fn(async () => {}),
  importVsCodeTheme: vi.fn(),
  saveStoredTheme: vi.fn(),
  removeStoredTheme: vi.fn(async () => {}),
  addThemeRepository: vi.fn(async (): Promise<ThemeRepositoryAddResult> => ({ ok: false, message: "unmocked" })),
  removeThemeRepository: vi.fn(async () => {}),
  browseThemeRepository: vi.fn(
    async (): Promise<ThemeRepositoryListingResult> => ({ ok: false, message: "unmocked" }),
  ),
  installRepositoryTheme: vi.fn(
    async (): Promise<SaveStoredThemeResult> => ({ ok: false, reason: "invalid", message: "unmocked" }),
  ),
  previewRepositoryThemeBackdrop: vi.fn(
    async (): Promise<RepositoryThemeBackdropResult> => ({ ok: false, message: "unmocked" }),
  ),
  setStoredThemeMotion: vi.fn(async () => {}),
  setOfficialThemes: vi.fn(async () => {}),
  readThemeBackdrop: vi.fn(async (): Promise<{ mime: string; data: string } | null> => null),
  setFontFamilyId: vi.fn(async () => {}),
  setTranscriptWidth: vi.fn(async () => {}),
  setTranscriptStyle: vi.fn(async () => {}),
  setGlassChrome: vi.fn(async () => {}),
  setBackdropMotion: vi.fn(async () => {}),
  setThemeAgentAccess: vi.fn(async () => {}),
  setIssueAgentAccess: vi.fn(async () => {}),
  setSecretAgentAccess: vi.fn(async () => {}),
  setEditorAllowOutsideProject: vi.fn(async () => {}),
  setGlobalMcpServerEnabled: vi.fn(async () => {}),
  setProjectMcpServerOverride: vi.fn(async () => {}),
  getMcpServers: vi.fn(async () => ({ servers: [] as McpServerEntry[], errors: [] })),
  setKeybindings: vi.fn(async () => {}),
  setAppUpdateCheckOnLaunch: vi.fn(async () => {}),
  setAppUpdateTrain: vi.fn(async () => {}),
  setOmpUpdateCheckOnLaunch: vi.fn(async () => {}),
  setVaultNoteVoice: vi.fn(async () => {}),
  clearDismissedAppUpdate: vi.fn(async () => {}),
  clearDismissedOmpUpdate: vi.fn(async () => {}),
  setWindowChrome: vi.fn(async () => {}),
  readOmpSettings: vi.fn(async () => emptyOmpSettings),
  readProviderKeys: vi.fn(
    async (): Promise<{
      providers: ProviderKeyStatus[];
      configFileProviders: string[];
      encryptionAvailable: boolean;
      backend: string;
    }> => ({
      providers: [],
      configFileProviders: [],
      encryptionAvailable: false,
      backend: "none",
    }),
  ),
  readWebSearchProviders: vi.fn(async () => emptyWebSearchProviders),
  readSttModels: vi.fn(async () => ({ models: [], discovered: true, error: null })),
  readAudioDevices: vi.fn(async (): Promise<AudioDevicesSnapshot> => ({
    devices: [],
    currentInput: null,
    currentOutput: null,
    supported: false,
    error: "device selection is not yet supported on this platform",
  })),
  setAudioDevice: vi.fn(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async (_role: AudioDeviceRole, _id: string | null) => {},
  ),
  readJudgeModels: vi.fn(async (): Promise<JudgeModelSnapshot> => ({
    models: [],
    discovered: true,
    error: null,
  })),
  readTtsModels: vi.fn(async (): Promise<TtsModelSnapshot> => ({
    models: [],
    discovered: true,
    error: null,
  })),
  readChatModels: vi.fn(async (): Promise<ModelCatalogSnapshot> => ({
    models: [],
    discovered: true,
    error: null,
  })),
  setVoiceInputEnabled: vi.fn(async () => {}),
  setSttModel: vi.fn(async () => {}),
  memoryOverview: vi.fn(),
  detectVaults: vi.fn(async () => ({
    obsidianListFile: null,
    obsidianList: [],
    cliRegistered: false,
    uriHandler: false,
    rows: {},
  })),
  writeOmpSetting: vi.fn(async () => {}),
  getProjectSubagentModels: vi.fn(async () => ({ map: {}, layer: { shape: "absent" as const } })),
  setProjectSubagentModel: vi.fn(async () => {}),
  getProjectMaxConcurrency: vi.fn(
    async (): Promise<ProjectScalarResult> => ({ value: undefined, layer: { shape: "absent" } }),
  ),
  setProjectMaxConcurrency: vi.fn(async () => {}),
  getProjectSpendCaps: vi.fn(
    async (): Promise<ProjectSpendCapsResult> => ({
      warnCost: { value: undefined, layer: { shape: "absent" } },
      maxCost: { value: undefined, layer: { shape: "absent" } },
    }),
  ),
  setProjectSpendCap: vi.fn(async () => {}),
  resetOmpSetting: vi.fn(async () => {}),
  setSessionSubagentModels: vi.fn(async () => {}),
  setSessionApprovalMode: vi.fn(async () => {}),
  getProjectApprovalMode: vi.fn(
    async (): Promise<ProjectScalarResult> => ({ value: undefined, layer: { shape: "absent" } }),
  ),
  setProjectApprovalMode: vi.fn(async () => {}),
  refreshAgentRoster: vi.fn(async () => []),
  setSubagentModelInheritByDefault: vi.fn(async () => {}),
  getRemoteState: vi.fn(async () => idleRemote),
  setRemoteEnabled: vi.fn(async () => {}),
  setRemoteBind: vi.fn(async () => {}),
  setRemotePort: vi.fn(async () => {}),
  regenerateRemoteToken: vi.fn(async () => {}),
  setRemotePassword: vi.fn(async () => {}),
  clearRemotePassword: vi.fn(async () => {}),
  onRemoteState: vi.fn(),
  getWebhooksState: vi.fn(async () => ({ enabled: false, credentialStore: false, webhooks: [], deliveries: [] })),
  setWebhooksEnabled: vi.fn(async () => {}),
  createWebhook: vi.fn(async (): Promise<WebhookSecretReveal> => {
    throw new Error("createWebhook not mocked");
  }),
  updateWebhook: vi.fn(async () => {}),
  rotateWebhookSecret: vi.fn(async (): Promise<WebhookSecretReveal> => {
    throw new Error("rotateWebhookSecret not mocked");
  }),
  removeWebhook: vi.fn(async () => {}),
  clearWebhookDeliveries: vi.fn(async () => {}),
  onWebhooksState: vi.fn(),
  onRoutinesState: vi.fn(),
  onRemoteRoutinesState: vi.fn(),
  onFocusRoutine: vi.fn(),
  onSwarmEvent: vi.fn(),
  onRemoteSwarmEvent: vi.fn(),
  setSwarmDefaultSpendCapUsd: vi.fn(async () => {}),
  listSwarmActivity: vi.fn(async () => []),
  steerSwarm: vi.fn(async () => {}),
  getMcpEndpointState: vi.fn(async () => ({ enabled: false, clients: [], calls: [] })),
  setMcpEndpointEnabled: vi.fn(async () => {}),
  createMcpClient: vi.fn(async (): Promise<McpTokenReveal> => {
    throw new Error("createMcpClient not mocked");
  }),
  updateMcpClient: vi.fn(async () => {}),
  rotateMcpToken: vi.fn(async (): Promise<McpTokenReveal> => {
    throw new Error("rotateMcpToken not mocked");
  }),
  removeMcpClient: vi.fn(async () => {}),
  clearMcpCalls: vi.fn(async () => {}),
  onMcpEndpointState: vi.fn(),
  getProviderOAuthState: vi.fn(async () => idleProviderOAuth),
  onProviderOAuthState: vi.fn(),
  readProviderOAuth: vi.fn(async (): Promise<ProviderOAuthStatus[]> => []),
  startProviderOAuth: vi.fn(async () => {}),
  submitProviderOAuthInput: vi.fn(async () => {}),
  cancelProviderOAuth: vi.fn(async () => {}),
  signOutProviderOAuth: vi.fn(async (): Promise<ProviderSignOutResult> => ({ rows: [], remainingSource: null, signOutError: null })),
  // Console-drawer channels the terminal sign-in dialog rides (#1197).
  shellSpawn: vi.fn(async () => {}),
  shellWrite: vi.fn(),
  shellResize: vi.fn(),
  shellKill: vi.fn(),
};
Object.assign(window, { ompBackend: backendMock });

// Dynamic imports are required because store.ts captures the mocked preload bridge at module load.
const { useStore } = await import("../store");
const { Settings } = await import("./Settings");

function appUpdateState(patch: Partial<AppUpdateState>): AppUpdateState {
  return {
    status: "idle",
    currentVersion: "1.0.0",
    latestVersion: null,
    releaseUrl: "https://github.com/LankfordAI/omp-ui/releases/tag/v1.2.0",
    releaseName: null,
    format: "deb",
    progress: null,
    downloadedPath: null,
    installOnQuit: false,
    error: null,
    ...patch,
  };
}

let root: Root | null = null;

/** Async act flushes the mount-time readOmpSettings promise. */
async function renderSettings(): Promise<void> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(<Settings />);
  });
}

function seed(updates: {
  appUpdate?: AppUpdateState;
  ompUpdate?: OmpUpdateState;
}): void {
  useStore.setState({
    settingsPage: "updates",
    state: null,
    tabs: [],
    activeTabId: null,
    appUpdate: updates.appUpdate ?? appUpdateState({}),
    ompUpdate: updates.ompUpdate ?? idleOmpUpdate,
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
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
  });
}

afterEach(() => {
  vi.clearAllMocks();
  platform.electron = false;
  useStore.setState({ settingsTarget: null });
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  document.body.replaceChildren();
});

describe("Settings dialog semantics", () => {
  it("renders one dialog labelled by the Settings heading", async () => {
    seed({});
    await renderSettings();
    const dialogs = document.body.querySelectorAll<HTMLElement>('[role="dialog"]');
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0]?.getAttribute("aria-labelledby")).toBe("settings-title");
  });
});

describe("Settings Updates page (issue #89)", () => {
  it("offers only the checks when no update is on the table", async () => {
    seed({});
    await renderSettings();
    expect(buttonWithText("Download")).toBeNull();
    expect(buttonWithText("Update")).toBeNull();
    expect(buttonWithText("View release")).toBeNull();
    expect(buttonWithText("Restart now")).toBeNull();
    expect(buttonWithText("Show in folder")).toBeNull();
    expect(buttonWithText("Update now")).toBeNull();
  });

  it("reflects the update train and persists a switch to nightly", async () => {
    seed({});
    useStore.setState({ state: backendState({ appUpdateTrain: "stable" }) });
    await renderSettings();
    expect(buttonWithText("Stable")!.getAttribute("aria-pressed")).toBe("true");
    click(buttonWithText("Nightly")!);
    expect(backendMock.setAppUpdateTrain).toHaveBeenCalledWith("nightly");
  });

  it("reflects a persisted nightly train", async () => {
    seed({});
    useStore.setState({ state: backendState({ appUpdateTrain: "nightly" }) });
    await renderSettings();
    expect(buttonWithText("Nightly")!.getAttribute("aria-pressed")).toBe("true");
  });

  it("starts a deb/rpm/flatpak update download from the omp-ui panel", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "available",
        latestVersion: "1.2.0",
        format: "deb",
      }),
    });
    await renderSettings();
    click(buttonWithText("Download")!);
    expect(backendMock.downloadAppUpdate).toHaveBeenCalledTimes(1);
  });

  it.each(["appimage", "maczip"] as const)(
    "labels the omp-ui action Update on %s",
    async (format) => {
      seed({
        appUpdate: appUpdateState({
          status: "available",
          latestVersion: "1.2.0",
          format,
        }),
      });
      await renderSettings();
      expect(buttonWithText("Download")).toBeNull();
      click(buttonWithText("Update")!);
      expect(backendMock.downloadAppUpdate).toHaveBeenCalledTimes(1);
    },
  );

  it("falls back to View release when the package format is unknown", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "available",
        latestVersion: "1.2.0",
        format: "unknown",
      }),
    });
    await renderSettings();
    click(buttonWithText("View release")!);
    expect(backendMock.openAppUpdateReleaseNotes).toHaveBeenCalledTimes(1);
    expect(backendMock.downloadAppUpdate).not.toHaveBeenCalled();
  });

  it("offers View release when the feed's release is unreadable (issue #930)", async () => {
    seed({
      appUpdate: appUpdateState({ status: "error", error: { kind: "unreadable", message: "m" } }),
    });
    await renderSettings();
    click(buttonWithText("View release")!);
    expect(backendMock.openAppUpdateReleaseNotes).toHaveBeenCalledTimes(1);
    expect(backendMock.downloadAppUpdate).not.toHaveBeenCalled();
  });

  it("offers Restart now once an AppImage update is downloaded", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "downloaded",
        latestVersion: "1.2.0",
        format: "appimage",
      }),
    });
    await renderSettings();
    click(buttonWithText("Restart now")!);
    expect(backendMock.restartForAppUpdate).toHaveBeenCalledTimes(1);
  });

  it("offers Restart now once a macOS zip update is downloaded", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "downloaded",
        latestVersion: "1.2.0",
        format: "maczip",
      }),
    });
    await renderSettings();
    click(buttonWithText("Restart now")!);
    expect(backendMock.restartForAppUpdate).toHaveBeenCalledTimes(1);
  });

  it("shows an applying macOS update without actions and disables checks", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "installing",
        latestVersion: "1.2.0",
        format: "maczip",
      }),
    });
    await renderSettings();

    expect(document.body.textContent).toContain("Applying 1.2.0…");
    expect(buttonWithText("Restart now")).toBeNull();
    expect(buttonWithText("Install when I quit")).toBeNull();
    expect(buttonWithText("Check now")?.disabled).toBe(true);
  });

  it("offers Show in folder once an installer download finishes", async () => {
    seed({
      appUpdate: appUpdateState({
        status: "downloaded",
        latestVersion: "1.2.0",
        format: "deb",
        downloadedPath: "/downloads/omp-ui_1.2.0_amd64.deb",
      }),
    });
    await renderSettings();
    expect(buttonWithText("Restart now")).toBeNull();
    click(buttonWithText("Show in folder")!);
    expect(backendMock.showAppUpdateDownload).toHaveBeenCalledTimes(1);
  });

  it("offers Update now for an available omp update", async () => {
    seed({
      ompUpdate: {
        ...idleOmpUpdate,
        status: "available",
        installPath: "/managed/omp",
        installedVersion: "1.0.0",
        latestVersion: "1.2.0",
      },
    });
    await renderSettings();
    click(buttonWithText("Update now")!);
    expect(backendMock.downloadOmpUpdate).toHaveBeenCalledTimes(1);
  });

  it("renders a dash and Checking… instead of Not installed during an initial omp check", async () => {
    seed({
      ompUpdate: {
        ...idleOmpUpdate,
        status: "checking",
        installPath: null,
        installedVersion: null,
      },
    });
    await renderSettings();
    const heading = [...document.body.querySelectorAll("p")].find(
      (p) => p.textContent === "omp binary",
    );
    const lines = [...heading!.parentElement!.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual(["omp binary", "—", "Checking…"]);
    expect(document.body.textContent).not.toContain("Not installed");
  });

  it("renders Unknown version when an omp binary exists on disk without a readable version", async () => {
    seed({
      ompUpdate: {
        ...idleOmpUpdate,
        status: "idle",
        installPath: "/managed/omp",
        installedVersion: null,
      },
    });
    await renderSettings();
    const heading = [...document.body.querySelectorAll("p")].find(
      (p) => p.textContent === "omp binary",
    );
    const lines = [...heading!.parentElement!.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual(["omp binary", "Unknown version", "No check has run yet"]);
  });

  it("renders Not installed when omp is missing", async () => {
    seed({
      ompUpdate: {
        ...idleOmpUpdate,
        status: "missing",
        installPath: null,
        installedVersion: null,
        latestVersion: "19.4.0",
      },
    });
    await renderSettings();
    const heading = [...document.body.querySelectorAll("p")].find(
      (p) => p.textContent === "omp binary",
    );
    const lines = [...heading!.parentElement!.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual(["omp binary", "Not installed", "Not installed"]);
  });
});

describe("Settings General page plan format (issue #109)", () => {
  const seedGeneral = (planFormat: PlanFormat): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ planFormat }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  it("shows the configured format and persists a switch to markdown", async () => {
    seedGeneral("html");
    await renderSettings();
    expect(document.body.textContent).toContain("Plan format");
    expect(buttonWithText("HTML")!.getAttribute("aria-pressed")).toBe("true");
    expect(buttonWithText("Markdown")!.getAttribute("aria-pressed")).toBe(
      "false",
    );

    click(buttonWithText("Markdown")!);
    expect(backendMock.setPlanFormat).toHaveBeenCalledWith("md");
  });

  it("reflects a persisted markdown setting", async () => {
    seedGeneral("md");
    await renderSettings();
    expect(buttonWithText("Markdown")!.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(buttonWithText("HTML")!.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("Settings General page hibernate idle sessions (issue #246)", () => {
  const seedGeneral = (hibernateIdleMinutes: number): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ hibernateIdleMinutes }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  it("shows the persisted window and persists a change", async () => {
    seedGeneral(30);
    await renderSettings();
    expect(document.body.textContent).toContain("Hibernate idle sessions");
    expect(document.body.textContent).toContain("each project's most recently active session");
    expect(buttonWithText("30 min")!.getAttribute("aria-pressed")).toBe("true");
    expect(buttonWithText("1 hour")!.getAttribute("aria-pressed")).toBe("false");

    click(buttonWithText("1 hour")!);
    expect(backendMock.setHibernateIdleMinutes).toHaveBeenCalledWith(60);
  });

  it("reflects a persisted off setting", async () => {
    seedGeneral(0);
    await renderSettings();
    expect(buttonWithText("Off")!.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Settings General page stream-stall watchdog (issue #248)", () => {
  const seedGeneral = (streamStallAbortSeconds: number): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ streamStallAbortSeconds }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const watchdogButton = (label: string): HTMLButtonElement | undefined =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Stall watchdog"] [aria-pressed]',
      ),
    ].find((b) => b.textContent === label);

  it("shows the persisted window and persists a change", async () => {
    seedGeneral(600);
    await renderSettings();
    expect(document.body.textContent).toContain("Stream-stall watchdog");
    expect(watchdogButton("10 min")!.getAttribute("aria-pressed")).toBe("true");
    expect(watchdogButton("15 min")!.getAttribute("aria-pressed")).toBe("false");

    click(watchdogButton("15 min")!);
    expect(backendMock.setStreamStallAbortSeconds).toHaveBeenCalledWith(900);

    click(watchdogButton("3 min")!);
    expect(backendMock.setStreamStallAbortSeconds).toHaveBeenCalledWith(180);
  });

  it("reflects a persisted off setting", async () => {
    seedGeneral(0);
    await renderSettings();
    expect(watchdogButton("Off")?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Settings General page default agent mode (issue #143)", () => {
  it("shows Plan by default and persists Build", async () => {
    useStore.setState({
      settingsPage: "general",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();

    expect(buttonWithText("Plan")!.getAttribute("aria-pressed")).toBe("true");
    click(buttonWithText("Build")!);
    expect(backendMock.setDefaultAgentMode).toHaveBeenCalledWith("build");
  });
});

describe("Settings General page default compaction method (issue #275)", () => {
  const pickerButtons = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Default compaction method"] button',
    ),
  ];
  const labelOf = (button: HTMLButtonElement): string =>
    (button.children[0] as HTMLElement).textContent ?? "";

  it("lists every installed method with its description and persists selection and clear", async () => {
    backendMock.listCompactionMethods.mockResolvedValueOnce(["soft", "remote", "future"]);
    useStore.setState({
      settingsPage: "general",
      state: backendState({ defaultCompactionMethod: "soft" }),
      compactionMethods: { status: "unloaded" },
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    // Behavior only: order (default row first, then omp's published order),
    // the pressed row, and that an unknown id gets no invented description.
    expect(pickerButtons()).toHaveLength(4);
    // The persisted method is pressed; the unknown id "future" got the raw
    // label and no invented description (one child instead of two).
    expect(pickerButtons()[1].getAttribute("aria-pressed")).toBe("true");
    expect(labelOf(pickerButtons()[3])).toBe("future");
    expect(pickerButtons()[3].children).toHaveLength(1);
    // Known methods carry a description child; the unknown id gets none.
    expect(pickerButtons()[1].children).toHaveLength(2);
    click(pickerButtons()[0]);
    expect(backendMock.setDefaultCompactionMethod).toHaveBeenCalledWith(null);
    // Mirror what the real backend round-trip does, then pick another method.
    useStore.setState((s) => ({ state: { ...s.state!, defaultCompactionMethod: null } }));
    click(pickerButtons()[2]);
    expect(backendMock.setDefaultCompactionMethod).toHaveBeenCalledWith("remote");
  });

  it("shows an unavailable persisted value as a disabled, pressed row", async () => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ defaultCompactionMethod: "removed" }),
      compactionMethods: { status: "loaded", methods: ["remote"] },
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    const unavailable = pickerButtons().find((button) =>
      labelOf(button).includes("removed (unavailable)"),
    )!;
    expect(unavailable.disabled).toBe(true);
    expect(unavailable.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the omp-default row selectable when the method read fails", async () => {
    backendMock.listCompactionMethods.mockRejectedValueOnce(new Error("omp binary not found"));
    useStore.setState({
      settingsPage: "general",
      state: backendState({ defaultCompactionMethod: "soft" }),
      compactionMethods: { status: "unloaded" },
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    expect(pickerButtons()).toHaveLength(1);
    // The one row is the clear-the-override row (index 0 by construction).
    expect(pickerButtons()[0].getAttribute("aria-pressed")).toBe("false");
    expect(document.body.textContent).toContain("Methods unavailable: omp binary not found");
    click(pickerButtons()[0]);
    expect(backendMock.setDefaultCompactionMethod).toHaveBeenCalledWith(null);
  });
});

describe("Settings General page advisor auto-reply (issue #111)", () => {
  const seedAutoReply = (advisorAutoReply: boolean): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ advisorAutoReply }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const autoReplySwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Advisor auto-reply"]',
    ) as HTMLElement;

  it("shows the setting on and persists switching it off", async () => {
    seedAutoReply(true);
    await renderSettings();
    expect(autoReplySwitch().getAttribute("aria-checked")).toBe("true");
    click(autoReplySwitch());
    expect(backendMock.setAdvisorAutoReply).toHaveBeenCalledWith(false);
  });

  it("reflects a persisted off setting", async () => {
    seedAutoReply(false);
    await renderSettings();
    expect(autoReplySwitch().getAttribute("aria-checked")).toBe("false");
  });
});

describe("Settings General page stall auto-continue (issue #251)", () => {
  const seedAutoContinue = (stallAutoContinue: boolean): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ stallAutoContinue }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const autoContinueSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Stall auto-continue"]',
    ) as HTMLElement;

  it("shows the setting on and persists switching it off", async () => {
    seedAutoContinue(true);
    await renderSettings();
    expect(autoContinueSwitch().getAttribute("aria-checked")).toBe("true");
    click(autoContinueSwitch());
    expect(backendMock.setStallAutoContinue).toHaveBeenCalledWith(false);
  });

  it("reflects a persisted off setting", async () => {
    seedAutoContinue(false);
    await renderSettings();
    expect(autoContinueSwitch().getAttribute("aria-checked")).toBe("false");
  });
});

describe("Settings General page desktop notifications (issue #271)", () => {
  const seedNotifications = (desktopNotifications: boolean): void => {
    useStore.setState({
      settingsPage: "appearance",
      settingsTarget: {
        scope: "global",
        domain: "appearance",
        subTab: "notifications",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState({ desktopNotifications }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const notificationsSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Desktop notifications"]',
    ) as HTMLElement;

  it("shows the setting on and persists switching it off", async () => {
    seedNotifications(true);
    await renderSettings();
    expect(notificationsSwitch().getAttribute("aria-checked")).toBe("true");
    click(notificationsSwitch());
    expect(backendMock.setDesktopNotifications).toHaveBeenCalledWith(false);
  });

  it("reflects a persisted off setting", async () => {
    seedNotifications(false);
    await renderSettings();
    expect(notificationsSwitch().getAttribute("aria-checked")).toBe("false");
  });
});

describe("Settings General page desktop notification sounds", () => {
  const seedSounds = (desktopNotificationSounds: boolean): void => {
    useStore.setState({
      settingsPage: "appearance",
      settingsTarget: {
        scope: "global",
        domain: "appearance",
        subTab: "notifications",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState({ desktopNotificationSounds }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const soundsSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Desktop notification sounds"]',
    ) as HTMLElement;

  it("shows the setting on, persists switching it off, and offers the four cue previews", async () => {
    seedSounds(true);
    await renderSettings();
    expect(soundsSwitch().getAttribute("aria-checked")).toBe("true");
    const labels = new Set([...document.querySelectorAll("button")].map((b) => b.textContent));
    for (const label of ["Turn done", "Plan / Approval", "Attention", "Snooze return"]) {
      expect(labels.has(label)).toBe(true);
    }
    click(soundsSwitch());
    expect(backendMock.setDesktopNotificationSounds).toHaveBeenCalledWith(false);
  });

  it("reflects a persisted off setting", async () => {
    seedSounds(false);
    await renderSettings();
    expect(soundsSwitch().getAttribute("aria-checked")).toBe("false");
  });
});

describe("Settings General page default advisor (issue #174)", () => {
  const seedDefaultAdvisor = (defaultAdvisor: boolean): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ defaultAdvisor }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const defaultAdvisorSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Default advisor"]',
    ) as HTMLElement;

  it("shows the setting off and persists switching it on", async () => {
    seedDefaultAdvisor(false);
    await renderSettings();
    expect(defaultAdvisorSwitch().getAttribute("aria-checked")).toBe("false");
    click(defaultAdvisorSwitch());
    expect(backendMock.setDefaultAdvisor).toHaveBeenCalledWith(true);
  });

  it("reflects a persisted on setting", async () => {
    seedDefaultAdvisor(true);
    await renderSettings();
    expect(defaultAdvisorSwitch().getAttribute("aria-checked")).toBe("true");
  });
});

describe("Settings General page default auto thinking (issue #743)", () => {
  const seedAutoThinking = (defaultAutoThinking: boolean): void => {
    useStore.setState({
      settingsPage: "general",
      state: backendState({ defaultAutoThinking }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const autoThinkingSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Default auto thinking"]',
    ) as HTMLElement;

  it("shows the setting off and persists switching it on", async () => {
    seedAutoThinking(false);
    await renderSettings();
    expect(autoThinkingSwitch().getAttribute("aria-checked")).toBe("false");
    click(autoThinkingSwitch());
    expect(backendMock.setDefaultAutoThinking).toHaveBeenCalledWith(true);
  });

  it("reflects a persisted on setting and persists switching it off", async () => {
    seedAutoThinking(true);
    await renderSettings();
    expect(autoThinkingSwitch().getAttribute("aria-checked")).toBe("true");
    click(autoThinkingSwitch());
    expect(backendMock.setDefaultAutoThinking).toHaveBeenCalledWith(false);
  });
});
describe("Settings Experimental page (issues #571 and #739)", () => {
  const seedExperimental = (): void => {
    useStore.setState({
      settingsPage: "experimental",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const labSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Experiments lab (beta)"]',
    ) as HTMLElement;
  const autoresearchSwitch = (): HTMLElement =>
    document.querySelector(
      '[role="switch"][aria-label="Autoresearch bridge (beta)"]',
    ) as HTMLElement;

  it("lists Experimental in the nav", async () => {
    seedExperimental();
    await renderSettings();
    expect(buttonWithText("Experimental")).not.toBeNull();
  });

  it("shows the switch off and persists switching it on", async () => {
    seedExperimental();
    await renderSettings();
    expect(labSwitch().getAttribute("aria-checked")).toBe("false");
    click(labSwitch());
    expect(backendMock.setExperimentsEnabled).toHaveBeenCalledWith(true);
  });

  it("persists switching the autoresearch bridge on", async () => {
    seedExperimental();
    await renderSettings();
    expect(autoresearchSwitch().getAttribute("aria-checked")).toBe("false");
    click(autoresearchSwitch());
    expect(backendMock.setAutoresearchEnabled).toHaveBeenCalledWith(true);
  });

  it("no longer renders Artifact library on the Experimental page", async () => {
    seedExperimental();
    await renderSettings();
    expect(document.querySelector('[role="switch"][aria-label="Artifact library"]')).toBeNull();
  });

  it("no longer renders Swarm on the Experimental page and hosts it on Settings -> Swarm", async () => {
    seedExperimental();
    await renderSettings();
    expect(document.querySelector('[role="switch"][aria-label="Swarm orchestration (experimental)"]')).toBeNull();
    expect(buttonWithText("Council & Swarm")).not.toBeNull();

    act(() => {
      useStore.setState({
        settingsPage: "swarm",
        settingsTarget: null,
        state: backendState({ swarmEnabled: true, swarmDefaultSpendCapUsd: 15 }),
      });
    });
    const capInput = document.querySelector<HTMLInputElement>('input[aria-label="Default swarm spend cap (USD)"]');
    expect(capInput).not.toBeNull();
    expect(capInput!.value).toBe("15");

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(capInput!, "25.5");
      capInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      capInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(backendMock.setSwarmDefaultSpendCapUsd).toHaveBeenCalledWith(25.5);

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(capInput!, "0");
      capInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      capInput!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(backendMock.setSwarmDefaultSpendCapUsd).toHaveBeenCalledWith(null);
  });

  it("no longer renders Run scripts in HTML artifacts on the General page", async () => {
    useStore.setState({
      settingsPage: "general",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    expect(document.querySelector('[role="switch"][aria-label="Run scripts in HTML artifacts"]')).toBeNull();
  });

  it("persists artifact consent without an optimistic gate flip on Settings -> Artifacts and shows library footprint", async () => {
    useStore.setState({
      settingsPage: "artifacts",
      state: backendState({ artifactLibraryEnabled: false, htmlArtifactScripts: true }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    const control = document.querySelector<HTMLElement>('[role="switch"][aria-label="Artifact library"]')!;
    const scripts = document.querySelector<HTMLElement>('[role="switch"][aria-label="Run scripts in HTML artifacts"]')!;
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(scripts.getAttribute("aria-checked")).toBe("true");
    click(control);
    expect(backendMock.setArtifactLibraryEnabled).toHaveBeenCalledWith(true);
    expect(control.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      useStore.setState({ state: backendState({ artifactLibraryEnabled: true, htmlArtifactScripts: true }) });
    });
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(backendMock.artifactList).toHaveBeenCalledWith({ limit: 1 });
    expect(document.body.textContent).toContain("3 kept");
  });
  it("no longer renders the switch on the General page", async () => {
    useStore.setState({
      settingsPage: "general",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    expect(labSwitch()).toBeNull();
  });
});

describe("Settings Routines page (#1244)", () => {
  const seedRoutines = (): void => {
    useStore.setState({
      settingsPage: "routines",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  it("lists Routines & Artifacts under Capabilities", async () => {
    seedRoutines();
    await renderSettings();
    expect(buttonWithText("Routines & Artifacts")).not.toBeNull();
  });

  it("adds the Routines switch with no spend inputs while it is off", async () => {
    seedRoutines();
    await renderSettings();
    const control = document.querySelector<HTMLElement>('[role="switch"][aria-label="Routines"]')!;
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector('input[aria-label="Default routine spend warning (USD)"]')).toBeNull();
    click(control);
    expect(backendMock.setRoutinesEnabled).toHaveBeenCalledWith(true);
  });

  it("shows the $2 / $5 defaults while on and persists an edited cap", async () => {
    seedRoutines();
    act(() => useStore.setState({ state: backendState({ routinesEnabled: true }) }));
    await renderSettings();
    const warn = document.querySelector<HTMLInputElement>('input[aria-label="Default routine spend warning (USD)"]')!;
    const max = document.querySelector<HTMLInputElement>('input[aria-label="Default routine spend cap (USD)"]')!;
    expect(warn.value).toBe("2");
    expect(max.value).toBe("5");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(max, "7.5");
      max.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => max.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(backendMock.setRoutineSpendDefaults).toHaveBeenCalledWith({ warnUsd: 2, maxUsd: 7.5 });
  });
});

describe("Settings Council page (issue #1049)", () => {
  const seedCouncil = (): void => {
    useStore.setState({
      settingsPage: "council",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const councilSwitch = (): HTMLElement =>
    document.querySelector('[role="switch"][aria-label="Council"]') as HTMLElement;

  it("lists Council & Swarm under Capabilities", async () => {
    seedCouncil();
    await renderSettings();
    expect(buttonWithText("Council & Swarm")).not.toBeNull();
  });

  it("persists switching the council on", async () => {
    seedCouncil();
    await renderSettings();
    expect(councilSwitch().getAttribute("aria-checked")).toBe("false");
    click(councilSwitch());
    expect(backendMock.setCouncilEnabled).toHaveBeenCalledWith(true);
  });

  it("nests the global roster editor under the council switch once council is on", async () => {
    seedCouncil();
    await renderSettings();
    // Council off (the fixture seed): the editor is not mounted at all.
    expect(
      document.querySelector('[data-testid="council-roster-editor"]'),
    ).toBeNull();
    click(councilSwitch());
    expect(backendMock.setCouncilEnabled).toHaveBeenCalledWith(true);
    // Mirror what the real backend round-trip does: state echoes the flag,
    // and the same mount re-renders with the editor under the switch.
    await act(async () => {
      useStore.setState((s) => ({ state: { ...s.state!, councilEnabled: true } }));
    });
    await act(async () => {});
    expect(
      document.querySelector('[data-testid="council-roster-editor"]'),
    ).not.toBeNull();
    // Council & Swarm share the sub-tab, so the empty roster editor adds no
    // extra switches beyond the Council and Swarm top-level switches.
    expect(document.body.querySelectorAll('[role="switch"]')).toHaveLength(2);
  });
});

describe("Settings omp Providers group (issues #178 and #179)", () => {
  const timeouts = [
    {
      key: "providers.streamFirstEventTimeoutSeconds",
      type: "number" as const,
      description: "First event timeout",
      value: -1,
      globalValue: undefined,
      options: null,
      layer: "default" as const,
    },
    {
      key: "providers.streamIdleTimeoutSeconds",
      type: "number" as const,
      description: "Idle timeout",
      value: -1,
      globalValue: undefined,
      options: null,
      layer: "default" as const,
    },
  ];

  function seedOmp(snapshot: OmpSettingsSnapshot): void {
    backendMock.readOmpSettings.mockResolvedValue(snapshot);
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "models",
        subTab: "transport",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  it("renders guidance and omp's options, then writes nitro", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        {
          key: "providers.openrouterVariant",
          type: "enum",
          description: "OpenRouter routing variant",
          value: "auto",
          globalValue: undefined,
          options: ["auto", "nitro", "floor"],
          layer: "global",
        },
        ...timeouts,
      ],
    });
    await renderSettings();

    expect(document.body.textContent).toContain(
      "nitro variant prioritizes throughput",
    );
    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="providers.openrouterVariant"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual([
      "auto",
      "nitro",
      "floor",
    ]);
    await act(async () => {
      select.value = "nitro";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.openrouterVariant",
      "nitro",
    );
  });

  it("renders the textVerbosity row from omp's published enum options (#1063)", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        {
          key: "textVerbosity",
          type: "enum",
          description: "Verbosity of text responses",
          value: "low",
          globalValue: undefined,
          options: ["low", "medium", "high"],
          layer: "default",
        },
        ...timeouts,
      ],
    });
    await renderSettings();

    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="textVerbosity"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);
    // The row's hint is omp-ui's copy, not the installed binary's wording:
    // it must name the flipped default and the restart timing.
    expect(document.body.textContent).toContain("flipped the default to low");
    expect(document.body.textContent).toContain(
      "sessions started afterwards",
    );
    await act(async () => {
      select.value = "medium";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "textVerbosity",
      "medium",
    );
  });

  it("renders the Responses WebSockets switch with omp-ui's load-bearing copy (#1068)", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        {
          key: "providers.openaiResponsesWebsockets",
          type: "boolean",
          description:
            "Opt in for catalog-supported standard Responses models; model or request false disables it",
          value: false,
          globalValue: undefined,
          options: null,
          layer: "default",
        },
        ...timeouts,
      ],
    });
    await renderSettings();

    const toggle = document.querySelector<HTMLElement>(
      'button[role="switch"][aria-label="providers.openaiResponsesWebsockets"]',
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // The hint is omp-ui's copy, not the installed binary's wording: it must
    // distinguish transport from the openaiLiveSteering row above and carry
    // the restart timing.
    expect(document.body.textContent).toContain("not live steering");
    expect(document.body.textContent).toContain(
      "falling back to HTTP/SSE automatically",
    );
    expect(document.body.textContent).toContain(
      "sessions started afterwards",
    );

    click(toggle);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.openaiResponsesWebsockets",
      true,
    );
  });

  it("omits the routing row when omp does not publish the key", async () => {
    seedOmp({ ...emptyOmpSettings, entries: timeouts });
    await renderSettings();
    expect(
      document.querySelector(
        'select[aria-label="providers.openrouterVariant"]',
      ),
    ).toBeNull();
    expect(document.body.textContent).not.toContain(
      "providers.openrouterVariant",
    );
    expect(document.body.textContent).not.toContain("textVerbosity");
    expect(document.body.textContent).not.toContain(
      "providers.openaiResponsesWebsockets",
    );
  });

  it("opens the global capabilities viewer without a focused session", async () => {
    seedOmp(emptyOmpSettings);
    useStore.getState().openSettings("safety", "runtime");
    await renderSettings();
    const globalBtn = buttonWithText("Global MCP servers…");
    const projectBtn = buttonWithText("Session capabilities");
    expect(globalBtn).not.toBeNull();
    expect(globalBtn!.disabled).toBe(false);
    expect(projectBtn!.disabled).toBe(true);

    click(globalBtn!);
    const viewer = useStore.getState().capabilitiesViewer;
    expect(viewer?.scopeCwd).toBeNull();
    expect(viewer?.section).toBe("mcp");
    expect(useStore.getState().settingsPage).toBeNull();
  });
});

describe("Settings omp Tools group (issue #1069)", () => {
  function seedTools(options: string[] | null): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: options === null ? [] : [{
        key: "edit.mode",
        type: "enum",
        description: "Edit tool dialect",
        value: options[0],
        globalValue: undefined,
        options,
        layer: "default",
      }],
    });
    useStore.setState({
      settingsPage: "omp",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const field = (): HTMLSelectElement =>
    document.querySelector<HTMLSelectElement>('select[aria-label="edit.mode"]')!;

  it("renders published choices with the safety and receipt caveats", async () => {
    seedTools(["hashline", "none"]);
    await renderSettings();

    expect([...field().options].map((option) => option.value)).toEqual([
      "hashline", "none",
    ]);
    for (const phrase of [
      "none removes only the edit tool",
      "bash stays available and is force-enabled even when bash.enabled is off",
      "not a read-only or safety mode",
      "whole-file rewrites via write carry no structured diff",
      "change receipts and diff cards degrade",
      "review depends on later repository diffs",
      "sessions started afterwards",
    ]) {
      expect(document.body.textContent).toContain(phrase);
    }
    await act(async () => {
      field().value = "none";
      field().dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("edit.mode", "none");
  });

  it("does not invent none for an older binary's published option set", async () => {
    seedTools(["hashline", "patch"]);
    await renderSettings();
    expect([...field().options].map((option) => option.value)).toEqual([
      "hashline", "patch",
    ]);
  });

  it("omits edit.mode when the binary does not publish it", async () => {
    seedTools(null);
    await renderSettings();
    expect(field()).toBeNull();
    expect(document.body.textContent).not.toContain("edit.mode");
  });

  it("commits and clears edit.magic.model when published and omits it when absent (#1273)", async () => {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: [
        {
          key: "edit.mode",
          type: "enum",
          description: "Edit tool dialect",
          value: "magic",
          globalValue: "magic",
          options: ["hashline", "magic", "none"],
          layer: "global",
        },
        {
          key: "edit.magic.model",
          type: "string",
          description: "Model selector or role alias for magic mode, empty = smol role",
          value: "@slow",
          globalValue: "@slow",
          options: null,
          layer: "global",
        },
      ],
    });
    useStore.setState({
      settingsPage: "omp",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();

    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="edit.magic.model"]',
    )!;
    expect(input).not.toBeNull();
    expect(input.value).toBe("@slow");
    expect(document.body.textContent).toContain("edit.magic.model row (empty = the smol role)");

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("edit.magic.model", "");
  });

  it("commits and clears binja.installDir when published (#1275)", async () => {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: [
        {
          key: "disassembler.backend",
          type: "enum",
          description: "Disassembler backend",
          value: "binja",
          globalValue: "binja",
          options: ["auto", "ghidra", "ida", "binja", "none"],
          layer: "global",
        },
        {
          key: "binja.installDir",
          type: "string",
          description: "Directory containing the Binary Ninja core library; empty auto-detects",
          value: "/opt/binja",
          globalValue: "/opt/binja",
          options: null,
          layer: "global",
        },
      ],
    });
    useStore.setState({
      settingsPage: "omp",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();

    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="binja.installDir"]',
    )!;
    expect(input).not.toBeNull();
    expect(input.value).toBe("/opt/binja");

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("binja.installDir", "");
  });
});

describe("Settings omp Subagents group (issue #1067)", () => {
  const taskFileEntry = (): OmpSettingsSnapshot["entries"][number] => ({
    key: "task.file",
    type: "boolean",
    description: "Let the task tool read subagent instructions from a file",
    value: false,
    globalValue: undefined,
    options: null,
    layer: "default",
  });

  function seedSubagents(workerThreadsEntry: boolean): void {
    const entries = [taskFileEntry()];
    if (workerThreadsEntry) {
      entries.push({
        key: "task.workerThreads",
        type: "number",
        description: "Maximum worker threads for subagents",
        value: 4,
        globalValue: undefined,
        options: null,
        layer: "default",
      });
    }
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries,
    });
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "models",
        subTab: "roles",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const field = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="task.workerThreads"]',
    )!;

  async function commitNumber(value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(field(), value);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  it("renders the workerThreads row with omp-ui's load-bearing copy (#1067)", async () => {
    seedSubagents(true);
    await renderSettings();

    expect(field().value).toBe("4");
    // The hint is omp-ui's copy, not the installed binary's wording: it must
    // say the row caps worker THREADS (not concurrent agents) and that 0 is
    // main-thread-only, with the restart timing.
    expect(document.body.textContent).toContain("worker THREADS");
    expect(document.body.textContent).toContain(
      "not how many subagents may run at once",
    );
    expect(document.body.textContent).toContain(
      "does not mean unlimited",
    );
    expect(document.body.textContent).toContain(
      "sessions started afterwards",
    );

    await commitNumber("0");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "task.workerThreads",
      0,
    );
  });

  it("omits the workerThreads row when omp predates the key (#1067)", async () => {
    seedSubagents(false);
    await renderSettings();
    expect(field()).toBeNull();
    expect(document.body.textContent).not.toContain("task.workerThreads");
    // The group itself survives on task.file alone.
    expect(document.body.textContent).toContain("task.file");
  });
});

describe("Settings omp Live voice group (issue #802)", () => {
  function seedOmp(snapshot: OmpSettingsSnapshot): void {
    backendMock.readOmpSettings.mockResolvedValue(snapshot);
    useStore.setState({
      settingsPage: "appearance",
      settingsTarget: {
        scope: "global",
        domain: "appearance",
        subTab: "notifications",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  it("renders the timbre select and writes the chosen voice", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        {
          key: "live.voice",
          type: "enum" as const,
          description: "Voice used by Codex-backed realtime voice sessions",
          value: "sol",
          globalValue: undefined,
          options: [
            "arbor",
            "breeze",
            "cove",
            "ember",
            "juniper",
            "maple",
            "sol",
            "spruce",
            "vale",
          ],
          layer: "default" as const,
        },
      ],
    });
    await renderSettings();

    expect(document.body.textContent).toContain("Live voice");
    expect(document.body.textContent).toContain(
      "Voice used by Codex-backed realtime voice sessions",
    );
    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="live.voice"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual([
      "arbor",
      "breeze",
      "cove",
      "ember",
      "juniper",
      "maple",
      "sol",
      "spruce",
      "vale",
    ]);
    expect(select.value).toBe("sol");
    await act(async () => {
      select.value = "juniper";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "live.voice",
      "juniper",
    );
  });

  it("plays a bundled sample per voice and stops the previous clip (issue #813)", async () => {
    // jsdom's media element resolves nothing: stub playback so the toggle's
    // state machine is observable.
    const played: { src: string }[] = [];
    let paused = 0;
    const playSpy = vi
      .spyOn(window.HTMLMediaElement.prototype, "play")
      .mockImplementation(function (this: HTMLAudioElement) {
        played.push({ src: this.src });
        return Promise.resolve();
      });
    const pauseSpy = vi
      .spyOn(window.HTMLMediaElement.prototype, "pause")
      .mockImplementation(() => {
        paused += 1;
      });
    try {
      seedOmp({
        ...emptyOmpSettings,
        entries: [
          {
            key: "live.voice",
            type: "enum" as const,
            description: "",
            value: "sol",
            globalValue: undefined,
            options: ["arbor", "sol", "willow"],
            layer: "default" as const,
          },
        ],
      });
      await renderSettings();

      // Bundled voices get a button; an omp voice with no sample does not.
      const arbor = buttonWithText("▶ arbor");
      const sol = buttonWithText("▶ sol");
      expect(arbor).not.toBeNull();
      expect(sol).not.toBeNull();
      expect(buttonWithText("▶ willow")).toBeNull();

      click(arbor!);
      expect(played).toHaveLength(1);
      expect(played[0]!.src).toContain("arbor");
      // The button flips to its stop state while the clip runs.
      expect(buttonWithText("■ arbor")).not.toBeNull();

      // A second voice stops the first clip and starts its own.
      click(buttonWithText("■ arbor")!);
      expect(paused).toBeGreaterThan(0);
      expect(buttonWithText("▶ arbor")).not.toBeNull();

      click(sol!);
      expect(played).toHaveLength(2);
      expect(played[1]!.src).toContain("sol");
      expect(buttonWithText("▶ sol")).toBeNull();
      expect(buttonWithText("■ sol")).not.toBeNull();
    } finally {
      playSpy.mockRestore();
      pauseSpy.mockRestore();
    }
  });

  function voiceEntry(): OmpSettingsSnapshot["entries"][number] {
    return {
      key: "live.voice",
      type: "enum" as const,
      description: "Voice used by Codex-backed realtime voice sessions",
      value: "sol",
      globalValue: undefined,
      options: ["arbor", "sol"],
      layer: "default" as const,
    };
  }

  const speedEntry = (key: string): OmpSettingsSnapshot["entries"][number] => ({
    key,
    type: "number" as const,
    description: `Speaking rate for ${key}`,
    value: 1,
    globalValue: undefined,
    options: null,
    layer: "default" as const,
  });

  async function commitSpeed(label: string, value: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`,
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("renders the speech speed rows and commits a typed rate (issue #836)", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        voiceEntry(),
        speedEntry("speech.speed"),
        speedEntry("tts.localSpeed"),
      ],
    });
    await renderSettings();

    const speech = document.querySelector<HTMLInputElement>(
      'input[aria-label="speech.speed"]',
    );
    const local = document.querySelector<HTMLInputElement>(
      'input[aria-label="tts.localSpeed"]',
    );
    expect(speech).not.toBeNull();
    expect(local).not.toBeNull();
    expect(speech!.value).toBe("1");
    expect(local!.value).toBe("1");
    expect(document.body.textContent).toContain("Live voice");

    await commitSpeed("speech.speed", "1.2");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("speech.speed", 1.2);
  });

  it("clamps the typed speed to omp's Phonon range (issue #1198)", async () => {
    seedOmp({
      ...emptyOmpSettings,
      entries: [
        voiceEntry(),
        speedEntry("speech.speed"),
        speedEntry("tts.localSpeed"),
      ],
    });
    await renderSettings();

    await commitSpeed("tts.localSpeed", "9");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tts.localSpeed", 1.3);

    backendMock.writeOmpSetting.mockClear();
    await commitSpeed("tts.localSpeed", "0.1");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tts.localSpeed", 0.8);
  });

  it("omits only the speed rows on an omp that predates the keys (issue #836)", async () => {
    seedOmp({ ...emptyOmpSettings, entries: [voiceEntry()] });
    await renderSettings();

    expect(document.querySelector('input[aria-label="speech.speed"]')).toBeNull();
    expect(document.querySelector('input[aria-label="tts.localSpeed"]')).toBeNull();
    expect(
      document.querySelector('select[aria-label="live.voice"]'),
    ).not.toBeNull();
  });

  it("omits the section when omp does not publish the key", async () => {
    seedOmp(emptyOmpSettings);
    await renderSettings();
    expect(
      document.querySelector('select[aria-label="live.voice"]'),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("Live voice");
  });
});

describe("Settings omp Python section (issue #671)", () => {
  const pythonEntries = (): OmpSettingsSnapshot["entries"] => [
    {
      key: "python.interpreter",
      type: "string",
      description: "Optional path to an exact Python executable.",
      value: "",
      globalValue: undefined,
      options: null,
      layer: "default",
    },
    {
      key: "python.kernelMode",
      type: "enum",
      description: "Keep the IPython kernel alive across eval calls or start fresh each time",
      value: "session",
      globalValue: undefined,
      options: ["session", "per-call"],
      layer: "global",
    },
  ];

  function seedPython(entries: OmpSettingsSnapshot["entries"]): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries });
    useStore.setState({
      settingsPage: "omp",
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  async function commitInterpreter(value: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="python.interpreter"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("renders the section, writes kernelMode, and commits an interpreter path", async () => {
    seedPython(pythonEntries());
    await renderSettings();

    expect(document.body.textContent).toContain("Python");
    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="python.kernelMode"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual(["session", "per-call"]);
    await act(async () => {
      select.value = "per-call";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("python.kernelMode", "per-call");

    await commitInterpreter("/usr/bin/python3");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "python.interpreter",
      "/usr/bin/python3",
    );
  });

  it("clearing the interpreter commits the auto-detect sentinel", async () => {
    seedPython([
      {
        ...pythonEntries()[0]!,
        value: "/opt/py",
        globalValue: "/opt/py",
        layer: "global" as const,
      },
      pythonEntries()[1]!,
    ]);
    await renderSettings();
    await commitInterpreter("");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("python.interpreter", "");
  });

  it("renders no Python rows on an omp that predates the keys", async () => {
    seedPython([]);
    await renderSettings();
    expect(
      document.querySelector('input[aria-label="python.interpreter"]'),
    ).toBeNull();
    expect(
      document.querySelector('select[aria-label="python.kernelMode"]'),
    ).toBeNull();
  });
});

describe("Settings Memory page (issue #213)", () => {
  const memoryEntries: OmpSettingsSnapshot["entries"] = [
    {
      key: "memory.backend",
      type: "enum",
      description: "Memory backend",
      value: "mnemopi",
      globalValue: undefined,
      options: ["off", "mnemopi"],
      layer: "global",
    },
    {
      key: "mnemopi.scoping",
      type: "enum",
      description: "Bank scoping",
      value: "per-project-tagged",
      globalValue: undefined,
      options: ["global", "per-project", "per-project-tagged"],
      layer: "project",
    },
    {
      key: "mnemopi.autoRecall",
      type: "boolean",
      description: "Recall automatically",
      value: true,
      globalValue: undefined,
      options: null,
      layer: "global",
    },
    {
      key: "mnemopi.autoRetain",
      type: "boolean",
      description: "Retain automatically",
      value: true,
      globalValue: undefined,
      options: null,
      layer: "project",
    },
    {
      key: "mnemopi.noEmbeddings",
      type: "boolean",
      description: "Disable embeddings",
      value: false,
      globalValue: undefined,
      options: null,
      layer: "global",
    },
    {
      key: "mnemopi.denseMinCosine",
      type: "number",
      description: "",
      value: 0.5,
      globalValue: 0.5,
      options: null,
      layer: "global",
    },
    {
      key: "autolearn.enabled",
      type: "boolean",
      description: "Auto-learn skills",
      value: true,
      globalValue: undefined,
      options: null,
      layer: "project",
    },
  ];

  const overview: MemoryOverview = {
    backend: "mnemopi",
    scoping: "per-project-tagged",
    hindsightGlobalScope: null,
    baseDir: "/home/a/.omp/memory",
    global: {
      bank: "global",
      dbPath: "/home/a/.omp/memory/global/db.sqlite",
      exists: true,
      sizeBytes: 1024,
      workingCount: 2,
      episodicCount: 3,
      lastWrite: null,
    },
    project: {
      bank: "project-abc",
      dbPath: "/home/a/.omp/memory/project-abc/db.sqlite",
      exists: false,
      sizeBytes: 0,
      workingCount: 0,
      episodicCount: 0,
      lastWrite: null,
    },
    error: null,
  };

  function seedMemory(focused = true): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      agentDir: "/home/a/.omp",
      entries: memoryEntries,
    });
    backendMock.memoryOverview.mockResolvedValue(overview);
    const tab = tabInfo();
    useStore.setState({
      settingsPage: "memory",
      state: backendState(),
      tabs: focused ? [tab] : [],
      activeTabId: focused ? tab.tabId : null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  it("relocates all seven controls from omp and preserves layer badges", async () => {
    seedMemory();
    await renderSettings();

    expect(buttonWithText("Memory & Vault")?.getAttribute("aria-current")).toBe("page");
    for (const entry of memoryEntries) {
      expect(document.querySelector(`[aria-label="${entry.key}"]`)).not.toBeNull();
    }
    expect(document.body.textContent).toContain("global");
    expect(document.body.textContent).toContain("project");

    click(buttonWithText("Tools & Safety")!);
    for (const entry of memoryEntries) {
      expect(document.querySelector(`[aria-label="${entry.key}"]`)).toBeNull();
    }
  });

  it("shows the focused project's resolved bank paths and states", async () => {
    seedMemory();
    await renderSettings();

    expect(backendMock.memoryOverview).toHaveBeenCalledWith("/project");
    expect(document.body.textContent).toContain("mnemopi");
    expect(document.body.textContent).toContain("per-project-tagged");
    expect(document.body.textContent).toContain("/home/a/.omp/memory");
    expect(document.body.textContent).toContain("/home/a/.omp/memory/global/db.sqlite");
    expect(document.body.textContent).toContain("/home/a/.omp/memory/project-abc/db.sqlite");
    expect(document.body.textContent).toContain("Exists");
    expect(document.body.textContent).toContain("Not created");
    // mnemopi has its own scoping story; the hindsight global-scope chip stays hidden.
    expect(document.body.textContent).not.toContain("Global scope on");
    expect(document.body.textContent).not.toContain("Global scope off");
  });

  it("surfaces the effective hindsight global scope on the overview (issue #1033)", async () => {
    seedMemory();
    backendMock.memoryOverview.mockResolvedValue({
      ...overview,
      backend: "hindsight",
      scoping: "per-project-tagged",
      hindsightGlobalScope: true,
    });
    await renderSettings();

    expect(document.body.textContent).toContain("hindsight");
    expect(document.body.textContent).toContain("Global scope on");
    expect(document.body.textContent).not.toContain("Global scope off");
  });

  it("shows global scope off when hindsight's gate is closed (issue #1033)", async () => {
    seedMemory();
    backendMock.memoryOverview.mockResolvedValue({
      ...overview,
      backend: "hindsight",
      scoping: "per-project-tagged",
      hindsightGlobalScope: false,
    });
    await renderSettings();

    expect(document.body.textContent).toContain("Global scope off");
    expect(document.body.textContent).not.toContain("Global scope on");
  });

  it("writes through the existing path, then refreshes settings and overview", async () => {
    seedMemory();
    await renderSettings();
    const toggle = document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="mnemopi.autoRecall"]',
    )!;

    await act(async () => click(toggle));

    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "mnemopi.autoRecall",
      false,
    );
    expect(backendMock.readOmpSettings).toHaveBeenCalledTimes(2);
    expect(backendMock.memoryOverview).toHaveBeenCalledTimes(2);
  });

  it("commits a typed dense-min cosine threshold", async () => {
    seedMemory();
    await renderSettings();

    expect(document.body.textContent).toContain("MNEMOPI_DENSE_MIN_COSINE");
    expect(document.body.textContent).toContain("Qwen3");

    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="mnemopi.denseMinCosine"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("0.5");

    // Number rows commit on Enter through CommitField, like the Sharpshooter row.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "0.6");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "mnemopi.denseMinCosine",
      0.6,
    );
  });

  it("keeps controls usable without a focused tab and skips overview IPC", async () => {
    seedMemory(false);
    await renderSettings();

    expect(backendMock.memoryOverview).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Focus a session tab to inspect its resolved backend and bank locations.",
    );
    expect(
      document.querySelector('[role="switch"][aria-label="mnemopi.autoRecall"]'),
    ).not.toBeNull();
  });
});

describe("Settings Remote page password row", () => {
  function seedRemote(patch: Partial<RemoteState>): void {
    useStore.setState({
      settingsPage: "remote",
      state: null,
      tabs: [],
      activeTabId: null,
      remote: {
        ...idleRemote,
        enabled: true,
        status: "listening",
        urls: ["http://127.0.0.1:4677/"],
        tokenUrls: ["http://127.0.0.1:4677/?t=t"],
        port: 4677,
        ...patch,
      },
    });
  }

  function passwordInput(): HTMLInputElement {
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Remote access password"]',
    );
    expect(input).not.toBeNull();
    return input!;
  }

  async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("saves a typed password with Enter", async () => {
    seedRemote({ hasPassword: false });
    await renderSettings();

    click(buttonWithText("Set password")!);
    await typeInto(passwordInput(), "correct-horse-battery");
    await act(async () => {
      passwordInput().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    expect(backendMock.setRemotePassword).toHaveBeenCalledTimes(1);
    expect(backendMock.setRemotePassword).toHaveBeenCalledWith("correct-horse-battery");
  });

  it("clears the password when asked", async () => {
    seedRemote({ hasPassword: true });
    await renderSettings();

    expect(document.body.textContent).toContain("Password set");
    click(buttonWithText("Clear")!);
    await act(async () => {});

    expect(backendMock.clearRemotePassword).toHaveBeenCalledTimes(1);
  });
});
describe("Settings page footer dispatch (issue #300)", () => {
  const cases: ReadonlyArray<{ page: SettingsPage; marker: string | null }> = [
    { page: "general", marker: "Default session and agent modes apply to new sessions" },
    { page: "appearance", marker: null },
    { page: "updates", marker: "Downloads always need a click." },
    { page: "remote", marker: "Changing anything here restarts only the server" },
    { page: "webhooks", marker: null },
    { page: "remote-instances", marker: "Joined machines belong to your personal fleet" },
    { page: "providers", marker: "omp reads credentials from the environment" },
    { page: "memory", marker: "Memory configuration applies to sessions started after the change" },
    { page: "knowledge-vault", marker: null },
    { page: "omp", marker: "omp binds model roles and the advisor at process start" },
    { page: "council", marker: "a running session keeps the council it launched with" },
    { page: "experimental", marker: "Applies to sessions started afterwards" },
    { page: "about", marker: "Downloads always need a click." },
  ];
  for (const { page, marker } of cases) {
    it(`${page} renders its own footer`, async () => {
      useStore.setState({
        settingsPage: page,
        settingsTarget: null,
        state: backendState(),
        tabs: [],
        activeTabId: null,
      });
      await renderSettings();
      const footer = document.body.querySelector("footer");
      if (marker === null) expect(footer).toBeNull();
      else expect(footer?.textContent).toContain(marker);
    });
  }

  it("remote footer copy keeps the mono origin token intact (issue #581)", async () => {
    useStore.setState({ settingsPage: "remote", state: backendState(), tabs: [], activeTabId: null });
    await renderSettings();
    const footer = document.body.querySelector("footer")?.textContent ?? "";
    expect(footer).toContain(" Changing anything here restarts only the server; sessions keep running.");
    // \x3c and \x3e are the angle brackets: the mono origin token must survive the fragment split.
    expect(footer).toMatch(/http:\/\/\x3clan-ip\x3e/);
  });

  it("advanced lists in the nav and offers the bundle export (issue #413)", async () => {
    useStore.setState({
      settingsPage: "advanced",
      settingsTarget: null,
      state: backendState(),
      tabs: [],
      activeTabId: null,
      diagnosticsDialogOpen: false,
    });
    await renderSettings();
    const navText = document.querySelector("nav")?.textContent ?? "";
    expect(navText).toContain("System & Privacy");
    expect(buttonWithText("Advanced")?.getAttribute("aria-selected")).toBe("true");
    expect(document.body.textContent).toContain("Diagnostic bundle");
    const action = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export diagnostic bundle"),
    )!;
    click(action);
    await act(async () => {});
    expect(useStore.getState().diagnosticsDialogOpen).toBe(true);
  });
});

const themeCard = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${name} theme"]`)!;
const previewButton = (name: string): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="Preview theme ${name}"]`)!;
const previewDialog = (name: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[role="dialog"][aria-label="Preview: ${name}"]`);
const openDisplayTab = (): void => click(document.getElementById("settings-subtab-appearance-display")!);
const chooseShow = async (value: string): Promise<void> => {
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Show"]')!;
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const openNewTheme = (): void => {
  click(buttonWithText("New")!);
  click([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === "New theme")!);
};

describe("Settings Appearance page font family (issue #315)", () => {
  const seedAppearance = (fontFamilyId: string): void => {
    useStore.setState({
      settingsPage: "appearance",
      state: backendState({ fontFamilyId }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const fontCard = (id: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(
      `button[aria-label="${id} font family"]`,
    )!;

  it("shows the persisted family and persists a switch to Ubuntu", async () => {
    seedAppearance("default");
    await renderSettings();
    openDisplayTab();
    expect(document.body.textContent).toContain("Font family");
    expect(fontCard("Default").getAttribute("aria-pressed")).toBe("true");
    expect(fontCard("Ubuntu").getAttribute("aria-pressed")).toBe("false");

    click(fontCard("Ubuntu"));
    expect(backendMock.setFontFamilyId).toHaveBeenCalledWith("ubuntu");
    expect(document.documentElement.style.getPropertyValue("--font-sans")).toContain("Ubuntu");
    expect(document.documentElement.style.getPropertyValue("--font-mono")).toContain("Ubuntu Mono");
  });

  it("reflects a persisted ubuntu setting", async () => {
    seedAppearance("ubuntu");
    await renderSettings();
    openDisplayTab();
    expect(fontCard("Ubuntu").getAttribute("aria-pressed")).toBe("true");
    expect(fontCard("Default").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("Settings Providers page subscriptions (issue #368)", () => {
  const keyRow: ProviderKeyStatus = {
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
  };

  const seedProviders = (
    rows: ProviderOAuthStatus[],
    keyRows: ProviderKeyStatus[] = [keyRow],
    configProviders: string[] = [],
  ): void => {
    backendMock.readProviderOAuth.mockResolvedValueOnce(rows);
    backendMock.readProviderKeys.mockResolvedValueOnce({
      providers: keyRows,
      configFileProviders: configProviders,
      encryptionAvailable: false,
      backend: "none",
    });
    useStore.setState({
      settingsPage: "providers",
      state: null,
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
      // A previous test's flow phase keeps every sign-in button disabled; the
      // rows only show their real actions from an idle flow.
      providerOAuth: {
        providerId: null,
        phase: "idle",
        url: null,
        instructions: null,
        prompt: null,
        error: null,
      },
      // Terminal sign-ins key their exit state by the synthetic PTY id
      // (#1197); a previous test's exit must not close this one's dialog.
      shellExited: {},
    });
  };

  const credential = {
    credentialId: 11,
    provider: "openai-codex",
    label: "me@example.com (Org)",
    detail: "Codex subscription",
    type: "oauth" as const,
    active: true,
  };

  const oauthRow = (
    patch: Partial<ProviderOAuthStatus> = {},
  ): ProviderOAuthStatus => ({
    id: "openai-codex",
    providerId: "openai-codex",
    label: "ChatGPT Plus/Pro",
    hint: "Codex subscription \u2014 models appear as openai-codex/\u2026",
    credentials: [],
    accountsUnsupported: false,
    ...patch,
  });

  it("shows each stored credential with its own sign-out action", async () => {
    seedProviders([oauthRow({ credentials: [credential] })]);
    await renderSettings();
    expect(document.body.textContent).toContain("Signed in");
    expect(document.body.textContent).toContain("me@example.com (Org)");
    expect(buttonWithText("Sign out")).not.toBeNull();
  });

  it("signs out the clicked credential by id", async () => {
    const other = { ...credential, credentialId: 12, label: "other@example.com" };
    seedProviders([oauthRow({ credentials: [credential, other] })]);
    await renderSettings();
    const buttons = [...document.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Sign out",
    );
    expect(buttons).toHaveLength(2);
    click(buttons[1]!);
    await act(async () => {});
    expect(backendMock.signOutProviderOAuth).toHaveBeenCalledWith("openai-codex", 12);
  });

  it("labels a credential stored under a different provider id (#779)", async () => {
    seedProviders([
      oauthRow({
        id: "openai-codex-device",
        providerId: "openai-codex-device",
        credentials: [credential],
      }),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain("Stored as openai-codex");
  });

  it("reports what is still authenticated after a sign-out", async () => {
    seedProviders([oauthRow({ credentials: [credential] })]);
    backendMock.signOutProviderOAuth.mockResolvedValueOnce({
      rows: [oauthRow()],
      remainingSource: "environment variable OPENAI_API_KEY",
      signOutError: null,
    });
    await renderSettings();
    click(buttonWithText("Sign out")!);
    await act(async () => {});
    expect(document.body.textContent).toContain("still authenticated");
    expect(document.body.textContent).toContain("environment variable OPENAI_API_KEY");
    expect(document.body.textContent).not.toContain("could not confirm the credential was revoked");
  });

  it("warns when the provider could not confirm revocation (#1515)", async () => {
    seedProviders([oauthRow({ credentials: [credential] })]);
    backendMock.signOutProviderOAuth.mockResolvedValueOnce({
      rows: [oauthRow()],
      remainingSource: null,
      signOutError: "provider endpoint unreachable",
    });
    await renderSettings();
    click(buttonWithText("Sign out")!);
    await act(async () => {});
    expect(document.body.textContent).toContain("could not confirm the credential was revoked");
    expect(document.body.textContent).toContain("provider endpoint unreachable");
    expect(document.body.textContent).not.toContain("still authenticated");
  });

  it("shows an unsigned-in row with a Sign in action and no sign out", async () => {
    seedProviders([oauthRow()]);
    await renderSettings();
    expect(document.body.textContent).toContain("Not signed in");
    expect(buttonWithText("Sign out")).toBeNull();

    click(buttonWithText("Sign in")!);
    expect(backendMock.startProviderOAuth).toHaveBeenCalledWith("openai-codex");
  });

  it("says the omp update instead of \u201cnot signed in\u201d on an old binary", async () => {
    seedProviders([oauthRow({ accountsUnsupported: true })]);
    await renderSettings();
    expect(document.body.textContent).toContain("Update omp");
    expect(document.body.textContent).not.toContain("Not signed in");
  });

  it("shows the terminal command and no Sign in for a risk-warning provider (#1197)", async () => {
    seedProviders([
      oauthRow({
        id: "google-antigravity",
        providerId: "google-antigravity",
        label: "Google Antigravity",
        requiresTerminalLogin: true,
      }),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain("Terminal login");
    expect(document.body.textContent).toContain("omp login google-antigravity");
    expect(buttonWithText("Sign in")).toBeNull();
    expect(backendMock.startProviderOAuth).not.toHaveBeenCalled();
  });

  it("signs a risk-warning row over RPC once its flag clears (#1197)", async () => {
    // omp ≥ 18.22.1 answers the account-risk prompt over RPC (upstream
    // #19527), so main publishes the row without requiresTerminalLogin and it
    // gets the ordinary Sign in button — no terminal chip or command.
    seedProviders([
      oauthRow({ id: "google-antigravity", providerId: "google-antigravity", label: "Google Antigravity" }),
    ]);
    await renderSettings();
    expect(document.body.textContent).not.toContain("Terminal login");
    expect(document.body.textContent).not.toContain("omp login google-antigravity");
    click(buttonWithText("Sign in")!);
    expect(backendMock.startProviderOAuth).toHaveBeenCalledWith("google-antigravity");
  });

  it("shows omp's risk warning text before the answer on a pre-browser prompt (#1197)", async () => {
    seedProviders([
      oauthRow({ id: "google-antigravity", providerId: "google-antigravity", label: "Google Antigravity" }),
    ]);
    await renderSettings();
    click(buttonWithText("Sign in")!);
    await act(async () => {
      useStore.getState().replaceProviderOAuth({
        providerId: "google-antigravity",
        phase: "input",
        url: null,
        instructions: null,
        prompt: {
          title: "\u26a0 Antigravity CLI: use at your own risk\n\nType \"yes\" to accept the risk and continue",
          placeholder: "yes",
        },
        error: null,
      });
    });
    // The user must read omp's own warning, not a generic browser note.
    expect(document.body.textContent).toContain("use at your own risk");
    expect(document.body.textContent).not.toContain("Finish signing in in the browser");
    // The prompt's multi-line title cannot ride an attribute selector (CSS
    // strings reject newlines); the "yes" placeholder identifies the field.
    const field = document.querySelector<HTMLInputElement>('input[placeholder="yes"]');
    expect(field).not.toBeNull();
    expect(field!.placeholder).toBe("yes");
  });

  it("keeps the signed-in state over the terminal-login flag", async () => {
    seedProviders([
      oauthRow({
        providerId: "google-antigravity",
        label: "Google Antigravity",
        credentials: [{ ...credential, provider: "google-antigravity" }],
        requiresTerminalLogin: true,
      }),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain("Signed in");
    expect(document.body.textContent).not.toContain("Terminal login");
    expect(buttonWithText("Sign out")).not.toBeNull();
  });

  // The terminal sign-in path (issue #1197): the row's action opens the PTY
  // dialog through the console channels; exit 0 re-reads the rows and closes.
  const antigravityRow = (patch: Partial<ProviderOAuthStatus> = {}): ProviderOAuthStatus =>
    oauthRow({
      id: "google-antigravity",
      providerId: "google-antigravity",
      label: "Google Antigravity",
      requiresTerminalLogin: true,
      ...patch,
    });
  const LOGIN_PTY = "provider-login:google-antigravity";

  it("offers terminal sign-in only on risk-warning rows (#1197)", async () => {
    seedProviders([antigravityRow(), oauthRow()]);
    await renderSettings();
    expect(buttonWithText("Sign in in terminal")).not.toBeNull();
    expect(buttonWithText("Sign in")).not.toBeNull();
    // The plain row keeps the RPC button; the risk row has no RPC button.
    const rows = [...document.body.querySelectorAll("div")].filter((d) =>
      d.textContent?.includes("Terminal login"),
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("opens a terminal that spawns `omp login <providerId>` and refreshes on exit 0 (#1197)", async () => {
    seedProviders([antigravityRow()]);
    await renderSettings();
    click(buttonWithText("Sign in in terminal")!);
    expect(backendMock.shellSpawn).toHaveBeenCalledWith(
      LOGIN_PTY,
      expect.any(String),
      expect.any(Number),
      expect.any(Number),
      { program: "omp-login", providerId: "google-antigravity" },
    );
    expect(document.body.textContent).toContain("Sign in to Google Antigravity in a terminal");
    // omp's flow is answered by the user in the terminal, never by omp-ui.
    expect(backendMock.shellWrite).not.toHaveBeenCalled();
    expect(backendMock.startProviderOAuth).not.toHaveBeenCalled();

    // Exit 0: re-read the rows (now signed in) and close the dialog.
    const signedInRows = [
      antigravityRow({ credentials: [{ ...credential, provider: "google-antigravity" }] }),
    ];
    backendMock.readProviderOAuth.mockResolvedValueOnce(signedInRows);
    await act(async () => {
      useStore.setState((s) => ({ shellExited: { ...s.shellExited, [LOGIN_PTY]: 0 } }));
    });
    expect(backendMock.readProviderOAuth).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).toContain("Signed in");
    expect(document.body.textContent).not.toContain("Sign in to Google Antigravity");
    expect(backendMock.shellKill).toHaveBeenCalledWith(LOGIN_PTY);
  });

  it("keeps the output and offers retry/close on a failed exit, killing the PTY on close (#1197)", async () => {
    seedProviders([antigravityRow()]);
    await renderSettings();
    click(buttonWithText("Sign in in terminal")!);
    // Drain the spawn's own clearShellExited before staging the exit code.
    await act(async () => {});
    await act(async () => {
      useStore.setState((s) => ({ shellExited: { ...s.shellExited, [LOGIN_PTY]: 1 } }));
    });
    expect(document.body.textContent).toContain("login exited");
    expect(backendMock.readProviderOAuth).toHaveBeenCalledTimes(1);
    // Retry re-spawns the same program without a fresh dialog.
    click(buttonWithText("Retry")!);
    expect(backendMock.shellSpawn).toHaveBeenCalledTimes(2);
    click(buttonWithText("Close")!);
    expect(document.body.textContent).not.toContain("Sign in to Google Antigravity");
    expect(backendMock.shellKill).toHaveBeenCalledWith(LOGIN_PTY);
  });

  it("renders the input phase and submits the pasted redirect URL", async () => {
    seedProviders([oauthRow()]);
    await renderSettings();
    click(buttonWithText("Sign in")!);
    await act(async () => {
      useStore.getState().replaceProviderOAuth({
        providerId: "openai-codex",
        phase: "input",
        url: null,
        instructions: "If the browser did not capture the redirect, paste the URL here.",
        prompt: {
          title: "Paste the redirect URL",
          placeholder: "https://auth.openai.com/callback?code=\u2026",
        },
        error: null,
      });
    });
    const field = document.querySelector<HTMLInputElement>(
      'input[aria-label="Paste the redirect URL sign-in response"]',
    );
    expect(field).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setValue.call(field!, "https://auth.openai.com/callback?code=abc123");
      field!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click(buttonWithText("Submit")!);
    expect(backendMock.submitProviderOAuthInput).toHaveBeenCalledWith(
      "https://auth.openai.com/callback?code=abc123",
    );
  });

  it("counts models.yml providers as configured and notes them (issue #814)", async () => {
    seedProviders([], [{ ...keyRow }], ["litellm"]);
    await renderSettings();
    expect(document.body.textContent).toContain(
      "Configured in omp's models.yml, so no key is needed here:",
    );
    expect(document.body.textContent).toContain("litellm");
    expect(document.body.textContent).not.toContain(
      "No provider credentials — omp can only offer models that need no key",
    );
  });

  // #1596: a sunset provider's row reads as retired, not functional.
  const yoloRow = (sunsetAt: string): ProviderKeyStatus => ({
    ...keyRow,
    id: "yolo-auto",
    label: "Yolo-Auto",
    env: "YOLO_AUTO_API_KEY",
    activeEnv: "YOLO_AUTO_API_KEY",
    sunsetAt,
  });

  it("still offers a key for a provider whose sunset has not arrived (issue #1596)", async () => {
    seedProviders([], [yoloRow("2099-12-18")]);
    await renderSettings();
    expect(document.body.textContent).toContain("Sunsetting");
    expect(document.body.textContent).toContain("Service ends 2099-12-18");
    expect(buttonWithText("Add key")).not.toBeNull();
  });

  it("shows an ended sunset row with no way to add a key (issue #1596)", async () => {
    seedProviders([], [yoloRow("2000-01-01")]);
    await renderSettings();
    expect(document.body.textContent).toContain("Service ended");
    expect(document.body.textContent).toContain(
      "a key here can no longer authenticate",
    );
    expect(buttonWithText("Add key")).toBeNull();
    // The row stays listed so a stored key explains itself — only the
    // pointless write affordance is gone.
    expect(document.body.textContent).toContain("YOLO_AUTO_API_KEY");
  });

  it("keeps Remove available on an ended sunset row holding a stored key (issue #1596)", async () => {
    seedProviders([], [{ ...yoloRow("2000-01-01"), source: "stored", masked: "••••cdef" }]);
    await renderSettings();
    expect(buttonWithText("Add key")).toBeNull();
    expect(buttonWithText("Remove")).not.toBeNull();
  });
});

describe("Settings Providers page web-search order (issue #394)", () => {
  const searchRow: ProviderKeyStatus = {
    id: "brave",
    label: "Brave Search",
    group: "search",
    env: "BRAVE_API_KEY",
    activeEnv: "BRAVE_API_KEY",
    source: "none",
    masked: null,
    hint: null,
    sunsetAt: null,
    shadowsEnvironment: false,
    unreadableStoredEnvs: [],
  };

  const entryFor = (
    key: string,
    value: OmpSettingValue | undefined,
    layer: OmpSettingsSnapshot["entries"][number]["layer"] = "global",
    type: OmpSettingsSnapshot["entries"][number]["type"] = "array",
    globalValue?: OmpSettingValue,
  ): OmpSettingsSnapshot["entries"][number] => ({
    key,
    type,
    description: "",
    value,
    globalValue,
    options: null,
    layer,
  });

  /** Mounts Providers with one search credential, `entries`, and a discovered list. */
  function seedWebSearch(
    entries: OmpSettingsSnapshot["entries"],
    providers: string[] = ["brave", "exa"],
  ): void {
    backendMock.readOmpSettings.mockResolvedValueOnce({ ...emptyOmpSettings, entries });
    backendMock.readWebSearchProviders.mockResolvedValueOnce({
      providers,
      discovered: providers.length > 0,
      error: providers.length > 0 ? null : "this omp did not publish a provider list",
    });
    backendMock.readProviderKeys.mockResolvedValueOnce({
      providers: [searchRow],
      configFileProviders: [],
      encryptionAvailable: true,
      backend: "secret-service",
    });
    backendMock.readProviderOAuth.mockResolvedValueOnce([]);
    useStore.setState({
      settingsPage: "providers",
      state: null,
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const orderSelect = (): HTMLSelectElement | null =>
    document.querySelector<HTMLSelectElement>(
      'select[aria-label="Preferred web-search provider"]',
    );

  async function choose(optionValue: string): Promise<void> {
    const select = orderSelect()!;
    await act(async () => {
      select.value = optionValue;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("lists omp's providers over Automatic for an empty order", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", [], "default")]);
    await renderSettings();
    const select = orderSelect()!;
    expect(select.value).toBe("");
    expect([...select.options].map((option) => option.value)).toEqual([
      "",
      "brave",
      "exa",
    ]);
    expect(select.options[0]?.textContent).toBe("Automatic — omp's default order");
  });

  it("writes the chosen provider as a one-element order", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", [], "default")]);
    await renderSettings();
    await choose("brave");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.webSearchOrder",
      ["brave"],
    );
  });

  it("clears the preference when Automatic is chosen back", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", ["brave"])]);
    await renderSettings();
    await choose("");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.webSearchOrder",
      [],
    );
  });

  it("shows a hand-written multi-order as a disabled custom option", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", ["brave", "exa"])]);
    await renderSettings();
    const select = orderSelect()!;
    const custom = [...select.options].find((option) => option.value === "__custom__");
    expect(custom?.textContent).toBe("Custom order: brave → exa");
    expect(custom?.disabled).toBe(true);
    expect(select.value).toBe("__custom__");
    // Choosing away from it still works.
    await choose("exa");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.webSearchOrder",
      ["exa"],
    );
  });

  it("badges and explains a value the focused project overrides", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", ["exa"], "project")]);
    await renderSettings();
    const select = orderSelect()!;
    expect(select.value).toBe("exa");
    expect(
      [...document.body.querySelectorAll("span")].some(
        (el) => el.textContent === "Project",
      ),
    ).toBe(true);
    expect(document.body.textContent).toContain(
      "The focused project's .omp/config.yml sets its own order",
    );
    expect(document.body.textContent).not.toContain(
      "The provider the native web_search tool tries first",
    );
  });

  it("keeps a configured id selectable and notes an undiscovered list", async () => {
    seedWebSearch([entryFor("providers.webSearchOrder", ["bogus"])], []);
    await renderSettings();
    const select = orderSelect()!;
    expect(select.value).toBe("bogus");
    expect(
      [...select.options].some((option) =>
        (option.textContent ?? "").includes("not in this omp's list"),
      ),
    ).toBe(true);
    expect(document.body.textContent).toContain(
      "This omp did not publish its provider list",
    );
  });

  it("notes when the web_search tool itself is off", async () => {
    seedWebSearch([
      entryFor("providers.webSearchOrder", ["brave"]),
      entryFor("web_search.enabled", false, "default", "boolean"),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain(
      "The web_search tool is switched off (web_search.enabled)",
    );
    expect(orderSelect()!.disabled).toBe(false);
  });

  it("warns when the chosen provider is also excluded", async () => {
    seedWebSearch([
      entryFor("providers.webSearchOrder", ["brave"]),
      entryFor("providers.webSearchExclude", ["brave"], "default"),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain(
      "brave is also listed in providers.webSearchExclude, so omp always skips it.",
    );
  });

  it("renders no row when omp publishes neither the legacy key nor modelRoles", async () => {
    seedWebSearch([entryFor("advisor.enabled", true, "default", "boolean")]);
    await renderSettings();
    expect(orderSelect()).toBeNull();
    expect(document.body.textContent).not.toContain("Preferred provider");
  });

  describe("Preferred provider bound to modelRoles.web (issue #661)", () => {
    it("renders Automatic and the catalog on a modern snapshot", async () => {
      seedWebSearch([entryFor("modelRoles", { advisor: "x/adv" }, "global", "record")]);
      await renderSettings();
      const select = orderSelect()!;
      expect(select.value).toBe("");
      expect([...select.options].map((option) => option.value)).toEqual([
        "",
        "brave",
        "exa",
      ]);
    });

    it("writes the whole merged record with the chosen selector", async () => {
      seedWebSearch([
        entryFor("modelRoles", { advisor: "x/adv" }, "global", "record", {
          advisor: "x/adv",
        }),
      ]);
      await renderSettings();
      await choose("brave");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledTimes(1);
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
        advisor: "x/adv",
        web: "web/brave",
      });
    });

    it("merges against the global layer, never the effective value", async () => {
      seedWebSearch([
        entryFor(
          "modelRoles",
          { advisor: "proj/adv", web: "web/exa" },
          "project",
          "record",
          { advisor: "glob/adv" },
        ),
      ]);
      await renderSettings();
      await choose("brave");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
        advisor: "glob/adv",
        web: "web/brave",
      });
      const writeCalls = backendMock.writeOmpSetting.mock.calls as unknown as [string, unknown][];
      expect(JSON.stringify(writeCalls[0]?.[1])).not.toContain("proj/adv");
    });

    it("deletes the web key when Automatic is chosen", async () => {
      seedWebSearch([
        entryFor(
          "modelRoles",
          { advisor: "x/adv", web: "web/brave" },
          "global",
          "record",
          { advisor: "x/adv", web: "web/brave" },
        ),
      ]);
      await renderSettings();
      await choose("");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
        advisor: "x/adv",
      });
    });

    it("keeps a configured id outside the catalog selectable", async () => {
      seedWebSearch([
        entryFor("modelRoles", { web: "web/bogus" }, "global", "record", {
          web: "web/bogus",
        }),
      ]);
      await renderSettings();
      const select = orderSelect()!;
      expect(select.value).toBe("bogus");
      expect(
        [...select.options].some((option) =>
          (option.textContent ?? "").includes("not in this omp's list"),
        ),
      ).toBe(true);
      await choose("brave");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
        web: "web/brave",
      });
    });

    it("shows a non-web selector as the disabled custom option", async () => {
      seedWebSearch([
        entryFor("modelRoles", { web: "@role" }, "global", "record", {
          web: "@role",
        }),
      ]);
      await renderSettings();
      const select = orderSelect()!;
      const custom = [...select.options].find(
        (option) => option.value === "__custom__",
      );
      expect(custom?.textContent).toBe("Custom selector: @role");
      expect(custom?.disabled).toBe(true);
      expect(select.value).toBe("__custom__");
      await choose("brave");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
        web: "web/brave",
      });
    });

    it("badges the web role's own layer, not the record's", async () => {
      seedWebSearch([
        entryFor(
          "modelRoles",
          { advisor: "glob/adv", web: "web/exa" },
          "project",
          "record",
          { advisor: "glob/adv", web: "web/brave" },
        ),
      ]);
      await renderSettings();
      expect(
        [...document.body.querySelectorAll("span")].some(
          (el) => el.textContent === "Project",
        ),
      ).toBe(true);
      expect(document.body.textContent).toContain(
        "The focused project's .omp/config.yml sets its own order",
      );
    });

    it("stays unbadged when only a sibling role is project-overridden", async () => {
      seedWebSearch([
        entryFor(
          "modelRoles",
          { advisor: "proj/adv", web: "web/brave" },
          "project",
          "record",
          { advisor: "glob/adv", web: "web/brave" },
        ),
      ]);
      await renderSettings();
      expect(
        [...document.body.querySelectorAll(".settings-body span")].some(
          (el) => el.textContent === "Project",
        ),
      ).toBe(false);
      expect(document.body.textContent).toContain(
        "The provider the native web_search tool tries first",
      );
    });

    it("prefers the legacy key when omp publishes both", async () => {
      seedWebSearch([
        entryFor("providers.webSearchOrder", [], "default"),
        entryFor("modelRoles", { web: "web/exa" }, "global", "record", {
          web: "web/exa",
        }),
      ]);
      await renderSettings();
      // The legacy entry drives the row: Automatic (empty order), not exa.
      expect(orderSelect()!.value).toBe("");
      await choose("brave");
      expect(backendMock.writeOmpSetting).toHaveBeenCalledTimes(1);
      expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
        "providers.webSearchOrder",
        ["brave"],
      );
    });

    it("carries the tool-off note over and keeps the select enabled", async () => {
      seedWebSearch([
        entryFor("modelRoles", { web: "web/brave" }, "global", "record", {
          web: "web/brave",
        }),
        entryFor("web_search.enabled", false, "default", "boolean"),
      ]);
      await renderSettings();
      expect(document.body.textContent).toContain(
        "The web_search tool is switched off (web_search.enabled)",
      );
      expect(orderSelect()!.disabled).toBe(false);
    });

    it("warns when the role-bound provider is also excluded", async () => {
      seedWebSearch([
        entryFor("modelRoles", { web: "web/brave" }, "global", "record", {
          web: "web/brave",
        }),
        entryFor("providers.webSearchExclude", ["brave"], "default"),
      ]);
      await renderSettings();
      expect(document.body.textContent).toContain(
        "brave is also listed in providers.webSearchExclude, so omp always skips it.",
      );
    });

    it("renders with the undiscovered note when the catalog read failed", async () => {
      seedWebSearch([entryFor("modelRoles", {}, "default", "record")], []);
      await renderSettings();
      const select = orderSelect()!;
      expect(select.value).toBe("");
      expect([...select.options].map((option) => option.value)).toEqual([""]);
      expect(document.body.textContent).toContain(
        "This omp did not publish its provider list",
      );
    });
  });
});

describe("Settings Providers page privacy toggle (issue #670)", () => {
  const TELEMETRY_KEY = "telemetry.otlpExportEnabled";

  const entryFor = (
    value: OmpSettingValue | undefined,
    layer: OmpSettingsSnapshot["entries"][number]["layer"] = "default",
    type: OmpSettingsSnapshot["entries"][number]["type"] = "boolean",
    description = "Allow OMP to export traces, logs, and metrics using OTEL_* endpoints.",
  ): OmpSettingsSnapshot["entries"][number] => ({
    key: TELEMETRY_KEY,
    type,
    description,
    value,
    globalValue: undefined,
    options: null,
    layer,
  });

  /** Mounts Providers with `entries` in the omp snapshot and no credentials. */
  function seedPrivacy(entries: OmpSettingsSnapshot["entries"]): void {
    backendMock.readOmpSettings.mockResolvedValueOnce({ ...emptyOmpSettings, entries });
    backendMock.readProviderKeys.mockResolvedValueOnce({
      providers: [],
      configFileProviders: [],
      encryptionAvailable: true,
      backend: "secret-service",
    });
    backendMock.readProviderOAuth.mockResolvedValueOnce([]);
    backendMock.readWebSearchProviders.mockResolvedValueOnce(emptyWebSearchProviders);
    useStore.setState({
      settingsPage: "updates",
      settingsTarget: {
        scope: "global",
        domain: "system",
        subTab: "privacy",
        projectCwd: null,
        instanceId: null,
      },
      state: null,
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const telemetrySwitch = (): HTMLButtonElement | null =>
    document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Telemetry export"]',
    );

  it("renders the switch at omp's published value", async () => {
    seedPrivacy([entryFor(true)]);
    await renderSettings();
    expect(telemetrySwitch()?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain(
      "Allow OMP to export traces, logs, and metrics using OTEL_* endpoints.",
    );
  });

  it("writes the flipped literal through the omp-settings channel", async () => {
    seedPrivacy([entryFor(true)]);
    await renderSettings();
    const sw = telemetrySwitch()!;
    click(sw);
    await act(async () => {});
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(TELEMETRY_KEY, false);
  });

  it("hides the OMP telemetry export row when the binary does not publish the key", async () => {
    seedPrivacy([]);
    await renderSettings();
    expect(telemetrySwitch()).toBeNull();
    expect(document.body.textContent).not.toContain("OMP telemetry export");
  });

  it("shows a non-boolean shape read-only, with no switch", async () => {
    seedPrivacy([entryFor("yes", "global", "string")]);
    await renderSettings();
    expect(telemetrySwitch()).toBeNull();
    const raw = [...document.querySelectorAll("span")].find(
      (span) => span.textContent === JSON.stringify("yes"),
    );
    expect(raw?.textContent).toBe('"yes"');
  });

  it("badges a project-layer override", async () => {
    seedPrivacy([entryFor(false, "project")]);
    await renderSettings();
    expect(telemetrySwitch()?.getAttribute("aria-checked")).toBe("false");
    expect(document.body.querySelector(".settings-body")?.textContent).toContain("Project");
  });
});

describe("Settings Appearance page transcript width and glass chrome (issues #391, #393)", () => {
  const seedAppearance = (): void => {
    useStore.setState({
      settingsPage: "appearance",
      state: backendState({ transcriptWidth: "wide", glassChrome: "subtle" }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };

  const card = (label: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it("shows the persisted steps and persists switches from the cards", async () => {
    seedAppearance();
    await renderSettings();
    openDisplayTab();
    expect(document.body.textContent).toContain("Transcript width");
    expect(document.body.textContent).toContain("Transcript style");
    expect(document.body.textContent).toContain("Glass chrome");
    expect(card("Wide transcript width").getAttribute("aria-pressed")).toBe("true");
    expect(card("Comfortable transcript width").getAttribute("aria-pressed")).toBe("false");
    expect(card("Clean transcript style").getAttribute("aria-pressed")).toBe("true");
    expect(card("Detailed transcript style").getAttribute("aria-pressed")).toBe("false");
    expect(card("Subtle glass chrome").getAttribute("aria-pressed")).toBe("true");
    expect(card("Off glass chrome").getAttribute("aria-pressed")).toBe("false");

    click(card("Comfortable transcript width"));
    expect(backendMock.setTranscriptWidth).toHaveBeenCalledWith("comfortable");
    expect(document.documentElement.style.getPropertyValue("--prose-max")).toBe("70ch");
    expect(document.documentElement.style.getPropertyValue("--transcript-max")).toBe("56rem");

    click(card("Full transcript width"));
    expect(backendMock.setTranscriptWidth).toHaveBeenCalledWith("full");
    expect(document.documentElement.style.getPropertyValue("--prose-max")).toBe("88ch");
    expect(document.documentElement.style.getPropertyValue("--transcript-max")).toBe("100%");

    click(card("Detailed transcript style"));
    expect(backendMock.setTranscriptStyle).toHaveBeenCalledWith("detailed");
    expect(document.documentElement.dataset.transcriptStyle).toBe("detailed");

    click(card("Clean transcript style"));
    expect(backendMock.setTranscriptStyle).toHaveBeenCalledWith("clean");
    expect(document.documentElement.dataset.transcriptStyle).toBe("clean");

    click(card("Frosted glass chrome"));
    expect(backendMock.setGlassChrome).toHaveBeenCalledWith("frosted");
    expect(document.documentElement.dataset.glass).toBe("frosted");
  });

  it("reflects a persisted comfortable/detailed/off trio", async () => {
    useStore.setState({
      settingsPage: "appearance",
      state: backendState({ transcriptWidth: "comfortable", transcriptStyle: "detailed", glassChrome: "off" }),
    });
    await renderSettings();
    openDisplayTab();
    expect(card("Comfortable transcript width").getAttribute("aria-pressed")).toBe("true");
    expect(card("Detailed transcript style").getAttribute("aria-pressed")).toBe("true");
    expect(card("Off glass chrome").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Settings Keyboard page (issue #998)", () => {
  const seedKeyboard = (keybindings: Record<string, string> = {}): void => {
    useStore.setState({
      settingsPage: "keyboard",
      state: backendState({ keybindings }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };
  const recorder = (action: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`[data-keybinding-row="${action}"] button[aria-pressed]`)!;
  const record = (action: string, init: KeyboardEventInit): void => {
    click(recorder(action));
    act(() => {
      recorder(action).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    });
  };
  const row = (action: string): HTMLElement => document.querySelector<HTMLElement>(`[data-keybinding-row="${action}"]`)!;

  it("blocks Save while two actions share a chord and saves once the conflict is resolved", async () => {
    seedKeyboard();
    await renderSettings();
    record("toggleConsole", { key: "k", ctrlKey: true });
    expect(recorder("toggleConsole").textContent).toBe("Ctrl+K");
    expect(row("toggleConsole").textContent).toContain("Also bound to Open the command palette");
    expect(row("commandPalette").textContent).toContain("Also bound to Show or hide the console");
    expect(buttonWithText("Save")!.disabled).toBe(true);

    record("commandPalette", { key: "j", ctrlKey: true });
    expect(row("toggleConsole").textContent).not.toContain("Also bound to");
    click(buttonWithText("Save")!);
    await act(async () => {});
    expect(backendMock.setKeybindings).toHaveBeenCalledWith({ commandPalette: "mod+j", toggleConsole: "mod+k" });
  });

  it("refuses a reserved or modifier-less chord without changing the row", async () => {
    seedKeyboard();
    await renderSettings();
    record("findInSession", { key: "c", ctrlKey: true });
    expect(row("findInSession").querySelector('[role="alert"]')?.textContent).toContain("reserved");
    // Still recording after a refusal: the next key is tried without another click.
    act(() => {
      recorder("findInSession").dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
    });
    expect(row("findInSession").querySelector('[role="alert"]')?.textContent).toContain("cannot be used");
    expect(recorder("findInSession").textContent).toBe("Press a chord…");
    expect(buttonWithText("Save")!.disabled).toBe(true);
  });

  it("records shifted punctuation by the key on the cap", async () => {
    seedKeyboard();
    await renderSettings();
    record("textReset", { key: ")", ctrlKey: true, shiftKey: true });
    expect(recorder("textReset").textContent).toBe("Ctrl+Shift+0");
  });

  it("resets one row, then all rows, back to the defaults", async () => {
    seedKeyboard({ toggleConsole: "mod+shift+j", findInSession: "f3" });
    await renderSettings();
    expect(recorder("toggleConsole").textContent).toBe("Ctrl+Shift+J");
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Reset Show or hide the console to its default"]')!);
    expect(recorder("toggleConsole").textContent).toBe("Ctrl+J");
    click(buttonWithText("Reset all")!);
    expect(recorder("findInSession").textContent).toBe("Ctrl+F");
    click(buttonWithText("Save")!);
    await act(async () => {});
    expect(backendMock.setKeybindings).toHaveBeenCalledWith({});
  });
});

describe("Settings Appearance page theme mode and Your themes (issues #999, #1168)", () => {
  it("applies a clicked card to the matching pick", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    click(themeCard("Nord"));
    expect(backendMock.setThemeId).toHaveBeenCalledWith("nord");
    expect(previewDialog("Nord")).toBeNull();

    act(() => root!.unmount());
    root = null;
    vi.clearAllMocks();
    useStore.setState({
      settingsPage: "appearance",
      state: backendState({ themeMode: "system", lightThemeId: "light", darkThemeId: "graphite" }),
    });
    await renderSettings();
    click(themeCard("Dracula"));
    expect(backendMock.setDarkThemeId).toHaveBeenCalledWith("dracula");
    expect(backendMock.setLightThemeId).not.toHaveBeenCalled();
    click(document.querySelector<HTMLButtonElement>('button[aria-label="Use Dracula for light"]')!);
    expect(backendMock.setLightThemeId).toHaveBeenCalledWith("dracula");
    click(themeCard("Solarized Light"));
    expect(backendMock.setLightThemeId).toHaveBeenLastCalledWith("solarized-light");
  });

  it("previews full screen without applying; Escape closes only the preview", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    click(previewButton("Nord"));
    expect(previewDialog("Nord")).not.toBeNull();
    expect(backendMock.setThemeId).not.toHaveBeenCalled();
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(previewDialog("Nord")).toBeNull();
    expect(useStore.getState().settingsPage).toBe("appearance");

    click(previewButton("Nord"));
    click(buttonWithText("Use this theme")!);
    expect(backendMock.setThemeId).toHaveBeenCalledWith("nord");
    expect(previewDialog("Nord")).toBeNull();
  });

  it("reports which pairings failed and leaves the theme unsaved", async () => {
    backendMock.importVsCodeTheme.mockResolvedValueOnce({
      ok: false,
      reason: "contrast",
      label: "Fog",
      failures: [{ kind: "contrast", label: "--color-ink", fg: "#888888", bg: "#777777", ratio: 1.22, min: 10 }],
    });
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    const picker = document.querySelector<HTMLInputElement>('[data-testid="vscode-theme-picker"]')!;
    const file = new File(['{"name":"Fog"}'], "fog.json", { type: "application/json" });
    Object.defineProperty(picker, "files", { value: [file], configurable: true });
    await act(async () => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain("Fog was not saved"));
    expect(backendMock.importVsCodeTheme).toHaveBeenCalledWith([{ name: "fog.json", text: '{"name":"Fog"}' }]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("--color-ink: 1.22:1 (needs 10:1)");
  });

  const openEditor = async (): Promise<void> => {
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    openNewTheme();
  };
  const setColour = async (label: string, hex: string): Promise<void> => {
    const input = document.querySelector<HTMLInputElement>(`input[type="color"][aria-label="${label}"]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, hex);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("disables the editor's Save while the draft fails the gate", async () => {
    await openEditor();
    expect(buttonWithText("Save")!.disabled).toBe(false);
    await setColour("Canvas", "#808080");
    expect(buttonWithText("Save")!.disabled).toBe(true);
    expect(document.querySelector('[data-testid="theme-editor-problems"]')?.textContent).toContain("--color-ink");
  });

  it("lists a signal accent that is not a green", async () => {
    await openEditor();
    await setColour("Agent activity (green)", "#f57d94");
    expect(buttonWithText("Save")!.disabled).toBe(true);
    expect(document.querySelector('[data-testid="theme-editor-problems"]')?.textContent).toContain(
      "Agent activity colour must be a green (its hue is 9°",
    );
  });

  it("saves the edited seeds through the host and closes the editor", async () => {
    backendMock.saveStoredTheme.mockResolvedValueOnce({ ok: true, source: { id: "custom-my-theme-abcdef" } });
    await openEditor();
    await setColour("Canvas", "#1a1b26");
    click(buttonWithText("Save")!);
    await act(async () => {});
    expect(backendMock.saveStoredTheme).toHaveBeenCalledTimes(1);
    const draft = backendMock.saveStoredTheme.mock.calls[0]![0] as {
      id?: string;
      label: string;
      seeds: { canvas: string };
      backdrop: unknown;
    };
    expect(draft.id).toBeUndefined();
    expect(draft.label).toBe("My theme");
    expect(draft.seeds.canvas).toBe("#1a1b26");
    expect(draft.backdrop).toBeNull();
    expect(document.querySelector('[data-testid="theme-editor"]')).toBeNull();
  });

  it("clears the in-app preview when the editor unmounts", async () => {
    await openEditor();
    click(document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Preview in app"]')!);
    await vi.waitFor(() => expect(currentThemePreview()).not.toBeNull());
    act(() => root!.unmount());
    root = null;
    expect(currentThemePreview()).toBeNull();
  });

  it("picks an MP4 backdrop, keeps its draft preview alive across Preview-in-app toggles, saves bytes, and rejects invalid files", async () => {
    const mp4 = new Uint8Array([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d,
    ]);
    const createObjectURL = URL.createObjectURL;
    const revokeObjectURL = URL.revokeObjectURL;
    let seq = 0;
    const revoked: string[] = [];
    URL.createObjectURL = vi.fn(() => `blob:draft-video-${++seq}`);
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    try {
      backendMock.saveStoredTheme.mockResolvedValueOnce({ ok: true, source: { id: "custom-video-abcdef" } });
      await openEditor();
      const picker = document.querySelector<HTMLInputElement>('[data-testid="theme-backdrop-picker"]')!;
      expect(picker.accept).toContain(".mp4");
      expect(picker.accept).toContain(".webm");

      // Invalid file surfaces checkBackdropBytes rejection.
      const badFile = new File([new Uint8Array([1, 2, 3, 4])], "bad.bin", { type: "application/octet-stream" });
      Object.defineProperty(badFile, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3, 4]).buffer });
      Object.defineProperty(picker, "files", { configurable: true, value: [badFile] });
      await act(async () => {
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("MP4 or WebM");

      // Valid MP4 mounts a static frame-0 specimen video (never calls play) and gates floor styling on loadeddata.
      const goodFile = new File([mp4], "loop.mp4", { type: "video/mp4" });
      Object.defineProperty(goodFile, "arrayBuffer", { value: async () => mp4.buffer });
      Object.defineProperty(picker, "files", { configurable: true, value: [goodFile] });
      await act(async () => {
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const sample = document.querySelector<HTMLElement>('[data-testid="theme-editor-sample"]')!;
      const video = sample.querySelector("video")!;
      expect(video).not.toBeNull();
      expect(video.muted).toBe(true);
      expect(video.autoplay).toBe(false);
      expect(video.loop).toBe(false);
      expect(video.getAttribute("preload")).toBe("auto");
      expect(playSpy).not.toHaveBeenCalled();
      const surface = sample.querySelector<HTMLElement>(".bg-surface")!;
      expect(surface.style.backgroundColor).toBe("");
      await act(async () => {
        video.dispatchEvent(new Event("loadeddata"));
      });
      expect(surface.style.backgroundColor).toContain("color-mix");
      expect(pauseSpy).toHaveBeenCalled();

      // Toggling Preview in app off and back on must not revoke the draft Blob URL.
      const previewSwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Preview in app"]')!;
      click(previewSwitch);
      await vi.waitFor(() => expect(currentThemePreview()).not.toBeNull());
      click(previewSwitch);
      await vi.waitFor(() => expect(currentThemePreview()).toBeNull());
      expect(revoked).toEqual([]);
      click(previewSwitch);
      await vi.waitFor(() => expect(currentThemePreview()?.backdrop).toMatchObject({ kind: "video", mime: "video/mp4" }));

      click(buttonWithText("Save")!);
      await act(async () => {});
      expect(backendMock.saveStoredTheme).toHaveBeenCalledWith(
        expect.objectContaining({
          backdrop: expect.objectContaining({
            from: "bytes",
            data: Buffer.from(mp4).toString("base64"),
          }),
        }),
      );
    } finally {
      URL.createObjectURL = createObjectURL;
      URL.revokeObjectURL = revokeObjectURL;
      playSpy.mockRestore();
      pauseSpy.mockRestore();
    }
  });
});

describe("Settings Appearance page Theme repositories (#1178)", () => {
  const REPO = "owner/themes";
  const COMMIT = "c".repeat(40);
  const entry = (path: string, label: string, canvas: string, blob: string, backdrop: "scene" | null = null) => ({
    path,
    label,
    seeds: { canvas },
    backdrop,
    blob,
    size: 100,
    meta: EMPTY_THEME_META,
  });
  const LISTING: ThemeRepositoryListingResult = {
    ok: true,
    listing: {
      repository: REPO,
      commit: COMMIT,
      skipped: 0,
      themes: [
        entry("new.json", "Fresh", "#1a1b26", "1".repeat(40)),
        entry("same.json", "Same", "#16161e", "2".repeat(40)),
        entry("moved.json", "Moved", "#101010", "3".repeat(40)),
        entry("grey.json", "Grey", "#808080", "4".repeat(40)),
      ],
    },
  };
  const SCENE_LISTING: ThemeRepositoryListingResult = {
    ok: true,
    listing: {
      ...LISTING.listing,
      themes: [entry("new.json", "Fresh", "#1a1b26", "1".repeat(40), "scene"), ...LISTING.listing.themes.slice(1)],
    },
  };
  const installedSource = (id: string, path: string, blob: string, scene = false): ThemeSource => ({
    ...sourceFromDraft(id, `Installed ${path}`, { canvas: "#16161e" }),
    origin: { repository: REPO, path, commit: "a".repeat(40), blob, animate: false },
    ...(scene
      ? { backdrop: { assetHash: "f".repeat(64), kind: "scene" as const, mime: "image/svg+xml" as const, blur: 12 } }
      : {}),
  });
  const INSTALLED = [installedSource("custom-same", "same.json", "2".repeat(40)), installedSource("custom-moved", "moved.json", "9".repeat(40))];

  const typeRepository = async (text: string): Promise<void> => {
    const input = document.querySelector<HTMLInputElement>('input[placeholder="owner/repo or https://github.com/owner/repo"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.form!.requestSubmit();
    });
  };
  const entryCard = (label: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="theme-repository-entry"]')].find((card) =>
      card.textContent?.includes(label),
    )!;
  const openListing = async (
    storedThemes: ThemeSource[],
    listing: ThemeRepositoryListingResult = LISTING,
  ): Promise<void> => {
    backendMock.browseThemeRepository.mockResolvedValueOnce(listing);
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [REPO], storedThemes }) });
    await renderSettings();
    await chooseShow(`repo:${REPO}`);
    await act(async () => {});
  };
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:preview");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });
  const previewDialog = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[role="dialog"][aria-label="Preview: Fresh"]');
  const openFreshPreview = async (): Promise<void> => {
    click(entryCard("Fresh").querySelector<HTMLButtonElement>('button[aria-label="Preview theme Fresh"]')!);
    await act(async () => {});
  };

  it("refuses an invalid repository locally without calling the host", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    await chooseShow("manage");
    await typeRepository("not a repo");
    expect(document.body.textContent).toContain("Enter a GitHub repository as owner/repo or its https://github.com address.");
    expect(backendMock.addThemeRepository).not.toHaveBeenCalled();
  });

  it("adds a repository and opens its listing", async () => {
    backendMock.addThemeRepository.mockResolvedValueOnce({ ok: true, repository: REPO });
    backendMock.browseThemeRepository.mockResolvedValueOnce(LISTING);
    useStore.setState({ settingsPage: "appearance", state: backendState({}) });
    await renderSettings();
    await chooseShow("manage");
    await typeRepository("https://github.com/Owner/Themes");
    expect(backendMock.addThemeRepository).toHaveBeenCalledWith("https://github.com/Owner/Themes");
    expect(backendMock.browseThemeRepository).toHaveBeenCalledWith(REPO, false);
  });

  it("shows Install, installed, Update and the gate failure per entry", async () => {
    await openListing(INSTALLED);
    expect(document.body.textContent).toContain("4 themes at commit ccccccc");
    expect(entryCard("Fresh").querySelector('button[aria-label="Install theme Fresh"]')).not.toBeNull();
    expect(entryCard("Same").textContent).toContain("Installed");
    expect(entryCard("Same").querySelector('button[aria-label^="Install"], button[aria-label^="Update"]')).toBeNull();
    expect(entryCard("Moved").querySelector('button[aria-label="Update theme Moved"]')).not.toBeNull();
    expect(entryCard("Grey").textContent).toMatch(/Fails \d+ colour checks; cannot be installed\./);
    expect(entryCard("Grey").querySelector('button[aria-label^="Install"], button[aria-label^="Update"]')).toBeNull();
    click(themeCard("Fresh"));
    expect(backendMock.setThemeId).not.toHaveBeenCalled();
  });

  it("at the cap disables Install but keeps Update", async () => {
    const fillers = Array.from({ length: STORED_THEMES_MAX - INSTALLED.length }, (_, i) =>
      sourceFromDraft(`custom-fill${i}`, `Fill ${i}`, { canvas: "#1a1b26" }),
    );
    await openListing([...INSTALLED, ...fillers]);
    expect(entryCard("Fresh").querySelector<HTMLButtonElement>('button[aria-label="Install theme Fresh"]')!.disabled).toBe(true);
    expect(entryCard("Fresh").textContent).toContain("Your themes are full");
    expect(entryCard("Moved").querySelector<HTMLButtonElement>('button[aria-label="Update theme Moved"]')!.disabled).toBe(false);
  });

  it("installs through the host with the listing's commit and reports the verdict", async () => {
    backendMock.installRepositoryTheme.mockResolvedValueOnce({
      ok: true,
      source: sourceFromDraft("custom-fresh-abcdef", "Fresh", { canvas: "#1a1b26" }),
    });
    await openListing(INSTALLED);
    click(entryCard("Fresh").querySelector<HTMLButtonElement>('button[aria-label="Install theme Fresh"]')!);
    await act(async () => {});
    expect(backendMock.installRepositoryTheme).toHaveBeenCalledWith({ repository: REPO, commit: COMMIT, path: "new.json" });
    expect(document.querySelector('[role="status"]')?.textContent).toBe("Installed Fresh.");
    expect(backendMock.setThemeId).not.toHaveBeenCalled();
  });

  it("labels a stored repository theme by its repository and offers Animate for its scene", async () => {
    const scene = installedSource("custom-scene", "scene.json", "5".repeat(40), true);
    useStore.setState({ settingsPage: "appearance", state: backendState({ storedThemes: [scene] }) });
    await renderSettings();
    expect(document.body.textContent).toContain(`from ${REPO}`);
    click(themeCard("Installed scene.json (from owner/themes)"));
    expect(backendMock.setThemeId).toHaveBeenCalledWith("custom-scene");
    const animate = document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Animate the backdrop of Installed scene.json"]',
    )!;
    expect(animate.getAttribute("aria-checked")).toBe("false");
    click(animate);
    expect(backendMock.setStoredThemeMotion).toHaveBeenCalledWith("custom-scene", true);
  });

  it("Preview downloads an uninstalled entry's backdrop once and shows it on the preview and the card", async () => {
    backendMock.previewRepositoryThemeBackdrop.mockResolvedValueOnce({
      ok: true,
      backdrop: { mime: "image/svg+xml", data: btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), blur: 12 },
    });
    await openListing(INSTALLED, SCENE_LISTING);
    await openFreshPreview();
    expect(backendMock.previewRepositoryThemeBackdrop).toHaveBeenCalledWith({
      repository: REPO,
      commit: COMMIT,
      path: "new.json",
    });
    expect(previewDialog()!.querySelector('img[src="blob:preview"]')).not.toBeNull();
    expect(entryCard("Fresh").querySelector('img[src="blob:preview"]')).not.toBeNull();
    click(
      [...previewDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.textContent === "Close",
      )!,
    );
    expect(previewDialog()).toBeNull();
    await openFreshPreview();
    expect(backendMock.previewRepositoryThemeBackdrop).toHaveBeenCalledTimes(1);
  });

  it("Preview names a backdrop the host refused and still paints the colours", async () => {
    const message = "a file GitHub served does not match the repository's commit";
    backendMock.previewRepositoryThemeBackdrop.mockResolvedValueOnce({ ok: false, message });
    await openListing(INSTALLED, SCENE_LISTING);
    await openFreshPreview();
    expect(previewDialog()!.textContent).toContain(`The backdrop could not be shown: ${message}`);
    expect(previewDialog()!.querySelector("img")).toBeNull();
  });

  it("Preview of an entry without a backdrop asks the host for nothing", async () => {
    await openListing(INSTALLED);
    await openFreshPreview();
    expect(previewDialog()).not.toBeNull();
    expect(backendMock.previewRepositoryThemeBackdrop).not.toHaveBeenCalled();
  });
});

describe("Settings Appearance page official theme repository (#1209)", () => {
  const OFFICIAL = "lankfordai/omp-ui-themes";
  const showOptions = (): string[] =>
    [...document.querySelectorAll<HTMLOptionElement>('select[aria-label="Show"] option')].map((o) => o.value);

  it("lists the official repository under Show without it being added, and not while off", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [] }) });
    await renderSettings();
    expect(showOptions()).toContain(`repo:${OFFICIAL}`);
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = "";
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [], officialThemes: false }) });
    await renderSettings();
    expect(showOptions()).not.toContain(`repo:${OFFICIAL}`);
  });

  it("the Manage switch turns it off, and the official row can be browsed but not removed", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [] }) });
    await renderSettings();
    await chooseShow("manage");
    expect(document.querySelector(`button[aria-label="Browse ${OFFICIAL}"]`)).not.toBeNull();
    expect(document.querySelector(`button[aria-label="Remove ${OFFICIAL}"]`)).toBeNull();
    click(document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="omp-ui themes"]')!);
    expect(backendMock.setOfficialThemes).toHaveBeenCalledWith(false);
  });

  it("keeps the official row in place while off, with Browse disabled", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [], officialThemes: false }) });
    await renderSettings();
    await chooseShow("manage");
    const browse = document.querySelector<HTMLButtonElement>(`button[aria-label="Browse ${OFFICIAL}"]`);
    expect(browse).not.toBeNull();
    expect(browse!.disabled).toBe(true);
  });
});

describe("Settings Appearance page theme wall filters, sort and paging (#1211)", () => {
  const REPO = "owner/themes";
  const meta = (patch: Partial<typeof EMPTY_THEME_META>) => ({ ...EMPTY_THEME_META, ...patch });
  const entry = (i: number, patch: Partial<typeof EMPTY_THEME_META> = {}, backdrop: "scene" | null = null) => ({
    path: `t${i}.json`,
    label: `Theme ${String(i).padStart(2, "0")}`,
    seeds: { canvas: "#1a1b26" },
    backdrop,
    blob: String(i % 10).repeat(40),
    size: 1,
    meta: meta(patch),
  });
  const listingOf = (themes: ReturnType<typeof entry>[]): ThemeRepositoryListingResult => ({
    ok: true,
    listing: { repository: REPO, commit: "c".repeat(40), skipped: 0, themes },
  });
  const labels = (): string[] =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="theme-repository-entry"]')].map(
      (card) => card.querySelector("span.truncate")!.textContent!,
    );
  const open = async (listing: ThemeRepositoryListingResult): Promise<void> => {
    backendMock.browseThemeRepository.mockResolvedValueOnce(listing);
    useStore.setState({ settingsPage: "appearance", state: backendState({ themeRepositories: [REPO], officialThemes: false }) });
    await renderSettings();
    await chooseShow(`repo:${REPO}`);
    await act(async () => {});
  };
  const tagButton = (tag: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="Filter by tag ${tag}"]`)!;
  const choose = async (label: string, value: string): Promise<void> => {
    const select = document.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const LISTING = listingOf([
    entry(1, { tags: ["warm"], author: "alice", description: "Sunset glow", added: "2026-01-01" }),
    entry(2, { tags: ["cool"], author: "bob", added: "2026-03-01" }, "scene"),
    entry(3, { tags: ["warm", "cool"], added: "2026-02-01" }),
    entry(4, {}),
  ]);

  it("tags narrow to any pressed tag, and Clear restores every card", async () => {
    await open(LISTING);
    click(tagButton("warm"));
    expect(labels()).toEqual(["Theme 01", "Theme 03"]);
    expect(tagButton("warm").getAttribute("aria-pressed")).toBe("true");
    click(tagButton("cool"));
    expect(labels()).toEqual(["Theme 01", "Theme 02", "Theme 03"]);
    click(buttonWithText("Clear tags")!);
    expect(labels()).toHaveLength(4);
  });

  it("No backdrop hides scene entries", async () => {
    await open(LISTING);
    click(
      [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Backdrop"] button')].find(
        (b) => b.textContent === "No backdrop",
      )!,
    );
    expect(labels()).toEqual(["Theme 01", "Theme 03", "Theme 04"]);
  });

  it("Animated filter includes local video backdrop themes and shows a video backdrop chip", async () => {
    const videoTheme: ThemeSource = {
      ...sourceFromDraft("custom-ridge-abcdef", "Autumn Ridge", { canvas: "#1a1b26" }),
      backdrop: { assetHash: "e".repeat(64), kind: "video", mime: "video/mp4", blur: 12 },
    };
    useStore.setState({ settingsPage: "appearance", state: backendState({ storedThemes: [videoTheme] }) });
    await renderSettings();
    const card = themeCard("Autumn Ridge (custom)");
    expect(card.textContent).toContain("Video backdrop");
    click(
      [...document.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Backdrop"] button')].find(
        (b) => b.textContent === "Animated",
      )!,
    );
    expect(document.querySelector('[aria-label="Autumn Ridge (custom) theme"]')).not.toBeNull();
  });

  it("search matches tags and authors as well as labels", async () => {
    await open(LISTING);
    const search = document.querySelector<HTMLInputElement>('input[aria-label="Search themes"]')!;
    const type = async (text: string): Promise<void> => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(search, text);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await type("bob");
    expect(labels()).toEqual(["Theme 02"]);
    await type("warm");
    expect(labels()).toEqual(["Theme 01", "Theme 03"]);
    await type("sunset");
    expect(labels()).toEqual(["Theme 01"]);
  });

  it("sorts by Name and Newest; Newest falls back to Default order where nothing is dated", async () => {
    await open(listingOf([entry(3, { added: "2026-02-01" }), entry(1, { added: "2026-01-01" }), entry(2, {})]));
    await choose("Sort", "name");
    expect(labels()).toEqual(["Theme 01", "Theme 02", "Theme 03"]);
    await choose("Sort", "newest");
    expect(labels()).toEqual(["Theme 03", "Theme 01", "Theme 02"]);
    await chooseShow("builtin");
    const sort = document.querySelector<HTMLSelectElement>('select[aria-label="Sort"]')!;
    expect([...sort.options].map((o) => o.value)).not.toContain("newest");
    expect(sort.value).toBe("default");
  });

  it("pages at 24 cards with a Show more button", async () => {
    await open(listingOf(Array.from({ length: 30 }, (_, i) => entry(i + 1))));
    expect(labels()).toHaveLength(24);
    click(buttonWithText("Show 6 more")!);
    expect(labels()).toHaveLength(30);
    expect(buttonWithText("Show 6 more")).toBeNull();
  });
});

describe("Settings Appearance page Share panel (#1212)", () => {
  const AUTHORED = sourceFromDraft("custom-night-abcdef", "Night Owl", { canvas: "#1a1b26" });
  const INSTALLED: ThemeSource = {
    ...sourceFromDraft("custom-dusk-abcdef", "Dusk Repo", { canvas: "#16161e" }),
    origin: { repository: "o/r", path: "a.json", commit: "a".repeat(40), blob: "b".repeat(40), animate: false },
  };
  const WITH_BACKDROP: ThemeSource = {
    ...sourceFromDraft("custom-scene-abcdef", "Scene Night", { canvas: "#1a1b26" }),
    backdrop: { assetHash: "f".repeat(64), kind: "scene", mime: "image/svg+xml", blur: 12 },
  };
  const downloads: { name: string; text: string }[] = [];
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  let blobs: Blob[] = [];
  beforeEach(() => {
    downloads.length = 0;
    blobs = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return `blob:${blobs.length}`;
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, text: "" });
    });
  });
  afterEach(() => {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    vi.restoreAllMocks();
  });

  const openShare = async (source: ThemeSource, stored: ThemeSource[] = [source]): Promise<void> => {
    useStore.setState({ settingsPage: "appearance", state: backendState({ storedThemes: stored }) });
    await renderSettings();
    click(themeCard(`${source.label} (custom)`));
    click(document.querySelector<HTMLButtonElement>(`button[aria-label="Share theme ${source.label}"]`)!);
  };
  const panel = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="theme-share"]');
  const field = (label: string): HTMLInputElement =>
    [...panel()!.querySelectorAll<HTMLLabelElement>("label")]
      .find((l) => l.textContent?.startsWith(label))!
      .querySelector<HTMLInputElement>("input")!;
  const type = async (input: HTMLInputElement, text: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const fill = async (): Promise<void> => {
    click(buttonWithText("cool")!);
    await type(field("Description"), "  A calm night.  ");
    click(panel()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
  };
  const saveTheme = (): HTMLButtonElement => buttonWithText("Save theme file")!;
  const saveDetails = (): HTMLButtonElement => buttonWithText("Save details file")!;

  it("offers Share on an authored theme and not on one installed from a repository", async () => {
    useStore.setState({ settingsPage: "appearance", state: backendState({ storedThemes: [AUTHORED, INSTALLED] }) });
    await renderSettings();
    click(themeCard("Night Owl (custom)"));
    expect(document.querySelector('button[aria-label="Share theme Night Owl"]')).not.toBeNull();
    click(themeCard("Dusk Repo (from o/r)"));
    expect(document.querySelector('button[aria-label="Share theme Dusk Repo"]')).toBeNull();
  });

  it("keeps both saves disabled until the details are valid, and caps tags at six", async () => {
    await openShare(AUTHORED);
    expect(field("File name").value).toBe("night-owl");
    expect(saveTheme().disabled).toBe(true);
    await fill();
    expect(saveTheme().disabled).toBe(false);
    expect(saveDetails().disabled).toBe(false);
    await type(field("File name"), "Night Owl");
    expect(panel()!.textContent).toContain("Use lowercase letters, digits and single hyphens, 64 characters at most.");
    expect(saveTheme().disabled).toBe(true);
    await type(field("File name"), "night-owl");
    await type(field("GitHub username"), "not a user");
    expect(panel()!.textContent).toContain("That is not a GitHub username.");
    expect(saveDetails().disabled).toBe(true);
    await type(field("GitHub username"), "");
    for (const tag of ["warm", "minimal", "retro", "cozy", "pastel"]) click(buttonWithText(tag)!);
    expect(buttonWithText("space")!.disabled).toBe(true);
    expect(buttonWithText("cool")!.disabled).toBe(false);
  });

  it("Save details file downloads a details file the repository accepts", async () => {
    await openShare(AUTHORED);
    await fill();
    click(saveDetails());
    expect(downloads.map((d) => d.name)).toEqual(["night-owl.details.json"]);
    const parsed = parseThemeDetails(await blobs[0]!.text());
    expect(parsed).toEqual({ ok: true, details: { tags: ["cool"], description: "A calm night.", author: null } });
  });

  it("Save theme file refuses a missing backdrop and an export error, downloading nothing", async () => {
    await openShare(WITH_BACKDROP);
    await fill();
    backendMock.readThemeBackdrop.mockResolvedValueOnce(null);
    click(saveTheme());
    await act(async () => {});
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toBe("This theme's backdrop is not available on this host, so the file would be incomplete.");
    backendMock.readThemeBackdrop.mockRejectedValueOnce(new Error("no backdrop channel"));
    click(saveTheme());
    await act(async () => {});
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toContain("no backdrop channel");
    expect(downloads).toEqual([]);
  });

  it("shares a video-backdrop theme within 16 MiB and refuses one over 16 MiB", async () => {
    const WITH_VIDEO: ThemeSource = {
      ...sourceFromDraft("custom-video-abcdef", "Video Night", { canvas: "#1a1b26" }),
      backdrop: { assetHash: "d".repeat(64), kind: "video", mime: "video/mp4", blur: 12 },
    };
    await openShare(WITH_VIDEO);
    expect(panel()!.querySelector('[role="alert"]')).toBeNull();
    await fill();
    expect(saveDetails().disabled).toBe(false);
    expect(saveTheme().disabled).toBe(false);

    const mp4 = Buffer.from([
      0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d,
    ]).toString("base64");
    backendMock.readThemeBackdrop.mockResolvedValueOnce({ mime: "video/mp4", data: mp4 });
    click(saveTheme());
    await act(async () => {});
    expect(panel()!.querySelector('[role="alert"]')).toBeNull();
    expect(downloads.map((d) => d.name)).toEqual(["video-night.json"]);

    const oversized = Buffer.alloc(16 * 1024 * 1024 + 1).toString("base64");
    backendMock.readThemeBackdrop.mockResolvedValueOnce({ mime: "video/mp4", data: oversized });
    click(saveTheme());
    await act(async () => {});
    expect(panel()!.querySelector('[role="alert"]')?.textContent).toBe(
      "The official repository accepts video backdrops up to 16 MiB; this one is larger.",
    );
    expect(downloads.map((d) => d.name)).toEqual(["video-night.json"]);
  });

  it("closes when the theme is removed while the panel is open", async () => {
    await openShare(AUTHORED);
    expect(panel()).not.toBeNull();
    await act(async () => {
      useStore.setState({ state: backendState({ storedThemes: [] }) });
    });
    expect(panel()).toBeNull();
  });
});

describe("Settings omp Subagent concurrency section (issue #569)", () => {
  const concurrencyEntry = (): OmpSettingsSnapshot["entries"][number] => ({
    key: "task.maxConcurrency",
    type: "number",
    description: "Maximum number of subagents running concurrently",
    value: 32,
    globalValue: 32,
    options: null,
    layer: "default",
  });

  /** Seeds Models & Providers -> Roles & Subagents (Global) or Subagents & Spend (Project). */
  function seedConcurrency(scope: "global" | "project" = "global", focused = true): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: [concurrencyEntry()],
    });
    backendMock.getProjectMaxConcurrency.mockResolvedValue({
      value: undefined,
      layer: { shape: "absent" as const },
    });
    const tab = tabInfo();
    const project = {
      id: "p1",
      path: "/project",
      name: "project",
      addedAt: "2026-01-01T00:00:00Z",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      icon: null,
      workspacePolicy: null,
      worktreeSetup: null,
      swarmModels: null,
      repositoryKey: null,
    };
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope,
        domain: "models",
        subTab: scope === "project" ? "subagents" : "roles",
        projectCwd: focused ? "/project" : null,
        instanceId: null,
      },
      state: backendState({ projects: focused ? [{ project, sessions: [] }] : [] }),
      tabs: focused ? [tab] : [],
      activeTabId: focused ? tab.tabId : null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const field = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input[aria-label="task.maxConcurrency"]')!;

  async function commitNumber(value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field(), value);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("renders the section in Global scope and commits the global layer through omp config set", async () => {
    seedConcurrency("global");
    await renderSettings();
    expect(document.body.textContent).toContain("Subagent concurrency");

    expect(field().value).toBe("32");
    await commitNumber("8");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("task.maxConcurrency", 8);
    expect(backendMock.setProjectMaxConcurrency).not.toHaveBeenCalled();
  });

  it("writes the project channel in Project scope", async () => {
    seedConcurrency("project");
    await renderSettings();
    expect(backendMock.getProjectMaxConcurrency).toHaveBeenCalledWith("/project");

    await commitNumber("8");
    expect(backendMock.setProjectMaxConcurrency).toHaveBeenCalledWith("/project", 8);
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
  });

  it("clear deletes the project override in Project scope", async () => {
    seedConcurrency("project");
    backendMock.getProjectMaxConcurrency.mockResolvedValueOnce({
      value: "8",
      layer: { shape: "value" as const, value: "8" },
    });
    await renderSettings();
    const clear = buttonWithText("Clear")!;
    expect(clear.disabled).toBe(false);
    click(clear);
    expect(backendMock.setProjectMaxConcurrency).toHaveBeenCalledWith("/project", null);
  });

  it("explains an unsupported project shape and disables the input in Project scope", async () => {
    seedConcurrency("project");
    backendMock.getProjectMaxConcurrency.mockResolvedValueOnce({
      value: undefined,
      layer: {
        shape: "unsupported" as const,
        line: 2,
        reason: "/project/.omp/config.yml:2: flow mapping",
      },
    });
    await renderSettings();
    expect(document.body.textContent).toContain(
      "This project's task.maxConcurrency can't be edited here",
    );
    expect(field().disabled).toBe(true);
  });

  it("uses global scope with no session focused and disables Project header pill with no projects", async () => {
    seedConcurrency("global", false);
    await renderSettings();
    const scopeButtons = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Settings scope"] button'),
    ];
    expect(scopeButtons[0]!.disabled).toBe(false);
    // Project scope stays enabled even with 0 projects because local Chat scope is always available (#1740).
    expect(scopeButtons[1]!.disabled).toBe(false);
    await commitNumber("12");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("task.maxConcurrency", 12);
    expect(backendMock.getProjectMaxConcurrency).not.toHaveBeenCalled();
  });

  it("renders nothing when omp predates the key", async () => {
    backendMock.readOmpSettings.mockResolvedValue(emptyOmpSettings);
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "models",
        subTab: "roles",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    expect(document.body.textContent).not.toContain("Subagent concurrency");
    expect(field()).toBeNull();
  });
});

describe("Settings omp Spend caps section (issue #952)", () => {
  const capEntry = (
    key: "session.warnCost" | "session.maxCost",
    patch: Partial<OmpSettingsSnapshot["entries"][number]> = {},
  ): OmpSettingsSnapshot["entries"][number] => ({
    key,
    type: "number",
    description: "",
    value: undefined,
    globalValue: undefined,
    options: null,
    layer: "default",
    ...patch,
  });

  const absent = { value: undefined, layer: { shape: "absent" as const } };

  /** Seeds Models & Providers -> Spend caps (Global) or Subagents & Spend (Project). */
  function seedCaps(
    entries: OmpSettingsSnapshot["entries"],
    project: ProjectSpendCapsResult = { warnCost: absent, maxCost: absent },
    scope: "global" | "project" = "global",
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries });
    backendMock.getProjectSpendCaps.mockResolvedValue(project);
    const tab = tabInfo();
    const projectRec = {
      id: "p1",
      path: "/project",
      name: "project",
      addedAt: "2026-01-01T00:00:00Z",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      icon: null,
      workspacePolicy: null,
      worktreeSetup: null,
      swarmModels: null,
      repositoryKey: null,
    };
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope,
        domain: "models",
        subTab: scope === "project" ? "subagents" : "spend",
        projectCwd: "/project",
        instanceId: null,
      },
      state: backendState({ projects: [{ project: projectRec, sessions: [] }] }),
      tabs: [tab],
      activeTabId: tab.tabId,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const field = (key: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${key}"]`)!;

  /** The clear button sharing the field's row. */
  const clearFor = (key: string): HTMLButtonElement =>
    field(key).parentElement!.querySelector<HTMLButtonElement>("button")!;

  async function commitNumber(key: string, value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field(key), value);
      field(key).dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field(key).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("renders nothing when omp publishes neither key", async () => {
    seedCaps([]);
    await renderSettings();
    expect(document.body.querySelector(".settings-body")?.textContent).not.toContain("Spend caps");
    expect(field("session.maxCost")).toBeNull();
    expect(backendMock.getProjectSpendCaps).not.toHaveBeenCalled();
  });

  it("commits Global spend caps through omp config set", async () => {
    seedCaps(
      [
        capEntry("session.warnCost", { value: 1, layer: "project" }),
        capEntry("session.maxCost", { value: 3, globalValue: 3, layer: "global" }),
      ],
      { warnCost: { value: "1", layer: { shape: "value" as const, value: "1" } }, maxCost: absent },
      "global",
    );
    await renderSettings();
    expect(document.body.textContent).toContain("Spend caps");
    expect(backendMock.getProjectSpendCaps).toHaveBeenCalledWith("/project");
    expect(field("session.maxCost").value).toBe("3");
    expect(field("session.warnCost").value).toBe("");
    expect(field("session.maxCost").step).toBe("0.01");

    await commitNumber("session.maxCost", "2.5");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("session.maxCost", 2.5);
    expect(backendMock.setProjectSpendCap).not.toHaveBeenCalled();
  });

  it("writes the project file in Project scope", async () => {
    seedCaps(
      [
        capEntry("session.warnCost"),
        capEntry("session.maxCost", { value: 1, layer: "project" }),
      ],
      { warnCost: absent, maxCost: { value: "1", layer: { shape: "value" as const, value: "1" } } },
      "project",
    );
    await renderSettings();
    expect(field("session.maxCost").value).toBe("1");

    await commitNumber("session.maxCost", "2.5");
    expect(backendMock.setProjectSpendCap).toHaveBeenCalledWith("/project", "maxCost", 2.5);
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
  });

  it.each([
    { scope: "global" as const, raw: "0" },
    { scope: "global" as const, raw: "-1" },
    { scope: "project" as const, raw: "0" },
    { scope: "project" as const, raw: "-1" },
  ])("refuses $raw at $scope without writing", async ({ scope, raw }) => {
    seedCaps([capEntry("session.warnCost"), capEntry("session.maxCost")], undefined, scope);
    await renderSettings();
    expect(document.body.textContent).not.toContain("Enter an amount above $0.");

    await commitNumber("session.maxCost", raw);
    expect(document.body.textContent).toContain("Enter an amount above $0.");
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
    expect(backendMock.setProjectSpendCap).not.toHaveBeenCalled();
  });

  it("clears the global stop amount through omp config reset", async () => {
    seedCaps([
      capEntry("session.warnCost"),
      capEntry("session.maxCost", { value: 3, globalValue: 3, layer: "global" }),
    ]);
    await renderSettings();
    expect(clearFor("session.warnCost").disabled).toBe(true);

    const clear = clearFor("session.maxCost");
    expect(clear.disabled).toBe(false);
    click(clear);
    expect(backendMock.resetOmpSetting).toHaveBeenCalledWith("session.maxCost");
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
    expect(backendMock.setProjectSpendCap).not.toHaveBeenCalled();
  });

  it("notes a warning amount at or above the stop amount", async () => {
    seedCaps([
      capEntry("session.warnCost", { value: 5, globalValue: 5, layer: "global" }),
      capEntry("session.maxCost", { value: 2, globalValue: 2, layer: "global" }),
    ]);
    await renderSettings();
    expect(document.body.textContent).toContain(
      "The warning amount is at or above the stop amount",
    );
  });

  it("omits the order note when the warning amount is below the stop amount", async () => {
    seedCaps([
      capEntry("session.warnCost", { value: 1, globalValue: 1, layer: "global" }),
      capEntry("session.maxCost", { value: 2, globalValue: 2, layer: "global" }),
    ]);
    await renderSettings();
    expect(document.body.textContent).not.toContain(
      "The warning amount is at or above the stop amount",
    );
  });
});

describe("Settings omp page judge role row (issue #669)", () => {
  const catalog = {
    models: [
      { selector: "openrouter/typesafe/jev-1.13", name: "Jev 1.13" },
      { selector: "local/jev-mini", name: "Jev Mini" },
    ],
    discovered: true,
    error: null,
  };

  function seedJudge(record: Record<string, unknown>): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: [
        {
          key: "modelRoles",
          type: "record",
          description: "",
          value: record,
          globalValue: undefined,
          options: null,
          layer: "global",
        },
      ],
    });
    backendMock.readJudgeModels.mockResolvedValue(catalog);
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "models",
        subTab: "roles",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const judgeField = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input[aria-label="Model role judge"]')!;

  const judgeOptions = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Model role judge"] button',
    ),
  ];

  async function openBrowse(): Promise<void> {
    // Chat rows carry their own browse… buttons now (#797); the judge row's
    // is the one beside its own field.
    const browse = judgeField().parentElement!.querySelector<HTMLButtonElement>("button")!;
    await act(async () => {
      click(browse);
    });
  }

  async function commitText(value: string): Promise<void> {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(judgeField(), value);
      judgeField().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      judgeField().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("renders the judge row beside the chat roles without probing", async () => {
    seedJudge({ default: "anthropic/claude-opus" });
    await renderSettings();
    expect(judgeField()).not.toBeNull();
    expect(
      document.querySelector('input[aria-label="Model role default"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('input[aria-label="Model role advisor"]'),
    ).not.toBeNull();
    expect(backendMock.readJudgeModels).not.toHaveBeenCalled();
  });

  it("lazily lists the catalog on Browse and commits the merged record", async () => {
    seedJudge({ default: "anthropic/claude-opus", web: "web/brave" });
    await renderSettings();
    await openBrowse();
    expect(backendMock.readJudgeModels).toHaveBeenCalledTimes(1);
    expect(judgeOptions().map((b) => b.textContent)).toEqual([
      "Unset — omp's built-in judge chain",
      "Jev 1.13 · openrouter/typesafe/jev-1.13",
      "Jev Mini · local/jev-mini",
    ]);
    await act(async () => {
      click(judgeOptions()[1]!);
    });
    // The whole merged record goes out (replace-not-merge); the sibling web
    // value survives; the selector is committed verbatim, no :level appended.
    expect(backendMock.writeOmpSetting).toHaveBeenCalledTimes(1);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
      default: "anthropic/claude-opus",
      web: "web/brave",
      judge: "openrouter/typesafe/jev-1.13",
    });
  });

  it("shows a stored value outside the catalog pressed and labelled", async () => {
    seedJudge({ judge: "openrouter/jev-2:latest" });
    await renderSettings();
    await openBrowse();
    const outside = judgeOptions().find((b) =>
      b.textContent!.includes("not in omp's catalog"),
    )!;
    expect(outside.textContent).toBe("openrouter/jev-2:latest · not in omp's catalog");
    expect(outside.getAttribute("aria-pressed")).toBe("true");
  });

  it("commits an unset pick that deletes only the judge key", async () => {
    seedJudge({ default: "x/y", judge: "openrouter/typesafe/jev-1.13" });
    await renderSettings();
    await openBrowse();
    await act(async () => {
      click(judgeOptions()[0]!); // Unset
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
      default: "x/y",
    });
  });

  it("renders the failure note and keeps the field working when undiscovered", async () => {
    seedJudge({});
    backendMock.readJudgeModels.mockResolvedValueOnce({
      models: [],
      discovered: false,
      error: "omp binary not found",
    });
    await renderSettings();
    await openBrowse();
    expect(document.body.textContent).toContain(
      "Could not read omp's judge catalog: omp binary not found",
    );
    await commitText("openrouter/manual-judge");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
      judge: "openrouter/manual-judge",
    });
  });
});

describe("Settings omp speech (TTS) model role row (issue #1816)", () => {
  const ttsCatalog: TtsModelSnapshot = {
    models: [
      { selector: "xiaomi/mimo-v2.5-tts", name: "MiMo v2.5 TTS" },
      { selector: "local/phonon-v1", name: "Phonon Local" },
    ],
    discovered: true,
    error: null,
  };

  function seedSpeech(roles: Record<string, unknown>, catalog = ttsCatalog): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      entries: [
        {
          key: "modelRoles",
          type: "record",
          description: "Model role assignments",
          value: roles,
          globalValue: roles,
          options: null,
          layer: "global",
        },
      ],
    });
    backendMock.readTtsModels.mockResolvedValue(catalog);
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "models",
        subTab: "roles",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  const speechField = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input[aria-label="Model role speech"]')!;

  const speechOptions = (): HTMLButtonElement[] => [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="group"][aria-label="Model role speech"] button',
    ),
  ];

  async function openSpeechBrowse(): Promise<void> {
    const browse = speechField().parentElement!.querySelector<HTMLButtonElement>("button")!;
    await act(async () => {
      click(browse);
    });
  }

  it("renders speech row without probing, then lists tts catalog on Browse and commits merged record", async () => {
    seedSpeech({ default: "anthropic/claude-opus", judge: "openrouter/typesafe/jev-1.13" });
    await renderSettings();
    expect(speechField()).not.toBeNull();
    expect(backendMock.readTtsModels).not.toHaveBeenCalled();

    await openSpeechBrowse();
    expect(backendMock.readTtsModels).toHaveBeenCalledTimes(1);
    expect(speechOptions().map((b) => b.textContent)).toEqual([
      "Unset — omp's built-in speech chain",
      "MiMo v2.5 TTS · xiaomi/mimo-v2.5-tts",
      "Phonon Local · local/phonon-v1",
    ]);

    await act(async () => {
      click(speechOptions()[1]!);
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("modelRoles", {
      default: "anthropic/claude-opus",
      judge: "openrouter/typesafe/jev-1.13",
      speech: "xiaomi/mimo-v2.5-tts",
    });
  });

  it("shows an out-of-catalog speech selector pressed and labelled verbatim", async () => {
    seedSpeech({ speech: "openai/gpt-4o-mini-tts:hd" });
    await renderSettings();
    await openSpeechBrowse();
    const outside = speechOptions().find((b) =>
      b.textContent!.includes("not in omp's catalog"),
    )!;
    expect(outside.textContent).toBe("openai/gpt-4o-mini-tts:hd · not in omp's catalog");
    expect(outside.getAttribute("aria-pressed")).toBe("true");
  });
});


describe("Settings omp Tool approval section (issue #681)", () => {
  const approvalEntry = (globalValue?: string): OmpSettingsSnapshot["entries"][number] => ({
    key: "tools.approvalMode",
    type: "enum",
    description: "Approval policy for tool calls",
    value: globalValue ?? "yolo",
    globalValue,
    options: null,
    layer: "default",
  });

  /** Seeds Tools & Safety -> Approvals & Guards (Global) or Tool approval (Project). */
  function seedApproval(
    entry: OmpSettingsSnapshot["entries"][number],
    scope: "global" | "project" = "global",
    focused = true,
    ompUpdate: OmpUpdateState = idleOmpUpdate,
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries: [entry] });
    backendMock.getProjectApprovalMode.mockResolvedValue({
      value: undefined,
      layer: { shape: "absent" as const },
    });
    const tab = tabInfo();
    const projectRec = {
      id: "p1",
      path: "/project",
      name: "project",
      addedAt: "2026-01-01T00:00:00Z",
      lastModel: null,
      lastThinkingLevel: null,
      lastAdvisor: null,
      lastAdvisorModel: null,
      defaultModel: null,
      defaultAdvisorModel: null,
      browserClock: false,
      councilRoster: null,
      knowledgeHome: null,
      icon: null,
      workspacePolicy: null,
      worktreeSetup: null,
      swarmModels: null,
      repositoryKey: null,
    };
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope,
        domain: "safety",
        subTab: scope === "project" ? "approval" : "approvals",
        projectCwd: focused ? "/project" : null,
        instanceId: null,
      },
      state: backendState({ projects: focused ? [{ project: projectRec, sessions: [] }] : [] }),
      tabs: focused ? [tab] : [],
      activeTabId: focused ? tab.tabId : null,
      appUpdate: appUpdateState({}),
      ompUpdate,
      rpc: {},
      exited: {},
    });
  }

  const cachedOption = (): HTMLOptionElement =>
    [...select().options].find((o) => o.value === "always-ask-cached")!;

  const forgetButton = (): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Forget remembered approvals",
    )!;

  const select = (): HTMLSelectElement =>
    document.querySelector<HTMLSelectElement>('select[aria-label="tools.approvalMode"]')!;

  async function pick(value: string): Promise<void> {
    await act(async () => {
      select().value = value;
      select().dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("renders the section in Global scope and commits the global tier through omp config set", async () => {
    seedApproval(approvalEntry("yolo"), "global");
    await renderSettings();
    expect(document.body.textContent).toContain("Tool approval");

    expect([...select().options].map((o) => o.value)).toEqual([
      "always-ask",
      "always-ask-cached",
      "write",
      "yolo",
    ]);
    await pick("write");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tools.approvalMode", "write");
    expect(backendMock.setProjectApprovalMode).not.toHaveBeenCalled();
  });

  it("writes the project channel in Project scope", async () => {
    seedApproval(approvalEntry("yolo"), "project");
    await renderSettings();
    expect(backendMock.getProjectApprovalMode).toHaveBeenCalledWith("/project");
    expect(select().value).toBe("inherit");
    expect([...select().options].map((o) => o.value)).toEqual([
      "inherit",
      "always-ask",
      "always-ask-cached",
      "write",
      "yolo",
    ]);
    await pick("always-ask");
    expect(backendMock.setProjectApprovalMode).toHaveBeenCalledWith("/project", "always-ask");
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
  });

  it("inherit on the project layer deletes the override", async () => {
    seedApproval(approvalEntry("yolo"), "project");
    backendMock.getProjectApprovalMode.mockResolvedValueOnce({
      value: "write",
      layer: { shape: "value" as const, value: "write" },
    });
    await renderSettings();
    expect(select().value).toBe("write");
    await pick("inherit");
    expect(backendMock.setProjectApprovalMode).toHaveBeenCalledWith("/project", null);
  });

  it("shows the unset placeholder at the global layer with no delete write", async () => {
    seedApproval(approvalEntry(undefined), "global");
    await renderSettings();
    expect(select().value).toBe("");
    await pick("inherit");
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
  });

  it("renders nothing when omp predates the key", async () => {
    backendMock.readOmpSettings.mockResolvedValue(emptyOmpSettings);
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "safety",
        subTab: "approvals",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    await renderSettings();
    expect(document.body.textContent).not.toContain("Tool approval");
    expect(backendMock.getProjectApprovalMode).not.toHaveBeenCalled();
  });

  it("gates always-ask-cached on the installed omp version (issue #950)", async () => {
    seedApproval(approvalEntry("yolo"), "project");
    await renderSettings();
    expect(cachedOption().disabled).toBe(true);
    expect(document.body.textContent).toContain(
      `always-ask-cached needs omp ${"18.12.3"} or later.`,
    );
  });

  it("enables always-ask-cached at omp 18.12.3 and writes it to the project layer", async () => {
    seedApproval(approvalEntry("yolo"), "project", true, { ...idleOmpUpdate, installedVersion: "18.12.3" });
    await renderSettings();
    expect(cachedOption().disabled).toBe(false);
    expect(document.body.textContent).not.toContain(
      `always-ask-cached needs omp ${"18.12.3"} or later.`,
    );
    await pick("always-ask-cached");
    expect(backendMock.setProjectApprovalMode).toHaveBeenCalledWith("/project", "always-ask-cached");
  });

  it("disables forget when the focused session does not advertise /forget-approvals", async () => {
    seedApproval(approvalEntry("yolo"), "global");
    useStore.setState({ rpc: { "tab-test": rpcTabState({ commands: [] }) } });
    await renderSettings();
    expect(forgetButton().disabled).toBe(true);
    expect(document.body.textContent).toContain("Focus a running session on this computer to forget remembered approvals.");
  });

  it("runs /forget-approvals in the focused session", async () => {
    const realRun = useStore.getState().runSlashCommand;
    const runSlashCommand = vi.fn(async () => {});
    seedApproval(approvalEntry("yolo"), "global");
    useStore.setState({
      runSlashCommand,
      rpc: {
        "tab-test": rpcTabState({
          commands: [{ name: "forget-approvals", description: "Forget remembered approvals" }],
        }),
      },
    });
    try {
      await renderSettings();
      expect(forgetButton().disabled).toBe(false);
      await act(async () => {
        forgetButton().click();
      });
      expect(runSlashCommand).toHaveBeenCalledWith("tab-test", "/forget-approvals");
      expect(document.body.textContent).toContain("Sent — omp's reply is in the focused session's transcript.");
    } finally {
      useStore.setState({ runSlashCommand: realRun });
    }
  });
});

describe("Settings General audio device row (issue #857)", () => {
  const seedGeneral = (audioInputDevice: string | null, audioOutputDevice: string | null): void => {
    useStore.setState({
      settingsPage: "appearance",
      settingsTarget: {
        scope: "global",
        domain: "appearance",
        subTab: "notifications",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState({ audioInputDevice, audioOutputDevice }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  };
  const group = (label: string): HTMLButtonElement[] => [
    ...document.body.querySelectorAll<HTMLButtonElement>(`[role="group"][aria-label="${label}"] button`),
  ];
  const pressedIn = (label: string): string | null =>
    group(label).find((button) => button.getAttribute("aria-pressed") === "true")?.textContent ?? null;
  const audioSnapshot = (overrides: Partial<AudioDevicesSnapshot> = {}): AudioDevicesSnapshot => ({
    devices: [
      { id: "AT2020 USB", isDefaultInput: true, isDefaultOutput: false, hasInput: true, hasOutput: false },
      { id: "Schiit Unison Universal Dac", isDefaultInput: false, isDefaultOutput: true, hasInput: false, hasOutput: true },
    ],
    currentInput: null,
    currentOutput: null,
    supported: true,
    error: null,
    ...overrides,
  });

  it("splits the devices into capability-correct Input and Output lists with per-role chips", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue(audioSnapshot());
    seedGeneral("AT2020 USB", null);
    await renderSettings();

    // The mic lives only in the Input list; the DAC only in the Output list.
    expect(group("Input").some((b) => b.textContent?.startsWith("AT2020 USB"))).toBe(true);
    expect(group("Input").some((b) => b.textContent?.includes("Schiit"))).toBe(false);
    expect(group("Output").some((b) => b.textContent?.startsWith("Schiit Unison Universal Dac"))).toBe(true);
    expect(group("Output").some((b) => b.textContent?.includes("AT2020"))).toBe(false);

    // Each list carries its own System default row.
    expect(group("Input")[0]!.textContent).toBe("System default");
    expect(group("Output")[0]!.textContent).toBe("System default");

    // Per-role DEFAULT chips: mic in Input, DAC in Output.
    expect(group("Input").find((b) => b.textContent?.startsWith("AT2020 USB"))!.textContent).toBe(
      "AT2020 USBDefault",
    );
    expect(group("Output").find((b) => b.textContent?.startsWith("Schiit"))!.textContent).toBe(
      "Schiit Unison Universal DacDefault",
    );

    // Pressed state presses per role against its own stored value.
    expect(pressedIn("Input")).toContain("AT2020 USB");
    expect(pressedIn("Output")).toBe("System default");
  });

  it("clicking the DAC in the Output list commits the output role only", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue(audioSnapshot({ currentInput: "AT2020 USB" }));
    seedGeneral("AT2020 USB", null);
    await renderSettings();
    const dac = group("Output").find((b) => b.textContent?.startsWith("Schiit"))!;
    click(dac);
    expect(backendMock.setAudioDevice).toHaveBeenCalledWith("output", "Schiit Unison Universal Dac");
    // The input list's selection is untouched — no input-role call.
    expect(backendMock.setAudioDevice.mock.calls.every(([role]) => role !== "input")).toBe(true);
    expect(pressedIn("Input")).toContain("AT2020 USB");
  });

  it("a dual-role card appears in both lists with independent pressed rows", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue(
      audioSnapshot({
        devices: [
          { id: "Ryzen HD Audio Controller", isDefaultInput: true, isDefaultOutput: true, hasInput: true, hasOutput: true },
        ],
        currentInput: "Ryzen HD Audio Controller",
        currentOutput: null,
      }),
    );
    seedGeneral("Ryzen HD Audio Controller", null);
    await renderSettings();
    expect(pressedIn("Input")).toBe("Ryzen HD Audio ControllerDefault");
    expect(pressedIn("Output")).toBe("System default");
    const outRow = group("Output").find((b) => b.textContent?.startsWith("Ryzen HD Audio Controller"))!;
    expect(outRow.getAttribute("aria-pressed")).toBe("false");
    click(outRow);
    expect(backendMock.setAudioDevice).toHaveBeenCalledWith("output", "Ryzen HD Audio Controller");
  });

  it("each list's System default clears only its role", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue(
      audioSnapshot({
        devices: [{ id: "AT2020 USB", isDefaultInput: false, isDefaultOutput: false, hasInput: true, hasOutput: false }],
        currentInput: "AT2020 USB",
        currentOutput: "AT2020 USB",
      }),
    );
    seedGeneral("AT2020 USB", "AT2020 USB");
    await renderSettings();
    click(group("Output")[0]!);
    expect(backendMock.setAudioDevice).toHaveBeenCalledWith("output", null);
    expect(backendMock.setAudioDevice.mock.calls.every(([role]) => role === "output")).toBe(true);
  });

  it("shows a stored role value the live list lost for that role as not connected", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue(
      audioSnapshot({
        devices: [{ id: "USB DAC", isDefaultInput: false, isDefaultOutput: true, hasInput: false, hasOutput: true }],
        currentInput: "AT2020 USB",
        currentOutput: "USB DAC",
      }),
    );
    seedGeneral("AT2020 USB", "USB DAC");
    await renderSettings();
    // The legacy output-only seed shows in the Input list as not connected;
    // the DAC exists for output, so the Output list shows it live.
    expect(pressedIn("Input")).toBe("AT2020 USB (not connected)");
    expect(pressedIn("Output")).toBe("USB DACDefault");
  });

  it("the unsupported snapshot collapses to two disabled System defaults with the platform hint", async () => {
    platform.electron = true;
    backendMock.readAudioDevices.mockResolvedValue({
      devices: [],
      currentInput: null,
      currentOutput: null,
      supported: false,
      error: "device selection is not yet supported on this platform",
    });
    seedGeneral(null, null);
    await renderSettings();
    for (const label of ["Input", "Output"]) {
      expect(group(label)).toHaveLength(1);
      expect(group(label)[0]!.disabled).toBe(true);
      expect(group(label)[0]!.textContent).toBe("System default");
    }
    expect(document.body.textContent).toContain(
      "Device selection isn’t supported on this platform yet",
    );
  });

  it("a remote web client never sees the row", async () => {
    platform.electron = false;
    seedGeneral(null, null);
    await renderSettings();
    expect(document.body.textContent).not.toContain("Audio device");
    expect(backendMock.readAudioDevices).not.toHaveBeenCalled();
  });
});

describe("Settings omp Sharpshooter and status line rows (issue #887)", () => {
  function seedOmp(
    entries: OmpSettingsSnapshot["entries"],
    domain: "sessions" | "appearance" = "sessions",
    subTab = "context",
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries });
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain,
        subTab,
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  /** Unmounts the previous render so one test can observe two snapshots. */
  async function remount(
    entries: OmpSettingsSnapshot["entries"],
    domain: "sessions" | "appearance" = "appearance",
    subTab = "display",
  ): Promise<void> {
    if (root !== null) {
      act(() => root!.unmount());
      root = null;
      document.body.replaceChildren();
    }
    seedOmp(entries, domain, subTab);
    await renderSettings();
  }

  const sharpsEntry = (): OmpSettingsSnapshot["entries"][number] => ({
    key: "sharpshooter.minPromptLength",
    type: "number" as const,
    description: "",
    value: 16,
    globalValue: 16,
    options: null,
    layer: "global" as const,
  });

  // The section's merge base is the global layer, so fixtures carry the
  // record in globalValue (value mirrors it, as a real snapshot would when
  // no project layer overrides the key).
  const statusLineEntry = (
    record: Record<string, unknown>,
  ): OmpSettingsSnapshot["entries"][number] => ({
    key: "statusLine.segmentOptions",
    type: "record" as const,
    description: "",
    value: record,
    globalValue: record,
    options: null,
    layer: "global" as const,
  });

  const showProfileSwitch = (): HTMLElement =>
    document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="statusLine.segmentOptions"]',
    )!;

  it("renders the Sharpshooter row and commits a typed minimum prompt length", async () => {
    seedOmp([sharpsEntry()]);
    await renderSettings();

    expect(document.body.textContent).toContain("Sharpshooter");
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="sharpshooter.minPromptLength"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("16");

    // Number rows commit on Enter through CommitField, like the speed rows.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "24");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "sharpshooter.minPromptLength",
      24,
    );
  });

  it("omits both sections on an omp that predates the keys", async () => {
    seedOmp([]);
    await renderSettings();
    expect(document.body.textContent).not.toContain("Sharpshooter");
    expect(document.body.textContent).not.toContain("Status line");
    expect(
      document.querySelector('input[aria-label="sharpshooter.minPromptLength"]'),
    ).toBeNull();
    expect(backendMock.writeOmpSetting).not.toHaveBeenCalled();
  });

  it("reflects omp's show-profile default: on unless pi.showProfile is false", async () => {
    await remount([statusLineEntry({})]);
    expect(document.body.textContent).toContain("Status line");
    expect(document.body.textContent).toContain("Show profile name");
    // Absent record and absent pi block both mean "shown" in omp.
    expect(showProfileSwitch().getAttribute("aria-checked")).toBe("true");

    await remount([statusLineEntry({ pi: { showProfile: false } })]);
    expect(showProfileSwitch().getAttribute("aria-checked")).toBe("false");
  });

  it("merges the flag write so sibling segments survive (issue #887)", async () => {
    seedOmp([statusLineEntry({ pi: { showProfile: false }, git: { dirty: true } })], "appearance", "display");
    await renderSettings();
    expect(showProfileSwitch().getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      click(showProfileSwitch());
    });
    // A raw record write REPLACES the config key, so the section must
    // spread-merge; git.dirty is the sibling that a naive write would drop.
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("statusLine.segmentOptions", {
      pi: { showProfile: true },
      git: { dirty: true },
    });
  });
});

describe("Settings omp Computer control section (issue #976)", () => {
  const policiesEntry = (
    globalValue: Record<string, unknown>,
    value: Record<string, unknown> = globalValue,
  ): OmpSettingsSnapshot["entries"][number] => ({
    key: "tools.approval",
    type: "record" as const,
    description: "",
    value,
    globalValue,
    options: null,
    layer: "global" as const,
  });

  function seedPolicies(
    entry: OmpSettingsSnapshot["entries"][number],
    installedVersion: string | null = "18.14.0",
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries: [entry] });
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain: "safety",
        subTab: "approvals",
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: { ...idleOmpUpdate, installedVersion },
    });
  }

  const controlSelect = (): HTMLSelectElement | null =>
    document.querySelector<HTMLSelectElement>('select[aria-label="computer.control"]');

  async function pick(value: string): Promise<void> {
    await act(async () => {
      controlSelect()!.value = value;
      controlSelect()!.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("writes allow into the record and keeps sibling per-tool policies", async () => {
    seedPolicies(policiesEntry({ bash: "prompt" }));
    await renderSettings();
    expect(controlSelect()!.value).toBe("ask");
    await pick("allow");
    // `omp config set` replaces the whole record: a naive write drops bash.
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tools.approval", {
      bash: "prompt",
      "computer.control": "allow",
    });
  });

  it("ask removes the entry instead of writing a policy", async () => {
    seedPolicies(policiesEntry({ bash: "deny", "computer.control": " DENY " }));
    await renderSettings();
    // omp trims and lowercases a policy before honoring it.
    expect(controlSelect()!.value).toBe("deny");
    await pick("ask");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tools.approval", { bash: "deny" });
  });

  it("merges against the global layer, never a project layer's record", async () => {
    seedPolicies(policiesEntry({ edit: "allow" }, { "computer.control": "deny" }));
    await renderSettings();
    expect(controlSelect()!.value).toBe("ask");
    expect(document.body.textContent).toContain("sessions there resolve to deny");
    await pick("allow");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tools.approval", {
      edit: "allow",
      "computer.control": "allow",
    });
  });

  it("stays hidden on an omp older than 18.14.0, which ignores the entry", async () => {
    seedPolicies(policiesEntry({}), "18.13.3");
    await renderSettings();
    expect(controlSelect()).toBeNull();
    expect(document.body.textContent).not.toContain("Computer control");
  });
});

describe("Settings omp 19.4.1 rows (issue #1511)", () => {
  function seed(
    page: "memory" | "omp",
    entries: OmpSettingsSnapshot["entries"],
    target?: { domain: "models" | "safety" | "appearance" | "memory"; subTab: string },
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({
      ...emptyOmpSettings,
      agentDir: "/home/a/.omp",
      entries,
    });
    const tab = tabInfo();
    useStore.setState({
      settingsPage: page,
      settingsTarget: target
        ? {
            scope: "global",
            domain: target.domain,
            subTab: target.subTab,
            projectCwd: "/project",
            instanceId: null,
          }
        : null,
      state: backendState(),
      tabs: [tab],
      activeTabId: tab.tabId,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  async function commitNumber(key: string, value: string): Promise<void> {
    const field = document.querySelector<HTMLInputElement>(`input[aria-label="${key}"]`)!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });
  }

  it("shows the localized hindsight.mentalModelMaxTokens hint and commits numbers", async () => {
    backendMock.memoryOverview.mockResolvedValue({
      backend: "hindsight",
      scoping: "per-project-tagged",
      hindsightGlobalScope: null,
      baseDir: "/home/a/.omp/memory",
      global: {
        bank: "global",
        dbPath: "/home/a/.omp/memory/global/db.sqlite",
        exists: false,
        sizeBytes: 0,
        workingCount: 0,
        episodicCount: 0,
        lastWrite: null,
      },
      project: {
        bank: "project-abc",
        dbPath: "/home/a/.omp/memory/project-abc/db.sqlite",
        exists: false,
        sizeBytes: 0,
        workingCount: 0,
        episodicCount: 0,
        lastWrite: null,
      },
      error: null,
    });
    seed("memory", [
      {
        key: "hindsight.mentalModelMaxTokens",
        type: "number",
        description: "",
        value: undefined,
        globalValue: undefined,
        options: null,
        layer: "default",
      },
    ]);
    await renderSettings();

    expect(document.body.textContent).toContain("hindsight.mentalModelMaxTokens");
    // The ROW_HINTS copy wins over omp's empty description.
    expect(document.body.textContent).toContain(
      "Token budget for Hindsight mental-model refreshes",
    );
    expect(document.body.textContent).toContain("HINDSIGHT_MENTAL_MODEL_MAX_TOKENS");

    await commitNumber("hindsight.mentalModelMaxTokens", "4096");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "hindsight.mentalModelMaxTokens",
      4096,
    );
  });

  it("renders and commits the ssh.multiplexing switch", async () => {
    seed("omp", [
      {
        key: "ssh.multiplexing",
        type: "boolean",
        description: "Share one OpenSSH ControlMaster connection per host",
        value: true,
        globalValue: undefined,
        options: null,
        layer: "default",
      },
    ]);
    await renderSettings();

    const toggle = document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="ssh.multiplexing"]',
    )!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => click(toggle));
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("ssh.multiplexing", false);
  });

  it("renders and commits the gitlab.enabled switch", async () => {
    seed("omp", [
      {
        key: "gitlab.enabled",
        type: "boolean",
        description: "Enable the gitlab tool",
        value: false,
        globalValue: undefined,
        options: null,
        layer: "default",
      },
    ]);
    await renderSettings();

    const toggle = document.querySelector<HTMLElement>(
      '[role="switch"][aria-label="gitlab.enabled"]',
    )!;
    await act(async () => click(toggle));
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("gitlab.enabled", true);
  });

  it("renders and commits the tier.devin enum select", async () => {
    seed(
      "omp",
      [
        {
          key: "tier.devin",
          type: "enum",
          description: "Processing tier for Devin requests",
          value: "none",
          globalValue: undefined,
          options: ["none", "priority"],
          layer: "default",
        },
      ],
      { domain: "models", subTab: "transport" },
    );
    await renderSettings();

    const select = document.querySelector<HTMLSelectElement>(
      'select[aria-label="tier.devin"]',
    )!;
    expect([...select.options].map((option) => option.value)).toEqual(["none", "priority"]);
    await act(async () => {
      select.value = "priority";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tier.devin", "priority");
  });

  it("mounts AuthEncryptSection, ToolInterceptorSection, and speech.cloud in their topic domains", async () => {
    const entries: OmpSettingsSnapshot["entries"] = [
      {
        key: "auth.encrypt",
        type: "boolean",
        description: "",
        value: undefined,
        globalValue: undefined,
        options: null,
        layer: "default",
      },
      {
        key: "toolInterceptor.enabled",
        type: "boolean",
        description: "Intercept tool calls",
        value: false,
        globalValue: false,
        options: null,
        layer: "default",
      },
      {
        key: "toolInterceptor.rules",
        type: "array",
        description: "",
        value: [{ tools: ["eval"], message: "use read" }],
        globalValue: [{ tools: ["eval"], message: "use read" }],
        options: null,
        layer: "default",
      },
      {
        key: "speech.cloud",
        type: "boolean",
        description: "Use cloud speech models",
        value: false,
        globalValue: false,
        options: null,
        layer: "default",
      },
    ];
    seed("omp", entries, { domain: "safety", subTab: "approvals" });
    await renderSettings();

    expect(document.body.querySelector('select[aria-label="auth.encrypt"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="switch"][aria-label="toolInterceptor.enabled"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("toolInterceptor.rules");

    act(() => {
      useStore.getState().openSettings("appearance", "notifications");
    });
    expect(
      document.body.querySelector('[role="switch"][aria-label="speech.cloud"]'),
    ).not.toBeNull();
  });
});

describe("Settings AB-3 unified search, filters, and scope switcher", () => {
  const projectA = {
    id: "p-a",
    path: "/repo-a",
    name: "repo-a",
    addedAt: "2026-01-01T00:00:00Z",
    lastModel: null,
    lastThinkingLevel: null,
    lastAdvisor: null,
    lastAdvisorModel: null,
    defaultModel: "anthropic/claude-opus",
    defaultAdvisorModel: null,
    browserClock: false,
    councilRoster: null,
    knowledgeHome: null,
    icon: null,
    workspacePolicy: "worktree" as const,
    worktreeSetup: null,
    swarmModels: null,
    repositoryKey: null,
  };

  function seedUnified(entries: OmpSettingsSnapshot["entries"] = []): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries });
    useStore.setState({
      state: backendState({
        hibernateIdleMinutes: 30,
        projects: [{ project: projectA, sessions: [] }],
      }),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
    useStore.getState().openSettings("sessions");
  }

  async function typeSearch(value: string): Promise<void> {
    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Search settings"]',
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("searches both app settings and omp keys, and jumps straight to the target section", async () => {
    seedUnified([
      {
        key: "prewalk.auto",
        type: "enum",
        description: "Automatic prewalk policy",
        value: "on",
        globalValue: "on",
        options: ["off", "suggest", "on"],
        layer: "global",
      },
    ]);
    await renderSettings();

    await typeSearch("hibernate");
    expect(document.body.textContent).toContain("Hibernate idle sessions");
    expect(document.body.textContent).toContain("1 result");

    await typeSearch("prewalk.auto");
    expect(document.body.textContent).toContain("prewalk.auto");
    const select = document.body.querySelector<HTMLSelectElement>('select[aria-label="prewalk.auto"]');
    expect(select).not.toBeNull();
    expect(select!.value).toBe("on");

    // Clicking Jump to section clears search and lands on Sessions -> Context & Advisor.
    click(buttonWithText("Jump to section →")!);
    expect(
      document.body.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!.value,
    ).toBe("");
    expect(useStore.getState().settingsTarget).toMatchObject({
      scope: "global",
      domain: "sessions",
      subTab: "context",
    });
  });

  it("filters to Modified settings and omp-backed settings via header pills", async () => {
    seedUnified([
      {
        key: "prewalk.auto",
        type: "enum",
        description: "Automatic prewalk policy",
        value: "on",
        globalValue: "on",
        options: ["off", "suggest", "on"],
        layer: "global",
      },
      {
        key: "bash.gitGuard",
        type: "boolean",
        description: "Git safety guard",
        value: true,
        globalValue: undefined,
        options: null,
        layer: "default",
      },
    ]);
    await renderSettings();

    click(buttonWithText("Modified")!);
    expect(document.body.textContent).toContain("Hibernate idle sessions");
    expect(document.body.textContent).toContain("prewalk.auto");
    expect(document.body.textContent).not.toContain("bash.gitGuard");

    // Combine with omp pill: only modified omp keys remain.
    click(buttonWithText("omp")!);
    expect(document.body.textContent).toContain("prewalk.auto");
    expect(document.body.textContent).not.toContain("Hibernate idle sessions");
  });

  it("switches Global <-> Project scope from the header ChoiceCapsule without stacked modals", async () => {
    seedUnified();
    await renderSettings();
    const scopeButtons = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Settings scope"] button'),
    ];
    expect(scopeButtons[0]!.getAttribute("aria-pressed")).toBe("true");
    // Override count badge shows 2 (defaultModel + workspacePolicy).
    expect(scopeButtons[1]!.textContent).toContain("Project");
    expect(scopeButtons[1]!.textContent).toContain("2");

    await act(async () => scopeButtons[1]!.click());
    expect(useStore.getState().settingsTarget).toMatchObject({
      scope: "project",
      projectCwd: "/repo-a",
      instanceId: null,
    });
    expect(document.body.querySelector('select[aria-label="Project"]')).not.toBeNull();
    // Host-global-only domains hide in Project scope.
    const navText = document.querySelector("nav")?.textContent ?? "";
    expect(navText).not.toContain("Appearance & Input");
    expect(navText).not.toContain("Fleet & Network");
    expect(navText).not.toContain("System & Privacy");
  });

  it("navigates to Global Tools & Safety -> MCP servers sub-tab and renders McpPreferencesSection", async () => {
    seedUnified();
    backendMock.getMcpServers.mockResolvedValue({
      servers: [
        {
          name: "github",
          transport: "stdio",
          endpoint: "npx -y @example/github",
          source: "native",
          scope: "user",
          sourcePath: "/home/user/.omp/mcp.json",
          state: "enabled",
          effective: true,
          writable: true,
        },
      ],
      errors: [],
    });
    await renderSettings();

    await act(async () => buttonWithText("Tools & Safety")!.click());
    await act(async () => buttonWithText("MCP servers")!.click());
    await act(async () => {
      await Promise.resolve();
    });

    expect(useStore.getState().settingsTarget).toMatchObject({
      scope: "global",
      domain: "safety",
      subTab: "mcp",
    });
    expect(document.body.textContent).toContain("github");
    expect(document.body.textContent).toContain("Edit mcp.json configs…");
    expect(document.body.textContent).toContain(
      "Global MCP preferences are saved locally in omp-ui and apply to new sessions.",
    );
  });

  it("exposes global-mcp and project-mcp search index entries and counts project.mcpOverrides", () => {
    const stateDisabled = backendState({ mcpDisabled: ["alpha", "beta"] });
    const globalItems = buildSearchIndex("global", {
      state: stateDisabled,
      project: null,
      snapshot: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 100,
    });
    const globalMcp = globalItems.find((i) => i.id === "global-mcp");
    expect(globalMcp).toBeDefined();
    expect(globalMcp?.domain).toBe("safety");
    expect(globalMcp?.subTab).toBe("mcp");
    expect(globalMcp?.modified).toBe(true);
    expect(globalMcp?.currentValue).toBe("2 disabled");

    const baseProject = {
      path: "/repo-mcp",
      name: "repo-mcp",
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
    const projectWithOverrides = { ...baseProject, mcpOverrides: { alpha: true } };

    const projectItems = buildSearchIndex("project", {
      state: stateDisabled,
      project: projectWithOverrides,
      snapshot: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 100,
    });
    const projectMcp = projectItems.find((i) => i.id === "project-mcp");
    expect(projectMcp).toBeDefined();
    expect(projectMcp?.source).toBe("omp-ui");
    expect(projectMcp?.modified).toBe(true);
    expect(projectMcp?.currentValue).toBe("1 override");

    expect(countProjectOverrides(baseProject, null, false)).toBe(0);
    expect(countProjectOverrides(projectWithOverrides, null, false)).toBe(1);
  });

  it("renders Allow Editor pane outside project root in Tools & Safety -> Host access, invokes setter on desktop, and disables on web (#1693)", async () => {
    platform.electron = true;
    seedUnified();
    useStore.setState({
      settingsPage: "general",
      settingsTarget: {
        scope: "global",
        domain: "safety",
        subTab: "host-access",
        projectCwd: "/repo-a",
        instanceId: null,
      },
    });
    await renderSettings();

    const desktopSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Allow Editor pane outside project root"]',
    );
    expect(desktopSwitch).not.toBeNull();
    expect(desktopSwitch?.disabled).toBe(false);
    expect(desktopSwitch?.getAttribute("aria-checked")).toBe("false");

    await act(async () => {
      desktopSwitch!.click();
    });
    expect(backendMock.setEditorAllowOutsideProject).toHaveBeenCalledWith(true);

    // Web client (platform.electron = false) sees the switch disabled.
    platform.electron = false;
    useStore.setState({
      settingsPage: "general",
      settingsTarget: {
        scope: "global",
        domain: "safety",
        subTab: "host-access",
        projectCwd: "/repo-a",
        instanceId: null,
      },
    });
    await renderSettings();

    const webSwitch = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Allow Editor pane outside project root"]',
    );
    expect(webSwitch).not.toBeNull();
    expect(webSwitch?.disabled).toBe(true);
  });

  it("commits settled-retention days only on blur/Enter, reverts invalid drafts, and restores prior value on Off/On (#1702)", async () => {
    platform.electron = true;
    seedUnified();
    useStore.setState({
      state: {
        ...useStore.getState().state!,
        settledRetentionDays: 30,
        settledRetentionGraceFloorMs: Date.now(),
        settledRetentionNoticeSeen: true,
      },
      settingsPage: "general",
      settingsTarget: {
        scope: "global",
        domain: "sessions",
        subTab: "lifecycle",
        projectCwd: "/repo-a",
        instanceId: null,
      },
    });
    await renderSettings();

    const row = document.body.querySelector<HTMLElement>('[data-setting-id="settled-retention"]');
    expect(row).not.toBeNull();
    expect(row!.textContent).toContain("Existing settled sessions will not be pruned before");

    const input = document.body.querySelector<HTMLInputElement>(
      'input[aria-label="Days before pruning settled sessions"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("30");

    // Typing partial digits must not commit on change.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input!, "4");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(backendMock.setSettledRetentionDays).not.toHaveBeenCalled();

    // Committing on Enter writes the new value once.
    await act(async () => {
      setter.call(input!, "45");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(backendMock.setSettledRetentionDays).toHaveBeenCalledTimes(1);
    expect(backendMock.setSettledRetentionDays).toHaveBeenCalledWith(45);

    // Invalid input ("0") reverts on blur without sending IPC.
    backendMock.setSettledRetentionDays.mockClear();
    await act(async () => {
      input!.focus();
      setter.call(input!, "0");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input!.blur();
    });
    expect(backendMock.setSettledRetentionDays).not.toHaveBeenCalled();
    expect(input!.value).toBe("30");

    // Toggling off sends null; re-enabling restores the last enabled days (45).
    const sw = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Auto-prune settled sessions"]',
    );
    expect(sw).not.toBeNull();
    await act(async () => {
      sw!.click();
    });
    expect(backendMock.setSettledRetentionDays).toHaveBeenCalledWith(null);

    // Simulate authoritative state turning off, then toggle back on.
    backendMock.setSettledRetentionDays.mockClear();
    await act(async () => {
      useStore.setState({
        state: { ...useStore.getState().state!, settledRetentionDays: null },
      });
    });
    const swOff = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Auto-prune settled sessions"]',
    );
    await act(async () => {
      swOff!.click();
    });
    expect(backendMock.setSettledRetentionDays).toHaveBeenCalledWith(45);
  });

  it("shows wait.watchdog in Safety → Runtime and search when published, and omits it when absent (#1753)", async () => {
    const withWatchdog: OmpSettingsSnapshot = {
      ...emptyOmpSettings,
      entries: [
        {
          key: "wait.watchdog",
          type: "boolean",
          description: "Interrupt stalled waits",
          value: false,
          globalValue: false,
          options: null,
          layer: "default",
        },
      ],
    };
    const itemsWith = buildSearchIndex("global", {
      state: backendState(),
      snapshot: withWatchdog,
      project: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 1,
    });
    expect(itemsWith.find((i) => i.ompKey === "wait.watchdog")).toMatchObject({
      domain: "safety",
      subTab: "runtime",
    });

    const itemsWithout = buildSearchIndex("global", {
      state: backendState(),
      snapshot: emptyOmpSettings,
      project: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 1,
    });
    expect(itemsWithout.find((i) => i.ompKey === "wait.watchdog")).toBeUndefined();
  });
});

describe("Settings omp 19.7.0 rows (#1765)", () => {
  function seedTarget(
    domain: "models" | "sessions" | "safety" | "appearance",
    subTab: string,
    entries: OmpSettingsSnapshot["entries"],
  ): void {
    backendMock.readOmpSettings.mockResolvedValue({ ...emptyOmpSettings, entries });
    useStore.setState({
      settingsPage: "omp",
      settingsTarget: {
        scope: "global",
        domain,
        subTab,
        projectCwd: null,
        instanceId: null,
      },
      state: backendState(),
      tabs: [],
      activeTabId: null,
      appUpdate: appUpdateState({}),
      ompUpdate: idleOmpUpdate,
    });
  }

  function boolEntry(
    key: string,
    value: boolean,
  ): OmpSettingsSnapshot["entries"][number] {
    return {
      key,
      type: "boolean",
      description: "",
      value,
      globalValue: value,
      options: null,
      layer: "default",
    };
  }

  function numberEntry(
    key: string,
    value: number,
  ): OmpSettingsSnapshot["entries"][number] {
    return {
      key,
      type: "number",
      description: "",
      value,
      globalValue: value,
      options: null,
      layer: "default",
    };
  }

  function stringEntry(
    key: string,
    value: string,
  ): OmpSettingsSnapshot["entries"][number] {
    return {
      key,
      type: "string",
      description: "",
      value,
      globalValue: value,
      options: null,
      layer: "global",
    };
  }

  function voiceEntry(): OmpSettingsSnapshot["entries"][number] {
    return {
      key: "live.voice",
      type: "enum",
      description: "",
      value: "sol",
      globalValue: "sol",
      options: ["sol"],
      layer: "default",
    };
  }

  async function typeAndEnter(label: string, value: string): Promise<void> {
    const input = document.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`,
    );
    if (input === null) throw new Error(`input not found: ${label}`);
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  it("renders and writes providers.geminiStreamToolArguments in Models & Providers → Transport", async () => {
    seedTarget("models", "transport", [
      boolEntry("providers.geminiStreamToolArguments", false),
    ]);
    await renderSettings();

    expect(
      document.body.querySelector(
        '[data-setting-id="omp:providers.geminiStreamToolArguments"]',
      ),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("Vertex AI");
    expect(document.body.textContent).toContain("malformed");
    const toggle = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="providers.geminiStreamToolArguments"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("false");
    click(toggle!);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "providers.geminiStreamToolArguments",
      true,
    );
  });

  it("renders and writes images.evictionStep in Sessions → Lifecycle & Stalls", async () => {
    seedTarget("sessions", "lifecycle", [numberEntry("images.evictionStep", 25)]);
    await renderSettings();

    expect(
      document.body.querySelector('[data-setting-id="omp:images.evictionStep"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("default 25");
    expect(document.body.textContent).toContain("prompt cache");
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="images.evictionStep"]',
    );
    expect(input).not.toBeNull();
    expect(input!.value).toBe("25");
    await typeAndEnter("images.evictionStep", "0");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("images.evictionStep", 0);
  });

  it("renders and writes computer.agentCursor in Tools & Safety → Tools & Runtime", async () => {
    seedTarget("safety", "runtime", [boolEntry("computer.agentCursor", true)]);
    await renderSettings();

    expect(
      document.body.querySelector('[data-setting-id="omp:computer.agentCursor"]'),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("composited X11");
    expect(document.body.textContent).toContain("screenshots");
    const toggle = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="computer.agentCursor"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("true");
    click(toggle!);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("computer.agentCursor", false);
  });

  it("renders and writes context.applyToolChangesImmediately in Sessions → Context & Advisor", async () => {
    seedTarget("sessions", "context", [
      boolEntry("context.applyToolChangesImmediately", false),
    ]);
    await renderSettings();

    expect(
      document.body.querySelector(
        '[data-setting-id="omp:context.applyToolChangesImmediately"]',
      ),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("prompt cache break");
    expect(document.body.textContent).toContain("/reload");
    const toggle = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="context.applyToolChangesImmediately"]',
    );
    expect(toggle).not.toBeNull();
    expect(toggle!.getAttribute("aria-checked")).toBe("false");
    click(toggle!);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "context.applyToolChangesImmediately",
      true,
    );
  });

  it("renders live device and audio-processing rows in Appearance → Notifications and writes clears and toggles", async () => {
    seedTarget("appearance", "notifications", [
      voiceEntry(),
      stringEntry("live.inputDevice", "mic-old"),
      stringEntry("live.outputDevice", ""),
      boolEntry("live.echoCancellation", false),
      boolEntry("live.noiseSuppression", false),
      boolEntry("live.autoGain", false),
    ]);
    await renderSettings();

    expect(
      document.body.querySelector('input[aria-label="live.inputDevice"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector('input[aria-label="live.outputDevice"]'),
    ).not.toBeNull();
    for (const key of [
      "live.echoCancellation",
      "live.noiseSuppression",
      "live.autoGain",
    ]) {
      expect(
        document.body.querySelector(`button[role="switch"][aria-label="${key}"]`),
      ).not.toBeNull();
    }

    await typeAndEnter("live.inputDevice", "");
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("live.inputDevice", "");

    backendMock.writeOmpSetting.mockClear();
    const echo = document.body.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="live.echoCancellation"]',
    );
    expect(echo).not.toBeNull();
    click(echo!);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith(
      "live.echoCancellation",
      true,
    );
  });

  it("omits the five new live rows when omp publishes only live.voice", async () => {
    seedTarget("appearance", "notifications", [voiceEntry()]);
    await renderSettings();

    expect(
      document.body.querySelector('select[aria-label="live.voice"]'),
    ).not.toBeNull();
    expect(
      document.body.querySelector('input[aria-label="live.inputDevice"]'),
    ).toBeNull();
    expect(
      document.body.querySelector('input[aria-label="live.outputDevice"]'),
    ).toBeNull();
    for (const key of [
      "live.echoCancellation",
      "live.noiseSuppression",
      "live.autoGain",
    ]) {
      expect(
        document.body.querySelector(`button[role="switch"][aria-label="${key}"]`),
      ).toBeNull();
    }
  });

  it("maps all nine omp 19.7.0 entries in the global search index", () => {
    const snapshot: OmpSettingsSnapshot = {
      ...emptyOmpSettings,
      entries: [
        boolEntry("providers.geminiStreamToolArguments", false),
        numberEntry("images.evictionStep", 25),
        boolEntry("computer.agentCursor", true),
        boolEntry("context.applyToolChangesImmediately", false),
        stringEntry("live.inputDevice", ""),
        stringEntry("live.outputDevice", ""),
        boolEntry("live.echoCancellation", true),
        boolEntry("live.noiseSuppression", true),
        boolEntry("live.autoGain", true),
      ],
    };
    const items = buildSearchIndex("global", {
      state: backendState(),
      snapshot,
      project: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 1,
    });
    for (const key of [
      "providers.geminiStreamToolArguments",
      "images.evictionStep",
      "computer.agentCursor",
      "context.applyToolChangesImmediately",
      "live.inputDevice",
      "live.outputDevice",
      "live.echoCancellation",
      "live.noiseSuppression",
      "live.autoGain",
    ]) {
      expect(items.find((item) => item.id === `omp:${key}`)).toBeDefined();
    }
    expect(
      items.find((item) => item.id === "omp:providers.geminiStreamToolArguments"),
    ).toMatchObject({ domain: "models", subTab: "transport" });
    expect(
      items.find((item) => item.id === "omp:images.evictionStep"),
    ).toMatchObject({ domain: "sessions", subTab: "lifecycle" });
    expect(
      items.find((item) => item.id === "omp:computer.agentCursor"),
    ).toMatchObject({ domain: "safety", subTab: "runtime" });
    expect(
      items.find((item) => item.id === "omp:context.applyToolChangesImmediately"),
    ).toMatchObject({ domain: "sessions", subTab: "context" });
    expect(items.find((item) => item.id === "omp:live.inputDevice")).toMatchObject({
      domain: "appearance",
      subTab: "notifications",
    });
  });

  it("renders the corrected text tool calls hint and per-model editor in Tools & Runtime (#1899)", async () => {
    function recordEntry(key: string, value: OmpSettingValue): OmpSettingsSnapshot["entries"][number] {
      return {
        key,
        type: "record",
        description: "",
        value,
        globalValue: value,
        options: null,
        layer: "global",
      };
    }
    seedTarget("safety", "runtime", [
      boolEntry("tools.textToolCalls", false),
      recordEntry("tools.textToolCallModels", { "ollama/deepseek-v4": true }),
    ]);
    await renderSettings();

    expect(document.body.textContent).toContain("Default off in omp 19.8.12+");
    expect(document.body.textContent).toContain("/text-tools on|off|reset|status");
    expect(
      document.body.querySelector('[data-setting-id="omp:tools.textToolCallModels"]'),
    ).not.toBeNull();
    const select = document.body.querySelector<HTMLSelectElement>(
      'select[aria-label="tools.textToolCallModels ollama/deepseek-v4"]',
    );
    expect(select).not.toBeNull();
    expect(select!.value).toBe("true");

    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(select!, "false");
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("tools.textToolCallModels", {
      "ollama/deepseek-v4": false,
    });
  });

  it("renders the 19.8.12 auth extension rows and their hints in Providers → Transport (#1901)", async () => {
    seedTarget("models", "transport", [
      boolEntry("auth.broker.extensions", false),
      boolEntry("auth.gateway.extensions", false),
    ]);
    await renderSettings();

    expect(document.body.textContent).toContain(
      "omp auth-broker (serve, login, list) discovers installed plugin",
    );
    expect(document.body.textContent).toContain("omp auth-gateway serve loads extension providers");
    for (const key of ["auth.broker.extensions", "auth.gateway.extensions"]) {
      const toggle = document.body.querySelector<HTMLElement>(
        `[role="switch"][aria-label="${key}"]`,
      );
      expect(toggle).not.toBeNull();
      await act(async () => toggle!.click());
    }
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("auth.broker.extensions", true);
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("auth.gateway.extensions", true);
  });

  it("renders spotlight.experiment.find in Safety → Runtime and mounts the search-routed per-agent editor (#1904)", async () => {
    seedTarget("safety", "runtime", [
      boolEntry("spotlight.experiment.find", true),
      {
        key: "task.agentSpotlightOverrides",
        type: "record",
        description: "",
        value: { reviewer: true },
        globalValue: { reviewer: true },
        options: null,
        layer: "global",
      },
    ]);
    await renderSettings();

    expect(document.body.textContent).toContain("PI_SPOTLIGHT_FIND overrides it");
    const toggle = document.body.querySelector<HTMLElement>(
      '[role="switch"][aria-label="spotlight.experiment.find"]',
    );
    expect(toggle).not.toBeNull();
    await act(async () => toggle!.click());
    expect(backendMock.writeOmpSetting).toHaveBeenCalledWith("spotlight.experiment.find", false);

    expect(
      document.body.querySelector('[data-setting-id="omp:task.agentSpotlightOverrides"]'),
    ).not.toBeNull();
    const items = buildSearchIndex("global", {
      state: backendState(),
      snapshot: { ...emptyOmpSettings, entries: [
        boolEntry("spotlight.experiment.find", true),
        {
          key: "task.agentSpotlightOverrides",
          type: "record",
          description: "",
          value: {},
          globalValue: {},
          options: null,
          layer: "global",
        },
      ] },
      project: null,
      isRemote: false,
      councilEnabled: false,
      swarmEnabled: false,
      transcriptScale: 1,
    });
    expect(items.find((i) => i.id === "omp:task.agentSpotlightOverrides")).toMatchObject({
      domain: "safety",
      subTab: "runtime",
    });
  });
});
