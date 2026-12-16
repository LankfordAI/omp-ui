// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPage, AgentSummary, Command, Receipt } from "@omp-ui/core/agents/types";
import { DEFAULT_ROUTINE_NOTIFICATIONS, type RoutinesState } from "@omp-ui/core/routine";
import { backendState, remoteInstance } from "../../test/fixtures";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const getAgents = vi.fn();
const remoteInstanceRequest = vi.fn();
Object.assign(window, { ompBackend: { getAgents, remoteInstanceRequest } });
// The backend boundary captures window.ompBackend when the store first loads.
const { useStore } = await import("../../store");
const { AgentResponsibilities } = await import("./AgentResponsibilities");
const { RoutinesView } = await import("../routines/RoutinesView");

const agent: AgentSummary = {
  hostId: crypto.randomUUID(), agentId: crypto.randomUUID(), homeId: crypto.randomUUID(), name: "Tess", avatar: "T",
  state: "active", purpose: "Watch releases", revision: 14, epoch: 1, updatedAt: 1, modelId: null, mode: "observe",
  instructions: "", learning: false, discovery: false, vacation: false, timeZone: "America/Chicago", frequencyMinutes: 240,
  startHour: 8, endHour: 20, dailyMicroUsd: 250000, dailyCalls: 0, dailyTokens: 0, timeoutSeconds: 60,
};
const host = {
  persistentAgentsEnabled: true, agentsProtocol: 1 as const, routinesEnabled: true,
  agentFeatures: { hostId: agent.hostId, isolation: "verified" as const, reason: null, pendingStops: 0, override: null },
};
const remoteId = crypto.randomUUID();
const remote = remoteInstance({ ...host, agentFeatures: { ...host.agentFeatures, hostId: remoteId } });
const itemId = crypto.randomUUID();
const grantId = crypto.randomUUID();
const resourceId = crypto.randomUUID();
const sourceId = "a".repeat(22);
const digest = "c".repeat(64);
const policy = "Replace the clock. Both schedules will be paused. Observe only.";
const schedule = { kind: "cron" as const, expr: "0 8 * * 1-5" };
const routines: RoutinesState = {
  enabled: true, machineLabel: "Studio", activeRunTabId: null, runs: [], defaultWarnCostUsd: 2, defaultMaxCostUsd: 4,
  routines: [{ id: sourceId, name: "Legacy review", instructions: "Summarize changes", timeZone: "UTC", schedule,
    destination: { projectCwd: "/repo", workspace: "worktree" }, mode: "plan", model: null, thinkingLevel: null,
    spend: { warnUsd: null, maxUsd: null }, toolPolicy: { allow: ["read"], deny: [], lastReviewedAt: "", reviewedCatalog: [] },
    scripts: { pre: "", post: "" }, artifact: null, enabled: true, createdAt: "", nextRunAtMs: null, lastRunAtMs: null,
    lastRunTabId: null, notices: [], timeoutMinutes: null, notifications: DEFAULT_ROUTINE_NOTIFICATIONS }],
};
function page(owner = agent): AgentPage {
  return {
    hostId: owner.hostId, seq: 10, next: null, primary: null, primaryRevision: 0, agents: [owner],
    items: [{ id: itemId, agentId: owner.agentId, kind: "assignment", state: "active", summary: `Watch for ${owner.name}`,
      quote: "Check the release", urgent: false, revision: 3, updatedAt: 1, nextCheck: null, dueAt: null,
      condition: null, result: "Waiting for the release", evidence: ["release notes v1"] }],
    schedules: [{ kind: "agent", id: crypto.randomUUID(), agentId: owner.agentId, itemId, routineId: null,
      schedule, revision: 5, nextAt: 4000000000000, timeZone: "UTC", locked: true, enabled: true }],
    grants: [{ id: grantId, agentId: owner.agentId, actor: { kind: "operator", id: "operator" }, effect: "allow", verb: "read",
      resourceId, source: "project", fields: ["text"], expiresAt: null, revokedAt: null, revision: 1 }],
    resources: [{ id: resourceId, source: "project", label: "Release log", fields: ["text"] }],
    activity: [], messages: [], bindings: [], models: [], decisions: [], threads: [], knowledge: [], versions: [],
  };
}
const submitAgent = vi.fn<(command: Command, hostId?: string) => Promise<Receipt>>(async (command) => ({
  id: digest, revision: command.expectedRevision, status: "accepted", reason: policy, itemId,
}));
const runRoutineNow = vi.fn();
const refreshRoutines = vi.fn(async () => {});
let root: Root;
function render(work?: AgentPage) {
  act(() => root.render(work ? <AgentResponsibilities agent={work.agents[0]!} page={work} /> : <RoutinesView />));
}
function button(name: string) {
  const found = [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === name);
  if (!found) throw new Error(`No ${name} button`);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
function change(label: string, value: string) {
  const control = [...document.querySelectorAll("label")].find(l => l.textContent?.startsWith(label))?.control;
  if (!control) throw new Error(`No field: ${label}`);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
beforeEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  useStore.setState({ state: backendState(host), agentsByHost: { [agent.hostId]: page() }, routinesState: routines,
    routinesOpen: true, routinesInstanceId: null, routinesByInstance: {}, submitAgent, runRoutineNow, refreshRoutines,
    readChatModels: vi.fn(async () => ({ models: [], discovered: true, error: null })) });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

describe("Responsibilities and Routines", () => {
  it("requires a deadline for absence and never substitutes an unavailable source", async () => {
    const work = page();
    render(work);
    await click("Assign work");
    change("Responsibility", "Report missing sign-off");
    change("Condition", "missing");
    change("Permitted source", grantId);
    change("Text to match", "signed");
    expect(button("Assign").disabled).toBe(true);
    change("Deadline", "2099-01-31T14:00");
    render({ ...work, resources: [] });
    expect(document.body.textContent).toContain("Source unavailable");
    expect(button("Assign").disabled).toBe(true);
    render(work);
    await click("Assign");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 0,
      target: { hostId: agent.hostId, agentId: agent.agentId }, intent: { kind: "manageItem", action: "assign", value: {
        summary: "Report missing sign-off", quote: "Report missing sign-off", dueAt: new Date(2099, 0, 31, 14).getTime(), urgent: false,
        condition: { op: "missing", grantId, value: "signed" },
      } } }), agent.hostId);
  });

  it("shows evidence and lets the operator undo a direct commitment at the item revision", async () => {
    render(page());
    expect(document.body.textContent).toContain("Check the release");
    expect(document.body.textContent).toContain("release notes v1");
    await click("Undo");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3,
      intent: { kind: "manageItem", action: "undo", itemId } }), agent.hostId);
  });

  it("requires host policy review and a separate confirmation bound to the reviewed digest", async () => {
    render({ ...page(), schedules: [] });
    await click("Add schedule");
    await click("Transfer Routine");
    change("Independent Routine", sourceId);
    await click("Review transfer");
    expect(document.body.textContent).toContain(policy);
    expect(submitAgent).toHaveBeenCalledTimes(1);
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 0,
      intent: { kind: "manageSchedule", action: "dryRun", itemId, routineId: sourceId } }), agent.hostId);
    change("Independent Routine", "");
    expect(document.body.textContent).not.toContain("Confirm transfer");
    change("Independent Routine", sourceId);
    await click("Review transfer");
    submitAgent.mockResolvedValueOnce({ status: "conflict", id: digest, revision: 1, reason: "Policy changed", itemId });
    await click("Confirm transfer");
    expect(submitAgent).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 0,
      intent: { kind: "manageSchedule", action: "associate", itemId, routineId: sourceId, digest } }), agent.hostId);
    expect(document.body.textContent).toContain("Policy changed");
    expect(document.body.textContent).not.toContain("Confirm transfer");
  });

  it("keeps pause and stop available behind a closed Routine gate, without disabling one-off assignments", async () => {
    useStore.setState({ state: backendState({ ...host, routinesEnabled: false }) });
    render(page());
    expect(button("Assign work").disabled).toBe(false);
    await click("Manage schedule");
    expect(button("Run now").disabled).toBe(true);
    expect(button("Edit schedule").disabled).toBe(true);
    expect(button("Pause").disabled).toBe(false);
    await click("Stop");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5,
      intent: { kind: "manageSchedule", action: "stop", itemId } }), agent.hostId);
  });

  it("uses the draft for dry run, clears stale previews, and refuses to overwrite a concurrent edit", async () => {
    const work = page();
    render(work);
    await click("Manage schedule");
    await click("Edit schedule");
    change("Time zone", "Europe/Paris");
    await click("Dry run");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5,
      intent: { kind: "manageSchedule", action: "dryRun", itemId, value: { schedule, timeZone: "Europe/Paris", enabled: true, locked: true } } }), agent.hostId);
    expect(document.body.textContent).toContain(policy);
    change("Time zone", "UTC");
    expect(document.body.textContent).not.toContain(policy);
    render({ ...work, schedules: [{ ...work.schedules[0]!, revision: 6 }] });
    expect(document.body.textContent).not.toContain("Save schedule");
    expect(document.body.textContent).toContain("This work changed");
  });

  it("keeps a paused schedule paused when saving a revised cadence, and requires confirmation to delete it", async () => {
    const work = page();
    work.schedules[0]!.enabled = false;
    work.schedules[0]!.nextAt = null;
    render(work);
    await click("Manage schedule");
    await click("Edit schedule");
    change("Repeat", "daily");
    await click("Save schedule");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5,
      intent: { kind: "manageSchedule", action: "upsert", itemId,
        value: { schedule: { kind: "cron", expr: "0 8 * * *" }, timeZone: "UTC", enabled: false, locked: true } } }), agent.hostId);
    await click("Manage schedule");
    await click("Delete");
    expect(submitAgent).toHaveBeenCalledTimes(1);
    await click("Delete schedule");
    expect(submitAgent).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 5,
      intent: { kind: "manageSchedule", action: "delete", itemId } }), agent.hostId);
  });

  it("hides a retained source from the gallery and keeps unlink distinct from deletion", async () => {
    const work = page();
    work.schedules[0]!.routineId = sourceId;
    useStore.setState({ agentsByHost: { [agent.hostId]: work } });
    await act(async () => render());
    expect(document.body.textContent).not.toContain("Legacy review");
    expect(document.body.textContent).toContain("1 of 1 enabled");
    await click("Manage");
    expect(document.body.textContent).not.toContain("Delete");
    await click("Unlink Routine");
    await click("Unlink and keep paused");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5,
      intent: { kind: "manageSchedule", itemId, action: "unlink" } }), agent.hostId);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("routes history and manual checks to the joined owner and clears the dialog on disconnect", async () => {
    const work = page({ ...agent, hostId: remoteId, name: "Remote Tess" });
    remoteInstanceRequest.mockResolvedValueOnce({ ...work, activity: [{ agentId: agent.agentId, itemId, at: 1000, seq: 1, event: "schedule:skipped" }] });
    useStore.setState({ state: backendState({ ...host, remoteInstances: [remote] }), routinesInstanceId: remote.id,
      routinesByInstance: { [remote.id]: { ...routines, routines: [] } }, agentsByHost: { [agent.hostId]: page(), [remoteId]: work } });
    await act(async () => render());
    expect(document.body.textContent).toContain("Watch for Remote Tess");
    expect(document.body.textContent).not.toContain("Watch for Tess");
    await click("Manage");
    expect(refreshRoutines).toHaveBeenCalledWith(remote.id);
    await click("Run now");
    expect(submitAgent).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 5,
      target: { hostId: remoteId, agentId: agent.agentId }, intent: { kind: "manageSchedule", action: "run", itemId } }), remoteId);
    expect(runRoutineNow).not.toHaveBeenCalled();
    await click("History");
    expect(document.body.textContent).toContain("schedule:skipped");
    expect(getAgents).not.toHaveBeenCalled();
    act(() => useStore.setState({ state: backendState({ ...host, remoteInstances: [{ ...remote, status: "unreachable" }] }) }));
    expect(document.body.textContent).not.toContain("Watch for Remote Tess");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
