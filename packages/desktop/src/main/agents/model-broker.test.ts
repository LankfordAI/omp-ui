import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore } from "@omp-ui/core/agents/store";
import { agentTools } from "@omp-ui/core/agents/tools";
import { describe, expect, it, onTestFinished } from "vitest";
import { AgentBudget, BudgetDenied, MAX_INPUT_TOKENS } from "./budget";
import { startModelBroker } from "./model-broker";

const credential = "fixture-provider-key";
const tools = agentTools().map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } }));
const messages = [
  { role: "system", content: "Test instruction" },
  { role: "user", content: [{ type: "text", text: "Report the result" }] },
];
const body = {
  model: "inert", messages, tools, stream: true, stream_options: { include_usage: true }, store: false, max_completion_tokens: 128,
};
const call = { id: "call_0", type: "function", function: { name: "agent_report", arguments: '{"text":"hello"}' } };
const usage = { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 };
const done = "data: [DONE]\r\n\r\n";
function chunk(delta: object, finish_reason: string | null = null, overrides: object = {}) {
  return `data: ${JSON.stringify({
    id: "fixture", model: "inert", created: 0, object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason }], ...overrides,
  })}\r\n\r\n`;
}
const success = chunk({ role: "assistant", content: "hello" }) + chunk({}, "stop", { usage }) + done;

function budgetFixture() {
  const registryDir = mkdtempSync(join(tmpdir(), "broker-spend-"));
  const store = new AgentStore({ registryDir, hostId: randomUUID() });
  onTestFinished(() => {
    store.close();
    rmSync(registryDir, { force: true, recursive: true });
  });
  const now = Date.UTC(2026, 9, 1);
  const operator = { kind: "operator", id: "owner" } as const;
  const model = { id: "approved", model: "inert", account: "fixture-account", maxTokens: 16,
    inputMicroUsdPerMillion: null, outputMicroUsdPerMillion: null };
  const owner = store.apply(operator, { requestId: randomUUID(), target: null, expectedRevision: 0,
    intent: { kind: "create", avatar: "", name: "Broker", timeZone: "UTC", purpose: "Test", modelId: model.id } }, now);
  const target = { hostId: store.hostId, agentId: owner.id };
  store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 1,
    intent: { kind: "edit", patch: { dailyCalls: 1, dailyTokens: MAX_INPUT_TOKENS + 16 } } }, now);
  for (const title of ["a", "b"]) store.apply(operator, { requestId: randomUUID(), target, expectedRevision: 2,
    intent: { kind: "startTopic", title, text: "Check" } }, now);
  const executions = store.claimDue(now, 2);
  // Two independent roots already admitted, now competing for the same
  // autonomous allowance. The broker cannot rely on scheduler serialization.
  store.db.exec("UPDATE executions SET kind='topic'");
  const budget = new AgentBudget(store, () => now);
  const [first, second] = executions.map((e) => budget.forExecution({ ...e, kind: "topic" }, model));
  return { store, first, second };
}

