import {
  SESSION_REFERENCE_HINTS,
  splitArtifactReferenceContext,
  splitArtifactRefreshContext,
  splitLegacyArtifactRefreshRequest,
} from "../artifact-references";

/**
 * Pure visible-prose projection shared by main-process session context preview
 * and renderer transcript/queue stripping. Matches the EXACT wire block grammar
 * from attachment-routing.ts, document-context.ts, wire-blocks.ts,
 * session-references.ts, annotations.ts, and mentions.ts.
 */

const REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/gi;
const ROUTING_PREFIX = "[omp-ui attachment routing: For tool calls, this prompt's attached ";
const ROUTING_RESTART = " Attachment handles restart at 1 for each prompt.";
const ROUTING_CLOSE = "]";
const ATTACHED_DOCS_RE = /(?:^|\n\n)<attached documents>\n((?:[^\n]*\n?)*?)<\/attached documents>$/;
const SESSION_REF_OPEN = "<session references>";
const SESSION_REF_CLOSE = "</session references>";
const SESSION_REF_FIELDS = ["- title: ", "  session: ", "  machine: ", "  path: "] as const;
const ANNOTATIONS_OPEN = "<annotations>";
const ANNOTATIONS_CLOSE = "</annotations>";
const FILE_CONTEXT_OPEN = '\n\n<file path="';
const FILE_CONTEXT_HEADER_END = '">\n';
const FILE_CONTEXT_CLOSE = "\n</file>";

function stripAttachmentRouting(raw: string): string {
  const at = raw.lastIndexOf(ROUTING_PREFIX);
  if (at === -1) return raw;
  if (at !== 0 && raw.slice(at - 2, at) !== "\n\n") return raw;
  const tail = raw.slice(at);
  const head = tail.split("\n", 1)[0]!;
  const count = head.split("attachment://").length - 1;
  if (!Number.isSafeInteger(count) || count <= 0) return raw;
  const handles = Array.from({ length: count }, (_, i) => `attachment://${i + 1}`).join(", ");
  const subject = count === 1 ? "image is" : "images are";
  const expectedHead = `${ROUTING_PREFIX}${subject} available as ${handles}.${ROUTING_RESTART}`;
  if (tail === `${expectedHead}${ROUTING_CLOSE}`) {
    return at === 0 ? "" : raw.slice(0, at - 2);
  }
  const filesLead = count === 1
    ? " The same image is saved as a file:"
    : " The same images are saved as files, in the same order:";
  const lead = `${expectedHead}${filesLead}\n`;
  const close = `\n${ROUTING_CLOSE}`;
  if (!tail.startsWith(lead) || !tail.endsWith(close) || tail.length < lead.length + close.length) return raw;
  const files = tail.slice(lead.length, -close.length).split("\n");
  if (files.length !== count || !files.every((f) => f.trim() !== "")) return raw;
  return at === 0 ? "" : raw.slice(0, at - 2);
}

function stripAttachedDocuments(text: string): string {
  const match = ATTACHED_DOCS_RE.exec(text);
  if (match === null) return text;
  const lines = match[1]!.split("\n").filter((l) => l !== "");
  if (lines.length === 0) return text;
  for (const line of lines) {
    const sep = line.lastIndexOf(": ");
    if (sep <= 0 || sep + 2 >= line.length) return text;
  }
  return text.slice(0, match.index);
}

function stripSessionReferences(text: string): string {
  if (!text.startsWith(`${SESSION_REF_OPEN}\n`)) return text;
  const closeIdx = text.indexOf(`\n${SESSION_REF_CLOSE}`, SESSION_REF_OPEN.length);
  if (closeIdx === -1) return text;
  const afterClose = closeIdx + SESSION_REF_CLOSE.length + 1;
  if (afterClose !== text.length && !text.startsWith("\n\n", afterClose)) return text;
  const lines = text.slice(SESSION_REF_OPEN.length + 1, closeIdx).split("\n");
  const hint = lines[0] ?? "";
  const validHint =
    SESSION_REFERENCE_HINTS.includes(hint) ||
    hint.startsWith("Referenced sessions (");
  if (!validHint || lines.length < 5 || (lines.length - 1) % 4 !== 0) return text;
  for (let i = 1; i < lines.length; i += 4) {
    for (let f = 0; f < SESSION_REF_FIELDS.length; f++) {
      if (!lines[i + f]!.startsWith(SESSION_REF_FIELDS[f]!)) return text;
    }
  }
  return afterClose === text.length ? "" : text.slice(afterClose + 2);
}

