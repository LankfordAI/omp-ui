/**
 * Explicitly shared, session-scoped Kept artifacts: pure, browser-safe contract,
 * validators, canonical definition hashing, and key-level rebase/conflict evaluator.
 *
 * Deliberately contains ZERO `node:` imports (ADR-0002).
 */

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  ARTIFACT_LIMITS,
  artifactCanonicalJson,
  assertArtifactKey,
  validateArtifactJson,
  type ArtifactDefinition,
  type ArtifactFormat,
  type ArtifactJson,
  type ArtifactJsonObject,
  type ArtifactProvenance,
} from "./artifacts";

/** Opaque host-issued shared-artifact handle; never exposes the library artifactId UUID. */
export type SharedArtifactId = string; // "art_" + 32 lowercase hex
export type SharedArtifactEpoch = string; // UUIDv4, rotated on republish
export type SharedArtifactAccess = "view" | "interact";
export type SharedArtifactAuthorKind = "host" | "guest" | "member";
export type SharedArtifactRevisionStatus = "current" | "incompatible" | "deleted" | "disabled";

export const SHARED_ARTIFACT_ID_RE = /^art_[0-9a-f]{32}$/;
export const SHARED_ARTIFACT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const SHARED_ARTIFACT_MAX_PER_TAB = 16;
export const SHARED_ARTIFACT_MAX_HISTORY = 100;
export const SHARED_ARTIFACT_MAX_RECEIPTS = 256;
export const SHARED_ARTIFACT_MAX_PATCH_KEYS = 256;

export interface SharedArtifactAuthor {
  key: string; // "host" | "guest:<guestId>" | "person:<personId>"
  name: string;
  kind: SharedArtifactAuthorKind;
}

export const SHARED_ARTIFACT_HOST_AUTHOR: SharedArtifactAuthor = {
  key: "host",
  name: "Host",
  kind: "host",
};

/** Compact summary returned by shared-artifact:list and projected per caller (zero code/data bytes). */
export interface SharedArtifactGrant {
  shareArtifactId: SharedArtifactId;
  tabId: string;
  title: string;
  format: ArtifactFormat;
  managed: boolean;
  /** True only for managed OpenUI artifacts; false for HTML and document-only artifacts. */
  interactiveSupported: boolean;
  access: SharedArtifactAccess;
  revisionNumber: number;
  stateRevision: number;
  revisionStatus: SharedArtifactRevisionStatus;
  /** Owner-only hint: true when owner refreshed an approved dataset in the library after publication. */
  datasetsUpdateAvailable?: boolean;
  /** Owner-only hint: true when a newer library code revision exists than the published one. */
  revisionUpdateAvailable?: boolean;
  /** Owner-only metadata for matching published items back to Kept artifacts in the library. */
  artifactId?: string;
}

export interface SharedArtifactOwnerGrantEntry extends SharedArtifactGrant {
  principal: "guest" | "person";
  principalId: string;
}

/** Pre-publication disclosure payload (owner-only). Never sent to guests. */
export interface SharedArtifactPublishPreview {
  artifactId: string;
  title: string;
  format: ArtifactFormat;
  managed: boolean;
  interactiveSupported: boolean;
  unsupportedReason: string | null;
  codeRevisionId: string;
  revisionNumber: number;
  dataSnapshotId: string;
  stateRevision: number;
  definition: ArtifactDefinition | null;
  stateSummary: {
    keyCount: number;
    keys: string[];
    bytes: number;
    preview: ArtifactJsonObject;
  };
  datasets: Array<{
    id: string;
    title: string;
    schema: string;
    head: string;
    valueBytes: number;
    provenanceSourceLabel: string;
    provenanceCapturedAt: string | null;
  }>;
  existingShare: {
    shareArtifactId: SharedArtifactId;
    publishedRevisionNumber: number;
    approvedDatasetIds: string[];
    revisionMismatch: boolean;
    datasetsUpdateAvailable: boolean;
  } | null;
}

