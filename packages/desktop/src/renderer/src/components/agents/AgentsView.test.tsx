// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPage, AgentSummary, Command, Receipt } from "@omp-ui/core/agents/types";
import { backendState, remoteInstance } from "../../test/fixtures";
import { useStore } from "../../store";
import { AgentsView } from "./AgentsView";

vi.mock("../../backend", () => ({ backend: {}, backendFor: () => ({}) }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useStore.getState();
const local = crypto.randomUUID();
const remote = crypto.randomUUID();
const features = { hostId: local, isolation: "verified" as const, reason: null, override: null, pendingStops: 0, workspaceVersion: 1 as const };
const submit = vi.fn<(command: Command, hostId?: string) => Promise<Receipt>>();
let root: Root;
let container: HTMLDivElement;

function snapshot(hostId = local): AgentPage {
  const now = Date.now();
  const agentId = crypto.randomUUID();
  const itemId = crypto.randomUUID();
  const modelId = crypto.randomUUID();
  const agent: AgentSummary = {
    agentId, hostId, state: "active", revision: 7, epoch: 3, homeId: crypto.randomUUID(), updatedAt: now,
    name: hostId === local ? "Logan" : "Dana", avatar: "D", purpose: "Watch releases", instructions: "", modelId,
    mode: "observe", learning: true, discovery: true, vacation: true, timeZone: "UTC", frequencyMinutes: 240,
    startHour: 8, endHour: 20, dailyMicroUsd: 0, dailyCalls: 0, dailyTokens: 0, timeoutSeconds: 300,
  };
  return {
    hostId, seq: 5, next: null, primaryRevision: 0, primary: null, agents: [agent], grants: [], bindings: [],
    messages: [], knowledge: [], versions: [], threads: [], activity: [], schedules: [], resources: [],
    models: [{ id: modelId, model: "preview", account: "local", inputMicroUsdPerMillion: 0, outputMicroUsdPerMillion: 0, maxTokens: 1024 }],
    items: [
      { id: crypto.randomUUID(), agentId, summary: "Monitor rollout", quote: "Watch for a rollback", state: "active", revision: 2,
        condition: null, dueAt: null, kind: "assignment", urgent: false, evidence: [], nextCheck: now + 20_000, result: null, updatedAt: now },
      { id: itemId, agentId, summary: "Release notes", quote: "Share the final notes", state: "waiting", revision: 3,
        condition: null, dueAt: null, kind: "assignment", urgent: false, evidence: ["Version 5 released"], nextCheck: null, result: null, updatedAt: now },
    ],
    decisions: [{ id: crypto.randomUUID(), agentId, itemId, revision: 4, epoch: 3, digest: "a".repeat(64), effect: "Publish notes",
      evidence: ["Review passed"], expiresAt: now + 60_000, verdict: null }],
  };
}

function mount(page: AgentPage, joined?: AgentPage) {
  const byHost = { [local]: page, ...(joined ? { [remote]: joined } : {}) };
  useStore.setState({
    state: backendState({
      persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: features,
      remoteInstances: joined ? [remoteInstance({ agentsProtocol: 1, persistentAgentsEnabled: true, agentFeatures: { ...features, hostId: remote } })] : [],
    }),
    agentsByHost: byHost, refreshAgents: vi.fn(async () => {}), submitAgent: submit,
  });
  act(() => {
    useStore.getState().openAgents();
    root.render(<AgentsView />);
  });
}

function button(label: string, scope: ParentNode = container) {
  const target = Array.from(scope.querySelectorAll("button")).find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.includes(label));
  if (!target) throw new Error(`Button not found: ${label}`);
  return target;
}

function select(label: string, value: string) {
  const input = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  act(() => {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  submit.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useStore.setState(initial, true);
  vi.unstubAllGlobals();
});

describe("Agents workspace", () => {
  it("starts in the queue without a primary, discloses source and evidence without approving, and shows the actual winner", async () => {
    const page = snapshot();
    const d = page.decisions[0]!;
    mount(page);
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe("Work queue");
    expect(container.textContent).toContain("Share the final notes");
    expect(container.textContent).toContain("Version 5 released");
    expect(container.textContent).toContain("Review passed");
    expect(submit).not.toHaveBeenCalled();
    submit.mockImplementationOnce(async () => {
      await Promise.resolve();
      const next = { ...page, decisions: [{ ...d, revision: 5, verdict: "decline" as const }] };
      useStore.setState({ agentsPage: next, agentsByHost: { [local]: next } });
      return { status: "conflict", reason: "Decision changed", revision: 5, itemId: d.itemId, id: d.id };
    });
    act(() => button("Approve").click());
    expect(button("Decline").disabled).toBe(true);
    expect(submit).toHaveBeenCalledWith({
      target: { hostId: local, agentId: d.agentId }, expectedRevision: d.revision, requestId: expect.any(String),
      intent: { kind: "decide", decisionId: d.id, verdict: "approve", digest: d.digest },
    }, local);
    await act(async () => {});
    expect(container.textContent).toContain("Declined");
    expect(container.textContent).not.toContain("Approved");
  });

  it("uses the local primary pointer across hosts, keeps the briefing position and sends only to that home", async () => {
    const page = snapshot();
    const joined = snapshot(remote);
    const owner = joined.agents[0]!;
    page.primary = { hostId: remote, agentId: owner.agentId };
    mount(page, joined);
    const briefing = container.querySelector<HTMLElement>('[aria-label="Briefing"]')!;
    expect(briefing.textContent).toContain("Publish notes");
    expect(briefing.textContent).toContain("Monitor rollout");
    briefing.scrollTop = 212;
    act(() => button("Review source").click());
    expect(container.textContent).toContain("Version 5 released");
    act(() => button("Back to Briefing").click());
    expect(container.querySelector('[aria-label="Briefing"]')?.scrollTop).toBe(212);
    const message = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Dana"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message, "Check status");
      message.dispatchEvent(new Event("input", { bubbles: true }));
    });
    submit.mockResolvedValue({ id: owner.agentId, status: "accepted", reason: null, revision: 8, itemId: null });
    await act(async () => button("Send").click());
    expect(submit).toHaveBeenCalledWith({ requestId: expect.any(String), target: page.primary, expectedRevision: owner.revision,
      intent: { kind: "send", text: "Check status", threadId: owner.homeId } }, remote);
    expect(message.value).toBe("");
    select("Agent host", local);
    expect(container.querySelector('[aria-current="page"]')?.textContent).toBe("Work queue");
    expect(container.textContent).not.toContain("Dana");
  });

  it("drills into a compact filtered queue, restores the list and retains selection on tab return", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    mount(snapshot());
    select("Filter work", "Decisions");
    const list = container.querySelector<HTMLElement>('[aria-label="Work items"]')!;
    expect(list.textContent).not.toContain("Monitor rollout");
    list.scrollTop = 74;
    act(() => button("Release notes", list).click());
    expect(container.querySelector('[aria-label="Work items"]')).toBeNull();
    expect(container.textContent).toContain("Review passed");
    act(() => button("Team").click());
    expect(container.textContent).toContain("Watch releases");
    act(() => button("Work queue").click());
    expect(container.textContent).toContain("Review passed");
    act(() => button("Back to Work queue").click());
    expect(container.querySelector('[aria-label="Work items"]')?.scrollTop).toBe(74);
    expect(container.textContent).not.toContain("Monitor rollout");
    expect(submit).not.toHaveBeenCalled();
  });

  it("surfaces urgent failures during Vacation and opens the owner's Team detail without resolving anything", () => {
    const page = snapshot();
    page.primary = { hostId: local, agentId: page.agents[0]!.agentId };
    page.items[0] = { ...page.items[0]!, urgent: true, state: "blocked", result: "Worker offline" };
    mount(page);
    act(() => button("Urgent: Monitor rollout").click());
    expect(container.querySelector('[aria-label="Work details"]')?.textContent).toContain("Worker offline");
    act(() => button("Open Logan").click());
    expect(container.querySelector('[role="tablist"]')?.textContent).toContain("Overview");
    expect(container.textContent).toContain("Responsibilities");
    act(() => button("Back to Work queue").click());
    expect(container.querySelector('[aria-label="Work details"]')?.textContent).toContain("Worker offline");
    expect(submit).not.toHaveBeenCalled();
  });

  it("removes sensitive content and drafts when a host disconnects", () => {
    const page = snapshot();
    page.primary = { hostId: local, agentId: page.agents[0]!.agentId };
    mount(page);
    expect(container.querySelector("textarea")).not.toBeNull();
    act(() => useStore.setState({ agentsByHost: {}, agentsPage: null, agentsLastSeen: { [local]: Date.now() }, agentsError: "Host offline" }));
    expect(container.textContent).toContain("Last connected");
    expect(container.textContent).not.toContain("Publish notes");
    expect(container.textContent).not.toContain("Logan");
    expect(container.querySelector("textarea")).toBeNull();
  });

  it("stops every participating owner from an empty roster and reports confirmations, pending work and offline hosts separately", async () => {
    const page = { ...snapshot(), agents: [], items: [], decisions: [] };
    const joined = snapshot(remote);
    mount(page, joined);
    const missing = crypto.randomUUID();
    const { state } = useStore.getState();
    act(() => useStore.setState({ agentsLastSeen: { [missing]: Date.now() }, state: { ...state!, remoteInstances: [
      { ...state!.remoteInstances[0]!, agentFeatures: { ...features, hostId: remote, pendingStops: 2 } },
      remoteInstance({ id: "unsupported", persistentAgentsEnabled: true, agentFeatures: { ...features, hostId: crypto.randomUUID() } }),
      remoteInstance({ id: "unidentified", nickname: "No ID", persistentAgentsEnabled: true, agentsProtocol: 1 }),
      remoteInstance({ id: "off", persistentAgentsEnabled: false, agentsProtocol: 1, agentFeatures: { ...features, hostId: crypto.randomUUID() } }),
    ] } }));
    const receipt: Receipt = { id: crypto.randomUUID(), status: "accepted", revision: 0, itemId: null, reason: null };
    const delayed = Promise.withResolvers<Receipt>();
    submit.mockImplementation(async (_, id) => {
      if (id === remote) return delayed.promise;
      const refreshed = { ...page, seq: 6 };
      useStore.setState({ agentsPage: refreshed, agentsByHost: { [local]: refreshed, [remote]: joined } });
      return receipt;
    });
    act(() => button("Stop all").click());
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain("Independent sessions and routines continue");
    expect(dialog.textContent).toContain(missing.slice(0, 8));
    expect(dialog.textContent).toContain("No ID: Host identity unavailable");
    expect(submit).not.toHaveBeenCalled();
    await act(async () => button("Stop agents", dialog).click());
    expect(submit.mock.calls.map(([, id]) => id).sort()).toEqual([local, remote].sort());
    for (const [command] of submit.mock.calls) expect(command).toMatchObject({ target: null, expectedRevision: 0, intent: { kind: "stopAll" } });
    expect(submit.mock.calls[0]![0].requestId).not.toBe(submit.mock.calls[1]![0].requestId);
    expect(container.textContent).toContain("This host: Stop confirmed");
    expect(container.textContent).toContain(`${missing.slice(0, 8)}: Offline`);
    select("Agent host", remote);
    await act(async () => {
      const paused = { ...joined, seq: 6, agents: [{ ...joined.agents[0]!, state: "paused" as const }] };
      useStore.setState(s => ({ agentsPage: paused, agentsByHost: { ...s.agentsByHost, [remote]: paused } }));
      delayed.resolve(receipt);
    });
    expect(container.textContent).toContain("2 stops pending");
    expect(container.textContent).not.toContain("box-a: Stop confirmed");
    expect(container.textContent).toContain("This host: Stop confirmed");
    act(() => useStore.setState({ state }));
    expect(container.textContent).toContain("box-a: Stop confirmed");
  });

  it("confirms a paused workspace when the final status arrives without another command or page change", async () => {
    const page = snapshot();
    mount(page);
    const state = useStore.getState().state!;
    submit.mockImplementationOnce(async () => {
      const paused = { ...page, seq: page.seq + 1, agents: page.agents.map(a => ({ ...a, state: "paused" as const })) };
      useStore.setState({ agentsByHost: { [local]: paused }, agentsPage: paused,
        state: { ...state, agentFeatures: { ...features, pendingStops: 1 } } });
      return { id: crypto.randomUUID(), status: "accepted", revision: 0, itemId: null, reason: null };
    });
    act(() => button("Stop all").click());
    await act(async () => button("Stop agents", document.querySelector('[role="alertdialog"]')!).click());
    expect(container.textContent).toContain("1 stop pending");
    expect(container.textContent).not.toContain("Stop confirmed");
    act(() => useStore.setState({ state: { ...state, agentFeatures: { ...features, pendingStops: 0 } } }));
    expect(container.textContent).toContain("This host: Stop confirmed");
    expect(submit).toHaveBeenCalledOnce();
  });

  it("never substitutes a new owner for a disconnected primary during stop confirmation", async () => {
    const page = snapshot();
    const joined = snapshot(remote);
    page.primary = { hostId: remote, agentId: joined.agents[0]!.agentId };
    mount(page, joined);
    act(() => button("Stop all").click());
    const replacement = crypto.randomUUID();
    act(() => useStore.setState(s => ({ state: { ...s.state!, remoteInstances: [
      remoteInstance({ nickname: "Replacement", persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: { ...features, hostId: replacement } }),
    ] }, agentsByHost: { [local]: page }, agentsPage: null })));
    submit.mockRejectedValueOnce(new Error("unavailable"));
    await act(async () => button("Stop agents", document.body).click());
    expect(submit.mock.calls.map(([, id]) => id)).toEqual([local]);
    expect(container.textContent).toContain("This host: Stop not confirmed");
    expect(container.textContent).toContain(`${remote.slice(0, 8)}: Offline`);
    expect(container.textContent).toContain("Replacement: Not included");
    expect(useStore.getState().agentsByHost[local]?.primary).toEqual(page.primary);
    expect(button("Stop all").disabled).toBe(false);
    act(() => useStore.setState(s => ({ state: { ...s.state!, persistentAgentsEnabled: false } })));
    expect(container.textContent).toBe("");
  });

  it("does not let a late accepted stop overwrite a newer refusal", async () => {
    const page = snapshot();
    mount(page);
    const delayed = Promise.withResolvers<Receipt>();
    const receipt: Receipt = { id: crypto.randomUUID(), revision: 0, status: "blocked", reason: "Unavailable", itemId: null };
    submit.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(receipt);
    for (let i = 0; i < 2; i++) {
      act(() => button("Stop all").click());
      await act(async () => button("Stop agents", document.body).click());
    }
    await act(async () => {
      const paused = { ...page, seq: 6, agents: [{ ...page.agents[0]!, state: "paused" as const }] };
      useStore.setState({ agentsByHost: { [local]: paused }, agentsPage: paused });
      delayed.resolve({ ...receipt, status: "accepted", reason: null });
    });
    expect(container.textContent).toContain("This host: Stop not confirmed");
    expect(container.textContent).not.toContain("Stop confirmed");
  });

  it("offers welcome experience, creation, templates, and import for an empty roster", () => {
    mount({ ...snapshot(), agents: [], items: [], decisions: [] });
    expect(container.textContent).toContain("Meet Atlas");
    expect(button("Start from scratch")).toBeTruthy();
    expect(button("Browse templates")).toBeTruthy();
    act(() => button("Import").click());
    expect(container.textContent).toContain("Snapshot format");
    expect(container.textContent).toContain("Hermes");
  });

  it("lets Welcome pick an omp model and thinking level and shows Provider keys shortcut when catalog is empty", async () => {
    const readChatModels = vi.fn(async () => ({
      discovered: true,
      error: null,
      models: [
        {
          provider: "anthropic",
          id: "claude-fable-5",
          name: "Claude Fable 5",
          reasoning: true,
          thinking: { efforts: ["low", "high"] },
        },
      ],
    }));
    const openSettings = vi.fn();
    useStore.setState({ readChatModels, openSettings });
    await act(async () => {
      mount({ ...snapshot(), agents: [], items: [], decisions: [], models: [], ompModelCount: 1 });
    });

    // Default pre-selection picks the first omp catalog model
    expect(container.textContent).toContain("Claude Fable 5");
    const thinkBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Thinking level:"),
    )!;
    await act(async () => thinkBtn.click());
    const highItem = Array.from(document.body.querySelectorAll('[role="menuitemradio"]')).find((b) =>
      b.textContent?.includes("high"),
    ) as HTMLButtonElement;
    await act(async () => highItem.click());

    submit.mockResolvedValueOnce({ status: "accepted", id: crypto.randomUUID(), revision: 1, itemId: null, reason: null });
    await act(async () => button("Create and try once").click());
    expect(submit.mock.calls[0]![0].intent).toMatchObject({
      kind: "create",
      modelId: "anthropic/claude-fable-5",
      thinkingLevel: "high",
    });

    // Empty catalog shows Provider keys shortcut
    readChatModels.mockResolvedValueOnce({ discovered: true, error: null, models: [] });
    await act(async () => {
      mount({ ...snapshot(), agents: [], items: [], decisions: [], models: [], ompModelCount: 0 });
    });
    const keysBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Provider keys");
    expect(keysBtn).toBeTruthy();
    act(() => keysBtn!.click());
    expect(openSettings).toHaveBeenCalledWith("providers");
  });

  it("auto-collapses the Team roster rail with 1 agent, toggles open on demand, and auto-expands with 2+ agents", () => {
    const one = snapshot();
    mount(one);
    act(() => button("Team").click());
    expect(container.querySelector('[aria-label="Agent roster"]')).toBeNull();
    act(() => button("Show team roster").click());
    expect(container.querySelector('[aria-label="Agent roster"]')).not.toBeNull();
    act(() => button("Hide team roster").click());
    expect(container.querySelector('[aria-label="Agent roster"]')).toBeNull();

    const two = snapshot();
    two.agents.push({
      ...two.agents[0]!,
      agentId: crypto.randomUUID(),
      homeId: crypto.randomUUID(),
      name: "Second Agent",
    });
    act(() => { root.unmount(); });
    root = createRoot(container);
    mount(two);
    act(() => button("Team").click());
    expect(container.querySelector('[aria-label="Agent roster"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="Agent roster"]')?.textContent).toContain("Second Agent");
  });
});
