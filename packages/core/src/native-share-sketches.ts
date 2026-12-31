/**
 * Shared sketches (ADR-0117): one drawing that several people edit at once.
 * The host applies edits in arrival order and numbers them. A view shows the
 * accepted drawing plus its own edits the host has not confirmed yet.
 * No DOM and no `node:` imports.
 */
import type { DocAuthor, DocAuthorKind } from "./native-share-docs";
import { applySketchDelta, type SketchDelta } from "./sketch-delta";
import {
  applySketchOp,
  commitSketch,
  redoSketch,
  startSketch,
  undoSketch,
  type SketchBody,
  type SketchColor,
  type SketchDoc,
  type SketchItem,
  type SketchOp,
  type SketchSession,
  type SketchWidth,
} from "./sketch";

export const SHARED_SKETCH_MAX_PER_SESSION = 20;
export const SHARED_SKETCH_MAX_MARKS = 2_000;
/** Pen coordinates plus text characters over all marks. Keeps a full sheet under 4 MB of JSON. */
export const SHARED_SKETCH_MAX_WEIGHT = 400_000;
/** Numbers in one pen mark: 2,000 samples. A longer stroke continues as a new mark. */
export const SHARED_SKETCH_MAX_POINTS = 4_000;
/** The editor allows 500 characters, and wrapping can add a line break after each. */
export const SHARED_SKETCH_MAX_TEXT = 1_000;
export const SHARED_SKETCH_BASE_MAX_BYTES = 5 * 1024 * 1024;
export const SHARED_SKETCH_TITLE_MAX_LENGTH = 80;

/** `sk_` and 32 hex digits. */
export type SharedSketchId = string;

export function isSharedSketchId(value: unknown): value is SharedSketchId {
  return typeof value === "string" && /^sk_[0-9a-f]{32}$/.test(value);
}

const CONTROL_CHAR_RE = /\p{Cc}/u;

/** Validates a trimmed canvas/sketch title (1–80 UTF-16 units, no control chars or line breaks). */
export function isSharedSketchTitle(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= SHARED_SKETCH_TITLE_MAX_LENGTH &&
    value === value.trim() &&
    !CONTROL_CHAR_RE.test(value)
  );
}

export type CanvasTitleValidation =
  | { readonly ok: true; readonly title: string }
  | { readonly ok: false; readonly error: string };

