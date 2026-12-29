import type {
  ApprovalMode,
  PlanImplementationSource,
  SessionCapabilityOverrides,
  SessionExperiment,
  SessionMode,
  SessionWorktree,
  SharedLaunchActor,
  SharedLaunchSpawnSpec,
  SharedResumeSpawnSpec,
  SpawnRequest,
  SpawnWorktree,
  SessionPlanReviewMembership,
} from "./types";
import { parseGuestDisplayName } from "./native-share";
import { MAX_SHARE_LAUNCH_COST_USD } from "./share-people";
import { LOCAL_MACHINE_KEY, parseFleetSpawnSpec, validateFleetModel, type FleetSpawnSpec } from "./fleet";
import { CARRYOVER_CONTEXT_CHAR_MAX } from "./carryover-context";
import { parseSwarmSpawnSpec, type SwarmSpawnSpec } from "./swarm";
import { PROVIDER_ENV_NAMES, isForwardableProviderEnv } from "./provider-catalog";
import { parseFleetEphemeralWorkspace, type FleetEphemeralWorkspace } from "./fleet-workspace-types";
import { isFleetSyncBaseMode, sanitizeLocalPullBranchName, type FleetSyncBaseMode } from "./fleet-git-sync";
import { isSessionPlanReviewMembership } from "./plan-review";

type ObjectValue = Record<string, unknown>;
function hasOwn(value: ObjectValue, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function objectValue(value: unknown, label: string): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as ObjectValue;
}

const ECHOED_KEY_MAX_LENGTH = 64;

function sanitizeErrorKey(key: string): string {
  let out = "";
  for (let i = 0; i < key.length && out.length < ECHOED_KEY_MAX_LENGTH; i += 1) {
    const code = key.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += key[i];
  }
  return out;
}

function rejectUnknownKeys(value: ObjectValue, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new Error(`${label} contains unknown field ${sanitizeErrorKey(unknown)}`);
}

function requiredString(value: ObjectValue, key: string, label = "spawn request"): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) {
    throw new Error(`${label}.${key} must be a non-empty string`);
  }
  return field;
}

function optionalNullableString(value: ObjectValue, key: string): string | null | undefined {
  if (!hasOwn(value, key)) return undefined;
  const field = value[key];
  if (field !== null && typeof field !== "string") {
    throw new Error(`spawn request.${key} must be a string or null`);
  }
  return field;
}

/** A non-empty string when present; names an optional string field (issue #774's model). */
function optionalNonEmptyString(value: ObjectValue, key: string): string | undefined {
  if (!hasOwn(value, key)) return undefined;
  const field = value[key];
  if (typeof field !== "string" || field === "") {
    throw new Error(`spawn request.${key} must be a non-empty string`);
  }
  return field;
}

function requiredBoolean(value: ObjectValue, key: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw new Error(`spawn request.${key} must be a boolean`);
  return field;
}

function optionalBoolean(value: ObjectValue, key: string): boolean | undefined {
  if (!hasOwn(value, key)) return undefined;
  const field = value[key];
  if (typeof field !== "boolean") throw new Error(`spawn request.${key} must be a boolean`);
  return field;
}

function finiteNumber(value: ObjectValue, key: "cols" | "rows"): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) {
    throw new Error(`spawn request.${key} must be a finite number`);
  }
  return field;
}

function parsePlanImplementationSource(value: unknown): PlanImplementationSource {
  const source = objectValue(value, "spawn request.planImplementationSource");
  rejectUnknownKeys(
    source,
    ["sourceTabId", "planTitle", "planFilePath"],
    "spawn request.planImplementationSource",
  );
  return {
    sourceTabId: requiredString(source, "sourceTabId", "spawn request.planImplementationSource"),
    planTitle: requiredString(source, "planTitle", "spawn request.planImplementationSource"),
    planFilePath: requiredString(source, "planFilePath", "spawn request.planImplementationSource"),
  };
}

