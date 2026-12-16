import type { AgentIntent, AgentRef, Command } from "@omp-ui/core/agents/types";
import { randomUuid } from "../../lib/random-id";

/** Never spread a whole roster row (settings and revision included) onto the wire. */
export function refOf({ hostId, agentId }: AgentRef): AgentRef {
  return { hostId, agentId };
}

export function agentCommand(target: AgentRef | null, intent: AgentIntent, expectedRevision: number): Command {
  return { requestId: randomUuid(), target: target && refOf(target), intent, expectedRevision };
}
