import { asyncNotifyReportsFromFrame } from "@omp-ui/core/async-notify";
import { parsePreciseCorrectionNotice } from "@omp-ui/core/precise";
import { credentialFallbackFromFrame } from "@omp-ui/core/credential-fallback";
import { LIVE_DELEGATION_CUSTOM_TYPE } from "@omp-ui/core/live-voice";
import { MAGIC_KEYWORDS } from "@omp-ui/core/magic-keywords";
import { agentEndAwaitsAsyncWork, isNonTerminalAgentEnd } from "@omp-ui/core/run-end";
import { parseLiveRetryFromAutoRetryStart } from "@omp-ui/core/request-telemetry";
import { parseCacheWarmingMethod } from "@omp-ui/core/session-spend";
import { modelStreamCheckpointLabel } from "@omp-ui/core/stream-activity";
import { OMP_ERROR_FLAG_USAGE_LIMIT } from "@omp-ui/core/held-prompt";
import { feedAsyncNotices } from "../../lib/async-notices";
import { formatDuration } from "../../lib/duration";
import { isAgentSpawnTool } from "../../lib/subagent-changes";
import { arrField, boolField, field, numField, strArrayField, strField } from "../../lib/fields";
import { DEFERRED_TITLE_MIN_WORDS, titleContextWords } from "../../lib/session-title";
import { noticeItem, textFromContent, type NoticeItem } from "../../lib/transcript";
import type { LastTurnMeta, RpcTabState } from "../types";
import type { TabRuntime } from "./shared";

/** Minimum gap between mid-run usage snapshots. */
export const USAGE_REFRESH_MS = 500;

/** pi-ai's StreamTimeoutError classifier bit (Flag.Timeout, pi-ai error/flags.ts). */
const OMP_ERROR_FLAG_TIMEOUT = 0x0004_0000;
/** Every built-in provider's stall/first-event watchdog message (pi-ai providers/*). */
const STALL_MESSAGE_RE =
  /stream (stalled|timed out) while waiting for the (next|first) event/i;
/** The repetition-halt notice a proxy gateway appends to the final assistant text (#839). */
const REPETITION_STOP_RE = /response stopped:\s*repetition detected/i;

export interface AgentEventPatch {
  rpc?: Partial<RpcTabState>;
  runtime: Partial<TabRuntime>;
}

export interface AgentEventTranscript {
  frame: object;
  stall: NoticeItem | null;
}

type BeforeTranscriptEffect =
  | { phase: "before-transcript"; type: "ensure-stream-stall-timer" };

type BeforeCommitEffect =
  | {
      phase: "before-commit";
      type: "refresh-compaction-usage";
      tokensBefore?: number;
    }
  | { phase: "before-commit"; type: "feed-concern-watcher" }
  | { phase: "before-commit"; type: "feed-advisor-reply-watcher" };

type AfterCommitEffect =
  | {
      phase: "after-commit";
      type: "set-session-model";
      model: string;
      thinkingLevel: string;
    }
  | { phase: "after-commit"; type: "restart-stream-stall-timer" }
  | { phase: "after-commit"; type: "clear-queue-settle-timer" }
  | {
      phase: "after-commit";
      type: "settle-slash-command-items";
      itemIds: ReadonlySet<string>;
    }
  | { phase: "after-commit"; type: "refresh-usage"; settleQueue: boolean }
  | { phase: "after-commit"; type: "refresh-branch-diff" }
  | { phase: "after-commit"; type: "collect-spawn-changes" }
  | { phase: "after-commit"; type: "sync-subagent-subscription" }
  | { phase: "after-commit"; type: "settle-browser-pane-close" }
  | { phase: "after-commit"; type: "rename-session" }
  | { phase: "after-commit"; type: "dispatch-early-title" }
  | { phase: "after-commit"; type: "arm-delegated-title"; prompt: string }
  | { phase: "after-commit"; type: "fire-deferred-title" }
  | { phase: "after-commit"; type: "refresh-auto-title" }
  | {
      phase: "after-commit";
      type: "append-transcript-item";
      item: NoticeItem;
    }
  | { phase: "after-commit"; type: "trigger-stall-continue"; repetition?: true }
  | { phase: "after-commit"; type: "store-live-pending-feedback"; callOpen: boolean }
  | { phase: "after-commit"; type: "speak-live-buffered-answer" }
  | { phase: "after-commit"; type: "settle-aside-cards" }
  | {
      phase: "after-commit";
      type: "note-main-turn-end-for-asides";
      hasToolCalls: boolean;
      hasText: boolean;
      aborted: boolean;
    };
