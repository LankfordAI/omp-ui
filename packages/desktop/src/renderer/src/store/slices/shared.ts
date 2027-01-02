// Co-owned store machinery (issue #295): the per-store helpers and module
// collections that more than one slice uses. Called once by the composition
// root, the returned object is injected into every slice factory. Slices
// reach other slices only through get(); everything here is shared by
// construction.
import type { StoreApi } from "zustand";
import type { BackendState, SessionSummary } from "@omp-ui/core/types";
import { COUNCIL_AGENT } from "@omp-ui/core/council";
import type { MagicKeyword } from "@omp-ui/core/magic-keywords";
import {
  SESSION_COMMANDS,
  sessionCommandHasLateAck,
  type SessionCommand,
  type SessionCommandType,
} from "@omp-ui/core/session-command";
import type { LiveTurn } from "@omp-ui/core/live-voice";
import type { LivePeer } from "../../lib/live-peer";
import type { Annotation } from "@omp-ui/core/annotations";
import type { SessionReference } from "@omp-ui/core/types";
import type { SttCaptureHandle } from "../../lib/stt-capture";
import type { ArtifactReference, ArtifactRefreshEntry } from "@omp-ui/core/artifacts";
import { backgroundWorkInFlight } from "../../lib/async-jobs";
import { isCouncilTaskItem } from "../../lib/council-waves";
import { formatDuration } from "../../lib/duration";
import { field, isObj } from "../../lib/fields";
import {
  parseModelInfo,
  parseSessionRuntime,
  parseSessionStats,
  parseSleepPreventionMode,
  type ModelInfo,
  parseTodoPhases,
  type SessionRuntime,
} from "../../lib/rpc-types";
import {
  markerItem,
  noticeItem,
  reduceEvent,
  reduceEventsBatch,
  type NoticeItem,
  type RenderItem,
} from "../../lib/transcript";
import type { AdvisorReplyWatcher } from "../../lib/advisor-reply";
import type { PlanConcernWatcher } from "../../lib/plan-concerns";
import type { StallContinueWatcher } from "../../lib/stall-continue";
import { backend } from "../../backend";
import type {
  CompactionOutcome,
  LiveVoiceBadge,
  RpcTabState,
  SidebarSessionState,
  TuiHandoff,
  UiStore,
} from "../types";

/** True when this renderer is attached to a Multiplayer session as a guest. */
export function isGuestSession(state: BackendState | null | undefined): boolean {
  return state?.guestSession !== null && state?.guestSession !== undefined;
}
import {
  disposeLiveSwitch,
  resetLiveSwitchForTests,
} from "./live-switch";
import { findOwner, findRecord, type SessionOwner } from "./view";

export type SetState = StoreApi<UiStore>["setState"];

/**
 * Waits for a moved target session's owner to land in renderer state
 * (issue #1858): refreshes a remote instance once if the owner is absent,
 * then polls findOwner every 50 ms up to the timeout.
 */
export async function waitForSessionOwner(
  get: GetState,
  tabId: string,
  instanceId: string | null,
  timeoutMs = 5000,
): Promise<SessionOwner | undefined> {
  const existing = findOwner(get().state, tabId);
  if (existing !== undefined) return existing;
  if (instanceId !== null) {
    await backend.refreshRemoteInstanceState(instanceId).catch(() => undefined);
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const owner = findOwner(get().state, tabId);
    if (owner !== undefined) return owner;
    if (Date.now() >= deadline) return undefined;
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 50);
    await promise;
  }
}
export type GetState = StoreApi<UiStore>["getState"];

export interface Watchers {
  concern: PlanConcernWatcher;
  advisorReply: AdvisorReplyWatcher;
  stall: StallContinueWatcher;
}

export interface TranscriptBatch {
  items: RenderItem[];
  pendingFrames?: unknown[];
  raf?: number;
  timer?: number;
}

export interface PendingNotice {
  text: string;
  level?: "info" | "warn" | "error";
}

export interface TimedOutCommand {
  id: string;
  command: string;
  startedAt: number;
  timedOutAt: number;
}

/** Renderer-only process state. One entry owns every per-tab side channel. */
export interface TabRuntime {
  /** Set on the runtime created by a ready-frame boot once get_state succeeds (#1947). */
  readyFrameBooted?: true;
  quietWedgeNotified: boolean;
  timedOutCommands: TimedOutCommand[];
  /** Hidden keyword notices staged before the next consumed user input. */
  pendingTurnKeywords: readonly MagicKeyword[];
  keywordInputBatchStarted: boolean;
  lastFrameAt?: number;
  pendingNotices: PendingNotice[];
  transcriptBatch?: TranscriptBatch;
  /** performance.now() of this tab's last visual transcript commit (issue #481). */
  transcriptLastFlushAt?: number;
  slashCommandItems: Map<string, string>;
  streamStallTimer?: number;
  /** Renderer-observed request/model progress; never local tool execution. */
  streamCheckpoint?: { at: number; label: string };
  compactionUsageGeneration?: number;
  /** The verdict recorded by the last manual compaction this tab settled. */
  compactionOutcome?: CompactionOutcome;
  lastUsageRefresh?: number;
  subagentPendingLevel?: "progress" | "events";
  /** Bumped by every capability push and by teardown; invalidates reads (#374). */
  capabilitiesGeneration: number;
  /**
   * The browser pane ensure this tab last issued (issue #519). An answer whose
   * captured generation no longer matches — a newer ensure, or a reboot that
   * discarded this runtime — is dropped.
   */
  browserPaneEnsureGeneration?: number;
  /** Shared ensure/action request fence; a newer request supersedes either kind. */
  devicePaneRequestGeneration?: number;
  /** Inventory-only reads cannot supersede a newer owner handshake or detail read. */
  devicePaneInventoryGeneration?: number;
  /** A state push is newer than any request that captured an earlier sequence. */
  devicePaneStateGeneration?: number;
  /** Verified only for this owner lifetime; refresh may remain actionable while pending. */
  devicePaneProtocolVersion?: 2;
  /**
   * Vibe commands awaiting their correlated result: requestId → transcript
   * command-row id (issue #683). The result rides a published snapshot, not
   * the prompt's acknowledgement, and a snapshot from another client or an
   * older generation must never settle this row. Lives in the runtime so a
   * reboot or abandon drops it with everything else process-local.
   */
  vibeRequests: Map<string, string>;
  /**
   * Precise-mode commands awaiting their correlated result: requestId → transcript
   * command-row id (issue #1747).
   */
  preciseRequests: Map<string, string>;
  /**
   * Side-command render requests this client sent, request id → typed
   * command title (issue #955). The result rides a published snapshot; a
   * request id not in here belongs to another client or a re-arm republish.
   */
  sideCommandRequests: Map<string, string>;
  /**
   * This process answered `predict_word` with "Unknown command" — an omp
   * before 18.4.9. Ghost completion stays off until the process is replaced
   * (issue #715).
   */
  wordPredictionUnsupported?: boolean;
  /** Epoch ms before which `predict_word` is not re-sent after a failure (#715). */
  wordPredictionRetryAt?: number;
  /**
   * This process's ready frame carried `supportsBashExcludeFromContext: true`
   * (omp ≥18.18.1). `runShellCommand` sends `excludeFromContext` only on this
   * exact evidence; anything else means an older omp that would silently share
   * the output (issue #1200). Stamped at the ready frame, dropped with the
   * runtime on reboot.
   */
  supportsBashExcludeFromContext?: boolean;
  /** Loaded review generations and voice accounting belong to this process. */
  planReadSequence: number;
  /** Per-field event revisions for wire-order reconciliation against `get_state` (#2029–#2031). */
  pausedEventRev?: number;
  sleepPreventionEventRev?: number;
  advisorReviewingEventRev?: number;
  /** Pending advisor reviewing flags received before an authoritative roster exists (#2030). */
  pendingAdvisorReviewing?: Record<string, boolean>;
  pendingAdvisorReviewingRefresh?: boolean;
  /** Per-tab operation sequences for serialized pause and sleep-prevention writes. */
  pauseWriteSeq?: number;
  sleepPreventionWriteSeq?: number;
  sleepPreventionChain?: Promise<void>;
  liveReviewTextCache?: { sourceKey: string; text: string };
  liveReviewAppliedSourceKey?: string | null;
  liveReviewAutoRequestedGateKey?: string;
  liveReviewExplicitBriefingKey?: string;
  /** A failed refresh is retried only by an intentional request. */
  liveReviewFailedSourceKey?: string | null;
  /** Live voice park/resume (issue #811): the user wants live voice in this
   *  session. Set on a successful call start; cleared only by an explicit
   *  stop or the #808 hand-off — parking does not clear it. */
  liveArmed?: boolean;
  /** Armed, but no realtime call is open: the tab is not the viewed tab
   *  (#811), or the call ended on its own. */
  liveParked?: boolean;
  /** Hold-to-talk (ADR-0070): the user is holding R, the talk button, or talk-lock
   *  on this tab's open call. Cleared by release, cancel, park, stop, and live_end. */
  liveTalking?: boolean;
  /** Talk-lock latched (ADR-0109): survives window blur until unlocked. */
  liveTalkLocked?: boolean;
  /** Buffered STT capture active for this tab's current talk take (ADR-0109). */
  liveBufferedCapture?: {
    handle: SttCaptureHandle | null;
    turnNumber: number;
    phrases: string[];
    cancelled: boolean;
    pendingFinish: boolean;
  };
  /** True while a buffered STT take is draining final phrase transcriptions. */
  liveBufferedTranscribing?: boolean;
  /** True when a buffered coding prompt was submitted via RPC `prompt` on this
   *  open call, so `agent_end` should speak `"Agent Final Message"` over
   *  `oai-events` if no `delegation.created` handled the turn (ADR-0109). */
  liveBufferedRpcTurnSeen?: boolean;
  /** Raw WebRTC server VAD closed a user turn while `liveTalking` was true. */
  liveTurnSplit?: boolean;
  /** Rolling spoken transcript (#811): appended at every park, read by the
   *  instruction builder on every start. */
  liveRecap: LiveTurn[];
  /** Final answers awaiting delivery, oldest first (#811). */
  livePendingFeedback: string[];
  /** A live-delegation was received during the current call (cleared at each
   *  call start) — the orphan rule's counter-evidence (#811). */
  liveCallSawDelegation?: boolean;
  /** A live-delegation was received during the current agent turn (cleared at
   *  `agent_start`) — whose answer is live-owned, whichever call outlives it
   *  (#811). Without the turn scope, a typed turn during a call whose earlier
   *  spoken request set the call flag would false-fire the orphan rule. */
  liveDelegatedTurnSeen?: boolean;
  /** An orphan answer is stored and the call should refresh-restart once it
   *  settles idle (#811, ADR-0070). Cleared before dispatch so a failed
   *  start cannot loop-restart. */
  liveOrphanRestart?: boolean;
  /** The in-flight `live_stop` promise, identity-cleared in a finally;
   *  published by every dispatch site of the verb (issue #815). */
  liveStopInFlight?: Promise<unknown>;
  /** The in-flight call start — peer open, `live_connect`, answer applied —
   *  identity-cleared in a finally; published by every dispatch site (#815). */
  liveStartInFlight?: Promise<unknown>;
  /** The renderer-owned WebRTC peer of this tab's call (ADR-0071): mic,
   *  speaker, meters, data channel. Released at every `live_stop` dispatch,
   *  at `live_end`, on peer failure, and with the runtime. */
  livePeer?: LivePeer;
  /** True when the active call uses host-audio `live_start` (e.g. Grok Voice 3.0) instead of WebRTC. */
  liveHostAudio?: boolean;
  /** How many pending entries the in-flight resume instructions carried; the
   *  first final assistant transcript clears exactly this prefix (#811). */
  livePendingIncluded?: number;
  /**
   * This renderer's call start succeeded on the current process (issue #803).
   * Only the renderer that started live voice arms Auto-title from a live
   * voice delegation, so a second client viewing the same tab never sends a
   * duplicate `/rename`. Not cleared at `live_end` — a delegation queued as a
   * steer can be admitted after live voice stops; a reboot rebuilds the runtime.
   */
  liveVoiceOwner?: boolean;
  /**
   * A live voice delegation armed Auto-title; the shot waits for the first
   * assistant `message_end` whose text or thinking omp's title digest can
   * read (issue #803). Cleared when it fires and at `agent_end`.
   */
  delegatedTitlePending?: boolean;
  /**
   * The first prompt was declined by the low-signal gate and this renderer
   * sent it (issue #1090): the shot defers to assistant context, counting
   * digest-visible thinking/reply words across turns until
   * `DEFERRED_TITLE_MIN_WORDS` is reached and one `/rename` goes out.
   * Renderer-only like `replanTitleAt` — only the renderer that sent the
   * prompt holds it, so other renderers viewing the same tab never
   * duplicate the dispatch; a lost flag costs at most no title until the
   * next substantive prompt. Cleared when the shot is spent or superseded
   * (a substantive arm, a manual rename, a rebuilt runtime).
   */
  deferredTitle?: { words: number };
  /**
   * This renderer's first-title claim for the tab is in flight (issue #1090):
   * every first-shot trigger shares one claim, so a second trigger that fires
   * before the round trip answers must not send a rival of its own — its
   * denial would latch the session closed and cancel the pending win. Cleared
   * only when the claim fails without an answer (the arm stays live for a
   * later turn end); a rebuilt runtime starts fresh without one.
   */
  titleClaimInFlight?: boolean;
  /**
   * Epoch ms of the last replan auto-title refresh this tab fired (issue
   * #804). Renderer-only like `lastFrameAt`: losing it across a reload
   * costs at most one duplicate refresh, which is idempotent work.
   */
  replanTitleAt?: number;
}

