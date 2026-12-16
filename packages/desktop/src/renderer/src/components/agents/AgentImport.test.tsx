// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { previewImport, type ImportPreview } from "@omp-ui/core/agents/import";
import type { AgentPage, AgentSummary, Command, Receipt } from "@omp-ui/core/agents/types";
import { backendState, remoteInstance } from "../../test/fixtures";
import { useStore } from "../../store";
import { AgentImport } from "./AgentImport";
import { AgentsView } from "./AgentsView";

const { backendFor, getAgents } = vi.hoisted(() => {
  const getAgents = vi.fn<() => Promise<AgentPage>>();
  return { getAgents, backendFor: vi.fn<(instanceId: string | null) => { getAgents: typeof getAgents }>(() => ({ getAgents })) };
});
vi.mock("../../backend", () => ({ backend: {}, backendFor }));

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const initial = useStore.getState();
const local = crypto.randomUUID();
const remote = crypto.randomUUID();
const agentId = crypto.randomUUID();
const submit = vi.fn<(command: Command, hostId?: string) => Promise<Receipt>>();
const finish = vi.fn();
let root: Root;
let container: HTMLDivElement;

function mount(hostId = local) {
  const features = { hostId: local, isolation: "verified" as const, pendingStops: 0, override: null, reason: null };
  const agent: AgentSummary = {
    hostId, agentId, name: "Atlas", state: "paused", revision: 7, epoch: 0, homeId: crypto.randomUUID(), updatedAt: 0,
    avatar: "A", purpose: "", instructions: "", modelId: null, mode: "observe", learning: false, discovery: false, vacation: false,
    timeZone: "UTC", frequencyMinutes: 240, startHour: 8, endHour: 20, dailyMicroUsd: 0, dailyCalls: 0, dailyTokens: 0, timeoutSeconds: 300,
  };
  const page: AgentPage = { hostId, agents: [agent], primary: null, primaryRevision: 0, seq: 1, next: null,
    items: [], bindings: [], grants: [], decisions: [], threads: [], messages: [], activity: [], resources: [], models: [],
    schedules: [], versions: [], knowledge: [] };
  useStore.setState({ state: backendState({ persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: features,
    remoteInstances: [remoteInstance({ id: "joined", persistentAgentsEnabled: true, agentsProtocol: 1, agentFeatures: { ...features, hostId: remote } })] }),
    agentsByHost: { [hostId]: page }, submitAgent: submit });
  act(() => root.render(<AgentImport hostId={hostId} onFinish={finish} />));
  return page;
}

function file(path: string, content: string | number[], folder = false) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : Uint8Array.from(content);
  const input = new File([bytes], folder ? path.split("/").at(-1)! : path);
  // jsdom's File lacks the Blob.arrayBuffer method used by Chromium.
  return Object.assign(input, { arrayBuffer: vi.fn(async () => bytes.buffer) });
}

function nested(path: string, text: string) {
  return Object.defineProperty(file(path, text, true), "webkitRelativePath", { value: path });
}

