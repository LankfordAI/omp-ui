import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { supportsIsolatedAgentStorage } from "@omp-ui/core/agents/launch";
import { activity, AgentStore } from "@omp-ui/core/agents/store";
import type { AgentBinding, AgentIntent } from "@omp-ui/core/agents/types";
import { ModelCatalog } from "./catalog";
import { AgentChannels } from "./channels";
import { AgentCoordinator } from "./coordinator";
import { AgentSources, eventResourceId } from "./sources";
import type { NativeTurn } from "./native";

const operator = { kind: "operator", id: "operator" } as const;
const isolated = supportsIsolatedAgentStorage();
const mcp = `ompa_mcp_${"a".repeat(43)}`;
const second = `ompa_mcp_${"b".repeat(43)}`;

function fixture() {
  const registryDir = mkdtempSync(join(tmpdir(), "agent-channels-"));
  const hostId = randomUUID();
  const store = new AgentStore({ registryDir, hostId });
  const env: NodeJS.ProcessEnv = { OMP_UI_AGENT_MODELS: JSON.stringify([{ model: "test", account: "test",
    endpoint: "http://127.0.0.1:9999/v1/chat/completions", credentialRef: "OMP_UI_AGENT_KEY_STUB" }]),
    OMP_UI_AGENT_KEY_STUB: "inert-provider-secret" };
  const catalog = new ModelCatalog(env);
  new AgentSources({ env, store, projects: () => [] });
  let time = 1000;
  const now = () => time;
  const { id: agentId } = store.apply(operator, { target: null, expectedRevision: 0, requestId: randomUUID(), intent: {
    kind: "create", avatar: "A", name: "Private name", purpose: "Private purpose", modelId: catalog.available()[0]!.id,
    timeZone: "UTC" } }, time);
  const ref = { agentId, hostId };
  const changed = vi.fn();
  const unexpected = async () => { throw new Error("Unexpected coordinator work"); };
  const coordinator = new AgentCoordinator({ store, now, changed, run: unexpected, read: unexpected,
    schedule: vi.fn(), routinesEnabled: () => false });
  const turn = vi.fn(async ({ input }: NativeTurn) => `Response: ${JSON.parse(input).question}`);
  const options: ConstructorParameters<typeof AgentChannels>[0] = { store, now, changed, env, enabled: () => true,
    accept: event => coordinator.accept(event), runtime: { registryDir, catalog, turn, ompPath: () => "/fixture/omp",
      probe: async () => ({ version: "synthetic", key: "test", transport: "rpc-host-tools" }),
      broker: async ({ budget, model, accountId, maxCalls, maxTokens }) => {
        const callId = randomUUID();
        budget!.reserve({ model, accountId, maxCalls, maxTokens, worker: true }, callId, maxTokens)
          .settle({ callId, input: 42, output: 3 });
        return { binding: { model, maxTokens, baseUrl: "http://127.0.0.1:1234/v1", capability: "a".repeat(64) },
          denial: undefined, close: async () => {} };
      } } };
  let owner = new AgentChannels(options);
  onTestFinished(async () => {
    await owner.dispose();
    await coordinator.dispose();
    store.close();
    rmSync(registryDir, { recursive: true, force: true });
    vi.unstubAllGlobals();
  });
  function apply(intent: AgentIntent, expectedRevision = Number(store.db.prepare("SELECT revision FROM agents WHERE id=?").get(agentId)?.revision)) {
    const receipt = store.apply(operator, { target: ref, requestId: randomUUID(), expectedRevision, intent }, time);
    expect(receipt.status).toBe("accepted");
    owner.changed();
    return receipt.id;
  }
  function connect(kind: AgentBinding["kind"], accountId = "fixture", recipientId = "client") {
    const binding = { id: randomUUID() as string, agentId, kind, accountId, recipientId, enabled: true, revision: 0 };
    binding.id = apply({ kind: "manageBinding", action: "connect", binding }, 0);
    binding.revision++;
    return binding;
  }
  function configure(...entries: Array<[AgentBinding, string]>) {
    env.OMP_UI_AGENT_CHANNELS = JSON.stringify(entries.map(([b, secret], index) => {
      const credentialRef = `OMP_UI_AGENT_CHANNEL_${index}`;
      env[credentialRef] = secret;
      return { bindingId: b.id, revision: b.revision, credentialRef };
    }));
    owner.changed();
  }
  return { store, owner, ref, turn, apply, connect, configure, now, advance(ms: number) { time += ms; },
    fund() { apply({ kind: "edit", patch: { dailyCalls: 20, dailyTokens: 1_000_000, instructions: "Private instructions" } }); },
    async restart() {
      await owner.dispose();
      store.reconcile(time);
      owner = new AgentChannels(options);
      owner.start();
      return owner;
    } };
}

