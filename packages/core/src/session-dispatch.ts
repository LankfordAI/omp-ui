/**
 * Session scheduling and project tools (issue #1629): pure, node-free contract
 * for `omp-ui_session_*` and `omp-ui_project_*` host tools, access gates,
 * argument parsing, dispatch request translation, and project list formatting.
 */
import {
  CONTROL_CHARS,
  FLEET_BATCH_MAX,
  FLEET_REQUIRES_MAX,
  FLEET_SEND_MAX,
  FLEET_STATUS_WAIT_MAX_MS,
  LOCAL_MACHINE_KEY,
  fleetMachineName,
  isOutsideSenderKind,
  matchesFleetRequirement,
  parseFleetRequires,
  validateFleetModel,
  validateFleetPrompt,
  validateFleetThinkingLevel,
  validateFleetTitle,
  type FleetDispatchRequest,
  type FleetHostProject,
  type FleetMachine,
  type FleetRequester,
  type FleetTargetPick,
  type FleetToolFinishArgs,
  type FleetToolSendArgs,
  type FleetToolSettleArgs,
  type FleetToolStopArgs,
} from "./fleet";
import {
  isFleetSyncBaseMode,
  sanitizeLocalPullBranchName,
  type FleetSyncBaseMode,
} from "./fleet-git-sync";

/** The seven agent-facing session scheduling host tools, in registration order. */
export const SESSION_TOOLS = [
  "omp-ui_session_dispatch",
  "omp-ui_session_status",
  "omp-ui_session_send",
  "omp-ui_session_stop",
  "omp-ui_session_finish",
  "omp-ui_session_settle",
  "omp-ui_session_pull",
] as const;
export type SessionToolName = (typeof SESSION_TOOLS)[number];

/** The two agent-facing project host tools, in registration order. */
export const PROJECT_TOOLS = [
  "omp-ui_project_list",
  "omp-ui_project_add",
] as const;
export type ProjectToolName = (typeof PROJECT_TOOLS)[number];

/**
 * The agent-facing session/project-tool capability of one session — the single
 * authority shared by the spawn gate, the project-scope guidance, and the
 * settings UI (issue #1076, #1629).
 */
export type SessionToolAccess =
  /** Registered: chats always carry the tools (#945); otherwise the setting is on and nothing withholds them (ADR-0048). */
  | "granted"
  /** Ordinary human-started session with the setting off (ADR-0048). */
  | "setting-off"
  /** Agent-dispatched or non-coordinator swarm worker: the no-recursion gate withholds the tools whatever the setting says (ADR-0061, ADR-0103). */
  | "agent-recursion"
  /** Webhook-, MCP-, or routine-started: an outside sender never gets them, whatever the setting says (ADR-0075, ADR-0080, ADR-0100). */
  | "external-sender"
  /** Untrusted-project session (#1926): withheld so an untrusted agent cannot start a trusted session. */
  | "untrusted-project";

export type ProjectToolAccess = SessionToolAccess;

/** The inputs `sessionToolAccess` / `projectToolAccess` decide from — exactly what the spawn gate reads. */
export interface SessionToolAccessInput {
  /** Resolved boolean (project/Chat override ?? global) for this group at spawn (#1740). */
  enabled: boolean;
  /** `record.fleet?.requestedBy.kind ?? null`: how this session was started; null for a human one. */
  requestedByKind: FleetRequester["kind"] | null;
  /** True for non-coordinator /swarm workers (ADR-0103): withheld as agent-recursion. */
  swarmMember?: boolean;
  /** True for untrusted-project sessions (#1926). */
  untrusted?: boolean;
}

/**
 * The authoritative session- or project-tool capability for one spawn (issue #1076, #1629, #1740).
 * An agent-dispatched session or swarm member is refused by the no-recursion gate and a
 * webhook-/MCP-/routine-started one by its outside sender, both regardless of the setting.
 * Ordinary human sessions (including Chat) follow the resolved `enabled` flag.
 */
export function sessionToolAccess(input: SessionToolAccessInput): SessionToolAccess {
  if (input.swarmMember) return "agent-recursion";
  if (input.requestedByKind === "agent") return "agent-recursion";
  if (isOutsideSenderKind(input.requestedByKind)) return "external-sender";
  if (input.untrusted) return "untrusted-project";
  return input.enabled ? "granted" : "setting-off";
}

