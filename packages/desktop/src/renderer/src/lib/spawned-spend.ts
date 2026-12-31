import { addSpendTotals, emptySpendTotals, type SpendTotals } from "@omp-ui/core/session-spend";
import type { BackendState, SessionSummary } from "@omp-ui/core/types";
import type { RpcTabState } from "../store/types";
import { sessionSpendTrustworthy } from "./format";
import type { SessionStats } from "./rpc-types";

export type SpawnedChildKind = "dispatched" | "swarm";

export interface SpawnedChildLink {
  kind: SpawnedChildKind;
  session: SessionSummary;
  reachable: boolean;
}

export interface SpendBucket {
  /** Number of resolved descendants in this bucket. */
  count: number;
  /** Descendants whose spend is known (includes newly spawned unmaterialized $0 sessions). */
  reported: number;
  /** Descendants whose spend is unknown (older remote host, unreachable, missing, unreadable). */
  missing: number;
  /** Sum of all reported descendants' whole-session totals (each child's main + subagents). */
  totals: SpendTotals;
}

export interface SpawnedSpendSummary extends SpendBucket {
  /** Fleet-dispatched descendants, or null when count === 0. */
  dispatched: SpendBucket | null;
  /** Non-coordinator swarm member descendants, or null when count === 0. */
  swarm: SpendBucket | null;
}

interface UniverseEntry {
  session: SessionSummary;
  reachable: boolean;
}

const childrenByState = new WeakMap<BackendState, ReadonlyMap<string, readonly SpawnedChildLink[]>>();

function resolveParentEdge(
  entry: UniverseEntry,
  byTabId: ReadonlyMap<string, UniverseEntry>,
  duplicates: ReadonlySet<string>,
): { parentTabId: string; kind: SpawnedChildKind } | null {
  const own = entry.session.tabId;
  if (duplicates.has(own)) return null;

  const requestedBy = entry.session.fleet?.requestedBy;
  if (requestedBy?.kind === "agent") {
    const sourceTabId = requestedBy.sourceTabId;
    if (
      typeof sourceTabId === "string" &&
      sourceTabId.length > 0 &&
      sourceTabId !== own &&
      !duplicates.has(sourceTabId)
    ) {
      const parent = byTabId.get(sourceTabId);
      if (parent !== undefined && parent.session.live !== "missing") {
        return { parentTabId: sourceTabId, kind: "dispatched" };
      }
    }
  } else if (entry.session.swarm != null && entry.session.swarm.role !== "coordinator") {
    const coordinatorTabId = entry.session.swarm.coordinatorTabId;
    if (
      typeof coordinatorTabId === "string" &&
      coordinatorTabId.length > 0 &&
      coordinatorTabId !== own &&
      !duplicates.has(coordinatorTabId)
    ) {
      const parent = byTabId.get(coordinatorTabId);
      if (parent !== undefined && parent.session.live !== "missing") {
        return { parentTabId: coordinatorTabId, kind: "swarm" };
      }
    }
  }

  return null;
}

/**
 * Resolves direct parent → spawned child edges across this app and every
 * non-self remote instance:
 * - Fleet-dispatched children (`fleet.requestedBy.kind === "agent"`)
 * - Non-coordinator swarm members (`swarm.role !== "coordinator"`)
 *
 * Mirrors ADR-0098's R1–R2 universe and duplicate-`tabId` exclusion rules.
 * Cached per `BackendState` object so selectors keep stable references.
 */
export function resolveSpawnedChildren(
  state: BackendState,
): ReadonlyMap<string, readonly SpawnedChildLink[]> {
  const cached = childrenByState.get(state);
  if (cached !== undefined) return cached;

  const universe: UniverseEntry[] = [];
  for (const group of state.projects) {
    for (const session of group.sessions) {
      universe.push({ session, reachable: true });
    }
  }
  for (const session of state.chats) {
    universe.push({ session, reachable: true });
  }
  for (const instance of state.remoteInstances) {
    if (instance.status === "self") continue;
    const reachable = instance.status === "joined";
    for (const group of instance.projects) {
      for (const session of group.sessions) {
        universe.push({ session, reachable });
      }
    }
  }

  const byTabId = new Map<string, UniverseEntry>();
  const duplicates = new Set<string>();
  for (const entry of universe) {
    const id = entry.session.tabId;
    if (byTabId.has(id)) duplicates.add(id);
    else byTabId.set(id, entry);
  }

  const directChildren = new Map<string, SpawnedChildLink[]>();
  for (const entry of universe) {
    const edge = resolveParentEdge(entry, byTabId, duplicates);
    if (edge === null) continue;
    const link: SpawnedChildLink = {
      kind: edge.kind,
      session: entry.session,
      reachable: entry.reachable,
    };
    const list = directChildren.get(edge.parentTabId);
    if (list === undefined) directChildren.set(edge.parentTabId, [link]);
    else list.push(link);
  }

  childrenByState.set(state, directChildren);
  return directChildren;
}

function emptyBucket(): SpendBucket {
  return { count: 0, reported: 0, missing: 0, totals: emptySpendTotals() };
}

