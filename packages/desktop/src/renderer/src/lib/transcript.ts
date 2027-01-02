import { formatDuration } from "./duration";
import { stripAttachmentRoutingContext } from "./attachment-routing";
import { type Annotation } from "@omp-ui/core/annotations";
import { splitWireBlockStack } from "./wire-blocks";
import type { ArtifactReference, ArtifactRefreshEntry } from "@omp-ui/core/artifacts";
import { assertArtifactUuid } from "@omp-ui/core/artifacts";
import { boolField, field, isObj, numField, str, strArrayField, strField } from "./fields";
import { splitResolvedMentionContext } from "./mentions";
import { splitDocumentContext, type DocumentRef } from "./document-context";
import { turnDiffFields, type DiffRow } from "@omp-ui/core/diff-rows";
import { parseVaultDetails, type VaultToolDetails } from "@omp-ui/core/vault-shared";
import type { SessionReference } from "@omp-ui/core/types";
import { parseCanvasToolDetails, type CanvasToolDetails } from "@omp-ui/core/canvas-tools";
import { splitChatDigestContext, splitGuestPromptPrefix } from "@omp-ui/core/native-share";
import { parseProviderRetries, type ProviderRetryEntry } from "@omp-ui/core/request-telemetry";
import {
  AGENT_ADVICE_CUSTOM_TYPE,
  FLEET_WAKE_CUSTOM_TYPE,
  SWARM_WAKE_CUSTOM_TYPE,
  parseAgentAdviceCard,
  parseFleetWakeCard,
  parseSwarmWakeCard,
  type AgentAdviceCard,
  type FleetWakeCard,
} from "@omp-ui/core/fleet-wake";
import type { SwarmWakeCard } from "@omp-ui/core/swarm";
import { parseEvalMedia, type EvalMedia } from "./eval-media";
import {
  PLAN_REVIEW_WAKE_CUSTOM_TYPE,
  parsePlanReviewWakeCard,
  type PlanReviewWakeCard,
} from "@omp-ui/core/plan-review";
import {
  COUNCIL_LAUNCH_TYPE,
  parseCouncilLaunchMeta,
  type CouncilLaunchMeta,
} from "@omp-ui/core/council";
import {
  isAsyncNotifyMessage,
  parseAsyncNotifyReports,
  type AsyncNotifyReport,
} from "@omp-ui/core/async-notify";
import { toolResultReplies } from "@omp-ui/core/out-replies";
import { formatBtwInjectText, splitBtwInject } from "@omp-ui/core/side-questions";
import { isAgentPauseFrame, isNonTerminalAgentEnd } from "@omp-ui/core/run-end";
import { parseBashMinimized, type BashMinimized } from "@omp-ui/core/bash-minimized";
import { parseBashTruncation, type BashTruncation } from "@omp-ui/core/bash-truncation";
import { parseBashToolTruncation, type BashToolTruncation } from "@omp-ui/core/bash-tool-truncation";
import {
  parseToolCommandDispatches,
  sameToolCommandDispatches,
  type ToolCommandDispatch,
} from "@omp-ui/core/tool-command-dispatch";
import {
  parseBashPrograms,
  sameBashPrograms,
  type BashProgramEntry,
} from "@omp-ui/core/bash-trace-commands";
import { parseSpillReference, type SpillReference } from "@omp-ui/core/spill";
import { parseWebSearchFailures, type WebSearchProviderFailure } from "@omp-ui/core/web-search-failures";
import {
  isInterruptedAssistant,
  isUserInterruptAbort,
  resolveAbortLabel,
  shouldRenderAbortReason,
} from "@omp-ui/core/assistant-abort";

export interface AdvisorNote {
  note: string;
  severity?: string;
  advisor?: string;
}

export interface UserCitationEntry {
  kind: "IMG" | "VID" | "ATT" | "MDL";
  ref?: number;
  imageIndex?: number;
  path?: string;
  dims?: { w: number; h: number };
  label?: string;
  content?: string;
  agent?: string;
  selector?: string;
}

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  /** Display name of the Multiplayer guest who sent this prompt (`[From <name>]\n` wire prefix). */
  guestSender?: string;
  /** Present when an unread `<chat>` digest was prepended to this prompt. */
  chatDigest?: { count: number; body: string };
  /** Resolved model-context paths removed from the visible prose. */
  fileMentions?: string[];
  /**
   * Image blocks on the message. omp re-encodes on ingest (a PNG comes back as
   * webp), so the mime type here is omp's, not the clipboard's.
   */
  images?: { data: string; mimeType: string }[];
  /** PDF Document Attachments parsed back out of the attached-documents block (ADR-0044). */
  documents?: DocumentRef[];
  /** Quoted selections with comments, parsed back out of the leading annotations block (ADR-0077). */
  annotations?: Annotation[];
  /** Other sessions handed over as references, parsed back out of the leading block (ADR-0085). */
  references?: SessionReference[];
  artifactReferences?: ArtifactReference[];
  /** Refresh requests riding the leading refresh block (ADR-0092), including legacy prompts synthesized from a paired grant. */
  artifactRefreshes?: ArtifactRefreshEntry[];
  /** A pre-ADR-0092 refresh request with no single paired artifact grant — display-only, no library link. */
  legacyArtifactRefresh?: { refreshRequestId: string; title?: string };
  /** Preserved attachment/model citation metadata from richText, XML tags, scratch paths, or hidden custom attachment messages (issue #1554). */
  citations?: UserCitationEntry[];
  /** Epoch ms the prompt was sent (live) or written (backfill); the catch-up digest windows off it (issue #273). */
  timestamp?: number;
}
export interface AssistantItem {
  kind: "assistant";
  id: string;
  text: string;
  thinking: string;
  /** Thinking blocks omp marked as between-tool narration, presented as reply text (issue #884). */
  narration: string;
  /** Sum of the thinking blocks' own measured `duration` in ms (omp 19.4.1, issue #1513).
   *  Absent on older omp and when no block reported one — the work line then keeps its
   *  wall-clock elapsed derivation. */
  thinkingMs?: number;
  /** True when any thinking block in this message carried `titles: true` (omp 19.8.9, issue #1876). */
  thinkingTitled?: boolean;
  /** Latest non-empty trimmed line from a titled thinking block (omp 19.8.9, issue #1876). */
  thinkingTitle?: string;
  streaming: boolean;
  /** message_end only — absent while streaming. */
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    cost: number;
  };
  model?: string;
  provider?: string;
  /** OMP-reported upstream response id, retained only for receipt hover detail. */
  responseId?: string;
  /** OMP-reported routed provider behind an aggregator. */
  upstreamProvider?: string;
  stopReason?: string;
  /**
   * True when the terminal error on this message came from omp's agent loop
   * itself — an unmet soft tool requirement, not a failed provider request
   * (omp ≥ 19.2 `AssistantMessage.errorFromAgentLoop`, issue #1337). Absent
   * on older binaries and on every non-error turn; the transcript appends a
   * distinct notice instead of bare error styling when set.
   */
  errorFromAgentLoop?: boolean;
  /**
   * True when the reply stopped short due to a non-silent abort or an explicit
   * wire `interrupted: true` flag (omp 19.4.1+, issue #1512). Silent aborts
   * leave this unset so the reply closes as done.
   */
  interrupted?: boolean;
  /**
   * True when aborted via a deliberate user or parent-agent interrupt
   * (`Flag.UserInterrupt`, `"Interrupted by user"`, `"Stopped by parent agent"`).
   * Suppresses abort labels while still marking the reply `interrupted`.
   */
  userInterrupted?: boolean;
  /**
   * Operator-facing abort label for non-silent, non-user aborts when the
   * assistant message has no `toolCall` content blocks (omp 19.4.1+, issue #1512).
   */
  abortReason?: string;
  durationMs?: number;
  ttftMs?: number;
  /** OMP-reported provider request id (issue #1625). */
  requestId?: string;
  /** Provider auto-retries recorded on this settled assistant message (issue #1625). */
  providerRetries?: ProviderRetryEntry[];
  /** Longest stream silence in ms stamped by OMP when >= 60_000 (issue #1625). */
  longestSilenceMs?: number;
  /** When the turn completed — epoch ms off the assistant message. */
  timestamp?: number;
}
/** One question a settled `ask` call received an answer (or skipped) for. */
export interface AskAnswerRow {
  /** The form control's `name`; "" when the entry omitted it. */
  name: string;
  question: string;
  /** Submitted answer. An array is a multi-select's picks; "" or [] is a skipped field. */
  answer: string | string[];
}

/** A note attached to one chosen option of an answered ask question. */
export interface AskNoteRow {
  /** The control name it belongs to; "" when unknown. */
  name: string;
  option: string;
  text: string;
}

/** `ask` result details normalized across omp versions (issue #1203). */
export interface AskFacts {
  answers: AskAnswerRow[];
  notes?: AskNoteRow[];
  /** omp's deadline submitted the form's current values, not the user's choice. */
  timedOut: boolean;
}

/** One task item's assignment file as omp recorded it at spawn (omp 18.14 `task.file`). */
export interface RecordedTaskFile {
  /** The item's position in `tasks[]`; 0 for the flat single-spawn shape. */
  index: number;
  /** `taskFile` exactly as the call named it (absolute path or `local://` URL). */
  path: string;
  sha256?: string;
}
/** One spawn row from task `details.results[]`/`progress[]` (omp 19.4.9): the
 *  subagent key `get_subagent_messages` and the Agents pane open by. */
export interface TaskSpawnRow {
  /** The item's position in `tasks[]`; 0 for the flat single-spawn shape. */
  index: number;
  /** omp's subagent id — the transcript file name beside the session file. */
  id: string;
  /** Optional status reported on results[]/progress[] ("completed" | "failed" | "aborted" | "running"). */
  status?: string;
  /** Optional wall-clock ms reported on results[] (durationMs / wallTimeMs). */
  durationMs?: number;
  /** Optional error text reported on failed results[]. */
  error?: string;
  /** Optional score parsed from settled result output ("9/10", "none"). */
  score?: string;
}
/** One spawn's resolved model identity from task result/progress details (issue #1513). */
export interface TaskModelRow {
  /** The item's position in `tasks[]`; 0 for the flat single-spawn shape. */
  index: number;
  /** omp's display string `<provider>/<id>`, optionally suffixed `:<thinkingLevel>`. */
  model: string;
  /** True when a retry fallback served the run instead of its primary model. */
  fallback: boolean;
}
export interface ToolItem {
  kind: "tool";
  id: string;
  toolCallId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error" | "cancelled" | "aborted";
  /** tool_execution_start.intent — the human headline ("Reading hello.txt"). */
  intent?: string;
  /** task result `details.results[]`/`progress[].resolvedModel` + `resolvedModelIsFallback`
   *  (omp 19.4.1, upstream #16017): the model each settled or running spawn actually ran
   *  on, and whether a retry fallback served it. Absent on older omp; the subagent card
   *  shows a model chip per spawn (issue #1513). */
  taskModels?: TaskModelRow[];
  /** Spawned agents this card started, from `details.results[]`/`progress[].id`
   *  (omp 19.4.9): the key `get_subagent_messages` reads a child transcript by,
   *  so the end-of-exchange receipt can fold each child's edits into the turn
   *  that asked for them (issue #1653). */
  taskSpawns?: TaskSpawnRow[];
  /** `details.async.state === "running"` (omp 19.4.9): this card settled while
   *  its spawns were dispatched as background jobs, so their transcripts finish
   *  after the turn — a child read waits for the jobs snapshot to show the job
   *  no longer running (issue #1653). */
  taskAsync?: boolean;
  /** omp 19.1 (`parentToolCallId` on the call's start/end events): the invocation
   *  that made this call when a JS/Python eval cell or a kernel-defined tool calls
   *  a session tool — NOT the id of the eval that defined the tool. Direct calls
   *  omit it; an optional wire field omp-ui never requires. The transcript nests
   *  the card under the parent's (issue #1274). */
  parentToolCallId?: string;
  /** omp 19.1 `toolIntentLabel`: the brief structured-intent label for the
   *  activity line while the call streams; full intent text stays on the card
   *  and in search/ranking. Optional wire field, never required (issue #1274). */
  toolIntentLabel?: string;
  resultText?: string;
  /** Image blocks from tool_result content, same shape as UserItem.images (issue #520).
   *  size/quality: generate_image details.images provenance, omp >= 18.4.0 (issue #672).
   *  original: tool-result-only `blob:sha256:<64-hex>` reference to unscaled bytes (#2037). */
  images?: ToolImage[];
  /** details.model — the image model the tool actually ran (generate_image, issue #672).
   *  Pre-18.4.0 transcripts carry the catalog model here, which is what omp itself
   *  displayed at the time; field presence is the gate, no version check. */
  imageModel?: string;
  /** Structured media evidence from eval tool results (#1989/#1991). */
  media?: EvalMedia;
  /** tool_execution_update.partialResult text, while running. */
  partialText?: string;
  diff?: DiffRow[];
  /** Multi-file edit details.perFileResults (omp): one parsed diff per touched file,
   *  present when the result has at least one usable per-file entry. */
  perFileDiffs?: { path: string; op?: string; rows: DiffRow[] }[];
  /** edit/write details.path, or read details.meta.source.value. */
  path?: string;
  /** edit/write details.op. */
  op?: string;
  /** bash details.wallTimeMs. */
  wallTimeMs?: number;
  /** bash details.cwd (omp 18.18.0): the directory the command actually ran in — an explicit
   *  `cwd` arg or a leading `cd` the executor hoisted. Absent on older results and whenever
   *  the command ran in the session cwd; the card never invents one (issue #1093). */
  cwd?: string;
  /** edit details.errorKind (omp 18.13.0+): why omp refused a failed edit; the card shows it only on error. */
  errorKind?: string;
  /** task details.results[]/progress[] (omp 18.14 `task.file`): the file each item read its
   *  assignment from and the SHA-256 omp recorded, keyed by the call's item index. */
  taskFiles?: RecordedTaskFile[];
  /** details.replies (omp 18.14 `out.enabled`): each `> out://` write a bash run made, shown as
   *  reply prose after the card (issue #969). Grows across tool_execution_update frames. */
  replies?: string[];
  /** bash result `details.meta.minimized` (omp 18.16.0): provenance for output the minimizer rewrote;
   *  absent on older sessions and whenever the payload passed through untouched. */
  minimized?: BashMinimized;
  /** Tool-result middle elision and column cuts; recovery notices remain in the output text. */
  toolTruncation?: BashToolTruncation;
  /** bash result `details.toolCommands` (omp 19.1): every tool command the run
   *  dispatched, in invocation order — the nested rows the card draws under the
   *  bash card, since a command call ships no separate execution frames
   *  (issue #1274). Absent on pre-19.1 results and runs that dispatched none. */
  toolCommands?: ToolCommandDispatch[];
  /** bash result `details.trace` (omp 19.4.9): Work Tape program breakdown
   *  listing executed binaries/utilities in start order (issue #1623). */
  bashPrograms?: BashProgramEntry[];
  /** The omp 19 spill (`local://<id>.log`) this result's output metadata references, when any
   *  carrier names one; the card offers View raw output only when the harness supports reading
   *  it. Parsed from `details.meta`; a pre-19 `artifact://` id lives in the same field and the
   *  harness gate keeps that card action-less (issue #1236). */
  spillRef?: SpillReference;
  /** web_search provider diagnostics decorate the result without changing its verdict. */
  providerFailures?: WebSearchProviderFailure[];
  /** `ask` submitted answers, normalized across omp versions (issue #1203): the card's
   *  question→answer body replaces the raw html arg, so this stays present even when
   *  `notes` is set. Undefined until the call settles (or for malformed details). */
  askFacts?: AskFacts;
  notes?: AdvisorNote[];
  /** omp-ui vault host tool result details (issue #767): the card and the rail's Vault notes read it. */
  vault?: VaultToolDetails;
  artifactDraft?: { version: 1; draftId: string; sourceHash: string };
  canvas?: CanvasToolDetails;
  artifactCapture?: {version: 1; status: "captured"; captureId: string; artifactId: string; refreshRequestId: string} | {version: 1; status: "failed"; artifactId: string; refreshRequestId: string; message: string};
  /** Model is still generating this call's args — no tool_execution_start yet (issue #97). */
  argsStreaming?: boolean;
  /**
   * `tool_execution_start` has arrived: the call genuinely runs (or ran) —
   * including work that parks as a background job. Deliberately distinct from
   * `argsStreaming === false`: `toolcall_end` clears that flag while
   * `tool_execution_start` is still pending, so only this lifecycle fact
   * separates an abandoned preview from real work when a provider replay
   * retracts previews (issue #1089). Set once at execution start and kept
   * after the card settles — replay retraction only ever removes running
   * cards, so the flag needs no clearing.
   */
  executionStarted?: boolean;
  /** assistantMessageEvent.contentIndex, correlating stream deltas within one message. */
  streamIndex?: number;
  /** Accumulated raw args JSON while streaming in delta mode (issue #718);
   *  `args` carries the best-effort parse of it. toolcall_end replaces both
   *  with the authoritative toolCall, so this field never survives into a
   *  settled card. */
  argsText?: string;
  /** Epoch ms the card was created (live) or the carrying message was written (backfill); the catch-up digest windows off it (issue #273). */
  timestamp?: number;
}

