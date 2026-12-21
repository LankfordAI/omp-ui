// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPage, AgentSummary, Command, Receipt } from "@omp-ui/core/agents/types";
import { backendState } from "../../test/fixtures";
import { useStore } from "../../store";
import { AgentHome } from "./AgentHome";

vi.mock("../../backend", () => ({ backend: {}, backendFor: () => ({}), displayMessage: (e: unknown) => String(e) }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useStore.getState();
const submit = vi.fn<(command: Command, hostId?: string) => Promise<Receipt>>();
const hostId = crypto.randomUUID();
const agentId = crypto.randomUUID();
const modelId = crypto.randomUUID();
const ref = { hostId, agentId };
let agent: AgentSummary;
let page: AgentPage;
let root: Root;
let el: HTMLDivElement;

beforeEach(() => {
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  agent = { ...ref, revision: 7, epoch: 4, homeId: crypto.randomUUID(), updatedAt: Date.now(), state: "active",
    name: "Dana", avatar: "D", purpose: "Prepare the handover", instructions: "", modelId, mode: "observe",
    learning: true, discovery: true, vacation: false, timeZone: "UTC", frequencyMinutes: 240, startHour: 8,
    endHour: 20, dailyMicroUsd: 0, dailyCalls: 0, dailyTokens: 0, timeoutSeconds: 300 };
  page = { hostId, seq: 1, next: null, primary: null, primaryRevision: 3, agents: [agent], grants: [], bindings: [],
    threads: [], messages: [], items: [], decisions: [], schedules: [], knowledge: [], versions: [], activity: [],
    models: [{ id: modelId, model: "Writer", account: "Work", inputMicroUsdPerMillion: null, outputMicroUsdPerMillion: null, maxTokens: 1024 }],
    resources: [{ source: "project", label: "Release notes", id: crypto.randomUUID(), fields: ["text"] }] };
  submit.mockReset().mockResolvedValue({ status: "accepted", id: crypto.randomUUID(), itemId: null, revision: 8, reason: null });
  useStore.setState({ state: backendState({ persistentAgentsEnabled: true, agentsProtocol: 1,
    agentFeatures: { hostId, override: null, isolation: "verified", reason: null, pendingStops: 0 } }),
    agentsView: { page: "team", ref, threadId: null, itemId: null }, agentsPage: page, agentsByHost: { [hostId]: page }, submitAgent: submit });
});

afterEach(() => {
  act(() => root.unmount());
  el.remove();
  useStore.setState(initial, true);
});

function render() {
  act(() => root.render(<AgentHome agent={agent} page={page} />));
}
function button(name: string) {
  const target = Array.from(el.querySelectorAll("button")).find(b => (b.getAttribute("aria-label") ?? b.textContent) === name);
  if (!target) throw new Error(`No button: ${name}`);
  return target;
}
async function click(name: string) {
  await act(async () => button(name).click());
}
function input(selector: string, value: string) {
  const control = el.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

describe("Selected agent", () => {
  it("allows a direct message while paused, keeps rejected text, and clears drafts on revocation", async () => {
    agent.state = "paused";
    submit.mockResolvedValueOnce({ status: "blocked", reason: "Model offline", id: agentId, itemId: null, revision: 7 });
    render();
    input("textarea", "Private handover");
    await click("Send");
    expect(submit.mock.calls[0]![0]).toMatchObject({ expectedRevision: 7, intent: { kind: "send", threadId: agent.homeId, text: "Private handover" } });
    expect(submit.mock.calls[0]![0].target).toEqual(ref);
    expect(el.querySelector("textarea")?.value).toBe("Private handover");
    expect(el.querySelector('[role="alert"]')?.textContent).toBe("Model offline");
    agent = { ...agent, epoch: 5 };
    render();
    expect(el.querySelector("textarea")?.value).toBe("");
    agent = { ...agent, state: "archived" };
    render();
    expect(el.querySelector("textarea")).toBeNull();
    await click("Restore to paused");
    expect(submit.mock.lastCall![0].intent.kind).toBe("restore");
  });

  it("never carries selected fields to another resource or schedules anything before operator confirmation", async () => {
    const second = { ...page.resources[0]!, id: crypto.randomUUID(), source: "vault" as const };
    page.resources.push(second);
    render();
    await click("Set up first task");
    input("select", page.resources[0]!.id);
    act(() => el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    input("select", second.id);
    expect(button("Confirm access").disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    act(() => el.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await click("Confirm access");
    expect(submit.mock.lastCall![0].intent).toEqual({ kind: "grant", grant: {
      resourceId: second.id, source: "vault", verb: "read", effect: "prompt", fields: ["text"], expiresAt: null,
    } });
    await click("Continue to first task");
    input("form textarea", "Review notes");
    expect(button("Confirm assignment").disabled).toBe(true);
    input('input[type="datetime-local"]', "2099-02-01T12:00");
    expect(submit).toHaveBeenCalledTimes(1);
    await click("Confirm assignment");
    expect(submit.mock.lastCall![0]).toMatchObject({ expectedRevision: 0, intent: { kind: "manageItem", action: "assign",
      value: { quote: "Review notes", dueAt: new Date(2099, 1, 1, 12).getTime() } } });
  });

  it("warns about unknown cost and edits learning without changing discovery or vacation", async () => {
    render();
    await click("Settings");
    expect(el.textContent).toContain("Cost unknown");
    expect(el.textContent).toContain("Automatic model calls blocked");
    await click("Learning");
    expect(button("Discovery").getAttribute("aria-checked")).toBe("true");
    expect(button("Vacation").getAttribute("aria-checked")).toBe("false");
    await click("Save settings");
    expect(submit.mock.lastCall![0].intent).toEqual({ kind: "edit", patch: { learning: false } });
  });

  it("lets Settings pick an omp model and thinking level and resets thinking when switching to a non-reasoning model", async () => {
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
        {
          provider: "local",
          id: "plain-model",
          name: "Plain Model",
          reasoning: false,
        },
      ],
    }));
    useStore.setState({ readChatModels });
    render();
    await click("Settings");

    // Open ModelPalette from the ModelThinkingCapsule left segment
    const modelBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Model:"),
    )!;
    await act(async () => modelBtn.click());
    const anthropicTab = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.getAttribute("title") === "anthropic",
    )!;
    await act(async () => anthropicTab.click());
    const claudeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Claude Fable 5"),
    )!;
    await act(async () => claudeBtn.click());

    // Open Thinking segment and pick "high"
    const thinkBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Thinking level:"),
    )!;
    await act(async () => thinkBtn.click());
    const highItem = Array.from(document.body.querySelectorAll('[role="menuitemradio"]')).find((b) =>
      b.textContent?.includes("high"),
    ) as HTMLButtonElement;
    await act(async () => highItem.click());

    await click("Save settings");
    expect(submit.mock.lastCall![0].intent).toEqual({
      kind: "edit",
      patch: { modelId: "anthropic/claude-fable-5", thinkingLevel: "high" },
    });

    // Switch to Plain Model (no thinking efforts) -> clears thinkingLevel to null
    const updatedModelBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Model:"),
    )!;
    await act(async () => updatedModelBtn.click());
    const localTab = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.getAttribute("title") === "local",
    )!;
    await act(async () => localTab.click());
    const plainBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Plain Model"),
    )!;
    await act(async () => plainBtn.click());

    await click("Save settings");
    expect(submit.mock.lastCall![0].intent).toEqual({
      kind: "edit",
      patch: { modelId: "local/plain-model" },
    });
  });

  it("keeps skill revisions distinct and confirms permanent deletion", async () => {
    const skill = { id: crypto.randomUUID(), agentId, kind: "skill" as const, title: "Handover", text: "Latest", enabled: true, revision: 4, updatedAt: 1 };
    page.knowledge.push(skill);
    page.versions.push({ ...skill, revision: 2, text: "Earlier" }, { ...skill, id: crypto.randomUUID(), text: "Other skill" });
    render();
    await click("Memory");
    expect(el.textContent).not.toContain("Latest");
    await click("Skills");
    expect(el.textContent).not.toContain("Other skill");
    act(() => el.querySelectorAll("summary").forEach(summary => summary.click()));
    expect(el.textContent).toContain("Earlier");
    await click("Revert to version 2");
    expect(submit.mock.lastCall![0]).toMatchObject({ expectedRevision: 4, intent: { kind: "revert", id: skill.id, version: 2 } });
    await click("Forget");
    expect(el.textContent).toContain("transcripts");
    expect(submit).toHaveBeenCalledTimes(1);
    await click("Confirm forget");
    expect(submit.mock.lastCall![0]).toMatchObject({ expectedRevision: 4, intent: { kind: "forget", id: skill.id } });
  });

  it("does not redirect to a late topic when the selected agent changes", async () => {
    render();
    await click("Topics");
    input('input[aria-label="Topic title"]', "Review");
    // Switch synchronously before the receipt's promise continuation runs.
    act(() => button("Start topic").click());
    expect(submit.mock.lastCall![0].intent).toEqual({ kind: "startTopic", title: "Review" });
    agent = { ...agent, agentId: crypto.randomUUID(), homeId: crypto.randomUUID() };
    render();
    await act(async () => { await submit.mock.results[0]!.value; });
    expect(useStore.getState().agentsView?.threadId).toBeNull();
    expect(button("Home")).toBeTruthy();
  });

  it("renders agent replies as Markdown instead of literal syntax", () => {
    page.messages.push({
      id: crypto.randomUUID(),
      seq: 1,
      threadId: agent.homeId,
      role: "agent",
      text: "### Source Gaps\n\n- **IRE / BoomTown**: No `TECH` source granted.",
      at: Date.now(),
      sources: [],
      originSessionId: null,
      epoch: agent.epoch,
    });
    render();
    expect(el.querySelector("h3")?.textContent).toBe("Source Gaps");
    expect(el.querySelector("strong")?.textContent).toBe("IRE / BoomTown");
    expect(el.querySelector("code")?.textContent).toBe("TECH");
    expect(el.textContent).not.toContain("### Source Gaps");
    expect(el.textContent).not.toContain("**IRE / BoomTown**");
  });

  it("starts with the inspector drawer closed while keeping the icon strip interactive, and keeps Connections deduplicated from Settings", async () => {
    render();
    // Permanent icon strip is always mounted, drawer starts closed
    expect(el.querySelector('[role="tablist"]')).not.toBeNull();
    expect(el.querySelector('button[aria-label="Close inspector"]')).toBeNull();

    // Open Connections: Android alerts connect form stays tucked behind progressive disclosure
    await click("Connections");
    expect(el.querySelector('button[aria-label="Close inspector"]')).not.toBeNull();
    expect(el.textContent).toContain("Resource access");
    expect(el.textContent).toContain("Channels & alerts");
    expect(el.textContent).not.toContain("Device label");
    const addChannel = Array.from(el.querySelectorAll("button")).find(b => b.textContent?.includes("Add channel or alert"))!;
    await act(async () => addChannel.click());
    expect(el.textContent).toContain("Device label");

    // Open Settings: no duplicate Resource access / Channels & alerts / Workers & peers sections
    await click("Settings");
    expect(el.textContent).toContain("Identity & instructions");
    expect(el.textContent).not.toContain("Channels & alerts");
    expect(el.textContent).toContain("Open Connections");

    // Re-clicking active strip tab collapses the drawer
    await click("Settings");
    expect(el.querySelector('button[aria-label="Close inspector"]')).toBeNull();
  });
});
