/**
 * Fleet git-bundle sync (Phase 6): pure, browser-safe contract.
 * Zero `node:` imports — shared by renderer, desktop main, and host-lite
 * through `@omp-ui/core/fleet-git-sync` and `@omp-ui/core`.
 */
import { CONTROL_CHARS, parseFleetRequester, type FleetRequester } from "./fleet";

export const FLEET_GIT_BUNDLE_MAX_BYTES = 64 * 1024 * 1024; // 64 MiB
export const FLEET_GIT_BUNDLE_CHUNK_BYTES = 1024 * 1024; // 1 MiB
export const FLEET_GIT_SYNC_REF_PREFIX = "refs/omp-ui/sync/";
export const FLEET_GIT_SHA_PATTERN = /^[0-9a-f]{40,64}$/i;
export const FLEET_GIT_TRANSFER_IDLE_MS = 60_000;

export const FLEET_SYNC_BASE_MODES = ["none", "commit", "commit-and-wip"] as const;
export type FleetSyncBaseMode = (typeof FLEET_SYNC_BASE_MODES)[number];

export interface FleetGitHasCommitRequest {
  requester: FleetRequester;
  projectCwd: string;
  sha: string;
}
export type FleetGitHasCommitOutcome =
  | { status: "ok"; has: boolean }
  | { status: "refused"; reason: string };

export interface FleetEphemeralPushSpec {
  /** Display name / basename of the project on the orchestrator (1..128 safe chars). */
  projectName: string;
  /** Working branch name checked out inside the ephemeral workspace. */
  branch: string;
  /** Normalized `host/owner/repo` or null for local-only repos. */
  originRepositoryKey: string | null;
  /** Orchestrator local checkout path. */
  originProjectCwd: string;
  /** Orchestrator instanceId. */
  originInstanceId: string;
  /** Orchestrator HEAD or WIP snapshot commit SHA. */
  originBaseSha: string;
}

export interface FleetGitBundlePushStartRequest {
  requester: FleetRequester;
  projectCwd: string;
  /** Target ref to unbundle into, e.g. `refs/omp-ui/sync/<syncId>`. */
  syncId: string;
  totalBytes: number;
  /** Optional: initialize a new repo under the first declared project root if projectCwd is omitted (on-demand local-only bundle provisioning). */
  initRepoName?: string | null;
  /** Optional: stage a zero-setup ephemeral workspace under `<fleetWorkspacesRoot>/ws-<uuid>` without registering a project. */
  ephemeral?: FleetEphemeralPushSpec | null;
}
export type FleetGitBundlePushStartOutcome =
  | { status: "accepted"; transferId: string }
  | { status: "refused"; reason: string };

export interface FleetGitBundlePushChunkRequest {
  requester: FleetRequester;
  transferId: string;
  seq: number;
  data: string; // base64 chunk <= 1 MiB raw
}
export type FleetGitBundlePushChunkOutcome =
  | { status: "accepted" }
  | { status: "refused"; reason: string };

export interface FleetGitBundlePushFinishRequest {
  requester: FleetRequester;
  transferId: string;
}
export type FleetGitBundlePushFinishOutcome =
  | { status: "accepted"; ref: string; sha: string; projectCwd: string; hasSubmodules: boolean }
  | { status: "refused"; reason: string };

export interface FleetGitBundlePullStartRequest {
  requester: FleetRequester;
  /** Path to the worktree or repo on the member. */
  worktreePath: string;
  /** Base ref or commit to diff from (optional; if omitted or missing on member, bundles full branch). */
  baseRef: string | null;
  /** Branch or HEAD to bundle. */
  branch: string;
  /** Optional: if true, include uncommitted changes via a temporary snapshot commit without touching worktree. */
  includeDirty?: boolean;
}
export type FleetGitBundlePullStartOutcome =
  | {
      status: "accepted";
      transferId: string;
      totalBytes: number;
      headSha: string;
      branch: string;
      dirtyCount: number;
      hasSubmodules: boolean;
      /** Resolved source branch HEAD before any WIP snapshot. */
      branchSha?: string;
      /** Commit used as the bundle exclude; null = full bundle. */
      baseSha?: string | null;
    }
  | { status: "refused"; reason: string };

export interface FleetGitBundlePullChunkRequest {
  requester: FleetRequester;
  transferId: string;
}
export type FleetGitBundlePullChunkOutcome =
  | { status: "chunk"; seq: number; data: string; done: boolean }
  | { status: "refused"; reason: string };

