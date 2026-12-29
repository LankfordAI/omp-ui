import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "./atomic-write";
import { isApprovalMode } from "./approval";
import { councilDocumentFromLegacy, isCouncilDocument, type CouncilDocument } from "./council-config";
import { isSubagentModelMap, type SubagentModelMap } from "./subagent-model";
import { parseProposedPlans } from "./plan";
import { parseSessionMoveRef } from "./session-handoff";
import { parseVaultRegistry } from "./vault-registry";
import { isKnowledgeHome } from "./vault-shared";
import { isHeldPrompt } from "./held-prompt";
import { MAX_SHARE_LAUNCH_COST_USD } from "./share-people";
import type { SharedLaunchActor, SharedLaunchRecord } from "./types";
import { isScheduledPrompt } from "./scheduled-prompt";
import {
  ROUTINE_COST_MAX_USD,
  ROUTINE_DEFAULT_MAX_COST_USD,
  ROUTINE_DEFAULT_WARN_COST_USD,
  isSessionRoutine,
} from "./routine";
import {
  EMPTY_SWARM_ROLE_MODELS,
  isSessionSwarmMembership,
  parseProjectSwarmRoleModels,
  parseSwarmRoleModels,
  type SwarmRoleModels,
} from "./swarm";
import {
  PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
  isPlanReviewLoopMode,
  isSessionPlanReviewMembership,
  isValidPlanReviewMaxExchanges,
} from "./plan-review";
import {
  SETTLED_RETENTION_DEFAULT_DAYS,
  isValidSettledRetentionDays,
} from "./settled-retention-constants";
import { parseWorktreeSetup, validateWorktreeSetup } from "./worktree-setup";
import {
  DEFAULT_CHAT_HOST_TOOL_OVERRIDES,
  isHostToolGroup,
  isHostToolPreference,
  parseHostToolOverrides,
  withHostToolOverride,
  type HostToolGroup,
  type HostToolOverrides,
  type HostToolPreference,
} from "./host-tool-preferences";
import { isProjectIcon } from "./project-icon";
import { parsePullRequestLinks } from "./pull-requests";
import { parseKeybindingOverrides, type KeybindingOverrides } from "./keybindings";
import {
  fleetRungAtLeast,
  isFleetProvenance,
  parseFleetGrants,
  parseFleetMachineTags,
  parseFleetPlacement,
  parseFleetProjectRoots,
  FLEET_RUNGS,
  type FleetGrantRecord,
  type FleetRung,
  type PlacementPreference,
} from "./fleet";
import { isFleetEphemeralWorkspace } from "./fleet-workspace-types";
import {
  DEFAULT_CUSTOMIZATIONS_SOURCES,
  type CustomizationsSourcePrefs,
} from "./customizations-types";
import {
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_THEME_ID,
  parseStoredThemes,
  type ThemeMode,
  type ThemeSource,
} from "./theme";
import { parseThemeRepositories } from "./theme-repository-format";
import {
  isValidMcpServerName,
  parseGlobalMcpDisabled,
  parseProjectMcpOverrides,
  type ProjectMcpPreference,
} from "./mcp-preferences";
import { parsePublicShareOrigin } from "./native-share";
import type {
  AgentMode,
  ApprovalMode,
  AskSource,
  GlassChrome,
  FinishOutcome,
  KnowledgeHome,
  ProjectIcon,
  OwnedSessionRecord,
  ProjectWorktreeSetup,
  PlanFormat,
  PlanImplementationSource,
  PlanReviewLoopMode,
  SessionExperiment,
  ProjectRecord,
  RemoteBind,
  RemoteTlsMode,
  SessionCapabilityOverrides,
  SessionMode,
  ServiceTier,
  UpdateTrain,
  TranscriptWidth,
  TranscriptStyle,
  VaultNoteVoice,
  VaultRegistry,
  WorkspacePolicy,
} from "./types";

