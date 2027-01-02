/**
 * The headless session cluster (issue #1010): the REAL desktop
 * `SessionManager` — the same sources the desktop ships, unedited — composed
 * for a windowless lite fleet member. Bundled by `scripts/bundle-session.mjs`,
 * which swaps the closure's runtime-Electron leaf (`browser-pane-contents.ts`)
 * for a shim and fails loudly on any other Electron reach (the drift gate).
 *
 * The shape is `RemoteHost`-ready (`packages/server`): the owning slice wires
 * `handlers()` + `on` into `startRemoteServer`. Channels that are physically
 * impossible without a window — browser/device panes, OS dialogs, updates,
 * auth-pick, fleet terminals — are ABSENT from the tables, never denied
 * (#449): `dispatchRequest` rejects an absent request channel and
 * `dispatchNotify` ignores an absent notify channel.
 */
import * as os from "node:os";
import * as path from "node:path";
import {
  CH,
  FLEET_LABEL_MAX,
  RoutineRunHistory,
  RoutineStore,
  SessionSpendDiskCache,
  SettledRetention,
  TempSweep,
  TITLE_MODEL_ROLES,
  checkoutBranch,
  clearDocumentScratch,
  clearImageScratch,
  createBranch,
  currentWorktreeBranch,
  deleteSideQuestionFiles,
  detectProjectIcon,
  forkParentLineage,
  formatModelRole,
  generateBranchNameWithOmp,
  getScopedCapabilities,
  getMarketplacesRegistryPath,
  getOmpAgentDir,
  getOmpDataRoot,
  applyChatToolOverrides,
  withChatToolOverride,
  withoutChatToolOverride,
  getWatchdogRoster,
  hydrateSessionFile,
  isInChatsRoot,
  isCanonicalFleetWorkspaceDir,
  isInFleetWorkspacesRoot,
  isSafeAgentName,
  isSafeSelector,
  isValidMcpServerName,
  isWithin,
  listBranches,
  listProjectFiles,
  mergeWorktreeBranch,
  parseRoutineSpendDefaults,
  projectIconDataUrl,
  providerKeyEnv,
  pullBranch,
  pullRequestUrl,
  pushBranch,
  readBranchDiff,
  readBranchDiffStat,
  createCachedHostResources,
  sampleDisk,
  readBranchFileLines,
  readInstalledOmpVersion,
  readMergeBackStatus,
  readModelCatalog,
  readModelsFileModelProviders,
  readOmpAdvisorDefaults,
  readOmpModelRole,
  readProjectConfigMap,
  readProjectFile,
  readProjectFileBytes,
  writeProjectFile,
  checkProjectFiles,
  reclaimCheckouts,
  renderSessionSummary,
  resolveCouncilRoster,
  resolveFileMentions,
  readInstalledOmpVersionCached,
  resolveMcpServers,
  resolveMergeDestination,
  resolveProjectPath,
  resolveRepositoryKey,
  resolveSessionLocation,
  routineInputFromAgentCreate,
  setMcpServerEnabled,
  setProjectConfigMapEntry,
  setScopedCapability,
  setWatchdogRoster,
  withoutProviderKeys,
  type AdvisorDefaults,
  type ApprovalMode,
  type BackendState,
  type BranchListOptions,
  type CapabilitySnapshot,
  type ChannelTable,
  type CollabAccess,
  type ConsoleProgram,
  type CouncilWriteRequest,
  type DocumentAttachment,
  type FinishOutcome,
  type HeldPromptRequest,
  type ImageAttachment,
  type KnowledgeHome,
  type LiveState,
  type McpSetEnabledRequest,
  type ModelCatalogSnapshot,
  type OwnedSessionRecord,
  type PlanReviewVerdict,
  type ProjectGroup,
  type ProjectIcon,
  type ProjectIconRequest,
  type ProjectRecord,
  type ProjectSubagentModelsResult,
  type ProjectWorktreeSetup,
  type SessionCapabilityOverrides,
  type PullRequestLookup,
  type RasterNormalizer,
  type RoutineDryRunRequest,
  type RoutineInput,
  type RoutinePatch,
  type RoutineTestScriptRequest,
  type RpcFrame,
  type ScheduledPromptRequest,
  type ScopedCapabilityMutation,
  type ChatToolClearRequest,
  type ChatToolOverrideRequest,
  type ChatToolRows,
  type ServiceTier,
  type SessionMode,
  type SessionSummary,
  type SpawnGateState,
  type SpawnRequest,
  type SpendTotals,
  type SubagentModelMap,
  type ProjectMcpPreference,
  type SwarmRoleModels,
  type SwarmWorkerToolReplyPayload,
  type WatchdogWriteRequest,
  type WorkspacePolicy,
  type WorktreeReleaseOptions,
} from "@omp-ui/core";
import type { AgentQuery, Command } from "@omp-ui/core/agents/types";
import { AgentService, type AgentServiceOptions } from "../../../desktop/src/main/agents/service";
import { buildSealedProviderResolver } from "../../../desktop/src/main/agents/connections";
import { readCurrentSessionBranch } from "../../../desktop/src/main/agents/session-context";
import { HeadWatcherHub } from "../../../desktop/src/main/git-head-watchers";
import { resolveReviewSources } from "../../../desktop/src/main/native-review-source";
import type { ReviewRange } from "@omp-ui/core/native-share-review";
import { readConfinedPlanFile } from "../../../desktop/src/main/plan-file";
import { PullRequestPoller } from "../../../desktop/src/main/pull-request-poller";
import { RoutineCatalogService } from "../../../desktop/src/main/routine-catalog";
import { mcpSpawnPreferencesFor } from "../../../desktop/src/main/spawn-config";
import { RoutineLifecycleManager } from "../../../desktop/src/main/routine-lifecycle";
import { ROUTINES_DISABLED_ERROR } from "../../../desktop/src/main/routine-scheduler";
import { runRoutineScript } from "../../../desktop/src/main/routine-scripts";
import { RoutineService } from "../../../desktop/src/main/routine-service";
import {
  SessionManager,
  type SessionManagerDependencies,
} from "../../../desktop/src/main/session-manager";
import { SnoozeClock } from "../../../desktop/src/main/snooze-clock";
import { RemoteSwarmWorkerRelay } from "../../../desktop/src/main/swarm-worker-relay";
import { applyAgentsEnvOverride, checkAgentsGateEdit } from "../agents-gate";
import type { LiteAgentsControl, LiteAgentsStatus, LiteRoutinesControl, LiteSessions } from "../seams";
import { createLocalRoutineDispatch } from "./local-routine-dispatch";

// Node-only entry points for the owner's binary capability check. Never IPC.
export { AgentService };
export { probeAgentIsolation } from "../../../desktop/src/main/agents/isolation";
export { nativeTurn } from "../../../desktop/src/main/agents/native";
export { startModelBroker } from "../../../desktop/src/main/agents/model-broker";
export { buildAgentLaunch } from "@omp-ui/core/agents/launch";

/** One load sample per window for every session card reading this host. */
const hostResources = createCachedHostResources();

/** One rebroadcast frame; the seam's sink signature (RemoteHost addSink). */
type LiteSink = (channel: string, args: unknown[]) => void;

/**
 * The seam shape plus the manager and routine handles: `startLiteFleetMember({ sessions })`
 * consumes it as a plain LiteSessions; the composition slice may reach the
 * real SessionManager and RoutineService behind it for its own getters.
 */
export interface LiteSessionBundle extends LiteSessions {
  readonly sessions: SessionManager;
  readonly agents: AgentService;
  readonly agentsControl: LiteAgentsControl;
  readonly routines: RoutineService;
  readonly routinesControl: LiteRoutinesControl;
  addProject(rawPath: string): Promise<ProjectRecord>;
}

// The bundle owns the two event seams every desktop caller injects (`send`,
// `broadcast`) and the host-internal routine hooks (`routineLifecycle`,
// `routines`), so the composition root passes everything EXCEPT these four.
export type LiteSessionBundleDependencies = Omit<
  SessionManagerDependencies,
  "send" | "broadcast" | "routineLifecycle" | "routines" | "swarmWorkerRelay"
> & {
  /** Member's stable instance id (<dataDir>/instance-id); defaults to registry instanceId. */
  instanceId?: string;
  /** Process env used for provider-probe commands; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Captured before loading the bundle; direct callers can supply env instead. */
  agentsOverride?: boolean | null;
  agentProbe?: AgentServiceOptions["probe"];
  peerCredentials?: AgentServiceOptions["peerCredentials"];
  /** Override paths for routines.json / routine-runs.json (defaults beside registryFile). */
  routinesFile?: string;
  routineRunsFile?: string;
  /** Host label shown in Routines header ("Routines on <machine>"); defaults to os.hostname(). */
  machineLabel?: () => string;
  /** Optional catalog/model-probe overrides for deterministic unit tests. */
  routineCatalog?: Pick<RoutineCatalogService, "list" | "clearCache">;
  readChatModels?: () => Promise<ModelCatalogSnapshot>;
  /** Optional pull-request lookup override for deterministic unit tests. */
  pullRequestLookup?: (cwd: string, branches: readonly string[]) => Promise<PullRequestLookup>;
  /** Disable background PR polling timers (default true). */
  pullRequestsEnabled?: boolean;
};
/** Settings `BackendState` must never carry (the BackendBroadcastSettings omit list). */
const NON_BROADCAST_SETTINGS: readonly string[] = [
  "memoryDefaultsSeeded",
  "autoThinkingDefaultSeeded",
  "telemetryThemesConsentId",
  "hibernateManualDefaultSeeded",
  "themeAgentAccessDefaultOnSeeded",
  "streamStallTenMinDefaultSeeded",
  "swarmDefaultOnSeeded",
  "transcriptStyleCleanDefaultSeeded",
  "fleetCeilingUnifiedSeeded",
  "settledRetentionDefaultSeeded",
  "remoteEnabled",
  "remoteBind",
  "remotePort",
  "remoteToken",
  "remotePasswordHash",
  "remotePasswordSalt",
  "instanceId",
  "councilRoster",
  "chatLastModel",
  "chatLastThinkingLevel",
  "webhooksEnabled",
  "mcpEndpointEnabled",
];

