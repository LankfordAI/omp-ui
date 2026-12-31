/**
 * Solo ("You + agent") sketches: one editable drawing shared between the local
 * desktop owner and the session agent, with no Multiplayer or remote guests.
 * No DOM and no `node:` imports.
 */
import {
  SHARED_SKETCH_BASE_MAX_BYTES,
  SHARED_SKETCH_MAX_MARKS,
  SHARED_SKETCH_MAX_PER_SESSION,
  SHARED_SKETCH_MAX_POINTS,
  SHARED_SKETCH_MAX_TEXT,
  SHARED_SKETCH_MAX_WEIGHT,
  SHARED_SKETCH_TITLE_MAX_LENGTH,
  type SharedSketchSaveState,
} from "./native-share-sketches";
import {
  applySketchOp,
  sketchBoundsIntersect,
  sketchItemBounds,
  sketchUnit,
  type SketchDoc,
  type SketchItem,
} from "./sketch";

export const SOLO_SKETCH_MAX_PER_TAB = SHARED_SKETCH_MAX_PER_SESSION;
export const SOLO_SKETCH_MAX_MARKS = SHARED_SKETCH_MAX_MARKS;
export const SOLO_SKETCH_MAX_WEIGHT = SHARED_SKETCH_MAX_WEIGHT;
export const SOLO_SKETCH_MAX_POINTS = SHARED_SKETCH_MAX_POINTS;
export const SOLO_SKETCH_MAX_TEXT = SHARED_SKETCH_MAX_TEXT;
export const SOLO_SKETCH_BASE_MAX_BYTES = SHARED_SKETCH_BASE_MAX_BYTES;
export const SOLO_SKETCH_TITLE_MAX_LENGTH = SHARED_SKETCH_TITLE_MAX_LENGTH;

export const SOLO_HISTORY_MAX_STEPS = 100;
export const SOLO_HISTORY_MAX_BYTES = 4 * 1024 * 1024;

/** `sa_` and 32 lowercase hex digits. Distinct from `SharedSketchId` (`sk_`). */
export type SoloSketchId = string;

export function isSoloSketchId(value: unknown): value is SoloSketchId {
  return typeof value === "string" && /^sa_[0-9a-f]{32}$/.test(value);
}

export type SoloSketchAccessLevel = "off" | "view" | "edit";
export type SoloSketchAuthor = "owner" | "agent";

export interface SoloSketchStamp {
  readonly epoch: string;
  readonly revision: number;
}