export interface RegistrySettings {
  defaultMode: SessionMode;
  /** Initial Plan/Build posture for newly created native sessions. */
  defaultAgentMode: AgentMode;
  /** Default workspace policy for new Build sessions: auto | worktree | checkout. */
  workspacePolicy: WorkspacePolicy;
  /** Preferred first compaction method captured by fresh native sessions; null defers to omp. */
  defaultCompactionMethod: string | null;
  /** How the agent authors plans for review (see core/plan-extension.ts). */
  planFormat: PlanFormat;
  /** Idle window before an rpc-ui session's process is hibernated; 0
   *  disables. The shipped default is 0 (issue #923): sessions settle only
   *  when the user stops them by hand; a window is opt-in in Settings. */
  hibernateIdleMinutes: number;
  /** Silence window before a running turn is aborted as stream-stalled (issue #248); default 600s (10 min), 0 disables. */
  streamStallAbortSeconds: number;
  /** Auto-answer a late advisor review (issue #111); app-level, default on. */
  advisorAutoReply: boolean;
  /** Bounded auto-continue after a turn dies to a stream stall (issue #251); app-level, default on. */
  stallAutoContinue: boolean;
  /** OS notifications for background-session attention states (issue #271); default on. */
  desktopNotifications: boolean;
  /** Play a synthesized cue alongside each desktop notification; default on. */
  desktopNotificationSounds: boolean;
  /** Interactive HTML artifacts run their scripts (issue #994); off shows them static. Default on. */
  htmlArtifactScripts: boolean;
  /** Independent session-authored artifact library (issue #1121, graduated #1307); default on. */
  artifactLibraryEnabled: boolean;
  /** The agent may drive the tab's bound emulator via omp-ui_device (issue #1006); default off. */
  deviceAgentAccess: boolean;
  /** Registers omp-ui_theme_save / _list / _set on new and resumed sessions (issue #1168); default on (#1177). */
  themeAgentAccess: boolean;
  /** Registers omp-ui_issue_draft / omp-ui_issue_file on new and resumed sessions (ADR-0095); default off. */
  issueAgentAccess: boolean;
  /** Registers omp-ui_secret_exec / omp-ui_secret_http on interactive native sessions started or resumed afterwards (ADR-0105); default off. */
  secretAgentAccess: boolean;
  /** Desktop-local opt-in to view/edit files outside the project root in the Editor pane (#1693); default off. */
  editorAllowOutsideProject: boolean;
  /** Host-local public model/provider aggregates; default on, with opt-out. */
  telemetryModelsEnabled: boolean;
  /** Internal generation for theme sharing; null means off. Never broadcast. */
  telemetryThemesConsentId: string | null;
  /** Seeds the advisor on/off for new sessions (issue #174); default off. */
  defaultAdvisor: boolean;
  /** Seeds omp's auto thinking selector for new sessions with no
   *  per-project thinking memory; default on. */
  defaultAutoThinking: boolean;
  modelFavorites: string[];
  /** Globally disabled MCP server names (issue #1567); sorted & deduplicated. */
  mcpDisabled: string[];
  /** Session-scope umbrella: subagents with no explicit choice run on the
   *  session's own model (ADR-0031); default on. */
  subagentModelInheritByDefault: boolean;
  /** Agent names from the last roster refresh (unpack + agent dirs). */
  agentRoster: string[];
  skipDeleteConfirmation: boolean;
  /** Opt out of the confirmation before settling a session mid-turn (issues #925, #1005); default off. */
  skipTerminateConfirmation: boolean;
  /** Global feature flag for the Experiments lab surfaces (#571, #1052); default off. */
  experimentsEnabled: boolean;
  /** Autoresearch bridge gate (#1052); default off. */
  autoresearchEnabled: boolean;
  /** Routines subsystem gate (ADR-0100, #1244); opt-in, default off. */
  routinesEnabled: boolean;
  /** Persistent agents are opt-in per host, independent of Routines. */
  persistentAgentsEnabled: boolean;
  /** Experimental single-session native sharing gate; default off, desktop-local only. */
  nativeSharingEnabled: boolean;
  /** Experimental /swarm multi-agent orchestration gate (ADR-0103, #1492); default off. */
  swarmEnabled: boolean;
  /** Global per-role default model selectors for /swarm (`coordinator`, `worker`, `verifier`). */
  swarmModels: SwarmRoleModels;
  /** Experimental linked plan-to-build review loop mode (issue #1690); default "off". */
  planReviewLoopMode: PlanReviewLoopMode;
  /** Maximum automated exchanges per linked plan-to-build review loop (1..20, default 5). */
  planReviewLoopMaxExchanges: number;
  /**
   * Per-tool enable overrides for Chat sessions (issue #1579); tool → boolean.
   * An absent tool means the global setting applies. Chats have no project
   * directory, so this map rides into every chat spawn/resume through the
   * `omp-ui-chat.yml` overlay (see `writeChatOverlay`).
   */
  chatToolOverrides: Record<string, boolean>;
  /** Global default spend cap for new `/swarm` runs in USD (null = uncapped; > 0 and <= 1000). */
  swarmDefaultSpendCapUsd: number | null;
  /** Default per-run spend warning threshold in USD (0 = uncapped); default 2. */
  routineWarnCostUsd: number;
  /** Default per-run spend stop cap in USD (0 = uncapped); default 5. */
  routineMaxCostUsd: number;
  /** Council subsystem gate (#1052); default on since graduation. */
  councilEnabled: boolean;
  /** Settle a worktree session once every pull request linked to it is
   *  merged (issue #985); default on. A record's autoSettleOnMerge overrides. */
  autoSettleMergedPullRequests: boolean;
  /** Days to keep Settled owned sessions before automatic pruning (issue #1702); null = off, default 30. */
  settledRetentionDays: number | null;
  /** Epoch ms upgrade grace floor for pre-existing settled sessions; null = no floor. */
  settledRetentionGraceFloorMs: number | null;
  /** One-time upgrade notice dismissed; true on fresh installs and zero-settled upgrades. */
  settledRetentionNoticeSeen: boolean;
  /** Global mic button in every composer (issue #647); default off. */
  voiceInputEnabled: boolean;
  /** omp STT selector used app-wide; null = pick the preferred callable model. */
  sttModel: string | null;
  /** Input-side audio device choice: pactl card device.description; null = OS default (issue #857). */
  audioInputDevice: string | null;
  /** Output-side audio device choice: pactl card device.description; null = OS default (issue #857). */
  audioOutputDevice: string | null;
  /** One-time seed marker (issue #570): memory defaults were applied to omp's global layer once. */
  memoryDefaultsSeeded: boolean;
  /** One-time migration marker: legacy registries persisted the old off
   *  default; the first load on a new build flips it to on once. */
  autoThinkingDefaultSeeded: boolean;
  /** One-time migration marker (issue #923): legacy registries carried the
   *  old always-on idle window; the first load on a new build forces it to
   *  off once. Later explicit windows persist the marker and are kept. */
  hibernateManualDefaultSeeded: boolean;
  /** One-time migration marker (#1052): the single experiments flag was split once. */
  experimentsFlagSplitSeeded: boolean;
  /** One-time seed marker (graduation): legacy registries persisted the old off
   *  default; the first load on a new build flips council on once. */
  councilDefaultOnSeeded: boolean;
  /** One-time seed marker (#1177): legacy registries persisted the old off
   *  default; the first load on a new build flips theme agent access on once. */
  themeAgentAccessDefaultOnSeeded: boolean;
  /** One-time seed marker (#1307): legacy registries persisted the old off
   *  default; the first load on a new build flips the artifact library on once. */
  artifactLibraryDefaultOnSeeded: boolean;
  /** One-time seed marker (swarm graduation): legacy registries persisted the old off
   *  default; the first load on a new build flips swarm on once. */
  swarmDefaultOnSeeded: boolean;
  /** One-time migration marker: legacy registries persisted the old 180s
   *  stream-stall watchdog default; the first load on a new build raises
   *  persisted 180s to 600s once while preserving every other explicit value. */
  streamStallTenMinDefaultSeeded: boolean;
  /** One-time seed marker (#1564): legacy registries persisted the old detailed
   *  default; the first load on a new build flips transcriptStyle to clean once. */
  transcriptStyleCleanDefaultSeeded: boolean;
  /** One-time migration marker: unified fleetExecCeiling clamps legacy
   *  `fleetExecEnabled: false` + ceiling >= "full" down to "manage" once. */
  fleetCeilingUnifiedSeeded: boolean;
  /** One-time migration marker (issue #1702): settled retention upgrade grace floor & notice were seeded once. */
  settledRetentionDefaultSeeded: boolean;
  /**
   * App-wide Council roster for /council (ADR-0088): null = unset. Members
   * resolve project → global → empty, so with neither document set no
   * member launches. Seeded once from the legacy `reviewRoster` key.
   */
  councilRoster: CouncilDocument | null;
  /** First-run checklist dismissed; fresh installs open it once on the desktop shell. */
  gettingStartedSeen: boolean;
  /** Release version whose update card the user dismissed ("Later"). */
  dismissedAppUpdateVersion: string | null;
  /** omp version whose update/install card the user dismissed ("Later"). */
  dismissedOmpUpdateVersion: string | null;
  /** Theme painted in fixed mode (see renderer lib/themes.ts). */
  themeId: string;
  /** Fixed paints `themeId`; system follows the OS scheme between the two picks below (issue #999). */
  themeMode: ThemeMode;
  /** Theme painted in system mode while the OS prefers light (issue #999). */
  lightThemeId: string;
  /** Theme painted in system mode while the OS prefers dark (issue #999). */
  darkThemeId: string;
  /** Imported and authored themes, each already past the theme gate (issues #999, #1168). */
  storedThemes: ThemeSource[];
  /** Canonical owner/repo theme repositories, in the order added (#1178); default []. */
  themeRepositories: string[];
  /** Lists the official theme repository under Show without it being added (#1209); default on. */
  officialThemes: boolean;
  /** Enabled external catalog sources in the Customizations Store (#1641); default all on. */
  customizationsSources: CustomizationsSourcePrefs;
  /** Active font family id (see renderer lib/font-families.ts). */
  fontFamilyId: string;
  /** Transcript column width step (see renderer lib/transcript-width.ts); default wide (issue #391). */
  transcriptWidth: TranscriptWidth;
  /** Native transcript presentation style (see renderer lib/transcript-style.ts); default clean (issues #1487, #1564). */
  transcriptStyle: TranscriptStyle;
  /** Chrome translucency step (see renderer lib/glass-chrome.ts); default subtle (issue #393). */
  glassChrome: GlassChrome;
  /** Lets a theme's scene animate (issue #1168); default on. */
  backdropMotion: boolean;
  /** Rebound app shortcuts (issue #998), action id → chord; absent actions keep their defaults. */
  keybindings: KeybindingOverrides;
  /** Check for a newer omp-ui release at launch. */
  appUpdateCheckOnLaunch: boolean;
  /** Release train for omp-ui's own update check (issue #493); default stable. */
  appUpdateTrain: UpdateTrain;
  /** Knowledge vault registry (CONTEXT.md "Vault registry", #764). */
  vaultRegistry: VaultRegistry;
  /** Voice the agent uses for vault note bodies (#793); default user. */
  vaultNoteVoice: VaultNoteVoice;
  /** Check for a newer omp binary at launch. */
  ompUpdateCheckOnLaunch: boolean;
  /** Auto-download a newer omp when the installed binary is below the harness floor. */
  ompAutoUpgrade: boolean;
  /** Last main model a Chat selected; seeds the next chat (issue #894). */
  chatLastModel: string | null;
  /** Thinking level paired with chatLastModel. */
  chatLastThinkingLevel: string | null;
  /** Embedded remote-access server: off by default (issue #37). */
  remoteEnabled: boolean;
  /** "localhost" binds 127.0.0.1; "lan" binds 0.0.0.0 and is an explicit, warned choice. */
  remoteBind: RemoteBind;
  remotePort: number;
  /** TLS listener mode: "self-signed" on fresh installs; legacy registries without it parse to "off". */
  remoteTlsMode: RemoteTlsMode;
  /** Advertise on LAN over mDNS when remoteEnabled && remoteBind === "lan". */
  remoteAdvertiseLan: boolean;
  /** Optional HTTPS/HTTP base URL for Multiplayer invite links; "" = unset. */
  remotePublicOrigin: string;
  /** Bearer token; "" until first minted. */
  remoteToken: string;
  /** Salted scrypt hash (hex) of the remote sign-in password; "" = password auth off. */
  remotePasswordHash: string;
  /** Hex salt used for remotePasswordHash; "" = password auth off. */
  remotePasswordSalt: string;
  /** This app's stable identity for remote-instance joins (issue #416); "" until first minted. */
  instanceId: string;
  /** Per-fleet-member placement preference (issue #899), keyed by machine
   *  key ("local" or a remote instance id); absent = "normal". */
  fleetPlacement: Record<string, PlacementPreference>;
  /** Register omp-ui_render_ui and proactive OpenUI guidance on new spawns (issue #1740); default on. */
  renderUiAgentAccess: boolean;
  /** Register omp-ui_render_html on new spawns (issue #1740); default on. */
  renderHtmlAgentAccess: boolean;
  /** Register omp-ui_session_* host tools on new spawns (issue #1740); default off. */
  sessionToolsAgentAccess: boolean;
  /** Register omp-ui_project_list and omp-ui_project_add on new spawns (issue #1740); default off. */
  projectToolsAgentAccess: boolean;
  /** Chat-scope host-tool overrides (issue #1740); defaults to sessionTools + projectTools on. */
  chatHostToolOverrides: HostToolOverrides | null;
  /** Register the remote omp-ui_fleet_* host management tools on new spawns (#1629); default off. */
  fleetAgentHostTools: boolean;
  /** Host master switch for fleet exec, rung 4 (issue #901, ADR-0062); default off. */
  fleetExecEnabled: boolean;
  /** What any dispatcher may at most hold on this machine (issue #901); default "dispatch". */
  fleetExecCeiling: FleetRung;
  /** Per-dispatcher grants (issue #901), keyed by the CLAIMED dispatcher instanceId. */
  fleetGrants: Record<string, FleetGrantRecord>;
  /** Absolute directories rung-3 fleet verbs may write into (issue #901); default []. */
  fleetProjectRoots: string[];
  /** User/admin capability tags advertised in this machine's fleet host report; default []. */
  fleetMachineTags: string[];
  /** Accept webhooks master switch (issue #997, ADR-0075); default off. Host-local, never broadcast. */
  webhooksEnabled: boolean;
  /** Accept MCP clients master switch (issue #996, ADR-0080); default off. Host-local, never broadcast. */
  mcpEndpointEnabled: boolean;
  /** Open in VS Code over Remote-SSH for remote projects and sessions (issue #995, ADR-0083); on by default (issue #1036). */
  remoteVsCodeEnabled: boolean;
}

interface RegistryData {
  schemaVersion: 1;
  settings: RegistrySettings;
  projects: ProjectRecord[];
  sessions: OwnedSessionRecord[];
}

interface SettingDescriptor<T> {
  fallback: () => T;
  parse: (value: unknown) => T;
}

type SettingDescriptors = {
  [K in keyof RegistrySettings]: SettingDescriptor<RegistrySettings[K]>;
};

export type SettingKey = keyof RegistrySettings;

function validatedSetting<T>(
  fallback: () => T,
  valid: (value: unknown) => value is T,
): SettingDescriptor<T> {
  return { fallback, parse: (value) => (valid(value) ? value : fallback()) };
}

/** Bundled omp v18.2.4 agents: the fresh-registry umbrella must work before
 *  the first on-demand `omp agents unpack` refresh. Unknown/new names join on
 *  refresh; stale names are harmless inert override keys. */
const DEFAULT_AGENT_ROSTER = ["reviewer", "scout", "security-reviewer", "sonic", "task"];

