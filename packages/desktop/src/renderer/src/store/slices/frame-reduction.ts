// Frame reduction domain (decomposed for #295): control/data dispatch,
// agent-event effect execution, throttled roster refreshes, and queue settle.
import {
  parsePlanReviewTitle,
  parsePlanStatus,
  PLAN_STATUS_KEY,
} from "@omp-ui/core/plan";
import { parseAdvisorStats, ADVISOR_STATS_KEY } from "@omp-ui/core/advisor-stats";
import { parseLimits, LIMITS_STATUS_KEY } from "@omp-ui/core/limits";
import { APPROVAL_BRIDGE_STATUS_KEY, parseLiveApprovalMode } from "@omp-ui/core/approval-bridge";
import { parseContextBreakdown, CONTEXT_BREAKDOWN_STATUS_KEY } from "@omp-ui/core/context-breakdown";
import {
  ASYNC_JOBS_STATUS_KEY,
  parseAsyncJobsSnapshot,
} from "@omp-ui/core/async-jobs";
import {
  SESSION_SPEND_STATUS_KEY,
  parseSessionSpendSnapshot,
} from "@omp-ui/core/session-spend";
import { agentFinalMessageAppends } from "@omp-ui/core/live-voice";
import {
  COMPOSER_PREDICTIONS_STATUS_KEY,
  parseComposerPredictionsSnapshot,
} from "@omp-ui/core/composer-predictions";
import {
  STEP_SUMMARIES_STATUS_KEY,
  parseStepSummariesSnapshot,
} from "@omp-ui/core/step-summaries";
import {
  MCP_RUNTIME_STATUS_KEY,
  parseMcpRuntimeStatus,
} from "@omp-ui/core/mcp-status";
import { goalStateFromFrame } from "@omp-ui/core/goal";
import { loopStateFromFrame } from "@omp-ui/core/loop";
import { modelPresetsEqual, modelPresetsStateFromFrame } from "@omp-ui/core/model-presets";
import { VIBE_STATUS_KEY, parseVibeSnapshot } from "@omp-ui/core/vibe";
import { PRECISE_STATUS_KEY, parsePreciseSnapshot } from "@omp-ui/core/precise";
import {
  applyBtwDelta,
  applyBtwRecord,
  parseBtwRecord,
  resolveBtwTurnInject,
} from "@omp-ui/core/side-questions";
import {
  SIDE_COMMANDS_STATUS_KEY,
  SIDE_THINKING_STATUS_KEY,
  parseSideCommandsSnapshot,
  parseSideThinkingSnapshot,
} from "@omp-ui/core/side-commands";
import { COUNCIL_AGENT } from "@omp-ui/core/council";
import { FLEET_WAKE_STATUS_KEY } from "@omp-ui/core/fleet-wake";
import {
  applyLiveEnd,
  applyLiveLevels,
  applyLivePhase,
  applyLiveTranscript,
  appendLiveRecap,
  LIVE_CONNECT_TIMEOUT_MS,
  LIVE_ORPHAN_SETTLE_MS,
  liveOutputSpeaking,
  emptyLiveSnapshot,
  isLiveSessionActive,
  parseLivePhaseFrame,
  parseLiveTranscriptFrame,
} from "@omp-ui/core/live-voice";
import {
  AUTORESEARCH_STATUS_KEY,
  AUTORESEARCH_WIDGET_KEY,
  parseAutoresearchSnapshot,
  parseExperimentProposalTitle,
} from "@omp-ui/core/autoresearch";
import {
  CAPABILITIES_STATUS_KEY,
  parseCapabilitySnapshot,
} from "@omp-ui/core/capabilities";
import { normalizeControlFrame } from "@omp-ui/core/rpc/control-frames";
import {
  hostToolErrorResult,
  hostUriErrorResult,
  parseHostToolCall,
  parseHostUriRequest,
} from "@omp-ui/core/host-bridge";
import { backend } from "../../backend";
import {
  extensionCancelResponse,
  routeExtensionRequest,
} from "../../lib/extension-router";
import { parseApprovalPrompt } from "@omp-ui/core/approval";
import { parseNativePlanApproval } from "@omp-ui/core/native-plan";
import { arrField, boolField, field, strField } from "../../lib/fields";
import {
  parseCommandList,
  parseModelInfo,
  parseQueuedMessages,
  parseSessionRuntime,
  parseSessionStats,
  parseTodoPhases,
} from "../../lib/rpc-types";
import { reduceSubagentFrame, SUBAGENT_BUFFER_CAP, subagentKey } from "../../lib/subagent-events";
import { noteSubagentLifecycle } from "../../lib/subagent-roster";
import { isCouncilTaskItem } from "../../lib/council-waves";
import { ensureSpawnChanges } from "../../lib/subagent-changes";
import {
  isActivePlanReviewSession,
  isActiveSwarmSession,
  isLinkedPlanPlanner,
  isRoutineRun,
  isSwarmWorker,
} from "../../lib/sidebar-sessions";
import {
  markerItem,
  noticeItem,
  planProposalItem,
  settleRunningItems,
  type CommandItem,
  type RenderItem,
} from "../../lib/transcript";
import { deferUsageRefresh, isTabPainting, peekTabRuntime, respData, type GetState, type StoreMachinery, type Watchers } from "./shared";
import { firstAssistantText, unreadRaisePredicate } from "./unread";
import {
  armLiveTimer,
  cancelLiveTimer,
  liveVoiceGeneration,
  planReviewGateKey,
} from "./live-switch";
import {
  isStreamStallEnd,
  reduceAgentEvent,
  type AgentEventEffect,
} from "./reduce-agent-event";
import { acceptAsyncJobsSnapshot } from "./async-jobs";
import { isNewerSnapshot } from "../snapshot-acceptance";
import {
  acceptAutoresearchSnapshot,
  acceptCapabilitySnapshot,
  acceptPlanStatus,
  acceptPreciseSnapshot,
  acceptVibeSnapshot,
  disposeTabRuntime,
  noteCapabilitiesSessionChange,
  rpcCommandMachinery,
} from "./rpc-command";
import { acceptSideCommandsSnapshot } from "./side-questions";
import { findOwner, findRecord, sessionCwd } from "./view";
import type { UiStore } from "../types";

export type FrameReductionSlice = Pick<
  UiStore,
  "handleRpcFrame" | "setTabPainting" | "appendNotice" | "reportLiveLevels"
>;

/**
 * Per-item ceiling for accumulated command_output text. Unbounded growth is
 * the exact reason issue #43 deleted the drawer's output pane; a bounded
 * per-item buffer is not that.
 */
const COMMAND_OUTPUT_CAP = 64 * 1024;

export { USAGE_REFRESH_MS } from "./reduce-agent-event";
export const COMPACTION_USAGE_RETRY_MS = 100;
export const COMPACTION_USAGE_MAX_ATTEMPTS = 6;
/**
 * One-shot delayed get_state after a turn ends with a nonzero queue count.
 * omp reclaims parked advice and flushes deferred messages on settle, which
 * can land just after agent_end; and every get_state path swallows failure,
 * so a lost end-of-turn refresh otherwise freezes the last count forever
 * (issue #181). One shot only: a count that survives the re-fetch is genuinely
 * parked, and the composer now says so — polling forever would just churn.
 */
export const QUEUE_SETTLE_REFRESH_MS = 1500;
const queueSettleTimers = new Map<string, number>();
/**
 * The in-flight queue-count re-read per tab (issue #1003); `true` once another
 * stale-count queue_update landed mid-read, which earns one trailing read.
 */
const queueCountReads = new Map<string, boolean>();

/**
 * Heartbeat-driven roster refresh (issue #62): every subagent_* frame wants a
 * roster read, but heartbeats arrive many times a second. Trailing throttle
 * to one quiet get_subagents round-trip per window, with in-flight
 * coalescing — a frame landing mid-request just schedules the trailing call,
 * so the final roster always lands. The Agents pane's manual refresh button
 * bypasses this entirely (it calls refreshSubagents directly).
 */
const SUBAGENT_REFRESH_MS = 500;
interface SubagentRefresh {
  last: number;
  inFlight: boolean;
  pending: boolean;
  timer: number | undefined;
}
const subagentRefresh = new Map<string, SubagentRefresh>();
/** Shared empty buffer so identity comparison detects "no items yet". */
const EMPTY_BUFFER: RenderItem[] = [];