/**
 * Aggregates whole-session spend across every spawned descendant of a parent
 * session (fleet-dispatched children and non-coordinator swarm members).
 *
 * Resolution priority per child:
 * 1. Live renderer `rpc[childTabId]?.sessionSpend` when `available === true`
 *    (avoids up to 2 s throttle lag if the child tab is also open).
 * 2. `SessionSummary.spend` when present and non-null (unopened live, settled,
 *    dormant, archived, or remote child).
 * 3. Newly spawned unmaterialized child (`spend === null` and `sessionId === null`
 *    and `reachable`): counted as known $0 rather than missing.
 * 4. Otherwise (`spend === undefined` from older remote host, `!reachable`,
 *    `live === "missing"`, or unreadable persisted session): counted as `missing`.
 */
export function aggregateSpawnedSpend(
  children: readonly SpawnedChildLink[],
  rpc: Readonly<Record<string, RpcTabState | undefined>>,
): SpawnedSpendSummary | null {
  if (children.length === 0) return null;
  const overall = emptyBucket();
  const dispatched = emptyBucket();
  const swarm = emptyBucket();

  for (const link of children) {
    const bucket = link.kind === "dispatched" ? dispatched : swarm;
    overall.count += 1;
    bucket.count += 1;

    const childRpc = rpc[link.session.tabId]?.sessionSpend;
    if (childRpc?.available === true) {
      addSpendTotals(overall.totals, childRpc.total);
      addSpendTotals(bucket.totals, childRpc.total);
      overall.reported += 1;
      bucket.reported += 1;
      continue;
    }
    if (!link.reachable || link.session.live === "missing") {
      overall.missing += 1;
      bucket.missing += 1;
      continue;
    }
    const summarySpend = link.session.spend;
    if (summarySpend !== undefined && summarySpend !== null) {
      addSpendTotals(overall.totals, summarySpend);
      addSpendTotals(bucket.totals, summarySpend);
      overall.reported += 1;
      bucket.reported += 1;
    } else if (summarySpend === null && link.session.sessionId === null) {
      overall.reported += 1;
      bucket.reported += 1;
    } else {
      overall.missing += 1;
      bucket.missing += 1;
    }
  }

  return {
    ...overall,
    dispatched: dispatched.count > 0 ? dispatched : null,
    swarm: swarm.count > 0 ? swarm : null,
  };
}

/**
 * Walks all spawned descendants of `tabId` breadth-first across fleet-dispatch
 * and swarm edges (cycle-safe, deduplicated) and aggregates their spend.
 */
export function spawnedSpendForTab(
  state: BackendState | null,
  rpc: Readonly<Record<string, RpcTabState | undefined>>,
  tabId: string,
): SpawnedSpendSummary | null {
  if (state === null) return null;
  const directChildren = resolveSpawnedChildren(state);
  const initial = directChildren.get(tabId);
  if (initial === undefined || initial.length === 0) return null;

  const visited = new Set<string>([tabId]);
  const descendants: SpawnedChildLink[] = [];
  const queue: SpawnedChildLink[] = [...initial];
  for (let head = 0; head < queue.length; head += 1) {
    const link = queue[head]!;
    const childTabId = link.session.tabId;
    if (visited.has(childTabId)) continue;
    visited.add(childTabId);
    descendants.push(link);
    const nested = directChildren.get(childTabId);
    if (nested !== undefined) {
      for (const grand of nested) {
        if (!visited.has(grand.session.tabId)) queue.push(grand);
      }
    }
  }
  return aggregateSpawnedSpend(descendants, rpc);
}

/**
 * The one figure that answers "what has this session cost?": the whole-session
 * read when it covers this run's receipts, else the run's own receipts, else
 * spawned children alone. The first two include spawned children. `partial`
 * marks a lower bound (a child's spend is unknown). Null when nothing has been
 * reported.
 */
export function headlineSpend(
  stats: SessionStats | null,
  spend: SpendTotals | null,
  spawned: SpawnedSpendSummary | null,
): { cost: number; partial: boolean } | null {
  const partial = spawned !== null && spawned.missing > 0;
  const spawnedCost = spawned?.totals.cost ?? 0;
  if (spend !== null && (stats === null || sessionSpendTrustworthy(spend.cost, stats.cost))) {
    return { cost: spend.cost + spawnedCost, partial };
  }
  if (stats !== null) return { cost: stats.cost + spawnedCost, partial };
  return spawned !== null && spawned.reported > 0 ? { cost: spawnedCost, partial } : null;
}

function bucketFingerprint(bucket: SpendBucket | null): string {
  if (bucket === null) return "-";
  return `${bucket.count}:${bucket.reported}:${bucket.missing}:${bucket.totals.cost}`;
}

/** Primitive equality key for narrow Zustand selectors over spawned spend. */
export function spawnedSpendFingerprint(summary: SpawnedSpendSummary | null): string {
  if (summary === null) return "";
  const t = summary.totals;
  return `${summary.count}:${summary.reported}:${summary.missing}:${t.cost}:${t.input}:${t.output}:${t.reasoning}:${t.cacheRead}:${t.cacheWrite}:${t.totalTokens}:${t.premiumRequests}:${t.aiuNano}:${t.aiuUnknownCalls}:${t.requests}:${t.anthropicFast2xRequests ?? 0}|${bucketFingerprint(summary.dispatched)}|${bucketFingerprint(summary.swarm)}`;
}
