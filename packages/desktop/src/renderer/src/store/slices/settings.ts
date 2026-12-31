import { compactionSettingsFromEntries } from "@omp-ui/core/compaction-threshold";
import type { StateCreator } from "zustand";
import { backend, backendFor } from "../../backend";
import { IS_ELECTRON } from "../../lib/platform";
import type { ThemePreference } from "@omp-ui/core/theme";
import { applyThemePreference, currentStoredThemes, currentThemePreference } from "../../lib/themes";
import { applyFontFamily, currentFontFamilyId, resolveFontFamily } from "../../lib/font-families";
import {
  applyTranscriptWidth,
  currentTranscriptWidthId,
  resolveTranscriptWidth,
} from "../../lib/transcript-width";
import {
  applyTranscriptStyle,
  currentTranscriptStyleId,
  resolveTranscriptStyle,
} from "../../lib/transcript-style";
import {
  applyGlassChrome,
  currentGlassChromeId,
  resolveGlassChrome,
} from "../../lib/glass-chrome";
import { applyBackdropMotion, currentBackdropMotion } from "../../lib/backdrop-motion";
import {
  CHAT_SCOPE_CWD,
  SETTINGS_DOMAIN_BY_ID,
  legacyPageForTarget,
  projectSubTabsForDomain,
  projectVisibleDomains,
  resolveGlobalSettingsRoute,
  type SettingsTarget,
} from "../../components/settings/catalog";
import type { SettingsSlice, UiStore } from "../types";

/**
 * Optimistic theme switch: paint the patched preference at once, persist it,
 * and repaint the previous one if the host refuses. The broadcast that
 * follows a successful write re-applies the same preference, a no-op.
 */
async function switchTheme(patch: Partial<ThemePreference>, persist: () => Promise<void>): Promise<void> {
  const previous = currentThemePreference();
  const stored = currentStoredThemes();
  applyThemePreference({ ...previous, ...patch }, stored);
  try {
    await persist();
  } catch (err) {
    applyThemePreference(previous, stored);
    throw err;
  }
}

const DEFAULT_REMOTE: SettingsSlice["remote"] = {
  status: "stopped",
  enabled: false,
  bind: "localhost",
  port: 4677,
  token: "",
  hasPassword: false,
  urls: [],
  tokenUrls: [],
  webBundleMissing: false,
  error: null,
};

const DEFAULT_WEBHOOKS: SettingsSlice["webhooks"] = {
  enabled: false,
  credentialStore: false,
  webhooks: [],
  deliveries: [],
};

const DEFAULT_MCP_ENDPOINT: SettingsSlice["mcpEndpoint"] = { enabled: false, clients: [], calls: [] };

const DEFAULT_PROVIDER_OAUTH: SettingsSlice["providerOAuth"] = {
  providerId: null,
  phase: "idle",
  url: null,
  instructions: null,
  prompt: null,
  error: null,
};

/**
 * Dedupes in-flight compaction settings reads per project. Lives outside the
 * store state (which stays data-only); the cache itself is store state.
 */
const compactionInflight = new Map<string, Promise<void>>();
/**
 * Bumped on every compaction.* write; a snapshot read before the write must
 * not land over the cleared cache (the notch would show a stale threshold).
 */
