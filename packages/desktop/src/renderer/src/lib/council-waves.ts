import {
  COUNCIL_AGENT,
  COUNCIL_RESERVED_REASON,
  type CouncilLaunchMeta,
  type CouncilMode,
} from "@omp-ui/core/council";
import type { AsyncJob, AsyncJobsSnapshot } from "@omp-ui/core/async-jobs";
import { formatBashProgramsTitle } from "@omp-ui/core/bash-trace-commands";
import { arrField, isObj, strField } from "./fields";
import type { SubagentInfo } from "./rpc-types";
import { isAgentSpawnTool } from "./subagent-changes";
import { argSummary } from "./tool-groups";
import type { CouncilLaunchItem, RenderItem, TaskSpawnRow, ToolItem } from "./transcript";

export interface CouncilMemberSpec {
  /** Member slug without the leading `council-` prefix. */
  readonly name: string;
  /** Task item name (`council-<name>`). */
  readonly taskName: string;
  /** Configured or resolved model selector. */
  readonly model: string;
  /** Batch index inside the owning `task` tool call's `tasks[]` array (0 for flat calls). */
  readonly index: number;
  readonly isTrial: boolean;
}

export interface CouncilWave {
  /** Stable React key and `data-item-id` (matches `votingItem.id`). */
  readonly id: string;
  readonly votingItem: ToolItem;
  readonly trialItem: ToolItem | null;
  readonly mode: CouncilMode;
  readonly target: string;
  readonly round: number | null;
  readonly votingSpecs: readonly CouncilMemberSpec[];
  readonly trialSpec: CouncilMemberSpec | null;
  /** True when an assistant prose reply or subsequent user prompt follows this wave in `items`. */
  readonly synthesisLanded: boolean;
  /** All RenderItem ids owned by this card (voting + optional merged trial) for find/reveal. */
  readonly ownedItemIds: readonly string[];
}

export interface CouncilWaveIndex {
  readonly byHostId: ReadonlyMap<string, CouncilWave>;
  readonly hostByOwnedId: ReadonlyMap<string, string>;
  readonly mergedTrialIds: ReadonlySet<string>;
  /** Spawn ids belonging to council waves (for subscription escalation). */
  readonly councilSpawnIds: ReadonlySet<string>;
}

export const EMPTY_COUNCIL_WAVES: CouncilWaveIndex = {
  byHostId: new Map(),
  hostByOwnedId: new Map(),
  mergedTrialIds: new Set(),
  councilSpawnIds: new Set(),
};

export type CouncilLaneStatus = "running" | "done" | "failed" | "cancelled";
export type CouncilWavePhase = "running" | "synthesizing" | "settled";

export interface CouncilWorkTapeLine {
  readonly prefix: "·" | "▸" | "✓" | "!";
  readonly text: string;
  readonly tone?: "neutral" | "active" | "done" | "error";
}

export interface CouncilLaneView {
  readonly spec: CouncilMemberSpec;
  /** Stable local cancel key for 2-click inline cancellation. */
  readonly cancelKey: string;
  readonly spawnId: string | null;
  readonly status: CouncilLaneStatus;
  /** Resolved model identity (prefers runtime `taskModels`, falls back to spec model). */
  readonly model: string;
  readonly score: string | null;
  readonly trail: readonly CouncilWorkTapeLine[];
  readonly errorLine: string | null;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly durationMs: number | null;
  readonly canCancelViaSubagent: boolean;
  readonly cancelJob: { id: string; startTime: number } | null;
}

export interface CouncilWaveView {
  readonly phase: CouncilWavePhase;
  readonly votingLanes: readonly CouncilLaneView[];
  readonly trialLane: CouncilLaneView | null;
  readonly answeredCount: number;
  readonly failedCount: number;
  readonly cancelledCount: number;
  readonly runningCount: number;
  readonly startedAt: number | null;
  readonly durationMs: number | null;
  readonly anyRunning: boolean;
  readonly preflightError: string | null;
}

export interface CouncilLiveContext {
  readonly subagents?: readonly SubagentInfo[];
  readonly asyncJobs?: AsyncJobsSnapshot | null;
  readonly subagentItems?: Readonly<Record<string, readonly RenderItem[]>>;
  readonly turnActive: boolean;
  readonly now: number;
}

