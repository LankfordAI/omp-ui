import type { AgentPage, AgentQuery, AgentRef, Command, Receipt } from "@omp-ui/core/agents/types";
import type { BackendState } from "@omp-ui/core/types";
import { backendFor, displayMessage } from "../../backend";
import type { GetState, SetState } from "./shared";
import { bumpNavigationGeneration } from "./view";

export interface AgentsViewState {
  page: "briefing" | "queue" | "team";
  ref: AgentRef | null;
  itemId: string | null;
  threadId: string | null;
}
export interface AgentsSlice {
  agentsView: AgentsViewState | null;
  agentsPage: AgentPage | null;
  agentsByHost: Record<string, AgentPage>;
  agentsHostId: string | null;
  agentsLastSeen: Record<string, number>;
  agentsError: string | null;
  agentsLoading: boolean;
  openAgents(view?: Partial<AgentsViewState>, hostId?: string): void;
  closeAgents(): void;
  syncAgents(): void;
  invalidateAgents(id: string, seq: number, joined: boolean): void;
  refreshAgents(hostId?: string): Promise<void>;
  loadEarlierAgentMessages(): Promise<void>;
  submitAgent(command: Command, hostId?: string): Promise<Receipt>;
  clearAgents(): void;
}

function routes(state: BackendState | null) {
  const map = new Map<string, string | null>();
  if (!state?.persistentAgentsEnabled) return map;
  if (state.agentsProtocol === 1 && state.agentFeatures) map.set(state.agentFeatures.hostId, null);
  for (const instance of state.remoteInstances) {
    if (instance.status !== "joined" || instance.agentsProtocol !== 1 || !instance.persistentAgentsEnabled) continue;
    const id = instance.agentFeatures?.hostId;
    if (id && !map.has(id)) map.set(id, instance.id);
  }
  return map;
}

