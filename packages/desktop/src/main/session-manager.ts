import { randomUUID } from "node:crypto";
import type { ReviewBinding } from "@omp-ui/core/native-share-review";
import { reviewRoot } from "./native-review-source";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CH,
  base64Bytes,
  bracketedImagePaste,
  browserPaneGuide,
  browserPaneStandingGuidance,
  canonicalCheckoutKey,
  capabilityToolMutationMessage,
  askContextArmMessage,
  askContextText,
  projectScopeGuidance,
  projectScopeGuide,
  type GuideSlug,
  type LoopState,
  type ProjectScopeInput,
  type ProjectScopeRole,
  openUiGuidance,
  shouldArmOpenUiGuidance,
  standingGuidanceSetMessage,
  type StandingGuidanceSections,
  type SessionToolAccess,
  readAskContext,
  renderSessionSummary,
  stageAskContext,
  carryoverContextArmMessage,
  CARRYOVER_CONTEXT_CHAR_MAX,
  stageFleetPrompt,
  readFleetPrompt,
  consumeFleetPrompt,
  fleetPromptCommandId,
  readFleetInbox,
  stageFleetInbox,
  consumeFleetInbox,
  fleetSendCommandId,
  fleetSendText,
  FLEET_SEND_COMMAND_PREFIX,
  AGENT_ADVICE_CUSTOM_TYPE,
  SWARM_WAKE_CUSTOM_TYPE,
  agentAdviceArmMessage,
  agentAdviceCommandId,
  agentAdviceDeliveredCard,
  fleetWakeArmMessage,
  FLEET_WAKE_COMMAND_PREFIX,
  fleetWakeCommandId,
  fleetWakeDeliveredId,
  fleetWakeAcknowledgedId,
  parseSwarmWakeCard,
  planReviewWakeDeliveredCard,
  type AgentAdviceCard,
  planReviewPlannerTabId,
  PLAN_EXECUTE,
  PLAN_EXECUTE_LINKED,
  type PlanReviewHostToolRole,
  capabilitiesMessage,
  CAPABILITIES_STATUS_KEY,
  deleteSessionFiles,
  chatDirPath,
  chatKnowledgeHome,
  CHAT_VAULT_PROJECT_NAME,
  createChatDir,
  removeChatDir,
  isCanonicalFleetWorkspaceDir,
  removeFleetWorkspaceDir,
  PROVIDER_KEY_SPECS,
  type FleetEphemeralWorkspace,
  eventFilterEchoIsDelta,
  EVENT_FILTER_COMMAND_ID,
  serializeRpcCommand,
  isObject,
  projectToolAccess,
  projectToolsRegistered,
  resolveHostToolEnabled,
  sessionToolAccess,
  sessionToolsRegistered,
  fleetHostToolsRegistered,
  type ProjectToolAccess,
  formatProjectList,
  isAgentAuthoringSessionEligible,
  isOutsideSenderKind,
  readInstalledOmpVersion,
  readInstalledOmpVersionCached,
  nativePlanResponseFor,
  setEventFilterCommand,
  setAskDialogCommand,
  setHostUriSchemesCommand,
  autoresearchArmMessage,
  vibeArmMessage,
  preciseArmMessage,
  sessionSpendArmMessage,
  type SessionSpendSnapshot,
  mintLineageDirName,
  settledWithin,
  forkSessionFile,
  findObsidianList,
  getOmpAgentDir,
  linkProjectOmpDir,
  assertUntrustedSupported,
  isHtmlPlanPath,
  applyWorktreeFiles,
  isEmptyCleanWorktree,
  planMergedWorktreeReclaim,
  withoutAppImageRuntime,
  withoutProviderKeys,
  isWithin,
  knowledgeVaultGuidance,
  knowledgeVaultGuide,
  mcpRuntimeStatusMessage,
  privateChildEnv,
  providerKeyEnv,
  privateGuardArmMessage,
  ensureSessionTempDir,
  removeSessionTempDir,
  sessionTempChildEnv,
  supportsSessionTempIsolation,
  routineGuardArmMessage,
  MAX_DOCUMENT_BATCH_BYTES,
  readScratchDocument,
  resolveDocument,
  writeImageAttachment,
  resolveKnowledgeHome,
  resolveVaultProject,
  plainVaultProject,
  type VaultProjectIdentity,
  normalizeControlFrame,
  observedFrameModel,
  observedFrameSessionId,
  parseCapabilitySnapshot,
  type CapabilitySnapshot,
  planMessage,
  planHandoffDescendants,
  swarmWorkerTabIds,
  type PlanStatus,
  type BrowserPaneClearDataResult,
  type BrowserPaneDiagnostics,
  type BrowserPaneEnsureResult,
  type DevicePaneAction,
  type DevicePaneDiagnostics,
  type DevicePaneEnsureResult,
  type DevicePaneInputEvent,
  type DevicePaneState,
  type BrowserPaneInputEvent,
  type BrowserPaneNavigate,
  type BrowserPanePickResult,
  type PlanAnswerResult,
  type PlanRenderResult,
  type PlanReviewVerdict,
  type PlanFormat,
  type ProviderKeys,
  type Registry,
  resolveSessionLocation,
  resolveSubagentOverlayEntries,
  RpcClient,
  type RpcSinks,
  spawnOmp,
  writeImageToScratch,
  writeSubagentModelOverlay,
  MAX_IMAGE_BYTES,
  type ConsoleProgram,
  type DeleteSessionPreview,
  type DeleteSessionResult,
  type ImageAttachment,
  type DocumentAttachment,
  type ModelHold,
  type UnreachableModelHold,
  modelHoldNotice,
  parseModelNotFoundWarning,
  type ModelCatalogSnapshot,
  type FleetModelChoice,
  type CheckoutReservationResult,
  type FleetSpawnSpec,
  type ProjectRecord,
  type SpawnAnswer,
  parseModelRole,
  resolveFleetModelChoice,
  validateFleetModel,
  type OwnedSessionRecord,
  type LocalFileReadResult,
  type EvalMediaReadResult,
  type MediaCatalogSnapshot,
  type FleetAgentUpdateAnswer,
  type FleetDispatchRequest,
  type FleetDispatchResult,
  type FleetDetachedExecStartOutcome,
  type FleetExecOutcome,
  type FleetExecPollOutcome,
  type FleetMachine,
  type FleetProjectManageOutcome,
  type FleetToolExecArgs,
  type FleetToolExecPollArgs,
  type FleetToolProjectArgs,
  type ProjectAddToolArgs,
  type FleetToolUpdateArgs,
  type FleetToolSendArgs,
  type FleetSendRequest,
  type FleetSendOutcome,
  type FleetToolFinishArgs,
  type FleetFinishRequest,
  type FleetPullBranchOptions,
  type FleetPullBranchResult,
  type FleetFinishOutcome,
  type FleetFinishWorkingBranch,
  type FleetRequester,
  type FleetSessionRequest,
  type FleetStopOutcome,
  type FleetSettleOutcome,
  type AskSource,
  type ObsidianListEntry,
  type RpcFrame,
  type ResumeSpawnRequest,
  type SharedResumeSpawnSpec,
  type GoalState,
  type VibeSnapshot,
  type AutoresearchSnapshot,
  type CapabilityToolMutationRequest,
  type CapabilityOverrideRequest,
  capabilityOverrideMessage,
  type SessionCapabilitiesResult,
  type SessionCouncilStatus,
  type SetSessionToolEnabledResult,
  type SetSessionCapabilityOverridesResult,
  type SessionCapabilityOverrides,
  booleanMapEquals,
  type SessionMode,
  type SubagentModelMap,
  type ApprovalMode,
  type ServiceTier,
  type SessionWorktree,
  type ProjectSpawnRequest,
  type SpawnRequest,
  type WorktreeReleaseOptions,
  type WorktreeReleaseResult,
  type CollabAccess,
  type CollabCliDeps,
  type CollabTabSnapshot,
  type WorktreeSyncResult,
  type DiscardedApplyResult,
  type DiscardedChange,
  type VaultAction,
  LIMITS_COMMAND,
  readSpillFile,
  spillRootForTranscript,
  type SpillReadResult,
  transcriptSpillCapable,
  type SaveStoredThemeResult,
  type ThemeApplyResult,
  type ThemeList,
  type ThemeSetArgs,
  type ThemeSetOutcome,
  type ThemeSource,
  type ProjectWorktreeSetup,
  type WorktreeSetupState,
  type ThemeToolArgs,
  SECRET_REQUESTS_PER_RUN,
  type SecretRequestPrompt,
  type SecretRequestDecision,
  type NewRpcSpawnRequest,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
} from "@omp-ui/core";
import { CollabTracker } from "./collab-tracker";
import { checkLocalFilesAtRoot, readLocalFileAtRoot } from "./local-file-io";
import { EvalMediaTracker } from "./eval-media-tracker";
import {
  readEvalMediaFile,
  readMediaCatalog as probeMediaCatalog,
} from "@omp-ui/core";
import type { Attention } from "./desktop-notifier";
import { BrowserPaneHost, type BrowserPaneHostDeps } from "./browser-pane-host";
import { DevicePaneHost, type DevicePaneHostDeps } from "./device-pane-host";
import type { DesktopMediaLease } from "../browser-pane-desktop-protocol";
import type { BreadcrumbSink } from "./breadcrumbs";
import type { FrameObserver } from "./frame-observer";
import {
  createPtyLiveEntry,
  createRpcLiveEntry,
  MAX_PRE_READY_COMMANDS,
  type LiveEntry,
  type RpcLiveEntry,
  wirePtyData,
  wireRpc,
} from "./live-entry";
import { DialogGateTracker } from "./dialog-gate-tracker";
import type { FleetWakeLedgerAccess } from "./fleet-wake";
import { HibernationTracker } from "./hibernation-tracker";
import { CapabilityControlTracker } from "./capability-control-tracker";
import { HostBridge, type HostBridgeDeps, type HostCallControl } from "./host-bridge";
import { AgentProposalRegistry } from "./agents/agent-proposal-registry";
import type { AgentProposalDraft } from "@omp-ui/core/agents/agent-tool-args";
import { IssueBridge } from "./issue-bridge";
import type { ArtifactService } from "./artifact-service";
import type { FirefoxCompanionHost } from "./firefox/host";
import type { HostToolCall, HostToolContent } from "@omp-ui/core/host-bridge";
import type { SoloSketchAccessLevel, SoloSketchAccessState } from "@omp-ui/core/solo-sketch";
import type { SoloCanvasGrantCheck } from "./solo-canvas-tools";
import { HostToolController } from "./host-tool-controller";
import type { SwarmManager } from "./swarm-manager";
import type { RemoteSwarmWorkerRelay } from "./swarm-worker-relay";
import { parseArtifactPromptReferences, splitArtifactRefreshContext } from "@omp-ui/core/artifact-references";
import { isPlanStatusFrame, PlanGateTracker, type PlanGate } from "./plan-gate-tracker";
import { ProjectRequestGate } from "./project-request-gate";
import { CardRequestGate } from "./card-request-gate";
import type { SecretRequestService } from "./secret-requests";
import { SessionSecretStore } from "./session-secret-store";
import { PlanPreflightController } from "./plan-preflight";
import { readConfinedPlanFile } from "./plan-file";
import { ForeignOmpTracker } from "./foreign-omp-tracker";
import { PullRequestCreationTracker } from "./pull-request-creation-tracker";
import { GoalStatusTracker } from "./goal-status-tracker";
import { LoopStatusTracker } from "./loop-status-tracker";
import { VibeStatusTracker } from "./vibe-status-tracker";
import { AutoresearchStatusTracker } from "./autoresearch-status-tracker";
import { SessionSpendTracker } from "./session-spend-tracker";
import { HeldPromptScheduler } from "./held-prompt-scheduler";
import { ScheduledPromptRunner } from "./scheduled-prompt-runner";
import {
  computeMcpDisabledKeyForSpawn,
  mcpSpawnPreferencesFor,
  prepareResumeRecord,
  writeCouncilForSpawn,
  writeRpcExtensions,
  writeRpcOverlays,
  writeSessionModelOverlay,
  writeSessionOverlays,
  type SubagentSpawnConfig,
} from "./spawn-config";
import { StallWatchdog } from "./stall-watchdog";
import { TurnTracker } from "./turns";
import { ViewTracker } from "./view-tracker";
import { WatcherHub } from "./watcher-hub";
import { launchFleetShell, type FleetShellHandle } from "./fleet-shell";
import { ShellHost } from "./shell-host";
import { gateSelector, NO_GATE, type SpawnGate } from "./spawn-gate";
import { WorktreeOps } from "./worktree-ops";
import {
  WarmRpcPool,
  hashLineageTree,
  killWarmClient,
  sanitizeWarmTemplate,
  warmPlanKey,
  type WarmSlot,
} from "./warm-pool";
import type { PlanReviewManager } from "./plan-review-manager";

const GRACEFUL_EXIT_MS = 3_000;
const SIGKILL_EXIT_MS = 2_000;

/** omp's model-selector failures that kill a spawn before ready, as the exit
 *  tail reports them; the group is the dead selector. Issue #774: a resume
 *  whose transcript model is gone (`Could not restore model x/y`). Issue #970:
 *  a `--model` selector omp ≥ 18.14 cannot resolve exactly (`Model "x/y" not
 *  found. Did you mean …?`) — the gate or a recovery pick. */
const MODEL_RESTORE_RE = /Could not restore model (\S+)|Model "([^"]+)" not found/;

/** How long a tool toggle waits for its correlated completion before `unconfirmed`. */
const TOOL_MUTATION_TTL_MS = 30_000;

const NOOP_DETACH_PTY_DATA = (): void => {};

function unreachableLiveEntry(entry: never): never {
  throw new Error(`unreachable live entry kind: ${String(entry)}`);
}

function isStreamingTextDeltaFrame(frame: RpcFrame): boolean {
  if (frame.type !== "message_update") return false;
  const ame = frame.assistantMessageEvent;
  return (
    isObject(ame) &&
    (ame.type === "text_delta" || ame.type === "thinking_delta")
  );
}

/**
 * The structural session-scheduling seam SessionManager answers `omp-ui_session_*`
 * tools through (issues #899, #1629; ADR-0061, ADR-0107); `SessionScheduler` satisfies it.
 */
export interface SessionSchedulerLike {
  dispatch(
    req: FleetDispatchRequest,
    who: { kind: "user" } | { kind: "agent"; sourceTabId: string },
    opts?: { deadlineMs?: number },
  ): Promise<FleetDispatchResult>;
  statusText(sel: { batchId: string } | { dispatchId: string }, waitMs: number): Promise<string>;
  /** omp-ui_session_send (#959): a message into a session this tab dispatched. */
  send(tabId: string, args: FleetToolSendArgs): Promise<FleetSendOutcome>;
  /** omp-ui_session_finish (#978): clean up an already-landed worktree session this tab dispatched. */
  finish(tabId: string, args: FleetToolFinishArgs): Promise<FleetFinishOutcome>;
  /** omp-ui_session_stop (#1400): abort the running turn of a child this tab dispatched. */
  stop(tabId: string, dispatchId: string): Promise<FleetStopOutcome>;
  /** omp-ui_session_settle (#1400): reap a child this tab dispatched. */
  settle(tabId: string, dispatchId: string): Promise<FleetSettleOutcome>;
  /** omp-ui_session_pull (Phase 6): pull a remote session's worktree branch into the local checkout. */
  pullBranchByDispatchId?(
    dispatchId: string,
    localBranchName?: string | null,
    opts?: FleetPullBranchOptions,
  ): Promise<FleetPullBranchResult>;
}

/**
 * The structural fleet-host seam SessionManager answers `omp-ui_fleet_*` and
 * project/machine listing through (issues #901, #905, #1629; ADR-0062, ADR-0107);
 * `FleetHostManager` satisfies it.
 */
export interface FleetHostManagerLike {
  machines(): Promise<FleetMachine[]>;
  localMachine(): Promise<FleetMachine>;
  exec(tabId: string, args: FleetToolExecArgs): Promise<FleetExecOutcome>;
  execDetach(tabId: string, args: FleetToolExecArgs): Promise<FleetDetachedExecStartOutcome>;
  execPoll(tabId: string, args: FleetToolExecPollArgs): Promise<FleetExecPollOutcome>;
  remoteProjectManage(
    tabId: string,
    args: FleetToolProjectArgs,
    projectToolsAvailable?: boolean,
  ): Promise<FleetProjectManageOutcome>;
  /** Fleet maintenance on a member (fleet remote version update); refusals ride the answer. */
  update(tabId: string, args: FleetToolUpdateArgs): Promise<FleetAgentUpdateAnswer>;
}

/** Card-gated local register/clone answerer behind `omp-ui_project_add` (#1228, #1629; ADR-0099). */
export type LocalProjectAddFn = (
  tabId: string,
  args: ProjectAddToolArgs,
  control: HostCallControl,
) => Promise<FleetProjectManageOutcome>;

/** The agent dispatch deadline: the answer must land inside HOST_ANSWER_WATCHDOG_MS (60 s). */
const AGENT_FLEET_DEADLINE_MS = 45_000;
/** Commands that start or extend a turn: refused while the model is held (#932). */
// Turn-starting commands refused while the session is pinned to an
// unreachable model (#932). `resume` and `abort_and_deliver_queue` join them
// for #1272: like `abort_and_prompt` they start (or continue) a turn, which
// would run on whatever fallback omp booted with.
const MODEL_HOLD_COMMANDS: ReadonlySet<string> = new Set(["prompt", "steer", "follow_up", "abort_and_prompt", "resume", "abort_and_deliver_queue"]);
/** omp's ack window for a fleet command sent into a live child (#959, #1164). */
const FLEET_COMMAND_ACK_MS = 15_000;
const FLEET_STOP_COMMAND_PREFIX = "omp-ui-fleet-stop-";

/**
 * One owner rule for every fleet session verb (send, finish, stop, settle):
 * the caller is the record's own dispatcher — an agent tab or an MCP client
 * (ADR-0080) — kind included, so an MCP client id never stands in for a tab.
 */
function fleetRequesterOwns(
  by: FleetRequester,
  requester: FleetRequester,
): by is FleetRequester & { kind: "agent" | "mcp" } {
  return (
    (by.kind === "agent" || by.kind === "mcp") &&
    by.kind === requester.kind &&
    by.instanceId === requester.instanceId &&
    by.sourceTabId !== null &&
    by.sourceTabId === requester.sourceTabId
  );
}

function fleetOwnerRefusal(by: FleetRequester, verb: "send to" | "finish" | "stop" | "settle"): string {
  return by.kind === "mcp"
    ? `only the MCP client that started this session can ${verb} it`
    : `only the session that dispatched this work can ${verb} it`;
}

/** What the Routines lifecycle observer reads from the session manager (ADR-0100 §7.2). */
export interface RoutineLifecycleAccess {
  isRoutineTab(tabId: string): boolean;
  inRun(tabId: string): boolean;
  awaitingHumanAnswer(tabId: string): boolean;
  isViewed(tabId: string): boolean;
  openDialogIds(tabId: string): string[];
  settleSession(tabId: string): Promise<boolean>;
  rpcSend(tabId: string, cmd: RpcFrame): void;
  /** The run's actual working directory (#1283); same expression as terminal cwd. */
  routineRunDirectory(tabId: string): string | null;
}

/** Frame observer plus resume/view hooks wired from SessionManager to RoutineLifecycleManager (#1305). */
export interface RoutineLifecycleObserver extends FrameObserver {
  trackResume?(tabId: string): void;
  noteViewedChanged?(prevTabId: string | null, nextTabId: string | null): void;
}

export interface SessionManagerDependencies {
  registry: Registry;
  registryFile: string;
  providerKeys: ProviderKeys;
  /** Optional so Lite and focused session tests retain their existing capability set. */
  artifacts?: ArtifactService;
  /** Local-only Firefox Companion host (issue #1862); absent on Host Lite / non-desktop. */
  firefox?: FirefoxCompanionHost;
  soloCanvas?: {
    hasSessionAudience(tabId: string): boolean;
    onAccessChanged(tabId: string, state: SoloSketchAccessState): void;
    onRevoked(tabId: string): void;
    onTabDeleted(tabId: string): void;
    run(
      tabId: string,
      call: HostToolCall,
      signal: AbortSignal,
    ): Promise<{ content: HostToolContent[]; details: Record<string, unknown>; isError?: boolean }>;
  };
  /**
   * A catalogued provider sign-in with at least one account counts as a
   * model provider for the fresh-spawn gate (issue #368); the desktop backend
   * wires it to ProviderOAuth.hasModelAccount.
   */
  hasOAuthProvider?: () => boolean;
  /**
   * A provider configured in omp's models.yml counts as a model provider
   * for the fresh-spawn gate (issue #814); the desktop backend wires it to
   * core's readModelsFileModelProviders.
   */
  hasConfiguredModelsFileProvider?: () => boolean;
  /**
   * The spawn-time reachability probe for a fresh session's pinned model
   * (#932); the desktop backend wires it to core's resolveModelHold. Absent =
   * never hold.
   */
  resolveModelHold?: (model: string) => Promise<UnreachableModelHold | null>;
  /**
   * omp's own `--model` error for a selector, with its suggestions (#970);
   * the desktop backend wires it to core's readModelSelectorError. Absent or
   * null = the not-found hold keeps omp's boot warning alone.
   */
  readModelSelectorError?: (selector: string, cwd: string) => Promise<string | null>;
  /** The owner's `omp models` chat catalog for fleet model choice (#956); absent = unreadable. */
  readModelCatalog?: (extraEnv?: NodeJS.ProcessEnv) => Promise<ModelCatalogSnapshot>;
  getOmpPath: () => string | null;
  /**
   * The provider ids whose sign-in must run in a terminal (issue #1197); the
   * console ShellHost admits an `omp login` spawn only for one of these. Absent
   * (a host without a provider catalog) means no login spawn is ever allowed.
   */
  listTerminalLoginProviderIds?: () => readonly string[];
  getSessionsRoot: () => string;
  getArchiveRoot: () => string;
  getWorktreesRoot: () => string;
  /** Where chat scratch dirs live (ADR-0059). */
  getChatsRoot: () => string;
  /** Where disposable ephemeral fleet workspaces live (`<dataDir>/fleet-workspaces`). */
  getFleetWorkspacesRoot?: () => string;
  /** Base temporary directory for per-session isolated temp dirs (defaults to `os.tmpdir()`). */
  getTempBaseDir?: () => string;
  /** Host identifier stamped into per-session temp `.owner` markers (defaults to registry `instanceId`). */
  getHostId?: () => string;
  /** Target OS platform (defaults to `process.platform`); injectable for tests. */
  platform?: NodeJS.Platform;
  send: (channel: string, ...args: unknown[]) => void;
  broadcast: () => Promise<void>;
  attention?: Attention;
  /** Lifecycle breadcrumbs (issue #413); absent = no recording. */
  breadcrumb?: BreadcrumbSink;
  /** Notifies the host that a session's snooze/reminder cleared via resume/prompt/view (#1323). */
  onSnoozeCleared?: (tabId: string) => void;
  /**
   * The main-owned plan verifier service (issue #312 follow-up). Absent (or
   * in unit tests) answers every verification `unavailable` — a proposal is
   * never presented on an inconclusive gate, and never blocked by a missing
   * Electron runtime either: the seam keeps the gate semantics identical.
   */
  planVerify?: (html: string, themeId: string, signal: AbortSignal) => Promise<PlanRenderResult>;
  /** The theme the user currently sees (issue #999); absent = the fixed pick. */
  effectiveThemeId?: () => string;
  /**
   * Dev/test model pins this instance forces on every spawn it makes
   * (docs/development.md). Absent or blank means an ungated launch.
   */
  spawnGate?: SpawnGate;
  /** Browser pane seams (#519): the page factory, the bridge listener, the target page scale, and the clock stamper; tests fake them. */
  browserPane?: Pick<
    BrowserPaneHostDeps,
    "createPane" | "createListener" | "targetScaleFactor" | "clearPartition" | "stampImage" | "onDesktopMedia" | "inlineHint"
  >;
  /** Device pane seams (#1006): the JPEG encoder, the agent-device bin resolver, and its state dir; tests fake them. */
  devicePane: Pick<DevicePaneHostDeps, "encodeJpeg" | "agentDeviceBin" | "stateDir">;
  /** Posts one immediate OS notification for the host notify tool (#688); absent = notifications report as disabled. */
  hostNotify?: (tabId: string, title: string | null, message: string) => string;
  /** Answers the theme host tools (#1168, #1175); absent = the tools are never registered. */
  themes?: {
    save(tabId: string, args: ThemeToolArgs): Promise<SaveStoredThemeResult>;
    /** Paints a just-saved stored theme; null when it vanished from the registry (#1169). */
    apply(source: ThemeSource): Promise<ThemeApplyResult | null>;
    list(): Promise<ThemeList>;
    set(args: ThemeSetArgs): Promise<ThemeSetOutcome>;
  };
  /** Registry probe seams for the collab watcher (#686); tests fake them. */
  collabCli?: CollabCliDeps;
  /** The app version stamped into vault notes; backend passes app.getVersion(). */
  appVersion?: string;
  /** Writes vault diagnostics to the main-process log. Tests may omit the sink. */
  mainLog?: (line: string) => void;
  /** Vault project identity resolver (#787, #794); tests fake the remote lookup. Default: core resolveVaultProject. */
  vaultProject?: (displayName: string, projectCwd: string) => Promise<VaultProjectIdentity>;
  /**
   * Pre-boot a spare `omp --mode=rpc-ui` child and adopt it on the next
   * eligible fresh spawn, skipping the boot latency (perf issue #908).
   * Default on; pass false to park the pool. Unit tests never set it and
   * run under vitest, where the pool stays inert so their mocked RpcClient
   * remains the only client construction site in the process.
   */
  warmRpc?: boolean;
  /** Force-enables the warm pool in tests; production never sets it. */
  forceWarmPool?: boolean;
  /**
   * The session scheduler behind `omp-ui_session_*` tools (issues #899, #1629);
   * read lazily because the backend builds it after this manager. Absent =
   * session dispatch tools answer as unavailable.
   */
  sessionScheduler?: () => SessionSchedulerLike;
  /**
   * The fleet host manager behind `omp-ui_fleet_*` and project/machine listing
   * (issues #901, #1629); read lazily like `sessionScheduler`.
   */
  fleetHosts?: () => FleetHostManagerLike;
  /** Card-gated local register/clone behind `omp-ui_project_add` (#1228, #1629); lazy like `fleetHosts`. */
  localProjectAdd?: () => LocalProjectAddFn;
  /** True when at least one non-self remote instance is configured; defaults to `() => false` (Host Lite). */
  hasRemoteInstances?: () => boolean;
  /** Card-gated grant raise answerer (#1393); lazy like `fleet` — the backend constructs it after this manager. */
  /** Card-gated ephemeral session secrets (ADR-0105); lazy like `grantRaiseRequests`. */
  secretRequests?: () => SecretRequestService | undefined;
  /** The fleet-wake ledger (ADR-0069); lazy like `fleet`. */
  fleetWake?: () => FleetWakeLedgerAccess;
  /**
   * Builds the Routines per-run timer owner (ADR-0100 §7.2), registered right
   * after the dialog gates so it reads the same open-card state. Absent on
   * focused tests without Routines.
   */
  routineLifecycle?: (access: RoutineLifecycleAccess) => RoutineLifecycleObserver;
  /** The routine authoring tool's answerer (ADR-0100 amendment); absent = the tool answers as unavailable. */
  routines?: HostBridgeDeps["routines"];
  /** Experimental /swarm orchestration manager (ADR-0103, #1492); lazy like `fleet`. */
  swarm?: () => SwarmManager | undefined;
  /** Relay forwarding remote /swarm worker board tools back to the coordinator host (Phase 8). */
  swarmWorkerRelay?: RemoteSwarmWorkerRelay;
  /** Experimental linked plan-to-build review loop manager (issue #1690); lazy like `swarm`. */
  planReviews?: () => PlanReviewManager | undefined;
  /** Persistent Agents observer (lazy, active only when Persistent Agents is enabled). */
  agents?: () => {
    onSessionFrame(tabId: string, frame: RpcFrame): void;
    onSessionExit(tabId: string, reason?: string): void;
    endSessionParticipation(sessionId: string, reason: string): void;
    purgeSessionParticipation(sessionId: string): void;
    onAdmittedClientPrompt?(sessionId: string, tabId: string, message: string, cmdId: string | null): void;
  } | undefined;
  /** The agent-authoring tools' answerers (`omp-ui_agents_*`); lazy like `agents` — the backend builds AgentService after this manager. Absent = the tools answer as unavailable. */
  agentAuthoring?: HostBridgeDeps["agents"];
  /** Forces the plan proposal format regardless of registry setting (Host Lite pins "md"). */
  planFormatOverride?: PlanFormat;
  /** Controls whether vault host tools may register (default true; Host Lite passes false). */
  vaultsEnabled?: boolean;
  /** Notifies MainBackend when a watched lineage dir vanishes so it can drop its disk memo (#1286). */
  onLineageVanished?: (tabId: string) => void;
  /** Notifies the owning host when a live session finishes a terminal run (agent_end). */
  onTurnEnded?: (tabId: string) => void;
  /** Notifies the owning host when a live session creates a pull request via `gh pr create`. */
  onPullRequestCreated?: (tabId: string) => void;
}

/** `tool`: a session-local tool enable/disable holding the tab while it waits. */
type OpKind = "spawn" | "delete" | "hibernate" | "relaunch" | "settle" | "tool" | "fork";

/** True when `<timestamp>_<sessionId>.jsonl` exists as a regular file in `absLineageDir`. */
function hasMaterializedSessionFile(absLineageDir: string, sessionId: string): boolean {
  const needle = `_${sessionId}.jsonl`;
  try {
    for (const entry of fs.readdirSync(absLineageDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(needle)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export class SessionManager {
  private readonly live = new Map<string, LiveEntry>();
  private readonly turns = new TurnTracker((tabId, running) => {
    // A turn boundary is a real sidebar transition, not frame noise: rebuild
    // through the hub's existing throttle so a fan-out burst collapses to
    // one (issue #434). The field initializer only reads this.watcherHub at
    // call time, and the constructor builds it before any frame arrives.
    this.watcherHub.broadcastPatch(false);
    if (!running) this.deps.onTurnEnded?.(tabId);
  });
  private readonly shellHost: ShellHost;
  readonly browserPanes: BrowserPaneHost;
  readonly devicePanes: DevicePaneHost;
  private readonly watcherHub: WatcherHub;
  private readonly ops = new Map<string, { kind: OpKind; chain: Promise<void> }>();
  private readonly worktreeOps: WorktreeOps;
  private readonly viewTracker: ViewTracker;
  private readonly planGates: PlanGateTracker;
  private readonly planPreflight: PlanPreflightController;
  /** Resolved vault project identities (#787, #794) keyed by project cwd; recomputed on every rpc launch, bounded by the registry's project list. */
  private readonly vaultProjects = new Map<string, VaultProjectIdentity>();
  /** The main-process answerer for host tool/URI frames (issue #688, ADR-0043). */
  private readonly hostBridge: HostBridge;
  /** RAM bridge between `omp-ui_agents_propose_create` and the New agent dialog; dies with the app. */
  private readonly agentProposals = new AgentProposalRegistry();
  private readonly hostToolController = new HostToolController({
    enabled: () => this.deps.registry.getSetting("artifactLibraryEnabled"),
    current: (tabId) => {
      const entry = this.live.get(tabId);
      return entry?.kind === "rpc-ui" ? entry : null;
    },
    error: (tabId, message) => this.deps.send(CH.onRpcFrame, tabId, { type: "omp_ui_error", message }),
  });
  /** Per-member spawn overrides staged by spawnSwarmWorker and consumed during spawnInner. */
  readonly #pendingSwarmSpawnOpts = new Map<
    string,
    {
      initialCommands?: RpcFrame[];
      buildInitialCommands?: (worktree: SessionWorktree | null) => RpcFrame[];
      onSpawnRegistered?: (tabId: string, record: OwnedSessionRecord) => void;
      model: string | null;
      thinkingLevel: string | null;
      approvalMode: ApprovalMode | null;
    }
  >();
  /** One in-flight execute re-check per tab (§6: atomic settle reservation). */
  private readonly planAnswerReservations = new Set<string>();
  /** Synchronous in-memory checkout reservations keyed by canonical projectCwd -> tabId. */
  readonly #checkoutClaims = new Map<string, string>();
  /**
   * Checkout-scoped reclaim mutexes keyed by resolved checkout path (change 6):
   * the per-tab op queues do not serialize a reclaim on one tab against a
   * Resume on a *different* tab sharing the same checkout. Every reclaim for
   * a checkout and every spawn that acquires a record referencing it takes
   * the same mutex, so references and liveness are re-read inside one hold.
   */
  readonly #checkoutMutexes = new Map<string, Promise<unknown>>();
  /** Runs `work` holding the checkout-scoped mutex for `checkoutPath`. */
  private withCheckoutMutex<T>(checkoutPath: string, work: () => Promise<T>): Promise<T> {
    const key = path.resolve(checkoutPath);
    const prev = this.#checkoutMutexes.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(work);
    const settled = run.catch(() => undefined);
    this.#checkoutMutexes.set(key, settled);
    void settled.then(() => {
      if (this.#checkoutMutexes.get(key) === settled) this.#checkoutMutexes.delete(key);
    });
    return run;
  }
  /** In-flight worktree postCreateCommand handles keyed by tabId (cancelled on delete/release/killAll). */
  readonly #setupHandles = new Map<string, { handle: FleetShellHandle; timer: ReturnType<typeof setTimeout> }>();
  private readonly frameObservers: FrameObserver[] = [];
  private readonly evalMedia = new EvalMediaTracker();
  private readonly hibernation: HibernationTracker;
  private readonly stallWatchdog: StallWatchdog;
  private readonly foreignOmp: ForeignOmpTracker;
  private readonly pullRequestCreation: PullRequestCreationTracker;
  private readonly toolControl: CapabilityControlTracker;
  private readonly goals: GoalStatusTracker;
  private readonly loops: LoopStatusTracker;
  private readonly autoresearch: AutoresearchStatusTracker;
  private readonly vibes: VibeStatusTracker;
  private readonly sessionSpends: SessionSpendTracker;
  /** Send at reset (issue #986): the held prompt per native session. */
  readonly heldPrompts: HeldPromptScheduler;
  /** Scheduled prompts (issue #987): the schedule per native session. */
  readonly scheduledPrompts: ScheduledPromptRunner;
  /** The open blocking dialogs per tab — the summary's `pendingDialogs` (#555). */
  private readonly dialogGates = new DialogGateTracker();
  /** Routines per-run timers (ADR-0100); null on hosts without Routines. */
  private readonly routineLifecycle: RoutineLifecycleObserver | null;
  /** Agent project requests waiting on the user's card (#1228, ADR-0099); in memory only. */
  readonly projectRequests: ProjectRequestGate;
  /** Agent session-secret requests waiting on the user's card (ADR-0105); in memory only. */
  readonly secretRequests: CardRequestGate<SecretRequestPrompt, SecretRequestDecision>;
  /** RAM-only per-tab held session secrets (ADR-0105); wiped on settle, delete, revoke, and exit. */
  readonly secretStore = new SessionSecretStore();
  /** RAM-only per-tab forwarded provider API keys; never persisted, never logged, cleared on settle/delete/rollback/exit. */
  readonly #ephemeralProviderEnv = new Map<string, Record<string, string>>();
  /** The omp collab local-registry watcher for terminal tabs (issue #686). */
  private readonly collab: CollabTracker;
  private readonly gate: SpawnGate;
  /** The parked warm rpc-ui child pool (perf issue #908); inert under vitest or with deps.warmRpc false. */
  private readonly warmPool: WarmRpcPool;
  readonly #resumeInFlight = new Map<string, Promise<SpawnAnswer>>();
  /** In-flight fleet spawns keyed by dispatchId (ADR-0061): a retried dispatch joins the first instead of starting a second process. */
  readonly #fleetInFlight = new Map<string, Promise<SpawnAnswer>>();
  /** Last resume attempt per tab for a staged fleet wake: at most one per 60 s. */
  readonly #wakeResumeAt = new Map<string, number>();
  /** Pending acks for live fleet_send prompts, keyed by command id. */
  readonly #fleetSendAcks = new Map<string, (ok: boolean) => void>();
  /** Pending acks for fleet stop aborts (#1164), keyed by command id. */
  readonly #fleetStopAcks = new Map<string, (ok: boolean) => void>();
  /** Pending settlement waiters for internal owner-only persistent agent advice shares. */
  readonly #agentAdviceWaiters = new Map<
    string,
    { tabId: string; card: AgentAdviceCard; resolve: (outcome: "delivered" | "unknown" | "failed") => void }
  >();
  /** Latest verified OMP branch leaf ID observed per live tab (from get_state / branch / navigate responses). */
  readonly #observedLeafByTab = new Map<string, string>();
  /** Pending RPC command acks (e.g. swarm live set_model / set_thinking_level / get_state), keyed by command id. */
  readonly #rpcCommandAcks = new Map<
    string,
    { tabId: string; resolve: (res: { ok: true; frame: RpcFrame } | { ok: false; error: string }) => void }
  >();
  /** One `omp models` read shared by concurrent fleet spawns (#956); never cached past settle, so a new sign-in counts at the next dispatch. */
  #catalogRead: Promise<ModelCatalogSnapshot> | null = null;
  /** Turn commands that arrived mid-hibernate reap and wait for the replacement spawn's ready rail (#1323). */
  readonly #pendingResumeCommands = new Map<string, RpcFrame[]>();
  private obsidianListPending: Promise<ObsidianListEntry[]> | null = null;
  private obsidianListCached: ObsidianListEntry[] | null = null;
  private obsidianListExpiresAt = 0;

  constructor(private readonly deps: SessionManagerDependencies) {
    this.gate = deps.spawnGate ?? NO_GATE;
    this.warmPool = new WarmRpcPool({
      registry: deps.registry,
      getSessionsRoot: deps.getSessionsRoot,
      gate: () => this.gate,
      subagentSpawnConfig: () => this.subagentSpawnConfig(),
      hostId: () => this.hostId(),
      baseTmpDir: () => this.tempBaseDir(),
      platform: () => this.platform(),
      // The warm child's spawn env carries provider credentials through this
      // overlay, captured at build (finding 9, ADR-0010).
      providerEnv: () => providerKeyEnv((envName) => deps.providerKeys.rolloutValue(envName)),
      enabled: () =>
        deps.warmRpc !== false &&
        (deps.forceWarmPool === true || (!process.env.VITEST && process.env.NODE_ENV !== "test")),
    });
    this.worktreeOps = new WorktreeOps({
      registry: deps.registry,
      getWorktreesRoot: deps.getWorktreesRoot,
    });
    this.shellHost = new ShellHost({
      getOmpPath: deps.getOmpPath,
      send: deps.send,
      getOmpModelArg: () => gateSelector(this.gate),
      listTerminalLoginProviderIds: deps.listTerminalLoginProviderIds,
      providerEnv: () => providerKeyEnv((envName) => deps.providerKeys.rolloutValue(envName)),
    });
    this.browserPanes = new BrowserPaneHost({
      send: deps.send,
      ...deps.browserPane,
      clockEnabled: (tabId) => this.browserClockEnabled(tabId),
      // Names omp-ui_render_html in the CDP navigate rejection only while that
      // tab's render_html tool is registered (#1740); otherwise tool-neutral.
      inlineHint: (tabId) => {
        const entry = this.live.get(tabId);
        if (entry?.kind !== "rpc-ui") return null;
        return entry.hostToolOptions?.renderHtml === false
          ? "render authored HTML inline in your reply."
          : "use omp-ui_render_html to render it as an inline artifact.";
      },
    });
    this.devicePanes = new DevicePaneHost({ send: deps.send, ...deps.devicePane });
    this.watcherHub = new WatcherHub({
      registry: deps.registry,
      getSessionsRoot: () => deps.getSessionsRoot(),
      broadcast: () => deps.broadcast(),
      onLineageVanished: (tabId) => deps.onLineageVanished?.(tabId),
      onSessionObserved: this.noteSessionIdentityObserved.bind(this),
    });
    this.viewTracker = new ViewTracker();
    this.hibernation = new HibernationTracker({
      registry: deps.registry,
      send: deps.send,
      broadcast: () => deps.broadcast(),
      attention: deps.attention,
      turns: this.turns,
      getLive: (tabId) => this.live.get(tabId),
      awaitingHumanAnswer: (tabId) => this.awaitingHumanAnswer(tabId),
      isViewed: (tabId) => this.viewTracker.isViewed(tabId),
      hibernate: (tabId, entry, intent) => this.hibernate(tabId, entry, intent).then((reaped) => {
        // Idle hibernation is the one caller that stamps a session settled
        // without reclaiming (change: reclaim is a condition, not an event).
        // Only this closure — never `hibernate` itself, which `settleSession`
        // and `hibernatePlanSource` reach with their own reclaim handling.
        // Fire-and-forget through the public wrapper: its enqueueOp("settle")
        // serialization is the ordering a concurrent Resume relies on.
        if (reaped && intent === "settle") {
          void this.reclaimMergedWorktree(tabId).catch((err: unknown) =>
            console.warn(`[sessions] ${tabId}: post-idle-hibernate reclaim failed:`, err),
          );
        }
        return reaped;
      }),
      runSerialized: (tabId, work) => this.enqueueOp(tabId, "hibernate", work),
      preventsHibernation: (tabId) =>
        this.goals.preventsHibernation(tabId) ||
        this.loops.preventsHibernation(tabId) ||
        this.vibes.preventsHibernation(tabId) ||
        this.deps.swarm?.()?.preventsSettleHibernation(tabId) === true ||
        this.deps.planReviews?.()?.preventsSettleHibernation(tabId) === true,
      suppressTurnEnded: (tabId) =>
        this.deps.swarm?.()?.suppressesTurnEnded(tabId) === true ||
        this.deps.planReviews?.()?.suppressesTurnEnded(tabId) === true,
    });
    this.planGates = new PlanGateTracker({
      registry: deps.registry,
      broadcast: () => this.deps.broadcast(),
      attention: deps.attention,
      suspendForVerdict: (tabId) => this.hibernation.suspendForVerdict(tabId),
      onAgentModeChanged: (tabId, next) => {
        if (next === "plan") this.releaseCheckoutClaim(tabId);
      },
    });
    this.projectRequests = new ProjectRequestGate({
      broadcast: () => this.deps.broadcast(),
      attention: deps.attention,
      onSettled: (tabId) => {
        if (!this.awaitingHumanAnswer(tabId)) this.stallWatchdog.humanAnswered(tabId);
      },
    });
    this.secretRequests = new CardRequestGate<SecretRequestPrompt, SecretRequestDecision>(
      {
        broadcast: () => this.deps.broadcast(),
        onSettled: (tabId) => {
          if (!this.awaitingHumanAnswer(tabId)) this.stallWatchdog.humanAnswered(tabId);
        },
        onRaised: (tabId) => deps.attention?.secretRequested(tabId),
        onSettleAttention: (tabId) => deps.attention?.secretRequestSettled(tabId),
        perRun: SECRET_REQUESTS_PER_RUN,
      },
      "secret request",
    );
    this.planPreflight = new PlanPreflightController({
      registry: deps.registry,
      getSessionsRoot: deps.getSessionsRoot,
      readPlanFile: (root, absPath) => readConfinedPlanFile(root, absPath),
      verify:
        deps.planVerify ??
        (async () => ({
          status: "unavailable" as const,
          diagnostics: [
            {
              code: "VERIFIER_UNAVAILABLE" as const,
              stage: "service" as const,
              repair: "application" as const,
              severity: "error" as const,
              message: "no plan verifier is wired into this session manager",
            },
          ],
        })),
      // The effective theme (issue #999): system mode follows the OS scheme,
      // which the backend reads through Electron's nativeTheme.
      getThemeId: () => deps.effectiveThemeId?.() ?? deps.registry.getSetting("themeId") ?? "",
      sendToLive: (entry, frame) => {
        if (entry.kind === "rpc-ui") entry.rpc?.send(frame);
      },
      deliver: (tabId, frame, entry) => this.deliverFrame(tabId, frame, entry),
      onHoldReleased: (tabId) => {
        // §5.7: a hold that ends internally rebases the stall clock — the
        // latch is cleared BEFORE this check, so the transition cannot be lost.
        if (!this.awaitingHumanAnswer(tabId)) this.stallWatchdog.humanAnswered(tabId);
      },
    });
    const sessionScheduler = deps.sessionScheduler;
    const fleetHosts = deps.fleetHosts;
    const localProjectAdd = deps.localProjectAdd;
    const hasRemoteInstances = deps.hasRemoteInstances ?? (() => false);
    const sessionToolsAllowed = (tabId: string): boolean => {
      const entry = this.live.get(tabId);
      return entry?.kind === "rpc-ui" && sessionToolsRegistered(entry.sessionToolAccess);
    };
    const projectToolsAllowed = (tabId: string): boolean => {
      const entry = this.live.get(tabId);
      return entry?.kind === "rpc-ui" && projectToolsRegistered(entry.projectToolAccess);
    };
    const fleetToolsAllowed = (tabId: string): boolean => {
      const entry = this.live.get(tabId);
      return entry?.kind === "rpc-ui" && entry.fleetHostToolsRegistered === true;
    };
    this.hostBridge = new HostBridge({
      artifacts: deps.artifacts,
      renderTools: {
        isUiAllowed: (tabId) => {
          const entry = this.live.get(tabId);
          return entry?.kind === "rpc-ui" && entry.hostToolOptions?.renderUi !== false;
        },
        isHtmlAllowed: (tabId) => {
          const entry = this.live.get(tabId);
          return entry?.kind === "rpc-ui" && entry.hostToolOptions?.renderHtml !== false;
        },
      },
      guide: (tabId, slug) => this.readGuide(tabId, slug),
      readPlanFile: (root, absPath) => readConfinedPlanFile(root, absPath),
      planSnapshot: (tabId, absPath) => this.planSnapshotFor(tabId, absPath),
      planRoot: (tabId) => {
        const record = deps.registry.findSession(tabId);
        return record === undefined ? null : path.resolve(deps.getSessionsRoot(), record.lineageDir);
      },
      notify: (tabId, title, message) =>
        deps.hostNotify?.(tabId, title, message) ?? "notifications are disabled in Settings",
      capabilitySessionId: (tabId) => {
        const entry = this.live.get(tabId);
        return entry?.kind === "rpc-ui" ? entry.capabilities?.sessionId ?? null : null;
      },
      log: (message) => console.warn(`[host-bridge] ${message}`),
      vault: {
        context: (tabId) => {
          const record = deps.registry.findSession(tabId);
          if (record === undefined) return null;
          if (record.chat) {
            return {
              projectName: CHAT_VAULT_PROJECT_NAME,
              project: plainVaultProject(CHAT_VAULT_PROJECT_NAME),
              pinnedVault: null,
              lineage: record.lineageDir.slice(-36),
            };
          }
          const project = deps.registry.projects.find((candidate) => candidate.path === record.projectCwd);
          return {
            projectName: project?.name ?? null,
            project:
              this.vaultProjects.get(record.projectCwd) ??
              plainVaultProject(project?.name ?? path.basename(record.projectCwd)),
            pinnedVault: project?.knowledgeHome?.vault ?? null,
            lineage: record.lineageDir.slice(-36),
          };
        },
        registry: () => deps.registry.getSetting("vaultRegistry"),
        guard: () => ({
          home: os.homedir(),
          userData: path.dirname(deps.registryFile),
          agentDir: getOmpAgentDir(),
          sessionsRoot: deps.getSessionsRoot(),
          archiveRoot: deps.getArchiveRoot(),
        }),
        obsidianList: () => this.obsidianList(),
        appVersion: deps.appVersion ?? "unknown",
        now: () => new Date(),
        mainLog: (line) => deps.mainLog?.(line),
      },
      sessions: {
        records: () => deps.registry.sessions,
        projects: () => deps.registry.projects,
        locate: (lineageDir, sessionId) =>
          resolveSessionLocation(deps.getSessionsRoot(), deps.getArchiveRoot(), lineageDir, sessionId),
        now: () => new Date(),
      },
      theme: deps.themes,
      // The routine authoring tool (ADR-0100 amendment); the backend builds
      // the service after this manager, so its dep is a late-bound closure.
      routines: deps.routines,
      // The agent-authoring tools (omp-ui_agents_*): the backend builds
      // AgentService after this manager, so its dep is a late-bound closure.
      // Propose-create stages into the RAM registry and broadcasts the draft
      // to the renderer; update and list ride the service's fenced paths.
      agents: deps.agentAuthoring === undefined ? undefined : {
        proposeCreate: (tabId, args) => {
          if (deps.registry.getSetting("persistentAgentsEnabled") !== true || !isAgentAuthoringSessionEligible(deps.registry.findSession(tabId))) {
            return Promise.resolve({ ok: false, error: "Persistent Agents is disabled on this host" });
          }
          return deps.agentAuthoring!.proposeCreate(tabId, args);
        },
        update: (tabId, args) => {
          if (deps.registry.getSetting("persistentAgentsEnabled") !== true || !isAgentAuthoringSessionEligible(deps.registry.findSession(tabId))) {
            return Promise.resolve({ ok: false, error: "Persistent Agents is disabled on this host" });
          }
          return deps.agentAuthoring!.update(tabId, args);
        },
        list: (tabId, args) => {
          if (deps.registry.getSetting("persistentAgentsEnabled") !== true || !isAgentAuthoringSessionEligible(deps.registry.findSession(tabId))) {
            return Promise.reject(new Error("Persistent Agents is disabled on this host"));
          }
          return deps.agentAuthoring!.list(tabId, args);
        },
      },
      swarm: (tabId, sessionId, call, control) => {
        const record = deps.registry.findSession(tabId);
        const remoteCoord = record?.swarm?.remoteCoordinator ?? null;
        if (remoteCoord !== null) {
          if (
            call.toolName !== SWARM_POST_TOOL_NAME &&
            call.toolName !== SWARM_READ_TOOL_NAME
          ) {
            return Promise.resolve({
              ok: false,
              error: "Only @coordinator may invoke omp-ui_swarm.",
            });
          }
          if (!deps.swarmWorkerRelay) {
            return Promise.resolve({
              ok: false,
              error: "Swarm coordinator link is unavailable.",
            });
          }
          return deps.swarmWorkerRelay.call({
            coordinatorInstanceId: remoteCoord.instanceId,
            swarmId: remoteCoord.swarmId,
            memberId: remoteCoord.memberId,
            tabId,
            sessionId: sessionId ?? record?.sessionId ?? null,
            tool: call.toolName,
            args: isObject(call.args) ? call.args : {},
          });
        }
        const swarm = deps.swarm?.();
        if (!swarm) return Promise.resolve({ ok: false, error: "swarm tools are unavailable" });
        return swarm.handleHostToolCall(tabId, sessionId, call, control);
      },
      planReview: (tabId, sessionId, call) => {
        const planReviews = deps.planReviews?.();
        if (!planReviews) return Promise.resolve({ ok: false, error: "linked plan review tools are unavailable" });
        return planReviews.handleToolCall(tabId, sessionId, call);
      },
      device: {
        run: (tabId, args) => {
          const record = deps.registry.findSession(tabId);
          const cwd = record === undefined ? os.homedir() : record.worktree?.path ?? record.projectCwd;
          return this.devicePanes.runAgentCommand(tabId, cwd, args);
        },
      },
      ...(deps.soloCanvas === undefined
        ? {}
        : {
            soloCanvas: {
              run: (tabId, call, signal) => deps.soloCanvas!.run(tabId, call, signal),
            },
          }),
      ...(deps.firefox === undefined
        ? {}
        : {
            firefox: {
              run: (tabId, args, signal) => {
                const entry = this.live.get(tabId);
                if (!entry || entry.kind !== "rpc-ui") {
                  return Promise.resolve({
                    content: [
                      {
                        type: "text" as const,
                        text: JSON.stringify({
                          status: "error",
                          error: "not_shared",
                          message: "Session is not a live rpc-ui session.",
                        }),
                      },
                    ],
                    details: { status: "error", error: "not_shared" },
                    isError: true,
                  });
                }
                return deps.firefox!.run(
                  { tabId, runtimeKey: entry.record.lineageDir + ":" + entry.record.launchedAt },
                  args,
                  signal,
                );
              },
            },
          }),
      // The answerer lives for the app's lifetime (ADR-0095): the setting
      // gates only registration, so a registered tool never answers
      // "unavailable" when the switch was turned on after launch.
      issues: new IssueBridge({
        cwd: (tabId) => {
          const record = deps.registry.findSession(tabId);
          return record === undefined ? null : record.worktree?.path ?? record.projectCwd;
        },
        versions: async () => {
          const ompPath = deps.getOmpPath();
          return {
            appVersion: deps.appVersion ?? "unknown",
            ompVersion: ompPath === null ? null : await readInstalledOmpVersion(ompPath),
          };
        },
        log: (message) => deps.mainLog?.(message),
      }),
      ...(sessionScheduler === undefined || fleetHosts === undefined
        ? {}
        : {
            sessionDispatch: {
              isAllowed: sessionToolsAllowed,
              machines: () => fleetHosts().machines(),
              dispatch: (tabId, req) => {
                const preferredModel = req.model === undefined ? this.activeSessionModel(tabId) : null;
                const enriched = preferredModel === null ? req : { ...req, preferredModel };
                return sessionScheduler().dispatch(
                  enriched,
                  { kind: "agent", sourceTabId: tabId },
                  { deadlineMs: AGENT_FLEET_DEADLINE_MS },
                );
              },
              status: (sel, waitMs) => sessionScheduler().statusText(sel, waitMs),
              send: (tabId, args) => sessionScheduler().send(tabId, args),
              finish: (tabId, args) => sessionScheduler().finish(tabId, args),
              stop: (tabId, dispatchId) => sessionScheduler().stop(tabId, dispatchId),
              settle: (tabId, dispatchId) => sessionScheduler().settle(tabId, dispatchId),
              pull: (dispatchId, localBranch, opts) => {
                const scheduler = sessionScheduler();
                if (scheduler.pullBranchByDispatchId === undefined) {
                  return Promise.resolve({ ok: false, reason: "branch pull is not available in this session" });
                }
                return scheduler.pullBranchByDispatchId(dispatchId, localBranch, opts);
              },
            },
          }),
      ...(fleetHosts === undefined && localProjectAdd === undefined
        ? {}
        : {
            projects: {
              isAllowed: projectToolsAllowed,
              list: async () => {
                if (fleetHosts === undefined) return "No projects registered on this computer.";
                const machines = hasRemoteInstances()
                  ? await fleetHosts().machines()
                  : [await fleetHosts().localMachine()];
                return formatProjectList(machines);
              },
              add: (tabId, args, control) => {
                if (localProjectAdd === undefined) {
                  return Promise.resolve({ status: "refused", reason: "local project add is unavailable in this session" });
                }
                return localProjectAdd()(tabId, args, control);
              },
            },
          }),
      ...(fleetHosts === undefined
        ? {}
        : {
            fleet: {
              isAllowed: fleetToolsAllowed,
              machines: () => fleetHosts().machines(),
              exec: (tabId, args) => fleetHosts().exec(tabId, args),
              // #905: detached exec start and poll, bounded the same way.
              execDetach: (tabId, args) => fleetHosts().execDetach(tabId, args),
              execPoll: (tabId, args) => fleetHosts().execPoll(tabId, args),
              projectManage: (tabId, args) =>
                fleetHosts().remoteProjectManage(tabId, args, projectToolsAllowed(tabId)),
              // Fleet remote version update: the manager answers polls for jobs it started; refusals ride the answer.
              update: (tabId, args) => fleetHosts().update(tabId, args),
            },
          }),
      ...(deps.secretRequests === undefined
        ? {}
        : {
            secrets: {
              exec: (tabId, args, control) => {
                const svc = deps.secretRequests?.();
                return svc === undefined
                  ? Promise.resolve({ ok: false as const, error: "session secret tools are unavailable" })
                  : svc.exec(tabId, args, control);
              },
              http: (tabId, args, control) => {
                const svc = deps.secretRequests?.();
                return svc === undefined
                  ? Promise.resolve({ ok: false as const, error: "session secret tools are unavailable" })
                  : svc.http(tabId, args, control);
              },
            },
          }),
    });
    this.stallWatchdog = new StallWatchdog({
      registry: deps.registry,
      send: deps.send,
      broadcast: () => deps.broadcast(),
      turns: this.turns,
      getLive: (tabId) => this.live.get(tabId),
      liveEntries: () => this.live,
      awaitingHumanAnswer: (tabId) => this.awaitingHumanAnswer(tabId),
      onStallAbort: (tabId) => deps.swarm?.()?.onStallAbort(tabId),
    });
    this.foreignOmp = new ForeignOmpTracker({ send: deps.send });
    this.pullRequestCreation = new PullRequestCreationTracker({
      sessions: () => deps.registry.sessions,
      updateSession: (tabId, patch) => deps.registry.updateSession(tabId, patch),
      broadcast: () => void deps.broadcast(),
      onPullRequestCaptured: (tabId) => deps.onPullRequestCreated?.(tabId),
    });
    this.toolControl = new CapabilityControlTracker({
      registry: deps.registry,
      getLive: (tabId) => this.live.get(tabId),
    });
    this.goals = new GoalStatusTracker({ broadcast: () => this.deps.broadcast() });
    this.loops = new LoopStatusTracker({ broadcast: () => this.deps.broadcast() });
    this.vibes = new VibeStatusTracker({ broadcast: () => this.deps.broadcast() });
    this.autoresearch = new AutoresearchStatusTracker({ broadcast: () => this.deps.broadcast() });
    this.sessionSpends = new SessionSpendTracker({
      broadcast: () => this.deps.broadcast(),
      onSpend: (tabId, totalCostUsd) => this.deps.swarm?.()?.onSpendChanged(tabId, totalCostUsd),
    });
    this.heldPrompts = new HeldPromptScheduler({
      sessions: () => deps.registry.sessions,
      updateSession: (tabId, patch) => deps.registry.updateSession(tabId, patch),
      broadcast: () => void deps.broadcast(),
      lineageDir: (record) => path.join(deps.getSessionsRoot(), record.lineageDir),
      canSendNow: (tabId) => {
        const entry = this.live.get(tabId);
        return (
          entry?.kind === "rpc-ui" &&
          entry.rpc !== null &&
          entry.modelHold === null &&
          this.pendingOp(tabId) === undefined &&
          !this.turns.isRunning(tabId) &&
          !this.awaitingHumanAnswer(tabId)
        );
      },
      isLive: (tabId) => this.live.has(tabId),
      busy: (tabId) => this.pendingOp(tabId) !== undefined,
      admitPayload: (tabId, text) => this.admitArtifactPrompt(tabId, text, false),
      send: (tabId, cmd) => this.rpcSend(tabId, cmd),
      resume: (tabId) => this.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 }),
      refreshLimits: (tabId) =>
        this.rpcSend(tabId, { type: "prompt", id: `omp-ui-held-limits-${randomUUID()}`, message: `/${LIMITS_COMMAND}` }),
    });
    this.scheduledPrompts = new ScheduledPromptRunner({
      sessions: () => deps.registry.sessions,
      updateSession: (tabId, patch) => deps.registry.updateSession(tabId, patch),
      broadcast: () => void deps.broadcast(),
      isLive: (tabId) => this.live.has(tabId),
      busy: (tabId) => this.pendingOp(tabId) !== undefined,
      inRun: (tabId) => this.turns.isRunning(tabId) || this.awaitingHumanAnswer(tabId),
      canSendNow: (tabId) => {
        const entry = this.live.get(tabId);
        return entry?.kind === "rpc-ui" && entry.rpc !== null && entry.modelHold === null && this.pendingOp(tabId) === undefined;
      },
      planBridgeLoaded: (tabId) => {
        const entry = this.live.get(tabId);
        return entry?.kind === "rpc-ui" && entry.planBridgeLoaded;
      },
      nativePlan: (tabId) => {
        const entry = this.live.get(tabId);
        return entry?.kind === "rpc-ui" && entry.nativePlan;
      },
      send: (tabId, cmd) => this.rpcSend(tabId, cmd),
      // A scheduled run starts in Build (ADR-0081).
      resume: (tabId) => this.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24, planMode: false }),
    });
    this.routineLifecycle =
      deps.routineLifecycle?.({
        isRoutineTab: (tabId) => deps.registry.isRoutineSession(tabId),
        inRun: (tabId) => this.turns.isRunning(tabId) || this.awaitingHumanAnswer(tabId),
        awaitingHumanAnswer: (tabId) => this.awaitingHumanAnswer(tabId),
        isViewed: (tabId) => this.viewTracker.isViewed(tabId),
        openDialogIds: (tabId) =>
          this.dialogGates.openFrames(tabId).flatMap((f) => (typeof f.id === "string" ? [f.id] : [])),
        settleSession: (tabId) => this.settleSession(tabId),
        rpcSend: (tabId, cmd) => this.rpcSend(tabId, cmd),
        // Same expression the terminal cwd uses (#695, #1673); read exactly once
        // inside trackStart and pinned on RunState (#1283).
        routineRunDirectory: (tabId) => {
          const s = deps.registry.findSession(tabId);
          return s === undefined ? null : s.worktree?.path ?? s.projectCwd;
        },
      }) ?? null;
    // Last: it reads the turn latch and answer gates the observers above settle.
    this.frameObservers = [
      this.hibernation,
      this.planGates,
      this.planPreflight,
      this.stallWatchdog,
      this.foreignOmp,
      this.pullRequestCreation,
      this.toolControl,
      this.goals,
      this.loops,
      this.evalMedia,
      this.vibes,
      this.autoresearch,
      this.sessionSpends,
      this.projectRequests,
      this.secretRequests,
      this.dialogGates,
      ...(this.routineLifecycle === null ? [] : [this.routineLifecycle]),
      this.heldPrompts,
      this.scheduledPrompts,
      {
        onFrame: (tabId, frame) => this.deps.swarm?.()?.onFrame(tabId, frame),
        onExit: (tabId, info) => this.deps.swarm?.()?.onExit(tabId, info),
        dispose: () => {},
      },
      {
        onFrame: (tabId, frame) => {
          if (frame.type === "agent_start") {
            this.deps.planReviews?.()?.onTurnStarted(tabId);
          } else if (frame.type === "agent_end") {
            this.deps.planReviews?.()?.onTurnEnded(tabId, frame);
          }
        },
        onExit: (tabId, info) => this.deps.planReviews?.()?.onExit(tabId, info),
        dispose: () => {},
      },
      {
        onFrame: (tabId, frame) => this.deps.agents?.()?.onSessionFrame(tabId, frame),
        onExit: (tabId) => {
          this.clearAdviceWaitersForTab(tabId);
          this.deps.agents?.()?.onSessionExit(tabId, "exit");
        },
        dispose: () => {
          for (const [wakeId, w] of this.#agentAdviceWaiters) {
            this.#agentAdviceWaiters.delete(wakeId);
            w.resolve("failed");
          }
        },
      },
    ];
    this.collab = new CollabTracker({
      getOmpPath: deps.getOmpPath,
      livePtyEntries: () =>
        [...this.live.entries()].flatMap(([tabId, entry]) =>
          entry.kind === "pty" ? [{ tabId, pid: entry.pty.pid }] : [],
        ),
      writePty: (tabId, data) => this.ptyWrite(tabId, data),
      send: deps.send,
      cli: deps.collabCli,
    });
  }

  private noteSessionIdentityObserved(tabId: string, sessionId: string): void {
    const entry = this.live.get(tabId);
    if (!entry) return;
    const previousSessionId = entry.record.sessionId;
    entry.record.sessionId = sessionId;
    if (entry.kind !== "rpc-ui") return;
    if (previousSessionId && previousSessionId !== sessionId) {
      this.#observedLeafByTab.delete(tabId);
      this.deps.agents?.()?.endSessionParticipation(previousSessionId, "session-switch");
    }
    try {
      this.deps.artifacts?.observeSource({
        lineageDir: path.resolve(this.deps.getSessionsRoot(), entry.record.lineageDir),
        runtimeKey: entry.runtimeKey,
        sessionId,
      });
    } catch (error) {
      this.deps.send(CH.onRpcFrame, tabId, {
        type: "omp_ui_error",
        message: `Artifact provenance could not adopt the observed source: ${String(error)}`,
      });
    }
    this.deps.planReviews?.()?.noteSessionId(tabId, sessionId);
  }

  private adoptObservedSessionId(tabId: string, sessionId: string): void {
    const record = this.deps.registry.findSession(tabId);
    if (!record || record.sessionId === sessionId) return;
    // omp allocates an in-memory sessionId at boot before writing a .jsonl
    // transcript lazily on the first turn. Persisting an unmaterialized id
    // breaks relaunch/resume (`prepareResumeRecord` treats sessionId !== null
    // with missing files as deleted; #1915). Adopt only once materialized.
    const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
    if (!hasMaterializedSessionFile(absLineageDir, sessionId)) return;
    this.deps.registry.updateSessionEphemeral(tabId, { sessionId });
    this.noteSessionIdentityObserved(tabId, sessionId);
  }

  private tempBaseDir(): string {
    return this.deps.getTempBaseDir?.() ?? os.tmpdir();
  }

  private hostId(): string {
    return this.deps.getHostId?.() ?? this.deps.registry.getSetting("instanceId");
  }

  private platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform;
  }

  private buildSessionChildEnv(record: OwnedSessionRecord): NodeJS.ProcessEnv {
    const platform = this.platform();
    const tempEnv = supportsSessionTempIsolation(platform)
      ? sessionTempChildEnv(
          ensureSessionTempDir(record.lineageDir, this.hostId(), this.tempBaseDir()),
          platform,
        )
      : {};
    return {
      ...tempEnv,
      ...privateChildEnv(record.private),
    };
  }

  /**
   * True when `lineageDir`'s isolated temp dir must be retained during a `/tmp`
   * sweep: any unsettled registry session (including idle-hibernated/snoozed),
   * any currently live process, or any parked/building warm-pool slot.
   */
  isTempLineageRetained(lineageDir: string): boolean {
    if (this.deps.registry.sessions.some((s) => s.lineageDir === lineageDir && s.settledAtMs === null)) {
      return true;
    }
    for (const entry of this.live.values()) {
      if (entry.record.lineageDir === lineageDir) return true;
    }
    return this.warmPool.activeLineageDirs().has(lineageDir);
  }

  private obsidianList(): Promise<ObsidianListEntry[]> {
    if (this.obsidianListPending !== null) return this.obsidianListPending;
    const now = Date.now();
    if (this.obsidianListCached !== null && now < this.obsidianListExpiresAt) {
      return Promise.resolve(this.obsidianListCached);
    }
    this.obsidianListExpiresAt = now + 5_000;
    this.obsidianListCached = null;
    this.obsidianListPending = findObsidianList(process.env, process.platform, os.homedir()).then(
      (found) => {
        this.obsidianListCached = found?.vaults ?? [];
        this.obsidianListPending = null;
        return this.obsidianListCached;
      },
      (err: unknown) => {
        this.obsidianListCached = null;
        this.obsidianListPending = null;
        this.obsidianListExpiresAt = 0;
        throw err;
      },
    );
    return this.obsidianListPending;
  }

  /** The browser clock follows the tab's project (see CONTEXT.md "Browser clock"). */
  private browserClockEnabled(tabId: string): boolean {
    const record = this.deps.registry.findSession(tabId);
    if (record === undefined) return false;
    return this.deps.registry.projects.find((p) => p.path === record.projectCwd)?.browserClock === true;
  }

  get liveCount(): number {
    return this.live.size;
  }

  isLive(tabId: string): boolean {
    return this.live.has(tabId);
  }

  /** Live process entry for a tab, including its kind and owning record. */
  liveEntry(tabId: string): LiveEntry | undefined {
    return this.live.get(tabId);
  }

  /** Epoch ms the tab's current live process started; null when dormant. */
  liveStartedAt(tabId: string): number | null {
    return this.live.get(tabId)?.startedAtMs ?? null;
  }

  reviewBindingCurrent(tabId: string, binding: ReviewBinding): boolean {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" && entry.rpc !== null && !entry.rpc.dead &&
      !!entry.observedSessionId && entry.observedSessionId === binding.sessionId &&
      entry.launchedCwd === binding.root &&
      reviewRoot(this.deps.registry.findSession(tabId)) === binding.root;
  }

  artifactRuntimeKey(tabId: string): string | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.runtimeKey : null;
  }

  artifactAuthoringAvailable(tabId: string): boolean {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" && entry.hostToolsReady &&
      entry.hostToolOptions?.artifacts === true &&
      entry.artifactHostToolsEpoch === this.hostToolController.currentEpoch &&
      entry.artifactAuthoringError === null && this.deps.registry.getSetting("artifactLibraryEnabled");
  }

  artifactAuthoringError(tabId: string): string | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.artifactAuthoringError : null;
  }

  syncArtifactHostTools(enabled: boolean): Promise<void> {
    const settled = this.hostToolController.sync(enabled);
    this.heldPrompts.sync();
    return settled;
  }

  setSwarmHostRole(tabId: string, role: "coordinator" | "none"): Promise<boolean> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") return Promise.resolve(false);
    return this.hostToolController.setSwarmRole(entry, role);
  }

  enableArtifactCaptureHostTool(tabId: string): Promise<boolean> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") return Promise.resolve(true);
    return this.hostToolController.setArtifactCapture(entry, true);
  }

  private admitArtifactPrompt(tabId: string, text: string, bindRefresh = true): void {
    if (this.deps.artifacts === undefined) {
      if (parseArtifactPromptReferences(text).length > 0)
        throw new Error("Enable the artifact library experiment or remove the reference");
      return;
    }
    this.deps.artifacts.admitPrompt({tabId, text, bindRefresh});
  }

  hasLiveInProject(projectCwd: string): boolean {
    for (const entry of this.live.values()) {
      if (entry.record.projectCwd === projectCwd) return true;
    }
    return false;
  }

  async hydrateAll(): Promise<void> {
    this.watcherHub.startAll(this.deps.registry.sessions);
    await this.deps.broadcast();
  }

  stopProjectWatchers(projectCwd: string): void {
    this.watcherHub.stopForProject(projectCwd);
  }

  killAll(): void {
    this.hostToolController.close();
    // A quit is not a session death: announcing these exits would mark every
    // tab exited in a still-attached renderer and persist an empty desktop
    // view, so the update relaunch would restore nothing (issue #99).
    for (const entry of this.live.values()) {
      entry.suppressExit = true;
      this.killLive(entry);
    }
    this.live.clear();
    this.warmPool.dispose();
    this.#checkoutClaims.clear();
    for (const tabId of [...this.#setupHandles.keys()]) this.cancelWorktreeSetup(tabId);
    this.collab.dispose();
    this.shellHost.killAll();
    this.browserPanes.disposeAll();
    this.devicePanes.disposeAll();
    void this.deps.firefox?.dispose();
    this.watcherHub.disposeAll();
    this.hibernation.disposeAll();
    this.stallWatchdog.disposeAll();
    this.toolControl.disposeAll();
    this.heldPrompts.disposeAll();
    this.scheduledPrompts.disposeAll();
    this.sessionSpends.disposeAll();
    this.planPreflight.clearAll();
    this.secretStore.disposeAll();
    this.#ephemeralProviderEnv.clear();
    this.#pendingResumeCommands.clear();
  }

  private killLive(entry: LiveEntry): void {
    switch (entry.kind) {
      case "pty": {
        const detachPtyData = entry.detachPtyData;
        entry.detachPtyData = NOOP_DETACH_PTY_DATA;
        detachPtyData();
        entry.pty.kill();
        return;
      }
      case "rpc-ui":
        entry.rpc?.kill();
        return;
      default:
        unreachableLiveEntry(entry);
    }
  }

  #abandonPreReadyCommands(tabId: string, entry: RpcLiveEntry, reason: string): void {
    if (entry.preReadyCommands.length === 0 || entry.commandRailStarted) return;
    this.deps.mainLog?.(
      `rpcSend: dropping ${entry.preReadyCommands.length} pre-ready command(s) for ${tabId} (${reason})`,
    );
    entry.preReadyCommands.length = 0;
  }

  private handleExit(tabId: string, entry: LiveEntry, exitCode: number): void {
    entry.markExited();
    if (entry.kind === "rpc-ui") this.#abandonPreReadyCommands(tabId, entry, `rpc exit ${exitCode}`);
    if (entry.kind === "rpc-ui") this.hostToolController.forget(entry);
    if (entry.kind === "rpc-ui") this.revokeSoloCanvasOnExit(tabId, entry);
    if (entry.kind === "rpc-ui" && this.live.get(tabId) === entry) {
      try { this.deps.artifacts?.sourceExited({lineageDir: path.resolve(this.deps.getSessionsRoot(), entry.record.lineageDir), runtimeKey: entry.runtimeKey}); }
      catch (error) { this.deps.send(CH.onRpcFrame, tabId, {type: "omp_ui_error", message: `Could not record interrupted artifact refresh: ${String(error)}`}); }
    }
    if (this.live.get(tabId) === entry) {
      this.live.delete(tabId);
      this.turns.clear(tabId);
      // A successor process gets its own first-title chance (issue #1090).
      this.firstTitleShots.delete(tabId);
      this.#ephemeralProviderEnv.delete(tabId);
      for (const obs of this.frameObservers) obs.onExit(tabId, { exitCode, intentional: entry.suppressExit === true });
      this.collab.noteLiveChange();
      this.deps.attention?.sessionExit(tabId);
      this.hostBridge.forget(tabId);
      // A staged agent create proposal dies with its session: the dialog is
      // the review surface, and there is no residue on disk to clean up.
      this.agentProposals.forget(tabId);
      for (const [cmdId, pending] of this.#rpcCommandAcks) {
        if (pending.tabId === tabId) {
          this.#rpcCommandAcks.delete(cmdId);
          pending.resolve({ ok: false, error: "Session exited before confirming the command." });
        }
      }
      this.releaseCheckoutClaim(tabId);
    }
    if (!entry.suppressExit) {
      this.deps.send(CH.onPtyExit, tabId, exitCode);
      this.deps.breadcrumb?.record("session-exit", { tabId, detail: `code=${exitCode}` });
    }
    void this.deps.broadcast();
  }

  private async reapWithEscalation(entry: LiveEntry): Promise<boolean> {
    this.killLive(entry);
    if (await settledWithin(entry.exited, GRACEFUL_EXIT_MS)) return true;
    switch (entry.kind) {
      case "pty":
        entry.pty.kill("SIGKILL");
        break;
      case "rpc-ui":
        entry.rpc?.kill("SIGKILL");
        break;
      default:
        unreachableLiveEntry(entry);
    }
    if (await settledWithin(entry.exited, SIGKILL_EXIT_MS)) return true;
    return false;
  }

  private async escalateOnTerminate(tabId: string, entry: LiveEntry): Promise<void> {
    if (await this.reapWithEscalation(entry)) return;
    console.warn(
      `[sessions] ${tabId}: child survived SIGKILL (uninterruptible sleep?) — ` +
        `its fds stay open until it dies`,
    );
  }

  private validateSpawnSemantics(req: ProjectSpawnRequest): void {
    if (req.origin === "resume") return;

    const snapshot = req.planImplementationSource ?? null;
    if (snapshot !== null) {
      if (req.mode !== "rpc-ui") {
        throw new Error("a plan implementation source requires rpc-ui mode");
      }
      const source = this.deps.registry.sessions.find(
        (record) => record.tabId === snapshot.sourceTabId,
      );
      if (!source) throw new Error(`unknown plan source tab ${snapshot.sourceTabId}`);
      if (source.projectCwd !== req.projectCwd) {
        throw new Error("a plan implementation source must belong to the same project");
      }
      if (source.mode !== "rpc-ui") {
        throw new Error("a plan implementation source must use rpc-ui mode");
      }
    }

    if ((req.experiment ?? null) !== null && req.mode !== "rpc-ui") {
      throw new Error("an experiment requires rpc-ui mode");
    }

    if (req.worktree !== null && "reuse" in req.worktree) {
      const reuse = req.worktree.reuse;
      if (!isWithin(this.deps.getWorktreesRoot(), reuse.path) || !fs.existsSync(reuse.path)) {
        throw new Error(
          "the planning session's worktree checkout is gone — delete the planning session from the sidebar",
        );
      }
    }
  }

  private pendingOp(tabId: string): { kind: OpKind; chain: Promise<void> } | undefined {
    return this.ops.get(tabId);
  }

  private enqueueOp<T>(tabId: string, kind: OpKind, work: () => Promise<T>): Promise<T> {
    const prev = this.ops.get(tabId)?.chain;
    const run: Promise<T> = prev === undefined ? work() : prev.then(() => work());
    const chain = run.then(
      () => undefined,
      () => undefined,
    );
    this.ops.set(tabId, { kind, chain });
    void chain.then(() => {
      if (this.ops.get(tabId)?.chain === chain) this.ops.delete(tabId);
    });
    return run;
  }


  async spawn(req: SpawnRequest): Promise<SpawnAnswer> {
    // Recorded before validateSpawnSemantics so even a rejected or stalled
    // attempt leaves a trace (issue #789): today only success lands a line,
    // so a hung spawn reads as if nothing was ever tried. Ids only in the
    // detail — never prompt text.
    this.deps.breadcrumb?.record("spawn-attempt", {
      detail:
        req.origin === "resume"
          ? `origin=resume mode=${req.mode ?? "unset"} tab=${req.resumeTabId}`
          : req.chat === true
            ? "origin=new mode=rpc-ui chat"
            : `origin=new mode=${req.mode} project=${req.projectCwd}`,
    });
    // A chat dispatches before validateSpawnSemantics, which dereferences
    // req.worktree: main mints its scratch cwd here (ADR-0059), and the dir
    // itself is created only after the record exists.
    if (req.origin === "new" && req.chat === true) {
      // An Ask chat (#895, ADR-0060): resolve the source and compose its
      // pinned text before any record exists, so a refusal writes nothing.
      // The summary is a read-only disk read; the source is never woken.
      const ask = req.askSource === undefined ? null : await this.resolveAsk(req.askSource);
      return this.spawnInner(
        {
          origin: "new",
          mode: "rpc-ui",
          projectCwd: chatDirPath(this.deps.getChatsRoot()),
          advisor: req.advisor,
          ...(req.advisorModel === undefined ? {} : { advisorModel: req.advisorModel }),
          cols: req.cols,
          rows: req.rows,
          worktree: null,
          planMode: false,
          ...(req.private === true || ask?.sourcePrivate === true ? { private: true } : {}),
        },
        true,
        ask,
      );
    }
    this.validateSpawnSemantics(req);
    if (req.origin === "new") {
      const fleet = req.fleet;
      if (fleet === undefined) return this.spawnInner(req);
      // A dispatchId names one session (ADR-0061): a manual retry of an
      // unknown outcome, or a concurrent duplicate, gets the first tab back
      // instead of a second process. Decided synchronously, before any await.
      const existing = this.deps.registry.sessions.find((s) => s.fleet?.dispatchId === fleet.dispatchId);
      const answer = (tabId: string): SpawnAnswer => {
        const r = this.deps.registry.sessions.find((s) => s.tabId === tabId);
        return r === undefined ? { tabId } : { tabId, choice: { model: r.model, thinkingLevel: r.thinkingLevel } };
      };
      if (existing !== undefined) return answer(existing.tabId);
      const inFlight = this.#fleetInFlight.get(fleet.dispatchId);
      if (inFlight !== undefined) return inFlight;
      const started = this.spawnInner(req)
        .then(({ tabId }) => answer(tabId))
        .finally(() => this.#fleetInFlight.delete(fleet.dispatchId));
      this.#fleetInFlight.set(fleet.dispatchId, started);
      return started;
    }
    const tabId = req.resumeTabId;
    const sharedResume = req.sharedResume;
    const existingResume = this.#resumeInFlight.get(tabId);
    if (existingResume !== undefined) {
      if (sharedResume === undefined) {
        return { tabId };
      }
      // Collaborator resume joining an in-flight resume: wait for it to finish,
      // then enforce this collaborator's non-yolo approval floor and stricter spend cap.
      const ans = await existingResume;
      await this.#enforceSharedResumePostJoin(tabId, sharedResume);
      return ans;
    }
    const pending = this.pendingOp(tabId);
    if (pending?.kind === "spawn") return { tabId };
    // Clear snooze before queueing behind an in-flight park probe so a
    // queued resume cancels an un-reaped park before SIGTERM ever leaves (#1323).
    const resumeRec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (resumeRec !== undefined && (resumeRec.snoozed || resumeRec.snoozedUntilMs !== null || resumeRec.reminderAtMs !== null)) {
      this.deps.registry.updateSession(tabId, { snoozed: false, snoozedUntilMs: null, reminderAtMs: null });
      this.hibernation.cancelSnoozePark(tabId);
      this.deps.onSnoozeCleared?.(tabId);
    }
    if (pending === undefined && this.live.has(tabId)) {
      if (sharedResume !== undefined) {
        await this.#enforceSharedResumePostJoin(tabId, sharedResume);
      }
      void this.deps.broadcast();
      return { tabId };
    }
    const resumePromise = this.enqueueOp(tabId, "spawn", () => {
      // A record referencing a checkout spawns into it: hold the
      // checkout-scoped mutex so a concurrent reclaim of the same checkout
      // (possibly from another sharer's tab) cannot remove it mid-spawn.
      // Taken inside the queued work — never while waiting for a tab queue —
      // so a reclaim queued on this tab cannot deadlock against it.
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      const wtPath = rec?.worktree?.path;
      return wtPath === undefined ? this.spawnInner(req) : this.withCheckoutMutex(wtPath, () => this.spawnInner(req));
    }).finally(() => {
      if (this.#resumeInFlight.get(tabId) === resumePromise) {
        this.#resumeInFlight.delete(tabId);
      }
    });
    this.#resumeInFlight.set(tabId, resumePromise);
    return resumePromise;
  }

  /**
   * The Ask chat's source and pinned text (#895). Throws when the source has
   * no saved transcript; an archived source is read in memory, never unarchived.
   */
  private async resolveAsk(
    askSource: { tabId: string; title: string },
  ): Promise<{ source: AskSource; title: string; text: string; sourcePrivate: boolean }> {
    const source = this.deps.registry.sessions.find((s) => s.tabId === askSource.tabId);
    const text = source === undefined ? null : await this.renderAskContext(source);
    if (source === undefined || source.sessionId === null || text === null) {
      throw new Error("this session has no saved transcript to ask about yet");
    }
    return {
      source: { tabId: source.tabId, sessionId: source.sessionId },
      title: askSource.title.trim().slice(0, 200),
      text,
      sourcePrivate: source.private,
    };
  }

  /** The pinned text for an Ask chat about `source`; null when it has no transcript on disk. */
  private async renderAskContext(source: OwnedSessionRecord): Promise<string | null> {
    if (source.sessionId === null) return null;
    const locate = (dir: string, sid: string | null) =>
      resolveSessionLocation(this.deps.getSessionsRoot(), this.deps.getArchiveRoot(), dir, sid);
    const loc = await locate(source.lineageDir, source.sessionId);
    if (loc.where === "missing") return null;
    const summary = await renderSessionSummary(source, this.deps.registry.projects, locate);
    // The Ask chat runs on the host's omp; #1366 gates the budgeted-view deep
    // dive on it publishing archive.transcript (≥ 19.2.1). Unknown stays V2.
    const ompPath = this.deps.getOmpPath();
    const ompVersion = ompPath === null ? null : await readInstalledOmpVersion(ompPath);
    return askContextText({ sessionId: source.sessionId, summary, transcriptPath: loc.filePath, ompVersion });
  }

  private inheritsUntrusted(req: Extract<SpawnRequest, { origin: "new" }>): boolean {
    if ("chat" in req && req.chat === true) return false;
    const sessions = this.deps.registry.sessions;
    const isUntrustedTab = (tabId: string | undefined): boolean =>
      tabId !== undefined && sessions.some((s) => s.tabId === tabId && s.untrusted === true);
    if (isUntrustedTab(req.planImplementationSource?.sourceTabId)) return true;
    if (req.mode === "rpc-ui") {
      if (isUntrustedTab(req.planReview?.partnerTabId)) return true;
      if (isUntrustedTab(req.swarm?.coordinatorTabId)) return true;
    }
    const reusePath =
      req.worktree !== null && "reuse" in req.worktree ? req.worktree.reuse.path : null;
    if (
      reusePath !== null &&
      sessions.some((s) => s.worktree?.path === reusePath && s.untrusted === true)
    ) {
      return true;
    }
    return false;
  }

  private resolveHostToolsFor(record: OwnedSessionRecord): {
    renderUi: boolean;
    renderHtml: boolean;
    sessionAccess: SessionToolAccess;
    projectAccess: ProjectToolAccess;
    fleetEnabled: boolean;
  } {
    const reg = this.deps.registry;
    const globalSettings = {
      renderUi: reg.getSetting("renderUiAgentAccess"),
      renderHtml: reg.getSetting("renderHtmlAgentAccess"),
      sessionTools: reg.getSetting("sessionToolsAgentAccess"),
      projectTools: reg.getSetting("projectToolsAgentAccess"),
    };
    const overrides = record.chat
      ? reg.getSetting("chatHostToolOverrides")
      : (reg.projects.find((p) => p.path === record.projectCwd)?.hostToolOverrides ?? null);
    const renderUi = resolveHostToolEnabled("renderUi", globalSettings, overrides);
    const renderHtml = resolveHostToolEnabled("renderHtml", globalSettings, overrides);
    const requestedByKind = record.fleet?.requestedBy.kind ?? null;
    const swarmMember = record.swarm != null && record.swarm.role !== "coordinator";
    const untrusted = record.untrusted === true;
    const sessionAccess = sessionToolAccess({
      enabled: resolveHostToolEnabled("sessionTools", globalSettings, overrides),
      requestedByKind,
      swarmMember,
      untrusted,
    });
    const projectAccess = projectToolAccess({
      enabled: resolveHostToolEnabled("projectTools", globalSettings, overrides),
      requestedByKind,
      swarmMember,
      untrusted,
    });
    const fleetEnabled = fleetHostToolsRegistered({
      chat: record.chat,
      sessionAccess,
      hasRemoteInstances: this.deps.hasRemoteInstances?.() ?? false,
      hostToolsEnabled: reg.getSetting("fleetAgentHostTools"),
    });
    return { renderUi, renderHtml, sessionAccess, projectAccess, fleetEnabled };
  }

  private projectScopeInput(
    record: OwnedSessionRecord,
    sessionAccess: SessionToolAccess,
    projectAccess: ProjectToolAccess,
  ): ProjectScopeInput {
    const role: ProjectScopeRole =
      sessionAccess === "agent-recursion" ? "report-to-parent"
      : sessionAccess === "granted" ? (record.private ? "report-to-user" : "dispatch")
      : "no-dispatch"; // setting-off, external-sender
    const project = record.chat ? undefined : this.deps.registry.projects.find((p) => p.path === record.projectCwd);
    return {
      kind: record.chat ? "chat" : "project",
      projectName: project?.name ?? path.basename(record.projectCwd),
      projectCwd: record.projectCwd,
      checkoutPath: record.worktree?.path ?? record.projectCwd,
      role,
      projectTools: !record.private && projectToolsRegistered(projectAccess),
      fences: {
        agentDir: getOmpAgentDir(),
        userData: path.dirname(this.deps.registryFile),
        sessionsRoot: this.deps.getSessionsRoot(),
        archiveRoot: this.deps.getArchiveRoot(),
      },
    };
  }

  /** Project scope guidance pointer (#1226, #1227, ADR-0098, ADR-0108, #1656): every native session gets it. */
  private projectScopeText(
    record: OwnedSessionRecord,
    sessionAccess: SessionToolAccess,
    projectAccess: ProjectToolAccess,
  ): string {
    return projectScopeGuidance(this.projectScopeInput(record, sessionAccess, projectAccess));
  }

  /** Session-aware on-demand Markdown guides behind `omp-ui://guide/<slug>` (#1656). */
  private readGuide(tabId: string, slug: GuideSlug): { ok: true; content: string } | { ok: false; error: string } {
    const entry = this.live.get(tabId);
    const record = this.deps.registry.findSession(tabId);
    if (entry === undefined || entry.kind !== "rpc-ui" || record === undefined) {
      return { ok: false, error: `session is not live for guide "${slug}"` };
    }
    if (slug === "dispatch") {
      const planMode = this.planGates.status(tabId)?.enabled ?? record.agentMode === "plan";
      return {
        ok: true,
        content: projectScopeGuide({
          ...this.projectScopeInput(record, entry.sessionToolAccess, entry.projectToolAccess),
          planMode,
        }),
      };
    }
    if (slug === "vault") {
      const vaults = this.deps.registry.getSetting("vaultRegistry");
      // `entry.knowledgeVaultWrite` is intentionally resolved once at spawn (alongside
      // vault tool registration) so guide reads never re-run git; a vault registered
      // mid-session takes effect on relaunch, while voice changes apply live.
      if (record.private || vaults.vaults.length === 0) {
        return { ok: false, error: "no Obsidian vault guide is available in this session" };
      }
      const content = knowledgeVaultGuide({
        write: entry.knowledgeVaultWrite,
        dayWriteUp: true,
        voice: this.deps.registry.getSetting("vaultNoteVoice"),
      });
      if (content === null) {
        return { ok: false, error: "no Obsidian vault guide is available in this session" };
      }
      return { ok: true, content };
    }
    const endpoint = entry.browserPaneArmed ? this.browserPanes.endpoint(tabId) : null;
    if (endpoint === null) {
      return { ok: false, error: "the browser pane is not available in this session" };
    }
    return {
      ok: true,
      content: browserPaneGuide(endpoint, {
        renderHtml: entry.hostToolOptions?.renderHtml !== false,
        renderUi: entry.hostToolOptions?.renderUi !== false,
      }),
    };
  }

  /** Proactive OpenUI guidance text (#1597, ADR-0106, ADR-0108, #1740): armed on human-facing interactive native sessions when renderUi is enabled. */
  private openUiGuidanceText(
    record: OwnedSessionRecord,
    renderUi: boolean,
    renderHtml: boolean,
  ): string | null {
    const eligible = shouldArmOpenUiGuidance({
      renderUi,
      chat: record.chat,
      requestedByKind: record.fleet?.requestedBy.kind ?? null,
      routine: record.routine !== null,
      swarmMember: record.swarm != null && record.swarm.role !== "coordinator",
    });
    if (!eligible) return null;
    return openUiGuidance(record.chat ? "chat" : "project", { renderHtml });
  }

  /**
   * The text a launching Ask chat arms: the staged artifact, else a fresh
   * render from a still-present source (a branch's new lineage dir has no
   * artifact), else null — the transcript already carries the message.
   * Never throws: a deleted source must never block a resume.
   */
  private async askContextFor(record: OwnedSessionRecord, absLineageDir: string): Promise<string | null> {
    try {
      const staged = readAskContext(absLineageDir);
      if (staged !== null) return staged;
      const source = this.deps.registry.sessions.find((s) => s.tabId === record.askSource?.tabId);
      const text = source === undefined ? null : await this.renderAskContext(source);
      if (text !== null) stageAskContext(absLineageDir, text);
      return text;
    } catch (err) {
      console.warn("[ask] could not resolve the pinned ask context:", err);
      return null;
    }
  }

  /**
   * Enforces collaborator resume invariants (non-yolo approval pin + tighter spend cap + attribution)
   * when a collaborator resume joins an already-in-flight or already-live session.
   */
  async #enforceSharedResumePostJoin(
    tabId: string,
    spec: SharedResumeSpawnSpec,
  ): Promise<void> {
    const rec = this.deps.registry.findSession(tabId);
    if (!rec) return;
    if (
      rec.mode !== "rpc-ui" ||
      rec.private ||
      rec.chat ||
      rec.movedTo != null ||
      rec.settledAtMs != null
    ) {
      throw new Error("This session is not eligible for collaborator resume.");
    }
    const tighterPositive = (a: number | null, b: number | null): number | null => {
      if (a !== null && b !== null) return Math.min(a, b);
      return a ?? b;
    };
    const prevShared = rec.sharedLaunch;
    const nextMaxCost = tighterPositive(prevShared?.maxCostUsd ?? null, spec.maxCostUsd);
    const nextWarnCost = tighterPositive(prevShared?.warnCostUsd ?? null, spec.warnCostUsd);
    const spendTightened =
      nextMaxCost !== (prevShared?.maxCostUsd ?? null) ||
      nextWarnCost !== (prevShared?.warnCostUsd ?? null);
    const nextSharedLaunch = {
      startedBy: prevShared?.startedBy ?? null,
      lastResumedBy: { ...spec.resumedBy },
      maxCostUsd: nextMaxCost,
      warnCostUsd: nextWarnCost,
    };
    this.deps.registry.updateSession(tabId, { sharedLaunch: nextSharedLaunch });
    const needsPin = rec.approvalMode === null || rec.approvalMode === "yolo";
    if (needsPin) {
      await this.setSessionApprovalMode(tabId, spec.approvalFloor);
    } else if (spendTightened && this.live.has(tabId)) {
      // Relaunch with the tightened omp-ui-spend.yml overlay so the stricter cap takes effect.
      await this.restart(tabId);
    }
  }

  /**
   * Re-hibernates a collaborator-resumed session when its sole authorized caller
   * was revoked while the resume was in flight (issue #1932). Leaves transcript
   * and `settledAtMs: null` intact; no-ops if a turn has already started.
   */
  async parkRevokedResume(tabId: string): Promise<boolean> {
    return this.enqueueOp(tabId, "hibernate", async () => {
      const entry = this.live.get(tabId);
      if (!entry) return false;
      if (this.turns.isRunning(tabId)) return false;
      await this.hibernate(tabId, entry, "park");
      return true;
    });
  }

  /** The fresh-spawn provider gate for one project path: an API key, a provider sign-in, a models.yml provider, or forwarded ephemeral provider env. */
  modelProviderReady(projectCwd: string, extraEnv?: Record<string, string>): boolean {
    if (extraEnv !== undefined) {
      for (const spec of PROVIDER_KEY_SPECS) {
        if (spec.group !== "models") continue;
        const names = [spec.env, ...(spec.alsoRead ?? [])];
        if (names.some((name) => typeof extraEnv[name] === "string" && extraEnv[name]!.length > 0)) {
          return true;
        }
      }
    }
    return (
      this.deps.providerKeys.hasModelProvider(projectCwd) ||
      (this.deps.hasOAuthProvider?.() ?? false) ||
      (this.deps.hasConfiguredModelsFileProvider?.() ?? false)
    );
  }

  private async spawnInner(
    req: ProjectSpawnRequest,
    chat = false,
    ask: { source: AskSource; title: string; text: string } | null = null,
  ): Promise<{ tabId: string }> {
    const ompPath = this.requireOmpPath();
    const extraProviderEnv =
      req.origin === "new" && req.mode === "rpc-ui" ? req.ephemeralProviderEnv : undefined;
    if (req.origin === "new" && !this.modelProviderReady(req.projectCwd, extraProviderEnv)) {
      throw new Error(
        "No model provider is configured. Add an API key or sign in to a provider under Settings → Providers before starting a session.",
      );
    }
    // A fresh session's project path must exist where the spawn lands: omp
    // chdirs itself and dies ~200 ms after spawnRpc resolves, which leaves a
    // record no rollback ever runs and (for an unregistered path) a row
    // buildState() hides from every projection (#928). Refuse before minting.
    if (req.origin === "new" && !chat && !fs.existsSync(req.projectCwd)) {
      throw new Error(
        `the project folder ${req.projectCwd} does not exist on this machine. ` +
          "A session owned by another instance must be started from that instance.",
      );
    }
    const fresh = req.origin === "new";
    let freshTabId: string | undefined;
    let projectCwd: string | undefined;
    let mintedWorktree: SessionWorktree | null = null;
    let canonicalEphemeralPath: string | null = null;
    let record: OwnedSessionRecord | undefined;
    /** Warm-child reservation (perf issue #908); spawnRpc owns it once called, the rollback tail releases it otherwise. */
    let warmHandoff: { slot: WarmSlot; planKey: string } | null = null;
    try {
      if (req.origin === "resume") {
        if (this.live.has(req.resumeTabId)) return { tabId: req.resumeTabId };
        // findSession returns a mutable clone; the live entry owns this record
        // and updates its sessionId when the lineage leaf is observed.
        const existing = this.deps.registry.findSession(req.resumeTabId);
        if (!existing) throw new Error(`unknown session tab ${req.resumeTabId}`);
        if (
          existing.ephemeralWorkspace != null &&
          (existing.ephemeralWorkspace.cleanedAt != null || !fs.existsSync(existing.ephemeralWorkspace.workspacePath))
        ) {
          throw new Error(
            "This ephemeral fleet workspace was cleaned up when the session settled; start a new session from the orchestrating machine.",
          );
        }
        // A chat whose scratch dir the user deleted gets it back before omp
        // boots in it; a non-canonical path (hand-edited registry) throws.
        if (existing.chat && !fs.existsSync(existing.projectCwd)) {
          createChatDir(this.deps.getChatsRoot(), existing.projectCwd);
        }
        if (req.sharedResume !== undefined) {
          if (
            existing.mode !== "rpc-ui" ||
            existing.private ||
            existing.chat ||
            existing.movedTo != null ||
            existing.settledAtMs != null
          ) {
            throw new Error("This session is not eligible for collaborator resume.");
          }
          const nextApprovalMode =
            existing.approvalMode === null || existing.approvalMode === "yolo"
              ? req.sharedResume.approvalFloor
              : existing.approvalMode;
          const prevShared = existing.sharedLaunch;
          const tighterPositive = (a: number | null, b: number | null): number | null => {
            if (a !== null && b !== null) return Math.min(a, b);
            return a ?? b;
          };
          const nextSharedLaunch = {
            startedBy: prevShared?.startedBy ?? null,
            lastResumedBy: { ...req.sharedResume.resumedBy },
            maxCostUsd: tighterPositive(prevShared?.maxCostUsd ?? null, req.sharedResume.maxCostUsd),
            warnCostUsd: tighterPositive(prevShared?.warnCostUsd ?? null, req.sharedResume.warnCostUsd),
          };
          existing.approvalMode = nextApprovalMode;
          existing.sharedLaunch = nextSharedLaunch;
          this.deps.registry.updateSession(existing.tabId, {
            approvalMode: nextApprovalMode,
            sharedLaunch: nextSharedLaunch,
          });
        }
        projectCwd = existing.projectCwd;
        record = await prepareResumeRecord(existing, {
          sessionsRoot: this.deps.getSessionsRoot(),
          archiveRoot: this.deps.getArchiveRoot(),
          updateSession: (tabId, patch) => this.deps.registry.updateSession(tabId, patch),
        });
      } else {
        projectCwd = req.projectCwd;
        freshTabId = randomUUID();
        const project = chat ? undefined : this.deps.registry.projects.find((p) => p.path === req.projectCwd);
        // The app-level auto-thinking flag wins over last-used memory (the
        // mint below uses the same seed): with it on, every fresh session
        // starts on omp's automatic selector; with it off, the remembered
        // level resumes as the seed. Computed here so the warm plan key
        // matches the record's boot argv exactly.
        const thinkingSeed = this.deps.registry.getSetting("defaultAutoThinking")
          ? "auto"
          : chat
            ? this.deps.registry.getSetting("chatLastThinkingLevel")
            : (project?.lastThinkingLevel ?? null);
        const ephemeralWorkspace: FleetEphemeralWorkspace | null =
          req.mode === "rpc-ui"
            ? (req.ephemeralWorkspace ?? req.fleet?.ephemeralWorkspace ?? req.swarm?.ephemeralWorkspace ?? null)
            : null;
        if (ephemeralWorkspace !== null) {
          const root = this.deps.getFleetWorkspacesRoot?.();
          if (!root || !isCanonicalFleetWorkspaceDir(root, ephemeralWorkspace.workspacePath)) {
            throw new Error(`invalid ephemeral fleet workspace path: ${ephemeralWorkspace.workspacePath}`);
          }
          if (path.resolve(ephemeralWorkspace.workspacePath) !== path.resolve(req.projectCwd)) {
            throw new Error("ephemeralWorkspace.workspacePath must match projectCwd");
          }
          if (req.worktree !== null) {
            throw new Error("ephemeral fleet workspace sessions cannot also request a git worktree");
          }
          canonicalEphemeralPath = ephemeralWorkspace.workspacePath;
        }
        // #956: resolve before anything is minted, so a refusal leaves no worktree
        // or record behind (the catch rethrows when neither exists).
        const fleetChoice =
          req.fleet !== undefined
            ? await this.#fleetModelChoice(req.fleet, project, thinkingSeed, extraProviderEnv)
            : req.swarm === undefined &&
                req.mode === "rpc-ui" &&
                (extraProviderEnv !== undefined || req.preferredModel !== undefined)
              ? await this.#interactiveModelChoice(req.preferredModel ?? null, project, thinkingSeed, extraProviderEnv)
              : null;
        const minted = req.worktree;
        // reclaim pass ever races the creation. Existing checkouts go through
        // the spawn() wrapper above; "reuse" also references an existing path.
        const preparedWorktree =
          minted === null || !("reuse" in minted)
            ? await this.worktreeOps.prepareSpawn(req.projectCwd, minted)
            : await this.withCheckoutMutex(
                minted.reuse.path,
                () => this.worktreeOps.prepareSpawn(req.projectCwd, minted),
              );
        const worktree = preparedWorktree.worktree;
        mintedWorktree = preparedWorktree.minted;
        const untrusted = req.untrusted === true || this.inheritsUntrusted(req);
        // Apply allowlisted gitignored files synchronously before spawning the child
        // so config files like `.env*` exist at boot (Slice 3.3).
        if (!untrusted && mintedWorktree !== null && project?.worktreeSetup != null) {
          await this.applyWorktreeSetupFiles(freshTabId, req.projectCwd, mintedWorktree.path, project.worktreeSetup);
        }
        // The warm-child reservation (perf issue #908): decide BEFORE the
        // record is minted, because an adopted session uses the pool's dir
        // as its own lineage dir — omp stages session files against
        // --session-dir at boot, so the name must be right from frame zero.
        // Ownership of a reservation moves to spawnRpc; a spawn that never
        // reaches spawnRpc releases it back in the rollback tail.
        const eligible =
          req.mode === "rpc-ui" &&
          req.worktree === null &&
          req.private !== true &&
          !untrusted &&
          req.planImplementationSource == null &&
          req.experiment == null &&
          // A fleet dispatch always boots cold (ADR-0061).
          req.fleet == null &&
          // A swarm worker always boots cold with its own initial brief and host tools (ADR-0103).
          req.swarm == null &&
          // A linked plan-review builder boots cold with its own host tools and shared checkout.
          req.planReview == null &&
          // A collaborator-started session always boots cold with exact approval & spend overlays (#1932).
          (req.mode !== "rpc-ui" || req.sharedLaunch == null) &&
          ephemeralWorkspace === null &&
          extraProviderEnv === undefined &&
          gateSelector(this.gate) === null &&
          this.gate.advisorModel === null &&
          // The plan key includes projectCwd, and a chat cwd is never reused.
          !chat;
        const planKey = warmPlanKey({
          ompPath,
          projectCwd: req.projectCwd,
          advisor: req.advisor,
          thinking: thinkingSeed,
          advisorModel: req.advisorModel ?? null,
          autoresearchEnabled: this.deps.registry.getSetting("autoresearchEnabled"),
          councilEnabled: this.deps.registry.getSetting("councilEnabled"),
          nativePlan: false,
        });
        const slot = eligible ? this.warmPool.reserve(planKey) : null;
        if (
          slot !== null &&
          this.deps.registry.sessions.some((s) => s.lineageDir === slot.dirName)
        ) {
          // A reserved slot's dir is about to become this record's lineageDir.
          // Never hand out a dir another row still owns: give the slot back
          // and mint fresh (#892 — an adopted-dir collision desyncs registry
          // identity from disk).
          this.warmPool.release(slot);
        } else {
          warmHandoff = slot === null ? null : { slot, planKey };
        }
        record = this.deps.registry.addSession({
          tabId: freshTabId,
          sessionId: null,
          lineageDir: warmHandoff?.slot.dirName ?? mintLineageDirName(req.projectCwd),
          projectCwd: req.projectCwd,
          worktree,
          planImplementationSource:
            req.planImplementationSource == null
              ? null
              : { ...req.planImplementationSource },
          experiment: req.experiment == null ? null : { ...req.experiment },
          fleet: req.fleet
            ? {
                dispatchId: req.fleet.dispatchId,
                batchId: req.fleet.batchId,
                dispatchedAt: new Date().toISOString(),
                requestedBy: { ...req.fleet.requestedBy },
              }
            : null,
          launchedAt: new Date().toISOString(),
          mode: req.mode,
          agentMode: "build",
          compactionMethod:
            req.mode === "rpc-ui" ? this.deps.registry.getSetting("defaultCompactionMethod") : null,
          approvalMode: req.fleet?.routine
            ? "always-ask"
            : req.mode === "rpc-ui" && req.sharedLaunch
              ? req.sharedLaunch.approvalMode
              : req.swarm
                ? (this.#pendingSwarmSpawnOpts.get(req.swarm.memberId)?.approvalMode ?? req.swarm.approvalMode ?? null)
                : null,
          // (approvalMode set above)
          serviceTier: null,
          model: chat
            ? this.deps.registry.getSetting("chatLastModel")
            : req.swarm && (this.#pendingSwarmSpawnOpts.get(req.swarm.memberId)?.model ?? req.swarm.model)
              ? (this.#pendingSwarmSpawnOpts.get(req.swarm.memberId)?.model ?? req.swarm.model ?? null)
              : fleetChoice !== null
                ? fleetChoice.model
                : (project?.defaultModel ?? project?.lastModel ?? null),
          thinkingLevel:
            req.swarm && (this.#pendingSwarmSpawnOpts.get(req.swarm.memberId)?.model ?? req.swarm.model)
              ? (this.#pendingSwarmSpawnOpts.get(req.swarm.memberId)?.thinkingLevel ?? req.swarm.thinkingLevel ?? null)
              : fleetChoice !== null
                ? fleetChoice.thinkingLevel
                : thinkingSeed,
          advisor: req.advisor,
          advisorModel: req.advisorModel ?? null,
          subagentModels: null,
          // Fresh sessions carry the request's overrides (issue #1431);
          // resume keeps the record's own.
          capabilityOverrides:
            req.origin === "new" && req.capabilityOverrides
              ? {
                  mcpServers: { ...req.capabilityOverrides.mcpServers },
                  skills: { ...req.capabilityOverrides.skills },
                }
              : null,
          proposedPlans: [],
          autoTitled: false,
          snoozed: false,
          snoozedUntilMs: null,
          reminderAtMs: null,
          pinnedAtMs: null,
          routine: req.fleet?.routine
            ? {
                id: req.fleet.routine.id,
                name: req.fleet.routine.name,
                approvalEntries: { ...req.fleet.routine.approvalEntries },
                deniedBuiltins: [...req.fleet.routine.deniedBuiltins],
                warnCostUsd: req.fleet.routine.warnCostUsd,
                maxCostUsd: req.fleet.routine.maxCostUsd,
                ...(req.fleet.routine.artifact === undefined ? {} : { artifact: structuredClone(req.fleet.routine.artifact) }),
              }
            : null,
          swarm: req.swarm
            ? {
                swarmId: req.swarm.swarmId,
                role: req.swarm.role,
                handle: req.swarm.handle,
                group: req.swarm.group,
                coordinatorTabId: req.swarm.coordinatorTabId,
                remoteCoordinator: req.swarm.remoteCoordinator ?? null,
              }
            : null,
          planReview: req.planReview ? { ...req.planReview } : null,
          ...(ephemeralWorkspace === null ? {} : { ephemeralWorkspace }),
          settledAtMs: null,
          movedTo: null,
          movedFrom: null,
          sharedLaunch:
            req.mode === "rpc-ui" && req.sharedLaunch
              ? {
                  startedBy: { ...req.sharedLaunch.startedBy },
                  lastResumedBy: null,
                  maxCostUsd: req.sharedLaunch.maxCostUsd,
                  warnCostUsd: req.sharedLaunch.warnCostUsd,
                }
              : null,
          heldPrompt: null,
          scheduledPrompt: null,
          pullRequests: [],
          autoSettleOnMerge: null,
          private: req.private === true || req.fleet?.routine != null,
          untrusted,
          chat,
          askSource: ask?.source ?? null,
          cachedTitle:
            req.fleet?.title ??
            ask?.title ??
            (req.swarm ? `@${req.swarm.handle} (${req.swarm.role})` : null),
          cachedModified: null,
        });
        this.deps.registry.setSessionAdvisor(record.tabId, record.advisor, record.advisorModel);
        if (chat) createChatDir(this.deps.getChatsRoot(), record.projectCwd);
        // Dies with the lineage dir on a rollback (deleteSessionFiles).
        if (ask) stageAskContext(path.join(this.deps.getSessionsRoot(), record.lineageDir), ask.text);
        // The dispatch prompt waits on disk until omp acknowledges it (ADR-0061).
        if (req.fleet) stageFleetPrompt(path.join(this.deps.getSessionsRoot(), record.lineageDir), req.fleet.prompt);
        if (extraProviderEnv !== undefined && Object.keys(extraProviderEnv).length > 0) {
          this.#ephemeralProviderEnv.set(record.tabId, { ...extraProviderEnv });
        }
      }

      const mode = req.origin === "resume" ? (req.mode ?? record.mode) : req.mode;
      if (req.origin === "resume") {
        const patch: Partial<Omit<OwnedSessionRecord, "tabId">> = {};
        const clearedSnooze = record.snoozed || record.snoozedUntilMs !== null || record.reminderAtMs !== null;
        if (record.mode !== mode) patch.mode = mode;
        if (record.settledAtMs !== null) patch.settledAtMs = null;
        if (record.snoozed) patch.snoozed = false;
        if (record.snoozedUntilMs !== null) patch.snoozedUntilMs = null;
        if (record.reminderAtMs !== null) patch.reminderAtMs = null;
        if (req.advisor !== undefined && req.advisor !== record.advisor) {
          patch.advisor = req.advisor;
        }
        if (req.advisorModel !== undefined && req.advisorModel !== record.advisorModel) {
          patch.advisorModel = req.advisorModel;
        }
        // The recovery pick (issue #774): the chip and the next hibernate
        // wake must agree with what relaunched. The transcript gains its
        // model_change from the initial set_model command (spawnRpc), not
        // from --model itself, which never rewrites the file.
        if (req.model !== undefined && req.model !== record.model) patch.model = req.model;
        if (Object.keys(patch).length > 0) {
          record = this.deps.registry.updateSession(record.tabId, patch) ?? record;
        }
        if (clearedSnooze) this.deps.onSnoozeCleared?.(record.tabId);
      }
      // The #824 carryover seed: only a native resume whose record never
      // materialized a session id carries one. A real resume target already
      // holds full history, and a PTY has no bridge to pin it. It rides as one
      // hidden message (#896, ADR-0060), never --append-system-prompt, which
      // replaces the user's APPEND_SYSTEM.md.
      const carryoverContext =
        req.origin === "resume" && mode === "rpc-ui" && record.sessionId === null
          ? req.carryoverContext?.trim() || null
          : null;
      // A chat or swarm member is Build-only on every launch, resume included (#1499).
      const planMode =
        record.chat || record.swarm != null
          ? false
          : (req.planMode ??
            (fresh
              ? this.deps.registry.getSetting("defaultAgentMode") === "plan"
              : record.agentMode === "plan"));
      const result =
        mode === "rpc-ui"
          ? await this.spawnRpc(
              record,
              planMode,
              ompPath,
              req.origin === "resume" ? req.model : undefined,
              carryoverContext,
              warmHandoff,
              req.origin === "new" ? req.swarm?.memberId : undefined,
              fresh,
              req.origin === "new" ? req.swarm?.initialBrief : undefined,
            )
          : await this.spawnPty(record, req, ompPath);
      // Launch optional post-create command asynchronously without blocking tab open.
      if (mintedWorktree !== null && record.untrusted !== true) {
        const cwd = record.projectCwd;
        const setup = this.deps.registry.projects.find((p) => p.path === cwd)?.worktreeSetup ?? null;
        if (setup?.postCreateCommand) {
          this.startWorktreeSetupCommand(record.tabId, mintedWorktree.path, setup.postCreateCommand);
        }
      }
      // spawnRpc consumed the reservation either way (adopted, or killed it
      // on a hash miss); only an exception path can leave it live for the
      // rollback tail to release.
      warmHandoff = null;
      // A resumed Routine run opened for inspection never triggers agent_end
      // unless the user replies; arm view-aware self-Settle on spawn (#1305).
      if (!fresh && record.routine !== null) {
        this.routineLifecycle?.trackResume?.(record.tabId);
      }
      // A fleet spawn never consumed a slot (ADR-0061), so it has nothing to
      // refill, and its #956 model choice must not template the pool.
      if (fresh && mode === "rpc-ui" && !record.chat && record.untrusted !== true && record.ephemeralWorkspace == null && (req.origin !== "new" || (req.fleet === undefined && (req.mode !== "rpc-ui" || req.ephemeralProviderEnv === undefined)))) {
        this.warmPool.scheduleRefill({
          planKey: warmPlanKey({
            ompPath,
            projectCwd: req.projectCwd,
            advisor: req.advisor,
            thinking: record.thinkingLevel,
            advisorModel: record.advisorModel,
            autoresearchEnabled: this.deps.registry.getSetting("autoresearchEnabled"),
            councilEnabled: this.deps.registry.getSetting("councilEnabled"),
            nativePlan: false,
          }),
          ompPath,
          template: sanitizeWarmTemplate(record),
        });
      }
      this.deps.breadcrumb?.record(
        req.origin === "new" ? "session-spawn" : "session-resume",
        { tabId: record.tabId, mode },
      );
      return result;
    } catch (cause) {
      if (warmHandoff !== null) this.warmPool.release(warmHandoff.slot);
      const rollbackTabId = record?.tabId ?? freshTabId ?? (req.origin === "resume" ? req.resumeTabId : undefined);
      if (rollbackTabId) this.#ephemeralProviderEnv.delete(rollbackTabId);
      if (fresh && !record && canonicalEphemeralPath !== null && this.deps.getFleetWorkspacesRoot) {
        await removeFleetWorkspaceDir(this.deps.getFleetWorkspacesRoot(), canonicalEphemeralPath).catch(() => {});
      }
      if (!rollbackTabId || projectCwd === undefined || (!record && !mintedWorktree)) throw cause;
      return this.rollbackSpawn(rollbackTabId, projectCwd, fresh, mintedWorktree, cause);
    }
  }

  private async rollbackSpawn(
    tabId: string,
    projectCwd: string,
    fresh: boolean,
    mintedWorktree: SessionWorktree | null,
    cause: unknown,
  ): Promise<never> {
    const failures: Array<{ step: string; error: unknown }> = [];
    const fail = (step: string, error: unknown): void => { failures.push({ step, error }); };
    const entry = this.live.get(tabId);
    let childStopped = true;
    if (entry) {
      try {
        await this.killAndReap(tabId, entry);
      } catch (error) {
        childStopped = false;
        fail("stop spawned child", error);
      }
    }
    if (childStopped) {
      let watcherStopped = true;
      try {
        this.watcherHub.stop(tabId);
      } catch (error) {
        watcherStopped = false;
        fail("stop lineage watcher", error);
      }
      if (watcherStopped) {
        this.stallWatchdog.dispose(tabId);
        this.hibernation.dispose(tabId);
        this.planPreflight.dispose(tabId);
        if (fresh) {
          const freshRecord = this.deps.registry.sessions.find(
            (session) => session.tabId === tabId,
          );
          if (freshRecord) {
            let artifactCleaned = true;
            try { this.deps.artifacts?.dropDraftsForLineage(path.resolve(this.deps.getSessionsRoot(), freshRecord.lineageDir)); }
            catch (error) {
              artifactCleaned = false;
              fail("clean spawned artifact sources", error);
              try { this.watcherHub.start(freshRecord); } catch (restoreError) { fail("restore retained source watcher", restoreError); }
            }
            if (artifactCleaned) {
            try {
              this.deps.registry.removeSession(tabId);
            } catch (error) {
              fail("remove spawned session record", error);
            }
            try {
              await deleteSessionFiles(
                this.deps.getSessionsRoot(),
                this.deps.getArchiveRoot(),
                freshRecord.lineageDir,
              );
            } catch (error) {
              fail("remove spawned lineage files", error);
            }
            if (
              freshRecord.chat &&
              !this.deps.registry.sessions.some((s) => s.projectCwd === freshRecord.projectCwd)
            ) {
              try {
                await removeChatDir(this.deps.getChatsRoot(), freshRecord.projectCwd);
              } catch (error) {
                fail("remove spawned chat dir", error);
              }
            }
            if (freshRecord.ephemeralWorkspace != null && this.deps.getFleetWorkspacesRoot) {
              try {
                await removeFleetWorkspaceDir(
                  this.deps.getFleetWorkspacesRoot(),
                  freshRecord.ephemeralWorkspace.workspacePath,
                );
              } catch (error) {
                fail("remove spawned ephemeral fleet workspace", error);
              }
            }
            if (!this.isTempLineageRetained(freshRecord.lineageDir)) {
              const removed = await removeSessionTempDir(
                freshRecord.lineageDir,
                this.tempBaseDir(),
              );
              if (!removed) {
                console.warn("[sessions] session temp dir rollback cleanup failed; the periodic sweep retries");
              }
            }
            }
          }
          if (
            mintedWorktree &&
            !this.deps.registry.sessions.some((session) => session.tabId === tabId)
          ) {
            const [cleanup] = await this.worktreeOps.reclaim([
              { projectCwd, worktree: mintedWorktree },
            ]);
            if (
              !cleanup ||
              cleanup.checkoutKept !== null ||
              (cleanup.branchOutcome !== "removed" &&
                cleanup.branchOutcome !== "already-gone")
            ) {
              const outcome = cleanup
                ? `checkout ${cleanup.checkoutKept ?? "removed"}; branch ${cleanup.branchOutcome}`
                : "no cleanup outcome";
              fail("reclaim minted worktree", new Error(outcome));
            }
          }
        } else {
          const existing = this.deps.registry.sessions.find((session) => session.tabId === tabId);
          if (existing) {
            try {
              this.watcherHub.start(existing);
            } catch (error) {
              fail("restore lineage watcher", error);
            }
          }
        }
      }
    }
    if (failures.length === 0) throw cause;
    const originalMessage = cause instanceof Error ? cause.message : String(cause);
    const detail = failures
      .map(({ step, error }) => `${step}: ${error instanceof Error ? error.message : String(error)}`)
      .join("; ");
    throw new AggregateError(
      failures.map(({ error }) => error),
      `spawn failed: ${originalMessage}; cleanup failed: ${detail}`,
      { cause },
    );
  }

  /**
   * The registry inputs the subagent overlay needs (ADR-0031), read
   * synchronously so the spawn path never spawns a helper process. The roster
   * is whatever the last settings-surface refresh captured — spawn never
   * enumerates agents itself.
   */
  private subagentSpawnConfig(): SubagentSpawnConfig {
    return {
      inheritByDefault: this.deps.registry.getSetting("subagentModelInheritByDefault"),
      roster: this.deps.registry.getSetting("agentRoster"),
    };
  }

  /**
   * session:setSubagentModels (ADR-0031). The record write, then an in-place
   * rewrite of the session's subagent overlay: omp re-reads the `--config`
   * layer before every subagent spawn, so the change lands at the next spawn
   * with no respawn — unlike the advisor. A session whose lineage dir does
   * not exist yet (lazy materialization) just keeps the choice in the record
   * for its next launch; spawning would create the dir, so nothing is lost.
   */
  setSessionSubagentModels(tabId: string, map: SubagentModelMap | null): void {
    void this.enqueueOp(tabId, "relaunch", async () => {
      this.deps.registry.setSessionSubagentModels(tabId, map);
      const record = this.deps.registry.sessions.find((session) => session.tabId === tabId);
      if (record === undefined) return;
      const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
      if (fs.existsSync(absLineageDir)) {
        const config = this.subagentSpawnConfig();
        try {
          writeSubagentModelOverlay(
            absLineageDir,
            resolveSubagentOverlayEntries(map, config.inheritByDefault, config.roster),
          );
        } catch (err) {
          console.warn("[subagents] could not rewrite the overlay:", err);
        }
      }
      await this.deps.broadcast();
    });
  }

  /**
   * session:setModel's overlay half (#881). omp resolves subagent "*" entries
   * through `modelRoles.default`, re-read from this overlay before every
   * subagent spawn — and `set_model` never persists the role — so the file must
   * follow the session's current model or inheriting subagents keep the boot
   * model. Queued like setSessionSubagentModels so a spawn writing overlays
   * from an older record snapshot cannot land after it; the record is re-read
   * inside the op. A lineage dir that does not exist yet keeps the choice in
   * the record for its first spawn. A process booted with `--model` (gate,
   * #774 recovery pick) holds the role in omp's overrides layer, which shadows
   * this file until its next launch.
   */
  syncModelOverlay(tabId: string): void {
    void this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((session) => session.tabId === tabId);
      if (record === undefined) return;
      const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
      if (!fs.existsSync(absLineageDir)) return;
      try {
        writeSessionModelOverlay(record, absLineageDir, this.gate);
      } catch (err) {
        console.warn("[model] could not rewrite the default-model overlay:", err);
      }
    });
  }

  private async spawnPty(
    record: OwnedSessionRecord,
    req: SpawnRequest,
    ompPath: string,
  ): Promise<{ tabId: string }> {
    const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
    const ptyOmpVersion = await readInstalledOmpVersionCached(ompPath);
    if (record.untrusted === true) assertUntrustedSupported(ptyOmpVersion);
    if (record.worktree !== null && record.untrusted !== true) {
      await linkProjectOmpDir(record.projectCwd, record.worktree.path);
    }
    // #843: auto must ride an explicit --thinking boot param: the overlay's
    // defaultThinkingLevel key sits below the model catalog default in omp's
    // resolver and never sets omp's auto flag, so frames would lack
    // configured:"auto" and the reducer would persist the catalog level.
    const autoThinking =
      this.gate.model !== null
        ? this.gate.model.level === "auto"
        : record.thinkingLevel === "auto";
    const ptyHandle = spawnOmp({
      id: record.tabId,
      cwd: record.worktree?.path ?? record.projectCwd,
      lineageDir: absLineageDir,
      ...(record.untrusted === true ? { untrustedProject: true } : {}),
      ompPath,
      // #872: a restore request relaunches with --restore so the interrupted
      // turn continues; without a materialized session id there is nothing to
      // restore, and omp's own flag rules reject it under --mode.
      ...(req.origin === "resume" && req.restore && record.sessionId !== null
        ? { restoreSessionId: record.sessionId }
        : { resumeSessionId: record.sessionId ?? undefined }),
      model: gateSelector(this.gate) ?? undefined,
      ...(autoThinking ? { thinking: "auto" } : {}),
      cols: req.cols,
      rows: req.rows,
      advisor: record.advisor,
      configOverlays: writeSessionOverlays(
        record,
        absLineageDir,
        this.gate,
        this.subagentSpawnConfig(),
        mcpSpawnPreferencesFor(this.deps.registry, record.projectCwd, record.chat),
        this.deps.registry.getSetting("chatToolOverrides"),
        ptyOmpVersion,
      ),
      // #1094 & #1710: per-session isolated TMPDIR plus the private-session
      // HINDSIGHT_AUTO_RETAIN=false pin (merged last so privacy pin stays explicit).
      childEnv: this.buildSessionChildEnv(record),
      // the sanitized base env strips them (finding 9, ADR-0010).
      providerEnv: providerKeyEnv((envName) => this.deps.providerKeys.rolloutValue(envName)),
    });
    const entry = createPtyLiveEntry(record, ptyHandle);
    this.live.set(record.tabId, entry);
    this.collab.noteLiveChange();
    wirePtyData(entry, ptyHandle, (data) =>
      this.deps.send(CH.onPtyData, record.tabId, data),
    );
    ptyHandle.onExit(({ exitCode }) => this.handleExit(record.tabId, entry, exitCode));
    this.watcherHub.start(record);
    await this.deps.broadcast();
    return { tabId: record.tabId };
  }

  private async spawnRpc(
    record: OwnedSessionRecord,
    planMode: boolean,
    ompPath: string,
    modelOverride?: string,
    carryoverContext: string | null = null,
    warmHandoff: { slot: WarmSlot; planKey: string } | null = null,
    swarmMemberId?: string,
    fresh = false,
    remoteSwarmInitialBrief?: string,
  ): Promise<{ tabId: string }> {
    const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
    if (record.untrusted === true) {
      assertUntrustedSupported(await readInstalledOmpVersionCached(ompPath));
    }
    const councilEnabled = this.deps.registry.getSetting("councilEnabled");
    const globalCouncil = this.deps.registry.getSetting("councilRoster");
    const projectCouncil = this.deps.registry.projects.find(
      (project) => project.path === record.projectCwd,
    )?.councilRoster ?? null;
    // Capture and prepare before any await: later Settings edits belong only
    // to the next process, including when this launch adopts a warm child.
    const council = writeCouncilForSpawn(absLineageDir, councilEnabled, globalCouncil, projectCouncil);
    // The one session/fleet-tool capability read for this process: the
    // `set_host_tools` gate below registers session/project and fleet tools
    // exactly on it, and the live entry carries both so the foreign-`omp`
    // notice (#1076) and call-time authorization (#1629) read what this
    // session actually has — never re-derived booleans that can drift.
    const initialHostTools = this.resolveHostToolsFor(record);
    const entry = createRpcLiveEntry(
      record,
      initialHostTools.sessionAccess,
      initialHostTools.fleetEnabled,
      initialHostTools.projectAccess,
    );
    // Keep the omp-ui-plan extension driver across all omp versions: upstream
    // native RPC plan approval self-executes in-place and cannot drive
    // Worktree/Fresh/Compacted contexts, branch checkout, HTML plans, or
    // Launch setup staging (ADR-0111 amendment).
    const nativePlan = false;
    const ompVersion = await readInstalledOmpVersionCached(ompPath);
    const { paths: extensions, loaded: bridgeLoaded } = writeRpcExtensions(absLineageDir, {
      nativePlan,
      ompVersion,
      autoresearchEnabled: this.deps.registry.getSetting("autoresearchEnabled"),
      routineDeniedBuiltins: record.routine?.deniedBuiltins,
      capabilityOverrideMcpServers: Object.entries(record.capabilityOverrides?.mcpServers ?? {})
        .filter(([, present]) => present === false)
        .map(([name]) => name),
    });
    if (council.extensionPath !== null) extensions.push(council.extensionPath);
    switch (council.status) {
      case "disabled":
        entry.councilStatus = { status: "disabled" };
        break;
      case "unavailable":
        entry.councilStatus = { status: "unavailable", failure: council.failure };
        break;
      case "ready":
        entry.councilStatus = council.snapshot.members.length > 0
          ? { status: "available", memberCount: council.snapshot.members.length }
          : { status: "empty", configWarnings: council.snapshot.configWarnings };
        break;
    }
    entry.planBridgeLoaded = bridgeLoaded.plan;
    entry.nativePlan = nativePlan;
    entry.advisorStatsBridgeLoaded = bridgeLoaded.advisorStats;
    entry.capabilitiesBridgeLoaded = bridgeLoaded.capabilities;
    entry.fleetWakeBridgeLoaded = bridgeLoaded.fleetWake;
    // The bridge listener outlives the process: a relaunch under the same tab
    // reuses the endpoint, so the agent's remembered URL stays valid (#519).
    const cdpUrl = bridgeLoaded.standingGuidance ? await this.browserPanes.ensureEndpoint(record.tabId) : null;
    entry.browserPaneArmed = cdpUrl !== null;
    // The registration commands ride at the tail: like every initialCommand
    // they land before the first turn either way, but the host tool/scheme
    // registration must never precede a bridge arm that could turn first.
    const initialCommands: object[] = [];
    const vaults = this.deps.registry.getSetting("vaultRegistry");
    if (bridgeLoaded.mcpStatus) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-mcp-${randomUUID()}`,
        message: mcpRuntimeStatusMessage(),
      });
    }
    // The vibe bridge arms before the plan command: its restore reads omp's
    // native goal state before re-arming a saved vibe mode, and a plan command
    // must never run against an unrestored mode slot.
    if (bridgeLoaded.vibe) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-vibe-${randomUUID()}`,
        message: vibeArmMessage(),
      });
    }
    if (bridgeLoaded.precise) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-precise-${randomUUID()}`,
        message: preciseArmMessage(),
      });
    }
    if (bridgeLoaded.plan) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-mode-${randomUUID()}`,
        message: planMessage(planMode, this.deps.planFormatOverride ?? this.deps.registry.getSetting("planFormat")),
      });
    } else if (nativePlan && planMode) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-mode-${randomUUID()}`,
        message: "/plan on",
      });
    }
    if (bridgeLoaded.capabilities) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-capabilities-${randomUUID()}`,
        message: capabilitiesMessage(),
      });
    }
    // The pane standing-guidance section is computed inside commandsAtReady so
    // it reads the same resolved host-tool snapshot as the openUi section.
    // The vault project identity (#787, #794): resolved once per rpc launch
    // beside the Knowledge-home resolve — every launch (fresh, resume,
    // relaunch) re-enters here, so a changed remote takes effect on the next
    // launch. Independent of bridgeLoaded.standingGuidance: the vault tools
    // register on registry non-emptiness alone, so a docs-home project can
    // still be handed them.
    if (vaults.vaults.length > 0) {
      const folderProject = this.deps.registry.projects.find(
        (project) => project.path === record.projectCwd,
      );
      const resolveProject = this.deps.vaultProject ?? resolveVaultProject;
      this.vaultProjects.set(
        record.projectCwd,
        // Every chat files under one "Chats" folder (issue #894).
        record.chat
          ? plainVaultProject(CHAT_VAULT_PROJECT_NAME)
          : await resolveProject(
              folderProject?.name ?? path.basename(record.projectCwd),
              record.projectCwd,
            ),
      );
    }
    // The Knowledge home's standing guidance (#766, #768, ADR-0048, ADR-0108),
    // computed once per spawn and delivered through the standing-guidance bridge.
    // With no vault registered the section has nothing to say, so no git runs.
    let knowledgeVaultText: string | null = null;
    if (!record.private && vaults.vaults.length > 0) {
      const homeProject = this.deps.registry.projects.find((project) => project.path === record.projectCwd);
      const resolved = record.chat
        ? chatKnowledgeHome(vaults)
        : await resolveKnowledgeHome(homeProject?.knowledgeHome ?? null, record.projectCwd, vaults);
      entry.knowledgeVaultWrite =
        resolved.kind === "vault" || resolved.kind === "both"
          ? { vault: resolved.vault, both: resolved.kind === "both" }
          : null;
      if (bridgeLoaded.standingGuidance) {
        knowledgeVaultText = knowledgeVaultGuidance({
          write: entry.knowledgeVaultWrite,
          // The enclosing guard is "a vault is registered" (#760): every native session gets the day part.
          dayWriteUp: true,
          voice: this.deps.registry.getSetting("vaultNoteVoice"),
        });
      }
    }
    // The Ask chat's pinned context (#895, ADR-0060). The title goes to omp's
    // header only while unmaterialized: after that the header owns it and a
    // user rename wins. The bridge dedupes the arm against the transcript.
    if (record.askSource !== null) {
      const askTitle = record.cachedTitle?.trim();
      if (record.sessionId === null && askTitle) {
        initialCommands.push({
          type: "set_session_name",
          id: `omp-ui-initial-ask-title-${randomUUID()}`,
          name: askTitle,
        });
      }
      const text = bridgeLoaded.askContext ? await this.askContextFor(record, absLineageDir) : null;
      if (text !== null) {
        initialCommands.push({
          type: "prompt",
          id: `omp-ui-initial-ask-context-${randomUUID()}`,
          message: askContextArmMessage(text),
        });
      }
    }
    // Swarm workers seed cachedTitle at spawn, but omp writes a title to the
    // .jsonl header only on set_session_name; without it, the first disk
    // hydrate overwrites cachedTitle back to null. Sent only while
    // unmaterialized so once materialized the header owns the title and any
    // user rename wins (same rule as Ask chats and Fleet dispatches).
    if (record.swarm != null && record.swarm.role !== "coordinator" && record.sessionId === null) {
      const workerTitle = record.cachedTitle?.trim();
      if (workerTitle) {
        initialCommands.push({
          type: "set_session_name",
          id: `omp-ui-initial-swarm-title-${randomUUID()}`,
          name: workerTitle,
        });
      }
    }
    // The #824 restart carryover (#896, ADR-0060): one hidden message queued
    // for the first turn, after the Ask pin and before any fleet prompt that
    // starts a turn. Delivered once; never re-sent on compaction or /new.
    if (carryoverContext !== null && bridgeLoaded.carryoverContext) {
      if (carryoverContext.length > CARRYOVER_CONTEXT_CHAR_MAX) {
        // The restart channel's codec carries no length cap; the bridge would
        // refuse the arm with a warning toast, so drop it here instead.
        console.warn(
          `[carryover] ${record.tabId}: dropped a ${carryoverContext.length}-character seed over the ${CARRYOVER_CONTEXT_CHAR_MAX} ceiling`,
        );
      } else {
        initialCommands.push({
          type: "prompt",
          id: `omp-ui-initial-carryover-${randomUUID()}`,
          message: carryoverContextArmMessage(carryoverContext),
        });
      }
    }
    // The private-session guard (issue #852): the overlay closed the passive
    // channels at process start; this arm removes the four write tools from
    // the live roster. Derived from the record, so every resume and relaunch
    // re-arms through this same rail.
    if (record.private && bridgeLoaded.privateGuard) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-private-guard-${randomUUID()}`,
        message: privateGuardArmMessage(),
      });
    }
    if (record.routine !== null && record.routine.deniedBuiltins.length > 0 && bridgeLoaded.routineGuard) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-routine-guard-${randomUUID()}`,
        message: routineGuardArmMessage(),
      });
    }
    if (bridgeLoaded.sessionSpend) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-session-spend-${randomUUID()}`,
        message: sessionSpendArmMessage(),
      });
    }
    if (bridgeLoaded.autoresearch) {
      initialCommands.push({
        type: "prompt",
        id: `omp-ui-initial-autoresearch-${randomUUID()}`,
        message: autoresearchArmMessage(),
      });
    }
    // The session's fast-mode tier (issue #719): a fresh spawn replays
    // `priority` through the set_fast_mode object-command and an ultrafast
    // selection through the `/fast ultra` slash prompt — the same
    // initialCommands rail the plan-mode and browser-pane arms ride. A
    // same-value re-set against a resume-restored entry is idempotent.
    if (record.serviceTier !== null) {
      initialCommands.push(
        record.serviceTier === "ultrafast"
          ? { type: "prompt", id: `omp-ui-initial-tier-${randomUUID()}`, message: "/fast ultra" }
          : { type: "set_fast_mode", id: `omp-ui-initial-tier-${randomUUID()}`, enabled: true },
      );
    }
    // Delta negotiation (issue #718): the runtime strips the accumulated
    // message snapshot from message_update frames when it honours this.
    // Riding initialCommands puts it before the first turn on fresh spawn
    // and hibernate-resume alike — the ADR-0043 registration guarantee.
    const registrationIndex = initialCommands.length;
    // The multi-question ask opt-in (#1234): during extension startup omp
    // handles only `extension_ui_response` and this command, so its rail
    // position never matters. A build without it answers success:false and
    // keeps the field-by-field walk — the renderer routes whichever frame
    // arrives, so no version check rides here.
    initialCommands.push(setEventFilterCommand(), setAskDialogCommand());
    // The issue #774 recovery pick: `--model` forces the boot but never
    // rewrites the transcript, so the same initialCommands rail restates the
    // model through `set_model` — the entry it appends is what a later
    // hibernate wake restores from. Skipped when the gate pins the process:
    // the gate owns the model there, exactly as it wins in the opts below.
    if (modelOverride !== undefined && gateSelector(this.gate) === null) {
      const slash = modelOverride.indexOf("/");
      if (slash > 0) {
        initialCommands.push({
          type: "set_model",
          id: `omp-ui-initial-model-${randomUUID()}`,
          provider: modelOverride.slice(0, slash),
          modelId: modelOverride.slice(slash + 1),
        });
      }
    }
    // The fleet dispatch prompt (ADR-0061) rides last, after every arm and
    // registration. The staged artifact IS the not-yet-acknowledged marker:
    // it is unlinked only on omp's success response (onFrame below), so a
    // crash before that re-delivers on resume even when omp had already
    // materialized the session; an acknowledged prompt is never re-sent.
    // The title goes to omp's header only while unmaterialized, exactly the
    // Ask-title rule: after that the header owns it and a user rename wins.
    if (record.fleet !== null) {
      const text = readFleetPrompt(absLineageDir);
      if (text !== null) {
        const title = record.cachedTitle?.trim();
        if (record.sessionId === null && title) {
          initialCommands.push({
            type: "set_session_name",
            id: `omp-ui-fleet-title-${record.fleet.dispatchId}`,
            name: title,
          });
        }
        // ADR-0101: a bound routine's first prompt rides the ADR-0092 grammar —
        // the host mints the refresh for this tab and wraps the staged fleet
        // prompt (refresh block outermost, then the grant). hasPreparedRefreshFor
        // is the durable one-shot guard across respawn/resume; a stale selection
        // between preflight and boot skips the ask and the run proceeds plain.
        let message = text;
        const binding = record.routine?.artifact ?? null;
        if (binding !== null && this.deps.artifacts !== undefined && !this.deps.artifacts.hasPreparedRefreshFor(record.tabId)) {
          try {
            message = this.deps.artifacts.prepareRoutineRefresh({
              tabId: record.tabId,
              ...binding,
              routineName: record.routine!.name,
              promptText: text,
            }).wirePrompt;
          } catch (error) {
            console.warn(`[artifacts] ${record.tabId}: scheduled refresh skipped: ${String(error)}`);
          }
        }
        initialCommands.push({ type: "prompt", id: fleetPromptCommandId(record.fleet.dispatchId), message });
      }
    }
    // Staged fleet wakes (ADR-0069) ride after the fleet prompt; the ledger
    // keeps each until its message_end, so a crash re-arms on the next spawn.
    if (bridgeLoaded.fleetWake) {
      for (const msg of this.deps.fleetWake?.().staged(record.tabId) ?? []) {
        initialCommands.push({ type: "prompt", id: fleetWakeCommandId(msg.card.wakeId), message: fleetWakeArmMessage(msg) });
        entry.fleetWakeSent.add(msg.card.wakeId);
      }
      for (const cmd of this.deps.planReviews?.()?.stagedInitialCommands(record.tabId) ?? []) {
        initialCommands.push(cmd);
        if (typeof cmd.id === "string" && cmd.id.startsWith("omp-ui-plan-review-wake-")) {
          entry.fleetWakeSent.add(cmd.id.slice("omp-ui-plan-review-wake-".length));
        }
      }
    }
    // fleet_send messages not yet acknowledged (#959); followUp queues each
    // behind the fleet prompt's turn.
    for (const msg of readFleetInbox(absLineageDir)) {
      initialCommands.push({ type: "prompt", id: fleetSendCommandId(msg.id), message: msg.text, streamingBehavior: "followUp" });
    }
    // #932: an unreachable pinned endpoint boots the session unpinned and held.
    // The overlay drops only the model; the record keeps it for the next spawn.
    const modelHold = await this.probeModelHold(record, modelOverride);
    entry.modelHold = modelHold;
    // Stateful admission and tool membership resolve at the actual ready/arm
    // rail, after asynchronous overlay/model and warm adoption work.
    if (record.worktree !== null && record.untrusted !== true) {
      await linkProjectOmpDir(record.projectCwd, record.worktree.path);
    }
    const mcpPrefs = mcpSpawnPreferencesFor(this.deps.registry, record.projectCwd, record.chat);
    const configOverlays = await writeRpcOverlays(
      modelHold === null ? record : { ...record, model: null },
      absLineageDir,
      ompPath,
      this.gate,
      this.subagentSpawnConfig(),
      mcpPrefs,
      this.deps.registry.getSetting("chatToolOverrides"),
    );
    entry.launchedMcpDisabledKey = computeMcpDisabledKeyForSpawn(
      record.chat || record.untrusted === true ? null : (record.worktree?.path ?? record.projectCwd),
      mcpPrefs,
      // Same semantics as the overlays `writeRpcOverlays` just wrote (#1688):
      // the cached version read makes this free.
      await readInstalledOmpVersionCached(ompPath),
    );
    if (council.overlayPath !== null) configOverlays.push(council.overlayPath);
    // One-shot watcher (issue #718): when the runtime rejects the delta
    // negotiation — or echoes full mode — the spawn streams full snapshots
    // instead. Silent-by-design fallback, loud once for the logs.
    let eventFilterWarned = false;
    // #843: auto must ride an explicit --thinking boot param: the overlay's
    // defaultThinkingLevel key sits below the model catalog default in omp's
    // resolver and never sets omp's auto flag, so frames would lack
    // configured:"auto" and the reducer would persist the catalog level.
    const autoThinking =
      this.gate.model !== null
        ? this.gate.model.level === "auto"
        : record.thinkingLevel === "auto";
    // The sink set is built once and either handed to a cold RpcClient or
    // swapped into a warm-pool client by `arm()` (issue #908). The answerer
    // goes through the live entry, not a captured `rpc` binding, so one sinks
    // object serves both construction paths.
    const sinks: RpcSinks = {
      onInputFrame: (frame) => {
        // Host traffic is answered on the input-order seam BEFORE delivery:
        // the ownership mark must exist before the renderer's stub can answer
        // (see HostBridge#track). A killed spawn must not answer through its
        // successor's pipe — identity first, same fence as every capture.
        if (this.live.get(record.tabId) !== entry) return;
        this.hostBridge.route(record.tabId, frame, (answer) => entry.rpc?.send(answer));
      },
      onFrame: (frame) => {
        if (isStreamingTextDeltaFrame(frame)) {
          if (this.live.get(record.tabId) !== entry) return;
          this.deliverFrame(record.tabId, frame, entry);
          return;
        }
        if (this.live.get(record.tabId) === entry) this.hostBridge.noteFrame(record.tabId, frame);
        const control = normalizeControlFrame(frame);
        if (this.live.get(record.tabId) === entry) {
          this.hostToolController.observe(entry, frame);
          if (frame.type === "ready") this.hostToolController.ready(entry);
        }
        if (
          !eventFilterWarned &&
          control?.kind === "response" &&
          control.id === EVENT_FILTER_COMMAND_ID
        ) {
          eventFilterWarned = true;
          const data = isObject(control.data) ? control.data : undefined;
          if (control.success !== true || !eventFilterEchoIsDelta(data)) {
            console.warn(
              `[session-manager] ${record.tabId}: runtime kept messageUpdates in full ` +
                `mode (message_update snapshots stay full-size) — delta unsupported`,
            );
          }
        }
        // The dispatched prompt's ack (ADR-0061): success unlinks the staged
        // artifact so no resume re-sends it; a rejection keeps it for the next
        // resume. Not identity-fenced: omp accepted the prompt either way.
        if (
          record.fleet !== null &&
          control?.kind === "response" &&
          control.id === fleetPromptCommandId(record.fleet.dispatchId)
        ) {
          if (control.success === true) consumeFleetPrompt(absLineageDir);
          else console.warn("[fleet] dispatched prompt rejected:", record.tabId);
        }
        // Fleet wake settled (ADR-0069): its message_end, or the bridge's ack
        // that the branch already holds it. Not identity-fenced, as above.
        const wakeId = fleetWakeDeliveredId(frame) ?? fleetWakeAcknowledgedId(control);
        if (wakeId !== null) this.deps.fleetWake?.().delivered(record.tabId, wakeId);
        const prCard = planReviewWakeDeliveredCard(frame);
        const prWakeId = prCard?.wakeId ?? fleetWakeAcknowledgedId(control);
        if (prWakeId !== null) this.deps.planReviews?.()?.onWakeDelivered(record.tabId, prWakeId);
        if (this.live.get(record.tabId) === entry) {
          const observedSessionId = observedFrameSessionId(frame);
          if (observedSessionId !== null) {
            entry.observedSessionId = observedSessionId;
            this.adoptObservedSessionId(record.tabId, observedSessionId);
            this.handleSoloCanvasSessionIdentity(record.tabId, entry, observedSessionId);
          }
        }
        // Track verified branch leaf ID and end/settle participation ONLY when Persistent Agents is enabled.
        if (this.deps.registry.getSetting("persistentAgentsEnabled") === true) {
          // Real omp-ui:tree bridge navigation publishes setStatus("omp-ui:tree", json) with leafId & navigation result.
          if (
            control?.kind === "ext_request" &&
            control.method === "setStatus" &&
            control.frame.statusKey === "omp-ui:tree" &&
            typeof control.frame.statusText === "string"
          ) {
            try {
              const treeSnap = JSON.parse(control.frame.statusText) as Record<string, unknown>;
              const prevLeaf = this.#observedLeafByTab.get(record.tabId) ?? null;
              if (typeof treeSnap.leafId === "string" && treeSnap.leafId.length > 0) {
                this.#observedLeafByTab.set(record.tabId, treeSnap.leafId);
              }
              const nav = isObject(treeSnap.navigation) ? treeSnap.navigation : null;
              const navigated = nav?.status === "ok" || (prevLeaf !== null && typeof treeSnap.leafId === "string" && treeSnap.leafId !== prevLeaf && nav !== null);
              if (navigated && record.sessionId) {
                this.deps.agents?.()?.endSessionParticipation(record.sessionId, "session-tree-navigate");
              }
            } catch { /* malformed tree status ignored */ }
          }
          if (control?.kind === "response" && control.success === true) {
            const data = isObject(control.data) ? control.data : undefined;
            const cmdName = typeof frame.command === "string" ? frame.command : "";
            if (data && typeof data.leafId === "string" && data.leafId.length > 0) {
              this.#observedLeafByTab.set(record.tabId, data.leafId);
            } else if (data && typeof data.currentLeafId === "string" && data.currentLeafId.length > 0) {
              this.#observedLeafByTab.set(record.tabId, data.currentLeafId);
            }
            if (cmdName === "branch" || cmdName === "navigate" || cmdName === "navigate_tree" ||
                cmdName === "new_session" || cmdName === "switch_session") {
              if (record.sessionId) {
                this.deps.agents?.()?.endSessionParticipation(record.sessionId, `session-${cmdName}`);
              }
            }
          }
          // Persistent agent shared advice settled ONLY on matching custom message_end card
          // (verifying exchangeId/sessionId/agentId/hostId) or exact pending bridge ack.
          const deliveredCard = agentAdviceDeliveredCard(frame);
          const deliveredWakeId = deliveredCard?.wakeId ?? null;
          const ackWakeId = deliveredWakeId === null ? fleetWakeAcknowledgedId(control) : null;
          const adviceWakeId = deliveredWakeId ?? ackWakeId;
          if (adviceWakeId !== null) {
            const waiter = this.#agentAdviceWaiters.get(adviceWakeId);
            if (
              waiter &&
              waiter.tabId === record.tabId &&
              (deliveredCard === null ||
                (deliveredCard.exchangeId === waiter.card.exchangeId &&
                  deliveredCard.sessionId === waiter.card.sessionId &&
                  deliveredCard.agentId === waiter.card.agentId &&
                  deliveredCard.hostId === waiter.card.hostId))
            ) {
              this.#agentAdviceWaiters.delete(adviceWakeId);
              waiter.resolve("delivered");
            }
          }
        }
        // A fleet_send prompt's ack (#959): omp answered, so the inbox entry goes either way.
        if (
          control?.kind === "response" &&
          typeof control.id === "string" &&
          control.id.startsWith(FLEET_SEND_COMMAND_PREFIX)
        ) {
          consumeFleetInbox(absLineageDir, control.id.slice(FLEET_SEND_COMMAND_PREFIX.length));
          this.#fleetSendAcks.get(control.id)?.(control.success === true);
          if (control.success !== true) console.warn("[fleet] sent message rejected:", record.tabId);
        }
        // A fleet stop's ack (#1164): omp answers `abort` once the agent is idle.
        if (
          control?.kind === "response" &&
          typeof control.id === "string" &&
          control.id.startsWith(FLEET_STOP_COMMAND_PREFIX)
        ) {
          this.#fleetStopAcks.get(control.id)?.(control.success === true);
        }
        if (control?.kind === "response" && typeof control.id === "string") {
          const pendingAck = this.#rpcCommandAcks.get(control.id);
          if (pendingAck && pendingAck.tabId === record.tabId && this.live.get(record.tabId) === entry) {
            this.#rpcCommandAcks.delete(control.id);
            pendingAck.resolve(
              control.success === true
                ? { ok: true, frame }
                : {
                    ok: false,
                    error:
                      typeof control.error === "string" && control.error.trim().length > 0
                        ? control.error
                        : "OMP rejected the command.",
                  },
            );
          }
        }
        if (
          control !== null &&
          control.kind === "ext_request" &&
          control.method === "setStatus" &&
          control.frame.statusKey === CAPABILITIES_STATUS_KEY
        ) {
          const snapshot = parseCapabilitySnapshot(
            typeof control.frame.statusText === "string" ? control.frame.statusText : undefined,
          );
          // A malformed roster never masquerades as an empty one: drop it and
          // keep the last good snapshot the bridge published.
          if (snapshot === null) return;
          // A killed spawn must not publish into its successor's tab: identity
          // is decided before any capability state is accepted.
          if (this.live.get(record.tabId) !== entry) return;
          entry.capabilities = snapshot;
          this.toolControl.observe(record.tabId, snapshot, entry);
        }
        // §5: claim an HTML plan select BEFORE observers and the client
        // broadcast — no pendingPlan, plan card, dialog, notification, or
        // awaiting-user badge may exist while validation runs. Identity is
        // checked against THIS entry, never a successor's.
        if (
          entry.kind === "rpc-ui" &&
          this.live.get(record.tabId) === entry &&
          this.planPreflight.claimFrame(record.tabId, frame, entry)
        ) {
          return;
        }
        this.deliverFrame(record.tabId, frame, entry);
      },
      onExit: (code) => this.handleExit(record.tabId, entry, code ?? -1),
      onError: (msg) => {
        // A dead spawn never stamps its successor's tab (the same identity
        // fence every other callback here carries; callbacks only fire off
        // the event loop, after this.live.set below).
        if (this.live.get(record.tabId) !== entry) return;
        // Issue #774: a resume whose saved model is gone dies before its
        // first frame; the selector rides to the renderer so the failure
        // surface can offer the model picker.
        const failed = MODEL_RESTORE_RE.exec(msg);
        this.deps.send(CH.onRpcFrame, record.tabId, {
          type: "omp_ui_error",
          message: msg,
          ...(failed !== null ? { failedModel: failed[1] ?? failed[2] } : {}),
        });
      },
    };
    // Adoption gate (issue #908): the planKey already matched at `reserve`;
    // the tree hash re-checked AFTER every overlay/roster write is the
    // authority on whether the parked child's argv+dir still describe THIS
    // spawn. A gate that flipped since reservation or a model override forces
    // a cold boot in the same (already rewritten) dir; the parked child dies
    // either way.
    let adopted: WarmSlot | null = null;
    if (warmHandoff !== null) {
      const slot = warmHandoff.slot;
      let dirMatches: boolean;
      try {
        dirMatches = hashLineageTree(absLineageDir) === slot.dirHash;
      } catch {
        dirMatches = false;
      }
      if (
        council.status !== "unavailable" &&
        !slot.client.dead &&
        dirMatches &&
        gateSelector(this.gate) === null &&
        this.gate.advisorModel === null &&
        record.sessionId === null &&
        modelOverride === undefined
      ) {
        adopted = slot;
        this.deps.breadcrumb?.record("warm-adopt", { tabId: record.tabId });
      } else {
        killWarmClient(slot.client);
        this.deps.breadcrumb?.record("warm-miss", { tabId: record.tabId });
      }
    }
    // Publish before child frames can escape (#907, #1636):
    // - A warm-adopted child replays its parked `ready` synchronously in `arm()`.
    // - A cold fresh child can emit `ready` (~250-420 ms) before a slow
    //   post-spawn `broadcast()` finishes on a large registry (~700-900 ms).
    // Because a joined instance routes tab commands by the owner it learns from
    // `state:changed`, publishing every fresh record before arm/spawn guarantees
    // ownership lands on the WebSocket ahead of any `rpc:frame` for this tab.
    if (adopted !== null || fresh) {
      try {
        await this.deps.broadcast();
      } catch (err) {
        if (adopted !== null) {
          killWarmClient(adopted.client);
          void removeSessionTempDir(adopted.dirName, this.tempBaseDir());
        }
        throw err;
      }
      if (!this.deps.registry.sessions.some((s) => s.tabId === record.tabId)) {
        // Deleted from the published row inside the window: nothing owns the dir.
        if (adopted !== null) {
          killWarmClient(adopted.client);
          void removeSessionTempDir(adopted.dirName, this.tempBaseDir());
        }
        throw new Error(`session ${record.tabId} was deleted while starting`);
      }
      if (adopted !== null && adopted.client.dead) {
        // The parked child died during the await (its inert sinks saw it): boot cold in the same dir.
        this.deps.breadcrumb?.record("warm-miss", { tabId: record.tabId });
        adopted = null;
      }
    }
    if (adopted !== null && supportsSessionTempIsolation(this.platform())) {
      // Guarantee the warm slot's isolated temp dir exists on disk at adoption.
      ensureSessionTempDir(record.lineageDir, this.hostId(), this.tempBaseDir());
    }
    const commandsAtReady = (): object[] => {
      const current = this.deps.registry.sessions.find(session => session.tabId === record.tabId);
      if (current === undefined || this.live.get(record.tabId) !== entry) {
        this.#abandonPreReadyCommands(record.tabId, entry, "session replaced or deleted");
        throw new Error("session was replaced or deleted before protocol readiness");
      }
      const resolved = this.resolveHostToolsFor(current);
      entry.sessionToolAccess = resolved.sessionAccess;
      entry.projectToolAccess = resolved.projectAccess;
      entry.fleetHostToolsRegistered = resolved.fleetEnabled;
      // Consolidated standing guidance (#1655, ADR-0108): all active sections
      // ride one /omp-ui-standing-guidance set {...} command ahead of
      // set_event_filter, set_host_tools, and any fleet prompt.
      let standingGuidanceArm: object | null = null;
      if (bridgeLoaded.standingGuidance) {
        const sections: StandingGuidanceSections = {
          projectScope: this.projectScopeText(current, entry.sessionToolAccess, entry.projectToolAccess),
        };
        if (knowledgeVaultText !== null) sections.knowledgeVault = knowledgeVaultText;
        if (cdpUrl !== null) {
          sections.browserPane = browserPaneStandingGuidance({ renderHtml: resolved.renderHtml, renderUi: resolved.renderUi });
        }
        const openUiText = this.openUiGuidanceText(current, resolved.renderUi, resolved.renderHtml);
        if (openUiText !== null) sections.openUi = openUiText;
        standingGuidanceArm = {
          type: "prompt",
          id: `omp-ui-initial-standing-guidance-${randomUUID()}`,
          message: standingGuidanceSetMessage(sections),
        };
      }
      const commands = [...initialCommands];
      const held = this.heldPrompts.initialCommand(current, entry.modelHold !== null);
      if (held !== null) commands.push(held);
      commands.push(...this.scheduledPrompts.initialCommands(current, entry.modelHold !== null, planMode && (bridgeLoaded.plan || nativePlan)));
      const queuedAfterReap = this.#pendingResumeCommands.get(record.tabId);
      if (queuedAfterReap !== undefined) {
        this.#pendingResumeCommands.delete(record.tabId);
        if (entry.modelHold === null) {
          commands.push(...queuedAfterReap);
        } else {
          for (const deferred of queuedAfterReap) this.holdModelCommand(record.tabId, entry, deferred);
        }
      }
      const artifactsOn =
        this.deps.artifacts !== undefined && this.deps.registry.getSetting("artifactLibraryEnabled");
      const hasQueuedRefresh = commands.some(
        (c) =>
          isObject(c) &&
          MODEL_HOLD_COMMANDS.has(String(c.type)) &&
          typeof c.message === "string" &&
          splitArtifactRefreshContext(c.message).refreshes.length > 0,
      );
      const artifactCapture =
        artifactsOn &&
        (current.routine?.artifact != null ||
          hasQueuedRefresh ||
          (current.routine == null && this.deps.artifacts!.hasPreparedRefreshFor(record.tabId)));
      const tools = this.hostToolController.initial(entry, {
        vault: this.deps.vaultsEnabled !== false && this.deps.registry.getSetting("vaultRegistry").vaults.length > 0,
        renderUi: resolved.renderUi,
        renderHtml: resolved.renderHtml,
        sessions: sessionToolsRegistered(entry.sessionToolAccess),
        projects: projectToolsRegistered(entry.projectToolAccess),
        fleet: entry.fleetHostToolsRegistered,
        device: this.deps.registry.getSetting("deviceAgentAccess") &&
          !isOutsideSenderKind(current.fleet?.requestedBy.kind),
        // Same outside-sender exclusions as the device tool: a webhook, MCP,
        // or routine sender must not change this app's settings (#1168, ADR-0100).
        theme: this.deps.registry.getSetting("themeAgentAccess") && this.deps.themes !== undefined &&
          !isOutsideSenderKind(current.fleet?.requestedBy.kind),
        // Same outside-sender exclusions (#1168, ADR-0100): a webhook, MCP, or
        // routine sender must not make this app file issues against the user's GitHub (ADR-0095).
        issues: this.deps.registry.getSetting("issueAgentAccess") &&
          !isOutsideSenderKind(current.fleet?.requestedBy.kind),
        artifacts: artifactsOn,
        artifactCapture,
        // Agent-authored routines land disabled (ADR-0100 amendment): an agent
        // may author a draft, only the user arms it. Same outside-sender
        // exclusion — a routine run, webhook, or MCP sender never mints routines.
        routines: this.deps.registry.getSetting("routinesEnabled") &&
          !current.untrusted &&
          !isOutsideSenderKind(current.fleet?.requestedBy.kind),
        swarmRole:
          current.swarm?.remoteCoordinator != null
            ? "member"
            : (this.deps.swarm?.()?.hostToolRoleForRecord(current) ?? "none"),
        planReviewRole: this.deps.planReviews?.()?.hostToolRoleForRecord(current) ?? "none",
        // Ephemeral session secrets (ADR-0105): interactive native sessions only.
        secrets: this.deps.registry.getSetting("secretAgentAccess") &&
          !isOutsideSenderKind(current.fleet?.requestedBy.kind) &&
          current.fleet?.requestedBy.kind !== "agent" &&
          !(current.swarm != null && current.swarm.role !== "coordinator") &&
          current.planReview?.role !== "planner",
        // The agent-authoring tools (omp-ui_agents_*): Persistent Agents on,
        // the same outside-sender and sub-session exclusions as the secrets
        // gate, plus private sessions — webhook/MCP/routine senders never mint
        // or edit agents, and a private session never authors one.
        agents: this.deps.registry.getSetting("persistentAgentsEnabled") &&
          isAgentAuthoringSessionEligible(current),
      });
      const hostUriSchemes = setHostUriSchemesCommand("omp-ui-host-uri-1", {
        renderUi: resolved.renderUi,
        artifacts: artifactsOn,
      });
      commands.splice(registrationIndex + 2, 0, tools, hostUriSchemes);
      // Ahead of set_event_filter, the tool registration, and the fleet prompt.
      if (standingGuidanceArm !== null) commands.splice(registrationIndex, 0, standingGuidanceArm);
      for (const command of commands) {
        if (isObject(command) && MODEL_HOLD_COMMANDS.has(String(command.type)) && typeof command.message === "string")
          this.admitArtifactPrompt(record.tabId, command.message);
      }
      // Only after the entire boot rail resolved: RpcClient.#startCommandRail calls
      // #fatal if anything above throws, so the command rail never starts on that
      // path and buffered frames must remain parked rather than be stranded.
      entry.commandRailStarted = true;
      const preReady = entry.preReadyCommands.splice(0);
      if (preReady.length > 0) {
        if (entry.modelHold === null) {
          commands.push(...preReady);
        } else {
          for (const deferred of preReady) this.holdModelCommand(record.tabId, entry, deferred);
        }
      }
      return commands;
    };
    const rpc =
      adopted !== null
        ? adopted.client
        : new RpcClient({
            cwd: record.worktree?.path ?? record.projectCwd,
            lineageDir: absLineageDir,
            ...(record.untrusted === true ? { untrustedProject: true } : {}),
            ompPath,
            resumeSessionId: record.sessionId ?? undefined,
            // The dev/test spawn gate keeps winning over the recovery pick,
            // exactly as it wins over the record everywhere else.
            model: gateSelector(this.gate) ?? modelOverride ?? undefined,
            ...(autoThinking ? { thinking: "auto" } : {}),
            advisor: record.advisor,
            configOverlays,
            // #1094 & #1710: per-session isolated TMPDIR plus the private
            // session's HINDSIGHT_AUTO_RETAIN=false pin. Warm slots already
            // booted under this lineageDir's temp dir (and exclude private).
            childEnv: this.buildSessionChildEnv(record),
            // only — the sanitized base env strips them (finding 9).
            providerEnv: {
              ...providerKeyEnv((envName) => this.deps.providerKeys.rolloutValue(envName)),
              ...(this.#ephemeralProviderEnv.get(record.tabId) ?? {}),
            },
            extensions,
            initialCommands: commandsAtReady,
            onInputFrame: sinks.onInputFrame,
            onFrame: sinks.onFrame,
            onExit: sinks.onExit,
            onError: sinks.onError,
          });
    wireRpc(entry, rpc);
    this.live.set(record.tabId, entry);
    if (swarmMemberId) {
      const staged = this.#pendingSwarmSpawnOpts.get(swarmMemberId);
      staged?.onSpawnRegistered?.(record.tabId, record);
      const cmds = staged?.buildInitialCommands
        ? staged.buildInitialCommands(record.worktree)
        : (staged?.initialCommands ?? []);
      if (cmds.length > 0) {
        const existing = this.#pendingResumeCommands.get(record.tabId) ?? [];
        this.#pendingResumeCommands.set(record.tabId, [...existing, ...cmds]);
      }
    }
    if (
      record.swarm?.remoteCoordinator != null &&
      record.sessionId === null &&
      fresh &&
      typeof remoteSwarmInitialBrief === "string" &&
      remoteSwarmInitialBrief.trim().length > 0 &&
      !(swarmMemberId && this.#pendingSwarmSpawnOpts.has(swarmMemberId))
    ) {
      const existing = this.#pendingResumeCommands.get(record.tabId) ?? [];
      this.#pendingResumeCommands.set(record.tabId, [
        ...existing,
        {
          id: `omp-ui-swarm-brief-${record.swarm.remoteCoordinator.memberId}`,
          type: "prompt",
          message: remoteSwarmInitialBrief,
        },
      ]);
    }
    this.watchModelNotFound(record, entry, rpc);
    this.watcherHub.start(record);
    // Arm LAST: the record is already published (above), and the negotiate,
    // the real command rail, and the replay of every buffered boot frame fire
    // synchronously inside `arm`; each sink fences on
    // `this.live.get(tabId) === entry` plus the wired `entry.rpc`.
    adopted?.client.arm(sinks, commandsAtReady);
    await this.deps.broadcast();
    return { tabId: record.tabId };
  }

  #readCatalog(extraEnv?: Record<string, string>): Promise<ModelCatalogSnapshot> {
    const read = this.deps.readModelCatalog;
    if (read === undefined) return Promise.resolve({ models: [], discovered: false, error: "model catalog unavailable" });
    if (extraEnv !== undefined && Object.keys(extraEnv).length > 0) {
      return read(extraEnv);
    }
    this.#catalogRead ??= read().finally(() => {
      this.#catalogRead = null;
    });
    return this.#catalogRead;
  }

  /** The fleet spawn's record model and level (#956, #1329). Throws the owner's refusal; a user dispatch with nothing requested keeps the project chain without reading the catalog. */
  async #fleetModelChoice(
    spec: FleetSpawnSpec,
    project: ProjectRecord | undefined,
    seedLevel: string | null,
    extraEnv?: Record<string, string>,
  ): Promise<FleetModelChoice> {
    const projectModel = project?.defaultModel ?? project?.lastModel ?? null;
    const requestedModel = spec.model ?? null;
    const preferredModel = spec.preferredModel ?? null;
    const requestedLevel = spec.thinkingLevel ?? null;
    const favoritesFirst = spec.requestedBy.kind === "agent";
    if (!favoritesFirst && requestedModel === null && preferredModel === null && requestedLevel === null) {
      return { model: projectModel, thinkingLevel: seedLevel };
    }
    const result = await resolveFleetModelChoice({
      requestedModel,
      preferredModel,
      requestedLevel,
      favoritesFirst,
      projectModel,
      seedLevel,
      catalog: await this.#readCatalog(extraEnv),
      favorites: this.deps.registry.getFavorites(),
      reachable: async (model) => {
        const resolve = this.deps.resolveModelHold;
        if (resolve === undefined) return true;
        try {
          return (await resolve(model)) === null;
        } catch {
          return true; // the #932 rule: a failed probe boots pinned
        }
      },
    });
    if (!result.ok) throw new Error(result.reason);
    return result.choice;
  }

  /**
   * Resolves a runnable initial model for an interactive `rpc-ui` session carrying
   * forwarded provider keys (`extraEnv`) and/or a top-level `preferredModel`.
   * Falls back to the first reachable catalog model backed by forwarded env keys
   * when no preferred/project model matches, or throws an actionable error if none exists.
   */
  async #interactiveModelChoice(
    preferredModel: string | null,
    project: ProjectRecord | undefined,
    seedLevel: string | null,
    extraEnv?: Record<string, string>,
  ): Promise<FleetModelChoice> {
    const projectModel = project?.defaultModel ?? project?.lastModel ?? null;
    const catalog = await this.#readCatalog(extraEnv);
    const reachable = async (model: string): Promise<boolean> => {
      const resolve = this.deps.resolveModelHold;
      if (resolve === undefined) return true;
      try {
        return (await resolve(model)) === null;
      } catch {
        return true;
      }
    };
    const result = await resolveFleetModelChoice({
      requestedModel: null,
      preferredModel,
      requestedLevel: null,
      favoritesFirst: false,
      projectModel,
      seedLevel,
      catalog,
      favorites: this.deps.registry.getFavorites(),
      reachable,
    });
    if (!result.ok) throw new Error(result.reason);
    if (result.choice.model !== null || extraEnv === undefined) {
      return result.choice;
    }

    if (!catalog.discovered) {
      throw new Error(
        `Could not read the model catalog with forwarded credentials (${catalog.error ?? "unknown error"}).`,
      );
    }
    const forwardedKeys = new Set(Object.keys(extraEnv));
    const forwardedProviders = new Set<string>();
    for (const spec of PROVIDER_KEY_SPECS) {
      if (spec.group !== "models") continue;
      const names = [spec.env, ...(spec.alsoRead ?? [])];
      if (names.some((name) => forwardedKeys.has(name))) {
        forwardedProviders.add(spec.id.toLowerCase());
      }
    }
    for (const row of catalog.models) {
      if (!forwardedProviders.has(row.provider.toLowerCase())) continue;
      const selector = `${row.provider}/${row.id}`;
      if (await reachable(selector)) {
        const efforts = row.thinking?.efforts ?? [];
        const level = seedLevel === "auto" || (seedLevel !== null && efforts.includes(seedLevel)) ? seedLevel : null;
        return { model: selector, thinkingLevel: level };
      }
    }
    const configured = this.deps.providerKeys.configuredProviderIds().filter(
      (id) => !PROVIDER_KEY_SPECS.some((s) => s.group === "search" && s.id === id.toLowerCase()),
    );
    if (configured.length > 0) {
      return result.choice;
    }
    const providerList = [...forwardedProviders].join(", ") || "forwarded credentials";
    throw new Error(
      `No reachable model in this machine's catalog matches the forwarded provider credentials (${providerList}).`,
    );
  }

  /**
   * #932: omp blocks its boot on the pinned model's provider discovery, so a
   * dead endpoint means no fresh session starts at all. Only a fresh, unpinned-
   * by-anything-else, non-fleet spawn is probed: a resume restores its model
   * from the transcript (the overlay cannot unpin it), a gate or recovery pick
   * names its own model, and a fleet spawn's boot prompt would bypass the hold.
   * A fleet spawn's model was already checked for reachability when it was chosen (#956).
   */
  private async probeModelHold(
    record: OwnedSessionRecord,
    modelOverride: string | undefined,
  ): Promise<UnreachableModelHold | null> {
    const resolve = this.deps.resolveModelHold;
    if (
      resolve === undefined ||
      record.model === null ||
      record.sessionId !== null ||
      record.fleet !== null ||
      modelOverride !== undefined ||
      gateSelector(this.gate) !== null
    ) {
      return null;
    }
    try {
      const hold = await resolve(record.model);
      if (hold !== null) {
        console.warn(`[model] ${record.tabId}: ${hold.provider} at ${hold.endpoint} did not answer; booting unpinned and held`);
        this.deps.breadcrumb?.record("model-hold", { tabId: record.tabId, detail: hold.provider });
      }
      return hold;
    } catch (err) {
      console.warn("[model] reachability probe failed; booting pinned:", err);
      return null;
    }
  }

  /**
   * #970: omp ≥ 18.14 resolves a provider-qualified `modelRoles.default` pin
   * only by exact id or alias; a stale pin boots on omp's own fallback and
   * says so once on stderr, before ready. That warning raises the same hold
   * an unreachable endpoint does — prompts refused until the user picks — and
   * omp's `--model` resolver is asked once for its suggestions. Only a spawn
   * whose pin rides the overlay is watched: a `--model` boot (gate, recovery
   * pick) dies instead, and the exit tail reaches the #774 failure surface.
   */
  private watchModelNotFound(record: OwnedSessionRecord, entry: RpcLiveEntry, rpc: RpcClient): void {
    if (entry.modelHold !== null || gateSelector(this.gate) !== null || record.model === null) return;
    rpc.onStderrLine((line) => {
      if (this.live.get(record.tabId) !== entry || entry.modelHold !== null) return;
      const hold = parseModelNotFoundWarning(line);
      if (hold === null) return;
      entry.modelHold = hold;
      console.warn(`[model] ${record.tabId}: omp could not find ${hold.model}; booted on its fallback and held`);
      this.deps.breadcrumb?.record("model-hold", { tabId: record.tabId, detail: "not-found" });
      void this.deps.broadcast();
      if (record.untrusted === true) return;
      const read = this.deps.readModelSelectorError;
      if (read === undefined) return;
      void read(hold.model, record.worktree?.path ?? record.projectCwd).then(
        (message) => {
          if (message === null || entry.modelHold !== hold || this.live.get(record.tabId) !== entry) return;
          entry.modelHold = { ...hold, message };
          void this.deps.broadcast();
        },
        (err: unknown) => console.warn("[model] could not read omp's suggestions:", err),
      );
    });
  }

  /** The live session's model hold (#932); null when not held or not live. */
  modelHold(tabId: string): ModelHold | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.modelHold : null;
  }

  /** Tabs with a first-title shot owner (issue #1090); see `claimFirstTitle`. */
  private readonly firstTitleShots = new Set<string>();
  private readonly soloCanvasGrants = new Map<
    string,
    {
      entry: RpcLiveEntry;
      runtimeKey: string;
      sessionId: string | null;
      level: SoloSketchAccessLevel;
      generation: string;
      seq: number;
    }
  >();
  private soloCanvasSeq = 0;

  /**
   * Atomic first-title ownership (issue #1090): tabs whose first auto-title
   * shot already has an owner. Renderers are independent reducers of the same
   * frames and latch only their own copy, so every first-title dispatch route
   * — early arm, live-voice delegation, assistant-context deferral, turn-end
   * safety net — claims here immediately before spending `/rename`, and only
   * the winner dispatches; the loser's renderer retires silently and the
   * owner's bounded retry ladder carries any decline. Granted only for a
   * real, native, still-untitled session: an absent record (stale tabId), a
   * PTY session (omp titles those itself), or a title any window typed first
   * all refuse rather than hold state. A title landing through omp's own path
   * while the race runs is harmless — every renderer re-reads the record
   * before dispatch and spends nothing on a titled session. Memory-only: an
   * exit or delete releases the slot so a successor gets its own chance, and
   * losing the whole table (main restart) costs at most one idempotent
   * duplicate dispatch, never a title.
   */
  claimFirstTitle(tabId: string): boolean {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record || record.mode !== "rpc-ui") return false;
    const title = record.cachedTitle?.trim();
    if (title !== "" && title !== undefined && title.toLowerCase() !== "new session")
      return false;
    if (this.firstTitleShots.has(tabId)) return false;
    this.firstTitleShots.add(tabId);
    return true;
  }

  releaseCheckoutClaim(tabId: string): void {
    for (const [key, holder] of this.#checkoutClaims) {
      if (holder === tabId) this.#checkoutClaims.delete(key);
    }
  }

  /**
   * Host-serialized checkout reservation for an unprompted Build session.
   * Synchronous check-and-set before any await so two blank Build tabs opened
   * side-by-side cannot both land their first prompt on the shared checkout.
   */
  reserveCheckout(tabId: string): CheckoutReservationResult {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { status: "claimed" };
    if (record.worktree !== null || record.chat || record.agentMode === "plan") {
      return { status: "claimed" };
    }
    const key = canonicalCheckoutKey(record.projectCwd);
    const claimedBy = this.#checkoutClaims.get(key);
    if (claimedBy !== undefined && claimedBy !== tabId) {
      const holderRec = this.deps.registry.sessions.find((s) => s.tabId === claimedBy);
      if (holderRec !== undefined && this.live.has(claimedBy) && holderRec.worktree === null && holderRec.settledAtMs === null && !holderRec.snoozed && holderRec.agentMode !== "plan") {
        return {
          status: "occupied",
          occupantTabId: claimedBy,
          occupantTitle: holderRec.cachedTitle?.trim() || "New session",
        };
      }
      this.#checkoutClaims.delete(key);
    }
    for (const other of this.deps.registry.sessions) {
      if (other.tabId === tabId) continue;
      if (other.worktree !== null || other.chat) continue;
      if (canonicalCheckoutKey(other.projectCwd) !== key) continue;
      if (!this.live.has(other.tabId)) continue;
      if (other.settledAtMs !== null || other.snoozed) continue;
      const occupied =
        this.turns.isRunning(other.tabId) ||
        other.mode === "pty" ||
        (other.mode === "rpc-ui" && other.agentMode === "build" && other.sessionId !== null);
      if (occupied) {
        return {
          status: "occupied",
          occupantTabId: other.tabId,
          occupantTitle: other.cachedTitle?.trim() || "New session",
        };
      }
    }
    this.#checkoutClaims.set(key, tabId);
    return { status: "claimed" };
  }

  private emitWorktreeSetupState(tabId: string, state: WorktreeSetupState | null): void {
    this.deps.send(CH.onWorktreeSetupState, tabId, state);
  }

  private cancelWorktreeSetup(tabId: string): void {
    const active = this.#setupHandles.get(tabId);
    if (active === undefined) return;
    this.#setupHandles.delete(tabId);
    clearTimeout(active.timer);
    active.handle.kill();
  }

  private async applyWorktreeSetupFiles(
    tabId: string,
    projectCwd: string,
    worktreePath: string,
    setup: ProjectWorktreeSetup,
  ): Promise<void> {
    if (setup.copyPaths.length === 0) return;
    this.emitWorktreeSetupState(tabId, { phase: "files", detail: null });
    try {
      await applyWorktreeFiles(projectCwd, worktreePath, setup);
    } catch (err) {
      this.emitWorktreeSetupState(tabId, {
        phase: "failed",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private startWorktreeSetupCommand(tabId: string, worktreePath: string, command: string): void {
    this.cancelWorktreeSetup(tabId);
    this.emitWorktreeSetupState(tabId, { phase: "command", detail: command });
    let tail = "";
    const env = withoutProviderKeys(withoutAppImageRuntime(process.env));
    let handle: FleetShellHandle;
    try {
      handle = launchFleetShell(command, worktreePath, { env }, (_stream, chunk) => {
        tail = (tail + chunk.toString("utf8")).slice(-2048);
      });
    } catch (err) {
      this.emitWorktreeSetupState(tabId, {
        phase: "failed",
        detail: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      handle.kill();
    }, 120_000);
    timer.unref?.();
    const entry = { handle, timer };
    this.#setupHandles.set(tabId, entry);
    void handle.done
      .then(({ exitCode, spawnError }) => {
        if (this.#setupHandles.get(tabId) !== entry) return;
        this.#setupHandles.delete(tabId);
        clearTimeout(timer);
        if (timedOut) {
          this.emitWorktreeSetupState(tabId, {
            phase: "failed",
            detail: "Worktree setup command timed out after 120s",
          });
        } else if (spawnError !== null || exitCode !== 0) {
          const lastLine = tail.trim().split(/\r?\n/).pop()?.trim() ?? "";
          this.emitWorktreeSetupState(tabId, {
            phase: "failed",
            detail: spawnError ?? (lastLine || `Worktree setup exited with code ${exitCode ?? "unknown"}`),
          });
        } else {
          this.emitWorktreeSetupState(tabId, { phase: "done", detail: null });
        }
      })
      .catch((err) => {
        if (this.#setupHandles.get(tabId) !== entry) return;
        this.#setupHandles.delete(tabId);
        clearTimeout(timer);
        this.emitWorktreeSetupState(tabId, {
          phase: "failed",
          detail: err instanceof Error ? err.message : String(err),
        });
      });
  }

  private clearAdviceWaitersForTab(tabId: string): void {
    this.#observedLeafByTab.delete(tabId);
    for (const [wakeId, waiter] of this.#agentAdviceWaiters) {
      if (waiter.tabId === tabId) {
        this.#agentAdviceWaiters.delete(wakeId);
        waiter.resolve("failed");
      }
    }
  }

  /** Resolve a live non-private native session origin for Persistent Agents participation. */
  resolveLiveAgentOrigin(sessionId: string): {
    tabId: string;
    sessionId: string;
    root: string;
    lineage: string;
    processKey: string;
    currentLeaf: string | null;
    privateSession: boolean;
    admissionBlocked: boolean;
    turnRunning: boolean;
    awaitingHuman: boolean;
    pendingPlan: boolean;
    modelHold: boolean;
    planMode: boolean;
    fleetWakeBridgeLoaded: boolean;
    viewed: boolean;
    hasQueuedPrompt: boolean;
    tracksAdmittedPrompts: boolean;
  } | null {
    if (!this.deps.registry.getSetting("persistentAgentsEnabled")) return null;
    const matches = this.deps.registry.sessions.filter((s) => s.sessionId === sessionId);
    if (matches.length !== 1) return null;
    const record = matches[0]!;
    if (record.private || record.mode !== "rpc-ui" || record.settledAtMs !== null) return null;
    const entry = this.live.get(record.tabId);
    if (!entry || entry.kind !== "rpc-ui" || entry.rpc === null) return null;
    const pendingOp = this.pendingOp(record.tabId);
    return {
      tabId: record.tabId,
      sessionId,
      root: this.deps.getSessionsRoot(),
      lineage: record.lineageDir,
      processKey: entry.runtimeKey,
      currentLeaf: this.#observedLeafByTab.get(record.tabId) ?? null,
      privateSession: record.private,
      admissionBlocked: pendingOp !== undefined || entry.modelHold !== null,
      turnRunning: this.turns.isRunning(record.tabId),
      awaitingHuman: this.awaitingHumanAnswer(record.tabId),
      pendingPlan: this.planGates.gate(record.tabId) !== null,
      modelHold: entry.modelHold !== null,
      planMode: record.agentMode === "plan",
      fleetWakeBridgeLoaded: entry.fleetWakeBridgeLoaded,
      viewed: this.viewTracker.isViewed(record.tabId),
      hasQueuedPrompt:
        record.heldPrompt !== null ||
        (this.#pendingResumeCommands.get(record.tabId)?.length ?? 0) > 0,
      tracksAdmittedPrompts: true,
    };
  }

  resolveLiveAgentOriginByTab(tabId: string) {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record || !record.sessionId) return null;
    return this.resolveLiveAgentOrigin(record.sessionId);
  }

  /**
   * Internal owner-only delivery of attributed persistent-agent advice into a live
   * native session. Rejects if busy, held, private, missing bridge, or process changed.
   * Settles on matching custom message_end or bridge already-present status (15s timeout -> unknown).
   */
  async shareAgentAdvice(
    origin: { tabId: string; sessionId: string; processKey: string },
    card: AgentAdviceCard,
    text: string,
  ): Promise<"delivered" | "unknown" | "failed"> {
    if (!this.deps.registry.getSetting("persistentAgentsEnabled")) return "failed";
    const fresh = this.resolveLiveAgentOrigin(origin.sessionId);
    if (!fresh || fresh.tabId !== origin.tabId || fresh.processKey !== origin.processKey) return "failed";
    if (!fresh.fleetWakeBridgeLoaded || fresh.privateSession || fresh.modelHold || fresh.turnRunning ||
        fresh.awaitingHuman || fresh.pendingPlan) {
      return "failed";
    }
    const entry = this.live.get(fresh.tabId);
    if (!entry || entry.kind !== "rpc-ui" || entry.rpc === null) return "failed";
    const wakeId = card.wakeId;
    if (this.#agentAdviceWaiters.has(wakeId)) return "failed";
    const settled = Promise.withResolvers<"delivered" | "unknown" | "failed">();
    this.#agentAdviceWaiters.set(wakeId, { tabId: fresh.tabId, card, resolve: settled.resolve });
    const timer = setTimeout(() => {
      const w = this.#agentAdviceWaiters.get(wakeId);
      if (w) {
        this.#agentAdviceWaiters.delete(wakeId);
        w.resolve("unknown");
      }
    }, 15_000);
    timer.unref?.();
    try {
      entry.rpc.send({
        type: "prompt",
        id: agentAdviceCommandId(wakeId),
        message: agentAdviceArmMessage(text, card),
      });
      return await settled.promise;
    } catch {
      this.#agentAdviceWaiters.delete(wakeId);
      return "failed";
    } finally {
      clearTimeout(timer);
    }
  }

  /** Hands every staged fleet wake to the parent: arms on a live native process, else resumes it (§2.1). */
  flushFleetWakes(tabId: string): void {
    const access = this.deps.fleetWake?.();
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (access === undefined || record === undefined || record.mode !== "rpc-ui") return;
    const staged = access.staged(tabId);
    if (staged.length === 0) return;
    const entry = this.live.get(tabId);
    if (entry !== undefined) {
      if (entry.kind !== "rpc-ui" || entry.rpc === null || !entry.fleetWakeBridgeLoaded || entry.modelHold !== null) return;
      for (const msg of staged) {
        if (entry.fleetWakeSent.has(msg.card.wakeId)) continue;
        entry.fleetWakeSent.add(msg.card.wakeId);
        entry.rpc.send({ type: "prompt", id: fleetWakeCommandId(msg.card.wakeId), message: fleetWakeArmMessage(msg) });
      }
      return;
    }
    if (this.pendingOp(tabId) !== undefined) return;
    const last = this.#wakeResumeAt.get(tabId) ?? 0;
    if (Date.now() - last < 60_000) return;
    this.#wakeResumeAt.set(tabId, Date.now());
    void this.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 }).catch((err) =>
      console.warn(`[fleet-wake] ${tabId}: resume for a staged fleet result failed:`, err),
    );
  }

  /** omp-ui_session_send on the owner (#959): stages in the child's inbox, then prompts it live or resumes it. */
  async fleetSend(req: FleetSendRequest): Promise<FleetSendOutcome> {
    const refused = (reason: string): FleetSendOutcome => ({ status: "refused", reason });
    const record = this.deps.registry.sessions.find((s) => s.fleet?.dispatchId === req.dispatchId);
    if (record === undefined || record.fleet === null)
      return refused(`no session on this machine carries dispatch ${req.dispatchId}`);
    const by = record.fleet.requestedBy;
    if (!fleetRequesterOwns(by, req.requester)) return refused(fleetOwnerRefusal(by, "send to"));
    if (record.mode !== "rpc-ui") return refused("the dispatched session runs in terminal mode");
    const absLineageDir = path.join(this.deps.getSessionsRoot(), record.lineageDir);
    const id = randomUUID();
    const text = fleetSendText(req.message, by.kind);
    const entry = this.live.get(record.tabId);
    if (entry?.kind === "rpc-ui") {
      if (entry.modelHold !== null) return refused(`the session is held: ${modelHoldNotice(entry.modelHold)}`);
      if (this.awaitingHumanAnswer(record.tabId))
        return refused("the session is waiting for the user's answer; only the user can answer it");
      stageFleetInbox(absLineageDir, { id, text, mode: req.mode });
      const cmdId = fleetSendCommandId(id);
      const ack = Promise.withResolvers<boolean | null>();
      this.#fleetSendAcks.set(cmdId, ack.resolve);
      this.rpcSend(record.tabId, {
        type: "prompt",
        id: cmdId,
        message: text,
        streamingBehavior: req.mode === "steer" ? "steer" : "followUp",
      });
      const timer = setTimeout(() => ack.resolve(null), FLEET_COMMAND_ACK_MS);
      const answer = await ack.promise;
      clearTimeout(timer);
      this.#fleetSendAcks.delete(cmdId);
      if (answer === true) return { status: "delivered" };
      if (answer === false) return refused("omp rejected the message");
      return {
        status: "queued",
        detail: "omp has not acknowledged it yet; it is sent again when the session next starts if it never arrived",
      };
    }
    stageFleetInbox(absLineageDir, { id, text, mode: req.mode });
    void this.spawn({ origin: "resume", resumeTabId: record.tabId, cols: 80, rows: 24 }).catch((err) =>
      console.warn(`[fleet] ${record.tabId}: resume for a sent message failed:`, err),
    );
    return { status: "queued", detail: "the session was not running; it is resuming and receives the message first" };
  }

  /**
   * omp-ui_session_finish on the owner (#978): the Finish worktree settle path
   * for a dispatched worktree session whose work already landed. Order: every
   * refusal check while the session is untouched; settle (reap); re-check
   * the git facts, since the process could commit until it died; release the
   * dormant tab (demote, reclaim, no relaunch); then the working branches the
   * agent made inside the checkout, each deleted only when fully in the base.
   * Never merges, pushes, or discards work.
   */
  async fleetFinish(req: FleetFinishRequest): Promise<FleetFinishOutcome> {
    const refused = (reason: string): FleetFinishOutcome => ({ status: "refused", reason });
    const record = this.deps.registry.sessions.find((s) => s.fleet?.dispatchId === req.dispatchId);
    if (record === undefined || record.fleet === null)
      return refused(`no session on this machine carries dispatch ${req.dispatchId}`);
    const by = record.fleet.requestedBy;
    if (!fleetRequesterOwns(by, req.requester)) return refused(fleetOwnerRefusal(by, "finish"));
    const tabId = record.tabId;
    const busy = (): string | null => {
      if (this.pendingOp(tabId)) return "another operation on the session is still running";
      if (this.turns.isRunning(tabId)) return "the session is still working";
      if (this.awaitingHumanAnswer(tabId)) return "the session is waiting for the user's answer; only the user can answer it";
      return null;
    };
    if (record.ephemeralWorkspace != null) {
      const beforeEphemeral = busy();
      if (beforeEphemeral !== null) return refused(beforeEphemeral);
      if (!(await this.settleSession(tabId, { reclaimWorktree: false }))) {
        return refused("the session's process did not stop, so nothing was removed");
      }
      return {
        status: "finished",
        destination: req.landedOn ?? "orchestrator",
        worktreePath: record.ephemeralWorkspace.workspacePath,
        checkoutKept: null,
        branch: record.ephemeralWorkspace.branch,
        branchOutcome: "removed",
        workingBranches: [],
      };
    }
    const wt = record.worktree;
    if (wt === null) return refused("the dispatched session does not run in a worktree; there is nothing to finish");
    const before = busy();
    if (before !== null) return refused(before);
    const first = await this.worktreeOps.landedFinish(record.projectCwd, wt, req.landedOn);
    if (!first.ok) return refused(first.reason);
    const raced = busy();
    if (raced !== null) return refused(raced);

    if (!(await this.settleSession(tabId, { reclaimWorktree: false }))) {
      return refused("the session's process did not stop, so nothing was removed");
    }
    const current = this.deps.registry.sessions.find((s) => s.tabId === tabId)?.worktree;
    if (current?.path !== wt.path) return refused("the session's worktree changed while finishing; nothing was removed");
    const landed = await this.worktreeOps.landedFinish(record.projectCwd, wt, req.landedOn);
    if (!landed.ok) return refused(`the session is settled, but its worktree stays: ${landed.reason}`);

    let release: WorktreeReleaseResult;
    try {
      release = await this.releaseWorktree(tabId, { keepBranch: false, mergedInto: landed.destination });
    } catch (err) {
      return refused(`the session is settled, but its worktree stays: ${err instanceof Error ? err.message : String(err)}`);
    }
    // #1014: a gone checkout has no HEAD reflog to mine for working branches —
    // that history died with the directory — and reclaim reports "removed" for
    // a pruned dir, which would falsely claim we deleted what was already gone.
    const gone = "gone" in landed;
    const workingBranches: FleetFinishWorkingBranch[] = [];
    if (!gone) {
      for (const visited of landed.landing.visited) {
        if (!visited.createdInWorktree) {
          workingBranches.push({ branch: visited.branch, outcome: "not-made-here" });
        } else if (release.checkoutKept !== null) {
          workingBranches.push({ branch: visited.branch, outcome: "not-attempted" });
        } else {
          const removal = await this.worktreeOps.removeMergedBranch(record.projectCwd, visited.branch, landed.destination);
          workingBranches.push({ branch: visited.branch, outcome: removal.kind });
        }
      }
    }
    return {
      status: "finished",
      destination: landed.destination,
      worktreePath: release.worktreePath,
      checkoutKept: gone ? "gone" : release.checkoutKept,
      branch: release.branch,
      branchOutcome: release.branchOutcome,
      workingBranches,
    };
  }

  /**
   * MCP stop_session on the owner (#1164): plain `abort`, the stall watchdog's
   * verb, into the running turn. Never over the user's answer; a session with
   * no running turn answers `idle` without sending anything.
   */
  async fleetStop(req: FleetSessionRequest): Promise<FleetStopOutcome> {
    const refused = (reason: string): FleetStopOutcome => ({ status: "refused", reason });
    const record = this.deps.registry.sessions.find((s) => s.fleet?.dispatchId === req.dispatchId);
    if (record === undefined || record.fleet === null)
      return refused(`no session on this machine carries dispatch ${req.dispatchId}`);
    const by = record.fleet.requestedBy;
    if (!fleetRequesterOwns(by, req.requester)) return refused(fleetOwnerRefusal(by, "stop"));
    const tabId = record.tabId;
    if (this.awaitingHumanAnswer(tabId))
      return refused("the session is waiting for the user's answer; only the user can answer it");
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui" || entry.rpc === null || !this.turns.isRunning(tabId)) return { status: "idle" };
    const cmdId = `${FLEET_STOP_COMMAND_PREFIX}${randomUUID()}`;
    const ack = Promise.withResolvers<boolean | null>();
    this.#fleetStopAcks.set(cmdId, ack.resolve);
    this.rpcSend(tabId, { type: "abort", id: cmdId });
    const timer = setTimeout(() => ack.resolve(null), FLEET_COMMAND_ACK_MS);
    const answer = await ack.promise;
    clearTimeout(timer);
    this.#fleetStopAcks.delete(cmdId);
    if (answer === false) return refused("omp rejected the stop");
    if (answer === null) return { status: "pending" };
    this.deps.send(CH.onRpcFrame, tabId, {
      type: "omp_ui_notice",
      level: "info",
      source: "omp-ui",
      message:
        by.kind === "mcp"
          ? "The MCP client that started this session stopped its turn."
          : "The session that dispatched this work stopped its turn.",
    });
    return { status: "stopped" };
  }

  /**
   * MCP settle_session on the owner (#1165): the sidebar Settle reap
   * (`settleSession`) for a dispatched session, refused mid-turn and over the
   * user's answer so ending work is always an explicit stop first.
   */
  async fleetSettle(req: FleetSessionRequest): Promise<FleetSettleOutcome> {
    const refused = (reason: string): FleetSettleOutcome => ({ status: "refused", reason });
    const record = this.deps.registry.sessions.find((s) => s.fleet?.dispatchId === req.dispatchId);
    if (record === undefined || record.fleet === null)
      return refused(`no session on this machine carries dispatch ${req.dispatchId}`);
    const by = record.fleet.requestedBy;
    if (!fleetRequesterOwns(by, req.requester)) return refused(fleetOwnerRefusal(by, "settle"));
    const tabId = record.tabId;
    if (this.pendingOp(tabId)) return refused("another operation on the session is still running");
    if (this.turns.isRunning(tabId)) return refused("the session is still working; stop it first");
    if (this.awaitingHumanAnswer(tabId))
      return refused("the session is waiting for the user's answer; only the user can answer it");
    if (!(await this.settleSession(tabId))) return refused("the session's process did not stop");
    return { status: "settled" };
  }

  /** Optional outbound frame transformer/observer registered by MainBackend (e.g. Native Multiplayer). */
  private outboundRpcTransform: ((tabId: string, frame: RpcFrame) => RpcFrame) | null = null;
  private readonly internalRpcWaiters = new Map<string, (frame: RpcFrame) => void>();
  private readonly timedOutInternalRpcIds = new Set<string>();

  setOutboundRpcTransform(fn: ((tabId: string, frame: RpcFrame) => RpcFrame) | null): void {
    this.outboundRpcTransform = fn;
  }

  /**
   * Sends one internal RPC command with a generated `id` and resolves with its
   * matching `response` frame (or `null` on timeout / refusal). Consumes the
   * response frame so renderers do not see internal maintenance replies.
   */
  internalRpcRequest(tabId: string, cmd: RpcFrame, timeoutMs = 4000): Promise<RpcFrame | null> {
    const id = `omp-ui-internal-${randomUUID()}`;
    const withId: RpcFrame = { ...cmd, id };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.internalRpcWaiters.delete(id);
        if (this.timedOutInternalRpcIds.size >= 256) {
          const oldest = this.timedOutInternalRpcIds.values().next().value;
          if (oldest !== undefined) this.timedOutInternalRpcIds.delete(oldest);
        }
        this.timedOutInternalRpcIds.add(id);
        resolve(null);
      }, timeoutMs);
      this.internalRpcWaiters.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      const sent = this.rpcSend(tabId, withId);
      if (!sent) {
        clearTimeout(timer);
        this.internalRpcWaiters.delete(id);
        resolve(null);
      }
    });
  }

  /** The observer fan-out + client broadcast tail of `onFrame` (§5.3). */
  private deliverFrame(tabId: string, frame: RpcFrame, entry: LiveEntry): void {
    if (isStreamingTextDeltaFrame(frame)) {
      this.hibernation.onFrame(tabId, frame);
      this.stallWatchdog.onFrame(tabId, frame);
      this.deps.send(CH.onRpcFrame, tabId, frame);
      return;
    }
    if (
      isPlanStatusFrame(frame) &&
      (this.live.get(tabId) !== entry || !this.planGates.acceptsPlanFrame(tabId, frame))
    ) {
      return;
    }
    if (entry.kind === "rpc-ui") {
      const observed = observedFrameModel(frame);
      if (observed !== null) entry.activeModel = observed;
    }
    // #932: a successful pick lifts the hold before the renderer sees the
    // response, so the pick's own record write is no longer suppressed.
    if (entry.kind === "rpc-ui" && entry.modelHold !== null) {
      const control = normalizeControlFrame(frame);
      if (
        control?.kind === "response" &&
        typeof control.id === "string" &&
        entry.modelHoldPicks.delete(control.id) &&
        control.success !== false
      ) {
        entry.modelHold = null;
        entry.modelHoldPicks.clear();
        void this.deps.broadcast();
      }
    }
    if (frame.type === "response" && typeof frame.id === "string") {
      const waiter = this.internalRpcWaiters.get(frame.id);
      if (waiter !== undefined) {
        this.internalRpcWaiters.delete(frame.id);
        waiter(frame);
        return;
      }
      if (this.timedOutInternalRpcIds.delete(frame.id)) {
        // Even a late reply after the waiter timed out is private to main.
        return;
      }
    }
    const before = this.pendingAnswer(tabId);
    const gateBefore = this.planGates.pending(tabId);
    const dialogBefore = this.dialogGates.hasOpen(tabId);
    for (const obs of this.frameObservers) obs.onFrame(tabId, frame, entry);
    this.publishAnswerEdge(tabId, before, gateBefore, dialogBefore);
    const outFrame = this.outboundRpcTransform ? this.outboundRpcTransform(tabId, frame) : frame;
    this.deps.send(CH.onRpcFrame, tabId, outFrame);
  }

  /**
   * The tab's current active `provider/id` model (#1329): prefers the live RPC
   * process's observed model (which tracks mid-session switches even before or
   * without a renderer), falling back to the registry record's model. Strips
   * any `:level` role suffix and returns null if unset or not a valid selector.
   */
  private activeSessionModel(tabId: string): string | null {
    const entry = this.live.get(tabId);
    const liveModel = entry?.kind === "rpc-ui" ? entry.activeModel : null;
    const raw = liveModel ?? this.deps.registry.findSession(tabId)?.model ?? null;
    if (raw === null) return null;
    const parsed = parseModelRole(raw);
    if (parsed === null) return null;
    try {
      return validateFleetModel(parsed.model);
    } catch {
      return null;
    }
  }


  async setSessionAdvisor(
    tabId: string,
    advisor: boolean,
    advisorModel: string | null,
  ): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) return;
      const changed = record.advisor !== advisor || record.advisorModel !== advisorModel;
      this.deps.registry.setSessionAdvisor(tabId, advisor, advisorModel);
      if (!changed) {
        await this.deps.broadcast();
        return;
      }
      const entry = this.live.get(tabId);
      if (!entry) {
        await this.deps.broadcast();
        return;
      }
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        advisor,
        advisorModel,
        cols: 80,
        rows: 24,
      });
    });
  }

  /**
   * Pins a session's approval mode (issue #681, ADR-0038) and relaunches it
   * with `--resume` when live: omp binds `tools.approvalMode` at process
   * start, and the new spawn re-reads the persisted record (whose overlay
   * `writeSessionOverlays` rewrites), so the resume request carries no key.
   */
  async setSessionApprovalMode(tabId: string, mode: ApprovalMode | null): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) return;
      if (record.routine !== null) {
        throw new Error("approval mode is owned by this routine's tool policy");
      }
      const changed = record.approvalMode !== mode;
      this.deps.registry.setSessionApprovalMode(tabId, mode);
      if (!changed) {
        await this.deps.broadcast();
        return;
      }
      const entry = this.live.get(tabId);
      if (!entry) {
        await this.deps.broadcast();
        return;
      }
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
      });
    });
  }

  /**
   * Pins the tier this session's fast selection names (issue #719). No
   * relaunch either way: an off→tier selection replays through the next
   * spawn's initialCommands; tier→off disables live through set_fast_mode
   * in the renderer; a same-spawn tier→tier change rides the next replay.
   */
  async setSessionServiceTier(tabId: string, tier: ServiceTier | null): Promise<void> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return;
    this.deps.registry.setSessionServiceTier(tabId, tier);
    await this.deps.broadcast();
  }

  /** The last capability snapshot a live native tab published; null when none (Routines catalog, ADR-0100). */
  capabilitySnapshot(tabId: string): CapabilitySnapshot | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.capabilities : null;
  }

  /** Canonical disabled-MCP key captured when this live native tab spawned; null when not live (issue #1567). */
  sessionMcpDisabledKey(tabId: string): string | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.launchedMcpDisabledKey : null;
  }

  /**
   * The capabilities viewer's read path (issue #374). Never rejects: the tab's
   * lifecycle maps onto the discriminated result the renderer renders as-is.
   */
  async getSessionCapabilities(
    tabId: string,
  ): Promise<SessionCapabilitiesResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { status: "missing-session" };
    const entry = this.live.get(tabId);
    if (!entry) return { status: "not-live" };
    if (entry.kind === "pty") return { status: "terminal" };
    if (!entry.capabilitiesBridgeLoaded) return { status: "bridge-unavailable" };
    if (entry.capabilities === null) return { status: "starting" };
    return { status: "available", snapshot: entry.capabilities };
  }

  /** The actual process's captured council state; Settings apply only on relaunch. */
  async getSessionCouncilStatus(tabId: string): Promise<SessionCouncilStatus> {
    const record = this.deps.registry.sessions.find((session) => session.tabId === tabId);
    if (!record) return { status: "missing-session" };
    const entry = this.live.get(tabId);
    if (!entry) return { status: "not-live" };
    if (entry.kind === "pty") return { status: "terminal" };
    return entry.councilStatus;
  }

  /**
   * The browser pane's open path (#519): the tab's lifecycle answers the head
   * of the ladder here; the host answers the tail (page creation).
   */
  async browserPaneEnsure(tabId: string): Promise<BrowserPaneEnsureResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { status: "missing-session" };
    const entry = this.live.get(tabId);
    if (!entry) return { status: "not-live" };
    if (entry.kind === "pty") return { status: "terminal" };
    return this.browserPanes.ensure(tabId);
  }
  /** Returns the current live rpc-ui owner identity for Firefox Companion, or null if ineligible. */
  firefoxOwnerForTab(tabId: string): { tabId: string; runtimeKey: string } | null {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record || record.fleet !== null || record.routine !== null) return null;
    const entry = this.live.get(tabId);
    if (!entry || entry.kind !== "rpc-ui") return null;
    return { tabId, runtimeKey: `${entry.record.lineageDir}:${entry.record.launchedAt}` };
  }

  /** Synchronizes the omp-ui_firefox tool on the live rpc-ui process for this owner. */
  async setFirefoxHostTool(owner: { tabId: string; runtimeKey: string }, enabled: boolean): Promise<boolean> {
    const entry = this.live.get(owner.tabId);
    if (!entry || entry.kind !== "rpc-ui") return false;
    if (`${entry.record.lineageDir}:${entry.record.launchedAt}` !== owner.runtimeKey) return false;
    return this.hostToolController.setFirefox(entry, enabled);
  }

  // ── Solo ("You + agent") canvas grants ──────────────────────────────────

  private soloCanvasBlockedReason(tabId: string): string | null {
    if (!this.deps.soloCanvas) return "You + agent canvas is unavailable.";
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return "Session not found.";
    if (record.mode !== "rpc-ui") return "Only native sessions support You + agent canvases.";
    if (record.untrusted) return "Untrusted sessions cannot use You + agent canvases.";
    if (record.movedTo) return "Moved sessions cannot use You + agent canvases.";
    if (record.fleet) return "Delegated sessions cannot use You + agent canvases.";
    if (record.routine) return "Routine sessions cannot use You + agent canvases.";
    if (record.swarm) return "Swarm sessions cannot use You + agent canvases.";
    if (record.planReview) return "Linked planner sessions cannot use You + agent canvases.";
    if (this.deps.soloCanvas.hasSessionAudience(tabId)) {
      return "Turn off Multiplayer sharing for this session before granting agent canvas access.";
    }
    const entry = this.live.get(tabId);
    if (!entry || entry.kind !== "rpc-ui" || !entry.hostToolsReady) {
      return "Start or resume this session before granting agent canvas access.";
    }
    return null;
  }

  private soloCanvasEffectiveLevel(tabId: string, level: SoloSketchAccessLevel): SoloSketchAccessLevel {
    if (level !== "edit") return level;
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    const inPlan = this.planGates.status(tabId)?.enabled ?? record?.agentMode === "plan";
    return inPlan ? "view" : "edit";
  }

  private soloCanvasGenerationFor(tabId: string): string {
    const grant = this.soloCanvasGrants.get(tabId);
    if (grant) return grant.generation;
    const entry = this.live.get(tabId);
    if (entry && entry.kind === "rpc-ui") return `${entry.runtimeKey}:0`;
    return "none:0";
  }

  getSoloCanvasAccess(tabId: string): SoloSketchAccessState {
    const blockedReason = this.soloCanvasBlockedReason(tabId);
    const grant = this.soloCanvasGrants.get(tabId);
    const entry = this.live.get(tabId);
    const liveMatches = grant !== undefined && entry?.kind === "rpc-ui" && grant.entry === entry;
    const level: SoloSketchAccessLevel = !blockedReason && liveMatches ? grant.level : "off";
    const effectiveLevel = this.soloCanvasEffectiveLevel(tabId, level);
    return {
      level,
      effectiveLevel,
      blockedReason,
      generation: this.soloCanvasGenerationFor(tabId),
    };
  }

  checkSoloCanvasGrant(tabId: string, requiresEdit: boolean): SoloCanvasGrantCheck {
    const blocked = this.soloCanvasBlockedReason(tabId);
    if (blocked) return { ok: false, reason: blocked };
    const grant = this.soloCanvasGrants.get(tabId);
    const entry = this.live.get(tabId);
    if (!grant || !entry || entry.kind !== "rpc-ui" || grant.entry !== entry || grant.level === "off") {
      return { ok: false, reason: "Agent canvas access is Off for this session." };
    }
    const effective = this.soloCanvasEffectiveLevel(tabId, grant.level);
    if (requiresEdit && effective !== "edit") {
      return {
        ok: false,
        reason: grant.level === "edit" ? "Canvas editing is disabled in Plan mode (View only)." : "Agent only has View access.",
      };
    }
    return { ok: true, runtimeKey: grant.runtimeKey, generation: grant.generation };
  }

  async setSoloCanvasAccess(
    tabId: string,
    level: SoloSketchAccessLevel,
    expectedGeneration: string,
  ): Promise<SoloSketchAccessState> {
    const currentGen = this.soloCanvasGenerationFor(tabId);
    if (expectedGeneration !== "" && expectedGeneration !== currentGen) {
      return {
        ...this.getSoloCanvasAccess(tabId),
        registered: false,
        error: "Session state changed; please try again.",
      };
    }

    const entry = this.live.get(tabId);
    const current = this.soloCanvasGrants.get(tabId);
    const currentLevel: SoloSketchAccessLevel =
      current && entry?.kind === "rpc-ui" && current.entry === entry ? current.level : "off";

    const rank = (l: SoloSketchAccessLevel) => (l === "off" ? 0 : l === "view" ? 1 : 2);
    const isIncrease = rank(level) > rank(currentLevel);

    if (level !== "off") {
      const blocked = this.soloCanvasBlockedReason(tabId);
      if (blocked) {
        return {
          level: "off",
          effectiveLevel: "off",
          blockedReason: blocked,
          generation: currentGen,
          registered: false,
          error: blocked,
        };
      }
      if (isIncrease && this.turns.isRunning(tabId)) {
        const msg = "Wait for the current turn to finish before increasing agent canvas access.";
        return {
          ...this.getSoloCanvasAccess(tabId),
          registered: false,
          error: msg,
        };
      }
    }

    if (!entry || entry.kind !== "rpc-ui") {
      this.soloCanvasGrants.delete(tabId);
      this.deps.soloCanvas?.onRevoked(tabId);
      const state = this.getSoloCanvasAccess(tabId);
      this.deps.soloCanvas?.onAccessChanged(tabId, state);
      return { ...state, registered: level === "off" };
    }

    this.soloCanvasSeq += 1;
    const nextSeq = this.soloCanvasSeq;
    const nextGen = `${entry.runtimeKey}:${nextSeq}`;
    const effective = this.soloCanvasEffectiveLevel(tabId, level);

    // Decreases / revocation take effect BEFORE awaiting tool roster acknowledgement.
    if (!isIncrease) {
      if (level === "off") {
        this.soloCanvasGrants.delete(tabId);
        this.deps.soloCanvas?.onRevoked(tabId);
      } else {
        this.soloCanvasGrants.set(tabId, {
          entry,
          runtimeKey: entry.runtimeKey,
          sessionId: entry.observedSessionId ?? entry.record.sessionId ?? null,
          level,
          generation: nextGen,
          seq: nextSeq,
        });
      }
      const state = this.getSoloCanvasAccess(tabId);
      this.deps.soloCanvas?.onAccessChanged(tabId, state);
      const ok = await this.hostToolController.setSoloCanvas(entry, effective);
      return { ...this.getSoloCanvasAccess(tabId), registered: ok };
    }

    // Increase: register tools first; only install grant if acknowledged for the same live entry.
    const ok = await this.hostToolController.setSoloCanvas(entry, effective);
    const stillSameEntry = this.live.get(tabId) === entry;
    const stillUnblocked = this.soloCanvasBlockedReason(tabId) === null;
    if (!ok || !stillSameEntry || !stillUnblocked) {
      this.soloCanvasGrants.delete(tabId);
      this.deps.soloCanvas?.onRevoked(tabId);
      if (stillSameEntry) void this.hostToolController.setSoloCanvas(entry, "off");
      const state = this.getSoloCanvasAccess(tabId);
      this.deps.soloCanvas?.onAccessChanged(tabId, state);
      return {
        ...state,
        registered: false,
        error: !stillUnblocked
          ? (state.blockedReason ?? "Access blocked.")
          : "Could not register canvas tools with the session; access remains Off.",
      };
    }

    this.soloCanvasGrants.set(tabId, {
      entry,
      runtimeKey: entry.runtimeKey,
      sessionId: entry.observedSessionId ?? entry.record.sessionId ?? null,
      level: effective,
      generation: nextGen,
      seq: nextSeq,
    });
    const state = this.getSoloCanvasAccess(tabId);
    this.deps.soloCanvas?.onAccessChanged(tabId, state);
    return { ...state, registered: true };
  }

  reconcileSoloCanvasGrants(): void {
    for (const [tabId, grant] of [...this.soloCanvasGrants.entries()]) {
      const blocked = this.soloCanvasBlockedReason(tabId);
      const entry = this.live.get(tabId);
      if (blocked !== null || !entry || entry.kind !== "rpc-ui" || entry !== grant.entry) {
        this.soloCanvasGrants.delete(tabId);
        this.deps.soloCanvas?.onRevoked(tabId);
        if (entry && entry.kind === "rpc-ui" && entry === grant.entry) {
          void this.hostToolController.setSoloCanvas(entry, "off");
        }
        this.deps.soloCanvas?.onAccessChanged(tabId, this.getSoloCanvasAccess(tabId));
        continue;
      }
      const effective = this.soloCanvasEffectiveLevel(tabId, grant.level);
      if (effective !== grant.level) {
        // Plan mode entered: downgrade grant and tool roster immediately; never auto-escalate on exit.
        this.soloCanvasSeq += 1;
        grant.level = effective;
        grant.seq = this.soloCanvasSeq;
        grant.generation = `${entry.runtimeKey}:${grant.seq}`;
        void this.hostToolController.setSoloCanvas(entry, effective);
        this.deps.soloCanvas?.onAccessChanged(tabId, this.getSoloCanvasAccess(tabId));
      }
    }
  }

  private revokeSoloCanvasOnExit(tabId: string, entry: RpcLiveEntry): void {
    const grant = this.soloCanvasGrants.get(tabId);
    if (!grant || grant.entry !== entry) return;
    this.soloCanvasGrants.delete(tabId);
    this.deps.soloCanvas?.onRevoked(tabId);
    this.deps.soloCanvas?.onAccessChanged(tabId, this.getSoloCanvasAccess(tabId));
  }

  private handleSoloCanvasSessionIdentity(tabId: string, entry: RpcLiveEntry, observedSessionId: string): void {
    const grant = this.soloCanvasGrants.get(tabId);
    if (!grant || grant.entry !== entry) return;
    if (grant.sessionId === null) {
      grant.sessionId = observedSessionId;
      return;
    }
    if (grant.sessionId !== observedSessionId) {
      this.soloCanvasGrants.delete(tabId);
      this.deps.soloCanvas?.onRevoked(tabId);
      void this.hostToolController.setSoloCanvas(entry, "off");
      this.deps.soloCanvas?.onAccessChanged(tabId, this.getSoloCanvasAccess(tabId));
    }
  }
  /** The device pane's open path (#1006): the same lifecycle ladder as the browser pane; the host answers the tail. */
  async devicePaneEnsure(tabId: string): Promise<DevicePaneEnsureResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { status: "missing-session" };
    const entry = this.live.get(tabId);
    if (!entry) return { status: "not-live" };
    if (entry.kind === "pty") return { status: "terminal" };
    const { state, inventory } = await this.devicePanes.ensure(tabId);
    return { status: "available", protocolVersion: 2, state, inventory };
  }
  devicePaneAct(tabId: string, action: DevicePaneAction): Promise<DevicePaneState> {
    return this.devicePanes.act(tabId, action);
  }
  devicePaneSubscribe(tabId: string, clientId: string, on: boolean): void {
    this.devicePanes.subscribe(tabId, clientId, on);
  }
  devicePaneInput(tabId: string, event: DevicePaneInputEvent): void {
    this.devicePanes.input(tabId, event);
  }
  devicePaneSetOpen(tabId: string, open: boolean): void {
    this.devicePanes.setOpen(tabId, open);
  }
  devicePaneDiagnostics(): DevicePaneDiagnostics[] {
    return this.devicePanes.diagnostics();
  }

  /**
   * The capabilities viewer's tool toggle (issue #379): one deliberate
   * enable/disable of one registered tool inside one pinned live session. It
   * writes no config, restarts nothing, and prompts the model never — OMP's
   * published snapshot is the only authority on whether it landed.
   *
   * The lifecycle verdicts mirror {@link getSessionCapabilities}, and the
   * identity check is stricter than the read path: `processKey`/`sessionId` are
   * what the viewer saw, so a successor under the same tabId answers `stale`
   * instead of quietly mutating the new process.
   */
  async setSessionToolEnabled(
    tabId: string,
    processKey: string,
    sessionId: string | null,
    name: string,
    enabled: boolean,
  ): Promise<SetSessionToolEnabledResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { status: "missing-session" };
    const entry = this.live.get(tabId);
    if (!entry) return { status: "not-live" };
    if (entry.kind === "pty") return { status: "terminal" };
    if (entry.rpc === null) return { status: "not-live" };
    if (!entry.capabilitiesBridgeLoaded) return { status: "bridge-unavailable" };
    const snapshot = entry.capabilities;
    if (snapshot === null) return { status: "starting" };
    if (snapshot.processKey !== processKey || snapshot.sessionId !== sessionId) {
      return { status: "stale" };
    }
    // Refused outright, never queued: a toggle that fires behind a running
    // turn, an unanswered question, or another operation could land in a state
    // nobody asked about. The same holds for a second concurrent toggle.
    if (this.toolControl.isPending(tabId)) return { status: "busy" };
    if (this.turns.isRunning(tabId)) return { status: "busy" };
    if (this.awaitingHumanAnswer(tabId)) return { status: "busy" };
    if (this.pendingOp(tabId)) return { status: "busy" };

    const request: CapabilityToolMutationRequest = {
      id: randomUUID(),
      processKey: snapshot.processKey,
      sessionId: snapshot.sessionId,
      name,
      enabled,
      expiresAt: Date.now() + TOOL_MUTATION_TTL_MS,
    };
    // The op is registered before the frame leaves and held until the wait
    // settles, so any lifecycle op requested afterwards serializes behind it.
    return this.enqueueOp(
      tabId,
      "tool",
      () =>
        new Promise<SetSessionToolEnabledResult>((resolve) => {
          this.toolControl.track(tabId, request, entry, (result) => {
            // Identity is re-checked on the one success path: OMP's snapshot,
            // not our optimism, is what proves the toggle landed.
            if (result.status === "applied" && this.live.get(tabId) !== entry) {
              resolve({ status: "not-live" });
              return;
            }
            resolve(result);
          });
          this.rpcSend(tabId, {
            type: "prompt",
            id: `omp-ui-capabilities-tool-${randomUUID()}`,
            message: capabilityToolMutationMessage(request),
          });
        }),
    );
  }

  /**
   * Persists and applies this session's capability overrides (issue #1431):
   * `next` REPLACES both members, null clears. Skills → registry + relaunch
   * when live (the approval-mode flow, §1.3); MCP → registry + the live
   * bridge verb (the #379 orchestration), skipped when a relaunch already
   * replaces the process. Dormant sessions just persist.
   */
  async setSessionCapabilityOverrides(
    tabId: string,
    next: SessionCapabilityOverrides | null,
  ): Promise<SetSessionCapabilityOverridesResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { skills: "persisted", mcp: "missing-session" };
    // Diff BEFORE persisting: a retry after a busy MCP verb must not read as
    // "unchanged" (plan §2.5).
    const old = record.capabilityOverrides;
    const oldSkills = old?.skills ?? {};
    const newSkills = next?.skills ?? {};
    const oldMcp = old?.mcpServers ?? {};
    const newMcp = next?.mcpServers ?? {};
    const skillsChanged = !booleanMapEquals(oldSkills, newSkills);
    const mcpChanged = !booleanMapEquals(oldMcp, newMcp);
    if (!skillsChanged && !mcpChanged) {
      return { skills: "persisted", mcp: "not-applied" };
    }
    this.deps.registry.setSessionCapabilityOverrides(tabId, next);
    const entry = this.live.get(tabId);
    // Skills win the process: when the skill half changed and the session is
    // live, a relaunch replaces the process anyway, so the MCP half rides the
    // spawn-time mask (§2.2b) and the live verb is skipped.
    if (skillsChanged) {
      const relaunchResult = (): SetSessionCapabilityOverridesResult =>
        entry
          ? { skills: "relaunching", mcp: mcpChanged ? "skipped-relaunching" : "not-applied" }
          : { skills: "dormant", mcp: mcpChanged ? "skipped-relaunching" : "not-applied" };
      if (!entry) {
        await this.deps.broadcast();
        return relaunchResult();
      }
      await this.deps.broadcast();
      void this.enqueueOp(tabId, "relaunch", async () => {
        const live = this.live.get(tabId);
        if (!live) return;
        await this.relaunch(live, {
          origin: "resume",
          resumeTabId: tabId,
          cols: 80,
          rows: 24,
        });
      }).catch((err: unknown) => {
        console.warn(`[capabilities] tab ${tabId} relaunch for skill overrides failed:`, err);
      });
      return relaunchResult();
    }
    // MCP-only change: persist + broadcast, then the live verb.
    await this.deps.broadcast();
    if (!entry) return { skills: "persisted", mcp: "not-live" };
    if (entry.kind === "pty") return { skills: "persisted", mcp: "terminal" };
    if (entry.rpc === null) return { skills: "persisted", mcp: "not-live" };
    if (!entry.capabilitiesBridgeLoaded) return { skills: "persisted", mcp: "bridge-unavailable" };
    const snapshot = entry.capabilities;
    if (snapshot === null) return { skills: "persisted", mcp: "starting" };
    if (this.toolControl.isPending(tabId)) return { skills: "persisted", mcp: "busy" };
    if (this.turns.isRunning(tabId)) return { skills: "persisted", mcp: "busy" };
    if (this.awaitingHumanAnswer(tabId)) return { skills: "persisted", mcp: "busy" };
    if (this.pendingOp(tabId)) return { skills: "persisted", mcp: "busy" };
    const request: CapabilityOverrideRequest = {
      id: randomUUID(),
      processKey: snapshot.processKey,
      sessionId: snapshot.sessionId,
      mcpServers: { ...newMcp },
      expiresAt: Date.now() + TOOL_MUTATION_TTL_MS,
    };
    return this.enqueueOp(
      tabId,
      "tool",
      () =>
        new Promise<SetSessionCapabilityOverridesResult>((resolve) => {
          // The guards above ran before this op was queued; a turn or another
          // mutation can start in the window between them and this op running
          // (the #379 contract is refuse, never enqueue behind a turn). The
          // op body re-checks at send time — pendingOp is satisfied because
          // this op itself is the one running.
          if (
            this.toolControl.isPending(tabId) ||
            this.turns.isRunning(tabId) ||
            this.awaitingHumanAnswer(tabId)
          ) {
            resolve({ skills: "persisted", mcp: "busy" });
            return;
          }
          this.toolControl.trackOverride(
            tabId,
            request,
            entry,
            (result) => {
              if (result === "applied" && this.live.get(tabId) !== entry) {
                resolve({ skills: "persisted", mcp: "not-live" });
                return;
              }
              resolve({ skills: "persisted", mcp: result });
            },
          );
          this.rpcSend(tabId, {
            type: "prompt",
            id: `omp-ui-capabilities-override-${randomUUID()}`,
            message: capabilityOverrideMessage(request),
          });
        }),
    );
  }

  async restart(tabId: string, carryoverContext?: string): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      const entry = this.live.get(tabId);
      if (!record || !entry) throw new Error("session is not live");
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
        ...(carryoverContext === undefined ? {} : { carryoverContext }),
      });
    });
  }

  async convertToWorktree(
    tabId: string,
    branch: string,
    baseRef: string | null,
    baseBranch: string | null,
    mode: "mint" | "checkout" = "mint",
  ): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) throw new Error(`unknown session tab ${tabId}`);
      if (record.worktree) throw new Error("session already runs in a worktree");
      // Issue #482: same host recomposition as the spawn mint arm — a
      // payload composed before the listing lands gets its base segment
      // and an explicit start point from git's truth here.
      const worktree = await this.worktreeOps.convert(
        tabId,
        record.projectCwd,
        mode === "checkout"
          ? { checkout: { branch } }
          : { mint: { branch, baseRef, baseBranch } },
      );
      const setup =
        record.untrusted === true
          ? null
          : (this.deps.registry.projects.find((p) => p.path === record.projectCwd)?.worktreeSetup ?? null);
      if (setup !== null) {
        await this.applyWorktreeSetupFiles(tabId, record.projectCwd, worktree.path, setup);
      }
      this.releaseCheckoutClaim(tabId);
      const entry = this.live.get(tabId);
      if (!entry) {
        await this.deps.broadcast();
        if (setup?.postCreateCommand) {
          this.startWorktreeSetupCommand(tabId, worktree.path, setup.postCreateCommand);
        }
        return;
      }
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
      });
      if (setup?.postCreateCommand) {
        this.startWorktreeSetupCommand(tabId, worktree.path, setup.postCreateCommand);
      }
    });
  }

  async releaseWorktree(
    tabId: string,
    opts: WorktreeReleaseOptions,
  ): Promise<WorktreeReleaseResult> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) throw new Error(`unknown session tab ${tabId}`);
      if (record.planReview?.role === "planner") {
        throw new Error("Finish the worktree from the linked builder session instead of the nested planner.");
      }
      const wt = record.worktree;
      if (!wt) throw new Error("session does not run in a worktree");
      // Issue #388: a dirty checkout is never force-removed by a return.
      // Merge-only and keep-branch stay available — those paths do not
      // remove the checkout; the dialog's delete offers the loss explicitly.
      await this.worktreeOps.assertClean(record.projectCwd, wt);
      const linkedPlannerId =
        record.planReview?.role === "builder"
          ? planReviewPlannerTabId(this.deps.registry.sessions, tabId)
          : null;
      const linkedPlanner =
        linkedPlannerId !== null
          ? this.deps.registry.sessions.find((s) => s.tabId === linkedPlannerId)
          : undefined;
      const plannerSharesWorktree =
        linkedPlanner?.worktree != null &&
        path.resolve(linkedPlanner.worktree.path) === path.resolve(wt.path);
      if (record.planReview?.role === "builder") {
        await this.deps.planReviews?.()?.closeLinkForTab(tabId);
      }
      if (linkedPlannerId !== null && plannerSharesWorktree) {
        await this.settleSession(linkedPlannerId, {
          reclaimWorktree: false,
          allowPlanReviewPartner: true,
        });
      }
      let cleanup: Pick<WorktreeReleaseResult, "checkoutKept" | "branchOutcome"> = {
        checkoutKept: "failed",
        branchOutcome: "not-attempted",
      };
      const switchTarget = opts.checkoutOnReturn ?? null;
      let checkoutSwitch: WorktreeReleaseResult["checkoutSwitch"] = { kind: "none" };
      const demote = async (): Promise<void> => {
        this.cancelWorktreeSetup(tabId);
        this.killShell(tabId);
        this.deps.registry.updateSession(tabId, { worktree: null, planReview: null });
        if (linkedPlannerId !== null && plannerSharesWorktree) {
          this.deps.registry.updateSession(linkedPlannerId, { worktree: null, planReview: null });
        }
        const excludeTabIds =
          linkedPlannerId !== null && plannerSharesWorktree
            ? new Set([tabId, linkedPlannerId])
            : undefined;
        cleanup = await this.worktreeOps.reclaimOne(record.projectCwd, wt, {
          keepBranch: opts.keepBranch,
          mergedInto: opts.mergedInto,
          ...(opts.requireClean ? { requireClean: true } : {}),
          ...(excludeTabIds ? { excludeTabIds } : {}),
        });
        if (opts.requireClean && cleanup.checkoutKept !== null) {
          this.deps.registry.updateSession(tabId, { worktree: wt });
          if (linkedPlannerId !== null && plannerSharesWorktree) {
            this.deps.registry.updateSession(linkedPlannerId, { worktree: wt });
          }
        }
        // The session's own branch is the one just deleted or kept by the
        // reclaim; switching onto it would be nonsense either way (#431).
        if (switchTarget !== null && switchTarget !== wt.branch) {
          try {
            await this.worktreeOps.checkout(record.projectCwd, switchTarget);
            checkoutSwitch = { kind: "switched", branch: switchTarget };
          } catch (error) {
            checkoutSwitch = {
              kind: "failed",
              branch: switchTarget,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        }
      };
      const entry = this.live.get(tabId);
      if (!entry) {
        await demote();
        await this.deps.broadcast();
      } else {
        await this.relaunch(
          entry,
          {
            origin: "resume",
            resumeTabId: tabId,
            cols: 80,
            rows: 24,
          },
          demote,
        );
      }
      return {
        worktreePath: wt.path,
        branch: wt.branch,
        projectCwd: record.projectCwd,
        ...cleanup,
        checkoutSwitch,
      };
    });
  }

  /** Merges `source` into the owning session's checkout. */
  async syncWorktree(tabId: string, source: string): Promise<WorktreeSyncResult> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) throw new Error(`unknown session tab ${tabId}`);
      if (!record.worktree) throw new Error("session does not run in a worktree");
      return this.worktreeOps.sync(record.projectCwd, record.worktree.path, source);
    });
  }

  /** omp's git-guard saves from the session's checkout, newest first (issue #973). */
  async listDiscardedChanges(tabId: string): Promise<DiscardedChange[]> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) throw new Error(`unknown session tab ${tabId}`);
    if (!record.worktree) throw new Error("session does not run in a worktree");
    return this.worktreeOps.discarded(record.worktree);
  }

  /**
   * Re-applies one guard save into the session's checkout (issue #973),
   * serialised against the tab's other lifecycle ops like a sync.
   */
  async applyDiscardedChange(tabId: string, commit: string): Promise<DiscardedApplyResult> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) throw new Error(`unknown session tab ${tabId}`);
      if (!record.worktree) throw new Error("session does not run in a worktree");
      return this.worktreeOps.applyDiscarded(record.worktree, commit);
    });
  }

  /** Renames the branch under a live worktree without relaunching it. */
  async renameWorktreeBranch(tabId: string, newName: string): Promise<void> {
    const name = newName.trim();
    if (name === "") throw new Error("branch name must not be empty");
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record) throw new Error(`unknown session tab ${tabId}`);
      if (record.planReview?.role === "planner") {
        throw new Error("Rename the worktree branch from the linked builder session.");
      }
      const wt = record.worktree;
      if (!wt) throw new Error("session does not run in a worktree");
      await this.worktreeOps.rename(tabId, wt, name);
      if (record.planReview?.role === "builder") {
        const plannerId = planReviewPlannerTabId(this.deps.registry.sessions, tabId);
        const plannerRec = plannerId
          ? this.deps.registry.sessions.find((s) => s.tabId === plannerId)
          : undefined;
        if (
          plannerRec?.worktree != null &&
          path.resolve(plannerRec.worktree.path) === path.resolve(wt.path)
        ) {
          this.deps.registry.updateSession(plannerRec.tabId, {
            worktree: { ...plannerRec.worktree, branch: name },
          });
        }
      }
      await this.deps.broadcast();
    });
  }

  async ptyPasteImage(tabId: string, image: ImageAttachment): Promise<void> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "pty") throw new Error("session is not running in terminal mode");
    const pty = entry.pty;
    if (base64Bytes(image.data) > MAX_IMAGE_BYTES) {
      throw new Error(`image is over omp's ${MAX_IMAGE_BYTES / (1024 * 1024)} MB input limit`);
    }
    const file = writeImageToScratch(image);
    pty.write(bracketedImagePaste(file));
  }

  /**
   * Materializes PDF Document Attachments on THIS machine — for a joined
   * remote tab the request was routed here by routeByTab, so "this machine"
   * is the remote host (ADR-0044). Returns the scratch paths; the composer
   * composes them into the prompt's attached-documents block.
   */
  async attachDocument(tabId: string, documents: DocumentAttachment[]): Promise<string[]> {
    if (!this.deps.registry.sessions.some((s) => s.tabId === tabId)) {
      throw new Error(`unknown session tab ${tabId}`);
    }
    let batchBytes = 0;
    for (const doc of documents) batchBytes += doc.data === undefined ? 0 : base64Bytes(doc.data);
    if (batchBytes > MAX_DOCUMENT_BATCH_BYTES) {
      throw new Error(
        `attached documents are ${(batchBytes / (1024 * 1024)).toFixed(1)} MB — over the 48 MB batch limit`,
      );
    }
    return documents.map((doc) => resolveDocument(doc));
  }

  /**
   * Writes a native prompt's image to a scratch file on THIS machine — the
   * remote host for a joined tab, routed by routeByTab (issue #993) — and
   * returns the path the routing suffix names.
   */
  async attachImage(tabId: string, image: ImageAttachment): Promise<string> {
    if (!this.deps.registry.sessions.some((s) => s.tabId === tabId)) {
      throw new Error(`unknown session tab ${tabId}`);
    }
    return writeImageAttachment(image);
  }

  /** A stashed draft re-captures a path-only document's bytes here (issue #989). */
  async readDocument(tabId: string, file: string): Promise<string> {
    if (!this.deps.registry.sessions.some((s) => s.tabId === tabId)) {
      throw new Error(`unknown session tab ${tabId}`);
    }
    return readScratchDocument(file);
  }

  /**
   * Reads or existence-checks one session-local file (`local://<value>`) whose
   * root is derived from the owning transcript (#1757). Legacy pre-19 sessions
   * report legacy unless a non-empty resumed `local/` dir exists; no host
   * absolute root crosses to the renderer.
   */
  async readLocalFile(tabId: string, value: string): Promise<LocalFileReadResult> {
    const resolved = await this.resolveLocalRootForTab(tabId);
    if (resolved.status === "missing") return { ok: false, reason: "not-found" };
    if (resolved.status === "legacy") return { ok: false, reason: "legacy" };
    return readLocalFileAtRoot(resolved.root, value);
  }

  async checkLocalFiles(tabId: string, values: readonly string[]): Promise<string[]> {
    const resolved = await this.resolveLocalRootForTab(tabId);
    if (resolved.status !== "ok") return [];
    return checkLocalFilesAtRoot(resolved.root, values);
  }

  /**
   * Read an eval-emitted media output observed by this host (#1991).
   * Strictly requires the current owned live entry and exact tracked tuple,
   * rechecked after I/O. Never honors `editorAllowOutsideProject`.
   */
  async readEvalMedia(
    tabId: string,
    toolCallId: string,
    reportedPath: string,
    forbiddenRoots?: readonly string[],
  ): Promise<EvalMediaReadResult> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") return { ok: false, reason: "unavailable" };
    const runtimeKey = entry.runtimeKey;
    if (!this.evalMedia.hasTrackedPath(tabId, runtimeKey, toolCallId, reportedPath)) {
      return { ok: false, reason: "unavailable" };
    }
    const launchedCwd = entry.launchedCwd;
    if (!launchedCwd) return { ok: false, reason: "unavailable" };

    const result = await readEvalMediaFile(launchedCwd, reportedPath, {
      forbiddenRoots,
    });
    const afterEntry = this.live.get(tabId);
    if (
      afterEntry?.kind !== "rpc-ui" ||
      afterEntry.runtimeKey !== runtimeKey ||
      !this.evalMedia.hasTrackedPath(tabId, runtimeKey, toolCallId, reportedPath)
    ) {
      return { ok: false, reason: "unavailable" };
    }
    return result;
  }

  /** Probe the hosted Stencil media model catalog on demand for the owning tab (#1991). */
  async readMediaCatalog(tabId: string): Promise<MediaCatalogSnapshot> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) throw new Error(`unknown session tab ${tabId}`);
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") {
      return { models: [], discovered: false, error: "Session is not live" };
    }
    const runtimeKey = entry.runtimeKey;
    const ompPath = this.deps.getOmpPath();
    const env = {
      ...withoutProviderKeys(withoutAppImageRuntime(process.env)),
      ...providerKeyEnv((envName) => this.deps.providerKeys.rolloutValue(envName)),
    };
    const result = await probeMediaCatalog({ ompPath, env });
    const afterEntry = this.live.get(tabId);
    if (afterEntry?.kind !== "rpc-ui" || afterEntry.runtimeKey !== runtimeKey) {
      return { models: [], discovered: false, error: "Session changed while reading hosted media catalog" };
    }
    return result;
  }

  private async resolveLocalRootForTab(
    tabId: string,
  ): Promise<{ status: "ok"; root: string } | { status: "missing" } | { status: "legacy" }> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) throw new Error(`unknown session tab ${tabId}`);
    if (record.sessionId === null) return { status: "missing" };
    const loc = await resolveSessionLocation(
      this.deps.getSessionsRoot(),
      this.deps.getArchiveRoot(),
      record.lineageDir,
      record.sessionId,
    );
    if (loc.where === "missing") return { status: "missing" };
    const localRoot = spillRootForTranscript(loc.filePath);
    if (localRoot === "") return { status: "missing" };
    const runtime = await transcriptSpillCapable(loc.filePath);
    if (!runtime.capable) {
      const entries = await fs.promises.readdir(localRoot).catch(() => null);
      if (entries === null || entries.length === 0) return { status: "legacy" };
    }
    return { status: "ok", root: localRoot };
  }

  /**
   * Reads one spill (`local://<id>.log`) of a session's saved transcript back
   * as text (issue #1236). The path is derived here — the transcript resolved
   * fresh from the record (omp gc relocates cold sessions), the spill root its
   * sibling `local/` — never from anything the renderer sends beyond the
   * numeric id. A transcript whose recorded harness versions are all pre-19
   * reports `legacy`: its raw outputs live in the unmigrated `artifact://`
   * store and no path is guessed. Absent files report `missing`.
   */
  async readSpill(tabId: string, spillId: number): Promise<SpillReadResult> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) throw new Error(`unknown session tab ${tabId}`);
    if (record.sessionId === null) return { status: "missing" };
    const loc = await resolveSessionLocation(
      this.deps.getSessionsRoot(),
      this.deps.getArchiveRoot(),
      record.lineageDir,
      record.sessionId,
    );
    if (loc.where === "missing") return { status: "missing" };
    const localRoot = spillRootForTranscript(loc.filePath);
    if (localRoot === "") return { status: "missing" };
    const runtime = await transcriptSpillCapable(loc.filePath);
    if (!runtime.capable) {
      // Only a pre-19 harness writes the sibling `local/` dir, so an empty or
      // absent root confirms the legacy verdict; a resumed-under-19 session
      // whose stale versions crowd the scan window still reads its spills.
      const entries = await fs.promises.readdir(localRoot).catch(() => null);
      if (entries === null || entries.length === 0) return { status: "legacy" };
    }
    return readSpillFile(localRoot, spillId);
  }

  async ptyPasteDocument(tabId: string, document: DocumentAttachment): Promise<void> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "pty") throw new Error("session is not running in terminal mode");
    const pty = entry.pty;
    // One document per paste: same one-anchor-per-paste discipline as images.
    const file = resolveDocument(document);
    pty.write(bracketedImagePaste(file));
  }

  private requireOmpPath(): string {
    const ompPath = this.deps.getOmpPath();
    if (!ompPath) {
      throw new Error(
        "omp binary not found (looked in $OMP_UI_OMP_PATH, PATH, ~/.bun/bin, /usr/local/bin, ~/.local/bin)",
      );
    }
    return ompPath;
  }

  launchShell(
    tabId: string,
    cwd: string,
    cols: number,
    rows: number,
    program: ConsoleProgram = "shell",
  ): void {
    const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    this.shellHost.launch(tabId, cwd, cols, rows, program, rec?.untrusted === true);
  }
  shellWrite(tabId: string, data: string): void {
    this.shellHost.write(tabId, data);
  }
  shellResize(tabId: string, cols: number, rows: number): void {
    this.shellHost.resize(tabId, cols, rows);
  }
  browserPaneSubscribe(tabId: string, clientId: string, on: boolean): void {
    this.browserPanes.subscribe(tabId, clientId, on);
  }
  browserPaneSetDesktopViewer(tabId: string, clientId: string, on: boolean): void {
    this.browserPanes.setDesktopViewer(tabId, clientId, on);
  }
  browserPaneMediaLease(tabId: string, requesterWebContentsId: number): DesktopMediaLease | null {
    return this.browserPanes.mediaLease(tabId, requesterWebContentsId);
  }
  browserPaneResize(tabId: string, width: number, height: number): void {
    this.browserPanes.resize(tabId, width, height);
  }
  browserPaneInput(tabId: string, event: BrowserPaneInputEvent): void {
    this.browserPanes.input(tabId, event);
  }
  browserPaneSetOpen(tabId: string, open: boolean): void {
    this.browserPanes.setOpen(tabId, open);
  }
  browserPaneNavigate(tabId: string, nav: BrowserPaneNavigate): void {
    this.browserPanes.navigate(tabId, nav);
  }
  browserPanePick(tabId: string, x: number, y: number): Promise<BrowserPanePickResult> {
    return this.browserPanes.pick(tabId, x, y);
  }
  browserPaneDiagnostics(): BrowserPaneDiagnostics[] {
    return this.browserPanes.diagnostics();
  }
  vaultCallCounts(): Record<string, Partial<Record<VaultAction, number>>> {
    return this.hostBridge.vaultCallCounts();
  }
  async browserPaneClearData(force: boolean): Promise<BrowserPaneClearDataResult> {
    const openPages = this.browserPanes.livePageCount();
    if (openPages > 0 && !force) return { status: "busy", openPages };
    await this.browserPanes.clearData();
    return { status: "cleared" };
  }
  /** The remote access server's port joins the ports no pane page may reach (#531). */
  setRemoteAccessPort(port: number | null): void {
    this.browserPanes.setRemoteAccessPort(port);
  }

  setManagedSharePort(port: number | null): void {
    this.browserPanes.setManagedSharePort(port);
  }
  ptyWrite(tabId: string, data: string): void {
    const entry = this.live.get(tabId);
    if (!entry) return;
    switch (entry.kind) {
      case "pty":
        // Typed input can flip Collab state (/collab slash commands), so a
        // backed-off collab poll snaps back to its fast cadence (#858).
        this.collab.noteActivity();
        entry.pty.write(data);
        return;
      case "rpc-ui":
        return;
      default:
        unreachableLiveEntry(entry);
    }
  }
  ptyResize(tabId: string, cols: number, rows: number): void {
    const entry = this.live.get(tabId);
    if (!entry) return;
    switch (entry.kind) {
      case "pty":
        entry.pty.resize(cols, rows);
        return;
      case "rpc-ui":
        return;
      default:
        unreachableLiveEntry(entry);
    }
  }

  /** The live session's goal state; omp's runtime in the live child owns it (ADR-0046). */
  goalState(tabId: string): GoalState | null | undefined {
    return this.goals.state(tabId);
  }

  /** The live session's `/loop` state; omp's runtime in the live child owns it (issue #1872). */
  loopState(tabId: string): LoopState | null | undefined {
    return this.loops.state(tabId);
  }

  /** The live session's vibe snapshot, as its own bridge published it (issue #683). */
  vibeSnapshot(tabId: string): VibeSnapshot | undefined {
    return this.vibes.snapshot(tabId);
  }

  /** The live session's autoresearch snapshot, as its own bridge published it (issue #559). */
  autoresearchSnapshot(tabId: string): AutoresearchSnapshot | undefined {
    return this.autoresearch.snapshot(tabId);
  }

  /** The live session's spend snapshot, as its own bridge published it (ADR-0056 / #1279). */
  sessionSpendSnapshot(tabId: string): SessionSpendSnapshot | undefined {
    return this.sessionSpends.snapshot(tabId);
  }

  /** Every live terminal tab's Collab host state (issue #686); `null` is off. */
  collabSnapshots(): CollabTabSnapshot[] {
    return this.collab.snapshots();
  }

  /** Main-window hide/show/minimize/restore fan-out (#858); the collab poll
   * chain stops while hidden and re-arms fast on reveal. */
  noteWindowVisible(visible: boolean): void {
    this.collab.noteWindowVisible(visible);
  }

  collabShare(tabId: string, access: CollabAccess): Promise<void> {
    return this.collab.share(tabId, access);
  }

  collabStop(tabId: string): void {
    this.collab.stop(tabId);
  }

  collabLink(tabId: string, view: boolean): Promise<string> {
    return this.collab.link(tabId, view);
  }
  bridgeAvailability(
    tabId: string,
  ): { plan: boolean; advisorStats: boolean; nativePlan?: boolean } | undefined {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") return undefined;
    return {
      plan: entry.planBridgeLoaded || entry.nativePlan,
      advisorStats: entry.advisorStatsBridgeLoaded,
      ...(entry.nativePlan ? { nativePlan: true } : {}),
    };
  }


  planGate(tabId: string): PlanGate | undefined {
    return this.planGates.gate(tabId);
  }

  planStatus(tabId: string): PlanStatus | undefined {
    return this.planGates.status(tabId);
  }

  /** Stops tracking an interrupted plan (ADR-0033). */
  dismissProposedPlan(tabId: string, planFilePath: string): void {
    this.planGates.dismiss(tabId, planFilePath);
  }


  setViewedTab(clientId: string, tabId: string | null): void {
    const prev = this.viewTracker.setViewedTab(clientId, tabId);
    this.browserPanes.noteViewed(clientId, tabId);
    this.routineLifecycle?.noteViewedChanged?.(prev, tabId);
    if (tabId !== null) {
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (rec && rec.reminderAtMs !== null) {
        this.deps.registry.updateSession(tabId, { reminderAtMs: null });
        this.deps.onSnoozeCleared?.(tabId);
        void this.deps.broadcast();
      }
    }
  }

  noteDesktopClientId(clientId: string): void {
    this.viewTracker.noteDesktopClientId(clientId);
  }

  isViewedInDesktop(tabId: string): boolean {
    return this.viewTracker.isViewedInDesktop(tabId);
  }

  isViewed(tabId: string): boolean {
    return this.viewTracker.isViewed(tabId);
  }

  isStreamStalled(tabId: string): boolean {
    return this.stallWatchdog.isStreamStalled(tabId);
  }

  /** True while the live process sits between agent_start and agent_end. */
  isTurnRunning(tabId: string): boolean {
    return this.turns.isRunning(tabId);
  }

  /**
   * True while the open run is paused with only background work able to wake
   * it (issue #1204): published on the summary as `turnAwaitingAsyncWork`.
   */
  isTurnAwaitingAsyncWork(tabId: string): boolean {
    return this.turns.isAwaitingAsyncWork(tabId);
  }

  /**
   * The human-answer level published on the session summary: true while the
   * tab holds an answer the client could give now — a pending plan gate or an
   * unanswered blocking dialog. This is the guard union MINUS the plan
   * preflight hold: an in-validation proposal may not surface an awaiting
   * badge (§5, plan-preflight.ts), while the guards keep the full union
   * (issue #436).
   */
  pendingAnswer(tabId: string): boolean {
    return (
      this.planGates.pending(tabId) ||
      this.dialogGates.hasOpen(tabId) ||
      this.projectRequests.pending(tabId) ||
      this.secretRequests.pending(tabId)
    );
  }

  /** The open blocking dialogs, in arrival order, for the summary (#555). */
  pendingDialogs(tabId: string): RpcFrame[] {
    return this.dialogGates.openFrames(tabId);
  }

  /** Settles a project request card (#1228, ADR-0099); the held host call does the work. */
  answerProjectRequest(
    tabId: string,
    promptId: string,
    decision: "allow" | "deny",
    parent: string | null,
  ): { ok: true } | { ok: false; reason: string } {
    return this.projectRequests.answer(tabId, promptId, decision === "allow" ? { kind: "allow", parent } : { kind: "deny" });
  }


  /**
   * Answers a first-entry session secret card on the owning desktop app (ADR-0105).
   * Preserves exact secret bytes (never trimmed).
   */
  answerSecretRequestNew(
    tabId: string,
    promptId: string,
    secret: string,
    keep: boolean,
  ): { ok: true } | { ok: false; reason: string } {
    const pending = this.secretRequests.prompt(tabId);
    if (pending === null || pending.promptId !== promptId) {
      return { ok: false, reason: "this request is no longer pending" };
    }
    if (pending.held) {
      return { ok: false, reason: "this request uses an already-held secret" };
    }
    if (secret.length === 0) {
      return { ok: false, reason: "enter a secret value to allow" };
    }
    return this.secretRequests.answer(tabId, promptId, { kind: "allow-new", secret, keep });
  }

  /**
   * Answers an open session-secret card without carrying secret bytes (ADR-0105):
   * denies any open card, or 1-click allows an already-held secret.
   */
  answerSecretRequestHeld(
    tabId: string,
    promptId: string,
    decision: "allow" | "deny",
  ): { ok: true } | { ok: false; reason: string } {
    const pending = this.secretRequests.prompt(tabId);
    if (pending === null || pending.promptId !== promptId) {
      return { ok: false, reason: "this request is no longer pending" };
    }
    if (decision === "deny") {
      return this.secretRequests.answer(tabId, promptId, { kind: "deny" });
    }
    if (!pending.held) {
      return { ok: false, reason: "this request requires entering a new secret on the desktop app" };
    }
    return this.secretRequests.answer(tabId, promptId, { kind: "allow-held" });
  }

  /** Revokes and zeroes one held secret for `tabId`, cancelling any open held-reuse card for it. */
  revokeSessionSecret(tabId: string, name: string): { ok: boolean } {
    const revoked = this.secretStore.revoke(tabId, name);
    const pending = this.secretRequests.prompt(tabId);
    if (pending !== null && pending.held && pending.name === name) {
      this.secretRequests.cancel(tabId, pending.promptId);
    }
    if (revoked) void this.deps.broadcast();
    return { ok: revoked };
  }

  /** Revokes and zeroes every held secret for `tabId`, cancelling any open held-reuse card. */
  revokeAllSessionSecrets(tabId: string): { revoked: number } {
    const revoked = this.secretStore.clearTab(tabId);
    const pending = this.secretRequests.prompt(tabId);
    if (pending !== null && pending.held) {
      this.secretRequests.cancel(tabId, pending.promptId);
    }
    if (revoked > 0) void this.deps.broadcast();
    return { revoked };
  }

  /** Active working directory for `tabId`, or null when the record is absent. */
  sessionCwdForTab(tabId: string): string | null {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (record === undefined) return null;
    return record.worktree?.path ?? record.projectCwd;
  }

  /**
   * Why this tab may not request session secrets, or null when it may (ADR-0105):
   * interactive live native sessions (including private sessions) with the
   * `secretAgentAccess` setting enabled, not in Plan mode, and not unattended
   * (webhook/MCP/routine), agent-dispatched fleet children, or swarm workers.
   */
  secretRequestEligibility(tabId: string): string | null {
    const entry = this.live.get(tabId);
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (entry?.kind !== "rpc-ui" || record === undefined) return "this session is not a live native session";
    if (!this.deps.registry.getSetting("secretAgentAccess")) return "session secrets are disabled in Settings → General";
    if (record.agentMode === "plan") return "Plan mode: session secrets are not available in read-only Plan mode";
    if (isOutsideSenderKind(record.fleet?.requestedBy.kind)) {
      return "unattended webhook, MCP, and routine sessions cannot request secrets";
    }
    if (record.fleet?.requestedBy.kind === "agent") {
      return "agent-dispatched fleet sessions cannot request secrets";
    }
    if (record.swarm != null && record.swarm.role !== "coordinator") {
      return "swarm worker sessions cannot request secrets";
    }
    return null;
  }

  /**
   * Why this tab may not raise a project request, or null when it may
   * (#1228, #1629): a live native session with the session/project tools
   * granted, not private, not in Plan mode. Granted already excludes
   * agent-dispatched and webhook/MCP sessions; a chat is granted.
   */
  projectRequestEligibility(tabId: string): string | null {
    const entry = this.live.get(tabId);
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (entry?.kind !== "rpc-ui" || record === undefined) return "this session is not a live native session";
    if (entry.projectToolAccess !== "granted") return "this session cannot add projects";
    if (record.private) return "private sessions do not add projects";
    if (record.agentMode === "plan") return "Plan mode: describe the project in your plan instead";
    return null;
  }


  private awaitingHumanAnswer(tabId: string): boolean {
    if (this.planGates.pending(tabId)) return true;
    if (this.planPreflight.isHeld(tabId)) return true;
    if (this.projectRequests.pending(tabId)) return true;
    if (this.secretRequests.pending(tabId)) return true;
    return this.dialogGates.hasOpen(tabId);
  }

  /**
   * Publish a pendingAnswer transition through the watcher hub's existing
   * throttle (#434's path). A gate-component transition is skipped: the
   * PlanGateTracker's own direct broadcast already rebuilds the full summary,
   * which carries this field too — one transition, one rebuild.
   */
  private publishAnswerEdge(tabId: string, before: boolean, gateBefore: boolean, dialogBefore: boolean): void {
    const now = this.pendingAnswer(tabId);
    const dialogNow = this.dialogGates.hasOpen(tabId);
    if (now === before && dialogNow === dialogBefore) return;
    if (before && !now) {
      this.deps.swarm?.()?.onHumanAnswerCleared(tabId);
    }
    if ((!before && now) || (now && !dialogBefore && dialogNow)) {
      this.deps.swarm?.()?.onHumanAnswerPending(tabId, dialogNow);
    }
    if (now !== before && this.planGates.pending(tabId) === gateBefore) {
      this.watcherHub.broadcastPatch(false);
    }
  }

  /**
   * Stops the planning source once the implementation session has accepted
   * its plan seed (issue #840). The seed ACK — not spawn, focus, or a verdict
   * — transfers ownership, so this is a forced validated stop of the captured
   * source process through the existing bounded reap (SIGTERM → 3 s →
   * SIGKILL → 2 s), regardless of any live work or the idle-hibernation
   * setting; the ordinary idle policy never applies here. False means the
   * child survived the reap or a successor replaced it: the source stays live
   * and the destination is warned; there is no retry or fallback.
   */
  hibernatePlanSource(sourceTabId: string, implementationTabId: string): Promise<boolean> {
    // Captured before the op chain runs: if a resume replaces the process
    // while this queues, the reap must never touch the successor.
    const captured = this.live.get(sourceTabId);
    return this.enqueueOp(sourceTabId, "hibernate", async () => {
      const source = this.deps.registry.sessions.find((record) => record.tabId === sourceTabId);
      if (source === undefined) throw new Error(`unknown plan source tab ${sourceTabId}`);
      const implementation = this.deps.registry.sessions.find(
        (record) => record.tabId === implementationTabId,
      );
      if (implementation === undefined) {
        throw new Error(`unknown plan implementation tab ${implementationTabId}`);
      }
      if (sourceTabId === implementationTabId) {
        throw new Error("plan source and implementation must be different sessions");
      }
      if (implementation.planImplementationSource?.sourceTabId !== sourceTabId) {
        throw new Error("plan implementation does not belong to the requested source");
      }
      if (source.projectCwd !== implementation.projectCwd) {
        throw new Error("plan source and implementation must belong to the same project");
      }
      if (source.mode !== "rpc-ui" || implementation.mode !== "rpc-ui") {
        throw new Error("plan source and implementation must use rpc-ui mode");
      }
      // The captured process, the live verdict: absent means already dormant
      // (true, and a successor's process is never killed); gone means the
      // handoff's work is over (true); replaced means the destination must
      // know nothing was stopped (false).
      if (captured === undefined) return true;
      const current = this.live.get(sourceTabId);
      if (current !== captured) return current === undefined;
      if (captured.kind !== "rpc-ui") {
        throw new Error(`plan source ${sourceTabId} is not running an rpc-ui process`);
      }
      return this.hibernate(sourceTabId, captured);
    });
  }

  /**
   * Settles a session: the Settle action (issue #980) and a merged finish
   * (issue #924). Same reap discipline as `hibernatePlanSource`: the captured
   * process only, through the existing bounded SIGTERM→SIGKILL window, with
   * no idle-setting or live-work guard consulted. rpc-ui entries reap as
   * hibernation (suppressExit, clean dormant row); PTY entries take the
   * terminate-style reap so the ordinary exit path settles the transcript.
   * A settled session is no longer snoozed, so its row files to Settled
   * instead of staying in Snoozed; a failed reap leaves the snooze alone.
   * Settle also kills the tab's drawer shell, as the removed terminate did:
   * a settled tab keeps no process.
   */
  /** Requests snooze-park hibernation for a live native session (#1323). */
  requestSnoozePark(tabId: string): void {
    this.hibernation.requestSnoozePark(tabId);
  }

  /**
   * Cancels pending snooze-park work for `tabId` and waits out any serialized
   * hibernate op already in flight (#1323). Called when a session leaves
   * Snoozed (manual unsnooze, Pin, snooze expiry) so a queued or probing park
   * aborts before SIGTERM ever leaves, and an already-reaping park finishes
   * cleanly before the caller proceeds.
   */
  async cancelSnoozePark(tabId: string): Promise<void> {
    this.hibernation.cancelSnoozePark(tabId);
    const pending = this.pendingOp(tabId);
    if (pending?.kind === "hibernate") {
      await pending.chain;
    }
  }

  async settleSession(
    tabId: string,
    opts: { reclaimWorktree?: boolean; allowActiveSwarm?: boolean; allowPlanReviewPartner?: boolean } = {},
  ): Promise<boolean> {
    if (!opts.allowActiveSwarm) {
      const activeMember = this.deps.swarm?.()?.isActiveMember(tabId) ?? null;
      if (activeMember !== null) {
        throw new Error(
          activeMember.role === "coordinator"
            ? "Stop the active swarm before settling the coordinator session."
            : `Retire @${activeMember.handle} or stop the swarm before settling this member session.`,
        );
      }
    }
    const settleRecord = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!opts.allowPlanReviewPartner && settleRecord?.planReview?.role === "planner") {
      const builder = this.deps.registry.sessions.find(
        (s) => s.tabId === settleRecord.planReview!.partnerTabId,
      );
      if (builder?.planReview?.linkId === settleRecord.planReview.linkId) {
        throw new Error("Settle the linked builder session instead of its nested planner.");
      }
    }
    if (settleRecord?.planReview?.role === "builder") {
      await this.deps.planReviews?.()?.closeLinkForTab(tabId);
      const plannerId = planReviewPlannerTabId(this.deps.registry.sessions, tabId);
      if (plannerId !== null) {
        await this.settleSession(plannerId, {
          reclaimWorktree: false,
          allowPlanReviewPartner: true,
        });
        this.deps.registry.updateSession(plannerId, { planReview: null });
      }
      this.deps.registry.updateSession(tabId, { planReview: null });
    }
    this.killShell(tabId);
    this.clearAdviceWaitersForTab(tabId);
    if (settleRecord?.sessionId) {
      this.deps.agents?.()?.endSessionParticipation(settleRecord.sessionId, "settled");
    }
    // Captured before the chain runs: if a resume replaces the process while
    // this queues, the reap must never touch the successor. Absent means
    // already dormant — nothing to reap, and that is a settled session, unless
    // a resume landed ahead of us in the queue.
    const captured = this.live.get(tabId);
    return this.enqueueOp(tabId, "settle", async () => {
      let settled: boolean;
      if (captured === undefined) {
        settled = !this.live.has(tabId);
      } else {
        const current = this.live.get(tabId);
        if (current !== captured) {
          settled = current === undefined;
        } else if (current.kind === "rpc-ui") {
          settled = await this.hibernate(tabId, current, "settle");
        } else {
          // PTY: the terminate-style reap minus its own enqueueOp (we already hold the chain).
          this.deps.breadcrumb?.record("session-terminate", { tabId });
          await this.escalateOnTerminate(tabId, current);
          settled = this.live.get(tabId) !== current;
        }
      }
      if (!settled) return false;
      const clearedSecrets = this.secretStore.clearTab(tabId);
      this.#ephemeralProviderEnv.delete(tabId);
      this.releaseCheckoutClaim(tabId);
      this.cancelWorktreeSetup(tabId);
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (rec) {
        let changed = false;
        if (rec.settledAtMs === null || rec.snoozed === true || rec.reminderAtMs !== null) {
          const clearedSnooze = rec.snoozed || rec.snoozedUntilMs !== null || rec.reminderAtMs !== null;
          this.deps.registry.updateSession(tabId, {
            settledAtMs: rec.settledAtMs ?? Date.now(),
            snoozed: false,
            snoozedUntilMs: null,
            reminderAtMs: null,
          });
          if (clearedSnooze) this.deps.onSnoozeCleared?.(tabId);
          changed = true;
        }
        if (!this.isTempLineageRetained(rec.lineageDir)) {
          const removed = await removeSessionTempDir(rec.lineageDir, this.tempBaseDir());
          if (!removed) {
            console.warn("[sessions] session temp dir cleanup failed on settle; the periodic sweep retries");
          }
        }
        if (rec.ephemeralWorkspace != null && !rec.ephemeralWorkspace.cleanedAt && this.deps.getFleetWorkspacesRoot) {
          try {
            await removeFleetWorkspaceDir(this.deps.getFleetWorkspacesRoot(), rec.ephemeralWorkspace.workspacePath);
            this.deps.registry.updateSession(tabId, {
              ephemeralWorkspace: { ...rec.ephemeralWorkspace, cleanedAt: new Date().toISOString() },
            });
            changed = true;
          } catch (err) {
            console.warn("[sessions] ephemeral workspace cleanup failed; the boot sweep retries:", err);
          }
        }
        // Silently reclaim an unshared clean worktree that is empty (0 ahead) or
        // whose linked pull requests are all merged (issue #1408). Skipped when
        // fleetFinish settles before running its own landedFinish reflog inspection
        // and branch cleanup.
        if (opts.reclaimWorktree !== false && rec.worktree !== null && rec.movedTo == null) {
          if (await this.tryReclaimWorktreeOnSettle(tabId, rec)) {
            changed = true;
          }
        }
        if (changed || clearedSecrets > 0) void this.deps.broadcast();
      } else if (clearedSecrets > 0) {
        void this.deps.broadcast();
      }
      return true;
    });
  }

  /**
   * Quietly reclaims a clean merged-PR worktree for a dormant session — the
   * settled stamp is NOT required (reclaim is a condition, not an event: the
   * poller retries every poll for stuck records, and an unsettled dormant
   * session whose PRs are all merged keeps only a stale checkout to lose; its
   * transcript, links, and record remain). ADR-0079 protects settle/reap of
   * live sessions, which this never does. Serialized on the per-tab settle
   * queue so a concurrent Resume never races with checkout removal.
   */
  async reclaimMergedWorktree(tabId: string): Promise<boolean> {
    return this.enqueueOp(tabId, "settle", async () => {
      if (this.live.has(tabId)) return false;
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (rec === undefined || rec.snoozed || rec.worktree === null || rec.movedTo != null) {
        return false;
      }
      const reclaimed = await this.tryReclaimWorktreeOnSettle(tabId, rec);
      if (reclaimed) void this.deps.broadcast();
      return reclaimed;
    });
  }

  private async tryReclaimWorktreeOnSettle(tabId: string, rec: OwnedSessionRecord): Promise<boolean> {
    const wt = rec.worktree;
    if (wt === null || rec.movedTo != null) return false;
    // The per-tab op queue serializes this tab's ops only; a *different* tab
    // sharing this checkout can Resume on its own queue mid-reclaim. The
    // checkout-scoped mutex holds for the whole operation, and references and
    // liveness are re-read inside the hold (change 6).
    return this.withCheckoutMutex(wt.path, async () => {
      if (this.live.has(tabId)) return false;
      const current = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (current === undefined) return false;
      const wtNow = current.worktree;
      if (wtNow === null || wtNow.path !== wt.path || current.movedTo != null) return false;
      // Every record referencing this checkout is a sharer; the reclaim is
      // licensed only when none of them is live, and all are excluded from the
      // survivor check so the removal can proceed for the shared checkout.
      // Paths resolve on both sides: stored paths come from the same mint
      // code, but the comparison must agree with the pointer-nulling loop.
      const sharers = this.deps.registry.sessions.filter(
        (s) => s.worktree !== null && path.resolve(s.worktree.path) === path.resolve(wtNow.path),
      );
      if (sharers.some((s) => this.live.has(s.tabId))) return false;
      const exclusions = new Set(sharers.map((s) => s.tabId));
      let extra: Parameters<WorktreeOps["reclaimOne"]>[2];
      if (await isEmptyCleanWorktree(current.projectCwd, wtNow)) {
        extra = { requireClean: true, excludeTabIds: exclusions };
      } else {
        const plan = await planMergedWorktreeReclaim(current.projectCwd, wtNow, current.pullRequests);
        if (!plan.reclaim) return false;
        extra = {
          requireClean: true,
          excludeTabIds: exclusions,
          keepBranch: !plan.deleteBranch,
          ...(plan.deleteBranch ? { mergedCommits: plan.mergedCommits } : {}),
        };
      }
      const cleanup = await this.worktreeOps.reclaimOne(current.projectCwd, wtNow, extra);
      if (cleanup.checkoutKept !== null) return false;
      // Null only records that still reference the removed path at write time
      // (mirrors reclaimCheckouts' survivor-snapshot cascade).
      for (const s of this.deps.registry.sessions) {
        if (s.worktree !== null && path.resolve(s.worktree.path) === path.resolve(wtNow.path)) {
          this.deps.registry.updateSession(s.tabId, { worktree: null });
        }
      }
      return true;
    });
  }

  private async hibernate(
    tabId: string,
    entry: LiveEntry,
    intent: "settle" | "park" = "settle",
  ): Promise<boolean> {
    // Park is only valid while the record is still snoozed: recheck right
    // before sending SIGTERM so a concurrent unsnooze/pin/prompt/expiry can
    // never kill an active process (#1323).
    const parkRec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    const canPark =
      parkRec?.snoozed === true ||
      (parkRec?.swarm != null && parkRec.swarm.role !== "coordinator");
    if (intent === "park" && !canPark) {
      return false;
    }
    if (intent === "park") this.killShell(tabId);
    entry.suppressExit = true;
    if (await this.reapWithEscalation(entry)) {
      // The page goes with the process; the last URL is what a resume restores.
      this.browserPanes.dispose(tabId);
      this.devicePanes.dispose(tabId);
      void this.deps.firefox?.revoke({ tabId, runtimeKey: "" }, "session_ended");
      this.deps.send(CH.onSessionHibernated, tabId);
      this.deps.breadcrumb?.record("session-hibernate", { tabId });
      if (intent === "settle") {
        const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
        if (rec && (rec.settledAtMs === null || rec.reminderAtMs !== null)) {
          this.deps.registry.updateSession(tabId, {
            settledAtMs: rec.settledAtMs ?? Date.now(),
            reminderAtMs: null,
          });
        }
      }
      void this.deps.broadcast();
      return this.live.get(tabId) !== entry;
    }
    entry.suppressExit = false;
    console.warn(`[sessions] ${tabId}: hibernation kill ignored by child; leaving it live`);
    return false;
  }
  private refuseArtifactPrompt(tabId: string, cmd: RpcFrame, error: unknown): void {
    const frame: RpcFrame = {type: "response", id: cmd.id, command: cmd.type, success: false,
      error: error instanceof Error ? error.message : String(error)};
    const entry = this.live.get(tabId);
    if (entry?.kind === "rpc-ui") this.deliverFrame(tabId, frame, entry);
    else this.deps.send(CH.onRpcFrame, tabId, frame);
  }

  /**
   * Untrusted client-originated RPC send (renderer IPC & remote WebSocket clients).
   * Structurally refuses any internal `/omp-ui-fleet-wake` bridge command (regardless of
   * command ID) while allowing ordinary prose (including text mentioning `omp-ui:agent-advice`).
   * Trusted main-process subsystems (SwarmManager, PlanReviewManager, FleetWake) call `rpcSend` directly.
   */
  clientRpcSend(tabId: string, cmd: RpcFrame): boolean {
    if (cmd.reviewSelection !== undefined) {
      this.refuseArtifactPrompt(tabId, cmd, new Error("Review unavailable"));
      return false;
    }
    if (cmd.reviewGuard !== undefined) {
      const entry = this.live.get(tabId);
      const guard = cmd.reviewGuard;
      const binding = isObject(guard) ? guard.binding : null;
      const record = this.deps.registry.findSession(tabId);
      if (cmd.type !== "prompt" || !isObject(guard) || typeof guard.requireApproval !== "boolean" ||
          !isObject(binding) || typeof binding.runtimeKey !== "string" ||
          typeof binding.sessionId !== "string" || typeof binding.root !== "string" ||
          entry?.kind !== "rpc-ui" || !entry.commandRailStarted || entry.runtimeKey !== binding.runtimeKey ||
          !this.reviewBindingCurrent(tabId, {
            runtimeKey: binding.runtimeKey, sessionId: binding.sessionId, root: binding.root,
          }) ||
          (guard.requireApproval && (!record?.approvalMode || record.approvalMode === "yolo"))) {
        this.refuseArtifactPrompt(tabId, cmd, new Error("Review unavailable"));
        return false;
      }
      cmd = { ...cmd };
      delete cmd.reviewGuard;
    }
    if (typeof cmd.message === "string") {
      const trimmed = cmd.message.trimStart();
      if (
        trimmed === FLEET_WAKE_COMMAND_PREFIX ||
        trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX} `) ||
        trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX}\t`) ||
        trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX}\n`) ||
        trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX}\r`)
      ) {
        this.refuseArtifactPrompt(tabId, cmd, new Error("Internal wake bridge commands are not callable from client RPC."));
        return false;
      }
    }
    const dispatched = this.rpcSend(tabId, cmd);
    // Notify Persistent Agents ONLY when rpcSend actually dispatched the prompt (not refused/dropped).
    if (
      dispatched &&
      this.deps.registry.getSetting("persistentAgentsEnabled") === true &&
      (cmd.type === "prompt" || cmd.type === "steer" || cmd.type === "follow_up") &&
      typeof cmd.message === "string"
    ) {
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (rec?.sessionId && !rec.private) {
        this.deps.agents?.()?.onAdmittedClientPrompt?.(rec.sessionId, tabId, cmd.message, typeof cmd.id === "string" ? cmd.id : null);
      }
    }
    return dispatched;
  }

  /**
   * Called when a session's privacy flag changes to private, or when Persistent Agents is disabled.
   * Immediately clears tracked leaf state and purges/settles pending advice waiters for that session.
   */
  onSessionPrivacyChanged(tabId: string, isPrivate: boolean): void {
    if (!isPrivate) return;
    this.#observedLeafByTab.delete(tabId);
    this.clearAdviceWaitersForTab(tabId);
    // A private session never authors agents: drop any staged draft too.
    this.agentProposals.forget(tabId);
    const sid = this.deps.registry.sessions.find((s) => s.tabId === tabId)?.sessionId;
    if (sid) this.deps.agents?.()?.purgeSessionParticipation(sid);
  }

  clearAgentTracking(): void {
    this.#observedLeafByTab.clear();
    for (const [wakeId, waiter] of this.#agentAdviceWaiters) {
      this.#agentAdviceWaiters.delete(wakeId);
      waiter.resolve("failed");
    }
  }

  /** Stage one tab's agent create proposal draft (RAM only; dies with the app). */
  stageAgentProposal(tabId: string, draft: AgentProposalDraft): void {
    this.agentProposals.stage(tabId, draft);
  }

  /** Drop one tab's staged draft (dialog cancel or consume). */
  forgetAgentProposal(tabId: string): void {
    this.agentProposals.forget(tabId);
  }

  rpcSend(tabId: string, cmd: RpcFrame): boolean {
    // Even for internal rpcSend callers, refuse forged agent-advice wake commands unless sent via shareAgentAdvice
    // (which registers an active pending #agentAdviceWaiters entry for that exact wakeId and tabId).
    if (typeof cmd.message === "string") {
      const trimmed = cmd.message.trimStart();
      if (trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX} `)) {
        const rest = trimmed.slice(FLEET_WAKE_COMMAND_PREFIX.length).trimStart();
        if (rest.startsWith("deliver ")) {
          try {
            const payload = JSON.parse(rest.slice("deliver ".length)) as Record<string, unknown>;
            if (payload && payload.customType === AGENT_ADVICE_CUSTOM_TYPE) {
              const card = isObject(payload.card) ? payload.card : null;
              const wakeId = card && typeof card.wakeId === "string" ? card.wakeId : null;
              const waiter = wakeId ? this.#agentAdviceWaiters.get(wakeId) : undefined;
              if (!waiter || waiter.tabId !== tabId) {
                this.refuseArtifactPrompt(tabId, cmd, new Error("Unverified agent advice wake command rejected."));
                return false;
              }
            }
          } catch {
            // Malformed deliver JSON is handled downstream by the bridge
          }
        }
      }
    }
    if (MODEL_HOLD_COMMANDS.has(String(cmd.type)) && typeof cmd.message === "string") {
      try { this.admitArtifactPrompt(tabId, cmd.message, false); }
      catch (error) {
        this.refuseArtifactPrompt(tabId, cmd, error);
        return false;
      }
    }
    if (this.deps.swarm?.()?.preventsModeTransition(tabId) === true) {
      const msg = typeof cmd.message === "string" ? cmd.message.trim() : "";
      const isBlockedModeCmd =
        cmd.type === "goal" ||
        /^\/(plan|vibe|goal|omp-ui-plan|omp-ui-vibe)(\s|$)/i.test(msg);
      if (isBlockedModeCmd) {
        this.refuseArtifactPrompt(
          tabId,
          cmd,
          new Error("Stop or close the active swarm before entering Plan, Vibe, or Goal mode."),
        );
        return false;
      }
    }
    if (this.deps.planReviews?.()?.preventsModeTransition(tabId) === true) {
      const msg = typeof cmd.message === "string" ? cmd.message.trim() : "";
      // Planner lock is off-only on the native driver: `/plan off` exits, so
      // it passes; bare/on/task enter. On the extension path `/plan` is not a
      // native command, so the whole family stays blocked (ADR-0007).
      const liveEntry = this.live.get(tabId);
      const nativePlan = liveEntry?.kind === "rpc-ui" && liveEntry.nativePlan;
      const isBlockedModeCmd =
        cmd.type === "goal" ||
        (nativePlan
          ? /^\/(?:plan(?!\s+off(?:\s|$))|vibe|goal|swarm|omp-ui-plan\s+off|omp-ui-vibe)(\s|$)/i.test(msg)
          : /^\/(plan|vibe|goal|swarm|omp-ui-plan\s+off|omp-ui-vibe)(\s|$)/i.test(msg));
      if (isBlockedModeCmd) {
        this.refuseArtifactPrompt(
          tabId,
          cmd,
          new Error("Linked plan review keeps this planner read-only in Plan mode while active."),
        );
        return false;
      }
    }
    // §6: a response aimed at a frame main holds, or at a PENDING HTML gate,
    // is consumed here — only the acknowledged answer path may settle those.
    // Markdown gates and all other extension traffic pass through unchanged.
    const control = normalizeControlFrame(cmd);
    // #688: a host result for a request main already owns (answered,
    // cancelled, or watchdog-settled) is consumed here — the renderer's
    // fallback stub must never double-answer omp.
    if (
      (cmd.type === "host_tool_result" || cmd.type === "host_uri_result") &&
      typeof cmd.id === "string" &&
      this.hostBridge.answeredIds(tabId).has(cmd.id)
    ) {
      return false;
    }
    if (control !== null && control.kind === "ext_response" && typeof control.id === "string") {
      if (this.planPreflight.holdsFrame(tabId, control.id)) return false;
      const gate = this.planGates.gate(tabId);
      if (
        gate?.pending !== null &&
        gate !== undefined &&
        gate.pending.frameId === control.id &&
        (isHtmlPlanPath(gate.pending.planFilePath) || gate.pending.native === true)
      ) {
        return false;
      }
    }
    const wasAwaitingHuman = this.awaitingHumanAnswer(tabId);
    const before = this.pendingAnswer(tabId);
    const gateBefore = this.planGates.pending(tabId);
    const dialogBefore = this.dialogGates.hasOpen(tabId);
    for (const obs of this.frameObservers) obs.onSend?.(tabId, cmd);
    if (wasAwaitingHuman && !this.awaitingHumanAnswer(tabId))
      this.stallWatchdog.humanAnswered(tabId);
    this.publishAnswerEdge(tabId, before, gateBefore, dialogBefore);
    if (cmd.type === "set_session_name" && typeof cmd.name === "string") {
      this.deps.swarm?.()?.onCoordinatorTitleChanged(tabId, cmd.name);
    }
    const entry = this.live.get(tabId);
    if (!entry) return false;
    switch (entry.kind) {
      case "rpc-ui": {
        if (entry.modelHold !== null && this.holdModelCommand(tabId, entry, cmd)) return false;
        if (entry.rpc === null) return false;
        const serialized = serializeRpcCommand(cmd);
        if (!serialized.ok) {
          this.refuseArtifactPrompt(tabId, cmd, new Error(serialized.error));
          return false;
        }
        const isPlanToggle =
          entry.nativePlan &&
          typeof cmd.message === "string" &&
          (cmd.message.trim() === "/plan on" || cmd.message.trim() === "/plan off");
        const isTurnCommand =
          MODEL_HOLD_COMMANDS.has(String(cmd.type)) &&
          !(typeof cmd.message === "string" && cmd.message.startsWith("/omp-ui-")) &&
          !isPlanToggle;
        const isSwarmWakeCommand =
          MODEL_HOLD_COMMANDS.has(String(cmd.type)) &&
          typeof cmd.message === "string" &&
          cmd.message.startsWith(FLEET_WAKE_COMMAND_PREFIX);
        if ((isTurnCommand || isSwarmWakeCommand) && !entry.rpc.dead && !entry.commandRailStarted) {
          if (entry.preReadyCommands.length >= MAX_PRE_READY_COMMANDS) {
            entry.preReadyCommands.shift();
            if (!entry.preReadyOverflowWarned) {
              entry.preReadyOverflowWarned = true;
              this.deps.mainLog?.(
                `rpcSend: pre-ready command buffer overflow for ${tabId} (cap ${MAX_PRE_READY_COMMANDS}, dropping oldest)`,
              );
            }
          }
          entry.preReadyCommands.push(cmd);
          return true;
        }
        const hasRefreshPayload =
          MODEL_HOLD_COMMANDS.has(String(cmd.type)) &&
          typeof cmd.message === "string" &&
          splitArtifactRefreshContext(cmd.message).refreshes.length > 0;
        if (MODEL_HOLD_COMMANDS.has(String(cmd.type)) && typeof cmd.message === "string") {
          try { this.admitArtifactPrompt(tabId, cmd.message); }
          catch (error) { this.refuseArtifactPrompt(tabId, cmd, error); return false; }
        }
        if (isTurnCommand) {
          const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
          if (rec && (rec.snoozed || rec.snoozedUntilMs !== null || rec.reminderAtMs !== null)) {
            this.deps.registry.updateSession(tabId, { snoozed: false, snoozedUntilMs: null, reminderAtMs: null });
            this.hibernation.cancelSnoozePark(tabId);
            this.deps.onSnoozeCleared?.(tabId);
            void this.deps.broadcast();
          }
        }
        if (isTurnCommand && !(typeof cmd.id === "string" && cmd.id.startsWith("omp-ui-plan-review-wake-"))) {
          const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
          if (rec?.planReview?.role === "builder") {
            this.deps.planReviews?.()?.onHumanBuilderPrompt(tabId);
          }
        }
        // If a snooze-park (or idle hibernate / warm-park) already sent SIGTERM, the old
        // process is dying (rpc.dead === true) and would silently drop this
        // turn or swarm-wake command. Queue a resume behind the in-flight reap and deliver
        // the command on the replacement process's ready rail (#1323).
        if ((isTurnCommand || isSwarmWakeCommand) && entry.rpc.dead && this.pendingOp(tabId)?.kind === "hibernate") {
          const queued = this.#pendingResumeCommands.get(tabId) ?? [];
          queued.push(cmd);
          this.#pendingResumeCommands.set(tabId, queued);
          void this.spawn({ origin: "resume", resumeTabId: tabId, cols: 80, rows: 24 }).catch(
            (err: unknown) => {
              const pending = this.#pendingResumeCommands.get(tabId);
              if (pending !== undefined) {
                const idx = pending.indexOf(cmd);
                if (idx !== -1) pending.splice(idx, 1);
                if (pending.length === 0) this.#pendingResumeCommands.delete(tabId);
              }
              this.refuseArtifactPrompt(tabId, cmd, err);
            },
          );
          return true;
        }
        if (hasRefreshPayload && entry.hostToolOptions?.artifactCapture !== true) {
          void this.hostToolController.setArtifactCapture(entry, true).then((ok) => {
            if (this.live.get(tabId) !== entry || entry.rpc === null || entry.rpc.dead) return;
            if (!ok) {
              this.refuseArtifactPrompt(tabId, cmd, new Error("Artifact capture host tool registration failed"));
              return;
            }
            entry.rpc.send(cmd);
          });
          return true;
        }
        entry.rpc.send(cmd);
        return true;
      }
      case "pty":
        return false;
      default:
        return unreachableLiveEntry(entry);
    }
  }

  /**
   * #932: while held, a turn-starting command would run on whatever model omp
   * fell back to, so it is answered here with a refusal instead of reaching
   * the child. Hidden bridge commands (`/omp-ui-*`) still pass. A `set_model`
   * passes and is remembered: its success lifts the hold. True = consumed.
   */
  private holdModelCommand(tabId: string, entry: RpcLiveEntry, cmd: RpcFrame): boolean {
    if (cmd.type === "set_model") {
      if (typeof cmd.id === "string") entry.modelHoldPicks.add(cmd.id);
      return false;
    }
    if (!MODEL_HOLD_COMMANDS.has(String(cmd.type))) return false;
    if (typeof cmd.message === "string" && cmd.message.startsWith("/omp-ui-")) return false;
    if (entry.nativePlan && typeof cmd.message === "string" && (cmd.message.trim() === "/plan on" || cmd.message.trim() === "/plan off")) return false;
    const hold = entry.modelHold!;
    this.deps.send(CH.onRpcFrame, tabId, {
      type: "response",
      id: cmd.id,
      command: cmd.type,
      success: false,
      error: modelHoldNotice(hold),
    });
    return true;
  }

  /**
   * The acknowledged answer for a plan-review gate (§6). The only path that
   * may settle an HTML gate: verifies the live entry, the gate identity, and
   * — for `execute` — that the artifact still hashes to the validated
   * snapshot (refine and dismiss also skip the hash verification). The settle
   * reservation is atomic before the read, so two clients cannot both execute.
   */
  async answerPlanReview(
    tabId: string,
    frameId: string,
    verdict: PlanReviewVerdict,
    sourceHash: string | null,
  ): Promise<PlanAnswerResult> {
    const entry = this.live.get(tabId);
    if (entry === undefined || entry.kind !== "rpc-ui") {
      return { status: "rejected", reason: "unavailable" };
    }
    const pending = this.planGates.gate(tabId)?.pending ?? null;
    if (pending === null || pending.frameId !== frameId) {
      return { status: "rejected", reason: "stale" };
    }
    if (pending.native === true) {
      this.settlePlanGateToChild(tabId, entry, frameId, nativePlanResponseFor(verdict));
      return { status: "accepted" };
    }
    const html = isHtmlPlanPath(pending.planFilePath);
    if (!html || (verdict !== PLAN_EXECUTE && verdict !== PLAN_EXECUTE_LINKED)) {
      // Markdown keeps un-gated semantics; refine and dismiss need the gate
      // identity but NOT unchanged disk bytes.
      this.settlePlanGateToChild(tabId, entry, frameId, { value: verdict });
      return { status: "accepted" };
    }
    if (pending.sourceHash === undefined || sourceHash !== pending.sourceHash) {
      return { status: "rejected", reason: "stale" };
    }
    if (this.planAnswerReservations.has(tabId)) {
      return { status: "rejected", reason: "stale" };
    }
    this.planAnswerReservations.add(tabId);
    try {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      const absPath = pending.planAbsPath;
      if (record === undefined || absPath === null) {
        return { status: "rejected", reason: "unavailable" };
      }
      const root = path.resolve(this.deps.getSessionsRoot(), record.lineageDir);
      const read = await readConfinedPlanFile(root, absPath);
      if (!read.ok || read.sourceHash !== pending.sourceHash) {
        // Changed bytes under review: no implementation starts; the agent
        // hears SOURCE_CHANGED, the clients see an invalidated settlement.
        this.planGates.invalidateGate(tabId);
        this.planPreflight.sendSourceChanged(entry, frameId, pending.planFilePath);
        this.planPreflight.clearSnapshot(tabId);
        return { status: "rejected", reason: "source-changed" };
      }
      this.settlePlanGateToChild(tabId, entry, frameId, { value: verdict });
      return { status: "accepted" };
    } finally {
      this.planAnswerReservations.delete(tabId);
    }
  }

  /** While an HTML gate is pending, plan reads answer from the snapshot (§5.4). */
  planSnapshotFor(tabId: string, absPath: string): { text: string; sourceHash: string } | null {
    return this.planPreflight.snapshotFor(tabId, absPath);
  }

  /**
   * The generation-bound private settle path (§5.7): outgoing observer
   * bookkeeping, snapshot clear, then send to exactly the verified entry —
   * never through the generic `rpcSend`.
   */
  private settlePlanGateToChild(
    tabId: string,
    entry: LiveEntry,
    frameId: string,
    payload: { value: string } | { cancelled: true },
  ): void {
    const cmd: RpcFrame = { type: "extension_ui_response", id: frameId, ...payload };
    const wasAwaitingHuman = this.awaitingHumanAnswer(tabId);
    const before = this.pendingAnswer(tabId);
    const gateBefore = this.planGates.pending(tabId);
    const dialogBefore = this.dialogGates.hasOpen(tabId);
    for (const obs of this.frameObservers) obs.onSend?.(tabId, cmd);
    if (wasAwaitingHuman && !this.awaitingHumanAnswer(tabId)) {
      this.stallWatchdog.humanAnswered(tabId);
    }
    this.publishAnswerEdge(tabId, before, gateBefore, dialogBefore);
    this.planPreflight.clearSnapshot(tabId);
    if (entry.kind === "rpc-ui") entry.rpc?.send(cmd);
  }

  killShell(tabId: string): void {
    this.shellHost.kill(tabId);
  }

  async deleteSession(
    tabId: string,
    cascade: boolean,
    opts?: { requireCleanWorktree?: boolean },
  ): Promise<DeleteSessionResult> {
    const targetRecord = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (targetRecord?.planReview?.role === "planner") {
      const builder = this.deps.registry.sessions.find(
        (s) => s.tabId === targetRecord.planReview!.partnerTabId,
      );
      if (builder?.planReview?.linkId === targetRecord.planReview.linkId) {
        throw new Error("Delete the linked builder session instead of its nested planner.");
      }
    }
    const linkedPlannerId = planReviewPlannerTabId(this.deps.registry.sessions, tabId);
    const ids = [
      ...new Set([
        tabId,
        ...(linkedPlannerId ? [linkedPlannerId] : []),
        ...(cascade ? planHandoffDescendants(this.deps.registry.sessions, tabId) : []),
      ]),
    ];
    const requireClean = opts?.requireCleanWorktree === true;
    const checkouts = ids.flatMap((id) => {
      const record = this.deps.registry.sessions.find((session) => session.tabId === id);
      return record?.worktree
        ? [{ projectCwd: record.projectCwd, worktree: record.worktree, ...(requireClean ? { requireClean: true } : {}) }]
        : [];
    });
    // Capture sessionIds BEFORE deleteInner removes their registry records.
    const deletedSessionIds = ids.map((id) => this.deps.registry.sessions.find((s) => s.tabId === id)?.sessionId ?? null);
    const settled = await Promise.allSettled(
      ids.map((id) => this.enqueueOp(id, "delete", () => this.deleteInner(id))),
    );
    // Dispose persisted plan-review link state & purge session participation data for deleted tabs.
    settled.forEach((outcome, index) => {
      if (outcome.status === "fulfilled") {
        const deletedTabId = ids[index]!;
        this.clearAdviceWaitersForTab(deletedTabId);
        this.deps.planReviews?.()?.disposeForDeletedTab(deletedTabId);
        const sid = deletedSessionIds[index];
        if (sid) this.deps.agents?.()?.purgeSessionParticipation(sid);
      }
    });
    await this.worktreeOps.reclaim(checkouts);
    if (!cascade && ids.length === 1) {
      const only = settled[0]!;
      if (only.status === "rejected") throw only.reason;
      return { deleted: [tabId], failed: [] };
    }
    const result: DeleteSessionResult = { deleted: [], failed: [] };
    settled.forEach((outcome, index) => {
      const id = ids[index]!;
      if (outcome.status === "fulfilled") result.deleted.push(id);
      else {
        result.failed.push({
          tabId: id,
          message: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        });
      }
    });
    if (!cascade && result.deleted.length === 0 && settled[0]?.status === "rejected") {
      throw settled[0].reason;
    }
    return result;
  }

  async deleteSessionPreview(tabId: string): Promise<DeleteSessionPreview> {
    const sessions = this.deps.registry.sessions;
    const target = sessions.find((s) => s.tabId === tabId);
    const linkedPlannerId =
      target?.planReview?.role === "builder" ? planReviewPlannerTabId(sessions, tabId) : null;
    const checkEmptyClean = async (rec: OwnedSessionRecord | undefined): Promise<boolean | undefined> => {
      if (rec?.worktree == null) return undefined;
      const shared = sessions.some(
        (s) =>
          s.tabId !== rec.tabId &&
          !(rec.tabId === tabId && linkedPlannerId !== null && s.tabId === linkedPlannerId) &&
          s.worktree?.path === rec.worktree!.path,
      );
      if (shared) return false;
      return isEmptyCleanWorktree(rec.projectCwd, rec.worktree);
    };
    const coordWorktreePath =
      target?.swarm?.role === "coordinator" && target.worktree !== null
        ? path.resolve(target.worktree.path)
        : null;
    const builderWorktreePath =
      target?.planReview?.role === "builder" && target.worktree !== null
        ? path.resolve(target.worktree.path)
        : null;
    const descendants = [
      ...new Set([
        ...planHandoffDescendants(sessions, tabId),
        ...swarmWorkerTabIds(sessions, tabId),
        ...(linkedPlannerId ? [linkedPlannerId] : []),
      ]),
    ];
    const [worktreeEmptyClean, descendantRows] = await Promise.all([
      checkEmptyClean(target),
      Promise.all(
        descendants.map(async (id) => {
          const record = sessions.find((s) => s.tabId === id)!;
          const sharesCoordWorktree =
            coordWorktreePath !== null &&
            record.worktree !== null &&
            path.resolve(record.worktree.path) === coordWorktreePath;
          const sharesBuilderWorktree =
            builderWorktreePath !== null &&
            id === linkedPlannerId &&
            record.worktree !== null &&
            path.resolve(record.worktree.path) === builderWorktreePath;
          const sharesParentWorktree = sharesCoordWorktree || sharesBuilderWorktree;
          const emptyClean = sharesParentWorktree ? undefined : await checkEmptyClean(record);
          return {
            tabId: id,
            title: record.cachedTitle?.trim() || "New session",
            running: this.live.has(id),
            worktree: !sharesParentWorktree && record.worktree !== null,
            ...(emptyClean !== undefined ? { worktreeEmptyClean: emptyClean } : {}),
          };
        }),
      ),
    ]);
    return {
      descendants: descendantRows,
      ...(worktreeEmptyClean !== undefined ? { worktreeEmptyClean } : {}),
    };
  }


  private async deleteInner(tabId: string): Promise<void> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return;
    if (record.swarm?.role === "coordinator") {
      await this.deps.swarm?.()?.onCoordinatorDeletedOrArchived(tabId);
      const workerIds = swarmWorkerTabIds(this.deps.registry.sessions, tabId);
      const swarmTitle = record.cachedTitle?.trim() || "Swarm";
      const coordWorktreePath =
        record.worktree !== null ? path.resolve(record.worktree.path) : null;
      for (const workerTabId of workerIds) {
        const workerRec = this.deps.registry.sessions.find((s) => s.tabId === workerTabId);
        if (!workerRec) continue;
        const sharesCoordWorktree =
          coordWorktreePath !== null &&
          workerRec.worktree !== null &&
          path.resolve(workerRec.worktree.path) === coordWorktreePath;
        if (sharesCoordWorktree) {
          await this.deleteInner(workerTabId);
          continue;
        }
        const canReclaim =
          workerRec.worktree === null ||
          (await isEmptyCleanWorktree(workerRec.projectCwd, workerRec.worktree));
        if (canReclaim) {
          if (workerRec.worktree !== null) {
            await this.tryReclaimWorktreeOnSettle(workerTabId, workerRec);
          }
          await this.deleteInner(workerTabId);
        } else {
          const handle = workerRec.swarm?.handle ?? "worker";
          const fallbackTitle = workerRec.cachedTitle?.trim()
            ? workerRec.cachedTitle
            : `Swarm worker @${handle} — ${swarmTitle}`;
          this.deps.registry.updateSession(workerTabId, {
            swarm: null,
            cachedTitle: fallbackTitle,
          });
        }
      }
    }
    const entry = this.live.get(tabId);
    if (entry) await this.killAndReap(tabId, entry);
    // Fail before irreversible lineage deletion; accepted artifacts are independent.
    this.deps.artifacts?.dropDraftsForLineage(path.resolve(this.deps.getSessionsRoot(), record.lineageDir));
    // The tab is gone; its first-title ownership (issue #1090) dies with it.
    this.cancelWorktreeSetup(tabId);
    this.releaseCheckoutClaim(tabId);
    this.firstTitleShots.delete(tabId);
    this.#pendingResumeCommands.delete(tabId);
    this.stallWatchdog.dispose(tabId);
    this.hibernation.dispose(tabId);
    this.toolControl.dispose(tabId);
    this.planPreflight.dispose(tabId);
    this.secretStore.clearTab(tabId);
    this.#ephemeralProviderEnv.delete(tabId);
    this.secretRequests.dispose(tabId);
    this.heldPrompts.dispose(tabId);
    this.scheduledPrompts.dispose(tabId);
    this.watcherHub.stop(tabId);
    this.killShell(tabId);
    this.browserPanes.dispose(tabId, { forgetUrl: true });
    this.devicePanes.dispose(tabId, { forget: true });
    void this.deps.firefox?.revoke({ tabId, runtimeKey: "" }, "session_deleted");
    try {
      await deleteSessionFiles(
        this.deps.getSessionsRoot(),
        this.deps.getArchiveRoot(),
        record.lineageDir,
      );
    } catch (err) {
      this.watcherHub.start(record);
      throw err;
    }
    this.deps.registry.removeSession(tabId);
    this.deps.soloCanvas?.onTabDeleted(tabId);
    if (record.chat && !this.deps.registry.sessions.some((s) => s.projectCwd === record.projectCwd)) {
      // A branch shares the scratch dir; only the last record takes it along.
      await removeChatDir(this.deps.getChatsRoot(), record.projectCwd).catch((err: unknown) =>
        console.warn("[sessions] chat dir cleanup failed; the boot sweep retries:", err),
      );
    }
    if (record.ephemeralWorkspace != null && this.deps.getFleetWorkspacesRoot) {
      await removeFleetWorkspaceDir(this.deps.getFleetWorkspacesRoot(), record.ephemeralWorkspace.workspacePath).catch(
        (err: unknown) =>
          console.warn("[sessions] ephemeral workspace cleanup failed; the boot sweep retries:", err),
      );
    }
    if (!this.isTempLineageRetained(record.lineageDir)) {
      const removed = await removeSessionTempDir(record.lineageDir, this.tempBaseDir());
      if (!removed) {
        console.warn("[sessions] session temp dir cleanup failed on delete; the periodic sweep retries");
      }
    }
    await this.deps.broadcast();
  }

  /**
   * Absolute path of the session's transcript file, or null when it never
   * materialized (lazy write) or its files are gone (issue #885). Re-resolved
   * on every call — omp gc relocates cold sessions into gzipped archives
   * (ADR-0003), so cached paths dangle. A gzipped archived transcript is
   * returned unchanged: omp's own session store reads `.jsonl.gz`. Read-only;
   * nothing here wakes, moves, or touches the source.
   */
  async transcriptPath(tabId: string): Promise<string | null> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record || record.sessionId === null) return null;
    const loc = await resolveSessionLocation(
      this.deps.getSessionsRoot(),
      this.deps.getArchiveRoot(),
      record.lineageDir,
      record.sessionId,
    );
    return loc.where === "missing" ? null : loc.filePath;
  }

  async forkSession(tabId: string): Promise<{ tabId: string }> {
    return this.enqueueOp(tabId, "fork", async () => {
    const source = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!source) throw new Error(`unknown session tab ${tabId}`);
    const loc = await resolveSessionLocation(
      this.deps.getSessionsRoot(),
      this.deps.getArchiveRoot(),
      source.lineageDir,
      source.sessionId,
    );
    if (loc.where !== "active") {
      throw new Error(
        loc.where === "archived"
          ? "unarchive the session before forking it"
          : "this session has no transcript to fork yet",
      );
    }
    const lineageDir = mintLineageDirName(source.projectCwd);
    const sessionId = randomUUID();
    await forkSessionFile(loc.filePath, path.join(this.deps.getSessionsRoot(), lineageDir), sessionId);
    const fork = this.deps.registry.addSession({
      tabId: randomUUID(),
      sessionId,
      lineageDir,
      projectCwd: source.projectCwd,
      worktree: source.worktree,
      planImplementationSource: source.planImplementationSource,
      // The fork shares the source's checkout, so the DB row stays linked to
      // the original record; copying the provenance would make both claim it.
      experiment: null,
      // A branch is not the dispatch: one dispatchId names one session.
      fleet: null,
      launchedAt: new Date().toISOString(),
      mode: source.mode,
      agentMode: source.agentMode,
      compactionMethod: source.compactionMethod,
      approvalMode: source.approvalMode,
      serviceTier: source.serviceTier,
      model: source.model,
      // The fork is a new session, so the app-level auto-thinking flag wins
      // over what the source carries — same precedence as the fresh-spawn
      // seed above. With the flag off, the source's level still rides along.
      thinkingLevel: this.deps.registry.getSetting("defaultAutoThinking")
        ? "auto"
        : source.thinkingLevel,
      advisor: source.advisor,
      advisorModel: source.advisorModel,
      subagentModels: source.subagentModels,
      // Forks are deep (plan §1.4): a later parent edit never touches a minted child.
      capabilityOverrides:
        source.capabilityOverrides === null
          ? null
          : {
              mcpServers: { ...source.capabilityOverrides.mcpServers },
              skills: { ...source.capabilityOverrides.skills },
            },
      // The fork's session dir starts without the source's local:// artifacts,
      // so none of the source's plans can be re-presented from it.
      proposedPlans: [],
      cachedTitle: source.cachedTitle,
      cachedModified: new Date().toISOString(),
      autoTitled: source.autoTitled,
      routine: null,
      swarm: null,
      planReview: null,
      snoozed: false,
      snoozedUntilMs: null,
      reminderAtMs: null,
      pinnedAtMs: null,
      settledAtMs: null,
      movedTo: null,
      movedFrom: null,
      heldPrompt: null,
      scheduledPrompt: null,
      pullRequests: [],
      autoSettleOnMerge: null,
      private: source.private,
      untrusted: source.untrusted === true,
      // A branch of a chat is a chat sharing its scratch dir.
      chat: source.chat,
      // A branch of an Ask chat keeps its pin; the spawn re-renders the
      // artifact into the fork's fresh lineage dir.
      askSource: source.askSource,
    });
    await this.deps.broadcast();
      return { tabId: fork.tabId };
    });
  }

  private async killAndReap(tabId: string, entry: LiveEntry): Promise<void> {
    entry.suppressExit = true;
    if (await this.reapWithEscalation(entry)) return;
    entry.suppressExit = false;
    throw new Error(`session ${tabId} did not exit — its files were left alone`);
  }

  async switchMode(tabId: string, mode: SessionMode): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!record || record.mode === mode) return;
      if (record.chat && mode === "pty") throw new Error("a chat runs in native mode only");
      if (mode === "pty" && this.deps.swarm?.()?.preventsModeTransition(tabId) === true) {
        throw new Error(
          "Swarm members run in native mode only; stop the swarm or retire this member before switching to terminal.",
        );
      }
      this.deps.breadcrumb?.record("session-mode", { tabId, mode });
      this.killShell(tabId);
      if (mode === "pty") {
        this.browserPanes.dispose(tabId);
        this.devicePanes.dispose(tabId);
      }
      const entry = this.live.get(tabId);
      if (!entry) {
        this.deps.registry.updateSession(tabId, { mode });
        await this.deps.broadcast();
        return;
      }
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        mode,
        cols: 80,
        rows: 24,
      });
    });
  }

  private async relaunch(
    entry: LiveEntry,
    req: ResumeSpawnRequest,
    between?: () => Promise<void>,
  ): Promise<void> {
    const { resumeTabId: tabId } = req;
    await this.killAndReap(tabId, entry);
    this.live.delete(tabId);
    this.collab.noteLiveChange();
    if (between) await between();
    try {
      await this.spawnInner(req);
    } catch (err) {
      this.deps.send(CH.onPtyExit, tabId, -1);
      await this.deps.broadcast();
      throw err;
    }
  }

  /** Spawn a /swarm worker or verifier with staged initial brief and overrides (ADR-0103). */
  async spawnSwarmWorker(opts: {
    request: NewRpcSpawnRequest;
    initialCommands?: RpcFrame[];
    buildInitialCommands?: (worktree: SessionWorktree | null) => RpcFrame[];
    onSpawnRegistered?: (tabId: string, record: OwnedSessionRecord) => void;
    model: string | null;
    thinkingLevel: string | null;
    approvalMode: ApprovalMode | null;
  }): Promise<{ tabId: string }> {
    const memberId = opts.request.swarm?.memberId;
    if (!memberId) throw new Error("spawnSwarmWorker requires request.swarm");
    this.#pendingSwarmSpawnOpts.set(memberId, {
      initialCommands: opts.initialCommands,
      buildInitialCommands: opts.buildInitialCommands,
      onSpawnRegistered: opts.onSpawnRegistered,
      model: opts.model,
      thinkingLevel: opts.thinkingLevel,
      approvalMode: opts.approvalMode,
    });
    try {
      const answer = await this.spawn(opts.request);
      return { tabId: answer.tabId };
    } finally {
      this.#pendingSwarmSpawnOpts.delete(memberId);
    }
  }

  /** Resume a dormant-parked swarm member immediately with wake commands on its ready rail. */
  async resumeForSwarm(tabId: string, initialCommands: RpcFrame[]): Promise<void> {
    const added = [...initialCommands];
    if (added.length > 0) {
      const existing = this.#pendingResumeCommands.get(tabId) ?? [];
      this.#pendingResumeCommands.set(tabId, [...existing, ...added]);
    }
    try {
      await this.spawn({ origin: "resume", resumeTabId: tabId, cols: 120, rows: 36, planMode: false });
    } catch (err) {
      if (added.length > 0) {
        const pending = this.#pendingResumeCommands.get(tabId);
        if (pending !== undefined) {
          for (const cmd of added) {
            const idx = pending.indexOf(cmd);
            if (idx !== -1) pending.splice(idx, 1);
          }
          if (pending.length === 0) this.#pendingResumeCommands.delete(tabId);
        }
      }
      throw err;
    }
    if (added.length > 0 && this.isLive(tabId)) {
      const pending = this.#pendingResumeCommands.get(tabId);
      if (pending !== undefined) {
        const leftover: RpcFrame[] = [];
        for (const cmd of added) {
          const idx = pending.indexOf(cmd);
          if (idx !== -1) {
            pending.splice(idx, 1);
            leftover.push(cmd);
          }
        }
        if (pending.length === 0) this.#pendingResumeCommands.delete(tabId);
        for (const cmd of leftover) {
          this.rpcSend(tabId, cmd);
        }
      }
    }
  }

  /** Warm-park an idle non-coordinator swarm member without stamping settledAtMs. */
  async parkForSwarm(tabId: string): Promise<boolean> {
    return this.enqueueOp(tabId, "hibernate", async () => {
      const entry = this.live.get(tabId);
      if (entry?.kind !== "rpc-ui") return false;
      const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
      if (!rec?.swarm || rec.swarm.role === "coordinator") return false;
      if (this.viewTracker.isViewed(tabId)) return false;
      if (this.turns.isRunning(tabId) || this.turns.isAwaitingAsyncWork(tabId)) return false;
      if (this.awaitingHumanAnswer(tabId)) return false;
      return this.hibernate(tabId, entry, "park");
    });
  }

  /**
   * Validates that a cross-host /swarm worker RPC command (live `CH.swarmWorkerSend` OR
   * resume `CH.swarmWorkerResume` initialCommands) targets a real remote swarm worker
   * (never a coordinator or ordinary tab) and carries ONLY an approved command:
   * - `abort`
   * - `prompt` / `follow_up` / `steer` containing a valid `omp-ui:swarm-wake` deliver payload
   *   whose parsed `SwarmWakeCard` matches this worker's `swarmId` and `memberId` / `handle`.
   * Rejects arbitrary commands, forged `omp-ui:agent-advice`, and mismatched swarm/member IDs.
   */
  private isValidRemoteSwarmWorkerCommand(rec: OwnedSessionRecord, cmd: RpcFrame): boolean {
    if (!rec.swarm || rec.swarm.role === "coordinator") return false;
    if (cmd.type === "abort") return true;
    if (cmd.type !== "prompt" && cmd.type !== "follow_up" && cmd.type !== "steer") return false;
    if (typeof cmd.message !== "string") return false;
    const trimmed = cmd.message.trimStart();
    if (!trimmed.startsWith(`${FLEET_WAKE_COMMAND_PREFIX} `)) return false;
    const rest = trimmed.slice(FLEET_WAKE_COMMAND_PREFIX.length).trimStart();
    if (!rest.startsWith("deliver ")) return false;
    let payload: unknown;
    try {
      payload = JSON.parse(rest.slice("deliver ".length));
    } catch {
      return false;
    }
    if (!isObject(payload) || payload.customType !== SWARM_WAKE_CUSTOM_TYPE) return false;
    if (typeof payload.text !== "string" || payload.text.length === 0) return false;
    const card = parseSwarmWakeCard(payload.card);
    if (!card) return false;
    if (card.swarmId !== rec.swarm.swarmId) return false;
    if (rec.swarm.remoteCoordinator && card.memberId !== rec.swarm.remoteCoordinator.memberId) return false;
    if (card.handle !== rec.swarm.handle) return false;
    return true;
  }

  /** Validated cross-host `CH.swarmWorkerResume`: rejects non-workers and unvalidated initialCommands before the ready rail. */
  async resumeSwarmWorker(tabId: string, initialCommands: RpcFrame[]): Promise<void> {
    const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!rec || !rec.swarm || rec.swarm.role === "coordinator") {
      throw new Error("Target tab is not a remote swarm worker");
    }
    for (const cmd of initialCommands) {
      if (!this.isValidRemoteSwarmWorkerCommand(rec, cmd)) {
        throw new Error("Rejected unauthorized or malformed swarm worker resume command");
      }
    }
    return this.resumeForSwarm(tabId, initialCommands);
  }

  /**
   * Dedicated authenticated cross-host /swarm worker RPC delivery (`CH.swarmWorkerSend`).
   * Scoped strictly to remote swarm worker tabs and validated swarm-wake / abort commands.
   */
  sendSwarmWorkerRpc(tabId: string, cmd: RpcFrame): boolean {
    const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!rec || !this.isValidRemoteSwarmWorkerCommand(rec, cmd)) return false;
    return this.rpcSend(tabId, cmd);
  }

  /** Alias for `parkForSwarm`, exposed for cross-host `CH.swarmWorkerPark`. */
  parkSwarmWorker(tabId: string): Promise<boolean> {
    return this.parkForSwarm(tabId);
  }

  private async sendRpcCommandAndWait(
    tabId: string,
    cmd: RpcFrame & { id: string },
    timeoutMs = 15_000,
  ): Promise<{ ok: true; frame: RpcFrame } | { ok: false; error: string }> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui" || entry.rpc === null) {
      return { ok: false, error: "Session is not live." };
    }
    const { promise, resolve } = Promise.withResolvers<
      { ok: true; frame: RpcFrame } | { ok: false; error: string }
    >();
    this.#rpcCommandAcks.set(cmd.id, { tabId, resolve });
    const timer = setTimeout(() => {
      if (this.#rpcCommandAcks.delete(cmd.id)) {
        resolve({ ok: false, error: "Timed out waiting for OMP to confirm the command." });
      }
    }, timeoutMs);
    try {
      this.rpcSend(tabId, cmd);
      return await promise;
    } finally {
      clearTimeout(timer);
      this.#rpcCommandAcks.delete(cmd.id);
    }
  }

  /**
   * Switch a swarm session's model/thinking level, confirming live RPC responses
   * before committing to the registry and broadcasting.
   */
  async setSwarmSessionModel(
    tabId: string,
    model: string,
    thinkingLevel: string | null,
  ): Promise<void> {
    const prev = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (this.isLive(tabId)) {
      const slash = model.indexOf("/");
      if (slash <= 0 || slash >= model.length - 1) {
        throw new Error(`Invalid model selector: ${model}`);
      }
      const entry = this.live.get(tabId);
      let prevModel: string | null =
        (entry?.kind === "rpc-ui" ? entry.activeModel : null) ?? prev?.model ?? null;
      let prevThinking: string | null = prev?.thinkingLevel ?? null;
      if (thinkingLevel !== null && (prevModel === null || prevThinking === null)) {
        const stateRes = await this.sendRpcCommandAndWait(
          tabId,
          { id: `omp-ui-swarm-state-${randomUUID()}`, type: "get_state" },
          5_000,
        );
        if (stateRes.ok) {
          const observed = observedFrameModel(stateRes.frame);
          if (observed !== null) prevModel = observed;
          const data = isObject(stateRes.frame.data) ? stateRes.frame.data : null;
          if (typeof data?.thinkingLevel === "string" && data.thinkingLevel.length > 0) {
            prevThinking = data.thinkingLevel;
          }
        }
      }
      const modelRes = await this.sendRpcCommandAndWait(tabId, {
        id: `omp-ui-swarm-model-${randomUUID()}`,
        type: "set_model",
        provider: model.slice(0, slash),
        modelId: model.slice(slash + 1),
      });
      if (!modelRes.ok) {
        throw new Error(`Live session rejected model ${model}: ${modelRes.error}`);
      }
      if (thinkingLevel !== null) {
        const thinkingRes = await this.sendRpcCommandAndWait(tabId, {
          id: `omp-ui-swarm-thinking-${randomUUID()}`,
          type: "set_thinking_level",
          level: thinkingLevel,
        });
        if (!thinkingRes.ok) {
          // Best-effort revert live model and thinking level so the process does not drift from registry state.
          if (prevModel !== null && prevModel !== model) {
            const prevSlash = prevModel.indexOf("/");
            if (prevSlash > 0 && prevSlash < prevModel.length - 1) {
              await this.sendRpcCommandAndWait(
                tabId,
                {
                  id: `omp-ui-swarm-model-revert-${randomUUID()}`,
                  type: "set_model",
                  provider: prevModel.slice(0, prevSlash),
                  modelId: prevModel.slice(prevSlash + 1),
                },
                5_000,
              ).catch(() => undefined);
            }
          }
          if (prevThinking !== null) {
            await this.sendRpcCommandAndWait(
              tabId,
              {
                id: `omp-ui-swarm-thinking-revert-${randomUUID()}`,
                type: "set_thinking_level",
                level: prevThinking,
              },
              5_000,
            ).catch(() => undefined);
          }
          throw new Error(`Live session rejected thinking level ${thinkingLevel}: ${thinkingRes.error}`);
        }
      }
    }
    if (this.deps.registry.setSessionModel(tabId, model, thinkingLevel)) {
      this.syncModelOverlay(tabId);
    }
    await this.deps.broadcast();
  }

  /** Returns a refusal string if the tab is in Plan, Vibe, or unfinished Goal mode. */
  activeModeConflictForSwarm(tabId: string): string | null {
    const rec = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (rec?.agentMode === "plan") {
      return "Exit Plan mode before starting /swarm.";
    }
    const plan = this.planStatus(tabId);
    if (plan?.enabled === true) {
      return "Exit Plan mode before starting /swarm.";
    }
    const vibe = this.vibes.snapshot(tabId);
    if (vibe?.enabled === true) {
      return "Exit Vibe mode before starting /swarm.";
    }
    const goal = this.goals.state(tabId);
    if (goal && goal.enabled && !goal.exiting) {
      return "Complete or drop the active Goal before starting /swarm.";
    }
    return null;
  }

  /** Abort a running turn on a swarm member tab. */
  abortTab(tabId: string): void {
    const entry = this.live.get(tabId);
    if (entry?.kind === "rpc-ui" && entry.rpc !== null) {
      entry.rpc.send({ id: `omp-ui-swarm-abort-${randomUUID()}`, type: "abort" });
    }
  }

  /** Clear any open dialog or plan gate for a tab (e.g. on swarm stop/abort). */
  cancelPendingHumanGates(tabId: string): void {
    const before = this.pendingAnswer(tabId);
    const gateBefore = this.planGates.pending(tabId);
    const dialogBefore = this.dialogGates.hasOpen(tabId);
    this.dialogGates.onExit(tabId);
    this.planGates.onExit(tabId);
    this.publishAnswerEdge(tabId, before, gateBefore, dialogBefore);
  }

  /** Verify worktree landing containment (ADR-0069), settle, and release a swarm worker's worktree. */
  async landedFinishSwarmWorktree(
    tabId: string,
    landedOn?: string,
  ): Promise<{ ok: true; destination: string } | { ok: false; reason: string }> {
    const record = this.deps.registry.sessions.find((s) => s.tabId === tabId);
    if (!record) return { ok: false, reason: "member session not found" };
    const wt = record.worktree;
    if (wt === null) {
      await this.settleSession(tabId, { reclaimWorktree: false, allowActiveSwarm: true });
      return { ok: true, destination: "" };
    }
    const first = await this.worktreeOps.landedFinish(record.projectCwd, wt, landedOn);
    if (!first.ok) return { ok: false, reason: first.reason };
    if (!(await this.settleSession(tabId, { reclaimWorktree: false, allowActiveSwarm: true }))) {
      return { ok: false, reason: "member process did not stop" };
    }
    const current = this.deps.registry.sessions.find((s) => s.tabId === tabId)?.worktree;
    if (current?.path !== wt.path) {
      return { ok: false, reason: "member worktree changed while retiring" };
    }
    const landed = await this.worktreeOps.landedFinish(record.projectCwd, wt, landedOn);
    if (!landed.ok) return { ok: false, reason: landed.reason };
    const release = await this.releaseWorktree(tabId, {
      keepBranch: false,
      mergedInto: landed.destination,
      requireClean: true,
    });
    if (release.checkoutKept !== null) {
      return { ok: false, reason: `worktree checkout was not removed (${release.checkoutKept})` };
    }
    return { ok: true, destination: landed.destination };
  }

  // ── Linked Plan-to-Build Review Loop helpers (issue #1690) ──────────────

  /** Resolved cwd the live rpc-ui process launched in, or null if not live. */
  launchedCwd(tabId: string): string | null {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" ? entry.launchedCwd : null;
  }

  /** True when the live rpc-ui process has the fleet-wake bridge loaded. */
  isWakeBridgeLoaded(tabId: string): boolean {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" && entry.fleetWakeBridgeLoaded;
  }

  /** True when `wakeId` was already armed on the current live process. */
  isWakeAlreadySent(tabId: string, wakeId: string): boolean {
    const entry = this.live.get(tabId);
    return entry?.kind === "rpc-ui" && entry.fleetWakeSent.has(wakeId);
  }

  /** Marks `wakeId` as armed on the current live process. */
  markWakeSent(tabId: string, wakeId: string): void {
    const entry = this.live.get(tabId);
    if (entry?.kind === "rpc-ui") entry.fleetWakeSent.add(wakeId);
  }

  /** Updates a live session's linked plan-review host tool role. */
  async setPlanReviewHostToolRole(tabId: string, role: PlanReviewHostToolRole): Promise<boolean> {
    const entry = this.live.get(tabId);
    if (entry?.kind !== "rpc-ui") return false;
    return this.hostToolController.setPlanReviewRole(entry, role);
  }

  /** Spawns a nested builder for a linked plan review, inheriting approvalMode. */
  async spawnPlanReviewBuilder(opts: {
    request: NewRpcSpawnRequest;
    approvalMode: ApprovalMode | null;
  }): Promise<{ tabId: string }> {
    const answer = await this.spawn(opts.request);
    if (opts.approvalMode !== null) {
      this.deps.registry.updateSession(answer.tabId, { approvalMode: opts.approvalMode });
    }
    return { tabId: answer.tabId };
  }

  /** Resumes a dormant linked planner or builder immediately with wake commands. */
  async resumeForPlanReview(
    tabId: string,
    initialCommands: RpcFrame[],
    opts: { planMode?: boolean } = {},
  ): Promise<void> {
    const added = [...initialCommands];
    if (added.length > 0) {
      const existing = this.#pendingResumeCommands.get(tabId) ?? [];
      this.#pendingResumeCommands.set(tabId, [...existing, ...added]);
    }
    try {
      await this.spawn({
        origin: "resume",
        resumeTabId: tabId,
        cols: 120,
        rows: 36,
        ...(opts.planMode !== undefined ? { planMode: opts.planMode } : {}),
      });
    } catch (err) {
      if (added.length > 0) {
        const pending = this.#pendingResumeCommands.get(tabId);
        if (pending !== undefined) {
          for (const cmd of added) {
            const idx = pending.indexOf(cmd);
            if (idx !== -1) pending.splice(idx, 1);
          }
          if (pending.length === 0) this.#pendingResumeCommands.delete(tabId);
        }
      }
      throw err;
    }
    if (added.length > 0 && this.isLive(tabId)) {
      const pending = this.#pendingResumeCommands.get(tabId);
      if (pending !== undefined) {
        const leftover: RpcFrame[] = [];
        for (const cmd of added) {
          const idx = pending.indexOf(cmd);
          if (idx !== -1) {
            pending.splice(idx, 1);
            leftover.push(cmd);
          }
        }
        if (pending.length === 0) this.#pendingResumeCommands.delete(tabId);
        for (const cmd of leftover) this.rpcSend(tabId, cmd);
      }
    }
  }

  /** Relaunches a live linked planner or builder (e.g., to align cwd with a newly minted worktree). */
  async relaunchForPlanReview(
    tabId: string,
    initialCommands: RpcFrame[],
    opts: { planMode?: boolean } = {},
  ): Promise<void> {
    return this.enqueueOp(tabId, "relaunch", async () => {
      const entry = this.live.get(tabId);
      const added = [...initialCommands];
      if (added.length > 0) {
        const existing = this.#pendingResumeCommands.get(tabId) ?? [];
        this.#pendingResumeCommands.set(tabId, [...existing, ...added]);
      }
      if (!entry) {
        await this.spawnInner({
          origin: "resume",
          resumeTabId: tabId,
          cols: 120,
          rows: 36,
          ...(opts.planMode !== undefined ? { planMode: opts.planMode } : {}),
        });
        return;
      }
      await this.relaunch(entry, {
        origin: "resume",
        resumeTabId: tabId,
        cols: 120,
        rows: 36,
        ...(opts.planMode !== undefined ? { planMode: opts.planMode } : {}),
      });
    });
  }
}

