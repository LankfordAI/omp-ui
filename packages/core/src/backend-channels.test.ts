import { describe, expect, expectTypeOf, it } from "vitest";
import {
  BACKEND_CHANNELS,
  CH,
  LOSSY_CHANNELS,
  PANE_FRAME_CHANNELS,
  dispatchNotify,
  dispatchRequest,
  makeBackendClient,
  type BackendChannelSpec,
  type BackendTransport,
  type ChannelTable,
  type NotifyChannel,
  type OmpBackend,
  type RequestChannel,
} from "./backend-channels";
import type { MergeBackStatus, SpawnRequest, StatsOverview, StatsQuery, StatsSyncMode, StatsSyncState } from "./types";
import type { RoutineInput } from "./routine";

type SpecChannel<Kind extends BackendChannelSpec[keyof BackendChannelSpec]["kind"]> = {
  [Method in keyof BackendChannelSpec]: BackendChannelSpec[Method]["kind"] extends Kind
    ? BackendChannelSpec[Method]["channel"]
    : never;
}[keyof BackendChannelSpec];

type InboundMethod = {
  [Method in keyof BackendChannelSpec]: BackendChannelSpec[Method]["kind"] extends
    | "request"
    | "notify"
    ? Method
    : never;
}[keyof BackendChannelSpec];

type MethodArgs<Method extends InboundMethod> = BackendChannelSpec[Method] extends RequestChannel<
  infer Args,
  unknown
>
  ? Args
  : BackendChannelSpec[Method] extends NotifyChannel<infer Args>
    ? Args
    : never;

type RuntimeListener = (...args: never[]) => void;

const spawnRequest: SpawnRequest = {
  origin: "new",
  mode: "rpc-ui",
  projectCwd: "/project",
  advisor: false,
  cols: 120,
  rows: 40,
  worktree: null,
};

const statsQuery: StatsQuery = {
  rangeDays: null,
  projectKey: null,
  provider: null,
  model: null,
  agentType: null,
};

const ROUTINE_INPUT: RoutineInput = {
  name: "Morning overview",
  instructions: "Summarize yesterday's merged pull requests.",
  schedule: { kind: "cron", expr: "0 8 * * 1-5" },
  timeZone: "UTC",
  destination: { projectCwd: "/project", workspace: "worktree" },
  mode: "build",
  model: null,
  thinkingLevel: null,
  spend: { warnUsd: null, maxUsd: null },
  toolPolicy: { allow: ["read"], deny: [], lastReviewedAt: "2026-11-22T00:00:00.000Z", reviewedCatalog: ["read"] },
  scripts: { pre: "", post: "" },
  timeoutMinutes: null,
  notifications: { onStart: false, onComplete: false, onFail: false, onApproval: false, agentMessage: false },
  artifact: null,
  enabled: true,
};

