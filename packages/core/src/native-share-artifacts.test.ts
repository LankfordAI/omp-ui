import { describe, expect, it } from "vitest";
import type { ArtifactDefinition, ArtifactJsonObject } from "./artifacts";
import {
  SHARED_ARTIFACT_HOST_AUTHOR,
  buildSharedArtifactPatchOp,
  computeSharedArtifactDefinitionHash,
  diffSharedArtifactStates,
  evaluateSharedArtifactPatch,
  isSharedArtifactId,
  isSharedArtifactInteractive,
  isSharedArtifactUuid,
  sharedArtifactUnsupportedReason,
  validateSharedArtifactPatchOp,
  type SharedArtifactKeyMeta,
  type SharedArtifactPatchOp,
} from "./native-share-artifacts";

const EPOCH = "11111111-1111-4111-8111-111111111111";
const CODE_REV = "22222222-2222-4222-8222-222222222222";
const SNAP_ID = "33333333-3333-4333-8333-333333333333";
const OP_ID = "44444444-4444-4444-8444-444444444444";

describe("native-share-artifacts", () => {
  it("validates opaque ids, UUIDs, and interactive eligibility", () => {
    expect(isSharedArtifactId("art_" + "0a1b2c3d".repeat(4))).toBe(true);
    expect(isSharedArtifactId("art_short")).toBe(false);
    expect(isSharedArtifactId("doc_" + "a".repeat(32))).toBe(false);
    expect(isSharedArtifactId("art_" + "A".repeat(32))).toBe(false);
    expect(isSharedArtifactUuid(EPOCH)).toBe(true);
    expect(isSharedArtifactUuid("not-a-uuid")).toBe(false);

    expect(isSharedArtifactInteractive("openui", true)).toBe(true);
    expect(isSharedArtifactInteractive("openui", false)).toBe(false);
    expect(isSharedArtifactInteractive("html", true)).toBe(false);
    expect(isSharedArtifactInteractive("html", false)).toBe(false);
    expect(sharedArtifactUnsupportedReason("openui", true)).toBeNull();
    expect(sharedArtifactUnsupportedReason("html", true)).toContain("ADR-0082");
  });

  it("computes order-independent canonical definition hashes", () => {
    const defA: ArtifactDefinition = {
      protocolVersion: 1,
      stateSchema: "{\"type\":\"object\"}",
      datasets: [{ id: "tasks", title: "Tasks", schema: "Task[]" }],
    };
    const defB: ArtifactDefinition = {
      datasets: [{ schema: "Task[]", title: "Tasks", id: "tasks" }],
      stateSchema: "{\"type\":\"object\"}",
      protocolVersion: 1,
    };
    const defChanged: ArtifactDefinition = {
      protocolVersion: 1,
      stateSchema: "{\"type\":\"object\",\"required\":[\"a\"]}",
      datasets: [{ id: "tasks", title: "Tasks", schema: "Task[]" }],
    };
    expect(computeSharedArtifactDefinitionHash("openui", defA)).toBe(
      computeSharedArtifactDefinitionHash("openui", defB),
    );
    expect(computeSharedArtifactDefinitionHash("openui", defA)).not.toBe(
      computeSharedArtifactDefinitionHash("html", defA),
    );
    expect(computeSharedArtifactDefinitionHash("openui", defA)).not.toBe(
      computeSharedArtifactDefinitionHash("openui", defChanged),
    );
  });

  it("rebases disjoint key edits cleanly onto newer state", () => {
    const acceptedAtBase: ArtifactJsonObject = { item_1: "todo", item_2: "todo" };
    const op = buildSharedArtifactPatchOp({
      opId: OP_ID,
      epoch: EPOCH,
      baseCodeRevisionId: CODE_REV,
      baseDataSnapshotId: SNAP_ID,
      baseStateRevision: 5,
      acceptedState: acceptedAtBase,
      desiredState: { item_1: "todo", item_2: "hold" },
    });
    expect(op).not.toBeNull();
    expect(validateSharedArtifactPatchOp(op!)).toBeNull();

    // Another editor already updated item_1 -> "ok"
    const currentState: ArtifactJsonObject = { item_1: "ok", item_2: "todo" };
    const result = evaluateSharedArtifactPatch(currentState, op!, {}, 1000);
    expect(result).toEqual({
      kind: "apply",
      set: { item_2: "hold" },
      remove: [],
    });
  });

  it("surfaces explicit key-level conflict with last author when same key diverged", () => {
    const op = buildSharedArtifactPatchOp({
      opId: OP_ID,
      epoch: EPOCH,
      baseCodeRevisionId: CODE_REV,
      baseDataSnapshotId: SNAP_ID,
      baseStateRevision: 5,
      acceptedState: { item_1: "todo", item_2: "todo" },
      desiredState: { item_1: "no", item_2: "hold" },
    })!;

    const alice = { key: "guest:g1", name: "Alice", kind: "guest" as const };
    const attribution: Record<string, SharedArtifactKeyMeta> = {
      item_1: { author: alice, stateRevision: 6, updatedAtMs: 5555 },
    };
    const result = evaluateSharedArtifactPatch(
      { item_1: "ok", item_2: "todo" },
      op,
      attribution,
      1000,
    );
    expect(result.kind).toBe("conflict");
    if (result.kind === "conflict") {
      expect(result.conflicts).toEqual([
        {
          key: "item_1",
          expected: { present: true, value: "todo" },
          current: { present: true, value: "ok" },
          proposed: { present: true, value: "no" },
          lastAuthor: alice,
          updatedAtMs: 5555,
        },
      ]);
    }
  });

  it("handles key removal conflicts and converged no-ops accurately", () => {
    const removeOp = buildSharedArtifactPatchOp({
      opId: OP_ID,
      epoch: EPOCH,
      baseCodeRevisionId: CODE_REV,
      baseDataSnapshotId: SNAP_ID,
      baseStateRevision: 2,
      acceptedState: { note: "v1" },
      desiredState: {},
    })!;
    expect(removeOp.remove).toEqual(["note"]);
    expect(removeOp.base).toEqual({ note: { present: true, value: "v1" } });

    // Concurrent edit changed note -> "v2": removing it must conflict, not silently drop v2
    const conflictRes = evaluateSharedArtifactPatch({ note: "v2" }, removeOp, {}, 2000);
    expect(conflictRes.kind).toBe("conflict");
    if (conflictRes.kind === "conflict") {
      expect(conflictRes.conflicts[0]).toMatchObject({
        key: "note",
        expected: { present: true, value: "v1" },
        current: { present: true, value: "v2" },
        proposed: { present: false },
        lastAuthor: SHARED_ARTIFACT_HOST_AUTHOR,
      });
    }

    // Concurrent edit already removed note -> converges to noop
    const noopRes = evaluateSharedArtifactPatch({}, removeOp, {}, 2000);
    expect(noopRes).toEqual({ kind: "noop" });

    // Concurrent edit set same object value with different key order -> converges to noop
    const setOp = buildSharedArtifactPatchOp({
      opId: OP_ID,
      epoch: EPOCH,
      baseCodeRevisionId: CODE_REV,
      baseDataSnapshotId: SNAP_ID,
      baseStateRevision: 2,
      acceptedState: {},
      desiredState: { cfg: { b: 2, a: 1 } },
    })!;
    const converged = evaluateSharedArtifactPatch({ cfg: { a: 1, b: 2 } }, setOp, {}, 3000);
    expect(converged).toEqual({ kind: "noop" });
  });

  it("rejects malformed patch ops (mismatched base, overlapping set/remove, bad keys)", () => {
    const valid: SharedArtifactPatchOp = {
      opId: OP_ID,
      epoch: EPOCH,
      baseCodeRevisionId: CODE_REV,
      baseDataSnapshotId: SNAP_ID,
      baseStateRevision: 0,
      set: { score: 1 },
      remove: [],
      base: { score: { present: false } },
    };
    expect(validateSharedArtifactPatchOp(valid)).toBeNull();
    expect(validateSharedArtifactPatchOp({ ...valid, opId: "bad" })).not.toBeNull();
    expect(validateSharedArtifactPatchOp({ ...valid, base: {} })).not.toBeNull();
    expect(
      validateSharedArtifactPatchOp({
        ...valid,
        remove: ["score"],
      }),
    ).not.toBeNull();
    expect(
      validateSharedArtifactPatchOp({
        ...valid,
        set: { "bad key!": 1 },
        base: { "bad key!": { present: false } },
      }),
    ).not.toBeNull();
    expect(
      validateSharedArtifactPatchOp({
        ...valid,
        base: { score: { present: false, value: 99 } },
      }),
    ).not.toBeNull();
  });

  it("diffs states cleanly for host-side library edit attribution", () => {
    expect(
      diffSharedArtifactStates(
        { a: 1, b: { x: 1, y: 2 }, c: "gone" },
        { a: 1, b: { y: 2, x: 1 }, d: "new" },
      ),
    ).toEqual({
      changedKeys: ["d"],
      removedKeys: ["c"],
    });
  });
});