it("pins a webhook to one accepted item, tolerates duplicate delivery after resolution and rejects key reuse", async () => {
  const f = fixture();
  f.fund();
  const b = f.connect("event");
  const secret = "s".repeat(43);
  f.configure([b, secret]);
  const { intake } = f.owner;
  f.owner.start();
  const event = { eventId: "ticket", timestamp: f.now(), text: "confirmed" };
  expect(intake.eventSecret(b.id)).toBe(secret);
  expect(await intake.acceptEvent(b.id, event)).toBe("blocked");
  const grantId = f.apply({ kind: "grant", grant: { source: "event", verb: "read", fields: ["text"],
    resourceId: eventResourceId(b), effect: "allow", expiresAt: null } });
  const assign = () => f.apply({ kind: "manageItem", action: "assign", value: { summary: "Watch", quote: "Private",
    urgent: false, dueAt: 5000, condition: { grantId, op: "missing", value: "confirmed" } } }, 0);
  const item = assign();
  const other = assign();
  expect(await intake.acceptEvent(b.id, event)).toBe("blocked");
  f.apply({ kind: "manageItem", itemId: other, action: "pause" }, 1);
  expect(await intake.acceptEvent(b.id, event)).toBe("accepted");
  expect(f.store.db.prepare("SELECT state FROM items WHERE id=?").get(item)?.state).toBe("resolved");
  assign();
  expect(await intake.acceptEvent(b.id, event)).toBe("duplicate");
  expect(await intake.acceptEvent(b.id, { ...event, text: "changed" })).toBe("blocked");
  expect(await intake.acceptEvent(b.id, { ...event, eventId: "next" })).toBe("blocked");
  f.apply({ kind: "manageBinding", action: "revoke", binding: b }, b.revision);
  expect(intake.eventSecret(b.id)).toBeNull();
});

it.runIf(isolated)("requires budget, isolates caller status and history, and never runs ordinary tools or sends to Home", async () => {
  const f = fixture();
  const a = f.connect("mcp");
  const b = f.connect("mcp", "fixture", "other");
  f.configure([a, mcp], [b, second]);
  f.owner.start();
  const { intake } = f.owner;
  const alice = intake.authenticateMcp(mcp)!;
  const bob = intake.authenticateMcp(second)!;
  const args = { agentId: f.ref.agentId, requestId: "q" };
  const ask = { ...args, text: "first question" };
  expect((await intake.callTool(alice, "agent_ask", ask)).isError).toBe(true);
  expect(f.turn).not.toHaveBeenCalled();
  f.fund();
  f.apply({ kind: "send", text: "Private message" });
  const reports: string[] = [];
  f.turn.mockImplementationOnce(async ({ invoke }) => {
    reports.push(await invoke({ kind: "report", text: "safe report" }));
    await invoke({ kind: "remember", text: "bad memory" }).catch(() => reports.push("denied"));
    return "answer for alice";
  });
  expect((await intake.callTool(alice, "agent_ask", ask)).isError).toBe(false);
  await vi.waitFor(async () => expect((await intake.callTool(alice, "agent_status", args)).text).toBe("answer for alice"));
  expect(reports).toEqual([expect.any(String), "denied"]);
  expect((await intake.callTool(bob, "agent_status", args)).isError).toBe(true);
  expect((await intake.callTool(alice, "agent_ask", { ...ask, text: "collision" })).isError).toBe(true);
  await intake.callTool(bob, "agent_ask", { ...ask, text: "bob question" });
  await vi.waitFor(async () => expect((await intake.callTool(bob, "agent_status", args)).text).toBe("Response: bob question"));
  await intake.callTool(alice, "agent_ask", { ...ask, requestId: "next", text: "follow up" });
  await vi.waitFor(() => expect(f.turn).toHaveBeenCalledTimes(3));
  const [first, other, again] = f.turn.mock.calls.map(([t]) => t);
  expect(first.launch.worker).toMatchObject({ sources: [], tests: [], files: {} });
  expect(first.input).not.toContain("Private");
  expect(other.input).not.toMatch(/Private|alice|first question/);
  expect(again.input).toContain("answer for alice");
  expect(again.input).not.toMatch(/bob|Private/);
  expect(f.store.snapshot(operator, { page: "thread", ref: f.ref }).messages.map(m => m.text)).toEqual(["Private message"]);
  expect(f.store.db.prepare("SELECT DISTINCT authorizationId FROM allocations").all()).toEqual([{ authorizationId: f.ref.agentId }]);
});