/**
 * Effects are ordered within each phase. The explicit pre-commit phase keeps
 * the advisor cursor's agent_end ordering visible rather than hiding it in the
 * slice: transcript reduction and watcher feeds must observe the old status.
 */
export type AgentEventEffect =
  | BeforeTranscriptEffect
  | BeforeCommitEffect
  | AfterCommitEffect;

export interface AgentEventReduction {
  patch: AgentEventPatch;
  transcript: AgentEventTranscript;
  effects: AgentEventEffect[];
}

export type ObservedTabRuntime = TabRuntime & { lastFrameAt: number };

/** The per-stall diagnostic notice, or null when this retry is not a stream stall. */
function stallNotice(
  tab: RpcTabState,
  runtime: TabRuntime,
  frame: object,
  now: number,
): { notice: NoticeItem; count: number } | null {
  const errorMessage = strField(frame, "errorMessage") ?? "";
  const errorId = numField(frame, "errorId") ?? 0;
  // omp 19.1.1 keeps Anthropic's request-id on the failed assistant message
  // (issue #1291): quote it at provider support straight from this notice.
  const rawRequestId = strField(frame, "requestId")?.trim();
  const requestId = rawRequestId ? rawRequestId : undefined;
  const watchdogMatch = STALL_MESSAGE_RE.exec(errorMessage);
  if ((errorId & OMP_ERROR_FLAG_TIMEOUT) === 0 && watchdogMatch === null)
    return null;
  const count = tab.stallCount + 1;
  const checkpoint = runtime.streamCheckpoint;
  const stage =
    watchdogMatch?.[2]?.toLowerCase() === "first"
      ? "first-event"
      : watchdogMatch
        ? "idle"
        : null;
  const upstream = errorMessage ? ` Upstream error: ${errorMessage}` : "";
  let detail: string;
  if (stage === null) {
    detail =
      "OMP classified the retry as a stream timeout but supplied no watchdog stage. Review Settings → omp → Providers.";
  } else if (checkpoint === undefined) {
    detail = `the ${stage} watchdog fired, but no model-stream checkpoint was observed in this tab before it fired. Review Settings → omp → Providers.`;
  } else {
    detail = `${stage} watchdog fired after ${formatDuration(now - checkpoint.at)} since ${checkpoint.label}. Review Settings → omp → Providers.`;
  }
  // One sentence stem (no trailing period), then the provider request id when
  // the harness reported one (issue #1291).
  const quoted = requestId !== undefined ? ` Provider request id: ${requestId}.` : "";
  const stem = `provider stream stall #${count} — ${detail}${upstream}`.trimEnd().replace(/\.$/, "");
  return {
    notice: noticeItem(`${stem}.${quoted}`, "warn"),
    count,
  };
}

/** A turn's terminal message ended in a stream stall/timeout. */
export function isStreamStallEnd(lastTurn: LastTurnMeta): boolean {
  if (lastTurn.stopReason !== "error") return false;
  return (
    ((lastTurn.errorId ?? 0) & OMP_ERROR_FLAG_TIMEOUT) !== 0 ||
    STALL_MESSAGE_RE.test(lastTurn.errorMessage ?? "")
  );
}

/**
 * True when omp's title digest can read this assistant message: omp 18.8.5's
 * digest keeps an assistant message only for non-empty text or thinking —
 * tool calls alone contribute nothing (issue #803).
 */
