import type { KeybindingOverrides } from "@omp-ui/core/keybindings";
import type { ReviewSelection } from "@omp-ui/core/native-share-review";
import type { SharedDocSendSelection } from "@omp-ui/core/native-share-docs";
import type { SharedDocsSlice } from "./slices/native-share-docs";
import type { SharedArtifactsSlice } from "./slices/native-share-artifacts";
import type { SharedSketchesSlice } from "./slices/shared-sketches";
import type { SoloSketchesSlice } from "./slices/solo-sketches";
import type { NativeReviewSlice } from "./slices/native-share-review";
import type { LiveRetryState } from "@omp-ui/core/request-telemetry";
import type { ModelPresetsState } from "@omp-ui/core/model-presets";
import type { ProjectMcpPreference } from "@omp-ui/core/mcp-preferences";
import type { HostToolGroup, HostToolPreference } from "@omp-ui/core/host-tool-preferences";
import type { ThemeMode } from "@omp-ui/core/theme";
import type { TranscriptPlanSelection } from "@omp-ui/core/plan";
import type { TranscriptPlanCandidate } from "../lib/transcript-plan-source";
import type { VsCodeImportResult, VsCodeThemeFileInput } from "@omp-ui/core/vscode-theme";
import type { SaveStoredThemeResult, StoredThemeDraft } from "@omp-ui/core/theme-file";
import type {
  RepositoryThemeBackdropResult,
  RepositoryThemeInstallRequest,
  ThemeRepositoryAddResult,
  ThemeRepositoryListingResult,
} from "@omp-ui/core/theme-repository-format";
import type {
  FleetAuditEntry,
  FleetDispatchRequest,
  FleetDispatchResult,
  FleetMachine,
  FleetPendingDispatch,
  FleetTargetPick,
  FleetUpdateAllRun,
  PlacementPreference,
} from "@omp-ui/core/fleet";
import type { FleetPullBranchOptions, FleetPullBranchResult, FleetSyncBaseMode } from "@omp-ui/core/fleet-git-sync";
import type { FleetPairingInviteView } from "@omp-ui/core/fleet-peers";
import type {
  GuestSessionLaunchResult,
  NativeShareChatMessage,
  NativeShareCreateOptions,
  NativeShareCreateResult,
  NativeSharePresenceEntry,
  NativeShareQueueOwners,
  NativeShareRestoredDrafts,
  NativeShareProjectSummary,
  NativeShareRole,
  NativeShareTabSummary,
} from "@omp-ui/core/native-share";
import type {
  ShareGrantsPatch,
  ShareGroupCreateInput,
  ShareGroupSummary,
  ShareGroupUpdateInput,
  ShareMemberInviteSummary,
  SharePeopleSnapshot,
  SharePersonCreateInput,
  SharePersonIssueInviteOptions,
  SharePersonSummary,
  SharePersonUpdateInput,
} from "@omp-ui/core/share-people";
import type { MagicKeyword } from "@omp-ui/core/magic-keywords";
import type { SessionCommand } from "@omp-ui/core/session-command";
import type { ProjectSettingsSectionId } from "../components/ProjectSettings";
import type {
  SettingsOpenInput,
  SettingsScope,
  SettingsTarget,
} from "../components/settings/catalog";
import type {
  AgentMode,
  AutoSettledSession,
  ApprovalMode,
  AudioDeviceRole,
  AudioDevicesSnapshot,
  ServiceTier,
  AdvisorDefaults,
  AppUpdateRestartResult,
  AppUpdateState,
  BackendState,
  ExperimentDetail,
  ProjectExperiments,
  BranchList,
  DocumentAttachment,
  GlassChrome,
  BranchListOptions,
  ImageAttachment,
  JudgeModelSnapshot,
  TtsModelSnapshot,
  ModelCatalogSnapshot,
  ModelCompatState,
  KnowledgeHome,
  ProjectIcon,
  ProjectIconRequest,
  LiveState,
  MergeBackResult,
  MergeBackStatus,
  PlanReviewLoopMode,
  MergeDestination,
  OmpSettingsSnapshot,
  OmpSettingValue,
  OmpUpdateState,
  PlanFormat,
  PlanHandoffDescendant,
  ProviderKeysSnapshot,
  ProviderOAuthState,
  ProviderOAuthStatus,
  ProviderSignOutResult,
  RemoteBind,
  RemoteInstanceInput,
  RemoteInstancePatch,
  RemoteState,
  RemoteTlsMode,
  SessionMode,
  SessionReference,
  SttModelSnapshot,
  StatsQuery,
  TranscriptWidth,
  TranscriptStyle,
  UpdateTrain,
  VaultNoteVoice,
  WorktreeReleaseOptions,
  WorktreeReleaseResult,
  WebSearchProviderSnapshot,
  WorktreeSyncResult,
  DiscardedApplyResult,
  DiscardedChange,
  PushResult,
  WorkspacePolicy,
  FinishOutcome,
  ProjectWorktreeSetup,
  WorktreeSetupState,
  SwarmRoleModels,
} from "@omp-ui/core/types";
import type { SwarmSlice } from "./slices/swarm";
import type {
  ManagedShareCloudflaredDisconnectInput,
  ManagedShareCloudflaredLoginInput,
  ManagedShareCloudflaredNamedConfigureInput,
  ManagedShareCloudflaredView,
  ManagedShareRelayConfigureInput,
  ManagedShareStartInput,
  ManagedShareState,
} from "@omp-ui/core/managed-share";
import type { Annotation } from "@omp-ui/core/annotations";
import type { DraftSessionReference } from "../lib/session-references";
import type { ArtifactReference, ArtifactRefreshEntry, DraftArtifactReference } from "@omp-ui/core/artifacts";
import type { ArtifactReferencesSlice } from "./slices/artifact-references";
import type { ArtifactsSlice } from "./slices/artifacts";
import type { RoutinesSlice } from "./slices/routines";
import type { AgentsSlice } from "./slices/agents";
import type { AgentParticipationSlice } from "./slices/agent-participation";
import type { CustomizationsSlice } from "./slices/customizations";
import type { DocumentRef } from "../lib/document-context";
import type {
  BrowserPaneFrameHeader,
  BrowserPaneState,
  BrowserPaneUnavailableReason,
} from "@omp-ui/core/browser-pane";
import type {
  DevicePaneAction,
  DeviceInventory,
  DevicePaneFrameHeader,
  DevicePaneState,
} from "@omp-ui/core/device-pane";
import type { PlanReviewRequest, PlanStatus } from "@omp-ui/core/plan";
import type { ScheduledPromptRequest } from "@omp-ui/core/scheduled-prompt";
import type { AdvisorStatsView } from "@omp-ui/core/advisor-stats";
import type { AsyncJobsSnapshot } from "@omp-ui/core/async-jobs";
import type { AsyncNoticeFeed } from "../lib/async-notices";
import type { CacheWarmingMethod, SessionSpendSnapshot } from "@omp-ui/core/session-spend";
import type { ComposerPredictionsSnapshot } from "@omp-ui/core/composer-predictions";
import type { StepSummariesSnapshot } from "@omp-ui/core/step-summaries";
import type { LimitsView } from "@omp-ui/core/limits";
import type { ContextBreakdownView } from "@omp-ui/core/context-breakdown";
import type { McpRuntimeStatus } from "@omp-ui/core/mcp-status";
import type {
  CapabilitySectionId,
  CapabilitySnapshot,
  SetSessionCapabilityOverridesResult,
  SetSessionToolEnabledResult,
} from "@omp-ui/core/capabilities";
import type { CredentialFallback } from "@omp-ui/core/credential-fallback";
import type { GoalState } from "@omp-ui/core/goal";
import type { LoopState } from "@omp-ui/core/loop";
import type { VibeSnapshot } from "@omp-ui/core/vibe";
import type { PreciseSnapshot } from "@omp-ui/core/precise";
import type { WebhookInput, WebhookPatch, WebhookSecretReveal, WebhooksState } from "@omp-ui/core/webhook";
import type { McpClientInput, McpClientPatch, McpEndpointState, McpTokenReveal } from "@omp-ui/core/mcp-endpoint";
import type { BtwSnapshot, BtwTopic } from "@omp-ui/core/side-questions";
import type { SideCommandsSnapshot } from "@omp-ui/core/side-commands";
import type {
  LiveAudioEntry,
  LiveAudioLoad,
  LiveHistoryEntry,
  LiveSnapshot,
  LiveTurn,
} from "@omp-ui/core/live-voice";
import type { LiveReplayState, LiveReplayTarget } from "./slices/live-audio";
import type { UnreadSlice } from "./slices/unread";
import type { ContinueOnHostRequest, SessionHandoffProgress } from "@omp-ui/core/session-handoff";
import type { SessionCardPage } from "../lib/panel-layout";
import type { CommitAction } from "../lib/commit-prompt";
import type { SubagentRun } from "../lib/subagent-roster";
import type { AutoresearchSnapshot, ExperimentProposal } from "@omp-ui/core/autoresearch";
import type { ApprovalChoice, ApprovalPrompt } from "@omp-ui/core/approval";
import type { CompactionThresholdSettings } from "@omp-ui/core/compaction-threshold";
import type {
  PlanExecutionContext,
  PlanExecutionOptions,
} from "../lib/plan-concerns";
import type { GitResolutionTrigger } from "../lib/git-resolution-prompt";
import type {
  ModelInfo,
  PromptRoute,
  SessionRuntime,
  SessionStats,
  SlashCommandInfo,
  SubagentInfo,
  TodoPhase,
} from "../lib/rpc-types";
import type { CollabAccess, CollabTabState } from "@omp-ui/core/collab";
import type { RenderItem } from "../lib/transcript";

export interface TabInfo {
  tabId: string;
  mode: SessionMode;
  projectCwd: string;
  /** Hidden tabs stay mounted (display:none) — the xterm instance survives. */
  hidden: boolean;
  /** The joined remote instance that owns the session; null for a local one (issue #416). */
  instanceId: string | null;
}

/** A subagent verb the Agents pane dispatches (issues #684, #713). */
export type SubagentControlAction = "steer" | "kill";

/** Renderer-local presentation and recovery context for an RPC failure. */
export interface RpcFailure {
  message: string;
  kind: "command" | "process" | "boot";
  fatal: boolean;
  command?: string;
  timeoutMs?: number;
  sessionStatus?: RpcTabState["status"];
  liveState?: LiveState;
  recovery: string;
  /** Issue #774: the model omp could not restore, when the death was a
   *  resume that found its saved model gone. Drives the model picker on the
   *  failure surface; absent on every other failure. */
  failedModel?: string;
}


/** Optional revision instructions sent back to the planner on refine. */
export interface PlanRevisionNotes {
  text: string;
  images?: ImageAttachment[];
  /** Resolved scratch paths; refinePlan re-sends them with zero re-upload. */
  documents?: DocumentRef[];
  /** Plan selections with comments; they lead the refine prompt (ADR-0077). */
  annotations?: Annotation[];
}

/**
 * The local preparation readiness PlanReview observed for the CURRENT
 * proposal (§6): the store's execution guard reads it, so execute requires
 * more than a non-disabled button — a ready preparation whose identity is
 * the gate's own sourceHash.
 */
export interface PlanReadiness {
  sourceKey: string;
  status: "pending" | "ready" | "failed" | "unavailable";
  identity?: string;
}

/**
 * One tool enable/disable this session has in flight (issue #379). The roster
 * identity travels with the attempt: it is what lets a late answer be judged
 * as belonging to this observation or to one that has already been retired.
 */
export interface CapabilitiesToolPending {
  /** Exact registry name, as the published roster reports it. */
  name: string;
  /** The membership the user asked for. */
  enabled: boolean;
  processKey: string;
  sessionId: string | null;
}

/**
 * Why the last mutation this tab attempted did not land (issue #379). Every
 * non-`applied` branch of the bridge's reply, so the viewer can name the one
 * lever that actually applies.
 */
export type CapabilitiesToolFeedbackStatus = Exclude<
  SetSessionToolEnabledResult["status"],
  "applied"
>;

export interface CapabilitiesToolFeedback {
  name: string;
  enabled: boolean;
  status: CapabilitiesToolFeedbackStatus;
}

/**
 * The renderer's posture on one tab's browser pane (issue #519). `open` and
 * `fullscreen` are the user's choices and survive a process reboot (#528);
 * `ensure` is the answer to the last `browserPaneEnsure` and restarts at
 * `idle` whenever the pane component remounts.
 */
export type BrowserPaneSource = "embedded" | "firefox";

export interface BrowserPaneView {
  open: boolean;
  fullscreen: boolean;
  source?: BrowserPaneSource;
  /** True when the #530 auto-open opened this pane and no user action has
   * touched it since; only such a pane auto-closes when the agent detaches. */
  agentOpened: boolean;
  ensure: "idle" | "pending" | "available" | "unavailable" | "not-live";
  unavailableReason: BrowserPaneUnavailableReason | null;
  state: BrowserPaneState | null;
  /** Physical size of the last painted frame; null until one arrives. */
  frame: BrowserPaneFrameHeader | null;
}

/**
 * The renderer's posture on one tab's device pane (issue #1006). Mirrors
 * BrowserPaneView: `open`/`fullscreen` survive a reboot, `ensure` restarts.
 */
export interface DevicePaneView {
  open: boolean;
  fullscreen: boolean;
  /** Renderer stream epoch; reconnects invalidate even a same-binding in-flight decode. */
  streamGeneration: number;
  ensure: "idle" | "pending" | "available" | "not-live" | "update-required";
  state: DevicePaneState | null;
  inventory: DeviceInventory | null;
  /** Identity and physical size of the last frame painted for the current binding. */
  frame: DevicePaneFrameHeader | null;
}

/**
 * A manual compaction's verdict as the renderer knows it. `pending` means omp
 * has neither acknowledged nor refused it yet — past the response budget the
 * ack is still coming, and only the response frame can prove the work landed
 * (issue #625).
 */
export type CompactionOutcome = "acked" | "pending" | "failed";

/** `predict_word_feedback` fields: the draft and caret at which `suggestion` was shown. */
export interface WordPredictionFeedback {
  text: string;
  cursor: number;
  suggestion: string;
  accepted: boolean;
}

/** Inline transcript aside card for `steeringTarget: "aside"` (#1828, #1879, #1891). */
export interface BtwAsideCardState {
  id: string;
  recordId: string | null;
  turnIndex: number;
  question: string;
  answer: string;
  injectText: string | null;
  status: "running" | "complete" | "error" | "cancelled";
  delivery: "pending" | "sending" | "sent" | "failed";
  handBack?: "agent" | "editor";
  error?: string;
  /** Transcript item id last present when the aside was sent; null if transcript was empty. */
  afterItemId: string | null;
  /** False while held live at bottom of transcript; true once parked at `afterItemId`. */
  parked: boolean;
  /** Minimized to a single thin line. */
  folded: boolean;
  /** User explicitly reopened this aside: auto-collapse leaves it expanded. */
  userExpanded: boolean;
  /** Epoch ms when the aside settled (left "running"), used for long-run staleness. */
  settledAtMs: number | null;
  /** Completed main turns observed after `settledAtMs` while held. */
  mainTurnsSinceSettled: number;
}

