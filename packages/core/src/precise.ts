// The precise-mode wire contract (omp 19.6.0, issue #1747). Pure — zero runtime
// imports — because the renderer imports it directly via @omp-ui/core/precise,
// matching vibe.ts and plan.ts. The generating half lives in precise-extension.ts
// and consumes these same constants so the two sides of the channel never drift.
//
// Upstream `/precise` is TUI-only (builtin-modes.ts defines handleTui only; no
// RPC command and no get_state field). The generated bridge drives AgentSession's
// public getPreciseModeState / setPreciseModeState and sessionManager.appendModeChange,
// joining the shared mode-transition chain under Symbol.for("omp-ui:mode-transition").

/** `setStatus` key carrying the JSON precise-mode snapshot. Routed, never rendered raw. */
export const PRECISE_STATUS_KEY = "omp-ui:precise";

/** Hidden slash command the spawner arms with, and the renderer dispatches on. */
export const PRECISE_COMMAND = "omp-ui-precise";

/** Arg prefix separating the hidden arm from one correlated precise command. */
export const PRECISE_COMMAND_ARG_PREFIX = "command ";

/** Upstream TurnRecovery max auto-corrections per turn (`PRECISE_MAX_CORRECTIONS`). */
export const PRECISE_MAX_CORRECTIONS = 3;

/** Hard cap on the serialized snapshot (UTF-8 bytes). */
export const PRECISE_STATUS_BYTE_LIMIT = 16 * 1024;

export const PRECISE_COMMANDS = ["toggle", "on", "off"] as const;
export type PreciseSubcommand = (typeof PRECISE_COMMANDS)[number];

/** What the root bridge publishes on {@link PRECISE_STATUS_KEY}. */
export interface PreciseSnapshot {
  version: 1;
  processKey: string;
  sessionId: string;
  revision: number;
  available: boolean;
  unavailable: string | null;
  enabled: boolean;
  /** Latest correlated command outcome, or null. */
  result: { requestId: string; ok: boolean; text: string } | null;
}

/** One dispatched precise command, sent inside {@link preciseMessage}. */
export interface PreciseCommandRequest {
  requestId: string;
  sessionId: string;
  processKey: string;
  command: PreciseSubcommand;
}

/** Hidden slash command that arms the bridge and binds its UI context. */
export function preciseArmMessage(): string {
  return `/${PRECISE_COMMAND}`;
}

/** Hidden slash command carrying one correlated precise command. */
export function preciseMessage(request: PreciseCommandRequest): string {
  return `/${PRECISE_COMMAND} ${PRECISE_COMMAND_ARG_PREFIX}${JSON.stringify(request)}`;
}

/** Parsed TurnRecovery precise-mode auto-correction notice. */
export interface PreciseCorrectionNotice {
  count: number;
  max: number;
  prediction: string;
}

const PRECISE_NOTICE_RE = /^Precise mode \((\d+)\/(\d+)\):\s*(.*)$/s;

/**
 * Parses omp's TurnRecovery precise-mode notice frame:
 * `{ type: "notice", level: "info", source: "precise", message: "Precise mode (N/3): <prediction>" }`.
 */
export function parsePreciseCorrectionNotice(
  source: string | undefined,
  message: string,
): PreciseCorrectionNotice | null {
  if (source !== "precise") return null;
  const match = PRECISE_NOTICE_RE.exec(message);
  if (match === null) return null;
  const count = Number(match[1]);
  const max = Number(match[2]);
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(max) || max <= 0) {
    return null;
  }
  return { count, max, prediction: (match[3] ?? "").trim() };
}

const INVALID = Symbol("invalid");

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function nullableString(value: unknown): string | null | typeof INVALID {
  if (value === null) return null;
  return typeof value === "string" ? value : INVALID;
}

function utf8Length(text: string): number {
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

function parseResult(
  value: unknown,
): PreciseSnapshot["result"] | typeof INVALID {
  if (value === null) return null;
  const record = asRecord(value);
  if (record === null) return INVALID;
  const requestId = nonEmptyString(record.requestId);
  if (requestId === null) return INVALID;
  if (typeof record.ok !== "boolean") return INVALID;
  if (typeof record.text !== "string") return INVALID;
  return { requestId, ok: record.ok, text: record.text };
}

/**
 * Parses the JSON published on {@link PRECISE_STATUS_KEY}, from either a decoded
 * object or a raw status string. Malformed or over-budget payloads return null.
 */
export function parsePreciseSnapshot(value: unknown): PreciseSnapshot | null {
  if (typeof value === "string") {
    if (utf8Length(value) > PRECISE_STATUS_BYTE_LIMIT) return null;
    value = safeParse(value);
  }
  const record = asRecord(value);
  if (record === null) return null;
  if (record.version !== 1) return null;
  const processKey = nonEmptyString(record.processKey);
  if (processKey === null) return null;
  if (typeof record.sessionId !== "string") return null;
  if (
    typeof record.revision !== "number" ||
    !Number.isSafeInteger(record.revision) ||
    record.revision < 1
  ) {
    return null;
  }
  if (typeof record.available !== "boolean") return null;
  const unavailable = nullableString(record.unavailable);
  if (unavailable === INVALID) return null;
  if (typeof record.enabled !== "boolean") return null;
  const result = parseResult(record.result);
  if (result === INVALID) return null;
  return {
    version: 1,
    processKey,
    sessionId: record.sessionId,
    revision: record.revision,
    available: record.available,
    unavailable,
    enabled: record.enabled,
    result,
  };
}

const VALID_COMMANDS: ReadonlySet<string> = new Set(PRECISE_COMMANDS);

/** Strictly parses one command request out of hidden-command args. */
export function parsePreciseCommandRequest(args: string): PreciseCommandRequest | null {
  const trimmed = args.trim();
  if (!trimmed.startsWith(PRECISE_COMMAND_ARG_PREFIX)) return null;
  const payload = trimmed.slice(PRECISE_COMMAND_ARG_PREFIX.length);
  const record = asRecord(safeParse(payload));
  if (record === null) return null;
  const keys = Object.keys(record);
  if (keys.length !== 4) return null;
  const requestId = nonEmptyString(record.requestId);
  const sessionId = nonEmptyString(record.sessionId);
  const processKey = nonEmptyString(record.processKey);
  if (requestId === null || sessionId === null || processKey === null) return null;
  if (typeof record.command !== "string" || !VALID_COMMANDS.has(record.command)) return null;
  return {
    requestId,
    sessionId,
    processKey,
    command: record.command as PreciseSubcommand,
  };
}
