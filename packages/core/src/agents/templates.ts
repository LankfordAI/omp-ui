import { z } from "zod";
import { isValidCron } from "../scheduled-prompt";
import { scanSecrets } from "../vault-secret-shapes";
import type { Accent, AgentResource, Mark, SourceKind } from "./types";

const encoder = new TextEncoder();
const KiB = 1024;

export type TemplateFieldKind = "text" | "choice" | "time" | "number";
export interface TemplateField {
  key: string;
  label: string;
  kind: TemplateFieldKind;
  required: boolean;
  choices?: string[];
  example: string;
}

export type TemplateTrigger = "manual" | "clock" | "event" | "beforeEvent";
export type TemplateOutputFormat = "message" | "markdown" | "csv";
export interface TemplateJob {
  key: string;
  title: string;
  task: string;
  inputs: TemplateField[];
  needs: string[];
  optional: string[];
  trigger: TemplateTrigger;
  cron?: string;
  leadMinutes?: number;
  output: TemplateOutputFormat;
  limits: string;
  examples: string[];
  firstQuestion: string;
}

export interface TemplateSkill {
  id: string;
  title: string;
  text: string;
}

export interface AgentTemplate {
  schema: 1;
  id: string;
  version: number;
  name: string;
  category: string;
  tags: string[];
  mark: Mark;
  accent: Accent;
  purpose: string;
  style: string;
  skills: TemplateSkill[];
  jobs: TemplateJob[];
}

export type TemplateReadiness = "ready" | "needs-model" | "needs-connection" | "needs-access" | "unsupported";

export const MARKS: readonly Mark[] = [
  "apex", "compass", "shield", "orbit", "prism", "stack",
  "wave", "knot", "leaf", "beacon", "arch", "grid",
] as const;
export const ACCENTS: readonly Accent[] = ["signal", "copper", "iris", "rose", "cool", "ink"] as const;

export function defaultMarkForAgent(agentId: string, name?: string): { mark: Mark; accent: Accent } {
  const lower = (name ?? "").trim().toLowerCase();
  if (lower === "atlas") return { mark: "apex", accent: "signal" };
  if (lower === "scout") return { mark: "compass", accent: "cool" };
  if (lower === "sentinel") return { mark: "shield", accent: "copper" };
  let hash = 2166136261;
  for (let i = 0; i < agentId.length; i++) {
    hash ^= agentId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const unsigned = hash >>> 0;
  return {
    mark: MARKS[unsigned % MARKS.length]!,
    accent: ACCENTS[(unsigned >>> 8) % ACCENTS.length]!,
  };
}

/** Supported capability keys that map to verified AgentResource sources. */
export const CAPABILITY_SOURCES: Readonly<Record<string, readonly SourceKind[]>> = {
  "local.project": ["project"],
  "local.vault": ["vault"],
  "local.memory": ["projectMemory", "globalMemory"],
  "workspace.session": ["workspace"],
  "workspace.activity": ["workspace"],
  "workspace.routine": ["workspace"],
  "workspace.fleet": ["workspace"],
  "workspace.artifact": ["workspace"],
  "mcp.code": ["mcp"],
  "mcp.mail": ["mcp"],
  "mcp.calendar": ["mcp"],
  "mcp.chat": ["mcp"],
  "mcp.docs": ["mcp"],
  "mcp.issues": ["mcp"],
  "mcp.home": ["mcp"],
  "mcp.cloud": ["mcp"],
  "mcp.monitoring": ["mcp"],
  "mcp.search": ["mcp"],
  "mcp.feed": ["mcp"],
  "event.inbound": ["event"],
  "event.calendar": ["event", "mcp"],
  "event.code": ["event", "mcp"],
  "worker.repo": ["worker"],
  "peer.agent": ["peer"],
};

const kebabId = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(1).max(64);
const fieldKey = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/);
const capabilityKey = z.string().regex(/^[a-z]+\.[a-z][a-zA-Z0-9-]{0,31}$/);
const safeText = (maxBytes: number) => z.string().refine(
  (s) => encoder.encode(s).byteLength <= maxBytes && !/[\0\uD800-\uDFFF]/u.test(s),
  { message: "Text exceeds limit or contains invalid characters" },
);

const UNSAFE_TEMPLATE_PATTERNS = [
  /<script\b/i,
  /\bjavascript:/i,
  /data:image\/svg/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^\s*(?:\/(?:Users|home|etc|var|tmp)\/|[A-Za-z]:\\)/m,
];

function assertSafeTemplateText(text: string): void {
  if (scanSecrets(text)) throw new Error("Template contains secret-like material");
  for (const re of UNSAFE_TEMPLATE_PATTERNS) {
    if (re.test(text)) throw new Error("Template contains prohibited content");
  }
}