/** Per-tab rpc-ui state (the phase-2 doc's state machine, concretized). */
export interface RpcTabState {
  status: "starting" | "ready" | "running" | "error";
  /** Keywords OMP actually consumed in the current root input generation. */
  activeTurnKeywords: readonly MagicKeyword[];
  /** Refuses user commands while a lifecycle mutation drains the old process. */
  commandAdmissionBlocked?: boolean;
  items: RenderItem[];
  /** Increments once per visible transcript commit; drives event-paced liveness motion. */
  transcriptRevision: number;
  todos: TodoPhase[];
  model: ModelInfo | null;
  availableModels: ModelInfo[];
  commands: SlashCommandInfo[];
  session: SessionRuntime;
  stats: SessionStats | null;
  subagents: SubagentInfo[];
  subagentItems: Record<string, RenderItem[]>;
  /** First sight and last status of every subagent this process reported. */
  subagentRuns: Record<string, SubagentRun>;
  selectedSubagent: string | null;
  browserPane: BrowserPaneView;
  devicePane: DevicePaneView;
  diffPane: DiffPaneView;
  editorPane: EditorPaneView;
  /**
   * Attachments handed to the composer from outside it — the browser pane's
   * attach-to-prompt button. Drained once by the composer's effect.
   */
  composerQueue?: {
    images: ImageAttachment[];
    replacements?: { current: ImageAttachment; next: ImageAttachment }[];
    documents?: DocumentAttachment[];
    /** Quoted selections with comments (issue #983): the transcript's Comment action and restored drafts. */
    annotations?: Annotation[];
    /** Session references (issue #984): a dropped sidebar row and restored drafts. */
    references?: DraftSessionReference[];
    text: string[];
  };
  subagentMarkers: Map<string, string>;
  subagentAckLevel?: "progress" | "events";
  extensionStatus: Record<string, string>;
  /**
   * Model-stream silence in ms, present only while an assistant response is
   * open AND the silence has exceeded STREAM_STALL_THRESHOLD_MS (issue #228).
   * Whole-second granularity: changes at most once per second.
   */
  streamStallMs?: number;
  stallCount: number;
  /** Active provider auto-retry countdown state (issue #1625). */
  liveRetry?: LiveRetryState | null;
  /** Epoch ms when the current assistant request started waiting for its first token (issue #1625). */
  requestStartedAt?: number;
  /**
   * The open run paused with only background work able to wake it (issue
   * #1204): set by a non-terminal `agent_end` carrying `awaitingAsyncWork`,
   * cleared by the next `agent_start` or the run's terminal end. Rendered as
   * the HUD's and sidebar's waiting-on-background-work state while the tab
   * itself stays "running" — Stop must stay available (omp 18.21+'s `abort`
   * ends paused runs). Turn-scoped: like `lastTurn`, never survives the run.
   */
  awaitingAsyncWork?: boolean;
  /**
   * The run is parked at a turn boundary until its advisors catch up on
   * review (omp 19.4.10, issue #1667): set by `advisor_catchup_start` to the
   * named advisors waited on (empty when only the roster-less default advisor
   * reviews), cleared by `advisor_catchup_end`, the run's end, the next
   * `agent_start`, or the process's death. Turn-scoped like
   * `awaitingAsyncWork`: a wait outranks
   * the plain working readout so a slow boundary reads as an advisor hold,
   * not a slow model.
   */
  advisorCatchup?: string[];
  /** The turn's terminal assistant message end; drives settle target and stall classification. */
  lastTurn?: LastTurnMeta;
  /** A main-process watchdog abort notice arrived; the next agent_end feeds auto-continue (issue #254). */
  stallAbortPending?: boolean;
  extensionQueue: unknown[];
  /** True while any rpc command is in flight. */
  busy: boolean;
  /** True while a `set_paused` toggle is in flight (#2029). */
  pausePending?: boolean;
  /** Short inline error from the last failed `set_paused` toggle (#2029). */
  pauseError?: string | null;
  /** True while a `set_sleep_prevention` write is in flight (#2031). */
  sleepPreventionPending?: boolean;
  /** Short inline error from the last failed `set_sleep_prevention` write (#2031). */
  sleepPreventionError?: string | null;
  /** Volatile per-record Side question thinking display (#2037); never persisted. */
  sideThinking?: Record<
    string,
    {
      sessionId: string;
      turnSerial: number;
      seq: number;
      text: string;
      expanded: boolean;
      truncated: boolean;
    }
  >;
  /**
   * A manual compaction this tab started whose completion omp has not yet
   * confirmed. Its ack is the completion event, and a compaction larger than
   * the response budget holds this set past that budget's expiry: the
   * transcript's start Marker stays open and the Session HUD keeps reading
   * "compacting" until the response frame lands (issue #625).
   */
  compacting?: { startedAt: number };
  failure?: RpcFailure;
  initialPrompt: string | null;
  hasRenamed: boolean;
  /** Outstanding auto-title attempt: dispatched at `at`, attempt `n` of
   *  MAX_RENAME_ATTEMPTS; judged against the record's title at later turn
   *  ends (issue #791). */
  titleAttempt: { at: number; n: number } | null;
  plan: PlanStatus | null;
  planReview: { request: PlanReviewRequest; frame: unknown } | null;
  /** The agent's pending propose_experiment select, until Launch or Cancel answers it (issue #567). */
  experimentProposal: { proposal: ExperimentProposal; frame: unknown } | null;
  /** The agent's pending `Allow tool:` select, until Allow or Deny answers it
   *  (issue #681). Routed here instead of extensionQueue; the approval card
   *  renders it while main still counts the frame as a blocking dialog. */
  approvalPrompt: { prompt: ApprovalPrompt; frame: unknown } | null;
  planText: string | null;
  planHtml: string | null;
  /** Exact gate and read sequence that supplied the displayed artifact. */
  planSourceKey: string | null;
  /** Reactive review voice availability; runtime ownership is process-local. */
  planVoice: { ready: boolean; busy: boolean; error: string | null };
  planDeferred: boolean;
  /** PlanReview's local preparation verdict for the current gate (§6 guard). */
  planReadiness: PlanReadiness | null;
  advisorStats: AdvisorStatsView | null;
  mcpStatus: McpRuntimeStatus | null;
  /** The root session's loaded skills/tool roster; null until first observed. */
  capabilities: CapabilitySnapshot | null;
  /**
   * omp's goal state as its last goal response, get_state, or goal_updated
   * reported it (ADR-0046); null = no goal or not yet known. Display state
   * only: omp's runtime in the child owns the goal and its continuation.
   */
  goal: GoalState | null;
  loop: LoopState | null;
  modelPresets: ModelPresetsState | null;
  /**
   * The session's vibe snapshot as the root vibe bridge published it (issue
   * #683): the director's mode flag and worker roster. Display state only —
   * the child process owns omp's vibe runtime; a malformed publish leaves the
   * last good snapshot standing.
   */
  vibe: VibeSnapshot | null;
  /**
   * The session's precise-mode snapshot as the root precise bridge published it
   * (omp 19.6.0, issue #1747). Display state only — the child process owns
   * AgentSession's precise mode state.
   */
  precise: PreciseSnapshot | null;
  /**
   * Current turn's precise-mode auto-correction count (0..PRECISE_MAX_CORRECTIONS);
   * updated on `notice` frames with source "precise", cleared on a new user
   * prompt, abort, or precise mode exit.
   */
  preciseCorrections: { count: number; max: number; lastPrediction: string | null } | null;
  /**
   * The session's side questions (`/btw`) as the bridge published them (issue
   * #682). Display state only: the child process owns the history files. A
   * malformed publish leaves the last good snapshot standing.
   */
  sideQuestions: BtwSnapshot | null;
  /** Ephemeral inline `/btw` aside cards created by `steeringTarget: "aside"` (#1828). */
  asideCards?: BtwAsideCardState[];
  /**
   * The session's `side: true` file commands as the side-commands bridge
   * published them (issue #955). Null until the bridge first publishes.
   */
  sideCommands: SideCommandsSnapshot | null;
  /**
   * Live voice (issue #778) as omp's `live_*` frames reported it. Display
   * state only: the child process owns the realtime session, and the frames
   * replace by (role, turn) — snapshot semantics, never transcript rows.
   */
  live: LiveSnapshot | null;
  /** The verb in flight per agent id; the pane's disabled state reads this. */
  subagentControlBusy: Record<string, SubagentControlAction>;
  /** The last verb's failure line — omp's own sentence, or the update hint; cleared by the next dispatch. */
  subagentControlError: string | null;
  /**
   * This process answered one of omp 19.1's host-control verbs with
   * "Unknown command" (issue #1272): continue / deliver-queue stay
   * off until the process is replaced — a rejected verb is never retried and
   * never re-sent as another verb.
   */
  hostControlsUnsupported?: boolean;
  /**
   * The session's autoresearch snapshot as the root bridge published it
   * (ADR-0030): mode, goal and last tool activity. Display state only — omp's
   * DB is the record of runs, read through the Lab's channels.
   */
  autoresearch: AutoresearchSnapshot | null;
  /** Rate-window snapshot as the limits bridge published it (issue #673); null until first observed. */
  limits: LimitsView | null;
  /** Live approval mode reported by the approval bridge extension (#1971). */
  liveApprovalMode?: ApprovalMode | null;
  /**
   * Per-category context breakdown as the context-breakdown bridge published
   * it (issue #1611, omp ≥ 19.4.7); null until first observed. Display state
   * only — omp owns the category accounting behind `ctx.getContextBreakdown()`.
   */
  contextBreakdown: ContextBreakdownView | null;
  /**
   * The session's omp background jobs as the async-jobs bridge published them
   * (issue #835). Display state only — omp's async job manager owns the jobs;
   * a malformed publish leaves the last good snapshot standing.
   */
  asyncJobs: AsyncJobsSnapshot | null;
  /**
   * Live `async-notify` output notices (issue #1235) keyed `type:id`, fed by
   * omp 19's matching-output custom messages and read by the Jobs pane.
   * Display state only; cleared with the tab, never with the job snapshot.
   */
  asyncNotices: AsyncNoticeFeed;
  /** The kill this client has in flight (one per tab); settled by the snapshot whose result carries its requestId. */
  asyncJobsKill: { requestId: string; jobId: string | null } | null;
  /** The last kill's failure — the bridge's sentence or the rpc error; cleared by the next kill. */
  asyncJobsKillError: string | null;
  /**
   * Whole-session spend as the session-spend bridge published it (issue #866):
   * the root journal plus every subagent transcript, surviving compaction.
   * Null until first observed; the HUD and rail fall back to `stats` then.
   */
  sessionSpend: SessionSpendSnapshot | null;
  /**
   * The composer next-message prediction bridge's last publish (issue #1239):
   * whether a request COULD bill (side turns reachable and omp's effective
   * `composer.predictions` on) plus the latest request's outcome correlated by
   * requestId. Display state only — the child process runs the billed side
   * turn and journals its usage; a malformed publish leaves the last good
   * snapshot standing. The ghost text itself is composer-local state, exactly
   * like the word ghost's: it lives with the draft it belongs to.
   */
  composerPredictions: ComposerPredictionsSnapshot | null;
  /**
   * Latest snapshot from the step-summaries bridge (issue #1689).
   * Keyed by assistant message timestamp; display state only.
   */
  stepSummaries: StepSummariesSnapshot | null;
  /**
   * How prompt-cache warming refreshed the provider, as the newest
   * `cache_warming_*` frame with a reported method observed it (issue #1238).
   * omp 19 only: 18.22.x sends these frames without `method`, and nothing is
   * ever inferred from cache-hit tokens, so older harnesses never set this.
   * Null until such a frame arrives; cleared when the process dies because
   * the successor's warmer may differ.
   */
  cacheWarming: CacheWarmingMethod | null;
  /**
   * The retry layer rotated a credential or waited on a rate window during
   * THIS turn (issue #673): set by auto_retry frames, cleared at the next
   * agent_start, so the chip lives exactly through the turn that experienced it.
   */
  quotaEvent?: { at: number; kind: "rotation" | "wait"; delayMs?: number } | null;
  /**
   * omp switched the session off its pinned model because the pin's provider
   * had no usable credential (issue #1032): set by a credential-reasoned
   * `retry_fallback_applied`, cleared once the converged live model is no
   * longer the fallback candidate — the revert, or any later model change.
   * The chip shows `to` while this is set; prompts run normally, so this is
   * NOT a model hold (#970 honesty rule: never claim the pin when diverged).
   */
  credentialFallback?: CredentialFallback | null;
  /**
   * omp's spend-cap stop (issue #952): set when a prompt_result carries
   * `error.code: "cost_cap"`; cleared at the next agent_start (omp admitted a
   * turn, so the cap was raised) and when the process is disposed. `message`
   * is omp's own text ("Cost cap reached: this session spent $X of its $Y
   * cap …"); omp-ui never recomputes it — the HUD spend total (ADR-0056) and
   * omp's gate counter are different sums.
   */
  costCap?: { message: string; at: number } | null;
  /** How the roster read went; the viewer's own state machine (issue #374). */
  capabilitiesLoad:
    | "idle"
    | "loading"
    | "available"
    | "starting"
    | "bridge-unavailable"
    | "terminal"
    | "not-live"
    | "missing-session"
    | "error";
  /**
   * The one tool enable/disable this session has in flight, recorded against
   * the roster identity it was issued from; null when idle (issue #379). It
   * lives in the tab, not in the viewer, so closing and reopening the modal
   * cannot issue a second mutation for the same session, and so a result that
   * arrives after the process or session moved on can be recognised as late.
   */
  capabilitiesToolPending?: CapabilitiesToolPending | null;
  /**
   * The outcome of the last mutation this tab attempted that did NOT land,
   * kept for the Tools tab's live region (issue #379). `applied` is absent by
   * construction: a confirmed change is told by the roster itself, never by a
   * duplicated flag.
   */
  capabilitiesToolFeedback?: CapabilitiesToolFeedback | null;
  advisorReply: boolean;
}

/** The turn's terminal assistant message end; drives settle target and stall classification. */
export interface LastTurnMeta {
  stopReason?: string;
  errorMessage?: string;
  errorId?: number;
  /** omp 19.1.1 (`AssistantMessage.requestId`): Anthropic's `request-id` for
   *  the failed turn, quotable at provider support (issue #1291). Absent on an
   *  older binary and on providers that report none. */
  requestId?: string;
  /** The terminal assistant text carried a server repetition-halt notice (issue #839). */
  repetitionStop?: boolean;
}

export type SidebarSessionState =
  | "working"
  /** Run open, paused: only background work (jobs, child agents, queued peer
   *  messages) can wake it (issue #1204). Between working and idle. */
  | "awaiting-work"
  | "awaiting-answer"
  | "stalled"
  | "ready"
  | "starting"
  | "error"
  | LiveState;

export interface DeleteConfirmation {
  tabId: string;
  title: string;
  running: boolean;
  hasFiles: boolean;
  worktreeBranch: string | null;
  /** The worktree record's base; null for non-worktree sessions and pre-field records. */
  worktreeBase: string | null;
  /** The checkout's path; lets the dialog read the worktree's dirtiness (issue #388). */
  worktreePath: string | null;
  /** Plan-handoff descendants deleted with this session; empty = plain delete (issue #309). */
  cascade: PlanHandoffDescendant[];
  /** True iff this session's worktree is unshared, clean, and 0 commits ahead of its base. */
  worktreeEmptyClean?: boolean;
}

/** One row of a bulk Delete (issue #988): the single-delete facts, per row. */
export interface BulkDeleteRow {
  tabId: string;
  title: string;
  running: boolean;
  worktreeBranch: string | null;
  worktreePath: string | null;
  cascade: PlanHandoffDescendant[];
}

/** A bulk Delete awaiting confirmation (issue #988): every selected row it erases. */
export interface BulkDeleteConfirmation {
  rows: BulkDeleteRow[];
}

/**
 * One destructive/disruptive session decision awaiting a DOM confirmation
 * (issue #373). Data-only: no promise resolver or callback lives in state —
 * the dialog calls back into the store actions by id. `id` is the
 * confirmation's own identity, so a subject's id travels under its own name.
 */