const VALID_ARGS = {
  setArtifactLibraryEnabled: [false],
  artifactList: [{}],
  artifactDescribe: [{artifactId: "10000000-0000-4000-8000-000000000001"}],
  artifactReadPart: [{artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002", dataSnapshotId: "10000000-0000-4000-8000-000000000003", part: "definition", offset: 0, limit: 16384}],
  artifactReadDraftData: [{draftId: "10000000-0000-4000-8000-000000000005"}],
  artifactResolveSource: [{tabId: "tab-1", sessionId: "10000000-0000-4000-8000-000000000004", toolCallId: "native-call", sourceHash: "a".repeat(64)}],
  artifactKeep: [{draftId: "10000000-0000-4000-8000-000000000005", title: "Saved document"}],
  artifactAcceptRevision: [{draftId: "10000000-0000-4000-8000-000000000005", expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002"}],
  artifactReference: [{targetTabId: "tab-1", artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002", dataSnapshotId: "10000000-0000-4000-8000-000000000003", includeData: false}],
  artifactPrepareRefresh: [{targetTabId: "tab-1", artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002", dataSnapshotId: "10000000-0000-4000-8000-000000000003", datasetIds: ["rows"]}],
  artifactApplyCapture: [{captureId: "10000000-0000-4000-8000-000000000006", expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002", expectedDatasetHeads: {rows: "10000000-0000-4000-8000-000000000007"}}],
  artifactDiscardDraft: [{draftId: "10000000-0000-4000-8000-000000000005"}],
  artifactDelete: [{artifactId: "10000000-0000-4000-8000-000000000001", expectedGeneration: 1}],
  artifactRename: [{artifactId: "10000000-0000-4000-8000-000000000001", expectedGeneration: 1, title: "Renamed"}],
  artifactPin: [{artifactId: "10000000-0000-4000-8000-000000000001", expectedGeneration: 1, pinned: true}],
  artifactReadThumbnail: [{artifactId: "10000000-0000-4000-8000-000000000001", dark: true}],
  artifactDiscardCapture: [{captureId: "10000000-0000-4000-8000-000000000006"}],
  artifactDismissRefresh: [{refreshRequestId: "10000000-0000-4000-8000-000000000007"}],
  artifactPrune: [{artifactId: "10000000-0000-4000-8000-000000000001", expectedGeneration: 2, keepRevisions: 5, keepSnapshots: 10}],
  artifactRestoreSnapshot: [{artifactId: "10000000-0000-4000-8000-000000000001", dataSnapshotId: "10000000-0000-4000-8000-000000000003", expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002"}],
  artifactSavePart: [{artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002", dataSnapshotId: "10000000-0000-4000-8000-000000000003", part: "dataset", datasetId: "rows"}],
  artifactExportHtmlSource: [{artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002", theme: { dark: false, tokens: { "--ink": "#fff" } }}],
  artifactExportOpenUiSource: [{artifactId: "10000000-0000-4000-8000-000000000001", codeRevisionId: "10000000-0000-4000-8000-000000000002"}],
  artifactPatchUserState: [{artifactId: "10000000-0000-4000-8000-000000000001", expectedCodeRevisionId: "10000000-0000-4000-8000-000000000002", expectedDataSnapshotId: "10000000-0000-4000-8000-000000000003", expectedStateRevision: 0, set: { filter: "open" }}],
  artifactPatchDraftState: [{draftId: "10000000-0000-4000-8000-000000000004", expectedStateRevision: 0, set: { filter: "open" }}],
  addProject: ["/project"],
  addRemoteInstance: [{ url: "http://127.0.0.1:4678", nickname: "", secret: { kind: "token", value: "tok" } }],
  anonymizeSession: ["tab-1"],
  authCarryFromInstance: ["inst-1"],
  authCarryToInstance: ["inst-1"],
  authExportBundle: [],
  authImportBundle: ["aGVsbG8="],
  authImportPickedBundle: [],
  authSaveBundle: [],
  ingestFinish: ["transfer-1", "/project"],
  ingestPush: ["transfer-1", "aGVsbG8="],
  ingestStart: [],
  ingestAbort: ["transfer-1"],
  handoffPreview: [{ sourceTabId: "tab-1", sourceInstanceId: null }],
  continueOnHost: [{ sourceTabId: "tab-1", sourceInstanceId: null, targetInstanceId: "inst-1", targetProjectCwd: "/project", cloneOnTarget: false }],
  handoffInfo: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, tabId: "tab-1" }],
  handoffStop: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, tabId: "tab-1" }],
  handoffGitOpen: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, tabId: "tab-1", part: "session" }],
  handoffPreflight: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, projectCwd: "/project", branch: null, branchSha: null }],
  handoffGitCleanup: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, projectCwd: "/project", syncIds: ["handoff-x"] }],
  handoffFinish: [{
    requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
    transferId: "transfer-1",
    projectCwd: "/project",
    git: null,
    carry: {
      mode: "rpc-ui", agentMode: "build", compactionMethod: null, approvalMode: null, serviceTier: null,
      model: null, thinkingLevel: null, advisor: false, advisorModel: null, subagentModels: null,
      private: false, autoTitled: false, capabilityOverrides: null, cachedTitle: null,
    },
    movedFrom: { instanceId: null, tabId: "tab-1", label: "This computer", movedAtMs: 1 },
  }],
  handoffMarkMoved: [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, tabId: "tab-1", target: { instanceId: null, tabId: "tab-2", label: "This computer", movedAtMs: 1 } }],
  markSessionMoved: ["tab-1", "work-laptop"],
  packAbort: ["pack-1"],
  packChunk: ["pack-1", 0],
  packStart: ["tab-1"],
  answerPlanReview: ["tab-1", "frame-1", "execute", "0".repeat(64)],
  answerProjectRequest: ["tab-1", "prompt-1", "allow", "/srv/repos"],
  answerSecretRequestNew: ["tab-1", "prompt-1", "s3cret", true],
  answerSecretRequestHeld: ["tab-1", "prompt-1", "allow"],
  revokeSessionSecret: ["tab-1", "api-token"],
  revokeAllSessionSecrets: ["tab-1"],
  autoresearchExperiment: ["/project", null, 1],
  autoresearchOverview: ["/project"],
  autoresearchRunLog: ["/project", "tab-1", 1, 2],
  browseDirectories: ["/project"],
  browserPaneEnsure: ["tab-1"],
  browserPanePick: ["tab-1", 10, 20],
  browserPaneClearData: [false],
  browserPaneInput: ["tab-1", { type: "mouseDown", x: 10, y: 20, button: "left", clickCount: 1 }],
  browserPaneNavigate: ["tab-1", { action: "goto", url: "https://localhost:5173" }],
  browserPaneResize: ["tab-1", 800, 600],
  browserPaneSetOpen: ["tab-1", true],
  browserPaneSubscribe: ["tab-1", "client-1", true],
  devicePaneEnsure: ["tab-1"],
  devicePaneAct: ["tab-1", { action: "bind", serial: "emulator-5554" }],
  devicePaneSubscribe: ["tab-1", "client-1", true],
  devicePaneInput: [
    "tab-1",
    {
      type: "touch",
      bindingId: "123e4567-e89b-42d3-a456-426614174000",
      geometryRevision: 1,
      phase: "down",
      x: 0.5,
      y: 0.25,
      pointer: 0,
    },
  ],
  devicePaneSetOpen: ["tab-1", true],
  cancelProviderOAuth: [],
  checkAppUpdate: [],
  checkOmpUpdate: [],
  checkoutBranch: ["/project", "feature", { create: true }],
  clearDismissedAppUpdate: [],
  clearDismissedOmpUpdate: [],
  clearProviderKey: ["/project", "OPENROUTER_API_KEY"],
  clearRemotePassword: [],
  collabLink: ["tab-1", true],
  collabList: [],
  collabShare: ["tab-1", "full"],
  collabStop: ["tab-1"],
  chooseDiagnosticsPath: ["omp-ui-diagnostics.zip"],
  convertToWorktree: ["tab-1", "feature", null, "TECH-123"],
  deleteSession: ["tab-1", true],
  deleteSessionPreview: ["tab-1"],
  dismissAppUpdate: ["1.2.3", true],
  dismissOmpUpdate: ["1.2.3", false],
  dismissProposedPlan: ["tab-1", "local://auth-plan.html"],
  downloadAppUpdate: [],
  downloadOmpUpdate: [],
  exportDiagnosticsBundle: [{ includeTranscripts: false, destinationPath: null }],
  forkSession: ["tab-1"],
  getAdvisorDefaults: ["/project"],
  getAppUpdateState: [],
  getBranchDiff: ["/project", "main"],
  getBranchDiffStat: ["/project", "main"],
  hostStats: ["/project"],
  getBranchFileLines: ["/project", "src/app.ts", 1, 20],
  getMcpServers: [null],
  getMergeBackStatus: ["/project", "feature", "main", null],
  getOmpUpdateState: [],
  getProjectOpenAvailability: [],
  getProviderOAuthState: [],
  getInstanceIdentity: [],
  getRemoteState: [],
  getScopedCapabilities: [null],
  getSessionCapabilities: ["tab-1"],
  getSessionCouncilStatus: ["tab-1"],
  getState: [],
  hibernatePlanSource: ["source", "implementation"],
  listBranches: ["/project", { fetchUpstream: true }],
  listCompactionMethods: [],
  liveTranscriptAppend: [
    "tab-1",
    "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    { role: "assistant", turn: 2, text: "hi" },
  ],
  liveTranscriptRead: ["tab-1"],
  listLiveAudio: ["tab-1"],
  listProjectFiles: ["/project"],
  readProjectFile: ["/project", "src/app.ts"],
  readProjectFileBytes: ["/project", "assets/hero.png"],
  readLocalFile: ["tab-1", "assets/hero.png"],
  checkLocalFiles: ["tab-1", ["assets/hero.png", "assets/missing.png"]],
  readEvalMedia: ["tab-1", "call-1", "output.png"],
  readOriginalImage: ["tab-1", "call-1", `blob:sha256:${"0".repeat(64)}`],
  readMediaCatalog: ["tab-1"],
  writeProjectFile: ["/project", "src/app.ts", "export const x = 1;\n", 12345],
  checkProjectFiles: ["/project", ["src/app.ts", "README.md"]],
  memoryOverview: ["/project"],
  mergeWorktreeBranch: ["/project", "feature", "main"],
  openAppUpdateReleaseNotes: [],
  openPath: ["/tmp/transcript.html"],
  openProject: ["/project", "files"],
  getRemoteVsCodeTarget: ["inst-1"],
  openRemoteVsCode: ["inst-1", "/srv/app"],
  ptyPasteImage: ["tab-1", { type: "image", data: "base64", mimeType: "image/png" }],
  attachDocument: [
    "tab-1",
    [{ type: "document", name: "spec.pdf", data: "base64", mimeType: "application/pdf" }],
  ],
  attachImage: ["tab-1", { type: "image", data: "base64", mimeType: "image/png" }],
  readDocument: ["tab-1", "/tmp/omp-ui-attach/a.pdf"],
  readSpill: ["tab-1", 7],
  ptyPasteDocument: [
    "tab-1",
    { type: "document", name: "spec.pdf", data: "base64", mimeType: "application/pdf" },
  ],
  ptyResize: ["tab-1", 120, 40],
  ptyWrite: ["tab-1", "input"],
  pullBranch: ["/project"],
  pullRequestUrl: ["/project", "main", "feature/x"],
  pushBranch: ["/project", "feature/x", "origin"],
  previewDiagnosticsBundle: [],
  readOmpSettings: [null],
  readPlanFile: ["tab-1", "/tmp/plan.html"],
  deleteSideQuestion: ["tab-1", "123"],
  readProviderKeys: [null],
  readProviderOAuth: [],
  readJudgeModels: [],
  readTtsModels: [],
  readLiveAudio: ["tab-1", "v1/01890a2b-3c4d-7e5f-8a1b-2c3d4e5f6a7b/3f2504e0-4f89-41d3-9a0c-0305e82c3301/assistant/0"],
  readChatModels: [],
  readModelCompat: ["proxy", "team/model.v2"],
  writeModelCompat: ["proxy", "team/model.v2", false, "rev-1"],
  readModelCatalog: ["tab-1"],
  readAudioDevices: [],
  readSttModels: [],
  readWebSearchProviders: [],
  regenerateRemoteToken: [],
  reconnectRemoteInstance: ["inst-1"],
  refreshRemoteInstanceState: ["inst-1"],
  probeRemoteInstanceTls: ["https://box-a:4677"],
  releaseWorktree: ["tab-1", { keepBranch: false, mergedInto: null }],
  resolveMergeDestination: ["/project", "main"],
  createBranch: ["/project", "release/x", "main"],
  syncWorktree: ["tab-1", "main"],
  listDiscardedChanges: ["tab-1"],
  applyDiscardedChange: ["tab-1", "05c606e1bdef56eceebf2417f7d84396453eacf5"],
  renameWorktreeBranch: ["tab-1", "feat/renamed"],
  removeProject: ["/project"],
  removeRemoteInstance: ["inst-1"],
  remoteInstanceNotify: ["inst-1", "pty:write", ["tab-1", "x"]],
  remoteInstanceRequest: ["inst-1", "state:get", []],
  reportStallCap: ["tab-1", true],
  resolveFileMentions: ["/project", "@file"],
  restartForAppUpdate: [false],
  reserveCheckout: ["tab-1"],
  restartSession: ["tab-1"],
  rpcSend: ["tab-1", { type: "prompt", custom: undefined }],
  setAdvisorAutoReply: [true],
  setAppUpdateCheckOnLaunch: [true],
  setAppUpdateTrain: ["nightly"],
  setAppUpdateInstallOnQuit: [false],
  setDefaultAdvisor: [true],
  setDefaultAgentMode: ["build"],
  setWorkspacePolicy: ["worktree"],
  setProjectWorkspacePolicy: ["/project", "checkout"],
  setDefaultAutoThinking: [true],
  setDefaultCompactionMethod: [null],
  setProjectLastFinishOutcome: ["/project", "keep"],
  setProjectWorktreeSetup: [
    "/project",
    { copyPaths: [".env"], copyMode: "copy", postCreateCommand: "npm ci" },
  ],
  setProjectSwarmModels: [
    "/project",
    { coordinator: null, worker: "anthropic/claude-sonnet-4:medium", verifier: null },
  ],
  setDefaultMode: ["rpc-ui"],
  setDesktopNotifications: [true],
  setDesktopNotificationSounds: [true],
  setHtmlArtifactScripts: [true],
  setExperimentsEnabled: [true],
  setAutoresearchEnabled: [true],
  setCouncilEnabled: [true],
  setRemoteVsCodeEnabled: [true],
  setDeviceAgentAccess: [true],
  setTelemetryModelsEnabled: [false],
  setTelemetryThemesEnabled: [true],
  setAutoSettleMergedPullRequests: [false],
  setFontFamilyId: ["mono"],
  setGettingStartedSeen: [true],
  setGlassChrome: ["subtle"],
  setKeybindings: [{ toggleConsole: "mod+shift+j" }],
  setThemeMode: ["system"],
  setLightThemeId: ["light"],
  setDarkThemeId: ["graphite"],
  importVsCodeTheme: [[{ name: "theme.json", text: "{}" }]],
  saveStoredTheme: [{ label: "My theme", seeds: { canvas: "#1a1b26" }, backdrop: null }],
  removeStoredTheme: ["custom-x-abcdef"],
  readThemeBackdrop: ["a".repeat(64)],
  addThemeRepository: ["owner/repo"],
  removeThemeRepository: ["owner/repo"],
  browseThemeRepository: ["owner/repo", false],
  installRepositoryTheme: [{ repository: "owner/repo", commit: "a".repeat(40), path: "themes/dusk.json" }],
  previewRepositoryThemeBackdrop: [{ repository: "owner/repo", commit: "a".repeat(40), path: "themes/dusk.json" }],
  setStoredThemeMotion: ["custom-x-abcdef", true],
  setOfficialThemes: [true],
  setBackdropMotion: [false],
  setThemeAgentAccess: [true],
  setIssueAgentAccess: [true],
  setSecretAgentAccess: [true],
  setEditorAllowOutsideProject: [true],
  setHibernateIdleMinutes: [30],
  setMcpServerEnabled: [{ projectCwd: null, name: "github", enabled: true }],
  setGlobalMcpServerEnabled: ["github", false],
  setProjectMcpServerOverride: ["/project", "github", "disabled"],
  setOmpAutoUpgrade: [true],
  setOmpUpdateCheckOnLaunch: [true],
  setPlanFormat: ["html"],
  setProjectBrowserClock: ["/project", true],
  setProjectKnowledgeHome: ["/project", { home: "vault", vault: "Vault" }],
  setProjectIcon: ["/project", { kind: "custom", data: "iVBORw0KGgo=" }],
  setProjectDefaultAdvisorModel: ["/project", null],
  setProjectDefaultModel: ["/project", null],
  getProjectSubagentModels: ["/project"],
  getProjectMaxConcurrency: ["/project"],
  getProjectSpendCaps: ["/project"],
  getProjectApprovalMode: ["/project"],
  setProviderKey: ["/project", "OPENROUTER_API_KEY", "key"],
  setRemoteBind: ["localhost"],
  setRemoteEnabled: [true],
  setRemotePassword: ["password"],
  setRemotePort: [8080],
  setRemoteTlsMode: ["self-signed"],
  setRemoteAdvertiseLan: [true],
  setRemotePublicOrigin: ["https://omp.example.com"],
  managedShareGetState: [],
  managedShareConfigureRelay: [{ url: "https://share.example.com", routingMode: "single-host" }],
  managedShareStart: [{ provider: "relay", disclosureAccepted: true }],
  managedShareStop: [],
  managedShareCheckCloudflared: [],
  managedShareConfigureCloudflaredNamed: [{ hostname: "share.example.com", overwriteDns: false }],
  managedShareCloudflaredLogin: [{ allowBinaryDownload: false }],
  managedShareCloudflaredCancelLogin: [],
  managedShareCloudflaredDisconnect: [{ scope: "tunnel" }],
  remoteTailscaleInfo: [],
  fleetDiscoverPeers: [],
  setSwarmDefaultSpendCapUsd: [12.5],
  pauseSwarm: ["tab-1"],
  abortSwarmMember: ["tab-1", "member-1"],
  unpauseSwarmMember: ["tab-1", "member-1"],
  swarmWorkerPark: ["tab-1"],
  swarmWorkerResume: ["tab-1", [{ type: "prompt", message: "wake" }]],
  swarmWorkerSend: ["tab-1", { type: "prompt", message: "wake" }],
  swarmWorkerToolReply: [{ callId: "call-1", result: { ok: true, text: "posted #3" } }],
  setPlanReviewLoopMode: ["manual"],
  setPlanReviewLoopMaxExchanges: [5],
  startLinkedPlanBuild: [
    "tab-1",
    {
      planImplementationSource: {
        sourceTabId: "tab-1",
        planFilePath: "local://feature-plan.html",
        planTitle: "Feature Plan",
      },
      advisor: false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      worktreeMint: null,
    },
  ],
  notifyLinkedPlanBuilderSeeded: ["tab-1", "tab-2"],
  pausePlanReview: ["tab-1"],
  triggerPlanReview: ["tab-1"],
  getWebhooksState: [],
  setWebhooksEnabled: [true],
  createWebhook: [
    {
      name: "Deploys",
      machineKey: "local",
      projectCwd: "/project",
      template: "Investigate the failed deploy.",
      mode: "plan",
      workspace: "worktree",
      auth: "hmac",
      enabled: true,
      ratePerHour: 6,
    },
  ],
  updateWebhook: ["hook-1", { enabled: false }],
  rotateWebhookSecret: ["hook-1"],
  removeWebhook: ["hook-1"],
  clearWebhookDeliveries: [],
  getMcpEndpointState: [],
  setMcpEndpointEnabled: [true],
  createMcpClient: [{ name: "Claude Desktop", scope: "read", enabled: true, ratePerHour: 6 }],
  updateMcpClient: ["client-1", { scope: "send" }],
  rotateMcpToken: ["client-1"],
  removeMcpClient: ["client-1"],
  clearMcpCalls: [],
  setScopedCapability: [{ scopeCwd: null, kind: "tool", tool: "bash", enabled: true }],
  getChatToolOverrides: [],
  setChatToolOverride: [{ tool: "bash", enabled: false }],
  clearChatToolOverride: [{ tool: "checkpoint" }],
  getWatchdogRoster: [null],
  getCouncilRoster: [null],
  setCouncilRoster: [
    {
      scopeCwd: null,
      scope: "user",
      document: {
        instructions: null,
        members: [{ name: "a", model: "p/m", instructions: null, enabled: true }],
        trial: { name: "", model: "p/new", instructions: null, enabled: true },
      },
    },
  ],
  setWatchdogRoster: [
    {
      scopeCwd: null,
      scope: "user",
      baseHash: null,
      document: { instructions: null, maxNotesPerUpdate: null, advisors: [] },
    },
  ],
  setSessionAdvisor: ["tab-1", true, null],
  setSessionApprovalMode: ["tab-1", null],
  setSessionModel: ["tab-1", null, null],
  setSessionAutoTitled: ["tab-1", true],
  claimFirstTitle: ["tab-1"],
  setSessionSnoozed: ["tab-1", true],
  setSessionPinned: ["tab-1", true],
  setSessionAutoSettleOnMerge: ["tab-1", null],
  refreshPullRequests: ["tab-1"],
  holdPrompt: ["tab-1", { text: "next", preview: "next", images: [], documents: [], resetAtMs: 1_800_000_000_000 }],
  cancelHeldPrompt: ["tab-1"],
  sendHeldPromptNow: ["tab-1"],
  setScheduledPrompt: ["tab-1", { text: "audit deps", schedule: { kind: "cron", expr: "0 3 * * *" }, timeZone: "UTC" }],
  clearScheduledPrompt: ["tab-1"],
  runScheduledPromptNow: ["tab-1"],
  setSessionServiceTier: ["tab-1", null],
  settleSession: ["tab-1"],
  unsettleSession: ["tab-1"],
  setSkipDeleteConfirmation: [true],
  setSkipTerminateConfirmation: [true],
  setSttModel: [null],
  setAudioDevice: ["input", null],
  setStallAutoContinue: [true],
  setStreamStallAbortSeconds: [45],
  setThemeId: ["dark"],
  setTranscriptWidth: ["wide"],
  setTranscriptStyle: ["clean"],
  setVoiceInputEnabled: [true],
  setWindowChrome: ["#000", "#fff"],
  shellKill: ["tab-1"],
  shellResize: ["tab-1", 120, 40],
  shellSpawn: ["tab-1", "/project", 120, 40, "shell"],
  shellWrite: ["tab-1", "input"],
  showAppUpdateDownload: [],
  showPathInFolder: ["/tmp/file"],
  signOutProviderOAuth: ["openai-codex", 11],
  spawnSession: [spawnRequest],
  sessionReference: ["tab-1"],
  setSessionToolEnabled: ["tab-1", "proc-1", "sess-1", "web search", true],
  setSessionCapabilityOverrides: ["tab-1", { mcpServers: { atlas: false }, skills: { deploy: true } }],
  startProviderOAuth: ["openai-codex"],
  statsOverview: [statsQuery],
  statsSync: ["if-stale"],
  statsSyncStatus: [],
  suggestBranchName: ["/project", "plan"],
  refreshAgentRoster: [],
  setProjectSubagentModel: ["/project", "scout", null],
  setProjectMaxConcurrency: ["/project", 8],
  setProjectSpendCap: ["/project", "maxCost", 2.5],
  setProjectApprovalMode: ["/project", "write"],
  setSessionSubagentModels: ["tab-1", null],
  setSubagentModelInheritByDefault: [true],
  switchMode: ["tab-1", "pty"],
  submitProviderOAuthInput: ["https://chatgpt.com/…"],
  tabViewed: ["client-1", null],
  transcribeAudio: [{ audioBase64: "AUIATABc", language: null }],
  toggleFavorite: ["model"],
  updateRemoteInstance: ["inst-1", { nickname: "box" }],
  writeOmpSetting: ["theme", { custom: true }],
  resetOmpSetting: ["session.maxCost"],
  checkPython: [],
  detectVaults: [],
  addVault: ["/vault"],
  importVaults: [["d54189eae5e5b8ef"]],
  removeVault: ["Vault"],
  setDefaultWriteVault: ["Vault"],
  setVaultHomeFolder: ["Vault", "omp-ui/"],
  setVaultWritesOutsideHome: ["Vault", true],
  setVaultNoteVoice: ["assistant"],
  openVault: ["Vault", null],
  vaultNames: [],
  fleetHostReport: [],
  fleetSessionSummary: ["tab-1"],
  fleetMachines: [],
  fleetDispatch: [
    {
      targets: { kind: "auto", reference: { machineKey: "local", projectCwd: "/project" }, count: 2 },
      prompt: "Fix the login bug.",
      title: null,
      workspace: "worktree",
      planMode: false,
    },
  ],
  fleetSpawnInteractive: [
    {
      machineKey: "remote-1",
      projectCwd: "/project",
      remoteProjectCwd: null,
      mode: "rpc-ui",
      cols: 80,
      rows: 24,
      worktree: null,
      syncBase: "commit",
    },
  ],
  fleetDismissPending: ["dispatch-1"],
  setFleetPlacement: ["local", "less"],
  setRenderUiAgentAccess: [true],
  setRenderHtmlAgentAccess: [true],
  setSessionToolsAgentAccess: [true],
  setProjectToolsAgentAccess: [true],
  setProjectHostToolOverride: ["/project", "renderUi", "disabled"],
  setChatHostToolOverride: ["sessionTools", "disabled"],
  setFleetAgentHostTools: [true],
  fleetExec: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      command: "git status",
      cwd: null,
      timeoutMs: null,
    },
  ],
  fleetProjectManage: [
    { requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, verb: "clone", repositoryUrl: "https://github.com/owner/repo.git" },
  ],
  fleetPickProjectRoot: [],
  fleetGrantRung: [{ instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }],
  fleetGrantRaise: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      targetRung: "full",
      credential: "token-value",
    },
  ],
  fleetPeerCreateInvite: [600_000],
  fleetPeerRevoke: ["peer-id-12345678901234"],
  fleetAcceptReturnInvite: ["return-invite-1"],
  fleetDismissReturnInvite: ["return-invite-1"],
  fleetAudit: [],
  fleetExecDetach: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      command: "dnf -y install ripgrep",
      cwd: null,
      timeoutMs: null,
    },
  ],
  fleetExecPoll: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      execId: "exec-1",
      waitMs: 25_000,
      cancel: false,
    },
  ],
  fleetSend: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      dispatchId: "dispatch-1",
      message: "keep going",
      mode: "queue",
    },
  ],
  fleetFinish: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      dispatchId: "dispatch-1",
      landedOn: "feature/x",
    },
  ],
  fleetStop: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "mcp", sourceTabId: "client-1" },
      dispatchId: "dispatch-1",
    },
  ],
  fleetSettle: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "mcp", sourceTabId: "client-1" },
      dispatchId: "dispatch-1",
    },
  ],
  fleetProviderKeys: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      keys: [{ envName: "ANTHROPIC_API_KEY", value: "sk-test" }],
    },
  ],
  fleetRolloutProviderKeys: ["member-1", ["ANTHROPIC_API_KEY"]],
  fleetProjectFiles: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      path: "/srv/projects/app",
      files: [{ path: "config/local.json", data: "e30=", executable: false }],
    },
  ],
  fleetProjectCopyPreview: ["/project"],
  fleetCopyProject: ["member-1", "/project", [".env"]],
  fleetUpdateMachine: ["member-1", { target: "app", action: "check", version: null, allowLiveSessions: false }],
  fleetUpdateAll: [],
  fleetUpdateAllStatus: [],
  fleetUpdateMember: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      target: "omp",
      action: "stage",
      version: "18.13.1",
      allowLiveSessions: false,
    },
  ],
  fleetUpdatePoll: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" },
      jobId: "job-1",
      waitMs: 25_000,
    },
  ],
  fleetTerminalOpen: [
    { requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, terminalId: "term-1", cols: 80, rows: 24 },
  ],
  fleetTerminalRenew: [
    { requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, terminalIds: ["term-1"] },
  ],
  fleetTerminalEnd: [
    { requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, terminalId: "term-1" },
  ],
  fleetTerminalWrite: ["instance-1", "term-1", "ls\r"],
  fleetTerminalSize: ["instance-1", "term-1", 100, 30],
  fleetTerminalStart: ["member-1", 80, 24],
  fleetTerminalClose: ["term-1"],
  fleetTerminalInput: ["term-1", "ls\r"],
  fleetTerminalResize: ["term-1", 100, 30],
  fleetGitHasCommit: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      projectCwd: "/srv/app",
      sha: "a".repeat(40),
    },
  ],
  fleetGitBundlePushStart: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      projectCwd: "/srv/app",
      syncId: "sync-1",
      totalBytes: 4096,
    },
  ],
  fleetGitBundlePushChunk: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      transferId: "transfer-1",
      seq: 0,
      data: "aGVsbG8=",
    },
  ],
  fleetGitBundlePushFinish: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      transferId: "transfer-1",
    },
  ],
  fleetGitBundlePullStart: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      worktreePath: "/srv/worktrees/app-1",
      baseRef: "main",
      branch: "feature/work",
      includeDirty: false,
    },
  ],
  fleetGitBundlePullChunk: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      transferId: "transfer-1",
    },
  ],
  fleetGitBundlePullAbort: [
    {
      requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
      transferId: "transfer-1",
    },
  ],
  fleetPullBranch: ["tab-1", "fleet/studio/feat", { includeDirty: true }],
  setFleetProjectRoots: [["/srv/repos"]],
  setFleetMachineTags: [["gpu-box", "build"]],
  setRoutinesEnabled: [true],
  setPersistentAgentsEnabled: [true],
  setNativeSharingEnabled: [true],
  nativeShareCreate: ["tab", "viewer", 3600000, { label: "Review", maxUses: 5 }],
  nativeShareCreateProject: ["/proj", null, "viewer", 3600000, { label: "Team", maxUses: 5 }],
  nativeShareStopProject: ["/proj", null],
  nativeShareListProjects: [],
  sharePeopleGetState: [],
  sharePeopleSetApprovalDefault: [true],
  sharePeopleCreatePerson: [{ displayName: "Alex Morgan" }],
  sharePeopleUpdatePerson: ["per_1", { displayName: "Alex M." }],
  sharePeopleDeletePerson: ["per_1"],
  sharePeopleSuspendPerson: ["per_1"],
  sharePeopleRestorePerson: ["per_1"],
  sharePeopleRevokePersonAccess: ["per_1"],
  sharePeopleRotateCredentials: ["per_1"],
  sharePeopleIssueInvite: ["per_1", { ttlMs: 900_000, requireApproval: false }],
  sharePeopleRevokeInvite: ["per_1"],
  sharePeopleApproveDevice: ["per_1", "dev_1"],
  sharePeopleDenyDevice: ["per_1", "dev_1"],
  sharePeopleRevokeDevice: ["per_1", "dev_1"],
  sharePeopleSetPersonGrants: ["per_1", { projectGrants: [], sessionGrants: [], sessionRestrictions: [] }],
  sharePeopleCreateGroup: [{ name: "Engineering" }],
  sharePeopleUpdateGroup: ["grp_1", { name: "Eng" }],
  sharePeopleDeleteGroup: ["grp_1"],
  sharePeopleSetGroupMembers: ["grp_1", ["per_1"]],
  sharePeopleSetGroupGrants: ["grp_1", { projectGrants: [], sessionGrants: [], sessionRestrictions: [] }],
  nativeShareSendChat: ["tab", "hello"],
  nativeShareGetChat: ["tab"],
  nativeShareGetReview: ["tab"],
  nativeShareEditReview: ["tab", {
    kind: "reply", epoch: "01234567-89ab-4cde-8123-456789abcdef", opId: "11234567-89ab-4cde-8123-456789abcdef",
    threadId: "21234567-89ab-4cde-8123-456789abcdef", text: "Use the old value",
  }],
  resolveReviewSources: ["tab", []],
  nativeShareGetQueueOwners: ["tab"],
  nativeShareAbort: ["tab"],
  nativeShareStartSession: ["proj_handle"],
  nativeShareResumeSession: ["tab"],
  parkRevokedResume: ["tab"],
  nativeShareUploadAttachment: [
    "tab",
    { kind: "file", name: "notes.txt", mimeType: "text/plain", dataBase64: "aGVsbG8=" },
  ],
  nativeShareDiff: ["tab"],
  nativeShareDiffStat: ["tab"],
  nativeShareDiffFileLines: ["tab", "src/a.ts", 1, 10],
  nativeShareReadFile: ["tab", "src/a.ts"],
  nativeShareReadFileBytes: ["tab", "img.png"],
  nativeShareCheckFiles: ["tab", ["src/a.ts"]],
  nativeShareListFiles: ["tab"],
  nativeShareRevokeLink: ["share-1", false],
  nativeShareSetGuestRole: ["guest", "participant"],
  nativeShareStop: ["tab"],
  nativeShareKick: ["guest"],
  nativeShareList: [],
  nativeShareInventory: [],
  nativeShareRetrySaves: [],
  nativeSharePurge: ["rev-1"],
  getAgents: [{ page: "roster", limit: 50 }],
  commandAgent: [{
    requestId: "ab213a0a-0efc-4731-acf0-445da50dbad4", target: null, expectedRevision: 0, intent: { kind: "stopAll" },
  }],
  setRoutineSpendDefaults: [{ warnUsd: 2, maxUsd: 5 }],
  getRoutinesState: [],
  createRoutine: [ROUTINE_INPUT],
  updateRoutine: ["AAAAAAAAAAAAAAAAAAAAAA", { enabled: false }],
  removeRoutine: ["AAAAAAAAAAAAAAAAAAAAAA"],
  runRoutineNow: ["AAAAAAAAAAAAAAAAAAAAAA"],
  stopRoutineRun: ["tab-routine-1"],
  testRoutineScript: [{ projectCwd: "/tmp/p", command: "true" }],
  dryRunRoutine: [{ kind: "draft", input: ROUTINE_INPUT }],
  listRoutineToolCatalog: ["/project"],
  setSwarmEnabled: [true],
  setSwarmModels: [
    { coordinator: "anthropic/claude-opus-4:high", worker: null, verifier: "openai/gpt-5" },
  ],
  startSwarm: ["tab-1", "Refactor auth", { approvalMode: "write", spendCapUsd: 5 }],
  getSwarm: ["tab-1"],
  listSwarmPosts: ["tab-1", 0, 30],
  setSwarmMemberModel: ["tab-1", "m-1", "openai/gpt-6.2-sol", "high"],
  removeSwarmMember: ["tab-1", "m-1", true],
  messageSwarmMember: ["tab-1", "m-1", "Focus on edge cases"],
  steerSwarm: ["tab-1", "group:fix", "Keep the error shape"],
  listSwarmActivity: ["tab-1", "sw-1", 0, 500],
  stopSwarm: ["tab-1"],
  resumeSwarm: ["tab-1", { spendCapUsd: null }],
  customizationsStatus: [null],
  customizationsBrowseGithubMcp: [{ search: "context7", limit: 24 }],
  customizationsBrowseSkillsSh: [{ feed: "all-time", page: 0 }],
  customizationsPreviewSkillsSh: [{ repo: "acme/skills", skillId: "demo", scope: { kind: "user" } }],
  customizationsReadSkillsShFile: [
    {
      repo: "acme/skills",
      commit: "a".repeat(40),
      rootPath: "skills/demo",
      relPath: "run.sh",
      expectedSha: "b".repeat(40),
    },
  ],
  customizationsBrowseSkillshare: [{ query: "demo" }],
  customizationsDiscoverPlugins: [{ marketplace: "claude-plugins-official" }],
  customizationsManageMarketplace: [{ action: "add", target: "anthropics/claude-plugins-official" }],
  customizationsInstallMcp: [
    { projectCwd: null, scope: { kind: "user" }, name: "context7", transport: "http", url: "https://mcp.context7.com/mcp" },
  ],
  customizationsRemoveMcp: [{ projectCwd: null, scope: { kind: "user" }, name: "context7" }],
  customizationsPluginAction: [{ action: "install", pluginId: "demo@official", dryRun: true }],
  customizationsInstallSkillsSh: [
    { repo: "acme/skills", skillId: "demo", commit: "a".repeat(40), scope: { kind: "user" } },
  ],
  customizationsRemoveLocalSkill: [{ skillId: "demo", scope: { kind: "user" } }],
  customizationsSkillshareAction: [{ action: "install", spec: "acme/demo" }],
  setCustomizationsSources: [{ githubMcp: true, skillsSh: true, skillshare: true }],
  setSettledRetentionDays: [30],
  setSettledRetentionNoticeSeen: [true],
  agentsProposalConsumed: ["tab-1"],
  sharedDocList: ["tab-1"],
  sharedDocOpen: ["tab-1", "doc_" + "a".repeat(32)],
  sharedDocSync: ["tab-1", "doc_" + "a".repeat(32), { sinceRevision: 0 }],
  sharedDocApply: ["tab-1", "doc_" + "a".repeat(32), {
    opId: "01234567-89ab-4cde-8123-456789abcdef",
    epoch: "01234567-89ab-4cde-8123-456789abcdef",
    baseRevision: 0,
    context: { before: "", after: "", offset: 0 },
    from: 0,
    to: 0,
    insert: "hello",
  }],
  sharedDocUndo: ["tab-1", "doc_" + "a".repeat(32), "01234567-89ab-4cde-8123-456789abcdef", "undo"],
  sharedDocSendToAgent: ["tab-1", {
    docId: "doc_" + "a".repeat(32),
    epoch: "01234567-89ab-4cde-8123-456789abcdef",
    revision: 1,
    hash: "a".repeat(64),
    from: 0,
    to: 5,
    quoteHash: "b".repeat(64),
  }],
  sharedDocClearPresence: ["tab-1", "doc_" + "a".repeat(32)],
  sharedDocPresence: ["tab-1", "doc_" + "a".repeat(32), {
    author: { key: "g-1", name: "Alex", kind: "guest" },
    anchor: 0,
    head: 0,
    hidePresence: false,
  }],
  sharedDocOwnerEdit: [{ kind: "create", epoch: "01234567-89ab-4cde-8123-456789abcdef", title: "Notes", text: "" }],
  sharedDocOwnerGrants: ["tab-1"],
  sharedArtifactList: ["tab-1"],
  sharedArtifactOpen: ["tab-1", "art_" + "a".repeat(32)],
  sharedArtifactSync: [
    "tab-1",
    "art_" + "a".repeat(32),
    {
      epoch: "01234567-89ab-4cde-8123-456789abcdef",
      stateRevision: 0,
      dataSnapshotId: "01234567-89ab-4cde-8123-456789abcdef",
    },
  ],
  sharedArtifactSubscribe: ["tab-1", "art_" + "a".repeat(32), true],
  sharedArtifactPatchState: [
    "tab-1",
    "art_" + "a".repeat(32),
    {
      opId: "01234567-89ab-4cde-8123-456789abcdef",
      epoch: "01234567-89ab-4cde-8123-456789abcdef",
      baseCodeRevisionId: "01234567-89ab-4cde-8123-456789abcdef",
      baseDataSnapshotId: "01234567-89ab-4cde-8123-456789abcdef",
      baseStateRevision: 0,
      set: { status: "ok" },
      remove: [],
      base: { status: { present: false } },
    },
  ],
  sharedArtifactPreviewPublish: ["tab-1", "01234567-89ab-4cde-8123-456789abcdef"],
  sharedArtifactOwnerEdit: [
    {
      kind: "publish",
      tabId: "tab-1",
      artifactId: "01234567-89ab-4cde-8123-456789abcdef",
      expectedCodeRevisionId: "01234567-89ab-4cde-8123-456789abcdef",
      expectedDataSnapshotId: "01234567-89ab-4cde-8123-456789abcdef",
      approvedDatasetIds: [],
      initialGrants: [],
    },
  ],
  sharedArtifactOwnerGrants: ["tab-1"],
  sharedSketchList: ["tab-1"],
  sharedSketchOpen: ["tab-1", "sk_" + "a".repeat(32)],
  sharedSketchBase: ["tab-1", "sk_" + "a".repeat(32)],
  sharedSketchEdit: [
    "tab-1",
    "sk_" + "a".repeat(32),
    {
      opId: "op-1",
      op: { type: "add", items: [{ id: "m1", z: 0, color: "red", width: "thin", kind: "pen", points: [0, 0, 5.5, 5] }] },
    },
  ],
  sharedSketchCreate: ["tab-1", { width: 1600, height: 1000 }, null],
  sharedSketchRename: ["tab-1", "sk_" + "a".repeat(32), "Player layout"],
  sharedSketchRemove: ["tab-1", "sk_" + "a".repeat(32)],
  sharedSketchRetrySave: ["tab-1", "sk_" + "a".repeat(32)],
  sharedSketchAgentAccess: ["tab-1"],
  sharedSketchSetAgentAccess: ["tab-1", "edit", "rt:0"],
  sharedSketchPointer: [
    "tab-1",
    "sk_" + "a".repeat(32),
    { x: 5, y: 5, mark: { id: "m1", color: "red", width: "thin", kind: "pen", from: 2, points: [5, 5] } },
  ],
  soloSketchList: ["tab-1"],
  soloSketchOpen: ["tab-1", "sa_" + "b".repeat(32)],
  soloSketchBase: ["tab-1", "sa_" + "b".repeat(32)],
  soloSketchCreate: ["tab-1", { width: 1600, height: 1000, items: [] }, null, "Flow"],
  soloSketchRename: ["tab-1", "sa_" + "b".repeat(32), "Updated flow"],
  soloSketchRemove: ["tab-1", "sa_" + "b".repeat(32)],
  soloSketchRetrySave: ["tab-1", "sa_" + "b".repeat(32)],
  soloSketchEdit: [
    "tab-1",
    "sa_" + "b".repeat(32),
    {
      epoch: "ep-1",
      opId: "op-1",
      op: {
        type: "add",
        items: [{ id: "m1", z: 0, color: "blue", width: "medium", kind: "box", x: 10, y: 20, w: 100, h: 60, shape: "ellipse", fill: "tint", rotation: 15 }],
      },
    },
  ],
  soloSketchSetAccess: ["tab-1", "edit", "rt:0"],
} satisfies { [Method in InboundMethod]: MethodArgs<Method> };

