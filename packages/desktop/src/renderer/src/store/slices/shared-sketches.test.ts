import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SharedSketchSnapshot } from "@omp-ui/core/native-share-sketches";
import type { SketchOp } from "@omp-ui/core/sketch";
import { h } from "../../test/store-harness";

const TAB = "tab-sketch";
const ID = `sk_${"a".repeat(32)}`;
const BOB = { key: "guest:bob", name: "Bob", kind: "guest" } as const;
const add = (id: string): SketchOp => ({
  type: "add",
  items: [{ id, z: 0, color: "red", width: "thin", kind: "pen", points: [1, 1] }],
});
const snapshot = (patch: Partial<SharedSketchSnapshot> = {}): SharedSketchSnapshot => ({
  sketchId: ID, tabId: TAB, number: 1, epoch: "e1", revision: 0, hasBase: false, width: 100, height: 100, items: [],
  ...patch,
});
const store = () => h.useStore.getState();
const shown = () => store().sharedSketchViews[ID]?.session.doc.items.map((item) => item.id);

beforeEach(() => {
  h.useStore.setState({
    sharedSketchesByTab: {}, sharedSketchOpenByTab: {}, sharedSketchViews: {}, sharedSketchErrors: {},
    sharedSketchPointers: {}, sharedArtifactPaneOpenByTab: {},
  });
  h.mockBackend.sharedSketchOpen.mockReset().mockResolvedValue(snapshot());
  h.mockBackend.sharedSketchList.mockReset().mockResolvedValue([{ sketchId: ID, tabId: TAB, number: 1 }]);
  h.mockBackend.sharedSketchEdit.mockReset();
});

describe("shared sketches slice", () => {
  it("keeps an edit made while offline and sends it after reconnecting", async () => {
    store().showSharedSketch(TAB, ID);
    await store().loadSharedSketch(TAB, ID);
    h.mockBackend.sharedSketchEdit.mockRejectedValueOnce(new Error("remote connection lost"));
    store().editSharedSketch(ID, add("mine"));
    await vi.waitFor(() => expect(h.mockBackend.sharedSketchEdit).toHaveBeenCalledTimes(1));
    expect(shown()).toEqual(["mine"]);
    h.mockBackend.sharedSketchEdit.mockResolvedValue({ epoch: "e1", revision: 1 });
    await store().resyncSharedSketches();
    await vi.waitFor(() => expect(h.mockBackend.sharedSketchEdit).toHaveBeenCalledTimes(2));
    const [first, second] = h.mockBackend.sharedSketchEdit.mock.calls;
    expect(second).toEqual(first);
    expect(store().sharedSketchErrors[ID]).toBeUndefined();
  });

  it("takes a refused edit back and says why", async () => {
    await store().loadSharedSketch(TAB, ID);
    h.mockBackend.sharedSketchEdit.mockRejectedValue(new Error("Forbidden"));
    store().editSharedSketch(ID, add("mine"));
    await vi.waitFor(() => expect(shown()).toEqual([]));
    expect(store().sharedSketchErrors[ID]).toBe("You don't have access to this sketch right now.");
  });

  it("reloads when an edit arrives during the first load", async () => {
    const first = Promise.withResolvers<SharedSketchSnapshot>();
    h.mockBackend.sharedSketchOpen.mockReset().mockReturnValueOnce(first.promise)
      .mockResolvedValue(snapshot({ revision: 1, items: [{ id: "theirs", z: 0, color: "red", width: "thin", kind: "pen", points: [1, 1] }] }));
    const loading = store().loadSharedSketch(TAB, ID);
    store().receiveSharedSketchEdit(ID, { epoch: "e1", revision: 1, opId: "x", op: add("theirs") });
    first.resolve(snapshot());
    await loading;
    expect(shown()).toEqual(["theirs"]);
  });

  it("closes the pane of a deleted sheet", async () => {
    store().showSharedSketch(TAB, ID);
    await store().loadSharedSketch(TAB, ID);
    h.mockBackend.sharedSketchList.mockResolvedValue([]);
    await store().refreshSharedSketches(TAB);
    expect(store().sharedSketchOpenByTab[TAB]).toBeUndefined();
    expect(store().sharedSketchViews[ID]).toBeUndefined();
  });

  it("shows other people's strokes until the finished mark arrives, and never its own", async () => {
    await store().loadSharedSketch(TAB, ID);
    const live = { x: 1, y: 1, mark: { id: "m", color: "red", width: "thin", kind: "pen", from: 0, points: [1, 1] } } as const;
    store().receiveSharedSketchPointer(ID, { key: "host", name: "Host", kind: "host" }, live);
    expect(store().sharedSketchPointers[ID]).toBeUndefined();
    store().receiveSharedSketchPointer(ID, BOB, live);
    expect(store().sharedSketchPointers[ID]?.[BOB.key]?.mark?.id).toBe("m");
    store().receiveSharedSketchEdit(ID, { epoch: "e1", revision: 1, opId: "x", op: add("m") });
    expect(store().sharedSketchPointers[ID]?.[BOB.key]).toMatchObject({ x: 1, mark: null });
    expect(shown()).toEqual(["m"]);
  });
});