export const projectToolAccess = sessionToolAccess;

/** True exactly when the session host tools register for this access. */
export function sessionToolsRegistered(access: SessionToolAccess): boolean {
  return access === "granted";
}

/** True exactly when the project host tools register for this access. */
export function projectToolsRegistered(access: ProjectToolAccess): boolean {
  return access === "granted";
}

/**
 * True when the 6 remote fleet host tools (`omp-ui_fleet_*`) register for this spawn (#1629).
 * Requires session tools to be granted AND at least one remote instance configured;
 * chats are exempt from the `hostToolsEnabled` toggle (just like session tools).
 */
export function fleetHostToolsRegistered(input: {
  chat: boolean;
  sessionAccess: SessionToolAccess;
  hasRemoteInstances: boolean;
  hostToolsEnabled: boolean;
}): boolean {
  if (input.sessionAccess !== "granted") return false;
  if (!input.hasRemoteInstances) return false;
  return input.chat || input.hostToolsEnabled;
}

// ── Agent tool arguments ────────────────────────────────────────────────────

export interface SessionToolDispatchArgs {
  prompt: string;
  title: string | null;
  project: string;
  machines: string[] | null;
  count: number | null;
  /** null = caller omitted workspace: "worktree" for git projects, auto-fallback to "checkout" for single-copy non-git projects. */
  workspace: "worktree" | "checkout" | null;
  /** True starts each dispatched session in read-only Plan mode (#942). */
  planMode: boolean;
  /** #956; null = the owner decides. */
  model: string | null;
  /** #956; null = the owner decides. */
  thinkingLevel: string | null;
  /** Optional capability tokens target machines must satisfy; null when omitted. */
  requires?: string[] | null;
  /** Optional local-branch sync mode before dispatching to a remote member; null when omitted. */
  syncBase?: FleetSyncBaseMode | null;
  /** Optional: allow on-demand provisioning of the project on a remote member when absent. */
  autoProvision?: boolean;
}

export type SessionToolArguments =
  | { ok: true; tool: "dispatch"; args: SessionToolDispatchArgs }
  | { ok: true; tool: "status"; selector: { batchId: string } | { dispatchId: string }; waitMs: number }
  | { ok: true; tool: "send"; args: FleetToolSendArgs }
  | { ok: true; tool: "stop"; args: FleetToolStopArgs }
  | { ok: true; tool: "finish"; args: FleetToolFinishArgs }
  | { ok: true; tool: "settle"; args: FleetToolSettleArgs }
  | { ok: true; tool: "pull"; args: { dispatchId: string; localBranch: string | null; includeDirty: boolean } }
  | { ok: false; reason: string };

export interface ProjectAddToolArgs {
  verb: "clone" | "register";
  repositoryUrl: string | null;
  path: string | null;
}

export type ProjectToolArguments =
  | { ok: true; tool: "list" }
  | { ok: true; tool: "add"; args: ProjectAddToolArgs }
  | { ok: false; reason: string };