function recordingTransport() {
  const requests: Array<{ channel: string; args: unknown[] }> = [];
  const notifications: Array<{ channel: string; args: unknown[] }> = [];
  const listeners = new Map<string, RuntimeListener>();
  const transport: BackendTransport = {
    request<Args extends unknown[], Result>(channel: string, args: Args): Promise<Result> {
      requests.push({ channel, args });
      return Promise.resolve({ channel, args }) as never;
    },
    notify<Args extends unknown[]>(channel: string, args: Args): void {
      notifications.push({ channel, args });
    },
    on<Args extends unknown[]>(channel: string, cb: (...args: Args) => void): void {
      listeners.set(channel, cb as unknown as RuntimeListener);
    },
  };
  return { transport, requests, notifications, listeners };
}

function recordingTable() {
  const calls: Array<{ channel: string; args: unknown[] }> = [];
  const request: Record<string, (...args: unknown[]) => unknown> = {};
  const notify: Record<string, (...args: unknown[]) => void> = {};
  for (const descriptor of Object.values(BACKEND_CHANNELS)) {
    if (descriptor.kind === "request") {
      request[descriptor.channel] = (...args) => {
        calls.push({ channel: descriptor.channel, args });
        return undefined;
      };
    } else if (descriptor.kind === "notify") {
      notify[descriptor.channel] = (...args) => {
        calls.push({ channel: descriptor.channel, args });
      };
    }
  }
  return { table: { request, notify } as unknown as ChannelTable, calls };
}

