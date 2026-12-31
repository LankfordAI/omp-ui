// The session-capabilities wire contract. Pure — zero imports — because the
// renderer imports it directly via the @omp-ui/core/capabilities subpath,
// exactly like advisor-stats.ts and mcp-status.ts. The generating half (which
// writes the extension file) lives in capabilities-extension.ts and consumes
// these same constants, so the two sides of the channel can never drift.

/**
 * `setStatus` key carrying the JSON capability snapshot. Routed, never
 * rendered raw. A snapshot describes the root live session's loaded skills and
 * complete registered tool roster; MCP configuration is resolved separately by
 * omp-ui's own config reader.
 */
export const CAPABILITIES_STATUS_KEY = "omp-ui:capabilities";

/** Hidden slash command the spawner sends to bind and arm the bridge. */
export const CAPABILITIES_COMMAND = "omp-ui-capabilities";

/** Per-description cap on the wire; the rest stays in the session's memory. */
export const CAPABILITY_DESCRIPTION_LIMIT = 2_048;

/** Maximum MCP resources carried in a single snapshot (well inside CAPABILITY_STATUS_BYTE_LIMIT). */
export const CAPABILITY_MCP_RESOURCES_MAX = 200;

/** Per-field cap for MCP resource label and description on the wire. */
export const CAPABILITY_MCP_RESOURCE_FIELD_LIMIT = 200;

/**
 * Hard cap on the serialized snapshot (UTF-8 bytes). The publisher replaces an
 * over-budget roster with a `payload-too-large` unavailable snapshot rather
 * than emitting a partial inventory; the parser rejects anything over it.
 */
export const CAPABILITY_STATUS_BYTE_LIMIT = 256 * 1024;

export type CapabilitySectionId = "mcp" | "skills" | "tools";

/** Why a section could not be observed. Never confused with an empty roster. */
export type CapabilityReason =
  | "missing-api"
  | "read-failed"
  | "payload-too-large";

export type CapabilitySection<T> =
  | { status: "available"; items: T[] }
  | { status: "unavailable"; reason: CapabilityReason };

export interface CapabilitySkill {
  name: string;
  description: string;
  /** True when `description` was cut at {@link CAPABILITY_DESCRIPTION_LIMIT}. */
  descriptionTruncated: boolean;
  /** SKILL.md path; kept verbatim as identity, control chars are display-only. */
  filePath: string;
  /** Raw source label, or null when unrecognized. */
  source: string | null;
  /** Recognized discovery scope only; synthesized/temporary scopes are null. */
  scope: "user" | "project" | null;
  /** hide metadata; null when the field is absent. Hidden ≠ not loaded. */
  hidden: boolean | null;
}

export interface CapabilityTool {
  name: string;
  description: string;
  descriptionTruncated: boolean;
  source: "builtin" | "extension" | "mcp" | "sdk" | "unknown";
  /** Source path only when OMP reports an actual identity, else null. */
  sourcePath: string | null;
  /** Membership in the enabled-name set; null when that API is missing. */
  enabled: boolean | null;
  /** Membership in the model-directly-exposed set; null when unknown. */
  direct: boolean | null;
  /** Mounted as a tool command (omp 19.1+) or an `xd://` device (older omp); null when neither API is present. */
  mounted: boolean | null;
  /** Reachable through the Eval bridge; null when that API is missing. */
  evalBridge: boolean | null;
  /** Exact MCP ownership from tool metadata; null when unknown. */
  mcpServerName: string | null;
  mcpToolName: string | null;
}

/** One row of omp's own magic-keyword table with its settings gate applied. */
export interface CapabilityMagicKeyword {
  /** omp's keyword id (`magicKeywords.<id>`, `<id>-notice`). */
  id: string;
  /** The prose word omp matches. */
  word: string;
  /** Tools omp requires in the enabled roster before it attaches the notice. */
  requires: string[];
  /** magicKeywords.enabled && magicKeywords.&lt;id&gt;, from omp's layered settings. */
  enabled: boolean;
}