export const SETTINGS: SettingDescriptors = {
  // The native transcript is the primary mode (the sidebar's mode toggle
  // went away with #10); pty stays an explicit per-spawn menu choice.
  defaultMode: validatedSetting<SessionMode>(() => "rpc-ui", isSessionMode),
  defaultAgentMode: validatedSetting<AgentMode>(
    () => "plan",
    (value): value is AgentMode => value === "build",
  ),
  workspacePolicy: validatedSetting<WorkspacePolicy>(
    () => "auto",
    (value): value is WorkspacePolicy =>
      value === "auto" || value === "worktree" || value === "checkout",
  ),
  defaultCompactionMethod: validatedSetting<string | null>(
    () => null,
    (value): value is string | null =>
      value === null || (typeof value === "string" && value.length > 0),
  ),
  // HTML is the default review rendition (issue #109); the canonical
  // markdown plan is written either way.
  planFormat: validatedSetting<PlanFormat>(
    () => "html",
    (value): value is PlanFormat => value === "md",
  ),
  hibernateIdleMinutes: validatedSetting(
    () => 0,
    (value): value is number =>
      typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1440,
  ),
  streamStallAbortSeconds: validatedSetting(
    () => 600,
    (value): value is number =>
      typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3600,
  ),
  advisorAutoReply: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  stallAutoContinue: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  desktopNotifications: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  desktopNotificationSounds: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  htmlArtifactScripts: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  artifactLibraryEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  routinesEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  persistentAgentsEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  nativeSharingEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  routineWarnCostUsd: validatedSetting(
    () => ROUTINE_DEFAULT_WARN_COST_USD,
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= ROUTINE_COST_MAX_USD,
  ),
  routineMaxCostUsd: validatedSetting(
    () => ROUTINE_DEFAULT_MAX_COST_USD,
    (value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= ROUTINE_COST_MAX_USD,
  ),
  deviceAgentAccess: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  themeAgentAccess: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  issueAgentAccess: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  secretAgentAccess: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  editorAllowOutsideProject: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  telemetryModelsEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  telemetryThemesConsentId: validatedSetting<string | null>(
    () => null,
    (value): value is string | null => value === null || (
      typeof value === "string" && value.length === 36 &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ),
  ),
  // The app default is off (issue #174): omp config may say on, but a booted
  // app's preference wins for new sessions with no per-project memory.
  defaultAdvisor: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  // App default on (issue follow-up to #743): a fresh session with no
  // per-project thinking memory starts on omp's automatic selector.
  // Registries that persisted the old off default are flipped once at
  // load — see seedAutoThinkingDefault.
  defaultAutoThinking: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  modelFavorites: (() => {
    const fallback = (): string[] => [];
    return {
      fallback,
      parse: (value: unknown) =>
        Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : fallback(),
    };
  })(),
  mcpDisabled: (() => {
    const fallback = (): string[] => [];
    return {
      fallback,
      parse: (value: unknown) => parseGlobalMcpDisabled(value),
    };
  })(),
  subagentModelInheritByDefault: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  agentRoster: (() => {
    const fallback = (): string[] => [...DEFAULT_AGENT_ROSTER];
    return {
      fallback,
      parse: (value: unknown) =>
        Array.isArray(value)
          ? value.filter((item): item is string => typeof item === "string")
          : fallback(),
    };
  })(),
  skipDeleteConfirmation: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  skipTerminateConfirmation: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  experimentsEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  autoresearchEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  swarmEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  swarmModels: {
    fallback: () => ({ ...EMPTY_SWARM_ROLE_MODELS }),
    parse: parseSwarmRoleModels,
  },
  planReviewLoopMode: validatedSetting<PlanReviewLoopMode>(
    () => "off",
    isPlanReviewLoopMode,
  ),
  planReviewLoopMaxExchanges: validatedSetting<number>(
    () => PLAN_REVIEW_DEFAULT_MAX_EXCHANGES,
    isValidPlanReviewMaxExchanges,
  ),
  // Chat tool gates (issue #1579): keep only non-empty-string keys with real
  // booleans; everything else in a hand-edited registry loads as the sanitized
  // subset, never a throw.
  chatToolOverrides: (() => {
    const fallback = (): Record<string, boolean> => ({});
    return {
      fallback,
      parse: (value: unknown): Record<string, boolean> => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return fallback();
        const out: Record<string, boolean> = {};
        for (const [key, entry] of Object.entries(value)) {
          if (key.length > 0 && typeof entry === "boolean") out[key] = entry;
        }
        return out;
      },
    };
  })(),
  swarmDefaultSpendCapUsd: validatedSetting<number | null>(
    () => null,
    (value): value is number | null =>
      value === null || (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000),
  ),
  councilEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  autoSettleMergedPullRequests: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  settledRetentionDays: validatedSetting<number | null>(
    () => SETTLED_RETENTION_DEFAULT_DAYS,
    (value): value is number | null => value === null || isValidSettledRetentionDays(value),
  ),
  settledRetentionGraceFloorMs: validatedSetting<number | null>(
    () => null,
    (value): value is number | null =>
      value === null || (typeof value === "number" && Number.isFinite(value) && value > 0),
  ),
  settledRetentionNoticeSeen: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  voiceInputEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  sttModel: validatedSetting<string | null>(
    () => null,
    (value): value is string | null =>
      value === null || (typeof value === "string" && value.length > 0),
  ),
  audioInputDevice: validatedSetting<string | null>(
    () => null,
    (value): value is string | null =>
      value === null || (typeof value === "string" && value.length > 0),
  ),
  audioOutputDevice: validatedSetting<string | null>(
    () => null,
    (value): value is string | null =>
      value === null || (typeof value === "string" && value.length > 0),
  ),
  memoryDefaultsSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  autoThinkingDefaultSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  hibernateManualDefaultSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  experimentsFlagSplitSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  councilDefaultOnSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  themeAgentAccessDefaultOnSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  artifactLibraryDefaultOnSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  swarmDefaultOnSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  streamStallTenMinDefaultSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  transcriptStyleCleanDefaultSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  fleetCeilingUnifiedSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  settledRetentionDefaultSeeded: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  councilRoster: validatedSetting<CouncilDocument | null>(
    () => null,
    (value): value is CouncilDocument | null => value === null || isCouncilDocument(value),
  ),
  gettingStartedSeen: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  dismissedAppUpdateVersion: validatedSetting<string | null>(
    () => null,
    (value): value is string => typeof value === "string",
  ),
  dismissedOmpUpdateVersion: validatedSetting<string | null>(
    () => null,
    (value): value is string => typeof value === "string",
  ),
  // Any non-empty string is kept as-is: theme ids are validated by the
  // renderer's own table, so registries written by newer builds remain intact.
  themeId: validatedSetting(
    () => DEFAULT_THEME_ID,
    (value): value is string => typeof value === "string" && value !== "",
  ),
  themeMode: validatedSetting<ThemeMode>(
    () => "fixed",
    (value): value is ThemeMode => value === "system",
  ),
  lightThemeId: validatedSetting(
    () => DEFAULT_LIGHT_THEME_ID,
    (value): value is string => typeof value === "string" && value !== "",
  ),
  darkThemeId: validatedSetting(
    () => DEFAULT_THEME_ID,
    (value): value is string => typeof value === "string" && value !== "",
  ),
  storedThemes: { fallback: () => [], parse: parseStoredThemes },
  themeRepositories: { fallback: () => [], parse: parseThemeRepositories },
  officialThemes: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  customizationsSources: {
    fallback: () => ({ ...DEFAULT_CUSTOMIZATIONS_SOURCES }),
    parse: (value: unknown): CustomizationsSourcePrefs => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { ...DEFAULT_CUSTOMIZATIONS_SOURCES };
      }
      const rec = value as Record<string, unknown>;
      return {
        githubMcp: typeof rec.githubMcp === "boolean" ? rec.githubMcp : DEFAULT_CUSTOMIZATIONS_SOURCES.githubMcp,
        skillsSh: typeof rec.skillsSh === "boolean" ? rec.skillsSh : DEFAULT_CUSTOMIZATIONS_SOURCES.skillsSh,
        skillshare: typeof rec.skillshare === "boolean" ? rec.skillshare : DEFAULT_CUSTOMIZATIONS_SOURCES.skillshare,
      };
    },
  },
  // Any non-empty string is kept as-is: font family ids are validated by the
  // renderer's own table, so registries written by newer builds remain intact.
  fontFamilyId: validatedSetting(
    () => "default",
    (value): value is string => typeof value === "string" && value !== "",
  ),
  transcriptWidth: validatedSetting<TranscriptWidth>(
    () => "wide",
    (value): value is TranscriptWidth => value === "comfortable" || value === "full",
  ),
  transcriptStyle: validatedSetting<TranscriptStyle>(
    () => "clean",
    (value): value is TranscriptStyle => value === "detailed",
  ),
  glassChrome: validatedSetting<GlassChrome>(
    () => "subtle",
    (value): value is GlassChrome => value === "off" || value === "frosted",
  ),
  backdropMotion: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  // Fresh object every parse: setSetting no-ops on Object.is equality.
  keybindings: { fallback: () => ({}), parse: parseKeybindingOverrides },
  appUpdateCheckOnLaunch: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  appUpdateTrain: validatedSetting<UpdateTrain>(
    () => "stable",
    (value): value is UpdateTrain => value === "nightly",
  ),
  vaultRegistry: { fallback: () => ({ vaults: [], defaultWriteVault: null }), parse: parseVaultRegistry },
  vaultNoteVoice: validatedSetting<VaultNoteVoice>(
    () => "user",
    (value): value is VaultNoteVoice => value === "assistant",
  ),
  ompUpdateCheckOnLaunch: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  ompAutoUpgrade: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  chatLastModel: validatedSetting<string | null>(
    () => null,
    (value): value is string => typeof value === "string",
  ),
  chatLastThinkingLevel: validatedSetting<string | null>(
    () => null,
    (value): value is string => typeof value === "string",
  ),
  remoteEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  remoteBind: validatedSetting<RemoteBind>(
    () => "localhost",
    (value): value is RemoteBind => value === "lan",
  ),
  remotePort: validatedSetting(
    () => 4677,
    (value): value is number =>
      typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535,
  ),
  remoteTlsMode: validatedSetting<RemoteTlsMode>(
    () => "off",
    (value): value is RemoteTlsMode => value === "off" || value === "self-signed" || value === "custom",
  ),
  remoteAdvertiseLan: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  remotePublicOrigin: {
    fallback: () => "",
    parse: (value: unknown): string => {
      const parsed = parsePublicShareOrigin(value);
      return parsed === "invalid" || parsed === null ? "" : parsed;
    },
  },
  remoteToken: validatedSetting(
    () => "",
    (value): value is string => typeof value === "string",
  ),
  remotePasswordHash: validatedSetting(
    () => "",
    (value): value is string => typeof value === "string",
  ),
  remotePasswordSalt: validatedSetting(
    () => "",
    (value): value is string => typeof value === "string",
  ),
  instanceId: validatedSetting(
    () => "",
    (value): value is string => typeof value === "string",
  ),
  // A fresh object every parse: setSetting no-ops on Object.is equality, so
  // writers always pass a new map too.
  fleetPlacement: { fallback: () => ({}), parse: parseFleetPlacement },
  renderUiAgentAccess: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  renderHtmlAgentAccess: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  sessionToolsAgentAccess: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  projectToolsAgentAccess: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  chatHostToolOverrides: {
    fallback: () => ({ ...DEFAULT_CHAT_HOST_TOOL_OVERRIDES }),
    parse: parseHostToolOverrides,
  },
  fleetAgentHostTools: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  fleetExecEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
  fleetExecCeiling: validatedSetting(
    () => "terminal" as FleetRung,
    (value): value is FleetRung => typeof value === "string" && (FLEET_RUNGS as readonly string[]).includes(value),
  ),
  // Fresh object every parse: setSetting no-ops on Object.is equality.
  fleetGrants: { fallback: () => ({}), parse: parseFleetGrants },
  fleetProjectRoots: { fallback: () => [], parse: parseFleetProjectRoots },
  fleetMachineTags: { fallback: () => [], parse: parseFleetMachineTags },
  webhooksEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  mcpEndpointEnabled: validatedSetting(
    () => false,
    (value): value is boolean => typeof value === "boolean",
  ),
  remoteVsCodeEnabled: validatedSetting(
    () => true,
    (value): value is boolean => typeof value === "boolean",
  ),
};

const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

function buildSettings(
  valueFor: <K extends SettingKey>(key: K) => RegistrySettings[K],
): RegistrySettings {
  // Object.fromEntries loses the mapped key/value correlation even though the
  // exhaustive descriptor type and generic callback preserve it above.
  return Object.fromEntries(
    SETTING_KEYS.map((key) => [key, valueFor(key)]),
  ) as unknown as RegistrySettings;
}

