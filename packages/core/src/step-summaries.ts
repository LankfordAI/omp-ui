// The step-summaries wire contract (issue #1689). Pure — zero runtime imports —
// because the renderer imports it through the @omp-ui/core/step-summaries
// subpath; step-summaries-extension.ts interpolates these same constants, so
// the publisher and the parser can never drift.
//
// Upstream omp 19.4.11 captions tool-calling assistant steps only inside its
// interactive TUI EventController. In `--mode rpc-ui`, omp never instantiates
// EventController, so no `step-summary` model_usage entries are written and no
// RPC frame carries captions. This bridge runs upstream's exact
// completeSideRequest + journalCompletion pipeline inside an omp extension,
// replays saved `model_usage` captions on arm/switch/branch/tree, and publishes
// the current branch's caption map on `ui.setStatus`.

/** setStatus key the generated bridge publishes on. Routed, never rendered raw. */
export const STEP_SUMMARIES_STATUS_KEY = "omp-ui:step-summaries";

/** Hidden slash command: bare = arm + rebuild + republish. */
export const STEP_SUMMARIES_COMMAND = "omp-ui-step-summaries";

/** model_usage purpose the bridge journals its side request under — upstream's own. */
export const STEP_SUMMARY_USAGE_PURPOSE = "step-summary";

/** Mirrors upstream STEP_CAPTION_MAX_WIDTH (utils/caption.ts). */
export const STEP_SUMMARY_MAX_CHARS = 120;

/** Cap on serialized status payload (matches async-jobs / composer-predictions discipline). */
export const STEP_SUMMARIES_STATUS_BYTE_LIMIT = 64 * 1024;

/** Cap on retained captions per snapshot to keep status frames bounded on huge sessions. */
export const STEP_SUMMARIES_MAX_ENTRIES = 200;

export interface StepSummariesSnapshot {
  version: 1;
  processKey: string;
  revision: number;
  available: boolean;
  unavailable: string | null;
  /** Effective display.stepSummaries setting as last observed in omp. */
  enabled: boolean;
  /** Session id the captions map belongs to; null when unpersisted/unbound. */
  sessionId: string | null;
  /** Assistant message timestamp (stringified integer ms) -> normalized one-line caption. */
  captions: Record<string, string>;
}

/** The hidden prompt that binds the bridge and republishes captions for the current branch. */
export function stepSummariesArmMessage(): string {
  return `/${STEP_SUMMARIES_COMMAND}`;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const TIMESTAMP_KEY_RE = /^\d+$/;
// Strip ASCII control characters (including CR/LF/TAB) and collapse whitespace.
function stripControlChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? " " : text[i]!;
  }
  return out;
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xdc00 && code < 0xe000) bytes += 0;
    else if (code >= 0xd800 && code < 0xdc00) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}
function sanitizeCaption(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = stripControlChars(value).replace(/\s+/g, " ").trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length <= STEP_SUMMARY_MAX_CHARS) return cleaned;
  return `${cleaned.slice(0, STEP_SUMMARY_MAX_CHARS - 1).trimEnd()}\u2026`;
}

/** Total parser; null for anything malformed or over the byte limit. */
export function parseStepSummariesSnapshot(
  text: string | undefined,
): StepSummariesSnapshot | null {
  if (typeof text !== "string" || text.length === 0) return null;
  if (utf8ByteLength(text) > STEP_SUMMARIES_STATUS_BYTE_LIMIT) return null;

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }

  const obj = asObject(raw);
  if (obj === null) return null;
  if (obj.version !== 1) return null;
  if (!isNonEmptyString(obj.processKey)) return null;
  if (typeof obj.revision !== "number" || !Number.isInteger(obj.revision) || obj.revision < 1) {
    return null;
  }
  if (typeof obj.available !== "boolean") return null;
  if (obj.unavailable !== null && !isNonEmptyString(obj.unavailable)) return null;
  if (typeof obj.enabled !== "boolean") return null;
  if (obj.sessionId !== null && !isNonEmptyString(obj.sessionId)) return null;

  const rawCaptions = asObject(obj.captions);
  if (rawCaptions === null) return null;

  const keys = Object.keys(rawCaptions);
  if (keys.length > STEP_SUMMARIES_MAX_ENTRIES) return null;

  const captions: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const key of keys) {
    if (!Object.hasOwn(rawCaptions, key)) continue;
    if (!TIMESTAMP_KEY_RE.test(key)) return null;
    const num = Number(key);
    if (!Number.isSafeInteger(num) || num < 0) return null;
    const sanitized = sanitizeCaption(rawCaptions[key]);
    if (sanitized === null) return null;
    captions[key] = sanitized;
  }

  return {
    version: 1,
    processKey: obj.processKey,
    revision: obj.revision,
    available: obj.available,
    unavailable: obj.unavailable,
    enabled: obj.enabled,
    sessionId: obj.sessionId,
    captions,
  };
}

/**
 * Look up a step caption by assistant message timestamp.
 * Mirrors upstream's `display.stepSummaries ? stepSummariesFromUsage(...) : undefined`:
 * when the setting is off, saved captions are hidden on replay too.
 */
export function lookupStepSummary(
  snapshot: StepSummariesSnapshot | null | undefined,
  timestamp: number | undefined,
): string | undefined {
  if (snapshot === null || snapshot === undefined || !snapshot.enabled) return undefined;
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return undefined;
  const key = String(timestamp);
  return Object.hasOwn(snapshot.captions, key) ? snapshot.captions[key] : undefined;
}
