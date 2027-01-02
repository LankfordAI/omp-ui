// Session parameter domain (decomposed for #295): prompting, slash commands,
// and every per-session parameter command — model, advisor, modes, retry,
// compaction, plan, todos, refreshes, subagent drill-down.
import { noteSubagentRuns } from "../../lib/subagent-roster";
import type { ApprovalMode, BackendState, CouncilInitializationStage, ImageAttachment, ServiceTier, SessionCouncilStatus, SessionReference } from "@omp-ui/core/types";
import type { SetSessionCapabilityOverridesResult } from "@omp-ui/core/capabilities";
import type { ArtifactReference, ArtifactRefreshEntry } from "@omp-ui/core/artifacts";
import { withArtifactRefreshContext, withArtifactReferenceContext } from "@omp-ui/core/artifact-references";
import { ADVISOR_STATS_COMMAND } from "@omp-ui/core/advisor-stats";
import { LIMITS_COMMAND } from "@omp-ui/core/limits";
import {
  APPROVAL_BRIDGE_COMMAND,
  DENIAL_REASON_MAX,
  denyApprovalArgs,
} from "@omp-ui/core/approval-bridge";
import { CONTEXT_BREAKDOWN_COMMAND } from "@omp-ui/core/context-breakdown";
import { SESSION_SPEND_COMMAND } from "@omp-ui/core/session-spend";
import {
  COMPOSER_PREDICTIONS_COMMAND,
  COMPOSER_PREDICTIONS_REQUEST_PREFIX,
} from "@omp-ui/core/composer-predictions";
import { STEP_SUMMARIES_COMMAND } from "@omp-ui/core/step-summaries";
import { canChangePreset } from "../../lib/model-presets";
import { isHtmlPlanPath, planMessage } from "@omp-ui/core/plan";
import type { ScheduledPromptRequest } from "@omp-ui/core/scheduled-prompt";
import { parseExperimentProposalTitle } from "@omp-ui/core/autoresearch";
import { approvalReply, parseApprovalPrompt } from "@omp-ui/core/approval";
import { effectiveGuestViewRole, REVIEW_PROSE } from "@omp-ui/core/native-share";
import { DOC_PROSE } from "@omp-ui/core/native-share-docs";
import { canPreviewReview } from "../../lib/review-preview";
import {
  goalOwnsSession as coreGoalOwnsSession,
  guidedGoalPrompt,
  parseGoalState,
} from "@omp-ui/core/goal";
import { guidedRoutinePrompt } from "@omp-ui/core/routine";
import { isOutsideSenderKind } from "@omp-ui/core/fleet";
import { goalDetails } from "../../lib/goal-format";
import {
  VIBE_ARGS_BYTE_LIMIT,
  vibeMessage,
  type VibeCommandRequest,
  type VibeSubcommand,
} from "@omp-ui/core/vibe";
import {
  preciseMessage,
  type PreciseCommandRequest,
  type PreciseSubcommand,
} from "@omp-ui/core/precise";
import { backend, backendFor, displayMessage } from "../../backend";
import { withAnnotationContext, type Annotation } from "@omp-ui/core/annotations";
import { withSessionReferenceContext, type DraftSessionReference } from "../../lib/session-references";
import { withAttachmentRoutingContext } from "../../lib/attachment-routing";
import { withDocumentContext, type DocumentRef } from "../../lib/document-context";
import { mimeForDocumentPath } from "../../lib/clipboard-image";
import { projectKey } from "../../lib/project-key";
import { hasSeenSharePrivacy } from "../../lib/share-privacy";
import { supportsAnonymize } from "../../lib/anonymize";
import { exportViewerNeedsNetwork } from "../../lib/export-html";
import { supportsRestoreQueue } from "../../lib/queue-chip";
import { parseRestoreResult, projectImages, splitQueuedWireText } from "../../lib/queue-restore";
import { arrField, boolField, field, numField, strField } from "../../lib/fields";
import { supportsRpc1992 } from "@omp-ui/core/session-command";
import { readEntryHistory } from "@omp-ui/core/rpc-history";
import { parseSleepPreventionMode } from "../../lib/rpc-types";
import {
  parseModelInfo,
  parseSessionStats,
  parseSubagents,
  parseTodoPhases,
  type ModelInfo,
  type PromptRoute,
  type TodoPhase,
} from "../../lib/rpc-types";
import {
  commandItem,
  historyToItems,
  markerItem,
  noticeItem,
  shellItem,
  shellOutputFields,
  type CommandItem,
  type ShellItem,
} from "../../lib/transcript";
import {
  correlatePromptEntry,
  discardedEntryCount,
  entryUserPrompt,
} from "../../lib/session-rewind";
import {
  parseTreeSnapshot,
  TREE_STATUS_KEY,
  treeNavigateMessage,
  type TreeSnapshot,
} from "@omp-ui/core/session-tree";
import { parseFileSlashInvocation } from "@omp-ui/core/side-commands";
import { randomId, randomUuid } from "../../lib/random-id";
import {
  armLiveTimer,
  bumpLiveVoiceGeneration,
  cancelLiveSwitch,
  cancelLiveTimer,
  claimLiveSwitch,
  clearLiveTimers,
  finishLiveSwitch,
  liveVoiceGeneration,
  planReviewGateKey,
  type LiveSwitchEntry,
  type LiveSwitchRequest,
} from "./live-switch";
import {
  COMPACT_SETTLE_DEADLINE_MS,
  RPC_COMMAND_TIMEOUT_MS,
  RpcCommandAbandonedError,
  isGuestSession,
  dropPlanHandoff,
  peekTabRuntime,
  respData,
  setRewindPrefill,
  takeRewindPrefill,
  type GetState,
  type SetState,
  type StoreMachinery,
  type TabRuntime,
  type Watchers,
} from "./shared";
import { rpcCommandMachinery } from "./rpc-command";
import { effectivePlanEnabled, findInstance, findOwner, findRecord, isChatTab, sessionCwd } from "./view";
import type { SessionCommand } from "@omp-ui/core/session-command";
import {
  appendLiveRecap,
  applyLiveEnd,
  applyLivePhase,
  applyLiveTranscript,
  bufferedUserContextAppends,
  buildLiveInstructions,
  emptyLiveSnapshot,
  resolveLiveWireDialect,
  LIVE_TALK_RELEASE_TAIL_MS,
  LIVE_CONNECT_TIMEOUT_MS,
  type LiveContextAppend,
  type LiveInstructions,
  type LiveSnapshot,
  type LivePlanReviewContext,
  type LiveWireDialect,
} from "@omp-ui/core/live-voice";
import {
  GROK_VOICE_HOST_ONLY_ERROR,
  STENCIL_VOICE_MODEL,
  isHostAudioOnlyLiveModel,
} from "@omp-ui/core/live-voice";
import { IS_ELECTRON } from "../../lib/platform";
import { supportsNativeLive } from "../../lib/live-voice";
import { canOpenLivePeer, openLivePeer, type LivePeer } from "../../lib/live-peer";
import { openSttCapture, sttMicErrorMessage } from "../../lib/stt-capture";
import { markdownPlanReviewText } from "../../lib/plan-review-markdown";
import type { CompactionOutcome, PromptAttachments, RpcTabState, UiStore, WordPredictionFeedback } from "../types";

type HtmlPlanReviewTextFn = (source: string) => string;
let loadedHtmlPlanReviewText: HtmlPlanReviewTextFn | null = null;
let htmlPlanReviewTextPromise: Promise<HtmlPlanReviewTextFn | null> | null = null;
let htmlPlanReviewTextFailed = false;
export function preloadHtmlPlanReviewText(): Promise<HtmlPlanReviewTextFn | null> {
  if (loadedHtmlPlanReviewText !== null) return Promise.resolve(loadedHtmlPlanReviewText);
  if (htmlPlanReviewTextPromise === null) {
    htmlPlanReviewTextFailed = false;
    htmlPlanReviewTextPromise = import("../../lib/plan-review-text")
      .then((m) => {
        loadedHtmlPlanReviewText = m.htmlPlanReviewText;
        return m.htmlPlanReviewText;
      })
      .catch(() => {
        htmlPlanReviewTextFailed = true;
        htmlPlanReviewTextPromise = null;
        return null;
      });
  }
  return htmlPlanReviewTextPromise;
}
export type SessionParamsSlice = Pick<
  UiStore,
  | "advisorDefaults"
  | "acceptApprovalPrompt"
  | "answerApprovalPrompt"
  | "denyApprovalWithReason"
  | "answerProjectRequest"
  | "answerSecretRequestNew"
  | "answerSecretRequestHeld"
  | "revokeSessionSecret"
  | "revokeAllSessionSecrets"
  | "answerExtension"
  | "reconcilePendingDialogs"
  | "sendPrompt"
  | "referenceSession"
  | "abortAgent"
  | "abortAndPrompt"
  | "loadAdvisorDefaults"
  | "setSessionAdvisor"
  | "setSessionSnoozed"
  | "setSessionPinned"
  | "setSessionAutoSettleOnMerge"
  | "refreshPullRequests"
  | "holdPrompt"
  | "cancelHeldPrompt"
  | "sendHeldPromptNow"
  | "setScheduledPrompt"
  | "clearScheduledPrompt"
  | "runScheduledPromptNow"
  | "setSessionApprovalMode"
  | "setSessionCapabilityOverrides"
  | "setAdvisorModel"
  | "setModel"
  | "setThinkingLevel"
  | "setSteeringMode"
  | "setFollowUpMode"
  | "promoteQueuedMessage"
  | "editQueuedMessage"
  | "cancelQueuedMessage"
  | "setInterruptMode"
  | "setAutoCompaction"
  | "setFastMode"
  | "setAgentsPaused"
  | "setSessionSleepPrevention"
  | "startLiveVoice"
  | "parkLiveVoice"
  | "stopLiveVoice"
  | "setLiveTalking"
  | "setLiveTalkLocked"
  | "cancelLiveTalking"
  | "flushLiveTalkMute"
  | "clearLiveError"
  | "abandonStalledLiveConnect"
  | "switchLiveVoice"
  | "reconcileLivePlanReview"
  | "explainPlanVoice"
  | "setSessionServiceTier"
  | "setServiceTier"
  | "setAutoRetry"
  | "abortRetry"
  | "compactSession"
  | "clearSessionContext"
  | "exportHtml"
  | "shareSession"
  | "anonymizeSession"
  | "forkIntoNewTab"
  | "stageRewind"
  | "performRewind"
  | "performNavigate"
  | "stageRewindEntry"
  | "stageForkEntry"
  | "performFork"
  | "stageNavigate"
  | "renameSessionTo"
  | "regenerateSessionTitle"
  | "setPlanMode"
  | "runSlashCommand"
  | "runShellCommand"
  | "abortShellCommands"
  | "predictWord"
  | "sendWordPredictionFeedback"
  | "runGoalCommand"
  | "runGuidedRoutineCommand"
  | "runCouncilCommand"
  | "runVibeCommand"
  | "setPreciseMode"
  | "ensurePreciseMode"
  | "runPreciseCommand"
  | "runHiddenCommand"
  | "setTodos"
  | "refreshState"
  | "refreshStats"
  | "refreshAdvisorStats"
  | "refreshLimits"
  | "refreshApprovalMode"
  | "refreshContextBreakdown"
  | "refreshSessionSpend"
  | "refreshComposerPredictions"
  | "requestComposerPrediction"
  | "refreshStepSummaries"
  | "switchModelPreset"
  | "refreshSubagents"
  | "openSubagent"
  | "closeSubagent"
>;

export interface SessionParamsDeps extends Watchers {
  prepareRpcRelaunch(tabId: string): void;
}

/** Whole parameter actions, including their authoritative registry write. */
const pendingSessionParameterActions = new Map<string, Set<Promise<void>>>();

type LocalCommandResult = false | void | Promise<void>;

interface LocalCommand {
  readonly match: RegExp;
  /** `line` is trimmed; `message` preserves the normalized original slash line. */
  run(tabId: string, get: GetState, line: string, message: string): LocalCommandResult;
}

/** omp's dispatch answer for a command its build does not know (rpc-mode.ts). */
const UNKNOWN_COMMAND_PREFIX = "Unknown command:";

const COUNCIL_STAGE_LABEL: Record<CouncilInitializationStage, string> = {
  resolve: "roster resolution",
  overlay: "model-role overlay creation",
  snapshot: "launch snapshot creation",
  extension: "bridge extension creation",
};

/** What one `/goal` or `/guided-goal` line asks for, before anything is sent. */
type GoalIntent =
  | { kind: "show" }
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "drop" }
  | { kind: "create"; objective: string; budget: number | undefined; replace: boolean }
  | { kind: "guided"; rough: string }
  | { kind: "invalid"; error: string };

const GOAL_SUBCOMMANDS = ["set", "show", "pause", "resume", "drop"] as const;

/**
 * Parses one goal-family line (ADR-0046). The budget rides creation only —
 * `[--budget N] <objective>` — because omp sets a goal's budget when it is
 * created and has no op to change it afterwards.
 */
function parseGoalLine(name: string, args: string): GoalIntent {
  const text = args.trim();
  if (name === "guided-goal") return { kind: "guided", rough: text };
  if (text === "") return { kind: "show" };
  const spaceAt = text.search(/\s/);
  const head = (spaceAt === -1 ? text : text.slice(0, spaceAt)).toLowerCase();
  const rest = spaceAt === -1 ? "" : text.slice(spaceAt + 1).trim();
  if (head === "budget") return { kind: "invalid", error: "Updating a goal budget requires omp 19.8.7 or newer." };
  const sub = GOAL_SUBCOMMANDS.find((candidate) => candidate === head);
  if (sub === undefined) return parseGoalObjective(text, false);
  if (sub === "set") {
    if (rest === "") return { kind: "invalid", error: "Give the goal an objective: /goal set OBJECTIVE." };
    return parseGoalObjective(rest, true);
  }
  if (rest !== "") return { kind: "invalid", error: `/goal ${sub} takes no arguments.` };
  return { kind: sub };
}

function parseGoalObjective(text: string, replace: boolean): GoalIntent {
  if (!/^--budget(?:\s|$)/.test(text)) {
    return { kind: "create", objective: text, budget: undefined, replace };
  }
  const match = /^--budget\s+(\S+)\s+([\s\S]*\S[\s\S]*)$/.exec(text);
  const raw = match?.[1];
  const objective = match?.[2]?.trim();
  const budget = raw !== undefined && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : NaN;
  if (objective === undefined || !Number.isSafeInteger(budget)) {
    return { kind: "invalid", error: "--budget needs a positive whole number of tokens, followed by the objective." };
  }
  return { kind: "create", objective, budget, replace };
}

/** Renderer-owned commands, in the order they take precedence over omp. */
const localCommands: readonly LocalCommand[] = [
  {
    // omp-ui's own /new: a new live session in a new tab, not omp's in-process
    // lineage switch (that stays on the HUD's new-session button and in terminal
    // tabs' TUI). Bare command only — "/new …" still reaches omp verbatim.
    match: /^\/new$/,
    run(tabId, get) {
      // A chat's /new is another chat: it has no project to spawn into.
      if (isChatTab(get().state, tabId)) return get().newChat().then(() => undefined);
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      // A composer only exists for a mounted tab; without one, keep the old path.
      if (tab?.projectCwd === undefined) return false;
      // The spawn rides the tab's owning instance: a remote session gets its
      // successor on the same machine, exactly like the HUD's New button (#927).
      return get()
        .newSession(tab.projectCwd, undefined, tab.instanceId)
        .then(() => undefined);
    },
  },
  // omp-ui's plan toggle: below omp 19.8.3 /plan is TUI-only, so over rpc
  // it would reach the model as literal prompt text and start an agent turn
  // (ADR-0007). On ≥ 19.8.3 this intercept drives native `/plan` instead.
  // Bare forms only — "/plan …" with any other argument still
  // reaches omp verbatim, and a pty tab's TUI owns its own /plan.
  {
    match: /^\/plan(?:\s+on)?$/,
    run(tabId, get) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      // A chat has no plan mode; the toggle must never reach omp.
      if (isChatTab(get().state, tabId)) {
        get().appendNotice(tabId, "Plan mode isn't available in a chat.", "warn");
        return undefined;
      }
      return get().setPlanMode(tabId, true);
    },
  },
  {
    match: /^\/(?:plan\s+off|no-plan)$/,
    run(tabId, get) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      if (isChatTab(get().state, tabId)) {
        get().appendNotice(tabId, "Plan mode isn't available in a chat.", "warn");
        return undefined;
      }
      return get().setPlanMode(tabId, false);
    },
  },
  {
    // omp's goal family is TUI-only as slash text: over rpc a `/goal` line
    // would reach the model as literal prompt text (issue #381). A native tab
    // drives omp's native goal command instead (ADR-0046); a terminal tab's
    // TUI keeps omp's own implementation.
    match: /^\/(?:goal|guided-goal)(?:\s[\s\S]*)?$/,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      return get().runGoalCommand(tabId, line);
    },
  },
  {
    match: /^\/guided-routine(?:\s[\s\S]*)?$/,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      return get().runGuidedRoutineCommand(tabId, line);
    },
  },
  {
    // omp's /vibe is TUI-only: over rpc the line would reach the model as
    // literal prompt text (issue #683). A native tab drives the root vibe
    // bridge instead; a terminal tab's TUI keeps omp's own implementation.
    match: /^\/vibe(?:\s[\s\S]*)?$/i,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      return get().runVibeCommand(tabId, line);
    },
  },
  {
    // omp 19.6.0's /precise is TUI-only: over rpc the line would reach the model
    // as literal prompt text (issue #1747). A native tab drives the root precise
    // bridge instead; a terminal tab's TUI keeps omp's own implementation.
    match: /^\/precise(?:\s[\s\S]*)?$/i,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      return get().runPreciseCommand(tabId, line);
    },
  },
  {
    // omp's /btw is TUI-only: over rpc the line would reach the model as
    // literal prompt text (issue #682). A native tab dispatches omp's native
    // `btw` command instead (issue #775); a terminal tab's TUI keeps omp's
    // own implementation.
    match: /^\/btw(?:\s[\s\S]*)?$/,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      return get().runSideQuestionCommand(tabId, line);
    },
  },
  // omp-ui's autoresearch surfaces (ADR-0030, #567): `start` is the New
  // experiment dialog (its own agent interview with text), `lab` the Lab.
  // Bare `/autoresearch`, `off`, `clear`, and anything else stay omp's own
  // command and reach it verbatim with the normal command lifecycle; a
  // terminal tab's TUI keeps omp's dashboard for all of them.
  {
    // Bare `start` opens the New experiment dialog; `start <text>` starts the
    // experiment interview in this tab with the text as the rough description
    // (issue #567) — the /guided-goal shape.
    match: /^\/autoresearch\s+start(?:\s+[\s\S]+)?$/i,
    run(tabId, get, line) {
      if (get().state?.experimentsEnabled !== true) return false;
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      const text = line.replace(/^\/autoresearch\s+start/i, "").trim();
      if (text === "") {
        get().openExperimentDialog(tab.projectCwd, tab.instanceId);
        return;
      }
      return get().startExperimentInterview(tab.projectCwd, tab.instanceId, text, tabId);
    },
  },
  {
    match: /^\/autoresearch\s+lab$/i,
    run(tabId, get) {
      if (get().state?.experimentsEnabled !== true) return false;
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      get().openLab(tab.projectCwd, tab.instanceId, { tabId });
    },
  },
  {
    // Native project sessions use their process's captured Council state,
    // never current Settings. Terminal tabs and Chats keep the ordinary path.
    match: /^\/council(?:\s[\s\S]*)?$/,
    run(tabId, get, _line, message) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui" || isChatTab(get().state, tabId)) return false;
      return get().runCouncilCommand(tabId, message);
    },
  },
  {
    // The capabilities viewer's MCP tab owns the /mcp list surface. Bare
    // forms only — every other subcommand (reauth, add, …) works over rpc
    // and reaches omp verbatim with the normal command lifecycle. The viewer
    // opens at the session's own working tree — a worktree session's
    // checkout (#325) — falling back to the tab's project root when no
    // record is loaded yet.
    match: /^\/mcp(?:\s+list)?$/,
    run(tabId, get) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      const scopeCwd = sessionCwd(findRecord(get().state, tabId)) ?? tab?.projectCwd;
      if (scopeCwd === undefined) return false;
      get().openCapabilitiesViewer(scopeCwd, tabId, "mcp", tab?.instanceId ?? null);
    },
  },
  {
    // A file slash command with `side: true` frontmatter (omp ≥ 18.13.0) runs
    // as a side question, as omp's TUI does: it never enters the transcript
    // or steers a running turn (issue #955). Over rpc omp would expand it as
    // an ordinary prompt, so a native tab renders it through the side-commands
    // bridge and asks omp's native btw. Catch-all match: must stay last.
    match: /^\/\S/,
    run(tabId, get, line) {
      const tab = get().tabs.find((candidate) => candidate.tabId === tabId);
      if (tab?.mode !== "rpc-ui") return false;
      const invocation = parseFileSlashInvocation(line);
      if (invocation === null || !isSideCommand(get().rpc[tabId], invocation.name)) return false;
      return get().runSideCommand(tabId, invocation.name, invocation.args);
    },
  },
];

/**
 * A name the live session runs as a side question: published in the bridge's
 * side set, and resolving in the rpc catalog to a file command under that
 * exact name — a builtin, alias, skill, or extension command that shadows it
 * keeps the ordinary path, as omp's own first-wins dedupe does (issue #955).
 */
function isSideCommand(rpc: RpcTabState | undefined, name: string): boolean {
  const side = rpc?.sideCommands;
  if (side?.available !== true || !side.commands.includes(name)) return false;
  const command = rpc?.commands.find(
    (c) => c.name === name || (c.aliases?.includes(name) ?? false),
  );
  return command?.source === "file" && command.name === name;
}

