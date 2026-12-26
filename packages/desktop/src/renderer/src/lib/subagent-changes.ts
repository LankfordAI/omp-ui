// Spawned-agent edit accounting for the end-of-exchange receipt (issue #1653).
// A `task` card carries no diff of its own, so the receipt's "N files changed"
// counted only the tab's own transcript: a session that delegated its work
// reported a fraction of what it changed. When a spawn-bearing card settles
// (sync task) or one of its background jobs turns terminal (async), each
// child's transcript is read once with `get_subagent_messages`, reduced to
// change entries, and attributed to the exchange that owns the spawning card
// — no timestamp guessing: a child's lines land in the turn that asked for
// them. The lib imports the store only as types; callers pass the machinery.
import type { AsyncJobsSnapshot } from "@omp-ui/core/async-jobs";
import { arrField } from "./fields";
import { entryFromTool, type ExchangeChangeEntry } from "./exchange-changes";
import {
  historyToItems,
  type RenderItem,
  type TaskSpawnRow,
  type ToolItem,
} from "./transcript";
import type { GetState, StoreMachinery } from "../store/slices/shared";

/** Command responses nest their payload under `data` (mirrors store `respData`). */
function responsePayload(resp: unknown): unknown {
  return resp !== null &&
    typeof resp === "object" &&
    "data" in resp &&
    resp.data !== null &&
    typeof resp.data === "object"
    ? resp.data
    : resp;
}

/**
 * Agent-kind tools whose result details carry spawn rows (`details.results[]`/
 * `details.progress[].id`). `task` is verified on omp 19.4.9; the extras are
 * defensive and simply never match when absent — a missed spawn stays exactly
 * the old undercount rather than a wrong number.
 */
export const AGENT_SPAWN_TOOL_NAMES: ReadonlySet<string> = new Set([
  "task",
  "agents",
  "agent",
]);

export function isAgentSpawnTool(name: string): boolean {
  return AGENT_SPAWN_TOOL_NAMES.has(name.toLowerCase());
}

/** An agent-kind card whose spawn rows have been recorded on it. */
function isSpawnHost(
  item: RenderItem,
): item is ToolItem & { taskSpawns: TaskSpawnRow[] } {
  return item.kind === "tool" && item.taskSpawns !== undefined && isAgentSpawnTool(item.name);
}

/**
 * True while an async spawn's transcript may still grow: the published jobs
 * snapshot still lists the spawn's job as running (omp's task job carries the
 * subagent id in `agentId`, and a task-job `id` equals the spawn id), or no
 * snapshot exists yet while the tab's own turn is still active — the dispatch
 * settle race would read a still-growing transcript, and the cached-id rule
 * makes that partial count stick. Once a snapshot shows the job terminal — or
 * no longer lists it at all (finished rows evict on the bridge's recent cap;
 * a process reboot forgets them) — the transcript is as whole as it will get,
 * and the read lands. Idle with no snapshot ever published (a resumed
 * session's replayed spawn whose successor never arms the bridge) also reads:
 * the persisted child transcript file survives the reboot and cannot grow.
 */
function asyncJobUnsettled(
  jobs: AsyncJobsSnapshot | null,
  agentId: string,
  turnActive: boolean,
): boolean {
  if (jobs === null) return turnActive;
  if (!jobs.available) return false;
  for (const job of jobs.running)
    if ((job.agentId ?? job.id) === agentId && job.status === "running") return true;
  for (const job of jobs.recent)
    if ((job.agentId ?? job.id) === agentId && job.status === "running") return true;
  return false;
}

interface SpawnCacheRecord {
  /** Spawn ids whose transcript read settled (success or quiet failure). */
  ids: Set<string>;
  /** Entries per spawn id; empty for a child that changed nothing (or failed). */
  entries: Map<string, ExchangeChangeEntry[]>;
  /** Ids with a read in flight; never re-issued until settled. */
  pending: Set<string>;
}

