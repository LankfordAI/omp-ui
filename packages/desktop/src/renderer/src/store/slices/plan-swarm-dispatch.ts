// The swarm start both plan-implementation dispatch paths share (the "Run as
// swarm" switch): registers swarm coordinator host tools, creates the durable
// board with a compact brief (#1), and delivers the full plan kickoff context
// via SwarmManager.start().
import type { PlanImplementationSource, SwarmStartOptions } from "@omp-ui/core/types";
import { planSwarmBrief, type PlanExecutionOptions } from "../../lib/plan-concerns";
import { noticeItem } from "../../lib/transcript";
import type { GetState, StoreMachinery } from "./shared";

export async function startPlanSwarm(
  get: GetState,
  m: StoreMachinery,
  tabId: string,
  source: Pick<PlanImplementationSource, "planTitle" | "planFilePath">,
  kickoffContext: string,
  options?: Pick<
    PlanExecutionOptions,
    "destination" | "swarmUseRoleModel" | "swarmSpendCapUsd" | "swarmRoleModels"
  >,
): Promise<boolean> {
  const brief = planSwarmBrief(source, options?.destination);
  const hasRoleModels =
    options?.swarmRoleModels !== undefined &&
    Object.values(options.swarmRoleModels).some((v) => v != null);
  const startOpts: SwarmStartOptions = {
    title: source.planTitle,
    kickoffContext,
    preserveSessionModel: options?.swarmUseRoleModel !== true,
    ...(options?.swarmSpendCapUsd !== undefined ? { spendCapUsd: options.swarmSpendCapUsd } : {}),
    ...(hasRoleModels ? { roleModels: options.swarmRoleModels } : {}),
  };
  const summary = await get().startSwarm(tabId, brief, startOpts);
  if (summary === null) {
    m.appendItem(
      tabId,
      noticeItem(
        "plan approved, but swarm could not start — check the error notice or start /swarm manually",
        "warn",
      ),
    );
    return false;
  }
  return true;
}
