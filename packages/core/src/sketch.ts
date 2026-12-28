/**
 * Sketch drawing data (ADR-0116): marks over an image or a blank sheet. Every
 * mark is an item with its own id, every change is an `add` or `remove`
 * operation, and undo applies the reverse of one edit to the current drawing,
 * so another author's marks survive it. No DOM and no `node:` imports.
 */

export const SKETCH_COLORS = ["ink", "white", "red", "orange", "green", "blue"] as const;
export type SketchColor = (typeof SKETCH_COLORS)[number];
export const SKETCH_WIDTHS = ["thin", "medium", "thick"] as const;
export type SketchWidth = (typeof SKETCH_WIDTHS)[number];

/** Stroke width per name, before `sketchUnit`. */
export const SKETCH_STROKE: Record<SketchWidth, number> = { thin: 2, medium: 4, thick: 8 };
/** Text size per width name, before `sketchUnit`. */
export const SKETCH_TEXT: Record<SketchWidth, number> = { thin: 18, medium: 24, thick: 36 };
/** Line height as a multiple of the text size. */
export const SKETCH_LINE_HEIGHT = 1.25;

/** Longest side of a drawing, so also the largest coordinate. */
export const SKETCH_MAX_SIDE = 16_384;
/** The size of a sheet with no picture under it. */
export const BLANK_SKETCH = { width: 1600, height: 1000 } as const;
/** 8K UHD worth of pixels. */
const MAX_PIXELS = 33_177_600;
/** Average glyph width as a multiple of the text size; hit testing has no font metrics. */
const GLYPH_WIDTH = 0.6;

/** Coordinates are document units: pixels of the (fitted) base image, y down. */
export type SketchBody =
  | { readonly kind: "pen"; readonly points: readonly number[] } // [x0, y0, x1, y1, ...]
  | { readonly kind: "arrow"; readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number }
  | { readonly kind: "box"; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  | { readonly kind: "text"; readonly x: number; readonly y: number; readonly text: string }; // "\n" = line break

export type SketchItem = {
  readonly id: string;
  readonly z: number;
  readonly color: SketchColor;
  readonly width: SketchWidth;
} & SketchBody;

export interface SketchDoc {
  readonly width: number;
  readonly height: number;
  /** Always sorted by z, then id. */
  readonly items: readonly SketchItem[];
}

export type SketchOp =
  | { readonly type: "add"; readonly items: readonly SketchItem[] }
  | { readonly type: "remove"; readonly ids: readonly string[] };

interface SketchEdit {
  readonly apply: SketchOp;
  readonly revert: SketchOp;
}

export interface SketchSession {
  readonly doc: SketchDoc;
  readonly undo: readonly SketchEdit[];
  readonly redo: readonly SketchEdit[];
}

function compareItems(a: SketchItem, b: SketchItem): number {
  if (a.z !== b.z) return a.z - b.z;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Adds skip an id already present, removes skip a missing one. Returns `doc` itself when nothing changes. */
export function applySketchOp(doc: SketchDoc, op: SketchOp): SketchDoc {
  if (op.type === "remove") {
    const ids = new Set(op.ids);
    const items = doc.items.filter((item) => !ids.has(item.id));
    return items.length === doc.items.length ? doc : { ...doc, items };
  }
  const seen = new Set(doc.items.map((item) => item.id));
  const items = [...doc.items];
  for (const item of op.items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    items.push(item);
  }
  return items.length === doc.items.length ? doc : { ...doc, items: items.sort(compareItems) };
}

export function startSketch(doc: SketchDoc): SketchSession {
  return { doc, undo: [], redo: [] };
}

/** The operation that takes back what `op` does to `doc`, and nothing else. */
function reverseOf(doc: SketchDoc, op: SketchOp): SketchOp {
  if (op.type === "remove") {
    const ids = new Set(op.ids);
    return { type: "add", items: doc.items.filter((item) => ids.has(item.id)) };
  }
  const present = new Set(doc.items.map((item) => item.id));
  return { type: "remove", ids: op.items.filter((item) => !present.has(item.id)).map((item) => item.id) };
}

export function commitSketch(session: SketchSession, op: SketchOp): SketchSession {
  const doc = applySketchOp(session.doc, op);
  if (doc === session.doc) return session;
  return { doc, undo: [...session.undo, { apply: op, revert: reverseOf(session.doc, op) }], redo: [] };
}

export function undoSketch(session: SketchSession): SketchSession {
  const edit = session.undo.at(-1);
  if (edit === undefined) return session;
  return {
    doc: applySketchOp(session.doc, edit.revert),
    undo: session.undo.slice(0, -1),
    redo: [...session.redo, edit],
  };
}

export function redoSketch(session: SketchSession): SketchSession {
  const edit = session.redo.at(-1);
  if (edit === undefined) return session;
  return {
    doc: applySketchOp(session.doc, edit.apply),
    undo: [...session.undo, edit],
    redo: session.redo.slice(0, -1),
  };
}

/** The layer above every current mark. */
export function nextSketchZ(doc: SketchDoc): number {
  const top = doc.items.at(-1);
  return top === undefined ? 0 : top.z + 1;
}

/** Scales base sizes to the drawing, so marks look alike on a small crop and a 4K screenshot. */
export function sketchUnit(doc: Pick<SketchDoc, "width" | "height">): number {
  return Math.max(0.5, Math.sqrt(doc.width * doc.height) / 1000);
}

function segmentDistance(x: number, y: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / length));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}

function hits(item: SketchItem, unit: number, x: number, y: number, tolerance: number): boolean {
  const reach = tolerance + (SKETCH_STROKE[item.width] * unit) / 2;
  switch (item.kind) {
    case "pen": {
      const p = item.points;
      if (p.length === 2) return Math.hypot(x - p[0]!, y - p[1]!) <= reach;
      for (let i = 0; i + 3 < p.length; i += 2) {
        if (segmentDistance(x, y, p[i]!, p[i + 1]!, p[i + 2]!, p[i + 3]!) <= reach) return true;
      }
      return false;
    }
    case "arrow":
      return segmentDistance(x, y, item.x1, item.y1, item.x2, item.y2) <= reach;
    case "box": {
      // Edges only: marks inside a box stay reachable.
      const right = item.x + item.w;
      const bottom = item.y + item.h;
      return (
        segmentDistance(x, y, item.x, item.y, right, item.y) <= reach ||
        segmentDistance(x, y, right, item.y, right, bottom) <= reach ||
        segmentDistance(x, y, item.x, bottom, right, bottom) <= reach ||
        segmentDistance(x, y, item.x, item.y, item.x, bottom) <= reach
      );
    }
    case "text": {
      const size = SKETCH_TEXT[item.width] * unit;
      const lines = item.text.split("\n");
      const width = Math.max(...lines.map((line) => line.length)) * GLYPH_WIDTH * size;
      const height = lines.length * SKETCH_LINE_HEIGHT * size;
      return x >= item.x && x <= item.x + width && y >= item.y && y <= item.y + height;
    }
  }
}

/** The top mark at a point, or null. `tolerance` is in document units. */
export function sketchItemAt(doc: SketchDoc, x: number, y: number, tolerance: number): SketchItem | null {
  const unit = sketchUnit(doc);
  for (let i = doc.items.length - 1; i >= 0; i -= 1) {
    const item = doc.items[i]!;
    if (hits(item, unit, x, y, tolerance)) return item;
  }
  return null;
}

/** Scales an image down to what a canvas can hold; never up. */
export function fitSketchSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, SKETCH_MAX_SIDE / Math.max(width, height), Math.sqrt(MAX_PIXELS / (width * height)));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}