export interface SharedArtifactDatasetView {
  id: string;
  title: string;
  schema: string;
  value: ArtifactJson;
  provenance: Pick<ArtifactProvenance, "source" | "method" | "capturedAt" | "recordedAt" | "trust">;
}

export interface SharedArtifactKeyMeta {
  author: SharedArtifactAuthor;
  stateRevision: number;
  updatedAtMs: number;
}

export interface SharedArtifactEditEntry {
  stateRevision: number;
  dataSnapshotId: string;
  opId: string | null;
  author: SharedArtifactAuthor;
  changedKeys: string[];
  removedKeys: string[];
  updatedAtMs: number;
}

/** Full authorized view returned by shared-artifact:open and shared-artifact:sync. */
export interface SharedArtifactSnapshot {
  shareArtifactId: SharedArtifactId;
  tabId: string;
  title: string;
  epoch: SharedArtifactEpoch;
  format: ArtifactFormat;
  managed: boolean;
  interactiveSupported: boolean;
  unsupportedReason: string | null;
  access: SharedArtifactAccess;
  /** Code text: OpenUI program or raw HTML (guest renders HTML with scripts=false). */
  code: string;
  codeRevisionId: string;
  revisionNumber: number;
  dataSnapshotId: string;
  stateRevision: number;
  revisionStatus: SharedArtifactRevisionStatus;
  /** Newer revision number in library when revisionStatus === "incompatible". */
  latestRevisionNumber?: number;
  definition: ArtifactDefinition | null;
  state: ArtifactJsonObject;
  /** Strictly filtered to owner-approved datasets only. Unapproved datasets never appear. */
  datasets: Record<string, SharedArtifactDatasetView>;
  /** Count of declared datasets intentionally withheld by the owner (no IDs or schemas leaked). */
  withheldDatasetCount: number;
  keyAttribution: Record<string, SharedArtifactKeyMeta>;
  recentEdits: SharedArtifactEditEntry[];
  updatedAtMs: number;
}

export interface SharedArtifactBaseEntry {
  present: boolean;
  value?: ArtifactJson;
}

export interface SharedArtifactPatchOp {
  opId: string;
  epoch: SharedArtifactEpoch;
  baseCodeRevisionId: string;
  baseDataSnapshotId: string;
  baseStateRevision: number;
  set: ArtifactJsonObject;
  remove: string[];
  /** Prior accepted state of every key in keys(set) U remove at edit time. */
  base: Record<string, SharedArtifactBaseEntry>;
}

export interface SharedArtifactKeyConflict {
  key: string;
  expected: SharedArtifactBaseEntry;
  current: SharedArtifactBaseEntry;
  proposed: SharedArtifactBaseEntry;
  lastAuthor: SharedArtifactAuthor;
  updatedAtMs: number;
}

export type SharedArtifactPatchAck =
  | {
      status: "accepted";
      opId: string;
      idempotent: boolean;
      epoch: SharedArtifactEpoch;
      codeRevisionId: string;
      dataSnapshotId: string;
      stateRevision: number;
      state: ArtifactJsonObject;
      keyAttribution: Record<string, SharedArtifactKeyMeta>;
      edit: SharedArtifactEditEntry | null;
    }
  | {
      status: "conflict";
      opId: string;
      conflicts: SharedArtifactKeyConflict[];
      snapshot: SharedArtifactSnapshot;
    }
  | {
      status: "incompatible_revision";
      opId: string;
      message: string;
      currentEpoch: SharedArtifactEpoch;
      currentCodeRevisionId: string;
      currentRevisionNumber: number;
      revisionStatus: SharedArtifactRevisionStatus;
    };

export interface SharedArtifactSyncCursor {
  epoch: SharedArtifactEpoch;
  stateRevision: number;
  dataSnapshotId: string;
}

export interface SharedArtifactSyncResult {
  upToDate: boolean;
  snapshot: SharedArtifactSnapshot | null;
}

