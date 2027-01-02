// Plan execution domain (decomposed for #295): the plan-review gate, the
// three transcript watchers (concern fold, advisor reply, stall continue),
// and the execute/refine dispatch paths.
import type {
  BackendState,
  PlanImplementationSource,
  PlanSettle,
} from "@omp-ui/core/types";
import {
  isHtmlPlanPath,
  PLAN_DISMISS,
  PLAN_EXECUTE,
  PLAN_EXECUTE_LINKED,
  PLAN_REFINE,
  planReviewMessage,
  PLAN_TRANSCRIPT_COMMAND,
  PLAN_TRANSCRIPT_STATUS_KEY,
  parseTranscriptPlanSelection,
  parseTranscriptPlanStatus,
  type TranscriptPlanSelection,
} from "@omp-ui/core/plan";
import { goalOwnsSession as coreGoalOwnsSession } from "@omp-ui/core/goal";
import { councilPlanReviewPrompt } from "@omp-ui/core/council";
import { readEntryHistory, RpcHistoryCancelledError, type EntryHistoryResult } from "@omp-ui/core/rpc-history";
import { supportsRpc1992 } from "@omp-ui/core/session-command";
import { backend } from "../../backend";
import { strField } from "../../lib/fields";
import { effectiveAdvisorEnabled } from "../../lib/rpc-types";
import { AdvisorReplyWatcher } from "../../lib/advisor-reply";
import {
  PlanConcernWatcher,
  PRECISE_UNAVAILABLE_NOTICE,
  composeImplementationPrompt,
  planGoalObjective,
  wantsPreciseMode,
  type PlanExecutionContext,
  type PlanExecutionOptions,
} from "../../lib/plan-concerns";
import { armPlanGoal } from "./plan-goal-dispatch";
import { startPlanSwarm } from "./plan-swarm-dispatch";
import {
  STALL_CONTINUE_LEAD,
  STALL_CONTINUE_REPETITION_LEAD,
  StallContinueWatcher,
} from "../../lib/stall-continue";
import { noticeItem, type AdvisorNote } from "../../lib/transcript";
import { effectivePlanEnabled, findInstance, findOwner, findRecord } from "./view";
import { transcriptPlanCandidates, type TranscriptPlanCandidate } from "../../lib/transcript-plan-source";
import { isGuestSession, peekTabRuntime, respData, type GetState, type SetState, type StoreMachinery, type Watchers } from "./shared";
import {
  bumpLiveVoiceGeneration,
  cancelLiveSwitch,
  clearLiveTimers,
  planReviewGateKey,
} from "./live-switch";
import { preloadHtmlPlanReviewText } from "./session-params";
import type { PlanReadiness, PlanRevisionNotes, RpcTabState, UiStore } from "../types";
export interface PlanExecutionSlice {
  refreshTranscriptPlanStatus(tabId: string): Promise<void>;
  loadTranscriptPlanSources(
    tabId: string,
    signal?: AbortSignal,
  ): Promise<{ sessionId: string; candidates: TranscriptPlanCandidate[] } | null>;
  adoptTranscriptPlan(tabId: string, selection: TranscriptPlanSelection): Promise<void>;
  acceptPlanReview(
    tabId: string,
    review: NonNullable<RpcTabState["planReview"]>,
    itemId?: string,
  ): void;
  clearPlanReview(tabId: string, expectedGateKey?: string): void;
  executePlan(
    tabId: string,
    context: PlanExecutionContext,
    options?: PlanExecutionOptions,
  ): void;
  refinePlan(tabId: string, notes?: PlanRevisionNotes): void;
  /** Refine whose follow-up asks the planner to run a council plan review first. */
  sendPlanToCouncil(tabId: string, notes?: PlanRevisionNotes): void;
  deferPlanReview(tabId: string): void;
  /** Declines a live gate without executing or reworking (issue #1012). */
  dismissPlanReview(tabId: string): Promise<void>;
  showPlanReview(tabId: string): void;
  /** Re-raises the review for an interrupted plan (ADR-0033). */
  representPlan(tabId: string, planFilePath: string, title: string): Promise<void>;
  /** Stops tracking an interrupted plan; main refuses a live gate. */
  dismissProposedPlan(tabId: string, planFilePath: string): Promise<void>;
  loadPlanText(
    tabId: string,
    absPath: string | null,
    itemId?: string,
  ): Promise<void>;
  /** PlanReview publishes its local preparation readiness here (§6 guard). */
  setPlanReadiness(
    tabId: string,
    readiness: PlanReadiness | null,
  ): void;
}

export interface PlanRuntime extends Watchers {
  reconcilePlanGates(state: BackendState): void;
  invalidateTranscriptPlanSources(tabId: string): void;
}

export interface PlanExecutionDeps {
  spawnFreshImplementation(
    tabId: string,
    planText: string | null,
    planImplementationSource: Readonly<PlanImplementationSource>,
    concerns: readonly AdvisorNote[],
    options?: PlanExecutionOptions,
  ): Promise<void>;
}

/** The implementation prompt sent to whichever context executes an approved plan. */
const EXECUTION_PROMPT =
  "The plan review is complete — execute the approved plan now. It is set as this " +
  "session's reference.";

/** Compaction never settled within the settle deadline, so the prompt was not sent. */
const COMPACTION_HELD_NOTICE =
  "compaction did not finish within 15m — the implementation prompt was held. " +
  "Refresh state, then compact and send it again from this session.";