it.runIf(isolated)("recovers queued work without retrying interrupted inference or reviving a rotated client", async () => {
  const f = fixture();
  f.fund();
  const b = f.connect("mcp");
  f.configure([b, mcp]);
  f.owner.start();
  const { intake } = f.owner;
  const caller = intake.authenticateMcp(mcp)!;
  const args = { agentId: f.ref.agentId, requestId: "1", text: "in flight" };
  f.turn.mockImplementationOnce(({ signal }) => {
    const { promise, resolve } = Promise.withResolvers<string>();
    signal.addEventListener("abort", () => resolve("late"), { once: true });
    return promise;
  });
  await intake.callTool(caller, "agent_ask", args);
  await vi.waitFor(() => expect(f.turn).toHaveBeenCalledOnce());
  await intake.callTool(caller, "agent_ask", { ...args, requestId: "2", text: "queued" });
  const next = (await f.restart()).intake;
  const principal = next.authenticateMcp(mcp)!;
  const query = { agentId: f.ref.agentId, requestId: "2" };
  await vi.waitFor(async () => expect((await next.callTool(principal, "agent_status", query)).text).toBe("Response: queued"));
  expect(f.turn).toHaveBeenCalledTimes(2);
  expect(f.turn.mock.calls[1]![0].input).not.toContain("late");
  f.apply({ kind: "manageBinding", action: "rotate", binding: b }, b.revision);
  b.revision++;
  f.configure([b, mcp]);
  expect(next.authenticateMcp(mcp)).toBeNull();
  f.configure([b, second]);
  expect((await next.callTool(principal, "agent_status", query)).isError).toBe(true);
  expect((await next.callTool(next.authenticateMcp(second)!, "agent_status", query)).isError).toBe(true);
});

it("pairs once, projects only affected item IDs and invalidates on device revoke, expiry or binding rotation", async () => {
  const f = fixture();
  const b = f.connect("alerts");
  f.owner.start();
  const { intake } = f.owner;
  const expired = f.owner.pair(b.id);
  f.advance(300_001);
  expect(intake.pairAlerts(expired)).toBeNull();
  const code = f.owner.pair(b.id);
  const { token, seq } = intake.pairAlerts(code)!;
  expect(intake.pairAlerts(code)).toBeNull();
  expect(intake.authenticateMcp(token)).toBeNull();
  const id = f.apply({ kind: "manageItem", action: "assign", value: { summary: "Private", quote: "Sensitive",
    urgent: false, condition: null, dueAt: null } }, 0);
  activity(f.store.db, b.agentId, f.now(), "decision:waiting", id);
  const last = f.store.sequence();
  const page = { seq: last, items: [{ id, category: "decision", seq: last }] };
  expect(f.owner.alerts(seq)).toEqual(page);
  const next = (await f.restart()).intake;
  expect(next.pollAlerts(token, seq)).toEqual(page);
  expect(next.pollAlerts(token, last)?.items).toEqual([]);
  expect(next.revokeAlerts(token)).toBe(true);
  expect(next.pollAlerts(token, seq)).toBeNull();
  const replacement = (await f.restart());
  const pair = replacement.intake.pairAlerts(replacement.pair(b.id))!;
  f.apply({ kind: "manageBinding", action: "rotate", binding: b }, 1);
  expect(replacement.intake.pollAlerts(pair.token, seq)).toBeNull();
});

