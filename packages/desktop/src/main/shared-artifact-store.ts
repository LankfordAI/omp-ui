/**
 * Host-only disk persistence for explicitly shared, session-scoped Kept artifacts.
 *
 * Every publication binding lives in `native-shared-artifacts/<shareArtifactId>.json`
 * (mode 0600, directory mode 0700) beside `native-shares.json` and `native-shared-docs/`.
 * `library.sqlite` stays at SCHEMA_VERSION = 1 and zero artifact bytes ever enter
 * `native-shares.json` or `state:changed`.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import {
  ARTIFACT_LIMITS,
  assertArtifactKey,
  validateArtifactJson,
  type ArtifactDefinition,
  type ArtifactFormat,
  type ArtifactJsonObject,
} from "@omp-ui/core/artifacts";
import {
  SHARED_ARTIFACT_MAX_HISTORY,
  SHARED_ARTIFACT_MAX_RECEIPTS,
  isSharedArtifactId,
  isSharedArtifactUuid,
  type SharedArtifactAccess,
  type SharedArtifactAuthor,
  type SharedArtifactEditEntry,
  type SharedArtifactEpoch,
  type SharedArtifactId,
  type SharedArtifactKeyMeta,
} from "@omp-ui/core/native-share-artifacts";

export interface StoredSharedArtifactOpReceipt {
  authorKey: string;
  dataSnapshotId: string;
  stateRevision: number;
  epoch: SharedArtifactEpoch;
  edit: SharedArtifactEditEntry | null;
  recordedAtMs: number;
}

export interface StoredSharedArtifact {
  shareArtifactId: SharedArtifactId;
  tabId: string;
  artifactId: string;
  title: string;
  epoch: SharedArtifactEpoch;
  publishedCodeRevisionId: string;
  publishedDataSnapshotId: string;
  publishedRevisionNumber: number;
  publishedFormat: ArtifactFormat;
  publishedManaged: boolean;
  publishedDefinitionHash: string;
  publishedDefinition: ArtifactDefinition | null;
  approvedDatasetIds: string[];
  approvedDatasetHeads: Record<string, string>;
  grants: Record<string, SharedArtifactAccess>;
  lastKnownDataSnapshotId: string;
  lastKnownStateRevision: number;
  lastKnownState: ArtifactJsonObject;
  keyAttribution: Record<string, SharedArtifactKeyMeta>;
  history: SharedArtifactEditEntry[];
  recentOpReceipts: Record<string, StoredSharedArtifactOpReceipt>;
  createdAtMs: number;
  updatedAtMs: number;
}

const SCHEMA_VERSION = 1;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

interface DiskSharedArtifact extends StoredSharedArtifact {
  schemaVersion: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isAuthor(value: unknown): value is SharedArtifactAuthor {
  if (!isPlainRecord(value)) return false;
  return (
    typeof value.key === "string" &&
    value.key.length > 0 &&
    typeof value.name === "string" &&
    (value.kind === "host" || value.kind === "guest" || value.kind === "member")
  );
}

function isDefinition(value: unknown): value is ArtifactDefinition {
  if (!isPlainRecord(value)) return false;
  if (value.protocolVersion !== 1 || typeof value.stateSchema !== "string") return false;
  if (!Array.isArray(value.datasets)) return false;
  for (const ds of value.datasets) {
    if (!isPlainRecord(ds)) return false;
    if (typeof ds.id !== "string" || typeof ds.title !== "string" || typeof ds.schema !== "string") {
      return false;
    }
    try {
      assertArtifactKey(ds.id);
    } catch {
      return false;
    }
  }
  return true;
}

function isGrants(value: unknown): value is Record<string, SharedArtifactAccess> {
  if (!isPlainRecord(value)) return false;
  for (const [key, access] of Object.entries(value)) {
    if (!key.startsWith("guest:") && !key.startsWith("person:")) return false;
    if (access !== "view" && access !== "interact") return false;
  }
  return true;
}

function isKeyMeta(value: unknown): value is SharedArtifactKeyMeta {
  if (!isPlainRecord(value)) return false;
  return (
    isAuthor(value.author) &&
    typeof value.stateRevision === "number" &&
    Number.isSafeInteger(value.stateRevision) &&
    value.stateRevision >= 0 &&
    typeof value.updatedAtMs === "number" &&
    Number.isFinite(value.updatedAtMs)
  );
}

function isEditEntry(value: unknown): value is SharedArtifactEditEntry {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.stateRevision !== "number" ||
    !Number.isSafeInteger(value.stateRevision) ||
    value.stateRevision < 0
  ) {
    return false;
  }
  if (!isSharedArtifactUuid(value.dataSnapshotId)) return false;
  if (value.opId !== null && !isSharedArtifactUuid(value.opId)) return false;
  if (!isAuthor(value.author)) return false;
  if (!Array.isArray(value.changedKeys) || !value.changedKeys.every((k) => typeof k === "string")) {
    return false;
  }
  if (!Array.isArray(value.removedKeys) || !value.removedKeys.every((k) => typeof k === "string")) {
    return false;
  }
  if (typeof value.updatedAtMs !== "number" || !Number.isFinite(value.updatedAtMs)) return false;
  return true;
}

function isOpReceipt(value: unknown): value is StoredSharedArtifactOpReceipt {
  if (!isPlainRecord(value)) return false;
  if (typeof value.authorKey !== "string" || value.authorKey.length === 0) return false;
  if (!isSharedArtifactUuid(value.dataSnapshotId)) return false;
  if (
    typeof value.stateRevision !== "number" ||
    !Number.isSafeInteger(value.stateRevision) ||
    value.stateRevision < 0
  ) {
    return false;
  }
  if (!isSharedArtifactUuid(value.epoch)) return false;
  if (value.edit !== null && !isEditEntry(value.edit)) return false;
  if (typeof value.recordedAtMs !== "number" || !Number.isFinite(value.recordedAtMs)) return false;
  return true;
}

export function parseStoredSharedArtifact(raw: unknown): StoredSharedArtifact | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.schemaVersion !== SCHEMA_VERSION) return null;
  if (!isSharedArtifactId(raw.shareArtifactId)) return null;
  if (typeof raw.tabId !== "string" || raw.tabId.length === 0) return null;
  if (!isSharedArtifactUuid(raw.artifactId)) return null;
  if (typeof raw.title !== "string") return null;
  if (!isSharedArtifactUuid(raw.epoch)) return null;
  if (!isSharedArtifactUuid(raw.publishedCodeRevisionId)) return null;
  if (!isSharedArtifactUuid(raw.publishedDataSnapshotId)) return null;
  if (
    typeof raw.publishedRevisionNumber !== "number" ||
    !Number.isSafeInteger(raw.publishedRevisionNumber) ||
    raw.publishedRevisionNumber < 1
  ) {
    return null;
  }
  if (raw.publishedFormat !== "openui" && raw.publishedFormat !== "html") return null;
  if (typeof raw.publishedManaged !== "boolean") return null;
  if (typeof raw.publishedDefinitionHash !== "string" || !SHA256_HEX_RE.test(raw.publishedDefinitionHash)) {
    return null;
  }
  if (raw.publishedDefinition !== null && !isDefinition(raw.publishedDefinition)) return null;
  if (!Array.isArray(raw.approvedDatasetIds)) return null;
  const approvedDatasetIds: string[] = [];
  for (const id of raw.approvedDatasetIds) {
    if (typeof id !== "string") return null;
    try {
      assertArtifactKey(id);
    } catch {
      return null;
    }
    approvedDatasetIds.push(id);
  }
  if (!isPlainRecord(raw.approvedDatasetHeads)) return null;
  const approvedDatasetHeads: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw.approvedDatasetHeads)) {
    if (typeof v !== "string" || v.length === 0) return null;
    try {
      assertArtifactKey(k);
    } catch {
      return null;
    }
    approvedDatasetHeads[k] = v;
  }
  if (!isGrants(raw.grants)) return null;
  if (!isSharedArtifactUuid(raw.lastKnownDataSnapshotId)) return null;
  if (
    typeof raw.lastKnownStateRevision !== "number" ||
    !Number.isSafeInteger(raw.lastKnownStateRevision) ||
    raw.lastKnownStateRevision < 0
  ) {
    return null;
  }
  if (!isPlainRecord(raw.lastKnownState)) return null;
  try {
    validateArtifactJson(raw.lastKnownState, ARTIFACT_LIMITS.stateBytes);
  } catch {
    return null;
  }
  if (!isPlainRecord(raw.keyAttribution)) return null;
  const keyAttribution: Record<string, SharedArtifactKeyMeta> = {};
  for (const [k, meta] of Object.entries(raw.keyAttribution)) {
    if (!isKeyMeta(meta)) return null;
    keyAttribution[k] = {
      author: { ...meta.author },
      stateRevision: meta.stateRevision,
      updatedAtMs: meta.updatedAtMs,
    };
  }
  if (!Array.isArray(raw.history)) return null;
  const history: SharedArtifactEditEntry[] = [];
  for (const entry of raw.history) {
    if (!isEditEntry(entry)) return null;
    history.push({
      ...entry,
      author: { ...entry.author },
      changedKeys: [...entry.changedKeys],
      removedKeys: [...entry.removedKeys],
    });
  }
  if (!isPlainRecord(raw.recentOpReceipts)) return null;
  const recentOpReceipts: Record<string, StoredSharedArtifactOpReceipt> = {};
  for (const [opId, receipt] of Object.entries(raw.recentOpReceipts)) {
    if (!isSharedArtifactUuid(opId) || !isOpReceipt(receipt)) return null;
    recentOpReceipts[opId] = {
      ...receipt,
      edit: receipt.edit
        ? {
            ...receipt.edit,
            author: { ...receipt.edit.author },
            changedKeys: [...receipt.edit.changedKeys],
            removedKeys: [...receipt.edit.removedKeys],
          }
        : null,
    };
  }
  if (typeof raw.createdAtMs !== "number" || !Number.isFinite(raw.createdAtMs)) return null;
  if (typeof raw.updatedAtMs !== "number" || !Number.isFinite(raw.updatedAtMs)) return null;

  return {
    shareArtifactId: raw.shareArtifactId,
    tabId: raw.tabId,
    artifactId: raw.artifactId,
    title: raw.title,
    epoch: raw.epoch,
    publishedCodeRevisionId: raw.publishedCodeRevisionId,
    publishedDataSnapshotId: raw.publishedDataSnapshotId,
    publishedRevisionNumber: raw.publishedRevisionNumber,
    publishedFormat: raw.publishedFormat,
    publishedManaged: raw.publishedManaged,
    publishedDefinitionHash: raw.publishedDefinitionHash,
    publishedDefinition: raw.publishedDefinition
      ? {
          protocolVersion: 1,
          stateSchema: raw.publishedDefinition.stateSchema,
          datasets: raw.publishedDefinition.datasets.map((d) => ({ ...d })),
        }
      : null,
    approvedDatasetIds,
    approvedDatasetHeads,
    grants: { ...raw.grants },
    lastKnownDataSnapshotId: raw.lastKnownDataSnapshotId,
    lastKnownStateRevision: raw.lastKnownStateRevision,
    lastKnownState: raw.lastKnownState as ArtifactJsonObject,
    keyAttribution,
    history: history.slice(-SHARED_ARTIFACT_MAX_HISTORY),
    recentOpReceipts: trimOpReceipts(recentOpReceipts),
    createdAtMs: raw.createdAtMs,
    updatedAtMs: raw.updatedAtMs,
  };
}

export function trimOpReceipts(
  receipts: Record<string, StoredSharedArtifactOpReceipt>,
): Record<string, StoredSharedArtifactOpReceipt> {
  const entries = Object.entries(receipts);
  if (entries.length <= SHARED_ARTIFACT_MAX_RECEIPTS) return { ...receipts };
  entries.sort((a, b) => a[1].recordedAtMs - b[1].recordedAtMs);
  const kept = entries.slice(entries.length - SHARED_ARTIFACT_MAX_RECEIPTS);
  return Object.fromEntries(kept);
}

export class SharedArtifactStore {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  get directory(): string {
    return this.#dir;
  }

  filePath(shareArtifactId: SharedArtifactId): string {
    return path.join(this.#dir, `${shareArtifactId}.json`);
  }

  save(binding: StoredSharedArtifact): void {
    const payload: DiskSharedArtifact = {
      schemaVersion: SCHEMA_VERSION,
      ...binding,
      history: binding.history.slice(-SHARED_ARTIFACT_MAX_HISTORY),
      recentOpReceipts: trimOpReceipts(binding.recentOpReceipts),
    };
    writeTextAtomic(this.filePath(binding.shareArtifactId), JSON.stringify(payload), 0o600);
  }

  load(shareArtifactId: SharedArtifactId): StoredSharedArtifact | null {
    if (!isSharedArtifactId(shareArtifactId)) return null;
    try {
      const text = fs.readFileSync(this.filePath(shareArtifactId), "utf8");
      const parsed = parseStoredSharedArtifact(JSON.parse(text));
      if (parsed === null || parsed.shareArtifactId !== shareArtifactId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  loadAll(eligibleTabIds?: ReadonlySet<string>): StoredSharedArtifact[] {
    const bindings: StoredSharedArtifact[] = [];
    let entries: string[];
    try {
      entries = fs.readdirSync(this.#dir);
    } catch {
      return bindings;
    }
    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const shareArtifactId = name.slice(0, -".json".length);
      if (!isSharedArtifactId(shareArtifactId)) continue;
      const loaded = this.load(shareArtifactId);
      if (loaded === null) continue;
      if (eligibleTabIds !== undefined && !eligibleTabIds.has(loaded.tabId)) continue;
      bindings.push(loaded);
    }
    return bindings;
  }

  delete(shareArtifactId: SharedArtifactId): void {
    if (!isSharedArtifactId(shareArtifactId)) return;
    try {
      fs.rmSync(this.filePath(shareArtifactId), { force: true });
    } catch {
      // Best-effort cleanup
    }
  }

  deleteAll(): void {
    fs.rmSync(this.#dir, { recursive: true, force: true });
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  /** Strict directory scan for inventory/purge: throws on unreadable dir or unrecognized files. */
  inspectDiskEntries(): Array<{ shareArtifactId: SharedArtifactId; size: number; mtimeMs: number }> {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.#dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
      throw new Error("Shared publications folder could not be read.", { cause: err });
    }
    const result: Array<{ shareArtifactId: SharedArtifactId; size: number; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        throw new Error("Shared publications folder contains unrecognized files.");
      }
      const shareArtifactId = entry.name.slice(0, -".json".length);
      if (!isSharedArtifactId(shareArtifactId)) {
        throw new Error("Shared publications folder contains unrecognized files.");
      }
      const stat = fs.statSync(path.join(this.#dir, entry.name));
      result.push({ shareArtifactId, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    return result;
  }

  pruneInvalid(eligibleTabIds: ReadonlySet<string>): string[] {
    const removed: string[] = [];
    let entries: string[];
    try {
      entries = fs.readdirSync(this.#dir);
    } catch {
      return removed;
    }
    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const shareArtifactId = name.slice(0, -".json".length);
      if (!isSharedArtifactId(shareArtifactId)) continue;
      const loaded = this.load(shareArtifactId);
      if (loaded !== null && eligibleTabIds.has(loaded.tabId)) continue;
      this.delete(shareArtifactId);
      removed.push(shareArtifactId);
    }
    return removed;
  }
}

export function mintSharedArtifactId(): SharedArtifactId {
  return `art_${crypto.randomBytes(16).toString("hex")}`;
}

export function mintSharedArtifactEpoch(): SharedArtifactEpoch {
  return crypto.randomUUID();
}
