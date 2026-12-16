import { z } from "zod";
import { ROUTINE_ID_PATTERN } from "../routine";
import { isValidCron, isValidTimeZone } from "../scheduled-prompt";
import type { AgentQuery, Command } from "./types";

const KiB = 1024;
const MiB = 1024 * KiB;
const encoder = new TextEncoder();

// IPC can carry more than JSON. Reject accessors before reading values, sparse or
// decorated arrays, and inherited or hidden fields that a schema could overlook.
// Bound work before decoding (the largest input is a 256-file import preview).
function checkWireData(raw: unknown): void {
  let remaining = 1024;
  let remainingUnits = 9 * MiB; // 8 MiB of text plus names and envelope; check exact UTF-8 limits below.
  function visit(value: unknown, depth: number): void {
    if (--remaining < 0 || depth > 6) throw new Error("agent payload too complex");
    if (value === null || typeof value === "boolean" || typeof value === "number") return;
    if (typeof value === "string") {
      remainingUnits -= value.length;
      if (remainingUnits < 0 || value.length > MiB || /[\0\uD800-\uDFFF]/u.test(value)) {
        throw new Error("invalid agent text");
      }
      return;
    }
    if (typeof value !== "object") throw new Error("invalid agent data");
    const proto = Object.getPrototypeOf(value);
    const array = Array.isArray(value);
    if (array ? proto !== Array.prototype || value.length > 256 : proto !== Object.prototype && proto !== null) {
      throw new Error("expected plain agent data");
    }
    const keys = Reflect.ownKeys(value);
    if (array ? keys.length !== value.length + 1 : keys.length > 32) throw new Error("invalid agent fields");
    for (const [index, key] of keys.entries()) {
      if (array && key === "length") continue;
      if (typeof key !== "string" || key.length > 32 || key === "prototype" || Object.hasOwn(Object.prototype, key)
          || (array && key !== String(index))) throw new Error("invalid agent field");
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("invalid agent property");
      visit(descriptor.value, depth + 1);
    }
  }
  visit(raw, 0);
}

function text(maxBytes: number) {
  // Even the widest UTF-8 encoding takes at most three bytes per UTF-16 unit.
  return z.string().refine(s => s.length * 3 <= maxBytes || (s.length <= maxBytes && encoder.encode(s).byteLength <= maxBytes));
}

const uuid = z.uuid();
const ref = z.strictObject({ hostId: uuid, agentId: uuid });
const count = z.int().nonnegative();
const timestamp = count.max(8_640_000_000_000_000);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const token = z.string().regex(/^[\w@-][\w.@-]{0,127}$/).refine(s => s !== "prototype" && !Object.hasOwn(Object.prototype, s));
const name = text(320).refine(s => s.trim() !== "" && !/\p{Cc}/u.test(s) && Array.from(s).length <= 80);
const title = text(1024).refine(s => s.trim() !== "" && !/\p{Cc}/u.test(s));
const message = text(64 * KiB).refine(s => s.trim() !== "");
const instructions = text(80_000).refine(s => Array.from(s).length <= 20_000);
const timeZone = z.string().regex(/^[A-Za-z][\w+/-]{0,99}$/).refine(isValidTimeZone);
const identity = { name, avatar: text(256), purpose: text(8 * KiB), modelId: uuid.nullable(), timeZone };
const patch = z.strictObject({
  ...identity, instructions, mode: z.enum(["observe", "act"]), learning: z.boolean(), discovery: z.boolean(),
  vacation: z.boolean(), frequencyMinutes: z.int().min(15).max(7 * 24 * 60), startHour: count.max(23),
  endHour: count.max(24), dailyMicroUsd: count, dailyCalls: count, dailyTokens: count,
  timeoutSeconds: z.int().min(1).max(86_400),
}).partial().refine(p => Object.keys(p).length > 0);

const query = z.strictObject({
  promotionSessionId: uuid.optional(),
  page: z.enum(["roster", "briefing", "queue", "agent", "thread", "memory", "activity", "schedules", "importPreview"]),
  ref: ref.optional(), threadId: uuid.optional(), itemId: uuid.optional(), cursor: count.optional(),
  limit: z.int().min(1).max(100).default(50),
});

const grant = z.strictObject({
  source: z.enum(["project", "vault", "projectMemory", "globalMemory", "mcp", "event", "peer", "worker", "channel"]),
  resourceId: uuid, verb: z.enum(["read", "write", "test", "ask", "report", "delegate", "status"]),
  fields: z.array(token).max(64), effect: z.enum(["allow", "prompt", "deny"]), expiresAt: timestamp.nullable(),
  peer: ref.optional(), recipientId: token.optional(),
});
const binding = z.strictObject({
  id: uuid, agentId: uuid, kind: z.enum(["telegram", "event", "mcp", "alerts", "peer"]),
  accountId: token, recipientId: token, enabled: z.boolean(), revision: count,
});
const item = z.strictObject({
  summary: text(4096).refine(s => s.trim() !== ""), quote: text(64 * KiB), dueAt: timestamp.nullable(), urgent: z.boolean(),
  condition: z.strictObject({ grantId: uuid, op: z.enum(["contains", "missing", "changed"]), value: text(4096) }).nullable(),
});
const manageItem = z.literal("manageItem");
const itemIntent = z.discriminatedUnion("action", [
  z.strictObject({ kind: manageItem, action: z.enum(["assign", "suggest"]), value: item }),
  z.strictObject({ kind: manageItem, action: z.literal("edit"), itemId: uuid, value: item }),
  z.strictObject({
    kind: manageItem, action: z.enum(["accept", "dismiss", "pause", "resume", "undo", "resolve", "retry"]), itemId: uuid,
  }),
]);