export interface StoreMachinery {
  patchRpc(tabId: string, patch: Partial<RpcTabState>): void;
  runtime(tabId: string): TabRuntime;
  patchRuntime(tabId: string, patch: Partial<TabRuntime>): void;
  /** Mirrors the runtime's live-voice park/resume flags into the reactive
   *  `liveVoice` map the sidebar reads (#811); no-ops when unchanged. */
  syncLiveVoiceBadge(tabId: string): void;
  createTabRuntime(tabId: string): TabRuntime;
  discardTabRuntime(tabId: string): void;
  /** Clears device-only handshake, request, and painted state on owner disconnect. */
  invalidateDevicePane(tabId: string): void;
  bumpCompactionUsageGeneration(tabId: string): number;
  patchSession(tabId: string, patch: Partial<SessionRuntime>): void;
  /** Closes a manual compaction exactly once, from whichever path observed it. */
  finishCompaction(tabId: string, outcome: CompactionOutcome): void;
  effectiveItems(tabId: string): RenderItem[];
  queueTranscriptFrame(
    tabId: string,
    frame: unknown,
    stall: NoticeItem | null,
  ): void;
  flushTranscriptBatch(tabId: string): void;
  /** Reports whether a mounted tab's DOM is painting (Phase 1); see the
   *  module-level `tabPainting` map for the default and edge semantics. */
  setTabPainting(tabId: string, painting: boolean): void;
  cancelTranscriptBatch(tabId: string): void;
  appendItem(tabId: string, item: RenderItem): void;
  patchItems(tabId: string, map: (item: RenderItem) => RenderItem): void;
  acceptsCommands(tabId: string): boolean;
  applyStagedParams(
    tabId: string,
    options: { model?: ModelInfo | null; thinkingLevel?: string | null },
  ): Promise<boolean>;
  runCommand(
    tabId: string,
    cmd: SessionCommand,
    opts?: { quiet?: boolean; allowDuringBoot?: boolean; captureId?: (id: string) => void },
  ): Promise<unknown>;
  /**
   * One hidden bridge command as a prompt, sent only when the session's omp
   * advertises `command` (issue #960). Resolves null without sending otherwise.
   */
  runBridgeCommand(
    tabId: string,
    command: string,
    args: string,
    opts: { quiet?: boolean; allowDuringBoot?: boolean },
  ): Promise<unknown>;
  pollUntil(
    tabId: string,
    pred: (tab: RpcTabState | undefined) => boolean,
    timeoutMs?: number,
  ): Promise<void>;
  pollUntilSettled(tabId: string): Promise<void>;
  syncSubagentSubscription(tabId: string): void;
  applyRpcState(
    tabId: string,
    resp: unknown,
    dispatchedRevs?: { pausedEventRev: number; sleepPreventionEventRev: number; advisorReviewingEventRev: number },
  ): void;
  refreshUsage(tabId: string, afterState?: () => void): Promise<void>;
  stopStreamStallTimer(tabId: string): void;
  ensureStreamStallTimer(tabId: string): void;
}

/** The RPC response budget, shared by rpc-command and the advisor relaunch. */
export const RPC_COMMAND_TIMEOUT_MS = 30_000;

/**
 * How long an execution waits for a compaction whose ack beat the response
 * budget. Grounded in measurement: a 247k-token compaction committed 175s
 * after its turn ended, so the window must clear minutes, not seconds
 * (issue #625).
 */
export const COMPACT_SETTLE_DEADLINE_MS = 15 * 60_000;

/**
 * omp answers on one serial chain (rpc-mode.ts `RpcInputDispatcher`). These
 * handlers are awaited before the ack and have no useful upper bound: a model
 * call (`compact`, `handoff`), a provider refresh (`set_model`, `cycle_model`,
 * `get_available_models`), a turn unwind (`abort`, `abort_and_prompt`), file or
 * network work (`export_html`, `login`), a UI round-trip (`new_session`,
 * `switch_session`, `branch`), a subagent turn unwind or message admission
 * (`cancel_subagent`, `steer_subagent`), or arbitrary shell (`bash`, which
 * bypasses the chain). For them, lateness is not failure (issue #335).
 */

/** Mirrors omp's own skill-command match: start of message or after whitespace. */
const SKILL_COMMAND_RE = /(^|\s)\/skill:[^\s/]+(\s|$)/;

