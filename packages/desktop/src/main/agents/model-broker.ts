import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import * as http from "node:http";
import * as https from "node:https";
import { isDeepStrictEqual } from "node:util";
import type { AgentModelBinding } from "@omp-ui/core/agents/launch";
import { agentTools, parseAgentTool, type WorkerAuthority } from "@omp-ui/core/agents/tools";
import { z } from "zod";
import { BudgetDenied, MAX_INPUT_TOKENS, type BrokerBudget, type Reservation, type Usage } from "./budget";

interface BrokerOptions {
  worker?: WorkerAuthority;
  endpoint: string;
  model: string;
  accountId: string;
  credential: string;
  maxTokens: number;
  maxCalls: number;
  signal: AbortSignal;
  authorize: () => boolean;
  revalidate?: () => Promise<boolean>;
  budget?: BrokerBudget;
  onUsage?: (usage: Usage | null) => void;
}

// Hard wire limits independent of (and in addition to) provider token accounting.
const INPUT_BYTES = 128 * 1024;
const STREAM_BYTES = 8 * 1024 * 1024;
const RUN_MS = 10 * 60_000;
const CALL_MS = 120_000;
const MAX_TOOLS_PER_TURN = 32;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Rejected agent inference");
}

function providerUrl(endpoint: string): URL {
  const url = URL.parse(endpoint);
  check(url && url.href === endpoint && !url.username && !url.password && !/[?#]/.test(endpoint));
  check(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"));
  check(url.pathname.endsWith("/chat/completions"));
  return url;
}

const toolId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,256}$/);
const toolFunction = z.strictObject({ name: z.string(), arguments: z.string() });
const toolCall = z.strictObject({ id: toolId, type: z.literal("function"), function: toolFunction });
const text = z.union([z.string(), z.array(z.strictObject({ type: z.literal("text"), text: z.string() })).nonempty()]);
const message = z.discriminatedUnion("role", [
  z.strictObject({ role: z.enum(["system", "user"]), content: text }),
  z.strictObject({ role: z.literal("assistant"), content: text.nullish(), tool_calls: z.array(toolCall).nonempty().max(MAX_TOOLS_PER_TURN).optional() }),
  z.strictObject({ role: z.literal("tool"), content: text, tool_call_id: toolId }),
]);
const completion = z.strictObject({
  model: z.string(),
  messages: z.array(message).nonempty().max(256),
  stream: z.literal(true),
  stream_options: z.strictObject({ include_usage: z.literal(true) }).optional(),
  store: z.literal(false).optional(),
  tools: z.array(z.unknown()).nonempty(),
  max_completion_tokens: z.int().positive().optional(),
  max_tokens: z.int().positive().optional(),
});

function validateCall(fn: z.infer<typeof toolFunction>, credential: string, worker?: WorkerAuthority): void {
  const intent = parseAgentTool(fn.name, JSON.parse(fn.arguments), worker);
  check(intent && !Object.values(intent).some((value) => value?.includes(credential)));
}

async function readCompletion(req: http.IncomingMessage, model: string, maxTokens: number, credential: string, worker?: WorkerAuthority) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    check(size <= INPUT_BYTES);
    chunks.push(chunk);
  }
  const data = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  const body = completion.parse(JSON.parse(data));
  check(body.model === model && !(body.max_tokens && body.max_completion_tokens));
  const tools = agentTools(worker).map(({ name, description, parameters }) => ({
    type: "function", function: { name, description, parameters },
  }));
  check(body.tools.length === tools.length && tools.every((tool) => body.tools.some((t) => isDeepStrictEqual(t, tool))));

  const pending = new Set<string>();
  let user = false;
  for (const msg of body.messages) {
    if (msg.role === "tool") {
      check(pending.delete(msg.tool_call_id));
      continue;
    }
    check(!pending.size);
    if (msg.role === "user") user = true;
    if (msg.role === "assistant") {
      check(user && (msg.content || msg.tool_calls));
      for (const call of msg.tool_calls ?? []) {
        validateCall(call.function, credential, worker);
        check(!pending.has(call.id));
        pending.add(call.id);
      }
    }
  }
  check(user && !pending.size);
  const limit = Math.min(maxTokens, body.max_completion_tokens ?? body.max_tokens ?? maxTokens);
  const payload = JSON.stringify({
    ...body, tools, store: false, stream_options: { include_usage: true },
    ...(body.max_tokens ? { max_tokens: limit } : { max_completion_tokens: limit }),
  });
  check(Buffer.byteLength(payload) <= INPUT_BYTES);
  return { payload, limit };
}

