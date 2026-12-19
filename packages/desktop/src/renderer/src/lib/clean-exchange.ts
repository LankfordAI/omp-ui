import { HTML_ARTIFACT_TOOL_NAME } from "@omp-ui/core/html-artifact";
import { OPENUI_TOOL_NAME } from "@omp-ui/core/openui-contract";
import { isReplyWrite } from "@omp-ui/core/out-replies";
import { toolIntentLabel } from "@omp-ui/core/tool-intent-label";
import { REQUEST_SLOW_TTFT_NOTE_MS, type ProviderRetryEntry } from "@omp-ui/core/request-telemetry";
import { lookupStepSummary, type StepSummariesSnapshot } from "@omp-ui/core/step-summaries";
import type { ExchangeChanges } from "./exchange-changes";
import { strField } from "./fields";
import { argSummary, formatToolGroupSummary } from "./tool-groups";
import { buildToolNesting } from "./tool-nesting";
import { EMPTY_COUNCIL_WAVES, type CouncilWaveIndex } from "./council-waves";
import type { AssistantItem, RenderItem, ToolItem } from "./transcript";

/**
 * Pure exchange partitioning for Clean native transcript mode (issue #1487).
 *
 * Groups visible transcript runs into user-bounded exchanges, separates the
 * final prose reply and always-visible pinned signals (asks, artifacts,
 * out:// replies, plans, commands, shells, advisories, error/warn notices) from
 * collapsible intermediate work, and computes full-history step counts,
 * wall-clock durations, and summed exchange receipts so tail-window slicing
 * (ADR-0057) never corrupts summary counts.
 */

/** `count` > 1 only for a collapsed run of identical markers. */
export interface TranscriptRowEntry {
  item: RenderItem;
  count: number;
  /** ≥ 2 back-to-back eligible tool calls from one assistant message (issue #1186); the first is `item`. */
  group?: ToolItem[];
  /** Coalesced totals when ≥ 2 `toolCommandMount` notices fold into this row (issue #1415). */
  toolCommandAdded?: number;
  toolCommandRemoved?: number;
}

export interface TranscriptRun {
  key: string;
  speaker: string;
  rows: TranscriptRowEntry[];
}

export interface NestedToolNode {
  readonly item: ToolItem;
  readonly children: readonly NestedToolNode[];
}

export interface CleanExchangeReceipt {
  /** Model name of the last assistant item in the exchange (if any). */
  model?: string;
  provider?: string;
  upstreamProvider?: string;
  responseId?: string;
  /** Sum of assistant.durationMs across the exchange when available. */
  durationMs?: number;
  /** Final assistant's time to first token, or max slow ttft across turns when an intermediate turn was slow. */
  ttftMs?: number;
  /** Last assistant's provider request id. */
  requestId?: string;
  /** Provider retries concatenated across all assistant turns in the exchange. */
  providerRetries?: ProviderRetryEntry[];
  /** Maximum stream silence across all assistant turns in the exchange. */
  longestSilenceMs?: number;
  /** Completion timestamp of the final reply (epoch ms). */
  timestamp?: number;
  /** Summed token and cost usage across all assistant turns in the exchange. */
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    cost: number;
  };
}

export type CleanWorkEntry = CleanWorkTurn | CleanWorkMeta;

export interface CleanWorkMeta {
  kind: "meta";
  key: string;
  row: TranscriptRowEntry;
  containedIds: ReadonlySet<string>;
}

export interface CleanWorkTurn {
  kind: "turn";
  /** Stable key: assistant.id, `${finalReply.id}:thinking`, or first tool row's item.id. */
  key: string;
  /** Single-line Level-1 headline derived from narration/prose, explicit thinking heading, tool/group summary, or fallback. */
  headline: string;
  /** True when the headline already states the step breakdown (single ToolGroup turn). */
  headlineCoversSteps: boolean;
  /** Intermediate AssistantItem for this turn, if present. */
  assistant?: AssistantItem;
  /** Step summary caption for this tool-calling turn, when available and enabled (#1689). */
  stepSummary?: string;
  /** Final reply's folded thinking, when this turn holds only the final reply's reasoning. */
  foldedThinking?: { item: AssistantItem; text: string };
  /** Tool call / tool group rows emitted in this turn, in transcript order. */
  toolRows: readonly TranscriptRowEntry[];
  /** Top-level tool calls in this turn (ToolGroup members counted individually). */
  stepCount: number;
  /** Top-level tool calls in this turn with status === "error". */
  errorCount: number;
  /** True when zero tools and zero intermediate prose exist (renders ThinkingPane directly). */
  isThinkingOnly: boolean;
  /** Combined turn duration: positive assistant.durationMs + max tool wallTimeMs, else whichever exists. */
  durationMs?: number;
  /** True when any tool in this turn is running or the turn's assistant is actively streaming. */
  isActive: boolean;
  /** All contained item ids (assistant, tools, group members, nested children) for Cmd+F / reveal. */
  containedIds: ReadonlySet<string>;
}

export interface CleanToolRepliesEntry {
  itemId: string;
  replies: readonly string[];
}