/** One live MCP resource advertised by a connected MCP server (omp 19.5.0, issue #1720). */
export interface CapabilityMcpResource {
  server: string;
  uri: string;
  label: string;
  description: string;
}

export interface CapabilitySnapshot {
  version: 1;
  /** Per-process identity; a new key replaces the predecessor's inventory. */
  processKey: string;
  /** Root session id at sample time; null while unobserved. */
  sessionId: string | null;
  /** Strictly increasing per published replacement. */
  revision: number;
  /** Last published change (not a heartbeat). */
  updatedAt: number;
  ompVersion: string | null;
  /** `skillsSettings.enableSkillCommands`; null when unreadable. */
  skillCommandsEnabled: boolean | null;
  /** `media.enabled` from omp's layered settings; null/undefined when unreadable or from an older bridge. */
  mediaEnabled?: boolean | null;
  skills: CapabilitySection<CapabilitySkill>;
  tools: CapabilitySection<CapabilityTool>;
  /** omp's own keyword table with its settings gate. */
  magicKeywords: CapabilitySection<CapabilityMagicKeyword>;
  /** Live MCP resources from connected MCP servers (omp 19.5.0, issue #1720). */
  mcpResources: CapabilitySection<CapabilityMcpResource>;
  /**
   * Whether this bridge can execute tool mutations at all. A legacy bridge
   * that predates tool control omits the field; the parser maps that to
   * `"unsupported"` so the roster stays inspectable but not mutable. Never
   * inferred from an OMP version string.
   */
  toolControl: "available" | "unsupported";
  /**
   * The most recent correlated mutation result retained by the publisher
   * until it is replaced or the root session id changes; null before the
   * first mutation (and on any legacy snapshot).
   */
  toolMutation: CapabilityToolMutation | null;
  /**
   * The most recent correlated MCP-override result, retained like
   * {@link toolMutation} until it is replaced or the root session id changes;
   * null before the first override and on any legacy snapshot.
   */
  overrideMutation: CapabilityOverrideMutation | null;
}

export type SessionCapabilitiesResult =
  | { status: "available"; snapshot: CapabilitySnapshot }
  | { status: "starting" | "bridge-unavailable" | "terminal" | "not-live" | "missing-session" };

/**
 * Outcome of one deliberate tool enable/disable attempt inside the runtime.
 * `applied` is the only success: it requires the published Tools section to
 * actually report the requested enabled membership for the requested name.
 */
export type ToolMutationStatus =
  | "applied"
  | "busy"
  | "stale"
  | "unsupported"
  | "unknown-tool"
  | "mode-required"
  | "expired"
  | "apply-failed"
  | "not-applied";

/**
 * Outcome of one deliberate MCP-override apply inside the runtime (issue
 * #1431). `applied` is the only success: it requires the published Tools
 * roster to agree with the effective mask (every masked server's tools absent;
 * every unmasked, mask-owned tool present). No `unknown-server` status: a
 * server name no roster tool carries yet applies as a no-op until discovery
 * adds it — the digest-change reconcile covers the later arrival.
 */
export type CapabilityOverrideStatus =
  | "applied"
  | "busy"
  | "stale"
  | "unsupported"
  | "expired"
  | "apply-failed"
  | "not-applied";

/** A correlated MCP-override result carried on every snapshot after the request. */
export interface CapabilityOverrideMutation {
  /** UUID minted in main; the observer's correlation key. */
  id: string;
  /** The full effective map echoed for correlation. */
  mcpServers: Record<string, boolean>;
  status: CapabilityOverrideStatus;
}

/**
 * The exact payload main sends inside the hidden capabilities command for one
 * MCP-override apply. Carries the FULL effective `mcpServers` map, not a
 * delta. Identity fields are checked inside the runtime lock before any
 * mutation; `expiresAt` is main-clock ms, re-checked after queue acquisition.
 */
