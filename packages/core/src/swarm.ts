import { parseFleetEphemeralWorkspace, type FleetEphemeralWorkspace } from "./fleet-workspace-types";
import { isApprovalMode } from "./approval";
import type { ApprovalMode, ModelCatalogSnapshot } from "./types";
import type { RpcFrame } from "./rpc/codec";
import { isObject } from "./guards";
import {
  CONTROL_CHARS,
  FLEET_REQUIRES_MAX,
  LOCAL_MACHINE_KEY,
  parseFleetRequires,
  resolveFleetModelChoice,
} from "./fleet";
import { FLEET_WAKE_TEXT_MAX } from "./fleet-wake";
import { formatModelRole, parseModelRole } from "./model-role";
import { inertBlock, inertInline, keywordsIn } from "./magic-keywords";

export const SWARM_ROLES = ["coordinator", "worker", "verifier"] as const;
export type SwarmRole = (typeof SWARM_ROLES)[number];

/**
 * Per-role default model selectors for /swarm (`provider/id` or `provider/id:level`).
 * A null entry falls back to the next layer (project → global → default).
 */
export interface SwarmRoleModels {
  coordinator: string | null;
  worker: string | null;
  verifier: string | null;
}

export const EMPTY_SWARM_ROLE_MODELS: Readonly<SwarmRoleModels> = {
  coordinator: null,
  worker: null,
  verifier: null,
};

export interface ResolvedSwarmRoleModel {
  selector: string;
  model: string;
  thinkingLevel: string | null;
  source: "run" | "project" | "global";
}
export type SwarmStatus = "active" | "paused" | "closed";
export type SwarmCloseReason = "completed" | "stopped" | "deleted";
export type SwarmMemberState = "booting" | "active" | "waiting" | "paused" | "retired";
export type SwarmPostKind = "brief" | "message" | "system" | "user-steer";
export type SwarmWorkspace = "shared" | "worktree";

export const SWARM_COORDINATOR_TOOL_NAME = "omp-ui_swarm";
export const SWARM_POST_TOOL_NAME = "omp-ui_swarm_post";
export const SWARM_READ_TOOL_NAME = "omp-ui_swarm_read";
export const SWARM_TOOLS = [
  SWARM_COORDINATOR_TOOL_NAME,
  SWARM_POST_TOOL_NAME,
  SWARM_READ_TOOL_NAME,
] as const;

export const SWARM_LIMITS = {
  maxMembers: 8,             // including coordinator
  maxConcurrentLive: 6,      // live worker processes before parking oldest waiting
  maxPostsPerSwarm: 120,
  maxPostBodyBytes: 16_384,
  maxWakesPerMember: 20,
  maxWakesPerSwarm: 80,
  wakeDebounceMs: 400,
  quiescenceMs: 30_000,
  warmParkGraceMs: 180_000,  // 3 min warm idle before intent="park"
  defaultReadLimit: 30,
  maxReadLimit: 100,
  maxActivityEntries: 4000,     // label-only entries stop past this; state changes still append
  activityLabelMaxChars: 120,
  activityThrottleMs: 2000,     // minimum gap between label-only entries per member
} as const;

export const SWARM_HANDLE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const SWARM_GROUP_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export const SWARM_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const SWARM_RESERVED_HANDLES: Readonly<Record<string, true>> = {
  all: true,
  system: true,
  user: true,
  group: true,
};

export const SWARM_WORKER_TOOL_CALL_EVENT = "swarm:workerToolCall";
export const SWARM_WORKER_TOOL_TIMEOUT_MS = 15_000;

export interface SwarmRemoteCoordinator {
  instanceId: string;
  swarmId: string;
  memberId: string;
}

export interface SwarmWorkerToolCallPayload {
  callId: string;
  coordinatorInstanceId: string;
  swarmId: string;
  memberId: string;
  tabId: string;
  sessionId: string | null;
  tool: "omp-ui_swarm_post" | "omp-ui_swarm_read";
  args: Record<string, unknown>;
}

export interface SwarmWorkerToolReplyPayload {
  callId: string;
  result: { ok: true; text: string } | { ok: false; error: string };
}

export interface SwarmAddMemberArgs {
  handle: string;
  group: string | null;
  role: "worker" | "verifier";
  brief: string;
  workspace: SwarmWorkspace;
  model: string | null;
  thinkingLevel: string | null;
  machine?: string;
  requires?: string[];
}

export function swarmMemberMachineKey(member: Pick<SwarmMember, "machineKey">): string {
  return member.machineKey ?? LOCAL_MACHINE_KEY;
}

export interface SessionSwarmMembership {
  swarmId: string;
  role: SwarmRole;
  handle: string;
  group: string | null;
  coordinatorTabId: string;
  remoteCoordinator?: SwarmRemoteCoordinator | null;
}

export interface SwarmSpawnSpec {
  swarmId: string;
  memberId: string;
  role: "worker" | "verifier";
  handle: string;
  group: string | null;
  coordinatorTabId: string;
  initialBrief: string;
  remoteCoordinator?: SwarmRemoteCoordinator;
  /** Optional model override applied atomically at spawn before the initial brief runs. */
  model?: string | null;
  /** Optional thinking-level override paired with `model` at spawn. */
  thinkingLevel?: string | null;
  /** Optional approval-mode override applied atomically at spawn before the initial brief runs. */
  approvalMode?: ApprovalMode | null;
  /** Zero-setup ephemeral workspace staged on a remote host lacking the repo. */
  ephemeralWorkspace?: FleetEphemeralWorkspace | null;
}

export interface SwarmMember {
  memberId: string;          // stable UUID
  handle: string;            // lowercase slug ^[a-z][a-z0-9-]{0,31}$ (without '@')
  group: string | null;      // optional group slug e.g. "fix" for @fix-1..4
  role: SwarmRole;
  tabId: string;
  sessionId: string | null;  // bound on materialization; mismatch fences authority
  workspace: SwarmWorkspace;
  worktreeBranch: string | null;
  worktreePath: string | null;
  model: string | null;
  thinkingLevel: string | null;
  state: SwarmMemberState;
  pauseReason: string | null;
  resetsAtMs: number | null;
  briefPostSeq: number | null;
  lastReadSeq: number;       // advanced ONLY on confirmed wake delivery or explicit read
  deliveredSeq: number;      // highest seq confirmed in transcript via message_end
  lastPostSeq: number;
  wakeCount: number;
  lastActivityMs: number;
  retiredAtMs: number | null;
  spendUsd?: number;
  extraWakes?: number;
  baselineSpendUsd?: number;
  machineKey?: string;
  machineLabel?: string | null;
  projectCwd?: string;
}

export interface SwarmPost {
  seq: number;               // strictly monotonic 1..N assigned by main
  postId: string;            // idempotency key (client/tool-supplied or minted)
  fromMemberId: string | null; // null for system/user-steer
  fromHandle: string;        // e.g. "coordinator", "parser", "system", "user"
  to: string[];              // raw normalized targets: ["verifier"], ["group:fix"], ["all"]
  resolvedMemberIds: string[]; // frozen at append time
  kind: SwarmPostKind;
  body: string;
  createdAtMs: number;
}

export interface SwarmActivityEntry {
  seq: number;                // 1..N per swarm, assigned by main
  memberId: string;
  atMs: number;
  state: SwarmMemberState;
  awaitingHuman: boolean;     // member is live and blocked on the user
  label: string;              // one line, at most activityLabelMaxChars
}

export interface SwarmMeta {
  schemaVersion: 1;
  swarmId: string;
  title: string;
  titleLocked?: boolean;
  projectCwd: string;
  baseCwd?: string;
  coordinatorTabId: string;
  status: SwarmStatus;
  pauseReason: string | null;
  revision: number;
  postCount: number;
  totalWakes: number;
  totalSpendUsd: number;
  extraPostHeadroom?: number;
  extraWakeHeadroom?: number;
  spendCapUsd: number | null;
  approvalMode: ApprovalMode | null;
  roleModels?: SwarmRoleModels;
  lastQuiescencePostSeq: number;
  members: SwarmMember[];
  deliveredWakeIds: string[];
  createdAtMs: number;
  closedAtMs: number | null;
  closeReason?: SwarmCloseReason | null;
}

export interface SwarmSummary {
  swarmId: string;
  title: string;
  projectCwd: string;
  coordinatorTabId: string;
  status: SwarmStatus;
  revision: number;
  postCount: number;
  activeCount: number;
  waitingCount: number;
  pausedCount: number;
  retiredCount: number;
  unlandedWorktreeCount: number;
  pendingApprovalTabIds: string[];
  totalSpendUsd: number;
  spendCapUsd: number | null;
  createdAtMs: number;
  closedAtMs: number | null;
  closeReason?: SwarmCloseReason | null;
}

export interface SwarmDetail {
  meta: SwarmMeta;
  summary: SwarmSummary;
}

export interface SwarmPostsPage {
  posts: SwarmPost[];
  hasMore: boolean;
  headSeq: number;
}

export interface SwarmStartOptions {
  approvalMode?: ApprovalMode | null;
  spendCapUsd?: number | null;
  title?: string | null;
  kickoffContext?: string | null;
  preserveSessionModel?: boolean;
  roleModels?: Partial<SwarmRoleModels> | null;
}

export interface SwarmResumeOptions {
  spendCapUsd?: number | null;
}