const COUNCIL_PREFIX = "council-";
const SCORE_RE = /^SCORE:\s*((?:10|[0-9])\/10|none)\s*$/im;
const SEVERITY_RE = /^(blocker|major|minor|nit)\b/gim;
const POSITION_RE = /^POSITION:\s*(.+)$/im;
const NO_FINDINGS_RE = /^no findings\.?\s*$/im;
const TARGET_CLIP = 120;
const LINE_CLIP = 100;
const TIMESTAMP_FLOOR_SLACK_MS = 5_000;

interface RawTaskSpec {
  taskName: string;
  slug: string;
  model: string;
  index: number;
  taskPrompt: string;
}

function stripCouncilPrefix(name: string): string {
  return name.startsWith(COUNCIL_PREFIX) && name.length > COUNCIL_PREFIX.length
    ? name.slice(COUNCIL_PREFIX.length)
    : name;
}

function extractRawCouncilTasks(item: ToolItem): RawTaskSpec[] | null {
  if (
    item.status === "error" &&
    typeof item.resultText === "string" &&
    item.resultText.includes(COUNCIL_RESERVED_REASON)
  ) {
    return null;
  }
  if (!isAgentSpawnTool(item.name) || !isObj(item.args)) return null;
  const tasks = arrField(item.args, "tasks");
  if (tasks !== undefined) {
    if (tasks.length === 0) return null;
    const out: RawTaskSpec[] = [];
    for (let i = 0; i < tasks.length; i += 1) {
      const entry = tasks[i];
      if (!isObj(entry)) return null;
      if (strField(entry, "agent") !== COUNCIL_AGENT) return null;
      const rawName = strField(entry, "name") ?? `member-${i + 1}`;
      const model =
        item.taskModels?.find((m) => m.index === i)?.model ??
        strField(entry, "model") ??
        "";
      out.push({
        taskName: rawName,
        slug: stripCouncilPrefix(rawName),
        model,
        index: i,
        taskPrompt: strField(entry, "task") ?? "",
      });
    }
    return out;
  }
  if (strField(item.args, "agent") !== COUNCIL_AGENT) return null;
  const rawName = strField(item.args, "name") ?? "member-1";
  const model =
    item.taskModels?.find((m) => m.index === 0)?.model ??
    strField(item.args, "model") ??
    "";
  return [
    {
      taskName: rawName,
      slug: stripCouncilPrefix(rawName),
      model,
      index: 0,
      taskPrompt: strField(item.args, "task") ?? "",
    },
  ];
}

/** True when `item` is a `task` tool call whose entire batch runs as `omp-ui-council`. */
export function isCouncilTaskItem(item: RenderItem): item is ToolItem {
  return item.kind === "tool" && extractRawCouncilTasks(item) !== null;
}

function inferLegacyMode(context: string): CouncilMode {
  const lower = context.trimStart().toLowerCase();
  if (lower.startsWith("omp-ui council plan review")) return "plan";
  if (lower.startsWith("omp-ui council review")) return "review";
  return "ask";
}

function inferLegacyTarget(firstPrompt: string, mode: CouncilMode): string {
  const heading =
    mode === "review"
      ? /^##\s+Diff target\s*\n([^\n]+)/m
      : mode === "plan"
        ? /^##\s+Plan under review\s*\n([^\n]+)/m
        : /^##\s+Request\s*\n([^\n]+)/m;
  const match = heading.exec(firstPrompt);
  const raw = (match?.[1] ?? "").replace(/\s+/g, " ").trim();
  if (raw.length === 0) return mode === "review" ? "local changes" : "";
  return raw.length <= TARGET_CLIP ? raw : `${raw.slice(0, TARGET_CLIP - 1)}…`;
}

function hasAssistantProse(item: RenderItem): boolean {
  if (item.kind !== "assistant") return false;
  return item.text.trim().length > 0 || item.narration.trim().length > 0;
}