/**
 * True when omp cannot ack before real work finishes, so the budget must
 * measure the process's silence rather than the command's duration.
 *
 * `prompt`: omp awaits `tryRunRpcSkillCommand` (a `/skill:` message runs the
 * whole agent turn inside the handler) and the builtin slash dispatcher (whose
 * handler may open an `extension_ui_request` and await the human) before it
 * acks. A plain-text prompt acks immediately and stays strict.
 */
export function isLateAckCommand(cmd: Record<string, unknown>): boolean {
  const type = typeof cmd.type === "string" ? cmd.type : "";
  if (type !== "prompt" && type in SESSION_COMMANDS) {
    return sessionCommandHasLateAck(type as SessionCommandType);
  }
  if (type !== "prompt") return false;
  const message = typeof cmd.message === "string" ? cmd.message : "";
  return message.trimStart().startsWith("/") || SKILL_COMMAND_RE.test(message);
}

/** A renderer-side RPC wait expired; the process may still finish the command. */
export class RpcCommandTimeoutError extends Error {
  readonly command: string;
  readonly timeoutMs: number;
  readonly startedAt: number;
  /** What was ahead of this command when its budget expired. */
  readonly attribution: string | null;
  /**
   * `response` — omp owed an immediate ack and did not send one: the serial
   * chain is wedged. `silence` — a late-ack command's window elapsed with no
   * frame at all: the process itself went quiet (issue #335).
   */
  readonly kind: "response" | "silence";

  constructor(
    command: string,
    timeoutMs: number,
    startedAt: number,
    kind: "response" | "silence" = "response",
    attribution: string | null = null,
  ) {
    super(
      kind === "silence"
        ? `RPC command "${command}" stopped responding — no session activity for ${formatDuration(
            timeoutMs,
          )} (sent ${formatDuration(Date.now() - startedAt)} ago)`
        : `RPC command "${command}" timed out after its ${formatDuration(timeoutMs)} response budget`,
    );
    this.name = "RpcCommandTimeoutError";
    this.command = command;
    this.timeoutMs = timeoutMs;
    this.startedAt = startedAt;
    this.kind = kind;
    this.attribution = attribution;
  }
}

/**
 * The pending wait was dropped because its process went away (exit,
 * hibernation, relaunch, erase) — never a diagnostic. The dead overlay, the
 * hibernated badge, or the fresh boot already tells the story, so `runCommand`
 * records no failure for it (issue #338).
 */
export class RpcCommandAbandonedError extends Error {
  readonly command: string;
  constructor(command: string, reason: string) {
    super(`RPC command "${command}" was dropped: ${reason}`);
    this.name = "RpcCommandAbandonedError";
    this.command = command;
  }
}

/**
 * The RPC host replied with `success: false`. Retains the wire message and any
 * structured string `code` from the response frame so callers can branch on
 * protocol codes (`session_busy`, `stale_cursor`, `no_repository`, etc.).
 */
export class RpcCommandError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "RpcCommandError";
    if (typeof code === "string" && code.length > 0) {
      this.code = code;
    }
  }
}

export function deriveSidebarSessionState(
  summary: SessionSummary,
  rpc: RpcTabState | undefined,
  _legacyExitCode?: number,
): SidebarSessionState {
  void _legacyExitCode;
  if (summary.live !== "live") return summary.live;
  // A pending gate is main-process state (issue #215) — the record alone
  // marks the session awaiting-answer, even before its tab is booted.
  if (summary.pendingPlan !== null) return "awaiting-answer";
  if (summary.mode === "pty") return "live";
  // Whether work is in flight is a level, and its owner is the instance that
  // holds the process: the tab's own status is the edge this renderer happened
  // to see. A row that joined the stream mid-turn, or whose stream is gone,
  // must not read as idle (issue #434) — and a row with no stream at all is
  // the host's to report.
  // Background work outlives the turn that dispatched it (issue #851): the
  // bridge snapshot's running rows are this client's view of the same level
  // the hibernation guard reads as hasPendingAsyncWork.
  const running =
    summary.turnRunning === true ||
    summary.swarmWorking === true ||
    summary.planReviewWorking === true ||
    backgroundWorkInFlight(rpc?.asyncJobs ?? null);
  // The run is open but paused with only background work able to wake it
  // (issue #1204): like `turnRunning`, the host's published level carries the
  // truth so rows that never saw the frame agree; this renderer's own tab
  // state covers a row whose host predates the field. The wait needs an open
  // run — the host latch or this stream's own "running" edge — so a stale tab
  // flag on an idle session never fakes the state.
  const awaitingWork =
    summary.swarmWorking !== true &&
    summary.planReviewWorking !== true &&
    (running || rpc?.status === "running") &&
    (summary.turnAwaitingAsyncWork === true || rpc?.awaitingAsyncWork === true);
  // The host's human-answer level is a published level, not a stream edge
  // (issue #436): a dialog this client never saw still waits for a person.
  // It outranks this renderer's `running` edge exactly as the local queue
  // does (a mid-turn tool approval reads awaiting-answer on the host
  // itself); error and stalled keep their precedence above it (#248).
  const awaiting = summary.awaitingHumanAnswer === true;
  if (!rpc)
    return awaiting
      ? "awaiting-answer"
      : awaitingWork
        ? "awaiting-work"
        : running
          ? "working"
          : "live";
  if (rpc.status === "error") return "error";
  // A watchdog-aborted turn outranks awaiting-answer: the user must prompt to
  // continue the session, which also clears the queue (issue #248).
  if (summary.streamStalled) return "stalled";
  // A person-answer gate outranks the background-work wait exactly as it
  // outranks `working`: a paused run with an open dialog waits on the human.
  if (awaiting || rpc.planReview !== null || rpc.experimentProposal !== null || rpc.extensionQueue.length > 0)
    return "awaiting-answer";
  switch (rpc.status) {
    case "running":
      return awaitingWork ? "awaiting-work" : "working";
    case "starting":
    case "ready":
      // A row that joined mid-pause never saw the run's agent_start; its host
      // level still reads waiting (#434's rule, one notch finer).
      return awaitingWork ? "awaiting-work" : running ? "working" : rpc.status;
    default:
      return "live";
  }
}

// One IPC data listener total; each TerminalTab registers its writer here.
const termWriters = new Map<string, (data: Uint8Array) => void>();
export function registerTermWriter(
  tabId: string,
  cb: (data: Uint8Array) => void,
): () => void {
  termWriters.set(tabId, cb);
  return () => {
    termWriters.delete(tabId);
  };
}

// One IPC data listener total; each ShellDrawer registers its writer here.
const shellWriters = new Map<string, (data: Uint8Array) => void>();
export function registerShellWriter(
  tabId: string,
  cb: (data: Uint8Array) => void,
): () => void {
  shellWriters.set(tabId, cb);
  return () => {
    shellWriters.delete(tabId);
  };
}

// One lossy frame listener total; each mounted BrowserPane registers its
// painter here (issue #519). Frames for a tab with no writer are dropped.
const browserPaneWriters = new Map<string, (frame: Uint8Array) => void | Promise<void>>();
export function registerBrowserPaneWriter(
  tabId: string,
  cb: (frame: Uint8Array) => void | Promise<void>,
): () => void {
  browserPaneWriters.set(tabId, cb);
  return () => {
    browserPaneWriters.delete(tabId);
  };
}

// One lossy frame listener total; each mounted DevicePane registers its
// painter here (issue #1006). Frames for a tab with no writer are dropped.
const devicePaneWriters = new Map<string, (frame: Uint8Array) => void | Promise<void>>();
export function registerDevicePaneWriter(
  tabId: string,
  cb: (frame: Uint8Array) => void | Promise<void>,
): () => void {
  devicePaneWriters.set(tabId, cb);
  return () => {
    if (devicePaneWriters.get(tabId) === cb) devicePaneWriters.delete(tabId);
  };
}

// One data listener total; each mounted FleetTerminalView registers its writer
// here by terminal id (issue #991). Bytes for an id with no writer are dropped.
const fleetTerminalWriters = new Map<string, (data: Uint8Array) => void>();
export function registerFleetTerminalWriter(
  terminalId: string,
  cb: (data: Uint8Array) => void,
): () => void {
  fleetTerminalWriters.set(terminalId, cb);
  return () => {
    fleetTerminalWriters.delete(terminalId);
  };
}

export { termWriters, shellWriters, browserPaneWriters, devicePaneWriters, fleetTerminalWriters };

function dropExited(
  exited: Record<string, number>,
  tabId: string,
): Record<string, number> {
  const next = { ...exited };
  delete next[tabId];
  return next;
}

function dropHibernated(
  hibernated: Record<string, boolean>,
  tabId: string,
): Record<string, boolean> {
  const next = { ...hibernated };
  delete next[tabId];
  return next;
}

function dropTuiHandoff(
  tuiHandoff: Record<string, TuiHandoff>,
  tabId: string,
): Record<string, TuiHandoff> {
  const next = { ...tuiHandoff };
  delete next[tabId];
  return next;
}