describe("BACKEND_CHANNELS", () => {
  it("derives unique channel names and runtime codecs for every inbound channel", () => {
    const entries = Object.entries(BACKEND_CHANNELS);
    const inbound = entries.filter(([, descriptor]) => descriptor.kind !== "event");
    const events = entries.filter(([, descriptor]) => descriptor.kind === "event");
    expect(Object.keys(CH)).toEqual(entries.map(([method]) => method));
    expect(new Set(Object.values(CH)).size).toBe(entries.length);
    expect(inbound.length).toBe(Object.keys(VALID_ARGS).length);
    for (const [, descriptor] of inbound) expect(descriptor).toHaveProperty("args");
    for (const [, descriptor] of events) expect(descriptor).not.toHaveProperty("args");
  });

  it("derives the complete public client and handler table", () => {
    type Method = keyof BackendChannelSpec;
    type HandledChannel = keyof ChannelTable["request"] | keyof ChannelTable["notify"];
    expectTypeOf<keyof OmpBackend>().toEqualTypeOf<Method>();
    expectTypeOf<keyof typeof CH>().toEqualTypeOf<Method>();
    expectTypeOf<keyof ChannelTable["request"]>().toEqualTypeOf<SpecChannel<"request">>();
    expectTypeOf<keyof ChannelTable["notify"]>().toEqualTypeOf<SpecChannel<"notify">>();
    expectTypeOf<Extract<HandledChannel, SpecChannel<"event">>>().toEqualTypeOf<never>();
    expectTypeOf<ChannelTable["request"]["branch:mergeStatus"]>().toEqualTypeOf<
      (
        projectCwd: string,
        branch: string,
        destination: string,
        worktreePath: string | null,
      ) => MergeBackStatus | Promise<MergeBackStatus>
    >();
    expectTypeOf<OmpBackend["statsOverview"]>().toEqualTypeOf<(query: StatsQuery) => Promise<StatsOverview>>();
    expectTypeOf<OmpBackend["statsSync"]>().toEqualTypeOf<(mode: StatsSyncMode) => Promise<StatsSyncState>>();
    expectTypeOf<OmpBackend["statsSyncStatus"]>().toEqualTypeOf<() => Promise<StatsSyncState>>();
  });

  it("marks only the pane frames as lossy", () => {
    expect(LOSSY_CHANNELS).toEqual(new Set(["browser-pane:frame", "device-pane:frame"]));
    expect(new Set(PANE_FRAME_CHANNELS.map((row) => row.frame))).toEqual(LOSSY_CHANNELS);
    expect(LOSSY_CHANNELS.has(CH.onPtyData)).toBe(false);
    expect(LOSSY_CHANNELS.has(CH.onShellData)).toBe(false);
  });
});