export type SharedArtifactOwnerEdit =
  | {
      kind: "publish";
      tabId: string;
      artifactId: string;
      expectedCodeRevisionId: string;
      expectedDataSnapshotId: string;
      approvedDatasetIds: string[];
      initialGrants: Array<{
        principal: "guest" | "person";
        principalId: string;
        access: SharedArtifactAccess;
      }>;
    }
  | {
      kind: "updatePublication";
      shareArtifactId: SharedArtifactId;
      expectedCodeRevisionId: string;
      expectedDataSnapshotId: string;
      approvedDatasetIds: string[];
    }
  | {
      kind: "grant";
      shareArtifactId: SharedArtifactId;
      principal: "guest" | "person";
      principalId: string;
      access: SharedArtifactAccess;
    }
  | {
      kind: "revoke";
      shareArtifactId: SharedArtifactId;
      principal: "guest" | "person";
      principalId: string;
    }
  | {
      kind: "unpublish";
      shareArtifactId: SharedArtifactId;
    };

export type SharedArtifactPatchEvaluation =
  | { kind: "conflict"; conflicts: SharedArtifactKeyConflict[] }
  | { kind: "noop" }
  | { kind: "apply"; set: ArtifactJsonObject; remove: string[] };

const encoder = new TextEncoder();

export function isSharedArtifactId(value: unknown): value is SharedArtifactId {
  return typeof value === "string" && SHARED_ARTIFACT_ID_RE.test(value);
}

export function isSharedArtifactUuid(value: unknown): value is string {
  return typeof value === "string" && SHARED_ARTIFACT_UUID_RE.test(value);
}

export function isSharedArtifactInteractive(format: ArtifactFormat, managed: boolean): boolean {
  return managed && format === "openui";
}

export function sharedArtifactUnsupportedReason(
  format: ArtifactFormat,
  managed: boolean,
): string | null {
  if (managed && format === "openui") return null;
  if (format === "html" && managed) {
    return "Static HTML preview in shared browsers (scripts disabled per ADR-0082; owner edits stream read-only state updates).";
  }
  if (format === "html") {
    return "Read-only static HTML preview (no managed state; scripts disabled per ADR-0082).";
  }
  return "Read-only artifact (no managed state).";
}

/**
 * Deterministic SHA-256 over canonical `{ format, definition }` so revision
 * compatibility checks do not depend on object key insertion order.
 */
export function computeSharedArtifactDefinitionHash(
  format: ArtifactFormat,
  definition: ArtifactDefinition | null,
): string {
  const canonical = artifactCanonicalJson({
    format,
    definition: definition as unknown as ArtifactJson,
  });
  return bytesToHex(sha256(encoder.encode(canonical)));
}

