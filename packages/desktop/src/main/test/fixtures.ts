import * as fs from "node:fs";
import * as path from "node:path";
import type {
  AgentMode,
  OwnedSessionRecord,
  FleetGrantRecord,
  FleetRung,
  PlacementPreference,
  PlanFormat,
  GlassChrome,
  ProjectRecord,
  RemoteBind,
  SessionMode,
  TranscriptWidth,
  TranscriptStyle,
  SwarmRoleModels,
} from "@omp-ui/core";

interface RegistrySettings {
  defaultMode: SessionMode;
  defaultAgentMode: AgentMode;
  defaultCompactionMethod: string | null;
  planFormat: PlanFormat;
  streamStallAbortSeconds: number;
  advisorAutoReply: boolean;
  stallAutoContinue: boolean;
  defaultAdvisor: boolean;
  defaultAutoThinking: boolean;
  modelFavorites: string[];
  skipDeleteConfirmation: boolean;
  skipTerminateConfirmation: boolean;
  experimentsEnabled: boolean;
  autoresearchEnabled: boolean;
  routinesEnabled: boolean;
  persistentAgentsEnabled: boolean;
  swarmEnabled: boolean;
  swarmModels: SwarmRoleModels;
  swarmDefaultSpendCapUsd: number | null;
  planReviewLoopMode: "off" | "manual" | "on";
  planReviewLoopMaxExchanges: number;
  routineWarnCostUsd: number;
  routineMaxCostUsd: number;
  councilEnabled: boolean;
  experimentsFlagSplitSeeded: boolean;
  councilDefaultOnSeeded: boolean;
  swarmDefaultOnSeeded: boolean;
  themeAgentAccessDefaultOnSeeded: boolean;
  streamStallTenMinDefaultSeeded: boolean;
  transcriptStyleCleanDefaultSeeded: boolean;
  autoSettleMergedPullRequests: boolean;
  settledRetentionDays: number | null;
  settledRetentionGraceFloorMs: number | null;
  settledRetentionNoticeSeen: boolean;
  settledRetentionDefaultSeeded: boolean;
  remoteVsCodeEnabled: boolean;
  deviceAgentAccess: boolean;
  telemetryModelsEnabled: boolean;
  telemetryThemesConsentId: string | null;
  voiceInputEnabled: boolean;
  sttModel: string | null;
  memoryDefaultsSeeded: boolean;
  autoThinkingDefaultSeeded: boolean;
  hibernateManualDefaultSeeded: boolean;
  councilRoster: unknown;
  gettingStartedSeen: boolean;
  dismissedAppUpdateVersion: string | null;
  dismissedOmpUpdateVersion: string | null;
  themeId: string;
  themeMode: "fixed" | "system";
  lightThemeId: string;
  darkThemeId: string;
  storedThemes: unknown[];
  themeRepositories: string[];
  customizationsSources: { githubMcp: boolean; skillsSh: boolean; skillshare: boolean };
  officialThemes: boolean;
  backdropMotion: boolean;
  themeAgentAccess: boolean;
  issueAgentAccess: boolean;
  secretAgentAccess: boolean;
  editorAllowOutsideProject: boolean;
  fontFamilyId: string;
  transcriptWidth: TranscriptWidth;
  transcriptStyle: TranscriptStyle;
  glassChrome: GlassChrome;
  keybindings: Record<string, string>;
  appUpdateCheckOnLaunch: boolean;
  appUpdateTrain: "stable" | "nightly";
  vaultRegistry: {
    vaults: Array<{ name: string; path: string; homeFolder: string; allowWritesOutsideHome: boolean }>;
    defaultWriteVault: string | null;
  };
  vaultNoteVoice: "user" | "assistant";
  ompUpdateCheckOnLaunch: boolean;
  ompAutoUpgrade: boolean;
  chatLastModel: string | null;
  chatLastThinkingLevel: string | null;
  remoteEnabled: boolean;
  remoteBind: RemoteBind;
  remotePort: number;
  remoteToken: string;
  remotePasswordHash: string;
  remotePasswordSalt: string;
  instanceId: string;
  fleetPlacement: Record<string, PlacementPreference>;
  renderUiAgentAccess: boolean;
  renderHtmlAgentAccess: boolean;
  sessionToolsAgentAccess: boolean;
  projectToolsAgentAccess: boolean;
  chatHostToolOverrides: { renderUi?: boolean; renderHtml?: boolean; sessionTools?: boolean; projectTools?: boolean } | null;
  fleetAgentHostTools: boolean;
  fleetExecEnabled: boolean;
  fleetExecCeiling: FleetRung;
  fleetCeilingUnifiedSeeded: boolean;
  fleetGrants: Record<string, FleetGrantRecord>;
  fleetProjectRoots: string[];
  fleetMachineTags: string[];
}

interface RegistrySeed {
  schemaVersion: 1;
  settings: RegistrySettings;
  projects: ProjectRecord[];
  sessions: OwnedSessionRecord[];
}

interface RegistrySeedPatch {
  settings?: Partial<RegistrySettings>;
  projects?: ProjectRecord[];
  sessions?: OwnedSessionRecord[];
}