export interface SoloSketchRegion {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface SoloSketchDelta {
  readonly remove: readonly string[];
  readonly put: readonly SketchItem[];
}

export interface SoloSketchEvent extends SoloSketchStamp {
  readonly opId: string;
  readonly author: SoloSketchAuthor;
  readonly delta: SoloSketchDelta;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export type SoloSketchSaveState = SharedSketchSaveState;

export interface SoloSketchSummary extends SoloSketchStamp {
  readonly tabId: string;
  readonly sketchId: SoloSketchId;
  readonly number: number;
  readonly title?: string;
}

export interface SoloSketchSnapshot extends SoloSketchSummary, SketchDoc {
  readonly hasBase: boolean;
  readonly save: SoloSketchSaveState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface SoloSketchAccessState {
  readonly level: SoloSketchAccessLevel;
  readonly effectiveLevel: SoloSketchAccessLevel;
  readonly blockedReason: string | null;
  readonly generation: string;
  readonly registered?: boolean;
  readonly error?: string;
}

export interface SoloSketchListResult {
  readonly sheets: readonly SoloSketchSummary[];
  readonly access: SoloSketchAccessLevel;
  readonly effectiveAccess: SoloSketchAccessLevel;
  readonly blockedReason: string | null;
  readonly generation: string;
}

export type SoloSketchOwnerOp =
  | { readonly type: "add"; readonly items: readonly SketchItem[] }
  | { readonly type: "remove"; readonly items: readonly SketchItem[] }
  | { readonly type: "undo" }
  | { readonly type: "redo" };

export interface SoloSketchOwnerEdit {
  readonly epoch: string;
  readonly opId: string;
  readonly op: SoloSketchOwnerOp;
}

export interface SoloSketchEditResult extends SoloSketchStamp {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly skippedConflicts?: number;
}

export function normalizeRotation(degrees: number): number {
  const n = ((degrees % 360) + 360) % 360;
  return Object.is(n, -0) ? 0 : n;
}

export function soloSketchWeight(items: readonly SketchItem[]): number {
  let total = 0;
  for (const item of items) {
    if (item.kind === "pen") total += item.points.length;
    else if (item.kind === "text") total += item.text.length;
  }
  return total;
}

export function assertSoloSketchLimits(doc: SketchDoc): void {
  if (doc.items.length > SOLO_SKETCH_MAX_MARKS) {
    throw new Error(`Sheet exceeds maximum of ${SOLO_SKETCH_MAX_MARKS} marks`);
  }
  for (const item of doc.items) {
    if (item.kind === "pen" && item.points.length > SOLO_SKETCH_MAX_POINTS) {
      throw new Error(`Pen stroke exceeds maximum of ${SOLO_SKETCH_MAX_POINTS} coordinates`);
    }
    if (item.kind === "text" && item.text.length > SOLO_SKETCH_MAX_TEXT) {
      throw new Error(`Text mark exceeds maximum of ${SOLO_SKETCH_MAX_TEXT} characters`);
    }
  }
  if (soloSketchWeight(doc.items) > SOLO_SKETCH_MAX_WEIGHT) {
    throw new Error(`Sheet exceeds maximum weight of ${SOLO_SKETCH_MAX_WEIGHT}`);
  }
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

export function isSoloDeltaNoOp(doc: SketchDoc, delta: SoloSketchDelta): boolean {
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
 * Applies a single atomic solo delta to `doc`.
 * Rejects repeated IDs, overlap between `remove` and `put`, missing remove targets,
 * kind changes or z changes on replacement, and resulting limit violations.
 */
export function applySoloDelta(doc: SketchDoc, delta: SoloSketchDelta): SketchDoc {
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
  assertSoloSketchLimits(next);
  return next;
}

export function intersectRegionWithDoc(
  doc: Pick<SketchDoc, "width" | "height">,
  region: SoloSketchRegion,
): SoloSketchRegion | null {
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

export function filterItemsByRegion(doc: SketchDoc, region: SoloSketchRegion): SketchItem[] {
  const unit = sketchUnit(doc);
  return doc.items.filter((item) => sketchBoundsIntersect(sketchItemBounds(item, unit), region));
}

// ---------------------------------------------------------------------------
// Host-side per-author undo/redo history
// ---------------------------------------------------------------------------

export interface SoloHistoryChange {
  readonly id: string;
  readonly before: SketchItem | null;
  readonly after: SketchItem | null;
}

export interface SoloHistoryEntry {
  readonly changes: readonly SoloHistoryChange[];
  readonly bytes: number;
}

export interface SoloHistoryStack {
  readonly undo: readonly SoloHistoryEntry[];
  readonly redo: readonly SoloHistoryEntry[];
  readonly bytes: number;
}

export function createSoloHistory(): SoloHistoryStack {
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

export function buildSoloHistoryEntry(beforeDoc: SketchDoc, delta: SoloSketchDelta): SoloHistoryEntry {
  const byId = new Map(beforeDoc.items.map((item) => [item.id, item]));
  const changes: SoloHistoryChange[] = [];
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

export function pushSoloHistory(stack: SoloHistoryStack, entry: SoloHistoryEntry): SoloHistoryStack {
  if (entry.bytes > SOLO_HISTORY_MAX_BYTES) {
    throw new Error("Mutation inverse exceeds per-author history memory limit");
  }
  const undo = [...stack.undo, entry];
  let totalBytes = undo.reduce((sum, e) => sum + e.bytes, 0);
  while (undo.length > SOLO_HISTORY_MAX_STEPS || totalBytes > SOLO_HISTORY_MAX_BYTES) {
    const dropped = undo.shift();
    if (!dropped) break;
    totalBytes -= dropped.bytes;
  }
  return { undo, redo: [], bytes: totalBytes };
}

function deltaFromHistoryEntry(entry: SoloHistoryEntry, direction: "undo" | "redo"): SoloSketchDelta {
  const remove: string[] = [];
  const put: SketchItem[] = [];
  for (const change of entry.changes) {
    const target = direction === "undo" ? change.before : change.after;
    if (target === null) remove.push(change.id);
    else put.push(target);
  }
  return { remove, put };
}

function entryMatchesDoc(doc: SketchDoc, entry: SoloHistoryEntry, direction: "undo" | "redo"): boolean {
  const byId = new Map(doc.items.map((item) => [item.id, item]));
  for (const change of entry.changes) {
    const expected = direction === "undo" ? change.after : change.before;
    const actual = byId.get(change.id) ?? null;
    if (!sketchItemsEqual(actual, expected)) return false;
  }
  return true;
}

export interface SoloHistoryStepResult {
  readonly delta: SoloSketchDelta | null;
  readonly stack: SoloHistoryStack;
  readonly skippedConflicts: number;
}

function stepSoloHistory(
  doc: SketchDoc,
  stack: SoloHistoryStack,
  direction: "undo" | "redo",
): SoloHistoryStepResult {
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

export function computeSoloUndo(doc: SketchDoc, stack: SoloHistoryStack): SoloHistoryStepResult {
  return stepSoloHistory(doc, stack, "undo");
}

export function computeSoloRedo(doc: SketchDoc, stack: SoloHistoryStack): SoloHistoryStepResult {
  return stepSoloHistory(doc, stack, "redo");
}