describe("makeBackendClient", () => {
  it("routes every method through its declared transport channel", async () => {
    const recorded = recordingTransport();
    const client = makeBackendClient(recorded.transport);
    for (const [method, descriptor] of Object.entries(BACKEND_CHANNELS)) {
      const invoke = Reflect.get(client, method) as (...args: never[]) => unknown;
      if (descriptor.kind === "event") {
        const listener = (): void => undefined;
        invoke(listener as never);
        expect(recorded.listeners.get(descriptor.channel)).toBe(listener);
      } else {
        const args = Reflect.get(VALID_ARGS, method) as never[];
        await invoke(...args);
        const records = descriptor.kind === "request" ? recorded.requests : recorded.notifications;
        expect(records.at(-1)).toEqual({ channel: descriptor.channel, args });
      }
    }
  });
});

describe("review request contracts", () => {
  it("rejects forged identities, anchors, unsafe ordinals and oversized batches before lookup", async () => {
    const { table, calls } = recordingTable();
    const reply = VALID_ARGS.nativeShareEditReview[1];
    const source = { kind: "turn", toolCallId: "edit", spawnId: null, fileIndex: 0 };
    const range = {
      source, revision: "a".repeat(64), side: "old", firstRow: 0, lastRow: 2,
      startLine: 1, endLine: 2, quoteHash: "b".repeat(64),
    };
    const post = { kind: "post", epoch: reply.epoch, opId: reply.opId, range, text: "Why?" };
    for (const edit of [
      { ...reply, author: "Host" }, { ...reply, epoch: "bad" }, { ...reply, text: "x".repeat(4097) },
      { ...post, range: { ...range, quote: "injected" } }, { ...post, range: { ...range, revision: "A".repeat(64) } },
      { ...post, range: { ...range, source: { ...source, fileIndex: Number.MAX_SAFE_INTEGER + 1 } } },
      { ...post, range: { ...range, source: { ...source, spawnId: "bad\nid" } } },
      { ...post, range: { ...range, source: { kind: "branch", path: "a", fileIndex: 0 } } },
      { ...reply, kind: "resolve", expectedVersion: 1 },
    ]) {
      await expect(dispatchRequest(table, CH.nativeShareEditReview, ["tab", edit])).rejects.toThrow();
    }
    await expect(dispatchRequest(table, CH.resolveReviewSources, ["tab", Array(101).fill(range)])).rejects.toThrow();
    expect(calls).toEqual([]);
    await dispatchRequest(table, CH.nativeShareEditReview, ["tab", post]);
    await dispatchRequest(table, CH.resolveReviewSources, ["tab", [range]]);
  });
});

