import { randomUUID } from "node:crypto";
import {
  CH,
  importVsCodeThemeFiles,
  isValidMcpServerName,
  normalizeKeybindingOverrides,
  parseFleetMachineTags,
  parseFleetProjectRoots,
  parseSwarmRoleModels,
  sniffBackdropMime,
  type AgentMode,
  type GlassChrome,
  type KeybindingOverrides,
  type PlanFormat,
  type PlacementPreference,
  type Registry,
  type RequestHandlers,
  type RegistrySettings,
  type SessionMode,
  type RepositoryThemeInstallRequest,
  type StoredThemeDraft,
  type ThemeBackdropBytes,
  type ThemeMode,
  type VsCodeImportResult,
  type VsCodeThemeFileInput,
  type TranscriptWidth,
  type TranscriptStyle,
  type UpdateTrain,
  type VaultNoteVoice,
  type RoutineSpendDefaultsInput,
  type WorkspacePolicy,
  type SwarmRoleModels,
  type PlanReviewLoopMode,
} from "@omp-ui/core";
import {
  commitStoredTheme,
  removeStoredTheme,
  saveStoredTheme,
  setOfficialThemes,
  setStoredThemeMotion,
  type StoredThemeDeps,
} from "./stored-themes";
import type { ThemeRepositoryService } from "./theme-repositories";
import { ROUTINES_DISABLED_ERROR } from "./routine-scheduler";
import type { AgentService } from "./agents/service";

type SettingsHandlerChannels =
  | typeof CH.setDefaultMode
  | typeof CH.setDefaultAgentMode
  | typeof CH.setWorkspacePolicy
  | typeof CH.listCompactionMethods
  | typeof CH.setDefaultCompactionMethod
  | typeof CH.setPlanFormat
  | typeof CH.setHibernateIdleMinutes
  | typeof CH.setStreamStallAbortSeconds
  | typeof CH.setAdvisorAutoReply
  | typeof CH.setStallAutoContinue
  | typeof CH.setDesktopNotifications
  | typeof CH.setDesktopNotificationSounds
  | typeof CH.setHtmlArtifactScripts
  | typeof CH.setArtifactLibraryEnabled
  | typeof CH.setDeviceAgentAccess
  | typeof CH.setTelemetryModelsEnabled
  | typeof CH.setTelemetryThemesEnabled
  | typeof CH.setDefaultAdvisor
  | typeof CH.setDefaultAutoThinking
  | typeof CH.setSubagentModelInheritByDefault
  | typeof CH.setSkipDeleteConfirmation
  | typeof CH.setSkipTerminateConfirmation
  | typeof CH.setGettingStartedSeen
  | typeof CH.setExperimentsEnabled
  | typeof CH.setAutoresearchEnabled
  | typeof CH.setRoutinesEnabled
  | typeof CH.setPersistentAgentsEnabled
  | typeof CH.setNativeSharingEnabled
  | typeof CH.setSwarmEnabled
  | typeof CH.setSwarmModels
  | typeof CH.setSwarmDefaultSpendCapUsd
  | typeof CH.setPlanReviewLoopMode
  | typeof CH.setPlanReviewLoopMaxExchanges
  | typeof CH.setRoutineSpendDefaults
  | typeof CH.setCouncilEnabled
  | typeof CH.setAutoSettleMergedPullRequests
  | typeof CH.setSettledRetentionDays
  | typeof CH.setSettledRetentionNoticeSeen
  | typeof CH.setRemoteVsCodeEnabled
  | typeof CH.setVoiceInputEnabled
  | typeof CH.setSttModel
  | typeof CH.setThemeId
  | typeof CH.setThemeMode
  | typeof CH.setLightThemeId
  | typeof CH.setDarkThemeId
  | typeof CH.importVsCodeTheme
  | typeof CH.saveStoredTheme
  | typeof CH.removeStoredTheme
  | typeof CH.readThemeBackdrop
  | typeof CH.addThemeRepository
  | typeof CH.removeThemeRepository
  | typeof CH.browseThemeRepository
  | typeof CH.installRepositoryTheme
  | typeof CH.previewRepositoryThemeBackdrop
  | typeof CH.setStoredThemeMotion
  | typeof CH.setOfficialThemes
  | typeof CH.setBackdropMotion
  | typeof CH.setThemeAgentAccess
  | typeof CH.setIssueAgentAccess
  | typeof CH.setSecretAgentAccess
  | typeof CH.setEditorAllowOutsideProject
  | typeof CH.setFontFamilyId
  | typeof CH.setTranscriptWidth
  | typeof CH.setTranscriptStyle
  | typeof CH.setGlassChrome
  | typeof CH.setKeybindings
  | typeof CH.setAppUpdateCheckOnLaunch
  | typeof CH.setAppUpdateTrain
  | typeof CH.setOmpUpdateCheckOnLaunch
  | typeof CH.setOmpAutoUpgrade
  | typeof CH.setVaultNoteVoice
  | typeof CH.setFleetPlacement
  | typeof CH.setRenderUiAgentAccess
  | typeof CH.setRenderHtmlAgentAccess
  | typeof CH.setSessionToolsAgentAccess
  | typeof CH.setProjectToolsAgentAccess
  | typeof CH.setFleetAgentHostTools
  | typeof CH.setGlobalMcpServerEnabled
  | typeof CH.setFleetProjectRoots
  | typeof CH.setFleetMachineTags;

