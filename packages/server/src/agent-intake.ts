import type { IncomingMessage, ServerResponse } from "node:http";
import { TLSSocket } from "node:tls";
import { MCP_PROTOCOL_VERSIONS } from "@omp-ui/core/mcp-endpoint";
import type { McpToolResult } from "./mcp";
import { verifyWebhookRequest } from "./webhook-auth";

interface AgentCaller {
  clientId: string;
  agentIds: readonly string[];
}

interface AlertPage {
  seq: number;
  items: Array<{ id: string; category: "decision" | "urgent" | "outcome"; seq: number }>;
}

/** The owner authenticates against live, audience-specific bindings, never host credentials. */
export interface AgentIntake {
  enabled(): boolean;
  /** Unique per binding. The signed JSON includes the event ID and Unix millisecond timestamp. */
  eventSecret(bindingId: string): string | null;
  /** Resolve one accepted item from the binding and commit dedupe before resolving. */
  acceptEvent(bindingId: string, event: { eventId: string; timestamp: number; text: string }): Promise<"accepted" | "duplicate" | "blocked">;
  /** Like McpIntake, but with a disjoint token audience, principal and tool catalog. */
  authenticateMcp(token: string): AgentCaller | null;
  /** Both tools key durable requests by authenticated client, agent and request ID. */
  callTool(caller: AgentCaller, name: "agent_ask" | "agent_status", args: { agentId: string; requestId: string; text?: string }): Promise<McpToolResult>;
  pairAlerts(code: string): { token: string; seq: number } | null;
  pollAlerts(token: string, after: number): AlertPage | null;
  revokeAlerts(token: string): boolean;
}

const BODY_LIMIT = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ALERT_TOKEN = /^ompa_alert_[A-Za-z0-9_-]{32,128}$/;
const MCP_TOKEN = /^ompa_mcp_[A-Za-z0-9_-]{32,128}$/;
const versions: readonly string[] = MCP_PROTOCOL_VERSIONS;

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function refuse(res: ServerResponse, status: number, error: string): void {
  json(res, status, { error });
}