function dropLiveVoiceBadge(
  liveVoice: Record<string, LiveVoiceBadge>,
  tabId: string,
): Record<string, LiveVoiceBadge> {
  if (liveVoice[tabId] === undefined) return liveVoice;
  const next = { ...liveVoice };
  delete next[tabId];
  return next;
}

export { dropExited, dropHibernated, dropTuiHandoff, dropLiveVoiceBadge };

export function persistedPlanHandoffs(state: BackendState): Record<string, string> {
  const result: Record<string, string> = {};
  const launches: Record<string, SessionSummary> = {};
  const visit = (record: SessionSummary): void => {
    const sourceTabId = record.planImplementationSource?.sourceTabId;
    if (sourceTabId === undefined) return;
    const latest = launches[sourceTabId];
    // Sidebar order and activity can change after dispatch; launch provenance
    // cannot. Break equal launch timestamps by tab id, never iteration order.
    if (
      latest === undefined ||
      record.launchedAt > latest.launchedAt ||
      (record.launchedAt === latest.launchedAt && record.tabId > latest.tabId)
    ) {
      launches[sourceTabId] = record;
      result[sourceTabId] = record.tabId;
    }
  };
  for (const group of state.projects) {
    for (const record of group.sessions) visit(record);
  }
  for (const record of state.ephemeralSessions ?? []) visit(record);
  for (const instance of state.remoteInstances) {
    for (const group of instance.projects) {
      for (const record of group.sessions) visit(record);
    }
    for (const record of instance.ephemeralSessions ?? []) visit(record);
  }
  return result;
}

/** The clicked prompt's visible content, re-staged into the draft on edit-and-resend. */
export interface RewindPrefill {
  text: string;
  images: { data: string; mimeType: string }[];
  documents?: { name: string; path: string }[];
  /** Annotation chips the prompt carried (issue #983); they return as chips. */
  annotations?: Annotation[];
  /** Session references the prompt carried (issue #984); they return as chips. */
  references?: SessionReference[];
  artifactReferences?: ArtifactReference[];
  /** Refresh requests the prompt carried (ADR-0092); they return as chips. */
  artifactRefreshes?: ArtifactRefreshEntry[];
}

/**
 * The edit-and-resend prefill staged per tab (issue #680): the clicked
 * prompt's visible text/images, captured at staging because staging→confirm
 * can outlive a stream tick that would change the items. The confirmation
 * state itself stays data-only per the #373 contract; this is the module-map
 * idiom `rpcBooting` uses. `disposeTabRuntime` clears it so a relaunch can
 * never prefill a stale prompt.
 */
const rewindPrefills = new Map<string, RewindPrefill>();

export function setRewindPrefill(tabId: string, prefill: RewindPrefill): void {
  rewindPrefills.set(tabId, prefill);
}

export function takeRewindPrefill(tabId: string): RewindPrefill | null {
  const prefill = rewindPrefills.get(tabId) ?? null;
  rewindPrefills.delete(tabId);
  return prefill;
}

export function clearRewindPrefill(tabId: string): void {
  rewindPrefills.delete(tabId);
}

export function dropPlanHandoff(
  handedOffFor: Record<string, string>,
  tabId: string,
): Record<string, string> {
  if (!(tabId in handedOffFor)) return handedOffFor;
  const next = { ...handedOffFor };
  delete next[tabId];
  return next;
}

/**
 * The one renderer-only runtime entry per rpc tab. `bootRpcTab` creates the
 * entry synchronously before it sends a command, so every subsequent frame
 * has one owner for timers, correlations, and process-local diagnostics.
 */
const tabRuntimes = new Map<string, TabRuntime>();
let nextCompactionUsageGeneration = 0;

/**
 * Whether each tab's DOM is actually painting (performance plan Phase 1).
 * A tri-state map, not a set: an unregistered owner — a subagent view with
 * no tabId, a store test, the first frames before effects run — must default
 * to PAINTING and behave exactly as shipped. {@link RpcTab} reports its
 * `active` prop (App's `shown`, which already folds in `!t.hidden`, the
 * active-tab test, and every full-pane view) through the store action.
 */
const tabPainting = new Map<string, boolean>();

/** Default paint: an unregistered tab behaves exactly as it does today. */
export const isTabPainting = (tabId: string): boolean =>
  tabPainting.get(tabId) ?? true;

/**
 * A usage refresh a non-painting tab asked to hold (Phase 1): one trailing
 * timer per tab so a background stream's `message_end` cadence collapses from
 * one read per tool hop to one read per window. The closure is the caller's
 * effect body — re-arming replaces it, so the fire runs the latest queued
 * body with its `settleQueue` coupling intact, never dropped or doubled.
 */
const USAGE_DEFERRED_REFRESH_MS = 2_000;
const deferredUsageRefreshes = new Map<
  string,
  { timer: number; run: () => void }
>();

/**
 * Hold one usage refresh for a non-painting tab (Phase 1): at most one
 * trailing timer per tab; re-arming replaces the held body, so the fire runs
 * the latest caller's effect — its `settleQueue` coupling included — never a
 * dropped or doubled one. A visible tab never routes through here.
 */
export function deferUsageRefresh(tabId: string, run: () => void): void {
  const previous = deferredUsageRefreshes.get(tabId);
  if (previous !== undefined) window.clearTimeout(previous.timer);
  const entry: { timer: number; run: () => void } = { timer: 0, run };
  entry.timer = window.setTimeout(() => {
    deferredUsageRefreshes.delete(tabId);
    entry.run();
  }, USAGE_DEFERRED_REFRESH_MS);
  deferredUsageRefreshes.set(tabId, entry);
}

/** Clear any held refresh and hand back its body for one immediate run. */
function takeDeferredUsageRefresh(tabId: string): (() => void) | undefined {
  const pending = deferredUsageRefreshes.get(tabId);
  if (pending === undefined) return undefined;
  window.clearTimeout(pending.timer);
  deferredUsageRefreshes.delete(tabId);
  return pending.run;
}

/**
 * True when a delta batch must not commit for this tab: the window is hidden
 * (#187's shipped property), or the tab's own DOM is not painting (Phase 1).
 * The single source of truth for both arms of {@link armDeltaBatch}, so the
 * wake timer and the rAF fast path cannot drift. Lifecycle arms stay ungated.
 */
const holdsBatchUnpainted = (tabId: string): boolean =>
  (typeof document !== "undefined" && document.hidden) || !isTabPainting(tabId);

function freshTabRuntime(): TabRuntime {
  return {
    quietWedgeNotified: false,
    timedOutCommands: [],
    pendingTurnKeywords: [],
    keywordInputBatchStarted: false,
    pendingNotices: [],
    slashCommandItems: new Map(),
    capabilitiesGeneration: 0,
    vibeRequests: new Map(),
    preciseRequests: new Map(),
    sideCommandRequests: new Map(),
    planReadSequence: 0,
    pausedEventRev: 0,
    sleepPreventionEventRev: 0,
    advisorReviewingEventRev: 0,
    pendingAdvisorReviewing: {},
    pendingAdvisorReviewingRefresh: false,
    pauseWriteSeq: 0,
    sleepPreventionWriteSeq: 0,
    liveRecap: [],
    livePendingFeedback: [],
  };
}
/** Test seam for the renderer store harness's whole-state reset. */
export function resetTabRuntimesForTests(): void {
  for (const runtime of tabRuntimes.values()) {
    if (runtime.transcriptBatch?.raf !== undefined) {
      window.cancelAnimationFrame(runtime.transcriptBatch.raf);
    }
    if (runtime.transcriptBatch?.timer !== undefined) {
      window.clearTimeout(runtime.transcriptBatch.timer);
    }
    if (runtime.streamStallTimer !== undefined) {
      window.clearInterval(runtime.streamStallTimer);
    }
  }
  tabRuntimes.clear();
  for (const pending of deferredUsageRefreshes.values())
    window.clearTimeout(pending.timer);
  deferredUsageRefreshes.clear();
  tabPainting.clear();
  resetLiveSwitchForTests();
}

/** The tab's runtime if it owns one; never creates. Async continuations use
 *  this after an await: a discarded tab must stay discarded (#815). Tests
 *  use it to assert that a path left PTY tabs runtime-free. */
export function peekTabRuntime(tabId: string): TabRuntime | undefined {
  return tabRuntimes.get(tabId);
}

/**
 * The page is going away (#968): close every call peer this renderer owns
 * and tell each session host to drop its half. A remote web client's peer
 * otherwise dies silently with the tab, and omp keeps the call open on the
 * host. Fire-and-forget: nothing after `pagehide` can await an answer.
 */
export function stopOwnedLiveCallsForUnload(): void {
  for (const [tabId, runtime] of tabRuntimes) {
    if (runtime.liveBufferedCapture !== undefined) {
      runtime.liveBufferedCapture.cancelled = true;
      runtime.liveBufferedCapture.handle?.cancel();
      runtime.liveBufferedCapture = undefined;
    }
    const peer = runtime.livePeer;
    if (peer === undefined) continue;
    runtime.livePeer = undefined;
    peer.close();
    backend.rpcSend(tabId, { type: "live_stop", id: `live-unload-${tabId}` });
  }
}


