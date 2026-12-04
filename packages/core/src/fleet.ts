/**
 * Fleet dispatch (issue #899, ADR-0061): the shared, pure half. Types, limits,
 * placement weights, and the validators every side of a dispatch agrees on.
 * Zero `node:` imports — the renderer imports this module through the
 * `@omp-ui/core/fleet` subpath; the host sampler and the staged prompt live in
 * fleet-host.ts.
 */
import { APP_PACKAGE_FORMATS, type AppPackageFormat } from "./update-types";
import { compareVersions } from "./semver";
import { PROVIDER_ENV_NAMES } from "./provider-catalog";
import { parseModelRole } from "./model-role";
import type { CatalogModelOption, ModelCatalogSnapshot, SessionSummary, WorktreeBranchRemoval, WorktreeReleaseResult } from "./types";
import { isSessionRoutine, type SessionRoutine } from "./routine";

export const LOCAL_MACHINE_KEY = "local";
export type PlacementPreference = "prefer" | "normal" | "less" | "manual";
export const PLACEMENT_PREFERENCES: readonly PlacementPreference[] = ["prefer", "normal", "less", "manual"];
export const PLACEMENT_WEIGHT: Record<PlacementPreference, number> = {
  prefer: 100,
  normal: 50,
  less: 25,
  manual: 0,
};
export const FLEET_TITLE_MAX = 200; // code points, after trim
export const FLEET_PROMPT_MAX = 200_000; // UTF-16 units
export const FLEET_LABEL_MAX = 64;
export const FLEET_BATCH_MAX = 8; // targets per request
export const FLEET_REPORT_MAX_AGE_MS = 15_000;
export const FLEET_REPORT_MAX_SKEW_MS = 5_000;
/** The derived title (no explicit one given) keeps this many code points of the prompt's first line. */
export const FLEET_DERIVED_TITLE_MAX = 80;
const FLEET_ID_MAX = 128;

// Bounded-execution limits (issue #901, ADR-0062). Owner caps sit below the
// manager's 45 s agent bound, which sits below the 60 s host-answer watchdog.
export const FLEET_EXEC_OUTPUT_MAX = 65_536; // bytes per stream
export const FLEET_EXEC_TIMEOUT_MS = 30_000; // owner cap; caller may only shorten
export const FLEET_EXEC_TIMEOUT_MIN_MS = 100;
export const FLEET_COMMAND_MAX = 8_000; // UTF-16 units, single command string
export const FLEET_CLONE_TIMEOUT_MS = 45_000; // fits the 60 s host-answer watchdog
/** Owner cap for one detached exec (issue #905); the caller may only shorten it. */
export const FLEET_DETACHED_EXEC_TIMEOUT_MS = 30 * 60_000;
/** Bytes per stream a poll shows while the process still runs. */
export const FLEET_EXEC_POLL_TAIL = 4_096;
/** Longest a poll waits for the process to finish; inside the 45 s member-call bound. */
export const FLEET_EXEC_POLL_WAIT_MAX_MS = 25_000;
/** Longest omp-ui_fleet_status waits; inside the 60 s host-answer watchdog with the 5 s summary race. */
export const FLEET_STATUS_WAIT_MAX_MS = 45_000;
/** Running detached execs per member, across all dispatchers. */
export const FLEET_DETACHED_EXECS_RUNNING_MAX = 4;
/** Finished detached execs a member keeps for polling; the oldest finished one is evicted first. */
export const FLEET_DETACHED_EXECS_RETAINED = 32;
/** The SSH port the dispatcher probes for each member's reachability (issue #904). */
export const FLEET_SSH_PORT = 22;
/** Fleet terminals one member keeps open at once, across all dispatchers (issue #991). */
export const FLEET_TERMINALS_MAX = 8;
/** How long a member keeps a fleet terminal without a renewal from its dispatcher (issue #991). */
export const FLEET_TERMINAL_LEASE_MS = 45_000;
/** How often the dispatcher renews its open fleet terminals; well inside the lease. */
export const FLEET_TERMINAL_RENEW_MS = 10_000;
/** Largest terminal side a fleet terminal accepts, in cells. */
export const FLEET_TERMINAL_CELLS_MAX = 1_000;
/**
 * The member's own terminal events (issue #991). They fan out to every client
 * of the member like console-shell bytes do; a dispatcher converts only the
 * ids it opened into its local `fleet:terminalData`, so neither name is ever
 * relayed onward and a mutual join cannot loop.
 */
export const FLEET_MEMBER_TERMINAL_DATA = "fleet:memberTerminalData";
export const FLEET_MEMBER_TERMINAL_EXIT = "fleet:memberTerminalExit";

/** C0 and C1 control characters; names, titles, and labels refuse them. */
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** The eleven agent-facing host tools (§6, issues #901, #905, #959, #978, #1400), in registration order. */
export const FLEET_TOOLS = [
  "omp-ui_fleet_machines",
  "omp-ui_fleet_dispatch",
  "omp-ui_fleet_status",
  "omp-ui_fleet_exec",
  "omp-ui_fleet_project",
  "omp-ui_fleet_exec_poll",
  "omp-ui_fleet_update",
  "omp-ui_fleet_send",
  "omp-ui_fleet_stop",
  "omp-ui_fleet_finish",
  "omp-ui_fleet_settle",
  "omp-ui_fleet_grant_raise",
] as const;
export type FleetToolName = (typeof FLEET_TOOLS)[number];

// ── Grant ladder (issue #901, ADR-0062 as amended) ──────────────────────────

/**
 * Cumulative access rungs, lowest first. Enforcement lives on the node.
 * `terminal` (issue #991) sits above Full control: an interactive login shell
 * outranks one bounded command, so granting Full control never opens one.
 */
export const FLEET_RUNGS = ["observe", "dispatch", "manage", "full", "terminal"] as const;
export type FleetRung = (typeof FLEET_RUNGS)[number];

/**
 * The rungs an agent may ask a joined member for through the grant raise card
 * (#1393) — the same set the Settings ceremony offers. Lowering a rung or
 * resetting to the join default stays an owner action.
 */
export const FLEET_RAISE_RUNGS = ["manage", "full", "terminal"] as const;
export type FleetRaiseRung = (typeof FLEET_RAISE_RUNGS)[number];

/**
 * The exact refusal a member gives when a dispatcher id is bound to a
 * different credential (issue #1398). Single source: fleet-server and host-lite
 * return it verbatim and the manager's grant ceremony matches it to offer the
 * recovery path instead of a doomed retry. Changing the wording here changes
 * what both members say and what the ceremony looks for.
 */
export const FLEET_BINDING_REFUSAL =
  "that dispatcher id is bound to a different credential; re-grant it in Fleet access on this machine";

/** 1..5 ladder depth; compare rungs through ranks. */
export function fleetRungRank(r: FleetRung): 1 | 2 | 3 | 4 | 5 {
  return (FLEET_RUNGS.indexOf(r) + 1) as 1 | 2 | 3 | 4 | 5;
}

export function fleetRungAtLeast(held: FleetRung, need: FleetRung): boolean {
  return fleetRungRank(held) >= fleetRungRank(need);
}

/** min(grant ?? "dispatch", ceiling) — the amendment's cumulative default. */
export function fleetEffectiveRung(grant: FleetGrantRecord | undefined, ceiling: FleetRung): FleetRung {
  const held = grant?.rung ?? "dispatch";
  return fleetRungRank(held) <= fleetRungRank(ceiling) ? held : ceiling;
}

/**
 * One dispatcher's grant on this node, keyed by its CLAIMED instanceId. A
 * record without `rung` is the lazy first-sight entry: it names the
 * dispatcher for the Fleet-access UI while leaving the default rung in force.
 * `credentialDigest` — sha256 hex of the high-entropy transport credential
 * (`remoteToken` or `passwordSessionCredential(hash)`, never a raw password)
 * first presented with this id — binds the id to that credential: a later
 * request or raise claiming the id under a different credential is refused.
 * Stripped before any state broadcast; absent on legacy rows (backfilled on
 * next raise).
 */
export interface FleetGrantRecord {
  rung?: FleetRung;
  label: string;
  updatedAt: string;
  credentialDigest?: string;
}

/** Prototype-polluting or Object.prototype property names refused as fleet ids. */
export function isUnsafeFleetId(key: string): boolean {
  return (
    key === "__proto__" ||
    key === "constructor" ||
    key === "prototype" ||
    key in Object.prototype
  );
}

/** Safe own-property lookup into a plain `fleetGrants` map. */
export function fleetGrantOf(
  grants: Readonly<Record<string, FleetGrantRecord>>,
  dispatcherId: string,
): FleetGrantRecord | undefined {
  return Object.hasOwn(grants, dispatcherId) ? grants[dispatcherId] : undefined;
}

/** Strips `credentialDigest` before broadcasting `fleetGrants` to renderers or remote peers. */
export function redactFleetGrants(
  grants: Readonly<Record<string, FleetGrantRecord>>,
): Record<string, FleetGrantRecord> {
  const out: Record<string, FleetGrantRecord> = {};
  for (const [id, grant] of Object.entries(grants)) {
    if (isUnsafeFleetId(id)) continue;
    out[id] = {
      ...(grant.rung === undefined ? {} : { rung: grant.rung }),
      label: grant.label,
      updatedAt: grant.updatedAt,
    };
  }
  return out;
}

/** Registry-safe grant map: keys are ids (≤ 128 chars), values shape-checked; anything else drops the entry. */
export function parseFleetGrants(value: unknown): Record<string, FleetGrantRecord> {
  const out: Record<string, FleetGrantRecord> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, raw] of Object.entries(value as ObjectValue)) {
    if (key === "" || key.length > FLEET_ID_MAX || CONTROL_CHARS.test(key) || isUnsafeFleetId(key)) continue;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const g = raw as ObjectValue;
    if (Object.keys(g).some((k) => !["rung", "label", "updatedAt", "credentialDigest"].includes(k))) continue;
    if (g.rung !== undefined && !FLEET_RUNGS.includes(g.rung as FleetRung)) continue;
    if (typeof g.label !== "string" || CONTROL_CHARS.test(g.label)) continue;
    if (typeof g.updatedAt !== "string" || g.updatedAt === "") continue;
    if (
      g.credentialDigest !== undefined &&
      (typeof g.credentialDigest !== "string" || !/^[0-9a-f]{64}$/.test(g.credentialDigest))
    ) {
      continue;
    }
    out[key] = {
      ...(g.rung === undefined ? {} : { rung: g.rung as FleetRung }),
      label: [...g.label].slice(0, FLEET_LABEL_MAX).join(""),
      updatedAt: g.updatedAt,
      ...(g.credentialDigest === undefined ? {} : { credentialDigest: g.credentialDigest }),
    };
  }
  return out;
}

export interface FleetRequester {
  /** The dispatching app's registry instanceId. */
  instanceId: string;
  /** `os.hostname()`, truncated to FLEET_LABEL_MAX. */
  label: string;
  /**
   * "webhook": a Webhook delivery on this app (issue #997, ADR-0075); "mcp": an
   * MCP client of this app's MCP endpoint (issue #996, ADR-0080); "routine": a
   * scheduled Routine run on this host (issue #1244, ADR-0100). None gets fleet tools.
   */
  kind: "user" | "agent" | "webhook" | "mcp" | "routine";
  /** The agent's tab on the dispatcher, or the MCP client id; null for user, webhook, or routine dispatches. */
  sourceTabId: string | null;
}

/**
 * Single shared predicate for outside-sender requester kinds (ADR-0100, #1254):
 * webhooks, MCP clients, and routines are all excluded from fleet tools
 * (`"external-sender"`) and host-mutating agent tools (device, theme, issues).
 */
export function isOutsideSenderKind(
  kind: FleetRequester["kind"] | null | undefined,
): boolean {
  return kind === "webhook" || kind === "mcp" || kind === "routine";
}

/**
 * The agent-facing fleet-tool capability of one session — the single
 * authoritative rule (issue #1076), so no surface re-derives its own boolean.
 * `session-manager`'s spawn gate registers the fleet host tools exactly when
 * this is `"granted"`, and the foreign-`omp` launch notice (issues #1022,
 * #1076) tailors its advice to WHY a session does or does not carry them.
 */