export interface SwarmEvent {
  tabId: string;
  swarmId: string;
  revision: number;
  kind: "meta" | "post" | "activity";
  post?: SwarmPost;
  detail?: SwarmDetail;
  activity?: SwarmActivityEntry;
}

export type SwarmWakeKind = "mention" | "quiescence" | "quota-pause" | "system";

export interface SwarmWakeCard {
  wakeId: string;
  swarmId: string;
  swarmTitle: string;
  memberId: string;
  handle: string;
  fromSeq: number;
  toSeq: number;
  postCount: number;
  kind: SwarmWakeKind;
}

const VALID_ROLES: Readonly<Record<string, true>> = { coordinator: true, worker: true, verifier: true };
const VALID_STATUSES: Readonly<Record<string, true>> = { active: true, paused: true, closed: true };
const VALID_CLOSE_REASONS: Readonly<Record<string, true>> = { completed: true, stopped: true, deleted: true };
const VALID_MEMBER_STATES: Readonly<Record<string, true>> = {
  booting: true,
  active: true,
  waiting: true,
  paused: true,
  retired: true,
};
const VALID_POST_KINDS: Readonly<Record<string, true>> = {
  brief: true,
  message: true,
  system: true,
  "user-steer": true,
};
const VALID_WORKSPACES: Readonly<Record<string, true>> = { shared: true, worktree: true };

const MAX_SWARM_MODEL_SELECTOR_LEN = 256;

/**
 * Normalizes one swarm role model selector (`provider/id` or `provider/id:level`).
 * Accepts multi-slash model IDs (`openrouter/google/gemini-4-neon:auto`) and
 * colon-containing model IDs (`openrouter/model:exacto`), rejecting empty strings,
 * missing provider/model segments, whitespace, or ASCII control characters.
 */
export function normalizeSwarmRoleModelSelector(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SWARM_MODEL_SELECTOR_LEN) return null;
  if ([...trimmed].some((ch) => /\s/.test(ch) || (ch.codePointAt(0) ?? 0) < 0x20 || ch.codePointAt(0) === 0x7f)) {
    return null;
  }
  const parsed = parseModelRole(trimmed);
  if (parsed === null) return null;
  const slash = parsed.model.indexOf("/");
  if (slash <= 0 || slash >= parsed.model.length - 1) return null;
  if (parsed.model.startsWith("/") || parsed.model.endsWith("/")) return null;
  const provider = parsed.model.slice(0, slash);
  const modelId = parsed.model.slice(slash + 1);
  if (provider.length === 0 || modelId.length === 0) return null;
  return formatModelRole(parsed);
}

export function isValidSwarmRoleModelSelector(raw: string): boolean {
  return normalizeSwarmRoleModelSelector(raw) !== null;
}

/** Parses a global swarm role model map, normalizing missing or malformed entries to null. */
export function parseSwarmRoleModels(raw: unknown): SwarmRoleModels {
  if (!isObject(raw)) return { ...EMPTY_SWARM_ROLE_MODELS };
  return {
    coordinator: normalizeSwarmRoleModelSelector(raw.coordinator),
    worker: normalizeSwarmRoleModelSelector(raw.worker),
    verifier: normalizeSwarmRoleModelSelector(raw.verifier),
  };
}

/** Parses a per-project swarm role model override; returns null if absent, invalid, or all roles are null. */
export function parseProjectSwarmRoleModels(raw: unknown): SwarmRoleModels | null {
  if (!isObject(raw)) return null;
  const parsed = parseSwarmRoleModels(raw);
  if (parsed.coordinator === null && parsed.worker === null && parsed.verifier === null) {
    return null;
  }
  return parsed;
}

export function isSwarmRoleModels(value: unknown): value is SwarmRoleModels {
  if (!isObject(value)) return false;
  for (const role of SWARM_ROLES) {
    const entry = value[role];
    if (entry === null) continue;
    if (typeof entry !== "string") return false;
    if (normalizeSwarmRoleModelSelector(entry) !== entry) return false;
  }
  return true;
}

/** Resolves the effective configured model for one swarm role (run overrides project overrides global per role). */
export function resolveSwarmRoleModel(
  role: SwarmRole,
  globalModels: SwarmRoleModels | null | undefined,
  projectModels?: SwarmRoleModels | null,
  runModels?: Partial<SwarmRoleModels> | null,
): ResolvedSwarmRoleModel | null {
  const runSelector = normalizeSwarmRoleModelSelector(runModels?.[role]);
  if (runSelector !== null) {
    const parsed = parseModelRole(runSelector)!;
    return {
      selector: runSelector,
      model: parsed.model,
      thinkingLevel: parsed.level ?? null,
      source: "run",
    };
  }
  const projectSelector = normalizeSwarmRoleModelSelector(projectModels?.[role]);
  if (projectSelector !== null) {
    const parsed = parseModelRole(projectSelector)!;
    return {
      selector: projectSelector,
      model: parsed.model,
      thinkingLevel: parsed.level ?? null,
      source: "project",
    };
  }
  const globalSelector = normalizeSwarmRoleModelSelector(globalModels?.[role]);
  if (globalSelector !== null) {
    const parsed = parseModelRole(globalSelector)!;
    return {
      selector: globalSelector,
      model: parsed.model,
      thinkingLevel: parsed.level ?? null,
      source: "global",
    };
  }
  return null;
}

export function resolveAllSwarmRoleModels(
  globalModels: SwarmRoleModels | null | undefined,
  projectModels?: SwarmRoleModels | null,
  runModels?: Partial<SwarmRoleModels> | null,
): Record<SwarmRole, ResolvedSwarmRoleModel | null> {
  return {
    coordinator: resolveSwarmRoleModel("coordinator", globalModels, projectModels, runModels),
    worker: resolveSwarmRoleModel("worker", globalModels, projectModels, runModels),
    verifier: resolveSwarmRoleModel("verifier", globalModels, projectModels, runModels),
  };
}

export function mergeSwarmRoleModelOverrides(
  base: Partial<Record<SwarmRole, ResolvedSwarmRoleModel | null>> | undefined,
  runModels: Partial<SwarmRoleModels> | null | undefined,
): Record<SwarmRole, ResolvedSwarmRoleModel | null> {
  const result: Record<SwarmRole, ResolvedSwarmRoleModel | null> = {
    coordinator: base?.coordinator ?? null,
    worker: base?.worker ?? null,
    verifier: base?.verifier ?? null,
  };
  for (const role of SWARM_ROLES) {
    const runSelector = normalizeSwarmRoleModelSelector(runModels?.[role]);
    if (runSelector !== null) {
      const parsed = parseModelRole(runSelector)!;
      result[role] = {
        selector: runSelector,
        model: parsed.model,
        thinkingLevel: parsed.level ?? null,
        source: "run",
      };
    }
  }
  return result;
}

/**
 * Resolves a model choice for `/swarm` against the machine's model catalog.
 * When `allowEmbeddedLevel` is true (configured role selectors like `provider/id`,
 * `provider/id:level`, `openrouter/model:exacto`, or `openrouter/model:exacto:high`),
 * tries the full selector as an exact catalog model first (preserving colon-tagged
 * model IDs such as `:exacto`, `:free`, `:nitro`) and only splits off a trailing
 * `:level` suffix via `parseModelRole` when the full string is not in the catalog.
 */
export async function resolveSwarmModelChoice(input: {
  selector: string;
  explicitThinkingLevel: string | null;
  allowEmbeddedLevel: boolean;
  catalog: ModelCatalogSnapshot;
  favorites: readonly string[];
  reachable: (selector: string) => Promise<boolean>;
}): Promise<{ ok: true; model: string; thinkingLevel: string | null } | { ok: false; reason: string }> {
  const { selector, explicitThinkingLevel, allowEmbeddedLevel, catalog, favorites, reachable } = input;
  const exactInCatalog =
    catalog.discovered && catalog.models.some((r) => `${r.provider}/${r.id}` === selector);

  let requestedModel = selector;
  let requestedLevel = explicitThinkingLevel;
  if (allowEmbeddedLevel && !exactInCatalog) {
    const parsed = parseModelRole(selector);
    if (parsed?.level !== undefined) {
      requestedModel = parsed.model;
      requestedLevel = explicitThinkingLevel ?? parsed.level;
    }
  }

  const res = await resolveFleetModelChoice({
    requestedModel,
    requestedLevel,
    favoritesFirst: false,
    catalog,
    favorites,
    projectModel: null,
    seedLevel: null,
    reachable,
  });
  if (!res.ok) return { ok: false, reason: res.reason };
  return {
    ok: true,
    model: res.choice.model ?? requestedModel,
    thinkingLevel: res.choice.thinkingLevel,
  };
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function normalizeSwarmHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!SWARM_HANDLE_PATTERN.test(cleaned)) return null;
  return cleaned;
}

export function validateNewMemberHandle(raw: unknown): { ok: true; handle: string } | { ok: false; reason: string } {
  const handle = normalizeSwarmHandle(raw);
  if (!handle) {
    return { ok: false, reason: "handle must match ^[a-z][a-z0-9-]{0,31}$" };
  }
  if (handle === "coordinator" || Object.hasOwn(SWARM_RESERVED_HANDLES, handle)) {
    return { ok: false, reason: `handle "@${handle}" is reserved` };
  }
  return { ok: true, handle };
}