function submit(url: URL, credential: string, payload: string, signal: AbortSignal) {
  // A fresh request, not a proxy: no ambient session, client headers, retries or redirects.
  const transport = url.protocol === "https:" ? https : http;
  const { promise, resolve, reject } = Promise.withResolvers<http.IncomingMessage>();
  const request = transport.request(url, {
    method: "POST", agent: false, signal,
    headers: {
      authorization: `Bearer ${credential}`,
      accept: "text/event-stream",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(payload),
    },
  }, resolve);
  request.on("error", reject);
  request.end(payload);
  return promise;
}

/** Only data events and SSE keepalive comments. Never relay raw provider bytes. */
async function* events(response: http.IncomingMessage) {
  check(response.statusCode === 200 && /^text\/event-stream(?:\s*;|$)/i.test(response.headers["content-type"] ?? ""));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remaining = STREAM_BYTES;
  let partial = "";
  const data: string[] = [];
  for await (const chunk of response) {
    remaining -= chunk.length;
    check(remaining >= 0);
    const lines = (partial + decoder.decode(chunk, { stream: true })).split("\n");
    partial = lines.pop()!;
    for (const raw of lines) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      if (!line) {
        if (data.length) yield data.join("\n");
        data.length = 0;
      } else if (!line.startsWith(":")) {
        check(line.startsWith("data:"));
        data.push(line.slice(5).trimStart());
      }
    }
  }
  decoder.decode();
  check(!partial && !data.length);
}

const delta = z.strictObject({
  role: z.literal("assistant").optional(),
  content: z.string().nullish(),
  tool_calls: z.array(z.strictObject({
    index: z.int().min(0).lt(MAX_TOOLS_PER_TURN),
    id: toolId.nullish(), type: z.literal("function").nullish(), function: toolFunction.partial(),
  })).max(MAX_TOOLS_PER_TURN).nullish(),
});
const chunkSchema = z.object({
  object: z.literal("chat.completion.chunk"), model: z.string(), id: z.string().nonempty(),
  error: z.never().optional(),
  choices: z.array(z.object({
    index: z.literal(0), delta, finish_reason: z.enum(["stop", "tool_calls", "length"]).nullable(),
  })).max(1),
  usage: z.object({
    prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative(), total_tokens: z.int().nonnegative(),
  }).nullish(),
});