function unauthorized(res: ServerResponse): void {
  refuse(res, 401, "unauthorized");
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function only(obj: Record<string, unknown>, ...keys: string[]): boolean {
  return Object.keys(obj).every(key => keys.includes(key));
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

function message(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !value.includes("\0") && !/\p{Cs}/u.test(value);
}

function sequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Sliding minute, shared across connections. Only authenticated event/client IDs or a
// socket peer enter the map. Expire in last-use order and bound even a flood of peers.
const windows = new WeakMap<AgentIntake, Map<string, number[]>>();
function limited(intake: AgentIntake, res: ServerResponse, key: string): boolean {
  let buckets = windows.get(intake);
  if (!buckets) {
    buckets = new Map();
    windows.set(intake, buckets);
  }
  const now = performance.now();
  const cutoff = now - 60_000;
  for (const [id, times] of buckets) {
    if (times[times.length - 1] > cutoff) break;
    buckets.delete(id);
  }
  const hits = buckets.get(key) ?? [];
  while (hits.length && hits[0] <= cutoff) hits.shift();
  if (hits.length >= 60 || (!hits.length && buckets.size >= 10_000)) {
    res.setHeader("Retry-After", hits.length ? Math.ceil((hits[0] - cutoff) / 1000) : 60);
    refuse(res, 429, "rate limited");
    return true;
  }
  hits.push(now);
  buckets.delete(key);
  buckets.set(key, hits);
  return false;
}

function loopback(address: string | undefined): boolean {
  return address === "::1" || /^(?:::ffff:)?127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(address ?? "");
}

function transportAllowed(req: IncomingMessage): boolean {
  const tls = req.socket instanceof TLSSocket && req.socket.encrypted;
  if (!tls && (!loopback(req.socket.remoteAddress) || !loopback(req.socket.localAddress)
    || Object.keys(req.headers).some(k => k === "forwarded" || k.startsWith("x-forwarded-")))) return false;
  const origin = req.headers.origin;
  return req.headers["sec-fetch-site"] !== "cross-site"
    && (origin === undefined || origin === `${tls ? "https" : "http"}://${req.headers.host}`);
}

function tooLarge(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader("Connection", "close");
  res.once("finish", () => req.destroy());
  refuse(res, 413, "body too large");
}

async function bodyBytes(req: IncomingMessage, res: ServerResponse): Promise<Buffer | null> {
  if (Number(req.headers["content-length"]) > BODY_LIMIT) {
    tooLarge(req, res);
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > BODY_LIMIT) {
      tooLarge(req, res);
      return null;
    }
    chunks.push(chunk);
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
}

function parse(body: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return undefined;
  }
}

async function eventRequest(res: ServerResponse, intake: AgentIntake, bindingId: string, bytes: Buffer, req: IncomingMessage): Promise<void> {
  const secret = intake.eventSecret(bindingId);
  if (!secret || !/^[A-Za-z0-9_-]{32,128}$/.test(secret) || !verifyWebhookRequest("hmac", secret, req.headers, bytes)) {
    return unauthorized(res);
  }
  if (limited(intake, res, `event:${bindingId}`)) return;
  const event = parse(bytes);
  if (!record(event) || !only(event, "eventId", "timestamp", "text") || !identifier(event.eventId)
    || !sequence(event.timestamp) || !message(event.text)) return refuse(res, 400, "invalid event");
  if (Math.abs(Date.now() - event.timestamp) > 300_000) return unauthorized(res);
  const { eventId, timestamp, text } = event;
  const status = await intake.acceptEvent(bindingId, { eventId, timestamp, text });
  if (status === "blocked") return refuse(res, 403, "event blocked");
  json(res, 202, { status });
}

function alerts(res: ServerResponse, intake: AgentIntake, token: string | undefined, bytes: Buffer, revoke: boolean): void {
  if (revoke) {
    if (bytes.length) return refuse(res, 400, "unexpected body");
    if (!token || !intake.revokeAlerts(token)) return unauthorized(res);
    res.writeHead(204).end();
    return;
  }
  const body = parse(bytes);
  if (!record(body)) return refuse(res, 400, "invalid request");
  if (!token) {
    if (!only(body, "pairingCode") || typeof body.pairingCode !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(body.pairingCode)) {
      return unauthorized(res);
    }
    const pair = intake.pairAlerts(body.pairingCode);
    if (!pair || !ALERT_TOKEN.test(pair.token) || !sequence(pair.seq)) return unauthorized(res);
    return json(res, 200, { token: pair.token, seq: pair.seq });
  }
  if (!only(body, "after") || !sequence(body.after)) return refuse(res, 400, "invalid cursor");
  const page = intake.pollAlerts(token, body.after);
  if (!page) return unauthorized(res);
  // Project, don't serialize owner objects: queue bodies must never reach this credential.
  const items = page.items.map(({ id, category, seq }) => ({ id, category, seq }));
  json(res, 200, { seq: page.seq, items });
}

function tools(caller: AgentCaller) {
  const ids = {
    agentId: { type: "string", enum: caller.agentIds },
    requestId: { type: "string", pattern: ID.source, description: "Stable request ID chosen by this client" },
  };
  return [
    {
      name: "agent_ask", description: "Submit one question to a granted agent.",
      inputSchema: { type: "object", properties: { ...ids, text: { type: "string", minLength: 1 } }, required: ["agentId", "requestId", "text"], additionalProperties: false },
    },
    {
      name: "agent_status", description: "Check one of this client's requests.", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: ids, required: ["agentId", "requestId"], additionalProperties: false },
    },
  ];
}