export type FleetToolAccess =
  /** Registered: chats always carry the tools (#945); otherwise the setting is on and nothing withholds them (ADR-0048). */
  | "granted"
  /** Ordinary human-started session with the setting off (ADR-0048): turning on Settings → Remote instances helps here. */
  | "setting-off"
  /** Agent-dispatched: the no-recursion gate withholds the tools whatever the setting says (ADR-0061). */
  | "agent-recursion"
  /** Webhook-, MCP-, or routine-started: an outside sender never gets them, whatever the setting says (ADR-0075, ADR-0080, ADR-0100). */
  | "external-sender";

/** The inputs `fleetToolAccess` decides from — exactly what the spawn gate reads. */
export interface FleetToolAccessInput {
  /** True for a Chat record: a chat always carries the fleet tools (#945). */
  chat: boolean;
  /** The `fleetAgentDispatch` setting as read at this spawn (ADR-0048). */
  agentDispatchEnabled: boolean;
  /** `record.fleet?.requestedBy.kind ?? null`: how this session was started; null for a human one. */
  requestedByKind: FleetRequester["kind"] | null;
  /** True for non-coordinator /swarm workers (ADR-0103): withheld as agent-recursion. */
  swarmMember?: boolean;
}

/**
 * The authoritative fleet-tool capability for one spawn (issue #1076). A chat
 * is granted before provenance is consulted — a chat is never dispatched
 * (#945). Otherwise an agent-dispatched session is refused by the no-recursion
 * gate and a webhook-/MCP-started one by its outside sender, both regardless
 * of the setting: those are deliberate refusals, not a switch to flip. Only
 * an ordinary human session follows the setting.
 */
export function fleetToolAccess(input: FleetToolAccessInput): FleetToolAccess {
  if (input.chat) return "granted";
  if (input.swarmMember) return "agent-recursion";
  if (input.requestedByKind === "agent") return "agent-recursion";
  if (isOutsideSenderKind(input.requestedByKind)) return "external-sender";
  return input.agentDispatchEnabled ? "granted" : "setting-off";
}

/** True exactly when the fleet host tools register for this access. */
export function fleetToolsRegistered(access: FleetToolAccess): boolean {
  return access === "granted";
}

/** Rides NewRpcSpawnRequest.fleet; validated by parseFleetSpawnSpec. */
export interface FleetSpawnSpec {
  dispatchId: string;
  /** Null for a single-target dispatch. */
  batchId: string | null;
  title: string;
  prompt: string;
  requestedBy: FleetRequester;
  /** #956: the main model the dispatcher asked for; absent = the owner decides. */
  model?: string;
  /** #1329: the dispatching session's active model; preferred when `model` is absent, falling back if unrunnable. */
  preferredModel?: string;
  /** #956: the main thinking level the dispatcher asked for; absent = the owner decides. */
  thinkingLevel?: string;
  routine?: SessionRoutine;
}

/** Persisted on OwnedSessionRecord.fleet (no prompt: it is staged on disk). */
export interface FleetProvenance {
  dispatchId: string;
  batchId: string | null;
  /** ISO, stamped by the owner at accept time. */
  dispatchedAt: string;
  requestedBy: FleetRequester;
}

export interface FleetHostProject {
  path: string;
  name: string;
  /** `host/owner/repo`, lowercased; null when the checkout has no web remote. */
  repositoryKey: string | null;
  /** `git rev-parse HEAD` of the project checkout; null when unknown. */
  headCommit: string | null;
  /** True when git reports this project sits inside a git work tree; false when it is not a git repo; undefined when an older peer omitted it or the probe failed. */
  isGitRepo?: boolean;
  /** The spawn provider gate for this path. */
  providerReady: boolean;
  /** Owner-resolved spawn advisor default. */
  advisor: boolean;
  advisorModel: string | null;
}

export interface FleetHostOs {
  /** Human name: os-release PRETTY_NAME, "macOS", "Windows 11 Pro", ... */
  name: string;
  /** VERSION_ID / sw_vers productVersion / os.release(); null when unknown. */
  version: string | null;
}

export interface FleetPackageManager {
  /** Fixed table name: dnf, yum, apt, zypper, pacman, apk, brew, flatpak, snap, port, winget, choco, scoop. */
  name: string;
  /** Absolute path of the binary found. */
  path: string;
  /** True when found on the PATH fleet exec children inherit; false when found only at a known install location. */
  onPath: boolean;
}

export interface FleetHostReport {
  instanceId: string;
  label: string;
  version: string;
  platform: string;
  arch: string;
  cpuCount: number;
  /** 0..1 over the sample window; null when unknown. */
  cpuUtilization: number | null;
  totalMemoryBytes: number;
  availableMemoryBytes: number;
  liveSessions: number;
  runningTurns: number;
  /** Owner clock; never used for freshness. */
  sampledAt: number;
  projects: FleetHostProject[];
  /** The member's login user (`os.userInfo().username`); null when unknown or the member predates #904. */
  user: string | null;
  /** The member's declared fleetProjectRoots; null when the member predates #904. */
  projectRoots: string[] | null;
  /** The member's OS (issue #905); null when the member predates #905. */
  os: FleetHostOs | null;
  /** Package managers found on the member, in table order (issue #905); null when the member predates #905. */
  packageManagers: FleetPackageManager[] | null;
  /** The member's managed omp binary version (fleet remote version update);
   *  null when unknown or the member predates the feature. */
  ompVersion: string | null;
  /** The resolved omp binary path the member spawns from; null when none. */
  ompPath: string | null;
  /** True when OMP_UI_OMP_PATH pins the member's omp away from the managed copy. */
  ompPinned: boolean;
  /** True when ompVersion sits below MIN_SUPPORTED_OMP (the harness floor, #849). */
  ompBelowMinimum: boolean;
  /** How the member's own omp-ui install updates; null when the member predates the feature. */
  packageFormat: AppPackageFormat | null;
  /** The newest omp-ui release the member's own background check saw; null when none. */
  appLatestVersion: string | null;
  /** True when the member has verified and staged an omp-ui update, pending its quit. */
  appUpdateStaged: boolean;
  /** The member's favorite models (`provider/id`, star order): what an agent
   *  dispatch with no model tries first (#956); null when the member predates #956. */
  modelFavorites: string[] | null;
}

const FLEET_OS_NAME_MAX = 128;
const FLEET_OS_VERSION_MAX = 64;
const FLEET_PACKAGE_MANAGERS_MAX = 16;

/** "Fedora Linux 44 (Workstation Edition)"; appends version only when name does not already contain it. */
export function fleetOsLabel(os: FleetHostOs): string {
  return os.version === null || os.version === "" || os.name.includes(os.version) ? os.name : `${os.name} ${os.version}`;
}

/** Normalizer for a remote report's `os`: shape-checked or null (name 1..128 chars, version ≤ 64, no control chars). */
export function parseFleetHostOs(value: unknown): FleetHostOs | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as ObjectValue;
  if (typeof o.name !== "string" || o.name.trim() === "" || o.name.length > FLEET_OS_NAME_MAX || CONTROL_CHARS.test(o.name)) {
    return null;
  }
  if (o.version === null) return { name: o.name, version: null };
  if (typeof o.version !== "string" || o.version.length > FLEET_OS_VERSION_MAX || CONTROL_CHARS.test(o.version)) return null;
  return { name: o.name, version: o.version === "" ? null : o.version };
}

/** Normalizer for a remote report's `modelFavorites`: null unless an array; invalid or duplicate entries dropped; at most 128 kept. */
export function parseFleetModelFavorites(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const raw of value) {
    if (out.length >= FLEET_MODEL_FAVORITES_MAX) break;
    try {
      const model = validateFleetModel(raw);
      if (!out.includes(model)) out.push(model);
    } catch {
      continue;
    }
  }
  return out;
}

/** Normalizer for a remote report's `packageManagers`: null unless an array; invalid entries dropped; at most 16 kept. */
export function parseFleetPackageManagers(value: unknown): FleetPackageManager[] | null {
  if (!Array.isArray(value)) return null;
  const out: FleetPackageManager[] = [];
  for (const raw of value) {
    if (out.length >= FLEET_PACKAGE_MANAGERS_MAX) break;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const m = raw as ObjectValue;
    if (typeof m.name !== "string" || !/^[a-z0-9-]{1,32}$/.test(m.name)) continue;
    if (typeof m.path !== "string" || m.path === "" || m.path.length > 4_096 || CONTROL_CHARS.test(m.path)) continue;
    if (typeof m.onPath !== "boolean") continue;
    out.push({ name: m.name, path: m.path, onPath: m.onPath });
  }
  return out;
}

// ── Fleet remote version update (fleet members update themselves) ─────────

/** Strict semver, optional bounded -prerelease; nothing else can ride a version field. */
export const FLEET_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,60})?$/;

/** The normalizer's output: one report's update facts, older members all-null. */
export type FleetUpdateFacts = Pick<
  FleetHostReport,
  "ompVersion" | "ompPath" | "ompPinned" | "ompBelowMinimum" | "packageFormat" | "appLatestVersion" | "appUpdateStaged"
>;

/** Normalizer for a remote report's update facts; an older member answers all-null. */
export function parseFleetUpdateFacts(value: unknown): FleetUpdateFacts {
  const o = (value ?? {}) as ObjectValue;
  const version = (v: unknown): string | null =>
    typeof v === "string" && FLEET_VERSION_PATTERN.test(v) ? v : null;
  return {
    ompVersion: version(o.ompVersion),
    ompPath:
      typeof o.ompPath === "string" && o.ompPath.length <= 4_096 && !CONTROL_CHARS.test(o.ompPath) ? o.ompPath : null,
    ompPinned: o.ompPinned === true,
    ompBelowMinimum: o.ompBelowMinimum === true,
    packageFormat: APP_PACKAGE_FORMATS.includes(o.packageFormat as AppPackageFormat)
      ? (o.packageFormat as AppPackageFormat)
      : null,
    appLatestVersion: version(o.appLatestVersion),
    appUpdateStaged: o.appUpdateStaged === true,
  };
}

/** True when the report's app version parses and `latest` is newer than it. */
export function fleetAppUpdateAvailable(current: string, latest: string | null): boolean {
  return latest !== null && compareVersions(latest, current) > 0;
}

/** The member-side registry's states (§6.1). No "cancelled": an atomic download has nothing to abort. */
export type FleetMaintenanceState = "running" | "succeeded" | "failed" | "revoked";

export type FleetMachineStatus = "ready" | "unsupported" | "unreachable" | "error";

export interface FleetMachine {
  /** LOCAL_MACHINE_KEY or the remote instance id. */
  key: string;
  /** Null for this app (the renderer labels it "This computer"). */
  nickname: string | null;
  status: FleetMachineStatus;
  error: string | null;
  preference: PlacementPreference;
  report: FleetHostReport | null;
  /** Dispatcher clock when the report arrived. */
  receivedAt: number | null;
  /**
   * This dispatcher's effective rung on that member (issue #901); null when
   * the probe failed or the peer predates the grant channel. Never set for
   * LOCAL_MACHINE_KEY: this computer needs no grants.
   */
  grantRung: FleetRung | null;
  /**
   * That member's reported fleet-exec ceiling (issue #1398): the highest rung
   * any grant there can take effect. Null whenever `grantRung` is null (probe
   * failed, older peer, LOCAL_MACHINE_KEY).
   */
  grantCeiling: FleetRung | null;
  /** The member's reported fleet-exec master switch (issue #1398); null under the same contract as `grantCeiling`. */
  memberExecEnabled: boolean | null;
  /**
   * The host this app reaches the member at: its join URL's hostname, IPv6
   * brackets stripped (issue #904). Null for LOCAL_MACHINE_KEY.
   */
  address: string | null;
  /** Whether FLEET_SSH_PORT answered a TCP connect from this app; null when not probed (this computer, a member not joined, no address). */
  sshReachable: boolean | null;
  /** The last Fleet maintenance this dispatcher started on that member, polled
   *  from the member; null when none is known. Dispatcher-local bookkeeping. */
  maintenance: FleetMaintenanceRecord | null;
}

/** One in-flight or recently settled Fleet maintenance job, as the dispatcher records it. */
export interface FleetMaintenanceRecord {
  jobId: string;
  target: "omp" | "app";
  state: FleetMaintenanceState;
  /** 0..100 while a download runs; null when the phase has no percentage. */
  progress: number | null;
  detail: string | null;
  /** Dispatcher clock when this entry was last refreshed from the member. */
  at: number;
}

export interface FleetTargetPick {
  machineKey: string;
  projectCwd: string;
}

export type FleetTargets =
  | { kind: "explicit"; picks: FleetTargetPick[] }
  | { kind: "auto"; reference: FleetTargetPick; count: number };