describe("persistent agent request contracts", () => {
  it("limits invalidations to host identity and sequence, never page contents", () => {
    type Invalidation = (listener: (id: string, seq: number) => void) => void;
    expectTypeOf<OmpBackend["onAgentsChanged"]>().toEqualTypeOf<Invalidation>();
    expectTypeOf<OmpBackend["onRemoteAgentsChanged"]>().toEqualTypeOf<Invalidation>();
    expect(CH.onAgentsChanged).toBe("agents:changed");
    expect(CH.onRemoteAgentsChanged).toBe("remote-agents:changed");
  });

  it("refuses a non-boolean gate, injected identities and overbroad queries before dispatch", async () => {
    const { table, calls } = recordingTable();
    const forged = { ...VALID_ARGS.commandAgent[0], actor: { kind: "operator", id: "do-not-echo" } };
    await expect(dispatchRequest(table, CH.setPersistentAgentsEnabled, [1])).rejects.toThrow("boolean");
    await expect(dispatchRequest(table, CH.commandAgent, [forged])).rejects.toThrow("agents:command");
    await expect(dispatchRequest(table, CH.commandAgent, [forged])).rejects.not.toThrow("do-not-echo");
    await expect(dispatchRequest(table, CH.getAgents, [{ page: "roster", limit: 101 }])).rejects.toThrow("agents:get");
    expect(calls).toEqual([]);
  });

  it("passes a bounded page to handlers even when clients omit the limit", async () => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.getAgents, [{ page: "roster" }]);
    expect(calls).toEqual([{ channel: "agents:get", args: [expect.objectContaining({ page: "roster", limit: 50 })] }]);
  });
});

describe("Stats request contracts", () => {
  it.each([null, 7, 30] as const)("accepts a complete query with range %s", async (rangeDays) => {
    const { table, calls } = recordingTable();
    const query: StatsQuery = {
      rangeDays,
      projectKey: "project:/work/project",
      provider: "provider",
      model: { provider: "provider", id: "model" },
      agentType: "scout",
    };
    await dispatchRequest(table, CH.statsOverview, [query]);
    expect(calls).toEqual([{ channel: CH.statsOverview, args: [query] }]);
  });

  it.each([
    [7, "argument 0"],
    [null, "argument 0"],
    [[], "argument 0"],
    [{ ...statsQuery, rangeDays: 14 }, "argument 0.rangeDays"],
    [{ ...statsQuery, rangeDays: "7" }, "argument 0.rangeDays"],
    [{ ...statsQuery, projectKey: 1 }, "argument 0.projectKey"],
    [{ ...statsQuery, provider: false }, "argument 0.provider"],
    [{ ...statsQuery, model: "provider/model" }, "argument 0.model"],
    [{ ...statsQuery, model: { id: "model" } }, "argument 0.model.provider"],
    [{ ...statsQuery, model: { provider: "provider" } }, "argument 0.model.id"],
    [{ ...statsQuery, model: { provider: "provider", id: 1 } }, "argument 0.model.id"],
    [{ ...statsQuery, model: { provider: "provider", id: "model", extra: "do-not-echo" } }, "argument 0.model"],
    [{ ...statsQuery, agentType: [] }, "argument 0.agentType"],
    [{ ...statsQuery, source: "do-not-echo" }, "argument 0"],
  ] as const)("rejects malformed queries before database access", async (query, path) => {
    const { table, calls } = recordingTable();
    await expect(dispatchRequest(table, CH.statsOverview, [query])).rejects.toThrow(path);
    expect(calls).toHaveLength(0);
    await expect(dispatchRequest(table, CH.statsOverview, [query])).rejects.not.toThrow("do-not-echo");
  });

  it.each(Object.keys(statsQuery))("requires the %s field even when unfiltered", async (field) => {
    const query: Record<string, unknown> = { ...statsQuery };
    delete query[field];
    const { table, calls } = recordingTable();
    await expect(dispatchRequest(table, CH.statsOverview, [query])).rejects.toThrow(`argument 0.${field}`);
    expect(calls).toHaveLength(0);
  });

  it.each([
    [CH.statsSync, [], "argument 0"],
    [CH.statsSync, [null], "argument 0"],
    [CH.statsSync, ["refresh"], "argument 0"],
    [CH.statsSync, ["force", "extra"], "expected at most 1"],
    [CH.statsSyncStatus, ["extra"], "expected at most 0"],
    [CH.statsOverview, [statsQuery, "extra"], "expected at most 1"],
  ] as const)("rejects unsupported sync modes and argument positions", async (channel, args, path) => {
    const { table, calls } = recordingTable();
    await expect(dispatchRequest(table, channel, [...args])).rejects.toThrow(path);
    expect(calls).toHaveLength(0);
  });

  it.each(["if-stale", "force"] as const)("accepts the %s collection mode", async (mode) => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.statsSync, [mode]);
    expect(calls).toEqual([{ channel: CH.statsSync, args: [mode] }]);
  });
});

