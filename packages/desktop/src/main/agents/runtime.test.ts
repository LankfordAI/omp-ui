import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { supportsIsolatedAgentStorage } from "@omp-ui/core/agents/launch";
import { AgentStore } from "@omp-ui/core/agents/store";
import type { AgentIntent } from "@omp-ui/core/agents/types";
import { AgentRuntime, scopedInput } from "./runtime";
import { Commitments } from "./commitments";
import { ModelCatalog } from "./catalog";
import { AgentSources } from "./sources";

const isolated = supportsIsolatedAgentStorage();

function fixture() {
  // Only the native binding expands a short (8.3) temp spelling on Windows.
  const registryDir = realpathSync.native(mkdtempSync(join(tmpdir(), "agent-runtime-")));
  const hostId = randomUUID();
  const store = new AgentStore({ registryDir, hostId });
  onTestFinished(() => {
    store.close();
    rmSync(registryDir, { recursive: true, force: true });
  });
  const operator = { kind: "operator", id: "operator" } as const;
  const env = { OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "inert", account: "synthetic",
    endpoint: "http://127.0.0.1:9999/v1/chat/completions", credentialRef: "OMP_UI_AGENT_KEY_STUB" }]),
    OMP_UI_AGENT_KEY_STUB: "inert-account-secret" };
  const catalog = new ModelCatalog(env);
  const { id } = store.apply(operator, { target: null, expectedRevision: 0, requestId: randomUUID(),
    intent: { kind: "create", name: "Atlas", purpose: "Monitor", avatar: "A", timeZone: "UTC", modelId: catalog.available()[0].id } }, 1);
  const ref = { hostId, agentId: id };
  const now = () => 100;
  const sources = new AgentSources({ env, projects: () => [], store });
  const apply = (intent: AgentIntent, expectedRevision = 1) => store.apply(operator,
    { target: ref, expectedRevision, requestId: randomUUID(), intent }, now());
  return { apply, ref, operator, store, options: { now, registryDir, store, sources, catalog,
    commitments: new Commitments(store, now), enabled: () => true, routinesEnabled: () => false,
    permits: () => true, ompPath: () => "/fixture/omp" } };
}

it("limits Home context to the newest eligible messages and keeps new topics clean", () => {
  const { store, apply, ref, operator } = fixture();
  for (let index = 0; index < 24; index++) apply({ kind: "send", text: `message-${index}` });
  apply({ kind: "send", text: "borrowed-secret", contextIds: [randomUUID()] });
  store.db.exec("UPDATE executions SET status='delivered'");
  apply({ kind: "send", text: "current" });
  apply({ kind: "send", text: "queued-later" });
  apply({ kind: "startTopic", title: "topic", text: "new-topic" });
  const owner = store.snapshot(operator, { page: "agent", ref }).agents[0];
  const runs = store.claimDue(100, 10);
  const home = runs.find((run) => run.threadId === owner.homeId)!;
  const topic = runs.find((run) => run.threadId !== owner.homeId)!;
  const input = scopedInput(store, owner, home, []);
  expect(Buffer.byteLength(input)).toBeLessThanOrEqual(32768);
  expect(input).not.toMatch(/borrowed-secret|new-topic|queued-later/);
  expect(JSON.parse(input).history.map((row: { text: string }) => row.text)).toEqual(Array.from({ length: 20 }, (_, i) => `message-${i + 4}`));
  expect(scopedInput(store, owner, topic, [])).not.toContain("message-");
});

it("redeems a direct operator read once, without a second inference or autonomous allowance", async () => {
  vi.useFakeTimers({ now: 100 });
  onTestFinished(() => { vi.useRealTimers(); });
  const { options, apply, store, operator, ref } = fixture();
  const root = join(options.registryDir, "notes");
  mkdirSync(root);
  writeFileSync(join(root, "status.md"), "Approved answer");
  const sources = new AgentSources({ store, projects: () => [], env: {
    OMP_UI_AGENT_SOURCES: JSON.stringify([{ source: "vault", label: "fixture", root, path: "status.md" }]),
  } });
  const resourceId = sources.list()[0].id;
  const grant = apply({ kind: "grant", grant: { source: "vault", resourceId, fields: ["text"], verb: "read",
    effect: "prompt", expiresAt: null } });
  apply({ kind: "send", text: "Check the selected source" }, 2);
  const [run] = store.claimDue(100, 1);
  const decision = options.commitments.createDecision(run, { intent: { kind: "lookup", grantId: grant.id },
    evidence: [grant.id], resourceId, resourceRevision: 1 });
  const approve = () => options.commitments.submit(operator, { requestId: randomUUID(), target: ref, expectedRevision: 1,
    intent: { kind: "decide", decisionId: decision.id, digest: decision.digest, verdict: "approve" } });
  expect(approve().status).toBe("accepted");
  expect(approve().status).toBe("duplicate");
  const [next] = store.claimDue(100, 1);
  const runtime = new AgentRuntime({ ...options, sources });
  await expect(runtime.run(next, new AbortController().signal)).resolves.toEqual({ reply: "Approved answer", sources: [grant.id] });
  await expect(runtime.run(next, new AbortController().signal)).rejects.toThrow(/Approval unavailable/);
  expect(store.db.prepare("SELECT count(*) AS n FROM effects WHERE decisionId=?").get(decision.id)?.n).toBe(1);
});