export function normalizeSwarmGroup(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^@+/, "").replace(/^group:/i, "").toLowerCase();
  if (!SWARM_GROUP_PATTERN.test(cleaned)) return null;
  return cleaned;
}

export function normalizeSwarmTarget(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^@+/, "").toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "all") return "all";
  if (trimmed.startsWith("group:")) {
    const group = trimmed.slice("group:".length);
    return SWARM_GROUP_PATTERN.test(group) ? `group:${group}` : null;
  }
  return SWARM_HANDLE_PATTERN.test(trimmed) ? trimmed : null;
}

export interface SwarmTargetResolution {
  normalizedTargets: string[];
  resolvedMemberIds: string[];
  unknownTargets: string[];
}

/**
 * Resolve raw mention targets (`handle`, `group:<name>`, `all`, with optional
 * leading `@`) against a roster snapshot. Freezes target `memberId`s at append
 * time, always excludes the sender and retired members, and never resolves
 * paused members through `all`.
 */
export function resolveSwarmTargets(
  rawTargets: readonly string[],
  members: readonly SwarmMember[],
  senderMemberId: string | null,
  opts: { allowGroupBroadcastToPaused?: boolean } = {},
): SwarmTargetResolution {
  const normalizedTargets: string[] = [];
  const seenTargets = new Set<string>();
  const resolvedSet = new Set<string>();
  const unknownTargets: string[] = [];

  for (const raw of rawTargets) {
    const target = normalizeSwarmTarget(raw);
    if (!target) {
      unknownTargets.push(String(raw));
      continue;
    }
    if (seenTargets.has(target)) continue;
    seenTargets.add(target);
    normalizedTargets.push(target);

    if (target === "all") {
      for (const m of members) {
        if (m.memberId === senderMemberId) continue;
        if (m.state === "retired" || m.state === "paused") continue;
        resolvedSet.add(m.memberId);
      }
      continue;
    }

    if (target.startsWith("group:")) {
      const groupName = target.slice("group:".length);
      let matched = 0;
      for (const m of members) {
        if (m.group !== groupName) continue;
        if (m.state === "retired") continue;
        matched++;
        if (m.memberId === senderMemberId) continue;
        if (m.state === "paused" && !opts.allowGroupBroadcastToPaused) continue;
        resolvedSet.add(m.memberId);
      }
      if (matched === 0) unknownTargets.push(target);
      continue;
    }

    const member = members.find((m) => m.handle === target && m.state !== "retired");
    if (!member) {
      unknownTargets.push(target);
      continue;
    }
    if (member.memberId !== senderMemberId) {
      resolvedSet.add(member.memberId);
    }
  }

  const resolvedMemberIds = members
    .filter((m) => resolvedSet.has(m.memberId))
    .map((m) => m.memberId);

  return { normalizedTargets, resolvedMemberIds, unknownTargets };
}

export function validateSwarmPostBody(raw: unknown): { ok: true; body: string } | { ok: false; reason: string } {
  if (typeof raw !== "string") {
    return { ok: false, reason: "post body must be a string" };
  }
  const body = raw.trim();
  if (body.length === 0) {
    return { ok: false, reason: "post body must not be empty" };
  }
  const bytes = utf8ByteLength(body);
  if (bytes > SWARM_LIMITS.maxPostBodyBytes) {
    return {
      ok: false,
      reason: `post body exceeds ${SWARM_LIMITS.maxPostBodyBytes} bytes (${bytes} bytes)`,
    };
  }
  return { ok: true, body };
}

export function checkSwarmPostCaps(
  meta: SwarmMeta,
  body: string,
  limits?: { maxPostsPerSwarm?: number },
): { ok: true } | { ok: false; reason: string; swarmWide?: boolean } {
  const valid = validateSwarmPostBody(body);
  if (!valid.ok) return valid;
  const maxPosts =
    (limits?.maxPostsPerSwarm ?? SWARM_LIMITS.maxPostsPerSwarm) + (meta.extraPostHeadroom ?? 0);
  if (meta.postCount >= maxPosts) {
    return {
      ok: false,
      reason: `swarm post limit reached (${maxPosts} posts)`,
      swarmWide: true,
    };
  }
  return { ok: true };
}

export function checkSwarmWakeCaps(
  meta: SwarmMeta,
  member: SwarmMember,
  limits?: { maxWakesPerSwarm?: number; maxWakesPerMember?: number },
): { ok: true } | { ok: false; reason: string; swarmWide?: boolean } {
  const maxSwarm =
    (limits?.maxWakesPerSwarm ?? SWARM_LIMITS.maxWakesPerSwarm) + (meta.extraWakeHeadroom ?? 0);
  const maxMember = (limits?.maxWakesPerMember ?? SWARM_LIMITS.maxWakesPerMember) + (member.extraWakes ?? 0);
  if (meta.totalWakes >= maxSwarm) {
    return {
      ok: false,
      reason: `swarm wake budget exhausted (${maxSwarm} wakes)`,
      swarmWide: true,
    };
  }
  if (member.wakeCount >= maxMember) {
    return {
      ok: false,
      reason: `member @${member.handle} wake limit reached (${maxMember} wakes)`,
      swarmWide: false,
    };
  }
  return { ok: true };
}

export function checkSwarmSpendCap(meta: SwarmMeta): { ok: true } | { ok: false; reason: string } {
  if (meta.spendCapUsd !== null && meta.totalSpendUsd >= meta.spendCapUsd) {
    return {
      ok: false,
      reason: `swarm spend cap reached ($${meta.totalSpendUsd.toFixed(2)} / $${meta.spendCapUsd.toFixed(2)})`,
    };
  }
  return { ok: true };
}

export const SWARM_TITLE_MAX_CODEPOINTS = 80;

export function sanitizeSwarmTitle(raw: string): string | null {
  const clean = [...raw]
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp <= 0x1f || cp === 0x7f ? " " : ch;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length === 0) return null;
  const chars = [...clean];
  if (chars.length <= SWARM_TITLE_MAX_CODEPOINTS) return clean;
  return `${chars.slice(0, SWARM_TITLE_MAX_CODEPOINTS - 1).join("").trimEnd()}…`;
}

export function deriveSwarmTitle(task: string): string {
  const firstLine =
    task
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  return sanitizeSwarmTitle(firstLine) ?? "Swarm";
}

export function formatSafeSwarmTitle(title: string): string {
  const safe = sanitizeSwarmTitle(title) ?? "Swarm";
  return keywordsIn(safe).size > 0 ? inertInline(safe) : `"${safe}"`;
}

export function deriveSwarmSummary(
  meta: SwarmMeta,
  pendingApprovalTabIds: readonly string[] = [],
  unlandedWorktreeCount = 0,
): SwarmSummary {
  let activeCount = 0;
  let waitingCount = 0;
  let pausedCount = 0;
  let retiredCount = 0;
  for (const m of meta.members) {
    if (m.state === "booting" || m.state === "active") activeCount++;
    else if (m.state === "waiting") waitingCount++;
    else if (m.state === "paused") pausedCount++;
    else if (m.state === "retired") retiredCount++;
  }
  return {
    swarmId: meta.swarmId,
    title: meta.title,
    projectCwd: meta.projectCwd,
    coordinatorTabId: meta.coordinatorTabId,
    status: meta.status,
    revision: meta.revision,
    postCount: meta.postCount,
    activeCount,
    waitingCount,
    pausedCount,
    retiredCount,
    unlandedWorktreeCount,
    pendingApprovalTabIds: [...pendingApprovalTabIds],
    totalSpendUsd: meta.totalSpendUsd,
    spendCapUsd: meta.spendCapUsd,
    createdAtMs: meta.createdAtMs,
    closedAtMs: meta.closedAtMs,
    ...(meta.closeReason !== undefined ? { closeReason: meta.closeReason } : {}),
  };
}

export function isSwarmRemoteCoordinator(value: unknown): value is SwarmRemoteCoordinator {
  if (!isObject(value)) return false;
  if (typeof value.instanceId !== "string" || value.instanceId.length === 0 || value.instanceId.length > 128) {
    return false;
  }
  if (typeof value.swarmId !== "string" || !SWARM_ID_PATTERN.test(value.swarmId)) return false;
  if (typeof value.memberId !== "string" || value.memberId.length === 0 || value.memberId.length > 128) {
    return false;
  }
  return true;
}

export function parseSwarmRemoteCoordinator(value: unknown, label = "remoteCoordinator"): SwarmRemoteCoordinator {
  if (!isObject(value)) {
    throw new Error(`${label} must be an object`);
  }
  const allowed: Record<string, true> = {
    instanceId: true,
    swarmId: true,
    memberId: true,
  };
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) {
      throw new Error(`${label} has unknown field ${key}`);
    }
  }
  const { instanceId, swarmId, memberId } = value;
  if (typeof instanceId !== "string" || instanceId.length === 0 || instanceId.length > 128) {
    throw new Error(`${label}.instanceId must be a non-empty string`);
  }
  if (typeof swarmId !== "string" || !SWARM_ID_PATTERN.test(swarmId)) {
    throw new Error(`${label}.swarmId must be a valid swarm id`);
  }
  if (typeof memberId !== "string" || memberId.length === 0 || memberId.length > 128) {
    throw new Error(`${label}.memberId must be a non-empty string`);
  }
  return { instanceId, swarmId, memberId };
}

