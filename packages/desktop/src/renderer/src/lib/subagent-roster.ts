import type { RpcTabState } from "../store/types";
import type { SubagentInfo } from "./rpc-types";

/** What omp-ui remembers of one subagent after omp drops it from the live list. */
export interface SubagentRun {
  firstSeenAtMs: number;
  /** Last status OMP reported; "settled" if it left the live list while running. */
  status: string;
}

export type AgentPhase = "running" | "failed" | "finished";

const RUNNING = new Set(["running", "active", "pending", "queued"]);
const FAILED = new Set(["failed", "error"]);

/** A user-killed agent (`cancelled`, `aborted`) reads as finished: nothing went wrong. */
export function agentPhase(status: string | undefined): AgentPhase {
  if (status === undefined) return "finished";
  return RUNNING.has(status) ? "running" : FAILED.has(status) ? "failed" : "finished";
}

/** Folds one live list into the remembered runs. Returns `prev` itself when nothing changed. */
export function noteSubagentRuns(
  prev: Record<string, SubagentRun>,
  live: readonly SubagentInfo[],
  nowMs: number,
): Record<string, SubagentRun> {
  let next = prev;
  const put = (id: string, run: SubagentRun): void => {
    if (next === prev) next = { ...prev };
    next[id] = run;
  };
  const liveIds = new Set<string>();
  for (const { id, status = "unknown" } of live) {
    liveIds.add(id);
    const known = prev[id];
    if (known?.status === status) continue;
    // A list requested before the agent ended still calls it running. Only a
    // new "started" frame revives a reported ending.
    if (known !== undefined && known.status !== "settled" && agentPhase(status) === "running" && agentPhase(known.status) !== "running") {
      continue;
    }
    put(id, { firstSeenAtMs: known?.firstSeenAtMs ?? nowMs, status });
  }
  for (const [id, run] of Object.entries(prev)) {
    if (!liveIds.has(id) && agentPhase(run.status) === "running") put(id, { ...run, status: "settled" });
  }
  return next;
}

/**
 * Records one lifecycle frame. omp drops an ended agent from the live list
 * before the next refresh can see its last status, so the list alone would
 * remember every failure as "settled".
 */
export function noteSubagentLifecycle(
  prev: Record<string, SubagentRun>,
  id: string,
  reported: string,
  nowMs: number,
): Record<string, SubagentRun> {
  const status = reported === "started" ? "running" : reported;
  if (prev[id]?.status === status) return prev;
  return { ...prev, [id]: { firstSeenAtMs: prev[id]?.firstSeenAtMs ?? nowMs, status } };
}

export interface RosterAgent {
  id: string;
  name: string;
  phase: AgentPhase;
  firstSeenAtMs: number | null;
}

/** Live agents plus ones known only from their buffers or runs. */
export function agentRoster(
  tab: Pick<RpcTabState, "subagents" | "subagentItems" | "subagentRuns">,
): RosterAgent[] {
  const roster = new Map<string, RosterAgent>();
  for (const agent of tab.subagents) {
    roster.set(agent.id, {
      id: agent.id,
      // `agent` is the type, which every agent of a fan-out shares.
      name: agent.name ?? agent.id,
      phase: agentPhase(agent.status),
      firstSeenAtMs: tab.subagentRuns[agent.id]?.firstSeenAtMs ?? null,
    });
  }
  for (const id of [...Object.keys(tab.subagentItems), ...Object.keys(tab.subagentRuns)]) {
    if (roster.has(id)) continue;
    const run = tab.subagentRuns[id];
    roster.set(id, { id, name: id, phase: agentPhase(run?.status), firstSeenAtMs: run?.firstSeenAtMs ?? null });
  }
  return [...roster.values()];
}