async function mcp(res: ServerResponse, intake: AgentIntake, caller: AgentCaller, bytes: Buffer): Promise<void> {
  const rpc = parse(bytes);
  const id = record(rpc) && (typeof rpc.id === "string" || Number.isSafeInteger(rpc.id)) ? rpc.id : null;
  const error = (code: number, message: string, status = 200): void => json(res, status, { jsonrpc: "2.0", id, error: { code, message } });
  const ok = (result: unknown): void => json(res, 200, { jsonrpc: "2.0", id, result });
  if (rpc === undefined) return error(-32700, "parse error", 400);
  if (!record(rpc) || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string" || !only(rpc, "jsonrpc", "id", "method", "params")
    || (rpc.params !== undefined && !record(rpc.params))) return error(-32600, "invalid request", 400);
  if (id === null) {
    if (rpc.id !== undefined || !rpc.method.startsWith("notifications/")) return error(-32600, "invalid request", 400);
    res.writeHead(202).end();
    return;
  }
  const params: Record<string, unknown> = rpc.params ?? {};
  switch (rpc.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      return ok({
        protocolVersion: typeof asked === "string" && versions.includes(asked) ? asked : versions[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: { name: "omp-ui-agents", version: "1" },
      });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: tools(caller) });
    case "tools/call": {
      const { name, arguments: args } = params;
      if (!only(params, "name", "arguments", "_meta") || !record(args) || !identifier(args.agentId)
        || !caller.agentIds.includes(args.agentId) || !identifier(args.requestId)) return error(-32602, "invalid tool arguments");
      const { agentId, requestId } = args;
      let input: { agentId: string; requestId: string; text?: string };
      if (name === "agent_ask" && only(args, "agentId", "requestId", "text") && message(args.text)) {
        input = { agentId, requestId, text: args.text };
      } else if (name === "agent_status" && only(args, "agentId", "requestId")) {
        input = { agentId, requestId };
      } else {
        return error(-32602, "invalid tool arguments");
      }
      try {
        const result = await intake.callTool(caller, name, input);
        return ok({ content: [{ type: "text", text: result.text }], isError: result.isError });
      } catch {
        return error(-32603, "internal error");
      }
    }
    default: return error(-32601, "method not found");
  }
}

async function route(req: IncomingMessage, res: ServerResponse, intake: AgentIntake): Promise<void> {
  if (!transportAllowed(req)) return refuse(res, 403, "forbidden");
  // Match the raw request target. No token query, encoded alias or redirect to login.
  const path = req.url ?? "";
  const bindingId = /^\/agents\/v1\/events\/([A-Za-z0-9_-]{1,128})$/.exec(path)?.[1];
  const isMcp = path === "/agents/v1/mcp";
  const isAlerts = path === "/agents/v1/alerts";
  if (!bindingId && !isMcp && !isAlerts) return refuse(res, 404, "not found");
  const revoke = isAlerts && req.method === "DELETE";
  if (!revoke && req.method !== "POST") {
    res.setHeader("Allow", isAlerts ? "POST, DELETE" : "POST");
    return refuse(res, 405, "method not allowed");
  }
  const authorization = req.headers.authorization;
  const token = /^Bearer +([^ ]+)$/i.exec(authorization ?? "")?.[1];
  if (req.headers.cookie !== undefined || (req.headersDistinct.authorization?.length ?? 0) > 1
    || (bindingId && (authorization !== undefined || !req.headers["x-hub-signature-256"]))
    || (isMcp && (!token || !MCP_TOKEN.test(token)))
    || (isAlerts && (revoke || authorization !== undefined) && (!token || !ALERT_TOKEN.test(token)))) return unauthorized(res);
  if (req.headers["content-encoding"] !== undefined || (!revoke && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? ""))) {
    return refuse(res, 415, "expected JSON");
  }
  // A polling or pairing burst must not lock the owner out of revocation.
  if (isAlerts && !revoke && limited(intake, res, `alerts:${req.socket.remoteAddress}`)) return;
  const bytes = await bodyBytes(req, res);
  if (!bytes || res.destroyed) return;
  // A slow upload can span disable, revocation or rotation. Resolve all authority now.
  if (!intake.enabled()) return refuse(res, 404, "not found");
  if (bindingId) return eventRequest(res, intake, bindingId, bytes, req);
  if (isAlerts) return alerts(res, intake, token, bytes, revoke);
  const caller = intake.authenticateMcp(token!);
  if (!caller || !caller.clientId || !caller.agentIds.length) return unauthorized(res);
  if (limited(intake, res, `mcp:${caller.clientId}`)) return;
  const version = req.headers["mcp-protocol-version"];
  if (version !== undefined && (typeof version !== "string" || !versions.includes(version))) return refuse(res, 400, "unsupported MCP version");
  return mcp(res, intake, caller, bytes);
}

/** Mounted before host authentication, only while the owner has enabled scoped intake. */
export function handleAgentIntake(req: IncomingMessage, res: ServerResponse, intake: AgentIntake): void {
  res.setHeader("Cache-Control", "no-store");
  void route(req, res, intake).catch(() => {
    // Never log owner exceptions, request bodies or credentials.
    if (!res.destroyed && !res.headersSent) refuse(res, 500, "internal error");
  });
}