/** Per-session capability overrides (issue #1431): a string-keyed boolean map per member. */
function parseCapabilityOverrides(value: unknown): SessionCapabilityOverrides {
  const label = "spawn request.capabilityOverrides";
  const record = objectValue(value, label);
  rejectUnknownKeys(record, ["mcpServers", "skills"], label);
  const member = (key: string): Record<string, boolean> => {
    if (!hasOwn(record, key)) return {};
    const raw = objectValue(record[key], `${label}.${key}`);
    const out: Record<string, boolean> = {};
    for (const [name, entry] of Object.entries(raw)) {
      if (entry !== true && entry !== false) {
        throw new Error(`${label}.${key} entries must be booleans`);
      }
      out[name] = entry;
    }
    return out;
  };
  return { mcpServers: member("mcpServers"), skills: member("skills") };
}

/** Experiment provenance (issue #559): every field required, `launchedBranch` an explicit string|null. */
function parseSessionExperiment(value: unknown): SessionExperiment {
  const label = "spawn request.experiment";
  const experiment = objectValue(value, label);
  rejectUnknownKeys(
    experiment,
    ["goal", "metric", "unit", "direction", "launchedBranch", "launchedAt"],
    label,
  );
  const { unit, direction, launchedBranch } = experiment;
  if (typeof unit !== "string") throw new Error(`${label}.unit must be a string`);
  if (direction !== "lower" && direction !== "higher") {
    throw new Error(`${label}.direction must be lower or higher`);
  }
  if (launchedBranch !== null && typeof launchedBranch !== "string") {
    throw new Error(`${label}.launchedBranch must be a string or null`);
  }
  return {
    goal: requiredString(experiment, "goal", label),
    metric: requiredString(experiment, "metric", label),
    unit,
    direction,
    launchedBranch,
    launchedAt: requiredString(experiment, "launchedAt", label),
  };
}

function parseSessionWorktree(value: unknown): SessionWorktree {
  const reuse = objectValue(value, "spawn request.worktree.reuse");
  rejectUnknownKeys(reuse, ["path", "branch", "base"], "spawn request.worktree.reuse");
  const base = reuse.base;
  if (base !== null && typeof base !== "string") {
    throw new Error("spawn request.worktree.reuse.base must be a string or null");
  }
  return {
    path: requiredString(reuse, "path", "spawn request.worktree.reuse"),
    branch: requiredString(reuse, "branch", "spawn request.worktree.reuse"),
    base,
  };
}

function parseWorktree(value: unknown): SpawnWorktree {
  if (value === null) return null;
  const worktree = objectValue(value, "spawn request.worktree");
  rejectUnknownKeys(worktree, ["mint", "checkout", "reuse"], "spawn request.worktree");
  const arms = ["mint", "checkout", "reuse"].filter((arm) => hasOwn(worktree, arm));
  if (arms.length !== 1) {
    throw new Error("spawn request.worktree must contain exactly one of mint, checkout or reuse");
  }
  if (arms[0] === "reuse") return { reuse: parseSessionWorktree(worktree.reuse) };
  if (arms[0] === "checkout") {
    const checkout = objectValue(worktree.checkout, "spawn request.worktree.checkout");
    rejectUnknownKeys(checkout, ["branch"], "spawn request.worktree.checkout");
    return { checkout: { branch: requiredString(checkout, "branch", "spawn request.worktree.checkout") } };
  }
  const mint = objectValue(worktree.mint, "spawn request.worktree.mint");
  rejectUnknownKeys(mint, ["branch", "baseRef", "baseBranch"], "spawn request.worktree.mint");
  const baseRef = mint.baseRef;
  if (baseRef !== null && typeof baseRef !== "string") {
    throw new Error("spawn request.worktree.mint.baseRef must be a string or null");
  }
  // `?? null`: an absent key (an older remote client) maps to null rather
  // than undefined, which the non-optional type forbids.
  const baseBranch = mint.baseBranch ?? null;
  if (baseBranch !== null && typeof baseBranch !== "string") {
    throw new Error("spawn request.worktree.mint.baseBranch must be a string or null");
  }
  return {
    mint: {
      branch: requiredString(mint, "branch", "spawn request.worktree.mint"),
      baseRef,
      baseBranch,
    },
  };
}

const NEW_KEYS = [
  "origin",
  "mode",
  "projectCwd",
  "advisor",
  "advisorModel",
  "cols",
  "rows",
  "worktree",
  "planImplementationSource",
  "experiment",
  "planMode",
  "private",
  "untrusted",
  "capabilityOverrides",
  "fleet",
  "swarm",
  "planReview",
  "ephemeralWorkspace",
  "preferredModel",
  "ephemeralProviderEnv",
  "sharedLaunch",
] as const;

