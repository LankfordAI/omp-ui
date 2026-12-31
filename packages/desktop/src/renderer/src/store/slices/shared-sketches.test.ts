import { beforeEach, describe, expect, it, vi } from "vitest";
import { SKETCH_AGENT, type SharedSketchSnapshot } from "@omp-ui/core/native-share-sketches";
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
const access = (level: "off" | "view" | "edit") => ({ level, effectiveLevel: level, blockedReason: null, generation: "rt:1" });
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
    sharedSketchAgentAccessByTab: {},
    sharedSketchRevealByTab: {},
    sharedSketchLastAgentEdit: {},
  });
  h.mockBackend.sharedSketchAgentAccess.mockReset().mockResolvedValue(access("view"));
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
    store().receiveSharedSketchEdit(TAB, ID, { epoch: "e1", revision: 1, opId: "x", op: add("theirs"), author: BOB });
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
    store().receiveSharedSketchEdit(TAB, ID, { epoch: "e1", revision: 1, opId: "x", op: add("m"), author: BOB });
    expect(store().sharedSketchPointers[ID]?.[BOB.key]).toMatchObject({ x: 1, mark: null });
    expect(shown()).toEqual(["m"]);
  });

  it("reads agent access with the list, and keeps the list when that fails", async () => {
    await store().refreshSharedSketches(TAB);
    expect(store().sharedSketchAgentAccessByTab[TAB]?.level).toBe("view");
    h.mockBackend.sharedSketchAgentAccess.mockRejectedValue(new Error("Forbidden"));
    await store().refreshSharedSketches(TAB);
    expect(store().sharedSketchAgentAccessByTab[TAB]).toBeUndefined();
    expect(store().sharedSketchesByTab[TAB]).toHaveLength(1);
  });

  it("offers a sheet the agent asks to show, never opens it, and drops the offer when access ends", async () => {
    await store().refreshSharedSketches(TAB);
    store().receiveSharedSketchOpen(TAB, ID);
    expect(store().sharedSketchRevealByTab[TAB]?.sketchId).toBe(ID);
    expect(store().canvasByTab[TAB]).toBeUndefined();
    h.mockBackend.sharedSketchAgentAccess.mockResolvedValue(access("off"));
    await store().refreshSharedSketchAgentAccess(TAB);
    expect(store().sharedSketchRevealByTab[TAB]).toBeUndefined();
    store().receiveSharedSketchOpen(TAB, ID);
    expect(store().sharedSketchRevealByTab[TAB]).toBeUndefined();
  });

  it("shows an agent edit and names the agent as drawing", async () => {
    await store().refreshSharedSketches(TAB);
    await store().loadSharedSketch(TAB, ID);
    const put = [{ id: "a", z: 0, color: "red", width: "thin", kind: "pen", points: [1, 1] }] as const;
    store().receiveSharedSketchEdit(TAB, ID, {
      epoch: "e1", revision: 1, opId: "x", op: { type: "delta", remove: [], put }, author: SKETCH_AGENT,
    });
    expect(shown()).toEqual(["a"]);
    expect(store().sharedSketchLastAgentEdit[ID]?.puts).toEqual(put);
    expect(store().sharedSketchActivityByTab[TAB]?.[0]).toMatchObject({ authorName: "Agent", drawing: true });
  });

  it("drains waiting edits, including one queued during the send, and fails while offline", async () => {
    await store().loadSharedSketch(TAB, ID);
    const first = Promise.withResolvers<{ epoch: string; revision: number }>();
    h.mockBackend.sharedSketchEdit.mockReturnValueOnce(first.promise).mockResolvedValue({ epoch: "e1", revision: 2 });
    store().editSharedSketch(ID, add("one"));
    const draining = store().drainSharedSketchEdits(ID);
    store().editSharedSketch(ID, add("two"));
    first.resolve({ epoch: "e1", revision: 1 });
    await draining;
    expect(h.mockBackend.sharedSketchEdit).toHaveBeenCalledTimes(2);

    h.mockBackend.sharedSketchEdit.mockRejectedValue(new Error("remote connection lost"));
    store().editSharedSketch(ID, add("three"));
    await expect(store().drainSharedSketchEdits(ID)).rejects.toThrow("Could not sync your latest marks. Try again.");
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

describe("pastePrivateCanvases", () => {
  const img = (id: string, width = 800, height = 400) => ({
    base: { type: "image" as const, data: id, mimeType: "image/png" },
    width,
    height,
  });

  it("reuses a renamed untouched private blank and preserves its identity", () => {
    store().openCanvas(TAB);
    const first = store().privateSheetsByTab[TAB]![0]!;
    store().renamePrivateCanvas(TAB, first.id, "Notes");
    const expected = { kind: "private" as const, id: first.id };

    const ok = store().pastePrivateCanvases(TAB, expected, [img("a", 800, 400)]);
    expect(ok).toBe(true);
    const sheets = store().privateSheetsByTab[TAB]!;
    expect(sheets).toHaveLength(1);
    expect(sheets[0]!.id).toBe(first.id);
    expect(sheets[0]!.number).toBe(first.number);
    expect(sheets[0]!.title).toBe("Notes");
    expect(sheets[0]!.base?.data).toBe("a");
    expect(sheets[0]!.session.undo).toEqual([]);
    expect(sheets[0]!.session.redo).toEqual([]);
    expect(sheets[0]!.session.doc.width).toBeGreaterThan(sheets[0]!.session.doc.height);
    expect(store().canvasByTab[TAB]?.selected).toEqual(expected);
  });

  it("appends in order when reusing blank for first image of a multi-image paste and preserves Focus", () => {
    store().openCanvas(TAB);
    store().setCanvasFocus(TAB, true);
    const first = store().privateSheetsByTab[TAB]![0]!;
    const expected = { kind: "private" as const, id: first.id };

    const ok = store().pastePrivateCanvases(TAB, expected, [img("a"), img("b"), img("c")]);
    expect(ok).toBe(true);
    const sheets = store().privateSheetsByTab[TAB]!;
    expect(sheets.map((s) => s.base?.data)).toEqual(["a", "b", "c"]);
    expect(store().canvasByTab[TAB]).toEqual({
      selected: { kind: "private", id: first.id },
      layout: "focus",
    });
  });

  it("preserves an undone sheet and creates a new private canvas", () => {
    store().openCanvas(TAB);
    const first = store().privateSheetsByTab[TAB]![0]!;
    store().editPrivateCanvas(TAB, first.id, add("s1"));
    store().editPrivateCanvas(TAB, first.id, "undo");
    const expected = { kind: "private" as const, id: first.id };

    const ok = store().pastePrivateCanvases(TAB, expected, [img("b")]);
    expect(ok).toBe(true);
    const sheets = store().privateSheetsByTab[TAB]!;
    expect(sheets).toHaveLength(2);
    expect(sheets[0]!.base).toBeNull();
    expect(sheets[1]!.base?.data).toBe("b");
    expect(store().canvasByTab[TAB]?.selected).toEqual({ kind: "private", id: sheets[1]!.id });
  });

  it("runs the registered finisher before checking reuse so an in-flight mark survives", () => {
    store().openCanvas(TAB);
    const first = store().privateSheetsByTab[TAB]![0]!;
    const expected = { kind: "private" as const, id: first.id };
    const unregister = store().registerCanvasFinisher(TAB, expected, () => {
      store().editPrivateCanvas(TAB, first.id, add("live-stroke"));
    });

    const ok = store().pastePrivateCanvases(TAB, expected, [img("after-stroke")]);
    unregister();
    expect(ok).toBe(true);
    const sheets = store().privateSheetsByTab[TAB]!;
    expect(sheets).toHaveLength(2);
    expect(sheets[0]!.session.doc.items.map((i) => i.id)).toEqual(["live-stroke"]);
    expect(sheets[1]!.base?.data).toBe("after-stroke");
  });

  it("refuses stale selection, hidden layout, empty input, and guest", () => {
    store().openCanvas(TAB);
    const first = store().privateSheetsByTab[TAB]![0]!;
    const expected = { kind: "private" as const, id: first.id };
    expect(store().pastePrivateCanvases(TAB, expected, [])).toBe(false);
    expect(store().pastePrivateCanvases(TAB, { kind: "private", id: "missing" }, [img("a")])).toBe(false);

    store().hideCanvas(TAB);
    expect(store().pastePrivateCanvases(TAB, expected, [img("a")])).toBe(false);

    store().openCanvas(TAB, expected);
    h.useStore.setState({ state: { guestSession: { role: "participant" } } as never });
    expect(store().pastePrivateCanvases(TAB, expected, [img("a")])).toBe(false);
    h.useStore.setState({ state: null });
  });

  it("allows 1 image at 20 sheets when selected sheet is untouched blank, throws when non-blank", () => {
    store().openCanvas(TAB);
    const blank = store().privateSheetsByTab[TAB]![0]!;
    const filler = Array.from({ length: 19 }, (_, idx) => ({
      id: `filler-${idx}`,
      number: idx + 2,
      title: `Canvas ${idx + 2}`,
      base: { type: "image" as const, data: `f${idx}`, mimeType: "image/png" },
      session: blank.session,
      replace: null,
      savedDoc: blank.savedDoc,
    }));
    h.useStore.setState({ privateSheetsByTab: { [TAB]: [blank, ...filler] } });

    expect(() =>
      store().pastePrivateCanvases(TAB, { kind: "private", id: blank.id }, [img("a"), img("b")]),
    ).toThrow(/up to 20 private canvases/i);
    expect(store().privateSheetsByTab[TAB]).toHaveLength(20);

    expect(store().pastePrivateCanvases(TAB, { kind: "private", id: blank.id }, [img("a")])).toBe(true);
    expect(store().privateSheetsByTab[TAB]).toHaveLength(20);

    expect(() =>
      store().pastePrivateCanvases(TAB, { kind: "private", id: blank.id }, [img("b")]),
    ).toThrow(/up to 20 private canvases/i);
  });
});