export function isSessionSwarmMembership(value: unknown): value is SessionSwarmMembership {
  if (!isObject(value)) return false;
  if (typeof value.swarmId !== "string" || !SWARM_ID_PATTERN.test(value.swarmId)) return false;
  if (typeof value.role !== "string" || !Object.hasOwn(VALID_ROLES, value.role)) return false;
  if (typeof value.handle !== "string" || !SWARM_HANDLE_PATTERN.test(value.handle)) return false;
  if (value.group !== null && (typeof value.group !== "string" || !SWARM_GROUP_PATTERN.test(value.group))) return false;
  if (typeof value.coordinatorTabId !== "string" || value.coordinatorTabId.length === 0) return false;
  if (
    value.remoteCoordinator !== undefined &&
    value.remoteCoordinator !== null &&
    !isSwarmRemoteCoordinator(value.remoteCoordinator)
  ) {
    return false;
  }
  return true;
}

export function parseSwarmSpawnSpec(value: unknown): SwarmSpawnSpec {
  if (!isObject(value)) {
    throw new Error("spawn request.swarm must be an object");
  }
  const allowed: Record<string, true> = {
    swarmId: true,
    memberId: true,
    role: true,
    handle: true,
    group: true,
    coordinatorTabId: true,
    initialBrief: true,
    remoteCoordinator: true,
    model: true,
    thinkingLevel: true,
    approvalMode: true,
    ephemeralWorkspace: true,
  };
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(allowed, key)) {
      throw new Error(`spawn request.swarm has unknown field ${key}`);
    }
  }
  const { swarmId, memberId, role, handle, group, coordinatorTabId, initialBrief } = value;
  if (typeof swarmId !== "string" || !SWARM_ID_PATTERN.test(swarmId)) {
    throw new Error("spawn request.swarm.swarmId must be a valid swarm id");
  }
  if (typeof memberId !== "string" || memberId.length === 0 || memberId.length > 128) {
    throw new Error("spawn request.swarm.memberId must be a non-empty string");
  }
  if (role !== "worker" && role !== "verifier") {
    throw new Error("spawn request.swarm.role must be worker or verifier");
  }
  if (typeof handle !== "string" || !SWARM_HANDLE_PATTERN.test(handle)) {
    throw new Error("spawn request.swarm.handle must be a valid swarm handle");
  }
  if (group !== null && (typeof group !== "string" || !SWARM_GROUP_PATTERN.test(group))) {
    throw new Error("spawn request.swarm.group must be null or a valid group slug");
  }
  if (typeof coordinatorTabId !== "string" || coordinatorTabId.length === 0) {
    throw new Error("spawn request.swarm.coordinatorTabId must be a non-empty string");
  }
  if (typeof initialBrief !== "string" || initialBrief.trim().length === 0) {
    throw new Error("spawn request.swarm.initialBrief must be a non-empty string");
  }
  let remoteCoordinator: SwarmRemoteCoordinator | undefined;
  if (value.remoteCoordinator !== undefined) {
    remoteCoordinator = parseSwarmRemoteCoordinator(value.remoteCoordinator, "spawn request.swarm.remoteCoordinator");
  }
  let model: string | null | undefined;
  if (value.model !== undefined) {
    if (value.model !== null && (typeof value.model !== "string" || value.model.trim().length === 0 || CONTROL_CHARS.test(value.model))) {
      throw new Error("spawn request.swarm.model must be null or a non-empty string");
    }
    model = value.model === null ? null : value.model.trim();
  }
  let thinkingLevel: string | null | undefined;
  if (value.thinkingLevel !== undefined) {
    if (
      value.thinkingLevel !== null &&
      (typeof value.thinkingLevel !== "string" || value.thinkingLevel.trim().length === 0 || CONTROL_CHARS.test(value.thinkingLevel))
    ) {
      throw new Error("spawn request.swarm.thinkingLevel must be null or a non-empty string");
    }
    thinkingLevel = value.thinkingLevel === null ? null : value.thinkingLevel.trim();
  }
  let approvalMode: ApprovalMode | null | undefined;
  if (value.approvalMode !== undefined) {
    if (value.approvalMode !== null && !isApprovalMode(value.approvalMode)) {
      throw new Error("spawn request.swarm.approvalMode must be null or a valid approval mode");
    }
    approvalMode = value.approvalMode;
  }
  let ephemeralWorkspace: FleetEphemeralWorkspace | null | undefined;
  if (value.ephemeralWorkspace !== undefined) {
    ephemeralWorkspace =
      value.ephemeralWorkspace === null
        ? null
        : parseFleetEphemeralWorkspace(value.ephemeralWorkspace, "spawn request.swarm.ephemeralWorkspace");
  }
  return {
    swarmId,
    memberId,
    role,
    handle,
    group,
    coordinatorTabId,
    initialBrief,
    ...(remoteCoordinator !== undefined ? { remoteCoordinator } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(approvalMode !== undefined ? { approvalMode } : {}),
    ...(ephemeralWorkspace !== undefined ? { ephemeralWorkspace } : {}),
  };
}

export function parseSwarmAddMemberArgs(
  raw: unknown,
): { ok: true; args: SwarmAddMemberArgs } | { ok: false; reason: string } {
  if (!isObject(raw)) {
    return { ok: false, reason: "arguments must be an object" };
  }
  const handleRes = validateNewMemberHandle(raw.handle);
  if (!handleRes.ok) return handleRes;
  const role = raw.role === "verifier" ? "verifier" : raw.role === "worker" ? "worker" : null;
  if (!role) return { ok: false, reason: 'role must be "worker" or "verifier".' };
  const validBrief = validateSwarmPostBody(raw.brief);
  if (!validBrief.ok) return { ok: false, reason: `brief: ${validBrief.reason}` };
  let workspace: SwarmWorkspace;
  if (raw.workspace === undefined) {
    workspace = role === "worker" ? "worktree" : "shared";
  } else if (raw.workspace === "worktree" || raw.workspace === "shared") {
    workspace = raw.workspace;
  } else {
    return { ok: false, reason: 'workspace must be "worktree" or "shared".' };
  }
  const group = raw.group !== undefined ? normalizeSwarmGroup(raw.group) : null;
  if (raw.group !== undefined && raw.group !== null && raw.group !== "" && group === null) {
    return { ok: false, reason: "group must match ^[a-z][a-z0-9-]{0,31}$." };
  }
  if (raw.model !== undefined && raw.model !== null && typeof raw.model !== "string") {
    return { ok: false, reason: "model must be a string." };
  }
  const model = typeof raw.model === "string" && raw.model.trim().length > 0 ? raw.model.trim() : null;
  if (raw.thinkingLevel !== undefined && raw.thinkingLevel !== null && typeof raw.thinkingLevel !== "string") {
    return { ok: false, reason: "thinkingLevel must be a string." };
  }
  const thinkingLevel =
    typeof raw.thinkingLevel === "string" && raw.thinkingLevel.trim().length > 0
      ? raw.thinkingLevel.trim()
      : null;
  let machine: string | undefined;
  if (raw.machine !== undefined && raw.machine !== null) {
    if (typeof raw.machine !== "string") {
      return { ok: false, reason: "machine must be a string." };
    }
    const trimmed = raw.machine.trim();
    if (trimmed.length === 0 || CONTROL_CHARS.test(trimmed)) {
      return { ok: false, reason: 'machine must be a non-empty machine nickname or "this computer".' };
    }
    machine = trimmed;
  }
  let requires: string[] | undefined;
  if (raw.requires !== undefined && raw.requires !== null) {
    if (!Array.isArray(raw.requires) || raw.requires.length > FLEET_REQUIRES_MAX) {
      return { ok: false, reason: `requires must list up to ${FLEET_REQUIRES_MAX} capability tokens.` };
    }
    for (const rawReq of raw.requires) {
      if (typeof rawReq !== "string") {
        return { ok: false, reason: "requires entries must be non-empty strings." };
      }
      const trimmed = rawReq.trim();
      if (trimmed.length === 0 || trimmed.length > 64 || CONTROL_CHARS.test(trimmed)) {
        return { ok: false, reason: "requires entries must be valid capability tokens." };
      }
    }
    const parsedReqs = parseFleetRequires(raw.requires);
    if (parsedReqs.length > 0) {
      requires = parsedReqs;
    }
  }
  return {
    ok: true,
    args: {
      handle: handleRes.handle,
      group,
      role,
      brief: validBrief.body,
      workspace,
      model,
      thinkingLevel,
      ...(machine !== undefined ? { machine } : {}),
      ...(requires !== undefined ? { requires } : {}),
    },
  };
}

export type SwarmToolAction =
  | { action: "add_member"; args: SwarmAddMemberArgs }
  | { action: "set_model"; args: Record<string, unknown> }
  | { action: "remove_member"; args: Record<string, unknown> }
  | { action: "status"; args: Record<string, unknown> }
  | { action: "models"; args: Record<string, unknown> }
  | { action: "title"; args: Record<string, unknown> }
  | { action: "close"; args: Record<string, unknown> };

