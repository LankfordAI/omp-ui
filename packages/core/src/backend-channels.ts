import type {
  AutoSettledSession,
  AdvisorDefaults,
  AgentMode,
  ApprovalMode,
  AudioDeviceRole,
  AudioDevicesSnapshot,
  ServiceTier,
  AppUpdateRestartResult,
  AppUpdateState,
  BackendState,
  BranchDiff,
  BranchDiffStat,
  BranchFileLines,
  HostStats,
  ProjectFileBytesResult,
  ProjectFileReadResult,
  ProjectFileWriteResult,
  LocalFileReadResult,
  EvalMediaReadResult,
  MediaCatalogSnapshot,
  BranchList,
  BranchListOptions,
  CheckoutReservationResult,
  ConsoleProgram,
  DeleteSessionPreview,
  DeleteSessionResult,
  DocumentAttachment,
  DiagnosticsExportRequest,
  DiagnosticsExportResult,
  AnonymizeSessionResult,
  AuthCarryResult,
  IngestFinishResult,
  PackStartResult,
  DiagnosticsPreview,
  DirBrowseResult,
  DiscardedApplyResult,
  FinishOutcome,
  DiscardedChange,
  GlassChrome,
  ImageAttachment,
  McpServersResult,
  InstanceIdentity,
  JudgeModelSnapshot,
  TtsModelSnapshot,
  KnowledgeHome,
  ModelCatalogSnapshot,
  ModelCompatState,
  McpSetEnabledRequest,
  ProjectMcpPreference,
  HostToolGroup,
  HostToolPreference,
  MemoryOverview,
  ExperimentDetail,
  ProjectExperiments,
  RunLogResult,
  MergeBackResult,
  MergeBackStatus,
  MergeDestination,
  OmpSettingValue,
  OmpSettingsSnapshot,
  OmpUpdateState,
  PlanFormat,
  ProjectRecord,
  ProjectIcon,
  ProjectIconRequest,
  ProjectOpenAvailability,
  ProjectOpenTarget,
  RemoteVsCodeTarget,
  ProjectWorktreeSetup,
  ProjectScalarResult,
  ProjectSpendCapsResult,
  SpendCapKey,
  ProjectSubagentModelsResult,
  ProviderKeysSnapshot,
  PushResult,
  PythonCheckSnapshot,
  ProviderOAuthState,
  ProviderOAuthStatus,
  ProviderSignOutResult,
  RemoteBind,
  RemoteTlsMode,
  RemoteInstanceInput,
  RemoteInstancePatch,
  RemoteInstanceTlsProbeResult,
  RemoteState,
  ResolvedMentionContext,
  ScopedCapabilitiesResult,
  ScopedCapabilityMutation,
  WatchdogRosterResult,
  WatchdogWriteRequest,
  SessionMode,
  SessionReference,
  SpawnAnswer,
  SpawnRequest,
  StatsOverview,
  StatsQuery,
  StatsSyncMode,
  StatsSyncState,
  SttModelSnapshot,
  SttTranscribeRequest,
  SttTranscribeResult,
  TranscriptWidth,
  TranscriptStyle,
  UpdateTrain,
  VaultDetection,
  VaultNoteVoice,
  WebSearchProviderSnapshot,
  WorktreeReleaseOptions,
  WorktreeReleaseResult,
  WorktreeSyncResult,
  WorktreeSetupState,
  WorkspacePolicy,
  SwarmActivityEntry,
  SwarmDetail,
  SwarmEvent,
  SwarmMember,
  SwarmPostsPage,
  SwarmRoleModels,
  SwarmStartOptions,
  SwarmResumeOptions,
  SwarmSummary,
  SwarmWorkerToolCallPayload,
  PlanReviewLoopMode,
  StartLinkedPlanBuildRequest,
  StartLinkedPlanBuildResult,
  SwarmWorkerToolReplyPayload,
} from "./types";
import type { LiveAudioEntry, LiveAudioLoad, LiveHistoryEntry, LiveHistoryTurn } from "./live-voice";
import type { SubagentModelMap } from "./subagent-model";
import type { AgentPage, AgentQuery, Command, Receipt } from "./agents/types";
import type { AgentProposalDraft } from "./agents/agent-tool-args";
import type { KeybindingOverrides } from "./keybindings";
import type { CouncilRosterView, CouncilWriteRequest } from "./council-config";
import type { SessionCouncilStatus } from "./council-roster-snapshot";
import type { SessionCapabilitiesResult, SetSessionToolEnabledResult, SetSessionCapabilityOverridesResult } from "./capabilities";
import type { SessionCapabilityOverrides } from "./types";
import type { CollabAccess, CollabTabSnapshot, CollabTabState } from "./collab";
import type {
  ChatToolClearRequest,
  ChatToolOverrideRequest,
  ChatToolRows,
} from "./chat-tools";
import type {
  BrowserPaneEnsureResult,
  BrowserPaneInputEvent,
  BrowserPaneNavigate,
  BrowserPanePickResult,
  BrowserPaneState,
  BrowserPaneClearDataResult,
} from "./browser-pane";
import type {
  DevicePaneAction,
  DevicePaneEnsureResult,
  DevicePaneInputEvent,
  DevicePaneState,
} from "./device-pane";
import type { NotificationCue } from "./notification-cue";
import type { RpcFrame } from "./rpc/codec";
import type {
  GuestBranchDiff,
  GuestBranchDiffStat,
  GuestSessionLaunchResult,
  GuestUploadHandle,
  GuestUploadRequest,
  NativeShareChatMessage,
  NativeShareCreateOptions,
  NativeShareCreateResult,
  NativeShareInventory,
  NativeSharePresenceEntry,
  NativeShareProjectSummary,
  NativeShareQueueOwners,
  NativeShareRestoredDrafts,
  NativeShareRole,
  NativeShareTabSummary,
} from "./native-share";
import type {
  ManagedShareCloudflaredDisconnectInput,
  ManagedShareCloudflaredLoginInput,
  ManagedShareCloudflaredNamedConfigureInput,
  ManagedShareCloudflaredView,
  ManagedShareRelayConfigureInput,
  ManagedShareStartInput,
  ManagedShareState,
} from "./managed-share";
import type { ReviewAck, ReviewEdit, ReviewRange, ReviewResolution, ReviewSnapshot } from "./native-share-review";
import type {
  SharedSketchAck,
  SharedSketchEdit,
  SharedSketchEvent,
  SharedSketchId,
  SharedSketchLive,
  SharedSketchSaveState,
  SharedSketchSnapshot,
  SharedSketchSummary,
} from "./native-share-sketches";
import type { SketchDoc } from "./sketch";
import type { CanvasAccessLevel, CanvasAccessState } from "./canvas-tools";
import type {
  SoloSketchEditResult,
  SoloSketchEvent,
  SoloSketchId,
  SoloSketchListResult,
  SoloSketchOwnerEdit,
  SoloSketchSaveState,
  SoloSketchSnapshot,
  SoloSketchSummary,
} from "./solo-sketch";
import type {
  DocAuthor,
  DocEpoch,
  DocSyncCursor,
  SharedDocAck,
  SharedDocCursor,
  SharedDocEdit,
  SharedDocGrant,
  SharedDocId,
  SharedDocOp,
  SharedDocRevision,
  SharedDocSendSelection,
  SharedDocSyncResult,
} from "./native-share-docs";
import type {
  SharedArtifactEpoch,
  SharedArtifactGrant,
  SharedArtifactId,
  SharedArtifactOwnerEdit,
  SharedArtifactOwnerGrantEntry,
  SharedArtifactPatchAck,
  SharedArtifactPatchOp,
  SharedArtifactPublishPreview,
  SharedArtifactRevisionStatus,
  SharedArtifactSnapshot,
  SharedArtifactSyncCursor,
  SharedArtifactSyncResult,
} from "./native-share-artifacts";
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
} from "./share-people";
import type {
  FleetAuditEntry,
  FleetDetachedExecRequest,
  FleetDetachedExecStartOutcome,
  FleetDispatchRequest,
  FleetDispatchResult,
  FleetExecOutcome,
  FleetExecPollOutcome,
  FleetExecPollRequest,
  FleetSendOutcome,
  FleetSendRequest,
  FleetFinishOutcome,
  FleetFinishRequest,
  FleetSessionRequest,
  FleetStopOutcome,
  FleetSettleOutcome,
  FleetExecRequest,
  FleetGrantRaiseOutcome,
  FleetGrantRaiseRequest,
  FleetHostReport,
  FleetMachine,
  FleetProjectFilesOutcome,
  FleetProjectFilesRequest,
  FleetProjectManageOutcome,
  FleetProjectManageRequest,
  FleetProviderKeysOutcome,
  FleetProviderKeysRequest,
  FleetUpdateAck,
  FleetUpdateAllRun,
  FleetUpdateAllStart,
  FleetUpdateMemberRequest,
  FleetUpdatePollOutcome,
  FleetUpdatePollRequest,
  FleetUpdateRequest,
  FleetRequester,
  FleetRung,
  FleetTerminalEndRequest,
  FleetTerminalOpenOutcome,
  FleetTerminalOpenRequest,
  FleetTerminalRenewOutcome,
  FleetTerminalRenewRequest,
  FleetTerminalStartOutcome,
  PlacementPreference,
  ProjectCopyPreview,
  ProjectCopyResult,
} from "./fleet";
import type {
  FleetInteractiveSpawnRequest,
  FleetInteractiveSpawnResult,
} from "./spawn-request";
import type { FleetPairingInviteView } from "./fleet-peers";
import type { DiscoveredPeer, TailscaleServeInfo } from "./fleet-discovery";
import type {
  FleetGitBundlePullAbortRequest,
  FleetGitBundlePullChunkOutcome,
  FleetGitBundlePullChunkRequest,
  FleetGitBundlePullStartOutcome,
  FleetGitBundlePullStartRequest,
  FleetGitBundlePushChunkOutcome,
  FleetGitBundlePushChunkRequest,
  FleetGitBundlePushFinishOutcome,
  FleetGitBundlePushFinishRequest,
  FleetGitBundlePushStartOutcome,
  FleetGitBundlePushStartRequest,
  FleetGitHasCommitOutcome,
  FleetGitHasCommitRequest,
  FleetPullBranchOptions,
  FleetPullBranchResult,
} from "./fleet-git-sync";
import type {
  ContinueOnHostOutcome,
  ContinueOnHostRequest,
  SessionHandoffFinishOutcome,
  SessionHandoffFinishRequest,
  SessionHandoffGitCleanupRequest,
  SessionHandoffGitOpenOutcome,
  SessionHandoffGitOpenRequest,
  SessionHandoffInfoOutcome,
  SessionHandoffInfoRequest,
  SessionHandoffMarkMovedOutcome,
  SessionHandoffMarkMovedRequest,
  SessionHandoffPreflightOutcome,
  SessionHandoffPreflightRequest,
  SessionHandoffPreviewRequest,
  SessionHandoffProgress,
  SessionHandoffStopOutcome,
  SessionHandoffStopRequest,
} from "./session-handoff";
import type {
  ArtifactAcceptRevisionRequest, ArtifactApplyCaptureRequest, ArtifactDeleteRequest,
  ArtifactDescribeRequest, ArtifactDescription, ArtifactKeepRequest, ArtifactLibraryChanged,
  ArtifactListRequest, ArtifactListResult, ArtifactPartResult, ArtifactPinRequest, ArtifactPrepareRefreshRequest,
  ArtifactReadRequest, ArtifactReadThumbnailRequest, ArtifactRecord, ArtifactReference, ArtifactReferenceRequest,
  ArtifactRefreshRequest, ArtifactResolveSourceRequest, ArtifactSourceLookup, ArtifactThumbnailResult,
  ArtifactRenameRequest, ArtifactDiscardCaptureRequest, ArtifactDismissRefreshRequest, ArtifactPruneRequest, ArtifactPruneResult, ArtifactRestoreSnapshotRequest, ArtifactSavePartRequest, ArtifactExportHtmlSourceRequest, ArtifactExportOpenUiSourceRequest, ArtifactPatchUserStateRequest, ArtifactPatchDraftStateRequest, ArtifactDraft,
  ArtifactDraftDataRequest, ArtifactDraftDataResult,
} from "./artifacts";
import { artifactFailure, serializeArtifactFailure } from "./artifacts";
import {
  PLAN_DISMISS,
  PLAN_EXECUTE,
  PLAN_EXECUTE_LINKED,
  PLAN_REFINE,
  type PlanAnswerResult,
  type PlanReviewVerdict,
} from "./plan";
import {
  agentModeCodec,
  agentCommandCodec,
  agentQueryCodec,
  approvalModeCodec,
  spendCapKeyCodec,
  serviceTierCodec,
  any,
  browserPaneInputCodec,
  browserPaneNavigateCodec,
  devicePaneActionCodec,
  devicePaneInputCodec,
  collabAccessCodec,
  arrayOf,
  diagnosticsExportRequestCodec,
  bool,
  branchListOptionsCodec,
  checkoutOptionsCodec,
  documentAttachmentCodec,
  consoleProgramCodec,
  glassChromeCodec,
  keybindingOverridesCodec,
  vsCodeThemeFileCodec,
  storedThemeDraftCodec,
  backdropHashCodec,
  themeRepositoryInputCodec,
  repositoryThemeInstallCodec,
  imageAttachmentCodec,
  knowledgeHomeCodec,
  liveHistoryTurnCodec,
  planReviewLoopMaxExchangesCodec,
  planReviewLoopModeCodec,
  settledRetentionDaysCodec,
  startLinkedPlanBuildRequestCodec,
  lit,
  capabilityOverridesCodec,
  mcpSetEnabledRequestCodec,
  nullable,
  num,
  ompSettingValueCodec,
  objectOf,
  oneOf,
  planFormatCodec,
  projectOpenTargetCodec,
  projectIconRequestCodec,
  remoteBindCodec,
  remoteTlsModeCodec,
  remoteInstanceInputCodec,
  remoteInstancePatchCodec,
  rpcFrameCodec,
  scopedCapabilityMutationCodec,
  councilWriteCodec,
  watchdogWriteCodec,
  sessionModeCodec,
  spawnRequestCodec,
  str,
  sttTranscribeRequestCodec,
  trailingOptional,
  transcriptWidthCodec,
  transcriptStyleCodec,
  updateTrainCodec,
  vaultNoteVoiceCodec,
  workspacePolicyCodec,
  finishOutcomeCodec,
  projectWorktreeSetupCodec,
  worktreeReleaseOptionsCodec,
  fleetDetachedExecRequestCodec,
  fleetDispatchRequestCodec,
  fleetInteractiveSpawnRequestCodec,
  fleetExecPollRequestCodec,
  fleetSendRequestCodec,
  heldPromptRequestCodec,
  scheduledPromptRequestCodec,
  fleetFinishRequestCodec,
  fleetSessionRequestCodec,
  fleetExecRequestCodec,
  fleetProjectFilesCodec,
  fleetProjectManageCodec,
  fleetProviderKeysRequestCodec,
  fleetUpdateMemberRequestCodec,
  fleetUpdatePollRequestCodec,
  fleetUpdateRequestCodec,
  fleetGrantRaiseCodec,
  fleetRequesterCodec,
  fleetTerminalEndRequestCodec,
  fleetTerminalIdCodec,
  fleetTerminalOpenRequestCodec,
  fleetTerminalRenewRequestCodec,
  fleetGitHasCommitRequestCodec,
  fleetGitBundlePushStartRequestCodec,
  fleetGitBundlePushChunkRequestCodec,
  fleetGitBundlePushFinishRequestCodec,
  fleetGitBundlePullStartRequestCodec,
  fleetGitBundlePullChunkRequestCodec,
  fleetGitBundlePullAbortRequestCodec,
  sessionHandoffPreviewRequestCodec,
  continueOnHostRequestCodec,
  sessionHandoffInfoRequestCodec,
  sessionHandoffStopRequestCodec,
  sessionHandoffGitOpenRequestCodec,
  sessionHandoffPreflightRequestCodec,
  sessionHandoffGitCleanupRequestCodec,
  sessionHandoffFinishRequestCodec,
  sessionHandoffMarkMovedRequestCodec,
  fleetPullBranchOptionsCodec,
  machineKeyCodec,
  placementPreferenceCodec,
  type ArgCodec,
  type ArgCodecs,
  subagentModelMapCodec,
  webhookInputCodec,
  webhookPatchCodec,
  mcpClientInputCodec,
  mcpClientPatchCodec,
  artifactListCodec, artifactDescribeCodec, artifactReadCodec, artifactSourceCodec, artifactDraftDataCodec,
  artifactKeepCodec, artifactAcceptCodec, artifactReferenceCodec, artifactRefreshCodec,
  artifactApplyCodec, artifactDiscardCodec, artifactDeleteCodec,
  artifactRenameCodec, artifactPinCodec, artifactReadThumbnailCodec, artifactDiscardCaptureCodec, artifactDismissRefreshCodec, artifactPruneCodec, artifactRestoreCodec,
  artifactSavePartCodec, artifactExportHtmlCodec, artifactExportOpenUiCodec, artifactPatchUserStateCodec, artifactPatchDraftStateCodec,
  spillIdCodec,
  routineInputCodec,
  routinePatchCodec,
  routineDryRunRequestCodec,
  routineSpendDefaultsCodec,
  routineTestScriptRequestCodec,
  swarmStartOptionsCodec,
  swarmResumeOptionsCodec,
  swarmRoleModelsCodec,
  swarmDefaultSpendCapUsdCodec,
  swarmWorkerToolReplyCodec,
  projectMcpPreferenceCodec,
  hostToolGroupCodec,
  hostToolPreferenceCodec,
  customizationsSourcePrefsCodec,
  customizationsBrowseGithubMcpCodec,
  customizationsBrowseSkillsShCodec,
  customizationsPreviewSkillsShCodec,
  customizationsReadSkillsShFileCodec,
  customizationsBrowseSkillshareCodec,
  customizationsDiscoverPluginsCodec,
  customizationsManageMarketplaceCodec,
  mcpUpsertServerCodec,
  mcpRemoveServerCodec,
  customizationsPluginActionCodec,
  customizationsInstallSkillsShCodec,
  customizationsRemoveLocalSkillCodec,
  customizationsSkillshareActionCodec,
  guestUploadRequestCodec,
  nativeShareCreateOptionsCodec,
  managedShareCloudflaredDisconnectInputCodec,
  managedShareCloudflaredLoginInputCodec,
  managedShareCloudflaredNamedConfigureInputCodec,
  managedShareRelayConfigureInputCodec,
  managedShareStartInputCodec,
  reviewEditCodec,
  reviewRangesCodec,
  reviewTabCodec,
  sharedDocIdCodec,
  sharedDocUuidCodec,
  sharedDocCursorCodec,
  sharedDocOpCodec,
  sharedDocEditCodec,
  sharedDocSyncCursorCodec,
  sharedDocSendSelectionCodec,
  sharedArtifactIdCodec,
  sharedArtifactUuidCodec,
  sharedArtifactSyncCursorCodec,
  sharedArtifactPatchOpCodec,
  sharedArtifactOwnerEditCodec,
  sharedSketchBaseCodec,
  sharedSketchEditCodec,
  sharedSketchIdCodec,
  sharedSketchLiveCodec,
  sharedSketchTitleCodec,
  sketchSizeCodec,
  canvasAccessLevelCodec,
  soloSketchDocCodec,
  soloSketchIdCodec,
  soloSketchOwnerEditCodec,
  shareGrantsPatchCodec,
  shareGroupCreateInputCodec,
  shareGroupUpdateInputCodec,
  sharePersonCreateInputCodec,
  sharePersonIssueInviteOptionsCodec,
  sharePersonUpdateInputCodec,
} from "./backend-arg-codecs";
import type {
  CustomizationsBrowseGithubMcpRequest,
  CustomizationsBrowseSkillshareRequest,
  CustomizationsBrowseSkillsShRequest,
  CustomizationsDiscoverPluginsRequest,
  CustomizationsInstallSkillsShRequest,
  CustomizationsManageMarketplaceRequest,
  CustomizationsPluginActionRequest,
  CustomizationsPluginActionResult,
  CustomizationsPreviewSkillsShRequest,
  CustomizationsReadSkillsShFileRequest,
  CustomizationsRemoveLocalSkillRequest,
  CustomizationsSkillshareActionRequest,
  CustomizationsSkillshareActionResult,
  CustomizationsSourcePrefs,
  CustomizationsStatus,
  GitHubMcpPage,
  InstalledLocalSkill,
  McpRemoveServerRequest,
  McpUpsertServerRequest,
  OmpPluginCatalogEntry,
  SkillshareSearchResult,
  SkillsShInstallPreview,
  SkillsShFileContent,
  SkillsShPage,
} from "./customizations-types";
import type { SpillReadResult } from "./spill";
import type { HeldPromptPayload, HeldPromptRequest } from "./held-prompt";
import type { ScheduledPromptRequest } from "./scheduled-prompt";
import type { WebhookInput, WebhookPatch, WebhookSecretReveal, WebhooksState } from "./webhook";
import type {
  RoutineCatalogSnapshot,
  RoutineDryRunRequest,
  RoutineDryRunResult,
  RoutineInput,
  RoutinePatch,
  RoutineRecord,
  RoutineSpendDefaultsInput,
  RoutineTestScriptRequest,
  RoutineTestScriptResult,
  RoutinesState,
} from "./routine";
import type { ThemeMode } from "./theme";
import type { VsCodeImportResult, VsCodeThemeFileInput } from "./vscode-theme";
import type { SaveStoredThemeResult, StoredThemeDraft } from "./theme-file";
import type { ThemeBackdropBytes } from "./theme-backdrop";
import type {
  RepositoryThemeBackdropResult,
  RepositoryThemeInstallRequest,
  ThemeRepositoryAddResult,
  ThemeRepositoryListingResult,
} from "./theme-repository-format";
import type { McpClientInput, McpClientPatch, McpEndpointState, McpTokenReveal } from "./mcp-endpoint";

const sevenDaysCodec = lit(7);
const thirtyDaysCodec = lit(30);
const statsQueryCodec = objectOf<StatsQuery>({
  rangeDays: nullable({
    expected: "7 or 30",
    decode(value, path) {
      return (value === 7 ? sevenDaysCodec : thirtyDaysCodec).decode(value, path);
    },
  }),
  projectKey: nullable(str()),
  provider: nullable(str()),
  model: nullable(objectOf({ provider: str(), id: str() })),
  agentType: nullable(str()),
});

declare const CHANNEL_ARGS: unique symbol;

/** Runtime descriptor for a request/reply channel. */
export interface RequestChannel<Args extends unknown[], Result> {
  readonly kind: "request";
  readonly args: ArgCodecs<NoInfer<Args>>;
  readonly $result?: Result;
  readonly [CHANNEL_ARGS]?: Args;
}

/** Runtime descriptor for a fire-and-forget client notification. */
export interface NotifyChannel<Args extends unknown[]> {
  readonly kind: "notify";
  readonly args: ArgCodecs<NoInfer<Args>>;
  readonly [CHANNEL_ARGS]?: Args;
}

/** Type-only marker for an event emitted by the backend. */
export interface EventChannel<Args extends unknown[]> {
  readonly kind: "event";
  /** Frames a transport may drop for a slow client; never set on pty:data / shell:data (#529). */
  readonly lossy?: true;
  readonly $args?: Args;
}

const EVENT = { kind: "event" } as const;
const LOSSY_EVENT = { kind: "event", lossy: true } as const;

/** Declares a request/reply channel's argument tuple, codecs, and result. */
function request<Args extends unknown[], Result>(
  args: ArgCodecs<Args>,
): RequestChannel<Args, Result> {
  return { kind: "request", args };
}

/** Declares a fire-and-forget notification channel's argument tuple and codecs. */
function notify<Args extends unknown[]>(args: ArgCodecs<Args>): NotifyChannel<Args> {
  return { kind: "notify", args };
}

/** Declares a backend event channel's callback argument tuple. */
function event<Args extends unknown[]>(): EventChannel<Args> {
  return EVENT;
}

