// Shared test harness for the store tests (issue #295). This module is the
// only one that imports ../store: the window stub below must land before the
// store module evaluates, and the dynamic import below preserves that
// ordering. Every store test file imports the single `h` namespace and
// nothing else from here — no test file may import ../store directly.
import type { CanvasAccessState } from "@omp-ui/core/canvas-tools";
import type { SharedSketchSummary } from "@omp-ui/core/native-share-sketches";
import type { WebhookSecretReveal, WebhooksState } from "@omp-ui/core/webhook";
import type { SharedDocGrant, SharedDocRevision } from "@omp-ui/core/native-share-docs";
import type {
  SharedArtifactGrant,
  SharedArtifactOwnerGrantEntry,
  SharedArtifactPatchAck,
  SharedArtifactPublishPreview,
  SharedArtifactSnapshot,
  SharedArtifactSyncResult,
} from "@omp-ui/core/native-share-artifacts";
import type { McpEndpointState, McpTokenReveal } from "@omp-ui/core/mcp-endpoint";
import { beforeEach, vi } from "vitest";
import type {
  AppUpdateState,
  BackendState,
  DeleteSessionPreview,
  DeleteSessionResult,
  ExperimentDetail,
  LiveState,
  MergeBackStatus,
  ProjectExperiments,
  PushResult,
  MergeDestination,
  OmpSettingsSnapshot,
  OmpUpdateState,
  ProviderOAuthState,
  RemoteState,
  RunLogResult,
  SessionReference,
  SessionWorktree,
  SwarmActivityEntry,
  SwarmDetail,
  SwarmPostsPage,
  WorktreeReleaseResult,
  WorktreeSyncResult,
  WebSearchProviderSnapshot,
} from "@omp-ui/core/types";
import type {
  SessionCapabilitiesResult,
  SetSessionToolEnabledResult,
} from "@omp-ui/core/capabilities";
import type { LiveAudioLoad, LiveHistoryEntry } from "@omp-ui/core/live-voice";
import type { RoutinePatch, RoutineRecord, RoutinesState } from "@omp-ui/core/routine";
import type { BrowserPaneEnsureResult } from "@omp-ui/core/browser-pane";
import type { DevicePaneEnsureResult, DevicePaneState } from "@omp-ui/core/device-pane";
import { backendState as makeBackendState } from "./fixtures";
import { liveContextAppendEvent, type LiveWireDialect } from "@omp-ui/core/live-voice";
import { setLivePeerFactoryForTests, type LivePeer, type LivePeerEvents, type LivePeerFactory } from "../lib/live-peer";

// --- Live peer fake: node has no WebRTC (ADR-0071) --------------------------

/** One renderer peer the store opened: what it sent and how it was left. */
export interface FakeLivePeer extends LivePeer {
  events: LivePeerEvents;
  sentEvents: object[];
  micEnabled: boolean;
  speakerPaused: boolean;
  closed: boolean;
  answer: string | null;
}
const livePeers: FakeLivePeer[] = [];
/** Records every peer in `livePeers`. A suite that re-evaluates the store
 *  (`vi.resetModules`) installs it on its fresh `lib/live-peer` instance. */
const fakeLivePeerFactory: LivePeerFactory = async (events) => {
  let dialect: LiveWireDialect = events.initialDialect ?? "frameless";
  const peer: FakeLivePeer = {
    events,
    sentEvents: [],
    micEnabled: false,
    speakerPaused: false,
    closed: false,
    answer: null,
    offer: `v=0 fake-offer-${livePeers.length}`,
    get dialect() {
      return dialect;
    },
    setDialect: (next) => {
      dialect = next;
    },
    accept: async (answer) => {
      peer.answer = answer;
    },
    setMicEnabled: (enabled) => {
      peer.micEnabled = enabled;
      peer.speakerPaused = enabled;
    },
    setSpeakerPaused: (paused) => {
      peer.speakerPaused = paused;
    },
    send: (event) => {
      if (peer.closed) return false;
      peer.sentEvents.push(event);
      return true;
    },
    sendContextAppend: (append) => peer.send(liveContextAppendEvent(append, dialect)),
    close: () => {
      peer.closed = true;
    },
  };
  livePeers.push(peer);
  return peer;
};
setLivePeerFactoryForTests(fakeLivePeerFactory);

// --- Bridge mock: store.ts reads window.ompBackend at module load -----------

const sent: Array<{ tabId: string; cmd: Record<string, unknown> }> = [];
let backendState: BackendState = makeBackendState();

const idleAppUpdate: AppUpdateState = {
  status: "idle",
  currentVersion: null,
  latestVersion: null,
  releaseUrl: null,
  releaseName: null,
  format: "unknown",
  progress: null,
  downloadedPath: null,
  installOnQuit: false,
  error: null,
};

