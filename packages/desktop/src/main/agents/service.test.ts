import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