/** Native result metadata is only a lookup descriptor, never renderer-authored artifact authority. */
export function parseArtifactToolDetails(details: unknown): Pick<ToolItem, "artifactDraft" | "artifactCapture"> {
  const out: Pick<ToolItem, "artifactDraft" | "artifactCapture"> = {};
  const draft = field(details, "artifactDraft");
  if (isObj(draft) && Object.keys(draft).length === 3 && draft.version === 1 && typeof draft.sourceHash === "string" && /^[a-f0-9]{64}$/.test(draft.sourceHash)) {
    try { assertArtifactUuid(draft.draftId); out.artifactDraft = { version: 1, draftId: draft.draftId, sourceHash: draft.sourceHash }; } catch { /* Invalid metadata remains an ordinary tool result. */ }
  }
  const capture = field(details, "artifactCapture");
  if (isObj(capture) && Object.keys(capture).length === 5 && capture.version === 1) {
    try {
      assertArtifactUuid(capture.artifactId); assertArtifactUuid(capture.refreshRequestId);
      if (capture.status === "captured") {
        assertArtifactUuid(capture.captureId);
        out.artifactCapture = {version: 1, status: "captured", captureId: capture.captureId, artifactId: capture.artifactId, refreshRequestId: capture.refreshRequestId};
      } else if (capture.status === "failed" && typeof capture.message === "string" && capture.message.length <= 2048) {
        out.artifactCapture = {version: 1, status: "failed", artifactId: capture.artifactId, refreshRequestId: capture.refreshRequestId, message: capture.message};
      }
    } catch { /* Invalid metadata has no capture affordance. */ }
  }
  return out;
}

export interface AdvisoryItem {
  kind: "advisory";
  id: string;
  notes: AdvisorNote[];
}
export interface NoticeItem {
  kind: "notice";
  id: string;
  text: string;
  level?: "info" | "warn" | "error";
  source?: string;
  /**
   * Absolute path of the artifact the notice announces (the exported
   * transcript HTML, issue #84). Structured so the view can offer
   * open/reveal actions without parsing the path back out of the text.
   */
  path?: string;
  /**
   * The pre-19.1 omp xdev mount notice (`xd://: mounted …`) collapsed to a
   * count (issue #848): the raw comma-list of `mcp__…` tool names is dropped;
   * `count` is how many MCP tools the notice announced. The view renders a
   * View affordance that opens the CapabilitiesViewer Tools tab instead of
   * the wall.
   */
  mcpMount?: { count: number };
  /**
   * omp ≥19.1 tool-command mount notice ("Tool commands: added a, b; removed
   * c", source "toolCommands") collapsed to its `mcp__`-name counts
   * (issue #1315). The raw name lists are dropped; `added` is the count of
   * added `mcp__…` names, `removed` only present when the notice carried a
   * removed segment with ≥1 `mcp__…` name. Unlike `mcpMount` this is a
   * chronological delta: `buildRuns` coalesces deltas within the same ambient
   * `meta` run (matching tone) into one summed pill, while never hoisting or
   * folding them across conversational exchanges (issue #1415).
   */
  toolCommandMount?: { added: number; removed?: number };
  /**
   * omp's spend-cap stop notice (`source: "cost-gate"`, level error; issue
   * #952). The view adds a button opening Settings → omp, whose Spend caps
   * section edits `session.maxCost`. omp's warning-level cost-gate notice
   * carries no flag.
   */
  costCap?: true;
}
export interface IrcItem {
  kind: "irc";
  id: string;
  from: string;
  text: string;
}
/** Steering prompt handed off from `/btw` to main (`customType: "btw-inject"`, #1828). */
export interface BtwInjectItem {
  kind: "btwInject";
  id: string;
  /** Dedup key across live message_start + message_end. */
  fingerprint: string;
  text: string;
  images?: { data: string; mimeType: string }[];
  timestamp?: number;
}
export interface MarkerItem {
  kind: "marker";
  id: string;
  label: string;
  tone?: "neutral" | "signal" | "copper" | "rose";
  /** Epoch ms the marker fired; live markers only (backfill synthesizes none). The catch-up digest windows off it (issue #273). */
  timestamp?: number;
}
export interface PlanItem {
  kind: "plan";
  id: string;
  title: string;
  planFilePath: string;
  planAbsPath: string | null;
  /** Plan markdown snapshot read off disk; null until loaded or when unreadable. */
  text: string | null;
  /**
   * `invalidated` = the validated source changed under review (§6), NOT a
   * verdict. `dismissed` = the user declined the live review (issue #1012).
   */
  status: "pending" | "executed" | "refined" | "invalidated" | "dismissed";
}
export interface CommandItem {
  kind: "command";
  id: string;
  /** First word without the slash, e.g. "mcp". */
  name: string;
  /** Remainder of the line, may be "". */
  args: string;
  status: "running" | "done" | "failed" | "agent";
  /** rpc failure text when status === "failed". */
  error?: string;
  /** Concatenated command_output text; absent until a frame arrives. */
  output?: string;
  /** An inline action the row offers; only the empty-council refusal sets it. */
  action?: "council-settings";
}
/** One "!" composer command: omp's concurrent bash RPC, no model turn. */
export interface ShellItem {
  kind: "shell";
  id: string;
  /** The line after the leading "!", forwarded verbatim. */
  command: string;
  status: "running" | "done" | "failed" | "cancelled";
  /** Response output; absent until the bash response lands. */
  output?: string;
  /** Absent on a cancelled run — omp omits exitCode there. */
  exitCode?: number;
  truncated?: boolean;
  /** omp's own output cuts; absent on older or untruncated responses. */
  truncation?: BashTruncation;
  /** UTF-16 code units dropped by omp-ui's separate display cap, never upstream bytes. */
  localDroppedChars?: number;
  /** omp's failure text when status === "failed". */
  error?: string;
  /** False for an excludeFromContext run — a recorded entry or a live "!!" row (#1200). */
  shared?: boolean;
  /** omp's fork outcome (≥18.18.2): the command overlapped another on the session shell and ran in a fork of it (issue #1205). */
  fork?: ShellForkOutcome;
  timestamp?: number;
}

/** `BashResult.fork` on the RPC wire (`ShellForkOutcome`): what a forked run left behind in the session shell. */
export interface ShellForkOutcome {
  /** False: what the command set stayed in the fork instead of carrying back into the session's shell. */
  carried: boolean;
  /** True: it left background jobs running in the fork, where later commands' `jobs`/`wait`/`%N` miss them. */
  jobs: boolean;
}

/** A Fleet result or notice omp-ui posted into the dispatching session (#957). */
export interface FleetWakeItem {
  kind: "fleetWake";
  id: string;
  card: FleetWakeCard;
  text: string;
}

/** A Swarm board digest wake omp-ui posted into a swarm member session (ADR-0103). */
export interface SwarmWakeItem {
  kind: "swarmWake";
  id: string;
  card: SwarmWakeCard;
  text: string;
}

/** A Linked Plan-to-Build review loop wake posted into the planner or builder (issue #1690). */
export interface PlanReviewWakeItem {
  kind: "planReviewWake";
  id: string;
  card: PlanReviewWakeCard;
  text: string;
}

/** An explicitly shared or collaboratively delivered persistent-agent advisory note. */
export interface AgentAdviceItem {
  kind: "agentAdvice";
  id: string;
  card: AgentAdviceCard;
  text: string;
}

/**
 * One omp 19 `async-notify` delivery (issue #1235): background output lines a
 * job or service was asked to report (`notify` on `bash`), rendered as a
 * compact per-source card instead of the raw `<system-notice>` model text.
 */
export interface AsyncNotifyItem {
  kind: "asyncNotify";
  id: string;
  /** Identity of the delivery this card renders (omp timestamp + reports); settles the start/end pair. */
  fingerprint: string;
  reports: AsyncNotifyReport[];
  timestamp?: number;
}

/**
 * Hidden replayable council launch metadata emitted by `council-extension.ts`
 * on the `omp-ui-council-launch` custom message. Never renders a row of its
 * own; `buildCouncilWaves` pairs it with the subsequent council `task` call(s).
 */
export interface CouncilLaunchItem {
  kind: "councilLaunch";
  id: string;
  meta: CouncilLaunchMeta;
  timestamp?: number;
}

export interface HumanChatItem {
  kind: "human-chat";
  id: string;
  senderKind: "host" | "guest";
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
  deliveredToAgent: boolean;
}

export type RenderItem =
  | UserItem
  | HumanChatItem
  | AssistantItem
  | ToolItem
  | AdvisoryItem
  | NoticeItem
  | IrcItem
  | BtwInjectItem
  | MarkerItem
  | PlanItem
  | CommandItem
  | ShellItem
  | FleetWakeItem
  | SwarmWakeItem
  | PlanReviewWakeItem
  | AgentAdviceItem
  | AsyncNotifyItem
  | CouncilLaunchItem;

let counter = 0;

/** Marker labels are hairlines — long provider errors get clipped. */
function truncateLabel(s: string, max = 120): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/**
 * The omp xdev mount notice (`xd://: mounted a, b, c…`, source "xdev") carrying
 * MCP tools → the MCP-tool count it announces. Null for anything else —
 * including mounted lists with zero `mcp__` names, mixed segments
 * (`"mounted …; unmounted …"`), and every other notice — which all keep
 * their verbatim text (issue #848).
 */
export function mcpMountCount(text: string): { count: number } | null {
  const m = /^xd:\/\/: mounted ((?:[^,;]+)(?:, [^,;]+)*)$/.exec(text);
  if (m === null) return null;
  const names = m[1]!.split(", ").map((s) => s.trim());
  const mcp = names.filter((n) => n.startsWith("mcp__"));
  return mcp.length === 0 ? null : { count: mcp.length };
}

/**
 * The omp ≥19.1 tool-command mount notice ("Tool commands: added …; removed
 * …", source "toolCommands") → its `mcp__`-name counts, or null when the text
 * is not exactly that shape or carries no `mcp__…` name (issue #1315 —
 * companion of `mcpMountCount`). Tool identifiers never contain `,` or `; `,
 * so the split-and-validate parsing is exact; anything else (e.g.
 * "Tool commands: updated …") misses the regex and stays verbatim. A segment
 * with zero `mcp__` names still permits a collapse when the other segment has
 * one, mirroring #848's rule that any ≥1 `mcp__` name collapses the whole list.
 */
function parseToolCommandMountLists(
  text: string,
): { segs: Array<"added" | "removed">; all: string[]; mcp: Record<"added" | "removed", string[]> } | null {
  const m = /^Tool commands: (added|removed) (.+?)(?:; (added|removed) (.+))?$/.exec(text);
  if (m === null) return null;
  // The emitter always words the segments "added …" first, then "removed …";
  // accept either order defensively, reject anything else.
  const segs: Array<"added" | "removed"> = [m[1] as "added" | "removed"];
  if (m[3] !== undefined) segs.push(m[3] as "added" | "removed");
  if (new Set(segs).size !== segs.length) return null;
  const all: string[] = [];
  const mcp: Record<"added" | "removed", string[]> = { added: [], removed: [] };
  for (const [i, kind] of segs.entries()) {
    const body = (i === 0 ? m[2] : m[4])!;
    const names = body.split(", ").map((s) => s.trim());
    if (names.some((n) => n.length === 0)) return null;
    all.push(...names);
    mcp[kind] = names.filter((n) => n.startsWith("mcp__"));
  }
  return { segs, all, mcp };
}

export function toolCommandMountCounts(
  text: string,
): { added: number; removed?: number } | null {
  const parsed = parseToolCommandMountLists(text);
  if (parsed === null) return null;
  const added = parsed.mcp.added.length;
  const removed = parsed.segs.includes("removed") ? parsed.mcp.removed.length : undefined;
  if (added === 0 && (removed ?? 0) === 0) return null;
  return removed === undefined || removed === 0 ? { added } : { added, removed };
}

/**
 * True when a `toolCommands` mount notice lists exclusively app-owned `omp-ui_*`
 * discoverable host tools (zero `mcp__` names and zero third-party tool names).
 * Those are part of the session baseline and inspectable in Capabilities → Tools,
 * so emitting an ambient notice wall on startup or `set_host_tools` updates is noise.
 */
