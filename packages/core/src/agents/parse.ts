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

export const AGENT_THINKING_LEVELS = [
  "auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent",
] as const;

export const AGENT_MODEL_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidOmpModelSelector(value: string): boolean {
  if (value.length < 3 || value.length > 256 || value !== value.trim()) return false;
  if (/[\s\0\p{Cc}]/u.test(value) || value.includes("..")) return false;
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return false;
  const provider = value.slice(0, slash);
  const id = value.slice(slash + 1);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(provider)) return false;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,191}$/.test(id)) return false;
  if (id.endsWith("/") || id.endsWith(":")) return false;
  return true;
}

const uuid = z.uuid();
const modelId = z.union([uuid, z.string().refine(isValidOmpModelSelector)]).nullable();
const thinkingLevel = z.enum(AGENT_THINKING_LEVELS).nullable();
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
const identity = { name, avatar: text(256), purpose: text(8 * KiB), modelId, thinkingLevel: thinkingLevel.optional(), timeZone };
const patch = z.strictObject({
  ...identity, instructions, mode: z.enum(["observe", "act"]), learning: z.boolean(), discovery: z.boolean(),
  vacation: z.boolean(), frequencyMinutes: z.int().min(15).max(7 * 24 * 60), startHour: count.max(23),
  endHour: count.max(24), dailyMicroUsd: count, dailyCalls: count, dailyTokens: count,
  timeoutSeconds: z.int().min(1).max(86_400),
}).partial().refine(p => Object.keys(p).length > 0);

const markEnum = z.enum(["apex", "compass", "shield", "orbit", "prism", "stack", "wave", "knot", "leaf", "beacon", "arch", "grid"]);
const accentEnum = z.enum(["signal", "copper", "iris", "rose", "cool", "ink"]);
const initiativeEnum = z.enum(["quiet", "helpful", "proactive"]);
const styleEnum = z.enum(["concise", "balanced", "detailed"]);
const setupStageEnum = z.enum(["welcome", "discover", "trial", "complete", "skipped"]);
const participationEnum = z.enum(["requested", "proactive", "collaborative"]);
const templateIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const pageLimit = z.int().min(1).max(100).default(50);

const contextChoice = z.strictObject({
  kind: z.enum(["none", "selected", "summary", "visible"]),
  ids: z.array(text(128).refine(s => s.trim() !== "")).max(12).optional(),
}).refine(c => c.kind === "selected" ? (c.ids !== undefined && c.ids.length > 0) : c.ids === undefined);

const reviewedContext = z.strictObject({
  sessionId: uuid,
  scope: contextChoice,
  digest,
  knowledgeIds: z.array(uuid).max(32),
  expiresAt: timestamp,
});

const profilePatch = z.strictObject({
  mark: markEnum,
  accent: accentEnum,
  imageDigest: digest.nullable(),
  style: styleEnum,
  initiative: initiativeEnum,
  pinned: z.boolean(),
  quietUntil: timestamp.nullable(),
  setupStage: setupStageEnum,
}).partial();

const baseQuery = z.strictObject({
  promotionSessionId: uuid.optional(),
  page: z.enum(["roster", "briefing", "queue", "agent", "thread", "memory", "activity", "schedules", "importPreview"]),
  ref: ref.optional(), threadId: uuid.optional(), itemId: uuid.optional(), cursor: count.optional(),
  limit: pageLimit,
});

const query = z.union([
  baseQuery,
  z.strictObject({ page: z.enum(["catalog", "connections"]), cursor: count.optional(), limit: pageLimit }),
  z.strictObject({ page: z.enum(["outputs", "installs"]), ref, cursor: count.optional(), limit: pageLimit }),
  z.strictObject({ page: z.literal("image"), digest }),
  z.strictObject({ page: z.enum(["participants", "exchanges"]), sessionId: uuid, cursor: count.optional(), limit: pageLimit }),
  z.strictObject({ page: z.literal("context"), ref, sessionId: uuid, scope: contextChoice, knowledgeIds: z.array(uuid).max(32).optional() }),
  z.strictObject({ page: z.literal("jobReview"), ref, installId: uuid }),
]);