export function parseSwarmToolAction(
  raw: unknown,
): { ok: true; parsed: SwarmToolAction } | { ok: false; reason: string } {
  if (!isObject(raw)) {
    return { ok: false, reason: "arguments must be an object" };
  }
  switch (raw.action) {
    case "add_member": {
      const parsed = parseSwarmAddMemberArgs(raw);
      if (!parsed.ok) return parsed;
      return { ok: true, parsed: { action: "add_member", args: parsed.args } };
    }
    case "set_model":
    case "remove_member":
    case "status":
    case "models":
    case "title":
    case "close":
      return { ok: true, parsed: { action: raw.action, args: raw } };
    default:
      return { ok: false, reason: `Unknown omp-ui_swarm action: ${String(raw.action)}` };
  }
}

export function parseSwarmMember(raw: unknown): SwarmMember | null {
  if (!isObject(raw)) return null;
  if (typeof raw.memberId !== "string" || raw.memberId.length === 0) return null;
  if (typeof raw.handle !== "string" || !SWARM_HANDLE_PATTERN.test(raw.handle)) return null;
  if (raw.group !== null && (typeof raw.group !== "string" || !SWARM_GROUP_PATTERN.test(raw.group))) return null;
  if (typeof raw.role !== "string" || !Object.hasOwn(VALID_ROLES, raw.role)) return null;
  if (typeof raw.tabId !== "string" || raw.tabId.length === 0) return null;
  if (raw.sessionId !== null && typeof raw.sessionId !== "string") return null;
  if (typeof raw.workspace !== "string" || !Object.hasOwn(VALID_WORKSPACES, raw.workspace)) return null;
  if (raw.worktreeBranch !== null && typeof raw.worktreeBranch !== "string") return null;
  if (raw.worktreePath !== null && typeof raw.worktreePath !== "string") return null;
  if (raw.model !== null && typeof raw.model !== "string") return null;
  if (raw.thinkingLevel !== null && typeof raw.thinkingLevel !== "string") return null;
  if (typeof raw.state !== "string" || !Object.hasOwn(VALID_MEMBER_STATES, raw.state)) return null;
  if (raw.pauseReason !== null && typeof raw.pauseReason !== "string") return null;
  if (raw.resetsAtMs !== null && (typeof raw.resetsAtMs !== "number" || !Number.isFinite(raw.resetsAtMs))) return null;
  if (raw.briefPostSeq !== null && (typeof raw.briefPostSeq !== "number" || !Number.isInteger(raw.briefPostSeq))) return null;
  if (typeof raw.lastReadSeq !== "number" || !Number.isInteger(raw.lastReadSeq) || raw.lastReadSeq < 0) return null;
  if (typeof raw.deliveredSeq !== "number" || !Number.isInteger(raw.deliveredSeq) || raw.deliveredSeq < 0) return null;
  if (typeof raw.lastPostSeq !== "number" || !Number.isInteger(raw.lastPostSeq) || raw.lastPostSeq < 0) return null;
  if (typeof raw.wakeCount !== "number" || !Number.isInteger(raw.wakeCount) || raw.wakeCount < 0) return null;
  if (typeof raw.lastActivityMs !== "number" || !Number.isFinite(raw.lastActivityMs)) return null;
  if (raw.retiredAtMs !== null && (typeof raw.retiredAtMs !== "number" || !Number.isFinite(raw.retiredAtMs))) return null;
  if (raw.spendUsd !== undefined && (typeof raw.spendUsd !== "number" || !Number.isFinite(raw.spendUsd) || raw.spendUsd < 0)) {
    return null;
  }
  if (
    raw.extraWakes !== undefined &&
    (typeof raw.extraWakes !== "number" || !Number.isInteger(raw.extraWakes) || raw.extraWakes <= 0)
  ) {
    return null;
  }
  if (
    raw.baselineSpendUsd !== undefined &&
    (typeof raw.baselineSpendUsd !== "number" || !Number.isFinite(raw.baselineSpendUsd) || raw.baselineSpendUsd < 0)
  ) {
    return null;
  }
  if (
    raw.machineKey !== undefined &&
    (typeof raw.machineKey !== "string" || raw.machineKey.length === 0 || raw.machineKey.length > 64)
  ) {
    return null;
  }
  if (
    raw.machineLabel !== undefined &&
    raw.machineLabel !== null &&
    typeof raw.machineLabel !== "string"
  ) {
    return null;
  }
  if (raw.projectCwd !== undefined && (typeof raw.projectCwd !== "string" || raw.projectCwd.length === 0)) {
    return null;
  }

  return {
    memberId: raw.memberId,
    handle: raw.handle,
    group: raw.group,
    role: raw.role as SwarmRole,
    tabId: raw.tabId,
    sessionId: raw.sessionId,
    workspace: raw.workspace as SwarmWorkspace,
    worktreeBranch: raw.worktreeBranch,
    worktreePath: raw.worktreePath,
    model: raw.model,
    thinkingLevel: raw.thinkingLevel,
    state: raw.state as SwarmMemberState,
    pauseReason: raw.pauseReason,
    resetsAtMs: raw.resetsAtMs,
    briefPostSeq: raw.briefPostSeq,
    lastReadSeq: raw.lastReadSeq,
    deliveredSeq: raw.deliveredSeq,
    lastPostSeq: raw.lastPostSeq,
    wakeCount: raw.wakeCount,
    lastActivityMs: raw.lastActivityMs,
    retiredAtMs: raw.retiredAtMs,
    ...(raw.spendUsd !== undefined ? { spendUsd: raw.spendUsd } : {}),
    ...(raw.extraWakes !== undefined ? { extraWakes: raw.extraWakes } : {}),
    ...(raw.baselineSpendUsd !== undefined ? { baselineSpendUsd: raw.baselineSpendUsd } : {}),
    ...(raw.machineKey !== undefined ? { machineKey: raw.machineKey } : {}),
    ...(raw.machineLabel !== undefined ? { machineLabel: raw.machineLabel } : {}),
    ...(raw.projectCwd !== undefined ? { projectCwd: raw.projectCwd } : {}),
  };
}

export function parseSwarmPost(raw: unknown): SwarmPost | null {
  if (!isObject(raw)) return null;
  if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 1) return null;
  if (typeof raw.postId !== "string" || raw.postId.length === 0) return null;
  if (raw.fromMemberId !== null && typeof raw.fromMemberId !== "string") return null;
  if (typeof raw.fromHandle !== "string" || raw.fromHandle.length === 0) return null;
  if (!Array.isArray(raw.to) || !raw.to.every((v) => typeof v === "string")) return null;
  if (!Array.isArray(raw.resolvedMemberIds) || !raw.resolvedMemberIds.every((v) => typeof v === "string")) return null;
  if (typeof raw.kind !== "string" || !Object.hasOwn(VALID_POST_KINDS, raw.kind)) return null;
  if (typeof raw.body !== "string") return null;
  if (typeof raw.createdAtMs !== "number" || !Number.isFinite(raw.createdAtMs)) return null;

  return {
    seq: raw.seq,
    postId: raw.postId,
    fromMemberId: raw.fromMemberId,
    fromHandle: raw.fromHandle,
    to: [...raw.to],
    resolvedMemberIds: [...raw.resolvedMemberIds],
    kind: raw.kind as SwarmPostKind,
    body: raw.body,
    createdAtMs: raw.createdAtMs,
  };
}

export function parseSwarmActivityEntry(raw: unknown): SwarmActivityEntry | null {
  if (!isObject(raw)) return null;
  if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 1) return null;
  if (typeof raw.memberId !== "string" || raw.memberId.length === 0) return null;
  if (typeof raw.atMs !== "number" || !Number.isFinite(raw.atMs)) return null;
  if (typeof raw.state !== "string" || !Object.hasOwn(VALID_MEMBER_STATES, raw.state)) return null;
  if (typeof raw.awaitingHuman !== "boolean") return null;
  if (typeof raw.label !== "string") return null;
  return {
    seq: raw.seq,
    memberId: raw.memberId,
    atMs: raw.atMs,
    state: raw.state as SwarmMemberState,
    awaitingHuman: raw.awaitingHuman,
    label: raw.label,
  };
}

export function normalizeSwarmActivityLabel(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= SWARM_LIMITS.activityLabelMaxChars) return clean;
  return `${clean.slice(0, SWARM_LIMITS.activityLabelMaxChars - 1).trimEnd()}…`;
}

export function swarmStateLabel(state: SwarmMemberState, pauseReason: string | null): string {
  switch (state) {
    case "booting":
      return "Booting";
    case "active":
      return "Thinking";
    case "waiting":
      return "Standing by";
    case "paused":
      return pauseReason && pauseReason.trim().length > 0 ? pauseReason : "Paused";
    case "retired":
      return "Retired";
  }
}

export function swarmActivityLabel(frame: RpcFrame): string | null {
  if (frame.type !== "tool_execution_start") return null;
  if (typeof frame.intent === "string") {
    const intent = normalizeSwarmActivityLabel(frame.intent);
    if (intent.length > 0) return intent;
  }
  if (typeof frame.toolName === "string" && frame.toolName.trim().length > 0) {
    return normalizeSwarmActivityLabel(`Running ${frame.toolName}`);
  }
  return null;
}