const CHAT_KEYS = ["origin", "chat", "mode", "advisor", "advisorModel", "cols", "rows", "private", "askSource"] as const;

const RESUME_KEYS = [
  "origin",
  "resumeTabId",
  "cols",
  "rows",
  "mode",
  "advisor",
  "advisorModel",
  "model",
  "planMode",
  "carryoverContext",
  "sharedResume",
] as const;

const NON_YOLO_APPROVAL_MODES: Readonly<Record<string, true>> = {
  write: true,
  "always-ask": true,
  "always-ask-cached": true,
};

function parseSharedLaunchActorSpec(raw: unknown, label: string): SharedLaunchActor {
  const obj = objectValue(raw, label);
  rejectUnknownKeys(obj, ["name", "principalKind", "principalId", "at"], label);
  const name = parseGuestDisplayName(obj.name);
  if (!name) throw new Error(`${label}.name must be a valid collaborator display name`);
  if (obj.principalKind !== "guest" && obj.principalKind !== "member") {
    throw new Error(`${label}.principalKind must be "guest" or "member"`);
  }
  const principalId = requiredString(obj, "principalId", label);
  if (principalId.length === 0 || principalId.length > 128) {
    throw new Error(`${label}.principalId must be 1..128 characters`);
  }
  const at = requiredString(obj, "at", label);
  if (Number.isNaN(Date.parse(at))) {
    throw new Error(`${label}.at must be a valid ISO timestamp`);
  }
  return { name, principalKind: obj.principalKind, principalId, at };
}

function parseOptionalSpendCap(raw: unknown, label: string): number | null {
  if (raw === null) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0 || raw > MAX_SHARE_LAUNCH_COST_USD) {
    throw new Error(`${label} must be null or a finite number in (0, ${MAX_SHARE_LAUNCH_COST_USD}]`);
  }
  return raw;
}

function parseSharedLaunchSpec(raw: unknown): SharedLaunchSpawnSpec {
  const obj = objectValue(raw, "spawn request.sharedLaunch");
  rejectUnknownKeys(
    obj,
    ["startedBy", "approvalMode", "maxCostUsd", "warnCostUsd"],
    "spawn request.sharedLaunch",
  );
  const startedBy = parseSharedLaunchActorSpec(obj.startedBy, "spawn request.sharedLaunch.startedBy");
  if (typeof obj.approvalMode !== "string" || !NON_YOLO_APPROVAL_MODES[obj.approvalMode]) {
    throw new Error(
      'spawn request.sharedLaunch.approvalMode must be "write", "always-ask", or "always-ask-cached"',
    );
  }
  const maxCostUsd = parseOptionalSpendCap(obj.maxCostUsd, "spawn request.sharedLaunch.maxCostUsd");
  const warnCostUsd = parseOptionalSpendCap(obj.warnCostUsd, "spawn request.sharedLaunch.warnCostUsd");
  return {
    startedBy,
    approvalMode: obj.approvalMode as Exclude<ApprovalMode, "yolo">,
    maxCostUsd,
    warnCostUsd,
  };
}

function parseSharedResumeSpec(raw: unknown): SharedResumeSpawnSpec {
  const obj = objectValue(raw, "spawn request.sharedResume");
  rejectUnknownKeys(
    obj,
    ["resumedBy", "approvalFloor", "maxCostUsd", "warnCostUsd"],
    "spawn request.sharedResume",
  );
  const resumedBy = parseSharedLaunchActorSpec(obj.resumedBy, "spawn request.sharedResume.resumedBy");
  if (typeof obj.approvalFloor !== "string" || !NON_YOLO_APPROVAL_MODES[obj.approvalFloor]) {
    throw new Error(
      'spawn request.sharedResume.approvalFloor must be "write", "always-ask", or "always-ask-cached"',
    );
  }
  const maxCostUsd = parseOptionalSpendCap(obj.maxCostUsd, "spawn request.sharedResume.maxCostUsd");
  const warnCostUsd = parseOptionalSpendCap(obj.warnCostUsd, "spawn request.sharedResume.warnCostUsd");
  return {
    resumedBy,
    approvalFloor: obj.approvalFloor as Exclude<ApprovalMode, "yolo">,
    maxCostUsd,
    warnCostUsd,
  };
}