export function isHostToolCommandMountOnly(text: string): boolean {
  const parsed = parseToolCommandMountLists(text);
  return parsed !== null && parsed.all.length > 0 && parsed.all.every((n) => n.startsWith("omp-ui_"));
}

export function markerItem(label: string, tone?: MarkerItem["tone"], timestamp = Date.now()): MarkerItem {
  return { kind: "marker", id: `marker-${++counter}`, label, tone, timestamp };
}

export function noticeItem(text: string, level?: NoticeItem["level"]): NoticeItem {
  return { kind: "notice", id: `notice-${++counter}`, text, level };
}

export function commandItem(name: string, args: string): CommandItem {
  return { kind: "command", id: `command-${++counter}`, name, args, status: "running" };
}

export function shellItem(command: string, excludeFromContext = false): ShellItem {
  return {
    kind: "shell",
    id: `shell-${++counter}`,
    command,
    status: "running",
    // A live excluded row matches the history backfill's `shared:false` (issue #1200).
    ...(excludeFromContext ? { shared: false } : {}),
    timestamp: Date.now(),
  };
}
/**
 * `BashResult.fork` (`ShellForkOutcome`, omp ≥18.18.2): set only when the
 * command overlapped another on the session's persistent shell and ran in a
 * fork of it. Both fields must be booleans; anything else — older omp, a
 * recorded entry that never persists `fork` — reads as absent (issue #1205).
 */
export function parseShellFork(result: unknown): ShellForkOutcome | undefined {
  const fork = field(result, "fork");
  if (!isObj(fork)) return undefined;
  const carried = boolField(fork, "carried");
  const jobs = boolField(fork, "jobs");
  return carried !== undefined && jobs !== undefined ? { carried, jobs } : undefined;
}

/** Keep omp's head/tail preview intact; disclose only our separate legacy display cut. */
export function shellOutputFields(result: unknown): Pick<ShellItem, "output" | "truncated" | "truncation" | "localDroppedChars" | "fork"> {
  const output = strField(result, "output") ?? "";
  const truncated = boolField(result, "truncated") === true;
  const truncation = parseBashTruncation(result);
  const fork = parseShellFork(result);
  const localCap = 64 * 1024;
  if (truncated || truncation !== undefined || output.length <= localCap) {
    return { output, truncated, ...(truncation ? { truncation } : {}), ...(fork ? { fork } : {}) };
  }
  // String.length counts UTF-16 code units. Avoid leaving half of a surrogate pair.
  const last = output.charCodeAt(localCap - 1);
  const next = output.charCodeAt(localCap);
  const end = last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
    ? localCap - 1
    : localCap;
  return { output: output.slice(0, end), truncated, localDroppedChars: output.length - end, ...(fork ? { fork } : {}) };
}

/**
 * True while the transcript carries no exchange — only ambient notices,
 * markers, and command rows (a fresh session already holds the xd:// notice
 * and the thinking-level marker; a pre-prompt slash command is ambient, not
 * an exchange). Any other kind — user, assistant, tool, plan, advisory,
 * irc — means a conversation exists and the fresh-session hero must yield
 * to the full transcript.
 */
export function preExchange(items: readonly RenderItem[]): boolean {
  return items.every(
    (i) => i.kind === "notice" || i.kind === "marker" || i.kind === "command" || i.kind === "councilLaunch",
  );
}

/** One huge bash result must not make the whole search quadratic. */
const SEARCH_TEXT_LIMIT = 32_000;

/**
 * The text find-within searches inside one render item (issue #270) — the
 * kind's searchable fields joined by newlines, undefined/empty fields skipped.
 */
export function itemSearchText(item: RenderItem): string {
  const fields: (string | null | undefined)[] = [];
  switch (item.kind) {
    case "user":
      fields.push(item.text);
      break;
    case "assistant":
      fields.push(item.text, item.thinking);
      break;
    case "tool":
      fields.push(
        item.name,
        item.intent,
        ...(item.toolCommands?.map((d) => d.tool) ?? []),
        ...(item.bashPrograms?.map((p) => p.name ?? p.command) ?? []),
        typeof item.args === "string" ? item.args : JSON.stringify(item.args),
        item.path,
        item.op,
        item.resultText,
        item.partialText,
        ...(item.replies ?? []),
      );
      break;
    case "advisory":
      fields.push(...item.notes.flatMap((n) => [n.advisor, n.note]));
      break;
    case "notice":
      fields.push(item.text);
      break;
    case "irc":
      fields.push(item.from, item.text);
      break;
    case "btwInject":
      fields.push("btw → main", item.text);
      break;
    case "marker":
      fields.push(item.label);
      break;
    case "plan":
      fields.push(item.title, item.text);
      break;
    case "command":
      fields.push(item.name, item.args, item.output, item.error);
      break;
    case "shell":
      fields.push(item.command, item.output, item.error);
      break;
    case "fleetWake":
      fields.push(item.card.title, item.card.machine, item.text);
      break;
    case "swarmWake":
      fields.push(item.card.swarmTitle, item.card.handle, item.text);
      break;
    case "planReviewWake":
      fields.push(item.card.planTitle, item.card.kind, item.text);
      break;
    case "agentAdvice":
      fields.push(item.card.name, item.text);
      break;
    case "asyncNotify":
      fields.push(...item.reports.flatMap((r) => [r.id, r.pattern, ...r.lines]));
      break;
    case "councilLaunch":
      return "";
  }
  const text = fields
    .filter((f): f is string => typeof f === "string" && f !== "")
    .join("\n");
  return text.length <= SEARCH_TEXT_LIMIT ? text : text.slice(0, SEARCH_TEXT_LIMIT);
}

/**
 * Find-within (issue #270): ids of the items holding `query` as a
 * case-insensitive literal substring, in transcript order — one entry per
 * matching item. A blank query matches nothing.
 */
export function findMatches(items: readonly RenderItem[], query: string): string[] {
  if (query.trim() === "") return [];
  const needle = query.toLowerCase();
  const out: string[] = [];
  for (const item of items) {
    if (itemSearchText(item).toLowerCase().includes(needle)) out.push(item.id);
  }
  return out;
}

export function planProposalItem(
  title: string,
  planFilePath: string,
  planAbsPath: string | null,
): PlanItem {
  return {
    kind: "plan",
    id: `plan-${++counter}`,
    title,
    planFilePath,
    planAbsPath,
    text: null,
    status: "pending",
  };
}

/**
 * Settles every run-scoped item still active when the run itself ends.
 * Tool status records why work stopped; assistant streaming loses its caret
 * and liveness obligation regardless of the tool settlement reason.
 */
export function settleRunningItems(
  items: RenderItem[],
  settled: "cancelled" | "aborted" = "cancelled",
): RenderItem[] {
  const hasRunning = items.some(
    (item) =>
      (item.kind === "tool" && item.status === "running") ||
      (item.kind === "assistant" && item.streaming),
  );
  if (!hasRunning) return items;
  return items.map((item) => {
    if (item.kind === "tool" && item.status === "running") {
      return { ...item, status: settled };
    }
    if (item.kind === "assistant" && item.streaming) {
      return { ...item, streaming: false };
    }
    return item;
  });
}

function contentBlocks(content: unknown): Record<string, unknown>[] {
  return Array.isArray(content) ? content.filter(isObj) : [];
}

export function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  return contentBlocks(content)
    .filter((b) => b.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("\n");
}

const ORIGINAL_BLOB_REF_RE = /^blob:sha256:([a-f0-9]{64})$/;

export interface ToolImage {
  data: string;
  mimeType: string;
  size?: string;
  quality?: string;
  model?: string;
  original?: string;
}

/** Image blocks of a content payload: `data` required, `mimeType` defaults to image/png. */
function imagesFromContent(content: unknown): { data: string; mimeType: string }[] {
  const images: { data: string; mimeType: string }[] = [];
  for (const block of contentBlocks(content)) {
    if (block.type !== "image") continue;
    const data = str(block.data);
    if (data === undefined) continue;
    images.push({ data, mimeType: str(block.mimeType) ?? "image/png" });
  }
  return images;
}

/** Tool-result image blocks: retains validated `original` blob refs (#2037). */
function toolImagesFromContent(content: unknown): ToolImage[] {
  const images: ToolImage[] = [];
  for (const block of contentBlocks(content)) {
    if (block.type !== "image") continue;
    const data = str(block.data);
    if (data === undefined) continue;
    const rawOriginal = str(block.original);
    const original = rawOriginal !== undefined && ORIGINAL_BLOB_REF_RE.test(rawOriginal) ? rawOriginal : undefined;
    images.push({
      data,
      mimeType: str(block.mimeType) ?? "image/png",
      ...(original !== undefined ? { original } : {}),
    });
  }
  return images;
}

/** generate_image details.images: image blocks live in details, not content (issue #672). */
function imagesFromDetails(
  details: unknown,
): { data: string; mimeType: string; size?: string; quality?: string; model?: string }[] {
  if (!isObj(details) || !Array.isArray(details.images)) return [];
  const out: { data: string; mimeType: string; size?: string; quality?: string; model?: string }[] = [];
  for (const im of details.images) {
    if (!isObj(im)) continue;
    const data = str(im.data);
    if (data === undefined) continue;
    out.push({
      data,
      mimeType: str(im.mimeType) ?? "image/png",
      ...(str(im.size) !== undefined ? { size: str(im.size) } : {}),
      ...(str(im.quality) !== undefined ? { quality: str(im.quality) } : {}),
      ...(str(im.model) !== undefined ? { model: str(im.model) } : {}),
    });
  }
  return out;
}

/** Conditional images/imageModel — content blocks first, then generate_image details. */
function imagesField(
  content: unknown,
  details: unknown,
  text = "",
  toolName?: string,
): Pick<ToolItem, "images" | "imageModel"> {
  let images: ToolImage[] = toolImagesFromContent(content);
  const detailImages = imagesFromDetails(details);
  const usedDetails = images.length === 0 && detailImages.length > 0;
  let imageModel: string | undefined;
  if (usedDetails) {
    images = detailImages;
  }
  if (images.length > 0) {
    if (usedDetails) imageModel = strField(details, "model") ?? undefined;
    const isMediaTool = toolName === "eval" || toolName === "generate_image";
    if (isMediaTool && text.length > 0) {
      const sizeMatches = Array.from(text.matchAll(/\b(\d{2,5}x\d{2,5})\b/g)).map((m) => m[1]!);
      const qualityMatches = Array.from(text.matchAll(/\bquality:\s*([a-zA-Z0-9_-]+)/gi)).map((m) => m[1]!);
      const modelMatch = /^Model:\s*(.+?)(?:\s+\(voice\s+[^)]+\))?$/m.exec(text);
      if (sizeMatches.length === images.length || qualityMatches.length === images.length) {
        images = images.map((im, i) => ({
          ...im,
          ...(im.size === undefined && sizeMatches.length === images.length ? { size: sizeMatches[i] } : {}),
          ...(im.quality === undefined && qualityMatches.length === images.length ? { quality: qualityMatches[i] } : {}),
        }));
      }
      if (imageModel === undefined && modelMatch !== null) {
        imageModel = modelMatch[1]!.trim();
      }
    }
  }
  return {
    ...(images.length > 0 ? { images } : {}),
    ...(imageModel !== undefined ? { imageModel } : {}),
  };
}

const ATT_CONTENT_CAP = 16 * 1024;
const MODEL_AGENT_RE = /^m([1-9][0-9]*)$/;
const ROUTING_FILES_HEAD_RE =
  /\[omp-ui attachment routing: For tool calls, this prompt's attached images? (?:is|are) available as attachment:\/\/1[^\n]*? The same images? (?:is|are) saved as (?:a file|files, in the same order):\n([\s\S]*?)\n\]$/;
const INLINE_CITATION_TAG_RE =
  /<(IMG|VID|MDL)\b([^>]*?)\/>|<ATT\b([^>]*?)>([\s\S]*?)<\/ATT>/g;
const XML_ATTR_RE = /\b([a-zA-Z_][\w-]*)="([^"]*)"/g;

function positiveSafeInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1) return value;
  if (typeof value === "string" && /^[1-9][0-9]*$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

function parseDims(value: unknown): { w: number; h: number } | undefined {
  if (!isObj(value)) return undefined;
  const w = positiveSafeInt(value.w ?? value.width);
  const h = positiveSafeInt(value.h ?? value.height);
  return w !== undefined && h !== undefined ? { w, h } : undefined;
}

function flattenRichTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const node of content) {
    if (typeof node === "string") {
      parts.push(node);
    } else if (isObj(node)) {
      if (typeof node.text === "string") parts.push(node.text);
      else if (node.content !== undefined) parts.push(flattenRichTextContent(node.content));
    }
  }
  return parts.join("");
}

function capAttContent(text: string): string {
  return text.length > ATT_CONTENT_CAP ? text.slice(0, ATT_CONTENT_CAP) : text;
}

function citationsFromRichText(richText: unknown): UserCitationEntry[] {
  if (!Array.isArray(richText)) return [];
  const out: UserCitationEntry[] = [];
  const walk = (nodes: unknown[]): void => {
    for (const node of nodes) {
      if (!isObj(node)) continue;
      const type = str(node.type);
      if (type === "image" || type === "video") {
        const n = positiveSafeInt(node.n);
        const ref = positiveSafeInt(node.ref) ?? n;
        const dims = parseDims(node.dims);
        const path = str(node.link) ?? str(node.path);
        out.push({
          kind: type === "image" ? "IMG" : "VID",
          ...(ref !== undefined ? { ref } : {}),
          ...(n !== undefined ? { imageIndex: n } : {}),
          ...(dims !== undefined ? { dims } : {}),
          ...(path !== undefined ? { path } : {}),
        });
      } else if (type === "paste") {
        if (node.wrapped === true) {
          const n = positiveSafeInt(node.n);
          const ref = positiveSafeInt(node.ref) ?? n;
          const content = capAttContent(flattenRichTextContent(node.content));
          out.push({
            kind: "ATT",
            ...(ref !== undefined ? { ref } : {}),
            content,
          });
        }
        if (Array.isArray(node.content)) walk(node.content);
      } else if (type === "model") {
        const agent = str(node.agent);
        const match = agent ? MODEL_AGENT_RE.exec(agent) : null;
        const ref = match ? positiveSafeInt(match[1]) : positiveSafeInt(node.ref);
        const label = str(node.name);
        const selector = str(node.selector);
        out.push({
          kind: "MDL",
          ...(ref !== undefined ? { ref } : {}),
          ...(label !== undefined ? { label } : {}),
          ...(agent !== undefined ? { agent } : {}),
          ...(selector !== undefined ? { selector } : {}),
        });
      }
    }
  };
  walk(richText);
  return out;
}

function parseXmlAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  XML_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = XML_ATTR_RE.exec(raw)) !== null) {
    attrs[m[1]!] = m[2]!;
  }
  return attrs;
}

