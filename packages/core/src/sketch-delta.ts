/**
 * Atomic drawing changes that can replace marks, and the per-author undo/redo
 * history built on them. Used by You + agent sheets and by agent edits on
 * shared sketches. No DOM and no `node:` imports.
 */
import {
  applySketchOp,
  sketchBoundsIntersect,
  sketchItemBounds,
  sketchUnit,
  type SketchDoc,
  type SketchItem,
} from "./sketch";

export const SKETCH_HISTORY_MAX_STEPS = 100;
export const SKETCH_HISTORY_MAX_BYTES = 4 * 1024 * 1024;

export interface SketchRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SketchDelta {
  readonly remove: readonly string[];
  readonly put: readonly SketchItem[];
}

export function normalizeRotation(degrees: number): number {
  const n = ((degrees % 360) + 360) % 360;
  return Object.is(n, -0) ? 0 : n;
}

export function sketchItemsEqual(a: SketchItem | null | undefined, b: SketchItem | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.id !== b.id || a.z !== b.z || a.color !== b.color || a.width !== b.width || a.kind !== b.kind) {
    return false;
  }
  switch (a.kind) {
    case "pen": {
      if (b.kind !== "pen" || a.points.length !== b.points.length) return false;
      for (let i = 0; i < a.points.length; i += 1) {
        if (a.points[i] !== b.points[i]) return false;
      }
      return true;
    }
    case "arrow":
      return (
        b.kind === "arrow" &&
        a.x1 === b.x1 &&
        a.y1 === b.y1 &&
        a.x2 === b.x2 &&
        a.y2 === b.y2 &&
        (a.heads ?? "end") === (b.heads ?? "end")
      );
    case "box":
      return (
        b.kind === "box" &&
        a.x === b.x &&
        a.y === b.y &&
        a.w === b.w &&
        a.h === b.h &&
        (a.shape ?? "rect") === (b.shape ?? "rect") &&
        (a.fill ?? "none") === (b.fill ?? "none") &&
        (a.rotation ?? 0) === (b.rotation ?? 0)
      );
    case "text":
      return (
        b.kind === "text" &&
        a.x === b.x &&
        a.y === b.y &&
        a.text === b.text &&
        a.size === b.size &&
        (a.rotation ?? 0) === (b.rotation ?? 0)
      );
  }
}

export function isSketchDeltaNoOp(doc: SketchDoc, delta: SketchDelta): boolean {
  if (delta.remove.length > 0) return false;
  if (delta.put.length === 0) return true;
  const byId = new Map(doc.items.map((item) => [item.id, item]));
  for (const item of delta.put) {
    const existing = byId.get(item.id);
    if (!existing || !sketchItemsEqual(existing, item)) return false;
  }
  return true;
}

/**
 * Applies one atomic delta to `doc`. Rejects repeated IDs, overlap between
 * `remove` and `put`, missing remove targets, and kind or z changes on
 * replacement. The caller checks its own sheet limits.
 */
export function applySketchDelta(doc: SketchDoc, delta: SketchDelta): SketchDoc {
  const byId = new Map(doc.items.map((item) => [item.id, item]));
  const removeSet = new Set<string>();
  for (const id of delta.remove) {
    if (removeSet.has(id)) throw new Error(`Duplicate remove id: ${id}`);
    if (!byId.has(id)) throw new Error(`Missing remove target: ${id}`);
    removeSet.add(id);
  }

  const putIds = new Set<string>();
  const replaceIds: string[] = [];
  for (const item of delta.put) {
    if (putIds.has(item.id)) throw new Error(`Duplicate put id: ${item.id}`);
    if (removeSet.has(item.id)) throw new Error(`Overlapping remove and put id: ${item.id}`);
    putIds.add(item.id);
    const existing = byId.get(item.id);
    if (existing) {
      if (existing.kind !== item.kind) {
        throw new Error(`Cannot change mark kind for ${item.id} (${existing.kind} -> ${item.kind})`);
      }
      if (existing.z !== item.z) {
        throw new Error(`Replacement must retain layer z for ${item.id}`);
      }
      replaceIds.push(item.id);
    }
  }

  if (delta.remove.length === 0 && delta.put.length === 0) return doc;

  const toRemove = [...delta.remove, ...replaceIds];
  let next = toRemove.length > 0 ? applySketchOp(doc, { type: "remove", ids: toRemove }) : doc;
  if (delta.put.length > 0) {
    next = applySketchOp(next, { type: "add", items: delta.put });
  }
  return next;
}

