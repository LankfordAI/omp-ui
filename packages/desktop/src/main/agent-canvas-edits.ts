/**
 * The agent's canvas edits, shared by the You + agent and Shared with session
 * stores: what an edit does to a drawing, and the store interface the canvas
 * tools call.
 */
import { createHash, randomBytes } from "node:crypto";
import type { CanvasChangeInput, CanvasDrawInput, CanvasStamp } from "@omp-ui/core/canvas-tools";
import { SHARED_SKETCH_MAX_POINTS, SHARED_SKETCH_MAX_TEXT } from "@omp-ui/core/native-share-sketches";
import {
  nextSketchZ,
  SKETCH_ARROW_HEADS,
  SKETCH_BOX_SHAPES,
  SKETCH_COLORS,
  SKETCH_FILLS,
  SKETCH_TEXT_SIZE_MAX,
  SKETCH_TEXT_SIZE_MIN,
  SKETCH_WIDTHS,
  type SketchArrowHeads,
  type SketchBoxShape,
  type SketchColor,
  type SketchDoc,
  type SketchFill,
  type SketchItem,
  type SketchWidth,
} from "@omp-ui/core/sketch";
import {
  buildSketchHistoryEntry,
  isSketchDeltaNoOp,
  normalizeRotation,
  pushSketchHistory,
  redoSketchHistory,
  undoSketchHistory,
  type SketchDelta,
  type SketchHistoryStack,
} from "@omp-ui/core/sketch-delta";
import type { ImageAttachment } from "@omp-ui/core/types";

export class CanvasEditError extends Error {
  constructor(
    readonly code: "forbidden" | "missing" | "stale" | "full" | "malformed" | "conflict",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CanvasEditError";
  }
}

export interface AgentMutationResult {
  readonly epoch: string;
  readonly revision: number;
  readonly ids: readonly string[];
  readonly skippedConflicts?: number;
  /** People changed the sheet since the agent last read or viewed it. */
  readonly othersEdited?: true;
}

