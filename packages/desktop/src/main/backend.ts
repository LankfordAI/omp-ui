import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { NativeShareInventory } from "@omp-ui/core/native-share";
import { registerOwnedIpcHandler } from "./ipc-handler-registry";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { app, dialog, ipcMain, MessageChannelMain, nativeImage, nativeTheme, screen, shell, type BrowserWindow, type MessagePortMain } from "electron";
import {
  CH,
  isCanonicalFleetWorkspaceDir,
  isInFleetWorkspacesRoot,
  sweepOrphanFleetWorkspaces,
  mintBranchName,
  worktreeBranchPrefix,
  PROVIDER_KEY_SPECS,
  type FleetEphemeralWorkspace,
  type FleetInteractiveSpawnRequest,
  browseDirectories,
  effectiveThemeId,
  checkoutBranch,
  discoverAgentNames,
  execOmpConfigRunner,
  createBranch,
  isValidMcpServerName,
  type ProjectMcpPreference,
  dispatchNotify,
  dispatchRequest,
  formatModelRole,
  generateBranchNameWithOmp,
  getArchiveRoot,
  getScopedCapabilities,
  getWatchdogRoster,
  resolveCouncilRoster,
  setWatchdogRoster,
  getOmpAgentDir,
  getOmpDataRoot,
  getMarketplacesRegistryPath,
  getSessionsRoot,
  forkParentLineage,
  hydrateSessionFile,
  readOmpAdvisorDefaults,
  readOmpModelRole,
  readOmpSettings,
  checkPythonSetup,
  readOmpCompactionMethods,
  readWebSearchProviders,
  readJudgeModels,
  readTtsModels,
  readModelCatalog,
  RESPONSES_COMPAT_MIN_OMP,
  readModelCompatFile,
  writeModelCompatFile,
  suggestCouncilMembers,
  readBranchDiff,
  readBranchDiffStat,
  readBranchFileLines,
  readInstalledOmpVersion,
  readInstalledOmpVersionCached,
  ompPinActive,
  compareVersions,
  MIN_SUPPORTED_OMP,
  listBranches,
  mergeWorktreeBranch,
  readMemoryOverview,
  readStatsOverview,
  readTelemetryModelUsage,
  type TelemetryModelUsageRow,
  emptyStatsOverview,
  resolveStatsSource,
  StatsCollector,
  historyDbCandidates,
  readSessionTitles,
  type SessionLocation,
  type SessionTitlesRead,
  SessionSpendDiskCache,
  SettledRetention,
  TempSweep,
  type SpendTotals,
  readModelsFileModelProviders,
  resolveModelHold,
  readWorktreeDirty,
  type SwarmResumeOptions,
  type SwarmStartOptions,
  type StartLinkedPlanBuildRequest,
  readModelSelectorError,
  readMergeBackStatus,
  resolveMergeDestination,
  pullBranch,
  pushBranch,
  pullRequestUrl,
  reclaimCheckouts,
  detectPackageFormat,
  isWithin,
  sweepOrphanWorktrees,
  reconcileGhostWorktrees,
  currentWorktreeBranch,
  sweepOrphanChatDirs,
  isInChatsRoot,
  listProjectFiles,
  readProjectFile,
  readProjectFileBytes,
  writeProjectFile,
  checkProjectFiles,
  resolveFileMentions,
  resolveMcpServers,
  resolveProjectPath,
  setMcpServerEnabled,
  setScopedCapability,
  ProviderOAuth,
  ProviderKeys,
  providerKeyEnv,
  redactFleetGrants,
  fleetRungAtLeast,
  FLEET_PAIR_QUERY_PARAM,
  FleetPairingInviteManager,
  FleetPeerStore,
  normalizeInstanceUrl,
  type FleetPairingInviteView,
  type FleetPendingReturnInvite,
  type FleetReturnInviteOffer,
  withoutProviderKeys,
  Registry,
  RemoteInstanceStore,
  WebhookDeliveryLog,
  WebhookStore,
  RoutineRunHistory,
  RoutineStore,
  routineInputFromAgentCreate,
  type RoutineDryRunRequest,
  type RoutineTestScriptRequest,
  type RoutineInput,
  type RoutinePatch,
  type CapabilitySnapshot,
  McpCallLog,
  McpClientStore,
  type McpClientInput,
  type McpClientPatch,
  type WebhookInput,
  type WebhookPatch,
  resolveOmpBinary,
  anonymizeSession,
  authExport,
  authImport,
  markSessionMoved,
  packSessionFile,
  shredFile,
  unarchiveSession,
  resolveSessionLocation,
  isSafeAgentName,
  isSafeSelector,
  parseUnpackedAgentNames,
  readProjectConfigMap,
  readProjectConfigValue,
  setProjectConfigMapEntry,
  setProjectConfigValue,
  seedMemoryDefaults,
  writeOmpSetting,
  resetOmpSetting,
  collectDiagnosticsBundle,
  previewDiagnosticsBundle,
  detectVaults,
  findObsidianList,
  knowledgeVaultDiagnostics,
  FLEET_LABEL_MAX,
  FLEET_MEMBER_TERMINAL_DATA,
  FLEET_MEMBER_TERMINAL_EXIT,
  PLACEMENT_WEIGHT,
  choosePlacement,
  fleetMachineName,
  unmetFleetRequirements,
  SWARM_WORKER_TOOL_CALL_EVENT,
  type FleetHostProject,
  type FleetMachine,
  LOCAL_MACHINE_KEY,
  git,
  probeGitWorkTree,
  renderSessionSummary,
  resolveRepositoryKey,
  previewProjectCopy,
  readProjectCopyFiles,
  deleteSideQuestionFiles,
  detectProjectIcon,
  projectIconDataUrl,
  createCachedCapabilitiesProbe,
  createCachedHostResources,
  sampleDisk,
  detectHostOs,
  detectPackageManagers,
  type FleetDispatchRequest,
  type FleetExecRequest,
  type FleetDetachedExecRequest,
  type FleetExecPollRequest,
  type FleetProviderKeysRequest,
  type FleetGrantRaiseRequest,
  type FleetProjectFilesRequest,
  type FleetProjectManageRequest,
  type FleetRequester,
  type FleetTerminalEndRequest,
  type FleetTerminalOpenRequest,
  type FleetTerminalRenewRequest,
  type FleetSendRequest,
  type FleetFinishRequest,
  type FleetSessionRequest,
  type FleetHostReport,
  type FleetUpdateRequest,
  type FleetUpdateMemberRequest,
  type FleetUpdatePollRequest,
  type FleetGitHasCommitRequest,
  type FleetGitBundlePushStartRequest,
  type FleetGitBundlePushChunkRequest,
  type FleetGitBundlePushFinishRequest,
  type FleetGitBundlePullStartRequest,
  type FleetGitBundlePullChunkRequest,
  type FleetGitBundlePullAbortRequest,
  type FleetPullBranchOptions,
  type FleetHostOs,
  type FleetPackageManager,
  type BrowserPaneInputEvent,
  type BrowserPaneNavigate,
  type DevicePaneAction,
  type DevicePaneInputEvent,
  TITLE_MODEL_ROLES,
  type AdvisorDefaults,
  type BackendState,
  type ChannelTable,
  type BranchListOptions,
  type CollabAccess,
  type ConsoleProgram,
  type DocumentAttachment,
  type ImageAttachment,
  type KnowledgeHome,
  type ProjectIcon,
  type ProjectIconRequest,
  type McpSetEnabledRequest,
  type ScopedCapabilityMutation,
  applyChatToolOverrides,
  withChatToolOverride,
  withoutChatToolOverride,
  type ChatToolClearRequest,
  type ChatToolOverrideRequest,
  type ChatToolRows,
  type CouncilWriteRequest,
  type WatchdogWriteRequest,
  type LiveState,
  type OmpSettingValue,
  type OwnedSessionRecord,
  type ProviderKeysSnapshot,
  type DiagnosticsExportRequest,
  type DiagnosticsExportResult,
  type AnonymizeSessionResult,
  type AuthCarryResult,
  type PackStartResult,
  type DiagnosticsOptions,
  type RemoteInstanceInput,
  type RemoteInstancePatch,
  type RpcFrame,
  type StatsOverview,
  type StatsQuery,
  type StatsSyncMode,
  type StatsSourceInfo,
  isApprovalMode,
  type ApprovalMode,
  type ServiceTier,
  type SessionCapabilityOverrides,
  type SessionMode,
  type SpawnGateState,
  type SpawnRequest,
  type WorktreeReleaseOptions,
  type WorkspacePolicy,
  type FinishOutcome,
  type ProjectWorktreeSetup,
  type SessionSummary,
  type SessionHandoffInfoRequest,
  type SessionHandoffStopRequest,
  type SessionHandoffGitOpenRequest,
  type SessionHandoffPreflightRequest,
  type SessionHandoffGitCleanupRequest,
  type SessionHandoffFinishRequest,
  type SessionHandoffMarkMovedRequest,
  type SessionHandoffPreviewRequest,
  type ContinueOnHostRequest,
  type PlanReviewVerdict,
  type ProjectGroup,
  type ProjectRecord,
  type ProjectOpenTarget,
  type ProjectScalarResult,
  type ProjectSpendCapsResult,
  type SpendCapKey,
  type ProjectSubagentModelsResult,
  type SubagentModelMap,
  type HeldPromptRequest,
  type ScheduledPromptRequest,
  type RootGuard,
  type VaultDetection,
  authoredThemeId,
  BACKDROP_DEFAULT_BLUR,
  BACKDROP_BYTES_MAX,
  type SaveStoredThemeResult,
  type ThemeApplyResult,
  type ThemeList,
  type ThemeSetArgs,
  type ThemeSetOutcome,
  type ThemeSource,
  type ThemeToolArgs,
  type ThemeWriteSlot,
  type RemoteState,
  type RemoteTlsMode,
  resolveAllSwarmRoleModels,
  resolveSwarmModelChoice,
  type NewRpcSpawnRequest,
  type PlacementCandidate,
  type SwarmWorkerToolReplyPayload,
  type SwarmRoleModels,
} from "@omp-ui/core";
import {
  isAgentAuthoringSessionEligible,
  type AgentProposalDraft,
  type AgentToolCreateArgs,
  type AgentToolListArgs,
  type AgentToolListEntry,
  type AgentToolUpdateArgs,
  type AgentToolUpdateOutcome,
} from "@omp-ui/core/agents/agent-tool-args";
import { hasSecretPayload } from "@omp-ui/core/agents/store-studio";
import type { ThemePreference } from "@omp-ui/core/theme";
import { CURATED_THEME_SOURCES } from "@omp-ui/core/theme-sources";
import { currentRemoteAuth, mintRemoteToken, type FleetPeerAuth } from "@omp-ui/server";
import { splitAnnotationContext } from "@omp-ui/core/annotations";
import type { ReviewEdit, ReviewRange, ReviewResolution } from "@omp-ui/core/native-share-review";
import { DOC_PROSE } from "@omp-ui/core/native-share-docs";
import type {
  DocSyncCursor,
  SharedDocCursor,
  SharedDocEdit,
  SharedDocId,
  SharedDocOp,
  SharedDocSendSelection,
} from "@omp-ui/core/native-share-docs";
import type {
  SharedArtifactId,
  SharedArtifactOwnerEdit,
  SharedArtifactPatchOp,
  SharedArtifactSyncCursor,
} from "@omp-ui/core/native-share-artifacts";
import { resolveReviewSources } from "./native-review-source";
import {
  NativeShareManager,
  classifyNativeShareSessionStatus,
  resolveShareOrigin,
  type NativeShareProjectInfo,
  type NativeShareSessionStatus,
} from "./native-share-manager";
import { SharedSketches } from "./shared-sketches";
import { SoloSketches } from "./solo-sketches";
import { SoloCanvasPainter } from "./solo-canvas-painter";
import { canvasToolOf, SHARED_CANVAS, SOLO_CANVAS, type CanvasScope } from "@omp-ui/core/canvas-tools";
import { CanvasToolExecutor } from "./canvas-tools";
import {
  guestCanAccessTab,
  guestCanParticipateTab,
  GUEST_MAX_MESSAGE_CHARS,
  isReviewSelection,
  isSharedDocSendSelection,
  parsePublicShareOrigin,
  sanitizeGuestRpcCommand,
  splitChatDigestContext,
  splitGuestPromptPrefix,
  validateStrictGuestRelPath,
  type GuestBranchDiff,
  type GuestBranchDiffStat,
  type GuestUploadRequest,
  type NativeShareChatMessage,
  type NativeShareCreateOptions,
  type NativeSharePresenceEntry,
  type NativeShareProjectSummary,
  type NativeShareQueueOwners,
  type GuestSessionLaunchResult,
  type NativeShareGuestAuth,
  type NativeShareRestoredDrafts,
  type NativeShareRestoredEntry,
  type NativeShareRole,
  type NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import { DEFAULT_SHARE_LAUNCH_MAX_CONCURRENT } from "@omp-ui/core/share-people";
import type { SpawnAnswer, SpawnWorktree } from "@omp-ui/core/types";
import { readGuestUploadImage } from "@omp-ui/core";
import { normalizeProjectIconRaster } from "./project-icon-raster";
import { HeadWatcherHub } from "./git-head-watchers";
import { OmpUpdater } from "./omp-update";
import { AppUpdater, isAutoUpdateFormat } from "./app-update";
import { RemoteServerManager } from "./remote-server";
import {
  INITIAL_MANAGED_SHARE_STATE,
  type ManagedShareCloudflaredDisconnectInput,
  type ManagedShareCloudflaredLoginInput,
  type ManagedShareCloudflaredNamedConfigureInput,
  type ManagedShareRelayConfigureInput,
  type ManagedShareStartInput,
} from "@omp-ui/core/managed-share";
import { ManagedShareController } from "./managed-share/controller";
import { detectTailscaleServeInfo, discoverFleetPeers } from "./fleet-discovery";
import { RemoteInstanceManager } from "./remote-instance-manager";
import { routeByTab } from "./remote-route";
import { SessionManager } from "./session-manager";
import { FleetHostManager } from "./fleet-host-manager";
import { SessionScheduler } from "./session-scheduler";
import { FleetServer } from "./fleet-server";
import { LocalProjectRequests } from "./local-project-request";
import { SecretRequestService } from "./secret-requests";
import { FleetTerminalClient } from "./fleet-terminal-client";
import { FleetWakeCoordinator } from "./fleet-wake";
import { probeSshPort } from "./ssh-probe";
import { PlanVerifier } from "./plan-verifier";
import { ClockStamper } from "./clock-stamper";
import { readConfinedPlanFile } from "./plan-file";
import { DesktopNotifier } from "./desktop-notifier";
import { createGnomeSoundGate, type GnomeSoundGate } from "./gnome-sound-gate";
import { appendMainLog } from "./main-log";
import { electronKeyCipher } from "./key-cipher";
import { FirefoxCompanionHost } from "./firefox/host";
import {
  FIREFOX_IPC_CHANGE,
  FIREFOX_IPC_REQUEST,
  type FirefoxCommand,
  type FirefoxReply,
} from "../firefox-protocol";
import { ProjectOpener } from "./project-open";
import { RemoteVsCodeOpener } from "./remote-vscode-open";
import { openExternalSafe } from "./open-external";
import { openExternal, openPath } from "./system-open";
import { NO_GATE, type SpawnGate } from "./spawn-gate";
import { windowStatePath } from "./window-state";
import { NO_BREADCRUMBS, type BreadcrumbSink } from "./breadcrumbs";
import { readExperimentDetail, readProjectExperiments, readRunLog } from "./experiments";
import { registerSettingsHandlers } from "./settings-handlers";
import { CustomizationsService, registerCustomizationsHandlers } from "./customizations";
import { ArtifactService } from "./artifact-service";
import { registerArtifactHandlers } from "./artifact-handlers";
import { sanitizeExportName } from "./artifact-export";
import type { ArtifactSavePartRequest, ArtifactExportHtmlSourceRequest, ArtifactExportOpenUiSourceRequest } from "@omp-ui/core/artifacts";
import { registerSttHandlers } from "./stt-handlers";
import { registerAudioHandlers } from "./audio-handlers";
import { applyAudioDevice, execPactlRunner } from "./audio-devices";
import { registerLiveAudioHandlers } from "./live-audio";
import { registerLiveTranscriptHandlers } from "./live-transcript";
import { registerRemoteHandlers } from "./remote-handlers";
import { McpEndpointService, type FleetSessionRow } from "./mcp-endpoint-service";
import { WebhookService } from "./webhook-service";
import { RoutineCatalogService } from "./routine-catalog";
import { mcpSpawnPreferencesFor } from "./spawn-config";
import { RoutineLifecycleManager } from "./routine-lifecycle";
import { runRoutineScript } from "./routine-scripts";
import { RoutineService } from "./routine-service";
import { AgentService } from "./agents/service";
import { buildSealedProviderResolver } from "./agents/connections";
import { readCurrentSessionBranch } from "./agents/session-context";
import { SwarmManager } from "./swarm-manager";
import { RemoteSwarmWorkerRelay } from "./swarm-worker-relay";
import { PlanReviewManager } from "./plan-review-manager";
import { registerVaultHandlers } from "./vault-handlers";
import { DESKTOP_PANE_PORT, DESKTOP_PANE_PORT_REQUEST, type DesktopFrameDelivery, type DesktopMediaMessage } from "../browser-pane-desktop-protocol";
import { createDesktopPaneStream } from "./browser-pane-desktop-stream";
import { resolveAgentDeviceBin } from "./agent-device-bin";
import { TransferState } from "./transfer-state";
import { SessionHandoff } from "./session-handoff";
import { SnoozeClock } from "./snooze-clock";
import { PullRequestPoller } from "./pull-request-poller";
import { UsageTelemetry } from "./usage-telemetry";
import { ThemeBackdropStore } from "./theme-backdrop-store";
import { pruneThemeBackdrops, saveStoredTheme, type StoredThemeDeps } from "./stored-themes";
import { ThemeRepositoryService } from "./theme-repositories";
import { readThemeUsageSample } from "./theme-usage";

/** A Fleet result's summary read races this window, the same bound as the status tool's summary race. */
const FLEET_CHILD_SUMMARY_TIMEOUT_MS = 5_000;

/** Safety sweep clearing the per-record disk memo so external omp gc relocations self-heal (#1286). */
const STATE_SWEEP_MS = 10 * 60_000;
/** Re-walk disk spend plans after this window so subagent artifacts stay fresh (#1286). */
const SPEND_PLAN_TTL_MS = 30_000;

/** Bucket width for live-session memo keys; must be ≥ WATCHER_BROADCAST_MS
 *  so consecutive throttled watcher rebuilds usually land in one bucket. */
const DISK_MEMO_BUCKET_MS = 5_000;

interface DiskMemoEntry {
  key: string;
  liveAtFill: boolean;
  /** Exact cachedModified string observed at fill; drives the trailing-settle re-hydrate. */
  exactModified: string | null;
  filledAt: number;
  spendPlanAt: number;
  loc: SessionLocation;
  hydratedTitle: string | null;
  hydratedStatus: SessionSummary["status"];
  forkParentDir: string | null;
  diskSpend: SpendTotals | null;
  hasDiskSpend: boolean;
}

/** Owns application state and delegates every live child to SessionManager. */
export class MainBackend {
  /** Single-flight broadcast loop (#1286): builds never overlap; triggers during a build fold into one trailing pass. */
  private broadcastRequests = 0;
  private broadcastInFlight = false;
  private broadcastLoopPromise: Promise<void> | null = null;
  private disposed = false;
  private readonly broadcastWaiters: { order: number; settle: PromiseWithResolvers<void> }[] = [];
  readonly #broadcastWaiters = new Set<() => void>();
  /** Per-record disk-derived memo (#1286): cache hits do zero syscalls. */
  private readonly diskMemo = new Map<string, DiskMemoEntry>();
  private diskMemoSweepTimer: NodeJS.Timeout | null = null;
  /** Stat-keyed cache for readSessionTitles over historyDbCandidates + -wal siblings (#1286). */
  private historyTitlesCache: {
    key: string;
    dbKey: string;
    walPresent: boolean;
    readAtMs: number;
    titles: SessionTitlesRead["titles"];
  } | null = null;
  private historyTitlesTrailingTimer: NodeJS.Timeout | null = null;
  private readonly registry: Registry;
  private ompPath = resolveOmpBinary();
  /** A neutral cwd keeps the app checkout's dotenv out of global Stats. */
  private readonly statsCwd = os.homedir();
  /** One host-owned run, shared by the desktop and every remote client. */
  private readonly statsCollector = new StatsCollector({
    getOmpPath: () => this.ompPath,
    getEnv: () => process.env,
    cwd: this.statsCwd,
  });
  private readonly usageTelemetry: UsageTelemetry;
  readonly sessions: SessionManager;
  readonly artifacts: ArtifactService;
  /** The one plan verification service (§4): owned here, injected downward. */
  private readonly planVerifier: PlanVerifier;
  /** Stamps the browser clock onto agent screenshots (see CONTEXT.md "Browser clock"). */
  private readonly clockStamper: ClockStamper;
  /** Timed snooze deadlines (issue #979): wakes snoozed rows on this host. */
  private readonly snoozeClock: SnoozeClock;
  /** Links forge pull requests to worktree sessions and settles merged ones (issue #985). */
  private readonly pullRequests: PullRequestPoller;
  /** OS notifications for background sessions (issue #271). */
  private readonly notifier: DesktopNotifier;
  /** GNOME DND / per-app sound mute check gating notification cues. */
  private readonly gnomeSoundGate: GnomeSoundGate = createGnomeSoundGate();
  private readonly appUpdater: AppUpdater;
  private readonly ompUpdater: OmpUpdater;
  private readonly remote: RemoteServerManager;
  private readonly managedShare: ManagedShareController;
  /** Experimental single-session browser sharing; in-memory only. */
  private readonly nativeShare: NativeShareManager;
  /** Webhooks (issue #997, ADR-0075): the store, the audit list, and the intake the remote server calls. */
  private readonly webhooks: WebhookService;
  /** MCP endpoint (issue #996, ADR-0080): client token hashes, the call audit list, and the intake the remote server calls. */
  private readonly mcp: McpEndpointService;
  /** Routines (ADR-0100): host-local schedules, per-run timers, and retention. */
  private readonly routines: RoutineService;
  private readonly agents: AgentService;
  private agentDrain: Promise<void> | null = null;
  /** Created before the session manager registers it as a frame observer. */
  private routineLifecycle: RoutineLifecycleManager | null = null;
  /** Experimental /swarm multi-agent orchestration (ADR-0103, #1492). */
  private readonly swarms: SwarmManager;
  /** Relay forwarding remote /swarm worker board tools back to their coordinator (Phase 8). */
  private readonly swarmWorkerRelay: RemoteSwarmWorkerRelay;
  /** Experimental linked plan-to-build review loop orchestrator (issue #1690). */
  private readonly planReviews: PlanReviewManager;
  private readonly sharedSketches: SharedSketches;
  private readonly soloSketches: SoloSketches;
  private readonly soloCanvasPainter: SoloCanvasPainter;
  private readonly canvasTools: Record<CanvasScope, CanvasToolExecutor>;
  #nativeShareTransitionInFlight = false;

  #computeNativeShareInventory(): NativeShareInventory {
    const mgr = this.nativeShare.inspectInventory();
    const sketches = this.sharedSketches.inspectInventory();
    const hash = createHash("sha256");
    hash.update(JSON.stringify({ mgr: mgr.tokens, sketches: sketches.tokens }));
    return {
      canvases: sketches.count,
      documents: mgr.documents,
      publications: mgr.publications,
      usableLinks: mgr.usableLinks,
      temporaryGuests: mgr.temporaryGuests,
      activeMembers: mgr.activeMembers,
      unsaved: mgr.unsaved + sketches.unsaved,
      revision: hash.digest("hex").slice(0, 24),
    };
  }

  #purgeNativeShare(expectedRevision: string): void {
    if (this.#nativeShareTransitionInFlight) {
      throw new Error("Another Multiplayer state change is already in progress.");
    }
    this.#nativeShareTransitionInFlight = true;
    try {
      if (this.registry.getSetting("nativeSharingEnabled")) {
        throw new Error("Pause Native Multiplayer before deleting shared work.");
      }
      const current = this.#computeNativeShareInventory();
      if (current.unsaved > 0) {
        throw new Error("Unsaved shared changes remain. Retry saves before deleting.");
      }
      if (current.revision !== expectedRevision) {
        throw new Error("Shared work changed since the preview was opened. Review the updated counts and confirm again.");
      }
      const errors: unknown[] = [];
      try {
        this.nativeShare.clearAll();
      } catch (err) {
        errors.push(err);
      }
      try {
        this.sharedSketches.clear();
      } catch (err) {
        errors.push(err);
      }
      if (errors.length > 0) {
        const first = errors[0];
        throw new Error(
          `Incomplete deletion: ${first instanceof Error ? first.message : String(first)}`,
        );
      }
      const after = this.#computeNativeShareInventory();
      if (
        after.canvases > 0 ||
        after.documents > 0 ||
        after.publications > 0 ||
        after.usableLinks > 0 ||
        after.temporaryGuests > 0
      ) {
        throw new Error("Incomplete deletion: some shared records still remain on disk.");
      }
    } finally {
      this.#nativeShareTransitionInFlight = false;
    }
  }
  /** Joined remote instances (issue #416): their sockets, credentials, and merged registries. */
  private readonly remoteInstances: RemoteInstanceManager;
  /** Fleet host inventory and remote host management (issue #1629, ADR-0107). */
  private readonly fleetHosts: FleetHostManager;
  /** Session scheduling and child-session lifecycle (issues #899, #1629; ADR-0061, ADR-0107). */
  private readonly sessionScheduler: SessionScheduler;
  /** Fleet exec ladder, node side (issue #901, ADR-0062): this machine's ceiling. */
  private readonly fleetServer: FleetServer;
  /** Persisted per-peer Fleet identities (token hashes + rungs). */
  private readonly fleetPeers: FleetPeerStore;
  /** In-memory single-use pairing invite codes. */
  private readonly fleetInvites = new FleetPairingInviteManager();
  /** Pending mutual-join return invites offered by peers during pairing redemption. */
  private readonly pendingReturnInvites = new Map<string, FleetPendingReturnInvite>();
  /** Card-gated project requests on this computer (#1228, ADR-0099). */
  private readonly localProjectRequests: LocalProjectRequests;
  /** TabId → latest git clone progress line, ephemeral while a local card clone runs (#1395). */
  readonly #cloneProgress = new Map<string, string>();
  readonly #cloneProgressSentAt = new Map<string, number>();
  /** Card-gated ephemeral session secrets (ADR-0105). */
  private readonly secretRequests: SecretRequestService;
  /** Fleet terminals this app opened on members (issue #991, ADR-0084). */
  private readonly fleetTerminals: FleetTerminalClient;
  /** Fleet result wake-up (issue #957, ADR-0069): the dispatching session's watch → stage → deliver ledger. */
  private readonly fleetWake: FleetWakeCoordinator;
  /** One load sample per 5 s, shared by fleet:hostReport and host:stats. */
  private readonly hostResources = createCachedHostResources();
  /** The member's OS, probed once per process; package managers cached 60 s (issue #905). */
  private fleetOs: Promise<FleetHostOs> | null = null;
  private fleetPackageManagers: { at: number; value: Promise<FleetPackageManager[]> } | null = null;
  /** Host capabilities probe (GPUs, toolchains, platform/arch), warmed in background and refreshed every 10 min. */
  private readonly capabilitiesProbe = createCachedCapabilitiesProbe();
  /** The managed omp binary's version (fleet remote version update): one
   *  child spawn per 60 s, not one per report. */
  private fleetOmpVersion: { at: number; value: Promise<string | null> } | null = null;
  private readonly fleetRepositoryKeys = new Map<string, { at: number; value: Promise<string | null> }>();
  private readonly fleetHeadCommits = new Map<string, { at: number; value: Promise<{ isGitRepo?: boolean; headCommit: string | null }> }>();
  /**
   * Project git probes still in flight (repository key, HEAD commit) and the
   * fire-and-forget tails that write their result to the registry. Each `git`
   * child holds its project folder as cwd until it exits, so killAll's promise
   * waits for them as it does for the gitdir probes (#503, #909).
   */
  private readonly projectProbes = new Set<Promise<unknown>>();
  /** `os.hostname()` cut to FLEET_LABEL_MAX code points: the requester and host-report label. */
  private readonly fleetLabel = [...os.hostname()].slice(0, FLEET_LABEL_MAX).join("") || "omp-ui";
  /** The member's login user for the fleet ssh line (issue #904); os.userInfo throws when the uid has no passwd entry. */
  private readonly fleetUser: string | null = (() => {
    try {
      return os.userInfo().username || null;
    } catch {
      return null;
    }
  })();
  /** Per-project gitdir watchers (#498): churn answers with branch:changed. */
  private readonly headWatchers: HeadWatcherHub;
  private readonly projectOpener = new ProjectOpener();
  /** Open in VS Code over Remote-SSH (issue #995, ADR-0083). */
  private readonly remoteVsCode = new RemoteVsCodeOpener({
    enabled: () => this.registry.getSetting("remoteVsCodeEnabled"),
    remotes: () => this.remoteInstances.summaries(),
    machine: (instanceId) => this.fleetHosts.machine(instanceId),
    vsCodeAvailable: () => this.projectOpener.availability().vsCode,
    openUrl: (url, label) => this.projectOpener.openRemoteUrlInVsCode(url, label),
  });
  /** #888 bundle staging: pack archives in, ingest bundles out; shredded on
   * abort, finish, or the idle sweep. */
  private readonly transfers = new TransferState();
  private readonly sessionHandoff: SessionHandoff;
  /**
   * Provider credentials for every omp launch. Never written to main's
   * `process.env` (finding 9); delivered per-spawn via `providerKeyEnv`.
   */
  private readonly providerKeys: ProviderKeys;
  /**
   * Subscription (OAuth) sign-ins (issue #368): app-global, one flow at a
   * time, driving omp's rpc `login` in a bare session-less child.
   */
  private readonly providerOAuth: ProviderOAuth;
  /** Where worktree checkouts live; defaults beside the registry. */
  private readonly worktreesRoot: string;
  /** Where chat scratch dirs live (ADR-0059); defaults beside the registry. */
  private readonly chatsRoot: string;
  /** Where disposable ephemeral fleet workspaces live; defaults beside the registry. */
  private readonly fleetWorkspacesRoot: string;
  /** Where artifact library files live; defaults beside the registry. */
  private readonly artifactsRoot: string;
  /** Backdrop asset bytes by hash (issue #1168); a sibling folder of the registry. */
  private readonly themeBackdrops: ThemeBackdropStore;
  /** The one stored-theme save path's deps: settings handlers and the host tool share it. */
  private readonly storedThemeDeps: StoredThemeDeps;
  /** Theme repositories (#1178): owns the listing cache, so one instance per host. */
  private readonly themeRepositories: ThemeRepositoryService;
  /** Customizations Store (#1641): catalog caches, serialized mutations, and registered-project gate. */
  private readonly customizations: CustomizationsService;
  /** Automatic pruning of old Settled owned sessions (issue #1702). */
  private readonly settledRetention: SettledRetention;
  /** Boot + periodic `/tmp` hygiene sweeper for session temp dirs and scratch files (issue #1710). */
  private readonly tempSweep: TempSweep;
  /** The parsed dev/test gate; one value feeds every spawn and the state projection. */
  private readonly spawnGate: SpawnGate;
  /** Precomputed wire projection of `spawnGate`; identical on every broadcast. */
  private readonly spawnGateState: SpawnGateState;
  /** Absolute registry.json path; the default bundle destination sits beside it. */
  private readonly registryFile: string;
  /** Main-process log directory; shared with index.ts when it passes one. */
  private readonly logDir: string;
  private readonly breadcrumbs: BreadcrumbSink;
  /** Env seam for the read-only history.db title lookup (issue #1034). */
  private readonly historyEnv: NodeJS.ProcessEnv;
  /** Mtime/inode/size-keyed disk cache for dormant/archived session spend (#1279). */
  private readonly spendCache = new SessionSpendDiskCache();
  /** This build's version as reported to joiners and the app updater alike. */
  private readonly appVersion: string;
  /** One in-flight export at a time (issue #413). */
  private exportInFlight = false;
  /** Last delivered update statuses, for one-per-transition breadcrumbs. */
  private lastAppUpdateStatus: string | null = null;
  private lastOmpUpdateStatus: string | null = null;
  /** The app window's real page devicePixelRatio; screen.scaleFactor lies on Wayland fractional scaling (#557). */
  private panePageDpr = 1;
  private paneDprProbeTimer: NodeJS.Timeout | undefined;
  private readonly desktopPaneStream = createDesktopPaneStream(CH.onBrowserPaneFrame);
  /** Device frames share the port with their own credit and ids; always the JPEG path (#1006). */
  private readonly desktopDeviceStream = createDesktopPaneStream(CH.onDevicePaneFrame);
  /** Firefox Companion frames share the desktop port with their own credit and ids (#1862). */
  private readonly desktopFirefoxStream = createDesktopPaneStream("firefox:frame");
  private readonly firefoxHost: FirefoxCompanionHost;
  private desktopPanePort: MessagePortMain | null = null;
  private desktopPaneSubscribe: ChannelTable["notify"][typeof CH.browserPaneSubscribe] | null = null;
  private readonly desktopPaneSubscriptions = new Map<string, Map<string, "media" | "jpeg">>();
  private desktopPaneSubscribeDevice: ChannelTable["notify"][typeof CH.devicePaneSubscribe] | null = null;
  private desktopPaneStopped = false;

  constructor(
    private readonly win: BrowserWindow,
    registryFile: string,
    opts: {
      setAppUpdateQuitAuthorized?: (on: boolean) => void;
      appUpdateEnabled?: boolean;
      appVersion?: string;
      appUpdateEnv?: NodeJS.ProcessEnv;
      /** Directory holding the built browser bundle for remote clients (out/web). */
      webRoot?: string;
      /** Where provider credentials are stored; defaults beside the registry. */
      providerKeysFile?: string;
      /** Where joined-instance credentials are stored; defaults beside the registry. */
      remoteInstancesFile?: string;
      /** Where webhook secrets (issue #997) are stored; defaults beside the registry. */
      webhooksFile?: string;
      /** Where the webhook delivery audit list is kept; defaults beside the registry. */
      webhookDeliveriesFile?: string;
      /** Where MCP client token hashes (issue #996) are stored; defaults beside the registry. */
      mcpClientsFile?: string;
      /** Where the MCP call audit list is kept; defaults beside the registry. */
      mcpCallsFile?: string;
      /** Where routine definitions (ADR-0100) are stored; defaults beside the registry. */
      routinesFile?: string;
      /** Where the routine run history is kept; defaults beside the registry. */
      routineRunsFile?: string;
      /** Where worktree checkouts live; defaults beside the registry. */
      worktreesRoot?: string;
      /** Where chat scratch dirs live; defaults beside the registry. */
      chatsRoot?: string;
      /** Isolated artifact library root for deterministic/runtime proofs. */
      artifactsRoot?: string;
      /** Dev/test model pins forced on every spawn this instance makes. */
      spawnGate?: SpawnGate;
      /** Process owner override for focused main-process tests. */
      sessions?: SessionManager;
      /** Preloaded registry instance from early boot; avoids a second disk read. */
      registry?: Registry;
      /** Main-process log dir (index.ts already computes it); defaults beside the registry. */
      logDir?: string;
      /** Lifecycle breadcrumb sink; defaults to the silent NO_BREADCRUMBS. */
      breadcrumbs?: BreadcrumbSink;
      /** Environment consulted to locate omp's history.db for resume titles
       * (issue #1034); defaults to process.env, injectable for hermetic tests. */
      historyEnv?: NodeJS.ProcessEnv;
    } = {},
  ) {
    this.registryFile = registryFile;
    this.logDir = opts.logDir ?? path.join(path.dirname(registryFile), "logs");
    this.breadcrumbs = opts.breadcrumbs ?? NO_BREADCRUMBS;
    this.historyEnv = opts.historyEnv ?? process.env;
    this.appVersion = opts.appVersion ?? app.getVersion();
    this.registry = opts.registry ?? Registry.load(registryFile, { defaultThemeSharingOn: true });
    this.registry.setPersistenceErrorSink((message, error) => {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      appendMainLog(this.logDir, "main.log", `[registry] ${message}: ${detail}`);
      this.breadcrumbs.record("registry-persist", { detail: `${message}: ${detail}` });
    });
    if (this.registry.getSetting("instanceId") === "") this.registry.setSetting("instanceId", randomUUID());
    this.usageTelemetry = new UsageTelemetry({
      enabled: app.isPackaged,
      ledgerFile: path.join(path.dirname(registryFile), "usage-telemetry.json"),
      appVersion: this.appVersion,
      modelUsageEnabled: () => this.registry.getSetting("telemetryModelsEnabled"),
      getThemeConsentId: () => this.registry.getSetting("telemetryThemesConsentId"),
      readThemeSample: () => readThemeUsageSample(
        this.themePreference(), this.registry.getSetting("storedThemes"), nativeTheme.shouldUseDarkColors,
      ),
      isActive: () => !this.win.isDestroyed() && this.win.isFocused(),
      readModels: (since, until) => this.telemetryModels(since, until),
    });
    // Constructed before any spawn path can run; credentials are read per-spawn
    // via providerKeyEnv rather than written into main's process.env (finding 9).
    this.providerKeys = new ProviderKeys(
      opts.providerKeysFile ?? path.join(path.dirname(registryFile), "provider-keys.json"),
      electronKeyCipher(),
    );
    // Retained once: the SessionManager pins and the state projection must
    // describe the same startup value, never two environment reads.
    this.spawnGate = opts.spawnGate ?? NO_GATE;
    this.spawnGateState = {
      model: this.spawnGate.model === null ? null : formatModelRole(this.spawnGate.model),
      advisorModel:
        this.spawnGate.advisorModel === null ? null : formatModelRole(this.spawnGate.advisorModel),
    };
    this.providerOAuth = new ProviderOAuth({
      getOmpPath: () => this.ompPath,
      scratchDir: path.join(path.dirname(registryFile), "oauth-login"),
      send: (state) => {
        this.send(CH.onProviderOAuthState, state);
        if (state.phase === "done") void this.agents?.refreshModels();
      },
      onOpenUrl: openExternalSafe,
    });
    this.worktreesRoot =
      opts.worktreesRoot ?? path.join(path.dirname(registryFile), "worktrees");
    this.chatsRoot = opts.chatsRoot ?? path.join(path.dirname(registryFile), "chats");
    this.fleetWorkspacesRoot = path.join(path.dirname(registryFile), "fleet-workspaces");
    this.artifactsRoot = opts.artifactsRoot ?? path.join(path.dirname(registryFile), "artifacts");
    this.themeBackdrops = new ThemeBackdropStore(path.join(path.dirname(registryFile), "theme-backdrops"));
    this.storedThemeDeps = {
      registry: this.registry,
      broadcast: () => this.broadcast(),
      backdrops: this.themeBackdrops,
      newId: (label) => authoredThemeId(label, randomUUID()),
    };
    this.themeRepositories = new ThemeRepositoryService({
      registry: this.registry,
      broadcast: () => this.broadcast(),
      themes: this.storedThemeDeps,
    });
    this.customizations = new CustomizationsService({
      registry: this.registry,
      broadcast: () => this.broadcast(),
      ompPath: () => this.ompPath,
      ompVersion: () => (this.ompPath ? readInstalledOmpVersion(this.ompPath) : null),
      registeredProjectPath: (projectCwd) => this.registeredProjectPath(projectCwd),
      onCatalogMutated: () => this.routines.clearCatalogCache(),
    });
    // Startup sweep: assets orphaned by a crash between store and registry write.
    void pruneThemeBackdrops(this.storedThemeDeps);
    // OS notifications for background sessions (issue #271). The icon path
    // mirrors index.ts's BrowserWindow icon: one main bundle, so __dirname is
    // out/main in dev and packaged alike.
    const iconPath = path.join(__dirname, "../../build/icon.png");
    this.notifier = new DesktopNotifier({
      win,
      isEnabled: () => this.registry.getSetting("desktopNotifications"),
      isViewedByDesktop: (tabId) => this.sessions.isViewedInDesktop(tabId),
      titleOf: (tabId) => {
        const record = this.registry.sessions.find((s) => s.tabId === tabId);
        return record?.cachedTitle?.trim() || "New session";
      },
      icon: () => (fs.existsSync(iconPath) ? iconPath : null),
      send: (channel, ...args) => this.send(channel, ...args),
      sendDesktop: (channel, ...args) => this.sendToRenderers(channel, args),
      isSoundsEnabled: () => this.registry.getSetting("desktopNotificationSounds"),
      soundGate: this.gnomeSoundGate,
      isRoutineTab: (tabId) => this.registry.sessions.some((s) => s.tabId === tabId && s.routine !== null),
    });
    this.planVerifier = new PlanVerifier({
      storedTheme: (id) => this.registry.getSetting("storedThemes").find((t) => t.id === id) ?? null,
    });
    this.clockStamper = new ClockStamper();
    this.snoozeClock = new SnoozeClock({
      sessions: () => this.registry.sessions,
      updateSession: (tabId, patch) => {
        const updated = this.registry.updateSession(tabId, patch);
        if (patch.snoozed === false) void this.sessions?.cancelSnoozePark?.(tabId);
        return updated;
      },
      broadcast: () => void this.broadcast(),
      onWake: (tabIds) => this.notifier.notifySnoozeReturn(tabIds),
    });
    this.artifacts = new ArtifactService({
      registryFile,
      artifactsRoot: opts.artifactsRoot,
      ownerInstanceId: () => this.registry.getSetting("instanceId"),
      enabled: () => this.registry.getSetting("artifactLibraryEnabled"),
      scriptsEnabled: () => this.registry.getSetting("htmlArtifactScripts"),
      sources: () => this.registry.sessions.map(session => ({lineageDir: path.resolve(this.sessionsRoot, session.lineageDir), sessionId: session.sessionId})),
      resolveTarget: (tabId) => {
        const record = this.registry.sessions.find(session => session.tabId === tabId);
        if (record === undefined) {
          const owner = this.remoteInstances?.ownerOf(tabId);
          if (owner == null) return null;
          return {ownerInstanceId: owner, lineageDir: "", sessionId: null, runtimeKey: null, native: true,
            machine: this.remoteInstances.summaries().find(instance => instance.id === owner)?.nickname ?? owner};
        }
        return {
          ownerInstanceId: this.registry.getSetting("instanceId"),
          lineageDir: path.resolve(this.sessionsRoot, record.lineageDir),
          archiveLineageDir: path.resolve(this.archiveRoot, record.lineageDir),
          sessionId: record.sessionId,
          runtimeKey: this.sessions?.artifactRuntimeKey?.(tabId) ?? null,
          native: record.mode === "rpc-ui",
          machine: this.fleetLabel,
          originContext: record.chat ? {kind: "chat" as const} : {
            kind: "project" as const,
            label: this.registry.projects.find(project => project.path === record.projectCwd)?.name ?? path.basename(record.projectCwd),
            path: record.projectCwd,
          },
          artifactsAvailable: this.sessions?.artifactAuthoringAvailable?.(tabId) ?? false,
          artifactError: this.sessions?.artifactAuthoringError?.(tabId) ?? null,
        };
      },
      sourceTarget: (source) => {
        const record = this.registry.sessions.find(session =>
          path.resolve(this.sessionsRoot, session.lineageDir) === source.lineageDir &&
          session.sessionId !== null && session.sessionId === source.sessionId);
        return record === undefined ? null : {tabId: record.tabId, sessionId: record.sessionId!, toolCallId: source.toolCallId};
      },
      sourcePath: (tabId) => this.sessions.transcriptPath(tabId),
      onChanged: (change) => {
        this.send(CH.onArtifactLibraryChanged, change);
        this.nativeShare?.onArtifactLibraryChanged(change);
      },
    });
    const routineHistory = new RoutineRunHistory(
      opts.routineRunsFile ?? path.join(path.dirname(registryFile), "routine-runs.json"),
    );
    this.swarmWorkerRelay = new RemoteSwarmWorkerRelay((channel, args) => this.send(channel, ...args));
    this.firefoxHost = new FirefoxCompanionHost(
      path.join(path.dirname(registryFile), "firefox-companion.json"),
      electronKeyCipher(),
      {
        onChange: () => {
          this.sendToRenderers(FIREFOX_IPC_CHANGE, []);
        },
        onFrame: (tabId, frame) => {
          this.desktopFirefoxStream.offer(tabId, frame);
        },
        onSyncToolRoster: (owner, enabled) => this.sessions.setFirefoxHostTool(owner, enabled),
        blockedPorts: () => {
          const ports = new Set<number>([9222]);
          const relayPort = this.firefoxHost?.relayPort;
          if (typeof relayPort === "number") ports.add(relayPort);
          return ports;
        },
      },
    );
    this.sessions =
      opts.sessions ??
      new SessionManager({
        registry: this.registry,
        registryFile,
        artifacts: this.artifacts,
        firefox: this.firefoxHost,
        canvas: {
          hasSessionAudience: (tabId) => this.nativeShare.hasSessionAudience(tabId),
          onAccessChanged: (scope, tabId, state) => {
            if (scope === "solo") this.send(CH.onSoloSketchAccess, tabId, state);
            else this.send(CH.onSharedSketchAgentAccess, tabId);
          },
          onRevoked: (scope, tabId) =>
            (scope === "solo" ? this.soloSketches : this.sharedSketches).clearAgentHistory(tabId),
          onTabDeleted: (tabId) => this.soloSketches.removeTab(tabId),
          run: (tabId, call, signal) =>
            this.canvasTools[canvasToolOf(call.toolName)?.scope ?? "solo"].run(tabId, call, signal),
        },
        providerKeys: this.providerKeys,
        hasOAuthProvider: () => this.providerOAuth.hasModelAccount(),
        hasConfiguredModelsFileProvider: () => readModelsFileModelProviders().length > 0,
        resolveModelHold: (model) => resolveModelHold(model),
        readModelSelectorError: async (selector, cwd) =>
          this.ompPath === null
            ? null
            : readModelSelectorError({
                ompPath: this.ompPath,
                cwd,
                selector,
                providerEnv: this.providerKeyOverlay(),
              }),
        readModelCatalog: (extraEnv) =>
          readModelCatalog({
            ompPath: this.ompPath,
            env: extraEnv ? { ...this.providerProbeEnv(), ...extraEnv } : this.providerProbeEnv(),
          }),
        getOmpPath: () => this.ompPath,
        listTerminalLoginProviderIds: () => this.providerOAuth.terminalLoginProviderIds(),
        getSessionsRoot: () => this.sessionsRoot,
        getArchiveRoot: () => this.archiveRoot,
        getWorktreesRoot: () => this.worktreesRoot,
        getChatsRoot: () => this.chatsRoot,
        getFleetWorkspacesRoot: () => this.fleetWorkspacesRoot,
        send: (channel, ...args) => this.send(channel, ...args),
        broadcast: () => this.broadcast(),
        onLineageVanished: (tabId) => this.invalidateDiskMemo(tabId),
        onTurnEnded: (tabId) => this.pullRequests?.onTurnEnded(tabId),
        onPullRequestCreated: (tabId) => this.pullRequests?.onTurnEnded(tabId),
        planReviews: () => this.planReviews,
      agents: () => this.agents,
        // The agent-authoring host tools (omp-ui_agents_*): lazy like `agents`
        // — AgentService is constructed after this manager. Propose-create
        // stages into the SessionManager's RAM registry and broadcasts the
        // draft; update and list ride the service's fenced paths.
        agentAuthoring: {
          proposeCreate: (tabId, args) => this.stageAgentProposal(tabId, args),
          update: (tabId, args) => this.agentToolUpdate(tabId, args),
          list: (tabId, args) => this.agentToolList(tabId, args),
        },
        attention: this.notifier,
        breadcrumb: this.breadcrumbs,
        spawnGate: this.spawnGate,
        appVersion: this.appVersion,
        mainLog: (line) => appendMainLog(this.logDir, "main.log", line),
        planVerify: (html, themeId, signal) => this.planVerifier.verify(html, themeId, signal),
        // Main reads the OS scheme from nativeTheme; the renderer follows the
        // same signal through prefers-color-scheme (issue #999).
        effectiveThemeId: () =>
          effectiveThemeId(
            {
              themeMode: this.registry.getSetting("themeMode"),
              themeId: this.registry.getSetting("themeId"),
              lightThemeId: this.registry.getSetting("lightThemeId"),
              darkThemeId: this.registry.getSetting("darkThemeId"),
            },
            nativeTheme.shouldUseDarkColors,
          ),
        onSnoozeCleared: (tabId) => {
          this.notifier.clearSnooze(tabId);
          this.snoozeClock.sync();
        },
        // The host notify tool posts through the same notifier, bypassing the
        // attention pipeline's delay and suppression (#688).
        hostNotify: (tabId, title, message) => {
          const result = this.notifier.notifyNow(tabId, title, message);
          if (result === "posted") this.routineLifecycle?.markAgentNotified(tabId);
          return result;
        },
        // The theme host tools (issues #1168, #1175): main answers through the shared save path.
        themes: {
          save: (tabId, args) => this.saveThemeFromTool(tabId, args),
          apply: (source) => this.applyThemeFromTool(source),
          list: () => Promise.resolve(this.listThemesForTool()),
          set: (args) => this.setThemeFromTool(args),
        },
        // Lazy: host manager and scheduler are constructed after remoteInstances, below.
        sessionScheduler: () => this.sessionScheduler,
        fleetHosts: () => this.fleetHosts,
        localProjectAdd: () => (tabId, args, control) => this.localProjectRequests.request(tabId, args, control),
        hasRemoteInstances: () => this.remoteInstances.summaries().some((r) => r.status !== "self"),
        // Lazy like `grantRaiseRequests`: constructed right after sessions.
        secretRequests: () => this.secretRequests,
        // Lazy for the same reason: the wake coordinator follows the fleet server.
        fleetWake: () => this.fleetWake,
        // Lazy like `fleet`: constructed right after sessions so it can drive spawn/resume/park/settle.
        swarm: () => this.swarms,
        swarmWorkerRelay: this.swarmWorkerRelay,
        browserPane: {
          // Cache the app window's real page dpr; screen.scaleFactor lies on Wayland
          // fractional scaling (reports 1 while the page renders at 1.5) (#557).
          // Dividing by the zoom factor keeps transcript Ctrl+/- zoom out of the pane.
          targetScaleFactor: () => {
            if (this.win.isDestroyed()) return 1;
            try {
              const zoom = this.win.webContents.getZoomFactor();
              return zoom > 0 ? this.panePageDpr / zoom : this.panePageDpr;
            } catch {
              return this.panePageDpr;
            }
          },
          stampImage: (req) => this.clockStamper.stamp(req),
          onDesktopMedia: (tabId, message) => this.forwardDesktopMedia(tabId, message),
        },
        devicePane: {
          encodeJpeg: (bitmap, width, height, quality) =>
            nativeImage.createFromBitmap(bitmap, { width, height }).toJPEG(quality),
          agentDeviceBin: () => resolveAgentDeviceBin(),
          stateDir: () => path.join(app.getPath("userData"), "agent-device"),
        },
        // Routines (ADR-0100 amendment, #1311): the agent tools ride the same
        // RoutineService handlers as the renderer's routines:* channels.
        // Lazy: the service is constructed after this manager, like publish() below.
        routines: {
          create: async (_tabId, args) => {
            const record = await this.routines.create(routineInputFromAgentCreate(args, new Date().toISOString()));
            return { id: record.id, name: record.name };
          },
          update: async (_tabId, args) => {
            const { record, wasEnabled } = await this.routines.updateFromAgent(
              args, new Date().toISOString());
            return { id: record.id, name: record.name, wasEnabled, enabled: record.enabled };
          },
          state: () => this.routines.state(),
          remove: (id) => this.routines.remove(id),
          runNow: (id) => this.routines.runNow(id),
          dryRun: (req) => this.routines.dryRun(req),
          toolCatalog: (projectCwd) => this.routines.toolCatalog(projectCwd),
          testScript: (input) => this.routines.testScript(input),
        },
        // Routines (ADR-0100): the per-run timer owner, right after the dialog gates.
        routineLifecycle: (access) => {
          this.routineLifecycle = new RoutineLifecycleManager({
            ...access,
            runDirectory: access.routineRunDirectory,
            runScript: (command, cwd, env) => runRoutineScript(command, cwd, env),
            history: routineHistory,
            isEnabled: () => this.registry.getSetting("routinesEnabled"),
            publish: () => this.routines?.publish(),
            notifyRoutine: (payload) => this.notifier.notifyRoutine(payload),
            clearRoutineNotification: (tabId) => this.notifier.clearRoutine(tabId),
            readSessionSpend: async (tabId) => {
              const record = this.registry.findSession(tabId);
              if (!record) return null;
              const loc = await resolveSessionLocation(
                this.sessionsRoot,
                this.archiveRoot,
                record.lineageDir,
                record.sessionId,
              );
              if (loc.where === "missing") return null;
              return this.spendCache.read(loc);
            },
          });
          return this.routineLifecycle;
        },
      });
    this.pullRequests = new PullRequestPoller({
      sessions: () => this.registry.sessions,
      updateSession: (tabId, patch) => this.registry.updateSession(tabId, patch),
      autoSettleDefault: () => this.registry.getSetting("autoSettleMergedPullRequests"),
      isLive: (tabId) => this.sessions.isLive(tabId),
      liveStartedAt: (tabId) => this.sessions.liveStartedAt(tabId),
      isTurnRunning: (tabId) => this.sessions.isTurnRunning(tabId),
      // The Settle reap (#980/#924): rpc-ui hibernates, PTY terminates, snooze clears.
      settle: (tabId) => this.sessions.settleSession(tabId),
      reclaimMergedWorktree: (tabId) => this.sessions.reclaimMergedWorktree(tabId),
      // The worktree's actual HEAD branch: an agent may have drifted off the
      // minted branch and opened its PR from there.
      currentBranch: (worktreePath) => currentWorktreeBranch(worktreePath),
      broadcast: () => void this.broadcast(),
      announceSettled: (sessions) => this.send(CH.onSessionsAutoSettled, sessions),
      // The unit-test fake windows carry only the sink surface: unfocused.
      isFocused: () => typeof win.isFocused === "function" && !win.isDestroyed() && win.isFocused(),
    });
    if (typeof win.on === "function") win.on("focus", () => {
      this.pullRequests.onFocus();
      void this.usageTelemetry.poll();
    });
    // Probe the window's true page dpr when the shell loads (and reloads) and
    // whenever the display geometry could have changed (#557). Every hook is
    // guarded: the unit-test fake windows carry only the sink surface.
    if (typeof win.webContents.on === "function") {
      win.webContents.on("did-finish-load", () => this.probePanePageDpr());
      win.webContents.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) this.resetDesktopPaneStream();
      });
      win.webContents.on("render-process-gone", () => this.resetDesktopPaneStream());
      win.webContents.on("destroyed", () => this.resetDesktopPaneStream());
    }
    // try/catch: the unit-test electron mocks are partial and throw on any
    // `screen` property access; a missing hook only costs a re-probe.
    try {
      screen.on("display-metrics-changed", () => this.probePanePageDpr());
    } catch {
      /* screen unavailable (mocked or pre-ready) */
    }
    if (typeof win.on === "function")
      win.on("moved", () => {
        // Cross-display drag: debounce so a drag is one probe, not one per pixel.
        clearTimeout(this.paneDprProbeTimer);
        this.paneDprProbeTimer = setTimeout(() => this.probePanePageDpr(), 300);
      });
    // The desktop window is one event mirror among several — the remote server adds its own.
    // Guarded here rather than in send(): on/after quit the webContents is gone.
    // Held by identity so the remote-state publisher can skip it when it fans
    // out the token-stripped copy to the other sinks (security review, finding 3).
    this.rendererSink = (channel, args) => this.sendToRenderers(channel, args);
    this.addSink(this.rendererSink);
    this.appUpdater = new AppUpdater({
      win,
      enabled: opts.appUpdateEnabled ?? app.isPackaged,
      currentVersion: this.appVersion,
      env: opts.appUpdateEnv,
      downloadsDir: app.getPath("downloads"),
      getDismissed: () => this.registry.getSetting("dismissedAppUpdateVersion"),
      setDismissed: (v) => this.registry.setSetting("dismissedAppUpdateVersion", v),
      hasLiveSessions: () => this.sessions.liveCount > 0,
      getTrain: () => this.registry.getSetting("appUpdateTrain"),
      setQuitAuthorized: opts.setAppUpdateQuitAuthorized ?? (() => {}),
      send: (ch, s) => {
        // One breadcrumb per status transition, not per heartbeat (issue #413).
        if (this.lastAppUpdateStatus !== s.status) {
          this.lastAppUpdateStatus = s.status;
          this.breadcrumbs.record("update-stage", { detail: `app:${s.status}` });
        }
        this.send(ch, s);
      },
      channel: CH.onAppUpdateState,
    });
    this.ompUpdater = new OmpUpdater({
      getDismissed: () => this.registry.getSetting("dismissedOmpUpdateVersion"),
      setDismissed: (v) => this.registry.setSetting("dismissedOmpUpdateVersion", v),
      onApplied: () => this.refreshOmpPath(),
      autoUpgrade: () => this.registry.getSetting("ompAutoUpgrade"),
      send: (ch, s) => {
        if (this.lastOmpUpdateStatus !== s.status) {
          this.lastOmpUpdateStatus = s.status;
          this.breadcrumbs.record("update-stage", { detail: `omp:${s.status}` });
        }
        this.send(ch, s);
      },
      channel: CH.onOmpUpdateState,
    });
    // Mint at construction so the settings page always has a token to reveal, even before the
    // server is first enabled.
    if (this.registry.getSetting("remoteToken") === "") this.registry.setSetting("remoteToken", mintRemoteToken());
    const dataDir = path.dirname(registryFile);
    this.webhooks = new WebhookService({
      store: new WebhookStore(opts.webhooksFile ?? path.join(dataDir, "webhooks.json"), electronKeyCipher()),
      log: new WebhookDeliveryLog(
        opts.webhookDeliveriesFile ?? path.join(dataDir, "webhook-deliveries.json"),
      ),
      enabled: () => this.registry.getSetting("webhooksEnabled"),
      setEnabled: (on) => this.registry.setSetting("webhooksEnabled", on),
      dispatch: (req, dispatchOpts) => this.sessionScheduler.dispatch(req, { kind: "webhook" }, dispatchOpts),
      send: (state) => this.send(CH.onWebhooksState, state),
    });
    this.mcp = new McpEndpointService({
      store: new McpClientStore(opts.mcpClientsFile ?? path.join(dataDir, "mcp-clients.json")),
      log: new McpCallLog(opts.mcpCallsFile ?? path.join(dataDir, "mcp-calls.json")),
      enabled: () => this.registry.getSetting("mcpEndpointEnabled"),
      setEnabled: (on) => this.registry.setSetting("mcpEndpointEnabled", on),
      instanceId: () => this.registry.getSetting("instanceId"),
      machines: () => this.fleetHosts.machines(),
      sessions: () => this.fleetSessionRows(),
      summary: (machineKey, tabId) => this.fleetChildSummary(machineKey, tabId),
      dispatch: (clientId, req, dispatchOpts) => this.sessionScheduler.dispatch(req, { kind: "mcp", sourceTabId: clientId }, dispatchOpts),
      send: (clientId, args) => this.sessionScheduler.send(clientId, args, "mcp"),
      finish: (clientId, args) => this.sessionScheduler.finish(clientId, args, "mcp"),
      stop: (clientId, dispatchId) => this.sessionScheduler.stop(clientId, dispatchId, "mcp"),
      settle: (clientId, dispatchId) => this.sessionScheduler.settle(clientId, dispatchId, "mcp"),
      nextBroadcast: (timeoutMs) => this.#nextBroadcast(timeoutMs),
      publish: (state) => this.send(CH.onMcpEndpointState, state),
    });
    this.fleetPeers = new FleetPeerStore(path.join(path.dirname(registryFile), "fleet-peers.json"));
    const fleetPeerAuth: FleetPeerAuth = {
      verifyPeerToken: (token) => {
        const peer = this.fleetPeers.match(token);
        if (peer === null) return null;
        return { peerId: peer.peerId, instanceId: peer.instanceId, label: peer.label, agentOnly: peer.agentOnly };
      },
      redeemInvite: (req) => {
        const ceiling = this.registry.getSetting("fleetExecCeiling");
        const res = this.fleetInvites.redeem(req.pairingCode, ceiling);
        if (!res.ok) return { status: res.status, error: res.reason };
        const { peer, token } = this.fleetPeers.createPeer({
          instanceId: req.instanceId,
          agentOnly: req.agentOnly,
          label: req.label,
          rung: res.rung,
        });
        if (req.returnInvite) {
          try {
            const parsed = normalizeInstanceUrl(req.returnInvite.url);
            if (parsed.pairingCode !== null) {
              if (this.pendingReturnInvites.size >= 10) {
                const oldest = this.pendingReturnInvites.keys().next().value;
                if (oldest !== undefined) this.pendingReturnInvites.delete(oldest);
              }
              const id = randomUUID();
              this.pendingReturnInvites.set(id, {
                id,
                url: req.returnInvite.url,
                label: req.returnInvite.label,
                instanceId: req.returnInvite.instanceId,
                receivedAt: new Date().toISOString(),
              });
            }
          } catch {
            // Ignore malformed return invite offers.
          }
        }
        void this.broadcast();
        return {
          status: 200,
          body: {
            peerToken: token,
            peerId: peer.peerId,
            agentOnly: peer.agentOnly,
            memberInstanceId: this.registry.getSetting("instanceId"),
            effectiveRung: res.rung,
            ceiling,
          },
        };
      },
    };
    this.nativeShare = new NativeShareManager({
      onReviewChanged: (tabId, epoch, version) =>
        this.send(CH.onNativeShareReviewChanged, tabId, epoch, version),
      sendToGuest: (guestId, channel, args) => {
        this.remote.sendToGuest(guestId, channel, args);
        this.managedShare?.sendToGuest(guestId, channel, args);
      },
      sessionBindingCurrent: (tabId) => {
        const session = this.resolveShareSession(tabId);
        if (!session || session.status === "ineligible") return false;
        const record = session.ownerInstanceId === null
          ? this.registry.findSession(tabId)
          : this.findRemoteSessionSummary(tabId);
        // Shared-document epochs are minted per document, not session ids;
        // a saved doc stays valid as long as its owning session still exists.
        return !!record;
      },
      onSharedDocChanged: (tabId, docId, epoch, revision) =>
        this.send(CH.onSharedDocChanged, tabId, docId, epoch, revision),
      onSharedDocPresence: (tabId, docId, cursors) =>
        this.send(CH.onSharedDocPresence, tabId, docId, cursors),
      onSharedDocGrants: (tabId, generation) =>
        this.send(CH.onSharedDocGrants, tabId, generation),
      artifacts: {
        enabled: () => this.artifacts.enabled,
        readCurrent: (artifactId) => this.artifacts.readSharedPublicationSource(artifactId),
        readCode: (artifactId, codeRevisionId) =>
          this.artifacts.readSharedCodeRevision(artifactId, codeRevisionId),
        readApprovedDatasets: (artifactId, currentSnapshotId, pinnedSnapshotId, ids, heads) =>
          this.artifacts.readSharedApprovedDatasets(
            artifactId,
            currentSnapshotId,
            pinnedSnapshotId,
            ids,
            heads,
          ),
        patchUserState: (request, authorizeCommit) =>
          this.artifacts.patchSharedUserState(request, authorizeCommit),
      },
      onSharedArtifactChanged: (
        tabId,
        shareArtifactId,
        epoch,
        stateRevision,
        dataSnapshotId,
        revisionStatus,
      ) =>
        this.send(
          CH.onSharedArtifactChanged,
          tabId,
          shareArtifactId,
          epoch,
          stateRevision,
          dataSnapshotId,
          revisionStatus,
        ),
      onSharedArtifactGrants: (tabId, generation) =>
        this.send(CH.onSharedArtifactGrants, tabId, generation),
      reviewBindingCurrent: (tabId, binding) => {
        const session = this.resolveShareSession(tabId);
        if (!session || session.status === "ineligible") return false;
        if (session.ownerInstanceId === null && session.status === "live-eligible") {
          return this.sessions.reviewBindingCurrent(tabId, binding);
        }
        const record = session.ownerInstanceId === null
          ? this.registry.findSession(tabId)
          : this.findRemoteSessionSummary(tabId);
        return session.cwd === binding.root && !!record &&
          (!record.sessionId || record.sessionId === binding.sessionId);
      },
      resolveReviewSources: async (tabId, ranges) => {
        const owner = this.resolveShareSession(tabId);
        if (owner?.status !== "live-eligible") throw new Error("Review unavailable");
        try {
          const result = owner.ownerInstanceId === null
            ? await resolveReviewSources(tabId, ranges, this.sessions, this.registry.findSession(tabId))
            : await this.remoteInstances.request(owner.ownerInstanceId, CH.resolveReviewSources, [tabId, ranges]) as ReviewResolution;
          if (this.resolveShareSession(tabId)?.ownerInstanceId !== owner.ownerInstanceId) {
            throw new Error("Review owner changed");
          }
          return result;
        } catch {
          throw new Error("Review unavailable");
        }
      },
      enabled: () => this.registry.getSetting("nativeSharingEnabled"),
      remoteState: () => this.remote.state,
      managedShareState: () => this.managedShare?.getState() ?? INITIAL_MANAGED_SHARE_STATE,
      resolveShareOrigin: (remoteState) => {
        const ms = this.managedShare?.getState();
        if (ms?.status === "reachable" && ms.publicOrigin) return ms.publicOrigin;
        return resolveShareOrigin(remoteState);
      },
      hostLabel: () => os.hostname(),
      sessionTitle: (tabId) => this.resolveShareSession(tabId)?.title ?? "New session",
      sessionEligibility: (tabId) => {
        const resolved = this.resolveShareSession(tabId);
        if (resolved === null || resolved.status === "ineligible") return null;
        return {
          live: resolved.status === "live-eligible",
          owned: true,
          local: true,
          remoteInstanceId: resolved.ownerInstanceId,
          projectKey: `${resolved.ownerInstanceId ?? "local"}\0${resolved.projectCwd}`,
          needsWriteApprovalPin: resolved.needsWriteApprovalPin,
          private: false,
          chat: false,
          mode: "rpc",
        };
      },
      sessionStatus: (tabId) => this.resolveShareSession(tabId)?.status ?? "ineligible",
      needsWriteApprovalPin: (tabId) => this.resolveShareSession(tabId)?.needsWriteApprovalPin ?? false,
      pinWriteApproval: async (tabId) => {
        const resolved = this.resolveShareSession(tabId);
        if (resolved?.ownerInstanceId) {
          await this.remoteInstances.request(
            resolved.ownerInstanceId,
            CH.setSessionApprovalMode,
            [tabId, "write"],
          );
          return;
        }
        await this.sessions.setSessionApprovalMode(tabId, "write");
      },
      resolveProject: (projectCwd, instanceId) => this.resolveShareProject(projectCwd, instanceId),
      listAllEligibleCatalog: () => {
        const localHostLabel = os.hostname();
        const projects: Array<{
          projectCwd: string;
          instanceId: string | null;
          projectName: string;
          hostLabel?: string;
          hostStatus?: "online" | "offline";
        }> = [];
        const sessions: Array<{
          tabId: string;
          projectCwd: string;
          instanceId: string | null;
          projectName: string;
          title: string;
          eligible: boolean;
        }> = [];
        const localNameByCwd = new Map<string, string>();
        for (const p of this.registry.projects) {
          localNameByCwd.set(p.path, p.name);
          projects.push({
            projectCwd: p.path,
            instanceId: null,
            projectName: p.name,
            hostLabel: localHostLabel,
            hostStatus: "online",
          });
        }
        for (const s of this.registry.sessions) {
          const status = classifyNativeShareSessionStatus(s, this.sessions.liveEntry(s.tabId)?.kind);
          sessions.push({
            tabId: s.tabId,
            projectCwd: s.projectCwd,
            instanceId: null,
            projectName: localNameByCwd.get(s.projectCwd) ?? s.projectCwd,
            title: this.resolveShareSession(s.tabId)?.title ?? s.tabId,
            eligible: status !== "ineligible",
          });
        }
        for (const inst of this.remoteInstances?.summaries() ?? []) {
          if (
            inst.status !== "joined" &&
            inst.status !== "connecting" &&
            inst.status !== "unreachable"
          ) {
            continue;
          }
          const hostStatus: "online" | "offline" = inst.status === "joined" ? "online" : "offline";
          for (const g of inst.projects) {
            projects.push({
              projectCwd: g.project.path,
              instanceId: inst.id,
              projectName: g.project.name,
              hostLabel: inst.nickname,
              hostStatus,
            });
            for (const s of g.sessions) {
              const status = classifyNativeShareSessionStatus(
                s,
                s.live === "live" ? "rpc-ui" : undefined,
              );
              sessions.push({
                tabId: s.tabId,
                projectCwd: g.project.path,
                instanceId: inst.id,
                projectName: g.project.name,
                title: s.title,
                eligible: status !== "ineligible",
              });
            }
          }
        }
        return { projects, sessions };
      },
      disconnectGuest: (guestId, reason) => {
        this.remote.disconnectGuest(guestId, reason);
        this.managedShare?.disconnectGuest(guestId, reason);
      },
      disconnectAllGuests: (reason) => {
        this.remote.disconnectAllGuests(reason);
        this.managedShare?.disconnectAllGuests(reason);
      },
      disconnectMember: (personId, reason) => {
        this.remote.disconnectMember(personId, reason);
        this.managedShare?.disconnectMember(personId, reason);
      },
      refreshMemberAuth: (personId, resolveForDevice) => {
        this.remote.refreshMemberAuth(personId, resolveForDevice);
        this.managedShare?.refreshMemberAuth(personId, resolveForDevice);
      },
      refreshGuestRole: (guestId, role) => {
        this.remote.refreshGuestRole(guestId, role);
        this.managedShare?.refreshGuestRole(guestId, role);
      },
      detachGuestLink: (guestId) => {
        this.remote.detachGuestLink(guestId);
        this.managedShare?.detachGuestLink(guestId);
      },
      storeFile: path.join(path.dirname(registryFile), "native-shares.json"),
      // Active share summaries carry copyable `#secret` URLs: send only to the
      // local desktop renderer, never to remote/peer WS sinks.
      publishState: (tabs: NativeShareTabSummary[]) => {
        // An audience came or went, which agent canvas access depends on.
        this.sessions.reconcileCanvasGrants?.();
        this.sendToRenderers(CH.onNativeShareState, [tabs]);
      },
      publishProjectsState: (projects: NativeShareProjectSummary[]) =>
        this.sendToRenderers(CH.onNativeShareProjectsState, [projects]),
      publishPeopleState: (peopleState) =>
        this.sendToRenderers(CH.onSharePeopleState, [peopleState]),
      publishPresence: (tabId: string, guests: NativeSharePresenceEntry[]) =>
        this.send(CH.onNativeSharePresence, tabId, guests),
      publishChat: (tabId: string, message: NativeShareChatMessage) =>
        this.send(CH.onNativeShareChat, tabId, message),
      publishChatDelivered: (tabId: string, messageIds: string[]) =>
        this.send(CH.onNativeShareChatDelivered, tabId, messageIds),
      publishQueueOwners: (tabId: string, owners: NativeShareQueueOwners) =>
        this.send(CH.onNativeShareQueueOwners, tabId, owners),
    });
    this.sessions.setOutboundRpcTransform?.((tabId, frame) =>
      this.transformOutboundRpcFrame(tabId, frame),
    );
    this.remote = new RemoteServerManager({
      webhooks: this.webhooks,
      mcp: this.mcp,
      version: this.appVersion,
      fleetPeers: fleetPeerAuth,
      agentPeer: (auth, args) => this.agents.handlePeer(auth, args),
      agentIntake: () => this.agents.intake(),
      nativeShare: this.nativeShare,
      tlsDir: path.dirname(registryFile),
      instanceId: () => this.registry.getSetting("instanceId"),
      label: () => os.hostname(),
      host: { handlers: () => this.handlers("remote"), addSink: (s) => this.addSink(s) },
      webRoot: opts.webRoot ?? "",
      getSettings: () => ({
        enabled: this.registry.getSetting("remoteEnabled"),
        bind: this.registry.getSetting("remoteBind"),
        port: this.registry.getSetting("remotePort"),
        token: this.registry.getSetting("remoteToken"),
        passwordHash: this.registry.getSetting("remotePasswordHash"),
        passwordSalt: this.registry.getSetting("remotePasswordSalt"),
        tlsMode: this.registry.getSetting("remoteTlsMode"),
        advertiseLan: this.registry.getSetting("remoteAdvertiseLan"),
        publicOrigin: this.registry.getSetting("remotePublicOrigin"),
      }),
      setToken: (token) => this.registry.setSetting("remoteToken", token),
      send: (state) => {
        if (state.status !== "listening") {
          if (this.managedShare?.getState().status !== "reachable") {
            this.nativeShare.suspendAll();
          }
        } else if (this.registry.getSetting("nativeSharingEnabled")) {
          this.nativeShare.resumeAll();
        }
        // The remote port joins the browser pane's denied loopback ports (#531).
        this.sessions.setRemoteAccessPort(state.status === "listening" ? state.port : null);
        // The local window gets the full state (settings page reveals, copies,
        // QRs the token); every other sink — the remote WS relay in
        // particular — gets the credential stripped, so a
        // password-authenticated client never receives the fallback bearer
        // credential (security review, finding 3). A token-bearing pairing
        // URL is the same leak by another name: tokenUrls go always, and urls
        // too when no password exists (they carry the token then).
        this.sendToRenderers(CH.onRemoteState, [state]);
        const stripped: RemoteState = {
          ...state,
          token: "",
          tokenUrls: [],
          urls: state.hasPassword ? state.urls : [],
        };
        for (const sink of this.sinks) {
          if (sink === this.rendererSink) continue; // local window got the full state above
          sink(CH.onRemoteState, [stripped]);
        }
      },
    });
    this.soloCanvasPainter = new SoloCanvasPainter();
    this.soloSketches = new SoloSketches({
      dir: path.join(path.dirname(registryFile), "solo-sketches"),
      isLocalOwnerTab: (tabId) => this.registry.sessions.some((s) => s.tabId === tabId),
      sessionExists: (tabId) => this.registry.sessions.some((s) => s.tabId === tabId),
      onEdited: (tabId, sketchId, event) => this.send(CH.onSoloSketchEdited, tabId, sketchId, event),
      onListChanged: (tabId) => this.send(CH.onSoloSketchList, tabId),
      onSave: (tabId, sketchId, state) => this.send(CH.onSoloSketchSave, tabId, sketchId, state),
    });
    this.sharedSketches = new SharedSketches({
      dir: path.join(path.dirname(registryFile), "native-shared-sketches"),
      authorize: (auth, tabId, action) => this.nativeShare.authorizeSharedSketch(auth, tabId, action),
      ownerOf: (tabId) => this.resolveShareSession(tabId)?.ownerInstanceId ?? null,
      sessionExists: (tabId, instanceId) =>
        this.resolveShareSession(tabId) !== null ||
        // A machine that is offline or still joining may still hold the session. A removed one does not.
        this.remoteInstances.summaries().some((remote) => remote.id === instanceId && remote.status !== "joined"),
      onEdited: (tabId, sketchId, event) => this.send(CH.onSharedSketchEdited, tabId, sketchId, event),
      onListChanged: (tabId) => this.send(CH.onSharedSketchList, tabId),
      onPointer: (tabId, sketchId, author, live) =>
        this.send(CH.onSharedSketchPointer, tabId, sketchId, author, live),
      onSave: (tabId, sketchId, state) =>
        this.send(CH.onSharedSketchSave, tabId, sketchId, state),
    });
    this.canvasTools = {
      solo: new CanvasToolExecutor({
        profile: SOLO_CANVAS,
        store: this.soloSketches,
        painter: this.soloCanvasPainter,
        checkGrant: (tabId, requiresEdit) => this.sessions.checkCanvasGrant("solo", tabId, requiresEdit),
        onOpenRequested: (tabId, sketchId, generation) =>
          this.send(CH.onSoloSketchOpen, tabId, sketchId, generation),
      }),
      shared: new CanvasToolExecutor({
        profile: SHARED_CANVAS,
        store: this.sharedSketches,
        painter: this.soloCanvasPainter,
        checkGrant: (tabId, requiresEdit) => this.sessions.checkCanvasGrant("shared", tabId, requiresEdit),
        onOpenRequested: (tabId, sketchId) => this.send(CH.onSharedSketchOpen, tabId, sketchId),
      }),
    };
    this.managedShare = new ManagedShareController({
      dataDir: path.dirname(registryFile),
      cipher: electronKeyCipher(),
      host: { handlers: () => this.handlers("remote"), addSink: (s) => this.addSink(s) },
      webRoot: opts.webRoot ?? "",
      nativeShare: this.nativeShare,
      onGuestPortChanged: (port) => this.sessions.setManagedSharePort(port),
      openExternal: (url) => openExternal(url),
      log: (line) => appendMainLog(this.logDir, "main.log", line),
      onStateChanged: (state) => {
        if (state.status === "reachable") {
          if (this.registry.getSetting("nativeSharingEnabled")) {
            this.nativeShare.resumeAll();
          }
        } else if (state.status === "stopped" && this.remote.state.status !== "listening") {
          this.nativeShare.suspendAll();
        }
        this.nativeShare.publishAll();
        this.sendToRenderers(CH.onManagedShareState, [state]);
      },
    });
    // A registry that already carries a life — projects or sessions — is not a
    // first install; seed the Getting started checklist as seen so the upgrade
    // never pops it (issue #623).
    if (
      !this.registry.getSetting("gettingStartedSeen") &&
      (this.registry.projects.length > 0 || this.registry.sessions.length > 0)
    ) {
      this.registry.setSetting("gettingStartedSeen", true);
    }
    this.remoteInstances = new RemoteInstanceManager({
      store: new RemoteInstanceStore(
        opts.remoteInstancesFile ?? path.join(path.dirname(registryFile), "remote-instances.json"),
        electronKeyCipher(),
      ),
      localInstanceId: () => this.registry.getSetting("instanceId"),
      persistentAgentsEnabled: () => this.registry.getSetting("persistentAgentsEnabled"),
      localHostId: () => this.registry.getSetting("instanceId"),
      localLabel: () => os.hostname(),
      createReturnInvite: (): FleetReturnInviteOffer | null => {
        const remoteState = this.remote.state;
        if (
          remoteState.status !== "listening" ||
          !(remoteState.bind === "lan" || remoteState.urls.some((u) => u.startsWith("https://")))
        ) {
          return null;
        }
        const rawBase = remoteState.urls.find((u) => u.startsWith("https://")) ?? remoteState.urls[0];
        if (!rawBase) return null;
        let baseUrl: string;
        try {
          const parsed = new URL(rawBase);
          baseUrl = `${parsed.origin}/`;
        } catch {
          return null;
        }
        const invite = this.fleetInvites.create({ presetRung: "terminal" });
        const fpSuffix = remoteState.tlsFingerprint
          ? `&fp=${encodeURIComponent(remoteState.tlsFingerprint)}`
          : "";
        return {
          url: `${baseUrl}?${FLEET_PAIR_QUERY_PARAM}=${encodeURIComponent(invite.code)}${fpSuffix}`,
          label: os.hostname(),
          instanceId: this.registry.getSetting("instanceId"),
        };
      },
      localVersion: this.appVersion,
      send: (ch, args) => {
        if (ch === CH.onRpcFrame && typeof args[0] === "string" && args[1] !== undefined) {
          const frame = args[1] as RpcFrame;
          if (typeof frame.id === "string") {
            const waiter = this.#remoteRpcWaiters.get(frame.id);
            if (waiter !== undefined) {
              this.#remoteRpcWaiters.delete(frame.id);
              waiter(frame);
            }
          }
          if (this.swarms?.ownsTab(args[0])) {
            this.swarms.onRpcFrame(args[0], frame);
          }
          const transformed = this.transformOutboundRpcFrame(args[0], frame);
          this.send(ch, args[0], transformed);
          return;
        }
        this.send(ch, ...args);
      },
      sendToRenderers: (ch, args) => this.sendToRenderers(ch, args),
      broadcast: () => this.broadcast(),
      onMemberTerminalEvent: (instanceId, channel, args) => this.fleetTerminals.onMemberEvent(instanceId, channel, args),
      onSwarmWorkerToolCall: (instanceId, payload) => {
        void this.swarms
          .handleRemoteWorkerToolCall(instanceId, payload)
          .catch((err: unknown) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : String(err),
          }))
          .then((result) =>
            this.remoteInstances.request(instanceId, CH.swarmWorkerToolReply, [
              { callId: payload.callId, result },
            ]),
          )
          .catch((err: unknown) => {
            console.warn(
              `[swarm] failed to send worker tool reply to ${instanceId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
      },
      onInstanceStatusChanged: (instanceId, status) => {
        this.swarms?.onRemoteHostStatusChanged(instanceId, status === "joined");
      },
    });
    this.localProjectRequests = new LocalProjectRequests({
      eligibility: (tabId) => this.sessions.projectRequestEligibility(tabId),
      record: (tabId) => this.registry.sessions.find((s) => s.tabId === tabId),
      projects: () => this.registry.projects,
      protectedRoots: () => [
        path.dirname(this.registryFile),
        getOmpAgentDir(),
        this.sessionsRoot,
        this.archiveRoot,
        this.chatsRoot,
        this.worktreesRoot,
      ],
      homedir: () => os.homedir(),
      ask: (tabId, prompt, signal) => this.sessions.projectRequests.request(tabId, prompt, signal),
      addProject: (dir) => this.addProjectPath(dir),
      reportCloneProgress: (tabId, line) => this.reportCloneProgress(tabId, line),
    });
    this.secretRequests = new SecretRequestService({
      eligibility: (tabId) => this.sessions.secretRequestEligibility(tabId),
      sessionCwd: (tabId) => this.sessions.sessionCwdForTab(tabId),
      store: this.sessions.secretStore,
      ask: (tabId, prompt, signal) => this.sessions.secretRequests.request(tabId, prompt, signal),
      broadcast: () => this.broadcast(),
    });
    this.fleetHosts = new FleetHostManager({
      localReport: () => this.fleetHostReport(),
      remotes: () => this.remoteInstances.summaries(),
      request: (id, channel, args) => this.remoteInstances.request(id, channel, args),
      preferences: () => this.registry.getSetting("fleetPlacement"),
      requesterBase: () => ({ instanceId: this.registry.getSetting("instanceId"), label: this.fleetLabel }),
      probeSsh: (host) => probeSshPort(host),
      providerKeyValue: (envName) => this.providerKeys.rolloutValue(envName),
      readProjectCopy: (projectCwd, picked) => readProjectCopyFiles(this.registeredProjectPath(projectCwd), picked),
    });
    this.sessionScheduler = new SessionScheduler({
      hosts: this.fleetHosts,
      spawnLocal: (req) => this.sessions.spawn(req),
      request: (id, channel, args) => this.remoteInstances.request(id, channel, args),
      knownDispatchIds: () => {
        const ids = new Set<string>();
        for (const s of this.registry.sessions) if (s.fleet !== null) ids.add(s.fleet.dispatchId);
        for (const remote of this.remoteInstances.summaries()) {
          for (const group of remote.projects) {
            for (const s of group.sessions) if (s.fleet != null) ids.add(s.fleet.dispatchId);
          }
          for (const s of remote.ephemeralSessions ?? []) if (s.fleet != null) ids.add(s.fleet.dispatchId);
        }
        return ids;
      },
      fleetSessions: () => this.fleetSessionRows(),
      localSummary: (tabId) => this.fleetSessionSummary(tabId),
      broadcast: () => this.broadcast(),
      watchAgentDispatch: (sourceTabId, dispatches) => this.fleetWake.watch(sourceTabId, dispatches),
      nextBroadcast: (timeoutMs) => this.#nextBroadcast(timeoutMs),
      sendLocal: (req) => this.fleetServer.send(req),
      finishLocal: (req) => this.fleetServer.finish(req),
      stopLocal: (req) => this.fleetServer.stop(req),
      settleLocal: (req) => this.fleetServer.settle(req),
      sessionCapabilityOverrides: (tabId) =>
        this.registry.findSession(tabId)?.capabilityOverrides ?? null,
      providerKeyValue: (envName) => this.providerKeys.rolloutValue(envName),
      localModelFavorites: () => this.registry.getFavorites(),
    });
    this.routines = new RoutineService({
      agentRegistryDir: path.dirname(registryFile),
      store: new RoutineStore(opts.routinesFile ?? path.join(path.dirname(registryFile), "routines.json")),
      history: routineHistory,
      catalog: new RoutineCatalogService({
        hasVaults: () => this.registry.getSetting("vaultRegistry").vaults.length > 0,
        liveCapabilities: (projectCwd, expectedMcpDisabledKey) =>
          this.liveRoutineCapabilities(projectCwd, expectedMcpDisabledKey),
        mcpPreferences: (projectCwd) => mcpSpawnPreferencesFor(this.registry, projectCwd, false),
        getOmpPath: () => this.ompPath,
        probeEnv: () => this.providerKeyOverlay(),
      }),
      // An injected manager (tests) registers no observer; a parked stand-in keeps the facade whole.
      lifecycle: this.routineLifecycle ?? new RoutineLifecycleManager({
        history: routineHistory,
        isEnabled: () => false,
        isRoutineTab: () => false,
        inRun: () => false,
        awaitingHumanAnswer: () => false,
        isViewed: () => false,
        openDialogIds: () => [],
        settleSession: async () => false,
        rpcSend: () => {},
        runScript: async () => ({ kind: "failed", timedOut: false, exitCode: null }),
        runDirectory: () => null,
        publish: () => {},
      }),
      isEnabled: () => this.registry.getSetting("routinesEnabled"),
      defaultWarnCostUsd: () => this.registry.getSetting("routineWarnCostUsd"),
      defaultMaxCostUsd: () => this.registry.getSetting("routineMaxCostUsd"),
      hasProject: (projectCwd) => this.registry.projects.some((p) => p.path === projectCwd),
      sessions: () => this.registry.sessions,
      clearSessionRoutine: (tabId) => this.registry.updateSession(tabId, { routine: null }),
      markSessionSettled: (tabId, settledAtMs) =>
        this.registry.updateSession(tabId, { settledAtMs, snoozed: false, snoozedUntilMs: null, reminderAtMs: null }),
      reclaimMergedWorktree: (tabId) => this.sessions.reclaimMergedWorktree(tabId),
      isLive: (tabId) => this.sessions.isLive(tabId),
      isTurnRunning: (tabId) => this.sessions.isTurnRunning(tabId),
      awaitingHumanAnswer: (tabId) => this.sessions.pendingAnswer(tabId),
      deleteSession: (tabId, cascade) => this.sessions.deleteSession(tabId, cascade),
      dispatch: (req, who, dispatchOpts) => this.sessionScheduler.dispatch(req, who, dispatchOpts),
      artifactRefreshBlocked: (binding) => {
        if (!this.artifacts.enabled) return "The artifact library is disabled";
        return this.artifacts.artifactRefreshBlocked(binding);
      },
      notifyRoutine: (payload) => this.notifier.notifyRoutine(payload),
      machineLabel: () => this.fleetLabel,
      send: (state) => this.send(CH.onRoutinesState, state),
      broadcast: () => void this.broadcast(),
    });
    this.agents = new AgentService({
      routines: this.routines,
      registryDir: path.dirname(registryFile),
      isJoined: (hostId) => this.remoteInstances.isAgentOwner(hostId),
      peerCredentials: { inbound: this.fleetPeers, outbound: this.remoteInstances.peerCredentials },
      onAlert: (event) => this.notifier.notifyAgent(event),
      hostId: this.registry.getSetting("instanceId"),
      enabled: this.registry.getSetting("persistentAgentsEnabled"),
      ompPath: () => this.ompPath,
      readChatModels: () => readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
      providerEnv: () => this.providerKeyOverlay(),
      hostEnv: () => process.env,
      routinesEnabled: () => this.registry.getSetting("routinesEnabled"),
      projects: () => this.registry.projects.map((project) => project.path).filter(path.isAbsolute),
      promotionSource: (sessionId) => {
        const record = this.registry.sessions.find((s) => s.sessionId === sessionId && !s.private);
        return record ? { root: this.sessionsRoot, lineage: record.lineageDir } : null;
      },
      isPrivateSession: (sessionId) => {
        let found = false;
        for (const record of this.registry.sessions) {
          if (record.sessionId !== sessionId) continue;
          if (record.private || found) return true;
          found = true;
        }
        return !found;
      },
      ...buildSealedProviderResolver(
        (envName) => this.providerKeys.storedValue(envName),
        () => this.providerKeys.storedEnvNames(),
      ),
      isLocalOperator: () => currentRemoteAuth() === null,
      workspace: {
        readSessionsByIds: (ids) => {
          const wanted = new Set(ids);
          const out: Array<{ id: string; label: string; updatedAt: number; text: string }> = [];
          for (const s of this.registry.sessions) {
            if (s.private || !s.sessionId || s.mode !== "rpc-ui" || !wanted.has(s.sessionId)) continue;
            try {
              const branch = readCurrentSessionBranch(this.sessionsRoot, s.lineageDir, s.sessionId, null);
              const excerpt = branch.entries.slice(-6).map((e) => `${e.role === "user" ? "User" : "Assistant"}: ${e.text}`).join("\n");
              if (!excerpt) continue;
              out.push({
                id: s.sessionId,
                label: s.cachedTitle ?? s.sessionId.slice(0, 8),
                updatedAt: Date.parse(s.cachedModified ?? s.launchedAt) || Date.now(),
                text: excerpt.slice(0, 8192),
              });
            } catch { /* skip unreadable or oversized session */ }
          }
          return out;
        },
        listProjectActivity: (projectCwd, lookbackDays) => {
          if (!this.registry.projects.some((p) => p.path === projectCwd)) return null;
          const bounded = Math.min(7, Math.max(1, lookbackDays));
          const cutoff = Date.now() - bounded * 86_400_000;
          const rows = this.registry.sessions
            .filter((s) => !s.private && s.projectCwd === projectCwd)
            .filter((s) => Date.parse(s.cachedModified ?? s.launchedAt) >= cutoff)
            .slice(0, 20)
            .map((s) => `- ${s.cachedTitle ?? "Session"} (${s.settledAtMs ? "settled" : "active"})`);
          return rows.length > 0 ? { text: rows.join("\n"), at: Date.now() } : null;
        },
        listRoutineStatus: () => {
          if (!this.registry.getSetting("routinesEnabled")) return null;
          const rs = this.routines.state();
          const lines = rs.routines.slice(0, 30).map((r) => `- ${r.name}: ${r.enabled ? "enabled" : "disabled"}`);
          return { text: lines.join("\n") || "No routines configured", at: Date.now() };
        },
        listFleetStatus: () => {
          const list = this.remoteInstances.summaries().map((m) => `- ${m.nickname}: ${m.status}`);
          return { text: list.join("\n") || "No joined fleet machines", at: Date.now() };
        },
        readArtifactText: (artifactId) => {
          if (!this.registry.getSetting("artifactLibraryEnabled")) return null;
          try {
            const desc = this.artifacts.describe({ artifactId });
            const codeRevisionId = desc.code.codeRevisionId;
            const dataSnapshotId = desc.snapshot.dataSnapshotId;
            const datasets = desc.snapshot.datasets.slice(0, 4).map((d) => {
              try {
                const part = this.artifacts.readPart({
                  artifactId,
                  codeRevisionId,
                  dataSnapshotId,
                  part: "dataset",
                  datasetId: d.id,
                  limit: 2048,
                });
                return `${d.title} (${d.id}): ${part.text.slice(0, 2048)}`;
              } catch {
                return `${d.title} (${d.id})`;
              }
            });
            const summary = [
              `Title: ${desc.artifact.title}`,
              `Datasets: ${desc.snapshot.datasets.map((d) => `${d.title} (${d.id})`).join(", ") || "none"}`,
              ...datasets,
            ].join("\n");
            const parsedAt = Date.parse(desc.artifact.updatedAt);
            return { text: summary.slice(0, 16384), at: Number.isFinite(parsedAt) ? parsedAt : Date.now() };
          } catch {
            return null;
          }
        },
      },
      sessions: {
        resolve: (sessionId) => this.sessions.resolveLiveAgentOrigin(sessionId),
        resolveByTab: (tabId) => this.sessions.resolveLiveAgentOriginByTab(tabId),
        share: (origin, card, text) => this.sessions.shareAgentAdvice(origin, card, text),
      },
      onChange: (hostId, seq) => this.send(CH.onAgentsChanged, hostId, seq),
      onStatus: () => void this.broadcast(),
    });
    this.swarms = new SwarmManager({
      registryFile: this.registryFile,
      isEnabled: () => this.registry.getSetting("swarmEnabled"),
      getRoleModels: (projectCwd) => {
        const project = this.registry.projects.find((p) => p.path === projectCwd);
        return resolveAllSwarmRoleModels(
          this.registry.getSetting("swarmModels"),
          project?.swarmModels ?? null,
        );
      },
      getDefaultSpendCapUsd: () => this.registry.getSetting("swarmDefaultSpendCapUsd"),
      getFavorites: () => this.registry.getFavorites(),
      getModelCatalog: () => readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
      isProviderReachable: async (provider) => (await resolveModelHold(`${provider}/_`)) === null,
      getSessions: () => this.registry.sessions,
      getSession: (tabId) => this.registry.sessions.find((s) => s.tabId === tabId) ?? this.findRemoteSessionSummary(tabId),
      updateSession: (tabId, patch) => this.registry.updateSession(tabId, patch),
      isLive: (tabId) => this.sessions.isLive(tabId) || this.findRemoteSessionSummary(tabId)?.live === "live",
      isTurnRunning: (tabId) =>
        this.sessions.isTurnRunning(tabId) || this.findRemoteSessionSummary(tabId)?.turnRunning === true,
      isTurnAwaitingAsyncWork: (tabId) =>
        this.sessions.isTurnAwaitingAsyncWork(tabId) ||
        this.findRemoteSessionSummary(tabId)?.turnAwaitingAsyncWork === true,
      awaitingHumanAnswer: (tabId) =>
        this.sessions.pendingAnswer(tabId) ||
        this.findRemoteSessionSummary(tabId)?.awaitingHumanAnswer === true,
      isViewed: (tabId) => this.sessions.isViewedInDesktop(tabId),
      getSessionSpendCost: (tabId) => {
        const snap = this.sessions.sessionSpendSnapshot(tabId);
        if (snap?.available === true) return snap.total.cost;
        const remote = this.findRemoteSessionSummary(tabId);
        return typeof remote?.spend?.cost === "number" && Number.isFinite(remote.spend.cost)
          ? remote.spend.cost
          : null;
      },
      activeModeConflict: (tabId) => this.sessions.activeModeConflictForSwarm(tabId),
      setCoordinatorHostTools: (tabId, role) => this.sessions.setSwarmHostRole(tabId, role),
      sendRpc: (tabId, cmd) => this.sessions.rpcSend(tabId, cmd),
      spawnWorker: (opts) => this.sessions.spawnSwarmWorker(opts),
      resumeWorker: (tabId, initialCommands) => this.sessions.resumeForSwarm(tabId, initialCommands),
      parkWorker: (tabId) => this.sessions.parkForSwarm(tabId),
      settleMember: (tabId) => this.sessions.settleSession(tabId, { reclaimWorktree: false, allowActiveSwarm: true }),
      abortMember: (tabId) => this.sessions.abortTab(tabId),
      cancelPendingHumanGates: (tabId) => this.sessions.cancelPendingHumanGates(tabId),
      setSessionModel: (tabId, model, thinkingLevel) =>
        this.sessions.setSwarmSessionModel(tabId, model, thinkingLevel),
      resolveModelChoice: async (model, thinkingLevel, _projectCwd, opts) => {
        const catalog = await readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() });
        return resolveSwarmModelChoice({
          selector: model,
          explicitThinkingLevel: thinkingLevel,
          allowEmbeddedLevel: opts?.allowEmbeddedLevel === true,
          catalog,
          favorites: this.registry.getFavorites(),
          reachable: async (selector) => (await resolveModelHold(selector)) === null,
        });
      },
      checkCheckoutDirty: async (projectCwd) => {
        try {
          return await readWorktreeDirty(projectCwd, projectCwd);
        } catch {
          return null;
        }
      },
      getHeadRef: async (projectCwd) => {
        const [baseRef, baseBranch] = await Promise.all([
          git(projectCwd, ["rev-parse", "HEAD"], { timeoutMs: 5_000 }).then(
            (out) => out.trim() || null,
            () => null,
          ),
          git(projectCwd, ["symbolic-ref", "--short", "HEAD"], { timeoutMs: 5_000 }).then(
            (out) => out.trim() || null,
            () => null,
          ),
        ]);
        return { baseRef, baseBranch };
      },
      landedFinishWorktree: (tabId, landedOn) =>
        this.sessions.landedFinishSwarmWorktree(tabId, landedOn),
      resolveRemotePlacement: (opts) => this.resolveRemoteSwarmPlacement(opts),
      spawnRemoteWorker: async (machineKey, req: NewRpcSpawnRequest, spawnOpts) => {
        // Carry model, thinkingLevel, and approvalMode directly in req.swarm so the remote host
        // applies them atomically at spawn before the initial brief runs (no post-spawn race).
        const machines = await this.fleetHosts.machines();
        const targetMachine = machines.find((m) => m.key === machineKey);
        let ephemeralProviderEnv: Record<string, string> | undefined;
        if (targetMachine !== undefined) {
          const keyPlan = this.sessionScheduler.resolveEphemeralProviderEnv(
            targetMachine,
            spawnOpts.model,
            null,
          );
          if (!keyPlan.ok) {
            throw new Error(keyPlan.reason);
          }
          ephemeralProviderEnv = keyPlan.env;
        }
        const enrichedReq: NewRpcSpawnRequest = req.swarm
          ? {
              ...req,
              ...(ephemeralProviderEnv !== undefined ? { ephemeralProviderEnv } : {}),
              swarm: {
                ...req.swarm,
                ...(spawnOpts.model !== null ? { model: spawnOpts.model } : {}),
                ...(spawnOpts.thinkingLevel !== null ? { thinkingLevel: spawnOpts.thinkingLevel } : {}),
                ...(spawnOpts.approvalMode !== null ? { approvalMode: spawnOpts.approvalMode } : {}),
              },
            }
          : {
              ...req,
              ...(ephemeralProviderEnv !== undefined ? { ephemeralProviderEnv } : {}),
            };
        return (await this.remoteInstances.request(machineKey, CH.spawnSession, [enrichedReq])) as { tabId: string };
      },
      resumeRemoteWorker: async (machineKey, tabId, initialCommands) => {
        await this.remoteInstances.request(machineKey, CH.swarmWorkerResume, [tabId, initialCommands]);
      },
      parkRemoteWorker: async (machineKey, tabId) =>
        (await this.remoteInstances.request(machineKey, CH.swarmWorkerPark, [tabId])) as boolean,
      settleRemoteMember: async (machineKey, tabId) => {
        await this.remoteInstances.request(machineKey, CH.settleSession, [tabId]);
        return true;
      },
      abortRemoteMember: (machineKey, tabId) => {
        this.remoteInstances.notify(machineKey, CH.rpcSend, [
          tabId,
          { id: `omp-ui-swarm-abort-${randomUUID()}`, type: "abort" },
        ]);
      },
      setRemoteSessionModel: async (machineKey, tabId, model, thinkingLevel) => {
        await this.remoteInstances.request(machineKey, CH.setSessionModel, [tabId, model, thinkingLevel]);
      },
      sendRemoteRpc: (machineKey, tabId, cmd) => {
        // Route remote /swarm worker wakes through dedicated authenticated CH.swarmWorkerSend
        // (never client CH.rpcSend, which structurally refuses /omp-ui-fleet-wake).
        void this.remoteInstances.request(machineKey, CH.swarmWorkerSend, [tabId, cmd]).catch(() => {});
      },
      pullRemoteWorkerBranch: async (tabId) => {
        const pulled = await this.sessionScheduler.pullBranch(tabId);
        return pulled.ok
          ? { ok: true, localBranch: pulled.localBranch }
          : { ok: false, reason: pulled.reason };
      },
      isMachineJoined: (machineKey) =>
        machineKey === LOCAL_MACHINE_KEY ||
        this.remoteInstances.summaries().some((r) => r.id === machineKey && r.status === "joined"),
      localInstanceId: () => this.registry.getSetting("instanceId"),
      broadcast: () => void this.broadcast(),
      emitEvent: (event) => this.send(CH.onSwarmEvent, event),
      notifySwarm: (payload) => this.notifier.notifySwarm(payload),
      clearSwarmNotification: (tabId) => this.notifier.clearSwarm(tabId),
    });
    this.planReviews = new PlanReviewManager({
      registryFile,
      isEnabled: () => this.registry.getSetting("planReviewLoopMode") !== "off",
      getMaxExchanges: () => this.registry.getSetting("planReviewLoopMaxExchanges"),
      getSessions: () => this.registry.sessions,
      getSession: (tabId) => this.registry.sessions.find((s) => s.tabId === tabId),
      updateSession: (tabId, patch) => this.registry.updateSession(tabId, patch),
      isLive: (tabId) => this.sessions.isLive(tabId),
      isTurnRunning: (tabId) => this.sessions.isTurnRunning(tabId),
      awaitingHumanAnswer: (tabId) => this.sessions.pendingAnswer(tabId),
      isSwarmActive: (tabId) => this.swarms.isActiveMember(tabId) !== null,
      getLaunchedCwd: (tabId) => this.sessions.launchedCwd(tabId),
      isWakeBridgeLoaded: (tabId) => this.sessions.isWakeBridgeLoaded(tabId),
      isWakeAlreadySent: (tabId, wakeId) => this.sessions.isWakeAlreadySent(tabId, wakeId),
      markWakeSent: (tabId, wakeId) => this.sessions.markWakeSent(tabId, wakeId),
      releaseCheckoutClaim: (tabId) => this.sessions.releaseCheckoutClaim(tabId),
      spawnBuilder: (opts) => this.sessions.spawnPlanReviewBuilder(opts),
      setPlanReviewRole: (tabId, role) => this.sessions.setPlanReviewHostToolRole(tabId, role),
      sendRpc: (tabId, cmd) => this.sessions.rpcSend(tabId, cmd),
      resumeTab: (tabId, initialCommands, opts) =>
        this.sessions.resumeForPlanReview(tabId, initialCommands, opts),
      relaunchTab: (tabId, initialCommands, opts) =>
        this.sessions.relaunchForPlanReview(tabId, initialCommands, opts),
      settleTab: (tabId, opts) => this.sessions.settleSession(tabId, opts),
      readSessionSummary: (tabId) => this.fleetSessionSummary(tabId),
      readSessionStatus: async (tabId) => {
        const rec = this.registry.sessions.find((s) => s.tabId === tabId);
        if (!rec || rec.sessionId === null) return null;
        const loc = await resolveSessionLocation(
          this.sessionsRoot,
          this.archiveRoot,
          rec.lineageDir,
          rec.sessionId,
        );
        if (loc.where !== "active") return null;
        try {
          const hydrated = await hydrateSessionFile(loc.filePath);
          return hydrated.status;
        } catch {
          return null;
        }
      },
      broadcast: () => void this.broadcast(),
      notifyAttention: (payload) => this.notifier.notifySwarm(payload),
    });
    // The node half of the fleet ladder (issue #901): the owner answers for
    // its own machine, so it shares the registry and log dir with everything else.
    this.fleetServer = new FleetServer({
      registry: this.registry,
      peers: this.fleetPeers,
      logDir: this.logDir,
      fleetWorkspacesRoot: this.fleetWorkspacesRoot,
      broadcast: () => void this.broadcast(),
      addProject: async (dir) => {
        await this.addProjectPath(dir);
      },
      installProviderKey: (envName, value) => this.providerKeys.setKey(envName, value),
      // Fleet remote version update: the member self-updates through this
      // machine's own updaters — Fleet never reimplements staging or applies.
      ompInstallPath: () => this.ompPath,
      onOmpApplied: () => this.refreshOmpPath(),
      appUpdateState: () => this.appUpdater.state,
      stageAppUpdate: () => this.appUpdater.stageForRemoteRequest(),
      armAppUpdateOnQuit: () => {
        if (this.appUpdater.state.status !== "downloaded" || !isAutoUpdateFormat(this.appUpdater.state.format)) return false;
        this.appUpdater.setInstallOnQuit(true);
        return true;
      },
      liveSessions: () => this.sessions.liveCount,
      pinned: () => ompPinActive(),
      deliverSend: (req) => this.sessions.fleetSend(req),
      deliverFinish: (req) => this.sessions.fleetFinish(req),
      deliverStop: (req) => this.sessions.fleetStop(req),
      deliverSettle: (req) => this.sessions.fleetSettle(req),
      // The member's terminal bytes reach its socket clients; sendToRenderers drops them for this window.
      sendToClients: (channel, args) => this.send(channel, ...args),
    });
    this.sessionHandoff = new SessionHandoff({
      registry: this.registry,
      sessions: this.sessions,
      fleetServer: this.fleetServer,
      remoteInstances: this.remoteInstances,
      fleetHosts: this.fleetHosts,
      transfers: this.transfers,
      sessionsRoot: this.sessionsRoot,
      worktreesRoot: this.worktreesRoot,
      ompPath: () => this.ompPath,
      ompVersion: () => (this.ompPath ? readInstalledOmpVersion(this.ompPath) : Promise.resolve(null)),
      registeredProjectPath: (projectPath) => this.registeredProjectPath(projectPath),
      registeredProjectOrWorktreePath: (cwd) => this.registeredProjectOrWorktreePath(cwd),
      markSessionMoved: (tabId, label) => this.markSessionMoved(tabId, label),
      packStartLocal: (tabId) => this.packStart(tabId),
      broadcast: () => this.broadcast(),
      emitProgress: (progress) => this.sendToRenderers(CH.onHandoffProgress, [progress]),
      refreshRemote: (instanceId) => this.remoteInstances.refresh(instanceId),
    });
    this.fleetTerminals = new FleetTerminalClient({
      remotes: () => this.remoteInstances.summaries(),
      request: (id, channel, args) => this.remoteInstances.request(id, channel, args),
      notify: (id, channel, args) => this.remoteInstances.notify(id, channel, args),
      requester: () => this.fleetHosts.requester("user", null),
      send: (channel, args) => this.send(channel, ...args),
      broadcast: () => void this.broadcast(),
    });
    this.fleetWake = new FleetWakeCoordinator({
      dir: path.join(path.dirname(registryFile), "fleet-wake"),
      instanceId: () => this.registry.getSetting("instanceId"),
      hasSession: (tabId) => this.registry.sessions.some((s) => s.tabId === tabId),
      summaryText: (machineKey, tabId) => this.fleetChildSummary(machineKey, tabId),
      flush: (tabId) => this.sessions.flushFleetWakes(tabId),
      log: (line) => appendMainLog(this.logDir, "main.log", line),
    });
    // Every registered project gets one gitdir watch (#498): a terminal
    // checkout, a commit, a branch made or deleted outside this app moves the
    // chip without a click or a focus change.
    this.headWatchers = new HeadWatcherHub({
      onChanged: (projectCwd) => {
        this.send(CH.onBranchChanged, projectCwd, null);
        this.notifySharedDiffChanged(projectCwd);
      },
    });
    // Startup hygiene (issue #262): a crash between `git worktree add` and
    // the registry write, or a lost registry, strands checkouts under the
    // worktrees root. The referenced snapshot is taken from the fully loaded
    // registry; any later spawn writes its record before creating observable
    // state, so a just-spawned checkout can never be swept. Fire-and-forget —
    // sweeping is hygiene, never load-bearing.
    const referencedWorktrees = new Set(
      this.registry.sessions
        .filter((s) => s.worktree)
        .map((s) => path.resolve(s.worktree!.path)),
    );
    // The audio device choices are persisted intent per role (issue #857):
    // another app may have moved the OS default since the last run, so every
    // start re-asserts each stored device. Best-effort — an unplugged or
    // gone device logs and leaves the OS default; never a dialog, never a
    // failed launch.
    for (const role of ["input", "output"] as const) {
      const stored = this.registry.getSetting(
        role === "input" ? "audioInputDevice" : "audioOutputDevice",
      );
      if (stored === null) continue;
      void applyAudioDevice(execPactlRunner(), stored, role).catch((err: unknown) => {
        console.warn(`[backend] audio ${role} device re-apply failed:`, err);
      });
    }
    void sweepOrphanWorktrees(this.worktreesRoot, referencedWorktrees)
      .then((removed) => {
        if (removed.length > 0) {
          console.log(`[backend] swept ${removed.length} orphan worktree checkout(s)`);
        }
      })
      .catch((err) => console.warn("[backend] worktree sweep failed:", err));
    // Ghost reconciliation (#1531-class): records whose referenced checkout is
    // gone while the volume is verifiably up clear their stale pointer at
    // startup, so the reclaim planners stop failing closed on a dead path.
    // Never deletes records — they own transcripts. Fire-and-forget hygiene.
    void reconcileGhostWorktrees(() => this.registry.sessions, {
      worktreesRoot: this.worktreesRoot,
      clear: async (tabId) => {
        this.registry.updateSession(tabId, { worktree: null });
      },
    })
      .then((cleared) => {
        if (cleared > 0) console.log(`[backend] cleared ${cleared} stale worktree pointer(s)`);
      })
      .catch((err) => console.warn("[backend] worktree reconciliation failed:", err));
    void sweepOrphanChatDirs(this.chatsRoot, (abs) =>
      this.registry.sessions.some((s) => s.chat && path.resolve(s.projectCwd) === abs),
    )
      .then((removed) => {
        if (removed.length > 0) console.log(`[backend] swept ${removed.length} orphan chat dir(s)`);
      })
      .catch((err) => console.warn("[backend] chat sweep failed:", err));
    void sweepOrphanFleetWorkspaces(this.fleetWorkspacesRoot, (abs) =>
      this.registry.sessions.some(
        (s) =>
          s.ephemeralWorkspace != null &&
          s.settledAtMs === null &&
          !s.ephemeralWorkspace.cleanedAt &&
          path.resolve(s.ephemeralWorkspace.workspacePath) === abs,
      ),
    )
      .then((removed) => {
        if (removed.length > 0) console.log(`[backend] swept ${removed.length} orphan fleet workspace(s)`);
      })
      .catch((err) => console.warn("[backend] fleet workspace sweep failed:", err));
    // Timed snooze (#979): a deadline that passed while the app was closed
    // wakes here, after every collaborator the broadcast reads exists.
    this.snoozeClock.sync();
    // Send at reset (#986): a held prompt that fell due while the app was
    // closed resumes its session now; later ones arm their timer.
    this.sessions.heldPrompts?.sync();
    // Scheduled prompts (#987): a fire missed while the app was closed runs
    // once now, with a late notice; later ones arm their timer.
    this.sessions.scheduledPrompts?.sync();
    // Routines (ADR-0100): a fire missed while the app was closed runs once
    // now, late; retention catches up. Both are no-ops while the gate is off.
    this.routines.boot();
    this.settledRetention = new SettledRetention({
      getRetentionDays: () => this.registry.getSetting("settledRetentionDays"),
      getGraceFloorMs: () => this.registry.getSetting("settledRetentionGraceFloorMs"),
      sessions: () => this.registry.sessions,
      isLive: (tabId) => this.sessions.isLive(tabId),
      isViewed: (tabId) => this.sessions.isViewed(tabId),
      awaitingHumanAnswer: (tabId) => this.sessions.pendingAnswer(tabId),
      reclaimMergedWorktree: (tabId) => this.sessions.reclaimMergedWorktree(tabId),
      deleteSession: (tabId) => this.sessions.deleteSession(tabId, false, { requireCleanWorktree: true }),
    });
    this.settledRetention.start();
    this.tempSweep = new TempSweep({
      hostId: this.registry.getSetting("instanceId"),
      isRetainedLineage: (lineageDir) => this.sessions.isTempLineageRetained(lineageDir),
      onSwept: (res) => {
        const total =
          res.removedSessionDirs.length +
          res.removedScratchFiles.length +
          res.removedLeftovers.length;
        if (total > 0) {
          console.log(
            `[backend] temp sweep removed ${res.removedSessionDirs.length} session dir(s), ` +
              `${res.removedScratchFiles.length} scratch file(s), ${res.removedLeftovers.length} leftover(s)`,
          );
        }
      },
    });
    this.tempSweep.start();
    this.swarms.loadFromDisk();
    this.planReviews.loadFromDisk();
    // Pull request links (#985): one gh call per repository, now and on a
    // focus-dependent cadence. Never throws; a missing or logged-out gh only logs.
    this.pullRequests.start();
    this.usageTelemetry.start();
    this.diskMemoSweepTimer = setInterval(() => {
      this.invalidateDiskMemo();
    }, STATE_SWEEP_MS);
    this.diskMemoSweepTimer.unref?.();
  }

  /** Read the window's real page devicePixelRatio; screen.scaleFactor lies under Wayland fractional scaling (#557). */
  private probePanePageDpr(): void {
    if (this.win.isDestroyed()) return;
    void this.win.webContents
      .executeJavaScript("window.devicePixelRatio", true)
      .then((v) => {
        if (typeof v === "number" && Number.isFinite(v) && v > 0) this.panePageDpr = v;
      })
      .catch(() => {});
  }

  get liveCount(): number {
    return this.sessions.liveCount;
  }


  /**
   * Re-resolves the omp binary after an install/update so the fresh managed
   * copy (which ranks above PATH) is picked up without an app restart.
   */
  refreshOmpPath(): void {
    this.ompPath = resolveOmpBinary();
  }

  // Resolved lazily at every use — the XDG branch is existence-gated and can
  // flip while the app runs.
  private get sessionsRoot(): string {
    return getSessionsRoot();
  }

  private get archiveRoot(): string {
    return getArchiveRoot(this.sessionsRoot);
  }

  private statsOverview(query: StatsQuery): Promise<StatsOverview> {
    let source: StatsSourceInfo;
    try {
      source = resolveStatsSource({ env: process.env, cwd: this.statsCwd });
    } catch (error) {
      return Promise.resolve(emptyStatsOverview(
        query,
        null,
        error instanceof Error ? error.message : "Invalid Stats source",
        "invalid-source",
      ));
    }
    const ownedSessionsRoot = this.sessionsRoot;
    return readStatsOverview(query, {
      source,
      projects: this.registry.projects,
      sessions: this.registry.sessions,
      ownedSessionsRoot,
      ownedArchiveRoot: getArchiveRoot(ownedSessionsRoot),
    });
  }
  /** Hourly closed-hour snapshots only; reuse the host's single OMP Stats writer. */
  private telemetryModels(since: number, until: number): Promise<TelemetryModelUsageRow[] | null> {
    const sessions = this.registry.sessions;
    if (sessions.length === 0) return Promise.resolve([]);
    const status = this.statsCollector.status();
    if (!status.source || status.lastSuccessfulSyncAt === null || status.lastSuccessfulSyncAt < until) {
      this.statsCollector.start("if-stale");
      return Promise.resolve(null);
    }
    const ownedSessionsRoot = this.sessionsRoot;
    return readTelemetryModelUsage({
      source: status.source,
      projects: this.registry.projects,
      sessions,
      ownedSessionsRoot,
      ownedArchiveRoot: getArchiveRoot(ownedSessionsRoot),
    }, since, until);
  }


  /** The roots a vault may never be or sit inside (#758); userData is the registry's folder, as in SessionManager's guard. */
  private vaultRootGuard(): RootGuard {
    return {
      home: os.homedir(),
      userData: path.dirname(this.registryFile),
      agentDir: getOmpAgentDir(),
      sessionsRoot: this.sessionsRoot,
      archiveRoot: this.archiveRoot,
    };
  }

  /** Protected host/agent data roots that Editor pane writes never modify (#1693). */
  private editorForbiddenWriteRoots(): string[] {
    return Array.from(
      new Set([
        path.dirname(this.registryFile),
        getOmpAgentDir(),
        getOmpDataRoot(),
        path.dirname(getMarketplacesRegistryPath()),
        this.sessionsRoot,
        this.archiveRoot,
      ]),
    );
  }

  /** Whether the OS has an obsidian:// handler; false when Electron cannot say. */
  private obsidianUriHandler(): boolean {
    try {
      return app.getApplicationNameForProtocol("obsidian://") !== "";
    } catch {
      return false;
    }
  }

  private detectVaults(): Promise<VaultDetection> {
    return detectVaults(this.registry.getSetting("vaultRegistry"), {
      env: process.env,
      platform: process.platform,
      home: os.homedir(),
      guard: this.vaultRootGuard(),
      uriHandler: this.obsidianUriHandler(),
    });
  }

  private readonly sinks = new Set<(channel: string, args: unknown[]) => void>();
  /** The desktop-window mirror's identity inside `sinks` — the remote-state
   * publisher sends the local window the full state and skips it when fanning
   * out the token-stripped copy (security review, finding 3). */
  private rendererSink: ((channel: string, args: unknown[]) => void) | null = null;

  /** Registers an extra event mirror (the remote server). Returns its unsubscribe. */
  addSink(sink: (channel: string, args: unknown[]) => void): () => void {
    this.sinks.add(sink);
    return () => this.sinks.delete(sink);
  }

  private send(channel: string, ...args: unknown[]): void {
    for (const sink of this.sinks) sink(channel, args);
  }

  /**
   * Tells open renderers the GPU process disappeared (performance plan
   * Phase 4). The child-process-gone handler in main/index.ts owns the when;
   * this is the only bridge, so the log stays the record and the UI can show
   * an honest notice where a log line cannot reach anyone.
   */
  notifyGpuCrashed(detail: string): void {
    this.send(CH.onGpuProcessCrashed, detail);
  }

  /**
   * Delivers an event to this app's Electron window(s) only — never into
   * `sinks`, so an event converted here can not re-enter a socket relay and
   * loop across a mutual join (#498).
   */
  private sendToRenderers(channel: string, args: unknown[]): void {
    if (channel === CH.onBrowserPaneFrame) {
      const [tabId, frame] = args;
      if (typeof tabId === "string" && frame instanceof Uint8Array) this.desktopPaneStream.offer(tabId, frame);
      return;
    }
    if (channel === CH.onDevicePaneFrame) {
      const [tabId, frame] = args;
      if (typeof tabId === "string" && frame instanceof Uint8Array) this.desktopDeviceStream.offer(tabId, frame);
      return;
    }
    // A member's fleet terminal bytes are for the dispatcher across the join (#991), never this window.
    if (channel === FLEET_MEMBER_TERMINAL_DATA || channel === FLEET_MEMBER_TERMINAL_EXIT) return;
    // Cross-host swarm worker tool calls ride WS to the coordinator, never this window.
    if (channel === SWARM_WORKER_TOOL_CALL_EVENT) return;
    if (this.win.isDestroyed()) return;
    const wc = this.win.webContents;
    // A crashed renderer is not "destroyed" — sending into it throws
    // "Render frame was disposed …" once per frame until the app is killed
    // (issue #183).
    if (wc.isDestroyed() || wc.isCrashed()) return;
    try {
      wc.send(channel, ...args);
    } catch (err) {
      this.noteSinkFailure(err);
    }
  }

  private sinkFailureLastLog = 0;

  /** Rate-limited warn for window-sink failures — a dead renderer must not spam. */
  private noteSinkFailure(err: unknown): void {
    const now = Date.now();
    if (now - this.sinkFailureLastLog < 60_000) return;
    this.sinkFailureLastLog = now;
    console.warn(
      `[backend] window sink send failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }


  /** Assembles the collector's view of this app from state the class already owns. */
  private async diagnosticsOptions(
    req: DiagnosticsExportRequest,
  ): Promise<DiagnosticsOptions> {
    const sessions = this.registry.sessions;
    return {
      ...req,
      settings: this.registry.settingsSnapshot(),
      projects: this.registry.projects,
      sessions,
      liveTabIds: sessions.filter((s) => this.sessions.isLive(s.tabId)).map((s) => s.tabId),
      breadcrumbs: this.breadcrumbs.entries(),
      browserPanes: this.sessions.browserPaneDiagnostics(),
      devicePanes: this.sessions.devicePaneDiagnostics(),
      knowledgeVault: knowledgeVaultDiagnostics(
        this.registry.getSetting("vaultRegistry"),
        await this.detectVaults(),
        this.sessions.vaultCallCounts(),
      ),
      routines: this.routines.diagnostics(),
      facts: {
        appVersion: app.getVersion(),
        ompVersion: this.ompPath ? await readInstalledOmpVersion(this.ompPath) : null,
        ompPath: this.ompPath,
        electronVersion: process.versions.electron ?? null,
        nodeVersion: process.version,
        chromeVersion: process.versions.chrome ?? null,
        packaged: app.isPackaged,
        packageFormat: detectPackageFormat(),
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        totalMemBytes: os.totalmem(),
        freeMemBytes: os.freemem(),
        cpuModels: os.cpus().map((cpu) => cpu.model),
        sessionsRoot: this.sessionsRoot,
        archiveRoot: this.archiveRoot,
        agentDir: getOmpAgentDir(),
        registryFile: this.registryFile,
        logDir: this.logDir,
        windowStateFile: windowStatePath(app.getPath("userData")),
      },
    };
  }

  /** One in-flight export at a time; the renderer's busy state has the same guard as a backstop. */
  private async exportDiagnostics(req: DiagnosticsExportRequest): Promise<DiagnosticsExportResult> {
    if (this.exportInFlight) throw new Error("diagnostic export already in progress");
    this.exportInFlight = true;
    try {
      return await collectDiagnosticsBundle(await this.diagnosticsOptions(req));
    } finally {
      this.exportInFlight = false;
    }
  }
  /**
   * The call-time authoring gate: the tool roster is only recomputed on rpc
   * launch, so a Persistent Agents flip (or a privacy change) after launch
   * must still refuse every `omp-ui_agents_*` call here.
   */
  private agentsAuthoringGate(tabId: string): boolean {
    if (this.registry.getSetting("persistentAgentsEnabled") !== true || !this.agents.isReady()) return false;
    return isAgentAuthoringSessionEligible(this.registry.findSession(tabId));
  }

  private async agentToolUpdate(tabId: string, args: AgentToolUpdateArgs): Promise<AgentToolUpdateOutcome> {
    if (!this.agentsAuthoringGate(tabId)) return { ok: false, error: "Persistent Agents is disabled on this host" };
    return this.agents.updateForAgentTool(args);
  }

  private async agentToolList(tabId: string, args: AgentToolListArgs): Promise<AgentToolListEntry[]> {
    if (!this.agentsAuthoringGate(tabId)) throw new Error("Persistent Agents is disabled on this host");
    return this.agents.listForAgentTool(args);
  }

  /**
   * The `omp-ui_agents_propose_create` answerer's staging step: re-check the
   * gate and owner at call time (the roster can lag a setting flip), reject
   * secret-shaped text, stage the draft in the SessionManager's RAM registry,
   * and broadcast it to this app's renderers. Never writes SQLite.
   */
  private async stageAgentProposal(
    tabId: string,
    args: AgentToolCreateArgs,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.agentsAuthoringGate(tabId)) {
      return { ok: false, error: "Persistent Agents is disabled on this host" };
    }
    if (args.promoteSessionId !== undefined) {
      const callerSessionId = this.registry.findSession(tabId)?.sessionId ?? null;
      if (callerSessionId === null || args.promoteSessionId !== callerSessionId) {
        return { ok: false, error: "promoteSessionId must match the calling session" };
      }
    }
    const timeZone = args.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";
    const draft: AgentProposalDraft = {
      hostId: this.registry.getSetting("instanceId"),
      name: args.name,
      purpose: args.purpose,
      instructions: args.instructions,
      avatar: args.avatar,
      modelId: args.modelId,
      thinkingLevel: args.thinkingLevel,
      timeZone,
      promoteSessionId: args.promoteSessionId ?? null,
      proposedAtMs: Date.now(),
    };
    const payload = JSON.stringify(draft);
    if (hasSecretPayload(payload)) {
      return { ok: false, error: "Use credential references only" };
    }
    this.sessions.stageAgentProposal(tabId, draft);
    this.sendToRenderers(CH.onAgentsProposal, [tabId, draft]);
    return { ok: true };
  }

  /**
   * Electron IPC and remote WebSocket share the channel table, with desktop-only
   * consent changes explicitly refused for remote clients.
   */
  handlers(scope: "desktop" | "remote" = "desktop"): ChannelTable {
    // IPC validates the root frame; the socket must carry a human credential, not a Fleet pairing.
    // Resolve per request, never when the transport caches this table.
    const agentOperator = () => {
      const auth = currentRemoteAuth();
      if (auth?.kind === "peer" || (scope === "remote" && auth?.kind !== "shared")) {
        throw new Error("Authenticated operator required");
      }
      return { kind: "operator", id: "operator" } as const;
    };
    const table = {
      request: {
        [CH.getState]: () => this.buildState(),
        [CH.addProject]: async (raw: string) => this.addProjectPath(await resolveProjectPath(raw)),
        [CH.browseDirectories]: (partialPath: string) => browseDirectories(partialPath),
        [CH.removeProject]: async (projectPath: string) => {
          if (this.sessions.hasLiveInProject(projectPath)) {
            throw new Error("project has live sessions — settle them first");
          }
          const lineages = new Set<string>();
          for (const session of this.registry.sessions) {
            if (session.projectCwd !== projectPath || lineages.has(session.lineageDir)) continue;
            this.artifacts.dropDraftsForLineage(path.resolve(this.sessionsRoot, session.lineageDir));
            lineages.add(session.lineageDir);
          }
          this.sessions.stopProjectWatchers(projectPath);
          this.headWatchers.stop(projectPath);
          const sessions = this.registry.sessions;
          const checkouts = sessions.flatMap((session) =>
            session.projectCwd === projectPath && session.worktree !== null
              ? [{ projectCwd: projectPath, worktree: session.worktree }]
              : [],
          );
          await reclaimCheckouts(checkouts, {
            worktreesRoot: this.worktreesRoot,
            survivingSessions: sessions.filter((session) => session.projectCwd !== projectPath),
            warn: (message, error) =>
              error === undefined
                ? console.warn(`[backend] ${message}`)
                : console.warn(`[backend] ${message}`, error),
          });
          this.registry.removeProject(projectPath);
          await this.broadcast();
        },
        [CH.setProjectDefaultModel]: async (projectPath: string, model: string | null) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectDefaultModel(projectPath, model?.trim() || null);
          void this.broadcast();
        },
        [CH.setProjectDefaultAdvisorModel]: async (projectPath: string, model: string | null) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectDefaultAdvisorModel(projectPath, model?.trim() || null);
          void this.broadcast();
        },
        [CH.setProjectBrowserClock]: async (projectPath: string, on: boolean) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectBrowserClock(projectPath, on);
          void this.broadcast();
        },
        [CH.setProjectWorkspacePolicy]: async (projectPath: string, policy: WorkspacePolicy | null) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectWorkspacePolicy(projectPath, policy);
          void this.broadcast();
        },
        [CH.setProjectMcpServerOverride]: async (
          projectPath: string,
          name: string,
          pref: ProjectMcpPreference,
        ) => {
          this.registeredProjectPath(projectPath);
          if (!isValidMcpServerName(name)) {
            throw new Error(`Invalid MCP server name: ${JSON.stringify(name)}`);
          }
          this.registry.setProjectMcpServerOverride(projectPath, name, pref);
          this.routines.clearCatalogCache();
          void this.broadcast();
        },
        [CH.setProjectHostToolOverride]: async (projectPath: string, group, pref) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectHostToolOverride(projectPath, group, pref);
          void this.broadcast();
        },
        [CH.setChatHostToolOverride]: async (group, pref) => {
          this.registry.setChatHostToolOverride(group, pref);
          void this.broadcast();
        },
        [CH.setProjectLastFinishOutcome]: async (
          projectPath: string,
          outcome: FinishOutcome | null,
        ) => {
          this.registeredProjectPath(projectPath);
          this.registry.setProjectLastFinishOutcome(projectPath, outcome);
          void this.broadcast();
        },
        [CH.setProjectWorktreeSetup]: async (
          projectPath: string,
          setup: ProjectWorktreeSetup | null,
        ) => {
          this.registeredProjectPath(projectPath);
          if (this.registry.setProjectWorktreeSetup(projectPath, setup)) void this.broadcast();
        },
        [CH.setProjectSwarmModels]: async (
          projectPath: string,
          models: SwarmRoleModels | null,
        ) => {
          this.registeredProjectPath(projectPath);
          if (this.registry.setProjectSwarmModels(projectPath, models)) void this.broadcast();
        },
        [CH.setProjectKnowledgeHome]: async (projectPath: string, home: KnowledgeHome | null) => {
          this.registeredProjectPath(projectPath);
          if (this.registry.setProjectKnowledgeHome(projectPath, home)) void this.broadcast();
        },
        [CH.setProjectIcon]: (projectPath: string, req: ProjectIconRequest) => this.setProjectIcon(projectPath, req),
        [CH.getProjectSubagentModels]: (projectCwd: string): ProjectSubagentModelsResult => {
          this.registeredSessionCwd(projectCwd);
          const layer = readProjectConfigMap(projectCwd, ["task", "agentModelOverrides"]);
          return { map: layer.shape === "map" ? layer.value : {}, layer };
        },
        [CH.setProjectSubagentModel]: async (projectCwd: string, agent: string, value: string | null) => {
          this.registeredProjectPath(projectCwd);
          // The writer quotes on emit, but a name/selector outside the grammar
          // could never match omp's resolution — refuse before touching the file.
          if (!isSafeAgentName(agent)) throw new Error(`refusing unsafe agent name: ${agent}`);
          if (value !== null && !isSafeSelector(value)) {
            throw new Error(`refusing unsafe model selector: ${value}`);
          }
          await setProjectConfigMapEntry(projectCwd, ["task", "agentModelOverrides"], agent, value);
        },
        [CH.getProjectMaxConcurrency]: (projectCwd: string): ProjectScalarResult => {
          this.registeredProjectPath(projectCwd);
          const layer = readProjectConfigValue(projectCwd, ["task", "maxConcurrency"]);
          return { value: layer.shape === "value" ? layer.value : undefined, layer };
        },
        [CH.setProjectMaxConcurrency]: async (projectCwd: string, value: number | null) => {
          this.registeredProjectPath(projectCwd);
          // The writer emits numbers bare, but a cap omp could never honor —
          // zero, a fraction, NaN — would hang or starve every spawn. Refuse
          // before touching the file, same stance as the agent-name guard.
          if (value !== null && (!Number.isInteger(value) || value < 1)) {
            throw new Error(`refusing invalid maxConcurrency: ${value}`);
          }
          await setProjectConfigValue(projectCwd, ["task", "maxConcurrency"], value);
        },
        [CH.getProjectSpendCaps]: (projectCwd: string): ProjectSpendCapsResult => {
          this.registeredProjectPath(projectCwd);
          const read = (key: SpendCapKey): ProjectScalarResult => {
            const layer = readProjectConfigValue(projectCwd, ["session", key]);
            return { value: layer.shape === "value" ? layer.value : undefined, layer };
          };
          return { warnCost: read("warnCost"), maxCost: read("maxCost") };
        },
        [CH.setProjectSpendCap]: async (projectCwd: string, key: SpendCapKey, value: number | null) => {
          this.registeredProjectPath(projectCwd);
          // The project file bypasses omp's own validator ("expected a
          // positive USD amount"), so refuse what omp would reject before
          // touching the file — the maxConcurrency guard's stance.
          if (value !== null && !(Number.isFinite(value) && value > 0)) {
            throw new Error(`refusing invalid session.${key}: ${value}`);
          }
          await setProjectConfigValue(projectCwd, ["session", key], value);
        },
        [CH.getProjectApprovalMode]: (projectCwd: string): ProjectScalarResult => {
          this.registeredProjectPath(projectCwd);
          const layer = readProjectConfigValue(projectCwd, ["tools", "approvalMode"]);
          return { value: layer.shape === "value" ? layer.value : undefined, layer };
        },
        [CH.setProjectApprovalMode]: async (projectCwd: string, value: ApprovalMode | null) => {
          this.registeredProjectPath(projectCwd);
          // A free-text value would make omp resolve the tier to yolo (no
          // approvals at all) — refuse before touching the file, same stance
          // as the maxConcurrency guard (issue #681, #950).
          if (value !== null && !isApprovalMode(value)) {
            throw new Error(`refusing invalid approvalMode: ${value}`);
          }
          await setProjectConfigValue(projectCwd, ["tools", "approvalMode"], value);
        },
        ...registerSettingsHandlers({
          registry: this.registry,
          broadcast: () => this.broadcast(),
          supportedCompactionMethods: async () =>
            (await readOmpCompactionMethods({ ompPath: this.ompPath, projectCwd: null }))
              .supported,
          onAppUpdateTrainChanged: () => this.appUpdater.onTrainChanged(),
          seedCouncilRoster: () => this.seedCouncilRosterIfUnset(),
          onTelemetryChanged: () => this.usageTelemetry.syncConsent(),
          onArtifactLibraryChanged: (enabled) => {
            this.artifacts.setEnabled(enabled);
            void this.sessions.syncArtifactHostTools(enabled).catch(error =>
              console.warn("[artifacts] host tool reconciliation failed:", error));
          },
          onRoutinesEnabledChanged: (enabled) => {
            this.routines.onEnabledChanged(enabled);
            this.agents.routinesChanged();
          },
          onNativeSharingEnabledChanged: async (on) => {
            if (this.#nativeShareTransitionInFlight) {
              throw new Error("Another Multiplayer state change is already in progress.");
            }
            this.#nativeShareTransitionInFlight = true;
            try {
              if (!on) {
                let firstError: unknown = null;
                try {
                  this.nativeShare.pauseSharing();
                } catch (err) {
                  firstError ??= err;
                }
                try {
                  this.sharedSketches.flush();
                } catch (err) {
                  firstError ??= err;
                }
                try {
                  await this.managedShare.stop();
                } catch (err) {
                  firstError ??= err;
                }
                if (firstError !== null) {
                  console.error(
                    `[native-share] pause cleanup error: ${firstError instanceof Error ? firstError.message : String(firstError)}`,
                  );
                  throw firstError;
                }
              } else {
                this.nativeShare.resumeAll();
              }
            } finally {
              this.#nativeShareTransitionInFlight = false;
            }
          },
          desktopNativeSharing: () => {
            if (scope !== "desktop" || currentRemoteAuth() !== null) {
              throw new Error("Native session sharing can only be changed in the desktop app.");
            }
          },
          desktopAgents: () => {
            if (scope !== "desktop" || currentRemoteAuth() !== null) {
              throw new Error("Persistent Agents can only be changed in the desktop app.");
            }
            if (this.agentDrain) throw new Error("Agent owner closed");
            return this.agents;
          },
          onAgentsDisabled: () => this.sessions.clearAgentTracking(),
          onSwarmEnabledChanged: (enabled) => this.swarms.onEnabledChanged(enabled),
          onRoutineSpendDefaultsChanged: () => this.routines.publish(),
          onMcpPreferencesChanged: () => this.routines.clearCatalogCache(),
          onSettledRetentionDaysChanged: (days) => {
            if (days !== null) void this.settledRetention.prune();
          },
          themes: this.storedThemeDeps,
          themeRepositories: this.themeRepositories,
        }),
        ...registerCustomizationsHandlers(this.customizations),
        ...(scope === "remote" ? {
          [CH.setTelemetryThemesEnabled]: () => {
            throw new Error("Theme usage sharing can only be changed in the desktop app.");
          },
          [CH.setSecretAgentAccess]: () => {
            throw new Error("Session secret access can only be changed in the desktop app.");
          },
          [CH.setEditorAllowOutsideProject]: () => {
            throw new Error("Editor outside-project access can only be changed in the desktop app.");
          },
          // Directory browsing lists any absolute path on this host; only the
          // desktop app's own root frame may call it (finding 3). A remote
          // web client never needs it: its project picker runs on the owner.
          [CH.browseDirectories]: () => {
            throw new Error("Directory browsing is only available in the desktop app.");
          },
          [CH.customizationsInstallMcp]: (req) => {
            if (
              (req.env && Object.keys(req.env).length > 0) ||
              (req.headers && Object.keys(req.headers).length > 0)
            ) {
              throw new Error("Installing an MCP server with credentials is only available in the desktop app.");
            }
            return this.customizations.installMcp(req);
          },
        } : {}),
        ...registerArtifactHandlers(this.artifacts, {
          onRefreshPrepared: async (tabId) => {
            await this.sessions.enableArtifactCaptureHostTool(tabId);
          },
        }),
        // Human-only save exports: the stored bytes go straight to a chosen path at 0600; large payloads never ride renderer strings. Cancel reports null.
        [CH.artifactSavePart]: async (request: ArtifactSavePartRequest): Promise<string | null> => {
          const name = sanitizeExportName(this.artifacts.datasetName(request));
          const result = await dialog.showSaveDialog(this.win, { defaultPath: `${name}.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
          if (result.canceled || !result.filePath) return null;
          await fs.promises.writeFile(result.filePath, Buffer.from(this.artifacts.datasetBytes(request), "utf8"), { mode: 0o600 });
          return result.filePath;
        },
        [CH.artifactExportHtmlSource]: async (request: ArtifactExportHtmlSourceRequest): Promise<string | null> => {
          const source = this.artifacts.htmlSource(request);
          const result = await dialog.showSaveDialog(this.win, { defaultPath: `${sanitizeExportName(source.name)}.html`, filters: [{ name: "HTML", extensions: ["html"] }] });
          if (result.canceled || !result.filePath) return null;
          await fs.promises.writeFile(result.filePath, Buffer.from(source.html, "utf8"), { mode: 0o600 });
          return result.filePath;
        },
        [CH.artifactExportOpenUiSource]: async (request: ArtifactExportOpenUiSourceRequest): Promise<string | null> => {
          const source = this.artifacts.openUiSource(request);
          const result = await dialog.showSaveDialog(this.win, { defaultPath: `${sanitizeExportName(source.name)}.openui`, filters: [{ name: "OpenUI", extensions: ["openui", "txt"] }] });
          if (result.canceled || !result.filePath) return null;
          await fs.promises.writeFile(result.filePath, Buffer.from(source.ui, "utf8"), { mode: 0o600 });
          return result.filePath;
        },
        ...registerVaultHandlers({
          registry: this.registry,
          broadcast: () => this.broadcast(),
          guard: () => this.vaultRootGuard(),
          detect: () => this.detectVaults(),
          obsidianList: () => findObsidianList(process.env, process.platform, os.homedir()),
          // system-open's openExternal: detached xdg-open with stdio ignored on Linux (#750), shell.openExternal elsewhere.
          open: (uri) => openExternal(uri),
        }),
        ...registerSttHandlers({
          registry: this.registry,
          ompPath: this.ompPath,
          providerKeyValue: (envName) => this.providerKeys.rolloutValue(envName),
        }),
        ...registerAudioHandlers({
          registry: this.registry,
          broadcast: () => this.broadcast(),
        }),
        ...registerLiveAudioHandlers({
          registry: this.registry,
          getSessionsRoot: () => this.sessionsRoot,
        }),
        ...registerLiveTranscriptHandlers({
          registry: this.registry,
          getSessionsRoot: () => this.sessionsRoot,
        }),
        // The appUpdateDismiss/ompUpdateDismiss channels only ever set a dismissal;
        // re-arming a dismissed card from Settings needs its own pair.
        [CH.clearDismissedAppUpdate]: async () => {
          this.registry.setSetting("dismissedAppUpdateVersion", null);
          void this.broadcast();
        },
        [CH.clearDismissedOmpUpdate]: async () => {
          this.registry.setSetting("dismissedOmpUpdateVersion", null);
          void this.broadcast();
        },
        [CH.toggleFavorite]: async (key: string) => {
          this.registry.toggleFavorite(key);
          await this.broadcast();
        },
        [CH.setSessionModel]: (tabId: string, model: string | null, thinkingLevel: string | null) => {
          // #932: while held, the renderer's state echoes report omp's fallback
          // model; persisting one would replace the pin the next spawn retries.
          // A real pick lifts the hold before its own write arrives.
          if (this.sessions.modelHold(tabId) !== null) return;
          if (this.registry.setSessionModel(tabId, model, thinkingLevel)) {
            this.sessions.syncModelOverlay(tabId);
          }
          void this.broadcast();
        },
        [CH.setSessionAutoTitled]: (tabId: string, autoTitled: boolean) => {
          this.registry.updateSession(tabId, { autoTitled });
          void this.broadcast();
        },
        // First-title ownership (issue #1090): one atomic claim per tab that
        // every first-title dispatch route must win before dispatching; the
        // session manager also releases it on process exit and delete.
        [CH.claimFirstTitle]: (tabId: string) => this.sessions.claimFirstTitle(tabId),
        [CH.setSessionSnoozed]: async (tabId: string, snoozed: boolean, untilMs?: number | null) => {
          this.registry.updateSession(tabId, {
            snoozed,
            snoozedUntilMs: snoozed ? (untilMs ?? null) : null,
            reminderAtMs: null,
            ...(snoozed ? { settledAtMs: null } : {}),
          });
          this.notifier.clearSnooze(tabId);
          // Re-arms for the new deadline; a deadline already past wakes now.
          this.snoozeClock.sync();
          const stillSnoozed = this.registry.sessions.find((s) => s.tabId === tabId)?.snoozed === true;
          if (snoozed && stillSnoozed) {
            this.sessions.requestSnoozePark(tabId);
          } else {
            await this.sessions.cancelSnoozePark(tabId);
          }
          void this.broadcast();
        },
        [CH.setSessionPinned]: async (tabId: string, pinned: boolean) => {
          // Pin time orders the Pinned group (issue #981): this host's clock
          // stamps it, and re-pinning keeps the first stamp so the row holds its place.
          // Pinning a snoozed row clears snooze so the latest gesture wins (#1323).
          const record = this.registry.sessions.find((s) => s.tabId === tabId);
          if (record === undefined) return;
          const clearSnooze = pinned && record.snoozed;
          this.registry.updateSession(tabId, {
            pinnedAtMs: pinned ? (record.pinnedAtMs ?? Date.now()) : null,
            ...(clearSnooze ? { snoozed: false, snoozedUntilMs: null } : {}),
          });
          if (clearSnooze) {
            this.snoozeClock.sync();
            await this.sessions.cancelSnoozePark(tabId);
          }
          void this.broadcast();
        },
        [CH.setSessionAutoSettleOnMerge]: (tabId: string, on: boolean | null) => {
          // Applies to the next merge: a session whose PRs already merged stays as it is.
          this.registry.updateSession(tabId, { autoSettleOnMerge: on });
          void this.broadcast();
        },
        [CH.refreshPullRequests]: () => this.pullRequests.poll(),
        [CH.holdPrompt]: (tabId: string, req: HeldPromptRequest) => this.sessions.heldPrompts.hold(tabId, req),
        [CH.cancelHeldPrompt]: (tabId: string) => this.sessions.heldPrompts.cancel(tabId),
        [CH.sendHeldPromptNow]: (tabId: string) => this.sessions.heldPrompts.sendNow(tabId),
        [CH.setScheduledPrompt]: (tabId: string, req: ScheduledPromptRequest) => this.sessions.scheduledPrompts.set(tabId, req),
        [CH.clearScheduledPrompt]: (tabId: string) => this.sessions.scheduledPrompts.clear(tabId),
        [CH.runScheduledPromptNow]: (tabId: string) => this.sessions.scheduledPrompts.runNow(tabId),
        [CH.setSessionSubagentModels]: (tabId: string, map: SubagentModelMap | null) =>
          this.sessions.setSessionSubagentModels(tabId, map),
        [CH.spawnSession]: (req: SpawnRequest) => {
          // Rung-2 gate (issue #901): a fleet-provenanced spawn arriving from
          // another instance needs dispatch access here. Local dispatches call
          // sessions.spawn directly and never pass through this gate.
          const provenance = req.fleet;
          if (provenance !== undefined && provenance.requestedBy.instanceId !== this.registry.getSetting("instanceId")) {
            const gate = this.fleetServer.check(provenance.requestedBy, "dispatch");
            if (!gate.ok) throw new Error(`fleet access refused — ${gate.reason}`);
          }
          return this.sessions.spawn(req);
        },
        [CH.hibernatePlanSource]: (sourceTabId: string, implementationTabId: string) =>
          this.sessions.hibernatePlanSource(sourceTabId, implementationTabId),
        [CH.settleSession]: (tabId: string) =>
          this.routineLifecycle?.isActiveRun(tabId)
            ? this.routineLifecycle.stopRun(tabId)
            : this.sessions.settleSession(tabId),
        [CH.unsettleSession]: (tabId: string) => {
          this.registry.updateSession(tabId, { settledAtMs: null });
          void this.broadcast();
        },
        [CH.switchMode]: (tabId: string, mode: SessionMode) =>
          this.sessions.switchMode(tabId, mode),
        [CH.deleteSessionPreview]: (tabId: string) =>
          this.sessions.deleteSessionPreview(tabId),
        [CH.deleteSession]: (tabId: string, cascade: boolean) =>
          this.sessions.deleteSession(tabId, cascade),
        [CH.forkSession]: (tabId: string) => this.sessions.forkSession(tabId),
        // A session reference (issue #984) names this host: the path exists only here.
        [CH.sessionReference]: async (tabId: string) => {
          const record = this.registry.sessions.find((s) => s.tabId === tabId);
          if (!record || record.sessionId === null) return null;
          const path = await this.sessions.transcriptPath(tabId);
          if (path === null) return null;
          return {
            sessionId: record.sessionId,
            title: record.cachedTitle?.trim() || "New session",
            machine: this.fleetLabel,
            path,
          };
        },
        [CH.convertToWorktree]: (
          tabId: string,
          branch: string,
          baseRef: string | null,
          baseBranch: string | null,
          mode?: "mint" | "checkout",
        ) => this.sessions.convertToWorktree(tabId, branch, baseRef, baseBranch, mode),
        [CH.reserveCheckout]: (tabId: string) => this.sessions.reserveCheckout(tabId),
        [CH.releaseWorktree]: (tabId: string, opts: WorktreeReleaseOptions) =>
          this.sessions.releaseWorktree(tabId, opts),
        [CH.syncWorktree]: (tabId: string, source: string) =>
          this.sessions.syncWorktree(tabId, source),
        [CH.listDiscardedChanges]: (tabId: string) =>
          this.sessions.listDiscardedChanges(tabId),
        [CH.applyDiscardedChange]: (tabId: string, commit: string) =>
          this.sessions.applyDiscardedChange(tabId, commit),
        [CH.renameWorktreeBranch]: (tabId: string, newName: string) =>
          this.sessions.renameWorktreeBranch(tabId, newName),
        [CH.setSessionAdvisor]: (
          tabId: string,
          advisor: boolean,
          advisorModel: string | null,
        ) => this.sessions.setSessionAdvisor(tabId, advisor, advisorModel),
        [CH.setSessionApprovalMode]: async (tabId: string, mode: ApprovalMode | null) => {
          await this.sessions.setSessionApprovalMode(tabId, mode);
          this.nativeShare.revokeIneligible();
        },
        [CH.setSessionServiceTier]: (tabId: string, tier: ServiceTier | null) =>
          this.sessions.setSessionServiceTier(tabId, tier),
        [CH.getAdvisorDefaults]: (projectCwd: string): AdvisorDefaults =>
          this.advisorDefaults(projectCwd),
        [CH.readPlanFile]: (tabId: string, absPath: string) => this.readPlanFile(tabId, absPath),
        [CH.deleteSideQuestion]: async (tabId: string, topicId: string): Promise<boolean> => {
          const record = this.registry.sessions.find((s) => s.tabId === tabId);
          if (record === undefined) return false;
          return deleteSideQuestionFiles(path.resolve(this.sessionsRoot, record.lineageDir), topicId);
        },
        [CH.answerPlanReview]: (
          tabId: string,
          frameId: string,
          verdict: PlanReviewVerdict,
          sourceHash: string | null,
        ) => this.sessions.answerPlanReview(tabId, frameId, verdict, sourceHash),
        [CH.answerProjectRequest]: (tabId: string, promptId: string, decision: "allow" | "deny", parent: string | null) =>
          this.sessions.answerProjectRequest(tabId, promptId, decision, parent),
        [CH.answerSecretRequestNew]: (tabId: string, promptId: string, secret: string, keep: boolean) =>
          this.sessions.answerSecretRequestNew(tabId, promptId, secret, keep),
        [CH.answerSecretRequestHeld]: (tabId: string, promptId: string, decision: "allow" | "deny") =>
          this.sessions.answerSecretRequestHeld(tabId, promptId, decision),
        [CH.revokeSessionSecret]: (tabId: string, name: string) =>
          this.sessions.revokeSessionSecret(tabId, name),
        [CH.revokeAllSessionSecrets]: (tabId: string) =>
          this.sessions.revokeAllSessionSecrets(tabId),
        [CH.dismissProposedPlan]: (tabId: string, planFilePath: string) =>
          this.sessions.dismissProposedPlan(tabId, planFilePath),
        [CH.getProjectOpenAvailability]: () => this.projectOpener.availability(),
        [CH.openProject]: (projectPath: string, target: ProjectOpenTarget) =>
          this.projectOpener.open(this.registeredProjectOrWorktreePath(projectPath), target),
        [CH.getRemoteVsCodeTarget]: (instanceId: string) => this.remoteVsCode.target(instanceId),
        [CH.openRemoteVsCode]: (instanceId: string, remotePath: string) =>
          this.remoteVsCode.open(instanceId, remotePath),
        // Rejecting lets the renderer surface a failure instead of the click
        // dying silently.
        [CH.openPath]: (absPath: string) => openPath(this.allowedRevealPath(absPath)),
        [CH.showPathInFolder]: (absPath: string) => {
          shell.showItemInFolder(this.allowedRevealPath(absPath));
        },
        [CH.resolveReviewSources]: (tabId: string, ranges: ReviewRange[]) =>
          resolveReviewSources(tabId, ranges, this.sessions, this.registry.findSession(tabId)),
        [CH.getBranchDiff]: (projectCwd: string, base?: string | null) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return readBranchDiff(projectCwd, base ?? null);
        },
        [CH.getBranchDiffStat]: (projectCwd: string, base?: string | null) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return readBranchDiffStat(projectCwd, base ?? null);
        },
        [CH.hostStats]: async (cwd: string | null) => {
          const target = cwd === null ? os.homedir() : this.registeredProjectOrWorktreePath(cwd);
          const [resources, disk] = await Promise.all([this.hostResources(), sampleDisk(target)]);
          return { ...resources, disk };
        },
        [CH.getBranchFileLines]: (
          projectCwd: string,
          filePath: string,
          startLine: number,
          endLine: number,
        ) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return readBranchFileLines(projectCwd, filePath, startLine, endLine);
        },
        // Branch mutations answer through the branch:changed event (#498),
        // never a BackendState broadcast: no registry/BackendState field
        // changes here. The ws transport dispatches through this same table,
        // so a joined instance's call emits on its owner too.
        // The cwd is the session's effective checkout — a worktree path for
        // worktree sessions (Composer passes `sessionCwd`) — so these channels
        // take a registered project OR an owned worktree checkout, like
        // getBranchDiff above.
        [CH.listBranches]: (projectCwd: string, opts?: BranchListOptions) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return listBranches(projectCwd, opts);
        },
        [CH.checkoutBranch]: async (projectCwd: string, name: string, opts?: { create?: boolean }) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          await checkoutBranch(projectCwd, name, opts);
          this.send(CH.onBranchChanged, projectCwd, null);
        },
        [CH.pullBranch]: async (projectCwd: string) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          await pullBranch(projectCwd);
          this.send(CH.onBranchChanged, projectCwd, null);
        },
        // Push answers git state through a structured PushResult rather than a
        // rejection (issue #414); only a result that moved a ref emits.
        [CH.pushBranch]: async (projectCwd: string, branch: string, remote?: string | null) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          const result = await pushBranch(projectCwd, branch, remote);
          if (result.kind === "pushed" || result.kind === "published")
            this.send(CH.onBranchChanged, projectCwd, null);
          return result;
        },
        // Builds a URL only. Main never opens it: the renderer hands the result
        // to window.open, where setWindowOpenHandler's web-scheme guard decides.
        [CH.pullRequestUrl]: (projectCwd: string, base: string, head: string) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return pullRequestUrl(projectCwd, base, head);
        },
        [CH.createBranch]: async (projectCwd: string, name: string, startPoint: string) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          await createBranch(projectCwd, name, startPoint);
          this.send(CH.onBranchChanged, projectCwd, null);
        },
        [CH.resolveMergeDestination]: (projectCwd: string, base: string | null) => {
          this.registeredProjectPath(projectCwd);
          return resolveMergeDestination(projectCwd, base);
        },
        [CH.getMergeBackStatus]: (
          projectCwd: string,
          branch: string,
          destination: string,
          worktreePath: string | null,
        ) => {
          this.registeredProjectPath(projectCwd);
          // The worktreePath is renderer-supplied; only a path inside the
          // app's worktrees root may steer `git status`. Anything else reads
          // as null — the status still resolves, worktreeDirty comes back
          // null (issue #388). Never let a renderer point git at a
          // user-chosen directory.
          return readMergeBackStatus(
            projectCwd,
            branch,
            destination,
            worktreePath !== null && !isWithin(this.worktreesRoot, worktreePath)
              ? null
              : worktreePath,
          );
        },
        [CH.mergeWorktreeBranch]: async (projectCwd: string, branch: string, destination: string) => {
          this.registeredProjectPath(projectCwd);
          const result = await mergeWorktreeBranch(projectCwd, branch, destination, {
            scratchRoot: path.join(this.worktreesRoot, ".merge"),
          });
          // A conflict stops mid-merge; already-merged moved nothing.
          if (result.kind === "merged") this.send(CH.onBranchChanged, projectCwd, null);
          return result;
        },
        // The memory overview handler is a stateless core call like
        // getBranchDiff: it touches no registry/BackendState field and never
        // calls broadcast().
        [CH.memoryOverview]: (projectCwd: string) => {
          this.registeredProjectPath(projectCwd);
          return readMemoryOverview(projectCwd);
        },
        // Attribution comes from the owning host's registry/root snapshots,
        // never renderer-supplied paths or project metadata.
        [CH.statsOverview]: (query: StatsQuery) => this.statsOverview(query),
        [CH.statsSync]: (mode: StatsSyncMode) => this.statsCollector.start(mode),
        [CH.statsSyncStatus]: () => this.statsCollector.status(),
        [CH.autoresearchOverview]: (projectCwd: string) => {
          this.registeredProjectPath(projectCwd);
          return readProjectExperiments(this.registry.sessions, projectCwd);
        },
        [CH.autoresearchExperiment]: (projectCwd: string, tabId: string | null, experimentId: number) => {
          this.registeredProjectPath(projectCwd);
          return readExperimentDetail(this.registry.sessions, projectCwd, tabId, experimentId);
        },
        [CH.autoresearchRunLog]: (
          projectCwd: string,
          tabId: string | null,
          experimentId: number,
          runId: number,
        ) => {
          this.registeredProjectPath(projectCwd);
          return readRunLog(this.registry.sessions, projectCwd, tabId, experimentId, runId);
        },
        [CH.suggestBranchName]: (projectCwd: string, planContext: string) => {
          this.registeredProjectOrWorktreePath(projectCwd);
          return this.suggestBranchName(projectCwd, planContext);
        },
        [CH.readOmpSettings]: (projectCwd: string | null) => {
          if (projectCwd !== null) this.registeredSessionCwd(projectCwd);
          return readOmpSettings({ ompPath: this.ompPath, projectCwd });
        },
        [CH.writeOmpSetting]: (key: string, value: OmpSettingValue) =>
          writeOmpSetting({ ompPath: this.ompPath, key, value }),
        [CH.resetOmpSetting]: (key: string) => resetOmpSetting({ ompPath: this.ompPath, key }),
        [CH.checkPython]: () => checkPythonSetup({ ompPath: this.ompPath }),
        /**
         * Roster refresh (ADR-0031): bundled names via `omp agents unpack`
         * into a throwaway dir, plus the user agent dir and every registered
         * project's `.omp/agents`. The unpack dir is removed afterwards; the
         * user and project agent dirs are never written.
         */
        [CH.refreshAgentRoster]: async (): Promise<string[]> => {
          if (this.ompPath === null) throw new Error("omp binary not found");
          const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-agents-"));
          try {
            await execOmpConfigRunner(this.ompPath)(
              ["agents", "unpack", "--dir", tmp, "--json"],
              { cwd: tmp, env: process.env },
            );
            const names = new Set<string>(parseUnpackedAgentNames(tmp));
            // User agents plus every registered root and owned session working
            // tree: omp resolves project agents from the process cwd, which is
            // the dedicated checkout for a worktree session.
            for (const name of discoverAgentNames(null)) names.add(name);
            for (const project of this.registry.projects) {
              for (const name of discoverAgentNames(project.path)) names.add(name);
            }
            for (const session of this.registry.sessions) {
              for (const name of discoverAgentNames(session.worktree?.path ?? session.projectCwd)) {
                names.add(name);
              }
            }
            const roster = [...names].sort();
            this.registry.setSetting("agentRoster", roster);
            await this.broadcast();
            return roster;
          } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
          }
        },
        // The provider list is omp-version-scoped, not app state: one catalog read
        // per Providers mount, no cache, no broadcast (ADR-0027, ADR-0035).
        [CH.readWebSearchProviders]: () => readWebSearchProviders({ ompPath: this.ompPath }),
        // The judge catalog belongs to the installed omp version and the
        // provider keys: one probe per browse, no cache (issue #669).
        [CH.readJudgeModels]: () => readJudgeModels({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
        // The TTS catalog belongs to the installed omp version and the
        // provider keys: one probe per browse, no cache (issue #1816).
        [CH.readTtsModels]: () => readTtsModels({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
        // The chat catalog for the resume-recovery picker (issue #774): the
        // tabId argument exists only to ride the tab router — the handler
        // runs on whichever host routing picked, and probes that host's omp.
        [CH.readModelCatalog]: () => readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
        // The chat catalog for the model-role browse picker (issue #797):
        // unrouted, since the settings page can be open with no live session.
        [CH.readChatModels]: () => readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() }),
        [CH.readModelCompat]: async (provider: string, id: string) => {
          const version = await readInstalledOmpVersionCached(this.ompPath);
          if (!version || compareVersions(version, RESPONSES_COMPAT_MIN_OMP) < 0) {
            throw new Error(`Responses compatibility overrides require omp ${RESPONSES_COMPAT_MIN_OMP} or newer.`);
          }
          try {
            return await readModelCompatFile(getOmpAgentDir(), provider, id);
          } catch (err) {
            throw new Error(
              err instanceof Error && err.message.startsWith("Invalid ")
                ? err.message
                : "Could not read Responses compatibility override.",
              { cause: err },
            );
          }
        },
        [CH.writeModelCompat]: async (
          provider: string,
          id: string,
          value: boolean | null,
          revision: string,
        ) => {
          const version = await readInstalledOmpVersionCached(this.ompPath);
          if (!version || compareVersions(version, RESPONSES_COMPAT_MIN_OMP) < 0) {
            throw new Error(`Responses compatibility overrides require omp ${RESPONSES_COMPAT_MIN_OMP} or newer.`);
          }
          const catalog = await readModelCatalog({ ompPath: this.ompPath, env: this.providerProbeEnv() });
          if (!catalog.discovered || !catalog.models.some((m) => m.provider === provider && m.id === id)) {
            throw new Error("Model not found in the current catalog.");
          }
          let saved;
          try {
            saved = await writeModelCompatFile(getOmpAgentDir(), provider, id, value, revision);
          } catch (err) {
            if (err instanceof Error && err.message.includes("changed on disk")) {
              throw new Error("Models configuration changed on disk; reload and try again.", { cause: err });
            }
            if (err instanceof Error && err.message.startsWith("Invalid ")) {
              throw new Error(err.message, { cause: err });
            }
            throw new Error("Could not save Responses compatibility override.", { cause: err });
          }
          void this.agents?.refreshModels();
          return saved;
        },
        // Each write answers with the refreshed snapshot in the same round trip,
        // so the page never has to guess what the store now holds.
        [CH.readProviderKeys]: (projectCwd: string | null) => this.providerSnapshot(projectCwd),
        [CH.setProviderKey]: (projectCwd: string | null, envName: string, value: string) => {
          this.providerKeys.setKey(envName, value);
          void this.agents?.refreshModels();
          return this.providerSnapshot(projectCwd);
        },
        [CH.clearProviderKey]: (projectCwd: string | null, envName: string) => {
          this.providerKeys.clearKey(envName);
          void this.agents?.refreshModels();
          return this.providerSnapshot(projectCwd);
        },
        // Provider sign-ins (issues #368, #721): the flow state is pushed to
        // every renderer; the page reads the dynamically resolved rows itself.
        [CH.readProviderOAuth]: () => this.providerOAuth.refresh(),
        [CH.getProviderOAuthState]: () => this.providerOAuth.state,
        [CH.startProviderOAuth]: (id: string) => {
          this.providerOAuth.start(id);
        },
        [CH.submitProviderOAuthInput]: (value: string) => {
          this.providerOAuth.submitInput(value);
        },
        [CH.cancelProviderOAuth]: () => {
          this.providerOAuth.cancel();
        },
        [CH.signOutProviderOAuth]: async (id: string, credentialId: number) => {
          const result = await this.providerOAuth.signOut(id, credentialId);
          void this.agents?.refreshModels();
          return result;
        },
        [CH.setWindowChrome]: (background: string, symbol: string) => {
          if (this.win.isDestroyed()) return;
          try {
            this.win.setTitleBarOverlay({ color: background, symbolColor: symbol, height: 36 });
          } catch {
            // No overlay on this platform — a theme change must not surface a platform error.
          }
        },
        [CH.getMcpServers]: async (projectCwd: string | null) => {
          if (projectCwd !== null) this.registeredSessionCwd(projectCwd);
          // Layer semantics of `disabledExtensions` depend on the binary's version (#1688).
          return resolveMcpServers(
            projectCwd,
            undefined,
            await readInstalledOmpVersionCached(this.ompPath),
          );
        },
        [CH.setMcpServerEnabled]: async (req: McpSetEnabledRequest) => {
          if (req.projectCwd !== null) this.registeredSessionCwd(req.projectCwd);
          return setMcpServerEnabled(
            req,
            undefined,
            await readInstalledOmpVersionCached(this.ompPath),
          );
        },
        // Capability catalogs (issue #383): stateless core reads like
        // getMcpServers — one ompSettings spawn chain, no session involved.
        [CH.getScopedCapabilities]: (scopeCwd: string | null) => {
          if (scopeCwd !== null) this.registeredSessionCwd(scopeCwd);
          return getScopedCapabilities(scopeCwd, this.ompPath);
        },
        [CH.setScopedCapability]: (req: ScopedCapabilityMutation) => {
          if (req.scopeCwd !== null) this.registeredSessionCwd(req.scopeCwd);
          return setScopedCapability(req, this.ompPath);
        },
        // Chat tool gates (issue #1579): the global catalog folded with the
        // registry's chat-only map; mutations never touch omp config — only
        // the registry, and chats pick the map up through their spawn overlay.
        [CH.getChatToolOverrides]: async (): Promise<ChatToolRows> => {
          const result = await getScopedCapabilities(null, this.ompPath);
          return {
            result: applyChatToolOverrides(result, this.registry.getSetting("chatToolOverrides")),
            overrides: { ...this.registry.getSetting("chatToolOverrides") },
          };
        },
        [CH.setChatToolOverride]: async (req: ChatToolOverrideRequest): Promise<ChatToolRows> => {
          // Validation throws before any registry write.
          const next = withChatToolOverride(
            this.registry.getSetting("chatToolOverrides"),
            req.tool,
            req.enabled,
          );
          this.registry.setSetting("chatToolOverrides", next);
          await this.broadcast();
          const result = await getScopedCapabilities(null, this.ompPath);
          return { result: applyChatToolOverrides(result, next), overrides: next };
        },
        [CH.clearChatToolOverride]: async (req: ChatToolClearRequest): Promise<ChatToolRows> => {
          const next = withoutChatToolOverride(
            this.registry.getSetting("chatToolOverrides"),
            req.tool,
          );
          this.registry.setSetting("chatToolOverrides", next);
          await this.broadcast();
          const result = await getScopedCapabilities(null, this.ompPath);
          return { result: applyChatToolOverrides(result, next), overrides: next };
        },
        [CH.getWatchdogRoster]: async (scopeCwd: string | null) => {
          if (scopeCwd !== null) this.registeredSessionCwd(scopeCwd);
          return getWatchdogRoster(
            scopeCwd,
            process.env,
            os.homedir(),
            this.ompPath === null ? null : await readInstalledOmpVersion(this.ompPath),
          );
        },
        [CH.setWatchdogRoster]: async (req: WatchdogWriteRequest) => {
          if (req.scopeCwd !== null) this.registeredSessionCwd(req.scopeCwd);
          return setWatchdogRoster(
            req,
            process.env,
            os.homedir(),
            this.ompPath === null ? null : await readInstalledOmpVersion(this.ompPath),
          );
        },
        [CH.getCouncilRoster]: (scopeCwd: string | null) => this.councilRosterView(scopeCwd),
        [CH.setCouncilRoster]: async (req: CouncilWriteRequest) => {
          if (req.scope === "user") this.registry.setSetting("councilRoster", req.document);
          else {
            if (req.scopeCwd === null) throw new Error("project scope needs a project directory");
            // The mutator's false covers "unchanged" too, so the unknown-project
            // refusal is checked against the registry here.
            if (!this.registry.projects.some((project) => project.path === req.scopeCwd)) {
              throw new Error(`unknown project: ${req.scopeCwd}`);
            }
            this.registry.setProjectCouncilRoster(req.scopeCwd, req.document);
          }
          await this.broadcast();
          return this.councilRosterView(req.scopeCwd);
        },
        [CH.restartSession]: (tabId: string, carryoverContext?: string) =>
          this.sessions.restart(tabId, carryoverContext === "" ? undefined : carryoverContext),
        [CH.getSessionCapabilities]: (tabId: string) =>
          this.sessions.getSessionCapabilities(tabId),
        [CH.getSessionCouncilStatus]: (tabId: string) =>
          this.sessions.getSessionCouncilStatus(tabId),
        [CH.browserPaneEnsure]: (tabId: string) => this.sessions.browserPaneEnsure(tabId),
        [CH.browserPanePick]: (tabId: string, x: number, y: number) =>
          this.sessions.browserPanePick(tabId, x, y),
        [CH.browserPaneClearData]: (force: boolean) => this.sessions.browserPaneClearData(force),
        [CH.devicePaneEnsure]: (tabId: string) => this.sessions.devicePaneEnsure(tabId),
        [CH.devicePaneAct]: (tabId: string, action: DevicePaneAction) =>
          this.sessions.devicePaneAct(tabId, action),
        [CH.setSessionToolEnabled]: (
          tabId: string,
          processKey: string,
          sessionId: string | null,
          name: string,
          enabled: boolean,
        ) => this.sessions.setSessionToolEnabled(tabId, processKey, sessionId, name, enabled),
        [CH.setSessionCapabilityOverrides]: (tabId: string, overrides: SessionCapabilityOverrides | null) =>
          this.sessions.setSessionCapabilityOverrides(tabId, overrides),
        [CH.listProjectFiles]: (projectCwd: string) => {
          this.registeredSessionCwd(projectCwd);
          return listProjectFiles(projectCwd);
        },
        [CH.readProjectFile]: (projectCwd: string, filePath: string) => {
          this.registeredSessionCwd(projectCwd);
          const allowOutside =
            scope === "desktop" && this.registry.getSetting("editorAllowOutsideProject");
          return readProjectFile(projectCwd, filePath, { allowOutside });
        },
        [CH.readProjectFileBytes]: (projectCwd: string, filePath: string) => {
          this.registeredSessionCwd(projectCwd);
          const allowOutside =
            scope === "desktop" && this.registry.getSetting("editorAllowOutsideProject");
          return readProjectFileBytes(projectCwd, filePath, {
            allowOutside,
            forbiddenRoots: this.editorForbiddenWriteRoots(),
          });
        },
        [CH.writeProjectFile]: (
          projectCwd: string,
          filePath: string,
          content: string,
          expectedMtimeMs?: number | null,
          unlockedOutsideAbsPath?: string | null,
        ) => {
          this.registeredSessionCwd(projectCwd);
          const allowOutside =
            scope === "desktop" && this.registry.getSetting("editorAllowOutsideProject");
          return writeProjectFile(projectCwd, filePath, content, expectedMtimeMs, {
            allowOutside,
            forbiddenWriteRoots: this.editorForbiddenWriteRoots(),
            unlockedOutsideAbsPath,
          });
        },
        [CH.checkProjectFiles]: (projectCwd: string, filePaths: string[]) => {
          this.registeredSessionCwd(projectCwd);
          const allowOutside =
            scope === "desktop" && this.registry.getSetting("editorAllowOutsideProject");
          return checkProjectFiles(projectCwd, filePaths, { allowOutside });
        },
        [CH.resolveFileMentions]: (projectCwd: string, message: string) => {
          this.registeredSessionCwd(projectCwd);
          return resolveFileMentions(projectCwd, message);
        },
        [CH.ptyPasteImage]: (tabId: string, image: ImageAttachment) =>
          this.sessions.ptyPasteImage(tabId, image),
        [CH.attachDocument]: (tabId: string, documents: DocumentAttachment[]) =>
          this.sessions.attachDocument(tabId, documents),
        [CH.attachImage]: (tabId: string, image: ImageAttachment) => this.sessions.attachImage(tabId, image),
        [CH.readDocument]: (tabId: string, file: string) => this.sessions.readDocument(tabId, file),
        [CH.readSpill]: (tabId: string, spillId: number) => this.sessions.readSpill(tabId, spillId),
        [CH.readLocalFile]: (tabId: string, value: string) => this.sessions.readLocalFile(tabId, value),
        [CH.checkLocalFiles]: (tabId: string, values: string[]) =>
          this.sessions.checkLocalFiles(tabId, values),
        [CH.readEvalMedia]: (tabId: string, toolCallId: string, reportedPath: string) =>
          this.sessions.readEvalMedia(tabId, toolCallId, reportedPath, this.editorForbiddenWriteRoots()),
        [CH.readOriginalImage]: (tabId: string, toolCallId: string, original: string) =>
          this.sessions.readOriginalImage(tabId, toolCallId, original),
        [CH.readMediaCatalog]: (tabId: string) => this.sessions.readMediaCatalog(tabId),
        [CH.ptyPasteDocument]: (tabId: string, document: DocumentAttachment) =>
          this.sessions.ptyPasteDocument(tabId, document),
        [CH.shellSpawn]: (
          tabId: string,
          cwd: string,
          cols: number,
          rows: number,
          program?: ConsoleProgram,
        ) => this.sessions.launchShell(tabId, cwd, cols, rows, program),
        [CH.getOmpUpdateState]: () => this.ompUpdater.state,
        [CH.checkOmpUpdate]: () => this.ompUpdater.checkNow(true),
        [CH.downloadOmpUpdate]: () => this.ompUpdater.download(),
        [CH.dismissOmpUpdate]: (version: string, remember: boolean) =>
          this.ompUpdater.dismiss(version, remember),
        [CH.getAppUpdateState]: () => this.appUpdater.state,
        [CH.checkAppUpdate]: () => this.appUpdater.checkNow(true),
        [CH.downloadAppUpdate]: () => this.appUpdater.download(),
        [CH.openAppUpdateReleaseNotes]: () => this.appUpdater.openReleaseNotes(),
        [CH.showAppUpdateDownload]: () => this.appUpdater.showDownload(),
        [CH.restartForAppUpdate]: (confirmed = false) => this.appUpdater.restart(confirmed),
        [CH.setAppUpdateInstallOnQuit]: (on: boolean) => this.appUpdater.setInstallOnQuit(on),
        [CH.dismissAppUpdate]: (version: string, remember: boolean) =>
          this.appUpdater.dismiss(version, remember),
        ...registerRemoteHandlers({
          registry: this.registry,
          getState: () => this.remote.state,
          apply: () => this.remote.apply(),
          restart: () => this.remote.restart(),
          breadcrumbs: this.breadcrumbs,
        }),
        [CH.setRemoteTlsMode]: async (mode: RemoteTlsMode) => {
          this.registry.setSetting("remoteTlsMode", mode);
          await this.remote.apply();
        },
        [CH.setRemoteAdvertiseLan]: async (on: boolean) => {
          this.registry.setSetting("remoteAdvertiseLan", on);
          await this.remote.apply();
        },
        [CH.setRemotePublicOrigin]: async (origin: string) => {
          const parsed = parsePublicShareOrigin(origin);
          if (parsed === "invalid") {
            throw new Error(
              "Public share URL must be a bare http:// or https:// origin (no path, query, or fragment).",
            );
          }
          this.registry.setSetting("remotePublicOrigin", parsed ?? "");
          this.remote.refreshPublicOrigin();
          this.nativeShare.publishAll();
        },
        [CH.managedShareGetState]: () => this.managedShare.getState(),
        [CH.managedShareConfigureRelay]: (input: ManagedShareRelayConfigureInput) =>
          this.managedShare.configureRelay(input),
        [CH.managedShareStart]: (input: ManagedShareStartInput) => {
          if (!this.registry.getSetting("nativeSharingEnabled")) {
            throw new Error("Enable Native Multiplayer in Settings → Experimental first.");
          }
          return this.managedShare.start(input);
        },
        [CH.managedShareStop]: () => this.managedShare.stop(),
        [CH.managedShareCheckCloudflared]: () => this.managedShare.checkCloudflared(),
        [CH.managedShareConfigureCloudflaredNamed]: (
          input: ManagedShareCloudflaredNamedConfigureInput,
        ) => this.managedShare.configureCloudflaredNamed(input),
        [CH.managedShareCloudflaredLogin]: (input: ManagedShareCloudflaredLoginInput) =>
          this.managedShare.startCloudflaredLogin(input),
        [CH.managedShareCloudflaredCancelLogin]: () =>
          this.managedShare.cancelCloudflaredLogin(),
        [CH.managedShareCloudflaredDisconnect]: (
          input: ManagedShareCloudflaredDisconnectInput,
        ) => this.managedShare.disconnectCloudflared(input),
        [CH.remoteTailscaleInfo]: () =>
          detectTailscaleServeInfo(
            this.registry.getSetting("remotePort"),
            this.registry.getSetting("remoteTlsMode") !== "off",
          ),
        [CH.fleetDiscoverPeers]: () =>
          discoverFleetPeers({ localInstanceId: this.registry.getSetting("instanceId") }),
        // Webhooks (issue #997, ADR-0075): host-local like remote:*; the state never carries a secret.
        [CH.getWebhooksState]: () => this.webhooks.state(),
        [CH.setWebhooksEnabled]: (on: boolean) => {
          this.webhooks.setEnabled(on);
          this.breadcrumbs.record("webhooks-enable", { detail: on ? "on" : "off" });
        },
        [CH.createWebhook]: (input: WebhookInput) => this.webhooks.create(input),
        [CH.updateWebhook]: (id: string, patch: WebhookPatch) => this.webhooks.update(id, patch),
        [CH.rotateWebhookSecret]: (id: string) => this.webhooks.rotate(id),
        [CH.removeWebhook]: (id: string) => this.webhooks.remove(id),
        [CH.clearWebhookDeliveries]: () => this.webhooks.clearDeliveries(),
        [CH.getAgents]: (query) => this.agents.query(agentOperator(), query),
        [CH.commandAgent]: (command) => this.agents.submit(agentOperator(), command),
        // Routines (ADR-0100): host-local like webhooks:*; never proxied to a joined instance.
        [CH.getRoutinesState]: () => this.routines.state(),
        [CH.createRoutine]: (input: RoutineInput) => this.routines.create(input),
        [CH.updateRoutine]: (id: string, patch: RoutinePatch) => this.routines.update(id, patch),
        [CH.removeRoutine]: (id: string) => this.routines.remove(id),
        [CH.runRoutineNow]: (id: string) => this.routines.runNow(id),
        [CH.stopRoutineRun]: (tabId: string) => this.routines.stopRun(tabId),
        [CH.testRoutineScript]: (input: RoutineTestScriptRequest) => this.routines.testScript(input),
        [CH.dryRunRoutine]: (req: RoutineDryRunRequest) => this.routines.dryRun(req),
        [CH.listRoutineToolCatalog]: (projectCwd: string) => this.routines.toolCatalog(projectCwd),
        // Experimental /swarm orchestration (ADR-0103, #1492): tab-routed to owning desktop host.
        [CH.startSwarm]: (tabId: string, task: string, opts?: SwarmStartOptions) =>
          this.swarms.start(tabId, task, opts),
        [CH.getSwarm]: (tabId: string) => this.swarms.getDetailByTab(tabId),
        [CH.listSwarmPosts]: (tabId: string, afterSeq: number, limit: number) =>
          this.swarms.listPostsByTab(tabId, afterSeq, limit),
        [CH.setSwarmMemberModel]: (
          tabId: string,
          memberId: string,
          model: string,
          thinkingLevel: string | null,
        ) => this.swarms.setMemberModelFromUi(tabId, memberId, model, thinkingLevel),
        [CH.removeSwarmMember]: (tabId: string, memberId: string, forceKeepWorktree?: boolean) =>
          this.swarms.removeMemberFromUi(tabId, memberId, forceKeepWorktree),
        [CH.messageSwarmMember]: (tabId: string, memberId: string, text: string) =>
          this.swarms.messageMemberFromUi(tabId, memberId, text),
        [CH.steerSwarm]: (tabId: string, to: string, text: string) =>
          this.swarms.steerFromUi(tabId, to, text),
        [CH.listSwarmActivity]: (tabId: string, swarmId: string, afterSeq: number, limit: number) =>
          this.swarms.listActivityByTab(tabId, swarmId, afterSeq, limit),
        [CH.stopSwarm]: (tabId: string) => this.swarms.stopFromUi(tabId),
        [CH.resumeSwarm]: (tabId: string, opts?: SwarmResumeOptions) =>
          this.swarms.resumeFromUi(tabId, opts),
        [CH.pauseSwarm]: async (tabId: string) => {
          await this.swarms.pauseFromUi(tabId);
        },
        [CH.abortSwarmMember]: (tabId: string, memberId: string) =>
          this.swarms.abortMemberFromUi(tabId, memberId),
        [CH.unpauseSwarmMember]: async (tabId: string, memberId: string) => {
          await this.swarms.unpauseMemberFromUi(tabId, memberId);
        },
        [CH.swarmWorkerPark]: (tabId: string) => this.sessions.parkSwarmWorker(tabId),
        [CH.swarmWorkerResume]: (tabId: string, initialCommands: RpcFrame[]) =>
          this.sessions.resumeSwarmWorker(tabId, initialCommands),
        [CH.swarmWorkerSend]: (tabId: string, cmd: RpcFrame) =>
          this.sessions.sendSwarmWorkerRpc(tabId, cmd),
        [CH.swarmWorkerToolReply]: (reply: SwarmWorkerToolReplyPayload) => {
          this.swarmWorkerRelay.deliverReply(reply);
        },
        // Experimental linked plan-to-build review loop (issue #1690).
        [CH.startLinkedPlanBuild]: (plannerTabId: string, req: StartLinkedPlanBuildRequest) =>
          this.planReviews.start(plannerTabId, req),
        [CH.notifyLinkedPlanBuilderSeeded]: (plannerTabId: string, builderTabId: string) => {
          this.planReviews.onBuilderSeeded(plannerTabId, builderTabId);
        },
        [CH.pausePlanReview]: (tabId: string) => this.planReviews.pause(tabId),
        [CH.triggerPlanReview]: (tabId: string) => this.planReviews.triggerReview(tabId),
        // MCP endpoint (issue #996, ADR-0080): host-local like remote:*; the state never carries a token.
        [CH.getMcpEndpointState]: () => this.mcp.state(),
        [CH.setMcpEndpointEnabled]: (on: boolean) => {
          this.mcp.setEnabled(on);
          this.breadcrumbs.record("mcp-enable", { detail: on ? "on" : "off" });
        },
        [CH.createMcpClient]: (input: McpClientInput) => this.mcp.create(input),
        [CH.updateMcpClient]: (id: string, patch: McpClientPatch) => this.mcp.update(id, patch),
        [CH.rotateMcpToken]: (id: string) => this.mcp.rotate(id),
        [CH.removeMcpClient]: (id: string) => this.mcp.remove(id),
        [CH.clearMcpCalls]: () => this.mcp.clearCalls(),
        // Remote instances (issue #416): identity for joiners; the manager owns the rest.
        [CH.getInstanceIdentity]: () => ({
          instanceId: this.registry.getSetting("instanceId"),
          version: this.appVersion,
        }),
        [CH.addRemoteInstance]: (input: RemoteInstanceInput) => this.remoteInstances.add(input),
        [CH.updateRemoteInstance]: (id: string, patch: RemoteInstancePatch) =>
          this.remoteInstances.update(id, patch),
        [CH.removeRemoteInstance]: async (id: string) => {
          await this.remoteInstances.remove(id);
          // A forgotten member's placement preference goes with it.
          const placement = this.registry.getSetting("fleetPlacement");
          if (Object.hasOwn(placement, id)) {
            const { [id]: _removed, ...rest } = placement;
            this.registry.setSetting("fleetPlacement", rest);
            await this.broadcast();
          }
        },
        [CH.reconnectRemoteInstance]: (id: string) => this.remoteInstances.reconnect(id),
        [CH.refreshRemoteInstanceState]: (id: string) => this.remoteInstances.refresh(id),
        [CH.probeRemoteInstanceTls]: (url: string) => this.remoteInstances.probeTls(url),
        [CH.remoteInstanceRequest]: (instanceId: string, channel: string, args: unknown[]) => {
          if (channel === CH.getAgents || channel === CH.commandAgent) {
            agentOperator();
            if (!this.registry.getSetting("persistentAgentsEnabled")) {
              throw new Error("Persistent Agents is disabled on this controller");
            }
          }
          return this.remoteInstances.request(instanceId, channel, args);
        },
        // Fleet dispatch (issue #899, ADR-0061): only hostReport and
        // sessionSummary cross the proxy; the rest orchestrate in this main.
        [CH.fleetHostReport]: () => this.fleetHostReport(),
        [CH.fleetSessionSummary]: (tabId: string) => this.fleetSessionSummary(tabId),
        [CH.fleetMachines]: () => this.fleetHosts.machines(),
        [CH.fleetDispatch]: (req: FleetDispatchRequest) => this.sessionScheduler.dispatch(req, { kind: "user" }),
        [CH.fleetSpawnInteractive]: (req: FleetInteractiveSpawnRequest) => this.sessionScheduler.spawnInteractive(req),
        // Fleet exec ladder (issue #901, ADR-0062): these arrive through the
        // proxy as well; every rung decision lands inside FleetServer.
        [CH.fleetExec]: (req: FleetExecRequest) => this.fleetServer.exec(req),
        [CH.fleetProjectManage]: (req: FleetProjectManageRequest) => this.fleetServer.projectManage(req),
        // Project copy (issue #992): the file write is proxied to the owner;
        // the preview and the copy orchestrate in this main.
        [CH.fleetProjectFiles]: (req: FleetProjectFilesRequest) => this.fleetServer.projectFiles(req),
        [CH.fleetProjectCopyPreview]: (projectCwd: string) => previewProjectCopy(this.registeredProjectPath(projectCwd)),
        [CH.fleetCopyProject]: (machineKey: string, projectCwd: string, files: string[]) =>
          this.fleetHosts.copyProject(machineKey, projectCwd, files),
        [CH.fleetGrantRung]: (req: FleetRequester) => this.fleetServer.grantRung(req),
        [CH.fleetGrantRaise]: (req: FleetGrantRaiseRequest) => this.fleetServer.grantRaise(req),
        // Detached exec and Provider key rollout (issue #905): the first three
        // cross the proxy to the owner; the rollout orchestrates in this main.
        [CH.fleetExecDetach]: (req: FleetDetachedExecRequest) => this.fleetServer.execDetach(req),
        [CH.fleetExecPoll]: (req: FleetExecPollRequest) => this.fleetServer.execPoll(req),
        // Fleet send (issue #959): proxied to the owner, which authorizes and audits.
        [CH.fleetSend]: (req: FleetSendRequest) => this.fleetServer.send(req),
        // Fleet finish (issue #978): proxied to the owner, which authorizes, re-checks the git facts, and audits.
        [CH.fleetFinish]: (req: FleetFinishRequest) => this.fleetServer.finish(req),
        // Fleet stop (issue #1164): proxied to the owner, which authorizes, aborts, and audits.
        [CH.fleetStop]: (req: FleetSessionRequest) => this.fleetServer.stop(req),
        // Fleet settle (issue #1165): proxied to the owner, which authorizes, settles, and audits.
        [CH.fleetSettle]: (req: FleetSessionRequest) => this.fleetServer.settle(req),
        [CH.fleetProviderKeys]: (req: FleetProviderKeysRequest) => this.fleetServer.providerKeys(req),
        [CH.fleetRolloutProviderKeys]: (machineKey: string, envNames: string[]) =>
          this.fleetHosts.rolloutProviderKeys(machineKey, envNames),
        // Fleet remote version update: member/poll arrive through the proxy;
        // the local-machine request orchestrates in this main like dispatch.
        [CH.fleetUpdateMember]: (req: FleetUpdateMemberRequest) => this.fleetServer.updateMember(req),
        [CH.fleetUpdatePoll]: (req: FleetUpdatePollRequest) => this.fleetServer.updatePoll(req),
        // Fleet git-bundle sync (Phase 6): proxied to the member's FleetServer;
        // branch pull-back orchestrates locally in SessionScheduler.
        [CH.fleetGitHasCommit]: (req: FleetGitHasCommitRequest) => this.fleetServer.gitHasCommit(req),
        [CH.fleetGitBundlePushStart]: (req: FleetGitBundlePushStartRequest) =>
          this.fleetServer.gitBundlePushStart(req),
        [CH.fleetGitBundlePushChunk]: (req: FleetGitBundlePushChunkRequest) =>
          this.fleetServer.gitBundlePushChunk(req),
        [CH.fleetGitBundlePushFinish]: (req: FleetGitBundlePushFinishRequest) =>
          this.fleetServer.gitBundlePushFinish(req),
        [CH.fleetGitBundlePullStart]: (req: FleetGitBundlePullStartRequest) =>
          this.fleetServer.gitBundlePullStart(req),
        [CH.fleetGitBundlePullChunk]: (req: FleetGitBundlePullChunkRequest) =>
          this.fleetServer.gitBundlePullChunk(req),
        [CH.fleetGitBundlePullAbort]: (req: FleetGitBundlePullAbortRequest) =>
          this.fleetServer.gitBundlePullAbort(req),
        [CH.fleetPullBranch]: (tabId: string, localBranchName?: string | null, opts?: FleetPullBranchOptions) =>
          this.sessionScheduler.pullBranch(tabId, localBranchName ?? null, opts),
        // Fleet terminal (issue #991, ADR-0084): the member legs arrive through
        // the proxy and every rung decision lands in FleetServer; start/close
        // orchestrate in this main for the terminals this app opened.
        [CH.fleetTerminalOpen]: (req: FleetTerminalOpenRequest) => this.fleetServer.terminalOpen(req),
        [CH.fleetTerminalRenew]: (req: FleetTerminalRenewRequest) => this.fleetServer.terminalRenew(req),
        [CH.fleetTerminalEnd]: (req: FleetTerminalEndRequest) => this.fleetServer.terminalEnd(req),
        [CH.fleetTerminalStart]: (machineKey: string, cols: number, rows: number) =>
          this.fleetTerminals.start(machineKey, cols, rows),
        [CH.fleetTerminalClose]: (terminalId: string) => this.fleetTerminals.close(terminalId),
        [CH.fleetUpdateMachine]: (machineKey: string, req: FleetUpdateRequest) =>
          this.fleetHosts.updateMachine(machineKey, req),
        [CH.fleetUpdateAll]: () => this.fleetHosts.updateAll(),
        [CH.fleetUpdateAllStatus]: () => this.fleetHosts.updateAllStatus(),
        [CH.fleetAudit]: () => this.fleetServer.auditEntries(),
        [CH.fleetPeerCreateInvite]: async (
          ttlMs?: number | null,
        ): Promise<FleetPairingInviteView> => {
          const created = this.fleetInvites.create({
            presetRung: "terminal",
            ttlMs: ttlMs ?? undefined,
          });
          const rawBases =
            this.remote.state.urls.length > 0
              ? this.remote.state.urls
              : [
                  `${this.registry.getSetting("remoteTlsMode") !== "off" ? "https" : "http"}://127.0.0.1:${this.registry.getSetting("remotePort")}/`,
                ];
          const fpSuffix = this.remote.state.tlsFingerprint
            ? `&fp=${encodeURIComponent(this.remote.state.tlsFingerprint)}`
            : "";
          const rawEntries: string[] = [];
          const seen = new Set<string>();
          for (const raw of rawBases) {
            let originSlash: string;
            try {
              originSlash = `${new URL(raw).origin}/`;
            } catch {
              continue;
            }
            if (seen.has(originSlash)) continue;
            seen.add(originSlash);
            rawEntries.push(originSlash);
          }
          // Prefer routable addresses (Tailnet / LAN / https) over loopback when multiple URLs exist.
          const isLoopback = (u: string): boolean => {
            try {
              const host = new URL(u).hostname.toLowerCase();
              return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
            } catch {
              return false;
            }
          };
          rawEntries.sort((a, b) => Number(isLoopback(a)) - Number(isLoopback(b)));
          const urls = rawEntries.map(
            (originSlash) =>
              `${originSlash}?${FLEET_PAIR_QUERY_PARAM}=${encodeURIComponent(created.code)}${fpSuffix}`,
          );
          return {
            presetRung: created.presetRung,
            expiresAt: new Date(created.expiresAtMs).toISOString(),
            code: created.code,
            urls,
          };
        },
        [CH.fleetPeerRevoke]: async (peerId: string) => {
          this.fleetPeers.revoke(peerId);
          this.remote.disconnectPeer(peerId);
          this.fleetServer.enforceLadder();
          await this.broadcast();
        },
        [CH.fleetAcceptReturnInvite]: async (inviteId: string) => {
          const invite = this.pendingReturnInvites.get(inviteId);
          if (!invite) throw new Error(`unknown return invite ${inviteId}`);
          const { pairingCode } = normalizeInstanceUrl(invite.url);
          if (!pairingCode) {
            this.pendingReturnInvites.delete(inviteId);
            await this.broadcast();
            throw new Error("return invite URL is missing a pairing code");
          }
          await this.remoteInstances.add({
            url: invite.url,
            nickname: invite.label,
            secret: { kind: "pair", value: pairingCode },
          });
          this.pendingReturnInvites.delete(inviteId);
          await this.broadcast();
        },
        [CH.fleetDismissReturnInvite]: async (inviteId: string) => {
          this.pendingReturnInvites.delete(inviteId);
          await this.broadcast();
        },
        [CH.fleetPickProjectRoot]: async () => {
          const result = await dialog.showOpenDialog(this.win, {
            properties: ["openDirectory", "createDirectory"],
          });
          return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!;
        },
        [CH.fleetDismissPending]: async (dispatchId: string) => {
          this.sessionScheduler.dismissPending(dispatchId);
          await this.broadcast();
        },
        [CH.previewDiagnosticsBundle]: async () =>
          previewDiagnosticsBundle(
            await this.diagnosticsOptions({ includeTranscripts: false, destinationPath: null }),
          ),
        [CH.exportDiagnosticsBundle]: (req: DiagnosticsExportRequest) => this.exportDiagnostics(req),
        [CH.chooseDiagnosticsPath]: async (basename: string) => {
          const result = await dialog.showSaveDialog(this.win, {
            defaultPath: path.basename(basename || "omp-ui-diagnostics.zip"),
            filters: [{ name: "Zip archive", extensions: ["zip"] }],
          });
          return result.canceled || !result.filePath ? null : result.filePath;
        },
        /** Share anonymized (issue #834): the redaction is 100% omp's
         * `anonymize` command — main resolves the session file, gunzips an
         * archived transcript to a temp file (omp rejects .jsonl.gz with exit
         * 2), and writes the copy beside the raw transcripts. No single-flight
         * guard: the command finishes in seconds and reruns just overwrite the
         * output dir. */
        [CH.anonymizeSession]: async (tabId: string): Promise<AnonymizeSessionResult> => {
          const record = this.registry.sessions.find((s) => s.tabId === tabId);
          if (!record) return { ok: false, path: null, message: "session not found" };
          if (!this.ompPath) return { ok: false, path: null, message: "omp binary not resolved" };
          const loc = await resolveSessionLocation(
            this.sessionsRoot,
            this.archiveRoot,
            record.lineageDir,
            record.sessionId,
          );
          if (loc.where === "missing")
            return { ok: false, path: null, message: "session file not found" };
          const outDir = path.join(this.sessionsRoot, record.lineageDir, "anon");
          await fs.promises.mkdir(outDir, { recursive: true });
          let sessionFile = loc.filePath;
          let tmp: string | null = null;
          try {
            if (loc.where === "archived") {
              // omp rejects .jsonl.gz (verified: exit 2 "not a valid session
              // file"); gunzip to a temp file instead of unarchiving the
              // whole lineage.
              tmp = path.join(os.tmpdir(), `omp-ui-anon-${randomUUID()}.jsonl`);
              await pipeline(
                fs.createReadStream(loc.filePath),
                createGunzip(),
                fs.createWriteStream(tmp),
              );
              sessionFile = tmp;
            }
            return await anonymizeSession(this.ompPath, sessionFile, outDir);
          } finally {
            if (tmp !== null) await fs.promises.rm(tmp, { force: true });
          }
        },
        /** Session migration (#888): every pack/ingest leg stages through
         * TransferState (0600, shredded on abort/expiry); the CLI work is
         * entirely omp's `session pack` / `session unpack`. */
        [CH.packStart]: (tabId: string) => this.packStart(tabId),
        [CH.packChunk]: (packId: string, index: number) => this.transfers.readChunk(packId, index),
        [CH.packAbort]: (packId: string) => this.transfers.abortPack(packId),
        [CH.ingestStart]: () => this.transfers.startIngest(),
        [CH.ingestPush]: (transferId: string, chunkBase64: string) =>
          this.transfers.push(transferId, chunkBase64),
        [CH.ingestFinish]: (transferId: string, projectCwd: string) =>
          this.sessionHandoff.ingestTranscript(transferId, projectCwd),
        [CH.ingestAbort]: (transferId: string) => this.transfers.abortIngest(transferId),
        [CH.handoffPreview]: (req: SessionHandoffPreviewRequest) =>
          this.sessionHandoff.previewSource(req),
        [CH.continueOnHost]: (req: ContinueOnHostRequest) => this.sessionHandoff.continueOnHost(req),
        [CH.handoffInfo]: (req: SessionHandoffInfoRequest) => this.sessionHandoff.sourceInfo(req),
        [CH.handoffStop]: (req: SessionHandoffStopRequest) => this.sessionHandoff.stopSource(req),
        [CH.handoffGitOpen]: (req: SessionHandoffGitOpenRequest) => this.sessionHandoff.openSourceGit(req),
        [CH.handoffPreflight]: (req: SessionHandoffPreflightRequest) =>
          this.sessionHandoff.preflightTarget(req),
        [CH.handoffGitCleanup]: (req: SessionHandoffGitCleanupRequest) =>
          this.sessionHandoff.cleanupTargetGit(req),
        [CH.handoffFinish]: (req: SessionHandoffFinishRequest) => this.sessionHandoff.finishTarget(req),
        [CH.handoffMarkMoved]: (req: SessionHandoffMarkMovedRequest) =>
          this.sessionHandoff.markSourceMoved(req),
        [CH.markSessionMoved]: (tabId: string, toLabel: string) =>
          this.markSessionMoved(tabId, toLabel),
        [CH.authCarryToInstance]: (instanceId: string) => this.authCarryToInstance(instanceId),
        [CH.authCarryFromInstance]: (instanceId: string) => this.authCarryFromInstance(instanceId),
        [CH.authExportBundle]: () => this.authExportBundle(),
        [CH.authImportBundle]: (bundleBase64: string) => this.authImportBundle(bundleBase64),
        [CH.authSaveBundle]: () => this.authSaveBundle(),
        [CH.authImportPickedBundle]: () => this.authImportPickedBundle(),
        /** Live Collab hosting is terminal-tab only (issue #686): the tracker
         * drives omp's own registry CLI and the PTY keystroke route. */
        [CH.collabList]: () => this.sessions.collabSnapshots(),
        [CH.collabShare]: (tabId: string, access: CollabAccess) =>
          this.sessions.collabShare(tabId, access),
        [CH.collabStop]: (tabId: string) => this.sessions.collabStop(tabId),
        [CH.collabLink]: (tabId: string, view: boolean) => this.sessions.collabLink(tabId, view),
        [CH.nativeShareCreate]: (
          tabId: string,
          role: NativeShareRole,
          ttlMs: number,
          opts?: NativeShareCreateOptions,
        ) => this.nativeShare.createShare(tabId, role, ttlMs, opts),
        [CH.nativeShareRevokeLink]: (shareId: string, removeGuests: boolean) =>
          this.nativeShare.revokeLink(shareId, removeGuests),
        [CH.nativeShareSetGuestRole]: (guestId: string, role: NativeShareRole) =>
          this.nativeShare.setGuestRole(guestId, role),
        [CH.nativeShareStop]: (tabId: string) => this.nativeShare.stopShare(tabId),
        [CH.nativeShareKick]: (guestId: string) => this.nativeShare.kickGuest(guestId),
        [CH.nativeShareList]: () => this.nativeShare.list(),
        [CH.nativeShareInventory]: () => {
          if (scope !== "desktop" || currentRemoteAuth() !== null) {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          }
          return this.#computeNativeShareInventory();
        },
        [CH.nativeShareRetrySaves]: () => {
          if (scope !== "desktop" || currentRemoteAuth() !== null) {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          }
          this.nativeShare.retryDirtySaves();
          this.sharedSketches.flush();
          return this.#computeNativeShareInventory();
        },
        [CH.nativeSharePurge]: (revision: string) => {
          if (scope !== "desktop" || currentRemoteAuth() !== null) {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          }
          return this.#purgeNativeShare(revision);
        },
        [CH.nativeShareCreateProject]: (
          projectCwd: string,
          instanceId: string | null,
          role: NativeShareRole,
          ttlMs: number,
          opts?: NativeShareCreateOptions,
        ) => this.nativeShare.createProjectShare(projectCwd, instanceId, role, ttlMs, opts),
        [CH.nativeShareStopProject]: (projectCwd: string, instanceId: string | null) =>
          this.nativeShare.stopProjectShare(projectCwd, instanceId),
        [CH.nativeShareListProjects]: () => this.nativeShare.listProjects(),
        [CH.sharePeopleGetState]: () => this.nativeShare.getPeopleState(),
        [CH.sharePeopleSetApprovalDefault]: (requireApproval: boolean) =>
          this.nativeShare.setRequireApprovalByDefault(requireApproval),
        [CH.sharePeopleCreatePerson]: (input) => this.nativeShare.createPerson(input),
        [CH.sharePeopleUpdatePerson]: (personId, patch) =>
          this.nativeShare.updatePerson(personId, patch),
        [CH.sharePeopleDeletePerson]: (personId) => this.nativeShare.deletePerson(personId),
        [CH.sharePeopleSuspendPerson]: (personId) => this.nativeShare.suspendPerson(personId),
        [CH.sharePeopleRestorePerson]: (personId) => this.nativeShare.restorePerson(personId),
        [CH.sharePeopleRevokePersonAccess]: (personId) =>
          this.nativeShare.revokePersonAccess(personId),
        [CH.sharePeopleRotateCredentials]: (personId) =>
          this.nativeShare.rotatePersonCredentials(personId),
        [CH.sharePeopleIssueInvite]: (personId, options) =>
          this.nativeShare.issuePersonInvite(personId, options),
        [CH.sharePeopleRevokeInvite]: (personId) => this.nativeShare.revokePersonInvite(personId),
        [CH.sharePeopleApproveDevice]: (personId, deviceId) =>
          this.nativeShare.approveMemberDevice(personId, deviceId),
        [CH.sharePeopleDenyDevice]: (personId, deviceId) =>
          this.nativeShare.denyMemberDevice(personId, deviceId),
        [CH.sharePeopleRevokeDevice]: (personId, deviceId) =>
          this.nativeShare.revokeMemberDevice(personId, deviceId),
        [CH.sharePeopleSetPersonGrants]: (personId, grants) =>
          this.nativeShare.setPersonGrants(personId, grants),
        [CH.sharePeopleCreateGroup]: (input) => this.nativeShare.createGroup(input),
        [CH.sharePeopleUpdateGroup]: (groupId, patch) =>
          this.nativeShare.updateGroup(groupId, patch),
        [CH.sharePeopleDeleteGroup]: (groupId) => this.nativeShare.deleteGroup(groupId),
        [CH.sharePeopleSetGroupMembers]: (groupId, memberPersonIds) =>
          this.nativeShare.setGroupMembers(groupId, memberPersonIds),
        [CH.sharePeopleSetGroupGrants]: (groupId, grants) =>
          this.nativeShare.setGroupGrants(groupId, grants),
        [CH.nativeShareSendChat]: (tabId: string, text: string) => {
          const auth = currentRemoteAuth();
          if (auth?.kind === "guest") {
            if (!guestCanParticipateTab(auth, tabId, this.nativeShare.isEligibleSession)) {
              throw new Error("Forbidden");
            }
            return this.nativeShare.appendChatMessage(
              tabId,
              { kind: "guest", id: auth.guestId, name: auth.displayName },
              text,
            );
          }
          return this.nativeShare.appendChatMessage(
            tabId,
            { kind: "host", id: "host", name: os.hostname() },
            text,
          );
        },
        [CH.nativeShareGetChat]: (tabId: string) => this.nativeShare.getChatMessages(tabId),
        [CH.nativeShareGetReview]: (tabId: string) =>
          this.nativeShare.getReview(currentRemoteAuth(), tabId),
        [CH.nativeShareEditReview]: (tabId: string, edit: ReviewEdit) =>
          this.nativeShare.editReview(currentRemoteAuth(), tabId, edit),
        [CH.sharedDocList]: (tabId: string) =>
          this.nativeShare.sharedDocList(currentRemoteAuth(), tabId),
        [CH.sharedDocOpen]: (tabId: string, docId: SharedDocId) =>
          this.nativeShare.sharedDocOpen(currentRemoteAuth(), tabId, docId),
        [CH.sharedDocSync]: (tabId: string, docId: SharedDocId, cursor: DocSyncCursor) =>
          this.nativeShare.sharedDocSync(currentRemoteAuth(), tabId, docId, cursor),
        [CH.sharedDocApply]: (tabId: string, docId: SharedDocId, op: SharedDocOp) =>
          this.nativeShare.sharedDocApply(currentRemoteAuth(), tabId, docId, op),
        [CH.sharedDocUndo]: (tabId: string, docId: SharedDocId, groupId: string, direction: "undo" | "redo") =>
          this.nativeShare.sharedDocUndo(currentRemoteAuth(), tabId, docId, groupId, direction),
        [CH.sharedDocSendToAgent]: (tabId: string, selection: SharedDocSendSelection) => {
          this.nativeShare.prepareSharedDocSend(currentRemoteAuth(), tabId, selection);
          return { ok: true as const };
        },
        [CH.sharedDocOwnerEdit]: (edit: SharedDocEdit) =>
          this.nativeShare.ownerEditSharedDoc(edit),
        [CH.sharedDocOwnerGrants]: (tabId: string) =>
          this.nativeShare.sharedDocOwnerGrants(tabId),
        [CH.sharedArtifactList]: (tabId: string) =>
          this.nativeShare.sharedArtifactList(currentRemoteAuth(), tabId),
        [CH.sharedArtifactOpen]: (tabId: string, shareArtifactId: SharedArtifactId) =>
          this.nativeShare.sharedArtifactOpen(currentRemoteAuth(), tabId, shareArtifactId),
        [CH.sharedArtifactSync]: (
          tabId: string,
          shareArtifactId: SharedArtifactId,
          cursor: SharedArtifactSyncCursor,
        ) =>
          this.nativeShare.sharedArtifactSync(currentRemoteAuth(), tabId, shareArtifactId, cursor),
        [CH.sharedArtifactSubscribe]: (
          tabId: string,
          shareArtifactId: SharedArtifactId,
          subscribed: boolean,
        ) =>
          this.nativeShare.sharedArtifactSubscribe(
            currentRemoteAuth(),
            tabId,
            shareArtifactId,
            subscribed,
          ),
        [CH.sharedArtifactPatchState]: (
          tabId: string,
          shareArtifactId: SharedArtifactId,
          op: SharedArtifactPatchOp,
        ) =>
          this.nativeShare.sharedArtifactPatchState(
            currentRemoteAuth(),
            tabId,
            shareArtifactId,
            op,
          ),
        [CH.sharedArtifactPreviewPublish]: (tabId: string, artifactId: string) =>
          this.nativeShare.previewSharedArtifactPublish(tabId, artifactId),
        [CH.sharedArtifactOwnerEdit]: (edit: SharedArtifactOwnerEdit) =>
          this.nativeShare.ownerEditSharedArtifact(edit),
        [CH.sharedArtifactOwnerGrants]: (tabId: string) =>
          this.nativeShare.sharedArtifactOwnerGrants(tabId),
        [CH.sharedSketchList]: (tabId) => this.sharedSketches.list(currentRemoteAuth(), tabId),
        [CH.sharedSketchOpen]: (tabId, sketchId) => this.sharedSketches.open(currentRemoteAuth(), tabId, sketchId),
        [CH.sharedSketchBase]: (tabId, sketchId) => this.sharedSketches.base(currentRemoteAuth(), tabId, sketchId),
        [CH.sharedSketchEdit]: (tabId, sketchId, edit) =>
          this.sharedSketches.edit(currentRemoteAuth(), tabId, sketchId, edit),
        [CH.sharedSketchCreate]: (tabId, size, base) =>
          this.sharedSketches.create(currentRemoteAuth(), tabId, size, base),
        [CH.sharedSketchRename]: (tabId, sketchId, title) =>
          this.sharedSketches.rename(currentRemoteAuth(), tabId, sketchId, title),
        [CH.sharedSketchRemove]: (tabId, sketchId) =>
          this.sharedSketches.remove(currentRemoteAuth(), tabId, sketchId),
        [CH.sharedSketchRetrySave]: (tabId, sketchId) =>
          this.sharedSketches.retrySave(currentRemoteAuth(), tabId, sketchId),
        [CH.sharedSketchAgentAccess]: (tabId) => {
          const auth = currentRemoteAuth();
          this.nativeShare.authorizeSharedSketch(auth, tabId, "read");
          const state = this.sessions.getCanvasAccess("shared", tabId);
          if (auth?.kind !== "guest") return state;
          return { level: state.level, blockedReason: null, generation: "" };
        },
        [CH.sharedSketchSetAgentAccess]: (tabId, level, generation) => {
          this.nativeShare.authorizeSharedSketch(currentRemoteAuth(), tabId, "host");
          return this.sessions.setCanvasAccess("shared", tabId, level, generation);
        },
        [CH.soloSketchList]: (tabId) => {
          const sheets = this.soloSketches.list(currentRemoteAuth(), tabId);
          const accessState = this.sessions.getCanvasAccess("solo", tabId);
          return {
            sheets,
            access: accessState.level,
            blockedReason: accessState.blockedReason,
            generation: accessState.generation,
          };
        },
        [CH.soloSketchOpen]: (tabId, sketchId) => this.soloSketches.open(currentRemoteAuth(), tabId, sketchId),
        [CH.soloSketchBase]: (tabId, sketchId) => this.soloSketches.base(currentRemoteAuth(), tabId, sketchId),
        [CH.soloSketchCreate]: (tabId, doc, base, title) =>
          this.soloSketches.create(currentRemoteAuth(), tabId, doc, base, title),
        [CH.soloSketchRename]: (tabId, sketchId, title) =>
          this.soloSketches.rename(currentRemoteAuth(), tabId, sketchId, title),
        [CH.soloSketchRemove]: (tabId, sketchId) => this.soloSketches.remove(currentRemoteAuth(), tabId, sketchId),
        [CH.soloSketchRetrySave]: (tabId, sketchId) =>
          this.soloSketches.retrySave(currentRemoteAuth(), tabId, sketchId),
        [CH.soloSketchEdit]: (tabId, sketchId, edit) =>
          this.soloSketches.ownerEdit(currentRemoteAuth(), tabId, sketchId, edit),
        [CH.soloSketchSetAccess]: (tabId, level, generation) => {
          const auth = currentRemoteAuth();
          if (auth !== null && auth.kind === "guest") throw new Error("Forbidden");
          if (!this.registry.sessions.some((s) => s.tabId === tabId)) {
            throw new Error("You + agent canvases are only available on local desktop sessions.");
          }
          return this.sessions.setCanvasAccess("solo", tabId, level, generation);
        },
        [CH.nativeShareGetQueueOwners]: (tabId: string) => this.nativeShare.getQueueOwners(tabId),
        [CH.nativeShareStartSession]: async (
          projectHandle: string,
        ): Promise<GuestSessionLaunchResult> => {
          const auth = currentRemoteAuth();
          if (auth?.kind !== "guest") throw new Error("Forbidden");
          const verified = this.nativeShare.verifyCollaboratorStartAuth(auth, projectHandle);
          if (!verified.ok) {
            return { ok: false, code: verified.code, message: verified.message };
          }
          const { projectCwd, instanceId, projectKey, launchPolicy, actor } = verified;

          // Verify owning host & registered project.
          let isGitRepo: boolean;
          let projectWorkspacePolicy: "auto" | "worktree" | "checkout" | null;
          let checkoutOccupied = false;
          let liveCollaboratorStarted = 0;

          if (instanceId === null) {
            const proj = this.registry.projects.find((p) => p.path === projectCwd);
            if (!proj) {
              return { ok: false, code: "not_found", message: "Project is no longer registered on this host." };
            }
            isGitRepo = fs.existsSync(path.join(projectCwd, ".git"));
            projectWorkspacePolicy = proj.workspacePolicy ?? null;
            for (const s of this.registry.sessions) {
              if (s.projectCwd !== projectCwd) continue;
              const isLive = this.sessions.liveEntry(s.tabId) !== undefined;
              if (!isLive) continue;
              if (s.worktree === null) checkoutOccupied = true;
              if (s.sharedLaunch?.startedBy != null) liveCollaboratorStarted += 1;
            }
          } else {
            const inst = this.remoteInstances.summaries().find((r) => r.id === instanceId);
            if (!inst) {
              return { ok: false, code: "not_found", message: "Owning host is no longer configured." };
            }
            if (inst.status !== "joined") {
              return {
                ok: false,
                code: "host_offline",
                message: `${inst.nickname} is offline. Sessions cannot be started until it reconnects.`,
              };
            }
            const group = inst.projects.find((g) => g.project.path === projectCwd);
            if (!group) {
              return {
                ok: false,
                code: "not_found",
                message: `Project is not available on ${inst.nickname}.`,
              };
            }
            projectWorkspacePolicy = group.project.workspacePolicy ?? null;
            isGitRepo = true;
            for (const s of group.sessions) {
              if (s.live !== "live") continue;
              if (s.worktree === null) checkoutOccupied = true;
              if (s.sharedLaunch?.startedBy != null) liveCollaboratorStarted += 1;
            }
          }

          // Synchronous concurrency slot reservation.
          const maxConcurrent =
            launchPolicy.maxConcurrentSessions ?? DEFAULT_SHARE_LAUNCH_MAX_CONCURRENT;
          const inflight = this.#inflightStartCountByProject.get(projectKey) ?? 0;
          if (liveCollaboratorStarted + inflight >= maxConcurrent) {
            return {
              ok: false,
              code: "limit_reached",
              message: `Concurrent collaborator session limit (${maxConcurrent}) reached for this project.`,
            };
          }
          this.#inflightStartCountByProject.set(projectKey, inflight + 1);
          let slotReleased = false;
          const releaseInflightSlot = (): void => {
            if (slotReleased) return;
            slotReleased = true;
            const cur = this.#inflightStartCountByProject.get(projectKey) ?? 1;
            if (cur <= 1) {
              this.#inflightStartCountByProject.delete(projectKey);
            } else {
              this.#inflightStartCountByProject.set(projectKey, cur - 1);
            }
          };

          try {
            const pinnedApprovalMode: Exclude<ApprovalMode, "yolo"> = "write";

            const effectiveWorkspace =
              launchPolicy.workspace === "inherit"
                ? (projectWorkspacePolicy ?? this.registry.getSetting("workspacePolicy") ?? "auto")
                : launchPolicy.workspace;
            let worktree: SpawnWorktree = null;
            if (effectiveWorkspace === "worktree") {
              if (!isGitRepo) {
                return {
                  ok: false,
                  code: "launch_failed",
                  message:
                    "Worktree isolation is required by the host, but this project is not a git repository.",
                };
              }
              worktree = {
                mint: {
                  branch: `omp-ui/shared-${randomBytes(4).toString("hex")}`,
                  baseRef: null,
                  baseBranch: null,
                },
              };
            } else if (effectiveWorkspace === "auto" && checkoutOccupied && isGitRepo) {
              worktree = {
                mint: {
                  branch: `omp-ui/shared-${randomBytes(4).toString("hex")}`,
                  baseRef: null,
                  baseBranch: null,
                },
              };
            }

            const warnCostUsd =
              launchPolicy.maxCostUsd !== null
                ? Math.round(launchPolicy.maxCostUsd * 80) / 100
                : null;

            const req: SpawnRequest = {
              origin: "new",
              mode: "rpc-ui",
              projectCwd,
              advisor: this.registry.getSetting("defaultAdvisor"),
              cols: 80,
              rows: 24,
              worktree,
              ...(launchPolicy.model !== null ? { preferredModel: launchPolicy.model } : {}),
              sharedLaunch: {
                startedBy: actor,
                approvalMode: pinnedApprovalMode,
                maxCostUsd: launchPolicy.maxCostUsd,
                warnCostUsd,
              },
            };

            const answer: SpawnAnswer =
              instanceId === null
                ? await this.sessions.spawn(req)
                : ((await this.remoteInstances.request(instanceId, CH.spawnSession, [req])) as SpawnAnswer);
            const tabId = answer.tabId;
            if (instanceId === null) {
              // Local session is already live and counted in liveCollaboratorStarted.
              releaseInflightSlot();
            }

            // Post-flight revocation check.
            const postCheck = this.nativeShare.verifyCollaboratorStartAuth(auth, projectHandle);
            if (!postCheck.ok) {
              releaseInflightSlot();
              try {
                if (instanceId === null) {
                  await this.sessions.deleteSession(tabId, true);
                } else {
                  await this.remoteInstances.request(instanceId, CH.deleteSession, [tabId, true]);
                }
              } catch (rollbackErr) {
                console.warn(
                  `[native-share] revocation rollback deleteSession failed for tab ${tabId}:`,
                  rollbackErr,
                );
              }
              return { ok: false, code: "revoked", message: postCheck.message };
            }

            this.#remoteShareSessionIndex = null;
            this.broadcast();
            return { ok: true, tabId };
          } catch (err) {
            console.warn("[native-share] collaborator start failed:", err);
            const rawMsg = err instanceof Error ? err.message : "";
            const message = rawMsg.includes("No model provider is configured")
              ? "No model provider is configured on the host."
              : "Failed to start session on the host.";
            return {
              ok: false,
              code: "launch_failed",
              message,
            };
          } finally {
            releaseInflightSlot();
          }
        },
        [CH.nativeShareResumeSession]: async (
          tabId: string,
        ): Promise<GuestSessionLaunchResult> => {
          const auth = currentRemoteAuth();
          if (auth?.kind !== "guest") throw new Error("Forbidden");
          const verified = this.nativeShare.verifyCollaboratorResumeAuth(auth, tabId);
          if (!verified.ok) {
            return { ok: false, code: verified.code, message: verified.message };
          }
          const { instanceId, launchPolicy, actor } = verified;

          if (instanceId !== null) {
            const inst = this.remoteInstances.summaries().find((r) => r.id === instanceId);
            if (!inst) {
              return { ok: false, code: "not_found", message: "Owning host is no longer configured." };
            }
            if (inst.status !== "joined") {
              return {
                ok: false,
                code: "host_offline",
                message: `${inst.nickname} is offline. Sessions cannot be resumed until it reconnects.`,
              };
            }
          }

          // Check if already live and no resume is in flight.
          const resolvedSession = this.resolveShareSession(tabId);
          if (
            resolvedSession &&
            resolvedSession.status === "live-eligible" &&
            !this.#inflightCollaboratorResumes.has(tabId)
          ) {
            const warnCostUsd =
              launchPolicy.maxCostUsd !== null
                ? Math.round(launchPolicy.maxCostUsd * 80) / 100
                : null;
            const liveReq: SpawnRequest = {
              origin: "resume",
              resumeTabId: tabId,
              mode: "rpc-ui",
              cols: 80,
              rows: 24,
              sharedResume: {
                resumedBy: actor,
                approvalFloor: "write",
                maxCostUsd: launchPolicy.maxCostUsd,
                warnCostUsd,
              },
            };
            try {
              if (instanceId === null) {
                await this.sessions.spawn(liveReq);
              } else {
                await this.remoteInstances.request(instanceId, CH.spawnSession, [liveReq]);
              }
            } catch (err) {
              console.warn("[native-share] collaborator live-resume pin failed:", err);
              return {
                ok: false,
                code: "launch_failed",
                message: "Failed to resume session on the host.",
              };
            }
            return { ok: true, tabId };
          }

          // Spending limit pre-check.
          const positiveMin = (
            ...vals: Array<number | null | undefined>
          ): number | null => {
            let best: number | null = null;
            for (const v of vals) {
              if (typeof v === "number" && Number.isFinite(v) && v > 0) {
                best = best === null ? v : Math.min(best, v);
              }
            }
            return best;
          };
          const localRec =
            instanceId === null
              ? this.registry.sessions.find((s) => s.tabId === tabId)
              : undefined;
          const remoteSummary =
            instanceId !== null
              ? this.remoteInstances
                  .summaries()
                  .find((r) => r.id === instanceId)
                  ?.projects.flatMap((g) => g.sessions)
                  .find((s) => s.tabId === tabId)
              : undefined;
          const effectiveMaxCostUsd = positiveMin(
            launchPolicy.maxCostUsd,
            localRec?.sharedLaunch?.maxCostUsd,
            remoteSummary?.sharedLaunch?.maxCostUsd,
          );
          if (effectiveMaxCostUsd !== null) {
            let currentCostUsd = 0;
            if (instanceId === null) {
              const liveSnap = this.sessions.sessionSpendSnapshot(tabId);
              if (liveSnap?.available === true) {
                currentCostUsd = liveSnap.total.cost;
              } else if (localRec) {
                try {
                  const loc = await resolveSessionLocation(
                    this.sessionsRoot,
                    this.archiveRoot,
                    localRec.lineageDir,
                    localRec.sessionId,
                  );
                  if (loc.where !== "missing") {
                    const diskSpend = await this.spendCache.read(loc);
                    currentCostUsd = diskSpend?.cost ?? 0;
                  }
                } catch (spendErr) {
                  console.warn(
                    `[native-share] could not read local spend for tab ${tabId}:`,
                    spendErr,
                  );
                }
              }
            } else {
              currentCostUsd = remoteSummary?.spend?.cost ?? 0;
            }
            if (currentCostUsd >= effectiveMaxCostUsd) {
              return {
                ok: false,
                code: "limit_reached",
                message: `This session has reached its $${effectiveMaxCostUsd.toFixed(2)} spending cap.`,
              };
            }
          }

          // Single-flight concurrent resume coalescing.
          let entry = this.#inflightCollaboratorResumes.get(tabId);
          const waiterId = `${auth.guestId}:${randomBytes(4).toString("hex")}`;
          if (!entry) {
            const warnCostUsd =
              launchPolicy.maxCostUsd !== null
                ? Math.round(launchPolicy.maxCostUsd * 80) / 100
                : null;
            const req: SpawnRequest = {
              origin: "resume",
              resumeTabId: tabId,
              mode: "rpc-ui",
              cols: 80,
              rows: 24,
              sharedResume: {
                resumedBy: actor,
                approvalFloor: "write",
                maxCostUsd: launchPolicy.maxCostUsd,
                warnCostUsd,
              },
            };
            const waiters = new Map<string, { auth: NativeShareGuestAuth }>();
            const promise = (async (): Promise<GuestSessionLaunchResult> => {
              try {
                if (instanceId === null) {
                  await this.sessions.spawn(req);
                } else {
                  await this.remoteInstances.request(instanceId, CH.spawnSession, [req]);
                }
                return { ok: true, tabId };
              } catch (err) {
                console.warn("[native-share] collaborator resume failed:", err);
                return {
                  ok: false,
                  code: "launch_failed",
                  message: "Failed to resume session on the host.",
                };
              }
            })();
            entry = { promise, waiters, settled: false, remainingWaiters: 0, anyAuthorized: false };
            this.#inflightCollaboratorResumes.set(tabId, entry);
          }
          const joinedExisting = entry.remainingWaiters > 0;
          entry.waiters.set(waiterId, { auth });
          entry.remainingWaiters += 1;

          const result = await entry.promise;
          const postCheck = result.ok
            ? this.nativeShare.verifyCollaboratorResumeAuth(auth, tabId)
            : null;
          if (postCheck?.ok) {
            entry.anyAuthorized = true;
            // If this caller joined an earlier in-flight resume with a stricter policy,
            // enforce its non-yolo approval floor and tighter spend cap before returning.
            if (joinedExisting && launchPolicy.maxCostUsd !== null) {
              const warnCostUsd = Math.round(launchPolicy.maxCostUsd * 80) / 100;
              const tightenReq: SpawnRequest = {
                origin: "resume",
                resumeTabId: tabId,
                mode: "rpc-ui",
                cols: 80,
                rows: 24,
                sharedResume: {
                  resumedBy: actor,
                  approvalFloor: "write",
                  maxCostUsd: launchPolicy.maxCostUsd,
                  warnCostUsd,
                },
              };
              try {
                if (instanceId === null) {
                  await this.sessions.spawn(tightenReq);
                } else {
                  await this.remoteInstances.request(instanceId, CH.spawnSession, [tightenReq]);
                }
              } catch (err) {
                console.warn("[native-share] collaborator resume tighten failed:", err);
              }
            }
          }
          entry.remainingWaiters -= 1;

          if (entry.remainingWaiters <= 0) {
            if (this.#inflightCollaboratorResumes.get(tabId) === entry) {
              this.#inflightCollaboratorResumes.delete(tabId);
            }
            if (result.ok && !entry.anyAuthorized) {
              // Zero authorized callers remain: re-hibernate without settling.
              try {
                if (instanceId === null) {
                  await this.sessions.parkRevokedResume(tabId);
                } else {
                  await this.remoteInstances.request(instanceId, CH.parkRevokedResume, [tabId]);
                }
              } catch (rollbackErr) {
                console.warn(
                  `[native-share] revocation rollback parkRevokedResume failed for tab ${tabId}:`,
                  rollbackErr,
                );
              }
            }
          }

          if (!result.ok) return result;
          if (!postCheck?.ok) {
            return {
              ok: false,
              code: "revoked",
              message: postCheck?.message ?? "Your access was revoked while resuming.",
            };
          }
          this.#remoteShareSessionIndex = null;
          this.broadcast();
          return { ok: true, tabId };
        },
        [CH.parkRevokedResume]: async (tabId: string): Promise<boolean> => {
          return this.sessions.parkRevokedResume(tabId);
        },
        [CH.nativeShareAbort]: async (tabId: string): Promise<NativeShareRestoredDrafts> => {
          const auth = currentRemoteAuth();
          if (
            auth?.kind !== "guest" ||
            !guestCanParticipateTab(auth, tabId, this.nativeShare.isEligibleSession)
          ) {
            throw new Error("Forbidden");
          }
          const ownerInstanceId = this.remoteInstances.ownerOf(tabId);
          const owned = this.nativeShare.queueLedger.entriesOwnedBy(tabId, "guest", auth.guestId);
          const steering: NativeShareRestoredEntry[] = [];
          const followUp: NativeShareRestoredEntry[] = [];
          let imagesDropped = false;
          let truncated = false;
          const replies = await Promise.all(
            owned.map((item) => {
              const reqPromise =
                ownerInstanceId !== null
                  ? this.remoteInternalRpcRequest(ownerInstanceId, tabId, {
                      type: "remove_queued_message",
                      message: item.rawText,
                      queue: item.queue,
                    })
                  : this.sessions.internalRpcRequest(tabId, {
                      type: "remove_queued_message",
                      message: item.rawText,
                      queue: item.queue,
                    });
              return reqPromise.then((reply) => ({ item, reply }));
            }),
          );
          if (ownerInstanceId !== null && replies.some(({ reply }) => reply === null)) {
            throw new Error(
              "Timed out withdrawing queued messages from the remote host before aborting.",
            );
          }
          for (const { item, reply } of replies) {
            const data =
              reply && typeof reply.data === "object" && reply.data !== null
                ? (reply.data as Record<string, unknown>)
                : null;
            if (reply !== null && reply.success !== false && data?.removed === true) {
              const rawText = typeof data.text === "string" ? data.text : item.rawText;
              const { text: afterPrefix } = splitGuestPromptPrefix(rawText);
              const { text: cleaned } = splitChatDigestContext(afterPrefix);
              const images = Array.isArray(data.images)
                ? (data.images as Array<{ type: "image"; data: string; mimeType: string }>)
                : [];
              if (data.imagesDropped === true) imagesDropped = true;
              if (data.truncated === true) truncated = true;
              (item.queue === "steering" ? steering : followUp).push({ text: cleaned, images });
            }
          }
          if (ownerInstanceId !== null) {
            if (!this.remoteInstances.tryNotify(ownerInstanceId, CH.rpcSend, [tabId, { type: "abort" }])) {
              throw new Error("Remote host connection dropped before sending abort.");
            }
          } else {
            this.sessions.clientRpcSend(tabId, { type: "abort" });
          }
          return { steering, followUp, imagesDropped, truncated };
        },
        [CH.nativeShareUploadAttachment]: (tabId: string, req: GuestUploadRequest) => {
          const auth = currentRemoteAuth();
          if (
            auth?.kind !== "guest" ||
            auth.role !== "participant" ||
            !guestCanAccessTab(auth, tabId, this.nativeShare.isEligibleSession)
          ) {
            throw new Error("Forbidden");
          }
          return this.nativeShare.uploadGuestAttachment(tabId, auth.guestId, req);
        },
        [CH.nativeShareDiff]: async (tabId: string): Promise<GuestBranchDiff> => {
          const { cwd, base, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          const diff = (
            ownerInstanceId !== null
              ? await this.remoteInstances.request(ownerInstanceId, CH.getBranchDiff, [cwd, base])
              : await readBranchDiff(cwd, base)
          ) as Awaited<ReturnType<typeof readBranchDiff>>;
          return {
            isRepo: diff.repoRoot !== null,
            branch: diff.branch,
            baseRef: diff.baseRef,
            mergeBase: diff.mergeBase,
            diff: diff.diff,
            untracked: diff.untracked,
          };
        },
        [CH.nativeShareDiffStat]: async (tabId: string): Promise<GuestBranchDiffStat> => {
          const { cwd, base, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          const stat = (
            ownerInstanceId !== null
              ? await this.remoteInstances.request(ownerInstanceId, CH.getBranchDiffStat, [cwd, base])
              : await readBranchDiffStat(cwd, base)
          ) as Awaited<ReturnType<typeof readBranchDiffStat>>;
          return {
            isRepo: stat.repoRoot !== null,
            added: stat.added,
            removed: stat.removed,
            uncommittedFiles: stat.uncommittedFiles,
          };
        },
        [CH.nativeShareDiffFileLines]: async (
          tabId: string,
          relPath: string,
          startLine: number,
          endLine: number,
        ) => {
          const safeRel = validateStrictGuestRelPath(relPath);
          const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          if (ownerInstanceId !== null) {
            return (await this.remoteInstances.request(ownerInstanceId, CH.getBranchFileLines, [
              cwd,
              safeRel,
              startLine,
              endLine,
            ])) as Awaited<ReturnType<typeof readBranchFileLines>>;
          }
          return readBranchFileLines(cwd, safeRel, startLine, endLine, { strictRoot: true });
        },
        [CH.nativeShareReadFile]: async (tabId: string, filePath: string) => {
          const safeRel = validateStrictGuestRelPath(filePath);
          const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          const result = (
            ownerInstanceId !== null
              ? await this.remoteInstances.request(ownerInstanceId, CH.readProjectFile, [cwd, safeRel])
              : await readProjectFile(cwd, safeRel, {
                  strictRoot: true,
                  allowOutside: false,
                })
          ) as Awaited<ReturnType<typeof readProjectFile>>;
          if (!result.ok) return result;
          return { ...result, absPath: "" };
        },
        [CH.nativeShareReadFileBytes]: async (tabId: string, filePath: string) => {
          const safeRel = validateStrictGuestRelPath(filePath);
          const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          const result = (
            ownerInstanceId !== null
              ? await this.remoteInstances.request(ownerInstanceId, CH.readProjectFileBytes, [
                  cwd,
                  safeRel,
                ])
              : await readProjectFileBytes(cwd, safeRel, {
                  strictRoot: true,
                  allowOutside: false,
                  forbiddenRoots: this.editorForbiddenWriteRoots(),
                })
          ) as Awaited<ReturnType<typeof readProjectFileBytes>>;
          if (!result.ok) return result;
          return { ...result, absPath: "" };
        },
        [CH.nativeShareCheckFiles]: async (tabId: string, filePaths: string[]) => {
          const safePaths = filePaths.map((p) => validateStrictGuestRelPath(p));
          const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          if (ownerInstanceId !== null) {
            return (await this.remoteInstances.request(ownerInstanceId, CH.checkProjectFiles, [
              cwd,
              safePaths,
            ])) as string[];
          }
          return checkProjectFiles(cwd, safePaths, { strictRoot: true, allowOutside: false });
        },
        [CH.nativeShareListFiles]: async (tabId: string) => {
          const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
          if (ownerInstanceId !== null) {
            const result = (await this.remoteInstances.request(
              ownerInstanceId,
              CH.listProjectFiles,
              [cwd],
            )) as Awaited<ReturnType<typeof listProjectFiles>>;
            return result.files;
          }
          const result = await listProjectFiles(cwd);
          return result.files;
        },
        ...(scope === "remote" ? {
          // Desktop-local OS shell actions (finding N4): placed after the main
          // table entries so they override them for remote clients.
          [CH.openPath]: () => {
            throw new Error("Opening local files is only available in the desktop app.");
          },
          [CH.showPathInFolder]: () => {
            throw new Error("Revealing local files is only available in the desktop app.");
          },
          [CH.openProject]: () => {
            throw new Error("Opening local projects is only available in the desktop app.");
          },
          [CH.answerSecretRequestNew]: () => {
            throw new Error("Entering a new session secret is only available in the desktop app hosting this session.");
          },
          [CH.fleetPeerCreateInvite]: () => {
            throw new Error("Creating Fleet pairing invites is only available in the desktop app.");
          },
          [CH.fleetPeerRevoke]: () => {
            throw new Error("Revoking Fleet peers is only available in the desktop app.");
          },
          [CH.fleetAcceptReturnInvite]: () => {
            throw new Error("Accepting Fleet return invites is only available in the desktop app.");
          },
          [CH.fleetDismissReturnInvite]: () => {
            throw new Error("Dismissing Fleet return invites is only available in the desktop app.");
          },
          [CH.setRemoteTlsMode]: () => {
            throw new Error("Changing remote TLS mode is only available in the desktop app.");
          },
          [CH.setRemoteAdvertiseLan]: () => {
            throw new Error("Changing LAN discovery advertisement is only available in the desktop app.");
          },
          [CH.setRemotePublicOrigin]: () => {
            throw new Error("Changing Public share URL is only available in the desktop app.");
          },
          [CH.managedShareGetState]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareConfigureRelay]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareStart]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareStop]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareCheckCloudflared]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareConfigureCloudflaredNamed]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareCloudflaredLogin]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareCloudflaredCancelLogin]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.managedShareCloudflaredDisconnect]: () => {
            throw new Error("Managed HTTPS sharing is only available in the desktop app.");
          },
          [CH.remoteTailscaleInfo]: () => {
            throw new Error("Tailscale Serve info is only available in the desktop app.");
          },
          [CH.fleetDiscoverPeers]: () => {
            throw new Error("Fleet peer discovery is only available in the desktop app.");
          },
          [CH.fleetPullBranch]: () => {
            throw new Error("Pulling a remote fleet branch is only available in the desktop app.");
          },
          [CH.fleetPickProjectRoot]: () => {
            throw new Error("Picking a Fleet project root folder is only available in the desktop app.");
          },
          [CH.nativeShareCreate]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareCreateProject]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareStopProject]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareListProjects]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareRevokeLink]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareSetGuestRole]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareStop]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareKick]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareList]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareInventory]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeShareRetrySaves]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.nativeSharePurge]: () => {
            throw new Error("Native session sharing can only be managed in the desktop app.");
          },
          [CH.sharePeopleGetState]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleSetApprovalDefault]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleCreatePerson]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleUpdatePerson]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleDeletePerson]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleSuspendPerson]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleRestorePerson]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleRevokePersonAccess]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleRotateCredentials]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleIssueInvite]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleRevokeInvite]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleApproveDevice]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleDenyDevice]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleRevokeDevice]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleSetPersonGrants]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleCreateGroup]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleUpdateGroup]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleDeleteGroup]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleSetGroupMembers]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
          [CH.sharePeopleSetGroupGrants]: () => {
            throw new Error("People and access can only be managed in the desktop app.");
          },
        } : {}),
      },
      notify: {
        [CH.sharedDocPresence]: (tabId: string, docId: SharedDocId, cursor: SharedDocCursor | null) => {
          this.nativeShare.setSharedDocPresence(currentRemoteAuth(), tabId, docId, cursor);
        },
        [CH.sharedDocClearPresence]: (tabId: string, docId: SharedDocId) => {
          this.nativeShare.clearSharedDocPresence(currentRemoteAuth(), tabId, docId);
        },
        [CH.sharedSketchPointer]: (tabId, sketchId, live) =>
          this.sharedSketches.pointer(currentRemoteAuth(), tabId, sketchId, live),
        [CH.ptyWrite]: (tabId: string, data: string) => this.sessions.ptyWrite(tabId, data),
        [CH.ptyResize]: (tabId: string, cols: number, rows: number) =>
          this.sessions.ptyResize(tabId, cols, rows),
        [CH.shellKill]: (tabId: string) => this.sessions.killShell(tabId),
        [CH.shellWrite]: (tabId: string, data: string) => this.sessions.shellWrite(tabId, data),
        [CH.shellResize]: (tabId: string, cols: number, rows: number) =>
          this.sessions.shellResize(tabId, cols, rows),
        [CH.browserPaneSubscribe]: (tabId: string, clientId: string, on: boolean) =>
          this.sessions.browserPaneSubscribe(tabId, clientId, on),
        [CH.browserPaneResize]: (tabId: string, width: number, height: number) =>
          this.sessions.browserPaneResize(tabId, width, height),
        [CH.browserPaneInput]: (tabId: string, event: BrowserPaneInputEvent) =>
          this.sessions.browserPaneInput(tabId, event),
        [CH.browserPaneNavigate]: (tabId: string, nav: BrowserPaneNavigate) =>
          this.sessions.browserPaneNavigate(tabId, nav),
        [CH.browserPaneSetOpen]: (tabId: string, open: boolean) =>
          this.sessions.browserPaneSetOpen(tabId, open),
        [CH.devicePaneSubscribe]: (tabId: string, clientId: string, on: boolean) =>
          this.sessions.devicePaneSubscribe(tabId, clientId, on),
        [CH.devicePaneInput]: (tabId: string, event: DevicePaneInputEvent) =>
          this.sessions.devicePaneInput(tabId, event),
        [CH.devicePaneSetOpen]: (tabId: string, open: boolean) =>
          this.sessions.devicePaneSetOpen(tabId, open),
        [CH.rpcSend]: (tabId: string, cmd: RpcFrame) => {
          const auth = currentRemoteAuth();
          if (auth?.kind !== "guest") {
            const ownerInstanceId = this.remoteInstances.ownerOf(tabId);
            if (ownerInstanceId !== null && !("reviewSelection" in cmd) && !("reviewGuard" in cmd) &&
                !this.nativeShare.hasTabActivity(tabId)) {
              this.remoteInstances.notify(ownerInstanceId, CH.rpcSend, [tabId, cmd]);
              return;
            }
          }
          void this.handleClientRpcSend(tabId, cmd, auth).catch((err) => {
            console.error("[rpc:send] unhandled dispatch error:", err);
          });
        },
        [CH.agentsProposalConsumed]: (tabId: string) => {
          this.sessions.forgetAgentProposal(tabId);
        },
        [CH.tabViewed]: (clientId: string, tabId: string | null) =>
          this.sessions.setViewedTab(clientId, tabId),
        [CH.reportStallCap]: (tabId: string, paused: boolean) =>
          this.notifier.stallCap(tabId, paused),
        [CH.remoteInstanceNotify]: (instanceId: string, channel: string, args: unknown[]) =>
          this.remoteInstances.notify(instanceId, channel, args),
        [CH.fleetTerminalWrite]: (dispatcherId: string, terminalId: string, data: string) =>
          this.fleetServer.terminalWrite(dispatcherId, terminalId, data),
        [CH.fleetTerminalSize]: (dispatcherId: string, terminalId: string, cols: number, rows: number) =>
          this.fleetServer.terminalSize(dispatcherId, terminalId, cols, rows),
        [CH.fleetTerminalInput]: (terminalId: string, data: string) => this.fleetTerminals.input(terminalId, data),
        [CH.fleetTerminalResize]: (terminalId: string, cols: number, rows: number) =>
          this.fleetTerminals.resize(terminalId, cols, rows),
      },
    } satisfies ChannelTable;
    // Tab-scoped channels reach the instance that owns the tab; a local tab stays local.
    // Per-socket guest gating happens in startRemoteServer's authorizeGuestChannelTable,
    // which knows the authenticated RemoteAuthContext for that connection.
    const routed = routeByTab(table, (id) => this.remoteInstances.ownerOf(id), this.remoteInstances);
    const routedViewed = routed.notify[CH.tabViewed];
    return {
      request: routed.request,
      notify: {
        ...routed.notify,
        // Always run rpc:send through handleClientRpcSend locally first so guest
        // chat digests, queue attribution, attachments, and mentions work on both
        // local and joined remote Fleet tabs.
        [CH.rpcSend]: (tabId: string, cmd: RpcFrame) => {
          const auth = currentRemoteAuth();
          if (auth?.kind !== "guest") {
            const ownerInstanceId = this.remoteInstances.ownerOf(tabId);
            if (ownerInstanceId !== null && !("reviewSelection" in cmd) && !("reviewGuard" in cmd) &&
                !this.nativeShare.hasTabActivity(tabId)) {
              this.remoteInstances.notify(ownerInstanceId, CH.rpcSend, [tabId, cmd]);
              return;
            }
          }
          void this.handleClientRpcSend(tabId, cmd, auth).catch((err) => {
            console.error("[rpc:send] unhandled dispatch error:", err);
          });
        },
        [CH.tabViewed]: (clientId: string, tabId: string | null) => {
          const auth = currentRemoteAuth();
          if (auth?.kind === "guest" && tabId !== null) {
            this.nativeShare.setGuestViewedTab(auth.guestId, tabId);
          }
          routedViewed(clientId, tabId);
        },
      },
    };
  }

  registerIpc(): void {
    const table = this.handlers();
    // Decorate before binding: the IPC transport is the desktop; its viewed reports name the
    // tab the desktop window is showing, the only view state that may suppress or acknowledge
    // an OS notification (issue #271). Remote renderers reach the same handler through the
    // WebSocket transport and never mark the desktop.
    const viewed = table.notify[CH.tabViewed];
    const subscribe = table.notify[CH.browserPaneSubscribe];
    this.desktopPaneSubscribe = subscribe;
    const subscribeDevice = table.notify[CH.devicePaneSubscribe];
    this.desktopPaneSubscribeDevice = subscribeDevice;
    const notify: ChannelTable["notify"] = {
      ...table.notify,
      [CH.browserPaneSubscribe]: (tabId: string, clientId: string, on: boolean) => {
        this.setDesktopPaneSubscription(tabId, clientId, on);
      },
      [CH.devicePaneSubscribe]: (tabId: string, clientId: string, on: boolean) => {
        // Cached frames can arrive synchronously from the routed handler.
        this.desktopDeviceStream.subscribe(tabId, clientId, on);
        subscribeDevice(tabId, clientId, on);
      },
      [CH.tabViewed]: (clientId: string, tabId: string | null) => {
        for (const [id, clients] of this.desktopPaneSubscriptions) {
          if (id !== tabId && clients.has(clientId)) this.setDesktopPaneSubscription(id, clientId, false);
        }
        this.desktopPaneStream.noteViewed(clientId, tabId);
        this.desktopDeviceStream.noteViewed(clientId, tabId);
        this.desktopFirefoxStream.noteViewed(clientId, tabId);
        viewed(clientId, tabId);
        this.sessions.noteDesktopClientId(clientId);
        if (tabId !== null) this.notifier.viewedChanged(tabId);
      },
    };
    const desktopTable: ChannelTable = { request: table.request, notify };
    for (const channel of Object.keys(desktopTable.request)) {
      registerOwnedIpcHandler(channel, (event, ...args: unknown[]) => {
        const root = this.win.webContents;
        if (this.win.isDestroyed() || root.isDestroyed() || event.sender !== root || event.senderFrame == null || event.senderFrame !== root.mainFrame)
          throw new Error("backend requests require the app root main frame");
        return dispatchRequest(desktopTable, channel, args);
      });
    }
    for (const channel of Object.keys(desktopTable.notify)) {
      ipcMain.on(channel, (event, ...args: unknown[]) => {
        const root = this.win.webContents;
        if (this.win.isDestroyed() || root.isDestroyed() || event.sender !== root || event.senderFrame == null || event.senderFrame !== root.mainFrame) return;
        dispatchNotify(desktopTable, channel, args);
      });
    }
    ipcMain.handle(FIREFOX_IPC_REQUEST, async (event, command: FirefoxCommand): Promise<FirefoxReply> => {
      const root = this.win.webContents;
      if (
        this.win.isDestroyed() ||
        root.isDestroyed() ||
        event.sender !== root ||
        event.senderFrame == null ||
        event.senderFrame !== root.mainFrame
      ) {
        throw new Error("firefox requests require the app root main frame");
      }
      return this.handleFirefoxCommand(command);
    });
    ipcMain.on(DESKTOP_PANE_PORT_REQUEST, (event) => {
      const wc = this.win.webContents;
      if (this.desktopPaneStopped || this.win.isDestroyed() || wc.isDestroyed() ||
        event.sender !== wc || event.senderFrame !== wc.mainFrame) return;
      this.disconnectDesktopPanePort();
      const { port1, port2 } = new MessageChannelMain();
      this.desktopPanePort = port1;
      let ready = false;
      port1.on("message", (message: { data: unknown }) => {
        if (this.desktopPanePort !== port1) return;
        const data = message.data;
        if (typeof data !== "object" || data === null || !("type" in data)) return;
        if (data.type === "ready" && !ready) {
          ready = true;
          for (const [tabId, clients] of this.desktopPaneSubscriptions) {
            for (const [clientId, path] of clients) {
              if (path === "media") this.sessions.browserPaneSetDesktopViewer(tabId, clientId, true);
            }
          }
          const deliver = (delivery: DesktopFrameDelivery): void => {
            if (this.desktopPanePort !== port1) return;
            try {
              // Structured clone, not transfer: the pane and remote sinks still own these bytes.
              port1.postMessage(delivery);
            } catch {
              this.disconnectDesktopPanePort();
            }
          };
          this.desktopPaneStream.ready(deliver);
          this.desktopDeviceStream.ready(deliver);
          this.desktopFirefoxStream.ready(deliver);
        } else if (data.type === "ack" && "id" in data && typeof data.id === "number" && "channel" in data) {
          // Each channel owns its credit: an ACK only releases its own stream's delivery.
          if (data.channel === CH.onBrowserPaneFrame) this.desktopPaneStream.ack(data.id);
          else if (data.channel === CH.onDevicePaneFrame) this.desktopDeviceStream.ack(data.id);
          else if (data.channel === "firefox:frame") this.desktopFirefoxStream.ack(data.id);
        } else if (data.type === "media-lease-request" && "requestId" in data &&
          typeof data.requestId === "number" && Number.isFinite(data.requestId) &&
          "tabId" in data && typeof data.tabId === "string") {
          let localViewer = false;
          if (this.remoteInstances.ownerOf(data.tabId) === null) {
            for (const path of this.desktopPaneSubscriptions.get(data.tabId)?.values() ?? []) {
              if (path === "media") { localViewer = true; break; }
            }
          }
          const lease = localViewer ? this.sessions.browserPaneMediaLease(data.tabId, wc.id) : null;
          try {
            port1.postMessage({ type: "media-lease", requestId: data.requestId, tabId: data.tabId, lease });
          } catch {
            this.disconnectDesktopPanePort();
          }
        }
      });
      port1.on("close", () => {
        if (this.desktopPanePort === port1) this.disconnectDesktopPanePort();
      });
      port1.start();
      try {
        wc.mainFrame.postMessage(DESKTOP_PANE_PORT, null, [port2]);
      } catch {
        port2.close();
        this.disconnectDesktopPanePort();
      }
    });
    // Bind the guarded handlers first. The service reconciles before admitting work.
    void this.agents.boot().catch(() => console.warn("[agents] owner startup failed"));
  }

  private setDesktopPaneSubscription(tabId: string, clientId: string, on: boolean): void {
    let clients = this.desktopPaneSubscriptions.get(tabId);
    const previous = clients?.get(clientId);
    const path = on ? (this.remoteInstances.ownerOf(tabId) === null ? "media" : "jpeg") : previous;
    if (previous !== undefined && (!on || previous !== path)) {
      clients!.delete(clientId);
      if (previous === "media") this.sessions.browserPaneSetDesktopViewer(tabId, clientId, false);
      else {
        this.desktopPaneStream.subscribe(tabId, clientId, false);
        this.desktopPaneSubscribe?.(tabId, clientId, false);
      }
      if (clients!.size === 0) this.desktopPaneSubscriptions.delete(tabId);
    }
    if (!on) return;
    if (clients === undefined || clients.size === 0) {
      clients = new Map();
      this.desktopPaneSubscriptions.set(tabId, clients);
    }
    clients.set(clientId, path!);
    if (path === "media") this.sessions.browserPaneSetDesktopViewer(tabId, clientId, true);
    else {
      // Cached frames can arrive synchronously from the routed handler.
      this.desktopPaneStream.subscribe(tabId, clientId, true);
      this.desktopPaneSubscribe?.(tabId, clientId, true);
    }
  }

  private forwardDesktopMedia(tabId: string, message: Exclude<DesktopMediaMessage, { type: "media-lease" }>): void {
    const clients = this.desktopPaneSubscriptions.get(tabId);
    if (clients === undefined) return;
    let viewed = false;
    for (const path of clients.values()) {
      if (path === "media") { viewed = true; break; }
    }
    if (!viewed) return;
    try {
      this.desktopPanePort?.postMessage(message);
    } catch {
      this.disconnectDesktopPanePort();
    }
  }

  private disconnectDesktopPanePort(): void {
    const port = this.desktopPanePort;
    this.desktopPanePort = null;
    this.desktopPaneStream.disconnect();
    this.desktopDeviceStream.disconnect();
    this.desktopFirefoxStream.disconnect();
    port?.close();
  }

  private resetDesktopPaneStream(): void {
    this.disconnectDesktopPanePort();
    for (const [tabId, clients] of this.desktopPaneSubscriptions) {
      for (const clientId of clients.keys()) this.setDesktopPaneSubscription(tabId, clientId, false);
    }
    this.desktopPaneStream.reset();
    for (const { tabId, clientId } of this.desktopDeviceStream.reset()) {
      this.desktopPaneSubscribeDevice?.(tabId, clientId, false);
    }
    this.desktopFirefoxStream.reset();
  }

  private async handleFirefoxCommand(cmd: FirefoxCommand): Promise<FirefoxReply> {
    if (!cmd || typeof cmd !== "object" || typeof cmd.kind !== "string") {
      return { ok: false, error: "Invalid Firefox command." };
    }
    switch (cmd.kind) {
      case "settings":
        return { ok: true, settings: this.firefoxHost.getSettingsProjection() };
      case "enable": {
        const res = await this.firefoxHost.setEnabled(cmd.enabled === true);
        return res.ok
          ? { ok: true, settings: this.firefoxHost.getSettingsProjection() }
          : { ok: false, error: res.error ?? "Failed to toggle Firefox Companion." };
      }
      case "resetPort": {
        const res = await this.firefoxHost.resetPortAndRestart();
        return res.ok
          ? { ok: true, settings: this.firefoxHost.getSettingsProjection() }
          : { ok: false, error: res.error ?? "Failed to reset Firefox Companion port." };
      }
      case "install": {
        const res = await this.firefoxHost.resolveInstallListing();
        return res.ok
          ? { ok: true, guid: res.guid, listingUrl: res.listingUrl }
          : { ok: false, error: res.error };
      }
      case "invite":
        return { ok: true, invitation: this.firefoxHost.createInvitation() };
      case "confirm":
        return this.firefoxHost.confirmInvitation()
          ? { ok: true, settings: this.firefoxHost.getSettingsProjection() }
          : { ok: false, error: "No pending invitation to confirm." };
      case "cancel":
        this.firefoxHost.cancelInvitation();
        return { ok: true, settings: this.firefoxHost.getSettingsProjection() };
      case "forget":
        await this.firefoxHost.forgetProfile(cmd.pairingId);
        return { ok: true, settings: this.firefoxHost.getSettingsProjection() };
      case "setNative":
        this.firefoxHost.setProfileNativeEnabled(cmd.pairingId, cmd.enabled === true);
        return { ok: true, settings: this.firefoxHost.getSettingsProjection() };
      case "nativeReadiness": {
        const readiness = await this.firefoxHost.checkNativeReadiness();
        return { ok: true, ...readiness };
      }
      case "inventory": {
        const inv = await this.firefoxHost.fetchInventory(cmd.pairingId);
        return inv.ok && inv.tabs
          ? { ok: true, tabs: inv.tabs }
          : { ok: false, error: inv.error ?? "Failed to fetch Firefox tabs." };
      }
      case "sessionState":
        return { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) };
      case "grant": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        const owner = this.sessions.firefoxOwnerForTab(cmd.tabId);
        if (!owner) {
          return { ok: false, error: "Session is not eligible for Firefox Companion." };
        }
        const res = await this.firefoxHost.grant(owner, {
          pairingId: cmd.pairingId,
          access: cmd.access,
          allowCreate: cmd.allowCreate,
          allowImageResults: cmd.allowImageResults,
          createContext: cmd.createContext,
          tabs: cmd.tabs,
        });
        if (!res.ok) return { ok: false, error: res.error ?? "Grant failed." };
        this.desktopFirefoxStream.subscribe(cmd.tabId, "desktop", true);
        return { ok: true, generation: res.generation };
      }
      case "watch": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        this.firefoxHost.renewViewLease(cmd.tabId);
        void this.firefoxHost.requestPreviewFrame(cmd.tabId);
        return { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) };
      }
      case "pause":
      case "handoff": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        const owner = this.sessions.firefoxOwnerForTab(cmd.tabId);
        if (!owner) return { ok: false, error: "Session not found." };
        await this.firefoxHost.pause(owner, cmd.reason ?? (cmd.kind === "handoff" ? "User takeover" : "Paused"));
        return { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) };
      }
      case "resume": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        const owner = this.sessions.firefoxOwnerForTab(cmd.tabId);
        if (!owner) return { ok: false, error: "Session not found." };
        await this.firefoxHost.resume(owner);
        return { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) };
      }
      case "armNative": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        const owner = this.sessions.firefoxOwnerForTab(cmd.tabId);
        if (!owner) return { ok: false, error: "Session not found." };
        const res = await this.firefoxHost.armNative(owner);
        return res.ok
          ? { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) }
          : { ok: false, error: res.error ?? "Failed to arm native add-on mode." };
      }
      case "stop": {
        const current = this.firefoxHost.getSessionProjection(cmd.tabId);
        if (cmd.expectedGeneration !== current.generation) {
          return { ok: false, error: "Stale grant generation." };
        }
        this.desktopFirefoxStream.subscribe(cmd.tabId, "desktop", false);
        const owner = this.sessions.firefoxOwnerForTab(cmd.tabId);
        await this.firefoxHost.revoke(owner ?? { tabId: cmd.tabId, runtimeKey: "" }, "user_stop");
        return { ok: true, session: this.firefoxHost.getSessionProjection(cmd.tabId) };
      }
    }
  }

  /**
   * Launch-time background check — quiet unless an update is available. Gated
   * inside the method so no caller can bypass the user's launch preference;
   * the palette's manual check goes through checkNow(true) and stays live.
   */
  checkAppUpdateBackground(): void {
    if (!this.registry.getSetting("appUpdateCheckOnLaunch")) return;
    void this.appUpdater.checkNow(false);
  }

  /**
   * Launch-time background check — quiet unless an install/update offer
   * exists. Gated by the same launch preference as its app-update twin; when
   * off, probes the local binary without network access so install facts still
   * populate.
   */
  checkOmpUpdateBackground(): void {
    if (!this.registry.getSetting("ompUpdateCheckOnLaunch")) {
      void this.ompUpdater.probeInstalled();
      return;
    }
    void this.ompUpdater.checkNow(false);
  }

  hydrateAll(): Promise<void> {
    this.headWatchers.startAll(this.registry.projects.map((p) => p.path));
    // Repository keys self-heal at startup (#903), fired like the watchers:
    // registries written before the field existed carry nulls.
    void this.trackProbe(this.backfillRepositoryKeys());
    // Project icons re-read the checkout at every launch (#1000), so a
    // favicon added, changed, or removed since shows up without a re-add.
    void this.trackProbe(this.refreshProjectIcons());
    return this.sessions.hydrateAll();
  }

  /**
   * Resolve `repositoryKey` for every project that still has null (issue #903,
   * ADR-0063) so pre-existing registries learn their fleet repo keys without a
   * re-add. One shared broadcast when any key lands; a failed probe skips just
   * that project and retries next launch — the backfill is never load-bearing.
   */
  private async backfillRepositoryKeys(): Promise<void> {
    let changed = false;
    for (const project of this.registry.projects) {
      if (project.repositoryKey !== null) continue;
      try {
        const key = await this.fleetCached(this.fleetRepositoryKeys, project.path, 60_000, () =>
          resolveRepositoryKey(project.path),
        );
        if (key === null) continue;
        this.registry.setProjectRepositoryKey(project.path, key);
        changed = true;
      } catch {
        // Skip this project; the key stays null.
      }
    }
    if (changed) void this.broadcast();
  }

  /**
   * Re-run icon detection for every project still on automatic (issue
   * #1000): a user's custom pick or explicit initials is never overwritten.
   * One shared broadcast when any icon changed; a project whose checkout is
   * unreadable keeps its stored icon.
   */
  private async refreshProjectIcons(): Promise<void> {
    let changed = false;
    for (const project of this.registry.projects) {
      if (project.icon?.source === "custom" || project.icon?.source === "none") continue;
      if (!fs.existsSync(project.path)) continue;
      const icon = await detectProjectIcon(project.path, normalizeProjectIconRaster);
      if (this.registry.setProjectIcon(project.path, icon)) changed = true;
    }
    if (changed) void this.broadcast();
  }

  /** `projectPath` when this app registered it; renderer-named paths read nothing else. */
  private registeredProjectPath(projectPath: string): string {
    if (!this.registry.projects.some((project) => project.path === projectPath)) {
      throw new Error("that project is not registered here");
    }
    return projectPath;
  }

  /** A registered project checkout or one of this app's own worktree checkouts. */
  private registeredProjectOrWorktreePath(cwd: string): string {
    if (this.registry.projects.some((project) => project.path === cwd)) return cwd;
    if (
      isWithin(this.worktreesRoot, cwd) &&
      this.registry.sessions.some((session) => session.worktree?.path === cwd)
    ) {
      return cwd;
    }
    throw new Error("that project is not registered here");
  }

  /** A registered project, an owned worktree, or an owned chat scratch dir. */
  private registeredSessionCwd(cwd: string): string {
    if (this.registry.projects.some((project) => project.path === cwd)) return cwd;
    if (
      isWithin(this.worktreesRoot, cwd) &&
      this.registry.sessions.some((session) => session.worktree?.path === cwd)
    ) {
      return cwd;
    }
    if (
      isWithin(this.chatsRoot, cwd) &&
      this.registry.sessions.some((session) => session.chat && session.projectCwd === cwd)
    ) {
      return cwd;
    }
    if (
      isCanonicalFleetWorkspaceDir(this.fleetWorkspacesRoot, cwd) &&
      this.registry.sessions.some(
        (session) =>
          session.ephemeralWorkspace != null &&
          path.resolve(session.ephemeralWorkspace.workspacePath) === path.resolve(cwd),
      )
    ) {
      return cwd;
    }
    throw new Error("that project is not registered here");
  }

  /**
   * The only paths a renderer may ask the OS to open or reveal (finding N4):
   * realpath-resolved targets inside the sessions root (transcripts, anonymize
   * outputs), archive root, artifacts root, or an exported session HTML file
   * (`*.html`) directly inside a registered project / owned worktree / chat dir.
   * Resolving symlinks via `realpathSync` stops a symlink inside an allowed root
   * from opening arbitrary files outside it.
   */
  private allowedRevealPath(absPath: string): string {
    let real: string;
    try {
      real = fs.realpathSync(absPath);
    } catch {
      throw new Error("only files this app produced (session transcripts, artifacts) can be opened here");
    }
    for (const root of [this.sessionsRoot, this.archiveRoot, this.artifactsRoot]) {
      let realRoot: string;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        continue;
      }
      if (isWithin(realRoot, real)) return real;
    }
    // omp's `export_html` writes `omp-session-*.html` in the session's cwd
    // (registered project, owned worktree, or chat dir). Allow only `.html`
    // files whose realpath sits inside one of those owned working trees.
    if (path.extname(real).toLowerCase() === ".html") {
      const ownedCwds = new Set<string>(this.registry.projects.map((p) => p.path));
      for (const s of this.registry.sessions) {
        if (s.worktree !== null && isWithin(this.worktreesRoot, s.worktree.path)) {
          ownedCwds.add(s.worktree.path);
        }
        if (s.chat && isWithin(this.chatsRoot, s.projectCwd)) {
          ownedCwds.add(s.projectCwd);
        }
      }
      for (const cwd of ownedCwds) {
        let realCwd: string;
        try {
          realCwd = fs.realpathSync(cwd);
        } catch {
          continue;
        }
        if (isWithin(realCwd, real)) return real;
      }
    }
    throw new Error("only files this app produced (session transcripts, artifacts) can be opened here");
  }

  /** Project settings' icon actions (issue #1000); answers with the stored icon. */
  private async setProjectIcon(projectPath: string, req: ProjectIconRequest): Promise<ProjectIcon | null> {
    this.registeredProjectPath(projectPath);
    let icon: ProjectIcon | null;
    if (req.kind === "none") {
      icon = { source: "none" };
    } else if (req.kind === "detect") {
      icon = await detectProjectIcon(projectPath, normalizeProjectIconRaster);
    } else {
      const dataUrl = projectIconDataUrl(Buffer.from(req.data, "base64"), normalizeProjectIconRaster);
      if (dataUrl === null) {
        throw new Error("that file is not an image omp-ui can use as an icon (PNG, JPEG, ICO, or a small SVG, GIF, or WebP)");
      }
      icon = { source: "custom", dataUrl };
    }
    if (this.registry.setProjectIcon(projectPath, icon)) await this.broadcast();
    return icon;
  }

  private providerSnapshot(projectCwd: string | null): ProviderKeysSnapshot {
    return {
      providers: this.providerKeys.statuses(projectCwd),
      encryptionAvailable: this.providerKeys.encryptionAvailable,
      backend: this.providerKeys.backend,
      configFileProviders: readModelsFileModelProviders(),
    };
  }

  /** Provider-credential overlay merged onto omp children at spawn (finding 9). */
  private providerKeyOverlay(): NodeJS.ProcessEnv {
    return providerKeyEnv((envName) => this.providerKeys.rolloutValue(envName));
  }

  /** Full env for key-gated omp catalog probes (process.env sanitized + resolved provider overlay). */
  private providerProbeEnv(): NodeJS.ProcessEnv {
    return { ...withoutProviderKeys(process.env), ...this.providerKeyOverlay() };
  }
  /**
   * Recovers provider credentials the user exported from their shell rc, which a
   * .desktop/AppImage/dock launch never inherits — without this, omp starts with
   * no keys and its model catalog collapses to the providers needing none.
   *
   * Awaited at boot before the window can spawn a session; bounded to a few
   * seconds inside the capture, and a failure just leaves the environment as it
   * was, so a slow or hostile rc file cannot block startup.
   */
  captureShellKeys(): Promise<void> {
    return this.providerKeys.captureLoginShell();
  }

  /**
   * Primes the subscription account cache the fresh-spawn gate consults — the
   * gate reads the cache synchronously, so it is warmed at boot the same way
   * the shell keys are (issue #368).
   */
  refreshProviderOAuth(): Promise<void> {
    return this.providerOAuth.refresh().then(() => undefined);
  }

  /**
   * One-time memory-default seed (issue #570): writes the memory keys omp's own
   * defaults leave behind into omp's global layer, but only keys no config
   * layer already names. Fire-and-forget: a missing omp binary or a failed
   * write leaves the marker unset and retries next boot.
   */
  seedMemoryDefaultsOnce(): Promise<void> {
    if (this.registry.getSetting("memoryDefaultsSeeded")) return Promise.resolve();
    return seedMemoryDefaults(this.ompPath).then(
      (done) => {
        if (done) this.registry.setSetting("memoryDefaultsSeeded", true);
      },
      () => {},
    );
  }

  /**
   * Answers omp-ui_theme_save (issue #1168). A backdrop path is confined to
   * the session's working directory by real path, and size-checked before it
   * is read. Applying the saved theme is answered by `applyThemeFromTool`
   * when the agent passed apply after the user agreed (#1169).
   */
  private async saveThemeFromTool(tabId: string, args: ThemeToolArgs): Promise<SaveStoredThemeResult> {
    const draft = { ...(args.id === undefined ? {} : { id: args.id }), label: args.label, seeds: args.seeds };
    if (args.backdrop === undefined) return saveStoredTheme(this.storedThemeDeps, { ...draft, backdrop: null });
    const invalid = (message: string): SaveStoredThemeResult => ({ ok: false, reason: "invalid", message });
    const record = this.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return invalid("the session is gone");
    const root = record.worktree?.path ?? record.projectCwd;
    let realRoot: string;
    let realFile: string;
    try {
      realRoot = await fs.promises.realpath(root);
      realFile = await fs.promises.realpath(path.resolve(root, args.backdrop.path));
    } catch {
      return invalid("backdrop.path does not exist");
    }
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
      return invalid("backdrop.path must be inside the session's working directory");
    }
    const stat = await fs.promises.stat(realFile);
    if (!stat.isFile()) return invalid("backdrop.path does not exist");
    if (stat.size > BACKDROP_BYTES_MAX) {
      return invalid("backdrops can be at most 16 MiB (4 MiB for images and scenes)");
    }
    const bytes = await fs.promises.readFile(realFile);
    return saveStoredTheme(this.storedThemeDeps, {
      ...draft,
      backdrop: {
        from: "bytes",
        data: bytes.toString("base64"),
        blur: args.backdrop.blur ?? BACKDROP_DEFAULT_BLUR,
      },
    });
  }

  /**
   * Paints a theme the agent just saved (issue #1169) through the same commit
   * `omp-ui_theme_set` uses: fixed mode takes themeId; system mode takes the
   * slot matching the canvas lightness. Null when it vanished from the registry.
   */
  private async applyThemeFromTool(source: ThemeSource): Promise<ThemeApplyResult | null> {
    const stored = this.registry.getSetting("storedThemes");
    if (!stored.some((t) => t.id === source.id)) return null;
    // `ThemeSource.dark` is exactly the canvas-luminance verdict (theme.ts).
    const slot: ThemeWriteSlot =
      this.registry.getSetting("themeMode") === "system" ? (source.dark ? "darkThemeId" : "lightThemeId") : "themeId";
    this.registry.setSetting(slot, source.id);
    await this.broadcast();
    return { slot, painting: source.id === this.effectiveThemeIdForTool() };
  }

  private themePreference(): ThemePreference {
    return {
      themeMode: this.registry.getSetting("themeMode"),
      themeId: this.registry.getSetting("themeId"),
      lightThemeId: this.registry.getSetting("lightThemeId"),
      darkThemeId: this.registry.getSetting("darkThemeId"),
    };
  }

  /** The id this host's windows paint under the current OS scheme (issue #1175). */
  private effectiveThemeIdForTool(): string {
    return effectiveThemeId(this.themePreference(), nativeTheme.shouldUseDarkColors);
  }

  /** Curated ∪ stored rows: every id main can resolve, with its label. */
  private themeRows(): Array<{ id: string; label: string; dark: boolean; backdrop: boolean }> {
    return [
      ...CURATED_THEME_SOURCES.map((t) => ({ id: t.id, label: t.label, dark: t.dark, backdrop: false })),
      ...this.registry.getSetting("storedThemes").map((t) => ({
        id: t.id,
        label: t.label,
        dark: t.dark,
        backdrop: t.backdrop !== undefined,
      })),
    ];
  }

  /** The pure read behind omp-ui_theme_list (issue #1175). */
  private listThemesForTool(): ThemeList {
    const rows = this.themeRows();
    const label = (id: string | null): string => (id === null ? "" : rows.find((r) => r.id === id)?.label ?? id);
    return {
      mode: this.registry.getSetting("themeMode"),
      effectiveLabel: label(this.effectiveThemeIdForTool()),
      scheme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
      motion: this.registry.getSetting("backdropMotion"),
      slots: {
        themeId: this.registry.getSetting("themeId"),
        lightThemeId: this.registry.getSetting("lightThemeId"),
        darkThemeId: this.registry.getSetting("darkThemeId"),
      },
      themes: rows,
    };
  }

  /**
   * Answers omp-ui_theme_set (issue #1175): resolve the id against curated ∪
   * stored — never write an unresolvable one — then commit motion, mode, and
   * the activation in one pass with a single broadcast. The slot rule keys off
   * the new mode when both arrive. Re-reads the list so the reply is honest.
   */
  private async setThemeFromTool(args: ThemeSetArgs): Promise<ThemeSetOutcome> {
    const reg = this.registry;
    let source: { id: string; dark: boolean } | null = null;
    if (args.id !== undefined) {
      source =
        CURATED_THEME_SOURCES.find((t) => t.id === args.id) ??
        reg.getSetting("storedThemes").find((t) => t.id === args.id) ??
        null;
      if (source === null) {
        const valid = this.themeRows().map((r) => `${r.id} — ${r.label}`).join(", ");
        return { ok: false, reason: `unknown theme id ${args.id}. Valid: ${valid}` };
      }
    }
    const newMode = args.mode ?? reg.getSetting("themeMode");
    let slot: ThemeWriteSlot | null = null;
    if (source !== null) {
      if (newMode === "fixed") {
        // A slot names a system pick; fixed mode has none to write.
        if (args.slot === "light" || args.slot === "dark") {
          return { ok: false, reason: 'slot targets a system-mode pick; with mode fixed the theme needs no slot' };
        }
        slot = "themeId";
      } else if (args.slot === "light") {
        slot = "lightThemeId";
      } else if (args.slot === "dark") {
        slot = "darkThemeId";
      } else {
        // `ThemeSource.dark` is exactly the canvas-luminance verdict (theme.ts).
        slot = source.dark ? "darkThemeId" : "lightThemeId";
      }
    }
    const wrote: ThemeWriteSlot[] = [];
    if (args.motion !== undefined && args.motion !== reg.getSetting("backdropMotion")) {
      reg.setSetting("backdropMotion", args.motion);
    }
    const modeChanged = args.mode !== undefined && args.mode !== reg.getSetting("themeMode");
    if (modeChanged) reg.setSetting("themeMode", args.mode!);
    if (slot !== null) {
      reg.setSetting(slot, source!.id);
      wrote.push(slot);
    }
    // One broadcast for the whole call: no intermediate paint between motion,
    // mode, and the activation.
    await this.broadcast();
    return { ok: true, wrote, modeChanged, motion: args.motion ?? null, list: this.listThemesForTool() };
  }

  /**
   * Council graduation seeding (amends #1055): when the global council document
   * has never been authored (`null`, not a deliberate empty save), seed it once
   * from the user's favorite chat models. No flag check here: the boot caller
   * gates on `councilEnabled` (see isCouncilEnabled), the enable handler calls
   * it deliberately before flipping the flag. Every failure (undiscovered
   * catalog, no favorites, no favorite matches the catalog) writes nothing and
   * retries next boot — the #1058 no-catalog-fallback rule stands.
   */
  seedCouncilRosterIfUnset(): Promise<void> {
    if (this.registry.getSetting("councilRoster") !== null) return Promise.resolve();
    return readModelCatalog({ ompPath: this.ompPath }).then(
      (catalog) => {
        if (!catalog.discovered) return;
        const members = suggestCouncilMembers(catalog.models, this.registry.getFavorites());
        if (members.length === 0) return;
        // Re-read: a roster authored during the catalog round trip wins.
        if (this.registry.getSetting("councilRoster") !== null) return;
        this.registry.setSetting("councilRoster", { instructions: null, members });
        void this.broadcast();
      },
      () => {},
    );
  }

  /** Boot-gate accessor: index.ts cannot reach the private registry. */
  isCouncilEnabled(): boolean {
    return this.registry.getSetting("councilEnabled");
  }

  /**
   * The app-state council view for one scope (ADR-0088): the pure resolver
   * over the two documents the registry holds — no files are read.
   */
  private councilRosterView(scopeCwd: string | null) {
    const project =
      scopeCwd === null ? null : this.registry.projects.find((p) => p.path === scopeCwd) ?? null;
    return resolveCouncilRoster(project === null ? null : project.path, {
      global: this.registry.getSetting("councilRoster"),
      project: project === null ? null : project.councilRoster,
    });
  }

  // ---------------------------------------------------------------------
  // Session migration + auth carry (issue #888)
  // ---------------------------------------------------------------------

  /** Stage a pack of the row's transcript. Refusals are contract values, not
   * throws: the renderer maps them onto the dialog's error line. */
  private async packStart(tabId: string): Promise<PackStartResult> {
    const refusal = (message: string): PackStartResult => ({
      ok: false,
      packId: null,
      sizeBytes: 0,
      missingBlobs: 0,
      message,
    });
    const record = this.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return refusal("session not found");
    if (!this.ompPath) return refusal("omp binary not resolved");
    if (record.sessionId === null) return refusal("no transcript to migrate yet");
    if (this.sessions.isLive(tabId)) {
      return refusal("stop the session before migrating it — omp refuses to pack a transcript another process writes");
    }
    let loc = await resolveSessionLocation(
      this.sessionsRoot,
      this.archiveRoot,
      record.lineageDir,
      record.sessionId,
    );
    if (loc.where === "missing") return refusal("session file not found");
    // The resume path lazily unarchives (spawn-config.ts); packing follows
    // the same rule — omp rejects a .jsonl.gz input.
    if (loc.where === "archived") {
      try {
        loc = { where: "active", filePath: await unarchiveSession(this.sessionsRoot, this.archiveRoot, record.lineageDir, record.sessionId) };
        this.invalidateDiskMemo(tabId);
      } catch (err) {
        return refusal(err instanceof Error ? err.message : String(err));
      }
    }
    const staging = await this.transfers.startPack();
    try {
      const packed = await packSessionFile(this.ompPath, loc.filePath, staging.file);
      if (!packed.ok) {
        await this.transfers.abortPack(staging.packId);
        return refusal(packed.message);
      }
      const { size } = await fs.promises.stat(staging.file);
      this.transfers.notePackSize(staging.packId, size);
      return { ok: true, packId: staging.packId, sizeBytes: size, missingBlobs: packed.missingBlobs, message: null };
    } catch (err) {
      await this.transfers.abortPack(staging.packId);
      return refusal(err instanceof Error ? err.message : String(err));
    }
  }

  /** `omp session moved <file> --to <label>` on the source row. Archived
   * rows are refused: pack-start already unarchived what was migrated. */
  private async markSessionMoved(tabId: string, label: string): Promise<AuthCarryResult> {
    if (!this.ompPath) return { ok: false, message: "omp binary not resolved" };
    const record = this.registry.sessions.find((s) => s.tabId === tabId);
    if (!record || record.sessionId === null) return { ok: false, message: "session not found" };
    const loc = await resolveSessionLocation(
      this.sessionsRoot,
      this.archiveRoot,
      record.lineageDir,
      record.sessionId,
    );
    if (loc.where !== "active") return { ok: false, message: "no active transcript to mark" };
    const moved = await markSessionMoved(this.ompPath, loc.filePath, label);
    return moved.ok ? { ok: true, message: null } : { ok: false, message: moved.message };
  }

  /** Export this host's credential bundle into a 0600 temp, return it as
   * base64, shred. The bytes are the sole return value and never enter a log
   * line (main's logger never sees handler returns). */
  private async authExportBundle(): Promise<string> {
    if (!this.ompPath) throw new Error("omp binary not resolved");
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "omp-ui-auth-"));
    await fs.promises.chmod(dir, 0o700);
    const file = path.join(dir, "bundle.json");
    try {
      await fs.promises.writeFile(file, "", { mode: 0o600 });
      const exported = await authExport(this.ompPath, file);
      if (!exported.ok) throw new Error(exported.message);
      return (await fs.promises.readFile(file)).toString("base64");
    } finally {
      await shredFile(file).catch(() => undefined);
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Write the base64 bundle to a 0600 temp, merge-import it, shred. */
  private async authImportBundle(bundleBase64: string): Promise<AuthCarryResult> {
    if (!this.ompPath) return { ok: false, message: "omp binary not resolved" };
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "omp-ui-auth-"));
    await fs.promises.chmod(dir, 0o700);
    const file = path.join(dir, "bundle.json");
    try {
      await fs.promises.writeFile(file, Buffer.from(bundleBase64, "base64"), { mode: 0o600 });
      const imported = await authImport(this.ompPath, file);
      return imported.ok ? { ok: true, message: null } : { ok: false, message: imported.message };
    } finally {
      await shredFile(file).catch(() => undefined);
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Orchestration lives here, in the acting app's main: the bundle travels
   * main↔main over RemoteInstanceManager, never through a renderer. */
  private async authCarryToInstance(instanceId: string): Promise<AuthCarryResult> {
    try {
      const bundleBase64 = await this.authExportBundle();
      await this.remoteInstances.request(instanceId, "auth:import-bundle", [bundleBase64]);
      return { ok: true, message: null };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  private async authCarryFromInstance(instanceId: string): Promise<AuthCarryResult> {
    try {
      const bundleBase64 = (await this.remoteInstances.request(instanceId, "auth:export-bundle", [])) as string;
      return await this.authImportBundle(bundleBase64);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Save dialog → export → copy at 0600 to the chosen path → shred temp.
   * Cancel is a no-op reported as "cancelled". */
  private async authSaveBundle(): Promise<AuthCarryResult> {
    const result = await dialog.showSaveDialog(this.win, {
      defaultPath: "omp-credentials.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return { ok: true, message: "cancelled" };
    try {
      const bundleBase64 = await this.authExportBundle();
      await fs.promises.writeFile(result.filePath, Buffer.from(bundleBase64, "base64"), { mode: 0o600 });
      return { ok: true, message: null };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Open dialog for an import source; null = cancelled. */
  private async authPickBundleFile(): Promise<string | null> {
    const result = await dialog.showOpenDialog(this.win, {
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!;
  }

  /** Pick a bundle with the native dialog and import it — the user's own
   * file stays as left (no temp, no shred). The renderer never supplies a
   * path: only main's dialog can select one (security review, finding 6).
   * Cancel is a silent ok no-op. */
  private async authImportPickedBundle(): Promise<AuthCarryResult> {
    if (!this.ompPath) return { ok: false, message: "omp binary not resolved" };
    const picked = await this.authPickBundleFile();
    if (picked === null) return { ok: true, message: "cancelled" };
    const imported = await authImport(this.ompPath, picked);
    return imported.ok ? { ok: true, message: null } : { ok: false, message: imported.message };
  }

  /** Brings the embedded remote server in line with persisted settings. Called once at launch. */
  startRemote(): Promise<void> {
    return this.remote.apply();
  }

  /** Dials every joined remote instance. Called once at launch, after startRemote(). */
  startRemoteInstances(): void {
    this.remoteInstances.start();
  }

  /** Fence immediately. Electron awaits this drain before releasing transports and exiting. */
  drainAgents(): Promise<void> {
    return this.agentDrain ??= this.agents.dispose();
  }

  /** Persists any deferred ephemeral registry writes synchronously before app quit (#1286). */
  flushRegistry(): void {
    this.registry.flush();
  }

  /**
   * Releases every launch-time resource. Cancellation begins synchronously;
   * the returned promise outwaits the Stats child and every in-flight project
   * git probe, including the registry writes that follow them (#503, #909).
   * Children hold their cwd until reaped, so teardown must not remove their
   * directories early. Quit ignores the promise.
   */
  killAll(): Promise<void> {
    this.disposed = true;
    const agentsSettled = this.drainAgents();
    const statsSettled = this.statsCollector.dispose();
    this.usageTelemetry.dispose();
    if (this.diskMemoSweepTimer !== null) {
      clearInterval(this.diskMemoSweepTimer);
      this.diskMemoSweepTimer = null;
    }
    if (this.historyTitlesTrailingTimer !== null) {
      clearTimeout(this.historyTitlesTrailingTimer);
      this.historyTitlesTrailingTimer = null;
    }
    this.diskMemo.clear();
    this.desktopPaneStopped = true;
    this.resetDesktopPaneStream();
    this.notifier.dispose();
    this.providerOAuth.dispose();
    this.planVerifier.dispose();
    this.clockStamper.dispose();
    this.snoozeClock.dispose();
    this.routines.dispose();
    this.settledRetention.dispose();
    this.tempSweep.dispose();
    this.swarms.dispose();
    this.swarmWorkerRelay.dispose();
    this.planReviews.dispose();
    const prsSettled = this.pullRequests.dispose();
    this.transfers.dispose();
    this.sessions.killAll();
    this.artifacts.close();
    const headsSettled = this.headWatchers.disposeAll();
    this.fleetServer.dispose();
    this.fleetTerminals.dispose();
    this.capabilitiesProbe.dispose();
    this.remoteInstances.stop();
    this.nativeShare.suspendAll();
    this.sharedSketches.flush();
    this.soloSketches.flush();
    this.soloCanvasPainter.dispose();
    const managedShareStopped = this.managedShare.stop();
    void this.remote.stop();
    return Promise.allSettled([
      managedShareStopped,
      agentsSettled,
      statsSettled,
      headsSettled,
      prsSettled,
      ...(this.broadcastLoopPromise ? [this.broadcastLoopPromise] : []),
      ...this.projectProbes,
    ]).then(() => undefined);
  }

  /** The freshest capability snapshot any live native session in this project published (Routines catalog). */
  private liveRoutineCapabilities(projectCwd: string, expectedMcpDisabledKey?: string): CapabilitySnapshot | null {
    let best: CapabilitySnapshot | null = null;
    for (const s of this.registry.sessions) {
      if (s.projectCwd !== projectCwd || s.chat || s.untrusted === true) continue;
      if (
        expectedMcpDisabledKey !== undefined &&
        this.sessions.sessionMcpDisabledKey(s.tabId) !== expectedMcpDisabledKey
      ) {
        continue;
      }
      const snap = this.sessions.capabilitySnapshot(s.tabId);
      if (snap !== null && snap.tools.status === "available" && (best === null || snap.updatedAt > best.updatedAt)) best = snap;
    }
    return best;
  }

  /**
   * Reads a plan artifact for the review pane. The path arrives from the
   * renderer, which got it from the agent's own plan slug, so it is confined
   * to the session's own lineage dir before any read — a crafted `local://`
   * name must not turn this channel into an arbitrary file reader. While an
   * HTML gate is pending the VALIDATED snapshot answers instead of freshly
   * changed bytes (§5.4), and validation and presentation share one reader
   * (§5.2), so the two can never disagree about what was reviewed.
   */
  private async readPlanFile(tabId: string, absPath: string): Promise<string | null> {
    const snapshot = this.sessions.planSnapshotFor(tabId, absPath);
    if (snapshot !== null) return snapshot.text;
    const record = this.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return null;
    const root = path.resolve(this.sessionsRoot, record.lineageDir);
    const read = await readConfinedPlanFile(root, absPath);
    if (!read.ok) {
      if (read.reason === "outside") {
        console.warn("[plan] refusing to read outside the lineage dir:", absPath);
      }
      // The agent may not have written the file yet — absent is not an error
      // for a plain read; the gate path maps it to PLAN_READ_FAILED instead.
      return null;
    }
    return read.text;
  }



  /** omp's own advisor defaults, so the composer can show what it inherits. */
  private advisorDefaults(projectCwd: string): AdvisorDefaults {
    this.registeredSessionCwd(projectCwd);
    const defaults = readOmpAdvisorDefaults(projectCwd);
    return {
      enabled: defaults.enabled,
      model: defaults.role === null ? null : formatModelRole(defaults.role),
    };
  }

  /** Registers an in-flight project probe for killAll to outwait; returns it unchanged. */
  private trackProbe<T>(probe: Promise<T>): Promise<T> {
    this.projectProbes.add(probe);
    const drop = (): void => {
      this.projectProbes.delete(probe);
    };
    probe.then(drop, drop);
    return probe;
  }

  /** One time-boxed shared promise per key: concurrent reports share one probe. */
  private fleetCached<T>(
    cache: Map<string, { at: number; value: Promise<T> }>,
    key: string,
    ttlMs: number,
    load: () => Promise<T>,
  ): Promise<T> {
    const now = Date.now();
    const hit = cache.get(key);
    if (hit !== undefined && now - hit.at < ttlMs) return hit.value;
    const value = this.trackProbe(load());
    cache.set(key, { at: now, value });
    return value;
  }

  /**
   * This host as a fleet member (issue #899): resources, load, and every
   * registered project (never chats) with the repository key placement
   * matches on and the spawn defaults the owner would apply itself.
   */
  private async fleetHostReport(): Promise<FleetHostReport> {
    const now = Date.now();
    this.fleetOs ??= detectHostOs();
    if (this.fleetPackageManagers === null || now - this.fleetPackageManagers.at >= 60_000) {
      const value = detectPackageManagers();
      const entry = { at: now, value };
      this.fleetPackageManagers = entry;
      // A failed probe is not cached: the next report probes again.
      value.catch(() => {
        if (this.fleetPackageManagers === entry) this.fleetPackageManagers = null;
      });
    }
    if (this.fleetOmpVersion === null || now - this.fleetOmpVersion.at >= 60_000) {
      // No binary means nothing to spawn; never let the version probe reject
      // the whole report.
      const value =
        this.ompPath === null ? Promise.resolve<string | null>(null) : readInstalledOmpVersion(this.ompPath);
      const entry = { at: now, value };
      this.fleetOmpVersion = entry;
      // Same as the package-manager probe: a failed read is retried next report.
      value.catch(() => {
        if (this.fleetOmpVersion === entry) this.fleetOmpVersion = null;
      });
    }
    const records = this.registry.sessions;
    const [resources, hostOs, packageManagers, ompVersion, projects] = await Promise.all([
      this.hostResources(),
      this.fleetOs,
      this.fleetPackageManagers.value,
      // A failed probe answers null here; the entry above already scheduled its retry.
      this.fleetOmpVersion.value.catch(() => null),
      Promise.all(
        this.registry.projects.map(async (project) => {
          const [repositoryKey, gitState] = await Promise.all([
            this.fleetCached(this.fleetRepositoryKeys, project.path, 60_000, () =>
              resolveRepositoryKey(project.path),
            ),
            this.fleetCached(this.fleetHeadCommits, project.path, 15_000, () =>
              probeGitWorkTree(project.path, 5_000).catch(() => ({ headCommit: null })),
            ),
          ]);
          // The renderer's spawn chain (lifecycle.ts resolveSpawnParams):
          // the boolean defaultAdvisor setting always answers, so omp's own
          // default only seeds the model.
          const pinnedModel = project.defaultAdvisorModel ?? project.lastAdvisorModel;
          return {
            path: project.path,
            name: project.name,
            repositoryKey,
            headCommit: gitState.headCommit,
            ...(gitState.isGitRepo === undefined ? {} : { isGitRepo: gitState.isGitRepo }),
            providerReady: this.sessions.modelProviderReady(project.path),
            advisor: project.lastAdvisor ?? this.registry.getSetting("defaultAdvisor"),
            advisorModel: pinnedModel ?? this.advisorDefaults(project.path).model,
          };
        }),
      ),
    ]);
    return {
      instanceId: this.registry.getSetting("instanceId"),
      label: this.fleetLabel,
      version: this.appVersion,
      platform: process.platform,
      arch: process.arch,
      ...resources,
      liveSessions: records.filter((s) => this.sessions.isLive(s.tabId)).length,
      runningTurns: records.filter((s) => this.sessions.isTurnRunning(s.tabId)).length,
      sampledAt: now,
      projects,
      user: this.fleetUser,
      projectRoots: this.registry.getSetting("fleetProjectRoots"),
      os: hostOs,
      packageManagers,
      // Fleet remote version update (issue #905): the two binaries' facts —
      // the managed omp and this app's own staged/available update.
      ompVersion,
      ompPath: this.ompPath,
      ompPinned: ompPinActive(),
      ompBelowMinimum: ompVersion !== null && compareVersions(ompVersion, MIN_SUPPORTED_OMP) < 0,
      packageFormat: detectPackageFormat(),
      appLatestVersion: this.appUpdater.state.latestVersion,
      appUpdateStaged: this.appUpdater.state.status === "downloaded",
      modelFavorites: this.registry.getFavorites(),
      capabilities: this.capabilitiesProbe.read(this.registry.getSetting("fleetMachineTags")),
      configuredProviders: [
        ...new Set([
          ...this.providerKeys.configuredProviderIds(null),
          ...this.providerOAuth.configuredProviderIds(),
          ...readModelsFileModelProviders(),
        ]),
      ],
    };
  }

  /**
   * The one registration path (issue #904): the user's project:add and the
   * fleet's rung-3 clone/register both land here, so every registered project
   * gets its head watcher and repository key the same way.
   */
  private async addProjectPath(resolved: string): Promise<ProjectRecord> {
    if (isInChatsRoot(this.chatsRoot, resolved)) {
      throw new Error("omp-ui's chats folder can't be registered as a project");
    }
    if (isInFleetWorkspacesRoot(this.fleetWorkspacesRoot, resolved)) {
      throw new Error("omp-ui's ephemeral fleet workspaces folder can't be registered as a project");
    }
    const record = this.registry.addProject(resolved);
    void this.headWatchers.start(resolved);
    // Repository key (issue #903, ADR-0063): resolved off the add path —
    // a git probe must never fail or delay the add itself. One extra
    // broadcast when a key actually lands; a non-git folder resolves
    // null and stays silent, and a failed probe leaves the key null for
    // the startup backfill to retry.
    void this.trackProbe((async () => {
      try {
        const key = await this.fleetCached(this.fleetRepositoryKeys, resolved, 60_000, () =>
          resolveRepositoryKey(resolved),
        );
        if (key === null || key === record.repositoryKey) return;
        this.registry.setProjectRepositoryKey(resolved, key);
        void this.broadcast();
      } catch {
        // Swallowed by design: the add already succeeded.
      }
    })());
    // Project icon (issue #1000): off the add path like the key; an
    // already-registered path keeps a custom pick or explicit initials.
    if (record.icon === null || record.icon.source === "detected") {
      void this.trackProbe((async () => {
        const icon = await detectProjectIcon(resolved, normalizeProjectIconRaster);
        if (this.registry.setProjectIcon(resolved, icon)) void this.broadcast();
      })());
    }
    await this.broadcast();
    return record;
  }

  /** Project sessions on this computer and every joined instance; read by fleet status and the MCP endpoint. */
  private async fleetSessionRows(): Promise<FleetSessionRow[]> {
    const localState = await this.buildState();
    const local = [
      ...localState.projects.flatMap((g) =>
        g.sessions.map((summary) => ({ machineKey: LOCAL_MACHINE_KEY, nickname: null, summary })),
      ),
      ...(localState.ephemeralSessions ?? []).map((summary) => ({
        machineKey: LOCAL_MACHINE_KEY,
        nickname: null,
        summary,
      })),
    ];
    const remote = this.remoteInstances.summaries().flatMap((r) => [
      ...r.projects.flatMap((g) => g.sessions.map((summary) => ({ machineKey: r.id, nickname: r.nickname, summary }))),
      ...(r.ephemeralSessions ?? []).map((summary) => ({ machineKey: r.id, nickname: r.nickname, summary })),
    ]);
    return [...local, ...remote];
  }

  /** Looks up a session summary on any joined remote instance by tabId. */
  private findRemoteSessionSummary(tabId: string): SessionSummary | undefined {
    for (const remote of this.remoteInstances?.summaries() ?? []) {
      for (const group of remote.projects) {
        const found = group.sessions.find((s) => s.tabId === tabId);
        if (found !== undefined) return found;
      }
      const ephemeral = (remote.ephemeralSessions ?? []).find((s) => s.tabId === tabId);
      if (ephemeral !== undefined) return ephemeral;
    }
    return undefined;
  }

  /** Resolves cross-host placement for a /swarm worker (`machine` / `requires`) and syncs HEAD or stages an ephemeral workspace. */
  private async resolveRemoteSwarmPlacement(opts: {
    projectCwd: string;
    machine?: string;
    requires?: string[];
    branch?: string;
  }): Promise<
    | {
        ok: true;
        machineKey: string;
        machineLabel: string;
        projectCwd: string;
        syncBaseRef?: string | null;
        ephemeralWorkspace?: FleetEphemeralWorkspace | null;
      }
    | { ok: false; reason: string }
  > {
    const machines = await this.fleetHosts.machines();
    const localMachine = machines.find((m) => m.key === LOCAL_MACHINE_KEY);
    const localProjects = localMachine?.report?.projects ?? [];
    const localProject = localProjects.find((p) => p.path === opts.projectCwd);
    const repoKey = localProject?.repositoryKey ?? null;
    const requires = opts.requires ?? [];
    const localIsGit = localProject?.isGitRepo !== false && fs.existsSync(path.join(opts.projectCwd, ".git"));
    const canForwardKeys = this.sessionScheduler.hasForwardableModelKey();

    const findProjectOn = (machine: FleetMachine): FleetHostProject | undefined => {
      const projects = machine.report?.projects ?? [];
      if (repoKey !== null) {
        const byKey = projects.find((p) => p.repositoryKey === repoKey);
        if (byKey !== undefined) return byKey;
      }
      return projects.find((p) => p.path === opts.projectCwd);
    };

    const providerEligibleOn = (machine: FleetMachine, project: FleetHostProject | undefined): boolean => {
      if (machine.key === LOCAL_MACHINE_KEY) return project?.providerReady === true;
      if (project?.providerReady === true) return true;
      const hasModelProvider = (machine.report?.configuredProviders ?? []).some(
        (p) => !PROVIDER_KEY_SPECS.some((s) => s.group === "search" && s.id === p.toLowerCase()),
      );
      if (hasModelProvider) return true;
      return canForwardKeys;
    };
    let chosen: FleetMachine | undefined;
    let chosenProject: FleetHostProject | undefined;

    if (opts.machine !== undefined) {
      const needle = opts.machine.trim().toLowerCase();
      chosen = machines.find(
        (m) =>
          m.key.toLowerCase() === needle ||
          (m.nickname !== null && m.nickname.trim().toLowerCase() === needle) ||
          fleetMachineName(m).toLowerCase() === needle,
      );
      if (chosen === undefined) {
        return { ok: false, reason: `Unknown fleet machine "${opts.machine}".` };
      }
      const name = fleetMachineName(chosen);
      if (chosen.status !== "ready" || chosen.report === null) {
        return {
          ok: false,
          reason: `${name} is not ready (${chosen.status}${chosen.error ? `: ${chosen.error}` : ""}).`,
        };
      }
      if (requires.length > 0) {
        const missing = unmetFleetRequirements(chosen.report.capabilities, requires);
        if (missing.length > 0) {
          return { ok: false, reason: `${name} is missing required capabilities: ${missing.join(", ")}.` };
        }
      }
      chosenProject = findProjectOn(chosen);
      if (chosenProject === undefined && (chosen.key === LOCAL_MACHINE_KEY || !localIsGit)) {
        return {
          ok: false,
          reason:
            chosen.key === LOCAL_MACHINE_KEY
              ? `${name} does not have a matching checkout for ${opts.projectCwd}.`
              : `${name} does not have a checkout of ${localProject?.name ?? path.basename(opts.projectCwd)}, and ephemeral workspaces require a git repository.`,
        };
      }
      if (!providerEligibleOn(chosen, chosenProject)) {
        return { ok: false, reason: `${name} has no ready model provider.` };
      }
    } else {
      const eligible: Array<{
        machine: FleetMachine;
        project: FleetHostProject | undefined;
      }> = [];
      const missingNotes: string[] = [];
      for (const machine of machines) {
        if (machine.status !== "ready" || machine.report === null) continue;
        const project = findProjectOn(machine);
        if (project === undefined && (machine.key === LOCAL_MACHINE_KEY || !localIsGit)) continue;
        if (!providerEligibleOn(machine, project)) continue;
        if (requires.length > 0) {
          const missing = unmetFleetRequirements(machine.report.capabilities, requires);
          if (missing.length > 0) {
            missingNotes.push(`${fleetMachineName(machine)} (missing: ${missing.join(", ")})`);
            continue;
          }
        }
        eligible.push({ machine, project });
      }
      const candidates: PlacementCandidate[] = eligible.map(({ machine, project }) => ({
        machineKey: machine.key,
        projectCwd: project?.path ?? opts.projectCwd,
        weight: PLACEMENT_WEIGHT[machine.preference],
        report: machine.report,
        receivedAt: machine.receivedAt,
      }));
      const picked = choosePlacement(candidates, Date.now(), 1);
      if (picked.length === 0) {
        const reqList = requires.join(", ");
        const detail = missingNotes.length > 0 ? `: ${missingNotes.join(", ")}` : "";
        return {
          ok: false,
          reason:
            requires.length > 0
              ? `No fleet machine satisfies requires [${reqList}]${detail}.`
              : "No eligible fleet machine is available for this repository.",
        };
      }
      const hit = eligible.find((e) => e.machine.key === picked[0]!.machineKey)!;
      chosen = hit.machine;
      chosenProject = hit.project;
    }

    const machineLabel = fleetMachineName(chosen);
    if (chosen.key === LOCAL_MACHINE_KEY) {
      return {
        ok: true,
        machineKey: LOCAL_MACHINE_KEY,
        machineLabel,
        projectCwd: chosenProject!.path,
        syncBaseRef: null,
      };
    }

    if (chosenProject === undefined) {
      const branch = opts.branch ?? mintBranchName(worktreeBranchPrefix(opts.projectCwd));
      const staged = await this.sessionScheduler.stageEphemeralWorkspaceForRemote({
        localCwd: opts.projectCwd,
        projectName: localProject?.name ?? path.basename(opts.projectCwd),
        repositoryKey: repoKey,
        machineKey: chosen.key,
        machineName: machineLabel,
        branch,
      });
      if (!staged.ok) {
        return { ok: false, reason: `Failed to stage ephemeral workspace on ${machineLabel}: ${staged.reason}` };
      }
      return {
        ok: true,
        machineKey: chosen.key,
        machineLabel,
        projectCwd: staged.ephemeralWorkspace.workspacePath,
        syncBaseRef: null,
        ephemeralWorkspace: staged.ephemeralWorkspace,
      };
    }

    const synced = await this.sessionScheduler.syncBaseCommitToRemote({
      localCwd: opts.projectCwd,
      machineKey: chosen.key,
      machineName: machineLabel,
      projectCwd: chosenProject.path,
      memberHeadSha: chosenProject.headCommit,
    });
    if (!synced.ok) {
      return { ok: false, reason: `Failed to sync base commit to ${machineLabel}: ${synced.reason}` };
    }
    return {
      ok: true,
      machineKey: chosen.key,
      machineLabel,
      projectCwd: chosenProject.path,
      syncBaseRef: synced.baseRef,
    };
  }

  /** The owner-rendered summary the fleet status tool reads (issue #899). */
  private fleetSessionSummary(tabId: string): Promise<string> {
    const record = this.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return Promise.reject(new Error("session not found"));
    return renderSessionSummary(record, this.registry.projects, (dir, sid) =>
      resolveSessionLocation(this.sessionsRoot, this.archiveRoot, dir, sid),
    );
  }

  /** A dispatched session's summary for its Fleet result: local or proxied, raced against 5 s (issue #957). */
  private async fleetChildSummary(machineKey: string, tabId: string): Promise<string> {
    const read =
      machineKey === LOCAL_MACHINE_KEY
        ? this.fleetSessionSummary(tabId)
        : this.remoteInstances.request(machineKey, CH.fleetSessionSummary, [tabId]);
    const timeout = Promise.withResolvers<null>();
    const timer: NodeJS.Timeout = setTimeout(() => timeout.resolve(null), FLEET_CHILD_SUMMARY_TIMEOUT_MS);
    try {
      const text: unknown = await Promise.race([read, timeout.promise]);
      return typeof text === "string" ? text.trim() : "Summary unavailable.";
    } catch {
      return "Summary unavailable.";
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Suggests a branch name for a plan with omp's own small model. Null on
   * every failure path — the renderer pre-fills its slug-derived name, so
   * this must never throw across IPC.
   */
  private async suggestBranchName(
    projectCwd: string,
    planContext: string,
  ): Promise<string | null> {
    if (!this.ompPath) return null;
    if (
      this.registry.sessions.some(
        (s) => s.projectCwd === projectCwd && s.settledAtMs === null && s.untrusted === true,
      )
    ) {
      return null;
    }
    const role = readOmpModelRole(projectCwd, TITLE_MODEL_ROLES);
    try {
      return await generateBranchNameWithOmp({
        ompPath: this.ompPath,
        projectCwd,
        model: role === null ? null : formatModelRole(role),
        prompt: planContext,
        providerEnv: this.providerKeyOverlay(),
      });
    } catch (err) {
      console.warn("[branch-name] model naming failed:", err);
      return null;
    }
  }

  /** Drops one record's disk memo (or all records when omitted) (#1286). */
  invalidateDiskMemo(tabId?: string): void {
    if (tabId === undefined) this.diskMemo.clear();
    else this.diskMemo.delete(tabId);
  }

  /** Async stat-cached readSessionTitles keyed on every candidate db + its -wal sibling (#1286),
   *  throttling mid-turn -wal churn to DISK_MEMO_BUCKET_MS with one trailing invalidation. */
  private async readCachedSessionTitles(): Promise<SessionTitlesRead["titles"]> {
    const candidates = historyDbCandidates(this.historyEnv);
    const statOne = async (filePath: string): Promise<{ tag: string; present: boolean }> => {
      try {
        const st = await fs.promises.stat(filePath);
        return { tag: `${filePath}:${st.size}:${st.mtimeMs}`, present: true };
      } catch {
        return { tag: `${filePath}:absent`, present: false };
      }
    };
    const [dbStats, walStats] = await Promise.all([
      Promise.all(candidates.map((candidate) => statOne(candidate))),
      Promise.all(candidates.map((candidate) => statOne(`${candidate}-wal`))),
    ]);
    const dbKey = dbStats.map((entry) => entry.tag).join("|");
    const walKey = walStats.map((entry) => entry.tag).join("|");
    const walPresent = walStats.some((entry) => entry.present);
    const key = `${dbKey}|${walKey}`;
    if (this.historyTitlesCache !== null && this.historyTitlesCache.key === key) {
      return this.historyTitlesCache.titles;
    }
    const now = Date.now();
    const hasLiveSession = this.registry.sessions.some((r) => this.sessions.isLive(r.tabId));
    if (
      this.historyTitlesCache !== null &&
      hasLiveSession &&
      this.historyTitlesCache.dbKey === dbKey &&
      this.historyTitlesCache.walPresent &&
      walPresent &&
      now - this.historyTitlesCache.readAtMs < DISK_MEMO_BUCKET_MS
    ) {
      if (this.historyTitlesTrailingTimer === null) {
        const delay = Math.max(1, this.historyTitlesCache.readAtMs + DISK_MEMO_BUCKET_MS - now);
        this.historyTitlesTrailingTimer = setTimeout(() => {
          this.historyTitlesTrailingTimer = null;
          if (this.historyTitlesCache !== null) this.historyTitlesCache.key = "";
        }, delay);
        this.historyTitlesTrailingTimer.unref();
      }
      return this.historyTitlesCache.titles;
    }
    if (this.historyTitlesTrailingTimer !== null) {
      clearTimeout(this.historyTitlesTrailingTimer);
      this.historyTitlesTrailingTimer = null;
    }
    const titles = readSessionTitles(this.historyEnv).titles;
    this.historyTitlesCache = { key, dbKey, walPresent, readAtMs: now, titles };
    return titles;
  }

  private static diskMemoKey(record: OwnedSessionRecord, isLive: boolean): string {
    // Live sessions append to their transcript on every turn step, rewriting
    // cachedModified per broadcast; the bucket absorbs that churn. Dormant and
    // archived sessions keep the exact mtime: nothing rewrites them, so
    // invalidation stays exactly as precise as today. A trailing settle (see
    // memoTrailingMiss) converges the final same-bucket write.
    if (!isLive) return `${record.lineageDir}|${record.sessionId}|${record.cachedTitle}|${record.cachedModified ?? "null"}`;
    const parsed = record.cachedModified === null ? Number.NaN : Date.parse(record.cachedModified);
    const bucket = Number.isFinite(parsed) ? Math.floor(parsed / DISK_MEMO_BUCKET_MS) : "null";
    return `${record.lineageDir}|${record.sessionId}|${record.cachedTitle}|${bucket}`;
  }

  /**
   * Trailing settle: a same-bucket write after fill reads as a memo hit now,
   * but once this bucket has closed, one rebuild re-hydrates so the final
   * title/status/fork-parent always converge. Bounded staleness:
   * DISK_MEMO_BUCKET_MS. Only bucketed (live-at-fill) entries settle; dormant
   * entries key on the exact mtime, so a write already invalidates them.
   * Unparseable or null mtimes never settle (Date.parse → NaN comparisons are
   * false), matching the "null" bucket key.
   */
  private static memoTrailingMiss(
    record: OwnedSessionRecord,
    cached: DiskMemoEntry,
    now: number,
  ): boolean {
    if (!cached.liveAtFill || cached.exactModified === record.cachedModified) return false;
    const parsed = record.cachedModified === null ? Number.NaN : Date.parse(record.cachedModified);
    if (!Number.isFinite(parsed)) return false;
    return now >= Math.floor(parsed / DISK_MEMO_BUCKET_MS + 1) * DISK_MEMO_BUCKET_MS;
  }

  private async buildState(): Promise<BackendState> {
    const allSessions = this.registry.sessions;
    // Issue #1034 / #1286: read-only pass over omp's history.db title index,
    // stat-cached on candidate db + -wal siblings so unchanged builds do not
    // re-open SQLite or scan up to 5,000 rows synchronously. Skip entirely
    // when there are no sessions to title-fill.
    const historyTitlesPromise =
      allSessions.length === 0 ? Promise.resolve<SessionTitlesRead["titles"]>({}) : this.readCachedSessionTitles();
    const tabByLineage = new Map(allSessions.map((r) => [r.lineageDir, r.tabId] as const));
    // Group records by project in one pass; the old per-project filter was
    // O(projects × sessions).
    const byProject = new Map<string, OwnedSessionRecord[]>();
    const chatRecords: OwnedSessionRecord[] = [];
    const ephemeralRecords: OwnedSessionRecord[] = [];
    const liveTabIds = new Set<string>();
    for (const record of allSessions) {
      liveTabIds.add(record.tabId);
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
    for (const project of this.registry.projects) {
      // Summarizes are independent — each reads its own lineage dir, and the registry
      // writes inside are synchronous — so they run concurrently; one slow disk no
      // longer stalls the rest. Order within a group follows the registry array.
      const sessions = await Promise.all(
        (byProject.get(project.path) ?? []).map((record) =>
          this.summarize(record, historyTitlesPromise, tabByLineage, seenSpendFiles),
        ),
      );
      groups.push({ project, sessions });
    }
    // Chats never join a project group (ADR-0059); registry order is newest first.
    const chats = await Promise.all(
      chatRecords.map((record) => this.summarize(record, historyTitlesPromise, tabByLineage, seenSpendFiles)),
    );
    const ephemeralSessions = await Promise.all(
      ephemeralRecords.map((record) => this.summarize(record, historyTitlesPromise, tabByLineage, seenSpendFiles)),
    );
    await historyTitlesPromise;
    for (const tabId of this.diskMemo.keys()) {
      if (!liveTabIds.has(tabId)) this.diskMemo.delete(tabId);
    }
    this.spendCache.prune(seenSpendFiles);
    return {
      projects: groups,
      chats,
      ephemeralSessions,
      defaultMode: this.registry.getSetting("defaultMode"),
      planFormat: this.registry.getSetting("planFormat"),
      hibernateIdleMinutes: this.registry.getSetting("hibernateIdleMinutes"),
      streamStallAbortSeconds: this.registry.getSetting("streamStallAbortSeconds"),
      defaultAgentMode: this.registry.getSetting("defaultAgentMode"),
      workspacePolicy: this.registry.getSetting("workspacePolicy"),
      defaultCompactionMethod: this.registry.getSetting("defaultCompactionMethod"),
      advisorAutoReply: this.registry.getSetting("advisorAutoReply"),
      stallAutoContinue: this.registry.getSetting("stallAutoContinue"),
      desktopNotifications: this.registry.getSetting("desktopNotifications"),
      desktopNotificationSounds: this.registry.getSetting("desktopNotificationSounds"),
      telemetryModelsEnabled: this.registry.getSetting("telemetryModelsEnabled"),
      telemetryThemesEnabled: this.registry.getSetting("telemetryThemesConsentId") !== null,
      htmlArtifactScripts: this.registry.getSetting("htmlArtifactScripts"),
      artifactLibraryEnabled: this.registry.getSetting("artifactLibraryEnabled"),
      deviceAgentAccess: this.registry.getSetting("deviceAgentAccess"),
      defaultAdvisor: this.registry.getSetting("defaultAdvisor"),
      defaultAutoThinking: this.registry.getSetting("defaultAutoThinking"),
      subagentModelInheritByDefault: this.registry.getSetting("subagentModelInheritByDefault"),
      agentRoster: this.registry.getSetting("agentRoster"),
      modelFavorites: this.registry.getFavorites(),
      skipDeleteConfirmation: this.registry.getSetting("skipDeleteConfirmation"),
      skipTerminateConfirmation: this.registry.getSetting("skipTerminateConfirmation"),
      gettingStartedSeen: this.registry.getSetting("gettingStartedSeen"),
      themeId: this.registry.getSetting("themeId"),
      themeMode: this.registry.getSetting("themeMode"),
      lightThemeId: this.registry.getSetting("lightThemeId"),
      darkThemeId: this.registry.getSetting("darkThemeId"),
      storedThemes: this.registry.getSetting("storedThemes"),
      themeRepositories: this.registry.getSetting("themeRepositories"),
      customizationsSources: this.registry.getSetting("customizationsSources"),
      officialThemes: this.registry.getSetting("officialThemes"),
      backdropMotion: this.registry.getSetting("backdropMotion"),
      themeAgentAccess: this.registry.getSetting("themeAgentAccess"),
      issueAgentAccess: this.registry.getSetting("issueAgentAccess"),
      secretAgentAccess: this.registry.getSetting("secretAgentAccess"),
      editorAllowOutsideProject: this.registry.getSetting("editorAllowOutsideProject"),
      fontFamilyId: this.registry.getSetting("fontFamilyId"),
      transcriptWidth: this.registry.getSetting("transcriptWidth"),
      transcriptStyle: this.registry.getSetting("transcriptStyle"),
      experimentsEnabled: this.registry.getSetting("experimentsEnabled"),
      autoresearchEnabled: this.registry.getSetting("autoresearchEnabled"),
      routinesEnabled: this.registry.getSetting("routinesEnabled"),
      persistentAgentsEnabled: this.registry.getSetting("persistentAgentsEnabled"),
      nativeSharingEnabled: this.registry.getSetting("nativeSharingEnabled"),
      guestSession: (() => {
        const auth = currentRemoteAuth();
        return auth?.kind === "guest"
          ? {
              guestId: auth.guestId,
              shareId: auth.shareId,
              tabId: auth.tabId,
              role: auth.role,
              displayName: auth.displayName,
              hostLabel: auth.hostLabel,
            }
          : null;
      })(),
      ...(this.agents.isReady() ? { agentsProtocol: 1 as const } : {}),
      agentFeatures: this.agents.features(),
      swarmEnabled: this.registry.getSetting("swarmEnabled"),
      swarmModels: this.registry.getSetting("swarmModels"),
      chatToolOverrides: this.registry.getSetting("chatToolOverrides"),
      mcpDisabled: this.registry.getSetting("mcpDisabled"),
      swarmDefaultSpendCapUsd: this.registry.getSetting("swarmDefaultSpendCapUsd"),
      planReviewLoopMode: this.registry.getSetting("planReviewLoopMode"),
      planReviewLoopMaxExchanges: this.registry.getSetting("planReviewLoopMaxExchanges"),
      routineWarnCostUsd: this.registry.getSetting("routineWarnCostUsd"),
      routineMaxCostUsd: this.registry.getSetting("routineMaxCostUsd"),
      councilEnabled: this.registry.getSetting("councilEnabled"),
      autoSettleMergedPullRequests: this.registry.getSetting("autoSettleMergedPullRequests"),
      settledRetentionDays: this.registry.getSetting("settledRetentionDays"),
      settledRetentionGraceFloorMs: this.registry.getSetting("settledRetentionGraceFloorMs"),
      settledRetentionNoticeSeen: this.registry.getSetting("settledRetentionNoticeSeen"),
      remoteVsCodeEnabled: this.registry.getSetting("remoteVsCodeEnabled"),
      voiceInputEnabled: this.registry.getSetting("voiceInputEnabled"),
      sttModel: this.registry.getSetting("sttModel"),
      audioInputDevice: this.registry.getSetting("audioInputDevice"),
      audioOutputDevice: this.registry.getSetting("audioOutputDevice"),
      glassChrome: this.registry.getSetting("glassChrome"),
      keybindings: this.registry.getSetting("keybindings"),
      appUpdateCheckOnLaunch: this.registry.getSetting("appUpdateCheckOnLaunch"),
      appUpdateTrain: this.registry.getSetting("appUpdateTrain"),
      vaultRegistry: this.registry.getSetting("vaultRegistry"),
      vaultNoteVoice: this.registry.getSetting("vaultNoteVoice"),
      ompUpdateCheckOnLaunch: this.registry.getSetting("ompUpdateCheckOnLaunch"),
      ompAutoUpgrade: this.registry.getSetting("ompAutoUpgrade"),
      dismissedAppUpdateVersion: this.registry.getSetting("dismissedAppUpdateVersion"),
      dismissedOmpUpdateVersion: this.registry.getSetting("dismissedOmpUpdateVersion"),
      // Instance metadata, not registry state: identical on every read and
      // broadcast, for the desktop window and remote clients alike.
      spawnGate: this.spawnGateState,
      remoteInstances: this.remoteInstances.summaries(),
      fleetPlacement: this.registry.getSetting("fleetPlacement"),
      renderUiAgentAccess: this.registry.getSetting("renderUiAgentAccess"),
      renderHtmlAgentAccess: this.registry.getSetting("renderHtmlAgentAccess"),
      sessionToolsAgentAccess: this.registry.getSetting("sessionToolsAgentAccess"),
      projectToolsAgentAccess: this.registry.getSetting("projectToolsAgentAccess"),
      chatHostToolOverrides: this.registry.getSetting("chatHostToolOverrides"),
      fleetAgentHostTools: this.registry.getSetting("fleetAgentHostTools"),
      fleetExecEnabled: fleetRungAtLeast(this.registry.getSetting("fleetExecCeiling"), "full"),
      fleetExecCeiling: this.registry.getSetting("fleetExecCeiling"),
      fleetGrants: redactFleetGrants(this.registry.getSetting("fleetGrants")),
      fleetPeers: this.fleetPeers.list(),
      fleetPendingReturnInvites: [...this.pendingReturnInvites.values()],
      fleetProjectRoots: this.registry.getSetting("fleetProjectRoots"),
      fleetMachineTags: this.registry.getSetting("fleetMachineTags"),
      fleetPending: this.sessionScheduler.pending(),
      fleetTerminals: this.fleetTerminals.list(),
      swarms: this.swarms.listSummaries(),
      planReviews: this.planReviews.listSummaries(),
    };
  }

  private async summarize(
    record: OwnedSessionRecord,
    // Issue #1034: titles read once per buildState from omp's read-only
    // history.db index, keyed by session id. Gap-fill only — see the fallback
    // chain below. Raw strings; title-card splitting is a renderer concern
    // (parseTitleCard at display time).
    historyTitlesPromise: Promise<SessionTitlesRead["titles"]>,
    // Lineage dir → tabId over the whole registry, built once per buildState.
    tabByLineage: ReadonlyMap<string, string>,
    // Collects active/archived file paths read via spendCache so buildState can prune evicted files.
    seenSpendFiles: Set<string>,
  ): Promise<SessionSummary> {
    const isLive = this.sessions.isLive(record.tabId);
    const liveSpend = this.sessions.sessionSpendSnapshot(record.tabId);
    const useLiveSpend = liveSpend?.available === true;
    const now = Date.now();
    const lookupKey = MainBackend.diskMemoKey(record, isLive);
    const cached = this.diskMemo.get(record.tabId);
    const memoHit =
      cached !== undefined &&
      cached.key === lookupKey &&
      cached.liveAtFill === isLive &&
      !MainBackend.memoTrailingMiss(record, cached, now);

    let loc: SessionLocation;
    let title = record.cachedTitle;
    let hydratedTitle: string | null = null;
    let status: SessionSummary["status"] = null;
    let forkParentDir: string | null = null;
    let spend: SpendTotals | null = null;
    if (memoHit) {
      loc = cached.loc;
      hydratedTitle = cached.hydratedTitle;
      status = cached.hydratedStatus;
      forkParentDir = cached.forkParentDir;
      if (useLiveSpend) {
        spend = liveSpend.total;
      } else if (loc.where === "active" || loc.where === "archived") {
        seenSpendFiles.add(loc.filePath);
        if (!cached.hasDiskSpend || now - cached.spendPlanAt > SPEND_PLAN_TTL_MS) {
          try {
            spend = await this.spendCache.read(loc);
            cached.diskSpend = spend;
            cached.hasDiskSpend = true;
            cached.spendPlanAt = now;
          } catch {
            // Transient spend read failure: drop memo entry rather than caching bad state.
            this.diskMemo.delete(record.tabId);
            spend = null;
          }
        } else {
          spend = cached.diskSpend;
        }
      }
    } else {
      loc = await resolveSessionLocation(
        this.sessionsRoot,
        this.archiveRoot,
        record.lineageDir,
        record.sessionId,
      );
      let hydrateOk = true;
      if (loc.where === "active") {
        try {
          const h = await hydrateSessionFile(loc.filePath);
          forkParentDir = forkParentLineage(h.parentSession, record.lineageDir);
          if (h.title?.trim()) hydratedTitle = h.title;
          status = h.status;
          const patch: Partial<Pick<OwnedSessionRecord, "sessionId" | "cachedTitle" | "cachedModified">> = {};
          if (h.id && h.id !== record.sessionId) patch.sessionId = h.id;
          const headTitle = h.title?.trim() ? h.title : null;
          if (headTitle !== record.cachedTitle) patch.cachedTitle = headTitle;
          const modified = h.mtime.toISOString();
          if (modified !== record.cachedModified) patch.cachedModified = modified;
          if (Object.keys(patch).length > 0) {
            record = this.registry.updateSessionEphemeral(record.tabId, patch) ?? record;
          }
          if (headTitle !== null && record.swarm?.role === "coordinator") {
            this.swarms.onCoordinatorTitleChanged(record.tabId, headTitle);
          }
        } catch {
          // Vanished mid-hydrate — render from cached fields and do not memoize failure.
          hydrateOk = false;
        }
      }
      let spendOk = true;
      let hasDiskSpend = false;
      let diskSpend: SpendTotals | null = null;
      if (useLiveSpend) {
        spend = liveSpend.total;
      } else if (loc.where === "active" || loc.where === "archived") {
        seenSpendFiles.add(loc.filePath);
        try {
          diskSpend = await this.spendCache.read(loc);
          spend = diskSpend;
          hasDiskSpend = true;
        } catch {
          spendOk = false;
          spend = null;
        }
      }
      if (hydrateOk && spendOk) {
        this.diskMemo.set(record.tabId, {
          key: MainBackend.diskMemoKey(record, isLive),
          liveAtFill: isLive,
          exactModified: record.cachedModified,
          filledAt: now,
          spendPlanAt: now,
          loc,
          hydratedTitle,
          hydratedStatus: status,
          forkParentDir,
          diskSpend,
          hasDiskSpend,
        });
      }
    }

    const live: LiveState = isLive
      ? "live"
      : loc.where === "active"
        ? "dormant"
        : loc.where === "archived"
          ? "archived"
          : record.sessionId === null
            // omp writes the transcript lazily, on the first turn. A record
            // that never materialized a session id never had files to lose:
            // it reads dormant (fresh start), not missing (#1265). Same rule
            // prepareResumeRecord applies at spawn-config.ts.
            ? "dormant"
            : "missing";
    const streamStalled = this.sessions.isStreamStalled(record.tabId);
    const turnRunning = this.sessions.isTurnRunning(record.tabId);
    const turnAwaitingAsyncWork = this.sessions.isTurnAwaitingAsyncWork(record.tabId);
    const swarmWorking = isLive && this.swarms.hasInFlightWork(record.tabId);
    const planReviewWorking = this.planReviews.hasInFlightWork(record.tabId);
    const awaitingHumanAnswer = this.sessions.pendingAnswer(record.tabId);
    if (hydratedTitle?.trim()) title = hydratedTitle;
    const sourceTabId = forkParentDir === null ? undefined : tabByLineage.get(forkParentDir);
    const forkSourceTabId =
      sourceTabId !== undefined && sourceTabId !== record.tabId ? sourceTabId : null;
    // Issue #1034 gap-fill: live-file title > cachedTitle > history.db title >
    // "New session" (applied at the return below). Strictly additive — anything
    // already titled keeps its title. Deliberately NOT patched into
    // record.cachedTitle: history.db has no tombstones, so a row may be an
    // orphan for a deleted session until `omp gc`; caching it would persist a
    // possibly-stale title into the registry.
    if (!title?.trim() && record.sessionId) {
      const historyTitles = await historyTitlesPromise;
      const historyTitle = historyTitles[record.sessionId]?.title?.trim();
      if (historyTitle) title = historyTitle;
    }
    const gate = this.sessions.planGate(record.tabId);
    const plan = this.sessions.planStatus(record.tabId);
    // Ephemeral like the plan gate: omp's runtime in the live child owns goal
    // state, so a session with no live process reports none instead of a
    // remembered one (issue #381, ADR-0046).
    const goal = this.sessions.goalState(record.tabId);
    const loop = this.sessions.loopState(record.tabId);
    // Ephemeral like the goal state: the bridge inside the live child owns
    // vibe state, so a session with no live process reports none (#683).
    const vibe = this.sessions.vibeSnapshot(record.tabId);
    const autoresearch = this.sessions.autoresearchSnapshot(record.tabId);
    const bridgeAvailability = this.sessions.bridgeAvailability(record.tabId);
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
      ...(swarmWorking ? { swarmWorking: true } : {}),
      ...(planReviewWorking ? { planReviewWorking: true } : {}),
      awaitingHumanAnswer,
      // Ephemeral like the plan gate (#555): the live child blocks; a session
      // with no process reports none.
      pendingDialogs: this.sessions.pendingDialogs(record.tabId),
      projectRequest: this.sessions.projectRequests.prompt(record.tabId),
      cloneProgress: this.#cloneProgress.get(record.tabId) ?? null,
      secretRequest: this.sessions.secretRequests.prompt(record.tabId),
      ...(this.sessions.secretStore.summaries(record.tabId).length > 0
        ? { heldSecrets: this.sessions.secretStore.summaries(record.tabId) }
        : {}),
      ...(goal === undefined ? {} : { goal }),
      ...(loop === undefined ? {} : { loop }),
      ...(autoresearch === undefined ? {} : { autoresearch }),
      ...(vibe === undefined ? {} : { vibe }),
      modelHold: this.sessions.modelHold(record.tabId),
    };
  }

  /** Throttled to one broadcast per tab per second; a null clears immediately. */
  private reportCloneProgress(tabId: string, line: string | null): void {
    if (line === null) {
      this.#cloneProgress.delete(tabId);
      this.#cloneProgressSentAt.delete(tabId);
      void this.broadcast();
      return;
    }
    const now = Date.now();
    const last = this.#cloneProgressSentAt.get(tabId) ?? 0;
    this.#cloneProgress.set(tabId, line);
    if (now - last < 1_000) return;
    this.#cloneProgressSentAt.set(tabId, now);
    void this.broadcast();
  }

  /** Fans state to every sink; the window sink self-guards, so remote clients survive a closed window. */
  private broadcast(): Promise<void> {
    this.#remoteShareSessionIndex = null;
    if (this.disposed) return Promise.resolve();
    const waiter = { order: ++this.broadcastRequests, settle: Promise.withResolvers<void>() };
    this.broadcastWaiters.push(waiter);
    if (!this.broadcastInFlight) {
      const loop = this.runBroadcastLoop().finally(() => {
        if (this.broadcastLoopPromise === loop) this.broadcastLoopPromise = null;
      });
      this.broadcastLoopPromise = loop;
    }
    return waiter.settle.promise;
  }

  /** One build in flight. A pass publishes for every request queued before it
   * began; later requests drive one more pass. Two same-turn calls -> one pass. */
  private async runBroadcastLoop(): Promise<void> {
    this.broadcastInFlight = true;
    try {
      while (this.broadcastWaiters.length > 0) {
        // Yield one microtask before capturing the cohort so same-turn
        // synchronous broadcast() calls coalesce into a single pass.
        await Promise.resolve();
        const coversThrough = this.broadcastRequests;
        let failure: unknown = null;
        if (!this.disposed) {
          try {
            const state = await this.buildState();
            if (!this.disposed) {
              this.nativeShare.revokeIneligible();
              this.sharedSketches.sweep();
              this.sessions.reconcileCanvasGrants?.();
              this.send(CH.onStateChanged, state);
              this.fleetWake.observe(state);
              this.#releaseBroadcastWaiters();
            }
          } catch (error) {
            failure = error;
          }
        }
        // Orders are monotonic, so the covered waiters are a contiguous prefix.
        const covered: { order: number; settle: PromiseWithResolvers<void> }[] = [];
        while (this.broadcastWaiters.length > 0 && this.broadcastWaiters[0]!.order <= coversThrough) {
          covered.push(this.broadcastWaiters.shift()!);
        }
        for (const w of covered) {
          if (failure === null) w.settle.resolve();
          else w.settle.reject(failure);
        }
      }
    } finally {
      this.broadcastInFlight = false;
    }
  }

  /** Resolves after the next completed state broadcast, or after `timeoutMs`: fleet status and MCP session_status long-polls. */
  #nextBroadcast(timeoutMs: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = (): void => {
      clearTimeout(timer);
      this.#broadcastWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    this.#broadcastWaiters.add(done);
    return promise;
  }

  /** Wakes every long-poll fleet status waiter after a completed broadcast (issue #958). */
  #releaseBroadcastWaiters(): void {
    for (const w of [...this.#broadcastWaiters]) w();
  }

  readonly #remoteRpcWaiters = new Map<string, (frame: RpcFrame) => void>();
  /** Per-broadcast O(1) index of remote Fleet sessions for Native Multiplayer lookups. */
  #remoteShareSessionIndex: Map<
    string,
    {
      ownerInstanceId: string;
      projectCwd: string;
      cwd: string;
      base: string | null;
      title: string;
      status: NativeShareSessionStatus;
      needsWriteApprovalPin: boolean;
      turnRunning: boolean;
    }
  > | null = null;

  private remoteInternalRpcRequest(
    instanceId: string,
    tabId: string,
    cmd: Record<string, unknown>,
    timeoutMs = 5_000,
  ): Promise<RpcFrame | null> {
    const id = `ns_rm_${randomUUID()}`;
    const { promise, resolve } = Promise.withResolvers<RpcFrame | null>();
    const timer = setTimeout(() => {
      this.#remoteRpcWaiters.delete(id);
      resolve(null);
    }, timeoutMs);
    timer.unref?.();
    this.#remoteRpcWaiters.set(id, (frame) => {
      clearTimeout(timer);
      resolve(frame);
    });
    if (!this.remoteInstances.tryNotify(instanceId, CH.rpcSend, [tabId, { ...cmd, id }])) {
      clearTimeout(timer);
      this.#remoteRpcWaiters.delete(id);
      resolve(null);
    }
    return promise;
  }

  private resolveShareSession(tabId: string): {
    ownerInstanceId: string | null;
    projectCwd: string;
    cwd: string;
    base: string | null;
    title: string;
    status: NativeShareSessionStatus;
    needsWriteApprovalPin: boolean;
    turnRunning: boolean;
  } | null {
    const localRec = this.registry.findSession(tabId);
    if (localRec !== undefined) {
      const liveEntry = this.sessions.liveEntry(tabId);
      const status = classifyNativeShareSessionStatus(localRec, liveEntry?.kind);
      return {
        ownerInstanceId: null,
        projectCwd: localRec.projectCwd,
        cwd: localRec.worktree?.path || localRec.projectCwd,
        base: localRec.worktree?.base ?? null,
        title: localRec.cachedTitle?.trim() || "New session",
        status,
        needsWriteApprovalPin: localRec.approvalMode === null || localRec.approvalMode === "yolo",
        turnRunning: this.sessions.isTurnRunning(tabId),
      };
    }
    // Saved shares are read while the constructor still runs, before the joined machines exist.
    if (!this.remoteInstances) return null;
    if (this.#remoteShareSessionIndex === null) {
      const index = new Map<
        string,
        {
          ownerInstanceId: string;
          projectCwd: string;
          cwd: string;
          base: string | null;
          title: string;
          status: NativeShareSessionStatus;
          needsWriteApprovalPin: boolean;
          turnRunning: boolean;
        }
      >();
      for (const inst of this.remoteInstances.summaries()) {
        for (const group of inst.projects) {
          for (const session of group.sessions) {
            let status: NativeShareSessionStatus;
            if (inst.status === "joined") {
              status = classifyNativeShareSessionStatus(
                session,
                session.live === "live" ? "rpc-ui" : undefined,
              );
            } else if (inst.status === "connecting" || inst.status === "unreachable") {
              const baseStatus = classifyNativeShareSessionStatus(session, undefined);
              status = baseStatus === "ineligible" ? "ineligible" : "dormant-eligible";
            } else {
              status = "ineligible";
            }
            index.set(session.tabId, {
              ownerInstanceId: inst.id,
              projectCwd: group.project.path,
              cwd: session.worktree?.path || group.project.path,
              base: session.worktree?.base ?? null,
              title: session.title?.trim() || session.cachedTitle?.trim() || "New session",
              status,
              needsWriteApprovalPin: session.approvalMode === null || session.approvalMode === "yolo",
              turnRunning: session.turnRunning === true,
            });
          }
        }
      }
      this.#remoteShareSessionIndex = index;
    }
    return this.#remoteShareSessionIndex.get(tabId) ?? null;
  }

  readonly #inflightStartCountByProject = new Map<string, number>();
  readonly #inflightCollaboratorResumes = new Map<
    string,
    {
      promise: Promise<GuestSessionLaunchResult>;
      waiters: Map<string, { auth: NativeShareGuestAuth }>;
      settled: boolean;
      remainingWaiters: number;
      anyAuthorized: boolean;
    }
  >();

  private resolveShareProject(
    projectCwd: string,
    instanceId: string | null,
  ): NativeShareProjectInfo | null {
    if (instanceId === null) {
      const proj = this.registry.projects.find((p) => p.path === projectCwd);
      if (!proj) return null;
      const liveEligibleTabIds = this.registry.sessions
        .filter(
          (s) =>
            s.projectCwd === projectCwd &&
            classifyNativeShareSessionStatus(s, this.sessions.liveEntry(s.tabId)?.kind) ===
              "live-eligible",
        )
        .map((s) => s.tabId);
      return {
        projectCwd,
        instanceId: null,
        projectName: proj.name,
        liveEligibleTabIds,
        hostLabel: os.hostname(),
        hostStatus: "online",
      };
    }
    const inst = this.remoteInstances.summaries().find((r) => r.id === instanceId);
    if (
      !inst ||
      (inst.status !== "joined" && inst.status !== "connecting" && inst.status !== "unreachable")
    ) {
      return null;
    }
    const hostStatus: "online" | "offline" = inst.status === "joined" ? "online" : "offline";
    const group = inst.projects.find((g) => g.project.path === projectCwd);
    if (!group) {
      if (hostStatus === "offline") {
        return {
          projectCwd,
          instanceId,
          projectName: path.basename(projectCwd) || projectCwd,
          liveEligibleTabIds: [],
          hostLabel: inst.nickname,
          hostStatus: "offline",
        };
      }
      return null;
    }
    const liveEligibleTabIds =
      hostStatus === "online"
        ? group.sessions
            .filter(
              (s) =>
                classifyNativeShareSessionStatus(s, s.live === "live" ? "rpc-ui" : undefined) ===
                "live-eligible",
            )
            .map((s) => s.tabId)
        : [];
    return {
      projectCwd,
      instanceId,
      projectName: group.project.name,
      liveEligibleTabIds,
      hostLabel: inst.nickname,
      hostStatus,
    };
  }

  /** Resolves the effective session cwd for an eligible shared tab (never trusts client paths). */
  private sharedTabCwd(tabId: string): string {
    return this.sharedTabDiffContext(tabId).cwd;
  }

  /** Resolves cwd, optional worktree base ref, and owning instance for a shared tab's diff/file queries. */
  private sharedTabDiffContext(tabId: string): {
    cwd: string;
    base: string | null;
    ownerInstanceId: string | null;
  } {
    const resolved = this.resolveShareSession(tabId);
    if (!resolved || resolved.status === "ineligible") {
      throw new Error("Session is not eligible for shared access.");
    }
    if (resolved.ownerInstanceId !== null && resolved.status !== "live-eligible") {
      throw new Error("Remote host is currently unreachable or the session is hibernated.");
    }
    if (!resolved.cwd) throw new Error("Session has no working directory.");
    return {
      cwd: resolved.cwd,
      base: resolved.base,
      ownerInstanceId: resolved.ownerInstanceId,
    };
  }

  /** Emits `native-share:diffChanged` for every actively shared tab matching `projectCwd`. */
  private notifySharedDiffChanged(projectCwd: string): void {
    for (const tabId of this.nativeShare.activeSharedTabIds()) {
      const rec = this.registry.findSession(tabId);
      if (!rec) continue;
      const cwd = rec.worktree?.path || rec.projectCwd;
      if (cwd === projectCwd || rec.projectCwd === projectCwd) {
        this.send(CH.onNativeShareDiffChanged, tabId);
      }
    }
  }

  /**
   * Observes/transforms outbound `rpc:frame`s for Native Multiplayer:
   * - Reconciles `queue_update` and `get_state` queuedMessages into `NativeShareQueueLedger`.
   * - Partitions `abort_and_restore_queue` responses by sender, unicasting guest drafts via
   *   `sendToGuest` and returning only host-owned drafts on the host frame.
   */
  private transformOutboundRpcFrame(tabId: string, frame: RpcFrame): RpcFrame {
    if (!this.nativeShare.hasTabActivity(tabId)) return frame;
    const rec = frame as Record<string, unknown>;
    if (rec.type === "response" && typeof rec.id === "string") {
      this.nativeShare.settleChatDigest(tabId, rec.id, rec.success !== false);
    }
    if (rec.type === "queue_update") {
      const steering = Array.isArray(rec.steering)
        ? rec.steering.filter((s): s is string => typeof s === "string")
        : [];
      const followUp = Array.isArray(rec.followUp)
        ? rec.followUp.filter((s): s is string => typeof s === "string")
        : [];
      this.nativeShare.reconcileQueue(tabId, { steering, followUp });
      return frame;
    }
    if (rec.type === "response" && rec.command === "get_state" && rec.data && typeof rec.data === "object") {
      const data = rec.data as Record<string, unknown>;
      if (data.queuedMessages && typeof data.queuedMessages === "object") {
        const q = data.queuedMessages as Record<string, unknown>;
        const steering = Array.isArray(q.steering)
          ? q.steering.filter((s): s is string => typeof s === "string")
          : [];
        const followUp = Array.isArray(q.followUp)
          ? q.followUp.filter((s): s is string => typeof s === "string")
          : [];
        this.nativeShare.reconcileQueue(tabId, { steering, followUp });
      }
      return frame;
    }
    if (
      rec.type === "response" &&
      rec.command === "abort_and_restore_queue" &&
      rec.success !== false &&
      rec.data &&
      typeof rec.data === "object"
    ) {
      const data = rec.data as Record<string, unknown>;
      const parseEntries = (raw: unknown): NativeShareRestoredEntry[] => {
        if (!Array.isArray(raw)) return [];
        const out: NativeShareRestoredEntry[] = [];
        for (const item of raw) {
          if (typeof item === "string") {
            out.push({ text: item, images: [] });
          } else if (item && typeof item === "object" && typeof (item as Record<string, unknown>).text === "string") {
            const obj = item as Record<string, unknown>;
            const images = Array.isArray(obj.images)
              ? (obj.images as Array<{ type: "image"; data: string; mimeType: string }>)
              : [];
            out.push({ text: obj.text as string, images });
          }
        }
        return out;
      };
      const restored: NativeShareRestoredDrafts = {
        steering: parseEntries(data.steering),
        followUp: parseEntries(data.followUp),
        imagesDropped: data.imagesDropped === true,
        truncated: data.truncated === true,
      };
      const partitioned = this.nativeShare.queueLedger.partitionRestored(
        tabId,
        restored,
        os.hostname(),
      );
      for (const [guestId, guestDrafts] of partitioned.byGuest) {
        if (guestDrafts.steering.length > 0 || guestDrafts.followUp.length > 0) {
          this.remote.sendToGuest(guestId, CH.onNativeShareRestoredDrafts, [tabId, guestDrafts]);
        }
      }
      return {
        ...frame,
        data: {
          ...data,
          steering: partitioned.host.steering,
          followUp: partitioned.host.followUp,
        },
      };
    }
    return frame;
  }

  /**
   * Orchestrates `CH.rpcSend` for both owner and participant guest callers:
   * - Enforces per-sender queue ownership on `remove_queued_message` / `promote_queued_message`.
   * - Resolves guest `guestAttachmentIds` and busy-route `@file` mentions server-side.
   * - Atomically prepends unread `<chat>` digest (two-phase peek/commit).
   * - Records queue ownership in `NativeShareQueueLedger` on accepted enqueues.
   */
  private async handleClientRpcSend(
    tabId: string,
    cmd: RpcFrame,
    auth: ReturnType<typeof currentRemoteAuth>,
  ): Promise<void> {
    try {
      await this.#dispatchClientRpcSend(tabId, cmd, auth);
    } catch (err) {
      const rec = cmd as Record<string, unknown>;
      console.error("[rpc:send] dispatch failed:", err);
      if (typeof rec.id === "string") {
        const errorFrame: RpcFrame = {
          type: "response",
          id: rec.id,
          command: typeof rec.type === "string" ? rec.type : "unknown",
          success: false,
          error: err instanceof Error ? err.message : "Failed to dispatch RPC command.",
        };
        if (auth?.kind === "guest") {
          this.remote.sendToGuest(auth.guestId, CH.onRpcFrame, [tabId, errorFrame]);
        } else {
          this.send(CH.onRpcFrame, tabId, errorFrame);
        }
      }
    }
  }

  async #dispatchClientRpcSend(
    tabId: string,
    cmd: RpcFrame,
    auth: ReturnType<typeof currentRemoteAuth>,
  ): Promise<void> {
    let finalCmd: Record<string, unknown> = { ...(cmd as Record<string, unknown>) };
    const ownerBefore = this.remoteInstances.ownerOf(tabId);
    if ("reviewGuard" in finalCmd &&
        (!auth || auth.kind === "guest" || ownerBefore !== null || "reviewSelection" in finalCmd)) {
      throw new Error("Invalid review handoff");
    }
    if ("sharedDocSelection" in finalCmd) {
      const request = sanitizeGuestRpcCommand(cmd, "participant");
      if (!request || !isSharedDocSendSelection(request.sharedDocSelection)) {
        throw new Error("Invalid shared document selection");
      }
      const selection = request.sharedDocSelection;
      const prepared = this.nativeShare.prepareSharedDocSend(auth, tabId, selection);
      const prefix = auth?.kind === "guest"
        ? `[${auth.principalKind === "member" ? "Member" : "From"} ${prepared.author.name}]\n`
        : "";
      const body = [
        DOC_PROSE,
        `Document ${prepared.docId}, revision ${prepared.revision} (${prepared.hash}):`,
        "```markdown",
        prepared.quote,
        "```",
        ...(prepared.note ? [`Note from ${prepared.author.name}: ${prepared.note}`] : []),
      ].join("\n");
      const message = prefix + body;
      if (message.length > GUEST_MAX_MESSAGE_CHARS) throw new Error("Selection exceeds the prompt limit");
      finalCmd = {
        type: "prompt", id: request.id, message,
        streamingBehavior: "followUp",
        sharedDocSelection: selection,
      };
    } else if ("reviewSelection" in finalCmd) {
      // Accept a selector, never caller-supplied annotations or routing flags.
      const request = sanitizeGuestRpcCommand(cmd, "participant");
      if (!request || !isReviewSelection(request.reviewSelection)) {
        throw new Error("Invalid review selection");
      }
      const prepared = await this.nativeShare.prepareReview(auth, tabId, request.reviewSelection);
      const guest = this.nativeShare.authorizeReview(auth, tabId, "send");
      if (this.remoteInstances.ownerOf(tabId) !== ownerBefore ||
          !this.nativeShare.checkReviewResponse(auth, tabId, prepared.epoch, prepared.version)) {
        throw new Error("Review changed. Preview again.");
      }
      const prefix = guest
        ? `[${guest.principalKind === "member" ? "Member" : "From"} ${prepared.actor.name}]\n`
        : "";
      const message = prefix + prepared.body;
      if (message.length > GUEST_MAX_MESSAGE_CHARS) throw new Error("Review exceeds the prompt limit");
      finalCmd = {
        type: "prompt", id: request.id, message,
        streamingBehavior: "followUp",
        reviewGuard: { binding: prepared.binding, requireApproval: guest !== null },
      };
    } else if (auth?.kind === "guest") {
      const sanitized = sanitizeGuestRpcCommand(cmd, auth.role, auth.displayName, auth.principalKind);
      if (sanitized === null) return;
      finalCmd = sanitized;

      if (finalCmd.type === "remove_queued_message" || finalCmd.type === "promote_queued_message") {
        const queue =
          finalCmd.type === "remove_queued_message"
            ? (finalCmd.queue as "steering" | "followUp")
            : "followUp";
        const msg = finalCmd.message as string;
        const matchedRaw = this.nativeShare.queueLedger.resolveOwnedRawText(
          tabId,
          queue,
          msg,
          "guest",
          auth.guestId,
        );
        if (matchedRaw === null) {
          this.remote.sendToGuest(auth.guestId, CH.onRpcFrame, [
            tabId,
            {
              type: "response",
              ...(typeof finalCmd.id === "string" ? { id: finalCmd.id } : {}),
              command: finalCmd.type,
              success: false,
              error: "You can only edit or cancel your own queued messages.",
            },
          ]);
          return;
        }
        finalCmd.message = matchedRaw;
      }

      const isPromptLike =
        finalCmd.type === "prompt" ||
        finalCmd.type === "follow_up" ||
        finalCmd.type === "steer" ||
        finalCmd.type === "abort_and_prompt";

      if (isPromptLike) {
        const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
        const docBlocks: string[] = [];

        const ownerInstanceIdForAttach = this.remoteInstances.ownerOf(tabId);
        if (Array.isArray(finalCmd.guestAttachmentIds)) {
          const uploadIds = finalCmd.guestAttachmentIds as string[];
          delete finalCmd.guestAttachmentIds;
          try {
            const entries = this.nativeShare.resolveGuestUploads(tabId, auth.guestId, uploadIds);
            for (const entry of entries) {
              if (entry.kind === "image") {
                images.push(readGuestUploadImage(entry));
              } else {
                const safeName =
                  entry.name.replace(/[<>\r\n]/g, "").replace(/:\s+/g, " - ").trim() || "document";
                let targetPath = entry.absPath;
                if (ownerInstanceIdForAttach !== null) {
                  const data = fs.readFileSync(entry.absPath).toString("base64");
                  const attached = await this.remoteInstances.request(
                    ownerInstanceIdForAttach,
                    CH.attachDocument,
                    [
                      tabId,
                      [
                        {
                          type: "document",
                          name: entry.name,
                          mimeType: entry.mimeType,
                          data,
                        },
                      ],
                    ],
                  );
                  if (!Array.isArray(attached) || typeof attached[0]?.path !== "string" || attached[0].path.length === 0) {
                    throw new Error("Failed to transfer document attachment to remote host.");
                  }
                  targetPath = attached[0].path;
                }
                docBlocks.push(`${safeName}: ${targetPath}`);
              }
            }
          } catch (err) {
            this.remote.sendToGuest(auth.guestId, CH.onRpcFrame, [
              tabId,
              {
                type: "response",
                ...(typeof finalCmd.id === "string" ? { id: finalCmd.id } : {}),
                command: finalCmd.type,
                success: false,
                error: err instanceof Error ? err.message : "Invalid guest attachment.",
              },
            ]);
            return;
          }
        }

        let message = typeof finalCmd.message === "string" ? finalCmd.message : "";
        if (docBlocks.length > 0) {
          const block = `<attached documents>\n${docBlocks.join("\n")}\n</attached documents>`;
          message = message.trim().length > 0 ? `${message}\n\n${block}` : block;
        }

        const isTurnBusyNow =
          ownerInstanceIdForAttach !== null
            ? (this.resolveShareSession(tabId)?.turnRunning ?? false)
            : this.sessions.isTurnRunning(tabId);
        if (isTurnBusyNow && message.includes("@")) {
          try {
            const { cwd, ownerInstanceId } = this.sharedTabDiffContext(tabId);
            const { text: rawBody } = splitAnnotationContext(splitGuestPromptPrefix(message).text);
            const resolved = (
              ownerInstanceId !== null
                ? await this.remoteInstances.request(ownerInstanceId, CH.resolveFileMentions, [
                    cwd,
                    rawBody,
                  ])
                : await resolveFileMentions(cwd, rawBody, {
                    realpathConfine: true,
                    skipNames: this.nativeShare.activeParticipantSkipNames(tabId),
                  })
            ) as Awaited<ReturnType<typeof resolveFileMentions>>;
            if (resolved.contextText) {
              message = `${message}${resolved.contextText}`;
            }
            for (const img of resolved.images) {
              images.push(img);
            }
          } catch {
            // Non-fatal: mention stays literal.
          }
        }

        finalCmd.message = message;
        if (images.length > 0) {
          finalCmd.images = images;
        }
      }
    }

    const isPromptCommand =
      finalCmd.type === "prompt" ||
      finalCmd.type === "follow_up" ||
      finalCmd.type === "steer" ||
      finalCmd.type === "abort_and_prompt";

    let pendingDigest: { digest: string; messageIds: string[] } | null = null;
    if (!("reviewGuard" in finalCmd) && isPromptCommand && typeof finalCmd.message === "string") {
      const peeked = this.nativeShare.peekUnreadChatDigest(tabId);
      if (peeked !== null) {
        pendingDigest = peeked;
        const { sender, text: body } = splitGuestPromptPrefix(finalCmd.message);
        if (sender !== null) {
          finalCmd.message = `[From ${sender}]\n${peeked.digest}\n\n${body}`;
        } else {
          finalCmd.message = `${peeked.digest}\n\n${finalCmd.message}`;
        }
      }
    }

    const ownerInstanceId = this.remoteInstances.ownerOf(tabId);
    const remoteSession = ownerInstanceId !== null ? this.resolveShareSession(tabId) : null;
    const turnBusy =
      ownerInstanceId !== null
        ? (remoteSession?.turnRunning ?? false)
        : this.sessions.isTurnRunning(tabId);
    if (ownerInstanceId !== null) {
      if (auth?.kind === "guest" && (remoteSession === null || remoteSession.status !== "live-eligible")) {
        throw new Error("Remote session is not live or its host is unreachable.");
      }
      const dispatched = this.remoteInstances.tryNotify(ownerInstanceId, CH.rpcSend, [
        tabId,
        finalCmd as RpcFrame,
      ]);
      if (!dispatched) {
        if (auth?.kind === "guest" || "reviewGuard" in finalCmd) {
          throw new Error("Remote host connection dropped before sending the command.");
        }
        return;
      }
    } else {
      const dispatched = this.sessions.clientRpcSend(tabId, finalCmd as RpcFrame);
      if (!dispatched) return;
    }

    if (pendingDigest !== null) {
      if (typeof finalCmd.id === "string") {
        this.nativeShare.markChatDigestInFlight(tabId, finalCmd.id, pendingDigest.messageIds);
      } else {
        this.nativeShare.commitChatDigestDelivered(tabId, pendingDigest.messageIds);
      }
    }

    if (("reviewSelection" in cmd || this.nativeShare.hasTabActivity(tabId)) && typeof finalCmd.message === "string") {
      if (finalCmd.type === "promote_queued_message") {
        this.nativeShare.queueLedger.recordPromote(
          tabId,
          finalCmd.message,
          auth?.kind === "guest" ? "guest" : "host",
          auth?.kind === "guest" ? auth.guestId : "host",
        );
      }
      let queue: "steering" | "followUp" | null = null;
      if (finalCmd.type === "steer") {
        queue = "steering";
      } else if (finalCmd.type === "follow_up") {
        queue = "followUp";
      } else if (finalCmd.type === "prompt" && (turnBusy || finalCmd.streamingBehavior)) {
        queue = finalCmd.streamingBehavior === "steer" ? "steering" : "followUp";
      }
      if (queue !== null) {
        const owner =
          auth?.kind === "guest"
            ? { senderKind: "guest" as const, senderId: auth.guestId, senderName: auth.displayName }
            : { senderKind: "host" as const, senderId: "host", senderName: os.hostname() };
        this.nativeShare.queueLedger.recordEnqueue(tabId, queue, finalCmd.message, owner);
      }
    }
  }
}