/**
 * Headless RasterNormalizer (ADR-0002 / #1010 / #1374): no Electron nativeImage.
 * Accepts already-compact PNGs (<= 32 KiB) verbatim after verifying the PNG
 * signature; returns null for JPEG (cannot transcode to PNG without native
 * codec) and oversized PNGs (cannot downscale). SVG, GIF, WebP, and bitmap ICO
 * ride core's passthrough path untouched.
 */
const HEADLESS_RASTER_MAX_BYTES = 32 * 1024;
const headlessRasterNormalizer: RasterNormalizer = (bytes) => {
  if (bytes.length === 0 || bytes.length > HEADLESS_RASTER_MAX_BYTES) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return bytes;
  }
  return null;
};

/**
 * Builds the lite session cluster over a real `SessionManager`.
 *
 * The caller supplies the same dependency bag the desktop backend builds —
 * registry, provider keys, roots, and the pane/verifier picks — minus `send`
 * and `broadcast`, which belong to this bundle's sink fan-out. Pane seams are
 * still forwarded: SessionManager constructs its pane hosts internally, but
 * every window-touching path behind them (page factory, encoders) only runs
 * when a pane channel is dispatched, and lite ships none of those channels.
 */
export function createSessionBundle(input: LiteSessionBundleDependencies): LiteSessionBundle {
  const agentsOverride = input.agentsOverride === undefined
    ? applyAgentsEnvOverride(input.registry, input.env ?? process.env)
    : input.agentsOverride;
  const sinks = new Set<LiteSink>();
  const emit = (channel: string, ...args: unknown[]): void => {
    for (const sink of [...sinks]) sink(channel, args);
  };

  const sessionsRoot = input.getSessionsRoot();
  const archiveRoot = input.getArchiveRoot();
  const worktreesRoot = input.getWorktreesRoot();
  const chatsRoot = input.getChatsRoot();
  const fleetWorkspacesRoot = input.getFleetWorkspacesRoot?.() ?? path.join(path.dirname(input.registryFile), "fleet-workspaces");

  const projectProbes = new Set<Promise<unknown>>();
  const trackProbe = <T>(probe: Promise<T>): Promise<T> => {
    projectProbes.add(probe);
    const drop = (): void => {
      projectProbes.delete(probe);
    };
    probe.then(drop, drop);
    return probe;
  };

  const registeredProjectPath = (projectPath: string): string => {
    if (!input.registry.projects.some((project) => project.path === projectPath)) {
      throw new Error("that project is not registered here");
    }
    return projectPath;
  };

  const registeredProjectOrWorktreePath = (cwd: string): string => {
    if (input.registry.projects.some((project) => project.path === cwd)) return cwd;
    if (
      isWithin(worktreesRoot, cwd) &&
      input.registry.sessions.some((session) => session.worktree?.path === cwd)
    ) {
      return cwd;
    }
    throw new Error("that project is not registered here");
  };

  const registeredSessionCwd = (cwd: string): string => {
    if (input.registry.projects.some((project) => project.path === cwd)) return cwd;
    if (
      isWithin(worktreesRoot, cwd) &&
      input.registry.sessions.some((session) => session.worktree?.path === cwd)
    ) {
      return cwd;
    }
    if (
      isWithin(chatsRoot, cwd) &&
      input.registry.sessions.some((session) => session.chat && session.projectCwd === cwd)
    ) {
      return cwd;
    }
    if (
      isCanonicalFleetWorkspaceDir(fleetWorkspacesRoot, cwd) &&
      input.registry.sessions.some(
        (session) =>
          session.ephemeralWorkspace != null &&
          path.resolve(session.ephemeralWorkspace.workspacePath) === path.resolve(cwd),
      )
    ) {
      return cwd;
    }
    throw new Error("that project is not registered here");
  };

  const editorForbiddenRoots = (): string[] => {
    const env = input.env ?? process.env;
    return Array.from(
      new Set(
        [
          input.registryFile ? path.dirname(input.registryFile) : undefined,
          getOmpAgentDir(env),
          getOmpDataRoot(env),
          path.dirname(getMarketplacesRegistryPath(env)),
          sessionsRoot,
          archiveRoot,
        ].filter((root): root is string => Boolean(root)),
      ),
    );
  };

  const headWatchers = new HeadWatcherHub({
    onChanged: (projectCwd) => emit(CH.onBranchChanged, projectCwd, null),
  });

  /** Single-flight coalescing broadcast loop mirroring desktop MainBackend (#1286). */
  let broadcastRequests = 0;
  let broadcastInFlight = false;
  const broadcastWaiters: { order: number; settle: PromiseWithResolvers<void> }[] = [];

  const runBroadcastLoop = async (): Promise<void> => {
    broadcastInFlight = true;
    try {
      while (broadcastWaiters.length > 0) {
        await Promise.resolve();
        const coversThrough = broadcastRequests;
        let failure: unknown = null;
        try {
          emit(CH.onStateChanged, await buildState());
        } catch (error) {
          failure = error;
        }
        const covered: { order: number; settle: PromiseWithResolvers<void> }[] = [];
        while (broadcastWaiters.length > 0 && broadcastWaiters[0]!.order <= coversThrough) {
          covered.push(broadcastWaiters.shift()!);
        }
        for (const w of covered) {
          if (failure === null) w.settle.resolve();
          else w.settle.reject(failure);
        }
      }
    } finally {
      broadcastInFlight = false;
    }
  };

  const broadcast = (): Promise<void> => {
    const waiter = { order: ++broadcastRequests, settle: Promise.withResolvers<void>() };
    broadcastWaiters.push(waiter);
    if (!broadcastInFlight) void runBroadcastLoop();
    return waiter.settle.promise;
  };

  const baseEnv = input.env ?? process.env;
  const dataDir = path.dirname(input.registryFile);
  const routineHistory = new RoutineRunHistory(input.routineRunsFile ?? path.join(dataDir, "routine-runs.json"));
  const spendCache = new SessionSpendDiskCache();
  const machineLabel =
    input.machineLabel ?? (() => [...os.hostname()].slice(0, FLEET_LABEL_MAX).join("") || "omp-ui");

  const providerKeyOverlay = (): NodeJS.ProcessEnv =>
    providerKeyEnv((envName) => input.providerKeys.rolloutValue(envName));
  const providerProbeEnv = (): NodeJS.ProcessEnv => ({
    ...withoutProviderKeys(baseEnv),
    ...providerKeyOverlay(),
  });
  const readChatModels =
    input.readModelCatalog ??
    input.readChatModels ??
    ((extraEnv?: NodeJS.ProcessEnv) =>
      readModelCatalog({
        ompPath: input.getOmpPath(),
        env: extraEnv ? { ...providerProbeEnv(), ...extraEnv } : providerProbeEnv(),
      }));
  const hasConfiguredModelsFileProvider =
    input.hasConfiguredModelsFileProvider ?? (() => readModelsFileModelProviders().length > 0);

  let managerRef: SessionManager | null = null;
  let agentsRef: AgentService | null = null;
  let routinesRef: RoutineService | null = null;
  let routineLifecycle: RoutineLifecycleManager | null = null;
  let pullRequestsRef: PullRequestPoller | null = null;

  const snoozeClock = new SnoozeClock({
    sessions: () => input.registry.sessions,
    updateSession: (tabId, patch) => {
      const updated = input.registry.updateSession(tabId, patch);
      if (patch.snoozed === false) void managerRef?.cancelSnoozePark(tabId);
      return updated;
    },
    broadcast: () => void broadcast(),
  });

  const swarmWorkerRelay = new RemoteSwarmWorkerRelay((channel, args) => emit(channel, ...args));

  // Windowless default where a desktop default would reach Electron: the
  // partition clearer's fallback dynamic-imports browser-pane-contents (the
  // bundle shims it anyway; this keeps a unit-tested desktop build honest).
  const { peerCredentials, ...sessionInput } = input;
  const manager = new SessionManager({
    ...sessionInput,
    getHostId: input.getHostId ?? (() => input.instanceId ?? input.registry.getSetting("instanceId")),
    send: emit,
    broadcast,
    swarmWorkerRelay,
    readModelCatalog: readChatModels,
    getFleetWorkspacesRoot: () => fleetWorkspacesRoot,
    hasConfiguredModelsFileProvider,
    planFormatOverride: input.planFormatOverride ?? "md",
    vaultsEnabled: false,
    onSnoozeCleared: () => snoozeClock.sync(),
    onTurnEnded: (tabId) => pullRequestsRef?.onTurnEnded(tabId),
    onPullRequestCreated: (tabId) => pullRequestsRef?.onTurnEnded(tabId),
    browserPane: {
      ...input.browserPane,
      clearPartition: async () => {},
    },
    routines: {
      create: async (_tabId, args) => {
        const record = await routinesRef!.create(routineInputFromAgentCreate(args, new Date().toISOString()));
        return { id: record.id, name: record.name };
      },
      update: async (_tabId, args) => {
        const { record, wasEnabled } = await routinesRef!.updateFromAgent(args, new Date().toISOString());
        return { id: record.id, name: record.name, wasEnabled, enabled: record.enabled };
      },
      state: () => routinesRef!.state(),
      remove: (id) => routinesRef!.remove(id),
      runNow: (id) => routinesRef!.runNow(id),
      dryRun: (req) => routinesRef!.dryRun(req),
      toolCatalog: (projectCwd) => routinesRef!.toolCatalog(projectCwd),
      testScript: (req) => routinesRef!.testScript(req),
    },
    agents: () => agentsRef ?? undefined,
    routineLifecycle: (access) => {
      routineLifecycle = new RoutineLifecycleManager({
        ...access,
        runDirectory: access.routineRunDirectory,
        runScript: (command, cwd, env) => runRoutineScript(command, cwd, env),
        history: routineHistory,
        isEnabled: () => input.registry.getSetting("routinesEnabled"),
        publish: () => routinesRef?.publish(),
        readSessionSpend: async (tabId) => {
          const record = input.registry.sessions.find((s) => s.tabId === tabId);
          if (!record) return null;
          const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, record.lineageDir, record.sessionId);
          if (loc.where === "missing") return null;
          return spendCache.read(loc);
        },
      });
      return routineLifecycle;
    },
  });
  managerRef = manager;
  snoozeClock.sync();
  headWatchers.startAll(input.registry.projects.map((p) => p.path));

  const pullRequests = new PullRequestPoller({
    sessions: () => input.registry.sessions,
    updateSession: (tabId, patch) => input.registry.updateSession(tabId, patch),
    autoSettleDefault: () => input.registry.getSetting("autoSettleMergedPullRequests"),
    isLive: (tabId) => manager.isLive(tabId),
    liveStartedAt: (tabId) => manager.liveStartedAt(tabId),
    isTurnRunning: (tabId) => manager.isTurnRunning(tabId),
    settle: (tabId) => manager.settleSession(tabId),
    reclaimMergedWorktree: (tabId) => manager.reclaimMergedWorktree(tabId),
    currentBranch: (worktreePath) => currentWorktreeBranch(worktreePath),
    broadcast: () => void broadcast(),
    announceSettled: (settled) => emit(CH.onSessionsAutoSettled, settled),
    isFocused: () => false,
    ...(input.pullRequestLookup === undefined ? {} : { lookup: input.pullRequestLookup }),
  });
  pullRequestsRef = pullRequests;
  if (input.pullRequestsEnabled !== false) {
    pullRequests.start();
  }

  const liveRoutineCapabilities = (
    projectCwd: string,
    expectedMcpDisabledKey?: string,
  ): CapabilitySnapshot | null => {
    let best: CapabilitySnapshot | null = null;
    for (const s of input.registry.sessions) {
      if (s.projectCwd !== projectCwd || s.chat || s.untrusted === true) continue;
      if (
        expectedMcpDisabledKey !== undefined &&
        manager.sessionMcpDisabledKey(s.tabId) !== expectedMcpDisabledKey
      ) {
        continue;
      }
      const snap = manager.capabilitySnapshot(s.tabId);
      if (snap !== null && snap.tools.status === "available" && (best === null || snap.updatedAt > best.updatedAt)) {
        best = snap;
      }
    }
    return best;
  };

  const routines = new RoutineService({
    agentRegistryDir: dataDir,
    store: new RoutineStore(input.routinesFile ?? path.join(dataDir, "routines.json")),
    history: routineHistory,
    catalog:
      input.routineCatalog ??
      new RoutineCatalogService({
        hasVaults: () => false,
        liveCapabilities: liveRoutineCapabilities,
        mcpPreferences: (projectCwd) => mcpSpawnPreferencesFor(input.registry, projectCwd, false),
        getOmpPath: input.getOmpPath,
        probeEnv: providerKeyOverlay,
      }),
    lifecycle: routineLifecycle!,
    isEnabled: () => input.registry.getSetting("routinesEnabled"),
    defaultWarnCostUsd: () => input.registry.getSetting("routineWarnCostUsd"),
    defaultMaxCostUsd: () => input.registry.getSetting("routineMaxCostUsd"),
    hasProject: (projectCwd) => input.registry.projects.some((p) => p.path === projectCwd),
    sessions: () => input.registry.sessions,
    clearSessionRoutine: (tabId) => input.registry.updateSession(tabId, { routine: null }),
    markSessionSettled: (tabId, settledAtMs) =>
      input.registry.updateSession(tabId, {
        settledAtMs,
        snoozed: false,
        snoozedUntilMs: null,
        reminderAtMs: null,
      }),
    isLive: (tabId) => manager.isLive(tabId),
    isTurnRunning: (tabId) => manager.isTurnRunning(tabId),
    awaitingHumanAnswer: (tabId) => manager.pendingAnswer(tabId),
    deleteSession: (tabId, cascade) => manager.deleteSession(tabId, cascade),
    dispatch: createLocalRoutineDispatch({
      registry: input.registry,
      instanceId: () => input.instanceId ?? input.registry.getSetting("instanceId"),
      machineLabel,
      providerReady: (cwd) => manager.modelProviderReady(cwd),
      spawnLocal: (req) => manager.spawn(req),
      settleOrphan: (tabId) => manager.settleSession(tabId),
    }),
    artifactRefreshBlocked: () => "The artifact library is disabled",
    machineLabel,
    send: (state) => emit(CH.onRoutinesState, state),
    broadcast: () => void broadcast(),
  });
  routinesRef = routines;
  routines.boot();

  const agentOperator = { kind: "operator", id: "operator" } as const;
  let agentShutdown: Promise<void> | undefined;
  let agentBroadcast = Promise.resolve();
  const agents = new AgentService({
    routines,
    peerCredentials,
    registryDir: dataDir,
    hostId: input.instanceId ?? input.registry.getSetting("instanceId"),
    enabled: input.registry.getSetting("persistentAgentsEnabled"),
    override: agentsOverride,
    ompPath: input.getOmpPath,
    env: baseEnv,
    readChatModels: () => readChatModels(),
    providerEnv: providerKeyOverlay,
    hostEnv: () => baseEnv,
    probe: input.agentProbe,
    routinesEnabled: () => input.registry.getSetting("routinesEnabled"),
    projects: () => input.registry.projects.map((project) => project.path).filter(path.isAbsolute),
    promotionSource: (sessionId) => {
      const record = input.registry.sessions.find((s) => s.sessionId === sessionId && !s.private);
      return record ? { root: sessionsRoot, lineage: record.lineageDir } : null;
    },
    isPrivateSession: (sessionId) => {
      let found = false;
      for (const record of input.registry.sessions) {
        if (record.sessionId !== sessionId) continue;
        if (record.private || found) return true;
        found = true;
      }
      return !found;
    },
    ...buildSealedProviderResolver(
      (envName) => input.providerKeys.storedValue(envName),
      () => input.providerKeys.storedEnvNames(),
    ),
    // Remote LAN clients on Host Lite are never local operators for credential binding writes.
    isLocalOperator: () => false,
    workspace: {
      readSessionsByIds: (ids) => {
        const wanted = new Set(ids);
        const out: Array<{ id: string; label: string; updatedAt: number; text: string }> = [];
        for (const s of input.registry.sessions) {
          if (s.private || !s.sessionId || s.mode !== "rpc-ui" || !wanted.has(s.sessionId)) continue;
          try {
            const branch = readCurrentSessionBranch(sessionsRoot, s.lineageDir, s.sessionId, null);
            const excerpt = branch.entries.slice(-6).map((e) => `${e.role === "user" ? "User" : "Assistant"}: ${e.text}`).join("\n");
            if (!excerpt) continue;
            out.push({
              id: s.sessionId,
              label: s.cachedTitle ?? s.sessionId.slice(0, 8),
              updatedAt: Date.parse(s.cachedModified ?? s.launchedAt) || Date.now(),
              text: excerpt.slice(0, 8192),
            });
          } catch { /* skip unreadable */ }
        }
        return out;
      },
      listProjectActivity: (projectCwd, lookbackDays) => {
        if (!input.registry.projects.some((p) => p.path === projectCwd)) return null;
        const bounded = Math.min(7, Math.max(1, lookbackDays));
        const cutoff = Date.now() - bounded * 86_400_000;
        const rows = input.registry.sessions
          .filter((s) => !s.private && s.projectCwd === projectCwd)
          .filter((s) => Date.parse(s.cachedModified ?? s.launchedAt) >= cutoff)
          .slice(0, 20)
          .map((s) => `- ${s.cachedTitle ?? "Session"} (${s.settledAtMs ? "settled" : "active"})`);
        return rows.length > 0 ? { text: rows.join("\n"), at: Date.now() } : null;
      },
      listRoutineStatus: () => {
        if (!input.registry.getSetting("routinesEnabled")) return null;
        const rs = routines.state();
        const lines = rs.routines.slice(0, 30).map((r) => `- ${r.name}: ${r.enabled ? "enabled" : "disabled"}`);
        return { text: lines.join("\n") || "No routines configured", at: Date.now() };
      },
      listFleetStatus: () => null,
      readArtifactText: () => null,
    },
    sessions: {
      resolve: (sessionId) => manager.resolveLiveAgentOrigin(sessionId),
      resolveByTab: (tabId) => manager.resolveLiveAgentOriginByTab(tabId),
      share: (origin, card, text) => manager.shareAgentAdvice(origin, card, text),
    },
    onChange: (hostId, seq) => emit(CH.onAgentsChanged, hostId, seq),
    onStatus: () => {
      if (agentShutdown) return;
      agentBroadcast = broadcast().catch((error) => {
        console.warn("[host-lite] agent status broadcast failed:", error);
      });
    },
  });
  agentsRef = agents;
  const disposeAgents = (): Promise<void> => (agentShutdown ??= agents.dispose().finally(() => agentBroadcast));
  const agentStatus = (): LiteAgentsStatus => ({
    enabled: input.registry.getSetting("persistentAgentsEnabled"),
    ready: agents.isReady(),
    ...agents.features(),
  });
  const setAgentsEnabled = async (on: boolean): Promise<LiteAgentsStatus> => {
    if (agentShutdown) throw new Error("Agent owner closed");
    checkAgentsGateEdit(agentsOverride, on);
    if (on) {
      // Never start work if the durable opt-in could not be written.
      input.registry.setSetting("persistentAgentsEnabled", true);
      await agents.setEnabled(true);
    } else {
      // setEnabled fences admission and aborts a pending probe synchronously.
      manager.clearAgentTracking();
      const draining = agents.setEnabled(false);
      try {
        input.registry.setSetting("persistentAgentsEnabled", false);
      } finally {
        await draining;
      }
    }
    await agentBroadcast;
    return agentStatus();
  };
  const agentsControl: LiteAgentsControl = {
    state: agentStatus,
    enable: () => setAgentsEnabled(true),
    disable: () => setAgentsEnabled(false),
    async stopAll() {
      const receipt = await agents.stopAll();
      if (receipt.status === "blocked" || receipt.status === "conflict") {
        throw new Error(receipt.reason ?? "Could not stop all agents");
      }
      return agentStatus();
    },
  };

  const settledRetention = new SettledRetention({
    getRetentionDays: () => input.registry.getSetting("settledRetentionDays"),
    getGraceFloorMs: () => input.registry.getSetting("settledRetentionGraceFloorMs"),
    sessions: () => input.registry.sessions,
    isLive: (tabId) => manager.isLive(tabId),
    isViewed: (tabId) => manager.isViewed(tabId),
    awaitingHumanAnswer: (tabId) => manager.pendingAnswer(tabId),
    reclaimMergedWorktree: (tabId) => manager.reclaimMergedWorktree(tabId),
    deleteSession: (tabId) => manager.deleteSession(tabId, false, { requireCleanWorktree: true }),
  });
  settledRetention.start();

  const tempSweep = new TempSweep({
    baseTmpDir: input.getTempBaseDir?.(),
    hostId: input.getHostId?.() ?? input.instanceId ?? input.registry.getSetting("instanceId"),
    isRetainedLineage: (lineageDir) => manager.isTempLineageRetained(lineageDir),
    onSwept: (res) => {
      const total =
        res.removedSessionDirs.length +
        res.removedScratchFiles.length +
        res.removedLeftovers.length;
      if (total > 0) {
        console.log(
          `[host-lite] temp sweep removed ${res.removedSessionDirs.length} session dir(s), ` +
            `${res.removedScratchFiles.length} scratch file(s), ${res.removedLeftovers.length} leftover(s)`,
        );
      }
    },
  });
  tempSweep.start();
  const routinesControl: LiteRoutinesControl = {
    state: () => routines.state(),
    enable: async (caps) => {
      const patch: { routinesEnabled: boolean; routineWarnCostUsd?: number; routineMaxCostUsd?: number } = {
        routinesEnabled: true,
      };
      if (caps !== undefined && (caps.warnUsd !== undefined || caps.maxUsd !== undefined)) {
        const validated = parseRoutineSpendDefaults({
          warnUsd: caps.warnUsd ?? input.registry.getSetting("routineWarnCostUsd"),
          maxUsd: caps.maxUsd ?? input.registry.getSetting("routineMaxCostUsd"),
        });
        patch.routineWarnCostUsd = validated.warnUsd;
        patch.routineMaxCostUsd = validated.maxUsd;
      }
      // Single atomic write BEFORE arming scheduler timers so an overdue fire
      // immediately sees the new spend caps.
      input.registry.setSettings(patch);
      routines.onEnabledChanged(true);
      agents.routinesChanged();
      await broadcast();
      return routines.state();
    },
    disable: async () => {
      input.registry.setSetting("routinesEnabled", false);
      routines.onEnabledChanged(false);
      agents.routinesChanged();
      await broadcast();
      return routines.state();
    },
    setSpendDefaults: async (caps) => {
      if (!input.registry.getSetting("routinesEnabled")) {
        throw new Error(ROUTINES_DISABLED_ERROR);
      }
      const validated = parseRoutineSpendDefaults({
        warnUsd: caps.warnUsd ?? input.registry.getSetting("routineWarnCostUsd"),
        maxUsd: caps.maxUsd ?? input.registry.getSetting("routineMaxCostUsd"),
      });
      input.registry.setSettings({
        routineWarnCostUsd: validated.warnUsd,
        routineMaxCostUsd: validated.maxUsd,
      });
      routines.publish();
      await broadcast();
      return routines.state();
    },
  };

  const gate = input.spawnGate;

  const spawnGateState: SpawnGateState = {
    model: gate !== undefined && gate.model !== null ? formatModelRole(gate.model) : null,
    advisorModel: gate !== undefined && gate.advisorModel !== null ? formatModelRole(gate.advisorModel) : null,
  };

  /** backend.ts `summarize`, copied: the ephemeral fields all read SessionManager/registry. */
  async function summarize(
    record: OwnedSessionRecord,
    tabByLineage: ReadonlyMap<string, string>,
    seenSpendFiles: Set<string>,
  ): Promise<SessionSummary> {
    const loc = await resolveSessionLocation(sessionsRoot, archiveRoot, record.lineageDir, record.sessionId);
    const live: LiveState = manager.isLive(record.tabId)
      ? "live"
      : loc.where === "active"
        ? "dormant"
        : loc.where === "archived"
          ? "archived"
          : record.sessionId === null
            // omp writes the transcript lazily, on the first turn (#1265).
            ? "dormant"
            : "missing";
    const streamStalled = manager.isStreamStalled(record.tabId);
    const turnRunning = manager.isTurnRunning(record.tabId);
    const turnAwaitingAsyncWork = manager.isTurnAwaitingAsyncWork(record.tabId);
    const awaitingHumanAnswer = manager.pendingAnswer(record.tabId);
    let title = record.cachedTitle;
    let status: SessionSummary["status"] = null;
    let forkParentDir: string | null = null;
    if (loc.where === "active") {
      try {
        const h = await hydrateSessionFile(loc.filePath);
        forkParentDir = forkParentLineage(h.parentSession, record.lineageDir);
        if (h.title?.trim()) title = h.title;
        status = h.status;
        const patch: Partial<Omit<OwnedSessionRecord, "tabId">> = {};
        if (h.id && h.id !== record.sessionId) patch.sessionId = h.id;
        const headTitle = h.title?.trim() ? h.title : null;
        if (headTitle !== record.cachedTitle) patch.cachedTitle = headTitle;
        const modified = h.mtime.toISOString();
        if (modified !== record.cachedModified) patch.cachedModified = modified;
        if (Object.keys(patch).length > 0) {
          record = input.registry.updateSession(record.tabId, patch) ?? record;
        }
      } catch {
        // Vanished mid-hydrate — render from cached fields.
      }
    }
    const liveSpend = manager.sessionSpendSnapshot(record.tabId);
    let spend: SpendTotals | null = null;
    if (liveSpend?.available === true) {
      spend = liveSpend.total;
    } else if (loc.where === "active" || loc.where === "archived") {
      seenSpendFiles.add(loc.filePath);
      try {
        spend = await spendCache.read(loc);
      } catch {
        spend = null;
      }
    }
    const sourceTabId = forkParentDir === null ? undefined : tabByLineage.get(forkParentDir);
    const forkSourceTabId =
      sourceTabId !== undefined && sourceTabId !== record.tabId ? sourceTabId : null;
    const gate = manager.planGate(record.tabId);
    const plan = manager.planStatus(record.tabId);
    const goal = manager.goalState(record.tabId);
    const vibe = manager.vibeSnapshot(record.tabId);
    const autoresearch = manager.autoresearchSnapshot(record.tabId);
    const bridgeAvailability = manager.bridgeAvailability(record.tabId);
    return {
      ...record,
      title: title?.trim() || "New session",
      status,
      live,
      forkSourceTabId,
      spend,
      pendingPlan: gate?.pending ?? null,
      planSettle: gate?.settle ?? null,
      ...(plan === undefined ? {} : { plan }),
      ...(bridgeAvailability === undefined ? {} : { bridgeAvailability }),
      streamStalled,
      turnRunning,
      turnAwaitingAsyncWork,
      awaitingHumanAnswer,
      pendingDialogs: manager.pendingDialogs(record.tabId),
      projectRequest: manager.projectRequests.prompt(record.tabId),
      ...(goal === undefined ? {} : { goal }),
      ...(autoresearch === undefined ? {} : { autoresearch }),
      ...(vibe === undefined ? {} : { vibe }),
      modelHold: manager.modelHold(record.tabId),
    };
  }

  /** backend.ts `buildState`, copied: settingsSnapshot minus the never-broadcast keys (secrets). */
  async function buildState(): Promise<BackendState> {
    const byProject = new Map<string, OwnedSessionRecord[]>();
    const chatRecords: OwnedSessionRecord[] = [];
    const ephemeralRecords: OwnedSessionRecord[] = [];
    const tabByLineage = new Map<string, string>();
    for (const record of input.registry.sessions) {
      if (!tabByLineage.has(record.lineageDir)) tabByLineage.set(record.lineageDir, record.tabId);
      if (record.chat) {
        chatRecords.push(record);
        continue;
      }
      if (record.ephemeralWorkspace != null) {
        ephemeralRecords.push(record);
        continue;
      }
      const group = byProject.get(record.projectCwd);
      if (group) group.push(record);
      else byProject.set(record.projectCwd, [record]);
    }
    const seenSpendFiles = new Set<string>();
    const groups: ProjectGroup[] = [];
    for (const project of input.registry.projects) {
      const sessions = await Promise.all(
        (byProject.get(project.path) ?? []).map((record) => summarize(record, tabByLineage, seenSpendFiles)),
      );
      groups.push({ project, sessions });
    }
    const chats = await Promise.all(chatRecords.map((record) => summarize(record, tabByLineage, seenSpendFiles)));
    const ephemeralSessions = await Promise.all(
      ephemeralRecords.map((record) => summarize(record, tabByLineage, seenSpendFiles)),
    );
    spendCache.prune(seenSpendFiles);
    const settings: Record<string, unknown> = { ...input.registry.settingsSnapshot() };
    for (const key of NON_BROADCAST_SETTINGS) delete settings[key];
    const broadcastSettings = settings as unknown as Omit<
      BackendState,
      "projects" | "chats" | "ephemeralSessions" | "spawnGate" | "remoteInstances" | "fleetPending" | "fleetTerminals" | "swarms" | "telemetryThemesEnabled"
    >;
    return {
      ...broadcastSettings,
      ...(broadcastSettings.persistentAgentsEnabled && agents.isReady() ? { agentsProtocol: 1 as const } : {}),
      ...(broadcastSettings.persistentAgentsEnabled || agentsOverride !== null ? { agentFeatures: agents.features() } : {}),
      artifactLibraryEnabled: false,
      editorAllowOutsideProject: false,
      swarmEnabled: false,
      planReviewLoopMode: "off",
      planReviewLoopMaxExchanges: 5,
      telemetryThemesEnabled: false,
      projects: groups,
      chats,
      ephemeralSessions,
      spawnGate: spawnGateState,
      // A join-only member never owns the owner-side rosters (#1010): it is
      // seen by owners, and its own joins live in the index slice's store.
      remoteInstances: [],
      fleetPending: [],
      fleetTerminals: [],
      swarms: [],
      planReviews: [],
    };
  }

  const addProjectPath = async (resolved: string): Promise<ProjectRecord> => {
    if (isInChatsRoot(chatsRoot, resolved)) {
      throw new Error("omp-ui's chats folder can't be registered as a project");
    }
    if (isInFleetWorkspacesRoot(fleetWorkspacesRoot, resolved)) {
      throw new Error("omp-ui's ephemeral fleet workspaces folder can't be registered as a project");
    }
    const record = input.registry.addProject(resolved);
    void headWatchers.start(resolved);
    // Repository key (issue #903, #1374): resolved off the add path — a git
    // probe must never fail or delay the add itself. One extra broadcast when a
    // key lands; a non-git folder resolves null and stays silent.
    void trackProbe((async () => {
      try {
        const key = await resolveRepositoryKey(resolved);
        if (key === null || key === record.repositoryKey) return;
        input.registry.setProjectRepositoryKey(resolved, key);
        void broadcast();
      } catch {
        // Swallowed by design: the add already succeeded; startup backfill retries.
      }
    })());
    await broadcast();
    return record;
  };

  const addProject = async (raw: string): Promise<ProjectRecord> =>
    addProjectPath(await resolveProjectPath(raw));

  const advisorDefaults = (projectCwd: string): AdvisorDefaults => {
    registeredSessionCwd(projectCwd);
    const defaults = readOmpAdvisorDefaults(projectCwd);
    return {
      enabled: defaults.enabled,
      model: defaults.role === null ? null : formatModelRole(defaults.role),
    };
  };

  const councilRosterView = (scopeCwd: string | null) => {
    const project =
      scopeCwd === null ? null : (input.registry.projects.find((p) => p.path === scopeCwd) ?? null);
    return resolveCouncilRoster(project === null ? null : project.path, {
      global: input.registry.getSetting("councilRoster"),
      project: project === null ? null : project.councilRoster,
    });
  };

  const suggestBranchName = async (projectCwd: string, planContext: string): Promise<string | null> => {
    const ompPath = input.getOmpPath();
    if (!ompPath) return null;
    if (
      input.registry.sessions.some(
        (s) => s.projectCwd === projectCwd && s.settledAtMs === null && s.untrusted === true,
      )
    ) {
      return null;
    }
    const role = readOmpModelRole(projectCwd, TITLE_MODEL_ROLES);
    try {
      return await generateBranchNameWithOmp({
        ompPath,
        projectCwd,
        model: role === null ? null : formatModelRole(role),
        prompt: planContext,
        providerEnv: providerKeyOverlay(),
      });
    } catch (err) {
      console.warn("[branch-name] model naming failed:", err);
      return null;
    }
  };

  const setProjectIcon = async (projectPath: string, req: ProjectIconRequest): Promise<ProjectIcon | null> => {
    registeredProjectPath(projectPath);
    let icon: ProjectIcon | null;
    if (req.kind === "none") {
      icon = { source: "none" };
    } else if (req.kind === "detect") {
      icon = await detectProjectIcon(projectPath, headlessRasterNormalizer);
    } else {
      const dataUrl = projectIconDataUrl(Buffer.from(req.data, "base64"), headlessRasterNormalizer);
      if (dataUrl === null) {
        throw new Error(
          "that file is not an image omp-ui can use as an icon (PNG, JPEG, ICO, or a small SVG, GIF, or WebP)",
        );
      }
      icon = { source: "custom", dataUrl };
    }
    if (input.registry.setProjectIcon(projectPath, icon)) await broadcast();
    return icon;
  };

  // ---------------------------------------------------------------------------
  // The handler subset: every `this.sessions.*` and `this.routines.*` mapping
  // of backend.ts `handlers()` that needs no window, copied with its argument
  // shape (plus `models:readChat` and the lineage-confined `plan:read` and
  // `side-question:delete`). Omitted by rule, absent not denied:
  // browserPane*/devicePane* (panes need a window),
  // reportStallCap/OS notifications (DesktopNotifier is an injected desktop
  // seam), the auth-bundle pick/import file channels (native dialogs),
  // app/omp update + restartForAppUpdate (electron-updater), project open /
  // vscode targets (window + OS integrations), fleetTerminal* / remoteInstance*
  // (the owner side), auth carry/pack/ingest transfers, settings setters
  // (including settings:setRoutinesEnabled and settings:setRoutineSpendDefaults,
  // which remain strictly host-local off the LAN WebSocket table per ADR-0100),
  // vault / artifact / stt / audio / diagnostics channels. The fleet provenance
  // rung on spawnSession is the index slice's gate (fleetServer), not the
  // cluster's, so raw `spawn` rides here.
  // ---------------------------------------------------------------------------
  const request = {
    [CH.getState]: () => buildState(),
    // Finding 3: every host-lite client is remote; directory browsing lists
    // arbitrary host paths and is desktop-only (omitted = unknown channel).
    [CH.addProject]: (raw: string) => addProject(raw),
    [CH.removeProject]: async (projectPath: string) => {
      if (manager.hasLiveInProject(projectPath)) {
        throw new Error("project has live sessions — settle them first");
      }
      headWatchers.stop(projectPath);
      manager.stopProjectWatchers(projectPath);
      const sessions = input.registry.sessions;
      const checkouts = sessions.flatMap((session) =>
        session.projectCwd === projectPath && session.worktree !== null
          ? [{ projectCwd: projectPath, worktree: session.worktree }]
          : [],
      );
      await reclaimCheckouts(checkouts, {
        worktreesRoot: input.getWorktreesRoot(),
        survivingSessions: sessions.filter((session) => session.projectCwd !== projectPath),
        warn: (message, error) =>
          error === undefined ? console.warn(`[lite] ${message}`) : console.warn(`[lite] ${message}`, error),
      });
      input.registry.removeProject(projectPath);
      await broadcast();
    },
    [CH.setProjectDefaultModel]: async (projectPath: string, model: string | null) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectDefaultModel(projectPath, model?.trim() || null);
      await broadcast();
    },
    [CH.setProjectDefaultAdvisorModel]: async (projectPath: string, model: string | null) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectDefaultAdvisorModel(projectPath, model?.trim() || null);
      await broadcast();
    },
    [CH.setProjectBrowserClock]: async (projectPath: string, on: boolean) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectBrowserClock(projectPath, on);
      await broadcast();
    },
    [CH.setProjectWorkspacePolicy]: async (projectPath: string, policy: WorkspacePolicy | null) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectWorkspacePolicy(projectPath, policy);
      await broadcast();
    },
    [CH.setProjectMcpServerOverride]: async (
      projectPath: string,
      name: string,
      pref: ProjectMcpPreference,
    ) => {
      registeredProjectPath(projectPath);
      if (!isValidMcpServerName(name)) {
        throw new Error(`Invalid MCP server name: ${JSON.stringify(name)}`);
      }
      input.registry.setProjectMcpServerOverride(projectPath, name, pref);
      routines.clearCatalogCache();
      await broadcast();
    },
    [CH.setProjectHostToolOverride]: async (
      projectPath: string,
      group,
      pref,
    ) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectHostToolOverride(projectPath, group, pref);
      await broadcast();
    },
    [CH.setChatHostToolOverride]: async (group, pref) => {
      input.registry.setChatHostToolOverride(group, pref);
      await broadcast();
    },
    [CH.setGlobalMcpServerEnabled]: async (name: string, enabled: boolean) => {
      if (!isValidMcpServerName(name)) {
        throw new Error(`Invalid MCP server name: ${JSON.stringify(name)}`);
      }
      input.registry.setGlobalMcpServerEnabled(name, enabled);
      routines.clearCatalogCache();
      await broadcast();
    },
    [CH.setProjectLastFinishOutcome]: async (projectPath: string, outcome: FinishOutcome | null) => {
      registeredProjectPath(projectPath);
      input.registry.setProjectLastFinishOutcome(projectPath, outcome);
      await broadcast();
    },
    [CH.setProjectWorktreeSetup]: async (projectPath: string, setup: ProjectWorktreeSetup | null) => {
      registeredProjectPath(projectPath);
      if (input.registry.setProjectWorktreeSetup(projectPath, setup)) await broadcast();
    },
    [CH.setProjectSwarmModels]: async (projectPath: string, models: SwarmRoleModels | null) => {
      registeredProjectPath(projectPath);
      if (input.registry.setProjectSwarmModels(projectPath, models)) await broadcast();
    },
    [CH.setProjectKnowledgeHome]: async (projectPath: string, home: KnowledgeHome | null) => {
      registeredProjectPath(projectPath);
      if (input.registry.setProjectKnowledgeHome(projectPath, home)) await broadcast();
    },
    [CH.setProjectIcon]: (projectPath: string, req: ProjectIconRequest) => setProjectIcon(projectPath, req),
    [CH.getProjectSubagentModels]: (projectCwd: string): ProjectSubagentModelsResult => {
      registeredSessionCwd(projectCwd);
      const layer = readProjectConfigMap(projectCwd, ["task", "agentModelOverrides"]);
      return { map: layer.shape === "map" ? layer.value : {}, layer };
    },
    [CH.setProjectSubagentModel]: async (projectCwd: string, agent: string, value: string | null) => {
      registeredProjectPath(projectCwd);
      if (!isSafeAgentName(agent)) throw new Error(`refusing unsafe agent name: ${agent}`);
      if (value !== null && !isSafeSelector(value)) {
        throw new Error(`refusing unsafe model selector: ${value}`);
      }
      await setProjectConfigMapEntry(projectCwd, ["task", "agentModelOverrides"], agent, value);
    },
    [CH.getMcpServers]: async (projectCwd: string | null) => {
      if (projectCwd !== null) registeredSessionCwd(projectCwd);
      // `disabledExtensions` layer semantics depend on the binary's version (#1688).
      return resolveMcpServers(
        projectCwd,
        undefined,
        await readInstalledOmpVersionCached(input.getOmpPath()),
      );
    },
    [CH.setMcpServerEnabled]: async (req: McpSetEnabledRequest) => {
      if (req.projectCwd !== null) registeredSessionCwd(req.projectCwd);
      return setMcpServerEnabled(
        req,
        undefined,
        await readInstalledOmpVersionCached(input.getOmpPath()),
      );
    },
    [CH.getScopedCapabilities]: (scopeCwd: string | null) => {
      if (scopeCwd !== null) registeredSessionCwd(scopeCwd);
      return getScopedCapabilities(scopeCwd, input.getOmpPath());
    },
    [CH.setScopedCapability]: (req: ScopedCapabilityMutation) => {
      if (req.scopeCwd !== null) registeredSessionCwd(req.scopeCwd);
      return setScopedCapability(req, input.getOmpPath());
    },
    // Chat tool gates (issue #1579): same registry-backed shape as desktop.
    [CH.getChatToolOverrides]: async (): Promise<ChatToolRows> => {
      const result = await getScopedCapabilities(null, input.getOmpPath());
      return {
        result: applyChatToolOverrides(result, input.registry.getSetting("chatToolOverrides")),
        overrides: { ...input.registry.getSetting("chatToolOverrides") },
      };
    },
    [CH.setChatToolOverride]: async (req: ChatToolOverrideRequest): Promise<ChatToolRows> => {
      const next = withChatToolOverride(
        input.registry.getSetting("chatToolOverrides"),
        req.tool,
        req.enabled,
      );
      input.registry.setSetting("chatToolOverrides", next);
      await broadcast();
      const result = await getScopedCapabilities(null, input.getOmpPath());
      return { result: applyChatToolOverrides(result, next), overrides: next };
    },
    [CH.clearChatToolOverride]: async (req: ChatToolClearRequest): Promise<ChatToolRows> => {
      const next = withoutChatToolOverride(
        input.registry.getSetting("chatToolOverrides"),
        req.tool,
      );
      input.registry.setSetting("chatToolOverrides", next);
      await broadcast();
      const result = await getScopedCapabilities(null, input.getOmpPath());
      return { result: applyChatToolOverrides(result, next), overrides: next };
    },
    [CH.getWatchdogRoster]: async (scopeCwd: string | null) => {
      if (scopeCwd !== null) registeredSessionCwd(scopeCwd);
      const ompPath = input.getOmpPath();
      return getWatchdogRoster(
        scopeCwd,
        baseEnv,
        os.homedir(),
        ompPath === null ? null : await readInstalledOmpVersion(ompPath),
      );
    },
    [CH.setWatchdogRoster]: async (req: WatchdogWriteRequest) => {
      if (req.scopeCwd !== null) registeredSessionCwd(req.scopeCwd);
      const ompPath = input.getOmpPath();
      return setWatchdogRoster(
        req,
        baseEnv,
        os.homedir(),
        ompPath === null ? null : await readInstalledOmpVersion(ompPath),
      );
    },
    [CH.getCouncilRoster]: (scopeCwd: string | null) => councilRosterView(scopeCwd),
    [CH.setCouncilRoster]: async (req: CouncilWriteRequest) => {
      if (req.scope === "user") input.registry.setSetting("councilRoster", req.document);
      else {
        if (req.scopeCwd === null) throw new Error("project scope needs a project directory");
        if (!input.registry.projects.some((project) => project.path === req.scopeCwd)) {
          throw new Error(`unknown project: ${req.scopeCwd}`);
        }
        input.registry.setProjectCouncilRoster(req.scopeCwd, req.document);
      }
      await broadcast();
      return councilRosterView(req.scopeCwd);
    },
    [CH.toggleFavorite]: async (key: string) => {
      input.registry.toggleFavorite(key);
      await broadcast();
    },
    [CH.spawnSession]: (req: SpawnRequest) => manager.spawn(req),
    [CH.restartSession]: (tabId: string, carryoverContext?: string) =>
      manager.restart(tabId, carryoverContext === "" ? undefined : carryoverContext),
    [CH.settleSession]: (tabId: string) =>
      routineLifecycle?.isActiveRun(tabId)
        ? routineLifecycle.stopRun(tabId)
        : manager.settleSession(tabId),
    [CH.unsettleSession]: (tabId: string) => {
      input.registry.updateSession(tabId, { settledAtMs: null });
      void broadcast();
    },
    [CH.hibernatePlanSource]: (sourceTabId: string, implementationTabId: string) =>
      manager.hibernatePlanSource(sourceTabId, implementationTabId),
    [CH.switchMode]: (tabId: string, mode: SessionMode) => manager.switchMode(tabId, mode),
    [CH.forkSession]: (tabId: string) => manager.forkSession(tabId),
    [CH.deleteSessionPreview]: (tabId: string) => manager.deleteSessionPreview(tabId),
    [CH.deleteSession]: (tabId: string, cascade: boolean) => manager.deleteSession(tabId, cascade),
    [CH.setSessionModel]: (tabId: string, model: string | null, thinkingLevel: string | null) => {
      // The #932 hold guard backend.ts carries: an echo of omp's fallback must
      // never replace the pin the next spawn retries.
      if (manager.modelHold(tabId) !== null) return;
      if (input.registry.setSessionModel(tabId, model, thinkingLevel)) {
        manager.syncModelOverlay(tabId);
      }
      void broadcast();
    },
    [CH.setSessionAutoTitled]: (tabId: string, autoTitled: boolean) => {
      input.registry.updateSession(tabId, { autoTitled });
      void broadcast();
    },
    // First-title ownership (issue #1090): the same atomic claim desktop
    // main answers — joined renderers of a host-lite-owned session race here.
    [CH.claimFirstTitle]: (tabId: string) => manager.claimFirstTitle(tabId),
    [CH.setSessionSnoozed]: async (tabId: string, snoozed: boolean, untilMs?: number | null) => {
      input.registry.updateSession(tabId, {
        snoozed,
        snoozedUntilMs: snoozed ? (untilMs ?? null) : null,
        reminderAtMs: null,
        ...(snoozed ? { settledAtMs: null } : {}),
      });
      snoozeClock.sync();
      const stillSnoozed = input.registry.sessions.find((s) => s.tabId === tabId)?.snoozed === true;
      if (snoozed && stillSnoozed) {
        manager.requestSnoozePark(tabId);
      } else {
        await manager.cancelSnoozePark(tabId);
      }
      void broadcast();
    },
    [CH.setSessionPinned]: async (tabId: string, pinned: boolean) => {
      const record = input.registry.sessions.find((s) => s.tabId === tabId);
      if (record === undefined) return;
      const clearSnooze = pinned && record.snoozed;
      input.registry.updateSession(tabId, {
        pinnedAtMs: pinned ? (record.pinnedAtMs ?? Date.now()) : null,
        ...(clearSnooze ? { snoozed: false, snoozedUntilMs: null } : {}),
      });
      if (clearSnooze) {
        snoozeClock.sync();
        await manager.cancelSnoozePark(tabId);
      }
      void broadcast();
    },
    [CH.setSessionAutoSettleOnMerge]: (tabId: string, on: boolean | null) => {
      input.registry.updateSession(tabId, { autoSettleOnMerge: on });
      void broadcast();
    },
    [CH.holdPrompt]: (tabId: string, req: HeldPromptRequest) => manager.heldPrompts.hold(tabId, req),
    [CH.cancelHeldPrompt]: (tabId: string) => manager.heldPrompts.cancel(tabId),
    [CH.sendHeldPromptNow]: (tabId: string) => manager.heldPrompts.sendNow(tabId),
    [CH.setScheduledPrompt]: (tabId: string, req: ScheduledPromptRequest) => manager.scheduledPrompts.set(tabId, req),
    [CH.clearScheduledPrompt]: (tabId: string) => manager.scheduledPrompts.clear(tabId),
    [CH.runScheduledPromptNow]: (tabId: string) => manager.scheduledPrompts.runNow(tabId),
    [CH.setSessionSubagentModels]: (tabId: string, map: SubagentModelMap | null) =>
      manager.setSessionSubagentModels(tabId, map),
    [CH.setSessionAdvisor]: (tabId: string, advisor: boolean, advisorModel: string | null) =>
      manager.setSessionAdvisor(tabId, advisor, advisorModel),
    [CH.setSessionApprovalMode]: (tabId: string, mode: ApprovalMode | null) =>
      manager.setSessionApprovalMode(tabId, mode),
    [CH.setSessionServiceTier]: (tabId: string, tier: ServiceTier | null) =>
      manager.setSessionServiceTier(tabId, tier),
    [CH.getSessionCapabilities]: (tabId: string) => manager.getSessionCapabilities(tabId),
    [CH.setSessionToolEnabled]: (
      tabId: string,
      processKey: string,
      sessionId: string | null,
      name: string,
      enabled: boolean,
    ) => manager.setSessionToolEnabled(tabId, processKey, sessionId, name, enabled),
    [CH.setSessionCapabilityOverrides]: (tabId: string, overrides: SessionCapabilityOverrides | null) =>
      manager.setSessionCapabilityOverrides(tabId, overrides),
    [CH.answerPlanReview]: (
      tabId: string,
      frameId: string,
      verdict: PlanReviewVerdict,
      sourceHash: string | null,
    ) => manager.answerPlanReview(tabId, frameId, verdict, sourceHash),
    [CH.dismissProposedPlan]: (tabId: string, planFilePath: string) =>
      manager.dismissProposedPlan(tabId, planFilePath),
    [CH.convertToWorktree]: (
      tabId: string,
      branch: string,
      baseRef: string | null,
      baseBranch: string | null,
      mode?: "mint" | "checkout",
    ) => manager.convertToWorktree(tabId, branch, baseRef, baseBranch, mode),
    [CH.reserveCheckout]: (tabId: string) => manager.reserveCheckout(tabId),
    [CH.releaseWorktree]: (tabId: string, opts: WorktreeReleaseOptions) => manager.releaseWorktree(tabId, opts),
    [CH.syncWorktree]: (tabId: string, source: string) => manager.syncWorktree(tabId, source),
    [CH.listDiscardedChanges]: (tabId: string) => manager.listDiscardedChanges(tabId),
    [CH.applyDiscardedChange]: (tabId: string, commit: string) => manager.applyDiscardedChange(tabId, commit),
    [CH.renameWorktreeBranch]: (tabId: string, newName: string) => manager.renameWorktreeBranch(tabId, newName),
    [CH.attachImage]: (tabId: string, image: ImageAttachment) => manager.attachImage(tabId, image),
    [CH.attachDocument]: (tabId: string, documents: DocumentAttachment[]) => manager.attachDocument(tabId, documents),
    [CH.readDocument]: (tabId: string, file: string) => manager.readDocument(tabId, file),
    [CH.readSpill]: (tabId: string, spillId: number) => manager.readSpill(tabId, spillId),
    [CH.readLocalFile]: (tabId: string, value: string) => manager.readLocalFile(tabId, value),
    [CH.checkLocalFiles]: (tabId: string, values: string[]) => manager.checkLocalFiles(tabId, values),
    [CH.readEvalMedia]: (tabId: string, toolCallId: string, reportedPath: string) =>
      manager.readEvalMedia(tabId, toolCallId, reportedPath, editorForbiddenRoots()),
    [CH.readOriginalImage]: (tabId: string, toolCallId: string, original: string) =>
      manager.readOriginalImage(tabId, toolCallId, original),
    [CH.readMediaCatalog]: (tabId: string) => manager.readMediaCatalog(tabId),
    [CH.ptyPasteImage]: (tabId: string, image: ImageAttachment) => manager.ptyPasteImage(tabId, image),
    [CH.ptyPasteDocument]: (tabId: string, document: DocumentAttachment) =>
      manager.ptyPasteDocument(tabId, document),
    [CH.shellSpawn]: (tabId: string, cwd: string, cols: number, rows: number, program?: ConsoleProgram) =>
      manager.launchShell(tabId, cwd, cols, rows, program),
    [CH.collabList]: () => manager.collabSnapshots(),
    [CH.collabShare]: (tabId: string, access: CollabAccess) => manager.collabShare(tabId, access),
    [CH.collabStop]: (tabId: string) => manager.collabStop(tabId),
    [CH.collabLink]: (tabId: string, view: boolean) => manager.collabLink(tabId, view),
    // LiteBackend authenticates operator requests outside this bundle. Neither
    // the actor nor the enablement switch is supplied by a remote client.
    [CH.getAgents]: (query: AgentQuery) => agents.query(agentOperator, query),
    [CH.commandAgent]: (command: Command) => agents.submit(agentOperator, command),
    // Routines (ADR-0100, #1368, #1449): all 9 proxied routine channels ride here;
    // settings:setRoutinesEnabled and settings:setRoutineSpendDefaults stay OFF
    // the LAN WebSocket table and mutate only via LocalControlServer.
    [CH.getRoutinesState]: () => routines.state(),
    [CH.createRoutine]: (routineInput: RoutineInput) => routines.create(routineInput),
    [CH.updateRoutine]: (id: string, patch: RoutinePatch) => routines.update(id, patch),
    [CH.removeRoutine]: (id: string) => routines.remove(id),
    [CH.runRoutineNow]: (id: string) => routines.runNow(id),
    [CH.stopRoutineRun]: (tabId: string) => routines.stopRun(tabId),
    [CH.testRoutineScript]: (req: RoutineTestScriptRequest) => routines.testScript(req),
    [CH.dryRunRoutine]: (req: RoutineDryRunRequest) => routines.dryRun(req),
    [CH.listRoutineToolCatalog]: (projectCwd: string) => routines.toolCatalog(projectCwd),
    [CH.readChatModels]: () => readChatModels(),
    [CH.readModelCatalog]: () => readChatModels(),
    [CH.getAdvisorDefaults]: (projectCwd: string): AdvisorDefaults => advisorDefaults(projectCwd),
    [CH.sessionReference]: async (tabId: string) => {
      const record = input.registry.sessions.find((s) => s.tabId === tabId);
      if (!record || record.sessionId === null) return null;
      const filePath = await manager.transcriptPath(tabId);
      if (filePath === null) return null;
      return {
        sessionId: record.sessionId,
        title: record.cachedTitle?.trim() || "New session",
        machine: machineLabel(),
        path: filePath,
      };
    },
    [CH.refreshPullRequests]: () => pullRequests.poll(),
    [CH.listProjectFiles]: (projectCwd: string) => {
      registeredSessionCwd(projectCwd);
      return listProjectFiles(projectCwd);
    },
    [CH.readProjectFile]: (projectCwd: string, filePath: string) => {
      registeredSessionCwd(projectCwd);
      return readProjectFile(projectCwd, filePath, { allowOutside: false });
    },
    [CH.readProjectFileBytes]: (projectCwd: string, filePath: string) => {
      registeredSessionCwd(projectCwd);
      return readProjectFileBytes(projectCwd, filePath, {
        allowOutside: false,
        forbiddenRoots: editorForbiddenRoots(),
      });
    },
    [CH.writeProjectFile]: (
      projectCwd: string,
      filePath: string,
      content: string,
      expectedMtimeMs?: number | null,
    ) => {
      registeredSessionCwd(projectCwd);
      return writeProjectFile(projectCwd, filePath, content, expectedMtimeMs, {
        allowOutside: false,
        forbiddenWriteRoots: editorForbiddenRoots(),
      });
    },
    [CH.checkProjectFiles]: (projectCwd: string, filePaths: string[]) => {
      registeredSessionCwd(projectCwd);
      return checkProjectFiles(projectCwd, filePaths, { allowOutside: false });
    },
    [CH.resolveFileMentions]: (projectCwd: string, message: string) => {
      registeredSessionCwd(projectCwd);
      return resolveFileMentions(projectCwd, message);
    },
    [CH.answerProjectRequest]: (
      tabId: string,
      promptId: string,
      decision: "allow" | "deny",
      parent: string | null,
    ) => manager.answerProjectRequest(tabId, promptId, decision, parent),
    [CH.getSessionCouncilStatus]: (tabId: string) => manager.getSessionCouncilStatus(tabId),
    [CH.fleetSessionSummary]: (tabId: string): Promise<string> => {
      const record = input.registry.sessions.find((s) => s.tabId === tabId);
      if (record === undefined) return Promise.reject(new Error("session not found"));
      return renderSessionSummary(record, input.registry.projects, (dir, sid) =>
        resolveSessionLocation(sessionsRoot, archiveRoot, dir, sid),
      );
    },
    [CH.startSwarm]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.getSwarm]: () => null,
    [CH.listSwarmPosts]: () => ({ posts: [], hasMore: false, headSeq: 0 }),
    [CH.setSwarmMemberModel]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.removeSwarmMember]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.messageSwarmMember]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.steerSwarm]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.listSwarmActivity]: () => [],
    [CH.stopSwarm]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.pauseSwarm]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.abortSwarmMember]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.unpauseSwarmMember]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.resumeSwarm]: () => {
      throw new Error("/swarm orchestration is only supported on the desktop host (ADR-0103).");
    },
    [CH.resolveReviewSources]: (tabId: string, ranges: ReviewRange[]) =>
      resolveReviewSources(tabId, ranges, manager, input.registry.sessions.find((s) => s.tabId === tabId)),
    [CH.getBranchDiff]: (projectCwd: string, base?: string | null) => {
      registeredProjectOrWorktreePath(projectCwd);
      return readBranchDiff(projectCwd, base ?? null);
    },
    [CH.getBranchDiffStat]: (projectCwd: string, base?: string | null) => {
      registeredProjectOrWorktreePath(projectCwd);
      return readBranchDiffStat(projectCwd, base ?? null);
    },
    [CH.hostStats]: async (cwd: string | null) => {
      const target = cwd === null ? os.homedir() : registeredProjectOrWorktreePath(cwd);
      const [resources, disk] = await Promise.all([hostResources(), sampleDisk(target)]);
      return { ...resources, disk };
    },
    [CH.getBranchFileLines]: (
      projectCwd: string,
      filePath: string,
      startLine: number,
      endLine: number,
    ) => {
      registeredProjectOrWorktreePath(projectCwd);
      return readBranchFileLines(projectCwd, filePath, startLine, endLine);
    },
    [CH.listBranches]: (projectCwd: string, opts?: BranchListOptions) => {
      registeredProjectOrWorktreePath(projectCwd);
      return listBranches(projectCwd, opts);
    },
    [CH.checkoutBranch]: async (projectCwd: string, name: string, opts?: { create?: boolean }) => {
      registeredProjectOrWorktreePath(projectCwd);
      await checkoutBranch(projectCwd, name, opts);
      emit(CH.onBranchChanged, projectCwd, null);
    },
    [CH.pullBranch]: async (projectCwd: string) => {
      registeredProjectOrWorktreePath(projectCwd);
      await pullBranch(projectCwd);
      emit(CH.onBranchChanged, projectCwd, null);
    },
    [CH.pushBranch]: async (projectCwd: string, branch: string, remote?: string | null) => {
      registeredProjectOrWorktreePath(projectCwd);
      const result = await pushBranch(projectCwd, branch, remote);
      if (result.kind === "pushed" || result.kind === "published") emit(CH.onBranchChanged, projectCwd, null);
      return result;
    },
    [CH.pullRequestUrl]: (projectCwd: string, base: string, head: string) => {
      registeredProjectOrWorktreePath(projectCwd);
      return pullRequestUrl(projectCwd, base, head);
    },
    [CH.createBranch]: async (projectCwd: string, name: string, startPoint: string) => {
      registeredProjectOrWorktreePath(projectCwd);
      await createBranch(projectCwd, name, startPoint);
      emit(CH.onBranchChanged, projectCwd, null);
    },
    [CH.resolveMergeDestination]: (projectCwd: string, base: string | null) => {
      registeredProjectPath(projectCwd);
      return resolveMergeDestination(projectCwd, base);
    },
    [CH.getMergeBackStatus]: (
      projectCwd: string,
      branch: string,
      destination: string,
      worktreePath: string | null,
    ) => {
      registeredProjectPath(projectCwd);
      return readMergeBackStatus(
        projectCwd,
        branch,
        destination,
        worktreePath !== null && !isWithin(worktreesRoot, worktreePath) ? null : worktreePath,
      );
    },
    [CH.mergeWorktreeBranch]: async (projectCwd: string, branch: string, destination: string) => {
      registeredProjectPath(projectCwd);
      const result = await mergeWorktreeBranch(projectCwd, branch, destination, {
        scratchRoot: path.join(worktreesRoot, ".merge"),
      });
      if (result.kind === "merged") emit(CH.onBranchChanged, projectCwd, null);
      return result;
    },
    [CH.suggestBranchName]: (projectCwd: string, planContext: string) => {
      registeredProjectOrWorktreePath(projectCwd);
      return suggestBranchName(projectCwd, planContext);
    },
    [CH.readPlanFile]: async (tabId: string, absPath: string): Promise<string | null> => {
      const snapshot = manager.planSnapshotFor(tabId, absPath);
      if (snapshot !== null) return snapshot.text;
      const record = input.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) return null;
      const root = path.resolve(sessionsRoot, record.lineageDir);
      const read = await readConfinedPlanFile(root, absPath);
      if (!read.ok) {
        if (read.reason === "outside") {
          console.warn("[plan] refusing to read outside the lineage dir:", absPath);
        }
        return null;
      }
      return read.text;
    },
    [CH.deleteSideQuestion]: async (tabId: string, topicId: string): Promise<boolean> => {
      const record = input.registry.sessions.find((s) => s.tabId === tabId);
      if (record === undefined) return false;
      return deleteSideQuestionFiles(path.resolve(sessionsRoot, record.lineageDir), topicId);
    },
    [CH.swarmWorkerPark]: (tabId: string) => manager.parkSwarmWorker(tabId),
    [CH.swarmWorkerResume]: (tabId: string, initialCommands: RpcFrame[]) =>
      manager.resumeSwarmWorker(tabId, initialCommands),
    [CH.swarmWorkerSend]: (tabId: string, cmd: RpcFrame) =>
      manager.sendSwarmWorkerRpc(tabId, cmd),
    [CH.swarmWorkerToolReply]: (reply: SwarmWorkerToolReplyPayload) => {
      swarmWorkerRelay.deliverReply(reply);
    },
  } satisfies Partial<SessionBundleRequestHandlers>;
  const notify = {
    [CH.ptyWrite]: (tabId: string, data: string) => manager.ptyWrite(tabId, data),
    [CH.ptyResize]: (tabId: string, cols: number, rows: number) => manager.ptyResize(tabId, cols, rows),
    [CH.shellKill]: (tabId: string) => manager.killShell(tabId),
    [CH.shellWrite]: (tabId: string, data: string) => manager.shellWrite(tabId, data),
    [CH.shellResize]: (tabId: string, cols: number, rows: number) => manager.shellResize(tabId, cols, rows),
    // The rpc command rail: prompt / steer / abort(interrupt) / follow_up and
    // every other omp control frame ride this single channel, exactly as the
    // desktop maps them. Use clientRpcSend so untrusted client commands cannot
    // forge internal wake commands and admitted human prompts notify agents.
    [CH.rpcSend]: (tabId: string, cmd: RpcFrame) => manager.clientRpcSend(tabId, cmd),
    [CH.tabViewed]: (clientId: string, tabId: string | null) => manager.setViewedTab(clientId, tabId),
  } satisfies Partial<SessionBundleNotifyHandlers>;

  // Install handlers first. The service reconciles and probes before admitting
  // requests; an unavailable runtime must not delay unrelated Lite services.
  void agents.boot().catch((error) => console.warn("[host-lite] agent owner boot failed:", error));
  let disposal: Promise<void> | undefined;
  const dispose = async (): Promise<void> => {
    try {
      await disposeAgents();
    } finally {
      snoozeClock.dispose();
      await pullRequests.dispose();
      await headWatchers.disposeAll();
      await Promise.allSettled([...projectProbes]);
      await routines.disposeAsync();
      settledRetention.dispose();
      tempSweep.dispose();
      manager.killAll();
      clearImageScratch();
      clearDocumentScratch();
      swarmWorkerRelay.dispose();
      sinks.clear();
    }
  };

  return {
    // The seam's flat request-channel map; lite-backend layers the core-owned
    // channels (state:get, instance:identity, remote:*) over this.
    handlers: request,
    notify,
    sessions: manager,
    agents,
    agentsControl,
    agentPeer: agents.handlePeer,
    agentIntake: () => agents.intake(),
    disposeAgents,
    routines,
    routinesControl,
    addProject,
    state: buildState,
    on: (cb) => {
      sinks.add(cb);
      return () => {
        sinks.delete(cb);
      };
    },
    dispose: () => (disposal ??= dispose()),
  };
}

// Locally named views of the core handler maps so `satisfies Partial<…>`
// checks every copied signature against the shipped channel descriptors.
type SessionBundleRequestHandlers = ChannelTable["request"];
type SessionBundleNotifyHandlers = ChannelTable["notify"];

export { SessionManager, type SessionManagerDependencies } from "../../../desktop/src/main/session-manager";
// Fleet member-leg machinery (#1010 Task B): the electron-free legs modules ride
// the same single bundle boundary as the session cluster — adapters-node.ts and
// production-sessions.ts load them through the built artifact, never by
// importing desktop source at runtime (source paths do not exist in the SEA).
export { launchFleetShell, messageOf, resolveFleetCwd } from "../../../desktop/src/main/fleet-shell";
export { FleetDetachedExecs } from "../../../desktop/src/main/fleet-detached-exec";
export { FleetTerminals } from "../../../desktop/src/main/fleet-terminals";
export { appendMainLog } from "../../../desktop/src/main/main-log";
// Re-exported so a bundled lite host shares ONE core copy (class identity for
// Registry/ProviderKeys between the index slice and this bundle) and reads
// channel names from the same table it dispatches.
export { CH, Registry, ProviderKeys } from "@omp-ui/core";
export type { LiteSessions } from "../seams";
