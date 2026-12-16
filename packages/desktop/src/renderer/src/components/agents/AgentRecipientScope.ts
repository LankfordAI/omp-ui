import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { Accent, AgentRef, Mark } from "@omp-ui/core/agents/types";
import { defaultMarkForAgent } from "@omp-ui/core/agents/templates";
import { findInstance, findOwner, useStore, type UiStore } from "../../store";
import { refOf } from "./actions";

/** A session UUID can only be resolved by its own registry. Never substitute
 * the tab ID, a fork's parent, or a similarly named agent on another host. */
function origin(state: UiStore, tabId: string) {
  if (!state.state?.persistentAgentsEnabled) return null;
  const owner = findOwner(state.state, tabId);
  const rpc = state.rpc[tabId];
  if (!owner || owner.record.private !== false || owner.record.live !== "live" || !rpc || rpc.commandAdmissionBlocked) return null;
  const { instanceId, record: { sessionId } } = owner;
  if (!sessionId || !/^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(sessionId) ||
      (rpc.session.sessionId !== null && rpc.session.sessionId !== sessionId)) return null;
  const remote = instanceId === null ? null : findInstance(state.state, instanceId);
  if (instanceId !== null && remote?.status !== "joined") return null;
  const host = remote ?? state.state;
  if (!host?.persistentAgentsEnabled || host.agentsProtocol !== 1 || host.agentFeatures?.isolation !== "verified") return null;
  const { hostId } = host.agentFeatures;
  // submitAgent resolves by host, not instance. Reject a second route claiming
  // the same identity rather than sending a session UUID to a different owner.
  if (remote && (hostId === state.state.agentFeatures?.hostId || state.state.remoteInstances.some(other =>
    other.id !== instanceId && other.status === "joined" && other.agentFeatures?.hostId === hostId))) return null;
  const page = state.agentsByHost[hostId];
  if (!page || page.hostId !== hostId) return null;
  return { tabId, instanceId, sessionId, page, machine: remote?.nickname ?? "This computer" };
}

export interface AgentAddress {
  tabId: string;
  instanceId: string | null;
  sessionId: string;
  ref: AgentRef;
  revision: number;
  epoch: number;
  homeId: string;
  name: string;
  detail: string;
  mark?: Mark;
  accent?: Accent;
  imageDigest?: string | null;
}

const EMPTY: readonly AgentAddress[] = [];

export function useAgentAddresses(tabId: string, open: boolean): readonly AgentAddress[] {
  const source = useStore(useShallow(state => open ? origin(state, tabId) : null));
  return useMemo(() => {
    if (!source) return EMPTY;
    const { page, machine, sessionId, instanceId } = source;
    const agents = page.agents.filter(agent => agent.hostId === page.hostId && agent.state === "active");
    const suffixes = new Set<string>();
    let width = 8;
    for (const agent of agents) {
      const suffix = agent.agentId.slice(-width);
      if (suffixes.has(suffix)) { width = 36; break; }
      suffixes.add(suffix);
    }
    return agents.map(agent => {
      const prof = page.profiles?.find((p) => p.agentId === agent.agentId);
      const fallback = defaultMarkForAgent(agent.agentId, agent.name);
      return {
        tabId, sessionId, instanceId, ref: refOf(agent), homeId: agent.homeId,
        epoch: agent.epoch, revision: agent.revision, name: agent.name,
        detail: `${agent.agentId.slice(-width)} · ${machine}`,
        mark: prof?.mark ?? fallback.mark,
        accent: prof?.accent ?? fallback.accent,
        imageDigest: prof?.imageDigest ?? null,
      };
    });
  }, [source, tabId]);
}

/** Recheck on dispatch and on delivery, not just when rendering a row. */
export function currentAgent(state: UiStore, address: AgentAddress) {
  const source = origin(state, address.tabId);
  if (!source || source.sessionId !== address.sessionId || source.instanceId !== address.instanceId ||
      source.page.hostId !== address.ref.hostId) return null;
  const agent = source.page.agents.find(a => a.agentId === address.ref.agentId && a.hostId === address.ref.hostId);
  if (!agent || agent.state !== "active" || agent.epoch !== address.epoch || agent.homeId !== address.homeId) return null;
  return { agent, seq: source.page.seq };
}