/** Parse and structurally validate a spawn request received from either wire transport. */
export function parseSpawnRequest(raw: unknown): SpawnRequest {
  const value = objectValue(raw, "spawn request");
  const origin = value.origin;
  if (origin !== "new" && origin !== "resume") {
    throw new Error("spawn request.origin must be new or resume");
  }

  const cols = finiteNumber(value, "cols");
  const rows = finiteNumber(value, "rows");
  if (origin === "resume") {
    rejectUnknownKeys(value, RESUME_KEYS, "spawn request");
    const mode = value.mode;
    if (mode !== undefined && mode !== "pty" && mode !== "rpc-ui") {
      throw new Error("spawn request.mode must be pty or rpc-ui");
    }
    const planMode = optionalBoolean(value, "planMode");
    if (mode === "pty" && planMode !== undefined) {
      throw new Error("spawn request.planMode is not valid for pty mode");
    }
    const advisor = optionalBoolean(value, "advisor");
    const advisorModel = optionalNullableString(value, "advisorModel");
    const model = optionalNonEmptyString(value, "model");
    const carryoverContext = optionalNonEmptyString(value, "carryoverContext");
    if (carryoverContext !== undefined && carryoverContext.length > CARRYOVER_CONTEXT_CHAR_MAX) {
      throw new Error(`spawn request.carryoverContext exceeds ${CARRYOVER_CONTEXT_CHAR_MAX} characters`);
    }
    let sharedResume: SharedResumeSpawnSpec | undefined;
    if (hasOwn(value, "sharedResume")) {
      if (mode === "pty") {
        throw new Error("spawn request.sharedResume is not valid for pty mode");
      }
      sharedResume = parseSharedResumeSpec(value.sharedResume);
    }
    const common = {
      origin: "resume" as const,
      resumeTabId: requiredString(value, "resumeTabId"),
      cols,
      rows,
      ...(advisor === undefined ? {} : { advisor }),
      ...(advisorModel === undefined ? {} : { advisorModel }),
      ...(model === undefined ? {} : { model }),
      ...(carryoverContext === undefined ? {} : { carryoverContext }),
    };
    if (mode === "pty") return { ...common, mode };
    return {
      ...common,
      ...(mode === undefined ? {} : { mode }),
      ...(planMode === undefined ? {} : { planMode }),
      ...(sharedResume === undefined ? {} : { sharedResume }),
    };
  }

  if (hasOwn(value, "chat")) {
    if (value.chat !== true) throw new Error("spawn request.chat must be true when present");
    rejectUnknownKeys(value, CHAT_KEYS, "spawn request");
    if (value.mode !== "rpc-ui") throw new Error("spawn request.mode must be rpc-ui for a chat");
    const advisorModel = optionalNullableString(value, "advisorModel");
    const priv = optionalBoolean(value, "private");
    let askSource: { tabId: string; title: string } | undefined;
    if (hasOwn(value, "askSource")) {
      const a = objectValue(value.askSource, "spawn request.askSource");
      rejectUnknownKeys(a, ["tabId", "title"], "spawn request.askSource");
      askSource = {
        tabId: requiredString(a, "tabId", "spawn request.askSource"),
        title: requiredString(a, "title", "spawn request.askSource"),
      };
    }
    return {
      origin: "new",
      chat: true,
      mode: "rpc-ui",
      advisor: requiredBoolean(value, "advisor"),
      cols,
      rows,
      ...(advisorModel === undefined ? {} : { advisorModel }),
      ...(priv === undefined ? {} : { private: priv }),
      ...(askSource === undefined ? {} : { askSource }),
    };
  }

  rejectUnknownKeys(value, NEW_KEYS, "spawn request");
  const mode = value.mode;
  if (mode !== "pty" && mode !== "rpc-ui") {
    throw new Error("spawn request.mode must be pty or rpc-ui");
  }
  const advisorModel = optionalNullableString(value, "advisorModel");
  const planMode = optionalBoolean(value, "planMode");
  const priv = optionalBoolean(value, "private");
  const untrusted = optionalBoolean(value, "untrusted");
  if (mode === "pty" && planMode !== undefined) {
    throw new Error("spawn request.planMode is not valid for pty mode");
  }
  const source = hasOwn(value, "planImplementationSource")
    ? value.planImplementationSource === null
      ? null
      : parsePlanImplementationSource(value.planImplementationSource)
    : undefined;
  const capabilityOverrides = hasOwn(value, "capabilityOverrides")
    ? value.capabilityOverrides === null
      ? null
      : parseCapabilityOverrides(value.capabilityOverrides)
    : undefined;
  const experiment = hasOwn(value, "experiment")
    ? value.experiment === null
      ? null
      : parseSessionExperiment(value.experiment)
    : undefined;
  let fleet: FleetSpawnSpec | undefined;
  if (hasOwn(value, "fleet")) {
    fleet = parseFleetSpawnSpec(value.fleet);
    if (mode !== "rpc-ui") throw new Error("spawn request.fleet requires rpc-ui");
    if (hasOwn(value, "planImplementationSource")) {
      throw new Error("spawn request.fleet cannot carry planImplementationSource");
    }
    if (hasOwn(value, "experiment")) throw new Error("spawn request.fleet cannot carry experiment");
  }
  let swarm: SwarmSpawnSpec | undefined;
  if (hasOwn(value, "swarm")) {
    swarm = parseSwarmSpawnSpec(value.swarm);
    if (mode !== "rpc-ui") throw new Error("spawn request.swarm requires rpc-ui");
    if (fleet !== undefined) throw new Error("spawn request.swarm cannot carry fleet");
    if (hasOwn(value, "planImplementationSource")) {
      throw new Error("spawn request.swarm cannot carry planImplementationSource");
    }
    if (hasOwn(value, "experiment")) throw new Error("spawn request.swarm cannot carry experiment");
  }
  let planReview: SessionPlanReviewMembership | undefined;
  if (hasOwn(value, "planReview")) {
    if (!isSessionPlanReviewMembership(value.planReview)) {
      throw new Error("spawn request.planReview must be a valid SessionPlanReviewMembership");
    }
    planReview = value.planReview;
    if (mode !== "rpc-ui") throw new Error("spawn request.planReview requires rpc-ui");
    if (fleet !== undefined) throw new Error("spawn request.planReview cannot carry fleet");
    if (swarm !== undefined) throw new Error("spawn request.planReview cannot carry swarm");
    if (hasOwn(value, "experiment") && value.experiment !== null) {
      throw new Error("spawn request.planReview cannot carry experiment");
    }
  }
  const worktree = parseWorktree(value.worktree);
  let ephemeralWorkspace: FleetEphemeralWorkspace | null | undefined;
  if (hasOwn(value, "ephemeralWorkspace")) {
    if (mode !== "rpc-ui") {
      throw new Error("spawn request.ephemeralWorkspace requires rpc-ui");
    }
    if (value.ephemeralWorkspace === null) {
      ephemeralWorkspace = null;
    } else {
      ephemeralWorkspace = parseFleetEphemeralWorkspace(
        value.ephemeralWorkspace,
        "spawn request.ephemeralWorkspace",
      );
      if (fleet?.ephemeralWorkspace != null || swarm?.ephemeralWorkspace != null) {
        throw new Error(
          "spawn request.ephemeralWorkspace cannot be combined with fleet or swarm ephemeralWorkspace",
        );
      }
      if (worktree !== null) {
        throw new Error("spawn request.ephemeralWorkspace cannot be combined with worktree");
      }
    }
  }
  let sharedLaunch: SharedLaunchSpawnSpec | undefined;
  if (hasOwn(value, "sharedLaunch")) {
    if (mode !== "rpc-ui") {
      throw new Error("spawn request.sharedLaunch requires rpc-ui");
    }
    if (priv === true) {
      throw new Error("spawn request.sharedLaunch cannot be combined with private");
    }
    if (fleet !== undefined) throw new Error("spawn request.sharedLaunch cannot carry fleet");
    if (swarm !== undefined) throw new Error("spawn request.sharedLaunch cannot carry swarm");
    if (planReview !== undefined) {
      throw new Error("spawn request.sharedLaunch cannot carry planReview");
    }
    if (hasOwn(value, "experiment") && value.experiment !== null) {
      throw new Error("spawn request.sharedLaunch cannot carry experiment");
    }
    sharedLaunch = parseSharedLaunchSpec(value.sharedLaunch);
  }
  let preferredModel: string | undefined;
  if (hasOwn(value, "preferredModel")) {
    if (mode !== "rpc-ui") {
      throw new Error("spawn request.preferredModel requires rpc-ui");
    }
    preferredModel = validateFleetModel(value.preferredModel, "spawn request.preferredModel");
  }
  let ephemeralProviderEnv: Record<string, string> | undefined;
  if (hasOwn(value, "ephemeralProviderEnv")) {
    if (mode !== "rpc-ui") {
      throw new Error("spawn request.ephemeralProviderEnv requires rpc-ui");
    }
    const rawEnv = objectValue(value.ephemeralProviderEnv, "spawn request.ephemeralProviderEnv");
    const parsedEnv: Record<string, string> = {};
    for (const [key, val] of Object.entries(rawEnv)) {
      if (!PROVIDER_ENV_NAMES.includes(key)) {
        throw new Error(`spawn request.ephemeralProviderEnv.${sanitizeErrorKey(key)} is not a known provider env variable`);
      }
      if (!isForwardableProviderEnv(key)) {
        throw new Error(`spawn request.ephemeralProviderEnv.${key} cannot be forwarded`);
      }
      if (typeof val !== "string" || val.length === 0) {
        throw new Error(`spawn request.ephemeralProviderEnv.${key} must be a non-empty string`);
      }
      if (val.includes("\0") || /\s/.test(val)) {
        throw new Error(`spawn request.ephemeralProviderEnv.${key} must not contain whitespace or NUL bytes`);
      }
      if (Buffer.byteLength(val, "utf8") > 8192) {
        throw new Error(`spawn request.ephemeralProviderEnv.${key} exceeds 8192 bytes`);
      }
      parsedEnv[key] = val;
    }
    if (Object.keys(parsedEnv).length > 0) {
      ephemeralProviderEnv = parsedEnv;
    }
  }
  const common = {
    origin: "new" as const,
    projectCwd: requiredString(value, "projectCwd"),
    advisor: requiredBoolean(value, "advisor"),
    cols,
    rows,
    worktree,
    ...(advisorModel === undefined ? {} : { advisorModel }),
    ...(source === undefined ? {} : { planImplementationSource: source }),
    ...(experiment === undefined ? {} : { experiment }),
    ...(priv === undefined ? {} : { private: priv }),
    ...(untrusted === true ? { untrusted: true } : {}),
    ...(capabilityOverrides === undefined ? {} : { capabilityOverrides }),
  };
  return mode === "pty"
    ? { ...common, mode }
    : {
        ...common,
        mode,
        ...(planMode === undefined ? {} : { planMode }),
        ...(fleet === undefined ? {} : { fleet }),
        ...(swarm === undefined ? {} : { swarm }),
        ...(planReview === undefined ? {} : { planReview }),
        ...(ephemeralWorkspace === undefined ? {} : { ephemeralWorkspace }),
        ...(preferredModel === undefined ? {} : { preferredModel }),
        ...(ephemeralProviderEnv === undefined ? {} : { ephemeralProviderEnv }),
        ...(sharedLaunch === undefined ? {} : { sharedLaunch }),
      };
}

