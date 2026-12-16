import { request as http, type IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { z } from "zod";
import { canonical, hash } from "@omp-ui/core/agents/store";
import { check, type Selection } from "./sources-config";

type Mcp = Extract<Selection, { source: "mcp" }>;
const version = "2025-06-18";
const maxWire = 128 * 1024;
const rpcResult = z.object({ jsonrpc: z.literal("2.0"), id: z.number(), result: z.unknown(), error: z.never().optional() });
const tools = z.object({ tools: z.array(z.looseObject({ name: z.string() })), nextCursor: z.never().optional() });
const description = z.string().optional();
const scalar = z.strictObject({ type: z.enum(["string", "number", "integer", "boolean"]), description });
// Only a closed, flat query contract is reviewable here. In particular there
// is no method selector, command interpreter or read/write switch.
const contract = z.object({
  annotations: z.object({ readOnlyHint: z.literal(true), destructiveHint: z.literal(false) }),
  inputSchema: z.strictObject({ type: z.literal("object"), additionalProperties: z.literal(false), description,
    properties: z.record(z.string(), scalar), required: z.array(z.string()).optional() }),
});
const textResult = z.object({ isError: z.literal(false).optional(), content: z.array(z.object({
  type: z.literal("text"), text: z.string(),
})).min(1) });

function verifyOperation(result: unknown, selection: Mcp): void {
  const matches = tools.parse(result).tools.filter(t => t.name === selection.operation);
  check(matches.length === 1 && hash(canonical(matches[0])) === selection.schemaDigest);
  const { inputSchema: schema } = contract.parse(matches[0]);
  const mutation = /(?:write|delete|update|create|send|remove|append|insert|modify|commit|execute|mutate|patch|put|post|save|set|upsert|action|method|command|operation|mode|allow|dryrun|mark|move|archive|apply|sync|trigger|run|edit|disable|enable|destroy|change|admin)/i;
  check(!selection.operation.split(/[._-]/).slice(1).some(part => mutation.test(part)));
  for (const name of Object.keys(schema.properties)) {
    check(/^(?:id|ids|key|name|query|q|search|filter|limit|offset|page|cursor|from|to|since|until|date|status|sort|order|project|repo|owner|branch|path|ref|number|tag|category)$/i.test(name));
  }
  for (const name of schema.required ?? []) check(Object.hasOwn(selection.arguments, name));
  for (const [name, value] of Object.entries(selection.arguments)) {
    check(Object.hasOwn(schema.properties, name));
    const type = schema.properties[name].type;
    check(type === "integer" ? Number.isSafeInteger(value) : typeof value === type);
  }
}

async function body(response: IncomingMessage, id: number | null): Promise<unknown> {
  try {
    check(response.statusCode === (id === null ? 202 : 200));
    check(!response.headers["content-encoding"] && Number(response.headers["content-length"] ?? 0) <= maxWire);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      check(size <= maxWire);
      chunks.push(chunk);
    }
    check(response.complete);
    if (id === null) { check(size === 0); return; }
    check(/^application\/json(?:;|$)/i.test(response.headers["content-type"] ?? ""));
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    const message = rpcResult.parse(JSON.parse(raw));
    check(message.id === id);
    return message.result;
  } finally { response.destroy(); }
}

/** Streamable HTTP JSON only. No ambient MCP registry, proxy, retries, SSE,
 * redirects, server-initiated requests, sampling, or tool-provided links. */