const fieldSchema = z.strictObject({
  key: fieldKey,
  label: safeText(120).refine((s) => s.trim() !== ""),
  kind: z.enum(["text", "choice", "time", "number"]),
  required: z.boolean(),
  choices: z.array(safeText(80).refine((s) => s.trim() !== "")).min(1).max(16).optional(),
  example: safeText(512),
}).refine((f) => (f.kind === "choice" ? Array.isArray(f.choices) && f.choices.length > 0 : f.choices === undefined));

const cronSchema = safeText(128).refine(
  (s) => !Object.hasOwn(Object.prototype, s.trim().toLowerCase()) && isValidCron(s),
  { message: "Invalid cron expression" },
);

const jobSchema = z.strictObject({
  key: kebabId,
  title: safeText(120).refine((s) => s.trim() !== ""),
  task: safeText(4096).refine((s) => s.trim() !== ""),
  inputs: z.array(fieldSchema).max(8),
  needs: z.array(capabilityKey).max(8),
  optional: z.array(capabilityKey).max(8),
  trigger: z.enum(["manual", "clock", "event", "beforeEvent"]),
  cron: cronSchema.optional(),
  leadMinutes: z.int().min(1).max(240).optional(),
  output: z.enum(["message", "markdown", "csv"]),
  limits: safeText(512).refine((s) => s.trim() !== ""),
  examples: z.array(safeText(1024).refine((s) => s.trim() !== "")).min(1).max(4),
  firstQuestion: safeText(512).refine((s) => s.trim() !== ""),
}).refine((j) => {
  if (j.trigger === "clock" && !j.cron) return false;
  if (j.trigger === "beforeEvent" && j.leadMinutes === undefined) return false;
  const declared = new Set(j.inputs.map((f) => f.key));
  if (declared.size !== j.inputs.length) return false;
  // Every {{key}} reference in task must be a declared field key; no arbitrary interpolation.
  for (const match of j.task.matchAll(/\{\{([^}]+)\}\}/g)) {
    if (!declared.has(match[1]!)) return false;
  }
  return true;
});

const skillSchema = z.strictObject({
  id: kebabId,
  title: safeText(120).refine((s) => s.trim() !== ""),
  text: safeText(8 * KiB).refine((s) => s.trim() !== ""),
});

const templateSchema = z.strictObject({
  schema: z.literal(1),
  id: kebabId,
  version: z.int().positive(),
  name: safeText(80).refine((s) => s.trim() !== ""),
  category: safeText(64).refine((s) => s.trim() !== ""),
  tags: z.array(kebabId).max(12),
  mark: z.enum(["apex", "compass", "shield", "orbit", "prism", "stack", "wave", "knot", "leaf", "beacon", "arch", "grid"]),
  accent: z.enum(["signal", "copper", "iris", "rose", "cool", "ink"]),
  purpose: safeText(1024).refine((s) => s.trim() !== ""),
  style: safeText(256),
  skills: z.array(skillSchema).max(8),
  jobs: z.array(jobSchema).min(1).max(8),
});

