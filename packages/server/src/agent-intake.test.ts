import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type RequestListener, type Server } from "node:http";
import { createServer as createTlsServer, type Server as TlsServer } from "node:https";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAgentIntake, type AgentIntake } from "./agent-intake";
import { mintMcpToken } from "./mcp";
import { generateSelfSignedCert, pinnedHttpsRequest, type GeneratedTlsCert } from "./tls";
import { mintRemoteToken } from "./token";
import { mintWebhookSecret, webhookSignature } from "./webhook-auth";

const EVENT = "/agents/v1/events/binding-1";
const MCP = "/agents/v1/mcp";
const ALERTS = "/agents/v1/alerts";
const secret = mintWebhookSecret();
const otherSecret = mintWebhookSecret();
const tokenA = `ompa_mcp_${randomBytes(32).toString("base64url")}`;
const tokenB = `ompa_mcp_${randomBytes(32).toString("base64url")}`;
const alertToken = `ompa_alert_${randomBytes(32).toString("base64url")}`;
const pairingCode = randomBytes(24).toString("base64url");
const jsonHeaders = { "Content-Type": "application/json; charset=utf-8" };
const servers: Array<Server | TlsServer> = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
});

function fixture() {
  const events = new Set<string>();
  const questions = new Map<string, string>();
  const item = { id: "opaque-id", category: "decision" as const, seq: 6, body: "operator only" };
  let codeUsed = false;
  let paired = false;
  const intake = {
    enabled: (): boolean => true,
    eventSecret: (id) => id === "binding-1" ? secret : id === "binding-2" ? otherSecret : null,
    acceptEvent: vi.fn<AgentIntake["acceptEvent"]>(async (binding, event): Promise<"accepted" | "duplicate"> => {
      const key = `${binding}:${event.eventId}`;
      if (events.has(key)) return "duplicate";
      events.add(key);
      return "accepted";
    }),
    authenticateMcp: vi.fn<AgentIntake["authenticateMcp"]>(token => {
      if (token !== tokenA && token !== tokenB) return null;
      return { clientId: token === tokenA ? "client-a" : "client-b", agentIds: ["agent-1"] };
    }),
    callTool: vi.fn<AgentIntake["callTool"]>(async (caller, name, args) => {
      const key = `${caller.clientId}:${args.agentId}:${args.requestId}`;
      if (name === "agent_ask" && args.text) questions.set(key, args.text);
      return { text: questions.get(key) ?? "not found", isError: !questions.has(key) };
    }),
    pairAlerts: vi.fn<AgentIntake["pairAlerts"]>(code => {
      if (code !== pairingCode || codeUsed) return null;
      codeUsed = paired = true;
      return { token: alertToken, seq: 5, extra: "not for export" };
    }),
    pollAlerts: vi.fn<AgentIntake["pollAlerts"]>((token, after) => {
      if (token !== alertToken || !paired) return null;
      return { seq: 6, items: after < 6 ? [item] : [], text: "private" };
    }),
    revokeAlerts: vi.fn<AgentIntake["revokeAlerts"]>(token => {
      if (token !== alertToken || !paired) return false;
      paired = false;
      return true;
    }),
  } satisfies AgentIntake;
  return intake;
}

async function listen(intake: AgentIntake, peer?: string, cert?: GeneratedTlsCert) {
  const listener: RequestListener = (req, res) => {
    if (peer) Object.defineProperty(req.socket, "remoteAddress", { configurable: true, value: peer });
    handleAgentIntake(req, res, intake);
  };
  const server = cert ? createTlsServer({ cert: cert.certPem, key: cert.keyPem }, listener) : createServer(listener);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture failed to listen");
  return `${cert ? "https" : "http"}://127.0.0.1:${address.port}`;
}