function findMergedTrialIndex(
  items: readonly RenderItem[],
  votingIndex: number,
  votingItem: ToolItem,
  votingRaw: readonly RawTaskSpec[],
  meta: CouncilLaunchMeta | null,
): number {
  const expectedTrialTaskName =
    meta?.trial !== null && meta?.trial !== undefined
      ? `${COUNCIL_PREFIX}${meta.trial.name}`
      : null;
  const votingContext = isObj(votingItem.args) ? strField(votingItem.args, "context") : undefined;
  const votingNames = new Set(votingRaw.map((entry) => entry.taskName));

  for (let j = votingIndex + 1; j < items.length; j += 1) {
    const candidate = items[j]!;
    if (candidate.kind === "user" || candidate.kind === "councilLaunch") return -1;
    if (
      candidate.kind === "marker" ||
      candidate.kind === "notice" ||
      candidate.kind === "irc"
    ) {
      continue;
    }
    if (candidate.kind === "assistant") {
      if (hasAssistantProse(candidate)) return -1;
      continue;
    }
    if (candidate.kind !== "tool") return -1;
    const raw = extractRawCouncilTasks(candidate);
    if (raw === null || raw.length !== 1) return -1;
    const single = raw[0]!;
    if (expectedTrialTaskName !== null) {
      return single.taskName === expectedTrialTaskName ? j : -1;
    }
    const candidateContext = isObj(candidate.args) ? strField(candidate.args, "context") : undefined;
    if (
      votingContext !== undefined &&
      candidateContext === votingContext &&
      !votingNames.has(single.taskName)
    ) {
      return j;
    }
    return -1;
  }
  return -1;
}

function computeSynthesisLanded(
  items: readonly RenderItem[],
  afterIndex: number,
): boolean {
  for (let i = afterIndex + 1; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind === "user") return true;
    if (item.kind === "assistant" && !item.streaming && hasAssistantProse(item)) return true;
    // In plan mode the main agent may revise/propose right after `wait` without
    // a preceding prose block, or end with a plan proposal card.
    if (item.kind === "plan") return true;
  }
  return false;
}

function clipText(text: string, max = LINE_CLIP): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= max) return single;
  return `${single.slice(0, max - 1)}…`;
}

function firstNonEmptyLine(text: string | undefined): string | null {
  if (text === undefined) return null;
  for (const raw of text.split("\n")) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) return clipText(trimmed);
  }
  return null;
}

/**
 * Pure wave detector and pairing pass over the full `items` list.
 * Returns `EMPTY_COUNCIL_WAVES` (zero allocation) when no council `task` call exists.
 */
export function buildCouncilWaves(items: readonly RenderItem[]): CouncilWaveIndex {
  let hasAnyCouncilTask = false;
  for (const item of items) {
    if (isCouncilTaskItem(item)) {
      hasAnyCouncilTask = true;
      break;
    }
  }
  if (!hasAnyCouncilTask) return EMPTY_COUNCIL_WAVES;

  const byHostId = new Map<string, CouncilWave>();
  const hostByOwnedId = new Map<string, string>();
  const mergedTrialIds = new Set<string>();
  const councilSpawnIds = new Set<string>();

  let pendingLaunch: CouncilLaunchItem | null = null;
  let legacyReviewCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind === "councilLaunch") {
      pendingLaunch = item;
      continue;
    }
    if (item.kind !== "tool" || mergedTrialIds.has(item.id)) continue;
    const votingRaw = extractRawCouncilTasks(item);
    if (votingRaw === null) continue;

    const meta = pendingLaunch?.meta ?? null;
    pendingLaunch = null;

    const contextStr = isObj(item.args) ? (strField(item.args, "context") ?? "") : "";
    const mode: CouncilMode = meta?.mode ?? inferLegacyMode(contextStr);
    let round: number | null;
    if (meta !== null) {
      round = meta.round;
    } else if (mode === "review") {
      legacyReviewCount += 1;
      round = legacyReviewCount;
    } else {
      round = null;
    }
    const target = meta?.target ?? inferLegacyTarget(votingRaw[0]?.taskPrompt ?? "", mode);

    const trialIndex = findMergedTrialIndex(items, i, item, votingRaw, meta);
    const trialItem = trialIndex === -1 ? null : (items[trialIndex] as ToolItem);
    const trialRaw = trialItem !== null ? extractRawCouncilTasks(trialItem)?.[0] ?? null : null;

    if (trialItem !== null) {
      mergedTrialIds.add(trialItem.id);
    }

    const votingSpecs: CouncilMemberSpec[] = votingRaw.map((raw, idx) => {
      const metaMember =
        meta?.members.find((m) => m.name === raw.slug) ?? meta?.members[idx];
      return {
        name: metaMember?.name ?? raw.slug,
        taskName: raw.taskName,
        model: raw.model || metaMember?.model || "",
        index: raw.index,
        isTrial: false,
      };
    });

    let trialSpec: CouncilMemberSpec | null = null;
    if (trialRaw !== null) {
      trialSpec = {
        name: meta?.trial?.name ?? trialRaw.slug,
        taskName: trialRaw.taskName,
        model: trialRaw.model || meta?.trial?.model || "",
        index: trialRaw.index,
        isTrial: true,
      };
    } else if (meta?.trial !== null && meta?.trial !== undefined && item.status === "running") {
      // Voting batch is still streaming/starting; trial call arrives next.
      trialSpec = {
        name: meta.trial.name,
        taskName: `${COUNCIL_PREFIX}${meta.trial.name}`,
        model: meta.trial.model,
        index: 0,
        isTrial: true,
      };
    }

    const lastWaveIndex = trialIndex === -1 ? i : trialIndex;
    const synthesisLanded = computeSynthesisLanded(items, lastWaveIndex);
    const ownedItemIds = trialItem === null ? [item.id] : [item.id, trialItem.id];

    const wave: CouncilWave = {
      id: item.id,
      votingItem: item,
      trialItem,
      mode,
      target,
      round,
      votingSpecs,
      trialSpec,
      synthesisLanded,
      ownedItemIds,
    };

    byHostId.set(item.id, wave);
    for (const ownedId of ownedItemIds) hostByOwnedId.set(ownedId, item.id);
    for (const spawn of item.taskSpawns ?? []) councilSpawnIds.add(spawn.id);
    for (const spawn of trialItem?.taskSpawns ?? []) councilSpawnIds.add(spawn.id);
  }

  return byHostId.size === 0
    ? EMPTY_COUNCIL_WAVES
    : { byHostId, hostByOwnedId, mergedTrialIds, councilSpawnIds };
}