let compactionGeneration = 0;
const steeringTargetInflight = new Map<string, Promise<void>>();
let steeringTargetGeneration = 0;
const liveProviderInflight = new Map<string, Promise<void>>();
let liveProviderGeneration = 0;
let compactionMethodsInflight: Promise<void> | null = null;
export const createSettingsSlice: StateCreator<UiStore, [], [], SettingsSlice> = (set, get) => {
  /**
   * Remote-settings writes restart the server, which drops the socket a
   * REMOTE client is asking over. That client's own call cannot receive its
   * reply; reconnect is the successful outcome — the reconnect banner owns
   * that case. Every other rejection (the same message arriving on the
   * desktop window, or a policy error) is a real failure and lands in the
   * error notices (issue #373).
   */
  const reportRemoteError = (err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "remote connection lost") return;
    get().reportError(message);
  };

  /** Pick a default project for pre-seeding Project scope when opening Global settings. */
  const defaultProject = (): { projectCwd: string | null; instanceId: string | null } => {
    const s = get();
    const tab = s.activeTabId === null ? undefined : s.tabs.find((t) => t.tabId === s.activeTabId);
    if (tab !== undefined && tab.projectCwd !== "") {
      const isRegistered =
        tab.instanceId === null
          ? s.state?.projects.some((g) => g.project.path === tab.projectCwd)
          : s.state?.remoteInstances.some(
              (r) =>
                r.id === tab.instanceId &&
                r.projects.some((g) => g.project.path === tab.projectCwd),
            );
      if (isRegistered) {
        return { projectCwd: tab.projectCwd, instanceId: tab.instanceId };
      }
    }
    const firstLocal = s.state?.projects[0]?.project.path;
    if (firstLocal !== undefined) return { projectCwd: firstLocal, instanceId: null };
    for (const remote of s.state?.remoteInstances ?? []) {
      const firstRemote = remote.projects[0]?.project.path;
      if (firstRemote !== undefined) return { projectCwd: firstRemote, instanceId: remote.id };
    }
    return { projectCwd: null, instanceId: null };
  };

  return {
    settingsPage: null,
    settingsTarget: null,
    remote: DEFAULT_REMOTE,
    webhooks: DEFAULT_WEBHOOKS,
    mcpEndpoint: DEFAULT_MCP_ENDPOINT,
    providerOAuth: DEFAULT_PROVIDER_OAUTH,
    compactionSettings: {},
    steeringTargetSettings: {},
    liveProviderSettings: {},
    compactionMethods: { status: "unloaded" },

    openSettings(page, subTab, focusKey) {
      const resolved = resolveGlobalSettingsRoute(page);
      const prev = get().settingsTarget;
      const seed =
        prev?.projectCwd != null
          ? { projectCwd: prev.projectCwd, instanceId: prev.instanceId }
          : defaultProject();
      const target: SettingsTarget = {
        scope: "global",
        domain: resolved.domain,
        subTab: subTab ?? resolved.subTab,
        projectCwd: seed.projectCwd,
        instanceId: seed.instanceId,
        focusKey: focusKey ?? resolved.focusKey,
        openedForProject: false,
      };
      set({
        settingsPage: subTab !== undefined ? legacyPageForTarget(target) : resolved.legacyPage,
        settingsTarget: target,
        projectSettings: null,
      });
    },

    setSettingsTarget(target) {
      set({
        settingsTarget: target,
        settingsPage: legacyPageForTarget(target),
        projectSettings:
          target.scope === "project" && target.projectCwd !== null
            ? { projectCwd: target.projectCwd, instanceId: target.instanceId }
            : null,
      });
    },

    setSettingsScope(scope) {
      const s = get();
      const cur = s.settingsTarget;
      if (cur === null) return;
      if (cur.scope === scope) return;
      if (scope === "global") {
        const spec = SETTINGS_DOMAIN_BY_ID[cur.domain];
        const next: SettingsTarget = {
          ...cur,
          scope: "global",
          subTab: spec.defaultGlobalSubTab,
          focusKey: undefined,
          openedForProject: false,
        };
        set({
          settingsTarget: next,
          settingsPage: legacyPageForTarget(next),
          projectSettings: null,
        });
        return;
      }
      const rawSeed =
        cur.projectCwd !== null
          ? { projectCwd: cur.projectCwd, instanceId: cur.instanceId }
          : defaultProject();
      const seed: { projectCwd: string; instanceId: string | null } =
        rawSeed.projectCwd !== null
          ? { projectCwd: rawSeed.projectCwd, instanceId: rawSeed.instanceId }
          : { projectCwd: CHAT_SCOPE_CWD, instanceId: null };
      const isRemote = seed.instanceId !== null;
      const isChat = seed.projectCwd === CHAT_SCOPE_CWD && seed.instanceId === null;
      const councilEnabled = s.state?.councilEnabled === true;
      const swarmEnabled = isRemote
        ? s.state?.remoteInstances.find((r) => r.id === seed.instanceId)?.swarmEnabled === true
        : s.state?.swarmEnabled === true;
      const opts = { isRemote, isChat, councilEnabled, swarmEnabled };
      const subTabs = projectSubTabsForDomain(cur.domain, opts);
      const targetDomain =
        subTabs.length > 0 ? cur.domain : (projectVisibleDomains(opts)[0]?.id ?? "safety");
      const targetSubTabs = projectSubTabsForDomain(targetDomain, opts);
      const next: SettingsTarget = {
        scope: "project",
        domain: targetDomain,
        subTab: targetSubTabs[0]?.id ?? "mcp",
        projectCwd: seed.projectCwd,
        instanceId: seed.instanceId,
        openedForProject: cur.openedForProject,
      };
      set({
        settingsTarget: next,
        settingsPage: legacyPageForTarget(next),
        projectSettings: { projectCwd: seed.projectCwd, instanceId: seed.instanceId },
      });
    },

    setSettingsProject(projectCwd, instanceId) {
      const s = get();
      const cur = s.settingsTarget;
      if (cur === null) return;
      const isRemote = instanceId !== null;
      const isChat = projectCwd === CHAT_SCOPE_CWD && instanceId === null;
      const councilEnabled = s.state?.councilEnabled === true;
      const swarmEnabled = isRemote
        ? s.state?.remoteInstances.find((r) => r.id === instanceId)?.swarmEnabled === true
        : s.state?.swarmEnabled === true;
      const opts = { isRemote, isChat, councilEnabled, swarmEnabled };
      let domain = cur.domain;
      let subTab = cur.subTab;
      if (cur.scope === "project") {
        let tabs = projectSubTabsForDomain(domain, opts);
        if (tabs.length === 0) {
          domain = projectVisibleDomains(opts)[0]?.id ?? "safety";
          tabs = projectSubTabsForDomain(domain, opts);
        }
        if (!tabs.some((t) => t.id === subTab)) {
          subTab = tabs[0]?.id ?? "mcp";
        }
      }
      const next: SettingsTarget = {
        ...cur,
        domain,
        subTab,
        projectCwd,
        instanceId,
      };
      set({
        settingsTarget: next,
        settingsPage: legacyPageForTarget(next),
        projectSettings:
          next.scope === "project" ? { projectCwd, instanceId } : null,
      });
    },

    closeSettings() {
      set({ settingsPage: null, settingsTarget: null, projectSettings: null });
    },
    replaceRemote(remote) {
      set({ remote });
    },

    replaceWebhooks(webhooks) {
      set({ webhooks });
    },

    replaceMcpEndpoint(mcpEndpoint) {
      set({ mcpEndpoint });
    },

    async setDefaultMode(mode) {
      try {
        await backend.setDefaultMode(mode);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDefaultAgentMode(mode) {
      try {
        await backend.setDefaultAgentMode(mode);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setWorkspacePolicy(policy) {
      try {
        await backend.setWorkspacePolicy(policy);
      } catch (err) {
        get().reportError(err);
      }
    },

    async ensureCompactionMethods() {
      if (get().compactionMethods.status === "loaded") return;
      if (compactionMethodsInflight !== null) return compactionMethodsInflight;
      set({ compactionMethods: { status: "loading" } });
      compactionMethodsInflight = (async () => {
        try {
          const methods = await backend.listCompactionMethods();
          set({ compactionMethods: { status: "loaded", methods } });
        } catch (err) {
          set({
            compactionMethods: {
              status: "failed",
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
      })();
      try {
        await compactionMethodsInflight;
      } finally {
        compactionMethodsInflight = null;
      }
    },

    async setDefaultCompactionMethod(method) {
      try {
        await backend.setDefaultCompactionMethod(method);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setPlanFormat(format) {
      try {
        await backend.setPlanFormat(format);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setHibernateIdleMinutes(minutes) {
      try {
        await backend.setHibernateIdleMinutes(minutes);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setStreamStallAbortSeconds(seconds) {
      try {
        await backend.setStreamStallAbortSeconds(seconds);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setAdvisorAutoReply(on) {
      try {
        await backend.setAdvisorAutoReply(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setStallAutoContinue(on) {
      try {
        await backend.setStallAutoContinue(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDesktopNotifications(on) {
      try {
        await backend.setDesktopNotifications(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDesktopNotificationSounds(on) {
      try {
        await backend.setDesktopNotificationSounds(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setHtmlArtifactScripts(on) {
      try {
        await backend.setHtmlArtifactScripts(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDeviceAgentAccess(on) {
      try {
        await backend.setDeviceAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setRenderUiAgentAccess(on) {
      try {
        await backend.setRenderUiAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setRenderHtmlAgentAccess(on) {
      try {
        await backend.setRenderHtmlAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSessionToolsAgentAccess(on) {
      try {
        await backend.setSessionToolsAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setProjectToolsAgentAccess(on) {
      try {
        await backend.setProjectToolsAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setChatHostToolOverride(group, pref) {
      await backend.setChatHostToolOverride(group, pref);
    },

    async setThemeAgentAccess(on) {
      try {
        await backend.setThemeAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setIssueAgentAccess(on) {
      try {
        await backend.setIssueAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSecretAgentAccess(on) {
      try {
        await backend.setSecretAgentAccess(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setEditorAllowOutsideProject(on) {
      try {
        await backend.setEditorAllowOutsideProject(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setGlobalMcpServerEnabled(name, enabled) {
      await backend.setGlobalMcpServerEnabled(name, enabled);
    },

    async setTelemetryModelsEnabled(on) {
      try {
        await backend.setTelemetryModelsEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setTelemetryThemesEnabled(on) {
      try {
        await backend.setTelemetryThemesEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDefaultAdvisor(on) {
      try {
        await backend.setDefaultAdvisor(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDefaultAutoThinking(on) {
      try {
        await backend.setDefaultAutoThinking(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSubagentModelInheritByDefault(on) {
      try {
        await backend.setSubagentModelInheritByDefault(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSkipDeleteConfirmation(skip) {
      try {
        await backend.setSkipDeleteConfirmation(skip);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSkipTerminateConfirmation(skip) {
      try {
        await backend.setSkipTerminateConfirmation(skip);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setArtifactLibraryEnabled(on) {
      try {
        await backend.setArtifactLibraryEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setExperimentsEnabled(on) {
      try {
        await backend.setExperimentsEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setPersistentAgentsEnabled(on) {
      const features = get().state?.agentFeatures;
      if (!IS_ELECTRON || !features || features.override !== null) return;
      try {
        await backend.setPersistentAgentsEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setNativeSharingEnabled(on) {
      if (!IS_ELECTRON) return;
      try {
        await backend.setNativeSharingEnabled(on);
      } catch (err) {
        get().reportError(err);
        throw err;
      }
    },
    async setAutoresearchEnabled(on) {
      try {
        await backend.setAutoresearchEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setRoutinesEnabled(on) {
      try {
        await backend.setRoutinesEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setSwarmEnabled(on) {
      try {
        await backend.setSwarmEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setSwarmDefaultSpendCapUsd(capUsd) {
      try {
        await backend.setSwarmDefaultSpendCapUsd(capUsd);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setSwarmModels(models) {
      await backend.setSwarmModels(models);
    },
    async setPlanReviewLoopMode(mode) {
      try {
        await backend.setPlanReviewLoopMode(mode);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setPlanReviewLoopMaxExchanges(maxExchanges) {
      try {
        await backend.setPlanReviewLoopMaxExchanges(maxExchanges);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setRoutineSpendDefaults(warnUsd, maxUsd) {
      try {
        await backend.setRoutineSpendDefaults({ warnUsd, maxUsd });
      } catch (err) {
        get().reportError(err);
      }
    },
    async setCouncilEnabled(on) {
      try {
        await backend.setCouncilEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setAutoSettleMergedPullRequests(on) {
      try {
        await backend.setAutoSettleMergedPullRequests(on);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setSettledRetentionDays(days) {
      try {
        await backend.setSettledRetentionDays(days);
      } catch (err) {
        get().reportError(err);
      }
    },
    async setRemoteVsCodeEnabled(on) {
      try {
        await backend.setRemoteVsCodeEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setVoiceInputEnabled(on) {
      try {
        await backend.setVoiceInputEnabled(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setSttModel(model) {
      try {
        await backend.setSttModel(model);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setAudioDevice(role, id) {
      // No optimistic patch: the picker's truth is the snapshot's devices +
      // stored role values, and a failed OS-default apply must leave the
      // stored choice visible with the toast saying it did not take effect
      // (issue #857).
      try {
        await backend.setAudioDevice(role, id);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setThemeId(id) {
      await switchTheme({ themeId: id }, () => backend.setThemeId(id)).catch((err: unknown) => get().reportError(err));
    },

    async setThemeMode(mode) {
      await switchTheme({ themeMode: mode }, () => backend.setThemeMode(mode)).catch((err: unknown) => get().reportError(err));
    },

    async setLightThemeId(id) {
      await switchTheme({ lightThemeId: id }, () => backend.setLightThemeId(id)).catch((err: unknown) => get().reportError(err));
    },

    async setDarkThemeId(id) {
      await switchTheme({ darkThemeId: id }, () => backend.setDarkThemeId(id)).catch((err: unknown) => get().reportError(err));
    },

    async importVsCodeTheme(files) {
      // No optimistic paint: the host's gate decides, and a failure must
      // leave the current theme untouched for the page to explain why.
      return await backend.importVsCodeTheme(files);
    },

    async saveStoredTheme(draft) {
      // No optimistic paint, as with the VS Code import: the host's gate
      // decides, and saving never switches the active theme.
      return await backend.saveStoredTheme(draft);
    },

    async removeStoredTheme(id) {
      try {
        await backend.removeStoredTheme(id);
      } catch (err) {
        get().reportError(err);
      }
    },

    async addThemeRepository(input) {
      return await backend.addThemeRepository(input);
    },

    async removeThemeRepository(repository) {
      try {
        await backend.removeThemeRepository(repository);
      } catch (err) {
        get().reportError(err);
      }
    },

    async browseThemeRepository(repository, refresh) {
      return await backend.browseThemeRepository(repository, refresh);
    },

    async installRepositoryTheme(request) {
      // No optimistic state and no paint: the host's gate decides, and
      // installing never switches the active theme.
      return await backend.installRepositoryTheme(request);
    },

    async previewRepositoryThemeBackdrop(request) {
      return await backend.previewRepositoryThemeBackdrop(request);
    },

    async setStoredThemeMotion(id, on) {
      try {
        await backend.setStoredThemeMotion(id, on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setOfficialThemes(on) {
      try {
        await backend.setOfficialThemes(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setFontFamilyId(id) {
      const previousId = currentFontFamilyId();
      applyFontFamily(resolveFontFamily(id));
      try {
        await backend.setFontFamilyId(id);
      } catch (err) {
        applyFontFamily(resolveFontFamily(previousId));
        get().reportError(err);
      }
    },

    async setTranscriptWidth(width) {
      const previousId = currentTranscriptWidthId();
      applyTranscriptWidth(resolveTranscriptWidth(width));
      try {
        await backend.setTranscriptWidth(width);
      } catch (err) {
        applyTranscriptWidth(resolveTranscriptWidth(previousId));
        get().reportError(err);
      }
    },

    async setTranscriptStyle(style) {
      const previousId = currentTranscriptStyleId();
      applyTranscriptStyle(resolveTranscriptStyle(style));
      try {
        await backend.setTranscriptStyle(style);
      } catch (err) {
        applyTranscriptStyle(resolveTranscriptStyle(previousId));
        get().reportError(err);
      }
    },

    async setGlassChrome(level) {
      const previousId = currentGlassChromeId();
      applyGlassChrome(resolveGlassChrome(level));
      try {
        await backend.setGlassChrome(level);
      } catch (err) {
        applyGlassChrome(resolveGlassChrome(previousId));
        get().reportError(err);
      }
    },

    async setBackdropMotion(on) {
      const previous = currentBackdropMotion();
      applyBackdropMotion(on);
      try {
        await backend.setBackdropMotion(on);
      } catch (err) {
        applyBackdropMotion(previous);
        get().reportError(err);
      }
    },

    async setKeybindings(overrides) {
      await backend.setKeybindings(overrides);
    },

    async setAppUpdateCheckOnLaunch(on) {
      try {
        await backend.setAppUpdateCheckOnLaunch(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setAppUpdateTrain(train) {
      try {
        await backend.setAppUpdateTrain(train);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setVaultNoteVoice(voice) {
      try {
        await backend.setVaultNoteVoice(voice);
      } catch (err) {
        get().reportError(err);
      }
    },

    // The caller renders the refusal inline (addProject's posture), so no reportError here.
    async addVault(path) {
      await backend.addVault(path);
    },

    async importVaults(ids) {
      try {
        return await backend.importVaults(ids);
      } catch (err) {
        get().reportError(err);
        return null;
      }
    },

    async removeVault(name) {
      try {
        await backend.removeVault(name);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setDefaultWriteVault(name) {
      try {
        await backend.setDefaultWriteVault(name);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setVaultHomeFolder(name, homeFolder) {
      await backend.setVaultHomeFolder(name, homeFolder);
    },

    async setVaultWritesOutsideHome(name, on) {
      try {
        await backend.setVaultWritesOutsideHome(name, on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async openVault(name, file) {
      try {
        await backend.openVault(name, file);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setOmpUpdateCheckOnLaunch(on) {
      try {
        await backend.setOmpUpdateCheckOnLaunch(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setOmpAutoUpgrade(on) {
      try {
        await backend.setOmpAutoUpgrade(on);
      } catch (err) {
        get().reportError(err);
      }
    },

    async clearDismissedAppUpdate() {
      try {
        await backend.clearDismissedAppUpdate();
      } catch (err) {
        get().reportError(err);
      }
    },

    async clearDismissedOmpUpdate() {
      try {
        await backend.clearDismissedOmpUpdate();
      } catch (err) {
        get().reportError(err);
      }
    },

    async setRemoteEnabled(on) {
      try {
        await backend.setRemoteEnabled(on);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemoteBind(bind) {
      try {
        await backend.setRemoteBind(bind);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemotePort(port) {
      try {
        await backend.setRemotePort(port);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemoteTlsMode(mode) {
      try {
        await backend.setRemoteTlsMode(mode);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemoteAdvertiseLan(on) {
      try {
        await backend.setRemoteAdvertiseLan(on);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemotePublicOrigin(origin) {
      try {
        await backend.setRemotePublicOrigin(origin);
      } catch (err) {
        reportRemoteError(err);
        throw err;
      }
    },

    async regenerateRemoteToken() {
      try {
        await backend.regenerateRemoteToken();
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setRemotePassword(password) {
      try {
        await backend.setRemotePassword(password);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async clearRemotePassword() {
      try {
        await backend.clearRemotePassword();
      } catch (err) {
        reportRemoteError(err);
      }
    },

    // Rejections carry the join's own message (wrong password, unreachable,
    // duplicate nickname): the form renders it inline beside the fields.
    addRemoteInstance(input) {
      return backend.addRemoteInstance(input);
    },

    async updateRemoteInstance(id, patch) {
      try {
        await backend.updateRemoteInstance(id, patch);
      } catch (err) {
        get().reportError(err);
      }
    },

    async removeRemoteInstance(id) {
      try {
        await backend.removeRemoteInstance(id);
      } catch (err) {
        get().reportError(err);
      }
    },

    async reconnectRemoteInstance(id) {
      try {
        await backend.reconnectRemoteInstance(id);
      } catch (err) {
        get().reportError(err);
      }
    },

    async refreshRemoteInstanceState(id) {
      try {
        await backend.refreshRemoteInstanceState(id);
      } catch (err) {
        get().reportError(err);
      }
    },

    async setWebhooksEnabled(on) {
      try {
        await backend.setWebhooksEnabled(on);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    // Create and rotate carry the secret once and reject with the server's
    // message: the Webhooks page shows both inline (issue #997).
    createWebhook(input) {
      return backend.createWebhook(input);
    },

    async updateWebhook(id, patch) {
      try {
        await backend.updateWebhook(id, patch);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    rotateWebhookSecret(id) {
      return backend.rotateWebhookSecret(id);
    },

    async removeWebhook(id) {
      try {
        await backend.removeWebhook(id);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async clearWebhookDeliveries() {
      try {
        await backend.clearWebhookDeliveries();
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async setMcpEndpointEnabled(on) {
      try {
        await backend.setMcpEndpointEnabled(on);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    // Create and rotate carry the token once and reject with the server's
    // message: the MCP endpoint section shows both inline (issue #996).
    createMcpClient(input) {
      return backend.createMcpClient(input);
    },

    async updateMcpClient(id, patch) {
      try {
        await backend.updateMcpClient(id, patch);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    rotateMcpToken(id) {
      return backend.rotateMcpToken(id);
    },

    async removeMcpClient(id) {
      try {
        await backend.removeMcpClient(id);
      } catch (err) {
        reportRemoteError(err);
      }
    },

    async clearMcpCalls() {
      try {
        await backend.clearMcpCalls();
      } catch (err) {
        reportRemoteError(err);
      }
    },

    readOmpSettings(projectCwd) {
      return backend.readOmpSettings(projectCwd);
    },

    readWebSearchProviders() {
      // Uncached on purpose: the list belongs to the installed omp version, the
      // catalog read is ~1–3 s, and re-mounting the Providers page is the retry path.
      return backend.readWebSearchProviders();
    },

    readSttModels() {
      // Uncached on purpose, exactly like readWebSearchProviders: the catalog
      // belongs to the installed omp version and the provider keys, both of
      // which change without any event the store could subscribe to.
      return backend.readSttModels();
    },

    readAudioDevices() {
      // Uncached on purpose, exactly like readSttModels: devices hot-plug with
      // no event the store could subscribe to (issue #855).
      return backend.readAudioDevices();
    },

    readJudgeModels() {
      // Uncached on purpose, exactly like readSttModels: the catalog belongs to
      // the installed omp version and the provider keys, neither of which the
      // store can subscribe to.
      return backend.readJudgeModels();
    },

    readTtsModels() {
      // Uncached on purpose, exactly like readJudgeModels: the catalog belongs
      // to the installed omp version and the provider keys (issue #1816).
      return backend.readTtsModels();
    },

    readChatModels(instanceId = null) {
      // Uncached on purpose, exactly like readJudgeModels: the catalog belongs
      // to the target host's installed omp version and provider keys (#797, #1306).
      return backendFor(instanceId).readChatModels();
    },

    readModelCompat(provider, id) {
      return backend.readModelCompat(provider, id);
    },

    writeModelCompat(provider, id, value, revision) {
      return backend.writeModelCompat(provider, id, value, revision);
    },

    async ensureCompactionSettings(projectCwd) {
      // Cache hit (a failed read lands null, which is also cached): the value
      // is valid until a compaction.* write clears it or the app relaunches.
      if (projectCwd in get().compactionSettings) return;
      const existing = compactionInflight.get(projectCwd);
      if (existing) return existing;
      const generation = compactionGeneration;
      const fetch = (async () => {
        try {
          // Never rejects for missing keys — snapshot.error carries omp failures
          // (same contract Settings.tsx relies on when it reads the page).
          const snapshot = await backend.readOmpSettings(projectCwd || null);
          const value = snapshot.error === null
            ? compactionSettingsFromEntries(snapshot.entries)
            : null;
          // A compaction.* write bumped the generation and cleared the cache:
          // this pre-write snapshot is stale and must not re-land; the next
          // ensure refetches.
          set((s) =>
            generation !== compactionGeneration || projectCwd in s.compactionSettings
              ? s
              : { compactionSettings: { ...s.compactionSettings, [projectCwd]: value } },
          );
        } catch {
          // IPC hop failure: leave the key absent; the next HUD mount retries.
        }
      })();
      compactionInflight.set(projectCwd, fetch);
      try {
        await fetch;
      } finally {
        compactionInflight.delete(projectCwd);
      }
    },

    async ensureSteeringTargetSetting(projectCwd) {
      if (projectCwd in get().steeringTargetSettings) return;
      const existing = steeringTargetInflight.get(projectCwd);
      if (existing) return existing;
      const generation = steeringTargetGeneration;
      const fetch = (async () => {
        try {
          const snapshot = await backend.readOmpSettings(projectCwd || null);
          if (snapshot.error !== null) return; // absent: a later mount retries
          const raw = snapshot.entries.find((e) => e.key === "steeringTarget")?.value;
          const target: "steer" | "aside" = raw === "aside" ? "aside" : "steer";
          set((s) =>
            generation !== steeringTargetGeneration || projectCwd in s.steeringTargetSettings
              ? s
              : {
                  steeringTargetSettings: {
                    ...s.steeringTargetSettings,
                    [projectCwd]: target,
                  },
                },
          );
        } catch {
          // Leave absent on IPC failure so a later mount retries.
        }
      })();
      steeringTargetInflight.set(projectCwd, fetch);
      try {
        await fetch;
      } finally {
        steeringTargetInflight.delete(projectCwd);
      }
    },

    async ensureLiveProviderSetting(projectCwd) {
      if (projectCwd in get().liveProviderSettings) return;
      const existing = liveProviderInflight.get(projectCwd);
      if (existing) return existing;
      const generation = liveProviderGeneration;
      const fetch = (async () => {
        try {
          const snapshot = await backend.readOmpSettings(projectCwd || null);
          const providerRaw =
            snapshot.error === null
              ? snapshot.entries.find((e) => e.key === "live.provider")?.value
              : undefined;
          const endpointRaw =
            snapshot.error === null
              ? snapshot.entries.find((e) => e.key === "live.endpoint")?.value
              : undefined;
          const modelRaw =
            snapshot.error === null
              ? snapshot.entries.find((e) => e.key === "live.model")?.value
              : undefined;
          const entry = {
            provider: typeof providerRaw === "string" && providerRaw !== "" ? providerRaw : null,
            endpoint: typeof endpointRaw === "string" && endpointRaw !== "" ? endpointRaw : null,
            model: typeof modelRaw === "string" && modelRaw !== "" ? modelRaw : null,
          };
          set((s) =>
            generation !== liveProviderGeneration || projectCwd in s.liveProviderSettings
              ? s
              : {
                  liveProviderSettings: {
                    ...s.liveProviderSettings,
                    [projectCwd]: entry,
                  },
                },
          );
        } catch {
          // Leave absent on IPC failure.
        }
      })();
      liveProviderInflight.set(projectCwd, fetch);
      try {
        await fetch;
      } finally {
        liveProviderInflight.delete(projectCwd);
      }
    },

    writeOmpSetting(key, value) {
      return backend.writeOmpSetting(key, value).then(() => {
        // Writes target omp's GLOBAL layer, so every project's effective values
        // may change — clear the whole cache; the next HUD use refetches.
        if (key.startsWith("compaction.")) {
          compactionGeneration += 1;
          set({ compactionSettings: {} });
        }
        if (key === "steeringTarget") {
          steeringTargetGeneration += 1;
          set({ steeringTargetSettings: {} });
        }
        if (key === "live.provider" || key === "live.endpoint" || key === "live.model") {
          liveProviderGeneration += 1;
          set({ liveProviderSettings: {} });
        }
      });
    },

    readProviderKeys(projectCwd) {
      return backend.readProviderKeys(projectCwd);
    },

    setProviderKey(projectCwd, envName, value) {
      return backend.setProviderKey(projectCwd, envName, value);
    },

    clearProviderKey(projectCwd, envName) {
      return backend.clearProviderKey(projectCwd, envName);
    },

    replaceProviderOAuth(state) {
      const previous = get().providerOAuth.phase;
      set({ providerOAuth: state });
      // A finished sign-in adds new accounts to every live session's model
      // picker; a still-running session may need a restart to see them.
      if (state.phase === "done" && previous !== "done") {
        for (const tabId of Object.keys(get().rpc)) {
          void get().refreshAvailableModels(tabId);
        }
      }
    },

    readProviderOAuth() {
      return backend.readProviderOAuth();
    },

    startProviderOAuth(id) {
      return backend.startProviderOAuth(id);
    },

    submitProviderOAuthInput(value) {
      return backend.submitProviderOAuthInput(value);
    },

    cancelProviderOAuth() {
      return backend.cancelProviderOAuth();
    },

    signOutProviderOAuth(id, credentialId) {
      return backend.signOutProviderOAuth(id, credentialId);
    },
  };
};
