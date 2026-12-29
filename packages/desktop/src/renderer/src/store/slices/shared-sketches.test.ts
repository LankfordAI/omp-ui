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
    canvasByTab: {},
    privateSheetsByTab: {},
    sharedSketchesByTab: {},
    sharedSketchViews: {},
    sharedSketchErrors: {},
    sharedSketchPointers: {},
    sharedSketchActivityByTab: {},
    sharedSketchPreviewTick: {},
    sharedArtifactPaneOpenByTab: {},
  });
  h.mockBackend.sharedSketchOpen.mockReset().mockResolvedValue(snapshot());
  h.mockBackend.sharedSketchList.mockReset().mockResolvedValue([{ sketchId: ID, tabId: TAB, number: 1 }]);
  h.mockBackend.sharedSketchEdit.mockReset();
});

describe("shared sketches and canvas slice", () => {
  it("opens a blank private canvas on first click, retains selection across hide, and toggles focus", () => {
    store().openCanvas(TAB);
    const first = store().canvasByTab[TAB];
    expect(first?.layout).toBe("beside");
    expect(first?.selected?.kind).toBe("private");

    store().setCanvasFocus(TAB, true);
    expect(store().canvasByTab[TAB]?.layout).toBe("focus");

    store().hideCanvas(TAB);
    expect(store().canvasByTab[TAB]).toEqual({ selected: first!.selected, layout: "hidden" });

    store().openCanvas(TAB);
    expect(store().canvasByTab[TAB]).toEqual({ selected: first!.selected, layout: "beside" });
  });

  it("keeps an edit made while offline and sends it after reconnecting", async () => {
    store().openCanvas(TAB, { kind: "shared", id: ID });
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
    expect(store().sharedSketchErrors[ID]).toBe("You don't have access to this canvas right now.");
  });

  it("reloads when an edit arrives during the first load", async () => {
    const first = Promise.withResolvers<SharedSketchSnapshot>();
    h.mockBackend.sharedSketchOpen.mockReset().mockReturnValueOnce(first.promise)
      .mockResolvedValue(snapshot({ revision: 1, items: [{ id: "theirs", z: 0, color: "red", width: "thin", kind: "pen", points: [1, 1] }] }));
    const loading = store().loadSharedSketch(TAB, ID);
    store().receiveSharedSketchEdit(TAB, ID, { epoch: "e1", revision: 1, opId: "x", op: add("theirs") });
    first.resolve(snapshot());
    await loading;
    expect(shown()).toEqual(["theirs"]);
  });

  it("closes the pane and forgets selection of a deleted shared sheet", async () => {
    store().openCanvas(TAB, { kind: "shared", id: ID });
    await store().loadSharedSketch(TAB, ID);
    h.mockBackend.sharedSketchList.mockResolvedValue([]);
    await store().refreshSharedSketches(TAB);
    expect(store().canvasByTab[TAB]).toEqual({ selected: null, layout: "hidden" });
    expect(store().sharedSketchViews[ID]).toBeUndefined();
  });

  it("tracks pre-open activity and shows other people's strokes until the finished mark arrives", async () => {
    await store().refreshSharedSketches(TAB);
    const live = { x: 1, y: 1, mark: { id: "m", color: "red", width: "thin", kind: "pen", from: 0, points: [1, 1] } } as const;
    // Pre-open activity before view is loaded
    store().receiveSharedSketchPointer(TAB, ID, BOB, live);
    expect(store().sharedSketchActivityByTab[TAB]?.[0]).toMatchObject({
      sketchId: ID,
      authorKey: BOB.key,
      authorName: BOB.name,
      drawing: true,
    });
    expect(store().sharedSketchPointers[ID]).toBeUndefined();

    await store().loadSharedSketch(TAB, ID);
    store().receiveSharedSketchPointer(TAB, ID, { key: "host", name: "Host", kind: "host" }, live);
    expect(store().sharedSketchPointers[ID]).toBeUndefined();
    store().receiveSharedSketchPointer(TAB, ID, BOB, live);
    expect(store().sharedSketchPointers[ID]?.[BOB.key]?.mark?.id).toBe("m");
    store().receiveSharedSketchEdit(TAB, ID, { epoch: "e1", revision: 1, opId: "x", op: add("m") });
    expect(store().sharedSketchPointers[ID]?.[BOB.key]).toMatchObject({ x: 1, mark: null });
    expect(shown()).toEqual(["m"]);
  });

  it("clears shared state on Multiplayer disable while keeping private sheets", async () => {
    store().openCanvas(TAB);
    const privId = store().canvasByTab[TAB]!.selected!.id;
    await store().refreshSharedSketches(TAB);
    store().clearAllSharedCanvasState();
    expect(store().sharedSketchesByTab).toEqual({});
    expect(store().privateSheetsByTab[TAB]?.some((s) => s.id === privId)).toBe(true);
    expect(store().canvasByTab[TAB]?.selected).toEqual({ kind: "private", id: privId });
  });
});