function mapRawStatus(status: string | undefined): CouncilLaneStatus | null {
  switch (status?.toLowerCase()) {
    case "running":
    case "active":
    case "pending":
    case "queued":
      return "running";
    case "completed":
    case "done":
      return "done";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "canceled":
    case "aborted":
      return "cancelled";
    default:
      return null;
  }
}

function findMatchingSubagent(
  spec: CouncilMemberSpec,
  spawnId: string | null,
  subagents: readonly SubagentInfo[] | undefined,
  allowNameFallback: boolean,
): SubagentInfo | null {
  if (subagents === undefined || subagents.length === 0) return null;
  if (spawnId !== null) {
    return subagents.find((s) => s.id === spawnId) ?? null;
  }
  if (!allowNameFallback) return null;
  // Fallback by name only when omp hasn't populated taskSpawns yet and the wave is unsettled.
  for (let i = subagents.length - 1; i >= 0; i -= 1) {
    const entry = subagents[i]!;
    if (entry.agent !== undefined && entry.agent !== COUNCIL_AGENT) continue;
    if (entry.name === spec.taskName || entry.id === spec.taskName) return entry;
  }
  return null;
}

function findMatchingAsyncJob(
  spec: CouncilMemberSpec,
  spawnId: string | null,
  hostTimestamp: number | undefined,
  asyncJobs: AsyncJobsSnapshot | null | undefined,
): AsyncJob | null {
  if (asyncJobs == null || !asyncJobs.available) return null;
  const all = [...asyncJobs.running, ...asyncJobs.recent];
  if (all.length === 0) return null;
  if (spawnId !== null) {
    const byAgent = all.find((job) => job.agentId === spawnId || job.id === spawnId);
    if (byAgent !== undefined) return byAgent;
  }
  const floor = hostTimestamp !== undefined ? hostTimestamp - TIMESTAMP_FLOOR_SLACK_MS : 0;
  let best: AsyncJob | null = null;
  for (const job of all) {
    if (job.type !== "task") continue;
    if (job.startTime < floor) continue;
    if (job.id === spec.taskName || job.label === spec.taskName) {
      if (best === null || job.startTime > best.startTime) best = job;
    }
  }
  return best;
}

function extractScoreFromText(text: string | undefined): string | null {
  if (text === undefined || text.length === 0) return null;
  const match = SCORE_RE.exec(text);
  return match?.[1]?.toLowerCase() ?? null;
}

function finalChildAssistantText(childItems: readonly RenderItem[] | undefined): string | null {
  if (childItems === undefined || childItems.length === 0) return null;
  for (let i = childItems.length - 1; i >= 0; i -= 1) {
    const item = childItems[i]!;
    if (item.kind === "assistant" && !item.streaming && item.text.trim().length > 0) {
      return item.text;
    }
  }
  return null;
}