interface SettingsHandlerDependencies {
  registry: Registry;
  broadcast: () => Promise<void>;
  supportedCompactionMethods: () => Promise<string[]>;
  onAppUpdateTrainChanged: () => Promise<void>;
  /** Sharing preference changed: synchronously cancel revoked delivery before broadcasting. */
  onTelemetryChanged: () => void;
  /** Revoke synchronously; roster reconciliation must not delay authoritative state. */
  onArtifactLibraryChanged?: (enabled: boolean) => void;
  /** Routines gate moved (ADR-0100): park or resume timers and the clock; never reaps. */
  onRoutinesEnabledChanged?: (enabled: boolean) => void;
  /** Only the desktop root frame can change this installation's gate. */
  desktopAgents?: () => Pick<AgentService, "setEnabled">;
  /** Called immediately when Persistent Agents is toggled off to clear session leaf/advice waiters. */
  onAgentsDisabled?: () => void;
  /** Experimental native sharing toggled: pause/disconnect or resume access. */
  onNativeSharingEnabledChanged?: (enabled: boolean) => void | Promise<void>;
  /** Desktop-local gate for toggling experimental native sharing. */
  desktopNativeSharing?: () => void;
  /** Experimental /swarm gate moved (ADR-0103): pause active swarms and fence timers on disable. */
  onSwarmEnabledChanged?: (enabled: boolean) => void;
  /** Default routine spend caps moved: republish `routines:state`. */
  onRoutineSpendDefaultsChanged?: () => void;
  /** Settled session retention days changed (issue #1702): trigger an immediate prune when enabled. */
  onSettledRetentionDaysChanged?: (days: number | null) => void;
  /** MCP global preference changed (issue #1567): clear routine tool catalog cache. */
  onMcpPreferencesChanged?: () => void;
  /** Council graduation (amends #1055): seed the global roster from favorites. */
  seedCouncilRoster: () => Promise<void>;
  /** The one stored-theme save path (issue #1168); the host tool reuses the same object. */
  themes: StoredThemeDeps;
  /** Theme repositories (#1178): the list, cached listings, and the install route. */
  themeRepositories: ThemeRepositoryService;
}

