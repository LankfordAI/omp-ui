import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { isValidCron, isValidTimeZone, type PromptSchedule } from "../scheduled-prompt";
import { scanSecrets } from "../vault-secret-shapes";

export type ImportFormat = "hermes" | "openclaw";
export interface ImportFile { name: string; text: string }
export interface ImportFileMetadata {
  name: string; size: number; type?: string; kind?: string; executable?: boolean; isSymbolicLink?: boolean;
}
export interface ImportItem {
  id: string;
  title: string;
  kind: "instruction" | "fact" | "skill" | "schedule";
  text: string;
  schedule?: PromptSchedule;
  timeZone?: string;
  status: "new" | "duplicate" | "conflict";
  before?: string;
}
export interface ImportPreview {
  format: ImportFormat;
  /** The only files to send to the host. No original automation objects. */
  files: ImportFile[];
  items: ImportItem[];
  warnings: string[];
  sourceDigest: string;
  /** The host binds this to the operator, destination and reviewed revisions. */
  digest: string;
}

const MiB = 1024 * 1024;
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
const digest = (value: unknown) => bytesToHex(sha256(encoder.encode(JSON.stringify(value))));
// eslint-disable-next-line no-control-regex
const binary = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\uD800-\uDFFF\uFFFD]/u;
// eslint-disable-next-line no-control-regex
const dangerous = /^(?:#!|MZ(?:\x90|P|\s)|PK\x03\x04|7z\xbc\xaf|Rar!|!<arch>|SQLite format 3|%PDF-|@echo off|\[Desktop Entry\]|version https:\/\/git-lfs\.github\.com)/i;
const credentials = /\b\d{7,12}:[\w-]{32,}|\b(?:bearer|basic)\s+[\w+./=-]{6,}|:\/\/[^\s/:]+:[^\s/]+@|(?:api[ _-]?key|token|secret|password|passwd|authorization|cookie|credential|private[ _-]?key)["']?\s*[:=]/i;

export function importSecret(text: string): boolean {
  return !!scanSecrets(text) || credentials.test(text) || /-----BEGIN [^-]*PRIVATE KEY-----/i.test(text);
}

function dateOnly(day: string): boolean {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}

function classify(name: string, format: ImportFormat): ImportItem["kind"] {
  if (name === "SOUL.md") return "instruction";
  if (/^skills\/(?:[\p{L}\p{N}_-][\p{L}\p{N} ._-]*\/)*SKILL\.md$/u.test(name)) return "skill";
  if (format === "hermes") {
    if (name === "memories/USER.md" || name === "memories/MEMORY.md") return "fact";
    if (name === "cron/jobs.json") return "schedule";
  } else {
    if (name === "IDENTITY.md" || name === "AGENTS.md") return "instruction";
    if (name === "MEMORY.md" || name === "USER.md") return "fact";
    const day = /^memory\/(\d{4}-\d\d-\d\d)(?:-[\p{L}\p{N}_-]+)?\.md$/u.exec(name);
    if (day && dateOnly(day[1]!)) return "fact";
    if (name === "automation.json" || name === "automations.json") return "schedule";
  }
  throw new Error("Unsupported file. Select only profile Markdown and exported automation JSON for this format.");
}

/** Run on relative picker metadata before reading, then again on the decoded snapshot. */
export function validateImportFiles(files: readonly ImportFileMetadata[], format: ImportFormat): void {
  if (format !== "hermes" && format !== "openclaw") throw new Error("Unknown profile format");
  if (!files.length || files.length > 256) throw new Error("Select 1–256 files from one profile");
  const seen = new Set<string>();
  let total = 0;
  let automation = false;
  for (const file of files) {
    const { name, size } = file;
    if ((file.kind !== undefined && file.kind !== "file") || file.isSymbolicLink || file.executable ||
        (file.type && !/^(?:text\/(?:plain|markdown|x-markdown)|application\/(?:json|markdown))(?:;\s*charset=utf-8)?$/i.test(file.type))) {
      throw new Error("Select regular UTF-8 text files only, not links, archives or executables");
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > MiB || (total += size) > 8 * MiB) {
      throw new Error("Import limit: 1 MiB per file, 8 MiB total");
    }
    if (name.length > 512 || bytes(name) > 512 || /[\\:\p{C}]/u.test(name) || importSecret(name) ||
        name.split("/").some(part => !part || part !== part.trim() || part.endsWith(".") || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) {
      throw new Error("Invalid relative profile name");
    }
    const key = name.normalize().toLowerCase();
    if (seen.has(key)) throw new Error("Duplicate profile path");
    seen.add(key);
    if (classify(name, format) === "schedule") {
      if (automation) throw new Error("Select one automation export");
      automation = true;
    }
  }
}

function prose(text: string, warnings: string[]): string {
  if (binary.test(text) || dangerous.test(text.trimStart()) || /-----BEGIN [^-]*PRIVATE KEY-----/i.test(text)) {
    throw new Error("Invalid UTF-8, binary, executable or credential material");
  }
  if (!importSecret(text)) return text;
  warnings.push("Suspected credential lines were redacted locally. Review the remaining text.");
  const clean = text.replace(/[^\n]+/g, line => importSecret(line) ? "[REDACTED]" : line);
  if (importSecret(clean)) throw new Error("Remove credential material before importing");
  return clean;
}

type Fields = Record<string, unknown>;
const record = (value: unknown): value is Fields => !!value && typeof value === "object" && !Array.isArray(value);

// A duplicate key would make JSON.parse silently replace a reviewed condition or
// schedule. Inspect structural tokens only; let JSON.parse enforce JSON syntax.
function readJobs(text: string): unknown[] {
  const stack: Set<string>[] = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    const s = token[0];
    if (s === "{" || s === "[") {
      if (stack.length >= 12) throw new Error("Automation export is too deeply nested");
      stack.push(new Set());
    } else if (s === "}" || s === "]") stack.pop();
    else if (s.endsWith(":")) {
      const key: string = JSON.parse(s.slice(0, -1));
      const keys = stack.at(-1);
      if (!keys || keys.has(key) || /secret|token|password|credential|api[_-]?key|account|provider|auth|cookie|private[_-]?key/i.test(key)) {
        throw new Error("Duplicate or private automation field");
      }
      keys.add(key);
    }
  }
  const root: unknown = JSON.parse(text);
  if (Array.isArray(root)) return root;
  if (record(root) && Object.keys(root).every(k => ["version", "jobs", "automations"].includes(k)) && !("jobs" in root && "automations" in root)) {
    const jobs = root.jobs ?? root.automations;
    if (Array.isArray(jobs)) return jobs;
  }
  throw new Error("Expected an exported job list");
}

function once(value: unknown): PromptSchedule | undefined {
  let ms: number;
  if (typeof value === "number") ms = value;
  else if (typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      && dateOnly(value.slice(0, 10))) ms = Date.parse(value);
  else return;
  if (Number.isSafeInteger(ms) && ms >= 0 && ms <= 8_640_000_000_000_000) return { kind: "once", atMs: ms };
}

function cron(value: unknown): PromptSchedule | undefined {
  if (typeof value !== "string" || bytes(value) > 512) return;
  const expr = value.trim().replace(/\s+/g, " ");
  if (expr.split(" ").length === 5 && isValidCron(expr)) return { kind: "cron", expr };
}

function single(fields: Fields, names: string[]): unknown {
  const keys = names.filter(k => Object.hasOwn(fields, k));
  if (keys.length > 1) throw new Error("ambiguous fields");
  return keys.length ? fields[keys[0]!] : undefined;
}

function timing(job: Fields): PromptSchedule | undefined {
  const value = single(job, ["schedule", "cron", "at", "atMs"]);
  if ("cron" in job) return cron(value);
  if ("at" in job || "atMs" in job) return once(value);
  if (typeof value === "string") return cron(value) ?? once(value);
  if (!record(value)) return;
  if (value.kind === "cron") return cron(value.expr);
  if (value.kind === "once" || value.kind === "at") return once(single(value, ["at", "atMs", "run_at"]));
  return;
}

function unsupported(fields: Fields, allowed: string[], issues: Set<string>): void {
  for (const key of Object.keys(fields)) {
    if (allowed.includes(key)) continue;
    issues.add(/condition|guard|filter/i.test(key) ? "condition" : /script|command|exec|shell/i.test(key) ? "script" :
      /model/i.test(key) ? "model pin" : /deliver|target|channel|recipient|^to$/i.test(key) ? "delivery target" : "incompatible field");
  }
}

function automation(text: string, format: ImportFormat, items: ImportItem[], warnings: string[]): string {
  let jobs: unknown[];
  try { jobs = readJobs(text); }
  catch { throw new Error("Invalid automation JSON. Export only jobs without duplicate fields, private or provider state."); }
  if (jobs.length > 256) throw new Error("Select at most 256 exported jobs");
  const clean = [];
  const identities = new Set<string>();
  for (const [index, job] of jobs.entries()) {
    const skip = (reason: string) => warnings.push(`Job ${index + 1} skipped: ${reason}.`);
    if (!record(job)) { skip("expected an object"); continue; }
    const issues = new Set<string>();
    unsupported(job, ["id", "name", "prompt", "message", "payload", "enabled", "schedule", "cron", "at", "atMs", "timeZone", "timezone", "tz"], issues);
    if (record(job.payload)) {
      unsupported(job.payload, ["kind", "message"], issues);
      if (job.payload.kind !== "agentTurn") issues.add("unsupported payload");
    }
    const spec = record(job.schedule) ? job.schedule : {};
    unsupported(spec, ["kind", "tz", "timeZone", "timezone", ...(spec.kind === "cron" ? ["expr"] : ["at", "atMs", "run_at"])], issues);
    if (issues.size) { skip([...issues].join(", ")); continue; }
    let schedule: PromptSchedule | undefined;
    let timeZone: unknown;
    let prompt: unknown;
    try {
      schedule = timing(job);
      const outer = single(job, ["timeZone", "timezone", "tz"]);
      const inner = single(spec, ["timeZone", "timezone", "tz"]);
      timeZone = outer !== undefined && inner !== undefined ? null : outer === undefined ? inner : outer;
      prompt = single(job, ["prompt", "message", "payload"]);
      if (record(prompt) && "payload" in job) prompt = prompt.message;
    } catch { skip("ambiguous fields"); continue; }
    if (!schedule) { skip("only one-shot instants and five-field cron are supported"); continue; }
    if (timeZone === undefined) {
      timeZone = "UTC";
      if (schedule.kind === "cron") warnings.push(`Job ${index + 1} has no time zone; review as UTC.`);
    }
    if (typeof timeZone !== "string" || !/^[A-Za-z][\w+/-]{0,99}$/.test(timeZone) || !isValidTimeZone(timeZone)) {
      skip("invalid time zone"); continue;
    }
    const name = job.name ?? job.id;
    const key = job.id ?? name;
    if (typeof key !== "string" || !key.trim() || key.length > 256 || typeof name !== "string" || !name.trim() || bytes(name) > 1024 ||
        /\p{C}/u.test(key + name) || importSecret(key) || importSecret(name) || typeof prompt !== "string" || !prompt.trim() ||
        ("enabled" in job && typeof job.enabled !== "boolean")) {
      skip("invalid identity or prompt"); continue;
    }
    const id = digest([format, "schedule", key.normalize()]);
    if (identities.has(id)) throw new Error("Duplicate automation identity");
    identities.add(id);
    const safe = prose(prompt.replace(/\r\n?/g, "\n"), warnings);
    // A scheduled check uses the responsibility summary as its entire prompt.
    if (bytes(safe) > 4096) { skip("prompt exceeds the 4096-byte responsibility limit"); continue; }
    clean.push({ id: key, name, prompt: safe, schedule, timeZone });
    items.push({ id, title: name, kind: "schedule", text: safe, schedule, timeZone, status: "new" });
  }
  return JSON.stringify(clean);
}

/** Pure, synchronous and identical in the renderer and on the receiving host. */
export function previewImport(files: readonly ImportFile[], format: ImportFormat): ImportPreview {
  if (files.length > 256) throw new Error("Select at most 256 files");
  validateImportFiles(files.map(file => ({ ...file, size: bytes(file.text) })), format);
  const warnings: string[] = [];
  const items: ImportItem[] = [];
  const clean = files.map(({ name, text }) => ({ name: name.normalize(), text: text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n") }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  for (const file of clean) {
    const kind = classify(file.name, format);
    if (kind === "schedule") {
      file.text = automation(file.text, format, items, warnings);
      continue;
    }
    file.text = prose(file.text, warnings);
    if (!file.text.trim()) { warnings.push(`${file.name} is empty.`); continue; }
    // Keep each resulting knowledge record editable under ordinary wire limits.
    const chunks = file.text.match(/[\s\S]{1,16384}/gu)!;
    if (chunks.length > 1) warnings.push(`${file.name} split into ${chunks.length} records for review.`);
    for (const [index, text] of chunks.entries()) {
      if (!text.trim()) continue;
      const title = file.name + (chunks.length > 1 ? ` (${index + 1}/${chunks.length})` : "");
      items.push({ id: digest([format, file.name.toLowerCase(), index]), title, kind, text, status: "new" });
    }
  }
  if (items.length > 256) warnings.push("Select at most 256 records per import.");
  validateImportFiles(clean.map(({ name, text }) => ({ name, size: bytes(text) })), format);
  const sourceDigest = digest([format, clean]);
  return { format, files: clean, warnings, items, sourceDigest, digest: sourceDigest };
}
