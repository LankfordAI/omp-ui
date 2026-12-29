// Session lifecycle domain (decomposed for #295): project and tab ops,
// spawn/resume/switch, delete confirmation, TUI handoff, and the
// console/search drawer toggles.
import type {
  DeleteSessionPreview,
  DeleteSessionResult,
  DiscardedApplyResult,
  DiscardedChange,
  DocumentAttachment,
  ImageAttachment,
  KnowledgeHome,
  ProjectIcon,
  ProjectIconRequest,
  PlanImplementationSource,
  SessionMode,
  SessionReference,
  SessionWorktree,
  SpawnRequest,
  SpawnWorktree,
  WorktreeReleaseOptions,
  WorktreeReleaseResult,
  WorktreeSyncResult,
  WorkspacePolicy,
  FinishOutcome,
  ProjectWorktreeSetup,
  SwarmRoleModels,
} from "@omp-ui/core/types";
import type { ProjectMcpPreference } from "@omp-ui/core/mcp-preferences";
import { LOCAL_MACHINE_KEY } from "@omp-ui/core/fleet";
import type { FleetSyncBaseMode } from "@omp-ui/core/fleet-git-sync";
import { GUIDED_ROUTINE_COMMAND } from "@omp-ui/core/routine";
import { LINKED_BUILDER_CONTRACT_SUFFIX } from "@omp-ui/core/plan-review";
import { backend, backendFor } from "../../backend";
import {
  PRECISE_UNAVAILABLE_NOTICE,
  composeImplementationPrompt,
  planGoalObjective,
  wantsPreciseMode,
  type PlanExecutionOptions,
} from "../../lib/plan-concerns";
import { armPlanGoal } from "./plan-goal-dispatch";
import { startPlanSwarm } from "./plan-swarm-dispatch";
import { gitResolutionPrompt, type GitResolutionTrigger } from "../../lib/git-resolution-prompt";
import { worktreeMergeResolutionState } from "../../lib/worktree-merge-resolution";
import { supportsNativeLive } from "../../lib/live-voice";
import { isRemoteSurface } from "../../lib/responsive";
import { planSeedInfo, planSeedText } from "../../lib/plan-seed";
import { composeCarryoverContext } from "../../lib/carryover-context";
import type { Annotation } from "@omp-ui/core/annotations";
import type { DraftSessionReference } from "../../lib/session-references";
import type { ArtifactReference, ArtifactRefreshEntry, DraftArtifactReference } from "@omp-ui/core/artifacts";
import type { DocumentRef } from "../../lib/document-context";
import { noticeItem, settleRunningItems, type AdvisorNote } from "../../lib/transcript";
import { randomId } from "../../lib/random-id";
import { projectKey } from "../../lib/project-key";
import { repositoryMembers } from "../../lib/repository-members";
import { isSessionSettled } from "../../lib/sidebar-sessions";
import {
  dropExited,
  dropHibernated,
  dropLiveVoiceBadge,
  dropTuiHandoff,
  peekTabRuntime,
  waitForSessionOwner,
  type GetState,
  type SetState,
  type StoreMachinery,
  type Watchers,
} from "./shared";
import { disposeTabRuntime, forgetPlanOwner } from "./rpc-command";
import { bulkFailureNotice, failureMessage, type BulkFailure } from "./bulk-failures";
import { liveVoiceGeneration } from "./live-switch";
import { effectivePlanEnabled, findInstance, findOwner, findRecord, findWorktreeAt, focusOn, getNavigationGeneration, liveForksOf } from "./view";
import type {
  BulkDeleteRow,
  DeleteConfirmation,
  LifecycleConfirmation,
  LifecycleConfirmationChoice,
  UiStore,
} from "../types";

/**
 * `ipcRenderer.invoke` never times out on its own, so a main-process spawn
 * that stalls would leave every new-session entry point silently pending
 * forever (issue #789). The renderer bounds the wait; a spawn that settles
 * after the notice still lands its tab exactly once.
 */
const SPAWN_SETTLE_MS = 30_000;
/** Remote interactive launch ceiling (5 s margin over main's 90 s USER_FLEET_DEADLINE_MS). */
const REMOTE_SPAWN_SETTLE_MS = 95_000;

/** Post-verdict close-out window on the planning source before the handoff
 * reap lands (issue #844): a compliant planner ends its verdict turn in
 * seconds; one that re-investigates is capped (#840 follow-up). */
export const HANDOFF_SOURCE_GRACE_MS = 120_000;

type CarryAuthAction = Extract<LifecycleConfirmation, { kind: "carry-auth" }>["action"];

const CARRY_AUTH_NOTICE: Record<CarryAuthAction, (target: string) => string> = {
  "to-instance": (target) => `Sign-ins carried to ${target}.`,
  "from-instance": (target) => `Sign-ins carried from ${target}.`,
  "save-file": () => "Credential bundle saved.",
  "import-file": (target) => `Credentials imported from ${target}.`,
};

export type LifecycleSlice = Pick<
  UiStore,
  | "shellExited"
  | "consoleOpen"
  | "searchOpen"
  | "tuiHandoff"
  | "deleteConfirmation"
  | "bulkDeleteConfirmation"
  | "lifecycleConfirmation"
  | "confirmLifecycleAction"
  | "openForkInstead"
  | "cancelLifecycleAction"
  | "restartSession"
  | "addProject"
  | "removeProject"
  | "confirmRemoveRemoteInstance"
  | "setProjectDefaultModel"
  | "setProjectDefaultAdvisorModel"
  | "setProjectBrowserClock"
  | "setProjectWorkspacePolicy"
  | "setProjectMcpServerOverride"
  | "setProjectHostToolOverride"
  | "setProjectLastFinishOutcome"
  | "setProjectWorktreeSetup"
  | "setProjectSwarmModels"
  | "setProjectKnowledgeHome"
  | "setProjectIcon"
  | "vaultNames"
  | "toggleFavorite"
  | "newSession"
  | "newChat"
  | "startGuidedRoutine"
  | "askAboutSession"
  | "newWorktreeSession"
  | "launchSession"
  | "runArtifactRefresh"
  | "referenceArtifactInNewSession"
  | "backgroundSeedFailedTabId"
  | "dismissBackgroundSeedToast"
  | "convertSessionToWorktree"
  | "moveUnpromptedSession"
  | "openSession"
  | "focusTab"
  | "hideTab"
  | "switchMode"
  | "resumeDead"
  | "resumeWithModel"
  | "deleteSession"
  | "confirmDeleteSession"
  | "deleteSessions"
  | "confirmDeleteSessions"
  | "cancelDeleteSessions"
  | "releaseWorktreeSession"
  | "syncWorktreeSession"
  | "listDiscardedChanges"
  | "applyDiscardedChange"
  | "renameWorktreeSessionBranch"
  | "resolveWorktreeMerge"
  | "cancelDeleteSession"
  | "clearShellExited"
  | "toggleConsole"
  | "openSearch"
  | "closeSearch"
  | "startTuiHandoff"
  | "sendTuiHandoff"
  | "dismissTuiHandoff"
> & {
  /** Stages one pending session decision; any slice may ask for it. */
  stageLifecycleConfirmation(choice: LifecycleConfirmationChoice): void;
  prepareRpcRelaunch(tabId: string): void;
  resolveSpawnParams(
    projectCwd: string,
    overrides?: {
      mode?: SessionMode;
      advisor?: boolean;
      advisorModel?: string | null;
    },
    instanceId?: string | null,
  ): Promise<{
    mode: SessionMode;
    advisor: boolean;
    advisorModel: string | null;
  }>;
  teardownProcess(tabId: string, code: number, hibernated?: boolean): void;
  /**
   * Forgets a tab the renderer can no longer address (issue #416): its
   * TabInfo, rpc slot, exit/hibernation marks, and runtime.
   * The record is untouched — the owning instance keeps or already lost it.
   */
  dropTab(tabId: string): void;
  eraseSession(tabId: string, cascade?: readonly string[]): Promise<boolean>;
  spawnFreshImplementation(
    tabId: string,
    planText: string | null,
    planImplementationSource: Readonly<PlanImplementationSource>,
    concerns: readonly AdvisorNote[],
    options?: PlanExecutionOptions,
  ): Promise<void>;
  spawnGitResolution(
    projectCwd: string,
    trigger: GitResolutionTrigger,
    instanceId?: string | null,
  ): Promise<boolean>;
};

export type LifecycleDeps = Watchers;

/**
 * Whether the skip-confirmation setting covers this delete (issue #641).
 * The store erases a covered delete without staging the dialog, and the
 * dialog offers its opt-out only on covered deletes — ticking it could not
 * suppress any other. A delete that removes a worktree checkout, the
 * session's own or a plan-handoff descendant's, always asks: the checkout
 * is force-removed with its uncommitted changes (ADR-0018, ADR-0021).
 * `=== false`, not falsy: a remote instance on an older build omits the
 * flag, and an unknown descendant is never erased unasked.
 */
export function skipConfirmationCovers(
  confirmation: Pick<DeleteConfirmation, "worktreePath" | "worktreeEmptyClean" | "cascade">,
): boolean {
  const ownCovered =
    confirmation.worktreePath === null || confirmation.worktreeEmptyClean === true;
  return (
    ownCovered &&
    confirmation.cascade.every(
      (descendant) => descendant.worktree === false || descendant.worktreeEmptyClean === true,
    )
  );
}