function extractRoutingScratchPaths(rawText: string, imageCount: number): string[] {
  if (imageCount <= 0) return [];
  const m = ROUTING_FILES_HEAD_RE.exec(rawText);
  if (!m) return [];
  const lines = m[1]!.split("\n").map((s) => s.trim()).filter((s) => s !== "");
  return lines.length === imageCount ? lines : [];
}

function citationsFromRawText(rawText: string, imageCount: number): UserCitationEntry[] {
  const out: UserCitationEntry[] = [];
  const scratchPaths = extractRoutingScratchPaths(rawText, imageCount);
  const claimedImgIndices = new Set<number>();

  if (rawText.includes("<IMG") || rawText.includes("<VID") || rawText.includes("<ATT") || rawText.includes("<MDL")) {
    INLINE_CITATION_TAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_CITATION_TAG_RE.exec(rawText)) !== null) {
      if (m[1] !== undefined) {
        const tag = m[1] as "IMG" | "VID" | "MDL";
        const attrs = parseXmlAttrs(m[2] ?? "");
        const ref = positiveSafeInt(attrs.id);
        if (tag === "IMG" || tag === "VID") {
          const w = positiveSafeInt(attrs.w ?? attrs.width);
          const h = positiveSafeInt(attrs.h ?? attrs.height);
          const dims = w !== undefined && h !== undefined ? { w, h } : undefined;
          const idx = positiveSafeInt(attrs.index) ?? ref;
          const path = attrs.path ?? attrs.link ?? (tag === "IMG" && idx !== undefined ? scratchPaths[idx - 1] : undefined);
          if (tag === "IMG" && idx !== undefined) claimedImgIndices.add(idx);
          out.push({
            kind: tag,
            ...(ref !== undefined ? { ref } : {}),
            ...(idx !== undefined ? { imageIndex: idx } : {}),
            ...(dims !== undefined ? { dims } : {}),
            ...(path !== undefined ? { path } : {}),
          });
        } else {
          const agent = attrs.agent;
          const agentMatch = agent ? MODEL_AGENT_RE.exec(agent) : null;
          const resolvedRef = ref ?? (agentMatch ? positiveSafeInt(agentMatch[1]) : undefined);
          out.push({
            kind: "MDL",
            ...(resolvedRef !== undefined ? { ref: resolvedRef } : {}),
            ...(attrs.name ? { label: attrs.name } : {}),
            ...(agent ? { agent } : {}),
            ...(attrs.selector ? { selector: attrs.selector } : {}),
          });
        }
      } else {
        const attrs = parseXmlAttrs(m[3] ?? "");
        const ref = positiveSafeInt(attrs.id);
        const content = capAttContent(m[4] ?? "");
        out.push({
          kind: "ATT",
          ...(ref !== undefined ? { ref } : {}),
          ...(attrs.name ? { label: attrs.name } : {}),
          content,
        });
      }
    }
  }

  if (scratchPaths.length > 0) {
    for (let i = 0; i < scratchPaths.length; i++) {
      const idx = i + 1;
      if (claimedImgIndices.has(idx)) continue;
      out.push({
        kind: "IMG",
        imageIndex: idx,
        path: scratchPaths[i]!,
      });
    }
  }

  return out;
}

function isHiddenAttachmentCustomMessage(message: Record<string, unknown>): boolean {
  return (
    message.role === "custom" &&
    (message.customType === "image-attachment" || message.customType === "video-attachment")
  );
}

function citationFromAttachmentCustomMessage(message: Record<string, unknown>): UserCitationEntry | null {
  if (!isHiddenAttachmentCustomMessage(message)) return null;
  const kind = message.customType === "video-attachment" ? "VID" : "IMG";
  const details = isObj(message.details) ? message.details : null;
  if (!details) return null;
  const imageIndex = positiveSafeInt(details.index);
  const ref = positiveSafeInt(details.ref) ?? imageIndex;
  const path = str(details.path);
  const dims = parseDims(details.dims);
  return {
    kind,
    ...(ref !== undefined ? { ref } : {}),
    ...(imageIndex !== undefined ? { imageIndex } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(dims !== undefined ? { dims } : {}),
  };
}

function mergeUserCitations(
  primary: readonly UserCitationEntry[],
  extra: readonly UserCitationEntry[],
): UserCitationEntry[] {
  if (extra.length === 0) return [...primary];
  if (primary.length === 0) return [...extra];
  const merged = [...primary];
  for (const entry of extra) {
    const existingIdx = merged.findIndex(
      (c) =>
        c.kind === entry.kind &&
        ((entry.ref !== undefined && c.ref === entry.ref) ||
          (entry.imageIndex !== undefined && c.imageIndex === entry.imageIndex)),
    );
    if (existingIdx !== -1) {
      const existing = merged[existingIdx]!;
      merged[existingIdx] = {
        ...entry,
        ...existing,
        path: existing.path ?? entry.path,
        dims: existing.dims ?? entry.dims,
        label: existing.label ?? entry.label,
        content: existing.content ?? entry.content,
      };
    } else {
      merged.push(entry);
    }
  }
  return merged;
}

export function userContentFromContent(
  content: unknown,
  richText?: unknown,
): Pick<UserItem, "text" | "guestSender" | "fileMentions" | "images" | "documents" | "annotations" | "references" | "artifactReferences" | "artifactRefreshes" | "legacyArtifactRefresh" | "citations"> {
  const blocks = typeof content === "string" ? [] : contentBlocks(content);
  const rawText =
    typeof content === "string"
      ? content
      : blocks
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text as string)
          .join("\n");
  const images = imagesFromContent(content);
  const richCitations = citationsFromRichText(richText);
  const citations =
    richCitations.length > 0 ? richCitations : citationsFromRawText(rawText, images.length);
  const visibleText = stripAttachmentRoutingContext(rawText, images.length);
  const { sender: guestSender, text: unprefixed } = splitGuestPromptPrefix(visibleText);
  const { digest: chatDigestBody, messageCount: chatDigestCount, text: afterDigest } =
    splitChatDigestContext(unprefixed);
  // File blocks precede the document block on the wire, and the mention
  // splitter anchors its close at end-of-text — the document block must go
  // first or the file block would never parse as terminal. Everything else
  // omp-ui wraps around the prose peels off `splitWireBlockStack`, whose one
  // canonical order (ADR-0092) every surface shares; it all comes off before
  // the mention split, so a quoted `@path` never counts as one of the
  // prompt's mentions.
  const { text: docless, documents } = splitDocumentContext(afterDigest);
  // The canonical block order (refresh → session refs → artifact refs →
  // legacy refresh → annotations) lives in wire-blocks.ts; every surface
  // strips through the same stack so live and history rows can't drift.
  const stack = splitWireBlockStack(docless);
  const { text, paths } = splitResolvedMentionContext(stack.text);
  // A pre-ADR-0092 refresh prompt paired with exactly one artifact
  // reference gets the same card as the new form: the grant carries the
  // artifact this request refreshed. Without that pairing there is nothing
  // to link, so it stays a display-only legacy marker.
  const refreshes = [...stack.refreshes];
  let legacyArtifactRefresh: UserItem["legacyArtifactRefresh"];
  if (stack.legacyRefreshRequestId !== null) {
    const paired = stack.artifactReferences.length === 1 ? stack.artifactReferences[0]! : null;
    if (paired !== null)
      refreshes.push({ version: 1, refreshRequestId: stack.legacyRefreshRequestId, artifactId: paired.artifactId, title: paired.title, datasetIds: [] });
    else legacyArtifactRefresh = { refreshRequestId: stack.legacyRefreshRequestId };
  }
  return {
    text,
    ...(guestSender !== null ? { guestSender } : {}),
    ...(chatDigestBody !== null
      ? { chatDigest: { count: chatDigestCount, body: chatDigestBody } }
      : {}),
    ...(paths.length > 0 ? { fileMentions: paths } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(documents.length > 0 ? { documents } : {}),
    ...(stack.annotations.length > 0 ? { annotations: stack.annotations } : {}),
    ...(stack.references.length > 0 ? { references: stack.references } : {}),
    ...(stack.artifactReferences.length > 0 ? { artifactReferences: stack.artifactReferences } : {}),
    ...(refreshes.length > 0 ? { artifactRefreshes: refreshes } : {}),
    ...(legacyArtifactRefresh !== undefined ? { legacyArtifactRefresh } : {}),
    ...(citations.length > 0 ? { citations } : {}),
  };
}

/** Splits thinking blocks into pane text and omp-tagged narration (issue #884); narration joins double-newline.
 *  `thinkingMs` sums the per-block `duration` omp records since 19.4.1 (upstream pi-ai, issue #1513):
 *  the model's own thinking time in ms, carried only when at least one block measured it. */
/** Extracts the latest non-empty trimmed line from a titled thinking block (omp 19.8.9). */
export function latestThinkingTitle(thinking: string): string | undefined {
  const trimmed = thinking.trimEnd();
  if (trimmed === "") return undefined;
  const lastNl = trimmed.lastIndexOf("\n");
  const line = (lastNl === -1 ? trimmed : trimmed.slice(lastNl + 1)).replace(/\s+/g, " ").trim();
  return line === "" ? undefined : line;
}

function isTitledThinkingEvent(ame: Record<string, unknown>): boolean {
  const contentIndex = typeof ame.contentIndex === "number" ? ame.contentIndex : -1;
  if (contentIndex < 0) return false;
  const partial = isObj(ame.partial) ? ame.partial : null;
  const content = Array.isArray(partial?.content) ? partial.content : [];
  const raw = content[contentIndex];
  return isObj(raw) && raw.type === "thinking" && raw.titles === true;
}

function thinkingSplitFromContent(content: unknown): {
  thinking: string;
  narration: string;
  thinkingMs?: number;
  thinkingTitled?: boolean;
  thinkingTitle?: string;
} {
  const thinking: string[] = [];
  const narration: string[] = [];
  let thinkingMs = 0;
  let hasThinkingMs = false;
  let thinkingTitled = false;
  let thinkingTitle: string | undefined;
  for (const b of contentBlocks(content)) {
    if (b.type !== "thinking" || typeof b.thinking !== "string") continue;
    const duration = numField(b, "duration");
    if (duration !== undefined && Number.isFinite(duration) && duration > 0) {
      thinkingMs += duration;
      hasThinkingMs = true;
    }
    if (b.narration === true) {
      narration.push(b.thinking);
    } else {
      thinking.push(b.thinking);
      if (b.titles === true) {
        thinkingTitled = true;
        const title = latestThinkingTitle(b.thinking);
        if (title !== undefined) thinkingTitle = title;
      }
    }
  }
  return {
    thinking: thinking.join("\n"),
    narration: narration.join("\n\n"),
    ...(hasThinkingMs ? { thinkingMs } : {}),
    ...(thinkingTitled ? { thinkingTitled: true } : {}),
    ...(thinkingTitle !== undefined ? { thinkingTitle } : {}),
  };
}

/**
 * The accounting tail of an assistant `message_end`. Deliberately narrow: the
 * same message carries `providerPayload`, a multi-megabyte raw response that
 * must never reach a render item.
 */
function assistantMeta(message: Record<string, unknown>): Partial<AssistantItem> {
  const usageRaw = field(message, "usage");
  const usage =
    usageRaw !== null && typeof usageRaw === "object"
      ? {
          input: numField(usageRaw, "input") ?? 0,
          output: numField(usageRaw, "output") ?? 0,
          cacheRead: numField(usageRaw, "cacheRead") ?? 0,
          cacheWrite: numField(usageRaw, "cacheWrite") ?? 0,
          total: numField(usageRaw, "totalTokens") ?? 0,
          cost: numField(field(usageRaw, "cost"), "total") ?? 0,
        }
      : undefined;
  const rawStopReason = strField(message, "stopReason");
  const errorId = numField(message, "errorId");
  const errorMessage = strField(message, "errorMessage");
  const explicitInterrupted = boolField(message, "interrupted");
  const interrupted = isInterruptedAssistant({
    stopReason: rawStopReason,
    errorId,
    errorMessage,
    interrupted: explicitInterrupted,
  });
  const stopReason = rawStopReason === "aborted" && !interrupted ? "stop" : rawStopReason;
  const userInterrupted = interrupted && isUserInterruptAbort({ errorId, errorMessage });
  const hasToolCall = contentBlocks(message.content).some((b) => b.type === "toolCall");
  const abortReason =
    !hasToolCall &&
    shouldRenderAbortReason({
      stopReason: rawStopReason,
      errorId,
      errorMessage,
      interrupted: explicitInterrupted,
    })
      ? resolveAbortLabel({ errorId, errorMessage })
      : undefined;
  const rawRequestId = strField(message, "requestId")?.trim();
  const providerRetries = parseProviderRetries(field(message, "providerRetries"));
  const rawLongestSilenceMs = numField(message, "longestSilenceMs");
  const longestSilenceMs =
    rawLongestSilenceMs !== undefined && Number.isFinite(rawLongestSilenceMs) && rawLongestSilenceMs > 0
      ? rawLongestSilenceMs
      : undefined;
  return {
    usage,
    model: strField(message, "model"),
    provider: strField(message, "provider"),
    responseId: strField(message, "responseId"),
    ...(rawRequestId ? { requestId: rawRequestId } : {}),
    upstreamProvider: strField(message, "upstreamProvider"),
    stopReason,
    // Only a true flag is carried: absent covers older binaries and every
    // ordinary turn, so no consumer distinguishes false from missing.
    ...(boolField(message, "errorFromAgentLoop") === true ? { errorFromAgentLoop: true } : {}),
    ...(interrupted ? { interrupted: true } : {}),
    ...(userInterrupted ? { userInterrupted: true } : {}),
    ...(abortReason !== undefined ? { abortReason } : {}),
    durationMs: numField(message, "duration"),
    ttftMs: numField(message, "ttft"),
    ...(providerRetries.length > 0 ? { providerRetries } : {}),
    ...(longestSilenceMs !== undefined ? { longestSilenceMs } : {}),
    timestamp: numField(message, "timestamp"),
  };
}

/**
 * The distinct notice for an assistant turn omp's agent loop stopped itself
 * (issue #1337, omp ≥ 19.2 `AssistantMessage.errorFromAgentLoop`) — most
 * commonly a soft tool requirement the model kept missing. This is not a
 * failed provider request: it reads as actionable, in omp's own words when
 * it carried any. Null for every ordinary message, including provider-error
 * ones, which keep today's bare error styling.
 */
function agentLoopStopNotice(message: Record<string, unknown>): NoticeItem | null {
  if (boolField(message, "errorFromAgentLoop") !== true) return null;
  const errorMessage = strField(message, "errorMessage")?.trim();
  return noticeItem(
    errorMessage && errorMessage !== ""
      ? errorMessage
      : "turn stopped by the agent loop: a required tool call never satisfied its requirement",
    "warn",
  );
}

/**
 * A valid execution directory from `details.cwd` (omp 18.18.0) or an explicit
 * `args.cwd`: a non-blank string, or nothing. Absent or malformed metadata
 * never yields an invented path, and old results simply carry none (issue #1093).
 */
export function cwdText(obj: unknown): string | undefined {
  const cwd = strField(obj, "cwd");
  return cwd !== undefined && cwd.trim().length > 0 ? cwd : undefined;
}

/** Per-tool `result.details`: edit/write carry `path`/`op` (a failed edit `errorKind`), read hides it under meta.source. */
function detailFacts(
  details: unknown,
): Pick<ToolItem, "wallTimeMs" | "errorKind"> & { cwd?: string } {
  const cwd = cwdText(details);
  return {

    wallTimeMs: numField(details, "wallTimeMs"),
    errorKind: strField(details, "errorKind"),
    ...(cwd !== undefined ? { cwd } : {}),
  };
}

/**
 * task `details.results[]` (settled spawns) and `details.progress[]` (running or
 * async spawns) both spread `{ taskFile, taskFileSha256 }` onto file-backed items;
 * a later results entry wins over progress for the same index.
 */
function recordedTaskFiles(details: unknown): RecordedTaskFile[] {
  const byIndex = new Map<number, RecordedTaskFile>();
  for (const key of ["progress", "results"] as const) {
    const entries = field(details, key);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const path = strField(entry, "taskFile");
      if (path === undefined) continue;
      const index = numField(entry, "index") ?? 0;
      const sha256 = strField(entry, "taskFileSha256");
      byIndex.set(index, { index, path, ...(sha256 !== undefined ? { sha256 } : {}) });
    }
  }
  return [...byIndex.values()];
}

