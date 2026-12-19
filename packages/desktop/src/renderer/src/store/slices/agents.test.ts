// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { AgentPage, AgentQuery, Command, Knowledge, Receipt } from "@omp-ui/core/agents/types";
import type { UiStore } from "../types";
import { backendState, remoteInstance } from "../../test/fixtures";
import { createAgentsSlice } from "./agents";

const { read, submit, backendFor, agentsProposalConsumed, backend } = vi.hoisted(() => {
  const read = vi.fn();
  const submit = vi.fn();
  const agentsProposalConsumed = vi.fn();
  const backend = { agentsProposalConsumed };
  return { read, submit, agentsProposalConsumed, backend, backendFor: vi.fn<(instance: string | null) => { getAgents: typeof read; commandAgent: typeof submit }>(() => ({ getAgents: read, commandAgent: submit })) };
});
vi.mock("../../backend", () => ({ backend, backendFor, displayMessage: String }));
vi.mock("./view", () => ({ bumpNavigationGeneration: vi.fn() }));
const hostId = crypto.randomUUID();
function harness() {
  const state = backendState({ persistentAgentsEnabled: true, agentsProtocol: 1,
    agentFeatures: { hostId, isolation: "verified", reason: null, pendingStops: 0, override: null } });
  const get = (): UiStore => store;
  const store = { state, ...createAgentsSlice((patch) => Object.assign(store, typeof patch === "function" ? patch(store) : patch), get) } as UiStore;
  read.mockReset(); submit.mockReset(); backendFor.mockClear();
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

it("pins targetless commands to the selected owner but keeps the primary pointer local", async () => {
  const s = harness();
  const remote = crypto.randomUUID();
  const primary = { hostId: remote, agentId: crypto.randomUUID() };
  const joined = remoteInstance({ id: "joined", persistentAgentsEnabled: true, agentsProtocol: 1,
    agentFeatures: { ...s.state!.agentFeatures!, hostId: remote } });
  s.state = { ...s.state!, remoteInstances: [joined] };
  const command: Command = { requestId: crypto.randomUUID(), target: null, expectedRevision: 0, intent: { kind: "stopAll" } };
  await expect(s.submitAgent(command)).rejects.toThrow(/unavailable/);
  await expect(s.submitAgent({ ...command, expectedHostId: hostId }, remote)).rejects.toThrow(/unavailable/);
  expect(submit).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ ...page(1), hostId: remote }).mockResolvedValueOnce({ ...page(2), primary, primaryRevision: 1 });
  submit.mockResolvedValue({ status: "accepted", revision: 1, reason: null, itemId: null, id: command.requestId });
  await s.submitAgent(command, remote);
  expect(backendFor).toHaveBeenCalledWith("joined");
  expect(submit).toHaveBeenCalledWith({ ...command, expectedHostId: remote });
  const setPrimary: Command = { ...command, requestId: crypto.randomUUID(), intent: { kind: "setPrimary", ref: primary } };
  await s.submitAgent(setPrimary);
  expect(backendFor).toHaveBeenLastCalledWith(null);
  expect(submit).toHaveBeenLastCalledWith({ ...setPrimary, expectedHostId: hostId });
  s.refreshAgents = vi.fn(async () => {});
  s.openAgents();
  expect(s.agentsHostId).toBe(remote);
  expect(s.agentsPage).toMatchObject({ primary, primaryRevision: 1, hostId: remote });
});

it.each(["command", "refresh"])("rejects a late %s across disconnect and same-route reconnect", async phase => {
  const s = harness();
  const remote = crypto.randomUUID();
  const joined = remoteInstance({ persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: { ...s.state!.agentFeatures!, hostId: remote } });
  s.state = { ...s.state!, remoteInstances: [joined] };
  read.mockResolvedValueOnce(page(1)).mockResolvedValue({ ...page(2), hostId: remote });
  s.syncAgents();
  const receipt: Receipt = { id: crypto.randomUUID(), status: "accepted", revision: 0, reason: null, itemId: null };
  const late = Promise.withResolvers<Receipt>();
  const refreshing = Promise.withResolvers<AgentPage>();
  if (phase === "command") submit.mockReturnValueOnce(late.promise);
  else {
    submit.mockResolvedValueOnce(receipt);
    read.mockReturnValueOnce(refreshing.promise);
  }
  const pending = s.submitAgent({ target: null, requestId: receipt.id, expectedRevision: 0, intent: { kind: "stopAll" } }, remote);
  await Promise.resolve();
  s.state = { ...s.state!, remoteInstances: [remoteInstance({ status: "unreachable" })] };
  s.syncAgents();
  expect(s.agentsLastSeen[remote]).toBeDefined();
  expect(s.agentsByHost[remote]).toBeUndefined();
  s.state = { ...s.state!, remoteInstances: [joined] };
  s.syncAgents();
  late.resolve(receipt);
  refreshing.resolve({ ...page(99), hostId: remote });
  await expect(pending).rejects.toThrow(/disconnected/);
  expect(s.agentsByHost[remote]?.seq).toBe(2);
});

