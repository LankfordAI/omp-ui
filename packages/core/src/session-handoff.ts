/**
 * Session handoff contract (issue #1858): pure, browser-safe shapes and
 * strict parsers shared by renderer, desktop main, and remote hosts. Zero
 * `node:` imports.
 */
import { isApprovalMode } from "./approval";
import type { AgentMode, ApprovalMode, ServiceTier, SessionCapabilityOverrides, SessionMode, SessionWorktree } from "./types";
import { CONTROL_CHARS, isUnsafeFleetId, parseFleetRequester, type FleetRequester } from "./fleet";
import {
  isSafeSyncId,
  isValidGitSha,
  sanitizeLocalPullBranchName,
} from "./fleet-git-sync";
import { compareVersions } from "./semver";
import { isSubagentModelMap, type SubagentModelMap } from "./subagent-model";

/** omp floor for pack/unpack plus fleet git-bundle worktree materialization. */
export const SESSION_HANDOFF_MIN_OMP = "18.10.0";

export function supportsSessionHandoff(ompVersion: string | null): boolean {
  return ompVersion !== null && compareVersions(ompVersion, SESSION_HANDOFF_MIN_OMP) >= 0;
}

/** One end of a moved session's provenance. `instanceId: null` = this computer. */
export interface SessionMoveRef {
  instanceId: string | null;
  tabId: string;
  label: string;
  movedAtMs: number;
}

export interface SessionHandoffCarry {
  mode: SessionMode;
  agentMode: AgentMode;
  compactionMethod: string | null;
  approvalMode: ApprovalMode | null;
  serviceTier: ServiceTier | null;
  model: string | null;
  thinkingLevel: string | null;
  advisor: boolean;
  advisorModel: string | null;
  subagentModels: SubagentModelMap | null;
  private: boolean;
  autoTitled: boolean;
  capabilityOverrides: SessionCapabilityOverrides | null;
  cachedTitle: string | null;
}

export interface SessionHandoffPreviewRequest {
  sourceTabId: string;
  sourceInstanceId: string | null;
}

export interface SessionHandoffInfoRequest {
  requester: FleetRequester;
  tabId: string;
}

export type SessionHandoffInfoOutcome =
  | {
      status: "ok";
      carry: SessionHandoffCarry;
      worktree: { branch: string; base: string | null; branchSha: string } | null;
      cloneUrl: string | null;
      cloneRemote: "https" | "ssh" | "none";
      live: boolean;
      title: string;
    }
  | { status: "refused"; reason: string };

export interface SessionHandoffStopRequest {
  requester: FleetRequester;
  tabId: string;
}

export type SessionHandoffStopOutcome =
  | { status: "ok"; stopped: boolean }
  | { status: "refused"; reason: string };

export interface SessionHandoffGitOpenRequest {
  requester: FleetRequester;
  tabId: string;
  part: "session" | "base";
  sha?: string;
}

export type SessionHandoffGitOpenOutcome =
  | {
      status: "accepted";
      transferId: string;
      totalBytes: number;
      headSha: string;
      branchSha: string;
      baseSha: string | null;
      branch: string;
      dirtyCount: number;
      hasSubmodules: boolean;
      base: string | null;
    }
  | { status: "refused"; reason: string };

export interface SessionHandoffPreflightRequest {
  requester: FleetRequester;
  projectCwd: string;
  branch: string | null;
  branchSha: string | null;
}

export type SessionHandoffPreflightOutcome =
  | { status: "ok"; worktreePath: string | null }
  | { status: "refused"; reason: string };

export interface SessionHandoffFinishGitSpec {
  syncId: string;
  baseSyncId: string | null;
  baseSha: string | null;
  branch: string;
  base: string | null;
  branchSha: string;
  headSha: string;
  dirtyCount: number;
  hasSubmodules: boolean;
}

