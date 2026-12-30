import type {
  BackendState,
  OmpSettingEntry,
  OmpSettingsSnapshot,
  ProjectRecord,
} from "@omp-ui/core/types";
import {
  AGENT_PREWALK_AUTO_KEY,
  APPROVAL_SETTING_KEY,
  AUTH_ENCRYPT_KEY,
  COMPOSER_PREDICTION_ALTERNATIVES_KEY,
  COMPOSER_PREDICTION_TIMEOUT_MS_KEY,
  COMPOSER_PREDICTIONS_KEY,
  CONTEXT_FILES_EXTRA_KEY,
  DISPLAY_STEP_SUMMARIES_KEY,
  DISPLAY_USAGE_ENABLED_KEY,
  DISPLAY_USAGE_ITEMS_KEY,
  LIVE_AUTO_GAIN_KEY,
  LIVE_ECHO_CANCELLATION_KEY,
  LIVE_IDLE_STOP_MINUTES_KEY,
  LIVE_INPUT_DEVICE_KEY,
  LIVE_NOISE_SUPPRESSION_KEY,
  LIVE_MODEL_SETTING_KEY,
  LIVE_OUTPUT_DEVICE_KEY,
  LIVE_PROVIDER_SETTING_KEY,
  LIVE_VOICE_SETTING_KEY,
  MEMORY_SETTING_GROUP,
  OMP_MAX_CONCURRENCY_KEY,
  OMP_MODEL_ROLE_STORAGE_KEY,
  OMP_MODEL_ROLES_KEY,
  OMP_SETTING_GROUPS,
  OMP_SUBAGENT_MODELS_KEY,
  OMP_TELEMETRY_EXPORT_KEY,
  RESTRICTED_FOLDERS_KEY,
  SESSION_MAX_COST_KEY,
  SESSION_WARN_COST_KEY,
  SPEECH_CLOUD_SETTING_KEY,
  SPEECH_SPEED_SETTING_KEY,
  STATUS_LINE_SEGMENT_OPTIONS_KEY,
  TOOL_APPROVAL_POLICIES_KEY,
  TOOL_TEXT_TOOL_CALL_MODELS_KEY,
  TOOL_INTERCEPTOR_ENABLED_KEY,
  TOOL_INTERCEPTOR_RULES_KEY,
  TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY,
  TTS_LOCAL_SPEED_SETTING_KEY,
  UNPAUSED_PROVIDERS_KEY,
} from "@omp-ui/core/omp-settings-keys";
import { SETTLED_RETENTION_DEFAULT_DAYS } from "@omp-ui/core/settled-retention-constants";
import { DEFAULT_FONT_FAMILY_ID } from "../../lib/font-families";
import { DEFAULT_GLASS_CHROME_ID } from "../../lib/glass-chrome";
import { DEFAULT_TRANSCRIPT_WIDTH_ID } from "../../lib/transcript-width";
import { DEFAULT_TRANSCRIPT_STYLE_ID } from "../../lib/transcript-style";
import type { HostToolOverrides } from "@omp-ui/core/types";
import type { SettingsDomainId, SettingsScope } from "./catalog";

export interface SearchableSettingItem {
  id: string;
  domain: SettingsDomainId;
  subTab: string;
  scope: SettingsScope;
  source: "omp-ui" | "omp";
  title: string;
  hint: string;
  keywords: readonly string[];
  /** Present when backed by a scalar omp entry rendered inline in search results. */
  ompKey?: string;
  /** Optional omp entry reference when dynamically merged from snapshot. */
  ompEntry?: OmpSettingEntry;
  /** Current human-readable summary shown on search result cards. */
  currentValue?: string;
  /** True when the setting differs from shipped default (Global) or overrides Global (Project). */
  modified: boolean;
}

interface StaticSettingDef {
  id: string;
  domain: SettingsDomainId;
  subTab: string;
  scope: SettingsScope;
  source: "omp-ui" | "omp";
  title: string;
  hint: string;
  keywords: readonly string[];
  /** Hidden on remote projects if true. */
  localOnly?: boolean;
  /** Feature gate predicate. */
  visible?: (ctx: SearchBuildContext) => boolean;
  isModified: (ctx: SearchBuildContext) => boolean;
  currentValue?: (ctx: SearchBuildContext) => string | undefined;
}

export interface SearchBuildContext {
  state: BackendState | null;
  snapshot: OmpSettingsSnapshot | null;
  project: ProjectRecord | null;
  isRemote: boolean;
  councilEnabled: boolean;
  swarmEnabled: boolean;
  transcriptScale: number;
}

/** Maps each OMP_SETTING_GROUPS title to its new Global domain + sub-tab. */
export function domainForOmpGroupTitle(title: string): {
  domain: SettingsDomainId;
  subTab: string;
} {
  switch (title) {
    case "Background jobs":
    case "Notices":
    case "Misc":
      return { domain: "sessions", subTab: "lifecycle" };
    case "Context":
    case "Sharpshooter":
    case "Advisor":
      return { domain: "sessions", subTab: "context" };
    case "Display":
      return { domain: "appearance", subTab: "display" };
    case "Input":
    case "Terminal (Vim)":
      return { domain: "appearance", subTab: "keyboard" };
    case "Providers":
      return { domain: "models", subTab: "transport" };
    case "Subagents":
      return { domain: "models", subTab: "roles" };
    case "Git":
      return { domain: "safety", subTab: "approvals" };
    case "Tools":
    case "MCP daemon":
    case "Python":
    case "Language server":
      return { domain: "safety", subTab: "runtime" };
    case "Memory":
      return { domain: "memory", subTab: "memory" };
    default:
      return { domain: "safety", subTab: "runtime" };
  }
}

/** Maps custom omp keys outside OMP_SETTING_GROUPS to their new domain + sub-tab. */
const CUSTOM_OMP_KEY_ROUTE: Record<
  string,
  { domain: SettingsDomainId; subTab: string; title: string; keywords: readonly string[] }
