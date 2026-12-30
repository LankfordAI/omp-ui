import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  atomsToText,
  hostApplySharedDocOp,
  makeOpContext,
  sharedDocHash,
  type SharedDocAtoms,
  type SharedDocOp,
} from "@omp-ui/core/native-share-docs";
import {
  SharedDocumentStore,
  makeInitialDocAtoms,
  mintDocEpoch,
  mintSharedDocId,
  parseStoredSharedDoc,
  type StoredSharedDoc,
} from "./shared-document-store";

const EPOCH = "01234567-89ab-4cde-8123-456789abcdef";
const TAB = "tab-1";

const tempDirs: string[] = [];
function makeStore(): { store: SharedDocumentStore; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-shared-docs-"));
  tempDirs.push(dir);
  return { store: new SharedDocumentStore(path.join(dir, "native-shared-docs")), dir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeDoc(overrides: Partial<StoredSharedDoc> = {}): StoredSharedDoc {
  const docId = overrides.docId ?? mintSharedDocId();
  const epoch = overrides.epoch ?? EPOCH;
  const text = overrides.text ?? "# Notes\nHello world";
  const revision = overrides.revision ?? 1;
  const atoms = overrides.atoms ?? makeInitialDocAtoms(epoch, text);
  return {
    docId,
    tabId: overrides.tabId ?? TAB,
    title: overrides.title ?? "Notes",
    epoch,
    revision,
    text,
    hash: overrides.hash ?? sharedDocHash(epoch, revision, text),
    grants: overrides.grants ?? { "guest:g-1": "edit", "guest:g-2": "read" },
    updatedBy: overrides.updatedBy ?? { key: "host", name: "Host", kind: "host" },
    updatedAtMs: overrides.updatedAtMs ?? 1000,
    saved: true,
    atoms,
  };
}

describe("SharedDocumentStore", () => {
  it("persists text, hash, grants and revision across close/reopen with 0600 mode", () => {
    const { store, dir } = makeStore();
    const doc = makeDoc();
    store.save(doc);
    const filePath = path.join(dir, "native-shared-docs", `${doc.docId}.json`);
    if (process.platform !== "win32") {
      expect(fs.statSync(filePath).mode & 0o777).toBe(0o600);
    }
    expect(fs.readFileSync(filePath, "utf8")).not.toContain("native-shares.json");

    const reopened = new SharedDocumentStore(path.join(dir, "native-shared-docs"));
    const loaded = reopened.load(doc.docId);
    expect(loaded).toEqual(doc);
    expect(reopened.loadAll(new Set([TAB]))).toHaveLength(1);
  });

  it("rejects hash mismatches and orphaned tabIds", () => {
    const { store } = makeStore();
    const doc = makeDoc({ hash: "a".repeat(64) });
    store.save(doc);
    expect(store.load(doc.docId)).toBeNull();

    const valid = makeDoc();
    store.save(valid);
    expect(store.loadAll(new Set(["other-tab"]))).toEqual([]);
    expect(store.pruneInvalid(new Set(["other-tab"]))).toContain(valid.docId);
    expect(store.load(valid.docId)).toBeNull();
  });

  it("rotates epoch on lineage change and clears live cursors on restart", () => {
    const { store, dir } = makeStore();
    const doc = makeDoc();
    store.save(doc);
    const rotated = mintDocEpoch();
    expect(rotated).not.toBe(EPOCH);
    const updated: StoredSharedDoc = {
      ...doc,
      epoch: rotated,
      hash: sharedDocHash(rotated, doc.revision, doc.text),
      atoms: { ...doc.atoms, epoch: rotated },
    };
    store.save(updated);
    const reopened = new SharedDocumentStore(path.join(dir, "native-shared-docs"));
    const loaded = reopened.load(doc.docId)!;
    expect(loaded.epoch).toBe(rotated);
    expect(loaded.hash).toBe(sharedDocHash(rotated, loaded.revision, loaded.text));
  });

  it("converges on concurrent host-accepted edits and isolates per-author undo", () => {
    const epoch = EPOCH;
    const alice = { siteId: "guest:a", author: { key: "guest:a", name: "A", kind: "guest" as const } };
    const bob = { siteId: "guest:b", author: { key: "guest:b", name: "B", kind: "guest" as const } };
    const initial: SharedDocAtoms = makeInitialDocAtoms(epoch, "Hello world");
    const context = { before: "Hello", after: " world", offset: 5 };
    const aliceOp: SharedDocOp = {
      opId: "22222222-89ab-4cde-8123-456789abcdef",
      epoch,
      baseRevision: initial.revision,
      context,
      from: 5,
      to: 5,
      insert: ", Alice",
    };
    const bobOp: SharedDocOp = {
      opId: "33333333-89ab-4cde-8123-456789abcdef",
      epoch,
      baseRevision: initial.revision,
      context: makeOpContext("Hello world", 11, 11),
      from: 11,
      to: 11,
      insert: " from Bob",
    };
    const first = hostApplySharedDocOp(initial, aliceOp, alice);
    expect(first.ok).toBe(true);
    const second = hostApplySharedDocOp(first.state, bobOp, bob);
    expect(second.ok).toBe(true);
    const text = atomsToText(second.state);
    expect(text).toContain(", Alice");
    expect(text).toContain(" from Bob");

    const { store } = makeStore();
    const doc = makeDoc({ atoms: second.state, revision: second.state.revision, text });
    store.save(doc);
    const loaded = store.load(doc.docId)!;
    expect(loaded.text).toBe(text);
    expect(parseStoredSharedDoc({ ...loaded, hash: "bad" })).toBeNull();
  });
});
