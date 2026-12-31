/**
 * Host store for "You + agent" (solo) canvases.
 * Separate from SharedSketches (ADR-0117): local owner only, never exposed to
 * Multiplayer guests, with per-author bounded undo/redo history and strict
 * epoch/revision preconditions for agent mutations.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  lit,
  nullable,
  objectOf,
  optional,
  sharedSketchTitleCodec,
  soloSketchDocCodec,
  soloSketchIdCodec,
  str,
  wholeNumberCodec,
} from "@omp-ui/core";
import {
  BLANK_SKETCH,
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
  applySoloDelta,
  assertSoloSketchLimits,
  buildSoloHistoryEntry,
  computeSoloRedo,
  computeSoloUndo,
  createSoloHistory,
  isSoloDeltaNoOp,
  isSoloSketchId,
  normalizeRotation,
  pushSoloHistory,
  sketchItemsEqual,
  SOLO_SKETCH_MAX_PER_TAB,
  SOLO_SKETCH_MAX_POINTS,
  SOLO_SKETCH_MAX_TEXT,
  type SoloHistoryStack,
  type SoloSketchDelta,
  type SoloSketchEditResult,
  type SoloSketchEvent,
  type SoloSketchId,
  type SoloSketchOwnerEdit,
  type SoloSketchSaveState,
  type SoloSketchSnapshot,
  type SoloSketchSummary,
} from "@omp-ui/core/solo-sketch";
import type { SoloCanvasChangeInput, SoloCanvasDrawInput } from "@omp-ui/core/solo-canvas-tools";
import type { ImageAttachment } from "@omp-ui/core/types";
import type { RemoteAuthContext } from "@omp-ui/server";
import { OrderedSketchStore, type OrderedSketchFile } from "./ordered-sketch-store";

export interface SoloSketchesDeps {
  readonly dir: string;
  /** True only when `tabId` is a local, owner-owned registry record. */
  isLocalOwnerTab(tabId: string): boolean;
  /** False when `tabId` is known not to exist in the local registry (for first-load orphan cleanup). */
  sessionExists(tabId: string): boolean;
  onEdited(tabId: string, sketchId: SoloSketchId, event: SoloSketchEvent): void;
  onListChanged(tabId: string): void;
  onSave?(tabId: string, sketchId: SoloSketchId, state: SoloSketchSaveState): void;
}

interface SoloSheetExtra {
  ownerHistory: SoloHistoryStack;
  agentHistory: SoloHistoryStack;
}

interface SoloReceipt {
  readonly inputHash: string;
  readonly result: unknown;
}

export class SoloSketchError extends Error {
  constructor(
    readonly code: "forbidden" | "missing" | "stale" | "full" | "malformed" | "conflict",
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SoloSketchError";
  }
}

export interface AgentMutationResult {
  readonly epoch: string;
  readonly revision: number;
  readonly ids: readonly string[];
  readonly skippedConflicts?: number;
}

const soloSheetFileCodec = objectOf<OrderedSketchFile<SoloSketchId>>({
  version: lit(1),
  sketchId: soloSketchIdCodec,
  tabId: str(),
  instanceId: lit(null),
  number: wholeNumberCodec,
  title: optional(sharedSketchTitleCodec),
  revision: wholeNumberCodec,
  baseMimeType: nullable(str()),
  doc: soloSketchDocCodec,
});