> = {
  [SESSION_WARN_COST_KEY]: {
    domain: "models",
    subTab: "spend",
    title: "Spend warning (session.warnCost)",
    keywords: ["cost", "budget", "usd", "spend", "cap", "warn"],
  },
  [SESSION_MAX_COST_KEY]: {
    domain: "models",
    subTab: "spend",
    title: "Spend cap (session.maxCost)",
    keywords: ["cost", "budget", "usd", "spend", "cap", "limit", "max"],
  },
  [OMP_MODEL_ROLE_STORAGE_KEY]: {
    domain: "models",
    subTab: "roles",
    title: "Model role storage (modelRoleStorage)",
    keywords: ["roles", "storage", "global", "project", "session", "models", "preset"],
  },
  [OMP_MODEL_ROLES_KEY]: {
    domain: "models",
    subTab: "roles",
    title: "Model roles (modelRoles)",
    keywords: ["roles", "smol", "slow", "commit", "plan", "judge", "default", "models"],
  },
  [OMP_SUBAGENT_MODELS_KEY]: {
    domain: "models",
    subTab: "roles",
    title: "Subagent models (task.agentModelOverrides)",
    keywords: ["subagents", "task", "agent", "override", "models"],
  },
  [OMP_MAX_CONCURRENCY_KEY]: {
    domain: "models",
    subTab: "roles",
    title: "Subagent concurrency (task.maxConcurrency)",
    keywords: ["subagents", "parallel", "concurrency", "workers"],
  },
  [APPROVAL_SETTING_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Tool approval (tools.approvalMode)",
    keywords: ["approval", "yolo", "ask", "remember", "safety", "permissions"],
  },
  [TOOL_APPROVAL_POLICIES_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Computer control (tools.approval)",
    keywords: ["computer", "desktop", "control", "approval", "policy"],
  },
  [RESTRICTED_FOLDERS_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Restricted folders (tools.restrictedFolders)",
    keywords: ["restricted", "folders", "directories", "guard", "safety"],
  },
  [TOOL_TEXT_TOOL_CALL_MODELS_KEY]: {
    domain: "safety",
    subTab: "runtime",
    title: "Text tool call models (tools.textToolCallModels)",
    keywords: ["text", "tools", "in-band", "dangerous", "model", "allowlist", "text-tools"],
  },
  [TASK_AGENT_SPOTLIGHT_OVERRIDES_KEY]: {
    domain: "safety",
    subTab: "runtime",
    title: "Per-agent Spotlight (task.agentSpotlightOverrides)",
    keywords: ["spotlight", "subagent", "override", "agent", "find"],
  },
  [TOOL_INTERCEPTOR_ENABLED_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Tool interceptor (toolInterceptor.enabled)",
    keywords: ["interceptor", "rules", "hook", "guard", "safety"],
  },
  [TOOL_INTERCEPTOR_RULES_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Tool interceptor rules (toolInterceptor.rules)",
    keywords: ["interceptor", "rules", "guard", "safety"],
  },
  [AUTH_ENCRYPT_KEY]: {
    domain: "safety",
    subTab: "approvals",
    title: "Encrypt credentials at rest (auth.encrypt)",
    keywords: ["auth", "encrypt", "credentials", "security", "key"],
  },
  [CONTEXT_FILES_EXTRA_KEY]: {
    domain: "sessions",
    subTab: "context",
    title: "Extra context files (contextFiles.extra)",
    keywords: ["context", "files", "instructions", "agents.md", "claude.md"],
  },
  [AGENT_PREWALK_AUTO_KEY]: {
    domain: "sessions",
    subTab: "context",
    title: "Per-agent prewalk (task.agentPrewalkAuto)",
    keywords: ["prewalk", "subagent", "judge", "context"],
  },
  [UNPAUSED_PROVIDERS_KEY]: {
    domain: "models",
    subTab: "providers",
    title: "Paused providers (auth.unpausedProviders)",
    keywords: ["providers", "paused", "unpaused", "auth"],
  },
  [LIVE_PROVIDER_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live voice provider (live.provider)",
    keywords: ["live", "voice", "provider", "codex", "stencil", "cloud", "auto", "realtime"],
  },
  [LIVE_MODEL_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live voice model (live.model)",
    keywords: ["grok", "voice", "live", "stencil", "model", "gpt-live"],
  },
  [LIVE_VOICE_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live voice (live.voice)",
    keywords: ["voice", "timbre", "codex", "realtime", "speech", "audio"],
  },
  [SPEECH_CLOUD_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Cloud speech (speech.cloud)",
    keywords: ["voice", "speech", "tts", "cloud", "phonon"],
  },
  [SPEECH_SPEED_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Speech speed (speech.speed)",
    keywords: ["voice", "speech", "speed", "tts"],
  },
  [TTS_LOCAL_SPEED_SETTING_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Local speech speed (tts.localSpeed)",
    keywords: ["voice", "speech", "tts", "local", "speed"],
  },
  [LIVE_INPUT_DEVICE_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live microphone (live.inputDevice)",
    keywords: ["live", "voice", "microphone", "input", "device", "audio", "speaker", "system default"],
  },
  [LIVE_OUTPUT_DEVICE_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live speaker (live.outputDevice)",
    keywords: ["live", "voice", "speaker", "output", "device", "audio", "microphone", "system default"],
  },
  [LIVE_ECHO_CANCELLATION_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live echo cancellation (live.echoCancellation)",
    keywords: ["live", "voice", "echo", "cancellation", "aec", "microphone", "audio", "headphones"],
  },
  [LIVE_NOISE_SUPPRESSION_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live noise suppression (live.noiseSuppression)",
    keywords: ["live", "voice", "noise", "suppression", "microphone", "audio"],
  },
  [LIVE_AUTO_GAIN_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live auto gain (live.autoGain)",
    keywords: ["live", "voice", "gain", "microphone", "audio", "volume"],
  },
  [LIVE_IDLE_STOP_MINUTES_KEY]: {
    domain: "appearance",
    subTab: "notifications",
    title: "Live idle auto-stop (live.idleStopMinutes)",
    keywords: ["live", "voice", "idle", "stop", "timeout", "minutes", "billing", "auto"],
  },
  [STATUS_LINE_SEGMENT_OPTIONS_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Status line segments (statusLine.segmentOptions)",
    keywords: ["status", "line", "tui", "segments", "display"],
  },
  [COMPOSER_PREDICTIONS_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Composer predictions (composer.predictions)",
    keywords: ["composer", "predictions", "autocomplete", "ghost", "tab"],
  },
  [COMPOSER_PREDICTION_ALTERNATIVES_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Composer prediction alternatives (composer.predictionAlternatives)",
    keywords: ["composer", "predictions", "alternatives"],
  },
  [COMPOSER_PREDICTION_TIMEOUT_MS_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Composer prediction timeout (composer.predictionTimeoutMs)",
    keywords: ["composer", "predictions", "timeout", "slow", "provider"],
  },
  // omp 19.4.11 (issue #1689): StepSummariesSection owns the row, gated on
  // display.showTokenUsage, so the generic group route does not carry it.
  [DISPLAY_USAGE_ENABLED_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Usage lines (display.usage.enabled)",
    keywords: ["usage", "tokens", "cost", "ttft", "duration", "turn", "request", "display"],
  },
  [DISPLAY_USAGE_ITEMS_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Usage items (display.usage.items)",
    keywords: ["usage", "tokens", "cost", "ttft", "duration", "turn", "request", "display"],
  },
  [DISPLAY_STEP_SUMMARIES_KEY]: {
    domain: "appearance",
    subTab: "display",
    title: "Step summaries (display.stepSummaries)",
    keywords: ["step", "summary", "summaries", "caption", "usage", "tiny", "display"],
  },
  [OMP_TELEMETRY_EXPORT_KEY]: {
    domain: "system",
    subTab: "privacy",
    title: "Telemetry export (telemetry.otlpExportEnabled)",
    keywords: ["telemetry", "otlp", "privacy", "export", "metrics"],
  },
};