it("lets decisions and urgent failures pass quiet hours and Vacation without losing older device alerts", async () => {
  const f = fixture();
  const b = f.connect("alerts");
  f.owner.start();
  f.apply({ kind: "edit", patch: { vacation: true, timeZone: "America/New_York" } });
  const pair = f.owner.intake.pairAlerts(f.owner.pair(b.id))!;
  function emit(event: string, urgent = false) {
    const id = f.apply({ kind: "manageItem", action: "assign", value: { summary: "Private", quote: "Sensitive",
      urgent, condition: null, dueAt: null } }, 0);
    activity(f.store.db, b.agentId, f.now(), event, id);
    return { id, seq: f.store.sequence() };
  }
  const ordinary = emit("delivery:delivered");
  const urgent = emit("execution:unknown", true);
  const decision = emit("decision:waiting");
  const page = f.owner.intake.pollAlerts(pair.token, pair.seq)!;
  expect(page.items).toEqual([{ ...urgent, category: "urgent" }, { ...decision, category: "decision" }]);
  expect(page.seq).toBeGreaterThan(ordinary.seq);
  expect(f.owner.alerts(pair.seq)).toEqual(page);
  f.advance(60 * 60_000); // 20:00 EST
  f.apply({ kind: "edit", patch: { vacation: false } });
  const blocked = emit("execution:blocked");
  const urgentAtNight = emit("delivery:failed", true);
  const approvalAtNight = emit("decision:waiting");
  const quiet = f.owner.intake.pollAlerts(pair.token, page.seq)!;
  expect(quiet.items).toEqual([{ ...urgentAtNight, category: "urgent" }, { ...approvalAtNight, category: "decision" }]);
  const desktop = f.owner.alerts(page.seq);
  expect(desktop).toEqual(quiet);
  const next = await f.restart();
  f.advance(12 * 60 * 60_000 - 1001);
  expect(next.intake.pollAlerts(pair.token, quiet.seq)?.items).toEqual([]);
  f.advance(1); // 08:00 EST, no new journal activity
  const ready = next.intake.pollAlerts(pair.token, quiet.seq)!;
  expect(ready.seq).toBeGreaterThan(quiet.seq);
  expect(ready.items).toEqual([ordinary, blocked].map(({ id }) => ({ id, category: "outcome", seq: ready.seq })));
  expect(next.intake.pollAlerts(pair.token, quiet.seq)).toEqual(ready); // lost response
  expect(next.intake.pollAlerts(pair.token, ready.seq)?.items).toEqual([]);
  expect(next.alerts(desktop.seq).items).toEqual(ready.items);
  expect(next.alerts(ready.seq).items).toEqual([]);
});

it("pages a deferred backlog at the opening of an overnight notification window", () => {
  const f = fixture();
  const binding = f.connect("alerts");
  f.owner.start();
  f.apply({ kind: "edit", patch: { startHour: 22, endHour: 6 } });
  const { intake } = f.owner;
  const pair = intake.pairAlerts(f.owner.pair(binding.id))!;
  f.advance(6 * 3_600_000);
  const ids = f.store.transaction(() => Array.from({ length: 101 }, () => {
    const id = f.apply({ kind: "manageItem", action: "assign", value: { summary: "Task", quote: "Review",
      urgent: false, condition: null, dueAt: null } }, 0);
    activity(f.store.db, binding.agentId, f.now(), "delivery:delivered", id);
    return id;
  }));
  const held = intake.pollAlerts(pair.token, pair.seq)!;
  expect(held.items).toEqual([]);
  f.advance(16 * 3_600_000);
  const first = intake.pollAlerts(pair.token, held.seq)!;
  expect(first.items.map(row => row.id)).toEqual(ids.slice(0, 100));
  f.advance(3 * 3_600_000);
  const second = intake.pollAlerts(pair.token, first.seq)!;
  expect(second.items.map(row => row.id)).toEqual(ids.slice(100));
  expect(second.items[0]!.seq).toBeGreaterThan(first.seq);
  expect(intake.pollAlerts(pair.token, second.seq)?.items).toEqual([]);
});

