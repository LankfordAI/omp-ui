import type { BackendState, SessionSummary, SwarmSummary } from "@omp-ui/core/types";
import type { RpcTabState, UiStore } from "../store/types";
import { findRecord } from "../store/slices/view";
import { runningJobCount } from "./async-jobs";
import { pendingPlanCount } from "./proposed-plans";
import { findSwarmSummary } from "./sidebar-sessions";
import { agentPhase } from "./subagent-roster";

/** The session card's counts: flat numbers, so `useShallow` can compare them. */
export interface SessionCardCounts {
  todosDone: number;
  todosTotal: number;
  agentsRunning: number;
  jobsRunning: number;
  plansPending: number;
  swarmWaiting: number;
  /** Answered side question topics: what the user can read back. */
  sideQuestions: number;
  /** Things waiting on the user: the title bar button's number. */
  waiting: number;
}

/** Approvals waiting in an open swarm, plus one while it is paused. */
function swarmWaitingCount(summary: SwarmSummary | null): number {
  if (summary === null || summary.status === "closed") return 0;
  return summary.pendingApprovalTabIds.length + (summary.status === "paused" ? 1 : 0);
}

export function sessionCardCounts(
  runtime: RpcTabState | undefined,
  record: SessionSummary | undefined,
  state: BackendState | null,
): SessionCardCounts {
  let todosDone = 0;
  let todosTotal = 0;
  for (const phase of runtime?.todos ?? []) {
    for (const task of phase.tasks ?? []) {
      todosTotal += 1;
      if (task.status === "completed") todosDone += 1;
    }
  }
  const subagents = runtime?.subagents ?? [];
  const plansPending = pendingPlanCount(record, runtime?.planReview?.request.planFilePath);
  const swarmWaiting = swarmWaitingCount(
    record?.swarm == null ? null : (findSwarmSummary(state, record.swarm.swarmId) ?? null),
  );
  return {
    todosDone,
    todosTotal,
    agentsRunning: subagents.filter((agent) => agentPhase(agent.status) === "running").length,
    jobsRunning: runningJobCount(runtime?.asyncJobs ?? null, subagents),
    plansPending,
    swarmWaiting,
    sideQuestions: (runtime?.sideQuestions?.topics ?? []).filter((topic) => topic.status === "complete").length,
    waiting: plansPending + swarmWaiting,
  };
}

/** The counts for one tab, as a store selector body. */
export function selectSessionCardCounts(s: Pick<UiStore, "rpc" | "state">, tabId: string): SessionCardCounts {
  return sessionCardCounts(s.rpc[tabId], findRecord(s.state, tabId), s.state);
}
