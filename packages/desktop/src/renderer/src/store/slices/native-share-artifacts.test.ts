import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SharedArtifactGrant,
  SharedArtifactPatchAck,
  SharedArtifactPatchOp,
  SharedArtifactSnapshot,
} from "@omp-ui/core/native-share-artifacts";
import { h } from "../../test/store-harness";

const ART_ID = "art_" + "1".repeat(32);
const EPOCH = "11111111-1111-4111-8111-111111111111";
const CODE_REV = "22222222-2222-4222-8222-222222222222";
const SNAP_1 = "33333333-3333-4333-8333-333333333333";
const SNAP_2 = "44444444-4444-4444-8444-444444444444";

function makeGrant(overrides: Partial<SharedArtifactGrant> = {}): SharedArtifactGrant {
  return {
    shareArtifactId: ART_ID,
    tabId: "tab-1",
    title: "Sprint Board",
    format: "openui",
    managed: true,
    interactiveSupported: true,
    access: "interact",
    revisionNumber: 1,
    stateRevision: 1,
    revisionStatus: "current",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<SharedArtifactSnapshot> = {}): SharedArtifactSnapshot {
  return {
    shareArtifactId: ART_ID,
    tabId: "tab-1",
    title: "Sprint Board",
    epoch: EPOCH,
    format: "openui",
    managed: true,
    interactiveSupported: true,
    unsupportedReason: null,
    access: "interact",
    code: 'root = Card([TextContent("Board")])',
    codeRevisionId: CODE_REV,
    revisionNumber: 1,
    dataSnapshotId: SNAP_1,
    stateRevision: 1,
    revisionStatus: "current",
    definition: { protocolVersion: 1, stateSchema: "{}", datasets: [] },
    state: { item_1: "todo", item_2: "todo" },
    datasets: {},
    withheldDatasetCount: 0,
    keyAttribution: {},
    recentEdits: [],
    updatedAtMs: 1000,
    ...overrides,
  };
}

describe("SharedArtifactsSlice", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.useStore.setState({
      sharedArtifactGrantsByTab: {},
      sharedArtifactOwnerGrantsByTab: {},
      sharedArtifactById: {},
      sharedArtifactLocalById: {},
      sharedArtifactPaneOpenByTab: {},
    });
  });

  it("handles conflict surfacing and explicit Keep accepted vs Apply mine resolution", async () => {
    const initial = makeSnapshot();
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(initial);
    h.mockBackend.sharedArtifactSubscribe.mockResolvedValue({ ok: true });

    await h.useStore.getState().openSharedArtifact("tab-1", ART_ID);
    expect(h.useStore.getState().sharedArtifactById[ART_ID]?.state).toEqual({
      item_1: "todo",
      item_2: "todo",
    });

    const conflictingSnapshot = makeSnapshot({
      dataSnapshotId: SNAP_2,
      stateRevision: 2,
      state: { item_1: "done-by-alice", item_2: "todo" },
    });
    h.mockBackend.sharedArtifactPatchState.mockResolvedValueOnce({
      status: "conflict",
      opId: "op-1",
      conflicts: [
        {
          key: "item_1",
          expected: { present: true, value: "todo" },
          current: { present: true, value: "done-by-alice" },
          proposed: { present: true, value: "mine" },
          lastAuthor: { key: "guest:alice", name: "Alice", kind: "guest" },
          updatedAtMs: 2000,
        },
      ],
      snapshot: conflictingSnapshot,
    });

    await h.useStore
      .getState()
      .submitSharedArtifactState("tab-1", ART_ID, { item_1: "mine", item_2: "todo" });

    const afterConflict = h.useStore.getState().sharedArtifactLocalById[ART_ID]!;
    expect(afterConflict.status).toBe("conflict");
    expect(afterConflict.conflicts).toHaveLength(1);
    expect(afterConflict.pendingOp?.set).toEqual({ item_1: "mine" });

    // Apply mine sends a fresh opId anchored on SNAP_2 with base="done-by-alice"
    h.mockBackend.sharedArtifactPatchState.mockImplementationOnce(async (_t: string, _id: string, rawOp: unknown) => {
      const op = rawOp as SharedArtifactPatchOp;
      expect(op.baseDataSnapshotId).toBe(SNAP_2);
      expect(op.base.item_1).toEqual({ present: true, value: "done-by-alice" });
      expect(op.set).toEqual({ item_1: "mine" });
      return {
        status: "accepted",
        opId: op.opId,
        idempotent: false,
        epoch: EPOCH,
        codeRevisionId: CODE_REV,
        dataSnapshotId: "55555555-5555-4555-8555-555555555555",
        stateRevision: 3,
        state: { item_1: "mine", item_2: "todo" },
        keyAttribution: {},
        edit: null,
      } satisfies SharedArtifactPatchAck;
    });

    await h.useStore.getState().resolveSharedArtifactConflict("tab-1", ART_ID, "apply_mine");
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.status).toBe("saved");
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.conflicts).toEqual([]);
    expect(h.useStore.getState().sharedArtifactById[ART_ID]!.state.item_1).toBe("mine");
  });

  it("preserves pending op across transient disconnect and replays original opId on reconnect", async () => {
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot());
    h.mockBackend.sharedArtifactSubscribe.mockResolvedValue({ ok: true });
    h.mockBackend.sharedArtifactList.mockResolvedValue([makeGrant()]);
    h.mockBackend.sharedArtifactSync.mockResolvedValue({ upToDate: true, snapshot: null });

    await h.useStore.getState().openSharedArtifact("tab-1", ART_ID);

    // First attempt fails with transient network error -> pendingOp preserved
    h.mockBackend.sharedArtifactPatchState.mockRejectedValueOnce(new Error("WebSocket disconnected"));
    await h.useStore
      .getState()
      .submitSharedArtifactState("tab-1", ART_ID, { item_1: "offline-edit", item_2: "todo" });

    const preserved = h.useStore.getState().sharedArtifactLocalById[ART_ID]!.pendingOp;
    expect(preserved).not.toBeNull();
    const originalOpId = preserved!.opId;

    // Reconnect replays the exact original opId
    h.mockBackend.sharedArtifactPatchState.mockImplementationOnce(async (_t: string, _id: string, rawOp: unknown) => {
      const op = rawOp as SharedArtifactPatchOp;
      expect(op.opId).toBe(originalOpId);
      return {
        status: "accepted",
        opId: op.opId,
        idempotent: true,
        epoch: EPOCH,
        codeRevisionId: CODE_REV,
        dataSnapshotId: SNAP_2,
        stateRevision: 2,
        state: { item_1: "offline-edit", item_2: "todo" },
        keyAttribution: {},
        edit: null,
      };
    });

    await h.useStore.getState().resyncSharedArtifactsAfterReconnect();
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.pendingOp).toBeNull();
    expect(h.useStore.getState().sharedArtifactById[ART_ID]!.state.item_1).toBe("offline-edit");
  });

  it("pauses on incompatible revision and purges cached code/state/datasets on revocation", async () => {
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot());
    h.mockBackend.sharedArtifactSubscribe.mockResolvedValue({ ok: true });
    h.mockBackend.sharedArtifactSync.mockResolvedValue({
      upToDate: false,
      snapshot: makeSnapshot({ revisionStatus: "incompatible", latestRevisionNumber: 2 }),
    });

    await h.useStore.getState().openSharedArtifact("tab-1", ART_ID);

    h.mockBackend.sharedArtifactPatchState.mockResolvedValueOnce({
      status: "incompatible_revision",
      opId: "op-2",
      message: "Paused: host accepted v2",
      currentEpoch: EPOCH,
      currentCodeRevisionId: "66666666-6666-4666-8666-666666666666",
      currentRevisionNumber: 2,
      revisionStatus: "incompatible",
    });

    await h.useStore
      .getState()
      .submitSharedArtifactState("tab-1", ART_ID, { item_1: "blocked", item_2: "todo" });

    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.status).toBe("incompatible");
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.incompatibleMessage).toContain("v2");

    // Revocation clears cached snapshot and marks revoked
    h.useStore.getState().handleSharedArtifactRevoked("tab-1", ART_ID, "artifact-access-revoked");
    expect(h.useStore.getState().sharedArtifactById[ART_ID]).toBeUndefined();
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.status).toBe("revoked");
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.revokedReason).toBe(
      "artifact-access-revoked",
    );
  });

  it("does not misclassify transient errors mentioning 'ended' as revocations and cancels stale subscribe(true) on rapid close", async () => {
    h.mockBackend.sharedArtifactOpen.mockResolvedValue(makeSnapshot());
    h.mockBackend.sharedArtifactSubscribe.mockResolvedValue({ ok: true });

    await h.useStore.getState().openSharedArtifact("tab-1", ART_ID);

    // Transient error containing the word "ended" must preserve pendingOp instead of marking revoked
    h.mockBackend.sharedArtifactPatchState.mockRejectedValueOnce(
      new Error("Stream ended unexpectedly"),
    );
    await h.useStore
      .getState()
      .submitSharedArtifactState("tab-1", ART_ID, { item_1: "keep-me", item_2: "todo" });
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.status).not.toBe("revoked");
    expect(h.useStore.getState().sharedArtifactLocalById[ART_ID]!.pendingOp).not.toBeNull();

    // openSharedArtifact subscribes BEFORE open to prevent missed updates, and releases
    // subscribe(false) if closed while open is still in-flight.
    vi.clearAllMocks();
    const callOrder: string[] = [];
    let resolveOpen!: (snap: SharedArtifactSnapshot | null) => void;
    h.mockBackend.sharedArtifactSubscribe.mockImplementation(async (_t, _id, sub) => {
      callOrder.push(`sub:${sub}`);
      return { ok: true as const };
    });
    h.mockBackend.sharedArtifactOpen.mockImplementationOnce(() => {
      callOrder.push("open");
      return new Promise<SharedArtifactSnapshot | null>((resolve) => { resolveOpen = resolve; });
    });

    const openPromise = h.useStore.getState().openSharedArtifact("tab-1", ART_ID);
    await Promise.resolve();
    await h.useStore.getState().closeSharedArtifactSubscription("tab-1", ART_ID);
    resolveOpen(makeSnapshot());
    await openPromise;

    expect(callOrder[0]).toBe("sub:true");
    expect(callOrder[1]).toBe("open");
    expect(callOrder[callOrder.length - 1]).toBe("sub:false");
  });
});