function summarizeSettledText(
  text: string | null,
  mode: CouncilMode,
  score: string | null,
): string {
  if (mode === "review" || mode === "plan") {
    if (text !== null) {
      if (NO_FINDINGS_RE.test(text)) {
        return score !== null ? `SCORE: ${score} · No findings` : "No findings";
      }
      const counts = { blocker: 0, major: 0, minor: 0, nit: 0 };
      let match: RegExpExecArray | null;
      SEVERITY_RE.lastIndex = 0;
      while ((match = SEVERITY_RE.exec(text)) !== null) {
        const key = match[1]!.toLowerCase() as keyof typeof counts;
        counts[key] += 1;
      }
      const parts: string[] = [];
      if (counts.blocker > 0) parts.push(`${counts.blocker} blocker${counts.blocker === 1 ? "" : "s"}`);
      if (counts.major > 0) parts.push(`${counts.major} major`);
      if (counts.minor > 0) parts.push(`${counts.minor} minor`);
      if (counts.nit > 0) parts.push(`${counts.nit} nit${counts.nit === 1 ? "" : "s"}`);
      if (parts.length > 0) {
        const joined = parts.join(", ");
        return score !== null ? `SCORE: ${score} · ${joined}` : joined;
      }
    }
    return score !== null ? `SCORE: ${score}` : "Answered";
  }
  if (text !== null) {
    const pos = POSITION_RE.exec(text);
    if (pos?.[1] !== undefined) return clipText(pos[1]);
    const first = firstNonEmptyLine(text);
    if (first !== null) return first;
  }
  return "Answered";
}

function formatChildToolLine(tool: ToolItem): string {
  if (tool.bashPrograms !== undefined && tool.bashPrograms.length > 0) {
    const latest = tool.bashPrograms.at(-1)!;
    return clipText(latest.command || latest.name || tool.name);
  }
  const summary = argSummary(tool.args);
  return clipText(summary !== "" ? `${tool.name} ${summary}` : tool.name);
}

function buildWorkTapeTrail({
  status,
  mode,
  score,
  childItems,
  subagent,
  asyncJob,
  taskSpawn,
  errorLine,
}: {
  status: CouncilLaneStatus;
  mode: CouncilMode;
  score: string | null;
  childItems: readonly RenderItem[] | undefined;
  subagent: SubagentInfo | null;
  asyncJob: AsyncJob | null;
  taskSpawn: TaskSpawnRow | undefined;
  errorLine: string | null;
}): CouncilWorkTapeLine[] {
  const toolLines: CouncilWorkTapeLine[] = [];
  if (childItems !== undefined && childItems.length > 0) {
    for (const item of childItems) {
      if (item.kind !== "tool") continue;
      const active = item.status === "running";
      toolLines.push({
        prefix: active ? "▸" : "·",
        text: formatChildToolLine(item),
        tone: active ? "active" : "neutral",
      });
    }
  }

  if (status === "running") {
    if (toolLines.length > 0) {
      return toolLines.slice(-3);
    }
    if (subagent?.currentToolCommands !== undefined && subagent.currentToolCommands.length > 0) {
      const title = formatBashProgramsTitle(subagent.currentToolCommands);
      const fallbackCmds = subagent.currentToolCommands
        .slice(-3)
        .map((entry, idx, arr) => ({
          prefix: (idx === arr.length - 1 ? "▸" : "·") as "▸" | "·",
          text: clipText(entry.command || entry.name || title || "bash"),
          tone: (idx === arr.length - 1 ? "active" : "neutral") as "active" | "neutral",
        }));
      return fallbackCmds;
    }
    if (asyncJob?.stage != null && asyncJob.stage.trim().length > 0) {
      return [{ prefix: "▸", text: clipText(asyncJob.stage), tone: "active" }];
    }
    const waiting =
      subagent?.status === "pending" || subagent?.status === "queued"
        ? "Queued…"
        : "Starting read-only pass…";
    return [{ prefix: "▸", text: waiting, tone: "active" }];
  }

  // Settled terminal line (replaces line 3 while keeping up to 2 prior tool entries).
  const prior = toolLines.slice(-2).map((line) => ({
    ...line,
    prefix: "·" as const,
    tone: "neutral" as const,
  }));

  if (status === "failed") {
    return [
      ...prior,
      {
        prefix: "!",
        text: errorLine ?? firstNonEmptyLine(taskSpawn?.error) ?? "Failed",
        tone: "error",
      },
    ];
  }

  if (status === "cancelled") {
    return [...prior, { prefix: "·", text: "Cancelled", tone: "neutral" }];
  }

  const finalText = finalChildAssistantText(childItems);
  return [
    ...prior,
    {
      prefix: "✓",
      text: summarizeSettledText(finalText, mode, score),
      tone: "done",
    },
  ];
}

