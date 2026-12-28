import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeSharedArtifactDefinitionHash,
  SHARED_ARTIFACT_HOST_AUTHOR,
  SHARED_ARTIFACT_MAX_HISTORY,
  SHARED_ARTIFACT_MAX_RECEIPTS,
} from "@omp-ui/core/native-share-artifacts";
import {
  SharedArtifactStore,
  mintSharedArtifactEpoch,
  mintSharedArtifactId,
  parseStoredSharedArtifact,
  type StoredSharedArtifact,
} from "./shared-artifact-store";

const dirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "omp-ui-shared-art-store-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

function sampleBinding(overrides: Partial<StoredSharedArtifact> = {}): StoredSharedArtifact {
  const definition = {
    protocolVersion: 1 as const,
    stateSchema: "{\"type\":\"object\"}",
    datasets: [{ id: "items", title: "Items", schema: "Item[]" }],
  };
  return {
    shareArtifactId: mintSharedArtifactId(),
    tabId: "tab-1",
    artifactId: "11111111-1111-4111-8111-111111111111",
    title: "Decision Board",
    epoch: mintSharedArtifactEpoch(),
    publishedCodeRevisionId: "22222222-2222-4222-8222-222222222222",
    publishedDataSnapshotId: "33333333-3333-4333-8333-333333333333",
    publishedRevisionNumber: 1,
    publishedFormat: "openui",
    publishedManaged: true,
    publishedDefinitionHash: computeSharedArtifactDefinitionHash("openui", definition),
    publishedDefinition: definition,
    approvedDatasetIds: ["items"],
    approvedDatasetHeads: { items: "head-1" },
    grants: { "guest:g-1": "interact", "person:p-1": "view" },
    lastKnownDataSnapshotId: "33333333-3333-4333-8333-333333333333",
    lastKnownStateRevision: 2,
    lastKnownState: { item_1: "ok" },
    keyAttribution: {
      item_1: {
        author: { key: "guest:g-1", name: "Alex", kind: "guest" },
        stateRevision: 2,
        updatedAtMs: 12345,
      },
    },
    history: [
      {
        stateRevision: 2,
        dataSnapshotId: "33333333-3333-4333-8333-333333333333",
        opId: "44444444-4444-4444-8444-444444444444",
        author: { key: "guest:g-1", name: "Alex", kind: "guest" },
        changedKeys: ["item_1"],
        removedKeys: [],
        updatedAtMs: 12345,
      },
    ],
    recentOpReceipts: {
      "44444444-4444-4444-8444-444444444444": {
        authorKey: "guest:g-1",
        dataSnapshotId: "33333333-3333-4333-8333-333333333333",
        stateRevision: 2,
        epoch: "55555555-5555-4555-8555-555555555555",
        edit: null,
        recordedAtMs: 12345,
      },
    },
    createdAtMs: 1000,
    updatedAtMs: 12345,
    ...overrides,
  };
}

describe("SharedArtifactStore", () => {
  it("persists bindings atomically with mode 0600 and preserves attribution and receipts across restarts", () => {
    const dir = path.join(makeDir(), "native-shared-artifacts");
    const store = new SharedArtifactStore(dir);
    const binding = sampleBinding();
    store.save(binding);

    if (process.platform !== "win32") {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(store.filePath(binding.shareArtifactId)).mode & 0o777).toBe(0o600);
    }

    const reloadedStore = new SharedArtifactStore(dir);
    const loaded = reloadedStore.load(binding.shareArtifactId);
    expect(loaded).toEqual(binding);
    expect(reloadedStore.loadAll()).toEqual([binding]);
  });

  it("rejects malformed or corrupt files without crashing boot", () => {
    const dir = path.join(makeDir(), "native-shared-artifacts");
    const store = new SharedArtifactStore(dir);
    const good = sampleBinding();
    store.save(good);

    const corruptId = mintSharedArtifactId();
    fs.writeFileSync(store.filePath(corruptId), "{not json", "utf8");

    const badSchemaId = mintSharedArtifactId();
    fs.writeFileSync(
      store.filePath(badSchemaId),
      JSON.stringify({ schemaVersion: 99, shareArtifactId: badSchemaId }),
      "utf8",
    );

    const mismatchedId = mintSharedArtifactId();
    fs.writeFileSync(
      store.filePath(mismatchedId),
      JSON.stringify({ schemaVersion: 1, ...good }),
      "utf8",
    );

    expect(store.load(corruptId)).toBeNull();
    expect(store.load(badSchemaId)).toBeNull();
    expect(store.load(mismatchedId)).toBeNull();
    expect(store.loadAll()).toEqual([good]);
    expect(parseStoredSharedArtifact({ schemaVersion: 1, shareArtifactId: "bad" })).toBeNull();
  });

  it("caps retained history and FIFO-evicts receipts at limits", () => {
    const dir = path.join(makeDir(), "native-shared-artifacts");
    const store = new SharedArtifactStore(dir);
    const history = Array.from({ length: SHARED_ARTIFACT_MAX_HISTORY + 25 }, (_, i) => ({
      stateRevision: i + 1,
      dataSnapshotId: "33333333-3333-4333-8333-333333333333",
      opId: null,
      author: SHARED_ARTIFACT_HOST_AUTHOR,
      changedKeys: ["k"],
      removedKeys: [],
      updatedAtMs: 1000 + i,
    }));
    const recentOpReceipts: StoredSharedArtifact["recentOpReceipts"] = {};
    for (let i = 0; i < SHARED_ARTIFACT_MAX_RECEIPTS + 20; i++) {
      const hex = i.toString(16).padStart(12, "0");
      const opId = `00000000-0000-4000-8000-${hex}`;
      recentOpReceipts[opId] = {
        authorKey: "guest:g-1",
        dataSnapshotId: "33333333-3333-4333-8333-333333333333",
        stateRevision: i,
        epoch: "55555555-5555-4555-8555-555555555555",
        edit: null,
        recordedAtMs: 1000 + i,
      };
    }
    const binding = sampleBinding({ history, recentOpReceipts });
    store.save(binding);

    const loaded = store.load(binding.shareArtifactId)!;
    expect(loaded.history).toHaveLength(SHARED_ARTIFACT_MAX_HISTORY);
    expect(loaded.history[0]!.stateRevision).toBe(26);
    expect(Object.keys(loaded.recentOpReceipts)).toHaveLength(SHARED_ARTIFACT_MAX_RECEIPTS);
    // Earliest 20 evicted, latest kept
    expect(loaded.recentOpReceipts["00000000-0000-4000-8000-000000000000"]).toBeUndefined();
    const lastHex = (SHARED_ARTIFACT_MAX_RECEIPTS + 19).toString(16).padStart(12, "0");
    expect(loaded.recentOpReceipts[`00000000-0000-4000-8000-${lastHex}`]).toBeDefined();
  });
});