function post(body: unknown, token?: string, headers?: Record<string, string>): RequestInit {
  return {
    method: "POST", redirect: "manual", body: JSON.stringify(body),
    headers: { ...jsonHeaders, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  };
}

function signed(event: unknown, key = secret): RequestInit {
  const body = JSON.stringify(event);
  return { method: "POST", redirect: "manual", body, headers: { ...jsonHeaders, "X-Hub-Signature-256": webhookSignature(key, body) } };
}

function call(name: string, args: unknown, token = tokenA): RequestInit {
  return post({ jsonrpc: "2.0", method: "tools/call", id: 17, params: { name, arguments: args } }, token);
}

describe("agent intake boundary", () => {
  it("rejects external HTTP even with forwarding headers and accepts a real pinned TLS connection", async () => {
    const intake = fixture();
    const peer = "203.0.113.4";
    const ping = { jsonrpc: "2.0", method: "ping", id: 1 };
    const http = await listen(intake, peer);
    const denied = await fetch(http + MCP, post(ping, tokenA, { "X-Forwarded-Proto": "https", "X-Forwarded-For": "127.0.0.1" }));
    expect(denied.status).toBe(403);
    expect(intake.authenticateMcp).not.toHaveBeenCalled();
    const cert = generateSelfSignedCert();
    const https = await listen(intake, peer, cert);
    const response = await pinnedHttpsRequest(https + MCP, cert.fingerprint, {
      method: "POST", headers: { ...jsonHeaders, Authorization: `Bearer ${tokenA}` }, body: JSON.stringify(ping),
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body.toString())).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  });

  it("does not accept ambient credentials, browser origins, proxy claims or redirect to sign-in", async () => {
    const intake = fixture();
    const base = await listen(intake);
    const ping = { jsonrpc: "2.0", method: "ping", id: 1 };
    for (const token of [undefined, mintRemoteToken(), mintMcpToken(), alertToken]) {
      expect((await fetch(base + MCP, post(ping, token))).status).toBe(401);
    }
    expect((await fetch(base + MCP, post(ping, tokenA, { Cookie: `omp_ui_token=${tokenA}` }))).status).toBe(401);
    expect((await fetch(`${base}${MCP}?t=${tokenA}`, post(ping))).status).toBe(404);
    expect((await fetch(base + MCP, post(ping, tokenA, { Origin: "https://other.example" }))).status).toBe(403);
    expect((await fetch(base + MCP, post(ping, tokenA, { "X-Forwarded-Proto": "https" }))).status).toBe(403);
    for (const path of [MCP, EVENT, ALERTS]) {
      const res = await fetch(base + path, { redirect: "manual" });
      expect(res.status).toBe(405);
      expect(res.headers.has("location")).toBe(false);
    }
    expect(intake.authenticateMcp).not.toHaveBeenCalled();
  });

  it("enforces the byte cap for declared and chunked uploads and rejects signed non-UTF-8", async () => {
    const intake = fixture();
    const url = await listen(intake) + EVENT;
    const event = { eventId: "size", timestamp: Date.now(), text: "" };
    event.text = "x".repeat(65_536 - Buffer.byteLength(JSON.stringify(event)));
    expect((await fetch(url, signed(event))).status).toBe(202);
    event.text += "x";
    expect((await fetch(url, signed(event))).status).toBe(413);
    const body = JSON.stringify(event);
    const req = request(url, {
      method: "POST", headers: { ...jsonHeaders, "X-Hub-Signature-256": webhookSignature(secret, body) },
    });
    const response = once(req, "response");
    req.write(body.slice(0, 1024));
    req.end(body.slice(1024));
    const [res] = await response;
    res.resume();
    expect(res.statusCode).toBe(413);
    const bytes = Buffer.concat([Buffer.from(`{"eventId":"x","timestamp":${Date.now()},"text":"`), Buffer.from([0xff]), Buffer.from('"}')]);
    const bad = await fetch(url, { method: "POST", body: bytes, headers: { ...jsonHeaders, "X-Hub-Signature-256": webhookSignature(secret, bytes) } });
    expect(bad.status).toBe(400);
    expect(intake.acceptEvent).toHaveBeenCalledTimes(1);
  });
});

describe("signed agent events", () => {
  it("authenticates the entire tuple and refuses stale, future, malformed or retargeted events", async () => {
    const intake = fixture();
    const base = await listen(intake);
    const event = { eventId: "one", timestamp: Date.now(), text: "check" };
    for (const init of [
      signed(event, mintWebhookSecret()), post(event, mintRemoteToken()),
      { ...signed(event), body: JSON.stringify({ ...event, eventId: "two" }) },
      { ...signed(event), body: JSON.stringify({ ...event, timestamp: event.timestamp - 1 }) },
      signed({ ...event, timestamp: event.timestamp - 310_000 }), signed({ ...event, timestamp: event.timestamp + 310_000 }),
    ]) expect((await fetch(base + EVENT, init)).status).toBe(401);
    expect((await fetch(`${base}${EVENT}-unknown`, signed(event))).status).toBe(401);
    expect((await fetch(`${base}/agents/v1/events/binding-2`, signed(event))).status).toBe(401);
    for (const invalid of [[event], { ...event, itemId: "other" }, { ...event, eventId: "" }, { ...event, text: " " }, { ...event, timestamp: null }]) {
      expect((await fetch(base + EVENT, signed(invalid))).status).toBe(400);
    }
    expect(intake.acceptEvent).not.toHaveBeenCalled();
  });

  it("acknowledges committed events and retries, not blocked or failed admissions", async () => {
    const intake = fixture();
    const url = await listen(intake) + EVENT;
    const event = { eventId: "one", timestamp: Date.now(), text: "check" };
    const first = await fetch(url, signed(event));
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ status: "accepted" });
    expect(intake.acceptEvent).toHaveBeenCalledWith("binding-1", event);
    expect(await (await fetch(url, signed(event))).json()).toEqual({ status: "duplicate" });
    intake.acceptEvent.mockResolvedValueOnce("blocked");
    expect((await fetch(url, signed(event))).status).toBe(403);
    intake.acceptEvent.mockRejectedValueOnce(new Error("private database error"));
    const failure = await fetch(url, signed(event));
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toContain("private");
    intake.enabled = () => false;
    expect((await fetch(url, signed(event))).status).toBe(404);
    expect(intake.acceptEvent).toHaveBeenCalledTimes(4);
  });

  it("limits a burst to 60 per authenticated binding, not per connection or across unrelated bindings", async () => {
    const intake = fixture();
    const base = await listen(intake);
    const send = (i: number) => fetch(base + EVENT, signed({ eventId: String(i), timestamp: Date.now(), text: "check" }));
    const results = await Promise.all(Array.from({ length: 61 }, (_, i) => send(i)));
    expect(results.filter(r => r.status === 202)).toHaveLength(60);
    expect(results.find(r => r.status === 429)?.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(intake.acceptEvent).toHaveBeenCalledTimes(60);
    const other = await fetch(`${base}/agents/v1/events/binding-2`, signed({ eventId: "other", timestamp: Date.now(), text: "check" }, otherSecret));
    expect(other.status).toBe(202);
  });
});