export interface FleetGitBundlePullAbortRequest {
  requester: FleetRequester;
  transferId: string;
}

export type FleetPullBranchResult =
  | {
      ok: true;
      localBranch: string;
      localCheckout: string;
      headSha: string;
      dirtyCount: number;
      hasSubmodules: boolean;
      warning: string | null;
    }
  | {
      ok: false;
      reason: string;
    };

export interface FleetPullBranchOptions {
  includeDirty?: boolean;
}

// ── Validators & branch helpers ─────────────────────────────────────────────

const SAFE_SYNC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_REPO_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_TRANSFER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_CHUNK_BASE64_CHARS = Math.ceil(FLEET_GIT_BUNDLE_CHUNK_BYTES / 3) * 4;
const MAX_PATH_CHARS = 4_096;
const MAX_REF_CHARS = 256;

/** Strict guard for `<syncId>` embedded in `refs/omp-ui/sync/<syncId>`. */
export function isSafeSyncId(value: string): boolean {
  return (
    SAFE_SYNC_ID_RE.test(value) &&
    !value.includes("..") &&
    !value.endsWith(".") &&
    !value.endsWith(".lock")
  );
}

/** Strict guard for a repository folder name used with on-demand `initRepoName` provisioning. */
export function isSafeInitRepoName(value: string): boolean {
  return (
    SAFE_REPO_NAME_RE.test(value) &&
    value !== "." &&
    value !== ".." &&
    !value.includes("..") &&
    !value.endsWith(".")
  );
}

/** Strict 40..64 hex SHA check (SHA-1 or SHA-256 git object ids). */
export function isValidGitSha(value: string): boolean {
  return FLEET_GIT_SHA_PATTERN.test(value);
}

export function isFleetSyncBaseMode(value: unknown): value is FleetSyncBaseMode {
  return value === "none" || value === "commit" || value === "commit-and-wip";
}

function isValidGitRefSegment(segment: string): boolean {
  if (segment.length === 0) return false;
  if (segment === "." || segment === "..") return false;
  if (segment.startsWith(".") || segment.endsWith(".") || segment.endsWith(".lock")) return false;
  return true;
}

/**
 * Validates and trims a local pull branch name (e.g. `fleet/studio/feat-x`).
 * Returns the normalized branch name, or `null` when unsafe/invalid per
 * `git check-ref-format` rules (no leading `-`, control chars, `..`, `@{`,
 * whitespace, `~ ^ : ? * [ \`, trailing `/`, `.lock`, or empty segments).
 */
export function sanitizeLocalPullBranchName(raw: string): string | null {
  let trimmed = raw.trim();
  if (trimmed.startsWith("refs/heads/")) trimmed = trimmed.slice("refs/heads/".length);
  if (trimmed.length === 0 || trimmed.length > MAX_REF_CHARS) return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("/") || trimmed.endsWith("/")) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  if (trimmed.includes("..") || trimmed.includes("@{") || trimmed === "@") return null;
  if (/[\s~^:?*[\\\]]/.test(trimmed)) return null;
  const segments = trimmed.split("/");
  if (segments.some((s) => !isValidGitRefSegment(s))) return null;
  return trimmed;
}

function slugSegment(raw: string, fallback: string, maxLen: number): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/**
 * Default local branch name for pulling a remote session's branch:
 * `fleet/<slug(nickname)>/<short-branch>`.
 */
export function defaultPullBranchName(nickname: string, remoteBranch: string): string {
  const nickSlug = slugSegment(nickname, "remote", 32);
  let stripped = remoteBranch.trim();
  if (stripped.startsWith("refs/heads/")) stripped = stripped.slice("refs/heads/".length);
  const parts = stripped.split("/").filter((part) => part.length > 0);
  const lastPart = parts[parts.length - 1] ?? "";
  // If remote branch looks like a minted worktree branch `<proj>/<seg>/<8-hex>`,
  // keep the last two readable segments when available; otherwise use the tail.
  let shortRaw = lastPart;
  if (parts.length >= 2 && /^[0-9a-f]{8}$/i.test(lastPart)) {
    shortRaw = `${parts[parts.length - 2]}-${lastPart}`;
  }
  const branchSlug = slugSegment(shortRaw, "branch", 48);
  return `fleet/${nickSlug}/${branchSlug}`;
}

