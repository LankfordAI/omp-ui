/**
 * Host-only disk persistence for explicitly shared session documents.
 *
 * Every document lives in `native-shared-docs/<docId>.json` (mode 0600) beside
 * `native-shares.json`; no document bytes ever enter `native-shares.json`,
 * `state:changed`, or any owner-independent cache.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { writeTextAtomic } from "@omp-ui/core/atomic-write";
import {
  atomsToText,
  emptyAtoms,
  isDocEpoch,
  isSharedDocHash,
  isSharedDocId,
  sharedDocHash,
  type DocAuthor,
  type DocEpoch,
  type SharedDocAccess,
  type SharedDocAtoms,
  type SharedDocId,
  type SharedDocRevision,
} from "@omp-ui/core/native-share-docs";

export interface StoredSharedDoc {
  docId: SharedDocId;
  tabId: string;
  title: string;
  epoch: DocEpoch;
  revision: number;
  text: string;
  hash: string;
  grants: Record<string, SharedDocAccess>;
  updatedBy: DocAuthor;
  updatedAtMs: number;
  saved: boolean;
  atoms: SharedDocAtoms;
  undoMeta?: Record<string, unknown>;
}

const SCHEMA_VERSION = 1;

interface DiskDocument {
  schemaVersion: number;
  docId: SharedDocId;
  tabId: string;
  title: string;
  epoch: DocEpoch;
  revision: number;
  text: string;
  hash: string;
  grants: Record<string, SharedDocAccess>;
  updatedBy: DocAuthor;
  updatedAtMs: number;
  atoms: SharedDocAtoms;
  undoMeta?: Record<string, unknown>;
}

function isAuthor(value: unknown): value is DocAuthor {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Record<string, unknown>;
  return (
    typeof raw.key === "string" &&
    typeof raw.name === "string" &&
    (raw.kind === "host" || raw.kind === "guest" || raw.kind === "member")
  );
}

function validGrants(value: unknown): value is Record<string, SharedDocAccess> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return Object.values(value).every((v) => v === "read" || v === "edit");
}

function validAtoms(value: unknown, epoch: DocEpoch, text: string): value is SharedDocAtoms {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Record<string, unknown>;
  if (raw.epoch !== epoch || !Array.isArray(raw.atoms)) return false;
  if (atomsToText(raw as unknown as SharedDocAtoms) !== text) return false;
  return true;
}

export function parseStoredSharedDoc(raw: unknown): StoredSharedDoc | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== SCHEMA_VERSION) return null;
  if (!isSharedDocId(doc.docId) || typeof doc.tabId !== "string" || doc.tabId.length === 0) return null;
  if (typeof doc.title !== "string" || !isDocEpoch(doc.epoch)) return null;
  if (typeof doc.revision !== "number" || !Number.isSafeInteger(doc.revision) || doc.revision < 0) return null;
  if (typeof doc.text !== "string" || typeof doc.hash !== "string" || !isSharedDocHash(doc.hash)) return null;
  if (doc.hash !== sharedDocHash(doc.epoch, doc.revision, doc.text)) return null;
  if (!validGrants(doc.grants) || !isAuthor(doc.updatedBy)) return null;
  if (typeof doc.updatedAtMs !== "number" || !Number.isFinite(doc.updatedAtMs)) return null;
  if (!validAtoms(doc.atoms, doc.epoch, doc.text)) return null;
  const undoMeta = doc.undoMeta === undefined ? undefined :
    typeof doc.undoMeta === "object" && doc.undoMeta !== null && !Array.isArray(doc.undoMeta)
      ? doc.undoMeta as Record<string, unknown>
      : undefined;
  return {
    docId: doc.docId,
    tabId: doc.tabId,
    title: doc.title,
    epoch: doc.epoch,
    revision: doc.revision,
    text: doc.text,
    hash: doc.hash,
    grants: { ...doc.grants },
    updatedBy: doc.updatedBy,
    updatedAtMs: doc.updatedAtMs,
    saved: true,
    atoms: doc.atoms,
    ...(undoMeta !== undefined ? { undoMeta } : {}),
  };
}

export class SharedDocumentStore {
  readonly #dir: string;

  constructor(dir: string) {
    this.#dir = dir;
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  get directory(): string {
    return this.#dir;
  }

  filePath(docId: SharedDocId): string {
    return path.join(this.#dir, `${docId}.json`);
  }

  save(doc: StoredSharedDoc): void {
    const payload: DiskDocument = {
      schemaVersion: SCHEMA_VERSION,
      docId: doc.docId,
      tabId: doc.tabId,
      title: doc.title,
      epoch: doc.epoch,
      revision: doc.revision,
      text: doc.text,
      hash: doc.hash,
      grants: doc.grants,
      updatedBy: doc.updatedBy,
      updatedAtMs: doc.updatedAtMs,
      atoms: doc.atoms,
      ...(doc.undoMeta !== undefined ? { undoMeta: doc.undoMeta } : {}),
    };
    writeTextAtomic(this.filePath(doc.docId), JSON.stringify(payload), 0o600);
  }

  load(docId: SharedDocId): StoredSharedDoc | null {
    if (!isSharedDocId(docId)) return null;
    try {
      const text = fs.readFileSync(this.filePath(docId), "utf8");
      return parseStoredSharedDoc(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** Loads all valid documents; rejects hash mismatches and orphaned files. */
  loadAll(eligibleTabIds?: ReadonlySet<string>): StoredSharedDoc[] {
    const docs: StoredSharedDoc[] = [];
    let entries: string[];
    try {
      entries = fs.readdirSync(this.#dir);
    } catch {
      return docs;
    }
    for (const name of entries) {
      if (!name.endsWith(".json")) continue;
      const docId = name.slice(0, -".json".length);
      if (!isSharedDocId(docId)) continue;
      const doc = this.load(docId);
      if (doc === null) continue;
      if (doc.tabId !== docId && doc.tabId.length === 0) continue;
      if (eligibleTabIds !== undefined && !eligibleTabIds.has(doc.tabId)) continue;
      docs.push(doc);
    }
    return docs;
  }

  delete(docId: SharedDocId): void {
    if (!isSharedDocId(docId)) return;
    try {
      fs.rmSync(this.filePath(docId), { force: true });
    } catch {
      // Best-effort cleanup on shutdown.
    }
  }

  deleteAll(): void {
    fs.rmSync(this.#dir, { recursive: true, force: true });
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
  }

  /** Strict directory scan for inventory/purge: throws on unreadable dir or unrecognized files. */
  inspectDiskEntries(): Array<{ docId: SharedDocId; size: number; mtimeMs: number }> {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.#dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
      throw new Error("Shared documents folder could not be read.", { cause: err });
    }
    const result: Array<{ docId: SharedDocId; size: number; mtimeMs: number }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) {
        throw new Error("Shared documents folder contains unrecognized files.");
      }
      const docId = entry.name.slice(0, -".json".length);
      if (!isSharedDocId(docId)) {
        throw new Error("Shared documents folder contains unrecognized files.");
      }
      const stat = fs.statSync(path.join(this.#dir, entry.name));
      result.push({ docId, size: stat.size, mtimeMs: stat.mtimeMs });
    }
    return result;
  }

  /** Removes files whose hash, id, or tabId fails validation or is no longer eligible. */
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
      const docId = name.slice(0, -".json".length);
      const doc = this.load(docId);
      if (doc !== null && eligibleTabIds.has(doc.tabId)) continue;
      this.delete(docId);
      removed.push(docId);
    }
    return removed;
  }
}

export function mintSharedDocId(): SharedDocId {
  return `doc_${crypto.randomBytes(16).toString("hex")}`;
}

export function mintDocEpoch(): DocEpoch {
  return crypto.randomUUID();
}

export function makeInitialDocAtoms(epoch: DocEpoch, text: string): SharedDocAtoms {
  const state = emptyAtoms(epoch);
  if (text.length === 0) return state;
  return {
    epoch,
    revision: 1,
    lamport: 1,
    atoms: Array.from({ length: text.length }, (_, index) => ({
      id: [1, "host", index] as const,
      ch: text[index]!,
      deleted: false,
      author: "host",
      groupId: null,
    })),
  };
}

export function toSharedDocRevision(doc: StoredSharedDoc): SharedDocRevision {
  return {
    docId: doc.docId,
    epoch: doc.epoch,
    revision: doc.revision,
    text: doc.text,
    hash: doc.hash,
    saved: doc.saved,
    updatedBy: doc.updatedBy,
    updatedAtMs: doc.updatedAtMs,
  };
}
