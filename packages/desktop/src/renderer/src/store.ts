import { create } from "zustand";
import type {
  AppUpdateState,
  BackendState,
  OmpUpdateState,
  PlanImplementationSource,
  ProviderOAuthState,
  RemoteState,
  SessionSummary,
} from "@omp-ui/core/types";
import type { McpEndpointState } from "@omp-ui/core/mcp-endpoint";
import type { WebhooksState } from "@omp-ui/core/webhook";
// (core/plan, advisor-stats, mcp-status imports moved to the frame-reduction slice for #295)
import { backend, displayMessage } from "./backend";
import type { PlanExecutionOptions } from "./lib/plan-concerns";
import type { AdvisorNote } from "./lib/transcript";
import { projectKey } from "./lib/project-key";
import { isRoutineRun } from "./lib/sidebar-sessions";
import { IS_ELECTRON } from "./lib/platform";
import { applyThemePreference, currentTheme, subscribeTheme, type Theme } from "./lib/themes";
import { applyFontFamily, currentFontFamilyId, resolveFontFamily } from "./lib/font-families";
import {
  applyTranscriptWidth,
  currentTranscriptWidthId,
  resolveTranscriptWidth,
} from "./lib/transcript-width";
import {
  applyTranscriptStyle,
  currentTranscriptStyleId,
  resolveTranscriptStyle,
} from "./lib/transcript-style";
import {
  applyGlassChrome,
  currentGlassChromeId,
  resolveGlassChrome,
} from "./lib/glass-chrome";
import { applyBackdropMotion, currentBackdropMotion } from "./lib/backdrop-motion";
import { createBranchesSlice } from "./store/slices/branches";
import { createBrowserPaneSlice } from "./store/slices/browser-pane";
import { createDevicePaneSlice } from "./store/slices/device-pane";
import { createDiffPaneSlice } from "./store/slices/diff-pane";
import { createEditorPaneSlice } from "./store/slices/editor-pane";
import { createCollabSlice } from "./store/slices/collab";
import { createNativeShareSlice } from "./store/slices/native-share";
import { createSharedDocsSlice } from "./store/slices/native-share-docs";
import { createSharedArtifactsSlice } from "./store/slices/native-share-artifacts";
import { createSharedSketchesSlice } from "./store/slices/shared-sketches";
import { createSoloSketchesSlice } from "./store/slices/solo-sketches";
import { createCommitRequestSlice, installCommitRequestRunner } from "./store/slices/commit-request";
import { createFrameReductionSlice } from "./store/slices/frame-reduction";
import { createStatsSlice } from "./store/slices/stats";
import { createFleetSlice } from "./store/slices/fleet";
import { createLabSlice } from "./store/slices/lab";
import { createArtifactsSlice } from "./store/slices/artifacts";
import { createAgentsSlice } from "./store/slices/agents";
import { createAgentParticipationSlice } from "./store/slices/agent-participation";
import {
  createRoutinesSlice,
  type PendingRoutineNavigation,
  type RoutineDraftArtifactSeed,
} from "./store/slices/routines";
export type { PendingRoutineNavigation, RoutineDraftArtifactSeed };
export type { RemoteHostFilter, RemoteTab } from "./store/types";
import {
  createCustomizationsSlice,
  type CustomizationsReloadPending,
  type CustomizationsRoute,
  type CustomizationsSection,
} from "./store/slices/customizations";
export type { CustomizationsReloadPending, CustomizationsRoute, CustomizationsSection };
import { createSwarmSlice } from "./store/slices/swarm";
import { createArtifactReferencesSlice } from "./store/slices/artifact-references";
import {
  createLiveAudioSlice,
  installLiveReplayGuards,
} from "./store/slices/live-audio";
import { createLifecycleSlice } from "./store/slices/lifecycle";
import { createMigrateSlice } from "./store/slices/migrate";
import { createHandoffSlice } from "./store/slices/handoff";
import { createPlanExecutionSlice } from "./store/slices/plan-execution";
import { createRpcCommandSlice } from "./store/slices/rpc-command";
import { playNotificationCue } from "./lib/notification-cues";
import { createSessionParamsSlice } from "./store/slices/session-params";
import { createSideQuestionsSlice } from "./store/slices/side-questions";
import { createSettingsSlice } from "./store/slices/settings";
import { createSettleSlice } from "./store/slices/settle";
import { createGpuSlice } from "./store/slices/gpu";
import { createSessionBulkSlice } from "./store/slices/session-bulk";
import { createSubagentControlSlice } from "./store/slices/subagent-control";
import { createHostControlsSlice } from "./store/slices/host-controls";
import {
  createUnreadSlice,
  installUnreadViewListeners,
} from "./store/slices/unread";
import { createAsyncJobsSlice } from "./store/slices/async-jobs";
import {
  browserPaneWriters,
  devicePaneWriters,
  createMachinery,
  persistedPlanHandoffs,
  shellWriters,
  fleetTerminalWriters,
  stopOwnedLiveCallsForUnload,
  termWriters,
} from "./store/slices/shared";
import { createUpdatesSlice } from "./store/slices/updates";
import {
  createViewSlice,
  findInstance,
  findRecord,
  installDesktopViewPersistence,
  installLiveVoiceParkResumeGuard,
  installViewedTabReporter,
  restoreDesktopView,
} from "./store/slices/view";
import type { RpcTabState, UiStore } from "./store/types";
export type {
  BranchActivity,
  BrowserPaneView,
  CapabilitiesToolFeedbackStatus,
  CollabTabView,
  CompactSurface,
  CompactionMethodsLoad,
  BulkDeleteConfirmation,
  DevicePaneView,
  DeleteConfirmation,
  ErrorNotice,
  ExperimentsCache,
  LabView,
  LifecycleConfirmation,
  NewExperimentSpec,
  PlanRevisionNotes,
  RpcFailure,
  RpcTabState,
  SettingsPage,
  SidebarSessionState,
  TabInfo,
  TuiHandoff,
  UiStore,
} from "./store/types";
export {
  effectivePlanEnabled,
  findInstance,
  findOwner,
  findRecord,
  findWorktreeHolderSession,
  finishWorktreeTabId,
  forkSourceOf,
  isChatTab,
  isHomeView,
  liveForksOf,
  checkoutOccupant,
  occupantActivityPhrase,
  type CheckoutOccupant,
  effectiveWorkspacePolicy,
  sessionProjectFace,
  sessionCwd,
  sessionConfigCwd,
  viewedClientId,
  worktreeSharers,
} from "./store/slices/view";
export { skipConfirmationCovers } from "./store/slices/lifecycle";
export {
  USAGE_REFRESH_MS,
  QUEUE_SETTLE_REFRESH_MS,
  COMPACTION_USAGE_RETRY_MS,
  COMPACTION_USAGE_MAX_ATTEMPTS,
} from "./store/slices/frame-reduction";
export { canSettle } from "./store/slices/settle";
export { supportsBulkAction, type BulkAction } from "./store/slices/session-bulk";
export { hasAnyRoutinesHost } from "./store/slices/routines";
export {
  COMPACT_SETTLE_DEADLINE_MS,
  RPC_COMMAND_TIMEOUT_MS,
  RpcCommandTimeoutError,
  STREAM_STALL_THRESHOLD_MS,
  STREAM_STALL_TICK_MS,
  TRANSCRIPT_FLUSH_MS,
  deriveSidebarSessionState,
  isLateAckCommand,
  registerBrowserPaneWriter,
  registerDevicePaneWriter,
  registerShellWriter,
  registerFleetTerminalWriter,
  registerTermWriter,
} from "./store/slices/shared";