export async function readMcp(s: Mcp, token: string, parent: AbortSignal, revalidate: () => void) {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(10_000)]);
  const url = new URL(s.endpoint);
  const request = url.protocol === "https:" ? https : http;
  let session: string | undefined;
  function post(id: number | null, method: string, params: unknown): Promise<unknown> {
    revalidate();
    signal.throwIfAborted();
    const payload = JSON.stringify({ jsonrpc: "2.0", id: id ?? undefined, method, params });
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const req = request(url, { agent: false, method: "POST", signal, maxHeaderSize: 8192,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload),
        Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, "X-Account-Id": s.accountId,
        "MCP-Protocol-Version": version, ...(session ? { "MCP-Session-Id": session } : {}) },
    }, response => {
      const value = response.headers["mcp-session-id"];
      if (value !== undefined) {
        if (typeof value !== "string" || !/^[!-~]{1,256}$/.test(value) || (id !== 1 && value !== session)) {
          response.destroy();
          reject(new Error("Invalid MCP session"));
          return;
        }
        session = value;
      }
      resolve(body(response, id));
    });
    req.on("error", reject);
    req.end(payload);
    return promise;
  }
  const init = await post(1, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "omp-ui", version: "1" } });
  z.object({ protocolVersion: z.literal(version), capabilities: z.object({ tools: z.object({}) }) }).parse(init);
  await post(null, "notifications/initialized", undefined);
  verifyOperation(await post(2, "tools/list", {}), s);
  const result = await post(3, "tools/call", { name: s.operation, arguments: s.arguments });
  signal.throwIfAborted();
  const text = textResult.parse(result).content.map(block => block.text).join("\n");
  check(!text.includes(token));
  return { text, at: Date.now() };
}

export interface McpToolPreview {
  name: string;
  schemaDigest: string;
  description?: string;
  properties: Record<string, { type: string; description?: string }>;
  required: string[];
}

/** Setup preview: runs initialize + tools/list only (no tools/call), returning
 * only strictly read-only flat-schema operations with pinned schema digests. */
export async function previewMcpTools(
  endpointUrl: string,
  accountId: string,
  token: string,
  parent: AbortSignal,
): Promise<McpToolPreview[]> {
  const signal = AbortSignal.any([parent, AbortSignal.timeout(10_000)]);
  const url = new URL(endpointUrl);
  const request = url.protocol === "https:" ? https : http;
  let session: string | undefined;
  function post(id: number | null, method: string, params: unknown): Promise<unknown> {
    signal.throwIfAborted();
    const payload = JSON.stringify({ jsonrpc: "2.0", id: id ?? undefined, method, params });
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    const req = request(url, {
      agent: false,
      method: "POST",
      signal,
      maxHeaderSize: 8192,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "X-Account-Id": accountId,
        "MCP-Protocol-Version": version,
        ...(session ? { "MCP-Session-Id": session } : {}),
      },
    }, (response) => {
      const value = response.headers["mcp-session-id"];
      if (value !== undefined) {
        if (typeof value !== "string" || !/^[!-~]{1,256}$/.test(value) || (id !== 1 && value !== session)) {
          response.destroy();
          reject(new Error("Invalid MCP session"));
          return;
        }
        session = value;
      }
      resolve(body(response, id));
    });
    req.on("error", reject);
    req.end(payload);
    return promise;
  }
  const init = await post(1, "initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "omp-ui", version: "1" } });
  z.object({ protocolVersion: z.literal(version), capabilities: z.object({ tools: z.object({}) }) }).parse(init);
  await post(null, "notifications/initialized", undefined);
  const listed = tools.parse(await post(2, "tools/list", {})).tools;
  const mutation = /(?:write|delete|update|create|send|remove|append|insert|modify|commit|execute|mutate|patch|put|post|save|set|upsert|action|method|command|operation|mode|allow|dryrun|mark|move|archive|apply|sync|trigger|run|edit|disable|enable|destroy|change|admin)/i;
  const validParam = /^(?:id|ids|key|name|query|q|search|filter|limit|offset|page|cursor|from|to|since|until|date|status|sort|order|project|repo|owner|branch|path|ref|number|tag|category)$/i;
  const previews: McpToolPreview[] = [];
  for (const tool of listed) {
    if (!/^(?:get|read|list|search|lookup|fetch|describe|query|status)(?:[._-][a-z0-9]+)*$/i.test(tool.name)) continue;
    if (tool.name.split(/[._-]/).slice(1).some((part) => mutation.test(part))) continue;
    const parsed = contract.safeParse(tool);
    if (!parsed.success) continue;
    const props = parsed.data.inputSchema.properties;
    if (!Object.keys(props).every((k) => validParam.test(k))) continue;
    previews.push({
      name: tool.name,
      schemaDigest: hash(canonical(tool)),
      description: parsed.data.inputSchema.description,
      properties: props,
      required: parsed.data.inputSchema.required ?? [],
    });
  }
  return previews;
}