export interface SessionHandoffFinishRequest {
  requester: FleetRequester;
  transferId: string;
  projectCwd: string;
  git: SessionHandoffFinishGitSpec | null;
  carry: SessionHandoffCarry;
  movedFrom: SessionMoveRef;
}

export type SessionHandoffFinishOutcome =
  | { status: "ok"; tabId: string; worktree: SessionWorktree | null; warnings: string[] }
  | { status: "refused"; reason: string };

export interface SessionHandoffMarkMovedRequest {
  requester: FleetRequester;
  tabId: string;
  target: SessionMoveRef;
}

export type SessionHandoffMarkMovedOutcome =
  | { status: "ok"; warning: string | null }
  | { status: "refused"; reason: string };

export interface SessionHandoffGitCleanupRequest {
  requester: FleetRequester;
  projectCwd: string;
  syncIds: string[];
}

export interface ContinueOnHostRequest {
  sourceTabId: string;
  sourceInstanceId: string | null;
  targetInstanceId: string | null;
  targetProjectCwd: string | null;
  cloneOnTarget: boolean;
}

export type ContinueOnHostOutcome =
  | {
      status: "ok";
      targetTabId: string;
      targetInstanceId: string | null;
      targetLabel: string;
      worktree: SessionWorktree | null;
      stoppedSource: boolean;
      warnings: string[];
    }
  | { status: "refused"; reason: string };

export interface SessionHandoffProgress {
  tabId: string;
  phase: "stopping" | "git" | "packing" | "transferring" | "finishing";
  percent: number;
}

// ── Strict validation helpers ───────────────────────────────────────────────

const MAX_PATH_CHARS = 4_096;
const MAX_ID_CHARS = 256;
const MAX_LABEL_CHARS = 256;
const TRANSFER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function objectValue(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new Error(`${label} has unknown field "${key}"`);
  }
}

function safeId(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || value.length > MAX_ID_CHARS || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty id without control characters`);
  }
  return value;
}

function optionalInstanceId(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value === "" || value.length > MAX_ID_CHARS || CONTROL_CHARS.test(value) || isUnsafeFleetId(value)) {
    throw new Error(`${label} must be null or a safe non-empty id`);
  }
  return value;
}

function labelText(value: unknown, label: string, max = MAX_LABEL_CHARS): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > max || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty label without control characters`);
  }
  return value;
}