function resolveLane({
  spec,
  hostItem,
  wave,
  live,
}: {
  spec: CouncilMemberSpec;
  hostItem: ToolItem | null;
  wave: CouncilWave;
  live: CouncilLiveContext;
}): CouncilLaneView {
  const cancelKey = `${wave.id}:${spec.isTrial ? "trial" : "voting"}:${spec.index}:${spec.name}`;
  if (hostItem === null) {
    // Pending trial call whose voting sibling is still starting.
    const running = live.turnActive && !wave.synthesisLanded;
    return {
      spec,
      cancelKey,
      spawnId: null,
      status: running ? "running" : "done",
      model: spec.model,
      score: null,
      trail: [
        {
          prefix: running ? "▸" : "✓",
          text: running ? "Waiting for launch…" : "Settled",
          tone: running ? "active" : "done",
        },
      ],
      errorLine: null,
      startedAt: wave.votingItem.timestamp ?? null,
      endedAt: null,
      durationMs: null,
      canCancelViaSubagent: false,
      cancelJob: null,
    };
  }

  const taskSpawn = hostItem.taskSpawns?.find((row) => row.index === spec.index);
  const resolvedModel =
    hostItem.taskModels?.find((row) => row.index === spec.index)?.model ?? spec.model;

  const initialSpawnId = taskSpawn?.id ?? null;
  const subagent = findMatchingSubagent(
    spec,
    initialSpawnId,
    live.subagents,
    !wave.synthesisLanded,
  );
  const asyncJob = findMatchingAsyncJob(
    spec,
    initialSpawnId ?? subagent?.id ?? null,
    hostItem.timestamp,
    live.asyncJobs,
  );
  const spawnId = initialSpawnId ?? subagent?.id ?? asyncJob?.agentId ?? null;
  const childItems = spawnId !== null ? live.subagentItems?.[spawnId] : undefined;

  const subagentStatus = mapRawStatus(subagent?.status);
  const jobStatus = mapRawStatus(asyncJob?.status);
  const spawnStatus = mapRawStatus(taskSpawn?.status);

  let status: CouncilLaneStatus;
  if (hostItem.status === "error") {
    status = "failed";
  } else if (
    (hostItem.status === "cancelled" || hostItem.status === "aborted") &&
    subagentStatus !== "running" &&
    jobStatus !== "running"
  ) {
    status = "cancelled";
  } else if (subagentStatus !== null) {
    status = subagentStatus;
  } else if (jobStatus !== null) {
    status = jobStatus;
  } else if (spawnStatus !== null) {
    status = spawnStatus;
  } else if (hostItem.status === "running") {
    status = "running";
  } else if (wave.synthesisLanded || hostItem.taskAsync !== true || !live.turnActive) {
    status = "done";
  } else {
    status = "running";
  }

  const finalText = finalChildAssistantText(childItems);
  const score =
    taskSpawn?.score ??
    extractScoreFromText(finalText ?? undefined) ??
    extractScoreFromText(asyncJob?.outputTail ?? undefined);

  const childErrorNotice = childItems
    ?.slice()
    .reverse()
    .find((item) => item.kind === "notice" && item.level === "error");
  const errorLine =
    status !== "failed"
      ? null
      : firstNonEmptyLine(
          hostItem.status === "error" ? hostItem.resultText : undefined,
        ) ??
        firstNonEmptyLine(taskSpawn?.error) ??
        firstNonEmptyLine(asyncJob?.outputTail ?? undefined) ??
        firstNonEmptyLine(childErrorNotice?.kind === "notice" ? childErrorNotice.text : undefined);

  const startedAt = asyncJob?.startTime ?? hostItem.timestamp ?? null;
  const endedAt =
    asyncJob?.endTime ??
    (startedAt !== null && taskSpawn?.durationMs !== undefined
      ? startedAt + taskSpawn.durationMs
      : null);
  let durationMs: number | null = null;
  if (status === "running") {
    durationMs = startedAt !== null ? Math.max(0, live.now - startedAt) : null;
  } else if (taskSpawn?.durationMs !== undefined) {
    durationMs = taskSpawn.durationMs;
  } else if (startedAt !== null && endedAt !== null && endedAt >= startedAt) {
    durationMs = endedAt - startedAt;
  } else if (hostItem.wallTimeMs !== undefined && hostItem.wallTimeMs >= 0) {
    durationMs = hostItem.wallTimeMs;
  }

  const canCancelViaSubagent =
    status === "running" &&
    spawnId !== null &&
    subagent !== null &&
    (subagent.status === "running" || subagent.status === "pending");

  const asyncSnapshot = live.asyncJobs;
  const nestedJob =
    asyncSnapshot != null &&
    asyncJob !== null &&
    asyncSnapshot.rootId !== null &&
    asyncJob.ownerId !== null &&
    asyncJob.ownerId !== asyncSnapshot.rootId;
  const cancelJob =
    status === "running" &&
    asyncSnapshot != null &&
    asyncSnapshot.available &&
    asyncSnapshot.canCancel &&
    asyncJob !== null &&
    asyncJob.status === "running" &&
    (!nestedJob || asyncSnapshot.canCancelNested)
      ? { id: asyncJob.id, startTime: asyncJob.startTime }
      : null;

  const trail = buildWorkTapeTrail({
    status,
    mode: wave.mode,
    score,
    childItems,
    subagent,
    asyncJob,
    taskSpawn,
    errorLine,
  });

  return {
    spec,
    cancelKey,
    spawnId,
    status,
    model: resolvedModel,
    score,
    trail,
    errorLine,
    startedAt,
    endedAt,
    durationMs,
    canCancelViaSubagent,
    cancelJob,
  };
}

