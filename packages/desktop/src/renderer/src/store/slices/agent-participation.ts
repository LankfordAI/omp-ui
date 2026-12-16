import type {
  AgentExchange,
  AgentParticipant,
  AgentRef,
  ContextChoice,
  ContextPreview,
  Participation,
  Receipt,
  ReviewedContext,
} from "@omp-ui/core/agents/types";
import { backendFor } from "../../backend";
import { agentRoutes } from "./agents";
import type { GetState, SetState } from "./shared";

export interface SessionParticipationState {
  participants: AgentParticipant[];
  exchanges: AgentExchange[];
  seq: number;
  loading: boolean;
  error: string | null;
}

export function participationCacheKey(hostId: string, sessionId: string): string {
  return `${hostId}:${sessionId}`;
}

export interface AgentParticipationSlice {
  agentParticipationBySession: Record<string, SessionParticipationState>;
  agentImageUrls: Record<string, string>;
  loadSessionParticipation(hostId: string, sessionId: string): Promise<void>;
  clearHostParticipation(hostId: string): void;
  previewAgentSessionContext(
    hostId: string,
    ref: AgentRef,
    sessionId: string,
    scope: ContextChoice,
    knowledgeIds?: string[],
  ): Promise<ContextPreview | null>;
  sendParticipantHeartbeat(hostId: string, ref: AgentRef, participantId: string, revision: number): Promise<void>;
  armHumanTurnForSession(hostId: string, sessionId: string, promptText: string): Promise<string | null>;
  disarmHumanTurnForSession(hostId: string, sessionId: string, nonce: string): Promise<void>;
  loadAgentImage(hostId: string, digest: string): Promise<string | null>;
  clearAgentParticipation(): void;
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function createAgentParticipationSlice(set: SetState, get: GetState): AgentParticipationSlice {
  const requestTickets = new Map<string, symbol>();
  const pendingImages = new Map<string, Promise<string | null>>();

  function revokeAllImages() {
    const urls = get().agentImageUrls;
    for (const url of Object.values(urls)) {
      if (url.startsWith("blob:")) {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }
    }
  }

  return {
    agentParticipationBySession: {},
    agentImageUrls: {},

    async loadSessionParticipation(hostId, sessionId) {
      const state = get().state;
      const instance = agentRoutes(state).get(hostId);
      if (instance === undefined) return;
      const key = `${hostId}:${sessionId}`;
      const ticket = Symbol();
      requestTickets.set(key, ticket);
      const current = () => requestTickets.get(key) === ticket && agentRoutes(get().state).get(hostId) === instance;

      const prev = get().agentParticipationBySession[key];
      set({
        agentParticipationBySession: {
          ...get().agentParticipationBySession,
          [key]: {
            participants: prev?.participants ?? [],
            exchanges: prev?.exchanges ?? [],
            seq: prev?.seq ?? 0,
            loading: true,
            error: null,
          },
        },
      });
      try {
        const api = backendFor(instance);
        const [pPage, ePage] = await Promise.all([
          api.getAgents({ page: "participants", sessionId, limit: 50 }),
          api.getAgents({ page: "exchanges", sessionId, limit: 100 }),
        ]);
        // Paginate exchanges if more than 100 exist
        const allExchanges = [...(ePage.exchanges ?? [])];
        let nextCursor = ePage.next;
        while (nextCursor !== null && current()) {
          const more = await api.getAgents({ page: "exchanges", sessionId, cursor: nextCursor, limit: 100 });
          if (!current() || more.hostId !== hostId || more.seq !== ePage.seq) break;
          allExchanges.push(...(more.exchanges ?? []));
          nextCursor = more.next;
        }
        if (!current()) return;
        if (pPage.hostId !== hostId || ePage.hostId !== hostId) return;
        set({
          agentParticipationBySession: {
            ...get().agentParticipationBySession,
            [key]: {
              participants: pPage.participants ?? [],
              exchanges: allExchanges,
              seq: Math.max(pPage.seq, ePage.seq),
              loading: false,
              error: null,
            },
          },
        });
      } catch (err) {
        if (!current()) return;
        const msg = err instanceof Error ? err.message : "Could not load session agents";
        set({
          agentParticipationBySession: {
            ...get().agentParticipationBySession,
            [key]: {
              participants: prev?.participants ?? [],
              exchanges: prev?.exchanges ?? [],
              seq: prev?.seq ?? 0,
              loading: false,
              error: msg,
            },
          },
        });
      }
    },

    clearHostParticipation(hostId) {
      const prefix = `${hostId}:`;
      for (const k of requestTickets.keys()) {
        if (k.startsWith(prefix)) requestTickets.delete(k);
      }
      const next: Record<string, SessionParticipationState> = {};
      for (const [k, v] of Object.entries(get().agentParticipationBySession)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      set({ agentParticipationBySession: next });
    },

    async previewAgentSessionContext(hostId, ref, sessionId, scope, knowledgeIds) {
      const state = get().state;
      const instance = agentRoutes(state).get(hostId);
      if (instance === undefined) return null;
      const page = await backendFor(instance).getAgents({
        page: "context",
        ref,
        sessionId,
        scope,
        ...(knowledgeIds && knowledgeIds.length > 0 ? { knowledgeIds } : {}),
      });
      if (page.hostId !== hostId) return null;
      return page.contextPreview ?? null;
    },

    async sendParticipantHeartbeat(hostId, ref, participantId, revision) {
      const state = get().state;
      const instance = agentRoutes(state).get(hostId);
      if (instance === undefined) return;
      try {
        await backendFor(instance).commandAgent({
          requestId: crypto.randomUUID(),
          target: ref,
          expectedRevision: revision,
          intent: { kind: "participant", id: participantId, action: "heartbeat" },
        });
      } catch {
        // Heartbeat is best-effort; owner enforces lease timeout on missed heartbeats.
      }
    },

    async armHumanTurnForSession(hostId, sessionId, promptText) {
      const state = get().state;
      if (!state?.persistentAgentsEnabled) return null;
      const entry = get().agentParticipationBySession[participationCacheKey(hostId, sessionId)];
      // Only arm when at least one active automatic participant exists on this session
      const hasAuto = entry?.participants.some((p) => p.endedAt === null && p.mode !== "requested" && p.followNew);
      if (!hasAuto) return null;
      const instance = agentRoutes(state).get(hostId);
      if (instance === undefined) return null;
      const trimmed = promptText.trim();
      if (!trimmed) return null;
      const nonce = randomNonce();
      try {
        const digest = await sha256Hex(trimmed);
        await backendFor(instance).commandAgent({
          requestId: crypto.randomUUID(),
          target: null,
          expectedHostId: hostId,
          expectedRevision: 0,
          intent: { kind: "humanTurn", sessionId, digest, nonce },
        });
        return nonce;
      } catch {
        // Without confirmed provenance, owner keeps participants on request.
        return null;
      }
    },

    async disarmHumanTurnForSession(hostId, sessionId, nonce) {
      const state = get().state;
      if (!state?.persistentAgentsEnabled || nonce.length < 16) return;
      const instance = agentRoutes(state).get(hostId);
      if (instance === undefined) return;
      try {
        await backendFor(instance).commandAgent({
          requestId: crypto.randomUUID(),
          target: null,
          expectedHostId: hostId,
          expectedRevision: 0,
          intent: { kind: "humanTurn", sessionId, digest: "0".repeat(64), nonce, disarm: true },
        });
      } catch {
        // Best-effort disarm on rejected submit
      }
    },

    async loadAgentImage(hostId, digest) {
      const existing = get().agentImageUrls[digest];
      if (existing) return existing;
      const inflight = pendingImages.get(digest);
      if (inflight) return inflight;
      const instance = agentRoutes(get().state).get(hostId);
      if (instance === undefined) return null;
      const promise = (async () => {
        try {
          const page = await backendFor(instance).getAgents({ page: "image", digest });
          if (page.hostId !== hostId || !page.imagePngBase64) return null;
          if (!get().state?.persistentAgentsEnabled) return null;
          const url = `data:image/png;base64,${page.imagePngBase64}`;
          set({ agentImageUrls: { ...get().agentImageUrls, [digest]: url } });
          return url;
        } catch {
          return null;
        } finally {
          pendingImages.delete(digest);
        }
      })();
      pendingImages.set(digest, promise);
      return promise;
    },

    clearAgentParticipation() {
      requestTickets.clear();
      pendingImages.clear();
      revokeAllImages();
      set({ agentParticipationBySession: {}, agentImageUrls: {} });
    },
  };
}

export type { Participation, Receipt, ReviewedContext };