export function parseSwarmMeta(raw: unknown): SwarmMeta | null {
  if (!isObject(raw)) return null;
  if (raw.schemaVersion !== 1) return null;
  if (typeof raw.swarmId !== "string" || !SWARM_ID_PATTERN.test(raw.swarmId)) return null;
  if (typeof raw.title !== "string" || raw.title.length === 0) return null;
  if (typeof raw.projectCwd !== "string" || raw.projectCwd.length === 0) return null;
  if (typeof raw.coordinatorTabId !== "string" || raw.coordinatorTabId.length === 0) return null;
  if (typeof raw.status !== "string" || !Object.hasOwn(VALID_STATUSES, raw.status)) return null;
  if (raw.pauseReason !== null && raw.pauseReason !== undefined && typeof raw.pauseReason !== "string") return null;
  if (typeof raw.revision !== "number" || !Number.isInteger(raw.revision) || raw.revision < 0) return null;
  if (typeof raw.postCount !== "number" || !Number.isInteger(raw.postCount) || raw.postCount < 0) return null;
  if (typeof raw.totalWakes !== "number" || !Number.isInteger(raw.totalWakes) || raw.totalWakes < 0) return null;
  if (typeof raw.totalSpendUsd !== "number" || !Number.isFinite(raw.totalSpendUsd) || raw.totalSpendUsd < 0) return null;
  if (
    raw.spendCapUsd !== null &&
    (typeof raw.spendCapUsd !== "number" || !Number.isFinite(raw.spendCapUsd) || raw.spendCapUsd <= 0)
  ) {
    return null;
  }
  if (typeof raw.createdAtMs !== "number" || !Number.isFinite(raw.createdAtMs)) return null;
  if (raw.closedAtMs !== null && (typeof raw.closedAtMs !== "number" || !Number.isFinite(raw.closedAtMs))) return null;
  if (!Array.isArray(raw.members)) return null;

  const members: SwarmMember[] = [];
  for (const m of raw.members) {
    const parsed = parseSwarmMember(m);
    if (!parsed) return null;
    members.push(parsed);
  }

  const deliveredWakeIds = Array.isArray(raw.deliveredWakeIds)
    ? raw.deliveredWakeIds.filter((v): v is string => typeof v === "string")
    : [];

  const approvalMode =
    raw.approvalMode === "always-ask" ||
    raw.approvalMode === "always-ask-cached" ||
    raw.approvalMode === "write" ||
    raw.approvalMode === "yolo"
      ? (raw.approvalMode as ApprovalMode)
      : null;

  const lastQuiescencePostSeq =
    typeof raw.lastQuiescencePostSeq === "number" &&
    Number.isInteger(raw.lastQuiescencePostSeq) &&
    raw.lastQuiescencePostSeq >= 0
      ? raw.lastQuiescencePostSeq
      : 0;
  const baseCwd =
    typeof raw.baseCwd === "string" && raw.baseCwd.length > 0 ? raw.baseCwd : undefined;
  const extraPostHeadroom =
    typeof raw.extraPostHeadroom === "number" &&
    Number.isInteger(raw.extraPostHeadroom) &&
    raw.extraPostHeadroom > 0
      ? raw.extraPostHeadroom
      : undefined;
  const extraWakeHeadroom =
    typeof raw.extraWakeHeadroom === "number" &&
    Number.isInteger(raw.extraWakeHeadroom) &&
    raw.extraWakeHeadroom > 0
      ? raw.extraWakeHeadroom
      : undefined;
  const closeReason: SwarmCloseReason | null | undefined =
    raw.closeReason === null
      ? null
      : typeof raw.closeReason === "string" && Object.hasOwn(VALID_CLOSE_REASONS, raw.closeReason)
        ? (raw.closeReason as SwarmCloseReason)
        : undefined;
  const titleLocked = raw.titleLocked === true ? true : undefined;
  const roleModels = parseProjectSwarmRoleModels(raw.roleModels) ?? undefined;

  return {
    schemaVersion: 1,
    swarmId: raw.swarmId,
    title: raw.title,
    ...(titleLocked !== undefined ? { titleLocked } : {}),
    projectCwd: raw.projectCwd,
    ...(baseCwd !== undefined ? { baseCwd } : {}),
    coordinatorTabId: raw.coordinatorTabId,
    status: raw.status as SwarmStatus,
    pauseReason: typeof raw.pauseReason === "string" ? raw.pauseReason : null,
    revision: raw.revision,
    postCount: raw.postCount,
    totalWakes: raw.totalWakes,
    totalSpendUsd: raw.totalSpendUsd,
    ...(extraPostHeadroom !== undefined ? { extraPostHeadroom } : {}),
    ...(extraWakeHeadroom !== undefined ? { extraWakeHeadroom } : {}),
    spendCapUsd: raw.spendCapUsd,
    approvalMode,
    ...(roleModels !== undefined ? { roleModels } : {}),
    lastQuiescencePostSeq,
    members,
    deliveredWakeIds,
    createdAtMs: raw.createdAtMs,
    closedAtMs: raw.closedAtMs,
    ...(closeReason !== undefined ? { closeReason } : {}),
  };
}

/**
 * Parse a composer `@<handle> <message>` off-board direct steering input.
 * Returns null if the message does not start with `@<handle> ` matching a
 * non-retired non-coordinator swarm member.
 */
export function parseSwarmSteerInput(
  input: string,
  members: readonly SwarmMember[],
): { member: SwarmMember; message: string } | null {
  const match = input.match(/^@([a-z][a-z0-9-]{0,31})\s+([\s\S]+)$/i);
  if (!match) return null;
  const handle = match[1].toLowerCase();
  const message = match[2].trim();
  if (!message) return null;
  const member = members.find(
    (m) => m.handle === handle && m.state !== "retired" && m.role !== "coordinator",
  );
  if (!member) return null;
  return { member, message };
}

export function formatSwarmRosterSummary(meta: SwarmMeta): string {
  const lines = meta.members.map((m) => {
    const groupPart = m.group ? ` group:${m.group}` : "";
    const wsPart =
      m.workspace === "worktree" && m.worktreeBranch
        ? ` worktree:${m.worktreeBranch}${m.worktreePath ? ` (${m.worktreePath})` : ""}`
        : ` ${m.workspace}`;
    const modelPart = m.model ? ` model:${m.model}${m.thinkingLevel ? `:${m.thinkingLevel}` : ""}` : "";
    const pausePart = m.pauseReason ? ` pause:${m.pauseReason}` : "";
    return `- @${m.handle} [${m.role}${groupPart}] state=${m.state}${wsPart}${modelPart} lastRead=#${m.lastReadSeq} wakes=${m.wakeCount}/${SWARM_LIMITS.maxWakesPerMember + (m.extraWakes ?? 0)}${pausePart}`;
  });
  const spendPart =
    meta.spendCapUsd !== null
      ? `$${meta.totalSpendUsd.toFixed(2)} / $${meta.spendCapUsd.toFixed(2)}`
      : `$${meta.totalSpendUsd.toFixed(2)}`;
  const maxPosts = SWARM_LIMITS.maxPostsPerSwarm + (meta.extraPostHeadroom ?? 0);
  const maxWakes = SWARM_LIMITS.maxWakesPerSwarm + (meta.extraWakeHeadroom ?? 0);
  return [
    `Swarm ${formatSafeSwarmTitle(meta.title)} (${meta.swarmId}) — status: ${meta.status}, posts: ${meta.postCount}/${maxPosts}, wakes: ${meta.totalWakes}/${maxWakes}, spend: ${spendPart}`,
    ...lines,
  ].join("\n");
}

export function formatSwarmWakeDigest(
  meta: SwarmMeta,
  member: SwarmMember,
  posts: readonly SwarmPost[],
): string {
  const header = `[Swarm ${formatSafeSwarmTitle(meta.title)} board updates for @${member.handle}]`;
  const formatted = posts.map((p) => {
    const targets = p.to.length > 0 ? p.to.map((t) => (t.startsWith("@") ? t : `@${t}`)).join(", ") : "@all";
    return `#${p.seq} [${p.kind}] @${p.fromHandle} -> ${targets}:\n${p.body}`;
  });
  const footer =
    "Use omp-ui_swarm_post to reply on the board, or omp-ui_swarm_read if you need earlier context. Only mention members who need to act.";
  const sep = "\n\n---\n\n";
  const full = `${header}\n\n${formatted.join(sep)}\n\n${footer}`;
  if (full.length <= FLEET_WAKE_TEXT_MAX) return full;

  const firstSeq = posts[0]?.seq ?? 1;
  const truncationNote = `[Digest truncated to fit wake transport limit — call omp-ui_swarm_read(sinceSeq: ${Math.max(0, firstSeq - 1)}) for full posts.]`;
  const overhead = header.length + 2 + 2 + truncationNote.length + 2 + footer.length;
  let remaining = Math.max(0, FLEET_WAKE_TEXT_MAX - overhead);
  const kept: string[] = [];

  for (const entry of formatted) {
    const prefixLen = kept.length > 0 ? sep.length : 0;
    if (remaining <= prefixLen) break;
    const avail = remaining - prefixLen;
    if (entry.length <= avail) {
      kept.push(entry);
      remaining -= prefixLen + entry.length;
    } else if (avail > 32) {
      const suffix = "… [truncated]";
      kept.push(entry.slice(0, Math.max(0, avail - suffix.length)) + suffix);
      break;
    } else {
      break;
    }
  }

  const body = kept.length > 0 ? `${kept.join(sep)}\n\n${truncationNote}` : truncationNote;
  const bounded = `${header}\n\n${body}\n\n${footer}`;
  return bounded.length <= FLEET_WAKE_TEXT_MAX ? bounded : bounded.slice(0, FLEET_WAKE_TEXT_MAX);
}