export interface FleetDispatchRequest {
  targets: FleetTargets;
  prompt: string;
  /** Null derives the title from the prompt's first line. */
  title: string | null;
  workspace: "worktree" | "checkout";
  planMode: boolean;
  /** Retry of an unknown outcome: exactly one explicit pick; both ids are reused. */
  retryOf?: { dispatchId: string; batchId: string | null };
  /** #956: absent = the owner decides (agent: preferredModel, else first runnable favorite, else project chain; user: project chain). */
  model?: string;
  /** #1329: dispatching agent's active model; preferred when `model` is absent, falling back cleanly if unrunnable. */
  preferredModel?: string;
  thinkingLevel?: string;
}

/** The main model and level a dispatched session's record started with (#956); model null = omp's own default. */
export interface FleetModelChoice {
  model: string | null;
  thinkingLevel: string | null;
}

export type FleetDispatchOutcome =
  | {
      dispatchId: string;
      machineKey: string;
      projectCwd: string;
      status: "started";
      tabId: string;
      /** Null when the owner predates #956 and did not report it. */
      choice: FleetModelChoice | null;
    }
  | { dispatchId: string; machineKey: string; projectCwd: string; status: "failed" | "unknown"; message: string };

export interface FleetDispatchResult {
  batchId: string | null;
  outcomes: FleetDispatchOutcome[];
}

export interface FleetPendingDispatch {
  dispatchId: string;
  batchId: string | null;
  machineKey: string;
  nickname: string | null;
  projectCwd: string;
  title: string;
  since: string;
  message: string;
}

/** The id of the dispatched prompt command on the owner's initialCommands rail. */
export function fleetPromptCommandId(dispatchId: string): string {
  return `omp-ui-fleet-prompt-${dispatchId}`;
}

// ── Placement ───────────────────────────────────────────────────────────────

export interface PlacementCandidate {
  machineKey: string;
  projectCwd: string;
  weight: number;
  report: FleetHostReport | null;
  receivedAt: number | null;
}

/** 0 = ineligible. weight * cpuCount * (1 - cpu) * (available / total). */
export function placementScore(c: PlacementCandidate, now: number): number {
  const report = c.report;
  if (report === null || c.receivedAt === null) return 0;
  if (now - c.receivedAt > FLEET_REPORT_MAX_AGE_MS || c.receivedAt > now + FLEET_REPORT_MAX_SKEW_MS) return 0;
  if (!Number.isFinite(c.weight) || c.weight <= 0) return 0;
  const cpu = report.cpuUtilization;
  if (cpu === null || !Number.isFinite(cpu) || cpu >= 0.95) return 0;
  if (!(report.cpuCount > 0) || !(report.totalMemoryBytes > 0)) return 0;
  const memory = report.availableMemoryBytes / report.totalMemoryBytes;
  if (!Number.isFinite(memory) || memory <= 0.05) return 0;
  return c.weight * report.cpuCount * (1 - Math.max(0, cpu)) * Math.min(1, memory);
}

/** Distinct machines, best first; ties keep input order. Returns [] when fewer
 *  than `count` candidates score above 0 (the caller reports the shortfall). */
export function choosePlacement(cands: PlacementCandidate[], now: number, count: number): PlacementCandidate[] {
  const scored = cands
    .map((candidate, index) => ({ candidate, index, score: placementScore(candidate, now) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const seen = new Set<string>();
  const picked: PlacementCandidate[] = [];
  for (const { candidate } of scored) {
    if (seen.has(candidate.machineKey)) continue;
    seen.add(candidate.machineKey);
    picked.push(candidate);
  }
  return picked.length < count ? [] : picked.slice(0, count);
}

/** Eligible machines (score above 0) among `cands`, counted once each. */
export function eligibleMachineCount(cands: PlacementCandidate[], now: number): number {
  return new Set(cands.filter((c) => placementScore(c, now) > 0).map((c) => c.machineKey)).size;
}

// ── Validation ──────────────────────────────────────────────────────────────

type ObjectValue = Record<string, unknown>;

function objectValue(value: unknown, label: string): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as ObjectValue;
}

function rejectUnknownKeys(value: ObjectValue, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new Error(`${label} contains unknown field ${unknown}`);
}

function idString(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || value.length > FLEET_ID_MAX || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty id`);
  }
  // Prototype/Object.prototype keys as a dispatcher or job id would collide
  // with inherited properties in grant bookkeeping over plain objects.
  if (isUnsafeFleetId(value)) {
    throw new Error(`${label} must not be a prototype key`);
  }
  return value;
}

function nullableId(value: unknown, label: string): string | null {
  return value === null ? null : idString(value, label);
}

/** The prompt rule: not blank, at most FLEET_PROMPT_MAX UTF-16 units. */
export function validateFleetPrompt(value: unknown, label = "prompt"): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must not be blank`);
  if (value.length > FLEET_PROMPT_MAX) throw new Error(`${label} exceeds ${FLEET_PROMPT_MAX} characters`);
  return value;
}

/** The title rule: trimmed, 1..FLEET_TITLE_MAX code points, no control characters. */
export function validateFleetTitle(value: unknown, label = "title"): string {
  if (typeof value !== "string") throw new Error(`${label} must be a string`);
  const title = value.trim();
  if (title === "") throw new Error(`${label} must not be blank`);
  if (CONTROL_CHARS.test(title)) throw new Error(`${label} must not contain control characters`);
  if ([...title].length > FLEET_TITLE_MAX) throw new Error(`${label} must be at most ${FLEET_TITLE_MAX} characters`);
  return title;
}

export const FLEET_MODEL_MAX = 256;
const FLEET_MODEL_FAVORITES_MAX = 128;
const FLEET_LEVEL_PATTERN = /^[a-z]{1,32}$/;

/** A `provider/id` selector: trimmed, both halves non-empty, no whitespace or control characters. */
export function validateFleetModel(value: unknown, label = "model"): string {
  const model = typeof value === "string" ? value.trim() : "";
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1 || model.length > FLEET_MODEL_MAX || /\s/.test(model) || CONTROL_CHARS.test(model)) {
    throw new Error(`${label} must be a provider/id selector such as openrouter/openai/gpt-5.6-luna`);
  }
  return model;
}

/** A thinking-level word (`low`, `high`, …) or omp's `auto` selector. */
export function validateFleetThinkingLevel(value: unknown, label = "thinkingLevel"): string {
  if (typeof value !== "string" || !FLEET_LEVEL_PATTERN.test(value.trim())) {
    throw new Error(`${label} must be a thinking level word such as low or high, or auto`);
  }
  return value.trim();
}

/** An owner's `SpawnAnswer.choice`, shape-checked; anything else (an older owner) is null. */
export function parseFleetModelChoice(value: unknown): FleetModelChoice | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const c = value as ObjectValue;
  const model =
    c.model === null
      ? null
      : typeof c.model === "string" && c.model.length <= FLEET_MODEL_MAX && !CONTROL_CHARS.test(c.model)
        ? c.model
        : undefined;
  const level =
    c.thinkingLevel === null
      ? null
      : typeof c.thinkingLevel === "string" && FLEET_LEVEL_PATTERN.test(c.thinkingLevel)
        ? c.thinkingLevel
        : undefined;
  return model === undefined || level === undefined ? null : { model, thinkingLevel: level };
}

/** The answer clause naming a session's model: "" when unreported. */
export function fleetChoiceText(choice: FleetModelChoice | null): string {
  if (choice === null) return "";
  return `; model ${choice.model ?? "omp default"}, thinking ${choice.thinkingLevel ?? "model default"}`;
}

/** The title a dispatch without one gets: the prompt's first non-blank line, cut to 80 code points. */
export function deriveFleetTitle(prompt: string): string {
  const line = prompt.split(/\r?\n/).map((l) => l.trim()).find((l) => l !== "") ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = line.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return [...clean].slice(0, FLEET_DERIVED_TITLE_MAX).join("").trim();
}

/** Strict decode of the claimed requester identity (shared by codecs and parsers). */
export function parseFleetRequester(value: unknown, label = "requester"): FleetRequester {
  const r = objectValue(value, label);
  rejectUnknownKeys(r, ["instanceId", "label", "kind", "sourceTabId"], label);
  const name = r.label;
  if (typeof name !== "string" || name.trim() === "" || CONTROL_CHARS.test(name) || [...name].length > FLEET_LABEL_MAX) {
    throw new Error(`${label}.label must be 1..${FLEET_LABEL_MAX} characters without control characters`);
  }
  if (r.kind !== "user" && r.kind !== "agent" && r.kind !== "webhook" && r.kind !== "mcp" && r.kind !== "routine") {
    throw new Error(`${label}.kind must be user, agent, webhook, mcp, or routine`);
  }
  return {
    instanceId: idString(r.instanceId, `${label}.instanceId`),
    label: name,
    kind: r.kind,
    sourceTabId: nullableId(r.sourceTabId, `${label}.sourceTabId`),
  };
}

/** Strict parse of NewRpcSpawnRequest.fleet. Throws with a `spawn request.fleet` prefix. */
export function parseFleetSpawnSpec(value: unknown): FleetSpawnSpec {
  const label = "spawn request.fleet";
  const spec = objectValue(value, label);
  rejectUnknownKeys(spec, ["dispatchId", "batchId", "title", "prompt", "requestedBy", "model", "preferredModel", "thinkingLevel", "routine"], label);
  const requestedBy = parseFleetRequester(spec.requestedBy, `${label}.requestedBy`);
  let routine: SessionRoutine | undefined;
  if (spec.routine !== undefined) {
    if (requestedBy.kind !== "routine") {
      throw new Error(`${label}.routine is only valid when requestedBy.kind is "routine"`);
    }
    if (!isSessionRoutine(spec.routine)) {
      throw new Error(`${label}.routine must be a valid SessionRoutine`);
    }
    routine = {
      id: spec.routine.id,
      name: spec.routine.name,
      approvalEntries: { ...spec.routine.approvalEntries },
      deniedBuiltins: [...spec.routine.deniedBuiltins],
      warnCostUsd: spec.routine.warnCostUsd,
      maxCostUsd: spec.routine.maxCostUsd,
    };
  }
  return {
    dispatchId: idString(spec.dispatchId, `${label}.dispatchId`),
    batchId: nullableId(spec.batchId, `${label}.batchId`),
    title: validateFleetTitle(spec.title, `${label}.title`),
    prompt: validateFleetPrompt(spec.prompt, `${label}.prompt`),
    requestedBy,
    ...(spec.model === undefined ? {} : { model: validateFleetModel(spec.model, `${label}.model`) }),
    ...(spec.preferredModel === undefined
      ? {}
      : { preferredModel: validateFleetModel(spec.preferredModel, `${label}.preferredModel`) }),
    ...(spec.thinkingLevel === undefined
      ? {}
      : { thinkingLevel: validateFleetThinkingLevel(spec.thinkingLevel, `${label}.thinkingLevel`) }),
    ...(routine === undefined ? {} : { routine }),
  };
}

/** Strict shape guard for a persisted FleetProvenance; anything else drops the record. */
export function isFleetProvenance(value: unknown): value is FleetProvenance {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as ObjectValue;
  if (Object.keys(p).some((k) => !["dispatchId", "batchId", "dispatchedAt", "requestedBy"].includes(k))) return false;
  if (typeof p.dispatchId !== "string" || p.dispatchId === "") return false;
  if (p.batchId !== null && (typeof p.batchId !== "string" || p.batchId === "")) return false;
  if (typeof p.dispatchedAt !== "string" || p.dispatchedAt === "") return false;
  const r = p.requestedBy;
  if (r === null || typeof r !== "object" || Array.isArray(r)) return false;
  const q = r as ObjectValue;
  if (Object.keys(q).some((k) => !["instanceId", "label", "kind", "sourceTabId"].includes(k))) return false;
  return (
    typeof q.instanceId === "string" &&
    typeof q.label === "string" &&
    (q.kind === "user" || q.kind === "agent" || q.kind === "webhook" || q.kind === "mcp" || q.kind === "routine") &&
    (q.sourceTabId === null || typeof q.sourceTabId === "string")
  );
}

function parsePick(value: unknown, label: string): FleetTargetPick {
  const pick = objectValue(value, label);
  rejectUnknownKeys(pick, ["machineKey", "projectCwd"], label);
  if (typeof pick.machineKey !== "string" || pick.machineKey === "") throw new Error(`${label}.machineKey must be a non-empty string`);
  if (typeof pick.projectCwd !== "string" || pick.projectCwd === "") throw new Error(`${label}.projectCwd must be a non-empty string`);
  return { machineKey: pick.machineKey, projectCwd: pick.projectCwd };
}

function batchCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > FLEET_BATCH_MAX) {
    throw new Error(`${label} must be a whole number from 1 to ${FLEET_BATCH_MAX}`);
  }
  return value;
}

/**
 * Strict parse of a dispatch request (the `fleet:dispatch` codec and the
 * dispatcher's own entry check). Messages are user-facing.
 */
export function parseFleetDispatchRequest(value: unknown): FleetDispatchRequest {
  const req = objectValue(value, "dispatch request");
  rejectUnknownKeys(
    req,
    ["targets", "prompt", "title", "workspace", "planMode", "retryOf", "model", "preferredModel", "thinkingLevel"],
    "dispatch request",
  );
  const t = objectValue(req.targets, "dispatch request.targets");
  let targets: FleetTargets;
  if (t.kind === "explicit") {
    rejectUnknownKeys(t, ["kind", "picks"], "dispatch request.targets");
    if (!Array.isArray(t.picks) || t.picks.length < 1 || t.picks.length > FLEET_BATCH_MAX) {
      throw new Error(`choose 1 to ${FLEET_BATCH_MAX} targets`);
    }
    targets = { kind: "explicit", picks: t.picks.map((p, i) => parsePick(p, `dispatch request.targets.picks[${i}]`)) };
  } else if (t.kind === "auto") {
    rejectUnknownKeys(t, ["kind", "reference", "count"], "dispatch request.targets");
    targets = {
      kind: "auto",
      reference: parsePick(t.reference, "dispatch request.targets.reference"),
      count: batchCount(t.count, "copies"),
    };
  } else {
    throw new Error("dispatch request.targets.kind must be explicit or auto");
  }
  const prompt = validateFleetPrompt(req.prompt);
  let title: string | null = null;
  if (req.title !== null) {
    if (typeof req.title !== "string") throw new Error("title must be a string or null");
    title = req.title.trim() === "" ? null : validateFleetTitle(req.title);
  }
  if (req.workspace !== "worktree" && req.workspace !== "checkout") {
    throw new Error("workspace must be worktree or checkout");
  }
  if (typeof req.planMode !== "boolean") throw new Error("planMode must be a boolean");
  const workspace = req.workspace;
  if (workspace === "checkout") {
    if (targets.kind === "auto" && targets.count > 1) {
      throw new Error("several copies need a new worktree each; choose New worktree");
    }
    if (targets.kind === "explicit") {
      const seen = new Set<string>();
      for (const pick of targets.picks) {
        const key = `${pick.machineKey}\u0000${pick.projectCwd}`;
        if (seen.has(key)) throw new Error("two copies cannot share one project checkout; choose New worktree");
        seen.add(key);
      }
    }
  }
  let retryOf: FleetDispatchRequest["retryOf"];
  if (Object.prototype.hasOwnProperty.call(req, "retryOf") && req.retryOf !== undefined) {
    const r = objectValue(req.retryOf, "dispatch request.retryOf");
    rejectUnknownKeys(r, ["dispatchId", "batchId"], "dispatch request.retryOf");
    if (targets.kind !== "explicit" || targets.picks.length !== 1) {
      throw new Error("a retry re-sends exactly one explicit target");
    }
    retryOf = {
      dispatchId: idString(r.dispatchId, "dispatch request.retryOf.dispatchId"),
      batchId: nullableId(r.batchId, "dispatch request.retryOf.batchId"),
    };
  }
  const model = req.model === undefined ? undefined : validateFleetModel(req.model, "dispatch request.model");
  const preferredModel =
    req.preferredModel === undefined ? undefined : validateFleetModel(req.preferredModel, "dispatch request.preferredModel");
  const thinkingLevel =
    req.thinkingLevel === undefined ? undefined : validateFleetThinkingLevel(req.thinkingLevel, "dispatch request.thinkingLevel");
  return {
    targets,
    prompt,
    title,
    workspace,
    planMode: req.planMode,
    ...(retryOf === undefined ? {} : { retryOf }),
    ...(model === undefined ? {} : { model }),
    ...(preferredModel === undefined ? {} : { preferredModel }),
    ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
  };
}

// ── Fleet exec & project manage (issue #901, ADR-0062) ─────────────────────

/** One bounded command on the owner's shell. `requester` is the CLAIMED identity. */
export interface FleetExecRequest {
  requester: FleetRequester;
  command: string;
  /** Null runs in the node user's home directory. */
  cwd: string | null;
  /** Null uses FLEET_EXEC_TIMEOUT_MS; the owner clamps into [min, cap]. */
  timeoutMs: number | null;
}

/** Refusals are answers, not transport errors: the reason rides the result. */
export type FleetExecOutcome =
  | {
      status: "accepted";
      exitCode: number | null;
      stdout: string;
      stderr: string;
      truncated: boolean;
      timedOut: boolean;
    }
  | { status: "refused"; reason: string };

/** Rung-3 verbs, fixed surface: clone/register within host-declared roots. */
export type FleetProjectManageRequest =
  | { requester: FleetRequester; verb: "clone"; repositoryUrl: string }
  | { requester: FleetRequester; verb: "register"; path: string };

export type FleetProjectManageOutcome =
  | { status: "accepted"; path: string; headCommit: string | null }
  | { status: "refused"; reason: string };

// ── Project copy (issue #992) ───────────────────────────────────────────────

/** Largest gitignored file a Project copy carries. */
export const PROJECT_COPY_FILE_MAX_BYTES = 1_048_576;
/** Most bytes one Project copy carries across all its gitignored files. */
export const PROJECT_COPY_TOTAL_MAX_BYTES = 8 * 1_048_576;
/** Most gitignored files one Project copy carries. */
export const PROJECT_COPY_FILES_MAX = 500;
/** An ignored folder holding more files than this (node_modules, .venv, build output) is skipped whole. */
export const PROJECT_COPY_FOLDER_FILES_MAX = 50;
const PROJECT_COPY_PATH_MAX = 1_024;

/** How the source checkout's remote reads: an https web URL, a web host reached over ssh, or no web face at all. */
export type ProjectCopyRemote = "https" | "ssh" | "none";

export type ProjectCopySkipReason =
  | "too-large"
  | "over-total"
  | "too-many"
  | "provider-key"
  | "symlink"
  | "folder-too-large"
  | "unreadable";

export interface ProjectCopyFile {
  /** Relative to the checkout root, `/`-separated. */
  path: string;
  bytes: number;
}

export interface ProjectCopySkip {
  /** A file, or a folder ending in `/` for folder-too-large. */
  path: string;
  reason: ProjectCopySkipReason;
  /** The Provider key variable a provider-key skip names; null otherwise. */
  envName: string | null;
}

/** What a Project copy would carry, read in main; names and sizes only, never content. */
export interface ProjectCopyPreview {
  /** The https URL the member clones; null when the remote has no web face. */
  repositoryUrl: string | null;
  remote: ProjectCopyRemote;
  files: ProjectCopyFile[];
  skipped: ProjectCopySkip[];
}

export type ProjectCopyResult =
  | {
      status: "copied";
      /** The member's new checkout. */
      path: string;
      headCommit: string | null;
      filesWritten: string[];
      filesFailed: Array<{ path: string; reason: string }>;
    }
  | { status: "refused"; reason: string };

/** One gitignored file a Project copy writes into the member's new checkout. */
export interface FleetProjectFileEntry {
  path: string;
  /** Base64 file bytes. */
  data: string;
  executable: boolean;
}

/** `fleet:projectFiles`: rung 3; writes new files only, inside a registered project under a declared root. */
export interface FleetProjectFilesRequest {
  requester: FleetRequester;
  /** The member checkout the clone verb answered with. */
  path: string;
  files: FleetProjectFileEntry[];
}

export type FleetProjectFilesOutcome =
  | { status: "accepted"; written: string[]; failed: Array<{ path: string; reason: string }> }
  | { status: "refused"; reason: string };

/** A Project copy's source read at copy time: the fresh scan, the picked files' bytes, and the picks that did not qualify. */
export interface ProjectCopyRead {
  preview: ProjectCopyPreview;
  files: FleetProjectFileEntry[];
  failed: Array<{ path: string; reason: string }>;
}

/**
 * The Provider key variable a file's text names, or null (ADR-0065: Provider
 * keys travel only by Provider key rollout, never from a project file). Any
 * whole-word mention counts, so dotenv, JSON, YAML, and TOML all match.
 */
export function projectCopyProviderKeyName(text: string): string | null {
  for (const name of PROVIDER_ENV_NAMES) {
    let at = text.indexOf(name);
    while (at >= 0) {
      const before = at === 0 ? "" : text[at - 1]!;
      const after = text[at + name.length] ?? "";
      if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) return name;
      at = text.indexOf(name, at + 1);
    }
  }
  return null;
}

/**
 * A checkout-relative, `/`-separated file path a Project copy may write: no
 * absolute or drive prefix, no backslash, no empty, `.`, or `..` segment, and
 * nothing inside `.git`.
 */