export interface CapabilityOverrideRequest {
  /** Generated in main, never in the renderer. */
  id: string;
  processKey: string;
  sessionId: string | null;
  /** The FULL effective mcpServers map, not a delta. */
  mcpServers: Record<string, boolean>;
  /** Absolute deadline (main clock); the apply refuses after it. */
  expiresAt: number;
}

/** A correlated mutation result carried on every snapshot after the request. */
export interface CapabilityToolMutation {
  /** UUID minted in main; the observer's correlation key. */
  id: string;
  name: string;
  enabled: boolean;
  status: ToolMutationStatus;
}

/**
 * The exact payload the main process sends inside the hidden capabilities
 * command. Identity fields are checked inside the runtime lock before any
 * mutation; `expiresAt` is main-clock ms, re-checked after queue acquisition.
 */
export interface CapabilityToolMutationRequest {
  /** Generated in main, never in the renderer. */
  id: string;
  processKey: string;
  sessionId: string | null;
  /** Exact registry identity; may contain spaces and punctuation. */
  name: string;
  enabled: boolean;
  /** Absolute deadline (main clock); mutation refuses after it. */
  expiresAt: number;
}

/**
 * Reply for the `setSessionToolEnabled` backend request. `applied` carries the
 * confirmed snapshot; everything else is a refusal or an unconfirmed outcome —
 * `unconfirmed` means the change may have landed but could not be observed
 * before the deadline, which is deliberately not reported as success.
 */
export type SetSessionToolEnabledResult =
  | { status: "applied"; snapshot: CapabilitySnapshot }
  | {
      status:
        | Exclude<ToolMutationStatus, "applied">
        | "missing-session"
        | "not-live"
        | "terminal"
        | "bridge-unavailable"
        | "starting"
        | "unconfirmed";
    };

/**
 * Reply for the `setSessionCapabilityOverrides` backend request (issue
 * #1431). Skills report what persisted and whether a live session is
 * relaunching; MCP reports the bridge apply's outcome.
 */
export interface SetSessionCapabilityOverridesResult {
  skills: "persisted" | "relaunching" | "dormant";
  mcp:
    | "applied"
    | "unconfirmed"
    | "busy"
    | "stale"
    | "unsupported"
    | "expired"
    | "apply-failed"
    | "not-applied"
    | "missing-session"
    | "not-live"
    | "terminal"
    | "bridge-unavailable"
    | "starting"
    | "skipped-relaunching";
}

/**
 * Parses the JSON published on {@link CAPABILITIES_STATUS_KEY}. Builds a
 * freshly constructed allowlist DTO — unknown fields never enter the result.
 * Any malformed member rejects the snapshot as a whole (null), so bad data can
 * never surface as an empty successful inventory.
 */