function stripAnnotations(text: string): string {
  if (!text.startsWith(`${ANNOTATIONS_OPEN}\n`)) return text;
  const closeIdx = text.indexOf(`\n${ANNOTATIONS_CLOSE}`, ANNOTATIONS_OPEN.length);
  if (closeIdx === -1) return text;
  const afterClose = closeIdx + ANNOTATIONS_CLOSE.length + 1;
  if (afterClose !== text.length && !text.startsWith("\n\n", afterClose)) return text;
  const body = text.slice(ANNOTATIONS_OPEN.length + 1, closeIdx);
  const lines = body.split("\n");
  let i = 0;
  let count = 0;
  while (i < lines.length) {
    let quotes = 0;
    while (i < lines.length && lines[i]!.startsWith(">")) {
      const line = lines[i]!;
      if (line !== ">" && !line.startsWith("> ")) return text;
      quotes++;
      i++;
    }
    if (quotes === 0) return text;
    while (i < lines.length && lines[i] !== "") {
      if (lines[i]!.startsWith(">") || lines[i]!.startsWith("<")) return text;
      i++;
    }
    count++;
    if (i < lines.length) {
      if (lines[i] !== "" || i === lines.length - 1) return text;
      i++;
    }
  }
  if (count === 0) return text;
  return afterClose === text.length ? "" : text.slice(afterClose + 2);
}

function stripResolvedFileMentions(text: string): string {
  function parseBlock(blockStart: number): boolean {
    if (!text.startsWith(FILE_CONTEXT_OPEN, blockStart)) return false;
    const pathStart = blockStart + FILE_CONTEXT_OPEN.length;
    const headerEnd = text.indexOf(FILE_CONTEXT_HEADER_END, pathStart);
    if (headerEnd === -1 || headerEnd === pathStart) return false;
    const bodyStart = headerEnd + FILE_CONTEXT_HEADER_END.length;
    let close = text.indexOf(FILE_CONTEXT_CLOSE, bodyStart);
    while (close !== -1) {
      const afterClose = close + FILE_CONTEXT_CLOSE.length;
      if (afterClose === text.length) return true;
      if (text.startsWith(FILE_CONTEXT_OPEN, afterClose) && parseBlock(afterClose)) return true;
      close = text.indexOf(FILE_CONTEXT_CLOSE, close + 1);
    }
    return false;
  }
  let pos = text.indexOf(FILE_CONTEXT_OPEN);
  while (pos !== -1) {
    if (parseBlock(pos)) return text.slice(0, pos);
    pos = text.indexOf(FILE_CONTEXT_OPEN, pos + 1);
  }
  return text;
}

export function extractRawTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") {
      parts.push(b.text);
    }
  }
  return parts.join("\n");
}

/**
 * Peels omp-ui's canonical wire envelope stack in exact mirror order of
 * `userContentFromContent` and `splitQueuedWireText`:
 * 1. `<system-reminder>…</system-reminder>`
 * 2. `[omp-ui attachment routing: …]`
 * 3. `<attached documents>…</attached documents>`
 * 4. Leading stack: artifact refresh → `<session references>` → artifact refs → legacy refresh → `<annotations>`
 * 5. Terminal resolved `<file path="…">…</file>` mention blocks
 */
export function stripOmpUiWireBlocks(raw: string): string {
  let text = raw.replace(REMINDER_RE, "");
  text = stripAttachmentRouting(text);
  text = stripAttachedDocuments(text);
  text = splitArtifactRefreshContext(text).text;
  text = stripSessionReferences(text);
  text = splitArtifactReferenceContext(text).text;
  text = splitLegacyArtifactRefreshRequest(text).text;
  text = stripAnnotations(text);
  text = stripResolvedFileMentions(text);
  return text.trim();
}

export interface ProjectedSessionEntry {
  entryId: string;
  role: "user" | "assistant";
  text: string;
}

/**
 * Project one raw JSONL / RPC message entry to visible human/assistant prose.
 * Returns null for system messages, hidden/custom messages, tool calls/results,
 * thinking/narration-only entries, streaming messages, or empty text.
 */
export function projectSessionMessageProse(
  entryId: string,
  message: unknown,
): ProjectedSessionEntry | null {
  if (!message || typeof message !== "object") return null;
  const msg = message as Record<string, unknown>;
  const role = msg.role;
  if (role !== "user" && role !== "assistant") return null;
  if (msg.streaming === true || msg.hidden === true || msg.synthetic === true) return null;
  if (typeof msg.customType === "string" && msg.customType.length > 0) return null;
  const raw = extractRawTextFromContent(msg.content);
  if (!raw.trim()) return null;
  const cleaned = role === "user" ? stripOmpUiWireBlocks(raw) : raw.replace(REMINDER_RE, "").trim();
  if (!cleaned) return null;
  return { entryId, role, text: cleaned };
}

/** First complete sentence up to maxChars (default 400), deterministic local extract. */
export function firstSentenceExtract(text: string, maxChars = 400): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const match = normalized.match(/^(.{1,400}?[.!?])(?:\s|$)/);
  if (match && match[1]!.length <= maxChars) return match[1]!;
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars - 1).trimEnd();
  return `${slice}…`;
}

/**
 * Deterministic anchor key from sessionId, role, and cleaned text plus occurrence
 * index on the current branch. Does not depend on transient render IDs.
 */
export function stableMessageAnchor(
  sessionId: string,
  role: "user" | "assistant",
  cleanedText: string,
  occurrence: number,
): string {
  const input = `${sessionId}\0${role}\0${cleanedText}`;
  let h1 = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    h1 ^= BigInt(input.charCodeAt(i));
    h1 = (h1 * prime) & mask;
  }
  return `${h1.toString(16).padStart(16, "0")}:${occurrence}`;
}