export function intersectRegionWithDoc(
  doc: Pick<SketchDoc, "width" | "height">,
  region: SketchRegion,
): SketchRegion | null {
  if (
    !Number.isFinite(region.x) ||
    !Number.isFinite(region.y) ||
    !Number.isFinite(region.w) ||
    !Number.isFinite(region.h) ||
    region.w <= 0 ||
    region.h <= 0
  ) {
    return null;
  }
  const x1 = Math.max(0, region.x);
  const y1 = Math.max(0, region.y);
  const x2 = Math.min(doc.width, region.x + region.w);
  const y2 = Math.min(doc.height, region.y + region.h);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function filterItemsByRegion(doc: SketchDoc, region: SketchRegion): SketchItem[] {
  const unit = sketchUnit(doc);
  return doc.items.filter((item) => sketchBoundsIntersect(sketchItemBounds(item, unit), region));
}

// ---------------------------------------------------------------------------
// Host-side per-author undo/redo history
// ---------------------------------------------------------------------------

export interface SketchHistoryChange {
  readonly id: string;
  readonly before: SketchItem | null;
  readonly after: SketchItem | null;
}

export interface SketchHistoryEntry {
  readonly changes: readonly SketchHistoryChange[];
  readonly bytes: number;
}

export interface SketchHistoryStack {
  readonly undo: readonly SketchHistoryEntry[];
  readonly redo: readonly SketchHistoryEntry[];
  readonly bytes: number;
}

export function createSketchHistory(): SketchHistoryStack {
  return { undo: [], redo: [], bytes: 0 };
}

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export function buildSketchHistoryEntry(beforeDoc: SketchDoc, delta: SketchDelta): SketchHistoryEntry {
  const byId = new Map(beforeDoc.items.map((item) => [item.id, item]));
  const changes: SketchHistoryChange[] = [];
  for (const id of delta.remove) {
    const before = byId.get(id) ?? null;
    changes.push({ id, before, after: null });
  }
  for (const item of delta.put) {
    const before = byId.get(item.id) ?? null;
    changes.push({ id: item.id, before, after: item });
  }
  const bytes = utf8ByteLength(JSON.stringify(changes));
  return { changes, bytes };
}

export function pushSketchHistory(stack: SketchHistoryStack, entry: SketchHistoryEntry): SketchHistoryStack {
  if (entry.bytes > SKETCH_HISTORY_MAX_BYTES) {
    throw new Error("Mutation inverse exceeds per-author history memory limit");
  }
  const undo = [...stack.undo, entry];
  let totalBytes = undo.reduce((sum, e) => sum + e.bytes, 0);
  while (undo.length > SKETCH_HISTORY_MAX_STEPS || totalBytes > SKETCH_HISTORY_MAX_BYTES) {
    const dropped = undo.shift();
    if (!dropped) break;
    totalBytes -= dropped.bytes;
  }
  return { undo, redo: [], bytes: totalBytes };
}

function deltaFromHistoryEntry(entry: SketchHistoryEntry, direction: "undo" | "redo"): SketchDelta {
  const remove: string[] = [];
  const put: SketchItem[] = [];
  for (const change of entry.changes) {
    const target = direction === "undo" ? change.before : change.after;
    if (target === null) remove.push(change.id);
    else put.push(target);
  }
  return { remove, put };
}

function entryMatchesDoc(doc: SketchDoc, entry: SketchHistoryEntry, direction: "undo" | "redo"): boolean {
  const byId = new Map(doc.items.map((item) => [item.id, item]));
  for (const change of entry.changes) {
    const expected = direction === "undo" ? change.after : change.before;
    const actual = byId.get(change.id) ?? null;
    if (!sketchItemsEqual(actual, expected)) return false;
  }
  return true;
}

export interface SketchHistoryStepResult {
  readonly delta: SketchDelta | null;
  readonly stack: SketchHistoryStack;
  readonly skippedConflicts: number;
}

function stepSketchHistory(
  doc: SketchDoc,
  stack: SketchHistoryStack,
  direction: "undo" | "redo",
): SketchHistoryStepResult {
  const source = direction === "undo" ? [...stack.undo] : [...stack.redo];
  const target = direction === "undo" ? [...stack.redo] : [...stack.undo];
  let skippedConflicts = 0;

  while (source.length > 0) {
    const entry = source.pop()!;
    if (!entryMatchesDoc(doc, entry, direction)) {
      skippedConflicts += 1;
      continue;
    }
    const delta = deltaFromHistoryEntry(entry, direction);
    target.push(entry);
    const undo = direction === "undo" ? source : target;
    const redo = direction === "undo" ? target : source;
    const bytes = undo.reduce((s, e) => s + e.bytes, 0) + redo.reduce((s, e) => s + e.bytes, 0);
    return { delta, stack: { undo, redo, bytes }, skippedConflicts };
  }

  const undo = direction === "undo" ? source : target;
  const redo = direction === "undo" ? target : source;
  const bytes = undo.reduce((s, e) => s + e.bytes, 0) + redo.reduce((s, e) => s + e.bytes, 0);
  return { delta: null, stack: { undo, redo, bytes }, skippedConflicts };
}

export function undoSketchHistory(doc: SketchDoc, stack: SketchHistoryStack): SketchHistoryStepResult {
  return stepSketchHistory(doc, stack, "undo");
}

export function redoSketchHistory(doc: SketchDoc, stack: SketchHistoryStack): SketchHistoryStepResult {
  return stepSketchHistory(doc, stack, "redo");
}