export function createLifecycleSlice(
  set: SetState,
  get: GetState,
  m: StoreMachinery,
  deps: LifecycleDeps,
): LifecycleSlice {
  // The bodies moved from the root closure keep their original names.
  const {
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
  } = deps;

  const prepareRpcRelaunch = (tabId: string): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    // A flush queued by the dying process must not land in the fresh state.
    m.cancelTranscriptBatch(tabId);
    m.patchRuntime(tabId, { compactionUsageGeneration: undefined });
    // No frames will come from the dying process: stop the stall clock now
    // rather than waiting for its next tick (issue #228).
    m.stopStreamStallTimer(tabId);
    // A fresh process has no wedge memory: re-arm the quiet-failure notice
    // and drop the attribution memory (issue #302) and the liveness clock
    // (issue #335). Pending waits are NOT abandoned here: this runs before
    // the process is killed, and setSessionAdvisor's drain (session-params)
    // depends on an unsettled loud command still being observable so it can
    // cancel the relaunch instead of losing the command. The waits die at
    // the real boundary — teardownProcess, or bootRpcTab when the fresh
    // process announces itself (issue #338).
    m.patchRuntime(tabId, {
      quietWedgeNotified: false,
      timedOutCommands: [],
      lastFrameAt: undefined,
      // A fresh process has no renderer-observed checkpoint: resetting it
      // also stops the #100 notice from citing the dead process's
      // "since turn started" (issue #228, #179).
      streamCheckpoint: undefined,
      pendingTurnKeywords: [],
      keywordInputBatchStarted: false,
    });
    m.patchRpc(tabId, {
      status: "starting",
      commandAdmissionBlocked: false,
      plan: null,
      session: { ...tab.session, isStreaming: false },
      extensionQueue: [],
      experimentProposal: null,
      approvalPrompt: null,
      failure: undefined,
      streamStallMs: undefined,
      activeTurnKeywords: [],
      // The dying process's run (paused or not) dies with it (issue #1192),
      // and so does any advisor review wait it was parked on (issue #1667).
      awaitingAsyncWork: undefined,
      advisorCatchup: undefined,
    });
    get().clearPlanReview(tabId);
  };

  /** One terminal boundary for both unexpected exit and idle hibernation. */
  const teardownProcess = (
    tabId: string,
    code: number,
    hibernated = false,
  ): void => {
    // An rpc-mode omp that dies mid-tool sends no agent_end or
    // omp_ui_error frame — this exit is the only signal, so running
    // tool cards are settled here (issue #93). Settle from the effective
    // items: a batched stream commit may still be pending, and the dead
    // process's final frames must not be lost (issue #187).
    const before = get().rpc[tabId];
    const settled = before
      ? settleRunningItems(m.effectiveItems(tabId), "aborted")
      : undefined;
    disposeTabRuntime(
      tabId,
      hibernated ? "the session was hibernated" : "the session process exited",
      deps,
      m,
      get().clearReview,
    );
    // A settled/hibernated session holds no unread mark (CONTEXT.md Attention
    // stack, #1305); clear it here so stale marks do not linger in localStorage.
    if (hibernated) get().clearUnread(tabId);
    // A snooze-parked session whose transcript is already on disk drops its
    // mounted tab + transcript state so multi-day parked tickets hold no DOM
    // or renderer memory; focus releases to the home screen without hopping
    // to another tab (#1323).
    const snoozeRec = hibernated ? findRecord(get().state, tabId) : undefined;
    if (hibernated && snoozeRec?.snoozed === true && snoozeRec.sessionId !== null) {
      get().clearTabCanvasState([tabId]);
      set((s) => {
        const rpc = { ...s.rpc };
        delete rpc[tabId];
        const collab = s.collab[tabId] === undefined ? s.collab : (() => {
          const next = { ...s.collab };
          delete next[tabId];
          return next;
        })();
        return {
          rpc,
          tabs: s.tabs.filter((t) => t.tabId !== tabId),
          activeTabId: s.activeTabId === tabId ? null : s.activeTabId,
          exited: dropExited(s.exited, tabId),
          liveVoice: dropLiveVoiceBadge(s.liveVoice, tabId),
          hibernated: dropHibernated(s.hibernated, tabId),
          tuiHandoff: dropTuiHandoff(s.tuiHandoff, tabId),
          collab,
          ...(s.shareLiveTab === tabId ? { shareLiveTab: null } : {}),
        };
      });
      return;
    }
    set((s) => {
      // The stall field must clear even when no tool cards were running
      // — a pure-text stall settles to `settled === before.items`.
      const clearStall = before?.streamStallMs !== undefined;
      const clearKeywords = (before?.activeTurnKeywords.length ?? 0) > 0;
      const rpc =
        before &&
        (clearStall || clearKeywords || (settled !== undefined && settled !== before.items) ||
          before.awaitingAsyncWork !== undefined || before.advisorCatchup !== undefined)
          ? {
              ...s.rpc,
              [tabId]: {
                ...(s.rpc[tabId] ?? before),
                ...(clearStall ? { streamStallMs: undefined } : {}),
                ...(clearKeywords ? { activeTurnKeywords: [] } : {}),
                // A run paused on background work ends with its process.
                ...(before.awaitingAsyncWork !== undefined
                  ? { awaitingAsyncWork: undefined }
                  : {}),
                // ...and so does a run parked for advisor review (issue #1667).
                ...(before.advisorCatchup !== undefined
                  ? { advisorCatchup: undefined }
                  : {}),
                ...(settled !== undefined && settled !== before.items
                  ? { items: settled }
                  : {}),
              },
            }
          : s.rpc;
      // The park/resume badge is the dying process's (#811): a ghost glyph on
      // a tab whose runtime is gone would promise a resume that cannot fire.
      const liveVoice = dropLiveVoiceBadge(s.liveVoice, tabId);
      // A settled session leaves the canvas: hiding is the app's
      // out-of-sight, still-resumable state (the same transition a
      // user-closed tab takes via hideTab), and focus releases to the
      // home screen instead of parking the user on the exit card or
      // hopping into an unrelated session. Resurfacing from Settled
      // (openSession) un-hides with the card ready for resume.
      // Deliberately mirrors hideTab's no-focusOn stance: a settle must
      // not eject the user out of an open Lab/Stats/Fleet view, exactly
      // as closing a tab underneath one doesn't. (issues #926, #1296)
      const tabs = s.tabs.map((t) =>
        t.tabId === tabId ? { ...t, hidden: true } : t,
      );
      let activeTabId = s.activeTabId;
      if (activeTabId === tabId) {
        // Releasing rather than hopping: a settle returns to the home
        // screen, it does not throw the user into whichever session
        // happens to sit last in the tab list. Hidden tabs stay
        // mounted and resumable from the sidebar.
        activeTabId = null;
      }
      return {
        tabs,
        activeTabId,
        exited: { ...s.exited, [tabId]: code },
        liveVoice,
        ...(hibernated
          ? { hibernated: { ...s.hibernated, [tabId]: true } }
          : {}),
        rpc,
      };
    });
  };

  /**
   * Forgets tabs in one commit: TabInfo, rpc slot, exit and hibernation
   * marks, staged TUI handoff, and the renderer runtime.
   * Active focus moves to the last visible survivor.
   */
  const dropTabs = (gone: readonly string[], reason: string): void => {
    for (const id of gone) {
      disposeTabRuntime(id, reason, deps, m, get().clearReview);
      forgetPlanOwner(id);
    }
    get().clearTabCanvasState(gone);
    set((s) => {
      const rpc = { ...s.rpc };
      const tabs = s.tabs.filter((t) => !gone.includes(t.tabId));
      const activeTabId =
        s.activeTabId !== null && gone.includes(s.activeTabId)
          ? (tabs.filter((t) => !t.hidden).at(-1)?.tabId ?? null)
          : s.activeTabId;
      const sessionCardPage = { ...s.sessionCardPage };
      const sessionCardRoom = { ...s.sessionCardRoom };
      const sideQuestionsUi = { ...s.sideQuestionsUi };
      const commitRequests = { ...s.commitRequests };
      for (const id of gone) {
        delete rpc[id];
        delete sessionCardPage[id];
        delete sessionCardRoom[id];
        delete sideQuestionsUi[id];
        delete commitRequests[id];
      }
      return {
        rpc,
        tabs,
        activeTabId,
        sessionCardPage,
        sessionCardRoom,
        sideQuestionsUi,
        commitRequests,
        ...(s.sessionCardPopover !== null && gone.includes(s.sessionCardPopover)
          ? { sessionCardPopover: null }
          : {}),
        exited: gone.reduce((ex, id) => dropExited(ex, id), s.exited),
        liveVoice: gone.reduce((badge, id) => dropLiveVoiceBadge(badge, id), s.liveVoice),
        hibernated: gone.reduce((hb, id) => dropHibernated(hb, id), s.hibernated),
        tuiHandoff: gone.reduce(
          (th, id) => dropTuiHandoff(th, id),
          s.tuiHandoff,
        ),
        // Multiplayer state is the dying process's (issue #686): its registry
        // row dies with it, and a stale sharing chip must not haunt a future
        // tab id. The dialog closes with the tab it described.
        collab: gone.reduce(
          (shares, id) => {
            if (shares[id] === undefined) return shares;
            const next = { ...shares };
            delete next[id];
            return next;
          },
          s.collab,
        ),
        ...(s.shareLiveTab !== null && gone.includes(s.shareLiveTab)
          ? { shareLiveTab: null }
          : {}),
      };
    });
  };

  const dropTab = (tabId: string): void => {
    dropTabs([tabId], "the session is no longer reachable");
  };

  const eraseSession = async (
    tabId: string,
    cascade: readonly string[] = [],
  ): Promise<boolean> => {
    let result: DeleteSessionResult;
    try {
      result = await backend.deleteSession(tabId, cascade.length > 0);
    } catch (err) {
      get().reportError(err);
      return false;
    }
    if (result.failed.length > 0) {
      // The notice must not pause cleanup: successful members are erased
      // immediately below, and the failed records stay mounted and retryable.
      get().reportError(
        `Some sessions could not be deleted:\n${result.failed
            .map((failure) => `${failure.tabId}: ${failure.message}`)
            .join("\n")}`,
      );
    }
    if (result.deleted.length === 0) return false;
    for (const id of result.deleted) {
      get().clearArtifactReferences(id);
      get().clearArtifactRefreshes(id);
    }
    dropTabs(result.deleted, "the session was deleted");
    return true;
  };

  /**
   * Spawns a fresh rpc-ui session in the plan's project, seeds it with the
   * plan text as its first prompt, and surfaces it as the active tab.
   */
  const spawnFreshImplementation = async (
    srcTabId: string,
    planText: string | null,
    planImplementationSource: Readonly<PlanImplementationSource>,
    concerns: readonly AdvisorNote[] = [],
    options?: PlanExecutionOptions,
  ): Promise<void> => {
    const owner = findOwner(get().state, srcTabId);
    if (!owner) return;
    const { instanceId, record: rec } = owner;
    const projectCwd = rec.projectCwd;
    // A "worktree" context dispatch carries its dedicated-checkout spec in
    // the options bag; every other context spawns in the project checkout
    // as-is.
    const minted = options?.worktree ?? null;
    // Reuse, not mint (issue #316): a fresh dispatch from a worktree
    // planning session keeps the planning checkout, and a worktree dispatch
    // that keeps the planning session's branch reuses that checkout in
    // place.
    const reuse: SessionWorktree | null =
      rec.worktree !== null &&
      (minted === null || minted.branch.trim() === rec.worktree.branch.trim())
        ? rec.worktree
        : null;
    // A staged tuple (the modal always sends one) wins over the project's
    // last-used defaults; legacy callers keep the fallback chain.
    const { advisor, advisorModel } = await resolveSpawnParams(
      projectCwd,
      options?.advisor !== undefined
        ? {
            mode: "rpc-ui",
            advisor: options.advisor,
            advisorModel: options.advisorModel ?? null,
          }
        : { mode: "rpc-ui" },
      instanceId,
    );
    const mode = "rpc-ui";
    const worktree: SpawnWorktree =
      reuse !== null
        ? { reuse }
        : minted !== null
          ? { mint: minted }
          : null;
    const isLinkedReview = options?.linkedReview === true;
    let freshId: string;
    try {
      if (isLinkedReview) {
        const started = await backendFor(instanceId).startLinkedPlanBuild(srcTabId, {
          planImplementationSource,
          advisor,
          advisorModel,
          cols: 80,
          rows: 24,
          worktreeMint:
            reuse !== null || minted === null
              ? null
              : {
                  branch: minted.branch,
                  base: minted.baseBranch ?? minted.baseRef ?? null,
                  ...(minted.baseBranch !== null ? { fromNewBase: true } : {}),
                },
        });
        freshId = started.builderTabId;
      } else {
        ({ tabId: freshId } = await backendFor(instanceId).spawnSession({
          origin: "new",
          projectCwd,
          mode,
          advisor,
          advisorModel,
          cols: 80,
          rows: 24,
          planMode: false,
          planImplementationSource,
          worktree,
        }));
      }
    } catch (err) {
      get().reportError(err);
      return;
    }
    set((s) => ({
      tabs: [
        ...s.tabs,
        { tabId: freshId, mode, projectCwd, hidden: false, instanceId },
      ],
      ...focusOn(freshId),
      exited: dropExited(s.exited, freshId),
    }));
    await m.pollUntilSettled(freshId);
    if (get().rpc[freshId]?.status !== "ready") {
      // An errored boot owns a failure banner and an exited one owns an
      // exit notice; a boot that simply never reported is the one abort
      // with no observable symptom anywhere — #622 hid behind exactly
      // this silence, so it says so on the planning session instead.
      if (
        get().rpc[freshId]?.status !== "error" &&
        get().exited[freshId] === undefined
      ) {
        m.appendItem(
          srcTabId,
          noticeItem(
            "implementation not dispatched — the fresh session never finished starting; open it and send the plan manually",
            "warn",
          ),
        );
      }
      return;
    }
    // Staged parameters share one failure policy across every fresh launch.
    const skipStagedModel =
      options?.swarmUseRoleModel === true ||
      (options?.swarm === true && options?.swarmRoleModels?.coordinator != null);
    if (!skipStagedModel && !(await m.applyStagedParams(freshId, options ?? {}))) return;
    const preciseFailed =
      wantsPreciseMode(options) && !(await get().ensurePreciseMode(freshId));
    const body = planSeedText(planText);
    if (options?.swarm === true) {
      const kickoffContext = composeImplementationPrompt({
        lead: "A plan was approved for this project. Decompose and implement it using this swarm.",
        plan: body === null ? null : { body, info: planSeedInfo(planText!) },
        concerns,
        options: { ...options, orchestrate: false, workflowz: false },
      });
      const started = await startPlanSwarm(
        get,
        m,
        freshId,
        planImplementationSource,
        kickoffContext,
        options,
      );
      if (!started) return;
    } else {
      const lead = "A plan was approved for this project. Implement it now.";
      const baseSeed = composeImplementationPrompt({
        lead,
        plan: body === null ? null : { body, info: planSeedInfo(planText!) },
        concerns,
        options,
      });
      const seed = isLinkedReview ? `${baseSeed}${LINKED_BUILDER_CONTRACT_SUFFIX}` : baseSeed;
      const accepted = await get().sendPrompt(freshId, seed, "prompt");
      if (!accepted) return;
      if (preciseFailed)
        m.appendItem(freshId, noticeItem(PRECISE_UNAVAILABLE_NOTICE, "warn"));
      // "Run as goal": the create frame rides the NEW tab strictly after the
      // accepted seed prompt. A fresh session cannot pre-carry a goal, so the
      // only refusal cause is goal.enabled off — already hidden by the modal's
      // disabled switch; a failure still lands as a warn notice, never a cancel.
      if (options?.goal === true)
        await armPlanGoal(get, m, freshId, planGoalObjective(planImplementationSource));
    }

    // Issue #840: the seed ACK — not the spawn or the verdict — transfers
    // ownership, so everything the carry-over needs is snapshotted here,
    // before suppression state or notices move. A successful reap discards
    // the source runtime; the fire-and-forget stop still bumps the source
    // wake generation synchronously before teardown. The destination voice
    // token only exists while the implementation is actually viewed.
    const srcRt = peekTabRuntime(srcTabId);
    const srcLive = get().rpc[srcTabId]?.live;
    // #968: the call's peer lives in the renderer that started it, so only
    // that renderer carries voice over. An open snapshot this renderer does
    // not own is another client's call — desktop or web — and the hand-off
    // must not steal it (#821); the source reap ends it on its own.
    const sourceWantsVoice =
      srcRt !== undefined &&
      srcLive?.phase !== "error" &&
      srcLive?.error == null &&
      srcRt.liveVoiceOwner === true &&
      (srcRt.liveArmed === true || (srcLive != null && !srcLive.ended));
    const destinationViewed = (): boolean => get().activeTabId === freshId &&
      get().tabs.some((tab) => tab.tabId === freshId && !tab.hidden) &&
      get().exited[freshId] === undefined;
    const destRt = destinationViewed() ? m.runtime(freshId) : undefined;
    const destGeneration = destRt === undefined ? undefined : liveVoiceGeneration(freshId);
    set((state) => ({
      handedOffFor: { ...state.handedOffFor, [srcTabId]: freshId },
      observedPlanHandoffs: {
        ...state.observedPlanHandoffs,
        [srcTabId]: freshId,
      },
    }));
    advisorReplyWatcher.cancel(srcTabId);
    stallContinueWatcher.cancel(srcTabId);
    const dispatchKind = isLinkedReview
      ? "linked review build"
      : options?.swarm === true
        ? "swarm"
        : "implementation";
    m.appendItem(
      srcTabId,
      noticeItem(
        reuse !== null
          ? `plan approved — ${dispatchKind} dispatched to a fresh session in this worktree`
          : minted !== null
            ? `plan approved — ${dispatchKind} dispatched to a fresh worktree session`
            : `plan approved — ${dispatchKind} dispatched to a fresh session`,
        "info",
      ),
    );
    if (isLinkedReview) {
      // Linked review keeps both planner and builder live until the planner is settled;
      // notify main that initial seeding finished (clearing awaitingInitialSeed).
      void backendFor(instanceId).notifyLinkedPlanBuilderSeeded(srcTabId, freshId).catch(() => undefined);
      return;
    }
    // The seed ACK transfers ownership and suppresses automation, but the
    // kill waits for the source's in-flight verdict turn to end — that turn
    // is where lessons learned and notes get filed (issue #844). A voice
    // handoff keeps #840's immediate stop: the confirmed source exit is the
    // realtime voice boundary. The rejection handler stays attached at
    // creation so a rejection landing while the poll parks cannot surface.
    const reaping = sourceWantsVoice
      ? backend.hibernatePlanSource(srcTabId, freshId)
      : m
          .pollUntil(
            srcTabId,
            (tab) =>
              get().exited[srcTabId] !== undefined || tab?.status !== "running",
            HANDOFF_SOURCE_GRACE_MS,
          )
          .then(() =>
            // A human prompt/abort/resume during the window re-armed the
            // source (dropPlanHandoff): leave it live, warn nothing.
            get().handedOffFor[srcTabId] === freshId
              ? backend.hibernatePlanSource(srcTabId, freshId)
              : true,
          );
    reaping.catch(() => undefined);
    if (sourceWantsVoice) {
      // Release the microphone without joining any in-flight park, racing
      // start, or closing stop on the source: the reap terminates the whole
      // process, so those acknowledgments are nobody's prerequisite.
      void get().stopLiveVoice(srcTabId).catch(() => undefined);
    }
    let reaped = false;
    try {
      reaped = await reaping;
    } catch (error: unknown) {
      console.warn(
        `[plan-handoff] failed to hibernate source ${srcTabId} for implementation ${freshId}:`,
        error,
      );
    }
    if (!reaped) {
      // A failed reap leaves the source live and suppressed: exactly one
      // visible warning on the implementation tab, no retry, no re-seed,
      // and voice never carries over (issue #840).
      m.appendItem(freshId, noticeItem("implementation started, but the planning agent could not be stopped — settle it manually", "warn"));
      return;
    }
    // The confirmed source exit is the realtime terminal boundary. Voice
    // only follows when the destination token snapshotted at the ACK is
    // still current — never wait on capabilities for a destination that was
    // never viewed or has since been stopped, replaced, or navigated away.
    if (
      sourceWantsVoice &&
      destRt !== undefined &&
      destinationViewed() &&
      peekTabRuntime(freshId) === destRt &&
      liveVoiceGeneration(freshId) === destGeneration
    ) {
      // Wait out destination capability discovery — startLiveVoice's
      // supportsNativeLive gate reads the DESTINATION's capabilities, which
      // boot publishes shortly after ready.
      await m.pollUntil(
        freshId,
        (rpc) => supportsNativeLive(rpc?.capabilities?.ompVersion ?? null),
        5_000,
      );
      const srcAfter = peekTabRuntime(srcTabId);
      const destState = get().rpc[freshId];
      // The confirmed exit ended the source process, so a pending source
      // live_stop ack never gates the destination — that would rejoin the
      // closing stop the reap made moot. Only a source that came back — a
      // replacement runtime or a re-armed intent — cancels the carryover.
      if (
        supportsNativeLive(destState?.capabilities?.ompVersion ?? null) &&
        destinationViewed() &&
        peekTabRuntime(freshId) === destRt &&
        liveVoiceGeneration(freshId) === destGeneration &&
        destRt.liveStartInFlight === undefined &&
        (destState?.live == null || destState.live.ended) &&
        (srcAfter === undefined ||
          (srcAfter === srcRt && srcAfter.liveArmed !== true))
      ) {
        void get().startLiveVoice(freshId);
      }
    }
  };

  /**
   * Issue #675: the branch chip's resolve row. Spawns one fresh rpc-ui
   * session in the checkout the chip shows — reusing the registered
   * worktree when that path is a session's checkout, never minting a new
   * one — and seeds it with the resolution playbook once it reports ready.
   */
  const spawnGitResolution = async (
    projectCwd: string,
    trigger: GitResolutionTrigger,
    instanceId?: string | null,
    finishGuard?: { check: () => boolean },
  ): Promise<boolean> => {
    const spawnInstanceId = instanceId ?? null;
    const state = get().state;
    // A path is meaningful only on its explicitly addressed host. Scope the
    // lookup before searching, since identical checkout paths are common.
    const scoped = state === null ? null : spawnInstanceId === null
      ? { ...state, remoteInstances: [] }
      : { ...state, projects: [], remoteInstances: state.remoteInstances.filter((instance) => instance.id === spawnInstanceId) };
    const owner = finishGuard === undefined ? findWorktreeAt(scoped, trigger.cwd) : null;
    const spawnProjectCwd = owner?.projectCwd ?? projectCwd;
    const worktree: SpawnWorktree = owner !== null ? { reuse: owner.worktree } : null;
    let freshId: string;
    try {
      const { advisor, advisorModel } = await resolveSpawnParams(
        spawnProjectCwd,
        { mode: "rpc-ui" },
        spawnInstanceId,
      );
      if (finishGuard && !finishGuard.check()) return false;
      const hostProjects =
        spawnInstanceId === null
          ? (state?.projects ?? [])
          : (state?.remoteInstances.find((inst) => inst.id === spawnInstanceId)?.projects ?? []);
      const hostSessions = hostProjects.find((p) => p.project.path === spawnProjectCwd)?.sessions ?? [];
      const untrusted = hostSessions.some(
        (s) => s.settledAtMs === null && s.untrusted === true,
      );
      ({ tabId: freshId } = await backendFor(spawnInstanceId).spawnSession({
        origin: "new",
        projectCwd: spawnProjectCwd,
        mode: "rpc-ui",
        advisor,
        advisorModel,
        cols: 80,
        rows: 24,
        planMode: false,
        worktree,
        ...(untrusted ? { untrusted: true } : {}),
      }));
    } catch (err) {
      get().reportError(err); // the branch chip has no dialog to render it inline
      return false;
    }
    set((s) => ({
      tabs: [
        ...s.tabs,
        { tabId: freshId, mode: "rpc-ui", projectCwd: spawnProjectCwd, hidden: false, instanceId: spawnInstanceId },
      ],
      ...focusOn(freshId),
      exited: dropExited(s.exited, freshId),
    }));
    await m.pollUntilSettled(freshId);
    // The ready frame can precede the renderer's boot commands. Do not mistake
    // that transient command activity for a rejected resolution seed.
    if (get().rpc[freshId]?.status === "ready" && get().rpc[freshId]?.busy) {
      await m.pollUntil(freshId, (rpc) =>
        get().exited[freshId] !== undefined || rpc?.status === "error" ||
        (rpc?.status === "ready" && !rpc.busy));
    }
    const fresh = get().rpc[freshId];
    if (fresh?.status !== "ready" || get().exited[freshId] !== undefined) {
      // An errored boot owns a failure banner and an exited one owns an
      // exit notice; a boot that simply never reported is the silence #622
      // hides behind — say so rather than prompt into the void.
      if (fresh?.status !== "error" && get().exited[freshId] === undefined) {
        get().reportError(
          new Error(
            "the resolution session never finished starting — open a session in the checkout and resolve manually",
          ),
        );
      }
      return false;
    }
    const freshOwner = findOwner(get().state, freshId);
    if (
      (finishGuard && !finishGuard.check()) || !m.acceptsCommands(freshId) ||
      fresh.busy || fresh.compacting !== undefined || fresh.session.isStreaming ||
      fresh.session.isCompacting || fresh.session.queuedMessageCount > 0 ||
      effectivePlanEnabled(get(), freshId) || fresh.planReview !== null ||
      fresh.approvalPrompt !== null || fresh.experimentProposal !== null ||
      fresh.extensionQueue.length > 0 || freshOwner?.record.pendingPlan != null ||
      freshOwner?.record.awaitingHumanAnswer === true ||
      (freshOwner !== undefined && (freshOwner.instanceId !== spawnInstanceId ||
        freshOwner.record.projectCwd !== spawnProjectCwd ||
        (finishGuard !== undefined && freshOwner.record.worktree !== null)))
    ) {
      m.appendItem(freshId, noticeItem("The agent did not accept the resolution request. The merge is unchanged; try again, or resolve it manually.", "warn"));
      return false;
    }
    let accepted = false;
    try {
      accepted = await get().sendPrompt(freshId, gitResolutionPrompt(trigger), "prompt");
    } catch (err) {
      get().reportError(err);
    }
    if (!accepted) m.appendItem(freshId, noticeItem("The agent did not accept the resolution request. The merge is unchanged; try again, or resolve it manually.", "warn"));
    return accepted;
  };

  const resolveWorktreeMerge = async (
    tabId: string,
    trigger: Extract<GitResolutionTrigger, { kind: "merge" }>,
    route: "current" | "fresh",
  ): Promise<boolean> => {
    const original = findOwner(get().state, tabId);
    if (!original?.record.worktree || trigger.cwd !== original.record.projectCwd) {
      get().reportError("The session or its worktree changed before the resolution request could be sent. Reopen Finish worktree and try again.");
      return false;
    }
    const { record, instanceId } = original;
    const worktree = original.record.worktree;
    const unchanged = (): boolean => {
      const owner = findOwner(get().state, tabId);
      return owner !== undefined && owner.instanceId === instanceId &&
        owner.record.sessionId === record.sessionId && owner.record.lineageDir === record.lineageDir &&
        owner.record.launchedAt === record.launchedAt && owner.record.projectCwd === record.projectCwd &&
        owner.record.mode === record.mode && owner.record.worktree != null &&
        owner.record.worktree.path === worktree.path && owner.record.worktree.branch === worktree.branch &&
        owner.record.worktree.base === worktree.base;
    };
    const safe = (): boolean => {
      const resolution = worktreeMergeResolutionState(get(), tabId);
      if (!unchanged() || resolution?.route !== route) {
        get().reportError("The session or its worktree changed before the resolution request could be sent. Reopen Finish worktree and try again.");
        return false;
      }
      if (resolution.blockedReason !== null) {
        get().reportError(resolution.blockedReason);
        return false;
      }
      return true;
    };
    if (!safe()) return false;
    if (route === "fresh") {
      return spawnGitResolution(record.projectCwd, trigger, instanceId, { check: safe });
    }
    const priorPlan = get().rpc[tabId]?.plan;
    // A stale Build snapshot must not suppress the ack when the owning record
    // still says Plan — the wait below requires a fresh publication.
    const requiredBuildAck =
      effectivePlanEnabled(get(), tabId) || priorPlan?.enabled === true || record.agentMode === "plan";
    if (requiredBuildAck) {
      // A replayed Build snapshot can disagree with the owning record. Require
      // a fresh publication after exit; never settle or defer a review gate.
      // Native polls get_state state instead of a plan publication.
      const native = findOwner(get().state, tabId)?.record.bridgeAvailability?.nativePlan === true;
      void get().setPlanMode(tabId, false).catch((err: unknown) => get().reportError(err));
      await m.pollUntil(tabId, (rpc) =>
        get().exited[tabId] !== undefined || !unchanged() ||
        findOwner(get().state, tabId)?.record.live !== "live" ||
        (native
          ? !effectivePlanEnabled(get(), tabId) && !rpc?.busy
          : rpc?.plan?.enabled === false && rpc.plan !== priorPlan && !rpc.busy), 5_000);
    }
    if (!safe()) return false;
    const stillInPlan = findOwner(get().state, tabId)?.record.bridgeAvailability?.nativePlan === true
      ? effectivePlanEnabled(get(), tabId)
      : get().rpc[tabId]?.plan?.enabled === true ||
        (requiredBuildAck && (get().rpc[tabId]?.plan?.enabled !== false || get().rpc[tabId]?.plan === priorPlan));
    if (!m.acceptsCommands(tabId) || stillInPlan) {
      get().reportError("The agent did not accept the resolution request. The merge is unchanged; try again, or resolve it manually.");
      return false;
    }
    try {
      const accepted = await get().sendPrompt(tabId, gitResolutionPrompt(trigger), "prompt");
      if (accepted) get().focusTab(tabId);
      return accepted;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  };

  /**
   * Resolves the single precedence chain used by every fresh spawn. The
   * project record read is the target instance's own (issue #416): a remote
   * project's last-used tuple lives in that instance's registry.
   */
  const resolveSpawnParams = async (
    projectCwd: string,
    overrides?: {
      mode?: SessionMode;
      advisor?: boolean;
      advisorModel?: string | null;
    },
    instanceId: string | null = null,
  ): Promise<{
    mode: SessionMode;
    advisor: boolean;
    advisorModel: string | null;
  }> => {
    const mode = overrides?.mode ?? get().state?.defaultMode ?? "pty";
    // Carry the project's complete last-used advisor tuple into the new
    // session. Before any explicit choice, the app's own default decides;
    // omp's configured default only seeds while the app is not booted.
    await get().loadAdvisorDefaults(projectCwd, instanceId);
    const defaults = get().advisorDefaults[projectKey(instanceId, projectCwd)];
    const project = projectGroups(instanceId)?.find(
      (g) => g.project.path === projectCwd,
    )?.project;
    const advisor =
      overrides?.advisor ??
      project?.lastAdvisor ??
      get().state?.defaultAdvisor ??
      defaults?.enabled ??
      false;
    // An explicit advisor tuple owns its model, including explicit null.
    // Otherwise the pinned project model wins its independent chain (#257).
    const advisorModel =
      overrides?.advisor !== undefined
        ? (overrides.advisorModel ?? null)
        : (project?.defaultAdvisorModel ??
          project?.lastAdvisorModel ??
          defaults?.model ??
          null);
    return { mode, advisor, advisorModel };
  };

  const restartSession = async (tabId: string): Promise<boolean> => {
    const rec = findRecord(get().state, tabId);
    try {
      // The #824 seed must be captured before the relaunch preparation:
      // the successor's bootRpcTab wipes items when it announces itself.
      const digest =
        rec?.mode === "rpc-ui" ? composeCarryoverContext(m.effectiveItems(tabId)) : null;
      if (rec?.live === "live" && rec.mode === "rpc-ui")
        prepareRpcRelaunch(tabId);
      // "" is the channel's "no seed"; the codec is a plain trailing string.
      await backend.restartSession(tabId, digest ?? "");
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  };

  /** The registry that owns a project path: local, or a joined instance's. */
  const projectGroups = (instanceId: string | null) =>
    instanceId === null
      ? get().state?.projects
      : findInstance(get().state, instanceId)?.projects;

  const addProject = async (
    path: string,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).addProject(path);
    set({ projectPickerOpen: false, projectPickerInstanceId: null });
  };

  const setProjectDefaultModel = async (
    projectPath: string,
    model: string | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectDefaultModel(projectPath, model);
  };

  const setProjectDefaultAdvisorModel = async (
    projectPath: string,
    model: string | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectDefaultAdvisorModel(projectPath, model);
  };

  const setProjectBrowserClock = async (
    projectPath: string,
    on: boolean,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectBrowserClock(projectPath, on);
  };

  const setProjectWorkspacePolicy = async (
    projectPath: string,
    policy: WorkspacePolicy | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectWorkspacePolicy(projectPath, policy);
  };

  const setProjectMcpServerOverride = async (
    projectPath: string,
    name: string,
    pref: ProjectMcpPreference,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectMcpServerOverride(projectPath, name, pref);
  };

  const setProjectHostToolOverride = async (
    projectPath: string,
    group: Parameters<UiStore["setProjectHostToolOverride"]>[1],
    pref: Parameters<UiStore["setProjectHostToolOverride"]>[2],
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectHostToolOverride(projectPath, group, pref);
  };

  const setProjectLastFinishOutcome = async (
    projectPath: string,
    outcome: FinishOutcome | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectLastFinishOutcome(projectPath, outcome);
  };

  const setProjectWorktreeSetup = async (
    projectPath: string,
    setup: ProjectWorktreeSetup | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectWorktreeSetup(projectPath, setup);
  };

  const setProjectSwarmModels = async (
    projectPath: string,
    models: SwarmRoleModels | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectSwarmModels(projectPath, models);
  };

  const setProjectKnowledgeHome = async (
    projectPath: string,
    home: KnowledgeHome | null,
    instanceId: string | null = null,
  ): Promise<void> => {
    await backendFor(instanceId).setProjectKnowledgeHome(projectPath, home);
  };

  const setProjectIcon = (
    projectPath: string,
    icon: ProjectIconRequest,
    instanceId: string | null = null,
  ): Promise<ProjectIcon | null> => backendFor(instanceId).setProjectIcon(projectPath, icon);

  const vaultNames = (instanceId: string | null = null): Promise<string[]> =>
    backendFor(instanceId).vaultNames();

  const removeProject = async (
    path: string,
    instanceId: string | null = null,
  ): Promise<void> => {
    // Only a registered project has anything to confirm; removal itself
    // stays the backend's, and the authoritative stateChanged broadcast
    // drops the project from every renderer — no optimistic pruning here.
    const registered = projectGroups(instanceId)?.some(
      (group) => group.project.path === path,
    );
    if (!registered) return;
    stageLifecycleConfirmation({ kind: "remove-project", projectPath: path, instanceId });
  };

  const confirmRemoveRemoteInstance = (instanceId: string, nickname: string): void => {
    if (findInstance(get().state, instanceId) === undefined) return;
    stageLifecycleConfirmation({ kind: "remove-remote-instance", instanceId, nickname });
  };

  // No optimistic update: the `stateChanged` broadcast replaces `state`
  // authoritatively, exactly like removeProject. A rejected remote call is
  // reported and resolved — the local registry is never touched as a fallback.
  const toggleFavorite = async (
    key: string,
    instanceId: string | null = null,
  ): Promise<void> => {
    try {
      await backendFor(instanceId).toggleFavorite(key);
    } catch (err) {
      get().reportError(err);
    }
  };

  const newSession = async (
    projectCwd: string,
    modeOverride?: SessionMode,
    instanceId: string | null = null,
    // Privacy is deliberately deliberate (issue #852): only the explicit menu
    // entries pass the flag; no caller inherits it from stored state.
    // `background` (issue #982) lands the tab without taking focus.
    opts: {
      private?: boolean;
      untrusted?: boolean;
      planMode?: boolean;
      background?: boolean;
      ephemeral?: boolean;
      syncBase?: FleetSyncBaseMode;
      ephemeralBranch?: string | null;
    } = {},
  ): Promise<string | null> => {
    const isEphemeral = instanceId !== null && opts.ephemeral === true;
    const { mode, advisor, advisorModel } = await resolveSpawnParams(
      projectCwd,
      { mode: isEphemeral ? "rpc-ui" : modeOverride },
      isEphemeral ? null : instanceId,
    );
    let landed = false;
    let spawnedId: string | null = null;
    const landTab = (result: { tabId: string; mode?: SessionMode; projectCwd?: string }) => {
      const { tabId } = result;
      const landedMode = result.mode ?? mode;
      const landedCwd = result.projectCwd ?? projectCwd;
      spawnedId = tabId;
      if (landed) return;
      landed = true;
      set((s) => ({
        tabs: [...s.tabs, { tabId, mode: landedMode, projectCwd: landedCwd, hidden: false, instanceId }],
        ...(opts.background === true ? {} : focusOn(tabId)),
        exited: dropExited(s.exited, tabId),
      }));
      // A fresh session is the moment the user checks what the remote has
      // (issue #708): fire the upstream read the chip's badge needs, without
      // awaiting it — a slow fetch must never delay the tab landing.
      void get().refreshBranches(landedCwd, { fetchUpstream: true }, instanceId);
    };
    const useFleetInteractive =
      instanceId !== null && (isEphemeral || typeof backend.fleetSpawnInteractive === "function");
    let pending: Promise<{ tabId: string; mode?: SessionMode; projectCwd?: string }>;
    if (useFleetInteractive) {
      const localMatchPath = isEphemeral
        ? projectCwd
        : (repositoryMembers(get().state, instanceId, projectCwd).find((m) => m.instanceId === null)?.projectCwd ?? null);
      const effectiveMode: SessionMode = isEphemeral ? "rpc-ui" : mode;
      pending = backend.fleetSpawnInteractive({
        machineKey: instanceId,
        projectCwd: localMatchPath ?? projectCwd,
        remoteProjectCwd: isEphemeral ? null : projectCwd,
        mode: effectiveMode,
        ...(effectiveMode === "rpc-ui" && opts.planMode === true ? { planMode: true } : {}),
        ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
        advisor,
        advisorModel,
        cols: 80,
        rows: 24,
        worktree: null,
        ...(isEphemeral && opts.ephemeralBranch !== undefined ? { ephemeralBranch: opts.ephemeralBranch } : {}),
        syncBase: opts.syncBase ?? "commit",
      });
    } else {
      const request: SpawnRequest =
        mode === "pty"
          ? {
              origin: "new",
              projectCwd,
              mode: "pty",
              advisor,
              advisorModel,
              cols: 80,
              rows: 24,
              worktree: null,
              ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
            }
          : {
              origin: "new",
              projectCwd,
              mode: "rpc-ui",
              advisor,
              advisorModel,
              cols: 80,
              rows: 24,
              worktree: null,
              ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
              ...(opts.planMode === true ? { planMode: true } : {}),
            };
      pending = backendFor(instanceId).spawnSession(request);
    }
    const settleMs = useFleetInteractive ? REMOTE_SPAWN_SETTLE_MS : SPAWN_SETTLE_MS;
    const settleSecs = Math.round(settleMs / 1000);
    // Late landing: after the timeout notice below has fired, a spawn that
    // eventually completes still mounts its tab — exactly once, through the
    // shared `landed` flag; a late rejection is swallowed because the
    // timeout notice already reported the stall.
    pending.then(landTab, () => {});
    try {
      await Promise.race([
        pending.then(landTab),
        new Promise<never>((_, reject) =>
          window.setTimeout(
            () => reject(new Error(`The new session did not start within ${settleSecs} s. It may still be starting — check breadcrumbs.log in the app's logs folder.`)),
            settleMs,
          ),
        ),
      ]);
    } catch (err) {
      if (!landed) get().reportError(err);
    }
    return landed ? spawnedId : null;
  };

  const newChat = async (
    opts: { private?: boolean; background?: boolean; askSource?: { tabId: string; title: string } } = {},
  ): Promise<string | null> => {
    const request: SpawnRequest = {
      origin: "new",
      chat: true,
      mode: "rpc-ui",
      advisor: get().state?.defaultAdvisor ?? false,
      advisorModel: null,
      cols: 80,
      rows: 24,
      ...(opts.private === true ? { private: true } : {}),
      ...(opts.askSource === undefined ? {} : { askSource: opts.askSource }),
    };
    let landed: string | null = null;
    // Main mints the scratch cwd (ADR-0059), so the tab takes it from a fresh
    // getState — the forkIntoNewTab pattern. No refreshBranches: not a repo.
    const landing = backendFor(null).spawnSession(request).then(async ({ tabId }) => {
      const state = await backendFor(null).getState();
      const rec = findRecord(state, tabId);
      if (rec === undefined) {
        set({ state });
        throw new Error("The new chat started but its record never arrived; reopen it from the Chat list.");
      }
      landed = tabId;
      set((s) => ({
        state,
        tabs: [...s.tabs, { tabId, mode: "rpc-ui", projectCwd: rec.projectCwd, hidden: false, instanceId: null }],
        ...(opts.background === true ? {} : focusOn(tabId)),
        exited: dropExited(s.exited, tabId),
      }));
    });
    // Late landing after the timeout still mounts once; its late failure is already reported.
    landing.catch(() => {});
    try {
      await Promise.race([
        landing,
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error("The new session did not start within 30 s. It may still be starting — check breadcrumbs.log in the app's logs folder.")), SPAWN_SETTLE_MS),
        ),
      ]);
    } catch (err) {
      if (landed === null) get().reportError(err);
    }
    return landed;
  };

  const startGuidedRoutine = async (): Promise<string | null> => {
    if (get().state?.routinesEnabled !== true) {
      get().reportError(new Error("Turn on Settings → Routines before starting a guided routine."));
      return null;
    }
    const tabId = await newChat();
    // null: newChat already reported the failure or timeout and left Routines open.
    if (tabId === null) return null;
    // bootRpcTab resets the slot (freshRpcTabState has no composerQueue), so wait
    // for boot to settle before queueing the prefill — same invariant as moveUnpromptedSession.
    await m.pollUntilSettled(tabId);
    const rpc = get().rpc[tabId];
    if (rpc !== undefined && rpc.status !== "error" && get().exited[tabId] === undefined) {
      get().queueComposerText(tabId, `/${GUIDED_ROUTINE_COMMAND} `);
    }
    return tabId;
  };

  // Privacy and the pinned summary are decided in main from the source record.
  const askAboutSession = async (sourceTabId: string): Promise<void> => {
    const owner = findOwner(get().state, sourceTabId);
    if (owner === undefined || owner.instanceId !== null) {
      get().reportError(new Error("sessions on another instance can't be asked about here; chats are host-local"));
      return;
    }
    if (owner.record.sessionId === null || owner.record.live === "missing") {
      get().reportError(new Error("this session has no saved transcript to ask about yet"));
      return;
    }
    await get().newChat({
      askSource: { tabId: sourceTabId, title: `Ask: ${owner.record.title}` },
    });
  };

  const newWorktreeSession = async (
    projectCwd: string,
    spec:
      | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
      | { checkout: { branch: string } },
    instanceId: string | null = null,
    opts: { planMode?: boolean; background?: boolean; private?: boolean; untrusted?: boolean; syncBase?: FleetSyncBaseMode } = {},
  ): Promise<string | null> => {
    const { mode, advisor, advisorModel } =
      await resolveSpawnParams(projectCwd, undefined, instanceId);
    let landed = false;
    let spawnedId: string | null = null;
    const landTab = (result: { tabId: string; mode?: SessionMode; projectCwd?: string }): void => {
      const { tabId } = result;
      const landedMode = result.mode ?? mode;
      const landedCwd = result.projectCwd ?? projectCwd;
      spawnedId = tabId;
      if (landed) return;
      landed = true;
      // Issue #405: the create operation may have just minted a base branch.
      // Surface it in the lists without a network round trip (mirrors the
      // branches slice's createBranch).
      if ("mint" in spec && spec.mint.baseBranch !== null) {
        void get().refreshBranches(landedCwd, { fetchUpstream: false }, instanceId);
      }
      set((s) => ({
        tabs: [...s.tabs, { tabId, mode: landedMode, projectCwd: landedCwd, hidden: false, instanceId }],
        ...(opts.background === true ? {} : focusOn(tabId)),
        exited: dropExited(s.exited, tabId),
      }));
    };
    const useFleetInteractive =
      instanceId !== null && typeof backend.fleetSpawnInteractive === "function";
    let pending: Promise<{ tabId: string; mode?: SessionMode; projectCwd?: string }>;
    if (useFleetInteractive) {
      const localMatchPath =
        repositoryMembers(get().state, instanceId, projectCwd).find((m) => m.instanceId === null)?.projectCwd ?? null;
      pending = backend.fleetSpawnInteractive({
        machineKey: instanceId,
        projectCwd: localMatchPath ?? projectCwd,
        remoteProjectCwd: projectCwd,
        mode,
        ...(mode === "rpc-ui" && opts.planMode === true ? { planMode: true } : {}),
        ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
        advisor,
        advisorModel,
        cols: 80,
        rows: 24,
        worktree: spec,
        syncBase: opts.syncBase ?? "commit",
      });
    } else {
      const request: SpawnRequest =
        mode === "pty"
          ? {
              origin: "new",
              projectCwd,
              mode: "pty",
              advisor,
              advisorModel,
              cols: 80,
              rows: 24,
              worktree: spec,
              ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
            }
          : {
              origin: "new",
              projectCwd,
              mode: "rpc-ui",
              advisor,
              advisorModel,
              cols: 80,
              rows: 24,
              worktree: spec,
              ...(opts.private === true ? { private: true } : {}),
        ...(opts.untrusted === true ? { untrusted: true } : {}),
              // Issue #1002: the dialog's Plan choice holds for a worktree too.
              ...(opts.planMode === true ? { planMode: true } : {}),
            };
      pending = backendFor(instanceId).spawnSession(request);
    }
    const settleMs = useFleetInteractive ? REMOTE_SPAWN_SETTLE_MS : SPAWN_SETTLE_MS;
    const settleSecs = Math.round(settleMs / 1000);
    // Late landing (issue #907): a spawn that outlives the settle window —
    // a wedged remote instance, a host on a slow git op — still mounts its
    // tab exactly once through the shared `landed` flag, and a late
    // rejection is swallowed because the timeout notice already reported
    // the stall. A fast rejection still throws: the worktree contract is
    // throw-on-failure so the dialog renders git's stderr inline.
    pending.then(landTab, () => {});
    let timedOut = false;
    try {
      await Promise.race([
        pending.then(landTab),
        new Promise<never>((_, reject) => {
          window.setTimeout(() => {
            timedOut = true;
            reject(new Error(`The new session did not start within ${settleSecs} s. It may still be starting — check breadcrumbs.log in the app's logs folder.`));
          }, settleMs);
        }),
      ]);
    } catch (err) {
      if (!timedOut) throw err;
      if (!landed) get().reportError(err);
    }
    return spawnedId;
  };

  /**
   * One launcher action (the New session dialog and the hero's background
   * send): spawns a session — in a worktree checkout when asked, otherwise
   * plainly, optionally in plan mode — then applies an optional title and
   * sends an optional first prompt (with its images and documents) once the
   * runtime reports ready. Resolves to the landed tab id, or null when the
   * spawn never landed (already reported). A worktree spawn keeps
   * newWorktreeSession's throw-on-failure contract; a seed that cannot be
   * sent is reported as a warn notice on the new tab, and the tab id is
   * still returned. `background` (issue #982) lands the tab without focus
   * and resolves as soon as it lands; the seed follows on its own, and a
   * seed that fails while the user is elsewhere also raises the
   * background-seed toast.
   */
  const launchSession = async (
    projectCwd: string,
    opts: {
      instanceId?: string | null;
      prompt?: string;
      images?: ImageAttachment[];
      documents?: DocumentAttachment[];
      annotations?: Annotation[];
      references?: SessionReference[];
      artifactReferences?: ArtifactReference[];
      title?: string | null;
      planMode?: boolean;
      worktree?:
        | { mint: { branch: string; baseRef: string | null; baseBranch: string | null } }
        | { checkout: { branch: string } }
        | null;
      background?: boolean;
      /** A private session (issue #852): only the hero's background send
       *  passes it, carrying the privacy of the session it was typed in. */
      private?: boolean;
      untrusted?: boolean;
      ephemeral?: boolean;
      syncBase?: FleetSyncBaseMode;
      ephemeralBranch?: string | null;
    },
  ): Promise<string | null> => {
    const instanceId = opts.instanceId ?? null;
    const background = opts.background === true;
    const spawnOpts = {
      planMode: opts.planMode === true,
      background,
      private: opts.private === true,
      ...(opts.untrusted === true ? { untrusted: true } : {}),
      ...(opts.ephemeral === true ? { ephemeral: true } : {}),
      ...(opts.syncBase !== undefined ? { syncBase: opts.syncBase } : {}),
      ...(opts.ephemeralBranch !== undefined ? { ephemeralBranch: opts.ephemeralBranch } : {}),
    };
    const tabId = opts.worktree
      ? await newWorktreeSession(projectCwd, opts.worktree, instanceId, spawnOpts)
      : await newSession(projectCwd, undefined, instanceId, spawnOpts);
    if (tabId === null) return null;
    const seeding = deliverLaunchSeed(tabId, opts, background);
    if (background) void seeding.catch((err: unknown) => get().reportError(err));
    else await seeding;
    return tabId;
  };

  /** launchSession's seed: title, then the first prompt, once the runtime is ready. */
  const deliverLaunchSeed = async (
    tabId: string,
    opts: {
      prompt?: string;
      images?: ImageAttachment[];
      documents?: DocumentAttachment[];
      annotations?: Annotation[];
      references?: SessionReference[];
      artifactReferences?: ArtifactReference[];
      /** Refresh requests the seed carries (ADR-0092), prepared for this tab. */
      artifactRefreshes?: ArtifactRefreshEntry[];
      title?: string | null;
    },
    background: boolean,
  ): Promise<void> => {
    const prompt = opts.prompt?.trim() ?? "";
    const images = opts.images ?? [];
    const documents = opts.documents ?? [];
    const annotations = opts.annotations ?? [];
    const references = opts.references ?? [];
    const artifactReferences = opts.artifactReferences ?? [];
    const artifactRefreshes = opts.artifactRefreshes ?? [];
    const instanceId = findOwner(get().state, tabId)?.instanceId ?? get().tabs.find(tab => tab.tabId === tabId)?.instanceId ?? null;
    for (const reference of artifactReferences) get().attachArtifactReference(tabId, { ...reference, instanceId });
    for (const entry of artifactRefreshes) get().attachArtifactRefresh(tabId, entry);
    // No prompt: quick-launch behaviour — the tab alone is the whole ask.
    if (
      prompt === "" &&
      images.length === 0 &&
      documents.length === 0 &&
      annotations.length === 0 &&
      references.length === 0 && artifactReferences.length === 0 && artifactRefreshes.length === 0
    )
      return;
    /** The seed did not go out; `notice` puts the warn on the new tab itself. */
    const notSent = (notice: boolean): void => {
      if (notice) m.appendItem(tabId, noticeItem("The session is open, but the draft was not sent. Send it there yourself.", "warn"));
      // Nobody is looking at a background tab (issue #982): say so where they are.
      if (background && get().activeTabId !== tabId) set({ backgroundSeedFailedTabId: tabId });
    };
    await m.pollUntilSettled(tabId);
    if (get().rpc[tabId]?.status !== "ready") {
      // Mirrors the plan-dispatch guard (#622): an errored boot owns a
      // failure banner and an exited one an exit notice; only a boot that
      // never reported says so itself — on the new tab, where the user is.
      notSent(get().rpc[tabId]?.status !== "error" && get().exited[tabId] === undefined);
      return;
    }
    const title = opts.title?.trim() ?? "";
    if (title !== "") await get().renameSessionTo(tabId, title);
    // PDFs materialize on the machine that owns the new session (ADR-0044),
    // which only exists from here on.
    let docRefs: DocumentRef[] = [];
    if (documents.length > 0) {
      try {
        const paths = await backend.attachDocument(tabId, documents);
        docRefs = documents.map((document, i) => ({ name: document.name, path: paths[i]! }));
      } catch {
        notSent(true);
        return;
      }
    }
    const accepted = await get().sendPrompt(tabId, prompt, "prompt", images, docRefs, { annotations, references, artifactReferences, refreshes: artifactRefreshes });
    if (!accepted) notSent(true);
  };

  const runArtifactRefresh: LifecycleSlice["runArtifactRefresh"] = async (request) => {
    const tabId = request.projectCwd === null
      ? await newChat({ background: true })
      : await newSession(request.projectCwd, "rpc-ui", null, { background: true, planMode: true });
    if (tabId === null) return null;
    const { artifactId, codeRevisionId, dataSnapshotId, datasetIds } = request;
    const prepared = await backend
      .artifactPrepareRefresh({ targetTabId: tabId, artifactId, codeRevisionId, dataSnapshotId, datasetIds })
      .catch(async (error: unknown) => {
        // Never leave an empty run behind; a materialized one keeps its transcript.
        if (findRecord(get().state, tabId)?.sessionId === null) await eraseSession(tabId);
        throw error;
      });
    get().invalidateArtifactLibrary();
    // ADR-0092's entry recipe: the request carries ids, the reference title.
    const entry: ArtifactRefreshEntry = {
      version: 1 as const,
      refreshRequestId: prepared.request.refreshRequestId,
      artifactId: prepared.request.artifactId,
      title: prepared.reference.title,
      datasetIds: prepared.request.datasetIds,
    };
    void deliverLaunchSeed(
      tabId,
      {
        // An empty prompt is intentional: the wire text comes from the block
        // builders (refresh outermost, then the grant). A block-as-prompt
        // would nest inside the references block and never bind at admission.
        prompt: "",
        artifactReferences: [prepared.reference],
        artifactRefreshes: [entry],
        title: `Refresh: ${request.title}`,
      },
      true,
    ).catch((err: unknown) => get().reportError(err));
    return tabId;
  };

  const referenceArtifactInNewSession: LifecycleSlice["referenceArtifactInNewSession"] = async (request) => {
    const navigationGeneration = request.navigationGeneration ?? getNavigationGeneration();
    const tabId = request.projectCwd === null
      ? await newChat({ background: true })
      : await newSession(request.projectCwd, "rpc-ui", null, { background: true });
    if (tabId === null) return null;
    const { artifactId, codeRevisionId, dataSnapshotId, includeData } = request;
    const reference = await backend
      .artifactReference({ targetTabId: tabId, artifactId, codeRevisionId, dataSnapshotId, includeData })
      .catch(async (error: unknown) => {
        if (findRecord(get().state, tabId)?.sessionId === null) await eraseSession(tabId);
        throw error;
      });
    get().attachArtifactReference(tabId, { ...reference, instanceId: null });
    if (getNavigationGeneration() === navigationGeneration) get().focusTab(tabId);
    return tabId;
  };

  /**
   * Converts an unprompted session to a worktree session (issue #225): the
   * main process mints the checkout, patches the record, and respawns in
   * place, and its broadcasts drive the state here — no tab churn. Throws
   * on failure; the composer renders the message inline.
   */
  const convertSessionToWorktree = async (
    tabId: string,
    opts:
      | { branch: string; baseRef: string | null; baseBranch: string | null; waitForPromptReady?: true }
      | { checkout: { branch: string } },
  ): Promise<void> => {
    const owner = findOwner(get().state, tabId);
    if ("checkout" in opts) {
      await backend.convertToWorktree(tabId, opts.checkout.branch, null, null, "checkout");
      return;
    }
    const waitForPromptReady = opts.waitForPromptReady === true;
    const priorRuntime = waitForPromptReady ? peekTabRuntime(tabId) : undefined;
    if (waitForPromptReady) {
      if (
        owner === undefined ||
        owner.record.mode !== "rpc-ui" ||
        !owner.record.live ||
        get().rpc[tabId] === undefined
      ) {
        throw new Error(
          "The worktree session isn’t ready. Your prompt wasn’t sent. Check the session before trying again.",
        );
      }
    }
    await backend.convertToWorktree(tabId, opts.branch, opts.baseRef, opts.baseBranch);
    // Issue #405: a new base branch created by the convert shows up in the
    // lists locally, same as the spawn path above.
    if (opts.baseBranch !== null && owner !== undefined) {
      void get().refreshBranches(
        owner.record.projectCwd,
        { fetchUpstream: false },
        owner.instanceId,
      );
    }
    if (!waitForPromptReady || owner === undefined) return;
    const promptReadyOutcome = (): "waiting" | "ready" | "failed" => {
      const slot = get().rpc[tabId];
      const currentOwner = findOwner(get().state, tabId);
      const currentRuntime = peekTabRuntime(tabId);
      if (
        slot === undefined ||
        currentOwner === undefined ||
        currentOwner.instanceId !== owner.instanceId ||
        currentOwner.record.lineageDir !== owner.record.lineageDir ||
        currentOwner.record.mode !== "rpc-ui" ||
        !currentOwner.record.live ||
        get().exited[tabId] !== undefined ||
        slot.status === "error" ||
        slot.failure?.fatal === true
      ) {
        return "failed";
      }
      if (
        currentRuntime === undefined ||
        currentRuntime === priorRuntime ||
        currentRuntime.readyFrameBooted !== true ||
        slot.status === "starting" ||
        currentOwner.record.worktree === null
      ) {
        return "waiting";
      }
      if (
        currentOwner.record.modelHold != null ||
        slot.status !== "ready" ||
        !m.acceptsCommands(tabId)
      ) {
        return "failed";
      }
      return "ready";
    };
    await m.pollUntil(tabId, () => promptReadyOutcome() !== "waiting", 60_000);
    if (promptReadyOutcome() !== "ready") {
      throw new Error(
        "The worktree session isn’t ready. Your prompt wasn’t sent. Check the session before trying again.",
      );
    }
  };

  /**
   * The composer machine chip (issue #936): re-homes an unprompted native
   * session onto another checkout of the same repository. Spawns on the
   * target, hands the draft to the new tab's composer, then erases the empty
   * source. Returns the new tabId, or null when the source was left untouched.
   */
  const moveUnpromptedSession = async (
    tabId: string,
    target: { projectCwd: string; instanceId: string | null; ephemeral?: boolean },
    draft: {
      text: string;
      images: ImageAttachment[];
      documents: DocumentAttachment[];
      annotations: Annotation[];
      references: DraftSessionReference[];
      artifactReferences?: DraftArtifactReference[];
    },
  ): Promise<string | null> => {
    const owner = findOwner(get().state, tabId);
    const sameHost =
      owner !== undefined &&
      owner.instanceId === target.instanceId &&
      (owner.record.ephemeralWorkspace != null
        ? target.ephemeral === true
        : owner.record.projectCwd === target.projectCwd && target.ephemeral !== true);
    if (
      owner === undefined ||
      owner.record.mode !== "rpc-ui" ||
      owner.record.chat ||
      owner.record.worktree !== null ||
      // Nothing materialized (lazy materialization): erasing loses no transcript.
      owner.record.sessionId !== null ||
      sameHost
    ) {
      return null;
    }
    const artifactReferences = draft.artifactReferences ?? get().artifactDrafts[tabId] ?? [];
    const foreignReference = artifactReferences.find(ref => ref.instanceId !== target.instanceId);
    if (foreignReference !== undefined) {
      get().appendNotice(tabId, `Open this artifact on ${foreignReference.machine}; cross-machine references are not supported.`, "warn");
      return null;
    }
    if (get().artifactDrafts[tabId] === undefined && artifactReferences.length > 0 && !get().restoreArtifactReferences(tabId, artifactReferences)) return null;
    const next = await newSession(
      target.projectCwd,
      target.ephemeral === true ? "rpc-ui" : undefined,
      target.instanceId,
      {
        private: owner.record.private,
        planMode: owner.record.agentMode === "plan",
        ...(target.ephemeral === true ? { ephemeral: true } : {}),
      },
    );
    if (next === null) return null;
    // bootRpcTab resets the slot (freshRpcTabState has no composerQueue), so
    // a draft queued before boot would be wiped.
    await m.pollUntilSettled(next);
    // Re-read after both creation and boot. The handoff routes attachments
    // accepted during the deletion await to the target, or refuses a foreign
    // owner before accepting it; no accepted late chip dies with the source.
    // A refresh request belongs to the session it was prepared against
    // (ADR-0092): the move cannot carry it. The handoff deletes the source's
    // chips; count them here so the sweep below can still announce the loss.
    const hadRefreshes = (get().artifactRefreshDrafts[tabId] ?? []).length > 0;
    const releaseReferenceMove = get().beginArtifactReferenceMove(tabId, next);
    if (releaseReferenceMove === null) { get().focusTab(tabId); return null; }
    try {
    get().queueComposerText(next, draft.text);
    get().queueComposerAnnotations(next, draft.annotations);
    // A reference names a path on its owner's machine (ADR-0085): it carries
    // only to a session on that same instance, else the move says it dropped it.
    get().queueComposerReferences(
      next,
      draft.references.filter((ref) => ref.instanceId === target.instanceId),
    );
    for (const ref of draft.references) {
      if (ref.instanceId !== target.instanceId)
        m.appendItem(next, noticeItem(`dropped the reference to “${ref.title}”: its transcript is on the session’s old machine`, "warn"));
    }
    for (const image of draft.images) get().queueComposerAttachment(next, image, "");
    for (const document of draft.documents) {
      if (document.data !== undefined) {
        get().queueComposerDocument(next, document, "");
        continue;
      }
      // A path-only document names a file on the source machine.
      m.appendItem(
        next,
        noticeItem(`${document.name} was left behind: it is a file on the previous machine. Attach it again.`, "warn"),
      );
    }
    // Re-read: a source that materialized meanwhile keeps its transcript.
    if (findRecord(get().state, tabId)?.sessionId === null) await eraseSession(tabId);
    // A request prepared for the source session can never bind on the target —
    // including one attached during the deletion await, which the move map
    // routed here. Sweep it and say so where the draft landed (ADR-0092).
    if (hadRefreshes || get().artifactRefreshDrafts[next] !== undefined) {
      get().clearArtifactRefreshes(next);
      m.appendItem(next, noticeItem("The pending refresh request belonged to this session's old tab and was dropped. Prepare a new refresh from the library.", "warn"));
    }
    } finally { releaseReferenceMove(); }
    return next;
  };

  /**
   * Resurfaces or resumes a session's tab. A tab-scoped resume rides the
   * local backend: main routes it to the owning instance by resumeTabId. An
   * instance that is not joined cannot resume anything, so the attempt is
   * refused up front instead of surfacing the proxy's rejection (issue #416).
   */
  const openSession = async (
    tabId: string,
    opts: { activate?: boolean; forkCheck?: boolean } = {},
  ): Promise<void> => {
    // A moved source is read-only: follow its movedTo chain to the target row
    // before any tab lookup or resume (issue #1858). The backend resume guard
    // remains the safety net for direct non-renderer callers.
    if (findRecord(get().state, tabId)?.movedTo != null) {
      let currentTabId = tabId;
      const visited = new Set<string>();
      for (;;) {
        if (visited.has(currentTabId)) {
          get().reportError(new Error("The moved-session chain loops back on itself."));
          return;
        }
        visited.add(currentTabId);
        const ref = findRecord(get().state, currentTabId)?.movedTo ?? null;
        if (ref === null) break;
        let owner = findOwner(get().state, ref.tabId);
        if (owner === undefined) {
          const instance = findInstance(get().state, ref.instanceId);
          if (ref.instanceId !== null && instance?.status !== "joined") {
            get().reportError(new Error(`${instance?.nickname ?? ref.instanceId} is not joined`));
            return;
          }
          owner = await waitForSessionOwner(get, ref.tabId, ref.instanceId);
        }
        if (owner === undefined) {
          get().reportError(new Error(`The moved session's target on ${ref.label} did not appear`));
          return;
        }
        currentTabId = ref.tabId;
      }
      if (currentTabId !== tabId) {
        await openSession(currentTabId, opts);
        return;
      }
    }
    // Opening/draining a session is the wholesale clear: every unseen reply
    // becomes seen, whether or not the tab ends up focused afterwards (#1037).
    if (opts.activate !== false) get().clearUnread(tabId);
    const existing = get().tabs.find((t) => t.tabId === tabId);
    if (existing) {
      const rec = findRecord(get().state, tabId);
      // Safety net (#1323): a still-mounted unsettled hibernated tab (e.g.
      // unmaterialized sessionId === null or a state/event race on snooze-park)
      // resumes seamlessly in one click without flashing the Settled overlay.
      if (
        get().exited[tabId] !== undefined &&
        get().hibernated[tabId] === true &&
        rec !== undefined &&
        !isSessionSettled(rec)
      ) {
        await resumeDead(tabId, { forkCheck: opts.forkCheck });
        return;
      }
      // Live session → resurface its tab, never respawn (omp has no
      // cross-process session lock; two writers would corrupt the .jsonl).
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === tabId ? { ...t, hidden: false } : t,
        ),
        ...(opts.activate === false ? {} : focusOn(tabId)),
        ...(opts.activate !== false && isRemoteSurface() ? { remoteChatOpen: true } : {}),
      }));
      return;
    }
    const owner = findOwner(get().state, tabId);
    if (!owner) return;
    const { instanceId, record: rec } = owner;
    const instance = findInstance(get().state, instanceId);
    if (instance !== undefined && instance.status !== "joined") {
      get().reportError(
        new Error(`${instance.nickname} is not joined`),
      );
      return;
    }
    if (opts.forkCheck !== false && stageForkCheck(tabId, "open", false)) return;
    try {
      await backend.spawnSession({
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
      });
      set((s) => ({
        tabs: [
          ...s.tabs,
          {
            tabId,
            mode: rec.mode,
            projectCwd: rec.projectCwd,
            hidden: false,
            instanceId,
          },
        ],
        ...(opts.activate === false ? {} : focusOn(tabId)),
        ...(opts.activate !== false && isRemoteSurface() ? { remoteChatOpen: true } : {}),
        exited: dropExited(s.exited, tabId),
        hibernated: dropHibernated(s.hibernated, tabId),
      }));
    } catch (err) {
      get().reportError(err);
    }
  };

  const focusTab = (tabId: string): void => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.tabId === tabId ? { ...t, hidden: false } : t,
      ),
      ...focusOn(tabId),
      ...(isRemoteSurface() ? { remoteChatOpen: true } : {}),
    }));
    get().surfacePendingAgentProposal(tabId);
  };

  const hideTab = (tabId: string): void => {
    set((s) => {
      const tabs = s.tabs.map((t) =>
        t.tabId === tabId ? { ...t, hidden: true } : t,
      );
      let activeTabId = s.activeTabId;
      if (activeTabId === tabId) {
        const visible = tabs.filter((t) => !t.hidden);
        activeTabId =
          visible.length > 0 ? visible[visible.length - 1]!.tabId : null;
      }
      return { tabs, activeTabId };
    });
  };

  /**
   * Stages one lifecycle decision (issue #373). A confirmation never
   * overwrites a pending lifecycle confirmation or a visible delete
   * confirmation, and repeated invocations while one is pending are no-ops:
   * there is no queue of destructive decisions.
   */
  const stageLifecycleConfirmation = (
    choice: LifecycleConfirmationChoice,
  ): void => {
    const s = get();
    if (s.lifecycleConfirmation !== null || s.deleteConfirmation !== null || s.bulkDeleteConfirmation !== null) return;
    set({ lifecycleConfirmation: { ...choice, id: randomId(), busy: false } });
  };

  /**
   * Stages the fork check (CONTEXT.md **Fork**) when `tabId` is not running
   * and a fork of it is. True = staged; the caller stops.
   */
  const stageForkCheck = (tabId: string, via: "open" | "resume", restore: boolean): boolean => {
    const s = get();
    const rec = findRecord(s.state, tabId);
    if (rec === undefined || rec.live === "live") return false;
    const forks = liveForksOf(s.state, tabId);
    const fork = forks[0];
    if (fork === undefined) return false;
    stageLifecycleConfirmation({
      kind: "resume-forked-source",
      tabId,
      title: rec.title,
      forkTabId: fork.tabId,
      forkTitle: fork.title,
      otherForks: forks.length - 1,
      via,
      restore,
    });
    return true;
  };

  /**
   * The Fleet version-update gates' existence re-check: a member forgotten
   * meanwhile has nothing to receive the request. Members ride the joined
   * remote instances exactly like rollout-keys, or the open Fleet view's
   * machine list; the local sentinel is this app itself and cannot vanish.
   */
  const fleetUpdateMemberStillThere = (machineKey: string): boolean =>
    machineKey === LOCAL_MACHINE_KEY ||
    findInstance(get().state, machineKey) !== undefined ||
    (get().fleet?.machines ?? []).some((m) => m.key === machineKey);

  /**
   * The accepted effect behind `confirmLifecycleAction`. Targets are
   * re-checked against current backend state — never the record captured at
   * staging — so a vanished or already-changed subject dismisses harmlessly.
   * Rejections propagate to the caller's reportError catch.
   */
  const runLifecycleConfirmation = async (
    confirmation: LifecycleConfirmation,
  ): Promise<void> => {
    if (confirmation.kind === "settle-running") {
      // Re-gated at acceptance: settleSessions re-reads every row (#1005).
      await get().settleSessions(confirmation.tabIds, { confirmed: true });
      return;
    }
    if (confirmation.kind === "resume-forked-source") {
      const rec = findRecord(get().state, confirmation.tabId);
      if (!rec) return;
      // Resumed elsewhere meanwhile: just resurface it.
      if (rec.live === "live" || confirmation.via === "open") {
        await openSession(confirmation.tabId, { forkCheck: false });
        return;
      }
      await resumeDead(confirmation.tabId, { forkCheck: false, ...(confirmation.restore ? { restore: true } : {}) });
      return;
    }
    if (confirmation.kind === "switch-mode") {
      const rec = findRecord(get().state, confirmation.tabId);
      // Stale when another switch already moved the mode. A session that
      // merely died meanwhile keeps its requested change: no restart is
      // prepared, and the dormant path switches in place.
      if (!rec || rec.mode !== confirmation.fromMode) return;
      await performSwitchMode(confirmation.tabId, confirmation.mode);
      return;
    }
    if (confirmation.kind === "rewind") {
      // Stale target rule (issue #680): the entry id is durable — entries are
      // never deleted — so only the tab's liveness needs re-checking. A tab
      // whose process died meanwhile dismisses harmlessly; resume first.
      const rec = findRecord(get().state, confirmation.tabId);
      if (!rec || rec.live !== "live" || rec.mode !== "rpc-ui") return;
      await get().performRewind(
        confirmation.tabId,
        confirmation.entryId,
        confirmation.editResend,
      );
      return;
    }
    if (confirmation.kind === "fork") {
      // Same durable-entry rule as rewind (issue #680): entries are never
      // deleted, so only liveness is re-checked (issue #717).
      const rec = findRecord(get().state, confirmation.tabId);
      if (!rec || rec.live !== "live" || rec.mode !== "rpc-ui") return;
      await get().performFork(confirmation.tabId, confirmation.entryId);
      return;
    }
    if (confirmation.kind === "navigate") {
      const rec = findRecord(get().state, confirmation.tabId);
      if (!rec || rec.live !== "live" || rec.mode !== "rpc-ui") return;
      await get().performNavigate(
        confirmation.tabId,
        confirmation.entryId,
        confirmation.summarize,
      );
      return;
    }
    if (confirmation.kind === "remove-remote-instance") {
      // Already forgotten meanwhile (another renderer, or the instance's
      // own removal): nothing to send.
      if (findInstance(get().state, confirmation.instanceId) === undefined) return;
      await backend.removeRemoteInstance(confirmation.instanceId);
      return;
    }
    if (confirmation.kind === "carry-auth") {
      // #888: the confirmation IS the credential gate — nothing touched disk
      // until here. `save-file` lets main run the native save dialog (cancel
      // reports "cancelled"); rejections ride confirmLifecycleAction's
      // reportError. targetLabel is the display name; instance arms address
      // the instance by id.
      const target = confirmation.targetLabel;
      const peerId = confirmation.instanceId ?? target;
      const result =
        confirmation.action === "to-instance"
          ? await backend.authCarryToInstance(peerId)
          : confirmation.action === "from-instance"
            ? await backend.authCarryFromInstance(peerId)
            : confirmation.action === "save-file"
              ? await backend.authSaveBundle()
              : await backend.authImportPickedBundle();
      if (!result.ok) throw new Error(result.message);
      get().reportNotice(
        result.message === "cancelled"
          ? "Cancelled — no file was written."
          : CARRY_AUTH_NOTICE[confirmation.action](target),
      );
      return;
    }
    if (confirmation.kind === "rollout-keys") {
      // #905: the confirmation is the Provider key rollout gate. The renderer
      // sends env names only; main reads and sends the values main-to-main.
      // A member forgotten meanwhile has nothing to receive them.
      if (findInstance(get().state, confirmation.instanceId) === undefined) return;
      const target = confirmation.targetLabel;
      const result = await backend.fleetRolloutProviderKeys(
        confirmation.instanceId,
        confirmation.envNames,
      );
      if (result.status === "refused") throw new Error(result.reason);
      // Nothing stored (every key failed) gets only the error, not a restart hint.
      const installed = result.installed.length;
      if (installed > 0) {
        get().reportNotice(
          installed === 1 ? `1 Provider key stored on ${target}. Restart its running sessions to use it.` : `${installed} Provider keys stored on ${target}. Restart its running sessions to use them.`,
        );
      }
      if (result.failed.length > 0) {
        get().reportError(
          new Error(
            `Some keys were not stored on ${target}: ${result.failed.map((f) => `${f.envName}: ${f.reason}`).join("; ")}`,
          ),
        );
      }
      return;
    }
    if (confirmation.kind === "copy-project") {
      // #992: the confirmation is the Project copy gate. The renderer sends
      // file names only; main reads the bytes and sends them main-to-main.
      // A member forgotten meanwhile has nothing to receive the copy.
      if (findInstance(get().state, confirmation.instanceId) === undefined) return;
      const target = confirmation.targetLabel;
      const result = await backend.fleetCopyProject(confirmation.instanceId, confirmation.projectCwd, confirmation.files);
      if (result.status === "refused") throw new Error(result.reason);
      const written = result.filesWritten.length;
      get().reportNotice(
        written === 0
          ? `${confirmation.projectName} is now registered on ${target} at ${result.path}.`
          : written === 1 ? `${confirmation.projectName} is now registered on ${target} at ${result.path}, with 1 gitignored file.` : `${confirmation.projectName} is now registered on ${target} at ${result.path}, with ${written} gitignored files.`,
      );
      if (result.filesFailed.length > 0) {
        get().reportError(
          new Error(
            `Some files were not copied to ${target}: ${result.filesFailed.map((f) => `${f.path}: ${f.reason}`).join("; ")}`,
          ),
        );
      }
      return;
    }
    if (
      confirmation.kind === "fleet-update-omp" ||
      confirmation.kind === "fleet-stage-app" ||
      confirmation.kind === "fleet-apply-app"
    ) {
      // The Fleet remote version update gates: one fleet:updateMachine call per
      // arm, exactly one. The existence re-check mirrors rollout-keys — a member
      // forgotten meanwhile has nothing to receive the request. A refusal rides
      // the same toast/card path (reportError in confirmLifecycleAction); an
      // accepted job/check/detail is quiet by design: the Fleet view's machine
      // row already carries `maintenance`, and refreshFleet re-reads it — like
      // setFleetPlacement's chip — so no notice dialog interrupts the app.
      if (!fleetUpdateMemberStillThere(confirmation.machineKey)) return;
      const result = await backend.fleetUpdateMachine(confirmation.machineKey, {
        target: confirmation.kind === "fleet-update-omp" ? "omp" : "app",
        action:
          confirmation.kind === "fleet-update-omp"
            ? "stage"
            : confirmation.kind === "fleet-stage-app"
              ? "stage"
              : "apply",
        version:
          confirmation.kind === "fleet-update-omp"
            ? confirmation.targetVersion
            : confirmation.kind === "fleet-stage-app"
              ? confirmation.version
              : null,
        // Accepting the apply gate with live sessions running IS the user's
        // "Install when I quit" choice (the body said so): carry them through.
        allowLiveSessions: confirmation.kind === "fleet-apply-app" && confirmation.liveSessions > 0,
      });
      if (result.status === "refused") throw new Error(result.reason);
      void get().refreshFleet();
      return;
    }
    if (confirmation.kind === "fleet-update-all") {
      // Update all (issue #990): one fleet:updateAll call starts every member's
      // run in main; the Fleet view's progress rows poll it. A refusal (a run
      // already going, no member joined) rides reportError like every gate.
      const result = await backend.fleetUpdateAll();
      if (result.status === "refused") throw new Error(result.reason);
      set((s) => (s.fleet === null ? s : { fleet: { ...s.fleet, updateAll: result.run } }));
      void get().refreshFleet();
      return;
    }
    const registered = projectGroups(confirmation.instanceId)?.some(
      (group) => group.project.path === confirmation.projectPath,
    );
    if (!registered) return;
    await backendFor(confirmation.instanceId).removeProject(confirmation.projectPath);
  };

  const confirmLifecycleAction = async (id: string): Promise<void> => {
    const pending = get().lifecycleConfirmation;
    // Ids are single-use: a second activation while busy, or on a replaced or
    // already-settled confirmation, dispatches nothing.
    if (!pending || pending.id !== id || pending.busy) return;
    // Busy lands synchronously before the first await.
    set({ lifecycleConfirmation: { ...pending, busy: true } });
    try {
      await runLifecycleConfirmation(pending);
    } catch (err) {
      get().reportError(err);
    } finally {
      // Clear only this confirmation — a newer one (impossible while busy,
      // defensive anyway) must never be dropped by an older settlement.
      set((s) =>
        s.lifecycleConfirmation?.id === id ? { lifecycleConfirmation: null } : s,
      );
    }
  };

  const openForkInstead = async (id: string): Promise<void> => {
    const pending = get().lifecycleConfirmation;
    if (!pending || pending.id !== id || pending.busy || pending.kind !== "resume-forked-source") return;
    set({ lifecycleConfirmation: null });
    await openSession(pending.forkTabId);
  };

  const cancelLifecycleAction = (id: string): void => {
    const pending = get().lifecycleConfirmation;
    if (!pending || pending.id !== id || pending.busy) return;
    set({ lifecycleConfirmation: null });
  };

  const switchMode = async (tabId: string, mode: SessionMode): Promise<void> => {
    const rec = findRecord(get().state, tabId);
    // Absent record or an already-selected mode: no action, no prompt.
    if (!rec || rec.mode === mode) return;
    // Only a running process is killed and resumed; a dormant selection
    // switches without a restart prompt, exactly as before.
    if (rec.live === "live") {
      stageLifecycleConfirmation({
        kind: "switch-mode",
        tabId,
        title: rec.title,
        fromMode: rec.mode,
        mode,
      });
      return;
    }
    await performSwitchMode(tabId, mode);
  };

  /**
   * The shared mode-switch effect: preparation and backend call, re-reading
   * the record first. RPC state is prepared only when this runs — which is
   * never before an approval.
   */
  const performSwitchMode = async (
    tabId: string,
    mode: SessionMode,
  ): Promise<void> => {
    const rec = findRecord(get().state, tabId);
    if (!rec) return;
    try {
      if (
        rec.live === "live" &&
        rec.mode !== mode &&
        (rec.mode === "rpc-ui" || mode === "rpc-ui")
      ) {
        prepareRpcRelaunch(tabId);
      }
      await backend.switchMode(tabId, mode);
    } catch (err) {
      get().reportError(err);
    }
  };

  const resumeDead = async (
    tabId: string,
    opts?: { restore?: boolean; forkCheck?: boolean },
  ): Promise<void> => {
    const owner = findOwner(get().state, tabId);
    if (!owner) return;
    const { record: rec } = owner;
    if (opts?.forkCheck !== false && stageForkCheck(tabId, "resume", opts?.restore === true)) return;
    try {
      // Items survive teardown (teardownProcess settles and keeps them):
      // the digest rides the resume so a never-persisted transcript still
      // seeds the successor (#824).
      const digest =
        rec.mode === "rpc-ui" ? composeCarryoverContext(m.effectiveItems(tabId)) : null;
      if (rec.mode === "rpc-ui") prepareRpcRelaunch(tabId);
      await backend.spawnSession({
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
        // #872: PTY-only — main degrades the flag for rpc-ui and for a
        // record without a session id.
        ...(opts?.restore === true && rec.mode === "pty" ? { restore: true } : {}),
        ...(digest === null ? {} : { carryoverContext: digest }),
      });
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === tabId ? { ...t, hidden: false } : t,
        ),
        ...focusOn(tabId),
        exited: dropExited(s.exited, tabId),
        hibernated: dropHibernated(s.hibernated, tabId),
      }));
    } catch (err) {
      get().reportError(err);
    }
  };

  /**
   * The issue #774 recovery resume: relaunch a dead rpc tab forcing a fresh
   * model, so a session whose saved model vanished can boot again. Same
   * effect as resumeDead plus the per-spawn `model` override main hands to
   * omp as `--model`.
   */
  const resumeWithModel = async (tabId: string, model: string): Promise<void> => {
    const owner = findOwner(get().state, tabId);
    if (!owner) return;
    const { record: rec } = owner;
    try {
      // Inert in main — a #774 recovery resume always has a transcript file
      // to --resume — but the request shape stays uniform with resumeDead
      // (#824).
      const digest =
        rec.mode === "rpc-ui" ? composeCarryoverContext(m.effectiveItems(tabId)) : null;
      if (rec.mode === "rpc-ui") prepareRpcRelaunch(tabId);
      await backend.spawnSession({
        origin: "resume",
        resumeTabId: tabId,
        cols: 80,
        rows: 24,
        model,
        ...(digest === null ? {} : { carryoverContext: digest }),
      });
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.tabId === tabId ? { ...t, hidden: false } : t,
        ),
        ...focusOn(tabId),
        exited: dropExited(s.exited, tabId),
        hibernated: dropHibernated(s.hibernated, tabId),
      }));
    } catch (err) {
      get().reportError(err);
    }
  };

  const deleteSession = async (tabId: string): Promise<void> => {
    const rec = findRecord(get().state, tabId);
    if (!rec) return;
    let preview: DeleteSessionPreview;
    try {
      preview = await backend.deleteSessionPreview(tabId);
    } catch (err) {
      get().reportError(err);
      return;
    }
    const confirmation: DeleteConfirmation = {
      tabId,
      title: rec.title,
      running: rec.live === "live",
      hasFiles: rec.live !== "missing" && rec.sessionId !== null,
      worktreeBranch: rec.worktree?.branch ?? null,
      worktreeBase: rec.worktree?.base ?? null,
      worktreePath: rec.worktree?.path ?? null,
      worktreeEmptyClean: preview.worktreeEmptyClean,
      cascade: preview.descendants,
    };
    const emptyCleanUnprompted =
      rec.sessionId === null &&
      preview.worktreeEmptyClean === true &&
      confirmation.cascade.length === 0;
    if (
      emptyCleanUnprompted ||
      (get().state?.skipDeleteConfirmation === true && skipConfirmationCovers(confirmation))
    ) {
      await eraseSession(tabId, confirmation.cascade.map((d) => d.tabId));
      return;
    }
    set({ deleteConfirmation: confirmation });
  };

  const confirmDeleteSession = async (skipFuture: boolean): Promise<void> => {
    const pending = get().deleteConfirmation;
    if (!pending) return;
    set({ deleteConfirmation: null });
    if (skipFuture) {
      try {
        await backend.setSkipDeleteConfirmation(true);
      } catch (err) {
        get().reportError(err);
      }
    }
    await eraseSession(pending.tabId, pending.cascade.map((d) => d.tabId));
  };

  /**
   * The accepted bulk Delete (issue #988): one tab-routed `session:delete`
   * per row, cascading where that row has plan-handoff descendants, in
   * parallel. Every erased tab drops at once, and every row-level and
   * cascade-member failure lands in one notice; failed records stay mounted.
   */
  const eraseSessions = async (rows: readonly BulkDeleteRow[]): Promise<void> => {
    const deleted: string[] = [];
    const failures: BulkFailure[] = [];
    await Promise.all(
      rows.map(async (row) => {
        try {
          const result = await backend.deleteSession(row.tabId, row.cascade.length > 0);
          deleted.push(...result.deleted);
          for (const failure of result.failed) {
            // A cascade member's failure names the member, not its source row.
            const title =
              failure.tabId === row.tabId
                ? row.title
                : (row.cascade.find((d) => d.tabId === failure.tabId)?.title ?? failure.tabId);
            failures.push({ tabId: failure.tabId, title, message: failure.message });
          }
        } catch (err) {
          failures.push({ tabId: row.tabId, title: row.title, message: failureMessage(err) });
        }
      }),
    );
    if (deleted.length > 0) dropTabs([...new Set(deleted)], "the session was deleted");
    for (const id of deleted) {
      get().clearArtifactReferences(id);
      get().clearArtifactRefreshes(id);
    }
    const order = rows.flatMap((r) => [r.tabId, ...r.cascade.map((d) => d.tabId)]);
    const notice = bulkFailureNotice(failures, order);
    if (notice !== null) get().reportError(notice);
  };

  const deleteSessions = async (tabIds: readonly string[]): Promise<void> => {
    const recs = [...new Set(tabIds)].flatMap((tabId) => {
      const rec = findRecord(get().state, tabId);
      return rec === undefined ? [] : [rec];
    });
    if (recs.length === 0) return;
    if (recs.length === 1) {
      await deleteSession(recs[0]!.tabId);
      return;
    }
    const failures: BulkFailure[] = [];
    const previews = await Promise.all(
      recs.map(async (rec) => {
        try {
          return await backend.deleteSessionPreview(rec.tabId);
        } catch (err) {
          failures.push({ tabId: rec.tabId, title: rec.title, message: failureMessage(err) });
          return null;
        }
      }),
    );
    // A row whose preview failed is never erased blind: its descendants are unknown.
    const notice = bulkFailureNotice(failures, recs.map((r) => r.tabId));
    if (notice !== null) get().reportError(notice);
    // A descendant that is itself selected is erased by its source's cascade.
    const cascaded = new Set(previews.flatMap((p) => p?.descendants.map((d) => d.tabId) ?? []));
    const rows: BulkDeleteRow[] = recs.flatMap((rec, i) => {
      const preview = previews[i];
      if (preview === null || preview === undefined || cascaded.has(rec.tabId)) return [];
      return [
        {
          tabId: rec.tabId,
          title: rec.title,
          running: rec.live === "live",
          worktreeBranch: rec.worktree?.branch ?? null,
          worktreePath: rec.worktree?.path ?? null,
          cascade: preview.descendants,
        },
      ];
    });
    if (rows.length === 0) return;
    // The opt-out (issue #641) covers a bulk Delete only when it covers every
    // row: a worktree checkout anywhere in the closure always asks.
    if (get().state?.skipDeleteConfirmation === true && rows.every((row) => skipConfirmationCovers(row))) {
      await eraseSessions(rows);
      return;
    }
    const s = get();
    if (s.lifecycleConfirmation !== null || s.deleteConfirmation !== null) return;
    set({ bulkDeleteConfirmation: { rows } });
  };

  const confirmDeleteSessions = async (skipFuture: boolean): Promise<void> => {
    const pending = get().bulkDeleteConfirmation;
    if (!pending) return;
    set({ bulkDeleteConfirmation: null });
    if (skipFuture) {
      try {
        await backend.setSkipDeleteConfirmation(true);
      } catch (err) {
        get().reportError(err);
      }
    }
    await eraseSessions(pending.rows);
  };

  const cancelDeleteSessions = (): void => {
    set({ bulkDeleteConfirmation: null });
  };

  /**
   * Returns a worktree session to its project checkout after its merge-back
   * (issue #334). Main nulls the record's worktree, reclaims the checkout and
   * branch, and respawns in place; its broadcast drives the state here — no tab
   * churn, no teardown. Resolves to the outcome so the caller can name what
   * happened to the checkout and branch, or null when main rejected and the
   * session is still a worktree session.
   */
  const releaseWorktreeSession = async (
    tabId: string,
    opts: WorktreeReleaseOptions,
  ): Promise<WorktreeReleaseResult | null> => {
    const rec = findRecord(get().state, tabId);
    try {
      if (rec?.live === "live" && rec.mode === "rpc-ui") prepareRpcRelaunch(tabId);
      const answered = await backend.releaseWorktree(tabId, opts);
      // checkoutSwitch is required of a local main process; an older remote
      // instance answers without it, so it is normalized at the seam exactly
      // as spawn-request.ts:113 normalizes a missing mint.baseBranch (#416).
      const release = {
        ...answered,
        checkoutSwitch: answered.checkoutSwitch ?? { kind: "none" as const },
      };
      // The release moved the project checkout's branch (#431), so the cached
      // listing is stale: same local-refs refresh a branch switch does.
      if (release.checkoutSwitch.kind === "switched") {
        const owner = findOwner(get().state, tabId);
        if (owner) {
          await get().refreshBranches(
            owner.record.projectCwd,
            { fetchUpstream: false },
            owner.instanceId,
          );
        }
      }
      return release;
    } catch (err) {
      get().reportError(err);
      return null;
    }
  };

  /**
   * Merges `source` into the session's worktree checkout (issue #387). The
   * relaunch-prep is the same guard as release: main serialises the merge
   * against the tab's other lifecycle ops without respawning anything.
   */
  const syncWorktreeSession = async (
    tabId: string,
    source: string,
  ): Promise<WorktreeSyncResult | null> => {
    try {
      return await backend.syncWorktree(tabId, source);
    } catch (err) {
      get().reportError(err);
      return null;
    }
  };

  /**
   * omp's git-guard saves from the session's checkout (issue #973). A quiet
   * read: a failure — an older remote instance without the channel included —
   * lists nothing rather than raising an error notice on every dialog open.
   */
  const listDiscardedChanges = async (tabId: string): Promise<DiscardedChange[]> => {
    try {
      return await backend.listDiscardedChanges(tabId);
    } catch {
      return [];
    }
  };

  /** Re-applies one guard save into the session's checkout (issue #973). */
  const applyDiscardedChange = async (
    tabId: string,
    commit: string,
  ): Promise<DiscardedApplyResult | null> => {
    try {
      return await backend.applyDiscardedChange(tabId, commit);
    } catch (err) {
      get().reportError(err);
      return null;
    }
  };

  /**
   * Renames the branch a worktree session runs on (issues #386, #389): main
   * moves the ref and the record; the broadcast refreshes every reader.
   */
  const renameWorktreeSessionBranch = async (
    tabId: string,
    newName: string,
  ): Promise<boolean> => {
    try {
      await backend.renameWorktreeBranch(tabId, newName);
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  };

  const cancelDeleteSession = (): void => {
    set({ deleteConfirmation: null });
  };

  const clearShellExited = (tabId: string): void => {
    set((s) => ({ shellExited: dropExited(s.shellExited, tabId) }));
  };

  const toggleConsole = (tabId: string): void => {
    set((s) => ({
      consoleOpen: { ...s.consoleOpen, [tabId]: !s.consoleOpen[tabId] },
    }));
  };

  const openSearch = (tabId: string): void => {
    set((s) => ({
      searchOpen: { ...s.searchOpen, [tabId]: true },
    }));
  };

  const closeSearch = (tabId: string): void => {
    set((s) => ({
      searchOpen: { ...s.searchOpen, [tabId]: false },
    }));
  };

  const startTuiHandoff = (tabId: string, line: string): void => {
    set((s) => ({
      consoleOpen: { ...s.consoleOpen, [tabId]: true },
      // A previous shell's exit code would otherwise paint the drawer's
      // "exited" notice over the omp TUI about to replace it.
      shellExited: dropExited(s.shellExited, tabId),
      tuiHandoff: {
        ...s.tuiHandoff,
        [tabId]: {
          line,
          // The drawer respawns on a changed key, so staging a second
          // handoff into an open drawer restarts omp rather than typing
          // into whatever is already running there.
          key: (s.tuiHandoff[tabId]?.key ?? 0) + 1,
          phase: "running",
        },
      },
    }));
  };

  const sendTuiHandoff = (tabId: string): void => {
    const staged = get().tuiHandoff[tabId];
    if (staged?.phase !== "running") return;
    // CR, not LF: omp's TUI editor submits on carriage return — the same
    // byte xterm sends for Enter.
    backend.shellWrite(tabId, `${staged.line}\r`);
  };

  const dismissTuiHandoff = (tabId: string): void => {
    set((s) => ({ tuiHandoff: dropTuiHandoff(s.tuiHandoff, tabId) }));
  };

  return {
    shellExited: {},
    consoleOpen: {},
    searchOpen: {},
    tuiHandoff: {},
    deleteConfirmation: null,
    bulkDeleteConfirmation: null,
    lifecycleConfirmation: null,
    confirmLifecycleAction,
    openForkInstead,
    cancelLifecycleAction,
    stageLifecycleConfirmation,
    prepareRpcRelaunch,
    resolveSpawnParams,
    teardownProcess,
    dropTab,
    eraseSession,
    spawnFreshImplementation,
    spawnGitResolution,
    resolveWorktreeMerge,
    restartSession,
    addProject,
    removeProject,
    confirmRemoveRemoteInstance,
    setProjectDefaultModel,
    setProjectDefaultAdvisorModel,
    setProjectBrowserClock,
    setProjectWorkspacePolicy,
    setProjectMcpServerOverride,
    setProjectHostToolOverride,
    setProjectLastFinishOutcome,
    setProjectWorktreeSetup,
    setProjectSwarmModels,
    setProjectKnowledgeHome,
    setProjectIcon,
    vaultNames,
    toggleFavorite,
    newSession,
    newChat,
    startGuidedRoutine,
    askAboutSession,
    newWorktreeSession,
    launchSession,
    runArtifactRefresh,
    referenceArtifactInNewSession,
    backgroundSeedFailedTabId: null,
    dismissBackgroundSeedToast: () => set({ backgroundSeedFailedTabId: null }),
    convertSessionToWorktree,
    moveUnpromptedSession,
    openSession,
    focusTab,
    hideTab,
    switchMode,
    resumeDead,
    resumeWithModel,
    deleteSession,
    confirmDeleteSession,
    deleteSessions,
    confirmDeleteSessions,
    cancelDeleteSessions,
    releaseWorktreeSession,
    syncWorktreeSession,
    listDiscardedChanges,
    applyDiscardedChange,
    renameWorktreeSessionBranch,
    cancelDeleteSession,
    clearShellExited,
    toggleConsole,
    openSearch,
    closeSearch,
    startTuiHandoff,
    sendTuiHandoff,
    dismissTuiHandoff,
  };
}
