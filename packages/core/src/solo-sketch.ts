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
import type { CanvasAccessLevel } from "./canvas-tools";
import { applySketchDelta, type SketchDelta } from "./sketch-delta";
import type { SketchDoc, SketchItem } from "./sketch";

export const SOLO_SKETCH_MAX_PER_TAB = SHARED_SKETCH_MAX_PER_SESSION;
export const SOLO_SKETCH_MAX_MARKS = SHARED_SKETCH_MAX_MARKS;
export const SOLO_SKETCH_MAX_WEIGHT = SHARED_SKETCH_MAX_WEIGHT;
export const SOLO_SKETCH_MAX_POINTS = SHARED_SKETCH_MAX_POINTS;
export const SOLO_SKETCH_MAX_TEXT = SHARED_SKETCH_MAX_TEXT;
export const SOLO_SKETCH_BASE_MAX_BYTES = SHARED_SKETCH_BASE_MAX_BYTES;
export const SOLO_SKETCH_TITLE_MAX_LENGTH = SHARED_SKETCH_TITLE_MAX_LENGTH;

/** `sa_` and 32 lowercase hex digits. Distinct from `SharedSketchId` (`sk_`). */
export type SoloSketchId = string;

export function isSoloSketchId(value: unknown): value is SoloSketchId {
  return typeof value === "string" && /^sa_[0-9a-f]{32}$/.test(value);
}

export type SoloSketchAuthor = "owner" | "agent";

export interface SoloSketchStamp {
  readonly epoch: string;
  readonly revision: number;
}

export interface SoloSketchEvent extends SoloSketchStamp {
  readonly opId: string;
  readonly author: SoloSketchAuthor;
  readonly delta: SketchDelta;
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

export interface SoloSketchListResult {
  readonly sheets: readonly SoloSketchSummary[];
  readonly access: CanvasAccessLevel;
  readonly effectiveAccess: CanvasAccessLevel;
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

/** `applySketchDelta` within the sheet limits. */
export function applySoloDelta(doc: SketchDoc, delta: SketchDelta): SketchDoc {
  const next = applySketchDelta(doc, delta);
  if (next !== doc) assertSoloSketchLimits(next);
  return next;
}