// The shared macro lookup uses a plain object. Never treat an inherited property as a cron macro.
const cron = text(512).refine(s => !Object.hasOwn(Object.prototype, s.trim().toLowerCase()) && isValidCron(s));
const schedule = z.strictObject({
  schedule: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("once"), atMs: timestamp }),
    z.strictObject({ kind: z.literal("cron"), expr: cron }),
  ]),
  timeZone, enabled: z.boolean(), locked: z.boolean(),
});
const scheduleTarget = { kind: z.literal("manageSchedule"), itemId: uuid };
const scheduleIntent = z.discriminatedUnion("action", [
  z.strictObject({ ...scheduleTarget, action: z.literal("upsert"), value: schedule }),
  z.strictObject({ ...scheduleTarget, action: z.literal("dryRun"), value: schedule.optional(), routineId: z.string().regex(ROUTINE_ID_PATTERN).optional() }),
  z.strictObject({ ...scheduleTarget, action: z.literal("associate"), routineId: z.string().regex(ROUTINE_ID_PATTERN), digest }),
  z.strictObject({ ...scheduleTarget, action: z.enum(["run", "pause", "stop", "delete", "unlink"]) }),
]);

// Import names identify selected text in a snapshot, never host filesystem paths.
const fileName = text(512).refine(s => /\.(md|json)$/i.test(s) && !/[\\:\p{Cc}]/u.test(s)
  && s.split("/").every(part => part !== "" && part !== "." && part !== ".." && part === part.trim()));
const files = z.array(z.strictObject({ name: fileName, text: z.string() })).min(1).max(256).refine(entries => {
  const names = new Set<string>();
  let size = 0;
  for (const file of entries) {
    const key = file.name.normalize().toLowerCase();
    const bytes = encoder.encode(file.text).byteLength;
    size += bytes;
    if (bytes > MiB || size > 8 * MiB || names.has(key)) return false;
    names.add(key);
  }
  return true;
});

const intent = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create"), ...identity }),
  z.strictObject({ kind: z.literal("edit"), patch }),
  z.strictObject({ kind: z.literal("setPrimary"), ref: ref.nullable() }),
  z.strictObject({ kind: z.literal("grant"), grant }),
  z.strictObject({ kind: z.literal("revoke"), grantId: uuid }),
  z.strictObject({ kind: z.literal("stopWorker"), workerId: uuid }),
  z.strictObject({ kind: z.literal("reconnectTelegram"), bindingId: uuid }),
  z.strictObject({ kind: z.enum(["pause", "resume", "archive", "restore", "stop", "stopAll"]) }),
  z.strictObject({
    kind: z.literal("send"), text: message, threadId: uuid.optional(), originSessionId: uuid.optional(),
    contextIds: z.array(uuid).max(100).optional(),
  }),
  z.strictObject({ kind: z.literal("startTopic"), title, text: message.optional() }),
  z.strictObject({ kind: z.literal("decide"), decisionId: uuid, verdict: z.enum(["approve", "decline"]), digest }),
  itemIntent, scheduleIntent,
  z.strictObject({
    kind: z.literal("editKnowledge"), id: uuid.optional(), knowledgeKind: z.enum(["fact", "draft", "skill", "instruction"]),
    title, text: message, enabled: z.boolean(),
  }).refine(i => i.knowledgeKind !== "instruction" || Array.from(i.text).length <= 20_000),
  z.strictObject({ kind: z.literal("forget"), id: uuid }),
  z.strictObject({ kind: z.literal("revert"), id: uuid, version: z.int().positive() }),
  z.strictObject({ kind: z.literal("previewImport"), format: z.enum(["hermes", "openclaw"]), files }),
  z.strictObject({
    kind: z.literal("confirmImport"), digest, name, selected: z.array(token), replace: z.array(token), undo: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("promote"), sessionId: uuid, name, messageIds: z.array(uuid).max(100), knowledgeIds: z.array(uuid).max(100),
    skillIds: z.array(uuid).max(12).optional(), suggestions: z.array(text(4096)).max(12),
  }),
  z.strictObject({ kind: z.literal("manageBinding"), action: z.enum(["connect", "disconnect", "rotate", "revoke"]), binding }),
]);

const command = z.strictObject({ requestId: uuid, target: ref.nullable(), expectedHostId: uuid.optional(), expectedRevision: count, intent })
  .refine(({ target, intent }) => {
    switch (intent.kind) {
      case "create": case "promote": case "setPrimary": case "stopAll": return target === null;
      case "previewImport": case "confirmImport": return true; // New or existing agent.
      case "manageBinding": return target?.agentId === intent.binding.agentId
        && (intent.action !== "connect" || intent.binding.revision === 0);
      default: return target !== null;
    }
  });

function decode<T>(schema: z.ZodType<T>, raw: unknown): T {
  checkWireData(raw);
  const result = schema.safeParse(raw);
  // A ZodError can include caller-controlled keys and values. Report only the schema path.
  if (!result.success) throw new Error(`invalid agent ${result.error.issues[0]!.path.join(".") || "payload"}`);
  return result.data;
}

export function parseAgentQuery(raw: unknown): AgentQuery {
  return decode(query, raw);
}

export function parseAgentCommand(raw: unknown): Command {
  return decode(command, raw);
}
