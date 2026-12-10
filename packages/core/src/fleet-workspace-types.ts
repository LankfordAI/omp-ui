import { CONTROL_CHARS } from "./fleet";
import { isSafeSyncId, isValidGitSha, sanitizeLocalPullBranchName } from "./fleet-git-sync";

/** One level under the fleet-workspaces root; nothing else there is ours to delete. */
export const FLEET_WORKSPACE_DIR_RE = /^ws-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Persisted on OwnedSessionRecord.ephemeralWorkspace for zero-setup fallback sessions. */
export interface FleetEphemeralWorkspace {
  /** Canonical `<fleetWorkspacesRoot>/ws-<uuid>` directory on the worker host. */
  workspacePath: string;
  /** Basename / display name from the orchestrator's local checkout. */
  projectName: string;
  /** Normalized `host/owner/repo` from the orchestrator, or null for local-only repos. */
  originRepositoryKey: string | null;
  /** Orchestrator local checkout path (used for pull-back matching). */
  originProjectCwd: string;
  /** Orchestrator instanceId. */
  originInstanceId: string;
  /** Orchestrator HEAD or WIP snapshot commit SHA. */
  originBaseSha: string;
  /** Deterministic parentless root-snapshot commit SHA in `ws-<uuid>`. */
  ephemeralBaseSha: string;
  /** Working branch checked out in `ws-<uuid>`. */
  branch: string;
  /** Per-launch sync id owning the orchestrator WIP pin ref (`refs/omp-ui/ephemeral-base/<syncId>`). */
  syncId?: string | null;
  /** ISO timestamp once the directory is wiped on settle/finish; null/undefined while present. */
  cleanedAt?: string | null;
}

const MAX_PROJECT_NAME = 128;
const MAX_PATH_CHARS = 4_096;
const MAX_ID_CHARS = 128;

/** Strict shape guard for persisted or wire `FleetEphemeralWorkspace` objects. */
export function isFleetEphemeralWorkspace(value: unknown): value is FleetEphemeralWorkspace {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const allowed = [
    "workspacePath",
    "projectName",
    "originRepositoryKey",
    "originProjectCwd",
    "originInstanceId",
    "originBaseSha",
    "ephemeralBaseSha",
    "branch",
    "syncId",
    "cleanedAt",
  ];
  if (Object.keys(v).some((k) => !allowed.includes(k))) return false;
  if (
    typeof v.workspacePath !== "string" ||
    v.workspacePath === "" ||
    v.workspacePath.length > MAX_PATH_CHARS ||
    CONTROL_CHARS.test(v.workspacePath)
  ) {
    return false;
  }
  if (
    typeof v.projectName !== "string" ||
    v.projectName.trim() === "" ||
    v.projectName.length > MAX_PROJECT_NAME ||
    CONTROL_CHARS.test(v.projectName)
  ) {
    return false;
  }
  if (
    v.originRepositoryKey !== null &&
    (typeof v.originRepositoryKey !== "string" ||
      v.originRepositoryKey.trim() === "" ||
      v.originRepositoryKey.length > 256 ||
      CONTROL_CHARS.test(v.originRepositoryKey))
  ) {
    return false;
  }
  if (
    typeof v.originProjectCwd !== "string" ||
    v.originProjectCwd === "" ||
    v.originProjectCwd.length > MAX_PATH_CHARS ||
    CONTROL_CHARS.test(v.originProjectCwd)
  ) {
    return false;
  }
  if (
    typeof v.originInstanceId !== "string" ||
    v.originInstanceId === "" ||
    v.originInstanceId.length > MAX_ID_CHARS ||
    CONTROL_CHARS.test(v.originInstanceId)
  ) {
    return false;
  }
  if (typeof v.originBaseSha !== "string" || !isValidGitSha(v.originBaseSha)) return false;
  if (typeof v.ephemeralBaseSha !== "string" || !isValidGitSha(v.ephemeralBaseSha)) return false;
  if (typeof v.branch !== "string" || sanitizeLocalPullBranchName(v.branch) === null) return false;
  if (
    v.syncId !== undefined &&
    v.syncId !== null &&
    (typeof v.syncId !== "string" || !isSafeSyncId(v.syncId))
  ) {
    return false;
  }
  if (
    v.cleanedAt !== undefined &&
    v.cleanedAt !== null &&
    (typeof v.cleanedAt !== "string" || v.cleanedAt === "" || CONTROL_CHARS.test(v.cleanedAt))
  ) {
    return false;
  }
  return true;
}

/** Strict parser for wire `ephemeralWorkspace` fields. Throws with `label` prefix. */
export function parseFleetEphemeralWorkspace(
  value: unknown,
  label = "ephemeralWorkspace",
): FleetEphemeralWorkspace {
  if (!isFleetEphemeralWorkspace(value)) {
    throw new Error(`${label} must be a valid FleetEphemeralWorkspace`);
  }
  return {
    workspacePath: value.workspacePath,
    projectName: value.projectName.trim(),
    originRepositoryKey: value.originRepositoryKey,
    originProjectCwd: value.originProjectCwd,
    originInstanceId: value.originInstanceId,
    originBaseSha: value.originBaseSha.toLowerCase(),
    ephemeralBaseSha: value.ephemeralBaseSha.toLowerCase(),
    branch: sanitizeLocalPullBranchName(value.branch)!,
    ...(value.syncId === undefined ? {} : { syncId: value.syncId }),
    ...(value.cleanedAt === undefined ? {} : { cleanedAt: value.cleanedAt }),
  };
}