/**
 * Resolves live runtime state for every voting lane and optional trial lane in a council wave.
 * Enforces ADR-0088's non-blocking trial rule: a trial still running never holds `phase` in `"running"`.
 */
export function resolveCouncilWaveView(
  wave: CouncilWave,
  live: CouncilLiveContext,
): CouncilWaveView {
  const votingLanes = wave.votingSpecs.map((spec) =>
    resolveLane({ spec, hostItem: wave.votingItem, wave, live }),
  );
  const trialLane =
    wave.trialSpec === null
      ? null
      : resolveLane({ spec: wave.trialSpec, hostItem: wave.trialItem, wave, live });

  let answeredCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;
  let runningCount = 0;
  for (const lane of votingLanes) {
    if (lane.status === "done") answeredCount += 1;
    else if (lane.status === "failed") failedCount += 1;
    else if (lane.status === "cancelled") cancelledCount += 1;
    else runningCount += 1;
  }

  let phase: CouncilWavePhase;
  if (runningCount > 0) {
    phase = "running";
  } else if (!wave.synthesisLanded && live.turnActive) {
    phase = "synthesizing";
  } else {
    phase = "settled";
  }

  const allLanes = trialLane === null ? votingLanes : [...votingLanes, trialLane];
  const anyRunning = allLanes.some((lane) => lane.status === "running");

  let startedAt: number | null = null;
  let maxEndedAt: number | null = null;
  let maxLaneDuration: number | null = null;
  for (const lane of votingLanes) {
    if (lane.startedAt !== null && (startedAt === null || lane.startedAt < startedAt)) {
      startedAt = lane.startedAt;
    }
    if (lane.endedAt !== null && (maxEndedAt === null || lane.endedAt > maxEndedAt)) {
      maxEndedAt = lane.endedAt;
    }
    if (lane.durationMs !== null && (maxLaneDuration === null || lane.durationMs > maxLaneDuration)) {
      maxLaneDuration = lane.durationMs;
    }
  }

  let durationMs: number | null;
  if (phase === "running") {
    durationMs = startedAt !== null ? Math.max(0, live.now - startedAt) : maxLaneDuration;
  } else if (startedAt !== null && maxEndedAt !== null && maxEndedAt >= startedAt) {
    durationMs = maxEndedAt - startedAt;
  } else {
    durationMs = maxLaneDuration;
  }

  const preflightError =
    wave.votingItem.status === "error"
      ? firstNonEmptyLine(wave.votingItem.resultText) ?? "Council launch failed"
      : null;

  return {
    phase,
    votingLanes,
    trialLane,
    answeredCount,
    failedCount,
    cancelledCount,
    runningCount,
    startedAt,
    durationMs,
    anyRunning,
    preflightError,
  };
}