export interface FleetInteractiveSpawnRequest {
  /** Target joined remote instance id (never LOCAL_MACHINE_KEY). */
  machineKey: string;
  /**
   * Local source project path on this computer (for ephemeral fallback, commit sync,
   * and matching), OR the target remote's registered project path when no local checkout exists.
   */
  projectCwd: string;
  /**
   * Explicit remote registered project path when targeting a known remote checkout;
   * null/undefined lets the scheduler resolve a matching checkout on `machineKey`
   * by repositoryKey or fall back to an ephemeral workspace from local `projectCwd`.
   */
  remoteProjectCwd?: string | null;
  mode?: SessionMode;
  planMode?: boolean;
  private?: boolean;
  untrusted?: boolean;
  advisor?: boolean;
  advisorModel?: string | null;
  cols: number;
  rows: number;
  /** Persistent checkout worktree spec; rejected when staging an ephemeral workspace. */
  worktree?: SpawnWorktree;
  /** Optional branch name for a newly staged ephemeral workspace. */
  ephemeralBranch?: string | null;
  /** Commit snapshot mode for ephemeral staging or remote worktree sync (default "commit"). */
  syncBase?: FleetSyncBaseMode;
}

export interface FleetInteractiveSpawnResult {
  tabId: string;
  mode: SessionMode;
  /** Effective projectCwd on the remote host (registered checkout path or `ws-<uuid>`). */
  projectCwd: string;
  /** Non-null when an ephemeral workspace was staged for this session. */
  ephemeralWorkspace: FleetEphemeralWorkspace | null;
  /** True when RAM-only API keys from this computer were forwarded to the remote host. */
  forwardedKeys: boolean;
}