type ObjectValue = Record<string, unknown>;

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Strict parse of one `omp-ui_session_*` tool call's arguments; a refusal is the model-facing reason. */
export function parseSessionToolArguments(name: string, raw: unknown): SessionToolArguments {
  const args = raw === undefined || raw === null ? {} : raw;
  if (typeof args !== "object" || Array.isArray(args)) return refuse("arguments must be an object");
  const a = args as ObjectValue;
  const unknownKey = (allowed: readonly string[]): string | undefined =>
    Object.keys(a).find((k) => !allowed.includes(k));

  if (name === "omp-ui_session_status") {
    const extra = unknownKey(["batchId", "dispatchId", "waitMs"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    const hasBatch = a.batchId !== undefined;
    const hasDispatch = a.dispatchId !== undefined;
    if (hasBatch === hasDispatch) return refuse("give exactly one of batchId or dispatchId");
    const value = hasBatch ? a.batchId : a.dispatchId;
    if (typeof value !== "string" || value.trim() === "") {
      return refuse(`${hasBatch ? "batchId" : "dispatchId"} must be a non-empty string`);
    }
    let waitMs = 0;
    if (a.waitMs !== undefined) {
      if (typeof a.waitMs !== "number" || !Number.isInteger(a.waitMs) || a.waitMs < 0 || a.waitMs > FLEET_STATUS_WAIT_MAX_MS) {
        return refuse(`waitMs must be a whole number from 0 to ${FLEET_STATUS_WAIT_MAX_MS}`);
      }
      waitMs = a.waitMs;
    }
    return { ok: true, tool: "status", selector: hasBatch ? { batchId: value.trim() } : { dispatchId: value.trim() }, waitMs };
  }

  if (name === "omp-ui_session_send") {
    const extra = unknownKey(["dispatchId", "message", "mode"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "") return refuse("dispatchId must be a non-empty string");
    if (typeof a.message !== "string" || a.message.trim() === "") return refuse("message must not be blank");
    if (a.message.length > FLEET_SEND_MAX) return refuse(`message exceeds ${FLEET_SEND_MAX} characters`);
    if (a.mode !== undefined && a.mode !== "queue" && a.mode !== "steer") return refuse("mode must be queue or steer");
    return {
      ok: true,
      tool: "send",
      args: { dispatchId: a.dispatchId.trim(), message: a.message, mode: a.mode === "steer" ? "steer" : "queue" },
    };
  }

  if (name === "omp-ui_session_finish") {
    const extra = unknownKey(["dispatchId", "landedOn"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "") return refuse("dispatchId must be a non-empty string");
    let landedOn: string | undefined;
    if (a.landedOn !== undefined) {
      if (typeof a.landedOn !== "string" || a.landedOn.trim() === "") return refuse("landedOn must be a non-empty branch name");
      landedOn = a.landedOn.trim();
    }
    // #1013: no own `landedOn` key when unset, so older owners keep decoding.
    return { ok: true, tool: "finish", args: { dispatchId: a.dispatchId.trim(), ...(landedOn === undefined ? {} : { landedOn }) } };
  }

  if (name === "omp-ui_session_stop" || name === "omp-ui_session_settle") {
    const extra = unknownKey(["dispatchId"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "") {
      return refuse("dispatchId must be a non-empty string");
    }
    return { ok: true, tool: name === "omp-ui_session_stop" ? "stop" : "settle", args: { dispatchId: a.dispatchId.trim() } };
  }

  if (name === "omp-ui_session_pull") {
    const extra = unknownKey(["dispatchId", "localBranch", "includeDirty"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "") {
      return refuse("dispatchId must be a non-empty string");
    }
    let localBranch: string | null = null;
    if (a.localBranch !== undefined) {
      if (typeof a.localBranch !== "string" || a.localBranch.trim() === "") {
        return refuse("localBranch must be a non-empty branch name");
      }
      const sanitized = sanitizeLocalPullBranchName(a.localBranch);
      if (sanitized === null) {
        return refuse("localBranch must be a valid git branch name");
      }
      localBranch = sanitized;
    }
    if (a.includeDirty !== undefined && typeof a.includeDirty !== "boolean") {
      return refuse("includeDirty must be true or false");
    }
    return {
      ok: true,
      tool: "pull",
      args: {
        dispatchId: a.dispatchId.trim(),
        localBranch,
        includeDirty: a.includeDirty === true,
      },
    };
  }

  if (name !== "omp-ui_session_dispatch") return refuse(`unknown host tool "${name}"`);
  const extra = unknownKey([
    "prompt",
    "title",
    "project",
    "machines",
    "count",
    "workspace",
    "planMode",
    "model",
    "thinkingLevel",
    "requires",
    "syncBase",
    "autoProvision",
  ]);
  if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
  let prompt: string;
  let title: string | null = null;
  let model: string | null = null;
  let thinkingLevel: string | null = null;
  try {
    prompt = validateFleetPrompt(a.prompt);
    if (a.title !== undefined) {
      if (typeof a.title !== "string") return refuse("title must be a string");
      title = a.title.trim() === "" ? null : validateFleetTitle(a.title);
    }
    if (a.model !== undefined) model = validateFleetModel(a.model);
    if (a.thinkingLevel !== undefined) thinkingLevel = validateFleetThinkingLevel(a.thinkingLevel);
  } catch (error) {
    return refuse((error as Error).message);
  }
  if (typeof a.project !== "string" || a.project.trim() === "") return refuse("project must be a non-empty string");
  let machines: string[] | null = null;
  if (a.machines !== undefined) {
    if (!Array.isArray(a.machines) || a.machines.length < 1 || a.machines.length > FLEET_BATCH_MAX) {
      return refuse(`machines must list 1 to ${FLEET_BATCH_MAX} machine names`);
    }
    if (a.machines.some((m) => typeof m !== "string" || m.trim() === "")) return refuse("machines must be non-empty names");
    machines = (a.machines as string[]).map((m) => m.trim());
  }
  let count: number | null = null;
  if (a.count !== undefined) {
    if (typeof a.count !== "number" || !Number.isInteger(a.count) || a.count < 1 || a.count > FLEET_BATCH_MAX) {
      return refuse(`count must be a whole number from 1 to ${FLEET_BATCH_MAX}`);
    }
    count = a.count;
  }
  if (machines !== null && count !== null) return refuse("give either machines or count, not both");
  if (a.workspace !== undefined && a.workspace !== "worktree" && a.workspace !== "checkout") {
    return refuse("workspace must be worktree or checkout");
  }
  if (a.planMode !== undefined && typeof a.planMode !== "boolean") return refuse("planMode must be true or false");
  let requires: string[] | null = null;
  if (a.requires !== undefined) {
    if (!Array.isArray(a.requires) || a.requires.length > FLEET_REQUIRES_MAX) {
      return refuse(`requires must list up to ${FLEET_REQUIRES_MAX} capability tokens`);
    }
    for (const rawReq of a.requires) {
      if (typeof rawReq !== "string") return refuse("requires entries must be non-empty strings");
      const trimmed = rawReq.trim();
      if (trimmed === "" || trimmed.length > 64 || CONTROL_CHARS.test(trimmed)) {
        return refuse("requires entries must be valid capability tokens");
      }
    }
    const parsedReqs = parseFleetRequires(a.requires);
    requires = parsedReqs.length > 0 ? parsedReqs : null;
  }
  let syncBase: FleetSyncBaseMode | null = null;
  if (a.syncBase !== undefined) {
    if (!isFleetSyncBaseMode(a.syncBase)) {
      return refuse("syncBase must be none, commit, or commit-and-wip");
    }
    syncBase = a.syncBase;
  }
  if (a.autoProvision !== undefined && typeof a.autoProvision !== "boolean") {
    return refuse("autoProvision must be true or false");
  }
  const autoProvision = a.autoProvision === true;
  return {
    ok: true,
    tool: "dispatch",
    args: {
      prompt,
      title,
      project: a.project.trim(),
      machines,
      count,
      workspace: a.workspace === undefined ? null : (a.workspace as "worktree" | "checkout"),
      planMode: a.planMode === true,
      model,
      thinkingLevel,
      requires,
      ...(syncBase === null ? {} : { syncBase }),
      ...(autoProvision ? { autoProvision: true } : {}),
    },
  };
}

/** Strict parse of one `omp-ui_project_*` tool call's arguments; a refusal is the model-facing reason. */
export function parseProjectToolArguments(name: string, raw: unknown): ProjectToolArguments {
  const args = raw === undefined || raw === null ? {} : raw;
  if (typeof args !== "object" || Array.isArray(args)) return refuse("arguments must be an object");
  const a = args as ObjectValue;
  const unknownKey = (allowed: readonly string[]): string | undefined =>
    Object.keys(a).find((k) => !allowed.includes(k));

  if (name === "omp-ui_project_list") {
    const extra = unknownKey([]);
    return extra === undefined ? { ok: true, tool: "list" } : refuse(`unknown argument "${extra}"`);
  }

  if (name === "omp-ui_project_add") {
    const extra = unknownKey(["verb", "repositoryUrl", "path"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (a.verb !== "clone" && a.verb !== "register") return refuse("verb must be clone or register");
    const hasUrl = a.repositoryUrl !== undefined;
    const hasPath = a.path !== undefined;
    if (hasUrl === hasPath) return refuse("give exactly one of repositoryUrl or path, matching the verb");
    if (a.verb === "clone") {
      if (!hasUrl) return refuse("clone needs repositoryUrl");
      if (typeof a.repositoryUrl !== "string" || a.repositoryUrl.trim() === "") {
        return refuse("repositoryUrl must be a non-empty string");
      }
      return { ok: true, tool: "add", args: { verb: "clone", repositoryUrl: a.repositoryUrl.trim(), path: null } };
    }
    if (!hasPath) return refuse("register needs path");
    if (typeof a.path !== "string" || a.path === "") return refuse("path must be a non-empty string");
    return { ok: true, tool: "add", args: { verb: "register", repositoryUrl: null, path: a.path } };
  }

  return refuse(`unknown host tool "${name}"`);
}

const THIS_COMPUTER = "this computer";

/**
 * Translate `omp-ui_session_dispatch` arguments into a dispatch request against
 * the current machines. `project` is an absolute path registered on this app,
 * or a repository key; `machines` are nicknames or "this computer".
 * With no machines and one copy, this computer takes the session when it is
 * ready, not Manual only, and holds the project with a ready model provider
 * (#943); otherwise the request falls back to automatic placement.
 */
export function sessionToolDispatchRequest(
  args: SessionToolDispatchArgs,
  machines: readonly FleetMachine[],
): { ok: true; request: FleetDispatchRequest } | { ok: false; reason: string } {
  const ready = machines.filter((m) => m.status === "ready" && m.report !== null);
  const local = ready.find((m) => m.key === LOCAL_MACHINE_KEY);
  let reference: FleetTargetPick;
  let referenceProject: FleetHostProject;
  let repositoryKey: string | null;
  // This computer's checkout of the project, for the #943 default.
  let localProject: FleetHostProject | undefined;
  const byPath = args.project.startsWith("/") || args.project.startsWith("\\\\") || /^[A-Za-z]:[\\/]/.test(args.project);
  if (byPath) {
    const project = local?.report?.projects.find((p) => p.path === args.project);
    if (project === undefined) return refuse(`"${args.project}" is not a project registered on this computer`);
    reference = { machineKey: LOCAL_MACHINE_KEY, projectCwd: project.path };
    referenceProject = project;
    repositoryKey = project.repositoryKey;
    localProject = project;
  } else {
    repositoryKey = args.project.toLowerCase();
    const holder = ready.find((m) => m.report!.projects.some((p) => p.repositoryKey === repositoryKey));
    const project = holder?.report!.projects.find((p) => p.repositoryKey === repositoryKey);
    if (holder === undefined || project === undefined) {
      return refuse(`no ready fleet machine has a project with repository key "${args.project}"`);
    }
    reference = { machineKey: holder.key, projectCwd: project.path };
    referenceProject = project;
    localProject = local?.report?.projects.find((p) => p.repositoryKey === repositoryKey && p.providerReady);
  }
  const normalizedRequires = args.requires && args.requires.length > 0 ? parseFleetRequires(args.requires) : [];
  const common = {
    prompt: args.prompt,
    title: args.title,
    planMode: args.planMode,
    ...(args.model === null ? {} : { model: args.model }),
    ...(args.thinkingLevel === null ? {} : { thinkingLevel: args.thinkingLevel }),
    ...(normalizedRequires.length === 0 ? {} : { requires: normalizedRequires }),
    ...(args.syncBase === undefined || args.syncBase === null ? {} : { syncBase: args.syncBase }),
    ...(args.autoProvision === true ? { autoProvision: true } : {}),
  } as const;
  const nonGitMultiCopyRefusal = `"${args.project}" is not a git repository, so it cannot run multiple copies in parallel worktrees`;
  if (args.machines === null) {
    const count = args.count ?? 1;
    const localMatchesRequires =
      normalizedRequires.length === 0 ||
      normalizedRequires.every((token) => matchesFleetRequirement(local?.report?.capabilities, token));
    if (
      count === 1 &&
      local !== undefined &&
      local.preference !== "manual" &&
      localProject?.providerReady === true &&
      localMatchesRequires
    ) {
      const workspace: "worktree" | "checkout" =
        args.workspace ?? (localProject.isGitRepo === false ? "checkout" : "worktree");
      return {
        ok: true,
        request: {
          ...common,
          workspace,
          targets: { kind: "explicit", picks: [{ machineKey: LOCAL_MACHINE_KEY, projectCwd: localProject.path }] },
        },
      };
    }
    if (args.workspace === null && count > 1 && referenceProject.isGitRepo === false) {
      return refuse(nonGitMultiCopyRefusal);
    }
    const workspace: "worktree" | "checkout" =
      args.workspace ?? (count === 1 && referenceProject.isGitRepo === false ? "checkout" : "worktree");
    return { ok: true, request: { ...common, workspace, targets: { kind: "auto", reference, count } } };
  }
  const picks: FleetTargetPick[] = [];
  const pickedProjects: FleetHostProject[] = [];
  for (const name of args.machines) {
    const wanted = name.toLowerCase();
    const machine =
      wanted === THIS_COMPUTER
        ? machines.find((m) => m.key === LOCAL_MACHINE_KEY)
        : machines.find((m) => m.nickname !== null && m.nickname.toLowerCase() === wanted);
    if (machine === undefined) return refuse(`no fleet machine is named "${name}"`);
    if (machine.status !== "ready" || machine.report === null) {
      return refuse(`${fleetMachineName(machine)} is not ready (${machine.status}${machine.error ? `: ${machine.error}` : ""})`);
    }
    if (byPath && machine.key === LOCAL_MACHINE_KEY) {
      picks.push({ machineKey: machine.key, projectCwd: reference.projectCwd });
      pickedProjects.push(referenceProject);
      continue;
    }
    const project =
      repositoryKey !== null
        ? machine.report.projects.find((p) => p.repositoryKey === repositoryKey)
        : undefined;
    if (project !== undefined) {
      picks.push({ machineKey: machine.key, projectCwd: project.path });
      pickedProjects.push(project);
      continue;
    }
    if (machine.key !== LOCAL_MACHINE_KEY && localProject !== undefined && localProject.isGitRepo !== false) {
      picks.push({ machineKey: machine.key, projectCwd: localProject.path });
      pickedProjects.push(localProject);
      continue;
    }
    if (repositoryKey === null) {
      return refuse(`"${args.project}" has no repository key, so only this computer can run it`);
    }
    return refuse(`${fleetMachineName(machine)} has no project for ${repositoryKey}`);
  }
  const seen = new Set<string>();
  let hasDuplicatePick = false;
  for (const p of picks) {
    const key = `${p.machineKey}\0${p.projectCwd}`;
    if (seen.has(key)) {
      hasDuplicatePick = true;
      break;
    }
    seen.add(key);
  }
  if (args.workspace === null && hasDuplicatePick && pickedProjects.some((p) => p.isGitRepo === false)) {
    return refuse(nonGitMultiCopyRefusal);
  }
  const workspace: "worktree" | "checkout" =
    args.workspace ??
    (!hasDuplicatePick && pickedProjects.length > 0 && pickedProjects.every((p) => p.isGitRepo === false)
      ? "checkout"
      : "worktree");
  return { ok: true, request: { ...common, workspace, targets: { kind: "explicit", picks } } };
}

/**
 * The `omp-ui_project_list` answer (#1629): projects registered on this computer
 * (ready first, then unready, preserving relative order within each group),
 * followed by repository keys available on ready remote fleet machines.
 */
export function formatProjectList(machines: readonly FleetMachine[]): string {
  const local = machines.find((m) => m.key === LOCAL_MACHINE_KEY);
  const localProjects = local?.report?.projects ?? [];
  const lines: string[] = [];

  if (localProjects.length === 0) {
    lines.push("No projects registered on this computer.");
  } else {
    lines.push("Projects on this computer:");
    const readyProjects = localProjects.filter((p) => p.providerReady);
    const unreadyProjects = localProjects.filter((p) => !p.providerReady);
    for (const p of [...readyProjects, ...unreadyProjects]) {
      const tag = p.repositoryKey ?? (p.isGitRepo === false ? "not a git repo" : "no repository key");
      lines.push(`- ${p.path} (${tag}${p.providerReady ? "" : "; provider not ready"})`);
    }
  }

  const remoteByKey = new Map<string, string[]>();
  for (const m of machines) {
    if (m.key === LOCAL_MACHINE_KEY || m.status !== "ready" || m.report === null) continue;
    const nick = fleetMachineName(m);
    for (const p of m.report.projects) {
      if (!p.providerReady || p.repositoryKey === null) continue;
      let list = remoteByKey.get(p.repositoryKey);
      if (list === undefined) {
        list = [];
        remoteByKey.set(p.repositoryKey, list);
      }
      if (!list.includes(nick)) list.push(nick);
    }
  }

  if (remoteByKey.size > 0) {
    lines.push("");
    lines.push("Available on fleet machines:");
    for (const [key, nicks] of remoteByKey) {
      lines.push(`- ${key} (${nicks.join(", ")})`);
    }
  }

  return lines.join("\n");
}