describe("agent MCP", () => {
  it("negotiates JSON-RPC, lists only scoped tools and never dispatches a notification or batch", async () => {
    const intake = fixture();
    const url = await listen(intake) + MCP;
    const rpc = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } };
    expect(await (await fetch(url, post(rpc, tokenA))).json()).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
    const list = await fetch(url, post({ ...rpc, method: "tools/list" }, tokenA));
    expect(await list.json()).toMatchObject({ result: { tools: [
      { name: "agent_ask", inputSchema: { properties: { agentId: { enum: ["agent-1"] } } } }, { name: "agent_status" },
    ] } });
    expect((await fetch(url, post({ jsonrpc: "2.0", method: "notifications/initialized" }, tokenA))).status).toBe(202);
    expect((await fetch(url, post([rpc], tokenA))).status).toBe(400);
    expect((await fetch(url, post(rpc, tokenA, { "MCP-Protocol-Version": "invalid" }))).status).toBe(400);
    expect(intake.callTool).not.toHaveBeenCalled();
  });

  it("refuses ungranted agents, fleet tools, malformed or caller-supplied identities before dispatch", async () => {
    const intake = fixture();
    const url = await listen(intake) + MCP;
    const args = { agentId: "agent-1", requestId: "request-1", text: "ask" };
    for (const init of [
      call("agent_ask", { ...args, agentId: "agent-2" }), call("agent_ask", { ...args, requestId: "" }),
      call("agent_ask", { ...args, clientId: "client-b" }), call("agent_status", args), call("agent_ask", { ...args, text: " " }),
      call("start_session", args), call("agent_approve", args), call("agent_ask", { ...args, policy: "approve" }),
    ]) expect(await (await fetch(url, init)).json()).toMatchObject({ id: 17, error: { code: -32602 } });
    expect(intake.callTool).not.toHaveBeenCalled();
  });

  it("binds a request to its authenticated client independent of JSON-RPC ID", async () => {
    const intake = fixture();
    const url = await listen(intake) + MCP;
    const args = { agentId: "agent-1", requestId: "request-1" };
    const ask = await fetch(url, call("agent_ask", { ...args, text: "private question" }));
    expect(await ask.json()).toMatchObject({ result: { isError: false } });
    const other = await fetch(url, call("agent_status", args, tokenB));
    expect(await other.json()).toEqual({ jsonrpc: "2.0", id: 17, result: { content: [{ type: "text", text: "not found" }], isError: true } });
    const own = await fetch(url, call("agent_status", args));
    expect(await own.json()).toMatchObject({ result: { content: [{ text: "private question" }] } });
    intake.callTool.mockRejectedValueOnce(new Error(secret));
    const failed = await fetch(url, call("agent_status", args));
    expect(await failed.json()).toMatchObject({ error: { code: -32603, message: "internal error" } });
  });
});

