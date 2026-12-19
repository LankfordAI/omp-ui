import type { AgentPage, AgentQuery, AgentRef, Command, Receipt } from "@omp-ui/core/agents/types";
import type { AgentProposalDraft } from "@omp-ui/core/agents/agent-tool-args";
import type { BackendState } from "@omp-ui/core/types";
import { backend, backendFor, displayMessage } from "../../backend";
import type { GetState, SetState } from "./shared";
import { bumpNavigationGeneration } from "./view";

export interface AgentsReturnTo {
  tabId?: string | null;
  page?: AgentsViewState["page"];
  ref?: AgentRef | null;
}

export interface AgentsViewState {
  page: "briefing" | "queue" | "team" | "catalog" | "create";
  ref: AgentRef | null;
  itemId: string | null;
  threadId: string | null;
  panel?: "overview" | "connections" | "memory" | "skills" | "files" | "settings" | null;
  templateId?: string | null;
  installId?: string | null;
  createMode?: "scratch" | "learn" | "import" | "promote" | null;
  promoteSessionId?: string | null;
  workerId?: string | null;
  returnTo?: AgentsReturnTo | null;
  /** A staged `omp-ui_agents_propose_create` draft prefilling the create form. */
  proposalDraft?: AgentProposalDraft | null;
  /** The tab that staged `proposalDraft`, so cancel drops the right main registry entry even after a tab switch. */
  proposalTabId?: string | null;
}
export interface AgentsSlice {
  agentsView: AgentsViewState | null;
  agentsPage: AgentPage | null;
  agentsByHost: Record<string, AgentPage>;
  agentsHostId: string | null;
  agentsLastSeen: Record<string, number>;
  agentsError: string | null;
  agentsLoading: boolean;
  /** Proposals staged for background tabs, surfaced as soon as that tab becomes active. */
  pendingAgentProposals: Record<string, AgentProposalDraft>;
  openAgents(view?: Partial<AgentsViewState>, hostId?: string): void;
  closeAgents(): void;
  syncAgents(): void;
  invalidateAgents(id: string, seq: number, joined: boolean): void;
  refreshAgents(hostId?: string): Promise<void>;
  fetchAgentPage(hostId: string, q: AgentQuery): Promise<AgentPage>;
  loadEarlierAgentMessages(): Promise<void>;
  submitAgent(command: Command, hostId?: string): Promise<Receipt>;
  clearAgents(): void;
  /** Main staged a create proposal for the given tab (the `agents:proposal` event). */
  stageAgentProposal(tabId: string, draft: AgentProposalDraft): void;
  /** If `tabId` has a queued background proposal, pop it and open the prefilled create form. */
  surfacePendingAgentProposal(tabId: string): void;
  /** The dialog finished or was cancelled: clear the local copy and tell main to drop its registry entry. */
  consumeAgentProposal(tabId: string): void;
}

/** Only a positive route can authorize a request. Cached rosters and last-seen
 * owners are useful for reporting missing hosts, never for choosing a backend. */
/** Only a positive, unambiguous route can authorize a request. Duplicate remote
 * instances claiming the same hostId are both rejected rather than silently
 * picking whichever came first. */
export function agentRoutes(state: BackendState | null) {
  const map = new Map<string, string | null>();
  const local = state?.agentFeatures?.hostId;
  if (!state?.persistentAgentsEnabled || !local) return map;
  if (state.agentsProtocol === 1) map.set(local, null);
  const ambiguous = new Set<string>();
  for (const instance of state.remoteInstances) {
    if (instance.status !== "joined" || instance.agentsProtocol !== 1 || !instance.persistentAgentsEnabled) continue;
    const id = instance.agentFeatures?.hostId;
    if (!id || !instance.id || id === local) continue;
    if (ambiguous.has(id)) continue;
    if (map.has(id)) {
      map.delete(id);
      ambiguous.add(id);
      continue;
    }
    map.set(id, instance.id);
  }
  return map;
}