const SCALAR_OMP_KEYS: ReadonlySet<string> = new Set([
  ...OMP_SETTING_GROUPS.flatMap((g) => g.keys),
  ...MEMORY_SETTING_GROUP.keys,
  DISPLAY_USAGE_ENABLED_KEY,
  OMP_TELEMETRY_EXPORT_KEY,
]);

const STATIC_SETTINGS: readonly StaticSettingDef[] = [
  // ---- Global: Sessions ----
  {
    id: "default-session-mode",
    domain: "sessions",
    subTab: "defaults",
    scope: "global",
    source: "omp-ui",
    title: "Default session mode",
    hint: "Native transcript or embedded terminal for new sessions.",
    keywords: ["mode", "native", "terminal", "pty", "rpc-ui", "session"],
    isModified: ({ state }) => state !== null && state.defaultMode !== "pty",
    currentValue: ({ state }) => (state?.defaultMode === "rpc-ui" ? "Native" : "Terminal"),
  },
  {
    id: "default-agent-mode",
    domain: "sessions",
    subTab: "defaults",
    scope: "global",
    source: "omp-ui",
    title: "Default agent mode",
    hint: "Plan (read-only exploration) or Build (editing enabled) for new native sessions.",
    keywords: ["plan", "build", "agent", "mode", "read-only"],
    isModified: ({ state }) => state !== null && state.defaultAgentMode !== "plan",
    currentValue: ({ state }) => (state?.defaultAgentMode === "build" ? "Build" : "Plan"),
  },
  {
    id: "default-workspace",
    domain: "sessions",
    subTab: "defaults",
    scope: "global",
    source: "omp-ui",
    title: "Default workspace",
    hint: "Shared checkout or automatic git worktree isolation for new Build sessions.",
    keywords: ["workspace", "worktree", "checkout", "auto", "branch"],
    isModified: ({ state }) => state !== null && state.workspacePolicy !== "auto",
    currentValue: ({ state }) => state?.workspacePolicy ?? "auto",
  },
  {
    id: "plan-format",
    domain: "sessions",
    subTab: "defaults",
    scope: "global",
    source: "omp-ui",
    title: "Plan format",
    hint: "HTML or Markdown format for proposed plans.",
    keywords: ["plan", "html", "markdown", "format", "review"],
    isModified: ({ state }) => state !== null && state.planFormat !== "html",
    currentValue: ({ state }) => (state?.planFormat === "md" ? "Markdown" : "HTML"),
  },
  {
    id: "default-auto-thinking",
    domain: "sessions",
    subTab: "defaults",
    scope: "global",
    source: "omp-ui",
    title: "Default auto thinking",
    hint: "Start new sessions on omp's automatic thinking selector.",
    keywords: ["thinking", "reasoning", "auto", "effort"],
    isModified: ({ state }) => state !== null && state.defaultAutoThinking === false,
    currentValue: ({ state }) => (state?.defaultAutoThinking === true ? "On" : "Off"),
  },
  {
    id: "hibernate-idle",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Hibernate idle sessions",
    hint: "Stop idle native session processes after a quiet window.",
    keywords: ["hibernate", "idle", "sleep", "process", "memory", "timeout"],
    isModified: ({ state }) => state !== null && (state.hibernateIdleMinutes ?? 0) !== 0,
    currentValue: ({ state }) => {
      const m = state?.hibernateIdleMinutes ?? 0;
      return m === 0 ? "Off" : `${m} min`;
    },
  },
  {
    id: "auto-settle-pr",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Settle sessions when their pull requests merge",
    hint: "Automatically settle worktree sessions once all linked pull requests merge.",
    keywords: ["settle", "pr", "pull request", "merge", "github", "worktree"],
    isModified: ({ state }) => state !== null && state.autoSettleMergedPullRequests === false,
    currentValue: ({ state }) => (state?.autoSettleMergedPullRequests === false ? "Off" : "On"),
  },
  {
    id: "settled-retention",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Auto-prune settled sessions",
    hint: "Delete settled sessions automatically after a configurable retention window.",
    keywords: ["prune", "retention", "settled", "cleanup", "delete", "days", "auto-prune"],
    isModified: ({ state }) =>
      state !== null && state.settledRetentionDays !== SETTLED_RETENTION_DEFAULT_DAYS,
    currentValue: ({ state }) => {
      const days = state?.settledRetentionDays;
      if (days === null || days === undefined) return "Off";
      return days === 1 ? "1 day" : `${days} days`;
    },
  },
  {
    id: "stream-stall-watchdog",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Stream-stall watchdog",
    hint: "Abort a silent running turn after a configurable timeout.",
    keywords: ["stall", "watchdog", "timeout", "hang", "stream", "abort"],
    isModified: ({ state }) => state !== null && (state.streamStallAbortSeconds ?? 600) !== 600,
    currentValue: ({ state }) => {
      const s = state?.streamStallAbortSeconds ?? 600;
      return s === 0 ? "Off" : `${Math.round(s / 60)} min`;
    },
  },
  {
    id: "stall-auto-continue",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Stall auto-continue",
    hint: "Automatically send a bounded continuation after a stream-stall abort.",
    keywords: ["stall", "continue", "recover", "retry"],
    isModified: ({ state }) => state !== null && state.stallAutoContinue === false,
    currentValue: ({ state }) => (state?.stallAutoContinue === false ? "Off" : "On"),
  },
  {
    id: "skip-delete-confirmation",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Skip the delete confirmation",
    hint: "Delete sessions immediately without a confirmation dialog.",
    keywords: ["delete", "confirm", "confirmation", "prompt"],
    isModified: ({ state }) => state?.skipDeleteConfirmation === true,
    currentValue: ({ state }) => (state?.skipDeleteConfirmation === true ? "On" : "Off"),
  },
  {
    id: "skip-settle-confirmation",
    domain: "sessions",
    subTab: "lifecycle",
    scope: "global",
    source: "omp-ui",
    title: "Skip the confirmation before settling a running session",
    hint: "Settle mid-turn sessions immediately without confirming.",
    keywords: ["settle", "terminate", "confirm", "running", "interrupt"],
    isModified: ({ state }) => state?.skipTerminateConfirmation === true,
    currentValue: ({ state }) => (state?.skipTerminateConfirmation === true ? "On" : "Off"),
  },
  {
    id: "default-compaction-method",
    domain: "sessions",
    subTab: "context",
    scope: "global",
    source: "omp-ui",
    title: "Default compaction method",
    hint: "Preferred first compaction method for new native sessions.",
    keywords: ["compaction", "compact", "handoff", "snapcompact", "shake", "soft", "context"],
    isModified: ({ state }) => (state?.defaultCompactionMethod ?? null) !== null,
    currentValue: ({ state }) => state?.defaultCompactionMethod ?? "Default (omp)",
  },
  {
    id: "advisor-auto-reply",
    domain: "sessions",
    subTab: "context",
    scope: "global",
    source: "omp-ui",
    title: "Advisor auto-reply",
    hint: "Automatically answer late advisor comments that arrive after a turn ends.",
    keywords: ["advisor", "auto", "reply", "watchdog", "review"],
    isModified: ({ state }) => state !== null && state.advisorAutoReply === false,
    currentValue: ({ state }) => (state?.advisorAutoReply === false ? "Off" : "On"),
  },
  {
    id: "default-advisor",
    domain: "sessions",
    subTab: "context",
    scope: "global",
    source: "omp-ui",
    title: "Default advisor",
    hint: "Start new sessions with the advisor running by default.",
    keywords: ["advisor", "default", "watchdog"],
    isModified: ({ state }) => state?.defaultAdvisor === true,
    currentValue: ({ state }) => (state?.defaultAdvisor === true ? "On" : "Off"),
  },

  // ---- Global: Appearance & Input ----
  {
    id: "themes",
    domain: "appearance",
    subTab: "themes",
    scope: "global",
    source: "omp-ui",
    title: "Themes",
    hint: "Curated, stored, and repository color themes, backdrops, and theme editor.",
    keywords: ["theme", "dark", "light", "system", "colors", "backdrop", "vscode", "import"],
    isModified: ({ state }) =>
      state !== null && (state.themeMode !== "fixed" || state.themeId !== "graphite"),
    currentValue: ({ state }) => state?.themeId ?? "graphite",
  },
  {
    id: "font-family",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Font family",
    hint: "Interface, prose, and monospace typeface preset.",
    keywords: ["font", "typeface", "ubuntu", "jetbrains", "typography"],
    isModified: ({ state }) =>
      state?.fontFamilyId !== undefined && state.fontFamilyId !== DEFAULT_FONT_FAMILY_ID,
    currentValue: ({ state }) => state?.fontFamilyId ?? DEFAULT_FONT_FAMILY_ID,
  },
  {
    id: "transcript-width",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Transcript width",
    hint: "Maximum column width for native transcripts and the composer card.",
    keywords: ["width", "column", "wide", "full", "compact", "measure", "transcript"],
    isModified: ({ state }) =>
      state?.transcriptWidth !== undefined && state.transcriptWidth !== DEFAULT_TRANSCRIPT_WIDTH_ID,
    currentValue: ({ state }) => state?.transcriptWidth ?? DEFAULT_TRANSCRIPT_WIDTH_ID,
  },
  {
    id: "transcript-style",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Transcript style",
    hint: "Detailed flow or Clean folded intermediate work.",
    keywords: ["style", "clean", "detailed", "transcript", "fold"],
    isModified: ({ state }) =>
      state?.transcriptStyle !== undefined && state.transcriptStyle !== DEFAULT_TRANSCRIPT_STYLE_ID,
    currentValue: ({ state }) => state?.transcriptStyle ?? DEFAULT_TRANSCRIPT_STYLE_ID,
  },
  {
    id: "transcript-text-size",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Transcript text size",
    hint: "Zoom scale for native transcripts.",
    keywords: ["text", "size", "zoom", "font", "scale", "transcript"],
    isModified: ({ transcriptScale }) => transcriptScale !== 1,
    currentValue: ({ transcriptScale }) => `${Math.round(transcriptScale * 100)}%`,
  },
  {
    id: "glass-chrome",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Glass chrome",
    hint: "Translucent blur level for sidebar, rail, composer, and dialogs.",
    keywords: ["glass", "blur", "frosted", "subtle", "chrome", "opacity"],
    isModified: ({ state }) =>
      state?.glassChrome !== undefined && state.glassChrome !== DEFAULT_GLASS_CHROME_ID,
    currentValue: ({ state }) => state?.glassChrome ?? DEFAULT_GLASS_CHROME_ID,
  },
  {
    id: "animate-backdrops",
    domain: "appearance",
    subTab: "display",
    scope: "global",
    source: "omp-ui",
    title: "Animate backdrops",
    hint: "Allow animated scene or video theme backdrops to play.",
    keywords: ["animate", "motion", "backdrop", "video", "gpu"],
    isModified: ({ state }) => state?.backdropMotion === false,
    currentValue: ({ state }) => (state?.backdropMotion === false ? "Off" : "On"),
  },
  {
    id: "session-rows",
    domain: "appearance",
    subTab: "rows",
    scope: "global",
    source: "omp-ui",
    title: "Session rows",
    hint: "Customize sidebar session row density, metadata, and badges.",
    keywords: ["sidebar", "rows", "density", "list", "metadata", "sessions"],
    isModified: () => false,
  },
  {
    id: "desktop-notifications",
    domain: "appearance",
    subTab: "notifications",
    scope: "global",
    source: "omp-ui",
    title: "Desktop notifications",
    hint: "OS notifications when a background session finishes or needs attention.",
    keywords: ["notifications", "alerts", "banners", "os", "desktop"],
    isModified: ({ state }) => state !== null && state.desktopNotifications === false,
    currentValue: ({ state }) => (state?.desktopNotifications === false ? "Off" : "On"),
  },
  {
    id: "desktop-notification-sounds",
    domain: "appearance",
    subTab: "notifications",
    scope: "global",
    source: "omp-ui",
    title: "Desktop notification sounds",
    hint: "Play synthesized audio cues alongside desktop notifications.",
    keywords: ["sounds", "audio", "chime", "cue", "notifications"],
    isModified: ({ state }) => state !== null && state.desktopNotificationSounds === false,
    currentValue: ({ state }) => (state?.desktopNotificationSounds === false ? "Off" : "On"),
  },
  {
    id: "voice-input",
    domain: "appearance",
    subTab: "notifications",
    scope: "global",
    source: "omp-ui",
    title: "Voice input & dictation",
    hint: "Microphone button, audio device selection, and speech-to-text model.",
    keywords: ["voice", "dictation", "microphone", "audio", "stt", "speech"],
    isModified: ({ state }) =>
      state?.voiceInputEnabled === true ||
      (state?.sttModel ?? null) !== null ||
      (state?.audioInputDevice ?? null) !== null ||
      (state?.audioOutputDevice ?? null) !== null,
    currentValue: ({ state }) => (state?.voiceInputEnabled === true ? "On" : "Off"),
  },
  {
    id: "keyboard-shortcuts",
    domain: "appearance",
    subTab: "keyboard",
    scope: "global",
    source: "omp-ui",
    title: "Keyboard shortcuts",
    hint: "Customize app hotkeys and chord bindings.",
    keywords: ["keyboard", "hotkeys", "shortcuts", "keybindings", "chords"],
    isModified: ({ state }) =>
      state?.keybindings !== undefined && Object.keys(state.keybindings).length > 0,
  },

  // ---- Global: Models & Providers ----
  {
    id: "providers",
    domain: "models",
    subTab: "providers",
    scope: "global",
    source: "omp-ui",
    title: "Provider keys & sign-ins",
    hint: "API keys, OAuth subscriptions, web search order, and Carry sign-ins.",
    keywords: ["providers", "api", "key", "oauth", "login", "anthropic", "openai", "google", "search"],
    isModified: () => false,
  },
  {
    id: "subagent-model-inherit",
    domain: "models",
    subTab: "roles",
    scope: "global",
    source: "omp-ui",
    title: "Subagents inherit the session model",
    hint: "Spawn subagents on the parent session's model unless overridden.",
    keywords: ["subagents", "inherit", "session", "model", "default"],
    isModified: ({ state }) => state !== null && state.subagentModelInheritByDefault === false,
    currentValue: ({ state }) => (state?.subagentModelInheritByDefault === false ? "Off" : "On"),
  },

  // ---- Global: Tools & Safety ----
  {
    id: "global-mcp",
    domain: "safety",
    subTab: "mcp",
    scope: "global",
    source: "omp-ui",
    title: "MCP servers",
    hint: "Enable or disable discovered MCP servers globally in omp-ui preferences.",
    keywords: ["mcp", "servers", "tools", "disable", "enable", "global"],
    isModified: ({ state }) => (state?.mcpDisabled?.length ?? 0) > 0,
    currentValue: ({ state }) => {
      const count = state?.mcpDisabled?.length ?? 0;
      return count > 0 ? `${count} disabled` : "All enabled";
    },
  },
  {
    id: "render-ui-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "OpenUI cards",
    hint: "Register omp-ui_render_ui and proactive OpenUI guidance on new sessions.",
    keywords: ["openui", "render_ui", "cards", "charts", "tables", "host", "tools"],
    isModified: ({ state }) => state !== null && state.renderUiAgentAccess === false,
    currentValue: ({ state }) => (state?.renderUiAgentAccess !== false ? "On" : "Off"),
  },
  {
    id: "render-html-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "HTML artifacts",
    hint: "Register omp-ui_render_html for custom HTML/Canvas/SVG visuals and Artifacts.",
    keywords: ["html", "render_html", "artifacts", "canvas", "svg", "host", "tools"],
    isModified: ({ state }) => state !== null && state.renderHtmlAgentAccess === false,
    currentValue: ({ state }) => (state?.renderHtmlAgentAccess !== false ? "On" : "Off"),
  },
  {
    id: "session-tools-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Session tools",
    hint: "Register omp-ui_session_* so sessions can start and manage child sessions.",
    keywords: ["session", "dispatch", "fleet", "spawn", "child", "host", "tools"],
    isModified: ({ state }) => state?.sessionToolsAgentAccess === true,
    currentValue: ({ state }) => (state?.sessionToolsAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "project-tools-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Project tools",
    hint: "Register omp-ui_project_list and omp-ui_project_add on new sessions.",
    keywords: ["project", "project_list", "project_add", "clone", "register", "host", "tools"],
    isModified: ({ state }) => state?.projectToolsAgentAccess === true,
    currentValue: ({ state }) => (state?.projectToolsAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "device-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Agents can use devices",
    hint: "Allow sessions to drive the tab's bound device emulator via omp-ui_device.",
    keywords: ["device", "emulator", "android", "mobile", "agent", "host"],
    isModified: ({ state }) => state?.deviceAgentAccess === true,
    currentValue: ({ state }) => (state?.deviceAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "theme-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Agents can change themes",
    hint: "Expose omp-ui_theme_save, _list, and _set tools to sessions.",
    keywords: ["theme", "agent", "host", "access", "tools"],
    isModified: ({ state }) => state !== null && state.themeAgentAccess === false,
    currentValue: ({ state }) => (state?.themeAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "issue-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Agents can draft issues",
    hint: "Expose omp-ui_issue_draft and omp-ui_issue_file tools to sessions.",
    keywords: ["issue", "github", "draft", "bug", "agent", "host"],
    isModified: ({ state }) => state?.issueAgentAccess === true,
    currentValue: ({ state }) => (state?.issueAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "secret-agent-access",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Agents can request session secrets",
    hint: "Expose omp-ui_secret_exec and omp-ui_secret_http for ephemeral per-session secrets.",
    keywords: ["secret", "credentials", "token", "env", "agent", "host"],
    isModified: ({ state }) => state?.secretAgentAccess === true,
    currentValue: ({ state }) => (state?.secretAgentAccess === true ? "On" : "Off"),
  },
  {
    id: "editor-allow-outside-project",
    domain: "safety",
    subTab: "host-access",
    scope: "global",
    source: "omp-ui",
    title: "Allow Editor pane outside project root",
    hint: "Open files outside the project read-only in the Editor pane and unlock editing with the pencil button.",
    keywords: ["editor", "outside", "project", "root", "guard", "read-only", "files", "path"],
    isModified: ({ state }) => state?.editorAllowOutsideProject === true,
    currentValue: ({ state }) => (state?.editorAllowOutsideProject === true ? "On" : "Off"),
  },
  {
    id: "firefox-companion",
    domain: "features",
    subTab: "experimental",
    scope: "global",
    source: "omp-ui",
    title: "Firefox Companion (experimental)",
    hint: "Pair existing Firefox profiles over local loopback to share selected tabs and containers with a session.",
    keywords: ["firefox", "companion", "browser", "profile", "container", "extension", "addon", "experimental"],
    localOnly: true,
    isModified: () => false,
    currentValue: () => "Experimental",
  },

  // ---- Global: Memory & Vault ----
  {
    id: "knowledge-vault",
    domain: "memory",
    subTab: "vault",
    scope: "global",
    source: "omp-ui",
    title: "Knowledge vault",
    hint: "Obsidian vault registration, default write vault, and note voice.",
    keywords: ["vault", "obsidian", "notes", "wikilink", "knowledge", "voice"],
    isModified: ({ state }) =>
      (state?.vaultRegistry?.vaults.length ?? 0) > 0 ||
      (state?.vaultNoteVoice ?? "user") !== "user",
    currentValue: ({ state }) => {
      const count = state?.vaultRegistry?.vaults.length ?? 0;
      return count > 0 ? `${count} vault${count === 1 ? "" : "s"}` : "None";
    },
  },

  // ---- Global: Capabilities ----
  {
    id: "council",
    domain: "features",
    subTab: "council-swarm",
    scope: "global",
    source: "omp-ui",
    title: "Council",
    hint: "Enable /council multi-model reviews and configure the global roster.",
    keywords: ["council", "review", "roster", "models", "members"],
    isModified: ({ state }) => state?.councilEnabled === true,
    currentValue: ({ state }) => (state?.councilEnabled === true ? "On" : "Off"),
  },
  {
    id: "swarm",
    domain: "features",
    subTab: "council-swarm",
    scope: "global",
    source: "omp-ui",
    title: "Swarm",
    hint: "Enable /swarm multi-agent orchestration, default spend cap, and role models.",
    keywords: ["swarm", "workers", "coordinator", "verifier", "orchestration"],
    isModified: ({ state }) => state?.swarmEnabled === true,
    currentValue: ({ state }) => (state?.swarmEnabled === true ? "On" : "Off"),
  },
  {
    id: "routines",
    domain: "features",
    subTab: "routines-artifacts",
    scope: "global",
    source: "omp-ui",
    title: "Routines",
    hint: "Host-local cron schedules and default routine spend warning/cap.",
    keywords: ["routines", "cron", "schedule", "background", "automation"],
    isModified: ({ state }) =>
      state?.routinesEnabled === true ||
      (state?.routineWarnCostUsd ?? 2) !== 2 ||
      (state?.routineMaxCostUsd ?? 5) !== 5,
    currentValue: ({ state }) => (state?.routinesEnabled === true ? "On" : "Off"),
  },
  {
    id: "artifacts",
    domain: "features",
    subTab: "routines-artifacts",
    scope: "global",
    source: "omp-ui",
    title: "Artifacts",
    hint: "Artifact library flag and interactive HTML artifact scripts.",
    keywords: ["artifacts", "html", "scripts", "library", "figures"],
    isModified: ({ state }) =>
      state !== null && (state.artifactLibraryEnabled === false || state.htmlArtifactScripts === false),
    currentValue: ({ state }) => (state?.artifactLibraryEnabled === true ? "On" : "Off"),
  },
  {
    id: "experimental",
    domain: "features",
    subTab: "experimental",
    scope: "global",
    source: "omp-ui",
    title: "Experimental features",
    hint: "Experiments lab (beta), Autoresearch bridge (beta) and Persistent Agents.",
    keywords: ["experimental", "lab", "autoresearch", "beta", "persistent agents", "stop all", "isolation"],
    isModified: ({ state }) =>
      state?.experimentsEnabled === true || state?.autoresearchEnabled === true ||
      (state?.agentFeatures?.override ?? state?.persistentAgentsEnabled) === true,
    currentValue: ({ state }) =>
      state?.experimentsEnabled || state?.autoresearchEnabled ||
      (state?.agentFeatures?.override ?? state?.persistentAgentsEnabled) ? "Enabled" : "Off",
  },

  // ---- Global: Fleet & Network ----
  {
    id: "remote-access",
    domain: "network",
    subTab: "remote",
    scope: "global",
    source: "omp-ui",
    title: "Remote access & MCP endpoint",
    hint: "Web server bind, port, password, pairing QR, and MCP endpoint.",
    keywords: ["remote", "lan", "server", "port", "qr", "password", "token", "mcp", "endpoint"],
    isModified: () => false,
  },
  {
    id: "remote-instances",
    domain: "network",
    subTab: "remote-instances",
    scope: "global",
    source: "omp-ui",
    title: "Remote instances & Fleet access",
    hint: "Joined machines, fleet access grants, ceilings, and project roots.",
    keywords: ["fleet", "remote", "instances", "machines", "grants", "join", "ssh"],
    isModified: ({ state }) => (state?.remoteInstances.length ?? 0) > 0,
    currentValue: ({ state }) => {
      const n = state?.remoteInstances.length ?? 0;
      return n > 0 ? `${n} joined` : "None";
    },
  },
  {
    id: "webhooks",
    domain: "network",
    subTab: "webhooks",
    scope: "global",
    source: "omp-ui",
    title: "Webhooks",
    hint: "Incoming HTTP webhook endpoints, secrets, and audit log.",
    keywords: ["webhooks", "http", "events", "trigger", "secret"],
    isModified: () => false,
  },

  // ---- Global: System & Privacy ----
  {
    id: "updates",
    domain: "system",
    subTab: "updates",
    scope: "global",
    source: "omp-ui",
    title: "Updates & About",
    hint: "omp-ui and omp release checks, update train, auto-upgrade, and version info.",
    keywords: ["updates", "version", "about", "train", "nightly", "stable", "upgrade", "omp"],
    isModified: ({ state }) =>
      state !== null &&
      (state.appUpdateTrain !== "stable" ||
        state.appUpdateCheckOnLaunch === false ||
        state.ompAutoUpgrade === false),
    currentValue: ({ state }) => state?.appUpdateTrain ?? "stable",
  },
  {
    id: "privacy-telemetry",
    domain: "system",
    subTab: "privacy",
    scope: "global",
    source: "omp-ui",
    title: "Usage telemetry",
    hint: "Share hourly model/provider usage and theme usage.",
    keywords: ["privacy", "telemetry", "analytics", "posthog", "usage", "opt-out"],
    isModified: ({ state }) =>
      state !== null &&
      (state.telemetryModelsEnabled === false || state.telemetryThemesEnabled === false),
    currentValue: ({ state }) => (state?.telemetryModelsEnabled === false ? "Opted out" : "On"),
  },
  {
    id: "advanced",
    domain: "system",
    subTab: "advanced",
    scope: "global",
    source: "omp-ui",
    title: "Advanced diagnostics & browser data",
    hint: "Export diagnostic bundle and clear browser pane storage.",
    keywords: ["advanced", "diagnostics", "bundle", "logs", "clear", "browser", "cookies"],
    isModified: () => false,
  },

  // ---- Project scope ----
  {
    id: "project-workspace",
    domain: "sessions",
    subTab: "workspace",
    scope: "project",
    source: "omp-ui",
    title: "Project default workspace & worktree setup",
    hint: "Override workspace policy, gitignored copy paths, and post-create hook.",
    keywords: ["workspace", "worktree", "checkout", "copy", "symlink", "post-create", "setup"],
    isModified: ({ project }) =>
      project !== null &&
      (project.workspacePolicy != null || project.worktreeSetup != null),
    currentValue: ({ project }) => project?.workspacePolicy ?? "Inherit",
  },
  {
    id: "project-advisors",
    domain: "sessions",
    subTab: "advisors",
    scope: "project",
    source: "omp-ui",
    title: "Project advisors (WATCHDOG.yml)",
    hint: "Edit this project's advisor roster.",
    keywords: ["advisors", "watchdog", "roster", "review"],
    isModified: () => false,
  },
  {
    id: "project-browser",
    domain: "sessions",
    subTab: "browser",
    scope: "project",
    source: "omp-ui",
    title: "Browser clock",
    hint: "Show date/time header and stamp screenshots in this project's browser pane.",
    keywords: ["browser", "clock", "timestamp", "screenshot"],
    isModified: ({ project }) => project?.browserClock === true,
    currentValue: ({ project }) => (project?.browserClock === true ? "On" : "Off"),
  },
  {
    id: "project-icon",
    domain: "sessions",
    subTab: "browser",
    scope: "project",
    source: "omp-ui",
    title: "Project icon",
    hint: "Custom avatar or initials shown in the sidebar for this project.",
    keywords: ["icon", "avatar", "logo", "image", "initials"],
    isModified: ({ project }) => project?.icon != null,
    currentValue: ({ project }) => (project?.icon != null ? "Custom" : "Initials"),
  },
  {
    id: "project-host-tools",
    domain: "safety",
    subTab: "host-tools",
    scope: "project",
    source: "omp-ui",
    title: "omp-ui tools",
    hint: "Override OpenUI cards, HTML artifacts, session tools, and project tools for this project or Chat.",
    keywords: ["omp-ui", "host", "tools", "render_ui", "render_html", "session", "project", "override"],
    isModified: ({ project }) =>
      project !== null &&
      project.hostToolOverrides != null &&
      Object.keys(project.hostToolOverrides).length > 0,
  },
  {
    id: "project-models",
    domain: "models",
    subTab: "models",
    scope: "project",
    source: "omp-ui",
    title: "Project default models",
    hint: "Standing main and advisor model pins for sessions in this project.",
    keywords: ["models", "default", "pin", "main", "advisor"],
    isModified: ({ project }) =>
      project !== null &&
      (project.defaultModel != null || project.defaultAdvisorModel != null),
    currentValue: ({ project }) => project?.defaultModel ?? "Inherit",
  },
  {
    id: "project-subagents-spend",
    domain: "models",
    subTab: "subagents",
    scope: "project",
    source: "omp",
    title: "Project subagents & spend caps",
    hint: "Project-layer overrides in .omp/config.yml for subagent models, concurrency, and spend caps.",
    keywords: ["subagents", "concurrency", "spend", "cap", "cost", "budget", "project"],
    localOnly: true,
    isModified: ({ snapshot }) =>
      snapshot?.entries.some(
        (e) =>
          (e.key === OMP_SUBAGENT_MODELS_KEY ||
            e.key === OMP_MAX_CONCURRENCY_KEY ||
            e.key === SESSION_WARN_COST_KEY ||
            e.key === SESSION_MAX_COST_KEY) &&
          e.layer === "project",
      ) ?? false,
  },
  {
    id: "project-mcp",
    domain: "safety",
    subTab: "mcp",
    scope: "project",
    source: "omp-ui",
    title: "Project MCP servers",
    hint: "Override global MCP server preferences for this project without editing repo files.",
    keywords: ["mcp", "servers", "tools", "project", "override"],
    isModified: ({ project }) =>
      project?.mcpOverrides != null && Object.keys(project.mcpOverrides).length > 0,
    currentValue: ({ project }) => {
      const count = project?.mcpOverrides != null ? Object.keys(project.mcpOverrides).length : 0;
      return count === 0 ? "Default" : count === 1 ? "1 override" : `${count} overrides`;
    },
  },
  {
    id: "project-skills",
    domain: "safety",
    subTab: "skills",
    scope: "project",
    source: "omp",
    title: "Project skills",
    hint: "Skill enablement in this project's .omp/config.yml.",
    keywords: ["skills", "capabilities", "project"],
    isModified: () => false,
  },
  {
    id: "project-tools",
    domain: "safety",
    subTab: "tools",
    scope: "project",
    source: "omp",
    title: "Project tools",
    hint: "Tool enable settings for this project's scope.",
    keywords: ["tools", "capabilities", "project", "media", "image", "speech", "eval"],
    isModified: () => false,
  },
  {
    id: "project-approval",
    domain: "safety",
    subTab: "approval",
    scope: "project",
    source: "omp",
    title: "Project tool approval",
    hint: "Override tools.approvalMode in this project's .omp/config.yml.",
    keywords: ["approval", "yolo", "ask", "safety", "permissions", "project"],
    localOnly: true,
    isModified: ({ snapshot }) =>
      snapshot?.entries.some((e) => e.key === APPROVAL_SETTING_KEY && e.layer === "project") ??
      false,
  },
  {
    id: "project-knowledge",
    domain: "memory",
    subTab: "knowledge",
    scope: "project",
    source: "omp-ui",
    title: "Knowledge home",
    hint: "Choose whether this project saves notes to repo docs, a vault, or both.",
    keywords: ["knowledge", "vault", "docs", "notes", "obsidian", "home"],
    isModified: ({ project }) => project?.knowledgeHome != null,
    currentValue: ({ project }) => project?.knowledgeHome?.home ?? "Default",
  },
  {
    id: "project-council",
    domain: "features",
    subTab: "council",
    scope: "project",
    source: "omp-ui",
    title: "Project council roster",
    hint: "Override the global /council member roster for this project.",
    keywords: ["council", "roster", "review", "members"],
    visible: ({ councilEnabled }) => councilEnabled,
    isModified: () => false,
  },
  {
    id: "project-swarm",
    domain: "features",
    subTab: "swarm",
    scope: "project",
    source: "omp-ui",
    title: "Project swarm role models",
    hint: "Override global /swarm role defaults for this project.",
    keywords: ["swarm", "coordinator", "worker", "verifier", "models"],
    visible: ({ swarmEnabled }) => swarmEnabled,
    isModified: ({ project }) =>
      project?.swarmModels != null && Object.keys(project.swarmModels).length > 0,
  },
];

/** Builds the merged search index for the active scope (app settings + live omp snapshot). */
export function buildSearchIndex(
  scope: SettingsScope,
  ctx: SearchBuildContext,
): SearchableSettingItem[] {
  const items: SearchableSettingItem[] = [];

  for (const def of STATIC_SETTINGS) {
    if (def.scope !== scope) continue;
    if (def.localOnly && ctx.isRemote) continue;
    if (def.visible && !def.visible(ctx)) continue;
    items.push({
      id: def.id,
      domain: def.domain,
      subTab: def.subTab,
      scope: def.scope,
      source: def.source,
      title: def.title,
      hint: def.hint,
      keywords: def.keywords,
      currentValue: def.currentValue?.(ctx),
      modified: def.isModified(ctx),
    });
  }

  if (scope === "global" && ctx.snapshot !== null) {
    // Build a key -> group title lookup for OMP_SETTING_GROUPS + MEMORY_SETTING_GROUP.
    const groupByKey = new Map<string, string>();
    for (const g of OMP_SETTING_GROUPS) {
      for (const k of g.keys) groupByKey.set(k, g.title);
    }
    for (const k of MEMORY_SETTING_GROUP.keys) {
      groupByKey.set(k, MEMORY_SETTING_GROUP.title);
    }

    for (const entry of ctx.snapshot.entries) {
      const custom = CUSTOM_OMP_KEY_ROUTE[entry.key];
      const groupTitle = groupByKey.get(entry.key);
      if (custom === undefined && groupTitle === undefined) continue;

      const route =
        custom !== undefined
          ? { domain: custom.domain, subTab: custom.subTab }
          : domainForOmpGroupTitle(groupTitle!);

      const isScalar = SCALAR_OMP_KEYS.has(entry.key);
      items.push({
        id: `omp:${entry.key}`,
        domain: route.domain,
        subTab: route.subTab,
        scope: "global",
        source: "omp",
        title: custom?.title ?? entry.key,
        hint: entry.description ?? "",
        keywords: [
          entry.key,
          ...(groupTitle ? [groupTitle.toLowerCase()] : []),
          ...(custom?.keywords ?? []),
        ],
        ompKey: isScalar ? entry.key : undefined,
        ompEntry: entry,
        currentValue:
          entry.value === undefined
            ? undefined
            : typeof entry.value === "object"
              ? undefined
              : String(entry.value),
        modified: entry.layer !== "default",
      });
    }
  }

  return items;
}

/** Multi-term AND substring match across title, hint, keywords, and ompKey. */
export function filterSearchItems(
  items: readonly SearchableSettingItem[],
  opts: {
    query: string;
    onlyModified: boolean;
    onlyOmp: boolean;
    domainFilter?: SettingsDomainId | null;
  },
): SearchableSettingItem[] {
  const terms = opts.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  return items.filter((item) => {
    if (opts.onlyModified && !item.modified) return false;
    if (opts.onlyOmp && item.source !== "omp") return false;
    if (opts.domainFilter && item.domain !== opts.domainFilter) return false;
    if (terms.length === 0) return true;

    const haystack = [
      item.title,
      item.hint,
      item.ompKey ?? "",
      ...item.keywords,
    ]
      .join(" ")
      .toLowerCase();

    return terms.every((term) => haystack.includes(term));
  });
}

/** Counts how many settings are overridden on the given project (for the header badge). */
export function countProjectOverrides(
  project: ProjectRecord | null,
  snapshot: OmpSettingsSnapshot | null,
  isRemote: boolean,
  chatHostToolOverrides?: HostToolOverrides | null,
): number {
  if (project === null) return 0;
  let count = 0;
  if (project.workspacePolicy != null) count += 1;
  if (project.worktreeSetup != null) count += 1;
  if (project.browserClock === true) count += 1;
  if (project.icon != null) count += 1;
  if (project.defaultModel != null) count += 1;
  if (project.defaultAdvisorModel != null) count += 1;
  if (project.knowledgeHome != null) count += 1;
  if (project.swarmModels != null && Object.keys(project.swarmModels).length > 0) count += 1;
  if (project.mcpOverrides != null && Object.keys(project.mcpOverrides).length > 0) count += 1;
  const hostOverrides = chatHostToolOverrides !== undefined ? chatHostToolOverrides : project.hostToolOverrides;
  if (hostOverrides != null && Object.keys(hostOverrides).length > 0) count += 1;
  if (!isRemote && snapshot !== null) {
    const projectOmpKeys = [
      OMP_SUBAGENT_MODELS_KEY,
      OMP_MAX_CONCURRENCY_KEY,
      SESSION_WARN_COST_KEY,
      SESSION_MAX_COST_KEY,
      APPROVAL_SETTING_KEY,
    ];
    for (const key of projectOmpKeys) {
      if (snapshot.entries.some((e) => e.key === key && e.layer === "project")) count += 1;
    }
  }
  return count;
}