export function projectCopyRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || value.length > PROJECT_COPY_PATH_MAX || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty relative path`);
  }
  if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) {
    throw new Error(`${label} must be relative to the checkout`);
  }
  const segments = value.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) throw new Error(`${label} must not contain empty, . or .. segments`);
  if (segments.some((s) => s.toLowerCase() === ".git")) throw new Error(`${label} must not reach into .git`);
  return value;
}

/** A grant raise re-presents the node's join credential on the node. */
export interface FleetGrantRaiseRequest {
  requester: FleetRequester;
  targetRung: FleetRung;
  /** The node's join token or password; never logged, never stored. */
  credential: string;
}

export type FleetGrantRaiseOutcome = { ok: true; rung: FleetRung } | { ok: false; reason: string };

// ── Fleet terminal (issue #991, ADR-0084) ───────────────────────────────────

/** Open one login shell on the member under a dispatcher-minted id. `requester` is the CLAIMED identity. */
export interface FleetTerminalOpenRequest {
  requester: FleetRequester;
  terminalId: string;
  cols: number;
  rows: number;
}

export type FleetTerminalOpenOutcome = { status: "accepted" } | { status: "refused"; reason: string };

/** Extend the lease on the requester's own open terminals; the member answers which are still running. */
export interface FleetTerminalRenewRequest {
  requester: FleetRequester;
  terminalIds: string[];
}

export interface FleetTerminalRenewOutcome {
  alive: string[];
}

/** End one of the requester's own open terminals on the member. */
export interface FleetTerminalEndRequest {
  requester: FleetRequester;
  terminalId: string;
}

/** One fleet terminal this app opened, as BackendState carries it to every client. */
export interface FleetTerminalRecord {
  terminalId: string;
  machineKey: string;
  /** The member's nickname when it was opened. */
  nickname: string;
  openedAt: string;
  /** Null while the shell runs; its exit code once it ended (-1 when the member lost it without one). */
  exitCode: number | null;
}

/** What the dispatcher's own `fleet:terminalStart` answers; refusals are answers, never errors. */
export type FleetTerminalStartOutcome =
  | { status: "accepted"; terminal: FleetTerminalRecord }
  | { status: "refused"; reason: string };

/** A terminal side in cells, 1..FLEET_TERMINAL_CELLS_MAX. */
function terminalCells(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > FLEET_TERMINAL_CELLS_MAX) {
    throw new Error(`${label} must be a whole number from 1 to ${FLEET_TERMINAL_CELLS_MAX}`);
  }
  return value;
}

/** Strict parse of a fleet terminal open (codec + member entry check). Messages are user-facing. */
export function parseFleetTerminalOpenRequest(value: unknown): FleetTerminalOpenRequest {
  const label = "terminal open request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "terminalId", "cols", "rows"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    terminalId: idString(req.terminalId, `${label}.terminalId`),
    cols: terminalCells(req.cols, `${label}.cols`),
    rows: terminalCells(req.rows, `${label}.rows`),
  };
}

/** Strict parse of a fleet terminal renewal. Messages are user-facing. */
export function parseFleetTerminalRenewRequest(value: unknown): FleetTerminalRenewRequest {
  const label = "terminal renew request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "terminalIds"], label);
  if (!Array.isArray(req.terminalIds) || req.terminalIds.length > FLEET_TERMINALS_MAX) {
    throw new Error(`${label}.terminalIds must be a list of at most ${FLEET_TERMINALS_MAX} ids`);
  }
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    terminalIds: req.terminalIds.map((id, i) => idString(id, `${label}.terminalIds[${i}]`)),
  };
}

/** Strict parse of a fleet terminal end. Messages are user-facing. */
export function parseFleetTerminalEndRequest(value: unknown): FleetTerminalEndRequest {
  const label = "terminal end request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "terminalId"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    terminalId: idString(req.terminalId, `${label}.terminalId`),
  };
}

/** A dispatcher-minted terminal id as the local channels accept it. Throws a user-facing message. */
export function parseFleetTerminalId(value: unknown, label = "terminal id"): string {
  return idString(value, label);
}

// ── Detached exec (issue #905, ADR-0065) ────────────────────────────────────

/** Start one command the member keeps running past the call. `requester` is the CLAIMED identity. */
export interface FleetDetachedExecRequest {
  requester: FleetRequester;
  command: string;
  cwd: string | null;
  /** Null uses FLEET_DETACHED_EXEC_TIMEOUT_MS; the owner clamps into [FLEET_EXEC_TIMEOUT_MIN_MS, that cap]. */
  timeoutMs: number | null;
}

export type FleetDetachedExecStartOutcome =
  | { status: "accepted"; execId: string }
  | { status: "refused"; reason: string };

export interface FleetExecPollRequest {
  requester: FleetRequester;
  execId: string;
  /** The owner clamps into [0, FLEET_EXEC_POLL_WAIT_MAX_MS]. */
  waitMs: number;
  /** Kill the process tree before answering. */
  cancel: boolean;
}

export type FleetDetachedExecState = "running" | "exited" | "timed-out" | "cancelled" | "revoked";

export type FleetExecPollOutcome =
  | {
      status: "accepted";
      execId: string;
      state: FleetDetachedExecState;
      /** Null while running, on a signal kill, or on a spawn error. */
      exitCode: number | null;
      stdout: string;
      stderr: string;
      /** Earlier bytes exist that this answer does not show. */
      truncated: boolean;
      elapsedMs: number;
    }
  | { status: "refused"; reason: string };

// ── Provider key rollout (issue #905, ADR-0065) ─────────────────────────────

export interface FleetProviderKeyEntry {
  envName: string;
  value: string;
}

export interface FleetProviderKeysRequest {
  requester: FleetRequester;
  keys: FleetProviderKeyEntry[];
}

export type FleetProviderKeysOutcome =
  | { status: "accepted"; installed: string[]; failed: Array<{ envName: string; reason: string }> }
  | { status: "refused"; reason: string };

// ── Fleet remote version update (members update themselves) ───────────────

/** Owner cap for one Fleet maintenance job (binary download or app staging). */
export const FLEET_MAINTENANCE_TIMEOUT_MS = 10 * 60_000;
/** Finished jobs a member keeps for polling, oldest evicted first. */
export const FLEET_MAINTENANCE_RETAINED = 8;

/** The renderer's local request (fleet:updateMachine): no identity yet. */
export interface FleetUpdateRequest {
  target: "omp" | "app";
  action: "check" | "stage" | "apply";
  version: string | null;
  allowLiveSessions: boolean;
}

/** The proxied member request (fleet:updateMember): the CLAIMED identity rides. */
export interface FleetUpdateMemberRequest extends FleetUpdateRequest {
  requester: FleetRequester;
}

/** The proxied poll (fleet:updatePoll); ownership of the jobId is the gate. */
export interface FleetUpdatePollRequest {
  requester: FleetRequester;
  jobId: string;
  /** The owner clamps into [0, FLEET_EXEC_POLL_WAIT_MAX_MS]. */
  waitMs: number;
}

/** `omp / check`: the member's own install facts plus the registry lookup. */
export interface FleetOmpCheck {
  target: "omp";
  installedVersion: string | null;
  installPath: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  belowMinimum: boolean;
  pinned: boolean;
}

/** `app / check`: the member's own updater state, no new network call. */
export interface FleetAppCheck {
  target: "app";
  currentVersion: string | null;
  latestVersion: string | null;
  format: AppPackageFormat | null;
  staged: boolean;
  installOnQuit: boolean;
  liveSessions: number;
}

export type FleetUpdateCheck = FleetOmpCheck | FleetAppCheck;

/** The answer to fleet:updateMember: a check result, a started job, an armed apply, or a refusal. */
export type FleetUpdateAck =
  | { status: "accepted"; check: FleetUpdateCheck }
  | { status: "accepted"; jobId: string }
  | { status: "accepted"; detail: string }
  | { status: "refused"; reason: string };

/** 0..100 while a download runs; null when the phase has no percentage. */
export interface FleetMaintenanceProgress {
  percent: number | null;
  /** "checking" | "downloading" | "verifying" | "installing" | "staging". */
  phase: string;
}

export type FleetUpdatePollOutcome =
  | {
      status: "accepted";
      jobId: string;
      state: FleetMaintenanceState;
      progress: FleetMaintenanceProgress | null;
      /** What changed ("omp 18.12.0 → 18.13.1 at …") or why it failed. */
      detail: string | null;
      elapsedMs: number;
    }
  | { status: "refused"; reason: string };

/**
 * The failure detail a member's app staging job settles with when its train
 * holds nothing newer. Update all reads it as "already current", not a
 * failure, so the member and the dispatcher share this one string.
 */
export const FLEET_APP_NO_RELEASE_DETAIL = "no omp-ui release is available for this machine's train";

/** One Update all step's result on one member (issue #990). */
export type FleetUpdateAllStep =
  /** Nothing newer was available; `version` is what the member runs, when known. */
  | { kind: "current"; version: string | null }
  /** omp installed, or the omp-ui update staged and armed for the member's next quit. */
  | { kind: "updated"; version: string | null; detail: string | null }
  /** The member refused before anything started (pin, package format, a running job). */
  | { kind: "skipped"; reason: string }
  /** A started job failed or was revoked, or the arm was refused. */
  | { kind: "failed"; reason: string };

/** One member's row in an Update all run (issue #990). */
export interface FleetUpdateAllMember {
  machineKey: string;
  nickname: string | null;
  /**
   * queued → running → done | failed; skipped when the member was never
   * asked (not ready, below Full control) or its gate refused the first check
   * (master switch off, an omp-ui without fleet updates).
   */
  state: "queued" | "running" | "done" | "skipped" | "failed";
  /** The step in flight while running; null otherwise. */
  step: "omp" | "app" | null;
  /** The running job's percentage, when its phase has one. */
  progress: number | null;
  omp: FleetUpdateAllStep | null;
  app: FleetUpdateAllStep | null;
  /** Why the member was skipped. */
  reason: string | null;
}

/** The dispatcher's one Update all run (issue #990): in memory, the last one kept until the next starts. */
export interface FleetUpdateAllRun {
  runId: string;
  startedAt: number;
  /** Null while any member still runs. */
  finishedAt: number | null;
  members: FleetUpdateAllMember[];
}

export type FleetUpdateAllStart = { status: "accepted"; run: FleetUpdateAllRun } | { status: "refused"; reason: string };

/** Strict parse of the local update request body (shared by both parsers). */
export function parseFleetUpdateRequest(value: unknown, label: string): FleetUpdateRequest {
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["target", "action", "version", "allowLiveSessions"], label);
  if (req.target !== "omp" && req.target !== "app") throw new Error(`${label}.target must be omp or app`);
  if (req.action !== "check" && req.action !== "stage" && req.action !== "apply") {
    throw new Error(`${label}.action must be check, stage, or apply`);
  }
  let version: string | null = null;
  if (req.version !== null && req.version !== undefined) {
    if (typeof req.version !== "string" || !FLEET_VERSION_PATTERN.test(req.version)) {
      throw new Error(`${label}.version must be a version like 18.13.1`);
    }
    version = req.version;
  }
  if (req.allowLiveSessions !== undefined && typeof req.allowLiveSessions !== "boolean") {
    throw new Error(`${label}.allowLiveSessions must be true or false`);
  }
  if (req.target === "omp" && req.action === "apply") {
    throw new Error("the omp binary installs as it downloads; there is no separate apply for it");
  }
  if (req.action === "check" && version !== null) {
    throw new Error("a version belongs on stage, not on a check");
  }
  return { target: req.target, action: req.action, version, allowLiveSessions: req.allowLiveSessions === true };
}

/** Strict parse of the proxied member request (codec + node entry check). */
export function parseFleetUpdateMemberRequest(value: unknown): FleetUpdateMemberRequest {
  const label = "fleet update request";
  const raw = objectValue(value, label);
  rejectUnknownKeys(raw, ["requester", "target", "action", "version", "allowLiveSessions"], label);
  const { requester, ...body } = raw;
  return { requester: parseFleetRequester(requester, `${label}.requester`), ...parseFleetUpdateRequest(body, label) };
}

/** Strict parse of the proxied maintenance poll. Messages are user-facing. */
export function parseFleetUpdatePollRequest(value: unknown): FleetUpdatePollRequest {
  const label = "fleet update poll request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "jobId", "waitMs"], label);
  if (typeof req.waitMs !== "number" || !Number.isFinite(req.waitMs)) throw new Error(`${label}.waitMs must be a number`);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    jobId: idString(req.jobId, `${label}.jobId`),
    waitMs: req.waitMs,
  };
}

/** What omp-ui_fleet_update answers through the host bridge (§8); pure render data. */
export type FleetAgentUpdateAnswer =
  | { kind: "check"; check: FleetUpdateCheck }
  | { kind: "started"; jobId: string }
  | { kind: "applied"; detail: string }
  | { kind: "poll"; state: FleetMaintenanceState; progress: FleetMaintenanceProgress | null; detail: string | null }
  | { kind: "refused"; reason: string };

/** One accepted-or-refused fleet action on the node (its audit ring entry). */
export interface FleetAuditEntry {
  at: string;
  dispatcherId: string;
  dispatcherLabel: string;
  /** The agent's tab on the dispatcher when the call came from a tool. */
  sourceTabId: string | null;
  action:
    | "exec"
    | "exec-detached"
    | "manage"
    | "keys"
    | "update"
    | "send"
    | "finish"
    | "stop"
    | "settle"
    | "terminal"
    | "grant-raise"
    | "grant-set";
  /** The rung used (actions) or the literal marker for grant bookkeeping. */
  rung: FleetRung | "raise" | "set";
  accepted: boolean;
  /** Command text or verb/path, truncated at record time. */
  detail: string;
  exitCode: number | null;
}

/** The command rule: non-blank, capped, no control characters but newline (LF/CRLF) and tab. */
export function validateFleetCommand(value: unknown, label = "command"): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must not be blank`);
  if (value.length > FLEET_COMMAND_MAX) throw new Error(`${label} exceeds ${FLEET_COMMAND_MAX} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) {
    throw new Error(`${label} must not contain control characters other than newline and tab`);
  }
  return value;
}

/** A path argument: non-empty, no control characters, generous cap. */
function pathArg(value: unknown, label: string): string {
  if (typeof value !== "string" || value === "" || value.length > 4_096 || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty path`);
  }
  return value;
}

/** The requester/command/cwd/timeoutMs body both exec request parsers share. */
function parseExecBody(value: unknown, label: string): FleetExecRequest {
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "command", "cwd", "timeoutMs"], label);
  const cwd = req.cwd === null || req.cwd === undefined ? null : pathArg(req.cwd, `${label}.cwd`);
  let timeoutMs: number | null = null;
  if (req.timeoutMs !== null && req.timeoutMs !== undefined) {
    if (typeof req.timeoutMs !== "number" || !Number.isFinite(req.timeoutMs)) {
      throw new Error(`${label}.timeoutMs must be a number or null`);
    }
    timeoutMs = req.timeoutMs;
  }
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    command: validateFleetCommand(req.command),
    cwd,
    timeoutMs,
  };
}

/** Strict parse of a fleet exec request (codec + node entry check). Messages are user-facing. */
export function parseFleetExecRequest(value: unknown): FleetExecRequest {
  return parseExecBody(value, "exec request");
}

/** Strict parse of a detached exec start (codec + node entry check). Messages are user-facing. */
export function parseFleetDetachedExecRequest(value: unknown): FleetDetachedExecRequest {
  return parseExecBody(value, "detached exec request");
}