/**
 * Live stream-stall detection (issue #228). Clock: the renderer-observed
 * checkpoint (never reset by local tool execution). Gate: the transcript's
 * own "assistant response open" flag. The label claims observation only —
 * "no stream activity", never a cause (issue #179).
 */
export const STREAM_STALL_THRESHOLD_MS = 60_000;
export const STREAM_STALL_TICK_MS = 1_000;

/**
 * Per-tab pending transcript commit (issues #187, #481). AgentSessionEvent
 * frames are reduced eagerly onto the batch's `items` — the reduce is cheap
 * and the watchers (plan concerns, advisor reply) read through
 * {@link effectiveItems}, so semantics stay frame-exact. The Zustand commit
 * that re-renders the transcript is bounded two ways. A batch opened by a
 * lifecycle frame commits on the next animation frame, exactly as #187
 * shipped. A batch opened by a stream-delta frame — text/thinking/toolcall
 * argument deltas or growing tool partial output — waits until at least
 * {@link TRANSCRIPT_FLUSH_MS} has passed since the tab's last visual commit,
 * no matter what the display refresh rate offers: an uncapped visible stream
 * otherwise pays a full Markdown re-parse, reconciliation, and follow-pin
 * forced layout once per animation frame (#481). The wait is a plain timer
 * that skips harmlessly while the document is hidden or the tab's own DOM is
 * not painting (performance plan Phase 1: {@link holdsBatchUnpainted}, fed by
 * RpcTab's `active` prop through `setTabPainting`), with one rAF fast path
 * that flushes paint-aligned once the cap has elapsed; unpainted tabs stay
 * silent because the pending batch simply waits (the #187 property, now
 * tab-painting-aware), and a lifecycle frame that lands on a capped batch
 * flushes it immediately so settled state is never held behind the cap. A
 * non-painting tab still converges its transcript on every message/tool/turn
 * boundary at exactly today's cadence; only delta batches are held.
 */
export const TRANSCRIPT_FLUSH_MS = 100;

/** Command responses nest their payload under `data`. */
const respData = (resp: unknown): unknown =>
  resp !== null &&
  typeof resp === "object" &&
  "data" in resp &&
  resp.data !== null &&
  typeof resp.data === "object"
    ? resp.data
    : resp;

export { respData };

