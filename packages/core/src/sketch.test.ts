import { describe, expect, it } from "vitest";
import {
  applySketchOp,
  commitSketch,
  fitSketchSize,
  redoSketch,
  sketchItemAt,
  startSketch,
  undoSketch,
  type SketchBody,
  type SketchDoc,
  type SketchItem,
} from "./sketch";

const BLANK: SketchDoc = { width: 1000, height: 1000, items: [] };

function item(id: string, z: number, body: SketchBody = { kind: "pen", points: [0, 0, 10, 10] }): SketchItem {
  return { id, z, color: "red", width: "medium", ...body };
}

function ids(doc: SketchDoc): string[] {
  return doc.items.map((i) => i.id);
}

function docOf(...items: SketchItem[]): SketchDoc {
  return applySketchOp(BLANK, { type: "add", items });
}

describe("sketch edits", () => {
  it("undo takes back your own mark and keeps one another author added since", () => {
    let session = commitSketch(startSketch(BLANK), { type: "add", items: [item("mine", 0)] });
    session = { ...session, doc: applySketchOp(session.doc, { type: "add", items: [item("theirs", 1)] }) };
    session = undoSketch(session);
    expect(ids(session.doc)).toEqual(["theirs"]);
    expect(ids(redoSketch(session).doc)).toEqual(["mine", "theirs"]);
  });

  it("an undone erase returns to its old layer", () => {
    const start = startSketch(docOf(item("a", 0), item("b", 1), item("c", 2)));
    const erased = commitSketch(start, { type: "remove", ids: ["b"] });
    expect(ids(erased.doc)).toEqual(["a", "c"]);
    expect(undoSketch(erased).doc).toEqual(start.doc);
  });

  it("orders equal layers by id whatever order the adds arrive in", () => {
    const a = { type: "add", items: [item("a", 5)] } as const;
    const b = { type: "add", items: [item("b", 5)] } as const;
    expect(ids(applySketchOp(applySketchOp(BLANK, a), b))).toEqual(["a", "b"]);
    expect(ids(applySketchOp(applySketchOp(BLANK, b), a))).toEqual(["a", "b"]);
  });

  it("a repeated operation changes nothing and records no edit", () => {
    const add = { type: "add", items: [item("a", 0)] } as const;
    const remove = { type: "remove", ids: ["a"] } as const;
    const added = commitSketch(startSketch(BLANK), add);
    expect(commitSketch(added, add)).toBe(added);
    const removed = commitSketch(added, remove);
    expect(commitSketch(removed, remove)).toBe(removed);
    expect(applySketchOp(removed.doc, remove)).toBe(removed.doc);
  });

  it("undoing a partly repeated add keeps the mark that was already there", () => {
    const start = startSketch(docOf(item("old", 0)));
    const next = commitSketch(start, { type: "add", items: [item("old", 0), item("new", 1)] });
    expect(ids(undoSketch(next).doc)).toEqual(["old"]);
  });

  it("a new edit clears redo, and empty stacks return the same session", () => {
    const first = commitSketch(startSketch(BLANK), { type: "add", items: [item("a", 0)] });
    const undone = undoSketch(first);
    expect(undoSketch(undone)).toBe(undone);
    const next = commitSketch(undone, { type: "add", items: [item("b", 0)] });
    expect(redoSketch(next)).toBe(next);
    expect(ids(next.doc)).toEqual(["b"]);
  });
});

describe("sketchItemAt", () => {
  it("picks the top mark where two overlap", () => {
    const line: SketchBody = { kind: "arrow", x1: 0, y1: 50, x2: 100, y2: 50 };
    expect(sketchItemAt(docOf(item("under", 0, line), item("over", 1, line)), 50, 50, 1)?.id).toBe("over");
  });

  it("matches a box at its edges and misses its interior", () => {
    const doc = docOf(item("box", 0, { kind: "box", x: 100, y: 100, w: 200, h: 200 }));
    expect(sketchItemAt(doc, 200, 200, 8)).toBeNull();
    for (const [x, y] of [[200, 100], [300, 200], [200, 300], [100, 200]] as const) {
      expect(sketchItemAt(doc, x, y, 8)?.id).toBe("box");
    }
  });

  it("finds a one-point pen mark", () => {
    const doc = docOf(item("dot", 0, { kind: "pen", points: [40, 40] }));
    expect(sketchItemAt(doc, 45, 40, 4)?.id).toBe("dot");
    expect(sketchItemAt(doc, 50, 40, 4)).toBeNull();
  });

  it("finds text across its longest line and every line", () => {
    // Medium text is 24 units here: 5 letters reach 72 across, 2 lines reach 60 down.
    const doc = docOf(item("text", 0, { kind: "text", x: 10, y: 10, text: "ab\nabcde" }));
    expect(sketchItemAt(doc, 80, 65, 0)?.id).toBe("text");
    expect(sketchItemAt(doc, 90, 65, 0)).toBeNull();
    expect(sketchItemAt(doc, 20, 75, 0)).toBeNull();
  });
});

describe("fitSketchSize", () => {
  it("keeps an image that fits", () => {
    expect(fitSketchSize(7680, 4320)).toEqual({ width: 7680, height: 4320 });
  });

  it.each([
    [1280, 40_000],
    [20_000, 20_000],
    [60_000, 1],
  ])("scales %i by %i within both limits", (width, height) => {
    const fitted = fitSketchSize(width, height);
    expect(Math.max(fitted.width, fitted.height)).toBeLessThanOrEqual(16_384);
    expect(fitted.width * fitted.height).toBeLessThanOrEqual(33_177_600);
    expect(Math.min(fitted.width, fitted.height)).toBeGreaterThanOrEqual(1);
    if (height > 1) expect(fitted.width / fitted.height).toBeCloseTo(width / height, 2);
  });
});