/** Human-readable refusal message when a git bundle exceeds the configured byte limit. */
export function bundleTooLargeReason(bytes: number, maxBytes = FLEET_GIT_BUNDLE_MAX_BYTES): string {
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  const capMb = (maxBytes / (1024 * 1024)).toFixed(0);
  return `git bundle is ${mb} MiB, exceeding the ${capMb} MiB fleet sync cap — push and fetch through your git remote instead`;
}

// ── Strict wire parsers (used by backend-arg-codecs and handlers) ───────────

type ObjectValue = Record<string, unknown>;

function objectValue(value: unknown, label: string): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as ObjectValue;
}

function rejectUnknownKeys(obj: ObjectValue, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new Error(`${label} has unknown field "${key}"`);
  }
}

function nonEmptyPath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATH_CHARS || CONTROL_CHARS.test(value)) {
    throw new Error(`${label} must be a non-empty path`);
  }
  return value;
}

function transferIdArg(value: unknown, label: string): string {
  if (typeof value !== "string" || !SAFE_TRANSFER_ID_RE.test(value)) {
    throw new Error(`${label} must be a valid transfer id`);
  }
  return value;
}

function refLikeArg(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_REF_CHARS ||
    value.startsWith("-") ||
    CONTROL_CHARS.test(value) ||
    /\s/.test(value)
  ) {
    throw new Error(`${label} must be a valid git ref`);
  }
  return value;
}

export function parseFleetGitHasCommitRequest(value: unknown): FleetGitHasCommitRequest {
  const label = "fleet git hasCommit request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "projectCwd", "sha"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  const projectCwd = nonEmptyPath(req.projectCwd, `${label}.projectCwd`);
  if (typeof req.sha !== "string" || !isValidGitSha(req.sha)) {
    throw new Error(`${label}.sha must be a 40-64 character hex git commit SHA`);
  }
  return { requester, projectCwd, sha: req.sha };
}

function parseFleetEphemeralPushSpec(value: unknown, label: string): FleetEphemeralPushSpec {
  const spec = objectValue(value, label);
  rejectUnknownKeys(
    spec,
    ["projectName", "branch", "originRepositoryKey", "originProjectCwd", "originInstanceId", "originBaseSha"],
    label,
  );
  if (
    typeof spec.projectName !== "string" ||
    spec.projectName.trim() === "" ||
    spec.projectName.length > 128 ||
    CONTROL_CHARS.test(spec.projectName)
  ) {
    throw new Error(`${label}.projectName must be 1..128 safe characters`);
  }
  const branch = typeof spec.branch === "string" ? sanitizeLocalPullBranchName(spec.branch) : null;
  if (branch === null) {
    throw new Error(`${label}.branch must be a valid git branch name`);
  }
  let originRepositoryKey: string | null;
  if (spec.originRepositoryKey === null) {
    originRepositoryKey = null;
  } else if (
    typeof spec.originRepositoryKey === "string" &&
    spec.originRepositoryKey.trim() !== "" &&
    spec.originRepositoryKey.length <= 256 &&
    !CONTROL_CHARS.test(spec.originRepositoryKey)
  ) {
    originRepositoryKey = spec.originRepositoryKey;
  } else {
    throw new Error(`${label}.originRepositoryKey must be a non-empty string or null`);
  }
  const originProjectCwd = nonEmptyPath(spec.originProjectCwd, `${label}.originProjectCwd`);
  if (
    typeof spec.originInstanceId !== "string" ||
    spec.originInstanceId.trim() === "" ||
    spec.originInstanceId.length > 128 ||
    CONTROL_CHARS.test(spec.originInstanceId)
  ) {
    throw new Error(`${label}.originInstanceId must be a non-empty id`);
  }
  if (typeof spec.originBaseSha !== "string" || !isValidGitSha(spec.originBaseSha)) {
    throw new Error(`${label}.originBaseSha must be a 40-64 character hex git commit SHA`);
  }
  return {
    projectName: spec.projectName.trim(),
    branch,
    originRepositoryKey,
    originProjectCwd,
    originInstanceId: spec.originInstanceId,
    originBaseSha: spec.originBaseSha.toLowerCase(),
  };
}