/** Strict parse of a detached exec poll. Messages are user-facing. */
export function parseFleetExecPollRequest(value: unknown): FleetExecPollRequest {
  const label = "exec poll request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "execId", "waitMs", "cancel"], label);
  if (typeof req.waitMs !== "number" || !Number.isFinite(req.waitMs)) throw new Error(`${label}.waitMs must be a number`);
  if (typeof req.cancel !== "boolean") throw new Error(`${label}.cancel must be true or false`);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    execId: idString(req.execId, `${label}.execId`),
    waitMs: req.waitMs,
    cancel: req.cancel,
  };
}

export const FLEET_SEND_MAX = 20_000; // UTF-16 units
export type FleetSendMode = "queue" | "steer";
/** One message into a dispatched session (issue #959); the owner authorizes. */
export interface FleetSendRequest {
  requester: FleetRequester;
  dispatchId: string;
  message: string;
  mode: FleetSendMode;
}
export type FleetSendOutcome =
  | { status: "delivered" }
  | { status: "queued"; detail: string }
  | { status: "refused"; reason: string };
export interface FleetToolSendArgs {
  dispatchId: string;
  message: string;
  mode: FleetSendMode;
}
export const fleetSendCommandId = (sendId: string): string => `omp-ui-fleet-send-${sendId}`;
export const FLEET_SEND_COMMAND_PREFIX = "omp-ui-fleet-send-";

/** Strict parse of a fleet send request (codec + owner entry check). Messages are user-facing. */
export function parseFleetSendRequest(value: unknown): FleetSendRequest {
  const label = "send request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "dispatchId", "message", "mode"], label);
  if (typeof req.message !== "string" || req.message.trim() === "") throw new Error(`${label}.message must not be blank`);
  if (req.message.length > FLEET_SEND_MAX) throw new Error(`${label}.message exceeds ${FLEET_SEND_MAX} characters`);
  if (req.mode !== "queue" && req.mode !== "steer") throw new Error(`${label}.mode must be queue or steer`);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    dispatchId: idString(req.dispatchId, `${label}.dispatchId`),
    message: req.message,
    mode: req.mode,
  };
}

/** One lifecycle verb into a dispatched session from its own requester (#1164, #1165); the owner authorizes. */
export interface FleetSessionRequest {
  requester: FleetRequester;
  dispatchId: string;
}
/** `pending`: abort sent, omp did not confirm within the ack window. `idle`: no running turn to stop. */
export type FleetStopOutcome =
  | { status: "stopped" }
  | { status: "idle" }
  | { status: "pending" }
  | { status: "refused"; reason: string };
/** `settled`: the process is gone (or already was) and the record carries settledAtMs. */
export type FleetSettleOutcome = { status: "settled" } | { status: "refused"; reason: string };

/** Strict parse of a fleet stop/settle request (codec + owner entry check). */
export function parseFleetSessionRequest(value: unknown): FleetSessionRequest {
  const label = "session request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "dispatchId"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    dispatchId: idString(req.dispatchId, `${label}.dispatchId`),
  };
}

/** The text the child sees; the prefix is fixed so the transcript says who spoke. */
export function fleetSendText(message: string, from: "agent" | "mcp"): string {
  return from === "mcp"
    ? `[omp-ui fleet] Message from the MCP client that started you:\n\n${message}`
    : `[omp-ui fleet] Message from the session that dispatched you:\n\n${message}`;
}

/** Finish an already-landed dispatched worktree session (issue #978); the owner authorizes. */
export interface FleetFinishRequest {
  requester: FleetRequester;
  dispatchId: string;
  /** Branch the caller declares the work landed on (#1013). Absent: the
   *  owner derives the destination from the recorded base. A declaration is
   *  verified, never trusted: containment still has to hold git-side. */
  landedOn?: string;
}
export interface FleetToolFinishArgs {
  dispatchId: string;
  landedOn?: string;
}
export interface FleetToolStopArgs {
  dispatchId: string;
}
export interface FleetToolSettleArgs {
  dispatchId: string;
}
/** A branch the agent checked out inside the worktree besides the minted one, and what finish did with it. */
export interface FleetFinishWorkingBranch {
  branch: string;
  /** `not-made-here`: the branch existed before the worktree, so finish never deletes it. */
  outcome: WorktreeBranchRemoval["kind"] | "not-attempted" | "not-made-here";
}
/** `finished` means the session was settled first: its process is gone and its row is in Settled. */
export type FleetFinishOutcome =
  | {
      status: "finished";
      /** The base the work was verified to be in. */
      destination: string;
      worktreePath: string;
      /** Why the checkout survived; null when it was removed. */
      checkoutKept: WorktreeReleaseResult["checkoutKept"];
      /** The session's recorded worktree branch. */
      branch: string;
      branchOutcome: WorktreeReleaseResult["branchOutcome"];
      workingBranches: FleetFinishWorkingBranch[];
    }
  | { status: "refused"; reason: string };

/** Strict parse of a fleet finish request (codec + owner entry check). */
export function parseFleetFinishRequest(value: unknown): FleetFinishRequest {
  const label = "finish request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "dispatchId", "landedOn"], label);
  // #1013: landedOn rides only when present — an older peer's two-field
  // request must decode to exactly what it sent (same convention as
  // WorktreeReleaseOptions.checkoutOnReturn).
  const landedOn =
    req.landedOn === undefined
      ? {}
      : { landedOn: idString(req.landedOn, `${label}.landedOn`) };
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    dispatchId: idString(req.dispatchId, `${label}.dispatchId`),
    ...landedOn,
  };
}

/** Render one fleet finish outcome (issue #978): what was removed, what stayed, and why. `label` names the session ("dispatch …" or "session …"). */
export function fleetFinishText(label: string, outcome: FleetFinishOutcome): string {
  if (outcome.status === "refused") return `refused — ${outcome.reason}`;
  const branchText = (kind: string): string =>
    ({
      removed: "deleted",
      "already-gone": "already gone",
      "kept-requested": "kept",
      "kept-unmerged": `kept: not fully in ${outcome.destination}`,
      "kept-no-destination": "kept: no base branch to check it against",
      "kept-refused": "kept: git refused to delete it",
      "not-attempted": "kept: the worktree stayed",
      "not-made-here": "kept: it existed before the worktree",
    })[kind] ?? kind;
  const lines = [
    `finished ${label}: its work is in ${outcome.destination}, and the session is settled.`,
    outcome.checkoutKept === null
      ? `- worktree ${outcome.worktreePath}: removed`
      : outcome.checkoutKept === "gone"
        ? `- worktree ${outcome.worktreePath}: already gone`
        : `- worktree ${outcome.worktreePath}: kept (${outcome.checkoutKept})`,
    `- branch ${outcome.branch}: ${branchText(outcome.branchOutcome)}`,
    ...outcome.workingBranches.map((b) => `- branch ${b.branch}: ${branchText(b.outcome)}`),
  ];
  return lines.join("\n");
}

const FLEET_PROVIDER_KEY_VALUE_MAX_BYTES = 8_192;

/**
 * Strict parse of a Provider key rollout. Messages name an env name or an
 * entry index only — NEVER a value, and never an unrecognized env name (it
 * could be a misplaced value).
 */
export function parseFleetProviderKeysRequest(value: unknown): FleetProviderKeysRequest {
  const label = "provider keys request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "keys"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  if (!Array.isArray(req.keys) || req.keys.length < 1 || req.keys.length > PROVIDER_ENV_NAMES.length) {
    throw new Error(`${label}.keys must list 1 to ${PROVIDER_ENV_NAMES.length} keys`);
  }
  const seen = new Set<string>();
  const encoder = new TextEncoder();
  const keys = req.keys.map((raw, i): FleetProviderKeyEntry => {
    const at = `${label}.keys[${i}]`;
    const entry = objectValue(raw, at);
    rejectUnknownKeys(entry, ["envName", "value"], at);
    const envName = entry.envName;
    if (typeof envName !== "string" || !PROVIDER_ENV_NAMES.includes(envName)) {
      throw new Error(`${at}.envName is not a known provider variable`);
    }
    if (seen.has(envName)) throw new Error(`${at}: ${envName} appears more than once`);
    seen.add(envName);
    const v = entry.value;
    if (typeof v !== "string" || v === "" || encoder.encode(v).length > FLEET_PROVIDER_KEY_VALUE_MAX_BYTES) {
      throw new Error(`${at}: the value for ${envName} must be a non-empty string of at most ${FLEET_PROVIDER_KEY_VALUE_MAX_BYTES} bytes`);
    }
    return { envName, value: v };
  });
  return { requester, keys };
}

/** Strict parse of a rung-3 project-manage request. Exactly one verb-matched field. */
export function parseFleetProjectManageRequest(value: unknown): FleetProjectManageRequest {
  const label = "project manage request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "verb", "repositoryUrl", "path"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  if (req.verb === "clone") {
    rejectUnknownKeys(req, ["requester", "verb", "repositoryUrl"], label);
    if (typeof req.repositoryUrl !== "string" || req.repositoryUrl.trim() === "") {
      throw new Error(`${label}.repositoryUrl must be a non-empty https URL`);
    }
    return { requester, verb: "clone", repositoryUrl: req.repositoryUrl.trim() };
  }
  if (req.verb === "register") {
    rejectUnknownKeys(req, ["requester", "verb", "path"], label);
    return { requester, verb: "register", path: pathArg(req.path, `${label}.path`) };
  }
  throw new Error(`${label}.verb must be clone or register`);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
/** Encoded length of `bytes` raw bytes in padded base64. */
const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4;

/**
 * Strict parse of a Project copy's file write (issue #992): 1..PROJECT_COPY_FILES_MAX
 * entries, each a checkout-relative path and base64 bytes within the per-file
 * cap, all within the total cap. Messages name paths or indexes, never bytes.
 */
export function parseFleetProjectFilesRequest(value: unknown): FleetProjectFilesRequest {
  const label = "project files request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "path", "files"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  const dir = pathArg(req.path, `${label}.path`);
  if (!Array.isArray(req.files) || req.files.length < 1 || req.files.length > PROJECT_COPY_FILES_MAX) {
    throw new Error(`${label}.files must list 1 to ${PROJECT_COPY_FILES_MAX} files`);
  }
  const seen = new Set<string>();
  let total = 0;
  const files = req.files.map((raw, i): FleetProjectFileEntry => {
    const at = `${label}.files[${i}]`;
    const entry = objectValue(raw, at);
    rejectUnknownKeys(entry, ["path", "data", "executable"], at);
    const rel = projectCopyRelativePath(entry.path, `${at}.path`);
    if (seen.has(rel)) throw new Error(`${at}: ${rel} appears more than once`);
    seen.add(rel);
    if (
      typeof entry.data !== "string" ||
      entry.data.length > base64Length(PROJECT_COPY_FILE_MAX_BYTES) ||
      entry.data.length % 4 !== 0 ||
      !BASE64.test(entry.data)
    ) {
      throw new Error(`${at}.data must be base64 of at most ${PROJECT_COPY_FILE_MAX_BYTES} bytes`);
    }
    total += entry.data.length;
    if (typeof entry.executable !== "boolean") throw new Error(`${at}.executable must be a boolean`);
    return { path: rel, data: entry.data, executable: entry.executable };
  });
  if (total > base64Length(PROJECT_COPY_TOTAL_MAX_BYTES)) {
    throw new Error(`${label}.files exceed ${PROJECT_COPY_TOTAL_MAX_BYTES} bytes together`);
  }
  return { requester, path: dir, files };
}

/** Registry-safe project roots: absolute directories only; anything else drops the entry. */
export function parseFleetProjectRoots(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (root): root is string =>
      typeof root === "string" &&
      root.length > 1 &&
      root.length <= 4_096 &&
      !CONTROL_CHARS.test(root) &&
      (root.startsWith("/") || /^[A-Za-z]:[\\/]/.test(root) || root.startsWith("\\\\")),
  );
}

// ── Model choice (#956) ─────────────────────────────────────────────────────

export interface FleetModelChoiceInput {
  requestedModel: string | null;
  /** #1329: soft preference (dispatching session's active model); used when requestedModel is null and runnable, else falls back. */
  preferredModel?: string | null;
  requestedLevel: string | null;
  /** True for an agent dispatch: only that path defaults to favorites. */
  favoritesFirst: boolean;
  catalog: ModelCatalogSnapshot;
  favorites: readonly string[];
  /** The owner's project chain: defaultModel ?? lastModel ?? null. */
  projectModel: string | null;
  /** The owner's fresh-spawn thinking seed (session-manager thinkingSeed). */
  seedLevel: string | null;
  /** False when the model's models.yml endpoint does not answer. */
  reachable(model: string): Promise<boolean>;
}

