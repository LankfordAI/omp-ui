// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { AgentPage } from "@omp-ui/core/agents/types";
import type { UiStore } from "../types";
import { backendState } from "../../test/fixtures";
import { createAgentsSlice } from "./agents";

const { read, submit } = vi.hoisted(() => ({ read: vi.fn(), submit: vi.fn() }));
vi.mock("../../backend", () => ({ backendFor: () => ({ getAgents: read, commandAgent: submit }), displayMessage: String }));
vi.mock("./view", () => ({ bumpNavigationGeneration: vi.fn() }));
const hostId = crypto.randomUUID();
function harness() {
  const state = backendState({ persistentAgentsEnabled: true, agentsProtocol: 1,
    agentFeatures: { hostId, isolation: "verified", reason: null, pendingStops: 0, override: null } });
  const get = (): UiStore => store;
  const store = { state, ...createAgentsSlice((patch) => Object.assign(store, typeof patch === "function" ? patch(store) : patch), get) } as UiStore;
  read.mockReset(); submit.mockReset();
  return store;
}
function page(seq: number): AgentPage {
  return { hostId, seq, primary: null, primaryRevision: 0, next: null, agents: [], items: [], grants: [], decisions: [],
    threads: [], messages: [], activity: [], knowledge: [], versions: [], models: [], bindings: [], resources: [], schedules: [] };
}

it("does not resurrect a sensitive page across disable and reconnect", async () => {
  const s = harness();
  const slow = Promise.withResolvers<AgentPage>();
  read.mockReturnValueOnce(slow.promise).mockResolvedValue(page(4));
  s.syncAgents();
  s.openAgents();
  await s.refreshAgents();
  expect(s.agentsPage?.seq).toBe(4);
  s.state = { ...s.state!, persistentAgentsEnabled: false };
  s.syncAgents();
  slow.resolve(page(5));
  await slow.promise;
  expect(s.agentsPage).toBeNull();
  expect(s.agentsByHost).toEqual({});
  expect(s.agentsView).toBeNull();
});

it("rejects out-of-order generations and never redirects a missing host to local", async () => {
  const s = harness();
  const slow = Promise.withResolvers<AgentPage>();
  read.mockReturnValueOnce(slow.promise).mockResolvedValue(page(9));
  const late = s.refreshAgents(hostId);
  await s.refreshAgents(hostId);
  slow.resolve(page(3));
  await late;
  expect(s.agentsByHost[hostId].seq).toBe(9);
  await expect(s.submitAgent({ target: null, requestId: crypto.randomUUID(), expectedRevision: 0, intent: { kind: "stopAll" } }, crypto.randomUUID())).rejects.toThrow(/unavailable/);
  expect(submit).not.toHaveBeenCalled();
});

it("stages a destination instead of discarding an unsaved Routine", () => {
  const s = harness();
  s.routinesOpen = s.routineEditorDirty = true;
  s.openAgents({ page: "team" });
  expect(s.pendingRoutineDiscard).toMatchObject({ kind: "agents", view: { page: "team" } });
  expect(s.agentsView).toBeNull();
  expect(read).not.toHaveBeenCalled();
});
