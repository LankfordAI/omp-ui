// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPage } from "@omp-ui/core/agents/types";
import type { AgentProposalDraft } from "@omp-ui/core/agents/agent-tool-args";
import { backendState } from "../../test/fixtures";
import { useStore } from "../../store";
import { AgentCreate } from "./AgentCreate";

const { backendFor, getAgents, agentsProposalConsumed } = vi.hoisted(() => {
  // Untyped on purpose: vi.hoisted runs above the imports, so the mock's
  // type cannot name AgentPage here; the store assignment checks it.
  const getAgents = vi.fn();
  const agentsProposalConsumed = vi.fn();
  return { getAgents, agentsProposalConsumed, backendFor: vi.fn(() => ({ getAgents })) };
});
vi.mock("../../backend", () => ({ backend: { agentsProposalConsumed }, backendFor, displayMessage: String }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useStore.getState();
const local = crypto.randomUUID();
const submit = vi.fn();
let root: Root;
let container: HTMLDivElement;

function draft(patch: Partial<AgentProposalDraft> = {}): AgentProposalDraft {
  return {
    hostId: local,
    name: "Watcher",
    purpose: "Watch pull requests for regressions.",
    instructions: "Summarize each PR in two lines.",
    avatar: "👁",
    modelId: null,
    thinkingLevel: null,
    timeZone: "America/New_York",
    promoteSessionId: null,
    proposedAtMs: 1797000000000,
    ...patch,
  };
}

function page(): AgentPage {
  return {
    hostId: local, agents: [], primary: null, primaryRevision: 0, seq: 1, next: null,
    items: [], bindings: [], grants: [], decisions: [], threads: [], messages: [], activity: [],
    resources: [], models: [], schedules: [], versions: [], knowledge: [],
  };
}

function mount(proposalDraft?: AgentProposalDraft, initialMode: "scratch" | "promote" = "scratch") {
  const features = { hostId: local, isolation: "verified" as const, pendingStops: 0, override: null, reason: null, workspaceVersion: 1 as const };
  useStore.setState({
    state: backendState({ persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: features }),
    agentsByHost: { [local]: page() },
    submitAgent: submit,
    fetchAgentPage: getAgents,
    activeTabId: "tab-1",
  });
  const onCancel = vi.fn();
  const onCreated = vi.fn();
  act(() => {
    root.render(
      <AgentCreate
        page={page()}
        initialMode={initialMode}
        proposalDraft={proposalDraft}
        onCancel={onCancel}
        onCreated={onCreated}
      />,
    );
  });
  return { onCancel, onCreated };
}

function input(label: string): HTMLInputElement | HTMLTextAreaElement {
  const target = Array.from(container.querySelectorAll("label")).find((l) => l.textContent?.startsWith(label));
  if (!target) throw new Error(`Field not found: ${label}`);
  const control = target.querySelector("input, textarea, select");
  if (!control) throw new Error(`Control not found for: ${label}`);
  return control as HTMLInputElement;
}

function button(label: string) {
  const target = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  if (!target) throw new Error(`Button not found: ${label}`);
  return target;
}

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  submit.mockReset();
  getAgents.mockReset();
  agentsProposalConsumed.mockReset();
  getAgents.mockResolvedValue({ ...page(), promotion: [] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useStore.setState(initial, true);
});

describe("AgentCreate with a staged proposal", () => {
  it("prefills name, purpose, model, thinking, avatar, timeZone, and instructions over the defaults", () => {
    mount(draft());
    expect((input("Name") as HTMLInputElement).value).toBe("Watcher");
    expect((input("Purpose") as HTMLTextAreaElement).value).toBe("Watch pull requests for regressions.");
    expect((input("Standing instructions") as HTMLTextAreaElement).value).toBe("Summarize each PR in two lines.");
    expect((input("Avatar") as HTMLInputElement).value).toBe("👁");
    expect((input("Time zone") as HTMLInputElement).value).toBe("America/New_York");
    expect(container.textContent).toContain("Proposed by this session's model");
  });

  it("keeps the Atlas defaults and hides the banner without a draft", () => {
    mount();
    expect((input("Name") as HTMLInputElement).value).toBe("Atlas");
    expect(container.textContent).not.toContain("Proposed by this session's model");
  });

  it("sends the proposed instructions as a follow-up edit on the create receipt", async () => {
    const { onCreated } = mount(draft());
    const agentId = crypto.randomUUID();
    // Real store: create returns agents.revision=1, profile returns agent_profiles.revision=1 (does not bump agents.revision), edit bumps agents.revision to 2.
    submit
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null })
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null })
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 2, itemId: null, reason: null });
    await act(async () => {
      button("Create agent").click();
    });
    expect(submit).toHaveBeenCalledTimes(3);
    expect(submit.mock.calls[0]![0].intent).toMatchObject({
      kind: "create",
      name: "Watcher",
      avatar: "👁",
      timeZone: "America/New_York",
    });
    expect(submit.mock.calls[1]![0].intent).toMatchObject({ kind: "profile" });
    expect(submit.mock.calls[2]![0]).toMatchObject({
      target: { hostId: local, agentId },
      expectedRevision: 1,
      intent: { kind: "edit", patch: { instructions: "Summarize each PR in two lines." } },
    });
    expect(onCreated).toHaveBeenCalledWith(agentId);
  });

  it("skips the instructions edit when the draft carried none", async () => {
    mount(draft({ instructions: "" }));
    const agentId = crypto.randomUUID();
    submit
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null })
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null });
    await act(async () => {
      button("Create agent").click();
    });
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls.every((call) => (call[0] as { intent: { kind: string } }).intent.kind !== "edit")).toBe(true);
  });

  it("surfaces a failed instructions edit and retries only the edit without duplicating the agent", async () => {
    const { onCreated } = mount(draft());
    const agentId = crypto.randomUUID();
    submit
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null })
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 1, itemId: null, reason: null })
      .mockResolvedValueOnce({ status: "blocked", id: agentId, revision: 1, itemId: null, reason: "Invalid settings" })
      .mockResolvedValueOnce({ status: "accepted", id: agentId, revision: 2, itemId: null, reason: null });
    await act(async () => {
      button("Create agent").click();
    });
    expect(container.textContent).toContain("Invalid settings");
    expect(container.textContent).not.toContain("Could not create agent");

    await act(async () => {
      button("Retry instructions").click();
    });
    expect(submit).toHaveBeenCalledTimes(4);
    expect(submit.mock.calls.filter((call) => (call[0] as { intent: { kind: string } }).intent.kind === "create")).toHaveLength(1);
    expect(submit.mock.calls[3]![0]).toMatchObject({
      target: { hostId: local, agentId },
      expectedRevision: 1,
      intent: { kind: "edit", patch: { instructions: "Summarize each PR in two lines." } },
    });
    expect(onCreated).toHaveBeenCalledWith(agentId);
  });

  it("cancel drops the staged draft in main", () => {
    const { onCancel } = mount(draft());
    act(() => {
      button("Cancel").click();
    });
    expect(agentsProposalConsumed).toHaveBeenCalledWith("tab-1");
    expect(onCancel).toHaveBeenCalled();
  });

  it("cancel without a draft never calls main", () => {
    const { onCancel } = mount();
    act(() => {
      button("Cancel").click();
    });
    expect(agentsProposalConsumed).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalled();
  });
});
