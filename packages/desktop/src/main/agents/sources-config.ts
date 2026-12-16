import { createHash } from "node:crypto";
import { isAbsolute, parse, resolve } from "node:path";
import { canonical } from "@omp-ui/core/agents/store";
import type { AgentBinding } from "@omp-ui/core/agents/types";
import { z } from "zod";

export const MAX_TEXT = 32 * 1024;
export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Source unavailable");
}

// RFC 9562 UUIDv8, namespaced and bound to *all* authority-bearing inputs.
// Neither a display name nor an array position is an identity.
function idOf(binding: unknown): string {
  const bytes = createHash("sha256").update("omp-ui:agent-source:v1\0").update(canonical(binding)).digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex", 0, 16);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

export function eventResourceId(binding: Pick<AgentBinding, "id" | "accountId" | "recipientId" | "revision">): string {
  const { id, accountId, recipientId, revision } = binding;
  return idOf({ source: "event", bindingId: id, accountId, recipientId, revision });
}

const token = z.string().regex(/^[\w@-][\w.@-]{0,127}$/);
const label = z.string().min(1).max(80).regex(/^[^/\\:\p{Cc}\p{Cf}]+$/u).refine(s => s.trim() === s);
const root = z.string().max(4096).refine(s => isAbsolute(s) && !/^(?:[/\\]{2})|\p{Cc}/u.test(s) &&
  parse(s).root !== s && resolve(s) === s);
const file = z.string().min(1).max(4096).refine(s => s.split("/").every(part =>
  part && part !== "~" && part !== "." && part !== ".." && !/^\.git$/i.test(part) &&
  !/[\\:\p{Cc}]|[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)));
const bank = z.string().regex(/^[\w-]{1,200}$/);
const memory = {
  label, approved: z.literal(true), baseDir: root, bank,
  ids: z.array(token).min(1).max(32).refine(ids => new Set(ids).size === ids.length),
};
const endpoint = z.string().max(2048).refine(s => {
  if (!URL.canParse(s) || /[\s\\?#]/.test(s)) return false;
  const u = new URL(s);
  return !u.username && !u.password && (u.protocol === "https:" ||
    (u.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(u.hostname)));
});
const entry = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("project"), label, project: root, path: file }),
  z.strictObject({ source: z.literal("vault"), label, root, path: file.refine(s => /\.md$/i.test(s) && !/(^|\/)\./.test(s)) }),
  z.strictObject({ source: z.literal("projectMemory"), ...memory, project: root, baseBank: bank.default("default") }),
  z.strictObject({ source: z.literal("globalMemory"), ...memory }),
  z.strictObject({ source: z.literal("event"), label, bindingId: z.uuid(), accountId: token, recipientId: token, revision: z.int().positive() }),
  z.strictObject({ source: z.literal("mcp"), label, endpoint, accountId: token,
    tokenEnv: z.string().regex(/^OMP_UI_AGENT_MCP_[A-Z0-9_]{1,96}$/), reviewedReadOnly: z.literal(true),
    operation: z.string().regex(/^(?:get|read|list|search|lookup|fetch|describe|query|status)(?:[._-][a-z0-9]+)*$/i),
    schemaDigest: z.string().regex(/^[a-f0-9]{64}$/),
    arguments: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), z.union([z.string().max(2048), z.number(), z.boolean()])),
  }),
]);
export type Selection = z.infer<typeof entry>;

export function selections(env: NodeJS.ProcessEnv): Map<string, Selection> {
  const result = new Map<string, Selection>();
  const raw = env.OMP_UI_AGENT_SOURCES;
  if (!raw || Buffer.byteLength(raw) > 128 * 1024) return result;
  let values: unknown;
  try { values = JSON.parse(raw); } catch { return result; }
  if (!Array.isArray(values) || values.length > 128) return result;
  for (const value of values) {
    const parsed = entry.safeParse(value);
    if (!parsed.success) continue;
    const { label: _, ...binding } = parsed.data;
    let credential: string | undefined;
    if (binding.source === "mcp") {
      credential = env[binding.tokenEnv];
      if (!credential || credential.length > 4096 || !/^[A-Za-z0-9._~+/-]+=*$/.test(credential)) continue;
    }
    const id = binding.source === "event" ? eventResourceId({ ...binding, id: binding.bindingId }) : idOf({ binding, credential });
    result.set(id, parsed.data);
  }
  return result;
}