export function parseCapabilitySnapshot(text: string | undefined): CapabilitySnapshot | null {
  if (!text) return null;
  if (utf8Length(text) > CAPABILITY_STATUS_BYTE_LIMIT) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1) return null;
  if (typeof record.processKey !== "string" || record.processKey.length === 0) return null;
  if (record.sessionId !== null && typeof record.sessionId !== "string") return null;
  if (typeof record.revision !== "number" || !Number.isInteger(record.revision) || record.revision <= 0) return null;
  if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) return null;
  if (record.ompVersion !== null && typeof record.ompVersion !== "string") return null;
  const skillCommandsEnabled = nullableBoolean(record.skillCommandsEnabled);
  if (skillCommandsEnabled === INVALID) return null;
  const mediaEnabled =
    record.mediaEnabled === undefined ? undefined : nullableBoolean(record.mediaEnabled);
  if (mediaEnabled === INVALID) return null;
  const skills = parseSection(record.skills, parseSkill);
  if (skills === INVALID) return null;
  const tools = parseSection(record.tools, parseTool);
  if (tools === INVALID) return null;
  if (tools.status === "available") {
    const names = new Set<string>();
    for (const tool of tools.items) {
      if (names.has(tool.name)) return null;
      names.add(tool.name);
    }
  }
  // A snapshot from an older omp-ui bridge has no keyword section; the gate
  // then behaves as if every keyword were on, exactly as before.
  const magicKeywords =
    record.magicKeywords === undefined
      ? { status: "unavailable", reason: "missing-api" } as const
      : parseSection(record.magicKeywords, parseMagicKeyword);
  if (magicKeywords === INVALID) return null;
  if (magicKeywords.status === "available") {
    const ids = new Set<string>();
    for (const keyword of magicKeywords.items) {
      if (ids.has(keyword.id)) return null;
      ids.add(keyword.id);
    }
  }
  // A snapshot from an older omp-ui bridge has no MCP resources section;
  // default to unavailable/missing-api so rolling upgrades stay parseable.
  const mcpResources =
    record.mcpResources === undefined
      ? ({ status: "unavailable", reason: "missing-api" } as const)
      : parseSection(record.mcpResources, parseMcpResource);
  if (mcpResources === INVALID) return null;
  if (mcpResources.status === "available") {
    if (mcpResources.items.length > CAPABILITY_MCP_RESOURCES_MAX) return null;
    const seen = new Set<string>();
    for (const resource of mcpResources.items) {
      const pair = `${resource.server}\u0000${resource.uri}`;
      if (seen.has(pair)) return null;
      seen.add(pair);
    }
  }
  let toolControl: "available" | "unsupported" = "unsupported";
  if (record.toolControl !== undefined) {
    if (record.toolControl !== "available" && record.toolControl !== "unsupported") return null;
    toolControl = record.toolControl;
  }
  let toolMutation: CapabilityToolMutation | null = null;
  if (record.toolMutation !== undefined && record.toolMutation !== null) {
    toolMutation = parseCapabilityToolMutation(record.toolMutation);
    if (toolMutation === null) return null;
  }
  // A legacy bridge publishes no override record; it maps to null like
  // toolMutation. A malformed member maps to null — never a whole-snapshot
  // rejection, so the roster stays inspectable when one result half-reads.
  let overrideMutation: CapabilityOverrideMutation | null = null;
  if (record.overrideMutation !== undefined && record.overrideMutation !== null) {
    overrideMutation = parseCapabilityOverrideMutation(record.overrideMutation);
  }
  return {
    version: 1,
    processKey: record.processKey,
    sessionId: (record.sessionId as string | null) ?? null,
    revision: record.revision,
    updatedAt: record.updatedAt,
    ompVersion: (record.ompVersion as string | null) ?? null,
    skillCommandsEnabled,
    ...(mediaEnabled !== undefined ? { mediaEnabled } : {}),
    skills,
    tools,
    magicKeywords,
    mcpResources,
    toolControl,
    toolMutation,
    overrideMutation,
  };
}

/** Hidden slash command that arms the bridge and binds its UI context. */
export function capabilitiesMessage(): string {
  return `/${CAPABILITIES_COMMAND}`;
}

/** Every status the mutation protocol may report; the generated bridge shares this list. */
export const TOOL_MUTATION_STATUSES = [
  "applied",
  "busy",
  "stale",
  "unsupported",
  "unknown-tool",
  "mode-required",
  "expired",
  "apply-failed",
  "not-applied",
] as const satisfies readonly ToolMutationStatus[];

/** Every status the MCP-override protocol may report; the generated bridge shares this list. */
export const OVERRIDE_STATUSES = [
  "applied",
  "busy",
  "stale",
  "unsupported",
  "expired",
  "apply-failed",
  "not-applied",
] as const satisfies readonly CapabilityOverrideStatus[];

/** Arg prefix distinguishing an MCP-override verb from the no-args arm/read path. */
export const CAPABILITIES_OVERRIDE_ARG_PREFIX = "mcp ";

/**
 * Hidden slash command requesting one MCP-override apply with an explicit
 * correlated completion. The payload is JSON — server names are exact and may
 * contain whitespace — and carries the FULL effective map, never a delta.
 */