export type LifecycleConfirmationChoice =
  /** Settle that would interrupt a running turn (issue #1005): every requested
   *  row in `tabIds`, the mid-turn ones named in `runningTitles` (request order). */
  | { kind: "settle-running"; tabIds: string[]; runningTitles: string[] }
  | {
      kind: "switch-mode";
      tabId: string;
      title: string;
      fromMode: SessionMode;
      mode: SessionMode;
    }
  | { kind: "remove-project"; projectPath: string; instanceId: string | null }
  | { kind: "remove-remote-instance"; instanceId: string; nickname: string }
  | {
      /** Resume a session that is not running while a fork of it runs on the
       *  same host (CONTEXT.md **Fork**). The dialog's default opens
       *  `forkTabId` (newest live fork); accepting replays `via` with the fork
       *  check off. `restore` carries resumeDead's PTY restore flag. */
      kind: "resume-forked-source";
      tabId: string;
      title: string;
      forkTabId: string;
      forkTitle: string;
      /** Live forks beyond `forkTabId`. */
      otherForks: number;
      via: "open" | "resume";
      restore: boolean;
    }
  | {
      /** Rewind the live tab to one user prompt via omp's in-place `branch`
       *  (issue #680). `entryId` stays valid even if the leaf moves: entries
       *  are never deleted. `laterTurns` is the dialog's count of discarded
       *  transcript rows. */
      kind: "rewind";
      tabId: string;
      entryId: string;
      laterTurns: number;
      editResend: boolean;
    }
  | {
      /** Jump the live tab's leaf onto another tree entry through the tree
       *  bridge (issue #680, Phase 2). `summarize` asks omp for a summary
       *  turn across the abandoned tail. */
      kind: "navigate";
      tabId: string;
      entryId: string;
      summarize: boolean;
      laterTurns: number;
    }
  | {
      /** Fork the live tab at one entry via omp's native `fork` RPC
       *  (issue #717): the tab moves to a new session file holding the
       *  path through `entryId` (inclusive); the source file is untouched.
       *  `laterTurns` = entries leaving the current branch, counted the
       *  rewind way — on-path rows count the tail, off-path rows the
       *  divergent current branch. */
      kind: "fork";
      tabId: string;
      entryId: string;
      laterTurns: number;
    }
  | {
      /** Carry every stored credential to or from another host, or write/read
       *  a bundle file (issue #888). Mandatory gate before any credential
       *  touches disk: the body spells out that the bundle is plaintext.
       *  `targetLabel` names the peer for display (nickname or chosen path);
       *  `instanceId` carries it only for the two instance-to-instance arms. */
      kind: "carry-auth";
      action: "to-instance" | "from-instance" | "save-file" | "import-file";
      targetLabel: string;
      instanceId?: string;
    }
  | {
      /** Fleet remote version update — the omp-binary arm. The mandatory gate
       *  names the member and the version hop (`targetVersion` null = latest);
       *  live sessions on the member keep the binary they started with. The
       *  body spells out the join transport exactly like rollout-keys does. */
      kind: "fleet-update-omp";
      machineKey: string;
      machineNickname: string | null;
      currentVersion: string | null;
      targetVersion: string | null;
    }
  | {
      /** Fleet remote version update — stage the app package. Nothing installs
       *  until the apply arm runs at the member's next quit. */
      kind: "fleet-stage-app";
      machineKey: string;
      machineNickname: string | null;
      version: string | null;
    }
  | {
      /** Fleet remote version update — apply the staged package at the member's
       *  next quit (never a restart from a fleet request). `liveSessions` is the
       *  count the body names; accepting with any live sessions IS the user's
       *  "Install when I quit" choice, so the request carries them through. */
      kind: "fleet-apply-app";
      machineKey: string;
      machineNickname: string | null;
      liveSessions: number;
    }
  | {
      /** Update all (issue #990): the per-member update on every member this app
       *  holds Full control on — omp first, then omp-ui staged and armed for each
       *  member's next quit. `eligible` names the count the body states; live
       *  sessions keep running, so accepting IS the "Install when I quit" choice. */
      kind: "fleet-update-all";
      eligible: number;
      skipped: number;
    }
  | {
      /** Provider key rollout to one fleet member (issue #905). Mandatory gate: the body
       *  names the count, the member, and whether the join transport is encrypted. Values
       *  never reach the renderer; main reads them at confirm time. */
      kind: "rollout-keys";
      instanceId: string;
      targetLabel: string;
      envNames: string[];
      encrypted: boolean;
    }
  | {
      /** Project copy to one fleet member (issue #992). Mandatory gate: the body names
       *  the project, the member, how many gitignored files leave this computer, and
       *  whether the join transport is encrypted. Only file names ride the renderer;
       *  main reads the bytes at confirm time. */
      kind: "copy-project";
      instanceId: string;
      targetLabel: string;
      projectCwd: string;
      projectName: string;
      files: string[];
      encrypted: boolean;
    };

export type LifecycleConfirmation = {
  /** Identity across renders: stale button/Escape invocations must not act. */
  id: string;
  /** True while the accepted effect is in flight: dismissals become no-ops. */
  busy: boolean;
} & LifecycleConfirmationChoice;

/** One backend failure awaiting acknowledgment (issue #373, replaces alert). */
export interface ErrorNotice {
  id: string;
  message: string;
}

export type SettingsPage =
  | "general"
  | "appearance"
  | "keyboard"
  | "updates"
  | "remote"
  | "webhooks"
  | "remote-instances"
  | "providers"
  | "memory"
  | "knowledge-vault"
  | "omp"
  | "council"
  | "routines"
  | "artifacts"
  | "swarm"
  | "experimental"
  | "people"
  | "advanced"
  | "about";

export type DiffPaneScope = "turn" | "branch";

export interface DiffPaneOpenOptions {
  scope?: DiffPaneScope;
  anchorId?: string | null;
  selectedPath?: string | null;
}

export interface DiffPaneView {
  open: boolean;
  fullscreen: boolean;
  scope: DiffPaneScope;
  anchorId: string | null;
  selectedPath: string | null;
  focusNonce: number;
  viewedPaths: readonly string[];
}

export interface EditorLineSelection {
  /** 1-based start line to scroll into view and highlight. */
  line: number;
  /** Optional 1-based inclusive end line. */
  endLine?: number;
}

export interface EditorFileEntry {
  /** Normalized file path key (session-relative when inside cwd). */
  path: string;
  /** Optional highlighted line or range from the most recent jump. */
  selection?: EditorLineSelection | null;
}

export interface EditorPaneOpenOptions {
  path?: string;
  line?: number;
  endLine?: number;
}

export interface EditorPaneView {
  open: boolean;
  fullscreen: boolean;
  openFiles: readonly EditorFileEntry[];
  activePath: string | null;
  jumpNonce: number;
}

export type CompactSurface =
  | "sessions"
  | "session-card"
  | "session-actions"
  | "composer-options"
  | "browser-pane"
  | "device-pane"
  | "diff-pane"
  | "editor-pane";

/** One request for a session's agent to commit the checkout. */
export interface CommitRequest {
  action: CommitAction;
  phase: "waiting" | "sending" | "running";
}

export type RemoteTab = "triage" | "sessions" | "hosts";
export type RemoteHostFilter = string | null;

export type CompactionMethodsLoad =
  | { status: "unloaded" }
  | { status: "loading" }
  | { status: "loaded"; methods: string[] }
  | { status: "failed"; message: string };

export interface SettingsSlice {
  setArtifactLibraryEnabled(on: boolean): Promise<void>;
  /** The settings modal's legacy/compat open page, or null while closed. */
  settingsPage: SettingsPage | null;
  /** Authoritative view state of the unified Settings modal (Global + Project). */
  settingsTarget: SettingsTarget | null;
  remote: RemoteState;
  /** Webhooks settings and audit list (issue #997); host-local, never proxied. */
  webhooks: WebhooksState;
  /** MCP endpoint clients and call audit list (issue #996); host-local, never proxied. */
  mcpEndpoint: McpEndpointState;
  compactionMethods: CompactionMethodsLoad;
  /**
   * Effective compaction threshold keys per project, from the settings read.
   * `null` = the read failed (no notch); absent key = not read yet (no notch).
   */
  compactionSettings: Record<string, CompactionThresholdSettings | null>;
  /** Effective `steeringTarget` (`"steer"` | `"aside"`) cached per projectCwd (#1828). */
  steeringTargetSettings: Record<string, "steer" | "aside">;
  /** Effective `live.provider` / `live.endpoint` / `live.model` cached per projectCwd (#1829, #1878). */
  liveProviderSettings: Record<
    string,
    { provider: string | null; endpoint: string | null; model: string | null }
  >;
  openSettings(page?: SettingsOpenInput, subTab?: string, focusKey?: string): void;
  setSettingsTarget(target: SettingsTarget): void;
  setSettingsScope(scope: SettingsScope): void;
  setSettingsProject(projectCwd: string, instanceId: string | null): void;
  closeSettings(): void;
  replaceRemote(remote: RemoteState): void;
  replaceWebhooks(webhooks: WebhooksState): void;
  replaceMcpEndpoint(state: McpEndpointState): void;
  setDefaultMode(mode: SessionMode): Promise<void>;
  setDefaultAgentMode(mode: AgentMode): Promise<void>;
  setWorkspacePolicy(policy: WorkspacePolicy): Promise<void>;
  ensureCompactionMethods(): Promise<void>;
  setDefaultCompactionMethod(method: string | null): Promise<void>;
  setPlanFormat(format: PlanFormat): Promise<void>;
  setHibernateIdleMinutes(minutes: number): Promise<void>;
  setStreamStallAbortSeconds(seconds: number): Promise<void>;
  setAdvisorAutoReply(on: boolean): Promise<void>;
  setStallAutoContinue(on: boolean): Promise<void>;
  setDesktopNotifications(on: boolean): Promise<void>;
  /** Play a synthesized cue alongside each desktop notification; default on. */
  setDesktopNotificationSounds(on: boolean): Promise<void>;
  setHtmlArtifactScripts(on: boolean): Promise<void>;
  /** Gives new and resumed sessions the omp-ui_device tool (issue #1006); default off. */
  setDeviceAgentAccess(on: boolean): Promise<void>;
  setRenderUiAgentAccess(on: boolean): Promise<void>;
  setRenderHtmlAgentAccess(on: boolean): Promise<void>;
  setSessionToolsAgentAccess(on: boolean): Promise<void>;
  setProjectToolsAgentAccess(on: boolean): Promise<void>;
  setChatHostToolOverride(group: HostToolGroup, pref: HostToolPreference): Promise<void>;
  /** Gives new and resumed sessions the omp-ui_theme_save tool (issue #1168); default off. */
  setThemeAgentAccess(on: boolean): Promise<void>;
  /** Gives new and resumed sessions the omp-ui_issue_draft / omp-ui_issue_file tools (ADR-0095); default off. */
  setIssueAgentAccess(on: boolean): Promise<void>;
  /** Gives interactive native sessions started or resumed afterwards omp-ui_secret_exec / omp-ui_secret_http (ADR-0105); default off. */
  setSecretAgentAccess(on: boolean): Promise<void>;
  /** Desktop-local opt-in to view/edit files outside the project root in the Editor pane (#1693); default off. */
  setEditorAllowOutsideProject(on: boolean): Promise<void>;
  /** Enables or disables an MCP server globally in omp-ui preferences (issue #1567). */
  setGlobalMcpServerEnabled(name: string, enabled: boolean): Promise<void>;
  setTelemetryModelsEnabled(on: boolean): Promise<void>;
  setTelemetryThemesEnabled(on: boolean): Promise<void>;
  setDefaultAdvisor(on: boolean): Promise<void>;
  setDefaultAutoThinking(on: boolean): Promise<void>;
  setSubagentModelInheritByDefault(on: boolean): Promise<void>;
  setSkipDeleteConfirmation(skip: boolean): Promise<void>;
  /** Opt out of the "Stop the agent?" confirmation (issue #925). */
  setSkipTerminateConfirmation(skip: boolean): Promise<void>;
  setExperimentsEnabled(on: boolean): Promise<void>;
  /** Autoresearch RPC bridge gate (issue #1052); default off. */
  setAutoresearchEnabled(on: boolean): Promise<void>;
  /** Routines gate (ADR-0100); default off. Host-local, never proxied. */
  setRoutinesEnabled(on: boolean): Promise<void>;
  setPersistentAgentsEnabled(on: boolean): Promise<void>;
  setNativeSharingEnabled(on: boolean): Promise<void>;
  /** Experimental /swarm orchestration gate (ADR-0103, #1492); default off. Host-local, never proxied. */
  setSwarmEnabled(on: boolean): Promise<void>;
  /** Default spend cap in USD for new swarms; null = uncapped. Host-local, never proxied. */
  setSwarmDefaultSpendCapUsd(capUsd: number | null): Promise<void>;
  /** Default per-role model selectors for /swarm (issue #1495). Host-local, never proxied. */
  setSwarmModels(models: SwarmRoleModels): Promise<void>;
  /** Experimental linked plan-to-build review loop mode (issue #1690). */
  setPlanReviewLoopMode(mode: PlanReviewLoopMode): Promise<void>;
  /** Max automated exchanges for linked plan-to-build review loops (1..20). */
  setPlanReviewLoopMaxExchanges(maxExchanges: number): Promise<void>;
  /** Host-wide default per-run routine spend caps in USD (0 = uncapped). */
  setRoutineSpendDefaults(warnUsd: number, maxUsd: number): Promise<void>;
  /** Council subsystem gate (issue #1052); default on; enabling seeds an
   * authored-empty global roster from favorites (main owns the seed). */
  setCouncilEnabled(on: boolean): Promise<void>;
  /** Settle worktree sessions once their pull requests merge (issue #985); default on. */
  setAutoSettleMergedPullRequests(on: boolean): Promise<void>;
  /** Days to keep Settled owned sessions before automatic pruning (issue #1702); null = off. */
  setSettledRetentionDays(days: number | null): Promise<void>;
  /** Open in VS Code over Remote-SSH (issue #995); default off. */
  setRemoteVsCodeEnabled(on: boolean): Promise<void>;
  /** Shows/hides the composer mic button app-wide (issue #647). */
  setVoiceInputEnabled(on: boolean): Promise<void>;
  /** The app-wide dictation model; null auto-resolves at call time. */
  setSttModel(model: string | null): Promise<void>;
  /** One role's app-wide audio device (issue #857); null = OS default. */
  setAudioDevice(role: AudioDeviceRole, id: string | null): Promise<void>;
  /** The fixed-mode theme. */
  setThemeId(id: string): Promise<void>;
  /** Fixed theme, or follow the OS scheme between the light and dark picks (issue #999). */
  setThemeMode(mode: ThemeMode): Promise<void>;
  setLightThemeId(id: string): Promise<void>;
  setDarkThemeId(id: string): Promise<void>;
  /** Host-gated VS Code import (issue #999); resolves the gate's verdict, never rejects on a failed gate. */
  importVsCodeTheme(files: VsCodeThemeFileInput[]): Promise<VsCodeImportResult>;
  /** Host-gated save of an authored theme (issue #1168); resolves the gate's verdict, never rejects on a failed gate. */
  saveStoredTheme(draft: StoredThemeDraft): Promise<SaveStoredThemeResult>;
  removeStoredTheme(id: string): Promise<void>;
  /** Theme repositories (#1178): host-validated; resolves the verdict, never rejects on a refusal. */
  addThemeRepository(input: string): Promise<ThemeRepositoryAddResult>;
  removeThemeRepository(repository: string): Promise<void>;
  browseThemeRepository(repository: string, refresh: boolean): Promise<ThemeRepositoryListingResult>;
  installRepositoryTheme(request: RepositoryThemeInstallRequest): Promise<SaveStoredThemeResult>;
  /** One uninstalled repository theme's backdrop for Preview (#1182); nothing is stored. */
  previewRepositoryThemeBackdrop(request: RepositoryThemeInstallRequest): Promise<RepositoryThemeBackdropResult>;
  /** Lets one installed theme's scene animate (#1178). */
  setStoredThemeMotion(id: string, on: boolean): Promise<void>;
  /** Lists or hides the official theme repository under Show (#1209). */
  setOfficialThemes(on: boolean): Promise<void>;
  setFontFamilyId(id: string): Promise<void>;
  setTranscriptWidth(width: TranscriptWidth): Promise<void>;
  setTranscriptStyle(style: TranscriptStyle): Promise<void>;
  setGlassChrome(level: GlassChrome): Promise<void>;
  /** Lets a theme's scene animate (issue #1168); default on. */
  setBackdropMotion(on: boolean): Promise<void>;
  /** Replaces the rebound app shortcuts (issue #998); rejects on a host refusal so the Keyboard page shows it. */
  setKeybindings(overrides: KeybindingOverrides): Promise<void>;
  setAppUpdateCheckOnLaunch(on: boolean): Promise<void>;
  setAppUpdateTrain(train: UpdateTrain): Promise<void>;
  /** Voice vault note bodies take (#793); reaches sessions started afterwards. */
  setVaultNoteVoice(voice: VaultNoteVoice): Promise<void>;
  /** Knowledge vault registry (issue #764); always the local backend, which on a web client is the host's (#759). Rejects so the picker shows the refusal inline. */
  addVault(path: string): Promise<void>;
  /** Null after a reported failure. */
  importVaults(ids: string[]): Promise<{ added: string[]; skipped: string[] } | null>;
  removeVault(name: string): Promise<void>;
  setDefaultWriteVault(name: string): Promise<void>;
  /** Rejects so the home-folder field shows the refusal inline. */
  setVaultHomeFolder(name: string, homeFolder: string): Promise<void>;
  setVaultWritesOutsideHome(name: string, on: boolean): Promise<void>;
  openVault(name: string, file: string | null): Promise<void>;
  setOmpUpdateCheckOnLaunch(on: boolean): Promise<void>;
  setOmpAutoUpgrade(on: boolean): Promise<void>;
  clearDismissedAppUpdate(): Promise<void>;
  clearDismissedOmpUpdate(): Promise<void>;
  setRemoteEnabled(on: boolean): Promise<void>;
  setRemoteBind(bind: RemoteBind): Promise<void>;
  setRemotePort(port: number): Promise<void>;
  setRemoteTlsMode(mode: RemoteTlsMode): Promise<void>;
  setRemoteAdvertiseLan(on: boolean): Promise<void>;
  setRemotePublicOrigin(origin: string): Promise<void>;
  regenerateRemoteToken(): Promise<void>;
  setRemotePassword(password: string): Promise<void>;
  clearRemotePassword(): Promise<void>;
  /** Joins a remote instance (issue #416); rejects so the form shows the message inline. */
  addRemoteInstance(input: RemoteInstanceInput): Promise<void>;
  updateRemoteInstance(id: string, patch: RemoteInstancePatch): Promise<void>;
  removeRemoteInstance(id: string): Promise<void>;
  reconnectRemoteInstance(id: string): Promise<void>;
  /** Re-reads a joined instance's session list; dials now from any other status (#658). */
  refreshRemoteInstanceState(id: string): Promise<void>;
  setWebhooksEnabled(on: boolean): Promise<void>;
  /** Resolves with the secret, shown once; rejects so the form shows the message inline. */
  createWebhook(input: WebhookInput): Promise<WebhookSecretReveal>;
  updateWebhook(id: string, patch: WebhookPatch): Promise<void>;
  /** Resolves with the new secret, shown once; rejects so the page shows the message inline. */
  rotateWebhookSecret(id: string): Promise<WebhookSecretReveal>;
  removeWebhook(id: string): Promise<void>;
  clearWebhookDeliveries(): Promise<void>;
  setMcpEndpointEnabled(on: boolean): Promise<void>;
  /** Resolves with the token, shown once; rejects so the form shows the message inline. */
  createMcpClient(input: McpClientInput): Promise<McpTokenReveal>;
  updateMcpClient(id: string, patch: McpClientPatch): Promise<void>;
  /** Resolves with the new token, shown once; rejects so the page shows the message inline. */
  rotateMcpToken(id: string): Promise<McpTokenReveal>;
  removeMcpClient(id: string): Promise<void>;
  clearMcpCalls(): Promise<void>;
  readOmpSettings(projectCwd: string | null): Promise<OmpSettingsSnapshot>;
  ensureCompactionSettings(projectCwd: string): Promise<void>;
  ensureSteeringTargetSetting(projectCwd: string): Promise<void>;
  ensureLiveProviderSetting(projectCwd: string): Promise<void>;
  writeOmpSetting(key: string, value: OmpSettingValue): Promise<void>;
  /** The installed omp's own web-search provider ids (ADR-0027); never a curated list. */
  readWebSearchProviders(): Promise<WebSearchProviderSnapshot>;
  /** The installed omp's STT catalog for the dictation picker (issue #647). */
  readSttModels(): Promise<SttModelSnapshot>;
  /** The machine's audio devices for the audio-device picker (issue #855). */
  readAudioDevices(): Promise<AudioDevicesSnapshot>;
  readProviderKeys(projectCwd: string | null): Promise<ProviderKeysSnapshot>;
  /** The installed omp's judge-kind catalog for the judge role row (issue #669). */
  readJudgeModels(): Promise<JudgeModelSnapshot>;
  /** The installed omp's tts-kind catalog for the speech role row (issue #1816). */
  readTtsModels(): Promise<TtsModelSnapshot>;
  /** The installed omp's chat-kind catalog for the model-role browse picker (#797, #1306). */
  readChatModels(instanceId?: string | null): Promise<ModelCatalogSnapshot>;
  readModelCompat(provider: string, id: string): Promise<ModelCompatState>;
  writeModelCompat(
    provider: string,
    id: string,
    value: boolean | null,
    revision: string,
  ): Promise<ModelCompatState>;
  setProviderKey(
    projectCwd: string | null,
    envName: string,
    value: string,
  ): Promise<ProviderKeysSnapshot>;
  clearProviderKey(projectCwd: string | null, envName: string): Promise<ProviderKeysSnapshot>;
  providerOAuth: ProviderOAuthState;
  replaceProviderOAuth(state: ProviderOAuthState): void;
  readProviderOAuth(): Promise<ProviderOAuthStatus[]>;
  startProviderOAuth(id: string): Promise<void>;
  submitProviderOAuthInput(value: string): Promise<void>;
  cancelProviderOAuth(): Promise<void>;
  signOutProviderOAuth(id: string, credentialId: number): Promise<ProviderSignOutResult>;
}