export function ownedSessionRecord(
  patch: Partial<OwnedSessionRecord> = {},
): OwnedSessionRecord {
  return {
    tabId: "tab-1",
    sessionId: null,
    lineageDir: "omp-ui--proj--11111111-2222-3333-4444-555555555555",
    projectCwd: "/proj",
    worktree: null,
    planImplementationSource: null, experiment: null, fleet: null,
    launchedAt: "2026-07-29T10:00:00.000Z",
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
    swarm: null,
    planReview: null,
    pullRequests: [],
    autoSettleOnMerge: null,
    capabilityOverrides: null,
    private: false,
    chat: false,
    askSource: null,
    cachedTitle: null,
    cachedModified: null,
    agentMode: "build",
    ...patch,
  };
}

export function seedRegistry(file: string, patch: RegistrySeedPatch = {}): void {
  const settings: RegistrySettings = {
    defaultMode: "rpc-ui",
    defaultAgentMode: "plan",
    planFormat: "html",
    defaultCompactionMethod: null,
    streamStallAbortSeconds: 600,
    advisorAutoReply: true,
    stallAutoContinue: true,
    defaultAdvisor: false,
    defaultAutoThinking: false,
    // Default true so seeds exercise post-migration registries; tests
    // wanting the legacy shape set it false via the patch.
    autoThinkingDefaultSeeded: true,
    // Default true so seeds exercise post-migration registries (issue #923).
    hibernateManualDefaultSeeded: true,
    modelFavorites: [],
    skipDeleteConfirmation: false,
    skipTerminateConfirmation: false,
    experimentsEnabled: false,
    autoresearchEnabled: false,
    routinesEnabled: false,
    persistentAgentsEnabled: false,
    swarmEnabled: true,
    swarmModels: { coordinator: null, worker: null, verifier: null },
    swarmDefaultSpendCapUsd: null,
    planReviewLoopMode: "off",
    planReviewLoopMaxExchanges: 5,
    routineWarnCostUsd: 2,
    routineMaxCostUsd: 5,
    councilEnabled: false,
    // Default true so seeds exercise post-migration registries; tests
    // wanting the pre-split shape set it false via the patch.
    experimentsFlagSplitSeeded: true,
    // Default true so seeds exercise post-graduation registries; councilEnabled
    // above now models an explicit opt-out rather than the legacy off default.
    councilDefaultOnSeeded: true,
    swarmDefaultOnSeeded: true,
    // Default true so seeds exercise post-flip registries (#1177); themeAgentAccess
    // below models an explicit opt-out rather than the legacy off default.
    themeAgentAccessDefaultOnSeeded: true,
    // Default true so seeds exercise post-migration registries.
    settledRetentionDays: 30,
    settledRetentionGraceFloorMs: null,
    settledRetentionNoticeSeen: true,
    settledRetentionDefaultSeeded: true,
    streamStallTenMinDefaultSeeded: true,
    transcriptStyleCleanDefaultSeeded: true,
    autoSettleMergedPullRequests: true,
    remoteVsCodeEnabled: false,
    deviceAgentAccess: false,
    telemetryModelsEnabled: true,
    telemetryThemesConsentId: null,
    voiceInputEnabled: false,
    sttModel: null,
    memoryDefaultsSeeded: false,
    councilRoster: null,
    // Default false: the boot seed (issue #623) flips it for registries that
    // already carry projects or sessions, exactly like an upgrade does.
    gettingStartedSeen: false,
    dismissedAppUpdateVersion: null,
    dismissedOmpUpdateVersion: null,
    themeId: "graphite",
    themeMode: "fixed",
    lightThemeId: "light",
    darkThemeId: "graphite",
    storedThemes: [],
    themeRepositories: [],
    customizationsSources: { githubMcp: true, skillsSh: true, skillshare: true },
    officialThemes: true,
    backdropMotion: true,
    themeAgentAccess: false,
    issueAgentAccess: false,
    secretAgentAccess: false,
    editorAllowOutsideProject: false,
    fontFamilyId: "default",
    transcriptWidth: "wide",
    transcriptStyle: "clean",
    glassChrome: "subtle",
    keybindings: {},
    appUpdateCheckOnLaunch: true,
    appUpdateTrain: "stable",
    vaultRegistry: { vaults: [], defaultWriteVault: null },
    vaultNoteVoice: "user",
    ompUpdateCheckOnLaunch: true,
    ompAutoUpgrade: true,
    chatLastModel: null,
    chatLastThinkingLevel: null,
    remoteEnabled: false,
    remoteBind: "localhost",
    remotePort: 4677,
    remoteToken: "",
    remotePasswordHash: "",
    remotePasswordSalt: "",
    instanceId: "",
    fleetPlacement: {},
    renderUiAgentAccess: true,
    renderHtmlAgentAccess: true,
    sessionToolsAgentAccess: false,
    projectToolsAgentAccess: false,
    chatHostToolOverrides: { sessionTools: true, projectTools: true },
    fleetAgentHostTools: false,
    fleetExecEnabled: true,
    fleetExecCeiling: "terminal",
    fleetCeilingUnifiedSeeded: true,
    fleetGrants: {},
    fleetProjectRoots: [],
    fleetMachineTags: [],
    ...patch.settings,
  };
  settings.modelFavorites = [...settings.modelFavorites];

  const data: RegistrySeed = {
    schemaVersion: 1,
    settings,
    projects: (patch.projects ?? []).map((project) => ({ ...project })),
    sessions: (patch.sessions ?? []).map((session) => ({ ...session })),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