export function hashInput(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function freshMarkId(): string {
  return `m_${randomBytes(8).toString("hex")}`;
}

export function validateItemInDoc(doc: Pick<SketchDoc, "width" | "height">, item: SketchItem, label: string): void {
  const inX = (v: number) => Number.isFinite(v) && v >= 0 && v <= doc.width;
  const inY = (v: number) => Number.isFinite(v) && v >= 0 && v <= doc.height;
  switch (item.kind) {
    case "pen":
      if (item.points.length < 2 || item.points.length % 2 !== 0 || item.points.length > SHARED_SKETCH_MAX_POINTS) {
        throw new CanvasEditError("malformed", `${label}: invalid pen points.`);
      }
      for (let i = 0; i < item.points.length; i += 2) {
        if (!inX(item.points[i]!) || !inY(item.points[i + 1]!)) {
          throw new CanvasEditError("malformed", `${label}: pen point out of sheet bounds.`);
        }
      }
      return;
    case "arrow":
      if (!inX(item.x1) || !inY(item.y1) || !inX(item.x2) || !inY(item.y2)) {
        throw new CanvasEditError("malformed", `${label}: arrow endpoint out of sheet bounds.`);
      }
      return;
    case "box":
      if (
        !inX(item.x) ||
        !inY(item.y) ||
        !Number.isFinite(item.w) ||
        !Number.isFinite(item.h) ||
        item.w <= 0 ||
        item.h <= 0 ||
        item.x + item.w > doc.width ||
        item.y + item.h > doc.height
      ) {
        throw new CanvasEditError("malformed", `${label}: box exceeds sheet bounds.`);
      }
      return;
    case "text":
      if (!inX(item.x) || !inY(item.y)) {
        throw new CanvasEditError("malformed", `${label}: text anchor out of sheet bounds.`);
      }
      if (item.text.length === 0 || item.text.length > SHARED_SKETCH_MAX_TEXT) {
        throw new CanvasEditError("malformed", `${label}: invalid text length.`);
      }
      return;
  }
}

function applyPatchToItem(
  existing: SketchItem,
  patch: Record<string, unknown>,
  doc: Pick<SketchDoc, "width" | "height">,
  index: number,
): SketchItem {
  const label = `items[${index}]`;
  let color: SketchColor = existing.color;
  let width: SketchWidth = existing.width;

  if ("color" in patch) {
    if (typeof patch.color !== "string" || !(SKETCH_COLORS as readonly string[]).includes(patch.color)) {
      throw new CanvasEditError("malformed", `${label}.patch.color: invalid color.`);
    }
    color = patch.color as SketchColor;
  }
  if ("width" in patch) {
    if (typeof patch.width !== "string" || !(SKETCH_WIDTHS as readonly string[]).includes(patch.width)) {
      throw new CanvasEditError("malformed", `${label}.patch.width: invalid width.`);
    }
    width = patch.width as SketchWidth;
  }

  let next: SketchItem;
  switch (existing.kind) {
    case "pen": {
      const allowed = new Set(["color", "width", "points"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new CanvasEditError("malformed", `${label}.patch.${k}: invalid for pen.`);
      }
      let points = existing.points;
      if ("points" in patch) {
        if (!Array.isArray(patch.points) || !patch.points.every((n) => typeof n === "number" && Number.isFinite(n))) {
          throw new CanvasEditError("malformed", `${label}.patch.points: invalid points.`);
        }
        points = patch.points as number[];
      }
      next = { ...existing, color, width, points };
      break;
    }
    case "arrow": {
      const allowed = new Set(["color", "width", "x1", "y1", "x2", "y2", "heads"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new CanvasEditError("malformed", `${label}.patch.${k}: invalid for arrow.`);
      }
      const x1 = "x1" in patch ? (patch.x1 as number) : existing.x1;
      const y1 = "y1" in patch ? (patch.y1 as number) : existing.y1;
      const x2 = "x2" in patch ? (patch.x2 as number) : existing.x2;
      const y2 = "y2" in patch ? (patch.y2 as number) : existing.y2;
      let heads = existing.heads;
      if ("heads" in patch) {
        if (typeof patch.heads !== "string" || !(SKETCH_ARROW_HEADS as readonly string[]).includes(patch.heads)) {
          throw new CanvasEditError("malformed", `${label}.patch.heads: invalid heads.`);
        }
        heads = patch.heads === "end" ? undefined : (patch.heads as SketchArrowHeads);
      }
      next = {
        id: existing.id,
        z: existing.z,
        kind: "arrow",
        color,
        width,
        x1,
        y1,
        x2,
        y2,
        ...(heads ? { heads } : {}),
      };
      break;
    }
    case "box": {
      const allowed = new Set(["color", "width", "x", "y", "w", "h", "shape", "fill", "rotation"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new CanvasEditError("malformed", `${label}.patch.${k}: invalid for box.`);
      }
      const x = "x" in patch ? (patch.x as number) : existing.x;
      const y = "y" in patch ? (patch.y as number) : existing.y;
      const w = "w" in patch ? (patch.w as number) : existing.w;
      const h = "h" in patch ? (patch.h as number) : existing.h;
      let shape = existing.shape;
      if ("shape" in patch) {
        if (typeof patch.shape !== "string" || !(SKETCH_BOX_SHAPES as readonly string[]).includes(patch.shape)) {
          throw new CanvasEditError("malformed", `${label}.patch.shape: invalid shape.`);
        }
        shape = patch.shape === "rect" ? undefined : (patch.shape as SketchBoxShape);
      }
      let fill = existing.fill;
      if ("fill" in patch) {
        if (typeof patch.fill !== "string" || !(SKETCH_FILLS as readonly string[]).includes(patch.fill)) {
          throw new CanvasEditError("malformed", `${label}.patch.fill: invalid fill.`);
        }
        fill = patch.fill === "none" ? undefined : (patch.fill as SketchFill);
      }
      let rotation = existing.rotation;
      if ("rotation" in patch) {
        if (typeof patch.rotation !== "number" || !Number.isFinite(patch.rotation)) {
          throw new CanvasEditError("malformed", `${label}.patch.rotation: invalid rotation.`);
        }
        const norm = normalizeRotation(patch.rotation);
        rotation = norm === 0 ? undefined : norm;
      }
      next = {
        id: existing.id,
        z: existing.z,
        kind: "box",
        color,
        width,
        x,
        y,
        w,
        h,
        ...(shape ? { shape } : {}),
        ...(fill ? { fill } : {}),
        ...(rotation !== undefined ? { rotation } : {}),
      };
      break;
    }
    case "text": {
      const allowed = new Set(["color", "width", "x", "y", "text", "size", "rotation"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new CanvasEditError("malformed", `${label}.patch.${k}: invalid for text.`);
      }
      const x = "x" in patch ? (patch.x as number) : existing.x;
      const y = "y" in patch ? (patch.y as number) : existing.y;
      const text = "text" in patch ? (patch.text as string) : existing.text;
      if (typeof text !== "string" || text.length === 0 || text.length > SHARED_SKETCH_MAX_TEXT) {
        throw new CanvasEditError("malformed", `${label}.patch.text: invalid text.`);
      }
      let size = existing.size;
      if ("size" in patch) {
        if (
          typeof patch.size !== "number" ||
          !Number.isFinite(patch.size) ||
          patch.size < SKETCH_TEXT_SIZE_MIN ||
          patch.size > SKETCH_TEXT_SIZE_MAX
        ) {
          throw new CanvasEditError("malformed", `${label}.patch.size: invalid size.`);
        }
        size = patch.size;
      }
      let rotation = existing.rotation;
      if ("rotation" in patch) {
        if (typeof patch.rotation !== "number" || !Number.isFinite(patch.rotation)) {
          throw new CanvasEditError("malformed", `${label}.patch.rotation: invalid rotation.`);
        }
        const norm = normalizeRotation(patch.rotation);
        rotation = norm === 0 ? undefined : norm;
      }
      next = {
        id: existing.id,
        z: existing.z,
        kind: "text",
        color,
        width,
        x,
        y,
        text,
        ...(size !== undefined ? { size } : {}),
        ...(rotation !== undefined ? { rotation } : {}),
      };
      break;
    }
  }
  validateItemInDoc(doc, next, label);
  return next;
}

export interface AgentEditTarget {
  readonly tabId: string;
  readonly sketchId: string;
  readonly runtimeKey: string;
  readonly opId: string;
  readonly stamp: CanvasStamp | null;
}

export type AgentEdit =
  | { readonly kind: "draw"; readonly items: readonly CanvasDrawInput[] }
  | { readonly kind: "change"; readonly items: readonly CanvasChangeInput[] }
  | { readonly kind: "erase"; readonly ids: readonly string[] };

export interface AgentSheetSummary extends CanvasStamp {
  readonly sketchId: string;
  readonly number: number;
  readonly title?: string;
}

export interface AgentSheetSnapshot extends AgentSheetSummary, SketchDoc {}

/** Implemented by SoloSketches and SharedSketches. The tool executor checks the agent's grant before every call. */
export interface AgentCanvasStore {
  listForAgent(tabId: string): readonly AgentSheetSummary[];
  openForAgent(tabId: string, sketchId: string): AgentSheetSnapshot;
  baseForAgent(tabId: string, sketchId: string): ImageAttachment | null;
  agentEdit(target: AgentEditTarget, edit: AgentEdit): AgentMutationResult;
  agentHistory(target: AgentEditTarget, direction: "undo" | "redo"): AgentMutationResult;
  createForAgent?(tabId: string, grantKey: string, opId: string, title: string): AgentSheetSummary;
  markViewed?(tabId: string, sketchId: string, revision: number): void;
}

/** Throws CanvasEditError("missing", …, { ids }) listing every absent target. */
export function buildAgentEdit(
  doc: SketchDoc,
  edit: AgentEdit,
): { delta: SketchDelta; ids: readonly string[] } {
  if (edit.kind === "draw") {
    const baseZ = nextSketchZ(doc);
    const put = edit.items.map((input, index): SketchItem => {
      const item: SketchItem = { ...input, id: freshMarkId(), z: baseZ + index };
      validateItemInDoc(doc, item, `items[${index}]`);
      return item;
    });
    return { delta: { remove: [], put }, ids: put.map((item) => item.id) };
  }
  const byId = new Map(doc.items.map((item) => [item.id, item]));
  const ids = edit.kind === "erase" ? edit.ids : edit.items.map((change) => change.id);
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new CanvasEditError("missing", `Marks not found: ${missing.join(", ")}. Nothing was changed.`, {
      ids: missing,
    });
  }
  if (edit.kind === "erase") return { delta: { remove: ids, put: [] }, ids };
  const put = edit.items.map((change, index) => applyPatchToItem(byId.get(change.id)!, change.patch, doc, index));
  return { delta: { remove: [], put }, ids };
}

export interface AgentStep {
  /** Null when the drawing stays as it is. */
  readonly delta: SketchDelta | null;
  readonly ids: readonly string[];
  readonly history: SketchHistoryStack;
  readonly skippedConflicts?: number;
}

/** What an edit, undo or redo does to `doc` and to the agent's own history. */
export function planAgentStep(
  doc: SketchDoc,
  history: SketchHistoryStack,
  input: AgentEdit | "undo" | "redo",
): AgentStep {
  if (typeof input === "string") {
    const { delta, stack, skippedConflicts } =
      input === "undo" ? undoSketchHistory(doc, history) : redoSketchHistory(doc, history);
    const ids = delta === null ? [] : [...delta.remove, ...delta.put.map((item) => item.id)];
    return { delta, ids, history: stack, skippedConflicts };
  }
  const { delta, ids } = buildAgentEdit(doc, input);
  if (isSketchDeltaNoOp(doc, delta)) return { delta: null, ids, history };
  return { delta, ids, history: pushSketchHistory(history, buildSketchHistoryEntry(doc, delta)) };
}

/** Gives a store failure the code the agent sees. */
export function toCanvasEditError(error: unknown): CanvasEditError {
  if (error instanceof CanvasEditError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (message === "This canvas was removed.") {
    return new CanvasEditError("missing", "Canvas not found in this session.");
  }
  if (message.includes("exceeds") || message.includes("limit")) return new CanvasEditError("full", message);
  return new CanvasEditError("malformed", message);
}