export interface CleanExchangeWork {
  /** Stable key (user item id or first work item id) for disclosure state. */
  key: string;
  /** Turns and ambient meta rows collapsed inside the disclosure (in transcript order). */
  entries: readonly CleanWorkEntry[];
  /** All item ids contained in `entries` (including ToolGroupCard members and nested children), for Cmd+F and reveal auto-open. */
  containedIds: ReadonlySet<string>;
  /** Total top-level tool calls across the full (unwindowed) exchange. */
  toolCount: number;
  /** Total top-level non-pinned tool calls across the full (unwindowed) exchange with status === "error". */
  errorCount: number;
  /** True when thinking text exists in the exchange (even if toolCount === 0). */
  hasThinking: boolean;
  /** Earliest timestamp in the exchange (prompt or first work item), for live ticking elapsed time. */
  startedAtMs?: number;
  /** Wall-clock ms (lastTimestamp - firstTimestamp) when settled, falling back to summed assistant durationMs. */
  elapsedMs?: number;
  /** Sum of the thinking blocks' own measured durations (omp 19.4.1, issue #1513); the
   *  `Thought for` label prefers this over `elapsedMs` when present. */
  thinkingMs?: number;
  /** Active tool headline or "Thinking…" while this trailing exchange is working. */
  liveStatus?: string;
  /** True when the exchange ended interrupted without a final answer (issue #1512). */
  interrupted?: boolean;
}

export interface CleanExchange {
  key: string;
  /** Opening user run, or null for leading preamble items before the first user prompt. */
  userRun: TranscriptRun | null;
  /** Collapsed intermediate work; null when the exchange has no thinking, tools, or intermediate turns. */
  work: CleanExchangeWork | null;
  /** Final prose-bearing assistant item, if present. */
  finalReply: {
    item: AssistantItem;
    toolCallFollows: boolean;
    /** True when the reply's own thinking was moved into `work`. */
    thinkingFolded: boolean;
  } | null;
  /** Always-visible surface items appearing before or without `finalReply`. */
  pinnedRows: readonly TranscriptRowEntry[];
  /** Always-visible surface items appearing after `finalReply` (e.g. deferred HTML artifacts). */
  postReplyPinnedRows: readonly TranscriptRowEntry[];
  /** Bash `> out://` reply prose hoisted to the visible surface while the bash tool card stays in `work`. */
  surfaceReplies: readonly CleanToolRepliesEntry[];
  /** Aggregated exchange telemetry for the quiet footer receipt toggle. */
  receipt: CleanExchangeReceipt;
  /** End-of-exchange diff rollup (from `summarizeExchanges`), if any. */
  changes?: ExchangeChanges;
  /** True only for the final exchange when `turnActive` is true. */
  isWorking: boolean;
}

export interface BuildCleanExchangesInput {
  /** Full unwindowed transcript item list (used for accurate counts, durations, and receipts). */
  items: readonly RenderItem[];
  /** Grouped runs built from the visible tail window. */
  runs: readonly TranscriptRun[];
  /** Window-resolved nested tool children by top-level host item id. */
  nestedItems: ReadonlyMap<string, readonly NestedToolNode[]>;
  /** Optional precomputed child -> parent tool id map from `buildToolNesting(items)`. */
  parentIdByChildId?: ReadonlyMap<string, string>;
  /** Full-list exchange diff rollups from `summarizeExchanges(items)`. */
  exchangeChanges: ReadonlyMap<string, ExchangeChanges>;
  /** Exchange boundary anchor lookup matching `summarizeExchanges`. */
  exchangeAnchors: {
    byUserId: ReadonlyMap<string, string>;
    tailAnchor: string | null;
  };
  /** Trailing exchange diff rollup (undefined while active or on subagent views). */
  trailingReceipt?: ExchangeChanges;
  /** True when the session is actively running a turn. */
  turnActive: boolean;
  /** True when `write` to `out://` is presented as assistant prose. */
  replyWrites: boolean;
  /** True when the tab's omp supports between-tool narration as reply prose. */
  narrationEnabled: boolean;
  /** Latest step-summaries bridge snapshot for this tab (#1689). */
  stepSummaries?: StepSummariesSnapshot | null;
  /** Assistant item ids followed by a rendered tool card. */
  toolCardFollows: ReadonlySet<string>;
  /** Precomputed council wave index; defaults to EMPTY_COUNCIL_WAVES when omitted. */
  councilWaves?: CouncilWaveIndex;
  /** Tool item id currently hosting an inline ApprovalCard — always pinned (#1817). */
  pinnedToolItemId?: string | null;
}

function isPresentedReplyWrite(item: RenderItem, replyWrites: boolean): boolean {
  return replyWrites && item.kind === "tool" && isReplyWrite(item.name, item.args) === true;
}

function isPinnedTool(
  item: ToolItem,
  replyWrites: boolean,
  councilWaves: CouncilWaveIndex = EMPTY_COUNCIL_WAVES,
  pinnedToolItemId: string | null = null,
): boolean {
  if (pinnedToolItemId !== null && item.id === pinnedToolItemId) return true;
  if (councilWaves.byHostId.has(item.id)) return true;
  if (item.name === HTML_ARTIFACT_TOOL_NAME) return true;
  if (item.name === OPENUI_TOOL_NAME) return item.status === "running" || item.status === "done";
  if (item.artifactCapture !== undefined) return true;
  if (isPresentedReplyWrite(item, replyWrites)) return true;
  if (item.name === "ask") return true;
  return false;
}