/** The published receipt belongs to the actual live session, never a prior incarnation. */
export function transcriptPlanStatus(state: UiStore, tabId: string) {
  const tab = state.rpc[tabId];
  const status = parseTranscriptPlanStatus(tab?.extensionStatus[PLAN_TRANSCRIPT_STATUS_KEY]);
  return status !== null && status.sessionId === tab?.session.sessionId &&
    status.sessionId === findRecord(state.state, tabId)?.sessionId ? status : null;
}

/** A saved receipt alone cannot open or dismiss a review on this client. */
export function transcriptPlanReviewMatches(state: UiStore, tabId: string, requestId: string): boolean {
  const result = transcriptPlanStatus(state, tabId)?.result;
  return result != null && result.requestId === requestId && result.status !== "failed" &&
    state.rpc[tabId]?.planReview?.request.planFilePath === result.planFilePath;
}

/** Shared admission text for the picker and its always-visible Plans action. */
export function transcriptPlanUnavailable(state: UiStore, tabId: string): string | null {
  if (isGuestSession(state.state)) return "Transcript plan import is only available to the session owner.";
  const owner = findOwner(state.state, tabId);
  const tab = state.rpc[tabId];
  if (!owner || owner.record.chat || owner.record.mode !== "rpc-ui" || owner.record.live !== "live" ||
    (owner.instanceId !== null && findInstance(state.state, owner.instanceId)?.status !== "joined") ||
    !tab || state.exited[tabId] !== undefined || !tab.session.sessionId ||
    owner.record.sessionId !== tab.session.sessionId) return "Open a live native session to use transcript HTML.";
  if (!tab.commands.some((command) => command.name === PLAN_TRANSCRIPT_COMMAND))
    return "This host does not advertise transcript plan import. Update omp-ui on the owning host and relaunch the session.";
  const status = transcriptPlanStatus(state, tabId);
  if (tab.status !== "ready" || tab.commandAdmissionBlocked || tab.session.isStreaming ||
    tab.session.isCompacting || tab.compacting !== undefined || tab.busy || tab.planReview !== null ||
    tab.extensionQueue.length > 0 || tab.approvalPrompt !== null || tab.experimentProposal !== null ||
    owner.record.awaitingHumanAnswer === true || status?.busy) return "Wait until the session is idle and its current review or dialog is closed.";
  if (!status?.available) return status?.reason || "The host has not made transcript plan import available. Refresh or relaunch the session.";
  return null;
}

// Runtime-keyed fences die with their process, including unmounted picker reads.
const transcriptReads = new WeakMap<object, { load: number; refresh: number; pending: string | null }>();

/** Also fences a hash already in flight when the owner disconnects and rejoins. */
export function transcriptPlanSourceGeneration(tabId: string): number {
  const runtime = peekTabRuntime(tabId);
  return runtime === undefined ? 0 : transcriptReads.get(runtime)?.load ?? 0;
}