function hashInput(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function freshMarkId(): string {
  return `m_${randomBytes(8).toString("hex")}`;
}

function validateItemInDoc(doc: Pick<SketchDoc, "width" | "height">, item: SketchItem, label: string): void {
  const inX = (v: number) => Number.isFinite(v) && v >= 0 && v <= doc.width;
  const inY = (v: number) => Number.isFinite(v) && v >= 0 && v <= doc.height;
  switch (item.kind) {
    case "pen":
      if (item.points.length < 2 || item.points.length % 2 !== 0 || item.points.length > SOLO_SKETCH_MAX_POINTS) {
        throw new SoloSketchError("malformed", `${label}: invalid pen points.`);
      }
      for (let i = 0; i < item.points.length; i += 2) {
        if (!inX(item.points[i]!) || !inY(item.points[i + 1]!)) {
          throw new SoloSketchError("malformed", `${label}: pen point out of sheet bounds.`);
        }
      }
      return;
    case "arrow":
      if (!inX(item.x1) || !inY(item.y1) || !inX(item.x2) || !inY(item.y2)) {
        throw new SoloSketchError("malformed", `${label}: arrow endpoint out of sheet bounds.`);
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
        throw new SoloSketchError("malformed", `${label}: box exceeds sheet bounds.`);
      }
      return;
    case "text":
      if (!inX(item.x) || !inY(item.y)) {
        throw new SoloSketchError("malformed", `${label}: text anchor out of sheet bounds.`);
      }
      if (item.text.length === 0 || item.text.length > SOLO_SKETCH_MAX_TEXT) {
        throw new SoloSketchError("malformed", `${label}: invalid text length.`);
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
      throw new SoloSketchError("malformed", `${label}.patch.color: invalid color.`);
    }
    color = patch.color as SketchColor;
  }
  if ("width" in patch) {
    if (typeof patch.width !== "string" || !(SKETCH_WIDTHS as readonly string[]).includes(patch.width)) {
      throw new SoloSketchError("malformed", `${label}.patch.width: invalid width.`);
    }
    width = patch.width as SketchWidth;
  }

  let next: SketchItem;
  switch (existing.kind) {
    case "pen": {
      const allowed = new Set(["color", "width", "points"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new SoloSketchError("malformed", `${label}.patch.${k}: invalid for pen.`);
      }
      let points = existing.points;
      if ("points" in patch) {
        if (!Array.isArray(patch.points) || !patch.points.every((n) => typeof n === "number" && Number.isFinite(n))) {
          throw new SoloSketchError("malformed", `${label}.patch.points: invalid points.`);
        }
        points = patch.points as number[];
      }
      next = { ...existing, color, width, points };
      break;
    }
    case "arrow": {
      const allowed = new Set(["color", "width", "x1", "y1", "x2", "y2", "heads"]);
      for (const k of Object.keys(patch)) {
        if (!allowed.has(k)) throw new SoloSketchError("malformed", `${label}.patch.${k}: invalid for arrow.`);
      }
      const x1 = "x1" in patch ? (patch.x1 as number) : existing.x1;
      const y1 = "y1" in patch ? (patch.y1 as number) : existing.y1;
      const x2 = "x2" in patch ? (patch.x2 as number) : existing.x2;
      const y2 = "y2" in patch ? (patch.y2 as number) : existing.y2;
      let heads = existing.heads;
      if ("heads" in patch) {
        if (typeof patch.heads !== "string" || !(SKETCH_ARROW_HEADS as readonly string[]).includes(patch.heads)) {
          throw new SoloSketchError("malformed", `${label}.patch.heads: invalid heads.`);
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
        if (!allowed.has(k)) throw new SoloSketchError("malformed", `${label}.patch.${k}: invalid for box.`);
      }
      const x = "x" in patch ? (patch.x as number) : existing.x;
      const y = "y" in patch ? (patch.y as number) : existing.y;
      const w = "w" in patch ? (patch.w as number) : existing.w;
      const h = "h" in patch ? (patch.h as number) : existing.h;
      let shape = existing.shape;
      if ("shape" in patch) {
        if (typeof patch.shape !== "string" || !(SKETCH_BOX_SHAPES as readonly string[]).includes(patch.shape)) {
          throw new SoloSketchError("malformed", `${label}.patch.shape: invalid shape.`);
        }
        shape = patch.shape === "rect" ? undefined : (patch.shape as SketchBoxShape);
      }
      let fill = existing.fill;
      if ("fill" in patch) {
        if (typeof patch.fill !== "string" || !(SKETCH_FILLS as readonly string[]).includes(patch.fill)) {
          throw new SoloSketchError("malformed", `${label}.patch.fill: invalid fill.`);
        }
        fill = patch.fill === "none" ? undefined : (patch.fill as SketchFill);
      }
      let rotation = existing.rotation;
      if ("rotation" in patch) {
        if (typeof patch.rotation !== "number" || !Number.isFinite(patch.rotation)) {
          throw new SoloSketchError("malformed", `${label}.patch.rotation: invalid rotation.`);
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
        if (!allowed.has(k)) throw new SoloSketchError("malformed", `${label}.patch.${k}: invalid for text.`);
      }
      const x = "x" in patch ? (patch.x as number) : existing.x;
      const y = "y" in patch ? (patch.y as number) : existing.y;
      const text = "text" in patch ? (patch.text as string) : existing.text;
      if (typeof text !== "string" || text.length === 0 || text.length > SOLO_SKETCH_MAX_TEXT) {
        throw new SoloSketchError("malformed", `${label}.patch.text: invalid text.`);
      }
      let size = existing.size;
      if ("size" in patch) {
        if (
          typeof patch.size !== "number" ||
          !Number.isFinite(patch.size) ||
          patch.size < SKETCH_TEXT_SIZE_MIN ||
          patch.size > SKETCH_TEXT_SIZE_MAX
        ) {
          throw new SoloSketchError("malformed", `${label}.patch.size: invalid size.`);
        }
        size = patch.size;
      }
      let rotation = existing.rotation;
      if ("rotation" in patch) {
        if (typeof patch.rotation !== "number" || !Number.isFinite(patch.rotation)) {
          throw new SoloSketchError("malformed", `${label}.patch.rotation: invalid rotation.`);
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

export class SoloSketches {
  readonly #store: OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>;
  readonly #createReceipts = new Map<string, { inputHash: string; summary: SoloSketchSummary }>();

  constructor(private readonly deps: SoloSketchesDeps) {
    this.#store = new OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>({
      dir: deps.dir,
      logPrefix: "solo-sketches",
      maxPerTab: SOLO_SKETCH_MAX_PER_TAB,
      createId: () => `sa_${randomBytes(16).toString("hex")}`,
      isId: isSoloSketchId,
      decodeFile: (raw, filename) => {
        const file = soloSheetFileCodec.decode(raw, filename);
        assertSoloSketchLimits(file.doc);
        const ids = new Set<string>();
        for (let i = 0; i < file.doc.items.length; i += 1) {
          const item = file.doc.items[i]!;
          if (ids.has(item.id)) throw new Error(`Duplicate item id '${item.id}' in ${filename}`);
          ids.add(item.id);
          if (i > 0) {
            const prev = file.doc.items[i - 1]!;
            if (prev.z > item.z || (prev.z === item.z && prev.id > item.id)) {
              throw new Error(`Unsorted items in ${filename}`);
            }
          }
        }
        return file;
      },
      initExtra: () => ({
        ownerHistory: createSoloHistory(),
        agentHistory: createSoloHistory(),
      }),
      onListChanged: (tabId) => deps.onListChanged(tabId),
      onSave: (tabId, sketchId, state) => deps.onSave?.(tabId, sketchId, state),
      shouldKeepOnLoad: (file) => deps.sessionExists(file.tabId),
    });
  }

  #assertOwner(auth: RemoteAuthContext | null, tabId: string): void {
    if (auth !== null && auth.kind === "guest") {
      throw new SoloSketchError("forbidden", "Forbidden");
    }
    if (!this.deps.isLocalOwnerTab(tabId)) {
      throw new SoloSketchError("forbidden", "You + agent canvases are only available on local desktop sessions.");
    }
  }

  #summaryOf(sheet: ReturnType<OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>["getSheet"]>): SoloSketchSummary {
    const { sketchId, tabId, number, title, revision } = sheet.file;
    return {
      tabId,
      sketchId,
      number,
      ...(title !== undefined ? { title } : {}),
      epoch: sheet.epoch,
      revision,
    };
  }

  #snapshotOf(sheet: ReturnType<OrderedSketchStore<SoloSketchId, SoloReceipt, SoloSheetExtra>["getSheet"]>): SoloSketchSnapshot {
    const { file, epoch, extra } = sheet;
    const { sketchId, tabId, number, title, revision, baseMimeType, doc } = file;
    return {
      tabId,
      sketchId,
      number,
      ...(title !== undefined ? { title } : {}),
      epoch,
      revision,
      hasBase: baseMimeType !== null,
      save: this.#store.saveState(sheet),
      canUndo: extra.ownerHistory.undo.length > 0,
      canRedo: extra.ownerHistory.redo.length > 0,
      ...doc,
    };
  }

  // ── Owner API ───────────────────────────────────────────────────────────

  list(auth: RemoteAuthContext | null, tabId: string): SoloSketchSummary[] {
    this.#assertOwner(auth, tabId);
    return this.#store.ofTab(tabId).map((sheet) => this.#summaryOf(sheet));
  }

  open(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): SoloSketchSnapshot {
    this.#assertOwner(auth, tabId);
    return this.#snapshotOf(this.#store.getSheet(tabId, sketchId));
  }

  base(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): ImageAttachment | null {
    this.#assertOwner(auth, tabId);
    return this.#store.readBase(tabId, sketchId);
  }

  create(
    auth: RemoteAuthContext | null,
    tabId: string,
    doc: SketchDoc,
    base: ImageAttachment | null,
    title: string | null,
  ): SoloSketchSummary {
    this.#assertOwner(auth, tabId);
    assertSoloSketchLimits(doc);
    // Assign fresh IDs and consecutive z so copied private marks are independent.
    const items: SketchItem[] = doc.items.map((item, idx) => ({
      ...item,
      id: freshMarkId(),
      z: idx,
    }));
    const cleanDoc: SketchDoc = { width: doc.width, height: doc.height, items };
    const sheet = this.#store.create(tabId, null, cleanDoc, base, title ?? undefined);
    return this.#summaryOf(sheet);
  }

  rename(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId, title: string): void {
    this.#assertOwner(auth, tabId);
    this.#store.rename(tabId, sketchId, title);
  }

  remove(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): void {
    this.#assertOwner(auth, tabId);
    this.#store.remove(tabId, sketchId);
  }

  retrySave(auth: RemoteAuthContext | null, tabId: string, sketchId: SoloSketchId): SoloSketchSaveState {
    this.#assertOwner(auth, tabId);
    return this.#store.retrySave(tabId, sketchId);
  }

  ownerEdit(
    auth: RemoteAuthContext | null,
    tabId: string,
    sketchId: SoloSketchId,
    edit: SoloSketchOwnerEdit,
  ): SoloSketchEditResult {
    this.#assertOwner(auth, tabId);
    const inputHash = hashInput(edit.op);
    return this.#store.commit(tabId, sketchId, "owner", edit.opId, ({ sheet, seen }) => {
      if (seen !== undefined) {
        if (seen.inputHash !== inputHash) {
          throw new SoloSketchError("conflict", "Operation ID reused with different input.");
        }
        return { result: seen.result as SoloSketchEditResult };
      }
      if (edit.epoch !== sheet.epoch) {
        throw new SoloSketchError("stale", "Canvas epoch changed; reload the sheet before editing.", {
          epoch: sheet.epoch,
          revision: sheet.file.revision,
        });
      }

      const currentDoc = sheet.file.doc;
      let delta: SoloSketchDelta;
      let nextOwnerHistory = sheet.extra.ownerHistory;
      let skippedConflicts: number | undefined;

      switch (edit.op.type) {
        case "add": {
          const baseZ = nextSketchZ(currentDoc);
          const rebased = edit.op.items.map((item, idx) => {
            const nextItem = { ...item, z: baseZ + idx };
            validateItemInDoc(currentDoc, nextItem, `items[${idx}]`);
            return nextItem;
          });
          delta = { remove: [], put: rebased };
          const entry = buildSoloHistoryEntry(currentDoc, delta);
          nextOwnerHistory = pushSoloHistory(sheet.extra.ownerHistory, entry);
          break;
        }
        case "remove": {
          const byId = new Map(currentDoc.items.map((item) => [item.id, item]));
          const removeIds: string[] = [];
          for (const expected of edit.op.items) {
            const actual = byId.get(expected.id);
            // Ignore host-rebased z so an erase queued behind a rebased owner add still matches.
            if (!actual || !sketchItemsEqual({ ...actual, z: expected.z }, expected)) {
              throw new SoloSketchError(
                "conflict",
                "Target mark changed since you saw it; reload before erasing.",
                { epoch: sheet.epoch, revision: sheet.file.revision },
              );
            }
            removeIds.push(expected.id);
          }
          delta = { remove: removeIds, put: [] };
          const entry = buildSoloHistoryEntry(currentDoc, delta);
          nextOwnerHistory = pushSoloHistory(sheet.extra.ownerHistory, entry);
          break;
        }
        case "undo": {
          const step = computeSoloUndo(currentDoc, sheet.extra.ownerHistory);
          nextOwnerHistory = step.stack;
          skippedConflicts = step.skippedConflicts;
          if (!step.delta) {
            sheet.extra.ownerHistory = nextOwnerHistory;
            const res: SoloSketchEditResult = {
              epoch: sheet.epoch,
              revision: sheet.file.revision,
              canUndo: nextOwnerHistory.undo.length > 0,
              canRedo: nextOwnerHistory.redo.length > 0,
              ...(skippedConflicts > 0 ? { skippedConflicts } : {}),
            };
            return { receipt: { inputHash, result: res }, result: res };
          }
          delta = step.delta;
          break;
        }
        case "redo": {
          const step = computeSoloRedo(currentDoc, sheet.extra.ownerHistory);
          nextOwnerHistory = step.stack;
          skippedConflicts = step.skippedConflicts;
          if (!step.delta) {
            sheet.extra.ownerHistory = nextOwnerHistory;
            const res: SoloSketchEditResult = {
              epoch: sheet.epoch,
              revision: sheet.file.revision,
              canUndo: nextOwnerHistory.undo.length > 0,
              canRedo: nextOwnerHistory.redo.length > 0,
              ...(skippedConflicts > 0 ? { skippedConflicts } : {}),
            };
            return { receipt: { inputHash, result: res }, result: res };
          }
          delta = step.delta;
          break;
        }
      }

      if (isSoloDeltaNoOp(currentDoc, delta)) {
        const res: SoloSketchEditResult = {
          epoch: sheet.epoch,
          revision: sheet.file.revision,
          canUndo: sheet.extra.ownerHistory.undo.length > 0,
          canRedo: sheet.extra.ownerHistory.redo.length > 0,
        };
        return { receipt: { inputHash, result: res }, result: res };
      }

      const nextDoc = applySoloDelta(currentDoc, delta);
      sheet.extra.ownerHistory = nextOwnerHistory;
      const revision = sheet.file.revision + 1;
      const canUndo = nextOwnerHistory.undo.length > 0;
      const canRedo = nextOwnerHistory.redo.length > 0;
      const result: SoloSketchEditResult = {
        epoch: sheet.epoch,
        revision,
        canUndo,
        canRedo,
        ...(skippedConflicts && skippedConflicts > 0 ? { skippedConflicts } : {}),
      };
      return {
        doc: nextDoc,
        changed: true,
        receipt: { inputHash, result },
        result,
        afterCommit: () =>
          this.deps.onEdited(tabId, sketchId, {
            epoch: sheet.epoch,
            revision,
            opId: edit.opId,
            author: "owner",
            delta,
            canUndo,
            canRedo,
          }),
      };
    });
  }

  // ── Agent API (called by solo-canvas-tools.ts after grant check) ────────

  listForAgent(tabId: string): SoloSketchSummary[] {
    return this.#store.ofTab(tabId).map((sheet) => this.#summaryOf(sheet));
  }

  openForAgent(tabId: string, sketchId: SoloSketchId): SoloSketchSnapshot {
    try {
      return this.#snapshotOf(this.#store.getSheet(tabId, sketchId));
    } catch {
      throw new SoloSketchError("missing", "Canvas not found in this session.");
    }
  }

  baseForAgent(tabId: string, sketchId: SoloSketchId): ImageAttachment | null {
    try {
      return this.#store.readBase(tabId, sketchId);
    } catch (error) {
      if (error instanceof Error && error.message === "This canvas was removed.") {
        throw new SoloSketchError("missing", "Canvas not found in this session.");
      }
      throw error;
    }
  }

  createForAgent(tabId: string, grantKey: string, opId: string, title: string): SoloSketchSummary {
    const receiptKey = `${grantKey}\0${opId}`;
    const inputHash = hashInput({ title });
    const seen = this.#createReceipts.get(receiptKey);
    if (seen) {
      if (seen.inputHash !== inputHash) {
        throw new SoloSketchError("conflict", "Create operation ID reused with different title.");
      }
      return seen.summary;
    }
    try {
      const sheet = this.#store.create(
        tabId,
        null,
        { width: BLANK_SKETCH.width, height: BLANK_SKETCH.height, items: [] },
        null,
        title,
      );
      const summary = this.#summaryOf(sheet);
      this.#createReceipts.set(receiptKey, { inputHash, summary });
      if (this.#createReceipts.size > 1_000) {
        this.#createReceipts.delete(this.#createReceipts.keys().next().value!);
      }
      return summary;
    } catch (error) {
      if (error instanceof Error && error.message.includes("at most")) {
        throw new SoloSketchError("full", error.message);
      }
      throw error;
    }
  }

  agentDraw(
    tabId: string,
    sketchId: SoloSketchId,
    runtimeKey: string,
    opId: string,
    epoch: string,
    revision: number,
    inputs: readonly SoloCanvasDrawInput[],
  ): AgentMutationResult {
    const inputHash = hashInput({ op: "draw", epoch, revision, inputs });
    return this.#agentCommit(tabId, sketchId, runtimeKey, opId, inputHash, epoch, revision, (doc) => {
      const baseZ = nextSketchZ(doc);
      const put: SketchItem[] = inputs.map((input, idx) => {
        const item: SketchItem = { ...input, id: freshMarkId(), z: baseZ + idx };
        validateItemInDoc(doc, item, `items[${idx}]`);
        return item;
      });
      return { delta: { remove: [], put }, ids: put.map((i) => i.id) };
    });
  }

  agentChange(
    tabId: string,
    sketchId: SoloSketchId,
    runtimeKey: string,
    opId: string,
    epoch: string,
    revision: number,
    changes: readonly SoloCanvasChangeInput[],
  ): AgentMutationResult {
    const inputHash = hashInput({ op: "change", epoch, revision, changes });
    return this.#agentCommit(tabId, sketchId, runtimeKey, opId, inputHash, epoch, revision, (doc) => {
      const byId = new Map(doc.items.map((item) => [item.id, item]));
      const put: SketchItem[] = [];
      for (let i = 0; i < changes.length; i += 1) {
        const change = changes[i]!;
        const existing = byId.get(change.id);
        if (!existing) {
          throw new SoloSketchError("missing", `items[${i}]: mark '${change.id}' not found.`);
        }
        put.push(applyPatchToItem(existing, change.patch, doc, i));
      }
      return { delta: { remove: [], put }, ids: put.map((i) => i.id) };
    });
  }

  agentErase(
    tabId: string,
    sketchId: SoloSketchId,
    runtimeKey: string,
    opId: string,
    epoch: string,
    revision: number,
    ids: readonly string[],
  ): AgentMutationResult {
    const inputHash = hashInput({ op: "erase", epoch, revision, ids });
    return this.#agentCommit(tabId, sketchId, runtimeKey, opId, inputHash, epoch, revision, (doc) => {
      const byId = new Map(doc.items.map((item) => [item.id, item]));
      for (let i = 0; i < ids.length; i += 1) {
        if (!byId.has(ids[i]!)) {
          throw new SoloSketchError("missing", `ids[${i}]: mark '${ids[i]}' not found.`);
        }
      }
      return { delta: { remove: ids, put: [] }, ids };
    });
  }

  agentHistory(
    tabId: string,
    sketchId: SoloSketchId,
    runtimeKey: string,
    opId: string,
    epoch: string,
    revision: number,
    direction: "undo" | "redo",
  ): AgentMutationResult {
    const inputHash = hashInput({ op: direction, epoch, revision });
    try {
      return this.#store.commit(tabId, sketchId, `agent:${runtimeKey}`, opId, ({ sheet, seen }) => {
        if (seen !== undefined) {
          if (seen.inputHash !== inputHash) {
            throw new SoloSketchError("conflict", "Operation ID reused with different input.");
          }
          return { result: seen.result as AgentMutationResult };
        }
        if (epoch !== sheet.epoch || revision !== sheet.file.revision) {
          throw new SoloSketchError("stale", "Canvas changed since you last read it. Read or view again first.", {
            epoch: sheet.epoch,
            revision: sheet.file.revision,
          });
        }
        const currentDoc = sheet.file.doc;
        const step =
          direction === "undo"
            ? computeSoloUndo(currentDoc, sheet.extra.agentHistory)
            : computeSoloRedo(currentDoc, sheet.extra.agentHistory);
        if (!step.delta) {
          sheet.extra.agentHistory = step.stack;
          const result: AgentMutationResult = {
            epoch: sheet.epoch,
            revision: sheet.file.revision,
            ids: [],
            skippedConflicts: step.skippedConflicts,
          };
          return { receipt: { inputHash, result }, result };
        }
        const nextDoc = applySoloDelta(currentDoc, step.delta);
        sheet.extra.agentHistory = step.stack;
        const nextRevision = sheet.file.revision + 1;
        const ids = [...step.delta.remove, ...step.delta.put.map((i) => i.id)];
        const result: AgentMutationResult = {
          epoch: sheet.epoch,
          revision: nextRevision,
          ids,
          skippedConflicts: step.skippedConflicts,
        };
        const delta = step.delta;
        const canUndo = sheet.extra.ownerHistory.undo.length > 0;
        const canRedo = sheet.extra.ownerHistory.redo.length > 0;
        return {
          doc: nextDoc,
          changed: true,
          receipt: { inputHash, result },
          result,
          afterCommit: () =>
            this.deps.onEdited(tabId, sketchId, {
              epoch: sheet.epoch,
              revision: nextRevision,
              opId,
              author: "agent",
              delta,
              canUndo,
              canRedo,
            }),
        };
      });
    } catch (error) {
      if (error instanceof SoloSketchError) throw error;
      if (error instanceof Error && error.message === "This canvas was removed.") {
        throw new SoloSketchError("missing", "Canvas not found in this session.");
      }
      if (error instanceof Error && (error.message.includes("exceeds") || error.message.includes("limit"))) {
        throw new SoloSketchError("full", error.message);
      }
      throw new SoloSketchError("malformed", error instanceof Error ? error.message : String(error));
    }
  }

  #agentCommit(
    tabId: string,
    sketchId: SoloSketchId,
    runtimeKey: string,
    opId: string,
    inputHash: string,
    epoch: string,
    revision: number,
    build: (doc: SketchDoc) => { delta: SoloSketchDelta; ids: readonly string[] },
  ): AgentMutationResult {
    try {
      return this.#store.commit(tabId, sketchId, `agent:${runtimeKey}`, opId, ({ sheet, seen }) => {
        if (seen !== undefined) {
          if (seen.inputHash !== inputHash) {
            throw new SoloSketchError("conflict", "Operation ID reused with different input.");
          }
          return { result: seen.result as AgentMutationResult };
        }
        if (epoch !== sheet.epoch || revision !== sheet.file.revision) {
          throw new SoloSketchError("stale", "Canvas changed since you last read it. Read or view again first.", {
            epoch: sheet.epoch,
            revision: sheet.file.revision,
          });
        }
        const currentDoc = sheet.file.doc;
        const { delta, ids } = build(currentDoc);
        if (isSoloDeltaNoOp(currentDoc, delta)) {
          const result: AgentMutationResult = {
            epoch: sheet.epoch,
            revision: sheet.file.revision,
            ids,
          };
          return { receipt: { inputHash, result }, result };
        }
        const entry = buildSoloHistoryEntry(currentDoc, delta);
        const nextAgentHistory = pushSoloHistory(sheet.extra.agentHistory, entry);
        const nextDoc = applySoloDelta(currentDoc, delta);
        sheet.extra.agentHistory = nextAgentHistory;
        const nextRevision = sheet.file.revision + 1;
        const result: AgentMutationResult = {
          epoch: sheet.epoch,
          revision: nextRevision,
          ids,
        };
        const canUndo = sheet.extra.ownerHistory.undo.length > 0;
        const canRedo = sheet.extra.ownerHistory.redo.length > 0;
        return {
          doc: nextDoc,
          changed: true,
          receipt: { inputHash, result },
          result,
          afterCommit: () =>
            this.deps.onEdited(tabId, sketchId, {
              epoch: sheet.epoch,
              revision: nextRevision,
              opId,
              author: "agent",
              delta,
              canUndo,
              canRedo,
            }),
        };
      });
    } catch (error) {
      if (error instanceof SoloSketchError) throw error;
      if (error instanceof Error && error.message === "This canvas was removed.") {
        throw new SoloSketchError("missing", "Canvas not found in this session.");
      }
      if (error instanceof Error && (error.message.includes("exceeds") || error.message.includes("limit"))) {
        throw new SoloSketchError("full", error.message);
      }
      throw new SoloSketchError("malformed", error instanceof Error ? error.message : String(error));
    }
  }

  /** Clears the agent undo/redo stack on all open sheets for `tabId` (called on grant loss). */
  clearAgentHistory(tabId: string): void {
    for (const sheet of this.#store.ofTab(tabId)) {
      sheet.extra.agentHistory = createSoloHistory();
    }
  }

  /** Removes all solo sheets (including cold files) for a deleted tab. */
  removeTab(tabId: string): void {
    this.#store.removeTab(tabId);
  }

  /** Flushes dirty sheets to disk on shutdown. */
  flush(): void {
    this.#store.flush();
  }
}