function carriesTitleDigest(message: unknown): boolean {
  const content = field(message, "content");
  if (typeof content === "string") return content.trim() !== "";
  return arrField(message, "content").some((block) => {
    const kind = strField(block, "type");
    const text =
      kind === "text"
        ? strField(block, "text")
        : kind === "thinking"
          ? strField(block, "thinking")
          : undefined;
    return text !== undefined && text.trim() !== "";
  });
}

/** True when the terminal assistant text carries the server's repetition-halt notice (#839). */
function carriesRepetitionStop(message: unknown): boolean {
  const text = textFromContent(field(message, "content"));
  return REPETITION_STOP_RE.test(text.slice(-400));
}

/**
 * The quota chip's source event, or null when the frame says nothing about
 * rate windows (issue #673). `auto_retry_end` recoveries outrank the wait
 * signal: omp's retry layer records "credential" when a sibling rotation
 * unblocked the attempt and "wait" when a UsageLimit delay did. Mid-request
 * rotation the retry layer never records is structurally invisible here.
 */
function retryQuotaEvent(
  type: string | undefined,
  frame: object,
  now: number,
): { at: number; kind: "rotation" | "wait"; delayMs?: number } | null {
  if (type === "auto_retry_start") {
    if (((numField(frame, "errorId") ?? 0) & OMP_ERROR_FLAG_USAGE_LIMIT) === 0)
      return null;
    const delayMs = numField(frame, "delayMs");
    return {
      at: now,
      kind: "wait",
      ...(delayMs !== undefined && delayMs > 0 ? { delayMs } : {}),
    };
  }
  if (type !== "auto_retry_end") return null;
  let waited = false;
  for (const entry of arrField(frame, "retryErrors")) {
    const recovery = strField(field(entry, "retryRecovery"), "recovery");
    if (recovery === "credential") return { at: now, kind: "rotation" };
    if (recovery === "wait") waited = true;
  }
  return waited ? { at: now, kind: "wait" } : null;
}

/**
 * Purely reduces an observed agent event to state, transcript, and ordered
 * effect intents. Payload internals remain unknown and are read only through
 * the renderer's field parsers.
 */