export function capabilityOverrideMessage(
  request: CapabilityOverrideRequest,
): string {
  return `/${CAPABILITIES_COMMAND} ${CAPABILITIES_OVERRIDE_ARG_PREFIX}${JSON.stringify(request)}`;
}

/**
 * Strictly parses an override request embedded in command args. Malformed or
 * over-budget payloads return null — never the no-args arm path. Unknown
 * fields are rejected so a future schema cannot be silently half-applied.
 */
export function parseCapabilityOverrideRequest(
  args: string,
): CapabilityOverrideRequest | null {
  const trimmed = args.trim();
  if (!trimmed.startsWith(CAPABILITIES_OVERRIDE_ARG_PREFIX)) return null;
  const json = trimmed.slice(CAPABILITIES_OVERRIDE_ARG_PREFIX.length);
  if (utf8Length(`/${CAPABILITIES_COMMAND} ${json}`) > CAPABILITY_STATUS_BYTE_LIMIT) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  return validateOverrideRequest(parsed);
}

function validateOverrideRequest(value: unknown): CapabilityOverrideRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = ["expiresAt", "id", "mcpServers", "processKey", "sessionId"];
  if (keys.length !== expected.length) return null;
  for (let i = 0; i < expected.length; i++) if (keys[i] !== expected[i]) return null;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (typeof record.processKey !== "string" || record.processKey.length === 0) return null;
  if (record.sessionId !== null && typeof record.sessionId !== "string") return null;
  const mcpServers = validateBooleanMap(record.mcpServers);
  if (mcpServers === null) return null;
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return null;
  return {
    id: record.id,
    processKey: record.processKey,
    sessionId: (record.sessionId as string | null) ?? null,
    mcpServers,
    expiresAt: record.expiresAt,
  };
}

function validateBooleanMap(value: unknown): Record<string, boolean> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key !== "string" || key.length === 0) return null;
    if (entry !== true && entry !== false) return null;
    out[key] = entry;
  }
  return out;
}

function parseCapabilityOverrideMutation(value: unknown): CapabilityOverrideMutation | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  const mcpServers = validateBooleanMap(record.mcpServers);
  if (mcpServers === null) return null;
  const status = record.status;
  if (typeof status !== "string" || !(OVERRIDE_STATUSES as readonly string[]).includes(status)) {
    return null;
  }
  return {
    id: record.id,
    mcpServers,
    status: status as CapabilityOverrideStatus,
  };
}

/** Arg prefix distinguishing a mutation verb from the no-args arm/read path. */
export const CAPABILITIES_TOOL_ARG_PREFIX = "tool ";

/**
 * Hidden slash command requesting one tool mutation with an explicit
 * correlated completion. The payload is JSON — tool names are exact registry
 * identities and may contain whitespace.
 */
export function capabilityToolMutationMessage(
  request: CapabilityToolMutationRequest,
): string {
  return `/${CAPABILITIES_COMMAND} ${CAPABILITIES_TOOL_ARG_PREFIX}${JSON.stringify(request)}`;
}

/**
 * Strictly parses a mutation request embedded in command args. Malformed or
 * over-budget payloads return null — never the no-args arm path. Unknown
 * fields are rejected so a future schema cannot be silently half-applied.
 */
export function parseCapabilityToolMutationRequest(
  args: string,
): CapabilityToolMutationRequest | null {
  const trimmed = args.trim();
  if (!trimmed.startsWith(CAPABILITIES_TOOL_ARG_PREFIX)) return null;
  const json = trimmed.slice(CAPABILITIES_TOOL_ARG_PREFIX.length);
  if (utf8Length(`/${CAPABILITIES_COMMAND} ${json}`) > CAPABILITY_STATUS_BYTE_LIMIT) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  return validateToolMutationRequest(parsed);
}