export function formatSwarmCoordinatorKickoff(
  swarmId: string,
  title: string,
  task: string,
  roleModels?: Partial<Record<SwarmRole, ResolvedSwarmRoleModel | null>>,
  kickoffContext?: string | null,
): string {
  const configuredRoles = SWARM_ROLES.flatMap((role) => {
    const resolved = roleModels?.[role];
    return resolved ? [`${role}=${resolved.selector} (${resolved.source})`] : [];
  });
  const roleDefaultsSection =
    configuredRoles.length > 0
      ? [
          "",
          `Configured role default models: ${configuredRoles.join(", ")}. Omit \`model\` in \`add_member\` to use the configured role default.`,
        ]
      : [];
  const safeTitle = formatSafeSwarmTitle(title);
  const contextSection =
    typeof kickoffContext === "string" && kickoffContext.trim().length > 0
      ? ["", "Approved implementation brief:", kickoffContext]
      : [];
  return [
    `[omp-ui swarm mode activated — ${safeTitle} (${swarmId})]`,
    "",
    "You are now the @coordinator of an omp-ui swarm. You have three swarm host tools:",
    "- `omp-ui_swarm`: add_member, set_model, remove_member, status, models, title, close",
    "- `omp-ui_swarm_post`: post updates or requests to @handle, @group:<name>, or @all",
    "- `omp-ui_swarm_read`: read board history and roster state",
    "",
    "Coordinator playbook:",
    "1. Delegate execution; keep coordinator turns short: Decompose into clear, non-overlapping ownership boundaries. Delegate implementation edits, builds, and heavy test runs to swarm workers rather than doing them inline or bypassing the swarm with `task` subagents. Keep your own turns short (judge, route, yield); reserve coordinator local commands for read-only diff/commit inspection and worktree landing.",
    '2. Briefs are cold starts: Fresh workers have zero pre-swarm conversation history and cannot see `kickoffContext` or your session\'s `local://` artifacts. Every `brief` must state exact file/module ownership, non-goals, "done" criteria, and active peer handles. Spawn parallel independent slices by emitting multiple `add_member` calls in one turn sharing a `group`.',
    '3. Peer-to-peer handoffs (doorbell, not CC): Add named workers (`role: "worker"`, isolated git worktree by default) and, when verifying, spawn `@verifier` (`role: "verifier"`, shared checkout by default) before or alongside workers so peer mentions resolve. Instruct workers to hand off directly to the verifier (including worktree branch, commit, and path) and verifiers to route fix requests directly back to the worker; mention `@coordinator` only on final delivery or blockers.',
    "4. Board hygiene: Keep cross-agent coordination on the board via `omp-ui_swarm_post`. Cite earlier posts by sequence number (e.g. `#4`) instead of copy-pasting summaries. Use a leading `[done]` prefix on final completion posts as a readability convention (not host-parsed state).",
    '5. Yield and long-poll: End your turn after spawning workers so board mentions wake you automatically; do not keep open `todo` items that block yielding and do not write `bash`/`sleep` polling loops. If you need to wait inside a turn, call `omp-ui_swarm` with `action: "status"` and `waitMs: 30000` (it returns early on any board post or member state change).',
    '6. Caps and quota recovery: Respect swarm limits (max 8 members, 120 posts, 80 wakes, and any spend cap) and avoid broadcast `@all` churn. If a member pauses on a usage limit, call `omp-ui_swarm` with `action: "models"` (or use the alert\'s suggested fallbacks), swap with `set_model`, and re-mention that member on the board — `set_model` returns it to `waiting` without replaying withheld work.',
    '7. Inspect before landing: Never auto-merge or discard unlanded worker worktrees blindly — inspect commits/diffs first, and when done call `omp-ui_swarm` with `action: "close"` and a concise summary for the user.',
    ...roleDefaultsSection,
    "",
    "User task (posted as board #1):",
    inertBlock(task, "text"),
    ...contextSection,
  ].join("\n");
}

export function isSwarmReopenable(
  status: SwarmStatus | null | undefined,
  closeReason: SwarmCloseReason | null | undefined,
): boolean {
  return status === "closed" && (closeReason === "completed" || closeReason === "stopped");
}

export function formatSwarmReopenPrompt(meta: SwarmMeta, feedback: string): string {
  const safeTitle = formatSafeSwarmTitle(meta.title);
  return [
    `[omp-ui swarm reopened — ${safeTitle} (${meta.swarmId})]`,
    "",
    "The user reopened this swarm with follow-up feedback. Your swarm host tools (`omp-ui_swarm`, `omp-ui_swarm_post`, `omp-ui_swarm_read`) are active again.",
    "All previous workers were retired when the swarm closed; spawn fresh workers with `add_member` if additional delegated work or verification is needed, and call `omp-ui_swarm` with `action: \"close\"` and an updated summary when done.",
    "",
    "User follow-up:",
    inertBlock(feedback, "text"),
  ].join("\n");
}

export function formatSwarmMemberBriefPrompt(
  meta: SwarmMeta,
  member: SwarmMember,
  brief: string,
): string {
  const wsNote =
    member.workspace === "worktree"
      ? `You are working in an isolated git worktree on branch \`${member.worktreeBranch ?? "unknown"}\`${member.worktreePath ? ` at \`${member.worktreePath}\`` : ""}. Commit your work cleanly on this branch when ready.`
      : `You are running on the shared project checkout at \`${meta.baseCwd ?? meta.projectCwd}\`.${member.role === "verifier" ? " Treat it as read-only verification unless explicitly instructed otherwise." : ""}`;
  const handoffNote =
    member.workspace === "worktree"
      ? "Treat `@handle` mentions as a wakeup doorbell, not a CC: mention only the peer who must act next (when handing off to a verifier, include your worktree branch, commit SHA, and worktree path). Mention `@coordinator` on final delivery or blockers."
      : "Treat `@handle` mentions as a wakeup doorbell, not a CC: mention only the peer who must act next, and mention `@coordinator` on final delivery or blockers.";
  return [
    `[omp-ui swarm member — @${member.handle} (${member.role}) in ${formatSafeSwarmTitle(meta.title)}]`,
    "",
    wsNote,
    "Coordinate on the board using `omp-ui_swarm_post` and `omp-ui_swarm_read`. Board `#1` holds the original user task (call `omp-ui_swarm_read(sinceSeq: 0)` if you need broader context).",
    "Cite earlier posts by `#seq` instead of repeating summaries, and prefix final completion posts with `[done]`.",
    handoffNote,
    "",
    `Your brief (board #${member.briefPostSeq ?? 1}):`,
    "```text",
    brief,
    "```",
  ].join("\n");
}

export const SWARM_MODELS_DEFAULT_LIMIT = 25;
export const SWARM_MODELS_MAX_LIMIT = 40;
export const SWARM_PAUSE_FALLBACK_LIMIT = 5;

export type SwarmModelCandidateSource = "roster" | "role-default" | "favorite" | "catalog";

export interface SwarmModelCandidate {
  selector: string; // exact provider/id (never :level)
  provider: string;
  efforts: string[];
  sources: SwarmModelCandidateSource[];
  healthyHandles: string[];
}

export interface SwarmModelsReport {
  discovered: boolean;
  error: string | null;
  roleDefaults: Partial<Record<SwarmRole, string>>;
  rosterModels: Array<{ selector: string; handles: string[]; paused: boolean }>;
  candidates: SwarmModelCandidate[];
  unreachableProviders: string[];
  totalCatalogMatches: number;
  truncated: boolean;
}

export function modelSelectorProvider(selector: string | null | undefined): string | null {
  if (typeof selector !== "string") return null;
  const trimmed = selector.trim();
  const slash = trimmed.indexOf("/");
  if (slash <= 0) return null;
  return trimmed.slice(0, slash).toLowerCase();
}

export function collectSyncPauseFallbacks(input: {
  members: readonly SwarmMember[];
  roleModels?: Partial<Record<SwarmRole, ResolvedSwarmRoleModel | null>>;
  favorites?: readonly string[];
  pausedMember: SwarmMember;
  limit?: number;
}): string[] {
  const rawLimit =
    typeof input.limit === "number" && Number.isFinite(input.limit)
      ? input.limit
      : SWARM_PAUSE_FALLBACK_LIMIT;
  const cap = Math.max(0, Math.floor(rawLimit));
  if (cap === 0) return [];

  const pausedProvider = modelSelectorProvider(input.pausedMember.model);
  const pausedModels = new Set<string>();
  for (const m of input.members) {
    if (m.state === "paused" && typeof m.model === "string") {
      const trimmed = m.model.trim();
      if (trimmed.length > 0) pausedModels.add(trimmed);
    }
  }
  if (typeof input.pausedMember.model === "string") {
    const trimmed = input.pausedMember.model.trim();
    if (trimmed.length > 0) pausedModels.add(trimmed);
  }

  const seen = new Set<string>();
  const results: string[] = [];

  const tryAdd = (raw: string | null | undefined): void => {
    if (results.length >= cap || typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || slash >= trimmed.length - 1) return;
    const provider = trimmed.slice(0, slash).toLowerCase();
    if (pausedProvider !== null && provider === pausedProvider) return;
    if (pausedModels.has(trimmed)) return;
    if (seen.has(trimmed)) return;
    seen.add(trimmed);
    results.push(trimmed);
  };

  // 1. Healthy roster members
  for (const m of input.members) {
    if (m.state === "active" || m.state === "waiting" || m.state === "booting") {
      tryAdd(m.model);
    }
  }

  // 2. Role defaults (worker, verifier, coordinator)
  for (const role of ["worker", "verifier", "coordinator"] as const) {
    tryAdd(input.roleModels?.[role]?.model);
  }

  // 3. Favorites (strip trailing :level while preserving colon tags like :exacto / :free)
  for (const fav of input.favorites ?? []) {
    if (results.length >= cap) break;
    const parsed = parseModelRole(fav);
    if (parsed) tryAdd(parsed.model);
  }

  return results;
}