export function createPlanExecutionSlice(
  set: SetState,
  get: GetState,
  m: StoreMachinery,
  deps: PlanExecutionDeps,
): PlanExecutionSlice & PlanRuntime {
  const transcriptRuntime = (runtime: object) => {
    let reads = transcriptReads.get(runtime);
    if (!reads) {
      reads = { load: 0, refresh: 0, pending: null };
      transcriptReads.set(runtime, reads);
    }
    return reads;
  };
  const invalidateTranscriptPlanSources = (tabId: string): void => {
    const runtime = peekTabRuntime(tabId);
    if (runtime) ++transcriptRuntime(runtime).load;
  };
  const transcriptIdentity = (tabId: string) => {
    const state = get();
    const owner = findOwner(state.state, tabId);
    const tab = state.rpc[tabId];
    if (!owner || !tab || owner.record.chat || owner.record.mode !== "rpc-ui") return null;
    const runtime = m.runtime(tabId);
    const sessionId = tab.session.sessionId;
    const { instanceId } = owner;
    const { launchedAt, lineageDir } = owner.record;
    return {
      runtime,
      sessionId,
      current: () => {
        const state = get();
        const now = findOwner(state.state, tabId);
        return peekTabRuntime(tabId) === runtime && state.rpc[tabId] !== undefined &&
          state.exited[tabId] === undefined && now !== undefined && now.instanceId === instanceId &&
          now.record.live === "live" && now.record.launchedAt === launchedAt &&
          now.record.lineageDir === lineageDir && now.record.sessionId === sessionId &&
          state.rpc[tabId]?.session.sessionId === sessionId &&
          (instanceId === null || findInstance(state.state, instanceId)?.status === "joined");
      },
    };
  };

  const refreshTranscriptPlanStatus = async (tabId: string): Promise<void> => {
    const identity = transcriptIdentity(tabId);
    const tab = get().rpc[tabId];
    if (!identity?.current() || !tab || tab.status !== "ready" || !m.acceptsCommands(tabId) ||
      !tab.commands.some((command) => command.name === PLAN_TRANSCRIPT_COMMAND)) return;
    const reads = transcriptRuntime(identity.runtime);
    const sequence = ++reads.refresh;
    await m.runBridgeCommand(tabId, PLAN_TRANSCRIPT_COMMAND, "show", { quiet: true });
    if (!identity.current() || reads.refresh !== sequence) return;
  };

  const loadTranscriptPlanSources = async (tabId: string, signal?: AbortSignal) => {
    const reason = transcriptPlanUnavailable(get(), tabId);
    if (reason !== null || !m.acceptsCommands(tabId)) throw new Error(reason ?? "Wait until the session is idle and its current review or dialog is closed.");
    if (signal?.aborted) return null;
    const identity = transcriptIdentity(tabId);
    if (!identity?.current() || !identity.sessionId) return null;
    const reads = transcriptRuntime(identity.runtime);
    const sequence = ++reads.load;
    const stillOwned = () => !signal?.aborted && identity.current() && reads.load === sequence;
    const current = () => stillOwned() && transcriptPlanUnavailable(get(), tabId) === null;
    const paged = supportsRpc1992(get().rpc[tabId]?.capabilities?.ompVersion);
    let result: EntryHistoryResult<Record<string, unknown>>;
    try {
      result = await readEntryHistory(
        async (cmd) => {
          const resp = await get().rpcCommand(tabId, cmd, { quiet: true });
          const data = respData(resp);
          if (data === null || typeof data !== "object") {
            throw new Error("Invalid get_entries response");
          }
          return data as Record<string, unknown>;
        },
        paged,
        current,
        (entry) => entry,
      );
    } catch (error) {
      if (!stillOwned()) return null;
      const unavailable = transcriptPlanUnavailable(get(), tabId);
      if (unavailable !== null) throw new Error(unavailable, { cause: error });
      if (error instanceof RpcHistoryCancelledError) return null;
      throw new Error(
        "The host could not read original transcript entries. Update the owning host and relaunch the session.",
        { cause: error },
      );
    }
    if (!stillOwned()) return null;
    const unavailable = transcriptPlanUnavailable(get(), tabId);
    if (unavailable !== null) throw new Error(unavailable);
    const rawCandidates = transcriptPlanCandidates(result.entries, result.leafId);
    if (rawCandidates === null) throw new Error("The host returned an invalid transcript branch. No source was selected.");
    const candidates =
      result.truncatedIds.size > 0
        ? rawCandidates.filter((candidate) => !result.truncatedIds.has(candidate.entryId))
        : rawCandidates;
    return { sessionId: identity.sessionId, candidates };
  };

  const adoptTranscriptPlan = async (tabId: string, selection: TranscriptPlanSelection): Promise<void> => {
    const reason = transcriptPlanUnavailable(get(), tabId);
    if (reason !== null || !m.acceptsCommands(tabId)) throw new Error(reason ?? "Wait until the session is idle and its current review or dialog is closed.");
    const identity = transcriptIdentity(tabId);
    if (!identity?.current() || selection.sessionId !== identity.sessionId ||
      parseTranscriptPlanSelection(selection) === null) throw new Error("The session or source changed. Close this picker and load the transcript again.");
    const reads = transcriptRuntime(identity.runtime);
    const result = transcriptPlanStatus(get(), tabId)?.result;
    if (reads.pending !== null && result?.requestId === reads.pending && result.status !== "captured")
      reads.pending = null;
    if (reads.pending !== null) throw new Error("Wait until the session is idle and its current review or dialog is closed.");
    reads.pending = selection.requestId;
    // The extension's command acknowledgement is blocked by the real review gate.
    // Receipts, not that acknowledgement, own completion. Never retry automatically.
    void m.runBridgeCommand(tabId, PLAN_TRANSCRIPT_COMMAND, `adopt ${JSON.stringify(selection)}`, { quiet: false })
      .then(() => { if (identity.current() && reads.pending === selection.requestId) reads.pending = null; })
      .catch(() => { if (identity.current() && reads.pending === selection.requestId) reads.pending = null; });
  };

  const cancelReviewSwitch = (tabId: string): void => {
    get().flushLiveTalkMute(tabId);
    bumpLiveVoiceGeneration(tabId);
    cancelLiveSwitch(tabId);
    clearLiveTimers(tabId);
  };

  const resetReviewRuntime = (tabId: string): void => {
    const runtime = m.runtime(tabId);
    m.patchRuntime(tabId, {
      planReadSequence: (runtime.planReadSequence ?? 0) + 1,
      liveReviewTextCache: undefined,
      liveReviewAppliedSourceKey: null,
      liveReviewAutoRequestedGateKey: undefined,
      liveReviewExplicitBriefingKey: undefined,
      liveReviewFailedSourceKey: undefined,
      liveOrphanRestart: false,
    });
  };

  const clearPlanReview = (tabId: string, expectedGateKey?: string): void => {
    const tab = get().rpc[tabId];
    if (!tab || (expectedGateKey !== undefined &&
      (tab.planReview === null || planReviewGateKey(tab.planReview) !== expectedGateKey))) return;
    cancelReviewSwitch(tabId);
    resetReviewRuntime(tabId);
    m.patchRpc(tabId, {
      planReview: null,
      planText: null,
      planHtml: null,
      planSourceKey: null,
      planReadiness: null,
      planDeferred: false,
      planVoice: { ready: false, busy: false, error: null },
    });
    // Remove review-only instructions through the shared switch queue; the
    // human verdict never waits for a realtime reconnect.
    if (tab.planReview !== null) {
      void get().switchLiveVoice(tabId, { mode: "wake", reviewKey: null });
    }
  };

  const acceptPlanReview = (
    tabId: string,
    review: NonNullable<RpcTabState["planReview"]>,
    itemId?: string,
  ): void => {
    const tab = get().rpc[tabId];
    if (!tab || (tab.planReview !== null &&
      planReviewGateKey(tab.planReview) === planReviewGateKey(review))) return;
    cancelReviewSwitch(tabId);
    resetReviewRuntime(tabId);
    m.patchRpc(tabId, {
      planReview: review,
      planText: null,
      planHtml: null,
      planSourceKey: null,
      planReadiness: null,
      planDeferred: false,
      planVoice: { ready: false, busy: false, error: null },
    });
    void get().loadPlanText(tabId, review.request.planAbsPath, itemId);
    get().reconcileLivePlanReview(tabId);
  };

  /** Settles every renderer-owned representation of a reviewed plan together. */
  const settlePlanReview = (
    tabId: string,
    key: string,
    verdict: PlanSettle["verdict"],
    expectedGateKey: string,
  ): void => {
    clearPlanReview(tabId, expectedGateKey);
    m.patchItems(tabId, (i) =>
      i.kind === "plan" && i.planFilePath === key && i.status === "pending"
        ? { ...i, status: verdict }
        : i,
    );
  };

  /**
   * Reconciles each open rpc tab's plan-review gate against the
   * main-process-owned record on the session summary (issue #215). The
   * record wins: a pending gate hydrates the review pane (a late-joining
   * renderer never saw the proposal frame), and a settled gate closes a
   * verdict another client already made. Idempotent — patches only on
   * disagreement, so it is safe to run on every state broadcast.
   */
  const reconcilePlanGates = (state: BackendState): void => {
    for (const [tabId, tab] of Object.entries(get().rpc)) {
      const rec = findRecord(state, tabId);
      if (rec === undefined) continue;
      const pending = rec.pendingPlan;
      const review = tab.planReview;

      if (pending !== null) {
        get().acceptPlanReview(tabId, {
          request: {
            title: pending.title,
            planFilePath: pending.planFilePath,
            planAbsPath: pending.planAbsPath,
            ...(pending.sourceHash !== undefined ? { sourceHash: pending.sourceHash } : {}),
            ...(pending.represented === true ? { represented: true as const } : {}),
            ...(pending.native === true ? { native: true as const } : {}),
          },
          frame: { id: pending.frameId },
        });
        continue;
      }

      if (review === null) continue; // no local gate, nothing to settle

      // Gate gone. Was this client's review answered somewhere?
      const localId =
        typeof review.frame === "object" && review.frame !== null
          ? strField(review.frame, "id")
          : null;
      const settle = rec.planSettle;
      if (settle !== null && settle.frameId === localId) {
        const key = review.request.planFilePath;
        settlePlanReview(tabId, key, settle.verdict, planReviewGateKey(review));
      } else {
        // Gate lost without an observed verdict (process died, mode switch):
        // close the pane; the plan row stays a dimmed pending record.
        get().clearPlanReview(tabId, planReviewGateKey(review));
      }
    }
  };

  /**
   * Answers the blocked plan-review `select` and clears the pane — the
   * UNACKNOWLEDGED path, kept for markdown gates, whose semantics are
   * unchanged. HTML gates go through `acknowledgePlanReview`: only main's
   * accepted answer may settle one (issue #312 follow-up, §6). Returns false
   * when there is no pending review to answer, so callers skip dispatch.
   */
  const answerPlanSelect = (tabId: string, value: string): boolean => {
    const tab = get().rpc[tabId];
    if (!tab?.planReview) return false;
    const request = tab.planReview.frame;
    const id =
      request !== null && typeof request === "object" && "id" in request
        ? request.id
        : undefined;
    // omp's agent is blocked on this reply — clear the pane only after sending.
    backend.rpcSend(tabId, {
      type: "extension_ui_response",
      id,
      value,
    });
    get().clearPlanReview(tabId, planReviewGateKey(tab.planReview));
    return true;
  };

  /**
   * The acknowledged answer for an HTML gate (§6): main checks the live
   * entry, the gate identity, and — for execute — the validated artifact
   * hash. NOTHING local settles or dispatches before `accepted`; a rejected
   * answer settles through the state reconcile (the record wins), never from
   * this client.
   */
  const acknowledgePlanReview = async (
    tabId: string,
    verdict: "execute" | "execute-linked" | "refine" | "dismiss",
  ): Promise<boolean> => {
    const tab = get().rpc[tabId];
    const review = tab?.planReview;
    if (!review) return false;
    const frameId = strField(review.frame, "id") ?? "";
    const runtime = m.runtime(tabId);
    const gateKey = planReviewGateKey(review);
    try {
      const result = await backend.answerPlanReview(
        tabId,
        frameId,
        verdict,
        review.request.sourceHash ?? null,
      );
      const current = get().rpc[tabId]?.planReview;
      return result.status === "accepted" && peekTabRuntime(tabId) === runtime &&
        get().rpc[tabId] !== undefined &&
        (current === null || (current !== undefined && planReviewGateKey(current) === gateKey));
    } catch {
      return false;
    }
  };

  /**
   * Guarantees the live session is in Build before the implementation prompt
   * runs (issue #165). The execute verdict already exits plan mode in-process
   * inside the extension's proposal handler; this waits for that exit's
   * status frame, and if it never surfaces, drives the mode off directly
   * with the mode command. Bounded: a stuck session must not delay
   * implementation indefinitely. `plan == null` means no extension status was
   * ever published — the session was never armed, so Build holds by
   * construction.
   */
  const ensureBuildMode = async (tabId: string): Promise<void> => {
    const priorPlan = get().rpc[tabId]?.plan;
    const staleDisagreed =
      priorPlan?.enabled === false &&
      findRecord(get().state, tabId)?.agentMode === "plan";
    const build = (t: RpcTabState | undefined) =>
      get().exited[tabId] !== undefined ||
      (staleDisagreed
        ? t?.plan?.enabled === false && t.plan !== priorPlan
        : !effectivePlanEnabled(get(), tabId));
    await m.pollUntil(tabId, build);
    if (build(get().rpc[tabId])) return;
    // The verdict's in-process exit never surfaced — force it. Fire-and-forget:
    // the extension's status frame releases the wait, and a failed command must
    // not delay or abort dispatch (issue #165).
    void get()
      .setPlanMode(tabId, false)
      .catch(() => {});
    await m.pollUntil(tabId, build, 5_000);
  };

  /** Sends the implementation prompt for a settled execute verdict. */
  const dispatchExecutePlan = (
    tabId: string,
    context: PlanExecutionContext,
    planText: string | null,
    planImplementationSource: Readonly<PlanImplementationSource> | undefined,
    concerns: readonly AdvisorNote[],
    options?: PlanExecutionOptions,
  ): void => {
    const message = composeImplementationPrompt({
      lead: EXECUTION_PROMPT,
      plan: null,
      concerns,
      options,
    });
    if (context === "fresh" || context === "worktree") {
      if (!planImplementationSource) return;
      void deps.spawnFreshImplementation(
        tabId,
        planText,
        planImplementationSource,
        concerns,
        options,
      );
      return;
    }
    // What the receiving session runs today — only staged *changes* are applied.
    const rec = findRecord(get().state, tabId);
    const stagedModel = options?.model;
    const stagedThinkingLevel = options?.thinkingLevel;
    const stagedAdvisor = options?.advisor;
    const advisorChanged =
      stagedAdvisor !== undefined &&
      rec !== undefined &&
      (rec.advisor !== stagedAdvisor ||
        (rec.advisorModel ?? null) !== (options?.advisorModel ?? null));

    void (async () => {
      // Only work that cannot run under the drafting turn waits for it:
      // advisor relaunch and between-turn compaction. A plain follow-up must
      // still dispatch synchronously in the verdict frame (issue #165).
      if (
        advisorChanged ||
        context === "compacted" ||
        options?.swarm === true ||
        wantsPreciseMode(options)
      ) {
        await m.pollUntil(tabId, (t) => (t?.status ?? "ready") !== "running");
      }
      const skipStagedModel =
        options?.swarmUseRoleModel === true ||
        (options?.swarm === true && options?.swarmRoleModels?.coordinator != null);
      if (
        !skipStagedModel &&
        (stagedModel != null || stagedThinkingLevel != null) &&
        !(await m.applyStagedParams(tabId, {
          model: stagedModel,
          thinkingLevel: stagedThinkingLevel,
        }))
      ) {
        return;
      }

      let relaunched = false;
      if (advisorChanged && stagedAdvisor !== undefined) {
        // omp binds the advisor at process start, so the change is a relaunch.
        await get().setSessionAdvisor(
          tabId,
          stagedAdvisor,
          options?.advisorModel ?? null,
        );
        relaunched = true;
      }

      // A relaunched process must boot before receiving the implementation;
      // plain follow-ups target the current process and keep the synchronous
      // dispatch path that queues behind the accepted plan turn.
      if (relaunched) {
        await m.pollUntilSettled(tabId);
        if (get().rpc[tabId]?.status !== "ready") return;
      }

      // #336 held the dispatch on any unacknowledged compaction. `pending` is
      // now a distinct state: wait for the boundary, then decide (issue #625).
      if (
        context === "compacted" &&
        (await get().compactSession(tabId, { waitForCompletion: true })) !== "acked"
      ) {
        // Compaction never acknowledged: omp is still busy or wedged, and a
        // prompt sent now queues behind it and fails the same way. Hold the
        // dispatch and say what to do instead of stacking banners (#336).
        m.appendItem(tabId, noticeItem(COMPACTION_HELD_NOTICE, "warn"));
        return;
      }
      const rec = findRecord(get().state, tabId);
      const needsBuild =
        effectivePlanEnabled(get(), tabId) ||
        (rec?.bridgeAvailability?.plan !== false && rec?.agentMode === "plan");
      if (needsBuild) {
        await ensureBuildMode(tabId);
      }
      const preciseFailed =
        wantsPreciseMode(options) && !(await get().ensurePreciseMode(tabId));
      if (options?.swarm === true && planImplementationSource !== undefined) {
        if (get().exited[tabId] !== undefined) return;
        const kickoffContext = composeImplementationPrompt({
          lead: "The plan review is complete — decompose and implement the approved plan using this swarm. It is set as this session's reference.",
          plan: null,
          concerns,
          options: { ...options, orchestrate: false, workflowz: false },
        });
        await startPlanSwarm(get, m, tabId, planImplementationSource, kickoffContext, options);
        return;
      }
      const sending = get().sendPrompt(tabId, message, relaunched ? "prompt" : "follow_up");
      void sending.then(async (accepted) => {
        if (!accepted) return;
        if (preciseFailed)
          m.appendItem(tabId, noticeItem(PRECISE_UNAVAILABLE_NOTICE, "warn"));
        // "Run as goal": the create frame lands strictly after the accepted
        // implementation prompt — the prompt never queues behind goal
        // machinery, and the goalOwnsSession watcher gate above sees the goal
        // only once implementation is genuinely running.
        if (options?.goal === true && planImplementationSource !== undefined)
          await armPlanGoal(get, m, tabId, planGoalObjective(planImplementationSource));
      });
    })();
  };

  /**
   * True while omp's goal owns autonomous work (ADR-0046): any goal omp reports
   * that is not complete — active, paused, or budget-limited. ADR-0019's
   * watchers are bounded auto-prompts; omp's unbounded goal loop must never be
   * restarted, contradicted, or raced by one, which is exactly what a paused or
   * budget-limited goal forbids.
   */
  const goalOwnsSession = (tabId: string): boolean =>
    coreGoalOwnsSession(get().rpc[tabId]?.goal ?? null);

  /**
   * Holds an approve verdict's dispatch for the drafting turn's advisor
   * review. This is the store's whole concern-wait surface: the watcher owns
   * the per-tab timers and the single-source settle/fold, and the store just
   * begins, feeds frames, and cancels on teardown. See lib/plan-concerns.ts
   * for the timing and the card/tool-note dedup.
   */
  const concern = new PlanConcernWatcher({
    getItems: m.effectiveItems,
    onNotice: (tabId, text) => m.appendItem(tabId, noticeItem(text, "info")),
    onDispatch: (tabId, intent, concerns) => {
      // The no-double-dispatch guarantee. concernWatcher.feed settles
      // synchronously inside the frame handler, so by the time
      // advisorReplyWatcher.feed runs on that same frame `isActive` already
      // reads false — this reset is what stops the reply watcher from
      // separately answering the very review this dispatch just folded in.
      advisorReply.reset(tabId);
      stall.reset(tabId);
      dispatchExecutePlan(
        tabId,
        intent.context,
        intent.planText,
        intent.planImplementationSource,
        concerns,
        intent.options,
      );
    },
  });

  const autoPromptAllowed = (
    tabId: string,
  ): { ok: true; tab: RpcTabState } | { ok: false; reason: string } => {
    if (get().handedOffFor[tabId] !== undefined) {
      return { ok: false, reason: "plan-handoff" };
    }
    const tab = get().rpc[tabId];
    if (!tab) return { ok: false, reason: "missing-tab" };
    if (goalOwnsSession(tabId)) return { ok: false, reason: "goal-owned" };
    if (tab.status !== "ready") return { ok: false, reason: `status:${tab.status}` };
    if (get().exited[tabId] !== undefined) return { ok: false, reason: "exited" };
    if (tab.planReview !== null || tab.planDeferred) {
      return { ok: false, reason: "plan-gate" };
    }
    return { ok: true, tab };
  };

  const advisorReply = new AdvisorReplyWatcher({
    getItems: m.effectiveItems,
    canReply: (tabId) => {
      const permission = autoPromptAllowed(tabId);
      if (!permission.ok || !permission.tab.advisorReply) return false;
      return !concern.isActive(tabId);
    },
    onNotice: (tabId, text, level) =>
      m.appendItem(tabId, noticeItem(text, level)),
    onReply: (tabId, message) => {
      void get().sendPrompt(tabId, message, "advisor_reply");
    },
  });

  const stall = new StallContinueWatcher({
    canContinue: (tabId) => {
      const permission = autoPromptAllowed(tabId);
      if (!permission.ok) return false;
      if (get().state?.stallAutoContinue === false) return false;
      return permission.tab.extensionQueue.length === 0;
    },
    onDispatch: (tabId, reason) => {
      void get().sendPrompt(
        tabId,
        reason === "repetition"
          ? STALL_CONTINUE_REPETITION_LEAD
          : STALL_CONTINUE_LEAD,
        "stall_continue",
      );
    },
    onNotice: (tabId, text, level) => m.appendItem(tabId, noticeItem(text, level)),
    onCapChange: (tabId, paused) => backend.reportStallCap(tabId, paused),
  });

  const executePlan = (
    tabId: string,
    context: PlanExecutionContext,
    options?: PlanExecutionOptions,
  ): void => {
    // Fresh execution embeds the plan text and persists the proposal source,
    // so capture both before the gate's answer clears the review pane.
    const tab = get().rpc[tabId];
    const planText = tab?.planText ?? null;
    const review = tab?.planReview?.request;
    const planKey = review?.planFilePath;
    const gateKey = tab?.planReview ? planReviewGateKey(tab.planReview) : undefined;
    // A re-presented review (ADR-0033) answers no turn: no drafting turn ends,
    // so no advisor review is coming and nothing may wait for one.
    const represented = review?.represented === true;
    const planImplementationSource = review
      ? Object.freeze({
          sourceTabId: tabId,
          planTitle: review.title,
          planFilePath: review.planFilePath,
        })
      : null;
    if (!planImplementationSource || review === undefined || gateKey === undefined) return;
    if (review.native === true) {
      // Native approval is self-executing: omp exits plan mode and runs the
      // plan itself. Existing context only; staged model/thinking apply
      // first, then the acknowledged verdict — no dispatch, no advisor hold.
      if (context !== "existing") return;
      void (async () => {
        if (!(await m.applyStagedParams(tabId, options ?? {}))) return;
        const currentReview = get().rpc[tabId]?.planReview;
        if (currentReview === null || currentReview === undefined || planReviewGateKey(currentReview) !== gateKey) {
          return;
        }
        if (await acknowledgePlanReview(tabId, PLAN_EXECUTE)) {
          if (planKey) settlePlanReview(tabId, planKey, "executed", gateKey);
          void m.refreshUsage(tabId);
        }
      })();
      return;
    }
    const html = isHtmlPlanPath(review.planFilePath);
    if (
      html &&
      !(
        tab?.planSourceKey != null &&
        tab.planHtml !== null &&
        tab.planReadiness != null &&
        tab.planReadiness.sourceKey === tab.planSourceKey &&
        tab.planReadiness.status === "ready" &&
        (review.sourceHash === undefined || tab.planReadiness.identity === review.sourceHash)
      )
    ) {
      // The store-side execution guard (§6): pending/failed/unavailable
      // local preparation, or a different source identity, never executes —
      // not even through a non-button caller.
      return;
    }
    // Everything that follows the verdict: settle the history rows, then
    // hold for the drafting turn's advisor review or dispatch directly.
    const proceed = (): void => {
      if (planKey) settlePlanReview(tabId, planKey, "executed", gateKey);
      // The drafting turn's review lands after the verdict, so hold dispatch
      // for it when the user wants the advisor's concerns actioned. Execute
      // only: the execute ToolResult tells the agent to stop and wait, so this
      // turn ends and its review genuinely follows — refine keeps the planner
      // in the same turn and is left immediate. The watcher owns the gate; the
      // store just checks its own advisor config for whether a review is coming.
      const tab = get().rpc[tabId];
      const configured = effectiveAdvisorEnabled(tab?.session.advisorEnabled, tab?.advisorStats, false);
      if ((options?.addressAdvisor ?? true) && configured && !represented) {
        concern.begin(tabId, {
          context,
          planText,
          planImplementationSource,
          options,
        });
        return;
      }
      dispatchExecutePlan(
        tabId,
        context,
        planText,
        planImplementationSource,
        [],
        options,
      );
    };
    // Answer the gate first — omp's agent is blocked on the reply, so every
    // exit from the review pane must land its verdict before any dispatch.
    const executeVerdict =
      options?.linkedReview === true && (context === "fresh" || context === "worktree")
        ? PLAN_EXECUTE_LINKED
        : PLAN_EXECUTE;
    if (html) {
      // HTML: the acknowledged path settles; nothing dispatches unaccepted.
      void (async () => {
        if (await acknowledgePlanReview(tabId, executeVerdict)) proceed();
      })();
      return;
    }
    if (!answerPlanSelect(tabId, executeVerdict)) return;
    proceed();
  };

  type ReviewRequest = NonNullable<RpcTabState["planReview"]>["request"];

  /**
   * Answers the gate with refine (the acknowledged path for HTML, §6; the
   * select reply for markdown), settles the rows, then runs `after`. Refine and
   * the council review share it: the council review is a refine whose
   * follow-up asks the council first.
   */
  const answerRefine = (tabId: string, after: (review: ReviewRequest) => void): void => {
    const gate = get().rpc[tabId]?.planReview;
    if (!gate) return;
    const gateKey = planReviewGateKey(gate);
    const review = gate.request;
    const settled = (): void => {
      settlePlanReview(tabId, review.planFilePath, "refined", gateKey);
      after(review);
    };
    if (review.native === true || isHtmlPlanPath(review.planFilePath)) {
      // Native gates take the acknowledged path like HTML. Refine needs the
      // same gate identity but NOT unchanged disk bytes — the planner
      // re-reads the artifact itself (§6).
      void (async () => {
        if (await acknowledgePlanReview(tabId, "refine")) settled();
      })();
      return;
    }
    if (!answerPlanSelect(tabId, PLAN_REFINE)) return;
    settled();
  };

  const refinePlan = (tabId: string, notes?: PlanRevisionNotes): void => {
    answerRefine(tabId, (review) => {
      const text = notes?.text?.trim() ?? "";
      const images = notes?.images;
      const documents = notes?.documents;
      const annotations = notes?.annotations;
      if (text === "" && !images?.length && !documents?.length && !annotations?.length) return;
      // The planner's current turn continues after the refine verdict; the
      // notes steer it live, and omp appends images after the text block.
      const represented = review.represented === true;
      // A live gate's ToolResult already named the file for the planner. A
      // re-presented one answered no tool call, so the notes must name it.
      const lead = represented ? `Revise the plan at ${review.planFilePath}` : "Revise the plan";
      // Plan annotations lead the wire text (ADR-0077), quoting the plan
      // passages the requested changes are about.
      const body = text
        ? `${lead} to incorporate these requested changes:\n\n${text}`
        : annotations?.length
          ? `${lead} per the annotated passages above.`
          : `${lead} per the attached change notes.`;
      const message = represented ? `${body}\n\nThen propose it again.` : body;
      // Refine notes carry resolved scratch paths, never raw bytes (ADR-0044).
      // Native refine: the turn already ended, upstream waits for the next
      // user message — a follow-up prompt, not a steer.
      void get().sendPrompt(tabId, message, review.native === true ? "follow_up" : "steer", images, documents, { annotations });
    });
  };

  const sendPlanToCouncil = (tabId: string, notes?: PlanRevisionNotes): void => {
    answerRefine(tabId, (review) => {
      const message = councilPlanReviewPrompt(review.planFilePath, {
        text: notes?.text ?? "",
        annotated: (notes?.annotations?.length ?? 0) > 0,
        attached: (notes?.images?.length ?? 0) > 0 || (notes?.documents?.length ?? 0) > 0,
      });
      // Same wire as refine notes: resolved scratch paths, annotations lead (ADR-0044, ADR-0077).
      void get().sendPrompt(tabId, message, review.native === true ? "follow_up" : "steer", notes?.images, notes?.documents, {
        annotations: notes?.annotations,
      });
    });
  };

  const representPlan = async (
    tabId: string,
    planFilePath: string,
    title: string,
  ): Promise<void> => {
    if (findRecord(get().state, tabId)?.bridgeAvailability?.nativePlan === true) return;
    const tab = get().rpc[tabId];
    // omp refuses an extension command mid-stream, and one review at a time is
    // the extension's own rule; the pane disables the action in both cases.
    if (!tab || tab.status !== "ready" || tab.planReview !== null || !m.acceptsCommands(tabId)) return;
    if (tab.plan?.enabled !== true) await get().setPlanMode(tabId, true);
    await m.runCommand(tabId, { type: "prompt", message: planReviewMessage(planFilePath, title) });
  };

  const dismissProposedPlan = async (tabId: string, planFilePath: string): Promise<void> => {
    try {
      await backend.dismissProposedPlan(tabId, planFilePath);
    } catch (err) {
      // An older remote host has no plan:dismiss (ADR-0028: skew surfaces per call).
      const reason = err instanceof Error ? err.message : String(err);
      m.appendItem(tabId, noticeItem(`could not dismiss the plan: ${reason}`, "warn"));
    }
  };

  const deferPlanReview = (tabId: string): void => {
    cancelReviewSwitch(tabId);
    m.patchRpc(tabId, { planDeferred: true });
    get().reconcileLivePlanReview(tabId);
  };

  const dismissPlanReview = async (tabId: string): Promise<void> => {
    const gate = get().rpc[tabId]?.planReview;
    if (!gate) return;
    const gateKey = planReviewGateKey(gate);
    const planKey = gate.request?.planFilePath;
    const settle = (): void => {
      if (planKey) settlePlanReview(tabId, planKey, "dismissed", gateKey);
    };
    if (gate.request !== undefined && (gate.request.native === true || isHtmlPlanPath(gate.request.planFilePath))) {
      // HTML and native: only main's accepted answer settles the gate (§6).
      // Dismiss needs the gate identity but NOT unchanged disk bytes (issue #1012).
      // Native dismiss translates to a cancelled response in main.
      try {
        const frameId = strField(gate.frame, "id") ?? "";
        const result = await backend.answerPlanReview(tabId, frameId, "dismiss", null);
        if (result.status !== "accepted") {
          // stale / source-changed: the record wins via reconcilePlanGates;
          // unavailable / channel skew says so once, per ADR-0028 per-call skew.
          if (result.status === "rejected" && result.reason === "unavailable")
            m.appendItem(tabId, noticeItem("could not dismiss the plan: no live session", "warn"));
          return;
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        m.appendItem(tabId, noticeItem(`could not dismiss the plan: ${reason}`, "warn"));
        return;
      }
      settle();
      return;
    }
    // Markdown keeps its un-gated semantics: the verdict rides the select reply.
    if (!answerPlanSelect(tabId, PLAN_DISMISS)) return;
    settle();
  };

  const showPlanReview = (tabId: string): void => {
    m.patchRpc(tabId, { planDeferred: false });
    get().reconcileLivePlanReview(tabId);
  };

  const loadPlanText = async (
    tabId: string,
    absPath: string | null,
    itemId?: string,
  ): Promise<void> => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    const runtime = m.runtime(tabId);
    const wanted = tab.planReview;
    const gateKey = wanted === null ? null : planReviewGateKey(wanted);
    const sequence = (runtime.planReadSequence ?? 0) + 1;
    m.patchRuntime(tabId, { planReadSequence: sequence });
    const current = (): boolean => {
      const review = get().rpc[tabId]?.planReview;
      return peekTabRuntime(tabId) === runtime && runtime.planReadSequence === sequence &&
        gateKey !== null && review != null && review.request.planAbsPath === absPath &&
        planReviewGateKey(review) === gateKey;
    };
    const clearSource = (unavailable = false): void => {
      m.patchRuntime(tabId, { liveReviewTextCache: undefined });
      m.patchRpc(tabId, {
        planText: null,
        planHtml: null,
        planSourceKey: null,
        planReadiness: null,
        planVoice: {
          ready: false,
          busy: false,
          error: unavailable ? "The reviewed plan is not available to live voice." : null,
        },
      });
    };
    if (current()) clearSource();
    if (!absPath) {
      if (current()) {
        clearSource(true);
        get().reconcileLivePlanReview(tabId);
      }
      return;
    }
    try {
      if (wanted !== null && isHtmlPlanPath(wanted.request.planFilePath)) void preloadHtmlPlanReviewText();
      const text = await backend.readPlanFile(tabId, absPath);
      if (current()) {
        // These exact bytes feed both the document and the voice projection.
        m.patchRpc(tabId, {
          planText: text,
          planHtml: isHtmlPlanPath(wanted!.request.planFilePath) ? text : null,
          planSourceKey: text === null ? null : JSON.stringify([gateKey, sequence]),
          planReadiness: null,
          ...(text === null ? { planVoice: {
            ready: false, busy: false, error: "The reviewed plan is not available to live voice.",
          } } : {}),
        });
        get().reconcileLivePlanReview(tabId);
      }
      // An obsolete gate can still enrich its own transcript row, but never
      // the pane or a replacement process's history.
      if (itemId !== undefined && peekTabRuntime(tabId) === runtime) {
        m.patchItems(tabId, (i) =>
          i.kind === "plan" && i.id === itemId ? { ...i, text } : i,
        );
      }
    } catch {
      if (current()) {
        clearSource(true);
        get().reconcileLivePlanReview(tabId);
      }
    }
  };

  const setPlanReadiness = (tabId: string, readiness: PlanReadiness | null): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    if (readiness === null) {
      // A late cleanup from a previous document must not erase a loaded
      // successor's readiness. Installation and retirement clear directly.
      if (tab.planSourceKey !== null) return;
    } else if (tab.planReview === null || tab.planSourceKey === null ||
      readiness.sourceKey !== tab.planSourceKey) {
      return;
    }
    m.patchRpc(tabId, { planReadiness: readiness });
    get().reconcileLivePlanReview(tabId);
  };

  return {
    refreshTranscriptPlanStatus,
    loadTranscriptPlanSources,
    adoptTranscriptPlan,
    invalidateTranscriptPlanSources,
    acceptPlanReview,
    clearPlanReview,
    reconcilePlanGates,
    concern,
    advisorReply,
    stall,
    executePlan,
    refinePlan,
    sendPlanToCouncil,
    deferPlanReview,
    dismissPlanReview,
    showPlanReview,
    loadPlanText,
    representPlan,
    dismissProposedPlan,
    setPlanReadiness,
  };
}