it("does not expose a previous pairing's deferred items to a replacement device", () => {
  const f = fixture();
  const b = f.connect("alerts");
  f.owner.start();
  const { intake } = f.owner;
  const old = intake.pairAlerts(f.owner.pair(b.id))!;
  const id = f.apply({ kind: "manageItem", action: "assign", value: { summary: "Private", quote: "Sensitive",
    urgent: false, condition: null, dueAt: null } }, 0);
  activity(f.store.db, b.agentId, f.now(), "delivery:failed", id);
  expect(intake.pollAlerts(old.token, old.seq)?.items).toEqual([]);
  const replacement = intake.pairAlerts(f.owner.pair(b.id))!;
  f.advance(8 * 60 * 60_000);
  expect(intake.pollAlerts(old.token, old.seq)).toBeNull();
  expect(intake.pollAlerts(replacement.token, 0)?.items).toEqual([]);
});

it("retires a conflicting Telegram poller and permits only one explicit same-owner reconnect", async () => {
  const f = fixture();
  const b = f.connect("telegram", "12345678", "42.42.0");
  f.configure([b, `12345678:${"b".repeat(35)}`]);
  const polling = Promise.withResolvers<void>();
  let attempts = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const ok = (result: unknown) => Response.json({ ok: true, result });
    if (url.endsWith("/getMe")) { attempts++; return ok({ id: 12345678, is_bot: true }); }
    if (url.endsWith("/getWebhookInfo")) return ok({ url: attempts === 1 ? "https://conflict.invalid" : "" });
    if (!JSON.parse(String(init.body)).timeout) return ok([]);
    const pending = Promise.withResolvers<Response>();
    init.signal!.addEventListener("abort", () => pending.reject(new Error("shutdown")), { once: true });
    polling.resolve();
    return pending.promise;
  });
  f.owner.start();
  await vi.waitFor(() => expect(f.owner.failedBindings([b])).toEqual([b.id]));
  f.owner.changed();
  expect(attempts).toBe(1);
  expect(f.owner.reconnect(randomUUID(), b.id, b.revision)).toBe(false);
  expect(f.owner.reconnect(b.agentId, b.id, b.revision + 1)).toBe(false);
  expect(f.owner.reconnect(b.agentId, b.id, b.revision)).toBe(true);
  expect(f.owner.reconnect(b.agentId, b.id, b.revision)).toBe(false);
  await polling.promise;
  expect(f.owner.failedBindings([b])).toEqual([]);
  expect(attempts).toBe(2);
});

it.runIf(isolated)("commits Telegram offsets before inference and never retries a send with a lost acknowledgement", async () => {
  const f = fixture();
  f.fund();
  const b = f.connect("telegram", "12345678", "42.42.0");
  f.configure([b, `12345678:${"a".repeat(35)}`]);
  const offsets: number[] = [];
  const sends: unknown[] = [];
  const message = { message_id: 1, date: 1, chat: { id: 42, type: "private" }, from: { id: 42, is_bot: false }, text: "Hello" };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const ok = (result: unknown) => Response.json({ ok: true, result });
    const body = JSON.parse(String(init.body));
    if (url.endsWith("/getMe")) return ok({ id: 12345678, is_bot: true });
    if (url.endsWith("/getWebhookInfo")) return ok({ url: "" });
    if (url.endsWith("/sendMessage")) {
      sends.push(body);
      throw new Error("lost ack");
    }
    offsets.push(body.offset);
    if (body.offset === 0) return ok([{ update_id: 3, message }]);
    if (!body.timeout) return ok([]);
    const { promise, reject } = Promise.withResolvers<Response>();
    init.signal!.addEventListener("abort", () => reject(new Error("abort")), { once: true });
    return promise;
  });
  let offsetAtTurn: unknown;
  f.turn.mockImplementationOnce(async () => {
    offsetAtTurn = f.store.db.prepare("SELECT nextOffset FROM channel_offsets").get()?.nextOffset;
    return "reply";
  });
  f.owner.start();
  await vi.waitFor(() => expect(f.store.db.prepare("SELECT status FROM outbox").get()?.status).toBe("unknown"));
  expect(offsetAtTurn).toBe(4);
  await f.restart();
  await vi.waitFor(() => expect(offsets).toEqual([0, 4, 4, 4]));
  expect(sends).toEqual([expect.objectContaining({ chat_id: 42, text: "reply" })]);
  expect(f.turn).toHaveBeenCalledOnce();
});