describe("alert-only credentials", () => {
  it("pairs once, exposes only opaque deltas, then revokes", async () => {
    const intake = fixture();
    const url = await listen(intake) + ALERTS;
    const paired = await fetch(url, post({ pairingCode }));
    expect(paired.headers.get("cache-control")).toBe("no-store");
    expect(await paired.json()).toEqual({ token: alertToken, seq: 5 });
    expect((await fetch(url, post({ pairingCode }))).status).toBe(401);
    const page = await fetch(url, post({ after: 5 }, alertToken));
    expect(await page.json()).toEqual({ seq: 6, items: [{ id: "opaque-id", seq: 6, category: "decision" }] });
    expect(await (await fetch(url, post({ after: 6 }, alertToken))).json()).toEqual({ seq: 6, items: [] });
    const revoke = await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${alertToken}` } });
    expect(revoke.status).toBe(204);
    expect((await fetch(url, post({ after: 6 }, alertToken))).status).toBe(401);
  });

  it("never demotes a failed bearer to pairing, accepts a host token or passes extra actions", async () => {
    const intake = fixture();
    const url = await listen(intake) + ALERTS;
    for (const token of [mintRemoteToken(), tokenA]) {
      expect((await fetch(url, post({ pairingCode }, token))).status).toBe(401);
      expect((await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    }
    expect((await fetch(url, post({ after: 0 }))).status).toBe(401);
    for (const body of [{ pairingCode }, { after: -1 }, { after: 0, approve: true }, { after: 0.5 }]) {
      expect((await fetch(url, post(body, alertToken))).status).toBe(400);
    }
    expect(intake.pairAlerts).not.toHaveBeenCalled();
    expect(intake.pollAlerts).not.toHaveBeenCalled();
    expect(intake.revokeAlerts).not.toHaveBeenCalled();
  });
});