function parseSettings(raw: object | undefined): RegistrySettings {
  const values = raw as Record<string, unknown> | undefined;
  const settings = buildSettings((key) => SETTINGS[key].parse(values?.[key]));
  // One-time migration (issue #857): the single legacy `audioDevice` label
  // seeds both roles. Seeding both is deliberate — a label whose role has no
  // nodes applies as a no-op, so a legacy mic pick never hijacks the
  // speakers and vice versa; the mismatched list shows it as "(not
  // connected)" until the user re-picks there. Once either role key is
  // present on disk, the legacy key is ignored.
  const legacy = values?.["audioDevice"];
  if (typeof legacy === "string" && legacy.length > 0) {
    if (!("audioInputDevice" in (values ?? {}))) settings.audioInputDevice = legacy;
    if (!("audioOutputDevice" in (values ?? {}))) settings.audioOutputDevice = legacy;
  }
  // One-time migration (ADR-0088): the legacy `reviewRoster` document seeds
  // `councilRoster`, minus its targets. Once the new key is on disk the legacy
  // one is ignored; it drops on the next write because buildSettings only
  // emits SETTING_KEYS.
  if (!("councilRoster" in (values ?? {}))) {
    const legacyRoster = councilDocumentFromLegacy(values?.["reviewRoster"]);
    if (legacyRoster !== null) settings.councilRoster = legacyRoster;
  }
  // One-time migration (issue #1168): imported themes widened to stored
  // themes. The legacy key drops on the next write because buildSettings only
  // emits SETTING_KEYS.
  if (!("storedThemes" in (values ?? {}))) {
    settings.storedThemes = parseStoredThemes(values?.["importedThemes"]);
  }
  // One-time migration (issue #1740): legacy `fleetAgentDispatch` seeds both
  // `sessionToolsAgentAccess` and `projectToolsAgentAccess` when absent.
  const hasLegacyDispatch = values !== undefined && "fleetAgentDispatch" in values;
  const legacyDispatch = values?.["fleetAgentDispatch"] === true;
  if (hasLegacyDispatch && !("sessionToolsAgentAccess" in values)) {
    settings.sessionToolsAgentAccess = legacyDispatch;
  }
  if (hasLegacyDispatch && !("projectToolsAgentAccess" in values)) {
    settings.projectToolsAgentAccess = legacyDispatch;
  }
  // Preserve #1629 upgrade path for pre-#1629 registries missing fleetAgentHostTools.
  if (!("fleetAgentHostTools" in (values ?? {}))) {
    settings.fleetAgentHostTools = hasLegacyDispatch
      ? legacyDispatch
      : settings.sessionToolsAgentAccess;
  }
  // Preserve #945 Chat defaults on upgrade; explicit null or map on disk wins.
  if (values === undefined || !("chatHostToolOverrides" in values)) {
    settings.chatHostToolOverrides = { ...DEFAULT_CHAT_HOST_TOOL_OVERRIDES };
  }
  // One-time migration: `fleetExecCeiling` is now the sole member-side master
  // gate for exec and terminal rungs. Legacy registries that had the old
  // `fleetExecEnabled: false` master switch off while holding a ceiling of
  // "full" or "terminal" clamp once to "manage" so upgrading never widens
  // access silently.
  if (
    !settings.fleetCeilingUnifiedSeeded &&
    values !== undefined &&
    values["fleetExecEnabled"] === false &&
    fleetRungAtLeast(settings.fleetExecCeiling, "full")
  ) {
    settings.fleetExecCeiling = "manage";
  }
  return settings;
}

function emptyRegistry(): RegistryData {
  // A fresh registry is born seeded: the fallbacks already apply, and
  // persisting the markers keeps a later explicit value from being re-flipped.
  return {
    schemaVersion: 1,
    settings: {
      ...buildSettings((key) => SETTINGS[key].fallback()),
      remoteTlsMode: "self-signed",
      remoteAdvertiseLan: true,
      autoThinkingDefaultSeeded: true,
      hibernateManualDefaultSeeded: true,
      experimentsFlagSplitSeeded: true,
      councilDefaultOnSeeded: true,
      themeAgentAccessDefaultOnSeeded: true,
      artifactLibraryDefaultOnSeeded: true,
      streamStallTenMinDefaultSeeded: true,
      swarmDefaultOnSeeded: true,
      transcriptStyleCleanDefaultSeeded: true,
      fleetCeilingUnifiedSeeded: true,
      settledRetentionNoticeSeen: true,
      settledRetentionDefaultSeeded: true,
    },
    projects: [],
    sessions: [],
  };
}

function isSessionMode(value: unknown): value is SessionMode {
  return value === "pty" || value === "rpc-ui";
}

function isServiceTier(value: unknown): value is ServiceTier {
  return value === "priority" || value === "ultrafast";
}

/**
 * Absent, or the present value passes `check`. For the rare field that
 * rejects null (agentMode) — everything else wants `optNullable`.
 */
function optional(value: object, key: string, check: (v: unknown) => boolean): boolean {
  return !(key in value) || check((value as Record<string, unknown>)[key]);
}

/** Absent, null, or the present value passes `check`. The legacy-field standard. */
function optNullable(value: object, key: string, check: (v: unknown) => boolean): boolean {
  return optional(value, key, (v) => v === null || check(v));
}

const isStr = (v: unknown): boolean => typeof v === "string";

function isProjectRecord(value: unknown): value is ProjectRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    "path" in value &&
    typeof value.path === "string" &&
    "name" in value &&
    typeof value.name === "string" &&
    "addedAt" in value &&
    typeof value.addedAt === "string" &&
    // Preference fields post-date the first schema-1 records. Missing values
    // are legal and normalized to null by `parseRegistryData`.
    optNullable(value, "lastModel", isStr) &&
    optNullable(value, "lastThinkingLevel", isStr) &&
    optNullable(value, "lastAdvisor", (v) => typeof v === "boolean") &&
    optNullable(value, "lastAdvisorModel", isStr) &&
    optNullable(value, "defaultModel", isStr) &&
    optNullable(value, "defaultAdvisorModel", isStr) &&
    optNullable(value, "browserClock", (v) => typeof v === "boolean")
  );
}

function isPlanImplementationSource(value: unknown): value is PlanImplementationSource {
  return (
    value !== null &&
    typeof value === "object" &&
    "sourceTabId" in value &&
    typeof value.sourceTabId === "string" &&
    value.sourceTabId !== "" &&
    "planTitle" in value &&
    typeof value.planTitle === "string" &&
    value.planTitle !== "" &&
    "planFilePath" in value &&
    typeof value.planFilePath === "string" &&
    value.planFilePath !== ""
  );
}

/** Ask-chat provenance (#895): both ids present and non-empty, or the record drops. */
function isAskSource(value: unknown): value is AskSource {
  return (
    value !== null &&
    typeof value === "object" &&
    "tabId" in value &&
    typeof value.tabId === "string" &&
    value.tabId !== "" &&
    "sessionId" in value &&
    typeof value.sessionId === "string" &&
    value.sessionId !== ""
  );
}

/**
 * Experiment provenance (issue #559). Complete or dropped: `launchedBranch`
 * must be PRESENT (null = detached / not a repo), since a missing key would
 * silently unlink the session from its DB row.
 */
function isSessionExperiment(value: unknown): value is SessionExperiment {
  return (
    value !== null &&
    typeof value === "object" &&
    "goal" in value &&
    typeof value.goal === "string" &&
    "metric" in value &&
    typeof value.metric === "string" &&
    "unit" in value &&
    typeof value.unit === "string" &&
    "direction" in value &&
    (value.direction === "lower" || value.direction === "higher") &&
    "launchedBranch" in value &&
    (typeof value.launchedBranch === "string" || value.launchedBranch === null) &&
    "launchedAt" in value &&
    typeof value.launchedAt === "string"
  );
}

function isWorktreeShape(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    "path" in v &&
    typeof v.path === "string" &&
    "branch" in v &&
    typeof v.branch === "string" &&
    // base post-dates the first worktree records: absent is legal and
    // normalized to null on load; a present value must be a string.
    optNullable(v, "base", isStr)
  );
}

function isOwnedSessionRecord(value: unknown): value is OwnedSessionRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    "tabId" in value &&
    typeof value.tabId === "string" &&
    // Required-nullable: absence drops the record; only null means "none yet".
    "sessionId" in value &&
    (typeof value.sessionId === "string" || value.sessionId === null) &&
    "lineageDir" in value &&
    typeof value.lineageDir === "string" &&
    "projectCwd" in value &&
    typeof value.projectCwd === "string" &&
    // Worktree post-dates the first schema-1 records: absent or null is legal
    // and normalized to null by `parseRegistryData` — a present value must
    // carry both the checkout path and its branch, not just one.
    optNullable(value, "worktree", isWorktreeShape) &&
    // Handoff provenance also post-dates the first schema-1 records. When
    // present it must be complete: partial metadata cannot identify a plan.
    optNullable(value, "planImplementationSource", isPlanImplementationSource) &&
    // Experiment provenance post-dates schema-1 too; same completeness rule.
    optNullable(value, "experiment", isSessionExperiment) &&
    "launchedAt" in value &&
    typeof value.launchedAt === "string" &&
    "mode" in value &&
    isSessionMode(value.mode) &&
    // agentMode post-dates existing records and normalizes to "build". A
    // PRESENT null must still drop the record, so this is `optional`, not
    // `optNullable` (the parser would have coerced it, but this filter runs
    // first).
    optional(value, "agentMode", (v) => v === "plan" || v === "build") &&
    optNullable(value, "compactionMethod", isStr) &&
    // approvalMode post-dates schema-1 records; absent loads as null (inherit).
    optNullable(value, "approvalMode", isApprovalMode) &&
    // serviceTier post-dates schema-1 records like approvalMode; absent
    // loads as null — no omp-ui-side selection (issue #719).
    optNullable(value, "serviceTier", isServiceTier) &&
    optNullable(value, "model", isStr) &&
    optNullable(value, "thinkingLevel", isStr) &&
    // advisorModel post-dates the first schema-1 records: requiring it here
    // would silently drop every session written before the advisor picker
    // shipped.
    optNullable(value, "advisorModel", isStr) &&
    optional(value, "advisor", (advisor) => typeof advisor === "boolean") &&
    // autoTitled post-dates the first schema-1 records like advisor; absent
    // loads as false (issue #804).
    optional(value, "autoTitled", (v) => typeof v === "boolean") &&
    // private (issue #852) post-dates the first schema-1 records like
    // advisor; absent loads as false, a present non-boolean drops the record.
    optional(value, "private", (v) => typeof v === "boolean") &&
    // chat (issue #894) post-dates the first schema-1 records like private;
    // absent loads as false, a present non-boolean drops the record.
    optional(value, "chat", (v) => typeof v === "boolean") &&
    // snoozed (issue #935) post-dates schema-1 like chat; absent loads as
    // false, a present non-boolean drops the record.
    optional(value, "snoozed", (v) => typeof v === "boolean") &&
    // snoozedUntilMs (issue #979) post-dates snoozed; absent loads as null, a
    // present value must be a finite epoch-ms number or null.
    optNullable(value, "snoozedUntilMs", (v) => typeof v === "number" && Number.isFinite(v)) &&
    // reminderAtMs (issue #1323) post-dates snoozedUntilMs; stamped when a timed
    // snooze expires, absent loads as null, present must be a finite epoch-ms number or null.
    optNullable(value, "reminderAtMs", (v) => typeof v === "number" && Number.isFinite(v)) &&
    // pinnedAtMs (issue #981) post-dates snoozed; absent loads as null, a
    // present value must be a finite epoch-ms number or null.
    optNullable(value, "pinnedAtMs", (v) => typeof v === "number" && Number.isFinite(v)) &&
    // settledAtMs (issue #1137) post-dates pinnedAtMs; absent on legacy disk
    // records normalizes to a non-null stamp at parse time so pre-upgrade
    // dormant history stays in Settled; a present value must be a finite
    // epoch-ms number or null.
    optNullable(value, "settledAtMs", (v) => typeof v === "number" && Number.isFinite(v)) &&
    // autoSettleOnMerge (issue #985) post-dates schema-1; absent loads as
    // null (follow the setting), a present value must be a boolean or null.
    optNullable(value, "autoSettleOnMerge", (v) => typeof v === "boolean") &&
    // askSource (issue #895) post-dates schema-1; absent loads as null, a
    // present value must name both the source tab and its session id.
    optNullable(value, "askSource", isAskSource) &&
    // fleet (issue #899) post-dates schema-1; absent loads as null, a present
    // value must be complete provenance or the record drops.
    optNullable(value, "fleet", isFleetProvenance) &&
    // subagentModels post-dates the advisor picker records too; absent loads
    // as null, which is also the umbrella-applies state (ADR-0031).
    optNullable(value, "subagentModels", isSubagentModelMap) &&
    // Required-nullable pair: absence drops; null is the legal empty value.
    "cachedTitle" in value &&
    (typeof value.cachedTitle === "string" || value.cachedTitle === null) &&
    "cachedModified" in value &&
    (typeof value.cachedModified === "string" || value.cachedModified === null)
  );
}