export function parseAgentTemplate(raw: unknown): AgentTemplate {
  const input = typeof raw === "string" ? (() => {
    if (encoder.encode(raw).byteLength > 64 * KiB) throw new Error("Template manifest exceeds 64 KiB");
    try { return JSON.parse(raw); } catch { throw new Error("Invalid template JSON"); }
  })() : raw;
  const serialized = JSON.stringify(input);
  if (encoder.encode(serialized).byteLength > 64 * KiB) throw new Error("Template manifest exceeds 64 KiB");
  assertSafeTemplateText(serialized);
  const parsed = templateSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid agent template at ${parsed.error.issues[0]?.path.join(".") || "root"}`);
  }
  const t = parsed.data;
  // Ensure unique job keys and skill ids
  if (new Set(t.jobs.map((j) => j.key)).size !== t.jobs.length) throw new Error("Duplicate job key in template");
  if (new Set(t.skills.map((s) => s.id)).size !== t.skills.length) throw new Error("Duplicate skill id in template");
  return t;
}

/**
 * Substitute declared field values as quoted JSON strings into job.task.
 * Fails if any required field is missing or if substituted task exceeds 4096 bytes.
 */
export function renderTemplateTask(job: TemplateJob, inputs: Record<string, string>): string {
  const fieldMap = new Map(job.inputs.map((f) => [f.key, f]));
  for (const field of job.inputs) {
    const val = inputs[field.key]?.trim() ?? "";
    if (field.required && !val) throw new Error(`Missing required field: ${field.label}`);
    if (val && field.kind === "choice" && field.choices && !field.choices.includes(val)) {
      throw new Error(`Invalid choice for ${field.label}`);
    }
    if (val && field.kind === "number" && !Number.isFinite(Number(val))) {
      throw new Error(`Invalid number for ${field.label}`);
    }
  }
  const rendered = job.task.replace(/\{\{([^}]+)\}\}/g, (_full, key: string) => {
    if (!fieldMap.has(key)) throw new Error(`Undeclared template field: ${key}`);
    return JSON.stringify(inputs[key] ?? "");
  });
  if (encoder.encode(rendered).byteLength > 4096) {
    throw new Error("Rendered job task exceeds 4096 bytes");
  }
  return rendered;
}

export function canonicalTemplateJson(t: AgentTemplate): string {
  return JSON.stringify(t, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, (v as Record<string, unknown>)[key]]))
      : v,
  );
}

/**
 * Evaluate template readiness against currently available host resources and models.
 * Fail closed for unknown capability adapters.
 */
export function matchTemplate(
  t: AgentTemplate,
  resources: readonly AgentResource[],
  options?: { hasModel?: boolean; routinesEnabled?: boolean },
): TemplateReadiness {
  const availableSources = new Set(resources.map((r) => r.source));
  const needsClock = t.jobs.some((j) => j.trigger === "clock" || j.trigger === "event" || j.trigger === "beforeEvent");
  for (const job of t.jobs) {
    for (const cap of job.needs) {
      const mapped = CAPABILITY_SOURCES[cap];
      if (!mapped) return "unsupported";
    }
  }
  if (options?.hasModel === false) return "needs-model";
  for (const job of t.jobs) {
    for (const cap of job.needs) {
      const mapped = CAPABILITY_SOURCES[cap]!;
      const hasAny = mapped.some((src) => availableSources.has(src));
      if (!hasAny) {
        return cap.startsWith("mcp.") || cap.startsWith("event.") ? "needs-connection" : "needs-access";
      }
    }
  }
  if (needsClock && options?.routinesEnabled === false) {
    // Manual trial still works; template is ready for manual/try-once.
    return "ready";
  }
  return "ready";
}

/**
 * Deterministic numeric price & currency parser for Price Watch / Fare Watch.
 * Missing or mismatched currencies return null ("unknown"), never a false match.
 */
export function parsePriceQuote(
  text: string,
  expectedCurrency: string,
): { amount: number; currency: string } | null {
  const cur = expectedCurrency.trim().toUpperCase();
  const symbols: Record<string, string> = { USD: "$", EUR: "€", GBP: "£", CAD: "CA$" };
  const sym = symbols[cur];
  // Match explicit ISO code (e.g. "214.00 USD" or "USD 214.00")
  const codeRe = new RegExp(`(?:\\b${cur}\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)\\b|\\b([0-9][0-9,]*(?:\\.[0-9]{1,2})?)\\s*${cur}\\b)`, "i");
  const codeMatch = codeRe.exec(text);
  if (codeMatch) {
    const raw = (codeMatch[1] ?? codeMatch[2] ?? "").replaceAll(",", "");
    const amount = Number(raw);
    if (Number.isFinite(amount) && amount >= 0) return { amount, currency: cur };
  }
  // Match currency symbol only if no *other* ISO currency code is present in the text
  const otherCodes = ["USD", "EUR", "GBP", "CAD", "AUD", "JPY"].filter((c) => c !== cur);
  if (sym && !otherCodes.some((c) => new RegExp(`\\b${c}\\b`, "i").test(text))) {
    const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const symMatch = new RegExp(`${escaped}\\s*([0-9][0-9,]*(?:\\.[0-9]{1,2})?)`).exec(text);
    if (symMatch) {
      const amount = Number(symMatch[1]!.replaceAll(",", ""));
      if (Number.isFinite(amount) && amount >= 0) return { amount, currency: cur };
    }
  }
  return null;
}

/** Escape spreadsheet formula prefixes (=, +, -, @, tab, CR) on CSV export. */
export function escapeCsvCell(value: string): string {
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(neutralized) ? `"${neutralized.replaceAll('"', '""')}"` : neutralized;
}

/** Local deterministic checklist parser for "useful before setup" (Section 5.2). */
export function parseLocalChecklist(text: string): Array<{ id: string; text: string; checked: boolean }> {
  const lines = text.split(/\r?\n/);
  const items: Array<{ id: string; text: string; checked: boolean }> = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw) continue;
    // Ignore Done: and [x] / - [x] prefixes case-insensitively
    if (/^(?:[-*•]\s*)?(?:done:|\[x\])/i.test(raw)) continue;
    const cleaned = raw.replace(/^(?:[-*•]\s*)?(?:\[\s\]\s*)?/, "").trim();
    if (!cleaned) continue;
    items.push({ id: `line-${i + 1}`, text: cleaned, checked: true });
  }
  return items;
}