function taskFilesField(details: unknown): Pick<ToolItem, "taskFiles"> {
  const taskFiles = recordedTaskFiles(details);
  return taskFiles.length > 0 ? { taskFiles } : {};
}

/**
 * task `details.results[]`/`details.progress[]` rows carrying omp 19.4.1's
 * `resolvedModel` (upstream #16017): which model each spawn actually ran on and
 * whether a retry fallback served it. Mirrors {@link recordedTaskFiles}: progress
 * first, results win for the same index. Rows without a model are skipped, so an
 * older omp yields nothing rather than empty chips. Like {@link taskFilesField} the
 * parse is un-gated by tool name: `results[]`/`progress[]` rows are the task shape,
 * and the card only renders them on an agent-kind tool.
 */
function taskModelRows(details: unknown): TaskModelRow[] {
  const byIndex = new Map<number, TaskModelRow>();
  for (const key of ["progress", "results"] as const) {
    const entries = field(details, key);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const model = strField(entry, "resolvedModel");
      if (model === undefined || model.trim().length === 0) continue;
      const index = numField(entry, "index") ?? 0;
      byIndex.set(index, { index, model, fallback: boolField(entry, "resolvedModelIsFallback") === true });
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function taskModelsField(details: unknown): Pick<ToolItem, "taskModels"> {
  const taskModels = taskModelRows(details);
  return taskModels.length > 0 ? { taskModels } : {};
}

/**
 * task `details.results[]`/`details.progress[]` rows carrying the spawn's `id`
 * (omp 19.4.9): the subagent key `get_subagent_messages` and the Agents pane
 * take. Mirrors {@link recordedTaskFiles}: progress first, results win for the
 * same index; ids dedupe across both lists. Rows without an id are skipped, so
 * an older omp yields nothing rather than unreadable spawns. Un-gated by tool
 * name like {@link taskModelsField}: the readers only treat it as spawns on an
 * agent-kind card.
 */
const COUNCIL_SCORE_LINE_RE = /^SCORE:\s*((?:10|[0-9])\/10|none)\s*$/im;

function parseResultScore(entry: unknown): string | undefined {
  const raw = strField(entry, "output") ?? strField(entry, "text");
  if (raw === undefined || raw.length === 0) return undefined;
  const match = COUNCIL_SCORE_LINE_RE.exec(raw);
  return match?.[1]?.toLowerCase();
}

function taskSpawnRows(details: unknown): TaskSpawnRow[] {
  const byIndex = new Map<number, TaskSpawnRow>();
  for (const key of ["progress", "results"] as const) {
    const entries = field(details, key);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const id = strField(entry, "id");
      if (id === undefined || id.trim().length === 0) continue;
      const index = numField(entry, "index") ?? 0;
      const prev = byIndex.get(index);
      const status = strField(entry, "status") ?? prev?.status;
      const rawDuration = numField(entry, "durationMs") ?? numField(entry, "wallTimeMs");
      const durationMs =
        rawDuration !== undefined && Number.isFinite(rawDuration) && rawDuration >= 0
          ? rawDuration
          : prev?.durationMs;
      const rawError = strField(entry, "error")?.trim();
      const error = rawError !== undefined && rawError.length > 0 ? rawError : prev?.error;
      const score = parseResultScore(entry) ?? prev?.score;
      byIndex.set(index, {
        index,
        id,
        ...(status !== undefined ? { status } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(score !== undefined ? { score } : {}),
      });
    }
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index);
}

function taskSpawnsField(
  details: unknown,
): Pick<ToolItem, "taskSpawns" | "taskAsync"> {
  const taskSpawns = taskSpawnRows(details);
  if (taskSpawns.length === 0) return {};
  // `details.async.state` (verified omp 19.4.9): "running" = the spawns went to
  // the background job manager and the settle carried `results: []`. Any other
  // value (or none) is a synchronous spawn set, done at card settle.
  const asyncState = strField(field(details, "async"), "state");
  return {
    taskSpawns,
    ...(asyncState === "running" ? { taskAsync: true } : {}),
  };
}



function repliesField(details: unknown): Pick<ToolItem, "replies"> {
  const replies = toolResultReplies(details);
  return replies.length > 0 ? { replies } : {};
}

function minimizedField(details: unknown): { minimized?: BashMinimized } {
  const m = parseBashMinimized(details);
  return m ? { minimized: m } : {};
}

function toolTruncationField(details: unknown): { toolTruncation?: BashToolTruncation } {
  const toolTruncation = parseBashToolTruncation(details);
  return toolTruncation ? { toolTruncation } : {};
}

/** omp 19.1 bash `details.toolCommands`: the in-run command dispatches the card nests (issue #1274). */
function toolCommandsField(
  name: string | undefined,
  details: unknown,
): { toolCommands?: ToolCommandDispatch[] } {
  if (name !== "bash") return {};
  const toolCommands = parseToolCommandDispatches(details);
  return toolCommands.length > 0 ? { toolCommands } : {};
}

/** omp 19.4.9 bash `details.trace`: Work Tape executed programs (issue #1623). */
function bashProgramsField(
  name: string | undefined,
  details: unknown,
): { bashPrograms?: BashProgramEntry[] } {
  if (name !== "bash") return {};
  const bashPrograms = parseBashPrograms(details);
  return bashPrograms.length > 0 ? { bashPrograms } : {};
}

function spillField(details: unknown): { spillRef?: SpillReference } {
  const spillRef = parseSpillReference(details);
  return spillRef ? { spillRef } : {};
}

function providerFailuresField(name: string | undefined, details: unknown): Pick<ToolItem, "providerFailures"> {
  const providerFailures = name === "web_search" ? parseWebSearchFailures(details) : undefined;
  return providerFailures ? { providerFailures } : {};
}

/** Submitted value of one modern ask answer: text/number flattened, picks kept as a list. */
function askAnswerValue(value: unknown): string | string[] {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value))
    return value.filter((v): v is string => typeof v === "string" || typeof v === "number").map(String);
  return "";
}

/**
 * `ask` result details → the card's question→answer facts, across omp shapes
 * (issue #1203): 18.18.3+ HTML forms report `{ answers: [{ name, question,
 * answer }], notes?, timedOut? }`; older sessions answer `{ questions }` calls
 * with one flat `{ question, selectedOptions, customInput, note?, noteOption?,
 * timedOut? }` or a `results[]` of those. Entries without a question drop; a
 * details object that describes no question at all (an error result, a chat
 * redirect) yields nothing and the card stays an ordinary result.
 */
function askFactsField(name: string | undefined, details: unknown): Pick<ToolItem, "askFacts"> {
  if (name !== "ask" || !isObj(details)) return {};
  if (Array.isArray(details.answers)) {
    const answers: AskAnswerRow[] = [];
    for (const entry of details.answers) {
      if (!isObj(entry)) continue;
      const question = str(entry.question);
      if (question === undefined) continue;
      answers.push({ name: str(entry.name) ?? "", question, answer: askAnswerValue(entry.answer) });
    }
    if (answers.length === 0) return {};
    const notes: AskNoteRow[] = [];
    for (const entry of Array.isArray(details.notes) ? details.notes : []) {
      if (!isObj(entry)) continue;
      const text = str(entry.text);
      const option = str(entry.option);
      if (text === undefined || option === undefined) continue;
      notes.push({ name: str(entry.name) ?? "", option, text });
    }
    return {
      askFacts: { answers, ...(notes.length > 0 ? { notes } : {}), timedOut: details.timedOut === true },
    };
  }
  const answers: AskAnswerRow[] = [];
  const notes: AskNoteRow[] = [];
  let timedOut = false;
  // The flat single-question result and each `results[]` row carry the same fields.
  for (const row of Array.isArray(details.results) ? details.results : [details]) {
    if (!isObj(row)) continue;
    const question = str(row.question);
    if (question === undefined) continue;
    const name = str(row.id) ?? "";
    const picks = strArrayField(row, "selectedOptions");
    const custom = str(row.customInput)?.trim();
    answers.push({ name, question, answer: custom ? [...picks, custom] : picks });
    const noteText = str(row.note);
    if (noteText !== undefined) notes.push({ name, option: str(row.noteOption) ?? "", text: noteText });
    if (row.timedOut === true) timedOut = true;
  }
  if (answers.length === 0) return {};
  return { askFacts: { answers, ...(notes.length > 0 ? { notes } : {}), timedOut } };
}

/** Port of omp's isAdvisorCard — render from details.notes, never the XML. */
export function isAdvisorMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === "advisor";
}

/**
 * The parent-agent steer omp 18.18.2+ rides as a user message carrying
 * `parentIrc: { from, body }` (`modes/rpc/wire/content.ts`): the model-facing
 * `content` is the `<irc from="parent">` envelope and the wire docs direct
 * hosts to render `parentIrc` instead. Null for any message without a usable
 * pair — an unrecognized shape keeps the ordinary user bubble. (Issue #1202.)
 */
function parentIrcFromMessage(
  message: Record<string, unknown>,
): { from: string; body: string } | null {
  const irc = field(message, "parentIrc");
  if (!isObj(irc)) return null;
  const from = strField(irc, "from");
  const body = strField(irc, "body");
  if (from === undefined || body === undefined) return null;
  return { from, body };
}

function notesFromDetails(details: unknown): AdvisorNote[] {
  if (!isObj(details) || !Array.isArray(details.notes)) return [];
  return details.notes
    .filter(isObj)
    .map((n) => ({ note: str(n.note) ?? "", severity: str(n.severity), advisor: str(n.advisor) }))
    .filter((n) => n.note.length > 0);
}

/** omp says "warning"; the render surface says "warn". Unknown levels drop. */
const NOTICE_LEVELS: Record<string, NoticeItem["level"] | undefined> = {
  info: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
};

const warnedTypes = new Set<string>();
function warnOnce(type: string): void {
  if (warnedTypes.has(type)) return;
  warnedTypes.add(type);
  console.warn(`[transcript] ignoring unknown event type: ${type}`);
}

function replaceAt(items: RenderItem[], index: number, item: RenderItem): RenderItem[] {
  const next = items.slice();
  next[index] = item;
  return next;
}

/**
 * Read the item at `index` with its kind proven: the caller's findIndex or
 * lastStreamingAssistant already matched it; this accessor is the proof the
 * type system needs, so no `as Item` cast stands between the lookup and the
 * update. `null` is the unreachable arm.
 */
function kindAt<K extends RenderItem["kind"]>(
  items: RenderItem[],
  index: number,
  kind: K,
): Extract<RenderItem, { kind: K }> | null {
  const item = items[index];
  if (item === undefined || item.kind !== kind) return null;
  return item as Extract<RenderItem, { kind: K }>;
}

function lastStreamingAssistant(items: RenderItem[]): number {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "assistant" && item.streaming) return i;
  }
  return -1;
}

/** Newest content-bearing item: markers, notices, irc, and hidden launch
 *  metadata are ambient chrome and do not break the tail an advisor card left
 *  behind (issue #882). */
function lastContentItem(items: RenderItem[]): RenderItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const kind = items[i]!.kind;
    if (kind !== "marker" && kind !== "notice" && kind !== "irc" && kind !== "councilLaunch") {
      return items[i]!;
    }
  }
  return null;
}

function appendAdvisory(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const notes = notesFromDetails(message.details);
  if (notes.length === 0) return items;
  // message_start and message_end both carry the advisor message — one card.
  const last = items.at(-1);
  if (last?.kind === "advisory" && JSON.stringify(last.notes) === JSON.stringify(notes)) {
    return items;
  }
  return [...items, { kind: "advisory", id: `advisory-${++counter}`, notes }];
}

function isFleetWakeMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === FLEET_WAKE_CUSTOM_TYPE;
}

/** message_start and message_end both carry the wake message — one card per wakeId. */
function appendFleetWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  if (!isFleetWakeMessage(message)) return items;
  const card = parseFleetWakeCard(message.details);
  if (card === null) return items;
  if (items.some((i) => i.kind === "fleetWake" && i.card.wakeId === card.wakeId)) return items;
  return [...items, { kind: "fleetWake", id: `fleet-wake-${++counter}`, card, text: textFromContent(message.content) }];
}

function isSwarmWakeMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === SWARM_WAKE_CUSTOM_TYPE;
}

/** message_start and message_end both carry the swarm wake — one card per wakeId. */
function appendSwarmWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  if (!isSwarmWakeMessage(message)) return items;
  const card = parseSwarmWakeCard(message.details);
  if (card === null) return items;
  if (items.some((i) => i.kind === "swarmWake" && i.card.wakeId === card.wakeId)) return items;
  return [...items, { kind: "swarmWake", id: `swarm-wake-${++counter}`, card, text: textFromContent(message.content) }];
}

function isPlanReviewWakeMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === PLAN_REVIEW_WAKE_CUSTOM_TYPE;
}

/** message_start and message_end both carry the plan-review wake — one card per wakeId. */
function appendPlanReviewWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  if (!isPlanReviewWakeMessage(message)) return items;
  const card = parsePlanReviewWakeCard(message.details);
  if (card === null) return items;
  if (items.some((i) => i.kind === "planReviewWake" && i.card.wakeId === card.wakeId)) return items;
  return [
    ...items,
    { kind: "planReviewWake", id: `plan-review-wake-${++counter}`, card, text: textFromContent(message.content) },
  ];
}

function isAgentAdviceMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === AGENT_ADVICE_CUSTOM_TYPE;
}

/** message_start and message_end both carry the agent advice — one attributed row per wakeId. */
function appendAgentAdvice(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  if (!isAgentAdviceMessage(message)) return items;
  const card = parseAgentAdviceCard(message.details);
  if (card === null) return items;
  if (items.some((i) => i.kind === "agentAdvice" && i.card.wakeId === card.wakeId)) return items;
  return [
    ...items,
    { kind: "agentAdvice", id: `agent-advice-${++counter}`, card, text: textFromContent(message.content) },
  ];
}

function isCouncilLaunchMessage(message: Record<string, unknown>): boolean {
  return message.role === "custom" && message.customType === COUNCIL_LAUNCH_TYPE;
}

/** message_start and message_end both carry the launch message — one metadata item per launchId. */
function appendCouncilLaunch(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  if (!isCouncilLaunchMessage(message)) return items;
  const meta = parseCouncilLaunchMeta(message.details);
  if (meta === null) return items;
  if (items.some((i) => i.kind === "councilLaunch" && i.meta.launchId === meta.launchId)) return items;
  const timestamp = numField(message, "timestamp");
  return [
    ...items,
    {
      kind: "councilLaunch",
      id: `council-launch-${++counter}`,
      meta,
      ...(timestamp !== undefined ? { timestamp } : {}),
    },
  ];
}

/**
 * One async-notify delivery as a card. message_start and message_end both
 * carry the complete message; the fingerprint (reports + omp's build-time
 * timestamp) is what makes the pair land as ONE card while still letting two
 * genuinely identical re-deliveries through (a repeating-error loop prints the
 * same line twice; omp stamps each notice separately).
 */
function appendAsyncNotify(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const reports = parseAsyncNotifyReports(message.details);
  if (reports === null) return items;
  const fingerprint = `${numField(message, "timestamp") ?? ""}|${JSON.stringify(reports)}`;
  if (items.some((i) => i.kind === "asyncNotify" && i.fingerprint === fingerprint)) return items;
  return [
    ...items,
    {
      kind: "asyncNotify",
      id: `async-notify-${++counter}`,
      fingerprint,
      reports,
      timestamp: numField(message, "timestamp"),
    },
  ];
}

const BTW_INJECT_CUSTOM_TYPE = "btw-inject";

function isBtwInjectMessage(message: Record<string, unknown>): boolean {
  return str(message.role) === "custom" && str(message.customType) === BTW_INJECT_CUSTOM_TYPE;
}

function appendBtwInject(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const rawText = textFromContent(message.content);
  const split = splitBtwInject(rawText);
  const text = (split !== undefined ? formatBtwInjectText(split.inject) : rawText).trim();
  const images = imagesFromContent(message.content);
  if (text === "" && images.length === 0) return items;
  const timestamp = numField(message, "timestamp");
  const fingerprint = `${timestamp ?? ""}|${text}|${images.length}`;
  if (items.some((i) => i.kind === "btwInject" && i.fingerprint === fingerprint)) return items;
  return [
    ...items,
    {
      kind: "btwInject",
      id: `btw-inject-${++counter}`,
      fingerprint,
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
    },
  ];
}

/** True while the open run holds nothing since its "agent started" marker but
 *  ambient chrome and the empty assistant message omp may emit before a custom one. */
function runHasNoContent(items: RenderItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "marker") {
      if (item.label === "agent started") return true;
      continue;
    }
    if (item.kind === "notice" || item.kind === "irc") continue;
    if (item.kind === "assistant" && item.text === "" && item.thinking === "" && item.narration === "") continue;
    return false;
  }
  return false;
}

/** Live frames: omp delivers an idle wake as agent_start, then the custom
 *  message — a card that opens its run gets the attribution marker. */
function appendLiveFleetWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const next = appendFleetWake(items, message);
  if (next === items || !runHasNoContent(items)) return next;
  return [...next, markerItem("fleet result started the run", "copper")];
}

function appendLiveSwarmWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const next = appendSwarmWake(items, message);
  if (next === items || !runHasNoContent(items)) return next;
  return [...next, markerItem("swarm board update started the run", "copper")];
}

function appendLivePlanReviewWake(items: RenderItem[], message: Record<string, unknown>): RenderItem[] {
  const next = appendPlanReviewWake(items, message);
  if (next === items || !runHasNoContent(items)) return next;
  return [...next, markerItem("plan review update started the run", "copper")];
}

/**
 * Folds toolcall_start/delta/end assistantMessageEvents into a running tool
 * card, so the transcript shows a write's content while the model generates
 * it (issue #97). Two stream shapes arrive depending on the runtime's
 * `messageUpdates` mode (issue #718): full frames carry a partial-parsed
 * `partial` snapshot per delta; delta frames carry only `toolcall_start`,
 * string fragments in `toolcall_delta.delta`, and the finished `toolCall` at
 * `toolcall_end` — accumulated here into `argsText` and parsed best-effort.
 * `toolcall_end` is authoritative in both modes.
 */
export function parsePartialArgs(raw: string): unknown {
  if (raw.trim() === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    // Fall through to a structural repair — this is display-only, so an
    // unrepairable fragment is worth one retry, never a dropped draft.
  }
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of raw) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") closers.push("}");
    else if (ch === "[") closers.push("]");
    else if (ch === "}" || ch === "]") closers.pop();
  }
  let body = raw;
  if (inString) {
    if (escaped) {
      body = body.slice(0, -1);
    } else {
      const unicodeTail = /(\\+)u[0-9a-fA-F]{0,3}$/.exec(body);
      if (unicodeTail !== null && unicodeTail[1]!.length % 2 === 1) {
        body = body.slice(0, body.length - unicodeTail[0].length + unicodeTail[1]!.length - 1);
      }
    }
  } else {
    body = body.replace(/,\s*$/, "");
  }
  const repaired = `${body}${inString ? '"' : ""}${closers.reverse().join("")}`;
  try {
    return JSON.parse(repaired);
  } catch {
    return undefined;
  }
}

function reduceToolcallStream(
  items: RenderItem[],
  type: string,
  ame: Record<string, unknown>,
): RenderItem[] {
  const contentIndex = typeof ame.contentIndex === "number" ? ame.contentIndex : -1;
  if (contentIndex < 0) return items;
  const partial = isObj(ame.partial) ? ame.partial : null;
  const content = Array.isArray(partial?.content) ? partial.content : [];
  // Delta mode's toolcall_start names the call in `block` (id, name, empty
  // args); without it a reply write (issue #969) could not be told from any
  // other card until toolcall_end, after its prose had finished streaming.
  const raw =
    type === "toolcall_end" && isObj(ame.toolCall)
      ? ame.toolCall
      : (content[contentIndex] ?? (type === "toolcall_start" ? ame.block : undefined));
  const block = isObj(raw) && raw.type === "toolCall" ? raw : null;
  // Other delta-mode frames carry no block: the deltas accumulate the args fragment.
  const fragment =
    block === null && (type === "toolcall_start" || str(ame.delta) !== null)
      ? (str(ame.delta) ?? "")
      : null;
  if (block === null && fragment === null) return items;
  const callId = str(block?.id) ?? "";
  // A settled or cancelled card never matches — contentIndex only correlates
  // within the currently streaming assistant message. "Within" is enforced by
  // position (issue #1089): a preview abandoned before execution and left
  // stranded ahead of the newest streaming assistant must not absorb this
  // message's call at the same content index. Without a streaming assistant
  // (joined mid-stream), the correlation stays positional-tail as before.
  const after = lastStreamingAssistant(items);
  const lowerBound = after === -1 ? 0 : after + 1;
  let idx = -1;
  for (let position = items.length - 1; position >= lowerBound; position--) {
    const candidate = items[position]!;
    if (
      candidate.kind === "tool" &&
      candidate.status === "running" &&
      candidate.argsStreaming === true &&
      candidate.streamIndex === contentIndex
    ) {
      idx = position;
      break;
    }
  }
  if (idx === -1) {
    return [
      ...items,
      {
        kind: "tool",
        id: callId || `tool-${++counter}`,
        toolCallId: callId,
        name: str(block?.name) ?? "tool",
        args: fragment === null ? block?.arguments : parsePartialArgs(fragment),
        argsText: fragment ?? undefined,
        status: "running",
        argsStreaming: type !== "toolcall_end",
        streamIndex: contentIndex,
        timestamp: Date.now(),
      },
    ];
  }
  const item = kindAt(items, idx, "tool");
  if (item === null) return items;
  if (fragment !== null) {
    const argsText = (item.argsText ?? "") + fragment;
    const parsed = parsePartialArgs(argsText);
    return replaceAt(items, idx, {
      ...item,
      argsText,
      args: parsed === undefined ? item.args : parsed,
    });
  }
  // The snapshot/authoritative path replaces any accumulated fragment text.
  const { argsText: _argsText, ...settledItem } = item;
  return replaceAt(items, idx, {
    ...settledItem,
    // Some providers only deliver the real id/name in later frames.
    toolCallId: callId || item.toolCallId,
    name: str(block?.name) ?? item.name,
    args: block?.arguments,
    argsStreaming: type !== "toolcall_end",
  });
}

/**
 * The optional omp 19.1 nesting/label fields (`parentToolCallId`,
 * `toolIntentLabel`) parsed off a tool event. Absent or non-string values are
 * omitted from the result, never written as an undefined-valued key, so a
 * spread merge can never clear a value a live card already carries (issue #1274).
 */
function toolNestingFields(
  event: Record<string, unknown>,
  existing?: Pick<ToolItem, "parentToolCallId" | "toolIntentLabel">,
): Pick<ToolItem, "parentToolCallId" | "toolIntentLabel"> {
  const out: Pick<ToolItem, "parentToolCallId" | "toolIntentLabel"> = {};
  const parent = str(event.parentToolCallId) ?? existing?.parentToolCallId;
  if (parent !== undefined) out.parentToolCallId = parent;
  const label = str(event.toolIntentLabel) ?? existing?.toolIntentLabel;
  if (label !== undefined) out.toolIntentLabel = label;
  return out;
}

type CoalescedFrame =
  | { kind: "text_delta"; text: string }
  | { kind: "thinking_delta"; text: string; titled: boolean }
  | { kind: "toolcall_delta"; contentIndex: number; delta: string }
  | { kind: "raw"; event: unknown };

function classifyCoalescableFrame(event: unknown): CoalescedFrame {
  if (isObj(event) && event.type === "message_update") {
    const ame = isObj(event.assistantMessageEvent) ? event.assistantMessageEvent : null;
    if (ame !== null) {
      const type = str(ame.type);
      if (type === "text_delta") {
        return { kind: "text_delta", text: str(ame.delta) ?? str(ame.text) ?? "" };
      }
      if (type === "thinking_delta") {
        return {
          kind: "thinking_delta",
          text: str(ame.delta) ?? str(ame.text) ?? "",
          titled: isTitledThinkingEvent(ame),
        };
      }
      if (type === "toolcall_delta") {
        const contentIndex = typeof ame.contentIndex === "number" ? ame.contentIndex : -1;
        const partial = isObj(ame.partial) ? ame.partial : null;
        const content = Array.isArray(partial?.content) ? partial.content : [];
        const raw = contentIndex >= 0 ? content[contentIndex] : undefined;
        const block = isObj(raw) && raw.type === "toolCall" ? raw : null;
        const delta = str(ame.delta);
        if (contentIndex >= 0 && block === null && delta !== undefined) {
          return { kind: "toolcall_delta", contentIndex, delta };
        }
      }
    }
  }
  return { kind: "raw", event };
}

/**
 * Coalesces adjacent streaming delta frames (`text_delta`, `thinking_delta`,
 * and delta-mode `toolcall_delta` for the same `contentIndex`) and reduces the
 * batch onto at most one outer working array copy per flush while preserving
 * immutable per-item references for React reconciliation.
 */
export function reduceEventsBatch(
  items: RenderItem[],
  frames: readonly unknown[],
): RenderItem[] {
  if (frames.length === 0) return items;

  const coalesced: CoalescedFrame[] = [];
  for (let i = 0; i < frames.length; i++) {
    const next = classifyCoalescableFrame(frames[i]);
    const prev = coalesced.length > 0 ? coalesced[coalesced.length - 1] : undefined;
    if (prev !== undefined && prev.kind === next.kind) {
      if (prev.kind === "text_delta" && next.kind === "text_delta") {
        prev.text += next.text;
        continue;
      }
      if (prev.kind === "thinking_delta" && next.kind === "thinking_delta") {
        prev.text += next.text;
        if (next.titled) prev.titled = true;
        continue;
      }
      if (
        prev.kind === "toolcall_delta" &&
        next.kind === "toolcall_delta" &&
        prev.contentIndex === next.contentIndex
      ) {
        prev.delta += next.delta;
        continue;
      }
    }
    coalesced.push(next);
  }

  let current = items;
  let working: RenderItem[] | null = null;
  const ensureWorking = (): RenderItem[] => {
    if (working === null) {
      working = current.slice();
      current = working;
    }
    return working;
  };

  for (let i = 0; i < coalesced.length; i++) {
    const entry = coalesced[i]!;
    if (entry.kind === "text_delta") {
      const idx = lastStreamingAssistant(current);
      if (idx === -1) {
        working = null;
        current = [
          ...current,
          {
            kind: "assistant",
            id: `assistant-${++counter}`,
            text: entry.text,
            thinking: "",
            narration: "",
            streaming: true,
          },
        ];
      } else {
        const item = kindAt(current, idx, "assistant");
        if (item !== null) {
          ensureWorking()[idx] = { ...item, text: item.text + entry.text };
        }
      }
      continue;
    }
    if (entry.kind === "thinking_delta") {
      const idx = lastStreamingAssistant(current);
      if (idx !== -1) {
        const item = kindAt(current, idx, "assistant");
        if (item !== null) {
          const nextThinking = item.thinking + entry.text;
          const titled = item.thinkingTitled === true || entry.titled;
          const nextTitle = titled ? latestThinkingTitle(nextThinking) : item.thinkingTitle;
          ensureWorking()[idx] = {
            ...item,
            thinking: nextThinking,
            ...(titled ? { thinkingTitled: true } : {}),
            ...(nextTitle !== undefined ? { thinkingTitle: nextTitle } : {}),
          };
        }
      }
      continue;
    }
    if (entry.kind === "toolcall_delta") {
      const after = lastStreamingAssistant(current);
      const lowerBound = after === -1 ? 0 : after + 1;
      let idx = -1;
      for (let position = current.length - 1; position >= lowerBound; position--) {
        const candidate = current[position]!;
        if (
          candidate.kind === "tool" &&
          candidate.status === "running" &&
          candidate.argsStreaming === true &&
          candidate.streamIndex === entry.contentIndex
        ) {
          idx = position;
          break;
        }
      }
      if (idx === -1) {
        working = null;
        current = [
          ...current,
          {
            kind: "tool",
            id: `tool-${++counter}`,
            toolCallId: "",
            name: "tool",
            args: parsePartialArgs(entry.delta),
            argsText: entry.delta,
            status: "running",
            argsStreaming: true,
            streamIndex: entry.contentIndex,
            timestamp: Date.now(),
          },
        ];
      } else {
        const item = kindAt(current, idx, "tool");
        if (item !== null) {
          const argsText = (item.argsText ?? "") + entry.delta;
          const parsed = parsePartialArgs(argsText);
          ensureWorking()[idx] = {
            ...item,
            argsText,
            args: parsed === undefined ? item.args : parsed,
          };
        }
      }
      continue;
    }
    const reduced = reduceEvent(current, entry.event);
    if (reduced !== current) {
      current = reduced;
      working = null;
    }
  }

  return current;
}