export function registerSettingsHandlers(
  deps: SettingsHandlerDependencies,
): Pick<RequestHandlers, SettingsHandlerChannels> {
  const commit = async <K extends keyof RegistrySettings>(
    key: K,
    value: RegistrySettings[K],
  ): Promise<void> => {
    deps.registry.setSetting(key, value);
    await deps.broadcast();
  };

  return {
    [CH.setDefaultMode]: (value: SessionMode) => commit("defaultMode", value),
    [CH.listCompactionMethods]: () => deps.supportedCompactionMethods(),
    [CH.setDefaultAgentMode]: (value: AgentMode) => commit("defaultAgentMode", value),
    [CH.setWorkspacePolicy]: (value: WorkspacePolicy) => commit("workspacePolicy", value),
    [CH.setDefaultCompactionMethod]: async (method: string | null) => {
      if (method !== null) {
        const supported = await deps.supportedCompactionMethods();
        if (!supported.includes(method)) throw new Error(`Unsupported compaction method: ${method}`);
      }
      await commit("defaultCompactionMethod", method);
    },
    [CH.setPlanFormat]: (value: PlanFormat) => commit("planFormat", value),
    [CH.setHibernateIdleMinutes]: (value: number) => commit("hibernateIdleMinutes", value),
    [CH.setStreamStallAbortSeconds]: (value: number) => commit("streamStallAbortSeconds", value),
    [CH.setAdvisorAutoReply]: (value: boolean) => commit("advisorAutoReply", value),
    [CH.setStallAutoContinue]: (value: boolean) => commit("stallAutoContinue", value),
    [CH.setDesktopNotifications]: (value: boolean) => commit("desktopNotifications", value),
    [CH.setDesktopNotificationSounds]: (value: boolean) => commit("desktopNotificationSounds", value),
    [CH.setHtmlArtifactScripts]: (value: boolean) => commit("htmlArtifactScripts", value),
    [CH.setArtifactLibraryEnabled]: async (value: boolean) => {
      deps.registry.setSetting("artifactLibraryEnabled", value);
      try { deps.onArtifactLibraryChanged?.(value); }
      finally { await deps.broadcast(); }
    },
    [CH.setDeviceAgentAccess]: (value: boolean) => commit("deviceAgentAccess", value),
    [CH.setTelemetryModelsEnabled]: async (value: boolean) => {
      deps.registry.setSetting("telemetryModelsEnabled", value);
      deps.onTelemetryChanged();
      await deps.broadcast();
    },
    [CH.setTelemetryThemesEnabled]: async (on: boolean) => {
      const consentId = on ? deps.registry.getSetting("telemetryThemesConsentId") ?? randomUUID() : null;
      deps.registry.setSetting("telemetryThemesConsentId", consentId);
      deps.onTelemetryChanged();
      await deps.broadcast();
    },
    [CH.setDefaultAdvisor]: (value: boolean) => commit("defaultAdvisor", value),
    [CH.setDefaultAutoThinking]: (value: boolean) => commit("defaultAutoThinking", value),
    [CH.setSubagentModelInheritByDefault]: (value: boolean) =>
      commit("subagentModelInheritByDefault", value),
    [CH.setSkipDeleteConfirmation]: (value: boolean) => commit("skipDeleteConfirmation", value),
    [CH.setSkipTerminateConfirmation]: (value: boolean) => commit("skipTerminateConfirmation", value),
    [CH.setGettingStartedSeen]: (value: boolean) => commit("gettingStartedSeen", value),
    [CH.setExperimentsEnabled]: (value: boolean) => commit("experimentsEnabled", value),
    [CH.setAutoresearchEnabled]: (value: boolean) => commit("autoresearchEnabled", value),
    [CH.setRoutinesEnabled]: async (value: boolean) => {
      deps.registry.setSetting("routinesEnabled", value);
      try { deps.onRoutinesEnabledChanged?.(value); }
      finally { await deps.broadcast(); }
    },
    [CH.setPersistentAgentsEnabled]: async (value: boolean) => {
      if (!deps.desktopAgents) throw new Error("Persistent Agents can only be changed in the desktop app.");
      const agents = deps.desktopAgents();
      try {
        if (value) {
          // Never start autonomous work without durable consent.
          deps.registry.setSetting("persistentAgentsEnabled", true);
          await agents.setEnabled(true);
        } else {
          // Fence even an in-flight boot before writing off. Persist immediately, not after a slow drain.
          deps.onAgentsDisabled?.();
          const stopped = agents.setEnabled(false);
          try { deps.registry.setSetting("persistentAgentsEnabled", false); }
          finally { await stopped; }
        }
      } finally {
        await deps.broadcast();
      }
    },
    [CH.setNativeSharingEnabled]: async (value: boolean) => {
      if (!deps.desktopNativeSharing) {
        throw new Error("Native session sharing can only be changed in the desktop app.");
      }
      deps.desktopNativeSharing();
      // Persist false BEFORE disconnecting so no concurrent redeem/create
      // sees enabled() === true during teardown.
      if (!value) {
        deps.registry.setSetting("nativeSharingEnabled", false);
        try {
          await deps.onNativeSharingEnabledChanged?.(false);
        } finally {
          await deps.broadcast();
        }
        return;
      }
      deps.registry.setSetting("nativeSharingEnabled", true);
      try {
        await deps.onNativeSharingEnabledChanged?.(true);
      } catch (err) {
        deps.registry.setSetting("nativeSharingEnabled", false);
        try {
          await deps.onNativeSharingEnabledChanged?.(false);
        } catch {
          // Best-effort disconnect after failed enable; never roll back to enabled.
        }
        throw err;
      } finally {
        await deps.broadcast();
      }
    },
    [CH.setSwarmEnabled]: async (value: boolean) => {
      deps.registry.setSetting("swarmEnabled", value);
      try { deps.onSwarmEnabledChanged?.(value); }
      finally { await deps.broadcast(); }
    },
    [CH.setSwarmModels]: (value: SwarmRoleModels) => commit("swarmModels", parseSwarmRoleModels(value)),
    [CH.setSwarmDefaultSpendCapUsd]: (value: number | null) => commit("swarmDefaultSpendCapUsd", value),
    [CH.setPlanReviewLoopMode]: (value: PlanReviewLoopMode) => commit("planReviewLoopMode", value),
    [CH.setPlanReviewLoopMaxExchanges]: (value: number) => commit("planReviewLoopMaxExchanges", value),
    // Edited only while the gate is on (ADR-0100 §9); the codec bounds both caps.
    [CH.setRoutineSpendDefaults]: async (value: RoutineSpendDefaultsInput) => {
      if (!deps.registry.getSetting("routinesEnabled")) throw new Error(ROUTINES_DISABLED_ERROR);
      deps.registry.setSetting("routineWarnCostUsd", value.warnUsd);
      deps.registry.setSetting("routineMaxCostUsd", value.maxUsd);
      deps.onRoutineSpendDefaultsChanged?.();
      await deps.broadcast();
    },
    // Seed before committing so the editor rendered after the flip shows the
    // roster (#1055 ordering preserved).
    [CH.setCouncilEnabled]: async (value: boolean) => {
      if (value) await deps.seedCouncilRoster();
      await commit("councilEnabled", value);
    },
    [CH.setAutoSettleMergedPullRequests]: (value: boolean) => commit("autoSettleMergedPullRequests", value),
    [CH.setSettledRetentionDays]: async (days: number | null) => {
      // Configuring the policy directly also satisfies the one-time upgrade notice.
      if (!deps.registry.getSetting("settledRetentionNoticeSeen")) {
        deps.registry.setSettings({ settledRetentionDays: days, settledRetentionNoticeSeen: true });
      } else {
        deps.registry.setSetting("settledRetentionDays", days);
      }
      try { deps.onSettledRetentionDaysChanged?.(days); }
      finally { await deps.broadcast(); }
    },
    [CH.setSettledRetentionNoticeSeen]: (seen: boolean) => commit("settledRetentionNoticeSeen", seen),
    [CH.setRemoteVsCodeEnabled]: (value: boolean) => commit("remoteVsCodeEnabled", value),
    [CH.setVoiceInputEnabled]: (value: boolean) => commit("voiceInputEnabled", value),
    [CH.setSttModel]: (value: string | null) => commit("sttModel", value),
    [CH.setThemeId]: (value: string) => commit("themeId", value),
    [CH.setThemeMode]: (value: ThemeMode) => commit("themeMode", value),
    [CH.setLightThemeId]: (value: string) => commit("lightThemeId", value),
    [CH.setDarkThemeId]: (value: string) => commit("darkThemeId", value),
    // The host re-runs the same mapping and gate the page previewed, then
    // stores through the shared save path: a remote client cannot store a
    // theme that fails contrast (issues #999, #1168). A same-id re-import
    // replaces in place.
    [CH.importVsCodeTheme]: async (files: VsCodeThemeFileInput[]): Promise<VsCodeImportResult> => {
      const result = importVsCodeThemeFiles(files);
      if (!result.ok) return result;
      // commitStoredTheme never gates (the import already ran the contrast
      // gate); its only refusal is the shared cap.
      const saved = await commitStoredTheme(deps.themes, result.source);
      if (!saved.ok && saved.reason === "invalid") return { ok: false, reason: "parse", message: saved.message };
      return result;
    },
    [CH.saveStoredTheme]: (draft: StoredThemeDraft) => saveStoredTheme(deps.themes, draft),
    [CH.removeStoredTheme]: (id: string) => removeStoredTheme(deps.themes, id),
    [CH.readThemeBackdrop]: async (assetHash: string): Promise<ThemeBackdropBytes | null> => {
      const bytes = await deps.themes.backdrops.read(assetHash);
      if (bytes === null) return null;
      return { mime: sniffBackdropMime(bytes) ?? "image/png", data: Buffer.from(bytes).toString("base64") };
    },
    [CH.addThemeRepository]: (input: string) => deps.themeRepositories.add(input),
    [CH.removeThemeRepository]: (repository: string) => deps.themeRepositories.remove(repository),
    [CH.browseThemeRepository]: (repository: string, refresh: boolean) =>
      deps.themeRepositories.browse(repository, refresh),
    [CH.installRepositoryTheme]: (request: RepositoryThemeInstallRequest) => deps.themeRepositories.install(request),
    [CH.previewRepositoryThemeBackdrop]: (request: RepositoryThemeInstallRequest) =>
      deps.themeRepositories.previewBackdrop(request),
    [CH.setStoredThemeMotion]: (id: string, on: boolean) => setStoredThemeMotion(deps.themes, id, on),
    [CH.setOfficialThemes]: (value: boolean) => setOfficialThemes(deps.themes, value),
    [CH.setBackdropMotion]: (value: boolean) => commit("backdropMotion", value),
    [CH.setThemeAgentAccess]: (value: boolean) => commit("themeAgentAccess", value),
    [CH.setIssueAgentAccess]: (value: boolean) => commit("issueAgentAccess", value),
    [CH.setSecretAgentAccess]: (value: boolean) => commit("secretAgentAccess", value),
    [CH.setEditorAllowOutsideProject]: (value: boolean) => commit("editorAllowOutsideProject", value),
    [CH.setFontFamilyId]: (value: string) => commit("fontFamilyId", value),
    [CH.setTranscriptWidth]: (value: TranscriptWidth) => commit("transcriptWidth", value),
    [CH.setTranscriptStyle]: (value: TranscriptStyle) => commit("transcriptStyle", value),
    [CH.setGlassChrome]: (value: GlassChrome) => commit("glassChrome", value),
    // The codec already refused conflicts and reserved chords; defaults drop
    // so the registry stores only what the user changed.
    [CH.setKeybindings]: (value: KeybindingOverrides) =>
      commit("keybindings", normalizeKeybindingOverrides(value)),
    [CH.setAppUpdateCheckOnLaunch]: (value: boolean) => commit("appUpdateCheckOnLaunch", value),
    [CH.setAppUpdateTrain]: async (value: UpdateTrain) => {
      deps.registry.setSetting("appUpdateTrain", value);
      await deps.onAppUpdateTrainChanged();
      await deps.broadcast();
    },
    [CH.setOmpUpdateCheckOnLaunch]: (value: boolean) => commit("ompUpdateCheckOnLaunch", value),
    [CH.setOmpAutoUpgrade]: (value: boolean) => commit("ompAutoUpgrade", value),
    [CH.setVaultNoteVoice]: (value: VaultNoteVoice) => commit("vaultNoteVoice", value),
    // Always a new object (setSetting is an Object.is no-op); "normal" is the absent default.
    [CH.setFleetPlacement]: (machineKey: string, pref: PlacementPreference) => {
      const { [machineKey]: _previous, ...rest } = deps.registry.getSetting("fleetPlacement");
      return commit("fleetPlacement", pref === "normal" ? rest : { ...rest, [machineKey]: pref });
    },
    [CH.setRenderUiAgentAccess]: (value: boolean) => commit("renderUiAgentAccess", value),
    [CH.setRenderHtmlAgentAccess]: (value: boolean) => commit("renderHtmlAgentAccess", value),
    [CH.setSessionToolsAgentAccess]: (value: boolean) => commit("sessionToolsAgentAccess", value),
    [CH.setProjectToolsAgentAccess]: (value: boolean) => commit("projectToolsAgentAccess", value),
    [CH.setFleetAgentHostTools]: (value: boolean) => commit("fleetAgentHostTools", value),
    // The parser is the sanitizer: non-absolute or control-char rows drop.
    [CH.setFleetProjectRoots]: (roots: string[]) => commit("fleetProjectRoots", parseFleetProjectRoots(roots)),
    [CH.setFleetMachineTags]: (tags: string[]) => commit("fleetMachineTags", parseFleetMachineTags(tags)),
    [CH.setGlobalMcpServerEnabled]: async (name: string, enabled: boolean) => {
      if (!isValidMcpServerName(name)) {
        throw new Error(`Invalid MCP server name: ${JSON.stringify(name)}`);
      }
      deps.registry.setGlobalMcpServerEnabled(name, enabled);
      deps.onMcpPreferencesChanged?.();
      await deps.broadcast();
    },
  };
}