/** Declares an event a transport may drop for a slow client (#529). */
function lossyEvent<Args extends unknown[]>(): EventChannel<Args> {
  return LOSSY_EVENT;
}

/**
 * The renderer↔backend seam (ADR-0002). A capability is declared once here;
 * the public client, channel names, and main-process handler table derive from it.
 */
export const BACKEND_CHANNELS = {
  getState: { channel: "state:get", ...request<[], BackendState>([]) },
  artifactList: { channel: "artifacts:list", ...request<[input: ArtifactListRequest], ArtifactListResult>([artifactListCodec]) },
  artifactDescribe: { channel: "artifacts:describe", ...request<[input: ArtifactDescribeRequest], ArtifactDescription>([artifactDescribeCodec]) },
  artifactReadPart: { channel: "artifacts:readPart", ...request<[input: ArtifactReadRequest], ArtifactPartResult>([artifactReadCodec]) },
  artifactReadDraftData: { channel: "artifacts:readDraftData", ...request<[input: ArtifactDraftDataRequest], ArtifactDraftDataResult>([artifactDraftDataCodec]) },
  artifactResolveSource: { channel: "artifacts:resolveSource", ...request<[input: ArtifactResolveSourceRequest], ArtifactSourceLookup>([artifactSourceCodec]) },
  artifactKeep: { channel: "artifacts:keep", ...request<[input: ArtifactKeepRequest], ArtifactRecord>([artifactKeepCodec]) },
  artifactAcceptRevision: { channel: "artifacts:acceptRevision", ...request<[input: ArtifactAcceptRevisionRequest], ArtifactRecord>([artifactAcceptCodec]) },
  artifactReference: { channel: "artifacts:reference", ...request<[input: ArtifactReferenceRequest], ArtifactReference>([artifactReferenceCodec]) },
  artifactPrepareRefresh: { channel: "artifacts:prepareRefresh", ...request<[input: Omit<ArtifactPrepareRefreshRequest, "sessionId" | "includeData">], {request: ArtifactRefreshRequest; reference: ArtifactReference}>([artifactRefreshCodec]) },
  artifactApplyCapture: { channel: "artifacts:applyCapture", ...request<[input: ArtifactApplyCaptureRequest], ArtifactRecord>([artifactApplyCodec]) },
  artifactDiscardDraft: { channel: "artifacts:discardDraft", ...request<[input: {draftId: string}], void>([artifactDiscardCodec]) },
  artifactDelete: { channel: "artifacts:delete", ...request<[input: ArtifactDeleteRequest], void>([artifactDeleteCodec]) },
  artifactRename: { channel: "artifacts:rename", ...request<[input: ArtifactRenameRequest], ArtifactRecord>([artifactRenameCodec]) },
  artifactPin: { channel: "artifacts:pin", ...request<[input: ArtifactPinRequest], ArtifactRecord>([artifactPinCodec]) },
  artifactReadThumbnail: { channel: "artifacts:readThumbnail", ...request<[input: ArtifactReadThumbnailRequest], ArtifactThumbnailResult>([artifactReadThumbnailCodec]) },
  artifactDiscardCapture: { channel: "artifacts:discardCapture", ...request<[input: ArtifactDiscardCaptureRequest], void>([artifactDiscardCaptureCodec]) },
  artifactDismissRefresh: { channel: "artifacts:dismissRefresh", ...request<[input: ArtifactDismissRefreshRequest], void>([artifactDismissRefreshCodec]) },
  artifactPrune: { channel: "artifacts:prune", ...request<[input: ArtifactPruneRequest], ArtifactPruneResult>([artifactPruneCodec]) },
  artifactRestoreSnapshot: { channel: "artifacts:restoreSnapshot", ...request<[input: ArtifactRestoreSnapshotRequest], ArtifactRecord>([artifactRestoreCodec]) },
  artifactSavePart: { channel: "artifacts:savePart", ...request<[input: ArtifactSavePartRequest], string | null>([artifactSavePartCodec]) },
  artifactExportHtmlSource: { channel: "artifacts:exportHtmlSource", ...request<[input: ArtifactExportHtmlSourceRequest], string | null>([artifactExportHtmlCodec]) },
  artifactExportOpenUiSource: { channel: "artifacts:exportOpenUiSource", ...request<[input: ArtifactExportOpenUiSourceRequest], string | null>([artifactExportOpenUiCodec]) },
  artifactPatchUserState: { channel: "artifacts:patchUserState", ...request<[input: ArtifactPatchUserStateRequest], ArtifactRecord>([artifactPatchUserStateCodec]) },
  artifactPatchDraftState: { channel: "artifacts:patchDraftState", ...request<[input: ArtifactPatchDraftStateRequest], ArtifactDraft>([artifactPatchDraftStateCodec]) },
  onArtifactLibraryChanged: {channel: "artifacts:changed", ...event<[change: ArtifactLibraryChanged]>()},
  /**
   * Registers a directory as a project. `path` may be ~-prefixed or absolute;
   * the backend expands, resolves, and validates it is an existing directory,
   * rejecting with a user-facing message otherwise. An already-registered path
   * resolves to its existing record.
   */
  addProject: { channel: "project:add", ...request<[path: string], ProjectRecord>([str()]) },
  /**
   * Reports which external project-open targets are available. The host
   * resolves this once and caches the result for the application lifetime.
   */
  getProjectOpenAvailability: {
    channel: "project:openAvailability",
    ...request<[], ProjectOpenAvailability>([]),
  },
  /**
   * Opens a project in the selected external target. Rejects with an
   * actionable, user-facing message when the target cannot be opened.
   */
  openProject: {
    channel: "project:open",
    ...request<[projectPath: string, target: ProjectOpenTarget], void>([str(), projectOpenTargetCodec]),
  },
  /**
   * Whether a joined instance's checkouts can open in this computer's VS Code
   * over Remote-SSH (issue #995, ADR-0083): reads the member's host report and
   * this computer's cached port-22 probe. Host-local; never proxied.
   */
  getRemoteVsCodeTarget: {
    channel: "project:remoteVsCodeTarget",
    ...request<[instanceId: string], RemoteVsCodeTarget>([str()]),
  },
  /**
   * Opens one checkout of a joined instance in this computer's VS Code over
   * Remote-SSH. Main re-derives the ssh target and accepts only a project or
   * session path that instance reported; rejects while `remoteVsCodeEnabled`
   * is off. Host-local; never proxied.
   */
  openRemoteVsCode: {
    channel: "project:openRemoteVsCode",
    ...request<[instanceId: string, remotePath: string], void>([str(), str()]),
  },
  /** Directory listing for the in-app project picker (read-only, never mutates). */
  browseDirectories: {
    channel: "dir:browse",
    ...request<[partialPath: string], DirBrowseResult>([str()]),
  },
  removeProject: { channel: "project:remove", ...request<[path: string], void>([str()]) },
  /**
   * Pins the project's default main model (issue #257) — the `provider/id`
   * selector new sessions boot with, ahead of last-used memory. null clears
   * the pin.
   */
  setProjectDefaultModel: {
    channel: "project:setDefaultModel",
    ...request<[projectPath: string, model: string | null], void>([str(), nullable(str())]),
  },
  /**
   * Pins the project's default advisor model (issue #257) — the
   * `model[:level]` selector a new session's advisor uses when the advisor
   * on/off chain enables it. null clears the pin.
   */
  setProjectDefaultAdvisorModel: {
    channel: "project:setDefaultAdvisorModel",
    ...request<[projectPath: string, model: string | null], void>([str(), nullable(str())]),
  },
  /** Turns the project's browser clock on or off (see CONTEXT.md "Browser clock"). */
  setProjectBrowserClock: {
    channel: "project:setBrowserClock",
    ...request<[projectPath: string, on: boolean], void>([str(), bool()]),
  },
  /** Sets or clears the project's workspace policy override (null inherits host default). */
  setProjectWorkspacePolicy: {
    channel: "project:setWorkspacePolicy",
    ...request<[projectPath: string, policy: WorkspacePolicy | null], void>([
      str(),
      nullable(workspacePolicyCodec),
    ]),
  },
  /** Records or clears the project's last successful Finish worktree outcome. */
  setProjectLastFinishOutcome: {
    channel: "project:setLastFinishOutcome",
    ...request<[projectPath: string, outcome: FinishOutcome | null], void>([
      str(),
      nullable(finishOutcomeCodec),
    ]),
  },
  /** Sets or clears the project's opt-in worktree setup config. */
  setProjectWorktreeSetup: {
    channel: "project:setWorktreeSetup",
    ...request<[projectPath: string, setup: ProjectWorktreeSetup | null], void>([
      str(),
      nullable(projectWorktreeSetupCodec),
    ]),
  },
  /** Sets or clears per-project default model overrides for /swarm agent roles. */
  setProjectSwarmModels: {
    channel: "project:setSwarmModels",
    ...request<[projectPath: string, models: SwarmRoleModels | null], void>([
      str(),
      nullable(swarmRoleModelsCodec),
    ]),
  },
  /** Sets a per-project MCP server preference override (issue #1567). */
  setProjectMcpServerOverride: {
    channel: "project:setMcpServerOverride",
    ...request<[projectPath: string, name: string, pref: ProjectMcpPreference], void>([
      str(),
      str(),
      projectMcpPreferenceCodec,
    ]),
  },
  /** Sets a per-project host-tool preference override (issue #1740). */
  setProjectHostToolOverride: {
    channel: "project:setHostToolOverride",
    ...request<[projectPath: string, group: HostToolGroup, pref: HostToolPreference], void>([
      str(),
      hostToolGroupCodec,
      hostToolPreferenceCodec,
    ]),
  },
  /** Sets a Chat-scope host-tool preference override (issue #1740). */
  setChatHostToolOverride: {
    channel: "chat:setHostToolOverride",
    ...request<[group: HostToolGroup, pref: HostToolPreference], void>([
      hostToolGroupCodec,
      hostToolPreferenceCodec,
    ]),
  },
  /** Sets or clears the project's Knowledge home (CONTEXT.md "Knowledge home"); applies to the next spawn. */
  setProjectKnowledgeHome: {
    channel: "project:setKnowledgeHome",
    ...request<[projectPath: string, home: KnowledgeHome | null], void>([str(), nullable(knowledgeHomeCodec)]),
  },
  /**
   * Changes the project's icon (issue #1000): re-run detection, show
   * initials, or use a picked image. The owning instance decodes and shrinks
   * the image and answers with the icon it stored (null: detection found
   * nothing). Rejects with a user-facing message when a picked file is not an
   * image it can show.
   */
  setProjectIcon: {
    channel: "project:setIcon",
    ...request<[projectPath: string, icon: ProjectIconRequest], ProjectIcon | null>([str(), projectIconRequestCodec]),
  },
  /**
   * The project layer's `task.agentModelOverrides` (ADR-0031): the map plus
   * the raw read, so an `unsupported` shape (flow mapping, anchor, duplicate
   * key) surfaces verbatim and the row can explain itself.
   */
  getProjectSubagentModels: {
    channel: "project:getSubagentModels",
    ...request<[projectCwd: string], ProjectSubagentModelsResult>([str()]),
  },
  /**
   * Writes ONE entry of the project's `task.agentModelOverrides` — one at a
   * time, so an unrelated hand-written key survives. null deletes the entry.
   */
  setProjectSubagentModel: {
    channel: "project:setSubagentModel",
    ...request<[projectCwd: string, agent: string, value: string | null], void>([str(), str(), nullable(str())]),
  },
  /**
   * The project layer's `task.maxConcurrency` (issue #569): the value plus the
   * raw read, so an `unsupported` shape (flow mapping, anchor, duplicate key)
   * surfaces verbatim and the section can explain itself.
   */
  getProjectMaxConcurrency: {
    channel: "project:getMaxConcurrency",
    ...request<[projectCwd: string], ProjectScalarResult>([str()]),
  },
  /**
   * Writes the project's `task.maxConcurrency` — one key, siblings untouched.
   * null deletes the project override so the value falls back to global.
   */
  setProjectMaxConcurrency: {
    channel: "project:setMaxConcurrency",
    ...request<[projectCwd: string, value: number | null], void>([str(), nullable(num())]),
  },
  /**
   * The project layer's `session.warnCost` and `session.maxCost` (issue
   * #952), each with its raw read so an `unsupported` shape surfaces verbatim.
   */
  getProjectSpendCaps: {
    channel: "project:getSpendCaps",
    ...request<[projectCwd: string], ProjectSpendCapsResult>([str()]),
  },
  /**
   * Writes one project spend cap — one key, siblings untouched. null deletes
   * the project value so the cap falls back to global.
   */
  setProjectSpendCap: {
    channel: "project:setSpendCap",
    ...request<[projectCwd: string, key: SpendCapKey, value: number | null], void>([
      str(),
      spendCapKeyCodec,
      nullable(num()),
    ]),
  },
  /**
   * The project layer's `tools.approvalMode` (issue #681): the value plus the
   * raw read, so an `unsupported` shape surfaces verbatim and the section can
   * explain itself.
   */
  getProjectApprovalMode: {
    channel: "project:getApprovalMode",
    ...request<[projectCwd: string], ProjectScalarResult>([str()]),
  },
  /**
   * Writes the project's `tools.approvalMode` — one key, siblings untouched.
   * null deletes the project override so the value falls back to global.
   */
  setProjectApprovalMode: {
    channel: "project:setApprovalMode",
    ...request<[projectCwd: string, value: ApprovalMode | null], void>([str(), nullable(approvalModeCodec)]),
  },
  setDefaultMode: {
    channel: "settings:setDefaultMode",
    ...request<[mode: SessionMode], void>([sessionModeCodec]),
  },
  setDefaultAgentMode: {
    channel: "settings:setDefaultAgentMode",
    ...request<[mode: AgentMode], void>([agentModeCodec]),
  },
  setWorkspacePolicy: {
    channel: "settings:setWorkspacePolicy",
    ...request<[policy: WorkspacePolicy], void>([workspacePolicyCodec]),
  },
  listCompactionMethods: {
    channel: "settings:listCompactionMethods",
    ...request<[], string[]>([]),
  },
  setDefaultCompactionMethod: {
    channel: "settings:setDefaultCompactionMethod",
    ...request<[method: string | null], void>([nullable(str())]),
  },
  setPlanFormat: {
    channel: "settings:setPlanFormat",
    ...request<[format: PlanFormat], void>([planFormatCodec]),
  },
  setHibernateIdleMinutes: {
    channel: "settings:setHibernateIdleMinutes",
    ...request<[minutes: number], void>([num()]),
  },
  setStreamStallAbortSeconds: {
    channel: "settings:setStreamStallAbortSeconds",
    ...request<[seconds: number], void>([num()]),
  },
  setAdvisorAutoReply: {
    channel: "settings:setAdvisorAutoReply",
    ...request<[on: boolean], void>([bool()]),
  },
  setStallAutoContinue: {
    channel: "settings:setStallAutoContinue",
    ...request<[on: boolean], void>([bool()]),
  },
  /** OS notifications for background-session attention states (issue #271); default on. */
  setDesktopNotifications: {
    channel: "settings:setDesktopNotifications",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Synthesized cue alongside each desktop notification; default on. */
  setDesktopNotificationSounds: {
    channel: "settings:setDesktopNotificationSounds",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Interactive HTML artifacts run their scripts (issue #994); default on. */
  setHtmlArtifactScripts: {
    channel: "settings:setHtmlArtifactScripts",
    ...request<[on: boolean], void>([bool()]),
  },
  setArtifactLibraryEnabled: {
    channel: "settings:setArtifactLibraryEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** The agent may drive the bound emulator through omp-ui_device (issue #1006); default off. */
  setDeviceAgentAccess: {
    channel: "settings:setDeviceAgentAccess",
    ...request<[on: boolean], void>([bool()]),
  },
  setTelemetryModelsEnabled: {
    channel: "settings:setTelemetryModelsEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  setTelemetryThemesEnabled: {
    channel: "settings:setTelemetryThemesEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  setDefaultAdvisor: {
    channel: "settings:setDefaultAdvisor",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Seeds omp's auto thinking selector for new sessions with no project memory (issue #743). */
  setDefaultAutoThinking: {
    channel: "settings:setDefaultAutoThinking",
    ...request<[on: boolean], void>([bool()]),
  },
  /** The app-level umbrella: subagents with no explicit choice run on the session's model (ADR-0031). */
  setSubagentModelInheritByDefault: {
    channel: "settings:setSubagentModelInheritByDefault",
    ...request<[on: boolean], void>([bool()]),
  },
  setSkipDeleteConfirmation: {
    channel: "settings:setSkipDeleteConfirmation",
    ...request<[skip: boolean], void>([bool()]),
  },
  /** Opt out of the confirmation before settling a session mid-turn (#1005); set from the dialog checkbox or Settings. */
  setSkipTerminateConfirmation: {
    channel: "settings:setSkipTerminateConfirmation",
    ...request<[skip: boolean], void>([bool()]),
  },
  /** Marks the first-run Getting started checklist dismissed. */
  setGettingStartedSeen: {
    channel: "settings:setGettingStartedSeen",
    ...request<[seen: boolean], void>([bool()]),
  },
  /** Global feature flag for the Experiments lab surfaces. */
  setExperimentsEnabled: {
    channel: "settings:setExperimentsEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Autoresearch RPC bridge gate, applied at spawn (#1052); default off. */
  setAutoresearchEnabled: {
    channel: "settings:setAutoresearchEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /**
   * Routines gate (ADR-0100); default off. Host-local: never proxied. Off parks
   * per-run timers and stops the clock without reaping live runs.
   */
  setRoutinesEnabled: {
    channel: "settings:setRoutinesEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Desktop-local opt-in. Never proxy or expose this setter on Lite's network interface. */
  setPersistentAgentsEnabled: {
    channel: "settings:setPersistentAgentsEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Experimental single-session native sharing gate; desktop-local only. */
  setNativeSharingEnabled: {
    channel: "settings:setNativeSharingEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Experimental /swarm orchestration gate (ADR-0103, #1492); default off. Host-local: never proxied. */
  setSwarmEnabled: {
    channel: "settings:setSwarmEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Global per-role default model selectors for /swarm (`coordinator`, `worker`, `verifier`). */
  setSwarmModels: {
    channel: "settings:setSwarmModels",
    ...request<[models: SwarmRoleModels], void>([swarmRoleModelsCodec]),
  },
  /** Global default spend cap for new `/swarm` runs (USD; null = uncapped). Host-local: never proxied. */
  setSwarmDefaultSpendCapUsd: {
    channel: "settings:setSwarmDefaultSpendCapUsd",
    ...request<[capUsd: number | null], void>([nullable(swarmDefaultSpendCapUsdCodec)]),
  },
  /** Experimental linked plan-to-build review loop mode (issue #1690); default "off". Host-local. */
  setPlanReviewLoopMode: {
    channel: "settings:setPlanReviewLoopMode",
    ...request<[mode: PlanReviewLoopMode], void>([planReviewLoopModeCodec]),
  },
  /** Maximum automated exchanges per linked plan-to-build review loop (1..20, default 5). Host-local. */
  setPlanReviewLoopMaxExchanges: {
    channel: "settings:setPlanReviewLoopMaxExchanges",
    ...request<[maxExchanges: number], void>([planReviewLoopMaxExchangesCodec]),
  },
  /** Host-wide default per-run spend caps for routines (USD; 0 = uncapped). */
  setRoutineSpendDefaults: {
    channel: "settings:setRoutineSpendDefaults",
    ...request<[defaults: RoutineSpendDefaultsInput], void>([routineSpendDefaultsCodec]),
  },
  /** Council subsystem gate (#1052); default on since graduation. */
  setCouncilEnabled: {
    channel: "settings:setCouncilEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Settle a worktree session once every linked pull request merges (issue #985); default on. */
  setAutoSettleMergedPullRequests: {
    channel: "settings:setAutoSettleMergedPullRequests",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Days to keep Settled owned sessions before automatic pruning (issue #1702); null = off. */
  setSettledRetentionDays: {
    channel: "settings:setSettledRetentionDays",
    ...request<[days: number | null], void>([nullable(settledRetentionDaysCodec)]),
  },
  /** One-time settled retention upgrade notice seen flag (issue #1702). */
  setSettledRetentionNoticeSeen: {
    channel: "settings:setSettledRetentionNoticeSeen",
    ...request<[seen: boolean], void>([bool()]),
  },
  /** Open in VS Code over Remote-SSH for remote projects and sessions (issue #995, ADR-0083); on by default (issue #1036). */
  setRemoteVsCodeEnabled: {
    channel: "settings:setRemoteVsCodeEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Shows or hides the microphone button in every composer (issue #647). */
  setVoiceInputEnabled: {
    channel: "settings:setVoiceInputEnabled",
    ...request<[on: boolean], void>([bool()]),
  },
  /** The app-wide dictation model: an omp STT selector, or null to auto-resolve. */
  setSttModel: {
    channel: "settings:setSttModel",
    ...request<[model: string | null], void>([nullable(str())]),
  },
  /** One role's audio device: a pactl card label, or null for the OS default (issue #857). */
  setAudioDevice: {
    channel: "audio:setDevice",
    ...request<[role: AudioDeviceRole, device: string | null], void>([
      oneOf("input", "output"),
      nullable(str()),
    ]),
  },
  setThemeId: { channel: "settings:setThemeId", ...request<[id: string], void>([str()]) },
  /** Fixed theme, or follow the OS scheme between the light and dark picks (issue #999). */
  setThemeMode: {
    channel: "settings:setThemeMode",
    ...request<[mode: ThemeMode], void>([oneOf("fixed", "system")]),
  },
  setLightThemeId: { channel: "settings:setLightThemeId", ...request<[id: string], void>([str()]) },
  setDarkThemeId: { channel: "settings:setDarkThemeId", ...request<[id: string], void>([str()]) },
  /**
   * Imports a VS Code colour theme (issue #999): the theme file first, then
   * any files its `include` chain names. The owning host maps and gates it
   * again; only a theme that passes the contrast gate is saved, replacing an
   * earlier import with the same id. A failure resolves, never rejects, so the
   * page can show which pairing failed.
   */
  importVsCodeTheme: {
    channel: "settings:importVsCodeTheme",
    ...request<[files: VsCodeThemeFileInput[]], VsCodeImportResult>([arrayOf(vsCodeThemeFileCodec)]),
  },
  /**
   * Builds, gates and stores one authored theme (issue #1168): from the seed
   * editor, a theme file, or a duplicate. A refusal resolves, never rejects,
   * so the page can show which pairing failed.
   */
  saveStoredTheme: {
    channel: "settings:saveStoredTheme",
    ...request<[draft: StoredThemeDraft], SaveStoredThemeResult>([storedThemeDraftCodec]),
  },
  /** Drops one stored theme; a pick that named it falls back to the default. */
  removeStoredTheme: { channel: "settings:removeStoredTheme", ...request<[id: string], void>([str()]) },
  /** A stored backdrop asset's bytes as base64 (issue #1168); null when the hash is unknown. */
  readThemeBackdrop: {
    channel: "settings:readThemeBackdrop",
    ...request<[assetHash: string], ThemeBackdropBytes | null>([backdropHashCodec]),
  },
  /** Adds a public GitHub theme repository (#1178); fetches nothing. A refusal resolves with its message. */
  addThemeRepository: {
    channel: "settings:addThemeRepository",
    ...request<[input: string], ThemeRepositoryAddResult>([themeRepositoryInputCodec]),
  },
  /** Drops one theme repository (#1178); themes installed from it stay. */
  removeThemeRepository: {
    channel: "settings:removeThemeRepository",
    ...request<[repository: string], void>([themeRepositoryInputCodec]),
  },
  /** Lists an added repository's themes at its HEAD commit (#1178); cached 5 minutes unless `refresh`. */
  browseThemeRepository: {
    channel: "settings:browseThemeRepository",
    ...request<[repository: string, refresh: boolean], ThemeRepositoryListingResult>([
      themeRepositoryInputCodec,
      bool(),
    ]),
  },
  /** Installs or updates one repository theme through the stored-theme gate (#1178). */
  installRepositoryTheme: {
    channel: "settings:installRepositoryTheme",
    ...request<[request: RepositoryThemeInstallRequest], SaveStoredThemeResult>([repositoryThemeInstallCodec]),
  },
  /** One uninstalled repository theme's backdrop for Preview (#1182): the install checks, nothing stored. */
  previewRepositoryThemeBackdrop: {
    channel: "settings:previewRepositoryThemeBackdrop",
    ...request<[request: RepositoryThemeInstallRequest], RepositoryThemeBackdropResult>([repositoryThemeInstallCodec]),
  },
  /** Lets one installed repository theme's scene animate (#1178). */
  setStoredThemeMotion: {
    channel: "settings:setStoredThemeMotion",
    ...request<[id: string, on: boolean], void>([str(), bool()]),
  },
  /** Lists or hides the official theme repository (#1209). */
  setOfficialThemes: { channel: "settings:setOfficialThemes", ...request<[on: boolean], void>([bool()]) },
  /** Lets a theme's scene animate (issue #1168). */
  setBackdropMotion: { channel: "settings:setBackdropMotion", ...request<[on: boolean], void>([bool()]) },
  /** Registers omp-ui_theme_save on sessions started or resumed afterwards (issue #1168). */
  setThemeAgentAccess: { channel: "settings:setThemeAgentAccess", ...request<[on: boolean], void>([bool()]) },
  /** Registers omp-ui_issue_draft / omp-ui_issue_file on sessions started or resumed afterwards (ADR-0095). */
  setIssueAgentAccess: { channel: "settings:setIssueAgentAccess", ...request<[on: boolean], void>([bool()]) },
  /** Registers omp-ui_secret_exec / omp-ui_secret_http on interactive native sessions started or resumed afterwards (ADR-0105). */
  setSecretAgentAccess: { channel: "settings:setSecretAgentAccess", ...request<[on: boolean], void>([bool()]) },
  /** Desktop-local opt-in for opening outside-project files read-only in the Editor pane (#1693). */
  setEditorAllowOutsideProject: {
    channel: "settings:setEditorAllowOutsideProject",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Sets whether an MCP server is globally enabled or disabled (issue #1567). */
  setGlobalMcpServerEnabled: {
    channel: "settings:setGlobalMcpServerEnabled",
    ...request<[name: string, enabled: boolean], void>([str(), bool()]),
  },
  setFontFamilyId: { channel: "settings:setFontFamilyId", ...request<[id: string], void>([str()]) },
  setTranscriptWidth: {
    channel: "settings:setTranscriptWidth",
    ...request<[width: TranscriptWidth], void>([transcriptWidthCodec]),
  },
  setTranscriptStyle: {
    channel: "settings:setTranscriptStyle",
    ...request<[style: TranscriptStyle], void>([transcriptStyleCodec]),
  },
  setGlassChrome: {
    channel: "settings:setGlassChrome",
    ...request<[level: GlassChrome], void>([glassChromeCodec]),
  },
  /**
   * Replaces the rebound app shortcuts (issue #998) with one whole map. The
   * host refuses unknown actions, invalid or reserved chords, and any chord
   * two actions would share, so a stored map never conflicts.
   */
  setKeybindings: {
    channel: "settings:setKeybindings",
    ...request<[overrides: KeybindingOverrides], void>([keybindingOverridesCodec]),
  },
  setAppUpdateCheckOnLaunch: {
    channel: "settings:setAppUpdateCheckOnLaunch",
    ...request<[on: boolean], void>([bool()]),
  },
  setAppUpdateTrain: {
    channel: "settings:setAppUpdateTrain",
    ...request<[train: UpdateTrain], void>([updateTrainCodec]),
  },
  setOmpUpdateCheckOnLaunch: {
    channel: "settings:setOmpUpdateCheckOnLaunch",
    ...request<[on: boolean], void>([bool()]),
  },
  setOmpAutoUpgrade: {
    channel: "settings:setOmpAutoUpgrade",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Whose voice vault note bodies take (#793); default "user". */
  setVaultNoteVoice: {
    channel: "settings:setVaultNoteVoice",
    ...request<[voice: VaultNoteVoice], void>([vaultNoteVoiceCodec]),
  },
  /** One fleet member's placement preference (issue #899); "normal" clears the key. */
  setFleetPlacement: {
    channel: "settings:setFleetPlacement",
    ...request<[machineKey: string, pref: PlacementPreference], void>([machineKeyCodec, placementPreferenceCodec]),
  },
  /** Registers omp-ui_render_ui and proactive OpenUI guidance on later spawns (issue #1740). */
  setRenderUiAgentAccess: {
    channel: "settings:setRenderUiAgentAccess",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Registers omp-ui_render_html on later spawns (issue #1740). */
  setRenderHtmlAgentAccess: {
    channel: "settings:setRenderHtmlAgentAccess",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Registers omp-ui_session_* host tools on later spawns (issue #1740). */
  setSessionToolsAgentAccess: {
    channel: "settings:setSessionToolsAgentAccess",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Registers omp-ui_project_list and omp-ui_project_add on later spawns (issue #1740). */
  setProjectToolsAgentAccess: {
    channel: "settings:setProjectToolsAgentAccess",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Registers the remote fleet host management tools on later spawns (#1629). */
  setFleetAgentHostTools: {
    channel: "settings:setFleetAgentHostTools",
    ...request<[on: boolean], void>([bool()]),
  },
  /** The absolute roots fleet clone/register may touch (issue #901), whole-list set. */
  setFleetProjectRoots: {
    channel: "settings:setFleetProjectRoots",
    ...request<[roots: string[]], void>([arrayOf(str())]),
  },
  /** User/admin capability tags advertised in this machine's fleet host report, whole-list set. */
  setFleetMachineTags: {
    channel: "settings:setFleetMachineTags",
    ...request<[tags: string[]], void>([arrayOf(str())]),
  },
  /** Clears the remembered omp-ui update dismissal so the offer can return. */
  clearDismissedAppUpdate: {
    channel: "settings:clearDismissedAppUpdate",
    ...request<[], void>([]),
  },
  /** Clears the remembered omp update dismissal so the offer can return. */
  clearDismissedOmpUpdate: {
    channel: "settings:clearDismissedOmpUpdate",
    ...request<[], void>([]),
  },
  /** Knowledge vault page: Obsidian's vault list, CLI flag, URI handler, and per-row status (#764). */
  detectVaults: {
    channel: "vault:detect",
    ...request<[], VaultDetection>([]),
  },
  /** Validates the root (U1) and appends a registry row keyed by the folder basename. */
  addVault: {
    channel: "vault:add",
    ...request<[absPath: string], void>([str()]),
  },
  /** Adds rows from Obsidian's own vault list, read fresh; unknown, refused, unreachable and duplicate ids are skipped. */
  importVaults: {
    channel: "vault:import",
    ...request<[obsidianIds: string[]], { added: string[]; skipped: string[] }>([arrayOf(str())]),
  },
  removeVault: {
    channel: "vault:remove",
    ...request<[name: string], void>([str()]),
  },
  setDefaultWriteVault: {
    channel: "vault:setDefault",
    ...request<[name: string], void>([str()]),
  },
  setVaultHomeFolder: {
    channel: "vault:setHomeFolder",
    ...request<[name: string, homeFolder: string], void>([str(), str()]),
  },
  setVaultWritesOutsideHome: {
    channel: "vault:setWritesOutsideHome",
    ...request<[name: string, on: boolean], void>([str(), bool()]),
  },
  /** Main builds the obsidian:// URI from the registry row; nothing in the URI comes from the caller but the name and a vault-relative path. */
  openVault: {
    channel: "vault:open",
    ...request<[name: string, file: string | null], void>([str(), nullable(str())]),
  },
  /** Registry names only, in registry order: the Knowledge tab's list for a joined instance (#759). */
  vaultNames: {
    channel: "vault:names",
    ...request<[], string[]>([]),
  },
  /** Repaints the native title-bar overlay to match the active theme. */
  setWindowChrome: {
    channel: "window:setChrome",
    ...request<[background: string, symbol: string], void>([str(), str()]),
  },
  /**
   * omp's own settings for the allowlist, with the layer each value comes from.
   * `projectCwd` selects the project layer to account for; pass null to read
   * the global layer alone.
   */
  readOmpSettings: {
    channel: "omp-settings:read",
    ...request<[projectCwd: string | null], OmpSettingsSnapshot>([nullable(str())]),
  },
  /**
   * Writes one omp setting to the GLOBAL layer via `omp config set`. `value`
   * is serialized per its schema type. Rejects with omp's own stderr message.
   */
  writeOmpSetting: {
    channel: "omp-settings:write",
    ...request<[key: string, value: OmpSettingValue], void>([str(), ompSettingValueCodec]),
  },
  /**
   * Removes one omp setting from the GLOBAL layer via `omp config reset`
   * (issue #952: the Spend caps section's clear). Rejects with omp's stderr.
   */
  resetOmpSetting: {
    channel: "omp-settings:reset",
    ...request<[key: string], void>([str()]),
  },
  /**
   * omp's own readiness answer for its eval tool's Python kernel (issue #671).
   * Probes the LOCAL install; deliberately not added to REMOTE_PROXY_CHANNELS —
   * the Getting started checklist is about this machine. The renderer client
   * (preload and web transports) derives this method automatically.
   */
  checkPython: { channel: "python:check", ...request<[], PythonCheckSnapshot>([]) },
  /**
   * The installed omp's own web-search provider ids, discovered by probing its `omp search`
   * flag validation. Never a curated omp-ui list (ADR-0027). Never rejects for an
   * undiscoverable list — `discovered` and `error` say so.
   */
  readWebSearchProviders: {
    channel: "web-search-providers:read",
    ...request<[], WebSearchProviderSnapshot>([]),
  },
  /**
   * The installed omp's STT catalog (`omp models --kind stt --json`), each row
   * marked callable per the credentials this app holds. Never a curated omp-ui
   * list (ADR-0027 lineage). Never rejects for a failed probe — `discovered`
   * and `error` say so (issue #647).
   */
  readSttModels: {
    channel: "stt:readModels",
    ...request<[], SttModelSnapshot>([]),
  },
  /**
   * The machine's audio devices, enumerated from pactl (issue #857). Never
   * rejects — `supported` and `error` say when pactl is absent or the
   * platform is unsupported.
   */
  readAudioDevices: {
    channel: "audio:readDevices",
    ...request<[], AudioDevicesSnapshot>([]),
  },
  /**
   * The installed omp's judge-kind model catalog (`omp models --kind judge
   * --json`) for the judge role row (issue #669). Never a curated omp-ui list
   * (ADR-0027 lineage); never rejects for a failed probe — `discovered` and
   * `error` say so.
   */
  readJudgeModels: {
    channel: "judge:readModels",
    ...request<[], JudgeModelSnapshot>([]),
  },
  /**
   * The installed omp's tts-kind model catalog (`omp models --kind tts
   * --json`) for the speech role row (issue #1816). Never a curated omp-ui
   * list (ADR-0027 lineage); never rejects for a failed probe — `discovered`
   * and `error` say so.
   */
  readTtsModels: {
    channel: "tts:readModels",
    ...request<[], TtsModelSnapshot>([]),
  },
  /**
   * The owning instance's chat-model catalog (`omp models --kind chat
   * --json`), probed by its own omp binary for the resume-recovery picker
   * (issue #774). Tab-routed: a remote session's catalog is the one the
   * owning host sees. Never rejects — `discovered` and `error` say so (the
   * readJudgeModels contract).
   */
  readModelCatalog: {
    channel: "session:modelCatalog",
    ...request<[tabId: string], ModelCatalogSnapshot>([str()]),
  },
  /**
   * The installed omp's chat-kind model catalog (`omp models --kind chat
   * --json`) for the model-role browse picker (issue #797). Unrouted, unlike
   * readModelCatalog: the omp settings page can be open with no live session,
   * so there is no tab to ride — whichever host answers probes its own
   * binary. Never a curated omp-ui list (ADR-0027 lineage); never rejects —
   * `discovered` and `error` say so (the readJudgeModels contract).
   */
  readChatModels: {
    channel: "models:readChat",
    ...request<[], ModelCatalogSnapshot>([]),
  },
  /** Read exact per-model `compat.supportsObfuscationOptOut` override (#2006). */
  readModelCompat: {
    channel: "models:readCompat",
    ...request<[provider: string, id: string], ModelCompatState>([str(), str()]),
  },
  /** Write or clear exact per-model `compat.supportsObfuscationOptOut` override (#2006). */
  writeModelCompat: {
    channel: "models:writeCompat",
    ...request<
      [provider: string, id: string, value: boolean | null, revision: string],
      ModelCompatState
    >([str(), str(), nullable(bool()), str()]),
  },
  /**
   * One dictation round trip: a 16 kHz mono PCM16 WAV (bare base64) posted to
   * the selected model's provider from the main process, using the credential
   * the app already resolved. The renderer never sees a key (issue #647).
   */
  transcribeAudio: {
    channel: "stt:transcribe",
    ...request<[req: SttTranscribeRequest], SttTranscribeResult>([sttTranscribeRequestCodec]),
  },
  /**
   * The recordings stored under the session's lineage dir (#809), newest
   * first. Disk enumeration is the truth source — a session that is not
   * being viewed lists the same entries. Empty, never an error, when no
   * `live-audio/` dir exists yet.
   */
  listLiveAudio: {
    channel: "liveAudio:list",
    ...request<[tabId: string], LiveAudioEntry[]>([str()]),
  },
  /**
   * One recording's bytes by voice recording reference
   * (`v1/<sessionId>/<connectionId>/<role>/<turn>`). Confined to the
   * session's lineage dir; never throws at this boundary — `unavailable`
   * (no file answers, malformed ref, escape, over-cap) and `incomplete`
   * (only a `.partial` sibling exists) are honest states, not failures
   * (ADR-0049).
   */
  readLiveAudio: {
    channel: "liveAudio:read",
    ...request<[tabId: string, ref: string], LiveAudioLoad>([str(), str()]),
  },
  /**
   * Persist one final spoken turn (#817). The renderer dispatches it the
   * moment a final `live_transcript` frame lands, keyed by the connectionId
   * it minted at `live_connect` — the same identity #809's refs use. Appended
   * to `<lineageDir>/live-transcript/<connectionId>.jsonl`; an invalid
   * connection id or over-cap text is dropped, never written.
   */
  liveTranscriptAppend: {
    channel: "liveTranscript:append",
    ...request<[tabId: string, connectionId: string, entry: LiveHistoryTurn], void>([
      str(),
      str(),
      liveHistoryTurnCodec,
    ]),
  },
  /**
   * The session's persisted spoken turns (#817), oldest connection first —
   * disk enumeration, so a session that is not being viewed reads the same
   * history. Malformed lines are skipped; an unknown tab or a session with
   * no `live-transcript/` dir answers [], never an error.
   */
  liveTranscriptRead: {
    channel: "liveTranscript:read",
    ...request<[tabId: string], LiveHistoryEntry[]>([str()]),
  },
  /**
   * Provider credentials omp-ui supplies to every omp it launches, with the
   * source of each. `projectCwd` scopes the report-only `.env` scan; pass null
   * to skip it. Never returns key material — only masked tails.
   */
  readProviderKeys: {
    channel: "provider-keys:read",
    ...request<[projectCwd: string | null], ProviderKeysSnapshot>([nullable(str())]),
  },
  /**
   * Stores one provider credential, encrypted by the OS credential store, and
   * applies it so the next session sees it. Rejects when the variable is not a
   * known provider variable, the value is not a single non-empty line, or the
   * platform offers no credential store.
   */
  setProviderKey: {
    channel: "provider-keys:set",
    ...request<[projectCwd: string | null, envName: string, value: string], ProviderKeysSnapshot>([
      nullable(str()),
      str(),
      str(),
    ]),
  },
  /** Forgets a stored credential; inherited or login-shell values take over again. */
  clearProviderKey: {
    channel: "provider-keys:clear",
    ...request<[projectCwd: string | null, envName: string], ProviderKeysSnapshot>([
      nullable(str()),
      str(),
    ]),
  },
  /**
   * Subscription (OAuth) sign-in rows, re-read from omp's own auth store with
   * `get_login_providers` + `get_logout_accounts` over one bare rpc child
   * (never a CLI). Carries stored credentials, never a token.
   */
  readProviderOAuth: {
    channel: "provider-oauth:read",
    ...request<[], ProviderOAuthStatus[]>([]),
  },
  /** The one app-wide sign-in flow's current phase; boot seed for late-joining clients. */
  getProviderOAuthState: {
    channel: "provider-oauth:getState",
    ...request<[], ProviderOAuthState>([]),
  },
  /** Starts the flow in a bare session-less rpc child; rejects when one is already running. */
  startProviderOAuth: {
    channel: "provider-oauth:start",
    ...request<[id: string], void>([str()]),
  },
  /** Answers omp's pasted-redirect-URL prompt. */
  submitProviderOAuthInput: {
    channel: "provider-oauth:input",
    ...request<[value: string], void>([str()]),
  },
  /** Aborts an active flow, or dismisses a terminal done/error state. */
  cancelProviderOAuth: {
    channel: "provider-oauth:cancel",
    ...request<[], void>([]),
  },
  /** Removes one stored credential via omp's rpc `logout`; resolves with refreshed rows + remaining auth. */
  signOutProviderOAuth: {
    channel: "provider-oauth:signOut",
    ...request<[id: string, credentialId: number], ProviderSignOutResult>([str(), num()]),
  },
  spawnSession: {
    channel: "session:spawn",
    ...request<[req: SpawnRequest], SpawnAnswer>([spawnRequestCodec]),
  },
  /**
   * Stops the validated planning source after a fresh or worktree implementation
   * session accepts the plan seed (issue #840), regardless of live work or idle
   * settings. Reaps only the captured process through the existing bounded
   * SIGTERM→SIGKILL window. Returns true for a stopped/already-dormant source,
   * false for a survived reap or a replacement process; never reaps a successor.
   */
  hibernatePlanSource: {
    channel: "session:hibernatePlanSource",
    ...request<[sourceTabId: string, implementationTabId: string], boolean>([str(), str()]),
  },
  /**
   * Settles a session: the sidebar/HUD/palette Settle action (issue #980) and
   * the merged finish of a worktree thread (issue #924). Reaps the captured
   * process through the existing bounded SIGTERM→SIGKILL window, regardless
   * of live work or the idle-hibernation setting. rpc-ui entries hibernate
   * (suppressExit + session:hibernated, resume restores them); PTY entries
   * take the terminate-style reap (ordinary exit event, row follows the
   * existing exited-to-dormant path). A successful settle also clears the
   * record's snooze. Returns true for a stopped or already-dormant session,
   * false for a survived reap or a replacement process; never reaps a
   * successor.
   */
  settleSession: {
    channel: "session:settle",
    ...request<[tabId: string], boolean>([str()]),
  },
  /**
   * Clears the settled stamp on a dormant session without spawning a process
   * (issue #1137): used by Settle Undo when the settled session had no running
   * process (`wasLive === false`).
   */
  unsettleSession: {
    channel: "session:unsettle",
    ...request<[tabId: string], void>([str()]),
  },
  switchMode: {
    channel: "session:switchMode",
    ...request<[tabId: string, mode: SessionMode], void>([str(), sessionModeCodec]),
  },
  /**
   * Delete preview (issue #309): every owned session descended from
   * `tabId` through `planImplementationSource`, with its cached title and
   * whether its omp process is running. Read-only; an unknown `tabId`
   * resolves to no descendants, mirroring `session:delete`'s leniency.
   */
  deleteSessionPreview: {
    channel: "session:deletePreview",
    ...request<[tabId: string], DeleteSessionPreview>([str()]),
  },
  /**
   * Deletes a session: the registry record plus its lineage files in the
   * active and archive roots (transcript + artifacts). Irreversible. With
   * `cascade`, also deletes every plan-handoff descendant of the session,
   * each through the same per-session path (issue #309).
   */
  deleteSession: {
    channel: "session:delete",
    ...request<[tabId: string, cascade: boolean], DeleteSessionResult>([str(), bool()]),
  },
  /**
   * Full-fidelity branch (issue #83): copies the session's transcript into a
   * new lineage dir under a fresh session id and registers it, ready to open
   * in a new tab. The source session — file, record, live process — is left
   * untouched. Rejects when the source is archived or has no transcript yet.
   */
  forkSession: {
    channel: "session:fork",
    ...request<[tabId: string], { tabId: string }>([str()]),
  },
  /**
   * The facts a session reference names (issue #984): session id, title, the
   * owning host's name, and the absolute path of the transcript on that host.
   * The path is resolved on every call: omp gc relocates and gzips cold
   * sessions (ADR-0003), so cached paths dangle. An archived transcript keeps
   * its `.jsonl.gz` path. Returns null when the session has no saved transcript.
   * Tab-routed so the owning host answers.
   */
  sessionReference: {
    channel: "session:reference",
    ...request<[tabId: string], SessionReference | null>([str()]),
  },
  /**
   * Re-pins a session's advisor state. omp binds both the enable flag and the
   * `advisor` role at process start, so a live session is respawned with
   * `--resume`; a dormant one just records the choice for its next launch.
   */
  setSessionAdvisor: {
    channel: "session:setAdvisor",
    ...request<[tabId: string, advisor: boolean, advisorModel: string | null], void>([str(), bool(), nullable(str())]),
  },
  /**
   * Re-pins a session's approval mode (issue #681, ADR-0038). omp binds
   * `tools.approvalMode` at process start, so a live session is respawned
   * with `--resume`; a dormant one just records the choice for its next
   * launch. null = inherit omp's own config (the overlay artifact is removed).
   */
  setSessionApprovalMode: {
    channel: "session:setApprovalMode",
    ...request<[tabId: string, mode: ApprovalMode | null], void>([str(), nullable(approvalModeCodec)]),
  },
  /**
   * Pins the tier this session's fast selection names (issue #719). No
   * respawn: an off→tier selection rides the next spawn's initialCommands
   * replay; tier→off disables live through set_fast_mode in the renderer.
   * null = no omp-ui-side selection (omp's config / CLI /fast decides).
   */
  setSessionServiceTier: {
    channel: "session:setServiceTier",
    ...request<[tabId: string, tier: ServiceTier | null], void>([str(), nullable(serviceTierCodec)]),
  },
  /** omp's advisor defaults for a project (global config plus project overlay). */
  getAdvisorDefaults: {
    channel: "advisor:defaults",
    ...request<[projectCwd: string], AdvisorDefaults>([str()]),
  },
  /**
   * Records the main model and thinking level for both this session and the
   * next session in its project, and rewrites the session's default-model
   * overlay so inheriting subagents follow it (#881). Null values defer to
   * omp's config.
   */
  setSessionModel: {
    channel: "session:setModel",
    ...request<
      [tabId: string, model: string | null, thinkingLevel: string | null],
      void
    >([str(), nullable(str()), nullable(str())]),
  },

  /**
   * Records that the session's current title is omp-ui-generated (issue #804).
   * Registry write plus broadcast: replans land after reloads and in second
   * clients, and a rename from any client must clear the marker for all of
   * them.
   */
  setSessionAutoTitled: {
    channel: "session:setAutoTitled",
    ...request<[tabId: string, autoTitled: boolean], void>([str(), bool()]),
  },
  /**
   * Atomic first-title ownership for one tab (issue #1090). Every renderer's
   * first-title dispatch route — the substantive early arm, the live-voice
   * delegation, the assistant-context deferral, the turn-end safety net —
   * claims this slot in the owning instance's main process immediately before
   * spending `/rename`, and only the winner dispatches. Renderers reduce the
   * same frames independently and each latches only its own copy, so local
   * state cannot decide who owns the shot; the grant is first-come-first-served
   * at the arbiter. Granted only while no renderer's first shot owns the tab
   * and the registry still records the session as untitled — a typed name
   * from any window retires the race at the arbiter. The winner's renderer
   * alone carries the bounded retry ladder. The slot releases when the tab's
   * process exits or the tab is deleted, so a successor gets its own chance;
   * main holds it in memory only — losing it (main restart) costs at most one
   * idempotent duplicate dispatch, never a title.
   */
  claimFirstTitle: {
    channel: "session:claimFirstTitle",
    ...request<[tabId: string], boolean>([str()]),
  },
  /** Parks a session in the sidebar's Snoozed section, or returns it (issue #935).
   *  `untilMs` (issue #979) is the epoch-ms deadline at which the owning host's
   *  main process unsnoozes it; absent or null snoozes indefinitely. Ignored
   *  when `snoozed` is false. */
  setSessionSnoozed: {
    channel: "session:setSnoozed",
    ...request<[tabId: string, snoozed: boolean, untilMs?: number | null], void>([
      str(),
      bool(),
      trailingOptional(nullable(num())),
    ]),
  },
  /** Pins a session to the sidebar's Pinned group, or unpins it (issue #981).
   *  The owning host stamps `pinnedAtMs` on pin; re-pinning a pinned session
   *  keeps its original stamp. */
  setSessionPinned: {
    channel: "session:setPinned",
    ...request<[tabId: string, pinned: boolean], void>([str(), bool()]),
  },
  /** Per-session override for settling once every linked pull request is
   *  merged (issue #985); null follows the app setting. */
  setSessionAutoSettleOnMerge: {
    channel: "session:setAutoSettleOnMerge",
    ...request<[tabId: string, on: boolean | null], void>([str(), nullable(bool())]),
  },
  /** Re-reads every worktree session's pull requests from the forge now
   *  (issue #985); resolves after the owning host's poll finishes. */
  refreshPullRequests: {
    channel: "session:refreshPullRequests",
    ...request<[tabId: string], void>([str()]),
  },
  /** Holds a native session's prompt until its provider's usage window
   *  resets (issue #986). The owning host keeps it on the record and sends it
   *  at `resetAtMs` plus a margin; replaces any prompt already held. */
  holdPrompt: {
    channel: "session:holdPrompt",
    ...request<[tabId: string, req: HeldPromptRequest], void>([str(), heldPromptRequestCodec]),
  },
  /** Drops the held prompt and returns its text and images for the draft;
   *  null when nothing was held (issue #986). */
  cancelHeldPrompt: {
    channel: "session:cancelHeldPrompt",
    ...request<[tabId: string], HeldPromptPayload | null>([str()]),
  },
  /** Sends the held prompt now, resuming a hibernated session first (issue #986). */
  sendHeldPromptNow: {
    channel: "session:sendHeldPromptNow",
    ...request<[tabId: string], void>([str()]),
  },
  /** Attaches a scheduled prompt to a native session, replacing any schedule
   *  it had (issue #987). The owning host keeps it on the record and fires it. */
  setScheduledPrompt: {
    channel: "session:setScheduledPrompt",
    ...request<[tabId: string, req: ScheduledPromptRequest], void>([str(), scheduledPromptRequestCodec]),
  },
  /** Removes the session's scheduled prompt (issue #987). */
  clearScheduledPrompt: {
    channel: "session:clearScheduledPrompt",
    ...request<[tabId: string], void>([str()]),
  },
  /** Fires the scheduled prompt now, resuming the session first; a recurring
   *  schedule keeps its next run (issue #987). */
  runScheduledPromptNow: {
    channel: "session:runScheduledPromptNow",
    ...request<[tabId: string], void>([str()]),
  },

  /**
   * Session-scope subagent model choices (ADR-0031). Registry write, then the
   * session's overlay is rewritten IN PLACE — omp re-reads the `--config`
   * layer before every subagent spawn, so the change lands at the next spawn
   * with no respawn. No project last-used side effect: subagent choices are
   * not "last used" memory. null clears the session's own choices.
   */
  setSessionSubagentModels: {
    channel: "session:setSubagentModels",
    ...request<[tabId: string, map: SubagentModelMap | null], void>([str(), nullable(subagentModelMapCodec)]),
  },
  /**
   * Re-enumerates the agent roster (ADR-0031): `omp agents unpack` into a
   * throwaway dir plus the user and project agent dirs, persisted to the
   * registry. On demand, never at spawn.
   */
  refreshAgentRoster: {
    channel: "agents:refreshRoster",
    ...request<[], string[]>([]),
  },
  /**
   * Suggests a git branch name for a plan with omp's own small model (the
   * `tiny`/`commit`/`smol` role chain, same as titling). Resolves to null on
   * every failure path — the caller pre-fills its derived name.
   */
  suggestBranchName: {
    channel: "branch:nameSuggest",
    ...request<[projectCwd: string, planContext: string], string | null>([str(), str()]),
  },
  /**
   * Reads a plan artifact for the review pane, by absolute path. Confined to
   * the session's lineage dir by the implementation; null when the file is
   * absent or out of bounds.
   */
  readPlanFile: {
    channel: "plan:read",
    ...request<[tabId: string, absPath: string], string | null>([str(), str()]),
  },
  /** Deletes one side question's history files; false when none was found. */
  deleteSideQuestion: {
    channel: "side-question:delete",
    ...request<[tabId: string, topicId: string], boolean>([str(), str()]),
  },
  /**
   * The acknowledged answer for a plan-review gate (issue #312 follow-up).
   * Only this request may settle a tracked HTML gate: main verifies the live
   * session, the gate identity, and — for `execute` — that the artifact still
   * hashes to the preflight `sourceHash` before answering the agent's blocked
   * select. Two clients can therefore never both execute, and a changed file
   * cannot start an implementation. `sourceHash` is null for markdown gates,
   * which keep their un-gated semantics. `refine` and `dismiss` need the gate
   * identity but no artifact hash — nobody implements those plans.
   */
  answerPlanReview: {
    channel: "plan:answer",
    ...request<
      [tabId: string, frameId: string, verdict: PlanReviewVerdict, sourceHash: string | null],
      PlanAnswerResult
    >([str(), str(), oneOf(PLAN_EXECUTE, PLAN_EXECUTE_LINKED, PLAN_REFINE, PLAN_DISMISS), nullable(str())]),
  },
  /**
   * The user's answer to a project request card (#1228, ADR-0099). Main is
   * the only answerer of the held host call: the renderer sends a decision,
   * never a result. A stale or duplicate answer reports "no longer pending".
   * `parent` is the clone destination folder the user picked, or null for
   * the proposed default; a register ignores it.
   */
  answerProjectRequest: {
    channel: "project-request:answer",
    ...request<
      [tabId: string, promptId: string, decision: "allow" | "deny", parent: string | null],
      { ok: true } | { ok: false; reason: string }
    >([str(), str(), oneOf("allow", "deny"), nullable(str())]),
  },
  /**
   * Answers a first-entry session secret card on the owning desktop app (ADR-0105).
   * Desktop-owner-local ONLY: excluded from TAB_ROUTED_REQUESTS and refused by
   * remote-access handlers so plaintext secrets never cross a remote transport.
   */
  answerSecretRequestNew: {
    channel: "secret-request:answer-new",
    ...request<
      [tabId: string, promptId: string, secret: string, keep: boolean],
      { ok: true } | { ok: false; reason: string }
    >([str(), str(), str(), bool()]),
  },
  /**
   * Answers an open session-secret card without sending secret bytes (ADR-0105):
   * denies any open card, or 1-click allows an already-held secret.
   */
  answerSecretRequestHeld: {
    channel: "secret-request:answer-held",
    ...request<
      [tabId: string, promptId: string, decision: "allow" | "deny"],
      { ok: true } | { ok: false; reason: string }
    >([str(), str(), oneOf("allow", "deny")]),
  },
  /** Revokes and zeroes one held session secret by name for `tabId` (ADR-0105). */
  revokeSessionSecret: {
    channel: "secret:revoke",
    ...request<[tabId: string, name: string], { ok: boolean }>([str(), str()]),
  },
  /** Revokes and zeroes every held session secret for `tabId` (ADR-0105). */
  revokeAllSessionSecrets: {
    channel: "secret:revoke-all",
    ...request<[tabId: string], { revoked: number }>([str()]),
  },
  /**
   * Stops tracking an interrupted plan (ADR-0033). A no-op for a plan whose
   * review gate is live (it must be answered) or that is not pending.
   */
  dismissProposedPlan: {
    channel: "plan:dismiss",
    ...request<[tabId: string, planFilePath: string], void>([str(), str()]),
  },
  /**
   * Opens an absolute path with the system default handler (a browser for the
   * exported transcript HTML). Rejects when the handler reports a failure.
   */
  openPath: { channel: "file:open", ...request<[absPath: string], void>([str()]) },
  /** Reveals an absolute path in the platform file manager. */
  showPathInFolder: {
    channel: "file:showInFolder",
    ...request<[absPath: string], void>([str()]),
  },
  /**
   * Working-tree changes on the active branch of a project's git repo: tracked
   * changes vs HEAD plus new untracked files. Null fields when the project is
   * not inside a git repository.
   */
  getBranchDiff: {
    channel: "branch:diff",
    ...request<[projectCwd: string, base?: string | null], BranchDiff>([str(), trailingOptional(nullable(str()))]),
  },
  /** Line totals of the same comparison, and how many paths are uncommitted. */
  getBranchDiffStat: {
    channel: "branch:diffStat",
    ...request<[projectCwd: string, base?: string | null], BranchDiffStat>([str(), trailingOptional(nullable(str()))]),
  },
  /**
   * Bounded 1-based inclusive line slice of a text file inside a registered
   * project or worktree checkout, used to expand unmodified diff context gaps.
   */
  getBranchFileLines: {
    channel: "branch:fileLines",
    ...request<[projectCwd: string, filePath: string, startLine: number, endLine: number], BranchFileLines | null>([
      str(),
      str(),
      num(),
      num(),
    ]),
  },
  /**
   * Local branches of a project's git repo, default branch first. Null fields
   * when the project is not inside a git repository.
   */
  listBranches: {
    channel: "branch:list",
    ...request<[projectCwd: string, opts?: BranchListOptions], BranchList>([str(), trailingOptional(branchListOptionsCodec)]),
  },
  /**
   * Switches the project's repo to `name` (`checkout -b` when opts.create).
   * Rejects with git's stderr when git refuses — the branch menu shows that
   * message verbatim.
   */
  checkoutBranch: {
    channel: "branch:checkout",
    ...request<
      [projectCwd: string, name: string, opts?: { create?: boolean }],
      void
    >([str(), str(), trailingOptional(checkoutOptionsCodec)]),
  },
  /** Pulls the checked-out branch from its configured upstream. */
  pullBranch: {
    channel: "branch:pull",
    ...request<[projectCwd: string], void>([str()]),
  },
  /**
   * Pushes `branch` to its upstream, or publishes it to `remote` — or to the
   * repo's default remote when none is given. Resolves a structured
   * PushResult; never rejects on git state (issue #414). No force flag: a
   * `rejected` result means pull first.
   */
  pushBranch: {
    channel: "branch:push",
    ...request<[projectCwd: string, branch: string, remote?: string | null], PushResult>([
      str(),
      str(),
      trailingOptional(nullable(str())),
    ]),
  },
  /** The host's new-PR URL for base...head, or null when the remote is unparseable. */
  pullRequestUrl: {
    channel: "branch:prUrl",
    ...request<[projectCwd: string, base: string, head: string], string | null>([
      str(),
      str(),
      str(),
    ]),
  },
  /**
   * Default merge destination resolved from a recorded base (issue #385):
   * the finish dialog's initial suggestion. A non-repo resolves to
   * destination null, reason "no-repo" — never throws.
   */
  resolveMergeDestination: {
    channel: "branch:mergeDestination",
    ...request<[projectCwd: string, base: string | null], MergeDestination>([
      str(),
      nullable(str()),
    ]),
  },
  /**
   * Merge-back feasibility for one CHOSEN destination (issues #272, #385):
   * where it is checked out, divergence both ways, the worktree's dirtiness
   * (#388), and the merge-tree conflict preview (#387).
   */
  getMergeBackStatus: {
    channel: "branch:mergeStatus",
    ...request<
      [projectCwd: string, branch: string, destination: string, worktreePath: string | null],
      MergeBackStatus
    >([str(), str(), str(), nullable(str())]),
  },
  /** Merges the worktree branch into the chosen destination — in the project checkout when it holds it, else in a scratch worktree (issues #272, #385). */
  mergeWorktreeBranch: {
    channel: "branch:mergeBack",
    ...request<[projectCwd: string, branch: string, destination: string], MergeBackResult>([str(), str(), str()]),
  },
  /**
   * Creates a local branch at a start point without checking it out (issue
   * #385: the finish dialog's "new branch…" destination). Rejects with git's
   * stderr when the name exists or is invalid.
   */
  createBranch: {
    channel: "branch:create",
    ...request<[projectCwd: string, name: string, startPoint: string], void>([str(), str(), str()]),
  },
  /**
   * Resolved mnemopi memory overview for a project; never rejects — failures
   * land in `.error` (issue #206).
   */
  memoryOverview: {
    channel: "memory:overview",
    ...request<[projectCwd: string], MemoryOverview>([str()]),
  },
  /**
   * Experiments for a project: its checkout plus every owned worktree
   * session's checkout, read from omp's autoresearch DBs (ADR-0030). Never
   * rejects — a per-checkout failure lands in that checkout's `result.error`.
   */
  autoresearchOverview: {
    channel: "autoresearch:overview",
    ...request<[projectCwd: string], ProjectExperiments>([str()]),
  },
  /**
   * One experiment's record and runs; `tabId` names the owned worktree
   * session whose checkout's DB holds it, null = the project checkout's DB.
   */
  autoresearchExperiment: {
    channel: "autoresearch:experiment",
    ...request<[projectCwd: string, tabId: string | null, experimentId: number], ExperimentDetail>([
      str(),
      nullable(str()),
      num(),
    ]),
  },
  /** Head of one run's log (≤ 256 KiB), confined to omp's autoresearch state dir. */
  autoresearchRunLog: {
    channel: "autoresearch:runLog",
    ...request<
      [projectCwd: string, tabId: string | null, experimentId: number, runId: number],
      RunLogResult
    >([str(), nullable(str()), num(), num()]),
  },
  /**
   * Cross-session usage from the owning host's selected OMP stats source.
   * Reads are independent of collection; unavailable sources and databases
   * return explicit data states rather than rejecting.
   */
  statsOverview: {
    channel: "stats:overview",
    ...request<[query: StatsQuery], StatsOverview>([statsQueryCodec]),
  },
  /** Starts or observes the owning host's single shared collection run. */
  statsSync: {
    channel: "stats:sync",
    ...request<[mode: StatsSyncMode], StatsSyncState>([oneOf("if-stale", "force")]),
  },
  /** Observes collection without cancelling it when a client disconnects. */
  statsSyncStatus: {
    channel: "stats:syncStatus",
    ...request<[], StatsSyncState>([]),
  },
  /**
   * Fleet dispatch (issue #899, ADR-0061). This host's resources and
   * projects for placement; proxied, so a joiner asks each member.
   */
  fleetHostReport: { channel: "fleet:hostReport", ...request<[], FleetHostReport>([]) },
  /** Load of the host that owns the path; null reads the home directory's drive. */
  hostStats: {
    channel: "host:stats",
    ...request<[cwd: string | null], HostStats>([nullable(str())]),
  },
  /** The owner-rendered summary of one session; tab-routed to its owner. */
  fleetSessionSummary: { channel: "fleet:sessionSummary", ...request<[tabId: string], string>([str()]) },
  /** This app plus every joined instance as dispatch targets. Local only. */
  fleetMachines: { channel: "fleet:machines", ...request<[], FleetMachine[]>([]) },
  /** Starts one dispatch (or batch) from this app. Local only. */
  fleetDispatch: {
    channel: "fleet:dispatch",
    ...request<[req: FleetDispatchRequest], FleetDispatchResult>([fleetDispatchRequestCodec]),
  },
  /** Starts one interactive session on a joined remote member (persistent or ephemeral fallback). Local only. */
  fleetSpawnInteractive: {
    channel: "fleet:spawnInteractive",
    ...request<[req: FleetInteractiveSpawnRequest], FleetInteractiveSpawnResult>([fleetInteractiveSpawnRequestCodec]),
  },
  /** Drops one unknown-outcome row from fleetPending. Local only. */
  fleetDismissPending: { channel: "fleet:dismissPending", ...request<[dispatchId: string], void>([str()]) },
  /**
   * One bounded command on the owner's shell (issue #901, ADR-0062). Proxied;
   * the OWNER refuses when its ladder says so — refusals are answers, not errors.
   */
  fleetExec: {
    channel: "fleet:exec",
    ...request<[req: FleetExecRequest], FleetExecOutcome>([fleetExecRequestCodec]),
  },
  /** Clone/register within the owner's declared project roots (rung 3). Proxied. */
  fleetProjectManage: {
    channel: "fleet:projectManage",
    ...request<[req: FleetProjectManageRequest], FleetProjectManageOutcome>([fleetProjectManageCodec]),
  },
  /** Native folder picker for declaring a Fleet project root on this computer. Local only. */
  fleetPickProjectRoot: { channel: "fleet:pickProjectRoot", ...request<[], string | null>([]) },
  /** Project copy (issue #992): writes a copy's gitignored files into the owner's new checkout (rung 3). Proxied, main-to-main. */
  fleetProjectFiles: {
    channel: "fleet:projectFiles",
    ...request<[req: FleetProjectFilesRequest], FleetProjectFilesOutcome>([fleetProjectFilesCodec]),
  },
  /** What a Project copy of this computer's checkout would carry: names and sizes only. Local only. */
  fleetProjectCopyPreview: {
    channel: "fleet:projectCopyPreview",
    ...request<[projectCwd: string], ProjectCopyPreview>([str()]),
  },
  /** User-started Project copy to member `machineKey`; the renderer sends file names only. Local only. */
  fleetCopyProject: {
    channel: "fleet:copyProject",
    ...request<[machineKey: string, projectCwd: string, files: string[]], ProjectCopyResult>([
      machineKeyCodec,
      str(),
      arrayOf(str()),
    ]),
  },
  /** The dispatcher's effective rung on the owner. Proxied, observe-floor. */
  fleetGrantRung: {
    channel: "fleet:grantRung",
    ...request<[req: FleetRequester], { rung: FleetRung; ceiling: FleetRung; execEnabled: boolean }>([
      fleetRequesterCodec,
    ]),
  },
  /** Re-presented-credential grant raise. Proxied. */
  fleetGrantRaise: {
    channel: "fleet:grantRaise",
    ...request<[req: FleetGrantRaiseRequest], FleetGrantRaiseOutcome>([fleetGrantRaiseCodec]),
  },
  /** Mint an in-memory one-time pairing invite on this machine. Local only. */
  fleetPeerCreateInvite: {
    channel: "fleet:peerCreateInvite",
    ...request<[ttlMs?: number | null], FleetPairingInviteView>([
      trailingOptional(nullable(num())),
    ]),
  },
  /** Revoke one paired peer on this machine and close its active sockets. Local only. */
  fleetPeerRevoke: {
    channel: "fleet:peerRevoke",
    ...request<[peerId: string], void>([str()]),
  },
  /** Accept a pending mutual-join return invite received during pairing. Local only. */
  fleetAcceptReturnInvite: {
    channel: "fleet:acceptReturnInvite",
    ...request<[inviteId: string], void>([str()]),
  },
  /** Dismiss a pending mutual-join return invite. Local only. */
  fleetDismissReturnInvite: {
    channel: "fleet:dismissReturnInvite",
    ...request<[inviteId: string], void>([str()]),
  },
  /** Discover LAN (mDNS) and overlay (Tailscale/NetBird) omp-ui peers. Local only. */
  fleetDiscoverPeers: { channel: "fleet:discoverPeers", ...request<[], DiscoveredPeer[]>([]) },
  /** This machine's fleet audit ring, newest last. Local only. */
  fleetAudit: { channel: "fleet:audit", ...request<[], FleetAuditEntry[]>([]) },
  /**
   * Starts one detached exec on the owner (issue #905, ADR-0065): Full control,
   * 30 min owner cap, answered at once with an execId. Proxied.
   */
  fleetExecDetach: {
    channel: "fleet:execDetach",
    ...request<[req: FleetDetachedExecRequest], FleetDetachedExecStartOutcome>([fleetDetachedExecRequestCodec]),
  },
  /** Polls (or cancels) one detached exec the same dispatcher started. Proxied. */
  fleetExecPoll: {
    channel: "fleet:execPoll",
    ...request<[req: FleetExecPollRequest], FleetExecPollOutcome>([fleetExecPollRequestCodec]),
  },
  /** Sends one message into a dispatched session (issue #959). Proxied; the owner authorizes. */
  fleetSend: {
    channel: "fleet:send",
    ...request<[req: FleetSendRequest], FleetSendOutcome>([fleetSendRequestCodec]),
  },
  /** Finishes an already-landed dispatched worktree session (issue #978). Proxied; the owner authorizes. */
  fleetFinish: {
    channel: "fleet:finish",
    ...request<[req: FleetFinishRequest], FleetFinishOutcome>([fleetFinishRequestCodec]),
  },
  /** Stops a dispatched session's running turn for its own requester (#1164). Proxied; the owner authorizes. */
  fleetStop: {
    channel: "fleet:stop",
    ...request<[req: FleetSessionRequest], FleetStopOutcome>([fleetSessionRequestCodec]),
  },
  /** Settles a dispatched session for its own requester (#1165). Proxied; the owner authorizes. */
  fleetSettle: {
    channel: "fleet:settle",
    ...request<[req: FleetSessionRequest], FleetSettleOutcome>([fleetSessionRequestCodec]),
  },
  /** Provider key rollout (issue #905): the owner stores the carried values in its own keyring under Full control. Proxied, main-to-main. */
  fleetProviderKeys: {
    channel: "fleet:providerKeys",
    ...request<[req: FleetProviderKeysRequest], FleetProviderKeysOutcome>([fleetProviderKeysRequestCodec]),
  },
  /** User-started Provider key rollout to member `machineKey`; the renderer sends env names only. Local only. */
  fleetRolloutProviderKeys: {
    channel: "fleet:rolloutProviderKeys",
    ...request<[machineKey: string, envNames: string[]], FleetProviderKeysOutcome>([machineKeyCodec, arrayOf(str())]),
  },
  /** Fleet remote version update (Fleet view): this machine or a member brings its
   *  own versions up to date. Local orchestration; never proxied. */
  fleetUpdateMachine: {
    channel: "fleet:updateMachine",
    ...request<[machineKey: string, req: FleetUpdateRequest], FleetUpdateAck>([machineKeyCodec, fleetUpdateRequestCodec]),
  },
  /** Update all (issue #990): start one run of the per-member update on every
   *  member, omp first then omp-ui staged and armed for the next quit. Local only. */
  fleetUpdateAll: { channel: "fleet:updateAll", ...request<[], FleetUpdateAllStart>([]) },
  /** The current or last Update all run, polled by the open Fleet view. Local only. */
  fleetUpdateAllStatus: { channel: "fleet:updateAllStatus", ...request<[], FleetUpdateAllRun | null>([]) },
  /** The member leg: rung 4 + master switch, then this machine updates itself. Proxied, main-to-main. */
  fleetUpdateMember: {
    channel: "fleet:updateMember",
    ...request<[req: FleetUpdateMemberRequest], FleetUpdateAck>([fleetUpdateMemberRequestCodec]),
  },
  /**
   * Fleet terminal, member leg (issue #991, ADR-0084): open one login shell
   * under a dispatcher-minted id. Proxied; the OWNER checks the Terminal rung
   * plus the exec master switch and answers refusals as outcomes.
   */
  fleetTerminalOpen: {
    channel: "fleet:terminalOpen",
    ...request<[req: FleetTerminalOpenRequest], FleetTerminalOpenOutcome>([fleetTerminalOpenRequestCodec]),
  },
  /** Extends the lease on the requester's own open terminals; answers which still run. Proxied. */
  fleetTerminalRenew: {
    channel: "fleet:terminalRenew",
    ...request<[req: FleetTerminalRenewRequest], FleetTerminalRenewOutcome>([fleetTerminalRenewRequestCodec]),
  },
  /** Ends one of the requester's own terminals on the member. Proxied. */
  fleetTerminalEnd: {
    channel: "fleet:terminalEnd",
    ...request<[req: FleetTerminalEndRequest], void>([fleetTerminalEndRequestCodec]),
  },
  /** Keystrokes into the requester's own member terminal. Proxied; the owner drops other dispatchers' writes. */
  fleetTerminalWrite: {
    channel: "fleet:terminalWrite",
    ...notify<[dispatcherId: string, terminalId: string, data: string]>([str(), fleetTerminalIdCodec, str()]),
  },
  /** Resizes the requester's own member terminal. Proxied. */
  fleetTerminalSize: {
    channel: "fleet:terminalSize",
    ...notify<[dispatcherId: string, terminalId: string, cols: number, rows: number]>([
      str(),
      fleetTerminalIdCodec,
      num(),
      num(),
    ]),
  },
  /** Fleet terminal, dispatcher leg: the user opens a terminal on member `machineKey`. Local only. */
  fleetTerminalStart: {
    channel: "fleet:terminalStart",
    ...request<[machineKey: string, cols: number, rows: number], FleetTerminalStartOutcome>([
      machineKeyCodec,
      num(),
      num(),
    ]),
  },
  /** Closes one fleet terminal this app opened: the member ends its shell. Local only. */
  fleetTerminalClose: { channel: "fleet:terminalClose", ...request<[terminalId: string], void>([fleetTerminalIdCodec]) },
  /** Renderer keystrokes into a fleet terminal this app opened. Local only. */
  fleetTerminalInput: {
    channel: "fleet:terminalInput",
    ...notify<[terminalId: string, data: string]>([fleetTerminalIdCodec, str()]),
  },
  /** Renderer resize of a fleet terminal this app opened. Local only. */
  fleetTerminalResize: {
    channel: "fleet:terminalResize",
    ...notify<[terminalId: string, cols: number, rows: number]>([fleetTerminalIdCodec, num(), num()]),
  },
  /** Poll one maintenance job the same dispatcher started. Proxied; owner-only, mirrors fleet:execPoll. */
  fleetUpdatePoll: {
    channel: "fleet:updatePoll",
    ...request<[req: FleetUpdatePollRequest], FleetUpdatePollOutcome>([fleetUpdatePollRequestCodec]),
  },
  /** Checks whether the owner's project checkout holds a git commit SHA. Proxied. */
  fleetGitHasCommit: {
    channel: "fleet:gitHasCommit",
    ...request<[req: FleetGitHasCommitRequest], FleetGitHasCommitOutcome>([fleetGitHasCommitRequestCodec]),
  },
  /** Starts a chunked git-bundle push onto the owner. Proxied. */
  fleetGitBundlePushStart: {
    channel: "fleet:gitBundlePushStart",
    ...request<[req: FleetGitBundlePushStartRequest], FleetGitBundlePushStartOutcome>([
      fleetGitBundlePushStartRequestCodec,
    ]),
  },
  /** Sends one base64 chunk of an active git-bundle push. Proxied. */
  fleetGitBundlePushChunk: {
    channel: "fleet:gitBundlePushChunk",
    ...request<[req: FleetGitBundlePushChunkRequest], FleetGitBundlePushChunkOutcome>([
      fleetGitBundlePushChunkRequestCodec,
    ]),
  },
  /** Finalizes a git-bundle push, unbundling into `refs/omp-ui/sync/<syncId>` (or initializing a new repo). Proxied. */
  fleetGitBundlePushFinish: {
    channel: "fleet:gitBundlePushFinish",
    ...request<[req: FleetGitBundlePushFinishRequest], FleetGitBundlePushFinishOutcome>([
      fleetGitBundlePushFinishRequestCodec,
    ]),
  },
  /** Starts a chunked git-bundle pull from a remote session worktree. Proxied. */
  fleetGitBundlePullStart: {
    channel: "fleet:gitBundlePullStart",
    ...request<[req: FleetGitBundlePullStartRequest], FleetGitBundlePullStartOutcome>([
      fleetGitBundlePullStartRequestCodec,
    ]),
  },
  /** Reads the next base64 chunk of an active git-bundle pull. Proxied. */
  fleetGitBundlePullChunk: {
    channel: "fleet:gitBundlePullChunk",
    ...request<[req: FleetGitBundlePullChunkRequest], FleetGitBundlePullChunkOutcome>([
      fleetGitBundlePullChunkRequestCodec,
    ]),
  },
  /** Aborts an active git-bundle pull and deletes its temporary file. Proxied. */
  fleetGitBundlePullAbort: {
    channel: "fleet:gitBundlePullAbort",
    ...request<[req: FleetGitBundlePullAbortRequest], void>([fleetGitBundlePullAbortRequestCodec]),
  },
  /** Pulls a remote fleet session's worktree branch into the matching local checkout. Local only. */
  fleetPullBranch: {
    channel: "fleet:pullBranch",
    ...request<
      [tabId: string, localBranchName?: string | null, opts?: FleetPullBranchOptions],
      FleetPullBranchResult
    >([str(), trailingOptional(nullable(str())), trailingOptional(fleetPullBranchOptionsCodec)]),
  },
  /**
   * Lists resolved, redacted MCP servers and per-file errors; null projectCwd
   * lists the global (user-level) scope only.
   */
  getMcpServers: {
    channel: "mcp:list",
    ...request<[projectCwd: string | null], McpServersResult>([nullable(str())]),
  },
  /** Toggles one writable MCP server and returns the refreshed list. */
  setMcpServerEnabled: {
    channel: "mcp:setEnabled",
    ...request<[req: McpSetEnabledRequest], McpServersResult>([mcpSetEnabledRequestCodec]),
  },
  /**
   * Restarts a live session in place (kill + relaunch with `--resume`, same
   * dance as the advisor/mode-switch relaunch) so it picks up changed MCP
   * config. Rejects when the session is not live. The trailing digest (#824)
   * seeds the successor when the restarted session's omp transcript never
   * materialized; "" or absent means no seed.
   */
  restartSession: {
    channel: "session:restart",
    ...request<[tabId: string, carryoverContext?: string], void>([str(), trailingOptional(str())]),
  },
  convertToWorktree: {
    channel: "session:convert-to-worktree",
    ...request<
      [
        tabId: string,
        branch: string,
        baseRef: string | null,
        baseBranch: string | null,
        mode?: "mint" | "checkout",
      ],
      void
    >([str(), str(), nullable(str()), nullable(str()), trailingOptional(oneOf("mint", "checkout"))]),
  },
  /**
   * Host-serialized checkout reservation for an unprompted Build session:
   * claims `projectCwd` if free, or returns `{ status: "occupied", ... }` so
   * two blank Build tabs opened side-by-side never collide on first prompt.
   */
  reserveCheckout: {
    channel: "session:reserve-checkout",
    ...request<[tabId: string], CheckoutReservationResult>([str()]),
  },
  /**
   * Merges the destination INTO the session's worktree checkout so conflicts
   * are resolved there by the session that owns the change (issue #387).
   * Rejects when the tab is unknown, not a worktree session, or the checkout
   * is dirty; predicted conflicts are LEFT IN PLACE and reported.
   */
  syncWorktree: {
    channel: "worktree:sync",
    ...request<[tabId: string, source: string], WorktreeSyncResult>([str(), str()]),
  },
  /**
   * Lists the saves omp's git guard made on `refs/omp/discarded` from the
   * session's worktree checkout (omp 18.14, issue #973), newest first.
   * Rejects when the tab is unknown or not a worktree session.
   */
  listDiscardedChanges: {
    channel: "worktree:discarded",
    ...request<[tabId: string], DiscardedChange[]>([str()]),
  },
  /**
   * Re-applies one listed save into the session's worktree checkout with
   * `git stash apply --index` (issue #973). Rejects when the commit is not a
   * save of this checkout or git refuses without touching the tree;
   * conflicts are LEFT IN PLACE and reported.
   */
  applyDiscardedChange: {
    channel: "worktree:applyDiscarded",
    ...request<[tabId: string, commit: string], DiscardedApplyResult>([str(), str()]),
  },
  /**
   * Renames the branch a worktree session runs on, in the checkout and on
   * its record (issues #386, #389). No respawn — a running omp process is
   * unaffected by a ref rename. Rejects with git's stderr on a collision.
   */
  renameWorktreeBranch: {
    channel: "worktree:renameBranch",
    ...request<[tabId: string, newName: string], void>([str(), str()]),
  },
  /**
   * Returns a worktree session to its project checkout (issue #334) — the
   * inverse of `session:convert-to-worktree`. Nulls the record's worktree,
   * reclaims the checkout and branch, and respawns in place with `--resume`:
   * the session, its transcript, its lineage and its tab all survive.
   * Rejects when the tab is unknown, is not a worktree session, or the
   * checkout is dirty (issue #388). `keepBranch` skips branch deletion;
   * `mergedInto` is the destination the caller just merged into — verified
   * by ancestry before any deletion (issues #386, #385). `checkoutOnReturn`
   * is the branch the project checkout is switched onto after the reclaim
   * (issue #431); null leaves it on whatever branch it already holds.
   */
  releaseWorktree: {
    channel: "session:release-worktree",
    ...request<[tabId: string, opts: WorktreeReleaseOptions], WorktreeReleaseResult>([
      str(),
      worktreeReleaseOptionsCodec,
    ]),
  },
  /**
   * Capabilities roster observed by a live session's bridge; never rejects —
   * the tab's state maps to missing-session / not-live / terminal /
   * bridge-unavailable / starting / available+snapshot (issue #374).
   */
  getSessionCapabilities: {
    channel: "session:capabilities",
    ...request<[tabId: string], SessionCapabilitiesResult>([str()]),
  },
  /** Council state frozen for the owning session's current process. */
  getSessionCouncilStatus: {
    channel: "session:council-status",
    ...request<[tabId: string], SessionCouncilStatus>([str()]),
  },
  /**
   * The capability CATALOGS (issue #383, ADR-0025): skills and tools as
   * config truth resolved at a scope — null `scopeCwd` is the global scope,
   * a path is that working tree's project scope. Config + disk only: it
   * spawns no session and connects to nothing (the probe-session alternative
   * was rejected — ADR-0025). Never rejects for a config reason: a failed
   * settings read answers with per-section errors carrying omp's message.
   */
  getScopedCapabilities: {
    channel: "capabilities:scoped",
    ...request<[scopeCwd: string | null], ScopedCapabilitiesResult>([nullable(str())]),
  },
  /**
   * Applies one catalog mutation and answers with the scope's refreshed
   * catalogs. Global requests write omp's global layer via `omp config set`;
   * project requests edit `.omp/config.yml` in place (comments preserved) or
   * refuse naming the offending line. Validation rejects before any spawn.
   */
  setScopedCapability: {
    channel: "capabilities:scoped:set",
    ...request<[req: ScopedCapabilityMutation], ScopedCapabilitiesResult>(
      [scopedCapabilityMutationCodec],
    ),
  },
  /**
   * The Chat-scope tool gates (issue #1579): the global catalog with the
   * registry's `chatToolOverrides` map folded into display state, plus the
   * stored overrides themselves. Chats have no project directory, so their
   * gates live app-global and ride into spawns via `omp-ui-chat.yml`.
   */
  getChatToolOverrides: {
    channel: "capabilities:chat-tools",
    ...request<[], ChatToolRows>([]),
  },
  /**
   * Stores one chat tool override (and its gate-key sibling) and answers with
   * the refreshed rows. Unknown tools reject before any write — the
   * `setScopedCapability` discipline, kept.
   */
  setChatToolOverride: {
    channel: "capabilities:chat-tools:set",
    ...request<[req: ChatToolOverrideRequest], ChatToolRows>([
      objectOf<ChatToolOverrideRequest>({ tool: str(), enabled: bool() }),
    ]),
  },
  /** Deletes one chat tool override (and its sibling) so the row falls back to the global value. */
  clearChatToolOverride: {
    channel: "capabilities:chat-tools:clear",
    ...request<[req: ChatToolClearRequest], ChatToolRows>([
      objectOf<ChatToolClearRequest>({ tool: str() }),
    ]),
  },
  /**
   * The advisor roster files (ADR-0039): omp's WATCHDOG.yml discovered and
   * merged for `scopeCwd` (null = user file only), plus both editable files.
   * Effective tools use the current supported omp roster (18.22.0, #1214).
   * Reads only; a filesystem failure answers `{status:"error"}`.
   */
  getWatchdogRoster: {
    channel: "watchdog:roster",
    ...request<[scopeCwd: string | null], WatchdogRosterResult>([nullable(str())]),
  },
  /**
   * Replaces one WATCHDOG.yml with the serialized document. Rejects a stale
   * `baseHash`, an unparseable/lossy on-disk file, duplicate names and unknown
   * tools. Answers with the refreshed roster; running sessions apply it on
   * relaunch.
   */
  setWatchdogRoster: {
    channel: "watchdog:roster:set",
    ...request<[req: WatchdogWriteRequest], WatchdogRosterResult>([watchdogWriteCodec]),
  },
  /**
   * The Council roster (ADR-0088): the app-state documents resolved for
   * `scopeCwd` (null = global scope only) through the project → global →
   * empty chain. Reads only; never rejects on bad content — invalid entries
   * surface as warnings.
   */
  getCouncilRoster: {
    channel: "council:roster",
    ...request<[scopeCwd: string | null], CouncilRosterView>([nullable(str())]),
  },
  /**
   * Replaces one scope's Council document in app state (null clears it).
   * Unknown project on "project" scope rejects. Answers with the refreshed
   * view; running sessions apply it on relaunch.
   */
  setCouncilRoster: {
    channel: "council:roster:set",
    ...request<[req: CouncilWriteRequest], CouncilRosterView>([councilWriteCodec]),
  },
  /**
   * Session-local enable/disable of one registered tool in a pinned live
   * native session (issue #379). `processKey`/`sessionId` carry the identity
   * the renderer observed, and main re-validates them against the live entry;
   * a stale request is rejected, never redirected to a successor. Never
   * rejects — the result reports applied+snapshot, a runtime refusal reason,
   * or an unconfirmed/bridge lifecycle status (issue #374 lineage).
   */
  setSessionToolEnabled: {
    channel: "session:tool-enabled",
    ...request<
      [tabId: string, processKey: string, sessionId: string | null, name: string, enabled: boolean],
      SetSessionToolEnabledResult
    >([str(), str(), nullable(str()), str(), bool()]),
  },
  /**
   * Persists and applies a session's capability overrides (issue #1431):
   * `overrides` REPLACES both members, null clears. Skills → registry +
   * relaunch when live; MCP → registry + the live bridge verb, skipped when
   * the relaunch replaces the process. Never rejects — the result reports
   * what persisted and what the apply returned.
   */
  setSessionCapabilityOverrides: {
    channel: "session:capability-overrides",
    ...request<
      [tabId: string, overrides: SessionCapabilityOverrides | null],
      SetSessionCapabilityOverridesResult
    >([str(), nullable(capabilityOverridesCodec)]),
  },
  /**
   * Project-relative file listing for the composer's @ picker;
   * gitignore-aware, with a walk fallback outside repos.
   */
  listProjectFiles: {
    channel: "project-files:list",
    ...request<[projectCwd: string], { files: string[]; truncated: boolean }>([str()]),
  },
  /**
   * Confined UTF-8 read of a project/worktree/chat file for the built-in
   * Editor pane (#1437).
   */
  readProjectFile: {
    channel: "project-files:read",
    ...request<[projectCwd: string, filePath: string], ProjectFileReadResult>([str(), str()]),
  },
  /**
   * Confined media-bytes read for raster/video/audio previews (#1756): equal
   * project confinement plus `.git` and forbidden-root refusals, per-kind caps,
   * and extension+magic confirmation.
   */
  readProjectFileBytes: {
    channel: "project-files:readBytes",
    ...request<[projectCwd: string, filePath: string], ProjectFileBytesResult>([str(), str()]),
  },
  /**
   * Confined UTF-8 write to an existing project/worktree/chat file for the
   * built-in Editor pane (#1437), with optional optimistic mtime conflict check.
   */
  writeProjectFile: {
    channel: "project-files:write",
    ...request<
      [
        projectCwd: string,
        filePath: string,
        content: string,
        expectedMtimeMs?: number | null,
        unlockedOutsideAbsPath?: string | null,
      ],
      ProjectFileWriteResult
    >([str(), str(), str(), trailingOptional(nullable(num())), trailingOptional(nullable(str()))]),
  },
  /**
   * Batched confined existence check for unindexed inline file link candidates
   * in native transcripts (#1538). Returns the subset of input paths that
   * resolve to existing regular files confined to `projectCwd` (or its
   * enclosing git repo root).
   */
  checkProjectFiles: {
    channel: "project-files:exists",
    ...request<[projectCwd: string, filePaths: string[]], string[]>([str(), arrayOf(str())]),
  },
  /**
   * Busy-route mention resolution: omp skips @-extraction on steer/follow_up,
   * so omp-ui inlines mention contents itself on those routes.
   */
  resolveFileMentions: {
    channel: "file-mentions:resolve",
    ...request<[projectCwd: string, message: string], ResolvedMentionContext>([str(), str()]),
  },
  /**
   * Writes pasted image bytes to a scratch file and delivers its path to the
   * PTY as a bracketed paste — omp's TUI loads the file itself. The PTY carries
   * no byte channel, so this is the only route for terminal-mode images.
   */
  ptyPasteImage: {
    channel: "pty:pasteImage",
    ...request<[tabId: string, image: ImageAttachment], void>([str(), imageAttachmentCodec]),
  },
  /**
   * Materializes PDF Document Attachments to scratch files on the machine
   * that owns the tab's session (local or joined-remote) and returns their
   * absolute paths, which the composer appends to the prompt as an
   * attached-documents block (ADR-0044). The rpc frame carries no document
   * field; omp's `read` tool consumes the path.
   */
  attachDocument: {
    channel: "session:attachDocument",
    ...request<[tabId: string, documents: DocumentAttachment[]], string[]>([
      str(),
      arrayOf(documentAttachmentCodec),
    ]),
  },
  /**
   * Writes one native prompt's image to a scratch file on the machine that
   * owns the tab's session and returns its absolute path (issue #993). The
   * image still rides the prompt frame's `images`; the path joins the
   * attachment routing suffix so the agent's tools have a file. One image per
   * request keeps each well under the remote WS transport's frame cap.
   */
  attachImage: {
    channel: "session:attachImage",
    ...request<[tabId: string, image: ImageAttachment], string>([str(), imageAttachmentCodec]),
  },
  /**
   * Reads one materialized Document Attachment back as base64 on the
   * machine that owns the tab (issue #989): a stashed draft keeps a
   * path-only chip as bytes so it survives the quit sweep and can be applied
   * on another host. Refuses anything outside the scratch dir.
   */
  readDocument: {
    channel: "session:readDocument",
    ...request<[tabId: string, path: string], string>([str(), str()]),
  },
  /**
   * Reads one session spill (`local://<id>.log`, omp 19+) back as text on the
   * machine that owns the tab (issue #1236): a truncated or minimized card's
   * View raw output action. The id is digits-only; main derives the path from
   * the session's own transcript, confines the read to its real `local/` root,
   * and caps bytes. No path ever crosses from the renderer.
   */
  readSpill: {
    channel: "session:readSpill",
    ...request<[tabId: string, spillId: number], SpillReadResult>([str(), spillIdCodec]),
  },
  /**
   * Reads one session-local file (`local://<value>`) confined to the owning
   * session lineage's `local/` directory (#1757). Main derives the root; no
   * host absolute path crosses from the renderer.
   */
  readLocalFile: {
    channel: "session:readLocalFile",
    ...request<[tabId: string, value: string], LocalFileReadResult>([str(), str()]),
  },
  /**
   * Batched existence check for local `local://<value>` link candidates. Returns
   * the subset of input values that resolve to existing regular files confined
   * to the owning session's local directory.
   */
  checkLocalFiles: {
    channel: "session:checkLocalFiles",
    ...request<[tabId: string, values: string[]], string[]>([str(), arrayOf(str())]),
  },
  /**
   * Read an eval-emitted media output path observed by the owning host (#1991).
   * The renderer's path is a lookup key only; no host absolute path is returned.
   */
  readEvalMedia: {
    channel: "session:readEvalMedia",
    ...request<[tabId: string, toolCallId: string, reportedPath: string], EvalMediaReadResult>([
      str(),
      str(),
      str(),
    ]),
  },
  /**
   * Read the unscaled original image blob for a tool result (#2037).
   * Returns null when unavailable, unauthorized, or outside the session's blobs.
   */
  readOriginalImage: {
    channel: "session:readOriginalImage",
    ...request<[tabId: string, toolCallId: string, original: string], { data: string; mimeType: string } | null>([
      str(),
      str(),
      str(),
    ]),
  },
  /**
   * Probe the owning host's hosted Stencil media model catalog on demand (#1991).
   */
  readMediaCatalog: {
    channel: "session:mediaCatalog",
    ...request<[tabId: string], MediaCatalogSnapshot>([str()]),
  },
  /**
   * Terminal-tab twin of attachDocument: writes the scratch file on the
   * owning instance and bracketed-pastes the bare path into the PTY, like
   * pty:pasteImage but with the attachment's extension (pdf/mp4/webm/mov) —
   * omp's TUI treats a non-image path as ordinary text and the agent reads it.
   */
  ptyPasteDocument: {
    channel: "pty:pasteDocument",
    ...request<[tabId: string, document: DocumentAttachment], void>([
      str(),
      documentAttachmentCodec,
    ]),
  },
  ptyWrite: { channel: "pty:write", ...notify<[tabId: string, data: string]>([str(), str()]) },
  /**
   * One Collab host snapshot per live terminal tab (issue #686): `null` is
   * "not hosting". The host data comes from omp's own local registry CLI —
   * omp-ui never speaks the relay protocol.
   */
  collabList: {
    channel: "collab:list",
    ...request<[], CollabTabSnapshot[]>([]),
  },
  /**
   * Injects `/collab` (or `/collab view`) into the terminal tab's TUI and
   * resolves once omp's registry shows the host; rejects when no host row
   * appears or the tab has no live terminal.
   */
  collabShare: {
    channel: "collab:share",
    ...request<[tabId: string, access: CollabAccess], void>([str(), collabAccessCodec]),
  },
  /** Injects `/collab stop`; the next poll confirms the row clearing. */
  collabStop: { channel: "collab:stop", ...request<[tabId: string], void>([str()]) },
  /**
   * One generation-bound link for the tab's current host — control, or
   * view-only with `view`. Rejects with omp's own refusal.
   */
  collabLink: {
    channel: "collab:link",
    ...request<[tabId: string, view: boolean], string>([str(), bool()]),
  },
  /** Creates a native share link for one live, non-private native Owned session. */
  nativeShareCreate: {
    channel: "native-share:create",
    ...request<
      [tabId: string, role: NativeShareRole, ttlMs: number, opts?: NativeShareCreateOptions],
      NativeShareCreateResult
    >([
      str(),
      oneOf("viewer", "participant"),
      num(),
      trailingOptional(nativeShareCreateOptionsCodec),
    ]),
  },
  /** Revokes one invite link, optionally kicking guests who joined via it. */
  nativeShareRevokeLink: {
    channel: "native-share:revokeLink",
    ...request<[shareId: string, removeGuests: boolean], void>([str(), bool()]),
  },
  /** Promotes or demotes a guest in place (pins write approval when promoting to participant). */
  nativeShareSetGuestRole: {
    channel: "native-share:setGuestRole",
    ...request<[guestId: string, role: NativeShareRole], void>([
      str(),
      oneOf("viewer", "participant"),
    ]),
  },
  /** Stops every share on a tab and disconnects its guests. */
  nativeShareStop: {
    channel: "native-share:stop",
    ...request<[tabId: string], void>([str()]),
  },
  /** Disconnects and revokes one guest immediately. */
  nativeShareKick: {
    channel: "native-share:kick",
    ...request<[guestId: string], void>([str()]),
  },
  /** Lists active shares on this host (owner only). */
  nativeShareList: {
    channel: "native-share:list",
    ...request<[], NativeShareTabSummary[]>([]),
  },
  /** Desktop-only: counts of retained shared work and active access records. */
  nativeShareInventory: {
    channel: "native-share:inventory",
    ...request<[], NativeShareInventory>([]),
  },
  /** Desktop-only: retries flushing dirty shared records and returns a fresh inventory. */
  nativeShareRetrySaves: {
    channel: "native-share:retrySaves",
    ...request<[], NativeShareInventory>([]),
  },
  /** Desktop-only: permanently deletes shared work while Multiplayer is paused. */
  nativeSharePurge: {
    channel: "native-share:purge",
    ...request<[revision: string], void>([str()]),
  },
  /** Active share summaries changed; owner only. */
  onNativeShareState: {
    channel: "native-share:state",
    ...event<[tabs: NativeShareTabSummary[]]>(),
  },
  /** Creates a project-scoped native share link (host-started sessions only). */
  nativeShareCreateProject: {
    channel: "native-share:createProject",
    ...request<
      [
        projectCwd: string,
        instanceId: string | null,
        role: NativeShareRole,
        ttlMs: number,
        opts?: NativeShareCreateOptions,
      ],
      NativeShareCreateResult
    >([
      str(),
      nullable(str()),
      oneOf("viewer", "participant"),
      num(),
      trailingOptional(nativeShareCreateOptionsCodec),
    ]),
  },
  /** Stops every project-scoped share on a project and disconnects its guests. */
  nativeShareStopProject: {
    channel: "native-share:stopProject",
    ...request<[projectCwd: string, instanceId: string | null], void>([str(), nullable(str())]),
  },
  /** Lists active project-scoped shares on this host (owner only). */
  nativeShareListProjects: {
    channel: "native-share:listProjects",
    ...request<[], NativeShareProjectSummary[]>([]),
  },
  /** Active project share summaries changed; owner only. */
  onNativeShareProjectsState: {
    channel: "native-share:projectsState",
    ...event<[projects: NativeShareProjectSummary[]]>(),
  },
  /** Sends a human-only chat message on a shared tab (host or participant). */
  nativeShareSendChat: {
    channel: "native-share:sendChat",
    ...request<[tabId: string, text: string], NativeShareChatMessage>([str(), str()]),
  },
  /** Fetches the in-memory human chat history for a shared tab. */
  nativeShareGetChat: {
    channel: "native-share:getChat",
    ...request<[tabId: string], NativeShareChatMessage[]>([str()]),
  },
  /** Trusted owner read; the binding never travels through a guest channel. */
  resolveReviewSources: {
    channel: "session:resolveReviewSources",
    ...request<[tabId: string, ranges: ReviewRange[]], ReviewResolution>([reviewTabCodec, reviewRangesCodec]),
  },
  nativeShareGetReview: {
    channel: "native-share:getReview",
    ...request<[tabId: string], ReviewSnapshot | null>([reviewTabCodec]),
  },
  nativeShareEditReview: {
    channel: "native-share:editReview",
    ...request<[tabId: string, edit: ReviewEdit], ReviewAck>([reviewTabCodec, reviewEditCodec]),
  },
  /** Fetches per-sender queue ownership arrays for a shared tab. */
  nativeShareGetQueueOwners: {
    channel: "native-share:getQueueOwners",
    ...request<[tabId: string], NativeShareQueueOwners>([str()]),
  },
  /** Participant-scoped abort: withdraws only the caller's queued items and aborts the turn. */
  nativeShareAbort: {
    channel: "native-share:abort",
    ...request<[tabId: string], NativeShareRestoredDrafts>([str()]),
  },
  /** Collaborator-scoped fresh session start in a shared project (issue #1932). */
  nativeShareStartSession: {
    channel: "native-share:startSession",
    ...request<[projectHandle: string], GuestSessionLaunchResult>([str()]),
  },
  /** Collaborator-scoped resume of a hibernated session in a shared project (issue #1932). */
  nativeShareResumeSession: {
    channel: "native-share:resumeSession",
    ...request<[tabId: string], GuestSessionLaunchResult>([str()]),
  },
  /** Internal owner/Fleet-only rollback: parks a collaborator-resumed session if revoked mid-resume. */
  parkRevokedResume: {
    channel: "session:parkRevokedResume",
    ...request<[tabId: string], boolean>([str()]),
  },
  /** Uploads a session-scoped guest attachment and returns an opaque handle. */
  nativeShareUploadAttachment: {
    channel: "native-share:uploadAttachment",
    ...request<[tabId: string, req: GuestUploadRequest], GuestUploadHandle>([
      str(),
      guestUploadRequestCodec,
    ]),
  },
  /** Tab-scoped read-only branch diff for guests (redacts repoRoot). */
  nativeShareDiff: {
    channel: "native-share:diff",
    ...request<[tabId: string], GuestBranchDiff>([str()]),
  },
  /** Tab-scoped read-only branch diff stats for guests. */
  nativeShareDiffStat: {
    channel: "native-share:diffStat",
    ...request<[tabId: string], GuestBranchDiffStat>([str()]),
  },
  /** Tab-scoped read-only file line slice for diff expansion. */
  nativeShareDiffFileLines: {
    channel: "native-share:diffFileLines",
    ...request<
      [tabId: string, relPath: string, startLine: number, endLine: number],
      BranchFileLines | null
    >([str(), str(), num(), num()]),
  },
  /** Tab-scoped strictly confined text file read for guests (redacts absPath). */
  nativeShareReadFile: {
    channel: "native-share:readFile",
    ...request<[tabId: string, filePath: string], ProjectFileReadResult>([str(), str()]),
  },
  /** Tab-scoped strictly confined media file read for guests (redacts absPath). */
  nativeShareReadFileBytes: {
    channel: "native-share:readFileBytes",
    ...request<[tabId: string, filePath: string], ProjectFileBytesResult>([str(), str()]),
  },
  /** Tab-scoped strictly confined file existence check for markdown links. */
  nativeShareCheckFiles: {
    channel: "native-share:checkFiles",
    ...request<[tabId: string, filePaths: string[]], string[]>([str(), arrayOf(str())]),
  },
  /** Tab-scoped project file listing for guest @file mentions. */
  nativeShareListFiles: {
    channel: "native-share:listFiles",
    ...request<[tabId: string], string[]>([str()]),
  },
  /** Connected guests for one shared tab changed. */
  onNativeSharePresence: {
    channel: "native-share:presence",
    ...event<[tabId: string, guests: NativeSharePresenceEntry[]]>(),
  },
  onNativeShareReviewChanged: {
    channel: "native-share:reviewChanged",
    ...event<[tabId: string, epoch: string, version: number]>(),
  },
  /** One human chat message was appended to a shared tab. */
  onNativeShareChat: {
    channel: "native-share:chat",
    ...event<[tabId: string, message: NativeShareChatMessage]>(),
  },
  /** Unread human chat messages were delivered to the agent in a `<chat>` digest. */
  onNativeShareChatDelivered: {
    channel: "native-share:chatDelivered",
    ...event<[tabId: string, messageIds: string[]]>(),
  },
  /** Per-sender queue ownership arrays updated for a shared tab. */
  onNativeShareQueueOwners: {
    channel: "native-share:queueOwners",
    ...event<[tabId: string, owners: NativeShareQueueOwners]>(),
  },
  /** Branch/worktree diff changed for a shared tab (zero host paths emitted). */
  onNativeShareDiffChanged: {
    channel: "native-share:diffChanged",
    ...event<[tabId: string]>(),
  },
  /** Unicast restored drafts delivered to one guest after host `abort_and_restore_queue`. */
  onNativeShareRestoredDrafts: {
    channel: "native-share:restoredDrafts",
    ...event<[tabId: string, drafts: NativeShareRestoredDrafts]>(),
  },
  // ── Explicitly shared, session-scoped Markdown documents (#1934) ────────
  sharedDocList: {
    channel: "shared-doc:list",
    ...request<[tabId: string], SharedDocGrant[]>([str()]),
  },
  sharedDocOpen: {
    channel: "shared-doc:open",
    ...request<[tabId: string, docId: SharedDocId], SharedDocRevision | null>([str(), sharedDocIdCodec]),
  },
  sharedDocSync: {
    channel: "shared-doc:sync",
    ...request<[tabId: string, docId: SharedDocId, cursor: DocSyncCursor], SharedDocSyncResult>([
      str(),
      sharedDocIdCodec,
      sharedDocSyncCursorCodec,
    ]),
  },
  sharedDocApply: {
    channel: "shared-doc:apply",
    ...request<[tabId: string, docId: SharedDocId, op: SharedDocOp], SharedDocAck>([
      str(),
      sharedDocIdCodec,
      sharedDocOpCodec,
    ]),
  },
  sharedDocUndo: {
    channel: "shared-doc:undo",
    ...request<[tabId: string, docId: SharedDocId, groupId: string, direction: "undo" | "redo"], SharedDocAck>([
      str(),
      sharedDocIdCodec,
      sharedDocUuidCodec,
      oneOf("undo", "redo"),
    ]),
  },
  sharedDocSendToAgent: {
    channel: "shared-doc:sendToAgent",
    ...request<[tabId: string, selection: SharedDocSendSelection], { ok: true }>([
      str(),
      sharedDocSendSelectionCodec,
    ]),
  },
  sharedDocPresence: {
    channel: "shared-doc:presence",
    ...notify<[tabId: string, docId: SharedDocId, cursor: SharedDocCursor | null]>([
      str(),
      sharedDocIdCodec,
      nullable(sharedDocCursorCodec),
    ]),
  },
  sharedDocClearPresence: {
    channel: "shared-doc:clearPresence",
    ...notify<[tabId: string, docId: SharedDocId]>([str(), sharedDocIdCodec]),
  },
  sharedDocOwnerEdit: {
    channel: "shared-doc:ownerEdit",
    ...request<[edit: SharedDocEdit], SharedDocGrant | null>([sharedDocEditCodec]),
  },
  sharedDocOwnerGrants: {
    channel: "shared-doc:ownerGrants",
    ...request<[tabId: string], Array<SharedDocGrant & { principal: "guest" | "person"; principalId: string }>>([str()]),
  },
  onSharedDocChanged: {
    channel: "shared-doc:changed",
    ...event<[tabId: string, docId: SharedDocId, epoch: DocEpoch, revision: number]>(),
  },
  onSharedDocPresence: {
    channel: "shared-doc:presenceChanged",
    ...event<[tabId: string, docId: SharedDocId, cursors: SharedDocCursor[]]>(),
  },
  onSharedDocGrants: {
    channel: "shared-doc:grantsChanged",
    ...event<[tabId: string, generation: number]>(),
  },
  onSharedDocRevoked: {
    channel: "shared-doc:revoked",
    ...event<[tabId: string, docId: SharedDocId, reason: string]>(),
  },
  // ── Explicitly shared, session-scoped Kept artifacts (#1936) ────────────
  sharedArtifactList: {
    channel: "shared-artifact:list",
    ...request<[tabId: string], SharedArtifactGrant[]>([str()]),
  },
  sharedArtifactOpen: {
    channel: "shared-artifact:open",
    ...request<[tabId: string, shareArtifactId: SharedArtifactId], SharedArtifactSnapshot | null>([
      str(),
      sharedArtifactIdCodec,
    ]),
  },
  sharedArtifactSync: {
    channel: "shared-artifact:sync",
    ...request<
      [tabId: string, shareArtifactId: SharedArtifactId, cursor: SharedArtifactSyncCursor],
      SharedArtifactSyncResult
    >([str(), sharedArtifactIdCodec, sharedArtifactSyncCursorCodec]),
  },
  sharedArtifactSubscribe: {
    channel: "shared-artifact:subscribe",
    ...request<[tabId: string, shareArtifactId: SharedArtifactId, subscribed: boolean], { ok: true }>([
      str(),
      sharedArtifactIdCodec,
      bool(),
    ]),
  },
  sharedArtifactPatchState: {
    channel: "shared-artifact:patchState",
    ...request<
      [tabId: string, shareArtifactId: SharedArtifactId, op: SharedArtifactPatchOp],
      SharedArtifactPatchAck
    >([str(), sharedArtifactIdCodec, sharedArtifactPatchOpCodec]),
  },
  sharedArtifactPreviewPublish: {
    channel: "shared-artifact:previewPublish",
    ...request<[tabId: string, artifactId: string], SharedArtifactPublishPreview>([
      str(),
      sharedArtifactUuidCodec,
    ]),
  },
  sharedArtifactOwnerEdit: {
    channel: "shared-artifact:ownerEdit",
    ...request<[edit: SharedArtifactOwnerEdit], SharedArtifactGrant | null>([
      sharedArtifactOwnerEditCodec,
    ]),
  },
  sharedArtifactOwnerGrants: {
    channel: "shared-artifact:ownerGrants",
    ...request<[tabId: string], SharedArtifactOwnerGrantEntry[]>([str()]),
  },
  onSharedArtifactChanged: {
    channel: "shared-artifact:changed",
    ...event<
      [
        tabId: string,
        shareArtifactId: SharedArtifactId,
        epoch: SharedArtifactEpoch,
        stateRevision: number,
        dataSnapshotId: string,
        revisionStatus: SharedArtifactRevisionStatus,
      ]
    >(),
  },
  onSharedArtifactGrants: {
    channel: "shared-artifact:grantsChanged",
    ...event<[tabId: string, generation: number]>(),
  },
  onSharedArtifactRevoked: {
    channel: "shared-artifact:revoked",
    ...event<[tabId: string, shareArtifactId: SharedArtifactId, reason: string]>(),
  },
  // ── Shared sketches (ADR-0117) ──────────────────────────────────────────
  sharedSketchList: {
    channel: "shared-sketch:list",
    ...request<[tabId: string], SharedSketchSummary[]>([str()]),
  },
  sharedSketchOpen: {
    channel: "shared-sketch:open",
    ...request<[tabId: string, sketchId: SharedSketchId], SharedSketchSnapshot>([str(), sharedSketchIdCodec]),
  },
  sharedSketchBase: {
    channel: "shared-sketch:base",
    ...request<[tabId: string, sketchId: SharedSketchId], ImageAttachment | null>([str(), sharedSketchIdCodec]),
  },
  sharedSketchEdit: {
    channel: "shared-sketch:edit",
    ...request<[tabId: string, sketchId: SharedSketchId, edit: SharedSketchEdit], SharedSketchAck>([
      str(),
      sharedSketchIdCodec,
      sharedSketchEditCodec,
    ]),
  },
  /** Host only. */
  sharedSketchCreate: {
    channel: "shared-sketch:create",
    ...request<
      [tabId: string, size: Pick<SketchDoc, "width" | "height">, base: ImageAttachment | null],
      SharedSketchSummary
    >([str(), sketchSizeCodec, nullable(sharedSketchBaseCodec)]),
  },
  /** Host only. */
  sharedSketchRename: {
    channel: "shared-sketch:rename",
    ...request<[tabId: string, sketchId: SharedSketchId, title: string], void>([
      str(),
      sharedSketchIdCodec,
      sharedSketchTitleCodec,
    ]),
  },
  /** Host only. */
  sharedSketchRemove: {
    channel: "shared-sketch:remove",
    ...request<[tabId: string, sketchId: SharedSketchId], void>([str(), sharedSketchIdCodec]),
  },
  /** Host only: retries writing a dirty/failed shared canvas to disk. */
  sharedSketchRetrySave: {
    channel: "shared-sketch:retrySave",
    ...request<[tabId: string, sketchId: SharedSketchId], SharedSketchSaveState>([str(), sharedSketchIdCodec]),
  },
  sharedSketchPointer: {
    channel: "shared-sketch:pointer",
    ...notify<[tabId: string, sketchId: SharedSketchId, live: SharedSketchLive | null]>([
      str(),
      sharedSketchIdCodec,
      nullable(sharedSketchLiveCodec),
    ]),
  },
  /** The agent's access to shared sketches. Guests read it; only the host sets it. */
  sharedSketchAgentAccess: {
    channel: "shared-sketch:agentAccess",
    ...request<[tabId: string], CanvasAccessState>([str()]),
  },
  sharedSketchSetAgentAccess: {
    channel: "shared-sketch:setAgentAccess",
    ...request<[tabId: string, level: CanvasAccessLevel, generation: string], CanvasAccessState>([
      str(),
      canvasAccessLevelCodec,
      str(),
    ]),
  },
  onSharedSketchEdited: {
    channel: "shared-sketch:edited",
    ...event<[tabId: string, sketchId: SharedSketchId, event: SharedSketchEvent]>(),
  },
  onSharedSketchList: {
    channel: "shared-sketch:listChanged",
    ...event<[tabId: string]>(),
  },
  onSharedSketchPointer: {
    channel: "shared-sketch:pointerMoved",
    ...event<[tabId: string, sketchId: SharedSketchId, author: DocAuthor, live: SharedSketchLive | null]>(),
  },
  onSharedSketchSave: {
    channel: "shared-sketch:save",
    ...event<[tabId: string, sketchId: SharedSketchId, state: SharedSketchSaveState]>(),
  },
  /** Carries no level, so each client reads what it is allowed to see. */
  onSharedSketchAgentAccess: {
    channel: "shared-sketch:agentAccessChanged",
    ...event<[tabId: string]>(),
  },
  onSharedSketchOpen: {
    channel: "shared-sketch:openRequested",
    ...event<[tabId: string, sketchId: SharedSketchId]>(),
  },
  // ── Solo sketches (You + agent, desktop owner only) ─────────────────────
  soloSketchList: {
    channel: "solo-sketch:list",
    ...request<[tabId: string], SoloSketchListResult>([str()]),
  },
  soloSketchOpen: {
    channel: "solo-sketch:open",
    ...request<[tabId: string, sketchId: SoloSketchId], SoloSketchSnapshot>([str(), soloSketchIdCodec]),
  },
  soloSketchBase: {
    channel: "solo-sketch:base",
    ...request<[tabId: string, sketchId: SoloSketchId], ImageAttachment | null>([str(), soloSketchIdCodec]),
  },
  soloSketchCreate: {
    channel: "solo-sketch:create",
    ...request<
      [tabId: string, doc: SketchDoc, base: ImageAttachment | null, title: string | null],
      SoloSketchSummary
    >([str(), soloSketchDocCodec, nullable(sharedSketchBaseCodec), nullable(sharedSketchTitleCodec)]),
  },
  soloSketchRename: {
    channel: "solo-sketch:rename",
    ...request<[tabId: string, sketchId: SoloSketchId, title: string], void>([
      str(),
      soloSketchIdCodec,
      sharedSketchTitleCodec,
    ]),
  },
  soloSketchRemove: {
    channel: "solo-sketch:remove",
    ...request<[tabId: string, sketchId: SoloSketchId], void>([str(), soloSketchIdCodec]),
  },
  soloSketchRetrySave: {
    channel: "solo-sketch:retrySave",
    ...request<[tabId: string, sketchId: SoloSketchId], SoloSketchSaveState>([str(), soloSketchIdCodec]),
  },
  soloSketchEdit: {
    channel: "solo-sketch:edit",
    ...request<[tabId: string, sketchId: SoloSketchId, edit: SoloSketchOwnerEdit], SoloSketchEditResult>([
      str(),
      soloSketchIdCodec,
      soloSketchOwnerEditCodec,
    ]),
  },
  soloSketchSetAccess: {
    channel: "solo-sketch:setAccess",
    ...request<[tabId: string, level: CanvasAccessLevel, generation: string], CanvasAccessState>([
      str(),
      canvasAccessLevelCodec,
      str(),
    ]),
  },
  onSoloSketchEdited: {
    channel: "solo-sketch:edited",
    ...event<[tabId: string, sketchId: SoloSketchId, event: SoloSketchEvent]>(),
  },
  onSoloSketchList: {
    channel: "solo-sketch:listChanged",
    ...event<[tabId: string]>(),
  },
  onSoloSketchSave: {
    channel: "solo-sketch:save",
    ...event<[tabId: string, sketchId: SoloSketchId, state: SoloSketchSaveState]>(),
  },
  onSoloSketchAccess: {
    channel: "solo-sketch:access",
    ...event<[tabId: string, state: CanvasAccessState]>(),
  },
  onSoloSketchOpen: {
    channel: "solo-sketch:openRequested",
    ...event<[tabId: string, sketchId: SoloSketchId, generation: string]>(),
  },
  // ── Named Membership & Groups (desktop owner only) ──────────────────────
  sharePeopleGetState: {
    channel: "share-people:getState",
    ...request<[], SharePeopleSnapshot>([]),
  },
  sharePeopleSetApprovalDefault: {
    channel: "share-people:setApprovalDefault",
    ...request<[requireApproval: boolean], SharePeopleSnapshot>([bool()]),
  },
  sharePeopleCreatePerson: {
    channel: "share-people:createPerson",
    ...request<[input: SharePersonCreateInput], SharePersonSummary>([sharePersonCreateInputCodec]),
  },
  sharePeopleUpdatePerson: {
    channel: "share-people:updatePerson",
    ...request<[personId: string, patch: SharePersonUpdateInput], SharePersonSummary>([
      str(),
      sharePersonUpdateInputCodec,
    ]),
  },
  sharePeopleDeletePerson: {
    channel: "share-people:deletePerson",
    ...request<[personId: string], void>([str()]),
  },
  sharePeopleSuspendPerson: {
    channel: "share-people:suspendPerson",
    ...request<[personId: string], SharePersonSummary>([str()]),
  },
  sharePeopleRestorePerson: {
    channel: "share-people:restorePerson",
    ...request<[personId: string], SharePersonSummary>([str()]),
  },
  sharePeopleRevokePersonAccess: {
    channel: "share-people:revokePersonAccess",
    ...request<[personId: string], SharePersonSummary>([str()]),
  },
  sharePeopleRotateCredentials: {
    channel: "share-people:rotateCredentials",
    ...request<[personId: string], SharePersonSummary>([str()]),
  },
  sharePeopleIssueInvite: {
    channel: "share-people:issueInvite",
    ...request<
      [personId: string, options?: SharePersonIssueInviteOptions],
      ShareMemberInviteSummary
    >([str(), trailingOptional(sharePersonIssueInviteOptionsCodec)]),
  },
  sharePeopleRevokeInvite: {
    channel: "share-people:revokeInvite",
    ...request<[personId: string], void>([str()]),
  },
  sharePeopleApproveDevice: {
    channel: "share-people:approveDevice",
    ...request<[personId: string, deviceId: string], SharePersonSummary>([str(), str()]),
  },
  sharePeopleDenyDevice: {
    channel: "share-people:denyDevice",
    ...request<[personId: string, deviceId: string], SharePersonSummary>([str(), str()]),
  },
  sharePeopleRevokeDevice: {
    channel: "share-people:revokeDevice",
    ...request<[personId: string, deviceId: string], SharePersonSummary>([str(), str()]),
  },
  sharePeopleSetPersonGrants: {
    channel: "share-people:setPersonGrants",
    ...request<[personId: string, grants: ShareGrantsPatch], SharePersonSummary>([
      str(),
      shareGrantsPatchCodec,
    ]),
  },
  sharePeopleCreateGroup: {
    channel: "share-people:createGroup",
    ...request<[input: ShareGroupCreateInput], ShareGroupSummary>([shareGroupCreateInputCodec]),
  },
  sharePeopleUpdateGroup: {
    channel: "share-people:updateGroup",
    ...request<[groupId: string, patch: ShareGroupUpdateInput], ShareGroupSummary>([
      str(),
      shareGroupUpdateInputCodec,
    ]),
  },
  sharePeopleDeleteGroup: {
    channel: "share-people:deleteGroup",
    ...request<[groupId: string], void>([str()]),
  },
  sharePeopleSetGroupMembers: {
    channel: "share-people:setGroupMembers",
    ...request<[groupId: string, memberPersonIds: string[]], ShareGroupSummary>([
      str(),
      arrayOf(str()),
    ]),
  },
  sharePeopleSetGroupGrants: {
    channel: "share-people:setGroupGrants",
    ...request<[groupId: string, grants: ShareGrantsPatch], ShareGroupSummary>([
      str(),
      shareGrantsPatchCodec,
    ]),
  },
  onSharePeopleState: {
    channel: "share-people:state",
    ...event<[state: SharePeopleSnapshot]>(),
  },
  /** Per-tab Collab state changed; `null` means the tab stopped hosting. */
  onCollabChanged: {
    channel: "collab:changed",
    ...event<[tabId: string, state: CollabTabState | null]>(),
  },
  /** Per-tab worktree setup progress (allowlisted files / async post-create command). */
  onWorktreeSetupState: {
    channel: "worktree:setupState",
    ...event<[tabId: string, state: WorktreeSetupState | null]>(),
  },
  ptyResize: {
    channel: "pty:resize",
    ...notify<[tabId: string, cols: number, rows: number]>([str(), num(), num()]),
  },
  /**
   * Spawns the tab's console-drawer program in `cwd` — the user's login shell
   * ($SHELL -l; COMSPEC on Windows) by default (issue #42), omp's TUI for a
   * handoff (issue #243), or `{ program: "omp-login", providerId }` for a
   * terminal-only provider sign-in (issue #1197; main validates the id against
   * its own login-risk roster before spawning).
   * Replaces any program already running for the tab.
   * Rejects when the program cannot be spawned.
   */
  shellSpawn: {
    channel: "shell:spawn",
    ...request<
      [tabId: string, cwd: string, cols: number, rows: number, program?: ConsoleProgram],
      void
    >([str(), str(), num(), num(), trailingOptional(consoleProgramCodec)]),
  },
  /** Kills the tab's console-drawer shell, suppressing its exit event. */
  shellKill: { channel: "shell:kill", ...notify<[tabId: string]>([str()]) },
  shellWrite: { channel: "shell:write", ...notify<[tabId: string, data: string]>([str(), str()]) },
  shellResize: {
    channel: "shell:resize",
    ...notify<[tabId: string, cols: number, rows: number]>([str(), num(), num()]),
  },
  onShellData: {
    channel: "shell:data",
    ...event<[tabId: string, data: Uint8Array]>(),
  },
  /** Bytes from a fleet terminal this app opened (issue #991); converted from the member's own event. */
  onFleetTerminalData: {
    channel: "fleet:terminalData",
    ...event<[terminalId: string, data: Uint8Array]>(),
  },
  onShellExit: {
    channel: "shell:exit",
    ...event<[tabId: string, exitCode: number]>(),
  },
  /**
   * Creates the tab's browser pane lazily (page + guard) and answers the
   * getSessionCapabilities ladder minus the bridge rungs (#529, #530). The
   * endpoint is never in the result: the owning main arms it inside omp (#532).
   */
  browserPaneEnsure: {
    channel: "browser-pane:ensure",
    ...request<[tabId: string], BrowserPaneEnsureResult>([str()]),
  },
  /** Sink registry (#529): `clientId` as in tabViewed; tabId first so routeByTab applies (#532). */
  browserPaneSubscribe: {
    channel: "browser-pane:subscribe",
    ...notify<[tabId: string, clientId: string, on: boolean]>([str(), str(), bool()]),
  },
  /** CSS px of the local desktop renderer's pane; other views scale (#529, #532). */
  browserPaneResize: {
    channel: "browser-pane:resize",
    ...notify<[tabId: string, width: number, height: number]>([str(), num(), num()]),
  },
  browserPaneInput: {
    channel: "browser-pane:input",
    ...notify<[tabId: string, event: BrowserPaneInputEvent]>([str(), browserPaneInputCodec]),
  },
  browserPaneNavigate: {
    channel: "browser-pane:navigate",
    ...notify<[tabId: string, nav: BrowserPaneNavigate]>([str(), browserPaneNavigateCodec]),
  },
  /** Sets the tab's pane visibility; every viewer of the tab follows (#556). */
  browserPaneSetOpen: {
    channel: "browser-pane:set-open",
    ...notify<[tabId: string, open: boolean]>([str(), bool()]),
  },
  /** Element under a viewport point for the element hand-back (#544); tab-routed. */
  browserPanePick: {
    channel: "browser-pane:pick",
    ...request<[tabId: string, x: number, y: number], BrowserPanePickResult>([str(), num(), num()]),
  },
  /** Clears this host's app-wide browser pane partition (#542); never proxied. */
  browserPaneClearData: {
    channel: "browser-pane:clear-data",
    ...request<[force: boolean], BrowserPaneClearDataResult>([bool()]),
  },
  /** Header (u16 w, h, dsf×100, reserved) + JPEG; lossy — a slow client misses frames, never bytes of pty:data (#529). */
  onBrowserPaneFrame: {
    channel: "browser-pane:frame",
    ...lossyEvent<[tabId: string, frame: Uint8Array]>(),
  },
  onBrowserPaneState: {
    channel: "browser-pane:state",
    ...event<[tabId: string, state: BrowserPaneState]>(),
  },
  /**
   * Opens the tab's device pane entry and answers the bound state plus the
   * host's emulator inventory (#1006); tab-routed.
   */
  devicePaneEnsure: {
    channel: "device-pane:ensure",
    ...request<[tabId: string], DevicePaneEnsureResult>([str()]),
  },
  /** Bind/boot/unbind/power-off/refresh the tab's emulator (#1006); tab-routed. */
  devicePaneAct: {
    channel: "device-pane:act",
    ...request<[tabId: string, action: DevicePaneAction], DevicePaneState>([str(), devicePaneActionCodec]),
  },
  /** Sink registry like browserPaneSubscribe; tabId first so routeByTab applies (#1006). */
  devicePaneSubscribe: {
    channel: "device-pane:subscribe",
    ...notify<[tabId: string, clientId: string, on: boolean]>([str(), str(), bool()]),
  },
  devicePaneInput: {
    channel: "device-pane:input",
    ...notify<[tabId: string, event: DevicePaneInputEvent]>([str(), devicePaneInputCodec]),
  },
  /** Sets the tab's device pane visibility; every viewer of the tab follows (#1006). */
  devicePaneSetOpen: {
    channel: "device-pane:set-open",
    ...notify<[tabId: string, open: boolean]>([str(), bool()]),
  },
  /** Same header + JPEG framing as onBrowserPaneFrame; lossy (#1006). */
  onDevicePaneFrame: {
    channel: "device-pane:frame",
    ...lossyEvent<[tabId: string, frame: Uint8Array]>(),
  },
  onDevicePaneState: {
    channel: "device-pane:state",
    ...event<[tabId: string, state: DevicePaneState]>(),
  },
  rpcSend: { channel: "rpc:send", ...notify<[tabId: string, command: RpcFrame]>([str(), rpcFrameCodec]) },
  /**
   * Reports the tab this renderer currently has in view, or null when none.
   * `clientId` is the renderer's stable report identity so a reload replaces
   * its previous report instead of accumulating. Fire-and-forget: the
   * hibernation guard re-checks report freshness on every quiet-window tick,
   * so a report that goes silent (closed window, dead socket) stops
   * protecting on its own (issue #266).
   */
  tabViewed: { channel: "tab:viewed", ...notify<[clientId: string, tabId: string | null]>([str(), nullable(str())]) },
  /**
   * Reports this renderer's stall auto-continue guard for a tab (issue #271):
   * true when it pauses at its cap, false when it re-arms (user prompt / plan
   * execute) or the tab is erased or re-booted.
   */
  reportStallCap: {
    channel: "stall:cap",
    ...notify<[tabId: string, paused: boolean]>([str(), bool()]),
  },
  onPtyData: { channel: "pty:data", ...event<[tabId: string, data: Uint8Array]>() },
  onPtyExit: {
    channel: "pty:exit",
    ...event<[tabId: string, exitCode: number]>(),
  },
  /** The session's process was intentionally stopped: idle hibernation or an accepted plan handoff (issue #246, #840). */
  onSessionHibernated: {
    channel: "session:hibernated",
    ...event<[tabId: string]>(),
  },
  /** A merged pull request settled these sessions (issue #985): renderers offer Undo. */
  onSessionsAutoSettled: {
    channel: "session:autoSettled",
    ...event<[sessions: AutoSettledSession[]]>(),
  },
  /**
   * A desktop OS notification for this tab was clicked: every renderer
   * resurfaces (or resumes) the session's tab through openSession (issue #271).
   */
  onFocusSession: {
    channel: "session:focus",
    ...event<[tabId: string]>(),
  },
  onRpcFrame: { channel: "rpc:frame", ...event<[tabId: string, frame: RpcFrame]>() },
  /** Synthesized cue to play for a desktop notification just posted. Desktop window only — never relayed to remote web clients. */
  onNotificationCue: { channel: "notification:cue", ...event<[cue: NotificationCue]>() },
  onAgentAlertOpen: { channel: "agents:openAlert", ...event<[itemId: string]>() },
  onStateChanged: { channel: "state:changed", ...event<[state: BackendState]>() },
  /**
   * The project's checkout or branch list moved outside this client (#498): a
   * mutating git call on any transport, or gitdir churn observed by the owner's
   * watcher. instanceId null = this app's project; set = a joined instance's
   * project, re-stamped by the joiner's RemoteInstanceManager.
   */
  onBranchChanged: {
    channel: "branch:changed",
    ...event<[projectCwd: string, instanceId: string | null]>(),
  },
  toggleFavorite: {
    channel: "favorites:toggle",
    ...request<[key: string], void>([str()]),
  },
  /** Current omp binary update state. */
  getOmpUpdateState: { channel: "omp:updateGetState", ...request<[], OmpUpdateState>([]) },
  /** Manual check — surfaces up-to-date/error transiently, bypasses dismissal. */
  checkOmpUpdate: { channel: "omp:updateCheck", ...request<[], OmpUpdateState>([]) },
  /**
   * Starts the opt-in install/update of the managed omp binary. No-op unless
   * an update or install is offered. Progress flows via onOmpUpdateState.
   */
  downloadOmpUpdate: { channel: "omp:updateDownload", ...request<[], void>([]) },
  /**
   * Hides the card. `remember: true` also persists the version so background
   * checks stay quiet for that offer; `false` is a transient hide.
   */
  dismissOmpUpdate: {
    channel: "omp:updateDismiss",
    ...request<[version: string, remember: boolean], void>([str(), bool()]),
  },
  onOmpUpdateState: { channel: "omp:updateState", ...event<[state: OmpUpdateState]>() },
  /** Current omp-ui update state. */
  getAppUpdateState: { channel: "app:updateGetState", ...request<[], AppUpdateState>([]) },
  /** Manual check — surfaces up-to-date/error/disabled transiently. */
  checkAppUpdate: { channel: "app:updateCheck", ...request<[], AppUpdateState>([]) },
  /**
   * Starts the package-appropriate manual action for non-auto-update formats:
   * verified download + system-installer handoff. AppImage/NSIS/macOS-zip
   * staging begins as soon as a check finds an update (issue #99, issue #125).
   */
  downloadAppUpdate: { channel: "app:updateDownload", ...request<[], void>([]) },
  /** Opens the pending release's GitHub page. */
  openAppUpdateReleaseNotes: { channel: "app:updateOpenNotes", ...request<[], void>([]) },
  /** Reveals the downloaded update artifact in its folder. */
  showAppUpdateDownload: { channel: "app:updateShowDownload", ...request<[], void>([]) },
  /**
   * Requests a restart into a staged update. The first call leaves `confirmed`
   * false; `confirmation-required` must be answered in the initiating renderer.
   */
  restartForAppUpdate: {
    channel: "app:updateRestart",
    ...request<[confirmed?: boolean], AppUpdateRestartResult>([trailingOptional(bool())]),
  },
  /** Arms or disarms applying a staged update on the next natural quit. */
  setAppUpdateInstallOnQuit: {
    channel: "app:updateInstallOnQuit",
    ...request<[on: boolean], void>([bool()]),
  },
  /**
   * Hides the card. `remember: true` also persists the version so background
   * checks stay quiet for that release; `false` is a transient hide.
   */
  dismissAppUpdate: {
    channel: "app:updateDismiss",
    ...request<[version: string, remember: boolean], void>([str(), bool()]),
  },
  onAppUpdateState: { channel: "app:updateState", ...event<[state: AppUpdateState]>() },
  /**
   * The GPU process disappeared while windows are open (performance plan
   * Phase 4). Observation, not cause — Electron offers no supported way to
   * restore it in-run, so the honest remedy the UI can offer is a relaunch.
   */
  onGpuProcessCrashed: { channel: "gpu:crashed", ...event<[detail: string]>() },
  /** Embedded remote-access server settings + live status (issue #37). */
  getRemoteState: { channel: "remote:getState", ...request<[], RemoteState>([]) },
  setRemoteEnabled: { channel: "remote:setEnabled", ...request<[on: boolean], void>([bool()]) },
  setRemoteBind: { channel: "remote:setBind", ...request<[bind: RemoteBind], void>([remoteBindCodec]) },
  /** Rejects when the port is not a whole number in 1024–65535. */
  setRemotePort: { channel: "remote:setPort", ...request<[port: number], void>([num()]) },
  /** Switches the embedded remote-access server's TLS mode (off | self-signed | custom). Local only. */
  setRemoteTlsMode: {
    channel: "remote:setTlsMode",
    ...request<[mode: RemoteTlsMode], void>([remoteTlsModeCodec]),
  },
  /** Toggles mDNS LAN advertisement for the embedded remote-access server. Local only. */
  setRemoteAdvertiseLan: {
    channel: "remote:setAdvertiseLan",
    ...request<[on: boolean], void>([bool()]),
  },
  /** Sets or clears the optional Public share URL for Multiplayer links. Local only. */
  setRemotePublicOrigin: {
    channel: "remote:setPublicOrigin",
    ...request<[origin: string], void>([str()]),
  },
  /** Returns Tailscale Serve hint (DNS name + copyable serve command), or null if unavailable. Local only. */
  remoteTailscaleInfo: {
    channel: "remote:tailscaleInfo",
    ...request<[], TailscaleServeInfo | null>([]),
  },
  /** Mints a fresh token and restarts the server, dropping every connected client. */
  regenerateRemoteToken: { channel: "remote:regenerateToken", ...request<[], void>([]) },
  /**
   * Sets the remote sign-in password (stored as a salted scrypt hash) and restarts the server,
   * dropping every connected client. Rejects with the policy message from
   * validateRemotePassword when the password is unacceptable.
   */
  setRemotePassword: { channel: "remote:setPassword", ...request<[password: string], void>([str()]) },
  /** Clears the password; remote access falls back to token-only. Restarts the server. */
  clearRemotePassword: { channel: "remote:clearPassword", ...request<[], void>([]) },
  onRemoteState: { channel: "remote:state", ...event<[state: RemoteState]>() },
  /** Managed HTTPS connectivity for Native Multiplayer (#1935). Desktop-local only. */
  managedShareGetState: {
    channel: "managed-share:getState",
    ...request<[], ManagedShareState>([]),
  },
  managedShareConfigureRelay: {
    channel: "managed-share:configureRelay",
    ...request<[input: ManagedShareRelayConfigureInput], ManagedShareState>([
      managedShareRelayConfigureInputCodec,
    ]),
  },
  managedShareStart: {
    channel: "managed-share:start",
    ...request<[input: ManagedShareStartInput], ManagedShareState>([managedShareStartInputCodec]),
  },
  managedShareStop: {
    channel: "managed-share:stop",
    ...request<[], ManagedShareState>([]),
  },
  managedShareCheckCloudflared: {
    channel: "managed-share:checkCloudflared",
    ...request<[], ManagedShareCloudflaredView>([]),
  },
  managedShareConfigureCloudflaredNamed: {
    channel: "managed-share:configureCloudflaredNamed",
    ...request<[input: ManagedShareCloudflaredNamedConfigureInput], ManagedShareState>([
      managedShareCloudflaredNamedConfigureInputCodec,
    ]),
  },
  managedShareCloudflaredLogin: {
    channel: "managed-share:cloudflaredLogin",
    ...request<[input: ManagedShareCloudflaredLoginInput], ManagedShareState>([
      managedShareCloudflaredLoginInputCodec,
    ]),
  },
  managedShareCloudflaredCancelLogin: {
    channel: "managed-share:cloudflaredCancelLogin",
    ...request<[], ManagedShareState>([]),
  },
  managedShareCloudflaredDisconnect: {
    channel: "managed-share:cloudflaredDisconnect",
    ...request<[input: ManagedShareCloudflaredDisconnectInput], ManagedShareState>([
      managedShareCloudflaredDisconnectInputCodec,
    ]),
  },
  onManagedShareState: {
    channel: "managed-share:state",
    ...event<[state: ManagedShareState]>(),
  },
  /**
   * Webhooks (issue #997, ADR-0075). Host-local like the remote:* channels:
   * never in REMOTE_PROXY_CHANNELS, and the state carries no secret.
   */
  getWebhooksState: { channel: "webhooks:getState", ...request<[], WebhooksState>([]) },
  /** The Accept webhooks master switch; off by default. */
  setWebhooksEnabled: { channel: "webhooks:setEnabled", ...request<[on: boolean], void>([bool()]) },
  /** Mints the id and secret; the reply is the only time the secret is shown. Refused without an OS credential store. */
  createWebhook: {
    channel: "webhooks:create",
    ...request<[input: WebhookInput], WebhookSecretReveal>([webhookInputCodec]),
  },
  updateWebhook: {
    channel: "webhooks:update",
    ...request<[id: string, patch: WebhookPatch], void>([str(), webhookPatchCodec]),
  },
  /** Replaces the secret; the old one stops working at once. */
  rotateWebhookSecret: { channel: "webhooks:rotateSecret", ...request<[id: string], WebhookSecretReveal>([str()]) },
  removeWebhook: { channel: "webhooks:remove", ...request<[id: string], void>([str()]) },
  clearWebhookDeliveries: { channel: "webhooks:clearDeliveries", ...request<[], void>([]) },
  onWebhooksState: { channel: "webhooks:state", ...event<[state: WebhooksState]>() },
  /** Only the owning host may resolve the authenticated actor and authorize the request. */
  getAgents: { channel: "agents:get", ...request<[query: AgentQuery], AgentPage>([agentQueryCodec]) },
  commandAgent: { channel: "agents:command", ...request<[command: Command], Receipt>([agentCommandCodec]) },
  /** Content-free invalidations; clients refetch an authorized page, never relay recursively. */
  onAgentsChanged: { channel: "agents:changed", ...event<[hostId: string, seq: number]>() },
  onRemoteAgentsChanged: { channel: "remote-agents:changed", ...event<[instanceId: string, seq: number]>() },
  /**
   * A session's model staged an agent create proposal (`omp-ui_agents_propose_create`):
   * the owning renderer opens the New agent form prefilled. Local desktop only —
   * never relayed to joined instances or remote web clients.
   */
  onAgentsProposal: { channel: "agents:proposal", ...event<[tabId: string, draft: AgentProposalDraft]>() },
  /** The renderer cleared the staged draft (dialog cancel, consumed, or session exit); main drops its registry entry. */
  agentsProposalConsumed: { channel: "agents:proposalConsumed", ...notify<[tabId: string]>([str()]) },
  /**
   * Routines (ADR-0100, amended §8, issue #1306). Host-owned, proxied to
   * joined instances via REMOTE_PROXY_CHANNELS; never an MCP endpoint verb.
   * Mutations and runs refuse while the target host's Routines gate is off.
   */
  getRoutinesState: { channel: "routines:getState", ...request<[], RoutinesState>([]) },
  createRoutine: { channel: "routines:create", ...request<[input: RoutineInput], RoutineRecord>([routineInputCodec]) },
  updateRoutine: {
    channel: "routines:update",
    ...request<[id: string, patch: RoutinePatch], RoutineRecord>([str(), routinePatchCodec]),
  },
  /** Removes the routine and its history; live runs keep running and survivors lose the marker. */
  removeRoutine: { channel: "routines:remove", ...request<[id: string], { releasedSessions: number }>([str()]) },
  /** Fires once without advancing the schedule; refuses inline when another routine is turning. */
  runRoutineNow: { channel: "routines:runNow", ...request<[id: string], { tabId: string; runId: string }>([str()]) },
  /** Cancels a live Routine run cleanly: marks Stopped by user, skips unstarted post hook, settles session (#1449). */
  stopRoutineRun: { channel: "routines:stopRun", ...request<[tabId: string], boolean>([str()]) },
  /** Attended editor action (#1283): runs one hook command on demand, tails capped, nothing persisted. */
  testRoutineScript: {
    channel: "routines:testScript",
    ...request<[input: RoutineTestScriptRequest], RoutineTestScriptResult>([routineTestScriptRequestCodec]),
  },
  /** The fire-time compiler over the live catalog; zero writes, zero spawns. */
  dryRunRoutine: {
    channel: "routines:dryRun",
    ...request<[req: RoutineDryRunRequest], RoutineDryRunResult>([routineDryRunRequestCodec]),
  },
  listRoutineToolCatalog: {
    channel: "routines:toolCatalog",
    ...request<[projectCwd: string], RoutineCatalogSnapshot>([str()]),
  },
  onRoutinesState: { channel: "routines:state", ...event<[state: RoutinesState]>() },
  /** Joined remote host's routines:state relayed into local sinks (issue #1306); never re-relayed by joiners. */
  onRemoteRoutinesState: {
    channel: "remote-routines:state",
    ...event<[instanceId: string, state: RoutinesState]>(),
  },
  /** OS notification click for a pre-spawn routine failure (#1294): opens Routines and selects the routine. */
  onFocusRoutine: { channel: "routines:focus", ...event<[routineId: string]>() },
  /** Experimental /swarm orchestration (ADR-0103, #1492). Tab-routed to the owning desktop host. */
  startSwarm: {
    channel: "swarm:start",
    ...request<[tabId: string, task: string, opts?: SwarmStartOptions], SwarmSummary>([
      str(),
      str(),
      trailingOptional(swarmStartOptionsCodec),
    ]),
  },
  getSwarm: {
    channel: "swarm:get",
    ...request<[tabId: string], SwarmDetail | null>([str()]),
  },
  listSwarmPosts: {
    channel: "swarm:posts",
    ...request<[tabId: string, afterSeq: number, limit: number], SwarmPostsPage>([str(), num(), num()]),
  },
  setSwarmMemberModel: {
    channel: "swarm:setMemberModel",
    ...request<[tabId: string, memberId: string, model: string, thinkingLevel: string | null], SwarmMember>([
      str(),
      str(),
      str(),
      nullable(str()),
    ]),
  },
  removeSwarmMember: {
    channel: "swarm:removeMember",
    ...request<[tabId: string, memberId: string, forceKeepWorktree?: boolean], SwarmMember>([
      str(),
      str(),
      trailingOptional(bool()),
    ]),
  },
  messageSwarmMember: {
    channel: "swarm:messageMember",
    ...request<[tabId: string, memberId: string, text: string], void>([str(), str(), str()]),
  },
  steerSwarm: {
    channel: "swarm:steer",
    ...request<[tabId: string, to: string, text: string], void>([str(), str(), str()]),
  },
  listSwarmActivity: {
    channel: "swarm:activity",
    ...request<[tabId: string, swarmId: string, afterSeq: number, limit: number], SwarmActivityEntry[]>([
      str(),
      str(),
      num(),
      num(),
    ]),
  },
  stopSwarm: {
    channel: "swarm:stop",
    ...request<[tabId: string], SwarmSummary>([str()]),
  },
  resumeSwarm: {
    channel: "swarm:resume",
    ...request<[tabId: string, opts?: SwarmResumeOptions], SwarmSummary>([
      str(),
      trailingOptional(swarmResumeOptionsCodec),
    ]),
  },
  pauseSwarm: {
    channel: "swarm:pause",
    ...request<[tabId: string], void>([str()]),
  },
  abortSwarmMember: {
    channel: "swarm:abortMember",
    ...request<[tabId: string, memberId: string], void>([str(), str()]),
  },
  unpauseSwarmMember: {
    channel: "swarm:unpauseMember",
    ...request<[tabId: string, memberId: string], void>([str(), str()]),
  },
  swarmWorkerPark: {
    channel: "swarm:workerPark",
    ...request<[tabId: string], boolean>([str()]),
  },
  swarmWorkerResume: {
    channel: "swarm:workerResume",
    ...request<[tabId: string, initialCommands: RpcFrame[]], void>([str(), arrayOf(rpcFrameCodec)]),
  },
  swarmWorkerSend: {
    channel: "swarm:workerSend",
    ...request<[tabId: string, cmd: RpcFrame], boolean>([str(), rpcFrameCodec]),
  },
  swarmWorkerToolReply: {
    channel: "swarm:workerToolReply",
    ...request<[reply: SwarmWorkerToolReplyPayload], void>([swarmWorkerToolReplyCodec]),
  },
  onSwarmWorkerToolCall: {
    channel: "swarm:workerToolCall",
    ...event<[payload: SwarmWorkerToolCallPayload]>(),
  },
  onSwarmEvent: {
    channel: "swarm:event",
    ...event<[payload: SwarmEvent]>(),
  },
  onRemoteSwarmEvent: {
    channel: "remote-swarm:event",
    ...event<[instanceId: string, payload: SwarmEvent]>(),
  },
  /** Experimental linked plan-to-build review loop (issue #1690). start/seeded route by plannerTabId; pause/trigger accept either builderTabId or plannerTabId. */
  startLinkedPlanBuild: {
    channel: "plan-review:start",
    ...request<[plannerTabId: string, req: StartLinkedPlanBuildRequest], StartLinkedPlanBuildResult>([
      str(),
      startLinkedPlanBuildRequestCodec,
    ]),
  },
  notifyLinkedPlanBuilderSeeded: {
    channel: "plan-review:seeded",
    ...request<[plannerTabId: string, builderTabId: string], void>([str(), str()]),
  },
  pausePlanReview: {
    channel: "plan-review:pause",
    ...request<[tabId: string], void>([str()]),
  },
  triggerPlanReview: {
    channel: "plan-review:trigger",
    ...request<[tabId: string], void>([str()]),
  },
  /**
   * MCP endpoint (issue #996, ADR-0080). Host-local like the remote:* channels:
   * never in REMOTE_PROXY_CHANNELS, and the state carries no token.
   */
  getMcpEndpointState: { channel: "mcp-endpoint:getState", ...request<[], McpEndpointState>([]) },
  /** The Accept MCP clients master switch; off by default. */
  setMcpEndpointEnabled: { channel: "mcp-endpoint:setEnabled", ...request<[on: boolean], void>([bool()]) },
  /** Mints the id and token; the reply is the only time the token is shown. */
  createMcpClient: {
    channel: "mcp-endpoint:createClient",
    ...request<[input: McpClientInput], McpTokenReveal>([mcpClientInputCodec]),
  },
  updateMcpClient: {
    channel: "mcp-endpoint:updateClient",
    ...request<[id: string, patch: McpClientPatch], void>([str(), mcpClientPatchCodec]),
  },
  /** Replaces the token; the old one stops working at once. */
  rotateMcpToken: { channel: "mcp-endpoint:rotateToken", ...request<[id: string], McpTokenReveal>([str()]) },
  removeMcpClient: { channel: "mcp-endpoint:removeClient", ...request<[id: string], void>([str()]) },
  clearMcpCalls: { channel: "mcp-endpoint:clearCalls", ...request<[], void>([]) },
  onMcpEndpointState: { channel: "mcp-endpoint:state", ...event<[state: McpEndpointState]>() },
  /** This app's stable identity; a joiner uses it to detect itself and version skew (issue #416). */
  getInstanceIdentity: { channel: "instance:identity", ...request<[], InstanceIdentity>([]) },
  /** Signs in (password) or adopts a token, stores the derived credential, connects. Rejects with a user-facing message. */
  addRemoteInstance: {
    channel: "remote-instance:add",
    ...request<[input: RemoteInstanceInput], void>([remoteInstanceInputCodec]),
  },
  /** Edits nickname/url/secret; a url or secret change reconnects. */
  updateRemoteInstance: {
    channel: "remote-instance:update",
    ...request<[id: string, patch: RemoteInstancePatch], void>([str(), remoteInstancePatchCodec]),
  },
  /** Disconnects and forgets the record and credential. Open tabs of that instance are removed by the renderer on the next state. */
  removeRemoteInstance: { channel: "remote-instance:remove", ...request<[id: string], void>([str()]) },
  /** Resets backoff and dials now; also the retry from needs-sign-in after a secret change. */
  reconnectRemoteInstance: {
    channel: "remote-instance:reconnect",
    ...request<[id: string], void>([str()]),
  },
  /** Re-reads a joined instance's owner state on the live socket; dials now from any other status. */
  refreshRemoteInstanceState: {
    channel: "remote-instance:refreshState",
    ...request<[id: string], void>([str()]),
  },
  /** Probes a remote host's TLS certificate without transmitting credentials. */
  probeRemoteInstanceTls: {
    channel: "remote-instance:probeTls",
    ...request<[url: string], RemoteInstanceTlsProbeResult>([str()]),
  },
  /** Forwards one allowlisted request to the named instance; rejects `unknown instance`, `not joined`, or `channel not proxied`. */
  remoteInstanceRequest: {
    channel: "remote-instance:request",
    ...request<[instanceId: string, channel: string, args: unknown[]], unknown>([
      str(),
      str(),
      arrayOf(any()),
    ]),
  },
  /** Forwards one allowlisted notification; silently dropped when the instance is not joined. */
  remoteInstanceNotify: {
    channel: "remote-instance:notify",
    ...notify<[instanceId: string, channel: string, args: unknown[]]>([str(), str(), arrayOf(any())]),
  },
  /**
   * Manifest for the export dialog: sections, file names, sizes — no contents
   * read beyond stat/git (issue #413).
   */
  previewDiagnosticsBundle: {
    channel: "diagnostics:preview",
    ...request<[], DiagnosticsPreview>([]),
  },
  /** Builds the zip and writes it to destinationPath (absolute) or beside the registry when null. */
  exportDiagnosticsBundle: {
    channel: "diagnostics:export",
    ...request<[req: DiagnosticsExportRequest], DiagnosticsExportResult>([
      diagnosticsExportRequestCodec,
    ]),
  },
  /** Desktop-only: native save dialog; resolves the chosen path or null on cancel. */
  chooseDiagnosticsPath: {
    channel: "diagnostics:choosePath",
    ...request<[basename: string], string | null>([str()]),
  },
  /** Share anonymized (issue #834): shells out to the installed omp's
   * redaction command — omp-ui never re-implements it. Tab-routed: the
   * session file resolves on the owning host. */
  anonymizeSession: {
    channel: "session:anonymize",
    ...request<[tabId: string], AnonymizeSessionResult>([str()]),
  },
  /** The app-wide subscription sign-in flow's phase changes. */
  onProviderOAuthState: { channel: "provider-oauth:state", ...event<[state: ProviderOAuthState]>() },
  /**
   * Begin a session bundle migration (issue #888): shells out to the owning
   * host's omp `session pack` into a 0600 staging dir. Refuses live sessions
   * (omp refuses to pack a transcript another process writes) and rows with no
   * transcript; unarchives an archived one first. Proxied: works toward or
   * from a joined instance.
   */
  packStart: {
    channel: "session:pack-start",
    ...request<[tabId: string], PackStartResult>([str()]),
  },
  /** Base64 of raw bytes `index*CHUNK .. min(size, (index+1)*CHUNK)` of the
   * staged pack; empty string past the end. Proxied. */
  packChunk: {
    channel: "session:pack-chunk",
    ...request<[packId: string, index: number], string>([str(), num()]),
  },
  /** Abandon a pack: shred the staged bundle and remove its dir. Proxied. */
  packAbort: {
    channel: "session:pack-abort",
    ...request<[packId: string], void>([str()]),
  },
  /** Open an ingest transfer on this host: returns the transferId whose
   * append-writer backs `session:ingest-push`. Proxied. */
  ingestStart: {
    channel: "session:ingest-start",
    ...request<[], string>([]),
  },
  /** Append one base64 chunk to an ingest transfer (arrival order is the
   * chunk order; one pusher per transfer). Proxied. */
  ingestPush: {
    channel: "session:ingest-push",
    ...request<[transferId: string, chunkBase64: string], void>([str(), str()]),
  },
  /** Close the bundle, run `omp session unpack --cwd`, relocate the placed
   * transcript into a minted ADR-0003 lineage dir, register the row as owned,
   * and shred the temp bundle. Returns the new row's tabId. Proxied. */
  ingestFinish: {
    channel: "session:ingest-finish",
    ...request<[transferId: string, projectCwd: string], IngestFinishResult>([str(), str()]),
  },
  /** Local main: preview a source host's handoff info through the acting main. */
  handoffPreview: {
    channel: "session:handoffPreview",
    ...request<[req: SessionHandoffPreviewRequest], SessionHandoffInfoOutcome>([
      sessionHandoffPreviewRequestCodec,
    ]),
  },
  /** Local main: move a session to another joined fleet host. */
  continueOnHost: {
    channel: "session:continueOnHost",
    ...request<[req: ContinueOnHostRequest], ContinueOnHostOutcome>([continueOnHostRequestCodec]),
  },
  /** Main → renderer handoff progress for one source tab. */
  onHandoffProgress: { channel: "session:handoffProgress", ...event<[progress: SessionHandoffProgress]>() },
  /** Source host: read handoff metadata and carry fields for one session. Proxied. */
  handoffInfo: {
    channel: "session:handoff-info",
    ...request<[req: SessionHandoffInfoRequest], SessionHandoffInfoOutcome>([sessionHandoffInfoRequestCodec]),
  },
  /** Source host: stop a live eligible session before handoff. Proxied. */
  handoffStop: {
    channel: "session:handoff-stop",
    ...request<[req: SessionHandoffStopRequest], SessionHandoffStopOutcome>([sessionHandoffStopRequestCodec]),
  },
  /** Source host: open a git-bundle pull for a handoff session or base commit. Proxied. */
  handoffGitOpen: {
    channel: "session:handoff-git-open",
    ...request<[req: SessionHandoffGitOpenRequest], SessionHandoffGitOpenOutcome>([
      sessionHandoffGitOpenRequestCodec,
    ]),
  },
  /** Target host: preflight a target checkout and worktree branch. Proxied. */
  handoffPreflight: {
    channel: "session:handoff-preflight",
    ...request<[req: SessionHandoffPreflightRequest], SessionHandoffPreflightOutcome>([
      sessionHandoffPreflightRequestCodec,
    ]),
  },
  /** Target host: best-effort cleanup of handoff sync refs. Proxied. */
  handoffGitCleanup: {
    channel: "session:handoff-git-cleanup",
    ...request<[req: SessionHandoffGitCleanupRequest], void>([sessionHandoffGitCleanupRequestCodec]),
  },
  /** Target host: materialize the worktree and register the target session row. Proxied. */
  handoffFinish: {
    channel: "session:handoff-finish",
    ...request<[req: SessionHandoffFinishRequest], SessionHandoffFinishOutcome>([
      sessionHandoffFinishRequestCodec,
    ]),
  },
  /** Source host: mark a source session row read-only with its move target. Proxied. */
  handoffMarkMoved: {
    channel: "session:handoff-mark-moved",
    ...request<[req: SessionHandoffMarkMovedRequest], SessionHandoffMarkMovedOutcome>([
      sessionHandoffMarkMovedRequestCodec,
    ]),
  },
  /** Abandon an ingest transfer and shred its staged bundle. Proxied. */
  ingestAbort: {
    channel: "session:ingest-abort",
    ...request<[transferId: string], void>([str()]),
  },
  /** Mark a migrated-away source copy stale via `omp session moved --to`, so
   * its next resume forks instead of continuing a diverged transcript. Local
   * main only (the acting app's own rows). */
  markSessionMoved: {
    channel: "session:mark-moved",
    ...request<[tabId: string, toLabel: string], AuthCarryResult>([str(), str()]),
  },
  /** Carry every stored credential FROM this host TO a joined instance:
   * export → proxy `auth:import-bundle` → shred. Credential bytes transit
   * main-to-main only (ADR-0028). Local main only. */
  authCarryToInstance: {
    channel: "auth:carry-to-instance",
    ...request<[instanceId: string], AuthCarryResult>([str()]),
  },
  /** Carry every stored credential FROM a joined instance to this host.
   * Local main only; the bundle rides the proxy response, handled in main. */
  authCarryFromInstance: {
    channel: "auth:carry-from-instance",
    ...request<[instanceId: string], AuthCarryResult>([str()]),
  },
  /** Host-local bundle verb: export via `omp auth export` into a 0600 temp,
   * return base64, shred. Proxied — only ever called from another main. */
  authExportBundle: {
    channel: "auth:export-bundle",
    ...request<[], string>([]),
  },
  /** Host-local bundle verb: write the base64 to a 0600 temp, `omp auth
   * import` (merge-imports, so carries are additive), shred. Proxied. */
  authImportBundle: {
    channel: "auth:import-bundle",
    ...request<[bundleBase64: string], AuthCarryResult>([str()]),
  },
  /** Native save dialog, then export the credential bundle to the chosen path
   * (0600). Cancel reports "cancelled". Local main only; the saved file is
   * the user's own secret copy. */
  authSaveBundle: {
    channel: "auth:save-bundle",
    ...request<[], AuthCarryResult>([]),
  },
  /** Native open dialog for a bundle file, then `omp auth import <path>` on
   * the user's own file (it stays as left). Cancel is a silent ok no-op.
   * The dialog is main's own native surface — the renderer never supplies a
   * path, so this channel imports only what the user just picked (security
   * review, finding 6). Local only. */
  authImportPickedBundle: {
    channel: "auth:import-picked-bundle",
    ...request<[], AuthCarryResult>([]),
  },
  /* --------------------------------------- Customizations Store (#1641) */
  customizationsStatus: {
    channel: "customizations:status",
    ...request<[projectCwd: string | null], CustomizationsStatus>([nullable(str())]),
  },
  customizationsBrowseGithubMcp: {
    channel: "customizations:browseGithubMcp",
    ...request<[req: CustomizationsBrowseGithubMcpRequest], GitHubMcpPage>([
      customizationsBrowseGithubMcpCodec,
    ]),
  },
  customizationsBrowseSkillsSh: {
    channel: "customizations:browseSkillsSh",
    ...request<[req: CustomizationsBrowseSkillsShRequest], SkillsShPage>([
      customizationsBrowseSkillsShCodec,
    ]),
  },
  customizationsPreviewSkillsSh: {
    channel: "customizations:previewSkillsSh",
    ...request<[req: CustomizationsPreviewSkillsShRequest], SkillsShInstallPreview>([
      customizationsPreviewSkillsShCodec,
    ]),
  },
  customizationsReadSkillsShFile: {
    channel: "customizations:readSkillsShFile",
    ...request<[req: CustomizationsReadSkillsShFileRequest], SkillsShFileContent>([
      customizationsReadSkillsShFileCodec,
    ]),
  },
  customizationsBrowseSkillshare: {
    channel: "customizations:browseSkillshare",
    ...request<[req: CustomizationsBrowseSkillshareRequest], SkillshareSearchResult>([
      customizationsBrowseSkillshareCodec,
    ]),
  },
  customizationsDiscoverPlugins: {
    channel: "customizations:discoverPlugins",
    ...request<[req: CustomizationsDiscoverPluginsRequest], OmpPluginCatalogEntry[]>([
      customizationsDiscoverPluginsCodec,
    ]),
  },
  customizationsManageMarketplace: {
    channel: "customizations:manageMarketplace",
    ...request<[req: CustomizationsManageMarketplaceRequest], { ok: boolean; output: string }>([
      customizationsManageMarketplaceCodec,
    ]),
  },
  customizationsInstallMcp: {
    channel: "customizations:installMcp",
    ...request<[req: McpUpsertServerRequest], McpServersResult>([mcpUpsertServerCodec]),
  },
  customizationsRemoveMcp: {
    channel: "customizations:removeMcp",
    ...request<[req: McpRemoveServerRequest], McpServersResult>([mcpRemoveServerCodec]),
  },
  customizationsPluginAction: {
    channel: "customizations:pluginAction",
    ...request<[req: CustomizationsPluginActionRequest], CustomizationsPluginActionResult>([
      customizationsPluginActionCodec,
    ]),
  },
  customizationsInstallSkillsSh: {
    channel: "customizations:installSkillsSh",
    ...request<[req: CustomizationsInstallSkillsShRequest], InstalledLocalSkill>([
      customizationsInstallSkillsShCodec,
    ]),
  },
  customizationsRemoveLocalSkill: {
    channel: "customizations:removeLocalSkill",
    ...request<[req: CustomizationsRemoveLocalSkillRequest], void>([
      customizationsRemoveLocalSkillCodec,
    ]),
  },
  customizationsSkillshareAction: {
    channel: "customizations:skillshareAction",
    ...request<[req: CustomizationsSkillshareActionRequest], CustomizationsSkillshareActionResult>([
      customizationsSkillshareActionCodec,
    ]),
  },
  setCustomizationsSources: {
    channel: "settings:setCustomizationsSources",
    ...request<[sources: CustomizationsSourcePrefs], void>([customizationsSourcePrefsCodec]),
  },
} as const;
export type BackendChannelSpec = typeof BACKEND_CHANNELS;
export type BackendMethodName = keyof BackendChannelSpec;

type ChannelNames = {
  readonly [Method in BackendMethodName]: BackendChannelSpec[Method]["channel"];
};

/** Channel strings keyed by the same public method names as {@link OmpBackend}. */
export const CH = Object.fromEntries(
  Object.entries(BACKEND_CHANNELS).map(([method, descriptor]) => [method, descriptor.channel]),
) as ChannelNames;

/** Wire names of every lossy event; the server consults this, not a channel allowlist. */
export const LOSSY_CHANNELS: ReadonlySet<string> = new Set(
  Object.values(BACKEND_CHANNELS)
    .filter((descriptor) => descriptor.kind === "event" && descriptor.lossy === true)
    .map((descriptor) => descriptor.channel),
);

/** Every pane whose frames ride the lossy transport: subscribe notify ↔ frame event. */
export const PANE_FRAME_CHANNELS = [
  { subscribe: CH.browserPaneSubscribe, frame: CH.onBrowserPaneFrame },
  { subscribe: CH.devicePaneSubscribe, frame: CH.onDevicePaneFrame },
] as const;

const ARG_CODECS_BY_CHANNEL = new Map<string, readonly ArgCodec<unknown>[]>();
for (const descriptor of Object.values(BACKEND_CHANNELS)) {
  if (descriptor.kind !== "event") {
    ARG_CODECS_BY_CHANNEL.set(
      descriptor.channel,
      descriptor.args as readonly ArgCodec<unknown>[],
    );
  }
}

type ClientMethod<Descriptor> = Descriptor extends RequestChannel<infer Args, infer Result>
  ? (...args: Args) => Promise<Result>
  : Descriptor extends NotifyChannel<infer Args>
    ? (...args: Args) => void
    : Descriptor extends EventChannel<infer Args>
      ? (cb: (...args: Args) => void) => void
      : never;

/** Public backend client, derived entirely from {@link BACKEND_CHANNELS}. */
export type OmpBackend = {
  readonly [Method in BackendMethodName]: ClientMethod<BackendChannelSpec[Method]>;
};

export type RequestHandlers = {
  readonly [Method in BackendMethodName as BackendChannelSpec[Method]["kind"] extends "request"
    ? BackendChannelSpec[Method]["channel"]
    : never]: BackendChannelSpec[Method] extends RequestChannel<infer Args, infer Result>
    ? (...args: Args) => Result | Promise<Result>
    : never;
};

type NotifyHandlers = {
  readonly [Method in BackendMethodName as BackendChannelSpec[Method]["kind"] extends "notify"
    ? BackendChannelSpec[Method]["channel"]
    : never]: BackendChannelSpec[Method] extends NotifyChannel<infer Args>
    ? (...args: Args) => void
    : never;
};

/** Complete main-process implementations for request and notify channels; events have no handlers. */
export interface ChannelTable {
  readonly request: RequestHandlers;
  readonly notify: NotifyHandlers;
}

function decodeArgs(
  channel: string,
  args: unknown[],
  codecs: readonly ArgCodec<unknown>[],
): unknown[] {
  if (args.length > codecs.length) {
    throw new Error(`invalid arguments for ${channel}: expected at most ${codecs.length}`);
  }

  const decoded = new Array<unknown>(args.length);
  for (let index = 0; index < codecs.length; index += 1) {
    try {
      const value = codecs[index]!.decode(args[index], `argument ${index}`);
      if (index < args.length) decoded[index] = value;
    } catch (error) {
      const detail = error instanceof Error ? error.message : `argument ${index} is invalid`;
      throw new Error(`invalid arguments for ${channel}: ${detail}`, { cause: error });
    }
  }
  return decoded;
}

/**
 * The single dispatch boundary into a {@link ChannelTable}. Both transports — Electron's
 * ipcMain and the remote ws server — deliver dynamically decoded `unknown[]` argument
 * arrays. This boundary rejects malformed tuples before tuple-checked handlers run.
 *
 * An unknown request channel rejects with a named error; a throwing handler rejects with
 * its own error. The transport decides what a rejection means on the wire.
 */
export function dispatchRequest(
  table: ChannelTable,
  channel: string,
  args: unknown[],
): Promise<unknown> {
  const codecs = ARG_CODECS_BY_CHANNEL.get(channel);
  if (!Object.hasOwn(table.request, channel) || codecs === undefined) {
    return Promise.reject(new Error(`unknown channel ${channel}`));
  }
  const handler = (table.request as unknown as Record<string, (...args: unknown[]) => unknown>)[
    channel
  ]!;
  try {
    const result = Promise.resolve(handler(...decodeArgs(channel, args, codecs)));
    if (!channel.startsWith("artifacts:")) return result;
    return result.catch(error => { throw serializeArtifactFailure(error); });
  } catch (err) {
    return Promise.reject(channel.startsWith("artifacts:") ? serializeArtifactFailure(err,
      err instanceof Error && err.message.startsWith(`invalid arguments for ${channel}:`) ? "unsupported-contract" : "unavailable") : err);
  }
}

/**
 * Fire-and-forget dispatch. Unknown notify channels are ignored — there is no one to tell —
 * and a throwing handler is swallowed: a notify has no reply channel, so the error can only
 * be dropped. Both transports share that policy (issue #301).
 */
export function dispatchNotify(
  table: ChannelTable,
  channel: string,
  args: unknown[],
): void {
  const codecs = ARG_CODECS_BY_CHANNEL.get(channel);
  if (!Object.hasOwn(table.notify, channel) || codecs === undefined) return;
  const handler = (table.notify as unknown as Record<string, (...args: unknown[]) => void>)[
    channel
  ]!;
  try {
    handler(...decodeArgs(channel, args, codecs));
  } catch {
    // No reply channel — malformed input and handler failures are dropped.
  }
}

/** Transport primitives implemented at an IPC or WebSocket boundary. */
export interface BackendTransport {
  request<Args extends unknown[], Result>(channel: string, args: Args): Promise<Result>;
  notify<Args extends unknown[]>(channel: string, args: Args): void;
  on<Args extends unknown[]>(channel: string, cb: (...args: Args) => void): void;
}

type RuntimeMethod = (...args: never[]) => unknown;

/** Builds every backend method from the shared spec and transport primitives. */
export function makeBackendClient(transport: BackendTransport): OmpBackend {
  const client: Record<string, RuntimeMethod> = {};

  for (const [method, descriptor] of Object.entries(BACKEND_CHANNELS)) {
    switch (descriptor.kind) {
      case "request": {
        const artifact = descriptor.channel.startsWith("artifacts:");
        client[method] = (...args) => {
          const result = transport.request<never[], never>(descriptor.channel, args);
          return artifact ? result.catch(error => Promise.reject(artifactFailure(error) ?? error)) : result;
        };
        break;
      }
      case "notify":
        client[method] = (...args) => transport.notify(descriptor.channel, args);
        break;
      case "event":
        client[method] = (...args) => transport.on(descriptor.channel, args[0]);
        break;
    }
  }

  return client as OmpBackend;
}