type Options = Parameters<typeof startModelBroker>[0];
async function fixture(reply: (res: ServerResponse) => void = (res) => res.end(success), options: Partial<Options> = {}) {
  const seen: { url?: string; headers: IncomingHttpHeaders; payload: string }[] = [];
  const provider = createServer((req, res) => {
    let payload = "";
    req.setEncoding("utf8");
    req.on("data", (part) => { payload += part; });
    req.on("end", () => {
      seen.push({ url: req.url, headers: req.headers, payload });
      res.setHeader("content-type", "text/event-stream; charset=utf-8");
      reply(res);
    });
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  onTestFinished(async () => {
    const stopped = once(provider, "close");
    provider.close();
    provider.closeAllConnections();
    await stopped;
  });
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("missing fixture port");
  const controller = new AbortController();
  const charges: Parameters<NonNullable<Options["onUsage"]>>[0][] = [];
  const broker = await startModelBroker({
    endpoint: `http://127.0.0.1:${address.port}/selected/v1/chat/completions`,
    credential, model: "inert", accountId: "fixture-account", maxCalls: 2, maxTokens: 16,
    authorize: () => true, signal: controller.signal, onUsage: (charge) => charges.push(charge), ...options,
  });
  const { binding, close } = broker;
  onTestFinished(close);
  function post(value: unknown = body, headers: Record<string, string> = {}, route = "/chat/completions") {
    return fetch(binding.baseUrl + route, {
      method: "POST", body: JSON.stringify(value), redirect: "manual",
      headers: { authorization: `Bearer ${binding.capability}`, "content-type": "application/json", ...headers },
    });
  }
  return { binding, post, close, controller, seen, charges, broker };
}

describe("agent inference broker", () => {
  it("admits only one concurrent root and binds its committed reservation to the streamed call ID", async () => {
    const { store, first, second } = budgetFixture();
    const atDispatch: unknown[] = [];
    const reply = (res: ServerResponse) => {
      atDispatch.push(store.db.prepare("SELECT * FROM allocations").get());
      res.end(success);
    };
    const a = await fixture(reply, first);
    const b = await fixture(reply, second);
    const responses = await Promise.all([a.post(), b.post()]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
    const [winner, loser] = responses[0].ok ? [a, b] : [b, a];
    const text = await responses.find((r) => r.ok)!.text();
    expect(loser.broker.denial).toBeInstanceOf(BudgetDenied);
    expect(loser.seen).toEqual([]);
    expect(loser.charges).toEqual([]);
    const callId = winner.charges[0]!.callId;
    expect(text).toContain(`chatcmpl-${callId}`);
    expect(atDispatch).toEqual([expect.objectContaining({ callId, status: "reserved", reservedTokens: MAX_INPUT_TOKENS + 16 })]);
    expect(store.db.prepare("SELECT callId,status,chargedTokens FROM allocations").all()).toEqual([
      { callId, status: "settled", chargedTokens: 9 },
    ]);
  });

  it("keeps a failed reservation transaction away from the provider", async () => {
    const { store, first } = budgetFixture();
    store.db.exec(`CREATE TRIGGER fail_log BEFORE INSERT ON activity WHEN NEW.event='budget:reserved'
      BEGIN SELECT RAISE(ABORT,'disk full'); END`);
    const { post, seen, charges, broker } = await fixture(undefined, first);
    expect((await post()).status).toBe(429);
    expect(broker.denial).toBeInstanceOf(BudgetDenied);
    expect(store.db.prepare("SELECT 1 FROM allocations").get()).toBeUndefined();
    expect(seen).toEqual([]);
    expect(charges).toEqual([]);
  });

  it.each(["lost meter", "failed commit", "zero prompt", "zero completion", "zero usage"])("retains the bound and withholds tools after %s", async (fault) => {
    const { store, first } = budgetFixture();
    if (fault === "failed commit") store.db.exec(`CREATE TRIGGER fail_charge BEFORE UPDATE ON allocations WHEN NEW.status='settled'
      BEGIN SELECT RAISE(ABORT,'settlement failed'); END`);
    const prompt = fault === "zero prompt" || fault === "zero usage" ? 0 : usage.prompt_tokens;
    const output = fault === "zero completion" || fault === "zero usage" ? 0 : usage.completion_tokens;
    const meter = { prompt_tokens: prompt, completion_tokens: output, total_tokens: prompt + output };
    const raw = chunk({ tool_calls: [{ ...call, index: 0 }] }, "tool_calls", fault === "lost meter" ? {} : { usage: meter }) + done;
    const { broker, post, charges, seen } = await fixture((res) => res.end(raw), first);
    const response = await post({ ...body, max_completion_tokens: 4 });
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
    expect((await post()).status).toBe(429);
    expect(charges).toEqual([null]);
    expect(broker.denial).toBeUndefined();
    expect(seen).toHaveLength(1);
    expect(store.db.prepare("SELECT * FROM allocations").get()).toMatchObject({
      status: "unknown", chargedTokens: null, reservedTokens: MAX_INPUT_TOKENS + 4,
    });
  });

  it("cancels an in-flight request on durable revocation without releasing the bound", async () => {
    const { store, first } = budgetFixture();
    const started = Promise.withResolvers<ServerResponse>();
    const { post, close } = await fixture(started.resolve, first);
    const request = expect(post()).rejects.toThrow();
    const upstream = await started.promise;
    store.apply({ kind: "operator", id: "owner" }, { target: null, expectedRevision: 0, requestId: randomUUID(),
      intent: { kind: "stopAll" } }, Date.UTC(2026, 9, 1));
    upstream.end(success);
    await request;
    await close();
    expect(store.db.prepare("SELECT status FROM allocations").get()?.status).toBe("unknown");
  });

  it("streams before finish, pins the route, caps output and exposes neither provider headers nor secrets", async () => {
    const waiting = Promise.withResolvers<ServerResponse>();
    const { binding, post, seen, charges } = await fixture((res) => {
      res.setHeader("x-provider", credential);
      res.write(": keepalive\r\n\r\n" + chunk({ role: "assistant", content: "first" }, null, { extra: credential }));
      waiting.resolve(res);
    });
    expect(binding.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(binding.capability).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(binding)).not.toContain(credential);
    const response = await post(body, { cookie: "cookie=child", "x-child": "private", "openai-organization": "child" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-provider")).toBeNull();
    const reader = response.body!.getReader();
    const first = await reader.read();
    const bytes = [Buffer.from(first.value!)];
    expect(bytes[0].toString()).toContain('"content":"first"');
    const provider = await waiting.promise;
    provider.end(chunk({}, "stop") + chunk({}, null, { choices: [], usage }) + done);
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes.push(Buffer.from(part.value));
    }
    const output = Buffer.concat(bytes).toString();
    expect(output).not.toContain(credential);
    expect(output).toContain('"prompt_tokens":7');
    expect(output).toMatch(/data: \[DONE\]\n\n$/);
    expect(charges).toEqual([{ callId: expect.any(String), input: 7, output: 2 }]);
    const [{ url, headers, payload }] = seen;
    expect(url).toBe("/selected/v1/chat/completions");
    expect(headers.authorization).toBe(`Bearer ${credential}`);
    expect(headers["x-child"]).toBeUndefined();
    expect(headers["openai-organization"]).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(JSON.parse(payload)).toEqual({ ...body, max_completion_tokens: 16 });
    for (const secret of [credential, binding.capability, "fixture-account"]) expect(payload).not.toContain(secret);
  });

  it("assembles tool arguments, accepts linked follow-up history, and issues distinct local call IDs", async () => {
    const { post, charges } = await fixture((res) => {
      res.write(chunk({ tool_calls: [{ ...call, index: 0, function: { name: call.function.name, arguments: '{"text":' } }] }));
      res.end(chunk({ tool_calls: [{ index: 0, function: { arguments: '"hello"}' } }] }) + chunk({}, "tool_calls", { usage }) + done);
    });
    const text = await (await post()).text();
    expect(text).toContain(JSON.stringify(call.function));
    const followUp = await post({ ...body, messages: [
      ...messages,
      { role: "assistant", content: "", tool_calls: [call] },
      { role: "tool", content: "received", tool_call_id: call.id },
    ] });
    expect(await followUp.text()).toContain("[DONE]");
    expect(charges[1]?.callId).not.toBe(charges[0]?.callId);
  });

  it("denies wrong capabilities, probes and auxiliary operations before spending", async () => {
    const { post, binding, seen, charges } = await fixture();
    expect((await post(body, { authorization: `Bearer ${"0".repeat(64)}` })).status).toBe(401);
    expect((await fetch(`${binding.baseUrl}/models`)).status).toBe(404);
    for (const route of ["/responses", "/chat/completions?model=other"]) expect((await post(body, {}, route)).status).toBe(404);
    for (const patch of [
      { model: "other" }, { store: true }, { n: 2 }, { stream: false }, { max_tokens: 0 },
      { tools: undefined }, { tools: tools.slice(1) }, { tools: [...tools, tools[0]] },
      { tools: tools.map((t, i) => i ? t : { ...t, function: { ...t.function, description: "alternate" } }) },
      { tools: tools.map((t, i) => i ? t : { ...t, function: { ...t.function, parameters: {} } }) },
      { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://invalid" } }] }] },
      { messages: [...messages, { role: "tool", content: "fabricated", tool_call_id: "unknown" }] },
    ]) expect((await post({ ...body, ...patch })).status).toBe(400);
    const tooLarge = { ...body, messages: [{ role: "user", content: "a".repeat(140_000) }] };
    expect((await post(tooLarge)).status).toBe(413);
    expect(seen).toEqual([]);
    expect(charges).toEqual([]);
  });

  it.each([
    ["other model", chunk({}, "stop", { model: "other", usage }) + done],
    ["late substitution", chunk({ role: "assistant" }) + chunk({}, "stop", { model: "other", usage }) + done],
    ["unknown usage", chunk({}, "stop") + done],
    ["excess tokens", chunk({}, "stop", { usage: { ...usage, completion_tokens: 17, total_tokens: 24 } }) + done],
    ["excess input", chunk({}, "stop", { usage: { ...usage, prompt_tokens: 131073, total_tokens: 131075 } }) + done],
    ["oversized content", chunk({ content: "a".repeat(4096) }, "stop", { usage }) + done],
    ["unauthorized function", chunk({ tool_calls: [{ ...call, index: 0, function: { name: "shell", arguments: "{}" } }] }, "tool_calls", { usage }) + done],
    ["truncated stream", chunk({}, "stop", { usage })],
    ["secret reflection", chunk({ content: credential }, "stop", { usage }) + done],
    ["split secret", chunk({ content: credential.slice(0, -1) }) + chunk({ content: credential.slice(-1) }, "stop", { usage }) + done],
    ["escaped secret", chunk({ tool_calls: [{ ...call, index: 0, function: {
      name: call.function.name, arguments: '{"text":"fixture-provider-\\u006bey"}',
    } }] }, "tool_calls", { usage }) + done],
    ["provider error", `data: {"error":"${credential}"}\n\n`],
  ])("fails closed on %s and retains the reservation", async (_case, raw) => {
    const { post, charges } = await fixture((res) => res.end(raw), { maxCalls: 1 });
    const response = await post();
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("");
    expect((await post()).status).toBe(429);
    expect(charges).toEqual([null]);
  });

  it("never follows or exposes provider redirects", async () => {
    const { post, seen } = await fixture((res) => res.writeHead(307, { location: `/redirect/${credential}` }).end(credential));
    const response = await post();
    expect(response.status).toBe(502);
    expect(response.headers.has("location")).toBe(false);
    expect(await response.text()).toBe("");
    expect(seen).toHaveLength(1);
  });

  it.each(["revoke", "abort", "close"])("cancels pending upstream and invalidates listener on %s", async (mode) => {
    let allowed = true;
    const started = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const { controller, post, close, charges, seen } = await fixture((res) => {
      res.on("close", disconnected.resolve);
      started.resolve();
    }, { authorize: () => allowed, maxCalls: 1 });
    const inFlight = expect(post()).rejects.toThrow();
    await started.promise;
    expect((await post()).status).toBe(429);
    if (mode === "abort") controller.abort();
    if (mode === "revoke") allowed = false;
    if (mode === "close") await close();
    await Promise.all([inFlight, disconnected.promise]);
    await expect(post()).rejects.toThrow();
    await close();
    expect(seen).toHaveLength(1);
    expect(charges).toEqual([null]);
  });

  it("rejects unapproved endpoints and invalid grants without listening", async () => {
    const endpoint = "http://127.0.0.1/v1/chat/completions";
    for (const invalid of [
      { endpoint: "http://example.invalid/v1/chat/completions" }, { endpoint: "https://user@example.invalid/v1/chat/completions" },
      { endpoint: endpoint + "?redirect" }, { endpoint: "https://example.invalid/v1/responses" },
      { maxCalls: 0 }, { maxTokens: 0 }, { signal: AbortSignal.abort() }, { authorize: () => false },
    ]) {
      await expect(startModelBroker({ endpoint, credential, accountId: "fixture", model: "inert", maxTokens: 16, maxCalls: 1,
        signal: new AbortController().signal, authorize: () => true, ...invalid })).rejects.toThrow();
    }
  });
});