export function isPinnedRow(
  row: TranscriptRowEntry,
  replyWrites: boolean,
  councilWaves: CouncilWaveIndex = EMPTY_COUNCIL_WAVES,
  pinnedToolItemId: string | null = null,
): boolean {
  if (row.group !== undefined) return false;
  const { item } = row;
  switch (item.kind) {
    case "tool":
      return isPinnedTool(item, replyWrites, councilWaves, pinnedToolItemId);
    case "notice":
      return (
        item.level === "error" ||
        item.level === "warn" ||
        item.costCap === true ||
        item.path !== undefined
      );
    case "plan":
    case "command":
    case "shell":
    case "fleetWake":
    case "swarmWake":
    case "planReviewWake":
    case "agentAdvice":
    case "asyncNotify":
    case "irc":
    case "btwInject":
    case "advisory":
      return true;
    case "assistant":
    case "marker":
    case "user":
    case "councilLaunch":
      return false;
  }
}

function hasVisibleProse(item: AssistantItem, narrationEnabled: boolean): boolean {
  return item.text !== "" || (narrationEnabled && item.narration !== "");
}

function shownThinkingFor(item: AssistantItem, narrationEnabled: boolean): string {
  return narrationEnabled
    ? item.thinking
    : [item.thinking, item.narration].filter(Boolean).join("\n");
}

function itemTimestamp(item: RenderItem): number | undefined {
  switch (item.kind) {
    case "user":
    case "assistant":
    case "tool":
    case "marker":
      return typeof item.timestamp === "number" && Number.isFinite(item.timestamp)
        ? item.timestamp
        : undefined;
    default:
      return undefined;
  }
}

function activeToolLabel(item: ToolItem): string {
  if (item.toolIntentLabel !== undefined && item.toolIntentLabel !== "") {
    return item.toolIntentLabel;
  }
  const rawIntent = item.intent ?? strField(item.args, "i");
  if (rawIntent !== undefined && rawIntent !== "") {
    return toolIntentLabel(rawIntent);
  }
  return item.name;
}

function collectNestedIds(nodes: readonly NestedToolNode[] | undefined, out: Set<string>): void {
  if (nodes === undefined) return;
  for (const node of nodes) {
    out.add(node.item.id);
    if (node.children.length > 0) collectNestedIds(node.children, out);
  }
}

const TURN_HEADLINE_MAX = 100;

function capHeadline(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= TURN_HEADLINE_MAX) return trimmed;
  return `${trimmed.slice(0, TURN_HEADLINE_MAX).trimEnd()}…`;
}

function stripOuterBold(line: string): string {
  if (line.startsWith("**") && line.endsWith("**") && line.length > 4) {
    const inner = line.slice(2, -2);
    if (!inner.includes("**")) return inner.trim();
  }
  return line;
}