/**
 * The owner's model and level for a fleet spawn (#956, #1329). A requested
 * model must be in the catalog with a reachable endpoint; without one, a
 * catalogued and reachable `preferredModel` wins, then for an agent dispatch
 * the first catalogued, reachable favorite, else the project chain. A
 * requested level must be `auto` or one of the model's efforts.
 */
export async function resolveFleetModelChoice(
  input: FleetModelChoiceInput,
): Promise<{ ok: true; choice: FleetModelChoice } | { ok: false; reason: string }> {
  const { catalog } = input;
  const rowOf = (m: string) => (catalog.discovered ? catalog.models.find((r) => `${r.provider}/${r.id}` === m) : undefined);
  let model: string | null = null;
  let row: CatalogModelOption | undefined;
  let source: "requested" | "preferred" | "favorite" | "project" = "project";
  if (input.requestedModel !== null) {
    const m = input.requestedModel;
    if (!catalog.discovered) {
      return { ok: false, reason: `could not read the model catalog here (${catalog.error ?? "unknown error"})` };
    }
    row = rowOf(m);
    if (row === undefined) {
      const role = parseModelRole(m);
      if (role?.level !== undefined && rowOf(role.model) !== undefined) {
        return { ok: false, reason: `pass the level as thinkingLevel, not a :${role.level} suffix on model` };
      }
      return { ok: false, reason: `model ${m} is not in this machine's model catalog` };
    }
    if (!(await input.reachable(m))) return { ok: false, reason: `model ${m}'s provider endpoint did not answer here` };
    model = m;
    source = "requested";
  } else {
    const preferred = input.preferredModel ?? null;
    if (preferred !== null && catalog.discovered) {
      const pRow = rowOf(preferred);
      if (pRow !== undefined && (await input.reachable(preferred))) {
        model = preferred;
        row = pRow;
        source = "preferred";
      }
    }
    if (source === "project" && input.favoritesFirst && catalog.discovered) {
      for (const f of input.favorites) {
        const fRow = rowOf(f);
        if (fRow !== undefined && (await input.reachable(f))) {
          model = f;
          row = fRow;
          source = "favorite";
          break;
        }
      }
    }
    if (source === "project") {
      model = input.projectModel;
      row = model === null ? undefined : rowOf(model);
    }
  }
  const efforts = row?.thinking?.efforts ?? [];
  const level = input.requestedLevel;
  if (level !== null) {
    if (level === "auto") return { ok: true, choice: { model, thinkingLevel: level } };
    if (model === null) {
      return { ok: false, reason: `thinkingLevel ${level} needs a model: pass model, or star a favorite on that machine` };
    }
    if (row !== undefined && !efforts.includes(level)) {
      return {
        ok: false,
        reason:
          efforts.length === 0
            ? `model ${model} has no thinking levels; omit thinkingLevel`
            : `model ${model} has no thinking level ${level} (it offers: ${efforts.join(", ")})`,
      };
    }
    return { ok: true, choice: { model, thinkingLevel: level } };
  }
  if (source === "project") return { ok: true, choice: { model, thinkingLevel: input.seedLevel } };
  const seed = input.seedLevel;
  return { ok: true, choice: { model, thinkingLevel: seed === "auto" || (seed !== null && efforts.includes(seed)) ? seed : null } };
}

// ── Agent tools ─────────────────────────────────────────────────────────────

export interface FleetToolDispatchArgs {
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
}

export interface FleetToolExecArgs {
  machine: string;
  command: string;
  cwd: string | null;
  timeoutMs: number | null;
  /** True starts a detached exec (issue #905). Default false. */
  detach: boolean;
}

export interface FleetToolExecPollArgs {
  machine: string;
  execId: string;
  /** Default false. */
  cancel: boolean;
  /** Null waits FLEET_EXEC_POLL_WAIT_MAX_MS. */
  waitMs: number | null;
}

export interface FleetToolProjectArgs {
  machine: string;
  verb: "clone" | "register";
  repositoryUrl: string | null;
  path: string | null;
}

export interface FleetToolGrantRaiseArgs {
  machine: string;
  rung: FleetRaiseRung;
}

export interface FleetToolUpdateArgs {
  machine: string;
  target: "omp" | "app";
  action: "check" | "update" | "apply";
  /** Exact release for an omp update; null means latest. */
  version: string | null;
}