/**
 * Validated parse. null → caller runs the quarantine recovery (unparseable
 * JSON, unknown schemaVersion, wrong-typed top-level arrays). Individual
 * malformed elements are dropped, not fatal — one hand-edited record must
 * not wipe the whole registry.
 */

/**
 * Capability overrides (issue #1431) are never a validity gate: absent or
 * malformed normalizes to null; a valid object coerces each member to a
 * string-keyed boolean map (a bad member coerces to {}). The session record
 * always survives.
 */
function parseCapabilityOverrides(value: unknown): SessionCapabilityOverrides | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const member = (raw: unknown): Record<string, boolean> => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, entry] of Object.entries(raw as Record<string, unknown>)) {
      if (entry === true || entry === false) out[key] = entry;
    }
    return out;
  };
  return { mcpServers: member(record.mcpServers), skills: member(record.skills) };
}

function legacySettledAtMs(s: Pick<OwnedSessionRecord, "cachedModified" | "launchedAt">): number {
  const parsed = Date.parse(s.cachedModified ?? s.launchedAt);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function mapEquals(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => b[key] === a[key]);
}

/** True when two string-keyed boolean maps carry exactly the same entries. */
export function booleanMapEquals(
  a: Record<string, boolean>,
  b: Record<string, boolean>,
): boolean {
  return mapEquals(a, b);
}

function parseSharedLaunchActor(raw: unknown): SharedLaunchActor | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string" || r.name.trim().length === 0 || r.name.length > 64) return null;
  if (r.principalKind !== "guest" && r.principalKind !== "member") return null;
  if (typeof r.principalId !== "string" || r.principalId.length === 0 || r.principalId.length > 128) {
    return null;
  }
  if (typeof r.at !== "string" || Number.isNaN(Date.parse(r.at))) return null;
  return {
    name: r.name.trim(),
    principalKind: r.principalKind,
    principalId: r.principalId,
    at: r.at,
  };
}

function parseSharedLaunchRecord(raw: unknown): SharedLaunchRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const startedBy = r.startedBy === null || r.startedBy === undefined ? null : parseSharedLaunchActor(r.startedBy);
  const lastResumedBy =
    r.lastResumedBy === null || r.lastResumedBy === undefined ? null : parseSharedLaunchActor(r.lastResumedBy);
  if (startedBy === null && lastResumedBy === null) return null;
  const maxCostUsd =
    typeof r.maxCostUsd === "number" &&
    Number.isFinite(r.maxCostUsd) &&
    r.maxCostUsd > 0 &&
    r.maxCostUsd <= MAX_SHARE_LAUNCH_COST_USD
      ? r.maxCostUsd
      : null;
  const warnCostUsd =
    typeof r.warnCostUsd === "number" &&
    Number.isFinite(r.warnCostUsd) &&
    r.warnCostUsd > 0 &&
    r.warnCostUsd <= MAX_SHARE_LAUNCH_COST_USD
      ? r.warnCostUsd
      : null;
  return {
    startedBy,
    lastResumedBy,
    maxCostUsd,
    warnCostUsd,
  };
}