function extractProseHeadline(text: string): string | null {
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (trimmed === "") continue;
    const withoutPrefix = trimmed.replace(/^(?:#{1,6}\s+|[-*+]\s+)/, "").trim();
    const cleaned = stripOuterBold(withoutPrefix).replaceAll("`", "").trim();
    if (cleaned !== "") return cleaned;
  }
  return null;
}

function extractThinkingHeading(thinking: string): string | null {
  const firstLine = thinking.trimStart().split("\n", 1)[0]?.trim() ?? "";
  if (firstLine === "") return null;
  const headingMatch = /^#{1,6}\s+(.+)$/.exec(firstLine);
  if (headingMatch !== null) {
    const cleaned = stripOuterBold(headingMatch[1]!.trim()).replaceAll("`", "").trim();
    return cleaned !== "" ? cleaned : null;
  }
  if (firstLine.startsWith("**") && firstLine.endsWith("**") && firstLine.length > 4) {
    const inner = firstLine.slice(2, -2);
    if (!inner.includes("**")) {
      const cleaned = inner.replaceAll("`", "").trim();
      return cleaned !== "" ? cleaned : null;
    }
  }
  return null;
}

function singleToolHeadline(item: ToolItem): string {
  if (item.toolIntentLabel !== undefined && item.toolIntentLabel !== "") {
    return item.toolIntentLabel;
  }
  const rawIntent = item.intent ?? strField(item.args, "i");
  if (rawIntent !== undefined && rawIntent !== "") {
    const label = toolIntentLabel(rawIntent);
    if (label !== "") return label;
  }
  const summary = argSummary(item.args);
  return summary !== "" ? `${item.name} ${summary}` : item.name;
}

function finalizeTurn({
  assistant,
  foldedThinking,
  toolRows,
  nestedItems,
  narrationEnabled,
  stepSummaries,
}: {
  assistant?: AssistantItem;
  foldedThinking?: { item: AssistantItem; text: string };
  toolRows: readonly TranscriptRowEntry[];
  nestedItems: ReadonlyMap<string, readonly NestedToolNode[]>;
  narrationEnabled: boolean;
  stepSummaries?: StepSummariesSnapshot | null;
}): CleanWorkTurn {
  const containedIds = new Set<string>();
  if (assistant !== undefined) containedIds.add(assistant.id);
  if (foldedThinking !== undefined) containedIds.add(foldedThinking.item.id);

  let stepCount = 0;
  let errorCount = 0;
  let maxToolMs = 0;
  let hasRunningTool = false;
  for (const row of toolRows) {
    containedIds.add(row.item.id);
    if (row.group !== undefined) {
      stepCount += row.group.length;
      for (const member of row.group) {
        containedIds.add(member.id);
        if (member.status === "running") hasRunningTool = true;
        if (member.status === "error") errorCount += 1;
        if (
          member.wallTimeMs !== undefined &&
          Number.isFinite(member.wallTimeMs) &&
          member.wallTimeMs > maxToolMs
        ) {
          maxToolMs = member.wallTimeMs;
        }
      }
    } else {
      stepCount += 1;
      collectNestedIds(nestedItems.get(row.item.id), containedIds);
      if (row.item.kind === "tool") {
        if (row.item.status === "running") hasRunningTool = true;
        if (row.item.status === "error") errorCount += 1;
        if (
          row.item.wallTimeMs !== undefined &&
          Number.isFinite(row.item.wallTimeMs) &&
          row.item.wallTimeMs > maxToolMs
        ) {
          maxToolMs = row.item.wallTimeMs;
        }
      }
    }
  }

  const assistMs =
    assistant?.durationMs !== undefined &&
    Number.isFinite(assistant.durationMs) &&
    assistant.durationMs > 0
      ? assistant.durationMs
      : 0;
  const totalDurationMs = assistMs + maxToolMs;
  const durationMs = totalDurationMs > 0 ? totalDurationMs : undefined;

  const isActive =
    hasRunningTool ||
    assistant?.streaming === true ||
    (foldedThinking !== undefined &&
      foldedThinking.item.streaming === true &&
      foldedThinking.item.text === "");

  const hasIntermediateProse =
    assistant !== undefined && hasVisibleProse(assistant, narrationEnabled);
  const isThinkingOnly = toolRows.length === 0 && !hasIntermediateProse;

  const stepSummary =
    assistant !== undefined && toolRows.length > 0
      ? lookupStepSummary(stepSummaries, assistant.timestamp)
      : undefined;

  let headline = "";
  let headlineCoversSteps = false;

  // 0. Step summary caption takes top precedence for tool-calling turns (#1689).
  if (stepSummary !== undefined) {
    headline = capHeadline(stepSummary);
  }

  // 1. Intermediate narration / prose next.
  if (headline === "" && assistant !== undefined) {
    const proseHeadline =
      (narrationEnabled ? extractProseHeadline(assistant.narration) : null) ??
      extractProseHeadline(assistant.text);
    if (proseHeadline !== null) {
      headline = capHeadline(proseHeadline);
    }
  }

  // 2. Explicit line-1 thinking heading (# Heading or standalone **Title**).
  if (headline === "") {
    const thinkingText =
      foldedThinking?.text ??
      (assistant !== undefined ? shownThinkingFor(assistant, narrationEnabled) : "");
    const heading = extractThinkingHeading(thinkingText);
    if (heading !== null) {
      headline = capHeadline(heading);
    }
  }

  // 3. First tool / ToolGroup summary when tools exist.
  if (headline === "" && toolRows.length > 0) {
    const firstRow = toolRows[0]!;
    if (firstRow.group !== undefined) {
      headline = capHeadline(formatToolGroupSummary(firstRow.group));
      headlineCoversSteps = toolRows.length === 1;
    } else if (firstRow.item.kind === "tool") {
      headline = capHeadline(singleToolHeadline(firstRow.item));
    }
  }

  // 4. Operator-facing abort reason when no prose, thinking heading, or tools exist.
  if (headline === "" && assistant?.abortReason !== undefined) {
    headline = capHeadline(assistant.abortReason);
  }

  // 5. Fallback for unheaded thinking-only or empty turns.
  if (headline === "") {
    headline = isActive ? "Thinking…" : "Thought";
  }

  const key =
    foldedThinking !== undefined
      ? `${foldedThinking.item.id}:thinking`
      : assistant !== undefined
        ? assistant.id
        : toolRows[0]!.item.id;

  return {
    kind: "turn",
    key,
    headline,
    headlineCoversSteps,
    ...(assistant !== undefined ? { assistant } : {}),
    ...(stepSummary !== undefined ? { stepSummary } : {}),
    ...(foldedThinking !== undefined ? { foldedThinking } : {}),
    toolRows,
    stepCount,
    errorCount,
    isThinkingOnly,
    ...(durationMs !== undefined ? { durationMs } : {}),
    isActive,
    containedIds,
  };
}

interface FullExchangeMetrics {
  toolCount: number;
  errorCount: number;
  hasThinking: boolean;
  startedAtMs?: number;
  elapsedMs?: number;
  thinkingMs?: number;
  liveStatus?: string;
  receipt: CleanExchangeReceipt;
}

function computeFullExchangeMetrics(
  bucket: readonly RenderItem[],
  nestedChildIds: ReadonlyMap<string, string>,
  replyWrites: boolean,
  narrationEnabled: boolean,
  isWorking: boolean,
  councilWaves: CouncilWaveIndex,
): FullExchangeMetrics {
  let toolCount = 0;
  let errorCount = 0;
  let hasThinking = false;
  let firstTs: number | undefined;
  let lastNonUserTs: number | undefined;
  let sumDurationMs = 0;
  let hasDurationMs = false;
  let thinkingMs = 0;
  let hasThinkingMs = false;
  let activeTool: ToolItem | undefined;

  let model: string | undefined;
  let provider: string | undefined;
  let upstreamProvider: string | undefined;
  let responseId: string | undefined;
  let receiptTimestamp: number | undefined;
  let requestId: string | undefined;
  let lastTtftMs: number | undefined;
  let maxSlowTtftMs: number | undefined;
  const providerRetries: ProviderRetryEntry[] = [];
  let longestSilenceMs: number | undefined;
  let hasUsage = false;
  let usageInput = 0;
  let usageOutput = 0;
  let usageCacheRead = 0;
  let usageCacheWrite = 0;
  let usageTotal = 0;
  let usageCost = 0;

  for (const item of bucket) {
    if (item.kind === "councilLaunch" || councilWaves.mergedTrialIds.has(item.id)) {
      continue;
    }
    const ts = itemTimestamp(item);
    if (ts !== undefined) {
      if (firstTs === undefined || ts < firstTs) firstTs = ts;
      if (item.kind !== "user" && (lastNonUserTs === undefined || ts > lastNonUserTs)) {
        lastNonUserTs = ts;
      }
    }

    if (item.kind === "tool") {
      if (item.status === "running") activeTool = item;
      if (!nestedChildIds.has(item.id) && !isPinnedTool(item, replyWrites, councilWaves)) {
        toolCount += 1;
        if (item.status === "error") errorCount += 1;
      }
    } else if (item.kind === "assistant") {
      if (shownThinkingFor(item, narrationEnabled) !== "") {
        hasThinking = true;
      }
      if (item.model !== undefined) model = item.model;
      if (item.provider !== undefined) provider = item.provider;
      if (item.upstreamProvider !== undefined) upstreamProvider = item.upstreamProvider;
      if (item.responseId !== undefined) responseId = item.responseId;
      if (item.requestId !== undefined) requestId = item.requestId;
      if (item.ttftMs !== undefined && Number.isFinite(item.ttftMs) && item.ttftMs > 0) {
        lastTtftMs = item.ttftMs;
        if (item.ttftMs >= REQUEST_SLOW_TTFT_NOTE_MS && (maxSlowTtftMs === undefined || item.ttftMs > maxSlowTtftMs)) {
          maxSlowTtftMs = item.ttftMs;
        }
      }
      if (item.providerRetries !== undefined && item.providerRetries.length > 0) {
        providerRetries.push(...item.providerRetries);
      }
      if (
        item.longestSilenceMs !== undefined &&
        Number.isFinite(item.longestSilenceMs) &&
        item.longestSilenceMs > 0 &&
        (longestSilenceMs === undefined || item.longestSilenceMs > longestSilenceMs)
      ) {
        longestSilenceMs = item.longestSilenceMs;
      }
      if (ts !== undefined) receiptTimestamp = ts;
      if (item.durationMs !== undefined && Number.isFinite(item.durationMs) && item.durationMs > 0) {
        sumDurationMs += item.durationMs;
        hasDurationMs = true;
      }
      if (item.thinkingMs !== undefined && Number.isFinite(item.thinkingMs) && item.thinkingMs > 0) {
        thinkingMs += item.thinkingMs;
        hasThinkingMs = true;
      }
      if (item.usage !== undefined) {
        hasUsage = true;
        usageInput += item.usage.input;
        usageOutput += item.usage.output;
        usageCacheRead += item.usage.cacheRead;
        usageCacheWrite += item.usage.cacheWrite;
        usageTotal += item.usage.total;
        usageCost += item.usage.cost;
      }
    }
  }

  let elapsedMs: number | undefined;
  if (!isWorking) {
    if (firstTs !== undefined && lastNonUserTs !== undefined && lastNonUserTs > firstTs) {
      elapsedMs = lastNonUserTs - firstTs;
    } else if (hasDurationMs) {
      elapsedMs = sumDurationMs;
    }
  }

  const receipt: CleanExchangeReceipt = {
    ...(model !== undefined ? { model } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(upstreamProvider !== undefined ? { upstreamProvider } : {}),
    ...(responseId !== undefined ? { responseId } : {}),
    ...(hasDurationMs ? { durationMs: sumDurationMs } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...((maxSlowTtftMs !== undefined && (lastTtftMs === undefined || lastTtftMs < REQUEST_SLOW_TTFT_NOTE_MS)
      ? maxSlowTtftMs
      : lastTtftMs) !== undefined
      ? {
          ttftMs:
            maxSlowTtftMs !== undefined && (lastTtftMs === undefined || lastTtftMs < REQUEST_SLOW_TTFT_NOTE_MS)
              ? maxSlowTtftMs
              : lastTtftMs,
        }
      : {}),
    ...(providerRetries.length > 0 ? { providerRetries } : {}),
    ...(longestSilenceMs !== undefined ? { longestSilenceMs } : {}),
    ...(receiptTimestamp !== undefined ? { timestamp: receiptTimestamp } : {}),
    ...(hasUsage
      ? {
          usage: {
            input: usageInput,
            output: usageOutput,
            cacheRead: usageCacheRead,
            cacheWrite: usageCacheWrite,
            total: usageTotal,
            cost: usageCost,
          },
        }
      : {}),
  };

  const liveStatus = isWorking
    ? activeTool !== undefined
      ? activeToolLabel(activeTool)
      : "Thinking…"
    : undefined;

  return {
    toolCount,
    errorCount,
    hasThinking,
    ...(firstTs !== undefined ? { startedAtMs: firstTs } : {}),
    ...(elapsedMs !== undefined ? { elapsedMs } : {}),
    ...(hasThinkingMs ? { thinkingMs } : {}),
    ...(liveStatus !== undefined ? { liveStatus } : {}),
    receipt,
  };
}

/**
 * Split the full `items` array into user-run-bounded buckets matching `buildRuns`
 * so any visible row can look up its full unwindowed exchange slice in O(1).
 */
function indexFullExchanges(items: readonly RenderItem[]): Map<string, RenderItem[]> {
  const byItemId = new Map<string, RenderItem[]>();
  let current: RenderItem[] = [];
  let prevWasUser = false;

  for (const item of items) {
    if (item.kind === "user") {
      if (!prevWasUser && current.length > 0) {
        current = [];
      }
      prevWasUser = true;
    } else {
      prevWasUser = false;
    }
    current.push(item);
    byItemId.set(item.id, current);
  }
  return byItemId;
}

/**
 * Partition visible runs into Clean-mode exchanges.
 */
export function buildCleanExchanges({
  items,
  runs,
  nestedItems,
  parentIdByChildId,
  exchangeChanges,
  exchangeAnchors,
  trailingReceipt,
  turnActive,
  replyWrites,
  narrationEnabled,
  toolCardFollows,
  stepSummaries,
  councilWaves = EMPTY_COUNCIL_WAVES,
  pinnedToolItemId = null,
}: BuildCleanExchangesInput): CleanExchange[] {
  if (runs.length === 0) return [];

  const resolvedParentIdByChildId = parentIdByChildId ?? buildToolNesting(items).parentIdByChildId;
  const fullBucketByItemId = indexFullExchanges(items);

  // Split visible runs into exchange segments on every user-run boundary.
  const segments: Array<{ userRun: TranscriptRun | null; nonUserRows: TranscriptRowEntry[] }> = [];
  for (const run of runs) {
    if (run.speaker === "user") {
      segments.push({ userRun: run, nonUserRows: [] });
    } else {
      if (segments.length === 0) {
        segments.push({ userRun: null, nonUserRows: [] });
      }
      segments[segments.length - 1]!.nonUserRows.push(...run.rows);
    }
  }

  return segments.map((segment, segIndex) => {
    const isLast = segIndex === segments.length - 1;
    const isWorking = isLast && turnActive;
    const { userRun, nonUserRows } = segment;

    // Resolve the full unwindowed item bucket for this exchange.
    const probeId =
      userRun?.rows[0]?.item.id ??
      nonUserRows[0]?.item.id;
    const fullBucket = probeId !== undefined ? (fullBucketByItemId.get(probeId) ?? []) : [];
    const metrics = computeFullExchangeMetrics(
      fullBucket,
      resolvedParentIdByChildId,
      replyWrites,
      narrationEnabled,
      isWorking,
      councilWaves,
    );

    // 1. Identify `finalReply`: walk non-user rows backward.
    //    When working, a prose assistant item is `finalReply` only if no running
    //    tool or non-pinned tool work follows it. When settled, the last
    //    prose-bearing assistant item is `finalReply`.
    let finalReplyIndex = -1;
    let sawPostReplyWorkTool = false;
    for (let i = nonUserRows.length - 1; i >= 0; i -= 1) {
      const row = nonUserRows[i]!;
      if (row.group !== undefined) {
        sawPostReplyWorkTool = true;
        continue;
      }
      const { item } = row;
      if (item.kind === "tool") {
        if (councilWaves.mergedTrialIds.has(item.id)) continue;
        if (
          item.status === "running" ||
          !isPinnedTool(item, replyWrites, councilWaves, pinnedToolItemId)
        ) {
          sawPostReplyWorkTool = true;
        }
        continue;
      }
      if (item.kind === "assistant") {
        // An interrupted assistant reply did not answer (issue #1512): never
        // select it as `finalReply`, and stop scanning so an earlier pre-tool
        // assistant message is not falsely promoted either.
        if (item.interrupted === true) {
          break;
        }
        if (hasVisibleProse(item, narrationEnabled)) {
          if (!isWorking || !sawPostReplyWorkTool) {
            finalReplyIndex = i;
          }
          break;
        }
      }
    }

    let exchangeInterrupted = false;
    if (!isWorking && finalReplyIndex === -1) {
      for (let i = nonUserRows.length - 1; i >= 0; i -= 1) {
        const row = nonUserRows[i]!;
        if (row.group === undefined && row.item.kind === "assistant") {
          exchangeInterrupted = row.item.interrupted === true;
          break;
        }
      }
    }

    const entries: CleanWorkEntry[] = [];
    const pinnedRows: TranscriptRowEntry[] = [];
    const postReplyPinnedRows: TranscriptRowEntry[] = [];
    const surfaceReplies: CleanToolRepliesEntry[] = [];
    const containedIds = new Set<string>();
    let hasSubstantiveWorkRow = false;
    let currentTurn: { assistant?: AssistantItem; toolRows: TranscriptRowEntry[] } | null = null;

    const pushTurn = (turn: CleanWorkTurn) => {
      entries.push(turn);
      for (const id of turn.containedIds) containedIds.add(id);
    };

    const flushCurrentTurn = () => {
      if (currentTurn === null) return;
      pushTurn(
        finalizeTurn({
          assistant: currentTurn.assistant,
          toolRows: currentTurn.toolRows,
          nestedItems,
          narrationEnabled,
          stepSummaries,
        }),
      );
      currentTurn = null;
    };

    let finalReply: CleanExchange["finalReply"] = null;
    if (finalReplyIndex !== -1) {
      const finalItem = nonUserRows[finalReplyIndex]!.item as AssistantItem;
      const thinking = shownThinkingFor(finalItem, narrationEnabled);
      const thinkingFolded = thinking !== "";
      finalReply = {
        item: finalItem,
        toolCallFollows: toolCardFollows.has(finalItem.id),
        thinkingFolded,
      };
    }

    // 2. Classify every non-user row in original transcript order and partition
    //    collapsed work into turns + ambient meta entries.
    for (let i = 0; i < nonUserRows.length; i += 1) {
      const row = nonUserRows[i]!;
      if (i === finalReplyIndex) {
        flushCurrentTurn();
        if (finalReply !== null && finalReply.thinkingFolded) {
          const thinking = shownThinkingFor(finalReply.item, narrationEnabled);
          pushTurn(
            finalizeTurn({
              foldedThinking: { item: finalReply.item, text: thinking },
              toolRows: [],
              nestedItems,
              narrationEnabled,
            }),
          );
          hasSubstantiveWorkRow = true;
        }
        continue;
      }

      if (
        row.group === undefined &&
        (row.item.kind === "councilLaunch" || councilWaves.mergedTrialIds.has(row.item.id))
      ) {
        continue;
      }

      if (isPinnedRow(row, replyWrites, councilWaves, pinnedToolItemId)) {
        if (finalReplyIndex !== -1 && i > finalReplyIndex) {
          postReplyPinnedRows.push(row);
        } else {
          pinnedRows.push(row);
        }
        continue;
      }

      if (row.group === undefined && (row.item.kind === "marker" || row.item.kind === "notice")) {
        if (currentTurn !== null && currentTurn.toolRows.length > 0) {
          flushCurrentTurn();
        }
        const metaIds = new Set<string>([row.item.id]);
        entries.push({
          kind: "meta",
          key: row.item.id,
          row,
          containedIds: metaIds,
        });
        containedIds.add(row.item.id);
        if (row.item.kind === "notice") hasSubstantiveWorkRow = true;
        continue;
      }

      if (row.group === undefined && row.item.kind === "assistant") {
        flushCurrentTurn();
        currentTurn = { assistant: row.item, toolRows: [] };
        hasSubstantiveWorkRow = true;
        continue;
      }

      // Tool or tool group row.
      // Special case: bash `> out://` replies hoist prose to the visible surface
      // while the bash tool card stays inside `work`.
      if (
        row.group === undefined &&
        row.item.kind === "tool" &&
        row.item.replies !== undefined &&
        row.item.replies.length > 0
      ) {
        surfaceReplies.push({ itemId: row.item.id, replies: row.item.replies });
      }

      if (currentTurn === null) {
        currentTurn = { toolRows: [] };
      }
      currentTurn.toolRows.push(row);
      hasSubstantiveWorkRow = true;
    }
    flushCurrentTurn();

    const exchangeKey = userRun?.key ?? nonUserRows[0]?.item.id ?? `exchange-${segIndex}`;
    const shouldShowWork =
      isWorking ||
      exchangeInterrupted ||
      metrics.toolCount > 0 ||
      metrics.hasThinking ||
      hasSubstantiveWorkRow;

    const work: CleanExchangeWork | null = shouldShowWork
      ? {
          key: exchangeKey,
          entries,
          containedIds,
          toolCount: metrics.toolCount,
          errorCount: metrics.errorCount,
          hasThinking: metrics.hasThinking,
          ...(metrics.startedAtMs !== undefined ? { startedAtMs: metrics.startedAtMs } : {}),
          ...(metrics.elapsedMs !== undefined ? { elapsedMs: metrics.elapsedMs } : {}),
          ...(metrics.thinkingMs !== undefined ? { thinkingMs: metrics.thinkingMs } : {}),
          ...(metrics.liveStatus !== undefined ? { liveStatus: metrics.liveStatus } : {}),
          ...(exchangeInterrupted ? { interrupted: true } : {}),
        }
      : null;

    // 3. Attach the matching ExchangeChanges rollup.
    let changes: ExchangeChanges | undefined;
    if (isLast) {
      changes = trailingReceipt;
    } else {
      const nextSegment = segments[segIndex + 1];
      const nextUserKey = nextSegment?.userRun?.key;
      const anchor = nextUserKey !== undefined ? exchangeAnchors.byUserId.get(nextUserKey) : undefined;
      changes = anchor !== undefined ? exchangeChanges.get(anchor) : undefined;
    }

    return {
      key: exchangeKey,
      userRun,
      work,
      finalReply,
      pinnedRows,
      postReplyPinnedRows,
      surfaceReplies,
      receipt: metrics.receipt,
      ...(changes !== undefined ? { changes } : {}),
      isWorking,
    };
  });
}

function sameReadonlySet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function sameTranscriptRowEntry(a: TranscriptRowEntry, b: TranscriptRowEntry): boolean {
  if (a === b) return true;
  if (
    a.item !== b.item ||
    a.count !== b.count ||
    a.toolCommandAdded !== b.toolCommandAdded ||
    a.toolCommandRemoved !== b.toolCommandRemoved
  ) {
    return false;
  }
  if (a.group === b.group) return true;
  if (a.group === undefined || b.group === undefined || a.group.length !== b.group.length) {
    return false;
  }
  for (let i = 0; i < a.group.length; i += 1) {
    if (a.group[i] !== b.group[i]) return false;
  }
  return true;
}

function sameReceipt(a: CleanExchangeReceipt, b: CleanExchangeReceipt): boolean {
  if (a === b) return true;
  if (
    a.model !== b.model ||
    a.provider !== b.provider ||
    a.upstreamProvider !== b.upstreamProvider ||
    a.responseId !== b.responseId ||
    a.durationMs !== b.durationMs ||
    a.ttftMs !== b.ttftMs ||
    a.requestId !== b.requestId ||
    a.longestSilenceMs !== b.longestSilenceMs ||
    a.timestamp !== b.timestamp
  ) {
    return false;
  }
  if (a.usage !== b.usage) {
    if (
      a.usage === undefined ||
      b.usage === undefined ||
      a.usage.input !== b.usage.input ||
      a.usage.output !== b.usage.output ||
      a.usage.cacheRead !== b.usage.cacheRead ||
      a.usage.cacheWrite !== b.usage.cacheWrite ||
      a.usage.total !== b.usage.total ||
      a.usage.cost !== b.usage.cost
    ) {
      return false;
    }
  }
  if (a.providerRetries !== b.providerRetries) {
    if (
      a.providerRetries === undefined ||
      b.providerRetries === undefined ||
      a.providerRetries.length !== b.providerRetries.length
    ) {
      return false;
    }
    for (let i = 0; i < a.providerRetries.length; i += 1) {
      const ar = a.providerRetries[i]!;
      const br = b.providerRetries[i]!;
      if (
        ar.at !== br.at ||
        ar.attempt !== br.attempt ||
        ar.maxAttempts !== br.maxAttempts ||
        ar.status !== br.status ||
        ar.reason !== br.reason ||
        ar.delayMs !== br.delayMs
      ) {
        return false;
      }
    }
  }
  return true;
}

function sameWorkEntry(a: CleanWorkEntry, b: CleanWorkEntry): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === "meta" && b.kind === "meta") {
    return sameTranscriptRowEntry(a.row, b.row) && sameReadonlySet(a.containedIds, b.containedIds);
  }
  if (a.kind !== "turn" || b.kind !== "turn") return false;
  if (
    a.headline !== b.headline ||
    a.headlineCoversSteps !== b.headlineCoversSteps ||
    a.assistant !== b.assistant ||
    a.stepSummary !== b.stepSummary ||
    a.stepCount !== b.stepCount ||
    a.errorCount !== b.errorCount ||
    a.isThinkingOnly !== b.isThinkingOnly ||
    a.durationMs !== b.durationMs ||
    a.isActive !== b.isActive ||
    a.toolRows.length !== b.toolRows.length
  ) {
    return false;
  }
  if (a.foldedThinking !== b.foldedThinking) {
    if (
      a.foldedThinking === undefined ||
      b.foldedThinking === undefined ||
      a.foldedThinking.item !== b.foldedThinking.item ||
      a.foldedThinking.text !== b.foldedThinking.text
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.toolRows.length; i += 1) {
    if (!sameTranscriptRowEntry(a.toolRows[i]!, b.toolRows[i]!)) return false;
  }
  return sameReadonlySet(a.containedIds, b.containedIds);
}

function sameWork(a: CleanExchangeWork, b: CleanExchangeWork): boolean {
  if (a === b) return true;
  if (
    a.key !== b.key ||
    a.toolCount !== b.toolCount ||
    a.errorCount !== b.errorCount ||
    a.hasThinking !== b.hasThinking ||
    a.startedAtMs !== b.startedAtMs ||
    a.elapsedMs !== b.elapsedMs ||
    a.thinkingMs !== b.thinkingMs ||
    a.liveStatus !== b.liveStatus ||
    a.interrupted !== b.interrupted ||
    a.entries.length !== b.entries.length
  ) {
    return false;
  }
  for (let i = 0; i < a.entries.length; i += 1) {
    if (!sameWorkEntry(a.entries[i]!, b.entries[i]!)) return false;
  }
  return sameReadonlySet(a.containedIds, b.containedIds);
}

/**
 * Preserves prior `work` and `receipt` object references on settled exchanges
 * whose derived outputs did not change, so `React.memo` on historical
 * `ExchangeWorkDisclosure` and `TranscriptRow` holds across streaming ticks.
 */
export function reconcileCleanExchanges(
  prev: readonly CleanExchange[] | null,
  next: CleanExchange[],
): CleanExchange[] {
  if (prev === null || prev.length === 0 || next.length === 0) return next;
  const prevByKey = new Map<string, CleanExchange>();
  for (const ex of prev) prevByKey.set(ex.key, ex);

  for (let i = 0; i < next.length; i += 1) {
    const nextEx = next[i]!;
    if (nextEx.isWorking) continue;
    const prevEx = prevByKey.get(nextEx.key);
    if (prevEx === undefined || prevEx.isWorking) continue;

    const receipt = sameReceipt(prevEx.receipt, nextEx.receipt) ? prevEx.receipt : nextEx.receipt;
    const work =
      prevEx.work !== null && nextEx.work !== null && sameWork(prevEx.work, nextEx.work)
        ? prevEx.work
        : nextEx.work;

    if (receipt !== nextEx.receipt || work !== nextEx.work) {
      next[i] = { ...nextEx, receipt, work };
    }
  }
  return next;
}