it("loads all 256 imported entries and longer version history without consuming the thread cursor", async () => {
  const s = harness();
  const ref = { hostId, agentId: crypto.randomUUID() };
  s.agentsHostId = hostId;
  s.agentsView = { page: "team", ref, itemId: null, threadId: null };
  const knowledge = Array.from({ length: 256 }, (_, i): Knowledge => ({ id: `entry-${i}`, agentId: ref.agentId,
    kind: "skill", title: `Skill ${i}`, text: `Instructions ${i}`, revision: 302, enabled: false, updatedAt: i }));
  const versions = Array.from({ length: 301 }, (_, i) => ({ ...knowledge[255]!, revision: 301 - i, text: `Earlier ${i}` }));
  read.mockImplementation(async (q: AgentQuery) => {
    if (q.page === "thread") return { ...page(8), next: 11 };
    if (q.page === "agent") return { ...page(8), failedBindings: ["telegram"] };
    if (q.page !== "memory") return page(8);
    expect(q.ref).toEqual(ref);
    const offset = q.cursor ?? 0;
    const end = offset + 50;
    return { ...page(8), next: end < versions.length ? end : null,
      knowledge: knowledge.slice(offset, end), versions: versions.slice(offset, end) };
  });
  await s.refreshAgents();
  expect(s.agentsPage?.knowledge).toEqual(knowledge);
  expect(s.agentsPage?.versions).toEqual(versions);
  expect(s.agentsPage?.next).toBe(11);
  expect(s.agentsPage?.failedBindings).toEqual(["telegram"]);
});

it.each([{ seq: 6 }, { hostId: crypto.randomUUID() }, { next: 50 }])("rejects an inconsistent memory continuation %o without exposing a partial page", async change => {
  const s = harness();
  const ref = { hostId, agentId: crypto.randomUUID() };
  s.agentsHostId = hostId;
  s.agentsView = { page: "team", ref, itemId: null, threadId: null };
  read.mockImplementation(async (q: AgentQuery) => q.page !== "memory" ? page(5)
    : q.cursor ? { ...page(5), ...change } : { ...page(5), next: 50 });
  await s.refreshAgents();
  expect(s.agentsPage).toBeNull();
  expect(s.agentsError).toContain("data changed");
});

it("stages a destination instead of discarding an unsaved Routine", () => {
  const s = harness();
  s.routinesOpen = s.routineEditorDirty = true;
  s.openAgents({ page: "team" });
  expect(s.pendingRoutineDiscard).toMatchObject({ kind: "agents", view: { page: "team" } });
  expect(s.agentsView).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

describe("agent create proposals (omp-ui_agents_propose_create)", () => {
  const draft = (overrides: Record<string, unknown> = {}) => ({
    hostId,
    name: "Watcher",
    purpose: "Watch PRs",
    instructions: "Be terse.",
    avatar: "👁",
    modelId: null,
    thinkingLevel: null,
    timeZone: "UTC",
    promoteSessionId: null,
    proposedAtMs: 1797000000000,
    ...overrides,
  });

  it("opens the prefilled create form when the proposing tab is active", () => {
    const s = harness();
    s.refreshAgents = vi.fn(async () => {});
    // The create page needs the local workspace v1 feature.
    s.state = { ...s.state!, agentFeatures: { ...s.state!.agentFeatures!, workspaceVersion: 1 } };
    s.activeTabId = "tab-1";
    s.stageAgentProposal("tab-1", draft());
    expect(s.agentsView).toMatchObject({
      page: "create",
      createMode: "scratch",
      promoteSessionId: null,
      proposalDraft: draft(),
    });
  });

  it("maps promoteSessionId to promote mode with the session preselected", () => {
    const s = harness();
    s.refreshAgents = vi.fn(async () => {});
    s.state = { ...s.state!, agentFeatures: { ...s.state!.agentFeatures!, workspaceVersion: 1 } };
    s.activeTabId = "tab-1";
    s.stageAgentProposal("tab-1", draft({ promoteSessionId: "sess-9" }));
    expect(s.agentsView).toMatchObject({
      page: "create",
      createMode: "promote",
      promoteSessionId: "sess-9",
      proposalDraft: draft({ promoteSessionId: "sess-9" }),
    });
  });

  it("queues background tab proposals until activation and ignores proposals when the gate is off", () => {
    const s = harness();
    s.refreshAgents = vi.fn(async () => {});
    s.state = { ...s.state!, agentFeatures: { ...s.state!.agentFeatures!, workspaceVersion: 1 } };
    s.activeTabId = "tab-other";
    s.stageAgentProposal("tab-1", draft());
    expect(s.agentsView).toBeNull();
    expect(s.pendingAgentProposals["tab-1"]).toEqual(draft());

    s.surfacePendingAgentProposal("tab-1");
    expect(s.pendingAgentProposals["tab-1"]).toBeUndefined();
    expect(s.agentsView).toMatchObject({
      page: "create",
      proposalDraft: draft(),
      proposalTabId: "tab-1",
    });

    s.agentsView = null;
    s.state = { ...s.state!, persistentAgentsEnabled: false };
    s.activeTabId = "tab-1";
    s.stageAgentProposal("tab-1", draft());
    expect(s.agentsView).toBeNull();
    expect(s.pendingAgentProposals).toEqual({});
  });

  it("consumeAgentProposal clears the local draft and tells main", () => {
    const s = harness();
    s.refreshAgents = vi.fn(async () => {});
    s.activeTabId = "tab-1";
    s.stageAgentProposal("tab-1", draft());
    s.consumeAgentProposal("tab-1");
    expect(s.agentsView?.proposalDraft).toBeNull();
    expect(agentsProposalConsumed).toHaveBeenCalledWith("tab-1");
  });
});