/** setStatus/setWidget/setTitle carry their text under different keys. */
function extensionStatusEntry(
  frame: object,
): { key: string; text: string | undefined } | null {
  const method = strField(frame, "method");
  const id = strField(frame, "id") ?? "";
  if (method === "setWidget") {
    const lines = arrField(frame, "widgetLines").filter(
      (l): l is string => typeof l === "string",
    );
    return {
      key: strField(frame, "widgetKey") ?? id,
      // `widgetLines: undefined` is the protocol's "clear this widget".
      text:
        field(frame, "widgetLines") === undefined
          ? undefined
          : lines.join("\n"),
    };
  }
  if (method === "setStatus") {
    return {
      key: strField(frame, "statusKey") ?? id,
      text: strField(frame, "statusText"),
    };
  }
  if (method === "setTitle") {
    return {
      key: strField(frame, "widgetKey") ?? id,
      text: strField(frame, "title"),
    };
  }
  return null;
}

export function createFrameReductionSlice(
  get: GetState,
  m: StoreMachinery,
  deps: Watchers,
): FrameReductionSlice {
  // The bodies moved from the root closure keep their original names.
  const {
    concern: concernWatcher,
    advisorReply: advisorReplyWatcher,
    stall: stallContinueWatcher,
  } = deps;
  const statusKeyHandlers: Record<string, (tabId: string, text: string | undefined) => void> = {
    // The acknowledgement belongs to main; claim the key so it skips the generic extension route.
    [FLEET_WAKE_STATUS_KEY]: () => {},
    [ADVISOR_STATS_KEY]: (tabId, text) => {
      m.patchRpc(tabId, { advisorStats: parseAdvisorStats(text) });
    },
    [LIMITS_STATUS_KEY]: (tabId, text) => {
      m.patchRpc(tabId, { limits: parseLimits(text) });
    },
    [APPROVAL_BRIDGE_STATUS_KEY]: (tabId, text) => {
      m.patchRpc(tabId, { liveApprovalMode: parseLiveApprovalMode(text) });
    },
    [CONTEXT_BREAKDOWN_STATUS_KEY]: (tabId, text) => {
      m.patchRpc(tabId, { contextBreakdown: parseContextBreakdown(text) });
    },
    [ASYNC_JOBS_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseAsyncJobsSnapshot(text);
      if (snapshot !== null) acceptAsyncJobsSnapshot(tabId, snapshot, get, m);
    },
    [SESSION_SPEND_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseSessionSpendSnapshot(text);
      const tab = get().rpc[tabId];
      if (snapshot === null || tab === undefined) return;
      if (isNewerSnapshot(tab.sessionSpend, snapshot)) m.patchRpc(tabId, { sessionSpend: snapshot });
    },
    [COMPOSER_PREDICTIONS_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseComposerPredictionsSnapshot(text);
      const tab = get().rpc[tabId];
      if (snapshot === null || tab === undefined) return;
      if (isNewerSnapshot(tab.composerPredictions, snapshot))
        m.patchRpc(tabId, { composerPredictions: snapshot });
    },
    [STEP_SUMMARIES_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseStepSummariesSnapshot(text);
      const tab = get().rpc[tabId];
      if (snapshot === null || tab === undefined) return;
      if (isNewerSnapshot(tab.stepSummaries, snapshot))
        m.patchRpc(tabId, { stepSummaries: snapshot });
    },
    [MCP_RUNTIME_STATUS_KEY]: (tabId, text) => {
      const mcpStatus = parseMcpRuntimeStatus(text);
      const tab = get().rpc[tabId];
      if (mcpStatus === null || tab === undefined) return;
      const observed = new Set(
        (tab.mcpStatus?.failedServers ?? []).map(
          (failure) => `${failure.kind}\u0000${failure.serverName}`,
        ),
      );
      for (const failure of mcpStatus.failedServers) {
        const key = `${failure.kind}\u0000${failure.serverName}`;
        if (observed.has(key)) continue;
        observed.add(key);
        const notice = failure.kind === "auth"
          ? `MCP server “${failure.serverName}” failed authentication and is absent from this live session. Open the MCP manager, authenticate through omp’s TUI, then reload MCP in this session.`
          : `MCP server “${failure.serverName}” failed to connect and is absent from this live session. Open the MCP manager to inspect its configuration, then reload MCP in this session.`;
        m.appendItem(tabId, noticeItem(notice, "warn"));
      }
      m.patchRpc(tabId, { mcpStatus });
    },
    [AUTORESEARCH_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseAutoresearchSnapshot(text);
      if (snapshot !== null) acceptAutoresearchSnapshot(tabId, snapshot, get, m);
    },
    [VIBE_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseVibeSnapshot(text);
      if (snapshot !== null) acceptVibeSnapshot(tabId, snapshot, get, m);
    },
    [PRECISE_STATUS_KEY]: (tabId, text) => {
      const snapshot = parsePreciseSnapshot(text);
      if (snapshot !== null) acceptPreciseSnapshot(tabId, snapshot, get, m);
    },
    [SIDE_COMMANDS_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseSideCommandsSnapshot(text);
      if (snapshot !== null) acceptSideCommandsSnapshot(tabId, snapshot, get, m);
    },
    [SIDE_THINKING_STATUS_KEY]: (tabId, text) => {
      // Claim this key even when malformed so raw status JSON never leaks to HUD/logs (#2037).
      const snapshot = parseSideThinkingSnapshot(text);
      if (snapshot === null) return;
      const tab = get().rpc[tabId];
      if (!tab) return;
      if (tab.session.sessionId !== null && snapshot.sessionId !== tab.session.sessionId) return;
      const active = tab.sideQuestions?.active;
      const isRunningMatch =
        active !== null &&
        active !== undefined &&
        active.topicId === snapshot.recordId;
      const prevMap = tab.sideThinking ?? {};
      const prev = prevMap[snapshot.recordId];
      if (!isRunningMatch && prev === undefined) return;
      if (
        prev !== undefined &&
        (snapshot.turnSerial < prev.turnSerial ||
          (snapshot.turnSerial === prev.turnSerial && snapshot.seq < prev.seq))
      ) {
        return;
      }
      const nextMap: NonNullable<typeof tab.sideThinking> = {
        ...prevMap,
        [snapshot.recordId]: {
          sessionId: snapshot.sessionId,
          turnSerial: snapshot.turnSerial,
          seq: snapshot.seq,
          text: snapshot.text,
          expanded: snapshot.expanded,
          truncated: snapshot.truncated,
        },
      };
      const keys = Object.keys(nextMap);
      const MAX_SIDE_THINKING_ENTRIES = 16;
      if (keys.length > MAX_SIDE_THINKING_ENTRIES) {
        for (const oldKey of keys.slice(0, keys.length - MAX_SIDE_THINKING_ENTRIES)) {
          if (oldKey !== snapshot.recordId) delete nextMap[oldKey];
        }
      }
      m.patchRpc(tabId, { sideThinking: nextMap });
    },
    [CAPABILITIES_STATUS_KEY]: (tabId, text) => {
      const snapshot = parseCapabilitySnapshot(text);
      if (snapshot !== null) acceptCapabilitySnapshot(tabId, snapshot, get, m);
    },
  };


  /** Trailing-throttled roster refresh for the subagent_* heartbeat path. */
  const pulseSubagents = (tabId: string): void => {
    let st = subagentRefresh.get(tabId);
    if (!st) {
      st = { last: 0, inFlight: false, pending: false, timer: undefined };
      subagentRefresh.set(tabId, st);
    }
    const state = st;
    const fire = (): void => {
      state.inFlight = true;
      state.last = Date.now();
      void get()
        .refreshSubagents(tabId)
        .finally(() => {
          state.inFlight = false;
          if (state.pending) {
            state.pending = false;
            pulseSubagents(tabId);
          }
        });
    };
    if (state.inFlight) {
      state.pending = true;
      return;
    }
    const wait = state.last + SUBAGENT_REFRESH_MS - Date.now();
    if (wait <= 0) {
      fire();
      return;
    }
    // A scheduled trailing call already covers this frame.
    state.timer ??= window.setTimeout(() => {
      state.timer = undefined;
      fire();
    }, wait);
  };

  const refreshCompactionUsage = (tabId: string, tokensBefore: number): void => {
    const generation = m.bumpCompactionUsageGeneration(tabId);

    const isCurrent = (): boolean =>
      get().rpc[tabId] !== undefined &&
      m.runtime(tabId).compactionUsageGeneration === generation;
    const finish = (): void => {
      if (m.runtime(tabId).compactionUsageGeneration === generation)
        m.patchRuntime(tabId, { compactionUsageGeneration: undefined });
    };

    void get()
      .rpcCommand(tabId, { type: "get_session_stats" }, { quiet: true })
      .then((resp) => {
        if (isCurrent())
          m.patchRpc(tabId, { stats: parseSessionStats(respData(resp)) });
      })
      .catch(() => {});

    const attempt = (attempts: number): void => {
      if (!isCurrent()) return;
      void get()
        .rpcCommand(tabId, { type: "get_state" }, { quiet: true })
        .then((resp) => {
          if (!isCurrent()) return;
          const tab = get().rpc[tabId];
          const payload = respData(resp);
          const session =
            tab && payload !== null && typeof payload === "object"
              ? parseSessionRuntime(payload, tab.session)
              : null;
          const tokens = session?.contextUsage?.tokens;
          if (
            typeof tokens === "number" &&
            Number.isFinite(tokens) &&
            tokens < tokensBefore
          ) {
            if (!isCurrent()) return;
            m.applyRpcState(tabId, resp);
            finish();
            return;
          }
          if (attempts >= COMPACTION_USAGE_MAX_ATTEMPTS) {
            finish();
            return;
          }
          window.setTimeout(
            () => attempt(attempts + 1),
            COMPACTION_USAGE_RETRY_MS,
          );
        })
        .catch(() => {
          if (!isCurrent()) return;
          if (attempts >= COMPACTION_USAGE_MAX_ATTEMPTS) {
            finish();
            return;
          }
          window.setTimeout(
            () => attempt(attempts + 1),
            COMPACTION_USAGE_RETRY_MS,
          );
        });
    };

    attempt(1);
  };

  /**
   * Re-reads omp's queue count (issue #1003). Only get_state carries it, so a
   * queue change no turn boundary follows — editing a parked row emits one
   * queue_update and nothing else — would leave the old count holding the
   * chip (`queueChipCount` shows the larger number) until some later turn.
   * One read in flight plus one trailing read: a change that lands mid-read
   * may postdate the snapshot that read answers with.
   */
  const refreshQueueCount = (tabId: string): void => {
    if (queueCountReads.has(tabId)) {
      queueCountReads.set(tabId, true);
      return;
    }
    queueCountReads.set(tabId, false);
    void get()
      .rpcCommand(tabId, { type: "get_state" }, { quiet: true })
      .then((resp) => m.applyRpcState(tabId, resp))
      .catch(() => {})
      .finally(() => {
        const trailing = queueCountReads.get(tabId) === true;
        queueCountReads.delete(tabId);
        if (trailing) refreshQueueCount(tabId);
      });
  };

  const scheduleQueueSettleRefresh = (tabId: string): void => {
    const tab = get().rpc[tabId];
    if (!tab || tab.status === "running") return;
    if (tab.session.queuedMessageCount <= 0) return;
    const prev = queueSettleTimers.get(tabId);
    if (prev !== undefined) window.clearTimeout(prev);
    queueSettleTimers.set(
      tabId,
      window.setTimeout(() => {
        queueSettleTimers.delete(tabId);
        const current = get().rpc[tabId];
        // A new turn's own agent_end re-arms this; never fire mid-turn.
        if (!current || current.status === "running") return;
        refreshQueueCount(tabId);
      }, QUEUE_SETTLE_REFRESH_MS),
    );
  };

  const runAgentEventEffect = (
    tabId: string,
    effect: AgentEventEffect,
  ): void => {
    switch (effect.type) {
      case "ensure-stream-stall-timer":
        m.ensureStreamStallTimer(tabId);
        return;
      case "refresh-compaction-usage":
        if (effect.tokensBefore === undefined) void m.refreshUsage(tabId);
        else refreshCompactionUsage(tabId, effect.tokensBefore);
        return;
      case "feed-concern-watcher":
        concernWatcher.feed(tabId);
        return;
      case "feed-advisor-reply-watcher":
        advisorReplyWatcher.feed(tabId);
        return;
      case "set-session-model":
        void backend
          .setSessionModel(tabId, effect.model, effect.thinkingLevel)
          .catch(() => {});
        return;
      case "restart-stream-stall-timer":
        m.stopStreamStallTimer(tabId);
        m.ensureStreamStallTimer(tabId);
        return;
      case "clear-queue-settle-timer": {
        const pending = queueSettleTimers.get(tabId);
        if (pending !== undefined) {
          window.clearTimeout(pending);
          queueSettleTimers.delete(tabId);
        }
        return;
      }
      case "settle-slash-command-items":
        m.patchItems(tabId, (item) =>
          item.kind === "command" &&
          item.status === "running" &&
          effect.itemIds.has(item.id)
            ? { ...item, status: "agent" }
            : item,
        );
        return;
      case "refresh-usage": {
        // Phase 1: a non-painting tab's `message_end` cadence (one read per
        // tool hop, capped only by USAGE_REFRESH_MS) collapses to one trailing
        // read per USAGE_DEFERRED_REFRESH_MS window. Deferring entry keeps the
        // effect body whole — the queue-settle scheduling `settleQueue`
        // carries still runs when the deferred read finally fires. A visible
        // tab's cadence is byte-identical to today's.
        if (!isTabPainting(tabId)) {
          deferUsageRefresh(tabId, () => {
            if (effect.settleQueue)
              void m.refreshUsage(tabId, () => scheduleQueueSettleRefresh(tabId));
            else void m.refreshUsage(tabId);
          });
          return;
        }
        if (effect.settleQueue)
          void m.refreshUsage(tabId, () => scheduleQueueSettleRefresh(tabId));
        else void m.refreshUsage(tabId);
        return;
      }
      case "refresh-branch-diff": {
        // Same project resolution the DiffsPane uses (issue #711): the
        // session's checkout cwd under its owning instance's key.
        const rec = findRecord(get().state, tabId);
        const cwd = sessionCwd(rec);
        if (cwd !== undefined)
          get().refreshBranchDiff(cwd, findOwner(get().state, tabId)?.instanceId ?? null);
        return;
      }
      case "collect-spawn-changes": {
        // Spawned-agent edits for the exchange receipt (#1653): one quiet
        // `get_subagent_messages` per uncached spawn id, off the reduction
        // path. Never rejects; a failure leaves today's main-only counts.
        void ensureSpawnChanges(tabId, get, m);
        return;
      }
      case "sync-subagent-subscription":
        m.syncSubagentSubscription(tabId);
        return;
      case "settle-browser-pane-close": {
        // A deferred #530 symmetric close: the agent detached mid-turn and the
        // turn has now ended; if it never re-attached, release the pane.
        const paneView = get().rpc[tabId]?.browserPane;
        if (
          paneView?.open === true &&
          paneView.agentOpened &&
          (paneView.state?.agent ?? "detached") === "detached"
        )
          get().closeBrowserPane(tabId);
        return;
      }
      case "rename-session":
        get().renameSession(tabId);
        return;
      case "refresh-auto-title":
        get().refreshAutoTitle(tabId);
        return;
      case "dispatch-early-title":
        get().dispatchEarlyTitle(tabId);
        return;
      case "arm-delegated-title":
        get().armDelegatedTitle(tabId, effect.prompt);
        return;
      case "fire-deferred-title":
        get().fireDeferredTitle(tabId);
        return;
      case "append-transcript-item":
        m.appendItem(tabId, effect.item);
        return;
      case "trigger-stall-continue":
        if (
          get().rpc[tabId] !== undefined &&
          get().state?.stallAutoContinue !== false
        )
          stallContinueWatcher.trigger(
            tabId,
            effect.repetition === true ? "repetition" : "stall",
          );
        return;
      case "store-live-pending-feedback": {
        // #811: the items settled with the commit; the last non-empty
        // assistant row is omp's visible final answer (its
        // extractVisibleAssistantText equivalent). Empty text skips the
        // store entirely.
        const items = m.effectiveItems(tabId);
        let text = "";
        for (let i = items.length - 1; i >= 0; i--) {
          const item = items[i]!;
          if (item.kind === "assistant" && item.text.trim() !== "") {
            text = item.text;
            break;
          }
        }
        if (text === "") return;
        const rt = m.runtime(tabId);
        m.patchRuntime(tabId, {
          livePendingFeedback: [...rt.livePendingFeedback, text],
          // The orphan: an open call never heard a spoken request for this
          // live-owned turn — refresh-restart once the call settles idle.
          ...(effect.callOpen ? { liveOrphanRestart: true } : {}),
        });
        m.syncLiveVoiceBadge(tabId);
        if (effect.callOpen) scheduleOrphanRestart(tabId);
        return;
      }
      case "speak-live-buffered-answer": {
        const items = m.effectiveItems(tabId);
        let text = "";
        for (let i = items.length - 1; i >= 0; i--) {
          const item = items[i]!;
          if (item.kind === "assistant" && item.text.trim() !== "") {
            text = item.text;
            break;
          }
        }
        if (text === "") return;
        const rt = m.runtime(tabId);
        const peer = rt.livePeer;
        if (peer !== undefined) {
          for (const append of agentFinalMessageAppends(text)) {
            peer.sendContextAppend(append);
          }
        } else {
          m.patchRuntime(tabId, {
            livePendingFeedback: [...rt.livePendingFeedback, text],
          });
          m.syncLiveVoiceBadge(tabId);
        }
        return;
      }
      case "settle-aside-cards":
        void get().settleAsideCardsOnRunEnd(tabId);
        return;
      case "note-main-turn-end-for-asides":
        get().noteMainTurnEndForAsides(tabId, {
          hasToolCalls: effect.hasToolCalls,
          hasText: effect.hasText,
          aborted: effect.aborted,
        });
        return;
      default: {
        const exhaustive: never = effect;
        void exhaustive;
      }
    }
  };

  const runAgentEventEffects = (
    tabId: string,
    effects: AgentEventEffect[],
    phase: AgentEventEffect["phase"],
  ): void => {
    for (const effect of effects)
      if (effect.phase === phase) runAgentEventEffect(tabId, effect);
  };

  /** Orphan answers share the work/visibility/review switch. Clear before
   * scheduling so a failed refresh never loops on listening frames. */
  const restartLiveCall = (tabId: string): void => {
    m.patchRuntime(tabId, { liveOrphanRestart: false });
    void get().switchLiveVoice(tabId, { mode: "wake" });
  };

  /** Hold-to-talk resting state: open, mic closed, not held, not speaking. */
  const liveCallIdle = (tabId: string): boolean => {
    const live = get().rpc[tabId]?.live;
    const rt = peekTabRuntime(tabId);
    return rt !== undefined && live != null && !live.ended && live.phase === "muted" &&
      rt.liveTalking !== true && !liveOutputSpeaking(live);
  };

  /** Orphan refresh-restart (#811), re-triggered for hold-to-talk: an idle
   *  frame (re)arms the settle deadline, a non-idle frame cancels it. */
  const scheduleOrphanRestart = (tabId: string): void => {
    const rt = peekTabRuntime(tabId);
    if (rt?.liveOrphanRestart !== true || rt.liveVoiceOwner !== true || rt.liveArmed !== true) return;
    if (!liveCallIdle(tabId)) {
      cancelLiveTimer(tabId, "orphan");
      return;
    }
    const generation = liveVoiceGeneration(tabId);
    armLiveTimer(tabId, "orphan", LIVE_ORPHAN_SETTLE_MS, () => {
      const now = peekTabRuntime(tabId);
      if (liveVoiceGeneration(tabId) !== generation || now?.liveOrphanRestart !== true ||
        now.liveVoiceOwner !== true || now.liveArmed !== true || !liveCallIdle(tabId)) return;
      restartLiveCall(tabId);
    });
  };

  const handleRpcFrame = (tabId: string, frame: object): void => {
    // Needs-attention raise (issue #1037), before any dispatch: an assistant
    // reply landing while this tab is out of view joins the stack. Mid-turn
    // toolUse ends raise too — harmless: the stack's state filter hides
    // working sessions, and the final message_end re-stamps the mark.
    if ("type" in frame && frame.type === "message_end") {
      const message = "message" in frame ? frame.message : undefined;
      if (
        typeof message === "object" &&
        message !== null &&
        "role" in message &&
        message.role === "assistant" &&
        unreadRaisePredicate(tabId, get().activeTabId)
      ) {
        const record = findRecord(get().state, tabId);
        // Routine runs and swarm sessions raise no routine-reply marks
        // (ADR-0100, ADR-0103): a coordinator's intermediate replies land
        // constantly while members work; only the swarm slice's transition
        // marks (completed/paused/quota-pause) are worth the stack.
        if (
          record === undefined ||
          (!isRoutineRun(record) &&
            !isSwarmWorker(record) &&
            !isActiveSwarmSession(get().state, record) &&
            !isLinkedPlanPlanner(record) &&
            !isActivePlanReviewSession(get().state, record))
        ) {
          const content = "content" in message ? message.content : undefined;
          get().markUnread(tabId, firstAssistantText(content));
        }
      }
    }

      const type = "type" in frame ? frame.type : undefined;
      // Control frames (the grammar core's normalizeControlFrame owns: the
      // command response, ready, the extension request/response, the rpc
      // error) dispatch exhaustively here; everything below is an
      // agent-event/data frame whose fields stay `unknown` to the per-domain
      // parsers.
      const control = normalizeControlFrame(frame);
      // ready can beat the spawn IPC response that inserts the renderer tab.
      // bootRpcTab creates its own runtime slot, so it bypasses the ordinary
      // unknown-tab guard.
      if (control?.kind === "ready") {
        // The process's bash exclude capability is this frame's evidence
        // (issue #1200): stamp it on the runtime before boot — `m.runtime`
        // creates the slot when ready beats it — and bootRpcTab carries the
        // value across its own dispose/recreate, so a command dispatched
        // after boot sees exactly what this omp advertises.
        m.runtime(tabId).supportsBashExcludeFromContext =
          control.frame.supportsBashExcludeFromContext === true;
        void get().bootRpcTab(tabId, { fromReady: true });
        return;
      }
      const tab = get().rpc[tabId];
      if (!tab) return;
      const runtime = m.runtime(tabId);
      // Liveness evidence for the late-ack budget: any frame proves the
      // process is alive, even when the command chain is slow (issue #335).
      const observedAt = Date.now();
      m.patchRuntime(tabId, { lastFrameAt: observedAt });
      // omp's goal truth rides three frames (ADR-0046): goal responses, get_state
      // responses, and goal_updated events. One parser for all of them.
      const goalState = goalStateFromFrame(frame);
      if (
        goalState !== undefined &&
        JSON.stringify(goalState) !== JSON.stringify(get().rpc[tabId]?.goal ?? null)
      ) {
        m.patchRpc(tabId, { goal: goalState });
      }
      const loopState = loopStateFromFrame(frame);
      if (
        loopState !== undefined &&
        JSON.stringify(loopState) !== JSON.stringify(get().rpc[tabId]?.loop ?? null)
      ) {
        m.patchRpc(tabId, { loop: loopState });
      }
      const nextModelPresets = modelPresetsStateFromFrame(frame);
      if (
        nextModelPresets !== undefined &&
        !modelPresetsEqual(nextModelPresets, get().rpc[tabId]?.modelPresets ?? null)
      ) {
        m.patchRpc(tabId, { modelPresets: nextModelPresets });
      }
      if (control?.kind === "response") {
        if (typeof control.id === "string") {
          const late = rpcCommandMachinery.settle(
            tabId,
            control.id,
            {
              success: control.success !== false,
              frame: control.frame,
              error: control.error,
            },
            m,
          );
          // A compaction whose ack beat the response budget still completes,
          // and this frame is the only thing that says so (issue #625). Read
          // the record fresh: `tab` above predates every patch in this frame.
          if (late === "compact" && get().rpc[tabId]?.compacting !== undefined)
            m.finishCompaction(tabId, control.success === false ? "failed" : "acked");
        }
        return;
      }
      if (control?.kind === "omp_ui_error") {
        const liveState = findRecord(get().state, tabId)?.live;
        // The process died mid-tool, so no agent_end will settle running
        // cards. Settle the effective items — frames still pending in the
        // batch are part of the transcript up to the failure (issue #187).
        const settledItems = settleRunningItems(m.effectiveItems(tabId), "aborted");
        disposeTabRuntime(tabId, "the session process stopped", deps, m, get().clearReview);
        m.patchRpc(tabId, {
          status: "error",
          failure: {
            message: control.message,
            kind: "process",
            fatal: true,
            sessionStatus: "error",
            ...(liveState !== undefined ? { liveState } : {}),
            ...(control.failedModel !== undefined ? { failedModel: control.failedModel } : {}),
            recovery:
              "The live session process stopped. Resume the session to continue.",
          },
          items: settledItems,
          // Process death is terminal for this run (issue #228).
          streamStallMs: undefined,
          activeTurnKeywords: [],
        });
        return;
      }
      switch (type) {
        case "extension_ui_response":
          return;
        case "rpc_chunk":
          return; // reassembled in main — never expected here
        case "paused_changed": {
          const paused = boolField(frame, "paused");
          if (paused === undefined) return;
          const rt = m.runtime(tabId);
          rt.pausedEventRev = (rt.pausedEventRev ?? 0) + 1;
          m.patchSession(tabId, { paused });
          return;
        }
        case "advisor_reviewing_changed": {
          const name = strField(frame, "name");
          const reviewing = boolField(frame, "reviewing");
          if (!name || reviewing === undefined) return;
          const rt = m.runtime(tabId);
          rt.advisorReviewingEventRev = (rt.advisorReviewingEventRev ?? 0) + 1;
          const currentAdvisors = tab.session.advisors;
          if (currentAdvisors !== null) {
            let changed = false;
            const next = currentAdvisors.map((row) => {
              if (row.name !== name) return row;
              if (row.reviewing === reviewing) return row;
              changed = true;
              return { ...row, reviewing };
            });
            if (changed) m.patchSession(tabId, { advisors: next });
          } else {
            rt.pendingAdvisorReviewing ??= {};
            rt.pendingAdvisorReviewing[name] = reviewing;
            if (!rt.pendingAdvisorReviewingRefresh) {
              rt.pendingAdvisorReviewingRefresh = true;
              void m.refreshUsage(tabId).finally(() => {
                const cur = m.runtime(tabId);
                cur.pendingAdvisorReviewingRefresh = false;
              });
            }
          }
          return;
        }
        case "queue_update": {
          // omp's own queue snapshot (issue #714): render the chip list from
          // it, never from local bookkeeping. The count stays get_state's —
          // it also covers advisor cards and deferred items this list omits.
          const queued = parseQueuedMessages(frame);
          if (queued === null) return;
          m.patchSession(tabId, { queuedMessages: queued });
          // A count above the new list may only be stale (issue #1003):
          // re-read it, or a change no turn boundary follows pins the chip.
          if (tab.session.queuedMessageCount > queued.steering.length + queued.followUp.length)
            refreshQueueCount(tabId);
          return;
        }
        case "session_info_update": {
          const session = parseSessionRuntime(frame, tab.session);
          m.patchRpc(tabId, { session });
          if (tab.session.sessionId !== null && tab.session.sessionId !== session.sessionId) {
            // The warming method described the predecessor's warmer (#1238);
            // the next refresh re-observes it for this session.
            m.patchRpc(tabId, { activeTurnKeywords: [], cacheWarming: null, modelPresets: null, sideThinking: {} });
            m.patchRuntime(tabId, {
              pendingTurnKeywords: [],
              keywordInputBatchStarted: false,
            });
            if (tab.stepSummaries !== null) void get().refreshStepSummaries(tabId);
            void m.refreshUsage(tabId);
          }
          // The live session changed identity in place (`/new`, `/switch`,
          // `/branch`): a roster sampled for the predecessor is someone
          // else's inventory now, so drop it and re-read (issue #374).
          noteCapabilitiesSessionChange(tabId, session.sessionId, get, m);
          return;
        }
        case "config_update": {
          const model = parseModelInfo(field(frame, "model")) ?? tab.model;
          const session = parseSessionRuntime(frame, tab.session);
          m.patchRpc(tabId, { model, session });
          if (tab.session.sessionId !== null && tab.session.sessionId !== session.sessionId) {
            // Same predecessor-warmer rule as session_info_update (#1238).
            m.patchRpc(tabId, { activeTurnKeywords: [], cacheWarming: null, modelPresets: null, sideThinking: {} });
            m.patchRuntime(tabId, {
              pendingTurnKeywords: [],
              keywordInputBatchStarted: false,
            });
            if (tab.stepSummaries !== null) void get().refreshStepSummaries(tabId);
            void m.refreshUsage(tabId);
          }
          noteCapabilitiesSessionChange(tabId, session.sessionId, get, m);
          if (model) {
            // Persist the SELECTOR: under auto the frame's thinkingLevel is a
            // per-turn classification output, and writing it would convert the
            // session from auto to a pinned level.
            void backend
              .setSessionModel(
                tabId,
                `${model.provider}/${model.id}`,
                session.thinkingConfigured === "auto" ? "auto" : session.thinkingLevel,
              )
              .catch(() => {});
          }
          return;
        }
        case "available_commands_update":
          m.patchRpc(tabId, { commands: parseCommandList(frame) });
          // A reload may change the side set; re-arm only an armed bridge (issue #955).
          if (get().rpc[tabId]?.sideCommands != null) void get().refreshSideCommands(tabId);
          return;
        case "subagent_lifecycle":
        case "subagent_progress":
        case "subagent_event": {
          const payload = field(frame, "payload");
          const progress = field(payload, "progress");
          // The agent key is id-first: the display name flips between frame
          // types for one agent, which keyed the old consecutive-only dedupe
          // wrong and flooded the transcript (issue #62).
          const key = subagentKey(frame);
          // subagent_event streams a subagent's own session events ({ id, event })
          // with no agent/status fields; only lifecycle and progress frames carry
          // transitions worth stamping into the main transcript.
          if (type !== "subagent_event") {
            const name =
              strField(payload, "agent") ??
              strField(progress, "agent") ??
              strField(payload, "id") ??
              "subagent";
            const status =
              strField(payload, "status") ?? strField(progress, "status");
            const label = status
              ? `subagent ${name}: ${status}`
              : `subagent ${name}`;
            // Per-agent marker coalescing: a heartbeat repeats its label
            // forever, so only a genuine transition stamps a marker — no
            // matter how several agents' frames interleave. Suppress generic
            // council markers when a live CouncilChamberCard owns the wave.
            const markers = new Map(tab.subagentMarkers);
            if (markers.get(key) !== label) {
              markers.set(key, label);
              m.patchRpc(tabId, { subagentMarkers: markers });
              const suppressCouncilMarker =
                name === COUNCIL_AGENT &&
                m.effectiveItems(tabId).some((item) => isCouncilTaskItem(item));
              if (!suppressCouncilMarker) {
                m.appendItem(tabId, markerItem(label, "copper"));
              }
            }
            if (type === "subagent_lifecycle" && status !== undefined) {
              m.patchRpc(tabId, {
                subagentRuns: noteSubagentLifecycle(tab.subagentRuns, key, status, Date.now()),
              });
            }
          }
          // Per-agent buffer for the subagent view and the Agents pane
          // roster (issue #63). Identity return means the frame added
          // nothing. The viewed agent's buffer renders in the subagent
          // view's full transcript — it must not truncate; the cap bounds
          // retained background buffers.
          const buffers = tab.subagentItems;
          const prev = buffers[key] ?? EMPTY_BUFFER;
          const next = reduceSubagentFrame(
            prev,
            frame,
            tab.selectedSubagent === key ? false : SUBAGENT_BUFFER_CAP,
          );
          if (next !== prev) {
            m.patchRpc(tabId, { subagentItems: { ...buffers, [key]: next } });
          }
          pulseSubagents(tabId);
          return;
        }
        case "extension_error": {
          const text = strField(frame, "error") ?? "extension error";
          m.appendItem(tabId, {
            ...noticeItem(text, "error"),
            source: strField(frame, "extensionPath"),
          });
          return;
        }
        case "command_output": {
          // Attaches to the in-flight slash command's transcript row. omp
          // 17.3.8+ emits this for builtin replies (/computer status,
          // /usage, /context, ...), which is what makes them visible in
          // native sessions; the hard cap means a verbose reply can never
          // regrow the drawer pane issue #43 removed.
          const text = strField(frame, "text") ?? "";
          const running = m.effectiveItems(tabId)
            .filter((i): i is CommandItem => i.kind === "command" && i.status === "running")
            .at(-1);
          if (running === undefined) {
            m.appendItem(tabId, noticeItem(text, "info"));
            return;
          }
          const joined =
            running.output === undefined ? text : `${running.output}\n${text}`;
          const output =
            joined.length <= COMMAND_OUTPUT_CAP
              ? joined
              : `${joined.slice(0, COMMAND_OUTPUT_CAP)}\n… output truncated`;
          m.patchItems(tabId, (i) =>
            i.kind === "command" && i.id === running.id ? { ...i, output } : i,
          );
          return;
        }
        case "extension_ui_request": {
          // The id/method narrowing is normalizeControlFrame's; payload
          // internals (title, statusKey, url) stay unknown into the
          // per-domain parsers below.
          const frameId = control?.kind === "ext_request" ? control.id : undefined;
          const uiMethod = strField(frame, "method");
          if (
            uiMethod === "select" ||
            uiMethod === "confirm" ||
            uiMethod === "input" ||
            uiMethod === "editor" ||
            uiMethod === "ask"
          ) {
            get().retireHeldAside(tabId);
          }
          const review =
            parsePlanReviewTitle(strField(frame, "title")) ?? parseNativePlanApproval(frame);
          if (review) {
            const nextReview = { request: review, frame };
            if (tab.planReview !== null &&
              planReviewGateKey(tab.planReview) === planReviewGateKey(nextReview)) return;
            const planItem = planProposalItem(
              review.title,
              review.planFilePath,
              review.planAbsPath,
            );
            m.appendItem(tabId, planItem);
            get().acceptPlanReview(tabId, nextReview, planItem.id);
            return;
          }
          const proposal = parseExperimentProposalTitle(strField(frame, "title"));
          if (proposal) {
            // The agent is blocked on this select; the New experiment dialog
            // answers it (issue #567). Never the generic queue.
            get().acceptExperimentProposal(tabId, proposal, frame);
            return;
          }
          const approval = parseApprovalPrompt(strField(frame, "title"), field(frame, "options"), {
            approval: field(frame, "approval"),
            toolCallId: strField(frame, "toolCallId"),
            parentToolCallId: strField(frame, "parentToolCallId"),
          });
          if (approval) {
            // The tool runner is blocked on this select; the approval card
            // answers it (issue #681). Never the generic queue.
            get().acceptApprovalPrompt(tabId, approval, frame);
            return;
          }
          if (
            control?.kind === "ext_request" &&
            control.method === "setStatus" &&
            control.frame.statusKey === PLAN_STATUS_KEY
          ) {
            const status = parsePlanStatus(
              typeof control.frame.statusText === "string"
                ? control.frame.statusText
                : undefined,
            );
            if (status !== null) acceptPlanStatus(tabId, status, get, m, true);
            return;
          }
          const entry = extensionStatusEntry(frame);
          if (entry !== null) {
            const handleStatus = statusKeyHandlers[entry.key];
            if (handleStatus !== undefined) {
              handleStatus(tabId, entry.text);
              return;
            }
          }
          if (
            strField(frame, "method") === "setWidget" &&
            strField(frame, "widgetKey") === AUTORESEARCH_WIDGET_KEY
          ) {
            // omp's autoresearch widget is TUI furniture. The snapshot and Lab
            // own its content, but omp still blocks until this reply arrives.
            backend.rpcSend(tabId, extensionCancelResponse(frameId));
            return;
          }
          const action = routeExtensionRequest(frame);
          if (action.action === "dialog") {
            m.patchRpc(tabId, { extensionQueue: [...tab.extensionQueue, frame] });
            return;
          }
          if (action.action === "cancel") {
            // omp settled this dialog on its own — an aborted tool approval or
            // a timed-out ask — and had already dropped its pending request
            // when it emitted the frame (issue #1191). Dismiss whatever the
            // targetId names: a queued dialog, a held approval, a held
            // experiment proposal. Answer nothing and stamp no marker — there
            // is no request left to answer, and the card disappearing is the
            // whole event. A plan-review frame belongs to its gate (main's
            // DialogGateTracker applies the same exclusion), so it is never
            // dismissed here; an unknown targetId is a silent no-op. Main
            // drops the frame from its own tracker on the same edge, so the
            // published `pendingDialogs` and the sidebar's awaiting-answer
            // level converge on "nothing pending".
            const targetId = action.targetId;
            if (targetId !== null) {
              const queue = tab.extensionQueue.filter(
                (q) => strField(q, "id") !== targetId,
              );
              if (queue.length !== tab.extensionQueue.length)
                m.patchRpc(tabId, { extensionQueue: queue });
              if (
                tab.approvalPrompt !== null &&
                strField(tab.approvalPrompt.frame, "id") === targetId
              )
                m.patchRpc(tabId, { approvalPrompt: null });
              if (
                tab.experimentProposal !== null &&
                strField(tab.experimentProposal.frame, "id") === targetId
              )
                m.patchRpc(tabId, { experimentProposal: null });
            }
            return;
          }
          if (action.action === "open-url") {
            const url = strField(frame, "url");
            const id = frameId;
            if (url === undefined || url === "") {
              backend.rpcSend(tabId, extensionCancelResponse(id));
              return;
            }
            // Main's setWindowOpenHandler denies the window and routes through
            // openExternalSafe (https/http/mailto only) — the renderer adds no
            // second policy. Reply immediately: a login flow's callback wait is
            // omp's to time out, never ours to block on the OS browser.
            window.open(url);
            backend.rpcSend(tabId, {
              type: "extension_ui_response",
              id,
              confirmed: true,
            });
            let origin = url;
            try {
              origin = new URL(url).origin;
            } catch {
              // Not parseable as a URL — the marker carries the raw string.
            }
            m.appendItem(tabId, markerItem(`opened browser: ${origin}`));
            return;
          }
          // Every non-dialog method is answered immediately — omp blocks on the
          // reply — but status/widget/title text is recorded first, because it
          // is the extension's actual output, not an interaction to decline.
          if (entry) {
            const extensionStatus = { ...tab.extensionStatus };
            if (entry.text === undefined || entry.text === "")
              delete extensionStatus[entry.key];
            else extensionStatus[entry.key] = entry.text;
            m.patchRpc(tabId, { extensionStatus });
          }
          backend.rpcSend(tabId, extensionCancelResponse(frameId));
          if (!entry) {
            const method =
              control?.kind === "ext_request" && typeof control.method === "string"
                ? control.method
                : "?";
            m.appendItem(tabId, markerItem(`extension ${method} auto-cancelled`));
          }
          return;
        }
        case "prompt_result": {
          // Settles a slash-command row whose response carried no
          // `agentInvoked` (older runtime): the wire id maps back to the item.
          const id = "id" in frame && typeof frame.id === "string" ? frame.id : null;
          const invoked =
            boolField(frame, "agentInvoked") ??
            boolField(field(frame, "data"), "agentInvoked");
          const byRequest = m.runtime(tabId).slashCommandItems;
          const itemId = id !== null ? byRequest?.get(id) : undefined;
          if (byRequest !== undefined && id !== null && itemId !== undefined) {
            byRequest.delete(id);
            m.patchItems(tabId, (i) =>
              i.kind === "command" && i.id === itemId && i.status === "running"
                ? { ...i, status: invoked === true ? "agent" : "done" }
                : i,
            );
          }
          // omp ≥18.13 reports the prompt's outcome (issue #952). A spend-cap
          // stop is already in the transcript as omp's own `cost-gate` error
          // notice, so it only arms the HUD. Any other error outcome carries
          // a message the transcript never shows (AssistantItem drops
          // errorMessage) — unless the stall notice already explained it.
          if (strField(frame, "status") === "error") {
            const error = field(frame, "error");
            const message = strField(error, "message");
            const lastTurn = get().rpc[tabId]?.lastTurn;
            if (strField(error, "code") === "cost_cap") {
              m.patchRpc(tabId, { costCap: { message: message ?? "", at: Date.now() } });
            } else if (
              message !== undefined &&
              message !== "" &&
              !(lastTurn !== undefined && isStreamStallEnd(lastTurn))
            ) {
              const requestId = lastTurn?.requestId;
              const text =
                requestId !== undefined
                  ? `${message.trimEnd().replace(/\.$/, "")}. Provider request id: ${requestId}.`
                  : message;
              m.appendItem(tabId, noticeItem(text, "error"));
            }
          }
          // A prompt that ran no agent (a slash command, the boot's extension
          // arms) says nothing about a turn already in flight: stamping
          // "ready" here erased the running status of a tab that attached
          // mid-turn (#692).
          if (invoked !== false) {
            m.patchRpc(tabId, { status: "ready", activeTurnKeywords: [] });
            m.patchRuntime(tabId, {
              pendingTurnKeywords: [],
              keywordInputBatchStarted: false,
            });
          }
          return;
        }
        case "omp_ui_notice": {
          // Main-process notice frame (issue #248: the stall watchdog's abort
          // report). Appended verbatim, never answered.
          m.appendItem(
            tabId,
            noticeItem(strField(frame, "message") ?? "omp-ui notice", "warn"),
          );
          // A watchdog abort ends the turn with stopReason "aborted", which
          // isStreamStallEnd can never classify — the tagged notice is what
          // feeds auto-continue instead (issue #254).
          if (strField(frame, "reason") === "stall-abort")
            m.patchRpc(tabId, { stallAbortPending: true });
          return;
        }
        case "host_tool_call":
        case "host_uri_request": {
          // Fallback only: the main process owns host traffic on every
          // rpc-ui tab it spawned, and its rpcSend fence consumes this
          // answer when main already did (#688). Reaching the child means
          // nobody answered — so answer an error, never hang the agent.
          const toolCall = parseHostToolCall(frame);
          if (toolCall !== null) {
            backend.rpcSend(
              tabId,
              hostToolErrorResult(toolCall.id, "omp-ui could not answer this host tool call"),
            );
            return;
          }
          const uriRequest = parseHostUriRequest(frame);
          if (uriRequest !== null) {
            backend.rpcSend(
              tabId,
              hostUriErrorResult(uriRequest.id, "omp-ui could not answer this URI request"),
            );
          }
          return;
        }
        case "host_tool_cancel":
        case "host_uri_cancel":
          // omp stopped waiting for the request it cancelled; settle silently —
          // this frame type is host traffic, never an agent event.
          return;
        case "goal_updated":
        case "loop_updated":
          // State intake ran above; the HUD chip is the surface, not a marker.
          return;
        case "todo_updated": {
          const rawPhases = field(frame, "phases") ?? field(frame, "todoPhases");
          if (Array.isArray(rawPhases)) {
            m.patchRpc(tabId, { todos: parseTodoPhases(rawPhases) });
          }
          return;
        }
        case "btw_record": {
          // Side-question state intake (issue #775): the full record on each
          // lifecycle change; last-per-id wins, healing any dropped delta.
          // On omp ≥ 19.4.3 (issue #1578), a completed turn asked with
          // `inject: true` also carries the server-parsed steering prompt in
          // a top-level `inject` string field.
          // These frames never become transcript rows — return before the
          // agent-event reducer, the goal_updated precedent.
          const record = parseBtwRecord(
            JSON.stringify(field(frame, "record") ?? null),
          );
          const inject = strField(frame, "inject");
          if (record !== null) {
            const nextSide = applyBtwRecord(tab.sideQuestions, record, inject);
            const topic = nextSide.topics.find((t) => t.id === record.id);
            const latestTurnIndex = topic ? topic.turns.length - 1 : 0;
            const latestTurn = topic?.turns[latestTurnIndex];
            const currentCards = tab.asideCards;
            let nextCards = currentCards;
            let autoInject: { cardId: string; turnKey: string; text: string } | null = null;
            if (currentCards !== undefined && currentCards.length > 0 && latestTurn !== undefined) {
              const targetIdx = currentCards.findIndex(
                (c) =>
                  (c.recordId === record.id && c.turnIndex === latestTurnIndex) ||
                  (c.recordId === null && c.status === "running"),
              );
              if (targetIdx !== -1) {
                const card = currentCards[targetIdx]!;
                const nextStatus =
                  latestTurn.status === "interrupted" ? "cancelled" : latestTurn.status;
                const resolvedInject = resolveBtwTurnInject(latestTurn) ?? null;
                let nextDelivery = card.delivery;
                if (
                  nextStatus === "complete" &&
                  resolvedInject !== null &&
                  card.delivery === "pending" &&
                  card.handBack === undefined
                ) {
                  nextDelivery = "sending";
                  autoInject = {
                    cardId: card.id,
                    turnKey: `${record.id}:${latestTurnIndex}`,
                    text: resolvedInject,
                  };
                }
                nextCards = currentCards.map((c, idx) => {
                  if (idx !== targetIdx) return c;
                  const effectiveStatus = c.handBack !== undefined ? c.status : nextStatus;
                  const settledAtMs =
                    c.settledAtMs !== null
                      ? c.settledAtMs
                      : effectiveStatus !== "running"
                        ? Date.now()
                        : null;
                  return {
                    ...c,
                    recordId: record.id,
                    turnIndex: latestTurnIndex,
                    answer: latestTurn.answer,
                    status: effectiveStatus,
                    injectText: resolvedInject ?? c.injectText,
                    delivery: nextDelivery,
                    settledAtMs,
                    ...(latestTurn.error !== undefined ? { error: latestTurn.error } : {}),
                  };
                });
              }
            }
            let nextSideThinking = tab.sideThinking;
            if (
              nextSideThinking !== undefined &&
              Object.hasOwn(nextSideThinking, record.id) &&
              (latestTurn?.status === "interrupted" || latestTurn?.status === "error")
            ) {
              const { [record.id]: _dropped, ...rest } = nextSideThinking;
              nextSideThinking = rest;
            }
            m.patchRpc(tabId, {
              sideQuestions: nextSide,
              ...(nextCards !== currentCards ? { asideCards: nextCards } : {}),
              ...(nextSideThinking !== tab.sideThinking ? { sideThinking: nextSideThinking } : {}),
            });
            if (autoInject !== null) {
              const { cardId, turnKey, text } = autoInject;
              void get()
                .injectSideQuestion(tabId, turnKey, text)
                .then((ok) => {
                  const latest = get().rpc[tabId]?.asideCards;
                  if (latest === undefined) return;
                  m.patchRpc(tabId, {
                    asideCards: latest.map((c) =>
                      c.id === cardId ? { ...c, delivery: ok ? "sent" : "failed" } : c,
                    ),
                  });
                });
            }
          }
          return;
        }
        case "btw_delta": {
          // Appends to the running topic's latest answer; a delta for an
          // unknown id (pane opened mid-run) drops — the mount refresh heals.
          const recordId = strField(frame, "recordId");
          const delta = strField(frame, "delta");
          if (recordId !== undefined && delta !== undefined) {
            const currentCards = tab.asideCards;
            let targetIdx = -1;
            if (currentCards !== undefined && currentCards.length > 0) {
              targetIdx = currentCards.findIndex(
                (c) => c.recordId === recordId && c.status === "running",
              );
              if (targetIdx === -1) {
                targetIdx = currentCards.findIndex(
                  (c) => c.recordId === null && c.status === "running",
                );
              }
            }
            const nextCards =
              targetIdx !== -1 && currentCards !== undefined
                ? currentCards.map((c, idx) =>
                    idx === targetIdx ? { ...c, recordId, answer: c.answer + delta } : c,
                  )
                : currentCards;
            m.patchRpc(tabId, {
              sideQuestions: applyBtwDelta(tab.sideQuestions, recordId, delta),
              ...(nextCards !== currentCards ? { asideCards: nextCards } : {}),
            });
          }
          return;
        }
        case "live_phase": {
          // Live voice state intake (issue #778): the same snapshot-slice
          // pattern as the btw frames above — tolerant parse, patchRpc,
          // return before the agent-event reducer so no transcript rows
          // appear. omp owns the phase machine; an unknown phase value keeps
          // the previous one.
          const phase = parseLivePhaseFrame(frame);
          if (phase !== null) {
            const live = phase === "connecting" && runtime.liveStartInFlight !== undefined
              ? emptyLiveSnapshot() : tab.live ?? emptyLiveSnapshot();
            m.patchRpc(tabId, { live: applyLivePhase(live, phase) });
            // Connecting watchdog (#827): a connecting phase is the one
            // wait contractually bounded — a handshake, not user silence.
            // Any other phase (or a live_end below) disarms it.
            if (phase === "connecting") {
              const connectGen = liveVoiceGeneration(tabId);
              armLiveTimer(tabId, "connect", LIVE_CONNECT_TIMEOUT_MS, () => {
                if (liveVoiceGeneration(tabId) !== connectGen) return;
                get().abandonStalledLiveConnect(tabId);
              });
            } else {
              cancelLiveTimer(tabId, "connect");
            }
            get().reconcileLivePlanReview(tabId);
            // never mid-speech, mid-hold, or mid-work: only a settled idle call restarts
            scheduleOrphanRestart(tabId);
          }
          return;
        }
        case "live_transcript": {
          // Replaces the entry with the same (role, turn); never appended to
          // the transcript, whose unknown-type path would drop the frames.
          const turn = parseLiveTranscriptFrame(frame);
          if (turn !== null) {
            const live = tab.live ?? emptyLiveSnapshot();
            m.patchRpc(tabId, { live: applyLiveTranscript(live, turn) });
            // #817: persist finals as they arrive — the fold-on-park recap
            // is the model's capped context, not the display record; disk
            // is the only copy that survives a park, a restart, or a quit.
            // Fire-and-forget: the snapshot already rendered the text.
            if (turn.final && live.connectionId !== null) {
              void get().appendLiveHistory(tabId, live.connectionId, turn);
            }
            // ADR-0109: premature turn-split indicator on the raw WebRTC path —
            // a final user turn arriving while the user is still holding talk
            // means server VAD split the turn mid-hold.
            if (turn.role === "user" && turn.final) {
              const liveRt = m.runtime(tabId);
              if (
                liveRt.liveTalking === true &&
                liveRt.liveBufferedCapture === undefined &&
                liveRt.liveTurnSplit !== true
              ) {
                m.patchRuntime(tabId, { liveTurnSplit: true });
                m.syncLiveVoiceBadge(tabId);
              }
            }
            // pending answers; the call's first final assistant transcript
            // proves the model got its turn — clear exactly that prefix
            // (#811, AC 4: never on tab selection; later arrivals stay
            // pending, which is the orphan pipeline).
            if (turn.role === "assistant" && turn.final) {
              const liveRt = m.runtime(tabId);
              const n = liveRt.livePendingIncluded ?? 0;
              if (n > 0 && liveRt.livePendingFeedback.length > 0) {
                m.patchRuntime(tabId, {
                  livePendingFeedback: liveRt.livePendingFeedback.slice(n),
                  livePendingIncluded: undefined,
                });
                m.syncLiveVoiceBadge(tabId);
              }
            }
          }
          return;
        }
        case "live_end": {
          // Sent exactly once per session; the strip's dismiss and the
          // control's idle state read `ended`.
          const live = tab.live ?? emptyLiveSnapshot();
          m.patchRpc(tabId, {
            live: applyLiveEnd(live, strField(frame, "error") ?? null),
          });
          cancelLiveTimer(tabId, "connect");
          cancelLiveTimer(tabId, "talkTail");
          cancelLiveTimer(tabId, "orphan");
          // omp's half is gone; the renderer's mic and speaker go with it.
          const endedPeer = m.runtime(tabId).livePeer;
          if (endedPeer !== undefined) {
            m.patchRuntime(tabId, { livePeer: undefined });
            endedPeer.close();
          }
          const endRt = m.runtime(tabId);
          if (endRt.liveBufferedCapture !== undefined) {
            endRt.liveBufferedCapture.cancelled = true;
            endRt.liveBufferedCapture.handle?.cancel();
          }
          if (
            endRt.liveTalking === true ||
            endRt.liveTalkLocked === true ||
            endRt.liveBufferedCapture !== undefined ||
            endRt.liveBufferedTranscribing === true ||
            endRt.liveTurnSplit === true
          ) {
            m.patchRuntime(tabId, {
              liveTalking: false,
              liveTalkLocked: false,
              liveBufferedCapture: undefined,
              liveBufferedTranscribing: false,
              liveTurnSplit: false,
            });
            m.syncLiveVoiceBadge(tabId);
          }
          // realtime-side error) never ran parkLiveVoice's recap fold —
          // without it, the resume would speak a recap missing the
          // conversation that just happened. An armed session keeps its
          // intent: the turns fold into the recap and liveParked hands the
          // call back to the enter guard. A park marks liveParked before its
          // stop dispatch, so an early live_end cannot fold those turns again.
          const endedRt = m.runtime(tabId);
          if (isLiveSessionActive(live) && endedRt.liveArmed === true &&
            endedRt.liveParked !== true) {
            const foldRt = m.runtime(tabId);
            m.patchRuntime(tabId, {
              liveRecap: appendLiveRecap(foldRt.liveRecap, live.turns),
              liveParked: true,
            });
            m.syncLiveVoiceBadge(tabId);
          }
          get().reconcileLivePlanReview(tabId);
          return;
        }
        case "model_changed": {
          // #1032: omp changed the session model behind our back — the credential
          // fallback switch and its revert emit nothing else. get_state is the
          // only truth carrier, so re-read it (same convergence rule the compaction
          // end and set_model paths already follow).
          void m.refreshUsage(tabId);
          return;
        }
        default: {
          const reduction = reduceAgentEvent(
            tab,
            { ...runtime, lastFrameAt: observedAt },
            frame,
          );

          runAgentEventEffects(
            tabId,
            reduction.effects,
            "before-transcript",
          );
          // Transcript reduction stays eager for watcher reads, while its
          // render commit remains coalesced by the machinery (issue #187).
          m.queueTranscriptFrame(
            tabId,
            reduction.transcript.frame,
            reduction.transcript.stall,
          );
          // agent_end watcher feeds intentionally observe the pre-status tab;
          // this explicit phase preserves that load-bearing cursor ordering.
          runAgentEventEffects(tabId, reduction.effects, "before-commit");

          m.patchRuntime(tabId, reduction.patch.runtime);
          if (reduction.patch.rpc !== undefined)
            m.patchRpc(tabId, reduction.patch.rpc);

          runAgentEventEffects(tabId, reduction.effects, "after-commit");
          return;
        }
      }
  };

  /**
   * A notice raised while the tab is booting is staged, not appended: the boot
   * resets `items` and replaces them with fetched history, which would drop it
   * (issue #334). `bootRpcTab` drains the queue once that history is in.
   */
  const appendNotice = (
    tabId: string,
    text: string,
    level?: "info" | "warn" | "error",
  ): void => {
    if (get().rpc[tabId]?.status === "starting") {
      const runtime = m.runtime(tabId);
      m.patchRuntime(tabId, {
        pendingNotices: [...runtime.pendingNotices, { text, level }],
      });
      return;
    }
    m.appendItem(tabId, noticeItem(text, level));
  };

  /** The renderer peer's meters (ADR-0071), edge-triggered at ≤ 10 Hz; a
   *  direct patch is fine — btw deltas patch at a higher rate. */
  const reportLiveLevels = (tabId: string, input: number, output: number): void => {
    const tab = get().rpc[tabId];
    if (tab === undefined) return;
    const live = tab.live ?? emptyLiveSnapshot();
    m.patchRpc(tabId, { live: applyLiveLevels(live, input, output) });
    // never mid-speech, mid-hold, or mid-work: only a settled idle call restarts
    scheduleOrphanRestart(tabId);
  };

  // Phase 1: a mounted RpcTab reports its `active` prop here before paint;
  // the machinery owns the map, the held-batch flush, and the deferred
  // usage-refresh edge. See createMachinery's setTabPainting.
  const setTabPainting = (tabId: string, painting: boolean): void =>
    m.setTabPainting(tabId, painting);

  return { handleRpcFrame, setTabPainting, appendNotice, reportLiveLevels };
}