export function reduceAgentEvent(
  tab: RpcTabState,
  runtime: ObservedTabRuntime,
  frame: object,
): AgentEventReduction {
  const type = strField(frame, "type");
  const now = runtime.lastFrameAt;
  const rpc: Partial<RpcTabState> = {};
  const runtimePatch: Partial<TabRuntime> = { lastFrameAt: now };
  let hasRpcPatch = false;
  const effects: AgentEventEffect[] = [];
  const checkpointLabel = modelStreamCheckpointLabel(frame);

  if (checkpointLabel !== null) {
    runtimePatch.streamCheckpoint = { at: now, label: checkpointLabel };
  }

  if (tab.status === "running")
    effects.push({
      phase: "before-transcript",
      type: "ensure-stream-stall-timer",
    });

  const retryStall =
    type === "auto_retry_start" ? stallNotice(tab, runtime, frame, now) : null;
  if (retryStall !== null) {
    rpc.stallCount = retryStall.count;
    hasRpcPatch = true;
  }
  if (type === "auto_retry_start") {
    const parsedRetry = parseLiveRetryFromAutoRetryStart(frame, now);
    if (parsedRetry !== null) {
      rpc.liveRetry = parsedRetry;
      hasRpcPatch = true;
    }
  } else if (type === "auto_retry_end") {
    if (tab.liveRetry !== undefined) {
      rpc.liveRetry = undefined;
      hasRpcPatch = true;
    }
  } else if (type === "message_update") {
    if (tab.liveRetry !== undefined) {
      rpc.liveRetry = undefined;
      hasRpcPatch = true;
    }
    if (tab.requestStartedAt !== undefined) {
      rpc.requestStartedAt = undefined;
      hasRpcPatch = true;
    }
  }

  // Quota signal beside the stall signal (issue #673): a UsageLimit-bit
  // auto_retry_start means the retry layer is waiting on a rate window; an
  // auto_retry_end whose recorded recoveries name a credential switch means
  // a sibling rotation unblocked the turn. Pure frame reads — no new wire.
  const quotaEvent = retryQuotaEvent(type, frame, now);
  if (quotaEvent !== null) {
    rpc.quotaEvent = quotaEvent;
    hasRpcPatch = true;
  }

  // Credential-fallback signal beside the quota signal (issue #1032): a
  // retry_fallback_applied whose reason names a missing credential means omp
  // switched the session off its pinned model, and no config_update follows —
  // this frame is the only switch announcement. Clearing lives in applyRpcState
  // (get_state convergence), not here.
  const credentialFallback = credentialFallbackFromFrame(frame);
  if (credentialFallback !== null) {
    rpc.credentialFallback = credentialFallback;
    hasRpcPatch = true;
  }

  // Cache-warming method beside the spend readout (issue #1238): the newest
  // refresh lifecycle frame that REPORTS a method wins. v19 frames carry it;
  // an 18.22.x frame (or a v19 frame for a request that cannot be refreshed
  // safely) carries none, leaves this field untouched, and the surfaces stay
  // quiet — the method is never inferred from cache-hit token counts.
  const warmingMethod = parseCacheWarmingMethod(frame);
  if (warmingMethod !== null && tab.cacheWarming !== warmingMethod) {
    rpc.cacheWarming = warmingMethod;
    hasRpcPatch = true;
  }

  // The advisor catch-up wait (omp 19.4.10, issue #1667): the start names
  // the advisors the run is parked on (empty array = only the roster-less
  // default advisor). An end with no open wait — a stream that joined
  // mid-park and missed the start — never patches.
  if (type === "advisor_catchup_start") {
    rpc.advisorCatchup = strArrayField(frame, "advisors");
    hasRpcPatch = true;
  }
  if (type === "advisor_catchup_end" && tab.advisorCatchup !== undefined) {
    rpc.advisorCatchup = undefined;
    hasRpcPatch = true;
  }

  if (type === "auto_compaction_start")
    runtimePatch.compactionUsageGeneration = undefined;

  if (type === "auto_compaction_end") {
    const tokensBefore = numField(field(frame, "result"), "tokensBefore");
    const validTokens =
      boolField(frame, "aborted") !== true &&
      tokensBefore !== undefined &&
      Number.isFinite(tokensBefore) &&
      tokensBefore > 0
        ? tokensBefore
        : undefined;
    effects.push({
      phase: "before-commit",
      type: "refresh-compaction-usage",
      ...(validTokens !== undefined ? { tokensBefore: validTokens } : {}),
    });
  }

  effects.push(
    { phase: "before-commit", type: "feed-concern-watcher" },
    { phase: "before-commit", type: "feed-advisor-reply-watcher" },
  );

  if (type === "thinking_level_changed") {
    const thinkingLevel = strField(frame, "thinkingLevel");
    if (thinkingLevel !== undefined && thinkingLevel !== "") {
      // Under omp's automatic selector the frame carries `configured:"auto"`
      // and its thinkingLevel is a per-prompt classification output, not the
      // user's choice — paint the resolved level but NEVER persist it: that
      // would silently convert the session from auto to a pinned level and
      // re-pin it on the next resume. A frame without `configured` is a
      // concrete change (manual pick, TUI, cycle) and persists as before.
      const configured = strField(frame, "configured");
      const isAuto = configured === "auto";
      rpc.session = {
        ...tab.session,
        thinkingLevel,
        thinkingConfigured: isAuto ? "auto" : null,
      };
      hasRpcPatch = true;
      if (!isAuto && tab.model !== null)
        effects.push({
          phase: "after-commit",
          type: "set-session-model",
          model: `${tab.model.provider}/${tab.model.id}`,
          thinkingLevel,
        });
    }
  }

  if (type === "agent_start") {
    rpc.status = "running";
    rpc.lastTurn = undefined;
    rpc.quotaEvent = undefined;
    rpc.costCap = undefined;
    if (tab.liveRetry !== undefined) rpc.liveRetry = undefined;
    if (tab.requestStartedAt !== undefined) rpc.requestStartedAt = undefined;
    rpc.activeTurnKeywords = [];
    // A wake's start ends any background-work wait (issue #1204); a run that
    // never paused never had the key set. Same for the advisor catch-up wait
    // (issue #1667): the boundary's next turn starts after any review hold.
    if (tab.awaitingAsyncWork !== undefined) rpc.awaitingAsyncWork = undefined;
    if (tab.advisorCatchup !== undefined) rpc.advisorCatchup = undefined;
    runtimePatch.pendingTurnKeywords = [];
    runtimePatch.keywordInputBatchStarted = false;
    // Turn-scoped live ownership clears with the turn it described (#811).
    runtimePatch.liveDelegatedTurnSeen = false;
    hasRpcPatch = true;
    effects.push(
      { phase: "after-commit", type: "restart-stream-stall-timer" },
      { phase: "after-commit", type: "clear-queue-settle-timer" },
    );
    if (runtime.slashCommandItems.size > 0) {
      const itemIds = new Set(runtime.slashCommandItems.values());
      runtimePatch.slashCommandItems = new Map<string, string>();
      effects.push({
        phase: "after-commit",
        type: "settle-slash-command-items",
        itemIds,
      });
    }
  }

  if (type === "turn_start") {
    runtimePatch.pendingTurnKeywords = [];
    runtimePatch.keywordInputBatchStarted = false;
    rpc.requestStartedAt = now;
    hasRpcPatch = true;
  }

  if (type === "message_start") {
    const message = field(frame, "message");
    const role = strField(message, "role");
    if (role === "custom" && boolField(message, "display") === false) {
      const customType = strField(message, "customType");
      const keyword = MAGIC_KEYWORDS.find(({ id }) => customType === `${id}-notice`);
      if (keyword !== undefined && !runtime.pendingTurnKeywords.includes(keyword.word))
        runtimePatch.pendingTurnKeywords = [...runtime.pendingTurnKeywords, keyword.word];
    } else if (role === "user") {
      // Notices precede consumed inputs, not queue acceptance. Only the first
      // user in a turn's input batch replaces the previous input's effect.
      if (!runtime.keywordInputBatchStarted || runtime.pendingTurnKeywords.length > 0) {
        rpc.activeTurnKeywords = MAGIC_KEYWORDS
          .filter(({ word }) =>
            runtime.pendingTurnKeywords.includes(word) ||
            (runtime.keywordInputBatchStarted && tab.activeTurnKeywords.includes(word)),
          )
          .map(({ word }) => word);
        hasRpcPatch = true;
      }
      runtimePatch.pendingTurnKeywords = [];
      runtimePatch.keywordInputBatchStarted = true;
      // Clear previous turn's precise-mode correction count when a fresh user prompt starts (#1747).
      if (tab.preciseCorrections !== null) {
        rpc.preciseCorrections = null;
        hasRpcPatch = true;
      }
      // The user message is in omp's history from this frame (the ack
      // pre-dates the commit), so `/rename`'s digest is non-empty here:
      // the auto-title shot goes out while the first turn streams
      // (issue #795). Idempotent; the arm and latch gate the no-ops.
      if (tab.initialPrompt && !tab.hasRenamed)
        effects.push({ phase: "after-commit", type: "dispatch-early-title" });
    } else if (
      role === "custom" &&
      strField(message, "customType") === LIVE_DELEGATION_CUSTOM_TYPE
    ) {
      // A live voice request is omp's agent-attributed custom message, never
      // a user prompt, so no send path armed it (issue #803). Only the
      // renderer that started live voice arms, from the spoken text.
      const prompt = textFromContent(field(message, "content")).trim();
      if (
        runtime.liveVoiceOwner === true &&
        !tab.initialPrompt &&
        !tab.hasRenamed &&
        prompt !== ""
      )
        effects.push({ phase: "after-commit", type: "arm-delegated-title", prompt });
      if (runtime.liveVoiceOwner === true) {
        // #811: this turn's answer is live-owned (turn flag, cleared at
        // `agent_start`), and this call has heard a spoken request (call
        // flag, cleared at each `live_connect` ack) — together they decide
        // who delivers the final answer at `agent_end`.
        runtimePatch.liveDelegatedTurnSeen = true;
        runtimePatch.liveCallSawDelegation = true;
      }
    } else if (role === "assistant") {
      rpc.requestStartedAt = now;
      hasRpcPatch = true;
    }
  }

  if (type === "message_end") {
    const message = field(frame, "message");
    // The Jobs-pane notice feed (#1235): fold the delivery's reports once per
    // delivered message — message_end only, because both frames carry the
    // complete message and feeding both would double every line.
    const notices = asyncNotifyReportsFromFrame(frame);
    if (notices !== null) {
      rpc.asyncNotices = feedAsyncNotices(tab.asyncNotices, notices, now);
      hasRpcPatch = true;
    }
    if (strField(message, "role") === "assistant") {
      const rawRequestId = strField(message, "requestId")?.trim();
      rpc.lastTurn = {
        stopReason: strField(message, "stopReason"),
        errorMessage: strField(message, "errorMessage"),
        errorId: numField(message, "errorId"),
        requestId: rawRequestId ? rawRequestId : undefined,
        repetitionStop: carriesRepetitionStop(message),
      };
      if (tab.liveRetry !== undefined) rpc.liveRetry = undefined;
      if (tab.requestStartedAt !== undefined) rpc.requestStartedAt = undefined;
      hasRpcPatch = true;
      if ((tab.asideCards?.length ?? 0) > 0 && tab.asideCards!.some((c) => !c.parked)) {
        const content = Array.isArray(field(message, "content"))
          ? (field(message, "content") as unknown[])
          : [];
        const hasToolCalls = content.some((b) => strField(b, "type") === "toolCall");
        const hasText = content.some(
          (b) => strField(b, "type") === "text" && (strField(b, "text")?.trim() ?? "") !== "",
        );
        const stopReason = strField(message, "stopReason");
        const aborted = stopReason === "aborted" || stopReason === "error";
        effects.push({
          phase: "after-commit",
          type: "note-main-turn-end-for-asides",
          hasToolCalls,
          hasText,
          aborted,
        });
      }
      // The delegated shot (issue #803): the first assistant message omp's
      // digest can read is the earliest frame `/rename` can title from.
      if (
        runtime.delegatedTitlePending === true &&
        tab.initialPrompt &&
        !tab.hasRenamed &&
        carriesTitleDigest(message)
      ) {
        runtimePatch.delegatedTitlePending = false;
        effects.push({ phase: "after-commit", type: "dispatch-early-title" });
      }
      // The assistant-context deferral (issue #1090): the first prompt was
      // declined by the low-signal gate, so digest-visible thinking/reply
      // words accumulate across turns — an aborted or errored message counts
      // nothing — and the one deferred shot goes out when the running total
      // reaches omp's own threshold. `!tab.initialPrompt` keeps a live arm
      // (a later substantive prompt, incl. a second declined-then-armed one)
      // owning the shot; `!hasRenamed` covers a manual rename mid-turn.
      const deferred = runtime.deferredTitle;
      if (
        deferred !== undefined &&
        !tab.initialPrompt &&
        !tab.hasRenamed
      ) {
        const words = deferred.words + titleContextWords(message);
        if (words >= DEFERRED_TITLE_MIN_WORDS) {
          runtimePatch.deferredTitle = undefined;
          effects.push({ phase: "after-commit", type: "fire-deferred-title" });
        } else {
          runtimePatch.deferredTitle = { words };
        }
      }
    }
    if (
      tab.status === "running" &&
      now - (runtime.lastUsageRefresh ?? -Infinity) >= USAGE_REFRESH_MS
    ) {
      runtimePatch.lastUsageRefresh = now;
      effects.push({
        phase: "after-commit",
        type: "refresh-usage",
        settleQueue: false,
      });
    }
  }

  if (type === "agent_end") {
    // A non-terminal `agent_end` is a loop pause inside an open run (issue
    // #1192): a continuation, queued input, or background work resumes it, so
    // none of the end-of-run handling below fires — the tab stays "running"
    // (Stop must stay available), keywords stay active, and no title/usage/
    // stall effect lands. The one change is the waiting level of issue #1204:
    // set when only background work can wake the run, cleared on a pause that
    // queued input can also wake (the session is then parked on the person).
    if (isNonTerminalAgentEnd(frame)) {
      const awaiting = agentEndAwaitsAsyncWork(frame);
      if ((tab.awaitingAsyncWork === true) !== awaiting) {
        rpc.awaitingAsyncWork = awaiting ? true : undefined;
        hasRpcPatch = true;
      }
    } else {
      rpc.activeTurnKeywords = [];
      runtimePatch.pendingTurnKeywords = [];
      runtimePatch.keywordInputBatchStarted = false;
      hasRpcPatch = true;
      // #811: a live-owned turn that ended while parked — or that an open
      // call never heard a spoken request for (the orphan) — leaves its
      // answer stranded: omp's controller silently discards appends after
      // `live_stop`. Store it for the next start; an open call that saw a
      // spoken request this call delivers "Agent Final Message" itself.
      // A visibility-parked call (#811) is closed for the turn even though it heard the request.
      const callOpen = tab.live !== undefined && tab.live !== null && !tab.live.ended;
      const closedForTurn = !callOpen || runtime.liveParked === true;
      if (
        runtime.liveVoiceOwner === true &&
        runtime.liveArmed === true &&
        runtime.liveDelegatedTurnSeen === true &&
        (closedForTurn || runtime.liveCallSawDelegation !== true)
      ) {
        effects.push({ phase: "after-commit", type: "store-live-pending-feedback", callOpen });
      } else if (
        runtime.liveVoiceOwner === true &&
        runtime.liveArmed === true &&
        runtime.liveBufferedRpcTurnSeen === true &&
        runtime.liveDelegatedTurnSeen !== true
      ) {
        // ADR-0109: a buffered Branch B coding turn ran via ordinary RPC `prompt`,
        // so omp's live controller has no `#activeDelegationId` to auto-append the
        // answer. If the call is still open, speak it directly over `oai-events`;
        // if parked/closed, queue it in `livePendingFeedback` for the next resume.
        if (!closedForTurn) {
          effects.push({ phase: "after-commit", type: "speak-live-buffered-answer" });
        } else {
          effects.push({ phase: "after-commit", type: "store-live-pending-feedback", callOpen: false });
        }
      }
      runtimePatch.liveDelegatedTurnSeen = false;
      runtimePatch.liveBufferedRpcTurnSeen = false;
      if (tab.awaitingAsyncWork !== undefined) rpc.awaitingAsyncWork = undefined;
      // A run that ended holds no review wait either (issue #1667): the end's
      // own catchup frames may bracket the boundary, and a lost end frame
      // must not keep "waiting for review" standing on an idle tab.
      if (tab.advisorCatchup !== undefined) rpc.advisorCatchup = undefined;
      if (tab.liveRetry !== undefined) rpc.liveRetry = undefined;
      if (tab.requestStartedAt !== undefined) rpc.requestStartedAt = undefined;
      if (tab.status === "running") {
        rpc.status = "ready";
        rpc.streamStallMs = undefined;
        hasRpcPatch = true;
      }
      // A still-pending delegated arm hands over to the turn end: the safety
      // net below fires it when no assistant message carried digest text.
      if (runtime.delegatedTitlePending === true) runtimePatch.delegatedTitlePending = false;
      if ((tab.initialPrompt && !tab.hasRenamed) || tab.titleAttempt !== null)
        effects.push({ phase: "after-commit", type: "rename-session" });
      effects.push({
        phase: "after-commit",
        type: "refresh-usage",
        settleQueue: true,
      });
      // A turn that committed mid-flight must not erase the pane's view of the
      // session's work (issue #711): re-read the repo's diff at turn end.
      effects.push({ phase: "after-commit", type: "refresh-branch-diff" });
      // Turn-end re-check for spawned-agent edits (#1653): an async child that
      // finished without a later jobs snapshot landing after it still lands
      // here. Reads are idempotent, so this costs one map lookup per turn.
      effects.push({ phase: "after-commit", type: "collect-spawn-changes" });
      effects.push({ phase: "after-commit", type: "sync-subagent-subscription" });
      // A symmetric close deferred by a mid-turn detach settles here: the case
      // re-checks open + agent custody + detached, so this push is a no-op for
      // every tab whose agent never held the pane.
      effects.push({ phase: "after-commit", type: "settle-browser-pane-close" });
      if (tab.asideCards?.some((c) => c.status === "running" && c.delivery === "pending")) {
        effects.push({ phase: "after-commit", type: "settle-aside-cards" });
      }

      const providerStall =
        tab.lastTurn !== undefined && isStreamStallEnd(tab.lastTurn);
      if (providerStall) {
        const stall = stallNotice(
          tab,
          runtime,
          {
            errorMessage: tab.lastTurn?.errorMessage,
            errorId: tab.lastTurn?.errorId,
            requestId: tab.lastTurn?.requestId,
          },
          now,
        );
        if (stall !== null) {
          rpc.stallCount = stall.count;
          hasRpcPatch = true;
          effects.push({
            phase: "after-commit",
            type: "append-transcript-item",
            item: stall.notice,
          });
        }
      }

      const watchdogAbort = tab.stallAbortPending === true;
      if (watchdogAbort) {
        rpc.stallAbortPending = false;
        hasRpcPatch = true;
      }
      if (providerStall || watchdogAbort)
        effects.push({
          phase: "after-commit",
          type: "trigger-stall-continue",
        });
      else if (tab.lastTurn?.repetitionStop === true)
        effects.push({
          phase: "after-commit",
          type: "trigger-stall-continue",
          repetition: true,
        });
    }
  }

  // A `todo` init is omp's own replan-refresh trigger (issue #804): the
  // session's work has visibly taken a new shape, so an omp-ui-generated
  // title deserves a fresh generator pass. `op: "init"` and a `phases`
  // array mirror what omp's `onTodoResultDetails` validates before it
  // consults `op`; a `refine` or an errored call is not a replan. The
  // gates (marker, ladder, floor) live in `refreshAutoTitle`.
  if (type === "notice") {
    const noticeSource = strField(frame, "source");
    const noticeText =
      strField(frame, "message") ?? strField(frame, "text") ?? strField(frame, "notice") ?? "";
    const parsed = parsePreciseCorrectionNotice(noticeSource, noticeText);
    if (parsed !== null) {
      rpc.preciseCorrections = {
        count: parsed.count,
        max: parsed.max,
        lastPrediction: parsed.prediction !== "" ? parsed.prediction : null,
      };
      hasRpcPatch = true;
    }
  }

  if (
    type === "tool_execution_end" &&
    strField(frame, "toolName") === "todo" &&
    boolField(frame, "isError") !== true
  ) {
    const details = field(field(frame, "result"), "details");
    if (strField(details, "op") === "init" && Array.isArray(field(details, "phases")))
      effects.push({ phase: "after-commit", type: "refresh-auto-title" });
  }

  // A settled agent-kind card (issue #1653): its synchronous spawns are done,
  // so their transcripts can be read once for the exchange receipt. An async
  // dispatch lands here too and costs only a gated no-op until its jobs
  // snapshot turns terminal; an errored spawn is skipped (a partially-edited
  // child still counts through its own card's edits, matching an interrupted
  // main agent).
  if (
    (type === "tool_execution_start" || type === "tool_execution_end") &&
    isAgentSpawnTool(strField(frame, "toolName") ?? "")
  ) {
    effects.push({ phase: "after-commit", type: "sync-subagent-subscription" });
  }

  if (
    type === "tool_execution_end" &&
    isAgentSpawnTool(strField(frame, "toolName") ?? "") &&
    boolField(frame, "isError") !== true
  ) {
    effects.push({ phase: "after-commit", type: "collect-spawn-changes" });
  }

  return {
    patch: {
      ...(hasRpcPatch ? { rpc } : {}),
      runtime: runtimePatch,
    },
    transcript: { frame, stall: retryStall?.notice ?? null },
    effects,
  };
}
