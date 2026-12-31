import { describe, expect, it } from "vitest";
import { sharedSketchEditCodec } from "./backend-arg-codecs";
import type { DocAuthor } from "./native-share-docs";
import {
  applySharedSketchOp,
  confirmSketchEdit,
  dropSketchEdit,
  mergeSketchPointer,
  openSketchView,
  queueSketchEdit,
  receiveSketchEdit,
  SHARED_SKETCH_MAX_MARKS,
  SKETCH_AGENT,
  type SharedSketchSnapshot,
  type SharedSketchView,
} from "./native-share-sketches";
import type { SketchItem, SketchOp } from "./sketch";

const ANN: DocAuthor = { key: "guest:ann", name: "Ann", kind: "guest" };
const dot = (id: string, z = 0): SketchItem => ({ id, z, color: "red", width: "thin", kind: "pen", points: [1, 1] });
const add = (id: string, z = 0): SketchOp => ({ type: "add", items: [dot(id, z)] });
const snapshot = (patch: Partial<SharedSketchSnapshot> = {}): SharedSketchSnapshot => ({
  sketchId: "sk_1", tabId: "t", number: 1, epoch: "e1", revision: 0, hasBase: false, width: 100, height: 100, items: [],
  ...patch,
});
const shown = (view: SharedSketchView): string[] => view.session.doc.items.map((item) => item.id);

describe("shared sketch view", () => {
  it("shows an edit at once and counts it once when the host echoes it", () => {
    let view = queueSketchEdit(openSketchView(snapshot()), add("mine"), "op1");
    expect(shown(view)).toEqual(["mine"]);
    view = receiveSketchEdit(view, { epoch: "e1", revision: 1, opId: "op1", op: add("mine"), author: ANN })!;
    view = confirmSketchEdit(view, "op1", { epoch: "e1", revision: 1 });
    expect(shown(view)).toEqual(["mine"]);
    expect(view.pending).toEqual([]);
  });

  it("undoes only this person's edit", () => {
    let view = queueSketchEdit(openSketchView(snapshot()), add("mine"), "op1");
    view = receiveSketchEdit(view, { epoch: "e1", revision: 1, opId: "op1", op: add("mine"), author: ANN })!;
    view = receiveSketchEdit(view, { epoch: "e1", revision: 2, opId: "x", op: add("theirs", 1), author: ANN })!;
    view = queueSketchEdit(view, "undo", "op2");
    expect(shown(view)).toEqual(["theirs"]);
    expect(view.pending[0]!.op).toEqual({ type: "remove", ids: ["mine"] });
  });

  it("undo steps over a mark someone else already erased", () => {
    let view = queueSketchEdit(openSketchView(snapshot()), add("first"), "op1");
    view = queueSketchEdit(view, add("second", 1), "op2");
    view = receiveSketchEdit(view, { epoch: "e1", revision: 1, opId: "op1", op: add("first"), author: ANN })!;
    view = receiveSketchEdit(view, { epoch: "e1", revision: 2, opId: "op2", op: add("second", 1), author: ANN })!;
    view = receiveSketchEdit(view, { epoch: "e1", revision: 3, opId: "x", op: { type: "remove", ids: ["second"] }, author: ANN })!;
    view = queueSketchEdit(view, "undo", "op3");
    expect(shown(view)).toEqual([]);
  });

  it("asks for a snapshot after a missed edit or a host restart", () => {
    const view = openSketchView(snapshot());
    expect(receiveSketchEdit(view, { epoch: "e1", revision: 2, opId: "x", op: add("a"), author: ANN })).toBeNull();
    expect(receiveSketchEdit(view, { epoch: "e2", revision: 1, opId: "x", op: add("a"), author: ANN })).toBeNull();
  });

  it("sends a confirmed edit again when the restarted host had not saved it", () => {
    let view = queueSketchEdit(openSketchView(snapshot()), add("mine"), "op1");
    view = confirmSketchEdit(view, "op1", { epoch: "e1", revision: 5 });
    view = openSketchView(snapshot({ epoch: "e2", revision: 2 }), view);
    expect(view.pending).toEqual([{ opId: "op1", op: add("mine"), revision: null }]);
    expect(shown(view)).toEqual(["mine"]);
  });

  it("applies an agent delta under this person's waiting edit", () => {
    let view = queueSketchEdit(openSketchView(snapshot({ items: [dot("old")] })), add("mine", 5), "op1");
    const op = { type: "delta", remove: [], put: [{ ...dot("old"), color: "blue" }, dot("agent", 1)] } as const;
    view = receiveSketchEdit(view, { epoch: "e1", revision: 1, opId: "a", op, author: SKETCH_AGENT })!;
    expect(shown(view)).toEqual(["old", "agent", "mine"]);
    expect(view.session.doc.items[0]!.color).toBe("blue");
    expect(view.pending).toHaveLength(1);
  });

  it("asks for a snapshot when an agent delta does not fit the drawing", () => {
    const op = { type: "delta", remove: ["gone"], put: [] } as const;
    const event = { epoch: "e1", revision: 1, opId: "a", op, author: SKETCH_AGENT };
    expect(receiveSketchEdit(openSketchView(snapshot()), event)).toBeNull();
  });

  it("puts an erased agent ellipse back unchanged", () => {
    const ellipse: SketchItem = {
      id: "e", z: 0, color: "blue", width: "thin", kind: "box", x: 1, y: 1, w: 8, h: 4, shape: "ellipse", fill: "tint", rotation: 30,
    };
    let view = queueSketchEdit(openSketchView(snapshot({ items: [ellipse] })), { type: "remove", ids: ["e"] }, "op1");
    view = queueSketchEdit(view, "undo", "op2");
    expect(view.pending[1]!.op).toEqual({ type: "add", items: [ellipse] });
    expect(sharedSketchEditCodec.decode({ opId: "op2", op: view.pending[1]!.op }, "edit").op).toEqual({ type: "add", items: [ellipse] });
  });

  it("takes a refused edit off the screen", () => {
    const view = dropSketchEdit(queueSketchEdit(openSketchView(snapshot()), add("mine"), "op1"), "op1");
    expect(shown(view)).toEqual([]);
  });

  it("refuses an add past the limit but still allows erasing", () => {
    const items = Array.from({ length: SHARED_SKETCH_MAX_MARKS }, (_, i) => dot(`m${i}`, i));
    const full = { width: 100, height: 100, items };
    expect(() => applySharedSketchOp(full, add("extra", 9_999))).toThrow("full");
    expect(applySharedSketchOp(full, { type: "remove", ids: ["m0"] }).items).toHaveLength(items.length - 1);
  });
});

describe("mergeSketchPointer", () => {
  const pen = (from: number, points: number[]) =>
    ({ x: 1, y: 1, mark: { id: "m", color: "red", width: "thin", kind: "pen", from, points } }) as const;

  it("joins the parts of a stroke", () => {
    const first = mergeSketchPointer(undefined, ANN, pen(0, [1, 1]));
    expect(mergeSketchPointer(first, ANN, pen(2, [2, 2])).mark).toMatchObject({ points: [1, 1, 2, 2] });
  });

  it("shows only the cursor when a part is missing", () => {
    const first = mergeSketchPointer(undefined, ANN, pen(0, [1, 1]));
    expect(mergeSketchPointer(first, ANN, pen(4, [3, 3]))).toEqual({ author: ANN, x: 1, y: 1, mark: null });
  });
});