export function createAgentsSlice(set: SetState, get: GetState): AgentsSlice {
  let known = new Map<string, string | null>();
  const generation = new Map<string, symbol>();
  const floor = new Map<string, number>();
  const selected = (id: string) => get().agentsHostId === id;
  const reset = { agentsPage: null, agentsView: null, agentsHostId: null, agentsError: null, agentsLoading: false };
  function remove(id: string) {
    generation.delete(id);
    floor.delete(id);
    const byHost = { ...get().agentsByHost };
    delete byHost[id];
    set({ agentsByHost: byHost, ...(selected(id) ? { agentsPage: null, agentsError: "Host offline", agentsLoading: false } : {}) });
  }
  return {
    ...reset, agentsByHost: {}, agentsLastSeen: {},
    syncAgents() {
      const state = get().state;
      if (!state?.persistentAgentsEnabled) {
        if (known.size || get().agentsView) get().clearAgents();
        return;
      }
      const next = routes(state);
      for (const [id, instance] of known) if (next.get(id) !== instance) remove(id);
      const previous = known;
      known = next;
      for (const [id, instance] of next) if (previous.get(id) !== instance) void get().refreshAgents(id);
      if (state.agentsProtocol === 1 && new URLSearchParams(location.search).get("agents") === "queue") {
        const url = new URL(location.href);
        url.searchParams.delete("agents");
        history.replaceState(history.state, "", url);
        get().openAgents({ page: "queue" });
      }
    },
    clearAgents() {
      generation.clear(); floor.clear(); known.clear();
      set({ ...reset, agentsByHost: {}, agentsLastSeen: {} });
    },
    invalidateAgents(id, seq, joined) {
      const host = joined ? [...known].find(([, instance]) => instance === id)?.[0] : id;
      if (!host || !known.has(host) || (!joined && known.get(host) !== null) || !Number.isSafeInteger(seq)) return;
      const last = get().agentsByHost[host]?.seq ?? -1;
      if (seq <= last) return;
      floor.set(host, Math.max(seq, floor.get(host) ?? 0));
      void get().refreshAgents(host);
    },
    openAgents(view, hostId) {
      const s = get();
      const local = s.state?.agentFeatures?.hostId;
      if (!s.state?.persistentAgentsEnabled || !local) return;
      if (s.routinesOpen && s.routineEditorDirty) {
        set({ pendingRoutineDiscard: { kind: "agents", view, hostId } });
        return;
      }
      const primary = s.agentsByHost[local]?.primary;
      const page = view?.page ?? (primary ? "briefing" : "queue");
      const ref = view?.ref ?? (page === "briefing" ? primary ?? null : null);
      const id = ref?.hostId ?? hostId ?? local;
      const next = { page, ref, itemId: view?.itemId ?? null, threadId: view?.threadId ?? null };
      if (s.lab) s.closeLab();
      bumpNavigationGeneration();
      set({ agentsView: next, agentsHostId: id, agentsPage: s.agentsByHost[id] ?? null, agentsError: null,
        artifacts: null, stats: null, fleet: null, fleetTerminal: null, compactSurface: null,
        customizationsOpen: false, routinesOpen: false, routineFocusId: null });
      void get().refreshAgents(id);
    },
    closeAgents() {
      bumpNavigationGeneration();
      set(reset);
    },
    async refreshAgents(hostId) {
      const s = get();
      const local = s.state?.agentFeatures?.hostId;
      const id = hostId ?? s.agentsHostId ?? local;
      if (!id || !local) return;
      const instance = routes(s.state).get(id);
      if (instance === undefined) { remove(id); return; }
      const ticket = Symbol();
      generation.set(id, ticket);
      const view = selected(id) ? s.agentsView : null;
      const ref = view?.ref;
      const current = () => generation.get(id) === ticket && routes(get().state).get(id) === instance;
      if (selected(id)) set({ agentsLoading: true });
      const fetchPage = async (q: AgentQuery) => {
        const api = backendFor(instance);
        const first = await api.getAgents(q);
        if (q.page === "thread" || q.page === "activity" || q.page === "memory") return first;
        while (first.next !== null && current()) {
          const cursor = first.next;
          const next = await api.getAgents({ ...q, cursor });
          if (next.seq !== first.seq || next.hostId !== id || (next.next !== null && next.next <= cursor)) {
            throw new Error("Agent data changed. Refresh to see current work.");
          }
          if (!q.ref) first.agents.push(...next.agents);
          first.items.push(...next.items);
          first.decisions.push(...next.decisions);
          first.schedules.push(...next.schedules);
          first.grants.push(...next.grants);
          first.threads.push(...next.threads);
          first.bindings.push(...next.bindings);
          first.next = next.next;
        }
        return first;
      };
      try {
        const [base, detail, memory, thread, activity] = await Promise.all([
          fetchPage({ page: "briefing" }),
          ref && fetchPage({ page: "agent", ref }),
          ref && fetchPage({ page: "memory", ref }),
          ref && fetchPage({ page: "thread", ref, ...(view?.threadId ? { threadId: view.threadId } : {}) }),
          ref && view?.page === "team" ? fetchPage({ page: "activity", ref }) : null,
        ]);
        if (!current()) return;
        const parts = [base, detail, memory, thread, activity].filter((v): v is AgentPage => !!v);
        if (parts.some((p) => p.hostId !== id || p.seq !== base.seq) || base.seq < (floor.get(id) ?? 0)) {
          throw new Error("Agent data changed. Refresh to see current work.");
        }
        floor.set(id, base.seq);
        const byHost = { ...get().agentsByHost, [id]: base };
        const page: AgentPage = { ...base, primary: byHost[local]?.primary ?? null, primaryRevision: byHost[local]?.primaryRevision ?? 0,
          ...(detail && memory && thread ? {
            agents: [...base.agents.filter((a) => a.agentId !== ref?.agentId), ...detail.agents],
            grants: detail.grants, bindings: detail.bindings, resources: detail.resources, threads: detail.threads,
            workers: detail.workers,
            ...(activity ? { items: detail.items, schedules: detail.schedules, decisions: detail.decisions, activity: activity.activity } : {}),
            messages: thread.messages, next: thread.next, knowledge: memory.knowledge, versions: memory.versions,
          } : {}) };
        const focused = selected(id) && get().agentsView === view;
        const active = get().agentsPage;
        set({ agentsByHost: byHost, agentsLastSeen: { ...get().agentsLastSeen, [id]: Date.now() },
          ...(focused ? { agentsPage: page, agentsError: null, agentsLoading: false } :
            id === local && active ? { agentsPage: { ...active, primary: base.primary, primaryRevision: base.primaryRevision } } : {}) });
      } catch (error) {
        if (!current()) return;
        remove(id);
        if (selected(id)) set({ agentsError: displayMessage(error) });
      }
    },
    async loadEarlierAgentMessages() {
      const { agentsView: view, agentsPage: page, state } = get();
      const ref = view?.ref;
      if (!page?.next || !ref) return;
      const instance = routes(state).get(ref.hostId);
      if (instance === undefined) return;
      const earlier = await backendFor(instance).getAgents({ page: "thread", ref, cursor: page.next,
        ...(view.threadId ? { threadId: view.threadId } : {}) });
      if (get().agentsPage !== page || get().agentsView !== view || earlier.seq !== page.seq || earlier.hostId !== ref.hostId) return;
      set({ agentsPage: { ...page, messages: [...earlier.messages, ...page.messages], next: earlier.next } });
    },
    async submitAgent(command, hostId) {
      const state = get().state;
      const id = command.target?.hostId ?? hostId ?? state?.agentFeatures?.hostId;
      if (!id || (hostId && hostId !== id)) throw new Error("Agent host unavailable");
      const instance = routes(state).get(id);
      if (instance === undefined) throw new Error("Agent host unavailable");
      const receipt = await backendFor(instance).commandAgent(command);
      if (routes(get().state).get(id) !== instance) throw new Error("Agent host disconnected");
      await get().refreshAgents(id);
      return receipt;
    },
  };
}