// Module-level, keyed by tabId — deliberately NOT a WeakMap on the tab state:
// every patchRpc replaces that object, so an identity-keyed cache would lose
// its entries on the very next frame and re-issue reads. Cleared with the
// other per-tab state in disposeTabRuntime.
const spawnCaches = new Map<string, SpawnCacheRecord>();

/** Per-tab teardown hook, called from disposeTabRuntime. */
export function clearSpawnChanges(tabId: string): void {
  spawnCaches.delete(tabId);
}

/** Test seam: drop every tab's cache so suites stay isolated. */
export function resetSpawnChangesForTests(): void {
  spawnCaches.clear();
}

const EMPTY_SPAWN_MAP: ReadonlyMap<string, ExchangeChangeEntry[]> = new Map();

/** A child item's entries, tagged so the receipt can name its source. */
function entriesForChild(agentId: string, items: readonly RenderItem[]): ExchangeChangeEntry[] {
  const out: ExchangeChangeEntry[] = [];
  for (const item of items) {
    if (item.kind !== "tool") continue;
    for (const entry of entryFromTool(item)) {
      out.push(entry.spawnId === undefined ? { ...entry, spawnId: agentId } : entry);
    }
  }
  return out;
}

/**
 * The receipt-time merge: every agent-kind card's spawn ids folded into change
 * entries keyed by the host card's toolCallId. Exactly one source per id, so
 * switching views or subscription levels never doubles or drops a child's
 * lines: a completed read's cache wins (the full transcript — a live buffer
 * may be sparse under a `progress` subscription or truncated by the retained-
 * buffer cap), and the live `tab.subagentItems[id]` buffer carries any id not
 * read yet (a running child, or one whose read failed quietly). An empty cache
 * (failed read) keeps the buffer's rows. Before any read lands, the receipt
 * shows what streamed; when the read lands it settles on the full run —
 * append-only growth for a settled transcript.
 * Zero-allocation (shared empty map) when no agent-kind card carries readable
 * entries — the common non-delegating session pays nothing per stream commit.
 */
export function collectSpawnChanges(
  items: readonly RenderItem[],
  readBuffer: (agentId: string) => RenderItem[] | undefined,
  tabId?: string,
): ReadonlyMap<string, ExchangeChangeEntry[]> {
  if (!items.some(isSpawnHost)) return EMPTY_SPAWN_MAP;
  const record = tabId === undefined ? undefined : spawnCaches.get(tabId);
  const map = new Map<string, ExchangeChangeEntry[]>();
  for (const item of items) {
    if (!isSpawnHost(item)) continue;
    let entries: ExchangeChangeEntry[] | undefined;
    for (const spawn of item.taskSpawns) {
      const cached =
        record !== undefined && record.ids.has(spawn.id)
          ? record.entries.get(spawn.id)
          : undefined;
      const buffer = cached !== undefined && cached.length > 0 ? undefined : readBuffer(spawn.id);
      const childEntries =
        cached !== undefined && cached.length > 0
          ? cached
          : buffer !== undefined
            ? entriesForChild(spawn.id, buffer)
            : [];
      if (childEntries.length === 0) continue;
      (entries ??= []).push(...childEntries);
    }
    if (entries !== undefined) map.set(item.toolCallId, entries);
  }
  return map.size === 0 ? EMPTY_SPAWN_MAP : map;
}

/**
 * One quiet `get_subagent_messages` per uncached spawn id on this tab's
 * transcript; skips ids already cached or in flight, and async-dispatched
 * spawns whose job snapshot has not turned terminal yet (a running child's
 * partial transcript would undercount); touches each host card that gained
 * settled ids so the receipt memos re-run against a fresh items array. Never
 * rejects: a failed read (omp older than 17.1.8, an id the process forgot)
 * leaves today's main-only counts — the openSubagent degradation contract.
 * Returns true when anything changed.
 */