/**
 * Folds one AgentSessionEvent (or rpc control frame passed through) into the
 * render items. Unknown event types append nothing and warn once per type —
 * new upstream events must never break the transcript.
 */
export function reduceEvent(items: RenderItem[], event: unknown): RenderItem[] {
  if (!isObj(event) || typeof event.type !== "string") return items;
  switch (event.type) {
    case "message_start": {
      const message = isObj(event.message) ? event.message : null;
      if (!message) return items;
      if (isAdvisorMessage(message)) return appendAdvisory(items, message);
      if (isFleetWakeMessage(message)) return appendLiveFleetWake(items, message);
      if (isSwarmWakeMessage(message)) return appendLiveSwarmWake(items, message);
      if (isPlanReviewWakeMessage(message)) return appendLivePlanReviewWake(items, message);
      if (isAgentAdviceMessage(message)) return appendAgentAdvice(items, message);
      if (isCouncilLaunchMessage(message)) return appendCouncilLaunch(items, message);
      if (isAsyncNotifyMessage(message)) return appendAsyncNotify(items, message);
      if (isBtwInjectMessage(message)) return appendBtwInject(items, message);
      if (isHiddenAttachmentCustomMessage(message)) return items;
      const role = str(message.role);
      if (role === "user") {
        // A parent steer (omp 18.18.2+): render the IRC row, never the
        // `<irc from="parent">` envelope as a user bubble (issue #1202).
        const irc = parentIrcFromMessage(message);
        if (irc !== null) {
          return [...items, { kind: "irc", id: `irc-${++counter}`, from: irc.from, text: irc.body }];
        }
        return [
          ...items,
          {
            kind: "user",
            id: `user-${++counter}`,
            ...userContentFromContent(message.content, message.richText),
            timestamp: numField(message, "timestamp") ?? Date.now(),
          },
        ];
      }
      if (role === "assistant") {
        return [
          ...items,
          { kind: "assistant", id: `assistant-${++counter}`, text: "", thinking: "", narration: "", streaming: true },
        ];
      }
      return items;
    }

    case "message_update": {
      const ame = isObj(event.assistantMessageEvent) ? event.assistantMessageEvent : null;
      if (!ame) return items;
      const type = str(ame.type);
      const delta = str(ame.delta) ?? str(ame.text) ?? "";
      if (type === "start") {
        // Provider replay boundary (issue #1089): a replacement attempt streams
        // over the abandoned one, and its `start` is the only frame that says
        // so. Scope the reset to the current streaming assistant — mirror of
        // upstream's `#restartAssistantStream`: clear the abandoned attempt's
        // text/thinking (never trust the snapshot a start carries; it may hold
        // more than streamed), and retract this message's previews that never
        // executed — no result frame will ever settle them. Cards whose
        // execution actually started (including work parked as background) keep
        // identity and lifecycle; `argsStreaming === false` is NOT that proof,
        // only `executionStarted` is. With no streaming item this doubles as
        // the ordinary stream start, so both event modes behave the same.
        const idx = lastStreamingAssistant(items);
        if (idx === -1) {
          return [...items, { kind: "assistant", id: `assistant-${++counter}`, text: "", thinking: "", narration: "", streaming: true }];
        }
        const item = kindAt(items, idx, "assistant");
        if (item === null) return items;
        // Previews belonging to this message trail its streaming item; cards
        // ahead of it belong to earlier messages and are left alone.
        const scoped = items.filter(
          (candidate, i) =>
            !(
              i > idx &&
              candidate.kind === "tool" &&
              candidate.status === "running" &&
              candidate.executionStarted !== true
            ),
        );
        scoped[idx] = { ...item, text: "", thinking: "", narration: "" };
        return scoped;
      }
      if (type === "text_delta") {
        const idx = lastStreamingAssistant(items);
        if (idx === -1) {
          return [
            ...items,
            {
              kind: "assistant",
              id: `assistant-${++counter}`,
              text: delta,
              thinking: "",
              narration: "",
              streaming: true,
            },
          ];
        }
        const item = kindAt(items, idx, "assistant");
        if (item === null) return items;
        return replaceAt(items, idx, { ...item, text: item.text + delta });
      }
      if (type === "thinking_start") {
        if (!isTitledThinkingEvent(ame)) return items;
        const idx = lastStreamingAssistant(items);
        if (idx === -1) return items;
        const item = kindAt(items, idx, "assistant");
        if (item === null) return items;
        return replaceAt(items, idx, { ...item, thinkingTitled: true });
      }
      if (type === "thinking_delta") {
        const idx = lastStreamingAssistant(items);
        if (idx === -1) return items;
        const item = kindAt(items, idx, "assistant");
        if (item === null) return items;
        const nextThinking = item.thinking + delta;
        const titled = item.thinkingTitled === true || isTitledThinkingEvent(ame);
        const nextTitle = titled ? latestThinkingTitle(nextThinking) : item.thinkingTitle;
        return replaceAt(items, idx, {
          ...item,
          thinking: nextThinking,
          ...(titled ? { thinkingTitled: true } : {}),
          ...(nextTitle !== undefined ? { thinkingTitle: nextTitle } : {}),
        });
      }
      if (type === "toolcall_start" || type === "toolcall_delta" || type === "toolcall_end") {
        return reduceToolcallStream(items, type, ame);
      }
      return items;
    }

    case "message_end": {
      const message = isObj(event.message) ? event.message : null;
      if (message && isAdvisorMessage(message)) return appendAdvisory(items, message);
      if (message && isFleetWakeMessage(message)) return appendLiveFleetWake(items, message);
      if (message && isSwarmWakeMessage(message)) return appendLiveSwarmWake(items, message);
      if (message && isPlanReviewWakeMessage(message)) return appendLivePlanReviewWake(items, message);
      if (message && isAgentAdviceMessage(message)) return appendAgentAdvice(items, message);
      if (message && isCouncilLaunchMessage(message)) return appendCouncilLaunch(items, message);
      // Before the assistant reconciliation: a notice's rendered <system-notice>
      // text must never flow into a streaming assistant item.
      if (message && isAsyncNotifyMessage(message)) return appendAsyncNotify(items, message);
      if (message && isBtwInjectMessage(message)) return appendBtwInject(items, message);
      // `providerPayload` also lives on the message and is megabytes wide —
      // only these accounting fields are ever lifted out of it.
      const meta = message && str(message.role) === "assistant" ? assistantMeta(message) : {};
      const idx = lastStreamingAssistant(items);
      if (idx !== -1) {
        const item = kindAt(items, idx, "assistant");
        if (item === null) return items;
        // The message's content is the authoritative rendering of the turn;
        // in delta mode (issue #718) the item's text is our own accumulation
        // of the deltas. Reconciling keeps the transcript right when a frame
        // was dropped or the coalescer merged one; empty authoritative text
        // (error- or interrupt-ended messages, tool-only turns) keeps what
        // did stream. A content-free message_end carries nothing to reconcile.
        let settled = item;
        const content = message !== null && "content" in message ? message.content : undefined;
        if (content !== undefined) {
          const text = textFromContent(content);
          // Narration streams as plain thinking_delta, so the streamed
          // item.thinking is contaminated — authoritative narration clears it.
          const { thinking, narration, thinkingMs, thinkingTitled, thinkingTitle } =
            thinkingSplitFromContent(content);
          if (thinkingMs !== undefined) settled = { ...settled, thinkingMs };
          if (thinkingTitled) settled = { ...settled, thinkingTitled: true };
          if (thinkingTitle !== undefined) settled = { ...settled, thinkingTitle };
          if (text !== "" && text !== item.text) settled = { ...settled, text };
          if (narration === "") {
            if (thinking !== "" && thinking !== item.thinking) settled = { ...settled, thinking };
          } else {
            settled = { ...settled, thinking, narration };
          }
          // One-off read: the node tsconfig (which type-checks this file via
          // a live test) lacks vite/client's ImportMeta typing; the renderer
          // build always defines it.
          const devBuild = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
          const streamedThinking = thinking + narration;
          if (
            devBuild &&
            ((text !== "" && text.replace(/\n/g, "") !== item.text.replace(/\n/g, "")) ||
              (streamedThinking !== "" &&
                streamedThinking.replace(/\n/g, "") !== item.thinking.replace(/\n/g, "")))
          ) {
            console.warn(
              "[transcript] message_end content disagrees with the streamed deltas — " +
                "a message_update frame was dropped or mis-merged",
            );
          }
        }
        const settledItem = { ...settled, ...meta, streaming: false } as RenderItem;
        // An agent-loop stop (issue #1337) is actionable, not a provider error:
        // the notice carries omp's own text below the turn.
        const loopNotice =
          message !== null && meta.errorFromAgentLoop === true
            ? agentLoopStopNotice(message)
            : null;
        return loopNotice === null
          ? replaceAt(items, idx, settledItem)
          : [...replaceAt(items, idx, settledItem), loopNotice];
      }
      // No streaming item (resumed mid-stream) — render the final message.
      if (message && str(message.role) === "assistant") {
        const { thinking, narration, thinkingMs, thinkingTitled, thinkingTitle } =
          thinkingSplitFromContent(message.content);
        const final: RenderItem = {
          kind: "assistant",
          id: `assistant-${++counter}`,
          text: textFromContent(message.content),
          thinking,
          narration,
          ...(thinkingMs !== undefined ? { thinkingMs } : {}),
          ...(thinkingTitled ? { thinkingTitled: true } : {}),
          ...(thinkingTitle !== undefined ? { thinkingTitle } : {}),
          streaming: false,
          ...meta,
        };
        const loopNotice =
          meta.errorFromAgentLoop === true ? agentLoopStopNotice(message) : null;
        return loopNotice === null ? [...items, final] : [...items, final, loopNotice];
      }
      return items;
    }

    case "tool_execution_start": {
      const toolCallId = str(event.toolCallId) ?? `tool-${++counter}`;
      // The args-streaming phase (issue #97) already created this card — merge
      // into it so the transcript shows one card per call, in stream order.
      const idx = items.findIndex((i) => i.kind === "tool" && i.toolCallId === toolCallId);
      if (idx !== -1) {
        const item = kindAt(items, idx, "tool");
        if (item === null) return items;
        return replaceAt(items, idx, {
          ...item,
          name: str(event.toolName) ?? item.name,
          args: event.args ?? item.args,
          status: "running",
          intent: str(event.intent) ?? item.intent,
          ...toolNestingFields(event, item),
          argsStreaming: false,
          executionStarted: true,
        });
      }
      return [
        ...items,
        {
          kind: "tool",
          id: toolCallId,
          toolCallId,
          name: str(event.toolName) ?? "tool",
          args: event.args,
          status: "running",
          intent: str(event.intent),
          ...toolNestingFields(event),
          executionStarted: true,
          timestamp: Date.now(),
        },
      ];
    }

    case "tool_execution_update": {
      const toolCallId = str(event.toolCallId);
      const idx = toolCallId
        ? items.findIndex((i) => i.kind === "tool" && i.toolCallId === toolCallId)
        : -1;
      if (idx === -1) return items;
      const item = kindAt(items, idx, "tool");
      if (item === null) return items;
      const partial = isObj(event.partialResult) ? event.partialResult : null;
      const partialText = partial ? textFromContent(partial.content) : "";
      // A `> out://` write streams its reply on an update whose text is still
      // empty (issue #969), so a reply alone is progress worth keeping.
      const replies = repliesField(partial?.details);
      const toolTruncation = toolTruncationField(partial?.details);
      // omp 18.18.0 streams the execution directory on the details snapshot;
      // a frame that newly names where the command runs is progress even with
      // no text, reply, or truncation (issue #1093). A repeat of the directory
      // already carried adds nothing, so heartbeats stay identity-cheap.
      const cwd = cwdText(partial?.details);
      const cwdProgress = cwd !== undefined && cwd !== item.cwd;
      // A command dispatched mid-run grows the record or updates a running
      // dispatch when it finishes (progress starts with exitCode 1 before
      // finish records exitCode 0, issue #1274); an identical repeat stays
      // identity-cheap so heartbeats do not re-render.
      const toolCommands = toolCommandsField(item.name, partial?.details);
      const dispatchProgress =
        toolCommands.toolCommands !== undefined &&
        !sameToolCommandDispatches(item.toolCommands, toolCommands.toolCommands);
      const bashPrograms = bashProgramsField(item.name, partial?.details);
      const traceProgress =
        bashPrograms.bashPrograms !== undefined &&
        !sameBashPrograms(item.bashPrograms, bashPrograms.bashPrograms);
      const media = parseEvalMedia(item.name, partial?.details, partialText);
      const mediaProgress =
        media !== undefined && JSON.stringify(media) !== JSON.stringify(item.media);
      if (
        !partialText &&
        replies.replies === undefined &&
        toolTruncation.toolTruncation === undefined &&
        !cwdProgress &&
        !dispatchProgress &&
        !traceProgress &&
        !mediaProgress
      ) {
        return items;
      }
      return replaceAt(items, idx, {
        ...item,
        ...(partialText ? { partialText } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(mediaProgress ? { media } : {}),
        ...taskFilesField(partial?.details),
        ...taskModelsField(partial?.details),
        ...taskSpawnsField(partial?.details),
        ...replies,
        ...minimizedField(partial?.details),
        ...spillField(partial?.details),
        ...toolTruncation,
        ...(dispatchProgress ? toolCommands : {}),
        ...(traceProgress ? bashPrograms : {}),
      });
    }

    case "tool_execution_end": {
      const toolCallId = str(event.toolCallId);
      const result = isObj(event.result) ? event.result : null;
      const details = result && isObj(result.details) ? result.details : null;

      const notes = result ? notesFromDetails(result.details) : [];
      const idx = toolCallId
        ? items.findIndex((i) => i.kind === "tool" && i.toolCallId === toolCallId)
        : -1;
      const item = idx === -1 ? null : kindAt(items, idx, "tool");
      const patch = {
        status: (event.isError === true ? "error" : "done") as ToolItem["status"],
        resultText: result ? textFromContent(result.content) : undefined,
        // The end event carries parentToolCallId/toolIntentLabel too (omp 19.1);
        // merge with what a live card already holds so neither event clears
        // the other's value (issue #1274).
        ...toolNestingFields(event, item ?? undefined),
        ...turnDiffFields(details),
        notes: notes.length > 0 ? notes : undefined,
        vault: parseVaultDetails(details) ?? undefined,
        ...(event.isError === true ? {} : parseArtifactToolDetails(details)),
        ...(() => {
          if (event.isError === true) return {};
          const endName = item?.name ?? str(event.toolName);
          const canvas = endName ? parseCanvasToolDetails(endName, details) : null;
          return canvas ? { canvas } : {};
        })(),
        ...detailFacts(details),
        ...(() => {
          const endText = result ? textFromContent(result.content) : "";
          const endName = item?.name ?? str(event.toolName);
          const media = parseEvalMedia(endName, details, endText);
          return {
            ...imagesField(result ? result.content : undefined, details, endText, endName),
            ...(media !== undefined ? { media } : item?.media !== undefined ? { media: item.media } : {}),
          };
        })(),
        ...taskFilesField(details),
        ...taskModelsField(details),
        ...taskSpawnsField(details),
        ...repliesField(details),
        ...minimizedField(details),
        toolTruncation: toolTruncationField(details).toolTruncation,
        ...spillField(details),
        ...toolCommandsField(item?.name ?? str(event.toolName), details),
        ...bashProgramsField(item?.name ?? str(event.toolName), details),
        ...providerFailuresField(item?.name ?? str(event.toolName), details),
        ...askFactsField(item?.name ?? str(event.toolName), details),
      };
      if (idx === -1) {
        const id = toolCallId ?? `tool-${++counter}`;
        return [
          ...items,
          {
            kind: "tool",
            id,
            toolCallId: id,
            name: str(event.toolName) ?? "tool",
            args: undefined,
            ...patch,
          },
        ];
      }
      if (item === null) return items;
      return replaceAt(items, idx, { ...item, ...patch });
    }

    case "agent_start": {
      // A fresh turn whose newest content is an advisor card is omp's
      // post-answer wake (advisor.continueSeverity, issue #882): say so —
      // a run that resumes itself with no explanation reads as a bug.
      if (lastContentItem(items)?.kind === "advisory") {
        return [...items, markerItem("advisor continued the run", "copper")];
      }
      return [...items, markerItem("agent started", "neutral")];
    }
    // Raw-stream pause (omp 18.21+, issue #1193): the in-process session
    // stream splits the loop end out of `agent_end` into this frame, so only
    // raw consumers — subagent_event payloads and extension subscriptions —
    // see it. The RPC wire reports the same pause as a non-terminal
    // `agent_end` below. The loop's reply is complete, so its caret closes;
    // the run stays open, so running cards keep streaming and no "agent
    // finished" marker lands — only the run's one terminal end settles them.
    case "agent_pause": {
      if (!isAgentPauseFrame(event)) return items;
      const idx = lastStreamingAssistant(items);
      const settled =
        idx === -1
          ? items
          : replaceAt(items, idx, { ...items[idx]!, streaming: false } as RenderItem);
      return [...settled, markerItem("agent paused", "copper")];
    }
    case "agent_end": {
      // A non-terminal `agent_end` is a loop pause inside an open run (issue
      // #1192): the model stopped, but a continuation, queued input, or
      // background work resumes it — running cards keep streaming and no
      // "agent finished" marker lands. Only the terminal end closes the run.
      if (isNonTerminalAgentEnd(event)) return items;
      // The terminal assistant message of the turn carries the end reason: an
      // error end aborts running cards, a user interrupt or a clean end cancels.
      const lastAssistant = [...items].reverse().find((i) => i.kind === "assistant");
      const settled =
        lastAssistant?.kind === "assistant" && lastAssistant.stopReason === "error"
          ? "aborted"
          : "cancelled";
      return [...settleRunningItems(items, settled), markerItem("agent finished", "signal")];
    }
    // Turn boundaries are pure ceremony in a rendered transcript: one prompt
    // produced eight of them in a live smoke test, drowning the actual content.
    // The tool-call/assistant cards already show where each turn's work went,
    // and agent_start/agent_end still bracket the exchange.
    case "turn_start":
    case "turn_end":
      return items;
    case "auto_compaction_start":
      return [...items, markerItem("auto-compaction started", "copper")];
    case "auto_compaction_end":
      return [...items, markerItem("auto-compaction finished", "copper")];
    case "auto_retry_start": {
      const attempt = numField(event, "attempt");
      const maxAttempts = numField(event, "maxAttempts");
      const delayMs = numField(event, "delayMs");
      const label =
        attempt !== undefined && maxAttempts !== undefined
          ? `auto-retry ${attempt}/${maxAttempts} started` +
            (delayMs !== undefined ? ` — retrying in ${formatDuration(delayMs)}` : "")
          : "auto-retry started";
      return [...items, markerItem(label, "copper")];
    }
    case "auto_retry_end": {
      const success = boolField(event, "success");
      if (success === true) return [...items, markerItem("retry succeeded", "signal")];
      if (success === false) {
        const finalError = strField(event, "finalError");
        return [...items, markerItem(`auto-retry failed${finalError ? `: ${truncateLabel(finalError)}` : ""}`, "rose")];
      }
      return [...items, markerItem("auto-retry finished", "copper")];
    }
    case "retry_fallback_applied": {
      const from = strField(event, "from");
      const to = strField(event, "to");
      const reason = strField(event, "reason");
      const base = from && to ? `retry fallback: ${from} → ${to}` : "retry fallback applied";
      return [...items, markerItem(reason ? `${base} · ${truncateLabel(reason)}` : base, "copper")];
    }
    // omp emits `retry_fallback_succeeded`; `retry_succeeded` is the older name.
    case "retry_fallback_succeeded":
    case "retry_succeeded":
      return [...items, markerItem("retry succeeded", "signal")];
    case "todo_updated":
    case "loop_updated":
      return items;
    case "todo_reminder":
      return [...items, markerItem("todo reminder", "copper")];
    case "todo_auto_clear":
      return [...items, markerItem("todos cleared")];
    case "ttsr_triggered": {
      const rules = Array.isArray(event.rules) ? event.rules : [];
      const named = rules.map((r) => str(field(r, "name")) ?? "?").join(", ");
      return [
        ...items,
        markerItem(named ? `rule interrupt: ${named}` : "rule interrupt", "copper"),
      ];
    }
    case "thinking_level_changed":
      return [
        ...items,
        markerItem(`thinking level: ${str(event.thinkingLevel) ?? str(event.level) ?? "?"}`),
      ];
    case "goal_updated":
      // Goal state lives on the HUD chip; subagent replays pass through here too.
      return items;

    case "notice": {
      const text = str(event.message) ?? str(event.text) ?? str(event.notice) ?? "";
      // Both mount-notice shapes are walls (issue #848, #1315): the pre-19.1
      // cumulative `xd://: mounted …` collapses to a count pill (fold + hoist);
      // the ≥19.1 delta "Tool commands: added …; removed …" collapses to an
      // inline count pill. Text is empty by design on either hit.
      const source = str(event.source);
      if (source === "toolCommands" && isHostToolCommandMountOnly(text)) return items;
      const mcpMount = mcpMountCount(text);
      const toolCommandMount = mcpMount === null ? toolCommandMountCounts(text) : null;
      const collapsed = mcpMount !== null || toolCommandMount !== null;
      const level = NOTICE_LEVELS[str(event.level) ?? ""];
      return [
        ...items,
        {
          ...noticeItem(collapsed ? "" : text, level),
          source,
          ...(mcpMount === null ? {} : { mcpMount }),
          ...(toolCommandMount === null ? {} : { toolCommandMount }),
          ...(source === "cost-gate" && level === "error" ? { costCap: true as const } : {}),
        },
      ];
    }

    case "irc_message": {
      // The payload is a CustomMessage: `from`/`message` live under `details`.
      const message = isObj(event.message) ? event.message : null;
      // omp marks a mid-turn parent steer's observation `display: false`: it
      // will surface as the steering user message's `parentIrc` instead, so
      // rendering this row too would paint the same message twice (issue #1202).
      if (message !== null && boolField(message, "display") === false) return items;
      const details = message && isObj(message.details) ? message.details : null;
      return [
        ...items,
        {
          kind: "irc",
          id: `irc-${++counter}`,
          from: str(details?.from) ?? str(event.from) ?? str(event.nick) ?? "irc",
          text:
            str(details?.message) ??
            str(details?.body) ??
            (message ? textFromContent(message.content) : undefined) ??
            str(event.text) ??
            "",
        },
      ];
    }

    default:
      warnOnce(event.type);
      return items;
  }
}

/** get_messages → render items; tool calls pair with their toolResults. */
export function historyToItems(messages: unknown[]): RenderItem[] {
  const items: RenderItem[] = [];
  const toolIndex = new Map<string, number>();
  let pendingAttachmentCitations: UserCitationEntry[] = [];
  for (const raw of messages) {
    if (!isObj(raw)) continue;
    if (isHiddenAttachmentCustomMessage(raw)) {
      const entry = citationFromAttachmentCustomMessage(raw);
      if (entry !== null) pendingAttachmentCitations.push(entry);
      continue;
    }
    if (isAdvisorMessage(raw)) {
      const notes = notesFromDetails(raw.details);
      if (notes.length > 0) items.push({ kind: "advisory", id: `advisory-${++counter}`, notes });
      continue;
    }
    if (isFleetWakeMessage(raw)) {
      const next = appendFleetWake(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isSwarmWakeMessage(raw)) {
      const next = appendSwarmWake(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isPlanReviewWakeMessage(raw)) {
      const next = appendPlanReviewWake(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isAgentAdviceMessage(raw)) {
      const next = appendAgentAdvice(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isCouncilLaunchMessage(raw)) {
      const next = appendCouncilLaunch(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isAsyncNotifyMessage(raw)) {
      const next = appendAsyncNotify(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    if (isBtwInjectMessage(raw)) {
      const next = appendBtwInject(items, raw);
      if (next !== items) items.push(next.at(-1)!);
      continue;
    }
    const role = str(raw.role);
    if (role === "user") {
      // A persisted parent steer (omp 18.18.2+): the session file holds the
      // `<irc from="parent">` envelope plus `parentIrc`; render the IRC row,
      // mirroring the live path and omp's own TUI builder (issue #1202).
      const irc = parentIrcFromMessage(raw);
      if (irc !== null) {
        items.push({ kind: "irc", id: `irc-${++counter}`, from: irc.from, text: irc.body });
        continue;
      }
      const userContent = userContentFromContent(raw.content, raw.richText);
      const citations =
        pendingAttachmentCitations.length > 0
          ? mergeUserCitations(userContent.citations ?? [], pendingAttachmentCitations)
          : userContent.citations;
      pendingAttachmentCitations = [];
      items.push({
        kind: "user",
        id: `user-${++counter}`,
        ...userContent,
        ...(citations !== undefined && citations.length > 0 ? { citations } : {}),
        timestamp: numField(raw, "timestamp"),
      });
      continue;
    }
    if (role === "assistant") {
      pendingAttachmentCitations = [];
      const { thinking, narration, thinkingMs } = thinkingSplitFromContent(raw.content);
      const meta = assistantMeta(raw);
      items.push({
        kind: "assistant",
        id: `assistant-${++counter}`,
        text: textFromContent(raw.content),
        thinking,
        narration,
        ...(thinkingMs !== undefined ? { thinkingMs } : {}),
        streaming: false,
        ...meta,
      });
      for (const block of contentBlocks(raw.content)) {
        if (block.type === "toolCall") {
          const toolCallId = str(block.id) ?? `tool-${++counter}`;
          toolIndex.set(toolCallId, items.length);
          items.push({
            kind: "tool",
            id: toolCallId,
            toolCallId,
            name: str(block.name) ?? "tool",
            args: block.arguments,
            status: "done",
            ...toolNestingFields(block),
            timestamp: numField(raw, "timestamp"),
          });
        }
      }
      // A persisted agent-loop stop replays with the same notice (issue #1337),
      // after the message's tool-call cards — the live path appends it at the
      // end of the array too, so reopen order matches what the turn streamed as.
      if (meta.errorFromAgentLoop === true) {
        const notice = agentLoopStopNotice(raw);
        if (notice !== null) items.push(notice);
      }
      continue;
    }
    if (role === "bashExecution") {
      items.push({
        kind: "shell",
        id: `shell-${++counter}`,
        command: str(raw.command) ?? "",
        status: raw.cancelled === true ? "cancelled" : "done",
        ...shellOutputFields(raw),
        exitCode: numField(raw, "exitCode"),
        shared: raw.excludeFromContext !== true,
        timestamp: numField(raw, "timestamp"),
      });
      continue;
    }
    if (role === "toolResult") {
      const toolCallId = str(raw.toolCallId);
      const idx = toolCallId ? toolIndex.get(toolCallId) : undefined;
      if (idx === undefined) continue;
      const item = items[idx]!;
      if (item.kind !== "tool") continue;
      const details = isObj(raw.details) ? raw.details : null;

      const notes = notesFromDetails(raw.details);
      items[idx] = {
        ...item,
        status: raw.isError === true ? "error" : "done",
        resultText: textFromContent(raw.content),
        // A persisted nested call keeps its parent/label fields where the
        // session file carries them (result row or toolCall block).
        ...toolNestingFields(raw, item),
        ...turnDiffFields(details),
        notes: notes.length > 0 ? notes : undefined,
        vault: parseVaultDetails(details) ?? undefined,
        ...(raw.isError === true ? {} : parseArtifactToolDetails(details)),
        ...(() => {
          const canvas = raw.isError === true ? null : parseCanvasToolDetails(item.name, details);
          return canvas ? { canvas } : {};
        })(),
        ...detailFacts(details),
        ...(() => {
          const historyText = textFromContent(raw.content);
          const media = parseEvalMedia(item.name, details, historyText);
          return {
            ...imagesField(raw.content, details, historyText, item.name),
            ...(media !== undefined ? { media } : {}),
          };
        })(),
        ...taskFilesField(details),
        ...taskModelsField(details),
        ...taskSpawnsField(details),
        ...repliesField(details),
        ...minimizedField(details),
        ...toolTruncationField(details),
        ...spillField(details),
        ...toolCommandsField(item.name, details),
        ...bashProgramsField(item.name, details),
        ...providerFailuresField(item.name, details),
        ...askFactsField(item.name, details),
      };
    }
  }
  return items;
}