export function hostHasWorkspaceV1(state: BackendState | null, hostId: string | null | undefined): boolean {
  if (!state?.persistentAgentsEnabled || !hostId) return false;
  if (state.agentFeatures?.hostId === hostId) return state.agentFeatures.workspaceVersion === 1;
  const route = agentRoutes(state).get(hostId);
  if (route === undefined || route === null) return false;
  const remote = state.remoteInstances.find((r) => r.id === route);
  return remote?.agentFeatures?.workspaceVersion === 1;
}

export function createAgentsSlice(set: SetState, get: GetState): AgentsSlice {
  let known = new Map<string, string | null>();
  const generation = new Map<string, symbol>();
  // Unlike read generations, an owner connection survives refreshes (including
  // the invalidation emitted by the command itself), but not a reconnect.
  const connections = new Map<string, symbol>();
  const floor = new Map<string, number>();
  const selected = (id: string) => get().agentsHostId === id;
  const reset = { agentsPage: null, agentsView: null, agentsHostId: null, agentsError: null, agentsLoading: false };
  let coldLandingConsumed = false;
  function remove(id: string) {
    generation.delete(id);
    floor.delete(id);
    const byHost = { ...get().agentsByHost };
    delete byHost[id];
    set({ agentsByHost: byHost, ...(selected(id) ? { agentsPage: null, agentsError: "Host offline", agentsLoading: false } : {}) });
    get().clearHostParticipation?.(id);
  }
  return {
    ...reset, agentsByHost: {}, agentsLastSeen: {}, pendingAgentProposals: {},
    syncAgents() {
      const state = get().state;
      if (!state?.persistentAgentsEnabled) {
        if (known.size || generation.size || connections.size || get().agentsView || Object.keys(get().agentsLastSeen).length || Object.keys(get().pendingAgentProposals).length) get().clearAgents();
        return;
      }
      const next = agentRoutes(state);
      for (const [id, instance] of known) {
        if (next.get(id) === instance) continue;
        connections.delete(id);
        // Even an owner lost during its first read belongs in the stop report.
        if (!get().agentsLastSeen[id]) set({ agentsLastSeen: { ...get().agentsLastSeen, [id]: Date.now() } });
        remove(id);
      }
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
      generation.clear(); connections.clear(); floor.clear(); known.clear();
      set({ ...reset, agentsByHost: {}, agentsLastSeen: {}, pendingAgentProposals: {} });
      get().clearAgentParticipation?.();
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
      const workspace = s.agentsByHost[local];
      const primary = workspace?.primary;
      const requestedPage = view?.page ?? (primary ? "briefing" : "queue");
      const ref = view?.ref ?? (requestedPage === "briefing" ? primary ?? null : null);
      const id = ref?.hostId ?? hostId ?? local;
      const v1 = hostHasWorkspaceV1(s.state, id);
      const page: AgentsViewState["page"] =
        !v1 && (requestedPage === "catalog" || requestedPage === "create") ? "team" : requestedPage;
      const next: AgentsViewState = {
        page,
        ref,
        itemId: view?.itemId ?? null,
        threadId: view?.threadId ?? null,
        panel: view?.panel ?? null,
        templateId: view?.templateId ?? null,
        installId: view?.installId ?? null,
        createMode: view?.createMode ?? null,
        promoteSessionId: view?.promoteSessionId ?? null,
        workerId: view?.workerId ?? null,
        proposalDraft: view?.proposalDraft ?? null,
        proposalTabId: view?.proposalTabId ?? null,
        returnTo: view?.returnTo ?? (s.agentsView === null && s.activeTabId ? { tabId: s.activeTabId } : s.agentsView?.returnTo ?? null),
      };
      if (s.lab) s.closeLab();
      bumpNavigationGeneration();
      const base = s.agentsByHost[id];
      const agentsPage = base && id !== local
        ? { ...base, primary: primary ?? null, primaryRevision: workspace?.primaryRevision ?? 0 } : base ?? null;
      set({ agentsView: next, agentsHostId: id, agentsPage, agentsError: null,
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
      const instance = agentRoutes(s.state).get(id);
      if (instance === undefined) { connections.delete(id); remove(id); return; }
      const ticket = Symbol();
      generation.set(id, ticket);
      const view = selected(id) ? s.agentsView : null;
      const ref = view?.ref;
      const current = () => generation.get(id) === ticket && agentRoutes(get().state).get(id) === instance;
      if (selected(id)) set({ agentsLoading: true });
      type BasePageQuery = {
        page: "briefing" | "agent" | "memory" | "thread" | "activity";
        ref?: AgentRef;
        threadId?: string;
        itemId?: string;
        cursor?: number;
        limit?: number;
      };
      const fetchPage = async (q: BasePageQuery) => {
        const api = backendFor(instance);
        const first = await api.getAgents(q);
        if (q.page === "thread" || q.page === "activity") return first;
        const validate = (part: AgentPage, cursor: number) => {
          if (part.hostId !== id || part.seq !== first.seq || (part.next !== null && (!Number.isSafeInteger(part.next) || part.next <= cursor)) ||
              (q.page === "memory" && (part.knowledge.some(k => k.agentId !== q.ref?.agentId) || part.versions.some(k => k.agentId !== q.ref?.agentId)))) {
            throw new Error("Agent data changed. Refresh to see current work.");
          }
        };
        validate(first, 0);
        while (first.next !== null && current()) {
          const cursor = first.next;
          const next = await api.getAgents({ ...q, cursor });
          if (!current()) return first;
          validate(next, cursor);
          if (q.page === "memory") {
            // One composite offset advances both lists, even after one runs out.
            first.knowledge.push(...next.knowledge);
            first.versions.push(...next.versions);
          } else {
            if (!q.ref) first.agents.push(...next.agents);
            first.items.push(...next.items);
            first.decisions.push(...next.decisions);
            first.schedules.push(...next.schedules);
            first.grants.push(...next.grants);
            first.threads.push(...next.threads);
            first.bindings.push(...next.bindings);
          }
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
            workers: detail.workers, failedBindings: detail.failedBindings, handoffs: detail.handoffs,
            ...(activity ? { items: detail.items, schedules: detail.schedules, decisions: detail.decisions, activity: activity.activity } : {}),
            messages: thread.messages, next: thread.next, knowledge: memory.knowledge, versions: memory.versions,
          } : {}) };
        const focused = selected(id) && get().agentsView === view;
        const active = get().agentsPage;
        set({ agentsByHost: byHost, agentsLastSeen: { ...get().agentsLastSeen, [id]: Date.now() },
          ...(focused ? { agentsPage: page, agentsError: null, agentsLoading: false } :
            id === local && active ? { agentsPage: { ...active, primary: base.primary, primaryRevision: base.primaryRevision } } : {}) });
        // Cold-start landing preference: open Briefing on ordinary launch after hydration
        // ONLY when landing === 'briefing', an active primary exists, and no deep link or foreground session is active.
        if (!coldLandingConsumed && id === local) {
          coldLandingConsumed = true;
          const cur = get();
          if (
            base.workspace?.landing === "briefing" &&
            base.primary !== null &&
            cur.agentsView === null &&
            cur.activeTabId === null &&
            cur.settingsPage === null &&
            !cur.routinesOpen &&
            !new URLSearchParams(location.search).has("agents")
          ) {
            cur.openAgents({ page: "briefing", ref: base.primary }, base.primary.hostId);
          }
        }
      } catch (error) {
        if (!current()) return;
        remove(id);
        if (selected(id)) set({ agentsError: displayMessage(error) });
      }
    },
    async fetchAgentPage(hostId, q) {
      const s = get();
      const instance = agentRoutes(s.state).get(hostId);
      if (instance === undefined) throw new Error("Agent host unavailable");
      const conn = connections.get(hostId) ?? Symbol();
      connections.set(hostId, conn);
      const page = await backendFor(instance).getAgents(q);
      if (connections.get(hostId) !== conn || agentRoutes(get().state).get(hostId) !== instance || page.hostId !== hostId) {
        throw new Error("Agent host disconnected");
      }
      return page;
    },
    async loadEarlierAgentMessages() {
      const { agentsView: view, agentsPage: page, state } = get();
      const ref = view?.ref;
      if (!page?.next || !ref) return;
      const instance = agentRoutes(state).get(ref.hostId);
      if (instance === undefined) return;
      const earlier = await backendFor(instance).getAgents({ page: "thread", ref, cursor: page.next,
        ...(view.threadId ? { threadId: view.threadId } : {}) });
      if (get().agentsPage !== page || get().agentsView !== view || earlier.seq !== page.seq || earlier.hostId !== ref.hostId) return;
      set({ agentsPage: { ...page, messages: [...earlier.messages, ...page.messages], next: earlier.next } });
    },
    async submitAgent(command, hostId) {
      const state = get().state;
      // The primary pointer always belongs to the operator's workspace, even
      // when the designated agent lives on a joined host.
      const id = command.intent.kind === "setPrimary" ? state?.agentFeatures?.hostId : command.target?.hostId ?? hostId;
      if (!id || (hostId !== undefined && hostId !== id) || (command.expectedHostId !== undefined && command.expectedHostId !== id)) {
        throw new Error("Agent host unavailable");
      }
      const instance = agentRoutes(state).get(id);
      if (instance === undefined) throw new Error("Agent host unavailable");
      const connection = connections.get(id) ?? Symbol();
      connections.set(id, connection);
      const checkOwner = () => {
        if (connections.get(id) !== connection || agentRoutes(get().state).get(id) !== instance) throw new Error("Agent host disconnected");
      };
      const receipt = await backendFor(instance).commandAgent(command.target ? command : { ...command, expectedHostId: id });
      checkOwner();
      await get().refreshAgents(id);
      checkOwner();
      return receipt;
    },
    stageAgentProposal(tabId, draft) {
      const s = get();
      if (!s.state?.persistentAgentsEnabled) return;
      // A staged proposal is not a question the agent is blocked on: no
      // attention entry. When the tab is active, open the New agent form
      // prefilled right away; when it is in the background, queue it so
      // activating that tab opens the prefilled form without losing the draft.
      if (s.activeTabId !== tabId) {
        set((curr) => ({
          pendingAgentProposals: { ...curr.pendingAgentProposals, [tabId]: draft },
        }));
        return;
      }
      get().openAgents({
        page: "create",
        createMode: draft.promoteSessionId ? "promote" : "scratch",
        promoteSessionId: draft.promoteSessionId,
        proposalDraft: draft,
        proposalTabId: tabId,
      });
    },
    surfacePendingAgentProposal(tabId) {
      const s = get();
      const draft = s.pendingAgentProposals[tabId];
      if (!draft) return;
      const rest = { ...s.pendingAgentProposals };
      delete rest[tabId];
      set({ pendingAgentProposals: rest });
      if (!s.state?.persistentAgentsEnabled) return;
      get().openAgents({
        page: "create",
        createMode: draft.promoteSessionId ? "promote" : "scratch",
        promoteSessionId: draft.promoteSessionId,
        proposalDraft: draft,
        proposalTabId: tabId,
      });
    },
    consumeAgentProposal(tabId) {
      const s = get();
      if (s.pendingAgentProposals[tabId]) {
        const rest = { ...s.pendingAgentProposals };
        delete rest[tabId];
        set({ pendingAgentProposals: rest });
      }
      const view = s.agentsView;
      if (view?.proposalDraft != null) {
        get().openAgents({ page: view.page, ref: view.ref, proposalDraft: null, proposalTabId: null });
      }
      backend.agentsProposalConsumed(tabId);
    },
  };
}