export function createMachinery(
  set: SetState,
  get: GetState,
  api: StoreApi<UiStore>,
): StoreMachinery {
  const patchRpc = (tabId: string, patch: Partial<RpcTabState>): void => {
    set((s) => {
      const tab = s.rpc[tabId];
      if (!tab) return s;
      return { rpc: { ...s.rpc, [tabId]: { ...tab, ...patch } } };
    });
  };

  const invalidateDevicePane = (tabId: string): void => {
    const current = tabRuntimes.get(tabId);
    if (current !== undefined) {
      current.devicePaneRequestGeneration = undefined;
      current.devicePaneInventoryGeneration = undefined;
      current.devicePaneProtocolVersion = undefined;
    }
    const pane = get().rpc[tabId]?.devicePane;
    if (pane === undefined) return;
    patchRpc(tabId, {
      devicePane: {
        ...pane, ensure: "idle", state: null, inventory: null, frame: null,
        streamGeneration: pane.streamGeneration + 1,
      },
    });
  };

  const createTabRuntime = (tabId: string): TabRuntime => {
    if (tabRuntimes.has(tabId)) invalidateDevicePane(tabId);
    const runtime = freshTabRuntime();
    tabRuntimes.set(tabId, runtime);
    return runtime;
  };

  const runtime = (tabId: string): TabRuntime =>
    tabRuntimes.get(tabId) ?? createTabRuntime(tabId);

  const patchRuntime = (
    tabId: string,
    patch: Partial<TabRuntime>,
  ): void => {
    const current = tabRuntimes.get(tabId);
    if (current === undefined) return;
    Object.assign(current, patch);
  };

  /**
   * The sidebar glyph cannot read the runtime — `patchRuntime` fires no store
   * update — so park/resume mirrors four booleans into `liveVoice` (#811).
   * Writes a new entry only when one changes and drops the key when all are
   * false, so selectors compare by reference cheaply.
   */
  const syncLiveVoiceBadge = (tabId: string): void => {
    const rt = tabRuntimes.get(tabId);
    const armed = rt?.liveArmed === true;
    const parked = rt?.liveParked === true;
    const pending = (rt?.livePendingFeedback.length ?? 0) > 0;
    const talking = rt?.liveTalking === true;
    const talkLocked = rt?.liveTalkLocked === true;
    const transcribing = rt?.liveBufferedTranscribing === true;
    const turnSplit = rt?.liveTurnSplit === true;
    set((s) => {
      const current = s.liveVoice[tabId];
      if (
        current !== undefined &&
        current.armed === armed &&
        current.parked === parked &&
        current.pending === pending &&
        current.talking === talking &&
        (current.talkLocked === true) === talkLocked &&
        (current.transcribing === true) === transcribing &&
        (current.turnSplit === true) === turnSplit
      )
        return s;
      if (!armed && !parked && !pending && !talking && !talkLocked && !transcribing && !turnSplit) {
        if (current === undefined) return s;
        const next = { ...s.liveVoice };
        delete next[tabId];
        return { liveVoice: next };
      }
      return {
        liveVoice: {
          ...s.liveVoice,
          [tabId]: {
            armed,
            parked,
            pending,
            talking,
            ...(talkLocked ? { talkLocked: true } : {}),
            ...(transcribing ? { transcribing: true } : {}),
            ...(turnSplit ? { turnSplit: true } : {}),
          },
        },
      };
    });
  };

  const discardTabRuntime = (tabId: string): void => {
    invalidateDevicePane(tabId);
    // Phase 1: a closed tab must not leave a stale painting record or a
    // pending deferred usage refresh behind.
    tabPainting.delete(tabId);
    takeDeferredUsageRefresh(tabId);
    const current = tabRuntimes.get(tabId);
    if (current === undefined) return;
    const batch = current.transcriptBatch;
    if (
      batch?.raf !== undefined &&
      typeof window.cancelAnimationFrame === "function"
    )
      window.cancelAnimationFrame(batch.raf);
    if (batch?.timer !== undefined) window.clearTimeout(batch.timer);
    if (current.streamStallTimer !== undefined)
      window.clearInterval(current.streamStallTimer);
    // Live switch side channels die with the runtime; the generation bumps so
    // a relaunch under this tab id can never match a captured generation (#815).
    disposeLiveSwitch(tabId);
    // The process is gone or replaced: its call's mic, buffered capture, and speaker go too.
    if (current.liveBufferedCapture !== undefined) {
      current.liveBufferedCapture.cancelled = true;
      current.liveBufferedCapture.handle?.cancel();
      current.liveBufferedCapture = undefined;
    }
    current.livePeer?.close();
    tabRuntimes.delete(tabId);
  };

  const bumpCompactionUsageGeneration = (tabId: string): number => {
    const generation = ++nextCompactionUsageGeneration;
    patchRuntime(tabId, { compactionUsageGeneration: generation });
    return generation;
  };

  /**
   * True for frames that can only grow the streaming tail: their commits are
   * what the #481 cap throttles. Every other transcript frame is lifecycle —
   * message/tool boundaries and turn ends — and keeps #187's next-frame flush.
   */
  const isStreamDeltaFrame = (frame: unknown): boolean => {
    if (!isObj(frame)) return false;
    if (frame.type === "tool_execution_update") return true;
    if (frame.type !== "message_update") return false;
    const ame = frame.assistantMessageEvent;
    return (
      isObj(ame) &&
      (ame.type === "text_delta" ||
        ame.type === "thinking_delta" ||
        ame.type === "toolcall_delta")
    );
  };

  /**
   * True for streaming delta frames that can be queued raw in `pendingFrames`
   * and coalesced once at drain/flush time rather than reduced per token.
   */
  const isCoalescableDeltaFrame = (frame: unknown): boolean => {
    if (!isObj(frame) || frame.type !== "message_update") return false;
    const ame = frame.assistantMessageEvent;
    if (!isObj(ame)) return false;
    if (ame.type === "text_delta" || ame.type === "thinking_delta") return true;
    return (
      ame.type === "toolcall_delta" &&
      !isObj(ame.partial) &&
      typeof ame.contentIndex === "number" &&
      typeof ame.delta === "string"
    );
  };

  const drainBatch = (batch: TranscriptBatch): RenderItem[] => {
    if (batch.pendingFrames !== undefined && batch.pendingFrames.length > 0) {
      batch.items = reduceEventsBatch(batch.items, batch.pendingFrames);
      batch.pendingFrames.length = 0;
    }
    return batch.items;
  };

  /** Committed items plus anything reduced or queued but not yet flushed. */
  const effectiveItems = (tabId: string): RenderItem[] => {
    const batch = tabRuntimes.get(tabId)?.transcriptBatch;
    if (batch !== undefined) return drainBatch(batch);
    return get().rpc[tabId]?.items ?? [];
  };

  const cancelTranscriptBatch = (tabId: string): void => {
    const batch = tabRuntimes.get(tabId)?.transcriptBatch;
    if (!batch) return;
    patchRuntime(tabId, { transcriptBatch: undefined });
    if (
      batch.raf !== undefined &&
      typeof window.cancelAnimationFrame === "function"
    ) {
      window.cancelAnimationFrame(batch.raf);
    }
    if (batch.timer !== undefined) window.clearTimeout(batch.timer);
  };

  const flushTranscriptBatch = (tabId: string): void => {
    const batch = tabRuntimes.get(tabId)?.transcriptBatch;
    if (!batch) return;
    const items = drainBatch(batch);
    cancelTranscriptBatch(tabId);
    const tab = get().rpc[tabId];
    if (!tab || tab.items === items) return;
    patchRuntime(tabId, { transcriptLastFlushAt: performance.now() });
    patchRpc(tabId, {
      items,
      transcriptRevision: tab.transcriptRevision + 1,
    });
  };

  /** #187's arm, verbatim semantics: one commit on the next animation frame. */
  const armLifecycleBatch = (tabId: string, batch: TranscriptBatch): void => {
    if (typeof window.requestAnimationFrame === "function") {
      batch.raf = window.requestAnimationFrame(() => {
        batch.raf = undefined;
        flushTranscriptBatch(tabId);
      });
    } else {
      batch.timer = window.setTimeout(() => {
        batch.timer = undefined;
        flushTranscriptBatch(tabId);
      }, TRANSCRIPT_FLUSH_MS);
    }
  };

  /**
   * #481's arm for a batch opened by stream deltas. The wake timer owns the
   * cadence: it flushes when the document is visible, and skips (re-arming
   * itself) while hidden, so a background stream paints nothing and converges
   * within one wake after the window returns. The rAF fast path costs one
   * callback per batch: it flushes when the cap has already elapsed, which
   * also converges immediately on the visible edge; while the cap is unmet it
   * is a no-op that never re-arms.
   */
  const armDeltaBatch = (tabId: string, batch: TranscriptBatch): void => {
    const wake = (): void => {
      batch.timer = undefined;
      if (tabRuntimes.get(tabId)?.transcriptBatch === undefined) return;
      // Store tests run under node, where no document exists at all; the
      // repo's convention for renderer globals applies (themes.ts).
      if (holdsBatchUnpainted(tabId)) {
        batch.timer = window.setTimeout(wake, TRANSCRIPT_FLUSH_MS);
        return;
      }
      flushTranscriptBatch(tabId);
    };
    batch.timer = window.setTimeout(wake, TRANSCRIPT_FLUSH_MS);
    if (typeof window.requestAnimationFrame === "function") {
      batch.raf = window.requestAnimationFrame(() => {
        batch.raf = undefined;
        if (tabRuntimes.get(tabId)?.transcriptBatch === undefined) return;
        // Hidden windows never paint from the fast path either (real rAF
        // simply stops firing; this keeps that property deterministic), and
        // neither does a tab whose DOM is not painting (Phase 1). The wake
        // timer owns the batch while unpainted, and never re-arms rAF.
        if (holdsBatchUnpainted(tabId)) return;
        const last = runtime(tabId).transcriptLastFlushAt;
        if (
          last === undefined ||
          performance.now() - last >= TRANSCRIPT_FLUSH_MS
        )
          flushTranscriptBatch(tabId);
      });
    }
  };

  /**
   * Phase 1's report from a mounted tab: is its DOM painting right now?
   * A false→true edge flushes any held delta batch — switching to a tab shows
   * its settled state in the same frame it appears — and runs a usage refresh
   * the background cadence had been holding, exactly once. The true→false
   * edge does nothing: the held-batch machinery already owns the batch, and
   * lifecycle frames keep converging the transcript either way.
   */
  const setTabPainting = (tabId: string, painting: boolean): void => {
    const previous = tabPainting.get(tabId);
    if (previous === painting) return;
    tabPainting.set(tabId, painting);
    if (painting) {
      flushTranscriptBatch(tabId);
      takeDeferredUsageRefresh(tabId)?.();
    }
  };

  const queueTranscriptFrame = (
    tabId: string,
    frame: unknown,
    stall: NoticeItem | null,
  ): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    const current = runtime(tabId).transcriptBatch;
    if (stall === null && isCoalescableDeltaFrame(frame)) {
      if (current) {
        if (current.pendingFrames === undefined) {
          current.pendingFrames = [frame];
        } else {
          current.pendingFrames.push(frame);
        }
        return;
      }
      const batch: TranscriptBatch = {
        items: tab.items,
        pendingFrames: [frame],
      };
      patchRuntime(tabId, { transcriptBatch: batch });
      armDeltaBatch(tabId, batch);
      return;
    }
    const base = current !== undefined ? drainBatch(current) : tab.items;
    const reduced = reduceEvent(base, frame);
    const items = stall ? [...reduced, stall] : reduced;
    const streaming = isStreamDeltaFrame(frame);
    if (current) {
      patchRuntime(tabId, { transcriptBatch: { ...current, items } });
      // Settled state never waits behind a capped batch: a lifecycle frame
      // ending a message, a tool, or a turn commits at once.
      if (!streaming) flushTranscriptBatch(tabId);
      return;
    }
    const batch: TranscriptBatch = { items };
    patchRuntime(tabId, { transcriptBatch: batch });
    if (streaming) armDeltaBatch(tabId, batch);
    else armLifecycleBatch(tabId, batch);
  };

  const appendItem = (tabId: string, item: RenderItem): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    // A pending transcript batch owns the next commit — append onto it so the
    // item keeps its arrival position instead of being overwritten by the flush.
    const batch = tabRuntimes.get(tabId)?.transcriptBatch;
    if (batch) {
      const drained = drainBatch(batch);
      patchRuntime(tabId, {
        transcriptBatch: { ...batch, items: [...drained, item] },
      });
      return;
    }
    patchRpc(tabId, {
      items: [...tab.items, item],
      transcriptRevision: tab.transcriptRevision + 1,
    });
  };
  /**
   * Quiet commands are background sync (heartbeats, usage ticks): their
   * failure means the session is congested, not that it failed. Never paint
   * the session-level failure — one dim, coalesced transcript notice per
   * wedge episode, naming the command still holding the chain when the
   * attribution memory has one (issue #302).
   */
  const noteQuietWedge = (tabId: string, command: string, err: unknown): void => {
    // A teardown must not consume the wedge-episode slot (issue #338).
    if (err instanceof RpcCommandAbandonedError) return;
    const current = runtime(tabId);
    if (current.quietWedgeNotified) return;
    patchRuntime(tabId, { quietWedgeNotified: true });
    const text =
      err instanceof RpcCommandTimeoutError
        ? `background "${command}" timed out after ${formatDuration(err.timeoutMs)} — ${
            err.attribution ?? "no other command in flight"
          }`
        : `background "${command}" failed: ${err instanceof Error ? err.message : String(err)}`;
    appendItem(tabId, noticeItem(text, "info"));
  };

  /** Maps every item; patches only when at least one item actually changed. */
  const patchItems = (
    tabId: string,
    map: (item: RenderItem) => RenderItem,
  ): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    const batch = tabRuntimes.get(tabId)?.transcriptBatch;
    const base = batch !== undefined ? drainBatch(batch) : tab.items;
    const items = base.map(map);
    if (!items.some((item, i) => item !== base[i])) return;
    if (batch) {
      patchRuntime(tabId, { transcriptBatch: { ...batch, items } });
      return;
    }
    patchRpc(tabId, { items, transcriptRevision: tab.transcriptRevision + 1 });
  };



  /**
   * True while the tab has an active council member run — either a live
   * `omp-ui-council` subagent, a running `council-*` task job, or a running
   * council `task` card whose spawns have not settled yet. Escalates the
   * subagent subscription to `"events"` so the inline work-tape trails stream
   * tool calls without opening `SubagentView` first.
   */
  const hasActiveCouncilSubagent = (tabId: string, tab: RpcTabState): boolean => {
    for (const entry of tab.subagents) {
      if (
        entry.agent === COUNCIL_AGENT &&
        (entry.status === "running" || entry.status === "pending")
      ) {
        return true;
      }
    }
    const jobs = tab.asyncJobs;
    if (jobs !== null && jobs.available) {
      for (const job of jobs.running) {
        if (job.type === "task" && (job.id.startsWith("council-") || job.label.startsWith("council-"))) {
          return true;
        }
      }
    }
    const items = effectiveItems(tabId);
    const turnActive = tab.status === "running" || tab.busy === true;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]!;
      if (item.kind === "user") break;
      if (item.kind !== "tool" || !isCouncilTaskItem(item)) continue;
      if (item.status === "running") return true;
      if (turnActive && item.taskAsync === true) {
        const spawns = item.taskSpawns ?? [];
        if (spawns.length === 0) return true;
        const allSettled = spawns.every((spawn) => {
          const sub = tab.subagents.find((s) => s.id === spawn.id);
          if (sub !== undefined) {
            return sub.status !== "running" && sub.status !== "pending";
          }
          const recentJob = jobs?.available
            ? jobs.recent.find((j) => j.agentId === spawn.id || j.id === spawn.id)
            : undefined;
          return recentJob !== undefined && recentJob.status !== "running";
        });
        if (!allSettled) return true;
      }
    }
    return false;
  };

  /**
   * Sends set_subagent_subscription when — and only when — the tab's desired
   * level differs from what the process last heard: "events" while an Agents
   * pane detail view is open or a council wave is actively running, "progress"
   * otherwise (issue #63).
   */
  const syncSubagentSubscription = (tabId: string): void => {
    if (isGuestSession(get().state)) return;
    const tab = get().rpc[tabId];
    if (!tab) return;
    const level =
      tab.selectedSubagent || hasActiveCouncilSubagent(tabId, tab) ? "events" : "progress";
    const runtimeState = runtime(tabId);
    if (tab.subagentAckLevel === level || runtimeState.subagentPendingLevel === level) return;
    patchRuntime(tabId, { subagentPendingLevel: level });
    void runCommand(
      tabId,
      { type: "set_subagent_subscription", level },
      { quiet: true },
    ).then((response) => {
      if (runtime(tabId).subagentPendingLevel === level) {
        patchRuntime(tabId, { subagentPendingLevel: undefined });
      }
      if (response !== null) patchRpc(tabId, { subagentAckLevel: level });
      const current = get().rpc[tabId];
      if (current === undefined) return;
      const desired =
        current.selectedSubagent || hasActiveCouncilSubagent(tabId, current)
          ? "events"
          : "progress";
      if (desired !== level) syncSubagentSubscription(tabId);
    });
  };

  const applyStagedParams = async (
    tabId: string,
    options: { model?: ModelInfo | null; thinkingLevel?: string | null },
  ): Promise<boolean> => {
    const current = get().rpc[tabId];
    if (!current) return false;
    if (
      options.model != null &&
      `${options.model.provider}/${options.model.id}` !==
        (current.model ? `${current.model.provider}/${current.model.id}` : null)
    ) {
      await get().setModel(tabId, options.model);
      if (get().rpc[tabId]?.failure?.command === "set_model") return false;
    }
    if (
      options.thinkingLevel != null &&
      options.thinkingLevel !== (get().rpc[tabId]?.session.thinkingLevel ?? null)
    ) {
      await get().setThinkingLevel(tabId, options.thinkingLevel);
      if (get().rpc[tabId]?.failure?.command === "set_thinking_level") return false;
    }
    return true;
  };

  /**
   * Wait until a launched/relaunched tab's process settles: `ready` (it can
   * take the launch prompt), `error`, or exited. Deliberately NOT the
   * record's `live` field: a fresh spawn registers its record before the
   * child is marked live, so any broadcast landing mid-spawn — commonly the
   * planning session's own turn end after an execute verdict — projects the
   * spawning record as dormant/missing, and treating that as settled aborts
   * the seed dispatch (#622). Process death always arrives through `exited`:
   * `teardownProcess` marks it for both exits and hibernation.
   */
  const pollUntilSettled = (tabId: string): Promise<void> =>
    pollUntil(
      tabId,
      (tab) =>
        tab?.status === "ready" ||
        tab?.status === "error" ||
        get().exited[tabId] !== undefined,
    );

  const acceptsCommands = (tabId: string): boolean => {
    const tab = get().rpc[tabId];
    return (
      tab !== undefined &&
      tab.status !== "starting" &&
      tab.commandAdmissionBlocked !== true
    );
  };

  /**
   * Every store method routes failures here: the tab keeps its status (a
   * rejected `set_model` must not wedge a live session into "error") but the
   * structured failure surfaces instead of vanishing into a swallowed catch.
   * Resolves to the response frame, or `null` — which a real response never is
   * — on failure.
   */
  const runCommand = async (
    tabId: string,
    cmd: SessionCommand,
    opts?: { quiet?: boolean; allowDuringBoot?: boolean; captureId?: (id: string) => void },
  ): Promise<unknown> => {
    if (opts?.allowDuringBoot !== true && opts?.quiet !== true && !acceptsCommands(tabId)) return null;
    const command = typeof cmd.type === "string" ? cmd.type : "unknown";
    try {
      const resp = await get().rpcCommand(tabId, cmd, {
        quiet: opts?.quiet,
        captureId: opts?.captureId,
      });
      // Only an explicit, user-visible success retires a transient failure.
      // Background refreshes must not make a diagnostic disappear, and no
      // command response may hide a fatal boot/process failure.
      const tab = get().rpc[tabId];
      if (
        opts?.quiet !== true &&
        tab?.failure !== undefined &&
        !tab.failure.fatal
      ) {
        patchRpc(tabId, { failure: undefined });
      }
      // Any quiet success proves the queue is draining: re-arm the
      // wedge-episode notice for the next episode (issue #302).
      if (opts?.quiet === true)
        patchRuntime(tabId, { quietWedgeNotified: false });
      return resp;
    } catch (err) {
      const tab = get().rpc[tabId];
      // The process went away; its overlay already says so (issue #338).
      if (err instanceof RpcCommandAbandonedError) return null;
      if (tab?.failure?.fatal) return null;
      // Background sync never paints the session-level failure: one dim,
      // coalesced notice per wedge episode instead (issue #302).
      if (opts?.quiet === true) {
        noteQuietWedge(tabId, command, err);
        return null;
      }
      const timedOut = err instanceof RpcCommandTimeoutError;
      const base = err instanceof Error ? err.message : String(err);
      // Name what was ahead of it in omp's chain: the banner is the surface a
      // user actually reads, and it is the one that lacked attribution (#337).
      const suffix = timedOut ? err.attribution : null;
      const liveState = findRecord(get().state, tabId)?.live;
      patchRpc(tabId, {
        failure: {
          message: timedOut
            ? suffix
              ? `${base} — ${suffix}`
              : base
            : `RPC command "${command}" failed: ${base}`,
          kind: "command",
          fatal: false,
          command,
          ...(timedOut ? { timeoutMs: err.timeoutMs } : {}),
          ...(tab ? { sessionStatus: tab.status } : {}),
          ...(liveState !== undefined ? { liveState } : {}),
          recovery: timedOut
            ? "Prompt-like commands may still complete in the live session. Refresh state before continuing; resending can duplicate work."
            : "Refresh state to confirm the live session before retrying.",
        },
      });
      return null;
    }
  };

  const runBridgeCommand = async (
    tabId: string,
    command: string,
    args: string,
    opts: { quiet?: boolean; allowDuringBoot?: boolean },
  ): Promise<unknown> => {
    if (isGuestSession(get().state)) return null;
    // omp runs an unregistered slash line as ordinary prompt text: a user
    // message and an agent turn. A renderer newer than the host owning the
    // session (a Remote instance viewer) knows bridges that host never
    // loaded, so the catalog — not this build's bridge list — decides.
    const advertised = get().rpc[tabId]?.commands.some((c) => c.name === command) ?? false;
    if (!advertised) return null;
    return runCommand(
      tabId,
      { type: "prompt", message: args === "" ? `/${command}` : `/${command} ${args}` },
      opts,
    );
  };

  /** Polls `rpc[tabId]` until `pred` holds (or the bounded deadline passes). */
  const pollUntil = (
    tabId: string,
    pred: (tab: RpcTabState | undefined) => boolean,
    timeoutMs = 15_000,
  ): Promise<void> => {
    const read = (): RpcTabState | undefined => get().rpc[tabId];
    if (pred(read())) return Promise.resolve();
    // A subscription — not a timer loop — so readiness resolves the moment
    // state changes, with no wall-clock sampling. (new Promise, not
    // withResolvers: the web lib here is ES2022 and the rest of the file
    // builds resolvers this way.)
    return new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => {
        unsubscribe();
        resolve();
      }, timeoutMs);
      const unsubscribe = api.subscribe(() => {
        if (pred(read())) {
          window.clearTimeout(timer);
          unsubscribe();
          resolve();
        }
      });
    });
  };

  const patchSession = (
    tabId: string,
    patch: Partial<SessionRuntime>,
  ): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    patchRpc(tabId, { session: { ...tab.session, ...patch } });
  };

  /**
   * The one place a manual compaction closes. The in-time ack and the late
   * response frame both route here, and the record is cleared first, so a
   * second caller is a no-op instead of a doubled Marker.
   */
  const finishCompaction = (
    tabId: string,
    outcome: CompactionOutcome,
  ): void => {
    const tab = get().rpc[tabId];
    if (tab?.compacting === undefined) return;
    const elapsedMs = Date.now() - tab.compacting.startedAt;
    patchRuntime(tabId, { compactionOutcome: outcome });
    patchRpc(tabId, {
      compacting: undefined,
      // The banner said "may still complete"; it just did. Retire only the
      // compact timeout, never another command's or a fatal one — and never
      // on a `failed` verdict, whose banner or exit overlay owns the story.
      ...(outcome !== "failed" &&
      tab.failure?.kind === "command" &&
      tab.failure.command === "compact"
        ? { failure: undefined }
        : {}),
    });
    if (outcome === "failed") return;
    appendItem(
      tabId,
      // The duration is the slow path's own evidence; a compaction inside the
      // budget reads exactly as it always did.
      markerItem(
        elapsedMs >= RPC_COMMAND_TIMEOUT_MS
          ? `context compacted — ${formatDuration(elapsedMs)}`
          : "context compacted",
        "copper",
      ),
    );
    // A manual ack is sent after the boundary is committed, so one read is
    // already accurate — the same reason the old inline path used
    // `refreshUsage`, not the auto path's convergence retry.
    void refreshUsage(tabId);
  };

  const applyRpcState = (
    tabId: string,
    resp: unknown,
    dispatchedRevs?: { pausedEventRev: number; sleepPreventionEventRev: number; advisorReviewingEventRev: number },
  ): void => {
    const tab = get().rpc[tabId];
    const payload = respData(resp);
    if (!tab || payload === null || typeof payload !== "object") return;
    const rt = runtime(tabId);
    const model = parseModelInfo(field(payload, "model")) ?? tab.model;
    // get_state is a full snapshot: an absent `usageLimit` means the account
    // left both stages, so the merged keep-previous value must be cleared —
    // unlike the partial frames (session_info_update, config_update) that
    // parseSessionRuntime also serves, where key absence carries no meaning.
    const parsed = parseSessionRuntime(payload, tab.session);
    const pausedNewer = dispatchedRevs !== undefined && (rt.pausedEventRev ?? 0) > dispatchedRevs.pausedEventRev;
    const sleepNewer = dispatchedRevs !== undefined && (rt.sleepPreventionEventRev ?? 0) > dispatchedRevs.sleepPreventionEventRev;
    const advisorNewer = dispatchedRevs !== undefined && (rt.advisorReviewingEventRev ?? 0) > dispatchedRevs.advisorReviewingEventRev;
    let nextAdvisors = "advisors" in payload ? parsed.advisors : null;
    if (nextAdvisors !== null) {
      const pending = rt.pendingAdvisorReviewing ?? {};
      const hasPending = Object.keys(pending).length > 0;
      if (hasPending || advisorNewer) {
        const prevByName = new Map(
          (tab.session.advisors ?? []).map((a) => [a.name, a.reviewing]),
        );
        nextAdvisors = nextAdvisors.map((row) => {
          if (Object.hasOwn(pending, row.name)) {
            return { ...row, reviewing: pending[row.name] };
          }
          if (advisorNewer && prevByName.has(row.name)) {
            const prevRev = prevByName.get(row.name);
            return prevRev !== undefined ? { ...row, reviewing: prevRev } : row;
          }
          return row;
        });
      }
      if (hasPending) {
        rt.pendingAdvisorReviewing = {};
      }
      rt.pendingAdvisorReviewingRefresh = false;
    } else if (!("advisors" in payload)) {
      rt.pendingAdvisorReviewing = {};
      rt.pendingAdvisorReviewingRefresh = false;
    }
    const nextSleepPrevention = sleepNewer
      ? tab.session.sleepPrevention
      : "sleepPrevention" in payload
        ? parseSleepPreventionMode(field(payload, "sleepPrevention"))
        : null;
    // `in` alone: a present key — even one valued undefined — counts as
    // reported, and parseSessionRuntime already fell back to previous.
    const session: SessionRuntime = {
      ...parsed,
      paused: pausedNewer ? tab.session.paused : "paused" in payload ? parsed.paused : false,
      sleepPrevention: nextSleepPrevention,
      advisors: nextAdvisors,
      ...("usageLimit" in payload ? {} : { usageLimit: null }),
      ...("fastModeSupported" in payload ? {} : { fastModeSupported: null }),
      ...("advisorEnabled" in payload ? {} : { advisorEnabled: null }),
      ...("extendedContextEnabled" in payload ? {} : { extendedContextEnabled: false }),
      ...("computerActive" in payload ? {} : { computerActive: false }),
    };
    patchRpc(tabId, {
      todos:
        "todoPhases" in payload
          ? parseTodoPhases(field(payload, "todoPhases"))
          : tab.todos,
      model,
      session,
      // #1032: once the converged live model is no longer the fallback
      // candidate — omp reverted to the pin, or any later model change —
      // the credential divergence is over and the chip goes honest again.
      ...(tab.credentialFallback != null &&
      model !== null &&
      `${model.provider}/${model.id}` !== tab.credentialFallback.to
        ? { credentialFallback: null }
        : {}),
    });
    if (model) {
      // get_state reports only the RESOLVED level: persist the selector when
      // the session runs under auto, or every refresh would repin a
      // classification output into the record.
      void backend
        .setSessionModel(
          tabId,
          `${model.provider}/${model.id}`,
          session.thinkingConfigured === "auto" ? "auto" : session.thinkingLevel,
        )
        .catch(() => {});
    }
  };

  const refreshUsage = async (
    tabId: string,
    afterState?: () => void,
  ): Promise<void> => {
    const rt = runtime(tabId);
    const revs = {
      pausedEventRev: rt.pausedEventRev ?? 0,
      sleepPreventionEventRev: rt.sleepPreventionEventRev ?? 0,
      advisorReviewingEventRev: rt.advisorReviewingEventRev ?? 0,
    };
    await Promise.all([
      get()
        .rpcCommand(tabId, { type: "get_state" }, { quiet: true })
        .then((resp) => applyRpcState(tabId, resp, revs))
        .catch(() => {})
        .finally(afterState),
      get()
        .rpcCommand(tabId, { type: "get_session_stats" }, { quiet: true })
        .then((resp) =>
          patchRpc(tabId, { stats: parseSessionStats(respData(resp)) }),
        )
        .catch(() => {}),
    ]);
  };
  /** Stops the armed tab's interval, if any; idempotent. */
  const stopStreamStallTimer = (tabId: string): void => {
    const id = tabRuntimes.get(tabId)?.streamStallTimer;
    if (id !== undefined) window.clearInterval(id);
    patchRuntime(tabId, { streamStallTimer: undefined });
  };

  /**
   * One second, per armed tab (issue #228). Self-terminating: a gone tab,
   * a non-"running" status, a closed response, or a missing checkpoint
   * stops the clock and clears the field; the next frame while "running"
   * re-arms it, so callers only ever arm it.
   */
  const streamStallTick = (tabId: string): void => {
    // Nothing paints while the window is hidden, so nothing reads the stall
    // field; the silence math is checkpoint-based, so the first tick after
    // the window is revealed shows the true number (#858).
    if (typeof document !== "undefined" && document.hidden) return;
    const tab = get().rpc[tabId];
    // The gate is the transcript's own streaming flag: while it is set,
    // deltas would still be routed to that item, so the model owes us
    // frames. A closed response (tool execution, between turns,
    // compaction) is silent by design, and a missing checkpoint means
    // there is no silence to measure (a late joiner cannot time what it
    // never saw) — both stop the clock.
    const streamingOpen =
      tab !== undefined &&
      effectiveItems(tabId).some((i) => i.kind === "assistant" && i.streaming);
    const checkpoint = runtime(tabId).streamCheckpoint;
    if (
      tab === undefined ||
      tab.status !== "running" ||
      !streamingOpen ||
      checkpoint === undefined
    ) {
      stopStreamStallTimer(tabId);
      if (tab !== undefined && tab.streamStallMs !== undefined)
        patchRpc(tabId, { streamStallMs: undefined });
      return;
    }
    const silence = Date.now() - checkpoint.at;
    const next =
      silence >= STREAM_STALL_THRESHOLD_MS
        ? Math.floor(silence / 1000) * 1000
        : undefined;
    if (next !== tab.streamStallMs) patchRpc(tabId, { streamStallMs: next });
  };

  const ensureStreamStallTimer = (tabId: string): void => {
    if (runtime(tabId).streamStallTimer !== undefined) return;
    patchRuntime(tabId, {
      streamStallTimer: window.setInterval(
        () => streamStallTick(tabId),
        STREAM_STALL_TICK_MS,
      ),
    });
  };


  return {
    patchRpc,
    runtime,
    patchRuntime,
    syncLiveVoiceBadge,
    createTabRuntime,
    discardTabRuntime,
    invalidateDevicePane,
    bumpCompactionUsageGeneration,
    patchSession,
    finishCompaction,
    effectiveItems,
    queueTranscriptFrame,
    flushTranscriptBatch,
    setTabPainting,
    applyStagedParams,
    cancelTranscriptBatch,
    appendItem,
    patchItems,
    pollUntilSettled,
    acceptsCommands,
    runCommand,
    runBridgeCommand,
    pollUntil,
    syncSubagentSubscription,
    applyRpcState,
    refreshUsage,
    stopStreamStallTimer,
    ensureStreamStallTimer,
  };
}
