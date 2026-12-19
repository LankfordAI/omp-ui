// The agent-authoring host tool contract (`omp-ui_agents_propose_create`,
// `omp-ui_agents_update`, `omp-ui_agents_list`). Pure and zero Node imports:
// the renderer imports the draft type through the @omp-ui/core/agents subpath,
// main parses the wire arguments off host frames, and one key set enforces the
// scope guard on both sides.
//
// Scope guard: these parsers accept identity fields ONLY. Grants, bindings,
// schedules, templates, jobs, mode, learning, discovery, initiative, budgets,
// timeouts, working hours, primary selection, resume, state, session
// consult/invite, participation, and knowledge/memory edits are not
// expressible here — an argument carrying one is refused by name, never
// silently ignored.

import { isOutsideSenderKind, type FleetRequester } from "../fleet";
import { parseTimeZone } from "../routine";

export interface AgentAuthoringSessionCheck {
  readonly fleet?: { readonly requestedBy: { readonly kind: FleetRequester["kind"] } } | null;
  readonly swarm?: { readonly role: string } | null;
  readonly planReview?: { readonly role: string } | null;
  readonly private?: boolean;
}

/**
 * Single eligibility predicate for the agent-authoring host tools
 * (`omp-ui_agents_*`), shared between the registration roster in SessionManager
 * and the call-time re-check in SessionManager/MainBackend so a session that
 * was never eligible cannot invoke the tools by name.
 */
export function isAgentAuthoringSessionEligible(
  record: AgentAuthoringSessionCheck | null | undefined,
): boolean {
  if (!record) return false;
  return (
    !isOutsideSenderKind(record.fleet?.requestedBy.kind) &&
    record.fleet?.requestedBy.kind !== "agent" &&
    !(record.swarm != null && record.swarm.role !== "coordinator") &&
    record.planReview?.role !== "planner" &&
    !record.private
  );
}

/** Identity fields both authoring tools may carry (the create form's subset). */
export const AGENT_NAME_MAX = 80; // code points after trim
export const AGENT_PURPOSE_MAX_BYTES = 8 * 1024; // UTF-8 bytes
export const AGENT_INSTRUCTIONS_MAX = 20_000; // UTF-16 units
export const AGENT_AVATAR_MAX = 16; // code points; a short emoji/letter, never a PNG

/** The exact argument key sets; anything outside is refused (scope guard). */
export const AGENT_TOOL_CREATE_KEYS: Record<string, true> = {
  name: true,
  purpose: true,
  instructions: true,
  avatar: true,
  modelId: true,
  thinkingLevel: true,
  timeZone: true,
  promoteSessionId: true,
};
export const AGENT_TOOL_UPDATE_KEYS: Record<string, true> = {
  name: true,
  agentId: true,
  expectedRevision: true,
  purpose: true,
  instructions: true,
  avatar: true,
  modelId: true,
  thinkingLevel: true,
  timeZone: true,
};
export const AGENT_TOOL_LIST_KEYS: Record<string, true> = { agentId: true };

/** The staged create proposal the main-process registry bridges to the dialog. */
export interface AgentProposalDraft {
  hostId: string;
  name: string;
  purpose: string;
  instructions: string;
  avatar: string;
  modelId: string | null;
  thinkingLevel: string | null;
  timeZone: string;
  promoteSessionId: string | null;
  proposedAtMs: number;
}

export interface AgentToolCreateArgs {
  name: string;
  purpose: string;
  instructions: string;
  avatar: string;
  modelId: string | null;
  thinkingLevel: string | null;
  /** Absent when the model omitted it; the host fills the session's zone. */
  timeZone?: string;
  /** The session to promote transcript excerpts from; absent = from scratch. */
  promoteSessionId?: string;
}

export interface AgentToolUpdateArgs {
  name: string;
  agentId: string;
  expectedRevision: number;
  purpose?: string;
  instructions?: string;
  avatar?: string;
  modelId?: string | null;
  thinkingLevel?: string | null;
  timeZone?: string;
}

export interface AgentToolListArgs {
  agentId?: string;
}

/** The read-only roster projection `omp-ui_agents_list` answers with; identity fields only. */
export interface AgentToolListEntry {
  agentId: string;
  name: string;
  purpose: string;
  instructions: string;
  avatar: string;
  modelId: string | null;
  thinkingLevel: string | null;
  timeZone: string;
  revision: number;
  state: "active" | "paused" | "archived";
}

/** The fenced `omp-ui_agents_update` receipt the answerer reports back to the model. */
export type AgentToolUpdateOutcome =
  | {
      ok: true;
      agentId: string;
      name: string;
      revision: number;
      state: "active" | "paused";
      forcedPause: boolean;
    }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Readonly<Record<string, true>>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!Object.hasOwn(allowed, key)) {
      throw new Error(`unknown ${label} field: ${key}`);
    }
  }
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function parseName(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} name must be a string`);
  const trimmed = value.trim();
  const codePoints = Array.from(trimmed).length;
  if (codePoints === 0) throw new Error(`${label} name is empty`);
  if (codePoints > AGENT_NAME_MAX) {
    throw new Error(`${label} name exceeds ${AGENT_NAME_MAX} characters`);
  }
  if (hasControlChar(trimmed)) {
    throw new Error(`${label} name cannot contain control characters`);
  }
  return trimmed;
}

function parsePurpose(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} purpose must be a string`);
  if (new TextEncoder().encode(value).length > AGENT_PURPOSE_MAX_BYTES) {
    throw new Error(`${label} purpose exceeds ${AGENT_PURPOSE_MAX_BYTES} bytes`);
  }
  return value;
}