export type FleetToolArguments =
  | { ok: true; tool: "machines" }
  | { ok: true; tool: "dispatch"; args: FleetToolDispatchArgs }
  | { ok: true; tool: "status"; selector: { batchId: string } | { dispatchId: string }; waitMs: number }
  | { ok: true; tool: "exec"; args: FleetToolExecArgs }
  | { ok: true; tool: "project"; args: FleetToolProjectArgs }
  | { ok: true; tool: "execPoll"; args: FleetToolExecPollArgs }
  | { ok: true; tool: "update"; args: FleetToolUpdateArgs }
  | { ok: true; tool: "send"; args: FleetToolSendArgs }
  | { ok: true; tool: "stop"; args: FleetToolStopArgs }
  | { ok: true; tool: "finish"; args: FleetToolFinishArgs }
  | { ok: true; tool: "settle"; args: FleetToolSettleArgs }
  | { ok: true; tool: "grantRaise"; args: FleetToolGrantRaiseArgs }
  | { ok: false; reason: string };

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** Strict parse of one fleet tool call's arguments; a refusal is the model-facing reason. */
export function parseFleetToolArguments(name: string, raw: unknown): FleetToolArguments {
  const args = raw === undefined || raw === null ? {} : raw;
  if (typeof args !== "object" || Array.isArray(args)) return refuse("arguments must be an object");
  const a = args as ObjectValue;
  const unknownKey = (allowed: readonly string[]): string | undefined => Object.keys(a).find((k) => !allowed.includes(k));
  if (name === "omp-ui_fleet_machines") {
    const extra = unknownKey([]);
    return extra === undefined ? { ok: true, tool: "machines" } : refuse(`unknown argument "${extra}"`);
  }
  if (name === "omp-ui_fleet_status") {
    const extra = unknownKey(["batchId", "dispatchId", "waitMs"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    const hasBatch = a.batchId !== undefined;
    const hasDispatch = a.dispatchId !== undefined;
    if (hasBatch === hasDispatch) return refuse("give exactly one of batchId or dispatchId");
    const value = hasBatch ? a.batchId : a.dispatchId;
    if (typeof value !== "string" || value.trim() === "") return refuse(`${hasBatch ? "batchId" : "dispatchId"} must be a non-empty string`);
    let waitMs = 0;
    if (a.waitMs !== undefined) {
      if (typeof a.waitMs !== "number" || !Number.isInteger(a.waitMs) || a.waitMs < 0 || a.waitMs > FLEET_STATUS_WAIT_MAX_MS) {
        return refuse(`waitMs must be a whole number from 0 to ${FLEET_STATUS_WAIT_MAX_MS}`);
      }
      waitMs = a.waitMs;
    }
    return { ok: true, tool: "status", selector: hasBatch ? { batchId: value.trim() } : { dispatchId: value.trim() }, waitMs };
  }
  if (name === "omp-ui_fleet_exec") {
    const extra = unknownKey(["machine", "command", "cwd", "timeoutMs", "detach"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.machine !== "string" || a.machine.trim() === "") return refuse("machine must be a non-empty string");
    let command: string;
    try {
      command = validateFleetCommand(a.command);
    } catch (error) {
      return refuse((error as Error).message);
    }
    let cwd: string | null = null;
    if (a.cwd !== undefined) {
      if (typeof a.cwd !== "string" || a.cwd === "") return refuse("cwd must be a non-empty string");
      cwd = a.cwd;
    }
    let timeoutMs: number | null = null;
    if (a.timeoutMs !== undefined) {
      if (typeof a.timeoutMs !== "number" || !Number.isInteger(a.timeoutMs)) return refuse("timeoutMs must be a whole number");
      // The owner clamps into [FLEET_EXEC_TIMEOUT_MIN_MS, its cap] (30 s, or
      // 30 min detached); the tool only refuses absurd values the model could not mean.
      if (a.timeoutMs <= 0 || !Number.isFinite(a.timeoutMs)) return refuse("timeoutMs must be positive");
      timeoutMs = a.timeoutMs;
    }
    if (a.detach !== undefined && typeof a.detach !== "boolean") return refuse("detach must be true or false");
    return { ok: true, tool: "exec", args: { machine: a.machine.trim(), command, cwd, timeoutMs, detach: a.detach === true } };
  }
  if (name === "omp-ui_fleet_exec_poll") {
    const extra = unknownKey(["machine", "execId", "cancel", "waitMs"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.machine !== "string" || a.machine.trim() === "") return refuse("machine must be a non-empty string");
    if (typeof a.execId !== "string" || a.execId.trim() === "") return refuse("execId must be a non-empty string");
    if (a.cancel !== undefined && typeof a.cancel !== "boolean") return refuse("cancel must be true or false");
    let waitMs: number | null = null;
    if (a.waitMs !== undefined) {
      if (typeof a.waitMs !== "number" || !Number.isInteger(a.waitMs) || a.waitMs < 0 || a.waitMs > FLEET_EXEC_POLL_WAIT_MAX_MS) {
        return refuse(`waitMs must be a whole number from 0 to ${FLEET_EXEC_POLL_WAIT_MAX_MS}`);
      }
      waitMs = a.waitMs;
    }
    return {
      ok: true,
      tool: "execPoll",
      args: { machine: a.machine.trim(), execId: a.execId.trim(), cancel: a.cancel === true, waitMs },
    };
  }
  if (name === "omp-ui_fleet_project") {
    const extra = unknownKey(["machine", "verb", "repositoryUrl", "path"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.machine !== "string" || a.machine.trim() === "") return refuse("machine must be a non-empty string");
    if (a.verb !== "clone" && a.verb !== "register") return refuse("verb must be clone or register");
    const hasUrl = a.repositoryUrl !== undefined;
    const hasPath = a.path !== undefined;
    if (hasUrl === hasPath) return refuse("give exactly one of repositoryUrl or path, matching the verb");
    if (a.verb === "clone") {
      if (!hasUrl) return refuse("clone needs repositoryUrl");
      if (typeof a.repositoryUrl !== "string" || a.repositoryUrl.trim() === "") return refuse("repositoryUrl must be a non-empty string");
      return { ok: true, tool: "project", args: { machine: a.machine.trim(), verb: "clone", repositoryUrl: a.repositoryUrl.trim(), path: null } };
    }
    if (!hasPath) return refuse("register needs path");
    if (typeof a.path !== "string" || a.path === "") return refuse("path must be a non-empty string");
    return { ok: true, tool: "project", args: { machine: a.machine.trim(), verb: "register", repositoryUrl: null, path: a.path } };
  }
  if (name === "omp-ui_fleet_grant_raise") {
    const extra = unknownKey(["machine", "rung"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.machine !== "string" || a.machine.trim() === "") return refuse("machine must be a non-empty string");
    if (typeof a.rung !== "string" || !(FLEET_RAISE_RUNGS as readonly string[]).includes(a.rung)) {
      return refuse(`rung must be one of: ${FLEET_RAISE_RUNGS.join(", ")}`);
    }
    return { ok: true, tool: "grantRaise", args: { machine: a.machine.trim(), rung: a.rung as FleetRaiseRung } };
  }
  if (name === "omp-ui_fleet_update") {
    const extra = unknownKey(["machine", "target", "action", "version"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.machine !== "string" || a.machine.trim() === "") return refuse("machine must be a non-empty string");
    if (a.target !== "omp" && a.target !== "app") return refuse("target must be omp or app");
    if (a.action !== "check" && a.action !== "update" && a.action !== "apply") return refuse("action must be check, update, or apply");
    if (a.target === "omp" && a.action === "apply") return refuse("the omp binary installs as it downloads; use action update");
    let version: string | null = null;
    if (a.version !== undefined) {
      if (a.action !== "update") {
        return refuse(`a version belongs on action update, not ${a.action}`);
      }
      if (typeof a.version !== "string" || !FLEET_VERSION_PATTERN.test(a.version)) {
        return refuse("version must look like 18.13.1");
      }
      version = a.version;
    }
    return { ok: true, tool: "update", args: { machine: a.machine.trim(), target: a.target, action: a.action, version } };
  }
  if (name === "omp-ui_fleet_send") {
    const extra = unknownKey(["dispatchId", "message", "mode"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "") return refuse("dispatchId must be a non-empty string");
    if (typeof a.message !== "string" || a.message.trim() === "") return refuse("message must not be blank");
    if (a.message.length > FLEET_SEND_MAX) return refuse(`message exceeds ${FLEET_SEND_MAX} characters`);
    if (a.mode !== undefined && a.mode !== "queue" && a.mode !== "steer") return refuse("mode must be queue or steer");
    return { ok: true, tool: "send", args: { dispatchId: a.dispatchId.trim(), message: a.message, mode: a.mode === "steer" ? "steer" : "queue" } };
  }
  if (name === "omp-ui_fleet_finish") {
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
  if (name === "omp-ui_fleet_stop" || name === "omp-ui_fleet_settle") {
    const extra = unknownKey(["dispatchId"]);
    if (extra !== undefined) return refuse(`unknown argument "${extra}"`);
    if (typeof a.dispatchId !== "string" || a.dispatchId.trim() === "")
      return refuse("dispatchId must be a non-empty string");
    return { ok: true, tool: name === "omp-ui_fleet_stop" ? "stop" : "settle", args: { dispatchId: a.dispatchId.trim() } };
  }
  if (name !== "omp-ui_fleet_dispatch") return refuse(`unknown host tool "${name}"`);
  const extra = unknownKey(["prompt", "title", "project", "machines", "count", "workspace", "planMode", "model", "thinkingLevel"]);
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
    },
  };
}

const THIS_COMPUTER = "this computer";

/** The tools' name for a machine: its nickname, or "this computer". */
export function fleetMachineName(machine: Pick<FleetMachine, "nickname">): string {
  return machine.nickname ?? THIS_COMPUTER;
}

/** A join URL's hostname without IPv6 brackets; null when the URL does not parse or names no host. */
export function fleetMemberAddress(url: string): string | null {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return bare === "" ? null : bare;
}

/**
 * Translate omp-ui_fleet_dispatch arguments into a dispatch request against
 * the current machines. `project` is an absolute path registered on this app,
 * or a repository key; `machines` are nicknames or "this computer".
 * With no machines and one copy, this computer takes the session when it is
 * ready, not Manual only, and holds the project with a ready model provider
 * (#943); otherwise the request falls back to automatic placement.
 * `planMode` passes through; the owner arms Plan mode before it delivers the prompt.
 * `model` and `thinkingLevel` pass through when given; the owner resolves and validates them.
 */
export function fleetToolDispatchRequest(
  args: FleetToolDispatchArgs,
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
  const common = {
    prompt: args.prompt,
    title: args.title,
    planMode: args.planMode,
    ...(args.model === null ? {} : { model: args.model }),
    ...(args.thinkingLevel === null ? {} : { thinkingLevel: args.thinkingLevel }),
  } as const;
  const nonGitMultiCopyRefusal = `"${args.project}" is not a git repository, so it cannot run multiple copies in parallel worktrees`;
  if (args.machines === null) {
    const count = args.count ?? 1;
    if (count === 1 && local !== undefined && local.preference !== "manual" && localProject?.providerReady === true) {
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
    if (repositoryKey === null) {
      return refuse(`"${args.project}" has no repository key, so only this computer can run it`);
    }
    const project = machine.report.projects.find((p) => p.repositoryKey === repositoryKey);
    if (project === undefined) return refuse(`${fleetMachineName(machine)} has no project for ${repositoryKey}`);
    picks.push({ machineKey: machine.key, projectCwd: project.path });
    pickedProjects.push(project);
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
 * Translate omp-ui_fleet_exec / omp-ui_fleet_exec_poll / omp-ui_fleet_project `machine` into a machine
 * key: "this computer" resolves to LOCAL_MACHINE_KEY, otherwise the nickname
 * match (case-insensitive). A refusal lists the known names.
 */
export function fleetToolMachineKey(name: string, machines: readonly FleetMachine[]): { ok: true; machineKey: string } | { ok: false; reason: string } {
  const wanted = name.toLowerCase();
  const machine =
    wanted === THIS_COMPUTER
      ? machines.find((m) => m.key === LOCAL_MACHINE_KEY)
      : machines.find((m) => m.nickname !== null && m.nickname.toLowerCase() === wanted);
  if (machine !== undefined) return { ok: true, machineKey: machine.key };
  const known = [THIS_COMPUTER, ...machines.filter((m) => m.nickname !== null).map((m) => m.nickname!)].join(", ");
  return refuse(`no fleet machine is named "${name}" (known: ${known})`);
}

/**
 * Translate omp-ui_fleet_exec arguments into a request; the owner holds the
 * ladder. `detach` rides beside the request so the dispatcher picks the
 * channel (fleet:exec or fleet:execDetach); both take the same request body.
 */
export function fleetToolExecRequest(
  args: FleetToolExecArgs,
  machines: readonly FleetMachine[],
):
  | { ok: true; machineKey: string; detach: boolean; request: Omit<FleetExecRequest, "requester"> }
  | { ok: false; reason: string } {
  const resolved = fleetToolMachineKey(args.machine, machines);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    machineKey: resolved.machineKey,
    detach: args.detach,
    request: { command: args.command, cwd: args.cwd, timeoutMs: args.timeoutMs },
  };
}

/** Translate omp-ui_fleet_exec_poll arguments into a request; ownership of the execId is the member's gate. */
export function fleetToolExecPollRequest(
  args: FleetToolExecPollArgs,
  machines: readonly FleetMachine[],
): { ok: true; machineKey: string; request: Omit<FleetExecPollRequest, "requester"> } | { ok: false; reason: string } {
  const resolved = fleetToolMachineKey(args.machine, machines);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    machineKey: resolved.machineKey,
    request: { execId: args.execId, waitMs: args.waitMs ?? FLEET_EXEC_POLL_WAIT_MAX_MS, cancel: args.cancel },
  };
}

/**
 * Translate omp-ui_fleet_update arguments into a member request body; like
 * exec, ownership of the started job is the member's poll gate. The tool's
 * "update" action is the wire's "stage" for both targets (the member applies
 * omp as it downloads and stages an app update for its own quit).
 */
export function fleetToolUpdateRequest(
  args: FleetToolUpdateArgs,
  machines: readonly FleetMachine[],
): { ok: true; machineKey: string; request: Omit<FleetUpdateMemberRequest, "requester"> } | { ok: false; reason: string } {
  const resolved = fleetToolMachineKey(args.machine, machines);
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    machineKey: resolved.machineKey,
    request: {
      target: args.target,
      action: args.action === "update" ? "stage" : args.action,
      version: args.version,
      allowLiveSessions: false,
    },
  };
}

/** The formatter's `versions:` clause: what the member runs; parenthesized update facts only when true. */
export function fleetVersionsLine(report: FleetHostReport): string {
  const appBits: string[] = [];
  if (report.packageFormat === "container") appBits.push("container image");
  if (report.appUpdateStaged) appBits.push("update staged");
  else if (fleetAppUpdateAvailable(report.version, report.appLatestVersion))
    appBits.push(`update available: ${report.appLatestVersion}`);
  const ompBits: string[] = [];
  if (report.ompBelowMinimum) ompBits.push("below the harness floor");
  if (report.ompPinned) ompBits.push("pinned");
  const omp = report.ompVersion === null ? "omp not reported" : `omp ${report.ompVersion}`;
  return `versions: omp-ui ${report.version}${appBits.length > 0 ? ` (${appBits.join(" | ")})` : ""}, ${omp}${ompBits.length > 0 ? ` (${ompBits.join(" | ")})` : ""}`;
}

/** The omp-ui_fleet_machines answer: one line per machine, then each ready project. */
export function formatFleetMachines(machines: readonly FleetMachine[]): string {
  if (machines.length === 0) return "No fleet machines.";
  const lines: string[] = [];
  for (const m of machines) {
    const name = fleetMachineName(m);
    const report = m.report;
    if (m.status !== "ready" || report === null) {
      lines.push(`- ${name}: ${m.status}${m.error ? ` (${m.error})` : ""}; preference ${m.preference}`);
      if (m.key !== LOCAL_MACHINE_KEY && m.address !== null) lines.push(`  address: ${m.address} (not connected)`);
      continue;
    }
    const cpu = report.cpuUtilization === null ? "CPU unknown" : `CPU ${Math.round(report.cpuUtilization * 100)}%`;
    const memory =
      report.totalMemoryBytes > 0
        ? `${Math.round((report.availableMemoryBytes / report.totalMemoryBytes) * 100)}% memory free`
        : "memory unknown";
    // The rung this dispatcher holds on that member (issue #901); never for
    // this computer, which carries no grants.
    const access = m.key !== LOCAL_MACHINE_KEY && m.grantRung !== null ? `; access ${m.grantRung}` : "";
    lines.push(
      `- ${name}: ready; ${cpu}; ${memory}; ${report.liveSessions} live sessions, ${report.runningTurns} running turns; preference ${m.preference}${access}`,
    );
    // What the member runs and can be updated to (fleet remote version update):
    // every ready machine, this computer included.
    lines.push(`  ${fleetVersionsLine(report)}`);
    lines.push(
      `  favorites: ${report.modelFavorites === null ? "not reported (update omp-ui there to choose models)" : report.modelFavorites.length === 0 ? "none starred" : report.modelFavorites.join(", ")}`,
    );
    // Where the session's own ssh reaches this member (issue #904, ADR-0064).
    if (m.key !== LOCAL_MACHINE_KEY && m.address !== null) {
      const target = report.user === null ? m.address : `${report.user}@${m.address}`;
      const probe =
        m.sshReachable === null
          ? `port ${FLEET_SSH_PORT} not checked`
          : m.sshReachable
            ? `port ${FLEET_SSH_PORT} open`
            : `port ${FLEET_SSH_PORT} closed`;
      const roots =
        report.projectRoots === null
          ? "not reported"
          : report.projectRoots.length === 0
            ? "none declared"
            : report.projectRoots.join(", ");
      lines.push(`  ssh: ${target} (${probe}); platform ${report.platform} ${report.arch}; project roots: ${roots}`);
    }
    // What the member runs and can install with (issue #905, ADR-0065).
    if (m.key !== LOCAL_MACHINE_KEY) {
      const system = report.os === null ? "not reported" : fleetOsLabel(report.os);
      const managers =
        report.packageManagers === null
          ? "not reported"
          : report.packageManagers.length === 0
            ? "none found"
            : report.packageManagers.map((pm) => (pm.onPath ? pm.name : `${pm.name} at ${pm.path}`)).join(", ");
      lines.push(`  system: ${system}; package managers: ${managers}`);
    }
    for (const p of report.projects) {
      if (!p.providerReady) continue;
      const tag =
        p.repositoryKey !== null
          ? p.repositoryKey
          : p.isGitRepo === false
            ? "not a git repo"
            : "no repository key";
      lines.push(`  - ${p.path} (${tag})`);
    }
  }
  return lines.join("\n");
}

export type FleetSessionState = "working" | "awaiting answer" | "idle" | "dormant";

/** The sidebar level rule without renderer runtime: owner-published state only. */
export function fleetSessionState(
  summary: Pick<SessionSummary, "live" | "pendingPlan" | "awaitingHumanAnswer" | "turnRunning">,
): FleetSessionState {
  if (summary.live !== "live") return "dormant";
  if (summary.pendingPlan !== null || summary.awaitingHumanAnswer === true) return "awaiting answer";
  if (summary.turnRunning === true) return "working";
  return "idle";
}

/** A registry-safe placement map: 1–64-character keys whose values are known preferences. */
export function parseFleetPlacement(value: unknown): Record<string, PlacementPreference> {
  const out: Record<string, PlacementPreference> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, pref] of Object.entries(value as ObjectValue)) {
    if (key.length < 1 || key.length > 64) continue;
    if (typeof pref === "string" && (PLACEMENT_PREFERENCES as readonly string[]).includes(pref)) {
      out[key] = pref as PlacementPreference;
    }
  }
  return out;
}

/** Masks KEY=value environment assignments embedded in a command string before
 * it lands in the fleet audit ring (security review, finding 8):
 * `SECRET_NAME=` followed by 8+ non-space chars becomes `SECRET_NAME=[masked]`.
 * Deliberately narrow — an uppercase name and a value that would survive an
 * assignment — so ordinary flags like `--format=short` pass through untouched. */
export function maskCommandSecrets(command: string): string {
  return command.replace(
    /\b([A-Z][A-Z0-9_]{2,})=(["']?)(\S{8,})\2/g,
    (_m: string, name: string) => `${name}=[masked]`,
  );
}