it.runIf(isolated).each(["stable", "changed", "removed"])("publishes proposals only after a %s source is rechecked", async (outcome) => {
  const { options, store, apply } = fixture();
  const root = join(options.registryDir, "notes");
  mkdirSync(root);
  const file = join(root, "status.md");
  writeFileSync(file, "a fact");
  const sources = new AgentSources({ store, projects: () => [], env: {
    OMP_UI_AGENT_SOURCES: JSON.stringify([{ source: "vault", label: "fixture", root, path: "status.md" }]),
  } });
  const g = apply({ kind: "grant", grant: { source: "vault", resourceId: sources.list()[0].id,
    fields: ["text"], verb: "read", effect: "allow", expiresAt: null } });
  apply({ kind: "send", text: "Look for changes" }, 2);
  const [run] = store.claimDue(100, 1);
  const proposals = () => store.db.prepare("SELECT summary FROM items WHERE state='suggested'").all();
  const runtime = new AgentRuntime({ ...options, sources,
    probe: async () => ({ key: "fixture", version: "test", transport: "rpc-host-tools" }),
    turn: async ({ invoke }) => {
      await invoke({ kind: "lookup", grantId: g.id });
      await invoke({ kind: "suggest", text: "Publish reviewed note" });
      expect(proposals()).toEqual([]);
      if (outcome === "changed") writeFileSync(file, "new evidence");
      if (outcome === "removed") rmSync(file);
      return "done";
    },
  });
  const task = runtime.run(run, new AbortController().signal);
  if (outcome === "stable") {
    await expect(task).resolves.toMatchObject({ reply: "done" });
    expect(proposals()).toEqual([{ summary: "Publish reviewed note" }]);
  } else {
    await expect(task).rejects.toThrow(/changed|unavailable/);
    expect(proposals()).toEqual([]);
  }
});

it.runIf(isolated)("executes an omp-catalog model turn with thinkingLevel and per-call budget enforcement", async () => {
  const { options, store, operator } = fixture();
  const ompCatalog = new ModelCatalog({}, undefined, {
    readChatModels: async () => ({
      discovered: true,
      error: null,
      models: [
        {
          provider: "anthropic",
          id: "claude-fable-5",
          name: "Claude Fable 5",
          maxTokens: 4096,
          reasoning: true,
          thinking: { efforts: ["low", "high"] },
          cost: { input: 3, output: 15 },
        },
      ],
    }),
    providerEnv: () => ({ ANTHROPIC_API_KEY: "omp-test-key" }),
    hostEnv: () => ({ PATH: "/usr/bin", HOME: options.registryDir }),
  });
  await ompCatalog.refreshOmp();

  const created = store.apply(operator, {
    target: null,
    expectedRevision: 0,
    requestId: randomUUID(),
    intent: {
      kind: "create",
      name: "OmpAgent",
      avatar: "O",
      purpose: "Test omp transport",
      modelId: "anthropic/claude-fable-5",
      thinkingLevel: "high",
      timeZone: "UTC",
    },
  }, 1);
  const ompRef = { hostId: store.hostId, agentId: created.id };
  store.apply(operator, {
    target: ompRef,
    expectedRevision: 1,
    requestId: randomUUID(),
    intent: { kind: "send", text: "Hello via omp" },
  }, 100);
  const [run] = store.claimDue(100, 1);

  let seenLaunch: unknown = null;
  let settledOk = false;
  const runtime = new AgentRuntime({
    ...options,
    catalog: ompCatalog,
    probe: async () => ({ key: "fixture", version: "test", transport: "rpc-host-tools" }),
    turn: async ({ launch, ompBudget }) => {
      seenLaunch = launch;
      expect(launch.transport).toBe("omp");
      expect(launch.model).toBe("anthropic/claude-fable-5");
      expect(launch.thinking).toBe("high");
      expect(ompBudget).toBeDefined();
      const reservation = ompBudget!.budget.reserve(ompBudget!.grant, "call-1", ompBudget!.grant.maxTokens);
      settledOk = reservation.settle({ callId: "call-1", input: 500, output: 100 });
      return "Hello back";
    },
  });

  await expect(runtime.run(run, new AbortController().signal)).resolves.toMatchObject({ reply: "Hello back" });
  expect(seenLaunch).not.toBeNull();
  expect(settledOk).toBe(true);
  const alloc = store.db.prepare("SELECT status,chargedTokens FROM allocations WHERE callId='call-1'").get();
  expect(alloc).toMatchObject({ status: "settled", chargedTokens: 600 });
});

it("does not open a broker if the epoch changes during binary revalidation", async () => {
  const { options, store, apply } = fixture();
  apply({ kind: "send", text: "status" });
  const [run] = store.claimDue(100, 1);
  const broker = vi.fn(async () => { throw new Error("unexpected dispatch"); });
  const runtime = new AgentRuntime({ ...options, broker, probe: async () => {
    apply({ kind: "stop" });
    return { version: "synthetic", key: "test", transport: "rpc-host-tools" };
  } });
  await expect(runtime.run(run, new AbortController().signal)).rejects.toThrow(/admission/);
  expect(broker).not.toHaveBeenCalled();
});