const grant = z.strictObject({
  source: z.enum(["project", "vault", "projectMemory", "globalMemory", "workspace", "mcp", "event", "peer", "worker", "channel"]),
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
  // Studio & workspace intents
  z.strictObject({
    kind: z.literal("profile"),
    patch: profilePatch,
    pngBase64: z.string().max(140 * KiB).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
  }).refine(i => Object.keys(i.patch).length > 0 || i.pngBase64 !== undefined),
  z.strictObject({ kind: z.literal("landing"), value: z.enum(["resume", "briefing"]) }),
  z.strictObject({
    kind: z.literal("saveTemplate"),
    manifest: text(64 * KiB),
    digest,
    origin: z.enum(["local", "community"]).optional(),
  }),
  z.strictObject({ kind: z.literal("removeTemplate"), templateId: templateIdSchema, version: z.int().positive() }),
  z.strictObject({
    kind: z.literal("configureConnection"),
    action: z.enum(["save", "test", "revoke"]),
    id: uuid,
    descriptor: text(32 * KiB).optional(),
  }).refine(i => i.action !== "save" || i.descriptor !== undefined),
  z.strictObject({
    kind: z.literal("prepareJob"),
    installId: uuid.optional(),
    templateId: templateIdSchema,
    version: z.int().positive(),
    digest,
    jobKey: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(1).max(64).optional(),
    inputs: z.record(z.string().regex(/^[a-zA-Z][\w-]{0,63}$/), text(4096)),
    resourceIds: z.array(uuid).max(32),
    skillIds: z.array(text(64).refine(s => s.trim() !== "")).max(16),
    schedule: schedule.optional(),
    identity: z.strictObject({ name, mark: markEnum, accent: accentEnum, modelId, thinkingLevel: thinkingLevel.optional(), timeZone }).optional(),
  }),
  z.strictObject({ kind: z.literal("job"), action: z.enum(["trial", "activate", "discard", "remove"]), installId: uuid, digest }),
  z.strictObject({ kind: z.literal("draftTemplate"), goal: text(4096).refine(s => s.trim() !== "") }),
  z.strictObject({ kind: z.literal("saveOutput"), messageId: uuid, title, format: z.enum(["text", "markdown", "csv"]) }),
  z.strictObject({ kind: z.literal("deleteOutput"), outputId: uuid }),
  z.strictObject({
    kind: z.literal("suppressSuggestion"),
    sourceId: text(128).refine(s => s.trim() !== ""),
    digest,
    topicHash: digest,
    decision: z.enum(["dismissed", "not_interested", "snoozed"]),
  }),
  z.strictObject({ kind: z.literal("restoreSuggestions") }),
  z.strictObject({
    kind: z.literal("recordHandoff"),
    itemId: uuid,
    hostId: uuid,
    tabId: text(128).refine(s => s.trim() !== ""),
    sessionId: uuid.nullable(),
    status: z.enum(["open", "running", "settled", "closed", "failed"]),
  }),
  // Manual participation intents
  z.strictObject({ kind: z.literal("consult"), context: reviewedContext, question: text(4096).refine(s => s.trim() !== "") }),
  z.strictObject({
    kind: z.literal("invite"),
    context: reviewedContext,
    mode: participationEnum,
    followNew: z.boolean(),
    autoShare: z.boolean(),
    question: text(4096).refine(s => s.trim() !== "").optional(),
  }).refine(i => (i.mode === "requested" || i.followNew) && (!i.autoShare || i.mode === "collaborative")),
  z.strictObject({
    kind: z.literal("participant"),
    id: uuid,
    action: z.enum(["ask", "pause", "remove", "revise", "heartbeat"]),
    question: text(4096).refine(s => s.trim() !== "").optional(),
    context: reviewedContext.optional(),
    mode: participationEnum.optional(),
    followNew: z.boolean().optional(),
    autoShare: z.boolean().optional(),
  }).refine(i => {
    if (i.action === "ask") return i.question !== undefined;
    if (i.action === "revise") {
      const m = i.mode;
      if (m && m !== "requested" && i.followNew === false) return false;
      if (i.autoShare === true && m && m !== "collaborative") return false;
      return i.context !== undefined || m !== undefined || i.followNew !== undefined || i.autoShare !== undefined;
    }
    return i.question === undefined && i.context === undefined && i.mode === undefined && i.followNew === undefined && i.autoShare === undefined;
  }),
  z.strictObject({ kind: z.literal("exchange"), id: uuid, action: z.enum(["share", "dismiss", "cancel"]), digest }),
  z.strictObject({ kind: z.literal("humanTurn"), sessionId: uuid, digest, nonce: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/), disarm: z.boolean().optional() }),
]);

const command = z.strictObject({ requestId: uuid, target: ref.nullable(), expectedHostId: uuid.optional(), expectedRevision: count, intent })
  .refine(({ target, expectedRevision, intent }) => {
    switch (intent.kind) {
      case "create": case "promote": case "setPrimary": case "stopAll":
      case "landing": case "saveTemplate": case "removeTemplate": case "configureConnection":
      case "humanTurn":
        return target === null;
      case "prepareJob":
        if (intent.identity !== undefined) return target === null && expectedRevision === 0 && intent.installId === undefined;
        return target !== null;
      case "draftTemplate":
        return true; // Optional target agent (model selection) or workspace-level.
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
  const parsed = decode(command, raw);
  // Parse nested JSON strings a second time with the same structural wire limits.
  if (parsed.intent.kind === "saveTemplate") {
    let nested: unknown;
    try { nested = JSON.parse(parsed.intent.manifest); } catch { throw new Error("invalid agent manifest"); }
    checkWireData(nested);
  } else if (parsed.intent.kind === "configureConnection" && parsed.intent.descriptor !== undefined) {
    let nested: unknown;
    try { nested = JSON.parse(parsed.intent.descriptor); } catch { throw new Error("invalid agent descriptor"); }
    checkWireData(nested);
  }
  return parsed;
}