export function createSessionParamsSlice(
  set: SetState,
  get: GetState,
  m: StoreMachinery,
  deps: SessionParamsDeps,
): SessionParamsSlice {
  // The bodies moved from the root closure keep their original names.
  const { advisorReply: advisorReplyWatcher, stall: stallContinueWatcher } =
    deps;

  const trackSessionParameterAction = (tabId: string, action: Promise<void>): Promise<void> => {
    const actions = pendingSessionParameterActions.get(tabId) ?? new Set<Promise<void>>();
    actions.add(action);
    pendingSessionParameterActions.set(tabId, actions);
    const remove = (): void => {
      actions.delete(action);
      if (actions.size === 0) pendingSessionParameterActions.delete(tabId);
    };
    void action.then(remove, remove);
    return action;
  };


  const answerExtension = (
    tabId: string,
    request: unknown,
    response: Record<string, unknown>,
  ): void => {
    const tab = get().rpc[tabId];
    if (!tab) return;
    const id =
      request !== null && typeof request === "object" && "id" in request
        ? request.id
        : undefined;
    backend.rpcSend(tabId, {
      type: "extension_ui_response",
      id,
      ...response,
    });
    m.patchRpc(tabId, {
      extensionQueue: tab.extensionQueue.filter((q) => q !== request),
    });
  };

  /**
   * Holds a live approval frame on its tab (issue #681). The OLDEST unanswered
   * frame wins: a second stacked approval while one is held is already counted
   * by main's tracker and reconciles in once the first is answered — replacing
   * the held frame would strand the runner blocked on the older one.
   */
  const acceptApprovalPrompt: SessionParamsSlice["acceptApprovalPrompt"] = (
    tabId,
    prompt,
    frame,
  ) => {
    const held = get().rpc[tabId]?.approvalPrompt;
    if (held !== undefined && held !== null) return; // replayed, or an older frame still waits
    m.patchRpc(tabId, { approvalPrompt: { prompt, frame } });
  };

  /** Answers the held approval with a semantic choice, mapped by core's
   *  approvalReply to the frame's own wire label (issue #883, #950). Exit-guarded
   *  like the experiment proposal; false when none is held, or when the frame
   *  offers no such choice. */
  const answerApprovalPrompt: SessionParamsSlice["answerApprovalPrompt"] = (tabId, choice) => {
    const held = get().rpc[tabId]?.approvalPrompt;
    if (!held) return false;
    const value = approvalReply(held.prompt, choice);
    if (value === null) return false; // before send AND clear: the hold stays answerable
    // The agent is blocked on this reply — clear only after sending. An exited
    // process has nothing to release; the card was still worth showing.
    if (get().exited[tabId] === undefined)
      backend.rpcSend(tabId, {
        type: "extension_ui_response",
        id: strField(held.frame, "id"),
        value,
      });
    m.patchRpc(tabId, { approvalPrompt: null });
    return true;
  };

  /**
   * Reconciles each open rpc tab's blocking-dialog queue against the
   * main-process-owned list on the session summary (issue #555). The record
   * wins: a frame another client answered drops out, a frame this client
   * never received is hydrated, and a late joiner sees the question its
   * sibling is showing. Idempotent — patches only when the id sequence
   * differs, so it is safe to run on every state read. Skipped entirely
   * when the host published no list (undefined), which is not the same
   * claim as "no open dialogs" (ADR-0028 version skew).
   *
   * Compare by `id`, never by object identity: broadcast frames are freshly
   * deserialized each time, while `answerExtension`'s optimistic filter
   * compares by identity against the object currently in the queue — both
   * stay correct because the queue is always internally consistent.
   *
   * A second client answering a frame main already settled is harmless and
   * deliberately unhandled: the protocol has no "revise", so the stale
   * `ext_response` forwards, the tracker's delete is a no-op, and the next
   * broadcast corrects the lagging client's queue. No per-answer reservation
   * set like `planAnswerReservations` — a plan verdict spawns an
   * implementation, a dialog answer does not. Do not "fix" this later.
   */
  const reconcilePendingDialogs = (state: BackendState): void => {
    for (const [tabId, tab] of Object.entries(get().rpc)) {
      const rec = findRecord(state, tabId);
      const pending = rec?.pendingDialogs;
      if (pending === undefined) continue;
      // A propose_experiment select is main's generic blocking dialog but the
      // renderer's experimentProposal (issue #567): split it out before the
      // queue compare, or the two lists would disagree on every pass.
      const generic: unknown[] = [];
      let proposalFrame: unknown = undefined;
      let approvalFrame: unknown = undefined;
      for (const frame of pending) {
        if (parseExperimentProposalTitle(strField(frame, "title")) !== null) proposalFrame = frame;
        // An `Allow tool:` select is main's generic blocking dialog but the
        // renderer's approvalPrompt (issue #681): same split, same reason. The
        // OLDEST held frame wins — parallel tool calls can stack — and each
        // answer releases exactly one blocked runner, the next reconciling in.
        else if (
          parseApprovalPrompt(strField(frame, "title"), field(frame, "options"), {
            approval: field(frame, "approval"),
            toolCallId: strField(frame, "toolCallId"),
            parentToolCallId: strField(frame, "parentToolCallId"),
          }) !== null
        ) {
          if (approvalFrame === undefined) approvalFrame = frame;
        } else generic.push(frame);
      }
      const localIds = tab.extensionQueue.map((q) => strField(q, "id"));
      const remoteIds = generic.map((q) => strField(q, "id"));
      if (localIds.length !== remoteIds.length || localIds.some((id, i) => id !== remoteIds[i]))
        m.patchRpc(tabId, { extensionQueue: generic });
      const heldId = tab.experimentProposal === null ? undefined : strField(tab.experimentProposal.frame, "id");
      if (proposalFrame === undefined) {
        // A sibling answered it: drop ours; the dialog bound to it closes itself.
        if (tab.experimentProposal !== null) m.patchRpc(tabId, { experimentProposal: null });
      } else if (strField(proposalFrame, "id") !== heldId) {
        const proposal = parseExperimentProposalTitle(strField(proposalFrame, "title"));
        if (proposal !== null) get().acceptExperimentProposal(tabId, proposal, proposalFrame);
      }
      const heldApprovalId =
        tab.approvalPrompt === null ? undefined : strField(tab.approvalPrompt.frame, "id");
      if (approvalFrame === undefined) {
        if (tab.approvalPrompt !== null) m.patchRpc(tabId, { approvalPrompt: null });
      } else if (strField(approvalFrame, "id") !== heldApprovalId) {
        const prompt = parseApprovalPrompt(
          strField(approvalFrame, "title"),
          field(approvalFrame, "options"),
          {
            approval: field(approvalFrame, "approval"),
            toolCallId: strField(approvalFrame, "toolCallId"),
            parentToolCallId: strField(approvalFrame, "parentToolCallId"),
          },
        );
        if (prompt !== null) m.patchRpc(tabId, { approvalPrompt: { prompt, frame: approvalFrame } });
      }
    }
  };

  /**
   * The one wire-text builder every prompt route shares. Block order, outer
   * to inner (ADR-0092): the artifact refresh block leads, then session
   * references (ADR-0085), then artifact references, then annotation chips
   * (ADR-0077) ahead of the prose; the document block attaches to the prose
   * (ADR-0044) and the image routing suffix stays last, preserving
   * stripAttachmentRoutingContext's terminal round-trip. `imageFiles` are the
   * images' scratch paths on the session's host (issue #993). Session
   * references pick their hint from the receiving session's omp version
   * (#1366): ≥ 19.2.1 advertises archive.transcript, older or unknown keeps
   * the read/archive wording.
   */
  const promptWireText = (
    tabId: string,
    message: string,
    images: readonly ImageAttachment[] | undefined,
    docRefs: readonly DocumentRef[] | undefined,
    annotations: readonly Annotation[] | undefined,
    references: readonly SessionReference[] | undefined,
    imageFiles: readonly string[] | undefined,
    artifactReferences: readonly ArtifactReference[] | undefined,
    refreshes: readonly ArtifactRefreshEntry[] | undefined,
  ): string =>
    withArtifactRefreshContext(
      withAttachmentRoutingContext(
        withDocumentContext(
          withSessionReferenceContext(
            withArtifactReferenceContext(
              withAnnotationContext(message, annotations ?? []),
              artifactReferences ?? [],
            ),
            references ?? [],
            get().rpc[tabId]?.capabilities?.ompVersion ?? null,
          ),
          docRefs ?? [],
        ),
        images?.length ?? 0,
        imageFiles,
      ),
      refreshes ?? [],
    );

  const referenceSession: SessionParamsSlice["referenceSession"] = async (targetTabId, sourceTabId) => {
    const state = get().state;
    const target = findOwner(state, targetTabId);
    const source = findOwner(state, sourceTabId);
    if (target === undefined || source === undefined) return;
    const title = source.record.title;
    if (sourceTabId === targetTabId) {
      get().appendNotice(targetTabId, "a session cannot reference itself", "warn");
      return;
    }
    // Same-machine only (issue #984): the path names a file on the source's
    // owner, so a target owned by any other instance could never open it.
    if (source.instanceId !== target.instanceId) {
      const machine =
        source.instanceId === null
          ? "This computer"
          : (findInstance(state, source.instanceId)?.nickname ?? source.instanceId);
      get().appendNotice(targetTabId, `“${title}” lives on ${machine}: its transcript is not on this session’s machine, so it cannot be referenced here`, "warn");
      return;
    }
    if (source.record.sessionId === null) {
      get().appendNotice(targetTabId, `“${title}” has no saved transcript to reference yet`, "warn");
      return;
    }
    let reference: SessionReference | null;
    try {
      reference = await backendFor(source.instanceId).sessionReference(sourceTabId);
    } catch (err) {
      get().appendNotice(targetTabId, `could not reference “${title}”: ${displayMessage(err)}`, "warn");
      return;
    }
    if (reference === null) {
      get().appendNotice(targetTabId, `“${title}” has no saved transcript to reference yet`, "warn");
      return;
    }
    get().queueComposerReferences(targetTabId, [{ ...reference, instanceId: source.instanceId }]);
  };

  /**
   * References parsed back out of a tab's own wire text name sessions on the
   * tab's own host — the only host whose paths they could carry.
   */
  const ownedReferences = (tabId: string, refs: readonly SessionReference[]): DraftSessionReference[] => {
    const instanceId = findOwner(get().state, tabId)?.instanceId ?? null;
    return refs.map((ref) => ({ ...ref, instanceId }));
  };

  const restoreArtifactReferences = (tabId: string, references: readonly ArtifactReference[]): void => {
    const instanceId = findOwner(get().state, tabId)?.instanceId ?? null;
    if (!get().restoreArtifactReferences(tabId, references.map(reference => ({ ...reference, instanceId })))) {
      // A target changed owner while the host withdrew this prompt. Preserve
      // the exact reference block as recoverable draft prose, never discard it.
      if (references.length > 0) get().queueComposerText(tabId, withArtifactReferenceContext("", references));
    }
  };
  /**
   * A withdrawn prompt's refresh entries return as removable chips (ADR-0092).
   * Unlike grants there is NO prose-dump fallback: a refresh block re-wrapped
   * into mid-message prose lands non-leading and silently unbinds at admission,
   * so an entry that cannot come back as a chip is dropped with a visible warn.
   * A legacy request (pre-ADR-0092 terminal form) has no restorable entry
   * shape at all — it too can only be announced as dropped.
   */
  const restoreQueuedRefreshes = (
    tabId: string,
    refreshes: readonly ArtifactRefreshEntry[],
    legacyRefreshRequestId: string | null,
  ): void => {
    if (!get().restoreArtifactRefreshes(tabId, refreshes) || legacyRefreshRequestId !== null)
      get().appendNotice(tabId, "A queued refresh request could not be restored into this tab and was dropped. Prepare a new refresh from the library.", "warn");
  };
  const admitArtifactReferences = (tabId: string, references: readonly ArtifactReference[] | undefined): boolean => {
    if (!references?.length) return true;
    if (get().state?.artifactLibraryEnabled !== true) {
      get().appendNotice(tabId, "Artifact references are retained, but cannot be sent while the library is off.", "warn");
      return false;
    }
    try { withArtifactReferenceContext("", references); return true; }
    catch (error) { get().reportError(error); return false; }
  };

  /**
   * Writes each prompt image to a scratch file on the machine that owns the
   * session (issue #993), so the agent's tools get a file next to the inline
   * bytes. The frame's `images` already carry what the model sees, so a
   * failure — a joined host older than the channel, a full temp dir — sends
   * the handles-only suffix instead of blocking the prompt. Callers await it
   * only when images exist: a text prompt's frame must leave synchronously.
   */
  const materializeImages = async (
    tabId: string,
    images: readonly ImageAttachment[],
  ): Promise<string[] | undefined> => {
    try {
      return await Promise.all(images.map((image) => backend.attachImage(tabId, image)));
    } catch (err) {
      console.warn("[omp-ui] prompt images not saved as files; sending handles only", err);
      return undefined;
    }
  };

  // The composer may remount (for example, while inspecting a subagent)
  // before the correlated response settles. Retain the lock across that gap.
  const pendingReviews = new Set<string>();
  const sendPrompt = async (
    tabId: string,
    message: string,
    route: PromptRoute = "steer",
    images?: ImageAttachment[],
    docRefs?: DocumentRef[],
    attachments?: PromptAttachments,
  ): Promise<boolean> => {
    if (!m.acceptsCommands(tabId)) return false;
    const annotations = attachments?.annotations;
    const references = attachments?.references;
    const artifactReferences = attachments?.artifactReferences;
    const refreshes = attachments?.refreshes;
    const reviewSelection = attachments?.reviewSelection;
    const sharedDocSelection = attachments?.sharedDocSelection;
    if (sharedDocSelection && (
      message !== DOC_PROSE || route !== "follow_up" || images || docRefs ||
      annotations || references || artifactReferences || refreshes || attachments?.guestAttachmentIds ||
      get().guestRevokedReason || get().docsByDoc[sharedDocSelection.docId]?.hash !== sharedDocSelection.hash
    )) return false;
    if (reviewSelection && (
      message !== REVIEW_PROSE || route !== "follow_up" || images || docRefs ||
      annotations || references || artifactReferences || refreshes || attachments?.guestAttachmentIds ||
      pendingReviews.has(tabId) || !reviewSelection.previewHash ||
      !canPreviewReview(get(), tabId) || get().reviewLocalByTab[tabId]?.preview !== reviewSelection ||
      typeof backend.nativeShareGetReview !== "function"
    )) return false;
    if (!admitArtifactReferences(tabId, artifactReferences)) return false;
    if (route === "advisor_reply" || route === "stall_continue") {
      // omp-ui's own prompt (a late-review answer, a stall continue): it
      // must not title the session and must not re-arm either loop guard —
      // an auto-prompt is not human direction.
    } else {
      // Human direction makes a previously handed-off source active again,
      // even when its immediate hibernation was declined.
      set((state) => ({ handedOffFor: dropPlanHandoff(state.handedOffFor, tabId) }));
      // Titling reads the first substantive prompt, whichever route it took.
      get().setInitialPrompt(tabId, message);
      advisorReplyWatcher.reset(tabId);
      stallContinueWatcher.reset(tabId);
    }
    // Always the `prompt` frame, never `steer`/`follow_up`: only AgentSession.prompt
    // builds the magic-keyword notices (orchestrate/ultrathink/workflowz), so those
    // frames would silently drop the keyword mid-run. `streamingBehavior` is what
    // omp's own TUI passes, and omp ignores it while the agent is idle.
    //
    // An advisor reply rides followUp, not steer: if a turn started between the
    // settle and this send, the reply queues behind it instead of interrupting.
    const streamingBehavior =
      route === "follow_up" || route === "advisor_reply" || route === "stall_continue"
        ? "followUp"
        : "steer";
    const isGuest = get().state?.guestSession != null;
    const guestAttachmentIds = attachments?.guestAttachmentIds;
    const imageFiles = !isGuest && images?.length ? await materializeImages(tabId, images) : undefined;
    const wireMessage = isGuest
      ? withAnnotationContext(message, annotations ?? [])
      : promptWireText(tabId, message, images, docRefs, annotations, references, imageFiles, artifactReferences, refreshes);
    const cmd = {
      type: "prompt" as const,
      message: wireMessage,
      streamingBehavior,
      ...(reviewSelection && { reviewSelection }),
      ...(sharedDocSelection && { sharedDocSelection }),
      ...(isGuest
        ? guestAttachmentIds?.length
          ? { guestAttachmentIds }
          : {}
        : images?.length
          ? { images }
          : {}),
    };
    if (reviewSelection) {
      pendingReviews.add(tabId);
      try {
        return (await m.runCommand(tabId, cmd)) !== null;
      } finally {
        pendingReviews.delete(tabId);
      }
    }
    // `images` is omitted entirely when empty: omp's own client sends no key
    // rather than an empty array, and every byte here is on one JSON line.
    const response = await m.runCommand(tabId, cmd);
    if (response !== null) {
      get().clearArtifactReferences(tabId, artifactReferences ?? []);
      get().clearArtifactRefreshes(tabId, refreshes ?? []);
    }
    // The early title shot does NOT ride the ack: the ack pre-dates omp
    // committing the user message to history, so `/rename` dispatched here
    // finds an empty digest and declines (issue #795). The reducer fires it
    // at the user message's `message_start`, and the first untitled
    // `agent_end` stays the safety net for a prompt whose ack never came.
    return response !== null;
  };

  const abortAgent = async (tabId: string): Promise<void> => {
    const guestSession = get().state?.guestSession ?? null;
    if (guestSession !== null) {
      if (effectiveGuestViewRole(guestSession, tabId) !== "participant") return;
      try {
        const drafts = await backend.nativeShareAbort(tabId);
        get().applyRestoredDrafts(tabId, drafts);
      } catch (err) {
        get().reportError(err);
      }
      void get().refreshState(tabId);
      return;
    }
    const version = get().rpc[tabId]?.capabilities?.ompVersion ?? null;
    if (!supportsRestoreQueue(version)) {
      await m.runCommand(tabId, { type: "abort" });
      return;
    }
    // Esc and both stop controls land here (issue #776): omp withdraws every
    // user-authored steering/follow-up message and aborts the turn in one
    // verb. A rejection is recorded by runCommand and NOTHING is retried —
    // the turn was aborted by omp or it wasn't, and a second `abort` can
    // only duplicate a guess.
    const resp = await m.runCommand(tabId, { type: "abort_and_restore_queue" });
    if (resp === null) return;
    const restored = parseRestoreResult(respData(resp));
    if (restored !== null) {
      // Staging rides the existing composerQueue drain — the identical
      // plumbing rewind's edit-resend uses and the browser pane's hand-back.
      for (const entry of [...restored.steering, ...restored.followUp]) {
        const { text, documents, annotations, references, artifactReferences, refreshes, legacyRefreshRequestId } = splitQueuedWireText(entry.text);
        if (text !== "") get().queueComposerText(tabId, text);
        get().queueComposerAnnotations(tabId, annotations);
        get().queueComposerReferences(tabId, ownedReferences(tabId, references));
        restoreArtifactReferences(tabId, artifactReferences);
        restoreQueuedRefreshes(tabId, refreshes, legacyRefreshRequestId);
        for (const image of entry.images)
          get().queueComposerAttachment(tabId, image, "");
        // Path-only re-attach: zero re-upload; a swept scratch file fails at
        // send with `document not found` and the draft survives for re-pick.
        for (const doc of documents)
          get().queueComposerDocument(
            tabId,
            { type: "document", mimeType: mimeForDocumentPath(doc.path), name: doc.name, path: doc.path },
            "",
          );
      }
      if (restored.imagesDropped)
        m.appendItem(tabId, noticeItem("queued messages returned to the draft without their images — they exceeded the transport limit", "info"));
      if (restored.truncated)
        m.appendItem(tabId, noticeItem("queued messages were cleared — only the oldest fit the transport limit and returned to the draft", "info"));
    }
    // The chip count/list settle now, not at the next turn end (the
    // promoteQueuedMessage `promoted:false` idiom).
    void get().refreshState(tabId);
  };

  const abortAndPrompt = async (
    tabId: string,
    message: string,
    images?: ImageAttachment[],
    docRefs?: DocumentRef[],
    attachments?: PromptAttachments,
  ): Promise<boolean> => {
    if (attachments?.reviewSelection || !m.acceptsCommands(tabId)) return false;
    const annotations = attachments?.annotations;
    const references = attachments?.references;
    const artifactReferences = attachments?.artifactReferences;
    const refreshes = attachments?.refreshes;
    if (!admitArtifactReferences(tabId, artifactReferences)) return false;
    set((state) => ({ handedOffFor: dropPlanHandoff(state.handedOffFor, tabId) }));
    get().setInitialPrompt(tabId, message);
    advisorReplyWatcher.reset(tabId);
    stallContinueWatcher.reset(tabId);
    const isGuest = get().state?.guestSession != null;
    const guestAttachmentIds = attachments?.guestAttachmentIds;
    const type = "abort_and_prompt";
    const imageFiles = !isGuest && images?.length ? await materializeImages(tabId, images) : undefined;
    const wireMessage = isGuest
      ? withAnnotationContext(message, annotations ?? [])
      : promptWireText(tabId, message, images, docRefs, annotations, references, imageFiles, artifactReferences, refreshes);
    const cmd = {
      type: type as "abort_and_prompt",
      message: wireMessage,
      ...(isGuest
        ? guestAttachmentIds?.length
          ? { guestAttachmentIds }
          : {}
        : images?.length
          ? { images }
          : {}),
    };
    // The title shot rides the user message's `message_start` in the
    // reducer, same as `sendPrompt` (issue #795).
    const response = await m.runCommand(tabId, cmd);
    if (response !== null) {
      get().clearArtifactReferences(tabId, artifactReferences ?? []);
      get().clearArtifactRefreshes(tabId, refreshes ?? []);
    }
    return response !== null;
  };

  const loadAdvisorDefaults = async (
    projectCwd: string,
    instanceId: string | null = null,
  ): Promise<void> => {
    const key = projectKey(instanceId, projectCwd);
    if (get().advisorDefaults[key]) return;
    try {
      const defaults = await backendFor(instanceId).getAdvisorDefaults(projectCwd);
      set((s) => ({
        advisorDefaults: { ...s.advisorDefaults, [key]: defaults },
      }));
    } catch {
      // A missing or unreadable omp config is not an error worth a dialog —
      // the toggle just shows no inherited default.
    }
  };

  const setSessionAdvisor = async (
    tabId: string,
    advisor: boolean,
    advisorModel: string | null,
  ): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const tab = get().rpc[tabId];
    const rec = findRecord(get().state, tabId);
    const changedLive =
      rec?.live === "live" &&
      rec.mode === "rpc-ui" &&
      (rec.advisor !== advisor || rec.advisorModel !== advisorModel);
    if (changedLive && tab) {
      const commandIds = rpcCommandMachinery.snapshotPending(tabId, {
        includeQuiet: false,
      });
      const parameterActions = [
        ...(pendingSessionParameterActions.get(tabId) ?? []),
      ];
      const deadline = Date.now() + RPC_COMMAND_TIMEOUT_MS + 1_000;
      m.patchRpc(tabId, { commandAdmissionBlocked: true });
      await m.pollUntil(
        tabId,
        (current) =>
          current !== undefined &&
          [...commandIds].every((id) => !rpcCommandMachinery.hasPending(tabId, id)),
        RPC_COMMAND_TIMEOUT_MS + 1_000,
      );
      const remainingMs = Math.max(0, deadline - Date.now());
      if (parameterActions.length > 0 && remainingMs > 0) {
        await Promise.race([
          Promise.allSettled(parameterActions),
          new Promise<void>((resolve) => window.setTimeout(resolve, remainingMs)),
        ]);
      }
      const current = get().rpc[tabId];
      const commandsRemain =
        current === undefined ||
        [...commandIds].some((id) => rpcCommandMachinery.hasPending(tabId, id));
      const parametersRemain = parameterActions.some((action) =>
        pendingSessionParameterActions.get(tabId)?.has(action),
      );
      if (commandsRemain || parametersRemain) {
        if (current) m.patchRpc(tabId, { commandAdmissionBlocked: false });
        get().reportError("Could not restart the advisor because an in-flight session command did not settle. The session is still running.");
        return;
      }
      deps.prepareRpcRelaunch(tabId);
    }
    try {
      await backend.setSessionAdvisor(tabId, advisor, advisorModel);
    } catch (err) {
      // Changing the advisor relaunches the agent, so a failure here means
      // the session is down, not merely that a setting did not stick. Say
      // that, rather than surfacing the bare IPC error. The relaunch failure
      // policy is unchanged: no claim of success, no auto-resume.
      const reason = err instanceof Error ? err.message : String(err);
      get().reportError(
        advisor ? `Could not enable the advisor: ${reason}\n\nThe agent has stopped — resume the session to continue.` : `Could not disable the advisor: ${reason}\n\nThe agent has stopped — resume the session to continue.`,
      );
    }
  };
  const setSessionSnoozed = async (tabId: string, snoozed: boolean, untilMs: number | null = null): Promise<void> => {
    // Tab-routed in main: a remote-owned session snoozes on its host, and an
    // older host's unknown-channel rejection surfaces here (issue #935).
    // An indefinite snooze keeps the two-argument call, so a host older than
    // timed snooze (#979) still accepts it; a timed one there rejects loudly.
    try {
      if (snoozed && untilMs !== null) await backend.setSessionSnoozed(tabId, true, untilMs);
      else await backend.setSessionSnoozed(tabId, snoozed);
    } catch (err) {
      get().reportError(err);
    }
  };
  const setSessionPinned = async (tabId: string, pinned: boolean): Promise<void> => {
    // Tab-routed like snooze (issue #981): a remote-owned session pins on its
    // host, and an older host's unknown-channel rejection surfaces here.
    try {
      await backend.setSessionPinned(tabId, pinned);
    } catch (err) {
      get().reportError(err);
    }
  };
  // Pull request links (issue #985) live on the owning host; both calls are
  // tab-routed, and an older host's unknown-channel rejection surfaces here.
  const setSessionAutoSettleOnMerge = async (tabId: string, on: boolean | null): Promise<void> => {
    try {
      await backend.setSessionAutoSettleOnMerge(tabId, on);
    } catch (err) {
      get().reportError(err);
    }
  };
  const refreshPullRequests = async (tabId: string): Promise<void> => {
    try {
      await backend.refreshPullRequests(tabId);
    } catch (err) {
      get().reportError(err);
    }
  };
  const holdPrompt = async (
    tabId: string,
    message: string,
    resetAtMs: number,
    images: ImageAttachment[] = [],
    docRefs: DocumentRef[] = [],
    attachments?: PromptAttachments,
  ): Promise<boolean> => {
    if (attachments?.reviewSelection) return false;
    const annotations = attachments?.annotations ?? [];
    const references = attachments?.references ?? [];
    const artifactReferences = attachments?.artifactReferences ?? [];
    const refreshes = attachments?.refreshes ?? [];
    if (!admitArtifactReferences(tabId, artifactReferences)) return false;
    // Send at reset (issue #986): the owning host keeps the prompt — tab-routed,
    // so a remote session's prompt waits on its host — and sends it with the
    // same wire text sendPrompt would have built.
    const imageFiles = images.length ? await materializeImages(tabId, images) : undefined;
    const text = promptWireText(tabId, message, images, docRefs, annotations, references, imageFiles, artifactReferences, refreshes);
    try {
      await backend.holdPrompt(tabId, {
        text,
        preview: message,
        images,
        documents: docRefs.map((doc) => doc.path),
        resetAtMs,
      });
      get().clearArtifactReferences(tabId, artifactReferences);
      get().clearArtifactRefreshes(tabId, refreshes);
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  };
  const cancelHeldPrompt = async (tabId: string): Promise<void> => {
    try {
      const payload = await backend.cancelHeldPrompt(tabId);
      if (payload === null) return;
      // Back into the draft by the queue-restore path (#776): prose, then the
      // documents its block names, then the images.
      const { text, documents, annotations, references, artifactReferences, refreshes, legacyRefreshRequestId } = splitQueuedWireText(payload.text);
      if (text !== "") get().queueComposerText(tabId, text);
      get().queueComposerAnnotations(tabId, annotations);
      get().queueComposerReferences(tabId, ownedReferences(tabId, references));
      restoreArtifactReferences(tabId, artifactReferences);
      restoreQueuedRefreshes(tabId, refreshes, legacyRefreshRequestId);
      for (const image of payload.images) get().queueComposerAttachment(tabId, image, "");
      for (const doc of documents)
        get().queueComposerDocument(tabId, { type: "document", mimeType: mimeForDocumentPath(doc.path), name: doc.name, path: doc.path }, "");
    } catch (err) {
      get().reportError(err);
    }
  };
  const sendHeldPromptNow = async (tabId: string): Promise<void> => {
    try {
      await backend.sendHeldPromptNow(tabId);
    } catch (err) {
      get().reportError(err);
    }
  };
  // Scheduled prompts (issue #987): tab-routed, so a remote session's
  // schedule lives and fires on its host.
  const setScheduledPrompt = async (tabId: string, req: ScheduledPromptRequest): Promise<boolean> => {
    try {
      await backend.setScheduledPrompt(tabId, req);
      return true;
    } catch (err) {
      get().reportError(err);
      return false;
    }
  };
  const clearScheduledPrompt = async (tabId: string): Promise<void> => {
    try {
      await backend.clearScheduledPrompt(tabId);
    } catch (err) {
      get().reportError(err);
    }
  };
  const runScheduledPromptNow = async (tabId: string): Promise<void> => {
    try {
      await backend.runScheduledPromptNow(tabId);
    } catch (err) {
      get().reportError(err);
    }
  };

  const setSessionApprovalMode = async (
    tabId: string,
    mode: ApprovalMode | null,
  ): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const tab = get().rpc[tabId];
    const rec = findRecord(get().state, tabId);
    const changedLive =
      rec?.live === "live" && rec.mode === "rpc-ui" && rec.approvalMode !== mode;
    if (changedLive && tab) {
      // Same drain as setSessionAdvisor: the relaunch must not strand a loud
      // command, and commands still pending means busy, not relaunch.
      const commandIds = rpcCommandMachinery.snapshotPending(tabId, {
        includeQuiet: false,
      });
      const parameterActions = [
        ...(pendingSessionParameterActions.get(tabId) ?? []),
      ];
      const deadline = Date.now() + RPC_COMMAND_TIMEOUT_MS + 1_000;
      m.patchRpc(tabId, { commandAdmissionBlocked: true });
      await m.pollUntil(
        tabId,
        (current) =>
          current !== undefined &&
          [...commandIds].every((id) => !rpcCommandMachinery.hasPending(tabId, id)),
        RPC_COMMAND_TIMEOUT_MS + 1_000,
      );
      const remainingMs = Math.max(0, deadline - Date.now());
      if (parameterActions.length > 0 && remainingMs > 0) {
        await Promise.race([
          Promise.allSettled(parameterActions),
          new Promise<void>((resolve) => window.setTimeout(resolve, remainingMs)),
        ]);
      }
      const current = get().rpc[tabId];
      const commandsRemain =
        current === undefined ||
        [...commandIds].some((id) => rpcCommandMachinery.hasPending(tabId, id));
      const parametersRemain = parameterActions.some((action) =>
        pendingSessionParameterActions.get(tabId)?.has(action),
      );
      if (commandsRemain || parametersRemain) {
        if (current) m.patchRpc(tabId, { commandAdmissionBlocked: false });
        get().reportError("Could not relaunch the session with the new approval mode because an in-flight command did not settle. The session is still running.");
        return;
      }
      deps.prepareRpcRelaunch(tabId);
    }
    try {
      await backend.setSessionApprovalMode(tabId, mode);
    } catch (err) {
      // Changing the approval mode relaunches the agent, so a failure here
      // means the session is down, not merely that a setting did not stick
      // (the advisor's honesty rule at the same seam).
      const reason = err instanceof Error ? err.message : String(err);
      get().reportError(`Could not change the approval mode: ${reason}\n\nThe agent has stopped — resume the session to continue.`);
    }
  };

  const setAdvisorModel = async (
    tabId: string,
    selector: string | null,
  ): Promise<void> => {
    // setSessionAdvisor persists the complete advisor tuple for both this
    // session and the next one; selecting a model also enables the advisor.
    await get().setSessionAdvisor(tabId, true, selector);
  };

  const setModel = async (tabId: string, model: ModelInfo): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const action = (async (): Promise<void> => {
      const resp = await m.runCommand(tabId, {
        type: "set_model",
        provider: model.provider,
        modelId: model.id,
      });
      if (resp === null) return;
      const selected = parseModelInfo(respData(resp)) ?? model;
      m.patchRpc(tabId, { model: selected });
      // Persist the SELECTOR, not the resolved level: under auto the store's
      // thinkingLevel is a classification output, and freezing it here would
      // silently pin the model switch to whatever the last turn resolved to.
      const session = get().rpc[tabId]?.session;
      const thinkingLevel =
        session?.thinkingConfigured === "auto"
          ? "auto"
          : session?.thinkingLevel ?? null;
      await backend.setSessionModel(
        tabId,
        `${selected.provider}/${selected.id}`,
        thinkingLevel,
      );
      // rpc.md: re-read after a model change — the set_model response carries
      // only the selected Model and no model_changed frame is handled here, so
      // this is the convergence point where fastMode* (also per-model) and the
      // session runtime re-sync.
      await refreshState(tabId);
    })();
    await trackSessionParameterAction(tabId, action);
  };

  const setThinkingLevel = async (
    tabId: string,
    level: string,
  ): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const action = (async (): Promise<void> => {
      const resp = await m.runCommand(tabId, {
        type: "set_thinking_level",
        level,
      });
      if (resp === null) return;
      // A concrete set that changes nothing emits no frame, so the store must
      // update optimistically. `auto` flips only the selector — the pill's
      // concrete value stays the current resolved level until the next
      // resolution frame says otherwise. The record stores "auto" verbatim.
      m.patchSession(
        tabId,
        level === "auto"
          ? { thinkingConfigured: "auto" }
          : { thinkingLevel: level, thinkingConfigured: null },
      );
      const model = get().rpc[tabId]?.model;
      await backend.setSessionModel(
        tabId,
        model ? `${model.provider}/${model.id}` : null,
        level,
      );
    })();
    await trackSessionParameterAction(tabId, action);
  };

  const setSteeringMode = async (tabId: string, mode: string): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "set_steering_mode", mode });
    if (resp === null) return;
    m.patchSession(tabId, { steeringMode: mode });
  };

  const setFollowUpMode = async (tabId: string, mode: string): Promise<void> => {
    const resp = await m.runCommand(tabId, {
      type: "set_follow_up_mode",
      mode,
    });
    if (resp === null) return;
    m.patchSession(tabId, { followUpMode: mode });
  };

  const promoteQueuedMessage = async (tabId: string, message: string): Promise<void> => {
    // Loud: a user action. A rejection (older runtime) surfaces as the
    // command failure and nothing else is sent — a `steer` fallback would
    // enqueue a duplicate (omp docs/rpc.md).
    const resp = await m.runCommand(tabId, { type: "promote_queued_message", message });
    if (resp === null) return;
    // promoted:false means it was delivered first — not an error. Re-read
    // state so the chip count and list settle without waiting for a turn end.
    if (boolField(respData(resp), "promoted") === false) void get().refreshState(tabId);
  };

  const editQueuedMessage = async (
    tabId: string,
    message: string,
    queue: "steering" | "followUp",
  ): Promise<void> => {
    const restoringArtifacts = splitQueuedWireText(message).artifactReferences;
    const instanceId = findOwner(get().state, tabId)?.instanceId ?? null;
    if (restoringArtifacts.length > 0 && !get().canRestoreArtifactReferences(tabId, restoringArtifacts.map(reference => ({ ...reference, instanceId })))) return;
    // Loud: a user action. A rejection (older runtime) surfaces as the
    // command failure and nothing else is sent — the same discipline as
    // promoteQueuedMessage, never a fallback verb (issue #776).
    const resp = await m.runCommand(tabId, { type: "remove_queued_message", message, queue });
    if (resp === null) return;
    const data = respData(resp);
    if (boolField(data, "removed") !== true) {
      // Delivered between render and click — not an error (the promote
      // `promoted:false` shape). Re-read so the list settles.
      void get().refreshState(tabId);
      return;
    }
    const { text, documents, annotations, references, artifactReferences, refreshes, legacyRefreshRequestId } = splitQueuedWireText(message);
    if (text !== "") get().queueComposerText(tabId, text);
    get().queueComposerAnnotations(tabId, annotations);
    get().queueComposerReferences(tabId, ownedReferences(tabId, references));
    restoreArtifactReferences(tabId, artifactReferences);
    restoreQueuedRefreshes(tabId, refreshes, legacyRefreshRequestId);
    for (const image of projectImages(arrField(data, "images")))
      get().queueComposerAttachment(tabId, image, "");
    for (const doc of documents)
      get().queueComposerDocument(
        tabId,
        { type: "document", mimeType: mimeForDocumentPath(doc.path), name: doc.name, path: doc.path },
        "",
      );
    if (boolField(data, "imagesDropped") === true)
      m.appendItem(tabId, noticeItem("queued messages returned to the draft without their images — they exceeded the transport limit", "info"));
  };

  const cancelQueuedMessage = async (
    tabId: string,
    message: string,
    queue: "steering" | "followUp",
  ): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "remove_queued_message", message, queue });
    if (resp === null) return;
    if (boolField(respData(resp), "removed") !== true) {
      void get().refreshState(tabId);
    }
  };

  const setInterruptMode = async (tabId: string, mode: string): Promise<void> => {
    const resp = await m.runCommand(tabId, {
      type: "set_interrupt_mode",
      mode,
    });
    if (resp === null) return;
    m.patchSession(tabId, { interruptMode: mode });
  };

  const setAutoCompaction = async (
    tabId: string,
    enabled: boolean,
  ): Promise<void> => {
    const resp = await m.runCommand(tabId, {
      type: "set_auto_compaction",
      enabled,
    });
    if (resp === null) return;
    m.patchSession(tabId, { autoCompactionEnabled: enabled });
  };

  /** The existing RPC+patch body, unchanged: every pre-#719 setFastMode
   *  test rides this path untouched. */
  const setFastModeRpc = async (tabId: string, enabled: boolean): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "set_fast_mode", enabled });
    if (resp === null) return; // failure already recorded; state untouched
    const data = respData(resp);
    m.patchSession(tabId, {
      fastModeEnabled: boolField(data, "enabled") ?? enabled,
      ...(boolField(data, "active") !== undefined
        ? { fastModeActive: boolField(data, "active") === true }
        : {}),
    });
  };

  /**
   * omp's fast mode: `enabled` is the session setting, `active` the computed
   * truth. The response always reports both as computed values, so there is
   * no optimistic patch. A same-value enable is NOT skipped: after a direct
   * Anthropic rejection the setting is already true while `active` is false,
   * and only an explicit enable clears that sticky fallback (rpc.md).
   * Disable doubles as the single off-rail from either tier (issue #719):
   * one set_fast_mode(false) clears the whole family tier entry — priority
   * or ultrafast, the Fireworks provider tier included — and the record's
   * tier selection clears with it.
   */
  const setFastMode = async (tabId: string, enabled: boolean): Promise<void> => {
    if (enabled) return void (await setFastModeRpc(tabId, true));
    const clear = get().setSessionServiceTier(tabId, null);
    await setFastModeRpc(tabId, false);
    await clear;
  };

  const setAgentsPaused = async (tabId: string, paused: boolean): Promise<void> => {
    if (isGuestSession(get().state)) return;
    if (!m.acceptsCommands(tabId)) return;
    const tab = get().rpc[tabId];
    if (!tab || !supportsRpc1992(tab.capabilities?.ompVersion)) return;
    const rt = m.runtime(tabId);
    const seq = (rt.pauseWriteSeq = (rt.pauseWriteSeq ?? 0) + 1);
    const revBefore = rt.pausedEventRev ?? 0;
    m.patchRpc(tabId, { pausePending: true, pauseError: null });
    try {
      const resp = await get().rpcCommand(tabId, { type: "set_paused", paused }, { quiet: true });
      if (m.runtime(tabId) !== rt || rt.pauseWriteSeq !== seq) return;
      const data = respData(resp);
      const confirmed = boolField(data, "paused");
      if (confirmed !== undefined && (rt.pausedEventRev ?? 0) === revBefore) {
        rt.pausedEventRev = (rt.pausedEventRev ?? 0) + 1;
        m.patchSession(tabId, { paused: confirmed });
      }
      m.patchRpc(tabId, { pausePending: false, pauseError: null });
    } catch (err) {
      if (m.runtime(tabId) !== rt || rt.pauseWriteSeq !== seq) return;
      if (err instanceof RpcCommandAbandonedError) return;
      const message = err instanceof Error ? err.message : "Failed to update pause state";
      m.patchRpc(tabId, { pausePending: false, pauseError: message });
      // Reconcile via quiet get_state on ambiguous completion (e.g. timeout).
      const revs = {
        pausedEventRev: rt.pausedEventRev ?? 0,
        sleepPreventionEventRev: rt.sleepPreventionEventRev ?? 0,
        advisorReviewingEventRev: rt.advisorReviewingEventRev ?? 0,
      };
      void get()
        .rpcCommand(tabId, { type: "get_state" }, { quiet: true })
        .then((resp) => m.applyRpcState(tabId, resp, revs))
        .catch(() => {});
    }
  };

  const setSessionSleepPrevention = async (
    tabId: string,
    mode: "off" | "idle" | "display" | "system",
  ): Promise<void> => {
    if (isGuestSession(get().state)) return;
    if (!m.acceptsCommands(tabId)) return;
    const tab = get().rpc[tabId];
    if (!tab || !supportsRpc1992(tab.capabilities?.ompVersion)) return;
    const rt = m.runtime(tabId);
    const prevChain = rt.sleepPreventionChain ?? Promise.resolve();
    const run = async (): Promise<void> => {
      if (m.runtime(tabId) !== rt) return;
      if (isGuestSession(get().state) || !m.acceptsCommands(tabId)) return;
      const curTab = get().rpc[tabId];
      if (!curTab || !supportsRpc1992(curTab.capabilities?.ompVersion)) return;
      const seq = (rt.sleepPreventionWriteSeq = (rt.sleepPreventionWriteSeq ?? 0) + 1);
      m.patchRpc(tabId, { sleepPreventionPending: true, sleepPreventionError: null });
      try {
        const resp = await get().rpcCommand(
          tabId,
          { type: "set_sleep_prevention", mode },
          { quiet: true },
        );
        if (m.runtime(tabId) !== rt || rt.sleepPreventionWriteSeq !== seq) return;
        const confirmed = parseSleepPreventionMode(field(respData(resp), "mode"));
        if (confirmed !== null) {
          rt.sleepPreventionEventRev = (rt.sleepPreventionEventRev ?? 0) + 1;
          m.patchSession(tabId, { sleepPrevention: confirmed });
        }
        m.patchRpc(tabId, { sleepPreventionPending: false, sleepPreventionError: null });
      } catch (err) {
        if (m.runtime(tabId) !== rt || rt.sleepPreventionWriteSeq !== seq) return;
        if (err instanceof RpcCommandAbandonedError) return;
        const message = err instanceof Error ? err.message : "Failed to update sleep prevention";
        m.patchRpc(tabId, { sleepPreventionPending: false, sleepPreventionError: message });
      }
    };
    const nextChain = prevChain.then(run, run);
    rt.sleepPreventionChain = nextChain;
    await nextChain;
  };

  /**
   * omp's live voice (issue #778). omp runs the realtime session and records
   * audio itself; these verbs only dispatch — the truth arrives as the
   * `live_*` frames frame-reduction applies, and each one carries the
   * `supportsNativeLive` gate so an older omp can never dispatch (the
   * side-questions.ts rule: gate both rendering AND dispatch).
   *
   * Park/resume (issue #811): `liveArmed` is the intent, `liveParked` the
   * call-closed-because-unviewed state; the sidebar badge mirrors both.
   */
  const livePatch = (tabId: string, next: LiveSnapshot): void => {
    m.patchRpc(tabId, { live: next });
  };

  // A late view may receive levels before a phase. An unended snapshot still
  // reports a call; a command error does not release that call's ownership.
  const hasLiveCall = (live: LiveSnapshot | null | undefined): live is LiveSnapshot =>
    live != null && !live.ended;

  const liveTalkRequests = new WeakMap<TabRuntime, object>();

  /** An explicit stop disarms everything the park/resume machinery owns
   *  (#811) — shared by the open-call and parked-call stop paths. */
  const clearLiveVoiceState: Partial<TabRuntime> = {
    liveArmed: false,
    liveParked: false,
    liveRecap: [],
    livePendingFeedback: [],
    liveCallSawDelegation: false,
    liveOrphanRestart: false,
    livePendingIncluded: undefined,
    liveReviewTextCache: undefined,
    liveReviewAppliedSourceKey: null,
    liveReviewAutoRequestedGateKey: undefined,
    liveReviewExplicitBriefingKey: undefined,
    liveReviewFailedSourceKey: undefined,
    liveTalking: false,
    liveTalkLocked: false,
    liveBufferedCapture: undefined,
    liveBufferedTranscribing: false,
    liveBufferedRpcTurnSeen: false,
    liveTurnSplit: false,
  };

  /** Exact loaded bytes are projected once per source, never from a second read. */
  const readyLiveReview = (tabId: string, rt: TabRuntime, cache = true): {
    sourceKey: string;
    gateKey: string;
    context: LivePlanReviewContext;
  } | null => {
    const tab = get().rpc[tabId];
    const review = tab?.planReview;
    const sourceKey = tab?.planSourceKey;
    if (tab === undefined || review === null || review === undefined ||
      sourceKey === null || sourceKey === undefined) return null;
    const html = isHtmlPlanPath(review.request.planFilePath);
    const source = html ? tab.planHtml : tab.planText;
    if (source === null || source.trim() === "") return null;
    if (html && (tab.planReadiness?.sourceKey !== sourceKey ||
      tab.planReadiness.status !== "ready" ||
      (review.request.sourceHash !== undefined &&
        tab.planReadiness.identity !== review.request.sourceHash))) return null;
    let text = rt.liveReviewTextCache?.sourceKey === sourceKey
      ? rt.liveReviewTextCache.text : undefined;
    if (text === undefined) {
      if (html && loadedHtmlPlanReviewText === null) {
        void preloadHtmlPlanReviewText().then(() => {
          get().reconcileLivePlanReview(tabId);
        });
        return null;
      }
      try {
        text = html ? loadedHtmlPlanReviewText!(source) : markdownPlanReviewText(source);
      } catch {
        text = "";
      }
      if (cache) m.patchRuntime(tabId, { liveReviewTextCache: { sourceKey, text } });
    }
    if (text.trim() === "") return null;
    return {
      sourceKey,
      gateKey: planReviewGateKey(review),
      context: {
        title: review.request.title,
        planFilePath: review.request.planFilePath,
        text,
        briefOverview: false,
      },
    };
  };

  const publishPlanVoice = (tabId: string): void => {
    const tab = get().rpc[tabId];
    const rt = peekTabRuntime(tabId);
    if (tab === undefined || rt === undefined) return;
    const review = readyLiveReview(tabId, rt, rt.liveArmed === true);
    const ownedElsewhere = hasLiveCall(tab.live) && rt.liveVoiceOwner !== true &&
      rt.liveStartInFlight === undefined;
    const htmlPath = isHtmlPlanPath(tab.planReview?.request.planFilePath);
    const htmlProjectorPending = htmlPath && loadedHtmlPlanReviewText === null && !htmlPlanReviewTextFailed;
    const unavailable = tab.planSourceKey != null && review === null && !htmlProjectorPending &&
      (!htmlPath ||
        tab.planReadiness?.status === "ready" || tab.planReadiness?.status === "failed" ||
        tab.planReadiness?.status === "unavailable");
    const error = ownedElsewhere ? "Live voice is controlled from another view. Stop it and start it here to explain the plan." :
      unavailable ? "The reviewed plan is not available to live voice." :
        tab.planSourceKey == null ? tab.planVoice.error : null;
    const next = {
      ready: review !== null,
      busy: rt.liveStartInFlight !== undefined || rt.liveStopInFlight !== undefined,
      error: tab.planReview === null ? null : error,
    };
    if (tab.planVoice.ready !== next.ready || tab.planVoice.busy !== next.busy ||
      tab.planVoice.error !== next.error) m.patchRpc(tabId, { planVoice: next });
  };

  /** Both the promise slot and its cleanup are scoped to one process lifetime. */
  const trackLiveDispatch = <T>(
    tabId: string,
    rt: TabRuntime,
    field: "liveStartInFlight" | "liveStopInFlight",
    dispatch: Promise<T>,
  ): Promise<T> => {
    const tracked = dispatch.finally(() => {
      if (peekTabRuntime(tabId) === rt && rt[field] === tracked) {
        m.patchRuntime(tabId, { [field]: undefined });
        publishPlanVoice(tabId);
      }
    });
    if (peekTabRuntime(tabId) === rt) {
      m.patchRuntime(tabId, { [field]: tracked });
      publishPlanVoice(tabId);
    }
    return tracked;
  };

  /** Closes the call's peer (mic, speaker, meters) — only the named one when
   *  given, so a late continuation never closes its replacement. */
  const releaseLivePeer = (rt: TabRuntime, peer?: LivePeer): void => {
    const current = rt.livePeer;
    if (current === undefined || (peer !== undefined && current !== peer)) return;
    rt.livePeer = undefined;
    current.close();
  };

  /** Every `live_stop` releases the peer first: omp discards the call, so
   *  the microphone must not outlive the dispatch. */
  const dispatchLiveStop = (tabId: string, rt: TabRuntime): Promise<unknown> => {
    releaseLivePeer(rt);
    return m.runCommand(tabId, { type: "live_stop" }, { quiet: true });
  };

  /** The peer's audio path died mid-call: say so and close omp's half; its
   *  `live_end` folds the recap and parks an armed session as usual. */
  const failLivePeer = (tabId: string, rt: TabRuntime, peer: LivePeer): void => {
    if (rt.livePeer !== peer) return;
    releaseLivePeer(rt, peer);
    const current = get().rpc[tabId]?.live;
    if (peekTabRuntime(tabId) !== rt || !hasLiveCall(current)) return;
    livePatch(tabId, { ...current, error: "the live call's audio connection failed — try again" });
    if (rt.liveStopInFlight === undefined)
      void trackLiveDispatch(tabId, rt, "liveStopInFlight", dispatchLiveStop(tabId, rt));
  };

  /**
   * Opens the call's peer (ADR-0071). `appends` ride the data channel, in
   * order, once the realtime session starts: the model neither speaks from
   * instructions nor reads them back (issues #967, #1001), so the recap and
   * a reviewed plan ride the silent commentary channel, and each stored
   * answer and the plan briefing cue are appended speakable. Null when the
   * mic or peer could not open.
   */
  const openCallPeer = async (
    tabId: string,
    rt: TabRuntime,
    appends: readonly LiveContextAppend[],
    initialDialect: LiveWireDialect,
  ): Promise<LivePeer | null> => {
    let pending = appends;
    let opened: LivePeer | undefined;
    try {
      opened = await openLivePeer({
        initialDialect,
        onSessionStarted: () => {
          if (pending.length === 0 || opened === undefined || rt.livePeer !== opened) return;
          const toSend = pending;
          pending = [];
          for (const append of toSend) opened.sendContextAppend(append);
        },
        onLevels: (input, output) => {
          if (opened !== undefined && rt.livePeer === opened && peekTabRuntime(tabId) === rt)
            get().reportLiveLevels(tabId, input, output);
        },
        onUserTurnDone: () => {
          if (
            opened !== undefined &&
            rt.livePeer === opened &&
            peekTabRuntime(tabId) === rt &&
            rt.liveTalking === true &&
            rt.liveBufferedCapture === undefined &&
            rt.liveTurnSplit !== true
          ) {
            m.patchRuntime(tabId, { liveTurnSplit: true });
            m.syncLiveVoiceBadge(tabId);
          }
        },
        onFailed: () => {
          if (opened !== undefined) failLivePeer(tabId, rt, opened);
        },
      });
    } catch {
      return null;
    }
    return opened;
  };

  const liveAdmitted = (tabId: string): boolean => {
    const tab = get().rpc[tabId];
    return tab !== undefined && tab.status !== "error" && m.acceptsCommands(tabId) &&
      get().exited[tabId] === undefined &&
      supportsNativeLive(tab.capabilities?.ompVersion ?? null);
  };

  const dispatchLiveStart = async (
    tabId: string,
    rt: TabRuntime,
    valid: (startedHere?: boolean) => boolean,
    request?: LiveSwitchRequest,
    opts?: { instructions?: string },
  ): Promise<void> => {
    if (!valid() || !liveAdmitted(tabId) || rt.liveStartInFlight !== undefined) return;
    const preRec = findRecord(get().state, tabId);
    const preLiveCfg = get().liveProviderSettings[preRec?.projectCwd ?? ""];
    const maybeHostAudio =
      preLiveCfg?.model === STENCIL_VOICE_MODEL &&
      !(typeof preLiveCfg.endpoint === "string" && preLiveCfg.endpoint.trim() !== "");
    // #968: the peer opens in THIS renderer — desktop, remote web client, or
    // joined remote-instance tab — and `live_connect` reaches the session
    // host over rpc:send. A client with no WebRTC or microphone (a
    // non-secure origin) never dispatches; render gates already hide the
    // control, this closes the store-level path (handoff, hotkeys).
    if (!maybeHostAudio && !canOpenLivePeer()) return;
    if (rt.liveStopInFlight !== undefined) {
      const stopped = await rt.liveStopInFlight.catch(() => null);
      if (stopped === null || !valid() || !liveAdmitted(tabId)) return;
    }
    if (rt.liveStartInFlight !== undefined || hasLiveCall(get().rpc[tabId]?.live)) return;
    const review = readyLiveReview(tabId, rt);
    if (opts?.instructions === undefined && get().rpc[tabId]?.planReview !== null && review === null) return;
    // Choose speech only now, after all waits, and claim immediately before dispatch.
    const briefOverview = opts?.instructions === undefined && review !== null &&
      get().rpc[tabId]?.planDeferred !== true &&
      (request?.briefOverview === true || rt.liveReviewAutoRequestedGateKey !== review.gateKey);
    const built: LiveInstructions = opts?.instructions !== undefined
      ? { instructions: opts.instructions, pendingUsed: 0, contextAppends: [] }
      : buildLiveInstructions({
          recap: rt.liveRecap,
          pending: rt.livePendingFeedback,
          review: review === null ? undefined : { ...review.context, briefOverview },
        });
    if (!valid() || !liveAdmitted(tabId)) return;
    const generation = liveVoiceGeneration(tabId);
    if (briefOverview && review !== null)
      m.patchRuntime(tabId, { liveReviewAutoRequestedGateKey: review.gateKey });
    const beforeStart = get().rpc[tabId]?.live;
    // One tracked start (ADR-0071): open the peer (microphone + ICE), hand
    // omp its offer, apply the answer. `resp` is omp's success or null;
    // `failure` names why a start that never reached omp's answer failed.
    const start = async (): Promise<{ resp: unknown; failure?: string }> => {
      const rec = findRecord(get().state, tabId);
      const liveSettingsKey = rec?.untrusted === true ? "" : (rec?.projectCwd ?? "");
      const cachedLive = get().liveProviderSettings[liveSettingsKey];
      if (cachedLive?.model === STENCIL_VOICE_MODEL) {
        let hasCodexAuth = false;
        let hasStencilAuth = cachedLive.provider === "stencil";
        if (cachedLive.provider !== "stencil" && cachedLive.provider !== "codex") {
          const oauthStatuses = await get()
            .readProviderOAuth()
            .catch(() => []);
          hasCodexAuth = oauthStatuses.some(
            (p) => p.providerId === "openai-codex" && p.credentials.length > 0,
          );
          hasStencilAuth = oauthStatuses.some(
            (p) => p.providerId === "stencil" && p.credentials.length > 0,
          );
        }
        if (
          isHostAudioOnlyLiveModel({
            liveEndpoint: cachedLive.endpoint,
            liveProvider: cachedLive.provider,
            liveModel: cachedLive.model,
            hasCodexAuth,
            hasStencilAuth,
          })
        ) {
          const tabMeta = get().tabs.find((t) => t.tabId === tabId);
          const isLocalDesktop = tabMeta?.instanceId == null && IS_ELECTRON;
          if (!isLocalDesktop) {
            return { resp: null, failure: GROK_VOICE_HOST_ONLY_ERROR };
          }
          if (
            !valid() ||
            liveVoiceGeneration(tabId) !== generation ||
            !liveAdmitted(tabId) ||
            peekTabRuntime(tabId) !== rt
          ) {
            return { resp: null };
          }
          rt.liveHostAudio = true;
          const starting = m.runCommand(
            tabId,
            { type: "live_start", instructions: built.instructions },
            { quiet: true },
          );
          void get()
            .rpcCommand(tabId, { type: "live_mute", muted: true }, { quiet: true })
            .catch(() => undefined);
          const resp = await starting;
          if (resp === null) {
            rt.liveHostAudio = false;
            return { resp: null };
          }
          return { resp };
        }
      }
      rt.liveHostAudio = false;
      const initialDialect = resolveLiveWireDialect({
        liveEndpoint: cachedLive?.endpoint,
        liveProvider: cachedLive?.provider,
        hasCodexAuth: false,
        hasStencilAuth: false,
      });
      // Kick off settings + OAuth probe concurrently with peer open + live_connect
      // so starting a call adds zero extra awaits before `live_connect` goes out.
      const dialectProbe = Promise.all([
        cachedLive === undefined
          ? get().ensureLiveProviderSetting(liveSettingsKey).catch(() => {})
          : Promise.resolve(),
        get()
          .readProviderOAuth()
          .catch(() => []),
      ]);
      const peer = await openCallPeer(tabId, rt, built.contextAppends, initialDialect);
      if (peer === null) return { resp: null, failure: "live voice could not open the microphone" };
      if (!valid() || liveVoiceGeneration(tabId) !== generation || !liveAdmitted(tabId) ||
        peekTabRuntime(tabId) !== rt) {
        peer.close();
        return { resp: null };
      }
      rt.livePeer = peer;
      const connecting = m.runCommand(
        tabId,
        { type: "live_connect", sdpOffer: peer.offer, instructions: built.instructions },
        { quiet: true },
      );
      // Hold-to-talk (ADR-0070): the connect frame is already on the wire;
      // omp builds the controller synchronously and runs live_mute on the
      // serial tail, so its phase rests at `muted`. The peer's track starts
      // disabled, so nothing is transmitted until a hold. A start that fails
      // before its controller exists answers this with an error — ignored.
      void get().rpcCommand(tabId, { type: "live_mute", muted: true }, { quiet: true }).catch(() => undefined);
      const resp = await connecting;
      const answer = strField(respData(resp), "sdpAnswer");
      const responseProvider = strField(respData(resp), "provider");
      if (resp === null) {
        releaseLivePeer(rt, peer);
        return { resp: null };
      }
      // Refine dialect from live_connect response or cached settings/OAuth without
      // stalling accept() if the background probe hasn't settled yet.
      if (responseProvider !== undefined) {
        const liveCfg = get().liveProviderSettings[liveSettingsKey];
        peer.setDialect(
          resolveLiveWireDialect({
            responseProvider,
            liveEndpoint: liveCfg?.endpoint,
            liveProvider: liveCfg?.provider,
            hasCodexAuth: false,
            hasStencilAuth: false,
          }),
        );
      } else {
        void dialectProbe.then(([, statuses]) => {
          if (rt.livePeer !== peer || peer.dialect === "public") return;
          const liveCfg = get().liveProviderSettings[liveSettingsKey];
          const hasCodexAuth = statuses.some(
            (p) => p.providerId === "openai-codex" && p.credentials.length > 0,
          );
          const hasStencilAuth = statuses.some(
            (p) => p.providerId === "stencil" && p.credentials.length > 0,
          );
          peer.setDialect(
            resolveLiveWireDialect({
              liveEndpoint: liveCfg?.endpoint,
              liveProvider: liveCfg?.provider,
              hasCodexAuth,
              hasStencilAuth,
            }),
          );
        });
      }
      try {
        if (answer === undefined) throw new Error("live_connect returned no sdpAnswer");
        await peer.accept(answer);
      } catch {
        // omp opened its half; close it so a retry is lawful.
        if (peekTabRuntime(tabId) === rt && rt.liveStopInFlight === undefined)
          void trackLiveDispatch(tabId, rt, "liveStopInFlight", dispatchLiveStop(tabId, rt));
        else releaseLivePeer(rt, peer);
        return { resp: null, failure: "the live call's audio connection failed — try again" };
      }
      return { resp };
    };
    const { resp, failure } = await trackLiveDispatch(tabId, rt, "liveStartInFlight", start());
    if (!valid(resp !== null) || liveVoiceGeneration(tabId) !== generation || !liveAdmitted(tabId)) {
      // A late successful call is closed without restoring intent or markers.
      // A new process with the same id is not this call's lifetime.
      if (resp !== null && peekTabRuntime(tabId) === rt && rt.liveStopInFlight === undefined) {
        const closing = get().rpc[tabId]?.live;
        void trackLiveDispatch(tabId, rt, "liveStopInFlight",
          dispatchLiveStop(tabId, rt).then((stopped) => {
            const current = get().rpc[tabId]?.live;
            if (peekTabRuntime(tabId) !== rt || current?.connectionId !== closing?.connectionId)
              return stopped;
            if (stopped === null) {
              m.patchRuntime(tabId, {
                liveReviewFailedSourceKey: get().rpc[tabId]?.planSourceKey ?? null,
              });
              livePatch(tabId, { ...(current ?? emptyLiveSnapshot()), error: "the live voice command could not be sent" });
            } else if (current !== null && current !== undefined) {
              livePatch(tabId, applyLiveEnd(current, null));
            }
            return stopped;
          }));
      }
      return;
    }
    m.patchRuntime(tabId, { liveReviewExplicitBriefingKey: undefined });
    if (resp === null) {
      m.patchRuntime(tabId, { liveReviewFailedSourceKey: review?.sourceKey ?? null });
      livePatch(tabId, { ...emptyLiveSnapshot(), ended: true, error: failure ?? "the live voice command could not be sent" });
      publishPlanVoice(tabId);
      return;
    }
    m.patchRuntime(tabId, {
      liveVoiceOwner: true,
      liveArmed: true,
      liveParked: false,
      liveCallSawDelegation: false,
      liveOrphanRestart: false,
      livePendingIncluded: built.pendingUsed,
      liveReviewAppliedSourceKey: opts?.instructions === undefined ? review?.sourceKey ?? null : null,
      liveReviewFailedSourceKey: undefined,
      liveTalking: false,
      liveTalkLocked: false,
      liveBufferedCapture: undefined,
      liveBufferedTranscribing: false,
      liveBufferedRpcTurnSeen: false,
      liveTurnSplit: false,
    });
    rt.livePeer?.setMicEnabled(false);
    m.syncLiveVoiceBadge(tabId);
    const reported = get().rpc[tabId]?.live;
    livePatch(tabId, {
      ...(reported != null && reported !== beforeStart
        ? reported : applyLivePhase(emptyLiveSnapshot(), "connecting")),
      connectionId: randomUuid(),
    });
    reconcileLivePlanReview(tabId);
    // Connecting watchdog (#827): armed only after the ack, so an ack
    // failure still fails through the sendFailed path above; a phase frame
    // that beat the ack makes the fire a no-op (the guard reads phase).
    {
      const connectGen = liveVoiceGeneration(tabId);
      armLiveTimer(tabId, "connect", LIVE_CONNECT_TIMEOUT_MS, () => {
        if (liveVoiceGeneration(tabId) !== connectGen) return;
        get().abandonStalledLiveConnect(tabId);
      });
    }
  };

  const startLiveVoice = async (tabId: string, opts?: { instructions?: string }): Promise<void> => {
    if (get().activeTabId !== tabId || !liveAdmitted(tabId) || hasLiveCall(get().rpc[tabId]?.live)) return;
    const rt = m.runtime(tabId);
    const generation = liveVoiceGeneration(tabId);
    const sourceKey = get().rpc[tabId]?.planSourceKey ?? null;
    const gateKey = get().rpc[tabId]?.planReview;
    const valid = (): boolean => peekTabRuntime(tabId) === rt &&
      liveVoiceGeneration(tabId) === generation && get().activeTabId === tabId &&
      (opts?.instructions !== undefined ||
        (get().rpc[tabId]?.planSourceKey === sourceKey && get().rpc[tabId]?.planReview === gateKey));
    m.patchRuntime(tabId, { liveReviewFailedSourceKey: undefined });
    await dispatchLiveStart(tabId, rt, valid, undefined, opts);
  };

  /** Fold once and wait for the exact stop. Never let an old ack end a new call. */
  const parkLiveCall = async (tabId: string): Promise<boolean> => {
    if (!liveAdmitted(tabId)) return false;
    const live = get().rpc[tabId]?.live;
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return false;
    if (!hasLiveCall(live)) return true;
    if (rt.liveStopInFlight !== undefined) {
      const resp = await rt.liveStopInFlight.catch(() => null);
      return resp !== null && peekTabRuntime(tabId) === rt;
    }
    if (rt.liveParked === true) return false;
    cancelLiveTimer(tabId, "talkTail");
    cancelLiveTimer(tabId, "orphan");
    liveTalkRequests.delete(rt);
    // Cancel any active buffered STT capture before folding turns so its mic
    // stream never leaks and its unfinished preview never enters the recap.
    cancelBufferedCaptureOnly(tabId, rt);
    const turnsToFold = get().rpc[tabId]?.live?.turns ?? live.turns;
    m.patchRuntime(tabId, {
      liveRecap: appendLiveRecap(rt.liveRecap, turnsToFold),
      liveTalking: false,
      liveTalkLocked: false,
      liveBufferedCapture: undefined,
      liveBufferedTranscribing: false,
      liveTurnSplit: false,
      liveParked: true,
    });
    m.syncLiveVoiceBadge(tabId);
    const resp = await trackLiveDispatch(tabId, rt, "liveStopInFlight", dispatchLiveStop(tabId, rt));
    const current = get().rpc[tabId]?.live;
    if (peekTabRuntime(tabId) !== rt || current === null || current === undefined ||
      current.connectionId !== live.connectionId) return false;
    if (resp === null) {
      m.patchRuntime(tabId, {
        liveParked: false,
        liveReviewFailedSourceKey: get().rpc[tabId]?.planSourceKey ?? null,
      });
      m.syncLiveVoiceBadge(tabId);
      livePatch(tabId, { ...current, error: "the live voice command could not be sent" });
      return false;
    }
    livePatch(tabId, applyLiveEnd(current, null));
    publishPlanVoice(tabId);
    return true;
  };

  const parkLiveVoice = async (tabId: string): Promise<void> => {
    await parkLiveCall(tabId);
  };

  const switchPassValid = (tabId: string, entry: LiveSwitchEntry, request: LiveSwitchRequest, startedHere = false): boolean => {
    const rt = peekTabRuntime(tabId);
    const tab = get().rpc[tabId];
    if (rt === undefined || rt !== entry.runtime || liveVoiceGeneration(tabId) !== entry.generation ||
      !liveAdmitted(tabId) || tab === undefined) return false;
    if (request.mode === "park") return rt.liveVoiceOwner === true && rt.liveArmed === true;
    const intentional = request.briefOverview === true;
    if (!intentional && rt.liveReviewFailedSourceKey !== undefined &&
      rt.liveReviewFailedSourceKey === (tab.planSourceKey ?? null)) return false;
    if (get().activeTabId !== tabId ||
      (!intentional && (rt.liveVoiceOwner !== true || rt.liveArmed !== true)) ||
      (hasLiveCall(tab.live) && rt.liveVoiceOwner !== true && rt.liveStartInFlight === undefined && !startedHere)) return false;
    if (request.reviewKey === null) return tab.planReview === null;
    if (tab.planReview === null) return request.reviewKey === undefined;
    const review = readyLiveReview(tabId, rt);
    return review !== null &&
      (request.reviewKey === undefined ||
        (!tab.planDeferred && request.reviewKey === review.sourceKey));
  };

  const runLiveCallPass = async (tabId: string, entry: LiveSwitchEntry): Promise<void> => {
    const request = entry.request;
    const valid = (startedHere = false): boolean => switchPassValid(tabId, entry, request, startedHere);
    if (!valid()) return;
    const rt = peekTabRuntime(tabId)!;
    if (rt.liveStartInFlight !== undefined) {
      await rt.liveStartInFlight.catch(() => null);
      if (!valid()) return;
    }
    if (rt.liveStopInFlight !== undefined) {
      const stopped = await rt.liveStopInFlight.catch(() => null);
      if (stopped === null || !valid()) return;
    }
    if (request.mode === "park") {
      await parkLiveCall(tabId);
      return;
    }
    if (hasLiveCall(get().rpc[tabId]?.live)) {
      const stopped = await parkLiveCall(tabId);
      if (!stopped || !valid()) return;
    }
    if (!valid() || hasLiveCall(get().rpc[tabId]?.live)) return;
    flushLiveTalkMute(tabId);
    clearLiveTimers(tabId);
    bumpLiveVoiceGeneration(tabId);
    entry.generation = liveVoiceGeneration(tabId);
    await dispatchLiveStart(tabId, rt, valid, request);
  };

  const switchLiveVoice = async (tabId: string, request: LiveSwitchRequest): Promise<void> => {
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return;
    const claimed = claimLiveSwitch(tabId, request, rt);
    if (claimed === "coalesced") return;
    let entry: LiveSwitchEntry | null = claimed;
    do {
      await runLiveCallPass(tabId, entry);
      entry = finishLiveSwitch(tabId, entry);
    } while (entry !== null);
    publishPlanVoice(tabId);
  };

  const reconcileLivePlanReview = (tabId: string): void => {
    const rt = peekTabRuntime(tabId);
    const tab = get().rpc[tabId];
    if (rt === undefined || tab === undefined) return;
    const review = readyLiveReview(tabId, rt);
    publishPlanVoice(tabId);
    // Readiness must queue a replacement even during an old dispatch; the
    // common switch runner waits for that dispatch and its stale-call close.
    if (review === null || tab.planDeferred || get().activeTabId !== tabId ||
      !liveAdmitted(tabId) || rt.liveVoiceOwner !== true || rt.liveArmed !== true ||
      rt.liveReviewFailedSourceKey === review.sourceKey) return;
    const briefOverview = rt.liveReviewAutoRequestedGateKey !== review.gateKey;
    if (rt.liveReviewAppliedSourceKey === review.sourceKey && !briefOverview) return;
    void switchLiveVoice(tabId, { mode: "wake", reviewKey: review.sourceKey });
  };

  const explainPlanVoice = async (tabId: string): Promise<void> => {
    if (!liveAdmitted(tabId) || get().activeTabId !== tabId) return;
    const rt = m.runtime(tabId);
    const tab = get().rpc[tabId]!;
    const review = readyLiveReview(tabId, rt);
    publishPlanVoice(tabId);
    if (review === null || tab.planDeferred) return;
    if (hasLiveCall(tab.live) && rt.liveVoiceOwner !== true && rt.liveStartInFlight === undefined) {
      m.patchRpc(tabId, { planVoice: { ...tab.planVoice, error: "Live voice is controlled from another view. Stop it and start it here to explain the plan." } });
      return;
    }
    if (rt.liveReviewExplicitBriefingKey === review.sourceKey || rt.liveStartInFlight !== undefined) return;
    m.patchRuntime(tabId, {
      liveReviewExplicitBriefingKey: review.sourceKey,
      liveReviewFailedSourceKey: undefined,
    });
    await switchLiveVoice(tabId, { mode: "wake", reviewKey: review.sourceKey, briefOverview: true });
    if (peekTabRuntime(tabId) === rt && rt.liveReviewExplicitBriefingKey === review.sourceKey)
      m.patchRuntime(tabId, { liveReviewExplicitBriefingKey: undefined });
    publishPlanVoice(tabId);
  };

  const stopLiveVoice = async (tabId: string): Promise<void> => {
    if (!supportsNativeLive(get().rpc[tabId]?.capabilities?.ompVersion ?? null)) return;
    const current = get().rpc[tabId]?.live;
    const rt = peekTabRuntime(tabId) ?? (get().rpc[tabId] === undefined ? undefined : m.runtime(tabId));
    if (rt === undefined) return;
    bumpLiveVoiceGeneration(tabId);
    cancelLiveSwitch(tabId);
    clearLiveTimers(tabId);
    const existingStop = rt.liveStopInFlight;
    liveTalkRequests.delete(rt);
    cancelBufferedCaptureOnly(tabId, rt);
    m.patchRuntime(tabId, clearLiveVoiceState);
    m.syncLiveVoiceBadge(tabId);
    publishPlanVoice(tabId);
    // The microphone closes even when omp's call already ended or a stop is out.
    releaseLivePeer(rt);
    if (current === null || current === undefined || current.ended || existingStop !== undefined) return;
    const resp = await trackLiveDispatch(tabId, rt, "liveStopInFlight", dispatchLiveStop(tabId, rt));
    const after = get().rpc[tabId]?.live;
    if (peekTabRuntime(tabId) !== rt || after === null || after === undefined ||
      after.connectionId !== current.connectionId) return;
    if (resp === null) {
      // A stop that never answered must still end the local snapshot:
      // an un-ended wedged call blocks every lawful restart (#827).
      livePatch(tabId, applyLiveEnd(after, "the live voice command could not be sent"));
      return;
    }
    livePatch(tabId, applyLiveEnd(after, null));
  };

  const sendLiveMute = async (tabId: string, rt: TabRuntime, muted: boolean): Promise<void> => {
    const token = {};
    liveTalkRequests.set(rt, token);
    const connectionId = get().rpc[tabId]?.live?.connectionId;
    // The peer's track is the microphone gate (ADR-0071); live_mute keeps
    // omp's phase machine in step with it.
    rt.livePeer?.setMicEnabled(!muted);
    const resp = await m.runCommand(tabId, { type: "live_mute", muted }, { quiet: true });
    if (liveTalkRequests.get(rt) !== token) return; // a newer request owns the outcome
    liveTalkRequests.delete(rt);
    if (resp !== null || peekTabRuntime(tabId) !== rt ||
      get().rpc[tabId]?.live?.connectionId !== connectionId) return;
    // A failed open leaves omp muted: drop the held state. A failed close is
    // only reachable when omp has no controller (the call is gone) or the
    // command timed out; either way the strip says so.
    if (!muted && rt.liveTalking === true) {
      rt.livePeer?.setMicEnabled(false);
      m.patchRuntime(tabId, { liveTalking: false });
      m.syncLiveVoiceBadge(tabId);
    }
    const current = get().rpc[tabId]?.live;
    if (current != null) livePatch(tabId, { ...current, error: "the live voice command could not be sent" });
  };

  const canUseBufferedLiveCapture = (): boolean =>
    get().state?.voiceInputEnabled === true;

  const nextBufferedUserTurnNumber = (tabId: string): number => {
    const turns = get().rpc[tabId]?.live?.turns ?? [];
    let maxTurn = 0;
    for (const t of turns) {
      if (t.role === "user" && t.turn > maxTurn) maxTurn = t.turn;
    }
    return maxTurn + 1;
  };

  const dropBufferedPreview = (tabId: string, turnNumber: number): void => {
    const current = get().rpc[tabId]?.live;
    if (current == null) return;
    const turns = current.turns.filter((t) => !(t.role === "user" && t.turn === turnNumber && !t.final));
    if (turns.length !== current.turns.length) {
      livePatch(tabId, { ...current, turns });
    }
  };

  /** Cancels an active buffered STT capture (closing its mic stream, dropping
   *  its non-final preview, and releasing the half-duplex speaker pause). */
  const cancelBufferedCaptureOnly = (tabId: string, rt: TabRuntime): boolean => {
    const cap = rt.liveBufferedCapture;
    if (cap === undefined) return false;
    cap.cancelled = true;
    cap.handle?.cancel();
    dropBufferedPreview(tabId, cap.turnNumber);
    rt.livePeer?.setSpeakerPaused(false);
    return true;
  };

  const commitBufferedTurn = async (tabId: string, rt: TabRuntime, text: string, turnNumber: number): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed === "") {
      dropBufferedPreview(tabId, turnNumber);
      return;
    }
    const current = get().rpc[tabId]?.live;
    if (peekTabRuntime(tabId) !== rt || !hasLiveCall(current)) return;
    const finalTurn = { role: "user" as const, turn: turnNumber, text: trimmed, final: true };
    // `live.turns` is the source of truth for the open connection; `parkLiveCall`
    // and `live_end` fold `live.turns` into `liveRecap` once on close (avoiding
    // duplicate recap entries).
    livePatch(tabId, applyLiveTranscript(current, finalTurn));
    if (current.connectionId !== null) {
      void get().appendLiveHistory(tabId, current.connectionId, finalTurn);
    }
    const isPlanReview = get().rpc[tabId]?.planReview !== null && get().rpc[tabId]?.planDeferred !== true;
    if (isPlanReview) {
      // ADR-0109 / ADR-0073: plan review forbids delegation; deliver over oai-events
      // with silent `developer` prefix chunks and a trailing `speakable` chunk.
      const appends = bufferedUserContextAppends(trimmed, { speakable: true });
      for (const append of appends) {
        rt.livePeer?.sendContextAppend(append);
      }
      return;
    }
    // ADR-0109: normal coding turn. `session.context.append` never emits
    // `delegation.created` on `quicksilver=v2`, so submit verbatim via ordinary
    // RPC `prompt` and mirror silently on `developer` for voice continuity.
    const devAppends = bufferedUserContextAppends(trimmed, { speakable: false });
    for (const append of devAppends) {
      rt.livePeer?.sendContextAppend(append);
    }
    m.patchRuntime(tabId, { liveBufferedRpcTurnSeen: true });
    const sent = await get().sendPrompt(tabId, trimmed);
    if (!sent && peekTabRuntime(tabId) === rt) {
      m.patchRuntime(tabId, { liveBufferedRpcTurnSeen: false });
    }
  };
  const finishBufferedCapture = async (tabId: string, rt: TabRuntime): Promise<void> => {
    const cap = rt.liveBufferedCapture;
    if (cap === undefined || cap.cancelled) return;
    if (cap.handle === null) {
      // Released while getUserMedia was still opening; finish as soon as it resolves.
      cap.pendingFinish = true;
      return;
    }
    const handle = cap.handle;
    m.patchRuntime(tabId, { liveBufferedTranscribing: true });
    m.syncLiveVoiceBadge(tabId);
    // Capture stops recording as soon as finish() begins; resume local speaker.
    rt.livePeer?.setSpeakerPaused(false);
    let joined: string;
    try {
      joined = await handle.finish();
    } finally {
      if (peekTabRuntime(tabId) === rt && rt.liveBufferedCapture === cap) {
        m.patchRuntime(tabId, {
          liveBufferedCapture: undefined,
          liveBufferedTranscribing: false,
        });
        m.syncLiveVoiceBadge(tabId);
      }
    }
    if (cap.cancelled || peekTabRuntime(tabId) !== rt) return;
    await commitBufferedTurn(tabId, rt, joined, cap.turnNumber);
  };

  const startBufferedCapture = async (tabId: string, rt: TabRuntime): Promise<void> => {
    const turnNumber = nextBufferedUserTurnNumber(tabId);
    const cap: NonNullable<TabRuntime["liveBufferedCapture"]> = {
      handle: null,
      turnNumber,
      phrases: [],
      cancelled: false,
      pendingFinish: false,
    };
    // Keep WebRTC mic muted so quicksilver=v2 server VAD never hears pauses,
    // while pausing local assistant playback (ADR-0087 half-duplex) so the
    // buffered STT microphone never picks up the assistant speaking on speakers.
    rt.livePeer?.setMicEnabled(false);
    rt.livePeer?.setSpeakerPaused(true);
    m.patchRuntime(tabId, {
      liveBufferedCapture: cap,
      liveBufferedTranscribing: false,
      liveTurnSplit: false,
    });
    m.syncLiveVoiceBadge(tabId);
    try {
      const handle = await openSttCapture({
        transcribe: (audioBase64) => backend.transcribeAudio({ audioBase64, language: null }),
        onPhrase: (phrase) => {
          if (cap.cancelled || peekTabRuntime(tabId) !== rt || rt.liveBufferedCapture !== cap) return;
          cap.phrases.push(phrase);
          const current = get().rpc[tabId]?.live;
          if (hasLiveCall(current)) {
            livePatch(
              tabId,
              applyLiveTranscript(current, {
                role: "user",
                turn: cap.turnNumber,
                text: cap.phrases.join(" "),
                final: false,
              }),
            );
          }
        },
        onError: (message) => {
          if (cap.cancelled || peekTabRuntime(tabId) !== rt || rt.liveBufferedCapture !== cap) return;
          cap.cancelled = true;
          dropBufferedPreview(tabId, cap.turnNumber);
          rt.livePeer?.setSpeakerPaused(false);
          m.patchRuntime(tabId, {
            liveTalking: false,
            liveTalkLocked: false,
            liveBufferedCapture: undefined,
            liveBufferedTranscribing: false,
          });
          m.syncLiveVoiceBadge(tabId);
          const current = get().rpc[tabId]?.live;
          if (current != null) livePatch(tabId, { ...current, error: message });
        },
      });
      if (cap.cancelled || peekTabRuntime(tabId) !== rt || rt.liveBufferedCapture !== cap) {
        handle.cancel();
        return;
      }
      cap.handle = handle;
      if (cap.pendingFinish) {
        await finishBufferedCapture(tabId, rt);
      }
    } catch (err) {
      if (cap.cancelled || peekTabRuntime(tabId) !== rt || rt.liveBufferedCapture !== cap) return;
      cap.cancelled = true;
      dropBufferedPreview(tabId, cap.turnNumber);
      rt.livePeer?.setSpeakerPaused(false);
      m.patchRuntime(tabId, {
        liveTalking: false,
        liveTalkLocked: false,
        liveBufferedCapture: undefined,
        liveBufferedTranscribing: false,
      });
      m.syncLiveVoiceBadge(tabId);
      const current = get().rpc[tabId]?.live;
      if (current != null) livePatch(tabId, { ...current, error: sttMicErrorMessage(err) });
    }
  };

  const cancelLiveTalking = (tabId: string): void => {
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return;
    if (cancelBufferedCaptureOnly(tabId, rt)) {
      m.patchRuntime(tabId, {
        liveTalking: false,
        liveTalkLocked: false,
        liveBufferedCapture: undefined,
        liveBufferedTranscribing: false,
      });
      m.syncLiveVoiceBadge(tabId);
      return;
    }
    if (rt.liveTalkLocked === true || rt.liveTalking === true) {
      m.patchRuntime(tabId, { liveTalkLocked: false });
      void setLiveTalking(tabId, false);
    }
  };

  const setLiveTalkLocked = async (tabId: string, locked: boolean): Promise<void> => {
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return;
    if (locked) {
      if (rt.liveTalkLocked === true) return;
      if (
        rt.liveVoiceOwner !== true || rt.liveArmed !== true ||
        rt.liveStartInFlight !== undefined || rt.liveStopInFlight !== undefined ||
        !hasLiveCall(get().rpc[tabId]?.live) || !liveAdmitted(tabId)
      ) return;
      m.patchRuntime(tabId, { liveTalkLocked: true });
      m.syncLiveVoiceBadge(tabId);
      if (rt.liveTalking !== true) {
        await setLiveTalking(tabId, true);
      }
      return;
    }
    if (rt.liveTalkLocked !== true) return;
    m.patchRuntime(tabId, { liveTalkLocked: false });
    m.syncLiveVoiceBadge(tabId);
    if (rt.liveTalking === true) {
      await setLiveTalking(tabId, false);
    }
  };

  const setLiveTalking = async (tabId: string, talking: boolean): Promise<void> => {
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return;
    if (!talking) {
      if (rt.liveTalking !== true) return;
      m.patchRuntime(tabId, { liveTalking: false, liveTalkLocked: false });
      m.syncLiveVoiceBadge(tabId);
      if (rt.liveBufferedCapture !== undefined) {
        await finishBufferedCapture(tabId, rt);
        return;
      }
      if (!hasLiveCall(get().rpc[tabId]?.live)) return;
      const generation = liveVoiceGeneration(tabId);
      armLiveTimer(tabId, "talkTail", LIVE_TALK_RELEASE_TAIL_MS, () => {
        if (peekTabRuntime(tabId) !== rt || liveVoiceGeneration(tabId) !== generation ||
          rt.liveTalking === true) return;
        void sendLiveMute(tabId, rt, true);
      });
      return;
    }
    if (rt.liveVoiceOwner !== true || rt.liveArmed !== true || rt.liveTalking === true ||
      rt.liveStartInFlight !== undefined || rt.liveStopInFlight !== undefined ||
      !hasLiveCall(get().rpc[tabId]?.live) || !liveAdmitted(tabId)) return;
    const micStillOpen = cancelLiveTimer(tabId, "talkTail");
    m.patchRuntime(tabId, { liveTalking: true, liveTurnSplit: false });
    m.syncLiveVoiceBadge(tabId);
    if (canUseBufferedLiveCapture()) {
      await startBufferedCapture(tabId, rt);
      return;
    }
    if (!micStillOpen) await sendLiveMute(tabId, rt, false);
  };

  const flushLiveTalkMute = (tabId: string): void => {
    const rt = peekTabRuntime(tabId);
    if (rt === undefined) return;
    const tailWasPending = cancelLiveTimer(tabId, "talkTail");
    const wasTalking = rt.liveTalking === true;
    const wasLocked = rt.liveTalkLocked === true;
    const bufferedCancelled = cancelBufferedCaptureOnly(tabId, rt);
    if (!tailWasPending && !wasTalking && !wasLocked && !bufferedCancelled) return;
    if (wasTalking || wasLocked || bufferedCancelled || rt.liveTurnSplit === true) {
      m.patchRuntime(tabId, {
        liveTalking: false,
        liveTalkLocked: false,
        liveBufferedCapture: undefined,
        liveBufferedTranscribing: false,
        liveTurnSplit: false,
      });
      m.syncLiveVoiceBadge(tabId);
    }
    rt.livePeer?.setMicEnabled(false);
    if (!bufferedCancelled && hasLiveCall(get().rpc[tabId]?.live) && liveAdmitted(tabId)) {
      void sendLiveMute(tabId, rt, true);
    }
  };
  const clearLiveError = (tabId: string): void => {
    const current = get().rpc[tabId]?.live;
    if (current === null || current === undefined) return;
    if (current.ended) {
      // A dead session leaves nothing worth rendering.
      m.patchRpc(tabId, { live: null });
      return;
    }
    livePatch(tabId, { ...current, error: null });
  };

  /** The connecting watchdog's verdict (#827): a call that acked (or
   *  reported connecting) and never advanced. Locally end it so the pill
   *  reads a restartable error; the owner renderer also sends a best-effort
   *  quiet live_stop so a half-open omp call converges. A later slow phase
   *  frame reopens the snapshot through applyLivePhase on its own. */
  const abandonStalledLiveConnect = (tabId: string): void => {
    const current = get().rpc[tabId]?.live;
    if (current === null || current === undefined) return;
    if (current.ended || current.phase !== "connecting") return;
    const rt = peekTabRuntime(tabId);
    if (rt?.liveParked === true) return;
    livePatch(tabId, applyLiveEnd(current, "the live call did not connect — try again"));
    m.patchRuntime(tabId, { liveParked: false });
    m.syncLiveVoiceBadge(tabId);
    publishPlanVoice(tabId);
    get().reconcileLivePlanReview(tabId);
    if (rt !== undefined && rt.liveVoiceOwner === true && rt.liveStopInFlight === undefined) {
      void trackLiveDispatch(tabId, rt, "liveStopInFlight", dispatchLiveStop(tabId, rt));
    }
  };

  const setSessionServiceTier = async (
    tabId: string,
    tier: ServiceTier | null,
  ): Promise<void> => {
    await backend.setSessionServiceTier(tabId, tier);
  };

  /**
   * Persists and applies this session's capability overrides (issue #1431).
   * The backend reports what happened (`relaunching` means main is draining
   * through the approval-mode relaunch queue); a skills relaunch on a live
   * session is tracked as a session-parameter action so a concurrent
   * parameter change waits for it (the setSessionApprovalMode drain).
   */
  const setSessionCapabilityOverrides = async (
    tabId: string,
    overrides: { mcpServers: Record<string, boolean>; skills: Record<string, boolean> } | null,
  ): Promise<SetSessionCapabilityOverridesResult> => {
    const action = (async (): Promise<SetSessionCapabilityOverridesResult> => {
      try {
        return await backend.setSessionCapabilityOverrides(tabId, overrides);
      } catch (err) {
        console.warn("[capabilities] setSessionCapabilityOverrides failed:", err);
        return { skills: "persisted", mcp: "unconfirmed" };
      }
    })();
    void trackSessionParameterAction(tabId, action.then(() => undefined));
    return action;
  };

  /** The control's tier picks (issue #719). The record write is the
   *  authority — a process that accepts no commands (hibernated, starting)
   *  keeps the record-only contract, its next spawn replaying the tier
   *  through initialCommands. */
  const setServiceTier = async (tabId: string, tier: ServiceTier): Promise<void> => {
    const session = get().rpc[tabId]?.session;
    const wasEnabled = session?.fastModeEnabled ?? false;
    const wasActive = session?.fastModeActive ?? false;
    if (!wasEnabled) {
      // Enabling straight onto the chosen tier: no intermediate priority
      // set through which an ultrafast selection could be declined.
      await get().setSessionServiceTier(tabId, tier);
      if (tier === "priority") return void (await setFastModeRpc(tabId, true));
      if (!m.acceptsCommands(tabId)) return;
      await m.runCommand(tabId, { type: "prompt", message: "/fast ultra" });
      await refreshState(tabId); // get_state re-read: the declined truth converges
      return;
    }
    const recordTier = findRecord(get().state, tabId)?.serviceTier ?? null;
    await get().setSessionServiceTier(tabId, tier);
    if (tier === "ultrafast" && (recordTier !== "ultrafast" || !wasActive)) {
      // Switching to ultrafast while on, or the declined ultrafast retry:
      // the record already says ultrafast, yet the same-value pick sends.
      if (!m.acceptsCommands(tabId)) return;
      await m.runCommand(tabId, { type: "prompt", message: "/fast ultra" });
      await refreshState(tabId);
      return;
    }
    if (tier === "priority" && !wasActive) {
      // The declined retry on the priority rail; from a declined ultrafast
      // record, set_fast_mode(true) names the family's default tier again.
      await setFastModeRpc(tabId, true);
    }
    // tier→priority while active: priority IS what set_fast_mode(true)
    // set, which is already live — a record-only change, replay applies.
  };

  const setAutoRetry = async (tabId: string, enabled: boolean): Promise<void> => {
    await m.runCommand(tabId, { type: "set_auto_retry", enabled });
  };

  const abortRetry = async (tabId: string): Promise<void> => {
    await m.runCommand(tabId, { type: "abort_retry" });
  };

  /**
   * See `UiStore.compactSession`. The response ack is the completion event
   * (#336); when it beats the response budget, the late response frame closes
   * the record from the reducer instead, and this call reports `pending`
   * (issue #625).
   */
  const compactSession = async (
    tabId: string,
    options?: { waitForCompletion?: boolean },
  ): Promise<CompactionOutcome> => {
    const tab = get().rpc[tabId];
    // omp refuses a second compaction outright ("Compaction already in
    // progress"), so a click during one in flight reports, never re-sends.
    if (tab?.compacting !== undefined || !m.acceptsCommands(tabId)) return "failed";
    m.appendItem(tabId, markerItem("compacting context", "copper"));
    m.patchRpc(tabId, { compacting: { startedAt: Date.now() } });
    m.patchRuntime(tabId, { compactionOutcome: undefined });
    const resp = await m.runCommand(tabId, { type: "compact" });
    if (resp !== null) {
      // The id was pending, so the reducer never claimed this observation:
      // this call appends the completion Marker.
      m.finishCompaction(tabId, "acked");
      return "acked";
    }
    // No ack yet, but the chain may still be working: the timeout attribution
    // entry outlives the budget until the response is observed (#302), so it
    // is the authoritative "still coming" signal.
    if (
      m
        .runtime(tabId)
        .timedOutCommands.some((c) => c.command === "compact")
    ) {
      if (options?.waitForCompletion !== true) return "pending";
      await m.pollUntil(
        tabId,
        (t) => t?.compacting === undefined,
        COMPACT_SETTLE_DEADLINE_MS,
      );
      if (get().rpc[tabId]?.compacting !== undefined) return "pending"; // deadline passed
      return m.runtime(tabId).compactionOutcome ?? "failed";
    }
    // Refused outright, or the process left (abandoned): the banner or the
    // exit overlay owns the story; no completion Marker is earned.
    m.finishCompaction(tabId, "failed");
    return "failed";
  };

  /**
   * omp 19.3's clear_context (docs/rpc.md): reset the model's working context
   * in place — session id, title, transcript file and settings all kept. The
   * serial-chain ack returns `{ droppedCount }`; a `session_busy` refusal
   * (streaming turn or foreground bash) surfaces as a notice instead of a
   * silent failure.
   */
  const clearSessionContext = async (tabId: string): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    m.appendItem(tabId, markerItem("clearing context", "copper"));
    const resp = await m.runCommand(tabId, { type: "clear_context" });
    if (resp === null) return; // refused or timed out: the recorded entry tells the story
    const dropped = numField(respData(resp), "droppedCount");
    m.appendItem(
      tabId,
      noticeItem(
        typeof dropped === "number" ? `context cleared — ${dropped} queued message${dropped === 1 ? "" : "s"} dropped` : "context cleared",
        "info",
      ),
    );
  };

  const exportHtml = async (tabId: string): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "export_html" });
    if (resp === null) return;
    const path = strField(respData(resp), "path");
    // omp ≥ 18.14.0 packaged builds load the viewer from the network when the
    // file opens (issue #974), so the notice says so instead of implying a
    // self-contained file.
    const network = exportViewerNeedsNetwork(get().rpc[tabId]?.capabilities?.ompVersion ?? null);
    const text = path === undefined
      ? "export finished"
      : network ? `exported to ${path} — opening it needs network access` : `exported to ${path}`;
    // The path rides the notice as data so the transcript can offer
    // open/reveal without parsing it back out of the text (issue #84).
    m.appendItem(tabId, {
      ...noticeItem(text, "info"),
      ...(path === undefined ? {} : { path }),
    });
  };

  const shareSession = async (tabId: string): Promise<void> => {
    // An unadvertised slash line would reach the model as literal prompt text
    // (runSlashCommand's fallback), so a share with no omp-side command ends
    // here instead (issue #679).
    const advertised = get().rpc[tabId]?.commands.some(
      (c) => c.name === "share" || (c.aliases?.includes("share") ?? false),
    );
    if (!advertised) {
      m.appendItem(tabId, noticeItem("this omp session does not offer /share — update omp to publish the share command", "info"));
      return;
    }
    if (!hasSeenSharePrivacy()) {
      set({ shareConfirmTab: tabId });
      return;
    }
    await get().runSlashCommand(tabId, "/share");
  };

  const anonymizeSession = async (tabId: string): Promise<void> => {
    // Share anonymized (issue #834): the redaction runs entirely inside the
    // installed omp binary — this action only gates on the version floor and
    // surfaces the outcome. The output folder rides the notice as data so the
    // transcript offers open/reveal without parsing it back out of the text
    // (issue #84 pattern).
    if (!supportsAnonymize(get().ompUpdate.installedVersion)) return;
    const result = await backend.anonymizeSession(tabId);
    if (result.ok) {
      m.appendItem(tabId, {
        ...noticeItem("an anonymized copy was written to the session folder", "info"),
        path: result.path,
      });
    } else {
      m.appendItem(tabId, noticeItem(`anonymize failed: ${result.message}`, "warn"));
    }
  };

  const forkIntoNewTab = async (tabId: string): Promise<void> => {
    // Full-fidelity fork (issue #83): the backend copies the transcript
    // into a new lineage and registers it; the source session — this tab
    // included — keeps running untouched. omp's `branch` RPC is the wrong
    // tool here: it rewinds past the last user message in place.
    if (!findRecord(get().state, tabId)) return;
    try {
      const { tabId: forked } = await backend.forkSession(tabId);
      // The fork's record normally arrives by broadcast, but openSession
      // reads it from state — pull state explicitly so a slow broadcast
      // can't strand the new tab.
      set({ state: await backend.getState() });
      await get().openSession(forked);
    } catch (err) {
      get().reportError(err);
    }
  };

  /**
   * The liveness/idle guard every rewind and navigate affordance shares,
   * plus the `get_entries` read the correlation needs (issue #680). Null
   * means the click was refused or the read failed, and the reason has
   * already been reported.
   */
  const readEntriesForRewind = async (
    tabId: string,
    busyMessage = "Rewind needs a live, idle native session. Wait for the turn to finish (or stop it), then try again.",
  ): Promise<Record<string, unknown> | null> => {
    const rec = findRecord(get().state, tabId);
    const tab = get().rpc[tabId];
    // Streaming is refused, not queued: `branch`/`navigateTree` switch the
    // live process in place, and doing it mid-turn races the agent.
    if (
      !rec ||
      rec.mode !== "rpc-ui" ||
      rec.live !== "live" ||
      !m.acceptsCommands(tabId) ||
      !tab ||
      tab.session.isStreaming ||
      tab.status === "running" ||
      tab.busy
    ) {
      get().reportError(busyMessage);
      return null;
    }
    // Direct rpcCommand, never runCommand: an older omp without
    // `get_entries` degrades quietly (the `openSubagent` pattern) — the
    // correlation failure owns the story, not the failure panel.
    const rt = m.runtime(tabId);
    const sessionId = tab.session.sessionId;
    const paged = !isGuestSession(get().state) && supportsRpc1992(tab.capabilities?.ompVersion);
    try {
      const result = await readEntryHistory(
        async (cmd) => {
          const resp = await get().rpcCommand(tabId, cmd, { quiet: true });
          const d = respData(resp);
          if (d === null || typeof d !== "object") {
            throw new Error("Invalid get_entries response");
          }
          return d as Record<string, unknown>;
        },
        paged,
        () => {
          const cur = get().rpc[tabId];
          return (
            m.runtime(tabId) === rt &&
            cur !== undefined &&
            cur.session.sessionId === sessionId &&
            !cur.session.isStreaming &&
            cur.status !== "running"
          );
        },
        (entry) => entry,
      );
      return {
        entries: result.entries,
        leafId: result.leafId,
        truncatedIds: result.truncatedIds,
      };
    } catch {
      get().reportError("Could not match this prompt to a session entry, so nothing was rewound. Refresh the session and try again.");
      return null;
    }
  };
  /**
   * The "rewind here" / "edit and resend" affordance (issue #680). Neither
   * the event stream nor get_messages carries omp entry ids, so the clicked
   * row's position among user items is correlated against the leaf-path
   * entries at click time; a failed correlation refuses the rewind rather
   * than guessing an id. The staged confirmation carries only the resolved
   * entry id — the prompt's visible text/images ride the module-map prefill
   * because staging→confirm can outlive a stream tick.
   */
  const stageRewind = async (
    tabId: string,
    itemIndex: number,
    editResend: boolean,
  ): Promise<void> => {
    // Guard first: a refused click reports the reason, whatever the
    // transcript looks like at the instant of the click.
    const data = await readEntriesForRewind(tabId);
    if (data === null) return;
    const items = get().rpc[tabId]?.items;
    const clicked = items?.filter((i) => i.kind === "user")[itemIndex];
    if (items === undefined || clicked === undefined || clicked.kind !== "user") return;
    const entryId = correlatePromptEntry(
      items,
      arrField(data, "entries"),
      field(data, "leafId"),
      itemIndex,
    );
    if (entryId === null) {
      get().reportError("Could not match this prompt to a session entry, so nothing was rewound. Refresh the session and try again.");
      return;
    }
    // Rows strictly after the clicked user row: what the dialog counts as
    // discarded. (The clicked prompt's own later siblings on the path.)
    const clickedAt = items.indexOf(clicked);
    const laterTurns = Math.max(0, items.length - clickedAt - 1);
    setRewindPrefill(tabId, {
      text: clicked.text,
      // Visible prose only — omp's raw entry text still carries @-routing
      // context; the images are omp's re-encoded mime types. Documents
      // re-send by scratch path: the file already lives on the owner (ADR-0044).
      images: clicked.images ?? [],
      documents: clicked.documents ?? [],
      annotations: clicked.annotations ?? [],
      references: clicked.references ?? [],
      artifactReferences: clicked.artifactReferences ?? [],
      artifactRefreshes: clicked.artifactRefreshes ?? [],
    });
    get().stageLifecycleConfirmation({
      kind: "rewind",
      tabId,
      entryId,
      laterTurns,
      editResend,
    });
  };

  /**
   * The navigator's rewind: same effect, but the entry id comes from the
   * tree itself, so no positional correlation runs (issue #680). The entry
   * must still be a user message — `branch` throws on anything else.
   */
  const stageRewindEntry = async (
    tabId: string,
    entryId: string,
    editResend: boolean,
  ): Promise<void> => {
    const data = await readEntriesForRewind(tabId);
    if (data === null) return;
    const prompt = entryUserPrompt(arrField(data, "entries"), entryId);
    if (prompt === null) {
      get().reportError("Could not match this prompt to a session entry, so nothing was rewound. Refresh the session and try again.");
      return;
    }
    const laterTurns =
      discardedEntryCount(
        arrField(data, "entries"),
        field(data, "leafId"),
        entryId,
      ) ?? 0;
    setRewindPrefill(tabId, prompt);
    get().stageLifecycleConfirmation({
      kind: "rewind",
      tabId,
      entryId,
      laterTurns,
      editResend,
    });
  };

  /** The tree row's "fork from here" (issue #717): the entry id rides straight
   *  to omp's `fork`, so — like stageRewindEntry — no positional correlation
   *  runs; the entry must exist and be a message (`fork` throws otherwise),
   *  and the dialog counts the turns the current branch gives up. */
  const stageForkEntry = async (tabId: string, entryId: string): Promise<void> => {
    const data = await readEntriesForRewind(tabId, "Fork needs a live, idle native session. Wait for the turn to finish (or stop it), then try again.");
    if (data === null) return;
    if (entryUserPrompt(arrField(data, "entries"), entryId) === null) {
      get().reportError("This entry is not a message entry in the session file, so it cannot be forked from. Refresh the session and try again.");
      return;
    }
    const laterTurns =
      discardedEntryCount(
        arrField(data, "entries"),
        field(data, "leafId"),
        entryId,
      ) ?? 0;
    get().stageLifecycleConfirmation({ kind: "fork", tabId, entryId, laterTurns });
  };

  /** The accepted fork effect (issue #717): same shape as performRewind minus
   *  the prefill — the fork keeps the clicked prompt, so nothing re-fills the
   *  composer. Identity lands via the watcher (same-dir adoption) plus the
   *  quiet get_state merge. */
  const performFork = async (tabId: string, entryId: string): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "fork", entryId });
    if (resp === null) return; // failure already reported by runCommand
    if (boolField(respData(resp), "cancelled")) {
      // A session_before_branch hook cancelled the fork; nothing moved.
      m.appendItem(tabId, noticeItem("the fork was cancelled by a session hook — nothing moved", "info"));
      return;
    }
    await get().reloadHistory(tabId);
    // Identity belt-and-braces (same as performRewind): the watcher adopts
    // the new same-dir file, and applyRpcState merges sessionId/sessionFile
    // from this get_state even if the runtime omits session_info_update.
    void m.runCommand(tabId, { type: "get_state" }, { quiet: true });
    m.appendItem(tabId, noticeItem("forked — this tab continues in a new session file up to that prompt; the original stays on disk unchanged", "info"));
  };

  /** Stages a tree jump for an entry that is not a user prompt (issue #680). */
  const stageNavigate = async (
    tabId: string,
    entryId: string,
    summarize: boolean,
  ): Promise<void> => {
    const data = await readEntriesForRewind(tabId);
    if (data === null) return;
    const laterTurns =
      discardedEntryCount(
        arrField(data, "entries"),
        field(data, "leafId"),
        entryId,
      ) ?? 0;
    get().stageLifecycleConfirmation({
      kind: "navigate",
      tabId,
      entryId,
      summarize,
      laterTurns,
    });
  };

  /** The accepted rewind effect (issue #680), run only by the confirmation. */
  const performRewind = async (
    tabId: string,
    entryId: string,
    editResend: boolean,
  ): Promise<void> => {
    try {
      const resp = await m.runCommand(tabId, { type: "branch", entryId });
      if (resp === null) return; // failure already reported by runCommand
      if (boolField(respData(resp), "cancelled")) {
        // A hook cancelled the branch; nothing moved and nothing reloads.
        takeRewindPrefill(tabId);
        return;
      }
      await get().reloadHistory(tabId);
      // Identity belt-and-braces: the new session file in the same lineage
      // dir is adopted by the watcher, but applyRpcState merges
      // sessionId/sessionFile from get_state even if this runtime omits
      // session_info_update on branch (the boot pattern).
      void m.runCommand(tabId, { type: "get_state" }, { quiet: true });
      const source = takeRewindPrefill(tabId);
      if (editResend && source !== null) {
        if (source.text !== "") get().queueComposerText(tabId, source.text);
        get().queueComposerAnnotations(tabId, source.annotations ?? []);
        get().queueComposerReferences(tabId, ownedReferences(tabId, source.references ?? []));
        restoreArtifactReferences(tabId, source.artifactReferences ?? []);
        // ADR-0092's preserve invariant: a refresh entry belongs to the tab it
        // was prepared against, and edit-and-resend replays on that same tab —
        // so re-attaching each is legal. No prose fallback (see above).
        for (const entry of source.artifactRefreshes ?? []) get().attachArtifactRefresh(tabId, entry);
        for (const image of source.images)
          void get().queueComposerAttachment(tabId, { type: "image", ...image }, "");
        // Path-only re-attach: zero re-upload; a swept file fails at send
        // with `document not found` and the draft survives for re-pick.
        for (const document of source.documents ?? [])
          get().queueComposerDocument(
            tabId,
            { type: "document", mimeType: mimeForDocumentPath(document.path), ...document },
            "",
          );
      }
      m.appendItem(tabId, noticeItem("rewound — later turns stay in the session file as another branch", "info"));
    } catch (err) {
      takeRewindPrefill(tabId);
      throw err;
    }
  };

  /**
   * The accepted tree-jump effect (issue #680, Phase 2): rides the generated
   * bridge, whose published snapshot field — not the prompt ack — settles
   * completion (the `runVibeCommand` correlation discipline, simplified:
   * navigation results are per-process and monotonic in `revision`).
   */
  const performNavigate = async (
    tabId: string,
    entryId: string,
    summarize: boolean,
  ): Promise<void> => {
    const publishedTree = (): TreeSnapshot | null => {
      const text = get().rpc[tabId]?.extensionStatus[TREE_STATUS_KEY];
      return text === undefined ? null : parseTreeSnapshot(text);
    };
    const before = publishedTree()?.revision ?? 0;
    const resp = await m.runCommand(tabId, {
      type: "prompt",
      message: treeNavigateMessage(entryId, summarize),
    });
    if (resp === null) return;
    // The navigate handler publishes its result before the ack chain drains;
    // wait for a snapshot newer than the dispatch, then read its verdict.
    await m.pollUntil(
      tabId,
      (tab) => {
        const text = tab?.extensionStatus[TREE_STATUS_KEY];
        const snapshot = text === undefined ? null : parseTreeSnapshot(text);
        return (snapshot?.revision ?? 0) > before;
      },
      summarize ? 120_000 : RPC_COMMAND_TIMEOUT_MS,
    );
    const result = publishedTree()?.navigation;
    if (result === undefined || result.entryId !== entryId) {
      get().reportError("The tree bridge did not report a result for this jump. Refresh the session before navigating again.");
      return;
    }
    if (!result.ok) {
      get().reportError(
        result.error ?? "The session could not navigate to that entry.",
      );
      return;
    }
    await get().reloadHistory(tabId);
    void m.runCommand(tabId, { type: "get_state" }, { quiet: true });
    m.appendItem(tabId, noticeItem("navigated — the transcript shows the branch you jumped to", "info"));
  };

  const renameSessionTo = async (tabId: string, name: string): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "set_session_name", name });
    if (resp === null) return;
    // A user-chosen name is final — the auto-titler must not overwrite it.
    // Clearing the attempt retires any in-flight retry budget (issue #791),
    // and an assistant-context deferral dies here too (issue #1090): locally
    // latched, and in every other renderer at the first-title claim, whose
    // grant refuses once the registry carries this name.
    m.patchRpc(tabId, { hasRenamed: true, initialPrompt: null, titleAttempt: null });
    m.patchRuntime(tabId, { deferredTitle: undefined });
    // omp-ui's mirror of omp's `titleSource === "user"` gate: a typed name
    // also clears the auto-title marker, so replans stop refreshing (issue #804).
    void backend.setSessionAutoTitled(tabId, false);
  };

  const regenerateSessionTitle = async (tabId: string): Promise<void> => {
    if (!get().rpc[tabId]) return;
    const rec = findOwner(get().state, tabId)?.record;
    if (rec === undefined || rec.live !== "live" || get().exited[tabId] !== undefined) {
      // No process to run `/rename`, and omp-ui does not write session
      // files — resume first, then re-title (CONTEXT.md, Session).
      get().reportError("This session is not running, so its title cannot be regenerated. Resume the session first, then re-title it.");
      return;
    }
    // omp's generator digests the session itself and answers in the
    // transcript: the command row plus its settlement notice are the
    // feedback (issue #788).
    await get().runSlashCommand(tabId, "/rename");
    // The user asked the generator to name the session, so the result is
    // again an auto-title: mark it so later replans keep it fresh (issue #804).
    void backend.setSessionAutoTitled(tabId, true);
  };

  const setPlanMode = async (tabId: string, enabled: boolean): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const native = findRecord(get().state, tabId)?.bridgeAvailability?.nativePlan === true;
    if (!native && (
      get().rpc[tabId]?.plan?.unavailable !== undefined ||
      findRecord(get().state, tabId)?.bridgeAvailability?.plan === false
    )) {
      return;
    }
    // Entering Plan while Precise is active exits Precise cleanly first so the
    // user doesn't have to make two clicks to switch modes (issue #1747).
    if (enabled && get().rpc[tabId]?.precise?.enabled === true) {
      await setPreciseMode(tabId, false);
    }
    if (native) {
      // Native state rides get_state; re-read after the toggle so the control
      // follows the refusal cases (plan.enabled off, goal set, …) too.
      await m.runCommand(tabId, {
        type: "prompt",
        message: enabled ? "/plan on" : "/plan off",
      });
      await m.refreshUsage(tabId);
      return;
    }
    // The extension owns the state; the UI never assumes the toggle took —
    // it re-renders when the extension publishes its status frame.
    // The format rides the `on` command, so the extension — not a later
    // Settings flip — decides what this session's plans are authored as.
    const format = get().state?.planFormat ?? "html";
    await m.runCommand(tabId, {
      type: "prompt",
      message: planMessage(enabled, format),
    });
  };

  /**
   * One slash line on omp's advertised path. A first word matching no
   * advertised command is a literal model prompt (omp forwards it verbatim) —
   * the user/assistant items tell that story; it gets no command row.
   */
  const forwardSlashCommand = async (tabId: string, message: string): Promise<void> => {
    const body = message.trim().slice(1);
    const spaceAt = body.search(/\s/);
    const name = spaceAt === -1 ? body : body.slice(0, spaceAt);
    const args = spaceAt === -1 ? "" : body.slice(spaceAt + 1).trim();
    const command = get().rpc[tabId]?.commands.find(
      (c) => c.name === name || (c.aliases?.includes(name) ?? false),
    );
    if (command === undefined) {
      await m.runCommand(tabId, { type: "prompt", message });
      return;
    }
    // The acknowledgement row: makes the command visibly run - and settle -
    // while the reply itself rides command_output frames (omp 17.3.8+
    // emits them for builtin replies too).
    const item = commandItem(name, args);
    m.appendItem(tabId, item);
    const byRequest = m.runtime(tabId).slashCommandItems;
    let requestId: string | undefined;
    const resp = await m.runCommand(
      tabId,
      { type: "prompt", message },
      {
        captureId: (id) => {
          requestId = id;
          byRequest.set(id, item.id);
        },
      },
    );
    const settle = (patch: Partial<CommandItem>): void => {
      if (requestId !== undefined) byRequest.delete(requestId);
      m.patchItems(tabId, (i) =>
        i.kind === "command" && i.id === item.id ? { ...i, ...patch } : i,
      );
    };
    if (resp === null) {
      // runCommand recorded the RpcFailure — mirror its text onto the row.
      settle({
        status: "failed",
        error: get().rpc[tabId]?.failure?.message ?? "command failed",
      });
      return;
    }
    const invoked = boolField(respData(resp), "agentInvoked");
    if (invoked === false) settle({ status: "done" });
    else if (invoked === true) settle({ status: "agent" });
    if (
      command.name === "compact" ||
      command.name === "fast" ||
      command.name === "slow" ||
      command.name === "plan" ||
      command.name === "extended-context" ||
      command.name === "computer" ||
      command.name === "advisor" ||
      command.name === "loop" ||
      (command.name === "modelpreset" && command.source === "builtin")
    )
      await m.refreshUsage(tabId);
    // `agentInvoked` absent (older runtime): stay running — prompt_result's
    // id mapping or the next agent_start settles it.
  };

  const runSlashCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const trimmed = message.trim();
    if (trimmed === "/") return;
    const slashMatch = /^\/([A-Za-z0-9_-]+)(?:(?:\s+|:)([\s\S]*))?$/.exec(trimmed);
    const cmdName = slashMatch?.[1] ?? null;
    const cmdArgs = (slashMatch?.[2] ?? "").trim();

    if (cmdName === "plan-review" || cmdName === "tan") {
      if (isGuestSession(get().state)) {
        get().appendNotice(tabId, `/${cmdName} is only available to the session owner.`, "warn");
        return;
      }
      const tab = get().rpc[tabId];
      const rec = findRecord(get().state, tabId);
      const isBuiltin = tab?.commands.some((c) => c.name === cmdName && c.source === "builtin") === true;
      if (!tab || !rec || rec.mode !== "rpc-ui" || !isBuiltin) {
        get().appendNotice(tabId, `/${cmdName} is not available in this session.`, "warn");
        return;
      }
      if (cmdName === "plan-review") {
        if (cmdArgs.length > 0) {
          get().appendNotice(tabId, "/plan-review takes no arguments.", "warn");
          return;
        }
        if (tab.planDeferred && tab.planReview !== null) {
          get().showPlanReview(tabId);
          return;
        }
        if (tab.planReview !== null) {
          get().appendNotice(tabId, "A plan review is already open.", "warn");
          return;
        }
        if (rec.chat === true) {
          get().appendNotice(tabId, "/plan-review is not available in Chat mode.", "warn");
          return;
        }
        if (tab.status === "running" || tab.session.isStreaming || tab.session.isCompacting || tab.compacting) {
          get().appendNotice(tabId, "Wait for the current turn or compaction to finish before running /plan-review.", "warn");
          return;
        }
        const nativePlan = rec.bridgeAvailability?.nativePlan === true;
        const planEnabled = nativePlan ? tab.session.planModeEnabled : tab.plan?.enabled === true;
        if (!planEnabled) {
          get().appendNotice(tabId, "Switch to Plan mode before running /plan-review.", "warn");
          return;
        }
        if (nativePlan) {
          await forwardSlashCommand(tabId, "/plan-review");
          return;
        }
        if (tab.plan?.supportsLatestReview === true) {
          await forwardSlashCommand(tabId, "/omp-ui-plan review");
          return;
        }
        get().appendNotice(tabId, "Plan review bridge does not support reopening the latest plan in this session.", "warn");
        return;
      }
      // /tan <work>
      if (cmdArgs.length === 0) {
        get().appendNotice(tabId, "Usage: /tan <work>", "warn");
        return;
      }
      const planActive =
        rec.bridgeAvailability?.nativePlan === true
          ? tab.session.planModeEnabled
          : tab.plan?.enabled === true;
      if (planActive) {
        get().appendNotice(tabId, "/tan is not available in Plan mode.", "warn");
        return;
      }
      await forwardSlashCommand(tabId, message);
      return;
    }

    const localCommand = localCommands.find(({ match }) => match.test(trimmed));
    if (localCommand !== undefined) {
      const result = localCommand.run(tabId, get, trimmed, message);
      if (result !== false) {
        if (result !== undefined) await result;
        return;
      }
    }
    await forwardSlashCommand(tabId, message);
  };

  /**
   * One "!" composer draft as omp's concurrent bash RPC (issue #678): no
   * model turn — the shell row settles from the command's own completion
   * response, and omp records a bashExecution entry so the model still
   * sees the output.
   *
   * `excludeFromContext` (issue #1200) maps the composer's "!!" form to
   * omp's bash field: sent only when this process's ready frame advertised
   * the capability. Without that evidence an older omp ignores the field and
   * shares the output, so the run is refused with a notice instead.
   */
  const runShellCommand = async (
    tabId: string,
    command: string,
    opts?: { excludeFromContext?: boolean },
  ): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const exclude = opts?.excludeFromContext === true;
    if (exclude && m.runtime(tabId).supportsBashExcludeFromContext !== true) {
      get().appendNotice(tabId, "this omp version cannot run a !! command out of model context — nothing was run", "warn");
      return;
    }
    const item = shellItem(command, exclude);
    m.appendItem(tabId, item);
    const settle = (patch: Partial<ShellItem>): void => {
      m.patchItems(tabId, (i) =>
        i.kind === "shell" && i.id === item.id && i.status === "running"
          ? { ...i, ...patch }
          : i,
      );
    };
    try {
      // Quiet: a long user command must not strobe `busy` (the agent-working
      // sweeps), and a failed command is the row's story, not a session
      // banner. The bus never expires a bash (issue #678), so the only
      // rejections here are omp failures and process abandonment.
      const resp = await get().rpcCommand(
        tabId,
        { type: "bash", command, ...(exclude ? { excludeFromContext: true } : {}) },
        { quiet: true },
      );
      const data = respData(resp);
      settle({
        status: boolField(data, "cancelled") === true ? "cancelled" : "done",
        ...shellOutputFields(data),
        exitCode: numField(data, "exitCode"),
      });
      void m.refreshUsage(tabId);
    } catch (err) {
      settle({
        status: err instanceof RpcCommandAbandonedError ? "cancelled" : "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const abortShellCommands = async (tabId: string): Promise<void> => {
    // omp aborts every running bash in the process; each row settles
    // cancelled from its own response. Never optimistic here.
    await m.runCommand(tabId, { type: "abort_bash" }, { quiet: true });
  };

  /** omp's predict client backs a failing daemon off for 30 s (predict/client.ts RETRY_AFTER_MS). */
  const WORD_PREDICTION_RETRY_MS = 30_000;

  const predictWord = async (
    tabId: string,
    text: string,
    cursor: number,
  ): Promise<string | null> => {
    if (!m.acceptsCommands(tabId)) return null;
    const runtime = m.runtime(tabId);
    if (runtime.wordPredictionUnsupported === true) return null;
    if (runtime.wordPredictionRetryAt !== undefined && Date.now() < runtime.wordPredictionRetryAt)
      return null;
    try {
      // Quiet: a keystroke must never strobe `busy`, and the bus never
      // expires an off-chain command (session-command.ts `offChain`).
      const resp = await get().rpcCommand(
        tabId,
        { type: "predict_word", text, cursor },
        { quiet: true },
      );
      const suffix = strField(respData(resp), "suffix");
      return suffix === undefined || suffix === "" ? null : suffix;
    } catch (err) {
      // A replaced process abandons the wait; the next runtime probes afresh.
      if (err instanceof RpcCommandAbandonedError) return null;
      const message = err instanceof Error ? err.message : String(err);
      m.patchRuntime(
        tabId,
        message.startsWith("Unknown command:")
          ? { wordPredictionUnsupported: true }
          : { wordPredictionRetryAt: Date.now() + WORD_PREDICTION_RETRY_MS },
      );
      return null;
    }
  };

  const sendWordPredictionFeedback = (
    tabId: string,
    feedback: WordPredictionFeedback,
  ): void => {
    if (!m.acceptsCommands(tabId) || m.runtime(tabId).wordPredictionUnsupported === true) return;
    // No id, so nothing awaits it: feedback rides omp's serial chain, and a
    // tracked wait queued behind a long compact would expire on the strict
    // budget and pollute the #302 attribution. omp's id-less response is
    // dropped by frame-reduction's response branch.
    const frame: SessionCommand = { type: "predict_word_feedback", ...feedback };
    backend.rpcSend(tabId, frame);
  };

  /**
   * One goal-family line, dispatched as omp's native `goal` command (ADR-0046)
   * rather than as prose. The row keeps the line the user typed; omp's
   * response is the whole outcome — acceptance, or its own refusal sentence
   * rendered verbatim. Goal state itself arrives through frame intake (the
   * same response, get_state, goal_updated), never patched here.
   */
  const hasNativeGoalSlashCommand = (
    tab: RpcTabState | undefined,
    name: "goal" | "guided-goal",
  ): boolean => tab?.commands.some((c) => c.name === name) === true;

  const runGoalCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const body = message.slice(1).trim();
    const spaceAt = body.search(/\s/);
    const name = spaceAt === -1 ? body : body.slice(0, spaceAt);
    const args = spaceAt === -1 ? "" : body.slice(spaceAt + 1);
    const cmdName: "goal" | "guided-goal" = name === "guided-goal" ? "guided-goal" : "goal";
    const nativeGoal = hasNativeGoalSlashCommand(get().rpc[tabId], cmdName);

    if (nativeGoal) {
      const trimmedArgs = args.trim();
      const head = trimmedArgs.split(/\s/, 1)[0]?.toLowerCase() ?? "";
      const startsWork =
        cmdName === "guided-goal" ||
        (trimmedArgs !== "" &&
          head !== "show" &&
          head !== "pause" &&
          head !== "drop" &&
          head !== "budget");
      if (!m.acceptsCommands(tabId)) {
        const item = commandItem(name, args);
        m.appendItem(tabId, {
          ...item,
          status: "failed",
          error: "The session is not ready for commands yet.",
        });
        return;
      }
      if (startsWork && get().rpc[tabId]?.vibe?.enabled === true) {
        const item = commandItem(name, args);
        m.appendItem(tabId, {
          ...item,
          status: "failed",
          error: "Exit vibe mode before starting a goal.",
        });
        return;
      }
      if (startsWork && get().rpc[tabId]?.precise?.enabled === true) {
        const item = commandItem(name, args);
        m.appendItem(tabId, {
          ...item,
          status: "failed",
          error: "Exit precise mode before starting a goal.",
        });
        return;
      }
      await forwardSlashCommand(tabId, message);
      return;
    }

    const item = commandItem(name, args);
    m.appendItem(tabId, item);
    const settle = (patch: Partial<CommandItem>): void => {
      m.patchItems(tabId, (i) =>
        i.kind === "command" && i.id === item.id && i.status === "running"
          ? { ...i, ...patch }
          : i,
      );
    };
    const fail = (error: string): void => settle({ status: "failed", error });
    const done = (output: string): void => settle({ status: "done", output });

    const intent = parseGoalLine(name, args);
    if (intent.kind === "invalid") {
      fail(intent.error);
      return;
    }
    if (!m.acceptsCommands(tabId)) {
      fail("The session is not ready for commands yet.");
      return;
    }
    const startsWork =
      intent.kind === "create" || intent.kind === "resume" || intent.kind === "guided";
    if (startsWork && get().rpc[tabId]?.vibe?.enabled === true) {
      fail("Exit vibe mode before starting a goal.");
      return;
    }
    if (startsWork && get().rpc[tabId]?.precise?.enabled === true) {
      fail("Exit precise mode before starting a goal.");
      return;
    }
    const before = get().rpc[tabId]?.goal ?? null;

    if (intent.kind === "guided") {
      if (effectivePlanEnabled(get(), tabId)) {
        fail("Exit plan mode before starting a goal.");
        return;
      }
      if (before !== null && coreGoalOwnsSession(before)) {
        fail(`This session already has a goal (${before.goal.status}). Drop or resume it first.`);
        return;
      }
      const result = await get().setSessionToolEnabled(tabId, "goal", true);
      if (result.status !== "applied") {
        fail(
          result.status === "busy"
            ? "Stop the current turn before starting a guided goal."
            : `The goal tool could not be enabled (${result.status}).`,
        );
        return;
      }
      const sent = await get().sendPrompt(tabId, guidedGoalPrompt(intent.rough), "prompt");
      if (!sent) fail("The session is not ready for commands yet.");
      else done("Guided goal interview started. The agent will ask before creating a goal.");
      return;
    }

    if (intent.kind === "show") {
      const reply = await goalOp(tabId, { op: "get" });
      if (!reply.ok) return fail(reply.error);
      const state = parseGoalState(field(reply.data, "state"));
      done(state ? goalDetails(state) : "No goal is set. Start one with /goal OBJECTIVE.");
      return;
    }
    if (intent.kind === "pause" || intent.kind === "resume" || intent.kind === "drop") {
      const reply = await goalOp(tabId, { op: intent.kind });
      if (!reply.ok) return fail(reply.error);
      const nothing = before === null && field(reply.data, "goal") == null;
      if (intent.kind === "pause")
        done(nothing ? "There is no goal to pause." : "Goal paused. An in-progress turn may still finish.");
      else if (intent.kind === "drop")
        done(nothing ? "There is no goal to drop." : "Goal dropped. A running turn finishes on its own.");
      else done("Goal resumed.");
      return;
    }

    // create, or set: replacing an enabled goal is drop then create, because
    // omp refuses a second create while one is active.
    const create = {
      op: "create",
      objective: intent.objective,
      ...(intent.budget === undefined ? {} : { token_budget: intent.budget }),
    };
    const replacing = intent.replace && before?.enabled === true;
    if (replacing) {
      const dropped = await goalOp(tabId, { op: "drop" });
      if (!dropped.ok) return fail(dropped.error);
    }
    const reply = await goalOp(tabId, create);
    if (!reply.ok) {
      fail(
        replacing && !reply.abandoned
          ? `The previous goal was dropped, but omp refused the new one: ${reply.error}`
          : reply.error,
      );
      return;
    }
    done(
      replacing ? `Goal replaced: ${intent.objective}` : `Goal set: ${intent.objective}`,
    );
  };

  const runGuidedRoutineCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const body = message.slice(1).trim();
    const spaceAt = body.search(/\s/);
    const name = spaceAt === -1 ? body : body.slice(0, spaceAt);
    const args = spaceAt === -1 ? "" : body.slice(spaceAt + 1).trim();
    const item = commandItem(name, args);
    m.appendItem(tabId, item);
    const settle = (patch: Partial<CommandItem>): void => {
      m.patchItems(tabId, (i) =>
        i.kind === "command" && i.id === item.id && i.status === "running"
          ? { ...i, ...patch }
          : i,
      );
    };
    const fail = (error: string): void => settle({ status: "failed", error });
    const done = (output: string): void => settle({ status: "done", output });

    if (!m.acceptsCommands(tabId)) {
      fail("The session is not ready for commands yet.");
      return;
    }
    const state = get().state;
    const owner = findOwner(state, tabId);
    const hostRoutinesEnabled =
      owner === undefined || owner.instanceId === null
        ? state?.routinesEnabled === true
        : findInstance(state, owner.instanceId)?.routinesEnabled === true;
    if (!hostRoutinesEnabled) {
      fail(
        owner !== undefined && owner.instanceId !== null
          ? "Routines are turned off on this host."
          : "Routines are turned off. Enable Settings → Routines first.",
      );
      return;
    }
    if (isOutsideSenderKind(owner?.record.fleet?.requestedBy.kind)) {
      fail("Routine authoring tools are not available in this session.");
      return;
    }
    if (effectivePlanEnabled(get(), tabId)) {
      fail("Exit plan mode before starting a guided routine.");
      return;
    }

    const projectCwd = owner === undefined || owner.record.chat ? null : owner.record.projectCwd;
    let timeZone: string | null = null;
    if (owner === undefined || owner.instanceId === null) {
      try {
        const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (typeof detected === "string" && detected !== "") timeZone = detected;
      } catch {
        timeZone = null;
      }
    }

    const sent = await get().sendPrompt(
      tabId,
      guidedRoutinePrompt(args, { projectCwd, timeZone }),
      "prompt",
    );
    if (!sent) fail("The session is not ready for commands yet.");
    else done("Guided routine interview started. The agent will ask before creating a routine.");
  };

  /** Refuse locally unless this process has a council and advertises its bridge. */
  const runCouncilCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const fail = (error: string, action?: CommandItem["action"]): void => {
      const body = message.trim().slice(1);
      const at = body.search(/\s/);
      m.appendItem(tabId, {
        ...commandItem(at === -1 ? body : body.slice(0, at), at === -1 ? "" : body.slice(at + 1).trim()),
        status: "failed",
        error,
        action,
      });
    };
    const tab = get().tabs.find((c) => c.tabId === tabId);
    if (tab === undefined) {
      fail("This session no longer exists. /council was not sent.");
      return;
    }
    let status: SessionCouncilStatus;
    try {
      status = await backendFor(tab.instanceId).getSessionCouncilStatus(tabId);
    } catch (err) {
      fail(`Could not read this session process's Council status: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    switch (status.status) {
      case "available":
        if (!get().rpc[tabId]?.commands.some((c) => c.name === "council" && c.source === "extension")) {
          fail("This session process did not advertise the Council bridge command. Relaunch the session before using /council.");
          return;
        }
        await forwardSlashCommand(tabId, message);
        return;
      case "empty":
        fail(
          ["This session process started with no council members. Choose models in Council settings, then relaunch the session; Settings changes do not update this process.", ...status.configWarnings].join("\n"),
          "council-settings",
        );
        return;
      case "unavailable":
        fail(`Council initialization failed during ${COUNCIL_STAGE_LABEL[status.failure.stage]}: ${status.failure.message}`);
        return;
      case "disabled":
        fail("This session process started with Council disabled. Enable Council in Settings, then relaunch the session.");
        return;
      case "starting":
        fail("This session process is still starting. Wait until startup finishes, then try /council again.");
        return;
      case "missing-session":
        fail("This session no longer exists. /council was not sent.");
        return;
      case "not-live":
        fail("This session has no running process. Resume it before using /council.");
        return;
      case "terminal":
        fail("This session process is running in terminal mode, so native /council dispatch is unavailable.");
        return;
    }
  };

  /**
   * One native goal op. Direct rpcCommand, never runCommand: a quiet
   * runCommand swallows the failure text, and omp's sentence is the message
   * the row must show. An omp without the command gets the update hint and no
   * fallback path is ever tried.
   */
  const goalOp = async (
    tabId: string,
    args: Record<string, unknown>,
  ): Promise<
    { ok: true; data: unknown } | { ok: false; error: string; abandoned: boolean }
  > => {
    try {
      const resp = await get().rpcCommand(tabId, { type: "goal", ...args }, { quiet: true });
      return { ok: true, data: respData(resp) };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof RpcCommandAbandonedError)
        return { ok: false, error: message, abandoned: true };
      return {
        ok: false,
        error: message.startsWith(UNKNOWN_COMMAND_PREFIX)
          ? "this omp has no goal commands — update omp to 18.4.11 or later"
          : message,
        abandoned: false,
      };
    }
  };

  /**
   * One `/vibe` line, dispatched as a command against the session's own vibe
   * bridge (issue #683) rather than as prose. The row keeps the line the user
   * typed; the wire carries the hidden bridge command with this client's
   * requestId, and the bridge's published snapshot — never the prompt ack —
   * supplies the outcome. The human subcommand is translated here into the
   * JSON args the bridge's worker tools expect, so worker prompts never reach
   * the model. An unavailable bridge is answered with an actionable reason and
   * sends nothing at all.
   */
  const runVibeCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const body = message.slice(1).trim();
    const spaceAt = body.search(/\s/);
    // The interceptor's regex guarantees the family word `vibe`; what steers
    // the bridge is the subcommand after it.
    const afterHead = spaceAt === -1 ? "" : body.slice(spaceAt + 1).trim();
    const subSpace = afterHead.search(/\s/);
    const name = (subSpace === -1 ? afterHead : afterHead.slice(0, subSpace)).toLowerCase();
    const rest = subSpace === -1 ? "" : afterHead.slice(subSpace + 1).trim();
    const item = commandItem("vibe", afterHead);
    m.appendItem(tabId, item);
    const settle = (patch: Partial<CommandItem>): void => {
      m.patchItems(tabId, (i) =>
        i.kind === "command" && i.id === item.id && i.status === "running"
          ? { ...i, ...patch }
          : i,
      );
    };
    const snapshot = get().rpc[tabId]?.vibe ?? null;
    if (snapshot === null) {
      settle({ status: "failed", error: "Vibe commands require restarting this live session with the updated app." });
      return;
    }
    if (!snapshot.available) {
      settle({
        status: "failed",
        error: `Vibe commands are unavailable: ${snapshot.unavailable ?? "this omp build exposes no vibe runtime"}`,
      });
      return;
    }
    // Translate the human subcommand into the bridge's JSON worker-tool args.
    // An unknown verb and `on`/`toggle` carry no args; a mode verb settles even
    // while the mode is off, but the worker verbs need it on (the bridge says
    // so), so those are only refused here if the shape is empty.
    let command: VibeSubcommand;
    let args = "";
    if (name === "" || name === "vibe" || name === "on") command = "toggle";
    else if (name === "off") command = "off";
    else if (name === "list") command = "list";
    else if (name === "spawn") {
      const good = /^--good\b(?:\s+|$)/.test(rest);
      const named = rest.replace(/^--good\b\s*/i, "").match(/^--name\s+(\S+)\s+([\s\S]*)$/i);
      const cli = good ? "good" : "fast";
      const prompt = named ? named[2]!.trim() : rest.replace(/^--good\b\s*/i, "").trim();
      if (prompt === "") {
        settle({ status: "failed", error: "spawn needs a prompt: /vibe spawn [--good] [--name NAME] PROMPT" });
        return;
      }
      command = "spawn";
      args = JSON.stringify(named ? { cli, prompt, name: named[1] } : { cli, prompt });
    } else if (name === "send") {
      const sendId = rest.split(/\s+/)[0] ?? "";
      const text = rest.slice(sendId.length).trim();
      if (sendId === "" || text === "") {
        settle({ status: "failed", error: "send needs a worker and a message: /vibe send WORKER MESSAGE" });
        return;
      }
      command = "send";
      args = JSON.stringify({ session: sendId, message: text });
    } else if (name === "kill") {
      if (rest === "") {
        settle({ status: "failed", error: "kill needs a worker: /vibe kill WORKER" });
        return;
      }
      command = "kill";
      args = JSON.stringify({ session: rest.split(/\s+/)[0] });
    } else if (name === "wait") {
      const ids = rest.split(/\s+/).filter((token) => token !== "");
      command = "wait";
      args = JSON.stringify(ids.length > 0 ? { sessions: ids } : {});
    } else {
      // omp's own /vibe verb (scope, undo, …) has no rpc surface; the bridge
      // answers none of them, and prose would reach the director as a prompt.
      settle({ status: "failed", error: `omp-ui's vibe bridge does not support /vibe ${name} over a native session.` });
      return;
    }
    if (new TextEncoder().encode(args).length > VIBE_ARGS_BYTE_LIMIT) {
      settle({ status: "failed", error: "That vibe command is longer than the bridge accepts." });
      return;
    }
    const request: VibeCommandRequest = {
      requestId: randomId(),
      sessionId: snapshot.sessionId,
      processKey: snapshot.processKey,
      command,
      args,
    };
    m.runtime(tabId).vibeRequests.set(request.requestId, item.id);
    const resp = await m.runCommand(tabId, {
      type: "prompt",
      message: vibeMessage(request),
    });
    if (resp !== null) return;
    m.runtime(tabId).vibeRequests.delete(request.requestId);
    settle({
      status: "failed",
      error: get().rpc[tabId]?.failure?.message ?? "command failed",
    });
  };

  /**
   * UI toggle for precise mode (issue #1747). Enabling while Plan mode is on
   * exits Plan cleanly first; disabling sends `off` directly to the bridge.
   */
  const setPreciseMode = async (tabId: string, enabled: boolean): Promise<void> => {
    if (!m.acceptsCommands(tabId)) return;
    const snapshot = get().rpc[tabId]?.precise ?? null;
    if (snapshot === null || !snapshot.available) return;
    if (enabled && effectivePlanEnabled(get(), tabId)) {
      await setPlanMode(tabId, false);
    }
    const latest = get().rpc[tabId]?.precise ?? snapshot;
    const request: PreciseCommandRequest = {
      requestId: randomId(),
      sessionId: latest.sessionId,
      processKey: latest.processKey,
      command: enabled ? "on" : "off",
    };
    await m.runCommand(
      tabId,
      { type: "prompt", message: preciseMessage(request) },
      { quiet: true },
    );
  };

  const ensurePreciseMode = async (
    tabId: string,
    timeoutMs = 5_000,
  ): Promise<boolean> => {
    const deadlineAt = Date.now() + timeoutMs;
    // A fresh spawn's arm command can land after its ready frame. Wait for the
    // bridge snapshot within the shared budget; never silently return on a
    // null snapshot.
    if ((get().rpc[tabId]?.precise ?? null) === null) {
      await m.pollUntil(
        tabId,
        (t) =>
          t?.precise != null ||
          t?.status === "error" ||
          get().exited[tabId] !== undefined,
        Math.max(0, deadlineAt - Date.now()),
      );
    }
    const snapshot = get().rpc[tabId]?.precise ?? null;
    if (snapshot === null || !snapshot.available) return false;
    if (snapshot.enabled) return true;

    // A mode-change turn or fresh boot can publish the snapshot before the
    // tab is ready. Wait for readiness inside the same budget before refusing;
    // a genuinely stuck session still fails closed at the deadline.
    if (
      get().rpc[tabId]?.status !== "ready" ||
      get().rpc[tabId]?.session.isStreaming === true
    ) {
      await m.pollUntil(
        tabId,
        (t) =>
          t?.status === "error" ||
          get().exited[tabId] !== undefined ||
          (t?.status === "ready" && !t.session.isStreaming),
        Math.max(0, deadlineAt - Date.now()),
      );
    }

    const tab = get().rpc[tabId];
    if (
      tab === undefined ||
      get().exited[tabId] !== undefined ||
      tab.status !== "ready" ||
      tab.session.isStreaming ||
      !m.acceptsCommands(tabId)
    ) {
      return false;
    }
    if (
      effectivePlanEnabled(get(), tabId) ||
      tab.vibe?.enabled === true ||
      coreGoalOwnsSession(tab.goal ?? null)
    ) {
      return false;
    }

    const request: PreciseCommandRequest = {
      requestId: randomId(),
      sessionId: snapshot.sessionId,
      processKey: snapshot.processKey,
      command: "on",
    };
    const resp = await m.runCommand(
      tabId,
      { type: "prompt", message: preciseMessage(request) },
      { quiet: true },
    );
    if (resp === null) return false;

    const settled = (t: RpcTabState | undefined): boolean => {
      const p = t?.precise;
      if (!p || p.processKey !== snapshot.processKey) return false;
      return p.enabled === true || p.result?.requestId === request.requestId;
    };
    await m.pollUntil(
      tabId,
      settled,
      Math.max(0, deadlineAt - Date.now()),
    );

    const latest = get().rpc[tabId]?.precise ?? null;
    return (
      latest !== null &&
      latest.processKey === snapshot.processKey &&
      latest.enabled === true
    );
  };

  /**
   * One `/precise` line against the session's root precise bridge (issue #1747):
   * supports `/precise` (toggle), `/precise on`, `/precise off`, and
   * `/precise <initial prompt>` (enables precise mode, then submits the prompt).
   */
  const runPreciseCommand = async (tabId: string, line: string): Promise<void> => {
    const message = line.startsWith("/") ? line : `/${line}`;
    const body = message.slice(1).trim();
    const spaceAt = body.search(/\s/);
    const afterHead = spaceAt === -1 ? "" : body.slice(spaceAt + 1).trim();
    const lower = afterHead.toLowerCase();
    const item = commandItem("precise", afterHead);
    m.appendItem(tabId, item);
    const settle = (patch: Partial<CommandItem>): void => {
      m.patchItems(tabId, (i) =>
        i.kind === "command" && i.id === item.id && i.status === "running"
          ? { ...i, ...patch }
          : i,
      );
    };
    const snapshot = get().rpc[tabId]?.precise ?? null;
    if (snapshot === null) {
      settle({
        status: "failed",
        error: "Precise mode requires restarting this live session with the updated app.",
      });
      return;
    }
    if (!snapshot.available) {
      settle({
        status: "failed",
        error: `Precise mode is unavailable: ${snapshot.unavailable ?? "requires omp 19.6.0+"}`,
      });
      return;
    }
    let command: PreciseSubcommand;
    let initialPrompt: string | null = null;
    if (afterHead === "") {
      command = "toggle";
    } else if (lower === "on") {
      command = "on";
    } else if (lower === "off") {
      command = "off";
    } else {
      command = "on";
      initialPrompt = afterHead;
    }
    const request: PreciseCommandRequest = {
      requestId: randomId(),
      sessionId: snapshot.sessionId,
      processKey: snapshot.processKey,
      command,
    };
    m.runtime(tabId).preciseRequests.set(request.requestId, item.id);
    const resp = await m.runCommand(tabId, {
      type: "prompt",
      message: preciseMessage(request),
    });
    if (resp === null) {
      m.runtime(tabId).preciseRequests.delete(request.requestId);
      settle({
        status: "failed",
        error: get().rpc[tabId]?.failure?.message ?? "command failed",
      });
      return;
    }
    if (initialPrompt !== null && get().rpc[tabId]?.precise?.enabled === true) {
      await get().sendPrompt(tabId, initialPrompt, "prompt");
    }
  };

  /**
   * One hidden bridge command as a quiet prompt (the `refreshLimits` shape,
   * issue #680): the bridge's published snapshot — not the ack — answers for
   * it, so the transcript gets no row and the busy sweep no strobe. Sent only
   * when the session advertises the command (issue #960).
   */
  const runHiddenCommand = async (
    tabId: string,
    command: string,
    args: string,
  ): Promise<void> => {
    await m.runBridgeCommand(tabId, command, args, { allowDuringBoot: true, quiet: true });
  };

  const setTodos = async (tabId: string, phases: TodoPhase[]): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "set_todos", phases });
    if (resp === null) return;
    m.patchRpc(tabId, {
      todos: parseTodoPhases(field(respData(resp), "todoPhases")),
    });
  };

  const refreshState = async (tabId: string): Promise<void> => {
    const resp = await m.runCommand(
      tabId,
      { type: "get_state" },
      { quiet: true },
    );
    if (resp === null) return;
    m.applyRpcState(tabId, resp);
  };

  const refreshStats = async (tabId: string): Promise<void> => {
    const resp = await m.runCommand(
      tabId,
      { type: "get_session_stats" },
      { quiet: true },
    );
    if (resp === null) return;
    m.patchRpc(tabId, { stats: parseSessionStats(respData(resp)) });
  };

  const refreshAdvisorStats = async (tabId: string): Promise<void> => {
    // The extension answers by publishing over setStatus. Until omp has run a
    // turn the session is uncaptured, so it reports a live-session wait which
    // the HUD treats as "not yet" rather than an error.
    await m.runBridgeCommand(tabId, ADVISOR_STATS_COMMAND, "", { allowDuringBoot: true });
  };

  const refreshLimits = async (tabId: string): Promise<void> => {
    // The bridge answers by publishing over setStatus. Quiet: the arm rides
    // every boot and HUD refresh, and a busy sweep per shot would strobe the
    // command indicator for a readout the user never invoked (issue #673).
    await m.runBridgeCommand(tabId, LIMITS_COMMAND, "", { allowDuringBoot: true, quiet: true });
  };

  const refreshApprovalMode = async (tabId: string): Promise<void> => {
    await m.runBridgeCommand(tabId, APPROVAL_BRIDGE_COMMAND, "", { allowDuringBoot: true, quiet: true });
  };

  const denyApprovalWithReason = async (tabId: string, reason: string): Promise<void> => {
    const held = get().rpc[tabId]?.approvalPrompt;
    if (!held) return;
    const text = reason.trim().slice(0, DENIAL_REASON_MAX);
    const callId = held.prompt.toolCallId;
    if (text === "" || callId === undefined) {
      get().answerApprovalPrompt(tabId, "deny");
      return;
    }
    const id = strField(held.frame, "id");
    const stillHeld = (tab: RpcTabState | undefined): boolean =>
      tab?.approvalPrompt != null && strField(tab.approvalPrompt.frame, "id") === id;
    void m.runBridgeCommand(tabId, APPROVAL_BRIDGE_COMMAND, denyApprovalArgs(callId, text), {
      quiet: true,
    });
    await m.pollUntil(tabId, (tab) => !stillHeld(tab), 3_000);
    // Compare ids: the next approval may already be on screen and must not be denied.
    if (!stillHeld(get().rpc[tabId])) return;
    get().answerApprovalPrompt(tabId, "deny");
    m.appendItem(
      tabId,
      noticeItem(
        "Denied, but omp did not accept the reason. Send it as a message if the agent needs it.",
        "warn",
      ),
    );
  };

  const refreshContextBreakdown = async (tabId: string): Promise<void> => {
    // The refreshLimits shape: the bridge answers over setStatus (issue #1611).
    await m.runBridgeCommand(tabId, CONTEXT_BREAKDOWN_COMMAND, "", { allowDuringBoot: true, quiet: true });
  };

  const refreshSessionSpend = async (tabId: string): Promise<void> => {
    // The refreshLimits shape: the bridge answers over setStatus (issue #866).
    await m.runBridgeCommand(tabId, SESSION_SPEND_COMMAND, "", { allowDuringBoot: true, quiet: true });
  };

  const refreshComposerPredictions = async (tabId: string): Promise<void> => {
    // The refreshLimits shape (issue #1239): the bridge answers over setStatus
    // with its availability; the arm itself bills nothing.
    await m.runBridgeCommand(tabId, COMPOSER_PREDICTIONS_COMMAND, "", {
      allowDuringBoot: true,
      quiet: true,
    });
  };

  const switchModelPreset = async (tabId: string, name: string | null): Promise<void> => {
    const state = get();
    const guest = state.state?.guestSession != null;
    const tab = state.rpc[tabId];
    if (!canChangePreset(tab, guest, name)) return;

    const expectedSessionKey = tab.session.sessionId ?? null;
    const expectedProcessKey = tab.capabilities?.processKey ?? null;
    const cmd = name === null ? "/modelpreset clear" : `/modelpreset switch ${name}`;
    const action = (async () => {
      try {
        await forwardSlashCommand(tabId, cmd);
        await get().refreshAvailableModels(tabId);
      } catch {
        const cur = get().rpc[tabId];
        const curSessionKey = cur?.session.sessionId ?? null;
        const curProcessKey = cur?.capabilities?.processKey ?? null;
        if (
          cur !== undefined &&
          cur.status === "ready" &&
          curSessionKey === expectedSessionKey &&
          curProcessKey === expectedProcessKey
        ) {
          await m.refreshUsage(tabId);
        }
      }
    })();
    await trackSessionParameterAction(tabId, action);
  };

  const refreshStepSummaries = async (tabId: string): Promise<void> => {
    // Arm and republish current branch step summaries over setStatus (issue #1689).
    await m.runBridgeCommand(tabId, STEP_SUMMARIES_COMMAND, "", {
      allowDuringBoot: true,
      quiet: true,
    });
  };

  const requestComposerPrediction = async (tabId: string, requestId: string): Promise<void> => {
    // One billed prediction request (issue #1239). Quiet like every bridge
    // shot, and NOT allowDuringBoot: a booting session has no completed turn
    // to predict for. The result rides the next snapshot publish correlated
    // by requestId; the ack answers nothing.
    await m.runBridgeCommand(
      tabId,
      COMPOSER_PREDICTIONS_COMMAND,
      `${COMPOSER_PREDICTIONS_REQUEST_PREFIX}${JSON.stringify({ requestId })}`,
      { quiet: true },
    );
  };

  const refreshSubagents = async (tabId: string): Promise<void> => {
    // Heartbeat-driven (every subagent_* frame) — quiet, or the busy sweeps
    // strobe for the lifetime of every spawned subagent.
    const resp = await m.runCommand(
      tabId,
      { type: "get_subagents" },
      { quiet: true },
    );
    if (resp === null) return;
    const subagents = parseSubagents(respData(resp));
    m.patchRpc(tabId, {
      subagents,
      subagentRuns: noteSubagentRuns(get().rpc[tabId]?.subagentRuns ?? {}, subagents, Date.now()),
    });
    m.syncSubagentSubscription(tabId);
  };

  const openSubagent = (tabId: string, key: string): void => {
    const tab = get().rpc[tabId];
    if (!tab || tab.selectedSubagent === key) return;
    m.patchRpc(tabId, { selectedSubagent: key });
    m.syncSubagentSubscription(tabId);
    // Backfill the run's full history from the subagent's own transcript
    // file, so the view shows the whole run — not just what streamed
    // since the click. Wholesale replace, the same contract as
    // loadHistory; the live event stream keeps appending after.
    // Direct rpcCommand, never runCommand: a failure (omp older than
    // v17.1.8, or an id the process forgot across a respawn) degrades to
    // the live buffer, not to a session-level failure panel.
    void get()
      .rpcCommand(
        tabId,
        { type: "get_subagent_messages", subagentId: key },
        { quiet: true },
      )
      .then((resp) => {
        // A switch or close while the read was in flight must not
        // clobber the new selection's buffer.
        if (get().rpc[tabId]?.selectedSubagent !== key) return;
        const messages = arrField(respData(resp), "messages");
        const buffers = get().rpc[tabId]?.subagentItems ?? {};
        m.patchRpc(tabId, {
          subagentItems: { ...buffers, [key]: historyToItems(messages) },
        });
      })
      .catch(() => {});
  };

  const closeSubagent = (tabId: string): void => {
    m.patchRpc(tabId, { selectedSubagent: null });
    m.syncSubagentSubscription(tabId);
  };

  return {
    advisorDefaults: {},
    answerExtension,
    acceptApprovalPrompt,
    answerApprovalPrompt,
    denyApprovalWithReason,
    answerProjectRequest: (tabId, promptId, decision, parent) =>
      backend.answerProjectRequest(tabId, promptId, decision, parent).catch((err: unknown) => ({
        ok: false as const,
        reason: displayMessage(err),
      })),
    answerSecretRequestNew: (tabId, promptId, secret, keep) =>
      backend.answerSecretRequestNew(tabId, promptId, secret, keep).catch((err: unknown) => ({
        ok: false as const,
        reason: displayMessage(err),
      })),
    answerSecretRequestHeld: (tabId, promptId, decision) =>
      backend.answerSecretRequestHeld(tabId, promptId, decision).catch((err: unknown) => ({
        ok: false as const,
        reason: displayMessage(err),
      })),
    revokeSessionSecret: (tabId, name) =>
      backend.revokeSessionSecret(tabId, name).catch(() => ({ ok: false })),
    revokeAllSessionSecrets: (tabId) =>
      backend.revokeAllSessionSecrets(tabId).catch(() => ({ revoked: 0 })),
    reconcilePendingDialogs,
    sendPrompt,
    referenceSession,
    abortAgent,
    abortAndPrompt,
    loadAdvisorDefaults,
    setSessionAdvisor,
    setSessionSnoozed,
    setSessionPinned,
    setSessionAutoSettleOnMerge,
    refreshPullRequests,
    holdPrompt,
    cancelHeldPrompt,
    sendHeldPromptNow,
    setScheduledPrompt,
    clearScheduledPrompt,
    runScheduledPromptNow,
    setSessionApprovalMode,
    setSessionCapabilityOverrides,
    setAdvisorModel,
    setModel,
    setThinkingLevel,
    setSteeringMode,
    setFollowUpMode,
    promoteQueuedMessage,
    editQueuedMessage,
    cancelQueuedMessage,
    setInterruptMode,
    setAutoCompaction,
    setFastMode,
    setAgentsPaused,
    setSessionSleepPrevention,
    startLiveVoice,
    parkLiveVoice,
    stopLiveVoice,
    setLiveTalking,
    setLiveTalkLocked,
    cancelLiveTalking,
    flushLiveTalkMute,
    clearLiveError,
    abandonStalledLiveConnect,
    switchLiveVoice,
    reconcileLivePlanReview,
    explainPlanVoice,
    setSessionServiceTier,
    setServiceTier,
    setAutoRetry,
    abortRetry,
    compactSession,
    clearSessionContext,
    exportHtml,
    shareSession,
    anonymizeSession,
    forkIntoNewTab,
    stageRewind,
    performRewind,
    performNavigate,
    stageRewindEntry,
    stageForkEntry,
    performFork,
    stageNavigate,
    renameSessionTo,
    regenerateSessionTitle,
    setPlanMode,
    runSlashCommand,
    runShellCommand,
    abortShellCommands,
    predictWord,
    sendWordPredictionFeedback,
    runGoalCommand,
    runGuidedRoutineCommand,
    runCouncilCommand,
    runVibeCommand,
    setPreciseMode,
    ensurePreciseMode,
    runPreciseCommand,
    runHiddenCommand,
    setTodos,
    refreshState,
    refreshStats,
    refreshAdvisorStats,
    refreshLimits,
    refreshApprovalMode,
    refreshContextBreakdown,
    refreshSessionSpend,
    refreshComposerPredictions,
    requestComposerPrediction,
    refreshStepSummaries,
    switchModelPreset,
    refreshSubagents,
    openSubagent,
    closeSubagent,
  };
}