const idleOmpUpdate: OmpUpdateState = {
  status: "idle",
  installPath: null,
  installedVersion: null,
  latestVersion: null,
  belowMinimum: false,
  progress: null,
  error: null,
};

const idleRemoteState: RemoteState = {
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

const emptyOmpSettings: OmpSettingsSnapshot = {
  entries: [],
  agentDir: null,
  projectConfigPath: null,
  error: null,
};

/** What an absent omp binary answers with; Providers tests override per case. */
export const emptyWebSearchProviders: WebSearchProviderSnapshot = {
  providers: [],
  discovered: false,
  error: "omp binary not found",
};

// The merge-back reads a healthy repo answers with (issues #385–#388): the
// base resolves to main, main is checked out in the project, the branch is
// ahead and nothing is in flight. Suites override either call per case.
const defaultMergeDestination: MergeDestination = { destination: "main", reason: null };

const defaultMergeBackStatus: MergeBackStatus = {
  destination: "main",
  destinationExists: true,
  destinationCheckout: "project",
  branchExists: true,
  mergeInProgress: false,
  alreadyMerged: false,
  ahead: 1,
  behind: 0,
  worktreeDirty: false,
  // A healthy destination checkout has nothing waiting in its working tree (#1050).
  destinationDirtyFiles: [],
  // The done row's push facts (issue #414): main one commit ahead of origin/main.
  destinationUpstream: "origin/main",
  destinationAhead: 1,
  preview: { kind: "clean" },
};

// init() registers the shell-exit listener once per file and the global
// beforeEach wipes mock.calls, so suites running after it read the callback
// from here instead of re-reading the registration.
let shellExitCb: ((tabId: string, code: number) => void) | null = null;

const mockBackend = {
  getState: vi.fn(async () => backendState),
  handoffPreview: vi.fn(),
  continueOnHost: vi.fn(),
  onHandoffProgress: vi.fn(),
  rpcSend: vi.fn((tabId: string, cmd: Record<string, unknown>) => {
    sent.push({ tabId, cmd });
  }),
  tabViewed: vi.fn(),
  reportStallCap: vi.fn(),
  onRpcFrame: vi.fn(),
  onStateChanged: vi.fn(),
  onSharedDocChanged: vi.fn(),
  onSharedDocPresence: vi.fn(),
  onSharedDocGrants: vi.fn(),
  onSharedDocRevoked: vi.fn(),
  sharedDocList: vi.fn(async (): Promise<SharedDocGrant[]> => []),
  sharedDocOpen: vi.fn<(...args: [string, string]) => Promise<SharedDocRevision | null>>(),
  sharedDocSync: vi.fn(),
  sharedDocApply: vi.fn(),
  sharedDocUndo: vi.fn(),
  sharedDocPresence: vi.fn(),
  sharedDocClearPresence: vi.fn(),
  sharedDocOwnerEdit: vi.fn(),
  sharedDocOwnerGrants: vi.fn(async () => []),
  sharedDocSendToAgent: vi.fn(),
  onSharedSketchEdited: vi.fn(),
  onSharedSketchList: vi.fn(),
  onSharedSketchPointer: vi.fn(),
  onSharedSketchAgentAccess: vi.fn(),
  onSharedSketchOpen: vi.fn(),
  sharedSketchAgentAccess: vi.fn(async (): Promise<CanvasAccessState> => ({
    level: "off",
    effectiveLevel: "off",
    blockedReason: null,
    generation: "none:0",
  })),
  sharedSketchSetAgentAccess: vi.fn(),
  sharedSketchList: vi.fn(async (): Promise<SharedSketchSummary[]> => []),
  sharedSketchOpen: vi.fn(),
  sharedSketchBase: vi.fn(async () => null),
  sharedSketchEdit: vi.fn(),
  sharedSketchCreate: vi.fn(),
  sharedSketchRename: vi.fn(async () => {}),
  sharedSketchRemove: vi.fn(async () => {}),
  sharedSketchPointer: vi.fn(),
  onSoloSketchEdited: vi.fn(),
  onSoloSketchList: vi.fn(),
  onSoloSketchSave: vi.fn(),
  onSoloSketchAccess: vi.fn(),
  onSoloSketchOpen: vi.fn(),
  soloSketchList: vi.fn(async () => ({
    sheets: [],
    access: "off" as const,
    effectiveAccess: "off" as const,
    blockedReason: null,
    generation: "none:0",
  })),
  soloSketchOpen: vi.fn(),
  soloSketchBase: vi.fn(async () => null),
  soloSketchCreate: vi.fn(),
  soloSketchRename: vi.fn(async () => {}),
  soloSketchRemove: vi.fn(async () => {}),
  soloSketchRetrySave: vi.fn(),
  soloSketchEdit: vi.fn(),
  soloSketchSetAccess: vi.fn(async () => ({
    level: "off" as const,
    effectiveLevel: "off" as const,
    blockedReason: null,
    generation: "none:0",
    registered: true,
  })),
  onSharedArtifactChanged: vi.fn(),
  onSharedArtifactGrants: vi.fn(),
  onSharedArtifactRevoked: vi.fn(),
  sharedArtifactList: vi.fn(async (): Promise<SharedArtifactGrant[]> => []),
  sharedArtifactOpen: vi.fn<(...args: [string, string]) => Promise<SharedArtifactSnapshot | null>>(),
  sharedArtifactSync: vi.fn<(...args: [string, string, unknown]) => Promise<SharedArtifactSyncResult>>(),
  sharedArtifactSubscribe: vi.fn(async (...args: [string, string, boolean]) => {
    void args;
    return { ok: true as const };
  }),
  sharedArtifactPatchState: vi.fn<(...args: [string, string, unknown]) => Promise<SharedArtifactPatchAck>>(),
  sharedArtifactPreviewPublish: vi.fn<(...args: [string, string]) => Promise<SharedArtifactPublishPreview>>(),
  sharedArtifactOwnerEdit: vi.fn(async (): Promise<SharedArtifactGrant | null> => null),
  sharedArtifactOwnerGrants: vi.fn(async (): Promise<SharedArtifactOwnerGrantEntry[]> => []),
  onArtifactLibraryChanged: vi.fn(),
  setArtifactLibraryEnabled: vi.fn(async () => {}),
  onBranchChanged: vi.fn(),
  onPtyData: vi.fn(),
  onPtyExit: vi.fn(),
  onSessionHibernated: vi.fn(),
  onSessionsAutoSettled: vi.fn(),
  onFocusSession: vi.fn(),
  onFocusRoutine: vi.fn(),
  onShellData: vi.fn(),
  onFleetTerminalData: vi.fn(),
  onShellExit: vi.fn((cb: (tabId: string, code: number) => void) => {
    shellExitCb = cb;
  }),
  shellSpawn: vi.fn(),
  shellKill: vi.fn(),
  shellWrite: vi.fn(),
  shellResize: vi.fn(),
  addProject: vi.fn(),
  browseDirectories: vi.fn(),
  removeProject: vi.fn(),
  setSessionAdvisor: vi.fn(),
  setSessionModel: vi.fn(async () => {}),
  setSessionAutoTitled: vi.fn(async () => {}),
  // First-title ownership (issue #1090): the shared fake main grants every
  // claim by default; tests that arbitrate override the mock, exactly as they
  // override `rpcSend`-adjacent behaviour elsewhere in this mock.
  claimFirstTitle: vi.fn<(_tabId: string) => Promise<boolean>>(async () => true),
  setSessionSnoozed: vi.fn(async () => {}),
  setSessionPinned: vi.fn(async () => {}),
  setSessionAutoSettleOnMerge: vi.fn(async () => {}),
  refreshPullRequests: vi.fn(async () => {}),
  holdPrompt: vi.fn(async () => {}),
  attachImage: vi.fn(async (_tabId: string, image: { mimeType: string }) =>
    `/tmp/omp-ui-attach/${image.mimeType.slice("image/".length)}-copy`,
  ),
  cancelHeldPrompt: vi.fn(async () => null),
  sendHeldPromptNow: vi.fn(async () => {}),
  setScheduledPrompt: vi.fn(async () => {}),
  clearScheduledPrompt: vi.fn(async () => {}),
  runScheduledPromptNow: vi.fn(async () => {}),
  setAutoSettleMergedPullRequests: vi.fn(async () => {}),
  setSettledRetentionDays: vi.fn(async () => {}),
  setSettledRetentionNoticeSeen: vi.fn(async () => {}),
  setRemoteVsCodeEnabled: vi.fn(async () => {}),
  setDeviceAgentAccess: vi.fn(async () => {}),
  setThemeAgentAccess: vi.fn(async () => {}),
  setIssueAgentAccess: vi.fn(async () => {}),
  setSecretAgentAccess: vi.fn(async () => {}),
  setEditorAllowOutsideProject: vi.fn(async () => {}),
  setGlobalMcpServerEnabled: vi.fn(async () => {}),
  setProjectMcpServerOverride: vi.fn(async () => {}),
  setTelemetryModelsEnabled: vi.fn(async () => {}),
  setTelemetryThemesEnabled: vi.fn(async () => {}),
  setSessionSubagentModels: vi.fn(async () => {}),
  setSessionApprovalMode: vi.fn(async () => {}),
  setSessionServiceTier: vi.fn(async () => {}),
  getProjectApprovalMode: vi.fn(async () => ({ value: undefined, layer: { shape: "absent" as const } })),
  setProjectApprovalMode: vi.fn(async () => {}),
  getProjectSubagentModels: vi.fn(async () => ({ map: {}, layer: { shape: "absent" } })),
  setProjectSubagentModel: vi.fn(async () => {}),
  getProjectMaxConcurrency: vi.fn(async () => ({ value: undefined, layer: { shape: "absent" as const } })),
  setProjectMaxConcurrency: vi.fn(async () => {}),
  refreshAgentRoster: vi.fn(async () => []),
  setSubagentModelInheritByDefault: vi.fn(async () => {}),
  getAdvisorDefaults: vi.fn(async () => ({ enabled: false, model: null })),
  setProjectDefaultModel: vi.fn(async () => {}),
  setProjectDefaultAdvisorModel: vi.fn(async () => {}),
  // Branch naming shares titling's cold-spawn stance: no name unless a case
  // arms one, exactly as a session without a configured provider answers.
  suggestBranchName: vi.fn(async (): Promise<string | null> => null),
  // Boot's optional roster read: a harness tab has no armed bridge unless a
  // case overrides this, exactly as a session without one answers main.
  getSessionCapabilities: vi.fn(
    async (): Promise<SessionCapabilitiesResult> => ({
      status: "bridge-unavailable",
    }),
  ),
  getSessionCouncilStatus: vi.fn(async () => ({ status: "missing-session" as const })),
  // Same shape as an unbound session's answer: a harness tab has no armed
  // tool control unless a case overrides this (issue #379).
  setSessionToolEnabled: vi.fn(
    async (): Promise<SetSessionToolEnabledResult> => ({
      status: "bridge-unavailable",
    }),
  ),
  deleteSideQuestion: vi.fn(async () => true),
  readPlanFile: vi.fn(
    async (_tabId: string, absPath: string): Promise<string | null> =>
      absPath.endsWith(".html") ? "<h1>Plan</h1>" : "# Plan\n\nstep one\n",
  ),
  // #809: honest empty by default — no recordings exist, and a load answers
  // unavailable until a test's own override says otherwise.
  listLiveAudio: vi.fn(async (): Promise<never[]> => []),
  readLiveAudio: vi.fn(async (): Promise<LiveAudioLoad> => ({ status: "unavailable" })),
  // #817: honest empty by default — no persisted history exists until a
  // test's own override says otherwise.
  liveTranscriptAppend: vi.fn(async (): Promise<void> => {}),
  liveTranscriptRead: vi.fn(async (): Promise<LiveHistoryEntry[]> => []),
  listBranches: vi.fn(),
  checkoutBranch: vi.fn(),
  pullBranch: vi.fn(),
  // Push resolves a structured PushResult, so a bare vi.fn() would answer
  // undefined; the neutral default is a no-op up-to-date (issue #414).
  pushBranch: vi.fn(
    async (): Promise<PushResult> => ({ kind: "up-to-date", remote: "origin", upstreamRef: "origin/main" }),
  ),
  pullRequestUrl: vi.fn(async (): Promise<string | null> => null),
  resolveMergeDestination: vi.fn(
    async (): Promise<MergeDestination> => defaultMergeDestination,
  ),
  getMergeBackStatus: vi.fn(
    async (
      _projectCwd: string,
      _branch: string,
      destination: string,
      worktreePath: string | null,
    ): Promise<MergeBackStatus> => ({
      ...defaultMergeBackStatus,
      destination,
      worktreeDirty: worktreePath === null ? null : false,
    }),
  ),
  createBranch: vi.fn(async (): Promise<void> => {}),
  mergeWorktreeBranch: vi.fn(),
  ptyPasteImage: vi.fn(),
  setDefaultMode: vi.fn(),
  setPlanFormat: vi.fn(async () => {}),
  setAdvisorAutoReply: vi.fn(async () => {}),
  setStallAutoContinue: vi.fn(async () => {}),
  setDesktopNotifications: vi.fn(async () => {}),
  setDesktopNotificationSounds: vi.fn(async () => {}),
  setHtmlArtifactScripts: vi.fn(async () => {}),
  setDefaultAdvisor: vi.fn(async () => {}),
  setDefaultAutoThinking: vi.fn(async () => {}),
  setSkipDeleteConfirmation: vi.fn(async () => {}),
  setSkipTerminateConfirmation: vi.fn(async () => {}),
  setGettingStartedSeen: vi.fn(async () => {}),
  spawnSession: vi.fn(),
  fleetSpawnInteractive: vi.fn(),
  hibernatePlanSource: vi.fn(async () => true),
  settleSession: vi.fn(async () => true),
  unsettleSession: vi.fn(async () => {}),
  restartSession: vi.fn(),
  convertToWorktree: vi.fn(async () => {}),
  releaseWorktree: vi.fn(
    async (): Promise<WorktreeReleaseResult> => ({
      worktreePath: "/wt/deadbeef",
      branch: "omp-ui/deadbeef",
      projectCwd: "/p",
      checkoutKept: null,
      branchOutcome: "removed",
      checkoutSwitch: { kind: "none" },
    }),
  ),
  // The finish dialog's two extra worktree ops: syncing reads as a clean
  // merge of the requested source, and a branch rename always lands.
  syncWorktree: vi.fn(
    async (_tabId: string, source: string): Promise<WorktreeSyncResult> => ({
      kind: "merged",
      source,
      files: [],
    }),
  ),
  renameWorktreeBranch: vi.fn(async (): Promise<void> => {}),
  switchMode: vi.fn(),
  deleteSession: vi.fn(async (tabId: string): Promise<DeleteSessionResult> => ({
    deleted: [tabId],
    failed: [],
  })),
  deleteSessionPreview: vi.fn(async (): Promise<DeleteSessionPreview> => ({ descendants: [] })),
  forkSession: vi.fn(),
  sessionReference: vi.fn(async (): Promise<SessionReference | null> => ({
    sessionId: "sess-ref",
    title: "Deploy fix",
    machine: "box",
    path: "/s/lineage/ref.jsonl",
  })),
  anonymizeSession: vi.fn(async (): Promise<{ ok: true; path: string; message: null } | { ok: false; path: null; message: string }> => ({ ok: true, path: "/s/anon", message: null })),
  toggleFavorite: vi.fn(),
  ptyWrite: vi.fn(),
  ptyResize: vi.fn(),
  collabList: vi.fn(async () => []),
  collabShare: vi.fn(async () => {}),
  collabStop: vi.fn(async () => {}),
  collabLink: vi.fn(async () => "https://my.omp.sh/s#k"),
  onCollabChanged: vi.fn(),
  getOmpUpdateState: vi.fn(async () => idleOmpUpdate),
  checkOmpUpdate: vi.fn(),
  downloadOmpUpdate: vi.fn(),
  dismissOmpUpdate: vi.fn(),
  onOmpUpdateState: vi.fn(),
  getAppUpdateState: vi.fn(async () => idleAppUpdate),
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
  // The desktop-notification cue subscription.
  onNotificationCue: vi.fn(() => () => {}),
  setThemeId: vi.fn(async () => {}),
  setThemeMode: vi.fn(async () => {}),
  setLightThemeId: vi.fn(async () => {}),
  setDarkThemeId: vi.fn(async () => {}),
  importVsCodeTheme: vi.fn(async () => ({ ok: false as const, reason: "parse" as const, message: "unmocked" })),
  saveStoredTheme: vi.fn(async () => ({ ok: false as const, reason: "invalid" as const, message: "unmocked" })),
  removeStoredTheme: vi.fn(async () => {}),
  addThemeRepository: vi.fn(async () => ({ ok: false as const, message: "unmocked" })),
  removeThemeRepository: vi.fn(async () => {}),
  browseThemeRepository: vi.fn(async () => ({ ok: false as const, message: "unmocked" })),
  installRepositoryTheme: vi.fn(async () => ({ ok: false as const, reason: "invalid" as const, message: "unmocked" })),
  previewRepositoryThemeBackdrop: vi.fn(async () => ({ ok: false as const, message: "unmocked" })),
  setStoredThemeMotion: vi.fn(async () => {}),
  setOfficialThemes: vi.fn(async () => {}),
  readThemeBackdrop: vi.fn(async () => null),
  setFontFamilyId: vi.fn(async () => {}),
  setTranscriptWidth: vi.fn(async () => {}),
  setTranscriptStyle: vi.fn(async () => {}),
  setGlassChrome: vi.fn(async () => {}),
  setBackdropMotion: vi.fn(async () => {}),
  setKeybindings: vi.fn(async () => {}),
  setAppUpdateCheckOnLaunch: vi.fn(async () => {}),
  setAppUpdateTrain: vi.fn(async () => {}),
  setOmpUpdateCheckOnLaunch: vi.fn(async () => {}),
  setVaultNoteVoice: vi.fn(async () => {}),
  clearDismissedAppUpdate: vi.fn(async () => {}),
  clearDismissedOmpUpdate: vi.fn(async () => {}),
  setWindowChrome: vi.fn(async () => {}),
  readOmpSettings: vi.fn(async () => emptyOmpSettings),
  writeOmpSetting: vi.fn(async () => {}),
  readWebSearchProviders: vi.fn(async () => emptyWebSearchProviders),
  getRemoteState: vi.fn(async () => idleRemoteState),
  setRemoteEnabled: vi.fn(async () => {}),
  setRemoteBind: vi.fn(async () => {}),
  setRemotePort: vi.fn(async () => {}),
  regenerateRemoteToken: vi.fn(async () => {}),
  setRemotePassword: vi.fn(async () => {}),
  clearRemotePassword: vi.fn(async () => {}),
  onRemoteState: vi.fn(),
  getWebhooksState: vi.fn(
    async (): Promise<WebhooksState> => ({
      enabled: false,
      credentialStore: false,
      webhooks: [],
      deliveries: [],
    }),
  ),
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
  onSwarmEvent: vi.fn(),
  onRemoteSwarmEvent: vi.fn(),
  setSwarmDefaultSpendCapUsd: vi.fn(async () => {}),
  pauseSwarm: vi.fn(async () => {}),
  abortSwarmMember: vi.fn(async () => {}),
  unpauseSwarmMember: vi.fn(async () => {}),
  getSwarm: vi.fn<(tabId: string) => Promise<SwarmDetail | null>>(async () => null),
  listSwarmPosts: vi.fn<
    (tabId: string, afterSeq: number, limit: number) => Promise<SwarmPostsPage>
  >(async () => ({ posts: [], hasMore: false, headSeq: 0 })),
  listSwarmActivity: vi.fn<
    (tabId: string, swarmId: string, afterSeq: number, limit: number) => Promise<SwarmActivityEntry[]>
  >(async () => []),
  steerSwarm: vi.fn<(tabId: string, to: string, text: string) => Promise<void>>(async () => {}),
  getRoutinesState: vi.fn(async (): Promise<RoutinesState> => {
    throw new Error("getRoutinesState not mocked");
  }),
  updateRoutine: vi.fn<(id: string, patch: RoutinePatch) => Promise<RoutineRecord>>(async () => {
    throw new Error("updateRoutine not mocked");
  }),
  stopRoutineRun: vi.fn<(tabId: string) => Promise<boolean>>(async () => true),
  getMcpEndpointState: vi.fn(
    async (): Promise<McpEndpointState> => ({ enabled: false, clients: [], calls: [] }),
  ),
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
  readProviderKeys: vi.fn(
    async (): Promise<{
      providers: never[];
      configFileProviders: string[];
      encryptionAvailable: boolean;
      backend: string;
    }> => ({
      providers: [],
      configFileProviders: [],
      encryptionAvailable: true,
      backend: "test_stub",
    }),
  ),
  readProviderOAuth: vi.fn(async (): Promise<never[]> => []),
  startProviderOAuth: vi.fn(async () => {}),
  submitProviderOAuthInput: vi.fn(async () => {}),
  cancelProviderOAuth: vi.fn(async () => {}),
  signOutProviderOAuth: vi.fn(async () => ({ rows: [], remainingSource: null, signOutError: null })),
  // Remote instances (issue #416): the proxy answers nothing until a case
  // arms it, and the four management calls simply resolve.
  addRemoteInstance: vi.fn(async () => {}),
  updateRemoteInstance: vi.fn(async () => {}),
  removeRemoteInstance: vi.fn(async () => {}),
  reconnectRemoteInstance: vi.fn(async () => {}),
  refreshRemoteInstanceState: vi.fn(async () => {}),
  probeRemoteInstanceTls: vi.fn(async () => ({
    origin: "https://127.0.0.1:4677",
    fingerprint: "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    subject: "CN=omp-ui",
    issuer: "CN=omp-ui",
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: "2036-01-01T00:00:00.000Z",
    selfSigned: true,
  })),
  remoteInstanceRequest: vi.fn(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async (instanceId: string, channel: string, args: unknown[]): Promise<unknown> => undefined,
  ),
  remoteInstanceNotify: vi.fn(),
  // Browser pane (issue #519): a harness tab has no live process to serve a
  // page unless a case arms one, exactly as main answers for a dormant tab.
  browserPaneEnsure: vi.fn(
    async (): Promise<BrowserPaneEnsureResult> => ({ status: "not-live" }),
  ),
  browserPaneSubscribe: vi.fn(),
  browserPaneResize: vi.fn(),
  browserPaneInput: vi.fn(),
  browserPaneNavigate: vi.fn(),
  browserPaneSetOpen: vi.fn(),
  onBrowserPaneFrame: vi.fn(),
  onBrowserPaneState: vi.fn(),
  // Device pane (issue #1006): no emulator unless a case arms one.
  devicePaneEnsure: vi.fn(
    async (): Promise<DevicePaneEnsureResult> => ({ status: "not-live" }),
  ),
  devicePaneAct: vi.fn(
    async (): Promise<DevicePaneState> => ({
      serial: null,
      avd: null,
      phase: "unbound",
      agent: "detached",
      error: null,
      open: false,
      display: null,
      bindingId: null,
      geometryRevision: 1,
      rotation: null,
      posture: null,
      hingeAngle: null,
      screen: "unknown",
      inputReady: false,
      capabilities: {
        rotation: { available: false, reason: "No device is bound" },
        postures: { available: false, reason: "No device is bound", supported: [] },
      },
      operation: null,
      actionError: null,
    }),
  ),
  devicePaneSubscribe: vi.fn(),
  devicePaneInput: vi.fn(),
  devicePaneSetOpen: vi.fn(),
  onDevicePaneFrame: vi.fn(),
  onDevicePaneState: vi.fn(),
  // Experiments Lab (issue #559): a harness project has no autoresearch DB
  // unless a case seeds one, exactly as main answers for a fresh git checkout.
  autoresearchOverview: vi.fn(
    async (): Promise<ProjectExperiments> => ({
      projectCwd: "/project",
      repo: "git",
      checkouts: [],
      pendingLaunches: [],
    }),
  ),
  autoresearchExperiment: vi.fn(
    async (): Promise<ExperimentDetail> => ({ record: null, runs: [], error: null }),
  ),
  autoresearchRunLog: vi.fn(async (): Promise<RunLogResult> => ({ kind: "ok", text: "", truncated: false })),
};

// The renderer no longer uses native dialogs (issue #373): a surviving
// alert/confirm call is a regression, so these stubs throw instead of
// recording, and nothing auto-accepts on a test's behalf.
const openedUrls: string[] = [];

/** In-memory localStorage for the node-env store tests: the first-share
 *  privacy flag (lib/share-privacy, issue #679) must behave there exactly
 * as the real storage does in the renderer. */
const storageMap: Record<string, string> = {};
const localStorageStub = {
  getItem: (key: string): string | null => storageMap[key] ?? null,
  setItem: (key: string, value: string): void => {
    storageMap[key] = value;
  },
  removeItem: (key: string): void => {
    delete storageMap[key];
  },
  clear: (): void => {
    for (const key of Object.keys(storageMap)) delete storageMap[key];
  },
};

const windowStub = {
  ompBackend: mockBackend,
  alert: (msg: string): never => {
    throw new Error(`unexpected window.alert: ${msg}`);
  },
  confirm: (msg: string): never => {
    throw new Error(`unexpected window.confirm: ${msg}`);
  },
  // open_url extension requests route through window.open; main's
  // setWindowOpenHandler owns the real policy, the stub just records the ask.
  open: (url?: string | URL): null => {
    openedUrls.push(String(url ?? ""));
    return null;
  },
  // localStorage for the node-environment store tests (issue #679).
  localStorage: localStorageStub,
  get setTimeout() {
    return globalThis.setTimeout;
  },
  get clearTimeout() {
    return globalThis.clearTimeout;
  },
  get setInterval() {
    return globalThis.setInterval;
  },
  get clearInterval() {
    return globalThis.clearInterval;
  },
  // The transcript scheduler (issue #187) coalesces onto rAF in production.
  // Tests commit synchronously by default; batching tests replace this with a
  // capturing stub and run the frame themselves.
  requestAnimationFrame: (cb: FrameRequestCallback): number => {
    cb(0);
    return 0;
  },
  cancelAnimationFrame: (): void => {},
  // init() registers the #968 unload stop; node has no page lifecycle.
  addEventListener: (): void => {},
  removeEventListener: (): void => {},
};
Object.assign(globalThis, { window: windowStub });

// Dynamic import is required: ../backend reads window.ompBackend at module
// load, so the stub above must land before the store module evaluates.
const {
  COMPACTION_USAGE_MAX_ATTEMPTS,
  COMPACTION_USAGE_RETRY_MS,
  COMPACT_SETTLE_DEADLINE_MS,
  deriveSidebarSessionState,
  isLateAckCommand,
  QUEUE_SETTLE_REFRESH_MS,
  registerShellWriter,
  RPC_COMMAND_TIMEOUT_MS,
  RpcCommandTimeoutError,
  STREAM_STALL_THRESHOLD_MS,
  STREAM_STALL_TICK_MS,
  TRANSCRIPT_FLUSH_MS,
  useStore,
} = await import("../store");
const { rpcCommandMachinery } = await import("../store/slices/rpc-command");
const { resetTabRuntimesForTests } = await import("../store/slices/shared");

/** Deterministic event-drain for promise chains (no wall-clock waiting). */
const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const TAB = "tab-test-1";

function stateWithRecord(
  sessionId: string | null,
  live: LiveState = "live",
  worktree: SessionWorktree | null = null,
): BackendState {
  return makeBackendState({
    projects: [
      {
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
        sessions: [
          {
            tabId: TAB,
            sessionId,
            lineageDir: "omp-ui--p--11111111-2222-3333-4444-555555555555",
            projectCwd: "/p",
            launchedAt: "t",
            mode: "rpc-ui",
            worktree,
            planImplementationSource: null, experiment: null, fleet: null,
            agentMode: "build",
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
            settledAtMs: live === "live" ? null : 1_000,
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
            title: "New session",
            status: null,
            live,
            pendingPlan: null,
            planSettle: null,
            streamStalled: false,
          },
        ],
      },
    ],
  });
}

function respond(
  tabId: string,
  cmd: Record<string, unknown>,
  data: unknown,
  success = true,
) {
  useStore.getState().handleRpcFrame(tabId, {
    type: "response",
    id: cmd.id,
    command: cmd.type,
    success,
    // omp answers every successful live_connect with the peer's SDP answer;
    // a test that cares supplies its own.
    ...(!success
      ? { error: String(data) }
      : cmd.type === "live_connect" && typeof data === "object" && data !== null
        ? { data: { sdpAnswer: "v=0 fake-answer", ...data } }
        : { data }),
  });
}

/** Runs bootRpcTab while answering every command it emits, in wave order. */
async function driveBoot(
  tabId: string,
  responses: Record<string, { data?: unknown; success?: boolean }> = {},
): Promise<string[]> {
  const boot = useStore.getState().bootRpcTab(tabId);
  const answered: string[] = [];
  // Commands arrive in waves: subscription/get_state, models/messages, then
  // the fire-and-forget advisor-stat arm.
  for (let wave = 0; wave < 4; wave++) {
    await flushMicrotasks();
    for (const { cmd } of sent.splice(0)) {
      answered.push(
        cmd.type === "prompt" ? String(cmd.message) : String(cmd.type),
      );
      const r = responses[String(cmd.type)] ?? {};
      respond(tabId, cmd, r.data ?? {}, r.success ?? true);
    }
  }
  await boot;
  return answered;
}

beforeEach(() => {
  rpcCommandMachinery.resetForTests();
  resetTabRuntimesForTests();
  sent.length = 0;
  livePeers.length = 0;
  localStorageStub.clear();
  openedUrls.length = 0;
  backendState = makeBackendState();
  useStore.setState({
    state: null,
    tabs: [],
    activeTabId: null,
    restoringTabs: false,
    exited: {},
    hibernated: {},
    liveVoice: {},
    rpc: {},
    // The replay player's one clip (#810): each test starts from boot's null.
    liveReplay: null,
    ptyRedrawRevision: {},
    compactSurface: null,
    compactionSettings: {},
    deleteConfirmation: null,
    bulkDeleteConfirmation: null,
    gettingStartedOpen: false,
    shareConfirmTab: null,
    collab: {},
    shareLiveTab: null,
    shareLiveConfirmTab: null,
    lifecycleConfirmation: null,
    errorNotices: [],
    appUpdate: idleAppUpdate,
    ompUpdate: idleOmpUpdate,
    remote: idleRemoteState,
    webhooks: { enabled: false, credentialStore: false, webhooks: [], deliveries: [] },
    mcpEndpoint: { enabled: false, clients: [], calls: [] },
    providerOAuth: idleProviderOAuth,
    lab: null,
    stats: null,
    fleet: null,
    fleetLastRequests: {},
    experimentDialog: null,
    experiments: {},
  });
  vi.clearAllMocks();
});

// The single entry point for the store tests. `backendState` and
// `shellExitCb` are accessor pairs: the test files reassign them, and the
// mock closures above read the module bindings, not the object's fields.
export const h = {
  useStore,
  COMPACTION_USAGE_MAX_ATTEMPTS,
  COMPACTION_USAGE_RETRY_MS,
  QUEUE_SETTLE_REFRESH_MS,
  COMPACT_SETTLE_DEADLINE_MS,
  RPC_COMMAND_TIMEOUT_MS,
  STREAM_STALL_THRESHOLD_MS,
  STREAM_STALL_TICK_MS,
  TRANSCRIPT_FLUSH_MS,
  RpcCommandTimeoutError,
  deriveSidebarSessionState,
  isLateAckCommand,
  registerShellWriter,
  rpcCommandMachinery,
  sent,
  /** Every renderer live peer the store opened, oldest first (ADR-0071). */
  livePeers,
  fakeLivePeerFactory,
  openedUrls,
  mockBackend,
  windowStub,
  emptyOmpSettings,
  get backendState(): BackendState {
    return backendState;
  },
  set backendState(v: BackendState) {
    backendState = v;
  },
  get shellExitCb() {
    return shellExitCb;
  },
  set shellExitCb(cb: ((tabId: string, code: number) => void) | null) {
    shellExitCb = cb;
  },
  idleAppUpdate,
  idleOmpUpdate,
  idleRemoteState,
  idleProviderOAuth,
  defaultMergeDestination,
  defaultMergeBackStatus,
  TAB,
  stateWithRecord,
  respond,
  driveBoot,
  flushMicrotasks,
  deferred,
  /** The error notices the store recorded, in arrival order (issue #373). */
  errorMessages: () => useStore.getState().errorNotices.map((n) => n.message),
  /** The window stub's storage map: tests seed/read the share-privacy flag. */
  storageMap,
};
