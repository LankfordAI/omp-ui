import { useEffect, useMemo, useReducer } from "react";
import type { AgentDecision, AgentItem, AgentSummary } from "@omp-ui/core/agents/types";
import { useStore, type UiStore } from "../store";

/** Only this workspace chooses a primary, even when it lives on a joined host. */
export function primaryAgent(s: UiStore): AgentSummary | null {
  const local = s.state?.agentFeatures?.hostId;
  if (!s.state?.persistentAgentsEnabled || !local) return null;
  const ref = s.agentsByHost[local]?.primary;
  if (!ref) return null;
  return s.agentsByHost[ref.hostId]?.agents.find((a) => a.agentId === ref.agentId && a.state !== "archived") ?? null;
}

export type AgentAttention =
  | { hostId: string; decision: AgentDecision }
  | { hostId: string; failure: AgentItem; owner: string };

/** Host records, not session unread marks. Navigation and sidebar filters never consume them. */
export function useAgentAttention(): AgentAttention[] {
  const pages = useStore((s) => s.state?.persistentAgentsEnabled ? s.agentsByHost : null);
  const [tick, expire] = useReducer((n: number) => n + 1, 0);
  const { entries, next } = useMemo(() => {
    const entries: AgentAttention[] = [];
    let next = Infinity;
    if (!pages) return { entries, next };
    const now = Date.now();
    for (const hostId in pages) {
      const page = pages[hostId]!;
      for (const decision of page.decisions) {
        if (decision.verdict !== null || decision.expiresAt <= now) continue;
        entries.push({ hostId, decision });
        next = Math.min(next, decision.expiresAt);
      }
      for (const failure of page.items) {
        if (!failure.urgent || (failure.state !== "blocked" && failure.state !== "unknown")) continue;
        const owner = page.agents.find((agent) => agent.agentId === failure.agentId)?.name ?? failure.agentId;
        entries.push({ hostId, failure, owner });
      }
    }
    return { entries, next };
  }, [pages, tick]);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(expire, Math.min(2_147_483_647, Math.max(0, next - Date.now())));
    return () => window.clearTimeout(timer);
  }, [next, tick]);
  return entries;
}