export function parseFleetGitBundlePushStartRequest(value: unknown): FleetGitBundlePushStartRequest {
  const label = "fleet git bundle pushStart request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "projectCwd", "syncId", "totalBytes", "initRepoName", "ephemeral"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  let initRepoName: string | null | undefined;
  if (req.initRepoName !== undefined) {
    if (req.initRepoName === null) {
      initRepoName = null;
    } else if (typeof req.initRepoName === "string" && isSafeInitRepoName(req.initRepoName)) {
      initRepoName = req.initRepoName;
    } else {
      throw new Error(`${label}.initRepoName must be a safe repository name or null`);
    }
  }
  let ephemeral: FleetEphemeralPushSpec | null | undefined;
  if (req.ephemeral !== undefined) {
    ephemeral = req.ephemeral === null ? null : parseFleetEphemeralPushSpec(req.ephemeral, `${label}.ephemeral`);
  }
  if (ephemeral && initRepoName) {
    throw new Error(`${label}.ephemeral cannot be combined with initRepoName`);
  }
  let projectCwd: string;
  if ((initRepoName || ephemeral) && req.projectCwd === "") {
    projectCwd = "";
  } else {
    projectCwd = nonEmptyPath(req.projectCwd, `${label}.projectCwd`);
  }
  if (typeof req.syncId !== "string" || !isSafeSyncId(req.syncId)) {
    throw new Error(`${label}.syncId must be a safe sync identifier`);
  }
  if (typeof req.totalBytes !== "number" || !Number.isInteger(req.totalBytes) || req.totalBytes < 1) {
    throw new Error(`${label}.totalBytes must be a positive integer`);
  }
  return {
    requester,
    projectCwd,
    syncId: req.syncId,
    totalBytes: req.totalBytes,
    ...(initRepoName === undefined ? {} : { initRepoName }),
    ...(ephemeral === undefined ? {} : { ephemeral }),
  };
}

export function parseFleetGitBundlePushChunkRequest(value: unknown): FleetGitBundlePushChunkRequest {
  const label = "fleet git bundle pushChunk request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "transferId", "seq", "data"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  const transferId = transferIdArg(req.transferId, `${label}.transferId`);
  if (typeof req.seq !== "number" || !Number.isInteger(req.seq) || req.seq < 0) {
    throw new Error(`${label}.seq must be a non-negative integer`);
  }
  if (
    typeof req.data !== "string" ||
    req.data.length === 0 ||
    req.data.length > MAX_CHUNK_BASE64_CHARS ||
    req.data.length % 4 !== 0 ||
    !BASE64_RE.test(req.data)
  ) {
    throw new Error(`${label}.data must be non-empty base64 of at most ${FLEET_GIT_BUNDLE_CHUNK_BYTES} bytes`);
  }
  return { requester, transferId, seq: req.seq, data: req.data };
}

export function parseFleetGitBundlePushFinishRequest(value: unknown): FleetGitBundlePushFinishRequest {
  const label = "fleet git bundle pushFinish request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "transferId"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    transferId: transferIdArg(req.transferId, `${label}.transferId`),
  };
}

export function parseFleetGitBundlePullStartRequest(value: unknown): FleetGitBundlePullStartRequest {
  const label = "fleet git bundle pullStart request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "worktreePath", "baseRef", "branch", "includeDirty"], label);
  const requester = parseFleetRequester(req.requester, `${label}.requester`);
  const worktreePath = nonEmptyPath(req.worktreePath, `${label}.worktreePath`);
  const baseRef = req.baseRef === null ? null : refLikeArg(req.baseRef, `${label}.baseRef`);
  const branch = refLikeArg(req.branch, `${label}.branch`);
  if (req.includeDirty !== undefined && typeof req.includeDirty !== "boolean") {
    throw new Error(`${label}.includeDirty must be a boolean`);
  }
  return {
    requester,
    worktreePath,
    baseRef,
    branch,
    ...(req.includeDirty === undefined ? {} : { includeDirty: req.includeDirty }),
  };
}

export function parseFleetGitBundlePullChunkRequest(value: unknown): FleetGitBundlePullChunkRequest {
  const label = "fleet git bundle pullChunk request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "transferId"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    transferId: transferIdArg(req.transferId, `${label}.transferId`),
  };
}

export function parseFleetGitBundlePullAbortRequest(value: unknown): FleetGitBundlePullAbortRequest {
  const label = "fleet git bundle pullAbort request";
  const req = objectValue(value, label);
  rejectUnknownKeys(req, ["requester", "transferId"], label);
  return {
    requester: parseFleetRequester(req.requester, `${label}.requester`),
    transferId: transferIdArg(req.transferId, `${label}.transferId`),
  };
}