describe("transport dispatch", () => {
  it.each([
    [CH.openProject, ["/project"], "argument 1"],
    [CH.addProject, [{ secret: "do-not-echo" }], "argument 0"],
    [CH.statsOverview, ["fifteen"], "argument 0"],
    [CH.openProject, ["/project", "secret-target"], "argument 1"],
    [CH.ptyPasteImage, ["tab-1", { type: "secret-type", data: "x", mimeType: "x" }], "argument 1.type"],
    [
      CH.ptyPasteDocument,
      ["tab-1", { type: "document", name: "s", data: "x", path: "/t/x.pdf", mimeType: "application/pdf" }],
      "argument 1",
    ],
    [
      CH.attachDocument,
      ["tab-1", [{ type: "document", name: "s", mimeType: "application/pdf" }]],
      "argument 1",
    ],
    [CH.setRemotePort, [Number.POSITIVE_INFINITY], "argument 0"],
    [CH.setRemoteTlsMode, ["tls"], "argument 0"],
    [CH.setRemoteAdvertiseLan, ["yes"], "argument 0"],
    [CH.fleetDiscoverPeers, ["extra"], "expected at most 0"],
    [CH.remoteTailscaleInfo, ["extra"], "expected at most 0"],
    [CH.setTelemetryThemesEnabled, ["true"], "argument 0"],
    [CH.getState, ["secret-extra"], "expected at most 0"],
    [
      CH.exportDiagnosticsBundle,
      [{ includeTranscripts: false, destinationPath: null, rogue: "secret-rogue" }],
      "argument 0",
    ],
    [CH.setSessionSubagentModels, ["tab-1", { scout: "bad selector" }], "argument 1"],
    [CH.openVault, ["Vault", 7], "argument 1"],
    [CH.setVaultWritesOutsideHome, ["Vault", "yes"], "argument 1"],
    [CH.setVaultNoteVoice, ["delegate"], "argument 0"],
    [CH.importVaults, ["id"], "argument 0"],
    [CH.setProjectKnowledgeHome, ["/project", { home: "docs", vault: "" }], "argument 1.vault"],
    [CH.setProjectKnowledgeHome, ["/project", { home: "repo" }], "argument 1.home"],
    [CH.setProjectKnowledgeHome, ["/project", { home: "docs", extra: 1 }], "argument 1.extra"],
    [CH.setProjectIcon, ["/project", { kind: "detect", data: "iVBORw0KGgo=" }], "argument 1.data"],
    [CH.setProjectIcon, ["/project", { kind: "custom" }], "argument 1.data"],
    [
      CH.fleetDispatch,
      [
        {
          targets: { kind: "auto", reference: { machineKey: "local", projectCwd: "/project" }, count: 2 },
          prompt: "Fix it.",
          title: null,
          workspace: "checkout",
          planMode: false,
        },
      ],
      "argument 0",
    ],
    [CH.fleetDispatch, [{ targets: { kind: "explicit", picks: [{ machineKey: "local", projectCwd: "/p" }] }, prompt: "x", title: null, workspace: "worktree", planMode: false, requires: ["bad\x00tok"] }], "argument 0"],
    [CH.fleetDispatch, [{ targets: { kind: "explicit", picks: [] }, prompt: "x", title: null, workspace: "worktree", planMode: false }], "argument 0"],
    [CH.fleetSpawnInteractive, [{ machineKey: "local", projectCwd: "/p", cols: 80, rows: 24 }], "argument 0"],
    [CH.fleetSpawnInteractive, [{ machineKey: "remote-1", projectCwd: "/p", mode: "pty", planMode: true, cols: 80, rows: 24 }], "argument 0"],
    [CH.fleetSpawnInteractive, [{ machineKey: "remote-1", projectCwd: "/p", cols: 80, rows: 24, extra: true }], "argument 0"],
    [CH.fleetGitHasCommit, [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, projectCwd: "/srv/app", sha: "not-a-sha" }], "argument 0"],
    [CH.fleetGitBundlePushStart, [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, projectCwd: "/srv/app", syncId: "../bad", totalBytes: 100 }], "argument 0"],
    [CH.fleetGitBundlePullStart, [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, worktreePath: "/srv/wt", baseRef: "--exec=bad", branch: "HEAD" }], "argument 0"],
    [CH.fleetPullBranch, ["tab-1", null, { includeDirty: "yes" }], "argument 2"],
    [CH.setFleetPlacement, ["local", "always"], "argument 1"],
    [CH.setFleetPlacement, ["k".repeat(65), "prefer"], "argument 0"],
    [
      CH.fleetProviderKeys,
      [
        {
          requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null },
          keys: [
            { envName: "ANTHROPIC_API_KEY", value: "do-not-echo" },
            { envName: "ANTHROPIC_API_KEY", value: "do-not-echo" },
          ],
        },
      ],
      "argument 0",
    ],
    [
      CH.fleetProviderKeys,
      [{ requester: { instanceId: "instance-1", label: "workstation", kind: "user", sourceTabId: null }, keys: [{ envName: "do-not-echo", value: "do-not-echo" }] }],
      "argument 0",
    ],
    [
      CH.fleetExecPoll,
      [{ requester: { instanceId: "instance-1", label: "workstation", kind: "agent", sourceTabId: "tab-1" }, execId: "exec-1", waitMs: "soon", cancel: false }],
      "argument 0",
    ],
    [CH.fleetRolloutProviderKeys, ["member-1", "ANTHROPIC_API_KEY"], "argument 1"],
    [CH.getSessionCouncilStatus, [], "argument 0"],
    [CH.getSessionCouncilStatus, [null], "argument 0"],
    [CH.getSessionCouncilStatus, [42], "argument 0"],
    [CH.getSessionCouncilStatus, ["tab-1", "extra"], "expected at most 1"],
    [CH.swarmWorkerPark, [42], "argument 0"],
    [CH.swarmWorkerResume, ["tab-1", "not-an-array"], "argument 1"],
    [CH.swarmWorkerToolReply, [{ callId: "", result: { ok: true, text: "ok" } }], "argument 0.callId"],
    [CH.swarmWorkerToolReply, [{ callId: "call-1", result: { ok: true, error: "wrong" } }], "argument 0.result"],
    [CH.swarmWorkerToolReply, [{ callId: "call-1", result: { ok: false, text: "wrong" } }], "argument 0.result"],
    [CH.setSettledRetentionDays, [0], "argument 0"],
    [CH.setSettledRetentionDays, [-5], "argument 0"],
    [CH.setSettledRetentionDays, [3.5], "argument 0"],
    [CH.setSettledRetentionDays, [3651], "argument 0"],
    [CH.setSettledRetentionNoticeSeen, ["yes"], "argument 0"],
  ] as const)("rejects malformed request arguments before the handler", async (channel, args, path) => {
    const { table, calls } = recordingTable();
    await expect(dispatchRequest(table, channel, [...args])).rejects.toThrow(path);
    expect(calls).toHaveLength(0);
    try {
      await dispatchRequest(table, channel, [...args]);
    } catch (error) {
      expect(String(error)).toContain(channel);
      expect(String(error)).not.toContain("do-not-echo");
      expect(String(error)).not.toContain("secret-target");
      expect(String(error)).not.toContain("secret-type");
      expect(String(error)).not.toContain("secret-extra");
    }
  });

  it("drops malformed notifications without invoking handlers or throwing", () => {
    const { table, calls } = recordingTable();
    expect(() => dispatchNotify(table, CH.ptyWrite, ["tab-1"])).not.toThrow();
    expect(() => dispatchNotify(table, CH.ptyResize, ["tab-1", "wide", 40])).not.toThrow();
    expect(() => dispatchNotify(table, CH.rpcSend, ["tab-1", []])).not.toThrow();
    expect(() => dispatchNotify(table, CH.shellKill, ["tab-1", "extra"])).not.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("preserves omitted optional positions and normalizes present null", async () => {
    const lengths: number[] = [];
    const values: unknown[] = [];
    const table = {
      request: {
        [CH.getBranchDiff]: function (_project: string, base?: string | null) {
          lengths.push(arguments.length);
          values.push(base);
        },
      },
      notify: {},
    } as unknown as ChannelTable;
    await dispatchRequest(table, CH.getBranchDiff, ["/project"]);
    await dispatchRequest(table, CH.getBranchDiff, ["/project", null]);
    expect(lengths).toEqual([1, 2]);
    expect(values).toEqual([undefined, undefined]);
  });

  it("gives branch:push an omitted-or-null remote and no force position", async () => {
    const lengths: number[] = [];
    const remotes: unknown[] = [];
    const table = {
      request: {
        [CH.pushBranch]: function (_project: string, _branch: string, remote?: string | null) {
          lengths.push(arguments.length);
          remotes.push(remote);
        },
      },
      notify: {},
    } as unknown as ChannelTable;

    await dispatchRequest(table, CH.pushBranch, ["/project", "feature/x"]);
    await dispatchRequest(table, CH.pushBranch, ["/project", "feature/x", null]);
    expect(lengths).toEqual([2, 3]);
    expect(remotes).toEqual([undefined, undefined]);

    await expect(dispatchRequest(table, CH.pushBranch, ["/project", 42])).rejects.toThrow(
      "argument 1 must be a string",
    );
    await expect(
      dispatchRequest(table, CH.pushBranch, ["/project", "feature/x", { force: true }]),
    ).rejects.toThrow("argument 2 must be a string");
    await expect(
      dispatchRequest(table, CH.pushBranch, ["/project", "feature/x", "origin", true]),
    ).rejects.toThrow("expected at most 3");
    expect(lengths).toEqual([2, 3]);
  });

  it("accepts every plan-review verdict on plan:answer", async () => {
    const { table, calls } = recordingTable();
    for (const verdict of ["execute", "refine", "dismiss"]) {
      await dispatchRequest(table, CH.answerPlanReview, ["tab-1", "frame-1", verdict, null]);
    }
    expect(calls.map(({ args }) => args[2])).toEqual(["execute", "refine", "dismiss"]);
    await expect(
      dispatchRequest(table, CH.answerPlanReview, ["tab-1", "frame-1", "defer", null]),
    ).rejects.toThrow("argument 2");
  });

  it("accepts allow and deny with a null or string parent on project-request:answer (#1228)", async () => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.answerProjectRequest, ["tab-1", "p-1", "allow", null]);
    await dispatchRequest(table, CH.answerProjectRequest, ["tab-1", "p-1", "allow", "/srv/repos"]);
    await dispatchRequest(table, CH.answerProjectRequest, ["tab-1", "p-1", "deny", null]);
    expect(calls.map(({ args }) => [args[2], args[3]])).toEqual([["allow", null], ["allow", "/srv/repos"], ["deny", null]]);
    await expect(
      dispatchRequest(table, CH.answerProjectRequest, ["tab-1", "p-1", "approve", null]),
    ).rejects.toThrow("argument 2");
  });

  it("rejects undeclared and inherited request channels and ignores notify equivalents", async () => {
    const table = {
      request: { rogue: () => "fail-open" },
      notify: { rogue: () => undefined },
    } as unknown as ChannelTable;
    for (const channel of ["rogue", "constructor", "toString"]) {
      await expect(dispatchRequest(table, channel, [])).rejects.toThrow(`unknown channel ${channel}`);
      expect(() => dispatchNotify(table, channel, [])).not.toThrow();
    }
  });

  it("preserves request handler failures and swallows notification handler failures", async () => {
    const table = {
      request: {
        [CH.getState]: () => {
          throw new Error("request-handler-failure");
        },
      },
      notify: {
        [CH.shellKill]: () => {
          throw new Error("notify-handler-failure");
        },
      },
    } as unknown as ChannelTable;
    await expect(dispatchRequest(table, CH.getState, [])).rejects.toThrow("request-handler-failure");
    expect(() => dispatchNotify(table, CH.shellKill, ["tab-1"])).not.toThrow();
  });
});

