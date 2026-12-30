import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type {
  AppUpdateState,
  BackendState,
  OmpUpdateState,
  ProviderOAuthState,
  RemoteState,
  SessionSummary,
} from "@omp-ui/core/types";
import type { McpEndpointState } from "@omp-ui/core/mcp-endpoint";
import type { WebhooksState } from "@omp-ui/core/webhook";
import { Registry } from "@omp-ui/core/registry";
import { fleetRungAtLeast, redactFleetGrants } from "@omp-ui/core/fleet";
import type { SpawnGate } from "./spawn-gate";
import { formatModelRole } from "@omp-ui/core/model-role";
import { BACKEND_CHANNELS } from "@omp-ui/core/backend-channels";
import { registerOwnedIpcHandler } from "./ipc-handler-registry";

/**
 * Lightweight early IPC responder for the initial renderer hydration pass.
 *
 * Loading the full MainBackend module graph takes ~55ms of synchronous V8 work
 * on the main thread; running that during `loadFile()` stalls Chromium's
 * renderer boot. Registering these read-only snapshot handlers before
 * `loadFile()` lets the renderer load, hydrate, and reach interactive with
 * zero main-thread contention, after which `MainBackend.registerIpc()` replaces
 * every channel (via `removeHandler`) and pushes an authoritative broadcast.
 */
export interface EarlyBootIpc {
  readonly registry: Registry;
  /** True once the renderer has completed its initial `state:get` call. */
  readonly hydrated: Promise<void>;
  /** Removes the early handlers so MainBackend can register the full table. */
  dispose(): void;
}

const EARLY_CHANNELS = [
  "state:get",
  "app:updateGetState",
  "omp:updateGetState",
  "remote:getState",
  "webhooks:getState",
  "mcp-endpoint:getState",
  "provider-oauth:getState",
  "window:setChrome",
  "artifacts:list",
] as const;

export interface EarlyBootBackendProxy {
  request(channel: string, args: unknown[]): Promise<unknown>;
}