export function sharedArtifactBaseEntriesEqual(
  a: SharedArtifactBaseEntry,
  b: SharedArtifactBaseEntry,
): boolean {
  if (a.present !== b.present) return false;
  if (!a.present) return true;
  return artifactCanonicalJson(a.value ?? null) === artifactCanonicalJson(b.value ?? null);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates a `SharedArtifactPatchOp` shape and invariants independently of transport codecs.
 * Returns `null` when valid or a descriptive error string when invalid.
 */
export function validateSharedArtifactPatchOp(op: SharedArtifactPatchOp): string | null {
  if (!isPlainObject(op)) return "Patch op must be an object";
  if (!isSharedArtifactUuid(op.opId)) return "opId must be a UUID";
  if (!isSharedArtifactUuid(op.epoch)) return "epoch must be a UUID";
  if (!isSharedArtifactUuid(op.baseCodeRevisionId)) return "baseCodeRevisionId must be a UUID";
  if (!isSharedArtifactUuid(op.baseDataSnapshotId)) return "baseDataSnapshotId must be a UUID";
  if (!Number.isSafeInteger(op.baseStateRevision) || op.baseStateRevision < 0) {
    return "baseStateRevision must be a non-negative integer";
  }
  if (!isPlainObject(op.set)) return "set must be a plain JSON object";
  if (!Array.isArray(op.remove)) return "remove must be an array";
  if (!isPlainObject(op.base)) return "base must be a plain object";

  const setKeys = Object.keys(op.set);
  const removeSet = new Set<string>();
  const touchedKeys = new Set<string>();

  for (const key of setKeys) {
    try {
      assertArtifactKey(key);
    } catch {
      return `Invalid set key: ${key}`;
    }
    touchedKeys.add(key);
  }

  for (const key of op.remove) {
    if (typeof key !== "string") return "remove entries must be strings";
    try {
      assertArtifactKey(key);
    } catch {
      return `Invalid remove key: ${key}`;
    }
    if (removeSet.has(key)) return `Duplicate remove key: ${key}`;
    if (Object.prototype.hasOwnProperty.call(op.set, key)) {
      return `Key cannot appear in both set and remove: ${key}`;
    }
    removeSet.add(key);
    touchedKeys.add(key);
  }

  if (touchedKeys.size > SHARED_ARTIFACT_MAX_PATCH_KEYS) {
    return `Patch touches more than ${SHARED_ARTIFACT_MAX_PATCH_KEYS} keys`;
  }

  const baseKeys = Object.keys(op.base);
  if (baseKeys.length !== touchedKeys.size) {
    return "base keys must exactly match keys(set) U remove";
  }

  for (const key of baseKeys) {
    if (!touchedKeys.has(key)) {
      return `Unexpected base key: ${key}`;
    }
    const entry = op.base[key];
    if (!isPlainObject(entry) || typeof entry.present !== "boolean") {
      return `Invalid base entry for key: ${key}`;
    }
    if (entry.present) {
      if (!Object.prototype.hasOwnProperty.call(entry, "value")) {
        return `Missing base value for present key: ${key}`;
      }
      try {
        validateArtifactJson(entry.value, ARTIFACT_LIMITS.stateBytes);
      } catch (err) {
        return err instanceof Error ? err.message : `Invalid base value for key: ${key}`;
      }
    } else if (Object.prototype.hasOwnProperty.call(entry, "value") && entry.value !== undefined) {
      return `Absent base entry must not specify value for key: ${key}`;
    }
  }

  try {
    validateArtifactJson(op.set, ARTIFACT_LIMITS.stateBytes);
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid set payload";
  }

  return null;
}

/**
 * Pure key-level rebase & conflict evaluator.
 *
 * - Disjoint keys rebase cleanly onto `currentState`.
 * - Converged edits (another collaborator already wrote the identical proposed value) become a no-op.
 * - Contested keys (current value differs from both `op.base[k]` and proposed value) surface explicit
 *   `SharedArtifactKeyConflict` entries with attribution and abort the whole patch atomically.
 */
export function evaluateSharedArtifactPatch(
  currentState: ArtifactJsonObject,
  op: SharedArtifactPatchOp,
  keyAttribution: Readonly<Record<string, SharedArtifactKeyMeta>>,
  fallbackUpdatedAtMs: number,
): SharedArtifactPatchEvaluation {
  const touchedKeys = [...Object.keys(op.set), ...op.remove].sort();
  const conflicts: SharedArtifactKeyConflict[] = [];
  const effectiveSet: ArtifactJsonObject = {};
  const effectiveRemove: string[] = [];

  for (const key of touchedKeys) {
    const currentEntry: SharedArtifactBaseEntry = Object.prototype.hasOwnProperty.call(currentState, key)
      ? { present: true, value: currentState[key]! }
      : { present: false };
    const isSet = Object.prototype.hasOwnProperty.call(op.set, key);
    const proposedEntry: SharedArtifactBaseEntry = isSet
      ? { present: true, value: op.set[key]! }
      : { present: false };
    const expectedEntry = op.base[key] ?? { present: false };

    if (sharedArtifactBaseEntriesEqual(expectedEntry, currentEntry)) {
      if (!sharedArtifactBaseEntriesEqual(currentEntry, proposedEntry)) {
        if (isSet) {
          effectiveSet[key] = op.set[key]!;
        } else {
          effectiveRemove.push(key);
        }
      }
      continue;
    }

    if (sharedArtifactBaseEntriesEqual(currentEntry, proposedEntry)) {
      // Converged to the exact same value/absence concurrently — no conflict, nothing to write.
      continue;
    }

    const meta = keyAttribution[key];
    conflicts.push({
      key,
      expected: expectedEntry,
      current: currentEntry,
      proposed: proposedEntry,
      lastAuthor: meta?.author ?? SHARED_ARTIFACT_HOST_AUTHOR,
      updatedAtMs: meta?.updatedAtMs ?? fallbackUpdatedAtMs,
    });
  }

  if (conflicts.length > 0) {
    return { kind: "conflict", conflicts };
  }
  if (Object.keys(effectiveSet).length === 0 && effectiveRemove.length === 0) {
    return { kind: "noop" };
  }
  return { kind: "apply", set: effectiveSet, remove: effectiveRemove };
}

/**
 * Computes the minimal key-level patch op between `acceptedState` and `desiredState`.
 * Returns `null` when both states are canonically equal.
 */
export function buildSharedArtifactPatchOp(params: {
  opId: string;
  epoch: SharedArtifactEpoch;
  baseCodeRevisionId: string;
  baseDataSnapshotId: string;
  baseStateRevision: number;
  acceptedState: ArtifactJsonObject;
  desiredState: ArtifactJsonObject;
}): SharedArtifactPatchOp | null {
  const {
    opId,
    epoch,
    baseCodeRevisionId,
    baseDataSnapshotId,
    baseStateRevision,
    acceptedState,
    desiredState,
  } = params;
  const set: ArtifactJsonObject = {};
  const remove: string[] = [];
  const base: Record<string, SharedArtifactBaseEntry> = {};

  const allKeys = new Set([...Object.keys(acceptedState), ...Object.keys(desiredState)]);
  for (const key of [...allKeys].sort()) {
    const hadAccepted = Object.prototype.hasOwnProperty.call(acceptedState, key);
    const hasDesired = Object.prototype.hasOwnProperty.call(desiredState, key);
    if (hadAccepted && hasDesired) {
      if (artifactCanonicalJson(acceptedState[key]!) === artifactCanonicalJson(desiredState[key]!)) {
        continue;
      }
      set[key] = desiredState[key]!;
      base[key] = { present: true, value: acceptedState[key]! };
    } else if (hasDesired) {
      set[key] = desiredState[key]!;
      base[key] = { present: false };
    } else if (hadAccepted) {
      remove.push(key);
      base[key] = { present: true, value: acceptedState[key]! };
    }
  }

  if (Object.keys(set).length === 0 && remove.length === 0) {
    return null;
  }

  return {
    opId,
    epoch,
    baseCodeRevisionId,
    baseDataSnapshotId,
    baseStateRevision,
    set,
    remove,
    base,
  };
}

/**
 * Diffs two accepted state objects for host-side edit history attribution
 * (e.g., when the desktop owner edits an artifact directly in the library).
 */
export function diffSharedArtifactStates(
  previousState: ArtifactJsonObject,
  nextState: ArtifactJsonObject,
): { changedKeys: string[]; removedKeys: string[] } {
  const changedKeys: string[] = [];
  const removedKeys: string[] = [];
  const keys = new Set([...Object.keys(previousState), ...Object.keys(nextState)]);
  for (const key of [...keys].sort()) {
    const hadPrev = Object.prototype.hasOwnProperty.call(previousState, key);
    const hasNext = Object.prototype.hasOwnProperty.call(nextState, key);
    if (hasNext && (!hadPrev || artifactCanonicalJson(previousState[key]!) !== artifactCanonicalJson(nextState[key]!))) {
      changedKeys.push(key);
    } else if (hadPrev && !hasNext) {
      removedKeys.push(key);
    }
  }
  return { changedKeys, removedKeys };
}