function parseRegistryData(raw: unknown): RegistryData | null {
  if (raw === null || typeof raw !== "object") return null;
  if (!("schemaVersion" in raw) || raw.schemaVersion !== 1) return null;
  const projectsValue = "projects" in raw ? raw.projects : [];
  const sessionsValue = "sessions" in raw ? raw.sessions : [];
  if (!Array.isArray(projectsValue) || !Array.isArray(sessionsValue)) return null;
  // These maps are what keeps old on-disk registries loadable: the guards
  // deliberately accept absent optional fields, so the spread alone cannot
  // guarantee the now-required keys exist. Do not "simplify" them away.
  // (Issue #294 flipped the record types to required-with-null.)
  const projects = projectsValue
    .filter(isProjectRecord)
    .map((raw) => {
      // The legacy `reviewRoster` key is destructured away so it is never
      // written back; it seeds `councilRoster` once (ADR-0088).
      const { reviewRoster: legacyRoster, ...p } = raw as ProjectRecord & { reviewRoster?: unknown };
      return {
        ...p,
        lastModel: p.lastModel ?? null,
        lastThinkingLevel: p.lastThinkingLevel ?? null,
        lastAdvisor: p.lastAdvisor ?? null,
        lastAdvisorModel: p.lastAdvisorModel ?? null,
        defaultModel: p.defaultModel ?? null,
        defaultAdvisorModel: p.defaultAdvisorModel ?? null,
        browserClock: p.browserClock === true,
        // Never a validity gate (the proposedPlans rule): a malformed roster
        // normalizes to null here so the record always survives. A present
        // councilRoster key always wins over the legacy one.
        councilRoster: isCouncilDocument(p.councilRoster)
          ? p.councilRoster
          : "councilRoster" in p
            ? null
            : councilDocumentFromLegacy(legacyRoster),
        // Like councilRoster, malformed preferences do not invalidate the project.
        knowledgeHome: isKnowledgeHome(p.knowledgeHome) ? p.knowledgeHome : null,
        // Late-added like councilRoster/knowledgeHome (#903): absent or
        // malformed keys normalize to null; the record always survives.
        repositoryKey: typeof p.repositoryKey === "string" ? p.repositoryKey : null,
        // Late-added like repositoryKey (#1000): a malformed icon loads as null.
        icon: isProjectIcon(p.icon) ? p.icon : null,
        workspacePolicy:
          p.workspacePolicy === "auto" ||
          p.workspacePolicy === "worktree" ||
          p.workspacePolicy === "checkout"
            ? p.workspacePolicy
            : null,
        lastFinishOutcome:
          p.lastFinishOutcome === "merge" || p.lastFinishOutcome === "keep"
            ? p.lastFinishOutcome
            : null,
        worktreeSetup: parseWorktreeSetup(p.worktreeSetup),
        swarmModels: parseProjectSwarmRoleModels(p.swarmModels),
        mcpOverrides: parseProjectMcpOverrides(p.mcpOverrides),
        hostToolOverrides: parseHostToolOverrides(p.hostToolOverrides),
      };
    });
  const sessions = sessionsValue
    .filter(isOwnedSessionRecord)
    .map((s) => {
      const snoozed = s.snoozed === true;
      // Snooze is a park state, never settled: clear any pre-upgrade settledAtMs
      // on snoozed records so waking returns them to the main list or Pinned (#1323).
      const settledAtMs = snoozed
        ? null
        : "settledAtMs" in s && (s.settledAtMs === null || typeof s.settledAtMs === "number")
          ? s.settledAtMs
          : legacySettledAtMs(s);
      return {
        ...s,
        advisor: s.advisor === true,
        // Absent normalizes to false like advisor (issue #804); the guard
        // above drops records whose present value is not a boolean.
        autoTitled: s.autoTitled === true,
        private: s.private === true,
        untrusted: s.untrusted !== undefined && s.untrusted !== false,
        chat: s.chat === true,
        snoozed,
        // A deadline without the flag is meaningless: only a snoozed record keeps it.
        snoozedUntilMs: snoozed ? (s.snoozedUntilMs ?? null) : null,
        // A reminder only lives on an unsettled, non-snoozed record (#1323).
        reminderAtMs: !snoozed && settledAtMs === null ? (s.reminderAtMs ?? null) : null,
        pinnedAtMs: s.pinnedAtMs ?? null,
        settledAtMs,
        // Handoff provenance post-dates schema-1; absent or malformed normalizes
        // to null so the record survives.
        movedTo: parseSessionMoveRef(s.movedTo),
        movedFrom: parseSessionMoveRef(s.movedFrom),
        sharedLaunch: parseSharedLaunchRecord(s.sharedLaunch),
        // Never a validity gate (the councilRoster rule): a malformed held prompt
        // (issue #986) normalizes to null so the session always survives.
        heldPrompt: isHeldPrompt(s.heldPrompt) ? s.heldPrompt : null,
        // Same rule (issue #987): a schedule that no longer parses drops, never the session.
        scheduledPrompt: isScheduledPrompt(s.scheduledPrompt) ? s.scheduledPrompt : null,
        // Same rule (ADR-0100, #1263): a malformed routine pin drops, never the session.
        routine: isSessionRoutine(s.routine) ? s.routine : null,
        // Same rule (ADR-0103, #1492): malformed swarm membership drops, never the session.
        swarm: isSessionSwarmMembership(s.swarm) ? s.swarm : null,
        // Same rule (issue #1690): malformed plan-review membership drops, never the session.
        planReview: isSessionPlanReviewMembership(s.planReview) ? s.planReview : null,
        ephemeralWorkspace: isFleetEphemeralWorkspace(s.ephemeralWorkspace) ? s.ephemeralWorkspace : null,
        // Never a validity gate: a malformed link drops only itself (issue #985).
        pullRequests: parsePullRequestLinks(s.pullRequests),
        autoSettleOnMerge: s.autoSettleOnMerge ?? null,
        askSource: s.askSource ?? null,
        fleet: s.fleet ?? null,
        model: s.model ?? null,
        thinkingLevel: s.thinkingLevel ?? null,
        advisorModel: s.advisorModel ?? null,
        compactionMethod: s.compactionMethod ?? null,
        approvalMode: s.approvalMode ?? null,
        serviceTier: s.serviceTier ?? null,
        subagentModels: s.subagentModels ?? null,
        agentMode: s.agentMode ?? "build",
        worktree: s.worktree
          ? { path: s.worktree.path, branch: s.worktree.branch, base: s.worktree.base ?? null }
          : null,
        planImplementationSource: s.planImplementationSource ?? null,
        experiment: s.experiment ?? null,
        // Never a validity gate: a malformed history row drops only itself, so
        // the session record (and its transcript link) always survives.
        proposedPlans: parseProposedPlans(s.proposedPlans),
        // Never a validity gate (the councilRoster rule): a malformed or
        // absent overrides map normalizes to null / empty members so the
        // session record always survives (issue #1431).
        capabilityOverrides: parseCapabilityOverrides(s.capabilityOverrides),
      };
    });
  const settingsValue =
    "settings" in raw && raw.settings !== null && typeof raw.settings === "object"
      ? raw.settings
      : undefined;
  const settings = parseSettings(settingsValue);
  return { schemaVersion: 1, settings, projects, sessions };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

function writeRegistry(file: string, data: RegistryData): void {
  // The registry carries the remote token and password hash; always written
  // 0600 like every other credential file.
  writeTextAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}

/** Fixed-deadline batching window for ephemeral recency-field writes (#1286). */
const EPHEMERAL_FLUSH_MS = 2_000;

/** Receives persistence failures from deferred timers and identity writes. */
export type RegistryPersistenceErrorSink = (
  message: string,
  error: unknown,
) => void;

/** Keys allowed on the deferred ephemeral write path — all self-heal on next build (#1286). */
export type EphemeralSessionPatch = Partial<
  Pick<OwnedSessionRecord, "cachedModified" | "cachedTitle" | "sessionId">
>;

const EPHEMERAL_SESSION_KEYS: Record<string, true> = {
  cachedModified: true,
  cachedTitle: true,
  sessionId: true,
};

/**
 * One-time default flip: legacy registries persisted the old off default for
 * `defaultAutoThinking` (the settings object is always written in full), so a
 * bare `false` cannot be told apart from the old default. Flip it to on once
 * and mark the registry seeded; later explicit off values persist the marker
 * and are never revisited.
 */
function seedAutoThinkingDefault(file: string, data: RegistryData): void {
  if (data.settings.autoThinkingDefaultSeeded) return;
  data.settings.autoThinkingDefaultSeeded = true;
  data.settings.defaultAutoThinking = true;
  writeRegistry(file, data);
}

/**
 * One-time default flip (issue #923): legacy registries persisted the old
 * always-on `hibernateIdleMinutes` window (the settings object is always
 * written in full), so a bare number cannot be told apart from the old
 * default. Force it to off once and mark the registry seeded; a window the
 * user re-enables afterwards persists the marker and is never revisited.
 */
function seedHibernateManualDefault(file: string, data: RegistryData): void {
  if (data.settings.hibernateManualDefaultSeeded) return;
  data.settings.hibernateManualDefaultSeeded = true;
  data.settings.hibernateIdleMinutes = 0;
  writeRegistry(file, data);
}

/**
 * One-time split (issue #1052): the single `experimentsEnabled` flag gated
 * both the lab surfaces and the autoresearch bridge, so legacy registries
 * carry no value for the new per-subsystem gates. Copy the old flag into
 * autoresearch once and mark the registry seeded; later explicit values
 * persist the marker and are never revisited. The council value is owned by
 * `seedCouncilDefaultOn`.
 */
function seedExperimentsFlagSplit(file: string, data: RegistryData): void {
  if (data.settings.experimentsFlagSplitSeeded) return;
  data.settings.experimentsFlagSplitSeeded = true;
  data.settings.autoresearchEnabled = data.settings.experimentsEnabled;
  writeRegistry(file, data);
}

/**
 * One-time default flip (council graduation): legacy registries persisted the
 * old off default for `councilEnabled` (the settings object is always written
 * in full), so a bare `false` cannot be told apart from an explicit one. Flip
 * it to on once and mark the registry seeded; a later explicit off persists
 * the marker and is never revisited. Same shape as #923's hibernate seed.
 */
function seedCouncilDefaultOn(file: string, data: RegistryData): void {
  if (data.settings.councilDefaultOnSeeded) return;
  data.settings.councilDefaultOnSeeded = true;
  data.settings.councilEnabled = true;
  writeRegistry(file, data);
}

/**
 * One-time default flip (#1177): legacy registries persisted the old off
 * default for `themeAgentAccess` (the settings object is always written in
 * full), so a bare `false` cannot be told apart from an explicit one. Flip it
 * to on once and mark the registry seeded; a later explicit off persists the
 * marker and is never revisited. Same shape as `seedCouncilDefaultOn`.
 */
function seedThemeAgentAccessDefaultOn(file: string, data: RegistryData): void {
  if (data.settings.themeAgentAccessDefaultOnSeeded) return;
  data.settings.themeAgentAccessDefaultOnSeeded = true;
  data.settings.themeAgentAccess = true;
  writeRegistry(file, data);
}

/**
 * One-time default flip (#1307): legacy registries persisted the old off
 * default for `artifactLibraryEnabled` (the settings object is always written
 * in full), so a bare `false` cannot be told apart from an explicit one. Flip
 * it to on once and mark the registry seeded; a later explicit off persists
 * the marker and is never revisited. Same shape as `seedCouncilDefaultOn`.
 */
function seedArtifactLibraryDefaultOn(file: string, data: RegistryData): void {
  if (data.settings.artifactLibraryDefaultOnSeeded) return;
  data.settings.artifactLibraryDefaultOnSeeded = true;
  data.settings.artifactLibraryEnabled = true;
  writeRegistry(file, data);
}

/**
 * One-time default raise: legacy registries persisted the old 180s (3 min)
 * stream-stall watchdog default, which aborts healthy turns on providers and
 * gateways that buffer large tool calls or quiet reasoning. Bump persisted
 * 180s to 600s (10 min) once while preserving every other explicit value
 * (including 0/Off); a 180s choice set after seeding persists untouched.
 */
function seedStreamStallTenMinDefault(file: string, data: RegistryData): void {
  if (data.settings.streamStallTenMinDefaultSeeded) return;
  data.settings.streamStallTenMinDefaultSeeded = true;
  if (data.settings.streamStallAbortSeconds === 180) {
    data.settings.streamStallAbortSeconds = 600;
  }
  writeRegistry(file, data);
}

/**
 * One-time default flip (swarm graduation): legacy registries persisted the
 * old off default for `swarmEnabled` (the settings object is always written
 * in full), so a bare `false` cannot be told apart from an explicit one. Flip
 * it to on once and mark the registry seeded; a later explicit off persists
 * the marker and is never revisited.
 */
function seedSwarmDefaultOn(file: string, data: RegistryData): void {
  if (data.settings.swarmDefaultOnSeeded) return;
  data.settings.swarmDefaultOnSeeded = true;
  data.settings.swarmEnabled = true;
  writeRegistry(file, data);
}

/**
 * One-time default flip (#1564): legacy registries persisted the old `detailed`
 * default for `transcriptStyle` (the settings object is always written in
 * full), so a bare `"detailed"` cannot be told apart from an explicit one. Flip
 * it to `"clean"` once and mark the registry seeded; a later explicit
 * `"detailed"` persists the marker and is never revisited.
 */
function seedTranscriptStyleCleanDefault(file: string, data: RegistryData): void {
  if (data.settings.transcriptStyleCleanDefaultSeeded) return;
  data.settings.transcriptStyleCleanDefaultSeeded = true;
  data.settings.transcriptStyle = "clean";
  writeRegistry(file, data);
}

/**
 * One-time migration: `fleetExecCeiling` is the sole member-side master gate
 * for exec and terminal rungs. `parseSettings` already clamped any legacy
 * `fleetExecEnabled: false` + ceiling >= "full" down to `"manage"`; persist
 * the marker once so a later explicit raise to `"full"` or `"terminal"` is
 * never re-clamped.
 */
function seedFleetCeilingUnified(file: string, data: RegistryData): void {
  if (data.settings.fleetCeilingUnifiedSeeded) return;
  data.settings.fleetCeilingUnifiedSeeded = true;
  writeRegistry(file, data);
}

/**
 * One-time rollout migration (issue #1702): existing installs with settled
 * non-routine history get a full grace period anchored at upgrade time and see
 * the one-time notice popup. Registries with no settled history stay quiet.
 */
function seedSettledRetentionRollout(file: string, data: RegistryData, nowMs = Date.now()): void {
  if (data.settings.settledRetentionDefaultSeeded) return;
  data.settings.settledRetentionDefaultSeeded = true;
  const hasExistingSettled = data.sessions.some(
    (s) => s.settledAtMs !== null && s.routine === null,
  );
  if (hasExistingSettled) {
    data.settings.settledRetentionGraceFloorMs = nowMs;
    data.settings.settledRetentionNoticeSeen = false;
  } else {
    data.settings.settledRetentionGraceFloorMs = null;
    data.settings.settledRetentionNoticeSeen = true;
  }
  writeRegistry(file, data);
}

/**
 * omp-ui's own state (projects + owned sessions), persisted as JSON.
 * Records are per lineage (one per spawned process); `sessionId: null` is
 * valid at every layer — a session can live minutes or forever without a file.
 */
export class Registry {
  readonly #file: string;
  #data: RegistryData;
  #cachedProjects: readonly ProjectRecord[] | null = null;
  #cachedSessions: readonly OwnedSessionRecord[] | null = null;
  #dirty = false;
  #flushTimer: ReturnType<typeof setTimeout> | null = null;
  #persistenceErrorSink: RegistryPersistenceErrorSink | null = null;

  private constructor(file: string, data: RegistryData) {
    this.#file = file;
    this.#data = data;
  }

  setPersistenceErrorSink(sink: RegistryPersistenceErrorSink | null): void {
    this.#persistenceErrorSink = sink;
  }

  #reportPersistenceError(message: string, error: unknown): void {
    const sink = this.#persistenceErrorSink;
    if (sink !== null) {
      try {
        sink(message, error);
        return;
      } catch {
        // A sink failure must never escape a timer or persistence path.
      }
    }
    console.warn("[registry] " + message + ":", error);
  }

  static load(file: string, options?: { defaultThemeSharingOn?: boolean }): Registry {
    const open = (data: RegistryData, savedSettings?: unknown): Registry => {
      if (options?.defaultThemeSharingOn &&
        !(savedSettings && typeof savedSettings === "object" && Object.hasOwn(savedSettings, "telemetryThemesConsentId"))) {
        data.settings.telemetryThemesConsentId = randomUUID();
        writeRegistry(file, data);
      }
      return new Registry(file, data);
    };
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch {
      return open(emptyRegistry());
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    const data = parseRegistryData(parsed);
    if (data) {
      // Heal a pre-0600 registry once: the file holds the remote token and
      // password hash, so a legacy world-readable mode tightens on first load.
      try {
        if ((fs.statSync(file).mode & 0o777) !== 0o600) fs.chmodSync(file, 0o600);
      } catch {
        // Best effort: the next save writes 0600 regardless.
      }
      const registry = open(data, parsed && typeof parsed === "object" && "settings" in parsed ? parsed.settings : undefined);
      seedAutoThinkingDefault(file, data);
      seedHibernateManualDefault(file, data);
      seedExperimentsFlagSplit(file, data);
      seedCouncilDefaultOn(file, data);
      seedThemeAgentAccessDefaultOn(file, data);
      seedArtifactLibraryDefaultOn(file, data);
      seedStreamStallTenMinDefault(file, data);
      seedSwarmDefaultOn(file, data);
      seedTranscriptStyleCleanDefault(file, data);
      seedFleetCeilingUnified(file, data);
      seedSettledRetentionRollout(file, data);
      return registry;
    }
    // Corrupt (or unknown schemaVersion): quarantine and start empty.
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      // best effort — starting empty either way
    }
    return open(emptyRegistry());
  }

  #transaction(mutate: (draft: RegistryData) => boolean): boolean {
    const draft = structuredClone(this.#data);
    if (!mutate(draft)) return false;
    writeRegistry(this.#file, draft);
    this.#data = draft;
    this.#cachedProjects = null;
    this.#cachedSessions = null;
    // The sync write persisted the whole registry (including any prior dirty ephemeral fields).
    this.#clearPendingFlush();
    return true;
  }

  #clearPendingFlush(): void {
    this.#dirty = false;
    if (this.#flushTimer !== null) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
  }

  #armFlushTimer(): void {
    if (this.#flushTimer !== null) return;
    // Fixed deadline anchored at first dirty (#1286): later patches inside the
    // window extend the dirty set without starving persistence during streams.
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = null;
      if (!this.#dirty) return;
      try {
        writeRegistry(this.#file, this.#data);
        this.#dirty = false;
      } catch (err) {
        // Keep #dirty set so the next arm or explicit flush() retries; never throw from void timer.
        this.#reportPersistenceError("deferred ephemeral flush failed", err);
      }
    }, EPHEMERAL_FLUSH_MS);
    this.#flushTimer.unref?.();
  }

  /** Persists pending deferred ephemeral writes immediately and cancels the timer (#1286). */
  flush(): void {
    if (this.#flushTimer !== null) {
      clearTimeout(this.#flushTimer);
      this.#flushTimer = null;
    }
    if (!this.#dirty) return;
    try {
      writeRegistry(this.#file, this.#data);
      this.#dirty = false;
    } catch (err) {
      this.#reportPersistenceError("registry flush failed", err);
      throw err;
    }
  }

  /**
   * Reads a persisted preference. `modelFavorites`, `councilRoster` and
   * `vaultRegistry` are reference-typed; callers replace, never mutate. This
   * hands out the live internal value — favorites access must go through
   * `getFavorites()`/`toggleFavorite()`. Cloning every read was rejected: hot
   * paths (the hibernate timer arms read `hibernateIdleMinutes` per event)
   * would allocate for nothing.
   */
  getSetting<K extends SettingKey>(key: K): RegistrySettings[K] {
    return this.#data.settings[key];
  }

  /**
   * A snapshot of every setting in one object — same validated values the
   * renderer reads field-by-field via getSetting, for whole-state consumers
   * (the diagnostics bundle). Not live; re-read per use.
   */
  settingsSnapshot(): RegistrySettings {
    return buildSettings((key) => this.#data.settings[key]);
  }

  /**
   * Writes a persisted preference and saves. An Object.is-equal value is a
   * no-op: nothing is written.
   */
  setSetting<K extends SettingKey>(key: K, value: RegistrySettings[K]): void {
    this.#transaction((draft) => {
      if (Object.is(draft.settings[key], value)) return false;
      draft.settings[key] = value;
      return true;
    });
  }

  /** Writes a set of preferences as one persisted transaction. */
  setSettings(patch: Partial<RegistrySettings>): void {
    this.#transaction((draft) => {
      const changed = SETTING_KEYS.some(
        (key) => key in patch && !Object.is(draft.settings[key], patch[key]),
      );
      if (!changed) return false;
      Object.assign(draft.settings, patch);
      return true;
    });
  }

  get projects(): readonly ProjectRecord[] {
    if (this.#cachedProjects === null) {
      this.#cachedProjects = deepFreeze(structuredClone(this.#data.projects));
    }
    return this.#cachedProjects;
  }

  get sessions(): readonly OwnedSessionRecord[] {
    if (this.#cachedSessions === null) {
      this.#cachedSessions = deepFreeze(structuredClone(this.#data.sessions));
    }
    return this.#cachedSessions;
  }

  /** Returns one cloned session record without cloning the entire registry (#1286). */
  findSession(tabId: string): OwnedSessionRecord | undefined {
    const found = this.#data.sessions.find((session) => session.tabId === tabId);
    return found === undefined ? undefined : structuredClone(found);
  }

  /** Returns whether `tabId` belongs to a routine session without cloning. */
  isRoutineSession(tabId: string): boolean {
    return this.#data.sessions.some((s) => s.tabId === tabId && s.routine !== null);
  }


  addProject(projectPath: string): ProjectRecord {
    const existing = this.#data.projects.find((project) => project.path === projectPath);
    if (existing) return structuredClone(existing);
    const record: ProjectRecord = {
      path: projectPath,
      name: path.basename(projectPath),
      addedAt: new Date().toISOString(),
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
      workspacePolicy: null,
      lastFinishOutcome: null,
      worktreeSetup: null,
      swarmModels: null,
      mcpOverrides: null,
      hostToolOverrides: null,
    };
    this.#transaction((draft) => {
      draft.projects.push(record);
      return true;
    });
    return structuredClone(record);
  }

  /**
   * Cascades to the project's session records — never a chat record; files
   * on disk are never touched.
   */
  removeProject(projectPath: string): void {
    this.#transaction((draft) => {
      const projectCount = draft.projects.length;
      const sessionCount = draft.sessions.length;
      draft.projects = draft.projects.filter((project) => project.path !== projectPath);
      draft.sessions = draft.sessions.filter((session) => session.chat || session.projectCwd !== projectPath);
      return draft.projects.length !== projectCount || draft.sessions.length !== sessionCount;
    });
  }

  /** Records an advisor choice for this session and the next one in its project. */
  setSessionAdvisor(tabId: string, advisor: boolean, advisorModel: string | null): void {
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      const project = draft.projects.find((candidate) => candidate.path === record.projectCwd);
      if (
        record.advisor === advisor &&
        record.advisorModel === advisorModel &&
        (!project ||
          (project.lastAdvisor === advisor && project.lastAdvisorModel === advisorModel))
      ) return false;
      record.advisor = advisor;
      record.advisorModel = advisorModel;
      if (project) {
        project.lastAdvisor = advisor;
        project.lastAdvisorModel = advisorModel;
      }
      return true;
    });
  }

  /**
   * Pins this session's omp approval mode (issue #681, ADR-0038). Session
   * scope only, deliberately without setSessionAdvisor's project last-used
   * mirror: a new session inherits omp's own config, not what some earlier
   * session was pinned to.
   */
  setSessionApprovalMode(tabId: string, mode: ApprovalMode | null): void {
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      if (record.approvalMode === mode) return false;
      record.approvalMode = mode;
      return true;
    });
  }

  /**
   * Persists this session's capability overrides (issue #1431). A null clears
   * them; a full object replaces both members. Session scope only — no
   * project mirror, same as approvalMode.
   */
  setSessionCapabilityOverrides(
    tabId: string,
    next: SessionCapabilityOverrides | null,
  ): void {
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      if (next === null) {
        if (record.capabilityOverrides === null) return false;
        record.capabilityOverrides = null;
        return true;
      }
      const normalized: SessionCapabilityOverrides = {
        mcpServers: { ...next.mcpServers },
        skills: { ...next.skills },
      };
      const old = record.capabilityOverrides;
      if (
        old !== null &&
        mapEquals(old.mcpServers, normalized.mcpServers) &&
        mapEquals(old.skills, normalized.skills)
      ) return false;
      record.capabilityOverrides = normalized;
      return true;
    });
  }

  /** Pins the tier this session's fast selection names (issue #719). Session
   * scope only — no project last-used mirror, same as approvalMode. */
  setSessionServiceTier(tabId: string, tier: ServiceTier | null): void {
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      if (record.serviceTier === tier) return false;
      record.serviceTier = tier;
      return true;
    });
  }

  /**
   * Records the main model choice for this session and the next one in its
   * project (a chat: the next chat). Returns true when the record or the
   * last-used tuple changed.
   */
  setSessionModel(tabId: string, model: string | null, thinkingLevel: string | null): boolean {
    return this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      const project = record.chat
        ? undefined
        : draft.projects.find((candidate) => candidate.path === record.projectCwd);
      const chatUnchanged =
        !record.chat ||
        (draft.settings.chatLastModel === model &&
          draft.settings.chatLastThinkingLevel === thinkingLevel);
      if (
        record.model === model &&
        record.thinkingLevel === thinkingLevel &&
        chatUnchanged &&
        (!project ||
          (project.lastModel === model && project.lastThinkingLevel === thinkingLevel))
      ) return false;
      record.model = model;
      record.thinkingLevel = thinkingLevel;
      if (record.chat) {
        draft.settings.chatLastModel = model;
        draft.settings.chatLastThinkingLevel = thinkingLevel;
      }
      if (project) {
        project.lastModel = model;
        project.lastThinkingLevel = thinkingLevel;
      }
      return true;
    });
  }

  /**
   * Records this session's subagent model choices (ADR-0031). Session-scope
   * only, deliberately without setSessionModel's project last-used side
   * effect: subagent choices are not "last used" memory.
   */
  setSessionSubagentModels(tabId: string, subagentModels: SubagentModelMap | null): void {
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId);
      if (!record) return false;
      if (JSON.stringify(record.subagentModels) === JSON.stringify(subagentModels)) return false;
      record.subagentModels = subagentModels === null ? null : { ...subagentModels };
      return true;
    });
  }

  /** Pins (or clears) the project's default main model for new sessions (issue #257). */
  setProjectDefaultModel(projectPath: string, model: string | null): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || project.defaultModel === model) return false;
      project.defaultModel = model;
      return true;
    });
  }

  /** Pins (or clears) the project's default advisor model for new sessions (issue #257). */
  setProjectDefaultAdvisorModel(projectPath: string, model: string | null): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || project.defaultAdvisorModel === model) return false;
      project.defaultAdvisorModel = model;
      return true;
    });
  }

  /** Turns the project's browser clock on or off. Unknown project or unchanged value: no save. */
  setProjectBrowserClock(projectPath: string, on: boolean): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || project.browserClock === on) return false;
      project.browserClock = on;
      return true;
    });
  }

  /** Sets (or clears, with null) the project's workspace policy override. */
  setProjectWorkspacePolicy(projectPath: string, policy: WorkspacePolicy | null): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || (project.workspacePolicy ?? null) === policy) return false;
      project.workspacePolicy = policy;
      return true;
    });
  }

  /** Records the project's last successful Finish worktree outcome. */
  setProjectLastFinishOutcome(projectPath: string, outcome: FinishOutcome | null): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || (project.lastFinishOutcome ?? null) === outcome) return false;
      project.lastFinishOutcome = outcome;
      return true;
    });
  }

  /** Sets (or clears, with null) the project's opt-in worktree setup config. */
  setProjectWorktreeSetup(projectPath: string, setup: ProjectWorktreeSetup | null): boolean {
    const validated = validateWorktreeSetup(setup);
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      if (JSON.stringify(project.worktreeSetup ?? null) === JSON.stringify(validated)) return false;
      project.worktreeSetup = validated;
      return true;
    });
  }

  /** Sets (or clears, with null) the project's per-role /swarm model overrides. */
  setProjectSwarmModels(projectPath: string, models: SwarmRoleModels | null): boolean {
    const normalized = parseProjectSwarmRoleModels(models);
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      if (JSON.stringify(project.swarmModels ?? null) === JSON.stringify(normalized)) return false;
      project.swarmModels = normalized;
      return true;
    });
  }

  /** Sets whether an MCP server is globally enabled (absent from `mcpDisabled`) or disabled (present). */
  setGlobalMcpServerEnabled(name: string, enabled: boolean): boolean {
    if (!isValidMcpServerName(name)) return false;
    return this.#transaction((draft) => {
      const current = new Set(parseGlobalMcpDisabled(draft.settings.mcpDisabled));
      const has = current.has(name);
      if (enabled) {
        if (!has) return false;
        current.delete(name);
      } else {
        if (has) return false;
        current.add(name);
      }
      draft.settings.mcpDisabled = [...current].sort();
      return true;
    });
  }

  /** Sets a per-project MCP server preference override (`default` clears, `enabled` = true, `disabled` = false). */
  setProjectMcpServerOverride(projectPath: string, name: string, pref: ProjectMcpPreference): boolean {
    if (!isValidMcpServerName(name)) return false;
    if (pref !== "default" && pref !== "enabled" && pref !== "disabled") return false;
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      const current = parseProjectMcpOverrides(project.mcpOverrides) ?? {};
      const hadKey = Object.prototype.hasOwnProperty.call(current, name);
      if (pref === "default") {
        if (!hadKey) return false;
        delete current[name];
      } else {
        const nextVal = pref === "enabled";
        if (hadKey && current[name] === nextVal) return false;
        current[name] = nextVal;
      }
      project.mcpOverrides = parseProjectMcpOverrides(current);
      return true;
    });
  }

  /** Sets a per-project host-tool preference override (`inherit` clears, `enabled` = true, `disabled` = false). */
  setProjectHostToolOverride(
    projectPath: string,
    group: HostToolGroup,
    pref: HostToolPreference,
  ): boolean {
    if (!isHostToolGroup(group) || !isHostToolPreference(pref)) return false;
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      const before = parseHostToolOverrides(project.hostToolOverrides);
      const after = withHostToolOverride(before, group, pref);
      if (mapEquals((before ?? {}) as Record<string, boolean>, (after ?? {}) as Record<string, boolean>)) {
        return false;
      }
      project.hostToolOverrides = after;
      return true;
    });
  }

  /** Sets a Chat-scope host-tool preference override (`inherit` clears, `enabled` = true, `disabled` = false). */
  setChatHostToolOverride(group: HostToolGroup, pref: HostToolPreference): boolean {
    if (!isHostToolGroup(group) || !isHostToolPreference(pref)) return false;
    return this.#transaction((draft) => {
      const before = parseHostToolOverrides(draft.settings.chatHostToolOverrides);
      const after = withHostToolOverride(before, group, pref);
      if (mapEquals((before ?? {}) as Record<string, boolean>, (after ?? {}) as Record<string, boolean>)) {
        return false;
      }
      draft.settings.chatHostToolOverrides = after;
      return true;
    });
  }

  /**
   * Replaces (or clears, with null) one project's Council roster (ADR-0088).
   * Unknown project or a deep-equal value: no save — the document is an
   * object, so an Object.is seam would always look "changed".
   */
  setProjectCouncilRoster(projectPath: string, document: CouncilDocument | null): boolean {
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      if (JSON.stringify(project.councilRoster ?? null) === JSON.stringify(document ?? null)) return false;
      project.councilRoster = document;
      return true;
    });
  }

  /**
   * Replaces (or clears, with null) one project's Knowledge home (issue #766).
   * Unknown project or an equal value: no save. Compared on normalized copies so
   * a key-order difference from disk is not a change.
   */
  setProjectKnowledgeHome(projectPath: string, home: KnowledgeHome | null): boolean {
    const next: KnowledgeHome | null =
      home === null ? null : home.vault === undefined ? { home: home.home } : { home: home.home, vault: home.vault };
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      const prev = project.knowledgeHome;
      const prevNorm =
        prev === null ? null : prev.vault === undefined ? { home: prev.home } : { home: prev.home, vault: prev.vault };
      if (JSON.stringify(prevNorm) === JSON.stringify(next)) return false;
      project.knowledgeHome = next;
      return true;
    });
  }

  /**
   * Sets (or clears, with null) one project's fleet repository key (#903).
   * Unknown project or an equal value: no save. Strings compare strictly;
   * unlike the object-valued siblings there is nothing to normalize.
   */
  setProjectRepositoryKey(projectPath: string, key: string | null): void {
    this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project || project.repositoryKey === key) return false;
      project.repositoryKey = key;
      return true;
    });
  }

  /**
   * Sets (or clears, with null) one project's icon (issue #1000). Unknown
   * project or an equal value: no save — the icon is an object, compared
   * like councilRoster.
   */
  setProjectIcon(projectPath: string, icon: ProjectIcon | null): boolean {
    return this.#transaction((draft) => {
      const project = draft.projects.find((candidate) => candidate.path === projectPath);
      if (!project) return false;
      if (JSON.stringify(project.icon ?? null) === JSON.stringify(icon)) return false;
      project.icon = icon;
      return true;
    });
  }

  addSession(record: OwnedSessionRecord): OwnedSessionRecord {
    this.#transaction((draft) => {
      // Registry order is insertion order, newest first. The sidebar sorts by
      // recency itself; only the hibernation tie-break reads this order.
      const first = draft.sessions.findIndex((session) =>
        record.chat ? session.chat : !session.chat && session.projectCwd === record.projectCwd,
      );
      const stored = structuredClone(record);
      if (first === -1) draft.sessions.push(stored);
      else draft.sessions.splice(first, 0, stored);
      return true;
    });
    return structuredClone(record);
  }

  removeSession(tabId: string): void {
    this.#transaction((draft) => {
      const count = draft.sessions.length;
      draft.sessions = draft.sessions.filter((session) => session.tabId !== tabId);
      return draft.sessions.length !== count;
    });
  }

  updateSession(
    tabId: string,
    patch: Partial<Omit<OwnedSessionRecord, "tabId">>,
  ): OwnedSessionRecord | undefined {
    const existing = this.#data.sessions.find((session) => session.tabId === tabId);
    if (!existing) return undefined;
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    const changed = keys.some((key) => !Object.is(existing[key], patch[key]));
    if (!changed) return structuredClone(existing);
    this.#transaction((draft) => {
      const record = draft.sessions.find((session) => session.tabId === tabId)!;
      Object.assign(record, patch);
      return true;
    });
    return structuredClone(this.#data.sessions.find((session) => session.tabId === tabId)!);
  }

  /**
   * Deferred persistence path restricted to the three recency fields
   * (`cachedModified`, `cachedTitle`, `sessionId`) (#1286). Cached display
   * fields remain deferred on a fixed-deadline flush timer (max 2 s).
   * `sessionId` is not self-healing when an older file still exists, so an
   * identity change writes synchronously (#1806).
   */
  updateSessionEphemeral(
    tabId: string,
    patch: EphemeralSessionPatch,
  ): OwnedSessionRecord | undefined {
    const keys = Object.keys(patch);
    for (const key of keys) {
      if (!Object.hasOwn(EPHEMERAL_SESSION_KEYS, key)) {
        throw new Error(`updateSessionEphemeral: disallowed key "${key}"`);
      }
    }
    const existing = this.#data.sessions.find((session) => session.tabId === tabId);
    if (!existing) return undefined;
    const typedKeys = keys as Array<keyof EphemeralSessionPatch>;
    const changed = typedKeys.some((key) => !Object.is(existing[key], patch[key]));
    if (!changed) return structuredClone(existing);
    const draft = structuredClone(this.#data);
    const record = draft.sessions.find((session) => session.tabId === tabId)!;
    Object.assign(record, patch);
    this.#data = draft;
    this.#cachedSessions = null;
    const identityChanged =
      patch.sessionId !== undefined && !Object.is(existing.sessionId, patch.sessionId);
    if (identityChanged) {
      try {
        writeRegistry(this.#file, this.#data);
        this.#dirty = false;
        this.#clearPendingFlush();
      } catch (err) {
        this.#reportPersistenceError("session identity persist failed", err);
        this.#dirty = true;
        this.#armFlushTimer();
      }
    } else {
      this.#dirty = true;
      this.#armFlushTimer();
    }
    return structuredClone(record);
  }

  getFavorites(): string[] {
    return [...this.getSetting("modelFavorites")];
  }

  toggleFavorite(key: string): void {
    this.#transaction((draft) => {
      const current = draft.settings.modelFavorites;
      const index = current.indexOf(key);
      draft.settings.modelFavorites =
        index === -1 ? [...current, key] : current.filter((favorite) => favorite !== key);
      return true;
    });
  }
}

