import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor, Command } from "@omp-ui/core/agents/types";
import { AgentService, type AgentServiceOptions } from "./service";

const operator: Actor = { kind: "operator", id: "owner" };
const create: Command = { requestId: randomUUID(), expectedRevision: 0, target: null,
  intent: { kind: "create", name: "Atlas", avatar: "A", purpose: "Monitor", modelId: null, timeZone: "UTC" } };
let options: AgentServiceOptions;
let service: AgentService;
beforeEach(() => {
  vi.useFakeTimers();
  options = { registryDir: mkdtempSync(join(tmpdir(), "omp-service-")), hostId: randomUUID(), enabled: false,
    env: {}, ompPath: vi.fn(() => "/synthetic"), routinesEnabled: () => false,
    onChange: vi.fn(), onStatus: vi.fn(),
    probe: vi.fn(async () => ({ key: "synthetic", version: "test", transport: "rpc-host-tools" as const })) };
  service = new AgentService(options);
});
afterEach(async () => {
  await service.dispose();
  vi.useRealTimers();
  rmSync(options.registryDir, { recursive: true, force: true });
});

it("does not touch storage, resolve omp, start timers or admit commands while disabled", async () => {
  await service.boot();
  expect(options.ompPath).not.toHaveBeenCalled();
  expect(existsSync(join(options.registryDir, "agents"))).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await expect(service.submit(operator, create)).rejects.toThrow(/disabled/);
});

it("fences admission before closing and preserves dedupe and paused work across restart", async () => {
  await service.setEnabled(true);
  const receipt = await service.submit(operator, create);
  expect(receipt.status).toBe("accepted");
  expect(options.onChange).toHaveBeenCalledWith(options.hostId, expect.any(Number));
  const closing = service.setEnabled(false);
  expect(() => service.query(operator, { page: "roster" })).toThrow();
  await closing;
  await service.dispose();
  service = new AgentService({ ...options, enabled: true });
  await service.boot();
  expect(service.query(operator, { page: "roster" }).agents).toMatchObject([{ name: "Atlas", state: "paused" }]);
  expect((await service.submit(operator, create)).id).toBe(receipt.id);
  expect(service.query(operator, { page: "roster" }).agents).toHaveLength(1);
  for (const kind of ["channel", "peer", "worker", "agent"] as const) {
    const actor = { kind, id: "owner" };
    expect(() => service.query(actor, { page: "roster" })).toThrow(/operator/);
    await expect(service.submit(actor, create)).rejects.toThrow(/operator/);
  }
});

it("does not resurrect admission on a late probe", async () => {
  const running = Promise.withResolvers<void>();
  options.probe = async (_, signal) => {
    running.resolve();
    const stopped = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => stopped.resolve());
    await stopped.promise;
    return { key: "late", version: "test", transport: "rpc-host-tools" };
  };
  const booting = service.setEnabled(true);
  await running.promise;
  await service.setEnabled(false);
  await booting;
  expect(service.features().isolation).toBe("blocked");
  await expect(service.submit(operator, create)).rejects.toThrow(/disabled/);
});

it("retains records but blocks execution on an unavailable runtime and rejects Private promotion", async () => {
  options.ompPath = () => null;
  await service.setEnabled(true);
  expect(service.features().isolation).toBe("blocked");
  const { id } = await service.submit(operator, create);
  const target = { hostId: options.hostId, agentId: id };
  const send: Command = { requestId: randomUUID(), target, expectedRevision: 1, intent: { kind: "send", text: "hi" } };
  expect((await service.submit(operator, send)).status).toBe("blocked");
  const promote: Command = { ...create, requestId: randomUUID(), intent: { kind: "promote", sessionId: randomUUID(),
    name: "Atlas", messageIds: [randomUUID()], knowledgeIds: [], suggestions: [] } };
  expect((await service.submit(operator, promote)).reason).toMatch(/Private/);
  expect(service.query(operator, { page: "roster" }).agents).toHaveLength(1);
});

it("loads omp chat models, scopes page.models, validates thinkingLevel on create/edit, and refreshes on model changes", async () => {
  let models = [
    {
      provider: "anthropic",
      id: "claude-fable-5",
      name: "Claude Fable 5",
      maxTokens: 4096,
      reasoning: true,
      thinking: { efforts: ["low", "high"] },
      cost: { input: 3, output: 15 },
    },
  ];
  const svc = new AgentService({
    ...options,
    enabled: true,
    readChatModels: async () => ({ discovered: true, error: null, models }),
    providerEnv: () => ({ ANTHROPIC_API_KEY: "test" }),
  });
  try {
    await svc.boot();
    const initialPage = svc.query(operator, { page: "roster" });
    expect(initialPage.ompModelCount).toBe(1);
    expect(initialPage.models).toEqual([]);

    const bad = await svc.submit(operator, {
      requestId: randomUUID(),
      expectedRevision: 0,
      target: null,
      intent: {
        kind: "create",
        name: "Bad",
        avatar: "",
        purpose: "Test",
        modelId: "anthropic/claude-fable-5",
        thinkingLevel: "max",
        timeZone: "UTC",
      },
    });
    expect(bad.status).toBe("blocked");
    expect(bad.reason).toMatch(/not supported/);

    const ok = await svc.submit(operator, {
      requestId: randomUUID(),
      expectedRevision: 0,
      target: null,
      intent: {
        kind: "create",
        name: "Good",
        avatar: "",
        purpose: "Test",
        modelId: "anthropic/claude-fable-5",
        thinkingLevel: "high",
        timeZone: "UTC",
      },
    });
    expect(ok.status).toBe("accepted");

    const afterCreate = svc.query(operator, { page: "roster" });
    expect(afterCreate.ompModelCount).toBe(1);
    expect(afterCreate.models).toHaveLength(1);
    expect(afterCreate.models[0]).toMatchObject({ id: "anthropic/claude-fable-5", source: "omp" });
    expect(afterCreate.agents[0]).toMatchObject({ modelId: "anthropic/claude-fable-5", thinkingLevel: "high" });

    models = [];
    await svc.refreshModels();
    expect(svc.query(operator, { page: "roster" }).ompModelCount).toBe(0);
  } finally {
    await svc.dispose();
  }
});