export interface UpdatesSlice {
  appUpdate: AppUpdateState;
  ompUpdate: OmpUpdateState;
  replaceAppUpdate(appUpdate: AppUpdateState): void;
  replaceOmpUpdate(ompUpdate: OmpUpdateState): void;
  checkOmpUpdate(): Promise<void>;
  downloadOmpUpdate(): Promise<void>;
  dismissOmpUpdate(version: string, remember: boolean): Promise<void>;
  checkAppUpdate(): Promise<void>;
  downloadAppUpdate(): Promise<void>;
  openAppUpdateReleaseNotes(): Promise<void>;
  showAppUpdateDownload(): Promise<void>;
  restartForAppUpdate(confirmed?: boolean): Promise<AppUpdateRestartResult>;
  setAppUpdateInstallOnQuit(on: boolean): Promise<void>;
  dismissAppUpdate(version: string, remember: boolean): Promise<void>;
}

export interface BranchActivity {
  /** Any listBranches is in flight — gates the pull/push rows. */
  refreshing: boolean;
  /**
   * A refresh that fetches the configured upstream is in flight — the sole
   * trigger for the popover's `composer.branch.refreshing` row (issue #506).
   * A local reload must not claim upstream work.
   */
  fetching: boolean;
  pulling: boolean;
  /** A push of some branch of this repo is in flight (issue #414). */
  pushing: boolean;
}

/**
 * A terminal-only omp flow staged for the tab's console drawer (issue #243).
 * The drawer runs omp's TUI for as long as this entry exists; `key` forces a
 * respawn when a second handoff is staged into an already-open drawer.
 */
export interface TuiHandoff {
  line: string;
  key: number;
  phase: "running" | "exited";
}

/**
 * The Lab main-pane surface (CONTEXT.md "Lab"): which projects it scopes and,
 * when set, the one experiment whose detail view is open. `null` on the store
 * means the Lab is closed; any tab activation through `focusOn` closes it.
 */
export interface LabView {
  /** null = every project; otherwise one project's experiments. */
  projectCwd: string | null;
  instanceId: string | null;
  /** Detail view target; null = overview. */
  experiment: {
    projectCwd: string;
    instanceId: string | null;
    /** The owned worktree session whose checkout's DB holds it; null = the project checkout. */
    tabId: string | null;
    experimentId: number;
  } | null;
}

/** Cached `autoresearch:overview` answer for one project (keyed by projectKey). */
export interface ExperimentsCache {
  load: "idle" | "loading" | "ready" | "error";
  result: ProjectExperiments | null;
  /** Keyed `${tabId ?? ""}:${experimentId}`. */
  detail: Record<string, { load: "loading" | "ready" | "error"; value: ExperimentDetail | null }>;
  error: string | null;
  revision: number;
}

/** What the New experiment dialog submits: init_experiment's parameters plus the launch's own fields. */
export interface NewExperimentSpec {
  goal: string;
  metric: string;
  unit: string;
  direction: "lower" | "higher";
  /** null = the agent writes ./autoresearch.sh itself. */
  command: string | null;
  scopePaths: string[];
  offLimits: string[];
  constraints: string[];
  maxIterations: number | null;
  /** Not an init_experiment parameter: what the proposing agent learned, appended to the kickoff. null from the blank form. */
  brief: string | null;
  model: ModelInfo | null;
  /** null = launch at the project checkout (not a git repo). */
  worktree: { mint: { branch: string; baseRef: string | null; baseBranch: string | null } } | null;
}

export interface LabSlice {
  lab: LabView | null;
  experimentDialog: { projectCwd: string; instanceId: string | null; proposalTabId?: string } | null;
  /** By projectKey(instanceId, projectCwd). */
  experiments: Record<string, ExperimentsCache>;
  /**
   * Opens the Lab overview (null = all projects). With `focus.tabId`, opens the
   * detail of that tab's linked experiment when the cache already knows it,
   * else the overview scoped to the tab's project.
   */
  openLab(projectCwd?: string | null, instanceId?: string | null, focus?: { tabId: string }): void;
  openLabExperiment(target: NonNullable<LabView["experiment"]>): void;
  closeLab(): void;
  openExperimentDialog(projectCwd: string, instanceId?: string | null, proposalTabId?: string): void;
  closeExperimentDialog(): void;
  /** Holds the proposal on its tab; opens the dialog for it when none is open, else it waits its turn. */
  acceptExperimentProposal(tabId: string, proposal: ExperimentProposal, frame: unknown): void;
  /** Answers the pending select (skipping the send when the tab's process has exited) and clears it. False when none is pending. */
  answerExperimentProposal(tabId: string, value: string): boolean;
  /**
   * Starts the interview: in `inTab` when given (a live rpc-ui tab), else in a
   * fresh rpc-ui session for the project. Closes any open experiment dialog first.
   */
  startExperimentInterview(projectCwd: string, instanceId: string | null, description: string, inTab?: string): Promise<void>;
  /** Guarded by a per-project generation so a late reply never overwrites a newer one. */
  loadExperiments(projectCwd: string, instanceId?: string | null): Promise<void>;
  loadExperimentDetail(target: NonNullable<LabView["experiment"]>): Promise<void>;
  /**
   * Spawns the experiment session (worktree when `spec.worktree`), waits for
   * ready, applies the model, arms omp's mode with bare `/autoresearch`, then
   * sends the kickoff prompt. Throws on spawn failure so the dialog renders
   * the message inline (like newWorktreeSession). With `gate`, a successful
   * spawn answers the proposing tab's blocked select with the spec as launched.
   */
  newExperiment(
    projectCwd: string,
    spec: NewExperimentSpec,
    instanceId?: string | null,
    gate?: { tabId: string },
  ): Promise<void>;
  /** `/autoresearch off` on a live rpc-ui tab; refused with an error notice otherwise. */
  stopExperiment(tabId: string): Promise<void>;
  /** Prompts a fresh segment (init_experiment new_segment) on a live rpc-ui tab. */
  startNewSegment(tabId: string): Promise<void>;
}

/** The Stats main-pane selection. Tab activation through `focusOn` closes it. */
export type StatsView = StatsQuery;

export interface StatsSlice {
  stats: StatsView | null;
  openStats(query?: StatsQuery): void;
  setStatsQuery(query: StatsQuery): void;
  closeStats(): void;
}

/**
 * The Fleet main-pane surface (CONTEXT.md "Fleet", issue #899): the last
 * machine read. `null` on the store means the surface is closed; any tab
 * activation through `focusOn` closes it, like the Stats view.
 */
export interface FleetView {
  /** null until the first `fleet:machines` read lands. */
  machines: FleetMachine[] | null;
  loading: boolean;
  /** The last read's failure; shown in the view, never as an error notice (it polls). */
  error: string | null;
  /** This machine's own fleet audit ring (#901); null until the first read. */
  audit: FleetAuditEntry[] | null;
  /** The current or last Update all run (issue #990); null before the first. */
  updateAll: FleetUpdateAllRun | null;
}

/** What a Retry re-sends for one unknown-outcome dispatch: the request and its one target. */
export interface FleetRetryEntry {
  req: FleetDispatchRequest;
  pick: FleetTargetPick;
}

/** One sibling session considered when keeping a batch winner and settling the rest. */
export interface FleetBatchSibling {
  tabId: string;
  nickname: string | null;
  online: boolean;
  live: boolean;
}

export interface FleetSlice {
  fleet: FleetView | null;
  /**
   * In-memory only, by dispatchId: the request behind each unknown outcome
   * this renderer dispatched. A reload forgets the prompt, so a pending row
   * without an entry offers Dismiss only.
   */
  fleetLastRequests: Record<string, FleetRetryEntry>;
  openFleet(): void;
  closeFleet(): void;
  refreshFleet(): Promise<void>;
  /** The open fleet terminal shown in the main pane (issue #991); null when none is. */
  fleetTerminal: string | null;
  /** Asks main to open a terminal on member `machineKey`, then shows it; a refusal becomes an error notice. */
  openFleetTerminal(machineKey: string, cols: number, rows: number): Promise<void>;
  showFleetTerminal(terminalId: string): void;
  /** Ends the member's shell and forgets the terminal. */
  closeFleetTerminal(terminalId: string): Promise<void>;
  /** Null when the dispatcher rejected the whole request (reported as an error notice). */
  dispatchFleet(req: FleetDispatchRequest): Promise<FleetDispatchResult | null>;
  setFleetPlacement(machineKey: string, pref: PlacementPreference): Promise<void>;
  setFleetAgentHostTools(on: boolean): Promise<void>;
  /** The declared clone/register roots (issue #901), whole-list set. */
  setFleetProjectRoots(roots: string[]): Promise<void>;
  /** User-declared machine capability tags, whole-list set. */
  setFleetMachineTags(tags: string[]): Promise<void>;
  /** Re-sends one unknown outcome to its one machine, reusing both ids (the owner dedupes). */
  retryFleetDispatch(pending: FleetPendingDispatch): Promise<void>;
  dismissFleetDispatch(dispatchId: string): Promise<void>;
  /** Mint a one-time pairing invite on this machine; null on error (reported via reportError). */
  createFleetPairingInvite(ttlMs?: number | null): Promise<FleetPairingInviteView | null>;
  /** Revoke one paired peer on this machine and close its active sockets. */
  revokeFleetPeer(peerId: string): Promise<void>;
  /** Accept a pending mutual-join return invite received during pairing. */
  acceptFleetReturnInvite(inviteId: string): Promise<void>;
  /** Dismiss a pending mutual-join return invite. */
  dismissFleetReturnInvite(inviteId: string): Promise<void>;
  /** Pulls a remote fleet session's branch into the matching local checkout; null on transport error. */
  pullFleetBranch(tabId: string, localBranchName?: string | null, opts?: FleetPullBranchOptions): Promise<FleetPullBranchResult | null>;
  /** Keeps the chosen batch winner open and settles reachable live siblings, reporting skipped offline members once. */
  keepBatchWinner(winnerTabId: string, siblings: readonly FleetBatchSibling[]): Promise<void>;
}

/**
 * One tab's Multiplayer posture (issue #686): `off` = no host this tab (omp
 * exposes none or `/collab stop` ran), `sharing` carries the registry row's
 * state. Native tabs cannot host at all — omp's command lives in the TUI —
 * a fact the dialog reads from tab mode, not from this map.
 */
export type CollabTabView = { kind: "off" } | { kind: "sharing"; state: CollabTabState };

/**
 * Sidebar badge for live voice park/resume (#811): the reactive mirror of
 * the runtime's `liveArmed` / `liveParked` / `livePendingFeedback` flags —
 * `patchRuntime` fires no store update, so the sidebar row reads this map.
 * A tab with no entry has nothing to show.
 */
export interface LiveVoiceBadge {
  armed: boolean;
  parked: boolean;
  pending: boolean;
  /** Hold-to-talk held (or talk-lock active); the capsule's active talking state. */
  talking: boolean;
  /** Talk-lock latched (ADR-0109): survives window blur until explicitly unlocked. */
  talkLocked?: boolean;
  /** Buffered STT turn is currently finalizing in-flight phrase transcriptions. */
  transcribing?: boolean;
  /** Raw WebRTC server VAD closed a user turn while the user was still holding talk. */
  turnSplit?: boolean;
}

/** One Settle action's undo record (issue #980): every session it settled, in request order. */
export interface SettleUndoEntry {
  id: string;
  /** `merged`: the owning host settled these because their pull requests merged (issue #985). */
  cause?: "merged";
  sessions: Array<{
    tabId: string;
    title: string;
    /** Had a process: undo resumes it. A dormant snoozed row only gets its snooze back. */
    wasLive: boolean;
    /** The snooze the settle cleared, restored on undo. */
    snoozed: boolean;
    snoozedUntilMs: number | null;
  }>;
}

/**
 * The chip attachments one prompt carries (ADR-0092 collapses the old
 * positional tail): every wire block behind prose, documents, and images —
 * annotations (ADR-0077), session references (ADR-0085), artifact grants, and
 * artifact refresh requests. Sent as one object so a caller names what it has.
 */
export interface PromptAttachments {
  reviewSelection?: ReviewSelection;
  sharedDocSelection?: SharedDocSendSelection;
  annotations?: Annotation[];
  references?: SessionReference[];
  artifactReferences?: ArtifactReference[];
  refreshes?: ArtifactRefreshEntry[];
  /** Opaque session-scoped uploadIds submitted by a Native Multiplayer participant guest. */
  guestAttachmentIds?: string[];
}

/** What one tab's Side questions page shows and holds. */
export interface SideQuestionsUi {
  /** The open topic; null = the list. */
  topicId: string | null;
  /** Unsent text by topic id; "" = a new question. */
  drafts: Readonly<Record<string, string>>;
  /** The latest deleted topic while it can still be restored. */
  undo: { topic: BtwTopic; reopen: boolean } | null;
}