export function registerEarlyBootIpc(opts: {
  win: BrowserWindow;
  registryFile: string;
  appVersion: string;
  spawnGate: SpawnGate;
  getBackend: () => EarlyBootBackendProxy | null;
  waitForBackend: () => Promise<EarlyBootBackendProxy>;
}): EarlyBootIpc {
  const { win, registryFile, appVersion, spawnGate } = opts;
  const registry = Registry.load(registryFile, { defaultThemeSharingOn: true });
  const { promise: hydrated, resolve: resolveHydrated } = Promise.withResolvers<void>();
  const disposeHandlers: Array<() => void> = [];
  const handle = (channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void => {
    try {
      disposeHandlers.push(registerOwnedIpcHandler(channel, listener, true));
    } catch (error) {
      for (const dispose of disposeHandlers) dispose();
      throw error;
    }
  };

  const guard = (event: IpcMainInvokeEvent): void => {
    const root = win.webContents;
    if (
      win.isDestroyed() ||
      root.isDestroyed() ||
      event.sender !== root ||
      event.senderFrame == null ||
      event.senderFrame !== root.mainFrame
    ) {
      throw new Error("backend requests require the app root main frame");
    }
  };

  const forward = (event: IpcMainInvokeEvent, channel: string, args: unknown[]): Promise<unknown> => {
    guard(event);
    const be = opts.getBackend();
    if (be !== null) return be.request(channel, args);
    return opts.waitForBackend().then((backend) => backend.request(channel, args));
  };

  const buildEarlyState = (): BackendState => {
    const allSessions = registry.sessions;
    const byProject = new Map<string, BackendState["projects"][number]["sessions"]>();
    const chats: BackendState["chats"] = [];
    const ephemeralSessions: NonNullable<BackendState["ephemeralSessions"]> = [];
    const summarizeStub = (record: (typeof allSessions)[number]): SessionSummary => ({
      ...record,
      title: record.cachedTitle?.trim() || "New session",
      status: null,
      live: "dormant",
      forkSourceTabId: null,
      spend: null,
      pendingPlan: null,
      planSettle: null,
      streamStalled: false,
      turnRunning: false,
      turnAwaitingAsyncWork: false,
      awaitingHumanAnswer: false,
      pendingDialogs: [],
      projectRequest: null,
      cloneProgress: null,
      secretRequest: null,
      modelHold: null,
    });

    for (const record of allSessions) {
      const summary = summarizeStub(record);
      if (record.chat) {
        chats.push(summary);
      } else if (record.ephemeralWorkspace != null) {
        ephemeralSessions.push(summary);
      } else {
        const list = byProject.get(record.projectCwd);
        if (list) list.push(summary);
        else byProject.set(record.projectCwd, [summary]);
      }
    }

    const projects = registry.projects.map((project) => ({
      project,
      sessions: byProject.get(project.path) ?? [],
    }));

    return {
      projects,
      chats,
      ephemeralSessions,
      defaultMode: registry.getSetting("defaultMode"),
      planFormat: registry.getSetting("planFormat"),
      hibernateIdleMinutes: registry.getSetting("hibernateIdleMinutes"),
      streamStallAbortSeconds: registry.getSetting("streamStallAbortSeconds"),
      defaultAgentMode: registry.getSetting("defaultAgentMode"),
      workspacePolicy: registry.getSetting("workspacePolicy"),
      defaultCompactionMethod: registry.getSetting("defaultCompactionMethod"),
      advisorAutoReply: registry.getSetting("advisorAutoReply"),
      stallAutoContinue: registry.getSetting("stallAutoContinue"),
      desktopNotifications: registry.getSetting("desktopNotifications"),
      desktopNotificationSounds: registry.getSetting("desktopNotificationSounds"),
      telemetryModelsEnabled: registry.getSetting("telemetryModelsEnabled"),
      telemetryThemesEnabled: registry.getSetting("telemetryThemesConsentId") !== null,
      nativeSharingEnabled: registry.getSetting("nativeSharingEnabled"),
      guestSession: null,
      htmlArtifactScripts: registry.getSetting("htmlArtifactScripts"),
      artifactLibraryEnabled: registry.getSetting("artifactLibraryEnabled"),
      deviceAgentAccess: registry.getSetting("deviceAgentAccess"),
      defaultAdvisor: registry.getSetting("defaultAdvisor"),
      defaultAutoThinking: registry.getSetting("defaultAutoThinking"),
      subagentModelInheritByDefault: registry.getSetting("subagentModelInheritByDefault"),
      agentRoster: registry.getSetting("agentRoster"),
      modelFavorites: registry.getFavorites(),
      skipDeleteConfirmation: registry.getSetting("skipDeleteConfirmation"),
      skipTerminateConfirmation: registry.getSetting("skipTerminateConfirmation"),
      gettingStartedSeen: registry.getSetting("gettingStartedSeen"),
      themeId: registry.getSetting("themeId"),
      themeMode: registry.getSetting("themeMode"),
      lightThemeId: registry.getSetting("lightThemeId"),
      darkThemeId: registry.getSetting("darkThemeId"),
      storedThemes: registry.getSetting("storedThemes"),
      themeRepositories: registry.getSetting("themeRepositories"),
      customizationsSources: registry.getSetting("customizationsSources"),
      officialThemes: registry.getSetting("officialThemes"),
      backdropMotion: registry.getSetting("backdropMotion"),
      themeAgentAccess: registry.getSetting("themeAgentAccess"),
      issueAgentAccess: registry.getSetting("issueAgentAccess"),
      secretAgentAccess: registry.getSetting("secretAgentAccess"),
      editorAllowOutsideProject: registry.getSetting("editorAllowOutsideProject"),
      fontFamilyId: registry.getSetting("fontFamilyId"),
      transcriptWidth: registry.getSetting("transcriptWidth"),
      transcriptStyle: registry.getSetting("transcriptStyle"),
      experimentsEnabled: registry.getSetting("experimentsEnabled"),
      autoresearchEnabled: registry.getSetting("autoresearchEnabled"),
      routinesEnabled: registry.getSetting("routinesEnabled"),
      // Only the saved preference is known. The owner publishes protocol and isolation after startup.
      persistentAgentsEnabled: registry.getSetting("persistentAgentsEnabled"),
      swarmEnabled: registry.getSetting("swarmEnabled"),
      swarmModels: registry.getSetting("swarmModels"),
      chatToolOverrides: registry.getSetting("chatToolOverrides"),
      mcpDisabled: registry.getSetting("mcpDisabled"),
      swarmDefaultSpendCapUsd: registry.getSetting("swarmDefaultSpendCapUsd"),
      planReviewLoopMode: registry.getSetting("planReviewLoopMode"),
      planReviewLoopMaxExchanges: registry.getSetting("planReviewLoopMaxExchanges"),
      routineWarnCostUsd: registry.getSetting("routineWarnCostUsd"),
      routineMaxCostUsd: registry.getSetting("routineMaxCostUsd"),
      councilEnabled: registry.getSetting("councilEnabled"),
      autoSettleMergedPullRequests: registry.getSetting("autoSettleMergedPullRequests"),
      settledRetentionDays: registry.getSetting("settledRetentionDays"),
      settledRetentionGraceFloorMs: registry.getSetting("settledRetentionGraceFloorMs"),
      settledRetentionNoticeSeen: registry.getSetting("settledRetentionNoticeSeen"),
      remoteVsCodeEnabled: registry.getSetting("remoteVsCodeEnabled"),
      voiceInputEnabled: registry.getSetting("voiceInputEnabled"),
      sttModel: registry.getSetting("sttModel"),
      audioInputDevice: registry.getSetting("audioInputDevice"),
      audioOutputDevice: registry.getSetting("audioOutputDevice"),
      glassChrome: registry.getSetting("glassChrome"),
      keybindings: registry.getSetting("keybindings"),
      appUpdateCheckOnLaunch: registry.getSetting("appUpdateCheckOnLaunch"),
      appUpdateTrain: registry.getSetting("appUpdateTrain"),
      vaultRegistry: registry.getSetting("vaultRegistry"),
      vaultNoteVoice: registry.getSetting("vaultNoteVoice"),
      ompUpdateCheckOnLaunch: registry.getSetting("ompUpdateCheckOnLaunch"),
      ompAutoUpgrade: registry.getSetting("ompAutoUpgrade"),
      dismissedAppUpdateVersion: registry.getSetting("dismissedAppUpdateVersion"),
      dismissedOmpUpdateVersion: registry.getSetting("dismissedOmpUpdateVersion"),
      spawnGate: {
        model: spawnGate.model === null ? null : formatModelRole(spawnGate.model),
        advisorModel:
          spawnGate.advisorModel === null ? null : formatModelRole(spawnGate.advisorModel),
      },
      remoteInstances: [],
      fleetPlacement: registry.getSetting("fleetPlacement"),
      renderUiAgentAccess: registry.getSetting("renderUiAgentAccess"),
      renderHtmlAgentAccess: registry.getSetting("renderHtmlAgentAccess"),
      sessionToolsAgentAccess: registry.getSetting("sessionToolsAgentAccess"),
      projectToolsAgentAccess: registry.getSetting("projectToolsAgentAccess"),
      chatHostToolOverrides: registry.getSetting("chatHostToolOverrides"),
      fleetAgentHostTools: registry.getSetting("fleetAgentHostTools"),
      fleetExecEnabled: fleetRungAtLeast(registry.getSetting("fleetExecCeiling"), "full"),
      fleetExecCeiling: registry.getSetting("fleetExecCeiling"),
      fleetGrants: redactFleetGrants(registry.getSetting("fleetGrants")),
      fleetPeers: [],
      fleetPendingReturnInvites: [],
      fleetProjectRoots: registry.getSetting("fleetProjectRoots"),
      fleetMachineTags: registry.getSetting("fleetMachineTags"),
      fleetPending: [],
      fleetTerminals: [],
      swarms: [],
      planReviews: [],
    };
  };

  handle("state:get", (event) => {
    guard(event);
    resolveHydrated();
    return buildEarlyState();
  });

  handle("app:updateGetState", (event): AppUpdateState => {
    guard(event);
    return {
      status: "idle",
      currentVersion: appVersion,
      latestVersion: null,
      releaseUrl: null,
      releaseName: null,
      format: "unknown",
      progress: null,
      downloadedPath: null,
      installOnQuit: false,
      error: null,
    };
  });

  handle("omp:updateGetState", (event): OmpUpdateState => {
    guard(event);
    return {
      status: "idle",
      installPath: null,
      installedVersion: null,
      latestVersion: null,
      belowMinimum: false,
      progress: null,
      error: null,
    };
  });

  handle("remote:getState", (event): RemoteState => {
    guard(event);
    return {
      status: "stopped",
      enabled: registry.getSetting("remoteEnabled"),
      bind: registry.getSetting("remoteBind"),
      port: registry.getSetting("remotePort"),
      token: registry.getSetting("remoteToken"),
      hasPassword: registry.getSetting("remotePasswordHash") !== "",
      urls: [],
      tokenUrls: [],
      webBundleMissing: false,
      error: null,
    };
  });

  handle("webhooks:getState", (event): WebhooksState => {
    guard(event);
    return {
      enabled: registry.getSetting("webhooksEnabled"),
      credentialStore: false,
      webhooks: [],
      deliveries: [],
    };
  });

  handle("mcp-endpoint:getState", (event): McpEndpointState => {
    guard(event);
    return {
      enabled: registry.getSetting("mcpEndpointEnabled"),
      clients: [],
      calls: [],
    };
  });

  handle("provider-oauth:getState", (event): ProviderOAuthState => {
    guard(event);
    return {
      providerId: null,
      phase: "idle",
      url: null,
      instructions: null,
      prompt: null,
      error: null,
    };
  });

  handle("window:setChrome", (event, background: unknown, symbol: unknown) => {
    guard(event);
    if (typeof background !== "string" || typeof symbol !== "string") return;
    if (win.isDestroyed()) return;
    try {
      win.setTitleBarOverlay({ color: background, symbolColor: symbol, height: 36 });
    } catch {
      // No overlay on this platform.
    }
  });

  handle("artifacts:list", (event, ...args: unknown[]) => forward(event, "artifacts:list", args));

  const earlyChannels: ReadonlySet<string> = new Set(EARLY_CHANNELS);
  for (const declaration of Object.values(BACKEND_CHANNELS)) {
    if (declaration.kind !== "request" || earlyChannels.has(declaration.channel)) continue;
    handle(declaration.channel, (event, ...args: unknown[]) =>
      forward(event, declaration.channel, args),
    );
  }

  let disposed = false;
  return {
    registry,
    hydrated,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposeHandlers) dispose();
    },
  };
}
