import {
  applySketchOp,
  sketchItemAt,
  type SketchBody,
  type SketchColor,
  type SketchDoc,
  type SketchWidth,
} from "@omp-ui/core/sketch";

/** Turns one press, drag and release into a mark or an erasure. No DOM and no React. */

/** Arrow and box drags shorter than this many screen pixels both ways are stray clicks. */
const MIN_DRAG = 4;
/** The eraser's reach, in screen pixels. */
const ERASE_REACH = 8;
/** Eraser sample spacing in screen pixels. Below its reach, so a fast sweep skips nothing. */
const ERASE_STEP = 4;

export type SketchTool = "pen" | "arrow" | "box" | "text" | "eraser";

export interface SketchPoint {
  readonly x: number;
  readonly y: number;
}

export interface SketchGesture {
  readonly pointerId: number;
  readonly tool: SketchTool;
  readonly color: SketchColor;
  readonly width: SketchWidth;
  /** Pen: every kept sample. Arrow and box: start, then latest. Text: start. Eraser: last sample. */
  points: number[];
  /** Ids hit by the eraser. Replaced, never mutated, so it can also be React state. */
  erased: readonly string[];
  /** Document units per screen pixel. */
  pixel: number;
}

/** A client position in document units, kept inside the drawing and rounded to one decimal. */
export function sketchPointAt(
  event: Pick<PointerEvent, "clientX" | "clientY">,
  rect: DOMRect,
  doc: Pick<SketchDoc, "width" | "height">,
): SketchPoint {
  const x = ((event.clientX - rect.left) / rect.width) * doc.width;
  const y = ((event.clientY - rect.top) / rect.height) * doc.height;
  return {
    x: Math.round(Math.min(doc.width, Math.max(0, x)) * 10) / 10,
    y: Math.round(Math.min(doc.height, Math.max(0, y)) * 10) / 10,
  };
}

export function startGesture(
  start: Pick<SketchGesture, "pointerId" | "tool" | "color" | "width" | "pixel">,
  doc: SketchDoc,
  at: SketchPoint,
): SketchGesture {
  const gesture: SketchGesture = { ...start, points: [at.x, at.y], erased: [] };
  if (gesture.tool === "eraser") eraseAt(gesture, doc, at.x, at.y);
  return gesture;
}

export function extendGesture(gesture: SketchGesture, doc: SketchDoc, at: SketchPoint): void {
  const { points, pixel } = gesture;
  switch (gesture.tool) {
    case "pen":
      if (Math.hypot(at.x - points.at(-2)!, at.y - points.at(-1)!) >= pixel) points.push(at.x, at.y);
      return;
    case "arrow":
    case "box":
      points[2] = at.x;
      points[3] = at.y;
      return;
    case "eraser": {
      const [x, y] = points as [number, number];
      const distance = Math.hypot(at.x - x, at.y - y);
      // A press that barely moves stays one sample, so it takes only the top mark.
      const steps = Math.floor(distance / (ERASE_STEP * pixel));
      if (steps === 0) return;
      const dx = ((at.x - x) / distance) * ERASE_STEP * pixel;
      const dy = ((at.y - y) / distance) * ERASE_STEP * pixel;
      for (let i = 1; i <= steps; i += 1) eraseAt(gesture, doc, x + dx * i, y + dy * i);
      gesture.points = [x + dx * steps, y + dy * steps];
      return;
    }
    case "text":
      return;
  }
}

function eraseAt(gesture: SketchGesture, doc: SketchDoc, x: number, y: number): void {
  const left = applySketchOp(doc, { type: "remove", ids: gesture.erased });
  const hit = sketchItemAt(left, x, y, ERASE_REACH * gesture.pixel);
  if (hit !== null) gesture.erased = [...gesture.erased, hit.id];
}

/** The shape drawn so far, or null when there is nothing to keep. */
export function gestureBody({ tool, points, pixel }: SketchGesture): SketchBody | null {
  if (tool === "pen") return { kind: "pen", points };
  if ((tool !== "arrow" && tool !== "box") || points.length < 4) return null;
  const [x1, y1, x2, y2] = points as [number, number, number, number];
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  if (w < MIN_DRAG * pixel && h < MIN_DRAG * pixel) return null;
  return tool === "arrow"
    ? { kind: "arrow", x1, y1, x2, y2 }
    : { kind: "box", x: Math.min(x1, x2), y: Math.min(y1, y2), w, h };
}