export async function ensureSpawnChanges(
  tabId: string,
  get: GetState,
  m: StoreMachinery,
): Promise<boolean> {
  if (get().state?.guestSession != null) return false;
  const tab = get().rpc[tabId];
  if (tab === undefined) return false;
  const items = m.effectiveItems(tabId);
  // "Live turn" by the receipt's own gate (issue #933's rule): while the
  // session is running, a still-unpublished snapshot is no evidence an async
  // child ended. `busy` deliberately stays out of it — at the agent_end frame
  // the prompt command can still be awaiting its ack, and a pending quiet
  // usage tick must not defer a settled child's read forever when the jobs
  // bridge never arms (a fresh async spawn with no snapshot is then read at
  // the turn boundary; the empty-transcript retry below covers the flush race).
  const turnActive = tab.status === "running";
  const record = spawnCaches.get(tabId);
  const needed = new Set<string>();
  for (const item of items) {
    if (!isSpawnHost(item)) continue;
    for (const spawn of item.taskSpawns) {
      if (record !== undefined && (record.ids.has(spawn.id) || record.pending.has(spawn.id)))
        continue;
      // Async spawns settle their card before any child work exists — a read
      // while the job still runs (or before any snapshot can prove it ended
      // during the live turn) undercounts and would stick, so it waits for
      // that evidence.
      if (item.taskAsync === true && asyncJobUnsettled(tab.asyncJobs, spawn.id, turnActive))
        continue;
      needed.add(spawn.id);
    }
  }
  if (needed.size === 0) return false;
  let own = record;
  if (own === undefined) {
    own = { ids: new Set(), entries: new Map(), pending: new Set() };
    spawnCaches.set(tabId, own);
  }
  for (const id of needed) own.pending.add(id);
  await Promise.all([...needed].map((id) => readChild(tabId, id, own, get)));
  // A tab disposed while a read was in flight must not write store state;
  // disposeTabRuntime already dropped this record with the other per-tab state.
  if (get().rpc[tabId] === undefined) return false;
  touchHostCards(tabId, m.effectiveItems(tabId), own, m);
  return true;
}

async function readChild(
  tabId: string,
  agentId: string,
  record: SpawnCacheRecord,
  get: GetState,
): Promise<void> {
  try {
    // Direct rpcCommand, never m.runCommand: a failure (omp older than
    // v17.1.8, or an id the process forgot across a respawn) degrades to the
    // main-only counts, not to a session-level failure panel — the exact
    // contract openSubagent's backfill runs on.
    const resp = await get().rpcCommand(
      tabId,
      { type: "get_subagent_messages", subagentId: agentId },
      { quiet: true },
    );
    const messages = arrField(responsePayload(resp), "messages");
    // An empty transcript answers nothing about a run that has not flushed its
    // first message yet (the async dispatch settles its card mid-registration,
    // verified on omp 19.4.9): settling it would cache zero and the undercount
    // would stick forever. Leave it uncached — the next trigger retries, and
    // a read after the flush lands the full run.
    if (messages.length === 0) return;
    record.entries.set(agentId, entriesForChild(agentId, historyToItems(messages)));
    record.ids.add(agentId);
  } catch {
    // A failed read stays main-only for this id; no notice, no panel. Record
    // it as settled so a persistently-unknown id (a spawn from a previous
    // process lifetime) never re-fans out per frame.
    record.entries.set(agentId, []);
    record.ids.add(agentId);
  } finally {
    record.pending.delete(agentId);
  }
}

/** Maps only the touched agent-kind items to a fresh taskSpawns array;
 *  unchanged items return by identity so patchItems no-ops when nothing is
 *  new. The fresh array reference plus transcriptRevision bump is what
 *  re-runs the receipt memos. Re-reads the live items, so cards that grew
 *  spawn ids mid-read are covered too. */
function touchHostCards(
  tabId: string,
  items: readonly RenderItem[],
  record: SpawnCacheRecord,
  m: StoreMachinery,
): void {
  const touchedIds = new Set<string>();
  for (const item of items)
    if (isSpawnHost(item) && item.taskSpawns.some((spawn) => record.ids.has(spawn.id)))
      touchedIds.add(item.toolCallId);
  if (touchedIds.size === 0) return;
  m.patchItems(tabId, (item) =>
    isSpawnHost(item) && touchedIds.has(item.toolCallId)
      ? { ...item, taskSpawns: [...item.taskSpawns] }
      : item,
  );
}
