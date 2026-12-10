import type { SessionSummary, SwarmSummary } from "@omp-ui/core/types";
import { runningJobCount } from "./async-jobs";
import type { RailTab } from "./panel-layout";
import { pendingPlanCount } from "./proposed-plans";
import type { RpcTabState } from "../store/types";

export function inspectorBadges(
  runtime: RpcTabState | undefined,
  record: SessionSummary | undefined,
  swarmSummary?: SwarmSummary | null,
): Record<RailTab, number> {
  let openTodos = 0;
  for (const phase of runtime?.todos ?? []) {
    for (const task of phase.tasks ?? []) if (task.status !== "completed") openTodos += 1;
  }
  const swarmBadge =
    swarmSummary != null && swarmSummary.status !== "closed"
      ? swarmSummary.pendingApprovalTabIds.length + (swarmSummary.status === "paused" ? 1 : 0)
      : 0;
  return {
    todos: openTodos,
    agents: runtime?.subagents.length ?? 0,
    session: 0,
    plans: pendingPlanCount(record, runtime?.planReview?.request.planFilePath),
    jobs: runningJobCount(runtime?.asyncJobs ?? null, runtime?.subagents ?? []),
    swarm: swarmBadge,
    diffs: 0,
    // Answered topics: what the user can read back.
    btw: (runtime?.sideQuestions?.topics ?? []).filter((topic) => topic.status === "complete").length,
  };
}

/** The aggregate the compact nav's inspector button shows while the sheet is closed. */
export function inspectorBadgeTotal(
  runtime: RpcTabState | undefined,
  record: SessionSummary | undefined,
  swarmSummary?: SwarmSummary | null,
): number {
  const badges = inspectorBadges(runtime, record, swarmSummary);
  return badges.todos + badges.agents + badges.jobs + badges.plans + badges.swarm;
}