async function relay(response: http.IncomingMessage, res: http.ServerResponse, callId: string, model: string, limit: number,
  credential: string, authorized: () => boolean, signal: AbortSignal, worker?: WorkerAuthority) {
  const meta = { id: `chatcmpl-${callId}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
  const event = (value: object) => `data: ${JSON.stringify({ ...meta, ...value })}\n\n`;
  const choice = (delta: object, finish_reason: string | null) => event({ choices: [{ index: 0, delta, finish_reason }] });
  let providerId: string | undefined;
  let finish: string | null = null;
  let usage: z.infer<typeof chunkSchema>["usage"];
  let remaining = limit * 128;
  let tail = "";
  let sentRole = false;
  function assistant(value: object) {
    const frame = choice(sentRole ? value : { role: "assistant", ...value }, null);
    sentRole = true;
    return frame;
  }
  const calls: Array<z.infer<typeof toolCall> & { index: number }> = [];
  res.setHeader("content-type", "text/event-stream");
  res.setHeader("cache-control", "no-store");
  for await (const data of events(response)) {
    signal.throwIfAborted();
    check(authorized());
    if (data === "[DONE]") {
      check(finish && usage && (finish === "tool_calls") === (calls.length > 0));
      for (const call of calls) {
        validateCall(call.function, credential, worker);
        check(!call.id.includes(credential) && !call.function.arguments.includes(credential));
      }
      // Tools are actionable. Withhold even the first fragment until the complete
      // batch, finish reason, model, metering and terminal marker have passed.
      const terminal = (tail ? assistant({ content: tail }) : "") + (calls.length ? assistant({ tool_calls: calls }) : "") +
        choice(sentRole ? {} : { role: "assistant" }, finish) + event({ choices: [], usage }) + "data: [DONE]\n\n";
      return { terminal, usage: { callId, input: usage.prompt_tokens, output: usage.completion_tokens } };
    }
    const chunk = chunkSchema.parse(JSON.parse(data));
    providerId ??= chunk.id;
    check(chunk.model === model && providerId === chunk.id && !usage);
    const first = chunk.choices[0];
    if (first) {
      check(!finish);
      const { content, tool_calls } = first.delta;
      for (const part of tool_calls ?? []) {
        const { index, id, type, function: fn } = part;
        remaining -= Buffer.byteLength(fn.arguments ?? "");
        check(remaining >= 0);
        if (index === calls.length) {
          check(id && type && fn.name && !calls.some((c) => c.id === id));
          calls.push({ index, id, type, function: { name: fn.name, arguments: fn.arguments ?? "" } });
        } else {
          const call = calls[index];
          check(call && (!id || id === call.id) && !fn.name);
          call.function.arguments += fn.arguments ?? "";
        }
      }
      if (content) {
        remaining -= Buffer.byteLength(content);
        const combined = tail + content;
        check(remaining >= 0 && !combined.includes(credential));
        // Keep a possible key prefix private until the next delta rules it out.
        let safe = Math.max(0, combined.length - credential.length + 1);
        while (safe < combined.length && (combined[safe] !== credential[0] || !credential.startsWith(combined.slice(safe)))) safe++;
        tail = combined.slice(safe);
        if (safe && !res.write(assistant({ content: combined.slice(0, safe) }))) await once(res, "drain", { signal });
      }
      finish = first.finish_reason;
    }
    check(first || chunk.usage);
    if (chunk.usage) {
      usage = chunk.usage;
      // A nonempty prompt and a generated completion (including a tool-only
      // response) cannot cost zero tokens. Never release an unmetered effect.
      check(finish && usage.prompt_tokens > 0 && usage.completion_tokens > 0 &&
        usage.prompt_tokens <= MAX_INPUT_TOKENS && usage.completion_tokens <= limit &&
        usage.total_tokens === usage.prompt_tokens + usage.completion_tokens);
    }
  }
  throw new Error("Incomplete agent inference");
}

export async function startModelBroker({ endpoint, model, credential, accountId, maxTokens, maxCalls, signal, authorize, budget, onUsage, worker, revalidate }: BrokerOptions):
Promise<{ binding: AgentModelBinding; readonly denial: BudgetDenied | undefined; close(): Promise<void> }> {
  const url = providerUrl(endpoint);
  check(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(model) && accountId.trim());
  check(/^[\x21-\x7e]{1,4096}$/.test(credential));
  check(Number.isSafeInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 131072);
  check(Number.isSafeInteger(maxCalls) && maxCalls >= 1);
  check(!signal.aborted && authorize() === true);
  const grant = { model, accountId, maxTokens, maxCalls, worker: !!worker };
  if (budget && !budget.current(grant)) throw new BudgetDenied("Inference grant unavailable");
  const capability = randomBytes(32).toString("hex");
  const bearer = Buffer.from(`Bearer ${capability}`);
  const lifetime = new AbortController();
  const active = new Set<Promise<void>>();
  let calls = 0;
  let denial: BudgetDenied | undefined;
  let uncertain = false;
  let closed: Promise<void> | undefined;

  const server = http.createServer({ maxHeaderSize: 16_384, requestTimeout: 15_000 }, (req, res) => {
    const task = serve(req, res);
    active.add(task);
    void task.finally(() => active.delete(task));
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  check(address && typeof address !== "string");
  const host = `127.0.0.1:${address.port}`;
  const expiry = setTimeout(stop, RUN_MS).unref();
  const revocation = setInterval(authorized, 1000).unref();
  signal.addEventListener("abort", stop, { once: true });

  function stop() { void close(); }
  function close(): Promise<void> {
    if (!closed) {
      clearTimeout(expiry);
      clearInterval(revocation);
      signal.removeEventListener("abort", stop);
      const stopped = once(server, "close");
      closed = Promise.all([stopped, ...active]).then(() => undefined);
      server.close();
      lifetime.abort();
      server.closeAllConnections();
    }
    return closed;
  }
  function authorized(): boolean {
    try {
      if (!signal.aborted && !closed && authorize() === true && (!worker || worker.current())) {
        if (!budget || budget.current(grant)) return true;
        denial = new BudgetDenied("Inference grant expired");
      }
    } catch { /* an unavailable authority revokes this run */ }
    stop();
    return false;
  }
  async function serve(req: http.IncomingMessage, res: http.ServerResponse) {
    const disconnected = new AbortController();
    res.once("close", () => disconnected.abort());
    const cancel = AbortSignal.any([lifetime.signal, disconnected.signal, AbortSignal.timeout(CALL_MS)]);
    let status = 400;
    let unsettled = false;
    let reservation: Reservation | undefined;
    try {
      status = 404;
      check(req.method === "POST" && req.url === "/v1/chat/completions");
      status = 401;
      const auth = Buffer.from(req.headers.authorization ?? "");
      check(req.headersDistinct.authorization?.length === 1 && auth.length === bearer.length && timingSafeEqual(auth, bearer));
      check(req.headers.host === host && !req.headers.origin && authorized());
      status = 413;
      check(Number(req.headers["content-length"] ?? 0) <= INPUT_BYTES);
      status = 400;
      check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") && !req.headers["content-encoding"]);
      const { payload, limit } = await readCompletion(req, model, maxTokens, credential, worker);
      check(!payload.includes(capability) && !payload.includes(credential));
      if (revalidate) check(await revalidate());
      cancel.throwIfAborted();
      check(authorized());
      status = 429;
      // Reserve synchronously, before any upstream I/O. Failed attempts still count.
      check(!uncertain && calls < maxCalls);
      const callId = randomUUID();
      reservation = budget?.reserve(grant, callId, limit);
      calls++;
      status = 502;
      unsettled = true;
      const upstream = await submit(url, credential, payload, cancel);
      const result = await relay(upstream, res, callId, model, limit, credential, authorized, cancel, worker);
      // Never release terminal tool frames before durable settlement.
      if (reservation) check(reservation.settle(result.usage));
      unsettled = false;
      try { onUsage?.(result.usage); } catch { stop(); return; }
      check(authorized());
      res.end(result.terminal);
    } catch (error) {
      if (error instanceof BudgetDenied) denial = error;
      else if (status === 429 && !calls) denial = new BudgetDenied("Could not reserve inference allowance");
      if (res.headersSent) res.destroy();
      else if (!res.destroyed) res.writeHead(status, { connection: "close" }).end();
      if (unsettled) {
        uncertain = true;
        try { reservation?.unknown(); } catch { stop(); }
        try { onUsage?.(null); } catch { stop(); }
      }
    } finally {
      disconnected.abort();
    }
  }
  if (!authorized()) throw denial ?? new Error("Rejected agent inference");
  return {
    binding: { model, maxTokens, capability, baseUrl: `http://${host}/v1` }, close,
    // Only a broker that never dispatched can prove a clean refusal.
    get denial() { return calls === 0 ? denial : undefined; },
  };
}