function pathText(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || value.length > MAX_PATH_CHARS || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty path`);
  }
  return value;
}

function shaText(value: unknown, label: string): string {
  if (typeof value !== "string" || !isValidGitSha(value)) {
    throw new Error(`${label} must be a 40-64 character hex git commit SHA`);
  }
  return value.toLowerCase();
}

function branchName(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`${label} must be a git branch name`);
  const safe = sanitizeLocalPullBranchName(value);
  if (safe === null) throw new Error(`${label} must be a valid git branch name`);
  return safe;
}

function syncId(value: unknown, label: string): string {
  if (typeof value !== "string" || !isSafeSyncId(value)) {
    throw new Error(`${label} must be a safe sync identifier`);
  }
  return value;
}

function transferId(value: unknown, label: string): string {
  if (typeof value !== "string" || !TRANSFER_ID_RE.test(value)) {
    throw new Error(`${label} must be a valid transfer id`);
  }
  return value;
}

function nullableString(value: unknown, label: string, allowControl = false): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`${label} must be a string or null`);
  if (value.length > 4_096) throw new Error(`${label} must be a string or null`);
  if (!allowControl && CONTROL_CHARS.test(value)) throw new Error(`${label} must not contain control characters`);
  return value;
}

/** Validates one move reference; malformed input normalizes to null at registry load. */
export function parseSessionMoveRef(value: unknown): SessionMoveRef | null {
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) return null;
  const ref = value as Record<string, unknown>;
  try {
    const instanceId = optionalInstanceId(ref.instanceId, "moveRef.instanceId");
    const tabId = safeId(ref.tabId, "moveRef.tabId");
    const label = labelText(ref.label, "moveRef.label");
    if (typeof ref.movedAtMs !== "number" || !Number.isFinite(ref.movedAtMs)) return null;
    return { instanceId, tabId, label, movedAtMs: ref.movedAtMs };
  } catch {
    return null;
  }
}

function strictMoveRef(value: unknown, label: string): SessionMoveRef {
  const ref = parseSessionMoveRef(value);
  if (ref === null) throw new Error(`${label} must be a valid SessionMoveRef`);
  return ref;
}

function parseCapabilityOverrides(value: unknown, label: string): SessionCapabilityOverrides | null {
  if (value === null) return null;
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["mcpServers", "skills"], label);
  const member = (raw: unknown, sub: string): Record<string, boolean> => {
    const map = objectValue(raw, `${label}.${sub}`);
    const out: Record<string, boolean> = {};
    for (const [key, entry] of Object.entries(map)) {
      if (entry !== true && entry !== false) throw new Error(`${label}.${sub}.${key} must be a boolean`);
      out[key] = entry;
    }
    return out;
  };
  return {
    mcpServers: member(obj.mcpServers, "mcpServers"),
    skills: member(obj.skills, "skills"),
  };
}

export function parseSessionHandoffCarry(value: unknown, label = "session handoff carry"): SessionHandoffCarry {
  const obj = objectValue(value, label);
  rejectUnknownKeys(
    obj,
    [
      "mode", "agentMode", "compactionMethod", "approvalMode", "serviceTier", "model",
      "thinkingLevel", "advisor", "advisorModel", "subagentModels", "private", "autoTitled",
      "capabilityOverrides", "cachedTitle",
    ],
    label,
  );
  if (obj.mode !== "pty" && obj.mode !== "rpc-ui") throw new Error(`${label}.mode must be "pty" or "rpc-ui"`);
  if (obj.agentMode !== "plan" && obj.agentMode !== "build") throw new Error(`${label}.agentMode must be "plan" or "build"`);
  const compactionMethod = nullableString(obj.compactionMethod, `${label}.compactionMethod`);
  let approvalMode: ApprovalMode | null;
  if (obj.approvalMode === null) approvalMode = null;
  else if (isApprovalMode(obj.approvalMode)) approvalMode = obj.approvalMode;
  else throw new Error(`${label}.approvalMode must be a valid approval mode or null`);
  let serviceTier: ServiceTier | null;
  if (obj.serviceTier === null) serviceTier = null;
  else if (obj.serviceTier === "priority" || obj.serviceTier === "ultrafast") serviceTier = obj.serviceTier;
  else throw new Error(`${label}.serviceTier must be "priority", "ultrafast", or null`);
  const model = nullableString(obj.model, `${label}.model`);
  const thinkingLevel = nullableString(obj.thinkingLevel, `${label}.thinkingLevel`);
  if (typeof obj.advisor !== "boolean") throw new Error(`${label}.advisor must be a boolean`);
  const advisorModel = nullableString(obj.advisorModel, `${label}.advisorModel`);
  let subagentModels: SubagentModelMap | null;
  if (obj.subagentModels === null) subagentModels = null;
  else if (isSubagentModelMap(obj.subagentModels)) subagentModels = obj.subagentModels;
  else throw new Error(`${label}.subagentModels must be a valid subagent model map or null`);
  if (typeof obj.private !== "boolean") throw new Error(`${label}.private must be a boolean`);
  if (typeof obj.autoTitled !== "boolean") throw new Error(`${label}.autoTitled must be a boolean`);
  const capabilityOverrides = parseCapabilityOverrides(obj.capabilityOverrides, `${label}.capabilityOverrides`);
  const cachedTitle = nullableString(obj.cachedTitle, `${label}.cachedTitle`, true);
  return {
    mode: obj.mode,
    agentMode: obj.agentMode,
    compactionMethod,
    approvalMode,
    serviceTier,
    model,
    thinkingLevel,
    advisor: obj.advisor,
    advisorModel,
    subagentModels,
    private: obj.private,
    autoTitled: obj.autoTitled,
    capabilityOverrides,
    cachedTitle,
  };
}

export function parseSessionHandoffPreviewRequest(value: unknown): SessionHandoffPreviewRequest {
  const label = "session handoff preview request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["sourceTabId", "sourceInstanceId"], label);
  return {
    sourceTabId: safeId(obj.sourceTabId, `${label}.sourceTabId`),
    sourceInstanceId: optionalInstanceId(obj.sourceInstanceId, `${label}.sourceInstanceId`),
  };
}

export function parseSessionHandoffInfoRequest(value: unknown): SessionHandoffInfoRequest {
  const label = "session handoff info request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "tabId"], label);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    tabId: safeId(obj.tabId, `${label}.tabId`),
  };
}

export function parseSessionHandoffStopRequest(value: unknown): SessionHandoffStopRequest {
  const label = "session handoff stop request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "tabId"], label);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    tabId: safeId(obj.tabId, `${label}.tabId`),
  };
}

export function parseSessionHandoffGitOpenRequest(value: unknown): SessionHandoffGitOpenRequest {
  const label = "session handoff git-open request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "tabId", "part", "sha"], label);
  if (obj.part !== "session" && obj.part !== "base") throw new Error(`${label}.part must be "session" or "base"`);
  let sha: string | undefined;
  if (obj.sha !== undefined) sha = shaText(obj.sha, `${label}.sha`);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    tabId: safeId(obj.tabId, `${label}.tabId`),
    part: obj.part,
    ...(sha === undefined ? {} : { sha }),
  };
}

export function parseSessionHandoffPreflightRequest(value: unknown): SessionHandoffPreflightRequest {
  const label = "session handoff preflight request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "projectCwd", "branch", "branchSha"], label);
  let branch: string | null;
  if (obj.branch === null) branch = null;
  else branch = branchName(obj.branch, `${label}.branch`);
  let branchSha: string | null;
  if (obj.branchSha === null) branchSha = null;
  else branchSha = shaText(obj.branchSha, `${label}.branchSha`);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    projectCwd: pathText(obj.projectCwd, `${label}.projectCwd`),
    branch,
    branchSha,
  };
}

export function parseSessionHandoffFinishGitSpec(value: unknown, label = "session handoff git spec"): SessionHandoffFinishGitSpec {
  const obj = objectValue(value, label);
  rejectUnknownKeys(
    obj,
    ["syncId", "baseSyncId", "baseSha", "branch", "base", "branchSha", "headSha", "dirtyCount", "hasSubmodules"],
    label,
  );
  let base: string | null;
  if (obj.base === null) base = null;
  else if (typeof obj.base === "string" && obj.base.length <= MAX_ID_CHARS && !CONTROL_CHARS.test(obj.base)) base = obj.base;
  else throw new Error(`${label}.base must be a string or null`);
  if (typeof obj.dirtyCount !== "number" || !Number.isInteger(obj.dirtyCount) || obj.dirtyCount < 0) {
    throw new Error(`${label}.dirtyCount must be a non-negative integer`);
  }
  if (typeof obj.hasSubmodules !== "boolean") throw new Error(`${label}.hasSubmodules must be a boolean`);
  let baseSyncId: string | null;
  if (obj.baseSyncId === null) baseSyncId = null;
  else baseSyncId = syncId(obj.baseSyncId, `${label}.baseSyncId`);
  let baseSha: string | null;
  if (obj.baseSha === null) baseSha = null;
  else baseSha = shaText(obj.baseSha, `${label}.baseSha`);
  if (baseSyncId !== null && baseSha === null) {
    throw new Error(`${label}.baseSha is required when baseSyncId is set`);
  }
  return {
    syncId: syncId(obj.syncId, `${label}.syncId`),
    baseSyncId,
    baseSha,
    branch: branchName(obj.branch, `${label}.branch`),
    base,
    branchSha: shaText(obj.branchSha, `${label}.branchSha`),
    headSha: shaText(obj.headSha, `${label}.headSha`),
    dirtyCount: obj.dirtyCount,
    hasSubmodules: obj.hasSubmodules,
  };
}

export function parseSessionHandoffFinishRequest(value: unknown): SessionHandoffFinishRequest {
  const label = "session handoff finish request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "transferId", "projectCwd", "git", "carry", "movedFrom"], label);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    transferId: transferId(obj.transferId, `${label}.transferId`),
    projectCwd: pathText(obj.projectCwd, `${label}.projectCwd`),
    git: obj.git === null ? null : parseSessionHandoffFinishGitSpec(obj.git, `${label}.git`),
    carry: parseSessionHandoffCarry(obj.carry, `${label}.carry`),
    movedFrom: strictMoveRef(obj.movedFrom, `${label}.movedFrom`),
  };
}

export function parseSessionHandoffMarkMovedRequest(value: unknown): SessionHandoffMarkMovedRequest {
  const label = "session handoff mark-moved request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "tabId", "target"], label);
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    tabId: safeId(obj.tabId, `${label}.tabId`),
    target: strictMoveRef(obj.target, `${label}.target`),
  };
}

export function parseSessionHandoffGitCleanupRequest(value: unknown): SessionHandoffGitCleanupRequest {
  const label = "session handoff git cleanup request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["requester", "projectCwd", "syncIds"], label);
  if (!Array.isArray(obj.syncIds) || obj.syncIds.length > 64) {
    throw new Error(`${label}.syncIds must be an array of at most 64 sync ids`);
  }
  return {
    requester: parseFleetRequester(obj.requester, `${label}.requester`),
    projectCwd: pathText(obj.projectCwd, `${label}.projectCwd`),
    syncIds: obj.syncIds.map((entry, index) => syncId(entry, `${label}.syncIds[${index}]`)),
  };
}

export function parseContinueOnHostRequest(value: unknown): ContinueOnHostRequest {
  const label = "continue on host request";
  const obj = objectValue(value, label);
  rejectUnknownKeys(
    obj,
    ["sourceTabId", "sourceInstanceId", "targetInstanceId", "targetProjectCwd", "cloneOnTarget"],
    label,
  );
  let targetProjectCwd: string | null;
  if (obj.targetProjectCwd === null) targetProjectCwd = null;
  else targetProjectCwd = pathText(obj.targetProjectCwd, `${label}.targetProjectCwd`);
  if (typeof obj.cloneOnTarget !== "boolean") throw new Error(`${label}.cloneOnTarget must be a boolean`);
  return {
    sourceTabId: safeId(obj.sourceTabId, `${label}.sourceTabId`),
    sourceInstanceId: optionalInstanceId(obj.sourceInstanceId, `${label}.sourceInstanceId`),
    targetInstanceId: optionalInstanceId(obj.targetInstanceId, `${label}.targetInstanceId`),
    targetProjectCwd,
    cloneOnTarget: obj.cloneOnTarget,
  };
}

export function parseSessionHandoffProgress(value: unknown): SessionHandoffProgress {
  const label = "session handoff progress";
  const obj = objectValue(value, label);
  rejectUnknownKeys(obj, ["tabId", "phase", "percent"], label);
  if (
    obj.phase !== "stopping" &&
    obj.phase !== "git" &&
    obj.phase !== "packing" &&
    obj.phase !== "transferring" &&
    obj.phase !== "finishing"
  ) {
    throw new Error(`${label}.phase is not a handoff phase`);
  }
  if (typeof obj.percent !== "number" || !Number.isFinite(obj.percent) || obj.percent < 0 || obj.percent > 100) {
    throw new Error(`${label}.percent must be 0..100`);
  }
  return {
    tabId: safeId(obj.tabId, `${label}.tabId`),
    phase: obj.phase,
    percent: obj.percent,
  };
}