function validateToolMutationRequest(value: unknown): CapabilityToolMutationRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = ["enabled", "expiresAt", "id", "name", "processKey", "sessionId"];
  if (keys.length !== expected.length) return null;
  for (let i = 0; i < expected.length; i++) if (keys[i] !== expected[i]) return null;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (typeof record.processKey !== "string" || record.processKey.length === 0) return null;
  if (record.sessionId !== null && typeof record.sessionId !== "string") return null;
  if (typeof record.name !== "string" || record.name.length === 0) return null;
  if (record.enabled !== true && record.enabled !== false) return null;
  if (typeof record.expiresAt !== "number" || !Number.isFinite(record.expiresAt)) return null;
  return {
    id: record.id,
    processKey: record.processKey,
    sessionId: (record.sessionId as string | null) ?? null,
    name: record.name,
    enabled: record.enabled,
    expiresAt: record.expiresAt,
  };
}

function parseCapabilityToolMutation(value: unknown): CapabilityToolMutation | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  if (typeof record.name !== "string" || record.name.length === 0) return null;
  if (record.enabled !== true && record.enabled !== false) return null;
  const status = record.status;
  if (typeof status !== "string" || !(TOOL_MUTATION_STATUSES as readonly string[]).includes(status)) {
    return null;
  }
  return {
    id: record.id,
    name: record.name,
    enabled: record.enabled,
    status: status as ToolMutationStatus,
  };
}

const INVALID = Symbol("invalid");

function parseSection<T>(
  value: unknown,
  parseItem: (record: Record<string, unknown>) => T | typeof INVALID,
): CapabilitySection<T> | typeof INVALID {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return INVALID;
  const record = value as Record<string, unknown>;
  if (record.status === "unavailable") {
    const reason = record.reason;
    if (reason !== "missing-api" && reason !== "read-failed" && reason !== "payload-too-large") return INVALID;
    return { status: "unavailable", reason };
  }
  if (record.status !== "available" || !Array.isArray(record.items)) return INVALID;
  const items: T[] = [];
  for (const raw of record.items) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return INVALID;
    const item = parseItem(raw as Record<string, unknown>);
    if (item === INVALID) return INVALID;
    items.push(item);
  }
  return { status: "available", items };
}

function parseSkill(record: Record<string, unknown>): CapabilitySkill | typeof INVALID {
  if (typeof record.name !== "string" || record.name.length === 0) return INVALID;
  const description = parseDescription(record);
  if (description === INVALID) return INVALID;
  if (typeof record.filePath !== "string") return INVALID;
  if (record.source !== null && typeof record.source !== "string") return INVALID;
  const scope = record.scope;
  if (scope !== null && scope !== "user" && scope !== "project") return INVALID;
  const hidden = nullableBoolean(record.hidden);
  if (hidden === INVALID) return INVALID;
  return {
    name: record.name,
    description: description.text,
    descriptionTruncated: description.truncated,
    filePath: record.filePath,
    source: (record.source as string | null) ?? null,
    scope: scope as "user" | "project" | null,
    hidden,
  };
}

function parseTool(record: Record<string, unknown>): CapabilityTool | typeof INVALID {
  if (typeof record.name !== "string" || record.name.length === 0) return INVALID;
  const description = parseDescription(record);
  if (description === INVALID) return INVALID;
  const source = record.source;
  if (
    source !== "builtin" && source !== "extension" && source !== "mcp" &&
    source !== "sdk" && source !== "unknown"
  ) return INVALID;
  if (record.sourcePath !== null && typeof record.sourcePath !== "string") return INVALID;
  const enabled = nullableBoolean(record.enabled);
  if (enabled === INVALID) return INVALID;
  const direct = nullableBoolean(record.direct);
  if (direct === INVALID) return INVALID;
  // Older omp-ui bridges and joined hosts publish `xdev`; accept either field
  // (preferring `mounted` when present) so rolling upgrades stay parseable.
  const mounted = nullableBoolean(record.mounted !== undefined ? record.mounted : record.xdev);
  if (mounted === INVALID) return INVALID;
  const evalBridge = nullableBoolean(record.evalBridge);
  if (evalBridge === INVALID) return INVALID;
  if (record.mcpServerName !== null && typeof record.mcpServerName !== "string") return INVALID;
  if (record.mcpToolName !== null && typeof record.mcpToolName !== "string") return INVALID;
  return {
    name: record.name,
    description: description.text,
    descriptionTruncated: description.truncated,
    source,
    sourcePath: (record.sourcePath as string | null) ?? null,
    enabled,
    direct,
    mounted,
    evalBridge,
    mcpServerName: (record.mcpServerName as string | null) ?? null,
    mcpToolName: (record.mcpToolName as string | null) ?? null,
  };
}