describe("MCP preference channels (#1567)", () => {
  it("validates settings:setGlobalMcpServerEnabled and project:setMcpServerOverride", async () => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.setGlobalMcpServerEnabled, ["github", false]);
    await dispatchRequest(table, CH.setProjectMcpServerOverride, ["/repo", "github", "enabled"]);
    await dispatchRequest(table, CH.setProjectMcpServerOverride, ["/repo", "github", "disabled"]);
    await dispatchRequest(table, CH.setProjectMcpServerOverride, ["/repo", "github", "default"]);
    expect(calls).toEqual([
      { channel: "settings:setGlobalMcpServerEnabled", args: ["github", false] },
      { channel: "project:setMcpServerOverride", args: ["/repo", "github", "enabled"] },
      { channel: "project:setMcpServerOverride", args: ["/repo", "github", "disabled"] },
      { channel: "project:setMcpServerOverride", args: ["/repo", "github", "default"] },
    ]);
    await expect(
      dispatchRequest(table, CH.setProjectMcpServerOverride, ["/repo", "github", "invalid"]),
    ).rejects.toThrow("argument 2");
  });
});

describe("Editor media preview channels (#1756/#1757)", () => {
  it("accepts project bytes reads and tab-routed local reads/checks", async () => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.readProjectFileBytes, ["/project", "assets/hero.png"]);
    await dispatchRequest(table, CH.readLocalFile, ["tab-1", "assets/hero.png"]);
    await dispatchRequest(table, CH.checkLocalFiles, [
      "tab-1",
      ["assets/hero.png", "assets/missing.png"],
    ]);
    expect(calls).toEqual([
      { channel: "project-files:readBytes", args: ["/project", "assets/hero.png"] },
      { channel: "session:readLocalFile", args: ["tab-1", "assets/hero.png"] },
      {
        channel: "session:checkLocalFiles",
        args: ["tab-1", ["assets/hero.png", "assets/missing.png"]],
      },
    ]);
  });

  it("rejects malformed argument positions and types", async () => {
    const { table } = recordingTable();
    await expect(
      dispatchRequest(table, CH.readProjectFileBytes, ["/project", null as unknown as string]),
    ).rejects.toThrow("argument 1");
    await expect(
      dispatchRequest(table, CH.readLocalFile, ["tab-1", 42 as unknown as string]),
    ).rejects.toThrow("argument 1");
    await expect(
      dispatchRequest(table, CH.readLocalFile, ["tab-1"]),
    ).rejects.toThrow("argument 1");
    await expect(
      dispatchRequest(table, CH.checkLocalFiles, [
        "tab-1",
        ["assets/hero.png", 42 as unknown as string],
      ]),
    ).rejects.toThrow("argument 1");
  });
});

describe("Editor pane outside-project channels (#1693)", () => {
  it("accepts 4-arg and 5-arg writeProjectFile tuples and boolean setEditorAllowOutsideProject", async () => {
    const { table, calls } = recordingTable();
    await dispatchRequest(table, CH.setEditorAllowOutsideProject, [true]);
    await dispatchRequest(table, CH.writeProjectFile, ["/project", "src/a.ts", "hi", 1234]);
    await dispatchRequest(table, CH.writeProjectFile, [
      "/project",
      "/outside/a.ts",
      "hi",
      1234,
      "/outside/a.ts",
    ]);
    await dispatchRequest(table, CH.writeProjectFile, ["/project", "src/a.ts", "hi", null, null]);
    expect(calls).toEqual([
      { channel: "settings:setEditorAllowOutsideProject", args: [true] },
      { channel: "project-files:write", args: ["/project", "src/a.ts", "hi", 1234] },
      { channel: "project-files:write", args: ["/project", "/outside/a.ts", "hi", 1234, "/outside/a.ts"] },
      { channel: "project-files:write", args: ["/project", "src/a.ts", "hi", undefined, undefined] },
    ]);
    await expect(
      dispatchRequest(table, CH.writeProjectFile, ["/project", "src/a.ts", "hi", null, 42]),
    ).rejects.toThrow("argument 4");
  });
});

describe("shared sketch edits", () => {
  it("accepts the extended shapes and refuses a client delta", async () => {
    const { table, calls } = recordingTable();
    const id = "sk_" + "a".repeat(32);
    const head = { z: 0, color: "blue", width: "thin" } as const;
    const items = [
      { ...head, id: "e", kind: "box", x: 1, y: 1, w: 8, h: 4, shape: "ellipse", fill: "solid", rotation: 30 },
      { ...head, id: "l", kind: "arrow", x1: 0, y1: 0, x2: 5, y2: 5, heads: "both" },
      { ...head, id: "t", kind: "text", x: 1, y: 1, text: "API", size: 32, rotation: 90 },
    ] as const;
    const edit = { opId: "op1", op: { type: "add", items } } as const;
    await dispatchRequest(table, CH.sharedSketchEdit, ["tab-1", id, edit]);
    expect(calls).toEqual([{ channel: "shared-sketch:edit", args: ["tab-1", id, edit] }]);
    const delta = { opId: "op2", op: { type: "delta", remove: [], put: items } } as never;
    await expect(dispatchRequest(table, CH.sharedSketchEdit, ["tab-1", id, delta])).rejects.toThrow("argument 2");
  });
});
