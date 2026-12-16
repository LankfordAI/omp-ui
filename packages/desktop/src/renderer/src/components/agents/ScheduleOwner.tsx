import { useEffect, useState } from "react";
import type { AgentIntent, AgentItem, AgentPage, AgentSummary, Receipt } from "@omp-ui/core/agents/types";
import type { RoutinesState } from "@omp-ui/core/routine";
import type { BackendState, RemoteInstanceSummary } from "@omp-ui/core/types";
import { displayMessage } from "../../backend";
import { thinkingDisplayLabel } from "../../lib/thinking-labels";
import { useStore } from "../../store";
import { agentCommand, refOf } from "./actions";

export interface WorkProps { agent: AgentSummary; page: AgentPage }
export interface ItemProps extends WorkProps { item: AgentItem }
export interface ScheduleOwner {
  instanceId: string | null;
  state: RoutinesState | null | undefined;
  error: string | null | undefined;
}

export function scheduleHostId(host: BackendState | RemoteInstanceSummary | null) {
  if (!host?.persistentAgentsEnabled || host.agentsProtocol !== 1 || ("status" in host && host.status !== "joined")) return null;
  return host.agentFeatures?.hostId ?? null;
}

/** Instance ids address the Routine transport; they are not agent identities. */
export function useScheduleOwner(hostId: string) {
  const host = useStore(s => {
    if (!s.state?.persistentAgentsEnabled) return null;
    if (scheduleHostId(s.state) === hostId) return s.state;
    return s.state.remoteInstances.find(instance => scheduleHostId(instance) === hostId) ?? null;
  });
  const instanceId = host && "status" in host ? host.id : null;
  const state = useStore(s => !host ? null : instanceId === null ? s.routinesState : s.routinesByInstance[instanceId]);
  const error = useStore(s => instanceId !== null ? s.routinesLoadError[instanceId] : null);
  const refresh = useStore(s => s.refreshRoutines);
  const enabled = host?.routinesEnabled === true && state?.enabled !== false;
  const blocked = !host ? "Agent host unavailable" : host.agentFeatures?.isolation !== "verified"
    ? host.agentFeatures?.reason || "Agent execution unavailable" : null;
  return { host, state, enabled, blocked, error, refresh, instanceId };
}

export function useWorkCommand(agent: AgentSummary) {
  const submit = useStore(s => s.submitAgent);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(intent: Extract<AgentIntent, {kind: "manageSchedule" | "manageItem"}>, revision: number): Promise<Receipt | null> {
    setBusy(true);
    setError(null);
    try {
      const receipt = await submit(agentCommand(refOf(agent), intent, revision), agent.hostId);
      if (receipt.status === "accepted" || receipt.status === "duplicate") return receipt;
      setError(receipt.reason || (receipt.status === "conflict" ? "Work changed. Review the latest version." : "The owner blocked this request."));
    } catch (err) {
      setError(displayMessage(err));
    } finally {
      setBusy(false);
    }
    return null;
  }
  return { send, error, busy };
}

export function WorkLimits({ agent, page }: WorkProps) {
  const model = page.models.find(m => m.id === agent.modelId);
  const budget = agent.dailyMicroUsd > 0 ? `$${agent.dailyMicroUsd / 1_000_000}/day`
    : agent.dailyCalls && agent.dailyTokens ? `${agent.dailyCalls} calls and ${agent.dailyTokens} tokens/day, cost unknown`
    : "Automatic work blocked: set a daily allowance";
  const modelLabel = model ? (model.name ?? model.model) : (agent.modelId ? "Model unavailable" : "No model selected");
  const thinkingLabel = agent.thinkingLevel ? ` · ${thinkingDisplayLabel(agent.thinkingLevel)} thinking` : "";
  return (
    <p className="text-xs leading-relaxed text-ink-mid [overflow-wrap:anywhere]">
      {modelLabel}{thinkingLabel} · {agent.timeoutSeconds}s limit · {budget} ({agent.timeZone})
      {agent.state !== "active" && ` · Agent ${agent.state}`}
    </p>
  );
}

/** Refresh the owner alone, not whichever host the Routines gallery last showed. */
export function useOwnerRoutines(hostId: string) {
  const owner = useScheduleOwner(hostId);
  const { enabled, instanceId, refresh } = owner;
  useEffect(() => {
    if (enabled) void refresh(instanceId);
  }, [enabled, hostId, instanceId, refresh]);
  return owner;
}