function parseMagicKeyword(record: Record<string, unknown>): CapabilityMagicKeyword | typeof INVALID {
  if (typeof record.id !== "string" || record.id.length === 0) return INVALID;
  if (typeof record.word !== "string" || record.word.length === 0) return INVALID;
  if (!Array.isArray(record.requires)) return INVALID;
  const requires: string[] = [];
  for (const tool of record.requires) {
    if (typeof tool !== "string" || tool.length === 0) return INVALID;
    requires.push(tool);
  }
  if (typeof record.enabled !== "boolean") return INVALID;
  return { id: record.id, word: record.word, requires, enabled: record.enabled };
}

// eslint-disable-next-line no-control-regex -- stripping control characters is the check
const MCP_CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

function parseMcpResource(record: Record<string, unknown>): CapabilityMcpResource | typeof INVALID {
  if (typeof record.server !== "string" || record.server.length === 0) return INVALID;
  if (typeof record.uri !== "string" || record.uri.length === 0) return INVALID;
  if (typeof record.label !== "string" || record.label.length === 0) return INVALID;
  if (typeof record.description !== "string") return INVALID;
  const server = record.server.replace(MCP_CONTROL_CHARS, " ").trim();
  const uri = record.uri.replace(MCP_CONTROL_CHARS, " ").trim();
  const label = record.label.replace(MCP_CONTROL_CHARS, " ").trim();
  if (server.length === 0 || uri.length === 0 || label.length === 0) return INVALID;
  if (
    server.length > CAPABILITY_DESCRIPTION_LIMIT ||
    uri.length > CAPABILITY_DESCRIPTION_LIMIT ||
    label.length > CAPABILITY_MCP_RESOURCE_FIELD_LIMIT ||
    record.description.length > CAPABILITY_MCP_RESOURCE_FIELD_LIMIT
  ) {
    return INVALID;
  }
  const description = record.description.replace(MCP_CONTROL_CHARS, " ");
  return { server, uri, label, description };
}

function parseDescription(
  record: Record<string, unknown>,
): { text: string; truncated: boolean } | typeof INVALID {
  if (typeof record.description !== "string") return INVALID;
  if (record.descriptionTruncated !== true && record.descriptionTruncated !== false) return INVALID;
  // The publisher slices to exactly the cap when truncating, and never exceeds
  // it otherwise; either violation is a malformed frame, not a display choice.
  if (record.description.length > CAPABILITY_DESCRIPTION_LIMIT) return INVALID;
  const truncated = record.descriptionTruncated === true;
  if (truncated && record.description.length !== CAPABILITY_DESCRIPTION_LIMIT) return INVALID;
  return { text: record.description, truncated };
}

function nullableBoolean(value: unknown): boolean | null | typeof INVALID {
  if (value === undefined || value === null) return null;
  if (value === true || value === false) return value;
  return INVALID;
}

/** UTF-8 byte length without runtime imports (pure scan, no allocation). */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xdc00 && code < 0xe000) bytes += 0; // trail surrogate
    else if (code >= 0xd800 && code < 0xdc00) { bytes += 4; i++; } // lead surrogate
    else bytes += 3;
  }
  return bytes;
}