/** Trims and validates a user-entered canvas title for both private and shared sheets. */
export function validateCanvasTitle(raw: string): CanvasTitleValidation {
  if (CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, error: "Name cannot contain line breaks or control characters." };
  }
  const title = raw.trim();
  if (title.length === 0) {
    return { ok: false, error: "Enter a name for this canvas." };
  }
  if (title.length > SHARED_SKETCH_TITLE_MAX_LENGTH) {
    return { ok: false, error: `Name must be ${SHARED_SKETCH_TITLE_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, title };
}

export interface SharedSketchSummary {
  readonly sketchId: SharedSketchId;
  readonly tabId: string;
  /** Shown as "Canvas 1" when `title` is omitted. Unique within the session. */
  readonly number: number;
  readonly title?: string;
}

export interface SharedSketchEdit {
  readonly opId: string;
  readonly op: SketchOp;
}

export interface SharedSketchAck {
  /** Changes when the host restarts, which also forgets which edits it has seen. */
  readonly epoch: string;
  readonly revision: number;
}

export interface SketchAuthor {
  readonly key: string;
  readonly name: string;
  readonly kind: DocAuthorKind | "agent";
}
export const SKETCH_AGENT: SketchAuthor = { key: "agent", name: "Agent", kind: "agent" };

/** Sent only by the host, for agent edits. A client can never submit one. */
export type SketchDeltaOp = { readonly type: "delta" } & SketchDelta;

export interface SharedSketchEvent extends SharedSketchAck {
  readonly opId: string;
  readonly op: SketchOp | SketchDeltaOp;
  readonly author: SketchAuthor;
}

export interface SharedSketchSaveState {
  readonly epoch: string;
  readonly revision: number;
  readonly savedRevision: number;
  readonly failed: boolean;
}

export interface SharedSketchSnapshot extends SharedSketchSummary, SharedSketchAck, SketchDoc {
  readonly hasBase: boolean;
  readonly save?: SharedSketchSaveState;
}

function weightOf(items: readonly SketchItem[]): number {
  let weight = 0;
  for (const item of items) {
    if (item.kind === "pen") weight += item.points.length;
    else if (item.kind === "text") weight += item.text.length;
  }
  return weight;
}

/** Whether the drawing passes the mark or weight limit. */
export function isSharedSketchFull(doc: SketchDoc): boolean {
  return doc.items.length > SHARED_SKETCH_MAX_MARKS || weightOf(doc.items) > SHARED_SKETCH_MAX_WEIGHT;
}

/** `applySketchOp` within the sheet limits. Throws when an add would pass them. */
export function applySharedSketchOp(doc: SketchDoc, op: SketchOp): SketchDoc {
  const next = applySketchOp(doc, op);
  if (op.type === "add" && next !== doc && isSharedSketchFull(next)) {
    throw new Error("This canvas is full. The host can start a new one.");
  }
  return next;
}

interface PendingEdit extends SharedSketchEdit {
  /** The host's number for this edit once it answered, null before. */
  readonly revision: number | null;
}

export interface SharedSketchView extends SharedSketchSummary, SharedSketchAck {
  readonly hasBase: boolean;
  /** The host's drawing at `revision`. */
  readonly accepted: SketchDoc;
  readonly pending: readonly PendingEdit[];
  /** What is on screen: `accepted` plus `pending`, with this person's undo history. */
  readonly session: SketchSession;
}

function rebuild(view: SharedSketchView, patch: Partial<SharedSketchView>): SharedSketchView {
  const next = { ...view, ...patch };
  const pending = next.pending.filter((edit) => edit.revision === null || edit.revision > next.revision);
  const doc = pending.reduce((now, edit) => applySketchOp(now, edit.op), next.accepted);
  return { ...next, pending, session: { ...next.session, doc } };
}

/** Starts a view, or brings an open one up to a fresh snapshot without losing unsent edits. */
export function openSketchView(snapshot: SharedSketchSnapshot, open?: SharedSketchView): SharedSketchView {
  const { width, height, items, save: _save, ...head } = snapshot;
  const accepted: SketchDoc = { width, height, items };
  if (open === undefined) return { ...head, accepted, pending: [], session: startSketch(accepted) };
  const sameEpoch = open.epoch === head.epoch;
  if (sameEpoch && head.revision < open.revision) return open;
  // A restarted host has no record of edits it confirmed but did not save.
  const pending = sameEpoch ? open.pending : open.pending.map((edit) => ({ ...edit, revision: null }));
  return rebuild(open, { ...head, accepted, pending });
}

/** Shows a change at once and queues it. Returns `view` itself when nothing changes; throws when the sheet is full. */
export function queueSketchEdit(
  view: SharedSketchView,
  change: SketchOp | "undo" | "redo",
  opId: string,
): SharedSketchView {
  const before = view.session;
  let session = before;
  let op: SketchOp;
  if (typeof change === "string") {
    // Steps over edits that someone else already took back.
    do {
      const step = change === "undo" ? session.undo.at(-1)?.revert : session.redo.at(-1)?.apply;
      if (step === undefined) return session === before ? view : { ...view, session };
      op = step;
      session = change === "undo" ? undoSketch(session) : redoSketch(session);
    } while (session.doc === before.doc);
  } else {
    op = change;
    session = commitSketch(before, op);
    if (session === before) return view;
  }
  applySharedSketchOp(before.doc, op);
  return { ...view, session, pending: [...view.pending, { opId, op, revision: null }] };
}

/** Applies the host's next edit. Null means the view missed one, or cannot apply this one, and needs a snapshot. */
export function receiveSketchEdit(view: SharedSketchView, event: SharedSketchEvent): SharedSketchView | null {
  if (event.epoch !== view.epoch || event.revision > view.revision + 1) return null;
  if (event.revision <= view.revision) return view;
  let accepted: SketchDoc;
  try {
    accepted =
      event.op.type === "delta" ? applySketchDelta(view.accepted, event.op) : applySketchOp(view.accepted, event.op);
  } catch {
    return null;
  }
  return rebuild(view, {
    revision: event.revision,
    accepted,
    pending: view.pending.filter((edit) => edit.opId !== event.opId),
  });
}

/** Notes the host's answer. The edit stays pending until `revision` reaches it. */
export function confirmSketchEdit(view: SharedSketchView, opId: string, ack: SharedSketchAck): SharedSketchView {
  return rebuild(view, {
    pending: view.pending.map((edit) => (edit.opId === opId ? { ...edit, revision: ack.revision } : edit)),
  });
}

/** Takes a refused edit off the screen. */
export function dropSketchEdit(view: SharedSketchView, opId: string): SharedSketchView {
  return rebuild(view, { pending: view.pending.filter((edit) => edit.opId !== opId) });
}

export type SharedSketchLiveMark = {
  readonly id: string;
  readonly color: SketchColor;
  readonly width: SketchWidth;
} & (
  | { readonly kind: "pen"; /** Numbers sent before `points`. */ readonly from: number; readonly points: readonly number[] }
  | Extract<SketchBody, { kind: "arrow" | "box" }>
);

/** One person's pointer and unfinished mark. Never saved. */
export interface SharedSketchLive {
  readonly x: number;
  readonly y: number;
  readonly mark: SharedSketchLiveMark | null;
}

export interface SketchPointer {
  readonly author: DocAuthor;
  readonly x: number;
  readonly y: number;
  readonly mark: SketchItem | null;
}

export function mergeSketchPointer(
  previous: SketchPointer | undefined,
  author: DocAuthor,
  { x, y, mark }: SharedSketchLive,
): SketchPointer {
  if (mark === null) return { author, x, y, mark: null };
  if (mark.kind !== "pen") return { author, x, y, mark: { ...mark, z: 0 } };
  const { from, ...pen } = mark;
  const shown = previous?.mark;
  const known = from > 0 && shown?.kind === "pen" && shown.id === pen.id ? shown.points : [];
  const points = [...known, ...pen.points];
  // Joined mid-stroke, or a part went missing: only the cursor shows until the next stroke.
  const whole = known.length === from && points.length >= 2 && points.length <= SHARED_SKETCH_MAX_POINTS;
  return { author, x, y, mark: whole ? { ...pen, z: 0, points } : null };
}