const FLEET_INTERACTIVE_SPAWN_KEYS = [
  "machineKey",
  "projectCwd",
  "remoteProjectCwd",
  "mode",
  "planMode",
  "private",
  "untrusted",
  "advisor",
  "advisorModel",
  "cols",
  "rows",
  "worktree",
  "ephemeralBranch",
  "syncBase",
] as const;

/** Parse and structurally validate an orchestrator-local `fleet:spawnInteractive` request. */
export function parseFleetInteractiveSpawnRequest(raw: unknown): FleetInteractiveSpawnRequest {
  const label = "fleet interactive spawn request";
  const value = objectValue(raw, label);
  rejectUnknownKeys(value, FLEET_INTERACTIVE_SPAWN_KEYS, label);

  const machineKey = requiredString(value, "machineKey", label);
  if (machineKey.trim() === "" || machineKey === LOCAL_MACHINE_KEY) {
    throw new Error(`${label}.machineKey must name a remote instance, not ${LOCAL_MACHINE_KEY}`);
  }
  const projectCwd = requiredString(value, "projectCwd", label);

  let remoteProjectCwd: string | null | undefined;
  if (hasOwn(value, "remoteProjectCwd")) {
    const field = value.remoteProjectCwd;
    if (field !== null && (typeof field !== "string" || field.length === 0)) {
      throw new Error(`${label}.remoteProjectCwd must be a non-empty string or null`);
    }
    remoteProjectCwd = field;
  }

  let mode: SessionMode | undefined;
  if (hasOwn(value, "mode")) {
    if (value.mode !== "pty" && value.mode !== "rpc-ui") {
      throw new Error(`${label}.mode must be pty or rpc-ui`);
    }
    mode = value.mode;
  }

  const planMode = optionalBoolean(value, "planMode");
  if (mode === "pty" && planMode !== undefined) {
    throw new Error(`${label}.planMode is not valid for pty mode`);
  }
  const priv = optionalBoolean(value, "private");
  const untrusted = optionalBoolean(value, "untrusted");
  const advisor = optionalBoolean(value, "advisor");
  const advisorModel = optionalNullableString(value, "advisorModel");
  const cols = finiteNumber(value, "cols");
  const rows = finiteNumber(value, "rows");
  const worktree = hasOwn(value, "worktree") ? parseWorktree(value.worktree) : undefined;

  let ephemeralBranch: string | null | undefined;
  if (hasOwn(value, "ephemeralBranch")) {
    const field = value.ephemeralBranch;
    if (field === null) {
      ephemeralBranch = null;
    } else if (typeof field === "string") {
      const sanitized = sanitizeLocalPullBranchName(field);
      if (sanitized === null) {
        throw new Error(`${label}.ephemeralBranch must be a valid branch name`);
      }
      ephemeralBranch = sanitized;
    } else {
      throw new Error(`${label}.ephemeralBranch must be a string or null`);
    }
  }

  let syncBase: FleetSyncBaseMode | undefined;
  if (hasOwn(value, "syncBase")) {
    if (!isFleetSyncBaseMode(value.syncBase)) {
      throw new Error(`${label}.syncBase must be none, commit, or commit-and-wip`);
    }
    syncBase = value.syncBase;
  }

  return {
    machineKey,
    projectCwd,
    cols,
    rows,
    ...(remoteProjectCwd === undefined ? {} : { remoteProjectCwd }),
    ...(mode === undefined ? {} : { mode }),
    ...(planMode === undefined ? {} : { planMode }),
    ...(priv === undefined ? {} : { private: priv }),
    ...(untrusted === true ? { untrusted: true } : {}),
    ...(advisor === undefined ? {} : { advisor }),
    ...(advisorModel === undefined ? {} : { advisorModel }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(ephemeralBranch === undefined ? {} : { ephemeralBranch }),
    ...(syncBase === undefined ? {} : { syncBase }),
  };
}