async function pick(files: File[], folder = false) {
  const input = container.querySelector<HTMLInputElement>(folder ? "input[webkitdirectory]" : 'input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

function button(label: string) {
  const result = Array.from(container.querySelectorAll("button")).find(b => b.textContent?.startsWith(label));
  if (!result) throw new Error(`Missing ${label}`);
  return result;
}
function check() { act(() => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()); }
function choose(value: string) {
  const select = container.querySelector("select")!;
  act(() => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
function nameAgent() {
  const input = container.querySelector<HTMLInputElement>("input:not([type])")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Beacon");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function receipt(id: string, revision: number): Receipt { return { id, revision, status: "accepted", itemId: null, reason: null }; }
function respond(page: AgentPage, preview: ImportPreview) {
  submit.mockResolvedValueOnce(receipt(preview.digest, 7));
  getAgents.mockResolvedValueOnce({ ...page, importPreview: preview });
}

beforeEach(() => {
  vi.clearAllMocks();
  submit.mockReset(); getAgents.mockReset();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useStore.setState(initial, true);
});

describe("Agent import", () => {
  it.each(["../SOUL.md", "/SOUL.md", "profile/../SOUL.md", "C:/SOUL.md", "profile/skills/../SKILL.md"])("rejects %s before reading bytes", async path => {
    mount();
    const bad = nested(path, "Do not read");
    await pick([bad], true);
    expect(bad.arrayBuffer).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("preflights the full selection for mixed roots, duplicates and size limits", async () => {
    mount();
    const first = nested("export/SOUL.md", "Read later");
    for (const bad of [nested("other/memories/USER.md", "Another user"), nested("export/SOUL.md", "Duplicate"),
      Object.defineProperty(nested("export/memories/USER.md", "Too large"), "size", { value: 1024 ** 2 + 1 })]) {
      await pick([first, bad], true);
      expect(container.querySelector('[role="alert"]')).not.toBeNull();
    }
    expect(first.arrayBuffer).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("rejects malformed UTF-8 instead of uploading replacement characters or a partial selection", async () => {
    mount();
    choose("openclaw");
    await pick([file("SOUL.md", "Valid first file"), file("USER.md", [0xc3, 0x28])]);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("UTF-8");
    expect(container.textContent).not.toContain("Valid first file");
    expect(submit).not.toHaveBeenCalled();
    expect(getAgents).not.toHaveBeenCalled();
  });

  it("reviews sanitized folder contents locally, binds the diff to a paused remote agent, skips duplicates and undoes by receipt revision", async () => {
    const page = mount(remote);
    const files = [
      { name: "SOUL.md", text: "Keep me\napi_key=sk-abcdefghijklmnopqrstuv" },
      { name: "memories/USER.md", text: "Likes maps" },
      { name: "memories/MEMORY.md", text: "Always use UTC" },
    ];
    const localPreview = previewImport(files, "hermes");
    const [changed, duplicate, fresh] = localPreview.items;
    const preview: ImportPreview = { ...localPreview, digest: "a".repeat(64), items: [
      { ...changed!, status: "conflict", before: "Old text" }, { ...duplicate!, status: "duplicate" }, fresh!,
    ] };
    respond(page, preview);
    await pick(files.map(f => nested(`export/${f.name}`, f.text)), true);
    expect(container.textContent).toContain("[REDACTED]");
    expect(container.textContent).not.toContain("sk-abcdefghijklmnopqrstuv");
    choose(agentId);
    expect(button("Compare").disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
    check();
    await act(async () => button("Compare").click());
    expect(submit).toHaveBeenCalledWith({ requestId: expect.any(String), target: { hostId: remote, agentId }, expectedRevision: 7,
      intent: { kind: "previewImport", format: "hermes", files: localPreview.files } }, remote);
    expect(JSON.stringify(submit.mock.calls)).not.toContain("sk-abcdefghijklmnopqrstuv");
    expect(backendFor).toHaveBeenCalledWith("joined");
    expect(container.textContent).toContain("Old text");
    expect(container.textContent).toContain(changed!.text);
    expect(container.textContent).toContain("Identical");
    check();
    expect(button("Import selected").disabled).toBe(true);
    choose("skip");
    expect(button("Import selected (1)").disabled).toBe(false);
    choose("replace");
    submit.mockResolvedValueOnce(receipt(agentId, 8));
    await act(async () => button("Import selected (2)").click());
    expect(submit).toHaveBeenLastCalledWith({ requestId: expect.any(String), target: { hostId: remote, agentId }, expectedRevision: 7,
      intent: { kind: "confirmImport", digest: preview.digest, name: "Atlas", selected: [changed!.id, fresh!.id], replace: [changed!.id] } }, remote);
    expect(finish).not.toHaveBeenCalled();
    submit.mockResolvedValueOnce(receipt(agentId, 9));
    await act(async () => button("Undo import").click());
    expect(submit).toHaveBeenLastCalledWith({ requestId: expect.any(String), target: { hostId: remote, agentId }, expectedRevision: 8,
      intent: { kind: "confirmImport", digest: preview.digest, name: "Atlas", selected: [], replace: [], undo: true } }, remote);
    expect(container.textContent).toContain("Undo complete");
  });

  it("keeps the first import mounted across the workspace refresh and undoes it on the original host", async () => {
    const imported = mount(remote);
    const empty = { ...imported, agents: [] };
    act(() => {
      useStore.setState({ agentsByHost: { [remote]: empty }, refreshAgents: vi.fn(async () => {}) });
      useStore.getState().openAgents({ page: "queue" }, remote);
      root.render(<AgentsView />);
    });
    act(() => button("Import").click());
    const preview = previewImport([{ name: "SOUL.md", text: "Use UTC" }], "hermes");
    respond(empty, preview);
    await pick([file("SOUL.md", "Use UTC")]);
    nameAgent(); check();
    await act(async () => button("Compare").click());
    check();
    const confirmation = Promise.withResolvers<Receipt>();
    submit.mockImplementationOnce(async () => {
      useStore.setState({ agentsByHost: { [remote]: imported }, agentsPage: imported });
      return confirmation.promise;
    });
    await act(async () => button("Import selected").click());
    expect(container.textContent).toContain("Waiting for the host");
    await act(async () => confirmation.resolve(receipt(agentId, 7)));
    expect(container.textContent).toContain("Imported into Beacon");
    submit.mockImplementationOnce(async () => {
      useStore.setState({ agentsByHost: { [remote]: empty }, agentsPage: empty });
      return receipt(agentId, 0);
    });
    await act(async () => button("Undo import").click());
    expect(submit).toHaveBeenLastCalledWith({ requestId: expect.any(String), target: null, expectedRevision: 7,
      intent: { kind: "confirmImport", digest: preview.digest, name: "Beacon", selected: [], replace: [], undo: true } }, remote);
    expect(container.textContent).toContain("Undo complete");
  });

  it("does not fetch a preview through an instance reassigned while comparison was in flight", async () => {
    mount(remote);
    await pick([file("SOUL.md", "Use UTC")]);
    nameAgent(); check();
    const comparison = Promise.withResolvers<Receipt>();
    submit.mockReturnValueOnce(comparison.promise);
    await act(async () => button("Compare").click());
    await act(async () => {
      useStore.setState(s => ({ state: { ...s.state!, remoteInstances: [remoteInstance({ id: "joined" })] } }));
      comparison.resolve(receipt("a".repeat(64), 0));
    });
    expect(getAgents).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("disconnected");
  });

  it("invalidates a reviewed comparison when the paused agent changes", async () => {
    const page = mount();
    const preview = previewImport([{ name: "SOUL.md", text: "Use UTC" }], "hermes");
    await pick([file("SOUL.md", "Use UTC")]);
    choose(agentId); check();
    respond(page, preview);
    await act(async () => button("Compare").click());
    check();
    expect(button("Import selected").disabled).toBe(false);
    act(() => useStore.setState({ agentsByHost: { [local]: { ...page, agents: [{ ...page.agents[0]!, revision: 8 }] } } }));
    expect(button("Import selected").disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("changed after comparison");
  });

  it("opens the original agent without offering to undo an earlier import on a repeated snapshot", async () => {
    const page = mount();
    const preview = previewImport([{ name: "SOUL.md", text: "Use UTC" }], "hermes");
    await pick([file("SOUL.md", "Use UTC")]);
    nameAgent(); check();
    respond(page, preview);
    await act(async () => button("Compare").click());
    check();
    submit.mockResolvedValueOnce({ ...receipt(agentId, 7), status: "duplicate" });
    await act(async () => button("Import selected").click());
    expect(container.textContent).toContain("Already imported");
    expect(container.textContent).not.toContain("Undo import");
    act(() => button("Open agent").click());
    expect(finish).toHaveBeenCalledWith(agentId);
  });

  it("refuses a swapped host preview and opens a new agent only after a reviewed OpenClaw confirmation", async () => {
    const page = mount();
    choose("openclaw");
    const preview = previewImport([{ name: "IDENTITY.md", text: "Synthetic identity" }], "openclaw");
    await pick([file("IDENTITY.md", "Synthetic identity")]);
    nameAgent(); check();
    for (const wrong of [{ ...page, hostId: remote, importPreview: preview },
      { ...page, importPreview: { ...preview, sourceDigest: "b".repeat(64) } },
      { ...page, importPreview: { ...preview, digest: "c".repeat(64) } }]) {
      submit.mockResolvedValueOnce(receipt(preview.digest, 0));
      getAgents.mockResolvedValueOnce(wrong);
      await act(async () => button("Compare").click());
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("preview changed");
    }
    expect(backendFor).toHaveBeenCalledWith(null);
    respond(page, preview);
    await act(async () => button("Compare").click());
    expect(button("Import selected").disabled).toBe(true);
    check();
    submit.mockResolvedValueOnce(receipt(agentId, 1));
    await act(async () => button("Import selected").click());
    expect(submit).toHaveBeenLastCalledWith({ requestId: expect.any(String), target: null, expectedRevision: 0,
      intent: { kind: "confirmImport", digest: preview.digest, name: "Beacon", selected: [preview.items[0]!.id], replace: [] } }, local);
    act(() => button("Open agent").click());
    expect(finish).toHaveBeenCalledWith(agentId);
  });
});