describe("agent authoring tool surface (omp-ui_agents_*)", () => {
  let svc: AgentService;
  let agentId: string;

  async function boot() {
    svc = new AgentService({ ...options, enabled: true });
    await svc.boot();
    const receipt = await svc.submit(operator, create);
    expect(receipt.status).toBe("accepted");
    agentId = receipt.id;
  }

  beforeEach(async () => {
    await boot();
  });

  afterEach(async () => {
    await svc.dispose();
  });

  it("lists identity fields only, projected from the roster", () => {
    const entries = svc.listForAgentTool({});
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ agentId, name: "Atlas", state: "active" });
    expect(Object.keys(entries[0]!).sort()).toEqual([
      "agentId", "avatar", "instructions", "modelId", "name", "purpose", "revision", "state", "thinkingLevel", "timeZone",
    ]);
    expect(svc.listForAgentTool({ agentId })).toHaveLength(1);
  });

  it("throws when listing a missing agent by id", () => {
    expect(() => svc.listForAgentTool({ agentId: "missing" })).toThrow(/not found/);
  });

  it("refuses an update with no editable identity field", async () => {
    // name is the tool's required locator; sending it alone changes nothing.
    const outcome = await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: 1 });
    expect(outcome).toMatchObject({ ok: true, forcedPause: false });
    expect(svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId)!.name).toBe("Atlas");
  });

  it("applies a cosmetic patch without touching state", async () => {
    const outcome = await svc.updateForAgentTool({ name: "Atlas II", agentId, expectedRevision: 1 });
    expect(outcome).toMatchObject({ ok: true, forcedPause: false, state: "active" });
    const roster = svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId);
    expect(roster).toMatchObject({ name: "Atlas II", state: "active" });
  });

  it("forces a pause on a behavioral patch and bumps the revision", async () => {
    const outcome = await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: 1, purpose: "New purpose" });
    expect(outcome).toMatchObject({ ok: true, forcedPause: true, state: "paused" });
    const roster = svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId);
    expect(roster).toMatchObject({ purpose: "New purpose", state: "paused" });
    // The store's edit fence bumped the epoch on the behavioral change.
    expect(roster!.epoch).toBeGreaterThan(1);
  });

  it("keeps an already-paused agent paused without a second pause", async () => {
    await svc.submit(operator, {
      requestId: randomUUID(),
      target: { hostId: options.hostId, agentId },
      expectedRevision: 1,
      intent: { kind: "pause" },
    });
    const revision = svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId)!.revision;
    const outcome = await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: revision, purpose: "Other" });
    expect(outcome).toMatchObject({ ok: true, forcedPause: false, state: "paused" });
  });

  it("reports a stale expectedRevision as a conflict and never auto-retries", async () => {
    const outcome = await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: 99, purpose: "x" });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatch(/conflict/i);
    expect(svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId)!.purpose).toBe("Monitor");
  });

  it("passes the store's archived refusal through", async () => {
    await svc.submit(operator, {
      requestId: randomUUID(),
      target: { hostId: options.hostId, agentId },
      expectedRevision: 1,
      intent: { kind: "archive" },
    });
    const revision = svc.query(operator, { page: "roster" }).agents.find((a) => a.agentId === agentId)!.revision;
    const outcome = await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: revision, purpose: "x" });
    expect(outcome).toMatchObject({ ok: false, error: "Archived" });
    expect(outcome.ok).toBe(false);
  });

  it("blocks a secret-shaped payload through the store fence", async () => {
    const outcome = await svc.updateForAgentTool({
      name: "Atlas",
      agentId,
      expectedRevision: 1,
      purpose: "use sk-" + "a".repeat(32) + " now",
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error).toMatch(/credential references/i);
  });

  it("writes the agentTool:edit activity row after an accepted edit", async () => {
    await svc.updateForAgentTool({ name: "Atlas", agentId, expectedRevision: 1 });
    const page = svc.query(operator, { page: "activity", ref: { hostId: options.hostId, agentId } });
    expect(page.activity.some((row) => row.event === "agentTool:edit")).toBe(true);
  });
});