function parseInstructions(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} instructions must be a string`);
  if (value.length > AGENT_INSTRUCTIONS_MAX) {
    throw new Error(`${label} instructions exceed ${AGENT_INSTRUCTIONS_MAX} characters`);
  }
  return value;
}

function parseAvatar(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} avatar must be a string`);
  if (Array.from(value).length > AGENT_AVATAR_MAX) {
    throw new Error(`${label} avatar exceeds ${AGENT_AVATAR_MAX} characters`);
  }
  if (hasControlChar(value)) throw new Error(`${label} avatar cannot contain control characters`);
  return value;
}

function parseNullableString(value: unknown, field: string, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} ${field} must be a non-empty string or null`);
  }
  return value;
}

function parseOpaqueId(value: unknown, field: string, label: string): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > 128 || hasControlChar(value)) {
    throw new Error(`${label} ${field} must be a non-empty id`);
  }
  return value;
}

/** Validates `omp-ui_agents_propose_create` arguments off the wire; throws with the reason. */
export function parseAgentToolCreateArgs(raw: unknown): AgentToolCreateArgs {
  if (!isPlainObject(raw)) throw new Error("agent propose-create arguments must be an object");
  assertAllowedKeys(raw, AGENT_TOOL_CREATE_KEYS, "agent propose-create arguments");
  const args: AgentToolCreateArgs = {
    name: parseName(raw.name, "agent propose-create"),
    purpose: raw.purpose === undefined ? "" : parsePurpose(raw.purpose, "agent propose-create"),
    instructions: raw.instructions === undefined ? "" : parseInstructions(raw.instructions, "agent propose-create"),
    avatar: raw.avatar === undefined ? "" : parseAvatar(raw.avatar, "agent propose-create"),
    modelId: parseNullableString(raw.modelId === undefined ? null : raw.modelId, "modelId", "agent propose-create"),
    thinkingLevel: parseNullableString(
      raw.thinkingLevel === undefined ? null : raw.thinkingLevel,
      "thinkingLevel",
      "agent propose-create",
    ),
  };
  if (raw.timeZone !== undefined) args.timeZone = parseTimeZone(raw.timeZone);
  if (raw.promoteSessionId !== undefined) {
    args.promoteSessionId = parseOpaqueId(raw.promoteSessionId, "promoteSessionId", "agent propose-create");
  }
  return args;
}

/** Validates `omp-ui_agents_update` arguments off the wire; throws with the reason. */
export function parseAgentToolUpdateArgs(raw: unknown): AgentToolUpdateArgs {
  if (!isPlainObject(raw)) throw new Error("agent update arguments must be an object");
  assertAllowedKeys(raw, AGENT_TOOL_UPDATE_KEYS, "agent update arguments");
  const name = parseName(raw.name, "agent update");
  const agentId = parseOpaqueId(raw.agentId, "agentId", "agent update");
  if (
    typeof raw.expectedRevision !== "number" ||
    !Number.isInteger(raw.expectedRevision) ||
    raw.expectedRevision < 1
  ) {
    throw new Error("agent update expectedRevision must be an integer of at least 1");
  }
  const args: AgentToolUpdateArgs = { name, agentId, expectedRevision: raw.expectedRevision };
  if (raw.purpose !== undefined) args.purpose = parsePurpose(raw.purpose, "agent update");
  if (raw.instructions !== undefined) args.instructions = parseInstructions(raw.instructions, "agent update");
  if (raw.avatar !== undefined) args.avatar = parseAvatar(raw.avatar, "agent update");
  if (raw.modelId !== undefined) {
    args.modelId = parseNullableString(raw.modelId, "modelId", "agent update");
  }
  if (raw.thinkingLevel !== undefined) {
    args.thinkingLevel = parseNullableString(raw.thinkingLevel, "thinkingLevel", "agent update");
  }
  if (raw.timeZone !== undefined) args.timeZone = parseTimeZone(raw.timeZone);
  return args;
}

/** Validates `omp-ui_agents_list` arguments off the wire; throws with the reason. */
export function parseAgentToolListArgs(raw: unknown): AgentToolListArgs {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) throw new Error("agent list arguments must be an object");
  assertAllowedKeys(raw, AGENT_TOOL_LIST_KEYS, "agent list arguments");
  const args: AgentToolListArgs = {};
  if (raw.agentId !== undefined) {
    args.agentId = parseOpaqueId(raw.agentId, "agentId", "agent list");
  }
  return args;
}