// Native chrome is painted by the OS, not CSS — the frameless titlebar overlay
// only changes through main. This lives here rather than in lib/themes.ts so
// the theme module stays bridge-free: the preload-less plan verifier page
// imports it (issue #657). A mocked bridge may lack the method and main
// already swallows platform errors, so neither may take a theme switch down.
function paintWindowChrome(theme: Theme): void {
  try {
    void backend
      .setWindowChrome(theme.tokens["--color-void"], theme.tokens["--color-ink-mid"])
      .catch(() => {});
  } catch {
    // No bridge method: native chrome keeps its previous colour.
  }
}
// lib/themes.ts applied the persisted theme while it evaluated, before this
// subscription existed, so paint that one now.
paintWindowChrome(currentTheme());
subscribeTheme(paintWindowChrome);

// StrictMode double-invokes effects in dev, and the preload listener API has
// no unsubscribe — init must be idempotent or every listener registers twice.
let initialized = false;
let eventsRegistered = false;

export const useStore = create<UiStore>()((set, get, api) => {
  const m = createMachinery(set, get, api);
  const branchesSlice = createBranchesSlice(set, get);
  const plan = createPlanExecutionSlice(set, get, m, {
    spawnFreshImplementation: (
      tabId: string,
      planText: string | null,
      planImplementationSource: Readonly<PlanImplementationSource>,
      concerns: readonly AdvisorNote[],
      options?: PlanExecutionOptions,
    ) =>
      lifecycle.spawnFreshImplementation(tabId, planText, planImplementationSource, concerns, options),
  });
  const {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
    reconcilePlanGates,
  } = plan;
  const lifecycle = createLifecycleSlice(set, get, m, {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
  });
  const rpcCommandSlice = createRpcCommandSlice(set, get, m, {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
    reconcilePlanGates,
    // Deferred: the sessionParams slice is built below this one; boot
    // happens long after module wiring, so the late binding is safe (#555).
    reconcilePendingDialogs: (state) => sessionParams.reconcilePendingDialogs(state),
    reconcileBridgeAvailability: (state) => reconcileBridgeAvailability(state),
  });
  const sessionParams = createSessionParamsSlice(set, get, m, {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
    prepareRpcRelaunch: lifecycle.prepareRpcRelaunch,
  });
  const frame = createFrameReductionSlice(get, m, {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
  });
  const browserPane = createBrowserPaneSlice(set, get, m);
  const devicePane = createDevicePaneSlice(set, get, m);
  const diffPane = createDiffPaneSlice(set, get);
  const editorPane = createEditorPaneSlice(set, get);
  const lab = createLabSlice(set, get, m, { resolveSpawnParams: lifecycle.resolveSpawnParams });
  const stats = createStatsSlice(set, get);
  const fleet = createFleetSlice(set, get);
  const collab = createCollabSlice(set, get);
  const sideQuestions = createSideQuestionsSlice(set, get, m);
  const migrate = createMigrateSlice(set, get);
  const handoff = createHandoffSlice(set, get);
  const subagentControl = createSubagentControlSlice(get, m);
  const hostControls = createHostControlsSlice(get, m);
  const asyncJobs = createAsyncJobsSlice(get, m);
  const liveAudio = createLiveAudioSlice(get, set);
  const settle = createSettleSlice(set, get);
  const gpu = createGpuSlice(set, get, api);
  const sessionBulk = createSessionBulkSlice(get);
  /**
   * Repaints the document to match the registry's theme preference and
   * stored themes (issues #999, #1168). The registry stays authoritative;
   * lib/themes.ts keeps only a localStorage mirror so the first frame paints
   * before this runs, and skips the repaint when the effective theme is
   * unchanged.
   */
  const syncTheme = (s: BackendState): void => {
    applyThemePreference(
      { themeMode: s.themeMode, themeId: s.themeId, lightThemeId: s.lightThemeId, darkThemeId: s.darkThemeId },
      s.storedThemes,
    );
  };

  /**
   * Repaints the document to match the registry's persisted fontFamilyId —
   * the same registry-authoritative, localStorage-mirror split as syncTheme.
   * The id guard stops a redundant broadcast from re-writing the three
   * font properties on every state change.
   */
  const syncFontFamily = (s: BackendState): void => {
    const f = resolveFontFamily(s.fontFamilyId);
    if (f.id !== currentFontFamilyId()) applyFontFamily(f);
  };

  /**
   * Repoints the transcript column caps to match the registry's persisted
   * transcriptWidth — the same registry-authoritative, localStorage-mirror
   * split as syncTheme. The id guard stops a redundant broadcast from
   * re-writing the two custom properties on every state change.
   */
  const syncTranscriptWidth = (s: BackendState): void => {
    const w = resolveTranscriptWidth(s.transcriptWidth);
    if (w.id !== currentTranscriptWidthId()) applyTranscriptWidth(w);
  };

  /**
   * Re-applies the registry's persisted transcriptStyle (issue #1487) — the
   * same registry-authoritative, localStorage-mirror split as syncTranscriptWidth.
   */
  const syncTranscriptStyle = (s: BackendState): void => {
    const style = resolveTranscriptStyle(s.transcriptStyle);
    if (style !== currentTranscriptStyleId()) applyTranscriptStyle(style);
  };

  /**
   * Re-applies the registry's persisted glassChrome — the same
   * registry-authoritative, localStorage-mirror split as syncTheme.
   */
  const syncGlassChrome = (s: BackendState): void => {
    const g = resolveGlassChrome(s.glassChrome);
    if (g.id !== currentGlassChromeId()) applyGlassChrome(g);
  };

  /**
   * Re-applies the registry's persisted backdropMotion (issue #1168) — the
   * same registry-authoritative, localStorage-mirror split as syncGlassChrome.
   */
  const syncBackdropMotion = (s: BackendState): void => {
    if (s.backdropMotion !== currentBackdropMotion()) applyBackdropMotion(s.backdropMotion);
  };

  /**
   * Reconciles mounted tabs with the authoritative project snapshot. Local
   * tabs follow the local registry. Joined remote instances are authoritative
   * for their sessions, while unreachable instances retain their last-known
   * tabs. Runs before `state` is replaced so a remote rejoin can re-boot native
   * tabs and redraw terminal tabs from the previous instance status.
   */
  const reconcileTabs = (next: BackendState): { reboot: string[]; reloadSwarm: string[] } => {
    const s = get();
    if (s.tabs.length === 0) return { reboot: [], reloadSwarm: [] };
    const localTabIds = new Set<string>();
    for (const group of next.projects) {
      for (const session of group.sessions) localTabIds.add(session.tabId);
    }
    for (const chat of next.chats) localTabIds.add(chat.tabId);
    for (const session of next.ephemeralSessions ?? []) localTabIds.add(session.tabId);
    const rejoined = new Set<string>();
    for (const inst of next.remoteInstances) {
      if (inst.status !== "joined") continue;
      if (findInstance(s.state, inst.id)?.status !== "joined") rejoined.add(inst.id);
    }
    const dropped: string[] = [];
    const redraw: string[] = [];
    const reboot: string[] = [];
    const reloadSwarm: string[] = [];
    const dormant: string[] = [];
    for (const tab of s.tabs) {
      if (tab.instanceId === null) {
        if (!localTabIds.has(tab.tabId)) dropped.push(tab.tabId);
        continue;
      }
      const inst = findInstance(next, tab.instanceId);
      if (inst === undefined) {
        dropped.push(tab.tabId);
        continue;
      }
      if (inst.status !== "joined") {
        // Requests belong to the joined owner lifetime, not the retained tab.
        // Invalidate before React can coalesce a disconnect and rejoin.
        if (findInstance(s.state, inst.id)?.status === "joined") {
          m.invalidateDevicePane(tab.tabId);
          plan.invalidateTranscriptPlanSources(tab.tabId);
        }
        continue;
      }
      let record: SessionSummary | undefined;
      for (const group of inst.projects) {
        record = group.sessions.find((r) => r.tabId === tab.tabId);
        if (record !== undefined) break;
      }
      if (record === undefined) {
        record = inst.ephemeralSessions?.find((r) => r.tabId === tab.tabId);
      }
      if (record === undefined) {
        if (inst.provisionalTabIds?.includes(tab.tabId) === true) continue;
        dropped.push(tab.tabId);
        continue;
      }
      if (!rejoined.has(inst.id)) continue;
      if (!tab.hidden && record.swarm != null) reloadSwarm.push(tab.tabId);
      // The remote may have hibernated the session while we were away: there
      // is no process to re-boot into, so the tab takes the hibernated face.
      if (record.live !== "live") dormant.push(tab.tabId);
      else if (tab.mode === "pty") redraw.push(tab.tabId);
      else reboot.push(tab.tabId);
    }
    for (const tabId of dropped) lifecycle.dropTab(tabId);
    for (const tabId of dormant) lifecycle.teardownProcess(tabId, 0, true);
    if (redraw.length > 0) {
      set((cur) => {
        const ptyRedrawRevision = { ...cur.ptyRedrawRevision };
        for (const tabId of redraw) ptyRedrawRevision[tabId] = (ptyRedrawRevision[tabId] ?? 0) + 1;
        return { ptyRedrawRevision };
      });
    }
    return { reboot, reloadSwarm };
  };
  const reconcileBridgeAvailability = (next: BackendState): void => {
    const summaries = [
      ...next.projects.flatMap((group) => group.sessions),
      ...next.chats,
      ...(next.ephemeralSessions ?? []),
      ...next.remoteInstances
        .filter((instance) => instance.status === "joined")
        .flatMap((instance) => [
          ...instance.projects.flatMap((group) => group.sessions),
          ...(instance.ephemeralSessions ?? []),
        ]),
    ];
    set((current) => {
      let changed = false;
      let rpc = current.rpc;
      for (const summary of summaries) {
        const availability = summary.bridgeAvailability;
        const tab = rpc[summary.tabId];
        if (availability === undefined || tab === undefined) continue;
        const needPlan = !availability.plan && tab.plan?.unavailable !== "bridge-unavailable";
        const needAdvisor = !availability.advisorStats && tab.advisorStats?.unavailable !== "bridge-unavailable";
        if (!needPlan && !needAdvisor) continue;
        if (!changed) {
          rpc = { ...current.rpc };
          changed = true;
        }
        const nextTab = { ...tab };
        if (needPlan) {
          nextTab.plan = {
            enabled: false,
            planFilePath: null,
            planAbsPath: null,
            approved: false,
            unavailable: "bridge-unavailable",
          };
        }
        if (needAdvisor) {
          nextTab.advisorStats = {
            available: false,
            unavailable: "bridge-unavailable",
            configured: false,
            active: false,
            model: null,
            subscription: false,
            contextWindow: 0,
            contextTokens: 0,
            cost: 0,
            totalTokens: 0, advisors: [], configWarnings: [],
          };
        }
        rpc[summary.tabId] = nextTab;
      }
      return changed ? { rpc } : {};
    });
  };
  let artifactSummaryTimer: NodeJS.Timeout | undefined;
  const scheduleArtifactSummaryRefresh = (): void => {
    clearTimeout(artifactSummaryTimer);
    artifactSummaryTimer = setTimeout(() => {
      artifactSummaryTimer = undefined;
      void get().refreshArtifactSummary();
    }, 200);
  };
  const applyAuthoritativeState = (state: BackendState, reconnect = false): void => {
    const previous = get().state;
    const wasArtifactEnabled = get().state?.artifactLibraryEnabled === true;
    const prevPlanReviews = get().state?.planReviews ?? [];
    const { reboot, reloadSwarm } = reconcileTabs(state);
    const observedPlanHandoffs = persistedPlanHandoffs(state);
    set((current) => {
      const handedOffFor: Record<string, string> = {};
      for (const [sourceTabId, implementationTabId] of Object.entries(
        observedPlanHandoffs,
      )) {
        // The launch-ordered persisted winner is stable under registry reorders
        // and activity broadcasts. Only a different launch re-arms a source
        // the human released; repeated snapshots must preserve that release.
        if (
          current.observedPlanHandoffs[sourceTabId] !== implementationTabId ||
          current.handedOffFor[sourceTabId] === implementationTabId
        ) {
          handedOffFor[sourceTabId] = implementationTabId;
        }
      }
      let tabsChanged = false;
      const nextTabs = current.tabs.map((tab) => {
        const record = findRecord(state, tab.tabId);
        if (record && record.mode !== tab.mode) {
          tabsChanged = true;
          return { ...tab, mode: record.mode };
        }
        return tab;
      });
      let nextSwarmsById: typeof current.swarmsById | undefined;
      const cachedSwarmIds = Object.keys(current.swarmsById);
      if (cachedSwarmIds.length > 0) {
        const liveSwarmIds = new Set<string>();
        for (const summary of state.swarms ?? []) liveSwarmIds.add(summary.swarmId);
        for (const group of state.projects) {
          for (const session of group.sessions) {
            if (session.swarm?.swarmId) liveSwarmIds.add(session.swarm.swarmId);
          }
        }
        for (const chat of state.chats) {
          if (chat.swarm?.swarmId) liveSwarmIds.add(chat.swarm.swarmId);
        }
        for (const session of state.ephemeralSessions ?? []) {
          if (session.swarm?.swarmId) liveSwarmIds.add(session.swarm.swarmId);
        }
        for (const inst of state.remoteInstances) {
          if (inst.status === "joined") {
            for (const summary of inst.swarms ?? []) liveSwarmIds.add(summary.swarmId);
          }
          for (const group of inst.projects) {
            for (const session of group.sessions) {
              if (session.swarm?.swarmId) liveSwarmIds.add(session.swarm.swarmId);
            }
          }
          for (const session of inst.ephemeralSessions ?? []) {
            if (session.swarm?.swarmId) liveSwarmIds.add(session.swarm.swarmId);
          }
        }
        let pruned = false;
        for (const id of cachedSwarmIds) {
          if (!liveSwarmIds.has(id)) {
            pruned = true;
            break;
          }
        }
        if (pruned) {
          nextSwarmsById = {};
          for (const id of cachedSwarmIds) {
            if (liveSwarmIds.has(id)) nextSwarmsById[id] = current.swarmsById[id];
          }
        }
      }
      return {
        state,
        handedOffFor,
        observedPlanHandoffs,
        tabs: tabsChanged ? nextTabs : current.tabs,
        ...(nextSwarmsById !== undefined ? { swarmsById: nextSwarmsById } : {}),
      };
    });
    get().reconcileReviews(previous, reconnect);
    get().reconcileSharedDocs(previous, reconnect);
    get().reconcileSharedArtifacts(previous, reconnect);
    if (previous?.nativeSharingEnabled !== false && state.nativeSharingEnabled === false) {
      get().clearAllSharedCanvasState();
    }
    for (const tabId of reboot) void get().bootRpcTab(tabId);
    for (const tabId of reloadSwarm) void get().loadSwarm(tabId);
    // Raise a single unread mark on the planner when a linked plan review concludes (approved or needs-human).
    for (const pr of state.planReviews ?? []) {
      if (pr.phase !== "approved" && pr.phase !== "needs-human") continue;
      const prev = prevPlanReviews.find((p) => p.linkId === pr.linkId);
      if (prev !== undefined && prev.phase !== pr.phase) {
        if (get().activeTabId !== pr.plannerTabId) {
          get().markUnread(
            pr.plannerTabId,
            pr.phase === "approved"
              ? `Plan review approved: ${pr.verdictSummary ?? pr.planTitle}`
              : `Plan review needs you: ${pr.reason ?? pr.verdictSummary ?? pr.planTitle}`,
          );
        }
      }
    }
    syncTheme(state);
    syncFontFamily(state);
    syncTranscriptWidth(state);
    syncTranscriptStyle(state);
    syncGlassChrome(state);
    syncBackdropMotion(state);
    reconcilePlanGates(state);
    reconcileBridgeAvailability(state);
    get().syncAgents();
    rpcCommandSlice.reconcilePlan(state);
    // A deleted session — or any Routine run (ADR-0100, #1465) — holds no
    // unread mark (issue #1037): the registry is the truth, and only local
    // non-routine rows ever retain marks. Pruning Routine runs here also clears
    // any mark raised before the session record landed or hydrated from storage.
    if (Object.keys(get().unread).length > 0) {
      const liveTabIds = new Set<string>();
      for (const group of state.projects) {
        for (const session of group.sessions) {
          if (!isRoutineRun(session)) liveTabIds.add(session.tabId);
        }
      }
      for (const chat of state.chats) liveTabIds.add(chat.tabId);
      for (const session of state.ephemeralSessions ?? []) {
        if (!isRoutineRun(session)) liveTabIds.add(session.tabId);
      }
      get().pruneUnread(liveTabIds);
    }
    sessionParams.reconcilePendingDialogs(state);
    rpcCommandSlice.reconcileGoals(state);
    rpcCommandSlice.reconcileAutoresearch(state);
    rpcCommandSlice.reconcileVibe(state);
    get().reconcileRoutinesInstances(state);
    const isArtifactEnabled = state.artifactLibraryEnabled === true;
    if (!isArtifactEnabled) {
      clearTimeout(artifactSummaryTimer);
      artifactSummaryTimer = undefined;
      if (get().artifactPendingReviewCount !== 0) set({ artifactPendingReviewCount: 0 });
      if (get().artifacts !== null) get().closeArtifacts();
    } else if (!wasArtifactEnabled) {
      void get().refreshArtifactSummary();
    }
  };



  return {
    ...createViewSlice(set, get, api),
    ...createUnreadSlice(set, get, api),
    ...createSettingsSlice(set, get, api),
    ...createUpdatesSlice(set, get, api),
    ...lifecycle,
    ...sessionParams,
    ...browserPane,
    ...devicePane,
    ...diffPane,
    ...editorPane,
    ...createCommitRequestSlice(set, get),
    ...lab,
    ...stats,
    ...fleet,
    ...createArtifactsSlice(set, get),
    ...createRoutinesSlice(set, get),
    ...createAgentsSlice(set, get),
    ...createAgentParticipationSlice(set, get),
    ...createCustomizationsSlice(set, get),
    ...createSwarmSlice(set, get, m),
    worktreeSetupState: {},
    dismissWorktreeSetupState: (tabId) =>
      set((s) => {
        if (!(tabId in s.worktreeSetupState)) return s;
        const next = { ...s.worktreeSetupState };
        delete next[tabId];
        return { worktreeSetupState: next };
      }),
    ...createArtifactReferencesSlice(set, get),
    ...collab,
    ...createNativeShareSlice(set, get),
    ...createSharedDocsSlice(set, get),
    ...createSharedArtifactsSlice(set, get),
    ...createSharedSketchesSlice(set, get),
    ...createSoloSketchesSlice(set, get),
    ...sideQuestions,
    ...migrate,
    ...handoff,
    ...settle,
    ...gpu,
    ...sessionBulk,
    ...subagentControl,
    ...hostControls,
    ...asyncJobs,
    ...liveAudio,
    state: null,
    exited: {},
    liveVoice: {},
    hibernated: {},
    handedOffFor: {},
    observedPlanHandoffs: {},
    rpc: {},
    branches: branchesSlice.branches,
    branchActivity: branchesSlice.branchActivity,
    branchDiffRevision: branchesSlice.branchDiffRevision,
    refreshBranches: branchesSlice.refreshBranches,
    checkoutGitBranch: branchesSlice.checkoutGitBranch,
    pullGitBranch: branchesSlice.pullGitBranch,
    refreshBranchDiff: branchesSlice.refreshBranchDiff,
    pushGitBranch: branchesSlice.pushGitBranch,
    getPullRequestUrl: branchesSlice.getPullRequestUrl,
    resolveMergeDestination: branchesSlice.resolveMergeDestination,
    readMergeBackStatus: branchesSlice.readMergeBackStatus,
    createBranch: branchesSlice.createBranch,
    mergeWorktreeBranch: branchesSlice.mergeWorktreeBranch,
    suggestBranchName: branchesSlice.suggestBranchName,

    async init() {
      if (initialized) return;
      initialized = true;
      if (eventsRegistered) return;
      eventsRegistered = true;
      let hydrating = true;
      let pushedState: BackendState | undefined;
      let pushedAppUpdate: AppUpdateState | undefined;
      let pushedOmpUpdate: OmpUpdateState | undefined;
      let pushedRemote: RemoteState | undefined;
      let pushedWebhooks: WebhooksState | undefined;
      let pushedMcpEndpoint: McpEndpointState | undefined;
      let pushedProviderOAuth: ProviderOAuthState | undefined;

      backend.onStateChanged((next) => {
        if (hydrating) {
          pushedState = next;
          return;
        }
        applyAuthoritativeState(next);
      });
      backend.onHandoffProgress?.((progress) => get().applyHandoffProgress(progress));
      backend.onArtifactLibraryChanged((event) => {
        if (event.kind === "disabled") {
          clearTimeout(artifactSummaryTimer);
          artifactSummaryTimer = undefined;
          set({ artifactPendingReviewCount: 0 });
          get().closeArtifacts();
        } else if (event.kind !== "thumbnail") {
          scheduleArtifactSummaryRefresh();
        }
        get().invalidateArtifactLibrary(event);
      });
      // #498: the checkout moved outside this client — a remote transport
      // checkout executing on its owner, a host-side release switch, or a git
      // command in a terminal. Re-read local refs only; upstream freshness stays
      // on the focus/menu network paths. Skip projects no snapshot exists for:
      // their chip will fetch on mount.
      backend.onBranchChanged((projectCwd, instanceId) => {
        get().invalidateReviews(projectCwd, instanceId ?? null);
        const key = projectKey(instanceId ?? null, projectCwd);
        if (get().branches[key] === undefined) return;
        void get().refreshBranches(projectCwd, { fetchUpstream: false }, instanceId ?? null);
      });
      backend.onPtyData((tabId, data) => termWriters.get(tabId)?.(data));
      backend.onPtyExit((tabId, code) =>
        lifecycle.teardownProcess(tabId, code),
      );
      backend.onSessionHibernated((tabId) =>
        lifecycle.teardownProcess(tabId, 0, true),
      );
      // A merged pull request settled sessions on their host (issue #985):
      // the teardown rides session:hibernated; this adds the Undo toast.
      backend.onSessionsAutoSettled((sessions) => get().recordAutoSettle(sessions));
      // OS notification click (issue #271): resurface the session's tab —
      // openSession is the hide/resurface path; main dedupes the resume
      // against a live process, so a late-joining renderer never
      // double-spawns. The event fans out to every renderer, so a click
      // resurfaces the tab in all of them.
      backend.onFocusSession((tabId) => {
        void get().openSession(tabId);
      });
      backend.onFocusRoutine((routineId) => {
        get().focusRoutine(routineId);
      });
      backend.onShellData((tabId, data) => shellWriters.get(tabId)?.(data));
      backend.onFleetTerminalData((terminalId, data) => fleetTerminalWriters.get(terminalId)?.(data));
      backend.onShellExit((tabId, code) => {
        set((s) => {
          // The handoff TUI quit, so its banner switches from "send" to
          // "restart session"; a plain login shell leaves the map identical.
          const staged = s.tuiHandoff[tabId];
          return {
            shellExited: { ...s.shellExited, [tabId]: code },
            tuiHandoff:
              staged && staged.phase !== "exited"
                ? { ...s.tuiHandoff, [tabId]: { ...staged, phase: "exited" } }
                : s.tuiHandoff,
          };
        });
      });
      backend.onWorktreeSetupState?.((tabId, state) => {
        set((s) => {
          if (state === null || state.phase === "done") {
            if (!(tabId in s.worktreeSetupState)) return s;
            const next = { ...s.worktreeSetupState };
            delete next[tabId];
            return { worktreeSetupState: next };
          }
          return {
            worktreeSetupState: { ...s.worktreeSetupState, [tabId]: state },
          };
        });
      });
      backend.onBrowserPaneFrame((tabId, frame) => browserPaneWriters.get(tabId)?.(frame));
      backend.onBrowserPaneState((tabId, state) => get().handleBrowserPaneState(tabId, state));
      backend.onDevicePaneFrame((tabId, frame) => devicePaneWriters.get(tabId)?.(frame));
      backend.onDevicePaneState((tabId, state) => get().handleDevicePaneState(tabId, state));
      backend.onRpcFrame((tabId, frame) => get().handleRpcFrame(tabId, frame));
      backend.onAppUpdateState((appUpdate) => {
        if (hydrating) {
          pushedAppUpdate = appUpdate;
          return;
        }
        get().replaceAppUpdate(appUpdate);
      });
      backend.onOmpUpdateState((ompUpdate) => {
        if (hydrating) {
          pushedOmpUpdate = ompUpdate;
          return;
        }
        get().replaceOmpUpdate(ompUpdate);
      });
      backend.onRemoteState((remote) => {
        if (hydrating) {
          pushedRemote = remote;
          return;
        }
        get().replaceRemote(remote);
      });
      backend.onWebhooksState((webhooks) => {
        if (hydrating) {
          pushedWebhooks = webhooks;
          return;
        }
        get().replaceWebhooks(webhooks);
      });
      // Routines (ADR-0100, amended §8, #1306): local + joined-remote updates.
      backend.onAgentAlertOpen?.((itemId) => get().openAgents({ page: "queue", itemId }));
      backend.onAgentsChanged?.((hostId, seq) => get().invalidateAgents(hostId, seq, false));
      backend.onRemoteAgentsChanged?.((instanceId, seq) => get().invalidateAgents(instanceId, seq, true));
      // A session's model staged an agent create proposal: open the New agent
      // form prefilled when that session's tab is the active one.
      backend.onAgentsProposal?.((tabId, draft) => get().stageAgentProposal(tabId, draft));
      window.addEventListener("offline", () => get().clearAgents());
      window.addEventListener("online", () => get().syncAgents());
      backend.onRoutinesState((routines) => get().replaceRoutines(routines));
      backend.onRemoteRoutinesState((instanceId, routines) =>
        get().replaceRemoteRoutines(instanceId, routines),
      );
      // Experimental /swarm orchestration (ADR-0103, #1492)
      backend.onSwarmEvent((event) => get().applySwarmEvent(event));
      backend.onRemoteSwarmEvent((_instanceId, event) => get().applySwarmEvent(event));
      backend.onMcpEndpointState((mcpEndpoint) => {
        if (hydrating) {
          pushedMcpEndpoint = mcpEndpoint;
          return;
        }
        get().replaceMcpEndpoint(mcpEndpoint);
      });
      backend.onProviderOAuthState((s) => {
        if (hydrating) {
          pushedProviderOAuth = s;
          return;
        }
        get().replaceProviderOAuth(s);
      });
      backend.onCollabChanged((tabId, state) => get().applyCollabState(tabId, state));
      backend.onNativeShareState?.((shares) => {
        get().replaceNativeShares(shares);
        // Agent access to shared canvases depends on whether the session has an audience.
        for (const tabId of Object.keys(get().sharedSketchAgentAccessByTab)) {
          void get().refreshSharedSketchAgentAccess(tabId);
        }
      });
      backend.onManagedShareState?.((ms) => get().replaceManagedShareState(ms));
      backend.onNativeShareProjectsState?.((projects) => get().replaceNativeProjectShares(projects));
      backend.onSharePeopleState?.((peopleState) => get().replaceSharePeopleState(peopleState));
      backend.onNativeSharePresence?.((tabId, guests) => get().replaceNativeSharePresence(tabId, guests));
      backend.onNativeShareChat?.((tabId, msg) => get().appendNativeShareChat(tabId, msg));
      backend.onNativeShareReviewChanged?.((tabId, epoch, version) => get().invalidateReview(tabId, epoch, version));
      backend.onNativeShareChatDelivered?.((tabId, ids) => get().markNativeShareChatDelivered(tabId, ids));
      backend.onNativeShareQueueOwners?.((tabId, owners) => get().replaceNativeShareQueueOwners(tabId, owners));
      backend.onNativeShareDiffChanged?.((tabId) => get().bumpGuestDiffRevision(tabId));
      backend.onNativeShareRestoredDrafts?.((tabId, drafts) => get().applyRestoredDrafts(tabId, drafts));
      const sharedDocRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();
      backend.onSharedDocChanged?.((tabId, docId) => {
        clearTimeout(sharedDocRefreshTimers.get(docId));
        sharedDocRefreshTimers.set(docId, setTimeout(() => {
          sharedDocRefreshTimers.delete(docId);
          const current = get();
          const guestId = current.state?.guestSession?.guestId;
          const ownKey = !guestId
            ? "host"
            : guestId.startsWith("mbr:")
              ? `person:${guestId.slice("mbr:".length).split(":")[0]}`
              : `guest:${guestId}`;
          const hasDoc = Boolean(current.docsByDoc[docId]);
          void current.refreshSharedDoc(tabId, hasDoc ? docId : "").then((next) => {
            if (!next || next.updatedBy.key === ownKey) return;
            const latest = get();
            const unread = latest.docsUnreadByDoc[docId] ?? 0;
            set({ docsUnreadByDoc: { ...latest.docsUnreadByDoc, [docId]: unread + 1 } });
          }).catch(() => {});
        }, 120));
      });
      backend.onSharedDocPresence?.((_tabId, docId, cursors) => {
        set({ docsPresenceByDoc: { ...get().docsPresenceByDoc, [docId]: cursors } });
      });
      backend.onSharedDocGrants?.((tabId) => {
        void get().refreshSharedDoc(tabId, "");
      });
      backend.onSharedDocRevoked?.((tabId, docId) => {
        const current = get();
        const docsByDoc = { ...current.docsByDoc };
        const docsLocalByDoc = { ...current.docsLocalByDoc };
        const docsPresenceByDoc = { ...current.docsPresenceByDoc };
        delete docsByDoc[docId];
        delete docsLocalByDoc[docId];
        delete docsPresenceByDoc[docId];
        set({
          docsByDoc,
          docsLocalByDoc,
          docsPresenceByDoc,
          docsGrantsByTab: {
            ...current.docsGrantsByTab,
            [tabId]: (current.docsGrantsByTab[tabId] ?? []).filter((g) => g.docId !== docId),
          },
        });
      });
      const sharedArtifactSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
      backend.onSharedArtifactChanged?.((tabId, shareArtifactId) => {
        clearTimeout(sharedArtifactSyncTimers.get(shareArtifactId));
        sharedArtifactSyncTimers.set(
          shareArtifactId,
          setTimeout(() => {
            sharedArtifactSyncTimers.delete(shareArtifactId);
            const current = get();
            if (current.sharedArtifactById[shareArtifactId]) {
              void current.syncSharedArtifact(tabId, shareArtifactId).catch(() => {});
            } else {
              void current.refreshSharedArtifactList(tabId).catch(() => {});
            }
          }, 90),
        );
      });
      backend.onSharedArtifactGrants?.((tabId) => {
        void get().refreshSharedArtifactList(tabId).catch(() => {});
        if (IS_ELECTRON) {
          void get().refreshSharedArtifactOwnerGrants(tabId).catch(() => {});
        }
      });
      backend.onSharedArtifactRevoked?.((tabId, shareArtifactId, reason) => {
        clearTimeout(sharedArtifactSyncTimers.get(shareArtifactId));
        sharedArtifactSyncTimers.delete(shareArtifactId);
        get().handleSharedArtifactRevoked(tabId, shareArtifactId, reason);
      });
      backend.onSharedSketchEdited?.((tabId, sketchId, event) => get().receiveSharedSketchEdit(tabId, sketchId, event));
      backend.onSoloSketchEdited?.((tabId, sketchId, event) => get().receiveSoloSketchEdit(tabId, sketchId, event));
      backend.onSoloSketchList?.((tabId) => {
        if (get().soloSketchesByTab[tabId] !== undefined || get().canvasByTab[tabId]?.selected?.kind === "solo") {
          void get().refreshSoloSketches(tabId);
        }
      });
      backend.onSoloSketchSave?.((tabId, sketchId, state) => get().receiveSoloSketchSave(tabId, sketchId, state));
      backend.onSoloSketchAccess?.((tabId, state) => get().receiveSoloSketchAccess(tabId, state));
      backend.onSoloSketchOpen?.((tabId, sketchId, generation) => get().receiveSoloSketchOpen(tabId, sketchId, generation));
      backend.onSharedSketchAgentAccess?.((tabId) => void get().refreshSharedSketchAgentAccess(tabId));
      backend.onSharedSketchOpen?.((tabId, sketchId) => get().receiveSharedSketchOpen(tabId, sketchId));
      backend.onSharedSketchList?.((tabId) => void get().refreshSharedSketches(tabId));
      backend.onSharedSketchPointer?.((tabId, sketchId, author, live) =>
        get().receiveSharedSketchPointer(tabId, sketchId, author, live),
      );
      backend.onSharedSketchSave?.((tabId, sketchId, state) =>
        get().receiveSharedSketchSave(tabId, sketchId, state),
      );
      if (IS_ELECTRON) {
        void backend.managedShareGetState?.()
          .then((ms) => get().replaceManagedShareState(ms))
          .catch(() => {});
        void backend.nativeShareList?.()
          .then((shares) => get().replaceNativeShares(shares))
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === "Forbidden") return;
            get().reportError(new Error(`Native share list hydration failed: ${displayMessage(error)}`));
          });
        void backend.nativeShareListProjects?.()
          .then((projects) => get().replaceNativeProjectShares(projects))
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === "Forbidden") return;
            get().reportError(new Error(`Native project share list hydration failed: ${displayMessage(error)}`));
          });
        void backend.sharePeopleGetState?.()
          .then((peopleState) => get().replaceSharePeopleState(peopleState))
          .catch((error: unknown) => {
            if (error instanceof Error && error.message === "Forbidden") return;
            get().reportError(new Error(`People state hydration failed: ${displayMessage(error)}`));
          });
      }
      // The GPU process died (performance plan Phase 4): one dismissible
      // notice; recovery is relaunch and the card says so.
      backend.onGpuProcessCrashed((detail) => get().noteGpuCrash(detail));
      // A desktop notification just posted (main process): synthesize its
      // cue. The channel reaches this window only — remote web clients
      // never receive it.
      backend.onNotificationCue((cue) => playNotificationCue(cue));
      // Multiplayer state (issue #686): the snapshot of every PTY tab as main
      // last saw omp's registry. The channel is local-only — a remote web
      // renderer's bridge rejects it, and the silence is the truth there:
      // hosting lives on the host's machine.
      void backend
        .collabList()
        .then((snapshots) => {
          for (const snap of snapshots) get().applyCollabState(snap.tabId, snap.state);
        })
        .catch(() => {});
      let state: BackendState;
      let appUpdate: AppUpdateState;
      let ompUpdate: OmpUpdateState;
      let remote: RemoteState;
      let webhooks: WebhooksState;
      let mcpEndpoint: McpEndpointState;
      let providerOAuth: ProviderOAuthState;
      // Share one state:get promise across init + any guest optionalDesktop fallback.
      const stateRead = backend.getState();
      // Host Lite deliberately omits desktop services. Only that precise
      // refusal keeps the initial disabled state. Never mask network failures,
      // or make the authoritative state and remote reads optional (#1768).
      function optionalDesktop<T>(read: Promise<T>, channel: string, initial: T): Promise<T> {
        return read.catch(async (error: unknown) => {
          if (!IS_ELECTRON && error instanceof Error && error.message === `unknown channel ${channel}`) return initial;
          // Guest sockets fail closed to the shared tab: owner-only desktop
          // hydration channels are Forbidden, not a broken connection.
          if (error instanceof Error && error.message === "Forbidden") {
            const resolved = pushedState ?? await stateRead.catch(() => null);
            if (resolved?.guestSession != null) return initial;
          }
          throw error;
        });
      }
      try {
        [state, appUpdate, ompUpdate, remote, webhooks, mcpEndpoint, providerOAuth] = await Promise.all([
          stateRead,
          optionalDesktop(backend.getAppUpdateState(), "app:updateGetState", get().appUpdate),
          optionalDesktop(backend.getOmpUpdateState(), "omp:updateGetState", get().ompUpdate),
          optionalDesktop(backend.getRemoteState(), "remote:getState", get().remote),
          optionalDesktop(backend.getWebhooksState(), "webhooks:getState", get().webhooks),
          optionalDesktop(backend.getMcpEndpointState(), "mcp-endpoint:getState", get().mcpEndpoint),
          optionalDesktop(backend.getProviderOAuthState(), "provider-oauth:getState", get().providerOAuth),
        ]);
      } catch (err) {
        hydrating = false;
        if (pushedAppUpdate !== undefined) get().replaceAppUpdate(pushedAppUpdate);
        if (pushedOmpUpdate !== undefined) get().replaceOmpUpdate(pushedOmpUpdate);
        if (pushedRemote !== undefined) get().replaceRemote(pushedRemote);
        if (pushedWebhooks !== undefined) get().replaceWebhooks(pushedWebhooks);
        if (pushedMcpEndpoint !== undefined) get().replaceMcpEndpoint(pushedMcpEndpoint);
        if (pushedProviderOAuth !== undefined) get().replaceProviderOAuth(pushedProviderOAuth);
        if (pushedState !== undefined) applyAuthoritativeState(pushedState);
        throw err;
      }
      hydrating = false;
      set({
        appUpdate: pushedAppUpdate ?? appUpdate,
        ompUpdate: pushedOmpUpdate ?? ompUpdate,
        remote: pushedRemote ?? remote,
        webhooks: pushedWebhooks ?? webhooks,
        mcpEndpoint: pushedMcpEndpoint ?? mcpEndpoint,
        providerOAuth: pushedProviderOAuth ?? providerOAuth,
      });
      applyAuthoritativeState(pushedState ?? state);
      performance.mark("omp-ui:first-state");
      await restoreDesktopView(api);
      performance.mark("omp-ui:interactive");
      installDesktopViewPersistence(api);
      installViewedTabReporter(api);
      // Live voice parks in background tabs and resumes on return (#811);
      // installed with the other focus subscribers so the first change it
      // sees is post-restore.
      installLiveVoiceParkResumeGuard(api, m);
      // Replay pauses when its tab leaves the view and when live output
      // takes the audio back (#810); installed beside the mic guard so the
      // first transition it sees is post-restore, same rationale.
      installLiveReplayGuards(api);
      installCommitRequestRunner(api);
      // The Needs-attention stack (issue #1037): returning focus or visibility
      // to this window clears the viewed tab's mark, the same subscriber
      // grouping as the guards above so the first event it sees is post-restore.
      installUnreadViewListeners(get);
      // A closing or reloading renderer ends the calls whose peer it owns
      // (#968): the session host would otherwise keep a dead call open.
      window.addEventListener("pagehide", stopOwnedLiveCallsForUnload, { once: true });
      // First-run onboarding (issue #623): the desktop shell of a fresh install
      // opens the Getting started checklist once. Remote renderers never
      // auto-open — joining someone's app is not an install — and a surfaced
      // restore means this is not a first run (defensive: restoreDesktopView
      // can only surface tabs on a version bump, never with no history).
      if (IS_ELECTRON && state.gettingStartedSeen === false && get().tabs.length === 0) {
        set({ gettingStartedOpen: true });
      }
      if (
        IS_ELECTRON &&
        state.settledRetentionNoticeSeen === false &&
        state.settledRetentionDays !== null
      ) {
        set({ settledRetentionNoticeOpen: true });
      }
    },
    // Re-paired after a dropped browser socket (issue #890): reconcile the tab
    // list against the host and re-boot every live rpc-ui transcript — the same
    // full-history refetch (get_messages) a reload used to achieve, without
    // unmounting anything. PTY tabs need nothing: their xterm buffers are intact
    // in the live page and onPtyData resumes on the shared backend's listeners.
    async resyncAfterReconnect() {
      const connection = get().reviewConnection;
      let state: BackendState;
      try {
        state = await backend.getState();
      } catch {
        // A socket that died again mid-resync: the next status(true) re-runs this.
        return;
      }
      if (connection !== get().reviewConnection) return;
      applyAuthoritativeState(state, true);
      void get().resyncSharedDocsAfterReconnect();
      void get().resyncSharedArtifactsAfterReconnect();
      void get().resyncSharedSketches();
      if (state.artifactLibraryEnabled === true) void get().refreshArtifactSummary();
      for (const tab of get().tabs) {
        if (tab.hidden) continue;
        const rec = findRecord(state, tab.tabId);
        if (rec?.swarm) void get().loadSwarm(tab.tabId);
      }
      for (const tab of get().tabs) {
        if (tab.hidden) continue;
        const record = findRecord(state, tab.tabId);
        if (record !== undefined && record.live === "live" && record.mode === "rpc-ui") {
          void get().bootRpcTab(tab.tabId);
        }
      }
    },
    bootRpcTab: rpcCommandSlice.bootRpcTab,
    flagBootStall: rpcCommandSlice.flagBootStall,
    refreshAvailableModels: rpcCommandSlice.refreshAvailableModels,
    refreshCapabilities: rpcCommandSlice.refreshCapabilities,
    setSessionToolEnabled: rpcCommandSlice.setSessionToolEnabled,
    reloadHistory: rpcCommandSlice.reloadHistory,
    rpcCommand: rpcCommandSlice.rpcCommand,
    handleRpcFrame: frame.handleRpcFrame,
    setTabPainting: frame.setTabPainting,
    reportLiveLevels: frame.reportLiveLevels,

    setInitialPrompt: rpcCommandSlice.setInitialPrompt,
    dispatchEarlyTitle: rpcCommandSlice.dispatchEarlyTitle,
    armDelegatedTitle: rpcCommandSlice.armDelegatedTitle,
    fireDeferredTitle: rpcCommandSlice.fireDeferredTitle,
    renameSession: rpcCommandSlice.renameSession,
    refreshAutoTitle: rpcCommandSlice.refreshAutoTitle,
    acceptPlanReview: plan.acceptPlanReview,
    clearPlanReview: plan.clearPlanReview,
    executePlan: plan.executePlan,
    refinePlan: plan.refinePlan,
    sendPlanToCouncil: plan.sendPlanToCouncil,
    deferPlanReview: plan.deferPlanReview,
    dismissPlanReview: plan.dismissPlanReview,
    showPlanReview: plan.showPlanReview,
    representPlan: plan.representPlan,
    refreshTranscriptPlanStatus: plan.refreshTranscriptPlanStatus,
    loadTranscriptPlanSources: plan.loadTranscriptPlanSources,
    adoptTranscriptPlan: plan.adoptTranscriptPlan,
    dismissProposedPlan: plan.dismissProposedPlan,
    loadPlanText: plan.loadPlanText,
    setPlanReadiness: plan.setPlanReadiness,

    appendNotice: frame.appendNotice,
  };
});

// Advisor auto-reply is an app-level setting (issue #111); each tab's
// advisorReply is a seeded snapshot of it. Any state write that flips the
// setting — a settings broadcast, init's first getState, a boot-time fetch —
// sweeps every open rpc tab. Module scope, not init(): the store module is
// evaluated once per renderer, and store tests never call the one-shot init().
useStore.subscribe((curr, prev) => {
  const next = curr.state?.advisorAutoReply;
  if (next === undefined || next === prev.state?.advisorAutoReply) return;
  let changed = false;
  const rpc: Record<string, RpcTabState> = {};
  for (const [tabId, tab] of Object.entries(curr.rpc)) {
    if (tab.advisorReply === next) {
      rpc[tabId] = tab;
    } else {
      rpc[tabId] = { ...tab, advisorReply: next };
      changed = true;
    }
  }
  if (changed) useStore.setState({ rpc });
});