export interface UiStore extends SettingsSlice, UpdatesSlice, LabSlice, StatsSlice, FleetSlice, UnreadSlice, ArtifactReferencesSlice, ArtifactsSlice, RoutinesSlice, AgentsSlice, AgentParticipationSlice, SwarmSlice, CustomizationsSlice, NativeReviewSlice, SharedDocsSlice, SharedArtifactsSlice, SharedSketchesSlice, SoloSketchesSlice {
  /** Resolves a saved session and adds its reference chip to the target composer. */
  referenceSession(targetTabId: string, sourceTabId: string): Promise<void>;
  state: BackendState | null;
  tabs: TabInfo[];
  activeTabId: string | null;
  restoringTabs: boolean;
  exited: Record<string, number>;
  shellExited: Record<string, number>;
  /** Live voice mirror of the runtime (#811, ADR-0070). */
  liveVoice: Record<string, LiveVoiceBadge>;
  /** True for tabs whose process omp-ui hibernated while idle (issue #246). */
  hibernated: Record<string, boolean>;
  /** Active source → implementation plan handoffs derived from persisted records. */
  handedOffFor: Record<string, string>;
  /** Last persisted handoff relation observed, including human-released sources. */
  observedPlanHandoffs: Record<string, string>;
  rpc: Record<string, RpcTabState>;
  consoleOpen: Record<string, boolean>;
  searchOpen: Record<string, boolean>;
  tuiHandoff: Record<string, TuiHandoff>;
  branches: Record<string, BranchList>;
  branchActivity: Record<string, BranchActivity>;
  branchDiffRevision: Record<string, number>;
  advisorDefaults: Record<string, AdvisorDefaults>;
  deleteConfirmation: DeleteConfirmation | null;
  /** A bulk Delete from the sidebar selection bar awaiting confirmation (issue #988). */
  bulkDeleteConfirmation: BulkDeleteConfirmation | null;
  /** A pending session/project decision awaiting DOM confirmation (issue #373). */
  lifecycleConfirmation: LifecycleConfirmation | null;
  /** Stages one pending session decision (#373); every caller of a
   *  confirmation-gated action reaches it through the store. */
  stageLifecycleConfirmation(choice: LifecycleConfirmationChoice): void;
  confirmLifecycleAction(id: string): Promise<void>;
  /** Dismisses a resume-forked-source confirmation and opens its fork instead. */
  openForkInstead(id: string): Promise<void>;
  cancelLifecycleAction(id: string): void;
  /** Backend failures awaiting acknowledgment, oldest first (issue #373). */
  errorNotices: ErrorNotice[];
  reportError(error: unknown): void;
  dismissError(id: string): void;
  /** App-global successes awaiting acknowledgment, oldest first (issue #888):
   *  flows with no live transcript to receive a per-tab notice (a migrated-in
   *  row) report here; renders as a calm dialog beside the error queue. */
  infoNotices: ErrorNotice[];
  reportNotice(message: string): void;
  dismissNotice(id: string): void;
  /** #888: per-tab in-flight migration, renderer-local progress only. */
  migrating: Record<string, "packing" | "transferring" | "finishing">;
  /** Percent forwarded (0-100) per in-flight migration tabId (issue #888);
   *  cleared with `migrating`. */
  migrationProgress: Record<string, number>;
  /** Streams the tab's transcript bundle to `targetInstanceId` (null = this
   *  machine) at `targetCwd`, then marks the source moved. Chunk-forwarding
   *  lives here so neither side ever holds the full bundle. */
  migrateSession(tabId: string, targetInstanceId: string | null, targetCwd: string): Promise<void>;
  /** The row whose Continue on host dialog is open (issue #1858); null = closed. */
  handoffDialog: { tabId: string } | null;
  openHandoffDialog(tabId: string): void;
  closeHandoffDialog(): void;
  /** Per-source-tab handoff progress (issue #1858), renderer-local. */
  handoffProgress: Record<string, SessionHandoffProgress>;
  applyHandoffProgress(progress: SessionHandoffProgress): void;
  /** Moves one session to another joined fleet host (issue #1858). */
  continueOnHost(req: ContinueOnHostRequest): Promise<void>;
  /** Per-tab Multiplayer state (issue #686); absent = off. */
  collab: Record<string, CollabTabView>;
  /** The tab whose Multiplayer dialog is open (issue #686); null = closed. */
  shareLiveTab: string | null;
  nativeShares: NativeShareTabSummary[];
  managedShare: ManagedShareState;
  replaceManagedShareState(state: ManagedShareState): void;
  configureManagedShareRelay(
    input: ManagedShareRelayConfigureInput,
  ): Promise<ManagedShareState | null>;
  startManagedShare(input: ManagedShareStartInput): Promise<ManagedShareState | null>;
  stopManagedShare(): Promise<ManagedShareState | null>;
  checkManagedShareCloudflared(): Promise<ManagedShareCloudflaredView | null>;
  configureManagedShareCloudflaredNamed(
    input: ManagedShareCloudflaredNamedConfigureInput,
  ): Promise<ManagedShareState | null>;
  startManagedShareCloudflaredLogin(
    input: ManagedShareCloudflaredLoginInput,
  ): Promise<ManagedShareState | null>;
  cancelManagedShareCloudflaredLogin(): Promise<ManagedShareState | null>;
  disconnectManagedShareCloudflared(
    input: ManagedShareCloudflaredDisconnectInput,
  ): Promise<ManagedShareState | null>;
  nativeProjectShares: NativeShareProjectSummary[];
  sharePeopleState: SharePeopleSnapshot;
  nativeSharePresence: Record<string, NativeSharePresenceEntry[]>;
  nativeShareQueueOwners: Record<string, NativeShareQueueOwners>;
  composerChatMode: Record<string, "agent" | "people">;
  guestDiffRevision: Record<string, number>;
  nativeShareDialogTab: string | null;
  nativeShareDialogProject: { projectCwd: string; instanceId: string | null } | null;
  guestRevokedReason: string | null;
  openNativeShareDialog(tabId: string): void;
  openNativeProjectShareDialog(projectCwd: string, instanceId: string | null): void;
  closeNativeShareDialog(): void;
  createNativeShare(
    tabId: string,
    role: NativeShareRole,
    ttlMs: number,
    opts?: NativeShareCreateOptions,
  ): Promise<NativeShareCreateResult | null>;
  createNativeProjectShare(
    projectCwd: string,
    instanceId: string | null,
    role: NativeShareRole,
    ttlMs: number,
    opts?: NativeShareCreateOptions,
  ): Promise<NativeShareCreateResult | null>;
  startGuestSession(projectHandle: string): Promise<GuestSessionLaunchResult>;
  resumeGuestSession(tabId: string): Promise<GuestSessionLaunchResult>;
  stopNativeProjectShare(projectCwd: string, instanceId: string | null): Promise<void>;
  revokeNativeShareLink(shareId: string, removeGuests: boolean): Promise<void>;
  setNativeShareGuestRole(guestId: string, role: NativeShareRole): Promise<void>;
  stopNativeShare(tabId: string): Promise<void>;
  kickNativeShareGuest(guestId: string): Promise<void>;
  replaceNativeShares(tabs: NativeShareTabSummary[]): void;
  replaceNativeProjectShares(projects: NativeShareProjectSummary[]): void;
  replaceSharePeopleState(state: SharePeopleSnapshot): void;
  setSharePeopleApprovalDefault(requireApproval: boolean): Promise<void>;
  createSharePerson(input: SharePersonCreateInput): Promise<SharePersonSummary | null>;
  updateSharePerson(personId: string, patch: SharePersonUpdateInput): Promise<SharePersonSummary | null>;
  deleteSharePerson(personId: string): Promise<void>;
  suspendSharePerson(personId: string): Promise<void>;
  restoreSharePerson(personId: string): Promise<void>;
  revokeSharePersonAccess(personId: string): Promise<void>;
  rotateSharePersonCredentials(personId: string): Promise<void>;
  issueSharePersonInvite(
    personId: string,
    options?: SharePersonIssueInviteOptions,
  ): Promise<ShareMemberInviteSummary | null>;
  revokeSharePersonInvite(personId: string): Promise<void>;
  approveShareMemberDevice(personId: string, deviceId: string): Promise<void>;
  denyShareMemberDevice(personId: string, deviceId: string): Promise<void>;
  revokeShareMemberDevice(personId: string, deviceId: string): Promise<void>;
  setSharePersonGrants(personId: string, grants: ShareGrantsPatch): Promise<void>;
  createShareGroup(input: ShareGroupCreateInput): Promise<ShareGroupSummary | null>;
  updateShareGroup(groupId: string, patch: ShareGroupUpdateInput): Promise<void>;
  deleteShareGroup(groupId: string): Promise<void>;
  setShareGroupMembers(groupId: string, memberPersonIds: string[]): Promise<void>;
  setShareGroupGrants(groupId: string, grants: ShareGrantsPatch): Promise<void>;
  replaceNativeSharePresence(tabId: string, guests: NativeSharePresenceEntry[]): void;
  canvasDraftTargetByTab: Record<string, "agent" | "people-empty" | "people-draft" | undefined>;
  setComposerChatMode(tabId: string, mode: "agent" | "people"): void;
  sendNativeShareChat(tabId: string, text: string): Promise<boolean>;
  replaceNativeShareQueueOwners(tabId: string, owners: NativeShareQueueOwners): void;
  appendNativeShareChat(tabId: string, msg: NativeShareChatMessage): void;
  markNativeShareChatDelivered(tabId: string, messageIds: string[]): void;
  bumpGuestDiffRevision(tabId: string): void;
  applyRestoredDrafts(tabId: string, drafts: NativeShareRestoredDrafts): void;
  markGuestRevoked(reason: string): void;
  /** The tab/access a first Multiplayer share (issue #686) awaits privacy
   *  confirmation for; null = closed. */
  shareLiveConfirmTab: { tabId: string; access: CollabAccess } | null;
  openShareLive(tabId: string): void;
  /** Records the privacy flag and starts the pending Multiplayer share. */
  confirmShareLivePrivacy(): void;
  cancelShareLivePrivacy(): void;
  closeShareLive(): void;
  /** `/collab` (full) or `/collab view` into the tab's TUI via main. */
  startCollab(tabId: string, access: CollabAccess): Promise<void>;
  stopCollab(tabId: string): Promise<void>;
  /** One generation-bound link; `view` asks for the read-only variant. */
  collabLink(tabId: string, view: boolean): Promise<string>;
  applyCollabState(tabId: string, state: CollabTabState | null): void;
  projectPickerOpen: boolean;
  /** The instance a picked directory registers on; null = local (issue #416). */
  projectPickerInstanceId: string | null;
  /** True while the first-run Getting started checklist overlay is open (issue #623). */
  gettingStartedOpen: boolean;
  /** True while the one-time settled-session auto-prune notice dialog is open (issue #1702). */
  settledRetentionNoticeOpen: boolean;
  /** True while the diagnostic-bundle export dialog is open (issue #413). */
  diagnosticsDialogOpen: boolean;
  browserPaneClearDialogOpen: boolean;
  /** The tab whose first-share privacy dialog is open (issue #679); null = closed. */
  shareConfirmTab: string | null;
  /** The tab whose Schedule dialog is open (issue #987); null = closed. */
  scheduleDialogTab: string | null;
  mediaRequestSeed: {
    tabId: string;
    sessionId: string | null;
    processKey: string;
    jobId: string;
  } | null;
  setMediaRequestSeed: (
    seed: {
      tabId: string;
      sessionId: string | null;
      processKey: string;
      jobId: string;
    } | null,
  ) => void;
  openScheduleDialog(tabId: string): void;
  closeScheduleDialog(): void;
  modelPickerTab: string | null;
  openModelPicker(tabId: string): void;
  closeModelPicker(): void;
  /** The New session dialog (one launcher for local and fleet work); null = closed. */
  newSessionDialog: {
    /** Seed project; null opens with the first registry project. */
    projectCwd: string | null;
    /** Owner of that project; null = this app's registry / LOCAL_MACHINE_KEY. */
    instanceId: string | null;
    /** Which Where face is active at open. */
    where: "here" | "fleet";
    /** Workspace capsule value at open. */
    workspace: "checkout" | "worktree";
    /** Pre-enable "Run as swarm" when eligible. */
    swarm?: boolean;
  } | null;
  /** The project quick-open overlay (T3-style new-thread picker); in-memory, not persisted. */
  projectQuickOpen: {
    /** Seed query pre-typed at open; usually empty. */
    query: string;
  } | null;
  /** The row whose Migrate session dialog is open (issue #888); null = closed. */
  migrateDialog: { tabId: string } | null;
  openMigrateDialog(tabId: string): void;
  closeMigrateDialog(): void;
  /** This computer's project whose Copy project dialog is open (issue #992); null = closed. */
  copyProjectDialog: { projectCwd: string; name: string } | null;
  openCopyProjectDialog(projectCwd: string, name: string): void;
  closeCopyProjectDialog(): void;
  /** The tab whose Finish worktree dialog is open (issues #385–#389); null = closed. */
  finishWorktreeTab: string | null;
  /** The session tree navigator (issue #680, Phase 2): the pinned live tab
   *  whose tree is open; null = closed. */
  sessionTreeView: { tabId: string } | null;
  /** The capabilities viewer's resolved working tree (a worktree session's
   *  checkout, else the project root); null = global scope. `tabId` is the
   *  pinned live session whose roster the skills/tools tabs show. */
  capabilitiesViewer: {
    scopeCwd: string | null;
    tabId?: string;
    section: CapabilitySectionId;
    instanceId: string | null;
  } | null;
	projectSettings: { projectCwd: string; instanceId: string | null; section?: ProjectSettingsSectionId } | null;
  /**
   * Bumped per PTY tab when its remote instance rejoins (issue #416): the
   * terminal re-sends its size so the remote PTY repaints at the right shape.
   */
  ptyRedrawRevision: Record<string, number>;
  compactSurface: CompactSurface | null;
  remoteTab: RemoteTab;
  remoteChatOpen: boolean;
  remoteFocusMode: boolean;
  remoteHostFilter: RemoteHostFilter;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  /** Session card width preference, shared by every session. */
  sessionCardWidth: number;
  /** Whether the session card docks whenever its tab has room for it. */
  sessionCardPinned: boolean;
  /** The tab whose session card is open as a popover; null = none. */
  sessionCardPopover: string | null;
  /** The page each tab's session card shows; absent = the main card. */
  sessionCardPage: Record<string, SessionCardPage>;
  /** Whether each tab can dock its session card, as RpcTab last measured it. */
  sessionCardRoom: Record<string, boolean>;
  setSessionCardWidth(width: number): void;
  setSessionCardRoom(tabId: string, room: boolean): void;
  setSessionCardPage(tabId: string, page: SessionCardPage | null): void;
  /** Shows the card for a tab, on a page or on the main card (null). A
   *  background tab only remembers the page (issue #1117). */
  openSessionCard(tabId: string, page: SessionCardPage | null): void;
  toggleSessionCard(tabId: string): void;
  closeSessionCardPopover(): void;
  /** Commit requests by tab, waiting for or running in that session's agent. */
  commitRequests: Record<string, CommitRequest>;
  /** Asks the session's agent to commit; waits while a turn or agents run. */
  requestCommit(tabId: string, action: CommitAction): void;
  /** Only a waiting request can be cancelled. */
  cancelCommit(tabId: string): void;
  /** Split browser pane width preference (issue #519). */
  browserPaneWidth: number;
  /** Split device pane width preference (issue #1006). */
  devicePaneWidth: number;
  /** Split diff pane width preference (issue #1430). */
  diffPaneWidth: number;
  /** Split editor pane width preference (issue #1437). */
  editorPaneWidth: number;
  /** Split Canvas width preference; null until the user picks one (issue #1982). */
  canvasPaneWidth: number | null;
  /** Diff viewer layout preference (issue #933); persisted beside the widths. */
  diffViewLayout: "unified" | "split";
  /** Diff viewer line-wrap preference (#1430). */
  diffViewWrap: boolean;
  /** Editor pane line-wrap preference (#1437). */
  editorViewWrap: boolean;
  init(): Promise<void>;
  /** Re-paired browser socket (issue #890): reconcile state and re-boot live rpc tabs without a reload. */
  resyncAfterReconnect(): Promise<void>;
  pausePlanReview(tabId: string): Promise<void>;
  triggerPlanReview(tabId: string): Promise<void>;
  openProjectPicker(instanceId?: string | null): void;
  closeProjectPicker(): void;
  openGettingStarted(): void;
  dismissGettingStarted(): void;
  dismissSettledRetentionNotice(): void;
  openDiagnosticsDialog(): void;
  closeDiagnosticsDialog(): void;
  openBrowserPaneClearDialog(): void;
  closeBrowserPaneClearDialog(): void;
  /** Records the first-share privacy flag and forwards /share for the tab (issue #679). */
  confirmSharePrivacy(tabId: string): Promise<void>;
  cancelSharePrivacy(): void;
  /** Opens the tree navigator for a live tab and arms its bridge (issue #680). */
  openSessionTreeView(tabId: string): void;
  closeSessionTreeView(): void;
  openCapabilitiesViewer(
    scopeCwd: string | null,
    tabId?: string,
    section?: CapabilitySectionId,
    instanceId?: string | null,
  ): void;
  closeCapabilitiesViewer(): void;
	openProjectSettings(projectCwd: string, instanceId?: string | null, section?: ProjectSettingsSectionId): void;
	closeProjectSettings(): void;
  showCompactSurface(surface: CompactSurface): void;
  closeCompactSurface(): void;
  setRemoteTab(tab: RemoteTab): void;
  setRemoteChatOpen(open: boolean): void;
  toggleRemoteFocusMode(): void;
  setRemoteHostFilter(host: RemoteHostFilter): void;
  /** Returns the main pane to the Welcome screen without closing any tab (issue #1327). */
  goHome(): void;
  toggleSidebarCollapsed(): void;
  setSidebarWidth(width: number): void;
  setBrowserPaneWidth(width: number): void;
  setDevicePaneWidth(width: number): void;
  setDiffPaneWidth(width: number): void;
  setEditorPaneWidth(width: number): void;
  setCanvasPaneWidth(width: number): void;
  setDiffViewLayout(layout: "unified" | "split"): void;
  setDiffViewWrap(wrap: boolean): void;
  setEditorViewWrap(wrap: boolean): void;
  openDiffPane(tabId: string, opts?: DiffPaneOpenOptions): void;
  closeDiffPane(tabId: string): void;
  toggleDiffPane(tabId: string, opts?: DiffPaneOpenOptions): void;
  setDiffPaneFullscreen(tabId: string, on: boolean): void;
  setDiffPaneScope(tabId: string, scope: DiffPaneScope, anchorId?: string | null): void;
  selectDiffPaneFile(tabId: string, path: string | null): void;
  toggleDiffPaneViewed(tabId: string, path: string): void;
  openEditorPane(tabId: string, opts?: EditorPaneOpenOptions): void;
  closeEditorPane(tabId: string): void;
  toggleEditorPane(tabId: string, opts?: EditorPaneOpenOptions): void;
  setEditorPaneFullscreen(tabId: string, on: boolean): void;
  selectEditorFile(tabId: string, path: string): void;
  closeEditorFile(tabId: string, path: string): void;
  renameEditorFileKey(tabId: string, fromPath: string, toPath: string): void;
  /** Opens the tab's browser pane and asks main to ensure its page exists. */
  openBrowserPane(tabId: string): void;
  closeBrowserPane(tabId: string): void;
  toggleBrowserPane(tabId: string): void;
  setBrowserPaneFullscreen(tabId: string, on: boolean): void;
  setBrowserPaneSource(tabId: string, source: BrowserPaneSource): void;
  /** Re-runs `browserPaneEnsure` for the tab; a stale answer for a rebuilt tab is dropped. */
  ensureBrowserPane(tabId: string): Promise<void>;
  /** A `browser-pane:state` push; auto-opens the pane when the agent first attaches (#530). */
  handleBrowserPaneState(tabId: string, state: BrowserPaneState): void;
  /** Records the painted frame's size; a no-op while the dimensions are unchanged. */
  noteBrowserPaneFrame(tabId: string, header: BrowserPaneFrameHeader): void;
  /** Opens the tab's device pane (closing its browser pane) and ensures it. */
  openDevicePane(tabId: string): void;
  closeDevicePane(tabId: string): void;
  toggleDevicePane(tabId: string): void;
  setDevicePaneFullscreen(tabId: string, on: boolean): void;
  /** Re-runs `devicePaneEnsure`; newer requests, pushes, and runtimes fence its state. */
  ensureDevicePane(tabId: string): Promise<void>;
  actDevicePane(tabId: string, action: DevicePaneAction): Promise<void>;
  /** A `device-pane:state` push; adopts main's `open` (agent auto-open). */
  handleDevicePaneState(tabId: string, state: DevicePaneState): void;
  noteDevicePaneFrame(tabId: string, header: DevicePaneFrameHeader): void;
  queueComposerAttachment(tabId: string, image: ImageAttachment, text: string): void;
  queueComposerReplacement(tabId: string, current: ImageAttachment, next: ImageAttachment): void;
  queueComposerDocument(tabId: string, document: DocumentAttachment, text: string): void;
  /** Queues prose with no image — the rewind's edit-and-resend prefill
   *  (issue #680); the composer drains it like an attachment hand-back. */
  queueComposerText(tabId: string, text: string): void;
  /** Queues annotation chips for the composer draft (issue #983). */
  queueComposerAnnotations(tabId: string, annotations: Annotation[]): void;
  /** Queues session reference chips for the composer draft (issue #984). */
  queueComposerReferences(tabId: string, references: DraftSessionReference[]): void;
  /** Takes the queued attachments; null when nothing is queued. */
  drainComposerQueue(tabId: string): {
    images: ImageAttachment[];
    replacements?: { current: ImageAttachment; next: ImageAttachment }[];
    documents?: DocumentAttachment[];
    annotations?: Annotation[];
    references?: DraftSessionReference[];
    text: string[];
  } | null;
  restartSession(tabId: string): Promise<boolean>;
  addProject(path: string, instanceId?: string | null): Promise<void>;
  removeProject(path: string, instanceId?: string | null): Promise<void>;
  /** Stages the confirmation that forgets a joined remote instance (issue #416). */
  confirmRemoveRemoteInstance(instanceId: string, nickname: string): void;
  setProjectDefaultModel(
    projectPath: string,
    model: string | null,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectDefaultAdvisorModel(
    projectPath: string,
    model: string | null,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectBrowserClock(projectPath: string, on: boolean, instanceId?: string | null): Promise<void>;
  setProjectWorkspacePolicy(
    projectPath: string,
    policy: WorkspacePolicy | null,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectMcpServerOverride(
    projectPath: string,
    name: string,
    pref: ProjectMcpPreference,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectHostToolOverride(
    projectPath: string,
    group: HostToolGroup,
    pref: HostToolPreference,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectLastFinishOutcome(
    projectPath: string,
    outcome: FinishOutcome | null,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectWorktreeSetup(
    projectPath: string,
    setup: ProjectWorktreeSetup | null,
    instanceId?: string | null,
  ): Promise<void>;
  setProjectSwarmModels(
    projectPath: string,
    models: SwarmRoleModels | null,
    instanceId?: string | null,
  ): Promise<void>;
  /** Live worktree setup progress keyed by tabId (`worktree:setupState`). */
  worktreeSetupState: Record<string, WorktreeSetupState>;
  dismissWorktreeSetupState(tabId: string): void;
  setProjectKnowledgeHome(projectPath: string, home: KnowledgeHome | null, instanceId?: string | null): Promise<void>;
  /** Project settings' icon actions (issue #1000), run on the owning instance; resolves to the stored icon. */
  setProjectIcon(projectPath: string, icon: ProjectIconRequest, instanceId?: string | null): Promise<ProjectIcon | null>;
  /** Registry names of the owning instance's vaults (issue #766): this host's, or a joined instance's. */
  vaultNames(instanceId?: string | null): Promise<string[]>;
  toggleFavorite(key: string, instanceId?: string | null): Promise<void>;
  newSession(
    projectCwd: string,
    modeOverride?: SessionMode,
    instanceId?: string | null,
    /** `{ private: true }` spawns a private session (issue #852): pinned
     *  write-quiet against the memory system. Never a default.
     *  `{ planMode: true }` starts the fresh session in plan mode (rpc-ui
     *  only; ignored for pty). `{ background: true }` lands the tab without
     *  taking focus (issue #982). `ephemeral`, `syncBase`, and `ephemeralBranch`
     *  configure an interactive remote launch via `fleet:spawnInteractive`. */
    opts?: {
      private?: boolean;
      untrusted?: boolean;
      planMode?: boolean;
      background?: boolean;
      ephemeral?: boolean;
      syncBase?: FleetSyncBaseMode;
      ephemeralBranch?: string | null;
    },
  ): Promise<string | null>;
  /** Spawns a fresh Chat (local only) and lands its tab; resolves its tabId, or null when it never landed. */
  newChat(opts?: { private?: boolean; background?: boolean; askSource?: { tabId: string; title: string } }): Promise<string | null>;
  /** Spawns a fresh local Chat, waits for RPC boot, and pre-fills `/guided-routine ` in the composer. */
  startGuidedRoutine(): Promise<string | null>;
  /** "Ask about this session" (#895): a fresh Chat with the source's summary pinned. Local sources only. */
  askAboutSession(sourceTabId: string): Promise<void>;
  /**
   * Creates a worktree session; throws on failure (the dialog renders the
   * message inline) — unlike newSession, which reports to the error notices.
   * The spec mints a new branch or checks out an existing local one
   * (issue #390); it lands verbatim in the spawn request's worktree field.
   * Returns null when the spawn never answers within SPAWN_SETTLE_MS (the
   * timeout is already reported; issue #907) — a spawn that lands later
   * still mounts its tab. `planMode` starts a native session in plan mode
   * (issue #1002); `background` lands the tab without focus (issue #982).
   */
  newWorktreeSession(
    projectCwd: string,
    spec:
      | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
      | { checkout: { branch: string } },
    instanceId?: string | null,
    opts?: {
      planMode?: boolean;
      background?: boolean;
      private?: boolean;
      untrusted?: boolean;
      syncBase?: FleetSyncBaseMode;
    },
  ): Promise<string | null>;
  /**
   * One launcher action (the New session dialog, and the fresh-session
   * hero's send in background): spawns a session — in a worktree checkout
   * when asked, otherwise plainly, optionally in plan mode — then applies an
   * optional title and sends an optional first prompt (with images and
   * documents) once the runtime reports ready. Returns the landed tab id, or
   * null when the spawn never landed. `background` (issue #982) keeps focus
   * where it is and resolves as soon as the tab lands; the seed follows.
   */
  launchSession(
    projectCwd: string,
    opts: {
      instanceId?: string | null;
      prompt?: string;
      images?: ImageAttachment[];
      documents?: DocumentAttachment[];
      /** The hero background send's annotation chips (issue #983). */
      annotations?: Annotation[];
      /** The hero background send's session references (issue #984). */
      references?: SessionReference[];
      artifactReferences?: ArtifactReference[];
      title?: string | null;
      planMode?: boolean;
      worktree?:
        | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
        | { checkout: { branch: string } }
        | null;
      background?: boolean;
      /** A private session (issue #852); passed only by the hero's
       *  background send, carrying the privacy of the session it was typed in. */
      private?: boolean;
      /** True spawns an untrusted-project session (#1926). */
      untrusted?: boolean;
      /** Stage a disposable ephemeral workspace on the target remote instance. */
      ephemeral?: boolean;
      /** Commit sync mode for remote ephemeral staging or remote worktree minting. */
      syncBase?: FleetSyncBaseMode;
      /** Optional branch name for a newly staged ephemeral workspace. */
      ephemeralBranch?: string | null;
    },
  ): Promise<string | null>;
  /**
   * Artifact "Refresh now" (issue #1132, ADR-0091): spawns a background run
   * (a Plan-mode session in `projectCwd`, or a Chat when null), prepares the
   * refresh against that tab, and sends it as the first prompt. Resolves the
   * tabId once prepared; the send follows on its own. Null when the spawn
   * never landed (already reported). Throws when preparation fails, after
   * erasing the empty run.
   */
  runArtifactRefresh(request: {
    artifactId: string;
    codeRevisionId: string;
    dataSnapshotId: string;
    datasetIds: string[];
    title: string;
    projectCwd: string | null;
  }): Promise<string | null>;
  /**
   * Reference a kept artifact in a fresh session (project or Chat, #1307):
   * spawns in background so slow spawns never steal focus or unmount Artifacts
   * prematurely (ADR-0090), mints the grant, attaches the reference chip without
   * sending, and focuses the new tab only if navigation did not move away.
   */
  referenceArtifactInNewSession(request: {
    artifactId: string;
    codeRevisionId: string;
    dataSnapshotId: string;
    includeData: boolean;
    projectCwd: string | null;
    navigationGeneration?: number;
  }): Promise<string | null>;
  /** A background launch whose first prompt was not sent (issue #982); its
   *  toast names the session and offers to open it. Null = no toast. */
  backgroundSeedFailedTabId: string | null;
  dismissBackgroundSeedToast(): void;
  /**
   * Converts an unprompted session to a worktree session (issue #225);
   * throws on failure (the composer renders the message inline) — unlike
   * restartSession, which reports to the error notices.
   */
  convertSessionToWorktree(
    tabId: string,
    opts:
      | { branch: string; baseRef: string | null; baseBranch: string | null; waitForPromptReady?: true }
      | { checkout: { branch: string } },
  ): Promise<void>;
  /**
   * The composer machine chip (issue #936): re-homes an unprompted native
   * session onto another checkout of the same repository. Spawns on the
   * target, hands the draft to the new tab's composer, then erases the empty
   * source. Returns the new tabId, or null when the source was left untouched
   * (spawn failed or timed out — newSession already reported it).
   */
  moveUnpromptedSession(
    tabId: string,
    target: { projectCwd: string; instanceId: string | null; ephemeral?: boolean },
    draft: {
      text: string;
      images: ImageAttachment[];
      documents: DocumentAttachment[];
      annotations: Annotation[];
      /** Carried only when the target is the same instance (ADR-0085). */
      references: DraftSessionReference[];
      artifactReferences?: DraftArtifactReference[];
    },
  ): Promise<string | null>;
  openNewSessionDialog(seed?: {
    projectCwd?: string | null;
    instanceId?: string | null;
    where?: "here" | "fleet";
    workspace?: "checkout" | "worktree";
    swarm?: boolean;
  }): void;
  closeNewSessionDialog(): void;
  openProjectQuickOpen(seed?: { query?: string }): void;
  closeProjectQuickOpen(): void;
  openFinishWorktree(tabId: string): void;
  closeFinishWorktree(): void;
  /** `forkCheck: false` skips the resume-forked-source question (CONTEXT.md **Fork**). */
  openSession(tabId: string, opts?: { activate?: boolean; forkCheck?: boolean }): Promise<void>;
  focusTab(tabId: string): void;
  hideTab(tabId: string): void;
  switchMode(tabId: string, mode: SessionMode): Promise<void>;
  /** Relaunch a dead tab. `restore` relaunches the PTY with omp --restore so
   *  the interrupted turn continues (#872); ignored for rpc-ui tabs. */
  resumeDead(tabId: string, opts?: { restore?: boolean; forkCheck?: boolean }): Promise<void>;
  /** Relaunch a dead tab forcing `model` (issue #774's recovery resume). */
  resumeWithModel(tabId: string, model: string): Promise<void>;
  deleteSession(tabId: string): Promise<void>;
  confirmDeleteSession(skipFuture: boolean): Promise<void>;
  /** Delete for every selected row (issue #988): one confirmation naming the
   *  count, one failure notice. A single row takes `deleteSession`'s dialog. */
  deleteSessions(tabIds: readonly string[]): Promise<void>;
  confirmDeleteSessions(skipFuture: boolean): Promise<void>;
  cancelDeleteSessions(): void;
  releaseWorktreeSession(
    tabId: string,
    opts: WorktreeReleaseOptions,
  ): Promise<WorktreeReleaseResult | null>;
  /**
   * Settle (issues #980, #1005): reaps each eligible session through the
   * tab-routed `session:settle` and clears its snooze, so the row files to
   * Settled. A row mid-turn first stages one `settle-running` confirmation for
   * the whole action unless `opts.confirmed` or the skip setting is set. One
   * call is one undo entry. Never throws.
   */
  settleSessions(tabIds: readonly string[], opts?: { confirmed?: boolean }): Promise<void>;
  /** Settles made in this window during this run, oldest first; capped. */
  settleUndo: SettleUndoEntry[];
  /** The undo entry the transient toast offers; null = no toast. */
  settleToastId: string | null;
  /** Undoes the newest settle: restores snoozes and resumes through the
   *  normal resume path. False when nothing is left to undo. */
  undoSettle(): boolean;
  dismissSettleToast(): void;
  /** The GPU process disappeared while windows were open (performance plan
   *  Phase 4): the detail main observed, or null for no notice. One slot per
   *  episode; dismiss resets the latch so a later death can raise a new one. */
  gpuCrashDetail: string | null;
  noteGpuCrash(detail: string): void;
  dismissGpuCrash(): void;
  /** A host settled these sessions because their pull requests merged
   *  (issue #985): one undo entry and the toast, like a Settle. */
  recordAutoSettle(sessions: AutoSettledSession[]): void;
  /**
   * Merges `source` into a worktree session's checkout (issue #387); null
   * when main rejected — already reported to the error notices.
   */
  syncWorktreeSession(tabId: string, source: string): Promise<WorktreeSyncResult | null>;
  /** omp's git-guard saves from a worktree session's checkout, newest first
   *  (issue #973); [] when none or unreadable. Never throws, never reports. */
  listDiscardedChanges(tabId: string): Promise<DiscardedChange[]>;
  /** Re-applies one guard save into the checkout (issue #973); null when main
   *  rejected — already reported to the error notices. */
  applyDiscardedChange(tabId: string, commit: string): Promise<DiscardedApplyResult | null>;
  /** Spawns a native resolution session in the explicitly addressed instance's
   * checkout, reusing its registered worktree when applicable. True only once
   * that session acknowledges the resolution prompt. */
  spawnGitResolution(
    projectCwd: string,
    trigger: GitResolutionTrigger,
    instanceId?: string | null,
  ): Promise<boolean>;
  /** Resolves the owning project's stopped merge without returning the worktree.
   * A stale route or unsafe source/target refuses dispatch; success is an ack. */
  resolveWorktreeMerge(
    tabId: string,
    trigger: Extract<GitResolutionTrigger, { kind: "merge" }>,
    route: "current" | "fresh",
  ): Promise<boolean>;
  /**
   * Renames a worktree session's branch in the checkout and on its record
   * (issues #386, #389); false when main rejected — already reported.
   */
  renameWorktreeSessionBranch(tabId: string, newName: string): Promise<boolean>;
  cancelDeleteSession(): void;
  bootRpcTab(tabId: string, opts?: { fromReady?: boolean }): Promise<void>;
  /**
   * Boot-stall watchdog (#892): stamps a boot failure on a tab still stuck in
   * "starting" after the renderer's deadline; no-op once a frame owns it.
   */
  flagBootStall(tabId: string): void;
  /** Re-runs get_available_models on a live tab (issue #368: new subscription accounts). */
  refreshAvailableModels(tabId: string): Promise<void>;
  /** Reads the live session's capability roster through the backend getter. */
  refreshCapabilities(tabId: string): Promise<void>;
  /**
   * Session-local enable/disable of one registered tool in the pinned live
   * native session (issue #379): OMP runtime state only — no config write, no
   * restart, no prompt. Resolves with the bridge's own outcome and never
   * throws; the published roster stays authoritative for what the switch
   * shows, so a refusal or an unconfirmed answer leaves it untouched.
   */
  setSessionToolEnabled(
    tabId: string,
    name: string,
    enabled: boolean,
  ): Promise<SetSessionToolEnabledResult>;

  /**
   * Persists and applies this session's capability overrides (issue #1431):
   * which MCP servers present their tools and which skills load. Skills
   * relaunch a live session (the approval-mode drain); MCP applies through
   * the live bridge. Never throws; the result names what persisted and what
   * the apply returned.
   */
  setSessionCapabilityOverrides(
    tabId: string,
    overrides: { mcpServers: Record<string, boolean>; skills: Record<string, boolean> } | null,
  ): Promise<SetSessionCapabilityOverridesResult>;

  rpcCommand(
    tabId: string,
    cmd: SessionCommand,
    opts?: { quiet?: boolean; captureId?: (id: string) => void },
  ): Promise<unknown>;
  handleRpcFrame(tabId: string, frame: object): void;
  /** Reports whether a mounted tab's DOM is painting (performance plan
   *  Phase 1); delta transcript batches hold while it is not. */
  setTabPainting(tabId: string, painting: boolean): void;
  /** The renderer peer's microphone and speaker meters (ADR-0071). */
  reportLiveLevels(tabId: string, input: number, output: number): void;
  answerExtension(
    tabId: string,
    request: unknown,
    response: Record<string, unknown>,
  ): void;
  /**
   * Aligns each open rpc tab's blocking-dialog queue with main's
   * `pendingDialogs` list (issue #555). Safe to run on every state read.
   */
  reconcilePendingDialogs(state: BackendState): void;
  setInitialPrompt(tabId: string, prompt: string): void;
  /** The prompt-commit auto-title trigger (issue #795): no-op unless the
   * first-prompt arm is still live when the turn admits the user
   * message's `message_start`. */
  dispatchEarlyTitle(tabId: string): void;
  /** The live voice Auto-title arm (issue #803): `setInitialPrompt`'s gates,
   *  then the shot waits for the first assistant `message_end` whose text
   *  or thinking omp's title digest can read. */
  armDelegatedTitle(tabId: string, prompt: string): void;
  /** The assistant-context deferred shot (issue #1090): no-op unless this
   *  renderer holds the deferral's low-signal decline and the session is
   *  still unarmed/unlatched when the counted assistant context crossed
   *  the threshold; spends the one shot through the shared `fireTitleShot`. */
  fireDeferredTitle(tabId: string): void;
  renameSession(tabId: string): void;
  /** The replan refresh (issue #804): re-dispatch the bare `/rename` after a
   *  `todo init` when the title is still an omp-ui-generated auto-title;
   *  no-op when any gate (marker, titled, ladder, floor) refuses. */
  refreshAutoTitle(tabId: string): void;
  /** Sends a prompt; the artifact refresh block leads the wire text (ADR-0092),
   *  then session `references` (ADR-0085) and `annotations` (ADR-0077). False
   *  when the tab refused it or omp rejected it — the composer returns the draft. */
  sendPrompt(
    tabId: string,
    message: string,
    route?: PromptRoute,
    images?: ImageAttachment[],
    docRefs?: DocumentRef[],
    attachments?: PromptAttachments,
  ): Promise<boolean>;
  abortAgent(tabId: string): Promise<void>;
  /** Interrupt-and-replace; false when refused or rejected, like sendPrompt. */
  abortAndPrompt(
    tabId: string,
    message: string,
    images?: ImageAttachment[],
    docRefs?: DocumentRef[],
    attachments?: PromptAttachments,
  ): Promise<boolean>;
  loadAdvisorDefaults(projectCwd: string, instanceId?: string | null): Promise<void>;
  setSessionAdvisor(
    tabId: string,
    advisor: boolean,
    advisorModel: string | null,
  ): Promise<void>;
  /** Parks a session in the sidebar's Snoozed section or returns it (issue #935);
   *  `untilMs` makes the snooze timed — main unsnoozes it then (issue #979). */
  setSessionSnoozed(tabId: string, snoozed: boolean, untilMs?: number | null): Promise<void>;
  /** Pins a session to the sidebar's Pinned group or unpins it (issue #981). */
  setSessionPinned(tabId: string, pinned: boolean): Promise<void>;
  /** Per-session override for settling on merge (issue #985); null follows the setting. */
  setSessionAutoSettleOnMerge(tabId: string, on: boolean | null): Promise<void>;
  /** Re-reads the session host's pull request links now (issue #985). */
  refreshPullRequests(tabId: string): Promise<void>;
  /** Snoozes every selected unsnoozed row (issue #988); `untilMs` null = indefinite. */
  snoozeSessions(tabIds: readonly string[], untilMs: number | null): Promise<void>;
  /** Unsnoozes every selected snoozed row (issue #988). */
  unsnoozeSessions(tabIds: readonly string[]): Promise<void>;
  /** Holds the draft until the provider's usage window resets; main sends it
   *  then (issue #986). False when the owning host refused it. */
  holdPrompt(
    tabId: string,
    message: string,
    resetAtMs: number,
    images?: ImageAttachment[],
    docRefs?: DocumentRef[],
    attachments?: PromptAttachments,
  ): Promise<boolean>;
  /** Drops the held prompt and restores it into the composer draft (issue #986). */
  cancelHeldPrompt(tabId: string): Promise<void>;
  /** Sends the held prompt now, resuming a hibernated session first (issue #986). */
  sendHeldPromptNow(tabId: string): Promise<void>;
  /** Attaches a scheduled prompt to the session on its owning host (issue #987). False when refused. */
  setScheduledPrompt(tabId: string, req: ScheduledPromptRequest): Promise<boolean>;
  /** Removes the session's scheduled prompt (issue #987). */
  clearScheduledPrompt(tabId: string): Promise<void>;
  /** Fires the scheduled prompt now, resuming the session first (issue #987). */
  runScheduledPromptNow(tabId: string): Promise<void>;
  /** Pins the session's approval mode (issue #681); a live rpc session relaunches. */
  setSessionApprovalMode(tabId: string, mode: ApprovalMode | null): Promise<void>;
  setAdvisorModel(tabId: string, selector: string | null): Promise<void>;
  setModel(tabId: string, model: ModelInfo): Promise<void>;
  setThinkingLevel(tabId: string, level: string): Promise<void>;
  setSteeringMode(tabId: string, mode: string): Promise<void>;
  setFollowUpMode(tabId: string, mode: string): Promise<void>;
  /**
   * Moves the first queued user follow-up whose queue-chip text is `message`
   * into omp's steering queue (issue #714). Never falls back to `steer`.
   */
  promoteQueuedMessage(tabId: string, message: string): Promise<void>;
  /**
   * Withdraws one queued message whose queue-chip text is `message` from
   * omp's `queue` and restores it — prose, images, documents — to the
   * composer draft (issue #776). Never falls back to another verb: a
   * rejection is recorded and nothing else is sent.
   */
  editQueuedMessage(tabId: string, message: string, queue: "steering" | "followUp"): Promise<void>;
  /** Withdraws one queued message without restoring it to the composer draft. */
  cancelQueuedMessage(tabId: string, message: string, queue: "steering" | "followUp"): Promise<void>;
  setInterruptMode(tabId: string, mode: string): Promise<void>;
  setAutoCompaction(tabId: string, enabled: boolean): Promise<void>;
  setFastMode(tabId: string, enabled: boolean): Promise<void>;
  setAgentsPaused(tabId: string, paused: boolean): Promise<void>;
  setSessionSleepPrevention(tabId: string, mode: "off" | "idle" | "display" | "system"): Promise<void>;
  /** Starts omp's live voice session (issue #778); truth arrives as the
   *  `live_*` frames, the ack only settles start/stop/mute dispatch.
   *  `instructions` override the built recap+pending text (manual probes,
   *  issue #811); omitted means build from the runtime. */
  startLiveVoice(tabId: string, opts?: { instructions?: string }): Promise<void>;
  /** Parks live voice (#811): closes the realtime call of an armed session
   *  the user stopped viewing, folding the spoken turns into the recap. The
   *  intent survives; returning resumes through `startLiveVoice`. */
  parkLiveVoice(tabId: string): Promise<void>;
  /** Stops omp's live voice session (issue #778); `live_end` is the truth.
   *  Clears the #811 armed intent and the recap/pending buffers. */
  stopLiveVoice(tabId: string): Promise<void>;
  /** Hold-to-talk (ADR-0070, ADR-0109): opens capture while held (client-buffered
   *  STT when voice input is configured, raw WebRTC peer mic otherwise). Owner-only. */
  setLiveTalking(tabId: string, talking: boolean): Promise<void>;
  /** Talk-lock toggle (ADR-0109): latches talking across window blur until
   *  explicitly unlocked (or call stop / tab park). Owner-only. */
  setLiveTalkLocked(tabId: string, locked: boolean): Promise<void>;
  /** Cancels an in-progress buffered long-turn capture without committing (Escape). */
  cancelLiveTalking(tabId: string): void;
  /** Cancels any pending hold-to-talk release tail and closes the peer
   *  microphone synchronously before a plan-gate or tab-leave transition
   *  clears live timers. */
  flushLiveTalkMute(tabId: string): void;
  clearLiveError(tabId: string): void;
  /** The connecting watchdog's verdict (#827): locally end a live snapshot
   *  stuck on `connecting` so the pill becomes a restartable error. */
  abandonStalledLiveConnect(tabId: string): void;
  /** The recordings stored under this session's lineage dir (#809), newest
   *  first — disk enumeration, so a session that is not being viewed lists
   *  the same entries. [] while omp exposes no audio at all (ADR-0049). */
  listLiveRecordings(tabId: string): Promise<LiveAudioEntry[]>;
  /** Loads one live turn's recording by reference built from the session
   *  AND the connection these turns belong to (#809); `connectionId`
   *  overrides the snapshot's for a history row from an earlier connection
   *  (#817). Never invents an id — a session that never materialized or
   *  never started live voice answers `unavailable` without dispatch. */
  loadLiveRecording(tabId: string, turn: LiveTurn, connectionId?: string | null): Promise<LiveAudioLoad>;
  /** Persist one FINAL spoken turn under the session's lineage dir (#817).
   *  Fire-and-forget from the frame reducer; non-finals, un-minted
   *  connection ids, and dispatch failures all no-op — the strip renders
   *  from the snapshot; disk is the durable copy. */
  appendLiveHistory(tabId: string, connectionId: string, turn: LiveTurn): Promise<void>;
  /** The session's persisted spoken turns (#817), oldest connection first —
   *  disk enumeration, so a session that is not being viewed reads the same
   *  history. [] for a session that never spoke. */
  listLiveHistory(tabId: string): Promise<LiveHistoryEntry[]>;
  /** The one clip the replay player holds (#810); null while nothing is
   *  loaded, playing, or paused. The player dispatches only the read
   *  channel — replay never sends a live command. */
  liveReplay: LiveReplayState | null;
  /** Plays one recording (#810): resolves the ref from the entry's own
   *  connection (reopen-safe) or the live snapshot's, loads the bytes, and
   *  claims the module-level singleton. Refuses without a state change
   *  while this tab's live output is speaking; a load that does not answer
   *  `ready` clears the slot — never a fallback. */
  playLiveRecording(tabId: string, target: LiveReplayTarget): Promise<void>;
  /** Pauses the clip in place; its state (and any notice) stays. */
  pauseLiveReplay(): void;
  /** Resumes the paused clip and clears the guard's notice. */
  resumeLiveReplay(): void;
  /** Stops and releases the clip; the affordances render idle. */
  stopLiveReplay(): void;
  /** Writes the tier this session's fast selection names (issue #719);
   *  applied by the next spawn's replay — never a respawn. null clears. */
  setSessionServiceTier(tabId: string, tier: ServiceTier | null): Promise<void>;
  /** Picks the fast-mode tier from the control (off rides setFastMode).
   *  Enabling on a tier goes straight to it — no intermediate priority
   *  set; a declined ultrafast pick re-sends `/fast ultra` (issue #719). */
  setServiceTier(tabId: string, tier: ServiceTier): Promise<void>;
  setAutoRetry(tabId: string, enabled: boolean): Promise<void>;
  abortRetry(tabId: string): Promise<void>;
  /** Holds an approval frame on its tab, split out of the generic queue (issue #681). */
  acceptApprovalPrompt(tabId: string, prompt: ApprovalPrompt, frame: unknown): void;
  /** Answers the held approval (skipping the send when the process exited) and clears it.
   *  False when none is held, or when the frame offers no such choice (core's
   *  approvalReply yields null: "session" without a session label, a grant scope it lacks). */
  answerApprovalPrompt(tabId: string, choice: ApprovalChoice): boolean;
  /** Denies the held approval with a user-supplied reason via the approval bridge (#1971). */
  denyApprovalWithReason(tabId: string, reason: string): Promise<void>;
  /**
   * Answers the tab's project request card (#1228, ADR-0099). Main owns the
   * held host call and does the work; the summary broadcast clears the card.
   * Resolves main's verdict: `{ ok: false }` carries the reason to show.
   */
  answerProjectRequest(
    tabId: string,
    promptId: string,
    decision: "allow" | "deny",
    parent: string | null,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Answers a first-entry session secret card on the owning desktop app (ADR-0105). */
  answerSecretRequestNew(
    tabId: string,
    promptId: string,
    secret: string,
    keep: boolean,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Answers an open session-secret card without sending secret bytes (deny or 1-click held allow). */
  answerSecretRequestHeld(
    tabId: string,
    promptId: string,
    decision: "allow" | "deny",
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  /** Revokes and zeroes one held session secret for `tabId` (ADR-0105). */
  revokeSessionSecret(tabId: string, name: string): Promise<{ ok: boolean }>;
  /** Revokes and zeroes every held session secret for `tabId` (ADR-0105). */
  revokeAllSessionSecrets(tabId: string): Promise<{ revoked: number }>;
  /**
   * Compacts the context. Resolves `acked` only when omp acknowledged the
   * compaction (#336), `pending` when it is still running past the response
   * budget, and `failed` when omp refused it or the process left.
   * `waitForCompletion` additionally rides out a `pending` compaction until
   * its ack lands or COMPACT_SETTLE_DEADLINE_MS passes — the plan-execution
   * caller's contract, since dispatching into a context that never compacted
   * is the failure #336 was filed for.
   */
  compactSession(
    tabId: string,
    options?: { waitForCompletion?: boolean },
  ): Promise<CompactionOutcome>;
  /** omp 19.3 clear_context: reset the model's working context in place; the
   *  transcript, session id and settings are kept (docs/rpc.md). */
  clearSessionContext(tabId: string): Promise<void>;
  exportHtml(tabId: string): Promise<void>;
  /** Shares the session through omp's /share, gated on the first-share privacy
   *  dialog (issue #679). Native (rpc-ui) sessions only; the command must be
   *  advertised by the tab or the action leaves a notice instead of sending. */
  shareSession(tabId: string): Promise<void>;
  /** Share anonymized (issue #834): shells out to the installed omp's
   *  redaction command; gated on the omp version floor, hidden below it. */
  anonymizeSession(tabId: string): Promise<void>;
  forkIntoNewTab(tabId: string): Promise<void>;
  /**
   * Rewinds a live native session to one user prompt in place via omp's
   * `branch` RPC (issue #680): the discarded turns stay in the session file
   * as a non-leaf branch. Staging correlates the clicked transcript row with
   * its entry id and stages the confirmation; `performRewind` is the accepted
   * effect, run only by the lifecycle confirmation.
   */
  stageRewind(tabId: string, itemIndex: number, editResend: boolean): Promise<void>;
  performRewind(tabId: string, entryId: string, editResend: boolean): Promise<void>;
  /** Re-reads the current branch's model context into the transcript
   *  (get_messages → items, wholesale replace). The boot hydration contract,
   *  reused after an in-place rewind (issue #680). */
  reloadHistory(tabId: string): Promise<void>;
  /**
   * Jumps the live tab's leaf onto another tree entry through the tree
   * bridge (issue #680, Phase 2): dispatches the hidden navigate command,
   * settles from the published snapshot, then reloads history. The accepted
   * effect of the `navigate` lifecycle confirmation.
   */
  performNavigate(tabId: string, entryId: string, summarize: boolean): Promise<void>;
  renameSessionTo(tabId: string, name: string): Promise<void>;
  /** The navigator's rewind: the entry id comes from the tree, so no
   *  positional correlation runs (issue #680). */
  stageRewindEntry(tabId: string, entryId: string, editResend: boolean): Promise<void>;
  /** Stages the native-`fork` confirmation (issue #717) for a tree row whose
   *  entry id is already known; validates the entry is a message and counts
   *  the turns the current branch gives up. */
  stageForkEntry(tabId: string, entryId: string): Promise<void>;
  /** The accepted fork effect: send `fork`, then reload + re-merge identity. */
  performFork(tabId: string, entryId: string): Promise<void>;
  /** Stages a tree jump for a non-prompt entry (issue #680, Phase 2). */
  stageNavigate(tabId: string, entryId: string, summarize: boolean): Promise<void>;
  /** Re-title a live session from its transcript digest (issue #433). A user action, never automatic. */
  regenerateSessionTitle(tabId: string): Promise<void>;
  /** Re-titles every selected live native row this window runs (issue #988). */
  retitleSessions(tabIds: readonly string[]): Promise<void>;
  setPlanMode(tabId: string, enabled: boolean): Promise<void>;
  executePlan(
    tabId: string,
    context: PlanExecutionContext,
    options?: PlanExecutionOptions,
  ): void;
  refinePlan(tabId: string, notes?: PlanRevisionNotes): void;
  /** Refine whose follow-up asks the planner to run a council plan review first. */
  sendPlanToCouncil(tabId: string, notes?: PlanRevisionNotes): void;
  acceptPlanReview(
    tabId: string,
    review: NonNullable<RpcTabState["planReview"]>,
    itemId?: string,
  ): void;
  clearPlanReview(tabId: string, expectedGateKey?: string): void;
  switchLiveVoice(
    tabId: string,
    request: {
      mode: "park" | "wake";
      reviewKey?: string | null;
      briefOverview?: boolean;
      progress?: boolean;
    },
  ): Promise<void>;
  reconcileLivePlanReview(tabId: string): void;
  explainPlanVoice(tabId: string): Promise<void>;
  loadPlanText(
    tabId: string,
    absPath: string | null,
    itemId?: string,
  ): Promise<void>;
  deferPlanReview(tabId: string): void;
  /** Declines a live gate without executing or reworking (issue #1012). */
  dismissPlanReview(tabId: string): Promise<void>;
  showPlanReview(tabId: string): void;
  /** Re-raises the review for an interrupted plan (ADR-0033). */
  representPlan(tabId: string, planFilePath: string, title: string): Promise<void>;
  refreshTranscriptPlanStatus(tabId: string): Promise<void>;
  loadTranscriptPlanSources(
    tabId: string,
    signal?: AbortSignal,
  ): Promise<{
    sessionId: string;
    candidates: TranscriptPlanCandidate[];
  } | null>;
  adoptTranscriptPlan(tabId: string, selection: TranscriptPlanSelection): Promise<void>;
  /** Stops tracking an interrupted plan; main refuses a live gate. */
  dismissProposedPlan(tabId: string, planFilePath: string): Promise<void>;
  /** PlanReview publishes its local preparation readiness here (§6 guard). */
  setPlanReadiness(
    tabId: string,
    readiness: PlanReadiness | null,
  ): void;
  runSlashCommand(tabId: string, line: string): Promise<void>;
  /** One "!" draft as omp's concurrent bash command; settles its shell row
   *  from the response. No model turn (issue #678). `excludeFromContext`
   *  (issue #1200) asks omp to keep the run out of model context — sent only
   *  when the process advertised the capability, refused with a notice
   *  otherwise. */
  runShellCommand(
    tabId: string,
    command: string,
    opts?: { excludeFromContext?: boolean },
  ): Promise<void>;
  /** omp's abort_bash: cancels every bash running in the tab's process. */
  abortShellCommands(tabId: string): Promise<void>;
  /**
   * omp's ghost-text word completion for the draft (issue #715): the suffix
   * for the prose word ending at `cursor`, or null. Never throws, never
   * paints a failure; an omp without the command or a failing daemon
   * answers null without re-sending (unsupported: until the process is
   * replaced; failure: 30 s).
   */
  predictWord(tabId: string, text: string, cursor: number): Promise<string | null>;
  /** Feeds omp's learner the fate of a shown ghost (issue #715). Fire-and-forget. */
  sendWordPredictionFeedback(tabId: string, feedback: WordPredictionFeedback): void;
  /**
   * One `/goal` or `/guided-goal` line: dispatches omp's native goal command
   * (ADR-0046). Never sends goal prose to the model; a refusal settles the
   * row with omp's reason. */
  runGoalCommand(tabId: string, line: string): Promise<void>;
  /**
   * One `/guided-routine` line: validates host Routines gate, sender kind, and
   * plan mode, then starts the guided Routine authoring interview. */
  runGuidedRoutineCommand(tabId: string, line: string): Promise<void>;
  /**
   * One `/council` line (ADR-0088): an empty launchable roster refuses here
   * with a failed row carrying the Council-settings action and sends nothing;
   * anything else, or an unreadable roster, reaches the bridge verbatim. */
  runCouncilCommand(tabId: string, line: string): Promise<void>;
  /**
   * One `/vibe` line as a command against the session's own vibe bridge
   * (issue #683). Never sends director prose to the model: with no usable
   * bridge it settles the row with the reason instead. Worker traffic
   * (`/vibe spawn|send|wait|kill`) rides the bridge's hidden command channel,
   * not the prompt path. */
  runVibeCommand(tabId: string, line: string): Promise<void>;
  /**
   * Toggle precise mode via the UI control (issue #1747). Coordinates cleanly
   * with Plan mode: enabling Precise while Plan is on exits Plan first.
   */
  setPreciseMode(tabId: string, enabled: boolean): Promise<void>;
  /**
   * Enables precise mode on a ready Build session and confirms the bridge
   * published enabled=true. Never exits Plan, Vibe, or Goal; the caller waits
   * for Build and idle first.
   */
  ensurePreciseMode(tabId: string, timeoutMs?: number): Promise<boolean>;
  /**
   * One `/precise` line as a command against the session's own precise bridge
   * (issue #1747). Supports `/precise`, `/precise on`, `/precise off`, and
   * `/precise <initial prompt>`.
   */
  runPreciseCommand(tabId: string, line: string): Promise<void>;
  /** Dispatches one hidden bridge command quietly (issue #680). */
  runHiddenCommand(tabId: string, command: string, args: string): Promise<void>;
  /**
   * One composer `/btw` line in a native tab (issue #682): text asks a side
   * question, bare `/btw` focuses the Side questions pane. Never reaches the
   * model as prose and appends no transcript row.
   */
  runSideQuestionCommand(tabId: string, line: string): Promise<void>;
  /**
   * One composer `?` draft as a side question (issue #1233): the same native
   * route as `/btw`, focused pane first. False when nothing went out (empty
   * question — a bare `?` is ordinary text, as in omp v19 — or a refusal:
   * over-limit, busy, send failure) so the composer keeps the draft verbatim.
   */
  submitSideQuestionDraft(tabId: string, question: string): Promise<boolean>;
  /** Asks one side question, or a follow-up on `topicId`, through the bridge. False when refused or unsent. */
  askSideQuestion(
    tabId: string,
    question: string,
    topicId?: string,
    title?: string,
    opts?: { aside?: boolean },
  ): Promise<boolean>;
  /** Hands back any in-flight aside card on terminal `agent_end` (#1828). */
  settleAsideCardsOnRunEnd(tabId: string): Promise<void>;
  toggleAsideFold(tabId: string, cardId?: string): void;
  retireHeldAside(tabId: string): void;
  noteMainTurnEndForAsides(
    tabId: string,
    info: { hasToolCalls: boolean; hasText: boolean; aborted: boolean },
  ): void;
  sendAsideSteer(tabId: string, cardId: string): Promise<boolean>;
  /** btw record id → typed side command; rpc strips omp's title (issue #955). */
  sideQuestionTitles: Readonly<Record<string, string>>;
  /** Renders a `side: true` file command through the bridge and asks the result as a side question (issue #955). */
  runSideCommand(tabId: string, name: string, args: string): Promise<void>;
  /** Arms the side-commands bridge and asks it to republish (issue #955); quiet. */
  refreshSideCommands(tabId: string): Promise<void>;
  /** Cancels the running side question. */
  cancelSideQuestion(tabId: string): Promise<void>;
  /** Asks the bridge to re-read `btw-history/` and republish. */
  refreshSideQuestions(tabId: string): Promise<void>;
  /** What each tab's Side questions page shows and holds. */
  sideQuestionsUi: Readonly<Record<string, SideQuestionsUi>>;
  /** Opens one topic on the page; null shows the topic list. */
  openSideQuestion(tabId: string, topicId: string | null): void;
  /** Keeps the ask box's unsent text; `key` is a topic id, or "" for a new question. */
  setSideQuestionDraft(tabId: string, key: string, text: string): void;
  /** Hides a topic now and removes its files once Undo expires. No-op on the running topic. */
  deleteSideQuestion(tabId: string, topicId: string): void;
  /** Restores the latest deleted topic while its Undo is still offered. */
  undoDeleteSideQuestion(tabId: string): void;
  /** omp-ui-side btw `<inject>` send marks, per tab by `topicId:turnIndex` (omp-ui state only; omp keeps no send state over rpc — issue #1029). */
  sideQuestionInjects: Readonly<Record<string, Readonly<Record<string, "sending" | "injected">>>>;
  /** Send a `<inject>` block's text to the tab's main session once: steer while running, else a new turn. False when already sent/in flight, refused, or the send failed (retry by calling again). */
  injectSideQuestion(tabId: string, turnKey: string, text: string): Promise<boolean>;
  /** One subagent verb (issues #684, #713) on omp's native rpc command; the response settles it, never a transcript row. */
  steerSubagent(tabId: string, agentId: string, text: string): Promise<void>;
  killSubagent(tabId: string, agentId: string): Promise<void>;
  /**
   * Continue the run (issue #1272, omp 19.1): omp's `.`/`c` — a running turn
   * is interrupted first, queued input continues the run instead of the
   * continue directive. False when refused or the host lacks the verb; never
   * retried with another command.
   */
  continueRun(tabId: string): Promise<boolean>;
  /**
   * Interrupt-and-deliver-queue (issue #1272, omp 19.1): the TUI's empty
   * Enter — interrupt a streaming run that has queued input and continue it
   * with that input. False when refused or unsupported; an `aborted: false`
   * success is a no-op and still returns true. Never falls back to `abort`
   * plus `prompt` — that would duplicate the queued work omp already holds.
   */
  deliverQueue(tabId: string): Promise<boolean>;
  setTodos(tabId: string, phases: TodoPhase[]): Promise<void>;
  refreshState(tabId: string): Promise<void>;
  refreshStats(tabId: string): Promise<void>;
  refreshAdvisorStats(tabId: string): Promise<void>;
  refreshLimits(tabId: string): Promise<void>;
  /** Arms the approval bridge and asks it to publish the live approval mode (#1971); quiet. */
  refreshApprovalMode(tabId: string): Promise<void>;
  /** Arms the context-breakdown bridge and asks it to republish (issue #1611); quiet. */
  refreshContextBreakdown(tabId: string): Promise<void>;
  /** Arms the session-spend bridge and asks it to republish (issue #866); quiet. */
  refreshSessionSpend(tabId: string): Promise<void>;
  /** Arms the composer-predictions bridge and asks it to republish (issue #1239); quiet. */
  refreshComposerPredictions(tabId: string): Promise<void>;
  /** Asks the bridge for one billed next-message prediction, answered on the next publish (issue #1239). */
  requestComposerPrediction(tabId: string, requestId: string): Promise<void>;
  /** Arms the step-summaries bridge and asks it to republish current branch captions (issue #1689); quiet. */
  refreshStepSummaries(tabId: string): Promise<void>;
  switchModelPreset(tabId: string, name: string | null): Promise<void>;
  /** Arms the async-jobs bridge and asks it to republish (issue #835); quiet. */
  refreshAsyncJobs(tabId: string): Promise<void>;
  /** Cancels one running background job, or every one when `job` is null (issue #835). */
  killAsyncJob(tabId: string, job: { id: string; startTime: number } | null): Promise<void>;
  refreshSubagents(tabId: string): Promise<void>;
  openSubagent(tabId: string, key: string): void;
  closeSubagent(tabId: string): void;
  clearShellExited(tabId: string): void;
  toggleConsole(tabId: string): void;
  openSearch(tabId: string): void;
  closeSearch(tabId: string): void;
  /** Opens the console on an omp TUI and stages `line` for the user to send. */
  startTuiHandoff(tabId: string, line: string): void;
  /** Types the staged line into the running TUI; no-op once it has exited. */
  sendTuiHandoff(tabId: string): void;
  /** Drops the staged handoff, returning the drawer to a plain login shell. */
  dismissTuiHandoff(tabId: string): void;
  /**
   * Branch state is keyed by projectKey(instanceId, projectCwd) (issue #416):
   * the same path on two instances is two repositories.
   */
  refreshBranches(
    projectCwd: string,
    opts?: BranchListOptions,
    instanceId?: string | null,
  ): Promise<void>;
  checkoutGitBranch(
    projectCwd: string,
    name: string,
    opts?: { create?: boolean },
    instanceId?: string | null,
  ): Promise<string | null>;
  pullGitBranch(projectCwd: string, instanceId?: string | null): Promise<string | null>;
  /** Bumps the project's diff-pane revision so a mounted DiffsPane re-reads (issue #711). */
  refreshBranchDiff(projectCwd: string, instanceId?: string | null): void;
  /**
   * Pushes or publishes one named branch (issue #414). Resolves the structured
   * PushResult — git state is an answer; only a transport failure throws.
   */
  pushGitBranch(
    projectCwd: string,
    branch: string,
    instanceId?: string | null,
  ): Promise<PushResult>;
  /** The host's new-PR URL for base...head; null when the remote has no web face. */
  getPullRequestUrl(
    projectCwd: string,
    base: string,
    head: string,
    instanceId?: string | null,
  ): Promise<string | null>;
  resolveMergeDestination(
    projectCwd: string,
    base: string | null,
    instanceId?: string | null,
  ): Promise<MergeDestination>;
  readMergeBackStatus(
    projectCwd: string,
    branch: string,
    destination: string,
    worktreePath: string | null,
    instanceId?: string | null,
  ): Promise<MergeBackStatus>;
  createBranch(
    projectCwd: string,
    name: string,
    startPoint: string,
    instanceId?: string | null,
  ): Promise<void>;
  mergeWorktreeBranch(
    projectCwd: string,
    branch: string,
    destination: string,
    instanceId?: string | null,
  ): Promise<MergeBackResult>;
  /** Appends a transcript notice (issue #272); no-ops for tabs without rpc state. */
  appendNotice(tabId: string, text: string, level?: "info" | "warn" | "error"): void;
  suggestBranchName(
    projectCwd: string,
    planContext: string,
    instanceId?: string | null,
  ): Promise<string | null>;
}