export function buildSwarmModelsReport(input: {
  catalog: ModelCatalogSnapshot;
  favorites: readonly string[];
  roleModels?: Partial<Record<SwarmRole, ResolvedSwarmRoleModel | null>>;
  members: readonly SwarmMember[];
  providerFilter?: string | null;
  excludeProvider?: string | null;
  query?: string | null;
  limit?: number;
  reachableProviders?: ReadonlyMap<string, boolean>;
}): SwarmModelsReport {
  const roleDefaults: Partial<Record<SwarmRole, string>> = {};
  const roleDefaultModelSet = new Set<string>();
  for (const role of SWARM_ROLES) {
    const resolved = input.roleModels?.[role];
    if (resolved) {
      roleDefaults[role] = resolved.selector;
      roleDefaultModelSet.add(resolved.model);
    }
  }

  const rosterMap = new Map<string, { selector: string; handles: string[]; paused: boolean }>();
  const healthyHandlesByModel = new Map<string, string[]>();
  for (const m of input.members) {
    if (m.state === "retired") continue;
    const model = typeof m.model === "string" ? m.model.trim() : "";
    if (model.length === 0) continue;
    let entry = rosterMap.get(model);
    if (!entry) {
      entry = { selector: model, handles: [], paused: false };
      rosterMap.set(model, entry);
    }
    entry.handles.push(m.handle);
    if (m.state === "paused") {
      entry.paused = true;
    } else if (m.state === "active" || m.state === "waiting" || m.state === "booting") {
      const list = healthyHandlesByModel.get(model);
      if (list) list.push(m.handle);
      else healthyHandlesByModel.set(model, [m.handle]);
    }
  }
  const rosterModels = [...rosterMap.values()];

  const unreachableProviders: string[] = [];
  const unreachableProviderSet = new Set<string>();
  if (input.reachableProviders) {
    for (const [provider, reachable] of input.reachableProviders.entries()) {
      if (reachable === false) {
        const lower = provider.toLowerCase();
        if (!unreachableProviderSet.has(lower)) {
          unreachableProviderSet.add(lower);
          unreachableProviders.push(provider);
        }
      }
    }
  }

  if (!input.catalog.discovered) {
    return {
      discovered: false,
      error: input.catalog.error,
      roleDefaults,
      rosterModels,
      candidates: [],
      unreachableProviders,
      totalCatalogMatches: 0,
      truncated: false,
    };
  }

  const catalogSelectorSet = new Set<string>();
  for (const row of input.catalog.models) {
    catalogSelectorSet.add(`${row.provider}/${row.id}`);
  }

  const favoriteRank = new Map<string, number>();
  for (let i = 0; i < input.favorites.length; i++) {
    const raw = input.favorites[i].trim();
    if (raw.length === 0) continue;
    if (catalogSelectorSet.has(raw)) {
      if (!favoriteRank.has(raw)) favoriteRank.set(raw, i);
    } else {
      const parsed = parseModelRole(raw);
      if (parsed && catalogSelectorSet.has(parsed.model) && !favoriteRank.has(parsed.model)) {
        favoriteRank.set(parsed.model, i);
      }
    }
  }

  const providerFilter =
    typeof input.providerFilter === "string" && input.providerFilter.trim().length > 0
      ? input.providerFilter.trim().toLowerCase()
      : null;
  const excludeProvider =
    typeof input.excludeProvider === "string" && input.excludeProvider.trim().length > 0
      ? input.excludeProvider.trim().toLowerCase()
      : null;
  const query =
    typeof input.query === "string" && input.query.trim().length > 0
      ? input.query.trim().toLowerCase()
      : null;

  const seenSelectors = new Set<string>();
  const ranked: Array<{
    candidate: SwarmModelCandidate;
    tier: number;
    favOrder: number;
    catalogOrder: number;
  }> = [];

  for (let idx = 0; idx < input.catalog.models.length; idx++) {
    const row = input.catalog.models[idx];
    const providerLower = row.provider.toLowerCase();
    if (unreachableProviderSet.has(providerLower)) continue;
    if (excludeProvider !== null && providerLower === excludeProvider) continue;
    if (providerFilter !== null && providerLower !== providerFilter) continue;

    const selector = `${row.provider}/${row.id}`;
    if (query !== null) {
      const matchesSelector = selector.toLowerCase().includes(query);
      const matchesName = typeof row.name === "string" && row.name.toLowerCase().includes(query);
      if (!matchesSelector && !matchesName) continue;
    }

    if (seenSelectors.has(selector)) continue;
    seenSelectors.add(selector);

    const healthyHandles = healthyHandlesByModel.get(selector) ?? [];
    const isRoleDefault = roleDefaultModelSet.has(selector);
    const favOrder = favoriteRank.get(selector);
    const isFavorite = favOrder !== undefined;

    const sources: SwarmModelCandidateSource[] = [];
    if (healthyHandles.length > 0) sources.push("roster");
    if (isRoleDefault) sources.push("role-default");
    if (isFavorite) sources.push("favorite");
    if (sources.length === 0) sources.push("catalog");

    const tier = healthyHandles.length > 0 ? 0 : isRoleDefault ? 1 : isFavorite ? 2 : 3;

    ranked.push({
      candidate: {
        selector,
        provider: row.provider,
        efforts: [...(row.thinking?.efforts ?? [])],
        sources,
        healthyHandles: [...healthyHandles],
      },
      tier,
      favOrder: favOrder ?? Number.MAX_SAFE_INTEGER,
      catalogOrder: idx,
    });
  }

  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier === 2 && a.favOrder !== b.favOrder) return a.favOrder - b.favOrder;
    return a.catalogOrder - b.catalogOrder;
  });

  const rawLimit =
    typeof input.limit === "number" && Number.isFinite(input.limit)
      ? input.limit
      : SWARM_MODELS_DEFAULT_LIMIT;
  const limit = Math.max(1, Math.min(SWARM_MODELS_MAX_LIMIT, Math.floor(rawLimit)));
  const totalCatalogMatches = ranked.length;
  const truncated = totalCatalogMatches > limit;
  const candidates = ranked.slice(0, limit).map((r) => r.candidate);

  return {
    discovered: true,
    error: input.catalog.error,
    roleDefaults,
    rosterModels,
    candidates,
    unreachableProviders,
    totalCatalogMatches,
    truncated,
  };
}

export function formatSwarmModelsReport(report: SwarmModelsReport): string {
  const lines: string[] = [];
  const disclaimer =
    "Note: catalog presence and local-endpoint reachability do not verify credentials or remaining quota. After `set_model` clears a pause into `waiting`, post a mention on the board to resume withheld work.";

  if (!report.discovered) {
    lines.push(`Model catalog unavailable (${report.error ?? "unknown error"}).`);
    const healthyRoster = report.rosterModels.filter((r) => !r.paused);
    if (healthyRoster.length > 0) {
      lines.push("Healthy roster models:");
      for (const r of healthyRoster) {
        lines.push(`- ${r.selector} (${r.handles.map((h) => `@${h}`).join(", ")})`);
      }
    }
    const roleEntries = SWARM_ROLES.flatMap((role) =>
      report.roleDefaults[role] ? [`${role}=${report.roleDefaults[role]}`] : [],
    );
    if (roleEntries.length > 0) {
      lines.push(`Role defaults: ${roleEntries.join(", ")}`);
    }
    lines.push(disclaimer);
    return lines.join("\n");
  }

  if (report.candidates.length === 0) {
    lines.push("No matching models found.");
    if (report.unreachableProviders.length > 0) {
      lines.push(`Unreachable providers excluded: ${report.unreachableProviders.join(", ")}`);
    }
    lines.push(disclaimer);
    return lines.join("\n");
  }

  for (const c of report.candidates) {
    const effortsPart = c.efforts.length > 0 ? ` [thinking: ${c.efforts.join(", ")}]` : "";
    const sourceTags: string[] = [];
    for (const src of c.sources) {
      if (src === "roster") {
        sourceTags.push(`roster: ${c.healthyHandles.map((h) => `@${h}`).join(", ")}`);
      } else if (src === "role-default") {
        sourceTags.push("role-default");
      } else if (src === "favorite") {
        sourceTags.push("favorite");
      }
    }
    const sourcesPart = sourceTags.length > 0 ? ` (${sourceTags.join("; ")})` : "";
    lines.push(`- ${c.selector}${effortsPart}${sourcesPart}`);
  }

  if (report.unreachableProviders.length > 0) {
    lines.push(`Unreachable providers excluded: ${report.unreachableProviders.join(", ")}`);
  }
  if (report.truncated) {
    lines.push(`Showing ${report.candidates.length} of ${report.totalCatalogMatches} matching models.`);
  }
  lines.push(disclaimer);
  return lines.join("\n");
}