/**
 * Every tabId descended from rootTabId through the one-way
 * planImplementationSource relation (issue #309). Depth-first preorder,
 * children visited in registry (input) order; each tabId appears at most
 * once. Self-references are not followed; cycles and malformed snapshots
 * end their walk without error. A missing root still yields the records
 * that point at it.
 */
export function planHandoffDescendants(
  sessions: readonly Pick<OwnedSessionRecord, "tabId" | "planImplementationSource">[],
  rootTabId: string,
): string[] {
  const children = new Map<string, string[]>();
  for (const session of sessions) {
    const source = session.planImplementationSource;
    if (source === null || source.sourceTabId === session.tabId) continue;
    if (typeof source.sourceTabId !== "string") continue;
    const list = children.get(source.sourceTabId);
    if (list !== undefined) list.push(session.tabId);
    else children.set(source.sourceTabId, [session.tabId]);
  }
  const out: string[] = [];
  const visited = new Set<string>([rootTabId]);
  const visit = (id: string): void => {
    for (const child of children.get(id) ?? []) {
      if (visited.has(child)) continue;
      visited.add(child);
      out.push(child);
      visit(child);
    }
  };
  visit(rootTabId);
  return out;
}

/** Returns all non-coordinator worker/verifier tabIds belonging to a swarm coordinator. */
export function swarmWorkerTabIds(
  sessions: readonly Pick<OwnedSessionRecord, "tabId" | "swarm">[],
  coordinatorTabId: string,
): string[] {
  return sessions
    .filter((s) => s.swarm?.coordinatorTabId === coordinatorTabId && s.swarm.role !== "coordinator")
    .map((s) => s.tabId);
}

/** Returns the linked nested planner tabId for a builder session, or null when none exists. */
export function planReviewPlannerTabId(
  sessions: readonly Pick<OwnedSessionRecord, "tabId" | "planReview">[],
  builderTabId: string,
): string | null {
  const planner = sessions.find(
    (s) => s.planReview?.role === "planner" && s.planReview.partnerTabId === builderTabId,
  );
  return planner?.tabId ?? null;
}
